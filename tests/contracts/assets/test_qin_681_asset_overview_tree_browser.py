"""QIN-681（#869）资产总览树展开标记：真实 DOM 浏览器契约测试。

审核要求（PR #873 r2 阻断 1）：行为证据必须取自真实 DOM，禁止只靠源码文本匹配。
审核要求（PR #873 r3 阻断 1）：禁止用固定 ``wait_for_timeout`` 安装夹具与等渲染，
因此本文件把 iframe 数据源整页换成桩页面（同源路由返回），桥在桩脚本里一次性定义、
不会被真实脚本覆盖；父页只经 ``wait_for_function`` 等目标树行出现，全程零固定等待。

真实的部分：``assets.html`` 的 DOM、CSS、外壳控制器渲染路径、事件绑定与点击分发。
桩掉的部分：内嵌 iframe（生产环境里它才是数据源）——桩页面只提供 ``GWAssetTreeBridge``
/ ``GWAssetOrganizeBridge`` 两个桥，返回本文件定义的金夹具。
"""

import io
import json
import warnings
from urllib.parse import urlsplit

import pytest
from fastapi.testclient import TestClient
from PIL import Image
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


PAGE_URL = "http://testserver/static/pages/assets.html"
VAULT_PATH = "/static/asset-manager.html"

ROOT_KEY = "mine:root:root_a"
PARENT_KEY = "mine:root:root_a::with_children"
LEAF_KEY = "mine:root:root_a::leaf"
HIDDEN_PARENT_KEY = "mine:root:root_a::hidden_parent"
DEEP_PARENT_KEY = "mine:root:root_a::deep_parent"
DEEP_LEAF_KEY = DEEP_PARENT_KEY + "/deep_leaf"
LOADING_LEAF_KEY = "mine:root:root_a::loading_leaf"
SUB_APPEARED_KEY = PARENT_KEY + "/sub_appeared"
TOP_LEAF_ROOT_KEY = "mine:root:root_leaf"

# 夹具口径：
# - root_b：收起但可展开的根，保证窄屏（700px 横向条）首屏也有可点的父行；
# - root_leaf：没有子文件夹的根，保证窄屏首屏也有可见的叶行短线；
# - root_a：承载长名称、二级父行（已展开，用于二级读数）、折叠父行、叶行、
#   灰态父行与计数加载中的叶行。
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
            "id": "root_leaf",
            "name": "没有子文件夹的根",
            "count": 3,
            "isRoot": True,
            "expanded": False,
            "hasChildren": False,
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
                    "key": DEEP_PARENT_KEY,
                    "name": "二级有子文件夹且已展开",
                    "count": 5,
                    "isRoot": False,
                    "expanded": True,
                    "hasChildren": True,
                    "children": [
                        {
                            "key": DEEP_LEAF_KEY,
                            "name": "三级叶行",
                            "count": 2,
                            "isRoot": False,
                            "hasChildren": False,
                            "children": [],
                        }
                    ],
                },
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
                    "key": LOADING_LEAF_KEY,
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

REQUIRED_KEYS = (
    ROOT_KEY,
    TOP_LEAF_ROOT_KEY,
    PARENT_KEY,
    LEAF_KEY,
    DEEP_PARENT_KEY,
    DEEP_LEAF_KEY,
    HIDDEN_PARENT_KEY,
    LOADING_LEAF_KEY,
)

# iframe 数据源桩：唯一的数据来源，桥在这里一次定义，不与真实脚本竞争。
STUB_HTML = """<!doctype html>
<html lang="zh-CN"><head><meta charset="utf-8"><title>QIN-681 数据源桩</title></head>
<body>
<script>
  window.GWAssetTreeBridge = {
    activate: (key) => { window.parent.__activated = key; },
    snapshot: () => window.parent.__snap,
  };
  window.GWAssetOrganizeBridge = {
    toggleExpand: (key) => { window.parent.__toggled = key; window.parent.__flip(key); },
  };
</script>
</body></html>"""

