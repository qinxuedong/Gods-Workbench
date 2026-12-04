"""QIN-694（#895）资产库类型卡窄屏布局：真实外壳 + 真实 Chrome 契约。

审核 r1 阻断：``asset-manager.css`` 在 ``@media (max-width: 820px)`` 里仍让
``.registry-stat-card.primary`` 跨满整列，iframe ≤820px 时「资产总量」独占首行、
其余 12 张卡折到第二行。官方 Node 用例不加载该样式表，抓不到这处冲突。

本文件按仓库既有 TestClient + 系统 Chrome 模式打开产品资产库外壳页
（``/static/pages/assets.html``），加载真实 ``asset-manager.html`` iframe
（同时应用 asset-manager.css 与后载的 asset-vault.css）。覆盖 1920 / 1440 /
900 / 724 × 侧栏展开/收起 × dark/light：13 卡必须单排，主卡不得跨列折行；
900 展开与 724 展开/收起必须横向滚动。宽屏不得改回换行。
"""

from __future__ import annotations

from urllib.parse import urlsplit

import pytest
from fastapi.testclient import TestClient
from playwright_support import open_playwright

from gw.api.app import app

PAGE_URL = "http://testserver/static/pages/assets.html"
VAULT_MARK = "asset-manager.html"

# 长计数让固有行宽超过 900 展开与 724 的内容区，才能断言必须横滚。
FIXTURE_COUNTS = {
    "资产总量": "7,488",
    "图片": "1,024",
    "视频": "2,048",
    "音频": "512",
    "文档": "256",
    "模型": "128",
    "字体": "64",
    "画布": "32",
    "其他": "16",
}

CARD_SPECS = (
    ("资产总量", True, False),
    ("图片", False, False),
    ("视频", False, False),
    ("音频", False, False),
    ("文档", False, False),
    ("模型", False, False),
    ("字体", False, False),
    ("画布", False, False),
    ("其他", False, False),
    ("项目", False, True),
    ("剧本", False, True),
    ("提示词", False, True),
    ("LUT", False, True),
)

MUST_SCROLL = {
    (900, False),
    (724, False),
    (724, True),
}

_ENSURE_STATS_JS = """(payload) => {
  const root = document.body;
  if (!document.documentElement.classList.contains('vault-shell-embedded')) {
    document.documentElement.classList.add('vault-shell-embedded');
  }
  let shell = document.querySelector('.registry-overview-shell');
  let stats = document.querySelector('.registry-overview-stats');
  const counts = payload.counts;
  const specs = payload.specs;
  const cardHtml = specs.map(([name, primary, nav]) => {
    if (nav) {
      return '<button type="button" class="registry-stat-card is-nav" data-registry-nav="' + name + '">'
        + '<span class="registry-stat-icon"></span><span class="registry-stat-copy"><small>' + name + '</small></span></button>';
    }
    const count = counts[name] || '0';
    return '<button type="button" class="registry-stat-card' + (primary ? ' primary' : '') + '" data-registry-stat="' + name + '">'
      + '<span class="registry-stat-icon"></span><span class="registry-stat-copy"><small>' + name + '</small>'
      + '<strong>' + count + '</strong></span><em>' + (primary ? '统一资产索引' : '12%') + '</em>'
      + '<span class="registry-stat-meter" aria-hidden="true"><span></span></span></button>';
  }).join('');
  if (!shell) {
    shell = document.createElement('section');
    shell.className = 'registry-overview-shell';
    root.prepend(shell);
  }
  if (!stats) {
    stats = document.createElement('section');
    stats.className = 'registry-overview-stats';
    stats.setAttribute('aria-label', '资产统计');
    shell.prepend(stats);
  }
  if (stats.querySelectorAll('.registry-stat-card').length !== 13) {
    stats.innerHTML = cardHtml;
  } else {
    for (const card of stats.querySelectorAll('.registry-stat-card')) {
      const name = card.querySelector('small')?.textContent?.trim();
      const strong = card.querySelector('strong');
      if (strong && counts[name]) strong.textContent = counts[name];
    }
  }
  if (typeof window.syncRegistryOverviewStatsLayout === 'function') {
    window.syncRegistryOverviewStatsLayout();
  }
  return stats.querySelectorAll('.registry-stat-card').length;
}"""

_READ_JS = """() => {
  const stats = document.querySelector('.registry-overview-stats');
  const cards = [...document.querySelectorAll('.registry-overview-stats .registry-stat-card')];
  const primary = document.querySelector('.registry-overview-stats .registry-stat-card.primary');
  if (!stats || cards.length !== 13 || !primary) {
    return {error: `missing stats cards=${cards.length}`};
  }
  const statsBox = stats.getBoundingClientRect();
  const tops = cards.map((card) => Math.round(card.getBoundingClientRect().top));
  const rows = new Set(tops);
  const cs = getComputedStyle(primary);
  const primaryBox = primary.getBoundingClientRect();
  return {
    iframeWidth: Math.round(window.innerWidth),
    theme: document.documentElement.dataset.theme || null,
    vaultEmbedded: document.documentElement.classList.contains('vault-shell-embedded'),
    cardCount: cards.length,
    rowCount: rows.size,
    rowTops: [...rows],
    gridColumn: `${cs.gridColumnStart} / ${cs.gridColumnEnd}`,
    primaryWidth: Math.round(primaryBox.width * 100) / 100,
    statsWidth: Math.round(statsBox.width * 100) / 100,
    statsClientWidth: stats.clientWidth,
    statsScrollWidth: stats.scrollWidth,
    overflows: stats.scrollWidth - stats.clientWidth > 1,
    primarySpansRow: primaryBox.width >= statsBox.width - 1,
  };
}"""


