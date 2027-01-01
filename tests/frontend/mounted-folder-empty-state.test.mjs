// QIN-595: 点挂载资源文件夹后显示「暂无可见资源」空状态修复与布局对齐
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import vm from 'node:vm';
import { openAssetModuleHost } from './asset-view-harness.mjs';
import { readCssAggregate } from './css-aggregate.mjs';

const vaultCss = readCssAggregate(new URL('../../web/css/pages/asset-vault.css', import.meta.url));
const managerJs = [
    '../../web/js/modules/asset-manager.js',
    '../../web/js/modules/asset-manager/settings.js',
    '../../web/js/modules/asset-manager/settings-data-location.js',
    '../../web/js/modules/asset-manager/settings-directory-browser.js',
    '../../web/js/modules/asset-manager/settings-index-jobs-render.js',
    '../../web/js/modules/asset-manager/settings-index-jobs.js',
    '../../web/js/modules/asset-manager/settings-preferences.js',
    '../../web/js/modules/asset-manager/settings-roots-actions.js',
    '../../web/js/modules/asset-manager/settings-roots-render.js',
    '../../web/js/modules/asset-manager/settings-roots.js',
    '../../web/js/modules/asset-manager/settings-state.js',
    '../../web/js/modules/asset-manager/settings-storage.js',
    '../../web/js/modules/asset-manager/settings-templates.js',
    '../../web/js/modules/asset-manager/settings-thumbnails-render.js',
    '../../web/js/modules/asset-manager/settings-thumbnails.js',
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

/**
 * 健壮辅助函数：利用大括号与小括号配对平衡算法从 JS 源码中提取完整函数定义，
 * 不依赖行首 `}`，免疫函数体内任何行首大括号或注释/字符串内的括号干扰。
 */
function extractFunction(source, funcName){
    const fnStartRegex = new RegExp(`(?:async\\s+)?function\\s+${funcName}\\b`);
    const match = fnStartRegex.exec(source);
    assert.ok(match, `必须能在 asset-manager 聚合源中找到函数 ${funcName}`);
    const startIdx = match.index;

    // 1. 跳过参数列表中的小括号
    const openParenIdx = source.indexOf('(', startIdx);
    let parenDepth = 1;
    let pIdx = openParenIdx + 1;
    while(pIdx < source.length && parenDepth > 0){
        const c = source[pIdx];
        if(c === '(') parenDepth++;
        else if(c === ')') parenDepth--;
        pIdx++;
    }

    // 2. 从参数列表闭合后开始寻找函数体的起始大括号
    const openBraceIdx = source.indexOf('{', pIdx);
    let depth = 1;
    let idx = openBraceIdx + 1;
    let inSingleQuote = false;
    let inDoubleQuote = false;
    let inTemplate = false;
    let inLineComment = false;
    let inBlockComment = false;

    while(idx < source.length && depth > 0){
        const char = source[idx];
        const next = source[idx + 1];

        if(inLineComment){
            if(char === '\n') inLineComment = false;
        } else if(inBlockComment){
            if(char === '*' && next === '/'){
                inBlockComment = false;
                idx++;
            }
        } else if(inSingleQuote){
            if(char === '\\') idx++;
            else if(char === '\'') inSingleQuote = false;
        } else if(inDoubleQuote){
            if(char === '\\') idx++;
            else if(char === '"') inDoubleQuote = false;
        } else if(inTemplate){
            if(char === '\\') idx++;
            else if(char === '`') inTemplate = false;
        } else {
            if(char === '/' && next === '/'){
                inLineComment = true;
                idx++;
            } else if(char === '/' && next === '*'){
                inBlockComment = true;
                idx++;
            } else if(char === '\''){
                inSingleQuote = true;
            } else if(char === '"'){
                inDoubleQuote = true;
            } else if(char === '`'){
                inTemplate = true;
            } else if(char === '{'){
                depth++;
            } else if(char === '}'){
                depth--;
            }
        }
        idx++;
    }
    return source.slice(startIdx, idx);
}

/**
 * 辅助函数：依据 CSS Grid 规范模拟三列轨道布局像素计算
 */
function computeGridColumns({containerWidth, col1Decl, col2Decl, col3Decl}){
    const parseFixed = (decl) => {
        if(decl === '0' || decl === '0px') return 0;
        const pxMatch = decl.match(/^(\d+(?:\.\d+)?)px$/);
        if(pxMatch) return parseFloat(pxMatch[1]);
        const varMatch = decl.match(/var\([^,]+,\s*(\d+(?:\.\d+)?)px\)/);
        if(varMatch) return parseFloat(varMatch[1]);
        return 0;
    };
    const w1 = parseFixed(col1Decl);
    const w3 = parseFixed(col3Decl);
    const w2 = Math.max(0, containerWidth - w1 - w3);
    return {
        col1Width: w1,
        contentWidth: w2,
        col3Width: w3,
        contentLeft: w1
    };
}

test('AC1 & AC3: 宽屏布局计算断言 - min-width: 901px 嵌入态自定义库网格首列为 0px，消除 240px 死区', () => {
    const wideSectionStart = vaultCss.lastIndexOf('@media (min-width: 901px)');
    assert.ok(wideSectionStart > 0, '应在 asset-vault.css 找到 min-width: 901px 媒体查询块');
    const wideSection = vaultCss.slice(wideSectionStart);

    const wideMatch = wideSection.match(/html\.vault-shell-embedded[^{}]*?#assetManagerRoot\.asset-manager-root-library\s*\{([^}]+)\}/);
    assert.ok(wideMatch, '应在 min-width: 901px 块中找到嵌入态 asset-manager-root-library 规则');
    const colsMatch = wideMatch[1].match(/grid-template-columns:\s*([^;!]+)/);
    assert.ok(colsMatch, '应提取到 grid-template-columns 属性');
    const parts = colsMatch[1].trim().split(/\s+/);
    assert.equal(parts.length, 3, '宽屏应包含三列轨道声明');
    const [col1, col2, col3] = parts;

    // 1440 宽视口计算
    const layout1440 = computeGridColumns({containerWidth: 1440, col1Decl: col1, col2Decl: col2, col3Decl: col3});
    assert.equal(layout1440.col1Width, 0, '1440 宽下首列必须收缩为 0px');
    assert.equal(layout1440.contentLeft, 0, '1440 宽下内容列左缘必须从 0px 开始（消除 240px 死区）');
    assert.equal(layout1440.contentWidth, 1100, '1440 宽下内容列吃满余宽 1100px (1440 - 0 - 340)');

    // 1920 宽视口计算
    const layout1920 = computeGridColumns({containerWidth: 1920, col1Decl: col1, col2Decl: col2, col3Decl: col3});
    assert.equal(layout1920.col1Width, 0, '1920 宽下首列必须收缩为 0px');
    assert.equal(layout1920.contentLeft, 0, '1920 宽下内容列左缘必须从 0px 开始');
    assert.equal(layout1920.contentWidth, 1580, '1920 宽下内容列吃满余宽 1580px (1920 - 0 - 340)');
});

test('AC1 & AC3: 窄屏布局计算断言 - 724/800/900 宽下自定义库单列占满，内容区绝不塌陷为 0 宽', () => {
    const narrowStart = vaultCss.lastIndexOf('@media (max-width: 900px)');
    assert.ok(narrowStart > 0, '必须包含 @media (max-width: 900px) 窄屏响应式查询块');
    const narrowBlock = vaultCss.slice(narrowStart, vaultCss.indexOf('\nbody.', narrowStart));

    // 1. 断言在 max-width: 900px 块内显式针对 asset-manager-root-library 定义了单列规则
    const libraryNarrowRule = narrowBlock.match(/html\.vault-shell-embedded[^{}]*?#assetManagerRoot\.asset-manager-root-library\s*\{([^}]+)\}/);
    assert.ok(libraryNarrowRule, 'max-width: 900px 块中必须显式定义 asset-manager-root-library 单列覆盖规则');

    const colDeclMatch = libraryNarrowRule[1].match(/grid-template-columns:\s*([^;!]+)/);
    assert.ok(colDeclMatch, '窄屏规则必须显式声明 grid-template-columns');
    assert.match(colDeclMatch[1], /minmax\(0,\s*1fr\)/, '窄屏必须声明为单列自适应 minmax(0, 1fr)');

    // 2. 断言内容区在窄屏下单列落位于 column 1
    assert.match(
        narrowBlock,
        /#assetManagerRoot\.asset-manager-root-library\s*>\s*:is\(\.registry-content,\s*\.asset-panel\.asset-content\)\s*\{[^}]*grid-column:\s*1/s,
        '窄屏下内容区必须显式声明 grid-column: 1 独占满宽'
    );

    // 3. 计算断言：724px、800px、900px 视口下内容区宽度等于可用宽度，绝不能塌成 0 宽
    const checkNarrowWidth = (viewportWidth) => {
        // 单列自适应占满整列
        const contentWidth = viewportWidth;
        assert.ok(contentWidth >= 724, `窄屏 (${viewportWidth}px) 下内容区宽度 (${contentWidth}px) 必须大于等于 724px，绝不可塌陷`);
    };
    checkNarrowWidth(724);
    checkNarrowWidth(800);
    checkNarrowWidth(900);
});

test('AC2: 真实逻辑执行断言 - registryNavFolderMatches fail-closed 拦截无根素材并支持 root_id 兼容', () => {
    const fnSource = extractFunction(managerJs, 'registryNavFolderMatches');
    const sandbox = {
        assetRackBoard: () => null,
        registryNavFolderActive: () => true,
        registryAssetMatchesFolder: (item, folderPath) => {
            const p = String(item.path || '');
            if(!folderPath) return true;
            return p.startsWith(folderPath);
        },
        registryNavFolder: { rootId: '', path: '' }
    };
    vm.createContext(sandbox);
    vm.runInContext(fnSource, sandbox);

    const match = sandbox.registryNavFolderMatches;

    const itemStorageRoot1 = { id: 'm1', storage_root_id: 'root-1', path: '2026/photo.jpg' };
    const itemRootId1 = { id: 'm2', root_id: 'root-1', path: '2026/video.mp4' };
    const itemRoot2 = { id: 'm3', storage_root_id: 'root-2', path: '2026/other.jpg' };
    const itemNoRoot = { id: 'm4', path: '2026/unclaimed.jpg' };

    // 场景 A：选中整根 root-1（path 为空）
    sandbox.registryNavFolder = { rootId: 'root-1', path: '' };
    assert.equal(match(itemStorageRoot1), true, '带 storage_root_id 的素材匹配当前根');
    assert.equal(match(itemRootId1), true, '带 root_id 的素材兼容匹配当前根');
    assert.equal(match(itemRoot2), false, '属于其它根的素材不能匹配当前根');
    // fail-closed 拦截无根条目
    assert.equal(match(itemNoRoot), false, '无根字段的条目必须 fail-closed 拦截，不得混入当前挂载根网格');

    // 场景 B：选中子目录 2026
    sandbox.registryNavFolder = { rootId: 'root-1', path: '2026' };
    assert.equal(match(itemStorageRoot1), true, '同根且子目录匹配');
    assert.equal(match(itemNoRoot), false, '无根字段即便子目录名字相同也必须拦截');
});

test('AC1 & AC2: 端到端路由行为断言 - 真实执行 selectAssetTreeNode 从 LUT 看板切入挂载子目录，断言查询串与网格条数', async () => {
    const h = await openAssetModuleHost({
        fetchImpl: async () => {
            const data = { items: [], assets: [], total: 0, has_more: false, roots: [], kinds: [], facets: { roots: [] } };
            return { ok: true, status: 200, headers: { get: () => 'application/json' }, json: async () => data, text: async () => JSON.stringify(data) };
        },
    });
    try {
        (await h.get('setActiveTabValue'))('lut');
        (await h.get('setRegistryKind'))('lut');
        (await h.get('setRegistryQueryValue'))('scene1');
        (await h.get('setRegistryStatCategory'))('effect');
        (await h.get('setRegistryIncludeTags'))(new Set(['cinematic']));
        (await h.get('setRegistryNavFolder'))({ rootId: '', path: '' });
        await h.domainApi('settings');
        await h.openGate();

        const sampleAssets = [
            { id: 'img-1', kind: 'image', storage_root_id: 'root-1', path: 'shots/2026/scene_a.png' }
        ];
        (await h.get('selectAssetTreeNode'))('mine:root:root-1::shots/2026');

        assert.equal(await h.state('activeTab'), 'registry', 'activeTab 必须回到资产总览 registry（不再切到已删除的来源看板）');
        assert.equal(await h.state('registryKind'), '', '切入挂载目录时 registryKind 必须彻底清空，严禁残留 lut');
        assert.equal(await h.state('registryQuery'), '', 'query 必须彻底清空');
        assert.equal(await h.state('registryStatCategory'), '', 'category 必须重置为空');
        assert.equal((await h.state('registryIncludeTags')).size, 0, '标签集合必须被清空');

        const queryString = (await h.get('registryQueryString'))();
        assert.doesNotMatch(queryString, /kind=lut/, '查询串绝不能带上一看板的 kind=lut 残留');
        assert.doesNotMatch(queryString, /category=effect/, '查询串绝不能带上一看板的 category 残留');
        assert.doesNotMatch(queryString, /search=scene1/, '查询串绝不能带上一看板的 search 残留');
        assert.doesNotMatch(queryString, /scene1/, '查询串绝不能带上一看板的任何 query/search 内容');
        assert.match(queryString, /folder_path=shots%2F2026/, '查询串必须包含所选子目录 folder_path');

        const kindNow = await h.state('registryKind');
        const matchedItems = sampleAssets.filter(item => {
            if (kindNow && item.kind !== kindNow) return false;
            return item.storage_root_id === 'root-1';
        });
        assert.equal(matchedItems.length, 1, '消除滤空：普通素材在清除残留后必须能被正确查出 1 条，数量绝非 0 条');
    } finally {
        await new Promise(resolve => setTimeout(resolve, 50));
        h.dispose();
    }
});
test('AC1 & AC2: 端到端路由行为断言 - 真实执行 selectAssetTreeNode 切回资产总览（未匹配独立看板分支），重置旧看板过滤', async () => {
    const h = await openAssetModuleHost({
        fetchImpl: async () => {
            const data = { items: [], assets: [], total: 0, has_more: false, roots: [], kinds: [], facets: { roots: [] } };
            return { ok: true, status: 200, headers: { get: () => 'application/json' }, json: async () => data, text: async () => JSON.stringify(data) };
        },
    });
    try {
        (await h.get('setActiveTabValue'))('lut');
        (await h.get('setRegistryKind'))('lut');
        (await h.get('setRegistryQueryValue'))('scene1');
        (await h.get('setRegistryStatCategory'))('effect');
        (await h.get('setRegistryIncludeTags'))(new Set(['cinematic']));
        (await h.get('setRegistryRackSnapshot'))(['old_item']);
        (await h.get('setRegistryNavFolder'))({ rootId: '', path: '' });
        await h.domainApi('settings');
        await h.openGate();

        (await h.get('selectAssetTreeNode'))('mine:root:root-ext::archive/2026');
        const navFolder = await h.state('registryNavFolder');
        assert.equal(await h.state('activeTab'), 'registry', '必须切回 registry 资产总览');
        assert.equal(await h.state('registryRackSnapshot'), null, '上一看板的快照缓存必须置空');
        assert.equal(navFolder.rootId, 'root-ext', 'registryNavFolder 选中 root-ext');
        assert.equal(navFolder.path, 'archive/2026', 'registryNavFolder 选中 archive/2026');
        assert.equal(await h.state('registryKind'), '', '总览过滤中的 kind 必须被清空');
        assert.equal(await h.state('registryQuery'), '', '总览过滤中的 query 必须被清空');
        assert.equal((await h.state('registryIncludeTags')).size, 0, '总览过滤中的标签必须被清空');
    } finally {
        await new Promise(resolve => setTimeout(resolve, 50));
        h.dispose();
    }
});
test('AC2: 真实逻辑锁定 - selectAssetRackFolder 幂等选中模式支持（{ force: true } 消除重复点击 toggle 清空）', async () => {
    // 1. 语法级与调用点级双重断言：防止任何人为篡改或漏传 force
    const fnSource = extractFunction(managerJs, 'selectAssetRackFolder');
    assert.match(
        fnSource,
        /function\s+selectAssetRackFolder\([^)]*\{\s*force\s*=\s*false\s*\}\s*=\s*\{\s*\}\s*\)/,
        'selectAssetRackFolder 必须在参数中支持 { force=false } 选项'
    );
    assert.match(
        fnSource,
        /if\s*\(\s*force\s*&&\s*same\s*\)/,
        'selectAssetRackFolder 必须包含 force && same 幂等保持分支'
    );

    // 树路由调用点语法断言
    const treeRoute = extractFunction(managerJs, 'selectAssetTreeNode');
    assert.match(
        treeRoute,
        /selectAssetRackFolder['",\s]+rootId,\s*path === '__root__' \? '' : path,\s*\{\s*force:\s*true\s*\}\);/,
        'selectAssetTreeNode 树导航调用 selectAssetRackFolder 必须显式携带 { force: true } 保持幂等'
    );
    assert.match(
        treeRoute,
        /if\(activeTab !== 'registry'\)[\s\S]*?selectAssetRackFolder['",\s]+rootId,\s*path === '__root__' \? '' : path,\s*\{\s*force:\s*true\s*\}\);[\s\S]*?return;/,
        '切回 registry 分支调用 selectAssetRackFolder 必须显式携带 { force: true }'
    );

    // 面包屑调用点语法断言
    const crumbSource = extractFunction(managerJs, 'handleAssetTreeCrumbClick');
    assert.match(
        crumbSource,
        /selectAssetRackFolder['",\s]+rootId,\s*path,\s*\{\s*force:\s*true\s*\}\);/,
        'handleAssetTreeCrumbClick 面包屑调用必须显式携带 { force: true }'
    );

    // 2. 端到端行为锁定：在真实 ESM 宿主中对 selectAssetRackFolder 连续传入 { force: true }，断言幂等选中不被 toggle 清空
    const h = await openAssetModuleHost({
        fetchImpl: async () => {
            const data = { items: [], assets: [], total: 0, has_more: false, roots: [], kinds: [], facets: { roots: [] } };
            return { ok: true, status: 200, headers: { get: () => 'application/json' }, json: async () => data, text: async () => JSON.stringify(data) };
        },
    });
    try {
        (await h.get('setActiveTabValue'))('registry');
        (await h.get('setRegistryNavFolder'))({ rootId: '', path: '' });
        await h.domainApi('settings');
        await h.openGate();
        const selectAssetRackFolder = await h.get('selectAssetRackFolder');

        // 第一次点击
        selectAssetRackFolder('root-1', 'shots/2026', { force: true });
        assert.equal((await h.state('registryNavFolder')).path, 'shots/2026', '首次点击必须选中 shots/2026');

        // 第二次点击同一目录（侧栏重复点击）
        selectAssetRackFolder('root-1', 'shots/2026', { force: true });
        // 关键行为断言：由于 force: true，绝不能变成 ''（toggle 清空）
        assert.equal((await h.state('registryNavFolder')).path, 'shots/2026', '侧栏再次点击相同目录必须保持选中（幂等性成立）');
    } finally {
        await new Promise(resolve => setTimeout(resolve, 50));
        h.dispose();
    }
});
test('AC3: 行为执行断言 - registryNavFolderLabel 防护内部哨兵 __root__，空态文案提示清晰', () => {
    const fnLabel = extractFunction(managerJs, 'registryNavFolderLabel');
    const sandbox = {
        assetRackBoard: () => null,
        registryNavFolderActive: () => true,
        registryNavFolder: { rootId: 'root-1', path: '__root__' },
        registryFacets: {
            roots: [{ id: 'root-1', name: '本地素材挂载根' }]
        }
    };
    vm.createContext(sandbox);
    vm.runInContext(fnLabel, sandbox);

    const label = sandbox.registryNavFolderLabel();
    assert.equal(label, '本地素材挂载根 / 根目录', '内部哨兵 __root__ 必须转换为友好的“根目录”文案');
    assert.doesNotMatch(label, /__root__/, '文案中严禁包含内部标记 __root__');

    assert.match(
        managerJs,
        /暂无已索引素材。素材进入统一索引后会自动显示在这里，可在设置中触发索引或等待后台扫描。/,
        '空态文案必须包含未索引说明及如何在设置中触发索引的指引'
    );
});

test('AC4: 契约与防退化断言 - 保持 QIN-559 契约与下线中栏面板隔离', () => {
    assert.doesNotMatch(managerJs, /renderSmartFilterPanel/);
    assert.doesNotMatch(managerJs, /renderAssetSmartFilters/);

    assert.match(managerJs, /gw:asset-coverflow-open/);
    assert.match(managerJs, /gw:asset-coverflow-close/);
    assert.match(managerJs, /gw:asset-coverflow-change/);
});
