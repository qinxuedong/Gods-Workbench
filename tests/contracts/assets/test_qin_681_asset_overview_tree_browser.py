"""QIN-681（#869）资产总览树展开标记：真实 DOM 浏览器契约测试。

审核要求（PR #873 r2 阻断 1）：行为证据必须取自真实 DOM，禁止只靠源码文本匹配。
本文件用 TestClient 代理真实服务端响应，交给真实 Chrome 加载 ``assets.html``，
树行由外壳控制器真实渲染；**只有数据源**（iframe 的资产树桥）换成夹具桩，
DOM、CSS、渲染路径、事件绑定与点击分发全部是产品代码。

审核要求（r2 阻断 2）：AC5 的「4 宽度 × 2 主题」在此逐格实测
``getBoundingClientRect`` / ``getComputedStyle``，读数随用例输出，可复跑。
"""

import json
from urllib.parse import urlsplit

import pytest
from fastapi.testclient import TestClient
from playwright_support import open_playwright

from gw.api.app import app

PAGE_URL = "http://testserver/static/pages/assets.html"
PARENT_KEY = "mine:root:root_a::with_children"
LEAF_KEY = "mine:root:root_a::leaf"
HIDDEN_PARENT_KEY = "mine:root:root_a::hidden_parent"
SUB_APPEARED_KEY = PARENT_KEY + "/sub_appeared"
ROOT_KEY = "mine:root:root_a"

# 夹具口径：root_b 是「收起但可展开」的根，保证窄屏横向条首屏也有可展开行；
# root_a 承载长名称、叶行、灰态父行与选中态。
SNAPSHOT = {
    "selected_key": ROOT_KEY,
    "inbox_badge": 0,
    "roots": [
        {
            "id": "root_b",
            "name": "收起但可展开的根",
            "count": 7,
            "isRoot": True,
            "expanded": False,
            "hasChildren": True,
            "children": [],
        },
        {
            "id": "root_a",
            "name": "这是一个名字很长很长会被截断的素材盘A",
            "count": 12,
            "isRoot": True,
            "expanded": True,
            "hasChildren": True,
            "children": [
                {
                    "key": PARENT_KEY,
                    "name": "有子文件夹的子目录",
                    "count": 3,
                    "isRoot": False,
                    "expanded": False,
                    "hasChildren": True,
                    "children": [],
                },
                {
                    "key": LEAF_KEY,
                    "name": "没有子文件夹的子目录",
                    "count": 4,
                    "isRoot": False,
                    "hasChildren": False,
                    "children": [],
                },
                {
                    "key": HIDDEN_PARENT_KEY,
                    "name": "灰态但有子文件夹",
                    "count": 2,
                    "isRoot": False,
                    "expanded": False,
                    "hasChildren": True,
                    "assets_hidden": True,
                    "children": [],
                },
                {
                    "key": "mine:root:root_a::loading_leaf",
                    "name": "计数加载中",
                    "count": "",
                    "loading": True,
                    "isRoot": False,
                    "hasChildren": False,
                    "children": [],
                },
            ],
        },
    ],
}

