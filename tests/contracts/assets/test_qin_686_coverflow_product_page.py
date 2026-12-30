"""QIN-686：通过官方资产页入口覆盖 Coverflow 的真实 Chrome 行为。"""

from __future__ import annotations

import re
import struct
import zlib
from urllib.parse import urlsplit

import playwright.sync_api as browser_api
import pytest
from fastapi.testclient import TestClient
from playwright_support import (
    browser_channel_available,
    launch_chromium,
    open_playwright,
)

from gw.api.app import app

pytestmark = [
    pytest.mark.browser,
    pytest.mark.skipif(
        not browser_channel_available(),
        reason="系统 Chrome 与 Playwright 自带内核均不可用；先安装其一（python -m playwright install chromium）或安装系统 Chrome",
    ),
]


AUTH_HEADERS = {"Authorization": "Bearer cleanroom-test", "X-User-Role": "editor"}
VIEWPORTS = (724, 900, 1440, 1920)


def _png_chunk(kind: bytes, payload: bytes) -> bytes:
    return (
        struct.pack(">I", len(payload))
        + kind
        + payload
        + struct.pack(">I", zlib.crc32(kind + payload) & 0xFFFFFFFF)
    )


def _solid_png(width: int, height: int, color: tuple[int, int, int]) -> bytes:
    """生成不含色域/位深附加元数据、可验证取样值的真 PNG。"""
    scanline = b"\x00" + bytes(color) * width
    return (
        b"\x89PNG\r\n\x1a\n"
        + _png_chunk(b"IHDR", struct.pack(">IIBBBBB", width, height, 8, 2, 0, 0, 0))
        + _png_chunk(b"IDAT", zlib.compress(scanline * height))
        + _png_chunk(b"IEND", b"")
    )


def _seed_assets(client: TestClient) -> list[tuple[str, str]]:
    samples = (
        ("QIN-686-gold.png", 40, 24, (0xC8, 0xA4, 0x5B)),
        ("QIN-686-blue.png", 32, 20, (0x34, 0x78, 0xC8)),
        ("QIN-686-green.png", 48, 30, (0x36, 0xA6, 0x78)),
    )
    assets = []
    for name, width, height, color in samples:
        response = client.post(
            "/api/asset-registry/assets/import",
            headers=AUTH_HEADERS,
            data={"name": name},
            files={"file": (name, _solid_png(width, height, color), "image/png")},
        )
        assert response.status_code == 200, response.text
        assets.append((response.json()["asset_ids"][0], name))
    return assets


def _serve_test_client(client: TestClient, route) -> None:
    """将官方页面的同源请求交给隔离 FastAPI TestClient，拒绝外网请求。"""
    parsed = urlsplit(route.request.url)
    if parsed.hostname != "testserver":
        route.abort()
        return

    path = parsed.path + ("?" + parsed.query if parsed.query else "")
    request_headers = route.request.headers
    headers = {
        key: request_headers[key]
        for key in ("authorization", "x-user-role", "content-type", "range")
        if key in request_headers
    }
    response = client.request(
        route.request.method,
        path,
        content=route.request.post_data,
        headers=headers,
    )
    route.fulfill(
        status=response.status_code,
        body=response.content,
        headers={"content-type": response.headers.get("content-type", "text/plain")},
    )


def _coverflow_geometry(frame) -> dict:
    return frame.locator("[data-gw-coverflow='fullscreen']").evaluate(
        """surface => {
            const overlay = surface.closest('.gw-coverflow-overlay');
            const rect = surface.getBoundingClientRect();
            const overlayRect = overlay.getBoundingClientRect();
            return {
                viewportWidth: window.innerWidth,
                viewportHeight: window.innerHeight,
                hostPageWidth: window.parent.innerWidth,
                padding: getComputedStyle(surface).padding,
                overlayPadding: getComputedStyle(overlay).padding,
                left: rect.left,
                top: rect.top,
                right: rect.right,
                bottom: rect.bottom,
                overlayLeft: overlayRect.left,
                overlayTop: overlayRect.top,
                overlayRight: overlayRect.right,
                overlayBottom: overlayRect.bottom,
                scrollWidth: document.documentElement.scrollWidth,
                clientWidth: document.documentElement.clientWidth,
            };
        }"""
    )


