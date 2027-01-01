// Copyright 2026 qinxuedong (Gods-Workbench Authors)
// SPDX-License-Identifier: FSL-1.1-Apache-2.0

import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { readCssAggregate } from './css-aggregate.mjs';


const MANAGER = [
                '../../web/js/modules/asset-manager/registry-session.js', '../../web/js/modules/asset-manager/registry-events-folder.js', '../../web/js/modules/asset-manager/registry-events.js',
                '../../web/js/modules/asset-manager/registry-selection-group.js', '../../web/js/modules/asset-manager/registry-events-structure.js', '../../web/js/modules/asset-manager/registry-filters-board.js',
                '../../web/js/modules/asset-manager/registry-filters-facet.js', '../../web/js/modules/asset-manager/registry-filters-folder.js', '../../web/js/modules/asset-manager/registry-filters-version.js',
                '../../web/js/modules/asset-manager/registry-filters.js', '../../web/js/modules/asset-manager/registry-grid-board.js', '../../web/js/modules/asset-manager/registry-remote-actions.js',
                '../../web/js/modules/asset-manager/registry-tree-tree.js', '../../web/js/modules/asset-manager/registry-directory-settings.js', '../../web/js/modules/asset-manager/registry-grid-tree.js',
                '../../web/js/modules/asset-manager/registry-tree-rack.js', '../../web/js/modules/asset-manager/registry-helpers.js', '../../web/js/modules/asset-manager/registry-filters-rack.js',
                '../../web/js/modules/asset-manager/registry-filters-structure.js', '../../web/js/modules/asset-manager/registry-grid-group.js', '../../web/js/modules/asset-manager/registry-grid-query.js',
                '../../web/js/modules/asset-manager/registry-grid.js', '../../web/js/modules/asset-manager/registry-selection-board.js', '../../web/js/modules/asset-manager/registry-tree.js',
                '../../web/js/modules/asset-manager/registry-filters-group.js', '../../web/js/modules/asset-manager/registry-filters-query.js', '../../web/js/modules/asset-manager/registry-filters-virtual.js',
                '../../web/js/modules/asset-manager/registry-grid-folder.js', '../../web/js/modules/asset-manager/registry-index-jobs.js', '../../web/js/modules/asset-manager/registry-structure-menu.js',
                '../../web/js/modules/asset-manager/registry-tree-folder.js', '../../web/js/modules/asset-manager/domain-gate.js', '../../web/js/modules/asset-manager/registry-events-source.js',
                '../../web/js/modules/asset-manager/registry-tree-board.js', '../../web/js/modules/asset-manager/registry-tree-group.js', '../../web/js/modules/asset-manager/registry-grid-source.js',
                '../../web/js/modules/asset-manager/registry-filters-detail.js', '../../web/js/modules/asset-manager/registry-selection.js', '../../web/js/modules/asset-manager/registry-filters-tree.js',
                '../../web/js/modules/asset-manager/registry-tree-structure.js', '../../web/js/modules/asset-manager/detail-drawer.js', '../../web/js/modules/asset-manager/registry-filters-source.js',
                '../../web/js/modules/asset-manager/registry-events-preview.js', '../../web/js/modules/asset-manager/registry-tree-query.js', '../../web/js/modules/asset-manager/registry-render.js',
                '../../web/js/modules/asset-manager/registry-grid-structure.js', '../../web/js/modules/asset-manager/registry-events-tag.js', '../../web/js/modules/asset-manager/registry-events-board.js',
                '../../web/js/modules/asset-manager/registry-state-group.js', '../../web/js/modules/asset-manager/registry-state.js'
            ].map((p) => readFileSync(new URL(p, import.meta.url), 'utf8')).join('\n');
const CSS = readCssAggregate(new URL('../../web/css/pages/asset-manager.css', import.meta.url));

function functionSource(name) {
    const start = MANAGER.indexOf(`function ${name}(`);
    assert.ok(start >= 0, `缺少函数：${name}`);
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

function escape(value) {
    return String(value ?? '').replace(/[&<>"']/g, character => ({
        '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;',
    })[character]);
}

