import test, {after} from 'node:test';
import {findJsBlockEnd, openAssetModuleHost} from './asset-view-harness.mjs';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';

const root = process.cwd();

let mtHostPromise = null;
function getMtHost() {
  if (!mtHostPromise) mtHostPromise = openAssetModuleHost({
    fetchImpl: async () => ({ok: true, status: 200, headers: {get: () => 'application/json'}, json: async () => ({items: [], assets: [], roots: [], kinds: []}), text: async () => '{}'}),
  });
  return mtHostPromise;
}
after(async () => { if (mtHostPromise) (await mtHostPromise).dispose(); });
const manager = [
    'web/js/modules/asset-manager/settings.js',
    'web/js/modules/asset-manager/settings-data-location.js',
    'web/js/modules/asset-manager/settings-directory-browser.js',
    'web/js/modules/asset-manager/settings-index-jobs-render.js',
    'web/js/modules/asset-manager/settings-index-jobs.js',
    'web/js/modules/asset-manager/settings-preferences.js',
    'web/js/modules/asset-manager/settings-roots-actions.js',
    'web/js/modules/asset-manager/settings-roots-render.js',
    'web/js/modules/asset-manager/settings-roots.js',
    'web/js/modules/asset-manager/settings-state.js',
    'web/js/modules/asset-manager/settings-storage.js',
    'web/js/modules/asset-manager/settings-templates.js',
    'web/js/modules/asset-manager/settings-thumbnails-render.js',
    'web/js/modules/asset-manager/settings-thumbnails.js',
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
].map((p) => fs.readFileSync(path.join(root, p), 'utf8')).join('\n');
const settings = [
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
].map((rel) => fs.readFileSync(path.join(root, rel), 'utf8')).join('\n');
const organize = [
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
].map((rel) => fs.readFileSync(path.join(root, rel), 'utf8')).join('\n');
const controller = fs.readFileSync(path.join(root, 'web/js/controllers/assets-controller.js'), 'utf8');

function extractFunction(source, signature) {
  const start = source.indexOf(signature);
  assert.ok(start >= 0, `missing function: ${signature}`);
  const braceStart = source.indexOf('{', start);
  let depth = 0;
  for (let i = braceStart; i < source.length; i += 1) {
    if (source[i] === '{') depth += 1;
    else if (source[i] === '}') {
      depth -= 1;
      if (depth === 0) return source.slice(start, i + 1);
    }
  }
  throw new Error(`unclosed function: ${signature}`);
}

test('QIN-660 AC1: 选中左侧目录默认展示全部类型并支持叠加类型胶囊双向筛选', async () => {
  const start = manager.indexOf('function registryQueryString(');
  const end = start >= 0 ? findJsBlockEnd(manager, start) : -1;
  assert.ok(start >= 0 && end > start, 'registryQueryString exists');
  const fnSource = manager.slice(start, end);
  const run = async (deps) => {
    const h = await getMtHost();
    for (const [key, value] of Object.entries(deps)) {
      if (key === 'activeTab') {
        const setTab = await h.get('setActiveTab').catch(() => null) || await h.get('setActiveTabValue');
        setTab(value);
      } else {
        await h.setState(key, value);
      }
    }
    return (await h.get('registryQueryString'))();
  };

  const baseDeps = {
    activeTab: 'registry',
    registryKind: '',
    registryStatCategory: '',
    registryNavFolder: { rootId: '', path: '' },
    registryRootId: '',
    registryQuery: '',
    registryCollectionId: '',
    registryRecentDays: 0,
    registryIncludeTags: new Set(),
    registryExcludeTags: new Set(),
    registrySort: 'newest',
    registryProjectFilterId: '',
    boardSourceSelection: {},
    boardFolderSelection: {},
  };

  // 【QIN-791 AC1】未选文件夹的资产总览统一携带 7 类全量可见资产（排除独立 LUT 导航预设）
  const expectedAllVisible = 'image,video,audio,document,model,font,other';
  const overviewParams = new URLSearchParams(await run(baseDeps));
  assert.equal(overviewParams.get('category'), expectedAllVisible);

  // 【QIN-791 AC1】选中文件夹后与全局「全部」同口径，统一携带 7 类全量可见资产
  const folderParams = new URLSearchParams(
    await run({ ...baseDeps, registryNavFolder: { rootId: 'root_a', path: 'output/audio' } }),
  );
  assert.equal(folderParams.get('category'), expectedAllVisible);
  assert.equal(folderParams.get('root_id'), 'root_a');
  assert.equal(folderParams.get('folder_path'), 'output/audio');

  // 叠加顶部类型胶囊实现「目录 + 类型」双向筛选
  const combinedParams = new URLSearchParams(
    await run({ ...baseDeps, registryNavFolder: { rootId: 'root_a', path: 'output/audio' }, registryKind: 'audio' }),
  );
  assert.equal(combinedParams.get('kind'), 'audio');
  assert.equal(combinedParams.get('category'), null);
  assert.equal(combinedParams.get('root_id'), 'root_a');
  assert.equal(combinedParams.get('folder_path'), 'output/audio');
});

