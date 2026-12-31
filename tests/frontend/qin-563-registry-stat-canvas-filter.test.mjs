import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {readCssAggregate} from './css-aggregate.mjs';

// QIN-563（GitHub #636）：统计条「其他」与「画布」同排等宽、单击「画布」直接筛选全部画布资产。
// 静态契约：断言渲染模板与生效样式表的结构事实。
const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const read = relativePath => readCssAggregate(root, relativePath);

const js = ['../../web/js/modules/asset-manager.js', '../../web/js/modules/asset-manager/preview.js', '../../web/js/modules/asset-manager/preview-audio.js', '../../web/js/modules/asset-manager/preview-batch-jobs.js', '../../web/js/modules/asset-manager/preview-comfy.js', '../../web/js/modules/asset-manager/preview-document-render.js', '../../web/js/modules/asset-manager/preview-document.js', '../../web/js/modules/asset-manager/preview-events-actions.js', '../../web/js/modules/asset-manager/preview-events-render.js', '../../web/js/modules/asset-manager/preview-events.js', '../../web/js/modules/asset-manager/preview-image-editor-render.js', '../../web/js/modules/asset-manager/preview-image-editor.js', '../../web/js/modules/asset-manager/preview-image.js', '../../web/js/modules/asset-manager/preview-inspector-actions.js', '../../web/js/modules/asset-manager/preview-inspector-controls.js', '../../web/js/modules/asset-manager/preview-inspector-render.js', '../../web/js/modules/asset-manager/preview-inspector.js', '../../web/js/modules/asset-manager/preview-lightbox.js', '../../web/js/modules/asset-manager/preview-state.js', '../../web/js/modules/asset-manager/preview-video-actions.js', '../../web/js/modules/asset-manager/preview-video-render.js', '../../web/js/modules/asset-manager/preview-video-storyboard-render.js', '../../web/js/modules/asset-manager/preview-video-storyboard.js', '../../web/js/modules/asset-manager/preview-video.js', '../../web/js/modules/asset-manager/canvas-bridge.js'].map((rel) => readFileSync(new URL(rel, import.meta.url), 'utf8')).join('\n');
const vaultCss = read('web/css/pages/asset-vault.css');

// ---- AC1：统计条同排等宽 ----

// 13 卡同排：「其他」仍紧随「画布」且不再换行。QIN-694 后以固有最小宽为下限，空间充裕时主卡更宽、其余同宽。
const statsBlock = vaultCss.match(/body\.gw-signal\.gw-page--asset-manager \.registry-overview-stats \{([\s\S]*?)\n\}/);
assert.ok(statsBlock, 'asset-vault.css 必须定义概览统计网格');
assert.match(statsBlock[1], /grid-template-columns:\s*minmax\(max-content, 2fr\) repeat\(12, minmax\(max-content, \.95fr\)\);/, '统计条应为 13 卡单排，并以固有最小宽为下限');
assert.match(statsBlock[1], /--registry-stat-gap-count: 12;/, '13 列应对应 12 个间距');
// 8px 间距保持；2/3 公式仍作为空间充裕时的收束，而不再永远钉死行宽。
assert.match(statsBlock[1], /--registry-stat-gap: 8px;/, '卡间距令牌应固定为 8px');
assert.match(statsBlock[1], /gap: var\(--registry-stat-gap\);/, '卡间距必须沿用 8px 令牌');
assert.match(
  statsBlock[1],
  /calc\(\(100% - var\(--registry-stat-gap\) \* var\(--registry-stat-gap-count\)\) \* 2 \/ 3 \+ var\(--registry-stat-gap\) \* var\(--registry-stat-gap-count\)\)/,
  '空间充裕时仍使用 QIN-531 的 2/3 收束公式'
);

