"""QIN-693（#894）参考/详情媒体画布粘贴：真实 Chrome 产品页契约。

审核要求（PR #896 r1）：官方 jsdom 用例走 createAssetViewHost / StubDocument，
getBoundingClientRect 恒为 0，不能充当四宽双主题产品页证据。本文件按仓内既有
TestClient + Playwright ``channel="chrome"`` 模式，在真实 ``assets.html`` 外壳上
打开详情媒体画布、派发产品页 paste 监听，并在 724/900/1440/1920 × dark/light
下读取真实布局、选中态与顶栏状态。
"""

from __future__ import annotations

import io
from pathlib import Path
from typing import Any
from urllib.parse import urlsplit

import pytest
from fastapi.testclient import TestClient
from PIL import Image
from playwright_support import (
    browser_channel_available,
    launch_chromium,
    open_playwright,
)

from gw.api.app import create_app
from gw.asset_registry import repository as asset_repo
from gw.core import storage
from gw.media import repository as media_repo

pytestmark = [
    pytest.mark.browser,
    pytest.mark.skipif(
        not browser_channel_available(),
        reason="系统 Chrome 与 Playwright 自带内核均不可用；先安装其一（python -m playwright install chromium）或安装系统 Chrome",
    ),
]


AUTH = {"Authorization": "Bearer cleanroom-test", "X-User-Role": "editor"}
PAGE_URL = "http://testserver/static/pages/assets.html"
ASSET_ID = "qin693_canvas_source"
WIDTHS = (724, 900, 1440, 1920)
THEMES = ("dark", "light")
SUCCESS_STATUS = "已粘贴并导入当前素材库"
OLD_UPLOAD_STATUS = "缺少素材来源目录"
IMPORT_PATH = "/api/asset-registry/assets/import"
UPLOAD_PATH = "/api/local-assets/upload"


def _png(color: tuple[int, int, int], size: tuple[int, int] = (96, 64)) -> bytes:
    buffer = io.BytesIO()
    Image.new("RGB", size, color).save(buffer, format="PNG")
    return buffer.getvalue()


def _runtime(tmp_path: Path, monkeypatch: Any) -> dict[str, Path]:
    data = tmp_path / "data"
    roots = tmp_path / "roots"
    data.mkdir()
    roots.mkdir()
    source = roots / "qin693-source.png"
    source.write_bytes(_png((24, 64, 120)))
    monkeypatch.setenv("GW_RUNTIME_MODE", "test")
    monkeypatch.setenv("GW_AUTH_MODE", "local")
    monkeypatch.setenv("GW_DATA_DIR", str(data))
    monkeypatch.setenv("GW_LOCAL_AUTH_DB", str(tmp_path / "auth" / "auth.sqlite3"))
    monkeypatch.setenv("GW_VIDEO_DATA_DIR", str(tmp_path / "video"))
    monkeypatch.setenv("GW_ALLOWED_ROOTS", str(roots))
    monkeypatch.setenv("GW_DISABLE_AGENT_INTEGRATION", "1")
    media_repo.patch_thumbnail_settings(
        {"mode": "source", "directory": "", "cache_folder": "god-cache", "width": 256, "format": "webp"}
    )
    media_repo.reset_preview_cache_stats()
    return {"data": data, "roots": roots, "source": source}


def _save_source_asset(runtime: dict[str, Path]) -> dict[str, Any]:
    root_id, canonical = storage.location_identity(runtime["source"])
    info = runtime["source"].stat()
    asset = {
        "id": ASSET_ID,
        "asset_id": ASSET_ID,
        "name": "qin693-source.png",
        "kind": "image",
        "display_path": str(runtime["source"]),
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
        "created_at": "2026-12-03T00:00:00Z",
        "updated_at": "2026-12-03T00:00:00Z",
        "hidden": False,
        "archived": False,
        "is_remote": False,
        "metadata": {},
        "tags": [],
        "relations": [],
    }
    raw = asset_repo._blank()
    raw["assets"] = {ASSET_ID: asset}
    storage.save(asset_repo.NS_REGISTRY, raw)
    asset_repo._REGISTRY_SNAPSHOT_CACHE = None
    asset_repo._SNAPSHOT_PATHS_CACHE = None
    return asset