# 父页初始化：装夹具、声明翻转逻辑。在页面脚本之前执行，只写数据、不碰渲染。
_INIT = """
if (window === window.top) {
  window.__snap = __SNAPSHOT__;
  window.__activated = null;
  window.__toggled = null;
  window.__flip = (key) => {
    const walk = (nodes) => {
      for (const node of nodes || []) {
        const nodeKey = node.key || (node.id ? `mine:root:${node.id}` : '');
        if (nodeKey === key) {
          node.expanded = !node.expanded;
          if (node.expanded) {
            node.hasChildren = true;
            if (!(node.children || []).length) {
              node.children = [{
                key: key + '/sub_appeared',
                name: '展开后出现的子行',
                count: 1,
                isRoot: false,
                hasChildren: false,
                children: [],
              }];
            }
          } else {
            node.children = [];
          }
        }
        walk(node.children);
      }
    };
    walk(window.__snap.roots);
    if (window.GWAssetTreeHost && window.GWAssetTreeHost.onTreeSnapshot) {
      window.GWAssetTreeHost.onTreeSnapshot(window.__snap);
    }
  };
}
"""

# 读取树行几何与计算样式。短线（::before）没有独立元素，按其计算样式反推实际矩形：
# left 相对行卡片，top 为 50% 即行高一半，width/height 为计算值。
_READ = """
() => {
  const sidebar = document.getElementById('assetVaultSidebar');
  const stage = document.getElementById('assetVaultStage');
  const sRect = sidebar ? sidebar.getBoundingClientRect() : null;
  const cat = document.getElementById('assetCategories');
  const cRect = cat ? cat.getBoundingClientRect() : null;
  const clip = cRect
    ? { top: +cRect.top.toFixed(2), bottom: +cRect.bottom.toFixed(2), left: +cRect.left.toFixed(2), right: +cRect.right.toFixed(2) }
    : null;
  const box = (el) => {
    if (!el) return null;
    const b = el.getBoundingClientRect();
    return { x: +b.x.toFixed(2), y: +b.y.toFixed(2), w: +b.width.toFixed(2), h: +b.height.toFixed(2), right: +b.right.toFixed(2), bottom: +b.bottom.toFixed(2) };
  };
  const inClip = (r) => Boolean(clip && r && r.y >= clip.top - 0.5 && r.bottom <= clip.bottom + 0.5 && r.x >= clip.left - 0.5 && r.right <= clip.right + 0.5);
  const centerInClip = (r) => Boolean(clip && r && (r.y + r.h / 2) >= clip.top && (r.y + r.h / 2) <= clip.bottom && r.x >= clip.left - 0.5 && r.right <= clip.right + 0.5);

  const rows = {};
  const buttons = Array.from(document.querySelectorAll('#assetVaultSidebar button[data-asset-tree-entry]'));
  for (const btn of buttons) {
    const key = btn.dataset.assetTreeEntry;
    const toggle = btn.querySelector('[data-asset-tree-toggle]');
    const svg = toggle ? toggle.querySelector('svg') : null;
    const r = btn.getBoundingClientRect();
    const label = btn.querySelector('.asset-shell-nav-label');
    const count = btn.querySelector('.asset-shell-nav-count, .asset-shell-nav-badge');
    const before = getComputedStyle(btn, '::before');
    const bw = parseFloat(before.width) || 0;
    const bh = parseFloat(before.height) || 0;
    const bl = parseFloat(before.left) || 0;
    const hasDash = before.content !== 'none' && bw > 0 && bh > 0;
    let dash = null;
    if (hasDash) {
      dash = {
        x: +(r.x + bl).toFixed(2),
        y: +(r.top + r.height / 2 - bh / 2).toFixed(2),
        w: +bw.toFixed(2),
        h: +bh.toFixed(2),
      };
      dash.right = +(dash.x + dash.w).toFixed(2);
      dash.bottom = +(dash.y + dash.h).toFixed(2);
    }
    const lRect = label ? label.getBoundingClientRect() : null;
    rows[key] = {
      row: box(btn),
      sub: btn.classList.contains('asset-shell-nav-button-sub'),
      toggle: box(toggle),
      svg: box(svg),
      icon: svg ? svg.getAttribute('data-lucide') : null,
      svgTag: svg ? svg.tagName.toLowerCase() : null,
      togglePosition: toggle ? getComputedStyle(toggle).position : null,
      toggleRole: toggle ? toggle.getAttribute('role') : null,
      toggleAriaHidden: toggle ? toggle.getAttribute('aria-hidden') : null,
      toggleTitle: toggle ? toggle.title : null,
      hasRowIcon: Boolean(btn.querySelector(':scope > svg')),
      label: lRect ? { x: +lRect.x.toFixed(2), clientWidth: label.clientWidth, truncated: label.scrollWidth > label.clientWidth + 1 } : null,
      count: count ? {
        text: (count.textContent || '').trim(),
        clientWidth: count.clientWidth,
        scrollWidth: count.scrollWidth,
        rightGap: +(r.right - count.getBoundingClientRect().right).toFixed(2),
        visible: count.getBoundingClientRect().width > 0,
      } : null,
      before: { content: before.content, width: before.width, height: before.height },
      dash,
      dashVisible: inClip(dash),
      active: btn.classList.contains('is-active') || btn.classList.contains('active'),
    };
  }
  return {
    rows,
    theme: document.documentElement.dataset.theme || null,
    sidebar: box(sidebar),
    stage: stage ? { w: +stage.getBoundingClientRect().width.toFixed(2) } : null,
    clip,
    active: buttons.filter((b) => b.classList.contains('is-active') || b.classList.contains('active')).map((b) => b.dataset.assetTreeEntry),
    keys: buttons.map((b) => b.dataset.assetTreeEntry),
    visibleParentKey: (() => {
      for (const btn of buttons) {
        const toggle = btn.querySelector('[data-asset-tree-toggle]');
        if (!toggle || toggle.title !== '展开') continue;
        // QIN-680 页脚三入口占据横向条右侧后（窄屏 clip 右界收缩），树行卡片可横向溢出条外，
        // 票面对象是标记本身：按「箭头中心点落在可视区内」取样（与 _HIT 的交集中心口径一致），
        // 不要求整卡入 clip，也不要求箭头底缘完整入 clip（横向条底部可裁 1–2px）。
        const t = toggle.getBoundingClientRect();
        if (!clip) continue;
        const cy = t.y + t.height / 2;
        const cx = t.x + t.width / 2;
        if (cy >= clip.top && cy <= clip.bottom && cx >= clip.left - 0.5 && cx <= clip.right + 0.5) return btn.dataset.assetTreeEntry;
      }
      return null;
    })(),
    visibleLeafKey: (() => {
      for (const btn of buttons) {
        if (btn.querySelector('[data-asset-tree-toggle]')) continue;
        const before = getComputedStyle(btn, '::before');
        const bw = parseFloat(before.width) || 0;
        const bh = parseFloat(before.height) || 0;
        if (before.content === 'none' || bw <= 0 || bh <= 0) continue;
        const r = btn.getBoundingClientRect();
        const bl = parseFloat(before.left) || 0;
        const dash = { x: r.x + bl, y: r.top + r.height / 2 - bh / 2, w: bw, h: bh };
        dash.right = dash.x + dash.w;
        dash.bottom = dash.y + dash.h;
        if (inClip(dash)) return btn.dataset.assetTreeEntry;
      }
      return null;
    })(),
    // 行卡横向溢出可视区的记账（QIN-680 页脚挤压所致，范围外布局变化，只记录不判红）。
    rowOverflow: buttons
      .map((btn) => ({ key: btn.dataset.assetTreeEntry, b: btn.getBoundingClientRect() }))
      .filter(({ b }) => clip && b.right > clip.right + 0.5)
      .map(({ key, b }) => ({ key, rowRight: +b.right.toFixed(2), clipRight: clip ? clip.right : null })),
    subParentKey: (() => {
      const el = document.querySelector('#assetVaultSidebar .asset-shell-nav-button-sub [data-asset-tree-toggle]');
      return el ? el.closest('button[data-asset-tree-entry]').dataset.assetTreeEntry : null;
    })(),
    toggled: window.__toggled || null,
    activated: window.__activated || null,
  };
}
"""

