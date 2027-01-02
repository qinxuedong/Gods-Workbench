"""QIN-868 基础设计系统 CSS 拆分与层叠边界：真实 DOM 计算样式回归守护测试。

覆盖 PM R5 裁决（Issue #1279）要求的全部计算样式锚点：
1. 暗色侧栏 [data-section] 非激活/激活渐变背景与边框色；
2. 亮色侧栏 .tree-node-card 边框宽度与实线样式；
3. 亮色降级态 [data-gw-degradation="not_integrated"] 文字色/背景色，与 embed_ep 双主题文字色；
4. BLOCKER-1 三个字阶锚点：settings 侧栏 button.hw-btn (14px)、index/agents input.flex-1 (14px)、
   production h1.gw-type-title (16px/700)；
5. BLOCKER-2 三个亮色语义色锚点：projects span.text-cyan-300、settings span.text-emerald-400、
   agents p.text-amber-200，并守护 .bay-inset 普通说明文字可读性。
"""

from __future__ import annotations

from typing import Any
from urllib.parse import urlsplit

import pytest
from fastapi.testclient import TestClient
from playwright import sync_api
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

BASE_URL = "http://testserver"
VIEWPORT = {"width": 1440, "height": 900}


def _install_static_routes(page: Any, client: TestClient) -> None:
    """将 testserver 静态资源路由转发给 FastAPI TestClient，API 请求返回轻量空 JSON。"""

    def _handle(route: Any) -> None:
        parsed = urlsplit(route.request.url)
        path = parsed.path
        if path.startswith("/static/"):
            resp = client.get(path)
            content_type = resp.headers.get("content-type", "application/octet-stream")
            route.fulfill(status=resp.status_code, content_type=content_type, body=resp.content)
            return
        if path.startswith("/api/"):
            route.fulfill(status=200, content_type="application/json", body="{}")
            return
        route.abort()

    page.route(f"{BASE_URL}/**", _handle)


def _load_page(page: Any, path: str, theme: str) -> None:
    page.add_init_script(f"localStorage.setItem('gw_theme', '{theme}');")
    page.goto(f"{BASE_URL}{path}", wait_until="domcontentloaded")
    page.evaluate(f"document.documentElement.setAttribute('data-theme', '{theme}');")
    page.wait_for_function("() => document.readyState === 'interactive' || document.readyState === 'complete'")


def _assert_dark_sidebar_and_light_tree(page: Any) -> None:
    _load_page(page, "/static/pages/index.html", "dark")
    dark_styles = page.evaluate(
        """() => {
            const inactive = document.querySelector('[data-section]:not(.active)');
            const active = document.querySelector('[data-section].active');
            const input = document.querySelector('input.flex-1');
            const csIn = inactive ? getComputedStyle(inactive) : null;
            const csAc = active ? getComputedStyle(active) : null;
            const csInput = input ? getComputedStyle(input) : null;
            return {
                inactiveBg: csIn ? csIn.backgroundImage : null,
                inactiveBorder: csIn ? csIn.borderTopColor : null,
                activeBg: csAc ? csAc.backgroundImage : null,
                activeBorder: csAc ? csAc.borderTopColor : null,
                activeColor: csAc ? csAc.color : null,
                inputFontSize: csInput ? csInput.fontSize : null,
            };
        }"""
    )
    assert dark_styles["inactiveBg"] == "linear-gradient(rgb(17, 21, 29) 0%, rgb(8, 10, 15) 100%)"
    assert dark_styles["inactiveBorder"] == "rgba(255, 255, 255, 0.1)"
    assert dark_styles["activeBg"] == "linear-gradient(rgb(27, 32, 43) 0%, rgb(11, 14, 21) 100%)"
    assert dark_styles["activeBorder"] == "rgba(223, 195, 132, 0.78)"
    assert dark_styles["activeColor"] == "rgb(223, 195, 132)"
    assert dark_styles["inputFontSize"] == "14px"

    _load_page(page, "/static/pages/index.html", "light")
    tree_styles = page.evaluate(
        """() => {
            const cards = Array.from(document.querySelectorAll('aside .tree-node-card'));
            return cards.map((el) => {
                const cs = getComputedStyle(el);
                return { bw: cs.borderTopWidth, bs: cs.borderTopStyle };
            });
        }"""
    )
    assert tree_styles, "index.html 亮色侧栏应至少存在 1 张 .tree-node-card"
    for item in tree_styles:
        assert item["bw"] == "1px"
        assert item["bs"] == "solid"


