import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

// QIN-475（GitHub #450）：目录卡片间距、API 列表底色和设置页标题行操作。
const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const read = relativePath => readFileSync(path.join(root, relativePath), 'utf8');
const directoryCss = read('web/css/pages/directory-settings.css');
const apiCss = read('web/css/pages/api-settings.css');
const apiModule = read('web/js/modules/api-settings.js');
const assetManager = ['../../web/js/modules/asset-manager/settings.js', '../../web/js/modules/asset-manager/settings-data-location.js', '../../web/js/modules/asset-manager/settings-directory-browser.js', '../../web/js/modules/asset-manager/settings-index-jobs-render.js', '../../web/js/modules/asset-manager/settings-index-jobs.js', '../../web/js/modules/asset-manager/settings-preferences.js', '../../web/js/modules/asset-manager/settings-roots-actions.js', '../../web/js/modules/asset-manager/settings-roots-render.js', '../../web/js/modules/asset-manager/settings-roots.js', '../../web/js/modules/asset-manager/settings-state.js', '../../web/js/modules/asset-manager/settings-storage.js', '../../web/js/modules/asset-manager/settings-templates.js', '../../web/js/modules/asset-manager/settings-thumbnails-render.js', '../../web/js/modules/asset-manager/settings-thumbnails.js'].map((rel) => readFileSync(new URL(rel, import.meta.url), 'utf8')).join('\n');

// 1. 目录设置保留两列独立堆叠；每列卡间固定 12px，窄屏折为一列；左列数据位置，右列项目工作区→缓存目录→工作区（QIN-649）。
assert.match(directoryCss, /\.directory-cards-grid\s*\{[\s\S]*?display:\s*grid[\s\S]*?grid-template-columns:\s*repeat\(2,\s*minmax\(0,\s*1fr\)\)/);
assert.match(directoryCss, /\.directory-cards-column\s*\{[^}]*display:\s*flex[^}]*flex-direction:\s*column[^}]*gap:\s*12px/s);
assert.match(directoryCss, /\.directory-cards-column\s*>\s*\.asset-pref-section\s*\{[^}]*margin:\s*0[^}]*min-width:\s*0/s);
assert.match(directoryCss, /@media\s*\(max-width:\s*700px\)[\s\S]*?\.directory-cards-grid\s*\{[^}]*grid-template-columns:\s*minmax\(0,\s*1fr\)/);
assert.match(assetManager, /class="directory-cards-column directory-cards-column--left"[\s\S]*renderDataLocationCard\(\)[\s\S]*class="directory-cards-column directory-cards-column--right"[\s\S]*renderProjectWorkspaceSettingsBody\(\)[\s\S]*renderAssetThumbnailCacheDirectoryBody\(\)[\s\S]*renderWorkspaceSettingsBody\(\)/);
assert.doesNotMatch(assetManager, /data-board-directories-settings[\s\S]*<span>客户端与默认目录<\/span>/);
assert.doesNotMatch(assetManager, /<span>上传与生成(目录)?<\/span>/);
// QIN-719：资源文件夹挂载列表、扫描入口与定时扫描收口回目录设置右栏顶部；右栏仍保留项目工作区→缓存目录→工作区顺序。
assert.match(assetManager, /class="directory-cards-column directory-cards-column--right"[\s\S]*?renderAllowedRootsSettings\(\)/);
assert.match(assetManager, /class="directory-cards-column directory-cards-column--right"[\s\S]*?renderDirectoryScanSettings\(\)[\s\S]*?renderDirectoryScheduleSettings\(\)[\s\S]*?renderProjectWorkspaceSettingsBody\(\)[\s\S]*?renderAssetThumbnailCacheDirectoryBody\(\)[\s\S]*?renderWorkspaceSettingsBody\(\)/);
assert.doesNotMatch(assetManager, /<span>回收站目录<\/span>/);

// 2. 仅设置页嵌入态改用设置卡片黑底，并隐藏重复的 iframe 详情头。
assert.match(apiCss, /\.workspace-embedded\.settings-host\s+\.api-settings-page\s+\.sidebar\s*\{[^}]*background:\s*var\(--gw-settings-card-background\)/s);
assert.match(apiCss, /\.workspace-embedded\.settings-host\s+\.api-settings-page\s+\.content-head\s*\{[^}]*display:\s*none/s);

// 3. 同源设置页宿主把原删除/保存按钮移到外层标题栏，并继续调用原动作。
assert.match(apiModule, /function mountSettingsApiToolbar\(\)[\s\S]*?endsWith\('\/pages\/settings\.html'\)[\s\S]*?hostActions\.appendChild\(toolbar\)/);
assert.match(apiModule, /\[deleteButton, 'delete', deleteProvider\]/);
assert.match(apiModule, /\[saveButton, 'save', saveProviders\]/);
assert.match(apiModule, /button\.addEventListener\('click', async \(\) => \{[\s\S]*?await action\(\)/);

console.log('QIN-475 settings UI polish contracts passed');
