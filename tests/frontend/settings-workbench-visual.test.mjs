import assert from 'node:assert/strict';
import { readAssetManagerAggregate } from './asset-manager-aggregate.mjs';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const read = relativePath => readFileSync(path.join(root, relativePath), 'utf8');
const settings = read('web/pages/settings.html');
const directoryModule = readAssetManagerAggregate();
const directoryCss = read('web/css/pages/directory-settings.css');
const apiHtml = read('web/embeds/api-settings.html');
const apiCss = read('web/css/pages/api-settings.css');
const apiModule = read('web/js/modules/api-settings.js');
const apiI18n = read('web/js/modules/i18n/api-settings.js');
const settingsController = read('web/js/controllers/settings.js');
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
assert.match(apiI18n, /API 平台可从上游读取，CLI 使用其默认模型配置/);
assert.match(apiHtml, /点击上方预设将添加或补全模型并自动保存/);
assert.match(apiHtml, /支持目录拉取的 API 平台可从上游读取，CLI 使用其默认模型配置/);
assert.match(apiModule, /CLI 本机账户/);
assert.match(panelHtml('permissions'), /id="settingsRecoveryCurrentPassword"/);
assert.match(panelHtml('permissions'), /data-permissions-allowed-roots/);
assert.equal((settings.match(/data-permissions-allowed-roots/g) || []).length, 1);
assert.doesNotMatch(panelHtml('permissions'), /QIN-\d+|开发专用|开发说明/);
assert.match(panelHtml('smart-search'), /id="assetVlmPrompt"[^>]*rows="6"/);
assert.match(directoryCss, /\.data-location-summary\s*>\s*div:nth-child\(-n\+3\)[\s\S]*?grid-template-columns:\s*minmax\(96px,\s*120px\) minmax\(0,\s*1fr\)/);
assert.match(directoryCss, /\.data-location-categories-picker input\[type="checkbox"\][\s\S]*?width:\s*18px !important[\s\S]*?accent-color:\s*var\(--gold-primary\)/);
assert.match(directoryCss, /\.data-location-card \.asset-pref-title > button:last-child \{ margin-left: auto/);
assert.match(directoryModule, /QIN-626[\s\S]*暂不可连接 NAS 工作区/);
assert.match(apiCss, /\.api-settings-page:is\(\.show-jimeng,\.show-codex,\.show-gemini-cli\) :is\(#testUrlBtn,#probeAsyncBtn,#fetchModelsBtn,\.image-request-mode-wrap\)/);
assert.match(sharedCss, /min-width:961px\) and \(max-width:1056px\)/);
assert.match(sharedCss, /\.prompt-source-toggle \.hw-slide-toggle[\s\S]*?width:44px[\s\S]*?height:24px/);
assert.match(sharedCss, /html\[data-theme="light"\] \.gw-settings-page #defaultPage[\s\S]*?background:var\(--gw-settings-light-control-background\)/);
assert.match(sharedCss, /html\[data-theme="light"\] \.gw-settings-page #remoteBrowserFallback/);
assert.match(settingsController, /const enabledSettings=readPromptSourceSettings\(\)\.enabled \|\| \{\}/);
assert.match(settingsController, /if\(snapshotState\) snapshotState\.title/);

console.log('QIN-411 settings workbench visual contracts passed');
