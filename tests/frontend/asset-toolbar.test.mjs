import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { readCssAggregate } from './css-aggregate.mjs';

// QIN-481（GitHub #456）：资产库筛选列与工具栏按钮按硬件按钮规范重做、搜索框去黑色遮挡。
// 静态契约：工具栏复用 .hw-btn 族与 segmented deck，禁用/选中态来自 hardware-buttons.css
// 既有规则；asset-manager.css 覆盖块压回 vault 旧主题的 40px/内凹黑影外观。
const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const read = relativePath => readCssAggregate(root, relativePath);

const js = [
                '../../web/js/modules/asset-manager/registry-session.js', '../../web/js/modules/asset-manager/registry-state-structure.js', '../../web/js/modules/asset-manager/registry-filters-board.js',
                '../../web/js/modules/asset-manager/domain-gate.js', '../../web/js/modules/asset-manager/registry-events-board.js', '../../web/js/modules/asset-manager/registry-filters-source.js',
                '../../web/js/modules/asset-manager/registry-filters-version.js', '../../web/js/modules/asset-manager/registry-directory-settings.js', '../../web/js/modules/asset-manager/registry-filters-structure.js',
                '../../web/js/modules/asset-manager/registry-grid-group.js', '../../web/js/modules/asset-manager/registry-grid-tree.js', '../../web/js/modules/asset-manager/registry-tree-folder.js',
                '../../web/js/modules/asset-manager/registry-tree-group.js', '../../web/js/modules/asset-manager/registry-tree-rack.js', '../../web/js/modules/asset-manager/registry-tree-tree.js',
                '../../web/js/modules/asset-manager/registry-tree.js', '../../web/js/modules/asset-manager/registry-events-source.js', '../../web/js/modules/asset-manager/registry-filters-group.js',
                '../../web/js/modules/asset-manager/registry-grid-folder.js', '../../web/js/modules/asset-manager/registry-helpers.js', '../../web/js/modules/asset-manager/registry-filters-query.js',
                '../../web/js/modules/asset-manager/registry-tree-board.js', '../../web/js/modules/asset-manager/registry-filters-virtual.js', '../../web/js/modules/asset-manager/registry-filters.js',
                '../../web/js/modules/asset-manager/registry-events-folder.js', '../../web/js/modules/asset-manager/registry-selection-group.js', '../../web/js/modules/asset-manager/registry-selection.js',
                '../../web/js/modules/asset-manager/registry-grid.js', '../../web/js/modules/asset-manager/registry-filters-tree.js', '../../web/js/modules/asset-manager/registry-tree-structure.js',
                '../../web/js/modules/asset-manager/registry-constants.js', '../../web/js/modules/asset-manager/registry-filters-detail.js', '../../web/js/modules/asset-manager/registry-filters-folder.js',
                '../../web/js/modules/asset-manager/registry-grid-structure.js', '../../web/js/modules/asset-manager/detail-drawer.js', '../../web/js/modules/asset-manager/registry-events-structure.js'
            ].map((p) => readFileSync(new URL(p, import.meta.url), 'utf8')).join('\n');
const css = read('web/css/pages/asset-manager.css');

// 1. 排序/分组：胶囊复用 .hw-btn 硬件材质并带图标；QIN-531 起改为自绘 listbox（无原生 select）。
assert.match(
  js,
  /<label class="hw-btn registry-toolbar-select" data-registry-select-capsule="\$\{kind\}"><i data-lucide="\$\{icon\}"><\/i><span>\$\{label\}<\/span>/,
  '排序/分组控件应复用 hw-btn 材质并带图标'
);
assert.match(
  js,
  /renderRegistrySelectCapsule\(\{kind:'sort', icon:'arrow-down-wide-narrow', label:'排序'\}\)/,
  '排序控件应传入排序图标与标签'
);
assert.match(
  js,
  /renderRegistrySelectCapsule\(\{kind:'group', icon:'layers', label:'分组'\}\)/,
  '分组控件应传入分组图标与标签'
);
assert.match(js, /id="\$\{kind === 'sort' \? 'registrySort' : 'registryGroupMode'\}"/, '排序/分组 id 必须保留');

// 2. 列表/方格视图切换使用既有 segmented deck，方格比例切换为 hw-btn。
assert.match(
  js,
  /class="registry-layout-switch btn-segmented-deck"/,
  '视图切换应使用既有 btn-segmented-deck 组'
);
assert.doesNotMatch(js, /registry-segment/, '旧的 registry-segment 扁平容器应移除');
assert.match(
  js,
  /<button class="hw-btn" type="button" data-registry-aspect-toggle/,
  '方格比例切换应为 hw-btn 按钮'
);

