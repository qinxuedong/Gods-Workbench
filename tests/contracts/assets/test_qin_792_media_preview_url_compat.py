"""QIN-792 (#1136) AC1：/api/media-preview 受控相对 url= 兼容与外部/内网 URL 防 SSRF 拒绝。"""

from __future__ import annotations

import io
import json
import socket
import struct
import threading
from pathlib import Path
from typing import Any

import pytest
from fastapi.testclient import TestClient
from PIL import Image

from gw.api.app import create_app
from gw.asset_registry import repository as asset_repo
from gw.core import storage
from gw.core.errors import CleanroomException
from gw.media import repository as media_repo

AUTH = {"Authorization": "Bearer cleanroom-test", "X-User-Role": "editor"}


def _png(color: tuple[int, int, int], size: tuple[int, int] = (640, 360)) -> bytes:
    buffer = io.BytesIO()
    Image.new("RGB", size, color).save(buffer, format="PNG")
    return buffer.getvalue()


def _setup_runtime(tmp_path: Path, monkeypatch: Any) -> dict[str, Any]:
    data = tmp_path / "data"
    roots = tmp_path / "roots"
    data.mkdir()
    roots.mkdir()
    source = roots / "hero_4k.png"
    source.write_bytes(_png((30, 80, 140)))
    monkeypatch.setenv("GW_RUNTIME_MODE", "test")
    monkeypatch.setenv("GW_AUTH_MODE", "local")
    monkeypatch.setenv("GW_DATA_DIR", str(data))
    monkeypatch.setenv("GW_LOCAL_AUTH_DB", str(tmp_path / "auth" / "auth.sqlite3"))
    monkeypatch.setenv("GW_VIDEO_DATA_DIR", str(tmp_path / "video"))
    monkeypatch.setenv("GW_ALLOWED_ROOTS", str(roots))
    monkeypatch.setenv("GW_DISABLE_AGENT_INTEGRATION", "1")
    media_repo.patch_thumbnail_settings(
        {
            "mode": "source",
            "directory": "",
            "cache_folder": "god-cache",
            "width": 256,
            "format": "webp",
        }
    )
    media_repo.reset_preview_cache_stats()

    root_id, canonical = storage.location_identity(source)
    info = source.stat()
    asset = {
        "id": "qin792_asset",
        "asset_id": "qin792_asset",
        "name": "hero_4k.png",
        "kind": "image",
        "display_path": str(source),
        "root_id": root_id,
        "storage_root_id": root_id,
        "canonical_relpath": canonical,
        "size_bytes": int(info.st_size),
        "scan_version": {
            "size_bytes": int(info.st_size),
            "mtime_ns": int(info.st_mtime_ns),
            "ino": int(getattr(info, "st_ino", 0) or 0),
            "dev": int(getattr(info, "st_dev", 0) or 0),
        },
        "version": 1,
        "created_at": "2026-12-26T00:00:00Z",
        "updated_at": "2026-12-26T00:00:00Z",
        "hidden": False,
        "archived": False,
        "is_remote": False,
        "metadata": {},
        "tags": [],
        "relations": [],
    }
    raw = asset_repo._blank()
    raw["assets"] = {"qin792_asset": asset}
    storage.save(asset_repo.NS_REGISTRY, raw)
    asset_repo._REGISTRY_SNAPSHOT_CACHE = None
    asset_repo._SNAPSHOT_PATHS_CACHE = None
    return {"data": data, "roots": roots, "source": source, "asset": asset}


def test_controlled_relative_url_returns_200_and_supports_etag(
    tmp_path: Path, monkeypatch: Any
) -> None:
    runtime = _setup_runtime(tmp_path, monkeypatch)
    app = create_app()
    with TestClient(app) as client:
        controlled_url = "/api/asset-registry/assets/qin792_asset/media"
        resp = client.get(
            "/api/media-preview",
            headers=AUTH,
            params={"url": controlled_url, "w": "2048"},
        )
        assert resp.status_code == 200, resp.text
        assert resp.headers["content-type"].startswith("image/")
        assert len(resp.content) > 32
        etag = resp.headers.get("etag")
        assert etag

        # 同受控地址携带 If-None-Match 返回 304
        cached = client.get(
            "/api/media-preview",
            headers={**AUTH, "If-None-Match": etag},
            params={"url": controlled_url, "w": "2048"},
        )
        assert cached.status_code == 304

        # 直接调用 _resolve_input 也能解析到同一真实文件
        resolved = media_repo._resolve_input({"url": controlled_url})
        assert resolved.resolve() == runtime["source"].resolve()


