import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { extractCssBlocks, readCssAggregate } from './css-aggregate.mjs';

// QIN-531（GitHub #577）：统一资产库顶栏概览卡片双行紧凑化、画布全量整合、
// 排序/分组一体化下拉胶囊。静态契约：断言渲染模板与生效样式表的结构事实。
const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const read = relativePath => readCssAggregate(root, relativePath);

const js = [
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
const managerCss = read('web/css/pages/asset-manager.css');
const vaultCss = read('web/css/pages/asset-vault.css');

const statBlocks = extractCssBlocks(vaultCss, /\.registry-stat-card\s*\{/g);
const statBlock = statBlocks.length > 0 ? [statBlocks[0].full, statBlocks[0].body] : null;
assert.ok(statBlock, 'asset-vault.css 必须定义概览卡片布局块');

// AC1：卡片收窄为 2 行紧凑网格，min-height 落在 42px~46px 区间。
assert.match(statBlock[1], /grid-template-rows:\s*auto auto;/, '概览卡片应为 2 行网格');
assert.match(
  statBlock[1],
  /min-height:\s*(4[2-6])px !important;/,
  '概览卡片 min-height 应落在 42px~46px 区间'
);
assert.doesNotMatch(statBlock[1], /grid-template-rows:\s*14px 25px 4px;/, '旧的 3 行堆叠必须移除');

// AC2：第 1 行 = 名称 + 占比，第 2 行 = 图标 + 数量 + 进度条。
assert.match(
  vaultCss,
  /\.registry-stat-card small \{ grid-area: 1 \/ 1 \/ 2 \/ 3;/,
  '名称应落在第 1 行左侧'
);
assert.match(
  vaultCss,
  /\.registry-stat-card em \{ grid-area: 1 \/ 3 \/ 2 \/ 4;[^}]*justify-self: end;/,
  '占比应靠第 1 行右侧'
);
assert.match(
  vaultCss,
  /\.registry-stat-icon \{ grid-area: 2 \/ 1 \/ 3 \/ 2;/,
  '图标应落在第 2 行行首'
);
assert.match(
  vaultCss,
  /\.registry-stat-card strong \{ grid-area: 2 \/ 2 \/ 3 \/ 3;[^}]*font-variant-numeric: tabular-nums;/,
  '数量应为第 2 行等宽数字'
);
assert.match(
  vaultCss,
  /\.registry-stat-meter \{ grid-area: 2 \/ 3 \/ 3 \/ 4;/,
  '进度条应落在第 2 行右侧并自适应拉伸'
);
// 资产总量卡片保留索引提示，颜色遵循 QIN-538。
assert.match(js, /<em>\$\{stat\.primary \? '统一资产索引' : `\$\{ratio\}%`\}<\/em>/, '资产总量卡片应保留统一资产索引徽标');
assert.doesNotMatch(vaultCss, /\.registry-stat-card\.primary em \{[^}]*background:/s, '徽标不再使用金底');

// AC3：细进度条 + 深凹槽底轨 + 水平高光渐变填充。
const meterTrack = vaultCss.match(/\.registry-stat-meter \{([^}]*)\}/);
assert.ok(meterTrack, '必须定义进度条底轨');
assert.match(meterTrack[1], /height: 4px;/, '进度条高度应为 4px');
assert.match(meterTrack[1], /box-shadow: inset/, '底轨应有内凹阴影');
const meterFill = vaultCss.match(/\.registry-stat-meter > span \{([^}]*)\}/);
assert.ok(meterFill, '必须定义进度条填充');
assert.match(meterFill[1], /linear-gradient\(90deg/, '填充应为水平高光渐变');
assert.match(meterFill[1], /box-shadow: 0 0 6px/, '填充应带微光阴影');

// AC4：参考画布更名为画布、统计全量画布、恢复图标与进度条。
assert.match(js, /\{id:'reference-canvas', name:'画布', value:canvasTotal, icon:'map'\}/, '画布卡片应更名并统计全量画布');
assert.match(
  js,
  /const canvasTotal = Array\.isArray\(canvasAssetsData\.canvases\) \? canvasAssetsData\.canvases\.length : 0;/,
  '画布数量应取 canvasAssetsData.canvases 全量长度'
);
assert.doesNotMatch(js, /filter\(item => \(item\.kind \|\| 'classic'\) === 'reference'\)/, '不得再只过滤参考画布');
assert.doesNotMatch(vaultCss, /\[data-registry-stat="reference-canvas"\][^{]*\{[^}]*display:\s*none/, '画布卡片不得隐藏');

// AC5：排序/分组收口在同一胶囊内（前缀标签 + 当前值），下拉改为自绘 listbox。
assert.match(
  js,
  /renderRegistrySelectCapsule\(\{kind:'sort', icon:'arrow-down-wide-narrow', label:'排序'\}\)/,
  '排序控件应由统一胶囊渲染函数产出'
);
assert.match(
  js,
  /renderRegistrySelectCapsule\(\{kind:'group', icon:'layers', label:'分组'\}\)/,
  '分组控件应由统一胶囊渲染函数产出'
);
assert.match(
  js,
  /<label class="hw-btn registry-toolbar-select" data-registry-select-capsule="\$\{kind\}"><i data-lucide="\$\{icon\}"><\/i><span>\$\{label\}<\/span>/,
  '胶囊应保留 hw-btn 材质、图标在前、标签在后的结构'
);
assert.match(js, /\$\{kind === 'sort' \? 'registrySort' : 'registryGroupMode'\}/, '排序/分组 id 必须保留');
assert.match(js, /class="registry-select-menu" role="listbox"/, '下拉应为自绘 listbox 菜单');
assert.doesNotMatch(js, /registry-select-caret/, '向下三角箭头必须删除');
assert.doesNotMatch(js, /class="asset-sort-select"/, '原生 select 必须移除（系统下拉无法控制圆角与蓝底）');
assert.match(js, /toggleRegistrySelectMenu\(/, '点击胶囊应由自绘菜单开关接管');
assert.doesNotMatch(js, /showPicker/, '不得再调起原生选择菜单');
assert.match(
  managerCss,
  /\.registry-toolbar-select \{[\s\S]*?border: 1px solid var\(--vault-line\) !important;[\s\S]*?border-radius: 7px !important;[\s\S]*?background: linear-gradient\(180deg,var\(--vault-top\),var\(--vault-bottom\)\) !important;/,
  '胶囊应与工具栏其它按钮同用扁平底板（与概览卡材质对调）'
);
assert.match(
  managerCss,
  /\.registry-toolbar-select \.registry-select-trigger \{[\s\S]*?border: 0 !important;[\s\S]*?background: transparent !important;/,
  '触发器必须去框透明，视觉上并入胶囊'
);
assert.match(
  managerCss,
  /\.registry-toolbar-select \.registry-select-menu \{[\s\S]*?border-radius: 10px;/,
  '下拉菜单必须为圆角'
);
assert.match(
  managerCss,
  /\.registry-select-option:is\(:hover,:focus-visible\) \{\s*background: rgb\(223 195 132 \/ \.14\) !important;/,
  '选项悬浮应为淡金底，不得出现系统蓝'
);
assert.match(
  managerCss,
  /:is\(\.registry-select-trigger,\.registry-select-option\):is\(:focus,:focus-visible\) \{[\s\S]*?outline: none !important;/,
  '触发器与选项不得出现焦点方框'
);
assert.doesNotMatch(managerCss, /registry-select-caret/, '三角箭头样式必须移除');

// AC7：概览卡与工具栏按钮互换材质——卡片接管键帽（上亮下暗 + 顶部高光 + 落影），
// 工具栏按钮与下拉胶囊接管卡片原本的扁平底板（细边框 + 单像素内高光 + 极轻落影）。
assert.match(statBlock[1], /border-top-color: rgb\(255 255 255 \/ \.18\) !important;/, '概览卡应带键帽顶部高光边');
assert.match(
  statBlock[1],
  /background: linear-gradient\(180deg,#1e222d 0%,#11131a 100%\) !important;/,
  '概览卡应使用键帽上亮下暗渐变'
);
assert.match(
  statBlock[1],
  /box-shadow: inset 0 1px 0 rgb\(255 255 255 \/ \.14\), 0 4px 8px rgb\(0 0 0 \/ \.75\)/,
  '概览卡应带键帽内高光与落影'
);
assert.doesNotMatch(
  statBlock[1],
  /background: linear-gradient\(180deg,var\(--vault-top\),var\(--vault-bottom\)\)/,
  '概览卡不得再使用扁平底板（已与工具栏按钮对调）'
);
const toolbarButtonBlocks = extractCssBlocks(vaultCss, /\.registry-toolbar \.hw-btn:not\(\.btn-segmented-item\)\s*\{/g);
const toolbarButtonBlock = toolbarButtonBlocks.length > 0 ? [toolbarButtonBlocks[0].full, toolbarButtonBlocks[0].body] : null;
assert.ok(toolbarButtonBlock, 'asset-vault.css 必须定义工具栏按钮的扁平底板');
assert.match(toolbarButtonBlock[1], /border: 1px solid var\(--vault-line\) !important;/, '工具栏按钮应用细边框');
assert.match(
  toolbarButtonBlock[1],
  /background: linear-gradient\(180deg,var\(--vault-top\),var\(--vault-bottom\)\) !important;/,
  '工具栏按钮应使用概览卡原本的扁平渐变底'
);
assert.match(toolbarButtonBlock[1], /box-shadow: inset 0 1px rgb\(255 255 255 \/ \.045\), 0 1px 2px/, '工具栏按钮应保留单像素内高光与轻落影');
assert.doesNotMatch(toolbarButtonBlock[1], /#1e222d/, '工具栏按钮不得再使用键帽渐变（已与概览卡对调）');
assert.match(
  vaultCss,
  /html\[data-theme="light"\] body\.gw-signal\.gw-page--asset-manager \.registry-stat-card \{\n\s*border: 1px solid rgb\(31 41 55 \/ \.26\) !important;/,
  '浅色主题下概览卡应同样换成有边界的立体卡面'
);

// AC6：【QIN-563 更新】「画布」卡片单击即筛选全部画布资产（QIN-531 的双击交互已按 QIN-563 移除）。
const statClickStart = js.indexOf("if(category === 'reference-canvas'){");
const statClickBlock = js.slice(
  statClickStart,
  js.indexOf('saveAssetTreeState();', statClickStart)
);
assert.ok(statClickBlock, '必须存在概览卡片点击分支');
assert.match(statClickBlock, /category === 'reference-canvas'/, '单击分支必须识别画布统计卡');
assert.match(statClickBlock, /setActiveTabValue\('canvas-assets'\)/, '单击画布卡片应进入画布资产视图');
assert.match(statClickBlock, /setActiveCanvasAssetCategory\('all'\);/, '单击画布卡片应筛选全部画布');
assert.doesNotMatch(js, /双击「画布」/, '双击提示必须移除');
const dblClickOpen = js.slice(js.indexOf("root.addEventListener('dblclick'"), js.indexOf("const groupCard = event.target.closest?.('[data-registry-structure-card][data-registry-structure-type=\"group\"]')"));
assert.doesNotMatch(dblClickOpen, /data-registry-stat/, '双击监听不得再处理统计卡');

// AC8 / QIN-694：卡间距 8px 与左对齐保持不变。2/3 公式只作为 I ≤ T 时的视觉收束，
// 并与固有宽、100% 组成三种行宽模式；13 卡保持单排，不再在 1200/480 断点折成 4/2 列。
const statsBlocks = extractCssBlocks(vaultCss, /body\.gw-signal\.gw-page--asset-manager \.registry-overview-stats\s*\{/g);
const statsBlock = statsBlocks.length > 0 ? [statsBlocks.map((b) => b.full).join('\n'), statsBlocks.map((b) => b.body).join('\n')] : null;
assert.ok(statsBlock, 'asset-vault.css 必须定义概览统计网格');
assert.match(statsBlock[1], /--registry-stat-gap: 8px;/, '卡间距令牌应固定为 8px');
assert.match(statsBlock[1], /--registry-stat-gap-count: 12;/, '13 卡同排应对应 12 个间距');
assert.match(statsBlock[1], /gap: var\(--registry-stat-gap\);/, '卡间距必须沿用 8px，不得随宽度一起缩放');
assert.match(
  statsBlock[1],
  /calc\(\(100% - var\(--registry-stat-gap\) \* var\(--registry-stat-gap-count\)\) \* 2 \/ 3 \+ var\(--registry-stat-gap\) \* var\(--registry-stat-gap-count\)\)/,
  '空间充裕时仍使用「扣掉 gap 再乘 2/3、再把 gap 加回」的收束公式'
);
assert.match(statsBlock[1], /max-content/, '行宽须能按固有宽扩展');
assert.match(statsBlock[1], /overflow-x:\s*auto/, '固有宽超过内容区时须横向滚动');
assert.match(statsBlock[1], /minmax\(max-content,\s*2fr\)\s+repeat\(12,\s*minmax\(max-content,\s*\.95fr\)\)/, '13 卡单排且以固有最小宽为下限');
assert.match(statsBlock[1], /margin-inline: 0 auto;/, '整排必须向左对齐');
assert.doesNotMatch(vaultCss, /--registry-stat-gap-count:\s*3;/, '不得再把统计条折成 4 列');
assert.doesNotMatch(vaultCss, /--registry-stat-gap-count:\s*1;/, '不得再把统计条折成 2 列');

// QIN-538：选中描边、淡底使用类型色，数字和标签保持中性。
assert.match(vaultCss, /\.registry-stat-card\.active \{\s*border-color: var\(--stat-type-color\) !important;/);
assert.match(vaultCss, /\.registry-stat-card\.is-empty \{ opacity: \.5; \}/);
assert.match(js, /Number\(stat\.value \|\| 0\) === 0 \? 'is-empty'/);
const kinds = ['image','video','audio','font','model','text','document','workflow','project_file','other'];
const cssDir = path.join(root, 'web/css');
function cssFiles(dir) {
  return readdirSync(dir, {withFileTypes: true}).flatMap(entry => entry.isDirectory() ? cssFiles(path.join(dir, entry.name)) : entry.name.endsWith('.css') ? [path.join(dir, entry.name)] : []);
}
const definitions = cssFiles(cssDir).flatMap(file => [...readFileSync(file, 'utf8').matchAll(/--asset-type-(image|video|audio|font|model|text|document|workflow|project_file|other)\s*:/g)].map(match => ({kind: match[1], file})));
for (const kind of kinds) {
  const found = definitions.filter(item => item.kind === kind);
  assert.equal(found.length, 1, `${kind} 类型色必须仅定义一次`);
  assert.equal(path.relative(root, found[0].file).replaceAll('\\', '/'), 'web/css/base/hardware-tokens.css');
}

// AC10：材质对调不得吃掉工具栏按钮的常驻激活态（「方格」用 aria-pressed、「简洁」用 .is-active）。
// 只高亮描边与文字/图标，按钮底色保持普通按键的扁平底板——整块变金底属于过度高亮。
const toolbarActiveBlocks = extractCssBlocks(
  vaultCss,
  /body\.gw-signal\.gw-page--asset-manager \.registry-toolbar \.hw-btn:not\(\.btn-segmented-item\):is\(\.is-active,\.engaged,\[aria-pressed="true"\]\)\s*\{/g,
);
const toolbarActive = toolbarActiveBlocks.length > 0 ? [toolbarActiveBlocks[0].full, toolbarActiveBlocks[0].body] : null;
assert.ok(toolbarActive, 'asset-vault.css 必须定义工具栏按钮的常驻激活态');
assert.match(toolbarActive[1], /border-color: var\(--vault-accent\) !important;/, '激活态应把描边转金');
assert.match(toolbarActive[1], /color: var\(--vault-gold\) !important;/, '激活态应把文字与图标转金');
assert.doesNotMatch(toolbarActive[1], /background/, '激活态只高亮描边与文字图标，不得整块改底色');
const lightToolbarActiveBlocks = extractCssBlocks(
  vaultCss,
  /html\[data-theme="light"\][^{]*\.registry-toolbar \.hw-btn:not\(\.btn-segmented-item\):is\(\.is-active,\.engaged,\[aria-pressed="true"\]\)\s*\{/g,
);
const lightToolbarActive = lightToolbarActiveBlocks.length > 0 ? [lightToolbarActiveBlocks[0].full, lightToolbarActiveBlocks[0].body] : null;
assert.ok(lightToolbarActive, '浅色主题下工具栏按钮也必须有常驻激活态');
assert.match(lightToolbarActive[1], /border-color: var\(--vault-gold\) !important;/, '浅色主题激活态应把描边转金');
assert.match(lightToolbarActive[1], /color: var\(--vault-gold\) !important;/, '浅色主题激活态应把文字与图标转金');
assert.doesNotMatch(lightToolbarActive[1], /background/, '浅色主题激活态同样不得整块改底色');
assert.ok(
  vaultCss.indexOf('.hw-btn:not(.btn-segmented-item):is(.is-active') >
    vaultCss.indexOf('.hw-btn:not(.btn-segmented-item):is(:hover,:focus-visible)'),
  '激活态规则必须排在 hover 规则之后，悬浮激活按钮时才不会被抢回普通文字色'
);

console.log('QIN-531 asset topbar/toolbar contracts passed');
