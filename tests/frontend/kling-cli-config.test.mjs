/**
 * QIN-826（Issue #1198）可灵 CLI 前端配置、手动选区、OAuth 登录、多账户档案与安全护栏契约测试。
 */
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import test from 'node:test';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const read = rel => readFileSync(path.join(root, rel), 'utf8');

const html = read('web/embeds/api-settings.html');
const apiScriptPaths = [...html.matchAll(/<script\s+src="\/static\/(js\/modules\/api-settings(?:\/[^"?]+)?\.js)(?:\?[^"]*)?"><\/script>/g)]
  .map(m => `web/${m[1]}`);
const js = apiScriptPaths.map(read).join('\n');
const css = read('web/css/pages/api-settings.css');

const REQUIRED_11_PATHS = [
  '/api/cli/kling/status',
  '/api/cli/kling/install',
  '/api/cli/kling/install/cancel',
  '/api/cli/kling/models',
  '/api/cli/kling/account',
  '/api/cli/kling/login/start',
  '/api/cli/kling/login/status',
  '/api/cli/kling/login/cancel',
  '/api/cli/kling/logout',
  '/api/cli/kling/profiles',
  '/api/cli/kling/profiles/${encodeURIComponent(current.profile_id)}',
];

function extractKlingHtmlBlock() {
  const start = html.indexOf('id="klingSpecialPanel"');
  assert.ok(start >= 0, '缺少 #klingSpecialPanel');
  const end = html.indexOf('<!-- LiblibAI 专属主区面板 -->', start);
  assert.ok(end > start, '未找到可灵面板结束边界');
  return html.slice(start, end);
}

function extractKlingJsBlock() {
  const start = js.indexOf('const KLING_SHORT_TIMEOUT_MS = 30000;');
  assert.ok(start >= 0, '缺少可灵 JS 实现块');
  return js.slice(start);
}

function extractKlingCssBlock() {
  const start = css.indexOf('#klingSpecialPanel [hidden]');
  assert.ok(start >= 0, '缺少可灵 CSS 块');
  return css.slice(start);
}

test('可灵面板覆盖全部 11 个唯一 API 路径字面量与必选区域控件', () => {
  const block = extractKlingHtmlBlock();
  assert.match(block, /onclick="discoverKling\(\)"/);
  assert.match(block, /id="klingDiscoveryStatus"/);
  assert.match(block, /id="klingReadonlyNotice"/);
  assert.match(block, /id="klingDefaultReadonlyHint"/);
  assert.match(block, /id="klingInstallRegionCnBtn"[^>]*aria-pressed="false"/);
  assert.match(block, /id="klingInstallRegionGlobalBtn"[^>]*aria-pressed="false"/);
  assert.match(block, /id="klingProfileRegionCnBtn"[^>]*aria-pressed="false"/);
  assert.match(block, /id="klingProfileRegionGlobalBtn"[^>]*aria-pressed="false"/);
  assert.match(block, /id="klingProfileList"/);
  assert.match(block, /id="klingInstallPlanBtn"/);
  assert.match(block, /id="klingCatalogCard"/);
  assert.match(block, /id="klingFetchAccountBtn"/);
  assert.match(block, /id="klingFetchModelsBtn"/);

  const jsBlock = extractKlingJsBlock();
  for (const apiPath of REQUIRED_11_PATHS) {
    assert.ok(jsBlock.includes(apiPath), `api-settings.js 缺少路径字面量: ${apiPath}`);
  }
  assert.match(js, /data-special-panel="kling"/);
  assert.match(js, /selectSpecialPanel\('kling'\)/);
  assert.match(js, /klingInvalidateInFlightOnLeave/);
});

test('可灵新增 UI 零裸 select、CSS 零裸 hex 并保留主题语义 token', () => {
  const htmlBlock = extractKlingHtmlBlock();
  const jsBlock = extractKlingJsBlock();
  const cssBlock = extractKlingCssBlock();
  assert.doesNotMatch(htmlBlock, /<select\b/i, '可灵 HTML 不得新增裸 <select>');
  assert.doesNotMatch(jsBlock, /<select\b/i, '可灵 JS 不得新增裸 <select>');
  assert.doesNotMatch(cssBlock, /#[0-9a-fA-F]{3,8}\b/, '可灵 CSS 不得含裸 hex 色值');
  assert.match(cssBlock, /var\(--gold-primary\)/);
  assert.match(cssBlock, /var\(--line\)/);
  assert.match(cssBlock, /var\(--text\)/);
  assert.match(cssBlock, /var\(--panel\)/);
  assert.match(cssBlock, /html\[data-theme="light"\]\s+#klingSpecialPanel/);
  assert.match(cssBlock, /aria-pressed="true"/);
  assert.match(cssBlock, /min-height:28px;\s*min-width:28px;/);
});

test('可灵前端具备 AbortController、代际防乱序、3s/20s 慢提示、pagehide keepalive 与 refreshIcons', () => {
  const jsBlock = extractKlingJsBlock();
  assert.match(jsBlock, /new AbortController\(\)/);
  assert.match(jsBlock, /KLING_SLOW_HINT_MS\s*=\s*3000/);
  assert.match(jsBlock, /KLING_LONG_HINT_MS\s*=\s*20000/);
  assert.match(jsBlock, /KLING_SHORT_TIMEOUT_MS\s*=\s*30000/);
  assert.match(jsBlock, /KLING_POLL_INTERVAL_MS\s*=\s*1500/);
  assert.match(jsBlock, /envGen/);
  assert.match(jsBlock, /modelsGen/);
  assert.match(jsBlock, /accountGen/);
  assert.match(jsBlock, /installGen/);
  assert.match(jsBlock, /loginGen/);
  assert.match(jsBlock, /keepalive:\s*true/);
  assert.match(jsBlock, /window\.addEventListener\('pagehide',\s*stopKlingLoginOnPageLeave\)/);
  assert.match(jsBlock, /refreshIcons\(\)/);
  assert.match(jsBlock, /klingSetReadonly\(true\)/);
  assert.doesNotMatch(jsBlock, /localStorage\.setItem[\s\S]{0,80}(?:oauth_url|access_token|credential)/i);
  assert.doesNotMatch(jsBlock, /sessionStorage\.setItem[\s\S]{0,80}(?:oauth_url|access_token|credential)/i);
});

test('可灵手动选区无默认、default 档案只读边界与退登失败保留原登录态', () => {
  const jsBlock = extractKlingJsBlock();
  assert.match(jsBlock, /selectedInstallRegion:\s*null/);
  assert.match(jsBlock, /newProfileRegion:\s*null/);
  assert.match(jsBlock, /if\(region !== 'cn' && region !== 'global'\)/);
  assert.match(jsBlock, /current\.profile_id === 'default'/);
  assert.match(jsBlock, /127\.0\.0\.1:8787/);
  assert.match(jsBlock, /preserveLoginState\s*=\s*true/);
  assert.match(jsBlock, /escapeAttr\(url\)/);
  assert.match(jsBlock, /escapeHtml\(url\)/);
});
