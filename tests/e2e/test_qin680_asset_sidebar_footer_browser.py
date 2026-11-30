"""QIN-680 浏览器验收：外壳左栏页脚三入口、四宽双主题布局与治理浮层居中。

只读真实 DOM 与真实点击；不 mock 产品模块。数据源允许用 page.route 伪造，
用于覆盖 403 / 空清单 / 慢请求分支，伪造点与响应体写入矩阵 JSON。
"""

from __future__ import annotations

import json
import os
import time
from pathlib import Path

from playwright.sync_api import expect

from workflow_support import goto_ready, settings_browser

WIDTHS = (724, 900, 1440, 1920)
THEMES = ("dark", "light")
ENTRY_KEYS = ("governance", "unassigned", "settings")
# 【QIN-680 r2】AC6：悬停 title 口径为三个短词，描述性文案只在 aria-label。
ENTRY_TITLES = {"governance": "建议", "unassigned": "未归属", "settings": "资产设置"}
ENTRY_SELECTOR = "#assetSidebarVaultFooter > button"


def _artifacts_dir() -> Path:
    path = Path(os.environ.get("GW_QIN680_ARTIFACTS", ".local/qa/qin-680"))
    path.mkdir(parents=True, exist_ok=True)
    return path


def _open_shell(page, base: str, theme: str = "dark", wait_network: bool = True):
    page.add_init_script(
        "localStorage.setItem('studio_theme', %s);"
        "localStorage.setItem('canvas_theme', %s);"
        "localStorage.setItem('theme', %s);" % ((repr(theme),) * 3)
    )
    if wait_network:
        goto_ready(page, base + "/static/pages/assets.html")
    else:
        # 有请求被有意挂起时 networkidle 永不成立，只等文档与认证闸门就绪。
        page.goto(base + "/static/pages/assets.html", wait_until="domcontentloaded")
        page.wait_for_function("!window.GWAuthGate || window.GWAuthGate.loaded === true")
    page.locator("#assetSidebarVaultFooter").wait_for(state="visible", timeout=30_000)
    frame = page.frame_locator("#assetVaultFrame")
    frame.locator("#assetManagerRoot").wait_for(state="attached", timeout=40_000)
    return frame


def _entry_key_script(element: str) -> str:
    return (
        "el => el.hasAttribute('data-vault-shell-governance') ? 'governance'"
        " : el.hasAttribute('data-vault-shell-unassigned') ? 'unassigned'"
        " : el.hasAttribute('data-vault-shell-settings') ? 'settings' : 'unknown'"
    )


def _footer_snapshot(page) -> dict:
    return page.evaluate(
        """() => {
            const sidebar = document.getElementById('assetVaultSidebar');
            const footer = document.getElementById('assetSidebarVaultFooter');
            const tree = document.getElementById('assetCategories');
            const stage = document.getElementById('assetVaultStage');
            const vw = window.innerWidth, vh = window.innerHeight;
            const buttons = [...footer.querySelectorAll(':scope > button')].map(button => {
                const key = button.hasAttribute('data-vault-shell-governance') ? 'governance'
                    : button.hasAttribute('data-vault-shell-unassigned') ? 'unassigned'
                    : button.hasAttribute('data-vault-shell-settings') ? 'settings' : 'unknown';
                const rect = button.getBoundingClientRect();
                const style = getComputedStyle(button);
                const icon = button.querySelector('svg');
                const badge = button.querySelector('[data-governance-total], [data-unassigned-count]');
                const label = button.querySelector('.asset-shell-vault-footer-label');
                const cx = rect.left + rect.width / 2;
                const cy = rect.top + rect.height / 2;
                const hit = document.elementFromPoint(cx, cy);
                const iconRect = icon ? icon.getBoundingClientRect() : null;
                const badgeRect = badge ? badge.getBoundingClientRect() : null;
                const labelRect = label ? label.getBoundingClientRect() : null;
                return {
                    key,
                    visible: style.display !== 'none' && style.visibility !== 'hidden'
                        && rect.width > 0 && rect.height > 0,
                    rect: {left: rect.left, top: rect.top, right: rect.right, bottom: rect.bottom,
                        width: rect.width, height: rect.height},
                    height: rect.height,
                    flexDirection: style.flexDirection,
                    withinViewport: rect.left >= -0.5 && rect.top >= -0.5
                        && rect.right <= vw + 0.5 && rect.bottom <= vh + 0.5,
                    receivesPointer: Boolean(hit) && (hit === button || button.contains(hit)),
                    labelText: label ? label.textContent.trim() : '',
                    labelBox: labelRect ? {width: labelRect.width, height: labelRect.height} : null,
                    badgeText: badge ? badge.textContent.trim() : null,
                    iconBadgeSameRow: Boolean(iconRect && badgeRect)
                        ? Math.abs((iconRect.top + iconRect.height / 2)
                            - (badgeRect.top + badgeRect.height / 2)) <= 1.5
                        : null,
                    title: button.getAttribute('title') || '',
                    ariaLabel: button.getAttribute('aria-label') || '',
                };
            });
            const footerRect = footer.getBoundingClientRect();
            const sidebarRect = sidebar.getBoundingClientRect();
            const stageRect = stage.getBoundingClientRect();
            return {
                theme: document.documentElement.getAttribute('data-theme'),
                viewport: {width: vw, height: vh},
                order: buttons.map(item => item.key),
                buttons,
                footer: {top: footerRect.top, bottom: footerRect.bottom, height: footerRect.height},
                sidebar: {top: sidebarRect.top, bottom: sidebarRect.bottom, width: sidebarRect.width},
                treeBottom: tree ? tree.getBoundingClientRect().bottom : null,
                footerBottomGap: sidebarRect.bottom - footerRect.bottom,
                stageWidth: stageRect.width,
                footerPadding: getComputedStyle(footer).padding,
            };
        }"""
    )


