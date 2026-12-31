from __future__ import annotations

import io
import sys
from pathlib import Path
from typing import Any
from urllib.parse import parse_qs, urlsplit

import pytest
from fastapi.testclient import TestClient
from PIL import Image
from playwright_support import (
    browser_channel_available,
    launch_chromium,
    open_playwright,
)

from gw.api import routes_canvas_closure, routes_god_canvas
from gw.api.app import create_app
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


AUTH = {"Authorization": "Bearer cleanroom-test", "X-User-Role": "editor"}
IMAGE_ASSET_ID = "qin695_help_image"
VIDEO_ASSET_ID = "qin695_help_video"
IMAGE_REF_ID = "qin695_ref_image"
VIDEO_REF_ID = "qin695_ref_video"
# embedded=1 打开真实素材库页且保留看板标签；vault=1 会隐藏 #assetBoardTabs。
PAGE_URL = "http://testserver/static/asset-manager.html?embedded=1"


def _png() -> bytes:
    buffer = io.BytesIO()
    Image.new("RGB", (320, 180), (42, 58, 72)).save(buffer, format="PNG")
    return buffer.getvalue()


def _runtime(tmp_path: Path, monkeypatch: Any) -> dict[str, Path]:
    data = tmp_path / "data"
    roots = tmp_path / "roots"
    data.mkdir()
    roots.mkdir()
    image_source = roots / "qin695-image.png"
    image_source.write_bytes(_png())
    video_source = roots / "qin695-video.mp4"
    # The browser uses a fixed PNG poster for this video fixture. The source
    # exists for the real registry/media route, but does not need an encoder.
    video_source.write_bytes(b"qin695 video fixture; poster is supplied by the test route")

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
        "metadata": {"width": 320, "height": 180} if kind == "image" else {},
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
    canvas_service = GodCanvasService(seed_golden_fixture=False)
    created = canvas_service.create_canvas(
        CanvasCreateRequest(project_id="prj-0001", title="QIN-695 浏览器参考画布"),
        canvas_kind="reference",
    )
    canvas_service.update_topology(
        created.canvas_id,
        CanvasTopologyUpdateRequest(
            expected_version=1,
            references={
                "reference_canvas": {
                    "title": "QIN-695 浏览器参考画布",
                    "items": [
                        {"id": IMAGE_REF_ID, "asset_id": IMAGE_ASSET_ID, "name": "", "url": ""},
                        {"id": VIDEO_REF_ID, "asset_id": VIDEO_ASSET_ID, "name": "", "url": ""},
                    ],
                }
            },
        ),
    )
    return canvas_service, created.canvas_id


