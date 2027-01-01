import {openAssetModuleHost} from './asset-view-harness.mjs';
import {findJsBlockEnd} from './asset-view-harness.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';

const REPO_ROOT = process.cwd();
const assetManagerSource = [
    'web/js/modules/asset-manager/organize.js',
    'web/js/modules/asset-manager/organize-batch-ops.js',
    'web/js/modules/asset-manager/organize-boards-render.js',
    'web/js/modules/asset-manager/organize-boards.js',
    'web/js/modules/asset-manager/organize-dialogs.js',
    'web/js/modules/asset-manager/organize-folders-actions.js',
    'web/js/modules/asset-manager/organize-folders-render.js',
    'web/js/modules/asset-manager/organize-folders.js',
    'web/js/modules/asset-manager/organize-libraries-render.js',
    'web/js/modules/asset-manager/organize-libraries.js',
    'web/js/modules/asset-manager/organize-projects.js',
    'web/js/modules/asset-manager/organize-prompts.js',
    'web/js/modules/asset-manager/organize-state.js',
    'web/js/modules/asset-manager/detail-drawer.js',
    'web/js/modules/asset-manager/domain-gate.js',
    'web/js/modules/asset-manager/image-codec-fallback.js',
    'web/js/modules/asset-manager/registry-constants.js',
    'web/js/modules/asset-manager/registry-directory-settings.js',
    'web/js/modules/asset-manager/registry-events-board.js',
    'web/js/modules/asset-manager/registry-events-click.js',
    'web/js/modules/asset-manager/registry-events-folder.js',
    'web/js/modules/asset-manager/registry-events-group.js',
    'web/js/modules/asset-manager/registry-events-preview.js',
    'web/js/modules/asset-manager/registry-events-query.js',
    'web/js/modules/asset-manager/registry-events-selection.js',
    'web/js/modules/asset-manager/registry-events-source.js',
    'web/js/modules/asset-manager/registry-events-structure.js',
    'web/js/modules/asset-manager/registry-events-tag.js',
    'web/js/modules/asset-manager/registry-events-tree.js',
    'web/js/modules/asset-manager/registry-events.js',
    'web/js/modules/asset-manager/registry-filters-board.js',
    'web/js/modules/asset-manager/registry-filters-detail.js',
    'web/js/modules/asset-manager/registry-filters-facet.js',
    'web/js/modules/asset-manager/registry-filters-filter.js',
    'web/js/modules/asset-manager/registry-filters-folder.js',
    'web/js/modules/asset-manager/registry-filters-font.js',
    'web/js/modules/asset-manager/registry-filters-group.js',
    'web/js/modules/asset-manager/registry-filters-list.js',
    'web/js/modules/asset-manager/registry-filters-preview.js',
    'web/js/modules/asset-manager/registry-filters-query.js',
    'web/js/modules/asset-manager/registry-filters-rack.js',
    'web/js/modules/asset-manager/registry-filters-source.js',
    'web/js/modules/asset-manager/registry-filters-structure.js',
    'web/js/modules/asset-manager/registry-filters-tree.js',
    'web/js/modules/asset-manager/registry-filters-version.js',
    'web/js/modules/asset-manager/registry-filters-virtual.js',
    'web/js/modules/asset-manager/registry-filters.js',
    'web/js/modules/asset-manager/registry-grid-board.js',
    'web/js/modules/asset-manager/registry-grid-folder.js',
    'web/js/modules/asset-manager/registry-grid-group.js',
    'web/js/modules/asset-manager/registry-grid-query.js',
    'web/js/modules/asset-manager/registry-grid-source.js',
    'web/js/modules/asset-manager/registry-grid-structure.js',
    'web/js/modules/asset-manager/registry-grid-tree.js',
    'web/js/modules/asset-manager/registry-grid.js',
    'web/js/modules/asset-manager/registry-helpers.js',
    'web/js/modules/asset-manager/registry-index-jobs.js',
    'web/js/modules/asset-manager/registry-remote-actions.js',
    'web/js/modules/asset-manager/registry-render.js',
    'web/js/modules/asset-manager/registry-selection-board.js',
    'web/js/modules/asset-manager/registry-selection-group.js',
    'web/js/modules/asset-manager/registry-selection.js',
    'web/js/modules/asset-manager/registry-session.js',
    'web/js/modules/asset-manager/registry-state-group.js',
    'web/js/modules/asset-manager/registry-state-structure.js',
    'web/js/modules/asset-manager/registry-state.js',
    'web/js/modules/asset-manager/registry-structure-menu.js',
    'web/js/modules/asset-manager/registry-tree-board.js',
    'web/js/modules/asset-manager/registry-tree-folder.js',
    'web/js/modules/asset-manager/registry-tree-group.js',
    'web/js/modules/asset-manager/registry-tree-query.js',
    'web/js/modules/asset-manager/registry-tree-rack.js',
    'web/js/modules/asset-manager/registry-tree-structure.js',
    'web/js/modules/asset-manager/registry-tree-tree.js',
    'web/js/modules/asset-manager/registry-tree.js',
].map((p) => fs.readFileSync(path.join(REPO_ROOT, p), 'utf8')).join('\n');
const organizeSource = [
    'web/js/modules/asset-manager/organize.js',
    'web/js/modules/asset-manager/organize-batch-ops.js',
    'web/js/modules/asset-manager/organize-boards-render.js',
    'web/js/modules/asset-manager/organize-boards.js',
    'web/js/modules/asset-manager/organize-dialogs.js',
    'web/js/modules/asset-manager/organize-folders-actions.js',
    'web/js/modules/asset-manager/organize-folders-render.js',
    'web/js/modules/asset-manager/organize-folders.js',
    'web/js/modules/asset-manager/organize-libraries-render.js',
    'web/js/modules/asset-manager/organize-libraries.js',
    'web/js/modules/asset-manager/organize-projects.js',
    'web/js/modules/asset-manager/organize-prompts.js',
    'web/js/modules/asset-manager/organize-state.js',
    'web/js/modules/asset-manager/detail-drawer.js',
    'web/js/modules/asset-manager/domain-gate.js',
    'web/js/modules/asset-manager/image-codec-fallback.js',
    'web/js/modules/asset-manager/registry-constants.js',
    'web/js/modules/asset-manager/registry-directory-settings.js',
    'web/js/modules/asset-manager/registry-events-board.js',
    'web/js/modules/asset-manager/registry-events-click.js',
    'web/js/modules/asset-manager/registry-events-folder.js',
    'web/js/modules/asset-manager/registry-events-group.js',
    'web/js/modules/asset-manager/registry-events-preview.js',
    'web/js/modules/asset-manager/registry-events-query.js',
    'web/js/modules/asset-manager/registry-events-selection.js',
    'web/js/modules/asset-manager/registry-events-source.js',
    'web/js/modules/asset-manager/registry-events-structure.js',
    'web/js/modules/asset-manager/registry-events-tag.js',
    'web/js/modules/asset-manager/registry-events-tree.js',
    'web/js/modules/asset-manager/registry-events.js',
    'web/js/modules/asset-manager/registry-filters-board.js',
    'web/js/modules/asset-manager/registry-filters-detail.js',
    'web/js/modules/asset-manager/registry-filters-facet.js',
    'web/js/modules/asset-manager/registry-filters-filter.js',
    'web/js/modules/asset-manager/registry-filters-folder.js',
    'web/js/modules/asset-manager/registry-filters-font.js',
    'web/js/modules/asset-manager/registry-filters-group.js',
    'web/js/modules/asset-manager/registry-filters-list.js',
    'web/js/modules/asset-manager/registry-filters-preview.js',
    'web/js/modules/asset-manager/registry-filters-query.js',
    'web/js/modules/asset-manager/registry-filters-rack.js',
    'web/js/modules/asset-manager/registry-filters-source.js',
    'web/js/modules/asset-manager/registry-filters-structure.js',
    'web/js/modules/asset-manager/registry-filters-tree.js',
    'web/js/modules/asset-manager/registry-filters-version.js',
    'web/js/modules/asset-manager/registry-filters-virtual.js',
    'web/js/modules/asset-manager/registry-filters.js',
    'web/js/modules/asset-manager/registry-grid-board.js',
    'web/js/modules/asset-manager/registry-grid-folder.js',
    'web/js/modules/asset-manager/registry-grid-group.js',
    'web/js/modules/asset-manager/registry-grid-query.js',
    'web/js/modules/asset-manager/registry-grid-source.js',
    'web/js/modules/asset-manager/registry-grid-structure.js',
    'web/js/modules/asset-manager/registry-grid-tree.js',
    'web/js/modules/asset-manager/registry-grid.js',
    'web/js/modules/asset-manager/registry-helpers.js',
    'web/js/modules/asset-manager/registry-index-jobs.js',
    'web/js/modules/asset-manager/registry-remote-actions.js',
    'web/js/modules/asset-manager/registry-render.js',
    'web/js/modules/asset-manager/registry-selection-board.js',
    'web/js/modules/asset-manager/registry-selection-group.js',
    'web/js/modules/asset-manager/registry-selection.js',
    'web/js/modules/asset-manager/registry-session.js',
    'web/js/modules/asset-manager/registry-state-group.js',
    'web/js/modules/asset-manager/registry-state-structure.js',
    'web/js/modules/asset-manager/registry-state.js',
    'web/js/modules/asset-manager/registry-structure-menu.js',
    'web/js/modules/asset-manager/registry-tree-board.js',
    'web/js/modules/asset-manager/registry-tree-folder.js',
    'web/js/modules/asset-manager/registry-tree-group.js',
    'web/js/modules/asset-manager/registry-tree-query.js',
    'web/js/modules/asset-manager/registry-tree-rack.js',
    'web/js/modules/asset-manager/registry-tree-structure.js',
    'web/js/modules/asset-manager/registry-tree-tree.js',
    'web/js/modules/asset-manager/registry-tree.js',
].map((rel) => fs.readFileSync(path.join(REPO_ROOT, rel), 'utf8')).join('\n');
const controllerSource = fs.readFileSync(path.join(REPO_ROOT, 'web/js/controllers/assets-controller.js'), 'utf8');

