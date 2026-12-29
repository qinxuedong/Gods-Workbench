"""QIN-692 DoD 4.2：六条官方用例以真实 Chrome 产品页行为作证。

这些测试取代此前 qin-692 frontend mjs 中的 functionSource 沙盒与源码正则。
FastAPI TestClient 提供真实产品 API，真实 Chrome 打开 assets.html 外壳及其
asset-manager iframe，由产品模块渲染素材树、分组、LUT 页面、页脚和滚动控件。
"""

from __future__ import annotations

import base64
import json
import math
import os
from contextlib import contextmanager
from pathlib import Path
from typing import Any, Callable
from urllib.parse import urlsplit

import pytest
from fastapi.testclient import TestClient
from playwright_support import browser_channel_available, launch_chromium, open_playwright

from gw.api.app import create_app
from gw.asset_registry import index_jobs, repository as asset_repo
from gw.core import storage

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
COLLAPSE_KEY = "asset_registry_group_collapse_v1"
VIEW_SETTINGS_KEY = "asset_registry_view_settings_v2"
CUSTOM_GROUPS_KEY = "asset_registry_custom_groups_v1"
SEED_KEY = "qin692_browser_test_seeded_v1"
TINY_PNG = base64.b64decode(
    "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII="
)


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


def _runtime(tmp_path: Path, monkeypatch: Any, *, source_a_count: int = 1) -> dict[str, Any]:
    data = tmp_path / "data"
    root_a = tmp_path / "allowed" / "source-a"
    root_b = tmp_path / "allowed" / "source-b"
    (root_a / "shots" / "day-1").mkdir(parents=True)
    root_b.mkdir(parents=True)
    data.mkdir()
    monkeypatch.setenv("GW_RUNTIME_MODE", "test")
    monkeypatch.setenv("GW_AUTH_MODE", "local")
    monkeypatch.setenv("GW_DATA_DIR", str(data))
    monkeypatch.setenv("GW_LOCAL_AUTH_DB", str(tmp_path / "auth" / "auth.sqlite3"))
    monkeypatch.setenv("GW_VIDEO_DATA_DIR", str(tmp_path / "video"))
    monkeypatch.setenv("GW_ALLOWED_ROOTS", os.pathsep.join((str(root_a), str(root_b))))
    monkeypatch.setenv("GW_DISABLE_AGENT_INTEGRATION", "1")
    monkeypatch.setenv("GW_TEST_ALLOW_CSP_UNSAFE_EVAL", "1")

    storage._ALLOWED_ROOTS_STATE_CACHE = None
    storage._ALLOWED_ROOTS_STATE_PATH_CACHE = None
    index_jobs.invalidate_root_facets_cache()
    assets: list[dict[str, Any]] = []
    for index in range(max(1, source_a_count)):
        name = "a.png" if index == 0 else f"a-{index:03d}.png"
        path = root_a / "shots" / "day-1" / name
        path.write_bytes(TINY_PNG)
        assets.append(_asset_record(path, "source-a"))
    root_b_path = root_b / "b.png"
    root_b_path.write_bytes(TINY_PNG)
    assets.append(_asset_record(root_b_path, "source-b"))

    raw = asset_repo._blank()
    raw["assets"] = {asset["id"]: asset for asset in assets}
    storage.save(asset_repo.NS_REGISTRY, raw)
    asset_repo._REGISTRY_SNAPSHOT_CACHE = None
    asset_repo._SNAPSHOT_PATHS_CACHE = None
    return {
        "data": data,
        "root_a": root_a,
        "root_b": root_b,
        "assets": assets,
        "source_a_id": assets[0]["storage_root_id"],
        "source_b_id": assets[-1]["storage_root_id"],
        "asset_ids": [asset["id"] for asset in assets],
    }


def _asset_record(path: Path, source_label: str) -> dict[str, Any]:
    root_id, canonical = storage.location_identity(path)
    info = path.stat()
    # 固定 ID 让同一浏览器会话可检查分组、卡片节点和持久化偏好。
    asset_id = "qin692_asset_a" if source_label == "source-a" and path.name == "a.png" else (
        "qin692_asset_b" if source_label == "source-b" else f"qin692_{path.stem}"
    )
    return {
        "id": asset_id,
        "asset_id": asset_id,
        "name": path.name,
        "kind": "image",
        "display_path": str(path),
        "root_id": root_id,
        "storage_root_id": root_id,
        "canonical_relpath": canonical,
        "relative_path": canonical,
        "size_bytes": int(info.st_size),
        "scan_version": {
            "size_bytes": int(info.st_size),
            "mtime_ns": int(info.st_mtime_ns),
            "ino": int(getattr(info, "st_ino", 0) or 0),
            "dev": int(getattr(info, "st_dev", 0) or 0),
        },
        "version": 1,
        "created_at": "2026-11-29T00:00:00Z",
        "updated_at": "2026-11-30T01:02:03.456Z",
        "hidden": False,
        "archived": False,
        "is_remote": False,
        "metadata": {},
        "tags": [],
        "relations": [],
    }


def _residual_organize_board(runtime: dict[str, Any]) -> dict[str, Any]:
    """仅供真实渲染器打开的残留整理看板，不写入看板导航账本。"""
    return {
        "id": "library_qin692_residual",
        "name": "QIN-692 残留整理看板",
        "icon": "images",
        "category": "image",
        "preset": "image",
        "kinds": ["image"],
        "extensions": ["png"],
        "sources": [
            {
                "id": runtime["source_a_id"],
                "name": "source-a",
                "path": str(runtime["root_a"]),
                "hidden": False,
            },
            {
                "id": runtime["source_b_id"],
                "name": "source-b",
                "path": str(runtime["root_b"]),
                "hidden": False,
            },
        ],
        "automaticHidden": False,
        "excludedSourceIds": [],
        "system": False,
    }


def _initialization_script(
    *,
    group_mode: str = "source",
    layout: str = "grid",
    collapse_value: str | None = None,
    custom_groups: dict[str, Any] | None = None,
    throw_get: bool = False,
    fail_first_collapse_write: bool = False,
) -> str:
    settings = {
        "cardSize": 176,
        "aspect": "original",
        "simple": True,
        "layout": layout,
        "groupMode": group_mode,
    }
    settings_json = json.dumps(settings, ensure_ascii=False)
    collapse_json = json.dumps(collapse_value, ensure_ascii=False)
    groups_json = json.dumps(custom_groups or {"registry": []}, ensure_ascii=False)
    return f"""
(() => {{
  const seedKey = {json.dumps(SEED_KEY)};
  const collapseKey = {json.dumps(COLLAPSE_KEY)};
  const nativeGet = Storage.prototype.getItem;
  const nativeSet = Storage.prototype.setItem;
  if (nativeGet.call(localStorage, seedKey) !== '1') {{
    nativeSet.call(localStorage, {json.dumps(VIEW_SETTINGS_KEY)}, {json.dumps(settings_json)});
    const collapseValue = {collapse_json};
    if (collapseValue !== null) nativeSet.call(localStorage, collapseKey, collapseValue);
    nativeSet.call(localStorage, {json.dumps(CUSTOM_GROUPS_KEY)}, {json.dumps(groups_json)});
    nativeSet.call(localStorage, seedKey, '1');
  }}
  if ({str(throw_get).lower()}) {{
    Storage.prototype.getItem = function(key) {{
      if (key === collapseKey) throw new DOMException('storage unavailable', 'SecurityError');
      return nativeGet.call(this, key);
    }};
  }}
  if ({str(fail_first_collapse_write).lower()}) {{
    window.__qin692FailCollapseWrite = true;
    Storage.prototype.setItem = function(key, value) {{
      if (key === collapseKey && window.__qin692FailCollapseWrite) {{
        window.__qin692FailCollapseWrite = false;
        throw new DOMException('quota exceeded', 'QuotaExceededError');
      }}
      return nativeSet.call(this, key, value);
    }};
  }}
}})();
"""


