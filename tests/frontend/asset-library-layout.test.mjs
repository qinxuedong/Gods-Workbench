import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import test from 'node:test';
import {runInNewContext} from 'node:vm';
import {setTimeout as nodeSetTimeout} from 'node:timers';
import {openAssetModuleHost, findJsFunctionEnd} from './asset-view-harness.mjs';
import { readCssAggregate } from './css-aggregate.mjs';

const html = readFileSync(new URL('../../web/pages/assets.html', import.meta.url), 'utf8');
const shell = readFileSync(new URL('../../web/js/controllers/assets-controller.js', import.meta.url), 'utf8');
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
const vaultCss = readCssAggregate(new URL('../../web/css/pages/asset-vault.css', import.meta.url));
const managerCss = readCssAggregate(new URL('../../web/css/pages/asset-manager.css', import.meta.url));

function functionSource(name){
    const start = manager.indexOf(`function ${name}(`);
    assert.ok(start >= 0, `缺少函数：${name}`);
    const end = findJsFunctionEnd(manager, start);
    assert.ok(end > start, `函数未闭合：${name}`);
    return manager.slice(start, end);
}

function constBlockSource(marker){
    const start = manager.indexOf(marker);
    const freezeEnd = start >= 0 ? manager.indexOf('\n});', start) : -1;
    return freezeEnd > start ? manager.slice(start, freezeEnd + 4) : '';
}

const layoutHosts = [];
test.afterEach(async () => {
    while(layoutHosts.length){
        const h = layoutHosts.pop();
        try {
            const domGate = await h.importRel('domain-gate.js');
            const setOpen = await h.get('setDeferredDomainsOpen');
            setOpen(false);
        } catch(_){}
        await new Promise(resolve => nodeSetTimeout(resolve, 60));
        h.dispose();
    }
});

async function openLayoutHost(){
    const h = await openAssetModuleHost({
        sourceEdits: [
            {file: 'web/js/modules/asset-manager/registry-grid-query.js', from: 'function scheduleRegistryPreviewFallback(', to: 'export function scheduleRegistryPreviewFallback('},
        ],
        fetchImpl: async () => ({ok: true, status: 200, headers: {get: () => 'application/json'}, json: async () => ({}), text: async () => '{}', clone() { return this; }}),
    });
    layoutHosts.push(h);
    for(const domain of ['settings', 'lut']){
        await h.domainApi(domain);
    }
    const domGate = await h.importRel('domain-gate.js');
    domGate.openDeferredDomainGate();
    for(let i = 0; i < 8; i += 1) await Promise.resolve();
    h.patchGlobal('requestAnimationFrame', () => 1);
    h.patchGlobal('cancelAnimationFrame', () => {});
    return h;
}

function patchRootQuery(h, queryMap = {}, allMap = {}){
    const origQ = h.root.querySelector.bind(h.root);
    const origAll = h.root.querySelectorAll.bind(h.root);
    h.root.querySelector = selector => {
        if(Object.prototype.hasOwnProperty.call(queryMap, selector)) return queryMap[selector];
        if(queryMap['*']) return queryMap['*'](selector);
        return origQ(selector);
    };
    h.root.querySelectorAll = selector => {
        if(Object.prototype.hasOwnProperty.call(allMap, selector)) return allMap[selector];
        if(allMap['*']) return allMap['*'](selector);
        return origAll(selector);
    };
}

async function seedVirtualHeightCache(h, items, heightFor, width = 0){
    const layoutFn = await h.get('registryVirtualLayout');
    const keyFn = await h.get('registryVirtualHeightCacheKey');
    const stNs = await h.importRel('registry-state.js');
    const hlpNs = await h.importRel('registry-helpers.js');
    layoutFn([], width, false);
    const mode = stNs.registryVirtualHeightCacheMode;
    items.forEach((item, index) => {
        hlpNs.registryVirtualHeightCache.set(keyFn(item, index, mode), heightFor(item, index));
    });
}

test('QIN-540: 三种模式的首次高度估算遵循方形与原图比例', () => {
    const source = functionSource('registryVirtualCardHeight');
    const build = new Function('registryVisualType', 'assetSupportsImagePreview', 'registryAspect', 'registrySimple', `${source}\nreturn registryVirtualCardHeight;`);
    const item = {kind:'image',width:400,height:200};
    const square = build(x => x.kind, () => false, 'square', false)(item, 202);
    const original = build(x => x.kind, () => false, 'original', false)(item, 202);
    const simple = build(x => x.kind, () => false, 'original', true)(item, 202);
    // QIN-541 仅标准卡正文重排到 44；AC7 要求方形模式保留原 92px 正文估算。
    // square = 200 + 92 + 14；original = 100 + 44 + 14；简洁模式正文隐藏，估高 114。
    assert.equal(square, 306);
    assert.equal(original, 158);
    assert.equal(simple, 114);
});

test('QIN-540: 缺宽高的图片加载后写入比例，已有元数据和方形模式保持不变', () => {
    const build = new Function('registryAspect', `${functionSource('applyRegistryVirtualPreviewAspect')}\nreturn applyRegistryVirtualPreviewAspect;`);
    const values = new Map();
    const thumb = {style:{getPropertyValue:key => values.get(key) || '',setProperty:(key,value) => values.set(key,value)}};
    const image = {naturalWidth:300,naturalHeight:600,closest:() => thumb};
    build('original')(image);
    assert.equal(values.get('--asset-media-aspect'), '0.5');
    values.set('--asset-media-aspect', '2');
    build('original')(image);
    assert.equal(values.get('--asset-media-aspect'), '2');
    values.clear();
    build('square')(image);
    assert.equal(values.size, 0);
});

test('QIN-540: 高度变化后按可见卡片恢复滚动锚点', async () => {
    const h = await openLayoutHost();
    const scrollRoot = {scrollTop:150,clientWidth:500,clientHeight:300};
    const grid = {clientWidth:500,closest:() => scrollRoot,style:{setProperty(){}},querySelectorAll:() => [],querySelector:() => null,innerHTML:''};
    patchRootQuery(h, {'.registry-grid':grid, '[data-registry-virtual-grid]':grid}, {'*':() => []});
    h.patchGlobal('getComputedStyle', () => ({gridTemplateColumns:'260px',columnGap:'10px',rowGap:'10px',gridAutoRows:'8px'}));
    const items = Array.from({length:121}, (_, index) => ({id:index === 0 ? 'a' : index === 1 ? 'b' : `rest-${index}`,kind:'image'}));
    (await h.get('setRegistryAssets'))(items);
    (await h.get('setRegistryCardSize'))(260);
    (await h.get('setRegistryAspect'))('square');
    (await h.get('setRegistrySimple'))(false);
    await seedVirtualHeightCache(h, items, (item, index) => index === 0 ? 200 : 100, 500);
    const activeItems = (await h.get('registryVirtualItemsForActiveBoard'))().items;
    const keyFn = await h.get('registryVirtualStateKey');
    const oldLayout = {key:keyFn(activeItems),width:500,cols:1,itemLayouts:[{top:0,height:100},{top:110,height:100},...Array.from({length:activeItems.length - 2},(_, i) => ({top:210 + i * 110,height:100}))],start:0,end:activeItems.length,totalHeight:210};
    (await h.get('setRegistryVirtualState'))(oldLayout);
    const update = await h.get('updateRegistryVirtualWindow');
    assert.equal(update(true), true);
    assert.equal(scrollRoot.scrollTop, 250);
});

