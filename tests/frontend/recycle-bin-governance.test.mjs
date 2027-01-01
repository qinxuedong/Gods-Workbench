import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import test from 'node:test';
import {createContext, runInContext} from 'node:vm';

const shell = readFileSync(new URL('../../web/js/core/workbench-shell.js', import.meta.url), 'utf8');
const projects = readFileSync(new URL('../../web/pages/projects.html', import.meta.url), 'utf8');
const assetManager = [        '../../web/js/modules/asset-manager/registry-constants.js', '../../web/js/modules/asset-manager/registry-filters-filter.js', '../../web/js/modules/asset-manager/registry-filters-font.js',
        '../../web/js/modules/asset-manager/registry-filters-tree.js', '../../web/js/modules/asset-manager/registry-session.js', '../../web/js/modules/asset-manager/registry-state-group.js',
        '../../web/js/modules/asset-manager/registry-state.js', '../../web/js/modules/asset-manager/registry-state-structure.js', '../../web/js/modules/asset-manager/domain-gate.js',
        '../../web/js/modules/asset-manager/registry-filters-preview.js', '../../web/js/modules/asset-manager/detail-drawer.js', '../../web/js/modules/asset-manager/registry-filters-board.js',
        '../../web/js/modules/asset-manager/registry-filters-facet.js', '../../web/js/modules/asset-manager/registry-filters-folder.js', '../../web/js/modules/asset-manager/registry-filters-version.js',
        '../../web/js/modules/asset-manager/registry-filters.js', '../../web/js/modules/asset-manager/registry-grid-tree.js', '../../web/js/modules/asset-manager/registry-remote-actions.js',
        '../../web/js/modules/asset-manager/registry-tree-structure.js', '../../web/js/modules/asset-manager/registry-tree-tree.js', '../../web/js/modules/asset-manager/registry-directory-settings.js',
        '../../web/js/modules/asset-manager/registry-filters-list.js', '../../web/js/modules/asset-manager/registry-events-folder.js', '../../web/js/modules/asset-manager/registry-events-source.js',
        '../../web/js/modules/asset-manager/registry-filters-group.js', '../../web/js/modules/asset-manager/registry-grid-folder.js', '../../web/js/modules/asset-manager/registry-filters-query.js',
        '../../web/js/modules/asset-manager/registry-filters-virtual.js', '../../web/js/modules/asset-manager/registry-grid-board.js', '../../web/js/modules/asset-manager/registry-helpers.js',
        '../../web/js/modules/asset-manager/registry-events-board.js', '../../web/js/modules/asset-manager/registry-filters-rack.js', '../../web/js/modules/asset-manager/registry-filters-structure.js',
        '../../web/js/modules/asset-manager/registry-tree.js', '../../web/js/modules/asset-manager/registry-grid-structure.js', '../../web/js/modules/asset-manager/registry-tree-board.js',
        '../../web/js/modules/asset-manager/registry-grid-source.js', '../../web/js/modules/asset-manager/registry-grid-query.js', '../../web/js/modules/asset-manager/registry-selection.js',
        '../../web/js/modules/asset-manager/registry-tree-folder.js', '../../web/js/modules/asset-manager/registry-grid-group.js', '../../web/js/modules/asset-manager/registry-selection-group.js',
        '../../web/js/modules/asset-manager/registry-events-structure.js', '../../web/js/modules/asset-manager/registry-events.js', '../../web/js/modules/asset-manager/settings.js', '../../web/js/modules/asset-manager/settings-data-location.js', '../../web/js/modules/asset-manager/settings-directory-browser.js', '../../web/js/modules/asset-manager/settings-index-jobs-render.js', '../../web/js/modules/asset-manager/settings-index-jobs.js', '../../web/js/modules/asset-manager/settings-preferences.js', '../../web/js/modules/asset-manager/settings-roots-actions.js', '../../web/js/modules/asset-manager/settings-roots-render.js', '../../web/js/modules/asset-manager/settings-roots.js', '../../web/js/modules/asset-manager/settings-state.js', '../../web/js/modules/asset-manager/settings-storage.js', '../../web/js/modules/asset-manager/settings-templates.js', '../../web/js/modules/asset-manager/settings-thumbnails-render.js', '../../web/js/modules/asset-manager/settings-thumbnails.js', '../../web/js/modules/asset-manager/recycle.js'].map((rel) => readFileSync(new URL(rel, import.meta.url), 'utf8')).join('\n');