def _assert_geometry(geometry: dict, page_width: int) -> None:
    assert geometry["hostPageWidth"] == page_width
    assert geometry["padding"] == ("10px" if geometry["viewportWidth"] <= 760 else "12px")
    assert geometry["overlayPadding"] == "10px"
    assert geometry["overlayLeft"] == 0
    assert geometry["overlayTop"] == 0
    assert geometry["left"] == 10
    assert geometry["top"] == 10
    assert geometry["right"] == geometry["viewportWidth"] - 10
    assert geometry["bottom"] == geometry["viewportHeight"] - 10
    assert geometry["scrollWidth"] <= geometry["clientWidth"]


def _click_filmstrip_name(surface, name: str) -> None:
    items = surface.locator("[data-gw-coverflow-filmstrip-item]")
    for index in range(items.count()):
        item = items.nth(index)
        if item.get_attribute("aria-label") == f"切换到 {name}":
            item.click()
            return
    raise AssertionError(f"胶片条中没有素材：{name}")


def test_official_asset_product_page_coverflow_behavior_and_four_viewports():
    with TestClient(app) as client, open_playwright(browser_api) as playwright:
        assets = _seed_assets(client)
        names = [name for _, name in assets]
        browser = launch_chromium(playwright)
        try:
            page = browser.new_page(viewport={"width": 724, "height": 900})
            page.set_default_timeout(10000)
            page.set_extra_http_headers(AUTH_HEADERS)
            page.add_init_script(
                "try { localStorage.removeItem('gw:asset-sidebar-collapsed'); } catch (_) {}"
            )
            page.route("**/*", lambda route: _serve_test_client(client, route))
            page.goto("http://testserver/static/pages/assets.html", wait_until="load")
            assert page.title()
            page.locator("#assetVaultSidebar").wait_for(state="visible")
            page.locator("#assetVaultFrame").wait_for(state="attached")
            frame = page.frame_locator("#assetVaultFrame")
            frame.locator("link[href*='asset-manager-coverflow.css']").wait_for(state="attached")
            frame.locator("script[src*='asset-manager/coverflow.js']").wait_for(state="attached")

            asset_id, _ = assets[0]
            card = frame.locator(f'[data-registry-card="{asset_id}"]')
            card.wait_for(state="visible")
            # 测试账号的提示遮罩会挡住指针；清除提示层后，后续均走真实产品控件。
            frame.locator(".asset-review-layer.auth-open").evaluate_all(
                "layers => layers.forEach(layer => layer.classList.remove('auth-open'))"
            )
            assert not page.locator("#assetVaultSidebar").evaluate(
                "sidebar => sidebar.classList.contains('is-collapsed')"
            )

            # 从真实资产卡片与工具栏进入 Coverflow，并验证 QIN-590 左栏联动。
            card.click()
            open_button = frame.locator("[data-registry-coverflow-open]")
            open_button.wait_for(state="visible")
            assert open_button.is_enabled()
            open_button.click()
            surface = frame.locator("[data-gw-coverflow='fullscreen']")
            surface.wait_for(state="visible")
            assert page.locator("#assetVaultSidebar").evaluate(
                "sidebar => sidebar.classList.contains('is-collapsed')"
            )
            frame.locator(".gw-coverflow-media").evaluate("media => media.decode()")

            # 首尾按钮和非按钮舞台都只能切通道，焦点必须留在原位置。
            close_button = surface.locator("[data-gw-coverflow-action='close']")
            assert close_button.evaluate("button => document.activeElement === button")
            page.keyboard.press("Shift+Tab")
            assert surface.locator("[data-gw-coverflow-channel='luma']").get_attribute(
                "aria-pressed"
            ) == "true"
            assert close_button.evaluate("button => document.activeElement === button")
            page.keyboard.press("Tab")
            assert surface.locator("[data-gw-coverflow-channel='rgb']").get_attribute(
                "aria-pressed"
            ) == "true"
            assert close_button.evaluate("button => document.activeElement === button")
            stage_focus = surface.locator(".gw-coverflow-stage")
            stage_focus.evaluate("stage => stage.focus()")
            page.keyboard.press("Tab")
            assert surface.locator("[data-gw-coverflow-channel='r']").get_attribute(
                "aria-pressed"
            ) == "true"
            assert stage_focus.evaluate("stage => document.activeElement === stage")
            page.keyboard.press("Shift+Tab")
            assert surface.locator("[data-gw-coverflow-channel='rgb']").get_attribute(
                "aria-pressed"
            ) == "true"
            assert stage_focus.evaluate("stage => document.activeElement === stage")

            results = []
            for width in VIEWPORTS:
                page.set_viewport_size({"width": width, "height": 900})
                page.evaluate(
                    "() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)))"
                )
                geometry = _coverflow_geometry(frame)
                _assert_geometry(geometry, width)
                results.append({"pageWidth": width, **geometry})
            print(f"QIN-686 official product-page Chrome geometry: {results}")

            page.set_viewport_size({"width": 1440, "height": 900})
            page.evaluate(
                "() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)))"
            )
            media = surface.locator(".gw-coverflow-media")
            media.evaluate("image => image.decode()")
            stage = surface.locator(".gw-coverflow-track [data-gw-coverflow-slide]")
            filmstrip = surface.locator(".gw-coverflow-filmstrip")
            filmstrip_items = surface.locator("[data-gw-coverflow-filmstrip-item]")
            current_name = surface.locator(".gw-coverflow-current-name")
            count = surface.locator(".gw-coverflow-count")

            # 单一中央素材，N 项胶片仅显示缩略图；名称只在顶部当前素材栏出现。
            assert stage.count() == 1
            assert filmstrip_items.count() == len(assets)
            assert current_name.inner_text() in names
            assert all(name not in filmstrip.inner_text() for name in names)
            assert int(count.inner_text().split("/")[1]) == len(assets)

            # 点击胶片条及下一张按钮必须同步更新中央图、名称与计数。
            non_current = surface.locator(
                "[data-gw-coverflow-filmstrip-item]:not([aria-current='true'])"
            ).first
            selected_name = non_current.get_attribute("aria-label").removeprefix("切换到 ")
            non_current.click()
            assert current_name.inner_text() == selected_name
            before_next = int(count.inner_text().split("/")[0])
            surface.locator("[data-gw-coverflow-action='next']").click()
            after_next = int(count.inner_text().split("/")[0])
            assert after_next == before_next % len(assets) + 1
            assert current_name.inner_text() != selected_name
            assert stage.count() == 1

            # FIT 保持在画布内；200% 的媒体矩形严格等于固有尺寸的两倍。
            media = surface.locator(".gw-coverflow-media")
            media.evaluate("image => image.decode()")
            intrinsic = media.evaluate(
                "image => ({width: image.naturalWidth, height: image.naturalHeight})"
            )
            surface.locator("[data-gw-coverflow-action='zoom-fit']").click()
            fit_rect = media.evaluate(
                "image => ({width: image.getBoundingClientRect().width, height: image.getBoundingClientRect().height})"
            )
            canvas_size = surface.locator("[data-gw-coverflow-canvas]").evaluate(
                "canvas => ({width: canvas.clientWidth, height: canvas.clientHeight})"
            )
            assert fit_rect["width"] <= canvas_size["width"] + 1
            assert fit_rect["height"] <= canvas_size["height"] + 1
            zoom_200 = surface.locator("[data-gw-coverflow-action='zoom-200']")
            zoom_200.click()
            zoom_rect = media.evaluate(
                "image => ({width: image.getBoundingClientRect().width, height: image.getBoundingClientRect().height})"
            )
            assert abs(zoom_rect["width"] - intrinsic["width"] * 2) <= 1
            assert abs(zoom_rect["height"] - intrinsic["height"] * 2) <= 1

            # R 通道矩阵有效；Tab / Shift+Tab 循环通道且焦点留在原缩放按钮。
            zoom_200.evaluate("button => button.focus()")
            page.keyboard.press("Tab")
            red_channel = surface.locator("[data-gw-coverflow-channel='r']")
            assert red_channel.get_attribute("aria-pressed") == "true"
            assert zoom_200.evaluate("button => document.activeElement === button")
            matrix = surface.locator("feColorMatrix").get_attribute("values")
            assert matrix.split() == [
                "1", "0", "0", "0", "0", "1", "0", "0", "0", "0",
                "1", "0", "0", "0", "0", "0", "0", "0", "1", "0",
            ]
            page.keyboard.press("Shift+Tab")
            assert surface.locator("[data-gw-coverflow-channel='rgb']").get_attribute(
                "aria-pressed"
            ) == "true"
            assert zoom_200.evaluate("button => document.activeElement === button")

            # 当前媒体 ID/尺寸存在，缺失色域和位深保持 '-'。
            media = surface.locator(".gw-coverflow-media")
            media.evaluate("image => image.decode()")
            metadata = surface.locator(".gw-coverflow-metadata-item")
            fields = metadata.evaluate_all(
                "items => Object.fromEntries(items.map(item => [item.querySelector('small').textContent, item.querySelector('strong').textContent]))"
            )
            assert fields["ID"] != "-"
            assert fields["尺寸"] == f"{media.evaluate('(image) => image.naturalWidth')} × {media.evaluate('(image) => image.naturalHeight')}"
            assert fields["色域"] == "-"
            assert fields["位深"] == "-"

            # 对固定金色 PNG 实际点击吸取；坐标有效且颜色等于像素值。
            _click_filmstrip_name(surface, "QIN-686-gold.png")
            media = surface.locator(".gw-coverflow-media")
            media.evaluate("image => image.decode()")
            surface.locator("[data-gw-coverflow-channel='rgb']").click()
            surface.locator("[data-gw-coverflow-action='sample']").click()
            frame.locator("body").evaluate(
                """body => {
                    window.__qin686EditRequests = 0;
                    window.addEventListener('gw:asset-coverflow-request-edit', () => {
                        window.__qin686EditRequests += 1;
                    });
                }"""
            )
            media.dblclick(position={"x": 20, "y": 12})
            assert frame.locator("body").evaluate("body => window.__qin686EditRequests") == 0
            readout = surface.locator(".gw-coverflow-sample-readout").inner_text()
            coordinates = surface.locator(".gw-coverflow-sample-coordinates").inner_text()
            assert "#C8A45B" in readout
            assert re.search(r"X:\s*\d+\s*\|\s*Y:\s*\d+", coordinates)
            surface.locator("[data-gw-coverflow-swatch-index]").first.click()
            sample_copy = surface.locator(".gw-coverflow-sample-copy")
            assert sample_copy.locator("svg").count() == 1
            assert sample_copy.locator("i[data-lucide]").count() == 0

            # 任一用户交互会立即暂停 5 秒自动浏览。
            autoplay = surface.locator("[data-gw-coverflow-action='autoplay']")
            autoplay.click()
            assert autoplay.get_attribute("aria-pressed") == "true"
            surface.locator("[data-gw-coverflow-channel='rgb']").click()
            autoplay.evaluate("button => button.focus()")
            page.keyboard.press("Tab")
            assert surface.locator("[data-gw-coverflow-channel='r']").get_attribute(
                "aria-pressed"
            ) == "true"
            assert autoplay.get_attribute("aria-pressed") == "false"
            assert autoplay.evaluate("button => document.activeElement === button")
            page.keyboard.press("Shift+Tab")
            assert surface.locator("[data-gw-coverflow-channel='rgb']").get_attribute(
                "aria-pressed"
            ) == "true"
            assert autoplay.evaluate("button => document.activeElement === button")

            # E 走产品中的单图编辑器入口；嵌入模式保留胶片条且隐藏全屏工具。
            page.keyboard.press("e")
            embedded = frame.locator("[data-gw-coverflow='editor']")
            embedded.wait_for(state="visible")
            assert embedded.locator(".gw-coverflow-filmstrip-item").count() == len(assets)
            assert embedded.locator(".gw-coverflow-zoom").count() == 0
            assert embedded.locator(".gw-coverflow-channel").count() == 0
            assert embedded.locator("[data-gw-coverflow-action='sample']").count() == 0
            drag_handle = embedded.locator(".gw-coverflow-drag-handle")
            assert drag_handle.locator("svg").count() == 1
            assert drag_handle.locator("i[data-lucide]").count() == 0
            embedded.locator(
                "[data-gw-coverflow-filmstrip-item]:not([aria-current='true'])"
            ).first.click()
            assert drag_handle.locator("svg").count() == 1
            assert drag_handle.locator("i[data-lucide]").count() == 0
            edits_before_embedded_dblclick = frame.locator("body").evaluate(
                "body => window.__qin686EditRequests"
            )
            embedded.locator(".gw-coverflow-media").dblclick()
            assert frame.locator("body").evaluate(
                "body => window.__qin686EditRequests"
            ) == edits_before_embedded_dblclick + 1
            assert not page.locator("#assetVaultSidebar").evaluate(
                "sidebar => sidebar.classList.contains('is-collapsed')"
            )
            assert frame.locator("[data-gw-coverflow='fullscreen']").count() == 0

            print(
                "QIN-686 official product-page behavior: real toolbar entry, filmstrip, "
                "zoom, channel focus boundaries, sampling icons, autoplay pause, metadata, "
                "editor icons, and embedded double-click editing passed"
            )
        finally:
            browser.close()