function deferred() {
  let resolve;
  let reject;
  const promise = new Promise((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

function extractFunction(source, signature, nextSignature) {
  const start = source.indexOf(signature);
  assert.ok(start >= 0, `未找到函数签名: ${signature}`);
  let end = start >= 0 ? findJsBlockEnd(source, start) : -1;
  if (!(end > start)) end = source.indexOf(nextSignature, start + signature.length);
  assert.ok(end > start, `未找到结束标记: ${nextSignature}`);
  return source.slice(start, end);
}
const leafHelperSource = extractFunction(
  assetManagerSource,
  'function boardSourceLeafFolderName(pathValue){',
  '',
) + '\n' + extractFunction(
  assetManagerSource,
  'function isDefaultBoardSourceName(',
  '',
);
const { boardSourceLeafFolderName, isDefaultBoardSourceName } = new Function(
  `${leafHelperSource}\nreturn { boardSourceLeafFolderName, isDefaultBoardSourceName };`,
)();

test('AC2 路径末段提取与默认占位判定兼容 Windows/POSIX 与盘符根路径', () => {
  assert.equal(boardSourceLeafFolderName('<local-root>/Input'), 'Input');
  assert.equal(boardSourceLeafFolderName('<local-root>/Input/'), 'Input');
  assert.equal(boardSourceLeafFolderName('<drive>\\Projects\\Shots\\'), 'Shots');
  assert.equal(boardSourceLeafFolderName('D:\\'), '');
  assert.equal(boardSourceLeafFolderName('D:'), '');
  assert.equal(isDefaultBoardSourceName(''), true);
  assert.equal(isDefaultBoardSourceName('用户素材'), true);
  assert.equal(isDefaultBoardSourceName('上传素材'), true);
  assert.equal(isDefaultBoardSourceName('自定义素材库'), false);
});

test('AC1/AC2 选夹校验后不自动提交且自动匹配末段文件夹名，保留手动修改能力', async () => {
  const srcText = assetManagerSource;
  const pickBlockStart = srcText.indexOf("if(target.closest?.('[data-board-source-pick]')){");
  const pickBlockEnd = findJsBlockEnd(srcText, pickBlockStart);
  assert.ok(pickBlockStart >= 0 && pickBlockEnd > pickBlockStart);
  const pickBlock = srcText.slice(pickBlockStart, pickBlockEnd);

  assert.doesNotMatch(pickBlock, /confirmBoardSource/);
  assert.match(pickBlock, /boardSourceState\.pickedValidatedPath\s*=\s*finalPath/);

  let currentPick = {path: '/mnt/nas/Input/', validateDelayMs: 0, preClose: false};
  const h = await openAssetModuleHost({
    fetchImpl: async (url) => {
      const u = String(url);
      const json = data => ({ok: true, status: 200, headers: {get: () => 'application/json'}, json: async () => data, text: async () => JSON.stringify(data)});
      if (u.includes('/api/settings/directories/pick-native')) {
        return json({status: 'selected', path: currentPick.path});
      }
      if (u.includes('/api/storage-settings/browse')) {
        if (currentPick.validateDelayMs > 0) await new Promise(r => setTimeout(r, currentPick.validateDelayMs));
        if (currentPick.preClose && h.domainGateOrganizeApi) h.domainGateOrganizeApi.closeBoardSourceModal();
        const q = decodeURIComponent((u.split('path=')[1] || '').split('&')[0]);
        return json({path: q, items: []});
      }
      return json({ok: true, items: [], assets: [], total: 0, libraries: [], roots: []});
    },
  });
  let confirmCalls = 0;
  let renderCalls = 0;
  try {
    await h.openGate();
    const orgApi = await h.domainApi('organize');
    await h.domainApi('settings');
    h.domainGateOrganizeApi = orgApi;
    const origConfirm = orgApi.confirmBoardSource;
    const origRender = orgApi.renderBoardSourceModal;
    orgApi.confirmBoardSource = (...args) => { confirmCalls += 1; return typeof origConfirm === 'function' ? origConfirm(...args) : undefined; };
    orgApi.renderBoardSourceModal = (...args) => { renderCalls += 1; return typeof origRender === 'function' ? origRender(...args) : undefined; };
    const boardSourceState = await h.state('boardSourceState');
    const handleBoardClicks = await h.get('handleBoardClicks');
    assert.ok(typeof handleBoardClicks === 'function');

    const runPick = async (selectedPath, { validateDelayMs = 0, preClose = false } = {}) => {
      currentPick = {path: selectedPath, validateDelayMs, preClose};
      const target = { closest: sel => (sel === '[data-board-source-pick]' ? {} : null) };
      await handleBoardClicks({target}, target);
    };

    Object.assign(boardSourceState, {open:true, generation:0, abortController:null, error:'', picking:false, validating:false, saving:false, existingId:'', name:'用户素材', nameCustom:false, pickedValidatedPath:'', path:''});
    confirmCalls = 0; renderCalls = 0;
    await runPick('/mnt/nas/Input/');
    assert.equal(confirmCalls, 0);
    assert.equal(boardSourceState.picking, false);
    assert.equal(boardSourceState.validating, false);
    assert.equal(boardSourceState.path, '/mnt/nas/Input/');
    assert.equal(boardSourceState.pickedValidatedPath, '/mnt/nas/Input/');
    assert.equal(boardSourceState.name, 'Input');
    assert.ok(renderCalls > 0);

    boardSourceState.name = '我的专属素材';
    boardSourceState.nameCustom = true;
    await runPick('/mnt/nas/Output');
    assert.equal(confirmCalls, 0);
    assert.equal(boardSourceState.path, '/mnt/nas/Output');
    assert.equal(boardSourceState.name, '我的专属素材');

    const delayedStateBefore = { ...boardSourceState };
    confirmCalls = 0;
    await runPick('/mnt/nas/Delayed', { validateDelayMs: 30, preClose: true });
    assert.equal(boardSourceState.name, delayedStateBefore.name);
    assert.equal(confirmCalls, 0);
  } finally {
    h.dispose();
  }
});
test('AC4 removeResourceFolderViewState 同步清理 localLibraries 与 allowedRoots 并立即推送左栏快照', () => {
  const fnSource = extractFunction(
    organizeSource,
    'function removeResourceFolderViewState(rootTarget, identity){',
    '\nfunction acceptedAssetIndexJobId(',
  );
  const syncLibsSource = extractFunction(
    organizeSource,
    'function syncRemovedResourceFolderLibraries(ids){',
    '\nexport {',
  );

  let currentLibraries = [
    { id: 'root_1', name: 'Input', path: '/data/Input' },
    { id: 'root_2', name: 'Keep', path: '/data/Keep' },
  ];
  const storageSettingsState = {
    localLibraries: currentLibraries.slice(),
  };
  const assetAllowedRootPaths = new Map([
    ['root_1', '/data/Input'],
    ['root_2', '/data/Keep'],
  ]);
  const registryFacets = {
    roots: [
      { id: 'root_1', aliases: ['alias_1'] },
      { id: 'root_2', aliases: [] },
    ],
  };
  const registryStatus = {
    overview: {
      roots: [{ id: 'root_1' }, { id: 'root_2' }],
    },
  };
  let registryAssets = [
    { id: 'a1', storage_root_id: 'root_1' },
    { id: 'a2', storage_root_id: 'root_2' },
  ];
  const assetTreeExpanded = new Set(['mine:root:root_1', 'mine:root:root_1::__root__', 'mine:root:root_2']);
  let selectedKey = 'mine:root:root_1';
  let activeTab = 'source_library_alias_1';
  const callOrder = [];

  const fn = new Function(
    'registryAssetsQueryCache',
    'registryFacets',
    'registryAssets',
    'setRegistryAssets',
    'registryStatus',
    'localLibraries',
    'setLocalLibraries',
    'storageSettingsState',
    'assetAllowedRootPaths',
    'assetTreeExpanded',
    'assetTreeSelectedKey',
    'setAssetTreeSelectedKey',
    'activeTab',
    'setActiveTab',
    'directorySettingsPage',
    'permissionsSettingsPage',
    'refreshRegistryFacetData',
    'refreshRegistryAssets',
    'render',
    'notifyShellTreeSnapshot',
    `const organizeState = { resourceFolderInternalViewSwitch: false };\n${syncLibsSource}\n${fnSource}\nreturn removeResourceFolderViewState;`,
  );

  let resourceFolderInternalViewSwitch = false;
  const removeFn = fn(
    { clear: () => {} },
    registryFacets,
    registryAssets,
    next => { registryAssets = next; },
    registryStatus,
    currentLibraries,
    next => { currentLibraries = next; },
    storageSettingsState,
    assetAllowedRootPaths,
    assetTreeExpanded,
    selectedKey,
    next => { selectedKey = next; },
    activeTab,
    next => { activeTab = next; },
    true,
    false,
    async () => {},
    async () => {},
    () => { callOrder.push('render'); },
    () => { callOrder.push(`snapshot:${currentLibraries.map(l => l.id).join(',')}`); },
  );

  removeFn(
    { key: 'mine:root:root_1', rootId: 'root_1' },
    { allowedRootId: 'root_1', sourceId: 'alias_1' },
  );

  assert.deepEqual(currentLibraries.map(l => l.id), ['root_2']);
  assert.deepEqual(storageSettingsState.localLibraries.map(l => l.id), ['root_2']);
  assert.equal(assetAllowedRootPaths.has('root_1'), false);
  assert.equal(assetAllowedRootPaths.has('root_2'), true);
  assert.deepEqual(registryAssets.map(a => a.id), ['a2']);
  assert.equal(activeTab, 'registry');
  assert.equal(selectedKey, '');
  assert.deepEqual(callOrder, ['render', 'snapshot:root_2']);
});

test('AC3 左栏树容器与节点统一阻止浏览器原生右键菜单，仅可整理节点唤起黑金菜单并带选中态', () => {
  assert.match(controllerSource, /boundCategories\.addEventListener\('contextmenu',\s*categoriesContextMenuHandler\)/);
  assert.match(controllerSource, /categoriesContextMenuHandler\s*=\s*\(e\)\s*=>\s*\{\s*e\.preventDefault\(\);\s*\}/);
  assert.match(controllerSource, /button\.addEventListener\('contextmenu',\s*\(e\)\s*=>\s*\{\s*e\.preventDefault\(\);\s*e\.stopPropagation\(\);\s*if\s*\(organizeBridge\(\)\?\.canOrganize\(row\.key\)\)/);
  assert.match(controllerSource, /classList\.add\('is-context-open'\)/);
  assert.match(controllerSource, /classList\.remove\('is-context-open'\)/);
  assert.match(controllerSource, /Math\.max\(8,\s*Math\.min\(clientX,\s*window\.innerWidth\s*-\s*230\)\)/);
});
