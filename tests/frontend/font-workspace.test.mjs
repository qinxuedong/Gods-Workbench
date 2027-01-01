/**
 * QIN-707（GitHub #941）：字体库独立工作区前端源码与入口契约护栏。
 *
 * 断言面：
 * - AC1：renderFontsManager 首段接入 renderAssetTreePanel 与三栏容器；顶部「全部字库（Browse）/ 已安装（Installed）」双页签与顶部搜索框；主文件共享入口（看板/机架/左树/延迟域/统计卡）；
 * - AC3：虚拟滚动与 FontFace 代际/离页释放；FontFace 仅按当前渲染窗口（fontsRenderedRange）调度；
 * - AC4：详情浮层 GW-UI-FW-01 标记、可变轴、文字系统、无值「未标注」；点击列表行/键盘打开详情；
 * - 聚合选型 (b)：fonts.js 不进入 QIN-591 聚合序列；
 * - 卫生登记：issue-941 分片与 node-files.txt。
 */
import assert from 'node:assert/strict';
import {existsSync, readFileSync} from 'node:fs';
import test from 'node:test';
import { readCssAggregate } from './css-aggregate.mjs';

const FONTS = readFileSync(
    new URL('../../web/js/modules/asset-manager/fonts.js', import.meta.url),
    'utf8'
);
const MAIN = [
    '../../web/js/modules/asset-manager.js',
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
const CSS = readCssAggregate(new URL('../../web/css/pages/asset-manager.css', import.meta.url));
const NODE_FILES = readFileSync(new URL('./node-files.txt', import.meta.url), 'utf8');
const SHARD_URL = new URL('../hygiene/fixtures/admissions/issue-941.json', import.meta.url);

function functionSource(text, name) {
    let start = text.indexOf(`function ${name}(`);
    if (start < 0) start = text.indexOf(`async function ${name}(`);
    assert.ok(start >= 0, `缺少函数：${name}`);
    let depth = 0;
    for (let index = text.indexOf('{', start); index < text.length; index += 1) {
        if (text[index] === '{') depth += 1;
        else if (text[index] === '}') {
            depth -= 1;
            if (depth === 0) return text.slice(start, index + 1);
        }
    }
    assert.fail(`函数未闭合：${name}`);
}

test('AC1: renderFontsManager 首段接入共享左树与三栏容器，顶层零 DOM 依赖', () => {
    const render = functionSource(FONTS, 'renderFontsManager');
    assert.match(render, /renderAssetTreePanel\(\)/, '字体工作区首段必须接入共享左树面板');
    assert.match(render, /asset-fonts-layout/, '必须输出三栏布局容器');
    assert.match(FONTS, /asset-fonts-filters/, '必须包含中栏筛选栏');
    assert.match(FONTS, /asset-fonts-stage-panel/, '必须包含右栏样张舞台');
    assert.match(FONTS, /data-fonts-workspace/, '必须包含字体工作区根节点');
    assert.match(FONTS, /data-fonts-stage-scroll/, '必须包含虚拟滚动舞台容器');
    const renderTopbar = functionSource(FONTS, 'renderFontsTopbarMarkup');
    assert.match(renderTopbar, /data-fonts-topbar/, '工作区顶部必须渲染页签/搜索顶栏');
    assert.match(renderTopbar, /data-fonts-tab="\$\{escapeAttr\(tab\.id\)\}"/, '顶部双页签须由 FONTS_TABS 输出稳定标记');
    assert.match(FONTS, /const FONTS_TABS = \[[\s\S]*?id: 'browse'[\s\S]*?id: 'installed'/, '顶部页签必须为 Browse/Installed');
    assert.match(renderTopbar, /data-fonts-search/, '顶部必须包含按家族名称实时搜索框');
    assert.match(functionSource(FONTS, 'renderFontsManager'), /renderFontsTopbarMarkup\(\)/, '工作区须渲染顶部页签/搜索栏');
    assert.match(functionSource(FONTS, 'setFontsTab'), /fontsFilters\.show = 'installed'/, '顶部已安装页签须与显示筛选同步');
    assert.match(functionSource(FONTS, 'setFontsShow'), /fontsTab = fontsFilters\.show === 'installed' \? 'installed' : 'browse'/, '左侧显示筛选须回写顶部页签选中态');
    assert.match(functionSource(FONTS, 'handleFontsClick'), /data-fonts-tab/, '顶部页签点击必须可切换');

    const topLevel = FONTS.slice(0, FONTS.indexOf('\nfunction fontsCssName'))
        .replace(/\/\*[\s\S]*?\*\//g, '')
        .replace(/\/\/[^\n]*/g, '');
    for (const banned of [/\bdocument\b/, /\bwindow\b/, /\bFontFace\b/, /\blocalStorage\b/]) {
        assert.doesNotMatch(
            topLevel,
            banned,
            `顶层必须保持 Node 无 DOM 可 import，不得访问 ${banned}`
        );
    }
    assert.match(
        FONTS,
        /GW_DEFERRED\['fonts'\]\s*=\s*\{[\s\S]*?cancelFontsAsyncOperations,[\s\S]*?openFontFamilyDetail,[\s\S]*?renderFontsManager,[\s\S]*?\};/,
        '必须注册 fonts 域函数面（cancelFontsAsyncOperations/openFontFamilyDetail/renderFontsManager）'
    );
});

test('AC1: 主文件共享入口（看板/机架/左树/入口键/延迟域/统计卡/离页清理）全部就位', () => {
    assert.match(
        MAIN,
        /const SYSTEM_ASSET_BOARDS = \[[\s\S]*?\{id:'lut'[^\n]*\n\s*\{id:'fonts', name:'字体库', icon:'type', system:true\},\s*\{id:'canvas-assets'/,
        '字体库看板须排在 LUT 之后、画布资产之前'
    );
    assert.match(
        MAIN,
        /const SYSTEM_BOARD_RACK_TABS = \['scripts','projects','workflows','prompts','lut','fonts','canvas-assets'\];/,
        '机架外壳覆盖清单须包含 fonts'
    );
    assert.match(
        functionSource(MAIN, 'assetTreeSystemBoards'),
        /\['scripts', 'canvas-assets', 'prompts', 'fonts'\]/,
        '左树系统节点须包含字体库且排在末位'
    );
    const entryKey = functionSource(MAIN, 'gwAssetTreeEntryKey');
    assert.match(entryKey, /if\(board && board\.system\) return `system:\$\{board\.id\}`;/, '系统看板入口键统一返回 system:<id>');
    assert.match(
        MAIN,
        /'fonts': \(\) => import\('\.\/asset-manager\/fonts\.js'\),/,
        'GW_DOMAIN_LOADERS 须注册第 15 个延后域 fonts'
    );
    assert.match(
        functionSource(MAIN, 'renderActiveAssetView'),
        /else if\(activeTab === 'fonts'\) runAssetViewRenderer\(viewSeq, 'fonts', gwLoad\('fonts'\), m => m\.renderFontsManager\(\)\);/,
        'renderActiveAssetView 须延迟加载 fonts 域'
    );
    const renderMain = functionSource(MAIN, 'render');
    assert.match(
        renderMain,
        /if\(lastRenderedAssetTab === 'fonts' && activeTab !== 'fonts'\)\{\s*\n\s*GW_DEFERRED\.fonts\?\.cancelFontsAsyncOperations\?\.\(\);/,
        '离页必须清理字体域异步任务'
    );
    assert.match(renderMain, /asset-manager-root-fonts/, 'root.className 须带字体页签标记类');
    assert.match(
        functionSource(MAIN, 'renderRegistryOverviewStats'),
        /stat\.id === 'font'\s*\n\s*\? activeTab === 'fonts'/,
        '字体统计卡选中态须跟随 fonts 页签'
    );
    assert.match(
        functionSource(MAIN, 'handleRegistryFontClicks'),
        /if\(category === 'font'\)\{[\s\S]*?setActiveTabValue\('fonts'\);[\s\S]*?saveAssetTreeState\(\);[\s\S]*?render\(\);[\s\S]*?return;/,
        '字体统计卡点击须进入独立字体库工作区并持久化树状态'
    );
    assert.match(MAIN, /export \{[^}]*\bupdateAssetViewTopbarSubtitle\b[^}]*\}/, '主文件须导出受控顶栏副标题入口');
    assert.match(MAIN, /export \{[^}]*\bassetViewRenderSeq\b[^}]*\}/, '主文件须导出视图代际供字体域记录进入时 viewSeq');
    const topbar = functionSource(MAIN, 'updateAssetViewTopbarSubtitle');
    assert.match(topbar, /if\(seq !== assetViewRenderSeq \|\| activeTab !== 'fonts'\) return;/, '过期代际必须丢弃');
    assert.match(topbar, /content-heading span/, '只局部更新副标题文本节点');
});

test('AC2/AC3: 筛选双名检索、系统字体只读、虚拟滚动与 FontFace 代际/离页释放', () => {
    assert.match(FONTS, /fontsFilters\.query/, '搜索筛选必须存在');
    const searchText = functionSource(FONTS, 'fontsFamilySearchText');
    assert.match(searchText, /label\?\.zh/, '语言中文名必须参与检索');
    assert.match(searchText, /label\?\.en/, '语言英文名必须参与检索');
    assert.match(searchText, /\.toLowerCase\(\)/, '检索必须大小写不敏感');

    assert.match(FONTS, /role="switch" aria-checked="\$\{systemChecked\}" data-fonts-system-fonts/, '系统字体开关必须默认关闭且可写');
    assert.doesNotMatch(FONTS, /aria-disabled="true" data-fonts-system-fonts/, '系统字体开关不得再标记为只读禁用');
    assert.match(FONTS, /data-fonts-filter-category=""[^>]*><span>全部<\/span>/, '分类筛选必须提供显式「全部」chip');
    assert.match(FONTS, /默认关闭 · 仅本工作区可用/, '系统字体开关必须展示可写偏好文案');
    assert.doesNotMatch(FONTS, /只读 · 由操作系统管理/, '旧的只读文案不得再出现');
    assert.match(
        functionSource(FONTS, 'handleFontsClick'),
        /const systemSwitch = target\.closest\('\[data-fonts-system-fonts\]'\);[\s\S]*?setFontsSystemPreference\(/,
        '点击系统字体开关必须进入可写偏好分支'
    );
    const systemPreference = functionSource(FONTS, 'setFontsSystemPreference');
    assert.match(systemPreference, /saveFontsSettings\(\{system_install_default:/, '系统字体开关只写 /api/fonts/settings');
    assert.doesNotMatch(systemPreference, /localStorage|document\.fonts/, '系统字体开关不得写本地存储或字体文件');
    assert.match(FONTS, /未安装的在线字体需先获取预览或安装/, '未安装筛选必须给出真实空态文案');
    assert.match(FONTS, /data-fonts-not-installed-empty/, '未安装空态必须带稳定标记');

    assert.match(FONTS, /const FONTS_FACE_LRU_LIMIT = 64;/, 'FontFace LRU 上限必须为 64');
    assert.match(FONTS, /const FONTS_ROW_HEIGHT = 148;/, '虚拟滚动必须固定行高');
    const schedule = functionSource(FONTS, 'scheduleFontsVisibleFaces');
    assert.match(schedule, /fontsRenderedRange\.start/, 'FontFace 调度必须从当前渲染窗口起点开始');
    assert.match(schedule, /fontsRenderedRange\.end/, 'FontFace 调度必须以当前渲染窗口终点为界');
    assert.doesNotMatch(schedule, /for \(const family of fontsVisibleFamilies\)/, '不得遍历全部筛选结果为每个家族加载 FontFace');
    assert.match(FONTS, /min="14" max="120"/, '字号滑杆必须覆盖 14–120px');
    assert.match(FONTS, /句式 Sentence/, '样张预设须包含句式 Sentence');
    assert.match(FONTS, /字母表 Alphabet/, '样张预设须包含字母表 Alphabet');
    assert.match(FONTS, /数字 Numerals/, '样张预设须包含数字 Numerals');
    assert.match(FONTS, /当前筛选 <strong data-fonts-matched/, '当前筛选族数须显示在样张控制条');
    assert.match(functionSource(FONTS, 'fontsStageWindow'), /FONTS_OVERSCAN/, '可视窗必须带 overscan');
    const paintRows = functionSource(FONTS, 'paintFontsStageRows');
    assert.match(paintRows, /fontsStageRowCount\(\) \* FONTS_ROW_HEIGHT/, 'spacer 高度须按家族总数计算');
    assert.doesNotMatch(paintRows, /visible\.length \* FONTS_ROW_HEIGHT/, '不得再按可视行数计算 spacer');
    assert.match(functionSource(FONTS, 'fontsEvictFaces'), /document\.fonts\.delete/, 'LRU 淘汰须从 document.fonts 移除');
    assert.match(functionSource(FONTS, 'fontsReleaseAllFaces'), /document\.fonts\.delete/, '离页释放须从 document.fonts 移除');
    const cancel = functionSource(FONTS, 'cancelFontsAsyncOperations');
    assert.match(cancel, /fontsFetchSeq \+= 1;/, '离页须作废在途 API 代际');
    assert.match(cancel, /fontsInvalidateFaces\(\);/, '离页须统一作废 FontFace 代际并释放字体');
    assert.match(functionSource(FONTS, 'fontsInvalidateFaces'), /fontsCancelPreviewWork\(\);[\s\S]*?fontsReleaseAllFaces\(\);/, '统一收口：先取消队列与在途请求，再释放 FontFace');
    assert.match(functionSource(FONTS, 'fontsRunPreview'), /generation !== fontsFaceGeneration \|\| activeTab !== 'fonts'/, 'FontFace 回包必须校验代际与页签');
    const ensure = functionSource(FONTS, 'ensureFontsLibrary');
    assert.match(ensure, /seq !== fontsFetchSeq \|\| activeTab !== 'fonts'/, 'API 回包必须校验请求代际与页签');
    assert.match(ensure, /notifyFontsTopbarSubtitle\(\);/, '数据落地后必须刷新顶栏副标题');
    assert.match(functionSource(FONTS, 'notifyFontsTopbarSubtitle'), /updateAssetViewTopbarSubtitle\(/, '顶栏副标题必须经受控入口写入');
    assert.match(functionSource(FONTS, 'repaintFontsStageList'), /fontsScrollTop = 0;[\s\S]*?fontsInvalidateFaces\(\);/, '筛选变化须回到顶部并统一作废 FontFace 代际');
});

test('AC4: 详情浮层 GW-UI-FW-01 标记、可变轴滑杆与无值「未标注」', () => {
    const sync = functionSource(FONTS, 'syncFontsDetail');
    assert.match(sync, /markAssetFloatingSurface\(layer, \{/, '详情浮层必须登记 FloatingDismissal');
    assert.match(sync, /surface: FONTS_DETAIL_SURFACE/, '详情浮层必须有稳定 surface 名');
    assert.match(sync, /content: '\.asset-fonts-detail'/, '详情浮层内容选择器必须显式声明');
    assert.match(sync, /close: \(\) => closeFontFamilyDetail\(\)/, '详情浮层必须提供关闭回调');
    assert.match(sync, /kind: 'modal'/, '详情浮层必须声明 modal 形态');
    assert.match(FONTS, /data-fonts-axis="\$\{escapeAttr\(axis\.tag\)\}"/, '可变轴必须输出滑杆');
    assert.match(functionSource(FONTS, 'handleFontsInput'), /data-fonts-axis/, '可变轴滑杆必须响应输入');
    assert.match(FONTS, /未标注/, '无值元数据必须显示「未标注」');
    assert.match(FONTS, /集合字体默认字面/, '集合字体必须标注默认字面口径');
    assert.match(FONTS, /data-fonts-collection-note/, '集合字体说明必须带稳定标记');
    assert.match(functionSource(FONTS, 'renderFontsDetailFaces'), /faces\.map\(/, '详情必须逐字面展示多字重样张');
    const overlay = functionSource(FONTS, 'renderFontsDetailOverlay');
    assert.match(overlay, /<dt>文字系统<\/dt>/, '详情必须展示文字系统字段');
    assert.match(overlay, /family\.scripts/, '文字系统须取自 family.scripts');
    assert.match(functionSource(FONTS, 'handleFontsClick'), /data-fonts-family-row/, '点击列表行须能打开家族详情');
    assert.match(functionSource(FONTS, 'handleFontsKeydown'), /openFontFamilyDetail\(/, '列表行须支持键盘打开详情');
    assert.match(FONTS, /document\.addEventListener\('keydown', handleFontsKeydown\)/, '须注册列表行键盘事件');
});

test('样式与聚合选型 (b)：字体工作区三栏样式存在，fonts.js 不进入聚合序列', () => {
    assert.match(CSS, /\.asset-fonts-layout \{[^}]*grid-template-columns:272px minmax\(0,1fr\)/, '字体三栏必须声明中栏筛选与右栏舞台');
    assert.match(CSS, /\.asset-fonts-topbar \{[^}]*display:flex/, '工作区顶部页签/搜索栏样式必须存在');
    assert.match(CSS, /\.asset-fonts-tab\.is-active \{[^}]*border-color:var\(--gold-primary\)/, '顶部页签选中态必须复用黑金 Token');
    assert.match(CSS, /\.asset-manager-root\.asset-tree-layout\.asset-manager-root-fonts > \.asset-content \{ grid-column:2 \/ -1; \}/, '字体工作区须占满右侧两列');
    assert.match(CSS, /\.asset-fonts-stage-scroll \{[^}]*overflow:auto/, '样张舞台必须可滚动');
    assert.match(CSS, /\.asset-fonts-detail-layer \{[^}]*position:absolute/, '详情浮层须浮于右栏');
    assert.match(CSS, /@media \(max-width:724px\)/, '必须覆盖 724px 窄屏响应式');

    assert.match(MAIN, /'fonts':\s*\(\)\s*=>\s*import\(['"]\.\/asset-manager\/fonts\.js['"]\)/, 'fonts.js 须作为独立延迟域模块按需加载');
});

test('卫生登记：node-files.txt 与 issue-941 分片覆盖本票全部新增/修改文件', () => {
    assert.match(NODE_FILES, /^tests\/frontend\/font-workspace\.test\.mjs$/m, '新前端测试必须登记 node-files.txt');
    assert.ok(existsSync(SHARD_URL), '必须新建 issue-941 卫生准入分片');
    const shard = JSON.parse(readFileSync(SHARD_URL, 'utf8'));
    assert.equal(shard.schema, 'gw.cleanroom-admission-shard/v1');
    assert.equal(shard.issue, 941);
    const files = new Set(shard.files);
    for (const required of [
        'gw/fonts/__init__.py',
        'gw/fonts/sfnt.py',
        'gw/fonts/service.py',
        'gw/api/app.py',
        'gw/api/routes_asset_registry.py',
        'web/js/modules/asset-manager.js',
        'web/js/modules/asset-manager/fonts.js',
        'web/css/pages/asset-manager.css',
        'tests/frontend/qin-527-custom-library-rack.test.mjs',
        'tests/frontend/qin-544-asset-tree-panel.test.mjs',
        'tests/frontend/qin-591-domain-gate.test.mjs',
        'tests/frontend/qin-599-remove-asset-boards.test.mjs',
        'tests/frontend/qin-631-native-select-pilot.test.mjs',
        'tests/frontend/qin-707-font-workspace.test.mjs',
        'tests/frontend/node-files.txt',
        'tests/contracts/assets/test_qin_707_font_workspace.py',
        'tests/contracts/assets/test_qin_707_font_workspace_browser.py',
        'tests/contracts/projects/test_phase8_frontend_backend_api_gap.py',
        'docs/governance/agent-reports-2026-09-21/P8-A1-FRONTEND-BACKEND-API-GAP.md',
        'tests/hygiene/fixtures/admissions/issue-537.json',
        'tests/hygiene/fixtures/admissions/issue-941.json',
    ]) {
        assert.ok(files.has(required), `issue-941 分片缺少登记：${required}`);
    }
    assert.ok(!files.has('gw/api/routes_fonts.py'), '结构护栏禁止新增平行路由载体，分片不得登记 routes_fonts.py');
});
