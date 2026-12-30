import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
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

  const designSystem = stripCssComments(readRepo('web/css/base/hardware-design-system.css'));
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
  }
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