def _serve_product(client: TestClient, route: Any, recorded: dict[str, list]) -> None:
    parsed = urlsplit(route.request.url)
    if parsed.hostname != "testserver":
        route.abort()
        return
    path = parsed.path
    if path == IMPORT_PATH:
        recorded["imports"].append(
            {
                "method": route.request.method,
                "path": path,
                "content_type": route.request.headers.get("content-type") or "",
            }
        )
    if path == UPLOAD_PATH:
        recorded["uploads"].append({"method": route.request.method, "path": path})
    headers = {
        "authorization": AUTH["Authorization"],
        "x-user-role": AUTH["X-User-Role"],
    }
    for name in ("accept", "content-type", "if-none-match", "cookie"):
        value = route.request.headers.get(name)
        if value:
            headers[name] = value
    request_path = path + ("?" + parsed.query if parsed.query else "")
    body = route.request.post_data_buffer
    response = client.request(
        route.request.method,
        request_path,
        headers=headers,
        content=body,
    )
    response_headers = {"content-type": response.headers.get("content-type", "text/plain")}
    for name in ("cache-control", "etag", "vary", "location"):
        value = response.headers.get(name)
        if value:
            response_headers[name] = value
    route.fulfill(status=response.status_code, body=response.content, headers=response_headers)


def _asset_frame(page):
    page.locator("#assetVaultFrame").wait_for(state="attached", timeout=30_000)
    frame = page.frame_locator("#assetVaultFrame")
    frame.locator("#assetManagerRoot").wait_for(state="attached", timeout=40_000)
    return frame


def _open_shell(page, theme: str = "dark") -> None:
    page.add_init_script(
        "localStorage.setItem('studio_theme', %s);"
        "localStorage.setItem('canvas_theme', %s);"
        "localStorage.setItem('theme', %s);" % ((repr(theme),) * 3)
    )
    page.goto(PAGE_URL, wait_until="domcontentloaded")
    page.wait_for_function("!window.GWAuthGate || window.GWAuthGate.loaded === true")
    page.locator("#assetVaultStatus").wait_for(state="attached", timeout=30_000)


def _apply_theme(page, theme: str) -> None:
    page.evaluate(
        """theme => {
            localStorage.setItem('studio_theme', theme);
            localStorage.setItem('canvas_theme', theme);
            localStorage.setItem('theme', theme);
            if (window.StudioTheme && typeof window.StudioTheme.set === 'function') {
                window.StudioTheme.set(theme);
            } else {
                document.documentElement.setAttribute('data-theme', theme);
                document.documentElement.classList.toggle('theme-light', theme === 'light');
            }
        }""",
        theme,
    )
    # 主题由外壳广播到内嵌库；若广播未达，直接在 iframe 文档上对齐 data-theme。
    page.wait_for_function(
        "theme => document.documentElement.getAttribute('data-theme') === theme",
        arg=theme,
        timeout=10_000,
    )
    page.evaluate(
        """theme => {
            const frame = document.getElementById('assetVaultFrame');
            const doc = frame && frame.contentDocument;
            if (!doc) return;
            const win = frame.contentWindow;
            if (win && win.StudioTheme && typeof win.StudioTheme.apply === 'function') {
                win.StudioTheme.apply(theme);
            } else {
                doc.documentElement.setAttribute('data-theme', theme);
                doc.documentElement.classList.toggle('theme-light', theme === 'light');
            }
        }""",
        theme,
    )
    page.wait_for_function(
        """theme => {
            const frame = document.getElementById('assetVaultFrame');
            const doc = frame && frame.contentDocument;
            return doc && doc.documentElement.getAttribute('data-theme') === theme;
        }""",
        arg=theme,
        timeout=10_000,
    )


