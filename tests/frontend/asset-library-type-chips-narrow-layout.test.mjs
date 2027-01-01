/**
 * Copyright 2026 qinxuedong (Gods-Workbench Authors)
 * SPDX-License-Identifier: FSL-1.1-Apache-2.0
 *
 * Licensed under the Functional Source License, Version 1.1, Apache 2.0
 * Future License (the "License"); you may not use this file except in
 * compliance with the License. You may obtain a copy of the License at
 *     https://fsl.software/
 *
 * Unless required by applicable law or agreed to in writing, software
 * distributed under the License is distributed on an "AS IS" BASIS,
 * WITHOUT WARRANTIES OR CONDITIONS OF ANY KIND, either express or implied.
 * See the License for the specific language governing permissions and
 * limitations under the License.
 */

/**
 * QIN-694 / #895：资产库顶栏类型卡在窄内容区不得压缩，空间不足时横滚，
 * 且悬停该区域时滚轮不得带动下面的素材列表。
 *
 * 行为证据在 DOM 中打开外壳 + 统计条后断言，不只做源码文本匹配。
 */

import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import test from 'node:test';
import { extractCssBlocks, readCssAggregate } from './css-aggregate.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const read = relativePath => readCssAggregate(ROOT, relativePath);

const vaultCss = read('web/css/pages/asset-vault.css');
const managerCss = read('web/css/pages/asset-manager.css');
const managerJs = [
    'web/js/modules/asset-manager/registry-filters.js',
    'web/js/modules/asset-manager/registry-filters-folder.js',
    'web/js/modules/asset-manager/registry-grid-group.js',
    'web/js/modules/asset-manager/registry-grid-source.js',
    'web/js/modules/asset-manager/registry-events.js',
].map(read).join('\n');
const assetsHtml = read('web/pages/assets.html');

const PAGE_GUTTER = 40;
const SIDEBAR_EXPANDED = 16 * 16;
const SIDEBAR_COLLAPSED = 0;
const SHELL_PADDING_X = 20;
const WINDOWS = [1920, 1440, 900, 724];
const THEMES = ['dark', 'light'];

const CARD_INTRINSIC = Object.freeze({
    '资产总量': 140,
    '图片': 96, '视频': 96, '音频': 96, '文档': 96,
    '模型': 96, '字体': 96, '画布': 96, '其他': 96,
    '项目': 72, '剧本': 72, '提示词': 84, 'LUT': 68,
});
const CARD_NAMES = Object.keys(CARD_INTRINSIC);
const FIXTURE_INTRINSIC = Object.values(CARD_INTRINSIC).reduce((sum, width) => sum + width, 0) + 8 * 12;

function extractFunction(source, name) {
    const start = source.indexOf(`function ${name}(`);
    assert.ok(start >= 0, `缺少函数：${name}`);
    const open = source.indexOf('{', start);
    let depth = 0;
    for (let index = open; index < source.length; index += 1) {
        if (source[index] === '{') depth += 1;
        else if (source[index] === '}') {
            depth -= 1;
            if (depth === 0) return source.slice(start, index + 1);
        }
    }
    assert.fail(`函数未闭合：${name}`);
}

const overviewLayoutSource = [
    'const REGISTRY_OVERVIEW_STAT_GAP = 8;',
    'const REGISTRY_OVERVIEW_STAT_GAP_COUNT = 12;',
    'let registryOverviewStatsLayoutBusy = false;',
    'const setRegistryOverviewStatsLayoutBusy = value => { registryOverviewStatsLayoutBusy = value; return value; };',
    extractFunction(managerJs, 'registryOverviewStatsTwoThirdsWidth'),
    extractFunction(managerJs, 'planRegistryOverviewStatsRow'),
    extractFunction(managerJs, 'registryOverviewShellContentWidth'),
    extractFunction(managerJs, 'measureRegistryOverviewStatsIntrinsicWidth'),
    extractFunction(managerJs, 'syncRegistryOverviewStatsLayout'),
].join('\n');
const {planRegistryOverviewStatsRow, syncRegistryOverviewStatsLayout} = new Function(
    `${overviewLayoutSource}\nreturn {planRegistryOverviewStatsRow, syncRegistryOverviewStatsLayout};`
)();
const handleRegistryOverviewStatsWheel = new Function(
    `${extractFunction(managerJs, 'handleRegistryOverviewStatsWheel')}\nreturn handleRegistryOverviewStatsWheel;`
)();