# 安装夹具：钉住宿主快照、掐掉内嵌 iframe 的真实空快照、给 iframe 放数据源桩。
_INSTALL = """
({ snapshot, theme }) => {
  document.documentElement.dataset.theme = theme;
  const host = window.GWAssetTreeHost;
  const realApply = host.onTreeSnapshot.bind(host);
  window.__snap = snapshot;
  host.onTreeSnapshot = () => realApply(window.__snap);
  // 内嵌 iframe 会持续用 parent.postMessage 推真实（未认证）空快照；
  // 只掐父页入站，iframe 自身照常渲染，不影响本页真实 DOM。
  window.postMessage = () => 0;

  const frame = document.getElementById('assetVaultFrame');
  const win = frame && frame.contentWindow;
  const flip = (key) => {
    const walk = (nodes) => {
      for (const node of nodes || []) {
        const nodeKey = node.key || (node.id ? `mine:root:${node.id}` : '');
        if (nodeKey === key) {
          node.expanded = !node.expanded;
          node.hasChildren = true;
          if (node.expanded && !(node.children || []).length) {
            node.children = [{
              key: key + '/sub_appeared',
              name: '展开后出现的子行',
              count: 1,
              isRoot: false,
              hasChildren: false,
              children: [],
            }];
          } else if (!node.expanded) {
            node.children = [];
          }
          window.__snap = JSON.parse(JSON.stringify(window.__snap));
        }
        walk(node.children);
      }
    };
    walk(window.__snap.roots);
    realApply(window.__snap);
  };
  window.__installBridges = () => {
    if (!win) return false;
    win.GWAssetTreeBridge = {
      activate: (key) => { window.__activated = key; },
      snapshot: () => window.__snap,
    };
    win.GWAssetOrganizeBridge = {
      toggleExpand: (key) => { window.__toggled = key; flip(key); },
    };
    return true;
  };
  const ok = window.__installBridges();
  realApply(window.__snap);
  return ok;
}
"""

# 读取树行的几何与样式：父行箭头、叶行短线、卡片内外关系、计数完整性。
_READ = """
() => {
  const sidebar = document.getElementById('assetVaultSidebar');
  const stage = document.getElementById('assetVaultStage');
  const sRect = sidebar ? sidebar.getBoundingClientRect() : null;
  const rows = {};
  for (const btn of document.querySelectorAll('#assetVaultSidebar button[data-asset-tree-entry]')) {
    const key = btn.dataset.assetTreeEntry;
    const toggle = btn.querySelector('[data-asset-tree-toggle]');
    const svg = toggle ? toggle.querySelector('svg') : null;
    const r = btn.getBoundingClientRect();
    const label = btn.querySelector('.asset-shell-nav-label');
    const count = btn.querySelector('.asset-shell-nav-count, .asset-shell-nav-badge');
    const before = getComputedStyle(btn, '::before');
    const box = (el) => {
      if (!el) return null;
      const b = el.getBoundingClientRect();
      return { x: +b.x.toFixed(2), y: +b.y.toFixed(2), w: +b.width.toFixed(2), h: +b.height.toFixed(2), right: +b.right.toFixed(2), bottom: +b.bottom.toFixed(2) };
    };
    const lRect = label ? label.getBoundingClientRect() : null;
    rows[key] = {
      row: box(btn),
      toggle: box(toggle),
      svg: box(svg),
      icon: svg ? svg.getAttribute('data-lucide') : null,
      svgTag: svg ? svg.tagName.toLowerCase() : null,
      togglePosition: toggle ? getComputedStyle(toggle).position : null,
      toggleRole: toggle ? toggle.getAttribute('role') : null,
      toggleAriaHidden: toggle ? toggle.getAttribute('aria-hidden') : null,
      label: lRect ? { x: +lRect.x.toFixed(2), clientWidth: label.clientWidth, truncated: label.scrollWidth > label.clientWidth + 1 } : null,
      count: count ? {
        text: (count.textContent || '').trim(),
        clientWidth: count.clientWidth,
        scrollWidth: count.scrollWidth,
        rightGap: +(btn.getBoundingClientRect().right - count.getBoundingClientRect().right).toFixed(2),
        visible: count.getBoundingClientRect().width > 0,
      } : null,
      before: { content: before.content, width: before.width, height: before.height },
      active: btn.classList.contains('is-active') || btn.classList.contains('active'),
    };
  }
  return {
    rows,
    theme: document.documentElement.dataset.theme || null,
    sidebar: sRect ? { x: +sRect.x.toFixed(2), y: +sRect.y.toFixed(2), w: +sRect.width.toFixed(2), h: +sRect.height.toFixed(2), right: +sRect.right.toFixed(2), bottom: +sRect.bottom.toFixed(2) } : null,
    stage: stage ? { w: +stage.getBoundingClientRect().width.toFixed(2) } : null,
    categories: (() => { const c = document.getElementById('assetCategories'); if (!c) return null; const b = c.getBoundingClientRect(); return { top: +b.top.toFixed(2), bottom: +b.bottom.toFixed(2), left: +b.left.toFixed(2), right: +b.right.toFixed(2) }; })(),
    visibleParentKey: (() => {
      const cat = document.getElementById('assetCategories');
      if (!cat) return null;
      const c = cat.getBoundingClientRect();
      for (const btn of document.querySelectorAll('#assetVaultSidebar button[data-asset-tree-entry]')) {
        const toggle = btn.querySelector('[data-asset-tree-toggle]');
        if (!toggle || toggle.title !== '展开') continue;
        const r = btn.getBoundingClientRect();
        const cy = r.top + r.height / 2;
        if (cy >= c.top && cy <= c.bottom && r.height > 0) return btn.dataset.assetTreeEntry;
      }
      return null;
    })(),
    active: Array.from(document.querySelectorAll('#assetVaultSidebar button.is-active, #assetVaultSidebar button.active')).map(b => b.dataset.assetTreeEntry),
    keys: Array.from(document.querySelectorAll('#assetVaultSidebar button[data-asset-tree-entry]')).map(b => b.dataset.assetTreeEntry),
    toggled: window.__toggled || null,
    activated: window.__activated || null,
    bridges: Boolean(document.getElementById('assetVaultFrame')?.contentWindow?.GWAssetOrganizeBridge),
  };
}
"""

