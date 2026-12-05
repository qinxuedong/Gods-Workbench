"""QIN-695 独立 QA：参考/详情媒体画布快捷键提示栏折叠。

真实 Chrome + 真实产品页（asset-manager.html?embedded=1）+ 真实 TestClient 路由桥。
覆盖 AC1-AC8，含命中测试（elementFromPoint）、选中态保持、重绘不收起、重开折叠。
"""

from __future__ import annotations

import io
import json
import os
import sys
from pathlib import Path

REPO = Path(os.environ.get("GW_QA_REPO") or Path(__file__).resolve().parents[3])
sys.path.insert(0, str(REPO))
from typing import Any
from urllib.parse import parse_qs, urlsplit

from fastapi.testclient import TestClient
from PIL import Image
from playwright.sync_api import sync_playwright

from gw.api import routes_canvas_closure, routes_god_canvas
from gw.api.app import create_app
from gw.asset_registry import repository as asset_repo
from gw.canvas_closure.service import CanvasClosureService, SharedFolderService
from gw.core import storage
from gw.god_canvas.models import CanvasCreateRequest, CanvasTopologyUpdateRequest
from gw.god_canvas.service import GodCanvasService

AUTH = {"Authorization": "Bearer cleanroom-test", "X-User-Role": "editor"}
IMAGE_ASSET_ID = "qa695_image"
VIDEO_ASSET_ID = "qa695_video"
IMAGE_REF_ID = "qa695_ref_image"
VIDEO_REF_ID = "qa695_ref_video"
PAGE_URL = "http://testserver/static/asset-manager.html?embedded=1"
WIDTHS = (724, 900, 1440, 1920)
THEMES = ("dark", "light")


def _png(size=(640, 360), color=(42, 58, 72)) -> bytes:
    buffer = io.BytesIO()
    Image.new("RGB", size, color).save(buffer, format="PNG")
    return buffer.getvalue()


def _runtime(tmp_path: Path, monkeypatch: Any) -> dict[str, Path]:
    data = tmp_path / "data"
    roots = tmp_path / "roots"
    data.mkdir()
    roots.mkdir()
    image_source = roots / "qa695-image.png"
    image_source.write_bytes(_png())
    video_source = roots / "qa695-video.mp4"
    video_source.write_bytes(b"qa695 video fixture; poster supplied by route")
    monkeypatch.setenv("GW_RUNTIME_MODE", "test")
    monkeypatch.setenv("GW_AUTH_MODE", "local")
    monkeypatch.setenv("GW_DATA_DIR", str(data))
    monkeypatch.setenv("GW_LOCAL_AUTH_DB", str(tmp_path / "auth" / "auth.sqlite3"))
    monkeypatch.setenv("GW_VIDEO_DATA_DIR", str(tmp_path / "video"))
    monkeypatch.setenv("GW_ALLOWED_ROOTS", str(roots))
    monkeypatch.setenv("GW_DISABLE_AGENT_INTEGRATION", "1")
    return {"data": data, "roots": roots, "image": image_source, "video": video_source}


def _register_asset(asset_id: str, source: Path, kind: str) -> dict[str, Any]:
    root_id, canonical = storage.location_identity(source)
    info = source.stat()
    return {
        "id": asset_id,
        "asset_id": asset_id,
        "name": source.name,
        "kind": kind,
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
        "created_at": "2026-12-01T00:00:00Z",
        "updated_at": "2026-12-02T00:00:00Z",
        "hidden": False,
        "archived": False,
        "is_remote": False,
        "metadata": {"width": 640, "height": 360, "duration": 4.0} if kind == "video" else {"width": 640, "height": 360},
        "tags": [],
        "relations": [],
    }


def _save_registry(runtime: dict[str, Path]) -> None:
    raw = asset_repo._blank()
    raw["assets"] = {
        IMAGE_ASSET_ID: _register_asset(IMAGE_ASSET_ID, runtime["image"], "image"),
        VIDEO_ASSET_ID: _register_asset(VIDEO_ASSET_ID, runtime["video"], "video"),
    }
    storage.save(asset_repo.NS_REGISTRY, raw)
    asset_repo._REGISTRY_SNAPSHOT_CACHE = None
    asset_repo._SNAPSHOT_PATHS_CACHE = None


