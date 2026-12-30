"""QIN-683：用真实 Chrome 和产品参考画布入口验证媒体节点布局与交互。"""

from __future__ import annotations

import json
from pathlib import Path
from urllib.parse import urlsplit

import pytest
from fastapi.testclient import TestClient
from playwright_support import (
    browser_channel_available,
    launch_chromium,
    open_playwright,
)

from gw.api import routes_canvas_closure as routes
from gw.api import routes_god_canvas
from gw.api.app import create_app
from gw.asset_registry import index_jobs
from gw.asset_registry import repository as asset_repo
from gw.canvas_closure.service import CanvasClosureService, SharedFolderService
from gw.core import storage
from gw.god_canvas.models import CanvasCreateRequest, CanvasTopologyUpdateRequest
from gw.god_canvas.service import GodCanvasService

pytestmark = [
    pytest.mark.browser,
    pytest.mark.skipif(
        not browser_channel_available(),
        reason="系统 Chrome 与 Playwright 自带内核均不可用；先安装其一（python -m playwright install chromium）或安装系统 Chrome",
    ),
]


AUTH = {
    "Authorization": "Bearer cleanroom-test",
    "X-User-Role": "editor",
    "Origin": "http://testserver",
}
PAGE_URL = "http://testserver/static/pages/assets.html"
MEDIA_STATE_INIT = r"""
(() => {
  const states = new WeakMap();
  const state = media => {
    if (!states.has(media)) {
      const id = media.closest?.('[data-detail-media-canvas-node]')?.dataset.detailMediaCanvasNode || '';
      states.set(media, { paused: true, currentTime: 0, duration: id.endsWith('::ref::clip-b') ? 0 : 20 });
    }
    return states.get(media);
  };
  window.__qin683SetDuration = (id, duration) => {
    const node = [...document.querySelectorAll('[data-detail-media-canvas-node]')]
      .find(item => item.dataset.detailMediaCanvasNode === id);
    const media = node?.querySelector('video.asset-detail-player');
    if (!media) return false;
    state(media).duration = Number(duration);
    media.dispatchEvent(new Event('loadedmetadata'));
    return true;
  };
  Object.defineProperty(HTMLMediaElement.prototype, 'paused', {
    configurable: true, get() { return state(this).paused; }
  });
  Object.defineProperty(HTMLMediaElement.prototype, 'currentTime', {
    configurable: true, get() { return state(this).currentTime; },
    set(value) { state(this).currentTime = Number(value) || 0; }
  });
  Object.defineProperty(HTMLMediaElement.prototype, 'duration', {
    configurable: true, get() { return state(this).duration; }
  });
  Object.defineProperty(HTMLMediaElement.prototype, 'readyState', {
    configurable: true, get() { return 4; }
  });
  Object.defineProperty(HTMLVideoElement.prototype, 'videoWidth', {
    configurable: true, get() { return 1920; }
  });
  Object.defineProperty(HTMLVideoElement.prototype, 'videoHeight', {
    configurable: true, get() { return 1080; }
  });
  HTMLMediaElement.prototype.load = function() {};
  HTMLMediaElement.prototype.play = function() {
    state(this).paused = false;
    this.dispatchEvent(new Event('play'));
    return Promise.resolve();
  };
  HTMLMediaElement.prototype.pause = function() {
    if (!state(this).paused) {
      state(this).paused = true;
      this.dispatchEvent(new Event('pause'));
    }
  };
})();
"""