# 只对「可见行」取样：行中心落在树容器可视区内，避免容器裁剪造成假红。
_HIT = """
(key) => {
  const btn = document.querySelector(`#assetVaultSidebar button[data-asset-tree-entry="${key}"]`);
  if (!btn) return { error: 'row-missing' };
  const toggle = btn.querySelector('[data-asset-tree-toggle]');
  if (!toggle) return { error: 'toggle-missing' };
  const t = toggle.getBoundingClientRect();
  const c = document.getElementById('assetCategories').getBoundingClientRect();
  const top = Math.max(t.top, c.top);
  const bottom = Math.min(t.bottom, c.bottom);
  const x = t.x + t.width / 2;
  const y = top + (bottom - top) / 2;
  if (bottom - top < 2 || x < c.left || x > c.right) {
    return { error: 'toggle-clipped', rect: { top: t.top, bottom: t.bottom }, clip: { top: c.top, bottom: c.bottom } };
  }
  const el = document.elementFromPoint(x, y);
  return {
    hit: Boolean(el && el.closest('[data-asset-tree-toggle]')),
    x: +x.toFixed(2),
    y: +y.toFixed(2),
    visibleHeight: +(bottom - top).toFixed(2),
  };
}
"""


def _serve_local_app(client, route):
    """把浏览器请求交给 TestClient 处理，加载真实静态资源与真实后端响应。"""
    parsed = urlsplit(route.request.url)
    if parsed.hostname != "testserver":
        route.abort()
        return
    path = parsed.path + ("?" + parsed.query if parsed.query else "")
    response = client.request(route.request.method, path, content=route.request.post_data)
    route.fulfill(
        status=response.status_code,
        body=response.content,
        headers={"content-type": response.headers.get("content-type", "text/plain")},
    )


@pytest.fixture(scope="module")
def browser():
    """优先用本机/CI 系统 Chrome；无系统 Chrome 时回退 Playwright 自带内核，都不伪造证据。"""
    browser_api = pytest.importorskip("playwright.sync_api")
    with open_playwright(browser_api) as playwright:
        try:
            instance = playwright.chromium.launch(channel="chrome", headless=True)
        except browser_api.Error:
            instance = playwright.chromium.launch(headless=True)
        try:
            yield instance
        finally:
            instance.close()


@pytest.fixture()
def client():
    with TestClient(app) as test_client:
        yield test_client