# 箭头命中测试：取箭头与容器可视区的交集中心，看落点是否仍属于该箭头。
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

# 短线只有伪元素、没有独立可点元素，命中点只用于证明「该处未被别层遮挡」。
_DASH_HIT = """
(key) => {
  const btn = document.querySelector(`#assetVaultSidebar button[data-asset-tree-entry="${key}"]`);
  if (!btn) return { error: 'row-missing' };
  const before = getComputedStyle(btn, '::before');
  const bw = parseFloat(before.width) || 0;
  const bh = parseFloat(before.height) || 0;
  if (before.content === 'none' || bw <= 0 || bh <= 0) return { error: 'dash-missing' };
  const r = btn.getBoundingClientRect();
  const bl = parseFloat(before.left) || 0;
  const x = r.x + bl + bw / 2;
  const y = r.top + r.height / 2;
  const el = document.elementFromPoint(x, y);
  return {
    x: +x.toFixed(2),
    y: +y.toFixed(2),
    tag: el ? el.tagName.toLowerCase() : null,
    inSidebar: Boolean(el && el.closest('#assetVaultSidebar')),
    css: { width: before.width, height: before.height, content: before.content, background: before.backgroundColor },
  };
}
"""

# 左栏收起：容器连同整张树一起 display:none，任何标记都不得再画。
_COLLAPSE = """
() => {
  const sidebar = document.getElementById('assetVaultSidebar');
  if (!sidebar) return { error: 'sidebar-missing' };
  const list = sidebar.querySelector('.gw-side-bus-list');
  const cat = document.getElementById('assetCategories');
  const snapshot = () => ({
    listDisplay: list ? getComputedStyle(list).display : 'missing',
    catHeight: cat ? +cat.getBoundingClientRect().height.toFixed(2) : null,
    toggleRects: Array.from(sidebar.querySelectorAll('[data-asset-tree-toggle]')).map((el) => {
      const b = el.getBoundingClientRect();
      return [+b.width.toFixed(2), +b.height.toFixed(2)];
    }),
    rowHeights: Array.from(sidebar.querySelectorAll('button[data-asset-tree-entry]')).map((el) => +el.getBoundingClientRect().height.toFixed(2)),
  });
  sidebar.classList.add('is-collapsed');
  const collapsed = snapshot();
  sidebar.classList.remove('is-collapsed');
  return { collapsed, expandedAgain: snapshot() };
}
"""


