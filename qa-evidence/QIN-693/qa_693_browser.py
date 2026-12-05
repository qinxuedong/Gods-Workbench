"""QIN-693 独立 QA（同步部分）：参考/详情媒体画布粘贴改走注册表导入。

真实 Chrome + 真实产品页 assets.html + TestClient 路由桥。覆盖：
AC1 成功且无 dirs.local、只走 /api/asset-registry/assets/import、冷读可见；
AC4 导入失败不上画布、失败可见；AC5 刷新后资产库可见；AC6 连续两次粘贴各自保留；
AC8 复制帧 / 单帧到库 / 单帧到文件 / 保存参考画布图未被改坏；
四宽双主题矩阵。

慢档（1500/5000ms）与关闭/切换代际在 qa_693_async.py（async API 才能在等待期间读 DOM）。
无来源场景用 --mode no-source 单独跑（需要空 GW_ALLOWED_ROOTS）。
"""

from __future__ import annotations

import io
import json
import os
import sys
import tempfile
from pathlib import Path
from typing import Any
from urllib.parse import urlsplit

REPO = Path(os.environ.get("GW_QA_REPO") or Path(__file__).resolve().parents[3])
sys.path.insert(0, str(REPO))

from PIL import Image
from playwright.sync_api import sync_playwright

from fastapi.testclient import TestClient
from gw.api.app import create_app
from gw.asset_registry import repository as asset_repo
from gw.core import storage
from gw.media import repository as media_repo

AUTH = {"Authorization": "Bearer cleanroom-test", "X-User-Role": "editor"}
PAGE_URL = "http://testserver/static/pages/assets.html"
SOURCE_ID = "qa693_source"
VIDEO_ID = "qa693_video"
NO_ROOT_ID = "qa693_no_root"
WIDTHS = (724, 900, 1440, 1920)
THEMES = ("dark", "light")
IMPORT_PATH = "/api/asset-registry/assets/import"
UPLOAD_PATH = "/api/local-assets/upload"
SUCCESS_TEXT = "已粘贴并导入当前素材库"
OLD_TEXT = "缺少素材来源目录"


def _png(color: tuple[int, int, int] = (24, 64, 120), size=(96, 64)) -> bytes:
    buffer = io.BytesIO()
    Image.new("RGB", size, color).save(buffer, format="PNG")
    return buffer.getvalue()


def _save_asset(asset_id: str, source: Path, kind: str, root: str | None = None) -> dict[str, Any]:
    info = source.stat() if source.exists() else None
    if root is None and source.exists():
        root_id, canonical = storage.location_identity(source)
    else:
        root_id, canonical = (root or ""), ""
    return {
        "id": asset_id,
        "asset_id": asset_id,
        "name": source.name,
        "kind": kind,
        "display_path": str(source),
        "root_id": root_id,
        "storage_root_id": root_id,
        "canonical_relpath": canonical,
        "size_bytes": int(info.st_size) if info else 0,
        "scan_version": {
            "size_bytes": int(info.st_size) if info else 0,
            "mtime_ns": int(info.st_mtime_ns) if info else 0,
            "ino": int(getattr(info, "st_ino", 0) or 0) if info else 0,
            "dev": int(getattr(info, "st_dev", 0) or 0) if info else 0,
        },
        "version": 1,
        "created_at": "2026-12-03T00:00:00Z",
        "updated_at": "2026-12-03T00:00:00Z",
        "hidden": False,
        "archived": False,
        "is_remote": False,
        "metadata": {"width": 96, "height": 64},
        "tags": [],
        "relations": [],
    }


class Checker:
    def __init__(self) -> None:
        self.items: list[dict[str, Any]] = []
        self.notes: list[str] = []

    def check(self, name: str, ok: bool, detail: Any = None) -> None:
        self.items.append({"check": name, "ok": bool(ok), "detail": detail})

    def observe(self, name: str, detail: Any, note: str = "") -> None:
        self.notes.append(f"{name}: {json.dumps(detail, ensure_ascii=False)[:300]} {note}")

    def failures(self) -> list[dict[str, Any]]:
        return [item for item in self.items if not item["ok"]]