def _open_tree(client, browser, width=1440, theme="dark"):
    page = browser.new_page(viewport={"width": width, "height": 900})
    page.route("**/*", lambda route: _serve_local_app(client, route))
    page.goto(PAGE_URL, wait_until="domcontentloaded")
    page.wait_for_function("() => Boolean(window.GWAssetTreeHost)", timeout=20000)
    # 等内嵌 iframe 首轮脚本跑完再装夹具与桩，避免被其初始化覆盖。
    page.wait_for_timeout(1200)
    assert page.evaluate(_INSTALL, {"snapshot": SNAPSHOT, "theme": theme}) is True, "iframe 桥桩未安装成功"
    page.wait_for_timeout(250)
    return page


def _read(page):
    return page.evaluate(_READ)


def test_parent_rows_show_chevron_while_leaf_rows_show_dash_only(browser, client):
    """AC1 / AC3：含子文件夹行只有可点箭头，叶行只有短线，两类标记同一行不得并存。"""
    page = _open_tree(client, browser)
    try:
        data = _read(page)
        assert PARENT_KEY in data["keys"] and LEAF_KEY in data["keys"], data["keys"]

        parent = data["rows"][PARENT_KEY]
        assert parent["toggle"] is not None, "含子文件夹行缺少展开控件"
        assert parent["svgTag"] == "svg", f"箭头未渲染成图标：{parent['svgTag']}"
        assert parent["icon"] == "chevron-right", f"收起态箭头应为 chevron-right，实际 {parent['icon']}"
        assert parent["toggle"]["w"] > 0 and parent["toggle"]["h"] > 0
        assert parent["before"]["content"] == "none", f"含子行不得再叠加短线：{parent['before']}"

        leaf = data["rows"][LEAF_KEY]
        assert leaf["toggle"] is None, "无子文件夹行不得有展开控件"
        assert leaf["before"]["content"] != "none", "叶行应有短横线"
        assert leaf["before"]["width"] == "6px" and leaf["before"]["height"] == "1.5px", leaf["before"]

        # 展开后的父行箭头必须换成 chevron-down，且仍然只有箭头
        page.click(f'button[data-asset-tree-entry="{PARENT_KEY}"] [data-asset-tree-toggle]')
        page.wait_for_timeout(300)
        expanded = _read(page)["rows"][PARENT_KEY]
        assert expanded["icon"] == "chevron-down", f"展开态箭头应为 chevron-down，实际 {expanded['icon']}"
        assert expanded["before"]["content"] == "none"
    finally:
        page.close()


def test_clicking_marker_only_toggles_expand_and_label_click_only_selects(browser, client):
    """AC2：点箭头只展开/收起且不改选中；点名称只选中且不展开。"""
    page = _open_tree(client, browser)
    try:
        before = _read(page)
        assert before["active"] == [ROOT_KEY], before["active"]

        page.click(f'button[data-asset-tree-entry="{PARENT_KEY}"] [data-asset-tree-toggle]')
        page.wait_for_timeout(300)
        expanded = _read(page)
        assert SUB_APPEARED_KEY in expanded["keys"], f"点箭头未展开出子行：{expanded['keys']}"
        assert expanded["active"] == [ROOT_KEY], f"点箭头不得改变选中：{expanded['active']}"
        assert expanded["activated"] is None, "点箭头不得触发选中回调"
        assert expanded["toggled"] == PARENT_KEY

        page.click(f'button[data-asset-tree-entry="{PARENT_KEY}"] [data-asset-tree-toggle]')
        page.wait_for_timeout(300)
        collapsed = _read(page)
        assert SUB_APPEARED_KEY not in collapsed["keys"], "再点箭头应收起子行"
        assert collapsed["active"] == [ROOT_KEY]

        page.click(f'button[data-asset-tree-entry="{LEAF_KEY}"] .asset-shell-nav-label')
        page.wait_for_timeout(300)
        selected = _read(page)
        assert selected["active"] == [LEAF_KEY], f"点名称应选中该行：{selected['active']}"
        assert selected["activated"] == LEAF_KEY
        assert SUB_APPEARED_KEY not in selected["keys"], "点名称不得触发展开"
    finally:
        page.close()