@pytest.fixture()
def canvas_runtime(tmp_path: Path, monkeypatch: pytest.MonkeyPatch):
    data = tmp_path / "data"
    data.mkdir()
    monkeypatch.setenv("GW_RUNTIME_MODE", "test")
    monkeypatch.setenv("GW_AUTH_MODE", "local")
    monkeypatch.setenv("GW_DATA_DIR", str(data))
    monkeypatch.setenv("GW_LOCAL_AUTH_DB", str(tmp_path / "auth" / "auth.sqlite3"))
    monkeypatch.setenv("GW_VIDEO_DATA_DIR", str(tmp_path / "video"))
    monkeypatch.setenv("GW_ALLOWED_ROOTS", str(tmp_path / "allowed"))
    monkeypatch.setenv("GW_DISABLE_AGENT_INTEGRATION", "1")
    monkeypatch.setenv("GW_TEST_ALLOW_CSP_UNSAFE_EVAL", "1")

    storage._ALLOWED_ROOTS_STATE_CACHE = None
    storage._ALLOWED_ROOTS_STATE_PATH_CACHE = None
    index_jobs.invalidate_root_facets_cache()
    asset_repo._REGISTRY_SNAPSHOT_CACHE = None
    asset_repo._SNAPSHOT_PATHS_CACHE = None

    service = GodCanvasService(seed_golden_fixture=False)
    shared = SharedFolderService()
    monkeypatch.setattr(
        routes,
        "closure",
        CanvasClosureService(canvas_service=service, shared_folder_service=shared),
    )
    monkeypatch.setattr(routes, "shared_folders", shared)
    monkeypatch.setattr(routes_god_canvas, "default_god_canvas_service", service)
    with TestClient(create_app()) as client:
        yield client, service


@pytest.fixture(scope="module")
def chrome_browser():
    browser_api = pytest.importorskip("playwright.sync_api")
    with open_playwright(browser_api) as playwright:
        try:
            browser = launch_chromium(playwright)
        except browser_api.Error as exc:
            pytest.skip(f"系统 Chrome 与自带内核均无法启动，未取得浏览器证据：{exc}")
        try:
            yield browser
        finally:
            browser.close()


def _serve_testclient(client: TestClient, route, canvas_id: str) -> None:
    request = route.request
    parsed = urlsplit(request.url)
    if parsed.hostname != "testserver":
        route.abort()
        return
    path = parsed.path + ("?" + parsed.query if parsed.query else "")
    response = client.request(
        request.method,
        path,
        headers={**request.all_headers(), **AUTH},
        content=request.post_data,
    )
    body = response.content
    if parsed.path == "/api/canvas-assets" and response.status_code == 200:
        payload = response.json()
        for item in payload.get("items", []):
            if item.get("canvas_id") == canvas_id and item.get("kind") == "video":
                metadata = dict(item.get("metadata") or {})
                if str(item.get("id", "")).endswith("::ref::clip-a"):
                    item["duration"] = 20
                    metadata["video_segments"] = [{"start_sec": 10, "summary": "A1", "tags": ["A"]}]
                elif str(item.get("id", "")).endswith("::ref::clip-b"):
                    item["duration"] = 0
                    metadata["video_segments"] = [
                        {"start_sec": 20, "summary": "B1", "tags": ["B"]},
                        {"start_sec": 50, "summary": "B2", "tags": ["B"]},
                    ]
                item["metadata"] = metadata
                item["reference_annotations"] = [
                    {
                        "id": "qin683-browser-note",
                        "x": 1180,
                        "y": 760,
                        "width": 280,
                        "height": 120,
                        "text": "缩放回归注释",
                    }
                ]
        body = json.dumps(payload, ensure_ascii=False, separators=(",", ":")).encode()
    headers = {"content-type": response.headers.get("content-type", "text/plain")}
    for name in ("cache-control", "etag", "vary", "location", "content-security-policy"):
        if response.headers.get(name):
            headers[name] = response.headers[name]
    route.fulfill(status=response.status_code, body=body, headers=headers)


def _rect_snapshot(frame) -> list[dict[str, float | str]]:
    return frame.evaluate(
        """() => [...document.querySelectorAll('.asset-detail-media-canvas-world > [data-detail-media-canvas-node]')]
          .map(node => {
            const rect = element => {
              if (!element) return null;
              const r = element.getBoundingClientRect();
              return {x:r.x, y:r.y, width:r.width, height:r.height};
            };
            return {
              id: node.dataset.detailMediaCanvasNode,
              node: rect(node),
              card: rect(node.querySelector('[data-detail-video-player-card]')),
              active: node.classList.contains('is-active'),
              selected: node.getAttribute('aria-selected'),
            };
          })"""
    )


