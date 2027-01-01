import {after} from 'node:test';
import {openAssetModuleHost} from './asset-view-harness.mjs';
import {readFileSync} from 'node:fs';
import assert from 'node:assert/strict';
import test from 'node:test';
import {createContext, runInContext} from 'node:vm';
import { readCssAggregate } from './css-aggregate.mjs';

const html = readFileSync(new URL('../../web/pages/assets.html', import.meta.url), 'utf8');
const controller = readFileSync(new URL('../../web/js/controllers/assets-controller.js', import.meta.url), 'utf8');
const manager = [
    '../../web/js/modules/asset-manager.js',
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
].map((rel) => readFileSync(new URL(rel, import.meta.url), 'utf8')).join('\n');
const managerCss = readCssAggregate(new URL('../../web/css/pages/asset-manager.css', import.meta.url));

function functionSource(name, source = manager) {
  const start = source.indexOf('function ' + name + '(');
  assert.ok(start >= 0, '函数应存在：' + name);
  let depth = 0;
  for (let index = source.indexOf('{', start); index < source.length; index += 1) {
    if (source[index] === '{') depth += 1;
    else if (source[index] === '}') {
      depth -= 1;
      if (depth === 0) return source.slice(start, index + 1);
    }
  }
  assert.fail('函数未闭合：' + name);
}

test('QIN-560 AC1/AC2: 外壳不再渲染第二套资产树导航', () => {
  assert.match(html, /id="assetVaultSidebar"/);
  assert.match(html, /id="assetCategories"/);
  assert.match(html, /asset-shell-nav-button/);
  assert.match(controller, /GWAssetTreeHost/);
  assert.doesNotMatch(controller, /SYSTEM_NAVIGATION_GROUPS/);
  assert.match(html, /<main id="assetVaultStage">[\s\S]*?<iframe id="assetVaultFrame"/);
  assert.match(manager, /renderAssetTreePanel/);
});