def _serve_frontend_entry(client: TestClient, route: Any) -> None:
    parsed = urlsplit(route.request.url)
    if parsed.hostname != "testserver":
        route.abort()
        return

    params = parse_qs(parsed.query)
    if parsed.path == "/api/media-preview" and params.get("asset_id", [""])[0] in {
        IMAGE_ASSET_ID,
        VIDEO_ASSET_ID,
    }:
        # 产品为视频生成的预览地址返回固定 PNG，避免依赖本机编码器。
        route.fulfill(status=200, body=_png(), headers={"content-type": "image/png"})
        return

    headers = {
        "authorization": AUTH["Authorization"],
        "x-user-role": AUTH["X-User-Role"],
    }
    for name in (
        "accept",
        "content-type",
        "if-none-match",
        "cookie",
        "range",
    ):
        value = route.request.headers.get(name)
        if value:
            headers[name] = value
    request_path = parsed.path + ("?" + parsed.query if parsed.query else "")
    response = client.request(
        route.request.method,
        request_path,
        headers=headers,
        content=route.request.post_data,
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
    route.fulfill(status=response.status_code, body=response.content, headers=response_headers)


def _geometry_report(page: Any) -> dict[str, Any] | None:
    return page.evaluate(
        """() => {
            const viewport = document.querySelector('.asset-detail-viewer [data-detail-media-canvas-viewport]');
            const help = viewport?.querySelector('[data-detail-media-canvas-help]');
            if (!viewport || !help) return null;
            const box = element => {
                const rect = element.getBoundingClientRect();
                return {
                    x: rect.x, y: rect.y, left: rect.left, top: rect.top,
                    right: rect.right, bottom: rect.bottom,
                    width: rect.width, height: rect.height,
                };
            };
            const style = getComputedStyle(help);
            return {
                hasVideoDock: viewport.classList.contains('has-video-dock'),
                viewport: box(viewport),
                help: box(help),
                style: {
                    position: style.position,
                    left: style.left,
                    top: style.top,
                    bottom: style.bottom,
                    display: style.display,
                },
            };
        }"""
    )


def _assert_geometry(page: Any, *, mode: str, media: str, width: int, theme: str) -> None:
    expected_dock = media == "video"
    context = (
        f"mode={mode}, width={width}, theme={theme}, "
        f"video_dock={expected_dock}, media={media}"
    )
    page.set_viewport_size({"width": width, "height": 900})
    page.evaluate(
        """theme => {
            const root = document.documentElement;
            root.dataset.theme = theme;
            for (const name of ['theme-dark', 'theme-light', 'studio-theme-dark', 'studio-theme-light']) {
                root.classList.remove(name);
            }
            root.classList.add(`theme-${theme}`, `studio-theme-${theme}`);
        }""",
        theme,
    )
    page.wait_for_function(
        """width => {
            const viewport = document.querySelector('.asset-detail-viewer [data-detail-media-canvas-viewport]');
            const help = viewport?.querySelector('[data-detail-media-canvas-help]');
            return window.innerWidth === width && viewport && help
                && help.getBoundingClientRect().width > 0
                && help.getBoundingClientRect().height > 0;
        }""",
        arg=width,
        timeout=20_000,
    )
    report = _geometry_report(page)
    assert report is not None, f"{context}; 缺少真实视口/帮助栏几何，actual={report!r}"
    detail = f"{context}; actual bbox/style={report!r}"
    assert report["hasVideoDock"] is expected_dock, detail
    assert report["viewport"]["width"] > 0 and report["viewport"]["height"] > 0, detail
    assert report["help"]["width"] > 0 and report["help"]["height"] > 0, detail
    assert report["style"]["left"] == "14px", detail
    assert report["style"]["top"] == "14px", detail
    # getComputedStyle 会把 bottom:auto 算成距包含块底边的已用像素，不能用字符串 auto 判断。
    # 真实几何：栏贴视口左上 14px，且明显不贴底。
    assert abs(report["help"]["left"] - (report["viewport"]["left"] + 14)) <= 1, detail
    assert abs(report["help"]["top"] - (report["viewport"]["top"] + 14)) <= 1, detail
    assert report["viewport"]["bottom"] - report["help"]["bottom"] > 20, detail


def test_reference_and_detail_help_use_real_chrome_layout_and_behavior(
    tmp_path: Path, monkeypatch: Any
) -> None:
    runtime = _runtime(tmp_path, monkeypatch)
    _save_registry(runtime)
    canvas_service, canvas_id = _create_reference_canvas()
    monkeypatch.setattr(routes_god_canvas, "default_god_canvas_service", canvas_service)
    monkeypatch.setattr(
        routes_canvas_closure,
        "closure",
        CanvasClosureService(
            canvas_service=canvas_service,
            shared_folder_service=SharedFolderService(),
        ),
    )

    try:
        from playwright import sync_api as browser_api
    except ImportError as exc:
        pytest.skip(f"Playwright 不可用，真实 Chrome 证据未取得：{exc}")

    # This runner's default asyncio selector portal can miss cross-thread wakeups;
    # uvloop keeps the same TestClient ASGI path live for the real browser route.
    # Windows（含本机复核）没有 uvloop：anyio 在 use_uvloop=True 时会转而 import
    # 未安装的 winloop 并直接报错，因此仅非 Windows 平台启用。
    backend_options = {} if sys.platform == "win32" else {"use_uvloop": True}
    with TestClient(create_app(), backend_options=backend_options) as client, open_playwright(
        browser_api
    ) as playwright:
        reference_index = client.get("/api/canvas-assets", headers=AUTH)
        assert reference_index.status_code == 200, reference_index.text
        reference_items = reference_index.json()["items"]
        assert {
            item["id"]
            for item in reference_items
            if item.get("canvas_id") == canvas_id and item.get("canvas_kind") == "reference"
        } == {
            f"{canvas_id}::ref::{IMAGE_REF_ID}",
            f"{canvas_id}::ref::{VIDEO_REF_ID}",
        }

        try:
            browser = launch_chromium(playwright)
        except Exception as exc:
            pytest.skip(f"系统 Chrome 与自带内核均不可启动，真实页面几何/行为证据未取得：{exc}")

        try:
            page = browser.new_page(viewport={"width": 1440, "height": 900})
            page.route("**/*", lambda route: _serve_frontend_entry(client, route))
            page.goto(PAGE_URL)
            image_card = page.locator(f'[data-registry-card="{IMAGE_ASSET_ID}"]')
            video_card = page.locator(f'[data-registry-card="{VIDEO_ASSET_ID}"]')
            image_card.wait_for(state="visible", timeout=20_000)
            video_card.wait_for(state="visible", timeout=20_000)
            # 详情双击监听在延后域 preview.js 里；首卡可见时闸门才刚打开，
            # 必须等该模块加载完成后再双击，否则产品事件监听尚未挂上。
            # 匹配 preview.js，不要误匹配 lut-preview.js。
            page.wait_for_function(
                """() => performance.getEntriesByType('resource').some((entry) =>
                    /\\/asset-manager\\/preview\\.js(\\?|$)/.test(entry.name)
                    && entry.responseEnd > 0
                )""",
                timeout=20_000,
            )

            def wait_for_viewer() -> None:
                page.wait_for_function(
                    """() => {
                        const viewer = document.querySelector('.asset-detail-viewer');
                        return viewer?.querySelector('[data-detail-media-canvas-viewport]')
                            && viewer.querySelector('[data-detail-media-canvas-help]');
                    }""",
                    timeout=20_000,
                )

            def close_viewer() -> None:
                close_button = page.locator(".asset-detail-viewer [data-detail-viewer-close]")
                if close_button.count():
                    close_button.click()
                    page.wait_for_function(
                        """() => {
                            const viewer = document.querySelector('.asset-detail-viewer');
                            return !viewer || viewer.hidden || getComputedStyle(viewer).display === 'none';
                        }""",
                        timeout=20_000,
                    )

            def open_detail(asset_id: str) -> None:
                close_viewer()
                registry_tab = page.locator('[data-tab="registry"]')
                if registry_tab.count() and registry_tab.is_visible():
                    registry_tab.click()
                page.locator(f'[data-registry-card="{asset_id}"]').dblclick(timeout=20_000)
                enter_canvas = page.locator('.asset-detail-viewer [data-detail-enter-reference-canvas]')
                enter_canvas.wait_for(state="visible", timeout=20_000)
                enter_canvas.click(timeout=20_000)
                wait_for_viewer()

            def open_reference(media: str) -> None:
                close_viewer()
                # 产品入口：系统资源树展开「画布资产」，再点「参考画布」分类。
                # 默认分类是智能画布；首屏索引可能被后续刷新丢掉，进入后再点「刷新资源」。
                page.locator('[data-asset-tree-tab="system"]').click()
                toggle = page.locator('[data-asset-tree-toggle="system:canvas-assets"]')
                toggle.wait_for(state="visible", timeout=20_000)
                if toggle.get_attribute("aria-expanded") != "true":
                    toggle.click()
                reference_branch = page.locator(
                    '[data-asset-tree-node="system:canvas-assets:cat:reference"]'
                )
                reference_branch.wait_for(state="visible", timeout=20_000)
                reference_branch.click()
                refresh = page.locator('[data-canvas-asset-refresh]')
                if refresh.count():
                    refresh.click()
                image_reference = f"{canvas_id}::ref::{IMAGE_REF_ID}"
                video_reference = f"{canvas_id}::ref::{VIDEO_REF_ID}"
                page.locator(f'[data-canvas-asset-card="{image_reference}"]').wait_for(
                    state="visible", timeout=20_000
                )
                page.locator(f'[data-canvas-asset-card="{image_reference}"]').dblclick(
                    timeout=20_000
                )
                wait_for_viewer()
                page.wait_for_function(
                    """() => document.querySelectorAll(
                        '.asset-detail-viewer [data-detail-media-canvas-viewport] [data-detail-media-canvas-node]'
                    ).length >= 2""",
                    timeout=20_000,
                )
                if media == "video":
                    # 画布节点与小地图按钮共用 data 属性；点小地图切换当前对象，避免误触拖拽。
                    minimap_toggle = page.locator(
                        '.asset-detail-viewer [data-detail-media-minimap-toggle]'
                    )
                    minimap = page.locator(
                        f'.asset-detail-viewer .asset-detail-media-minimap '
                        f'button[data-detail-media-canvas-node="{video_reference}"]'
                    )
                    if minimap_toggle.count() and not minimap.count():
                        minimap_toggle.click()
                    if minimap.count():
                        minimap.click(timeout=20_000)
                    else:
                        page.locator(
                            f'.asset-detail-viewer [data-detail-media-canvas-viewport] '
                            f'article[data-detail-media-canvas-node="{video_reference}"]'
                        ).click(timeout=20_000)
                page.wait_for_function(
                    """expected => {
                        const viewport = document.querySelector('.asset-detail-viewer [data-detail-media-canvas-viewport]');
                        return viewport && viewport.classList.contains('has-video-dock') === expected;
                    }""",
                    arg=media == "video",
                    timeout=20_000,
                )

            # 行为证据从真实 registry 卡片双击打开的详情媒体画布取得。
            open_detail(IMAGE_ASSET_ID)
            page.wait_for_function(
                """() => {
                    const viewport = document.querySelector('.asset-detail-viewer [data-detail-media-canvas-viewport]');
                    return viewport && !viewport.classList.contains('has-video-dock');
                }""",
                timeout=20_000,
            )
            help_bar = page.locator('.asset-detail-viewer [data-detail-media-canvas-help]')
            toggle = help_bar.locator('[data-detail-media-canvas-help-toggle]')
            hints = help_bar.locator('[data-detail-media-canvas-help-hints]')
            scale = help_bar.locator('[data-detail-media-canvas-scale]')
            assert help_bar.count() == 1, "真实详情画布必须渲染共用帮助栏"
            assert "is-expanded" not in (help_bar.get_attribute("class") or "")
            assert toggle.get_attribute("aria-expanded") == "false"
            assert toggle.get_attribute("aria-label") == "快捷键提示", "折叠图标必须有稳定无障碍名称"
            assert toggle.inner_text().strip() == "", "折叠图标不得有可见文字"
            assert not hints.is_visible(), "折叠时帮助提示包装必须不可见"
            assert scale.is_visible() and scale.inner_text().strip().endswith("%"), "折叠时缩放百分比仍可见"

            toggle.hover()
            assert "is-expanded" not in (help_bar.get_attribute("class") or ""), "单纯悬停不能展开帮助栏"
            assert toggle.get_attribute("aria-expanded") == "false"

            toggle_box = toggle.bounding_box()
            assert toggle_box is not None and toggle_box["width"] > 0 and toggle_box["height"] > 0
            collapsed_scale_box = scale.bounding_box()
            assert collapsed_scale_box is not None, "折叠时百分比必须有真实几何"
            assert collapsed_scale_box["x"] >= toggle_box["x"] + toggle_box["width"] - 0.5, (
                f"折叠时百分比应位于图标右侧：icon={toggle_box!r}, scale={collapsed_scale_box!r}"
            )
            page.mouse.move(
                toggle_box["x"] + toggle_box["width"] / 2,
                toggle_box["y"] + toggle_box["height"] / 2,
            )
            page.mouse.down()
            gesture_state = page.evaluate(
                """() => ({
                    marquee: Boolean(document.querySelector('.asset-detail-media-marquee')),
                    viewportClasses: document.querySelector('[data-detail-media-canvas-viewport]')?.className || '',
                })"""
            )
            assert not gesture_state["marquee"], f"点击帮助栏图标不应进入框选手势：{gesture_state!r}"
            page.mouse.up()
            page.wait_for_function(
                """() => {
                    const help = document.querySelector('.asset-detail-viewer [data-detail-media-canvas-help]');
                    const button = help?.querySelector('[data-detail-media-canvas-help-toggle]');
                    return help?.classList.contains('is-expanded') && button?.getAttribute('aria-expanded') === 'true';
                }""",
                timeout=10_000,
            )
            assert hints.is_visible(), "展开后帮助提示包装可见"
            expanded_scale_box = scale.bounding_box()
            hints_box = hints.bounding_box()
            assert expanded_scale_box is not None and hints_box is not None
            assert expanded_scale_box["x"] >= hints_box["x"] + hints_box["width"] - 1, (
                f"展开后百分比应回到栏尾：hints={hints_box!r}, scale={expanded_scale_box!r}"
            )
            assert page.evaluate(
                """() => document.activeElement === document.querySelector(
                    '.asset-detail-viewer [data-detail-media-canvas-viewport]'
                )"""
            ), "切换帮助栏后焦点应回到媒体画布视口，便于 Space 抓手"

            # 工具栏「自适应」在默认已适配时不会改百分比；滚轮才是产品缩放入口。
            # 帮助栏是视口子节点，指针留在已展开的图标上滚轮即可缩放，
            # 避免移出根热区被产品 mouseleave 收起，误判为缩放重置了状态。
            scale_before_zoom = scale.inner_text().strip()
            page.mouse.wheel(0, -120)
            page.wait_for_function(
                """before => {
                    const label = document.querySelector('.asset-detail-viewer [data-detail-media-canvas-scale]');
                    return label && label.textContent.trim() !== before;
                }""",
                arg=scale_before_zoom,
                timeout=10_000,
            )
            assert "is-expanded" in (help_bar.get_attribute("class") or ""), "缩放重绘不能重置帮助栏展开态"
            assert toggle.get_attribute("aria-expanded") == "true"

            toggle.click()
            page.wait_for_function(
                """() => {
                    const help = document.querySelector('.asset-detail-viewer [data-detail-media-canvas-help]');
                    const button = help?.querySelector('[data-detail-media-canvas-help-toggle]');
                    return help && !help.classList.contains('is-expanded')
                        && button?.getAttribute('aria-expanded') === 'false';
                }""",
                timeout=10_000,
            )
            toggle.click()
            page.wait_for_function(
                """() => document.querySelector('.asset-detail-media-canvas-help')?.classList.contains('is-expanded')""",
                timeout=10_000,
            )
            root_box = help_bar.bounding_box()
            assert root_box is not None
            page.mouse.move(root_box["x"] + 10, root_box["y"] + 10)
            page.mouse.move(root_box["x"] + root_box["width"] + 40, root_box["y"] + root_box["height"] + 40)
            page.wait_for_function(
                """() => {
                    const help = document.querySelector('.asset-detail-media-canvas-help');
                    const button = help?.querySelector('[data-detail-media-canvas-help-toggle]');
                    return help && !help.classList.contains('is-expanded')
                        && button?.getAttribute('aria-expanded') === 'false';
                }""",
                timeout=10_000,
            )

            # 620px 旧规则曾在窄宽度只留百分比、藏掉提示；724 展开后必须仍是完整 6 段提示。
            page.set_viewport_size({"width": 724, "height": 900})
            toggle.click()
            page.wait_for_function(
                """() => document.querySelector('.asset-detail-media-canvas-help')?.classList.contains('is-expanded')""",
                timeout=10_000,
            )
            narrow = page.evaluate(
                """() => {
                    const viewport = document.querySelector('.asset-detail-viewer [data-detail-media-canvas-viewport]');
                    const help = viewport.querySelector('[data-detail-media-canvas-help]');
                    const hints = help.querySelector('[data-detail-media-canvas-help-hints]');
                    const spans = [...hints.querySelectorAll('span')];
                    const helpRect = help.getBoundingClientRect();
                    const viewportRect = viewport.getBoundingClientRect();
                    return {
                        hintsWidth: hints.getBoundingClientRect().width,
                        visibleSpans: spans.filter(span => {
                            const rect = span.getBoundingClientRect();
                            return rect.width > 0 && rect.height > 0
                                && getComputedStyle(span).display !== 'none';
                        }).length,
                        helpLeft: helpRect.left,
                        helpRight: helpRect.right,
                        viewportLeft: viewportRect.left,
                        viewportRight: viewportRect.right,
                    };
                }"""
            )
            assert narrow["visibleSpans"] == 6 and narrow["hintsWidth"] > 0, (
                f"724 宽展开后必须仍显示全部 6 段提示，不得沿用旧藏 span 规则：{narrow!r}"
            )
            assert abs(narrow["helpLeft"] - (narrow["viewportLeft"] + 14)) <= 1, narrow
            assert narrow["helpRight"] <= narrow["viewportRight"] + 1, f"帮助栏不得溢出视口：{narrow!r}"
            toggle.click()
            page.wait_for_function(
                """() => !document.querySelector('.asset-detail-media-canvas-help')?.classList.contains('is-expanded')""",
                timeout=10_000,
            )
            page.set_viewport_size({"width": 1440, "height": 900})

            # 真正产品 UI 入口：画布资产卡双击打开由 /api/canvas-assets 接线的参考画布；
            # registry 卡双击打开单素材详情画布。每种来源都测图片、视频及四宽×双主题。
            for mode in ("reference", "detail"):
                for media in ("image", "video"):
                    if mode == "reference":
                        open_reference(media)
                    else:
                        open_detail(IMAGE_ASSET_ID if media == "image" else VIDEO_ASSET_ID)
                        page.wait_for_function(
                            """expected => {
                                const viewport = document.querySelector('.asset-detail-viewer [data-detail-media-canvas-viewport]');
                                return viewport && viewport.classList.contains('has-video-dock') === expected;
                            }""",
                            arg=media == "video",
                            timeout=20_000,
                        )
                    for theme in ("dark", "light"):
                        for width in (724, 900, 1440, 1920):
                            _assert_geometry(
                                page,
                                mode=mode,
                                media=media,
                                width=width,
                                theme=theme,
                            )
                    close_viewer()

            # 关闭后重新进入必须回到折叠：不记忆、不持久化展开态。
            open_detail(IMAGE_ASSET_ID)
            reopened_help = page.locator('.asset-detail-viewer [data-detail-media-canvas-help]')
            assert "is-expanded" not in (reopened_help.get_attribute("class") or ""), (
                "重新进入画布必须回到折叠"
            )
            assert (
                reopened_help.locator('[data-detail-media-canvas-help-toggle]').get_attribute(
                    "aria-expanded"
                )
                == "false"
            )
        finally:
            browser.close()