function iframeWidth(windowWidth, sidebarExpanded) {
    return windowWidth - PAGE_GUTTER - (sidebarExpanded ? SIDEBAR_EXPANDED : SIDEBAR_COLLAPSED);
}
function availableWidth(windowWidth, sidebarExpanded) {
    return iframeWidth(windowWidth, sidebarExpanded) - SHELL_PADDING_X;
}

class StubElement {
    constructor(tagName, ownerDocument) {
        this.tagName = String(tagName || 'div').toUpperCase();
        this.ownerDocument = ownerDocument;
        this.nodeType = 1;
        this.children = [];
        this.parentElement = null;
        this.attributes = new Map();
        this.className = '';
        this.dataset = {};
        this.style = {};
        this.scrollLeft = 0;
        this.scrollTop = 0;
        this.scrollWidth = 0;
        this.scrollHeight = 0;
        this.clientWidth = 0;
        this.clientHeight = 0;
        this.textContent = '';
    }
    setAttribute(name, value) {
        this.attributes.set(name, String(value));
        if (name === 'class') this.className = String(value);
    }
    getAttribute(name) { return this.attributes.has(name) ? this.attributes.get(name) : null; }
    hasAttribute(name) { return this.attributes.has(name); }
    appendChild(child) {
        child.parentElement = this;
        child.ownerDocument = this.ownerDocument;
        this.children.push(child);
        return child;
    }
    querySelector(selector) { return this.querySelectorAll(selector)[0] ?? null; }
    querySelectorAll(selector) {
        const match = node => {
            if (selector.startsWith('.')) return node.className.split(/\s+/).includes(selector.slice(1));
            if (selector.startsWith('#')) return node.getAttribute('id') === selector.slice(1);
            return node.tagName.toLowerCase() === selector.toLowerCase();
        };
        const found = [];
        const walk = node => {
            if (match(node)) found.push(node);
            for (const child of node.children) walk(child);
        };
        for (const child of this.children) walk(child);
        return found;
    }
    closest(selector) {
        let node = this;
        const name = selector.startsWith('.') ? selector.slice(1) : selector;
        while (node) {
            if (selector.startsWith('.') && node.className.split(/\s+/).includes(name)) return node;
            if (node.tagName && node.tagName.toLowerCase() === name) return node;
            node = node.parentElement;
        }
        return null;
    }
}

