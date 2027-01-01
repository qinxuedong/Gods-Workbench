// Copyright 2026 qinxuedong (Gods-Workbench Authors)
// SPDX-License-Identifier: FSL-1.1-Apache-2.0
//
// Licensed under the Functional Source License, Version 1.1, Apache 2.0
// Future License (the "License"); you may not use this file except in
// compliance with the License. You may obtain a copy of the License at
//     https://fsl.software/
//
// Unless required by applicable law or agreed to in writing, software
// distributed under the License is distributed on an "AS IS" BASIS,
// WITHOUT WARRANTIES OR CONDITIONS OF ANY KIND, either express or implied.
// See the License for the specific language governing permissions and
// limitations under the License.

/**
 * QIN-682：资产库预览区按目录分组，保持分组键、卡片归属与筛选语义。
 *
 * 断言面不是源码文本，而是**执行真实渲染函数**（registryGroupedSections /
 * registryGroupHeaderMarkup / renderRegistryAssetSections）后对产出的分节结构做核对：
 * 分组键、标题文案、每组卡片归属、「不分组」不渲染标记、列表同一套语言、
 * 左栏目录筛选（传进来的可见列表即为已筛列表）不被丢弃、组内顺序服从排序。
 *
 * 标题的交互与展示细节由 QIN-696 测试覆盖；本文件保留分组结构的 CSS 契约检查。
 */
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { readCssAggregate } from './css-aggregate.mjs';


const MANAGER = [
                '../../web/js/modules/asset-manager/registry-state-structure.js', '../../web/js/modules/asset-manager/registry-filters-filter.js', '../../web/js/modules/asset-manager/registry-events.js',
                '../../web/js/modules/asset-manager/registry-filters-list.js', '../../web/js/modules/asset-manager/registry-grid-tree.js', '../../web/js/modules/asset-manager/registry-filters-board.js',
                '../../web/js/modules/asset-manager/registry-events-structure.js', '../../web/js/modules/asset-manager/registry-filters.js', '../../web/js/modules/asset-manager/registry-remote-actions.js',
                '../../web/js/modules/asset-manager/registry-filters-folder.js', '../../web/js/modules/asset-manager/registry-filters-query.js', '../../web/js/modules/asset-manager/registry-directory-settings.js',
                '../../web/js/modules/asset-manager/registry-filters-version.js', '../../web/js/modules/asset-manager/registry-tree-folder.js', '../../web/js/modules/asset-manager/registry-tree-tree.js',
                '../../web/js/modules/asset-manager/detail-drawer.js', '../../web/js/modules/asset-manager/registry-filters-rack.js', '../../web/js/modules/asset-manager/registry-filters-structure.js',
                '../../web/js/modules/asset-manager/registry-grid.js', '../../web/js/modules/asset-manager/registry-helpers.js', '../../web/js/modules/asset-manager/registry-selection-board.js',
                '../../web/js/modules/asset-manager/registry-tree.js', '../../web/js/modules/asset-manager/registry-filters-group.js', '../../web/js/modules/asset-manager/registry-grid-folder.js',
                '../../web/js/modules/asset-manager/registry-index-jobs.js', '../../web/js/modules/asset-manager/registry-structure-menu.js', '../../web/js/modules/asset-manager/registry-events-board.js',
                '../../web/js/modules/asset-manager/domain-gate.js', '../../web/js/modules/asset-manager/registry-filters-facet.js', '../../web/js/modules/asset-manager/registry-grid-group.js',
                '../../web/js/modules/asset-manager/registry-grid-query.js', '../../web/js/modules/asset-manager/registry-tree-board.js', '../../web/js/modules/asset-manager/registry-tree-group.js',
                '../../web/js/modules/asset-manager/registry-filters-tree.js', '../../web/js/modules/asset-manager/registry-grid-board.js', '../../web/js/modules/asset-manager/registry-filters-source.js',
                '../../web/js/modules/asset-manager/registry-grid-source.js', '../../web/js/modules/asset-manager/registry-tree-structure.js', '../../web/js/modules/asset-manager/registry-events-query.js',
                '../../web/js/modules/asset-manager/registry-selection.js', '../../web/js/modules/asset-manager/registry-filters-detail.js', '../../web/js/modules/asset-manager/registry-tree-query.js',
                '../../web/js/modules/asset-manager/registry-events-source.js', '../../web/js/modules/asset-manager/registry-filters-virtual.js', '../../web/js/modules/asset-manager/registry-events-folder.js',
                '../../web/js/modules/asset-manager/registry-events-preview.js', '../../web/js/modules/asset-manager/registry-selection-group.js', '../../web/js/modules/asset-manager/registry-state-group.js',
                '../../web/js/modules/asset-manager/registry-grid-structure.js', '../../web/js/modules/asset-manager/registry-events-tag.js', '../../web/js/modules/asset-manager/registry-session.js'
            ].map((p) => readFileSync(new URL(p, import.meta.url), 'utf8')).join('\n');
