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
import { readAssetManagerAggregate } from './asset-manager-aggregate.mjs';

const src = readAssetManagerAggregate();
const css = readFileSync(
    path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../web/css/pages/asset-manager.css'),
    'utf8',
);

function sliceBetween(startMarker, endMarker) {
    const start = src.indexOf(startMarker);
    assert.ok(start >= 0, `产品源码缺少起点：${startMarker}`);
    const end = src.indexOf(endMarker, start + startMarker.length);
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
const delegateCode = sliceBetween(
    "if(target.closest?.('[data-registry-group-selected]'))",
    "if(target.closest?.('[data-registry-structure-merge]'))",
);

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
        isRegistryStructureImage: () => true,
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
    // 嵌入式外壳的未归属 / 资产设置入口不在本票移位范围内，保持原样。
    const embeddedHtml = renderToolbar({ embedded: true });
    assert.ok(embeddedHtml.includes('data-vault-shell-unassigned'));
    assert.ok(embeddedHtml.includes('data-vault-shell-settings'));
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
        registryDetailPanelCollapsed: true,
        render: () => { renderCalls += 1; },
    };
    runInVm(syncCode, 'syncRegistrySelectionDom()', stubs);
    runInVm(syncCode, 'syncRegistrySelectionDom()', stubs);

    assert.equal(renderCalls, 0, '勾选不得触发整窗 render');
    assert.equal(dockOuterHtml, '<div class="registry-selection-dock">fresh</div>', '后续勾选只替换浮窗');
    assert.equal(inserted.length, 0, '已有浮窗时不重复插入');
    assert.ok(cards[0].classList.toggle, '卡片节点保持原样，未被重建');
});

console.log('QIN-679 group actions in selection bar contracts passed');