def _serve(client, route):
    """把浏览器请求交给 TestClient；放行真实 asset-manager iframe。"""
    request = route.request
    parsed = urlsplit(request.url)
    if parsed.hostname != "testserver":
        route.abort()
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
    """优先用本机/CI 系统 Chrome；无系统 Chrome 时回退 Playwright 自带内核。"""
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


def _vault_frame(page):
    frame = next((item for item in page.frames if VAULT_MARK in item.url), None)
    assert frame is not None, "产品外壳未加载真实 asset-manager iframe"
    return frame


def _open_shell(client, browser, width, theme, collapsed):
    page = browser.new_page(viewport={"width": width, "height": 900})
    page.route("**/*", lambda route: _serve(client, route))
    page.goto(PAGE_URL, wait_until="domcontentloaded", timeout=60000)
    page.wait_for_function(
        "() => Boolean(document.getElementById('assetVaultFrame'))",
        timeout=30000,
    )
    page.wait_for_function(
        "() => [...document.querySelectorAll('iframe')].some((frame) => (frame.src || '').includes('asset-manager.html'))",
        timeout=30000,
    )
    page.wait_for_function(
        """() => {
          const frame = document.getElementById('assetVaultFrame');
          try {
            const doc = frame && frame.contentDocument;
            return Boolean(doc && doc.querySelector('link[href*="asset-manager.css"]') && doc.querySelector('link[href*="asset-vault.css"]'));
          } catch (error) {
            return false;
          }
        }""",
        timeout=30000,
    )
    page.evaluate("(t) => { document.documentElement.dataset.theme = t; }", theme)
    page.wait_for_function("() => Boolean(document.getElementById('assetVaultSidebar'))", timeout=15000)
    if collapsed:
        page.evaluate("() => document.getElementById('assetVaultSidebar').classList.add('is-collapsed')")
    else:
        page.evaluate("() => document.getElementById('assetVaultSidebar').classList.remove('is-collapsed')")
    page.wait_for_function(
        """(collapsed) => {
          const sidebar = document.getElementById('assetVaultSidebar');
          if (!sidebar) return false;
          const width = sidebar.getBoundingClientRect().width;
          return collapsed ? width < 8 : width >= 200;
        }""",
        arg=collapsed,
        timeout=15000,
    )
    frame = _vault_frame(page)
    frame.wait_for_load_state("domcontentloaded", timeout=30000)
    frame.wait_for_function(
        "() => document.documentElement.classList.contains('vault-shell-embedded')",
        timeout=15000,
    )
    frame.evaluate(
        """(theme) => {
          const root = document.documentElement;
          root.setAttribute('data-theme', theme);
          root.classList.toggle('theme-dark', theme === 'dark');
          root.classList.toggle('theme-light', theme === 'light');
          root.classList.toggle('studio-theme-dark', theme === 'dark');
        }""",
        theme,
    )
    frame.wait_for_function(
        "(t) => document.documentElement.dataset.theme === t",
        arg=theme,
        timeout=15000,
    )
    count = frame.evaluate(_ENSURE_STATS_JS, {"counts": FIXTURE_COUNTS, "specs": [list(item) for item in CARD_SPECS]})
    assert count == 13, f"统计卡不是 13 张: {count}"
    frame.wait_for_function(
        "() => document.querySelectorAll('.registry-overview-stats .registry-stat-card').length === 13",
        timeout=10000,
    )
    # 等侧栏与 iframe 宽度稳定后再读布局。
    page.wait_for_function(
        "() => new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(() => resolve(true))))"
    )
    return page, frame


def _read(frame):
    return frame.evaluate(_READ_JS)


@pytest.mark.parametrize("width", [1920, 1440, 900, 724])
@pytest.mark.parametrize("collapsed", [False, True], ids=["expanded", "collapsed"])
@pytest.mark.parametrize("theme", ["dark", "light"])
def test_product_shell_type_chips_single_row_no_wrap(browser, client, width, collapsed, theme):
    page = None
    try:
        page, frame = _open_shell(client, browser, width, theme, collapsed)
        data = _read(frame)
        tag = f"{theme}@{width}{'收起' if collapsed else '展开'}"
        assert not data.get("error"), f"{tag}: {data.get('error')}"
        assert data["vaultEmbedded"], f"{tag}: iframe 缺少 vault-shell-embedded"
        assert data["cardCount"] == 13, f"{tag}: 不是 13 卡 {data['cardCount']}"
        assert data["rowCount"] == 1, (
            f"{tag}: 统计卡折成 {data['rowCount']} 行 tops={data['rowTops']} "
            f"iframe={data['iframeWidth']} grid-column={data['gridColumn']}"
        )
        assert data["gridColumn"].replace(" ", "") != "1/-1", (
            f"{tag}: 主卡仍跨列 {data['gridColumn']}"
        )
        assert not data["primarySpansRow"], (
            f"{tag}: 主卡拉满首行 primary={data['primaryWidth']} stats={data['statsWidth']}"
        )
        if (width, collapsed) in MUST_SCROLL:
            assert data["overflows"], (
                f"{tag}: 窄内容区应横滚 scrollWidth={data['statsScrollWidth']} "
                f"clientWidth={data['statsClientWidth']} iframe={data['iframeWidth']}"
            )
            assert data["iframeWidth"] <= 820, (
                f"{tag}: 预期 iframe ≤820px，实际 {data['iframeWidth']}"
            )
        if width in (1920, 1440):
            assert data["iframeWidth"] > 820, (
                f"{tag}: 宽屏 iframe 不应落入 820px 跨列媒体查询，实际 {data['iframeWidth']}"
            )
    finally:
        if page is not None:
            page.close()
