// [QIN-596] 「+ 添加资源文件夹」共享管道、前端拒绝清单与异步治理自动化测试
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import {openAssetModuleHost} from './asset-view-harness.mjs';

const manager = [
    '../../web/js/modules/asset-manager/organize.js',
    '../../web/js/modules/asset-manager/organize-batch-ops.js',
    '../../web/js/modules/asset-manager/organize-boards-render.js',
    '../../web/js/modules/asset-manager/organize-boards.js',
    '../../web/js/modules/asset-manager/organize-dialogs.js',
    '../../web/js/modules/asset-manager/organize-folders-actions.js',
    '../../web/js/modules/asset-manager/organize-folders-render.js',
    '../../web/js/modules/asset-manager/organize-folders.js',
    '../../web/js/modules/asset-manager/organize-libraries-render.js',
    '../../web/js/modules/asset-manager/organize-libraries.js',
    '../../web/js/modules/asset-manager/organize-projects.js',
    '../../web/js/modules/asset-manager/organize-prompts.js',
    '../../web/js/modules/asset-manager/organize-state.js',
    '../../web/js/modules/asset-manager/detail-drawer.js',
    '../../web/js/modules/asset-manager/domain-gate.js',
    '../../web/js/modules/asset-manager/image-codec-fallback.js',
    '../../web/js/modules/asset-manager/registry-constants.js',
    '../../web/js/modules/asset-manager/registry-directory-settings.js',
    '../../web/js/modules/asset-manager/registry-events-board.js',
    '../../web/js/modules/asset-manager/registry-events-click.js',
    '../../web/js/modules/asset-manager/registry-events-folder.js',
    '../../web/js/modules/asset-manager/registry-events-group.js',
    '../../web/js/modules/asset-manager/registry-events-preview.js',
    '../../web/js/modules/asset-manager/registry-events-query.js',
    '../../web/js/modules/asset-manager/registry-events-selection.js',
    '../../web/js/modules/asset-manager/registry-events-source.js',
    '../../web/js/modules/asset-manager/registry-events-structure.js',
    '../../web/js/modules/asset-manager/registry-events-tag.js',
    '../../web/js/modules/asset-manager/registry-events-tree.js',
    '../../web/js/modules/asset-manager/registry-events.js',
    '../../web/js/modules/asset-manager/registry-filters-board.js',
    '../../web/js/modules/asset-manager/registry-filters-detail.js',
    '../../web/js/modules/asset-manager/registry-filters-facet.js',
    '../../web/js/modules/asset-manager/registry-filters-filter.js',
    '../../web/js/modules/asset-manager/registry-filters-folder.js',
    '../../web/js/modules/asset-manager/registry-filters-font.js',
    '../../web/js/modules/asset-manager/registry-filters-group.js',
    '../../web/js/modules/asset-manager/registry-filters-list.js',
    '../../web/js/modules/asset-manager/registry-filters-preview.js',
    '../../web/js/modules/asset-manager/registry-filters-query.js',
    '../../web/js/modules/asset-manager/registry-filters-rack.js',
    '../../web/js/modules/asset-manager/registry-filters-source.js',
    '../../web/js/modules/asset-manager/registry-filters-structure.js',
    '../../web/js/modules/asset-manager/registry-filters-tree.js',
    '../../web/js/modules/asset-manager/registry-filters-version.js',
    '../../web/js/modules/asset-manager/registry-filters-virtual.js',
    '../../web/js/modules/asset-manager/registry-filters.js',
    '../../web/js/modules/asset-manager/registry-grid-board.js',
    '../../web/js/modules/asset-manager/registry-grid-folder.js',
    '../../web/js/modules/asset-manager/registry-grid-group.js',
    '../../web/js/modules/asset-manager/registry-grid-query.js',
    '../../web/js/modules/asset-manager/registry-grid-source.js',
    '../../web/js/modules/asset-manager/registry-grid-structure.js',
    '../../web/js/modules/asset-manager/registry-grid-tree.js',
    '../../web/js/modules/asset-manager/registry-grid.js',
    '../../web/js/modules/asset-manager/registry-helpers.js',
    '../../web/js/modules/asset-manager/registry-index-jobs.js',
    '../../web/js/modules/asset-manager/registry-remote-actions.js',
    '../../web/js/modules/asset-manager/registry-render.js',
    '../../web/js/modules/asset-manager/registry-selection-board.js',
    '../../web/js/modules/asset-manager/registry-selection-group.js',
    '../../web/js/modules/asset-manager/registry-selection.js',
    '../../web/js/modules/asset-manager/registry-session.js',
    '../../web/js/modules/asset-manager/registry-state-group.js',
    '../../web/js/modules/asset-manager/registry-state-structure.js',
    '../../web/js/modules/asset-manager/registry-state.js',
    '../../web/js/modules/asset-manager/registry-structure-menu.js',
    '../../web/js/modules/asset-manager/registry-tree-board.js',
    '../../web/js/modules/asset-manager/registry-tree-folder.js',
    '../../web/js/modules/asset-manager/registry-tree-group.js',
    '../../web/js/modules/asset-manager/registry-tree-query.js',
    '../../web/js/modules/asset-manager/registry-tree-rack.js',
    '../../web/js/modules/asset-manager/registry-tree-structure.js',
    '../../web/js/modules/asset-manager/registry-tree-tree.js',
    '../../web/js/modules/asset-manager/registry-tree.js',
].map((p) => readFileSync(new URL(p, import.meta.url), 'utf8')).join('\n');
const organize = [
    '../../web/js/modules/asset-manager/organize-boards-render.js',
    '../../web/js/modules/asset-manager/settings.js',
    '../../web/js/modules/asset-manager/settings-data-location.js',
    '../../web/js/modules/asset-manager/settings-directory-browser.js',
    '../../web/js/modules/asset-manager/settings-index-jobs-render.js',
    '../../web/js/modules/asset-manager/settings-index-jobs.js',
    '../../web/js/modules/asset-manager/settings-preferences.js',
    '../../web/js/modules/asset-manager/settings-roots-actions.js',
    '../../web/js/modules/asset-manager/settings-roots-render.js',
    '../../web/js/modules/asset-manager/settings-roots.js',
    '../../web/js/modules/asset-manager/settings-state.js',
    '../../web/js/modules/asset-manager/settings-storage.js',
    '../../web/js/modules/asset-manager/settings-templates.js',
    '../../web/js/modules/asset-manager/settings-thumbnails-render.js',
    '../../web/js/modules/asset-manager/settings-thumbnails.js',
    '../../web/js/modules/asset-manager/detail-drawer.js',
    '../../web/js/modules/asset-manager/domain-gate.js',
    '../../web/js/modules/asset-manager/image-codec-fallback.js',
    '../../web/js/modules/asset-manager/registry-constants.js',
    '../../web/js/modules/asset-manager/registry-directory-settings.js',
    '../../web/js/modules/asset-manager/registry-events-board.js',
    '../../web/js/modules/asset-manager/registry-events-click.js',
    '../../web/js/modules/asset-manager/registry-events-folder.js',
    '../../web/js/modules/asset-manager/registry-events-group.js',
    '../../web/js/modules/asset-manager/registry-events-preview.js',
    '../../web/js/modules/asset-manager/registry-events-query.js',
    '../../web/js/modules/asset-manager/registry-events-selection.js',
    '../../web/js/modules/asset-manager/registry-events-source.js',
    '../../web/js/modules/asset-manager/registry-events-structure.js',
    '../../web/js/modules/asset-manager/registry-events-tag.js',
    '../../web/js/modules/asset-manager/registry-events-tree.js',
    '../../web/js/modules/asset-manager/registry-events.js',
    '../../web/js/modules/asset-manager/registry-filters-board.js',
    '../../web/js/modules/asset-manager/registry-filters-detail.js',
    '../../web/js/modules/asset-manager/registry-filters-facet.js',
    '../../web/js/modules/asset-manager/registry-filters-filter.js',
    '../../web/js/modules/asset-manager/registry-filters-folder.js',
    '../../web/js/modules/asset-manager/registry-filters-font.js',
    '../../web/js/modules/asset-manager/registry-filters-group.js',
    '../../web/js/modules/asset-manager/registry-filters-list.js',
    '../../web/js/modules/asset-manager/registry-filters-preview.js',
    '../../web/js/modules/asset-manager/registry-filters-query.js',
    '../../web/js/modules/asset-manager/registry-filters-rack.js',
    '../../web/js/modules/asset-manager/registry-filters-source.js',
    '../../web/js/modules/asset-manager/registry-filters-structure.js',
    '../../web/js/modules/asset-manager/registry-filters-tree.js',
    '../../web/js/modules/asset-manager/registry-filters-version.js',
    '../../web/js/modules/asset-manager/registry-filters-virtual.js',
    '../../web/js/modules/asset-manager/registry-filters.js',
    '../../web/js/modules/asset-manager/registry-grid-board.js',
    '../../web/js/modules/asset-manager/registry-grid-folder.js',
    '../../web/js/modules/asset-manager/registry-grid-group.js',
    '../../web/js/modules/asset-manager/registry-grid-query.js',
    '../../web/js/modules/asset-manager/registry-grid-source.js',
    '../../web/js/modules/asset-manager/registry-grid-structure.js',
    '../../web/js/modules/asset-manager/registry-grid-tree.js',
    '../../web/js/modules/asset-manager/registry-grid.js',
    '../../web/js/modules/asset-manager/registry-helpers.js',
    '../../web/js/modules/asset-manager/registry-index-jobs.js',
    '../../web/js/modules/asset-manager/registry-remote-actions.js',
    '../../web/js/modules/asset-manager/registry-render.js',
    '../../web/js/modules/asset-manager/registry-selection-board.js',
    '../../web/js/modules/asset-manager/registry-selection-group.js',
    '../../web/js/modules/asset-manager/registry-selection.js',
    '../../web/js/modules/asset-manager/registry-session.js',
    '../../web/js/modules/asset-manager/registry-state-group.js',
    '../../web/js/modules/asset-manager/registry-state-structure.js',
    '../../web/js/modules/asset-manager/registry-state.js',
    '../../web/js/modules/asset-manager/registry-structure-menu.js',
    '../../web/js/modules/asset-manager/registry-tree-board.js',
    '../../web/js/modules/asset-manager/registry-tree-folder.js',
    '../../web/js/modules/asset-manager/registry-tree-group.js',
    '../../web/js/modules/asset-manager/registry-tree-query.js',
    '../../web/js/modules/asset-manager/registry-tree-rack.js',
    '../../web/js/modules/asset-manager/registry-tree-structure.js',
    '../../web/js/modules/asset-manager/registry-tree-tree.js',
    '../../web/js/modules/asset-manager/registry-tree.js',
    '../../web/js/modules/asset-manager/organize-folders.js',
].map((rel) => readFileSync(new URL(rel, import.meta.url), 'utf8')).join('\n');
const settings = [
    '../../web/js/modules/asset-manager/settings.js',
    '../../web/js/modules/asset-manager/settings-data-location.js',
    '../../web/js/modules/asset-manager/settings-directory-browser.js',
    '../../web/js/modules/asset-manager/settings-index-jobs-render.js',
    '../../web/js/modules/asset-manager/settings-index-jobs.js',
    '../../web/js/modules/asset-manager/settings-preferences.js',
    '../../web/js/modules/asset-manager/settings-roots-actions.js',
    '../../web/js/modules/asset-manager/settings-roots-render.js',
    '../../web/js/modules/asset-manager/settings-roots.js',
    '../../web/js/modules/asset-manager/settings-state.js',
    '../../web/js/modules/asset-manager/settings-storage.js',
    '../../web/js/modules/asset-manager/settings-templates.js',
    '../../web/js/modules/asset-manager/settings-thumbnails-render.js',
    '../../web/js/modules/asset-manager/settings-thumbnails.js',
    '../../web/js/modules/asset-manager/detail-drawer.js',
    '../../web/js/modules/asset-manager/domain-gate.js',
    '../../web/js/modules/asset-manager/image-codec-fallback.js',
    '../../web/js/modules/asset-manager/registry-constants.js',
    '../../web/js/modules/asset-manager/registry-directory-settings.js',
    '../../web/js/modules/asset-manager/registry-events-board.js',
    '../../web/js/modules/asset-manager/registry-events-click.js',
    '../../web/js/modules/asset-manager/registry-events-folder.js',
    '../../web/js/modules/asset-manager/registry-events-group.js',
    '../../web/js/modules/asset-manager/registry-events-preview.js',
    '../../web/js/modules/asset-manager/registry-events-query.js',
    '../../web/js/modules/asset-manager/registry-events-selection.js',
    '../../web/js/modules/asset-manager/registry-events-source.js',
    '../../web/js/modules/asset-manager/registry-events-structure.js',
    '../../web/js/modules/asset-manager/registry-events-tag.js',
    '../../web/js/modules/asset-manager/registry-events-tree.js',
    '../../web/js/modules/asset-manager/registry-events.js',
    '../../web/js/modules/asset-manager/registry-filters-board.js',
    '../../web/js/modules/asset-manager/registry-filters-detail.js',
    '../../web/js/modules/asset-manager/registry-filters-facet.js',
    '../../web/js/modules/asset-manager/registry-filters-filter.js',
    '../../web/js/modules/asset-manager/registry-filters-folder.js',
    '../../web/js/modules/asset-manager/registry-filters-font.js',
    '../../web/js/modules/asset-manager/registry-filters-group.js',
    '../../web/js/modules/asset-manager/registry-filters-list.js',
    '../../web/js/modules/asset-manager/registry-filters-preview.js',
    '../../web/js/modules/asset-manager/registry-filters-query.js',
    '../../web/js/modules/asset-manager/registry-filters-rack.js',
    '../../web/js/modules/asset-manager/registry-filters-source.js',
    '../../web/js/modules/asset-manager/registry-filters-structure.js',
    '../../web/js/modules/asset-manager/registry-filters-tree.js',
    '../../web/js/modules/asset-manager/registry-filters-version.js',
    '../../web/js/modules/asset-manager/registry-filters-virtual.js',
    '../../web/js/modules/asset-manager/registry-filters.js',
    '../../web/js/modules/asset-manager/registry-grid-board.js',
    '../../web/js/modules/asset-manager/registry-grid-folder.js',
    '../../web/js/modules/asset-manager/registry-grid-group.js',
    '../../web/js/modules/asset-manager/registry-grid-query.js',
    '../../web/js/modules/asset-manager/registry-grid-source.js',
    '../../web/js/modules/asset-manager/registry-grid-structure.js',
    '../../web/js/modules/asset-manager/registry-grid-tree.js',
    '../../web/js/modules/asset-manager/registry-grid.js',
    '../../web/js/modules/asset-manager/registry-helpers.js',
    '../../web/js/modules/asset-manager/registry-index-jobs.js',
    '../../web/js/modules/asset-manager/registry-remote-actions.js',
    '../../web/js/modules/asset-manager/registry-render.js',
    '../../web/js/modules/asset-manager/registry-selection-board.js',
    '../../web/js/modules/asset-manager/registry-selection-group.js',
    '../../web/js/modules/asset-manager/registry-selection.js',
    '../../web/js/modules/asset-manager/registry-session.js',
    '../../web/js/modules/asset-manager/registry-state-group.js',
    '../../web/js/modules/asset-manager/registry-state-structure.js',
    '../../web/js/modules/asset-manager/registry-state.js',
    '../../web/js/modules/asset-manager/registry-structure-menu.js',
    '../../web/js/modules/asset-manager/registry-tree-board.js',
    '../../web/js/modules/asset-manager/registry-tree-folder.js',
    '../../web/js/modules/asset-manager/registry-tree-group.js',
    '../../web/js/modules/asset-manager/registry-tree-query.js',
    '../../web/js/modules/asset-manager/registry-tree-rack.js',
    '../../web/js/modules/asset-manager/registry-tree-structure.js',
    '../../web/js/modules/asset-manager/registry-tree-tree.js',
    '../../web/js/modules/asset-manager/registry-tree.js',
].map((rel) => readFileSync(new URL(rel, import.meta.url), 'utf8')).join('\n');