test('QIN-660 AC2: 系统目录精确段过滤不误伤含子串的普通目录', () => {
  const fnSource = extractFunction(manager, 'function isSystemExcludedAssetFolderPath(');
  const fn = new Function(
    'thumbnailGeneratorState',
    `${fnSource}; return isSystemExcludedAssetFolderPath;`,
  )({ cacheFolder: 'my-cache-dir' });

  assert.equal(fn('god-recycler'), true);
  assert.equal(fn('sub/god-cache'), true);
  assert.equal(fn('.gods-workbench/tmp'), true);
  assert.equal(fn('my-cache-dir'), true);
  assert.equal(fn('my-god-cache-backup'), false);
  assert.equal(fn('god-recycler-demo'), false);
  assert.equal(fn('audio/sfx'), false);

  assert.match(settings + '\n' + fs.readFileSync(path.join(root, 'web/js/modules/asset-manager/settings-storage.js'), 'utf8'), /excludedDirs\.has\(seg\.toLowerCase\(\)\)/);
});

test('QIN-660 AC3: 纯中间祖先目录递归汇总子孙素材总数（含 aliases 展开与多别名求和）', () => {
  const fnSource = extractFunction(manager, 'function assetRackFolderTotalCount(');
  const run = new Function(
    'registryRegisteredFoldersLoaded',
    'registryIndexedFolders',
    'registryFacets',
    // QIN-682：目录条目路径统一经 registryIndexedFolderPath 剥来源前缀；本用例无前缀，
    // 按原始口径恒等（保留与旧行为相同的归一化），断言语义不变。
    `const registryIndexedFolderPath = (f) => String(f?.path || '').replace(/\\\\/g, '/').replace(/^\\/+|\\/+$/g, '');
     ${fnSource}; return assetRackFolderTotalCount;`,
  )(
    true,
    [
      { root_id: 'root_a', path: 'ep01', count: 1, total_count: 1 },
      { root_id: 'root_alias', path: 'ep01/shots/sh002', count: 2, total_count: 2 },
    ],
    { roots: [{ id: 'root_a', aliases: ['root_alias'] }] },
  );

  assert.equal(run('root_a', 'ep01'), 3);
  assert.equal(run('root_a', 'ep01/shots'), 2);
  assert.equal(run('root_a', 'empty_dir'), 0);
});