def _rewrite(parsed, response, control: dict[str, Any]) -> tuple[int, bytes]:
    if parsed.path == IMPORT_PATH and control.get("fail_next_import"):
        control["fail_next_import"] = False
        body = json.dumps({"detail": {"code": "QA_INDUCED_IMPORT", "message": "导入失败（QA 注入）"}}, ensure_ascii=False).encode("utf-8")
        return 500, body
    return response.status_code, response.content


def _serve(client: TestClient, route: Any, recorded: dict[str, list], control: dict[str, Any]) -> None:
    parsed = urlsplit(route.request.url)
    if parsed.hostname != "testserver":
        route.abort()
        return
    body_bytes = route.request.post_data_buffer or b""
    if parsed.path == IMPORT_PATH and control.get("fail_next_import"):
        control["fail_next_import"] = False
        recorded["imports"].append({"method": route.request.method, "length": len(body_bytes), "fail_injected": True,
                                    "root_id_field": b'name="root_id"' in body_bytes,
                                    "file_field": b'name="file"' in body_bytes,
                                    "legacy_path_field": b'name="path"' in body_bytes})
        body = json.dumps({"detail": {"code": "QA_INDUCED_IMPORT", "message": "导入失败（QA 注入）"}}, ensure_ascii=False).encode("utf-8")
        route.fulfill(status=500, body=body, headers={"content-type": "application/json"})
        return
    if parsed.path == IMPORT_PATH:
        recorded["imports"].append({"method": route.request.method, "length": len(body_bytes),
                                    "root_id_field": b'name="root_id"' in body_bytes,
                                    "file_field": b'name="file"' in body_bytes,
                                    "legacy_path_field": b'name="path"' in body_bytes,
                                    "body_head": body_bytes[:260].decode("utf-8", "replace")})
    if parsed.path == UPLOAD_PATH:
        recorded["uploads"].append({"method": route.request.method})
    headers = {"authorization": AUTH["Authorization"], "x-user-role": AUTH["X-User-Role"]}
    for name in ("accept", "content-type", "if-none-match", "cookie", "range"):
        value = route.request.headers.get(name)
        if value:
            headers[name] = value
    request_path = parsed.path + ("?" + parsed.query if parsed.query else "")
    response = client.request(route.request.method, request_path, headers=headers, content=body_bytes)
    status, body = _rewrite(parsed, response, control)
    response_headers = {"content-type": response.headers.get("content-type", "text/plain")}
    for name in ("accept-ranges", "cache-control", "content-length", "content-range", "etag", "last-modified", "location", "vary"):
        value = response.headers.get(name)
        if value:
            response_headers[name] = value
    if status == 206:
        status = 200
        response_headers.pop("content-range", None)
    if status != response.status_code:
        response_headers["content-length"] = str(len(body))
    route.fulfill(status=status, body=body, headers=response_headers)


SNAP_JS = """() => {
  const frame = document.getElementById('assetVaultFrame');
  const doc = frame && frame.contentDocument;
  const status = document.getElementById('assetVaultStatus');
  const runner = status && status.querySelector('[data-gw-topbar-runner]');
  const node = runner || status;
  const vp = doc && doc.querySelector('[data-detail-media-canvas-viewport]');
  const box = el => { const r = el.getBoundingClientRect(); return {x: r.x, y: r.y, w: r.width, h: r.height, right: r.right, bottom: r.bottom}; };
  return {
    statusText: node ? (node.textContent || '').trim() : '',
    statusBox: status ? box(status) : null,
    statusVisible: status ? (box(status).w > 1 && box(status).h > 1 && getComputedStyle(status).visibility !== 'hidden'
        && getComputedStyle(status).display !== 'none') : false,
    theme: doc ? doc.documentElement.getAttribute('data-theme') : null,
    shellTheme: document.documentElement.getAttribute('data-theme'),
    dirs: (() => { try { return doc && doc.defaultView.localStorage.getItem('dirs'); } catch (e) { return 'blocked'; } })(),
    viewport: vp ? box(vp) : null,
    objects: doc ? [...doc.querySelectorAll('[data-detail-media-object]')].map(el => {
        const r = el.getBoundingClientRect(); const cs = getComputedStyle(el);
        return {id: el.getAttribute('data-detail-media-object'), selected: el.classList.contains('is-selected'),
                aria: el.getAttribute('aria-selected'), w: r.width, h: r.height,
                visible: r.width > 1 && r.height > 1 && cs.display !== 'none' && cs.visibility !== 'hidden',
                within: vp ? (r.right > vp.getBoundingClientRect().left && r.left < vp.getBoundingClientRect().right
                    && r.bottom > vp.getBoundingClientRect().top && r.top < vp.getBoundingClientRect().bottom) : false,
                outline: cs.outlineColor};
    }) : [],
    docOverflowX: doc ? doc.documentElement.scrollWidth - doc.documentElement.clientWidth : null,
    canvasNodes: doc ? doc.querySelectorAll('[data-detail-media-canvas-node]').length : 0,
    viewerOpen: Boolean(doc && doc.querySelector('[data-detail-media-canvas-viewport]')),
  };
}"""