def _drawer_snapshot(frame) -> dict:
    return frame.locator("body").evaluate(
        """() => {
            const host = document.querySelector('[data-governance-drawer-host]');
            const dialog = document.querySelector('[data-governance-drawer-dialog]');
            if (!host || !dialog) return {present: false};
            const hostRect = host.getBoundingClientRect();
            const rect = dialog.getBoundingClientRect();
            const style = getComputedStyle(dialog);
            return {
                present: true,
                // 外壳 iframe 可能整体缩放，rect 已是缩放后尺寸；限宽限高判据用 offset（布局）尺寸，
                // vh 基准也就取 host 的 offset 高度，即该文档的真实视口。
                host: {width: hostRect.width, height: hostRect.height,
                    offsetWidth: host.offsetWidth, offsetHeight: host.offsetHeight},
                rect: {left: rect.left, top: rect.top, right: rect.right, bottom: rect.bottom,
                    width: rect.width, height: rect.height,
                    offsetWidth: dialog.offsetWidth, offsetHeight: dialog.offsetHeight},
                centerDeltaX: Math.abs((rect.left + rect.width / 2) - hostRect.width / 2),
                centerDeltaY: Math.abs((rect.top + rect.height / 2) - hostRect.height / 2),
                padding: getComputedStyle(host).padding,
                borderRadius: style.borderRadius,
                maxWidthStyle: style.maxWidth,
                hostDisplay: getComputedStyle(host).display,
                hostAlignItems: getComputedStyle(host).alignItems,
                hostJustifyContent: getComputedStyle(host).justifyContent,
            };
        }"""
    )


def _wait_drawer_closed(frame):
    frame.locator("[data-governance-drawer-host]").wait_for(state="detached", timeout=10_000)


def _assert_drawer_geometry(drawer: dict) -> None:
    """AC7 硬判据：居中 + 限宽限高；窄屏全宽 + 限高 92vh（按 PM 确认口径）。

    断点按抽屉所在文档（内嵌 iframe）的自身视口宽度判定——媒体查询作用于该文档，
    与外层窗口宽度不一定相同；vh 基准同样取该文档视口，即 host 的布局尺寸。
    """
    host_width = drawer["host"]["offsetWidth"]
    host_height = drawer["host"]["offsetHeight"]
    panel_width = drawer["rect"]["offsetWidth"]
    panel_height = drawer["rect"]["offsetHeight"]
    assert drawer["present"], drawer
    assert drawer["hostDisplay"] == "flex", drawer
    assert drawer["centerDeltaX"] <= 2, drawer
    assert drawer["centerDeltaY"] <= 2, drawer
    assert drawer["padding"] == "24px", drawer
    assert float(drawer["borderRadius"].replace("px", "")) >= 12, drawer
    if host_width <= 680:
        usable = host_width - 48  # overlay 左右各 24px 内边距
        assert abs(panel_width - usable) <= 1.5, f"窄屏应全宽：{drawer}"
        assert abs(panel_height - host_height * 0.92) <= 2, f"窄屏限高 92vh：{drawer}"
    else:
        assert panel_width <= 760.5, drawer
        assert panel_height <= host_height * 0.86 + 1, drawer