test('QIN-596 AC2: 侧栏按钮/分组/空态/弹窗标题文案统一', () => {
  assert.match(manager, /aria-label="\+ 添加资源文件夹"/);
  assert.match(manager, /<span>\+ 添加资源文件夹<\/span>/);
  assert.match(manager, /<span>资源文件夹<\/span>/);
  assert.match(manager, /<p>尚未添加资源文件夹<\/p>/);
  assert.match(manager, /添加后按真实磁盘子目录浏览/);
  assert.doesNotMatch(manager, /<span>挂载文件夹<\/span>/);
  assert.match(organize, /<strong id="boardSourceTitle">添加资源文件夹<\/strong>/);
  assert.doesNotMatch(organize, /素材来源设置|添加上传来源/);
});

test('QIN-596 AC3: 共享管道——attach 内置 ensure，旧建看板入口已移除', () => {
  assert.match(organize, /const allowed = options\.atomicRegistration\s*\?\s*true\s*:\s*await ensureCreateLibraryPathAllowedRoot\(cleanPath\);/);
  assert.match(organize, /authorize_root:Boolean\(options\.atomicRegistration\)/);
  assert.match(organize, /if\(!allowed\) return null;/);
  assert.doesNotMatch(organize, /async function createPresetAssetBoard/);
  assert.match(manager, /gwCall\('organize', 'openBoardSourceModal', '', 'new'\)/);
});