// 3. 选中/禁用态继续由 hardware-buttons.css 既有选择器承担（aria-pressed / disabled）。
assert.match(
  js,
  /data-registry-aspect-toggle aria-pressed="\$\{registryAspect === 'square'\}"/,
  '方格比例切换应携带 aria-pressed 选中态'
);
const toolbar = js.slice(js.indexOf('function renderRegistryToolbar('), js.indexOf('function renderRegistryEditableTags('));
// 【QIN-679 最小等价更新】本地自定义分组入口已移到选中浮窗；顶栏不得再以启用态
// 或禁用态保留这两颗按钮。浮窗内的出现/消失与启用条件由 qin-679 专项测试覆盖。
assert.doesNotMatch(toolbar, /data-registry-group-selected/);
assert.doesNotMatch(toolbar, /data-registry-group-remove/);
assert.doesNotMatch(toolbar, /data-registry-add-url/);
assert.match(toolbar, /<span>建议<\/span><span class="governance-topbar-count"/);
assert.match(toolbar, /workspaceContext\?\.active_workspace_id === 'ws_nas_01' \? '' : ' hidden'/);
assert.match(css, /\.registry-toolbar \[data-transfer-open\]\[hidden\] \{\s*display:none !important/);
assert.match(css, /\.registry-toolbar \.asset-search-wrap \{\s*min-width:100px; flex:0 1 105px; width:105px;/);
assert.match(css, /\.registry-toolbar :is\(\.governance-topbar-count,\[data-unassigned-count\]\) \{\s*color:var\(--faint\); font:700 var\(--gw-type-label-sm\)/);
assert.doesNotMatch(css, /\.governance-topbar-count \{[^}]*border:/);

// 4. AC4：外层搜索标签透明且无框，边框仅由输入框本身提供。
const searchWrapperStyle = css.match(
  /body\.gw-signal\.gw-page--asset-manager #assetManagerRoot \.registry-toolbar \.asset-search-wrap \{([^}]*)\}/s
);
assert.ok(searchWrapperStyle, '搜索框外层样式应由 asset-manager.css 明确控制');
assert.match(searchWrapperStyle[1], /flex: 0 1 calc\(12\.5% - 22px\) !important/);
assert.match(searchWrapperStyle[1], /min-width: 100px !important/);
assert.match(searchWrapperStyle[1], /height: 32px !important/);
assert.match(searchWrapperStyle[1], /border: 0 !important/);
assert.match(searchWrapperStyle[1], /background: transparent !important/);
assert.match(searchWrapperStyle[1], /box-shadow: none !important/);
assert.match(
  css,
  /\.registry-toolbar \.asset-search-wrap \.asset-search \{[^}]*border: 1px solid rgb\(223 195 132 \/ \.2\) !important[^}]*border-radius: 8px !important/s,
  '搜索框应只保留输入框自身的圆角边框'
);
assert.match(
  css,
  /body\.gw-signal\.gw-page--asset-manager #assetManagerRoot \.registry-toolbar \.registry-toolbar-select \{[^}]*height: 32px !important/s,
  '排序/分组标签应压回 32px 与按钮排对齐'
);
assert.match(
  css,
  /body\.gw-signal\.gw-page--asset-manager #assetManagerRoot \.registry-toolbar \.registry-layout-switch \{[^}]*padding: 3px !important/s,
  '视图切换 deck 应恢复 recessed 内衬间距'
);

// 5. 智能筛选列选中态：金色描边金字，不再整块填金。
assert.match(
  css,
  /\.registry-facet-basic\.active \{ border-color:var\(--strong\); background:var\(--soft\); color:var\(--strong\); \}/,
  '筛选行选中态应为金描边金字'
);
assert.match(
  css,
  /\.registry-tag-row\.include > button:first-child \{ border:1px solid var\(--strong\); background:var\(--soft\); color:var\(--strong\); \}/,
  '标签包含选中态应为金描边金字'
);

// 6. 浅色主题下筛选列标题不得残留近白硬编码字色。
assert.doesNotMatch(css, /#eef3ee/, 'asset-manager.css 不得残留 #eef3ee 硬编码字色');

console.log('QIN-481 asset toolbar hardware-button contracts passed');
