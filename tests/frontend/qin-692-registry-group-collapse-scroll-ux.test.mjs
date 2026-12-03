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

import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';

import { readAssetManagerAggregate } from './asset-manager-aggregate.mjs';

const MANAGER = readAssetManagerAggregate();
const ORGANIZE = readFileSync(new URL('../../web/js/modules/asset-manager/organize.js', import.meta.url), 'utf8');
const LUT = readFileSync(new URL('../../web/js/modules/asset-manager/lut.js', import.meta.url), 'utf8');

function functionSource(name, source = MANAGER) {
    const start = source.indexOf(`function ${name}(`);
    assert.ok(start >= 0, `缺少函数：${name}`);
    const paramsOpen = source.indexOf('(', start);
    let depth = 0;
    let paramsClose = -1;
    for (let index = paramsOpen; index < source.length; index += 1) {
        if (source[index] === '(') depth += 1;
        else if (source[index] === ')') {
            depth -= 1;
            if (depth === 0) {
                paramsClose = index;
                break;
            }
        }
    }
    assert.ok(paramsClose > 0, `参数表未闭合：${name}`);
    const open = source.indexOf('{', paramsClose);
    depth = 0;
    for (let index = open; index < source.length; index += 1) {
        if (source[index] === '{') depth += 1;
        else if (source[index] === '}') {
            depth -= 1;
            if (depth === 0) return source.slice(start, index + 1);
        }
    }
    assert.fail(`函数未闭合：${name}`);
}

function makeRenderer({mode = 'source', layout = 'grid', collapsed = {}, customGroups = []} = {}) {
    const body = `
        let registryGroupMode = __state.mode;
        let registryLayout = __state.layout;
        let registryCollapsedGroupIds = __state.collapsed;
        const registryLoading = false;
        const registryWarmCacheVisible = true;
        const registryFacets = {roots: []};
        const registryCustomGroups = {board: __state.customGroups};
        function escapeHtml(value){ return String(value ?? '').replace(/[&<>"']/g, ch => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[ch])); }
        function escapeAttr(value){ return escapeHtml(value); }
        function registryProjectedAssetItems(items){ return items; }
        function registryAssetFolderLabel(item){ return item.folder || '根目录'; }
        function registrySourceLabel(item){ return item.sourceName || '自动归档'; }
        function registryBoardCustomGroups(){ return registryCustomGroups.board || []; }
        function registryVirtualizationEnabled(){ return false; }
        function renderRegistryVirtualGrid(){ throw new Error('分组内容不应进入虚拟滚动'); }
        function renderRegistryCard(item){ return '<article class="registry-card" data-registry-card="' + escapeAttr(item.id) + '"></article>'; }
        function renderRegistryList(items){ return '<div class="registry-list">' + items.map(item => '<article class="registry-list-row" data-registry-card="' + escapeAttr(item.id) + '"></article>').join('') + '</div>'; }
        ${functionSource('registryGroupedSections')}
        ${functionSource('registryGroupHeaderMarkup')}
        ${functionSource('registryGroupIsCollapsed')}
        ${functionSource('renderRegistryAssetSections')}
        return {render:renderRegistryAssetSections, sections:registryGroupedSections, setMode(value){registryGroupMode=value;}, setLayout(value){registryLayout=value;}};
    `;
    return new Function('__state', body)({mode, layout, collapsed, customGroups});
}

function makeToggleRunner({failWrite = false} = {}) {
    const state = {collapsed:{source:['previous'], folder:[], custom:[]}, writes:[], buttonAttrs:{}, icon:{textContent:'⌄'}, content:{hidden:false, classList:{contains(name){return name === 'registry-grid';}}}, layouts:0, failWrite};
    const body = `
        const ASSET_REGISTRY_GROUP_COLLAPSE_KEY = 'asset_registry_group_collapse_v1';
        let registryCollapsedGroupIds = __state.collapsed;
        const localStorage = {setItem(key, value){ if(__state.failWrite) throw new Error('quota'); __state.writes.push([key, value]); }};
        const group = {children:[__state.content], querySelector(){return {textContent:'素材来源 A'};}};
        const button = {
            dataset:{registryGroupMode:'source', registryGroupId:'root-a'},
            closest(){return group;},
            setAttribute(name, value){__state.buttonAttrs[name]=value;},
            querySelector(){return __state.icon;},
        };
        function scheduleRegistryMasonryLayout(){ __state.layouts += 1; }
        ${functionSource('toggleRegistryGroupCollapse')}
        return {toggle:() => toggleRegistryGroupCollapse(button), state:() => registryCollapsedGroupIds, button, group, writes:__state.writes, buttonAttrs:__state.buttonAttrs};
    `;
    return new Function('__state', body)(state, failWrite);
}