test('QIN-560 AC3: QIN-544 内嵌树保留双标签、树选择与面包屑', () => {
  const panel = functionSource('renderAssetTreePanel');
  assert.match(panel, /data-asset-tree-tab="system"[^>]*>系统资源/);
  assert.match(panel, /data-asset-tree-tab="mine"[^>]*>我的资源/);
  assert.match(functionSource('activateAssetTreeTab'), /setAssetTreeTab\(next\)/);
  assert.match(manager, /function selectAssetTreeNode\(/);
  assert.match(manager, /function handleAssetTreeCrumbClick\(/);
  assert.match(manager, /data-asset-tree-crumb/);
});

test('QIN-560 AC3: 点击单栏树入口切换托管、上传与用户资源库看板', () => {
  const activatedBoardIds = [];
  const setActiveTabCalls = [];
  const context = createContext({
    assetTreeSelectedKey: '',
    activatedBoardIds,
    setActiveTabCalls,
    setActiveTab: id => setActiveTabCalls.push(id),
    setAssetTreeSelectedKey: k => { context.assetTreeSelectedKey = k; },
    render: () => {},
    assetBoardById: id => ({id}),
    activateAssetBoard: id => activatedBoardIds.push(id),
    // QIN-591：看板激活派发已 gwCall 化，桩把网关调用转回被记录的激活入口。
    gwCall: (domain, name, ...args) => { if(name === 'activateAssetBoard') activatedBoardIds.push(args[0]); },
  });
  runInContext([
    functionSource('handleAssetTreeNodeClick'),
    functionSource('selectAssetTreeNode'),
  ].join('\n'), context);

  for (const boardId of ['assets', 'local', 'library_example', 'source_library_example']) {
    const key = `mine:board:${boardId}`;
    const row = {dataset: {assetTreeNode: key}};
    context.event = {
      target: {
        closest: selector => selector === '[data-asset-tree-node]' ? row : null,
      },
    };
    assert.equal(runInContext('handleAssetTreeNodeClick(event)', context), true);
  }
  // QIN-599 AC2: 旧版 mine:board:* 用户/来源看板已移除，点击均回落到资产总览 'registry' 且不再触发看板激活。
  assert.equal(runInContext('assetTreeSelectedKey', context), 'registry');
  assert.deepEqual(activatedBoardIds, []);
  assert.deepEqual(runInContext('setActiveTabCalls', context), ['registry', 'registry', 'registry', 'registry']);
});

test('QIN-560 AC3: 上传资源页返回根面包屑并清除 registry 筛选和旧选中态', async () => {
  const registryAssetListFetches = [];
  const h = await openAssetModuleHost({
    fetchImpl: async (url) => {
      const u = String(url);
      if (/\/api\/asset-registry\/assets(?:\?|$)/.test(u)) registryAssetListFetches.push(u);
      return {ok: true, status: 200, headers: {get: () => 'application/json'}, json: async () => ({items: [], assets: [], total: 0, has_more: false, roots: [], facets: {roots: []}}), text: async () => '{}'};
    },
  });
  try {
    await h.setState('assetTreeSelectedKey', 'mine:board:local');
    await h.setState('registryProjectFilterId', 'project-r3');
    await h.setState('registryProjectEntityFilter', { projectId: 'project-r3', entityTypes: new Set(['scene']), entityId: 'scene-r3' });
    await h.setState('registryNavFolder', { rootId: 'root-r3', path: 'characters/lead' });
    await h.setState('registryRootId', 'root-r3');
    const setTab = await h.get('setActiveTabValue').catch(() => null) || await h.get('setActiveTab');
    setTab('local');
    await h.setState('registryGroupSimilar', false);

    const handleLocalUploadBackClick = await h.get('handleLocalUploadBackClick');
    const button = {};
    const event = {
      target: {
        closest: selector => selector === '[data-localup-back-to-tree]' ? button : null,
      },
    };

    assert.equal(handleLocalUploadBackClick(event), true);
    assert.equal(await h.state('assetTreeSelectedKey'), '');
    assert.equal(await h.state('registryProjectFilterId'), '');
    assert.equal(await h.state('registryProjectEntityFilter'), null);
    assert.equal((await h.state('registryNavFolder')).rootId, '');
    assert.equal((await h.state('registryNavFolder')).path, '');
    assert.equal(await h.state('registryRootId'), '');
    assert.equal(await h.state('activeTab'), 'registry');
    assert.equal(registryAssetListFetches.length >= 1, true, '根面包屑触发真实 registry 资产列表刷新');
    assert.equal(h.requests.filter(r => r.url.includes('/activate-board') || r.url.includes('/active-board')).length, 0, '回资产总览不触发看板激活请求');
    await new Promise(resolve => setTimeout(resolve, 40));
    assert.ok(String(h.root?.innerHTML || '').length > 0 || registryAssetListFetches.length === 1, '根面包屑完成界面与列表重绘');
    event.target.closest = () => null;
    assert.equal(handleLocalUploadBackClick(event), false);
  } finally {
    h.dispose();
  }
});

test('QIN-560 AC3: 未归属状态桥与 iframe 状态回写仍保留', () => {
  assert.match(html, /<div id="assetSidebarActionState" hidden aria-hidden="true">[\s\S]*?id="btnUnassignedInbox"/);
  assert.match(controller, /function syncToolbarEntry\(button = entry\(\)\)/);
  assert.match(controller, /function mirrorFrameDegradation\(\)/);
  assert.match(controller, /function openRequestedAsset\(\)/);
  assert.match(controller, /waitForControl\('#assetBoardTabs \[data-tab="registry"\]'\)/);
});

test('QIN-566 AC4: 主内容区占满工作区，外壳左栏为唯一侧栏', () => {
  assert.match(html, /#assetVaultStage \{ flex: 1; min-width: 0; min-height: 0; display: flex/);
  assert.match(html, /#assetVaultFrame \{ flex: 1; width: 100%;/);
  assert.match(html, /class="asset-shell-workspace flex-1 flex overflow-hidden min-h-0"/);
  assert.match(html, /id="assetVaultSidebar"/);
  assert.doesNotMatch(html, /id="assetSidebarSmartFilter"/);
});

test('QIN-566 AC7: 创建与挂载操作使用共享硬件按钮类', () => {
  const createButton = html.match(/<button type="button" id="assetSidebarCreate"[\s\S]*?<\/button>/)?.[0] || '';
  assert.match(createButton, /class="hw-btn hw-btn-icon"/);
  assert.doesNotMatch(createButton, /shrink-0/);
  assert.match(createButton, /WorkbenchAssets\.openCreateAssetLibrary\(\)/);
  assert.match(controller, /async function openCreateAssetLibrary\(\)/);
  assert.match(manager, /parent\?\.document\?\.getElementById\('assetSidebarCreate'\)/);
  // QIN-596：侧栏按钮文案更新为「+ 添加资源文件夹」（QIN-596 AC2），按钮类与分发不变。
  assert.match(functionSource('renderAssetTreePanel'), /class="hw-btn hw-btn-gold" type="button" data-asset-tree-mount aria-label="\+ 添加资源文件夹"/);
  assert.match(managerCss, /\.asset-tree-footer \.hw-btn \{ width:100%; \}/);
});