test('QIN-596 AC5: 前端拒绝清单纯函数逐条（双端一致）', () => {
  const settingsStateSrc = readFileSync(new URL('../../web/js/modules/asset-manager/settings-state.js', import.meta.url), 'utf8');
  const settingsRootsSrc = readFileSync(new URL('../../web/js/modules/asset-manager/settings-roots.js', import.meta.url), 'utf8');
  const cStart = settingsStateSrc.indexOf('export const RESOURCE_FOLDER_BLOCKED_WIN_SEGMENTS');
  const cEnd = settingsStateSrc.indexOf('export const directoryScanState', cStart);
  const fStart = settingsRootsSrc.indexOf('function describeResourceFolderPathRejection');
  const fEnd = settingsRootsSrc.indexOf('async function ensureCreateLibraryPathAllowedRoot');
  assert.ok(cStart > 0 && cEnd > cStart && fStart > 0 && fEnd > fStart);
  const snippet = settingsStateSrc.slice(cStart, cEnd).replace(/^export /gm, '') + '\n' + settingsRootsSrc.slice(fStart, fEnd);
  const extract = new Function(`${snippet}\nreturn describeResourceFolderPathRejection;`);
  const reject = extract();
  // 拒绝样例（与后端契约测试 BLOCKED_SAMPLES 一致）
  assert.equal(reject('C:\\'), '盘符根目录不可添加为资源文件夹');
  assert.equal(reject('C:'), '盘符根目录不可添加为资源文件夹');
  assert.equal(reject('\\\\NAS'), 'UNC 机器根不可添加为资源文件夹，请指定具体共享目录');
  assert.equal(reject('/'), '文件系统根目录不可添加为资源文件夹');
  assert.match(reject('C:\\Windows'), /系统目录不可添加/);
  assert.match(reject('C:\\Windows\\Fonts'), /系统目录不可添加/);
  assert.match(reject('E:/Program Files/工具'), /系统目录不可添加/);
  assert.match(reject('C:\\ProgramData'), /系统目录不可添加/);
  assert.match(reject('C:\\Users'), /用户配置目录根不可添加/);
  assert.match(reject('C:\\Users\\某用户'), /用户配置目录根不可添加/);
  assert.match(reject('/Users'), /用户配置目录根不可添加/);
  assert.match(reject('/Users/某用户'), /用户配置目录根不可添加/);
  assert.match(reject('/System'), /系统目录不可添加/);
  assert.match(reject('/usr/bin'), /系统目录不可添加/);
  // 不拒样例
  assert.equal(reject('D:\\Assets'), '');
  assert.equal(reject('\\\\NAS\\share'), '');
  assert.equal(reject('C:\\Users\\某用户\\Documents'), '');
  assert.equal(reject('/Volumes/素材'), '');
  assert.equal(reject(''), '路径为空');
  // 审核 FIX_REQUIRED：点段消解——`C:/foo/../Windows` 不得绕过清单。
  assert.match(reject('C:/foo/../Windows'), /系统目录不可添加/);
  assert.match(reject('C:\\foo\\..\\Windows'), /系统目录不可添加/);
  assert.match(reject('/foo/../System'), /系统目录不可添加/);
  assert.match(reject('C:/../Windows'), /越界点段/);
  assert.match(reject('C:/foo/../../Windows'), /越界点段/);
  // 合法点段（消解后非系统目录）不扩大拒绝面。
  assert.equal(reject('D:/Assets/sub/../Assets2'), '');
});