def _canvas_snapshot(page) -> dict[str, Any]:
    return page.evaluate(
        """() => {
            const frame = document.getElementById('assetVaultFrame');
            const doc = frame && frame.contentDocument;
            if (!doc) return {error: 'missing-frame'};
            const viewport = doc.querySelector('[data-detail-media-canvas-viewport]');
            if (!viewport) return {error: 'missing-viewport'};
            const vp = viewport.getBoundingClientRect();
            const objects = [...doc.querySelectorAll('[data-detail-media-object]')].map(node => {
                const rect = node.getBoundingClientRect();
                const style = getComputedStyle(node);
                return {
                    id: node.getAttribute('data-detail-media-object') || '',
                    selected: node.classList.contains('is-selected'),
                    ariaSelected: node.getAttribute('aria-selected'),
                    outline: style.outline,
                    outlineColor: style.outlineColor,
                    borderColor: style.borderColor,
                    width: rect.width,
                    height: rect.height,
                    visible: rect.width > 1 && rect.height > 1
                        && style.visibility !== 'hidden'
                        && style.display !== 'none'
                        && style.opacity !== '0',
                    withinCanvas: rect.right > vp.left && rect.left < vp.right
                        && rect.bottom > vp.top && rect.top < vp.bottom,
                };
            });
            return {
                theme: doc.documentElement.getAttribute('data-theme'),
                viewport: {width: vp.width, height: vp.height, left: vp.left, top: vp.top, right: vp.right, bottom: vp.bottom},
                objects,
            };
        }"""
    )


def _status_snapshot(page) -> dict[str, Any]:
    return page.evaluate(
        """() => {
            const status = document.getElementById('assetVaultStatus');
            const runner = status && status.querySelector('[data-gw-topbar-runner]');
            const node = runner || status;
            if (!node) return {error: 'missing-status', text: '', theme: document.documentElement.getAttribute('data-theme')};
            const rect = node.getBoundingClientRect();
            const style = getComputedStyle(node);
            return {
                text: (node.textContent || '').trim(),
                theme: document.documentElement.getAttribute('data-theme'),
                width: rect.width,
                height: rect.height,
                visible: rect.width > 1 && rect.height > 1
                    && style.visibility !== 'hidden'
                    && style.display !== 'none'
                    && style.opacity !== '0',
                withinWindow: rect.left >= -1
                    && rect.top >= -1
                    && rect.right <= window.innerWidth + 1
                    && rect.bottom <= window.innerHeight + 1,
            };
        }"""
    )


