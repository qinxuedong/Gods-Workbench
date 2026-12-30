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
  // 产品的布局函数在 ES module 作用域内，测试不直接调用；
  // 由随后的视口尺寸变化触发模块自身的 resize / ResizeObserver 重算。
  stats.style.width = '';
  return stats.querySelectorAll('.registry-stat-card').length;
}"""

_READ_JS = """() => {
  const stats = document.querySelector('.registry-overview-stats');
  const shell = document.querySelector('.registry-overview-shell');
  const cards = [...document.querySelectorAll('.registry-overview-stats .registry-stat-card')];
  const primary = document.querySelector('.registry-overview-stats .registry-stat-card.primary');
  if (!stats || !shell || cards.length !== 13 || !primary) {
    return {error: `missing stats cards=${cards.length}`};
  }
  // 与产品 syncRegistryOverviewStatsLayout 同口径量固有行宽：临时改成 max-content 后读 scrollWidth。
  const shellCS = getComputedStyle(shell);
  const pad = (parseFloat(shellCS.paddingLeft) || 0) + (parseFloat(shellCS.paddingRight) || 0);
  const available = Math.round((shell.clientWidth - pad) * 100) / 100;
  const saved = {width: stats.style.width, grid: stats.style.gridTemplateColumns, max: stats.style.maxWidth};
  stats.style.maxWidth = 'none';
  stats.style.width = 'max-content';
  stats.style.gridTemplateColumns = 'max-content repeat(12, max-content)';
  const intrinsic = Math.ceil(Number(stats.scrollWidth) || 0);
  stats.style.width = saved.width;
  stats.style.gridTemplateColumns = saved.grid;
  stats.style.maxWidth = saved.max;

  const statsBox = stats.getBoundingClientRect();
  const tops = cards.map((card) => Math.round(card.getBoundingClientRect().top));
  const rows = new Set(tops);
  const cs = getComputedStyle(primary);
  const primaryBox = primary.getBoundingClientRect();
  const clip = (el) => {
    if (!el) return null;
    const style = getComputedStyle(el);
    return {
      text: (el.textContent || '').trim(),
      client: Math.round(el.clientWidth),
      scroll: Math.round(el.scrollWidth),
      clipped: el.scrollWidth > el.clientWidth + 1,
      nowrap: style.whiteSpace === 'nowrap',
      right: Math.round(el.getBoundingClientRect().right * 100) / 100,
      left: Math.round(el.getBoundingClientRect().left * 100) / 100,
    };
  };
  const badge = primary.querySelector('em');
  const label = primary.querySelector('small');
  const overlap = badge && label
    ? Math.round((label.getBoundingClientRect().right - badge.getBoundingClientRect().left) * 100) / 100
    : null;
  const list = document.querySelector('.registry-assets-scroll');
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
    available,
    intrinsic,
    inlineWidth: stats.style.width || null,
    names: cards.map((card) => clip(card.querySelector('small'))),
    counts: cards.map((card) => clip(card.querySelector('strong'))),
    ratios: cards.map((card) => clip(card.querySelector('em'))),
    primaryBadgeLabelOverlapPx: overlap,
    statsScrollLeft: stats.scrollLeft,
    listScrollTop: list ? list.scrollTop : null,
    docScrollY: window.scrollY,
    cardWidths: cards.map((card) => Math.round(card.getBoundingClientRect().width * 100) / 100),
  };
}"""


def _expected_width_mode(available: float, intrinsic: float) -> tuple[str, float]:
    """按设计表口径由实测 A / I 推导应有的模式与行宽（gap 8px × 12 间距）。"""
    constrained = (available - 8 * 12) * 2 / 3 + 8 * 12
    if intrinsic <= constrained:
        return "constrained", constrained
    if intrinsic <= available:
        return "expanded", intrinsic
    return "scroll", available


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
        instance = launch_chromium(playwright)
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
    # 触发产品模块自身的重算：视口先加 1px 再复原，iframe 宽度变化会驱动 window resize 与
    # ResizeObserver，从而由真实 syncRegistryOverviewStatsLayout 写入行宽（不暴露测试钩子）。
    page.set_viewport_size({"width": width + 1, "height": 900})
    page.set_viewport_size({"width": width, "height": 900})
    frame.wait_for_function(
        "() => Boolean(document.querySelector('.registry-overview-stats')?.style.width)",
        timeout=15000,
    )
    # 等侧栏与 iframe 宽度稳定、且行宽写入后再读布局。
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

        available, intrinsic = data["available"], data["intrinsic"]
        mode, expected_width = _expected_width_mode(available, intrinsic)
        assert abs(data["statsWidth"] - expected_width) <= 1.5, (
            f"{tag}: 行宽与实测 A/I/T 不符 mode={mode} width={data['statsWidth']} "
            f"expected={round(expected_width, 2)} A={available} I={intrinsic} "
            f"inline={data['inlineWidth']}"
        )
        inline = data["inlineWidth"] or ""
        assert inline.endswith("px"), f"{tag}: 产品布局函数未写入行宽 inline={inline!r}"
        assert abs(float(inline[:-2]) - expected_width) <= 2, (
            f"{tag}: 产品写入行宽 {inline} 与期望 {round(expected_width, 2)} 不符"
            f"（A={available} I={intrinsic} mode={mode}）"
        )
        assert data["overflows"] == (mode == "scroll"), (
            f"{tag}: 横滚与该模式不符 mode={mode} overflows={data['overflows']} "
            f"scrollWidth={data['statsScrollWidth']} clientWidth={data['statsClientWidth']}"
        )

        # AC2：名称、计数（含「资产总量」千分位）与类型卡占比必须完整单行可见，不得省略或折行。
        for group in ("names", "counts", "ratios"):
            for item in data[group]:
                if item is None:
                    continue
                assert not item["clipped"], (
                    f"{tag}: {group} 被省略 {item['text']!r} client={item['client']} scroll={item['scroll']}"
                )
                assert item["nowrap"], f"{tag}: {group} 未单行 {item['text']!r}"
        assert data["counts"][0]["text"] == FIXTURE_COUNTS["资产总量"], (
            f"{tag}: 主卡计数丢了千分位 {data['counts'][0]['text']!r}"
        )
        overlap = data["primaryBadgeLabelOverlapPx"]
        assert overlap is not None and overlap <= 0.5, (
            f"{tag}: 主卡徽标压到「资产总量」overlap={overlap}px"
        )

        if (width, collapsed) in MUST_SCROLL:
            assert mode == "scroll", f"{tag}: 窄内容区应为横滚模式，实测 {mode}"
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


def _wheel_over(page, frame, frame_element, selector, dy):
    """把鼠标移到 iframe 内目标元素中心并派发一次垂直滚轮，返回前后读数。

    CI 偶发测试态「账号」浮层（.asset-review-layer.auth-open，全屏遮罩）在首次移除后
    被延迟渲染重新插回，滚轮全部落在遮罩上，表现为热区未横滚。这里每次移动指针前
    重新移除该测试态浮层，并用 elementFromPoint 确认落点确实在目标元素内。
    """
    def _clear_test_overlay() -> None:
        frame.evaluate(
            "() => document.querySelectorAll('.asset-review-layer').forEach((node) => node.remove())"
        )

    _clear_test_overlay()
    target = frame.evaluate(
        """(sel) => {
          const el = document.querySelector(sel);
          if (!el) return null;
          const box = el.getBoundingClientRect();
          const x = box.x + box.width / 2;
          const y = box.y + Math.min(box.height / 2, 40);
          const node = document.elementFromPoint(x, y);
          return {
            x,
            y,
            hitsTarget: Boolean(node && (node === el || el.contains(node) || node.closest(sel))),
            tag: node ? node.className || node.tagName : null,
          };
        }""",
        selector,
    )
    assert target, f"iframe 内找不到 {selector}"
    if not target["hitsTarget"]:
        # 命中测试与移除之间可能又被插回：再清一次并复测，仍被覆盖才算真失败。
        _clear_test_overlay()
        target = frame.evaluate(
            """(sel) => {
              const el = document.querySelector(sel);
              if (!el) return null;
              const box = el.getBoundingClientRect();
              const x = box.x + box.width / 2;
              const y = box.y + Math.min(box.height / 2, 40);
              const node = document.elementFromPoint(x, y);
              return {
                x,
                y,
                hitsTarget: Boolean(node && (node === el || el.contains(node) || node.closest(sel))),
                tag: node ? node.className || node.tagName : null,
              };
            }""",
            selector,
        )
    assert target and target["hitsTarget"], f"滚轮落点被别的层覆盖 {selector}: {target}"
    origin = frame_element.bounding_box()
    page.mouse.move(origin["x"] + target["x"], origin["y"] + target["y"])
    before = frame.evaluate(_WHEEL_READ_JS)
    if dy:
        page.mouse.wheel(0, dy)
    else:
        page.keyboard.down("Shift")
        page.mouse.wheel(0, 240)
        page.keyboard.up("Shift")
    frame.wait_for_function(
        "() => new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(() => resolve(true))))"
    )
    return before, frame.evaluate(_WHEEL_READ_JS)


_WHEEL_READ_JS = """() => {
  const stats = document.querySelector('.registry-overview-stats');
  const list = document.querySelector('.registry-assets-scroll');
  const card = document.querySelector('.registry-overview-stats .registry-stat-card');
  return {
    rowLeft: Math.round(stats.scrollLeft),
    rowOverflow: stats.scrollWidth > stats.clientWidth + 1,
    listTop: list ? Math.round(list.scrollTop) : null,
    docY: Math.round(window.scrollY),
    cardWidth: card ? Math.round(card.getBoundingClientRect().width * 100) / 100 : null,
    settings: localStorage.getItem('asset_registry_view_settings_v2'),
  };
}"""


@pytest.mark.parametrize(
    "width,collapsed",
    [(1920, True), (1440, False), (724, False)],
    ids=["1920收起", "1440展开", "724展开"],
)
def test_shell_wheel_scrolls_row_and_never_drags_list(browser, client, width, collapsed):
    """AC5：悬停统计条热区时垂直滚轮只横滚本排，素材列表与文档滚动都不动。

    覆盖三种宽度：必然横滚的 724 展开、以及 1920 收起 / 1440 展开两个更宽的组合
    （宽组合下是否横滚由实测 A/I 决定，两种情况都必须拦下滚轮）。
    """
    page = None
    try:
        page, frame = _open_shell(client, browser, width, "dark", collapsed)
        data = _read(frame)
        assert not data.get("error"), f"{data.get('error')}"
        # 测试态没有登录会话，产品会弹「账号」浮层（.asset-review-layer.auth-open）并带全屏
        # 遮罩；真实登录用户不会遇到。这里移除遮挡层，保证滚轮命中真实统计条热区。
        frame.evaluate(
            "() => document.querySelectorAll('.asset-review-layer').forEach((node) => node.remove())"
        )
        frame.wait_for_function(
            "() => !document.querySelector('.asset-review-layer')", timeout=10000
        )
        frame_element = next(
            el
            for el in page.query_selector_all("iframe")
            if "asset-manager.html" in (el.get_attribute("src") or "")
        )
        tag = f"{width}{'收起' if collapsed else '展开'}"

        before, after = _wheel_over(page, frame, frame_element, ".registry-overview-shell", 240)
        if before["rowOverflow"]:
            assert after["rowLeft"] > before["rowLeft"], (
                f"{tag}: 悬停热区滚轮未横滚 {before['rowLeft']} -> {after['rowLeft']}"
            )
        else:
            assert after["rowLeft"] == before["rowLeft"], (
                f"{tag}: 未溢出的排不应位移 {before['rowLeft']} -> {after['rowLeft']}"
            )
        assert after["listTop"] == before["listTop"], (
            f"{tag}: 悬停统计条时素材列表被带动 {before['listTop']} -> {after['listTop']}"
        )
        assert after["docY"] == before["docY"], (
            f"{tag}: 悬停统计条时文档滚动被带动 {before['docY']} -> {after['docY']}"
        )

        # 悬停素材列表：统计条监听不得介入（本排 scrollLeft 不变），Shift+滚轮也不得改预览存盘。
        before_list, after_list = _wheel_over(page, frame, frame_element, ".registry-assets-scroll", 240)
        assert after_list["rowLeft"] == before_list["rowLeft"], (
            f"{tag}: 悬停列表时统计条被横滚 {before_list['rowLeft']} -> {after_list['rowLeft']}"
        )
        assert after_list["settings"] == before_list["settings"], (
            f"{tag}: 悬停列表滚轮误改了预览设置"
        )
        _, after_shift = _wheel_over(page, frame, frame_element, ".registry-overview-shell", 0)
        assert after_shift["cardWidth"] == before["cardWidth"], (
            f"{tag}: Shift+悬停热区滚轮改变了卡面尺寸 {before['cardWidth']} -> {after_shift['cardWidth']}"
        )
    finally:
        if page is not None:
            page.close()
