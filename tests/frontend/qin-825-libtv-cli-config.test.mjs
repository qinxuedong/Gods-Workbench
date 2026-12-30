/**
 * QIN-825（Issue #1197）LibTV CLI 前端配置、多账户档案与安全护栏契约测试。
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

const REQUIRED_12_PATHS = [
  '/api/cli/libtv/status',
  '/api/cli/libtv/install',
  '/api/cli/libtv/install/cancel',
  '/api/cli/libtv/models',
  '/api/cli/libtv/login/phone/start',
  '/api/cli/libtv/login/phone/verify',
  '/api/cli/libtv/login/web/start',
  '/api/cli/libtv/login/web/status',
  '/api/cli/libtv/login/cancel',
  '/api/cli/libtv/logout',
  '/api/cli/libtv/profiles',
  '/api/cli/libtv/profiles/${encodeURIComponent(profileId)}',
];

function extractLibtvHtmlBlock() {
  const start = html.indexOf('id="libtvSpecialPanel"');
  assert.ok(start >= 0, '缺少 #libtvSpecialPanel');
  const end = html.indexOf('<!-- LiblibAI 专属主区面板 -->', start);
  assert.ok(end > start, '未找到 LibTV 面板结束边界');
  return html.slice(start, end);
}

function extractLibtvJsBlock() {
  const start = js.indexOf('const LIBTV_SHORT_TIMEOUT_MS = 30000;');
  assert.ok(start >= 0, '缺少 LibTV JS 实现块');
  const end = js.indexOf('const KLING_SHORT_TIMEOUT_MS = 30000;', start);
  return end > start ? js.slice(start, end) : js.slice(start);
}

function extractLibtvCssBlock() {
  const start = css.indexOf('#libtvSpecialPanel [hidden]');
  assert.ok(start >= 0, '缺少 LibTV CSS 块');
  const end = css.indexOf('#klingSpecialPanel [hidden]', start);
  return end > start ? css.slice(start, end) : css.slice(start);
}

test('LibTV 面板保留既有发现契约并覆盖全部 12 个唯一 API 路径字面量', () => {
  const block = extractLibtvHtmlBlock();
  assert.match(block, /onclick="discoverLibtv\(\)"/);
  assert.match(block, /id="libtvDiscoveryStatus"/);
  assert.match(block, /路径未检测；版本和登录状态未知。/);
  assert.match(block, /id="libtvReadonlyNotice"/);
  assert.match(block, /id="libtvDefaultReadonlyHint"/);
  assert.match(block, /id="libtvProfileList"/);
  assert.match(block, /id="libtvInstallPlanBtn"/);
  assert.match(block, /id="libtvModelsCard"/);

  const jsBlock = extractLibtvJsBlock();
  for (const apiPath of REQUIRED_12_PATHS) {
    assert.ok(jsBlock.includes(apiPath), `api-settings.js 缺少路径字面量: ${apiPath}`);
  }
});

test('LibTV 新增 UI 零裸 select、CSS 零裸 hex 并保留主题语义 token', () => {
  const htmlBlock = extractLibtvHtmlBlock();
  const jsBlock = extractLibtvJsBlock();
  const cssBlock = extractLibtvCssBlock();
  assert.doesNotMatch(htmlBlock, /<select\b/i, 'LibTV HTML 不得新增裸 <select>');
  assert.doesNotMatch(jsBlock, /<select\b/i, 'LibTV JS 不得新增裸 <select>');
  assert.doesNotMatch(cssBlock, /#[0-9a-fA-F]{3,8}\b/, 'LibTV CSS 不得含裸 hex 色值');
  assert.match(cssBlock, /var\(--gold-primary\)/);
  assert.match(cssBlock, /var\(--line\)/);
  assert.match(cssBlock, /var\(--text\)/);
  assert.match(cssBlock, /var\(--panel\)/);
  assert.match(cssBlock, /html\[data-theme="light"\]\s+#libtvSpecialPanel/);
  assert.match(cssBlock, /aria-pressed="true"/);
  assert.match(cssBlock, /min-height:28px;\s*min-width:28px;/);
  assert.match(cssBlock, /@media \(max-width:760px\)/);
});

test('LibTV 前端具备 AbortController、代际防乱序、3s/20s 慢提示、pagehide keepalive 与 refreshIcons', () => {
  const jsBlock = extractLibtvJsBlock();
  assert.match(jsBlock, /new AbortController\(\)/);
  assert.match(jsBlock, /LIBTV_SLOW_HINT_MS\s*=\s*3000/);
  assert.match(jsBlock, /LIBTV_LONG_HINT_MS\s*=\s*20000/);
  assert.match(jsBlock, /LIBTV_SHORT_TIMEOUT_MS\s*=\s*30000/);
  assert.match(jsBlock, /LIBTV_POLL_INTERVAL_MS\s*=\s*1500/);
  assert.match(jsBlock, /envGen/);
  assert.match(jsBlock, /modelsGen/);
  assert.match(jsBlock, /installGen/);
  assert.match(jsBlock, /loginGen/);
  assert.match(jsBlock, /keepalive:\s*true/);
  assert.match(jsBlock, /window\.addEventListener\('pagehide',\s*stopLibtvLoginOnPageLeave\)/);
  assert.match(jsBlock, /refreshIcons\(\)/);
  assert.match(jsBlock, /error\?\.status === 403/);
  assert.match(jsBlock, /libtvSetReadonly\(true\)/);
  assert.doesNotMatch(jsBlock, /localStorage\.setItem[\s\S]{0,80}(?:phone|code|oauth_url)/i);
  assert.doesNotMatch(jsBlock, /sessionStorage\.setItem[\s\S]{0,80}(?:phone|code|oauth_url)/i);
});

test('LibTV 默认档案只读边界与两步手机登录/OAuth 链接提示完整', () => {
  const jsBlock = extractLibtvJsBlock();
  assert.match(jsBlock, /isDefault = libtvState\.profileId === 'default'/);
  assert.match(jsBlock, /if\(profileId === 'default'\)/);
  assert.match(jsBlock, /state !== 'captcha_required'/);
  assert.match(jsBlock, /state !== 'code_sent'/);
  assert.match(jsBlock, /127\.0\.0\.1/);
  assert.match(jsBlock, /escapeAttr\(data\.oauth_url\)/);
  assert.match(jsBlock, /escapeHtml\(data\.oauth_url\)/);
});

test('既有即梦共享确认与首屏图标 boot 守卫未被破坏', () => {
  assert.match(html, /服务器本机共享账户/);
  assert.match(js, /jimengSharedActionConfirmed\('登录'\)/);
  assert.match(js, /jimengSharedActionConfirmed\('退出登录'\)/);
  assert.match(js, /window\.addEventListener\('pagehide', stopJimengWaitingOnPageLeave\)/);
  assert.match(js, /scheduleJimengPoll\(generation\)/);
  assert.doesNotMatch(js, /qr_url/);
  assert.doesNotMatch(js, /jimeng-qr-img/);
});
