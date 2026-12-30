# SPDX-License-Identifier: FSL-1.1-Apache-2.0
"""QIN-771 全站下拉菜单统一为图2「分组」自绘列表标准（GW-UI-SEL-01）窄测。

覆盖：
- AC1 全量接入与动态 select 自动增强（主页面 + 6 个 embed + MutationObserver）
- AC2 弹层计算样式对齐图2（10px 圆角、深灰渐变、金色描边、淡金选中态、无系统蓝、不弹原生 select）
- AC3 原生 value / input / change / select_option / innerHTML 重建 / disabled / optgroup 兼容
- AC4 键盘导航、aria-activedescendant、Escape 焦点返还与全局快捷键隔离
- AC5 FloatingDismissal 模态弹窗内不误关外层弹窗、外部点击不穿透、失焦关闭；无 FD 页面兜底
- AC6 浅色主题与减少动效、既有 registry-select 不回退、QIN-631 契约共存
- AC7/AC8 设计标准文档落盘与本票准入分片登记完整
"""

from __future__ import annotations

import json
import subprocess
from pathlib import Path

import pytest

REPO_ROOT = Path(__file__).resolve().parents[3]
ISSUE_NUMBER = 1089

COMPONENT_CSS = "/static/css/components/gw-native-select.css"
COMPONENT_JS = "/static/js/core/gw-native-select.js"

MAIN_PAGES_WITH_SELECTS = [
    "agents.html",
    "assets.html",
    "collab.html",
    "index.html",
    "production.html",
    "projects.html",
    "settings.html",
    "storyboard.html",
    "workflow.html",
]

EMBED_PAGES = [
    "api-settings.html",
    "asset-manager.html",
    "canvas-list.html",
    "episode-pipeline.html",
    "governance.html",
    "task-center.html",
]

EXPECTED_CHANGED_FILES = {
    "docs/design/DESIGN-SYSTEM-GUIDE.md",
    "tests/contracts/projects/test_qin_771_dropdown_menu_standard.py",
    f"tests/hygiene/fixtures/admissions/issue-{ISSUE_NUMBER}.json",
    "tests/hygiene/fixtures/cleanroom_admission_metadata.json",
    "tests/hygiene/test_cleanroom_hygiene.py",
    "web/css/components/gw-native-select.css",
    *(f"web/embeds/{name}" for name in EMBED_PAGES),
    "web/js/core/floating-dismissal.js",
    "web/js/core/gw-native-select.js",
    "web/js/modules/shortcuts.js",
    "web/pages/workshop.html",
    *(f"web/pages/{name}" for name in MAIN_PAGES_WITH_SELECTS if name not in {"agents.html", "production.html", "projects.html", "settings.html"}),
}


def test_html_entrypoints_load_shared_dropdown_assets_and_direct_body_script():
    """AC1：承载下拉的页面与全部 embed 均引入公共 CSS/JS，body 直接子级 script 兼容路由壳。"""
    for name in MAIN_PAGES_WITH_SELECTS:
        html = (REPO_ROOT / "web/pages" / name).read_text(encoding="utf-8")
        assert COMPONENT_CSS in html, f"{name} 未引入 gw-native-select.css"
        assert COMPONENT_JS in html, f"{name} 未引入 gw-native-select.js"
        script_tag = f'<script src="{COMPONENT_JS}"></script>'
        assert f'<script src="{COMPONENT_JS}"></script>' in html
        # 既有 4 页原本已在 body 中部加载；本次补齐的 6 页统一放在 </body> 前的直接子级
        assert html.count(script_tag) == 1, f"{name} 重复引入 gw-native-select.js"

    for name in EMBED_PAGES:
        html = (REPO_ROOT / "web/embeds" / name).read_text(encoding="utf-8")
        assert COMPONENT_CSS in html, f"embed/{name} 未引入 gw-native-select.css"
        assert COMPONENT_JS in html, f"embed/{name} 未引入 gw-native-select.js"


def test_design_standard_documented_and_hotspot_isolated():
    """AC7/AC8：GW-UI-SEL-01 写入设计规范；快捷键/浮层排除规则齐备；不越界改热点文件。"""
    guide = (REPO_ROOT / "docs/design/DESIGN-SYSTEM-GUIDE.md").read_text(encoding="utf-8")
    assert "GW-UI-SEL-01" in guide
    assert "下拉菜单统一标准" in guide
    assert "border-radius: 10px" in guide
    assert "role=\"listbox\"" in guide
    assert "系统原生下拉" in guide or "原生系统下拉" in guide

    fd_src = (REPO_ROOT / "web/js/core/floating-dismissal.js").read_text(encoding="utf-8")
    assert 'select:not([disabled]):not([data-gw-enhanced="true"])' in fd_src

    shortcuts_src = (REPO_ROOT / "web/js/modules/shortcuts.js").read_text(encoding="utf-8")
    assert '[role="combobox"]' in shortcuts_src
    assert ".gw-select-menu" in shortcuts_src

    # 不与在途 QIN-759（PR #1087）争抢 node-files.txt / projects.html / qin-631 测试文件
    assert "tests/frontend/node-files.txt" not in EXPECTED_CHANGED_FILES
    assert "web/pages/projects.html" not in EXPECTED_CHANGED_FILES
    assert "tests/frontend/qin-631-native-select-pilot.test.mjs" not in EXPECTED_CHANGED_FILES

    node_check = subprocess.run(  # noqa: S603  # 测试以参数列表调用本地隔离进程，不启用 shell
        ["node", "--check", str(REPO_ROOT / "web/js/core/gw-native-select.js")],  # noqa: S607  # 测试调用系统 PATH 中的受控命令行工具
        capture_output=True,
        text=True,
        check=False,
    )
    assert node_check.returncode == 0, node_check.stderr


