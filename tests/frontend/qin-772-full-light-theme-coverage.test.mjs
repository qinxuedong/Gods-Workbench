// QIN-772 (Issue #1091): 全站亮色主题（data-theme="light"）完整覆盖与暗色硬编码治理回归测试
// 自包含说明：仅读取仓库内公开源码、规范与本文件内嵌的 origin/master 暗色基线常量；不读取任何本地私有目录。
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {spawnSync} from 'node:child_process';
import {fileURLToPath} from 'node:url';
import path from 'node:path';
import test from 'node:test';
import { readCssAggregate } from './css-aggregate.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const readRepo = (rel) => rel.endsWith('.css') ? readCssAggregate(rel, ROOT) : readFileSync(path.join(ROOT, rel), 'utf8');

const HTML_FILES = ["web/asset-share.html", "web/pages/index.html", "web/pages/projects.html", "web/pages/production.html", "web/pages/agents.html", "web/pages/storyboard.html", "web/pages/canvas.html", "web/pages/assets.html", "web/pages/collab.html", "web/pages/workflow.html", "web/pages/settings.html"];
const CSS_FILES = ["web/css/base/hardware-tokens.css", "web/css/base/hardware-design-system.css", "web/css/base/hardware-buttons.css", "web/css/base/side-bus-unified.css", "web/css/components/omnibar.css", "web/css/pages/api-settings.css", "web/css/pages/workflow-workbench.css", "web/css/pages/canvas-workspace.css", "web/css/pages/canvas-overview.css", "web/css/pages/projects.css", "web/css/pages/project-date-range.css", "web/css/pages/asset-review.css", "web/css/pages/asset-share.css", "web/css/pages/asset-transfer.css", "web/css/pages/asset-manager-coverflow.css", "web/css/pages/asset-vault.css", "web/css/pages/task-center.css"];
const UTILITY_PATTERNS = [
  ['bg_07080b', /bg-\[#07080b\]/gi],
  ['bg_0a0c10', /bg-\[#0a0c10\]/gi],
  ['bg_090a0d', /bg-\[#090a0d\]/gi],
  ['bg_black', /bg-black(?:\/[0-9]+)?(?![\w-])/gi],
  ['text_white', /(?<![\w/-])text-white(?![\w-])/gi],
  ['text_slate_100_300', /(?<![\w/-])text-slate-(?:100|200|300)(?![\w-])/gi],
  ['border_white_10', /border-white\/10(?![0-9])/gi],
];
const UTILITY_CEILINGS = {"web/asset-share.html": {"bg_07080b": 0, "bg_0a0c10": 0, "bg_090a0d": 0, "bg_black": 0, "text_white": 0, "text_slate_100_300": 0, "border_white_10": 0}, "web/pages/index.html": {"bg_07080b": 1, "bg_0a0c10": 9, "bg_090a0d": 1, "bg_black": 9, "text_white": 1, "text_slate_100_300": 60, "border_white_10": 33}, "web/pages/projects.html": {"bg_07080b": 1, "bg_0a0c10": 14, "bg_090a0d": 1, "bg_black": 1, "text_white": 1, "text_slate_100_300": 38, "border_white_10": 28}, "web/pages/production.html": {"bg_07080b": 1, "bg_0a0c10": 6, "bg_090a0d": 1, "bg_black": 4, "text_white": 1, "text_slate_100_300": 14, "border_white_10": 13}, "web/pages/agents.html": {"bg_07080b": 1, "bg_0a0c10": 2, "bg_090a0d": 1, "bg_black": 10, "text_white": 0, "text_slate_100_300": 16, "border_white_10": 12}, "web/pages/storyboard.html": {"bg_07080b": 2, "bg_0a0c10": 1, "bg_090a0d": 1, "bg_black": 2, "text_white": 4, "text_slate_100_300": 13, "border_white_10": 5}, "web/pages/canvas.html": {"bg_07080b": 0, "bg_0a0c10": 0, "bg_090a0d": 0, "bg_black": 0, "text_white": 0, "text_slate_100_300": 0, "border_white_10": 0}, "web/pages/assets.html": {"bg_07080b": 1, "bg_0a0c10": 1, "bg_090a0d": 1, "bg_black": 1, "text_white": 0, "text_slate_100_300": 2, "border_white_10": 3}, "web/pages/collab.html": {"bg_07080b": 1, "bg_0a0c10": 1, "bg_090a0d": 1, "bg_black": 1, "text_white": 0, "text_slate_100_300": 7, "border_white_10": 3}, "web/pages/workflow.html": {"bg_07080b": 1, "bg_0a0c10": 1, "bg_090a0d": 1, "bg_black": 1, "text_white": 0, "text_slate_100_300": 2, "border_white_10": 3}, "web/pages/settings.html": {"bg_07080b": 1, "bg_0a0c10": 1, "bg_090a0d": 1, "bg_black": 7, "text_white": 0, "text_slate_100_300": 57, "border_white_10": 16}};
// 棘轮基线更新（2026-12-24）：合并 origin/master（QIN-768）后 web/pages/storyboard.html 顶栏新增 2 个按钮
// （#btnOpenCanvasNodeMenu / #btnCanvasZoomReset）复用既有 text-slate-300 hover:text-white 类，
// 该页 text_white 2→4、text_slate_100_300 11→13、六类合计 410→414；亮色下仍由 QIN-772 全局 [class~="text-slate-300"]/[class~="text-white"] 规则收敛，棘轮按当前实测只降不升锁定。
const RAW5_TOTAL_CEILING = 414;
const TOKEN_VAR = 'tests/frontend/qin-772-full-light-theme-coverage.test.mjs';

const LIGHT_SECTION_ANCHORS = {
  'web/css/base/hardware-design-system.css': {
    start: 'html[data-theme="light"],\nhtml[data-theme="light"] body,\nhtml[data-theme="light"] body.gw-shell,',
    end: ':root:where(:has(> body.gw-signal:where(.gw-legacy-signal)))',
  },
  'web/css/pages/asset-vault.css': {
    start: 'html[data-theme="light"] body.gw-signal.gw-page--asset-manager #assetManagerRoot:not(.asset-manager-root-registry) :is(.asset-search-wrap, .asset-search, .manage-select, .manage-select select, .canvas-sort-select)',
    end: 'html[data-theme="light"] body.gw-signal.gw-page--asset-manager .registry-content .registry-card.active,',
  },
};

function extractLightThemeCss(rel, css) {
  const anchor = LIGHT_SECTION_ANCHORS[rel];
  const slice = anchor ? (() => {
    const start = css.indexOf(anchor.start);
    if (start < 0) return null;
    if (!anchor.end) return css.slice(start);
    const end = css.indexOf(anchor.end, start);
    return end > start ? css.slice(start, end) : css.slice(start);
  })() : css;
  if (!slice) return null;
  const clean = slice.replace(/\/\*[\s\S]*?\*\//g, '');
  const rules = [];
  for (const m of clean.matchAll(/([^{}@]+)\{([^{}]*)\}/g)) {
    if (/\[data-theme=["']?light["']?\]/.test(m[1])) {
      rules.push(`${m[1].trim()} {${m[2]}}`);
    }
  }
  return rules.length > 0 ? rules.join('\n') : null;
}

test('QIN-772 AC1/AC4 静态门禁: 11 个 HTML 均接入 theme.js 与亮色 Token 底座且数据属性初始化完备', () => {
  for (const rel of HTML_FILES) {
    const html = readRepo(rel);
    assert.ok(html.includes('/static/js/core/theme.js') || html.includes('theme.js'), `${rel} 必须引用 theme.js`);
    assert.ok(html.includes('hardware-tokens.css'), `${rel} 必须引用 hardware-tokens.css`);
    assert.ok(html.includes('hardware-design-system.css'), `${rel} 必须引用 hardware-design-system.css`);
    assert.ok(html.includes('data-theme'), `${rel} 必须包含 data-theme 初始化/同步逻辑`);
  }
});

test('QIN-772 AC1/AC2 静态门禁: 5 个共享/组件 CSS 与 13 个页面 CSS 均含亮色规则且亮色块零新增 6 位 hex', () => {
  for (const rel of CSS_FILES) {
    const css = readRepo(rel);
    assert.match(css, /\[data-theme=["']?light["']?\]/, `${rel} 缺少 html[data-theme="light"] 规则`);
    const block = extractLightThemeCss(rel, css);
    assert.ok(block, `${rel} 缺少亮色主题规则块`);
    assert.ok(!/signal-flow/i.test(block), `${rel} 的亮色规则块不得回流已废弃 signal-flow 选择器`);
    const withoutVarFallback = block.replace(/var\([^)]*\)/g, '');
    assert.equal((withoutVarFallback.match(/#[0-9a-fA-F]{6}\b/g) || []).length, 0, `${rel} 的亮色规则块应使用 var()/rgb() 而非新增裸 6 位 hex`);
  }
  const tokensCss = readRepo('web/css/base/hardware-tokens.css');
  const tokBlock = extractLightThemeCss('web/css/base/hardware-tokens.css', tokensCss) || '';
  assert.equal((tokBlock.match(/#[0-9a-fA-F]{6}\b/g) || []).length, 0, 'hardware-tokens.css 亮色 Token 区块必须零 6 位 hex（统一 rgb/var）');
  for (const v of ['--gw-strong-ink', '--gw-bright-ink-soft']) {
    assert.ok(tokensCss.includes(v + ':'), `hardware-tokens.css 必须定义内联白字收敛变量 ${v}`);
  }
  const buttonsCss = readRepo('web/css/base/hardware-buttons.css');
  const btnBlock = extractLightThemeCss('web/css/base/hardware-buttons.css', buttonsCss) || '';
  assert.match(btnBlock, /html\[data-theme=["']light["']\] body \.hw-btn-gold[\s\S]*?transition-property:\s*box-shadow,\s*transform\s*!important/, '亮色金键必须关闭 color/background 过渡插值，杜绝禁用↔启用切换低对比过渡帧');
  const dsCss = readRepo('web/css/base/hardware-design-system.css');
  const dsBlock = extractLightThemeCss('web/css/base/hardware-design-system.css', dsCss) || '';
  assert.match(dsBlock, /html\[data-theme=["']light["']\] body \[role=["']dialog["']\]:not\(\.gw-coverflow-overlay\):not\(\.gw-coverflow--fullscreen\)/, '亮色弹窗刷白规则必须同时排除外层 .gw-coverflow-overlay 与内层 .gw-coverflow--fullscreen，禁止破坏全屏暗房豁免');
  const cfCss = readRepo('web/css/pages/asset-manager-coverflow.css');
  const cfBlock = extractLightThemeCss('web/css/pages/asset-manager-coverflow.css', cfCss) || '';
  assert.match(cfBlock, /\.gw-coverflow:not\(\.gw-coverflow--fullscreen\)\s*:is\([^)]*\.gw-coverflow-current-name[^)]*\)\s*\{\s*color:\s*var\(--gw-text\)\s*!important/, '亮色非全屏 Coverflow 深字选择器必须覆盖 .gw-coverflow-current-name 并设置 var(--gw-text) !important');
});

test('QIN-772 AC2 防退化棘轮: 11 个 HTML 硬编码暗底亮字工具类计数只降不升', () => {
  let raw5Sum = 0;
  for (const rel of HTML_FILES) {
    const html = readRepo(rel);
    const ceil = UTILITY_CEILINGS[rel];
    const counts = {};
    for (const [key, re] of UTILITY_PATTERNS) {
      re.lastIndex = 0;
      counts[key] = (html.match(re) || []).length;
      assert.ok(counts[key] <= ceil[key], `${rel} 的 ${key} 数量为 ${counts[key]}，超过只降不升棘轮上限 ${ceil[key]}`);
    }
    raw5Sum += counts.bg_07080b + counts.bg_0a0c10 + counts.bg_black + counts.text_white + counts.text_slate_100_300 + counts.border_white_10;
  }
  assert.ok(raw5Sum <= RAW5_TOTAL_CEILING, `硬编码暗色工具类六类合计 ${raw5Sum} 超过棘轮 ${RAW5_TOTAL_CEILING}`);
  // 存量类在亮色下的覆写路径：8 个页面通过 <style id="gwQin772InlineLight"> 覆写、asset-share 通过首屏同步脚本初始化 data-theme、workflow 用内联变量收敛 + 页面 CSS
  const shareHtml = readRepo('web/asset-share.html');
  assert.ok(shareHtml.includes("localStorage.getItem('studio_theme')") && shareHtml.includes('data-theme'), 'web/asset-share.html 缺少首屏同步亮色主题脚本');
  for (const rel of [
    'web/pages/index.html',
    'web/pages/projects.html',
    'web/pages/agents.html',
    'web/pages/storyboard.html',
    'web/pages/canvas.html',
    'web/pages/assets.html',
    'web/pages/collab.html',
    'web/pages/settings.html',
  ]) {
    const html = readRepo(rel);
    assert.ok(html.includes('<style id="gwQin772InlineLight">') && html.includes('html[data-theme="light"]'), `${rel} 缺少内联亮色覆写样式块`);
  }
  const wfHtml = readRepo('web/pages/workflow.html');
  assert.ok(wfHtml.includes('var(--gw-strong-ink') && wfHtml.includes('workflow-workbench.css'), 'workflow.html 必须采用变量收敛并通过 workflow-workbench.css 覆写');
});

test('QIN-772 AC1 Token 计算: hardware-tokens.css 亮色四阶表面、文字/古铜/禁用 Token 满足 WCAG AA 对比度', () => {
  const tokensCss = readRepo('web/css/base/hardware-tokens.css');
  const lightBlock = extractLightThemeCss('web/css/base/hardware-tokens.css', tokensCss);
  assert.ok(lightBlock, 'hardware-tokens.css 缺少亮色 Token 区块');
  const vars = {};
  for (const m of lightBlock.matchAll(/(--[a-z0-9-]+)\s*:\s*([^;]+);/gi)) {
    vars[m[1]] = m[2].replace(/\s*!important\s*$/, '').trim();
  }
  const parseRgb = (v) => {
    const m = String(v).match(/rgba?\(\s*([\d.]+)[,\s]+([\d.]+)[,\s]+([\d.]+)/i);
    assert.ok(m, `Token 值不是可解析 RGB: ${v}`);
    return [Number(m[1]), Number(m[2]), Number(m[3])];
  };
  const lum = ([r, g, b]) => {
    const f = (v) => { const c = v / 255; return c <= 0.03928 ? c / 12.92 : Math.pow((c + 0.055) / 1.055, 2.4); };
    return 0.2126 * f(r) + 0.7152 * f(g) + 0.0722 * f(b);
  };
  const ratio = (fg, bg) => { const a = lum(parseRgb(fg)), b = lum(parseRgb(bg)); return (Math.max(a, b) + 0.05) / (Math.min(a, b) + 0.05); };
  for (const name of ['--chassis-bg', '--panel-dark', '--gw-surface-card', '--gw-surface-overlay', '--gw-text', '--gw-text-muted', '--gold-primary', '--gw-button-disabled-bg', '--gw-button-disabled-text']) {
    assert.ok(vars[name], `hardware-tokens.css 亮色区块缺少 ${name}`);
  }
  const bgChassis = vars['--chassis-bg'];
  const bgCard = vars['--gw-surface-card'];
  assert.ok(lum(parseRgb(bgChassis)) >= 0.7 && lum(parseRgb(bgCard)) >= 0.85, '亮色底盘与卡片表面亮度应为暖白/浅铝（>=0.7/0.85）');
  assert.ok(ratio(vars['--gw-text'], bgCard) >= 12, `--gw-text 在卡片上对比度应 >=12，实测 ${ratio(vars['--gw-text'], bgCard).toFixed(2)}`);
  assert.ok(ratio(vars['--gw-text-muted'], bgChassis) >= 4.5, `--gw-text-muted 在底盘上对比度 ${ratio(vars['--gw-text-muted'], bgChassis).toFixed(2)} < 4.5`);
  assert.ok(ratio(vars['--text-muted'], bgCard) >= 4.5, `--text-muted 在卡片上对比度 < 4.5`);
  assert.ok(ratio(vars['--gold-primary'], bgCard) >= 4.5, `--gold-primary 古铜金在卡片上对比度 ${ratio(vars['--gold-primary'], bgCard).toFixed(2)} < 4.5`);
  assert.ok(ratio(vars['--gold-primary'], 'rgb(241, 232, 210)') >= 4.5, '古铜金在淡金选中底上对比度 < 4.5');
  assert.ok(ratio(vars['--gw-button-disabled-text'], vars['--gw-button-disabled-bg']) >= 4.5, '禁用按钮字/底对比度 < 4.5');
});

test('QIN-772 AC1 协同边界: GWNativeSelect 桥接规则、.workflow-workbench 变量归一与 workspace-pages.css 约束', () => {
  const hds = readRepo('web/css/base/hardware-design-system.css');
  const bridge = extractLightThemeCss('web/css/base/hardware-design-system.css', hds) || '';
  assert.ok(bridge.includes('.gw-select-trigger'), 'hardware-design-system.css 缺少 GWNativeSelect 亮色触发器桥接');
  assert.ok(bridge.includes('.gw-select-menu'), 'hardware-design-system.css 缺少 GWNativeSelect 弹层桥接');
  assert.ok(bridge.includes('--text-muted: var(--gw-text-muted)'), 'hardware-design-system.css 缺少 .workflow-workbench 局部变量归一');
  const wp = readRepo('web/css/base/workspace-pages.css');
  // qin-492 红线复核：web/css/base/workspace-pages.css 不得声明 color-scheme: light 或全局 body 背景
  assert.ok(!/color-scheme:\s*light/i.test(wp), 'workspace-pages.css 不得声明 color-scheme: light');
  assert.ok(!/(^|\n)\s*body\s*\{[^}]*background\s*:/.test(wp), 'workspace-pages.css 不得写入无作用域全局 body background');
});

test('QIN-772 AC4 规范落盘: DESIGN-SYSTEM-GUIDE.md 包含 GW-UI-THM-01 完整章节与硬约束', () => {
  const guide = readRepo('docs/design/DESIGN-SYSTEM-GUIDE.md');
  for (const heading of [
    'GW-UI-THM-01',
    '### 8.1',
    '### 8.2',
    '### 8.3',
    '### 8.4',
    '### 8.5',
    '### 8.6',
  ]) {
    assert.ok(guide.includes(heading), `DESIGN-SYSTEM-GUIDE.md 缺少 ${heading}`);
  }
  for (const kw of [
    'GW-UI-THM-01', '4.5:1', 'theme.js', 'hardware-tokens.css', '724', '900', '1440', '1920',
    '.gw-coverflow--fullscreen', 'GWNativeSelect', 'GW-UI-SEL-01', 'GW-UI-FW-01',
    'bg-[#07080b]', 'bg-black', 'text-white', 'text-slate-100', 'border-white/10', '2813',
    'QuotaExceededError', 'StudioTheme', 'localStorage',
  ]) {
    assert.ok(guide.includes(kw), `GW-UI-THM-01 规范章节缺少关键约束词 ${kw}`);
  }
});

test('QIN-772 自包含与登记守护: node-files.txt 登记唯一、测试不引用本地私有路径、theme.js 保持 QIN-613 异常上抛契约', () => {
  const manifest = readRepo('tests/frontend/node-files.txt').split(/\r?\n/).map((s) => s.trim()).filter(Boolean);
  assert.equal(manifest.filter((x) => x === TOKEN_VAR).length, 1, `${TOKEN_VAR} 必须在 node-files.txt 中登记且仅一次`);
  const selfSrc = readRepo(TOKEN_VAR);
  assert.ok(!/^[A-Za-z]:\\/.test(selfSrc) && !/[A-Za-z]:\\\\/.test(selfSrc) && !selfSrc.includes('.qin772' + '-evidence') && !selfSrc.includes('.local/' + 'agent_tasks') && !selfSrc.includes('.local\\' + 'agent_tasks'), '入库测试不得硬编码本地绝对路径或私有目录');
  assert.ok(!selfSrc.includes('https://' + 'cdn.') && !selfSrc.includes('http://' + 'cdn.'), '不得引用外部 CDN');
  const themeJs = readRepo('web/js/core/theme.js');
  assert.ok(themeJs.includes('window.StudioTheme') && themeJs.includes('throw originalError;'), 'theme.js 必须保留 QIN-613 StudioTheme 与原始异常上抛契约');
  // QIN-411 settings-workbench-visual 契约兼容：smart-search h2 保留字面内联属性，同时亮色 CSS !important 桥接为深古铜 Token
  const settingsHtml = readRepo('web/pages/settings.html');
  const ssPanel = (settingsHtml.match(/<section\b(?=[^>]*\bdata-panel="smart-search")[^>]*>([\s\S]*?)<\/section>/i) || [null, ''])[1];
  assert.ok(/<h2\b(?=[^>]*\bstyle="color:#dfc384")[^>]*>/i.test(ssPanel), 'smart-search h2 必须保留 QIN-411 style="color:#dfc384" 静态契约属性');
  const htk = readRepo('web/css/base/hardware-tokens.css');
  assert.ok(htk.includes('section[data-panel="smart-search"] .gw-settings-panel-head h2') && htk.includes('color: var(--gw-settings-title-gold) !important'), '亮色 CSS 必须将 smart-search h2 内联金色桥接为 --gw-settings-title-gold');
});

const PYTHON_COMMAND = process.env.PYTHON || 'python';
const PREFLIGHT_PY = String.raw`import importlib.util, os, shutil, sys
required = ('fastapi', 'playwright', 'gw')
missing = [name for name in required if importlib.util.find_spec(name) is None]
if missing:
    raise SystemExit('缺少产品页亮色验收运行时依赖: ' + ', '.join(missing))
chrome = shutil.which('chrome') or shutil.which('google-chrome') or shutil.which('chrome.exe')
if sys.platform == 'win32':
    roots = [os.environ.get('PROGRAMFILES'), os.environ.get('PROGRAMFILES(X86)'), os.environ.get('LOCALAPPDATA')]
    candidates = [os.path.join(root, 'Google', 'Chrome', 'Application', 'chrome.exe') for root in roots if root]
    chrome = chrome or next((path for path in candidates if os.path.isfile(path)), None)
if not chrome:
    # 同时允许 Playwright 自带 chromium 可用性（本地有缓存而系统 PATH 无 chrome 时由 launch 兜底）
    from pathlib import Path
    pw_cache = Path.home() / 'AppData' / 'Local' / 'ms-playwright'
    cache2 = Path.home() / '.cache' / 'ms-playwright'
    if not (pw_cache.is_dir() or cache2.is_dir()):
        raise SystemExit('未找到系统 Chrome 或 Playwright Chromium 缓存')`;

function makeBrowserSkip(tag) {
  const pre = spawnSync(PYTHON_COMMAND, ['-c', PREFLIGHT_PY], {cwd: ROOT, encoding: 'utf8', timeout: 60_000});
  if (pre.status !== 0) {
    return `当前运行环境未提供 fastapi/Playwright/gw 或 Chrome 运行时（沿用 qin-685 预检口径），浏览器验收未执行：${(pre.stderr || pre.stdout || '').trim()}`;
  }
  return false;
}

function runPythonSuite(scriptText, subtag, timeoutMs) {
  return new Promise((resolve, reject) => {
    import('node:child_process').then(({spawn}) => {
      const child = spawn(PYTHON_COMMAND, ['-u', '-'], {
        cwd: ROOT,
        env: {
          ...process.env,
          PYTHONIOENCODING: 'utf-8',
          PYTHONUTF8: '1',
          PYTHONDONTWRITEBYTECODE: '1',
          QIN772_SUBTAG: subtag,
          GW_RUNTIME_MODE: 'test',
          GW_AUTH_MODE: 'local',
          GW_DISABLE_AGENT_INTEGRATION: '1',
          GW_TEST_ALLOW_CSP_UNSAFE_EVAL: '1',
        },
        stdio: ['pipe', 'pipe', 'pipe'],
      });
      child.stdin.on('error', () => {});
      child.stdin.end(scriptText, 'utf8');
      let stdout = '';
      let stderr = '';
      let settled = false;
      const timer = setTimeout(() => {
        if (!settled) {
          settled = true;
          try { child.kill('SIGKILL'); } catch {}
          reject(new Error(`${subtag} 超时（>${timeoutMs}ms）：\n${stdout.slice(-4000)}\n${stderr.slice(-2000)}`));
        }
      }, timeoutMs);
      child.stdout.setEncoding('utf8');
      child.stderr.setEncoding('utf8');
      child.stdout.on('data', (d) => {
        stdout += d;
        for (const line of String(d).split(/\r?\n/)) {
          if (line.startsWith('QIN772-')) process.stdout.write(line + '\n');
        }
      });
      child.stderr.on('data', (d) => { stderr += d; });
      child.on('error', (err) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        reject(err);
      });
      child.on('close', (code) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        resolve({code, stdout, stderr});
      });
    });
  });
}

function extractEvidence(stdout, prefix, stderr = '') {
  const line = stdout.split(/\r?\n/).find((l) => l.startsWith(prefix + '='));
  assert.ok(line, `缺少证据标记 ${prefix}=，stdout 尾部：\n${stdout.slice(-2000)}\nstderr 尾部：\n${String(stderr || '').slice(-2000)}`);
  return JSON.parse(line.slice(prefix.length + 1));
}

const BROWSER_SKIP_MAIN = makeBrowserSkip('main');
const BROWSER_SKIP_WIDTHS = BROWSER_SKIP_MAIN;

const PY_MAIN_SCRIPT = String.raw`RAW_CEILINGS = {'index': 114, 'projects': 84, 'production': 40, 'agents': 42, 'storyboard': 24, 'canvas': 0, 'assets': 9, 'collab': 14, 'workflow': 9, 'settings': 83}

import asyncio
import json
import os
import sys
import tempfile
import time
from pathlib import Path
from urllib.parse import urlsplit

REPO = Path.cwd()
os.chdir(REPO)
sys.path.insert(0, str(REPO))

_TMP_CTX = tempfile.TemporaryDirectory(prefix="qin772-formal-", ignore_cleanup_errors=True)
TMP_ROOT = Path(_TMP_CTX.name)
for _k in ("HTTP_PROXY", "HTTPS_PROXY", "ALL_PROXY", "http_proxy", "https_proxy", "all_proxy"):
    os.environ.pop(_k, None)
os.environ.pop("GW_ALLOWED_ROOTS", None)
os.environ["PYTEST_XDIST_WORKER"] = "q772_" + str(os.getpid()) + "_" + os.environ.get("QIN772_SUBTAG", "m")
os.environ.update({
    "GW_RUNTIME_MODE": "test",
    "GW_AUTH_MODE": "local",
    "GW_DATA_DIR": str(TMP_ROOT / "data"),
    "GW_LOCAL_AUTH_DB": str(TMP_ROOT / "data" / "auth" / "auth.sqlite3"),
    "GW_VIDEO_DATA_DIR": str(TMP_ROOT / "video"),
    "GW_DISABLE_AGENT_INTEGRATION": "1",
    "GW_TEST_ALLOW_CSP_UNSAFE_EVAL": "1",
})

from fastapi.testclient import TestClient
from playwright.async_api import async_playwright
from gw.api.app import create_app

ORIGIN = "http://testserver"
AUTH = {"Authorization": "Bearer cleanroom-test", "X-User-Role": "admin", "X-User-Id": "qin772-audit"}
AUTH_EDITOR = {"Authorization": "Bearer cleanroom-test", "X-User-Role": "editor", "X-User-Id": "qin772-audit"}

THEME_INIT = """(theme => {
  try {
    localStorage.setItem('studio_theme', theme);
    localStorage.setItem('canvas_theme', theme);
    localStorage.setItem('theme', theme);
  } catch (e) {}
})"""

INSTRUMENT_INIT = r"""
(() => {
  window.__themeWrites = [];
  const record = (el, v) => {
    try { if (el === document.documentElement) window.__themeWrites.push(String(v)); } catch (e) {}
  };
  try {
    const mo = new MutationObserver((muts) => {
      for (const m of muts) { if (m.attributeName === 'data-theme') record(m.target, m.target.getAttribute('data-theme')); }
    });
    mo.observe(document, { attributes: true, attributeFilter: ['data-theme'], subtree: true });
    window.addEventListener('DOMContentLoaded', () => {
      if (document.documentElement.hasAttribute('data-theme')) record(document.documentElement, document.documentElement.getAttribute('data-theme'));
    });
  } catch (e) {}
})();
"""

ELEMENT_INFO_JS = r"""
(sel) => {
  const el = document.querySelector(sel);
  if (!el) return null;
  const cs = getComputedStyle(el);
  const r = el.getBoundingClientRect();
  return {
    sel, visible: !!(r.width && r.height && cs.display !== 'none' && cs.visibility !== 'hidden'),
    bg: cs.backgroundColor, bgImage: cs.backgroundImage.slice(0, 90), color: cs.color,
    border: cs.borderTopColor, outline: cs.outlineStyle + ' ' + cs.outlineWidth + ' ' + cs.outlineColor,
    cursor: cs.cursor, disabled: !!el.disabled,
    rect: {w: Math.round(r.width), h: Math.round(r.height), left: Math.round(r.left), right: Math.round(r.right), top: Math.round(r.top)},
  };
}
"""

ALLOWED_EXEMPT_DARK_REASONS = {"orb-core", "led-indicator", "modal-scrim-self", "media-preview", "coverflow-fullscreen-darkroom"}

PAGES = [
    ("index", "/static/pages/index.html"),
    ("projects", "/static/pages/projects.html"),
    ("production", "/static/pages/production.html"),
    ("agents", "/static/pages/agents.html"),
    ("storyboard", "/static/pages/storyboard.html"),
    ("canvas", "/static/pages/canvas.html"),
    ("assets", "/static/pages/assets.html"),
    ("collab", "/static/pages/collab.html"),
    ("workflow", "/static/pages/workflow.html"),
    ("settings", "/static/pages/settings.html"),
    ("share_password", None),
    ("share_error", "/share/definitely-invalid-qin772-token"),
]


def make_proxy(client, ctl):
    async def proxy(route):
        req = route.request
        parsed = urlsplit(req.url)
        if parsed.hostname != "testserver":
            await route.abort()
            return
        p = parsed.path
        if p == "/api/asset-auth/status":
            await route.fulfill(status=200, content_type="application/json", body=json.dumps({
                "auth_mode": "local", "oidc_ready": False, "authenticated": True,
                "principal": {"user_id": "qin772-audit", "username": "qin772-audit", "role": "admin"},
                "login_available": False, "logout_available": False, "release_authorized": False,
                "trusted_local": {"enabled": False, "established": False, "mode": "disabled"},
            }))
            return
        if ctl.get("delay_meta", 0) > 0 and p.startswith("/api/public/shares/") and p.count("/") == 4 and req.method == "GET":
            await asyncio.sleep(ctl["delay_meta"])
        if ctl.get("delay_access", 0) > 0 and p.endswith("/access") and req.method == "POST":
            await asyncio.sleep(ctl["delay_access"])
        if ctl.get("fail_obs") and p.startswith("/api/observability"):
            await route.fulfill(status=503, content_type="application/json", body=json.dumps({"detail": {"code": "SERVICE_UNAVAILABLE", "message": "观测服务暂不可用（验收模拟）"}}))
            return
        if ctl.get("fail_proj_create") and p == "/api/asset-registry/projects" and req.method == "POST":
            await route.fulfill(status=503, content_type="application/json", body=json.dumps({"detail": {"code": "SERVICE_UNAVAILABLE", "message": "立项服务暂不可用（验收模拟）"}}))
            return
        headers = {k: v for k, v in req.headers.items() if k.lower() in {"accept", "content-type", "if-none-match", "if-modified-since", "range", "x-share-ticket"}}
        if not p.startswith("/api/public/"):
            headers.update(AUTH)
        headers["Origin"] = ORIGIN
        try:
            resp = client.request(req.method, p + (("?" + parsed.query) if parsed.query else ""), headers=headers, content=req.post_data_buffer, follow_redirects=False)
            filtered = {k: v for k, v in resp.headers.items() if k.lower() not in {"content-length", "content-encoding", "transfer-encoding", "connection", "date", "server", "location"}}
            await route.fulfill(status=resp.status_code, headers=filtered, body=resp.content)
        except Exception as exc:
            await route.fulfill(status=502, content_type="text/plain", body=str(exc).encode())
    return proxy


def check_light_audit(a, tag, failures, body_allowed_null=False, exempt_caps=None):
    if a.get("auditError"):
        failures.append({"tag": tag + "/auditError", "detail": a["auditError"]})
        return
    ht = a.get("htmlTheme")
    bt = a.get("bodyTheme")
    body_ok = bt in ("light", None) if body_allowed_null else bt == "light"
    if ht != "light" or not body_ok:
        failures.append({"tag": tag + "/dataTheme", "detail": {"html": ht, "body": bt}})
    if a.get("darkTotal") != 0:
        failures.append({"tag": tag + "/darkSurfaces", "detail": a.get("darkSurfaces", [])[:6]})
    if a.get("contrastTotal") != 0:
        failures.append({"tag": tag + "/contrastIssues", "detail": a.get("contrastIssues", [])[:6]})
    bad_reasons = [x for x in a.get("exemptDark", []) if x.get("reason") not in ALLOWED_EXEMPT_DARK_REASONS]
    if bad_reasons:
        failures.append({"tag": tag + "/exemptDarkReason", "detail": bad_reasons[:4]})
    if exempt_caps:
        md, mt = exempt_caps
        if a.get("exemptDarkCount", 0) > md or a.get("exemptTextCount", 0) > mt:
            failures.append({"tag": tag + "/exemption_overuse", "detail": {"exD": a.get("exemptDark"), "exT": a.get("exemptText")}})


async def settle_before_audit(target):
    """审计采样前确定性稳定等待：运行中的 CSS 过渡全部结束，且控件 disabled/aria 状态连续 4 个 rAF 不变，再过多一个双 rAF。
    仅统计 CSSTransition（'transitionProperty' in a），不受页面常驻 CSSAnimation（如 loading 旋转）阻塞；
    超时也不跳过审计、不放宽 4.5 阈值，仍进入原审计判定。"""
    try:
        await target.wait_for_function("""() => {
          const anims = (typeof document.getAnimations === 'function') ? document.getAnimations() : [];
          const runningTransitions = anims.filter((a) => ('transitionProperty' in a) && a.playState === 'running');
          if (runningTransitions.length > 0) return false;
          const sig = Array.from(document.querySelectorAll('button, [role="button"], .hw-btn, input, select'))
            .map((el) => (el.disabled ? '1' : '0') + ':' + (el.getAttribute('aria-disabled') || '') + ':' + (el.getAttribute('aria-busy') || '')).join('|');
          if (window.__qin772PrevCtrlSig !== sig) {
            window.__qin772PrevCtrlSig = sig;
            window.__qin772StableRaf = 1;
            return false;
          }
          window.__qin772StableRaf = (window.__qin772StableRaf || 1) + 1;
          return window.__qin772StableRaf >= 4;
        }""", arg=None, timeout=12000)
    except Exception:
        pass
    try:
        await target.evaluate("() => new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(() => resolve(true))))")
    except Exception:
        pass


async def eval_safe(target, arg=None, audit_js=""):
    last = None
    for _ in range(3):
        try:
            await settle_before_audit(target)
            return await target.evaluate(audit_js, arg) if arg is not None else await target.evaluate(audit_js)
        except Exception as exc:
            last = str(exc)[:200]
            await asyncio.sleep(0.3)
    return {"auditError": last, "darkTotal": -1, "contrastTotal": -1}


async def launch_chrome(pw):
    try:
        return await pw.chromium.launch(channel="chrome", headless=True)
    except Exception:
        return await pw.chromium.launch(headless=True)


async def audit_sel(owner, selector, audit_js, counter):
    counter[0] += 1
    mark = f"m{counter[0]}"
    n = await owner.evaluate("""([sel, m]) => {
      const els = document.querySelectorAll(sel);
      let tagged = 0;
      for (const el of els) { el.setAttribute('data-qin772-audit', m); tagged++; }
      return tagged;
    }""", [selector, mark])
    if n == 0:
        return {"exists": False}
    info = await owner.evaluate(ELEMENT_INFO_JS, f'[data-qin772-audit="{mark}"]')
    bg = (info or {}).get("bg", "")
    bg_lum = await owner.evaluate("""(sel) => {
      const el = document.querySelector(sel);
      if (!el) return 1.0;
      const chain = [];
      let n = el;
      while (n && n.nodeType === 1) { chain.unshift(getComputedStyle(n).backgroundColor); n = n.parentElement; }
      let rgb = [255, 255, 255];
      for (const c of chain) {
        const m = String(c || '').match(/rgba?\\(([^)]+)\\)/);
        if (!m) continue;
        const ps = m[1].replace(/\\//g, ' ').replace(/,/g, ' ').trim().split(/\\s+/).map(Number);
        if (ps.length < 3 || ps.slice(0, 3).some(Number.isNaN)) continue;
        const a = ps.length >= 4 && !Number.isNaN(ps[3]) ? Math.max(0, Math.min(1, ps[3])) : 1;
        rgb = [rgb[0]*(1-a) + ps[0]*a, rgb[1]*(1-a) + ps[1]*a, rgb[2]*(1-a) + ps[2]*a];
      }
      const lin = (v) => { const x = Math.max(0, Math.min(255, v)) / 255; return x <= 0.03928 ? x / 12.92 : Math.pow((x + 0.055) / 1.055, 2.4); };
      return Math.round((0.2126*lin(rgb[0]) + 0.7152*lin(rgb[1]) + 0.0722*lin(rgb[2])) * 1000) / 1000;
    }""", f'[data-qin772-audit="{mark}"]')
    a = await owner.evaluate(audit_js, {"rootSelector": f'[data-qin772-audit="{mark}"]'})
    await owner.evaluate("""(m) => { document.querySelectorAll('[data-qin772-audit="' + m + '"]').forEach(el => el.removeAttribute('data-qin772-audit')); }""", mark)
    vis = (info or {}).get("visible", False)
    return {
        "exists": True, "visible": vis, "bg": bg, "bgLum": bg_lum, "color": (info or {}).get("color"),
        "darkTotal": a.get("darkTotal"), "contrastTotal": a.get("contrastTotal"),
        "dark": a.get("darkSurfaces", [])[:3], "con": a.get("contrastIssues", [])[:3],
    }


def menu_ok(r):
    return bool(r.get("exists") and r.get("visible") and r.get("bgLum", 0) >= 0.5 and r.get("darkTotal") == 0 and r.get("contrastTotal") == 0)

AUDIT_JS = '\n(opts) => {\n  const options = opts || {};\n  const rootEl = options.rootSelector ? document.querySelector(options.rootSelector) : document;\n  const scope = rootEl || document;\n  const SKIP_TAGS = new Set([\'SCRIPT\', \'STYLE\', \'LINK\', \'META\', \'HEAD\', \'TITLE\', \'NOSCRIPT\', \'TEMPLATE\', \'BR\', \'HR\']);\n  const DARK_ORB = \'.orb-core\';\n  const LED_SEL = \'[class~="led"], [class~="led-dot"], [class*="status-led"], [class*="knob-led"], .lamp-indicator\';\n  const SCRIM_SELF = \'.hw-modal-backdrop, #gwOmnibar, .gw-omnibar-backdrop\';\n  const MEDIA_SELF = \'video, .share-stage canvas, .detail-media video, .media-preview video\';\n  const TEXT_EXEMPT_SEL = \'.share-stage > .share-watermark\';\n\n  function parseColor(str) {\n    if (!str) return null;\n    const s = String(str).trim().toLowerCase();\n    if (s === \'transparent\') return [0, 0, 0, 0];\n    if (s[0] === \'#\') {\n      const h = s.slice(1);\n      if (h.length === 3) return [parseInt(h[0] + h[0], 16), parseInt(h[1] + h[1], 16), parseInt(h[2] + h[2], 16), 1];\n      if (h.length === 6 || h.length === 8) {\n        const a = h.length === 8 ? parseInt(h.slice(6, 8), 16) / 255 : 1;\n        return [parseInt(h.slice(0, 2), 16), parseInt(h.slice(2, 4), 16), parseInt(h.slice(4, 6), 16), a];\n      }\n      return null;\n    }\n    if (s.startsWith(\'rgb\')) {\n      const open = s.indexOf(\'(\');\n      const close = s.lastIndexOf(\')\');\n      if (open < 0 || close < 0) return null;\n      const inner = s.slice(open + 1, close).replace(/\\//g, \' \').replace(/,/g, \' \').trim();\n      const parts = inner.split(/\\s+/).filter(Boolean);\n      if (parts.length < 3) return null;\n      const val = (t) => t.endsWith(\'%\') ? parseFloat(t) * 2.55 : parseFloat(t);\n      const al = (t) => t === undefined ? 1 : (t.endsWith(\'%\') ? parseFloat(t) / 100 : parseFloat(t));\n      const r = val(parts[0]), g = val(parts[1]), b = val(parts[2]), a = al(parts[3]);\n      if ([r, g, b, a].some(v => Number.isNaN(v))) return null;\n      return [r, g, b, Math.max(0, Math.min(1, a))];\n    }\n    return null;\n  }\n\n  function mixOver(fg, bg) {\n    const a = fg[3];\n    return [fg[0] * a + bg[0] * (1 - a), fg[1] * a + bg[1] * (1 - a), fg[2] * a + bg[2] * (1 - a)];\n  }\n\n  function relLum(rgb) {\n    const f = (v) => {\n      const c = Math.max(0, Math.min(255, v)) / 255;\n      return c <= 0.03928 ? c / 12.92 : Math.pow((c + 0.055) / 1.055, 2.4);\n    };\n    return 0.2126 * f(rgb[0]) + 0.7152 * f(rgb[1]) + 0.0722 * f(rgb[2]);\n  }\n\n  function contrastRatio(c1, c2) {\n    const l1 = relLum(c1), l2 = relLum(c2);\n    return (Math.max(l1, l2) + 0.05) / (Math.min(l1, l2) + 0.05);\n  }\n\n  function gradStops(bgImage, baseRgb) {\n    if (!bgImage || bgImage === \'none\' || bgImage.indexOf(\'gradient(\') < 0) return null;\n    const out = [];\n    const re = /(rgba?\\([^)]+\\)|transparent|#[0-9a-fA-F]{3,8})/g;\n    let m;\n    while ((m = re.exec(bgImage)) !== null) {\n      const c = parseColor(m[1]);\n      if (!c) continue;\n      out.push(mixOver(c, baseRgb));\n    }\n    return out.length ? out : null;\n  }\n\n  function shortSel(el) {\n    let s = el.tagName.toLowerCase();\n    if (el.id) s += \'#\' + el.id;\n    const cls = [...(el.classList || [])].filter(c => c && !c.startsWith(\'gw-type-\')).slice(0, 3);\n    if (cls.length) s += \'.\' + cls.join(\'.\');\n    return s;\n  }\n\n  function pathOf(el) {\n    const parts = [];\n    let n = el;\n    while (n && n.nodeType === 1 && parts.length < 6) {\n      parts.unshift(shortSel(n));\n      n = n.parentElement;\n    }\n    return parts.join(\' > \');\n  }\n\n  const infoMap = new Map();\n  const BASE_BG = [255, 255, 255];\n  const darkMap = new Map();\n  const contrastMap = new Map();\n  const exemptDark = [];\n  const exemptText = [];\n  let checkedCount = 0;\n  let visibleCount = 0;\n\n  const allEls = Array.from(scope.querySelectorAll(\'*\'));\n  for (const el of allEls) {\n    if (SKIP_TAGS.has(el.tagName)) continue;\n    let cs, rect;\n    const win = (el.ownerDocument && el.ownerDocument.defaultView) || window;\n    try {\n      cs = win.getComputedStyle(el);\n      rect = el.getBoundingClientRect();\n    } catch (e) {\n      continue;\n    }\n    if (!cs) continue;\n    checkedCount += 1;\n    const pInfo = el.parentElement ? infoMap.get(el.parentElement) : null;\n    const pEff = pInfo ? pInfo.effBg : BASE_BG.slice();\n    const parentVisible = pInfo ? pInfo.visible : true;\n    const bc = parseColor(cs.backgroundColor) || [0, 0, 0, 0];\n    const opacity = parseFloat(cs.opacity || \'1\');\n    const ownVisible = cs.display !== \'none\' && cs.visibility !== \'hidden\' && cs.display !== \'contents\' && !(Number.isFinite(opacity) && opacity <= 0.05) && rect.width > 1 && rect.height > 1;\n    const visible = parentVisible && ownVisible;\n    const bgAfterColor = bc[3] > 0 ? mixOver(bc, pEff) : pEff.slice();\n    const stops = gradStops(cs.backgroundImage, bgAfterColor);\n    let effBg = bgAfterColor;\n    if (stops && stops.length) {\n      effBg = [0, 1, 2].map(i => stops.reduce((acc, st) => acc + st[i], 0) / stops.length);\n    }\n    infoMap.set(el, {cs, rect, visible, pEff, effBg});\n\n    if (!visible) continue;\n    visibleCount += 1;\n    const area = rect.width * rect.height;\n\n    // 1) 非豁免暗色块检查（合成 alpha 后的真实像素亮度，纹理细线 alpha 已正确计入）\n    if (area >= 300) {\n      const bgComp = bc[3] > 0 ? mixOver(bc, pEff) : null;\n      const ownBgDark = bgComp ? (bc[3] >= 0.5 && relLum(bgComp) < 0.09) : false;\n      const gradMinLum = stops ? Math.min(...stops.map(st => relLum(st))) : 99;\n      const ownGradDark = gradMinLum < 0.09;\n      if (ownBgDark || ownGradDark) {\n        let exemptReason = null;\n        if (el.matches(DARK_ORB)) exemptReason = \'orb-core\';\n        else if (area <= 400 && el.matches(LED_SEL)) exemptReason = \'led-indicator\';\n        else if (el.matches(SCRIM_SELF)) exemptReason = \'modal-scrim-self\';\n        else if (el.matches(MEDIA_SELF)) exemptReason = \'media-preview\';\n        else if (el.closest(\'.gw-coverflow--fullscreen\')) exemptReason = \'coverflow-fullscreen-darkroom\';\n        if (exemptReason) {\n          if (exemptDark.length < 30) exemptDark.push({sel: shortSel(el), reason: exemptReason, area: Math.round(area)});\n        } else {\n          const key = shortSel(el) + \'|\' + (cs.backgroundImage !== \'none\' ? \'grad\' : (cs.backgroundColor || \'\'));\n          const item = darkMap.get(key) || {\n            sel: shortSel(el), count: 0, maxArea: 0,\n            sampleBg: cs.backgroundColor,\n            sampleGrad: (cs.backgroundImage || \'\').slice(0, 120),\n            path: pathOf(el),\n          };\n          item.count += 1;\n          item.maxArea = Math.max(item.maxArea, Math.round(area));\n          darkMap.set(key, item);\n        }\n      }\n    }\n\n    // 2) 文字对比度检查（包含普通文本与占位符；禁用态文字 token 亦满足 >=4.5 一并受检）\n    let ownText = \'\';\n    for (const n of el.childNodes) {\n      if (n.nodeType === 3 && n.textContent && n.textContent.trim()) ownText += n.textContent.trim() + \' \';\n    }\n    ownText = ownText.trim();\n    if (ownText || el.children.length === 0) {\n      const txt = (ownText || el.textContent || \'\').trim();\n      if (txt) {\n        if (el.matches(TEXT_EXEMPT_SEL)) {\n          if (exemptText.length < 20) exemptText.push({sel: shortSel(el), text: txt.slice(0, 20)});\n        } else {\n          const fgRaw = parseColor(cs.color) || [30, 32, 36, 1];\n          const fgComp = fgRaw[3] < 1 ? mixOver(fgRaw, effBg) : fgRaw;\n          const ratio = contrastRatio(fgComp, effBg);\n          if (ratio < 4.5) {\n            const key = shortSel(el) + \'|\' + cs.color + \'|\' + Math.round(effBg[0]) + \',\' + Math.round(effBg[1]) + \',\' + Math.round(effBg[2]);\n            const item = contrastMap.get(key) || {\n              sel: shortSel(el), count: 0, minRatio: 99, fg: cs.color,\n              bgSample: \'rgb(\' + effBg.map(v => Math.round(v)).join(\',\') + \')\',\n              path: pathOf(el), text: txt.replace(/\\s+/g, \' \').slice(0, 45),\n            };\n            item.count += 1;\n            item.minRatio = Math.min(item.minRatio, Number(ratio.toFixed(2)));\n            contrastMap.set(key, item);\n          }\n        }\n      }\n    }\n  }\n\n  const docEl = document.documentElement;\n  const body = document.body;\n  const rootStyle = winGet(docEl);\n  const bodyStyle = body ? winGet(body) : rootStyle;\n  function winGet(el) {\n    const w = (el.ownerDocument && el.ownerDocument.defaultView) || window;\n    try { return w.getComputedStyle(el); } catch (e) { return null; }\n  }\n  const pick = (name) => {\n    const v1 = rootStyle ? rootStyle.getPropertyValue(name).trim() : \'\';\n    const v2 = bodyStyle ? bodyStyle.getPropertyValue(name).trim() : \'\';\n    return v1 || v2;\n  };\n  const probeSel = (sel) => {\n    const el = document.querySelector(sel);\n    if (!el) return null;\n    const cs = winGet(el);\n    if (!cs) return null;\n    return {bg: cs.backgroundColor, bgImage: cs.backgroundImage.slice(0, 80), color: cs.color, border: cs.borderTopColor};\n  };\n  const bodyCs = body ? winGet(body) : null;\n  const bodyBg = bodyCs ? bodyCs.backgroundColor : \'\';\n  const htmlBg = rootStyle ? rootStyle.backgroundColor : \'rgb(255, 255, 255)\';\n  const parsedHtmlBg = parseColor(htmlBg) || [255, 255, 255, 1];\n  const parsedBodyBg = parseColor(bodyBg) || parsedHtmlBg;\n  const pageBg = parsedBodyBg[3] > 0 ? mixOver(parsedBodyBg, parsedHtmlBg.slice(0, 3)) : parsedHtmlBg.slice(0, 3);\n\n  return {\n    title: document.title,\n    htmlTheme: docEl.getAttribute(\'data-theme\'),\n    bodyTheme: body ? body.getAttribute(\'data-theme\') : null,\n    bodyBg,\n    bodyBgImage: bodyCs ? bodyCs.backgroundImage.slice(0, 100) : \'\',\n    bodyColor: bodyCs ? bodyCs.color : \'\',\n    pageBg: \'rgb(\' + pageBg.map(v => Math.round(v)).join(\',\') + \')\',\n    pageBgLum: Number(relLum(pageBg).toFixed(4)),\n    tokens: {\n      chassis: pick(\'--chassis-bg\'),\n      panel: pick(\'--panel-dark\'),\n      card: pick(\'--card-start\'),\n      gwSurfaceBg: pick(\'--gw-surface-bg\'),\n      gwText: pick(\'--gw-text\'),\n      gold: pick(\'--gold-primary\'),\n      settingsCard: pick(\'--gw-settings-card-background\'),\n    },\n    probes: {\n      topbar: probeSel(\'header, .topbar-master-deck, .hw-topbar, .workbench-topbar\'),\n      sidebar: probeSel(\'.side-bus, .sidebar, [class*="side-bus"]\'),\n      card: probeSel(\'.bay-inset, .champagne-card, .project-card, .card, .gw-card\'),\n      input: probeSel(\'input:not([type="checkbox"]):not([type="radio"]), select\'),\n      button: probeSel(\'.hw-btn, button\'),\n    },\n    checkedCount,\n    visibleCount,\n    darkTotal: [...darkMap.values()].reduce((s, x) => s + x.count, 0),\n    contrastTotal: [...contrastMap.values()].reduce((s, x) => s + x.count, 0),\n    exemptDarkCount: exemptDark.length,\n    exemptTextCount: exemptText.length,\n    exemptDark,\n    exemptText,\n    darkSurfaces: [...darkMap.values()].sort((a, b) => b.maxArea - a.maxArea),\n    contrastIssues: [...contrastMap.values()].sort((a, b) => a.minRatio - b.minRatio),\n    scrollWidth: docEl.scrollWidth,\n    innerWidth: window.innerWidth,\n  };\n}\n'
SELECT_TEXT_RATIO_JS = r"""(el) => {
  const win = el.ownerDocument.defaultView;
  const cs = win.getComputedStyle(el);
  const parse = (s) => {
    const m = String(s || '').match(/rgba?\(([\d.]+)[,\s]+([\d.]+)[,\s]+([\d.]+)(?:[,\s/]+([\d.]+))?\)/);
    if (!m) return [255, 255, 255, 1];
    return [Number(m[1]), Number(m[2]), Number(m[3]), m[4] === undefined ? 1 : Number(m[4])];
  };
  const lum = (c) => {
    const f = (v) => { v /= 255; return v <= 0.03928 ? v / 12.92 : Math.pow((v + 0.055) / 1.055, 2.4); };
    return 0.2126 * f(c[0]) + 0.7152 * f(c[1]) + 0.0722 * f(c[2]);
  };
  let eff = [255, 255, 255];
  const stack = [];
  let n = el;
  while (n && n.nodeType === 1) { stack.unshift(n); n = n.parentElement; }
  for (const node of stack) {
    const c = parse(win.getComputedStyle(node).backgroundColor);
    if (c[3] > 0) eff = [eff[0] * (1 - c[3]) + c[0] * c[3], eff[1] * (1 - c[3]) + c[1] * c[3], eff[2] * (1 - c[3]) + c[2] * c[3]];
  }
  const fg = parse(cs.color);
  const fgE = [fg[0] * fg[3] + eff[0] * (1 - fg[3]), fg[1] * fg[3] + eff[1] * (1 - fg[3]), fg[2] * fg[3] + eff[2] * (1 - fg[3])];
  const ratio = (Math.max(lum(fgE), lum(eff)) + 0.05) / (Math.min(lum(fgE), lum(eff)) + 0.05);
  return {color: cs.color, bg: cs.backgroundColor, ratio: Number(ratio.toFixed(2)), opacity: Number(cs.opacity || '1'), text: (el.textContent || '').trim().slice(0, 28)};
}"""


async def probe_select_menu(owner, trigger_css, audit_js, label):
    """在 owner（Page 或 Frame）上找可见非禁用触发器（找不到则启用一个可见 select），验证触发器、菜单、选项、禁用与 Escape。"""
    cid = await owner.evaluate("""(sel) => {
      const isVis = (t) => {
        const cs = getComputedStyle(t);
        const r = t.getBoundingClientRect();
        return cs.display !== 'none' && cs.visibility !== 'hidden' && r.width > 15 && r.height > 10;
      };
      const toTrigger = (el) => {
        if (el.tagName === 'SELECT') {
          const sh = el.closest('.gw-select-shell, .select-shell');
          return sh ? sh.querySelector('.gw-select-trigger') : null;
        }
        return el.classList.contains('gw-select-trigger') ? el : el.querySelector('.gw-select-trigger');
      };
      let cands = [...document.querySelectorAll(sel)].map(toTrigger).filter(Boolean);
      // 优先选非禁用且可见、底层 option >= 2 的；其次非禁用可见任意 option 数
      const score = (t) => {
        const sh = t.closest('.gw-select-shell');
        const s = sh && sh.querySelector('select');
        const n = s ? s.options.length : 1;
        return (t.disabled || t.getAttribute('aria-disabled') === 'true' ? 0 : 10) + (n >= 2 ? 3 : 0) + (isVis(t) ? 2 : 0);
      };
      cands.sort((a, b) => score(b) - score(a));
      const t = cands.find((x) => !x.disabled && x.getAttribute('aria-disabled') !== 'true' && isVis(x)) || cands[0];
      if (!t) return null;
      if (t.disabled || t.getAttribute('aria-disabled') === 'true') {
        const sh = t.closest('.gw-select-shell');
        const s = sh && sh.querySelector('select');
        if (s) { s.disabled = false; s.dispatchEvent(new Event('change')); }
        t.disabled = false;
      }
      t.setAttribute('data-q772-probe-trig', '1');
      t.click();
      return t.getAttribute('aria-controls') || '';
    }""", trigger_css)
    await owner.wait_for_timeout(300)
    trig_c = await owner.evaluate("""([js]) => {
      const fn = eval('(' + js + ')');
      const t = document.querySelector('[data-q772-probe-trig="1"]');
      return t ? fn(t) : null;
    }""", [SELECT_TEXT_RATIO_JS])
    menu_info = await owner.evaluate("""([cid, js]) => {
      const fn = eval('(' + js + ')');
      const m = (cid && document.getElementById(cid)) || document.querySelector('.gw-select-menu:not([hidden])');
      if (!m) return {open: false};
      const cs = getComputedStyle(m);
      const open = !m.hidden && cs.display !== 'none' && cs.visibility !== 'hidden';
      m.setAttribute('data-q772-probe-menu', '1');
      const opts = [...m.querySelectorAll('.gw-select-option')].map((o) => {
        const r = fn(o);
        r.selected = o.getAttribute('aria-selected') === 'true' || o.classList.contains('is-selected');
        r.disabled = !!(o.disabled || o.getAttribute('aria-disabled') === 'true' || o.classList.contains('is-disabled'));
        return r;
      });
      const labels = [...m.querySelectorAll('.gw-select-group-label')].map((l) => fn(l));
      return {open, id: m.id || '', bg: cs.backgroundColor, optionCount: opts.length, options: opts, labels};
    }""", [cid, SELECT_TEXT_RATIO_JS])
    hov = None
    msel = '#' + menu_info.get('id', '') if menu_info.get('id') else '[data-q772-probe-menu="1"]'
    opt_loc = owner.locator(f"{msel} .gw-select-option:not(:disabled):not(.is-disabled)").last
    if await opt_loc.count():
        try:
            await opt_loc.hover(timeout=2500)
            await owner.wait_for_timeout(180)
            hov = await owner.evaluate("""([sel, js]) => {
              const o = document.querySelector(sel + ' .gw-select-option:hover') || document.querySelector(sel + ' .gw-select-option.is-highlighted');
              if (!o) return null;
              return eval('(' + js + ')')(o);
            }""", [msel, SELECT_TEXT_RATIO_JS])
        except Exception:
            hov = None
    menu_audit = await owner.evaluate(audit_js, {"rootSelector": "[data-q772-probe-menu=\"1\"]"})
    # 清理 hover 后 Escape 关闭
    await owner.keyboard.press("Escape")
    await owner.wait_for_timeout(250)
    esc_closed = await owner.evaluate("""(mid) => {
      const m = mid ? document.getElementById(mid) : document.querySelector('[data-q772-probe-menu="1"]');
      if (m) m.removeAttribute('data-q772-probe-menu');
      document.querySelectorAll('[data-q772-probe-trig]').forEach((el) => el.removeAttribute('data-q772-probe-trig'));
      return !m || m.hidden || getComputedStyle(m).display === 'none';
    }""", menu_info.get('id') or '')

    dis_t = await owner.evaluate("""(js) => {
      const triggers = [...document.querySelectorAll('button.gw-select-trigger')].filter((t) => t.getBoundingClientRect().width > 10);
      const t = triggers[0];
      if (!t) return null;
      const prev = t.disabled;
      t.disabled = true;
      t.setAttribute('data-q772-dis-trig', '1');
      const r = eval('(' + js + ')')(t);
      t.disabled = prev;
      t.removeAttribute('data-q772-dis-trig');
      return r;
    }""", SELECT_TEXT_RATIO_JS)

    issues = []
    if not trig_c or trig_c.get("ratio", 0) < 4.5 or float(trig_c.get("opacity", 1)) < 0.99:
        issues.append({"type": "trigger", "value": trig_c})
    if not menu_info.get("open"):
        issues.append({"type": "menu_not_open", "menu": {k: v for k, v in menu_info.items() if k not in ("options", "labels")}})
    else:
        bad_opts = [o for o in menu_info.get("options", []) if o.get("ratio", 0) < 4.5]
        if bad_opts:
            issues.append({"type": "option_contrast", "items": bad_opts[:5]})
        bad_lbl = [l for l in menu_info.get("labels", []) if l.get("ratio", 0) < 4.5]
        if bad_lbl:
            issues.append({"type": "group_label_contrast", "items": bad_lbl[:5]})
        if menu_audit.get("darkTotal") != 0 or menu_audit.get("contrastTotal") != 0:
            issues.append({"type": "menu_audit", "dark": menu_audit.get("darkSurfaces", [])[:3], "con": menu_audit.get("contrastIssues", [])[:4]})
    if hov and hov.get("ratio", 99) < 4.5:
        issues.append({"type": "option_hover_contrast", "value": hov})
    if dis_t and dis_t.get("ratio", 0) < 4.5:
        issues.append({"type": "disabled_trigger_contrast", "value": dis_t})
    if not esc_closed:
        issues.append({"type": "escape_not_closed"})
    return {
        "label": label, "pass": not issues, "issues": issues,
        "trigRatio": trig_c.get("ratio") if trig_c else None,
        "optionCount": menu_info.get("optionCount", 0),
        "minOptRatio": min([o["ratio"] for o in menu_info.get("options", [])] or [0]) if menu_info.get("open") else None,
        "hoverRatio": hov.get("ratio") if hov else None,
        "disabledRatio": dis_t.get("ratio") if dis_t else None,
        "escClosed": esc_closed,
    }



COVERFLOW_AUDIT_JS = r"""
(surfaceSel) => {
  const root = document.querySelector(surfaceSel);
  if (!root) return {exists: false, rootSelector: surfaceSel};
  const parseRgba = (s) => {
    const m = String(s || '').match(/rgba?\(([^)]+)\)/);
    if (!m) return [0, 0, 0, 0];
    const ps = m[1].replace(/\//g, ' ').replace(/,/g, ' ').trim().split(/\s+/).map(Number);
    if (ps.length < 3 || ps.slice(0, 3).some(Number.isNaN)) return [0, 0, 0, 0];
    return [ps[0], ps[1], ps[2], ps.length >= 4 && !Number.isNaN(ps[3]) ? Math.max(0, Math.min(1, ps[3])) : 1];
  };
  const bgAt = (el) => {
    const chain = [];
    let n = el;
    while (n && n.nodeType === 1) { chain.unshift(getComputedStyle(n).backgroundColor); n = n.parentElement; }
    let rgb = [255, 255, 255];
    for (const c of chain) {
      const p = parseRgba(c);
      rgb = [rgb[0] * (1 - p[3]) + p[0] * p[3], rgb[1] * (1 - p[3]) + p[1] * p[3], rgb[2] * (1 - p[3]) + p[2] * p[3]];
    }
    return rgb;
  };
  const lin = (v) => { const x = Math.max(0, Math.min(255, v)) / 255; return x <= 0.03928 ? x / 12.92 : Math.pow((x + 0.055) / 1.055, 2.4); };
  const lum = (rgb) => 0.2126 * lin(rgb[0]) + 0.7152 * lin(rgb[1]) + 0.0722 * lin(rgb[2]);
  const ratioOf = (fg, bg) => {
    const l1 = lum(fg), l2 = lum(bg);
    return Math.round(((Math.max(l1, l2) + 0.05) / (Math.min(l1, l2) + 0.05)) * 100) / 100;
  };
  const isVisible = (el) => {
    const r = el.getBoundingClientRect();
    if (r.width < 1 || r.height < 1 || el.getClientRects().length === 0) return false;
    let n = el;
    while (n && n.nodeType === 1) {
      const cs = getComputedStyle(n);
      if (cs.display === 'none' || cs.visibility === 'hidden' || cs.visibility === 'collapse') return false;
      if (parseFloat(cs.opacity || '1') === 0) return false;
      n = n.parentElement;
    }
    return true;
  };

  const rcs = getComputedStyle(root);
  const rbg = bgAt(root);
  const rootLum = Math.round(lum(rbg) * 10000) / 10000;
  const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
  let node = walker.nextNode();
  let scanned = 0;
  let minRatio = 999;
  const contrastIssues = [];
  const probes = {};
  while (node) {
    const txt = (node.nodeValue || '').replace(/\s+/g, ' ').trim();
    const el = node.parentElement;
    if (txt && el && !['SCRIPT', 'STYLE', 'NOSCRIPT'].includes(el.tagName) && isVisible(el)) {
      scanned += 1;
      const bg = bgAt(el);
      const c = parseRgba(getComputedStyle(el).color);
      const fg = [c[0] * c[3] + bg[0] * (1 - c[3]), c[1] * c[3] + bg[1] * (1 - c[3]), c[2] * c[3] + bg[2] * (1 - c[3])];
      const ratio = ratioOf(fg, bg);
      if (ratio < minRatio) minRatio = ratio;
      const rec = {
        tag: el.tagName.toLowerCase() + '.' + String(el.className || '').trim().replace(/\s+/g, '.'),
        text: txt.slice(0, 40),
        color: getComputedStyle(el).color,
        bg: 'rgb(' + bg.map((v) => Math.round(v)).join(', ') + ')',
        ratio: ratio,
      };
      if (ratio < 4.5) contrastIssues.push(rec);
      if (el.closest('.gw-coverflow-current-name') && !probes.currentName) probes.currentName = rec;
      if (txt === 'CHANNELS:' && !probes.channelLabel) probes.channelLabel = rec;
      if (el.closest('.gw-coverflow-count') && !probes.countLabel) probes.countLabel = rec;
    }
    node = walker.nextNode();
  }
  return {
    exists: true,
    rootSelector: surfaceSel,
    htmlTheme: document.documentElement.getAttribute('data-theme'),
    role: root.getAttribute('role') || '',
    rootBg: rcs.backgroundColor,
    rootLum: rootLum,
    scanned: scanned,
    minRatio: scanned ? minRatio : 0,
    contrastTotal: contrastIssues.length,
    contrastIssues: contrastIssues.slice(0, 12),
    probes: probes,
  };
}
"""


async def run_coverflow_native_check(browser, proxy, failures, summary):
    from urllib.parse import quote
    cf_sum = {}
    ctx = await browser.new_context(viewport={"width": 1440, "height": 960}, service_workers="block", locale="zh-CN")
    await ctx.route("**/*", proxy)
    await ctx.add_init_script(THEME_INIT + '("light");')
    page = await ctx.new_page()
    errs = []
    page.on("pageerror", lambda e: errs.append(str(e)))
    try:
        await page.goto(ORIGIN + "/static/embeds/asset-manager.html", wait_until="domcontentloaded", timeout=30000)
        await page.wait_for_function("() => document.documentElement.getAttribute('data-theme') === 'light'", timeout=15000)
        await page.wait_for_function("() => { const sk = document.getElementById('assetManagerBootSkeleton'); return !sk || sk.hidden || getComputedStyle(sk).display === 'none'; }", arg=None, timeout=15000)
        await page.wait_for_timeout(1200)
        svg_a = "data:image/svg+xml;utf8," + quote('<svg xmlns="http://www.w3.org/2000/svg" width="640" height="360"><rect width="100%" height="100%" fill="rgb(32,48,64)"/><circle cx="320" cy="180" r="90" fill="rgb(216,184,110)"/></svg>', safe="")
        svg_b = "data:image/svg+xml;utf8," + quote('<svg xmlns="http://www.w3.org/2000/svg" width="640" height="360"><rect width="100%" height="100%" fill="rgb(52,42,60)"/><rect x="180" y="100" width="280" height="160" fill="rgb(120,160,190)"/></svg>', safe="")
        assets = [
            {"id": "q772-cf-1", "name": "雨夜破庙定妆母带01.png", "kind": "image", "mime_type": "image/png", "mediaSrc": svg_a},
            {"id": "q772-cf-2", "name": "雨夜破庙参考图02.png", "kind": "image", "mime_type": "image/png", "mediaSrc": svg_b},
        ]

        async def open_native(mode, sel):
            detail = {"mode": mode, "assets": assets, "currentAssetId": "q772-cf-1"}
            if mode == "editor":
                detail["host"] = ".asset-page"
            for _ in range(20):
                await page.evaluate("(d) => window.dispatchEvent(new CustomEvent('gw:asset-coverflow-open', { detail: d }))", detail)
                try:
                    await page.wait_for_selector(sel, state="visible", timeout=600)
                    return True
                except Exception:
                    continue
            return False

        # 1) 非全屏/嵌入式 Coverflow（mode='editor' -> section.gw-coverflow--embedded）：必须翻浅且所有可见文字 >= 4.5
        try:
            ok_open = await open_native("editor", "section.gw-coverflow--embedded")
            if not ok_open:
                failures.append({"tag": "coverflow/embedded_open", "detail": "未打开原生嵌入式 Coverflow"})
                cf_sum["embedded"] = {"exists": False}
            else:
                await page.wait_for_function("() => { const el = document.querySelector('section.gw-coverflow--embedded .gw-coverflow-current-name'); return el && el.textContent.trim().length > 0; }", arg=None, timeout=15000)
                emb = await eval_safe(page, "section.gw-coverflow--embedded", COVERFLOW_AUDIT_JS)
                if not emb.get("exists"):
                    # 若页面内嵌模块异步重绘移除挂载节点，重开一次后仍严格按原阈值审计（不跳过、不放宽）
                    await open_native("editor", "section.gw-coverflow--embedded")
                    emb = await eval_safe(page, "section.gw-coverflow--embedded", COVERFLOW_AUDIT_JS)
                cf_sum["embedded"] = emb
                if not emb.get("exists"):
                    failures.append({"tag": "coverflow/embedded_missing", "detail": emb})
                else:
                    if emb.get("htmlTheme") != "light" or float(emb.get("rootLum") or 0) < 0.5:
                        failures.append({"tag": "coverflow/embedded_bg_not_light", "detail": {"rootBg": emb.get("rootBg"), "rootLum": emb.get("rootLum")}})
                    if int(emb.get("scanned") or 0) < 2:
                        failures.append({"tag": "coverflow/embedded_scanned_too_few", "detail": emb.get("scanned")})
                    if int(emb.get("contrastTotal") if emb.get("contrastTotal") is not None else -1) != 0:
                        failures.append({"tag": "coverflow/embedded_contrast", "detail": {"minRatio": emb.get("minRatio"), "issues": emb.get("contrastIssues")}})
                    cur = (emb.get("probes") or {}).get("currentName") or {}
                    if not cur or float(cur.get("ratio") or 0) < 4.5:
                        failures.append({"tag": "coverflow/embedded_current_name", "detail": cur or "未找到可见 .gw-coverflow-current-name"})
        except Exception as exc:
            cf_sum["embedded_error"] = str(exc)[:300]
            failures.append({"tag": "coverflow/embedded_exception", "detail": str(exc)[:300]})

        # 2) 全屏 Coverflow（mode='fullscreen' -> section.gw-coverflow--fullscreen[role=dialog]）：暗房豁免不翻转且所有可见文字 >= 4.5
        try:
            ok_open_fs = await open_native("fullscreen", "section.gw-coverflow--fullscreen")
            if not ok_open_fs:
                failures.append({"tag": "coverflow/fullscreen_open", "detail": "未打开原生全屏 Coverflow"})
                cf_sum["fullscreen"] = {"exists": False}
            else:
                await page.wait_for_function("() => { const el = document.querySelector('section.gw-coverflow--fullscreen .gw-coverflow-channel > span'); return el && el.textContent.trim() === 'CHANNELS:'; }", arg=None, timeout=15000)
                full = await eval_safe(page, "section.gw-coverflow--fullscreen", COVERFLOW_AUDIT_JS)
                cf_sum["fullscreen"] = full
                if not full.get("exists"):
                    failures.append({"tag": "coverflow/fullscreen_missing", "detail": full})
                else:
                    if full.get("role") != "dialog":
                        failures.append({"tag": "coverflow/fullscreen_role", "detail": full.get("role")})
                    if full.get("rootBg") == "rgb(255, 255, 255)" or float(full.get("rootLum") if full.get("rootLum") is not None else 1) > 0.05:
                        failures.append({"tag": "coverflow/fullscreen_darkroom_flipped", "detail": {"rootBg": full.get("rootBg"), "rootLum": full.get("rootLum")}})
                    if int(full.get("scanned") or 0) < 10:
                        failures.append({"tag": "coverflow/fullscreen_scanned_too_few", "detail": full.get("scanned")})
                    if int(full.get("contrastTotal") if full.get("contrastTotal") is not None else -1) != 0:
                        failures.append({"tag": "coverflow/fullscreen_contrast", "detail": {"minRatio": full.get("minRatio"), "issues": full.get("contrastIssues")}})
                    ch = (full.get("probes") or {}).get("channelLabel") or {}
                    cnt = (full.get("probes") or {}).get("countLabel") or {}
                    if not ch or float(ch.get("ratio") or 0) < 4.5:
                        failures.append({"tag": "coverflow/fullscreen_channel_label", "detail": ch or "未找到 CHANNELS:"})
                    if not cnt or float(cnt.get("ratio") or 0) < 4.5:
                        failures.append({"tag": "coverflow/fullscreen_count", "detail": cnt or "未找到 .gw-coverflow-count"})
        except Exception as exc:
            cf_sum["fullscreen_error"] = str(exc)[:300]
            failures.append({"tag": "coverflow/fullscreen_exception", "detail": str(exc)[:300]})

        if errs:
            cf_sum["pageErrors"] = errs[:5]
    finally:
        await ctx.close()
    cf_sum["pass"] = not any(str(f.get("tag", "")).startswith("coverflow/") for f in failures)
    summary["coverflowNative"] = cf_sum
    emb_r = (cf_sum.get("embedded") or {}).get("minRatio")
    fs_r = (cf_sum.get("fullscreen") or {}).get("minRatio")
    print("QIN772-MAIN [7/7] native coverflow embedded(minRatio=" + str(emb_r) + ") + fullscreen(minRatio=" + str(fs_r) + ", rootBg=" + str((cf_sum.get("fullscreen") or {}).get("rootBg")) + ") done, failures=" + str(len(failures)), flush=True)


async def run_main():
    failures = []
    summary = {}
    ctl = {"delay_meta": 0.0, "delay_access": 0.0, "fail_obs": False, "fail_proj_create": False}

    with TestClient(create_app()) as client:
        # 基础分享素材（与 origin/master 暗色基线同构：2 张图 + 密码 qin772-pass）
        imp0 = client.post("/api/asset-registry/assets/import", headers=AUTH, json={"items": [
            {"name": "qin772-frame-a.png", "kind": "image", "tags": ["q772"], "metadata": {}},
            {"name": "qin772-frame-b.png", "kind": "image", "tags": ["q772"], "metadata": {}},
        ]})
        asset_ids0 = imp0.json().get("asset_ids", []) if imp0.status_code == 200 else []
        s0 = client.post("/api/asset-reviews/shares", headers=AUTH, json={"asset_ids": asset_ids0, "title": "亮色主题审阅验证分享", "password": "qin772-pass"})
        summary["baseShareStatus"] = s0.status_code
        proxy = make_proxy(client, ctl)

        # 挂载根与工作流文档造数（用于右键菜单与侧栏入口）
        media_root = (TMP_ROOT / "media-lib").resolve()
        (media_root / "子素材A").mkdir(parents=True, exist_ok=True)
        (media_root / "场景参考").mkdir(parents=True, exist_ok=True)
        g = client.get("/api/storage-settings/roots?probe=false", headers=AUTH)
        rev = g.json().get("revision", 1) if g.status_code == 200 else 1
        pr = client.post("/api/storage-settings/roots", headers=AUTH, json={"path": str(media_root), "expected_version": rev})
        summary["mountRootStatus"] = pr.status_code
        wf_r = client.post("/api/god_workflow/documents?name=QIN772亮色菜单工作流", headers=AUTH, json={"1": {"class_type": "SaveImage", "inputs": {"filename_prefix": "q772"}}})
        summary["wfDocStatus"] = wf_r.status_code

        async with async_playwright() as pw:
            browser = await launch_chrome(pw)

            # ===== B. 主题切换 / 持久化 / 冷读无暗闪 / 跨页 / QIN-613 读写异常降级与原始异常上抛 =====
            th = {}
            ctx = await browser.new_context(viewport={"width": 1440, "height": 960}, service_workers="block")
            await ctx.route("**/*", proxy)
            page = await ctx.new_page()
            perrs = []
            page.on("pageerror", lambda e: perrs.append(str(e)))
            await page.goto(f"{ORIGIN}/static/pages/settings.html", wait_until="domcontentloaded")
            await page.evaluate("() => { localStorage.setItem('studio_theme','dark'); localStorage.setItem('canvas_theme','dark'); localStorage.setItem('theme','dark'); }")
            await page.goto(f"{ORIGIN}/static/pages/settings.html", wait_until="domcontentloaded")
            await page.add_init_script(INSTRUMENT_INIT)
            await page.reload(wait_until="domcontentloaded")
            await page.wait_for_timeout(450)
            th["initial"] = await page.evaluate("() => ({html: document.documentElement.getAttribute('data-theme'), ls: localStorage.getItem('studio_theme')})")
            await page.wait_for_selector("#themeToggle", state="visible", timeout=8000)
            await page.click("#themeToggle")
            await page.wait_for_timeout(300)
            th["afterClick"] = await page.evaluate("() => ({html: document.documentElement.getAttribute('data-theme'), body: document.body.getAttribute('data-theme'), ls: [localStorage.getItem('studio_theme'), localStorage.getItem('canvas_theme'), localStorage.getItem('theme')]})")
            await page.evaluate("() => { window.__themeWrites = []; }")
            await page.reload(wait_until="domcontentloaded")
            await page.wait_for_timeout(450)
            th["afterReload"] = await page.evaluate("() => ({html: document.documentElement.getAttribute('data-theme'), ls: localStorage.getItem('studio_theme'), writes: window.__themeWrites || []})")
            th["crossPages"] = []
            for purl in ("/static/pages/projects.html", "/static/pages/assets.html", "/static/pages/index.html", "/static/pages/workflow.html"):
                await page.goto(ORIGIN + purl, wait_until="domcontentloaded")
                await page.wait_for_function("() => document.documentElement.getAttribute('data-theme') === 'light'", timeout=15000)
                await page.wait_for_timeout(350)
                st = await page.evaluate("() => ({html: document.documentElement.getAttribute('data-theme'), body: document.body ? document.body.getAttribute('data-theme') : null, ls: localStorage.getItem('studio_theme'), writes: window.__themeWrites || [], bg: getComputedStyle(document.body).backgroundColor})")
                th["crossPages"].append(st)
            p2 = await ctx.new_page()
            await p2.goto(f"{ORIGIN}/static/pages/projects.html", wait_until="domcontentloaded")
            await p2.wait_for_function("() => document.documentElement.getAttribute('data-theme') === 'light'", timeout=15000)
            th["newTab"] = await p2.evaluate("() => ({html: document.documentElement.getAttribute('data-theme'), ls: localStorage.getItem('studio_theme')})")
            await p2.close()
            await page.goto(f"{ORIGIN}/static/pages/settings.html", wait_until="domcontentloaded")
            await page.wait_for_selector("#themeToggle", state="visible", timeout=8000)
            await page.click("#themeToggle")
            await page.wait_for_timeout(250)
            await page.goto(f"{ORIGIN}/static/pages/projects.html", wait_until="domcontentloaded")
            await page.wait_for_function("() => document.documentElement.getAttribute('data-theme') === 'dark'", timeout=15000)
            th["backToDark"] = await page.evaluate("() => ({html: document.documentElement.getAttribute('data-theme'), ls: localStorage.getItem('studio_theme'), bg: getComputedStyle(document.body).backgroundColor})")
            th["pageErrors"] = perrs
            await ctx.close()

            if th["initial"]["html"] != "dark":
                failures.append({"tag": "theme/initial_dark", "detail": th["initial"]})
            ac = th["afterClick"]
            if ac["html"] != "light" or ac["body"] != "light" or ac["ls"] != ["light", "light", "light"]:
                failures.append({"tag": "theme/after_click_light", "detail": ac})
            ar = th["afterReload"]
            if ar["html"] != "light" or ar["ls"] != "light" or "dark" in ar["writes"]:
                failures.append({"tag": "theme/reload_no_dark_flash", "detail": ar})
            for cp in th["crossPages"]:
                if cp["html"] != "light" or cp["body"] not in ("light", None) or cp["ls"] != "light" or "dark" in cp["writes"]:
                    failures.append({"tag": "theme/cross_page", "detail": cp})
            if th["newTab"]["html"] != "light" or th["newTab"]["ls"] != "light":
                failures.append({"tag": "theme/new_tab_cold_read", "detail": th["newTab"]})
            if th["backToDark"]["html"] != "dark" or th["backToDark"]["ls"] != "dark":
                failures.append({"tag": "theme/back_to_dark", "detail": th["backToDark"]})

            # setItem 抛错：UI 边界降级（恢复原 dark、弹提示、无未捕获异常）
            ctx_s = await browser.new_context(viewport={"width": 1440, "height": 960}, service_workers="block")
            await ctx_s.route("**/*", proxy)
            await ctx_s.add_init_script(r"""
              (() => {
                const origSet = Storage.prototype.setItem;
                try {
                  origSet.call(localStorage, 'studio_theme', 'dark');
                  origSet.call(localStorage, 'canvas_theme', 'dark');
                  origSet.call(localStorage, 'theme', 'dark');
                } catch (e) {}
                Storage.prototype.setItem = function(k, v) {
                  if (k === 'studio_theme' || k === 'canvas_theme' || k === 'theme') {
                    throw new DOMException('QIN772 simulated setItem failure', 'QuotaExceededError');
                  }
                  return origSet.call(this, k, v);
                };
              })();
            """)
            ps = await ctx_s.new_page()
            s_err, s_dlg = [], []
            ps.on("pageerror", lambda e: s_err.append(str(e)))
            ps.on("dialog", lambda d: (s_dlg.append(d.message), asyncio.ensure_future(d.accept())))
            await ps.goto(f"{ORIGIN}/static/pages/settings.html", wait_until="domcontentloaded")
            await ps.wait_for_selector("#themeToggle", state="visible", timeout=8000)
            await ps.wait_for_timeout(300)
            # 同 context 直接验证 StudioTheme.set 抛出原异常实例且不改变 DOM data-theme（QIN-613 契约）
            th["studioThemeDirectRethrow"] = await ps.evaluate("""() => {
              const beforeHtml = document.documentElement.getAttribute('data-theme');
              const prevSet = Storage.prototype.setItem;
              const sentinel = new DOMException('qin772-sentinel-quota', 'QuotaExceededError');
              Storage.prototype.setItem = function(k, v) {
                if (k === 'studio_theme' || k === 'canvas_theme' || k === 'theme') throw sentinel;
                return prevSet.call(this, k, v);
              };
              let caught = null;
              try { window.StudioTheme.set('light'); } catch (e) { caught = e; }
              Storage.prototype.setItem = prevSet;
              return {
                sameInstance: caught === sentinel,
                name: caught && caught.name,
                beforeHtml,
                afterHtml: document.documentElement.getAttribute('data-theme'),
                lsStudio: (() => { try { return localStorage.getItem('studio_theme'); } catch (e) { return 'ERR'; } })(),
              };
            }""")
            await ps.click("#themeToggle")
            await ps.wait_for_timeout(350)
            th["setItemThrows"] = {
                "html": await ps.evaluate("() => document.documentElement.getAttribute('data-theme')"),
                "ls": await ps.evaluate("() => localStorage.getItem('studio_theme')"),
                "dialogs": s_dlg, "pageErrors": s_err,
            }
            await ctx_s.close()
            dr = th["studioThemeDirectRethrow"]
            if not (dr["sameInstance"] and dr["name"] == "QuotaExceededError" and dr["beforeHtml"] == "dark" and dr["afterHtml"] == "dark"):
                failures.append({"tag": "theme/qin613_rethrow_original_error", "detail": dr})
            sit = th["setItemThrows"]
            if sit["html"] != "dark" or sit["ls"] != "dark" or sit["pageErrors"] or "保存主题偏好失败，请检查存储设置。" not in sit["dialogs"]:
                failures.append({"tag": "theme/set_item_throws_degrade", "detail": sit})

            ctx_g = await browser.new_context(viewport={"width": 1440, "height": 960}, service_workers="block")
            await ctx_g.route("**/*", proxy)
            await ctx_g.add_init_script(r"""
              (() => {
                const origGet = Storage.prototype.getItem;
                Storage.prototype.getItem = function(k) {
                  if (k === 'studio_theme' || k === 'canvas_theme' || k === 'theme') {
                    throw new DOMException('QIN772 simulated theme read failure', 'SecurityError');
                  }
                  return origGet.call(this, k);
                };
              })();
            """)
            pg = await ctx_g.new_page()
            g_err = []
            pg.on("pageerror", lambda e: g_err.append(str(e)))
            await pg.goto(f"{ORIGIN}/static/pages/projects.html", wait_until="domcontentloaded")
            await pg.wait_for_timeout(900)
            th["getThrows"] = await pg.evaluate("() => ({html: document.documentElement.getAttribute('data-theme')})")
            th["getThrows"]["errors"] = g_err
            await ctx_g.close()
            if th["getThrows"]["html"] != "dark" or g_err:
                failures.append({"tag": "theme/get_theme_throws_degrade", "detail": th["getThrows"]})
            summary["themePersistence"] = th
            print("QIN772-MAIN [1/6] theme persistence & QIN-613 done, failures=" + str(len(failures)), flush=True)

            # 造富数据
            now = int(time.time())
            for i, (nm, s_off, d_off) in enumerate([
                ("QIN772 星港预告片", -3, 14), ("QIN772 玄胤短片集", -1, 9), ("QIN772 城市微光", 2, 20),
            ]):
                client.post("/api/asset-registry/projects", headers=AUTH, json={
                    "name": nm, "project_type": "film", "description": f"QIN-772 亮色验收 {i}",
                    "start_at": now + s_off * 86400, "due_at": now + d_off * 86400,
                })
            imp2 = client.post("/api/asset-registry/assets/import", headers=AUTH, json={"items": [
                {"name": "qin772-rich-1.png", "kind": "image", "tags": ["q772", "场景"], "metadata": {}},
                {"name": "qin772-rich-2.png", "kind": "image", "tags": ["q772", "角色"], "metadata": {}},
                {"name": "qin772-rich-3.png", "kind": "image", "tags": ["q772", "道具"], "metadata": {}},
            ]})
            more_ids = imp2.json().get("asset_ids", []) if imp2.status_code == 200 else []
            all_asset_ids = asset_ids0 + more_ids

            async def make_share(password=None, title="QIN772分享"):
                body = {"asset_ids": all_asset_ids, "title": title}
                if password:
                    body["password"] = password
                r = client.post("/api/asset-reviews/shares", headers=AUTH, json=body)
                return str(r.json().get("share_token") or r.json().get("token") or "")

            tok_pw = await make_share("Qin772Pass!", "QIN772 密码审阅")
            tok_open = await make_share(None, "QIN772 免密审阅")
            tok_dark = await make_share("Qin772Pass!", "QIN772 暗色回归")

            async def new_page(theme="light", width=1440, height=960):
                ctx = await browser.new_context(viewport={"width": width, "height": height}, service_workers="block", locale="zh-CN")
                await ctx.route("**/*", proxy)
                if theme is not None:
                    await ctx.add_init_script(THEME_INIT + "(" + json.dumps(theme) + ");")
                page = await ctx.new_page()
                errs = []
                page.on("pageerror", lambda e: errs.append(str(e)))
                return ctx, page, errs

            # ===== C1. 分享 7 亮态 + 暗色零串色 =====
            share = {}
            ctx, page, errs = await new_page("light")
            ctl["delay_meta"] = 1.0
            try:
                await page.goto(f"{ORIGIN}/share/{tok_pw}", wait_until="domcontentloaded", timeout=30000)
                await page.wait_for_selector(".share-loading[aria-busy='true']", state="visible", timeout=8000)
                share["loading"] = await eval_safe(page, None, AUDIT_JS)
                ctl["delay_meta"] = 0.0
                await page.wait_for_selector("#shareAccessForm", state="visible", timeout=15000)
                await page.wait_for_timeout(250)
                share["password"] = await eval_safe(page, None, AUDIT_JS)
                await page.fill(".share-access-card input[name='password']", "wrong-pass-000")
                await page.click(".share-access-card button[type='submit']")
                await page.wait_for_function("() => (document.querySelector('.share-access-error')?.textContent || '').trim().length > 2", timeout=12000)
                share["wrong_password"] = await eval_safe(page, None, AUDIT_JS)
                ctl["delay_access"] = 1.2
                await page.fill(".share-access-card input[name='password']", "Qin772Pass!")
                await page.click(".share-access-card button[type='submit']")
                await page.wait_for_timeout(250)
                share["verifying_inflight"] = await eval_safe(page, None, AUDIT_JS)
                ctl["delay_access"] = 0.0
                await page.wait_for_selector(".share-head", state="visible", timeout=20000)
                await page.wait_for_timeout(900)
                share["unlocked"] = await eval_safe(page, None, AUDIT_JS)
            except Exception as exc:
                failures.append({"tag": "share/flow_exception", "detail": str(exc)[:300]})
            ctl["delay_meta"] = 0.0
            ctl["delay_access"] = 0.0
            await ctx.close()

            ctx, page, errs = await new_page("light")
            await page.goto(f"{ORIGIN}/share/{tok_open}", wait_until="domcontentloaded", timeout=30000)
            await page.wait_for_selector(".share-head", state="visible", timeout=20000)
            await page.wait_for_timeout(900)
            share["unlocked_open"] = await eval_safe(page, None, AUDIT_JS)
            await ctx.close()

            ctx, page, errs = await new_page("light")
            await page.goto(f"{ORIGIN}/share/definitely-invalid-qin772-token", wait_until="domcontentloaded", timeout=30000)
            await page.wait_for_selector(".share-error", state="visible", timeout=15000)
            share["invalid_error"] = await eval_safe(page, None, AUDIT_JS)
            await ctx.close()

            ctx, page, errs = await new_page("dark")
            await page.goto(f"{ORIGIN}/share/{tok_dark}", wait_until="domcontentloaded", timeout=30000)
            await page.wait_for_selector("#shareAccessForm", state="visible", timeout=15000)
            share["dark_password_bg"] = await page.evaluate("() => getComputedStyle(document.body).backgroundColor")
            await page.fill(".share-access-card input[name='password']", "Qin772Pass!")
            await page.click(".share-access-card button[type='submit']")
            await page.wait_for_selector(".share-head", state="visible", timeout=20000)
            await page.wait_for_timeout(600)
            share["dark_unlocked"] = {"html": await page.evaluate("() => document.documentElement.getAttribute('data-theme')"), "bodyBg": await page.evaluate("() => getComputedStyle(document.body).backgroundColor")}
            await ctx.close()

            share_passed = []
            for k in ("loading", "password", "wrong_password", "verifying_inflight", "unlocked", "unlocked_open", "invalid_error"):
                a = share.get(k) or {}
                before_n = len(failures)
                check_light_audit(a, f"share/{k}", failures, body_allowed_null=False, exempt_caps=(2, 1))
                if len(failures) == before_n:
                    share_passed.append(k)
            if not str(share.get("dark_password_bg", "")).startswith("rgb(9, 10, 13)"):
                failures.append({"tag": "share/dark_password_drift", "detail": share.get("dark_password_bg")})
            if share.get("dark_unlocked", {}).get("html") != "dark":
                failures.append({"tag": "share/dark_unlocked_drift", "detail": share.get("dark_unlocked")})
            summary["sharePassedLightStates"] = share_passed
            print("QIN772-MAIN [2/6] share 7 light + dark done, failures=" + str(len(failures)), flush=True)

            # ===== C2. 富数据 10 主页面亮色（含子 iframe、原硬编码工具类可见元素零黑块兜底、选中态） =====
            rich = {}
            raw_class_contrast_summary = {}
            for key, path in PAGES[:10]:
                ctx, page, errs = await new_page("light")
                try:
                    await page.goto(ORIGIN + path, wait_until="domcontentloaded", timeout=30000)
                    await page.wait_for_timeout(2000)
                    if key == "assets":
                        try:
                            rows = page.locator(".asset-manager-root .tree-row, .asset-manager-root .nav-row, .tree-node-card")
                            for i in range(min(await rows.count(), 6)):
                                r = rows.nth(i)
                                if await r.is_visible():
                                    await r.click(timeout=2000)
                                    break
                        except Exception:
                            pass
                        await page.wait_for_timeout(450)
                    info = await eval_safe(page, None, AUDIT_JS)
                    check_light_audit(info, f"page/{key}/main", failures, body_allowed_null=True)
                    # 原硬编码暗色工具类在亮色下的计算样式审计计数（证明非空检查）
                    raw_probe = await page.evaluate("""() => {
                      const sels = ['[class*="bg-[#07080b]"]', '[class*="bg-[#0a0c10]"]', '[class*="bg-[#090a0d]"]', '[class*="bg-black"]', '[class~="text-white"]', '[class*="text-slate-100"]', '[class*="text-slate-200"]', '[class*="text-slate-300"]', '[class*="border-white/10"]'];
                      const set = new Set();
                      for (const s of sels) { try { document.querySelectorAll(s).forEach(e => set.add(e)); } catch (e) {} }
                      let vis = 0;
                      for (const el of set) {
                        const cs = getComputedStyle(el); const r = el.getBoundingClientRect();
                        if (cs.display !== 'none' && cs.visibility !== 'hidden' && r.width >= 2 && r.height >= 2) vis++;
                      }
                      return {elementsWithRawClasses: set.size, visibleRawElements: vis};
                    }""")
                    raw_ceil = RAW_CEILINGS.get(key, 0)
                    raw_probe["staticCeiling"] = raw_ceil
                    raw_class_contrast_summary[key] = raw_probe
                    # 运行期 DOM 可能克隆模板（元素个数不等于静态 HTML 字符串次数）；
                    # 源码棘轮由上方静态测试锁死，运行期视觉判据统一由全量 AUDIT_JS darkTotal/contrastTotal==0 承担，此处保留真实可见探针非空覆盖证明。
                    if raw_ceil > 0 and raw_probe.get("visibleRawElements", 0) <= 0:
                        failures.append({"tag": f"page/{key}/rawClassCoverageEmpty", "detail": raw_probe})
                    child_bad = []
                    for fr in page.frames:
                        if fr == page.main_frame:
                            continue
                        fi = await eval_safe(fr, None, AUDIT_JS)
                        if fi.get("darkTotal") != 0 or fi.get("contrastTotal") != 0 or fi.get("auditError"):
                            child_bad.append({"url": fr.url[:70], "darkTotal": fi.get("darkTotal"), "contrastTotal": fi.get("contrastTotal"), "dark": fi.get("darkSurfaces", [])[:2], "con": fi.get("contrastIssues", [])[:2]})
                    if child_bad:
                        failures.append({"tag": f"page/{key}/childFrames", "detail": child_bad[:4]})
                    rich[key] = {"darkTotal": info.get("darkTotal"), "contrastTotal": info.get("contrastTotal"), "pageBgLum": info.get("pageBgLum"), "childrenChecked": max(0, len(page.frames) - 1)}
                    # 顶部导航胶囊 active 态文字对比度在 light 下可辨（通过全页 contrastTotal==0 已含，这里补显式 active 元素计数）
                    if key == "index":
                        nav_act = await page.evaluate("""() => {
                          const el = document.querySelector('.topbar-master-deck [aria-current="page"], .topbar-master-deck .active, nav a.active');
                          if (!el) return null;
                          return {color: getComputedStyle(el).color, bg: getComputedStyle(el).backgroundColor, text: (el.textContent||'').trim().slice(0,20)};
                        }""")
                        rich["index"]["navActiveSample"] = nav_act
                    if key == "collab":
                        # TestClient 下 collab 基线自带 Maximum call stack size exceeded，其余为新增异常
                        non_baseline = [e for e in errs if "Maximum call stack size exceeded" not in e]
                        if non_baseline:
                            failures.append({"tag": f"page/{key}/newPageErrors", "detail": non_baseline[:3]})
                    elif errs:
                        failures.append({"tag": f"page/{key}/pageErrors", "detail": errs[:3]})
                except Exception as exc:
                    failures.append({"tag": f"page/{key}/exception", "detail": str(exc)[:250]})
                await ctx.close()
            summary["richPages"] = rich
            summary["rawClassComputedAudit"] = raw_class_contrast_summary

            # 资产库嵌入首屏骨架屏亮色验证（asset-manager.html 内联 #0a0b10 骨架在加载完成前是满屏暗块；强制显示做精确计算色与对比断言）
            sk_ctx = await browser.new_context(viewport={"width": 1440, "height": 960}, service_workers="block", locale="zh-CN")
            await sk_ctx.route("**/*", proxy)
            # 冻结首屏骨架不被主模块 innerHTML 替换（仍真实加载 asset-manager.html 与其全部 CSS）
            async def _empty_boot_module(route):
                await route.fulfill(status=200, content_type="application/javascript", body="export {};")
            await sk_ctx.route("**/js/modules/asset-manager.js**", _empty_boot_module)
            await sk_ctx.add_init_script(THEME_INIT + '("light");')
            sk_page = await sk_ctx.new_page()
            await sk_page.goto(f"{ORIGIN}/static/asset-manager.html?embedded=1&vault=1", wait_until="domcontentloaded", timeout=30000)
            await sk_page.wait_for_selector("#assetManagerBootSkeleton", state="attached", timeout=10000)
            sk_info = await sk_page.evaluate("""() => {
              const sk = document.getElementById('assetManagerBootSkeleton');
              sk.hidden = false; sk.removeAttribute('hidden');
              const parse = (s) => { const m = String(s||'').match(/rgba?\(([^)]+)\)/); return m ? m[1].split(/[,\s\/]+/).filter(Boolean).slice(0,3).map(Number) : [0,0,0]; };
              const lin = (v) => { const x = Math.max(0, Math.min(255, v)) / 255; return x <= 0.03928 ? x / 12.92 : Math.pow((x + 0.055) / 1.055, 2.4); };
              const lum = (c) => 0.2126*lin(c[0]) + 0.7152*lin(c[1]) + 0.0722*lin(c[2]);
              const ratio = (a, b) => { const l1 = lum(a), l2 = lum(b); return (Math.max(l1,l2)+0.05)/(Math.min(l1,l2)+0.05); };
              const strongEl = sk.querySelector('strong'); const spanEl = sk.querySelector('span');
              const bg = getComputedStyle(sk).backgroundColor;
              const bgC = parse(bg);
              const strongC = parse(getComputedStyle(strongEl).color);
              const spanC = parse(getComputedStyle(spanEl).color);
              return {theme: document.documentElement.getAttribute('data-theme'), bg, bgLum: lum(bgC), strongRatio: ratio(strongC, bgC), spanRatio: ratio(spanC, bgC), visible: sk.getBoundingClientRect().width > 200 && getComputedStyle(sk).display !== 'none'};
            }""")
            sk_audit = await eval_safe(sk_page, {"rootSelector": "#assetManagerBootSkeleton"}, AUDIT_JS)
            sk_info["darkTotal"] = sk_audit.get("darkTotal")
            sk_info["contrastTotal"] = sk_audit.get("contrastTotal")
            summary["assetBootSkeleton"] = sk_info
            if not (sk_info["theme"] == "light" and sk_info["visible"] and sk_info["bgLum"] >= 0.5 and sk_info["strongRatio"] >= 4.5 and sk_info["spanRatio"] >= 4.5 and sk_info["darkTotal"] == 0 and sk_info["contrastTotal"] == 0):
                failures.append({"tag": "asset_boot_skeleton_light", "detail": sk_info})
            await sk_ctx.close()

            print("QIN772-MAIN [3/6] rich 10 pages + child frames + raw classes done, failures=" + str(len(failures)), flush=True)

            # ===== C3/C4. Omnibar / 新建项目 / 团队弹窗 / 选中卡 / 日历 / 503 与 Toast / workflow 提示 / 选中与禁用态 =====
            inter = {}
            ctx, page, errs = await new_page("light")
            await page.goto(f"{ORIGIN}/static/pages/index.html", wait_until="domcontentloaded", timeout=30000)
            await page.wait_for_timeout(1800)
            # 顶栏禁用按钮精确 Token 与对比度（rgb(222,221,216)+rgb(82,87,95) 或浅金禁用 Token）
            inter["disabledButtons"] = await page.evaluate("""() => {
              const out = [];
              const cands = [...document.querySelectorAll('.topbar-master-deck .hw-btn')].slice(0, 3);
              for (const el of cands) {
                const was = el.disabled; el.disabled = true;
                const cs = getComputedStyle(el);
                out.push({nowDisabled: el.disabled, bg: cs.backgroundColor, color: cs.color, cursor: cs.cursor});
                el.disabled = was;
              }
              return out;
            }""")
            for db in inter["disabledButtons"]:
                if db.get("nowDisabled"):
                    if db.get("bg") not in ("rgb(222, 221, 216)", "rgb(232, 224, 204)") or db.get("color") not in ("rgb(82, 87, 95)", "rgb(96, 74, 38)"):
                        failures.append({"tag": "inter/disabled_button_token", "detail": db})

            await page.keyboard.press("Control+Space")
            await page.wait_for_selector("#gwOmnibar", state="visible", timeout=5000)
            await page.wait_for_timeout(250)
            a_om = await eval_safe(page, None, AUDIT_JS)
            check_light_audit(a_om, "inter/omnibar_open", failures, body_allowed_null=True)
            # Omnibar 背景遮罩必须为半透明深色（不能是盖白全屏底）：合成到白底上的亮度应低于 0.78
            om_scrim = await page.evaluate("""() => {
              const om = document.getElementById('gwOmnibar');
              const cs = getComputedStyle(om);
              const m = String(cs.backgroundColor || '').match(/rgba?\(([^)]+)\)/);
              if (!m) return {bg: cs.backgroundColor, lum: 1};
              const ps = m[1].replace(/\//g, ' ').replace(/,/g, ' ').trim().split(/\s+/).map(Number);
              const a = ps.length >= 4 && !Number.isNaN(ps[3]) ? Math.max(0, Math.min(1, ps[3])) : 1;
              const rgb = [0,1,2].map(i => 255 * (1 - a) + ps[i] * a);
              const lin = (v) => { const x = Math.max(0, Math.min(255, v)) / 255; return x <= 0.03928 ? x / 12.92 : Math.pow((x + 0.055) / 1.055, 2.4); };
              const lum = 0.2126*lin(rgb[0]) + 0.7152*lin(rgb[1]) + 0.0722*lin(rgb[2]);
              const p = om.querySelector('.gw-omnibar-panel');
              return {bg: cs.backgroundColor, lum, panelBg: p ? getComputedStyle(p).backgroundColor : null};
            }""")
            inter["omnibarScrim"] = om_scrim
            if om_scrim.get("lum", 1) >= 0.78:
                failures.append({"tag": "inter/omnibar_scrim_not_darkened", "detail": om_scrim})
            for mi in range(min(await page.locator(".gw-omnibar-mode").count(), 3)):
                await page.locator(".gw-omnibar-mode").nth(mi).click(timeout=3000)
                await page.wait_for_timeout(180)
                ma = await eval_safe(page, {"rootSelector": "#gwOmnibarPanel"}, AUDIT_JS)
                if ma.get("darkTotal") != 0 or ma.get("contrastTotal") != 0:
                    failures.append({"tag": f"inter/omnibar_mode_{mi}", "detail": ma})
            await page.fill("#gwOmnibarInput", "项目")
            await page.wait_for_timeout(600)
            aot = await eval_safe(page, {"rootSelector": "#gwOmnibarPanel"}, AUDIT_JS)
            if aot.get("darkTotal") != 0 or aot.get("contrastTotal") != 0:
                failures.append({"tag": "inter/omnibar_typed", "detail": aot})
            await page.keyboard.press("Escape")
            await page.wait_for_timeout(250)
            om_esc = await page.evaluate("() => document.getElementById('gwOmnibar')?.hidden === true")
            if not om_esc:
                failures.append({"tag": "inter/omnibar_escape_close", "detail": om_esc})

            for mid, use_hw in (("newProjectModal", True), ("teamModal", False)):
                if use_hw:
                    await page.evaluate("() => window.HardwareDeck && HardwareDeck.openModal('newProjectModal')")
                else:
                    await page.evaluate("() => window.HardwareDeck && HardwareDeck.openModal('teamModal')")
                await page.wait_for_selector(f"#{mid}", state="visible", timeout=10000)
                await page.wait_for_timeout(300)
                am = await eval_safe(page, None, AUDIT_JS)
                check_light_audit(am, f"inter/{mid}", failures, body_allowed_null=True)
                await page.keyboard.press("Escape")
                await page.wait_for_timeout(300)
                closed_esc = await page.evaluate("(id) => { const m = document.getElementById(id); return !m || (!m.classList.contains('open') && getComputedStyle(m).visibility === 'hidden'); }", mid)
                if not closed_esc:
                    failures.append({"tag": f"inter/{mid}_escape_close", "detail": closed_esc})
                if use_hw:
                    await page.evaluate("(id) => window.HardwareDeck.openModal(id)", mid)
                    await page.wait_for_timeout(250)
                    cbtn = page.locator(f"#{mid} button:visible").filter(has_text="取消").first
                    if await cbtn.count():
                        await cbtn.click()
                    else:
                        await page.evaluate("(id) => window.HardwareDeck.closeModal(id)", mid)
                    await page.wait_for_timeout(250)
                    closed_btn = await page.evaluate("(id) => { const m = document.getElementById(id); return !m || (!m.classList.contains('open') && getComputedStyle(m).visibility === 'hidden'); }", mid)
                    if not closed_btn:
                        failures.append({"tag": f"inter/{mid}_btn_close", "detail": closed_btn})
            await ctx.close()

            # projects 选中卡 / 日历 / 立项失败 Toast
            ctx, page, errs = await new_page("light")
            await page.goto(f"{ORIGIN}/static/pages/projects.html", wait_until="domcontentloaded", timeout=30000)
            await page.wait_for_timeout(1800)
            cards = page.locator(".project-card-item, .proj-card-hardware")
            for ci in range(min(await cards.count(), 2)):
                try:
                    await cards.nth(ci).click(timeout=2000)
                    await page.wait_for_timeout(200)
                except Exception:
                    pass
            ca = await eval_safe(page, None, AUDIT_JS)
            if ca.get("darkTotal") != 0 or ca.get("contrastTotal") != 0:
                failures.append({"tag": "projects/cards_active", "detail": ca})
            await page.click("#masterDeckDate", timeout=5000)
            await page.wait_for_selector("#gwProjectCalendarDialog[open]", timeout=5000)
            await page.wait_for_timeout(900)
            pcal = await eval_safe(page, None, AUDIT_JS)
            check_light_audit(pcal, "projects/calendar", failures, body_allowed_null=True)
            await page.keyboard.press("Escape")
            await page.wait_for_timeout(300)
            if not await page.evaluate("() => !document.getElementById('gwProjectCalendarDialog')?.open"):
                failures.append({"tag": "projects/calendar_escape_close", "detail": True})
            btns = page.locator("button[onclick*=\"newProjectModal\"], button:has-text('新建项目'), button:has-text('新建')")
            for i in range(min(await btns.count(), 15)):
                b = btns.nth(i)
                if await b.is_visible() and "新建" in (await b.inner_text()):
                    await b.click()
                    break
            await page.wait_for_selector("#newProjectModal", state="visible", timeout=5000)
            await page.locator("#newProjectModal input[type='text'], #newProjectModal input:not([type])").first.fill("QIN-772 失败提示验证项目")
            ctl["fail_proj_create"] = True
            submit = page.locator("#newProjectModal button[type='submit'], #newProjectModal button:has-text('创建')")
            await submit.last.click(timeout=5000)
            await page.wait_for_function(
                "() => (document.querySelector('[data-gw-topbar-status]')?.innerText || '').trim().length > 0 && document.querySelector('[data-gw-topbar-status]')?.dataset?.gwTopbarTone === 'danger'",
                timeout=8000,
            )
            await page.wait_for_timeout(350)
            pta = await eval_safe(page, {"rootSelector": ".gw-topbar-msg-bar"}, AUDIT_JS)
            ctl["fail_proj_create"] = False
            if pta.get("darkTotal") != 0 or pta.get("contrastTotal") != 0:
                failures.append({"tag": "projects/create_fail_toast", "detail": pta})
            await ctx.close()

            # workflow 顶栏状态两态 + zoomPercentText 暗色不漂移
            ctx, page, errs = await new_page("light")
            await page.goto(f"{ORIGIN}/static/pages/workflow.html", wait_until="domcontentloaded", timeout=30000)
            await page.wait_for_timeout(1500)
            for tone in ("info", "danger"):
                await page.evaluate("""(tone) => {
                  window.GWTopbarStatus?.announce(
                    tone === 'danger' ? '工作流执行失败：节点连接超时' : '工作流已保存并同步',
                    { phase: 'done', tone, durationMs: 8000 }
                  );
                }""", tone)
                ta = await eval_safe(page, {"rootSelector": ".gw-topbar-msg-bar"}, AUDIT_JS)
                if ta.get("darkTotal") != 0 or ta.get("contrastTotal") != 0:
                    failures.append({"tag": "workflow/toast_banner", "detail": {"tone": tone, "con": ta.get("contrastIssues", [])[:3]}})
            await ctx.close()
            ctx, page, errs = await new_page("dark")
            await page.goto(f"{ORIGIN}/static/pages/workflow.html", wait_until="domcontentloaded", timeout=30000)
            await page.wait_for_timeout(1500)
            zc = await page.evaluate("() => { const b = document.getElementById('zoomPercentText'); return b ? getComputedStyle(b).color : null; }")
            if zc != "rgb(255, 255, 255)":
                failures.append({"tag": "dark/workflow_inline_white_drift", "detail": zc})
            await ctx.close()

            # task-center 503 报错态 + canvas-list 直开 + legacy-signal 全量
            ctx, page, errs = await new_page("light")
            ctl["fail_obs"] = True
            await page.goto(f"{ORIGIN}/static/embeds/task-center.html?embedded=1&view=tasks", wait_until="domcontentloaded", timeout=30000)
            await page.wait_for_timeout(1800)
            ctl["fail_obs"] = False
            tc_a = await eval_safe(page, None, AUDIT_JS)
            tc_vis = await page.evaluate(ELEMENT_INFO_JS, "#observabilityNotice")
            if tc_a.get("darkTotal") != 0 or tc_a.get("contrastTotal") != 0 or not (tc_vis or {}).get("visible"):
                failures.append({"tag": "embeds/task_center_503", "detail": {"notice": tc_vis, "darkTotal": tc_a.get("darkTotal"), "contrastTotal": tc_a.get("contrastTotal")}})
            await page.goto(f"{ORIGIN}/static/canvas-list.html?embedded=1&layout=overview&filter=all", wait_until="domcontentloaded", timeout=30000)
            await page.wait_for_timeout(1300)
            cl_a = await eval_safe(page, None, AUDIT_JS)
            if cl_a.get("darkTotal") != 0 or cl_a.get("contrastTotal") != 0:
                failures.append({"tag": "embeds/canvas_list", "detail": cl_a})
            await ctx.close()
            summary["interactionsOk"] = len(failures) == 0
            print("QIN772-MAIN [4/6] modals/calendar/toast/503/disabled done, failures=" + str(len(failures)), flush=True)

            # ===== E. 右键菜单与对话框专项（9 项真实 DOM 菜单/对话框/Toast 断言） =====
            menu_results = {}
            mc = [0]
            ctx = await browser.new_context(viewport={"width": 1440, "height": 960}, service_workers="block")
            await ctx.route("**/*", proxy)
            await ctx.add_init_script(THEME_INIT + '("light");')
            mp = await ctx.new_page()
            await mp.goto(f"{ORIGIN}/static/pages/assets.html", wait_until="domcontentloaded")
            root_entry_sel = '#assetCategories [data-asset-tree-entry^="mine:root:"]'
            got_root = False
            for _ in range(24):
                n = await mp.locator(root_entry_sel).count()
                if n == 0:
                    n = await mp.evaluate("() => Array.from(document.querySelectorAll('#assetCategories button')).filter(b => (b.dataset.assetTreeEntry || '').startsWith('mine:root:')).length")
                if n > 0:
                    got_root = True
                    break
                await mp.wait_for_timeout(400)
            if not got_root:
                failures.append({"tag": "menu/mounted_root_sidebar_entry_missing", "detail": True})
            else:
                target = mp.locator(root_entry_sel).first
                await target.scroll_into_view_if_needed(timeout=3000)
                await target.click(button="right", timeout=4000)
                await mp.wait_for_timeout(350)
                m = await audit_sel(mp, "#assetOrganizeMenu", AUDIT_JS, mc)
                btn_en = mp.locator("#assetOrganizeMenu button:not(:disabled)").first
                hm = m
                if await btn_en.count() and await btn_en.is_visible():
                    await btn_en.hover()
                    await mp.wait_for_timeout(150)
                    hm = await audit_sel(mp, "#assetOrganizeMenu", AUDIT_JS, mc)
                menu_results["sidebar_organize_menu"] = menu_ok(m) and menu_ok(hm)
                if not menu_results["sidebar_organize_menu"]:
                    failures.append({"tag": "menu/sidebar_organize_menu", "detail": {"m": m, "hm": hm}})

                new_btn = mp.locator("#assetOrganizeMenu [data-asset-organize-new]:not(:disabled)").first
                if await new_btn.count():
                    await new_btn.click()
                    await mp.wait_for_timeout(450)
                    dlg_sel = ".asset-organize-dialog" if await mp.locator(".asset-organize-dialog").count() else "[role='dialog']"
                    d = await audit_sel(mp, dlg_sel, AUDIT_JS, mc)
                    menu_results["organize_dialog"] = menu_ok(d)
                    if not menu_results["organize_dialog"]:
                        failures.append({"tag": "menu/organize_dialog", "detail": d})
                    inp = mp.locator(f"{dlg_sel} input[type='text'], {dlg_sel} input:not([type])").first
                    if await inp.count():
                        await inp.fill("亮色新建子目录")
                    for cs in (f"{dlg_sel} [data-asset-organize-confirm]", f"{dlg_sel} button.hw-btn-gold", f"{dlg_sel} button[type='submit']"):
                        cb = mp.locator(cs).last
                        if await cb.count() and await cb.is_visible() and not await cb.is_disabled():
                            await cb.click()
                            break
                    t_seen = False
                    for _ in range(20):
                        if await mp.locator(".gw-topbar-msg-bar .gw-topbar-action-btn").count() and await mp.locator(".gw-topbar-msg-bar .gw-topbar-action-btn").first.is_visible():
                            t_seen = True
                            break
                        await mp.wait_for_timeout(250)
                    if t_seen:
                        t = await audit_sel(mp, ".gw-topbar-msg-bar", AUDIT_JS, mc)
                        tbtn = mp.locator(".gw-topbar-msg-bar .gw-topbar-action-btn:not(:disabled)").first
                        th = t
                        if await tbtn.count() and await tbtn.is_visible():
                            await tbtn.hover()
                            await mp.wait_for_timeout(150)
                            th = await audit_sel(mp, ".gw-topbar-msg-bar", AUDIT_JS, mc)
                        menu_results["organize_toast_with_undo_hover"] = menu_ok(t) and menu_ok(th)
                        if not menu_results["organize_toast_with_undo_hover"]:
                            failures.append({"tag": "menu/organize_toast", "detail": {"t": t, "th": th}})
                    else:
                        menu_results["organize_toast_with_undo_hover"] = False
                        failures.append({"tag": "menu/organize_toast_missing", "detail": True})
                else:
                    menu_results["organize_dialog"] = False
                    failures.append({"tag": "menu/organize_new_btn_missing", "detail": True})

            # registry 多选合并菜单与重开
            try:
                await mp.click("#assetSidebarOverview", timeout=5000)
                await mp.wait_for_timeout(1800)
                frames = [f for f in mp.frames if "asset-manager" in f.url]
                fr = frames[0] if frames else mp
                cards = fr.locator("[data-registry-card]")
                nc = await cards.count()
                for i in range(min(nc, 4)):
                    try:
                        await cards.nth(i).click(modifiers=["Control"], timeout=2000)
                    except Exception:
                        pass
                    await mp.wait_for_timeout(100)
                rs_done = False
                for i in range(min(nc, 4)):
                    await cards.nth(i).click(button="right", timeout=3000)
                    await mp.wait_for_timeout(300)
                    m = await audit_sel(fr, "[data-registry-structure-menu]", AUDIT_JS, mc)
                    if m.get("exists") and m.get("visible"):
                        rs_done = True
                        btn = fr.locator("[data-registry-structure-menu] button:not(:disabled)").first
                        hm = m
                        if await btn.count():
                            await btn.hover()
                            await mp.wait_for_timeout(150)
                            hm = await audit_sel(fr, "[data-registry-structure-menu]", AUDIT_JS, mc)
                        menu_results["registry_structure_menu_hover"] = menu_ok(m) and menu_ok(hm)
                        if not menu_results["registry_structure_menu_hover"]:
                            failures.append({"tag": "menu/registry_structure", "detail": {"m": m, "hm": hm}})
                        await mp.keyboard.press("Escape")
                        break
                    await mp.keyboard.press("Escape")
                menu_results["registry_structure_menu_reopened"] = rs_done
                if not rs_done:
                    failures.append({"tag": "menu/registry_structure_not_found", "detail": {"cardCount": nc}})
            except Exception as exc:
                failures.append({"tag": "menu/registry_exc", "detail": str(exc)[:200]})

            # 独立非 vault-shell-embedded 资产树右键菜单（asset-manager.html?embedded=1）
            am_page = await ctx.new_page()
            await am_page.goto(f"{ORIGIN}/static/asset-manager.html?embedded=1", wait_until="domcontentloaded")
            await am_page.wait_for_timeout(1800)
            tab = am_page.locator('[data-asset-tree-tab="mine"]').first
            if await tab.count():
                try:
                    await tab.click(timeout=3000)
                    await am_page.wait_for_timeout(1200)
                except Exception:
                    pass
            nodes = am_page.locator("[data-asset-tree-node]")
            nn = await nodes.count()
            tree_ok = False
            for i in range(min(nn, 12)):
                nd = nodes.nth(i)
                if not await nd.is_visible():
                    continue
                await nd.click(button="right", timeout=3000)
                await am_page.wait_for_timeout(300)
                tsel = "#assetOrganizeMenu" if await am_page.locator("#assetOrganizeMenu").count() else ".asset-organize-menu"
                tm = await audit_sel(am_page, tsel, AUDIT_JS, mc)
                if tm.get("exists") and tm.get("visible"):
                    btn = am_page.locator(f"{tsel} button:not(:disabled)").first
                    tmh = tm
                    if await btn.count() and await btn.is_visible():
                        await btn.hover()
                        await am_page.wait_for_timeout(150)
                        tmh = await audit_sel(am_page, tsel, AUDIT_JS, mc)
                    tree_ok = menu_ok(tm) and menu_ok(tmh)
                    break
                await am_page.keyboard.press("Escape")
            menu_results["standalone_tree_organize_menu"] = tree_ok
            if not tree_ok:
                failures.append({"tag": "menu/standalone_tree_organize_menu", "detail": {"nodes": nn}})
            await am_page.close()
            await ctx.close()

            # 1920 FLUX 推子 + 整页亮色
            ctx2 = await browser.new_context(viewport={"width": 1920, "height": 1080}, service_workers="block")
            await ctx2.route("**/*", proxy)
            await ctx2.add_init_script(THEME_INIT + '("light");')
            ip = await ctx2.new_page()
            await ip.goto(f"{ORIGIN}/static/pages/index.html", wait_until="domcontentloaded")
            await ip.wait_for_timeout(1800)
            fa = await audit_sel(ip, ".gw-shell-fader", AUDIT_JS, mc)
            ia = await eval_safe(ip, None, AUDIT_JS)
            menu_results["topbar_flux_fader_1920"] = menu_ok(fa) and ia.get("darkTotal") == 0 and ia.get("contrastTotal") == 0
            if not menu_results["topbar_flux_fader_1920"]:
                failures.append({"tag": "menu/flux_fader_1920", "detail": {"fa": fa, "iaDark": ia.get("darkTotal"), "iaCon": ia.get("contrastIssues", [])[:3]}})
            await ctx2.close()

            # workflow 右键菜单首项与末项（危险项）hover
            ctx3 = await browser.new_context(viewport={"width": 1440, "height": 960}, service_workers="block")
            await ctx3.route("**/*", proxy)
            await ctx3.add_init_script(THEME_INIT + '("light");')
            wpage = await ctx3.new_page()
            await wpage.goto(f"{ORIGIN}/static/pages/workflow.html", wait_until="domcontentloaded")
            for _ in range(25):
                if await wpage.locator(".wf-tree-item[data-wf-id], .wf-capsule[data-wf-id]").count():
                    break
                await wpage.wait_for_timeout(400)
            wf_menu_ok_flag = False
            for sel in (".wf-tree-item[data-wf-id]", ".wf-capsule[data-wf-id]"):
                loc = wpage.locator(sel)
                for i in range(min(await loc.count(), 8)):
                    if await loc.nth(i).is_visible():
                        await loc.nth(i).click(button="right", timeout=3000)
                        await wpage.wait_for_timeout(250)
                        m = await audit_sel(wpage, "#wfContextMenu", AUDIT_JS, mc)
                        if m.get("exists") and m.get("visible"):
                            b1 = wpage.locator("#wfContextMenu button:not(:disabled)").first
                            b2 = wpage.locator("#wfContextMenu button:not(:disabled)").last
                            hm, dm = m, m
                            if await b1.count() and await b1.is_visible():
                                await b1.hover()
                                await wpage.wait_for_timeout(140)
                                hm = await audit_sel(wpage, "#wfContextMenu", AUDIT_JS, mc)
                            if await b2.count() and await b2.is_visible():
                                await b2.hover()
                                await wpage.wait_for_timeout(140)
                                dm = await audit_sel(wpage, "#wfContextMenu", AUDIT_JS, mc)
                            wf_menu_ok_flag = menu_ok(m) and menu_ok(hm) and menu_ok(dm)
                            if not wf_menu_ok_flag:
                                failures.append({"tag": "menu/workflow_context_menu", "detail": {"m": m, "hm": hm, "dm": dm}})
                            break
                if wf_menu_ok_flag:
                    break
            menu_results["workflow_context_menu_first_and_last_hover"] = wf_menu_ok_flag
            if not wf_menu_ok_flag:
                failures.append({"tag": "menu/workflow_context_menu_missing", "detail": True})
            await ctx3.close()
            summary["menuResults"] = menu_results
            print("QIN772-MAIN [5/6] context menus/toast/dialogs done, failures=" + str(len(failures)), flush=True)

            # ===== F. GWNativeSelect 6 宿主触发器 + aria-controls 弹层 + 选项/禁用/Escape =====
            select_results = []
            select_targets = [
                ("workflow", "/static/pages/workflow.html", ".selected-node-pane .gw-select-trigger", False),
                ("index_modal", "/static/pages/index.html", "#newProjectModal .gw-select-trigger", True),
                ("agents", "/static/pages/agents.html", ".gw-select-trigger", False),
                ("task_center", "/static/embeds/task-center.html?embedded=1&view=tasks", "#observationRange", False),
                ("canvas_list", "/static/canvas-list.html?embedded=1&layout=overview&filter=all", "#canvasOverviewSort", False),
                ("settings", "/static/pages/settings.html", ".gw-select-trigger", False),
            ]
            for sname, surl, ssel, is_modal in select_targets:
                ctx, page, errs = await new_page("light")
                await page.goto(ORIGIN + surl, wait_until="domcontentloaded")
                await page.wait_for_timeout(1700)
                if is_modal:
                    await page.evaluate("() => window.HardwareDeck && HardwareDeck.openModal('newProjectModal')")
                    await page.wait_for_timeout(350)
                sr = await probe_select_menu(page, ssel, AUDIT_JS, sname)
                select_results.append(sr)
                if not sr.get("pass"):
                    failures.append({"tag": f"select/{sname}", "detail": sr})
                await ctx.close()
            summary["selectResults"] = select_results
            print("QIN772-MAIN [6/6] GWNativeSelect 6 hosts done, total failures=" + str(len(failures)), flush=True)

            await run_coverflow_native_check(browser, proxy, failures, summary)

            await browser.close()

    print("QIN772_MAIN_RESULT=" + json.dumps({"failures": failures, "summary": summary}, ensure_ascii=False), flush=True)
    if failures:
        raise SystemExit(1)


asyncio.run(run_main())
`;
const PY_WIDTHS_SCRIPT = String.raw`
import asyncio
import json
import os
import sys
import tempfile
import time
from pathlib import Path
from urllib.parse import urlsplit

REPO = Path.cwd()
os.chdir(REPO)
sys.path.insert(0, str(REPO))

_TMP_CTX = tempfile.TemporaryDirectory(prefix="qin772-formal-", ignore_cleanup_errors=True)
TMP_ROOT = Path(_TMP_CTX.name)
for _k in ("HTTP_PROXY", "HTTPS_PROXY", "ALL_PROXY", "http_proxy", "https_proxy", "all_proxy"):
    os.environ.pop(_k, None)
os.environ.pop("GW_ALLOWED_ROOTS", None)
os.environ["PYTEST_XDIST_WORKER"] = "q772_" + str(os.getpid()) + "_" + os.environ.get("QIN772_SUBTAG", "m")
os.environ.update({
    "GW_RUNTIME_MODE": "test",
    "GW_AUTH_MODE": "local",
    "GW_DATA_DIR": str(TMP_ROOT / "data"),
    "GW_LOCAL_AUTH_DB": str(TMP_ROOT / "data" / "auth" / "auth.sqlite3"),
    "GW_VIDEO_DATA_DIR": str(TMP_ROOT / "video"),
    "GW_DISABLE_AGENT_INTEGRATION": "1",
    "GW_TEST_ALLOW_CSP_UNSAFE_EVAL": "1",
})

from fastapi.testclient import TestClient
from playwright.async_api import async_playwright
from gw.api.app import create_app

ORIGIN = "http://testserver"
AUTH = {"Authorization": "Bearer cleanroom-test", "X-User-Role": "admin", "X-User-Id": "qin772-audit"}
AUTH_EDITOR = {"Authorization": "Bearer cleanroom-test", "X-User-Role": "editor", "X-User-Id": "qin772-audit"}

THEME_INIT = """(theme => {
  try {
    localStorage.setItem('studio_theme', theme);
    localStorage.setItem('canvas_theme', theme);
    localStorage.setItem('theme', theme);
  } catch (e) {}
})"""

INSTRUMENT_INIT = r"""
(() => {
  window.__themeWrites = [];
  const record = (el, v) => {
    try { if (el === document.documentElement) window.__themeWrites.push(String(v)); } catch (e) {}
  };
  try {
    const mo = new MutationObserver((muts) => {
      for (const m of muts) { if (m.attributeName === 'data-theme') record(m.target, m.target.getAttribute('data-theme')); }
    });
    mo.observe(document, { attributes: true, attributeFilter: ['data-theme'], subtree: true });
    window.addEventListener('DOMContentLoaded', () => {
      if (document.documentElement.hasAttribute('data-theme')) record(document.documentElement, document.documentElement.getAttribute('data-theme'));
    });
  } catch (e) {}
})();
"""

ELEMENT_INFO_JS = r"""
(sel) => {
  const el = document.querySelector(sel);
  if (!el) return null;
  const cs = getComputedStyle(el);
  const r = el.getBoundingClientRect();
  return {
    sel, visible: !!(r.width && r.height && cs.display !== 'none' && cs.visibility !== 'hidden'),
    bg: cs.backgroundColor, bgImage: cs.backgroundImage.slice(0, 90), color: cs.color,
    border: cs.borderTopColor, outline: cs.outlineStyle + ' ' + cs.outlineWidth + ' ' + cs.outlineColor,
    cursor: cs.cursor, disabled: !!el.disabled,
    rect: {w: Math.round(r.width), h: Math.round(r.height), left: Math.round(r.left), right: Math.round(r.right), top: Math.round(r.top)},
  };
}
"""

ALLOWED_EXEMPT_DARK_REASONS = {"orb-core", "led-indicator", "modal-scrim-self", "media-preview", "coverflow-fullscreen-darkroom"}

PAGES = [
    ("index", "/static/pages/index.html"),
    ("projects", "/static/pages/projects.html"),
    ("production", "/static/pages/production.html"),
    ("agents", "/static/pages/agents.html"),
    ("storyboard", "/static/pages/storyboard.html"),
    ("canvas", "/static/pages/canvas.html"),
    ("assets", "/static/pages/assets.html"),
    ("collab", "/static/pages/collab.html"),
    ("workflow", "/static/pages/workflow.html"),
    ("settings", "/static/pages/settings.html"),
    ("share_password", None),
    ("share_error", "/share/definitely-invalid-qin772-token"),
]


def make_proxy(client, ctl):
    async def proxy(route):
        req = route.request
        parsed = urlsplit(req.url)
        if parsed.hostname != "testserver":
            await route.abort()
            return
        p = parsed.path
        if p == "/api/asset-auth/status":
            await route.fulfill(status=200, content_type="application/json", body=json.dumps({
                "auth_mode": "local", "oidc_ready": False, "authenticated": True,
                "principal": {"user_id": "qin772-audit", "username": "qin772-audit", "role": "admin"},
                "login_available": False, "logout_available": False, "release_authorized": False,
                "trusted_local": {"enabled": False, "established": False, "mode": "disabled"},
            }))
            return
        if ctl.get("delay_meta", 0) > 0 and p.startswith("/api/public/shares/") and p.count("/") == 4 and req.method == "GET":
            await asyncio.sleep(ctl["delay_meta"])
        if ctl.get("delay_access", 0) > 0 and p.endswith("/access") and req.method == "POST":
            await asyncio.sleep(ctl["delay_access"])
        if ctl.get("fail_obs") and p.startswith("/api/observability"):
            await route.fulfill(status=503, content_type="application/json", body=json.dumps({"detail": {"code": "SERVICE_UNAVAILABLE", "message": "观测服务暂不可用（验收模拟）"}}))
            return
        if ctl.get("fail_proj_create") and p == "/api/asset-registry/projects" and req.method == "POST":
            await route.fulfill(status=503, content_type="application/json", body=json.dumps({"detail": {"code": "SERVICE_UNAVAILABLE", "message": "立项服务暂不可用（验收模拟）"}}))
            return
        headers = {k: v for k, v in req.headers.items() if k.lower() in {"accept", "content-type", "if-none-match", "if-modified-since", "range", "x-share-ticket"}}
        if not p.startswith("/api/public/"):
            headers.update(AUTH)
        headers["Origin"] = ORIGIN
        try:
            resp = client.request(req.method, p + (("?" + parsed.query) if parsed.query else ""), headers=headers, content=req.post_data_buffer, follow_redirects=False)
            filtered = {k: v for k, v in resp.headers.items() if k.lower() not in {"content-length", "content-encoding", "transfer-encoding", "connection", "date", "server", "location"}}
            await route.fulfill(status=resp.status_code, headers=filtered, body=resp.content)
        except Exception as exc:
            await route.fulfill(status=502, content_type="text/plain", body=str(exc).encode())
    return proxy


def check_light_audit(a, tag, failures, body_allowed_null=False, exempt_caps=None):
    if a.get("auditError"):
        failures.append({"tag": tag + "/auditError", "detail": a["auditError"]})
        return
    ht = a.get("htmlTheme")
    bt = a.get("bodyTheme")
    body_ok = bt in ("light", None) if body_allowed_null else bt == "light"
    if ht != "light" or not body_ok:
        failures.append({"tag": tag + "/dataTheme", "detail": {"html": ht, "body": bt}})
    if a.get("darkTotal") != 0:
        failures.append({"tag": tag + "/darkSurfaces", "detail": a.get("darkSurfaces", [])[:6]})
    if a.get("contrastTotal") != 0:
        failures.append({"tag": tag + "/contrastIssues", "detail": a.get("contrastIssues", [])[:6]})
    bad_reasons = [x for x in a.get("exemptDark", []) if x.get("reason") not in ALLOWED_EXEMPT_DARK_REASONS]
    if bad_reasons:
        failures.append({"tag": tag + "/exemptDarkReason", "detail": bad_reasons[:4]})
    if exempt_caps:
        md, mt = exempt_caps
        if a.get("exemptDarkCount", 0) > md or a.get("exemptTextCount", 0) > mt:
            failures.append({"tag": tag + "/exemption_overuse", "detail": {"exD": a.get("exemptDark"), "exT": a.get("exemptText")}})


async def settle_before_audit(target):
    """审计采样前确定性稳定等待：运行中的 CSS 过渡全部结束，且控件 disabled/aria 状态连续 4 个 rAF 不变，再过多一个双 rAF。
    仅统计 CSSTransition（'transitionProperty' in a），不受页面常驻 CSSAnimation（如 loading 旋转）阻塞；
    超时也不跳过审计、不放宽 4.5 阈值，仍进入原审计判定。"""
    try:
        await target.wait_for_function("""() => {
          const anims = (typeof document.getAnimations === 'function') ? document.getAnimations() : [];
          const runningTransitions = anims.filter((a) => ('transitionProperty' in a) && a.playState === 'running');
          if (runningTransitions.length > 0) return false;
          const sig = Array.from(document.querySelectorAll('button, [role="button"], .hw-btn, input, select'))
            .map((el) => (el.disabled ? '1' : '0') + ':' + (el.getAttribute('aria-disabled') || '') + ':' + (el.getAttribute('aria-busy') || '')).join('|');
          if (window.__qin772PrevCtrlSig !== sig) {
            window.__qin772PrevCtrlSig = sig;
            window.__qin772StableRaf = 1;
            return false;
          }
          window.__qin772StableRaf = (window.__qin772StableRaf || 1) + 1;
          return window.__qin772StableRaf >= 4;
        }""", arg=None, timeout=12000)
    except Exception:
        pass
    try:
        await target.evaluate("() => new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(() => resolve(true))))")
    except Exception:
        pass


async def eval_safe(target, arg=None, audit_js=""):
    last = None
    for _ in range(3):
        try:
            await settle_before_audit(target)
            return await target.evaluate(audit_js, arg) if arg is not None else await target.evaluate(audit_js)
        except Exception as exc:
            last = str(exc)[:200]
            await asyncio.sleep(0.3)
    return {"auditError": last, "darkTotal": -1, "contrastTotal": -1}


async def launch_chrome(pw):
    try:
        return await pw.chromium.launch(channel="chrome", headless=True)
    except Exception:
        return await pw.chromium.launch(headless=True)


async def audit_sel(owner, selector, audit_js, counter):
    counter[0] += 1
    mark = f"m{counter[0]}"
    n = await owner.evaluate("""([sel, m]) => {
      const els = document.querySelectorAll(sel);
      let tagged = 0;
      for (const el of els) { el.setAttribute('data-qin772-audit', m); tagged++; }
      return tagged;
    }""", [selector, mark])
    if n == 0:
        return {"exists": False}
    info = await owner.evaluate(ELEMENT_INFO_JS, f'[data-qin772-audit="{mark}"]')
    bg = (info or {}).get("bg", "")
    bg_lum = await owner.evaluate("""(sel) => {
      const el = document.querySelector(sel);
      if (!el) return 1.0;
      const chain = [];
      let n = el;
      while (n && n.nodeType === 1) { chain.unshift(getComputedStyle(n).backgroundColor); n = n.parentElement; }
      let rgb = [255, 255, 255];
      for (const c of chain) {
        const m = String(c || '').match(/rgba?\\(([^)]+)\\)/);
        if (!m) continue;
        const ps = m[1].replace(/\\//g, ' ').replace(/,/g, ' ').trim().split(/\\s+/).map(Number);
        if (ps.length < 3 || ps.slice(0, 3).some(Number.isNaN)) continue;
        const a = ps.length >= 4 && !Number.isNaN(ps[3]) ? Math.max(0, Math.min(1, ps[3])) : 1;
        rgb = [rgb[0]*(1-a) + ps[0]*a, rgb[1]*(1-a) + ps[1]*a, rgb[2]*(1-a) + ps[2]*a];
      }
      const lin = (v) => { const x = Math.max(0, Math.min(255, v)) / 255; return x <= 0.03928 ? x / 12.92 : Math.pow((x + 0.055) / 1.055, 2.4); };
      return Math.round((0.2126*lin(rgb[0]) + 0.7152*lin(rgb[1]) + 0.0722*lin(rgb[2])) * 1000) / 1000;
    }""", f'[data-qin772-audit="{mark}"]')
    a = await owner.evaluate(audit_js, {"rootSelector": f'[data-qin772-audit="{mark}"]'})
    await owner.evaluate("""(m) => { document.querySelectorAll('[data-qin772-audit="' + m + '"]').forEach(el => el.removeAttribute('data-qin772-audit')); }""", mark)
    vis = (info or {}).get("visible", False)
    return {
        "exists": True, "visible": vis, "bg": bg, "bgLum": bg_lum, "color": (info or {}).get("color"),
        "darkTotal": a.get("darkTotal"), "contrastTotal": a.get("contrastTotal"),
        "dark": a.get("darkSurfaces", [])[:3], "con": a.get("contrastIssues", [])[:3],
    }


def menu_ok(r):
    return bool(r.get("exists") and r.get("visible") and r.get("bgLum", 0) >= 0.5 and r.get("darkTotal") == 0 and r.get("contrastTotal") == 0)

AUDIT_JS = '\n(opts) => {\n  const options = opts || {};\n  const rootEl = options.rootSelector ? document.querySelector(options.rootSelector) : document;\n  const scope = rootEl || document;\n  const SKIP_TAGS = new Set([\'SCRIPT\', \'STYLE\', \'LINK\', \'META\', \'HEAD\', \'TITLE\', \'NOSCRIPT\', \'TEMPLATE\', \'BR\', \'HR\']);\n  const DARK_ORB = \'.orb-core\';\n  const LED_SEL = \'[class~="led"], [class~="led-dot"], [class*="status-led"], [class*="knob-led"], .lamp-indicator\';\n  const SCRIM_SELF = \'.hw-modal-backdrop, #gwOmnibar, .gw-omnibar-backdrop\';\n  const MEDIA_SELF = \'video, .share-stage canvas, .detail-media video, .media-preview video\';\n  const TEXT_EXEMPT_SEL = \'.share-stage > .share-watermark\';\n\n  function parseColor(str) {\n    if (!str) return null;\n    const s = String(str).trim().toLowerCase();\n    if (s === \'transparent\') return [0, 0, 0, 0];\n    if (s[0] === \'#\') {\n      const h = s.slice(1);\n      if (h.length === 3) return [parseInt(h[0] + h[0], 16), parseInt(h[1] + h[1], 16), parseInt(h[2] + h[2], 16), 1];\n      if (h.length === 6 || h.length === 8) {\n        const a = h.length === 8 ? parseInt(h.slice(6, 8), 16) / 255 : 1;\n        return [parseInt(h.slice(0, 2), 16), parseInt(h.slice(2, 4), 16), parseInt(h.slice(4, 6), 16), a];\n      }\n      return null;\n    }\n    if (s.startsWith(\'rgb\')) {\n      const open = s.indexOf(\'(\');\n      const close = s.lastIndexOf(\')\');\n      if (open < 0 || close < 0) return null;\n      const inner = s.slice(open + 1, close).replace(/\\//g, \' \').replace(/,/g, \' \').trim();\n      const parts = inner.split(/\\s+/).filter(Boolean);\n      if (parts.length < 3) return null;\n      const val = (t) => t.endsWith(\'%\') ? parseFloat(t) * 2.55 : parseFloat(t);\n      const al = (t) => t === undefined ? 1 : (t.endsWith(\'%\') ? parseFloat(t) / 100 : parseFloat(t));\n      const r = val(parts[0]), g = val(parts[1]), b = val(parts[2]), a = al(parts[3]);\n      if ([r, g, b, a].some(v => Number.isNaN(v))) return null;\n      return [r, g, b, Math.max(0, Math.min(1, a))];\n    }\n    return null;\n  }\n\n  function mixOver(fg, bg) {\n    const a = fg[3];\n    return [fg[0] * a + bg[0] * (1 - a), fg[1] * a + bg[1] * (1 - a), fg[2] * a + bg[2] * (1 - a)];\n  }\n\n  function relLum(rgb) {\n    const f = (v) => {\n      const c = Math.max(0, Math.min(255, v)) / 255;\n      return c <= 0.03928 ? c / 12.92 : Math.pow((c + 0.055) / 1.055, 2.4);\n    };\n    return 0.2126 * f(rgb[0]) + 0.7152 * f(rgb[1]) + 0.0722 * f(rgb[2]);\n  }\n\n  function contrastRatio(c1, c2) {\n    const l1 = relLum(c1), l2 = relLum(c2);\n    return (Math.max(l1, l2) + 0.05) / (Math.min(l1, l2) + 0.05);\n  }\n\n  function gradStops(bgImage, baseRgb) {\n    if (!bgImage || bgImage === \'none\' || bgImage.indexOf(\'gradient(\') < 0) return null;\n    const out = [];\n    const re = /(rgba?\\([^)]+\\)|transparent|#[0-9a-fA-F]{3,8})/g;\n    let m;\n    while ((m = re.exec(bgImage)) !== null) {\n      const c = parseColor(m[1]);\n      if (!c) continue;\n      out.push(mixOver(c, baseRgb));\n    }\n    return out.length ? out : null;\n  }\n\n  function shortSel(el) {\n    let s = el.tagName.toLowerCase();\n    if (el.id) s += \'#\' + el.id;\n    const cls = [...(el.classList || [])].filter(c => c && !c.startsWith(\'gw-type-\')).slice(0, 3);\n    if (cls.length) s += \'.\' + cls.join(\'.\');\n    return s;\n  }\n\n  function pathOf(el) {\n    const parts = [];\n    let n = el;\n    while (n && n.nodeType === 1 && parts.length < 6) {\n      parts.unshift(shortSel(n));\n      n = n.parentElement;\n    }\n    return parts.join(\' > \');\n  }\n\n  const infoMap = new Map();\n  const BASE_BG = [255, 255, 255];\n  const darkMap = new Map();\n  const contrastMap = new Map();\n  const exemptDark = [];\n  const exemptText = [];\n  let checkedCount = 0;\n  let visibleCount = 0;\n\n  const allEls = Array.from(scope.querySelectorAll(\'*\'));\n  for (const el of allEls) {\n    if (SKIP_TAGS.has(el.tagName)) continue;\n    let cs, rect;\n    const win = (el.ownerDocument && el.ownerDocument.defaultView) || window;\n    try {\n      cs = win.getComputedStyle(el);\n      rect = el.getBoundingClientRect();\n    } catch (e) {\n      continue;\n    }\n    if (!cs) continue;\n    checkedCount += 1;\n    const pInfo = el.parentElement ? infoMap.get(el.parentElement) : null;\n    const pEff = pInfo ? pInfo.effBg : BASE_BG.slice();\n    const parentVisible = pInfo ? pInfo.visible : true;\n    const bc = parseColor(cs.backgroundColor) || [0, 0, 0, 0];\n    const opacity = parseFloat(cs.opacity || \'1\');\n    const ownVisible = cs.display !== \'none\' && cs.visibility !== \'hidden\' && cs.display !== \'contents\' && !(Number.isFinite(opacity) && opacity <= 0.05) && rect.width > 1 && rect.height > 1;\n    const visible = parentVisible && ownVisible;\n    const bgAfterColor = bc[3] > 0 ? mixOver(bc, pEff) : pEff.slice();\n    const stops = gradStops(cs.backgroundImage, bgAfterColor);\n    let effBg = bgAfterColor;\n    if (stops && stops.length) {\n      effBg = [0, 1, 2].map(i => stops.reduce((acc, st) => acc + st[i], 0) / stops.length);\n    }\n    infoMap.set(el, {cs, rect, visible, pEff, effBg});\n\n    if (!visible) continue;\n    visibleCount += 1;\n    const area = rect.width * rect.height;\n\n    // 1) 非豁免暗色块检查（合成 alpha 后的真实像素亮度，纹理细线 alpha 已正确计入）\n    if (area >= 300) {\n      const bgComp = bc[3] > 0 ? mixOver(bc, pEff) : null;\n      const ownBgDark = bgComp ? (bc[3] >= 0.5 && relLum(bgComp) < 0.09) : false;\n      const gradMinLum = stops ? Math.min(...stops.map(st => relLum(st))) : 99;\n      const ownGradDark = gradMinLum < 0.09;\n      if (ownBgDark || ownGradDark) {\n        let exemptReason = null;\n        if (el.matches(DARK_ORB)) exemptReason = \'orb-core\';\n        else if (area <= 400 && el.matches(LED_SEL)) exemptReason = \'led-indicator\';\n        else if (el.matches(SCRIM_SELF)) exemptReason = \'modal-scrim-self\';\n        else if (el.matches(MEDIA_SELF)) exemptReason = \'media-preview\';\n        else if (el.closest(\'.gw-coverflow--fullscreen\')) exemptReason = \'coverflow-fullscreen-darkroom\';\n        if (exemptReason) {\n          if (exemptDark.length < 30) exemptDark.push({sel: shortSel(el), reason: exemptReason, area: Math.round(area)});\n        } else {\n          const key = shortSel(el) + \'|\' + (cs.backgroundImage !== \'none\' ? \'grad\' : (cs.backgroundColor || \'\'));\n          const item = darkMap.get(key) || {\n            sel: shortSel(el), count: 0, maxArea: 0,\n            sampleBg: cs.backgroundColor,\n            sampleGrad: (cs.backgroundImage || \'\').slice(0, 120),\n            path: pathOf(el),\n          };\n          item.count += 1;\n          item.maxArea = Math.max(item.maxArea, Math.round(area));\n          darkMap.set(key, item);\n        }\n      }\n    }\n\n    // 2) 文字对比度检查（包含普通文本与占位符；禁用态文字 token 亦满足 >=4.5 一并受检）\n    let ownText = \'\';\n    for (const n of el.childNodes) {\n      if (n.nodeType === 3 && n.textContent && n.textContent.trim()) ownText += n.textContent.trim() + \' \';\n    }\n    ownText = ownText.trim();\n    if (ownText || el.children.length === 0) {\n      const txt = (ownText || el.textContent || \'\').trim();\n      if (txt) {\n        if (el.matches(TEXT_EXEMPT_SEL)) {\n          if (exemptText.length < 20) exemptText.push({sel: shortSel(el), text: txt.slice(0, 20)});\n        } else {\n          const fgRaw = parseColor(cs.color) || [30, 32, 36, 1];\n          const fgComp = fgRaw[3] < 1 ? mixOver(fgRaw, effBg) : fgRaw;\n          const ratio = contrastRatio(fgComp, effBg);\n          if (ratio < 4.5) {\n            const key = shortSel(el) + \'|\' + cs.color + \'|\' + Math.round(effBg[0]) + \',\' + Math.round(effBg[1]) + \',\' + Math.round(effBg[2]);\n            const item = contrastMap.get(key) || {\n              sel: shortSel(el), count: 0, minRatio: 99, fg: cs.color,\n              bgSample: \'rgb(\' + effBg.map(v => Math.round(v)).join(\',\') + \')\',\n              path: pathOf(el), text: txt.replace(/\\s+/g, \' \').slice(0, 45),\n            };\n            item.count += 1;\n            item.minRatio = Math.min(item.minRatio, Number(ratio.toFixed(2)));\n            contrastMap.set(key, item);\n          }\n        }\n      }\n    }\n  }\n\n  const docEl = document.documentElement;\n  const body = document.body;\n  const rootStyle = winGet(docEl);\n  const bodyStyle = body ? winGet(body) : rootStyle;\n  function winGet(el) {\n    const w = (el.ownerDocument && el.ownerDocument.defaultView) || window;\n    try { return w.getComputedStyle(el); } catch (e) { return null; }\n  }\n  const pick = (name) => {\n    const v1 = rootStyle ? rootStyle.getPropertyValue(name).trim() : \'\';\n    const v2 = bodyStyle ? bodyStyle.getPropertyValue(name).trim() : \'\';\n    return v1 || v2;\n  };\n  const probeSel = (sel) => {\n    const el = document.querySelector(sel);\n    if (!el) return null;\n    const cs = winGet(el);\n    if (!cs) return null;\n    return {bg: cs.backgroundColor, bgImage: cs.backgroundImage.slice(0, 80), color: cs.color, border: cs.borderTopColor};\n  };\n  const bodyCs = body ? winGet(body) : null;\n  const bodyBg = bodyCs ? bodyCs.backgroundColor : \'\';\n  const htmlBg = rootStyle ? rootStyle.backgroundColor : \'rgb(255, 255, 255)\';\n  const parsedHtmlBg = parseColor(htmlBg) || [255, 255, 255, 1];\n  const parsedBodyBg = parseColor(bodyBg) || parsedHtmlBg;\n  const pageBg = parsedBodyBg[3] > 0 ? mixOver(parsedBodyBg, parsedHtmlBg.slice(0, 3)) : parsedHtmlBg.slice(0, 3);\n\n  return {\n    title: document.title,\n    htmlTheme: docEl.getAttribute(\'data-theme\'),\n    bodyTheme: body ? body.getAttribute(\'data-theme\') : null,\n    bodyBg,\n    bodyBgImage: bodyCs ? bodyCs.backgroundImage.slice(0, 100) : \'\',\n    bodyColor: bodyCs ? bodyCs.color : \'\',\n    pageBg: \'rgb(\' + pageBg.map(v => Math.round(v)).join(\',\') + \')\',\n    pageBgLum: Number(relLum(pageBg).toFixed(4)),\n    tokens: {\n      chassis: pick(\'--chassis-bg\'),\n      panel: pick(\'--panel-dark\'),\n      card: pick(\'--card-start\'),\n      gwSurfaceBg: pick(\'--gw-surface-bg\'),\n      gwText: pick(\'--gw-text\'),\n      gold: pick(\'--gold-primary\'),\n      settingsCard: pick(\'--gw-settings-card-background\'),\n    },\n    probes: {\n      topbar: probeSel(\'header, .topbar-master-deck, .hw-topbar, .workbench-topbar\'),\n      sidebar: probeSel(\'.side-bus, .sidebar, [class*="side-bus"]\'),\n      card: probeSel(\'.bay-inset, .champagne-card, .project-card, .card, .gw-card\'),\n      input: probeSel(\'input:not([type="checkbox"]):not([type="radio"]), select\'),\n      button: probeSel(\'.hw-btn, button\'),\n    },\n    checkedCount,\n    visibleCount,\n    darkTotal: [...darkMap.values()].reduce((s, x) => s + x.count, 0),\n    contrastTotal: [...contrastMap.values()].reduce((s, x) => s + x.count, 0),\n    exemptDarkCount: exemptDark.length,\n    exemptTextCount: exemptText.length,\n    exemptDark,\n    exemptText,\n    darkSurfaces: [...darkMap.values()].sort((a, b) => b.maxArea - a.maxArea),\n    contrastIssues: [...contrastMap.values()].sort((a, b) => a.minRatio - b.minRatio),\n    scrollWidth: docEl.scrollWidth,\n    innerWidth: window.innerWidth,\n  };\n}\n'
DARK_BASE = '{"1440":{"agents":{"bodyBg":"rgb(9, 10, 13)","tokens":{"card":"#171920","chassis":"#090a0d","gold":"#dfc384","gwSurfaceBg":"#090a0d","gwText":"#e5e7eb","panel":"#101217","settingsCard":""},"probes":{"button":{"bg":"rgba(0, 0, 0, 0)","bgImage":"none","border":"rgb(226, 232, 240)","color":"rgb(226, 232, 240)"},"card":{"bg":"rgba(0, 0, 0, 0)","bgImage":"linear-gradient(165deg, rgb(23, 25, 32) 0%, rgb(15, 17, 21) 100%)","border":"rgba(223, 195, 132, 0.4)","color":"rgb(226, 232, 240)"},"input":{"bg":"rgb(15, 17, 21)","bgImage":"url(\\"data:image/svg+xml,%3csvg xmlns=\'http://www.w3.org/2000/svg\' fill=\'none\' vi","border":"rgb(229, 231, 235)","color":"rgb(229, 231, 235)"},"sidebar":{"bg":"rgb(8, 9, 13)","bgImage":"none","border":"rgb(25, 28, 36)","color":"rgb(229, 231, 235)"},"topbar":{"bg":"rgb(4, 5, 7)","bgImage":"none","border":"rgba(255, 255, 255, 0.1)","color":"rgb(226, 232, 240)"}},"pageErrors":[]},"assets":{"bodyBg":"rgb(9, 10, 13)","tokens":{"card":"#171920","chassis":"#090a0d","gold":"#dfc384","gwSurfaceBg":"#090a0d","gwText":"#e5e7eb","panel":"#101217","settingsCard":""},"probes":{"button":{"bg":"rgba(0, 0, 0, 0)","bgImage":"none","border":"rgb(226, 232, 240)","color":"rgb(226, 232, 240)"},"card":null,"input":{"bg":"rgba(0, 0, 0, 0)","bgImage":"none","border":"rgb(246, 236, 214)","color":"rgb(246, 236, 214)"},"sidebar":{"bg":"rgb(8, 9, 13)","bgImage":"none","border":"rgb(25, 28, 36)","color":"rgb(229, 231, 235)"},"topbar":{"bg":"rgb(4, 5, 7)","bgImage":"none","border":"rgba(255, 255, 255, 0.1)","color":"rgb(226, 232, 240)"}},"pageErrors":[]},"canvas":{"bodyBg":"rgb(9, 10, 13)","tokens":{"card":"#171920","chassis":"#090a0d","gold":"#dfc384","gwSurfaceBg":"#090a0d","gwText":"#e5e7eb","panel":"#101217","settingsCard":""},"probes":{"button":{"bg":"rgba(0, 0, 0, 0)","bgImage":"linear-gradient(rgb(30, 34, 45) 0%, rgb(17, 19, 26) 100%)","border":"rgba(255, 255, 255, 0.18)","color":"rgb(209, 213, 219)"},"card":null,"input":null,"sidebar":null,"topbar":{"bg":"rgb(11, 13, 19)","bgImage":"none","border":"rgb(226, 232, 240)","color":"rgb(226, 232, 240)"}},"pageErrors":[]},"collab":{"bodyBg":"rgb(9, 10, 13)","tokens":{"card":"#171920","chassis":"#090a0d","gold":"#dfc384","gwSurfaceBg":"#090a0d","gwText":"#e5e7eb","panel":"#101217","settingsCard":""},"probes":{"button":{"bg":"rgba(0, 0, 0, 0)","bgImage":"none","border":"rgb(226, 232, 240)","color":"rgb(226, 232, 240)"},"card":{"bg":"rgba(0, 0, 0, 0)","bgImage":"linear-gradient(165deg, rgb(23, 25, 32) 0%, rgb(15, 17, 21) 100%)","border":"rgba(223, 195, 132, 0.4)","color":"rgb(226, 232, 240)"},"input":{"bg":"rgb(17, 22, 32)","bgImage":"none","border":"rgba(223, 195, 132, 0.2)","color":"rgb(230, 234, 242)"},"sidebar":{"bg":"rgb(8, 9, 13)","bgImage":"none","border":"rgb(25, 28, 36)","color":"rgb(229, 231, 235)"},"topbar":{"bg":"rgb(4, 5, 7)","bgImage":"none","border":"rgba(255, 255, 255, 0.1)","color":"rgb(226, 232, 240)"}},"pageErrors":["Maximum call stack size exceeded."]},"index":{"bodyBg":"rgb(9, 10, 13)","tokens":{"card":"#171920","chassis":"#090a0d","gold":"#dfc384","gwSurfaceBg":"#090a0d","gwText":"#e5e7eb","panel":"#101217","settingsCard":"#080a0e"},"probes":{"button":{"bg":"rgba(0, 0, 0, 0)","bgImage":"none","border":"rgb(226, 232, 240)","color":"rgb(226, 232, 240)"},"card":{"bg":"rgba(0, 0, 0, 0)","bgImage":"linear-gradient(165deg, rgb(23, 25, 32) 0%, rgb(15, 17, 21) 100%)","border":"rgba(223, 195, 132, 0.4)","color":"rgb(226, 232, 240)"},"input":{"bg":"rgb(15, 17, 21)","bgImage":"none","border":"color(srgb 0.394314 0.423137 0.475882)","color":"rgb(229, 231, 235)"},"sidebar":{"bg":"rgb(8, 9, 13)","bgImage":"none","border":"rgb(25, 28, 36)","color":"rgb(229, 231, 235)"},"topbar":{"bg":"rgb(4, 5, 7)","bgImage":"none","border":"rgba(255, 255, 255, 0.1)","color":"rgb(226, 232, 240)"}},"pageErrors":[]},"production":{"bodyBg":"rgb(9, 10, 13)","tokens":{"card":"#171920","chassis":"#090a0d","gold":"#dfc384","gwSurfaceBg":"#090a0d","gwText":"#e5e7eb","panel":"#101217","settingsCard":""},"probes":{"button":{"bg":"rgba(0, 0, 0, 0)","bgImage":"none","border":"rgb(226, 232, 240)","color":"rgb(226, 232, 240)"},"card":{"bg":"rgb(8, 10, 14)","bgImage":"none","border":"rgba(223, 195, 132, 0.12)","color":"rgb(100, 116, 139)"},"input":{"bg":"rgb(10, 12, 16)","bgImage":"none","border":"rgba(255, 255, 255, 0.1)","color":"rgb(203, 213, 225)"},"sidebar":{"bg":"rgb(8, 9, 13)","bgImage":"none","border":"rgb(25, 28, 36)","color":"rgb(229, 231, 235)"},"topbar":{"bg":"rgb(4, 5, 7)","bgImage":"none","border":"rgba(255, 255, 255, 0.1)","color":"rgb(226, 232, 240)"}},"pageErrors":[]},"projects":{"bodyBg":"rgb(9, 10, 13)","tokens":{"card":"#171920","chassis":"#090a0d","gold":"#dfc384","gwSurfaceBg":"#090a0d","gwText":"#e5e7eb","panel":"#101217","settingsCard":""},"probes":{"button":{"bg":"rgba(0, 0, 0, 0)","bgImage":"none","border":"rgb(226, 232, 240)","color":"rgb(226, 232, 240)"},"card":{"bg":"rgba(0, 0, 0, 0)","bgImage":"linear-gradient(165deg, rgb(23, 25, 32) 0%, rgb(15, 17, 21) 100%)","border":"rgba(223, 195, 132, 0.4)","color":"rgb(226, 232, 240)"},"input":{"bg":"rgba(0, 0, 0, 0)","bgImage":"none","border":"rgb(107, 114, 128)","color":"rgb(241, 245, 249)"},"sidebar":null,"topbar":{"bg":"rgb(4, 5, 7)","bgImage":"none","border":"rgba(255, 255, 255, 0.1)","color":"rgb(226, 232, 240)"}},"pageErrors":[]},"settings":{"bodyBg":"rgb(9, 10, 13)","tokens":{"card":"#171920","chassis":"#090a0d","gold":"#dfc384","gwSurfaceBg":"#090a0d","gwText":"#e5e7eb","panel":"#101217","settingsCard":"#080a0e"},"probes":{"button":{"bg":"rgba(0, 0, 0, 0)","bgImage":"none","border":"rgb(226, 232, 240)","color":"rgb(226, 232, 240)"},"card":{"bg":"rgb(8, 9, 13)","bgImage":"none","border":"rgba(223, 195, 132, 0.4)","color":"rgb(229, 231, 235)"},"input":{"bg":"rgb(15, 17, 21)","bgImage":"url(\\"data:image/svg+xml,%3csvg xmlns=\'http://www.w3.org/2000/svg\' fill=\'none\' vi","border":"color(srgb 0.394314 0.423137 0.475882)","color":"rgb(229, 231, 235)"},"sidebar":{"bg":"rgb(8, 9, 13)","bgImage":"none","border":"rgba(223, 195, 132, 0.4)","color":"rgb(229, 231, 235)"},"topbar":{"bg":"rgb(4, 5, 7)","bgImage":"none","border":"rgba(255, 255, 255, 0.1)","color":"rgb(226, 232, 240)"}},"pageErrors":[]},"share_error":{"bodyBg":"rgb(9, 10, 13)","tokens":{"card":"#171920","chassis":"#090a0d","gold":"#dfc384","gwSurfaceBg":"#090a0d","gwText":"#e5e7eb","panel":"#101217","settingsCard":""},"probes":{"button":null,"card":null,"input":null,"sidebar":null,"topbar":null},"pageErrors":[]},"share_password":{"bodyBg":"rgb(9, 10, 13)","tokens":{"card":"#171920","chassis":"#090a0d","gold":"#dfc384","gwSurfaceBg":"#090a0d","gwText":"#e5e7eb","panel":"#101217","settingsCard":""},"probes":{"button":{"bg":"rgba(0, 0, 0, 0)","bgImage":"linear-gradient(rgb(223, 195, 132) 0%, rgb(184, 147, 84) 100%)","border":"rgb(250, 226, 200)","color":"rgb(23, 17, 7)"},"card":null,"input":{"bg":"rgb(9, 10, 13)","bgImage":"none","border":"rgb(52, 56, 65)","color":"rgb(229, 231, 235)"},"sidebar":null,"topbar":null},"pageErrors":[]},"storyboard":{"bodyBg":"rgb(9, 10, 13)","tokens":{"card":"#171920","chassis":"#090a0d","gold":"#dfc384","gwSurfaceBg":"#090a0d","gwText":"#e5e7eb","panel":"#101217","settingsCard":""},"probes":{"button":{"bg":"rgba(0, 0, 0, 0)","bgImage":"none","border":"rgb(226, 232, 240)","color":"rgb(226, 232, 240)"},"card":{"bg":"rgb(8, 10, 14)","bgImage":"none","border":"rgba(223, 195, 132, 0.12)","color":"rgb(100, 116, 139)"},"input":{"bg":"rgba(0, 0, 0, 0)","bgImage":"none","border":"rgb(246, 236, 214)","color":"rgb(246, 236, 214)"},"sidebar":{"bg":"rgb(8, 9, 13)","bgImage":"none","border":"rgb(229, 231, 235)","color":"rgb(229, 231, 235)"},"topbar":{"bg":"rgb(4, 5, 7)","bgImage":"none","border":"rgba(255, 255, 255, 0.1)","color":"rgb(226, 232, 240)"}},"pageErrors":[]},"workflow":{"bodyBg":"rgb(9, 10, 13)","tokens":{"card":"#171920","chassis":"#090a0d","gold":"#dfc384","gwSurfaceBg":"#090a0d","gwText":"#e5e7eb","panel":"#101217","settingsCard":""},"probes":{"button":{"bg":"rgba(0, 0, 0, 0)","bgImage":"none","border":"rgb(226, 232, 240)","color":"rgb(226, 232, 240)"},"card":{"bg":"rgba(0, 0, 0, 0)","bgImage":"linear-gradient(165deg, rgb(23, 25, 32) 0%, rgb(15, 17, 21) 100%)","border":"rgba(223, 195, 132, 0.4)","color":"rgb(226, 232, 240)"},"input":{"bg":"rgb(15, 17, 21)","bgImage":"none","border":"rgb(229, 231, 235)","color":"rgb(229, 231, 235)"},"sidebar":{"bg":"rgb(8, 9, 13)","bgImage":"none","border":"rgba(223, 195, 132, 0.4)","color":"rgb(229, 231, 235)"},"topbar":{"bg":"rgb(4, 5, 7)","bgImage":"none","border":"rgba(255, 255, 255, 0.1)","color":"rgb(226, 232, 240)"}},"pageErrors":[]}},"1920":{"agents":{"bodyBg":"rgb(9, 10, 13)","tokens":{"card":"#171920","chassis":"#090a0d","gold":"#dfc384","gwSurfaceBg":"#090a0d","gwText":"#e5e7eb","panel":"#101217","settingsCard":""},"probes":{"button":{"bg":"rgba(0, 0, 0, 0)","bgImage":"none","border":"rgb(226, 232, 240)","color":"rgb(226, 232, 240)"},"card":{"bg":"rgba(0, 0, 0, 0)","bgImage":"linear-gradient(165deg, rgb(23, 25, 32) 0%, rgb(15, 17, 21) 100%)","border":"rgba(223, 195, 132, 0.4)","color":"rgb(226, 232, 240)"},"input":{"bg":"rgb(15, 17, 21)","bgImage":"url(\\"data:image/svg+xml,%3csvg xmlns=\'http://www.w3.org/2000/svg\' fill=\'none\' vi","border":"rgb(229, 231, 235)","color":"rgb(229, 231, 235)"},"sidebar":{"bg":"rgb(8, 9, 13)","bgImage":"none","border":"rgb(25, 28, 36)","color":"rgb(229, 231, 235)"},"topbar":{"bg":"rgb(4, 5, 7)","bgImage":"none","border":"rgba(255, 255, 255, 0.1)","color":"rgb(226, 232, 240)"}},"pageErrors":[]},"assets":{"bodyBg":"rgb(9, 10, 13)","tokens":{"card":"#171920","chassis":"#090a0d","gold":"#dfc384","gwSurfaceBg":"#090a0d","gwText":"#e5e7eb","panel":"#101217","settingsCard":""},"probes":{"button":{"bg":"rgba(0, 0, 0, 0)","bgImage":"none","border":"rgb(226, 232, 240)","color":"rgb(226, 232, 240)"},"card":null,"input":{"bg":"rgba(0, 0, 0, 0)","bgImage":"none","border":"rgb(246, 236, 214)","color":"rgb(246, 236, 214)"},"sidebar":{"bg":"rgb(8, 9, 13)","bgImage":"none","border":"rgb(25, 28, 36)","color":"rgb(229, 231, 235)"},"topbar":{"bg":"rgb(4, 5, 7)","bgImage":"none","border":"rgba(255, 255, 255, 0.1)","color":"rgb(226, 232, 240)"}},"pageErrors":[]},"canvas":{"bodyBg":"rgb(9, 10, 13)","tokens":{"card":"#171920","chassis":"#090a0d","gold":"#dfc384","gwSurfaceBg":"#090a0d","gwText":"#e5e7eb","panel":"#101217","settingsCard":""},"probes":{"button":{"bg":"rgba(0, 0, 0, 0)","bgImage":"linear-gradient(rgb(30, 34, 45) 0%, rgb(17, 19, 26) 100%)","border":"rgba(255, 255, 255, 0.18)","color":"rgb(209, 213, 219)"},"card":null,"input":null,"sidebar":null,"topbar":{"bg":"rgb(11, 13, 19)","bgImage":"none","border":"rgb(226, 232, 240)","color":"rgb(226, 232, 240)"}},"pageErrors":[]},"collab":{"bodyBg":"rgb(9, 10, 13)","tokens":{"card":"#171920","chassis":"#090a0d","gold":"#dfc384","gwSurfaceBg":"#090a0d","gwText":"#e5e7eb","panel":"#101217","settingsCard":""},"probes":{"button":{"bg":"rgba(0, 0, 0, 0)","bgImage":"none","border":"rgb(226, 232, 240)","color":"rgb(226, 232, 240)"},"card":{"bg":"rgba(0, 0, 0, 0)","bgImage":"linear-gradient(165deg, rgb(23, 25, 32) 0%, rgb(15, 17, 21) 100%)","border":"rgba(223, 195, 132, 0.4)","color":"rgb(226, 232, 240)"},"input":{"bg":"rgb(17, 22, 32)","bgImage":"none","border":"rgba(223, 195, 132, 0.2)","color":"rgb(230, 234, 242)"},"sidebar":{"bg":"rgb(8, 9, 13)","bgImage":"none","border":"rgb(25, 28, 36)","color":"rgb(229, 231, 235)"},"topbar":{"bg":"rgb(4, 5, 7)","bgImage":"none","border":"rgba(255, 255, 255, 0.1)","color":"rgb(226, 232, 240)"}},"pageErrors":[]},"index":{"bodyBg":"rgb(9, 10, 13)","tokens":{"card":"#171920","chassis":"#090a0d","gold":"#dfc384","gwSurfaceBg":"#090a0d","gwText":"#e5e7eb","panel":"#101217","settingsCard":"#080a0e"},"probes":{"button":{"bg":"rgba(0, 0, 0, 0)","bgImage":"none","border":"rgb(226, 232, 240)","color":"rgb(226, 232, 240)"},"card":{"bg":"rgba(0, 0, 0, 0)","bgImage":"linear-gradient(165deg, rgb(23, 25, 32) 0%, rgb(15, 17, 21) 100%)","border":"rgba(223, 195, 132, 0.4)","color":"rgb(226, 232, 240)"},"input":{"bg":"rgb(15, 17, 21)","bgImage":"none","border":"color(srgb 0.394314 0.423137 0.475882)","color":"rgb(229, 231, 235)"},"sidebar":{"bg":"rgb(8, 9, 13)","bgImage":"none","border":"rgb(25, 28, 36)","color":"rgb(229, 231, 235)"},"topbar":{"bg":"rgb(4, 5, 7)","bgImage":"none","border":"rgba(255, 255, 255, 0.1)","color":"rgb(226, 232, 240)"}},"pageErrors":[]},"production":{"bodyBg":"rgb(9, 10, 13)","tokens":{"card":"#171920","chassis":"#090a0d","gold":"#dfc384","gwSurfaceBg":"#090a0d","gwText":"#e5e7eb","panel":"#101217","settingsCard":""},"probes":{"button":{"bg":"rgba(0, 0, 0, 0)","bgImage":"none","border":"rgb(226, 232, 240)","color":"rgb(226, 232, 240)"},"card":{"bg":"rgb(8, 10, 14)","bgImage":"none","border":"rgba(223, 195, 132, 0.12)","color":"rgb(100, 116, 139)"},"input":{"bg":"rgb(10, 12, 16)","bgImage":"none","border":"rgba(255, 255, 255, 0.1)","color":"rgb(203, 213, 225)"},"sidebar":{"bg":"rgb(8, 9, 13)","bgImage":"none","border":"rgb(25, 28, 36)","color":"rgb(229, 231, 235)"},"topbar":{"bg":"rgb(4, 5, 7)","bgImage":"none","border":"rgba(255, 255, 255, 0.1)","color":"rgb(226, 232, 240)"}},"pageErrors":[]},"projects":{"bodyBg":"rgb(9, 10, 13)","tokens":{"card":"#171920","chassis":"#090a0d","gold":"#dfc384","gwSurfaceBg":"#090a0d","gwText":"#e5e7eb","panel":"#101217","settingsCard":""},"probes":{"button":{"bg":"rgba(0, 0, 0, 0)","bgImage":"none","border":"rgb(226, 232, 240)","color":"rgb(226, 232, 240)"},"card":{"bg":"rgba(0, 0, 0, 0)","bgImage":"linear-gradient(165deg, rgb(23, 25, 32) 0%, rgb(15, 17, 21) 100%)","border":"rgba(223, 195, 132, 0.4)","color":"rgb(226, 232, 240)"},"input":{"bg":"rgba(0, 0, 0, 0)","bgImage":"none","border":"rgb(107, 114, 128)","color":"rgb(241, 245, 249)"},"sidebar":null,"topbar":{"bg":"rgb(4, 5, 7)","bgImage":"none","border":"rgba(255, 255, 255, 0.1)","color":"rgb(226, 232, 240)"}},"pageErrors":[]},"settings":{"bodyBg":"rgb(9, 10, 13)","tokens":{"card":"#171920","chassis":"#090a0d","gold":"#dfc384","gwSurfaceBg":"#090a0d","gwText":"#e5e7eb","panel":"#101217","settingsCard":"#080a0e"},"probes":{"button":{"bg":"rgba(0, 0, 0, 0)","bgImage":"none","border":"rgb(226, 232, 240)","color":"rgb(226, 232, 240)"},"card":{"bg":"rgb(8, 9, 13)","bgImage":"none","border":"rgba(223, 195, 132, 0.4)","color":"rgb(229, 231, 235)"},"input":{"bg":"rgb(15, 17, 21)","bgImage":"url(\\"data:image/svg+xml,%3csvg xmlns=\'http://www.w3.org/2000/svg\' fill=\'none\' vi","border":"color(srgb 0.394314 0.423137 0.475882)","color":"rgb(229, 231, 235)"},"sidebar":{"bg":"rgb(8, 9, 13)","bgImage":"none","border":"rgba(223, 195, 132, 0.4)","color":"rgb(229, 231, 235)"},"topbar":{"bg":"rgb(4, 5, 7)","bgImage":"none","border":"rgba(255, 255, 255, 0.1)","color":"rgb(226, 232, 240)"}},"pageErrors":[]},"share_error":{"bodyBg":"rgb(9, 10, 13)","tokens":{"card":"#171920","chassis":"#090a0d","gold":"#dfc384","gwSurfaceBg":"#090a0d","gwText":"#e5e7eb","panel":"#101217","settingsCard":""},"probes":{"button":null,"card":null,"input":null,"sidebar":null,"topbar":null},"pageErrors":[]},"share_password":{"bodyBg":"rgb(9, 10, 13)","tokens":{"card":"#171920","chassis":"#090a0d","gold":"#dfc384","gwSurfaceBg":"#090a0d","gwText":"#e5e7eb","panel":"#101217","settingsCard":""},"probes":{"button":{"bg":"rgba(0, 0, 0, 0)","bgImage":"linear-gradient(rgb(223, 195, 132) 0%, rgb(184, 147, 84) 100%)","border":"rgb(250, 226, 200)","color":"rgb(23, 17, 7)"},"card":null,"input":{"bg":"rgb(9, 10, 13)","bgImage":"none","border":"rgb(52, 56, 65)","color":"rgb(229, 231, 235)"},"sidebar":null,"topbar":null},"pageErrors":[]},"storyboard":{"bodyBg":"rgb(9, 10, 13)","tokens":{"card":"#171920","chassis":"#090a0d","gold":"#dfc384","gwSurfaceBg":"#090a0d","gwText":"#e5e7eb","panel":"#101217","settingsCard":""},"probes":{"button":{"bg":"rgba(0, 0, 0, 0)","bgImage":"none","border":"rgb(226, 232, 240)","color":"rgb(226, 232, 240)"},"card":{"bg":"rgb(8, 10, 14)","bgImage":"none","border":"rgba(223, 195, 132, 0.12)","color":"rgb(100, 116, 139)"},"input":{"bg":"rgba(0, 0, 0, 0)","bgImage":"none","border":"rgb(246, 236, 214)","color":"rgb(246, 236, 214)"},"sidebar":{"bg":"rgb(8, 9, 13)","bgImage":"none","border":"rgb(229, 231, 235)","color":"rgb(229, 231, 235)"},"topbar":{"bg":"rgb(4, 5, 7)","bgImage":"none","border":"rgba(255, 255, 255, 0.1)","color":"rgb(226, 232, 240)"}},"pageErrors":[]},"workflow":{"bodyBg":"rgb(9, 10, 13)","tokens":{"card":"#171920","chassis":"#090a0d","gold":"#dfc384","gwSurfaceBg":"#090a0d","gwText":"#e5e7eb","panel":"#101217","settingsCard":""},"probes":{"button":{"bg":"rgba(0, 0, 0, 0)","bgImage":"none","border":"rgb(226, 232, 240)","color":"rgb(226, 232, 240)"},"card":{"bg":"rgba(0, 0, 0, 0)","bgImage":"linear-gradient(165deg, rgb(23, 25, 32) 0%, rgb(15, 17, 21) 100%)","border":"rgba(223, 195, 132, 0.4)","color":"rgb(226, 232, 240)"},"input":{"bg":"rgb(15, 17, 21)","bgImage":"none","border":"rgb(229, 231, 235)","color":"rgb(229, 231, 235)"},"sidebar":{"bg":"rgb(8, 9, 13)","bgImage":"none","border":"rgba(223, 195, 132, 0.4)","color":"rgb(229, 231, 235)"},"topbar":{"bg":"rgb(4, 5, 7)","bgImage":"none","border":"rgba(255, 255, 255, 0.1)","color":"rgb(226, 232, 240)"}},"pageErrors":[]}},"724":{"agents":{"bodyBg":"rgb(9, 10, 13)","tokens":{"card":"#171920","chassis":"#090a0d","gold":"#dfc384","gwSurfaceBg":"#090a0d","gwText":"#e5e7eb","panel":"#101217","settingsCard":""},"probes":{"button":{"bg":"rgba(0, 0, 0, 0)","bgImage":"none","border":"rgb(226, 232, 240)","color":"rgb(226, 232, 240)"},"card":{"bg":"rgba(0, 0, 0, 0)","bgImage":"linear-gradient(165deg, rgb(23, 25, 32) 0%, rgb(15, 17, 21) 100%)","border":"rgba(223, 195, 132, 0.4)","color":"rgb(226, 232, 240)"},"input":{"bg":"rgb(15, 17, 21)","bgImage":"url(\\"data:image/svg+xml,%3csvg xmlns=\'http://www.w3.org/2000/svg\' fill=\'none\' vi","border":"rgb(229, 231, 235)","color":"rgb(229, 231, 235)"},"sidebar":{"bg":"rgb(8, 9, 13)","bgImage":"none","border":"rgb(25, 28, 36)","color":"rgb(229, 231, 235)"},"topbar":{"bg":"rgb(4, 5, 7)","bgImage":"none","border":"rgba(255, 255, 255, 0.1)","color":"rgb(226, 232, 240)"}},"pageErrors":[]},"assets":{"bodyBg":"rgb(9, 10, 13)","tokens":{"card":"#171920","chassis":"#090a0d","gold":"#dfc384","gwSurfaceBg":"#090a0d","gwText":"#e5e7eb","panel":"#101217","settingsCard":""},"probes":{"button":{"bg":"rgba(0, 0, 0, 0)","bgImage":"none","border":"rgb(226, 232, 240)","color":"rgb(226, 232, 240)"},"card":null,"input":{"bg":"rgba(0, 0, 0, 0)","bgImage":"none","border":"rgb(246, 236, 214)","color":"rgb(246, 236, 214)"},"sidebar":{"bg":"rgb(8, 9, 13)","bgImage":"none","border":"rgb(25, 28, 36)","color":"rgb(229, 231, 235)"},"topbar":{"bg":"rgb(4, 5, 7)","bgImage":"none","border":"rgba(255, 255, 255, 0.1)","color":"rgb(226, 232, 240)"}},"pageErrors":[]},"canvas":{"bodyBg":"rgb(9, 10, 13)","tokens":{"card":"#171920","chassis":"#090a0d","gold":"#dfc384","gwSurfaceBg":"#090a0d","gwText":"#e5e7eb","panel":"#101217","settingsCard":""},"probes":{"button":{"bg":"rgba(0, 0, 0, 0)","bgImage":"linear-gradient(rgb(30, 34, 45) 0%, rgb(17, 19, 26) 100%)","border":"rgba(255, 255, 255, 0.18)","color":"rgb(209, 213, 219)"},"card":null,"input":null,"sidebar":null,"topbar":{"bg":"rgb(11, 13, 19)","bgImage":"none","border":"rgb(226, 232, 240)","color":"rgb(226, 232, 240)"}},"pageErrors":[]},"collab":{"bodyBg":"rgb(9, 10, 13)","tokens":{"card":"#171920","chassis":"#090a0d","gold":"#dfc384","gwSurfaceBg":"#090a0d","gwText":"#e5e7eb","panel":"#101217","settingsCard":""},"probes":{"button":{"bg":"rgba(0, 0, 0, 0)","bgImage":"none","border":"rgb(226, 232, 240)","color":"rgb(226, 232, 240)"},"card":{"bg":"rgba(0, 0, 0, 0)","bgImage":"linear-gradient(165deg, rgb(23, 25, 32) 0%, rgb(15, 17, 21) 100%)","border":"rgba(223, 195, 132, 0.4)","color":"rgb(226, 232, 240)"},"input":{"bg":"rgb(17, 22, 32)","bgImage":"none","border":"rgba(223, 195, 132, 0.2)","color":"rgb(230, 234, 242)"},"sidebar":{"bg":"rgb(8, 9, 13)","bgImage":"none","border":"rgb(25, 28, 36)","color":"rgb(229, 231, 235)"},"topbar":{"bg":"rgb(4, 5, 7)","bgImage":"none","border":"rgba(255, 255, 255, 0.1)","color":"rgb(226, 232, 240)"}},"pageErrors":["Maximum call stack size exceeded."]},"index":{"bodyBg":"rgb(9, 10, 13)","tokens":{"card":"#171920","chassis":"#090a0d","gold":"#dfc384","gwSurfaceBg":"#090a0d","gwText":"#e5e7eb","panel":"#101217","settingsCard":"#080a0e"},"probes":{"button":{"bg":"rgba(0, 0, 0, 0)","bgImage":"none","border":"rgb(226, 232, 240)","color":"rgb(226, 232, 240)"},"card":{"bg":"rgba(0, 0, 0, 0)","bgImage":"linear-gradient(165deg, rgb(23, 25, 32) 0%, rgb(15, 17, 21) 100%)","border":"rgba(223, 195, 132, 0.4)","color":"rgb(226, 232, 240)"},"input":{"bg":"rgb(15, 17, 21)","bgImage":"none","border":"color(srgb 0.394314 0.423137 0.475882)","color":"rgb(229, 231, 235)"},"sidebar":{"bg":"rgb(8, 9, 13)","bgImage":"none","border":"rgb(25, 28, 36)","color":"rgb(229, 231, 235)"},"topbar":{"bg":"rgb(4, 5, 7)","bgImage":"none","border":"rgba(255, 255, 255, 0.1)","color":"rgb(226, 232, 240)"}},"pageErrors":[]},"production":{"bodyBg":"rgb(9, 10, 13)","tokens":{"card":"#171920","chassis":"#090a0d","gold":"#dfc384","gwSurfaceBg":"#090a0d","gwText":"#e5e7eb","panel":"#101217","settingsCard":""},"probes":{"button":{"bg":"rgba(0, 0, 0, 0)","bgImage":"none","border":"rgb(226, 232, 240)","color":"rgb(226, 232, 240)"},"card":{"bg":"rgb(8, 10, 14)","bgImage":"none","border":"rgba(223, 195, 132, 0.12)","color":"rgb(100, 116, 139)"},"input":{"bg":"rgb(10, 12, 16)","bgImage":"none","border":"rgba(255, 255, 255, 0.1)","color":"rgb(203, 213, 225)"},"sidebar":{"bg":"rgb(8, 9, 13)","bgImage":"none","border":"rgb(25, 28, 36)","color":"rgb(229, 231, 235)"},"topbar":{"bg":"rgb(4, 5, 7)","bgImage":"none","border":"rgba(255, 255, 255, 0.1)","color":"rgb(226, 232, 240)"}},"pageErrors":[]},"projects":{"bodyBg":"rgb(9, 10, 13)","tokens":{"card":"#171920","chassis":"#090a0d","gold":"#dfc384","gwSurfaceBg":"#090a0d","gwText":"#e5e7eb","panel":"#101217","settingsCard":""},"probes":{"button":{"bg":"rgba(0, 0, 0, 0)","bgImage":"none","border":"rgb(226, 232, 240)","color":"rgb(226, 232, 240)"},"card":{"bg":"rgba(0, 0, 0, 0)","bgImage":"linear-gradient(165deg, rgb(23, 25, 32) 0%, rgb(15, 17, 21) 100%)","border":"rgba(223, 195, 132, 0.4)","color":"rgb(226, 232, 240)"},"input":{"bg":"rgba(0, 0, 0, 0)","bgImage":"none","border":"rgb(107, 114, 128)","color":"rgb(241, 245, 249)"},"sidebar":null,"topbar":{"bg":"rgb(4, 5, 7)","bgImage":"none","border":"rgba(255, 255, 255, 0.1)","color":"rgb(226, 232, 240)"}},"pageErrors":[]},"settings":{"bodyBg":"rgb(9, 10, 13)","tokens":{"card":"#171920","chassis":"#090a0d","gold":"#dfc384","gwSurfaceBg":"#090a0d","gwText":"#e5e7eb","panel":"#101217","settingsCard":"#080a0e"},"probes":{"button":{"bg":"rgba(0, 0, 0, 0)","bgImage":"none","border":"rgb(226, 232, 240)","color":"rgb(226, 232, 240)"},"card":{"bg":"rgb(8, 9, 13)","bgImage":"none","border":"rgba(223, 195, 132, 0.4)","color":"rgb(229, 231, 235)"},"input":{"bg":"rgb(15, 17, 21)","bgImage":"url(\\"data:image/svg+xml,%3csvg xmlns=\'http://www.w3.org/2000/svg\' fill=\'none\' vi","border":"color(srgb 0.394314 0.423137 0.475882)","color":"rgb(229, 231, 235)"},"sidebar":{"bg":"rgb(8, 9, 13)","bgImage":"none","border":"rgba(223, 195, 132, 0.4)","color":"rgb(229, 231, 235)"},"topbar":{"bg":"rgb(4, 5, 7)","bgImage":"none","border":"rgba(255, 255, 255, 0.1)","color":"rgb(226, 232, 240)"}},"pageErrors":[]},"share_error":{"bodyBg":"rgb(9, 10, 13)","tokens":{"card":"#171920","chassis":"#090a0d","gold":"#dfc384","gwSurfaceBg":"#090a0d","gwText":"#e5e7eb","panel":"#101217","settingsCard":""},"probes":{"button":null,"card":null,"input":null,"sidebar":null,"topbar":null},"pageErrors":[]},"share_password":{"bodyBg":"rgb(9, 10, 13)","tokens":{"card":"#171920","chassis":"#090a0d","gold":"#dfc384","gwSurfaceBg":"#090a0d","gwText":"#e5e7eb","panel":"#101217","settingsCard":""},"probes":{"button":{"bg":"rgba(0, 0, 0, 0)","bgImage":"linear-gradient(rgb(223, 195, 132) 0%, rgb(184, 147, 84) 100%)","border":"rgb(250, 226, 200)","color":"rgb(23, 17, 7)"},"card":null,"input":{"bg":"rgb(9, 10, 13)","bgImage":"none","border":"rgb(52, 56, 65)","color":"rgb(229, 231, 235)"},"sidebar":null,"topbar":null},"pageErrors":[]},"storyboard":{"bodyBg":"rgb(9, 10, 13)","tokens":{"card":"#171920","chassis":"#090a0d","gold":"#dfc384","gwSurfaceBg":"#090a0d","gwText":"#e5e7eb","panel":"#101217","settingsCard":""},"probes":{"button":{"bg":"rgba(0, 0, 0, 0)","bgImage":"none","border":"rgb(226, 232, 240)","color":"rgb(226, 232, 240)"},"card":{"bg":"rgb(8, 10, 14)","bgImage":"none","border":"rgba(223, 195, 132, 0.12)","color":"rgb(100, 116, 139)"},"input":{"bg":"rgba(0, 0, 0, 0)","bgImage":"none","border":"rgb(246, 236, 214)","color":"rgb(246, 236, 214)"},"sidebar":{"bg":"rgb(8, 9, 13)","bgImage":"none","border":"rgb(229, 231, 235)","color":"rgb(229, 231, 235)"},"topbar":{"bg":"rgb(4, 5, 7)","bgImage":"none","border":"rgba(255, 255, 255, 0.1)","color":"rgb(226, 232, 240)"}},"pageErrors":[]},"workflow":{"bodyBg":"rgb(9, 10, 13)","tokens":{"card":"#171920","chassis":"#090a0d","gold":"#dfc384","gwSurfaceBg":"#090a0d","gwText":"#e5e7eb","panel":"#101217","settingsCard":""},"probes":{"button":{"bg":"rgba(0, 0, 0, 0)","bgImage":"none","border":"rgb(226, 232, 240)","color":"rgb(226, 232, 240)"},"card":{"bg":"rgba(0, 0, 0, 0)","bgImage":"linear-gradient(165deg, rgb(23, 25, 32) 0%, rgb(15, 17, 21) 100%)","border":"rgba(223, 195, 132, 0.4)","color":"rgb(226, 232, 240)"},"input":{"bg":"rgb(15, 17, 21)","bgImage":"none","border":"rgb(229, 231, 235)","color":"rgb(229, 231, 235)"},"sidebar":{"bg":"rgb(8, 9, 13)","bgImage":"none","border":"rgba(223, 195, 132, 0.4)","color":"rgb(229, 231, 235)"},"topbar":{"bg":"rgb(4, 5, 7)","bgImage":"none","border":"rgba(255, 255, 255, 0.1)","color":"rgb(226, 232, 240)"}},"pageErrors":[]}},"900":{"agents":{"bodyBg":"rgb(9, 10, 13)","tokens":{"card":"#171920","chassis":"#090a0d","gold":"#dfc384","gwSurfaceBg":"#090a0d","gwText":"#e5e7eb","panel":"#101217","settingsCard":""},"probes":{"button":{"bg":"rgba(0, 0, 0, 0)","bgImage":"none","border":"rgb(226, 232, 240)","color":"rgb(226, 232, 240)"},"card":{"bg":"rgba(0, 0, 0, 0)","bgImage":"linear-gradient(165deg, rgb(23, 25, 32) 0%, rgb(15, 17, 21) 100%)","border":"rgba(223, 195, 132, 0.4)","color":"rgb(226, 232, 240)"},"input":{"bg":"rgb(15, 17, 21)","bgImage":"url(\\"data:image/svg+xml,%3csvg xmlns=\'http://www.w3.org/2000/svg\' fill=\'none\' vi","border":"rgb(229, 231, 235)","color":"rgb(229, 231, 235)"},"sidebar":{"bg":"rgb(8, 9, 13)","bgImage":"none","border":"rgb(25, 28, 36)","color":"rgb(229, 231, 235)"},"topbar":{"bg":"rgb(4, 5, 7)","bgImage":"none","border":"rgba(255, 255, 255, 0.1)","color":"rgb(226, 232, 240)"}},"pageErrors":[]},"assets":{"bodyBg":"rgb(9, 10, 13)","tokens":{"card":"#171920","chassis":"#090a0d","gold":"#dfc384","gwSurfaceBg":"#090a0d","gwText":"#e5e7eb","panel":"#101217","settingsCard":""},"probes":{"button":{"bg":"rgba(0, 0, 0, 0)","bgImage":"none","border":"rgb(226, 232, 240)","color":"rgb(226, 232, 240)"},"card":null,"input":{"bg":"rgba(0, 0, 0, 0)","bgImage":"none","border":"rgb(246, 236, 214)","color":"rgb(246, 236, 214)"},"sidebar":{"bg":"rgb(8, 9, 13)","bgImage":"none","border":"rgb(25, 28, 36)","color":"rgb(229, 231, 235)"},"topbar":{"bg":"rgb(4, 5, 7)","bgImage":"none","border":"rgba(255, 255, 255, 0.1)","color":"rgb(226, 232, 240)"}},"pageErrors":[]},"canvas":{"bodyBg":"rgb(9, 10, 13)","tokens":{"card":"#171920","chassis":"#090a0d","gold":"#dfc384","gwSurfaceBg":"#090a0d","gwText":"#e5e7eb","panel":"#101217","settingsCard":""},"probes":{"button":{"bg":"rgba(0, 0, 0, 0)","bgImage":"linear-gradient(rgb(30, 34, 45) 0%, rgb(17, 19, 26) 100%)","border":"rgba(255, 255, 255, 0.18)","color":"rgb(209, 213, 219)"},"card":null,"input":null,"sidebar":null,"topbar":{"bg":"rgb(11, 13, 19)","bgImage":"none","border":"rgb(226, 232, 240)","color":"rgb(226, 232, 240)"}},"pageErrors":[]},"collab":{"bodyBg":"rgb(9, 10, 13)","tokens":{"card":"#171920","chassis":"#090a0d","gold":"#dfc384","gwSurfaceBg":"#090a0d","gwText":"#e5e7eb","panel":"#101217","settingsCard":""},"probes":{"button":{"bg":"rgba(0, 0, 0, 0)","bgImage":"none","border":"rgb(226, 232, 240)","color":"rgb(226, 232, 240)"},"card":{"bg":"rgba(0, 0, 0, 0)","bgImage":"linear-gradient(165deg, rgb(23, 25, 32) 0%, rgb(15, 17, 21) 100%)","border":"rgba(223, 195, 132, 0.4)","color":"rgb(226, 232, 240)"},"input":{"bg":"rgb(17, 22, 32)","bgImage":"none","border":"rgba(223, 195, 132, 0.2)","color":"rgb(230, 234, 242)"},"sidebar":{"bg":"rgb(8, 9, 13)","bgImage":"none","border":"rgb(25, 28, 36)","color":"rgb(229, 231, 235)"},"topbar":{"bg":"rgb(4, 5, 7)","bgImage":"none","border":"rgba(255, 255, 255, 0.1)","color":"rgb(226, 232, 240)"}},"pageErrors":["Maximum call stack size exceeded."]},"index":{"bodyBg":"rgb(9, 10, 13)","tokens":{"card":"#171920","chassis":"#090a0d","gold":"#dfc384","gwSurfaceBg":"#090a0d","gwText":"#e5e7eb","panel":"#101217","settingsCard":"#080a0e"},"probes":{"button":{"bg":"rgba(0, 0, 0, 0)","bgImage":"none","border":"rgb(226, 232, 240)","color":"rgb(226, 232, 240)"},"card":{"bg":"rgba(0, 0, 0, 0)","bgImage":"linear-gradient(165deg, rgb(23, 25, 32) 0%, rgb(15, 17, 21) 100%)","border":"rgba(223, 195, 132, 0.4)","color":"rgb(226, 232, 240)"},"input":{"bg":"rgb(15, 17, 21)","bgImage":"none","border":"color(srgb 0.394314 0.423137 0.475882)","color":"rgb(229, 231, 235)"},"sidebar":{"bg":"rgb(8, 9, 13)","bgImage":"none","border":"rgb(25, 28, 36)","color":"rgb(229, 231, 235)"},"topbar":{"bg":"rgb(4, 5, 7)","bgImage":"none","border":"rgba(255, 255, 255, 0.1)","color":"rgb(226, 232, 240)"}},"pageErrors":[]},"production":{"bodyBg":"rgb(9, 10, 13)","tokens":{"card":"#171920","chassis":"#090a0d","gold":"#dfc384","gwSurfaceBg":"#090a0d","gwText":"#e5e7eb","panel":"#101217","settingsCard":""},"probes":{"button":{"bg":"rgba(0, 0, 0, 0)","bgImage":"none","border":"rgb(226, 232, 240)","color":"rgb(226, 232, 240)"},"card":{"bg":"rgb(8, 10, 14)","bgImage":"none","border":"rgba(223, 195, 132, 0.12)","color":"rgb(100, 116, 139)"},"input":{"bg":"rgb(10, 12, 16)","bgImage":"none","border":"rgba(255, 255, 255, 0.1)","color":"rgb(203, 213, 225)"},"sidebar":{"bg":"rgb(8, 9, 13)","bgImage":"none","border":"rgb(25, 28, 36)","color":"rgb(229, 231, 235)"},"topbar":{"bg":"rgb(4, 5, 7)","bgImage":"none","border":"rgba(255, 255, 255, 0.1)","color":"rgb(226, 232, 240)"}},"pageErrors":[]},"projects":{"bodyBg":"rgb(9, 10, 13)","tokens":{"card":"#171920","chassis":"#090a0d","gold":"#dfc384","gwSurfaceBg":"#090a0d","gwText":"#e5e7eb","panel":"#101217","settingsCard":""},"probes":{"button":{"bg":"rgba(0, 0, 0, 0)","bgImage":"none","border":"rgb(226, 232, 240)","color":"rgb(226, 232, 240)"},"card":{"bg":"rgba(0, 0, 0, 0)","bgImage":"linear-gradient(165deg, rgb(23, 25, 32) 0%, rgb(15, 17, 21) 100%)","border":"rgba(223, 195, 132, 0.4)","color":"rgb(226, 232, 240)"},"input":{"bg":"rgba(0, 0, 0, 0)","bgImage":"none","border":"rgb(107, 114, 128)","color":"rgb(241, 245, 249)"},"sidebar":null,"topbar":{"bg":"rgb(4, 5, 7)","bgImage":"none","border":"rgba(255, 255, 255, 0.1)","color":"rgb(226, 232, 240)"}},"pageErrors":[]},"settings":{"bodyBg":"rgb(9, 10, 13)","tokens":{"card":"#171920","chassis":"#090a0d","gold":"#dfc384","gwSurfaceBg":"#090a0d","gwText":"#e5e7eb","panel":"#101217","settingsCard":"#080a0e"},"probes":{"button":{"bg":"rgba(0, 0, 0, 0)","bgImage":"none","border":"rgb(226, 232, 240)","color":"rgb(226, 232, 240)"},"card":{"bg":"rgb(8, 9, 13)","bgImage":"none","border":"rgba(223, 195, 132, 0.4)","color":"rgb(229, 231, 235)"},"input":{"bg":"rgb(15, 17, 21)","bgImage":"url(\\"data:image/svg+xml,%3csvg xmlns=\'http://www.w3.org/2000/svg\' fill=\'none\' vi","border":"color(srgb 0.394314 0.423137 0.475882)","color":"rgb(229, 231, 235)"},"sidebar":{"bg":"rgb(8, 9, 13)","bgImage":"none","border":"rgba(223, 195, 132, 0.4)","color":"rgb(229, 231, 235)"},"topbar":{"bg":"rgb(4, 5, 7)","bgImage":"none","border":"rgba(255, 255, 255, 0.1)","color":"rgb(226, 232, 240)"}},"pageErrors":[]},"share_error":{"bodyBg":"rgb(9, 10, 13)","tokens":{"card":"#171920","chassis":"#090a0d","gold":"#dfc384","gwSurfaceBg":"#090a0d","gwText":"#e5e7eb","panel":"#101217","settingsCard":""},"probes":{"button":null,"card":null,"input":null,"sidebar":null,"topbar":null},"pageErrors":[]},"share_password":{"bodyBg":"rgb(9, 10, 13)","tokens":{"card":"#171920","chassis":"#090a0d","gold":"#dfc384","gwSurfaceBg":"#090a0d","gwText":"#e5e7eb","panel":"#101217","settingsCard":""},"probes":{"button":{"bg":"rgba(0, 0, 0, 0)","bgImage":"linear-gradient(rgb(223, 195, 132) 0%, rgb(184, 147, 84) 100%)","border":"rgb(250, 226, 200)","color":"rgb(23, 17, 7)"},"card":null,"input":{"bg":"rgb(9, 10, 13)","bgImage":"none","border":"rgb(52, 56, 65)","color":"rgb(229, 231, 235)"},"sidebar":null,"topbar":null},"pageErrors":[]},"storyboard":{"bodyBg":"rgb(9, 10, 13)","tokens":{"card":"#171920","chassis":"#090a0d","gold":"#dfc384","gwSurfaceBg":"#090a0d","gwText":"#e5e7eb","panel":"#101217","settingsCard":""},"probes":{"button":{"bg":"rgba(0, 0, 0, 0)","bgImage":"none","border":"rgb(226, 232, 240)","color":"rgb(226, 232, 240)"},"card":{"bg":"rgb(8, 10, 14)","bgImage":"none","border":"rgba(223, 195, 132, 0.12)","color":"rgb(100, 116, 139)"},"input":{"bg":"rgba(0, 0, 0, 0)","bgImage":"none","border":"rgb(246, 236, 214)","color":"rgb(246, 236, 214)"},"sidebar":{"bg":"rgb(8, 9, 13)","bgImage":"none","border":"rgb(229, 231, 235)","color":"rgb(229, 231, 235)"},"topbar":{"bg":"rgb(4, 5, 7)","bgImage":"none","border":"rgba(255, 255, 255, 0.1)","color":"rgb(226, 232, 240)"}},"pageErrors":[]},"workflow":{"bodyBg":"rgb(9, 10, 13)","tokens":{"card":"#171920","chassis":"#090a0d","gold":"#dfc384","gwSurfaceBg":"#090a0d","gwText":"#e5e7eb","panel":"#101217","settingsCard":""},"probes":{"button":{"bg":"rgba(0, 0, 0, 0)","bgImage":"none","border":"rgb(226, 232, 240)","color":"rgb(226, 232, 240)"},"card":{"bg":"rgba(0, 0, 0, 0)","bgImage":"linear-gradient(165deg, rgb(23, 25, 32) 0%, rgb(15, 17, 21) 100%)","border":"rgba(223, 195, 132, 0.4)","color":"rgb(226, 232, 240)"},"input":{"bg":"rgb(15, 17, 21)","bgImage":"none","border":"rgb(229, 231, 235)","color":"rgb(229, 231, 235)"},"sidebar":{"bg":"rgb(8, 9, 13)","bgImage":"none","border":"rgba(223, 195, 132, 0.4)","color":"rgb(229, 231, 235)"},"topbar":{"bg":"rgb(4, 5, 7)","bgImage":"none","border":"rgba(255, 255, 255, 0.1)","color":"rgb(226, 232, 240)"}},"pageErrors":[]}}}'
DARK_BASE_OBJ = json.loads(DARK_BASE)

async def run_widths():
    failures = []
    summary = {"widths": {}}
    ctl = {"delay_meta": 0.0, "delay_access": 0.0, "fail_obs": False, "fail_proj_create": False}
    with TestClient(create_app()) as client:
        # 与暗色基线采集完全同构的种子：2 张图片资产 + 密码 qin772-pass 分享
        imported = client.post("/api/asset-registry/assets/import", headers=AUTH_EDITOR, json={"items": [
            {"name": "qin772-frame-a.png", "kind": "image", "tags": ["q772"], "metadata": {}},
            {"name": "qin772-frame-b.png", "kind": "image", "tags": ["q772"], "metadata": {}},
        ]})
        asset_ids = imported.json().get("asset_ids", []) if imported.status_code == 200 else []
        sresp = client.post("/api/asset-reviews/shares", headers=AUTH_EDITOR, json={"asset_ids": asset_ids, "title": "亮色主题审阅验证分享", "password": "qin772-pass"})
        base_token = str(sresp.json().get("share_token") or sresp.json().get("token") or "")
        now = int(time.time())
        for i, (nm, s_off, d_off) in enumerate([("QIN772 四宽项目A", -2, 12), ("QIN772 四宽项目B", 1, 20)]):
            client.post("/api/asset-registry/projects", headers=AUTH_EDITOR, json={"name": nm, "project_type": "film", "description": "四宽亮色验收", "start_at": now + s_off * 86400, "due_at": now + d_off * 86400})

        proxy = make_proxy(client, ctl)

        async def run_one_width(browser, width):
            w_failures = []
            wkey = str(width)
            base_w = DARK_BASE_OBJ[wkey]
            ctx = await browser.new_context(viewport={"width": width, "height": 960}, service_workers="block", locale="zh-CN")
            await ctx.route("**/*", proxy)
            w_summary = {"lightChecked": 0, "darkChecked": 0, "modalGeometryOk": False, "topbarInViewport": True, "darkMismatches": [], "asyncInputProbeDiag": []}
            for key, path in PAGES:
                if key == "share_password":
                    path = f"/share/{base_token}"
                for theme in ("light", "dark"):
                    page = await ctx.new_page()
                    errors = []
                    page.on("pageerror", lambda e, lst=errors: lst.append(str(e)))
                    await page.add_init_script(THEME_INIT + "(" + json.dumps(theme) + ");")
                    tag = f"{width}/{key}/{theme}"
                    try:
                        await page.goto(ORIGIN + path, wait_until="domcontentloaded", timeout=30000)
                        if key == "share_password":
                            try:
                                await page.wait_for_selector("#shareAccessForm", state="visible", timeout=12000)
                            except Exception:
                                pass
                        elif key == "share_error":
                            try:
                                await page.wait_for_selector(".share-error", state="visible", timeout=10000)
                            except Exception:
                                pass
                        await page.wait_for_timeout(1600 if key != "share_password" else 600)
                        info = await eval_safe(page, None, AUDIT_JS)
                        if info.get("auditError"):
                            w_failures.append({"tag": tag + "/auditError", "detail": info["auditError"]})
                            continue
                        if info.get("htmlTheme") != theme or info.get("bodyTheme") not in (theme, None):
                            w_failures.append({"tag": tag + "/dataTheme", "detail": {"html": info.get("htmlTheme"), "body": info.get("bodyTheme")}})
                        if theme == "light":
                            check_light_audit(info, tag, w_failures, body_allowed_null=True)
                            if info.get("pageBgLum", 0) < 0.5:
                                w_failures.append({"tag": tag + "/pageBgNotLight", "detail": {"bodyBg": info.get("bodyBg"), "pageBg": info.get("pageBg"), "lum": info.get("pageBgLum")}})
                            child_bad = []
                            for fr in page.frames:
                                if fr == page.main_frame:
                                    continue
                                fi = await eval_safe(fr, None, AUDIT_JS)
                                if fi.get("darkTotal") != 0 or fi.get("contrastTotal") != 0:
                                    child_bad.append({"url": fr.url[:60], "darkTotal": fi.get("darkTotal"), "contrastTotal": fi.get("contrastTotal")})
                            if child_bad:
                                w_failures.append({"tag": tag + "/childFrames", "detail": child_bad[:3]})
                            w_summary["lightChecked"] += 1
                        else:
                            base = base_w[key]
                            gp = info.get("probes") or {}
                            bp = base.get("probes") or {}
                            # topbar/sidebar/card/button 为静态壳探针严格比对；input/select 由异步 JS 挂载，
                            # 两侧同时存在时比对计算色（单侧瞬时尚未挂载仅记录诊断字段，不误报颜色漂移）。
                            diff_p = [pk for pk in ("topbar", "sidebar", "card", "button") if gp.get(pk) != bp.get(pk)]
                            if gp.get("input") is not None and bp.get("input") is not None and gp.get("input") != bp.get("input"):
                                diff_p.append("input")
                            diff_keys = []
                            for k in ("bodyBg", "tokens"):
                                if info.get(k) != base.get(k):
                                    diff_keys.append(k)
                            if diff_p:
                                diff_keys.append("probes:" + ",".join(diff_p))
                            if gp.get("input") is None and bp.get("input") is not None or gp.get("input") is not None and bp.get("input") is None:
                                w_summary["asyncInputProbeDiag"].append({"key": key, "gotHasInput": gp.get("input") is not None, "baseHasInput": bp.get("input") is not None})
                            if diff_keys:
                                w_summary["darkMismatches"].append({"key": key, "fields": diff_keys, "gotProbes": info.get("probes"), "baseProbes": base.get("probes")})
                                w_failures.append({"tag": tag + "/darkDriftVsOriginMaster", "detail": {"fields": diff_keys, "got": {k: info.get(k) for k in ("bodyBg", "tokens")}, "base": {k: base.get(k) for k in ("bodyBg", "tokens")}, "diffProbes": diff_p}})
                            w_summary["darkChecked"] += 1
                        base_pe = set(base_w[key].get("pageErrors") or [])
                        if key == "collab":
                            new_errs = [e for e in set(errors) - base_pe if "Maximum call stack size exceeded" not in e]
                        else:
                            new_errs = sorted(set(errors) - base_pe)
                        if new_errs:
                            w_failures.append({"tag": tag + "/newPageErrors", "detail": new_errs[:4]})
                    except Exception as exc:
                        w_failures.append({"tag": tag + "/exception", "detail": str(exc)[:250]})
                    finally:
                        await page.close()

            # 顶栏不横向裁切 + 新建项目弹窗在该宽度下完整落在视口内且无暗块/低对比
            modal_vis_js = """() => {
              const e = document.getElementById('newProjectModal');
              if (!e) return false;
              const cs = getComputedStyle(e);
              const r = e.getBoundingClientRect();
              return cs.display !== 'none' && cs.visibility !== 'hidden' && r.width > 100 && r.height > 100;
            }"""
            for theme in ("light", "dark"):
                page = await ctx.new_page()
                try:
                    await page.add_init_script(THEME_INIT + "(" + json.dumps(theme) + ");")
                    await page.goto(f"{ORIGIN}/static/pages/index.html", wait_until="domcontentloaded")
                    await page.wait_for_timeout(1600)
                    tb = await page.evaluate("""() => {
                      const el = document.querySelector('.topbar-master-deck') || document.querySelector('header');
                      if (!el) return null;
                      const cs = getComputedStyle(el); const r = el.getBoundingClientRect();
                      return {display: cs.display, visibility: cs.visibility, left: r.left, right: r.right, width: r.width, innerWidth: window.innerWidth, bg: cs.backgroundColor, border: cs.borderTopColor};
                    }""")
                    if tb and tb.get("display") != "none" and tb.get("visibility") != "hidden":
                        if tb["left"] < -3 or tb["right"] > tb["innerWidth"] + 3:
                            w_summary["topbarInViewport"] = False
                            w_failures.append({"tag": f"{width}/index_topbar/{theme}/clipped", "detail": tb})
                    await page.evaluate("() => window.HardwareDeck && HardwareDeck.openModal('newProjectModal')")
                    await page.wait_for_function(modal_vis_js, arg=None, timeout=15000)
                    await page.wait_for_timeout(300)
                    geo = await page.evaluate("""() => {
                      const root = document.getElementById('newProjectModal');
                      const dlg = Array.from(root.querySelectorAll('.hw-modal-dialog, [role="dialog"]')).find(e => e.getBoundingClientRect().width > 0) || root;
                      const r = dlg.getBoundingClientRect();
                      return {left: r.left, right: r.right, top: r.top, width: r.width, height: r.height, innerWidth: window.innerWidth, innerHeight: window.innerHeight};
                    }""")
                    ma = await eval_safe(page, None, AUDIT_JS)
                    if theme == "light":
                        light_geo_ok = (geo["left"] >= -2 and geo["right"] <= geo["innerWidth"] + 2 and geo["width"] > 200 and geo["width"] <= geo["innerWidth"] + 2
                                       and ma.get("darkTotal") == 0 and ma.get("contrastTotal") == 0)
                        w_summary["modalGeometryOk"] = light_geo_ok
                        w_summary["modalGeometryLight"] = {"geo": geo, "darkTotal": ma.get("darkTotal"), "contrastTotal": ma.get("contrastTotal")}
                        if not light_geo_ok:
                            w_failures.append({"tag": f"{width}/index_modal/light/geometry", "detail": {"geo": geo, "dark": ma.get("darkSurfaces", [])[:3], "con": ma.get("contrastIssues", [])[:3]}})
                    else:
                        if geo["left"] < -2 or geo["right"] > geo["innerWidth"] + 2:
                            w_failures.append({"tag": f"{width}/index_modal/dark/geometry", "detail": geo})
                except Exception as exc:
                    w_failures.append({"tag": f"{width}/index_modal/{theme}/exception", "detail": str(exc)[:300]})
                finally:
                    await page.close()

            await ctx.close()
            print(f"QIN772-WIDTH {width} done: light={w_summary['lightChecked']} dark={w_summary['darkChecked']} modalGeoOk={w_summary['modalGeometryOk']} width failures={len(w_failures)}", flush=True)
            return width, w_failures, w_summary

        async def run_width_safe(browser, width):
            try:
                return await run_one_width(browser, width)
            except Exception as exc:
                return width, [{"tag": f"{width}/width_exception", "detail": str(exc)[:400]}], {
                    "lightChecked": 0, "darkChecked": 0, "modalGeometryOk": False,
                    "darkMismatches": [], "topbarInViewport": False,
                }

        async with async_playwright() as pw:
            browser = await launch_chrome(pw)
            w_results = await asyncio.gather(*(run_width_safe(browser, w) for w in (724, 900, 1440, 1920)))
            await browser.close()
        for width, w_fail, w_sum in sorted(w_results, key=lambda x: x[0]):
            failures.extend(w_fail)
            summary["widths"][str(width)] = w_sum
        failures.sort(key=lambda f: str(f.get("tag", "")))

    print("QIN772_WIDTHS_RESULT=" + json.dumps({"failures": failures, "summary": summary}, ensure_ascii=False), flush=True)
    if failures:
        raise SystemExit(1)


asyncio.run(run_widths())
`;

test('QIN-772 浏览器 AC1/AC2/AC3/AC5: 1440 真实 Chromium 全链路（主页/子帧/分享 7 亮态/持久化 QIN-613/弹窗/菜单/Toast/503/选中禁用/GWNativeSelect）', {timeout: 540_000, skip: BROWSER_SKIP_MAIN}, async () => {
  const r = await runPythonSuite(PY_MAIN_SCRIPT, 'main', 520_000);
  const data = extractEvidence(r.stdout, 'QIN772_MAIN_RESULT', r.stderr);
  assert.equal(r.code, 0, `主链路浏览器验收失败（exit=${r.code}），failures=${JSON.stringify(data.failures, null, 2)}\nstderr尾部：\n${r.stderr.slice(-2000)}`);
  assert.deepEqual(data.failures, []);
  assert.deepEqual(data.summary.sharePassedLightStates.slice().sort(), ['invalid_error', 'loading', 'password', 'unlocked', 'unlocked_open', 'verifying_inflight', 'wrong_password'].sort(), '分享 7 种亮色状态必须全部覆盖并通过');
  assert.equal(Object.keys(data.summary.richPages).length, 10, '富数据 10 主页面必须全部检查');
  assert.equal(data.summary.selectResults.length, 6, 'GWNativeSelect 必须实测 6 个宿主');
  assert.ok(data.summary.selectResults.every((s) => s.pass), 'GWNativeSelect 6 宿主必须全部通过');
  assert.ok(Object.values(data.summary.menuResults).filter(Boolean).length >= 8, '右键菜单/对话框/Toast/推子专项至少 8 项通过');
  const cfNative = data.summary.coverflowNative || {};
  assert.ok(cfNative.pass === true, `原生 Coverflow 亮色打开态审计必须全部通过：${JSON.stringify(cfNative)}`);
  assert.ok(cfNative.embedded && cfNative.embedded.contrastTotal === 0 && cfNative.embedded.rootLum >= 0.5, '非全屏 Coverflow 必须翻浅且可见文本对比度全部 >= 4.5');
  assert.ok(cfNative.fullscreen && cfNative.fullscreen.contrastTotal === 0 && cfNative.fullscreen.rootLum <= 0.05 && cfNative.fullscreen.role === 'dialog', '全屏 Coverflow 必须保持暗房不翻转且可见文本对比度全部 >= 4.5');
  process.stdout.write('QIN772-MAIN-EVIDENCE=' + JSON.stringify(data.summary) + '\n');
});

test('QIN-772 浏览器四宽与暗色基线: 724/900/1440/1920 双主题亮色零黑块 + 对 origin/master 暗色零漂移 + 顶栏/弹窗不裁切', {timeout: 540_000, skip: BROWSER_SKIP_WIDTHS}, async () => {
  const r = await runPythonSuite(PY_WIDTHS_SCRIPT, 'widths', 520_000);
  const data = extractEvidence(r.stdout, 'QIN772_WIDTHS_RESULT', r.stderr);
  assert.equal(r.code, 0, `四宽浏览器验收失败（exit=${r.code}），failures=${JSON.stringify(data.failures, null, 2)}\nstderr尾部：\n${r.stderr.slice(-2000)}`);
  assert.deepEqual(data.failures, []);
  for (const w of ['724', '900', '1440', '1920']) {
    const ws = data.summary.widths[w];
    assert.equal(ws.lightChecked, 12, `${w} 宽 12 条路由亮色必须全部覆盖`);
    assert.equal(ws.darkChecked, 12, `${w} 宽 12 条路由暗色必须全部覆盖`);
    assert.equal(ws.modalGeometryOk, true, `${w} 宽亮色弹窗几何检查未过`);
    assert.equal(ws.topbarInViewport, true, `${w} 宽顶栏裁切`);
  }
  process.stdout.write('QIN772-WIDTHS-EVIDENCE=' + JSON.stringify(data.summary) + '\n');
});