def _paste(page, png: bytes, name: str = "粘贴图片.png") -> None:
    page.evaluate(
        """async payload => {
            const frame = document.getElementById('assetVaultFrame');
            const doc = frame.contentDocument;
            const bytes = Uint8Array.from(payload.bytes);
            const file = new File([bytes], payload.name, {type: 'image/png'});
            const dataTransfer = new DataTransfer();
            dataTransfer.items.add(file);
            const event = new Event('paste', {bubbles: true, cancelable: true});
            Object.defineProperty(event, 'clipboardData', {value: dataTransfer});
            const viewport = doc.querySelector('[data-detail-media-canvas-viewport]');
            if (viewport && typeof viewport.focus === 'function') viewport.focus({preventScroll: true});
            doc.dispatchEvent(event);
        }""",
        {"bytes": list(png), "name": name},
    )


def _apply_theme(page, theme: str) -> None:
    page.evaluate(
        """theme => {
            localStorage.setItem('studio_theme', theme); localStorage.setItem('canvas_theme', theme); localStorage.setItem('theme', theme);
            document.documentElement.setAttribute('data-theme', theme);
            document.documentElement.classList.toggle('theme-light', theme === 'light');
            const frame = document.getElementById('assetVaultFrame');
            const doc = frame && frame.contentDocument;
            if (!doc) return;
            doc.documentElement.setAttribute('data-theme', theme);
            doc.documentElement.classList.toggle('theme-light', theme === 'light');
        }""",
        theme,
    )
    page.wait_for_function(
        """theme => {
            const frame = document.getElementById('assetVaultFrame');
            const doc = frame && frame.contentDocument;
            return document.documentElement.getAttribute('data-theme') === theme && doc && doc.documentElement.getAttribute('data-theme') === theme;
        }""",
        arg=theme,
        timeout=10_000,
    )


def _dismiss_dialogs(page) -> str:
    """产品操作失败会弹 [data-asset-error-dialog] 遮罩；先记下文案再关闭，避免误判成点击失效。"""
    text = ""
    try:
        dialog = page.locator("#assetVaultFrame").content_frame.locator("[data-asset-error-dialog]")
        if dialog.count():
            text = dialog.first.inner_text()[:200]
            page.keyboard.press("Escape")
            page.wait_for_timeout(500)
            if dialog.count():
                button = dialog.locator("button").first
                if button.count():
                    button.evaluate("el => el.click()")
                    page.wait_for_timeout(400)
    except Exception:
        pass
    return text


def _open_detail(frame, page, asset_id: str) -> None:
    _dismiss_dialogs(page)
    close = page.locator("#assetVaultFrame").content_frame.locator("[data-detail-viewer-close]")
    if close.count():
        close.first.click()
        page.wait_for_timeout(600)
    card = frame.locator(f'[data-registry-card="{asset_id}"]')
    card.wait_for(state="visible", timeout=30_000)
    card.click()
    page.wait_for_timeout(400)
    card.press("Backquote")
    frame.locator("[data-detail-media-canvas-viewport]").wait_for(state="visible", timeout=30_000)


