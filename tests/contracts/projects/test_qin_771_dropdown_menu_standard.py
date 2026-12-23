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
    "workshop.html",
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

    node_check = subprocess.run(
        ["node", "--check", str(REPO_ROOT / "web/js/core/gw-native-select.js")],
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

    harness_html = f"""<!doctype html>
<html lang="zh-CN" data-theme="dark">
<head>
<meta charset="utf-8">
<style>
  :root {{
    --gw-control-bg: rgb(15 17 21);
    --gw-border: rgb(52 56 65);
    --gw-text: rgb(229 231 235);
    --gw-text-muted: rgb(174 182 195);
    --gw-warning: rgb(223 195 132);
    --gw-type-body-md: 14px;
    --gw-leading-body-md: 20px;
    --gw-weight-regular: 400;
    --gw-weight-bold: 600;
    --gw-font-body: sans-serif;
  }}
  body {{ background: #07080b; color: var(--gw-text); margin: 24px; font-family: sans-serif; }}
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

<script>{fd_text}</script>
<script>{js_text}</script>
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
            enhanced_count = page.evaluate("document.querySelectorAll('select[data-gw-enhanced=\"true\"]').length")
            assert enhanced_count == 4, f"4 个静态 select 应全部被增强，实际 {enhanced_count}"
            disabled_state = page.evaluate("""({
              triggerDisabled: document.querySelectorAll('.gw-select-trigger')[3].disabled,
              shellDisabled: document.querySelectorAll('.gw-select-shell')[3].classList.contains('is-disabled')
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

            # AC5 降级路径：不加载 FloatingDismissal 的页面由组件内置兜底关闭
            page2 = browser.new_page(viewport={"width": 900, "height": 700})
            bare_html = f"""<!doctype html><html data-theme="dark"><head><meta charset="utf-8"><style>{css_text}</style></head>
<body style="background:#0b0d12;color:#eee;padding:30px"><div style="height:20px"></div>
<select id="bareSel" aria-label="独立下拉"><option value="1">第一项</option><option value="2">第二项</option></select>
<button type="button" id="outsideBtn" style="position:fixed;left:700px;top:500px">外部按钮</button>
<script>window.outsideClicks = 0; document.getElementById('outsideBtn').addEventListener('click', () => window.outsideClicks++);</script>
<script>{js_text}</script></body></html>"""
            page2.set_content(bare_html, wait_until="load")
            page2.wait_for_selector("#bareSel")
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