def test_admission_shard_covers_exact_change_set():
    """AC8：本票分片 files 精确等于变更集，基础账本 admitted_files 总数不膨胀。"""
    shard_path = REPO_ROOT / f"tests/hygiene/fixtures/admissions/issue-{ISSUE_NUMBER}.json"
    shard = json.loads(shard_path.read_text(encoding="utf-8"))
    assert shard["schema"] == "gw.cleanroom-admission-shard/v1"
    assert shard["issue"] == ISSUE_NUMBER
    assert set(shard["files"]) == EXPECTED_CHANGED_FILES
    assert len(shard["files"]) == len(EXPECTED_CHANGED_FILES)

    base_meta = json.loads(
        (REPO_ROOT / "tests/hygiene/fixtures/cleanroom_admission_metadata.json").read_text(encoding="utf-8")
    )
    guide_entries = [
        e for e in base_meta["admitted_files"] if e["path"] == "docs/design/DESIGN-SYSTEM-GUIDE.md"
    ]
    assert len(guide_entries) == 1
    assert len(base_meta["admitted_files"]) == 107, "除哈希同步外不得增删基础账本 admitted_files 条目"
    import hashlib

    guide_bytes = (REPO_ROOT / "docs/design/DESIGN-SYSTEM-GUIDE.md").read_bytes().replace(b"\r\n", b"\n").replace(b"\r", b"\n")
    assert guide_entries[0]["sha256"] == hashlib.sha256(guide_bytes).hexdigest()


def _launch_chromium_or_skip(playwright):
    try:
        return playwright.chromium.launch()
    except Exception as exc:  # pragma: no cover - 本机/CI 浏览器未预装时跳过浏览器子用例
        pytest.skip(f"Chromium 不可用，跳过浏览器计算样式验证: {exc}")