@pytest.mark.parametrize(
    "bad_url",
    [
        "https://example.com/image.png",
        "http://127.0.0.1:2077/api/asset-registry/assets/qin792_asset/media",
        "http://169.254.169.254/latest/meta-data/",
        "http://[::1]:2077/api/asset-registry/assets/qin792_asset/media",
        "//evil.example/api/asset-registry/assets/qin792_asset/media",
        "file:///etc/passwd",
        "/etc/passwd",
        "/api/auth/session",
        "/api/asset-registry/assets/../../auth/auth.sqlite3/media",
        "/api/asset-registry/assets/..%2F..%2Fsecret/media",
        "\\api\\asset-registry\\assets\\qin792_asset\\media",
    ],
)
def test_external_or_uncontrolled_url_rejected_without_outbound_request(
    tmp_path: Path, monkeypatch: Any, bad_url: str
) -> None:
    _setup_runtime(tmp_path, monkeypatch)

    outbound_calls: list[Any] = []

    def _forbid_network(*args: Any, **kwargs: Any) -> Any:
        outbound_calls.append((args, kwargs))
        raise AssertionError("禁止发起任何服务端出网请求")

    monkeypatch.setattr(socket, "create_connection", _forbid_network)

    app = create_app()
    with TestClient(app) as client:
        resp = client.get(
            "/api/media-preview",
            headers=AUTH,
            params={"url": bad_url, "w": "256"},
        )
        assert resp.status_code in (400, 403), (bad_url, resp.status_code, resp.text)
        body = resp.json()
        assert body["detail"]["code"] == "INVALID_REQUEST"
        assert outbound_calls == []

    with pytest.raises(CleanroomException) as exc_info:
        media_repo._resolve_input({"url": bad_url})
    assert exc_info.value.status_code in (400, 403)
    assert outbound_calls == []


def test_controlled_url_missing_asset_fails_closed(
    tmp_path: Path, monkeypatch: Any
) -> None:
    _setup_runtime(tmp_path, monkeypatch)
    app = create_app()
    with TestClient(app) as client:
        resp = client.get(
            "/api/media-preview",
            headers=AUTH,
            params={"url": "/api/asset-registry/assets/nonexistent_id/media", "w": "256"},
        )
        assert resp.status_code in (404, 503)


def _minimal_rgb_psd(width: int = 16, height: int = 16) -> bytes:
    header = struct.pack(">4sH6sHHIIH", b"8BPS", 1, b"\x00" * 6, 3, height, width, 8, 3)
    pixels = bytes([180] * (width * height) + [120] * (width * height) + [70] * (width * height))
    return header + struct.pack(">IIIH", 0, 0, 0, 0) + pixels


def _make_asset_record(asset_id: str, path: Path, kind: str, w: int = 0, h: int = 0) -> dict[str, Any]:
    root_id, canonical = storage.location_identity(path)
    info = path.stat()
    meta: dict[str, Any] = {}
    if w > 0 and h > 0:
        meta = {"width": w, "height": h}
    return {
        "id": asset_id,
        "asset_id": asset_id,
        "name": path.name,
        "kind": kind,
        "display_path": str(path),
        "root_id": root_id,
        "storage_root_id": root_id,
        "canonical_relpath": canonical,
        "size_bytes": int(info.st_size),
        "natural_w": w,
        "natural_h": h,
        "width": w,
        "height": h,
        "scan_version": {
            "size_bytes": int(info.st_size),
            "mtime_ns": int(info.st_mtime_ns),
            "ino": int(getattr(info, "st_ino", 0) or 0),
            "dev": int(getattr(info, "st_dev", 0) or 0),
        },
        "version": 1,
        "created_at": "2026-12-26T00:00:00Z",
        "updated_at": "2026-12-26T00:00:00Z",
        "hidden": False,
        "archived": False,
        "is_remote": False,
        "metadata": meta,
        "tags": [],
        "relations": [],
    }