def _assert_success_layout(canvas: dict[str, Any], status: dict[str, Any], width: int, theme: str) -> None:
    label = f"{width}/{theme}"
    assert canvas.get("error") is None, f"{label} 画布快照失败：{canvas}"
    assert status.get("error") is None, f"{label} 顶栏快照失败：{status}"
    assert canvas.get("theme") == theme, f"{label} 画布主题：{canvas}"
    assert status.get("theme") == theme, f"{label} 外壳主题：{status}"
    assert canvas["viewport"]["width"] > 0 and canvas["viewport"]["height"] > 0, f"{label} 视口塌陷：{canvas}"
    objects = canvas.get("objects") or []
    assert len(objects) >= 2, f"{label} 粘贴后应至少有原对象与新对象：{canvas}"
    selected = [item for item in objects if item["selected"]]
    unselected = [item for item in objects if not item["selected"]]
    assert len(selected) == 1, f"{label} 应恰好选中新对象：{canvas}"
    assert unselected, f"{label} 应保留未选中的原对象：{canvas}"
    assert selected[0]["ariaSelected"] == "true", f"{label} 选中态 aria：{selected[0]}"
    assert all(item["ariaSelected"] in ("false", None, "") or item["selected"] for item in unselected)
    assert selected[0]["visible"] and selected[0]["withinCanvas"], f"{label} 选中对象不可见或溢出：{selected[0]}"
    assert unselected[0]["visible"] and unselected[0]["withinCanvas"], f"{label} 未选中对象不可见或溢出：{unselected[0]}"
    assert selected[0]["outlineColor"] != unselected[0]["outlineColor"], (
        f"{label} 选中态与未选中态 outline 无法区分：selected={selected[0]} unselected={unselected[0]}"
    )
    # 完成态顶栏约 4s 后回空闲「准备就绪」，这是外壳既有 TTL，不是粘贴失败。
    # 矩阵里只要求顶栏槽位可见、不溢出、不再出现旧上传错误；成功文案在粘贴后立即另验。
    assert SUCCESS_STATUS in status["text"] or status["text"] == "准备就绪", (
        f"{label} 顶栏文案异常：{status}"
    )
    assert OLD_UPLOAD_STATUS not in status["text"], f"{label} 顶栏仍出现旧上传错误：{status}"
    assert "god-images" not in status["text"], f"{label} 顶栏不应再提 god-images：{status}"
    assert status["visible"] and status["withinWindow"], f"{label} 顶栏状态不可见或溢出：{status}"