def test_marker_is_positioned_outside_card_so_name_track_is_freed(browser, client):
    """AC4：箭头绝对定位在卡片外，父行名称起点与宽度与叶行一致（不再被 26px 箭头列占用）。"""
    page = _open_tree(client, browser)
    try:
        data = _read(page)
        parent = data["rows"][PARENT_KEY]
        leaf = data["rows"][LEAF_KEY]

        assert parent["togglePosition"] == "absolute", f"箭头应绝对定位不占布局：{parent['togglePosition']}"
        assert parent["toggle"]["right"] <= parent["row"]["x"] - 2, (
            f"箭头热区压住卡片本体：右缘 {parent['toggle']['right']} vs 卡片左缘 {parent['row']['x']}"
        )
        assert abs(parent["label"]["x"] - leaf["label"]["x"]) <= 0.5, (
            f"父行名称起点应与叶行一致（箭头不占轨道）：{parent['label']['x']} vs {leaf['label']['x']}"
        )
        assert abs(parent["label"]["clientWidth"] - leaf["label"]["clientWidth"]) <= 1, (
            f"父行名称可用宽度应与叶行一致：{parent['label']['clientWidth']} vs {leaf['label']['clientWidth']}"
        )

        for key in (ROOT_KEY, PARENT_KEY, LEAF_KEY, HIDDEN_PARENT_KEY):
            count = data["rows"][key]["count"]
            assert count is not None, f"{key} 缺少计数元素"
            assert count["scrollWidth"] <= count["clientWidth"] + 1, f"{key} 计数被裁切：{count}"
            assert count["rightGap"] >= 4, f"{key} 计数右留白过小：{count}"

        # 键盘可达（r2 建议项）：唯一展开入口不得对辅助技术隐藏，且可聚焦。
        assert parent["toggleAriaHidden"] is None, "展开入口不得 aria-hidden"
        assert parent["toggleRole"] == "button"
        focusable = page.evaluate(
            f"() => document.querySelector('button[data-asset-tree-entry=\"{PARENT_KEY}\"] [data-asset-tree-toggle]').tabIndex"
        )
        assert focusable == 0, f"展开入口应可聚焦，tabIndex={focusable}"
    finally:
        page.close()


@pytest.mark.parametrize("theme", ["dark", "light"])
@pytest.mark.parametrize("width", [700, 724, 900, 1440, 1920])
def test_marker_visible_clickable_and_count_readable_across_widths_and_themes(browser, client, width, theme):
    """AC5：5 宽度 × 2 主题逐格实测可见、可点、不溢出、主内容非零宽、计数完整。"""
    page = _open_tree(client, browser, width=width, theme=theme)
    try:
        page.set_viewport_size({"width": width, "height": 900})
        page.wait_for_timeout(200)
        data = _read(page)
        tag = f"{theme}@{width}"
        problems = []

        assert data["theme"] == theme, f"{tag}: 主题未生效 {data['theme']}"
        if not data["sidebar"] or data["stage"]["w"] <= 0:
            problems.append(f"{tag}: 侧栏或主内容不可见 sidebar={data['sidebar']} stage={data['stage']}")
        for key in (PARENT_KEY, LEAF_KEY):
            if key not in data["rows"]:
                problems.append(f"{tag}: 缺少树行 {key}")

        parent_key = data["visibleParentKey"]
        if not parent_key:
            problems.append(f"{tag}: 可视区内没有可展开的含子行（窄屏裁剪）")
        parent = data["rows"].get(parent_key) if parent_key else None
        if parent:
            if not parent["toggle"]:
                problems.append(f"{tag}: 含子行缺少箭头")
            else:
                t = parent["toggle"]
                if t["w"] <= 0 or t["h"] <= 0:
                    problems.append(f"{tag}: 箭头尺寸为零 {t}")
                if data["sidebar"] and (t["right"] > data["sidebar"]["right"] + 0.5 or t["x"] < data["sidebar"]["x"] - 0.5):
                    problems.append(f"{tag}: 箭头溢出侧栏 {t} vs {data['sidebar']}")
                if parent["row"]["right"] > data["sidebar"]["right"] + 1:
                    problems.append(f"{tag}: 卡片溢出侧栏 {parent['row']} ")
                hit = page.evaluate(_HIT, parent_key)
                if hit.get("error"):
                    problems.append(f"{tag}: 箭头不可点 {hit}")
                elif not hit["hit"]:
                    problems.append(f"{tag}: 命中点未落在箭头上 {hit}")
            if parent["icon"] not in ("chevron-right", "chevron-down"):
                problems.append(f"{tag}: 含子行标记不是箭头 {parent['icon']}")
            if parent["before"]["content"] != "none":
                problems.append(f"{tag}: 含子行叠加了短线 {parent['before']}")

        leaf = data["rows"].get(LEAF_KEY)
        if leaf:
            if leaf["toggle"] is not None:
                problems.append(f"{tag}: 叶行出现箭头")
            if leaf["before"]["width"] != "6px" or leaf["before"]["height"] != "1.5px":
                problems.append(f"{tag}: 叶行短线几何 {leaf['before']}")
            count = leaf["count"]
            if count and count["scrollWidth"] > count["clientWidth"] + 1:
                problems.append(f"{tag}: 叶行计数被裁 {count}")

        if parent and parent["count"] and parent["count"]["scrollWidth"] > parent["count"]["clientWidth"] + 1:
            problems.append(f"{tag}: 含子行计数被裁 {parent['count']}")

        print(f"[QIN-681 AC5] {tag} " + json.dumps({
            "row": parent_key,
            "toggle": parent["toggle"] if parent else None,
            "svg": parent["svg"] if parent else None,
            "rowRight": parent["row"]["right"] if parent else None,
            "labelClientWidth": parent["label"]["clientWidth"] if parent else None,
            "count": parent["count"] if parent else None,
            "stageWidth": data["stage"]["w"],
        }, ensure_ascii=False), flush=True)

        assert not problems, "; ".join(problems)
    finally:
        page.close()