def test_browser_dropdown_unified_to_group_style_and_compatible(tmp_path):
    """AC1～AC6：真实 Chromium 中验证自绘下拉视觉、交互、兼容、模态安全与动态增强。"""
    sync_playwright = pytest.importorskip("playwright.sync_api").sync_playwright

    css_text = (REPO_ROOT / "web/css/components/gw-native-select.css").read_text(encoding="utf-8")
    js_text = (REPO_ROOT / "web/js/core/gw-native-select.js").read_text(encoding="utf-8")
    fd_text = (REPO_ROOT / "web/js/core/floating-dismissal.js").read_text(encoding="utf-8")
    shortcuts_text = (REPO_ROOT / "web/js/modules/shortcuts.js").read_text(encoding="utf-8")
    tokens_text = (REPO_ROOT / "web/css/base/hardware-tokens.css").read_text(encoding="utf-8")

    harness_html = f"""<!doctype html>
<html lang="zh-CN" data-theme="dark">
<head>
<meta charset="utf-8">
<style>{tokens_text}</style>
<style>
  body {{ background: rgb(7 8 11); color: var(--gw-text); margin: 24px; font-family: sans-serif; }}
  .panel {{ width: 480px; padding: 20px; background: #10131a; border: 1px solid #252a35; border-radius: 10px; }}
  .hw-modal-backdrop {{ position: fixed; inset: 0; background: rgba(0,0,0,.45); z-index: 100; }}
  .hw-modal-dialog {{ position: relative; width: 520px; margin: 40px auto; padding: 20px; background: #10131a; border: 1px solid #2a2f3a; border-radius: 10px; }}
</style>
<style>{css_text}</style>
</head>
<body class="gw-signal">
<div class="panel">
  <div style="margin-bottom:12px;font-size:12px;color:#c9b998">生成逻辑模式 (INGEST MODE)</div>
  <select id="ingestMode" class="w-full appearance-none bg-[#090a0d] text-neutral-200 rounded border border-white/5" data-script-mode aria-label="选择生成逻辑模式">
    <option value="planning" selected>剧情描述生成剧本</option>
    <option value="continuity">图片生成连续性剧本</option>
    <option value="optimize">剧本优化重生系统</option>
  </select>
</div>
<button type="button" id="afterSelectBtn">后置按钮</button>

<div class="hw-modal-backdrop" id="outerModal" data-floating-surface="outer-modal" data-floating-open-class="open" style="display:none">
  <div class="hw-modal-dialog">
    <label for="modalSel">弹窗内选择</label>
    <select id="modalSel">
      <option value="a">选项 Alpha</option>
      <option value="b">选项 Beta</option>
      <option value="c">选项 Gamma</option>
    </select>
    <button type="button" id="underBtn">底层业务按钮</button>
  </div>
</div>

<div id="dynHost"></div>
<select id="groupedSel" aria-label="协议接口">
  <optgroup label="常用接口"><option value="openai">OpenAI 兼容</option><option value="json">OpenAI JSON</option></optgroup>
  <optgroup label="特殊接口"><option value="special">特殊渠道接口</option></optgroup>
</select>
<select id="disabledSel" disabled><option value="x">禁用项</option></select>
<div class="flex items-center justify-between">
  <div><strong class="block">默认启动页</strong><p>关闭「恢复上次页面」后生效</p></div>
  <select id="axDefaultPage"><option value="index" selected>首页 · 控制台</option><option value="projects">项目中心</option></select>
</div>
<div class="flex items-center justify-between">
  <div><strong class="block">团队可见范围</strong><p>新建审阅流与评审任务的默认可见性</p></div>
  <select id="axTeamVisibility"><option value="team" selected>团队成员 (全组公开)</option><option value="private">仅自己</option></select>
</div>
<div><label class="block">项目类型</label><select id="axProjectType"><option value="film" selected>院线长片 (Film)</option><option value="series">连续短剧</option></select></div>
<div><span id="axLangLabel">字幕语言</span><select id="axLabelledBy" aria-labelledby="axLangLabel"><option value="zh" selected>简体中文</option></select></div>
<div><label for="axForSel">审阅模式</label><select id="axForSel"><option value="auto" selected>自动审阅</option></select></div>

<script>{fd_text}</script>
<script>{shortcuts_text}</script>
<script>{js_text}</script>
<script>if (window.GWShortcuts && window.GWShortcuts.bind) window.GWShortcuts.bind();</script>
<script>
window.changeCounts = {{ ingest: 0, modal: 0, dyn: 0 }};
window.underBtnClicks = 0;
document.getElementById('ingestMode').addEventListener('change', () => window.changeCounts.ingest++);
document.getElementById('modalSel').addEventListener('change', () => window.changeCounts.modal++);
document.getElementById('underBtn').addEventListener('click', () => window.underBtnClicks++);
window.openModal = () => {{
  const m = document.getElementById('outerModal');
  m.style.display = 'block';
  m.classList.add('open');
  window.FloatingDismissal.scan();
}};
window.closeModal = () => {{
  const m = document.getElementById('outerModal');
  m.style.display = 'none';
  m.classList.remove('open');
  window.FloatingDismissal.closeAll();
}};
window._registerFdModal = () => {{
  const m = document.getElementById('outerModal');
  window.FloatingDismissal.register(m, {{
    kind: 'modal',
    content: '.hw-modal-dialog',
    isOpen: () => m.style.display !== 'none',
    close: () => {{ window.closeModal(); return true; }}
  }});
}};
window._registerFdModal();
</script>
</body>
</html>"""

    with sync_playwright() as p:
        browser = _launch_chromium_or_skip(p)
        try:
            page = browser.new_page(viewport={"width": 1280, "height": 900})
            page.set_content(harness_html, wait_until="load")
            page.wait_for_selector(".gw-select-shell > .gw-select-trigger")

            # AC1：静态全部单选 select 均被增强，disabled 同步
            counts = page.evaluate("({total: document.querySelectorAll('select').length, enhanced: document.querySelectorAll('select[data-gw-enhanced=\"true\"]').length})")
            assert counts["total"] == 9 and counts["enhanced"] == counts["total"], f"9 个静态 select 应全部被增强: {counts}"
            disabled_state = page.evaluate("""({
              triggerDisabled: document.getElementById('disabledSel').parentElement.querySelector('.gw-select-trigger').disabled,
              shellDisabled: document.getElementById('disabledSel').parentElement.classList.contains('is-disabled')
            })""")
            assert disabled_state["triggerDisabled"] and disabled_state["shellDisabled"]

            # AC2：点击触发自绘菜单，不弹原生菜单；计算样式对齐图2
            ingest_trigger = page.locator("#ingestMode").locator("..").locator("> .gw-select-trigger")
            assert ingest_trigger.get_attribute("role") == "combobox"
            assert ingest_trigger.get_attribute("aria-haspopup") == "listbox"
            ingest_trigger.click()
            menu_locator = page.locator(".gw-select-menu:not([hidden])")
            assert menu_locator.count() == 1
            assert ingest_trigger.get_attribute("aria-expanded") == "true"

            styles = page.evaluate("""() => {
              const menu = document.querySelector('.gw-select-menu:not([hidden])');
              const selected = menu.querySelector('.is-selected');
              const trigger = document.querySelector('.gw-select-trigger');
              const native = document.getElementById('ingestMode');
              const cs = getComputedStyle(menu);
              const scs = getComputedStyle(selected);
              return {
                radius: cs.borderRadius,
                bgImage: cs.backgroundImage,
                borderColor: cs.borderColor,
                selectedBg: scs.backgroundColor,
                selectedColor: scs.color,
                selectedRadius: scs.borderRadius,
                nativeOpacity: getComputedStyle(native).opacity,
                nativePointer: getComputedStyle(native).pointerEvents,
                menuId: menu.id
              };
            }""")
            assert styles["radius"] == "10px"
            assert "linear-gradient" in styles["bgImage"]
            assert "223, 195, 132" in styles["borderColor"]
            assert "223, 195, 132" in styles["selectedBg"], f"选中底色应为淡金而非系统蓝: {styles['selectedBg']}"
            assert "223, 195, 132" in styles["selectedColor"]
            assert styles["selectedRadius"] == "7px"
            assert float(styles["nativeOpacity"]) == 0.0
            assert styles["nativePointer"] == "none"

            # AC4 / QA-B1：用 Chrome CDP Accessibility 树实测 combobox 可访问名称（nameFrom=author）
            cdp = page.context.new_cdp_session(page)
            doc_root = cdp.send("DOM.getDocument")

            def ax_info(css_selector):
                q = cdp.send("DOM.querySelector", {"nodeId": doc_root["root"]["nodeId"], "selector": css_selector})
                desc = cdp.send("DOM.describeNode", {"nodeId": q["nodeId"]})
                tree = cdp.send("Accessibility.getPartialAXTree", {
                    "backendNodeId": desc["node"]["backendNodeId"],
                    "fetchRelatives": False,
                })
                node = tree["nodes"][0]
                return node.get("role", {}).get("value"), node.get("name", {}).get("value", "")

            expected_ax = {
                "#ingestMode ~ .gw-select-trigger": "选择生成逻辑模式",  # 纯 aria-label，不混入选中值
                "#axDefaultPage ~ .gw-select-trigger": "默认启动页",      # 相邻 strong 标题 + p 描述（无 label 关联）
                "#axTeamVisibility ~ .gw-select-trigger": "团队可见范围",
                "#axProjectType ~ .gw-select-trigger": "项目类型",        # 同级无 for <label>
                "#axLabelledBy ~ .gw-select-trigger": "字幕语言",        # aria-labelledby 引用优先
                "#axForSel ~ .gw-select-trigger": "审阅模式",            # 标准 label[for]
            }
            ax_report = {}
            for sel_css, expected_name in expected_ax.items():
                role, name = ax_info(sel_css)
                ax_report[sel_css] = {"role": role, "name": name}
                assert role == "combobox" and name == expected_name, f"AX 可访问名称不符 {sel_css}: 期望 {expected_name!r}，实测 {role}/{name!r}"
            print("\nCDP_AX_REPORT=" + json.dumps(ax_report, ensure_ascii=False))

            # 弹层必须紧贴触发器下方且不遮挡触发器文案、左边缘对齐
            menu_box = menu_locator.bounding_box()
            trigger_box = ingest_trigger.bounding_box()
            assert abs(menu_box["x"] - trigger_box["x"]) < 2, f"弹层与触发器左边缘未对齐: {menu_box} vs {trigger_box}"
            assert abs(menu_box["y"] - (trigger_box["y"] + trigger_box["height"] + 6)) < 2, (
                f"弹层应位于触发器下方 6px 处不遮挡触发器: {menu_box} vs {trigger_box}"
            )

            # 留档截图供 PR 视觉证据（tmp_path 在仓库外，不提交图片）
            shot_path = tmp_path / "qin-771-dropdown-dark.png"
            page.screenshot(path=str(shot_path))
            print(f"\nSCREENSHOT_DARK={shot_path}")

            # AC3：点击选项 -> value 更新、change 恰好 1 次、菜单关闭、焦点返还
            menu_locator.locator(".gw-select-option").nth(1).click()
            after_pick = page.evaluate("""({
              value: document.getElementById('ingestMode').value,
              changes: window.changeCounts.ingest,
              openMenus: document.querySelectorAll('.gw-select-menu:not([hidden])').length,
              expanded: document.querySelector('.gw-select-trigger').getAttribute('aria-expanded'),
              text: document.querySelector('.gw-select-trigger .gw-select-trigger-text').textContent,
              focusIsTrigger: document.activeElement === document.querySelector('.gw-select-trigger')
            })""")
            assert after_pick == {
                "value": "continuity",
                "changes": 1,
                "openMenus": 0,
                "expanded": "false",
                "text": "图片生成连续性剧本",
                "focusIsTrigger": True,
            }

            # AC3：select_option 与直接 select.value 写入同步到自绘 UI
            page.select_option("#ingestMode", "optimize")
            page.wait_for_function(
                "document.querySelector('.gw-select-trigger .gw-select-trigger-text').textContent === '剧本优化重生系统'"
            )
            page.evaluate("document.getElementById('ingestMode').value = 'planning'")
            assert page.locator("#ingestMode").evaluate("el => el.parentElement.querySelector('.gw-select-trigger-text').textContent") == "剧情描述生成剧本"

            # AC1/AC3：动态 innerHTML 插入的 select 经 MutationObserver 自动增强；optgroup 标题只读
            page.evaluate("""() => {
              document.getElementById('dynHost').innerHTML = '<select id="dynSel"><option value="d1">动态一</option><option value="d2">动态二</option></select>';
            }""")
            page.wait_for_function("document.getElementById('dynSel')?.dataset.gwEnhanced === 'true'")
            dyn_trigger = page.evaluate("document.getElementById('dynSel').parentElement.querySelector('.gw-select-trigger').id || (document.getElementById('dynSel').parentElement.querySelector('.gw-select-trigger').id = 'dynTrigger')")
            page.locator(f"#{dyn_trigger}").click()
            menu_locator = page.locator(".gw-select-menu:not([hidden])")
            menu_locator.locator(".gw-select-option").nth(1).click()
            assert page.evaluate("document.getElementById('dynSel').value") == "d2"

            grouped_trigger = page.evaluate("document.getElementById('groupedSel').parentElement.querySelector('.gw-select-trigger').id || (document.getElementById('groupedSel').parentElement.querySelector('.gw-select-trigger').id = 'grpTrigger')")
            page.locator(f"#{grouped_trigger}").click()
            menu_locator = page.locator(".gw-select-menu:not([hidden])")
            labels = menu_locator.locator(".gw-select-group-label")
            assert labels.all_text_contents() == ["常用接口", "特殊接口"]
            before_grp = page.evaluate("document.getElementById('groupedSel').value")
            labels.first.dispatch_event("click")
            assert page.evaluate("document.getElementById('groupedSel').value") == before_grp
            assert page.locator("#groupedSel").evaluate("el => el.parentElement.classList.contains('is-open')")
            page.keyboard.press("Escape")

            # AC4：键盘导航、aria-activedescendant 与 Escape 焦点返还
            ingest_trigger.focus()
            page.keyboard.press("Enter")
            assert ingest_trigger.get_attribute("aria-expanded") == "true"
            first_active = ingest_trigger.get_attribute("aria-activedescendant")
            assert first_active and first_active.startswith("gw-select-menu-")
            page.keyboard.press("ArrowDown")
            second_active = ingest_trigger.get_attribute("aria-activedescendant")
            assert second_active and second_active != first_active
            page.keyboard.press("End")
            assert page.evaluate("document.activeElement.getAttribute('aria-activedescendant')") is not None
            page.keyboard.press("Escape")
            assert ingest_trigger.get_attribute("aria-expanded") == "false"
            assert page.evaluate("document.activeElement === document.querySelector('.gw-select-trigger')")

            # 必改2（AC5/GW-UI-SEL-01 §3）：Backquote、q、1、e 及 IME 物理 Backquote 绝不触发 document/window 全局热键
            page.evaluate("""() => {
              window.__hotkeyHits = [];
              const spy = (e) => {
                if (['`', '~', '·', 'q', '1', 'e', 'Backquote'].includes(e.key) || e.code === 'Backquote') {
                  window.__hotkeyHits.push(e.key + ':' + (e.code || ''));
                }
              };
              window.addEventListener('keydown', spy, false);
              document.addEventListener('keydown', spy, false);
              document.addEventListener('keydown', spy, true);
            }""")
            before_url = page.url
            ingest_trigger.focus()
            page.keyboard.press("Enter")
            assert ingest_trigger.get_attribute("aria-expanded") == "true"
            for key in ("`", "q", "1", "e", "Backquote"):
                page.keyboard.press(key)
            # 中文输入法组合态物理 Backquote（key=Process, code=Backquote）也不得泄漏
            page.evaluate("document.activeElement.dispatchEvent(new KeyboardEvent('keydown', { key: 'Process', code: 'Backquote', bubbles: true }))")
            leak_check = page.evaluate("""({
              hits: window.__hotkeyHits,
              menuStillOpen: document.querySelectorAll('.gw-select-menu:not([hidden])').length,
              href: location.href
            })""")
            assert leak_check["hits"] == [], f"全局热键间谍被误触发: {leak_check}"
            assert leak_check["menuStillOpen"] == 1, "展开下拉按未匹配单字符不得被意外关闭"
            assert leak_check["href"] == before_url

            # menu 内 option 若被 AT 脚本聚焦，menu 级 keydown 同样阻断热键冒泡
            page.evaluate("document.querySelector('.gw-select-menu:not([hidden]) .gw-select-option').focus()")
            page.keyboard.press("`")
            page.keyboard.press("q")
            assert page.evaluate("window.__hotkeyHits") == []
            page.keyboard.press("Escape")

            # 必改3（AC5）：shortcuts.js trapTab 活跃环境下，非模态页 Tab 关闭菜单且焦点不在 option
            page.locator("#afterSelectBtn").scroll_into_view_if_needed()
            ingest_trigger.focus()
            page.keyboard.press("Enter")
            assert ingest_trigger.get_attribute("aria-expanded") == "true"
            page.keyboard.press("Tab")
            page.wait_for_function("document.activeElement && document.activeElement.id === 'afterSelectBtn'", timeout=2000)
            tab_outside = page.evaluate("""({
              expanded: document.querySelector('#ingestMode').parentElement.querySelector('.gw-select-trigger').getAttribute('aria-expanded'),
              openMenus: document.querySelectorAll('.gw-select-menu:not([hidden])').length,
              activeId: document.activeElement.id,
              activeIsOption: document.activeElement.classList.contains('gw-select-option'),
              activeHtml: document.activeElement.outerHTML.slice(0, 160),
              activedescendant: document.activeElement.getAttribute('aria-activedescendant')
            })""")
            assert tab_outside["expanded"] == "false"
            assert tab_outside["openMenus"] == 0, f"Tab 后菜单未关闭: {tab_outside}"
            assert tab_outside["activeIsOption"] is False
            assert tab_outside["activeId"] == "afterSelectBtn", f"Tab 落点非预期（应为下一个可聚焦元素 afterSelectBtn）: {tab_outside}"

            # Shift+Tab 同样关闭菜单且不在 option 停靠
            ingest_trigger.focus()
            page.keyboard.press("Enter")
            page.keyboard.press("Shift+Tab")
            page.wait_for_timeout(40)
            assert page.evaluate("document.querySelector('#ingestMode').parentElement.classList.contains('is-open')") is False
            assert page.evaluate("document.activeElement.classList.contains('gw-select-option')") is False

            # AC5：模态弹窗内打开下拉并点选，外层弹窗不被误关；Escape 只关下拉；外部点击不穿透
            page.evaluate("window.openModal()")
            modal_trigger = page.evaluate("document.getElementById('modalSel').parentElement.querySelector('.gw-select-trigger').id || (document.getElementById('modalSel').parentElement.querySelector('.gw-select-trigger').id = 'modalTrigger')")
            page.locator(f"#{modal_trigger}").click()
            page.locator(".gw-select-menu:not([hidden]) .gw-select-option").nth(1).click()
            assert page.evaluate("document.getElementById('modalSel').value") == "b"
            assert page.evaluate("document.getElementById('outerModal').style.display !== 'none'"), "点选下拉选项绝不能关闭外层模态弹窗"

            page.locator(f"#{modal_trigger}").click()
            page.keyboard.press("Escape")
            assert page.evaluate("document.getElementById('modalSel').parentElement.classList.contains('is-open')") is False
            assert page.evaluate("document.getElementById('outerModal').style.display !== 'none'"), "Escape 只能关闭下拉，不能关闭外层模态弹窗"

            page.locator(f"#{modal_trigger}").click()
            # 第一次点击模态内空白区域（菜单外部）：只关闭下拉
            page.mouse.click(600, 62)
            assert page.evaluate("document.getElementById('modalSel').parentElement.classList.contains('is-open')") is False

            page.evaluate("window.openModal()")
            page.locator(f"#{modal_trigger}").click()
            under_rect = page.locator("#underBtn").bounding_box()
            page.mouse.click(under_rect["x"] + under_rect["width"] / 2, under_rect["y"] + under_rect["height"] / 2)
            after_first_outside = page.evaluate("({open: document.getElementById('modalSel').parentElement.classList.contains('is-open'), clicks: window.underBtnClicks, modalOpen: document.getElementById('outerModal').style.display !== 'none'})")
            assert after_first_outside["open"] is False
            assert after_first_outside["clicks"] == 0, "关闭弹层的首次外部点击不得穿透触发底层按钮"
            assert after_first_outside["modalOpen"] is True

            # 必改3：模态内展开菜单按 Tab 后菜单关闭且焦点不逃逸出外层模态
            page.locator(f"#{modal_trigger}").click()
            assert page.locator("#modalSel").evaluate("el => el.parentElement.classList.contains('is-open')")
            page.keyboard.press("Tab")
            page.wait_for_timeout(40)
            tab_modal = page.evaluate("""({
              open: document.getElementById('modalSel').parentElement.classList.contains('is-open'),
              modalOpen: document.getElementById('outerModal').style.display !== 'none',
              focusInsideModal: document.querySelector('#outerModal .hw-modal-dialog').contains(document.activeElement),
              activeTag: document.activeElement.tagName + ':' + document.activeElement.id + ':' + document.activeElement.className
            })""")
            assert tab_modal["open"] is False, f"模态内 Tab 未关闭下拉: {tab_modal}"
            assert tab_modal["modalOpen"] is True, "模态内 Tab 不得关闭外层模态"
            assert tab_modal["focusInsideModal"] is True, f"焦点逃逸出模态弹窗: {tab_modal}"

            # 窗口失焦关闭
            page.locator(f"#{modal_trigger}").click()
            assert page.evaluate("document.getElementById('modalSel').parentElement.classList.contains('is-open')")
            page.evaluate("window.dispatchEvent(new Event('blur'))")
            page.wait_for_function("!document.getElementById('modalSel').parentElement.classList.contains('is-open')")

            # AC6：浅色主题浅底深字不回退（先关闭测试模态避免遮罩拦截）
            page.evaluate("window.closeModal(); document.documentElement.setAttribute('data-theme', 'light'); document.body.setAttribute('data-theme', 'light');")
            ingest_trigger.click()
            light_style = page.evaluate("""() => {
              const m = document.querySelector('.gw-select-menu:not([hidden])');
              return { bg: getComputedStyle(m).backgroundColor, color: getComputedStyle(m.querySelector('.gw-select-option')).color };
            }""")
            assert light_style["bg"] == "rgb(255, 255, 255)"
            assert light_style["color"] == "rgb(17, 20, 26)"
            page.keyboard.press("Escape")

            # 必改4（AC6）：浅色 optgroup 标题/容器默认字色/箭头对比度 ≥ 4.5（等待过渡稳定后读取）
            page.locator(f"#{grouped_trigger}").click()
            page.wait_for_timeout(350)
            light_grp = page.evaluate("""() => {
              const m = document.querySelector('.gw-select-menu:not([hidden])');
              const lbl = m.querySelector('.gw-select-group-label');
              const arrow = document.getElementById('groupedSel').parentElement.querySelector('.gw-select-trigger-arrow');
              return {
                labelColor: getComputedStyle(lbl).color,
                menuBg: getComputedStyle(m).backgroundColor,
                menuColor: getComputedStyle(m).color,
                arrowStroke: getComputedStyle(arrow).stroke,
                labelSize: getComputedStyle(lbl).fontSize
              };
            }""")
            ratio = _contrast_ratio(light_grp["labelColor"], light_grp["menuBg"])
            assert ratio >= 4.5, f"浅色分组标题对比度不足 4.5:1: {light_grp}, 实测 {ratio:.2f}:1"
            assert light_grp["menuColor"] == "rgb(17, 20, 26)", f"浅色菜单容器默认字色须为深字: {light_grp}"
            assert light_grp["arrowStroke"] == "rgb(17, 20, 26)", f"浅色箭头 stroke 须为深字色: {light_grp}"
            assert light_grp["labelSize"] == "12px", f"分组标题字阶应为 --gw-type-body-sm (12px): {light_grp}"
            page.keyboard.press("Escape")
            page.evaluate("document.documentElement.setAttribute('data-theme', 'dark'); document.body.setAttribute('data-theme', 'dark');")

            # AC5 降级路径：不加载 FloatingDismissal 的页面由组件内置兜底关闭
            page2 = browser.new_page(viewport={"width": 900, "height": 700})
            bare_html = f"""<!doctype html><html data-theme="dark"><head><meta charset="utf-8"><style>{css_text}</style></head>
<body style="background:#0b0d12;color:#eee;padding:30px"><div style="height:20px"></div>
<select id="bareSel" aria-label="独立下拉"><option value="1">第一项</option><option value="2">第二项</option></select>
<button type="button" id="bareNextBtn" style="position:fixed;left:400px;top:500px">下一控件</button>
<button type="button" id="outsideBtn" style="position:fixed;left:700px;top:500px">外部按钮</button>
<script>window.outsideClicks = 0; document.getElementById('outsideBtn').addEventListener('click', () => window.outsideClicks++);</script>
<script>{js_text}</script></body></html>"""
            page2.set_content(bare_html, wait_until="load")
            page2.wait_for_selector("#bareSel")
            # 无 FloatingDismissal 页面 Tab 必须显式关闭菜单并移动到下一可聚焦元素（变异反证锚点）
            bare_trigger = page2.locator("#bareSel").locator("..").locator("> .gw-select-trigger")
            bare_trigger.focus()
            page2.keyboard.press("Enter")
            assert page2.locator(".gw-select-menu:not([hidden])").count() == 1
            page2.keyboard.press("Tab")
            page2.wait_for_timeout(60)
            assert page2.evaluate("document.querySelector('.gw-select-menu').hidden") is True, "无 FD 兜底页 Tab 后菜单未关闭（menu.hidden 仍为 false）"
            assert page2.evaluate("document.activeElement.id") == "bareNextBtn"
            page2.locator("#bareSel").locator("..").locator("> .gw-select-trigger").click()
            assert page2.locator(".gw-select-menu:not([hidden])").count() == 1
            page2.locator("#outsideBtn").click()
            assert page2.locator(".gw-select-menu:not([hidden])").count() == 0
            assert page2.evaluate("window.outsideClicks") == 0, "降级路径首次外部点击也不得穿透触发底层按钮"
            page2.locator("#outsideBtn").click()
            assert page2.evaluate("window.outsideClicks") == 1
            page2.close()
        finally:
            browser.close()