def _serve_testclient(
    client: TestClient,
    route: Any,
    *,
    asset_response_transform: Callable[[dict[str, Any]], dict[str, Any]] | None = None,
) -> None:
    request = route.request
    parsed = urlsplit(request.url)
    if parsed.hostname != "testserver":
        route.abort()
        return
    request_path = parsed.path + ("?" + parsed.query if parsed.query else "")
    headers = {**request.all_headers(), **AUTH}
    response = client.request(
        request.method,
        request_path,
        headers=headers,
        content=request.post_data,
    )
    body = response.content
    if asset_response_transform and parsed.path == "/api/asset-registry/assets" and response.status_code == 200:
        payload = response.json()
        body = json.dumps(
            asset_response_transform(payload), ensure_ascii=False, separators=(",", ":")
        ).encode("utf-8")
    response_headers = {"content-type": response.headers.get("content-type", "text/plain")}
    for name in ("cache-control", "etag", "vary", "location", "content-security-policy"):
        value = response.headers.get(name)
        if value:
            response_headers[name] = value
    route.fulfill(status=response.status_code, body=body, headers=response_headers)


@contextmanager
def _real_product_page(
    client: TestClient,
    browser: Any,
    *,
    viewport: tuple[int, int] = (1440, 900),
    init_script: str,
    asset_response_transform: Callable[[dict[str, Any]], dict[str, Any]] | None = None,
    expected_asset_ids: list[str] | None = None,
):
    context = browser.new_context(viewport={"width": viewport[0], "height": viewport[1]})
    context.add_init_script(init_script)
    page = context.new_page()
    page.route(
        "**/*",
        lambda route: _serve_testclient(
            client, route, asset_response_transform=asset_response_transform
        ),
    )
    try:
        page.goto(PAGE_URL, wait_until="domcontentloaded", timeout=120000)
        page.locator("#assetSidebarOverview").click()
        page.wait_for_function(
            "() => { const frame = document.querySelector('#assetVaultFrame');"
            " return !!frame?.contentDocument?.getElementById('assetManagerRoot'); }",
            timeout=60000,
        )
        frame = next(
            item for item in page.frames if urlsplit(item.url).path.endswith("/asset-manager.html")
        )
        frame.wait_for_function(
            "() => !!document.getElementById('assetManagerRoot')",
            timeout=30000,
        )
        if expected_asset_ids:
            frame.wait_for_function(
                "ids => ids.every(id => document.querySelector(`[data-registry-card=\"${CSS.escape(id)}\"]`))",
                arg=expected_asset_ids,
                timeout=60000,
            )
        yield page, frame
    finally:
        context.close()


def _group_state(frame: Any, mode: str, group_id: str) -> dict[str, Any]:
    return frame.evaluate(
        """({mode, id}) => {
          const button = [...document.querySelectorAll('[data-registry-group-toggle]')]
            .find(node => node.dataset.registryGroupMode === mode && node.dataset.registryGroupId === id);
          if (!button) return null;
          const section = button.closest('section');
          const content = [...(section?.children || [])].find(node =>
            node.classList.contains('registry-grid') || node.classList.contains('registry-list'));
          const title = section?.querySelector('.registry-group-title strong');
          const guide = section && getComputedStyle(section, '::before');
          const rect = section?.getBoundingClientRect();
          const icon = button.querySelector('.registry-group-collapse-icon');
          const chevron = icon?.dataset.lucide
            || [...(icon?.classList || [])].find(name => name === 'lucide-chevron-right' || name === 'lucide-chevron-down')?.replace('lucide-', '')
            || '';
          return {
            expanded: button.getAttribute('aria-expanded'),
            icon: chevron,
            iconTag: icon?.tagName.toLowerCase() || '',
            title: title?.textContent.trim() || '',
            titleTooltip: title?.getAttribute('title') || '',
            count: section?.querySelector('.registry-group-title em')?.textContent.trim() || '',
            hidden: Boolean(content?.hidden),
            cardIds: [...(section?.querySelectorAll('[data-registry-card]') || [])].map(node => node.dataset.registryCard),
            sectionVisible: Boolean(rect && rect.width > 0 && rect.height > 0),
            guideVisible: Boolean(guide && guide.display !== 'none' && guide.content !== 'none' && guide.backgroundImage.includes('gradient')),
            guideBackgroundImage: guide?.backgroundImage || '',
          };
        }""",
        {"mode": mode, "id": group_id},
    )


def _switch_group_mode(frame: Any, value: str) -> None:
    frame.locator("#registryGroupMode").click()
    frame.locator(f'[data-registry-select-option="{value}"]').click()
    frame.wait_for_function(
        "value => document.querySelector('#registryGroupMode')?.textContent.trim() === value",
        arg={"source": "素材来源", "folder": "文件夹", "custom": "自定义分组", "none": "不分组"}[value],
        timeout=30000,
    )


def _assert_group(
    state: dict[str, Any] | None,
    *,
    expanded: bool,
    title: str | None = None,
    count: str = "1",
    card_id: str | None = None,
) -> None:
    assert state is not None
    assert state["expanded"] == ("true" if expanded else "false")
    assert state["icon"] == ("chevron-down" if expanded else "chevron-right")
    assert state["iconTag"] == "svg"
    assert state["hidden"] is not expanded
    assert state["sectionVisible"]
    assert state["guideVisible"] is expanded
    if expanded:
        assert "rgba(201, 168, 88, 0.26)" in state["guideBackgroundImage"]
    assert state["count"] == count
    if title is not None:
        assert state["title"] == title
    if card_id is not None:
        assert card_id in state["cardIds"]


def _open_residual_organize_board(frame: Any, board: dict[str, Any]) -> None:
    """在总览收束目录索引后，调用现有 organize 导出打开内存中的残留看板。

    renderCustomAssetLibrary 末尾会补齐目录索引；若 boot 已发起的索引仍在途，
    收尾时 activeTab 仍是 registry，产品会 render() 回总览，冲掉残留页。
    夹具只作为内存对象传入，不写入 asset_board_navigation_v1。
    """
    frame.evaluate(
        """async board => {
          const mod = await import('/static/js/modules/asset-manager.js');
          const deadline = performance.now() + 30000;
          while (!mod.registryRegisteredFoldersLoaded && performance.now() < deadline) {
            await new Promise(resolve => setTimeout(resolve, 50));
          }
          if (!mod.registryRegisteredFoldersLoaded) {
            throw new Error('资产目录索引未在总览收尾');
          }
          const settings = await mod.gwLoad('settings');
          await settings.loadAssetRackRegisteredFolders(true);
          await new Promise(resolve => {
            const root = document.getElementById('assetManagerRoot');
            let timer = 0;
            const done = () => { observer.disconnect(); resolve(); };
            const observer = new MutationObserver(() => {
              window.clearTimeout(timer);
              timer = window.setTimeout(done, 200);
            });
            observer.observe(root, {childList: true, subtree: true});
            timer = window.setTimeout(done, 200);
          });
          await mod.gwCall('organize', 'renderCustomAssetLibrary', board);
        }""",
        board,
    )


def _assert_residual_organize_board_view(
    frame: Any,
    runtime: dict[str, Any],
    *,
    layout: str,
) -> None:
    expected_count = len(runtime["asset_ids"])
    frame.wait_for_function(
        """({layout, expectedCount, sourceA, sourceB}) => {
          const content = document.querySelector(`.registry-content.registry-layout-${layout}`);
          const footer = content?.querySelector('.registry-vault-footer');
          const count = footer?.querySelector('span strong')?.textContent.replace(/[^\\d]/g, '');
          const groups = [...(content?.querySelectorAll('[data-registry-group-toggle]') || [])];
          return footer?.textContent.includes('匹配资产')
            && count === String(expectedCount)
            && groups.length === 2
            && groups.some(button => button.dataset.registryGroupId === sourceA)
            && groups.some(button => button.dataset.registryGroupId === sourceB);
        }""",
        arg={
            "layout": layout,
            "expectedCount": expected_count,
            "sourceA": runtime["source_a_id"],
            "sourceB": runtime["source_b_id"],
        },
        timeout=30000,
    )

    footer_first_span = frame.locator(
        f".registry-content.registry-layout-{layout} .registry-vault-footer span"
    ).first
    assert "匹配资产" in footer_first_span.inner_text()
    assert int(footer_first_span.locator("strong").inner_text().replace(",", "")) == expected_count

    content_class = "registry-grid" if layout == "grid" else "registry-list"
    for group_id, title, asset_id, expanded in (
        (runtime["source_a_id"], "source-a", "qin692_asset_a", False),
        (runtime["source_b_id"], "source-b", "qin692_asset_b", True),
    ):
        _assert_group(
            _group_state(frame, "source", group_id),
            expanded=expanded,
            title=title,
            card_id=asset_id,
        )
        group_content = frame.evaluate(
            """({groupId, contentClass}) => {
              const button = [...document.querySelectorAll('[data-registry-group-toggle]')]
                .find(node => node.dataset.registryGroupId === groupId);
              const section = button?.closest('section');
              const content = [...(section?.children || [])]
                .find(node => node.classList.contains(contentClass));
              return {
                hidden: Boolean(content?.hidden),
                cardCount: content?.querySelectorAll('[data-registry-card]').length || 0,
                cardIds: [...(content?.querySelectorAll('[data-registry-card]') || [])]
                  .map(node => node.dataset.registryCard),
              };
            }""",
            {"groupId": group_id, "contentClass": content_class},
        )
        assert group_content["hidden"] is (not expanded)
        assert group_content["cardCount"] == 1
        assert asset_id in group_content["cardIds"]