const recycleRoute = readFileSync(new URL('../../gw/asset_registry/router/assets.py', import.meta.url), 'utf8');
const controller = [
  '../../web/js/modules/projects/shared.js',
  '../../web/js/modules/projects/render.js',
  '../../web/js/modules/projects/create-modal.js',
  '../../web/js/modules/projects/actions.js',
  '../../web/js/modules/projects/global-trash.js',
  '../../web/js/modules/projects/archive-io.js',
  '../../web/js/controllers/projects-controller.js',
].map(rel => readFileSync(new URL(rel, import.meta.url), 'utf8')).join('\n');
const sharedShellPages = ['agents.html', 'assets.html', 'collab.html', 'index.html', 'production.html', 'projects.html', 'settings.html', 'storyboard.html', 'workflow.html'];

test('统一回收站展示素材回收条目并携带版本调用文件恢复', async () => {
  const elements = new Map();
  const getElementById = id => {
    if (id === 'workbenchToastContainer') return null;
    if (!elements.has(id)) elements.set(id, {innerHTML:'', textContent:'', style:{}, className:'', setAttribute(){}});
    return elements.get(id);
  };
  const requests = [];
  const context = createContext({
    window:{addEventListener(){}, location:{search:''}},
    document:{getElementById, querySelector:()=>null, querySelectorAll:()=>[], body:{appendChild(){}}},
    HardwareDeck:{}, localStorage:{getItem:()=>null, setItem(){}}, console, URLSearchParams, location:{search:''},
    fetch:async (url, options={}) => {
      requests.push({url, options});
      const data = url.endsWith('/recycle-bin')
        ? {revision:7, assets:[{entry_id:'rcy_1', deleted_at:'2026-01-01', payload:{name:'sample.png'}}]}
        : {projects:[], canvases:[], assets:[{id:'archived_1',name:'legacy.png'}]};
      return {ok:true, json:async()=>data};
    }
  });
  runInContext(controller, context);
  await context.window.WorkbenchProjects.refreshGlobalTrash();
  context.window.WorkbenchProjects.switchGlobalTrashTab('assets');
  assert.match(getElementById('globalTrashContainer').innerHTML, /sample\.png/);
  assert.match(getElementById('globalTrashContainer').innerHTML, /legacy\.png/);
  await context.window.WorkbenchProjects.restoreAssetFromTrash('rcy_1');
  const restore = requests.find(request => request.url.endsWith('/recycle-bin/rcy_1/restore'));
  assert.ok(restore);
  assert.equal(JSON.parse(restore.options.body).expected_version, 7);
  await context.window.WorkbenchProjects.restoreAssetFromTrash('archived_1');
  assert.ok(requests.find(request => request.url.endsWith('/governance/asset-trash/archived_1/restore')));
});

