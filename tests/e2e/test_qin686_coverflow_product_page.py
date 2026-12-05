"""QIN-686：从官方资产产品页打开 Coverflow，并在真实 Chrome 回读四宽布局。"""

from urllib.parse import urlsplit

import pytest
from fastapi.testclient import TestClient
from playwright_support import open_playwright

from gw.api.app import app


VIEWPORTS = (724, 900, 1440, 1920)


def _serve_test_client(client: TestClient, route) -> None:
    """将真实 Chrome 的同源请求交给 FastAPI TestClient，拒绝外网请求。"""
    parsed = urlsplit(route.request.url)
    if parsed.hostname != "testserver":
        route.abort()
        return

    path = parsed.path + ("?" + parsed.query if parsed.query else "")
    response = client.request(
        route.request.method,
        path,
        content=route.request.post_data,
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


def test_official_asset_product_page_coverflow_padding_at_four_viewports():
    browser_api = pytest.importorskip("playwright.sync_api")
    with TestClient(app) as client, open_playwright(browser_api) as playwright:
        try:
            browser = playwright.chromium.launch(channel="chrome", headless=True)
        except browser_api.Error as exc:
            pytest.skip(f"Chrome 不可启动，产品页浏览器证据未取得：{exc}")

        try:
            page = browser.new_page(viewport={"width": 724, "height": 900})
            page.set_default_timeout(8000)
            page.route("**/*", lambda route: _serve_test_client(client, route))
            page.goto("http://testserver/static/pages/assets.html", wait_until="load")
            assert page.title()
            page.locator("#assetVaultFrame").wait_for(state="attached")
            frame = page.frame_locator("#assetVaultFrame")
            frame.locator("link[href*='asset-manager-coverflow.css']").wait_for(state="attached")
            frame.locator("script[src*='asset-manager/coverflow.js']").wait_for(state="attached")

            # 使用组件公开的打开事件，在官方产品页实际 iframe 中创建真实 Coverflow DOM。
            frame.locator("body").evaluate(
                """body => {
                    const event = new CustomEvent('gw:asset-coverflow-open', {
                        detail: {
                            mode: 'fullscreen',
                            source: 'registry',
                            scope: 'library',
                            assets: [{
                                id: 'ast-qin686-browser-check',
                                name: 'QIN-686-browser-check.svg',
                                kind: 'image',
                                url: 'data:image/svg+xml,%3Csvg xmlns=%22http://www.w3.org/2000/svg%22 width=%2240%22 height=%2224%22%3E%3Crect width=%2240%22 height=%2224%22 fill=%22%23c8a45b%22/%3E%3C/svg%3E'
                            }],
                            currentAssetId: 'ast-qin686-browser-check'
                        }
                    });
                    window.dispatchEvent(event);
                }"""
            )
            surface = frame.locator("[data-gw-coverflow='fullscreen']")
            surface.wait_for(state="visible")
            frame.locator("[data-gw-coverflow-slide]").wait_for(state="attached")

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
        finally:
            browser.close()