def test_qin692_ac1_ac3_real_page_group_ids_titles_and_mode_isolation(
    tmp_path: Path, monkeypatch: Any, chrome_browser: Any
) -> None:
    runtime = _runtime(tmp_path, monkeypatch)
    groups = {"registry": [{"id": "custom-a", "name": "我的组", "assetIds": ["qin692_asset_a"]}]}
    init = _initialization_script(
        group_mode="source",
        collapse_value=json.dumps({"source": [], "folder": [], "custom": ["custom-a"]}),
        custom_groups=groups,
    )
    with TestClient(create_app()) as client:
        with _real_product_page(
            client,
            chrome_browser,
            init_script=init,
            expected_asset_ids=runtime["asset_ids"],
        ) as (page, frame):
            frame.wait_for_function(
                "() => document.querySelectorAll('[data-registry-group-toggle][data-registry-group-mode=source]').length === 2",
                timeout=30000,
            )
            source_a = frame.locator(
                f'[data-registry-group-toggle][data-registry-group-mode="source"][data-registry-group-id="{runtime["source_a_id"]}"]'
            )
            source_b = frame.locator(
                f'[data-registry-group-toggle][data-registry-group-mode="source"][data-registry-group-id="{runtime["source_b_id"]}"]'
            )
            assert source_a.count() == source_b.count() == 1
            _assert_group(
                _group_state(frame, "source", runtime["source_a_id"]),
                expanded=True,
                title="source-a",
                card_id="qin692_asset_a",
            )
            _assert_group(
                _group_state(frame, "source", runtime["source_b_id"]),
                expanded=True,
                title="source-b",
                card_id="qin692_asset_b",
            )
            source_a.click()
            frame.wait_for_function(
                "id => [...document.querySelectorAll('[data-registry-group-toggle]')]"
                ".some(button => button.dataset.registryGroupId === id && button.getAttribute('aria-expanded') === 'false')",
                arg=runtime["source_a_id"],
                timeout=10000,
            )
            _assert_group(
                _group_state(frame, "source", runtime["source_a_id"]),
                expanded=False,
                title="source-a",
                card_id="qin692_asset_a",
            )
            _assert_group(
                _group_state(frame, "source", runtime["source_b_id"]),
                expanded=True,
                title="source-b",
                card_id="qin692_asset_b",
            )
            collapse_state = json.loads(frame.evaluate(f"() => localStorage.getItem('{COLLAPSE_KEY}')"))
            assert collapse_state["source"] == [runtime["source_a_id"]]

            _switch_group_mode(frame, "folder")
            frame.wait_for_function(
                "() => [...document.querySelectorAll('[data-registry-group-toggle]')]"
                ".some(button => button.dataset.registryGroupId === 'shots/day-1')",
                timeout=30000,
            )
            folder_state = _group_state(frame, "folder", "shots/day-1")
            _assert_group(folder_state, expanded=True, title="day-1")
            assert folder_state["titleTooltip"] == "shots/day-1"
            _assert_group(_group_state(frame, "folder", "根目录"), expanded=True, title="根目录")
            frame.locator(
                '[data-registry-group-toggle][data-registry-group-mode="folder"][data-registry-group-id="shots/day-1"]'
            ).click()
            frame.wait_for_function(
                "() => [...document.querySelectorAll('[data-registry-group-toggle]')]"
                ".some(button => button.dataset.registryGroupId === 'shots/day-1' && button.getAttribute('aria-expanded') === 'false')",
                timeout=10000,
            )

            _switch_group_mode(frame, "source")
            frame.wait_for_function(
                "id => [...document.querySelectorAll('[data-registry-group-toggle]')]"
                ".some(button => button.dataset.registryGroupId === id && button.getAttribute('aria-expanded') === 'false')",
                arg=runtime["source_a_id"],
                timeout=30000,
            )
            _assert_group(
                _group_state(frame, "source", runtime["source_a_id"]),
                expanded=False,
                title="source-a",
                card_id="qin692_asset_a",
            )

            _switch_group_mode(frame, "custom")
            frame.wait_for_function(
                "() => [...document.querySelectorAll('[data-registry-group-toggle]')]"
                ".some(button => button.dataset.registryGroupId === 'custom-a')",
                timeout=30000,
            )
            _assert_group(_group_state(frame, "custom", "custom-a"), expanded=False, title="我的组")
            _assert_group(_group_state(frame, "custom", "ungrouped"), expanded=True, title="未分组", count="1")

            _switch_group_mode(frame, "none")
            assert frame.locator("[data-registry-group-toggle]").count() == 0
            assert frame.locator(".registry-grid-group-header").count() == 0
            assert frame.locator(".registry-asset-group.grouped").count() == 0

            view_settings = json.loads(frame.evaluate(f"() => localStorage.getItem('{VIEW_SETTINGS_KEY}')"))
            assert view_settings["cardSize"] == 176
            assert view_settings["aspect"] == "original"
            assert view_settings["simple"] is True
            assert view_settings["layout"] == "grid"
            assert view_settings["groupMode"] == "none"
            assert "source" not in view_settings
            assert "folder" not in view_settings


def test_qin692_ac2_real_page_grid_list_collapse_and_lut_has_no_toggle(
    tmp_path: Path, monkeypatch: Any, chrome_browser: Any
) -> None:
    runtime = _runtime(tmp_path, monkeypatch)
    init = _initialization_script(
        group_mode="source",
        collapse_value=json.dumps({"source": [runtime["source_a_id"]], "folder": [], "custom": []}),
    )
    with TestClient(create_app()) as client:
        with _real_product_page(
            client,
            chrome_browser,
            init_script=init,
            expected_asset_ids=runtime["asset_ids"],
        ) as (page, frame):
            frame.wait_for_function(
                "() => document.querySelector('.registry-grid-band [data-registry-group-toggle][aria-expanded=\"false\"]')",
                timeout=30000,
            )
            grid_state = _group_state(frame, "source", runtime["source_a_id"])
            _assert_group(grid_state, expanded=False, title="source-a", card_id="qin692_asset_a")
            grid_content = frame.evaluate(
                "id => { const button = [...document.querySelectorAll('[data-registry-group-toggle]')].find(node => node.dataset.registryGroupId === id);"
                " const section = button.closest('section'); const content = [...section.children].find(node => node.classList.contains('registry-grid'));"
                " return {hidden: content.hidden, cardCount: content.querySelectorAll('[data-registry-card]').length}; }",
                runtime["source_a_id"],
            )
            assert grid_content == {"hidden": True, "cardCount": 1}

            frame.locator('[data-registry-layout="list"]').click()
            frame.wait_for_function(
                "() => document.querySelector('.registry-content.registry-layout-list')",
                timeout=30000,
            )
            list_state = _group_state(frame, "source", runtime["source_a_id"])
            _assert_group(list_state, expanded=False, title="source-a", card_id="qin692_asset_a")
            list_content = frame.evaluate(
                "id => { const button = [...document.querySelectorAll('[data-registry-group-toggle]')].find(node => node.dataset.registryGroupId === id);"
                " const section = button.closest('section'); const content = [...section.children].find(node => node.classList.contains('registry-list'));"
                " return {hidden: content.hidden, cardCount: content.querySelectorAll('[data-registry-card]').length}; }",
                runtime["source_a_id"],
            )
            assert list_content == {"hidden": True, "cardCount": 1}

            # 嵌入金库时左栏树在外壳且不重复渲染；LUT 库入口是产品模块顶栏导航卡。
            # 切到列表后统计区可能重绘，用当前 DOM 直接点击，避免 Playwright 句柄过期。
            frame.wait_for_function(
                """() => Boolean(document.querySelector('[data-registry-nav="lut"]'))""",
                timeout=30000,
            )
            frame.evaluate("""() => document.querySelector('[data-registry-nav="lut"]').click()""")
            frame.wait_for_function("() => document.querySelector('[data-lut-dropzone]')", timeout=60000)
            assert frame.locator("[data-registry-group-toggle]").count() == 0