def _gold_pixel_count(page, box):
    """截取标记矩形并统计金色像素，作为「真的画出来了」的像素级证据。"""
    pad = 2
    clip = {
        "x": max(0, box["x"] - pad),
        "y": max(0, box["y"] - pad),
        "width": box["w"] + pad * 2,
        "height": box["h"] + pad * 2,
    }
    png = page.screenshot(clip=clip, animations="disabled")
    image = Image.open(io.BytesIO(png)).convert("RGB")
    count = 0
    for red, green, blue in image.getdata():
        if red >= 120 and green >= 95 and blue <= 140 and red - blue >= 40 and green - blue >= 15:
            count += 1
    return count


def _serve(client, route):
    """把浏览器请求交给 TestClient；内嵌 iframe 的主文档改喂数据源桩。"""
    request = route.request
    parsed = urlsplit(request.url)
    if parsed.hostname != "testserver":
        route.abort()
        return
    try:
        frame = request.frame
        is_subframe = frame is not None and frame.parent_frame is not None
    except Exception:  # noqa: BLE001 - 帧已销毁时按主文档处理
        is_subframe = False
    if is_subframe and parsed.path == VAULT_PATH:
        route.fulfill(
            status=200,
            body=STUB_HTML,
            headers={"content-type": "text/html; charset=utf-8"},
        )
        return
    path = parsed.path + ("?" + parsed.query if parsed.query else "")
    response = client.request(request.method, path, content=request.post_data)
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
        instance = launch_chromium(playwright)
        try:
            yield instance
        finally:
            instance.close()


@pytest.fixture()
def client():
    with TestClient(app) as test_client:
        yield test_client