// 统计卡数组顺序：其他 紧随 画布。
const statsArray = js.match(/const stats = \[([\s\S]*?)\];\s*return `<section class="registry-overview-stats"/);
assert.ok(statsArray, '必须能定位统计卡数组');
const canvasPos = statsArray[1].indexOf("{id:'reference-canvas', name:'画布'");
const otherPos = statsArray[1].indexOf("{id:'other', name:'其他'");
assert.ok(canvasPos >= 0, '统计卡数组必须包含画布卡');
assert.ok(otherPos >= 0, '统计卡数组必须包含其他卡');
assert.ok(otherPos > canvasPos, '「其他」必须排在「画布」之后');

// ---- AC2：单击「画布」筛选全部画布资产 ----

// 单击分支直接进入画布资产视图并选「全部画布」，不再要求双击。
const statClickBlock = js.slice(
  js.indexOf("const registryStat = target.closest?.('[data-registry-stat]')"),
  js.indexOf("const registryFeature = target.closest?.('[data-registry-feature-toggle]')")
);
assert.ok(statClickBlock, '必须存在概览统计卡点击分支');
assert.match(statClickBlock, /category === 'reference-canvas'/, '单击分支必须识别画布统计卡');
assert.match(statClickBlock, /registryStatCategory = '';/, '离开统计条时必须清空统计分类过滤');
assert.match(statClickBlock, /activeTab = 'canvas-assets'/, '单击画布卡片应进入画布资产视图');
assert.match(statClickBlock, /activeCanvasAssetCategory = 'all';/, '单击画布卡片应筛选全部画布');
assert.match(statClickBlock, /activeCanvasAssetCanvasId = '';/, '进入全部画布时必须清空画布选择');
assert.doesNotMatch(js, /双击「画布」/, '双击提示必须移除');

// dblclick 监听不得再处理统计卡。
const dblClickOpen = js.slice(js.indexOf("root.addEventListener('dblclick'"), js.indexOf("const groupCard = event.target.closest?.('[data-registry-structure-card][data-registry-structure-type=\"group\"]')"));
assert.ok(dblClickOpen, '必须能定位 dblclick 监听');
assert.doesNotMatch(dblClickOpen, /data-registry-stat/, '双击监听不得再处理统计卡');

// 「全部画布」虚拟分类：顶置、跳过类型过滤、聚合全部画布、默认落地跳过。
assert.match(js, /const all = \{\s*\n\s*id:'all',\s*\n\s*name:'全部画布',/, '画布资产分类必须定义「全部画布」虚拟分类');
assert.match(js, /return \[all, \.\.\.cats\];/, '「全部画布」必须顶置在分类列表首位');
assert.match(js, /activeCanvasAssetCategory !== 'all' && \(item\.canvas_kind \|\| 'classic'\) !== activeCanvasAssetCategory/, '全部画布不得按画布类型过滤资产');
assert.match(js, /if\(categoryId === 'all'\)\{\s*\n\s*return \(Array\.isArray\(canvasAssetsData\.canvases\)/, '全部画布必须返回全部画布列表');
assert.match(js, /const cats = canvasAssetCategories\(\)\.filter\(cat => cat\.id !== 'all'\);/, '默认落地分类必须跳过「全部画布」');

// ---- AC2 树兜底：「全部画布」接入实活系统树 ----

// 系统树「画布资产」节点挂画布分类子分支（收窄口径后 AC2 的实活 UI 承载点）。
assert.match(js, /function renderAssetTreeCanvasBoardNode\(board\)\{/, '必须存在画布资产树节点渲染函数');
assert.match(
  js,
  /if\(board\.id === 'canvas-assets'\) return renderAssetTreeCanvasBoardNode\(board\);/,
  '系统树必须为「画布资产」节点挂画布分类子分支'
);
assert.match(js, /function renderAssetTreeCanvasBranch\(\)\{/, '必须存在画布分类子分支渲染函数');
assert.match(js, /`system:canvas-assets:cat:\$\{cat\.id\}`/, '分类子节点 key 必须挂在「画布资产」节点之下');
assert.match(js, /system:canvas-assets:cat:\$\{cat\.id\}:canvas:\$\{canvas\.canvas_id \|\| canvas\.id\}/, '分类下必须列画布子行');
assert.match(js, /count:catCanvases\.length/, '分类节点计数必须本地推导画布数（不依赖 API canvas_count 字段）');
assert.match(js, /\(canvas\.canvas_id \|\| canvas\.id\) === activeCanvasAssetCanvasId/, '画布聚焦必须兼容 canvas_id 稳定字段');

// 树节点点击分发：分类子节点进入画布资产视图并筛选该分类；画布子行聚焦单个画布。
assert.match(js, /value\.startsWith\('system:canvas-assets:cat:'\)/, '树点击分发必须处理画布分类子节点');
assert.match(js, /const canvasSep = body\.indexOf\(':canvas:'\);/, '分发必须区分分类节点与画布子行');
assert.match(js, /assetTreeSelectedKey = 'system:canvas-assets:cat:all';/, '统计卡单击「画布」必须同步树选中态到「全部画布」子节点');