test('顶栏垃圾桶是当前页按钮，缺少抽屉时由共享壳层装载', () => {
  assert.match(shell, /<button type="button" id="topbarUnifiedTrashBtn"/);
  assert.doesNotMatch(shell, /href="projects\.html\?openTrash=1"/);
  assert.match(shell, /fetch\('\/static\/pages\/projects\.html'/);
  assert.match(shell, /document\.importNode\(node, true\)/);
  assert.match(shell, /document\.addEventListener\('click',[\s\S]*?#topbarUnifiedTrashBtn[\s\S]*?}, true\);/);
  assert.match(projects, /id="topbarUnifiedTrashBtn"/);
});

test('回收站顶栏同排保留刷新、改目录、清空占位三键', () => {
  const toolbar = projects.match(/<div class="gw-trash-toolbar"[\s\S]*?<\/div>/)?.[0] || '';
  assert.match(toolbar, /data-gw-recycler-refresh/);
  assert.match(toolbar, /data-gw-recycler-change/);
  assert.match(toolbar, /data-gw-recycler-clear/);
  assert.doesNotMatch(toolbar, /onclick=/);
  assert.match(shell, /refreshGlobalTrash/);
  assert.match(shell, /清空功能尚未开放/);
  assert.doesNotMatch(projects, /高级审计/);
  assert.doesNotMatch(projects, /刷新回收池/);
});

test('所有页面均引用当前共享壳层缓存版本', () => {
  for (const page of sharedShellPages) {
    const html = readFileSync(new URL(`../../web/pages/${page}`, import.meta.url), 'utf8');
    assert.match(html, /workbench-shell\.js\?v=20261103-qin526-recycler-qa/);
  }
});

test('目录设置页不再渲染回收站目录卡片', () => {
  const renderer = assetManager.match(/function renderGlobalDirectorySettings\(\)\{([\s\S]*?)\n\}/)?.[1] || '';
  assert.ok(renderer);
  assert.doesNotMatch(renderer, /回收站目录|storageDir_trash/);
});

test('目录提示回显当前配置，并在双击路径按钮时走 250ms 判定', () => {
  assert.match(shell, /当前回收站路径：\$\{effective\}（双击按钮可恢复默认）/);
  assert.match(shell, /settings\.dirs\?\.trash/);
  assert.match(shell, /event\.detail >= 2/);
  assert.match(shell, /setTimeout\([\s\S]*?\}, 250\)/);
  assert.match(shell, /确认恢复默认回收站路径/);
});

test('选择目录先登记允许根，再以 expected_version CAS 保存 dirs.trash', () => {
  const addRoot = shell.indexOf("storageJson('/api/storage-settings/roots', {");
  const patchSettings = shell.indexOf("storageJson('/api/storage-settings', {");
  assert.ok(addRoot >= 0 && patchSettings > addRoot);
  assert.match(shell, /expected_version: roots\.revision/);
  assert.match(shell, /trash: path/);
  assert.match(shell, /expected_version: current\.revision/);
  assert.match(shell, /ALLOWED_ROOT_ALREADY_REGISTERED/);
});

test('清空占位只展示说明，不调用物理清理接口', () => {
  const toolbar = projects.match(/<div class="gw-trash-toolbar"[\s\S]*?<\/div>/)?.[0] || '';
  assert.match(shell, /清空功能尚未开放/);
  assert.doesNotMatch(shell, /DELETE\s+\/api\/asset-registry\/recycle-bin/);
});

test('首次软删除先走默认或自定义设置引导，并用独立标记挡住旧免确认路径', () => {
  assert.match(assetManager, /ASSET_REGISTRY_RECYCLE_SETUP_KEY = 'gw_recycler_setup_done'/);
  const openRecycle = assetManager.indexOf('async function openRegistryRecycleDialog(');
  const setupGate = assetManager.indexOf('if(!readStoredBoolean(ASSET_REGISTRY_RECYCLE_SETUP_KEY, false))', openRecycle);
  const skipConfirm = assetManager.indexOf('if(readStoredBoolean(ASSET_REGISTRY_RECYCLE_CONFIRM_KEY, false))', openRecycle);
  assert.ok(openRecycle >= 0 && setupGate > openRecycle && skipConfirm > setupGate);
  assert.match(assetManager, /data-registry-recycler-setup-default/);
  assert.match(assetManager, /data-registry-recycler-setup-custom/);
  assert.match(assetManager, /changeRecyclerDirectory\?\.\(\{quiet:true\}\)/);
  assert.match(assetManager, /gw_recycler_mode/);
  assert.match(assetManager, /assetManagerApi\.deleteRegistryAsset\(\s*assetId,[\s\S]*?['"]X-GW-Recycle-Mode['"]:\s*recyclerMode/);
  assert.match(recycleRoute, /request_payload\.get\("recycler_mode"\) or x_gw_recycler_mode or "managed"/);
  assert.match(recycleRoute, /recycler_mode=recycler_mode/);
});