def test_qin692_ac2_real_page_residual_organize_board_grid_list_collapse(
    tmp_path: Path, monkeypatch: Any, chrome_browser: Any
) -> None:
    runtime = _runtime(tmp_path, monkeypatch)
    board = _residual_organize_board(runtime)
    init = _initialization_script(
        group_mode="source",
        layout="grid",
        collapse_value=json.dumps({"source": [runtime["source_a_id"]], "folder": [], "custom": []}),
    )
    with TestClient(create_app()) as client:
        with _real_product_page(
            client,
            chrome_browser,
            init_script=init,
            expected_asset_ids=runtime["asset_ids"],
        ) as (_page, frame):
            frame.wait_for_function(
                "() => document.querySelector('.registry-content.registry-layout-grid')"
                " && document.querySelector('[data-registry-layout=\"list\"]')",
                timeout=30000,
            )
            # 看板只在内存中传给产品 organize 导出，避免 boot 迁移读取或清理夹具。
            _open_residual_organize_board(frame, board)
            _assert_residual_organize_board_view(frame, runtime, layout="grid")

            # 直接 render() 回总览后切列表；残留看板本身不拥有 activeTab。
            frame.evaluate(
                """async () => {
                  const {render} = await import('/static/js/modules/asset-manager.js');
                  render();
                }"""
            )
            frame.wait_for_function(
                "() => document.querySelector('.registry-content.registry-layout-grid')"
                " && document.querySelector('[data-registry-layout=\"list\"]')",
                timeout=30000,
            )
            frame.locator('[data-registry-layout="list"]').click()
            frame.wait_for_function(
                "() => document.querySelector('.registry-content.registry-layout-list')"
                " && document.querySelector('[data-registry-layout=\"list\"]')?.getAttribute('aria-pressed') === 'true'",
                timeout=30000,
            )
            _open_residual_organize_board(frame, board)
            _assert_residual_organize_board_view(frame, runtime, layout="list")


@pytest.mark.parametrize(
    ("case", "stored_value", "throw_get"),
    [
        ("missing key", None, False),
        ("invalid structure", '{"source":["root-a"],"folder":"bad"}', False),
        ("invalid JSON", "{broken", False),
        ("getItem throws", None, True),
    ],
)
def test_qin692_ac3_real_page_invalid_unreadable_preferences_default_expanded(
    tmp_path: Path,
    monkeypatch: Any,
    chrome_browser: Any,
    case: str,
    stored_value: str | None,
    throw_get: bool,
) -> None:
    runtime = _runtime(tmp_path, monkeypatch)
    init = _initialization_script(
        group_mode="source",
        collapse_value=stored_value,
        throw_get=throw_get,
    )
    with TestClient(create_app()) as client:
        with _real_product_page(
            client,
            chrome_browser,
            init_script=init,
            expected_asset_ids=runtime["asset_ids"],
        ) as (_page, frame):
            frame.wait_for_function(
                "() => document.querySelectorAll('[data-registry-group-toggle][data-registry-group-mode=source]').length === 2",
                timeout=30000,
            )
            for group_id in (runtime["source_a_id"], runtime["source_b_id"]):
                state = _group_state(frame, "source", group_id)
                assert state is not None, case
                assert state["expanded"] == "true", case
                assert state["hidden"] is False, case


def test_qin692_ac3_ac4_real_page_collapse_persists_and_failed_write_is_atomic(
    tmp_path: Path, monkeypatch: Any, chrome_browser: Any
) -> None:
    runtime = _runtime(tmp_path, monkeypatch)
    base_collapse = json.dumps({"source": [], "folder": [], "custom": []})
    with TestClient(create_app()) as client:
        with _real_product_page(
            client,
            chrome_browser,
            init_script=_initialization_script(group_mode="source", collapse_value=base_collapse),
            expected_asset_ids=runtime["asset_ids"],
        ) as (page, frame):
            toggle = frame.locator(
                f'[data-registry-group-toggle][data-registry-group-mode="source"][data-registry-group-id="{runtime["source_a_id"]}"]'
            )
            toggle.wait_for(state="visible", timeout=30000)
            click_targets = [
                toggle.locator(".registry-group-collapse-icon"),
                toggle.locator(".registry-group-title strong"),
                toggle.locator(".registry-group-title em"),
            ]
            expected_expanded = True
            for target in click_targets:
                target.click()
                expected_expanded = not expected_expanded
                frame.wait_for_function(
                    "({id, expanded}) => [...document.querySelectorAll('[data-registry-group-toggle]')]"
                    ".some(button => button.dataset.registryGroupId === id && button.getAttribute('aria-expanded') === String(expanded))",
                    arg={"id": runtime["source_a_id"], "expanded": expected_expanded},
                    timeout=10000,
                )
                _assert_group(
                    _group_state(frame, "source", runtime["source_a_id"]),
                    expanded=expected_expanded,
                    title="source-a",
                    card_id="qin692_asset_a",
                )
            box = toggle.bounding_box()
            assert box is not None
            toggle.click(position={"x": box["width"] - 2, "y": box["height"] / 2})
            expected_expanded = not expected_expanded
            frame.wait_for_function(
                "({id, expanded}) => [...document.querySelectorAll('[data-registry-group-toggle]')]"
                ".some(button => button.dataset.registryGroupId === id && button.getAttribute('aria-expanded') === String(expanded))",
                arg={"id": runtime["source_a_id"], "expanded": expected_expanded},
                timeout=10000,
            )
            _assert_group(
                _group_state(frame, "source", runtime["source_a_id"]),
                expanded=expected_expanded,
                title="source-a",
                card_id="qin692_asset_a",
            )
            if expected_expanded:
                toggle.locator(".registry-group-collapse-icon").click()
                expected_expanded = False
            assert expected_expanded is False
            stored = json.loads(frame.evaluate(f"() => localStorage.getItem('{COLLAPSE_KEY}')"))
            assert stored == {"source": [runtime["source_a_id"]], "folder": [], "custom": []}
            _assert_group(
                _group_state(frame, "source", runtime["source_a_id"]),
                expanded=False,
                title="source-a",
                card_id="qin692_asset_a",
            )

            page.reload(wait_until="domcontentloaded", timeout=120000)
            page.locator("#assetSidebarOverview").click()
            page.wait_for_function(
                "() => !!document.querySelector('#assetVaultFrame')?.contentDocument?.getElementById('assetManagerRoot')",
                timeout=60000,
            )
            frame = next(
                item for item in page.frames if urlsplit(item.url).path.endswith("/asset-manager.html")
            )
            frame.wait_for_function(
                "id => { const button = [...document.querySelectorAll('[data-registry-group-toggle]')]"
                ".find(node => node.dataset.registryGroupId === id); return button?.getAttribute('aria-expanded') === 'false'"
                " && button.closest('section').querySelector('[data-registry-card]'); }",
                arg=runtime["source_a_id"],
                timeout=60000,
            )
            _assert_group(
                _group_state(frame, "source", runtime["source_a_id"]),
                expanded=False,
                title="source-a",
                card_id="qin692_asset_a",
            )

        failed_init = _initialization_script(
            group_mode="source",
            collapse_value=base_collapse,
            fail_first_collapse_write=True,
        )
        with _real_product_page(
            client,
            chrome_browser,
            init_script=failed_init,
            expected_asset_ids=runtime["asset_ids"],
        ) as (_failed_page, failed_frame):
            failed_toggle = failed_frame.locator(
                f'[data-registry-group-toggle][data-registry-group-mode="source"][data-registry-group-id="{runtime["source_a_id"]}"]'
            )
            failed_toggle.wait_for(state="visible", timeout=30000)
            failed_toggle.click()
            assert failed_frame.evaluate("() => window.__qin692FailCollapseWrite") is False
            failed_frame.wait_for_function(
                "() => document.querySelector('#registryGroupMode') && document.querySelector('[data-registry-card]')",
                timeout=30000,
            )
            failed_frame.locator('[data-registry-layout="list"]').click()
            failed_frame.wait_for_function(
                "() => document.querySelector('.registry-content.registry-layout-list')",
                timeout=30000,
            )
            _assert_group(
                _group_state(failed_frame, "source", runtime["source_a_id"]),
                expanded=True,
                title="source-a",
                card_id="qin692_asset_a",
            )
            assert failed_frame.evaluate(f"() => localStorage.getItem('{COLLAPSE_KEY}')") == base_collapse