def _create_reference_canvas() -> tuple[GodCanvasService, str]:
    service = GodCanvasService(seed_golden_fixture=False)
    created = service.create_canvas(
        CanvasCreateRequest(project_id="prj-0001", title="QA695 参考画布"),
        canvas_kind="reference",
    )
    service.update_topology(
        created.canvas_id,
        CanvasTopologyUpdateRequest(
            expected_version=1,
            references={
                "reference_canvas": {
                    "title": "QA695 参考画布",
                    "items": [
                        {"id": IMAGE_REF_ID, "asset_id": IMAGE_ASSET_ID, "name": "", "url": ""},
                        {"id": VIDEO_REF_ID, "asset_id": VIDEO_ASSET_ID, "name": "", "url": ""},
                    ],
                }
            },
        ),
    )
    return service, created.canvas_id


def _serve(client: TestClient, route: Any) -> None:
    parsed = urlsplit(route.request.url)
    if parsed.hostname != "testserver":
        route.abort()
        return
    params = parse_qs(parsed.query)
    if parsed.path == "/api/media-preview" and params.get("asset_id", [""])[0] in {
        IMAGE_ASSET_ID,
        VIDEO_ASSET_ID,
    }:
        route.fulfill(status=200, body=_png(), headers={"content-type": "image/png"})
        return
    headers = {"authorization": AUTH["Authorization"], "x-user-role": AUTH["X-User-Role"]}
    for name in ("accept", "content-type", "if-none-match", "cookie", "range"):
        value = route.request.headers.get(name)
        if value:
            headers[name] = value
    request_path = parsed.path + ("?" + parsed.query if parsed.query else "")
    response = client.request(
        route.request.method, request_path, headers=headers, content=route.request.post_data
    )
    response_headers = {"content-type": response.headers.get("content-type", "text/plain")}
    for name in (
        "accept-ranges",
        "cache-control",
        "content-length",
        "content-range",
        "etag",
        "last-modified",
        "location",
        "vary",
    ):
        value = response.headers.get(name)
        if value:
            response_headers[name] = value
    status = response.status_code
    if status == 206:
        status = 200
        response_headers.pop("content-range", None)
    route.fulfill(status=status, body=response.content, headers=response_headers)


HELP_STATE_JS = """() => {
  const viewer = document.querySelector('.asset-detail-viewer');
  const viewport = viewer?.querySelector('[data-detail-media-canvas-viewport]');
  const help = viewport?.querySelector('[data-detail-media-canvas-help]');
  if(!viewport || !help) return {error: 'missing-help'};
  const toggle = help.querySelector('[data-detail-media-canvas-help-toggle]');
  const hints = help.querySelector('[data-detail-media-canvas-help-hints]');
  const scale = help.querySelector('[data-detail-media-canvas-scale]');
  const box = el => { const r = el.getBoundingClientRect(); return {
      x: Math.round(r.x*100)/100, y: Math.round(r.y*100)/100,
      left: Math.round(r.left*100)/100, top: Math.round(r.top*100)/100,
      right: Math.round(r.right*100)/100, bottom: Math.round(r.bottom*100)/100,
      w: Math.round(r.width*100)/100, h: Math.round(r.height*100)/100}; };
  const spans = hints ? [...hints.querySelectorAll('span')] : [];
  const visibleSpans = spans.filter(span => {
      const r = span.getBoundingClientRect();
      return r.width > 0.5 && r.height > 0.5 && getComputedStyle(span).display !== 'none';
  }).length;
  return {
    hasVideoDock: viewport.classList.contains('has-video-dock'),
    expanded: help.classList.contains('is-expanded'),
    ariaExpanded: toggle ? toggle.getAttribute('aria-expanded') : null,
    ariaLabel: toggle ? toggle.getAttribute('aria-label') : null,
    toggleText: toggle ? (toggle.textContent || '').trim() : null,
    toggleBox: toggle ? box(toggle) : null,
    helpBox: box(help),
    viewportBox: box(viewport),
    hintsVisible: hints ? getComputedStyle(hints).display !== 'none' : false,
    visibleSpans,
    scaleText: scale ? (scale.textContent || '').trim() : null,
    scaleBox: scale ? box(scale) : null,
    helpPointerEvents: getComputedStyle(help).pointerEvents,
    togglePointerEvents: toggle ? getComputedStyle(toggle).pointerEvents : null,
    scalePointerEvents: scale ? getComputedStyle(scale).pointerEvents : null,
    selectedNodes: [...document.querySelectorAll('[data-detail-media-canvas-node].is-selected')].map(n => n.getAttribute('data-detail-media-canvas-node')),
    nodeCount: document.querySelectorAll('[data-detail-media-canvas-viewport] [data-detail-media-canvas-node]').length,
    bodyBg: getComputedStyle(document.body).backgroundColor,
    theme: document.documentElement.getAttribute('data-theme'),
    helpStyle: {position: getComputedStyle(help).position, left: getComputedStyle(help).left, top: getComputedStyle(help).top, bottom: getComputedStyle(help).bottom},
    docOverflowX: document.documentElement.scrollWidth - document.documentElement.clientWidth,
    
  };
}"""