def _parse_rgb(value: str) -> tuple[float, float, float]:
    nums = [float(n) for n in value.replace("rgba(", "").replace("rgb(", "").replace(")", "").split(",")[:3]]
    return nums[0], nums[1], nums[2]


def _relative_luminance(rgb: tuple[float, float, float]) -> float:
    channels = []
    for channel in rgb:
        c = channel / 255.0
        channels.append(c / 12.92 if c <= 0.03928 else ((c + 0.055) / 1.055) ** 2.4)
    return 0.2126 * channels[0] + 0.7152 * channels[1] + 0.0722 * channels[2]


def _contrast_ratio(color_a: str, color_b: str) -> float:
    l1 = _relative_luminance(_parse_rgb(color_a))
    l2 = _relative_luminance(_parse_rgb(color_b))
    lighter, darker = max(l1, l2), min(l1, l2)
    return (lighter + 0.05) / (darker + 0.05)


def collect_dropdown_ui_matrix(browser) -> list[dict]:
    """收集 GW-DoD §4.5 四宽度 × 双主题 × 选中态叠加键盘高亮回读数据。"""
    css_text = (REPO_ROOT / "web/css/components/gw-native-select.css").read_text(encoding="utf-8")
    js_text = (REPO_ROOT / "web/js/core/gw-native-select.js").read_text(encoding="utf-8")
    tokens_text = (REPO_ROOT / "web/css/base/hardware-tokens.css").read_text(encoding="utf-8")
    html = f"""<!doctype html>
<html lang="zh-CN" data-theme="dark">
<head><meta charset="utf-8">
<style>{tokens_text}</style>
<style>
  body {{ margin: 24px; background: rgb(11 13 18); font-family: sans-serif; }}
  .panel {{ max-width: 640px; padding: 16px; background: rgb(16 19 26); border-radius: 10px; }}
</style>
<style>{css_text}</style>
</head>
<body>
<div class="panel">
  <div style="margin-bottom:8px;font-size:12px;color:#c9b998">生成逻辑模式 (INGEST MODE)</div>
  <select id="modeSel" style="max-width:520px" aria-label="生成逻辑模式">
    <option value="planning" selected>剧情描述生成剧本</option>
    <option value="continuity">图片生成连续性剧本</option>
    <option value="optimize">剧本优化重生系统</option>
  </select>
</div>
<select id="grpSel" aria-label="协议分组"><optgroup label="分组A"><option value="g1">甲选项</option></optgroup><optgroup label="分组B"><option value="g2">乙选项</option></optgroup></select>
<script>{js_text}</script>
</body></html>"""
    rows: list[dict] = []
    page = browser.new_page(viewport={"width": 1920, "height": 800})
    page.set_content(html, wait_until="load")
    page.wait_for_selector(".gw-select-trigger")
    for width in (724, 900, 1440, 1920):
        page.set_viewport_size({"width": width, "height": 800})
        for theme in ("dark", "light"):
            page.evaluate("(t) => { document.documentElement.setAttribute('data-theme', t); document.body.setAttribute('data-theme', t); }", theme)
            page.wait_for_timeout(350)
            trigger = page.evaluate("""() => {
              const t = document.getElementById('modeSel').parentElement.querySelector('.gw-select-trigger');
              t.id = 'matrixTrigger';
              t.focus();
              return true;
            }""")
            assert trigger
            page.keyboard.press("Enter")
            page.keyboard.press("End")
            page.keyboard.press("Home")  # 回到选中项，使「选中态 + 键盘高亮态」叠加并行读取
            row = page.evaluate("""(theme) => {
              const m = document.querySelector('.gw-select-menu:not([hidden])');
              const sel = m.querySelector('.is-selected');
              const cs = getComputedStyle(m);
              const scs = getComputedStyle(sel);
              const r = m.getBoundingClientRect();
              return {
                width: window.innerWidth, theme,
                left: Math.round(r.left), right: Math.round(r.right), top: Math.round(r.top), bottom: Math.round(r.bottom),
                menuWidth: Math.round(r.width), radius: cs.borderRadius,
                bgType: cs.backgroundImage !== 'none' ? 'gradient' : cs.backgroundColor,
                selectedBg: scs.backgroundColor, selectedColor: scs.color,
                selectedText: sel.textContent.trim(),
                hasSelected: sel.classList.contains('is-selected'),
                hasHighlight: sel.classList.contains('is-highlighted'),
                ariaSelected: sel.getAttribute('aria-selected'),
                triggerExpanded: document.getElementById('matrixTrigger').getAttribute('aria-expanded')
              };
            }""", theme)
            rows.append(row)
            page.keyboard.press("Escape")
    page.close()
    return rows


def test_browser_dropdown_four_widths_two_themes_matrix():
    """§4.5：724/900/1440/1920 × dark/light 下拉几何、圆角、选中+高亮并行状态回读。"""
    sync_playwright = pytest.importorskip("playwright.sync_api").sync_playwright
    with sync_playwright() as p:
        browser = _launch_chromium_or_skip(p)
        try:
            rows = collect_dropdown_ui_matrix(browser)
        finally:
            browser.close()

    assert len(rows) == 8
    for row in rows:
        assert row["left"] >= 0 and row["right"] <= row["width"], f"菜单越出视口: {row}"
        assert row["radius"] == "10px", row
        assert row["hasSelected"] and row["hasHighlight"], f"选中与高亮并行态丢失: {row}"
        assert row["ariaSelected"] == "true" and row["triggerExpanded"] == "true", row
        assert "223, 195, 132" in row["selectedBg"], f"选中底色应含金调而非系统蓝: {row}"
        if row["theme"] == "dark":
            assert row["bgType"] == "gradient", row
            assert row["selectedColor"] == "rgb(223, 195, 132)", row
        else:
            assert row["bgType"] == "rgb(255, 255, 255)", row
            assert row["selectedColor"] == "rgb(17, 20, 26)", row
