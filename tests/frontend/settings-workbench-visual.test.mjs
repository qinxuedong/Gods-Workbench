import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const read = relativePath => readFileSync(path.join(root, relativePath), 'utf8');
const settings = read('web/pages/settings.html');
const directoryModule = ['../../web/js/modules/asset-manager/settings.js', '../../web/js/modules/asset-manager/settings-data-location.js', '../../web/js/modules/asset-manager/settings-directory-browser.js', '../../web/js/modules/asset-manager/settings-index-jobs-render.js', '../../web/js/modules/asset-manager/settings-index-jobs.js', '../../web/js/modules/asset-manager/settings-preferences.js', '../../web/js/modules/asset-manager/settings-roots-actions.js', '../../web/js/modules/asset-manager/settings-roots-render.js', '../../web/js/modules/asset-manager/settings-roots.js', '../../web/js/modules/asset-manager/settings-state.js', '../../web/js/modules/asset-manager/settings-storage.js', '../../web/js/modules/asset-manager/settings-templates.js', '../../web/js/modules/asset-manager/settings-thumbnails-render.js', '../../web/js/modules/asset-manager/settings-thumbnails.js'].map((rel) => readFileSync(new URL(rel, import.meta.url), 'utf8')).join('\n');
const directoryCss = read('web/css/pages/directory-settings.css');
const apiHtml = read('web/embeds/api-settings.html');
const apiCss = read('web/css/pages/api-settings.css');
const apiScriptPaths = [...apiHtml.matchAll(/<script\s+src="\/static\/(js\/modules\/api-settings(?:\/[^"?]+)?\.js)(?:\?[^"]*)?"><\/script>/g)]
  .map(m => `web/${m[1]}`);
const apiModule = apiScriptPaths.map(read).join('\n');
const apiI18n = read('web/js/modules/i18n/api-settings.js');
const settingsController = read('web/js/controllers/settings-controller.js');
const sharedCss = read('web/css/pages/settings-workbench.css');

function panelHtml(name) {
  const escaped = name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const panel = settings.match(new RegExp(`<section\\b(?=[^>]*\\bdata-panel="${escaped}")[^>]*>([\\s\\S]*?)<\\/section>`, 'i'));
  assert.ok(panel, `设置页应保留 ${name} 面板`);
  return panel[1];
}

for (const name of ['general', 'prompt-sources', 'api-settings', 'permissions']) {
  const header = panelHtml(name).match(/<(?:div|header)\b[^>]*\bgw-settings-panel-head\b[^>]*>/i);
  assert.ok(header, `${name} 应复用公共标题区`);
  assert.doesNotMatch(header[0], /\bborder-b\b/, `${name} 标题下不得有分割线`);
}

const smartSearchHeading = panelHtml('smart-search').match(/<h2\b(?=[^>]*\bstyle="color:#dfc384")[^>]*>/i);
assert.ok(smartSearchHeading, '智能检索标题位于深色 champagne 卡片上，应保持可读的浅金色文字');

const settingsIcons = [...settings.matchAll(/<i\b[^>]*\bclass="([^"]*)"[^>]*>/gi)];
assert.ok(settingsIcons.length > 0);
assert.doesNotMatch(settingsIcons.map(match => match[1]).join(' '), /\btext-(?:cyan|emerald)-\d+\b/, '设置页装饰图标应使用金色');
assert.doesNotMatch(panelHtml('permissions'), /(?:bg|border|text|group-hover:text)-cyan-/, '权限快捷卡不得保留蓝色装饰');