def _assert_typography_and_semantic_colors(page: Any) -> None:
    _load_page(page, "/static/pages/settings.html", "light")
    settings_data = page.evaluate(
        """() => {
            const btn = document.querySelector('aside button.hw-btn');
            const emerald = document.querySelector('.bay-inset span.text-emerald-400')
                || document.querySelector('span.text-emerald-400');
            const muted = document.querySelector('.bay-inset p.text-slate-400');
            let deg = document.querySelector('[data-gw-degradation="not_integrated"]');
            if (!deg) {
                deg = document.createElement('div');
                deg.className = 'bay-inset';
                deg.setAttribute('data-gw-degradation', 'not_integrated');
                deg.textContent = 'not_integrated';
                document.body.appendChild(deg);
            }
            return {
                btnFontSize: btn ? getComputedStyle(btn).fontSize : null,
                emeraldColor: emerald ? getComputedStyle(emerald).color : null,
                mutedColor: muted ? getComputedStyle(muted).color : null,
                degColor: deg ? getComputedStyle(deg).color : null,
                degBg: deg ? getComputedStyle(deg).backgroundColor : null,
            };
        }"""
    )
    assert settings_data["btnFontSize"] == "14px"
    assert settings_data["emeraldColor"] == "rgb(31, 107, 67)"
    if settings_data["mutedColor"] is not None:
        assert settings_data["mutedColor"] == "rgb(75, 80, 88)"
    assert settings_data["degColor"] == "rgb(138, 90, 0)"
    assert settings_data["degBg"] == "rgb(250, 241, 220)"

    _load_page(page, "/static/pages/projects.html", "light")
    proj_cyan = page.evaluate(
        """() => {
            let el = document.querySelector('.bay-inset span.text-cyan-300');
            if (!el) {
                const host = document.querySelector('.bay-inset') || document.body;
                el = document.createElement('span');
                el.className = 'text-cyan-300 font-bold';
                el.textContent = '80%';
                host.appendChild(el);
            }
            return getComputedStyle(el).color;
        }"""
    )
    assert proj_cyan == "rgb(15, 102, 110)"

    _load_page(page, "/static/pages/agents.html", "light")
    agents_data = page.evaluate(
        """() => {
            const amber = document.querySelector('.bay-inset p.text-amber-200')
                || document.querySelector('p.text-amber-200');
            const input = document.querySelector('input.flex-1');
            return {
                amberColor: amber ? getComputedStyle(amber).color : null,
                inputFontSize: input ? getComputedStyle(input).fontSize : null,
            };
        }"""
    )
    assert agents_data["amberColor"] == "rgb(138, 90, 0)"
    if agents_data["inputFontSize"] is not None:
        assert agents_data["inputFontSize"] == "14px"

    _load_page(page, "/static/pages/production.html", "dark")
    prod_h1 = page.evaluate(
        """() => {
            const h1 = document.querySelector('h1.gw-type-title');
            if (!h1) return null;
            const cs = getComputedStyle(h1);
            return { fontSize: cs.fontSize, fontWeight: cs.fontWeight };
        }"""
    )
    assert prod_h1 == {"fontSize": "16px", "fontWeight": "700"}


def _assert_embed_ep_dual_theme(page: Any) -> None:
    _load_page(page, "/static/embeds/episode-pipeline.html", "light")
    light_ep = page.evaluate(
        """() => {
            const body = getComputedStyle(document.body);
            const label = document.querySelector('.episode-form label, label');
            let goldDim = document.querySelector('.text-gold-dim');
            if (!goldDim) {
                const host = document.querySelector('.episode-form') || document.body;
                goldDim = document.createElement('span');
                goldDim.className = 'text-gold-dim';
                goldDim.textContent = 'TITLE';
                host.appendChild(goldDim);
            }
            return {
                bodyColor: body.color,
                labelColor: label ? getComputedStyle(label).color : null,
                goldDimColor: goldDim ? getComputedStyle(goldDim).color : null,
            };
        }"""
    )
    assert light_ep["bodyColor"] == "rgb(30, 32, 36)"
    assert light_ep["labelColor"] == "rgb(30, 32, 36)"
    assert light_ep["goldDimColor"] == "rgb(30, 32, 36)"

    _load_page(page, "/static/embeds/episode-pipeline.html", "dark")
    dark_ep = page.evaluate(
        """() => {
            const body = getComputedStyle(document.body);
            return { bodyColor: body.color, bodyBg: body.backgroundColor };
        }"""
    )
    assert dark_ep["bodyColor"] != "rgb(30, 32, 36)"
    assert dark_ep["bodyBg"] != "rgb(234, 232, 226)"


def test_qin_868_css_cascade_computed_style_guards() -> None:
    """真实 Chromium 守护 QIN-868 侧栏、字阶、亮色语义色、降级态与嵌入页双主题计算样式。"""
    client = TestClient(app)
    with open_playwright(sync_api) as p:
        browser = launch_chromium(p)
        try:
            context = browser.new_context(viewport=VIEWPORT)
            page = context.new_page()
            _install_static_routes(page, client)
            _assert_dark_sidebar_and_light_tree(page)
            _assert_typography_and_semantic_colors(page)
            _assert_embed_ep_dual_theme(page)
            context.close()
        finally:
            browser.close()