def test_qin680_footer_real_dom_behavior(monkeypatch, tmp_path: Path):
    """AC1/AC2/AC3/AC6/AC7：真实外壳 + iframe 中验证落点、顶栏、点击与浮层居中。"""
    with settings_browser(monkeypatch, tmp_path) as (page, base, errors, _):
        # AC3 前置：首屏不得请求建议清单（QIN-675 合同）。监听必须在导航前注册。
        suggestions_requests = []
        page.on(
            "request",
            lambda request: suggestions_requests.append(request.url)
            if "/api/asset-registry/governance/suggestions" in request.url
            else None,
        )
        frame = _open_shell(page, base)

        page.locator("#assetSidebarVaultFooter [data-vault-shell-unassigned]").wait_for(
            state="visible", timeout=20_000
        )
        snapshot = _footer_snapshot(page)
        assert snapshot["order"] == list(ENTRY_KEYS), snapshot
        assert snapshot["theme"] == "dark", snapshot

        for button in snapshot["buttons"]:
            assert button["visible"], button
            assert button["withinViewport"], f"{button['key']} 溢出视口：{button}"
            assert button["receivesPointer"], f"{button['key']} 中心点未命中：{button}"
            assert abs(button["height"] - 32) <= 0.5, f"{button['key']} 高度非 32px：{button}"
            assert button["flexDirection"] == "row", button
            assert button["labelText"] in {"建议", "未归属", "资产设置"}, button
            assert button["labelBox"]["width"] <= 1.5, f"可见文案未隐藏：{button}"
            # 【QIN-680 r2】AC6：悬停 title 必须是「建议 / 未归属 / 资产设置」短词。
            assert button["title"] == ENTRY_TITLES[button["key"]], f"{button['key']} title 口径不符：{button}"
            if button["key"] == "governance":
                assert button["iconBadgeSameRow"] is True, button
                assert button["badgeText"] == "—", f"首屏角标应保持未加载态：{button}"
                assert button["ariaLabel"] == "打开治理建议", button
            else:
                assert button["ariaLabel"], button

        # AC1：页脚在目录树下方、贴侧栏底部。
        assert snapshot["treeBottom"] is None or snapshot["treeBottom"] <= snapshot["footer"]["top"] + 1, snapshot
        assert abs(snapshot["footerBottomGap"]) <= 1.5, snapshot
        assert snapshot["footerPadding"] == "8px 8px 18px", snapshot

        # AC2：iframe 内顶栏不再有这三颗入口。
        topbar = frame.locator(".registry-toolbar")
        expect(topbar).to_be_visible()
        assert frame.locator(".registry-toolbar [data-governance-open]").count() == 0
        assert frame.locator("[data-governance-open]").count() == 0
        assert frame.locator(".registry-toolbar [data-vault-shell-unassigned]").count() == 0
        assert frame.locator(".registry-toolbar [data-vault-shell-settings]").count() == 0

        # 首屏不请求建议清单。
        assert suggestions_requests == [], suggestions_requests

        # AC3 + AC7：点击「建议」打开居中浮层。
        page.locator("#assetSidebarVaultFooter [data-vault-shell-governance]").click()
        dialog = frame.locator("[data-governance-drawer-dialog]")
        expect(dialog).to_be_visible(timeout=15_000)
        assert suggestions_requests, "打开抽屉后应请求建议清单"
        drawer = _drawer_snapshot(frame)
        _assert_drawer_geometry(drawer)
        assert page.locator("#assetSidebarVaultFooter [data-vault-shell-governance]").get_attribute(
            "aria-expanded"
        ) == "true"

        # AC5：关闭按钮仍关闭。
        frame.locator("[data-governance-drawer-close]").click()
        _wait_drawer_closed(frame)
        assert page.locator("#assetSidebarVaultFooter [data-vault-shell-governance]").get_attribute(
            "aria-expanded"
        ) == "false"

        # AC5：遮罩点击仍关闭。
        page.locator("#assetSidebarVaultFooter [data-vault-shell-governance]").click()
        expect(dialog).to_be_visible(timeout=15_000)
        frame.locator("[data-governance-drawer-host]").click(position={"x": 4, "y": 4})
        _wait_drawer_closed(frame)

        # AC5：ESC 仍关闭。焦点须先落在抽屉内（真实用户路径）：
        # 对 iframe 的 body 直接 press 会把焦点踢出 iframe，键盘事件会落到外壳页，测不到本行为。
        page.locator("#assetSidebarVaultFooter [data-vault-shell-governance]").click()
        expect(dialog).to_be_visible(timeout=15_000)
        frame.locator("[data-governance-drawer-close]").focus()
        page.keyboard.press("Escape")
        _wait_drawer_closed(frame)

        # AC3：点击「未归属」打开现有弹窗；关闭按钮仍生效（QIN-678 合同不在此改动）。
        page.locator("#assetSidebarVaultFooter [data-vault-shell-unassigned]").click()
        inbox = page.locator("#unassignedInboxDialog")
        expect(inbox).to_be_visible(timeout=15_000)
        page.locator("#unassignedInboxDialog [data-close-inbox]").click()
        page.locator("#unassignedInboxDialog").wait_for(state="detached", timeout=10_000)

        # AC5：遮罩点击仍关闭。
        page.locator("#assetSidebarVaultFooter [data-vault-shell-unassigned]").click()
        expect(inbox).to_be_visible(timeout=15_000)
        page.locator("#unassignedInboxDialog").click(position={"x": 4, "y": 4})
        page.locator("#unassignedInboxDialog").wait_for(state="detached", timeout=10_000)

        # AC3：点击「资产设置」仍打开现有设置。
        page.locator("#assetSidebarVaultFooter [data-vault-shell-settings]").click()
        settings_opened = frame.locator("#assetManagerRoot").evaluate(
            """root => ({
                className: root.className,
                hasSettingsPanel: Boolean(document.querySelector(
                    '[data-storage-settings-panel], [data-asset-settings-panel], .storage-settings-panel'
                )),
                dialogs: [...document.querySelectorAll('[role="dialog"]')]
                    .filter(node => node.offsetParent !== null).length
            })"""
        )
        assert settings_opened["hasSettingsPanel"] or settings_opened["dialogs"] > 0 or "settings" in settings_opened[
            "className"
        ], settings_opened

        assert errors == [], errors


