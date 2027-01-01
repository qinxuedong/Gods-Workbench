// QIN-572: 资产库项目标签清除中间空栏、重置筛选并支持项目下拉选择
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import test from 'node:test';
import { readCssAggregate } from './css-aggregate.mjs';

const vaultCss = readCssAggregate(new URL('../../web/css/pages/asset-vault.css', import.meta.url));
const cleanVaultCss = vaultCss.replace(/\/\*[\s\S]*?\*\//g, '');
const managerJs = [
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

test('AC1: vault 嵌入态项目视图网格首列收为零宽，消除 240px 空白列', () => {
  // 必须存在针对 .asset-manager-root-page-projects 的零宽规则
  assert.match(cleanVaultCss, /html\.vault-shell-embedded body\.gw-signal\.gw-page--asset-manager #assetManagerRoot\.asset-manager-root-page-projects\s*\{\s*grid-template-columns:\s*0\s+minmax\(0,1fr\)\s*!important;/);
  // 三列兜底选择器必须排除 .asset-manager-root-page-projects
  assert.match(vaultCss, /#assetManagerRoot:not\(\.asset-manager-root-registry\):not\(\.asset-manager-root-library\):not\(\.asset-manager-root-page-scripts\):not\(\.asset-manager-root-page-projects\)/);
});

test('AC2: 激活项目看板时自动重置前置分类（如 LUT）与搜索/标签筛选', () => {
  assert.match(managerJs, /if\(id === 'projects'\)\s*\{[^]*?setRegistryStatCategory\(''\);[^]*?setRegistryKind\(''\);[^]*?setRegistryQuery\(''\);/);
  // 退出项目视图时若为 __all__ 自动清空 project_id 筛选，不污染其它看板
  assert.match(managerJs, /if\(id !== 'projects' && registryProjectFilterId === '__all__'\)\s*\{\s*setRegistryProjectFilterId\(''\);\s*\}/);
});

test('AC3: registryQueryString 在项目视图下携带 project_id=__all__ 或具体 project_id', () => {
  assert.match(managerJs, /if\(activeTab === 'projects' && !registryProjectFilterId\)[^\n]*setRegistryProjectFilterId\([^\n]*\n\s*if\(registryProjectFilterId\)\s*params\.set\('project_id',\s*registryProjectFilterId\);/);
});

test('AC4: 工具栏包含项目选择下拉胶囊，支持全部项目与具体项目切换', () => {
  // registrySelectOptions 支持 project 类型
  assert.match(managerJs, /if\(kind === 'project'\)\s*\{\s*return \[\s*\{value:'__all__', label:'全部项目'\},/);
  // applyRegistrySelectValue 支持 project 切换
  assert.match(managerJs, /if\(kind === 'project'\)\s*\{[^]*?setRegistryProjectFilterId\(next\);[^]*?refreshRegistryAssets\(false\)/);
  // renderRegistryToolbar 在 activeTab === 'projects' 时渲染项目选择胶囊
  assert.match(managerJs, /\$\{activeTab === 'projects' \? renderRegistrySelectCapsule\(\{kind:'project', icon:'folder-kanban', label:'项目'\}\) : ''\}/);
});

test('AC5: 项目视图嵌入态工具栏隐藏 content-heading，使 Coverflow 等按钮顶左对齐', () => {
  assert.match(managerJs, /renderRegistryToolbar\(null,\s*toolbarTitle,\s*toolbarSubtitle,\s*\{allowUrl:true,hideHeading:activeTab === 'registry' \|\| activeTab === 'projects'\}\)/);
});