test('AC1–AC3: 分组折叠 ID 按模式隔离，标题保留计数且只折叠组内容', () => {
    const items = [
        {id:'a', storage_root_id:'root-a', sourceName:'素材来源 A', folder:'shots/day-1'},
        {id:'b', storage_root_id:'root-b', sourceName:'素材来源 B', folder:'根目录'},
    ];
    const source = makeRenderer({mode:'source', collapsed:{source:['root-a'], folder:['shots/day-1'], custom:['custom-a']}});
    const sourceHtml = source.render(items);
    assert.match(sourceHtml, /data-registry-group-toggle[^>]*data-registry-group-mode="source"[^>]*data-registry-group-id="root-a"[^>]*aria-expanded="false"/);
    assert.match(sourceHtml, /data-registry-group-name="素材来源 A"><header[\s\S]*?<em>1<\/em>[\s\S]*?<\/header><div class="asset-grid registry-grid" hidden>[\s\S]*?data-registry-card="a"/);
    assert.match(sourceHtml, /data-registry-group-name="素材来源 B"><header[\s\S]*?<em>1<\/em>[\s\S]*?<\/header><div class="asset-grid registry-grid">[\s\S]*?data-registry-card="b"/);

    source.setMode('folder');
    const folderHtml = source.render(items);
    assert.match(folderHtml, /data-registry-group-id="shots\/day-1"[^>]*aria-expanded="false"/);
    assert.match(folderHtml, /data-registry-group-id="根目录"[^>]*aria-expanded="true"/);

    source.setMode('custom');
    const custom = makeRenderer({mode:'custom', customGroups:[{id:'custom-a', name:'我的组', assetIds:['a']}], collapsed:{custom:['custom-a']}});
    const customHtml = custom.render(items);
    assert.match(customHtml, /data-registry-group-id="custom-a"[^>]*aria-expanded="false"/);
    assert.match(customHtml, /data-registry-group-id="ungrouped"[^>]*aria-expanded="true"/);

    const none = makeRenderer({mode:'none'}).render(items);
    assert.doesNotMatch(none, /data-registry-group-toggle/);
});

test('AC2: 网格、列表及整理看板共用状态；LUT 可关闭折叠入口', () => {
    const items = [{id:'a', storage_root_id:'root-a', sourceName:'素材来源 A', folder:'shots/day-1'}];
    for(const layout of ['grid', 'list']){
        const renderer = makeRenderer({mode:'source', layout, collapsed:{source:['root-a']}});
        const html = renderer.render(items);
        assert.match(html, /data-registry-group-id="root-a"[^>]*aria-expanded="false"/);
        assert.match(html, /class="(?:asset-grid registry-grid|registry-list)" hidden/);
        assert.match(html, /data-registry-card="a"/);
        assert.doesNotMatch(html, /<section class="registry-grid-band"[^>]+data-registry-group-mode=/);
    }
    const lutHtml = makeRenderer({mode:'source', collapsed:{source:['root-a']}}).render(items, null, '暂无 LUT', false);
    assert.doesNotMatch(lutHtml, /data-registry-group-toggle/);
    assert.match(lutHtml, /class="asset-grid registry-grid">/);
});

test('AC3: 缺失、损坏或不可读偏好安全回退为全部展开', () => {
    const reader = functionSource('readRegistryGroupCollapseState');
    const run = (stored, throws = false) => new Function('__stored', '__throws', `
        const ASSET_REGISTRY_GROUP_COLLAPSE_KEY = 'asset_registry_group_collapse_v1';
        const localStorage = {getItem(){if(__throws) throw new Error('unavailable'); return __stored;}};
        ${reader}
        return readRegistryGroupCollapseState();
    `)(stored, throws);
    assert.deepEqual(run(null), {source:[], folder:[], custom:[]});
    assert.deepEqual(run('{"source":["root-a"],"folder":"bad"}'), {source:[], folder:[], custom:[]});
    assert.deepEqual(run('{broken'), {source:[], folder:[], custom:[]});
    assert.deepEqual(run(null, true), {source:[], folder:[], custom:[]});
});

