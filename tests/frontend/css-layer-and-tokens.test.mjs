import { readCssAggregate } from './css-aggregate.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const REPO_ROOT = path.resolve(__dirname, '../..');

const readRepo = (rel) => fs.readFileSync(path.join(REPO_ROOT, rel), 'utf8');

function walkFiles(dirRel, exts, skipVendor = true) {
  const results = [];
  const rootAbs = path.join(REPO_ROOT, dirRel);
  const stack = [rootAbs];
  while (stack.length) {
    const current = stack.pop();
    for (const entry of fs.readdirSync(current, { withFileTypes: true })) {
      const full = path.join(current, entry.name);
      const rel = path.relative(REPO_ROOT, full).replace(/\\/g, '/');
      if (entry.isDirectory()) {
        if (skipVendor && (entry.name === 'vendor' || entry.name === 'node_modules')) continue;
        stack.push(full);
      } else if (exts.some((ext) => entry.name.endsWith(ext))) {
        results.push(rel);
      }
    }
  }
  return results.sort();
}

function stripCssComments(css) {
  return css.replace(/\/\*[\s\S]*?\*\//g, '');
}

function parseColor(raw) {
  const s = raw.trim().replace(/\s*!important\s*$/i, '');
  const hex = s.match(/^#([0-9a-f]{6})$/i);
  if (hex) {
    const n = parseInt(hex[1], 16);
    return [(n >> 16) & 255, (n >> 8) & 255, n & 255];
  }
  const rgb = s.match(/^rgb\(\s*(\d+)\s*,\s*(\d+)\s*,\s*(\d+)\s*\)$/i);
  if (rgb) {
    return [Number(rgb[1]), Number(rgb[2]), Number(rgb[3])];
  }
  return null;
}

function relativeLuminance([r, g, b]) {
  const toLin = (v) => {
    const s = v / 255;
    return s <= 0.03928 ? s / 12.92 : Math.pow((s + 0.055) / 1.055, 2.4);
  };
  return 0.2126 * toLin(r) + 0.7152 * toLin(g) + 0.0722 * toLin(b);
}

function contrastRatio(c1, c2) {
  const l1 = relativeLuminance(c1);
  const l2 = relativeLuminance(c2);
  const hi = Math.max(l1, l2);
  const lo = Math.min(l1, l2);
  return (hi + 0.05) / (lo + 0.05);
}

function resolveTokenColor(block, tokenName, depth = 0) {
  if (depth > 5) return null;
  const re = new RegExp(`${tokenName.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\s*:\\s*([^;]+);`);
  const m = block.match(re);
  if (!m) return null;
  const raw = m[1].trim().replace(/\s*!important\s*$/i, '');
  const varRef = raw.match(/^var\(\s*(--[a-z0-9-]+)\s*(?:,|\))/i);
  if (varRef) return resolveTokenColor(block, varRef[1], depth + 1);
  return parseColor(raw);
}

test('AC1: hardware-tokens.css 声明唯一原生 @layer 顺序、完整明暗 --gw-* 语义真源且无历史日记注释', () => {
  const raw = readRepo('web/css/base/hardware-tokens.css');
  const clean = stripCssComments(raw).trim();
  assert.ok(
    clean.startsWith('@layer gw-reset, gw-tokens, gw-primitives, gw-components, gw-pages, gw-utilities;'),
    'hardware-tokens.css 首条有效语句必须声明全站唯一 @layer 顺序'
  );
  assert.match(clean, /@layer\s+gw-reset\s*\{/, 'hardware-tokens.css 必须包含 @layer gw-reset');
  assert.match(clean, /@layer\s+gw-tokens\s*\{/, 'hardware-tokens.css 必须包含 @layer gw-tokens');
  assert.match(clean, /html\[data-theme="light"\],\s*\r?\nhtml\[data-theme="light"\] body\s*\{/, '亮色真源必须在过渡期保持未分层覆盖');

  for (const stale of ['media_1788857338517.jpg', 'QIN-594', 'QIN-772']) {
    assert.ok(!raw.includes(stale), `hardware-tokens.css 不得残留历史注释或图片引用: ${stale}`);
  }

  const requiredTokens = [
    '--gw-surface-bg',
    '--gw-surface-panel',
    '--gw-surface-card',
    '--gw-surface-raised',
    '--gw-text',
    '--gw-text-muted',
    '--gw-border',
    '--gw-accent',
    '--gw-success',
    '--gw-warning',
    '--gw-error',
  ];
  const lightBlockMatch = clean.match(/html\[data-theme="light"\],\s*\r?\nhtml\[data-theme="light"\] body\s*\{([\s\S]*?)\}/);
  assert.ok(lightBlockMatch, '必须存在 html[data-theme="light"] 语义真源块');
  const lightBlock = lightBlockMatch[1];

  for (const token of requiredTokens) {
    assert.ok(clean.includes(`${token}:`), `暗色真源缺失核心 token: ${token}`);
    assert.ok(lightBlock.includes(`${token}:`), `亮色真源缺失核心 token: ${token}`);
  }

  const darkBg = resolveTokenColor(clean, '--gw-surface-bg');
  const darkText = resolveTokenColor(clean, '--gw-text');
  const darkMuted = resolveTokenColor(clean, '--gw-text-muted');
  assert.ok(darkBg && darkText && darkMuted, '暗色核心色板必须可解析');
  assert.ok(contrastRatio(darkText, darkBg) >= 4.5, '暗色正文对比度必须 >= 4.5:1');
  assert.ok(contrastRatio(darkMuted, darkBg) >= 4.5, '暗色次级文字对比度必须 >= 4.5:1');

  const lightBg = resolveTokenColor(lightBlock, '--gw-surface-bg');
  const lightText = resolveTokenColor(lightBlock, '--gw-text');
  const lightMuted = resolveTokenColor(lightBlock, '--gw-text-muted');
  assert.ok(lightBg && lightText && lightMuted, '亮色核心色板必须可解析');
  assert.ok(contrastRatio(lightText, lightBg) >= 4.5, '亮色正文对比度必须 >= 4.5:1');
  assert.ok(contrastRatio(lightMuted, lightBg) >= 4.5, '亮色次级文字对比度必须 >= 4.5:1');

  const designSystem = stripCssComments(readCssAggregate('web/css/base/hardware-design-system.css', REPO_ROOT));
  assert.doesNotMatch(designSystem, /@import\s+url\(['"]?\.\/hardware-tokens\.css['"]?\)/, 'hardware-design-system.css 不得重复 @import hardware-tokens.css');
  assert.match(designSystem, /@layer\s+gw-reset\s*\{/, 'hardware-design-system.css 全局 reset 必须纳入 @layer gw-reset');
});

test('AC2: theme.css 已物理删除，全库 web/ 零 --sf-*、零过期缓存串且页面 CSS 不重定义基础语义 Token', () => {
  assert.equal(fs.existsSync(path.join(REPO_ROOT, 'web/css/base/theme.css')), false, 'web/css/base/theme.css 必须已物理删除');

  const webFiles = walkFiles('web', ['.html', '.css', '.js']);
  for (const rel of webFiles) {
    const content = readRepo(rel);
    assert.ok(!content.includes('ui=20261011-final'), `${rel} 不得残留过期查询串 ui=20261011-final`);
    assert.ok(!/--sf-[a-z0-9-]+/i.test(content), `${rel} 不得残留已废弃的 --sf-* 变量`);
    if (rel.endsWith('.html')) {
      assert.doesNotMatch(content, /base\/theme\.css/, `${rel} 不得继续加载已下线的 base/theme.css`);
    }
  }

  const forbiddenPageTokens = /--gw-(?:surface-bg|surface-panel|surface-card|surface-raised|text|text-muted|text-faint|border|line-strong|accent|accent-hover|accent-soft|accent-ink|success|warning|error)\s*:/;
  for (const rel of walkFiles('web/css/pages', ['.css'])) {
    const clean = stripCssComments(readRepo(rel));
    assert.doesNotMatch(clean, forbiddenPageTokens, `页面 CSS ${rel} 不得重定义基础语义 --gw-* Token`);
  }

  for (const rel of walkFiles('web/css', ['.css'])) {
    const clean = stripCssComments(readRepo(rel));
    assert.doesNotMatch(clean, /(--[a-z0-9-]+)\s*:\s*var\(\s*\1(?:\s*,|\s*\))/i, `${rel} 不得存在 CSS 自定义属性自引用循环`);
    assert.doesNotMatch(clean, /var\(\s*(--gw-[a-z0-9-]+)\s*,\s*var\(\s*\1(?:\s*,|\s*\))/i, `${rel} 不得存在 var(--x, var(--x)) 同名自嵌套回退`);
  }

  // 不变量：禁止同一 CSS 规则块内重复声明同名 --gw-*，且禁止受控 JS 内联 CSS 出现同名自嵌套回退
  const checkRuleBlocks = (rel, cssText) => {
    const clean = stripCssComments(cssText);
    assert.doesNotMatch(clean, /var\(\s*(--gw-[a-z0-9-]+)\s*,\s*var\(\s*\1(?:\s*,|\s*\))/i, `${rel} 不得存在 var(--x, var(--x)) 同名自嵌套回退`);
    for (const m of clean.matchAll(/\{([^{}]+)\}/g)) {
      const seen = new Set();
      for (const decl of m[1].matchAll(/(?:^|;)\s*(--gw-[a-z0-9-]+)\s*:/gi)) {
        const name = decl[1].toLowerCase();
        assert.ok(!seen.has(name), `${rel} 同一规则块内不得重复声明 ${name}`);
        seen.add(name);
      }
    }
  };
  for (const rel of walkFiles('web/css', ['.css'])) {
    checkRuleBlocks(rel, readRepo(rel));
  }
  const drawerSrc = readRepo('web/js/modules/global-agent-drawer.js');
  const drawerCssMatch = drawerSrc.match(/const DRAWER_CSS = \[([\s\S]*?)\]\.join/);
  assert.ok(drawerCssMatch, 'global-agent-drawer.js 必须包含 DRAWER_CSS');
  checkRuleBlocks('web/js/modules/global-agent-drawer.js', drawerCssMatch[1]);
});

test('AC3: gw-primitives.css 满足体积/零 !important/零裸色/分层约束并接入全部 19 个 HTML', () => {
  const raw = readRepo('web/css/base/gw-primitives.css');
  const lines = raw.split(/\r?\n/);
  assert.ok(lines.length <= 200, `gw-primitives.css 行数 (${lines.length}) 不得超过 200 行`);

  const clean = stripCssComments(raw).trim();
  assert.ok(clean.startsWith('@layer gw-primitives {'), 'gw-primitives.css 必须全部包裹在 @layer gw-primitives 内');
  assert.ok(!/!important/i.test(clean), 'gw-primitives.css 不得包含任何 !important');
  assert.ok(!/#[0-9a-f]{3,8}\b/i.test(clean), 'gw-primitives.css 不得包含任何裸 hex 颜色');
  assert.ok(!/\b(?:rgb|rgba|hsl|hsla)\s*\(/i.test(clean), 'gw-primitives.css 不得包含任何裸 rgb/hsl 颜色');

  for (const cls of ['.gw-stack', '.gw-row', '.gw-cluster', '.gw-grid', '.gw-split', '.gw-sr-only', '.gw-truncate']) {
    assert.ok(clean.includes(cls), `gw-primitives.css 缺失语义布局原语: ${cls}`);
  }

  const htmlFiles = [
    ...walkFiles('web/pages', ['.html']),
    ...walkFiles('web/embeds', ['.html']),
    'web/asset-share.html',
  ];
  assert.equal(htmlFiles.length, 19, '产品 HTML 入口数应为 19 个');
  for (const rel of htmlFiles) {
    const html = readRepo(rel);
    const tokIdx = html.indexOf('hardware-tokens.css');
    const primIdx = html.indexOf('gw-primitives.css');
    assert.ok(tokIdx >= 0, `${rel} 必须加载 hardware-tokens.css`);
    assert.ok(primIdx > tokIdx, `${rel} 必须在 hardware-tokens.css 之后加载 gw-primitives.css`);
  }
});

test('AC4 自包含守护: 已唯一登记于 node-files.txt 且不含本地绝对路径', () => {
  const list = readRepo('tests/frontend/node-files.txt')
    .split(/\r?\n/)
    .map((s) => s.trim())
    .filter(Boolean);
  const hits = list.filter((s) => s === 'tests/frontend/css-layer-and-tokens.test.mjs');
  assert.equal(hits.length, 1, 'tests/frontend/css-layer-and-tokens.test.mjs 必须在 node-files.txt 中唯一登记');
  const selfText = fs.readFileSync(__filename, 'utf8');
  assert.doesNotMatch(selfText, /[A-Za-z]:\\Users\\|\/Users\//, '测试文件不得包含本地绝对路径');
});

const PYTHON_COMMAND = process.env.PYTHON || 'python';
const PREFLIGHT_PY = String.raw`import importlib.util, os, shutil, sys
required = ('fastapi', 'playwright', 'uvicorn', 'gw')
missing = [name for name in required if importlib.util.find_spec(name) is None]
if missing:
    raise SystemExit('缺少浏览器验收依赖: ' + ', '.join(missing))
chrome = shutil.which('chrome') or shutil.which('google-chrome') or shutil.which('chrome.exe')
if sys.platform == 'win32':
    roots = [os.environ.get('PROGRAMFILES'), os.environ.get('PROGRAMFILES(X86)'), os.environ.get('LOCALAPPDATA')]
    candidates = [os.path.join(root, 'Google', 'Chrome', 'Application', 'chrome.exe') for root in roots if root]
    chrome = chrome or next((p for p in candidates if os.path.isfile(p)), None)
if not chrome:
    from pathlib import Path
    if not ((Path.home() / 'AppData' / 'Local' / 'ms-playwright').is_dir() or (Path.home() / '.cache' / 'ms-playwright').is_dir()):
        raise SystemExit('未找到系统 Chrome 或 Playwright Chromium 缓存')`;

function makeBrowserSkip() {
  const pre = spawnSync(PYTHON_COMMAND, ['-c', PREFLIGHT_PY], { cwd: REPO_ROOT, encoding: 'utf8', timeout: 60_000 });
  return pre.status === 0 ? false : `缺少 Playwright/Chromium 运行时，跳过真实浏览器计算样式验收：${(pre.stderr || pre.stdout || '').trim()}`;
}

const PY_RUNTIME_AUDIT = String.raw`
import json, math, os, re, shutil, socket, sys, tempfile, threading, time, urllib.request
from pathlib import Path
import uvicorn
from playwright.sync_api import sync_playwright

REPO = Path.cwd()
sys.path.insert(0, str(REPO))
TMP_ROOT = Path(tempfile.mkdtemp(prefix="gw_qin859_test_"))
WORKER_ID = f"qin859-{os.getpid()}"
os.environ.update({
    "GW_RUNTIME_MODE": "test",
    "PYTEST_XDIST_WORKER": WORKER_ID,
    "GW_AUTH_MODE": "local",
    "GW_DATA_DIR": str(TMP_ROOT / "data"),
    "GW_LOCAL_AUTH_DB": str(TMP_ROOT / "data" / "auth" / "auth.sqlite3"),
    "GW_VIDEO_DATA_DIR": str(TMP_ROOT / "video"),
    "GW_DISABLE_AGENT_INTEGRATION": "1",
    "GW_TEST_ALLOW_CSP_UNSAFE_EVAL": "1",
})

def parse_rgba(s):
    s = (s or "").strip()
    m = re.match(r"^#([0-9a-f]{6})$", s, re.I)
    if m:
        v = int(m.group(1), 16)
        return ((v >> 16) & 255, (v >> 8) & 255, v & 255, 1.0)
    m = re.match(r"^rgba?\(\s*([\d.]+)\s*,\s*([\d.]+)\s*,\s*([\d.]+)(?:\s*,\s*([\d.]+))?\s*\)$", s, re.I)
    if m:
        return (float(m.group(1)), float(m.group(2)), float(m.group(3)), float(m.group(4)) if m.group(4) is not None else 1.0)
    m = re.match(r"^color\(srgb\s+([\d.]+)\s+([\d.]+)\s+([\d.]+)(?:\s*/\s*([\d.]+))?\s*\)$", s, re.I)
    if m:
        return (float(m.group(1)) * 255.0, float(m.group(2)) * 255.0, float(m.group(3)) * 255.0, float(m.group(4)) if m.group(4) is not None else 1.0)
    raise AssertionError(f"无法解析颜色: {s}")

def parse_rgb(s):
    r, g, b, _ = parse_rgba(s)
    return (r, g, b)

def composite_over(fg_s, bg_s):
    fr, fg, fb, fa = parse_rgba(fg_s)
    br, bg, bb, _ = parse_rgba(bg_s)
    return f"rgb({fr * fa + br * (1.0 - fa):.2f}, {fg * fa + bg * (1.0 - fa):.2f}, {fb * fa + bb * (1.0 - fa):.2f})"

def rel_lum(rgb):
    def lin(v):
        c = max(0.0, min(255.0, v)) / 255.0
        return c / 12.92 if c <= 0.03928 else ((c + 0.055) / 1.055) ** 2.4
    r, g, b = rgb
    return 0.2126 * lin(r) + 0.7152 * lin(g) + 0.0722 * lin(b)

def contrast(c1, c2):
    l1, l2 = rel_lum(parse_rgb(c1)), rel_lum(parse_rgb(c2))
    return (max(l1, l2) + 0.05) / (min(l1, l2) + 0.05)

from gw.api.app import create_app
app = create_app()
sock = socket.socket()
sock.bind(("127.0.0.1", 0))
port = sock.getsockname()[1]
sock.close()
server = uvicorn.Server(uvicorn.Config(app, host="127.0.0.1", port=port, log_level="error"))
t = threading.Thread(target=server.run, daemon=True)
t.start()
for _ in range(120):
    if server.started:
        break
    time.sleep(0.05)

def auth_mock(rt):
    rt.fulfill(status=200, content_type="application/json", body=json.dumps({
        "auth_mode": "local", "oidc_ready": False, "authenticated": True,
        "login_available": False, "logout_available": False,
        "user": {"user_id": "qin859-audit", "role": "admin"}
    }))

try:
    with sync_playwright() as p:
        browser = p.chromium.launch(headless=True)
        # 1) @layer + 暗色输入可见性（index + settings）
        for route in ("/static/pages/index.html", "/static/pages/settings.html"):
            ctx = browser.new_context(viewport={"width": 1440, "height": 900})
            page = ctx.new_page()
            page.add_init_script("localStorage.setItem('studio_theme','dark');localStorage.setItem('canvas_theme','dark');localStorage.setItem('theme','dark');")
            page.route("**/api/asset-auth/status**", auth_mock)
            page.goto(f"http://127.0.0.1:{port}{route}", wait_until="domcontentloaded", timeout=15000)
            page.wait_for_timeout(400)
            res = page.evaluate("""() => {
                let layerRule = null;
                for (const s of document.styleSheets) {
                    if (s.href && s.href.includes('hardware-tokens.css')) {
                        try { layerRule = s.cssRules[0]?.cssText || null; } catch (_) {}
                    }
                }
                const el = document.querySelector('input:not([type="checkbox"]):not([type="radio"]), select');
                const cs = el ? getComputedStyle(el) : null;
                return { layerRule, bg: cs?.backgroundColor, border: cs?.borderTopColor };
            }""")
            assert res["layerRule"] == "@layer gw-reset, gw-tokens, gw-primitives, gw-components, gw-pages, gw-utilities;", f"{route} @layer 异常: {res}"
            assert res["bg"] and res["bg"] != "rgba(0, 0, 0, 0)", f"{route} 暗色输入背景不得透明: {res}"
            assert res["border"] != "rgb(229, 231, 235)", f"{route} 暗色输入不得回落 Preflight 浅边框: {res}"
            assert contrast(res["border"], "#090a0d") >= 3.0, f"{route} 暗色输入边框对比度不足 3:1: {res}"
            ctx.close()

        # 2) 设置页浅色 .hw-slide-toggle 开/关真实命中且可区分
        ctx = browser.new_context(viewport={"width": 1440, "height": 900})
        page = ctx.new_page()
        page.add_init_script("localStorage.setItem('studio_theme','light');localStorage.setItem('canvas_theme','light');localStorage.setItem('theme','light');")
        page.route("**/api/asset-auth/status**", auth_mock)
        page.goto(f"http://127.0.0.1:{port}/static/pages/settings.html", wait_until="domcontentloaded", timeout=15000)
        page.wait_for_timeout(400)
        toggles = page.evaluate("""() => {
            const onEl = document.querySelector('.hw-slide-toggle.on, .hw-slide-toggle[aria-pressed="true"]');
            const offEl = document.querySelector('.hw-slide-toggle:not(.on):not([aria-pressed="true"])');
            const pick = (el) => {
                if (!el) return null;
                const cs = getComputedStyle(el);
                return { bg: cs.backgroundColor, bgImg: cs.backgroundImage, border: cs.borderTopColor };
            };
            return { on: pick(onEl), off: pick(offEl) };
        }""")
        assert toggles["on"] and toggles["off"], f"设置页缺少开/关开关样本: {toggles}"
        assert toggles["on"]["border"] != toggles["off"]["border"], f"浅色开关开/关边框必须可区分: {toggles}"
        assert (toggles["on"]["bgImg"] != toggles["off"]["bgImg"]) or (toggles["on"]["bg"] != toggles["off"]["bg"]), f"浅色开关开/关背景必须可区分: {toggles}"
        ctx.close()

        # 3) F1 抽屉 pending/executing 双态可区分且对比度 >= 4.5:1 + 用户气泡 border 一致
        for theme in ("dark", "light"):
            ctx = browser.new_context(viewport={"width": 1440, "height": 900})
            page = ctx.new_page()
            page.add_init_script(f"localStorage.setItem('studio_theme','{theme}');localStorage.setItem('canvas_theme','{theme}');localStorage.setItem('theme','{theme}');")
            page.route("**/api/asset-auth/status**", auth_mock)
            page.goto(f"http://127.0.0.1:{port}/static/pages/index.html", wait_until="load", timeout=15000)
            page.wait_for_timeout(400)
            f1 = page.evaluate("""async () => {
                if (window.GWGlobalAgentDrawer && typeof window.GWGlobalAgentDrawer.open === 'function') {
                    window.GWGlobalAgentDrawer.open();
                } else {
                    const orb = document.querySelector('.launch-orb-btn');
                    if (orb) orb.click();
                    else window.dispatchEvent(new KeyboardEvent('keydown', { key: 'F1', bubbles: true }));
                }
                await new Promise(r => setTimeout(r, 200));
                const root = document.querySelector('.gw-gad-root');
                if (!root) return null;
                root.hidden = false;
                root.classList.add('is-open');
                const host = document.createElement('div');
                host.innerHTML = '<div class="gw-gad-plan-card"><span class="gw-gad-plan-badge" data-plan-status="pending">待执行</span><span class="gw-gad-plan-badge" data-plan-status="executing">执行中</span></div><div class="gw-gad-msg gw-gad-msg--user">hi</div>';
                root.appendChild(host);
                const p = host.querySelector('[data-plan-status="pending"]');
                const e = host.querySelector('[data-plan-status="executing"]');
                const u = host.querySelector('.gw-gad-msg--user');
                const card = host.querySelector('.gw-gad-plan-card');
                const probe = document.createElement('div');
                probe.style.color = 'var(--gw-accent)';
                root.appendChild(probe);
                return {
                    pending: getComputedStyle(p).color,
                    executing: getComputedStyle(e).color,
                    cardBg: getComputedStyle(card).backgroundColor,
                    userBorder: getComputedStyle(u).borderTopColor,
                    accentComputed: getComputedStyle(probe).color,
                };
            }""")
            assert f1 is not None, f"F1 抽屉未挂载 ({theme})"
            assert f1["pending"] != f1["executing"], f"F1 {theme} pending/executing 颜色坍塌: {f1}"
            assert contrast(f1["pending"], f1["cardBg"]) >= 4.5, f"F1 {theme} pending 对比度不足 4.5:1: {f1}"
            assert contrast(f1["executing"], f1["cardBg"]) >= 4.5, f"F1 {theme} executing 对比度不足 4.5:1: {f1}"
            assert f1["userBorder"] == f1["accentComputed"], f"F1 {theme} 用户气泡 border 与 accent 不一致: {f1}"
            ctx.close()

        # 4) signalFlowAccentColor 画笔对比度 + 资产库左侧目录树真实免登指针点击选中与双主题对比度 >= 4.5:1
        AUTH = {"Authorization": "Bearer cleanroom-test", "X-User-Role": "admin", "X-User-Id": "qin859-audit"}
        def api_req(method, path, payload=None):
            data = json.dumps(payload).encode("utf-8") if payload is not None else None
            hdrs = dict(AUTH)
            if data is not None:
                hdrs["Content-Type"] = "application/json"
            req = urllib.request.Request(f"http://127.0.0.1:{port}{path}", data=data, headers=hdrs, method=method)
            with urllib.request.urlopen(req, timeout=10) as resp:
                return resp.status, json.loads(resp.read().decode("utf-8") or "{}")

        _, proj_resp = api_req("POST", "/api/asset-registry/projects", {"name": "审计项目", "project_type": "other"})
        pid = proj_resp["project"]["project_id"]
        api_req("POST", "/api/canvases", {"project_id": pid, "title": "审计画布A", "mode": "classic"})
        api_req("POST", "/api/canvases", {"project_id": pid, "title": "审计画布B", "mode": "smart"})

        for theme in ("dark", "light"):
            ctx = browser.new_context(viewport={"width": 1440, "height": 900}, extra_http_headers=AUTH)
            page = ctx.new_page()
            page.add_init_script(f"localStorage.setItem('studio_theme','{theme}');localStorage.setItem('canvas_theme','{theme}');localStorage.setItem('theme','{theme}');")
            page.goto(f"http://127.0.0.1:{port}/static/embeds/asset-manager.html", wait_until="load", timeout=15000)
            page.wait_for_function("() => { const sk = document.getElementById('assetManagerBootSkeleton'); return !sk || sk.hidden || getComputedStyle(sk).display === 'none'; }", timeout=15000)
            page.wait_for_selector(".asset-tree-node:not(.is-empty) > .asset-tree-row", state="visible", timeout=10000)
            page.wait_for_timeout(400)
            brush = page.evaluate("""async () => {
                const mod = await import('/static/js/modules/asset-manager/settings.js');
                return mod.signalFlowAccentColor();
            }""")
            assert re.match(r"^#[0-9a-f]{6}$", brush, re.I), f"signalFlowAccentColor({theme}) 非合法 hex: {brush}"
            if theme == "light":
                assert brush.lower() != "#69d6ff", f"亮色画笔不得回退低对比 #69d6ff: {brush}"
                assert contrast(brush, "#fcfbf8") >= 3.0 and contrast(brush, "#eae8e2") >= 3.0, f"亮色画笔对比度不足 3:1: {brush}"
            else:
                assert contrast(brush, "#090a0d") >= 3.0, f"暗色画笔对比度不足 3:1: {brush}"
            canvas_toggle = page.locator('[data-asset-tree-toggle="system:canvas-assets"]').first
            canvas_toggle.click(timeout=10000)
            page.wait_for_function("""() => [...document.querySelectorAll('.asset-tree-node:not(.is-empty) > .asset-tree-row .asset-tree-count')].filter(el => el.textContent.trim().length > 0).length >= 2""", timeout=10000)
            counted_rows = page.locator(".asset-tree-node:not(.is-empty) > .asset-tree-row").filter(has=page.locator(".asset-tree-count", has_text=re.compile(r"^\d+$")))
            assert counted_rows.count() >= 2, f"展开画布资产后带非空计数的非空节点不足 2 个 ({theme}): {counted_rows.count()}"
            counted_rows.nth(1).click(timeout=10000)
            page.wait_for_selector(".asset-tree-node.is-selected", timeout=5000)
            page.wait_for_timeout(150)
            tree_audit = page.evaluate("""() => {
                const opaqueBg = (el) => {
                    let cur = el;
                    while (cur && cur !== document.documentElement) {
                        const bg = getComputedStyle(cur).backgroundColor;
                        if (bg && bg !== 'rgba(0, 0, 0, 0)' && bg !== 'transparent') return bg;
                        cur = cur.parentElement;
                    }
                    return getComputedStyle(document.body).backgroundColor;
                };
                const readNode = (node) => {
                    if (!node) return null;
                    const row = node.querySelector(':scope > .asset-tree-row');
                    const name = row?.querySelector('.asset-tree-name');
                    const count = row?.querySelector('.asset-tree-count');
                    return {
                        classes: node.className,
                        isFirstChild: node.parentElement?.firstElementChild === node,
                        opacity: parseFloat(getComputedStyle(node).opacity || '1'),
                        panelBg: opaqueBg(row?.parentElement),
                        rowBg: row ? getComputedStyle(row).backgroundColor : null,
                        nameText: name ? name.textContent.trim() : '',
                        nameColor: name ? getComputedStyle(name).color : null,
                        countText: count ? count.textContent.trim() : '',
                        countColor: count ? getComputedStyle(count).color : null,
                    };
                };
                const sels = [...document.querySelectorAll('.asset-tree-node.is-selected')];
                const unsels = [...document.querySelectorAll('.asset-tree-node:not(.is-selected):not(.is-empty)')];
                const unselWithCount = unsels.find(n => /^\\d+$/.test((n.querySelector(':scope > .asset-tree-row .asset-tree-count')?.textContent || '').trim())) || null;
                return { selCount: sels.length, sel: readNode(sels[0]), unsel: readNode(unselWithCount) };
            }""")
            assert tree_audit["selCount"] == 1, f"真实指针点击后自然选中数应为 1 ({theme}): {tree_audit}"
            assert tree_audit["sel"] and tree_audit["unsel"], f"资产库目录树缺少真实选中/未选中样本 ({theme}): {tree_audit}"
            assert not tree_audit["sel"]["isFirstChild"], f"真实指针点击样本不得为首个子节点 ({theme}): {tree_audit['sel']}"
            for kind in ("unsel", "sel"):
                sample = tree_audit[kind]
                assert sample["opacity"] >= 0.99, f"目录树样本 {theme}/{kind} 不得为半透明空节点: {sample}"
                assert len(sample["nameText"]) > 0, f"目录树样本 {theme}/{kind} 名称为空: {sample}"
                assert re.match(r"^\d+$", sample["countText"]), f"目录树样本 {theme}/{kind} 缺少真实数字计数: {sample}"
                eff_bg = composite_over(sample["rowBg"], sample["panelBg"])
                name_cr = contrast(sample["nameColor"], eff_bg)
                count_cr = contrast(sample["countColor"], eff_bg)
                print(f"TREE_CONTRAST {theme}/{kind} name={sample['nameText']}({name_cr:.2f}:1) count={sample['countText']}({count_cr:.2f}:1) effBg={eff_bg}")
                assert name_cr >= 4.5, f"资产库目录树 {theme}/{kind} 名称对比度不足 4.5:1 ({name_cr:.2f}:1): {sample}"
                assert count_cr >= 4.5, f"资产库目录树 {theme}/{kind} 计数对比度不足 4.5:1 ({count_cr:.2f}:1): {sample}"
            ctx.close()

        browser.close()
    print("QIN859_RUNTIME_AUDIT_OK")
finally:
    server.should_exit = True
    t.join(timeout=5)
    shutil.rmtree(TMP_ROOT, ignore_errors=True)
    shutil.rmtree(REPO / ".local" / f"runtime-test-{WORKER_ID}", ignore_errors=True)
`;

test('AC1–AC4 真实浏览器计算样式验收: @layer、暗色输入、浅色开关两态、F1 状态色与画笔对比度', { skip: makeBrowserSkip(), timeout: 120_000 }, () => {
  const res = spawnSync(PYTHON_COMMAND, ['-c', PY_RUNTIME_AUDIT], { cwd: REPO_ROOT, encoding: 'utf8', timeout: 120_000 });
  assert.equal(res.status, 0, `真实浏览器计算样式验收失败:\nSTDOUT:\n${res.stdout}\nSTDERR:\n${res.stderr}`);
  assert.match(res.stdout, /QIN859_RUNTIME_AUDIT_OK/);
});