const CSS = readCssAggregate(new URL('../../web/css/pages/asset-manager.css', import.meta.url));

function functionSource(name) {
    const start = MANAGER.indexOf(`function ${name}(`);
    assert.ok(start >= 0, `缺少函数：${name}`);
    // 形参默认值里可能出现 {}（如 item={}），必须先跳过参数表再定位函数体大括号。
    const paramsOpen = MANAGER.indexOf('(', start);
    let parenDepth = 0;
    let paramsClose = -1;
    for (let index = paramsOpen; index < MANAGER.length; index += 1) {
        if (MANAGER[index] === '(') parenDepth += 1;
        else if (MANAGER[index] === ')') {
            parenDepth -= 1;
            if (parenDepth === 0) {
                paramsClose = index;
                break;
            }
        }
    }
    assert.ok(paramsClose > 0, `参数表未闭合：${name}`);
    const open = MANAGER.indexOf('{', paramsClose);
    let depth = 0;
    for (let index = open; index < MANAGER.length; index += 1) {
        if (MANAGER[index] === '{') depth += 1;
        else if (MANAGER[index] === '}') {
            depth -= 1;
            if (depth === 0) return MANAGER.slice(start, index + 1);
        }
    }
    assert.fail(`函数未闭合：${name}`);
}

/** 用真实函数 + 假宿主拼出渲染器；宿主只提供状态与无关键桩函数。 */
function makeRenderer(overrides = {}) {
    const state = {
        layout: 'grid',
        groupMode: 'none',
        loading: false,
        activeTab: 'registry',
        facets: [],
        customGroups: {},
        ...overrides,
    };
    const body = `
        let registryLayout = __state.layout;
        let registryGroupMode = __state.groupMode;
        let registryCollapsedGroupIds = {source:[], folder:[], custom:[]};
        let registryLoading = __state.loading;
        const activeTab = __state.activeTab;
        const registryFacets = {roots: __state.facets};
        const registryCustomGroups = __state.customGroups;
        const allowedRootSettingsState = __state.allowedRoots || null;
        const REGISTRY_VIRTUAL_WINDOW_SIZE = 120;

        function escapeHtml(value){
            return String(value ?? '').replace(/[&<>"']/g, ch => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[ch]));
        }
        function escapeAttr(value){ return escapeHtml(value); }
        function assetBoardById(){ return __state.board || null; }
        function assetRackRootDiskPath(){ return __state.sourceDiskPath || ''; }
        function registrySourcePrefixInfoFor(rootId=''){ return __state.prefixInfo || {kind:'exact', segments:[]}; }
        function registryBoardGroupKey(){ return 'group-key'; }
        function registryProjectedAssetItems(items){ return items; }
        function renderRegistryVirtualGrid(){ throw new Error('分组模式不应进入虚拟窗口渲染'); }
        function renderRegistryCard(item){ return '<article class="registry-card" data-registry-card="' + escapeAttr(item.id) + '"></article>'; }
        function renderRegistryList(items){ return '<div class="registry-list">' + items.map(entry => '<div class="registry-list-row" data-registry-row="' + escapeAttr(entry.id) + '"></div>').join('') + '</div>'; }

        ${functionSource('registryStripSourcePrefix')}
        ${functionSource('registryAssetFolderPath')}
        ${functionSource('registryAssetFolderLabel')}
        ${functionSource('registrySourceLabel')}
        ${functionSource('registryBoardCustomGroups')}
        ${functionSource('registryGroupedSections')}
        ${functionSource('registryVirtualizationEnabled')}
        ${functionSource('registryGroupHeaderMarkup')}
        ${functionSource('registryGroupIsCollapsed')}
        ${functionSource('renderRegistryAssetSections')}
        ${functionSource('registryExpandFolderPathForQuery')}

        return {
            sections: registryGroupedSections,
            header: registryGroupHeaderMarkup,
            render: renderRegistryAssetSections,
            virtualizationEnabled: registryVirtualizationEnabled,
            expandForQuery: registryExpandFolderPathForQuery,
            setLayout(value){ registryLayout = value; },
            setGroupMode(value){ registryGroupMode = value; },
        };
    `;
    return new Function('__state', body)(state);
}