def test_qin692_ac5_ac6_real_page_zoom_hint_and_product_footer_paging_states(
    tmp_path: Path, monkeypatch: Any, chrome_browser: Any
) -> None:
    runtime = _runtime(tmp_path, monkeypatch, source_a_count=18)

    def page_response(payload: dict[str, Any]) -> dict[str, Any]:
        # Keep the product footer's initial has-more state, then return an empty final
        # page on the real product pagination request. The product still renders both states.
        offset = int(payload.get("offset") or 0)
        if offset == 0:
            payload["has_more"] = True
            payload["next_offset"] = len(payload.get("items") or [])
            payload["next_cursor"] = ""
        else:
            payload["has_more"] = False
            payload["next_offset"] = None
            payload["next_cursor"] = ""
        return payload

    init = _initialization_script(group_mode="source")
    with TestClient(create_app()) as client:
        with _real_product_page(
            client,
            chrome_browser,
            init_script=init,
            asset_response_transform=page_response,
            expected_asset_ids=runtime["asset_ids"],
        ) as (_page, frame):
            scroll_area = frame.locator(".registry-assets-scroll[data-registry-zoom-area]")
            scroll_area.wait_for(state="visible", timeout=30000)
            assert scroll_area.get_attribute("title") is None
            assert frame.evaluate(
                "() => [...document.querySelectorAll('.registry-content [title], .registry-content [role=tooltip]')]"
                ".filter(node => node.getClientRects().length > 0)"
                ".every(node => node.getAttribute('title') !== 'Shift+滚轮调整预览大小' && !node.innerText.includes('Shift+滚轮调整预览大小'))"
            )
            footer = frame.locator(".registry-vault-footer")
            third = footer.locator("span").nth(2)
            frame.wait_for_function(
                "() => { const spans = document.querySelector('.registry-vault-footer')?.querySelectorAll('span');"
                " return spans?.length === 3 && spans[2].hidden === true; }",
                timeout=30000,
            )
            assert third.is_hidden()
            assert "下滑" not in footer.inner_text()
            assert "加载更多" not in footer.inner_text()

            frame.evaluate(
                "() => { const area = document.querySelector('.registry-assets-scroll');"
                " if (area.scrollHeight - area.clientHeight > 8) area.scrollTo(0, area.scrollHeight);"
                " else { window.scrollTo(0, document.scrollingElement.scrollHeight); }"
                " window.dispatchEvent(new Event('scroll')); }"
            )
            frame.wait_for_function(
                "() => { const span = document.querySelector('.registry-vault-footer')?.querySelectorAll('span')?.[2];"
                " return !!span && span.hidden === false && /^当前显示 \\d+ 项$/.test(span.textContent.trim()); }",
                timeout=30000,
            )
            assert third.is_visible()
            assert third.inner_text().strip() == f"当前显示 {len(runtime['assets'])} 项"


def _page_scroll_snapshot(target: Any) -> dict[str, Any]:
    return target.evaluate(
        """() => {
          const area = document.querySelector('.registry-assets-scroll');
          const scroller = document.scrollingElement || document.documentElement;
          const button = area?.querySelector('[data-registry-scroll-top]');
          const rect = area?.getBoundingClientRect();
          const pageY = window.scrollY;
          return {
            pageY,
            scrollTop: scroller?.scrollTop ?? null,
            areaScrollTop: area?.scrollTop ?? null,
            maxPageY: scroller ? scroller.scrollHeight - scroller.clientHeight : null,
            mode: area?.dataset.registryPageScrollMode ?? null,
            start: area?.dataset.registryPageScrollStart ?? null,
            buttonHidden: button?.hidden ?? null,
            areaTop: rect ? Math.round(rect.top) : null,
            areaBottom: rect ? Math.round(rect.bottom) : null,
            areaDocTop: rect ? Math.round(pageY + rect.top) : null,
            selfScrollable: area ? (area.scrollHeight - area.clientHeight > 8) : null,
            docScrollable: scroller ? (scroller.scrollHeight - scroller.clientHeight > 8) : null,
            areaHeight: area?.clientHeight ?? null,
            areaScrollHeight: area?.scrollHeight ?? null,
            docHeight: scroller?.scrollHeight ?? null,
            docClientHeight: scroller?.clientHeight ?? null,
            viewportHeight: window.innerHeight,
          };
        }"""
    )


def _wait_boot_deferred_renders_settled(target: Any, timeout_ms: int = 30000, label: str = "首屏延后重绘") -> None:
    """等待首屏启动后的延后重绘链（延后域队列、注册目录/磁盘子目录、存储设置、收集箱、项目计数）全部落地。"""
    try:
        result = target.evaluate(
            """async timeoutMs => {
              const mod = await import('/static/js/modules/asset-manager.js');
              const deadline = performance.now() + timeoutMs;
              const projectCountsDone = () => {
                const list = Array.isArray(mod.projects) ? mod.projects : [];
                const recent = [...list]
                  .sort((a, b) => new Date(b.updated_at || b.created_at || b.start_at || 0).getTime()
                    - new Date(a.updated_at || a.created_at || a.start_at || 0).getTime())
                  .slice(0, 5);
                return recent.every(p => typeof p?.asset_count === 'number' && Number.isFinite(p.asset_count));
              };
              const storageSettingsDone = () => {
                const st = mod.storageSettingsState;
                return Boolean(st) && (
                  (st.revision !== null && Number.isFinite(Number(st.revision)))
                  || Object.keys(st.defaults || {}).length > 0
                );
              };
              const diskFoldersIdle = () => !mod.registryDiskFolderLoading || mod.registryDiskFolderLoading.size === 0;
              while (performance.now() < deadline) {
                const ready = mod.deferredDomainsGateOpen()
                  && !mod.isRegistryBootstrapPending()
                  && Boolean(mod.registryRegisteredFoldersLoaded)
                  && diskFoldersIdle()
                  && storageSettingsDone()
                  && Boolean(mod.inboxLoaded)
                  && projectCountsDone();
                if (ready) break;
                await new Promise(resolve => requestAnimationFrame(resolve));
              }
              if (mod.deferredDomainsGateOpen()) {
                const remain = Math.max(500, deadline - performance.now());
                await Promise.race([
                  mod.gwCall('settings', 'ensureAssetRackDirectoryIndex').catch(() => null),
                  new Promise(resolve => setTimeout(resolve, remain)),
                ]);
                await Promise.race([
                  mod.gwLoad('settings').catch(() => null),
                  new Promise(resolve => setTimeout(resolve, Math.max(500, deadline - performance.now()))),
                ]);
              }
              // 排空已就绪 Promise 的 .then(() => render()) 微任务与两帧布局
              await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
              return {
                gateOpen: Boolean(mod.deferredDomainsGateOpen()),
                bootstrapPending: Boolean(mod.isRegistryBootstrapPending()),
                foldersLoaded: Boolean(mod.registryRegisteredFoldersLoaded),
                diskFoldersIdle: diskFoldersIdle(),
                storageReady: storageSettingsDone(),
                inboxLoaded: Boolean(mod.inboxLoaded),
                projectCountsDone: projectCountsDone(),
              };
            }""",
            timeout_ms,
        )
    except Exception as exc:  # noqa: BLE001 - 失败时附带完整 DOM 快照诊断
        raise AssertionError(
            f"QIN-692 AC7 等待{label}异常："
            + json.dumps(_page_scroll_snapshot(target), ensure_ascii=False, sort_keys=True)
        ) from exc
    if not all(
        (
            result.get("gateOpen"),
            not result.get("bootstrapPending"),
            result.get("foldersLoaded"),
            result.get("diskFoldersIdle"),
            result.get("storageReady"),
            result.get("inboxLoaded"),
            result.get("projectCountsDone"),
        )
    ):
        snap = _page_scroll_snapshot(target)
        snap["bootDeferred"] = result
        raise AssertionError(
            f"QIN-692 AC7 等待{label}收敛超时："
            + json.dumps(snap, ensure_ascii=False, sort_keys=True)
        )