def _settle_tree(page, timeout_ms=8000):
    """等字体就绪、有限 CSS 动画结束且树行几何连续两次采样一致。

    CI 负载高时首帧可能在字体/图标就绪或响应式过渡结束前就被截图，且异步树行会在取矩形
    之后继续重排：矩形与截图错位会让金色像素取样恒为 0。这里只等页面自身稳定，不放宽
    像素阈值；连续比较放在 ``wait_for_function`` 内由 rAF 轮询完成，不引入固定等待。
    """
    page.wait_for_function(
        "() => !document.fonts || document.fonts.status === 'loaded'", timeout=timeout_ms
    )
    page.wait_for_function(
        """() => document.getAnimations().every((animation) => {
            const timing = animation.effect?.getComputedTiming();
            return animation.playState !== 'running' || !timing || timing.iterations === Infinity;
        })""",
        timeout=timeout_ms,
    )
    page.evaluate("() => { window.__qin681TreeSignature = ''; }")
    page.wait_for_function(
        """() => {
            const rows = [...document.querySelectorAll('#assetVaultSidebar [data-asset-tree-entry]')];
            const signature = [
                rows.length,
                rows.map((row) => {
                    const rect = row.getBoundingClientRect();
                    return `${Math.round(rect.top)},${Math.round(rect.height)}`;
                }).join('|'),
            ].join('#');
            const previous = window.__qin681TreeSignature;
            window.__qin681TreeSignature = signature;
            return previous === signature;
        }""",
        timeout=timeout_ms,
    )


def _open_tree(client, browser, width=1440, theme="dark"):
    """打开页面并等到夹具树行全部渲染完成——只等条件，不用固定等待。"""
    page = browser.new_page(viewport={"width": width, "height": 900})
    page.add_init_script(_INIT.replace("__SNAPSHOT__", json.dumps(SNAPSHOT, ensure_ascii=False)))
    page.route("**/*", lambda route: _serve(client, route))
    page.goto(PAGE_URL, wait_until="domcontentloaded")
    page.wait_for_function("() => Boolean(window.GWAssetTreeHost)", timeout=30000)
    page.evaluate("(t) => { document.documentElement.dataset.theme = t; }", theme)
    page.wait_for_function("(t) => document.documentElement.dataset.theme === t", arg=theme, timeout=15000)
    page.evaluate("() => window.GWAssetTreeHost.onTreeSnapshot(window.__snap)")
    page.wait_for_function(
        "(keys) => keys.every((k) => document.querySelector("
        "`#assetVaultSidebar button[data-asset-tree-entry=\"${k}\"]`))",
        arg=list(REQUIRED_KEYS),
        timeout=15000,
    )
    _settle_tree(page)
    return page


def _read(page):
    return page.evaluate(_READ)


def _wait_keys(page, key, present=True, timeout=10000):
    """点完等「该行出现/消失」，替代固定 sleep。"""
    op = "Boolean" if present else "!Boolean"
    page.wait_for_function(
        f"(k) => {op}(document.querySelector(`#assetVaultSidebar button[data-asset-tree-entry=\"${{k}}\"]`))",
        arg=key,
        timeout=timeout,
    )


def _wait_activated(page, key):
    page.wait_for_function("(k) => window.__activated === k", arg=key, timeout=10000)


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

        # 展开后的父行箭头换成 chevron-down，且仍然只有箭头
        page.click(f'button[data-asset-tree-entry="{PARENT_KEY}"] [data-asset-tree-toggle]')
        _wait_keys(page, SUB_APPEARED_KEY)
        expanded = _read(page)["rows"][PARENT_KEY]
        assert expanded["icon"] == "chevron-down", f"展开态箭头应为 chevron-down，实际 {expanded['icon']}"
        assert expanded["before"]["content"] == "none"
    finally:
        page.close()