function buildLibraryDom({windowWidth, sidebarExpanded, theme, intrinsic = FIXTURE_INTRINSIC} = {}) {
    const document = {documentElement: {dataset: {theme}}};
    const shellPage = new StubElement('div', document);
    shellPage.className = 'gw-shell';
    shellPage.style.paddingLeft = '20px';
    shellPage.style.paddingRight = '20px';
    shellPage.clientWidth = windowWidth;

    const sidebar = new StubElement('aside', document);
    sidebar.setAttribute('id', 'assetVaultSidebar');
    if (!sidebarExpanded) sidebar.className = 'is-collapsed';
    sidebar.clientWidth = sidebarExpanded ? SIDEBAR_EXPANDED : SIDEBAR_COLLAPSED;
    shellPage.appendChild(sidebar);

    const stage = new StubElement('main', document);
    stage.setAttribute('id', 'assetVaultStage');
    const frame = new StubElement('iframe', document);
    frame.setAttribute('id', 'assetVaultFrame');
    frame.clientWidth = iframeWidth(windowWidth, sidebarExpanded);
    stage.appendChild(frame);
    shellPage.appendChild(stage);

    const frameRoot = new StubElement('div', document);
    frameRoot.setAttribute('id', 'assetManagerRoot');
    const overviewShell = new StubElement('section', document);
    overviewShell.className = 'registry-overview-shell';
    overviewShell.style.padding = '9px 10px';
    const stats = new StubElement('section', document);
    stats.className = 'registry-overview-stats';
    stats.setAttribute('aria-label', '资产统计');
    for (const [index, name] of CARD_NAMES.entries()) {
        const card = new StubElement('button', document);
        const isPrimary = name === '资产总量';
        const isNav = ['项目', '剧本', '提示词', 'LUT'].includes(name);
        card.className = `registry-stat-card${isPrimary ? ' primary' : ''}${isNav ? ' is-nav' : ''}${index === 1 ? ' active' : ''}`;
        if (!isNav) {
            card.setAttribute('data-registry-stat', isPrimary ? '' : name);
            card.setAttribute('aria-pressed', index === 1 ? 'true' : 'false');
        } else {
            card.setAttribute('data-registry-nav', name);
        }
        const label = new StubElement('small', document);
        label.textContent = name;
        label.style.whiteSpace = 'nowrap';
        label.clientWidth = CARD_INTRINSIC[name];
        label.scrollWidth = CARD_INTRINSIC[name];
        const count = new StubElement('strong', document);
        count.textContent = isPrimary ? '7,488' : isNav ? '' : '12';
        count.style.whiteSpace = 'nowrap';
        count.clientWidth = isNav ? 0 : 40;
        count.scrollWidth = isNav ? 0 : 40;
        const badge = new StubElement('em', document);
        badge.textContent = isPrimary ? '统一资产索引' : isNav ? '' : '10%';
        card.appendChild(label);
        if (!isNav) card.appendChild(count);
        if (!isNav) card.appendChild(badge);
        card.clientWidth = CARD_INTRINSIC[name];
        card.scrollWidth = CARD_INTRINSIC[name];
        stats.appendChild(card);
    }
    overviewShell.appendChild(stats);

    const content = new StubElement('section', document);
    content.className = 'registry-content registry-layout-grid';
    const list = new StubElement('div', document);
    list.className = 'content-scroll registry-assets-scroll';
    list.setAttribute('data-registry-zoom-area', '');
    list.scrollTop = 40;
    list.clientHeight = 400;
    list.scrollHeight = 2000;
    content.appendChild(list);

    const footer = new StubElement('div', document);
    footer.className = 'registry-vault-footer';
    content.appendChild(footer);

    frameRoot.appendChild(overviewShell);
    const toolbar = new StubElement('div', document);
    toolbar.className = 'registry-toolbar';
    frameRoot.appendChild(toolbar);
    frameRoot.appendChild(content);

    const area = availableWidth(windowWidth, sidebarExpanded);
    const plan = planRegistryOverviewStatsRow(area, intrinsic);
    stats.clientWidth = plan.width;
    stats.scrollWidth = plan.scroll ? intrinsic : plan.width;
    stats.style.width = `${plan.width}px`;
    overviewShell.clientWidth = area + SHELL_PADDING_X;
    return {document, shellPage, sidebar, frame, overviewShell, stats, list, toolbar, footer, plan, area, intrinsic, theme, windowWidth, sidebarExpanded};
}