@pytest.mark.parametrize("theme", ["dark", "light"])
@pytest.mark.parametrize("width", [724, 900, 1440, 1920])
def test_qin683_reference_canvas_geometry_selection_zoom_and_controls(
    canvas_runtime, chrome_browser, width, theme
):
    client, canvas_service = canvas_runtime
    created = canvas_service.create_canvas(
        CanvasCreateRequest(project_id="prj-0001", title="QIN-683 浏览器回归"),
        canvas_kind="reference",
    )
    canvas_id = created.canvas_id
    canvas_service.update_topology(
        canvas_id,
        CanvasTopologyUpdateRequest(
            expected_version=1,
            references={
                "reference_canvas": {
                    "title": "QIN-683 浏览器回归",
                    "items": [
                        {
                            "id": "clip-a",
                            "name": "clip-a.mp4",
                            "url": "https://testserver.invalid/clip-a.mp4",
                            "media_kind": "video",
                        },
                        {
                            "id": "clip-b",
                            "name": "clip-b.mp4",
                            "url": "https://testserver.invalid/clip-b.mp4",
                            "media_kind": "video",
                        },
                        {
                            "id": "still-c",
                            "name": "still-c.png",
                            "url": "data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' width='640' height='360'%3E%3Crect width='640' height='360' fill='%23947b45'/%3E%3C/svg%3E",
                            "media_kind": "image",
                        },
                    ],
                }
            },
        ),
    )
    first_id = f"{canvas_id}::ref::clip-a"
    second_id = f"{canvas_id}::ref::clip-b"
    image_id = f"{canvas_id}::ref::still-c"

    context = chrome_browser.new_context(viewport={"width": width, "height": 1000})
    context.add_init_script(MEDIA_STATE_INIT)
    page = context.new_page()
    page.route("**/*", lambda route: _serve_testclient(client, route, canvas_id))
    try:
        page.goto(PAGE_URL, wait_until="domcontentloaded", timeout=120000)
        page.locator("#assetSidebarOverview").click()
        page.wait_for_function(
            "() => !!document.querySelector('#assetVaultFrame')?.contentDocument?.getElementById('assetManagerRoot')",
            timeout=60000,
        )
        frame = next(item for item in page.frames if urlsplit(item.url).path.endswith("/asset-manager.html"))
        def apply_theme(target):
            target.evaluate(
                """theme => {
                  const dark = theme === "dark";
                  for (const node of [document.documentElement, document.body]) {
                    node.dataset.theme = theme;
                    node.classList.toggle("theme-dark", dark);
                    node.classList.toggle("theme-light", !dark);
                    node.classList.toggle("studio-theme-dark", dark);
                  }
                }""",
                theme,
            )
        canvas_node = f"system:canvas-assets:cat:reference:canvas:{canvas_id}"
        frame.wait_for_function("() => !!window.GWAssetTreeBridge?.activate", timeout=30000)
        frame.evaluate("key => window.GWAssetTreeBridge.activate(key)", canvas_node)
        frame.wait_for_selector(f'[data-canvas-asset-preview="{first_id}"]', timeout=30000)
        frame.locator(f'[data-canvas-asset-preview="{first_id}"]').first.evaluate("node => node.click()")
        frame.wait_for_selector('[data-detail-media-canvas-viewport]', timeout=30000)
        frame.wait_for_function(
            "ids => ids.every(id => document.querySelector(`[data-detail-media-canvas-node=\"${CSS.escape(id)}\"] [data-detail-video-player-card]`))",
            arg=[first_id, second_id],
            timeout=30000,
        )

        apply_theme(page)
        apply_theme(frame)
        assert frame.evaluate("theme => document.documentElement.dataset.theme === theme", theme)
        world = frame.locator('[data-detail-media-canvas-world]')
        rows = _rect_snapshot(frame)
        ui_readback = frame.evaluate(
            """theme => ({
              theme: document.documentElement.dataset.theme,
              viewport: {width: parent.innerWidth, height: parent.innerHeight},
              assetFrame: {width: innerWidth, height: innerHeight},
              canvas: (() => {
                const rect = document.querySelector("[data-detail-media-canvas-viewport]").getBoundingClientRect();
                return {width: +rect.width.toFixed(2), height: +rect.height.toFixed(2)};
              })(),
              selection: [...document.querySelectorAll("[data-detail-media-canvas-world] > [data-detail-media-canvas-node]")].map(node => {
                const style = getComputedStyle(node);
                const playerWindow = node.querySelector("[data-detail-video-player-window]");
                const playerStyle = playerWindow ? getComputedStyle(playerWindow) : null;
                return {
                  id: node.dataset.detailMediaCanvasNode,
                  active: node.classList.contains("is-active"),
                  selected: node.getAttribute("aria-selected"),
                  outline: {style: style.outlineStyle, width: style.outlineWidth, color: style.outlineColor},
                  selectedFrame: playerStyle ? {borderColor: playerStyle.borderColor, boxShadow: playerStyle.boxShadow} : null,
                  badges: node.querySelectorAll(".asset-kind-badge,[data-asset-badge],[data-detail-video-status-badge]").length,
                  offlineMarkers: node.querySelectorAll(".is-offline,[data-offline-status],.asset-rack-root-offline").length
                };
              }),
              videos: [...document.querySelectorAll("[data-detail-video-player-card]")].map(card => {
                const frame = card.querySelector("[data-detail-video-player-window]");
                const video = frame?.querySelector("video");
                const cardRect = card.getBoundingClientRect();
                const frameRect = frame?.getBoundingClientRect();
                const viewportRect = document.querySelector("[data-detail-media-canvas-viewport]").getBoundingClientRect();
                return {
                  id: card.dataset.detailVideoFor,
                  card: {width: +cardRect.width.toFixed(2), height: +cardRect.height.toFixed(2)},
                  frame: {
                    width: +(frameRect?.width || 0).toFixed(2),
                    height: +(frameRect?.height || 0).toFixed(2),
                    ratio: frameRect ? +(frameRect.width / frameRect.height).toFixed(4) : null,
                    fit: video ? getComputedStyle(video).objectFit : null
                  },
                  controls: {
                    width: +cardRect.width.toFixed(2),
                    height: +cardRect.height.toFixed(2),
                    clipped: cardRect.left < viewportRect.left - 1
                      || cardRect.right > viewportRect.right + 1
                      || cardRect.top < viewportRect.top - 1
                      || cardRect.bottom > viewportRect.bottom + 1
                  }
                };
              })
            })""",
            theme,
        )
        assert ui_readback["theme"] == theme
        selected_nodes = [item for item in ui_readback["selection"] if item["selected"] == "true"]
        active_nodes = [item for item in ui_readback["selection"] if item["active"]]
        assert [item["id"] for item in selected_nodes] == [first_id], ui_readback
        assert [item["id"] for item in active_nodes] == [first_id], ui_readback
        assert selected_nodes[0]["selectedFrame"]["borderColor"] == "rgb(223, 195, 132)", ui_readback
        assert selected_nodes[0]["selectedFrame"]["boxShadow"] != "none", ui_readback
        assert len(ui_readback["videos"]) == 2
        for item in ui_readback["videos"]:
            assert item["frame"]["ratio"] == pytest.approx(16 / 9, abs=0.03), ui_readback
            assert item["frame"]["fit"] == "contain", ui_readback
            assert item["controls"]["width"] > 0 and item["controls"]["height"] > 0, ui_readback
            assert item["controls"]["clipped"] is False, ui_readback
        print("QIN-683 UI READBACK " + json.dumps(ui_readback, ensure_ascii=False, sort_keys=True))
        assert len(rows) == 3
        video_windows = world.locator('[data-detail-video-player-window]')
        assert video_windows.count() == 2
        for window in video_windows.all():
            geometry = window.evaluate(
                "node => { const r=node.getBoundingClientRect(); return {ratio:r.width/r.height, fit:node.querySelector('video') && getComputedStyle(node.querySelector('video')).objectFit}; }"
            )
            assert geometry["ratio"] == pytest.approx(16 / 9, abs=0.03)
            assert geometry["fit"] == "contain"
        first_node = world.locator(f':scope > [data-detail-media-canvas-node="{first_id}"]')
        second_node = world.locator(f':scope > [data-detail-media-canvas-node="{second_id}"]')
        assert first_node.get_attribute("aria-selected") == "true"
        first_node.evaluate("node => node.classList.add('is-video-playing')")
        first_node.locator('[data-detail-video-player-window]').hover(position={"x": 8, "y": 8})
        frame.wait_for_function(
            "id => getComputedStyle(document.querySelector(`.asset-detail-media-canvas-world > [data-detail-media-canvas-node=\"${CSS.escape(id)}\"] .asset-detail-video-center-play-socket`)).opacity === '0'",
            arg=first_id,
            timeout=3000,
        )
        socket_opacity = first_node.locator(".asset-detail-video-center-play-socket").evaluate(
            "node => getComputedStyle(node).opacity"
        )
        assert socket_opacity == "0"

        second_node.locator("[data-detail-video-player-window]").click(
            position={"x": 12, "y": 12}
        )
        frame.wait_for_function(
            "id => document.querySelector(`[data-detail-media-canvas-node=\"${CSS.escape(id)}\"]`)?.classList.contains('is-active')",
            arg=second_id,
            timeout=10000,
        )
        after_selection = _rect_snapshot(frame)
        for before, after in zip(rows, after_selection, strict=True):
            assert before["id"] == after["id"]
            for kind in ("node", "card"):
                if before[kind] is None:
                    assert after[kind] is None
                    continue
                for edge in ("x", "y", "width", "height"):
                    assert after[kind][edge] == pytest.approx(before[kind][edge], abs=0.75)
        assert next(row for row in after_selection if row["id"] == second_id)["active"]
        assert next(row for row in after_selection if row["id"] == second_id)["selected"] == "true"

        first_controls = first_node.locator("[data-detail-video-controls]")
        second_controls = second_node.locator("[data-detail-video-controls]")
        frame.wait_for_function(
            "id => document.activeElement === document.querySelector('[data-detail-media-canvas-viewport]')",
            timeout=3000,
        )
        frame.evaluate("() => document.activeElement?.blur?.()")
        assert frame.evaluate("() => document.activeElement === document.body") is True
        page.keyboard.press("Space")
        frame.wait_for_function(
            "id => document.querySelector(`[data-detail-media-canvas-node=\"${CSS.escape(id)}\"] video.asset-detail-player`)?.paused === false",
            arg=second_id,
            timeout=3000,
        )
        assert second_controls.locator("video.asset-detail-player").evaluate("video => video.paused") is False
        assert first_controls.locator("video.asset-detail-player").evaluate("video => video.paused") is True
        page.keyboard.press("Space")
        frame.wait_for_function(
            "id => document.querySelector(`[data-detail-media-canvas-node=\"${CSS.escape(id)}\"] video.asset-detail-player`)?.paused === true",
            arg=second_id,
            timeout=3000,
        )

        frame.wait_for_function(
            "id => document.querySelector(`[data-detail-media-canvas-node=\"${CSS.escape(id)}\"] [data-video-description-marker]`)?.dataset.videoDescriptionSeek === '10'",
            arg=first_id,
            timeout=5000,
        )
        assert first_controls.locator("[data-video-description-marker]").count() == 1
        assert second_controls.locator("[data-video-description-marker]").count() == 0
        assert frame.evaluate("id => window.__qin683SetDuration(id, 60)", second_id) is True
        frame.wait_for_function(
            "id => document.querySelectorAll(`[data-detail-media-canvas-node=\"${CSS.escape(id)}\"] [data-video-description-marker]`).length === 2",
            arg=second_id,
            timeout=5000,
        )
        frame.locator(f'[data-detail-media-canvas-node="{second_id}"] video.asset-detail-player').evaluate(
            "video => { video.currentTime = 25; video.dispatchEvent(new Event('timeupdate')); }"
        )
        markers_a = first_controls.locator("[data-video-description-marker]").evaluate_all(
            "nodes => nodes.map(node => ({time: node.dataset.videoDescriptionSeek, summary: node.title.includes('A1')}))"
        )
        markers_b = second_controls.locator("[data-video-description-marker]").evaluate_all(
            "nodes => nodes.map(node => ({time: node.dataset.videoDescriptionSeek, summary: node.title.includes(node.dataset.videoDescriptionSeek === '20' ? 'B1' : 'B2')}))"
        )
        assert markers_a == [{"time": "10", "summary": True}], markers_a
        assert markers_b == [
            {"time": "20", "summary": True},
            {"time": "50", "summary": True},
        ], markers_b

        unset_context = second_node.locator('[data-detail-video-action="set-in"]')
        unset_context.click(button="right")
        status = page.locator("[data-gw-topbar-runner]").inner_text()
        assert "请先设置入点" in status

        second_controls.locator('.asset-detail-video-primary-controls [data-detail-video-action="toggle"]').click()
        frame.wait_for_function(
            "id => document.querySelector(`[data-detail-media-canvas-node=\"${CSS.escape(id)}\"] video.asset-detail-player`)?.paused === false",
            arg=second_id,
            timeout=3000,
        )
        frame.wait_for_function(
            "() => document.activeElement === document.querySelector('[data-detail-media-canvas-viewport]')",
            timeout=3000,
        )
        page.keyboard.press("Space")
        frame.wait_for_function(
            "id => document.querySelector(`[data-detail-media-canvas-node=\"${CSS.escape(id)}\"] video.asset-detail-player`)?.paused === true",
            arg=second_id,
            timeout=3000,
        )

        progress = second_controls.locator("[data-detail-video-progress]")
        if width >= 1440:
            progress_box = progress.bounding_box()
            assert progress_box is not None
            progress.click(position={"x": progress_box["width"] * 0.25, "y": progress_box["height"] / 2})
        else:
            progress.evaluate("node => { node.focus(); node.dispatchEvent(new MouseEvent('click', {bubbles:true, detail:1})); }")
        frame.wait_for_function(
            "() => document.activeElement === document.querySelector('[data-detail-media-canvas-viewport]')",
            timeout=3000,
        )
        page.keyboard.press("Space")
        frame.wait_for_function(
            "id => document.querySelector(`[data-detail-media-canvas-node=\"${CSS.escape(id)}\"] video.asset-detail-player`)?.paused === false",
            arg=second_id,
            timeout=3000,
        )
        page.keyboard.press("Space")
        frame.wait_for_function(
            "id => document.querySelector(`[data-detail-media-canvas-node=\"${CSS.escape(id)}\"] video.asset-detail-player`)?.paused === true",
            arg=second_id,
            timeout=3000,
        )

        frame.locator(f'[data-detail-media-canvas-node="{second_id}"] video.asset-detail-player').evaluate(
            "video => { video.currentTime = 11; video.dispatchEvent(new Event('timeupdate')); }"
        )
        page.keyboard.press("i")
        frame.wait_for_function(
            "id => document.querySelector(`[data-detail-media-canvas-node=\"${CSS.escape(id)}\"] [data-detail-video-in]`)?.textContent === '0:11'",
            arg=second_id,
            timeout=3000,
        )
        assert first_controls.locator("[data-detail-video-in]").inner_text() == "--:--"
        frame.locator(f'[data-detail-media-canvas-node="{second_id}"] video.asset-detail-player').evaluate(
            "video => { video.currentTime = 33; video.dispatchEvent(new Event('timeupdate')); }"
        )
        page.keyboard.press("o")
        frame.wait_for_function(
            "id => document.querySelector(`[data-detail-media-canvas-node=\"${CSS.escape(id)}\"] [data-detail-video-out]`)?.textContent === '0:33'",
            arg=second_id,
            timeout=3000,
        )
        assert first_controls.locator("[data-detail-video-out]").inner_text() == "--:--"
        page.keyboard.press("3")
        frame.wait_for_function(
            "id => document.querySelector(`[data-detail-media-canvas-node=\"${CSS.escape(id)}\"] video.asset-detail-player`)?.playbackRate === 1.5",
            arg=second_id,
            timeout=3000,
        )
        page.keyboard.press("c")
        frame.wait_for_function(
            "id => document.querySelector(`[data-detail-media-canvas-node=\"${CSS.escape(id)}\"] video.asset-detail-player`)?.playbackRate === 1.6",
            arg=second_id,
            timeout=3000,
        )
        page.keyboard.press("x")
        frame.wait_for_function(
            "id => document.querySelector(`[data-detail-media-canvas-node=\"${CSS.escape(id)}\"] video.asset-detail-player`)?.playbackRate === 1.5",
            arg=second_id,
            timeout=3000,
        )
        page.keyboard.press("z")
        frame.wait_for_function(
            "id => document.querySelector(`[data-detail-media-canvas-node=\"${CSS.escape(id)}\"] video.asset-detail-player`)?.playbackRate === 1",
            arg=second_id,
            timeout=3000,
        )
        assert first_controls.locator("video.asset-detail-player").evaluate("video => video.playbackRate") == pytest.approx(1)
        assert second_node.get_attribute("aria-selected") == "true"
        assert second_node.evaluate("node => node.classList.contains('is-active')") is True

        image = world.locator(f':scope > [data-detail-media-canvas-node="{image_id}"]')
        annotation = frame.locator('[data-detail-media-annotation-node="qin683-browser-note"]')
        assert image.count() == 1 and annotation.count() == 1
        image_box_before = image.bounding_box()
        annotation_box_before = annotation.bounding_box()
        viewport = frame.locator('[data-detail-media-canvas-viewport]')
        viewport_box = viewport.bounding_box()
        page.mouse.move(viewport_box["x"] + viewport_box["width"] / 2, viewport_box["y"] + viewport_box["height"] / 2)
        page.mouse.wheel(0, -120)
        frame.wait_for_function(
            "({imageId, before}) => document.querySelector(`[data-detail-media-canvas-node=\"${CSS.escape(imageId)}\"]`)?.getBoundingClientRect().width > before",
            arg={"imageId": image_id, "before": image_box_before["width"]},
            timeout=10000,
        )
        image_box_after = image.bounding_box()
        annotation_box_after = annotation.bounding_box()
        assert image_box_after["width"] > image_box_before["width"]
        assert annotation_box_after["width"] > annotation_box_before["width"]

        # 连续滚轮下图片、视频共同围绕鼠标锚点缩放，缩放和位移共走布局。
        anchor_x = viewport_box["x"] + viewport_box["width"] / 2
        anchor_y = viewport_box["y"] + viewport_box["height"] / 2
        for delta in (120, 120, 120, -120, -120, -120):
            before = [image.bounding_box(), first_node.bounding_box()]
            page.mouse.wheel(0, delta)
            frame.wait_for_function(
                "before => Math.abs(document.querySelector('[data-detail-media-canvas-world] [data-detail-media-canvas-node]').getBoundingClientRect().width - before) > 1",
                arg=before[1]["width"],
                timeout=10000,
            )
            after = [image.bounding_box(), first_node.bounding_box()]
            for old, new in zip(before, after, strict=True):
                assert (new["width"] - old["width"]) * delta < 0
                for axis, dimension, anchor in (("x", "width", anchor_x), ("y", "height", anchor_y)):
                    relative = (anchor - old[axis]) / old[dimension]
                    assert new[axis] + relative * new[dimension] == pytest.approx(anchor, abs=2)
            assert world.evaluate("node => getComputedStyle(node).transform") == "none"

        viewport_box = viewport.bounding_box()
        world_before = world.bounding_box()
        pan_x = viewport_box["x"] + viewport_box["width"] - 20
        pan_y = viewport_box["y"] + viewport_box["height"] - 20
        page.mouse.move(pan_x, pan_y)
        page.mouse.down(button="middle")
        page.mouse.move(pan_x + 42, pan_y + 27, steps=4)
        page.mouse.up(button="middle")
        world_after = world.bounding_box()
        assert world_after["x"] - world_before["x"] == pytest.approx(42, abs=2)
        assert world_after["y"] - world_before["y"] == pytest.approx(27, abs=2)
    finally:
        context.close()