test('AC3/AC4: 写入成功后同步折叠状态；写入失败时状态和内容载体不变', () => {
    const runner = makeToggleRunner();
    assert.equal(runner.toggle(), true);
    assert.deepEqual(runner.state().source, ['previous', 'root-a']);
    assert.deepEqual(runner.state().folder, []);
    assert.equal(runner.buttonAttrs['aria-expanded'], 'false');
    assert.equal(runner.group.children[0].hidden, true);
    assert.deepEqual(JSON.parse(runner.writes[0][1]), {source:['previous', 'root-a'], folder:[], custom:[]});

    const failed = makeToggleRunner({failWrite:true});
    const previous = failed.state();
    assert.equal(failed.toggle(), false);
    assert.equal(failed.state(), previous);
    assert.equal(failed.group.children[0].hidden, false);
    assert.deepEqual(failed.buttonAttrs, {});
});

test('AC5/AC6: 去掉缩放 title；底栏有下一页时隐藏第三段，完成后保留当前数量', () => {
    for(const source of [MANAGER, ORGANIZE, LUT]) assert.doesNotMatch(source, /data-registry-zoom-area[^>]*title="Shift\+滚轮调整预览大小"/);
    const footer = functionSource('syncRegistryVaultFooter');
    const run = (hasMore, count) => {
        const spans = [
            {querySelector(){return {textContent:''};}},
            {textContent:''},
            {hidden:false, textContent:''},
        ];
        const harness = {
            activeTab:'registry', registryPageHasMore:hasMore, registryTotalKnown:true, registryTotal:12,
            registryLoading:false, registryAssets:Array(count).fill({}), registryVisibleAssets(){return Array(count).fill({});},
            syncRegistryScrollTopButton(){},
            root:{querySelector(){return {querySelectorAll(){return spans;}};}},
            spans,
        };
        const body = `const activeTab=__state.activeTab, registryPageHasMore=__state.registryPageHasMore, registryTotalKnown=__state.registryTotalKnown, registryTotal=__state.registryTotal, registryLoading=__state.registryLoading, registryAssets=__state.registryAssets, root=__state.root; function syncRegistryScrollTopButton(){} function registryVisibleAssets(){return __state.registryVisibleAssets();} ${footer} syncRegistryVaultFooter(); return __state.spans[2];`;
        return new Function('__state', body)(harness);
    };
    assert.deepEqual(run(true, 4), {hidden:true, textContent:''});
    assert.deepEqual(run(false, 4), {hidden:false, textContent:'当前显示 4 项'});
});

test('AC7: 回到顶部分别重置容器滚动和页面滚动', () => {
    const scrollTop = functionSource('scrollRegistryAssetsToTop');
    const container = {scrollTop:900, scrollHeight:2400, clientHeight:600};
    const containerEnv = {document:{}, container, synced:false};
    new Function('__env', `const document=__env.document; function registryPageScrollY(){return 0;} function syncRegistryScrollTopButton(){__env.synced=true;} ${scrollTop} scrollRegistryAssetsToTop(__env.container);`)(containerEnv);
    assert.equal(container.scrollTop, 0);
    assert.equal(containerEnv.synced, true);

    const page = {scrollTop:1200, scrollHeight:4000, clientHeight:800};
    const pageArea = {scrollHeight:400, clientHeight:400, dataset:{registryPageScrollStart:'120'}, getBoundingClientRect(){return {top:-1080};}};
    const pageEnv = {document:{scrollingElement:page, documentElement:page}, pageArea, synced:false};
    new Function('__env', `const document=__env.document; function registryPageScrollY(){return 1200;} function syncRegistryScrollTopButton(){__env.synced=true;} ${scrollTop} scrollRegistryAssetsToTop(__env.pageArea);`)(pageEnv);
    assert.equal(page.scrollTop, 120);
    assert.equal(pageEnv.synced, true);
});