def test_psd_asset_media_preview_returns_200_webp(
    tmp_path: Path, monkeypatch: Any
) -> None:
    runtime = _setup_runtime(tmp_path, monkeypatch)
    psd_path = runtime["roots"] / "layer_test.psd"
    psd_path.write_bytes(_minimal_rgb_psd(16, 16))
    raw = asset_repo._blank()
    raw["assets"] = {"psd_1": _make_asset_record("psd_1", psd_path, "project_file", 16, 16)}
    storage.save(asset_repo.NS_REGISTRY, raw)
    asset_repo._REGISTRY_SNAPSHOT_CACHE = None
    asset_repo._SNAPSHOT_PATHS_CACHE = None

    app = create_app()
    with TestClient(app) as client:
        resp = client.get("/api/media-preview", headers=AUTH, params={"asset_id": "psd_1", "w": "2048"})
        assert resp.status_code == 200
        assert "image/webp" in resp.headers.get("content-type", "")
        assert len(resp.content) > 0


@pytest.mark.browser
def test_qin_792_browser_progressive_preview_psd_and_unsupported_matrix(
    tmp_path: Path, monkeypatch: Any
) -> None:
    from playwright_support import launch_chromium, open_playwright

    browser_api = pytest.importorskip("playwright.sync_api")
    runtime = _setup_runtime(tmp_path, monkeypatch)
    roots = runtime["roots"]

    big_png = roots / "hero_3200x1800.png"
    big_png.write_bytes(_png((48, 92, 148), size=(3200, 1800)))
    ratio_png = roots / "ratio_4x3_no_dim.png"
    ratio_png.write_bytes(_png((110, 80, 150), size=(2400, 1800)))
    err_png = roots / "broken_orig_err.png"
    err_png.write_bytes(_png((160, 70, 70), size=(2400, 1350)))
    psd_file = roots / "layer_test.psd"
    psd_file.write_bytes(_minimal_rgb_psd(16, 16))
    frameref_file = roots / "shot.frameref"
    frameref_file.write_bytes(b"FRAMEREF_BIN\x00\x01\x02")
    zip_file = roots / "pack.zip"
    zip_file.write_bytes(b"PK\x03\x04\x14\x00\x00\x00")

    raw = asset_repo._blank()
    raw["assets"] = {
        "big_1": _make_asset_record("big_1", big_png, "image", 3200, 1800),
        "ratio_1": _make_asset_record("ratio_1", ratio_png, "image", 0, 0),
        "err_1": _make_asset_record("err_1", err_png, "image", 2400, 1350),
        "psd_1": _make_asset_record("psd_1", psd_file, "project_file", 16, 16),
        "fr_1": _make_asset_record("fr_1", frameref_file, "image", 0, 0),
        "zip_1": _make_asset_record("zip_1", zip_file, "text", 0, 0),
    }
    storage.save(asset_repo.NS_REGISTRY, raw)
    asset_repo._REGISTRY_SNAPSHOT_CACHE = None
    asset_repo._SNAPSHOT_PATHS_CACHE = None

    app = create_app()
    with TestClient(app) as client:
        big_preview_resp = client.get("/api/media-preview", headers=AUTH, params={"asset_id": "big_1", "w": "2048"})
        assert big_preview_resp.status_code == 200
        big_orig_resp = client.get("/api/asset-registry/assets/big_1/media", headers=AUTH)
        assert big_orig_resp.status_code == 200

        asset_content_hits: list[str] = []
        psd_media_hits: list[str] = []
        stall_preview = threading.Event()
        stall_original = threading.Event()
        stall_ratio_original = threading.Event()
        stall_preview.set()
        stall_original.set()
        stall_ratio_original.set()
        pending_routes: dict[str, list[Any]] = {"preview": [], "original": [], "ratio_original": []}

        def handle_route(route: Any) -> None:
            req = route.request
            url = req.url
            if not url.startswith("http://testserver"):
                route.abort()
                return
            path = url[len("http://testserver"):]
            if path.startswith("/api/asset-content"):
                asset_content_hits.append(path)
            if path.startswith("/api/asset-registry/assets/psd_1/media"):
                psd_media_hits.append(path)
            if path.startswith("/api/asset-registry/assets/err_1/media"):
                route.fulfill(status=500, headers={"content-type": "text/plain"}, body=b"original failed")
                return
            if "/api/media-preview" in path and "asset_id=big_1" in path and not stall_preview.is_set():
                pending_routes["preview"].append(route)
                return
            if path.startswith("/api/asset-registry/assets/big_1/media") and not stall_original.is_set():
                pending_routes["original"].append(route)
                return
            if path.startswith("/api/asset-registry/assets/ratio_1/media") and not stall_ratio_original.is_set():
                pending_routes["ratio_original"].append(route)
                return
            headers = {k: v for k, v in req.headers.items() if k.lower() not in ("host", "content-length")}
            headers.update(AUTH)
            resp = client.request(req.method, path, headers=headers, content=req.post_data_buffer or None)
            route.fulfill(status=resp.status_code, headers=dict(resp.headers), body=resp.content)

        with open_playwright(browser_api) as p:
            browser = launch_chromium(p)
            context = browser.new_context(viewport={"width": 1440, "height": 900})
            page = context.new_page()
            page_errors: list[str] = []
            page.on("pageerror", lambda err: page_errors.append(str(err)))
            page.route("**/*", handle_route)

            page.goto("http://testserver/static/asset-manager.html?embedded=1", wait_until="networkidle")
            page.wait_for_selector(".asset-card", timeout=15000)

            def open_media_canvas_for(name: str) -> None:
                page.locator(".asset-card", has_text=name).first.dblclick()
                page.wait_for_selector(".asset-detail-viewer", timeout=10000)
                enter_btn = page.locator("[data-detail-enter-reference-canvas]")
                if enter_btn.count() > 0 and enter_btn.first.is_visible():
                    enter_btn.first.click()
                page.wait_for_selector("[data-detail-media-canvas-viewport]", timeout=10000)

            # 1. 渐进加载三阶段（含预览期外部重渲染，验证 M3 & M4 & O1 反缩放可读性）
            stall_preview.clear()
            stall_original.clear()
            open_media_canvas_for("hero_3200x1800.png")
            page.wait_for_selector("img[data-detail-media-original-src]", timeout=10000)
            page.wait_for_timeout(150)

            read_stage_js = """() => import('/static/js/modules/asset-manager.js').then(m => {
                const img = document.querySelector('img[data-detail-media-original-src]');
                const badge = document.querySelector('[data-detail-progressive-badge]');
                const clip = document.querySelector('.asset-detail-media-node-clip');
                const br = badge ? badge.getBoundingClientRect() : null;
                return {
                    imgSrc: img ? img.getAttribute('src') : null,
                    progressiveState: img ? img.dataset.detailMediaProgressive : null,
                    natural: img ? {w: img.naturalWidth, h: img.naturalHeight, complete: img.complete} : null,
                    layoutBox: m.detailViewerState?.mediaCanvasLayout?.big_1 || null,
                    mediaCanvasScale: m.detailViewerState?.mediaCanvasScale ?? null,
                    clipAspectAttr: clip ? clip.hasAttribute('data-detail-media-aspect') : false,
                    clipPosition: clip ? getComputedStyle(clip).position : null,
                    badge: badge ? {hidden: badge.hidden, state: badge.dataset.state, text: badge.textContent.trim(), width: br ? Math.round(br.width) : 0, height: br ? Math.round(br.height) : 0} : null,
                };
            })"""

            stage_a = page.evaluate(read_stage_js)
            assert stage_a["progressiveState"] == "loading"
            assert stage_a["layoutBox"]["width"] == 3200
            assert stage_a["layoutBox"]["height"] == 1800
            assert stage_a["clipAspectAttr"] is True
            assert stage_a["clipPosition"] == "relative"
            assert stage_a["badge"]["hidden"] is False

            # 放行 2048 预览，继续挂起原图（模拟 300ms 慢原图）
            stall_preview.set()
            while pending_routes["preview"]:
                pending_routes["preview"].pop(0).fulfill(
                    status=200, headers=dict(big_preview_resp.headers), body=big_preview_resp.content
                )
            page.wait_for_function(
                "() => { const i = document.querySelector('img[data-detail-media-original-src]'); return i && i.complete && i.naturalWidth > 0; }",
                timeout=10000,
            )
            page.wait_for_timeout(300)
            stage_b = page.evaluate(read_stage_js)
            assert stage_b["layoutBox"]["width"] == 3200, stage_b
            assert stage_b["layoutBox"]["height"] == 1800, stage_b
            assert abs(stage_b["mediaCanvasScale"] - stage_a["mediaCanvasScale"]) < 1e-6, (stage_a, stage_b)
            assert stage_b["badge"]["hidden"] is False
            assert stage_b["badge"]["height"] >= 18, f"O1 角标反缩放后必须清晰可读: {stage_b['badge']}"

            # 在原图到达前主动触发一次整页重渲染，验证新可见角标在原图到达后仍必收敛（M3）
            page.evaluate("() => import('/static/js/modules/asset-manager/preview.js').then(p => p.renderDetailViewer())")
            page.wait_for_timeout(100)

            stall_original.set()
            while pending_routes["original"]:
                pending_routes["original"].pop(0).fulfill(
                    status=200, headers=dict(big_orig_resp.headers), body=big_orig_resp.content
                )
            page.wait_for_function(
                "() => { const i = document.querySelector('img[data-detail-media-original-src]'); return i && i.dataset.detailMediaProgressive === 'original'; }",
                timeout=10000,
            )
            page.wait_for_timeout(150)
            stage_c = page.evaluate(read_stage_js)
            assert stage_c["progressiveState"] == "original"
            assert stage_c["imgSrc"] == "/api/asset-registry/assets/big_1/media"
            assert stage_c["layoutBox"]["width"] == 3200
            assert stage_c["layoutBox"]["height"] == 1800
            assert abs(stage_c["mediaCanvasScale"] - stage_a["mediaCanvasScale"]) < 1e-6
            assert stage_c["badge"]["hidden"] is True
            assert stage_c["badge"]["state"] == "done"

            page.keyboard.press("Escape")
            page.wait_for_timeout(100)

            # 1b. B2 跨纵横比（width/height=0 默认 16:10 框 + 4:3 实际图）：Stage B article 与 clip 同为 4:3，零底部留白
            stall_ratio_original.clear()
            open_media_canvas_for("ratio_4x3_no_dim.png")
            page.wait_for_function(
                "() => { const i = document.querySelector('img[data-detail-media-original-src]'); return i && i.complete && i.naturalWidth > 0; }",
                timeout=10000,
            )
            page.wait_for_timeout(150)
            ratio_geom = page.evaluate("""() => {
                const art = document.querySelector('[data-detail-media-canvas-node]');
                const clip = document.querySelector('.asset-detail-media-node-clip');
                const ar = art.getBoundingClientRect();
                const cr = clip.getBoundingClientRect();
                return {
                    articleRatio: ar.width / ar.height,
                    clipRatio: cr.width / cr.height,
                    heightGap: Math.abs(ar.height - cr.height),
                    clipAspectStyle: clip.style.aspectRatio,
                };
            }""")
            assert abs(ratio_geom["articleRatio"] - 4 / 3) < 0.03, ratio_geom
            assert abs(ratio_geom["clipRatio"] - 4 / 3) < 0.03, ratio_geom
            assert ratio_geom["heightGap"] <= 4.0, ratio_geom
            # 关闭详情（B4）应清理挂起的原图升级且不报错
            page.keyboard.press("Escape")
            page.wait_for_timeout(100)
            stall_ratio_original.set()
            while pending_routes["ratio_original"]:
                pending_routes["ratio_original"].pop(0).abort()

            # 1c. B1 error 态 + 整页重渲染：原图 500 失败后重渲染，角标必须维持 error 态（不退回 loading）
            open_media_canvas_for("broken_orig_err.png")
            page.wait_for_function(
                "() => { const i = document.querySelector('img[data-detail-media-original-src]'); return i && i.dataset.detailMediaProgressive === 'error'; }",
                timeout=10000,
            )
            page.evaluate("() => import('/static/js/modules/asset-manager/preview.js').then(p => p.renderDetailViewer())")
            page.wait_for_timeout(150)
            err_rerender = page.evaluate("""() => {
                const img = document.querySelector('img[data-detail-media-original-src]');
                const badge = document.querySelector('[data-detail-progressive-badge]');
                return {
                    progressiveState: img ? img.dataset.detailMediaProgressive : null,
                    badgeHidden: badge ? badge.hidden : null,
                    badgeState: badge ? badge.dataset.state : null,
                    badgeText: badge ? badge.textContent.trim() : null,
                };
            }""")
            assert err_rerender["progressiveState"] == "error", err_rerender
            assert err_rerender["badgeHidden"] is False, err_rerender
            assert err_rerender["badgeState"] == "error", err_rerender
            assert "原图加载失败，已保留预览图" in (err_rerender["badgeText"] or ""), err_rerender
            page.keyboard.press("Escape")
            page.wait_for_timeout(100)

            # 2. B3 .psd 双击直出 w=2048 WebP 预览，零 /media 裸原图预载、零错误角标、零 /api/asset-content
            open_media_canvas_for("layer_test.psd")
            page.wait_for_selector(".asset-detail-viewer", timeout=10000)
            page.wait_for_timeout(200)
            psd_ui = page.evaluate("""() => {
                const v = document.querySelector('.asset-detail-viewer');
                const img = v?.querySelector('img');
                const badge = v?.querySelector('[data-detail-progressive-badge]');
                return {
                    className: v?.className || '',
                    hasUnsupported: Boolean(v?.querySelector('[data-detail-unsupported-card]')),
                    imgSrc: img?.getAttribute('src') || null,
                    hasOriginalSrcAttr: Boolean(img?.hasAttribute('data-detail-media-original-src')),
                    hasBadge: Boolean(badge),
                };
            }""")
            assert "asset-detail-type-image" in psd_ui["className"], psd_ui
            assert psd_ui["hasUnsupported"] is False
            assert psd_ui["imgSrc"] is not None and "/api/media-preview?" in psd_ui["imgSrc"] and "asset_id=psd_1" in psd_ui["imgSrc"], psd_ui
            assert psd_ui["hasOriginalSrcAttr"] is False, psd_ui
            assert psd_ui["hasBadge"] is False, psd_ui
            assert psd_media_hits == [], f".psd 不得发起 /media 裸原图预载: {psd_media_hits}"
            page.keyboard.press("Escape")
            page.wait_for_timeout(100)

            # 3. 4 宽 × 2 主题：.frameref 不支持卡片居中、不裁切、禁用编辑图片、零 /api/asset-content
            matrix = []
            for theme in ("dark", "light"):
                page.evaluate(f"() => document.documentElement.setAttribute('data-theme', '{theme}')")
                for w in (724, 900, 1440, 1920):
                    page.set_viewport_size({"width": w, "height": 900})
                    card = page.locator(".asset-card", has_text="shot.frameref").first
                    card.click()
                    page.wait_for_timeout(50)
                    card.dblclick()
                    page.wait_for_selector("[data-detail-unsupported-card]", timeout=10000)
                    page.wait_for_timeout(80)
                    row = page.evaluate("""() => {
                        const stage = document.querySelector('.asset-detail-stage');
                        const c = document.querySelector('[data-detail-unsupported-card]');
                        const fb = document.querySelector('.asset-detail-thumbnail-fallback');
                        const sr = stage.getBoundingClientRect();
                        const cr = c.getBoundingClientRect();
                        const cs = getComputedStyle(fb);
                        return {
                            title: c.querySelector('.asset-detail-unsupported-title')?.textContent?.trim() || '',
                            cardWidth: Math.round(cr.width),
                            centerDeltaX: Math.round(Math.abs((cr.left + cr.width / 2) - (sr.left + sr.width / 2)) * 100) / 100,
                            cardInsideStage: cr.left >= sr.left - 1 && cr.right <= sr.right + 1,
                            bg: cs.backgroundColor,
                            color: cs.color,
                            editBtnCount: document.querySelectorAll('[data-detail-media-context-action="edit-image"]').length,
                        };
                    }""")
                    assert row["cardInsideStage"] is True, (theme, w, row)
                    assert row["centerDeltaX"] <= 1.0, (theme, w, row)
                    assert row["editBtnCount"] == 0, (theme, w, row)
                    matrix.append({"theme": theme, "width": w, **row})
                    page.keyboard.press("Escape")
                    page.wait_for_timeout(60)

            assert asset_content_hits == []
            assert page_errors == []
            print("QIN792_BROWSER_READBACK=" + json.dumps({"stageA": stage_a, "stageB": stage_b, "stageC": stage_c, "psd_ui": psd_ui, "matrix": matrix}, ensure_ascii=False))
            browser.close()