@pytest.mark.parametrize("theme", ["dark", "light"])
def test_qin705_video_selection_keeps_all_canvas_nodes_stable(canvas_runtime, chrome_browser, theme):
    client, canvas_service = canvas_runtime
    created = canvas_service.create_canvas(
        CanvasCreateRequest(project_id="prj-0001", title="QIN-705 多视频"),
        canvas_kind="reference",
    )
    canvas_id = created.canvas_id
    items = [
        {"id": f"clip-{letter}", "name": f"clip-{letter}.mp4", "url": f"https://testserver.invalid/clip-{letter}.mp4", "media_kind": "video"}
        for letter in ("a", "b", "c")
    ]
    items.append({"id": "still-d", "name": "still-d.png", "url": "data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' width='640' height='360'%3E%3Crect width='640' height='360' fill='%23947b45'/%3E%3C/svg%3E", "media_kind": "image"})
    canvas_service.update_topology(
        canvas_id,
        CanvasTopologyUpdateRequest(expected_version=1, references={"reference_canvas": {"title": "QIN-705 多视频", "items": items}}),
    )
    ids = [f"{canvas_id}::ref::clip-{letter}" for letter in ("a", "b", "c")]
    context = chrome_browser.new_context(viewport={"width": 1440, "height": 1000})
    context.add_init_script(MEDIA_STATE_INIT)
    page = context.new_page()
    page.route("**/*", lambda route: _serve_testclient(client, route, canvas_id))
    try:
        page.goto(PAGE_URL, wait_until="domcontentloaded", timeout=120000)
        page.locator("#assetSidebarOverview").click()
        page.wait_for_function("() => !!document.querySelector('#assetVaultFrame')?.contentDocument?.getElementById('assetManagerRoot')", timeout=60000)
        frame = next(item for item in page.frames if urlsplit(item.url).path.endswith("/asset-manager.html"))
        frame.wait_for_function("() => !!window.GWAssetTreeBridge?.activate", timeout=30000)
        frame.evaluate("key => window.GWAssetTreeBridge.activate(key)", f"system:canvas-assets:cat:reference:canvas:{canvas_id}")
        frame.wait_for_selector(f'[data-canvas-asset-preview="{ids[0]}"]', timeout=30000)
        frame.locator(f'[data-canvas-asset-preview="{ids[0]}"]').first.evaluate("node => node.click()")
        frame.wait_for_function("ids => ids.every(id => document.querySelector(`[data-detail-media-canvas-node=\"${CSS.escape(id)}\"] [data-detail-video-player-card]`))", arg=ids, timeout=30000)
        frame.evaluate("""theme => { for (const node of [document.documentElement,document.body]) { node.dataset.theme=theme; node.classList.toggle('theme-dark',theme==='dark'); node.classList.toggle('theme-light',theme==='light'); } }""", theme)
        frame.wait_for_function("() => Number(document.querySelector('[data-detail-media-canvas-world]')?.style.zoom) < 0.95", timeout=10000)
        frame.wait_for_timeout(150)
        frame.evaluate("""() => {
          const world=document.querySelector('[data-detail-media-canvas-world]');
          const nodes=[...world.querySelectorAll(':scope > [data-detail-media-canvas-node]')];
          const rect=node => {const r=node.getBoundingClientRect(); return [r.x,r.y,r.width,r.height];};
          const audit=window.__qin705={world,nodes,initial:nodes.map(rect),frames:[],running:true};
          const tick=()=>{if(!audit.running)return; audit.frames.push({same:document.querySelector('[data-detail-media-canvas-world]')===world,nodes:nodes.map(node=>({connected:node.isConnected,rect:rect(node)}))});requestAnimationFrame(tick);};
          requestAnimationFrame(tick);
        }""")
        for target_id in (ids[1], ids[2], ids[0], ids[1]):
            frame.locator(f'[data-detail-media-canvas-node="{target_id}"] [data-detail-video-player-window]').click(position={"x": 12, "y": 12})
            frame.wait_for_timeout(80)
            assert frame.locator(f'[data-detail-media-canvas-world] > [data-detail-media-canvas-node="{target_id}"]').get_attribute("aria-selected") == "true"
        audit = frame.evaluate("() => {const a=window.__qin705; a.running=false; return {initial:a.initial,frames:a.frames};}")
        assert len(audit["frames"]) >= 4
        for sample in audit["frames"]:
            assert sample["same"], "切换视频时画布节点被重建"
            for old, node in zip(audit["initial"], sample["nodes"], strict=True):
                assert node["connected"], "切换视频时素材节点被重建"
                assert node["rect"] == pytest.approx(old, abs=0.75)
    finally:
        context.close()