test('QIN-660 AC4: openShellCreateDialog 兼容 qin-579 切片且支持确认、取消与飞行中取消竞态守卫', async () => {
  // 确认 qin-579 切片锚点保持完整
  const menuIdx = controller.indexOf('  function openShellOrganizeMenu(target, clientX, clientY) {');
  const dialogIdx = controller.indexOf('  function openShellCreateDialog(parentKey) {', menuIdx);
  assert.ok(menuIdx >= 0 && dialogIdx > menuIdx, 'qin-579 slice anchors preserved');

  const fnSource = extractFunction(controller, '  function openShellCreateDialog(parentKey) {');
  const toasts = [];
  const makeEl = (tag = 'div') => {
    const el = {
      tagName: tag.toUpperCase(),
      id: '',
      className: '',
      innerHTML: '',
      textContent: '',
      value: '',
      disabled: false,
      isConnected: true,
      children: [],
      listeners: {},
      addEventListener(name, cb) {
        this.listeners[name] = cb;
      },
      focus() {},
      remove() {
        this.isConnected = false;
      },
      closest(sel) {
        if (sel === '[data-asset-organize-dialog-cancel]' && this._isCancel) return this;
        if (sel === '[data-asset-organize-dialog-confirm]' && this._isConfirm) return this;
        return null;
      },
      querySelector(sel) {
        if (sel === 'input') return this._input;
        if (sel === '[data-asset-organize-dialog-error]') return this._err;
        if (sel === '[data-asset-organize-dialog-confirm]') return this._btn;
        return null;
      },
    };
    el._input = { value: '', focus() {}, listeners: {}, addEventListener(n, c) { this.listeners[n] = c; } };
    el._err = { textContent: '' };
    el._btn = { disabled: false, textContent: '创建', _isConfirm: true, closest(s) { return s === '[data-asset-organize-dialog-confirm]' ? this : null; } };
    return el;
  };

  let pendingResolve;
  const bridge = {
    createFolder: () => new Promise((resolve) => { pendingResolve = resolve; }),
  };
  const body = { children: [], appendChild(el) { this.children.push(el); } };
  const document = {
    body,
    querySelectorAll: () => [],
    createElement: (tag) => makeEl(tag),
  };

  const factory = new Function(
    'document',
    'window',
    'organizeBridge',
    'showShellOrganizeToast',
    `let activeShellDialogGen = 0; ${fnSource}; return openShellCreateDialog;`,
  );
  const openDialog = factory(document, { lucide: { createIcons() {} } }, () => bridge, (msg) => toasts.push(msg));

  // 打开弹窗并在请求飞行中点关闭按钮取消
  openDialog('mine:root:r1');
  const overlay = body.children.at(-1);
  overlay._input.value = 'new_sub';
  await overlay.listeners.click({ target: overlay._btn, preventDefault() {}, stopPropagation() {} });
  assert.equal(overlay._btn.disabled, true);
  assert.equal(overlay.isConnected, true);

  // 点击关闭按钮取消
  const cancelBtn = { _isCancel: true, closest(s) { return s === '[data-asset-organize-dialog-cancel]' ? this : null; } };
  overlay.listeners.click({ target: cancelBtn, preventDefault() {}, stopPropagation() {} });
  assert.equal(overlay.isConnected, false);

  // 晚到请求返回不应再触发成功 toast
  pendingResolve({});
  await Promise.resolve();
  assert.equal(toasts.length, 0);

  // organize.js 确认失败时不提前关闭弹窗，且 syncAssetOrganizeDialog 显式绑定外层遮罩防 Escape 残留
  assert.match(organize, /await assetOrganizeCreateFolder\(state, input\?\.value \|\| ''\);\s*if\(assetOrganizeDialog === state\) closeAssetOrganizeDialog\('created'\);/);
  assert.match(organize, /<div class="asset-organize-dialog" data-floating-content role="dialog"/);
  assert.match(organize, /FloatingDismissal\?\.mark\?\.\(host,\s*\{kind:'modal',\s*content:'\[data-floating-content\], \[role="dialog"\]',\s*close:\(\) => closeAssetOrganizeDialog\('cancel'\),\s*removeOnClose:true\}\)/);
  assert.match(controller, /FloatingDismissal\?\.mark\?\.\(overlay,/);
  assert.match(manager, /expandAssetTreeAncestors\(assetTreeSelectedKey\);/);
  assert.match(organize, /Promise\.all\(\[\.\.\.expandedSubPaths\]\.map\(sub => loadAssetRackDiskFolders\(id, sub\)\)\)/);
});

test('QIN-660 AC4: openShellDeleteDialog 接入 FloatingDismissal、自动聚焦、Enter/Escape 与飞行中取消守卫', async () => {
  const fnSource = extractFunction(controller, '  function openShellDeleteDialog(key, name) {');
  const toasts = [];
  const marked = [];
  const makeEl = (tag = 'div') => {
    const el = {
      tagName: tag.toUpperCase(),
      id: '',
      className: '',
      innerHTML: '',
      textContent: '',
      disabled: false,
      isConnected: true,
      listeners: {},
      addEventListener(name, cb) {
        this.listeners[name] = cb;
      },
      focus() {},
      remove() {
        this.isConnected = false;
      },
      closest() { return null; },
      querySelector(sel) {
        if (sel === '[data-asset-organize-dialog-error]') return this._err;
        if (sel === '[data-asset-organize-dialog-confirm]') return this._btn;
        return null;
      },
    };
    el._err = { textContent: '' };
    el._btn = {
      disabled: false,
      textContent: '删除',
      focused: false,
      focus() { this.focused = true; },
      closest(s) { return s === '[data-asset-organize-dialog-confirm]' ? this : null; },
    };
    return el;
  };

  let pendingResolve;
  const bridge = {
    deleteFolder: () => new Promise((resolve) => { pendingResolve = resolve; }),
  };
  const body = { children: [], appendChild(el) { this.children.push(el); } };
  const document = {
    body,
    querySelectorAll: () => [],
    createElement: (tag) => makeEl(tag),
  };

  const factory = new Function(
    'document',
    'window',
    'organizeBridge',
    'showShellOrganizeToast',
    `let activeShellDialogGen = 0; ${fnSource}; return openShellDeleteDialog;`,
  );
  const openDel = factory(
    document,
    {
      lucide: { createIcons() {} },
      FloatingDismissal: { mark(el, opts) { marked.push({ el, opts }); } },
    },
    () => bridge,
    (msg) => toasts.push(msg),
  );

  openDel('mine:root:r1::sub', 'sub');
  const overlay = body.children.at(-1);
  assert.equal(overlay._btn.focused, true);
  assert.equal(marked.length, 1);
  assert.equal(marked[0].opts.content, '[data-floating-content], [role="dialog"]');
  assert.equal(marked[0].opts.removeOnClose, true);

  // Enter 触发删除并在飞行中按 Escape 取消
  await overlay.listeners.keydown({ key: 'Enter', target: overlay._btn, preventDefault() {}, stopPropagation() {} });
  assert.equal(overlay._btn.disabled, true);
  overlay.listeners.keydown({ key: 'Escape', preventDefault() {}, stopPropagation() {} });
  assert.equal(overlay.isConnected, false);

  pendingResolve({});
  await Promise.resolve();
  assert.equal(toasts.length, 0);
});

test('QIN-660 AC5 & 复审闭环: organize.js 完整导入并拦截取消后迟到副作用及历史系统目录', () => {
  assert.match(manager, /function assetOrganizePhysicalRootId\(/);
  assert.match(manager, /root_id:\s*assetOrganizePhysicalRootId\(target\)/);
  assert.match(manager, /const notExcludedItem = item => !isSystemExcludedAssetFolderPath\(registryAssetFolderPath\(item\)\);/);
  assert.match(manager, /if\(options\?\.isCancelled\?\.\(\)\) return \{cancelled:true, \.\.\.data\};/);
  assert.match(organize, /assetOrganizePhysicalRootId,/);
  assert.match(organize, /expandAssetTreeAncestors,/);
});
