import { findJsBlockEnd, findJsFunctionEnd, openAssetModuleHost } from './asset-view-harness.mjs';
// Copyright 2026 qinxuedong (Gods-Workbench Authors)
// SPDX-License-Identifier: FSL-1.1-Apache-2.0
//
// QIN-679（GitHub #867）：本地自定义分组「加入分组 / 移出分组」从顶栏移到选中浮窗。
// 本测试不是源码文本匹配：用 node:vm 抽取产品文件里的真实函数与真实点击委托分支，
// 注入假宿主后执行，断言生成的 DOM 结构、启用态与副作用。布局矩阵另由浏览器实测补足。

import assert from 'node:assert/strict';
import test from 'node:test';
import vm from 'node:vm';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { readCssAggregate } from './css-aggregate.mjs';

const src = [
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
const css = readCssAggregate(
    path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../web/css/pages/asset-manager.css'),
);

function sliceBetween(startMarker, endMarker) {
    const start = src.indexOf(startMarker);
    const blockEnd = /function\s+[A-Za-z_$][\w$]*\s*\(/.test(startMarker) ? findJsFunctionEnd(src, start) : (/^\s*if\s*\(/.test(startMarker) ? findJsBlockEnd(src, start) : -1);
    const end = blockEnd > start ? blockEnd : src.indexOf(endMarker, start + startMarker.length);
    assert.ok(start >= 0, `产品源码缺少起点：${startMarker}`);
    assert.ok(end > start, `产品源码缺少终点：${endMarker}`);
    return src.slice(start, end);
}

function runInVm(code, expression, stubs = {}) {
    const sandbox = { ...stubs };
    vm.createContext(sandbox);
    vm.runInContext(code, sandbox, { filename: 'qin-679-slice' });
    return vm.runInContext(expression, sandbox);
}

const selectionCode = sliceBetween(
    'function renderRegistrySelectionBar(',
    'function syncRegistrySelectionDom(',
);
const toolbarCode = sliceBetween(
    'function renderRegistryToolbar(',
    'function renderRegistryEditableTags(',
);
const syncCode = sliceBetween(
    'function syncRegistrySelectionDom(',
    'function clearRegistrySelectionDom(',
);
const delegateCode = (() => {
    const first = src.indexOf("if(target.closest?.('[data-registry-group-selected]'))");
    const second = src.indexOf("if(target.closest?.('[data-registry-group-remove]'))", first + 1);
    assert.ok(first >= 0 && second > first, '分组加入/移出点击委托分支必须相邻存在');
    return src.slice(first, findJsBlockEnd(src, second));
})();

const ASSETS = [
    { id: 'asset-1', name: '甲', size: 1024 },
    { id: 'asset-2', name: '乙', size: 2048 },
];

function renderSelection({
    selected = ASSETS,
    customGroupIds = [],
    owning = { version: false, group: false },
    related = false,
    bulkPanel = '',
} = {}) {
    const stubs = {
        registrySelectedAssets: () => selected,
        formatFileSize: () => '1 KB',
        renderRegistryBulkPanel: () => '',
        areRegistryStructureSameTypeAssets: items => {
            if (!Array.isArray(items) || items.length < 2) return false;
            const kindOf = item => String(item?.visual_type || item?.kind || 'image').trim().toLowerCase();
            const first = kindOf(items[0]);
            return Boolean(first) && items.every(item => kindOf(item) === first);
        },
        registryOwningStructures: () => owning,
        registrySelectionRelationState: () => related,
        escapeHtml: value => String(value),
        registryArchiveBusy: false,
        registryPdfBusy: false,
        registryBulkPanel: bulkPanel,
        selectedRegistryCustomGroupIds: () => customGroupIds,
        assetBoardById: () => null,
        activeTab: 'assets',
    };
    return runInVm(selectionCode, 'renderRegistrySelectionBar(null)', stubs);
}

function renderToolbar({ embedded = false } = {}) {
    const stubs = {
        registryCoverflowAssets: () => [],
        document: { documentElement: { classList: { contains: () => embedded } } },
        window: { parent: { document: { getElementById: () => null } } },
        governanceSuggestionTotal: () => 0,
        governanceSuggestionsError: false,
        governanceSuggestionsLoading: false,
        governanceSuggestionsData: null,
        governanceDrawerOpen: false,
        governanceTriggerLabel: () => '建议',
        escapeHtml: value => String(value),
        escapeAttr: value => String(value),
        activeTab: 'assets',
        workspaceContext: {},
        registryQuery: '',
        registryLayout: 'grid',
        renderRegistrySelectCapsule: () => '',
        registryAspect: 'original',
        registrySimple: false,
        options: {},
    };
    return runInVm(toolbarCode, 'renderRegistryToolbar(null, "资产", "全部", options)', stubs);
}

function buttonTag(html, attribute) {
    const match = html.match(new RegExp(`<button[^>]*${attribute}[^>]*>[\\s\\S]*?</button>`));
    return match ? match[0] : null;
}

// 取包含指定选择器的 @media 块正文；CSS 里有多个同宽断点，必须按内容挑，不能取第一个。
function mediaBlockContaining(cssText, query, selector) {
    const marker = `@media (${query})`;
    let from = 0;
    for (;;) {
        const start = cssText.indexOf(marker, from);
        if (start < 0) return null;
        const bodyStart = cssText.indexOf('{', start);
        assert.ok(bodyStart > start, '@media 缺少块体');
        let depth = 0;
        for (let i = bodyStart; i < cssText.length; i += 1) {
            if (cssText[i] === '{') depth += 1;
            else if (cssText[i] === '}') {
                depth -= 1;
                if (depth === 0) {
                    const body = cssText.slice(bodyStart + 1, i);
                    if (body.includes(selector)) return body;
                    from = i + 1;
                    break;
                }
            }
        }
        if (from === 0) return null;
    }
}

test('AC1 单选与多选：两颗分组入口随选中浮窗出现，清空后随浮窗消失', () => {
    for (const selected of [ASSETS.slice(0, 1), ASSETS]) {
        const html = renderSelection({ selected });
        assert.ok(html.includes('registry-selection-dock'), '有选中时必须渲染选中浮窗');
        assert.ok(buttonTag(html, 'data-registry-group-selected'), '单选/多选都要出现「加入分组」');
        assert.ok(buttonTag(html, 'data-registry-group-remove'), '单选/多选都要出现「移出分组」');
    }
    assert.equal(renderSelection({ selected: [] }), '', '无选中时浮窗整体消失，入口不得留在顶栏');
});

test('AC2 顶栏不再保留：嵌入式与独立资产库均不渲染分组按钮', () => {
    for (const embedded of [true, false]) {
        const html = renderToolbar({ embedded });
        assert.ok(html.includes('registry-toolbar'), '工具栏仍需正常渲染');
        assert.equal(buttonTag(html, 'data-registry-group-selected'), null, '顶栏不得保留「加入分组」');
        assert.equal(buttonTag(html, 'data-registry-group-remove'), null, '顶栏不得保留「移出分组」');
    }
    // 【QIN-680 最小等价更新】未归属 / 资产设置已迁到外壳左栏「资产总览」页脚，
    // 顶栏不再渲染这两颗入口；页脚落点、角标同步与显隐规则由 qin-680 专项测试覆盖。
    const embeddedHtml = renderToolbar({ embedded: true });
    assert.ok(!embeddedHtml.includes('data-vault-shell-unassigned'), '顶栏不得保留「未归属」');
    assert.ok(!embeddedHtml.includes('data-vault-shell-settings'), '顶栏不得保留「资产设置」');
});

test('AC3 加入分组：浮窗按钮可用，点击委托仍写入本地自定义分组', () => {
    for (const selected of [ASSETS.slice(0, 1), ASSETS]) {
        const html = renderSelection({ selected });
        const tag = buttonTag(html, 'data-registry-group-selected');
        assert.ok(tag, '「加入分组」必须存在');
        assert.doesNotMatch(tag, /\sdisabled/, '有选中时「加入分组」必须可用');

        const calls = [];
        const sandbox = {
            target: { closest: selector => (selector === '[data-registry-group-selected]' ? {} : null) },
            gwCall: (...args) => calls.push(args),
            assetBoardById: () => ({ id: 'board-1' }),
            activeTab: 'assets',
        };
        vm.createContext(sandbox);
        vm.runInContext(`function dispatch(target){ ${delegateCode} }`, sandbox);
        vm.runInContext('dispatch(target)', sandbox);
        assert.deepEqual(calls, [['organize', 'addSelectedRegistryAssetsToGroup', { id: 'board-1' }]]);
    }
});

test('AC4 移出分组启用条件只看本地自定义分组，不受资产组结构影响', () => {
    const disabledTag = buttonTag(renderSelection({ customGroupIds: [] }), 'data-registry-group-remove');
    assert.ok(disabledTag, '「移出分组」必须出现在浮窗');
    assert.match(disabledTag, /\sdisabled/, '所选素材均未入组时必须禁用');
    assert.match(disabledTag, /尚未加入本地自定义分组/, '禁用态须可理解');

    const enabledTag = buttonTag(
        renderSelection({ customGroupIds: ['group-1'], owning: { version: false, group: false } }),
        'data-registry-group-remove',
    );
    assert.doesNotMatch(enabledTag, /\sdisabled/, '至少一个已属自定义分组即可点');
    assert.match(enabledTag, /从本地自定义分组移出/, '可用态提示应说明是本地自定义分组');

    const withStructureTag = buttonTag(
        renderSelection({ customGroupIds: [], owning: { version: false, group: true } }),
        'data-registry-group-remove',
    );
    assert.match(withStructureTag, /\sdisabled/, '资产组结构不得误启用本地自定义分组移出');

    const calls = [];
    const sandbox = {
        target: { closest: selector => (selector === '[data-registry-group-remove]' ? {} : null) },
        gwCall: (...args) => calls.push(args),
        assetBoardById: () => ({ id: 'board-1' }),
        activeTab: 'assets',
    };
    vm.createContext(sandbox);
    vm.runInContext(`function dispatch(target){ ${delegateCode} }`, sandbox);
    vm.runInContext('dispatch(target)', sandbox);
    assert.deepEqual(calls, [['organize', 'removeSelectedRegistryAssetsFromGroups', { id: 'board-1' }]]);
});

test('AC5 与既有浮窗按钮并存：加入分组与合并为组同时存在且语义可区分', () => {
    const html = renderSelection();
    for (const label of ['加入画布', '添加标签', '合并为版本', '合并为组', '建立关联', '打包导出', '导出 PDF']) {
        assert.ok(html.includes(`<span>${label}</span>`), `既有按钮「${label}」不得被替换或删除`);
    }
    assert.ok(html.includes('<span>加入分组</span>'), '「加入分组」须与「合并为组」并存');
    assert.ok(html.includes('<span>移出分组</span>'), '「移出分组」须与「解除组」并存');
    assert.match(buttonTag(html, 'data-registry-group-selected'), /folder-plus/);
    assert.match(buttonTag(html, 'data-registry-group-remove'), /folder-minus/);
    const actionsStart = html.indexOf('registry-selection-actions');
    const structureStart = html.indexOf('data-registry-structure-merge');
    const exportStart = html.indexOf('data-registry-export-pdf');
    const dividerStart = html.indexOf('registry-selection-group-divider');
    const groupStart = html.indexOf('data-registry-group-selected');
    assert.ok(actionsStart >= 0 && structureStart > actionsStart && exportStart > structureStart,
        '既有结构操作与导出按钮仍位于浮窗操作区内');
    assert.ok(dividerStart > exportStart && groupStart > dividerStart,
        '两颗分组按钮须移到「导出 PDF」之后，并由竖向分隔符与前面的按钮分开');
    assert.match(css, /\.registry-selection-actions \.registry-selection-group-divider \{[^}]*width:\s*1px[^}]*height:\s*26px/,
        '分隔符须是竖向窄条，且不参与按钮伸缩');
});

test('AC6 勾选只重建选中浮窗，不整窗 render、不重建网格', () => {
    let renderCalls = 0;
    const inserted = [];
    let dockOuterHtml = '';
    const cards = [{ dataset: { registryCard: 'asset-1' }, classList: { toggle() {} }, setAttribute() {}, querySelector: () => null }];
    const content = {
        classList: { toggle() {} },
        insertAdjacentHTML: (_position, html) => inserted.push(html),
        querySelector: () => null,
    };
    const dock = { set outerHTML(value) { dockOuterHtml = value; }, remove() {} };
    const root = {
        querySelectorAll(selector) {
            if (selector === '[data-registry-card]') return cards;
            return [];
        },
        querySelector(selector) {
            if (selector === '.registry-content') return content;
            if (selector === '.registry-selection-dock') return dock;
            return null;
        },
    };
    const stubs = {
        assetBoardById: () => null,
        activeTab: 'assets',
        root,
        selectedRegistryAssetId: 'asset-1',
        registrySelectedIds: new Set(['asset-1']),
        registryAssetStructures: new Map(),
        registryGroupStructureMembers: () => [],
        renderRegistrySelectionBar: () => '<div class="registry-selection-dock">fresh</div>',
        refreshIcons: () => {},
        syncRegistryDockSpace: () => {},
        registryDetailPanelCollapsed: true,
        captureRegistrySessionSelection: () => {},
        render: () => { renderCalls += 1; },
    };
    runInVm(syncCode, 'syncRegistrySelectionDom()', stubs);
    runInVm(syncCode, 'syncRegistrySelectionDom()', stubs);

    assert.equal(renderCalls, 0, '勾选不得触发整窗 render');
    assert.equal(dockOuterHtml, '<div class="registry-selection-dock">fresh</div>', '后续勾选只替换浮窗');
    assert.equal(inserted.length, 0, '已有浮窗时不重复插入');
    assert.ok(cards[0].classList.toggle, '卡片节点保持原样，未被重建');
});

test('AC5 窄宽布局契约：文档滚动断点下浮窗锚定视口、面板尾部按浮窗高度留白', () => {
    // 该断点对应 .asset-page 高度 auto 的文档滚动布局；absolute 到面板底部会被视口裁切并压住网格。
    const narrow = mediaBlockContaining(css, 'max-width:1280px', '.registry-selection-dock');
    assert.ok(narrow, '缺少 ≤1280 的选中浮窗布局断点');
    assert.match(narrow, /\.registry-selection-dock\s*\{[^}]*position:\s*fixed/, '窄宽下浮窗须锚定视口而非面板底部');
    assert.match(narrow, /\.registry-selection-dock\s*\{[^}]*left:\s*10px[^}]*right:\s*10px/, '锚定视口时须留出左右边距');
    assert.match(narrow, /\.registry-selection-dock\s*\{[^}]*max-height:\s*calc\(100vh/, '浮窗高度须受视口约束');
    assert.match(narrow, /\.registry-content\.manage-on::after \{[^}]*height:calc\(var\(--registry-dock-h/, '面板尾部须按浮窗实测高度留白');
    // 动作条保持单行横向滚动（票面允许「可横向滚动或等价露出」）；换行会把浮窗撑高，反而更容易盖住网格。
    assert.doesNotMatch(narrow, /flex-wrap:\s*wrap/, '窄宽不得让动作条换行撑高浮窗');
    assert.match(css, /\.registry-selection-actions \{[^}]*overflow-x:auto/, '动作条维持横向滚动');
    // 宽屏仍是面板内绝对定位，不改变 1440 / 1920 的既有观感。
    assert.match(css, /\.registry-selection-dock \{ position:absolute; z-index:18;/, '宽屏基准仍是 absolute');
    // 布局实测（视口内、不压网格、横向滚动后热区可点）由浏览器矩阵脚本取证，不在此冒充。
});

test('AC5 窄宽留白：网格尾部按浮窗实测高度写 --registry-dock-h，浮窗消失后清除', async () => {
    const dockSpaceStart = src.indexOf('function syncRegistryDockSpace(');
    const dockSpaceEnd = dockSpaceStart >= 0 ? findJsFunctionEnd(src, dockSpaceStart) : -1;
    assert.ok(dockSpaceStart >= 0 && dockSpaceEnd > dockSpaceStart, '产品源码缺少 syncRegistryDockSpace');
    const dockSpaceCode = src.slice(dockSpaceStart, dockSpaceEnd);
    assert.ok(dockSpaceCode.startsWith('function syncRegistryDockSpace('), '产品源码缺少 syncRegistryDockSpace');

    const makeContent = () => {
        const props = new Map();
        return {
            props,
            style: {
                setProperty: (key, value) => props.set(key, value),
                removeProperty: key => props.delete(key),
            },
        };
    };
    let observed = null;
    let disconnected = 0;
    class FakeResizeObserver {
        constructor(callback) { this.callback = callback; observed = this; }
        observe(target) { this.target = target; }
        disconnect() { disconnected += 1; }
    }

    const h = await openAssetModuleHost();
    try {
        h.patchGlobal('ResizeObserver', FakeResizeObserver);
        const syncRegistryDockSpace = await h.get('syncRegistryDockSpace');
        // 1) 浮窗存在：写入实测高度（向上取整），并挂上观察器跟随换行行数变化。
        const content = makeContent();
        const dock = { getBoundingClientRect: () => ({ height: 110.4 }) };
        syncRegistryDockSpace(content, dock);
        assert.equal(content.props.get('--registry-dock-h'), '111px', '须按浮窗实测高度留白');
        assert.ok(observed && observed.target === dock, '须观察浮窗尺寸变化');
        observed.callback();
        assert.equal(content.props.get('--registry-dock-h'), '111px', '尺寸变化时重算留白');

        // 2) 浮窗消失：清掉留白并断开观察器，避免残留空白。
        syncRegistryDockSpace(content, null);
        assert.equal(content.props.has('--registry-dock-h'), false, '浮窗消失后须清除留白');
        assert.ok(disconnected >= 1, '浮窗消失后须断开尺寸观察');

        // 3) 无内容容器时不抛错（清空选择的早期路径）。
        syncRegistryDockSpace(null, dock);
    } finally {
        h.dispose();
    }
});
console.log('QIN-679 group actions in selection bar contracts passed');
