import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { readCssAggregate } from './css-aggregate.mjs';

// QIN-606（GitHub #720）：资产总览主卡「资产总量」与「统一资产索引」几何重叠修复。
// 静态契约：主卡徽标 em 必须携带截断三件套，使徽标在过窄时就地截断，而不是 justify-self:end 左溢压字。
// QIN-694 后：2/3 不再永远钉死，13 卡单排以固有宽扩展或横滚；徽标省略策略保留，且不得压到「资产总量」。

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const read = relativePath => readCssAggregate(root, relativePath);

const vaultCss = read('web/css/pages/asset-vault.css');
const js = [
                'web/js/modules/asset-manager/registry-session.js', 'web/js/modules/asset-manager/registry-events-structure.js', 'web/js/modules/asset-manager/registry-filters-board.js',
                'web/js/modules/asset-manager/registry-directory-settings.js', 'web/js/modules/asset-manager/registry-filters-structure.js', 'web/js/modules/asset-manager/registry-grid-tree.js',
                'web/js/modules/asset-manager/registry-tree-board.js', 'web/js/modules/asset-manager/registry-tree-group.js', 'web/js/modules/asset-manager/registry-tree-rack.js',
                'web/js/modules/asset-manager/registry-tree-tree.js', 'web/js/modules/asset-manager/registry-events-source.js', 'web/js/modules/asset-manager/registry-filters-group.js',
                'web/js/modules/asset-manager/registry-grid-folder.js', 'web/js/modules/asset-manager/registry-filters-query.js', 'web/js/modules/asset-manager/registry-filters-virtual.js',
                'web/js/modules/asset-manager/registry-tree-structure.js', 'web/js/modules/asset-manager/registry-filters-folder.js', 'web/js/modules/asset-manager/registry-tree-folder.js',
                'web/js/modules/asset-manager/registry-tree.js', 'web/js/modules/asset-manager/registry-events.js', 'web/js/modules/asset-manager/registry-filters-tree.js',
                'web/js/modules/asset-manager/registry-grid-group.js', 'web/js/modules/asset-manager/registry-filters-version.js', 'web/js/modules/asset-manager/registry-helpers.js',
                'web/js/modules/asset-manager/registry-filters.js', 'web/js/modules/asset-manager/registry-grid.js', 'web/js/modules/asset-manager/registry-grid-structure.js'
            ].map((p) => readFileSync(path.join(root, p), 'utf8')).join('\n');

// AC1/AC2 核心契约：主卡徽标截断三件套保留；右对齐锚点仍在通用 em 规则上。
const emAlign = vaultCss.match(/\.registry-stat-card em \{[^}]*justify-self: end[^}]*\}/);
assert.ok(emAlign, 'asset-vault.css 必须定义概览卡徽标 em 布局规则');
assert.match(emAlign[0], /justify-self: end/, '徽标保持右对齐锚点（justify-self: end 不被移除）');
assert.match(emAlign[0], /white-space: nowrap/, '徽标保持单行文本语义（white-space: nowrap 不被移除）');
const badgeBlock = vaultCss.match(/\.registry-stat-card\.primary em \{[^}]*\}/);
assert.ok(badgeBlock, '主卡徽标必须有独立规则');
for (const declaration of ['max-width: 100%', 'overflow: hidden', 'text-overflow: ellipsis']) {
  assert.match(badgeBlock[0], new RegExp(declaration.replace(/[:()]/g, '\\$&')), `主卡徽标规则应包含 ${declaration}（QIN-606 截断三件套）`);
}

// 布局状态护栏 1 / QIN-694：13 卡单排 + 固有最小宽，2/3 公式仅作为充裕时的收束。
const statsBlock = vaultCss.match(/\.registry-overview-stats \{([^}]*)\}/);
assert.ok(statsBlock, '必须定义统计条 grid 容器');
assert.match(statsBlock[1], /minmax\(max-content,\s*2fr\)\s+repeat\(12,\s*minmax\(max-content,\s*\.95fr\)\)/, '13 卡同排并以固有最小宽为下限');
assert.match(statsBlock[1], /2 \/ 3/, '空间充裕时仍保留 2/3 收束公式');

// 布局状态护栏 2 / QIN-694：取消窄视口主卡跨列，避免打乱 13 卡单排；名称不得再靠省略号挤字。
assert.doesNotMatch(vaultCss, /\.registry-overview-stats > \.registry-stat-card\.primary \{\s*grid-column: span 2;/, '不得再让主卡跨两列');
assert.match(vaultCss, /\.registry-stat-card small \{[^}]*min-width: max-content/, '名称须以固有宽为下限，不得再 min-width:0 挤成省略号');

// 渲染模板护栏：主卡徽标文案与三元逻辑不被本票改动（AC 范围外：文案与统计口径）。
assert.match(
  js,
  /<em>\$\{stat\.primary \? '统一资产索引' : `\$\{ratio\}%`\}<\/em>/,
  '主卡徽标渲染模板保持「统一资产索引」三元逻辑不变'
);