def test_official_fullscreen_coverflow_double_click_opens_image_editor():
    with TestClient(app) as client, open_playwright(browser_api) as playwright:
        assets = _seed_assets(client)
        browser = launch_chromium(playwright)
        try:
            page = browser.new_page(viewport={"width": 1440, "height": 900})
            page.set_default_timeout(10000)
            page.set_extra_http_headers(AUTH_HEADERS)
            page.add_init_script(
                "try { localStorage.removeItem('gw:asset-sidebar-collapsed'); } catch (_) {}"
            )
            page.route("**/*", lambda route: _serve_test_client(client, route))
            page.goto("http://testserver/static/pages/assets.html", wait_until="load")
            frame = page.frame_locator("#assetVaultFrame")
            frame.locator("link[href*='asset-manager-coverflow.css']").wait_for(state="attached")
            asset_id, _ = assets[0]
            frame.locator(f'[data-registry-card="{asset_id}"]').wait_for(state="visible")
            frame.locator(".asset-review-layer.auth-open").evaluate_all(
                "layers => layers.forEach(layer => layer.classList.remove('auth-open'))"
            )
            frame.locator(f'[data-registry-card="{asset_id}"]').click()
            frame.locator("[data-registry-coverflow-open]").click()
            fullscreen = frame.locator("[data-gw-coverflow='fullscreen']")
            fullscreen.wait_for(state="visible")
            media = fullscreen.locator(".gw-coverflow-media")
            media.evaluate("image => image.decode()")
            frame.locator("body").evaluate(
                """body => {
                    window.__qin686EditRequests = 0;
                    window.addEventListener('gw:asset-coverflow-request-edit', () => {
                        window.__qin686EditRequests += 1;
                    });
                }"""
            )
            media.dblclick()
            editor = frame.locator("[data-image-editor-overlay]")
            editor.wait_for(state="visible")
            frame.locator("[data-gw-coverflow='editor']").wait_for(state="visible")
            assert fullscreen.count() == 0
            assert frame.locator("body").evaluate(
                "body => window.__qin686EditRequests"
            ) == 1
            print("QIN-686 official product-page Chrome: fullscreen double-click opened image editor")
        finally:
            browser.close()