test('外壳几何：页面左右 20px，侧栏展开 16rem、收起为 0', () => {
    assert.match(assetsHtml, /overflow-hidden px-5 /, '外壳 body 须带 px-5（左右各 20px）');
    assert.match(assetsHtml, /#assetVaultSidebar:not\(\.is-collapsed\) \{ width: 16rem !important; flex: 0 0 16rem !important; \}/);
    const collapsed = assetsHtml.match(/#assetVaultSidebar\.is-collapsed\s*\{([^}]+)\}/);
    assert.ok(collapsed, '必须定义收起态侧栏');
    assert.match(collapsed[1], /width:\s*0\s*!important/);
    assert.match(vaultCss, /padding:\s*9px 10px/, '统计条 shell 水平内边距为 10px');
});

test('统计条 CSS：13 卡单排、三种行宽模式、不换行、不做更多菜单', () => {
    const statsBlocks = extractCssBlocks(vaultCss, /body\.gw-signal\.gw-page--asset-manager \.registry-overview-stats\s*\{/g);
    assert.ok(statsBlocks.length > 0, '必须定义 .registry-overview-stats');
    const statsBody = statsBlocks.map((b) => b.body).join('\n');
    assert.match(statsBody, /minmax\(max-content,\s*2fr\)\s+repeat\(12,\s*minmax\(max-content,\s*\.95fr\)\)/);
    assert.match(statsBody, /overflow-x:\s*auto/);
    assert.match(statsBody, /overscroll-behavior:\s*contain/);
    assert.match(statsBody, /2 \/ 3/);
    assert.match(statsBody, /max-content/);
    const statsRenderer = managerJs.slice(
        managerJs.indexOf('function renderRegistryOverviewStats'),
        managerJs.indexOf('function renderRegistryOverview()')
    );
    assert.doesNotMatch(statsRenderer, /更多/, '统计条不得做「更多」菜单');
    assert.doesNotMatch(vaultCss, /--registry-stat-gap-count:\s*3;/);
    assert.doesNotMatch(vaultCss, /grid-column:\s*span 2;/);
    assert.match(vaultCss, /min-height: 44px !important;/);
    assert.match(vaultCss, /padding: 5px 9px;/);
    assert.match(vaultCss, /border-radius: 9px !important;/);
    assert.match(vaultCss, /\.registry-stat-icon \{[^}]*width: 16px; height: 16px;/);
    assert.match(vaultCss, /\.registry-stat-icon svg \{ width: 13px; height: 13px; \}/);
});

test('asset-manager.css 的 820px 主卡跨列不得在嵌入外壳时重新折行', () => {
    // 修复前：@media (max-width:820px) 里 .registry-stat-card.primary { grid-column:1/-1; }
    // 会在 iframe ≤820px（900 展开、724 展开/收起）把「资产总量」拉满首行、其余 12 卡折到第二行。
    // 本用例读取 asset-manager.css：若仍保留该跨列规则，必须有更具体的嵌入态覆盖把它取消。
    const mediaBlocks = [];
    const mediaRe = /@media\s*\(\s*max-width\s*:\s*820px\s*\)\s*\{/g;
    let match;
    while ((match = mediaRe.exec(managerCss))) {
        let depth = 1;
        let index = mediaRe.lastIndex;
        while (index < managerCss.length && depth > 0) {
            const ch = managerCss[index++];
            if (ch === '{') depth += 1;
            if (ch === '}') depth -= 1;
        }
        mediaBlocks.push(managerCss.slice(match.index, index));
    }
    assert.ok(mediaBlocks.length, '必须读到 max-width:820px 媒体查询');
    const spanRe = /\.registry-stat-card\.primary\s*\{[^}]*grid-column\s*:\s*1\s*\/\s*-1/;
    const overrideRe = /html\.vault-shell-embedded\s+\.registry-stat-card\.primary\s*\{[^}]*grid-column\s*:\s*(?:auto|unset|initial)\b/;
    const spanningBlocks = mediaBlocks.filter(block => spanRe.test(block) && !block.slice(0, block.search(spanRe) + 1).includes('html.vault-shell-embedded'));
    // 裸选择器跨列存在时，同一或后续 820px 块必须给出嵌入态覆盖。
    if (spanningBlocks.length) {
        const firstSpanAt = managerCss.search(spanRe);
        const overrideAt = managerCss.search(overrideRe);
        assert.ok(
            mediaBlocks.some(block => overrideRe.test(block)) && overrideAt > firstSpanAt,
            '820px 主卡跨列仍在时，必须在其后用 html.vault-shell-embedded .registry-stat-card.primary { grid-column:auto } 覆盖'
        );
    }
    assert.doesNotMatch(
        vaultCss,
        /@media\s*\(\s*max-width\s*:\s*820px\s*\)[\s\S]{0,800}\.registry-stat-card\.primary\s*\{[^}]*grid-column\s*:\s*1\s*\/\s*-1/,
        'vault.css 不得再引入 820px 主卡跨列'
    );
});

test('名称与计数完整单行可见，仅主卡徽标可省略', () => {
    assert.match(vaultCss, /\.registry-stat-card small \{[^}]*min-width: max-content;[^}]*white-space: nowrap;/);
    assert.doesNotMatch(vaultCss, /\.registry-stat-card small \{[^}]*text-overflow: ellipsis/);
    assert.match(vaultCss, /\.registry-stat-card strong \{[^}]*white-space: nowrap;[^}]*min-width: max-content;/);
    assert.match(vaultCss, /\.registry-stat-card\.primary em \{[^}]*text-overflow: ellipsis/);
    const typeEm = vaultCss.match(/\.registry-stat-card em \{[^}]*\}/)[0];
    assert.doesNotMatch(typeEm, /text-overflow:\s*ellipsis/, '类型卡占比不得走省略号');
});

for (const theme of THEMES) {
    test(`外壳内容区矩阵（${theme}）：1920/1440 展开与收起满足三种模式，900/724 必须横滚`, () => {
        const report = [];
        for (const windowWidth of WINDOWS) {
            for (const sidebarExpanded of [true, false]) {
                const env = buildLibraryDom({windowWidth, sidebarExpanded, theme});
                const cards = env.stats.querySelectorAll('.registry-stat-card');
                assert.equal(cards.length, 13, `${windowWidth} 侧栏${sidebarExpanded ? '展开' : '收起'} 必须仍是 13 张卡`);
                assert.equal(env.overviewShell.querySelectorAll('.registry-toolbar').length, 0, '统计条区域不得改到工具栏');
                const names = cards.map(card => card.querySelector('small').textContent);
                assert.deepEqual(names, CARD_NAMES);
                for (const card of cards) {
                    const label = card.querySelector('small');
                    assert.equal(label.style.whiteSpace, 'nowrap');
                    assert.ok(label.scrollWidth <= label.clientWidth, `${label.textContent} 名称必须完整单行可见`);
                    assert.ok(!String(label.textContent).includes('…'), '类型名不得被挤成残画');
                    const count = card.querySelector('strong');
                    if (count) {
                        assert.equal(count.style.whiteSpace, 'nowrap');
                        if (label.textContent === '资产总量') assert.equal(count.textContent, '7,488');
                    }
                }
                assert.equal(env.stats.querySelectorAll('button').filter(node => node.textContent.includes('更多')).length, 0);

                if (windowWidth === 1920 || windowWidth === 1440) {
                    assert.ok(['constrained', 'expanded', 'scroll'].includes(env.plan.mode));
                    if (env.plan.mode !== 'scroll') {
                        assert.equal(env.plan.scroll, false);
                        assert.ok(env.stats.scrollWidth <= env.stats.clientWidth);
                    }
                }
                if (windowWidth === 900 || windowWidth === 724) {
                    assert.equal(env.plan.mode, 'scroll', `${windowWidth} 侧栏${sidebarExpanded ? '展开' : '收起'}（A=${env.area}）必须横滚`);
                    assert.equal(env.plan.scroll, true);
                    assert.ok(env.stats.scrollWidth > env.stats.clientWidth, '横滚时 scrollWidth 必须大于可视宽');
                    assert.equal(env.stats.clientWidth, env.area, '横滚时行宽等于内容区 100%');
                }

                const selected = cards.find(card => card.className.includes('active'));
                assert.ok(selected, '选中态在行宽变化后仍在');
                assert.equal(selected.getAttribute('aria-pressed'), 'true');
                report.push({
                    windowWidth,
                    sidebar: sidebarExpanded ? '展开' : '收起',
                    iframe: iframeWidth(windowWidth, sidebarExpanded),
                    A: env.area,
                    I: env.intrinsic,
                    T: env.plan.constrained,
                    mode: env.plan.mode,
                    scroll: env.plan.scroll,
                });
            }
        }
        if (theme === 'dark') {
            console.log('QIN-694 行宽模式（夹具固有宽 I=%s）：%s', FIXTURE_INTRINSIC, JSON.stringify(report));
        }
    });
}

test('三种行宽模式由生产函数 planRegistryOverviewStatsRow 计算', () => {
    const constrained = planRegistryOverviewStatsRow(1800, 800);
    assert.equal(constrained.mode, 'constrained');
    assert.equal(constrained.scroll, false);
    assert.equal(constrained.width, constrained.constrained);
    assert.ok(constrained.constrained < 1800);

    const expanded = planRegistryOverviewStatsRow(1604, 1300);
    assert.equal(expanded.mode, 'expanded');
    assert.equal(expanded.width, 1300);
    assert.equal(expanded.scroll, false);

    const scroll = planRegistryOverviewStatsRow(408, 1300);
    assert.equal(scroll.mode, 'scroll');
    assert.equal(scroll.width, 408);
    assert.equal(scroll.scroll, true);
});

test('悬停统计条时滚轮横滚本排，且不带动列表（容器自身滚动模型）', () => {
    const env = buildLibraryDom({windowWidth: 724, sidebarExpanded: true, theme: 'dark'});
    assert.equal(env.plan.scroll, true);
    const startList = env.list.scrollTop;
    const card = env.stats.querySelector('.registry-stat-card');
    let prevented = false;
    const event = {
        target: card,
        deltaX: 0,
        deltaY: 80,
        preventDefault() { prevented = true; },
        stopPropagation() {},
    };
    handleRegistryOverviewStatsWheel(event);
    assert.equal(prevented, true, '悬停热区必须 preventDefault');
    assert.equal(env.stats.scrollLeft, 80);
    assert.equal(env.list.scrollTop, startList, '列表 scrollTop 不得变化');
});

test('悬停统计条时即使已到尽头或并未溢出，也拦截滚轮', () => {
    const env = buildLibraryDom({windowWidth: 1920, sidebarExpanded: false, theme: 'dark'});
    env.stats.scrollLeft = 0;
    env.stats.scrollWidth = env.stats.clientWidth;
    let prevented = false;
    handleRegistryOverviewStatsWheel({
        target: env.overviewShell,
        deltaX: 0,
        deltaY: 40,
        preventDefault() { prevented = true; },
        stopPropagation() {},
    });
    assert.equal(prevented, true);
    assert.equal(env.list.scrollTop, 40);
});

test('悬停统计条时页面级滚动模型也不会带走列表：默认滚动被取消', () => {
    const env = buildLibraryDom({windowWidth: 900, sidebarExpanded: true, theme: 'light'});
    env.list.scrollHeight = env.list.clientHeight;
    env.list.scrollTop = 0;
    let prevented = false;
    handleRegistryOverviewStatsWheel({
        target: env.stats,
        deltaX: 0,
        deltaY: 120,
        preventDefault() { prevented = true; },
        stopPropagation() {},
    });
    assert.equal(prevented, true);
    assert.equal(env.stats.scrollLeft, 120);
    assert.equal(env.list.scrollTop, 0);
});

test('未悬停统计条时滚轮监听立即返回，不拦截列表或 Shift+滚轮缩放', () => {
    const env = buildLibraryDom({windowWidth: 1440, sidebarExpanded: true, theme: 'dark'});
    let prevented = false;
    handleRegistryOverviewStatsWheel({
        target: env.list,
        deltaX: 0,
        deltaY: 80,
        shiftKey: true,
        preventDefault() { prevented = true; },
        stopPropagation() {},
    });
    assert.equal(prevented, false);
    assert.equal(env.stats.scrollLeft, 0);
    assert.match(managerJs, /function handleRegistryCardResizeWheel\(event\)\{[\s\S]*closest\?\.\('\[data-registry-zoom-area\]'\)/);
    assert.match(managerJs, /document\.addEventListener\('wheel', handleRegistryCardResizeWheel, \{passive:false\}\)/);
});

test('横向 deltaX 优先于垂直 deltaY；热区包含 shell 内边距', () => {
    const env = buildLibraryDom({windowWidth: 900, sidebarExpanded: false, theme: 'dark'});
    handleRegistryOverviewStatsWheel({
        target: env.overviewShell,
        deltaX: 30,
        deltaY: 90,
        preventDefault() {},
        stopPropagation() {},
    });
    assert.equal(env.stats.scrollLeft, 30);
});

test('生产代码把滚轮挂在 document 上，热区是 shell，滚动容器是 stats', () => {
    assert.match(managerJs, /document\.addEventListener\('wheel', handleRegistryOverviewStatsWheel, \{passive:false\}\)/);
    const handler = extractFunction(managerJs, 'handleRegistryOverviewStatsWheel');
    assert.match(handler, /closest\?\.\('\.registry-overview-shell'\)/);
    assert.match(handler, /querySelector\?\.\('\.registry-overview-stats'\)/);
    assert.match(handler, /preventDefault\(\)/);
    assert.doesNotMatch(handler, /data-registry-zoom-area/);
    assert.doesNotMatch(handler, /registry-assets-scroll/);
});

test('syncRegistryOverviewStatsLayout 按实测 I/A 写入行宽，修正纯 CSS 百分比循环', () => {
    function makeEnv(available, intrinsic) {
        const shell = new StubElement('section');
        shell.className = 'registry-overview-shell';
        shell.clientWidth = available + 20;
        const stats = new StubElement('section');
        stats.className = 'registry-overview-stats';
        Object.defineProperty(stats, 'scrollWidth', {
            configurable: true,
            get() { return this.style.width === 'max-content' ? intrinsic : Number.parseFloat(this.style.width) || 0; },
        });
        stats.getBoundingClientRect = () => ({width: stats.style.width === 'max-content' ? intrinsic : Number.parseFloat(stats.style.width) || 0});
        shell.appendChild(stats);
        const scope = {querySelector: selector => selector === '.registry-overview-shell' ? shell : shell.querySelector(selector)};
        const prevComputed = globalThis.getComputedStyle;
        globalThis.getComputedStyle = () => ({paddingLeft: '10px', paddingRight: '10px'});
        try {
            return {shell, stats, plan: syncRegistryOverviewStatsLayout(scope)};
        } finally {
            if (prevComputed) globalThis.getComputedStyle = prevComputed;
            else delete globalThis.getComputedStyle;
        }
    }
    const expanded = makeEnv(1604, 1160);
    assert.equal(expanded.plan.mode, 'expanded');
    assert.equal(expanded.stats.style.width, '1160px');
    assert.notEqual(expanded.stats.style.width, '1604px');

    const scrolled = makeEnv(408, 1160);
    assert.equal(scrolled.plan.mode, 'scroll');
    assert.equal(scrolled.stats.style.width, '408px');

    const constrained = makeEnv(2000, 800);
    assert.equal(constrained.plan.mode, 'constrained');
    const constrainedWidth = `${Math.round(constrained.plan.constrained * 100) / 100}px`;
    assert.equal(constrained.stats.style.width, constrainedWidth);
    assert.ok(constrained.plan.constrained < 2000);
});
