// QIN-566: 资产库导航收敛——恢复旧版外壳左栏为唯一导航，顶栏新增项目/剧本/提示词入口
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import test from 'node:test';
import { readCssAggregate } from './css-aggregate.mjs';

const html = readFileSync(new URL('../../web/pages/assets.html', import.meta.url), 'utf8');
const controller = readFileSync(new URL('../../web/js/controllers/assets-controller.js', import.meta.url), 'utf8');
const manager = [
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
const vaultCss = readCssAggregate(new URL('../../web/css/pages/asset-vault.css', import.meta.url));
const managerCss = readCssAggregate(new URL('../../web/css/pages/asset-manager.css', import.meta.url));

test('AC1: 外壳恢复旧版左栏（资产总览标题卡 + 页头加号 + 黑金卡片树）', () => {
  assert.match(html, /id="assetVaultSidebar"/);
  assert.match(html, /id="assetSidebarOverview"/);
  assert.match(html, /id="assetSidebarCreate" class="hw-btn hw-btn-icon" onclick="WorkbenchAssets\.openCreateAssetLibrary\(\)"/);
  assert.match(html, /id="assetCategories"/);
  assert.match(html, /\.asset-shell-overview-card \{/);
  assert.match(html, /\.asset-shell-nav-button \{/);
  assert.match(html, /card-connector-pin/);
  assert.doesNotMatch(html, /id="assetSidebarCreate" class="hw-btn hw-btn-icon shrink-0"/);
});

test('AC1: 旧版外壳样式（总览卡、卡片按钮、分支针脚、窄屏横排）随外壳恢复', () => {
  for (const needle of ['.asset-shell-overview-card {', '.asset-shell-nav-button {', '#assetVaultSidebar .asset-shell-nav-button .card-connector-pin', '@media (max-width: 700px)']) {
    assert.ok(html.includes(needle), `旧版侧栏样式应存在：${needle}`);
  }
});

test('AC2: 左栏「用户资源」只含收集箱/用户资源库/挂载文件夹，系统入口不回归左栏', () => {
  const aside = html.slice(html.indexOf('id="assetVaultSidebar"'), html.indexOf('</aside>'));
  for (const label of ['项目制片', '剧本资产', '托管资产', '工作流', '画布资产', '上传资源', '提示词库']) {
    assert.ok(!aside.includes(label), `系统入口不得回到外壳左栏：${label}`);
  }
  assert.match(controller, /name:'收集箱'/);
  assert.match(controller, /mine:root:/);
  assert.match(controller, /mine:board:/);
  assert.match(controller, /用户资源/);
  assert.doesNotMatch(controller, /SYSTEM_NAVIGATION_GROUPS/);
});

test('AC3: 统计顶栏「其他」后依次排布「项目」「剧本」「提示词」「LUT」导航入口', () => {
  const stats = manager.slice(manager.indexOf('function renderRegistryOverviewStats'), manager.indexOf('function toggleRegistryFeature'));
  // 【QIN-580】LUT 以导航卡形式排在「提示词」之后；它不计入「资产总量」，也不出统计数值卡。
  const projects = stats.indexOf("{id:'projects', name:'项目', nav:true");
  const scripts = stats.indexOf("{id:'scripts', name:'剧本', nav:true");
  const prompts = stats.indexOf("{id:'prompts', name:'提示词', nav:true");
  const lut = stats.indexOf("{id:'lut', name:'LUT', nav:true");
  const canvas = stats.indexOf("{id:'reference-canvas'");
  const other = stats.indexOf("{id:'other'");
  for (const pos of [projects, scripts, prompts, lut]) assert.ok(pos > 0, '四个导航入口应存在');
  assert.ok(canvas < other && other < projects && projects < scripts && scripts < prompts && prompts < lut, '入口顺序应为 画布 → 其他 → 项目 → 剧本 → 提示词 → LUT');
  assert.doesNotMatch(stats, /id:'lut', name:'LUT',[^\n]*registryCategoryCount\('lut'\)/, 'LUT 不得出统计数值卡');
  assert.match(stats, /data-registry-nav=/);
  assert.match(stats, /is-nav/);
  const navTemplate = stats.slice(stats.indexOf('if(stat.nav)'), stats.indexOf('// 双行结构'));
  assert.ok(!navTemplate.includes('registry-stat-meter') && !navTemplate.includes('<strong>'), '导航入口不得输出计数/占比/进度条');
});

test('AC3: 顶栏导航入口点击激活对应系统看板并收口持久化', () => {
  const block = manager.slice(manager.indexOf("data-registry-nav]')){"), manager.indexOf('const registryStat ='));
  assert.match(block, /gwCall\('organize', 'activateAssetBoard', navBoard\)/);
  assert.match(block, /saveAssetTreeState\(\)/, '顶栏路径同样收口持久化（审核残留修复）');
});

test('AC4: 内嵌金库模式不再渲染重复树，内容区吃满余宽', () => {
  const panel = manager.slice(manager.indexOf('function renderAssetTreePanel'), manager.indexOf('function toggleAssetTreeNode'));
  assert.match(panel, /vault-shell-embedded.*return ''/s);
  assert.match(managerCss, /html\.vault-shell-embedded \.asset-manager-root\.asset-tree-layout { grid-template-columns:0 minmax\(0,1fr\); \}/);
  assert.match(managerCss, /> :is\(\.registry-overview-shell,\.registry-toolbar,\.asset-content\) \{ grid-column:2; \}/);
});

test('AC5: 树桥接同源直调（无新增 API），推送+持久化+恢复入口状态', () => {
  assert.match(manager, /window\.GWAssetTreeBridge = Object\.freeze\(\{snapshot:gwAssetTreeSnapshot, activate:gwAssetTreeActivate\}\)/);
  assert.match(manager, /notifyShellTreeSnapshot\(\)/);
  assert.match(manager, /gw\.asset\.tree\.state/);
  assert.match(manager, /restoreAssetTreeState\(\)/);
  assert.match(manager, /function gwAssetTreeActivate[\s\S]{0,400}saveAssetTreeState\(\);\s*\n\}/, '持久化必须收口在外壳激活入口（点击时落盘，bootstrap 渲染不触碰该键）');
  assert.match(manager, /loadAll\(\)\.then\(async \(\) => \{\s*\n\s*const restoredScroll = await restoreRegistryBrowseSession\(\);/);
  assert.match(controller, /window\.GWAssetTreeHost = Object\.freeze\(\{[\s\S]*onTreeSnapshot: applyTreeSnapshot[\s\S]*\}\)/);
  const bridge = manager.slice(manager.indexOf('function gwAssetTreeEntryKey'), manager.indexOf('function toggleAssetTreeNode'));
  assert.ok(!bridge.includes('fetch('), '桥接不得新增后端请求');
});

test('AC3: 统计网格 13 卡同排（固有最小宽为下限，空间充裕时主卡更宽）', () => {
  assert.match(vaultCss, /grid-template-columns: minmax\(max-content, 2fr\) repeat\(12, minmax\(max-content, \.95fr\)\);/);
  assert.match(vaultCss, /--registry-stat-gap-count: 12;/);
});

test('QIN-569 AC1: 引导失败错误条可恢复且不被同轮清除', () => {
  // loadAll catch 设置失败标记并渲染后必须 rethrow：catch 吞掉拒绝会让 promise 恒
  // fulfill，尾部的 bootstrapOk 成败区分退化为恒真，错误条仍会被同轮抹掉。
  assert.match(manager, /setRegistryBootstrapError\(err\.message \|\| '统一资产注册表加载失败'\);/);
  assert.match(manager, /throw err;\s*\n\s*\}\);/, 'catch 设置标记后必须 rethrow，把失败传给 loadAll 尾部的 bootstrapOk 成败区分');
  assert.match(manager, /const bootstrapOk = await registryBootstrap\.then\(\(\) => true, \(\) => false\);/);
  assert.match(manager, /if\(bootstrapOk && registryRequestId === registryRequestSeq\)\s*\(\(__gw_new\) => \(setRegistryBootstrapError\(__gw_new\), __gw_new\)\)\(''\);/);
  // registry 视图渲染可恢复错误条与重试入口；重试清标记后重走完整引导链路。
  assert.match(manager, /registryBootstrapError \? `<div class="registry-bootstrap-error" role="alert" data-registry-bootstrap-error><i data-lucide="alert-triangle"><\/i><span>统一资产注册表加载失败：\$\{escapeHtml\(registryBootstrapError\)\}<\/span><button class="hw-btn btn-size-sm" type="button" data-registry-bootstrap-retry>重试<\/button><\/div>` : ''/);
  assert.match(manager, /data-registry-bootstrap-retry/);
  assert.match(manager, /\[data-registry-bootstrap-retry\]'\)\)\{\s*(?:\/\/[^\n]*\n\s*)?setRegistryBootstrapError\(''\);/);
});