def _wait_page_layout_settled(target: Any, timeout_ms: int = 15000, label: str = "页面布局") -> None:
    """等待字体、卡片图片就绪且容器节点身份与关键几何连续两帧一致，超时附带完整 DOM 快照。"""
    target.evaluate("() => { window.__qin692LayoutSig = ''; window.__qin692LayoutArea = null; }")
    try:
        target.wait_for_function(
            """() => {
              if (document.fonts && document.fonts.status !== 'loaded') return false;
              const area = document.querySelector('.registry-assets-scroll');
              const scroller = document.scrollingElement || document.documentElement;
              if (!area || !scroller) return false;
              const imgs = [...area.querySelectorAll('img')];
              if (imgs.some(img => !img.complete)) return false;
              const rect = area.getBoundingClientRect();
              const sig = [
                scroller.scrollHeight,
                scroller.clientHeight,
                area.scrollHeight,
                area.clientHeight,
                Math.round(rect.top),
              ].join('|');
              const sameArea = window.__qin692LayoutArea === area;
              const prev = window.__qin692LayoutSig;
              window.__qin692LayoutArea = area;
              window.__qin692LayoutSig = sig;
              return sameArea && prev === sig;
            }""",
            timeout=timeout_ms,
        )
    except Exception as exc:  # noqa: BLE001 - 失败时附带完整 DOM 快照诊断
        raise AssertionError(
            f"QIN-692 AC7 等待{label}收敛超时："
            + json.dumps(_page_scroll_snapshot(target), ensure_ascii=False, sort_keys=True)
        ) from exc


