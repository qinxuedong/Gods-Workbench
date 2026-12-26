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

        # ---- 1. 亮色模式 SPA 切页全 8 页样式生效与清理 + 兜底 body style 收集 ----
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

        # AC1: 从首页 SPA 导航至其余壳层页面，核验 routeStyles 注入与切换清理
        spa_targets = [
            ("assets.html", "gwQin772InlineLight", "gwQin783UnassignedInbox"),
            ("storyboard.html", "gwQin772InlineLight", None),
            ("projects.html", "gwQin772InlineLight", ".gw-cleanup-option"),
            ("settings.html", "gwQin772InlineLight", ".gw-projects-root-card"),
            ("agents.html", "gwQin772InlineLight", None),
            ("collab.html", "gwQin772InlineLight", None),
            ("index.html", "gwQin772InlineLight", None),
        ]
        spa_report = {}
        for target_file, id_a, extra_check in spa_targets:
            spa_navigate(page, target_file)
            info = page.evaluate("""([idA, extraCheck]) => {
                const routeStyles = [...document.head.querySelectorAll('style[data-gw-route-style="1"]')];
                const hasIdA = routeStyles.some(el => el.id === idA);
                let hasExtra = true;
                if (extraCheck) {
                    if (extraCheck.startsWith('.')) {
                        hasExtra = routeStyles.some(el => (el.textContent || '').includes(extraCheck));
                    } else {
                        hasExtra = routeStyles.some(el => el.id === extraCheck);
                    }
                }
                const staleAssetsInbox = !location.pathname.endsWith('/assets.html')
                    && !!document.head.querySelector('style#gwQin783UnassignedInbox[data-gw-route-style="1"]');
                return {
                    count: routeStyles.length,
                    hasIdA,
                    hasExtra,
                    staleAssetsInbox,
                    theme: document.documentElement.getAttribute('data-theme'),
                };
            }""", [id_a, extra_check])
            assert info["hasIdA"], f"SPA 切入 {target_file} 后缺少 #{id_a}: {info}"
            assert info["hasExtra"], f"SPA 切入 {target_file} 后缺少 {extra_check}: {info}"
            assert not info["staleAssetsInbox"], f"切离 assets.html 后仍残留 gwQin783UnassignedInbox: {info}"
            spa_report[target_file] = info

        # AC1 架构兜底验证：拦截一次带 body <style> 的合成页面，验证 workbench-shell.js 仍能收集并切离清理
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

        # 切离合成页后确认自动清理
        spa_navigate(page, "assets.html")
        cleaned = page.evaluate("() => !document.head.querySelector('style#gwSyntheticBodyStyle')")
        assert cleaned, "切离合成页后 data-gw-route-style 未被清理"

        # ---- 2. AC2 & AC3: 亮色模式资产库（SPA 切入态）----
        assets_light = page.evaluate("""() => {
            const frame = document.getElementById('assetVaultFrame');
            const card = document.querySelector('#assetVaultSidebar .asset-shell-overview-card');
            const btn = document.getElementById('assetSidebarOverview');
            const icon = btn ? btn.querySelector('svg, i') : null;
            const label = btn ? btn.querySelector('span') : null;
            if (!card || !btn) return { error: 'missing card or btn' };

            card.classList.add('is-active');
            const activeBg = getComputedStyle(card).backgroundColor;
            const activeText = label ? getComputedStyle(label).color : getComputedStyle(btn).color;
            const iconColor = icon ? getComputedStyle(icon).color : null;
            const iconTag = icon ? icon.tagName.toLowerCase() : null;

            card.classList.remove('is-active', 'active');
            const inactiveBg = getComputedStyle(card).backgroundColor;
            const inactiveText = label ? getComputedStyle(label).color : getComputedStyle(btn).color;

            return {
                frameBg: frame ? getComputedStyle(frame).backgroundColor : null,
                activeBg,
                inactiveBg,
                activeText,
                inactiveText,
                iconColor,
                iconTag,
            };
        }""")
        assert is_light_rgb(parse_rgb(assets_light["frameBg"])), f"亮色 SPA 切入资产库 #assetVaultFrame 仍为暗底: {assets_light}"
        assert is_light_rgb(parse_rgb(assets_light["activeBg"])), f"亮色资产总览选中态底色非浅色: {assets_light}"
        assert is_light_rgb(parse_rgb(assets_light["inactiveBg"])), f"亮色资产总览未选中态底色非浅色: {assets_light}"
        assert assets_light["activeBg"] != assets_light["inactiveBg"], f"资产总览选中态与未选中态不可区分: {assets_light}"
        assert is_dark_rgb(parse_rgb(assets_light["activeText"])), f"亮色资产总览选中态文字非深色: {assets_light}"
        assert is_dark_rgb(parse_rgb(assets_light["inactiveText"])), f"亮色资产总览未选中态文字非深色: {assets_light}"
        assert assets_light["iconColor"] == "rgb(117, 85, 28)", f"亮色资产总览图标未命中 --gold-primary: {assets_light}"
        results["assets_light_spa"] = assets_light

        # ---- 3. AC2: 亮色模式画布/工具页（SPA 切入态）----
        spa_navigate(page, "storyboard.html")
        sb_light = page.evaluate("""() => {
            const frame = document.querySelector('.canvas-overview-frame');
            return {
                frameBg: frame ? getComputedStyle(frame).backgroundColor : null,
                bodyBg: getComputedStyle(document.body).backgroundColor,
            };
        }""")
        assert is_light_rgb(parse_rgb(sb_light["frameBg"])), f"亮色 SPA 切入画布/工具 .canvas-overview-frame 仍为暗底: {sb_light}"
        results["storyboard_light_spa"] = sb_light

        # ---- 4. AC2: asset-manager.html 骨架屏与 canvas-list.html 亮色直出验证 ----
        embed_page = ctx.new_page()
        embed_page.add_init_script("""
            localStorage.setItem('studio_theme', 'light');
            sessionStorage.removeItem('gw_asset_registry_snapshot_v1');
        """)
        embed_page.goto(f"{origin}/static/embeds/asset-manager.html?embedded=1&vault=1", wait_until="domcontentloaded", timeout=30000)
        skel_light = embed_page.evaluate("""() => {
            const sk = document.getElementById('assetManagerBootSkeleton');
            if (sk) sk.hidden = false;
            const cs = sk ? getComputedStyle(sk) : null;
            const strong = sk ? sk.querySelector('strong') : null;
            const span = sk ? sk.querySelector('span') : null;
            return {
                theme: document.documentElement.getAttribute('data-theme'),
                bg: cs ? cs.backgroundColor : null,
                strongColor: strong ? getComputedStyle(strong).color : null,
                spanColor: span ? getComputedStyle(span).color : null,
            };
        }""")
        assert skel_light["theme"] == "light", f"asset-manager.html 未在首帧初始化 light 主题: {skel_light}"
        assert is_light_rgb(parse_rgb(skel_light["bg"])), f"asset-manager.html 亮色骨架屏仍闪黑: {skel_light}"
        assert is_dark_rgb(parse_rgb(skel_light["strongColor"])), f"asset-manager.html 亮色骨架标题文字非深色: {skel_light}"
        results["asset_embed_skeleton_light"] = skel_light

        embed_page.goto(f"{origin}/static/embeds/canvas-list.html?embedded=1&layout=overview", wait_until="domcontentloaded", timeout=30000)
        canvas_embed_light = embed_page.evaluate("""() => ({
            theme: document.documentElement.getAttribute('data-theme'),
            bodyBg: getComputedStyle(document.body).backgroundColor,
        })""")
        assert canvas_embed_light["theme"] == "light", f"canvas-list.html 未在首帧初始化 light 主题: {canvas_embed_light}"
        assert is_light_rgb(parse_rgb(canvas_embed_light["bodyBg"])), f"canvas-list.html 亮色首帧背景非浅色: {canvas_embed_light}"
        results["canvas_embed_light"] = canvas_embed_light
        embed_page.close()

        # ---- 5. AC3 暗色模式零回归 ----
        dark_ctx = browser.new_context(viewport={"width": 1440, "height": 900})
        dark_page = dark_ctx.new_page()
        dark_page.add_init_script("""
            localStorage.setItem('studio_theme', 'dark');
            localStorage.setItem('canvas_theme', 'dark');
            localStorage.setItem('theme', 'dark');
        """)
        ticket2 = issue_bootstrap_ticket()
        dark_page.goto(f"{origin}/static/pages/assets.html#gw_trusted={ticket2}", wait_until="domcontentloaded", timeout=30000)
        dark_page.wait_for_timeout(300)
        assets_dark = dark_page.evaluate("""() => {
            const frame = document.getElementById('assetVaultFrame');
            const card = document.querySelector('#assetVaultSidebar .asset-shell-overview-card');
            card.classList.remove('is-active', 'active');
            const inactiveBg = getComputedStyle(card).backgroundColor;
            card.classList.add('is-active');
            const activeBg = getComputedStyle(card).backgroundColor;
            const activeBorder = getComputedStyle(card).borderColor;
            return {
                theme: document.documentElement.getAttribute('data-theme'),
                frameBg: frame ? getComputedStyle(frame).backgroundColor : null,
                inactiveBg,
                activeBg,
                activeBorder,
            };
        }""")
        assert assets_dark["theme"] == "dark", f"暗色模式主题异常: {assets_dark}"
        assert is_dark_rgb(parse_rgb(assets_dark["frameBg"])), f"暗色模式 #assetVaultFrame 退化: {assets_dark}"
        assert is_dark_rgb(parse_rgb(assets_dark["inactiveBg"])), f"暗色模式资产总览未选中态底色异常: {assets_dark}"
        results["assets_dark"] = assets_dark

        # ---- 6. AC4 四宽 (724 / 900 / 1440 / 1920) × 双主题无水平溢出 ----
        widths = [724, 900, 1440, 1920]
        check_pages = ["assets.html", "storyboard.html", "settings.html", "projects.html"]
        overflow_ok = {}
        for theme_name, target_page in [("light", page), ("dark", dark_page)]:
            overflow_ok[theme_name] = {}
            for w in widths:
                target_page.set_viewport_size({"width": w, "height": 900})
                for pfile in check_pages:
                    spa_navigate(target_page, pfile)
                    metrics = target_page.evaluate("""() => ({
                        sw: document.documentElement.scrollWidth,
                        cw: document.documentElement.clientWidth,
                    })""")
                    assert metrics["sw"] <= metrics["cw"] + 2, f"{theme_name}@{w}px {pfile} 发生水平溢出: {metrics}"
                overflow_ok[theme_name][str(w)] = "ok"
        results["viewport_matrix"] = overflow_ok

        ctx.close()
        dark_ctx.close()
    finally:
        browser.close()
        server.should_exit = True

print("QIN803_BROWSER_OK:" + json.dumps(results, ensure_ascii=False))
`;

test(
  'QIN-803 真实浏览器行为验收: AC1-AC4 亮/暗双主题、四宽矩阵、SPA 切页零黑闪与资产总览图标适配',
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
  },
);