function header({ mode = 'folder', name = 'shots/day-1', id = 'group-a', collapsed = false, allow = true } = {}) {
    const renderer = new Function(
        'registryGroupMode',
        'registryCollapsedGroupIds',
        'escapeAttr',
        'escapeHtml',
        `${functionSource('registryGroupHeaderMarkup')}\nreturn registryGroupHeaderMarkup;`,
    )(
        mode,
        { source: [], folder: [], custom: [], [mode]: collapsed ? [id] : [] },
        escape,
        escape,
    );
    return renderer({ id, name, icon: 'folder', items: [{}, {}, {}] }, allow);
}

test('折叠标题使用单个共享按钮和方向一致的 Lucide chevron', () => {
    const expanded = header({ mode: 'source', name: '素材库 A' });
    const collapsed = header({ mode: 'source', name: '素材库 A', collapsed: true });
    for (const markup of [expanded, collapsed]) {
        assert.equal((markup.match(/data-registry-group-toggle/g) || []).length, 1);
        assert.match(markup, /<button[^>]*data-registry-group-toggle[\s\S]*<\/button>/);
        assert.match(markup, /data-lucide="folder"/);
        assert.match(markup, /<em>3<\/em>/);
        assert.doesNotMatch(markup, /&gt;|⌄|\u2304|registry-group-rule/);
    }
    assert.match(expanded, /data-lucide="chevron-down"/);
    assert.match(expanded, /aria-expanded="true"/);
    assert.match(collapsed, /data-lucide="chevron-right"/);
    assert.match(collapsed, /aria-expanded="false"/);
});

test('文件夹标题只显示最后一个非空路径段，并以 title 保留完整路径', () => {
    for (const [path, visible] of [
        ['shots/day-1', 'day-1'],
        ['shots\\lighting\\day-2\\', 'day-2'],
    ]) {
        const markup = header({ mode: 'folder', name: path });
        assert.ok(markup.includes(`<strong title="${escape(path)}">${visible}</strong>`));
    }
    const root = header({ mode: 'folder', name: '根目录' });
    assert.match(root, /<strong>根目录<\/strong>/);
    assert.doesNotMatch(root, /<strong title=/);
});

test('来源与自定义标题即使含斜杠也原样显示', () => {
    for (const mode of ['source', 'custom']) {
        const markup = header({ mode, name: '资料/参考组' });
        assert.match(markup, /<strong>资料\/参考组<\/strong>/);
        assert.doesNotMatch(markup, /<strong title=/);
    }
});

test('不允许折叠时不生成按钮或空热区', () => {
    const markup = header({ mode: 'folder', name: 'shots/day-1', allow: false });
    assert.doesNotMatch(markup, /<button|data-registry-group-toggle/);
    assert.match(markup, /<strong title="shots\/day-1">day-1<\/strong>/);
});

test('标题样式整行可点、计数靠右、折叠时隐藏更淡的竖向引导', () => {
    const button = CSS.match(/\.registry-group-collapse-toggle\s*\{([^}]*)\}/);
    const count = CSS.match(/\.registry-group-title em\s*\{([^}]*)\}/);
    assert.ok(button);
    assert.ok(count);
    assert.match(button[1], /width:\s*100%/);
    assert.match(button[1], /border:\s*0/);
    assert.match(count[1], /margin-left:\s*auto/);
    assert.match(CSS, /\.registry-grid-band\.is-collapsed::before,[\s\S]*?\.registry-asset-group\.grouped\.is-collapsed::before\s*\{\s*display:\s*none;/);
    assert.match(CSS, /rgba\(201,\s*168,\s*88,\s*0?\.26\)/);
    assert.doesNotMatch(CSS, /\.registry-grid-group-header::before|\.registry-group-rule\s*\{/);
});

test('本票测试登记在前端清单和 Issue #901 洁净室分片', () => {
    const manifest = readFileSync(new URL('./node-files.txt', import.meta.url), 'utf8');
    const shard = JSON.parse(readFileSync(new URL('../hygiene/fixtures/admissions/issue-901.json', import.meta.url), 'utf8'));
    assert.match(manifest, /tests\/frontend\/registry-group-header-polish\.test\.mjs/);
    assert.ok(shard.files.includes('tests/frontend/qin-696-registry-group-header-polish.test.mjs'));
});