SUGGESTIONS_URL = "**/api/asset-registry/governance/suggestions"
UNASSIGNED_URL = "**/api/assets/unassigned*"


def _new_page(context):
    page = context.new_page()
    errors = []
    page.on("pageerror", lambda error: errors.append(str(error)))
    return page, errors


def _badge(page):
    return page.locator(
        "#assetSidebarVaultFooter [data-vault-shell-governance] [data-governance-total]"
    )


def _governance_entry(page):
    return page.locator("#assetSidebarVaultFooter [data-vault-shell-governance]")


def _wait_until(predicate, page, timeout_ms: int = 15_000) -> None:
    deadline = time.monotonic() + timeout_ms / 1000
    while time.monotonic() < deadline:
        if predicate():
            return
        page.wait_for_timeout(50)
    raise AssertionError("等待条件超时")


def _suggestions_body(count: int) -> str:
    items = [{"asset_id": f"asset-{index}"} for index in range(count)]
    return json.dumps({"revision": 1, "suggestions": {"naming": items}})


def test_qin680_footer_badge_states(monkeypatch, tmp_path: Path):
    """AC3 关键分支：角标 —/…/数字/0/!、403 仍可见、慢请求不提前标成功、未归属失败可见。"""
    with settings_browser(monkeypatch, tmp_path) as (page, base, errors, _):
        context = page.context

        # A. 建议清单成功：打开前 —，请求挂起时 …，延迟 1500ms 后为数字，重开不重复请求。
        page_a, errors_a = _new_page(context)
        pending = []
        page_a.route(SUGGESTIONS_URL, lambda route: pending.append(route))
        frame_a = _open_shell(page_a, base)
        page_a.locator("#assetSidebarVaultFooter [data-vault-shell-unassigned]").wait_for(
            state="visible", timeout=20_000
        )
        expect(_badge(page_a)).to_have_text("—")
        assert pending == [], "首屏不得请求建议清单"
        _governance_entry(page_a).click()
        expect(_badge(page_a)).to_have_text("…", timeout=5_000)
        assert len(pending) == 1, pending
        page_a.wait_for_timeout(1500)
        assert _badge(page_a).inner_text() == "…", "1500ms 内不得提前标成功"
        pending[0].fulfill(
            status=200, content_type="application/json", body=_suggestions_body(2)
        )
        expect(_badge(page_a)).to_have_text("2", timeout=10_000)
        assert "待处理 2 条" in (_governance_entry(page_a).get_attribute("aria-label") or "")
        frame_a.locator("[data-governance-drawer-close]").click()
        _wait_drawer_closed(frame_a)
        _governance_entry(page_a).click()
        expect(_badge(page_a)).to_have_text("2", timeout=5_000)
        assert len(pending) == 1, "已成功的建议清单重开抽屉不应重复请求"
        frame_a.locator("[data-governance-drawer-close]").click()
        _wait_drawer_closed(frame_a)
        assert errors_a == [], errors_a

        # B. 403：入口仍可见、角标 !、提示需要治理权限、抽屉内错误态。
        page_b, errors_b = _new_page(context)
        page_b.route(
            SUGGESTIONS_URL,
            lambda route: route.fulfill(
                status=403,
                content_type="application/json",
                body=json.dumps({"detail": {"message": "需要治理权限", "code": "FORBIDDEN"}}),
            ),
        )
        frame_b = _open_shell(page_b, base)
        expect(_governance_entry(page_b)).to_be_visible()
        _governance_entry(page_b).click()
        expect(_badge(page_b)).to_have_text("!", timeout=10_000)
        expect(_governance_entry(page_b)).to_be_visible()
        assert "需要治理权限" in (_governance_entry(page_b).get_attribute("aria-label") or "")
        dialog_b = frame_b.locator("[data-governance-drawer-dialog]")
        expect(dialog_b).to_be_visible(timeout=10_000)
        expect(dialog_b).to_contain_text("治理权限")
        frame_b.locator("[data-governance-drawer-close]").click()
        _wait_drawer_closed(frame_b)
        assert errors_b == [], errors_b

        # C. 成功但 0 条：角标显示 0，而不是 —。
        page_c, errors_c = _new_page(context)
        page_c.route(
            SUGGESTIONS_URL,
            lambda route: route.fulfill(
                status=200,
                content_type="application/json",
                body=json.dumps({"revision": 1, "suggestions": {}}),
            ),
        )
        _open_shell(page_c, base)
        _governance_entry(page_c).click()
        expect(_badge(page_c)).to_have_text("0", timeout=10_000)
        assert errors_c == [], errors_c

        # D. 未归属 403：入口隐藏。
        page_d, errors_d = _new_page(context)
        handled_d = []

        def _forbid_unassigned(route):
            handled_d.append(True)
            route.fulfill(
                status=403,
                content_type="application/json",
                body=json.dumps({"detail": {"message": "无权限", "code": "FORBIDDEN"}}),
            )

        page_d.route(UNASSIGNED_URL, _forbid_unassigned)
        _open_shell(page_d, base)
        _wait_until(lambda: handled_d, page_d)
        page_d.wait_for_timeout(200)
        expect(page_d.locator("#assetSidebarVaultFooter [data-vault-shell-unassigned]")).to_be_hidden()
        assert errors_d == [], errors_d

        # E. 未归属 500：入口仍可见、失败提示可见、状态标记为 error。
        page_e, errors_e = _new_page(context)
        handled_e = []

        def _fail_unassigned(route):
            handled_e.append(True)
            route.fulfill(
                status=500,
                content_type="application/json",
                body=json.dumps({"detail": {"message": "服务暂时不可用", "code": "INTERNAL"}}),
            )

        page_e.route(UNASSIGNED_URL, _fail_unassigned)
        _open_shell(page_e, base)
        entry_e = page_e.locator("#assetSidebarVaultFooter [data-vault-shell-unassigned]")
        expect(entry_e).to_be_visible(timeout=20_000)
        _wait_until(lambda: handled_e, page_e)
        expect(entry_e).to_have_attribute("data-unassigned-load-state", "error", timeout=10_000)
        status_e = page_e.locator("#unassignedInboxEntryStatus")
        expect(status_e).to_be_visible(timeout=10_000)
        assert "无法读取" in status_e.inner_text()
        assert errors_e == [], errors_e

        # F. 未归属 5000ms 延迟：完成前入口保持隐藏（不提前标成功），完成后显示 0。
        page_f, errors_f = _new_page(context)
        pending_unassigned = []
        page_f.route(UNASSIGNED_URL, lambda route: pending_unassigned.append(route))
        _open_shell(page_f, base, wait_network=False)
        entry_f = page_f.locator("#assetSidebarVaultFooter [data-vault-shell-unassigned]")
        _wait_until(lambda: pending_unassigned, page_f)
        expect(entry_f).to_be_hidden()
        page_f.wait_for_timeout(5000)
        expect(entry_f).to_be_hidden()
        pending_unassigned[0].fulfill(
            status=200,
            content_type="application/json",
            body=json.dumps({"assets": [], "revision": 1, "total": 0}),
        )
        expect(entry_f).to_be_visible(timeout=10_000)
        expect(entry_f.locator("[data-unassigned-count]")).to_have_text("0", timeout=10_000)
        assert errors_f == [], errors_f


