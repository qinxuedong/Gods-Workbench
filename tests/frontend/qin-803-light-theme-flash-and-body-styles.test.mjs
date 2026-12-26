import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawnSync, spawn } from 'node:child_process';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const readRepo = (rel) => readFileSync(path.join(ROOT, rel), 'utf8');
const TEST_FILE_REL = 'tests/frontend/qin-803-light-theme-flash-and-body-styles.test.mjs';

const TARGET_PAGES = [
  'web/pages/agents.html',
  'web/pages/assets.html',
  'web/pages/canvas.html',
  'web/pages/collab.html',
  'web/pages/index.html',
  'web/pages/projects.html',
  'web/pages/settings.html',
  'web/pages/storyboard.html',
];

function splitHeadAndBody(html, relPath) {
  const headEnd = html.indexOf('</head>');
  const bodyStart = html.search(/<body\b/i);
  assert.ok(headEnd > 0, `${relPath} 必须包含显式 </head>`);
  assert.ok(bodyStart > headEnd, `${relPath} 的 <body> 必须位于 </head> 之后`);
  return {
    head: html.slice(0, headEnd),
    body: html.slice(bodyStart),
  };
}

test('QIN-803 结构门禁: 8 个页面 11 处内联 <style> 全部归位 <head>，<body> 内零 <style>', () => {
  for (const rel of TARGET_PAGES) {
    const html = readRepo(rel);
    const { head, body } = splitHeadAndBody(html, rel);
    assert.equal(/<style\b/i.test(body), false, `${rel} 的 <body> 内不得再残留 <style> 标签`);
    assert.ok(head.includes('id="gwQin772InlineLight"'), `${rel} 的 <head> 必须包含 #gwQin772InlineLight`);
  }

  const assetsHead = splitHeadAndBody(readRepo('web/pages/assets.html'), 'web/pages/assets.html').head;
  const idx772 = assetsHead.indexOf('id="gwQin772InlineLight"');
  const idx783 = assetsHead.indexOf('id="gwQin783UnassignedInbox"');
  assert.ok(idx772 > 0 && idx783 > idx772, 'assets.html 的 gwQin772InlineLight 必须位于 gwQin783UnassignedInbox 之前');
  assert.ok(
    assetsHead.includes('#assetSidebarOverview :is(i, svg)'),
    'assets.html 必须使用 #assetSidebarOverview :is(i, svg) 匹配 Lucide 替换后的 <svg>',
  );
  assert.ok(
    assetsHead.includes('#assetVaultFrame') && assetsHead.includes('var(--gw-surface-panel, #0a0b10)'),
    'assets.html 的 #assetVaultFrame 基底底色必须使用主题变量',
  );

  const projectsHead = splitHeadAndBody(readRepo('web/pages/projects.html'), 'web/pages/projects.html').head;
  assert.ok(
    projectsHead.includes('.gw-cleanup-option') &&
      projectsHead.indexOf('.gw-cleanup-option') < projectsHead.indexOf('id="gwQin772InlineLight"'),
    'projects.html 的 QIN-760 删除弹窗样式必须归位 <head> 且位于 gwQin772InlineLight 之前',
  );

  const settingsHead = splitHeadAndBody(readRepo('web/pages/settings.html'), 'web/pages/settings.html').head;
  assert.ok(
    settingsHead.includes('.gw-projects-root-card') &&
      settingsHead.indexOf('.gw-projects-root-card') < settingsHead.indexOf('id="gwQin772InlineLight"'),
    'settings.html 的 QIN-753 根路径卡样式必须归位 <head> 且位于 gwQin772InlineLight 之前',
  );

  const storyboardHead = splitHeadAndBody(readRepo('web/pages/storyboard.html'), 'web/pages/storyboard.html').head;
  assert.ok(
    storyboardHead.includes('.canvas-overview-frame') && storyboardHead.includes('var(--chassis-bg, #090a0d)'),
    'storyboard.html 的 .canvas-overview-frame 基底底色必须使用主题变量',
  );
});