def test_official_reference_canvas_f_preserves_embedded_coverflow():
    with TestClient(app) as client, open_playwright(browser_api) as playwright:
        assets = _seed_assets(client)
        browser = launch_chromium(playwright)
        try:
            page = browser.new_page(viewport={"width": 1440, "height": 900})
            page.set_default_timeout(10000)
            page.set_extra_http_headers(AUTH_HEADERS)
            page.route("**/*", lambda route: _serve_test_client(client, route))
            page.goto("http://testserver/static/pages/assets.html", wait_until="load")
            frame = page.frame_locator("#assetVaultFrame")
            frame.locator("script[src*='asset-manager.js']").wait_for(state="attached")
            frame.locator("script[src*='asset-manager/coverflow.js']").wait_for(state="attached")
            reference_assets = [
                {
                    "id": asset_id,
                    "asset_id": asset_id,
                    "name": name,
                    "kind": "image",
                    "media_type": "image",
                    "url": f"/api/asset-registry/assets/{asset_id}/media",
                    "public_url": f"/api/asset-registry/assets/{asset_id}/media",
                }
                for asset_id, name in assets
            ]
            frame.locator("body").evaluate(
                """async (body, config) => {
                    const app = await import('/static/js/modules/asset-manager.js');
                    const viewer = document.createElement('section');
                    viewer.className = 'asset-detail-viewer';
                    viewer.dataset.qin686Reference = '';
                    const shell = document.createElement('div');
                    shell.className = 'asset-detail-media-canvas-shell';
                    const viewport = document.createElement('div');
                    viewport.dataset.detailMediaCanvasViewport = '';
                    viewport.tabIndex = 0;
                    const node = document.createElement('div');
                    node.dataset.detailMediaCanvasNode = config.assets[0].id;
                    node.tabIndex = 0;
                    viewport.append(node);
                    const toggle = document.createElement('button');
                    toggle.type = 'button';
                    toggle.dataset.detailMediaCoverflowToggle = '';
                    viewer.append(toggle, shell, viewport);
                    body.append(viewer);
                    app.setDetailViewerState({
                        open: true,
                        source: 'registry',
                        referenceCanvasMode: true,
                        referenceCanvasStructureId: 'qin-686-test-reference',
                        items: config.assets,
                        mediaCanvasItems: [config.assets[0]],
                        mediaCanvasSelectedIds: new Set([config.assets[0].id]),
                        mediaCanvasSelectionOrder: [config.assets[0].id],
                        mediaCanvasActiveId: config.assets[0].id,
                        index: 0,
                    });
                    await app.gwCall('coverflow-bridge', 'setDetailMediaCanvasCoverflowVisible', true);
                }""",
                {"assets": reference_assets},
            )
            reference_viewer = frame.locator(".asset-detail-viewer[data-qin686-reference]")
            reference_host = reference_viewer.locator(".asset-detail-media-canvas-shell")
            reference_embedded = reference_host.locator("[data-gw-coverflow='editor']")
            reference_embedded.wait_for(state="visible")
            reference_toggle = reference_viewer.locator("[data-detail-media-coverflow-toggle]")
            assert reference_toggle.get_attribute("aria-pressed") == "true"
            reference_node = reference_viewer.locator("[data-detail-media-canvas-node]")
            reference_node.focus()
            assert reference_node.evaluate("node => document.activeElement === node")
            page.keyboard.press("f")
            nested_fullscreen = frame.locator("[data-gw-coverflow='fullscreen']")
            nested_fullscreen.wait_for(state="visible")
            assert reference_embedded.count() == 1
            assert "gw-coverflow-embedded-host" in (reference_host.get_attribute("class") or "")
            assert reference_toggle.get_attribute("aria-pressed") == "true"
            page.keyboard.press("Escape")
            nested_fullscreen.wait_for(state="detached")
            assert reference_embedded.count() == 1
            assert "gw-coverflow-embedded-host" in (reference_host.get_attribute("class") or "")
            assert reference_toggle.get_attribute("aria-pressed") == "true"
            print("QIN-686 official product-page Chrome: reference F preserves embedded Coverflow through close")
        finally:
            browser.close()