def test_qin680_independent_page_keeps_topbar_entry(monkeypatch, tmp_path: Path):
    """AC2 反向：独立（非嵌入）资产库页仍保留顶栏「建议」入口，且打开的是同一居中浮层。"""
    with settings_browser(monkeypatch, tmp_path) as (page, base, errors, _):
        page.route(
            SUGGESTIONS_URL,
            lambda route: route.fulfill(
                status=200,
                content_type="application/json",
                body=json.dumps({"revision": 1, "suggestions": {"naming": [{"asset_id": "a1"}]}}),
            ),
        )
        goto_ready(page, base + "/static/embeds/asset-manager.html")
        page.locator("#assetManagerRoot").wait_for(state="attached", timeout=40_000)
        entry = page.locator(".registry-toolbar [data-governance-open]")
        expect(entry).to_be_visible(timeout=20_000)
        assert page.locator("#assetSidebarVaultFooter").count() == 0, "独立页不应出现外壳页脚"
        entry.click()
        dialog = page.locator("[data-governance-drawer-dialog]")
        expect(dialog).to_be_visible(timeout=15_000)
        drawer = _drawer_snapshot(page)
        assert drawer["present"], drawer
        assert drawer["centerDeltaX"] <= 2, drawer
        assert drawer["centerDeltaY"] <= 2, drawer
        assert drawer["rect"]["width"] <= 760.5, drawer
        expect(page.locator(".registry-toolbar [data-governance-total]")).to_have_text("1", timeout=10_000)
        page.locator("[data-governance-drawer-close]").click()
        _wait_drawer_closed(page)
        assert errors == [], errors


