// 回归测试：素材画布背景对齐智能画布（暗/亮双主题）+ 字体库页嵌入态单列全宽排版 + 画布资产页工具栏单行对齐与多余大括号清理
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';

const assetManagerCss = readFileSync(new URL('../../web/css/pages/asset-manager.css', import.meta.url), 'utf8');
const assetVaultCss = readFileSync(new URL('../../web/css/pages/asset-vault.css', import.meta.url), 'utf8');
const mediaCanvasJs = readFileSync(new URL('../../web/js/modules/asset-manager/media-canvas.js', import.meta.url), 'utf8');
const canvasBridgeJs = readFileSync(new URL('../../web/js/modules/asset-manager/canvas-bridge.js', import.meta.url), 'utf8');
const assetManagerJs = readFileSync(new URL('../../web/js/modules/asset-manager.js', import.meta.url), 'utf8');

test('素材详情与参考画布暗色背景统一对齐智能画布 24px 细格，清除旧绿灰底色', () => {
    assert.match(
        assetManagerCss,
        /\.asset-detail-stage \{[^}]*background:rgb\(8 10 14\);/,
        '资产详情预览舞台应使用智能画布深色底 rgb(8 10 14)'
    );
    assert.match(
        assetManagerCss,
        /\.asset-detail-stage::before \{[^}]*linear-gradient\(to right,rgb\(255 255 255 \/ \.026\) 1px,transparent 1px\),linear-gradient\(to bottom,rgb\(255 255 255 \/ \.026\) 1px,transparent 1px\);[^}]*background-size:24px 24px;/,
        '资产详情预览舞台网格应统一为智能画布 24px 24px 细格'
    );
    assert.match(
        assetManagerCss,
        /\.asset-detail-media-canvas-stage \{[^}]*background:rgb\(8 10 14\);/,
        '参考/媒体画布外层舞台底色应统一为 rgb(8 10 14)'
    );
    assert.match(
        assetManagerCss,
        /\.asset-detail-media-canvas-grid \{[^}]*background-color:rgb\(8 10 14\);[^}]*linear-gradient\(to right,rgb\(255 255 255 \/ \.026\) 1px,transparent 1px\),linear-gradient\(to bottom,rgb\(255 255 255 \/ \.026\) 1px,transparent 1px\);[^}]*background-size:24px 24px;/,
        '参考/媒体画布网格应统一为智能画布单层 24px 细格'
    );
    assert.doesNotMatch(
        assetManagerCss,
        /\.asset-detail-(?:stage|media-canvas-stage)\s*\{[^}]*#171a18/,
        '资产详情与媒体画布舞台不得残留旧绿灰 #171a18'
    );
    assert.match(
        mediaCanvasJs,
        /const gridSize = `\$\{24\*scale\}px \$\{24\*scale\}px,\$\{24\*scale\}px \$\{24\*scale\}px`;/,
        '参考画布初始化网格缩放步进必须对齐 24*scale 双层'
    );
    assert.match(
        mediaCanvasJs,
        /grid\.style\.backgroundSize = `\$\{24\*scale\}px \$\{24\*scale\}px,\$\{24\*scale\}px \$\{24\*scale\}px`;/,
        '参考画布动态缩放网格步进必须对齐 24*scale 双层'
    );
});