def test_qin692_ac7_real_page_scroll_top_resets_container_and_document_scrollers(
    tmp_path: Path, monkeypatch: Any, chrome_browser: Any
) -> None:
    runtime = _runtime(tmp_path / "container", monkeypatch, source_a_count=60)
    init = _initialization_script(group_mode="source")
    with TestClient(create_app()) as client:
        with _real_product_page(
            client,
            chrome_browser,
            viewport=(1920, 1080),
            init_script=init,
            expected_asset_ids=runtime["asset_ids"],
        ) as (_page, frame):
            button = frame.locator(".registry-assets-scroll [data-registry-scroll-top]")
            button.wait_for(state="attached", timeout=30000)
            _wait_boot_deferred_renders_settled(frame, label="容器级首屏延后重绘")
            _wait_page_layout_settled(frame, label="容器级初始布局")
            assert button.is_hidden()
            button_attrs = button.evaluate(
                "node => ({label: node.getAttribute('aria-label'), title: node.getAttribute('title'), text: node.textContent.trim()})"
            )
            assert button_attrs == {"label": "回到顶部", "title": None, "text": ""}
            scroll_state = frame.evaluate(
                "() => { const area = document.querySelector('.registry-assets-scroll');"
                " return {selfScrollable: area.scrollHeight - area.clientHeight > 8,"
                " scrollHeight: area.scrollHeight, clientHeight: area.clientHeight}; }"
            )
            assert scroll_state["selfScrollable"], scroll_state
            frame.locator(".registry-assets-scroll").evaluate("area => area.scrollTo(0, area.scrollHeight)")
            try:
                frame.wait_for_function(
                    "() => { const area = document.querySelector('.registry-assets-scroll');"
                    " const button = area?.querySelector('[data-registry-scroll-top]');"
                    " return area?.dataset.registryPageScrollMode === 'container' && area.scrollTop > 1 && !button?.hidden; }",
                    timeout=30000,
                )
            except Exception as exc:  # noqa: BLE001 - 容器级等待超时同样附带完整 DOM 快照
                raise AssertionError(
                    "QIN-692 AC7 容器滚动后未显示回顶按钮："
                    + json.dumps(_page_scroll_snapshot(frame), ensure_ascii=False, sort_keys=True)
                ) from exc
            button.click()
            try:
                frame.wait_for_function(
                    "() => { const area = document.querySelector('.registry-assets-scroll');"
                    " return area?.scrollTop === 0 && area.querySelector('[data-registry-scroll-top]')?.hidden === true; }",
                    timeout=30000,
                )
            except Exception as exc:  # noqa: BLE001 - 容器级回顶超时同样附带完整 DOM 快照
                raise AssertionError(
                    "QIN-692 AC7 容器级回顶后未复位："
                    + json.dumps(_page_scroll_snapshot(frame), ensure_ascii=False, sort_keys=True)
                ) from exc

    # 页面级滚动：独立打开产品模块页（不加 vault=1），短视口 + 少量卡片让容器不可自滚，
    # 由文档滚动触发回到顶部。外壳 iframe 的页面级滚动由下方专项用例单独覆盖。
    short_runtime = _runtime(tmp_path / "page", monkeypatch, source_a_count=1)
    short_init = _initialization_script(group_mode="source")
    from gw.asset_registry import index_jobs
    if index_jobs._default is not None:
        index_jobs._default.shutdown()
        index_jobs._default = None
    with TestClient(create_app()) as client:
        context = chrome_browser.new_context(viewport={"width": 1100, "height": 400})
        context.add_init_script(short_init)
        page = context.new_page()
        page.route("**/*", lambda route: _serve_testclient(client, route))
        try:
            page.goto("http://testserver/static/asset-manager.html?embedded=1", wait_until="domcontentloaded", timeout=120000)
            page.wait_for_function(
                "ids => document.getElementById('assetManagerRoot') && ids.every(id => "
                "document.querySelector(`[data-registry-card=\"${CSS.escape(id)}\"]`))",
                arg=short_runtime["asset_ids"],
                timeout=60000,
            )
            button = page.locator(".registry-assets-scroll [data-registry-scroll-top]")
            button.wait_for(state="attached", timeout=30000)
            assert button.is_hidden()
            assert page.evaluate("() => document.querySelectorAll('[data-registry-card]').length") == len(short_runtime["asset_ids"])

            def _can_pass_page_start(snap: dict[str, Any]) -> bool:
                max_page_y = snap.get("maxPageY")
                area_doc_top = snap.get("areaDocTop")
                return (
                    snap.get("selfScrollable") is False
                    and snap.get("docScrollable") is True
                    and isinstance(max_page_y, (int, float))
                    and isinstance(area_doc_top, (int, float))
                    and max_page_y > area_doc_top + 20
                )

            # AC1：首屏延后重绘与整窗渲染完成后无须额外滚动/resize，即应同步建立与真实顶边一致的页面级滚动基线。
            _wait_boot_deferred_renders_settled(page, label="独立页首屏延后重绘")
            _wait_page_layout_settled(page, label="独立页初始布局")
            try:
                page.wait_for_function(
                    """() => {
                      const area = document.querySelector('.registry-assets-scroll');
                      const button = area?.querySelector('[data-registry-scroll-top]');
                      const start = Number(area?.dataset.registryPageScrollStart);
                      const areaDocTop = area ? Math.max(0, window.scrollY + area.getBoundingClientRect().top) : NaN;
                      return area?.dataset.registryPageScrollMode === 'page'
                        && Number.isFinite(start)
                        && Math.abs(start - areaDocTop) <= 2
                        && button?.hidden === true;
                    }""",
                    timeout=10000,
                )
            except Exception as exc:  # noqa: BLE001 - 失败时附带完整 DOM 快照诊断
                raise AssertionError(
                    "QIN-692 AC7 初始整窗渲染未建立页面级滚动基线："
                    + json.dumps(_page_scroll_snapshot(page), ensure_ascii=False, sort_keys=True)
                ) from exc

            scroll_state = _page_scroll_snapshot(page)
            for height in (360, 320, 480, 560, 640):
                if _can_pass_page_start(scroll_state):
                    break
                page.set_viewport_size({"width": 1100, "height": height})
                page.evaluate("() => window.dispatchEvent(new Event('resize'))")
                _wait_page_layout_settled(page, label=f"独立页视口{height}布局")
                scroll_state = _page_scroll_snapshot(page)
            assert not scroll_state["selfScrollable"], scroll_state
            assert scroll_state["docScrollable"], scroll_state
            assert _can_pass_page_start(scroll_state), (
                "QIN-692 AC7 文档最大可滚距离未能越过资产区顶边："
                + json.dumps(scroll_state, ensure_ascii=False, sort_keys=True)
            )

            # 滚动前确认顶部基线；产品 scroll 监听挂在 document 捕获阶段，显式同步须派发至 document。
            page.evaluate("() => { window.scrollTo(0, 0); document.dispatchEvent(new Event('scroll')); }")
            try:
                page.wait_for_function(
                    """() => {
                      const area = document.querySelector('.registry-assets-scroll');
                      const button = area?.querySelector('[data-registry-scroll-top]');
                      const start = Number(area?.dataset.registryPageScrollStart);
                      const areaDocTop = area ? Math.max(0, window.scrollY + area.getBoundingClientRect().top) : NaN;
                      return window.scrollY === 0
                        && area?.dataset.registryPageScrollMode === 'page'
                        && Number.isFinite(start)
                        && Math.abs(start - areaDocTop) <= 2
                        && button?.hidden === true;
                    }""",
                    timeout=10000,
                )
            except Exception as exc:  # noqa: BLE001 - 失败时附带完整 DOM 快照诊断
                raise AssertionError(
                    "QIN-692 AC7 滚动前顶部基线校验失败："
                    + json.dumps(_page_scroll_snapshot(page), ensure_ascii=False, sort_keys=True)
                ) from exc

            # 滚到底部并向 document 派发同步事件；原子捕获 start（避免 start===0 被当成 falsy），
            # 仍以「模式切到 page 且按钮可见」为唯一通过条件，不放宽判定。
            page.evaluate(
                "() => { window.scrollTo(0, document.scrollingElement.scrollHeight);"
                " document.dispatchEvent(new Event('scroll')); }"
            )
            try:
                page_start_handle = page.wait_for_function(
                    "() => { const area = document.querySelector('.registry-assets-scroll');"
                    " const button = area?.querySelector('[data-registry-scroll-top]');"
                    " const start = Number(area?.dataset.registryPageScrollStart);"
                    " const areaDocTop = area ? Math.max(0, window.scrollY + area.getBoundingClientRect().top) : NaN;"
                    " if (area?.dataset.registryPageScrollMode === 'page'"
                    " && button && button.hidden === false && Number.isFinite(start)"
                    " && Math.abs(start - areaDocTop) <= 2) {"
                    " window.__qin692PageScrollStart = start; return {start}; }"
                    " return false; }",
                    timeout=15000,
                )
            except Exception as exc:  # noqa: BLE001 - 失败时附带完整 DOM 快照诊断
                raise AssertionError(
                    "QIN-692 AC7 页面滚动后未显示回顶按钮："
                    + json.dumps(_page_scroll_snapshot(page), ensure_ascii=False, sort_keys=True)
                ) from exc
            page_start = float(page_start_handle.json_value()["start"])
            assert math.isfinite(page_start)

            # AC1 滚动中整窗重绘护栏：按钮已可见时通过真实产品控件触发整窗 render() 重建
            # .registry-assets-scroll，不得补发 scroll/resize 事件，新节点须即时保持 page/start/可见。
            page.evaluate(
                "() => { window.__qin698OldArea = document.querySelector('.registry-assets-scroll');"
                " document.querySelector('[data-registry-aspect-toggle]').click(); }"
            )
            try:
                rerender_start_handle = page.wait_for_function(
                    """() => {
                      const area = document.querySelector('.registry-assets-scroll');
                      const button = area?.querySelector('[data-registry-scroll-top]');
                      const start = Number(area?.dataset.registryPageScrollStart);
                      const areaDocTop = area ? Math.max(0, window.scrollY + area.getBoundingClientRect().top) : NaN;
                      if (area && area !== window.__qin698OldArea
                        && window.scrollY > areaDocTop + 1
                        && area.dataset.registryPageScrollMode === 'page'
                        && Number.isFinite(start)
                        && Math.abs(start - areaDocTop) <= 2
                        && button && button.hidden === false) {
                        window.__qin692PageScrollStart = start;
                        return {start};
                      }
                      return false;
                    }""",
                    timeout=10000,
                )
            except Exception as exc:  # noqa: BLE001 - 失败时附带完整 DOM 快照诊断
                snap = _page_scroll_snapshot(page)
                snap["replaced"] = page.evaluate(
                    "() => document.querySelector('.registry-assets-scroll') !== window.__qin698OldArea"
                )
                raise AssertionError(
                    "QIN-692 AC7 页面滚动中整窗重绘后回顶按钮或基线未即时同步："
                    + json.dumps(snap, ensure_ascii=False, sort_keys=True)
                ) from exc
            page_start = float(rerender_start_handle.json_value()["start"])
            assert math.isfinite(page_start)

            page.evaluate("() => document.querySelector('.registry-assets-scroll [data-registry-scroll-top]').click()")
            try:
                page.wait_for_function(
                    "start => { const area = document.querySelector('.registry-assets-scroll');"
                    " const scroller = document.scrollingElement || document.documentElement;"
                    " const expected = Number.isFinite(window.__qin692PageScrollStart)"
                    "  ? window.__qin692PageScrollStart : start;"
                    " return Math.abs(scroller.scrollTop - expected) <= 2"
                    " && area.querySelector('[data-registry-scroll-top]')?.hidden === true; }",
                    arg=page_start,
                    timeout=30000,
                )
            except Exception as exc:  # noqa: BLE001 - 失败时附带完整 DOM 快照诊断
                snap = _page_scroll_snapshot(page)
                snap["expected"] = page_start
                raise AssertionError(
                    "QIN-692 AC7 页面级回顶后未复位："
                    + json.dumps(snap, ensure_ascii=False, sort_keys=True)
                ) from exc

            # QIN-698 QA-B1 瞬时态护栏：页面已滚到底部时，即使 .registry-assets-scroll 处于重建后
            # 尚未展开的瞬时 selfScrollable=true（且 scrollTop === 0）窗口，点击回顶按钮也不得吞掉页面级回顶。
            page.evaluate(
                "() => { window.scrollTo(0, document.scrollingElement.scrollHeight);"
                " document.dispatchEvent(new Event('scroll')); }"
            )
            try:
                page.wait_for_function(
                    "() => { const area = document.querySelector('.registry-assets-scroll');"
                    " const btn = area?.querySelector('[data-registry-scroll-top]');"
                    " return area?.dataset.registryPageScrollMode === 'page' && btn && btn.hidden === false; }",
                    timeout=10000,
                )
            except Exception as exc:  # noqa: BLE001 - 失败附快照
                raise AssertionError(
                    "QIN-698 瞬时态护栏重滚到底后按钮未显示："
                    + json.dumps(_page_scroll_snapshot(page), ensure_ascii=False, sort_keys=True)
                ) from exc
            transient_result = page.evaluate(
                """() => {
                  const area = document.querySelector('.registry-assets-scroll');
                  const btn = area?.querySelector('[data-registry-scroll-top]');
                  const scroller = document.scrollingElement || document.documentElement;
                  const areaDocTop = Math.max(0, window.scrollY + area.getBoundingClientRect().top);
                  // 模拟整窗重建后容器尚未完全展开（scrollHeight - clientHeight > 8）的瞬时态，同时保持页面仍越过起点。
                  const constrainedHeight = Math.max(120, Math.floor(area.scrollHeight - 40));
                  area.style.maxHeight = `${constrainedHeight}px`;
                  const beforeClickY = window.scrollY;
                  const transientSelfScrollable = area.scrollHeight - area.clientHeight > 8;
                  const transientAreaScrollTop = area.scrollTop;
                  btn.click();
                  const afterY = scroller ? scroller.scrollTop : window.scrollY;
                  area.style.maxHeight = '';
                  return {beforeClickY, areaDocTop, constrainedHeight, transientSelfScrollable, transientAreaScrollTop, afterY};
                }"""
            )
            assert transient_result["transientSelfScrollable"] is True, transient_result
            assert transient_result["transientAreaScrollTop"] == 0, transient_result
            assert float(transient_result["beforeClickY"]) > float(transient_result["areaDocTop"]) + 20, transient_result
            assert abs(float(transient_result["afterY"]) - float(transient_result["areaDocTop"])) <= 2, (
                "QIN-698 瞬时 selfScrollable=true 窗口吞掉了页面级回顶点击："
                + json.dumps(transient_result, ensure_ascii=False, sort_keys=True)
            )
            _wait_page_layout_settled(page, label="独立页瞬时态护栏恢复")
        finally:
            context.close()