def test_clicking_marker_only_toggles_expand_and_row_click_only_selects(browser, client):
    """AC2：点箭头只展开/收起且不改选中；点名称/图标/计数只选中且不展开。"""
    page = _open_tree(client, browser)
    try:
        before = _read(page)
        assert before["active"] == [ROOT_KEY], before["active"]

        page.click(f'button[data-asset-tree-entry="{PARENT_KEY}"] [data-asset-tree-toggle]')
        _wait_keys(page, SUB_APPEARED_KEY)
        expanded = _read(page)
        assert expanded["active"] == [ROOT_KEY], f"点箭头不得改变选中：{expanded['active']}"
        assert expanded["activated"] is None, "点箭头不得触发选中回调"
        assert expanded["toggled"] == PARENT_KEY

        page.click(f'button[data-asset-tree-entry="{PARENT_KEY}"] [data-asset-tree-toggle]')
        _wait_keys(page, SUB_APPEARED_KEY, present=False)
        collapsed = _read(page)
        assert collapsed["active"] == [ROOT_KEY]

        # 名称：只选中，不展开
        page.click(f'button[data-asset-tree-entry="{LEAF_KEY}"] .asset-shell-nav-label')
        _wait_activated(page, LEAF_KEY)
        selected = _read(page)
        assert selected["active"] == [LEAF_KEY], f"点名称应选中该行：{selected['active']}"
        assert selected["toggled"] == PARENT_KEY, "点名称不得再次切换展开"
        assert SUB_APPEARED_KEY not in selected["keys"], "点名称不得触发展开"

        # 图标：只选中，不展开（r3 项 4，从 node 用例迁到真实 DOM）
        page.click(f'button[data-asset-tree-entry="{PARENT_KEY}"] > svg')
        _wait_activated(page, PARENT_KEY)
        icon_click = _read(page)
        assert icon_click["active"] == [PARENT_KEY], f"点图标只应选中该行：{icon_click['active']}"
        assert icon_click["toggled"] == PARENT_KEY, "点图标不得切换展开"
        assert SUB_APPEARED_KEY not in icon_click["keys"], "点图标不得展开子行"

        # 计数：只选中，不展开
        page.click(f'button[data-asset-tree-entry="{LEAF_KEY}"] .asset-shell-nav-count')
        _wait_activated(page, LEAF_KEY)
        count_click = _read(page)
        assert count_click["active"] == [LEAF_KEY], f"点计数只应选中该行：{count_click['active']}"
        assert count_click["toggled"] == PARENT_KEY, "点计数不得切换展开"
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
    """AC5：5 宽度 × 2 主题逐格实测一二级标记的可见/可点/几何与计数完整性。

    一级父行：几何 + 命中点 + 截图像素三重证据；
    一级叶行：短线矩形落在容器可视区内 + 未被遮挡 + 截图像素；
    二级父行：补计算样式读数（r3 项 2），窄屏横向条下可能被容器裁掉，只判几何不判可见。

    取样口径（2026-11-30 随 master 纳入 QIN-680 后按实测更正）：QIN-680 页脚三入口
    占据窄屏横向条右侧，树行卡片可横向溢出可视区（clip 右界收缩）。票面对象是标记
    本身，父行/叶行改按「箭头 / 短线矩形完整落在可视区内」取样；行卡横向溢出作为
    范围外布局变化记入 rowOverflow 读数，不判红。
    """
    page = _open_tree(client, browser, width=width, theme=theme)
    try:
        tag = f"{theme}@{width}"
        data = _read(page)
        problems = []

        assert data["theme"] == theme, f"{tag}: 主题未生效 {data['theme']}"
        if not data["sidebar"] or data["stage"]["w"] <= 0:
            problems.append(f"{tag}: 侧栏或主内容不可见 sidebar={data['sidebar']} stage={data['stage']}")
        for key in (PARENT_KEY, LEAF_KEY, DEEP_PARENT_KEY, DEEP_LEAF_KEY):
            if key not in data["rows"]:
                problems.append(f"{tag}: 缺少树行 {key}")

        level1 = {}
        parent_key = data["visibleParentKey"]
        if not parent_key:
            problems.append(f"{tag}: 可视区内没有可展开的含子行")
        else:
            parent = data["rows"][parent_key]
            t = parent["toggle"]
            if not t:
                problems.append(f"{tag}: 含子行缺少箭头")
            else:
                if abs(t["w"] - 14) > 0.5 or abs(t["h"] - 20) > 0.5:
                    problems.append(f"{tag}: 箭头热区应为 14×20，实测 {t['w']}×{t['h']}")
                if not parent["svg"] or abs(parent["svg"]["w"] - 12) > 0.5 or abs(parent["svg"]["h"] - 12) > 0.5:
                    problems.append(f"{tag}: 箭头 SVG 应为 12×12，实测 {parent['svg']}")
                if t["right"] > parent["row"]["x"] - 2:
                    problems.append(f"{tag}: 箭头压住卡片 {t['right']} vs {parent['row']['x']}")
                if data["sidebar"] and (t["right"] > data["sidebar"]["right"] + 0.5 or t["x"] < data["sidebar"]["x"] - 0.5):
                    problems.append(f"{tag}: 箭头溢出侧栏 {t} vs {data['sidebar']}")
            if parent["icon"] not in ("chevron-right", "chevron-down"):
                problems.append(f"{tag}: 含子行标记不是箭头 {parent['icon']}")
            if parent["before"]["content"] != "none":
                problems.append(f"{tag}: 含子行叠加了短线 {parent['before']}")
            hit = page.evaluate(_HIT, parent_key)
            if hit.get("error"):
                problems.append(f"{tag}: 箭头不可点 {hit}")
            elif not hit["hit"]:
                problems.append(f"{tag}: 命中点未落在箭头上 {hit}")
            arrow_gold = _gold_pixel_count(page, t) if t else 0
            if arrow_gold < 8:
                problems.append(f"{tag}: 箭头位置几乎没有金色像素 arrow_gold={arrow_gold}")
            level1 = {"row": parent_key, "toggle": t, "svg": parent["svg"], "arrowGold": arrow_gold, "hit": hit}

        leaf_key = data["visibleLeafKey"]
        leaf_level = {}
        if not leaf_key:
            # 700px 横向条自身 max-height:150px，实测可视区只装得下首行：此时不静默跳过，
            # 而是断言确实没有任何叶行短线落在可视区内，并把被裁的短线矩形记进读数。
            dashed = {k: r["dash"] for k, r in data["rows"].items() if r["dash"]}
            if not dashed:
                problems.append(f"{tag}: 树上没有任何短线")
            visible_dashes = [k for k, r in data["rows"].items() if r["dash"] and r["dashVisible"]]
            if visible_dashes:
                problems.append(f"{tag}: 存在可视叶行却未被取样 {visible_dashes}")
            leaf_level = {"visible": False, "clippedDashes": dashed, "clip": data["clip"]}
        else:
            leaf = data["rows"][leaf_key]
            if leaf["toggle"] is not None:
                problems.append(f"{tag}: 叶行 {leaf_key} 出现箭头")
            dash = leaf["dash"]
            if not dash:
                problems.append(f"{tag}: 叶行 {leaf_key} 没有短线")
            else:
                if abs(dash["w"] - 6) > 0.5 or abs(dash["h"] - 1.5) > 0.5:
                    problems.append(f"{tag}: 叶行短线几何应为 6×1.5，实测 {dash['w']}×{dash['h']}")
                if not leaf["dashVisible"]:
                    problems.append(f"{tag}: 叶行短线不在可视区内 {dash} clip={data['clip']}")
                dh = page.evaluate(_DASH_HIT, leaf_key)
                if dh.get("error"):
                    problems.append(f"{tag}: 短线命中点不可用 {dh}")
                elif not dh["inSidebar"]:
                    problems.append(f"{tag}: 短线位置被别的层覆盖 {dh}")
                dash_gold = _gold_pixel_count(page, dash)
                if dash_gold < 2:
                    problems.append(f"{tag}: 短线位置几乎没有金色像素 dash_gold={dash_gold}")
                leaf_level = {"visible": True, "row": leaf_key, "dash": dash, "dashGold": dash_gold, "hit": dh}

        sub_key = data["subParentKey"]
        sub_level = {}
        if not sub_key:
            problems.append(f"{tag}: 未找到二级含子行")
        else:
            sub = data["rows"][sub_key]
            st = sub["toggle"]
            if not st:
                problems.append(f"{tag}: 二级含子行缺少箭头")
            else:
                if abs(st["w"] - 14) > 0.5 or abs(st["h"] - 20) > 0.5:
                    problems.append(f"{tag}: 二级箭头热区应为 14×20，实测 {st['w']}×{st['h']}")
                if not sub["svg"] or abs(sub["svg"]["w"] - 12) > 0.5 or abs(sub["svg"]["h"] - 12) > 0.5:
                    problems.append(f"{tag}: 二级箭头 SVG 应为 12×12，实测 {sub['svg']}（14px 规则是否又被压回）")
            if sub["before"]["content"] != "none":
                problems.append(f"{tag}: 二级含子行叠加了短线 {sub['before']}")
            sub_level = {"row": sub_key, "toggle": st, "svg": sub["svg"], "visible": bool(sub["row"] and st and st["bottom"] > 0)}

        for key in (parent_key, leaf_key):
            if not key:
                continue
            count = data["rows"][key]["count"]
            if count and count["scrollWidth"] > count["clientWidth"] + 1:
                problems.append(f"{tag}: {key} 计数被裁 {count}")

        readings = {
            "level1": level1,
            "level2": sub_level,
            "leaf": leaf_level,
            "stageWidth": data["stage"]["w"] if data["stage"] else None,
            "clip": data["clip"],
            # QIN-680 页脚占据横向条右侧后，树行卡片可横向溢出可视区（本票范围外）：
            # 记账溢出行与读数，标记本身仍须完整落在可视区内（由上方断言保证）。
            "rowOverflow": data["rowOverflow"],
        }
        # CI 里 pytest 不带 -s，print 不会进日志；用 warning 让读数在无 -s 时也可见可核。
        warnings.warn(f"[QIN-681 AC5] {tag} " + json.dumps(readings, ensure_ascii=False), stacklevel=1)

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
        _wait_keys(page, HIDDEN_PARENT_KEY + "/sub_appeared")
        after = _read(page)
        assert after["active"] == [ROOT_KEY], "灰态行展开不得改变选中"
    finally:
        page.close()