test('QIN-803 结构门禁: iframe 主题初始化脚本前置到样式表之前且骨架屏双主题 Token 化', () => {
  for (const rel of ['web/embeds/asset-manager.html', 'web/embeds/canvas-list.html']) {
    const html = readRepo(rel);
    const { head } = splitHeadAndBody(html, rel);
    const themeScriptIdx = head.indexOf("localStorage.getItem('studio_theme')");
    const firstStylesheetIdx = head.search(/<link\b[^>]*rel=["']stylesheet["']/i);
    assert.ok(themeScriptIdx > 0, `${rel} 必须包含内联主题初始化脚本`);
    assert.ok(firstStylesheetIdx > 0, `${rel} 必须包含 stylesheet 链接`);
    assert.ok(
      themeScriptIdx < firstStylesheetIdx,
      `${rel} 内联主题初始化脚本必须前置到所有 <link rel="stylesheet"> 之前`,
    );
  }

  const assetEmbed = readRepo('web/embeds/asset-manager.html');
  assert.ok(
    assetEmbed.includes('background: var(--gw-surface-bg, #0a0b10)'),
    'asset-manager.html 骨架屏背景必须使用 var(--gw-surface-bg, #0a0b10)',
  );
  assert.ok(
    assetEmbed.includes('color: var(--gw-text, #eddab3)') &&
      assetEmbed.includes('color: var(--gw-text-muted, #7f8b9e)') &&
      assetEmbed.includes('border-top-color: var(--gold-primary, #dfc384)'),
    'asset-manager.html 骨架屏文字与旋转环必须使用语义 Token',
  );
});

test('QIN-803 自包含守护: node-files.txt 登记唯一且无私有路径', () => {
  const manifest = readRepo('tests/frontend/node-files.txt')
    .split(/\r?\n/)
    .map((s) => s.trim())
    .filter(Boolean);
  assert.equal(
    manifest.filter((x) => x === TEST_FILE_REL).length,
    1,
    `${TEST_FILE_REL} 必须在 node-files.txt 中登记且仅一次`,
  );
  const selfSrc = readRepo(TEST_FILE_REL);
  assert.ok(
    !/^[A-Za-z]:\\/.test(selfSrc) && !selfSrc.includes('.local/' + 'agent_tasks'),
    '入库测试不得包含本地绝对路径或私有目录',
  );
});

const PYTHON_COMMAND = process.env.PYTHON || 'python';
const PREFLIGHT_PY = String.raw`import importlib.util, os, shutil, sys
required = ('fastapi', 'playwright', 'gw')
missing = [name for name in required if importlib.util.find_spec(name) is None]
if missing:
    raise SystemExit('缺少浏览器验收运行时依赖: ' + ', '.join(missing))
chrome = shutil.which('chrome') or shutil.which('google-chrome') or shutil.which('chrome.exe')
if sys.platform == 'win32':
    roots = [os.environ.get('PROGRAMFILES'), os.environ.get('PROGRAMFILES(X86)'), os.environ.get('LOCALAPPDATA')]
    candidates = [os.path.join(root, 'Google', 'Chrome', 'Application', 'chrome.exe') for root in roots if root]
    chrome = chrome or next((p for p in candidates if os.path.isfile(p)), None)
if not chrome:
    from pathlib import Path
    pw_cache = Path.home() / 'AppData' / 'Local' / 'ms-playwright'
    cache2 = Path.home() / '.cache' / 'ms-playwright'
    if not (pw_cache.is_dir() or cache2.is_dir()):
        raise SystemExit('未找到系统 Chrome 或 Playwright Chromium 缓存')`;

function makeBrowserSkip() {
  const pre = spawnSync(PYTHON_COMMAND, ['-c', PREFLIGHT_PY], {
    cwd: ROOT,
    encoding: 'utf8',
    timeout: 60_000,
  });
  if (pre.status !== 0) {
    return `当前运行环境未提供 fastapi/Playwright/gw 或 Chrome 运行时：${(pre.stderr || pre.stdout || '').trim()}`;
  }
  return false;
}

function runPythonSuite(scriptText, timeoutMs) {
  return new Promise((resolve, reject) => {
    const child = spawn(PYTHON_COMMAND, ['-u', '-'], {
      cwd: ROOT,
      env: {
        ...process.env,
        PYTHONIOENCODING: 'utf-8',
        PYTHONUTF8: '1',
        PYTHONDONTWRITEBYTECODE: '1',
        GW_RUNTIME_MODE: 'test',
        GW_AUTH_MODE: 'local',
        GW_DISABLE_AGENT_INTEGRATION: '1',
        GW_TEST_ALLOW_CSP_UNSAFE_EVAL: '1',
      },
      stdio: ['pipe', 'pipe', 'pipe'],
    });
    let stdout = '';
    let stderr = '';
    const timer = setTimeout(() => {
      child.kill('SIGTERM');
      reject(new Error(`Python 浏览器验收超时 (${timeoutMs}ms)\nstdout:\n${stdout}\nstderr:\n${stderr}`));
    }, timeoutMs);
    child.stdout.on('data', (chunk) => { stdout += chunk.toString('utf8'); });
    child.stderr.on('data', (chunk) => { stderr += chunk.toString('utf8'); });
    child.on('error', (err) => {
      clearTimeout(timer);
      reject(err);
    });
    child.on('close', (code) => {
      clearTimeout(timer);
      resolve({ code, stdout, stderr });
    });
    child.stdin.write(scriptText);
    child.stdin.end();
  });
}

const BROWSER_SKIP_REASON = makeBrowserSkip();

const BROWSER_VERIFICATION_PY = String.raw`
import json
import os
import re
import socket
import sys
import tempfile
import threading
import time
from pathlib import Path

sys.path.insert(0, str(Path.cwd()))

import uvicorn
from playwright.sync_api import sync_playwright

def parse_rgb(val):
    if not val:
        return None
    m = re.match(r"rgba?\(\s*(\d+),\s*(\d+),\s*(\d+)", val)
    if not m:
        return None
    return (int(m.group(1)), int(m.group(2)), int(m.group(3)))

def is_light_rgb(rgb):
    return rgb is not None and rgb[0] >= 180 and rgb[1] >= 175 and rgb[2] >= 165

def is_dark_rgb(rgb):
    return rgb is not None and rgb[0] <= 60 and rgb[1] <= 65 and rgb[2] <= 75

def is_black_flash_rgb(rgb):
    return rgb is not None and rgb[0] <= 25 and rgb[1] <= 25 and rgb[2] <= 30

def find_free_port():
    with socket.socket(socket.AF_INET, socket.SOCK_STREAM) as s:
        s.bind(("127.0.0.1", 0))
        return s.getsockname()[1]

tmp_dir = Path(tempfile.mkdtemp(prefix="gw_qin803_"))
os.environ["GW_DATA_DIR"] = str(tmp_dir / "data")
os.environ["GW_LOCAL_AUTH_DB"] = str(tmp_dir / "data" / "auth" / "auth.sqlite3")
os.environ["GW_VIDEO_DATA_DIR"] = str(tmp_dir / "video")
os.environ["GW_LOG_DIR"] = str(tmp_dir / "logs")
os.environ["GW_TEMP_DIR"] = str(tmp_dir / "tmp")
os.environ["GW_TRUSTED_LOCAL"] = "1"
os.environ["GW_AUTH_MODE"] = "local_account"

from gw.api.app import create_app
from gw.core.trusted_local import issue_bootstrap_ticket

app = create_app()
port = find_free_port()
config = uvicorn.Config(app, host="127.0.0.1", port=port, log_level="error")
server = uvicorn.Server(config)
t = threading.Thread(target=server.run, daemon=True)
t.start()

origin = f"http://127.0.0.1:{port}"
deadline = time.time() + 15
while time.time() < deadline:
    try:
        with socket.create_connection(("127.0.0.1", port), timeout=0.5):
            break
    except OSError:
        time.sleep(0.1)

FIRST_FRAME_RECORDER_JS = """
    localStorage.setItem('studio_theme', 'light');
    localStorage.setItem('canvas_theme', 'light');
    localStorage.setItem('theme', 'light');
    sessionStorage.removeItem('gw_asset_registry_snapshot_v1');
    window.__qin803Frames = [];
    function sampleFrame() {
        const docEl = document.documentElement;
        const body = document.body;
        if (body) {
            const sk = document.getElementById('assetManagerBootSkeleton');
            const vault = document.getElementById('assetVaultFrame');
            const canvasOv = document.querySelector('.canvas-overview-frame');
            window.__qin803Frames.push({
                t: Math.round(performance.now()),
                theme: docEl ? docEl.getAttribute('data-theme') : null,
                bodyBg: getComputedStyle(body).backgroundColor,
                skeletonBg: sk ? getComputedStyle(sk).backgroundColor : null,
                vaultBg: vault ? getComputedStyle(vault).backgroundColor : null,
                canvasBg: canvasOv ? getComputedStyle(canvasOv).backgroundColor : null,
            });
        }
        if (window.__qin803Frames.length < 8) {
            requestAnimationFrame(sampleFrame);
        }
    }
    requestAnimationFrame(sampleFrame);
"""

results = {}

with sync_playwright() as p:
    browser = p.chromium.launch(headless=True)
    try:
        def spa_navigate(target_page, target_file):
            target_page.evaluate("""(file) => {
                window.__qin803RouteDone = false;
                window.addEventListener('gw:route-loaded', () => { window.__qin803RouteDone = true; }, { once: true });
                const existing = document.querySelector('.nav-pill-btn[href$="/' + file + '"], .nav-pill-btn[href="' + file + '"]');
                if (existing) {
                    existing.click();
                } else {
                    history.pushState({}, '', '/static/pages/' + file);
                    window.dispatchEvent(new PopStateEvent('popstate'));
                }
            }""", target_file)
            target_page.wait_for_function("() => window.__qin803RouteDone === true", timeout=15000)
            target_page.wait_for_timeout(180)

        # ---- 1. AC1: 亮色模式从首页 SPA 切入全部 8 页（含 canvas.html），核验路由样式注入、真实计算样式与切离清理 ----
        ctx = browser.new_context(viewport={"width": 1440, "height": 900})
        page = ctx.new_page()
        page.add_init_script("""
            localStorage.setItem('studio_theme', 'light');
            localStorage.setItem('canvas_theme', 'light');
            localStorage.setItem('theme', 'light');
        """)
        ticket = issue_bootstrap_ticket()
        page.goto(f"{origin}/static/pages/index.html#gw_trusted={ticket}", wait_until="domcontentloaded", timeout=30000)
        page.wait_for_selector(".topbar-master-deck .nav-pill-btn", timeout=15000)
        page.wait_for_timeout(300)

        all_8_targets = [
            "assets.html",
            "storyboard.html",
            "canvas.html",
            "projects.html",
            "settings.html",
            "agents.html",
            "collab.html",
            "index.html",
        ]
        spa_report = {}
        for target_file in all_8_targets:
            spa_navigate(page, target_file)
            info = page.evaluate("""(file) => {
                const routeStyles = [...document.head.querySelectorAll('style[data-gw-route-style="1"]')];
                const has772 = routeStyles.some(el => el.id === 'gwQin772InlineLight');
                const has783 = routeStyles.some(el => el.id === 'gwQin783UnassignedInbox');
                const bodyBg = getComputedStyle(document.body).backgroundColor;
                let probe = null;
                if (file === 'assets.html') {
                    const frame = document.getElementById('assetVaultFrame');
                    probe = { el: '#assetVaultFrame', bg: frame ? getComputedStyle(frame).backgroundColor : null };
                } else if (file === 'storyboard.html') {
                    const frame = document.querySelector('.canvas-overview-frame');
                    probe = { el: '.canvas-overview-frame', bg: frame ? getComputedStyle(frame).backgroundColor : null };
                } else if (file === 'canvas.html') {
                    const strong = document.querySelector('.canvas-radar-context strong');
                    probe = { el: '.canvas-radar-context strong', color: strong ? getComputedStyle(strong).color : null };
                } else if (file === 'settings.html') {
                    const card = document.getElementById('projectsRootCard');
                    const input = document.querySelector('.gw-projects-root-input');
                    probe = {
                        el: '#projectsRootCard',
                        radius: card ? getComputedStyle(card).borderRadius : null,
                        inputBg: input ? getComputedStyle(input).backgroundColor : null,
                    };
                } else if (file === 'projects.html') {
                    const card = document.getElementById('actionCleanupOptionKeep');
                    probe = { el: '#actionCleanupOptionKeep', present: !!card };
                } else if (file === 'agents.html') {
                    probe = { el: 'body', bg: bodyBg };
                } else if (file === 'collab.html') {
                    probe = { el: 'body', bg: bodyBg };
                } else {
                    probe = { el: 'body', bg: bodyBg };
                }
                return {
                    count: routeStyles.length,
                    has772,
                    has783,
                    theme: document.documentElement.getAttribute('data-theme'),
                    bodyBg,
                    probe,
                };
            }""", target_file)
            assert info["theme"] == "light", f"SPA 切入 {target_file} 后 theme 异常: {info}"
            assert info["has772"], f"SPA 切入 {target_file} 后缺少 #gwQin772InlineLight: {info}"
            assert is_light_rgb(parse_rgb(info["bodyBg"])), f"SPA 切入 {target_file} 后 body 非浅色: {info}"
            if target_file == "assets.html":
                assert info["has783"], f"SPA 切入 assets.html 后缺少 #gwQin783UnassignedInbox: {info}"
                assert is_light_rgb(parse_rgb(info["probe"]["bg"])), f"assets.html #assetVaultFrame 非浅色: {info}"
            else:
                assert not info["has783"], f"切离 assets.html 后仍残留 gwQin783UnassignedInbox ({target_file}): {info}"
            if target_file == "storyboard.html":
                assert is_light_rgb(parse_rgb(info["probe"]["bg"])), f"storyboard.html .canvas-overview-frame 非浅色: {info}"
            elif target_file == "canvas.html":
                assert is_dark_rgb(parse_rgb(info["probe"]["color"])), f"canvas.html .canvas-radar-context strong 未命中亮色深字规则: {info}"
            elif target_file == "settings.html":
                assert info["probe"]["radius"] == "12px", f"settings.html #projectsRootCard 样式未生效: {info}"
                assert is_light_rgb(parse_rgb(info["probe"]["inputBg"])), f"settings.html .gw-projects-root-input 亮色样式未生效: {info}"
            spa_report[target_file] = info
        results["spa_8_pages"] = spa_report

        # ---- 2. B2: SPA 切入 projects.html 后验证注入的 QIN-760 路由样式对真实 DOM .gw-cleanup-option 生效，并在 projects.html 真实打开「删除项目」弹窗验证计算样式、几何与关闭 ----
        spa_navigate(page, "projects.html")
        spa_cleanup_style = page.evaluate("""() => {
            const host = document.createElement('div');
            host.id = '__qin803SpaCleanupProbe';
            host.innerHTML = '<label class="gw-cleanup-option is-selected"><span class="gw-cleanup-option-title">保留</span></label><label class="gw-cleanup-option" data-cleanup-mode="delete_project_media"><span class="gw-cleanup-option-title">清理</span></label>';
            document.body.appendChild(host);
            const keep = host.children[0];
            const del = host.children[1];
            const out = {
                keepDisplay: getComputedStyle(keep).display,
                keepBg: getComputedStyle(keep).backgroundColor,
                keepBorder: getComputedStyle(keep).borderColor,
                keepTitleColor: getComputedStyle(keep.querySelector('.gw-cleanup-option-title')).color,
                delDisplay: getComputedStyle(del).display,
                delBg: getComputedStyle(del).backgroundColor,
                delTitleColor: getComputedStyle(del.querySelector('.gw-cleanup-option-title')).color,
            };
            host.remove();
            return out;
        }""")
        assert spa_cleanup_style["keepDisplay"] == "flex", f"SPA 切入 projects.html 后 .gw-cleanup-option 未命中 flex 样式: {spa_cleanup_style}"
        assert spa_cleanup_style["keepBg"] == "rgb(254, 243, 199)", f"SPA 切入 projects.html 后选中 .gw-cleanup-option 背景色不符: {spa_cleanup_style}"
        assert spa_cleanup_style["keepBorder"] == "rgb(154, 109, 32)", f"SPA 切入 projects.html 后选中 .gw-cleanup-option 边框色不符: {spa_cleanup_style}"
        assert spa_cleanup_style["keepTitleColor"] == "rgb(120, 53, 15)", f"SPA 切入 projects.html 后选中标题色不符: {spa_cleanup_style}"
        assert spa_cleanup_style["delBg"] == "rgb(248, 250, 252)", f"SPA 切入 projects.html 后未选中 .gw-cleanup-option 背景色不符: {spa_cleanup_style}"
        assert spa_cleanup_style["delTitleColor"] == "rgb(185, 28, 28)", f"SPA 切入 projects.html 后删除选项标题色不符: {spa_cleanup_style}"
        results["projects_spa_cleanup_style"] = spa_cleanup_style

        proj_modal_page = ctx.new_page()
        proj_modal_page.add_init_script("""
            localStorage.setItem('studio_theme', 'light');
            localStorage.setItem('canvas_theme', 'light');
            localStorage.setItem('theme', 'light');
        """)
        proj_modal_page.goto(f"{origin}/static/pages/projects.html#gw_trusted={issue_bootstrap_ticket()}", wait_until="domcontentloaded", timeout=30000)
        proj_modal_page.wait_for_function("() => !!(window.WorkbenchProjects && window.WorkbenchProjects.confirmAction)", timeout=15000)
        proj_modal_page.evaluate("() => window.WorkbenchProjects.confirmAction('trash', 'qin803-probe-proj', 'QIN-803 测试工程', 1)")
        proj_modal_page.wait_for_function("() => !!document.querySelector('#projectActionModal.open')", timeout=10000)
        proj_modal_page.wait_for_timeout(120)
        del_modal_check = proj_modal_page.evaluate("""() => {
            const modal = document.getElementById('projectActionModal');
            const dialog = document.getElementById('projectActionModalDialog');
            const keepOpt = document.getElementById('actionCleanupOptionKeep');
            const delOpt = document.getElementById('actionCleanupOptionDelete');
            const keepTitle = keepOpt ? keepOpt.querySelector('.gw-cleanup-option-title') : null;
            const delTitle = delOpt ? delOpt.querySelector('.gw-cleanup-option-title') : null;
            const rect = dialog ? dialog.getBoundingClientRect() : null;
            return {
                isOpen: modal ? modal.classList.contains('open') : false,
                modalDisplay: modal ? getComputedStyle(modal).display : null,
                keepDisplay: keepOpt ? getComputedStyle(keepOpt).display : null,
                keepBg: keepOpt ? getComputedStyle(keepOpt).backgroundColor : null,
                keepBorder: keepOpt ? getComputedStyle(keepOpt).borderColor : null,
                keepTitleColor: keepTitle ? getComputedStyle(keepTitle).color : null,
                delDisplay: delOpt ? getComputedStyle(delOpt).display : null,
                delBg: delOpt ? getComputedStyle(delOpt).backgroundColor : null,
                delTitleColor: delTitle ? getComputedStyle(delTitle).color : null,
                dialogRight: rect ? Math.round(rect.right) : null,
                dialogWidth: rect ? Math.round(rect.width) : null,
                cw: document.documentElement.clientWidth,
                sw: document.documentElement.scrollWidth,
            };
        }""")
        assert del_modal_check["isOpen"] and del_modal_check["modalDisplay"] != "none", f"删除项目弹窗未打开: {del_modal_check}"
        assert del_modal_check["keepDisplay"] == "flex", f".gw-cleanup-option 未命中 flex 布局样式（样式可能丢失）: {del_modal_check}"
        assert del_modal_check["keepBg"] == "rgb(254, 243, 199)", f"亮色选中态 .gw-cleanup-option 背景色不符: {del_modal_check}"
        assert del_modal_check["keepBorder"] == "rgb(154, 109, 32)", f"亮色选中态 .gw-cleanup-option 边框色不符: {del_modal_check}"
        assert del_modal_check["keepTitleColor"] == "rgb(120, 53, 15)", f"亮色选中态标题色不符: {del_modal_check}"
        assert del_modal_check["delDisplay"] == "flex", f"未选中 .gw-cleanup-option 未命中 flex 样式: {del_modal_check}"
        assert del_modal_check["delBg"] == "rgb(248, 250, 252)", f"亮色未选中 .gw-cleanup-option 背景色不符: {del_modal_check}"
        assert del_modal_check["delTitleColor"] == "rgb(185, 28, 28)", f"亮色删除选项标题色不符: {del_modal_check}"
        assert del_modal_check["sw"] <= del_modal_check["cw"] + 2 and del_modal_check["dialogRight"] <= del_modal_check["cw"] + 2, f"删除项目弹窗打开态几何溢出: {del_modal_check}"
        proj_modal_page.set_viewport_size({"width": 724, "height": 900})
        proj_modal_page.wait_for_timeout(100)
        del_modal_724 = proj_modal_page.evaluate("""() => {
            const d = document.getElementById('projectActionModalDialog');
            const r = d.getBoundingClientRect();
            return { sw: document.documentElement.scrollWidth, cw: document.documentElement.clientWidth, right: Math.round(r.right), width: Math.round(r.width) };
        }""")
        assert del_modal_724["sw"] <= del_modal_724["cw"] + 2 and del_modal_724["right"] <= del_modal_724["cw"] + 2, f"724px 删除项目弹窗几何溢出: {del_modal_724}"
        proj_modal_page.click("#actionModalCancelBtn")
        proj_modal_page.wait_for_function("() => !document.querySelector('#projectActionModal.open')", timeout=5000)
        proj_modal_page.close()
        results["delete_modal_light"] = {"w1440": del_modal_check, "w724": del_modal_724}

        # ---- 3. AC1 架构兜底验证：拦截带 body <style> 的合成页面，验证 workbench-shell.js 收集并切离清理 ----
        def handle_synthetic(route):
            route.fulfill(
                status=200,
                content_type="text/html; charset=utf-8",
                body="""<!DOCTYPE html><html><head><title>Synthetic</title></head>
                <body><div id="syntheticWorkspace" class="app-shell-workspace"><p id="synTarget">ok</p></div>
                <style id="gwSyntheticBodyStyle">#synTarget { color: rgb(12, 34, 56) !important; }</style>
                </body></html>""",
            )
        page.route("**/static/pages/__qin803_synthetic_body_style.html", handle_synthetic)
        spa_navigate(page, "__qin803_synthetic_body_style.html")
        syn_check = page.evaluate("""() => {
            const styleEl = document.head.querySelector('style#gwSyntheticBodyStyle[data-gw-route-style="1"]');
            const color = getComputedStyle(document.getElementById('synTarget')).color;
            return { injected: !!styleEl, color };
        }""")
        assert syn_check["injected"], f"workbench-shell.js 未兜底收集 body 内联 <style>: {syn_check}"
        assert syn_check["color"] == "rgb(12, 34, 56)", f"兜底收集的 body <style> 未生效: {syn_check}"
        page.unroute("**/static/pages/__qin803_synthetic_body_style.html")

        # 切离合成页至 assets.html 确认自动清理
        spa_navigate(page, "assets.html")
        cleaned = page.evaluate("() => !document.head.querySelector('style#gwSyntheticBodyStyle')")
        assert cleaned, "切离合成页后 data-gw-route-style 未被清理"

        # ---- 4. B2: SPA 切入 assets.html 后真实打开「未归属」弹窗验证 gwQin783UnassignedInbox 计算样式与切离清理 ----
        page.evaluate("() => window.GWUnassignedInbox && window.GWUnassignedInbox.open()")
        page.wait_for_selector('.unassigned-inbox-panel[role="dialog"]', state="visible", timeout=10000)
        page.wait_for_timeout(120)
        inbox_modal_check = page.evaluate("""() => {
            const scrim = document.querySelector('.unassigned-inbox-scrim');
            const panel = document.querySelector('.unassigned-inbox-panel[role="dialog"]');
            const rect = panel ? panel.getBoundingClientRect() : null;
            return {
                scrimPos: scrim ? getComputedStyle(scrim).position : null,
                panelDisplay: panel ? getComputedStyle(panel).display : null,
                panelBg: panel ? getComputedStyle(panel).backgroundColor : null,
                panelBorder: panel ? getComputedStyle(panel).borderColor : null,
                panelColor: panel ? getComputedStyle(panel).color : null,
                panelRight: rect ? Math.round(rect.right) : null,
                cw: document.documentElement.clientWidth,
                sw: document.documentElement.scrollWidth,
            };
        }""")
        assert inbox_modal_check["scrimPos"] == "fixed", f"未归属弹窗遮罩未命中 fixed 定位样式: {inbox_modal_check}"
        assert inbox_modal_check["panelDisplay"] == "flex", f"未归属弹窗面板未命中 flex 样式: {inbox_modal_check}"
        assert is_light_rgb(parse_rgb(inbox_modal_check["panelBg"])), f"亮色未归属弹窗面板底色非浅色: {inbox_modal_check}"
        assert is_dark_rgb(parse_rgb(inbox_modal_check["panelColor"])), f"亮色未归属弹窗文字非深色: {inbox_modal_check}"
        assert inbox_modal_check["sw"] <= inbox_modal_check["cw"] + 2, f"未归属弹窗打开态水平溢出: {inbox_modal_check}"
        page.locator('.unassigned-inbox-head button').first.click()
        page.wait_for_function("() => { const s = document.querySelector('.unassigned-inbox-scrim'); return !s || s.hidden || getComputedStyle(s).display === 'none'; }", timeout=5000)
        results["unassigned_inbox_modal_light"] = inbox_modal_check

        # ---- 5. B3: AC3 亮色模式资产总览（等待内嵌页桥接就绪后走真实用户点击交互链路，不依赖未就绪兜底）----
        def wait_asset_vault_ready(target_page):
            target_page.wait_for_function("""() => {
                const frame = document.getElementById('assetVaultFrame');
                const cw = frame && frame.contentWindow;
                const doc = frame && frame.contentDocument;
                const overview = document.getElementById('assetSidebarOverview');
                const inboxBtn = document.querySelector('#assetCategories [data-asset-tree-entry="mine:inbox"]');
                return !!(
                    cw && cw.GWAssetTreeBridge && typeof cw.GWAssetTreeBridge.activate === 'function'
                    && doc && doc.querySelector('#assetBoardTabs [data-tab="registry"]')
                    && overview && overview.getAttribute('aria-pressed') === 'true'
                    && inboxBtn
                );
            }""", timeout=15000)

        wait_asset_vault_ready(page)
        # 先真实点击侧栏「收集箱」入口取消总览选中态（桥接已就绪，验证真实切换而非未就绪报错兜底）
        page.locator('#assetCategories [data-asset-tree-entry="mine:inbox"]').first.click()
        page.wait_for_function("() => document.getElementById('assetSidebarOverview')?.getAttribute('aria-pressed') === 'false'", timeout=5000)
        page.wait_for_timeout(150)
        light_inactive = page.evaluate("""() => {
            const card = document.querySelector('#assetVaultSidebar .asset-shell-overview-card');
            const btn = document.getElementById('assetSidebarOverview');
            const icon = btn ? btn.querySelector('svg, i') : null;
            const label = btn ? btn.querySelector('span') : null;
            const statusEl = document.getElementById('assetVaultStatus');
            return {
                pressed: btn ? btn.getAttribute('aria-pressed') : null,
                hasActiveClass: card ? card.classList.contains('is-active') : null,
                statusText: statusEl ? (statusEl.textContent || '').trim() : '',
                bg: card ? getComputedStyle(card).backgroundColor : null,
                border: card ? getComputedStyle(card).borderColor : null,
                text: label ? getComputedStyle(label).color : null,
                iconColor: icon ? getComputedStyle(icon).color : null,
                iconTag: icon ? icon.tagName.toLowerCase() : null,
            };
        }""")
        assert "尚未就绪" not in light_inactive["statusText"] and "失败" not in light_inactive["statusText"], f"亮色点击收集箱时桥接未就绪出现告警: {light_inactive}"
        # 再真实点击 #assetSidebarOverview 触发选中态
        page.click("#assetSidebarOverview")
        page.wait_for_function("() => document.getElementById('assetSidebarOverview')?.getAttribute('aria-pressed') === 'true'", timeout=5000)
        page.wait_for_timeout(120)
        light_active = page.evaluate("""() => {
            const frame = document.getElementById('assetVaultFrame');
            const card = document.querySelector('#assetVaultSidebar .asset-shell-overview-card');
            const btn = document.getElementById('assetSidebarOverview');
            const icon = btn ? btn.querySelector('svg, i') : null;
            const label = btn ? btn.querySelector('span') : null;
            return {
                frameBg: frame ? getComputedStyle(frame).backgroundColor : null,
                pressed: btn ? btn.getAttribute('aria-pressed') : null,
                hasActiveClass: card ? card.classList.contains('is-active') : null,
                bg: card ? getComputedStyle(card).backgroundColor : null,
                border: card ? getComputedStyle(card).borderColor : null,
                text: label ? getComputedStyle(label).color : null,
                iconColor: icon ? getComputedStyle(icon).color : null,
                iconTag: icon ? icon.tagName.toLowerCase() : null,
            };
        }""")
        assert light_inactive["pressed"] == "false" and not light_inactive["hasActiveClass"], f"亮色取消总览选中态失败: {light_inactive}"
        assert light_active["pressed"] == "true" and light_active["hasActiveClass"], f"亮色真实点击总览未激活选中态: {light_active}"
        assert is_light_rgb(parse_rgb(light_active["frameBg"])), f"亮色 #assetVaultFrame 非浅色: {light_active}"
        assert is_light_rgb(parse_rgb(light_inactive["bg"])), f"亮色资产总览未选中态底色非浅色: {light_inactive}"
        assert is_light_rgb(parse_rgb(light_active["bg"])), f"亮色资产总览选中态底色非浅色: {light_active}"
        assert light_active["bg"] != light_inactive["bg"], f"亮色资产总览选中态与未选中态不可区分: {light_active} vs {light_inactive}"
        assert is_dark_rgb(parse_rgb(light_inactive["text"])), f"亮色未选中态文字非深色: {light_inactive}"
        assert is_dark_rgb(parse_rgb(light_active["text"])), f"亮色选中态文字非深色: {light_active}"
        assert light_active["iconTag"] == "svg", f"Lucide 图标未渲染为 svg: {light_active}"
        assert light_active["iconColor"] == "rgb(117, 85, 28)", f"亮色选中态 svg 图标未命中 --gold-primary: {light_active}"
        assert light_inactive["iconColor"] == "rgb(117, 85, 28)", f"亮色未选中态 svg 图标未命中 --gold-primary: {light_inactive}"
        results["assets_light_click"] = {"inactive": light_inactive, "active": light_active}

        # ---- 6. B4: AC2 首帧/早期动画帧零黑闪探针（F5 冷加载）+ 骨架屏阻断外部 CSS 窗口探针 ----
        first_frame_report = {}
        cold_targets = [
            ("assets_f5", f"{origin}/static/pages/assets.html#gw_trusted={issue_bootstrap_ticket()}", "vaultBg"),
            ("storyboard_f5", f"{origin}/static/pages/storyboard.html?view=canvas#gw_trusted={issue_bootstrap_ticket()}", "canvasBg"),
            ("asset_embed_f5", f"{origin}/static/embeds/asset-manager.html?embedded=1&vault=1", "skeletonBg"),
            ("canvas_embed_f5", f"{origin}/static/embeds/canvas-list.html?embedded=1&layout=overview", "bodyBg"),
        ]
        for label, url, target_field in cold_targets:
            ff_page = ctx.new_page()
            ff_page.add_init_script(FIRST_FRAME_RECORDER_JS)
            ff_page.goto(url, wait_until="domcontentloaded", timeout=30000)
            ff_page.wait_for_function("() => (window.__qin803Frames || []).length >= 5", timeout=10000)
            frames = ff_page.evaluate("() => window.__qin803Frames")
            assert len(frames) >= 5, f"{label} 首帧采样不足: {frames}"
            for idx, fr in enumerate(frames):
                assert fr["theme"] == "light", f"{label} 第 {idx+1} 帧 theme 非 light: {fr}"
                if fr["bodyBg"] and fr["bodyBg"] != "rgba(0, 0, 0, 0)":
                    assert not is_black_flash_rgb(parse_rgb(fr["bodyBg"])), f"{label} 第 {idx+1} 帧 body 闪黑: {fr}"
                val = fr.get(target_field)
                if val and val != "rgba(0, 0, 0, 0)":
                    assert not is_black_flash_rgb(parse_rgb(val)), f"{label} 第 {idx+1} 帧 {target_field} 闪黑: {fr}"
                    assert is_light_rgb(parse_rgb(val)), f"{label} 第 {idx+1} 帧 {target_field} 非浅色: {fr}"
            first_frame_report[label] = {"frame_count": len(frames), "frame1": frames[0], "frameLast": frames[-1]}
            ff_page.close()

        # 关键防回归探针（覆盖 M3）：阻断外链页面 CSS 与模块 JS，锁住首屏骨架屏窗口避免 401 覆写 #assetManagerRoot，验证 .asset-boot-skeleton 自身内联规则即浅色
        pre_css_ctx = browser.new_context(viewport={"width": 1440, "height": 900})
        pre_css_page = pre_css_ctx.new_page()
        pre_css_page.add_init_script("""
            localStorage.setItem('studio_theme', 'light');
            sessionStorage.removeItem('gw_asset_registry_snapshot_v1');
        """)
        pre_css_page.route("**/css/pages/**", lambda route: route.abort())
        pre_css_page.route("**/js/modules/**", lambda route: route.abort())
        pre_css_page.goto(f"{origin}/static/embeds/asset-manager.html?embedded=1&vault=1", wait_until="domcontentloaded", timeout=30000)
        pre_css_skel = pre_css_page.evaluate("""() => {
            const sk = document.getElementById('assetManagerBootSkeleton');
            if (sk) sk.hidden = false;
            const cs = sk ? getComputedStyle(sk) : null;
            const strong = sk ? sk.querySelector('strong') : null;
            return {
                present: !!sk,
                theme: document.documentElement.getAttribute('data-theme'),
                bg: cs ? cs.backgroundColor : null,
                strongColor: strong ? getComputedStyle(strong).color : null,
            };
        }""")
        assert pre_css_skel["present"], f"外链页面 CSS 加载前 #assetManagerBootSkeleton 缺失: {pre_css_skel}"
        assert pre_css_skel["theme"] == "light", f"asset-manager.html 加载早期未初始化 light: {pre_css_skel}"
        assert is_light_rgb(parse_rgb(pre_css_skel["bg"])), f"外链页面 CSS 加载前 .asset-boot-skeleton 闪黑: {pre_css_skel}"
        assert is_dark_rgb(parse_rgb(pre_css_skel["strongColor"])), f"外链 CSS 加载前骨架标题非深色: {pre_css_skel}"
        first_frame_report["asset_embed_pre_vault_css"] = pre_css_skel
        pre_css_ctx.close()
        results["first_frame_ac2"] = first_frame_report

        # ---- 7. B3: AC3 暗色模式真实点击零回归 + 金色边/发光断言 ----
        dark_ctx = browser.new_context(viewport={"width": 1440, "height": 900})
        dark_page = dark_ctx.new_page()
        dark_page.add_init_script("""
            localStorage.setItem('studio_theme', 'dark');
            localStorage.setItem('canvas_theme', 'dark');
            localStorage.setItem('theme', 'dark');
        """)
        dark_page.goto(f"{origin}/static/pages/assets.html#gw_trusted={issue_bootstrap_ticket()}", wait_until="domcontentloaded", timeout=30000)
        wait_asset_vault_ready(dark_page)
        dark_page.locator('#assetCategories [data-asset-tree-entry="mine:inbox"]').first.click()
        dark_page.wait_for_function("() => document.getElementById('assetSidebarOverview')?.getAttribute('aria-pressed') === 'false'", timeout=5000)
        dark_page.wait_for_timeout(150)
        dark_inactive = dark_page.evaluate("""() => {
            const frame = document.getElementById('assetVaultFrame');
            const card = document.querySelector('#assetVaultSidebar .asset-shell-overview-card');
            const btn = document.getElementById('assetSidebarOverview');
            const statusEl = document.getElementById('assetVaultStatus');
            return {
                theme: document.documentElement.getAttribute('data-theme'),
                frameBg: frame ? getComputedStyle(frame).backgroundColor : null,
                pressed: btn ? btn.getAttribute('aria-pressed') : null,
                statusText: statusEl ? (statusEl.textContent || '').trim() : '',
                bg: card ? getComputedStyle(card).backgroundColor : null,
            };
        }""")
        assert "尚未就绪" not in dark_inactive["statusText"] and "失败" not in dark_inactive["statusText"], f"暗色点击收集箱时桥接未就绪出现告警: {dark_inactive}"
        dark_page.click("#assetSidebarOverview")
        dark_page.wait_for_function("() => document.getElementById('assetSidebarOverview')?.getAttribute('aria-pressed') === 'true'", timeout=5000)
        dark_page.wait_for_timeout(120)
        dark_active = dark_page.evaluate("""() => {
            const card = document.querySelector('#assetVaultSidebar .asset-shell-overview-card');
            const btn = document.getElementById('assetSidebarOverview');
            const icon = btn ? btn.querySelector('svg, i') : null;
            return {
                pressed: btn ? btn.getAttribute('aria-pressed') : null,
                hasActiveClass: card ? card.classList.contains('is-active') : null,
                bg: card ? getComputedStyle(card).backgroundColor : null,
                border: card ? getComputedStyle(card).borderColor : null,
                boxShadow: card ? getComputedStyle(card).boxShadow : null,
                iconColor: icon ? getComputedStyle(icon).color : null,
            };
        }""")
        assert dark_inactive["theme"] == "dark", f"暗色模式主题异常: {dark_inactive}"
        assert is_dark_rgb(parse_rgb(dark_inactive["frameBg"])), f"暗色模式 #assetVaultFrame 退化: {dark_inactive}"
        assert is_dark_rgb(parse_rgb(dark_inactive["bg"])), f"暗色模式未选中态底色异常: {dark_inactive}"
        assert dark_active["pressed"] == "true" and dark_active["hasActiveClass"], f"暗色模式真实点击未激活总览: {dark_active}"
        dark_border_rgb = parse_rgb(dark_active["border"])
        assert dark_border_rgb is not None and dark_border_rgb[0] >= 180 and dark_border_rgb[1] >= 150, f"暗色选中态金色边退化: {dark_active}"
        assert "223, 195, 132" in (dark_active["boxShadow"] or ""), f"暗色选中态金色发光 box-shadow 退化: {dark_active}"
        assert dark_active["iconColor"] == "rgb(223, 195, 132)", f"暗色选中态 svg 图标金色退化: {dark_active}"
        results["assets_dark_click"] = {"inactive": dark_inactive, "active": dark_active}

        # ---- 8. B4: AC4 四宽 (724 / 900 / 1440 / 1920) × 双主题数值回读 + 弹窗打开态几何校验 ----
        widths = [724, 900, 1440, 1920]
        check_pages = ["assets.html", "storyboard.html", "settings.html", "projects.html"]
        viewport_matrix = {}
        modal_geometry = {}
        for theme_name, target_page in [("light", page), ("dark", dark_page)]:
            viewport_matrix[theme_name] = {}
            for w in widths:
                target_page.set_viewport_size({"width": w, "height": 900})
                viewport_matrix[theme_name][str(w)] = {}
                for pfile in check_pages:
                    spa_navigate(target_page, pfile)
                    metrics = target_page.evaluate("""() => ({
                        sw: document.documentElement.scrollWidth,
                        cw: document.documentElement.clientWidth,
                    })""")
                    assert metrics["sw"] <= metrics["cw"] + 2, f"{theme_name}@{w}px {pfile} 发生水平溢出: {metrics}"
                    viewport_matrix[theme_name][str(w)][pfile] = metrics

                    if theme_name == "light" and w in (724, 1440) and pfile == "assets.html":
                        target_page.evaluate("() => window.GWUnassignedInbox && window.GWUnassignedInbox.open()")
                        target_page.wait_for_selector('.unassigned-inbox-panel[role="dialog"]', state="visible", timeout=5000)
                        gm = target_page.evaluate("""() => {
                            const p = document.querySelector('.unassigned-inbox-panel[role="dialog"]');
                            const r = p.getBoundingClientRect();
                            return { sw: document.documentElement.scrollWidth, cw: document.documentElement.clientWidth, right: Math.round(r.right), width: Math.round(r.width) };
                        }""")
                        assert gm["sw"] <= gm["cw"] + 2 and gm["right"] <= gm["cw"] + 2, f"light@{w}px 未归属弹窗几何溢出: {gm}"
                        modal_geometry[f"unassigned_inbox_light_{w}"] = gm
                        target_page.locator('.unassigned-inbox-head button').first.click()
                        target_page.wait_for_function("() => { const s = document.querySelector('.unassigned-inbox-scrim'); return !s || s.hidden || getComputedStyle(s).display === 'none'; }", timeout=5000)

        results["viewport_matrix"] = viewport_matrix
        results["modal_geometry"] = modal_geometry

        ctx.close()
        dark_ctx.close()
    finally:
        browser.close()
        server.should_exit = True

print("QIN803_BROWSER_OK:" + json.dumps(results, ensure_ascii=False))
`;

test(
  'QIN-803 真实浏览器行为验收: AC1-AC4 亮/暗双主题、首帧防闪、弹窗计算样式、真实点击与四宽数值矩阵',
  { skip: BROWSER_SKIP_REASON, timeout: 180_000 },
  async () => {
    const res = await runPythonSuite(BROWSER_VERIFICATION_PY, 170_000);
    assert.equal(
      res.code,
      0,
      `真实浏览器验收失败 (exit=${res.code})\nstdout:\n${res.stdout}\nstderr:\n${res.stderr}`,
    );
    assert.ok(
      res.stdout.includes('QIN803_BROWSER_OK:'),
      `未收到浏览器验收通过标记\nstdout:\n${res.stdout}\nstderr:\n${res.stderr}`,
    );
    if (process.env.QIN803_PRINT_METRICS === '1') {
      const line = res.stdout.split(/\r?\n/).find((l) => l.startsWith('QIN803_BROWSER_OK:'));
      if (line) console.log(line);
    }
  },
);