test('QIN-566 AC1/AC2: 资产页恢复旧版外壳左栏，创建入口回到左栏页头', () => {
    assert.match(html, /id="assetVaultSidebar"/);
    assert.match(html, /id="assetCategories"/);
    assert.match(html, /id="assetSidebarCreate" class="hw-btn hw-btn-icon" onclick="WorkbenchAssets\.openCreateAssetLibrary\(\)"/);
    assert.match(html, /<main id="assetVaultStage">[\s\S]*?<iframe id="assetVaultFrame"/);
    assert.match(shell, /async function openCreateAssetLibrary\(\)/);
    assert.match(shell, /waitForControl\('#assetBoardTabs \[data-board-create\]'\)/);
    assert.match(manager, /data-asset-tree-tab="system"/);
    assert.match(manager, /data-asset-tree-tab="mine"/);
    for (const label of ['资产总览', '剧本资产', '项目制片', '工作流', '提示词', '画布资产']) {
        assert.ok(manager.includes(`name:'${label}'`), `缺少导航项：${label}`);
    }
    // QIN-547：托管资产与上传资源合并为收集箱（我的资源树第一位），不再各自占用左栏入口
    assert.ok(!manager.includes("name:'托管资产'") && !manager.includes("name:'上传资源'"), '旧入口应移除');
    assert.match(manager, /name:'收集箱'/, '收集箱入口应存在于我的资源树');
    assert.doesNotMatch(manager, /\{id:'governance', name:'治理建议'/);
    assert.match(manager, /data-governance-open/);
    assert.match(vaultCss, /html\.vault-shell-embedded[^\n]*#assetBoardTabs \{ display: none !important; \}/);
});

test('AC2: 状态显示在固定顶栏并从嵌入资产管理器回写', () => {
    const statusIndex = html.indexOf('data-gw-topbar-title>资产库');
    const statusNodeIndex = html.indexOf('id="assetVaultStatus"');
    const workspaceIndex = html.indexOf('class="asset-shell-workspace');
    assert.ok(statusIndex >= 0 && statusNodeIndex > statusIndex && statusNodeIndex < workspaceIndex);
    assert.doesNotMatch(html.slice(html.indexOf('id="navPillsGroup"'), workspaceIndex), /assetVaultStatus/);
    assert.match(manager, /window\.parent\.document\.getElementById\('assetVaultStatus'\)/);
    assert.match(manager, /embeddedVault \? '' : `<div id="assetStatus"/);
});

test('AC3/AC14: 左栏移除导入按钮，资产操作保留在工具栏末端', () => {
    // 【QIN-527】左栏底部重复的「智能筛选」按钮已移除，入口收敛到中栏双模机架拨片
    assert.doesNotMatch(html, /id="assetSidebarSmartFilter"/);
    assert.doesNotMatch(html, /WorkbenchAssets\.toggleSmartFilter\(\)/);
    assert.match(html, /<div id="assetSidebarActionState" hidden aria-hidden="true">[\s\S]*id="btnUnassignedInbox"/);
    assert.doesNotMatch(html, /asset-shell-sidebar-actions|assetSidebarSettings|WorkbenchAssets\.uploadAsset\(\)/);
    const toolbarStart = manager.indexOf('function renderRegistryToolbar(');
    const toolbarEnd = manager.indexOf('function renderRegistryEditableTags(', toolbarStart);
    const toolbar = manager.slice(toolbarStart, toolbarEnd);
    // 【QIN-680】未归属 / 资产设置已迁到外壳左栏页脚；顶栏不再有这两颗入口。
    const groupActions = toolbar.match(/<div class="registry-toolbar-group-actions">([\s\S]*?)<\/div>\s*<\/div>/)?.[1] || '';
    // 【QIN-679】本地自定义分组入口已移到选中浮窗，顶栏不再渲染分组按钮；
    // 浮窗内入口的出现与启用条件由 qin-679 专项测试覆盖。
    // 【QIN-680】未归属 / 资产设置已迁到外壳左栏页脚，顶栏同样不再有这两颗入口。
    assert.doesNotMatch(groupActions, /data-registry-group-(selected|remove)/);
    assert.doesNotMatch(groupActions, /data-vault-shell-unassigned|data-vault-shell-settings/);
    assert.doesNotMatch(toolbar, /onclick="parent\.GWUnassignedInbox\.open\(\)"/);
    assert.doesNotMatch(toolbar, /onclick="parent\.WorkbenchAssets\.openAssetSettings\(\)"/);
    // 入口落在外壳左栏页脚（资产总览），顺序为 建议 / 未归属 / 资产设置
    const footerStart = html.indexOf('id="assetSidebarVaultFooter"');
    assert.ok(footerStart > 0, '外壳左栏页脚应存在');
    const footer = html.slice(footerStart, html.indexOf('id="assetSidebarActionState"'));
    assert.match(footer, /data-vault-shell-unassigned[\s\S]*data-vault-shell-settings/);
    assert.match(footer, /GWUnassignedInbox\.open\(\)/);
    assert.match(footer, /WorkbenchAssets\.openAssetSettings\(\)/);
    assert.match(managerCss, /\.registry-toolbar-group-actions\s*\{[^}]*margin-left:\s*auto/);
    assert.match(shell, /function syncToolbarEntry\(button = entry\(\)\)/);
    assert.match(shell, /async function openAssetSettings\(\)/);
    assert.match(shell, /#assetBoardTabs \[data-board-settings-open\]/);
    assert.match(vaultCss, /registry-toolbar \.vault-filters-toggle \{ display: none !important; }/);
    assert.match(vaultCss, /asset-manager-root-registry\.asset-registry-filters-collapsed/);
});

test('AC4: 刷新按钮位于搜索前，搜索框宽度为原来的约一半', () => {
    const toolbarStart = manager.indexOf('function renderRegistryToolbar(');
    const refreshIndex = manager.indexOf('data-refresh-assets', toolbarStart);
    const searchIndex = manager.indexOf('id="registrySearch"', toolbarStart);
    assert.ok(toolbarStart >= 0 && refreshIndex > toolbarStart && searchIndex > refreshIndex);
    assert.match(vaultCss, /registry-refresh \{ order: -2/);
    assert.match(vaultCss, /asset-search-wrap \{ order: -1; flex: 0 1 calc\(25% - 44px\); max-width: calc\(25% - 44px\)/);
    assert.match(vaultCss, /flex-basis: calc\(25% - 52px\)/);
});

test('QIN-505 AC1: 扩展名与导入元数据统一映射到素材分类', () => {
    const backend = readFileSync(new URL('../../gw/asset_registry/repo/list_filters.py', import.meta.url), 'utf8');
    const layoutBlocks = [
        functionSource('registryAssetExtension'),
        constBlockSource('const REGISTRY_ASSET_CATEGORY_EXTENSIONS ='),
        functionSource('registryAssetCategory'),
        functionSource('customAssetLibraryIncludesAsset'),
        functionSource('registryVisualType'),
        functionSource('registryMediaAspectStyle'),
        functionSource('assetFileExtension'),
        functionSource('assetSupportsImagePreview'),
        functionSource('registryAssetTypeIcon'),
        functionSource('registryFacetKindCount'),
    ];
    const layoutSource = layoutBlocks.map(block => '\n' + block).join('\n');
    const extensionStart = layoutSource.indexOf('const REGISTRY_ASSET_CATEGORY_EXTENSIONS =');
    const categoryStart = layoutSource.indexOf('\nfunction registryAssetCategory(', extensionStart);
    const categoryEnd = layoutSource.indexOf('\nfunction customAssetLibraryIncludesAsset(', categoryStart);
    const visualStart = layoutSource.indexOf('\nfunction registryVisualType(', categoryStart);
    const visualEnd = layoutSource.indexOf('\nfunction registryMediaAspectStyle(', visualStart);
    const assetFileExtensionStart = layoutSource.indexOf('function assetFileExtension(');
    const assetFileExtensionEnd = layoutSource.indexOf('\nfunction assetSupportsImagePreview(', assetFileExtensionStart);
    const typeIconStart = layoutSource.indexOf('function registryAssetTypeIcon(');
    const typeIconEnd = layoutSource.indexOf('\nfunction registryFacetKindCount(', typeIconStart);
    const extensionFunctionStart = layoutSource.indexOf('function registryAssetExtension(');
    assert.ok(extensionStart >= 0 && extensionFunctionStart >= 0 && assetFileExtensionStart >= 0 && assetFileExtensionEnd > assetFileExtensionStart && typeIconStart >= 0 && typeIconEnd > typeIconStart && categoryStart > extensionStart && categoryEnd > categoryStart && visualStart > categoryEnd && visualEnd > visualStart);
    const categorySources = [
        layoutSource.slice(extensionFunctionStart, extensionStart),
        layoutSource.slice(extensionStart, categoryStart),
        layoutSource.slice(categoryStart, categoryEnd),
        layoutSource.slice(visualStart, visualEnd),
    ].join('\n');
    const buildCategory = new Function([
        layoutSource.slice(assetFileExtensionStart, assetFileExtensionEnd),
        functionSource('registryKindIcon'),
        categorySources,
        layoutSource.slice(typeIconStart, typeIconEnd),
        'return {category:registryAssetCategory,visual:registryVisualType,extension:registryAssetExtension,icon:registryAssetTypeIcon};',
    ].join('\n'));
    const classify = buildCategory();
    for (const [name, item, expected] of [
        ['frame.png', {kind:'indexed',name:'frame.png'}, 'image'],
        ['clip.mov', {kind:'indexed',name:'clip.mov'}, 'video'],
        ['transport.ts', {kind:'indexed',name:'transport.ts'}, 'video'],
        ['sound.aiff', {kind:'indexed',name:'sound.aiff'}, 'audio'],
        ['plan.xlsx', {kind:'indexed',name:'plan.xlsx'}, 'document'],
        ['model.glb', {kind:'indexed',name:'model.glb'}, 'model'],
        ['family.woff2', {kind:'indexed',name:'family.woff2'}, 'font'],
        ['path metadata', {kind:'indexed',display_path:'D:\\library\\frame.exr'}, 'image'],
        ['extension metadata', {kind:'indexed',metadata:{extension:'.otf'}}, 'font'],
        ['explicit text kind', {kind:'text'}, 'document'],
        ['unknown.bin', {kind:'indexed',name:'unknown.bin'}, 'other'],
    ]) {
        assert.equal(classify.category(item), expected, name);
        assert.equal(classify.visual(item), expected === 'document' ? 'text' : expected, name);
    }
    const frontendDocumentSource = layoutSource.slice(extensionStart, categoryStart)
        .match(/document:new Set\(\[([^\]]*)\]\)/)?.[1];
    const backendDocumentSource = backend.match(/"document": frozenset\(\{([\s\S]*?)\}\)/)?.[1];
    assert.ok(frontendDocumentSource && backendDocumentSource, '前后端文档扩展名表均存在');
    const frontendDocuments = [...frontendDocumentSource.matchAll(/'([a-z0-9]+)'/g)].map((match) => match[1]).sort();
    const backendDocuments = [...backendDocumentSource.matchAll(/"([a-z0-9]+)"/g)].map((match) => match[1]).sort();
    assert.deepEqual(frontendDocuments, backendDocuments, '前后端文档名单必须完全一致');
    for (const extension of ['txt','csv','tsv','json','xml','html','htm','md','markdown','rtf','doc','docx','odt','ppt','pptx','odp','xls','xlsx','ods','pdf','srt','vtt','yaml','yml','ass','ssa']) {
        const item = {kind:'indexed',name:`sample.${extension}`};
        assert.equal(classify.category(item), 'document', extension);
        assert.equal(classify.visual(item), 'text', extension);
    }
    for (const extension of ['zip','7z','rar','tar','gz']) {
        const item = {kind:'indexed',display_path:`samples/bundle.${extension}`};
        assert.equal(classify.category(item), 'other', extension);
        assert.equal(classify.visual(item), 'other', `${extension} 卡片不走图片类型`);
        assert.equal(classify.icon(item), 'file', `${extension} 列表图标不走图片类型`);
        assert.equal(classify.extension(item), extension, `${extension} 文件徽标仍可读取真实扩展名`);
    }
    assert.match(manager, /\{id:'font', name:'字体'/);
});


test('QIN-505 AC2-AC5: 类型徽标承载分类色，简洁模式保留瀑布流及素材比例', () => {
    assert.doesNotMatch(managerCss, /\.registry-card::before \{[^}]*height:5px/);
    assert.match(vaultCss, /registry-card::before \{ display: none !important; \}/);
    assert.match(managerCss, /\.registry-card-format \{[^}]*background:color-mix\(in hsl,var\(--asset-type-color\) 50%,#000 50%\)/);
    assert.match(vaultCss, /registry-card \.registry-card-format \{[^}]*background: color-mix\(in hsl,var\(--asset-type-color\) 50%,#000 50%\) !important; color: var\(--vault-accent\) !important/);
    assert.doesNotMatch(vaultCss, /registry-card\.asset-type-video \.registry-card-format \{[^}]*color:/);
    // 【QIN-534 更新】金库壳选中态由「深底 + 1px 线」升级为黑金微光渐变 + 暗金描边 + 呼吸光晕（AC1）。
    // 【QIN-534 复验】金色背景亮度提升 50%：两段金色叠层不透明度 .16/.05 → .24/.075。
    assert.match(vaultCss, /registry-card:is\(\.active,\.selected\) \{ background: linear-gradient\(165deg,rgba\(223,195,132,\.24\),rgba\(223,195,132,\.075\)\),#0f1218 !important; border: 1px solid #dfc384 !important; box-shadow: 0 0 10px rgba\(223,195,132,\.22\),inset 0 1px rgba\(255,255,255,\.1\) !important; \}/);
    assert.match(managerCss, /\.registry-card\.active \.registry-card-selection-overlay,\.registry-card\.selected \.registry-card-selection-overlay \{ display:none; \}/);
    assert.match(vaultCss, /grid-template-columns: repeat\(auto-fill,minmax\(min\(100%,var\(--registry-card-size,176px\)\),min\(100%,var\(--registry-card-size,176px\)\)\)\)/);
    assert.match(managerCss, /grid-template-columns:repeat\(auto-fill,minmax\(min\(100%,var\(--registry-card-size,176px\)\),min\(100%,var\(--registry-card-size,176px\)\)\)\)/);
    assert.doesNotMatch(vaultCss, /registry-simple[^}]*aspect-ratio:\s*(?:1|16\/9)/);
    assert.doesNotMatch(vaultCss, /registry-simple \.registry-card \.asset-thumb :is\(img, video\) \{ position: absolute/);
    assert.match(managerCss, /\.registry-simple \.registry-card \.asset-card-body \{ display:none !important; \}/);
    assert.match(vaultCss, /registry-simple \.registry-card \.asset-card-body \{ display: none !important; \}/);
    const heightStart = manager.indexOf('function registryVirtualCardHeight(');
    const heightOpen = manager.indexOf('){', heightStart) + 1;
    let heightDepth = 0;
    let heightEnd = heightOpen;
    for(; heightEnd < manager.length; heightEnd += 1){
        if(manager[heightEnd] === '{') heightDepth += 1;
        else if(manager[heightEnd] === '}' && --heightDepth === 0){ heightEnd += 1; break; }
    }
    assert.ok(heightStart >= 0 && heightOpen > heightStart && heightEnd > heightOpen);
    const estimateHeight = new Function(
        'registryVisualType','assetSupportsImagePreview','registryAspect','registrySimple',
        `${manager.slice(heightStart,heightEnd)}\nreturn registryVirtualCardHeight;`,
    )(
        item => item.kind,
        () => false,
        'original',
        true,
    );
    assert.ok(estimateHeight({kind:'image',width:600,height:1200},176) > estimateHeight({kind:'image',width:1200,height:600},176), '简洁模式虚拟瀑布流按素材原始比例估高');
    const toolbarStart = manager.indexOf('function renderRegistryToolbar(');
    const toolbarEnd = manager.indexOf('\nfunction renderRegistryEditableTags(', toolbarStart);
    const toolbar = manager.slice(toolbarStart, toolbarEnd);
    // QIN-531 修复：胶囊改由 renderRegistrySelectCapsule 产出（自绘 listbox）。
    assert.match(toolbar, /renderRegistrySelectCapsule\(\{kind:'sort', icon:'arrow-down-wide-narrow', label:'排序'\}\)/);
    assert.match(toolbar, /renderRegistrySelectCapsule\(\{kind:'group', icon:'layers', label:'分组'\}\)/);
    assert.match(toolbar, /\$\{coverflowControl\}\s*<button class="hw-btn registry-refresh"/);
    assert.match(toolbar, /options\.hideHeading \? '' :/);
    assert.match(manager, /renderRegistryToolbar\(null, registryCategoryLabel[\s\S]*?\{allowUrl:true,hideHeading:true\}/);
    // QIN-531 修复：原生 select 换成自绘 listbox，改为断言触发器与圆角菜单。
    assert.match(managerCss, /\.registry-toolbar-select \.registry-select-menu \{[^}]*border-radius: 10px/);
    assert.match(managerCss, /registry-toolbar-select > span \{[\s\S]*?display: flex !important;[\s\S]*?align-items: center !important;[\s\S]*?height: 32px !important/);
    assert.match(managerCss, /\.registry-toolbar-select \{[\s\S]*?border: 0 !important;[\s\S]*?background: transparent !important;[\s\S]*?box-shadow: none !important;[\s\S]*?transform: none !important;/);
    assert.match(vaultCss, /registry-toolbar-select \{ height:32px; min-height:32px; align-items:center; \}/);
    assert.match(vaultCss, /registry-coverflow-open \{ order: -3;[^}]*\}/);
    assert.match(managerCss, /\.registry-select-option:is\(:hover,:focus-visible\) \{[\s\S]*?background: rgb\(223 195 132 \/ \.14\) !important/);
    assert.match(managerCss, /\.asset-search-wrap \{[^}]*border: 0 !important/);
    assert.match(managerCss, /\.asset-search \{[\s\S]*?border: 1px solid rgb\(223 195 132 \/ \.2\) !important/);
});

test('QIN-505 AC6: Shift+滚轮即时缩放卡片并保存设置', async () => {
    const h = await openLayoutHost();
    const writes = [];
    let pendingSave;
    let saveCount = 0;
    let status = '';
    let pendingLayout;
    let masonryCalls = 0;
    let masonryRemeasureCalls = 0;
    let virtualCalls = 0;
    let remeasuredGrid = null;
    const stNs = await h.importRel('registry-state.js');
    const masonryGrid = {
        classList:{contains:() => false},
        querySelectorAll:selector => {
            if(selector === ':scope > .registry-card'){ masonryRemeasureCalls += 1; remeasuredGrid = masonryGrid; }
            return [];
        },
    };
    const content = {style:{setProperty:(key,value) => writes.push([key,value])}};
    patchRootQuery(h, {'.registry-grid-virtualized':null}, {'*':selector => selector === '.registry-content' ? [content] : selector.includes('.registry-grid:not') ? [masonryGrid] : []});
    const obs = {status:'', saveCount:0};
    const statusEl = h.document.getElementById('assetStatus');
    Object.defineProperty(statusEl, 'textContent', {configurable:true, get(){ return obs.status; }, set(v){ obs.status = String(v); status = String(v); }});
    h.patchGlobal('localStorage', {setItem(){ obs.saveCount += 1; saveCount = obs.saveCount; }, getItem:() => null, removeItem(){}});
    const saveTimers = [];
    const layoutFrames = [];
    h.patchGlobal('setTimeout', (fn, ms) => { if(Number(ms) === 240){ saveTimers.push(fn); return saveTimers.length; } return 0; });
    h.patchGlobal('clearTimeout', () => {});
    h.patchGlobal('requestAnimationFrame', fn => { layoutFrames.push(fn); return layoutFrames.length; });
    (await h.get('setRegistryCardSize'))(176);
    const masonryRevBefore = stNs.registryMasonryScheduleRevision;
    const virtualStateBefore = stNs.registryVirtualState;
    const wheel = await h.get('handleRegistryCardResizeWheel');
    const handle = {handle:wheel, size:() => stNs.registryCardSize};
    let prevented = false;
    handle.handle({
        shiftKey:true,ctrlKey:false,metaKey:false,altKey:false,deltaY:1,
        target:{closest:selector => selector === '[data-registry-zoom-area]' || selector === '.registry-content.registry-layout-grid'},
        preventDefault:() => { prevented = true; },
    });
    pendingLayout = layoutFrames.shift();
    pendingSave = saveTimers.shift();
    assert.equal(prevented, true);
    assert.equal(handle.size(), 164);
    assert.deepEqual(writes, [['--registry-card-size','164px']]);
    pendingLayout();
    masonryCalls = stNs.registryMasonryScheduleRevision - masonryRevBefore;
    virtualCalls = stNs.registryVirtualState === virtualStateBefore ? 0 : 1;
    assert.equal(remeasuredGrid, masonryGrid);
    assert.equal(masonryRemeasureCalls, 1, '普通瀑布流在下一帧强制重测所有卡片的新高度');
    assert.equal(masonryCalls, 1, '非虚拟瀑布流在下一帧立即重测卡片高度');
    assert.equal(virtualCalls, 0);
    pendingSave();
    assert.equal(saveCount, 1);
    assert.equal(status, '预览大小 164px');
});

test('QIN-505 AC6: 普通瀑布流缩放会使旧高度跨度失效并重测', () => {
    const cards = [
        {dataset:{},classList:{contains:() => false}},
        {dataset:{},classList:{contains:() => false}},
    ];
    const grid = {
        classList:{contains:() => false},
        querySelectorAll:selector => selector === ':scope > .registry-card' ? cards : [],
    };
    let measured;
    const remeasure = new Function(
        'updateRegistryMasonryCards',
        `${functionSource('remeasureRegistryMasonryGrid')}\nreturn remeasureRegistryMasonryGrid;`,
    )((actualCards, actualGrid) => { measured = {cards:actualCards,grid:actualGrid}; });
    remeasure(grid);
    assert.ok(cards.every(card => card.dataset.registryMasonryDirty === 'true'));
    assert.deepEqual(measured, {cards,grid});
});

test('QIN-505 AC6: 虚拟瀑布流缩放后快速重算卡片列与位置', async () => {
    const h = await openLayoutHost();
    const pendingLayouts = [];
    let forceCalls = 0;
    const lastArguments = [];
    const content = {style:{setProperty:() => {}}};
    const scrollRoot = {clientWidth:500,clientHeight:650,scrollTop:0};
    const virtualGrid = {clientWidth:500,closest:() => scrollRoot,style:{setProperty(){}},querySelectorAll:() => []};
    patchRootQuery(h, {'.registry-grid-virtualized':virtualGrid, '[data-registry-virtual-grid]':virtualGrid, '.registry-grid':virtualGrid}, {'*':selector => selector === '.registry-content' ? [content] : []});
    h.patchGlobal('getComputedStyle', () => ({gridTemplateColumns:'repeat(2, 1fr)',columnGap:'10px',rowGap:'10px',gridAutoRows:'8px'}));
    let bodyAppends = 0;
    const bodyAppend = h.document.body.appendChild.bind(h.document.body);
    h.document.body.appendChild = node => { bodyAppends += 1; return bodyAppend(node); };
    const items = Array.from({length:130}, (_, i) => ({id:`it-${i}`,kind:'image'}));
    (await h.get('setRegistryAssets'))(items);
    (await h.get('setRegistryCardSize'))(176);
    (await h.get('setRegistryAspect'))('original');
    (await h.get('setRegistrySimple'))(false);
    // 留最后 1 项未进高度缓存：若未传 skipMeasurements=true 会触发离屏测量宿主挂载。
    await seedVirtualHeightCache(h, items.slice(0, 129), () => 120, 500);
    const stNs = await h.importRel('registry-state.js');
    const masonryRevBefore = stNs.registryMasonryScheduleRevision;
    let masonryGridCardQueries = 0;
    const origQueryAll = h.root.querySelectorAll;
    h.root.querySelectorAll = selector => {
        if(selector.includes('.registry-grid:not')) masonryGridCardQueries += 1;
        return origQueryAll(selector);
    };
    const wheel = await h.get('handleRegistryCardResizeWheel');
    let inOuterFrame = false;
    h.patchGlobal('requestAnimationFrame', cb => {
        const stackLines = (new Error().stack || '').split('\n');
        const caller = stackLines[2] || '';
        if(!caller.includes('registry-grid-source.js')) return 1;
        if(!inOuterFrame){
            return pendingLayouts.push(() => {
                inOuterFrame = true;
                const prevVs = stNs.registryVirtualState;
                const beforeAppends = bodyAppends;
                try { return cb(); } finally {
                    inOuterFrame = false;
                    const committed = stNs.registryVirtualState !== prevVs;
                    if(committed) forceCalls += 1;
                    lastArguments.push([committed, bodyAppends === beforeAppends]);
                }
            });
        }
        return pendingLayouts.push(() => {
            const prevVs = stNs.registryVirtualState;
            const beforeAppends = bodyAppends;
            const out = cb();
            const committed = stNs.registryVirtualState !== prevVs;
            if(committed) forceCalls += 1;
            lastArguments.push([committed, bodyAppends === beforeAppends]);
            return out;
        });
    });
    h.patchGlobal('setTimeout', () => 0);
    h.patchGlobal('clearTimeout', () => {});
    wheel({
        shiftKey:true,ctrlKey:false,metaKey:false,altKey:false,deltaY:-1,
        target:{closest:selector => selector === '[data-registry-zoom-area]' || selector === '.registry-content.registry-layout-grid'},
        preventDefault:() => {},
    });
    pendingLayouts.shift()();
    assert.deepEqual(lastArguments[0], [true,true], '第一帧先用最新宽度估算重排，避免整库离屏测量卡住预览');
    assert.equal(pendingLayouts.length, 1, '先布局后安排可见卡片精确回测');
    pendingLayouts.shift()();
    assert.deepEqual(lastArguments[1], [true,true], '第二帧从当前尺寸的可见卡片回填精确高度并再次排布');
    assert.equal(forceCalls, 2);
    assert.equal(stNs.registryMasonryScheduleRevision, masonryRevBefore, '虚拟瀑布流不得调用常规高度观察器');
    assert.equal(masonryGridCardQueries, 0, '虚拟瀑布流不得调用普通网格高度重测');
});

test('QIN-566 AC4: 窄屏由旧版横排外壳左栏和主区域承载，内嵌重复树停用', () => {
    assert.match(html, /#assetCategories \{ min-width: 0; min-height: 0; flex: 1 1 auto !important; flex-direction: row !important;/);
    assert.match(html, /#assetVaultStage \{ flex: 1; min-width: 0; min-height: 0; display: flex/);
    assert.match(html, /#assetVaultFrame \{ flex: 1; width: 100%;/);
    assert.match(manager, /renderAssetTreePanel\(\)/);
    assert.match(manager, /vault-shell-embedded.*return ''/s);
});

test('AC7: 左栏全部入口共用固定统计行和工具栏行，视图留在资源库页内切换', () => {
    assert.match(manager, /if\(document\.documentElement\.classList\.contains\('vault-shell-embedded'\)\)[\s\S]*root\.insertAdjacentHTML\('afterbegin', `\$\{renderRegistryOverview\(\)\}\$\{renderRegistryToolbar\(null,/);
    assert.ok(manager.includes("${embeddedVault ? '' : renderRegistryOverview()}"), '独立资产管理页仍显示统计区');
    assert.ok(manager.includes("${embeddedVault ? '' : renderRegistryToolbar(null, registryCategoryLabel"), '独立资产总览仍显示工具栏');
    assert.ok(manager.includes("${embeddedVault ? '' : renderRegistryToolbar(board, board.name"), '独立自建资源库仍显示工具栏');
    assert.match(vaultCss, /#assetManagerRoot > \.registry-overview-shell \{[\s\S]*grid-row: 1;/);
    assert.match(vaultCss, /#assetManagerRoot > \.registry-toolbar \{[\s\S]*grid-row: 2;/);
    assert.match(vaultCss, /#assetManagerRoot > \.asset-panel\.asset-content \{[\s\S]*grid-row: 3;/);
    for (const id of ['registry', 'scripts', 'projects', 'workflows', 'prompts', 'canvas-assets']) {
        assert.ok(manager.includes(`id:'${id}'`), `资源库缺少入口：${id}`);
    }
    // QIN-547：assets / local 两个看板入口已并入收集箱（local 字面量仍用于本机素材库数据模型）
    assert.ok(!manager.includes("id:'assets'"), '托管资产看板入口应移除');
    assert.ok(!manager.includes("{id:'local', name:'上传资源'"), '上传资源看板入口应移除');
    assert.doesNotMatch(manager, /activeTab === 'governance'/);
});

test('资产列表将本地 indexed 素材映射为媒体 URL 并兼容 size_bytes', () => {
    const start = manager.indexOf('function normalizeRegistryAsset(item={}){');
    const end = findJsFunctionEnd(manager, start);
    assert.ok(start >= 0 && end > start, '资产归一化函数应可定位');
    const normalizeRegistryAsset = runInNewContext(`${manager.slice(start, end)}\nnormalizeRegistryAsset`);

    const local = normalizeRegistryAsset({
        id: 'ast_local',
        kind: 'indexed',
        storage_root_id: 'root_local',
        display_path: 'images/frame.png',
        size_bytes: 2745794,
    });
    assert.equal(local.url, '/api/asset-registry/assets/ast_local/media');
    assert.equal(local.size, 2745794);

    const explicit = normalizeRegistryAsset({
        id: 'ast_explicit',
        storage_root_id: 'root_local',
        latest_image_version_url: '/versions/original/media',
        public_url: '/public.png',
        url: '/asset.png',
        size_bytes: '42',
    });
    assert.equal(explicit.url, '/versions/original/media');
    assert.equal(explicit.size, 42);

    const remote = normalizeRegistryAsset({
        id: 'ast_remote',
        is_remote: true,
        storage_root_id: 'root_local',
        size_bytes: 7,
    });
    assert.equal(remote.url, '');
});

test('QIN-504 AC1: 虚拟网格渲染后重新绑定滚动窗口', () => {
    const renderStart = manager.indexOf('function render(){');
    const renderEnd = findJsFunctionEnd(manager, renderStart);
    assert.ok(renderStart >= 0 && renderEnd > renderStart);
    const render = manager.slice(renderStart, renderEnd);
    assert.ok(render.indexOf('scheduleRegistryVirtualWindow();') > render.indexOf('scheduleRegistryMasonryLayout();'));
});

test('QIN-504 AC2: 虚拟卡片按预览尺寸占用固定宽度列', async () => {
    const h = await openLayoutHost();
    const grid = {clientWidth:1750,querySelectorAll:() => []};
    let template = '176px 176px 176px 176px 176px 176px 176px 176px 176px';
    patchRootQuery(h, {'.registry-grid':grid});
    h.patchGlobal('getComputedStyle', () => ({gridTemplateColumns:template,columnGap:'10px',rowGap:'10px',gridAutoRows:'8px'}));
    (await h.get('setRegistryCardSize'))(176);
    (await h.get('setRegistrySimple'))(false);
    (await h.get('setRegistryAspect'))('square');
    await seedVirtualHeightCache(h, [{id:'a'},{id:'b'}], () => 300);
    const layout = await h.get('registryVirtualLayout');
    const regular = layout([{id:'a'},{id:'b'}]);
    assert.equal(regular.cols, 9);
    assert.equal(regular.cardWidth, 176);
    template = 'repeat(9, minmax(0px, 1fr))';
    assert.equal(layout([{id:'a'},{id:'b'}]).cols, 9);
});

test('QIN-504 AC6: 瀑布流进入虚拟窗口后保留逐列高度差并完整覆盖可视区', async () => {
    const h = await openLayoutHost();
    const grid = {clientWidth:1750,querySelectorAll:() => []};
    patchRootQuery(h, {'.registry-grid':grid});
    h.patchGlobal('getComputedStyle', () => ({gridTemplateColumns:'repeat(9, minmax(0px, 1fr))',columnGap:'10px',rowGap:'10px',gridAutoRows:'8px'}));
    (await h.get('setRegistryCardSize'))(176);
    (await h.get('setRegistryAspect'))('original');
    (await h.get('setRegistrySimple'))(false);
    const registryVirtualLayout = await h.get('registryVirtualLayout');
    const registryVirtualRange = await h.get('registryVirtualRange');
    const heights = [500,100,200,300,400,150,250];
    const items = Array.from({length:301}, (_,index) => ({
        id:`asset-${index}`,
        virtualHeight:heights[index % heights.length],
    }));
    await seedVirtualHeightCache(h, items, item => item.virtualHeight);
    const beforeAppend = registryVirtualLayout(items.slice(0,100));
    const layout = registryVirtualLayout(items);

    assert.equal(layout.cols, 9);
    assert.deepEqual(layout.itemLayouts.slice(0, 9).map(position => position.top), Array(9).fill(0));
    assert.deepEqual(layout.itemLayouts.slice(0, 9).map(position => position.column), [0,1,2,3,4,5,6,7,8]);
    for(let column=0; column<layout.cols; column++){
        const positions = layout.itemLayouts.filter(position => position.column === column);
        for(let i=1; i<positions.length; i++){
            assert.equal(positions[i].top - (positions[i-1].top + positions[i-1].height), 10, '同列卡片间距固定且不重叠');
        }
    }
    assert.ok(layout.rowTops.every((top,index,tops) => index === 0 || top >= tops[index - 1]), '按素材顺序的 top 位置保持单调，供二分窗口定位');
    assert.deepEqual(
        layout.itemLayouts.slice(0,100).map(({left,top,span}) => [left,top,span]),
        beforeAppend.itemLayouts.map(({left,top,span}) => [left,top,span]),
        '加载第二页时，已有卡片位置不应被重新打乱',
    );

    const scrollTop = 3000;
    const viewportHeight = 500;
    const range = registryVirtualRange(items, layout, scrollTop, viewportHeight);
    const visibleStart = scrollTop - 3 * 260;
    const visibleEnd = scrollTop + viewportHeight + 3 * 260;
    assert.ok(range.start > 0);
    assert.ok(range.end < items.length);
    layout.itemLayouts.forEach((position,index) => {
        if(position.top + position.height >= visibleStart && position.top <= visibleEnd){
            assert.ok(index >= range.start && index < range.end, `可视区中的 ${items[index].id} 应在虚拟窗口中`);
        }
    });
});

test('QIN-504 AC6: 现有卡片按 DOM 实测高度续接 CSS 瀑布行', async () => {
    const h = await openLayoutHost();
    const measuredCards = [
        {dataset:{registryCard:'asset-a'},getBoundingClientRect:() => ({height:501})},
        {dataset:{registryCard:'asset-b'},getBoundingClientRect:() => ({height:101})},
    ];
    const grid = {clientWidth:1750,querySelectorAll:() => measuredCards};
    patchRootQuery(h, {'.registry-grid':grid});
    h.patchGlobal('getComputedStyle', () => ({gridTemplateColumns:'repeat(7, minmax(0px, 1fr))',columnGap:'10px',rowGap:'10px',gridAutoRows:'8px'}));
    (await h.get('setRegistryCardSize'))(176);
    (await h.get('setRegistryAspect'))('original');
    (await h.get('setRegistrySimple'))(false);
    const layout = (await h.get('registryVirtualLayout'))([
        {id:'asset-a',virtualHeight:150},
        {id:'asset-b',virtualHeight:500},
        {id:'asset-c',virtualHeight:220},
    ], 0, false);

    assert.equal(layout.itemLayouts[0].height, 501);
    assert.equal(layout.itemLayouts[1].height, 101);
    const firstSpan = layout.itemLayouts[0].span;
    const previousSpanHeight = Math.max(0, firstSpan - 1) * layout.rowHeight + Math.max(0, firstSpan - 2) * layout.rowGap;
    const assignedSpanHeight = firstSpan * layout.rowHeight + (firstSpan - 1) * layout.rowGap;
    assert.ok(previousSpanHeight < layout.itemLayouts[0].height && assignedSpanHeight >= layout.itemLayouts[0].height);
});

test('QIN-504 AC6: 首次虚拟渲染沿用已有滚动窗口，避免回顶后重复绘制', async () => {
    const h = await openLayoutHost();
    let measuredWidth = 0;
    let observedScrollTop = 0;
    let observedClientHeight = 0;
    const grid = {get clientWidth(){ measuredWidth = 1720; return 1720; }};
    const scrollRoot = {
        clientWidth:1750,
        get clientHeight(){ observedClientHeight = 700; return 700; },
        get scrollTop(){ observedScrollTop = 1234; return 1234; },
        set scrollTop(value){ void value; },
        querySelector:selector => selector === '.registry-grid' ? grid : null,
    };
    patchRootQuery(h, {'.registry-assets-scroll':scrollRoot, '.registry-grid':grid});
    h.patchGlobal('getComputedStyle', () => ({gridTemplateColumns:'repeat(7, minmax(0px, 1fr))',columnGap:'10px',rowGap:'10px',gridAutoRows:'8px'}));
    (await h.get('setRegistryCardSize'))(176);
    (await h.get('setRegistryAspect'))('original');
    (await h.get('setRegistrySimple'))(false);
    const items = Array(301).fill({id:'asset'});
    await seedVirtualHeightCache(h, items, () => 200);
    const realRender = await h.get('renderRegistryVirtualGrid');
    const stNs = await h.importRel('registry-state.js');
    const renderer = {renderRegistryVirtualGrid:realRender, state:() => stNs.registryVirtualState};
    const markup = renderer.renderRegistryVirtualGrid(items);
    const rangeArgs = [items, null, observedScrollTop, observedClientHeight];

    assert.ok(typeof markup === 'string' && markup.length > 0, '虚拟渲染返回真实网格标记');
    assert.equal(rangeArgs[2], 1234, '首次窗口应直接匹配已有滚动位置');
    assert.equal(rangeArgs[3], 700, '首次窗口应使用真实可视区高度');
    assert.equal(measuredWidth, 1720, '首次布局使用现有网格的实际宽度');
    assert.equal(renderer.state().width, 1720, '首次绘制即记录实际宽度，避免挂载后无意义整窗重绘');
});

test('QIN-504 AC6: 新网格首次绘制前同步恢复滚动锚点', () => {
    const restoreSource = functionSource('restoreRegistryVirtualScroll');
    let scrollTop = 0;
    const scrollRoot = {
        get scrollTop(){ return scrollTop; },
        set scrollTop(value){ scrollTop = value; },
        querySelectorAll:() => [{
            dataset:{registryCard:'asset-a'},
            getBoundingClientRect:() => ({top:1300 - scrollTop}),
        }],
        getBoundingClientRect:() => ({top:0}),
    };
    const restore = new Function(`${restoreSource}\nreturn restoreRegistryVirtualScroll;`)();

    restore(scrollRoot, 1200, 'asset-a', 80);

    assert.equal(scrollRoot.scrollTop, 1220, '按旧卡片视口偏移修正新容器位置，避免首帧从顶部重绘');
});

test('QIN-504 AC3: 快速分页后同步资产库计数与续载状态', () => {
    const footer = functionSource('syncRegistryVaultFooter');
    const loadStart = manager.indexOf('async function loadMoreRegistryAssets(){');
    const loadEnd = findJsFunctionEnd(manager, loadStart);
    assert.ok(loadStart >= 0 && loadEnd > loadStart);
    assert.match(footer, /已加载\$\{registryPageHasMore/);
    assert.match(footer, /spans\[2\]\.hidden = registryPageHasMore/);
    assert.doesNotMatch(footer, /下滑加载更多/);
    assert.match(manager.slice(loadStart, loadEnd), /syncRegistryVaultFooter\(\);/);
});
test('QIN-504 AC5: 图片延迟加载使用透明占位，透出素材卡片深色底色', () => {
    const deferred = functionSource('deferRegistryPreviewThumb');
    const placeholder = manager.match(/const REGISTRY_PREVIEW_PLACEHOLDER = '([^']+)';/);
    assert.ok(placeholder, '应定义缩略图占位资源');
    assert.match(placeholder[1], /^data:image\/svg\+xml,/);
    assert.doesNotMatch(placeholder[1], /(?:fill=|#(?:fff|ffffff))/i);
    assert.match(deferred, /setAttribute\('src', REGISTRY_PREVIEW_PLACEHOLDER\)/);
});

test('QIN-504 AC6: 已加载预览离开虚拟窗口后上下返回仍复用原图片节点', () => {
    const loadedImage = {
        dataset:{registryPreviewLoaded:'true'},
        currentSrc:'https://example.test/thumb/asset-a.png',
        isConnected:true,
    };
    const card = image => ({
        dataset:{registryCard:'asset-a'},
        querySelectorAll:() => [image],
    });
    loadedImage.closest = () => card(loadedImage);
    const placeholder = {
        dataset:{registryPreviewSrc:'/thumb/asset-a.png'},
        closest:null,
        replaceWith(image){
            this.replacedWith = image;
            image.isConnected = true;
            this.isConnected = false;
        },
    };
    placeholder.closest = () => card(placeholder);
    let visibleImages = [loadedImage];
    const root = {
        querySelectorAll(selector){
            return selector.includes('registry-preview-loaded')
                ? visibleImages.filter(image => image.dataset.registryPreviewLoaded === 'true')
                : visibleImages.filter(image => image.dataset.registryPreviewSrc);
        },
    };
    const buildCache = new Function(
        'root','document',
        `const registryPreviewImageCache = new Map();\n${functionSource('registryPreviewCacheKey')}\n${functionSource('captureRegistryPreviewImages')}\n${functionSource('restoreRegistryPreviewImages')}\nreturn {captureRegistryPreviewImages, restoreRegistryPreviewImages};`,
    );
    const {captureRegistryPreviewImages, restoreRegistryPreviewImages} = buildCache(root, {baseURI:'https://example.test/assets.html'});
    const cache = captureRegistryPreviewImages();

    loadedImage.isConnected = false;
    visibleImages = [placeholder];
    restoreRegistryPreviewImages(cache);
    assert.equal(placeholder.replacedWith, loadedImage);

    loadedImage.isConnected = false;
    const returnedPlaceholder = {...placeholder, replacedWith:null};
    returnedPlaceholder.closest = () => card(returnedPlaceholder);
    visibleImages = [returnedPlaceholder];
    restoreRegistryPreviewImages(cache);
    assert.equal(returnedPlaceholder.replacedWith, loadedImage);

    const update = functionSource('updateRegistryVirtualWindow');
    const captureIndex = update.indexOf('captureRegistryPreviewImages()');
    const rebuildIndex = update.indexOf('grid.innerHTML =');
    const restoreIndex = update.indexOf('restoreRegistryPreviewImages(registryPreviewCache)');
    const scheduleIndex = update.indexOf('scheduleRegistryPreviewImages()');
    assert.ok(captureIndex >= 0 && rebuildIndex > captureIndex && restoreIndex > rebuildIndex && scheduleIndex > restoreIndex);
});

test('QIN-504 AC7: 只在向下滚动时预加载视口外下一批20张预览', async () => {
    const h = await openLayoutHost();
    const visibleImages = [100, 200, 300].map((top,index) => ({id:`visible-${index}`, baseTop:top}));
    const aheadImages = Array.from({length:40}, (_,index) => ({id:`ahead-${index}`, baseTop:1000 + index * 100}));
    const images = [...visibleImages, ...aheadImages].map(image => ({
        id:image.id,
        dataset:{registryPreviewSrc:`/thumb/${image.id}.png`},
        getBoundingClientRect(){
            const top = image.baseTop - scrollRoot.scrollTop;
            return {top,bottom:top + 80,left:10,right:90};
        },
    }));
    const callbacks = [];
    const listeners = {};
    let currentTime = 500;
    const scrollRoot = {
        scrollTop:0,
        addEventListener(name,listener){listeners[name] = listener;},
        removeEventListener(name){delete listeners[name];},
        getBoundingClientRect(){return {top:0,bottom:600,left:0,right:100};},
    };
    const activated = [];
    const syncActivated = () => {
        activated.length = 0;
        for(const image of images){
            if(image.dataset.registryPreviewQueued === 'true') activated.push(image.id);
        }
    };
    patchRootQuery(h, {}, {'*':() => images.filter(image => image.dataset.registryPreviewSrc)});
    h.patchGlobal('requestAnimationFrame', callback => { callbacks.push(callback); return callbacks.length; });
    h.patchGlobal('innerHeight', 600);
    if(globalThis.window && globalThis.window !== globalThis) globalThis.window.innerHeight = 600;
    h.patchGlobal('performance', {now:() => currentTime});
    const schedule = (await h.importRel('registry-grid-query.js')).scheduleRegistryPreviewFallback;

    schedule(scrollRoot);
    syncActivated();
    assert.deepEqual(activated, visibleImages.map(image => image.id));

    scrollRoot.scrollTop = 50;
    listeners.scroll();
    callbacks.shift()();
    syncActivated();
    assert.equal(activated.length, 3, '普通滚动只补充当前视口素材');

    listeners.wheel({deltaY:50});
    callbacks.shift()();
    syncActivated();
    assert.equal(activated.length, 23, '下滑后只在当前可见项之外再加载20张');
    assert.equal(activated.filter(id => id.includes('ahead-')).length, 20);

    currentTime = 550;
    listeners.wheel({deltaY:50});
    assert.equal(callbacks.length, 0, '同一连续滚轮动作的重复事件不重复排一批');

    scrollRoot.scrollTop = 0;
    currentTime = 560;
    listeners.wheel({deltaY:-50});
    callbacks.shift()();
    syncActivated();
    assert.equal(activated.length, 23, '上滑不继续加载新的视口外批次');

    scrollRoot.scrollTop = 50;
    currentTime = 570;
    listeners.wheel({deltaY:50});
    callbacks.shift()();
    syncActivated();
    assert.equal(activated.length, 43, '继续下滑时才加载下一批20张');
    assert.equal(manager.match(/const REGISTRY_PREVIEW_ROOT_MARGIN = '([^']+)'/)?.[1], '96px 0px'); // 【QIN-609】200px→96px

    assert.match(manager, /const REGISTRY_PAGE_SIZE = 1500/);
    assert.match(functionSource('loadMoreRegistryAssets'), /registryQueryString\(\{offset,cursor\}\)/);
    assert.match(functionSource('prefetchRegistryNextPage'), /registryQueryString\(\{offset,cursor\}\)/);
});

test('QIN-532: Shift+滚轮可缩至 96px 并提示边界', async () => {
    const h = await openLayoutHost();
    let save;
    let status = '';
    const content = {style:{setProperty(){}}};
    patchRootQuery(h, {'*':() => null}, {'*':() => [content]});
    const statusEl = h.document.getElementById('assetStatus');
    Object.defineProperty(statusEl, 'textContent', {configurable:true, get(){ return status; }, set(v){ status = String(v); }});
    h.patchGlobal('localStorage', {setItem(){}, getItem:() => null, removeItem(){}});
    const saveTimers = [];
    h.patchGlobal('setTimeout', (fn, ms) => { if(Number(ms) === 240){ saveTimers.push(fn); return 1; } return 0; });
    h.patchGlobal('clearTimeout', () => {});
    (await h.get('setRegistryCardSize'))(108);
    const wheel = await h.get('handleRegistryCardResizeWheel');
    const stNs = await h.importRel('registry-state.js');
    const handle = {handle:wheel, size:() => stNs.registryCardSize};
    handle.handle({shiftKey:true, deltaY:1, target:{closest:() => true}, preventDefault(){}});
    save = saveTimers.shift();
    save();
    assert.equal(handle.size(), 96);
    assert.equal(status, '预览大小 96px（已到最小）');
});

test('QIN-532: 图片异步改变高度后合并重测并修正虚拟布局', async () => {
    const h = await openLayoutHost();
    let frame;
    let updates = 0;
    const cards = [{dataset:{registryCard:'a'}, getBoundingClientRect:() => ({height:300})}];
    const scrollRoot = {scrollTop:0,clientHeight:300,clientWidth:500};
    const grid = {
        clientWidth:500,
        closest:() => scrollRoot,
        querySelectorAll:selector => selector === 'img[data-registry-preview-loaded="true"]' ? [] : cards,
        style:{setProperty:(key) => { if(key === '--registry-virtual-height') updates += 1; }},
    };
    patchRootQuery(h, {'[data-registry-virtual-grid]':grid, '.registry-grid':grid}, {'*':() => []});
    h.patchGlobal('getComputedStyle', () => ({gridTemplateColumns:'repeat(4, 1fr)',columnGap:'10px',rowGap:'10px',gridAutoRows:'8px'}));
    const items = Array.from({length:121}, (_, i) => ({id:i === 0 ? 'a' : `it-${i}`,kind:'image'}));
    (await h.get('setRegistryAssets'))(items);
    (await h.get('setRegistryCardSize'))(176);
    (await h.get('setRegistryAspect'))('square');
    (await h.get('setRegistrySimple'))(false);
    const realItems = (await h.get('registryVirtualItemsForActiveBoard'))().items;
    await seedVirtualHeightCache(h, realItems, () => 100, 500);
    const layoutFn = await h.get('registryVirtualLayout');
    const rangeFn = await h.get('registryVirtualRange');
    const keyFn = await h.get('registryVirtualStateKey');
    const expectedLayout = layoutFn(realItems, 500, true);
    const expectedRange = rangeFn(realItems, expectedLayout, 0, 300);
    (await h.get('setRegistryVirtualState'))({
        ...expectedLayout,
        width:500,
        key:keyFn(realItems),
        start:expectedRange.start,
        end:expectedRange.end,
        itemLayouts:expectedLayout.itemLayouts.map(p => ({...p, top:0, height:120})),
    });
    h.patchGlobal('requestAnimationFrame', cb => { if(!frame) frame = cb; return 1; });
    const schedule = await h.get('scheduleRegistryVirtualRemeasure');
    schedule();
    schedule();
    frame();
    const forceObserved = updates === 1;
    assert.equal(forceObserved, true);
    assert.equal(updates,1);
});