def test_hidden_parent_row_keeps_clickable_marker(browser, client):
    """AC6：灰态（已隐藏素材）但有子文件夹的行仍保留可点箭头，且不改隐藏合同。"""
    page = _open_tree(client, browser)
    try:
        data = _read(page)
        hidden = data["rows"][HIDDEN_PARENT_KEY]
        assert hidden["toggle"] is not None, "灰态含子行丢失展开控件"
        assert hidden["icon"] == "chevron-right"

        page.click(f'button[data-asset-tree-entry="{HIDDEN_PARENT_KEY}"] [data-asset-tree-toggle]')
        page.wait_for_timeout(300)
        after = _read(page)
        assert HIDDEN_PARENT_KEY + "/sub_appeared" in after["keys"], "灰态含子行点箭头应展开"
        assert after["active"] == [ROOT_KEY], "灰态行展开不得改变选中"
    finally:
        page.close()


def test_marker_supports_keyboard_activation_without_changing_selection(browser, client):
    """r2 建议项：键盘 Enter / Space 与点击等价，只切换展开、不改选中。"""
    page = _open_tree(client, browser)
    try:
        toggle = page.locator(f'button[data-asset-tree-entry="{PARENT_KEY}"] [data-asset-tree-toggle]')
        toggle.focus()
        page.keyboard.press("Enter")
        page.wait_for_timeout(300)
        data = _read(page)
        assert SUB_APPEARED_KEY in data["keys"], f"键盘 Enter 未展开：{data['keys']}"
        assert data["active"] == [ROOT_KEY], "键盘展开不得改变选中"

        # 展开后树行重渲染，twisty 是新节点；按键前必须重新聚焦，否则空格落在 body 上。
        page.locator(f'button[data-asset-tree-entry="{PARENT_KEY}"] [data-asset-tree-toggle]').focus()
        page.keyboard.press("Space")
        page.wait_for_timeout(300)
        collapsed = _read(page)
        assert SUB_APPEARED_KEY not in collapsed["keys"], "键盘 Space 未收起"
        assert collapsed["active"] == [ROOT_KEY]
    finally:
        page.close()