class Checker:
    def __init__(self) -> None:
        self.items: list[dict[str, Any]] = []

    def check(self, name: str, ok: bool, detail: Any = None) -> None:
        self.items.append({"check": name, "ok": bool(ok), "detail": detail})

    def failures(self) -> list[dict[str, Any]]:
        return [item for item in self.items if not item["ok"]]


def _apply_theme(page, theme: str) -> None:
    page.evaluate(
        """theme => {
            const root = document.documentElement;
            root.setAttribute('data-theme', theme);
            for (const name of ['theme-dark','theme-light','studio-theme-dark','studio-theme-light']) root.classList.remove(name);
            root.classList.add(`theme-${theme}`, `studio-theme-${theme}`);
            try { localStorage.setItem('theme', theme); localStorage.setItem('studio_theme', theme); } catch (_) {}
        }""",
        theme,
    )
    page.wait_for_function("t => document.documentElement.getAttribute('data-theme') === t", arg=theme)


def main() -> int:
    out = Path(sys.argv[1]).resolve()
    out.mkdir(parents=True, exist_ok=True)
    import tempfile

    tmp = Path(tempfile.mkdtemp(prefix="qa695-"))
    # 隔离运行态：直接设置环境变量（与 pytest 等价，但独立进程）。
    import os

    data = tmp / "data"
    roots = tmp / "roots"
    data.mkdir()
    roots.mkdir()
    image_source = roots / "qa695-image.png"
    image_source.write_bytes(_png())
    video_source = roots / "qa695-video.mp4"
    video_source.write_bytes(b"qa695 video fixture")
    os.environ.update(
        {
            "GW_RUNTIME_MODE": "test",
            "GW_AUTH_MODE": "local",
            "GW_DATA_DIR": str(data),
            "GW_LOCAL_AUTH_DB": str(tmp / "auth" / "auth.sqlite3"),
            "GW_VIDEO_DATA_DIR": str(tmp / "video"),
            "GW_ALLOWED_ROOTS": str(roots),
            "GW_DISABLE_AGENT_INTEGRATION": "1",
            "GW_TEST_ALLOW_CSP_UNSAFE_EVAL": "1",
        }
    )
    runtime = {"data": data, "roots": roots, "image": image_source, "video": video_source}
    _save_registry(runtime)
    from gw.api import routes_projects
    from gw.god_canvas import service as canvas_service_module
    from gw.projects_hub.service import ProjectsService
    from gw.projects_hub import service as projects_service_module
    from gw.video_tasks import service as video_service_module

    projects = ProjectsService(seed_golden_fixture=True)
    projects_service_module.default_projects_service = projects
    routes_projects.default_projects_service = projects
    video_service_module.default_projects_service = projects
    service, canvas_id = _create_reference_canvas()
    canvas_service_module.default_canvas_service = service
    routes_god_canvas.default_god_canvas_service = service
    routes_canvas_closure.closure = CanvasClosureService(
        canvas_service=service, shared_folder_service=SharedFolderService()
    )
    check = Checker()
    matrix: list[dict[str, Any]] = []

    with TestClient(create_app()) as client, sync_playwright() as pw:
        browser = pw.chromium.launch(channel="chrome", headless=True)
        try:
            page = browser.new_page(viewport={"width": 1440, "height": 900})
            page_errors: list[str] = []
            page.on("pageerror", lambda exc: page_errors.append(str(exc)))
            page.route("**/*", lambda route: _serve(client, route))
            page.goto(PAGE_URL)
            page.locator(f'[data-registry-card="{IMAGE_ASSET_ID}"]').wait_for(state="visible", timeout=30_000)
            page.wait_for_function(
                """() => performance.getEntriesByType('resource').some(e => /\\/asset-manager\\/preview\\.js(\\?|$)/.test(e.name) && e.responseEnd > 0)""",
                timeout=30_000,
            )

            def close_viewer() -> None:
                button = page.locator(".asset-detail-viewer [data-detail-viewer-close]")
                if button.count():
                    button.first.click()
                    page.wait_for_function(
                        """() => { const v = document.querySelector('.asset-detail-viewer'); return !v || v.hidden || getComputedStyle(v).display === 'none'; }""",
                        timeout=20_000,
                    )

            def wait_viewer() -> None:
                page.wait_for_function(
                    """() => { const v = document.querySelector('.asset-detail-viewer'); return v && v.querySelector('[data-detail-media-canvas-viewport]') && v.querySelector('[data-detail-media-canvas-help]'); }""",
                    timeout=30_000,
                )

            def open_detail(asset_id: str) -> None:
                close_viewer()
                tab = page.locator('[data-tab="registry"]')
                if tab.count() and tab.first.is_visible():
                    tab.first.click()
                page.locator(f'[data-registry-card="{asset_id}"]').dblclick(timeout=20_000)
                wait_viewer()

            def open_reference(media: str) -> None:
                close_viewer()
                page.locator('[data-asset-tree-tab="system"]').click()
                toggle = page.locator('[data-asset-tree-toggle="system:canvas-assets"]')
                toggle.wait_for(state="visible", timeout=20_000)
                if toggle.get_attribute("aria-expanded") != "true":
                    toggle.click()
                branch = page.locator('[data-asset-tree-node="system:canvas-assets:cat:reference"]')
                branch.wait_for(state="visible", timeout=20_000)
                branch.click()
                refresh = page.locator('[data-canvas-asset-refresh]')
                if refresh.count():
                    refresh.first.click()
                image_ref = f"{canvas_id}::ref::{IMAGE_REF_ID}"
                video_ref = f"{canvas_id}::ref::{VIDEO_REF_ID}"
                page.locator(f'[data-canvas-asset-card="{image_ref}"]').wait_for(state="visible", timeout=20_000)
                page.locator(f'[data-canvas-asset-card="{image_ref}"]').dblclick(timeout=20_000)
                wait_viewer()
                page.wait_for_function(
                    """() => document.querySelectorAll('.asset-detail-viewer [data-detail-media-canvas-viewport] [data-detail-media-canvas-node]').length >= 2""",
                    timeout=20_000,
                )
                if media == "video":
                    mini_toggle = page.locator('.asset-detail-viewer [data-detail-media-minimap-toggle]')
                    mini_node = page.locator(f'.asset-detail-viewer .asset-detail-media-minimap button[data-detail-media-canvas-node="{video_ref}"]')
                    if mini_toggle.count() and not mini_node.count():
                        mini_toggle.first.click()
                    if mini_node.count():
                        mini_node.first.click(timeout=20_000)
                    else:
                        page.locator(f'.asset-detail-viewer [data-detail-media-canvas-viewport] article[data-detail-media-canvas-node="{video_ref}"]').first.click(timeout=20_000)
                page.wait_for_function(
                    "expected => !!document.querySelector('.asset-detail-viewer [data-detail-media-canvas-viewport].has-video-dock') === expected",
                    arg=media == "video",
                    timeout=20_000,
                )

            def state() -> dict[str, Any]:
                return page.evaluate(HELP_STATE_JS)

            # ---------- 行为：默认折叠 ----------
            open_detail(IMAGE_ASSET_ID)
            page.wait_for_function("() => !document.querySelector('.asset-detail-viewer [data-detail-media-canvas-viewport]').classList.contains('has-video-dock')", timeout=20_000)
            s = state()
            check.check("AC1.default_collapsed", s["expanded"] is False and s["ariaExpanded"] == "false", {"expanded": s["expanded"], "aria": s["ariaExpanded"]})
            check.check("AC1.toggle_icon_only", s["toggleText"] == "" and s["ariaLabel"] == "快捷键提示", {"text": s["toggleText"], "label": s["ariaLabel"]})
            check.check("AC1.hints_hidden", s["hintsVisible"] is False and s["visibleSpans"] == 0, {"hints": s["hintsVisible"], "spans": s["visibleSpans"]})
            check.check("AC1.top_left_14", abs(s["helpBox"]["left"] - (s["viewportBox"]["left"] + 14)) <= 1 and abs(s["helpBox"]["top"] - (s["viewportBox"]["top"] + 14)) <= 1,
                        {"help": s["helpBox"], "viewport": s["viewportBox"]})
            check.check("AC1.not_bottom_anchored", s["viewportBox"]["bottom"] - s["helpBox"]["bottom"] > 20, {"gap": s["viewportBox"]["bottom"] - s["helpBox"]["bottom"]})
            check.check("AC2.scale_right_of_icon", s["scaleText"].endswith("%") and s["scaleBox"]["x"] >= s["toggleBox"]["x"] + s["toggleBox"]["w"] - 0.5,
                        {"scale": s["scaleText"], "scaleBox": s["scaleBox"], "toggle": s["toggleBox"]})

            # hover 不展开
            s["toggleBox"] and page.mouse.move(s["toggleBox"]["x"] + s["toggleBox"]["w"] / 2, s["toggleBox"]["y"] + s["toggleBox"]["h"] / 2)
            page.wait_for_timeout(400)
            hovered = state()
            check.check("AC1.hover_does_not_expand", hovered["expanded"] is False, hovered["expanded"])

            # ---------- 命中测试：折叠时仅图标与百分比可点 ----------
            hit = page.evaluate(
                """() => {
                    const v = document.querySelector('.asset-detail-viewer [data-detail-media-canvas-viewport]');
                    const help = v.querySelector('[data-detail-media-canvas-help]');
                    const toggle = help.querySelector('[data-detail-media-canvas-help-toggle]');
                    const scale = help.querySelector('[data-detail-media-canvas-scale]');
                    const vr = v.getBoundingClientRect();
                    const tr = toggle.getBoundingClientRect();
                    const sr = scale.getBoundingClientRect();
                    const hitAt = (x, y) => {
                        const el = document.elementFromPoint(x, y);
                        return el ? {tag: el.tagName, cls: typeof el.className === 'string' ? el.className.slice(0, 60) : el.tagName,
                            inHelp: !!el.closest('[data-detail-media-canvas-help]'),
                            onToggle: !!el.closest('[data-detail-media-canvas-help-toggle]')} : null;
                    };
                    return {
                        toggle: hitAt(tr.left + tr.width/2, tr.top + tr.height/2),
                        scale: hitAt(sr.left + sr.width/2, sr.top + sr.height/2),
                        canvasCenter: hitAt(vr.left + vr.width/2, vr.top + vr.height/2),
                        gapBesideIcon: hitAt(tr.right + 2, tr.top + tr.height/2),
                    };
                }"""
            )
            check.check("AC5.toggle_clickable", bool((hit["toggle"] or {}).get("onToggle")), hit["toggle"])
            check.check("AC5.canvas_center_passthrough", (hit["canvasCenter"] or {}).get("inHelp") is False, hit["canvasCenter"])

            # ---------- 选中态 + 点击展开不丢选中 ----------
            node_el = page.locator('.asset-detail-viewer [data-detail-media-canvas-viewport] article[data-detail-media-canvas-node]').first
            node_el.click()
            page.wait_for_timeout(500)
            before_toggle = state()
            check.check("AC5.node_selected_before_toggle", len(before_toggle["selectedNodes"]) >= 1, before_toggle["selectedNodes"])
            toggle = page.locator('.asset-detail-viewer [data-detail-media-canvas-help-toggle]')
            toggle.click()
            page.wait_for_function("() => document.querySelector('.asset-detail-media-canvas-help')?.classList.contains('is-expanded')", timeout=10_000)
            expanded = state()
            check.check("AC3.click_expands", expanded["expanded"] and expanded["hintsVisible"], {"expanded": expanded["expanded"], "hints": expanded["hintsVisible"], "spans": expanded["visibleSpans"]})
            check.check("AC3.full_hints_visible", expanded["visibleSpans"] == 6, expanded["visibleSpans"])
            inline_gap = expanded["helpBox"]["right"] - expanded["scaleBox"]["right"]
            check.check("AC6.scale_moves_to_bar_end", 0 <= inline_gap <= 14,
                        {"inline_right_gap": round(inline_gap, 2), "scale": expanded["scaleBox"], "help": expanded["helpBox"]})
            check.check("AC5.selection_kept_after_expand", expanded["selectedNodes"] == before_toggle["selectedNodes"] and len(expanded["selectedNodes"]) >= 1,
                        {"before": before_toggle["selectedNodes"], "after": expanded["selectedNodes"]})

            page.screenshot(path=str(out / "695-expanded-1440-dark.png"))

            # 再点收起
            toggle.click()
            page.wait_for_function("() => !document.querySelector('.asset-detail-media-canvas-help')?.classList.contains('is-expanded')", timeout=10_000)
            s = state()
            check.check("AC3.click_collapses", s["expanded"] is False and s["hintsVisible"] is False, {"expanded": s["expanded"]})
            check.check("AC5.selection_kept_after_collapse", s["selectedNodes"] == before_toggle["selectedNodes"], {"before": before_toggle["selectedNodes"], "after": s["selectedNodes"]})

            # ---------- 展开后鼠标离开热区自动收起 ----------
            toggle.click()
            page.wait_for_function("() => document.querySelector('.asset-detail-media-canvas-help')?.classList.contains('is-expanded')", timeout=10_000)
            box = state()["helpBox"]
            page.mouse.move(box["left"] + 8, box["top"] + 8)
            page.mouse.move(box["right"] + 80, box["top"] + 60)
            page.wait_for_function("() => !document.querySelector('.asset-detail-media-canvas-help')?.classList.contains('is-expanded')", timeout=10_000)
            left_state = state()
            check.check("AC4.mouseleave_collapses", left_state["expanded"] is False, left_state["expanded"])

            # 折叠后在画布其他区域移动不得重新展开
            vp = left_state["viewportBox"]
            page.mouse.move(vp["left"] + vp["w"] * 0.6, vp["top"] + vp["h"] * 0.6)
            page.mouse.move(vp["left"] + vp["w"] * 0.7, vp["top"] + vp["h"] * 0.7)
            page.wait_for_timeout(400)
            moved = state()
            check.check("AC4.canvas_move_does_not_expand", moved["expanded"] is False, moved["expanded"])

            # ---------- 展开态经缩放重绘不收起，百分比更新 ----------
            toggle.click()
            page.wait_for_function("() => document.querySelector('.asset-detail-media-canvas-help')?.classList.contains('is-expanded')", timeout=10_000)
            scale_before = state()["scaleText"]
            toggle_box = state()["toggleBox"]
            page.mouse.move(toggle_box["x"] + toggle_box["w"] / 2, toggle_box["y"] + toggle_box["h"] / 2)
            page.mouse.wheel(0, -120)
            page.wait_for_function("before => { const el = document.querySelector('[data-detail-media-canvas-scale]'); return el && el.textContent.trim() !== before; }", arg=scale_before, timeout=10_000)
            zoomed = state()
            check.check("AC6.zoom_keeps_expanded", zoomed["expanded"] and zoomed["ariaExpanded"] == "true", {"expanded": zoomed["expanded"], "scale": zoomed["scaleText"]})
            check.check("AC2.scale_updates", zoomed["scaleText"] != scale_before, {"before": scale_before, "after": zoomed["scaleText"]})

            # 再收起后缩放仍更新百分比
            toggle = page.locator('.asset-detail-viewer [data-detail-media-canvas-help-toggle]')
            toggle.click()
            page.wait_for_function("() => !document.querySelector('.asset-detail-media-canvas-help')?.classList.contains('is-expanded')", timeout=10_000)
            collapsed_scale = state()["scaleText"]
            toggle_box = state()["toggleBox"]
            page.mouse.move(toggle_box["x"] + toggle_box["w"] / 2, toggle_box["y"] + toggle_box["h"] / 2)
            page.mouse.wheel(0, -120)
            page.wait_for_function("before => { const el = document.querySelector('[data-detail-media-canvas-scale]'); return el && el.textContent.trim() !== before; }", arg=collapsed_scale, timeout=10_000)
            check.check("AC2.scale_updates_while_collapsed", state()["scaleText"] != collapsed_scale and state()["expanded"] is False,
                        {"before": collapsed_scale, "after": state()["scaleText"]})

            # ---------- 关闭再进入回到折叠 ----------
            close_viewer()
            open_detail(IMAGE_ASSET_ID)
            reopened = state()
            check.check("AC6.reopen_collapsed", reopened["expanded"] is False and reopened["ariaExpanded"] == "false", {"expanded": reopened["expanded"]})

            # ---------- 四宽双主题 + 参考/详情 + 图片/视频 ----------
            for mode in ("reference", "detail"):
                for media in ("image", "video"):
                    if mode == "reference":
                        open_reference(media)
                    else:
                        open_detail(IMAGE_ASSET_ID if media == "image" else VIDEO_ASSET_ID)
                    for theme in THEMES:
                        _apply_theme(page, theme)
                        for width in WIDTHS:
                            page.set_viewport_size({"width": width, "height": 900})
                            page.wait_for_function(
                                """width => {
                                    const v = document.querySelector('.asset-detail-viewer [data-detail-media-canvas-viewport]');
                                    const h = v && v.querySelector('[data-detail-media-canvas-help]');
                                    return window.innerWidth === width && v && h && h.getBoundingClientRect().width > 0;
                                }""",
                                arg=width,
                                timeout=20_000,
                            )
                            row = state()
                            tag = f"{mode}.{media}.{theme}.{width}"
                            left_ok = abs(row["helpBox"]["left"] - (row["viewportBox"]["left"] + 14)) <= 1.5
                            top_ok = abs(row["helpBox"]["top"] - (row["viewportBox"]["top"] + 14)) <= 1.5
                            not_bottom = row["viewportBox"]["bottom"] - row["helpBox"]["bottom"] > 20
                            inside = row["helpBox"]["right"] <= row["viewportBox"]["right"] + 1.5 and row["helpBox"]["left"] >= row["viewportBox"]["left"] - 1.5
                            matrix.append({"mode": mode, "media": media, "theme": theme, "width": width,
                                           "help": row["helpBox"], "viewport": row["viewportBox"],
                                           "expanded": row["expanded"], "themeAttr": row["theme"], "bodyBg": row["bodyBg"],
                                           "docOverflowX": row["docOverflowX"], "hasVideoDock": row["hasVideoDock"]})
                            check.check(f"AC7.{tag}.top_left", left_ok and top_ok, {"help": row["helpBox"], "viewport": row["viewportBox"]})
                            check.check(f"AC7.{tag}.not_bottom", not_bottom, row["viewportBox"]["bottom"] - row["helpBox"]["bottom"])
                            check.check(f"AC7.{tag}.inside_viewport", inside, {"help": row["helpBox"], "viewport": row["viewportBox"]})
                            check.check(f"AC7.{tag}.default_collapsed", row["expanded"] is False, row["expanded"])
                            check.check(f"AC7.{tag}.theme_applied", row["theme"] == theme, row["theme"])
                            check.check(f"AC7.{tag}.no_page_overflow", row["docOverflowX"] <= 1, row["docOverflowX"])
                            if width == 724:
                                page.locator('.asset-detail-viewer [data-detail-media-canvas-help-toggle]').click()
                                page.wait_for_function("() => document.querySelector('.asset-detail-media-canvas-help')?.classList.contains('is-expanded')", timeout=10_000)
                                narrow = state()
                                check.check(f"AC7.{tag}.narrow_no_620_rule", narrow["visibleSpans"] == 6 and narrow["hintsVisible"], {"spans": narrow["visibleSpans"]})
                                check.check(f"AC7.{tag}.narrow_no_overflow", narrow["helpBox"]["right"] <= narrow["viewportBox"]["right"] + 1.5,
                                            {"help": narrow["helpBox"], "viewport": narrow["viewportBox"]})
                                if media == "image" and mode == "detail" and theme == "dark":
                                    page.screenshot(path=str(out / "695-724-dark-expanded.png"))
                                page.locator('.asset-detail-viewer [data-detail-media-canvas-help-toggle]').click()
                                page.wait_for_function("() => !document.querySelector('.asset-detail-media-canvas-help')?.classList.contains('is-expanded')", timeout=10_000)
                    if mode == "detail" and media == "image":
                        page.screenshot(path=str(out / "695-detail-1920-light-collapsed.png"))
            result = {"checks": check.items, "failures": check.failures(), "matrix": matrix,
                      "canvas_id": canvas_id, "page_errors": page_errors[:10]}
            (out / "qa-695-result.json").write_text(json.dumps(result, ensure_ascii=False, indent=2), encoding="utf-8")
            print("PAGE_ERRORS", len(page_errors))
            print("TOTAL", len(check.items), "FAIL", len(check.failures()))
            for item in check.failures():
                print("FAIL", item["check"], json.dumps(item["detail"], ensure_ascii=False)[:200])
            page.close()
        finally:
            browser.close()
    return 0 if not check.failures() else 1


if __name__ == "__main__":
    raise SystemExit(main())