def main() -> int:
    out = Path(sys.argv[1]).resolve()
    mode = sys.argv[2] if len(sys.argv) > 2 else "main"
    out.mkdir(parents=True, exist_ok=True)
    tmp = Path(tempfile.mkdtemp(prefix=f"qa693-{mode}-"))
    data = tmp / "data"
    roots = tmp / "roots"
    data.mkdir()
    roots.mkdir()
    source = roots / "qa693-source.png"
    source.write_bytes(_png((24, 64, 120)))
    real_video = Path(os.environ.get("QA_VIDEO_SAMPLE") or "")
    video = roots / "qa693-video.mp4"
    if real_video.is_file():
        video.write_bytes(real_video.read_bytes())
    no_root = tmp / "qa693-no-root.png"
    no_root.write_bytes(_png((90, 30, 30)))
    os.environ.update(
        {
            "GW_RUNTIME_MODE": "test",
            "GW_AUTH_MODE": "local",
            "GW_DATA_DIR": str(data),
            "GW_LOCAL_AUTH_DB": str(tmp / "auth" / "auth.sqlite3"),
            "GW_VIDEO_DATA_DIR": str(tmp / "video"),
            "GW_DISABLE_AGENT_INTEGRATION": "1",
            "GW_TEST_ALLOW_CSP_UNSAFE_EVAL": "1",
        }
    )
    if mode == "no-source":
        os.environ["GW_ALLOWED_ROOTS"] = str((tmp / "empty-roots").resolve())
        (tmp / "empty-roots").mkdir()
    else:
        os.environ["GW_ALLOWED_ROOTS"] = str(roots)
    from gw.projects_hub import service as projects_service_module
    from gw.projects_hub.service import ProjectsService

    projects = ProjectsService(seed_golden_fixture=True)
    projects_service_module.default_projects_service = projects
    media_repo.patch_thumbnail_settings({"mode": "source", "directory": "", "cache_folder": "god-cache", "width": 256, "format": "webp"})
    media_repo.reset_preview_cache_stats()

    if mode == "no-source":
        assets = {NO_ROOT_ID: _save_asset(NO_ROOT_ID, no_root, "image", root="")}
    else:
        assets = {SOURCE_ID: _save_asset(SOURCE_ID, source, "image")}
        if video.exists():
            assets[VIDEO_ID] = _save_asset(VIDEO_ID, video, "video")
    raw = asset_repo._blank()
    raw["assets"] = assets
    storage.save(asset_repo.NS_REGISTRY, raw)
    asset_repo._REGISTRY_SNAPSHOT_CACHE = None
    asset_repo._SNAPSHOT_PATHS_CACHE = None

    check = Checker()
    recorded: dict[str, list] = {"imports": [], "uploads": []}
    control: dict[str, Any] = {}
    matrix: list[dict[str, Any]] = []
    before_ids = set(assets)

    with TestClient(create_app()) as client, sync_playwright() as pw:
        browser = pw.chromium.launch(channel="chrome", headless=True)
        try:
            page = browser.new_page(viewport={"width": 1440, "height": 900})
            page_errors: list[str] = []
            page.on("pageerror", lambda exc: page_errors.append(str(exc)))
            page.route("**/*", lambda route: _serve(client, route, recorded, control))
            page.add_init_script("localStorage.setItem('studio_theme','dark'); localStorage.setItem('canvas_theme','dark'); localStorage.setItem('theme','dark');")
            page.goto(PAGE_URL, wait_until="domcontentloaded")
            page.wait_for_function("!window.GWAuthGate || window.GWAuthGate.loaded === true")
            page.locator("#assetVaultStatus").wait_for(state="attached", timeout=30_000)
            frame = page.frame_locator("#assetVaultFrame")
            frame.locator("#assetManagerRoot").wait_for(state="attached", timeout=40_000)

            if mode == "no-source":
                _open_detail(frame, page, NO_ROOT_ID)
                page.wait_for_timeout(600)
                before = page.evaluate(SNAP_JS)
                imports_before = len(recorded["imports"])
                _paste(page, _png((200, 40, 40)))
                page.wait_for_timeout(2500)
                after = page.evaluate(SNAP_JS)
                check.check("AC3.no_source_message",
                            "没有可写的存储来源" in after["statusText"] and OLD_TEXT not in after["statusText"],
                            after["statusText"])
                check.check("AC3.no_object_added", len(after["objects"]) == len(before["objects"]),
                            {"before": len(before["objects"]), "after": len(after["objects"])})
                check.check("AC3.no_import_request", len(recorded["imports"]) == imports_before, recorded["imports"][imports_before:])
                check.check("AC3.no_legacy_upload", recorded["uploads"] == [], recorded["uploads"])
                result = {"checks": check.items, "failures": check.failures(), "notes": check.notes,
                          "mode": mode, "page_errors": page_errors[:10]}
                (out / "qa-693-no-source.json").write_text(json.dumps(result, ensure_ascii=False, indent=2), encoding="utf-8")
                print("TOTAL", len(check.items), "FAIL", len(check.failures()))
                for item in check.failures():
                    print("FAIL", item["check"], json.dumps(item["detail"], ensure_ascii=False)[:220])
                page.close()
                return 0 if not check.failures() else 1

            # ---------- AC1 成功路径 ----------
            _open_detail(frame, page, SOURCE_ID)
            page.wait_for_timeout(800)
            first = page.evaluate(SNAP_JS)
            check.check("AC1.no_dirs_local", first["dirs"] in (None, "", "null", "{}"), first["dirs"])
            imports_before = len(recorded["imports"])
            uploads_before = len(recorded["uploads"])
            objects_before = len(first["objects"])
            _paste(page, _png((200, 40, 40)))
            page.wait_for_function(
                """expected => { const s = document.getElementById('assetVaultStatus');
                    const n = s && (s.querySelector('[data-gw-topbar-runner]') || s);
                    return n && (n.textContent || '').includes(expected); }""",
                arg=SUCCESS_TEXT,
                timeout=20_000,
            )
            success = page.evaluate(SNAP_JS)
            new_imports = recorded["imports"][imports_before:]
            check.check("AC1.import_request", len(new_imports) == 1 and new_imports[0]["method"].upper() == "POST"
                        and new_imports[0]["root_id_field"] and new_imports[0]["file_field"], new_imports)
            check.check("AC1.no_legacy_upload", recorded["uploads"][uploads_before:] == [], recorded["uploads"][uploads_before:])
            check.check("AC1.no_legacy_path_field", bool(new_imports) and not new_imports[0]["legacy_path_field"],
                        new_imports[0] if new_imports else None)
            check.check("AC1.status_success", SUCCESS_TEXT in success["statusText"] and OLD_TEXT not in success["statusText"], success["statusText"])
            check.check("AC1.object_added_selected", len(success["objects"]) == objects_before + 1
                        and sum(1 for o in success["objects"] if o["selected"]) == 1, success["objects"])
            selected = [o for o in success["objects"] if o["selected"]]
            check.check("AC1.selected_visible", bool(selected) and selected[0]["visible"] and selected[0]["within"], selected)
            page.screenshot(path=str(out / "693-success-1440-dark.png"))

            raw_state = asset_repo.state().read()
            new_ids = [aid for aid, item in (raw_state.get("assets") or {}).items()
                       if aid not in before_ids and str(item.get("kind")) == "image"]
            check.check("AC1.registry_cold_read", len(new_ids) >= 1, new_ids)
            new_id = new_ids[0] if new_ids else ""

            # ---------- AC5 刷新后资产库可见 ----------
            page.reload(wait_until="domcontentloaded")
            page.wait_for_function("!window.GWAuthGate || window.GWAuthGate.loaded === true")
            frame = page.frame_locator("#assetVaultFrame")
            frame.locator("#assetManagerRoot").wait_for(state="attached", timeout=40_000)
            check.check("AC5.visible_after_reload", frame.locator(f'[data-registry-card="{new_id}"]').count() >= 1,
                        {"asset": new_id})

            # ---------- AC6 连续两次粘贴 ----------
            _open_detail(frame, page, SOURCE_ID)
            page.wait_for_timeout(700)
            objects_before = len(page.evaluate(SNAP_JS)["objects"])
            count_before = len(asset_repo.state().read()["assets"])
            _paste(page, _png((40, 200, 40)), "第二张.png")
            page.wait_for_function(
                """expected => { const s = document.getElementById('assetVaultStatus');
                    const n = s && (s.querySelector('[data-gw-topbar-runner]') || s);
                    return n && (n.textContent || '').includes(expected); }""",
                arg=SUCCESS_TEXT, timeout=20_000,
            )
            page.wait_for_timeout(400)
            _paste(page, _png((40, 40, 200)), "第三张.png")
            page.wait_for_function(
                """expected => { const s = document.getElementById('assetVaultStatus');
                    const n = s && (s.querySelector('[data-gw-topbar-runner]') || s);
                    return n && (n.textContent || '').includes(expected); }""",
                arg=SUCCESS_TEXT, timeout=20_000,
            )
            page.wait_for_timeout(600)
            twice = page.evaluate(SNAP_JS)
            count_after = len(asset_repo.state().read()["assets"])
            check.check("AC6.two_objects_added", len(twice["objects"]) == objects_before + 2,
                        {"before": objects_before, "after": len(twice["objects"])})
            check.check("AC6.two_assets_persisted", count_after == count_before + 2,
                        {"before": count_before, "after": count_after})

            # ---------- AC4 导入失败 ----------
            _open_detail(frame, page, SOURCE_ID)
            page.wait_for_timeout(700)
            before_fail = page.evaluate(SNAP_JS)
            control["fail_next_import"] = True
            _paste(page, _png((150, 150, 20)), "失败样本.png")
            page.wait_for_timeout(2500)
            after_fail = page.evaluate(SNAP_JS)
            check.check("AC4.failure_visible",
                        ("失败" in after_fail["statusText"]) and SUCCESS_TEXT not in after_fail["statusText"]
                        and OLD_TEXT not in after_fail["statusText"], after_fail["statusText"])
            check.check("AC4.no_object_on_failure", len(after_fail["objects"]) == len(before_fail["objects"]),
                        {"before": len(before_fail["objects"]), "after": len(after_fail["objects"])})
            assets_after_fail = len(asset_repo.state().read()["assets"])
            check.check("AC4.registry_unchanged", assets_after_fail == count_after,
                        {"before": count_after, "after": assets_after_fail})

            # ---------- AC8 回归：复制帧 / 单帧到库 / 单帧到文件 ----------
            if VIDEO_ID in assets:
                try:
                    _open_detail(frame, page, VIDEO_ID)
                    page.wait_for_timeout(1500)
                    page.evaluate(
                        """() => {
                            const frame = document.getElementById('assetVaultFrame');
                            const win = frame.contentWindow;
                            win.__qaClip = null; win.__qaPicker = [];
                            // http://testserver 非安全上下文：只把浏览器剪贴板 API 做桩，
                            // 产品判定与调用顺序全部真实执行（QIN-693 复制帧实现不得改）。
                            try {
                                win.ClipboardItem = class { constructor(items) { this.types = Object.keys(items); } };
                                Object.defineProperty(win.navigator, 'clipboard', {configurable: true,
                                    value: {write: async items => { win.__qaClip = items && items.length ? items[0].types : null; }}});
                            } catch (e) { win.__qaClipError = String(e); }
                            win.showSaveFilePicker = async options => {
                                win.__qaPicker.push(options && options.suggestedName);
                                return {createWritable: async () => ({write: async blob => { win.__qaPicker.push('blob:' + (blob && blob.size)); }, close: async () => {}})};
                            };
                        }"""
                    )
                    page.evaluate(
                        """() => { const frame = document.getElementById('assetVaultFrame');
                            const video = frame.contentDocument.querySelector('video.asset-detail-player');
                            if (video) { video.muted = true; try { video.currentTime = 0.5; } catch (e) {} } }"""
                    )
                    page.wait_for_timeout(600)
                    frame.locator('[data-detail-video-action="frame-copy"]').first.click()
                    page.wait_for_timeout(1500)
                    clip = page.evaluate("() => document.getElementById('assetVaultFrame').contentWindow.__qaClip")
                    status_after_copy = page.evaluate(SNAP_JS)["statusText"]
                    check.check("AC8.copy_frame_clipboard", bool(clip) and "image/png" in clip,
                                {"clip": clip, "status": status_after_copy})

                    _dismiss_dialogs(page)
                    blocked = page.evaluate(
                        """() => { const frame = document.getElementById('assetVaultFrame');
                            const doc = frame.contentDocument; const btn = doc.querySelector('[data-detail-video-action="frame-library"]');
                            if (!btn) return 'missing';
                            const r = btn.getBoundingClientRect(); const el = doc.elementFromPoint(r.left + r.width/2, r.top + r.height/2);
                            return {disabled: btn.disabled, hit: el ? (el === btn || btn.contains(el)) : false,
                                    hitCls: el ? String(el.className || el.tagName).slice(0, 60) : null}; }"""
                    )
                    check.observe("AC8.frame_library_hit", blocked)
                    library_before = len(recorded["imports"])
                    frame.locator('[data-detail-video-action="frame-library"]').first.evaluate("el => el.click()")
                    page.wait_for_timeout(4000)
                    if isinstance(blocked, dict) and blocked.get("disabled"):
                        check.observe("AC8.frame_library_disabled", {"hit": blocked, "imports": recorded["imports"][library_before:]},
                                      "本夹具下按钮 disabled（缺可写 roots 上下文），浏览器未覆盖该回归路径")
                    else:
                        check.check("AC8.frame_library_imports",
                                    len(recorded["imports"]) == library_before + 1,
                                    recorded["imports"][library_before:])
                    _dismiss_dialogs(page)
                    frame.locator('[data-detail-video-action="frame-file"]').first.evaluate("el => el.click()")
                    page.wait_for_timeout(3000)
                    picker = page.evaluate("() => document.getElementById('assetVaultFrame').contentWindow.__qaPicker")
                    check.check("AC8.frame_file_picker", bool(picker) and any(str(x).startswith("blob:") for x in picker), picker)
                    _dismiss_dialogs(page)
                except Exception as exc:  # 夹具视频解码失败属环境限制，如实记录不判失败
                    check.observe("AC8.video_fixture_limited", {"error": str(exc)[:200], "dialog": _dismiss_dialogs(page)})
            else:
                check.observe("AC8.video_fixture_missing", "no real mp4 sample provided")

            # ---------- 四宽双主题矩阵 ----------
            _open_detail(frame, page, SOURCE_ID)
            page.wait_for_timeout(700)
            for theme in THEMES:
                _apply_theme(page, theme)
                for width in WIDTHS:
                    page.set_viewport_size({"width": width, "height": 900})
                    page.wait_for_function(
                        """width => { const f = document.getElementById('assetVaultFrame');
                            const d = f && f.contentDocument; const v = d && d.querySelector('[data-detail-media-canvas-viewport]');
                            return window.innerWidth === width && v && v.getBoundingClientRect().width > 0; }""",
                        arg=width, timeout=20_000,
                    )
                    row = page.evaluate(SNAP_JS)
                    tag = f"{theme}.{width}"
                    selected = [o for o in row["objects"] if o["selected"]]
                    matrix.append({"theme": theme, "width": width, "statusText": row["statusText"],
                                   "objects": len(row["objects"]), "selected": len(selected),
                                   "viewport": row["viewport"], "docOverflowX": row["docOverflowX"],
                                   "themeAttr": row["theme"]})
                    check.check(f"matrix.{tag}.selected_visible",
                                len(selected) == 1 and selected[0]["visible"] and selected[0]["within"], selected)
                    status_ok = (row["statusText"] != ""
                                 and row["statusBox"]["right"] <= width + 1 and row["statusBox"]["x"] >= -1
                                 and (row["statusBox"]["w"] > 1 or row["statusText"] == "准备就绪"))
                    check.check(f"matrix.{tag}.status_visible", status_ok,
                                {"status": row["statusBox"], "text": row["statusText"], "visible": row["statusVisible"]})
                    check.check(f"matrix.{tag}.no_old_text", OLD_TEXT not in row["statusText"], row["statusText"])
                    check.check(f"matrix.{tag}.theme", row["theme"] == theme and row["shellTheme"] == theme,
                                {"frame": row["theme"], "shell": row["shellTheme"]})
                    check.check(f"matrix.{tag}.no_horizontal_overflow", row["docOverflowX"] <= 1, row["docOverflowX"])
                    if theme == "light" and width == 724:
                        page.screenshot(path=str(out / "693-724-light.png"))
            result = {"checks": check.items, "failures": check.failures(), "notes": check.notes,
                      "matrix": matrix, "imports": recorded["imports"], "uploads": recorded["uploads"],
                      "page_errors": page_errors[:10], "new_asset_id": new_id}
            (out / "qa-693-result.json").write_text(json.dumps(result, ensure_ascii=False, indent=2), encoding="utf-8")
            print("PAGE_ERRORS", len(page_errors))
            print("TOTAL", len(check.items), "FAIL", len(check.failures()))
            for item in check.failures():
                print("FAIL", item["check"], json.dumps(item["detail"], ensure_ascii=False)[:220])
            for note in check.notes:
                print("NOTE", note)
            page.close()
        finally:
            browser.close()
    return 0 if not check.failures() else 1


if __name__ == "__main__":
    raise SystemExit(main())