def test_qin680_footer_layout_matrix(monkeypatch, tmp_path: Path):
    """AC4：724/900/1440/1920 × dark/light 真实布局矩阵；任一格失败即失败。"""
    artifacts = _artifacts_dir()
    rows = []
    with settings_browser(monkeypatch, tmp_path) as (page, base, errors, _):
        for theme in THEMES:
            for width in WIDTHS:
                page.set_viewport_size({"width": width, "height": 900})
                frame = _open_shell(page, base, theme=theme)
                page.locator("#assetSidebarVaultFooter [data-vault-shell-unassigned]").wait_for(
                    state="visible", timeout=20_000
                )
                snapshot = _footer_snapshot(page)
                shot = artifacts / f"footer-{width}-{theme}.png"
                page.screenshot(path=str(shot), full_page=False)
                row = {
                    "width": width,
                    "theme": theme,
                    "actualTheme": snapshot["theme"],
                    "order": snapshot["order"],
                    "stageWidth": snapshot["stageWidth"],
                    "sidebarWidth": snapshot["sidebar"]["width"],
                    "footerBottomGap": snapshot["footerBottomGap"],
                    "entries": snapshot["buttons"],
                    "screenshot": shot.name,
                }
                # 【QIN-680 r2】AC7：该格打开治理抽屉，量居中与限宽限高并截图留证。
                page.locator("#assetSidebarVaultFooter [data-vault-shell-governance]").click()
                expect(frame.locator("[data-governance-drawer-dialog]")).to_be_visible(timeout=20_000)
                drawer = _drawer_snapshot(frame)
                drawer["screenshot"] = f"drawer-{width}-{theme}.png"
                page.screenshot(path=str(artifacts / drawer["screenshot"]), full_page=False)
                row["drawer"] = drawer
                _assert_drawer_geometry(drawer)
                frame.locator("[data-governance-drawer-close]").click()
                _wait_drawer_closed(frame)
                rows.append(row)
                assert row["actualTheme"] == theme, row
                assert snapshot["order"] == list(ENTRY_KEYS), row
                assert snapshot["stageWidth"] > 0, row
                assert snapshot["sidebar"]["width"] > 0, row
                for button in snapshot["buttons"]:
                    assert button["visible"], f"{width}/{theme} {button['key']} 不可见：{button}"
                    assert button["withinViewport"], f"{width}/{theme} {button['key']} 溢出：{button}"
                    assert button["receivesPointer"], f"{width}/{theme} {button['key']} 不可点：{button}"
                    assert abs(button["height"] - 32) <= 0.5, f"{width}/{theme} {button['key']} 高度：{button}"
                tops = [button["rect"]["top"] for button in snapshot["buttons"]]
                lefts = [button["rect"]["left"] for button in snapshot["buttons"]]
                assert max(tops) - min(tops) <= 1.5, f"{width}/{theme} 入口不在同一行：{tops}"
                assert lefts == sorted(lefts), f"{width}/{theme} 顺序错：{lefts}"
                assert frame.locator(".registry-toolbar [data-governance-open]").count() == 0

        # 700px 及以下：左栏转横向条，顺序仍为从左到右。
        page.set_viewport_size({"width": 500, "height": 900})
        frame = _open_shell(page, base, theme="dark")
        page.locator("#assetSidebarVaultFooter [data-vault-shell-unassigned]").wait_for(
            state="visible", timeout=20_000
        )
        narrow = _footer_snapshot(page)
        page.screenshot(path=str(artifacts / "footer-500-dark.png"), full_page=False)
        # 【QIN-680 r2】AC7 窄屏档：≤680px 打开抽屉应为全宽、限高 92vh。
        page.locator("#assetSidebarVaultFooter [data-vault-shell-governance]").click()
        expect(frame.locator("[data-governance-drawer-dialog]")).to_be_visible(timeout=20_000)
        narrow_drawer = _drawer_snapshot(frame)
        narrow_drawer["screenshot"] = "drawer-500-dark.png"
        page.screenshot(path=str(artifacts / "drawer-500-dark.png"), full_page=False)
        _assert_drawer_geometry(narrow_drawer)
        frame.locator("[data-governance-drawer-close]").click()
        _wait_drawer_closed(frame)
        rows.append(
            {
                "width": 500,
                "theme": "dark",
                "order": narrow["order"],
                "stageWidth": narrow["stageWidth"],
                "entries": narrow["buttons"],
                "drawer": narrow_drawer,
                "screenshot": "footer-500-dark.png",
            }
        )
        assert narrow["order"] == list(ENTRY_KEYS), narrow
        assert narrow["stageWidth"] > 0, narrow
        tops = [button["rect"]["top"] for button in narrow["buttons"]]
        lefts = [button["rect"]["left"] for button in narrow["buttons"]]
        assert max(tops) - min(tops) <= 1.5, narrow
        assert lefts == sorted(lefts), narrow
        for button in narrow["buttons"]:
            assert button["withinViewport"], button
            assert button["receivesPointer"], button

        # AC4：收起后入口随侧栏隐藏，展开后恢复。
        page.set_viewport_size({"width": 1440, "height": 900})
        page.locator("#assetSidebarToggle").click()
        expect(page.locator("#assetSidebarVaultFooter")).to_be_hidden(timeout=10_000)
        page.locator("#assetSidebarToggle").click()
        expect(page.locator("#assetSidebarVaultFooter")).to_be_visible(timeout=10_000)
        restored = _footer_snapshot(page)
        assert restored["order"] == list(ENTRY_KEYS), restored

        assert errors == [], errors

    payload = {
        "generatedAt": time.strftime("%Y-%m-%dT%H:%M:%S%z"),
        "widths": list(WIDTHS) + [500],
        "themes": list(THEMES),
        "rows": rows,
    }
    (artifacts / "matrix.json").write_text(
        json.dumps(payload, ensure_ascii=False, indent=2), encoding="utf-8"
    )