test('素材详情与参考画布亮色背景同步对齐智能画布暖白底与暖灰细格', () => {
    assert.match(
        assetVaultCss,
        /html\[data-theme="light"\] \.asset-detail-stage,\s*html\[data-theme="light"\] \.asset-detail-media-canvas-stage,\s*html\[data-theme="light"\] \.asset-detail-audio-stage \{\s*background-color: var\(--chassis-bg\) !important;/,
        '亮色主题下素材详情与媒体画布舞台应使用 var(--chassis-bg)'
    );
    assert.match(
        assetVaultCss,
        /html\[data-theme="light"\] \.asset-detail-stage::before \{\s*background-image:\s*linear-gradient\(to right, rgb\(45 42 34 \/ \.06\) 1px, transparent 1px\),\s*linear-gradient\(to bottom, rgb\(45 42 34 \/ \.06\) 1px, transparent 1px\) !important;/,
        '亮色主题下详情舞台网格应与智能画布暖灰细格一致'
    );
    assert.match(
        assetVaultCss,
        /html\[data-theme="light"\] \.asset-detail-media-canvas-grid \{\s*background-color: var\(--chassis-bg\) !important;\s*background-image:\s*linear-gradient\(to right, rgb\(45 42 34 \/ \.06\) 1px, transparent 1px\),\s*linear-gradient\(to bottom, rgb\(45 42 34 \/ \.06\) 1px, transparent 1px\) !important;/,
        '亮色主题下参考/媒体画布网格应与智能画布暖灰细格一致'
    );
});

test('字体库页嵌入态首列收零且无第三列空轨，宽窄屏排版齐平且加载初态副标题不重复', () => {
    assert.match(
        assetVaultCss,
        /#assetManagerRoot:not\(\.asset-manager-root-registry\):not\(\.asset-manager-root-library\):not\(\.asset-manager-root-page-scripts\):not\(\.asset-manager-root-page-projects\):not\(\.asset-manager-root-page-prompts\):not\(\.asset-manager-root-page-lut\):not\(\.asset-manager-root-page-canvas-assets\):not\(\.asset-manager-root-page-workflows\):not\(\.asset-manager-root-page-inbox\):not\(\.asset-manager-root-page-fonts\)/,
        '三列兜底选择器必须排除 .asset-manager-root-page-fonts'
    );
    assert.match(
        assetVaultCss,
        /html\.vault-shell-embedded body\.gw-signal\.gw-page--asset-manager #assetManagerRoot\.asset-manager-root-page-fonts \{[\s\S]*?grid-template-columns: 0 minmax\(0,1fr\) !important;/,
        '宽屏嵌入态字体库必须收为零宽首列与单内容列'
    );
    assert.match(
        assetVaultCss,
        /@media \(max-width: 900px\)[\s\S]*?#assetManagerRoot\.asset-manager-root-page-fonts \{[\s\S]*?grid-template-columns: minmax\(0,1fr\) !important;\s*grid-template-rows: auto auto minmax\(360px,1fr\) !important;/,
        '窄屏嵌入态字体库必须显式覆盖为单列 3 行'
    );
    assert.match(
        assetVaultCss,
        /@media \(max-width: 900px\)[\s\S]*?#assetManagerRoot\.asset-manager-root-page-fonts > :is\(\.asset-panel\.asset-content,\.asset-fonts-content\) \{\s*grid-column: 1 !important;\s*grid-row: 3 !important;\s*\}/,
        '窄屏嵌入态字体库内容区须提升至第 3 行第 1 列'
    );
    assert.match(
        assetManagerJs,
        /else if\(activeTab === 'fonts'\)\{\s*toolbarTitle = '字体库';\s*toolbarSubtitle = '正在读取字库索引…';/,
        '字体库加载初态副标题不得与主标题重复为「字体库 字体库」'
    );
});

test('画布资产页移除多余花括号，且排序下拉外壳在工具栏保持紧凑单行同高对齐', () => {
    assert.doesNotMatch(
        canvasBridgeJs,
        /\$\{renderAssetTreePanel\(\)\}\}/,
        'canvas-bridge.js 不得存在多余右花括号渲染匿名网格文本节点'
    );
    assert.match(
        canvasBridgeJs,
        /<select id="canvasAssetSort" class="manage-select canvas-sort-select" style="width:124px;" title="排序方法">/,
        '#canvasAssetSort 须显式声明 124px 宽度供 GWNativeSelect 同步外层容器宽度'
    );
    assert.match(
        assetManagerCss,
        /\.content-toolbar \.asset-tools > \.gw-select-shell \{ flex:0 0 auto; width:auto; min-width:112px; max-width:180px; \}/,
        'asset-manager.css 工具栏内下拉外壳不得占满整行宽度'
    );
    assert.match(
        assetVaultCss,
        /\.content-toolbar \.asset-tools > \.gw-select-shell > \.gw-select-trigger \{ min-height: 32px; height: 32px; padding: 0 10px; \}/,
        'asset-vault.css 工具栏内下拉触发器高度应与同排按钮/搜索框齐平'
    );
});

test('QIN-824 LUT 详情查看器暗色对齐黑金标准：无米绿浅底与橙红硬编码，主名称 14/22，选中态香槟金', () => {
    const lutRules = assetManagerCss.split(/\r?\n/).filter(line => /^\.asset-detail-lut-/.test(line));
    assert.ok(lutRules.length >= 40, 'LUT 详情查看器规则块不应缺失');
    const joined = lutRules.join('\n');
    assert.equal((joined.match(/#[0-9a-fA-F]{6}\b/g) || []).length, 0, 'LUT 详情规则禁止裸 6 位 hex（须消费令牌或 rgb()）');
    for (const legacy of ['#f05a32', '#1f2923', '#d6ded3', '#eef2ea', '#151917', '#0f1310']) {
        assert.ok(!joined.includes(legacy), `LUT 详情规则不得残留旧色 ${legacy}`);
    }
    assert.match(
        assetManagerCss,
        /\.asset-detail-lut-item strong \{[^}]*font-size:var\(--gw-type-body-md\);[^}]*font-weight:var\(--gw-weight-medium\);/,
        '同库 LUT 列表主名称应为 14/22/500'
    );
    assert.match(
        assetManagerCss,
        /\.asset-detail-lut-item\.is-active \{[^}]*border-color:var\(--gold-primary\);[^}]*background:rgb\(223 195 132 \/ \.12\);/,
        '选中项应为香槟金描边 + 淡金底'
    );
    assert.match(
        assetManagerCss,
        /\.asset-detail-lut-stage \{[^}]*background:var\(--panel\);/,
        '样片舞台应使用暗色面板令牌，不再是米绿浅底'
    );
    assert.match(
        assetManagerCss,
        /\.asset-detail-lut-strength input\[type="range"\] \{[^}]*accent-color:var\(--gold-primary\);/,
        '强度滑杆强调色应为香槟金令牌'
    );
    assert.match(
        assetVaultCss,
        /html\[data-theme="light"\] \.asset-detail-lut-stage \{/,
        '亮色主题既有 QIN-783 LUT 覆盖规则不得丢失'
    );
});