def test_qin698_real_shell_page_scroll_start_matches_area_top_and_survives_rerender(
    tmp_path: Path, monkeypatch: Any, chrome_browser: Any
) -> None:
    """QIN-698 B1/B2/B3：真实外壳 assets.html（vault-shell-embedded）页面级滚动起点与整窗重绘/切页清理。"""
    runtime = _runtime(tmp_path / "shell-page", monkeypatch, source_a_count=20)
    init = _initialization_script(group_mode="source")
    from gw.asset_registry import index_jobs
    if index_jobs._default is not None:
        index_jobs._default.shutdown()
        index_jobs._default = None

    with TestClient(create_app()) as client:
        for width, height in ((724, 700), (900, 700), (1200, 700), (1440, 900)):
            with _real_product_page(
                client,
                chrome_browser,
                viewport=(width, height),
                init_script=init,
                expected_asset_ids=runtime["asset_ids"],
            ) as (page, frame):
                page_errors: list[str] = []
                page.on("pageerror", lambda err, sink=page_errors: sink.append(str(err)))
                _wait_boot_deferred_renders_settled(frame, label=f"外壳{width}x{height}首屏延后重绘")
                _wait_page_layout_settled(frame, label=f"外壳{width}x{height}初始布局")

                # 顶栏 afterbegin 插入完成后，start 须等于资产区真实文档顶边（>= 80），严禁错锁为 0。
                try:
                    frame.wait_for_function(
                        """() => {
                          const area = document.querySelector('.registry-assets-scroll');
                          const button = area?.querySelector('[data-registry-scroll-top]');
                          const start = Number(area?.dataset.registryPageScrollStart);
                          const areaDocTop = area ? Math.max(0, window.scrollY + area.getBoundingClientRect().top) : NaN;
                          return area?.dataset.registryPageScrollMode === 'page'
                            && areaDocTop >= 80
                            && Number.isFinite(start)
                            && Math.abs(start - areaDocTop) <= 2
                            && button?.hidden === true;
                        }""",
                        timeout=10000,
                    )
                except Exception as exc:  # noqa: BLE001 - 失败附快照
                    raise AssertionError(
                        f"QIN-698 外壳 {width}x{height} 初始页面级滚动起点错误："
                        + json.dumps(_page_scroll_snapshot(frame), ensure_ascii=False, sort_keys=True)
                    ) from exc

                # 顶栏区内仅滚动 50px（未越过资产区顶边）不得提前误显回顶按钮。
                frame.evaluate("() => { window.scrollTo(0, 50); document.dispatchEvent(new Event('scroll')); }")
                snap_50 = _page_scroll_snapshot(frame)
                assert snap_50["mode"] == "page", snap_50
                assert snap_50["buttonHidden"] is True, f"外壳 {width}x{height} 顶栏区 50px 提前误显按钮：{snap_50}"
                assert abs(float(snap_50["start"]) - float(snap_50["areaDocTop"])) <= 2, snap_50

                # 滚到底部后按钮显示，点击回顶须精确回到资产区顶边而非整页顶部 0。
                frame.evaluate(
                    "() => { window.scrollTo(0, document.scrollingElement.scrollHeight);"
                    " document.dispatchEvent(new Event('scroll')); }"
                )
                try:
                    start_handle = frame.wait_for_function(
                        """() => {
                          const area = document.querySelector('.registry-assets-scroll');
                          const button = area?.querySelector('[data-registry-scroll-top]');
                          const start = Number(area?.dataset.registryPageScrollStart);
                          const areaDocTop = area ? Math.max(0, window.scrollY + area.getBoundingClientRect().top) : NaN;
                          if (area?.dataset.registryPageScrollMode === 'page'
                            && button && button.hidden === false
                            && areaDocTop >= 80
                            && Math.abs(start - areaDocTop) <= 2) {
                            return {start, areaDocTop};
                          }
                          return false;
                        }""",
                        timeout=10000,
                    )
                except Exception as exc:  # noqa: BLE001 - 失败附快照
                    raise AssertionError(
                        f"QIN-698 外壳 {width}x{height} 滚到底部未显示回顶按钮："
                        + json.dumps(_page_scroll_snapshot(frame), ensure_ascii=False, sort_keys=True)
                    ) from exc
                expected_top = float(start_handle.json_value()["areaDocTop"])
                frame.evaluate("() => document.querySelector('.registry-assets-scroll [data-registry-scroll-top]').click()")
                try:
                    frame.wait_for_function(
                        """expected => {
                          const area = document.querySelector('.registry-assets-scroll');
                          const scroller = document.scrollingElement || document.documentElement;
                          return Math.abs(scroller.scrollTop - expected) <= 2
                            && area?.querySelector('[data-registry-scroll-top]')?.hidden === true;
                        }""",
                        arg=expected_top,
                        timeout=15000,
                    )
                except Exception as exc:  # noqa: BLE001 - 失败附快照
                    snap = _page_scroll_snapshot(frame)
                    snap["expected"] = expected_top
                    raise AssertionError(
                        f"QIN-698 外壳 {width}x{height} 点击回顶未落回资产区顶边："
                        + json.dumps(snap, ensure_ascii=False, sort_keys=True)
                    ) from exc

                # 900x700 额外验证：外壳内触发整窗重绘（重建容器 + afterbegin 顶栏）及切页再返回总览。
                if width == 900:
                    frame.evaluate(
                        "() => { window.__qin698ShellOldArea = document.querySelector('.registry-assets-scroll');"
                        " document.querySelector('[data-registry-simple-toggle]').click(); }"
                    )
                    try:
                        frame.wait_for_function(
                            """() => {
                              const area = document.querySelector('.registry-assets-scroll');
                              const button = area?.querySelector('[data-registry-scroll-top]');
                              const start = Number(area?.dataset.registryPageScrollStart);
                              const areaDocTop = area ? Math.max(0, window.scrollY + area.getBoundingClientRect().top) : NaN;
                              return area && area !== window.__qin698ShellOldArea
                                && area.dataset.registryPageScrollMode === 'page'
                                && areaDocTop >= 80
                                && Math.abs(start - areaDocTop) <= 2
                                && button?.hidden === true;
                            }""",
                            timeout=10000,
                        )
                    except Exception as exc:  # noqa: BLE001 - 失败附快照
                        snap = _page_scroll_snapshot(frame)
                        snap["replaced"] = frame.evaluate(
                            "() => document.querySelector('.registry-assets-scroll') !== window.__qin698ShellOldArea"
                        )
                        raise AssertionError(
                            "QIN-698 外壳整窗重绘后页面级滚动基线未正确同步："
                            + json.dumps(snap, ensure_ascii=False, sort_keys=True)
                        ) from exc

                    # 切出总览再返回总览，验证 disconnectRegistryScrollTopObserver 切页清理与恢复无异常。
                    page.locator("[data-asset-tree-entry='mine:inbox']").click()
                    frame.wait_for_function(
                        "() => !document.querySelector('.registry-assets-scroll')",
                        timeout=15000,
                    )
                    page.locator("#assetSidebarOverview").click()
                    frame.wait_for_function(
                        "() => Boolean(document.querySelector('.registry-assets-scroll'))",
                        timeout=15000,
                    )
                    _wait_page_layout_settled(frame, label="外壳切页返回总览")
                    try:
                        frame.wait_for_function(
                            """() => {
                              const area = document.querySelector('.registry-assets-scroll');
                              const start = Number(area?.dataset.registryPageScrollStart);
                              const areaDocTop = area ? Math.max(0, window.scrollY + area.getBoundingClientRect().top) : NaN;
                              return area?.dataset.registryPageScrollMode === 'page'
                                && areaDocTop >= 80
                                && Number.isFinite(start)
                                && Math.abs(start - areaDocTop) <= 2;
                            }""",
                            timeout=10000,
                        )
                    except Exception as exc:  # noqa: BLE001 - 失败附快照
                        raise AssertionError(
                            "QIN-698 外壳切页返回总览后页面级滚动基线未恢复："
                            + json.dumps(_page_scroll_snapshot(frame), ensure_ascii=False, sort_keys=True)
                        ) from exc
                    assert not page_errors, page_errors