assert.match(settings, /src="\/static\/asset-manager\.html\?settings=directories&embedded=1"/);
assert.match(settings, /src="\/static\/api-settings\.html\?embedded=1"/);
assert.match(directoryModule, /<header class="directory-page-header gw-settings-panel-head">/);
assert.match(directoryModule, /class="asset-pref-section bay-inset p-4 rounded-xl gw-settings-card"/);
assert.match(directoryCss, /max-width:\s*none/);
assert.match(directoryCss, /border:\s*0;/);
assert.match(apiHtml, /class="content-head gw-settings-panel-head"/);
assert.match(apiCss, /\.workspace-embedded\s+\.api-settings-page\s+\.content\s*\{[^}]*background:transparent/s);
assert.match(apiCss, /\.workspace-embedded\s+\.api-settings-page\s+\.block\s*\{[^}]*background:var\(--gw-settings-card-background\)/s);
assert.match(sharedCss, /\.gw-settings-panel-head\s*\{/);
assert.match(sharedCss, /\.gw-settings-card\s*\{/);

// 六个设置面板各自保留关键入口与状态，避免视觉收敛时误删操作。
assert.match(panelHtml('general'), /id="defaultPage"/);
assert.match(panelHtml('general'), /data-setting="restore_page"/);
assert.match(panelHtml('directories'), /asset-manager\.html\?settings=directories&embedded=1/);
assert.match(panelHtml('smart-search'), /id="assetVlmPrompt"/);
assert.match(panelHtml('smart-search'), /id="shotVectorToggle"/);
assert.match(panelHtml('prompt-sources'), /data-prompt-source-reload="all"/);
assert.match(settingsController, /data-prompt-source-toggle/);
assert.match(panelHtml('api-settings'), /api-settings\.html\?embedded=1/);
assert.match(apiHtml, /id="protocolInput"/);
assert.match(apiHtml, /id="openPickerBtn"/);
assert.match(apiModule, /async function addCliProvider[\s\S]*?await saveProviders\(\)/);
assert.match(apiModule, /跟随平台/);
assert.match(apiI18n, /所有 API 与 CLI 平台均可拉取模型目录并手动选择填入下方列表/);
// QIN-715：静态兜底文案与 i18n 的 zh 文案必须逐字一致，i18n 未生效时不得回退旧句。
const addProviderHintZh = apiI18n.match(/"api\.addProviderHint":\s*\{\s*zh:\s*"([^"]+)"/)?.[1];
assert.ok(addProviderHintZh, 'i18n 必须登记 api.addProviderHint 的 zh 文案');
assert.ok(
  apiHtml.includes(`data-i18n="api.addProviderHint">${addProviderHintZh}</p>`),
  '静态兜底文案必须与 api.addProviderHint 的 zh 文案一致'
);
assert.match(apiHtml, /id="cliProviderList"/);
assert.match(apiHtml, /id="specialProviderList"/);
assert.match(apiHtml, /id="modelKindTabs"/);
assert.match(apiHtml, /所有 API 与 CLI 平台均可拉取模型目录并手动选择填入下方列表/);
assert.match(apiModule, /CLI 本机账户/);
assert.match(panelHtml('permissions'), /id="settingsRecoveryCurrentPassword"/);
assert.match(panelHtml('permissions'), /data-permissions-allowed-roots/);
assert.equal((settings.match(/data-permissions-allowed-roots/g) || []).length, 1);
assert.doesNotMatch(panelHtml('permissions'), /QIN-\d+|开发专用|开发说明/);
assert.match(panelHtml('smart-search'), /id="assetVlmPrompt"[^>]*rows="6"/);
assert.match(directoryCss, /\.data-location-summary\s*>\s*div:nth-child\(-n\+3\)[\s\S]*?grid-template-columns:\s*minmax\(96px,\s*120px\) minmax\(0,\s*1fr\)/);
assert.match(directoryCss, /\.data-location-categories-picker input\[type="checkbox"\][\s\S]*?width:\s*18px !important[\s\S]*?accent-color:\s*var\(--gold-primary\)/);
assert.match(directoryCss, /\.data-location-card \.asset-pref-title > button:last-child \{ margin-left: auto/);
assert.match(directoryModule, /暂不可连接 NAS 工作区/);
assert.match(apiCss, /\.api-settings-page:is\(\.show-jimeng,\.show-codex,\.show-gemini-cli\) :is\(#testUrlBtn,#probeAsyncBtn,\.image-request-mode-wrap\)/);
assert.match(sharedCss, /min-width:961px\) and \(max-width:1056px\)/);
assert.match(sharedCss, /\.prompt-source-toggle \.hw-slide-toggle[\s\S]*?width:44px[\s\S]*?height:24px/);
assert.match(sharedCss, /html\[data-theme="light"\] \.gw-settings-page #defaultPage[\s\S]*?background:var\(--gw-settings-light-control-background\)/);
assert.match(sharedCss, /html\[data-theme="light"\] \.gw-settings-page #remoteBrowserFallback/);
assert.match(settingsController, /const enabledSettings=readPromptSourceSettings\(\)\.enabled \|\| \{\}/);
assert.match(settingsController, /if\(snapshotState\) snapshotState\.title/);

// QIN-714：workbench shell 顶栏替换后 #saveState 不存在，保存状态写入必须判空且不影响偏好落盘。
function extractFunction(source, name) {
  const start = source.indexOf(`function ${name}(`);
  assert.ok(start >= 0, `应存在函数 ${name}`);
  const braceStart = source.indexOf('{', start);
  let depth = 0;
  for (let i = braceStart; i < source.length; i += 1) {
    if (source[i] === '{') depth += 1;
    else if (source[i] === '}') {
      depth -= 1;
      if (depth === 0) return source.slice(start, i + 1);
    }
  }
  throw new Error(`无法截取函数 ${name}`);
}

// QIN-715：产品确认快照号常显，状态文本必须同时带快照号与启用计数。
const promptSourceStateLabel = new Function(`${extractFunction(settingsController, 'promptSourceStateLabel')}\nreturn promptSourceStateLabel;`)();
assert.equal(
  promptSourceStateLabel('image-prompt-registry-2026-08-22', 5, 6),
  'image-prompt-registry-2026-08-22 · 已启用 5 / 6 个来源',
  '快照号必须常显并带启用计数'
);
assert.equal(promptSourceStateLabel('', 1, 2), '固定快照 · 已启用 1 / 2 个来源', '缺 snapshotId 时回退固定快照，不得留空');
assert.match(
  settingsController,
  /setPromptSourceState\(promptSourceStateLabel\(promptSourceManifest\.snapshotId, enabledCount, sources\.length\)\)/,
  '渲染时必须把快照号写进可见状态文本'
);

function createSaveHarness({ present, preferences = {} }) {
  const store = new Map();
  const timers = [];
  const stateNode = present ? { textContent: 'LOCAL SETTINGS' } : null;
  const q = selector => (selector === '#saveState' ? stateNode : null);
  const localStorage = {
    setItem: (k, v) => store.set(k, String(v)),
    getItem: k => (store.has(k) ? store.get(k) : null),
  };
  const setTimeoutFn = (fn, ms) => { timers.push({ fn, ms }); return timers.length; };
  const source = `${extractFunction(settingsController, 'setSaveState')}\n${extractFunction(settingsController, 'save')}\nreturn { save };`;
  const factory = new Function('localStorage', 'key', 'preferences', 'q', 'setTimeout', source);
  const { save } = factory(localStorage, 'workspace_preferences', preferences, q, setTimeoutFn);
  return { save, store, timers, stateNode };
}

const missingSaveState = createSaveHarness({ present: false, preferences: { restore_page: true } });
assert.doesNotThrow(() => missingSaveState.save(), '#saveState 缺失时保存不得抛错');
assert.deepEqual(JSON.parse(missingSaveState.store.get('workspace_preferences')), { restore_page: true });
assert.equal(missingSaveState.timers.length, 1);
assert.doesNotThrow(() => missingSaveState.timers[0].fn(), '#saveState 缺失时延迟恢复状态不得抛错');

const presentSaveState = createSaveHarness({ present: true });
presentSaveState.save();
assert.equal(presentSaveState.stateNode.textContent, 'SAVED');
assert.equal(presentSaveState.timers.length, 1);
assert.equal(presentSaveState.timers[0].ms, 900);
presentSaveState.timers[0].fn();
assert.equal(presentSaveState.stateNode.textContent, 'LOCAL SETTINGS');

console.log('QIN-411 settings workbench visual contracts passed');