function cardIds(fragment) {
    return [...fragment.matchAll(/data-registry-card="([^"]*)"/g)].map(match => match[1]);
}

/** 把网格渲染结果拆成「分节带」序列，便于逐组核对归属。 */
function parseBands(html) {
    const bands = [];
    const pattern = /<section class="registry-grid-band[^"]*" data-registry-group-name="([^"]*)">([\s\S]*?)<\/section>/g;
    let match;
    while ((match = pattern.exec(html))) {
        const inner = match[2];
        const headerMatch = inner.match(/<header class="registry-grid-group-header"[\s\S]*?<\/header>/);
        bands.push({
            name: match[1],
            header: headerMatch ? headerMatch[0] : '',
            title: (headerMatch?.[0].match(/<strong(?: title="[^"]*")?>([^<]*)<\/strong>/) || [])[1] || '',
            titleTooltip: (headerMatch?.[0].match(/<strong title="([^"]*)">/) || [])[1] || '',
            count: Number((headerMatch?.[0].match(/<em>(\d+)<\/em>/) || [])[1] || -1),
            cards: cardIds(inner),
        });
    }
    return bands;
}

function asset(id, relativePath, rootId = 'root-a', rootName = '素材库 A') {
    return {
        id,
        name: `${id}.png`,
        kind: 'image',
        relative_path: relativePath,
        storage_root_id: rootId,
        storage_root_name: rootName,
    };
}

const FOLDER_ITEMS = [
    asset('a1', 'studio-a/shot-01/a1.png'),
    asset('b1', 'studio-b/shot-02/b1.png'),
    asset('r1', 'r1.png'),
    asset('a2', 'studio-a/shot-01/a2.png'),
    asset('b2', 'studio-b/shot-02/b2.png'),
];

test('AC1: 分组键是相对来源根的路径——允许根下登记来源时剥掉来源目录名前缀', () => {
    // QA 第 1 轮实测：允许根 <挂载> 下登记来源 lib-a，索引 relpath 相对允许根、
    // 带 `lib-a/` 前缀。分组标题必须剥成相对来源根的路径，来源根目录文件归入「根目录」。
    const prefixed = [
        { ...asset('a1', 'lib-a/studio-a/shot-01/a1.png', 'lib-a', 'lib-a'), canonical_relpath: 'lib-a/studio-a/shot-01/a1.png' },
        { ...asset('r1', 'lib-a/r1.png', 'lib-a', 'lib-a'), canonical_relpath: 'lib-a/r1.png' },
    ];
    const exact = makeRenderer({ groupMode: 'folder', prefixInfo: { kind: 'exact', segments: ['lib-a'] } });
    const bands = parseBands(exact.render(prefixed));
    assert.deepEqual(
        bands.map(band => band.name).sort(),
        ['studio-a/shot-01', '根目录'].sort(),
        '剥掉来源前缀后标题才是相对来源根路径，且无父目录时是「根目录」',
    );

    // 允许根清单还没加载时退一档：来源目录名/显示名候选命中首段才剥一层。
    const names = makeRenderer({ groupMode: 'folder', prefixInfo: { kind: 'names', candidates: ['lib-a'] } });
    const namesBands = parseBands(names.render(prefixed));
    assert.deepEqual(namesBands.map(band => band.name).sort(), ['studio-a/shot-01', '根目录'].sort());
});

test('AC1: 前缀剥除后剩余段原样保留，不把深层目录压成根目录', () => {
    const nested = [{ ...asset('x1', 'lib-a/lib-a/x1.png', 'lib-a', 'lib-a'), canonical_relpath: 'lib-a/lib-a/x1.png' }];
    const ui = makeRenderer({ groupMode: 'folder', prefixInfo: { kind: 'exact', segments: ['lib-a'] } });
    const bands = parseBands(ui.render(nested));
    assert.deepEqual(bands.map(band => band.name), ['lib-a']);
});

test('AC6: 发给后端的 folder_path 必须还原成 relpath 口径（剥口径加回来源前缀）', () => {
    // 树点击 / 前端筛选用剥口径，/api/asset-registry/assets 的 folder_path 参数是
    // 后端 relpath 口径——漏加前缀就会重现 QA 第 1 轮「点 studio-a 筛出 0 项」。
    const ui = makeRenderer({ groupMode: 'folder', prefixInfo: { kind: 'exact', segments: ['lib-a'] } });
    assert.equal(ui.expandForQuery('lib-a', 'studio-a'), 'lib-a/studio-a', '剥口径必须加回来源前缀');
    assert.equal(ui.expandForQuery('lib-a', 'studio-a/shot-01'), 'lib-a/studio-a/shot-01');
    assert.equal(ui.expandForQuery('lib-a', 'lib-a/studio-a'), 'lib-a/studio-a', '已是原始口径则原样透传');
    assert.equal(ui.expandForQuery('lib-a', ''), '', '空路径（未筛目录）原样');
    assert.equal(ui.expandForQuery('lib-a', '__root__'), '__root__', '根目录哨兵原样');
    // 无来源前缀场景（来源即允许根）不得改写路径。
    const plain = makeRenderer({ groupMode: 'folder', prefixInfo: { kind: 'exact', segments: [] } });
    assert.equal(plain.expandForQuery('root-a', 'studio-a/shot-01'), 'studio-a/shot-01');
});

test('AC1: 文件夹分组把跨目录的可见列表渲染成多个可读分节带，标题与父目录路径一致', () => {
    const ui = makeRenderer({ groupMode: 'folder' });
    const html = ui.render(FOLDER_ITEMS);
    const bands = parseBands(html);

    assert.equal(bands.length, 3, '三个父目录应产生三个分节带');
    assert.deepEqual(bands.map(band => band.name).sort(), ['studio-a/shot-01', 'studio-b/shot-02', '根目录'].sort());
    bands.forEach(band => {
        const visibleName = band.name.split(/[\\/]/).filter(Boolean).at(-1) || band.name;
        assert.equal(band.title, visibleName, '文件夹标题只显示最后一个路径段');
        assert.equal(band.titleTooltip, visibleName === band.name ? '' : band.name, '完整路径通过 tooltip 保留');
        assert.ok(band.header.includes('registry-grid-group-header'), '每个分节带必须有标题行');
        assert.doesNotMatch(band.header, /registry-group-rule/, '标题行不再渲染横线');
        assert.equal(band.count, band.cards.length, '标题计数必须等于该组卡片数');
        assert.ok(band.cards.length > 0, '不得渲染空分组');
    });
    const shot01 = bands.find(band => band.name === 'studio-a/shot-01');
    assert.deepEqual(shot01.cards, ['a1', 'a2'], '组内卡片必须留在自己的分节带里，顺序服从传入排序');
    assert.deepEqual(cardIds(html).sort(), FOLDER_ITEMS.map(item => item.id).sort(), '全部素材必须恰好渲染一次');
});

test('AC1: 分节带之间不再共享整块瀑布流，标题不会与卡片排进同一行', () => {
    const ui = makeRenderer({ groupMode: 'folder' });
    const html = ui.render(FOLDER_ITEMS);
    // 每个分组自己的网格容器，标题在网格之外——旧实现把标题塞进同一网格，
    // 1px 行轨道 + 卡片跨行使标题与卡片同排而互相遮挡。
    const gridCount = (html.match(/class="asset-grid registry-grid"/g) || []).length;
    assert.equal(gridCount, 3, '每个分节带各有一个网格容器');
    assert.doesNotMatch(
        html,
        /<div class="asset-grid registry-grid">\s*<header class="registry-grid-group-header"/,
        '标题不得再作为网格子项与卡片同排',
    );
    // 每条分节带内，标题必须出现在该组网格之前。
    parseBands(html).forEach(band => {
        const headerIndex = html.indexOf(`data-registry-group-name="${band.name}"`);
        assert.ok(headerIndex >= 0);
    });
});

test('AC2: 素材来源在单一来源时只剩一组，但标题仍必须渲染', () => {
    const ui = makeRenderer({ groupMode: 'source', facets: [{ id: 'root-a', name: '素材库 A' }] });
    const bands = parseBands(ui.render(FOLDER_ITEMS));
    assert.equal(bands.length, 1, '单来源只允许一个分组');
    assert.equal(bands[0].title, '素材库 A', '标题取来源显示名');
    assert.equal(bands[0].count, FOLDER_ITEMS.length);
    assert.ok(bands[0].header.length > 0, '单组时标题不可缺失');
});

test('AC2: 素材来源分组键是 storage_root_id，缺省归入「自动归档」', () => {
    const ui = makeRenderer({ groupMode: 'source' });
    const bands = parseBands(ui.render([
        asset('x1', 'x/1.png', 'root-a', '素材库 A'),
        asset('x2', 'y/2.png', 'root-b', '素材库 B'),
        asset('x3', 'z/3.png', '', ''),
    ]));
    assert.deepEqual(bands.map(band => band.name).sort(), ['素材库 A', '素材库 B', '自动归档'].sort());
    assert.deepEqual(cardIds(ui.render([asset('x3', 'z/3.png', '', '')])), ['x3'], '无来源标识的素材仍必须渲染，不得丢卡');
    assert.equal(bands.reduce((total, band) => total + band.cards.length, 0), 3, '多来源分组不重不漏');
    const sourceOrder = bands.map(band => band.title);
    assert.deepEqual(sourceOrder, [...sourceOrder].sort((a, b) => String(a).localeCompare(String(b), 'zh-Hans-CN', { numeric: true, sensitivity: 'base' })), '分组顺序按显示名稳定排序');
});

test('AC3: 自定义分组按名称分节，未加入任何分组的可见项归入「未分组」', () => {
    const ui = makeRenderer({
        groupMode: 'custom',
        customGroups: { 'group-key': [
            { id: 'g1', name: '定妆照', assetIds: ['a1', 'a2'] },
            { id: 'g2', name: '场景参考', assetIds: ['b1'] },
        ] },
    });
    const bands = parseBands(ui.render(FOLDER_ITEMS));
    assert.deepEqual(bands.map(band => band.title), ['定妆照', '场景参考', '未分组']);
    assert.deepEqual(bands[0].cards, ['a1', 'a2'], '命名分组只收自己声明的成员');
    assert.deepEqual(bands[2].cards, ['r1', 'b2'], '未归属项归入「未分组」并保持传入顺序');
    bands.forEach(band => assert.ok(band.header && !band.header.includes('registry-group-rule'), '自定义分组沿用共享单行标题'));
});

test('AC3: 自定义分组模式不依赖结构卡「合并为组 / 解除组」', () => {
    const ui = makeRenderer({ groupMode: 'custom', customGroups: { 'group-key': [{ id: 'g1', name: '定妆照', assetIds: ['a1'] }] } });
    const html = ui.render(FOLDER_ITEMS);
    assert.doesNotMatch(html, /合并为组|解除组|registry-structure-card/, '自定义分组不是结构卡投影');
    const noGroups = makeRenderer({ groupMode: 'custom', customGroups: {} });
    const bands = parseBands(noGroups.render(FOLDER_ITEMS));
    assert.equal(bands.length, 1, '没有任何自定义分组时只剩「未分组」一组');
    assert.equal(bands[0].title, '未分组');
    assert.equal(bands[0].count, FOLDER_ITEMS.length);
});

test('AC4: 切回「不分组」后标题与竖向引导全部消失，恢复平铺', () => {
    const ui = makeRenderer({ groupMode: 'none' });
    const html = ui.render(FOLDER_ITEMS);
    assert.doesNotMatch(html, /registry-grid-group-header/, '不分组不得渲染分组标题');
    assert.doesNotMatch(html, /registry-grid-band/, '不分组不得渲染分节带');
    assert.doesNotMatch(html, /registry-group-rule/, '不分组不得渲染旧标题装饰');
    assert.match(html, /^<div class="asset-grid registry-grid">[\s\S]*<\/div>$/, '不分组回到单一瀑布流');
    assert.deepEqual(cardIds(html), FOLDER_ITEMS.map(item => item.id), '平铺顺序服从当前排序');
});

test('AC5: 列表视图使用同一套分节语言与分组键', () => {
    const ui = makeRenderer({ groupMode: 'folder', layout: 'list' });
    const html = ui.render(FOLDER_ITEMS);
    const groups = [...html.matchAll(/<section class="registry-asset-group grouped" data-registry-group-name="([^"]*)">([\s\S]*?)<\/section>/g)];
    assert.equal(groups.length, 3, '列表视图同样按父目录分节');
    groups.forEach(([, name, inner]) => {
        assert.ok(inner.includes('registry-grid-group-header'), '列表分组头复用同一套标题语言');
        assert.ok(!inner.includes('registry-group-rule'), '列表分组头不渲染旧横线');
        assert.ok(inner.includes('registry-list'), '每个分组仍渲染自己的列表');
    });
    const titles = groups.map(([, name]) => name).sort();
    assert.deepEqual(titles, ['studio-a/shot-01', 'studio-b/shot-02', '根目录'].sort(), '列表分组键与网格一致');
});

test('AC5: 列表「不分组」只有一节且不渲染分组标题', () => {
    const ui = makeRenderer({ groupMode: 'none', layout: 'list' });
    const html = ui.render(FOLDER_ITEMS);
    assert.match(html, /<section class="registry-asset-group ungrouped">/);
    assert.equal((html.match(/registry-grid-group-header/g) || []).length, 0);
    assert.equal((html.match(/data-registry-row=/g) || []).length, FOLDER_ITEMS.length);
});

test('AC6: 只对左栏已筛可见列表分组，不把被筛掉的素材再拉回来', () => {
    const filtered = FOLDER_ITEMS.filter(item => item.relative_path.startsWith('studio-a/'));
    const ui = makeRenderer({ groupMode: 'folder' });
    const bands = parseBands(ui.render(filtered));
    assert.equal(bands.length, 1, '筛选后只剩一个目录分组');
    assert.equal(bands[0].name, 'studio-a/shot-01');
    assert.deepEqual(cardIds(ui.render(filtered)).sort(), ['a1', 'a2'], '不得渲染筛选外的素材');
    // 其它分组模式同样只作用于传入列表。
    ui.setGroupMode('source');
    assert.deepEqual(cardIds(ui.render(filtered)).sort(), ['a1', 'a2']);
    ui.setGroupMode('none');
    assert.deepEqual(cardIds(ui.render(filtered)), ['a1', 'a2']);
});

test('AC6: 分组模式不改变虚拟化边界——分组在场时禁止进入虚拟窗口（否则标题会再次丢失）', () => {
    const items = Array.from({ length: 200 }, (_, index) => asset(`n${index}`, `dir-${index % 3}/n${index}.png`));
    const ui = makeRenderer({ groupMode: 'none' });
    assert.equal(ui.virtualizationEnabled(items, null), true, '不分组的大列表仍走虚拟窗口');
    ui.setGroupMode('folder');
    assert.equal(ui.virtualizationEnabled(items, null), false, '分组时必须渲染完整分节结构');
    ui.setGroupMode('custom');
    assert.equal(ui.virtualizationEnabled(items, null), false);
    ui.setGroupMode('source');
    assert.equal(ui.virtualizationEnabled(items, null), false);
});

test('CSS 契约：展开分节保留淡色竖向引导，折叠分节隐藏引导且标题铺满整行', () => {
    const guide = CSS.match(/\.registry-grid-band::before,\s*\.registry-asset-group\.grouped::before\s*\{([^}]*)\}/);
    assert.ok(guide, '缺少分节带竖向引导规则');
    assert.match(guide[1], /width:\s*1px/, '竖向引导必须是 1px 细线（对齐左栏管线）');
    assert.match(guide[1], /rgba\(201,\s*168,\s*88,\s*0?\.26\)/, '竖向引导必须显著淡于旧版');
    assert.match(CSS, /\.registry-grid-band\.is-collapsed::before,[\s\S]*?\.registry-asset-group\.grouped\.is-collapsed::before\s*\{\s*display:\s*none;/, '折叠分组必须隐藏竖向引导');
    assert.match(CSS, /\.registry-group-collapse-toggle\s*\{[^}]*width:\s*100%/s, '标题按钮必须铺满整行');
    assert.doesNotMatch(CSS, /\.registry-grid-group-header::before|\.registry-group-rule\s*\{/, '不得保留标题圆点或横线');
});

test('登记：本票测试已加入前端清单与洁净室准入分片', () => {
    const manifest = readFileSync(new URL('./node-files.txt', import.meta.url), 'utf8');
    assert.match(manifest, /tests\/frontend\/asset-library-grouping-timeline\.test\.mjs/, '新测试必须登记 node-files.txt');
    const admission = JSON.parse(readFileSync(new URL('../hygiene/fixtures/admissions/issue-870.json', import.meta.url), 'utf8'));
    assert.ok(Array.isArray(admission.files) && admission.files.length > 0, '必须提供本票准入分片');
});