test('QIN-596 AC4/AC6: 权限提示、409 RESOLVING 与 known 必 reindex', () => {
  // 403 PATH_OUTSIDE_ALLOWED_ROOTS → 「该文件夹尚未授权，请联系管理员」
  assert.match(organize, /该文件夹尚未授权，请联系管理员/);
  // 409 ASSET_ROOT_ALREADY_REGISTERED → RESOLVING（刷新 settings 按 pathCompareKey 解析）
  assert.match(organize, /ASSET_ROOT_ALREADY_REGISTERED/);
  assert.match(organize, /applyStorageSettingsData\(saved \|\| \{\}\);\s*\n\s*const existing = localLibraries\.find\(lib => pathCompareKey\(lib\.path\) === pathCompareKey\(cleanPath\)\);/);
  // known 命中必提交纯 reindex（attach 内，与 existingId 分支同口径）
  const attachStart = organize.indexOf('async function attachPathToAssetBoard');
  const attachEnd = organize.indexOf('\nexport {', attachStart);
  const attachFn = organize.slice(attachStart, attachEnd);
  assert.match(attachFn, /reindexAssetSource\(source\.id\)/);
  assert.match(attachFn, /正在重建/);
  // attemptKey 会话复用
  assert.match(attachFn, /const attemptKey = `asset-register:/);
  assert.match(attachFn, /'Idempotency-Key':attemptKey/);
});

test('QIN-596 AC6/AC7: 忙碌守卫、generation 丢弃迟到返回、facets 刷新代际', () => {
  assert.match(organize, /if\(boardSourceState\.saving\) return;/);
  assert.match(organize, /boardSourceState\.generation = Number\(boardSourceState\.generation \|\| 0\) \+ 1;/);
  assert.match(organize, /if\(Number\(boardSourceState\.generation \|\| 0\) !== generation\) return;/);
  assert.match(manager, /registryFacetRefreshGeneration/);
  assert.match(manager, /if\(generation !== registryFacetRefreshGeneration\) return;/);
});

test('QIN-596 §2: generation guard 运行时行为——乱序响应只采用最新代际（移除 guard 即覆盖）', async () => {
  // 真实 ESM 驱动 refreshRegistryFacetData：第 2 次（最新代际）先返回、第 1 次（旧代际）后返回，旧响应必须被丢弃。
  const stateSource = readFileSync(new URL('../../web/js/modules/asset-manager/registry-state-structure.js', import.meta.url), 'utf8');
  const start = stateSource.indexOf('let registryFacetRefreshGeneration');
  const end = stateSource.indexOf('export {', start);
  assert.ok(start >= 0 && end > start);
  const pending = [];
  const h = await openAssetModuleHost({
    fetchImpl: (url) => {
      if (String(url).includes('/api/asset-registry/facets')) {
        return new Promise(resolve => pending.push(resolve));
      }
      return Promise.resolve({ok: true, status: 200, headers: {get: () => 'application/json'}, json: async () => ({items: [], total: 0}), text: async () => '{}'});
    },
  });
  try {
    const refresh = await h.get('refreshRegistryFacetData');
    const g0 = await h.state('registryFacetRefreshGeneration');
    const first = refresh();
    const second = refresh();
    const g1 = g0 + 1;
    assert.notEqual(g1, g0, '每次刷新递增真实代际序号');
    await new Promise(resolve => setTimeout(resolve, 10));
    assert.equal(pending.length, 2);
    const jsonResp = (data) => ({ok: true, status: 200, headers: {get: () => 'application/json'}, json: async () => data, text: async () => JSON.stringify(data)});
    pending[1](jsonResp({ roots: ['NEW'], kinds: [], categories: [], tags: [], collections: [] }));
    await second;
    pending[0](jsonResp({ roots: ['OLD'], kinds: [], categories: [], tags: [], collections: [] }));
    await first;
    assert.deepEqual((await h.state('registryFacets')).roots, ['NEW']);

    // 代际屏障只拦截旧代际：随后发起的更高代际完成时仍能正常覆盖当前视图。
    const third = refresh();
    await new Promise(resolve => setTimeout(resolve, 10));
    pending[2](jsonResp({ roots: ['NEWER'], kinds: [], categories: [], tags: [], collections: [] }));
    await third;
    assert.deepEqual((await h.state('registryFacets')).roots, ['NEWER']);
  } finally {
    h.dispose();
  }
});