def test_ref_canvas_paste_imports_on_real_chrome_product_page(tmp_path: Path, monkeypatch: Any) -> None:
    """真实产品页粘贴走注册表导入，并在四宽双主题下保持对象、选中态与顶栏可见。"""
    runtime = _runtime(tmp_path, monkeypatch)
    source = _save_source_asset(runtime)
    assert source["storage_root_id"]
    paste_png = _png((200, 40, 40), (80, 48))
    browser_api = pytest.importorskip("playwright.sync_api")
    recorded: dict[str, list] = {"imports": [], "uploads": []}
    with TestClient(create_app()) as client, open_playwright(browser_api) as playwright:
        try:
            browser = launch_chromium(playwright)
        except browser_api.Error as exc:
            pytest.skip(f"系统 Chrome 与自带内核均不可启动，真实产品页粘贴证据未取得：{exc}")
        try:
            context = browser.new_context(viewport={"width": 1440, "height": 900})
            page = context.new_page()
            page.route("**/*", lambda route: _serve_product(client, route, recorded))
            _open_shell(page, theme="dark")
            frame = _asset_frame(page)
            card = frame.locator(f'[data-registry-card="{ASSET_ID}"]')
            card.wait_for(state="visible", timeout=40_000)
            # 产品入口：在资产总览选中卡片后按反引号（Backquote）。主文件键盘委托会
            # gwCall('preview', 'showDetailPreview')，先加载延后的 preview 域再打开
            # 详情媒体画布。嵌入式金库总览默认不渲染详情面板，不能依赖放大预览按钮；
            # 也不能在 preview 域加载前只派发 dblclick。
            card.click()
            frame.locator(f'[data-registry-card="{ASSET_ID}"].active').wait_for(state="visible", timeout=20_000)
            card.press("Backquote")
            enter_canvas = frame.locator("[data-detail-enter-reference-canvas]")
            enter_canvas.wait_for(state="visible", timeout=30_000)
            enter_canvas.click(timeout=20_000)
            frame.locator("[data-detail-media-canvas-viewport]").wait_for(state="visible", timeout=30_000)
            frame.locator(f'[data-detail-media-object="{ASSET_ID}"]').wait_for(state="visible", timeout=20_000)

            # 证明无旧 dirs.local 依赖：页面未设置该值时粘贴仍须成功。
            dirs_local = page.evaluate(
                """() => {
                    const frame = document.getElementById('assetVaultFrame');
                    const win = frame && frame.contentWindow;
                    try {
                        const raw = win && win.localStorage && win.localStorage.getItem('dirs');
                        return raw;
                    } catch (error) {
                        return null;
                    }
                }"""
            )
            assert dirs_local in (None, "", "null", "{}"), dirs_local

            import_before = len(recorded["imports"])
            upload_before = len(recorded["uploads"])
            objects_before = frame.locator("[data-detail-media-object]").count()
            assert objects_before >= 1

            page.evaluate(
                """async pngBytes => {
                    const frame = document.getElementById('assetVaultFrame');
                    const doc = frame.contentDocument;
                    const bytes = Uint8Array.from(pngBytes);
                    const file = new File([bytes], '粘贴图片.png', {type: 'image/png'});
                    const dataTransfer = new DataTransfer();
                    dataTransfer.items.add(file);
                    const event = new Event('paste', {bubbles: true, cancelable: true});
                    Object.defineProperty(event, 'clipboardData', {value: dataTransfer});
                    const viewport = doc.querySelector('[data-detail-media-canvas-viewport]');
                    if (viewport && typeof viewport.focus === 'function') viewport.focus({preventScroll: true});
                    doc.dispatchEvent(event);
                }""",
                list(paste_png),
            )

            page.wait_for_function(
                """expected => {
                    const status = document.getElementById('assetVaultStatus');
                    const runner = status && status.querySelector('[data-gw-topbar-runner]');
                    const text = ((runner || status) && (runner || status).textContent) || '';
                    return text.includes(expected);
                }""",
                arg=SUCCESS_STATUS,
                timeout=20_000,
            )
            frame.locator("[data-detail-media-object].is-selected").wait_for(state="visible", timeout=20_000)
            page.wait_for_function(
                """sourceId => {
                    const frame = document.getElementById('assetVaultFrame');
                    const doc = frame && frame.contentDocument;
                    if (!doc) return false;
                    const nodes = [...doc.querySelectorAll('[data-detail-media-object]')];
                    return nodes.length >= 2 && nodes.some(node => node.classList.contains('is-selected')
                        && node.getAttribute('data-detail-media-object') !== sourceId);
                }""",
                arg=ASSET_ID,
                timeout=20_000,
            )

            assert len(recorded["imports"]) == import_before + 1, recorded["imports"]
            assert all(entry["method"].upper() == "POST" for entry in recorded["imports"][import_before:])
            assert recorded["uploads"][upload_before:] == []
            # 导入已真实落盘：注册表冷读能看到新图片，且不是旧上传接口写入。
            raw = asset_repo.state().read()
            imported = [
                item
                for item_id, item in (raw.get("assets") or {}).items()
                if item_id != ASSET_ID and str(item.get("kind") or "") == "image"
            ]
            assert imported, "粘贴成功后注册表冷读应包含新导入的图片文件"

            first_status = _status_snapshot(page)
            first_canvas = _canvas_snapshot(page)
            _assert_success_layout(first_canvas, first_status, 1440, "dark")
            assert SUCCESS_STATUS in first_status["text"], first_status

            layout_cases = []
            for theme in THEMES:
                _apply_theme(page, theme)
                for width in WIDTHS:
                    page.set_viewport_size({"width": width, "height": 900})
                    page.wait_for_function(
                        """() => {
                            const frame = document.getElementById('assetVaultFrame');
                            const doc = frame && frame.contentDocument;
                            const viewport = doc && doc.querySelector('[data-detail-media-canvas-viewport]');
                            return viewport && viewport.getBoundingClientRect().width > 0;
                        }""",
                        timeout=15_000,
                    )
                    canvas = _canvas_snapshot(page)
                    status = _status_snapshot(page)
                    _assert_success_layout(canvas, status, width, theme)
                    layout_cases.append({"width": width, "theme": theme})

            assert {case["width"] for case in layout_cases} == set(WIDTHS)
            assert {case["theme"] for case in layout_cases} == set(THEMES)
            assert len(layout_cases) == len(WIDTHS) * len(THEMES)
        finally:
            browser.close()