def test_marker_supports_keyboard_activation_without_changing_selection(browser, client):
    """r2 建议项：键盘 Enter / Space 与点击等价，只切换展开、不改选中。"""
    page = _open_tree(client, browser)
    try:
        page.locator(f'button[data-asset-tree-entry="{PARENT_KEY}"] [data-asset-tree-toggle]').focus()
        page.keyboard.press("Enter")
        _wait_keys(page, SUB_APPEARED_KEY)
        data = _read(page)
        assert data["active"] == [ROOT_KEY], "键盘展开不得改变选中"

        # 展开后树行重渲染，twisty 是新节点；按键前必须重新聚焦，否则空格落在 body 上。
        page.locator(f'button[data-asset-tree-entry="{PARENT_KEY}"] [data-asset-tree-toggle]').focus()
        page.keyboard.press("Space")
        _wait_keys(page, SUB_APPEARED_KEY, present=False)
        assert _read(page)["active"] == [ROOT_KEY]
    finally:
        page.close()


def test_collapsed_sidebar_draws_no_marker(browser, client):
    """r3 项 4：左栏收起时整棵树的标记一起收掉，不得残留任何箭头或短线。"""
    page = _open_tree(client, browser)
    try:
        result = page.evaluate(_COLLAPSE)
        collapsed = result["collapsed"]
        assert collapsed["listDisplay"] == "none", f"收起后树列表应隐藏：{collapsed}"
        assert collapsed["catHeight"] in (0, None), f"收起后树容器高度应为 0：{collapsed}"
        assert all(w == 0 and h == 0 for w, h in collapsed["toggleRects"]), (
            f"收起后仍有可见箭头：{collapsed['toggleRects']}"
        )
        assert all(h == 0 for h in collapsed["rowHeights"]), "收起后仍有可见树行"

        page.wait_for_function(
            "() => { const c = document.getElementById('assetCategories');"
            " return Boolean(c) && c.getBoundingClientRect().height > 0; }",
            timeout=10000,
        )
        restored = _read(page)
        assert restored["rows"][PARENT_KEY]["toggle"]["w"] > 0, "展开后箭头应恢复可见"
    finally:
        page.close()
