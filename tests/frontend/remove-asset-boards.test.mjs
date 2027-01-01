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

// [QIN-599] 删除资源库看板与「看板显示」偏好区块、系统入口固定与一次性来源迁移自动化测试
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {
    bootProduct,
    dropTree,
    installHost,
    loadProduct,
    makeProductTree,
    wait,
} from './asset-view-harness.mjs';
import { readCssAggregate } from './css-aggregate.mjs';

const ASSET_BOARD_KEY = 'asset_board_navigation_v1';
const ASSET_BOARD_LOCK_KEY = 'gw_asset_board_migration_lock_v1';

const managerSrc = [
                '../../web/js/modules/asset-manager/registry-events-tag.js', '../../web/js/modules/asset-manager/registry-state-group.js', '../../web/js/modules/asset-manager/registry-state.js',
                '../../web/js/modules/asset-manager/registry-index-jobs.js', '../../web/js/modules/asset-manager/registry-events-click.js', '../../web/js/modules/asset-manager/registry-filters-font.js',
                '../../web/js/modules/asset-manager/registry-state-structure.js', '../../web/js/modules/asset-manager/registry-filters-tree.js', '../../web/js/modules/asset-manager/registry-constants.js',
                '../../web/js/modules/asset-manager/registry-filters-board.js', '../../web/js/modules/asset-manager/registry-filters-source.js', '../../web/js/modules/asset-manager/registry-events-folder.js',
                '../../web/js/modules/asset-manager/registry-filters.js', '../../web/js/modules/asset-manager/registry-selection-group.js', '../../web/js/modules/asset-manager/registry-tree-group.js',
                '../../web/js/modules/asset-manager/registry-helpers.js', '../../web/js/modules/asset-manager/registry-filters-detail.js', '../../web/js/modules/asset-manager/registry-filters-list.js',
                '../../web/js/modules/asset-manager/registry-filters-filter.js', '../../web/js/modules/asset-manager/registry-filters-facet.js', '../../web/js/modules/asset-manager/registry-filters-version.js',
                '../../web/js/modules/asset-manager/registry-remote-actions.js', '../../web/js/modules/asset-manager/registry-tree-board.js', '../../web/js/modules/asset-manager/registry-tree-tree.js',
                '../../web/js/modules/asset-manager/registry-tree.js', '../../web/js/modules/asset-manager/registry-render.js', '../../web/js/modules/asset-manager/registry-directory-settings.js',
                '../../web/js/modules/asset-manager/registry-selection.js', '../../web/js/modules/asset-manager/registry-events-source.js', '../../web/js/modules/asset-manager/registry-events-selection.js',
                '../../web/js/modules/asset-manager/registry-grid-board.js', '../../web/js/modules/asset-manager/registry-grid-tree.js', '../../web/js/modules/asset-manager/registry-tree-folder.js',
                '../../web/js/modules/asset-manager/registry-filters-rack.js', '../../web/js/modules/asset-manager/registry-filters-structure.js', '../../web/js/modules/asset-manager/registry-grid-group.js',
                '../../web/js/modules/asset-manager/registry-selection-board.js', '../../web/js/modules/asset-manager/registry-filters-group.js', '../../web/js/modules/asset-manager/registry-filters-virtual.js',
                '../../web/js/modules/asset-manager/detail-drawer.js', '../../web/js/modules/asset-manager/registry-grid.js', '../../web/js/modules/asset-manager/registry-events-preview.js',
                '../../web/js/modules/asset-manager/registry-filters-folder.js', '../../web/js/modules/asset-manager/registry-structure-menu.js', '../../web/js/modules/asset-manager/registry-events-board.js',
                '../../web/js/modules/asset-manager/registry-grid-structure.js', '../../web/js/modules/asset-manager/registry-tree-structure.js', '../../web/js/modules/asset-manager/registry-filters-query.js',
                '../../web/js/modules/asset-manager/registry-grid-source.js', '../../web/js/modules/asset-manager/registry-filters-preview.js', '../../web/js/modules/asset-manager/registry-grid-query.js',
                '../../web/js/modules/asset-manager/registry-events.js', '../../web/js/modules/asset-manager/registry-tree-query.js', '../../web/js/modules/asset-manager/registry-tree-rack.js',
                '../../web/js/modules/asset-manager/registry-events-structure.js', '../../web/js/modules/asset-manager/registry-grid-folder.js', '../../web/js/modules/asset-manager/registry-session.js',
                '../../web/js/modules/asset-manager/domain-gate.js', '../../web/js/modules/asset-manager/registry-events-query.js'
            ].map((p) => readFileSync(new URL(p, import.meta.url), 'utf8')).join('\n');
const organizeSrc = ['../../web/js/modules/asset-manager/organize.js', '../../web/js/modules/asset-manager/organize-batch-ops.js', '../../web/js/modules/asset-manager/organize-boards-render.js', '../../web/js/modules/asset-manager/organize-boards.js', '../../web/js/modules/asset-manager/organize-dialogs.js', '../../web/js/modules/asset-manager/organize-folders-actions.js', '../../web/js/modules/asset-manager/organize-folders-render.js', '../../web/js/modules/asset-manager/organize-folders.js', '../../web/js/modules/asset-manager/organize-libraries-render.js', '../../web/js/modules/asset-manager/organize-libraries.js', '../../web/js/modules/asset-manager/organize-projects.js', '../../web/js/modules/asset-manager/organize-prompts.js', '../../web/js/modules/asset-manager/organize-state.js'].map((rel) => readFileSync(new URL(rel, import.meta.url), 'utf8')).join('\n');
const settingsSrc = ['../../web/js/modules/asset-manager/settings.js', '../../web/js/modules/asset-manager/settings-data-location.js', '../../web/js/modules/asset-manager/settings-directory-browser.js', '../../web/js/modules/asset-manager/settings-index-jobs-render.js', '../../web/js/modules/asset-manager/settings-index-jobs.js', '../../web/js/modules/asset-manager/settings-preferences.js', '../../web/js/modules/asset-manager/settings-roots-actions.js', '../../web/js/modules/asset-manager/settings-roots-render.js', '../../web/js/modules/asset-manager/settings-roots.js', '../../web/js/modules/asset-manager/settings-state.js', '../../web/js/modules/asset-manager/settings-storage.js', '../../web/js/modules/asset-manager/settings-templates.js', '../../web/js/modules/asset-manager/settings-thumbnails-render.js', '../../web/js/modules/asset-manager/settings-thumbnails.js'].map((rel) => readFileSync(new URL(rel, import.meta.url), 'utf8')).join('\n');
const managerCss = readCssAggregate(new URL('../../web/css/pages/asset-manager.css', import.meta.url));
const nodeFiles = readFileSync(new URL('./node-files.txt', import.meta.url), 'utf8');

function jsonResponse(data, status = 200) {
    return {
        status,
        ok: status >= 200 && status < 300,
        headers: {get: name => (String(name).toLowerCase() === 'content-type' ? 'application/json' : null)},
        json: async () => data,
        text: async () => JSON.stringify(data),
    };
}

function createMigrationFetch({
    role = 'admin',
    existingExtras = [],
    initialRoots = [],
    onPostRoot = null,
    onPostExtra = null,
    onGetStorage = null,
    onGetStorageAfterPost = null,
} = {}) {
    const requests = [];
    let roots = [...initialRoots];
    let extras = [...existingExtras];
    let settingsRevision = 1;
    let rootsRevision = 1;
    let wroteExtras = 0;

    const fetchImpl = async (url, init = {}) => {
        const method = String(init.method || 'GET').toUpperCase();
        const body = init.body ? JSON.parse(String(init.body)) : null;
        requests.push({url, method, body});

        if (url.includes('/api/asset-auth/status')) {
            return jsonResponse({authenticated: true, auth_mode: 'local_account', principal: {username: 'tester', role}});
        }
        if (url.includes('/api/asset-registry/roots/alias-suggestions')) {
            return jsonResponse({candidates: [], revision: rootsRevision});
        }
        if (url.includes('/api/asset-registry/facets')) {
            return jsonResponse({
                kinds: [{kind: 'image', count: 3}],
                categories: [{category: 'image', count: 3}],
                tags: [],
                collections: [],
                roots: extras.map(e => ({id: e.id, name: e.name, path: e.path})),
            });
        }
        if (url.includes('/api/asset-registry/status')) {
            return jsonResponse({revision: 1, overview: {total: 3, roots: []}, jobs: []});
        }
        if (url.includes('/api/asset-registry/assets')) {
            return jsonResponse({items: [], total: 0, total_known: true});
        }
        if (url.includes('/api/asset-registry/folders')) {
            return jsonResponse({folders: []});
        }
        if (url.includes('/api/storage-settings/roots') && method === 'GET') {
            return jsonResponse({roots, revision: rootsRevision});
        }
        if (url.includes('/api/storage-settings/roots') && method === 'POST') {
            if (onPostRoot) {
                const custom = await onPostRoot(body, {roots, rootsRevision});
                if (custom) return custom;
            }
            if (role !== 'admin') {
                return jsonResponse({detail: {code: 'FORBIDDEN', message: '请联系管理员授权该文件夹'}}, 403);
            }
            rootsRevision += 1;
            const newRoot = {id: `root_${rootsRevision}`, path: body.path, source: 'persistent', active: true, availability: 'available'};
            roots.push(newRoot);
            return jsonResponse({roots, revision: rootsRevision});
        }
        if (url.endsWith('/api/storage-settings') && method === 'GET') {
            if (onGetStorage) {
                const override = await onGetStorage({wroteExtras, extras});
                if (override) return override;
            }
            if (wroteExtras > 0 && onGetStorageAfterPost) {
                const override = await onGetStorageAfterPost({wroteExtras, extras});
                if (override) return override;
            }
            return jsonResponse({
                dirs: {local: 'D:/Sample/Local', upload: 'D:/Sample/Upload', generated: 'D:/Sample/Gen'},
                extra_local_entries: extras,
                revision: settingsRevision,
            });
        }
        if (url.includes('/api/asset-registry/reindex') && method === 'POST') {
            if (onPostExtra) {
                const custom = await onPostExtra(body, {extras, settingsRevision});
                if (custom) return custom;
            }
            if (role !== 'admin') {
                return jsonResponse({detail: {code: 'PATH_OUTSIDE_ALLOWED_ROOTS', message: '该文件夹尚未授权，请联系管理员'}}, 403);
            }
            wroteExtras += 1;
            settingsRevision += 1;
            const reg = body?.register_root || {};
            const extra = {id: reg.id || `local_extra_${wroteExtras}`, name: reg.name || '素材', path: reg.path};
            extras.push(extra);
            return jsonResponse({
                ok: true,
                job_id: `job_${wroteExtras}`,
                revision: settingsRevision,
            }, 200);
        }
        return jsonResponse({});
    };

    return {fetchImpl, requests, getRoots: () => roots, getExtras: () => extras};
}

function patchDocId(document) {
    const orig = document.getElementById.bind(document);
    document.getElementById = id => document.querySelector(`[id="${String(id)}"]`) || orig(String(id));
    if (!globalThis.HTMLElement) globalThis.HTMLElement = Object;
    const nodeProto = document.documentElement ? Object.getPrototypeOf(document.documentElement) : null;
    if (nodeProto && !nodeProto.contains) {
        nodeProto.contains = function (target) {
            let cur = target;
            while (cur) {
                if (cur === this) return true;
                cur = cur.parentNode;
            }
            return false;
        };
    }
    const origSetInterval = globalThis.setInterval;
    const origClearInterval = globalThis.clearInterval;
    const origSetTimeout = globalThis.setTimeout;
    const origClearTimeout = globalThis.clearTimeout;
    const intervals = new Set();
    const timeouts = new Set();
    globalThis.setInterval = (...args) => {
        const handle = origSetInterval(...args);
        if (handle && typeof handle.unref === 'function') handle.unref();
        intervals.add(handle);
        return handle;
    };
    globalThis.clearInterval = handle => {
        intervals.delete(handle);
        return origClearInterval(handle);
    };
    // 仅追踪并回收未结束的延时器；禁止对所有 setTimeout 调用 unref()，否则 Node 20 会判定事件循环提前结束
    globalThis.setTimeout = (...args) => {
        const handle = origSetTimeout(...args);
        timeouts.add(handle);
        return handle;
    };
    globalThis.clearTimeout = handle => {
        timeouts.delete(handle);
        return origClearTimeout(handle);
    };
    return () => {
        for (const handle of intervals) origClearInterval(handle);
        for (const handle of timeouts) origClearTimeout(handle);
        intervals.clear();
        timeouts.clear();
        globalThis.setInterval = origSetInterval;
        globalThis.clearInterval = origClearInterval;
        globalThis.setTimeout = origSetTimeout;
        globalThis.clearTimeout = origClearTimeout;
    };
}

async function waitFor(predicate, timeoutMs = 2000) {
    const deadline = Date.now() + timeoutMs;
    while (Date.now() < deadline) {
        if (predicate()) return;
        await wait(20);
    }
}

test('AC2/AC3/AC4/AC5/AC7：系统分类入口固定显示、清除 hidden、移除建看板与「看板显示」设置及死样式', async () => {
    const {fetchImpl} = createMigrationFetch();
    const boards = {
        order: ['registry', 'library_old'],
        hidden: ['scripts', 'projects', 'workflows', 'prompts', 'lut', 'canvas-assets'],
        customBoards: [],
    };
    const host = installHost({embedded: false, boards, fetchImpl});
    const cleanupHost = patchDocId(host.document);
    const tree = makeProductTree();
    try {
        const main = await loadProduct(tree);
        await bootProduct(host.document);
        await wait(60);

        const persisted = JSON.parse(host.storage.getItem(ASSET_BOARD_KEY) || '{}');
        assert.deepEqual(persisted.hidden, [], 'QIN-599 AC4：已存储的 hidden 偏好必须被强制清空');
        assert.equal(main.visibleAssetBoards().length, 8, '全部 8 个系统分类入口固定可见（QIN-707 新增字体库）');
        assert.equal(main.allAssetBoards().every(b => b.system === true), true, 'allAssetBoards 仅包含系统分类入口');

        const tabsMarkup = host.document.getElementById('assetBoardTabs')?.innerHTML || '';
        assert.match(tabsMarkup, /\+ 添加资源文件夹/, '统一创建按钮文案为 + 添加资源文件夹');
        assert.doesNotMatch(tabsMarkup, /library_old|source_library_|draggable="true"|data-board-drag/, '导航条不含旧版看板、自动来源看板与拖拽属性');
        for (const id of ['registry', 'scripts', 'projects', 'workflows', 'prompts', 'lut', 'fonts', 'canvas-assets']) {
            assert.ok(tabsMarkup.includes(`data-tab="${id}"`), `系统入口 ${id} 必须固定渲染`);
        }

        // 点击「+ 添加资源文件夹」应打开 QIN-596 添加资源文件夹弹窗而非旧创建资源库弹窗
        const addBtn = host.document.querySelector('#assetBoardTabs [data-board-create]');
        assert.ok(addBtn, '#assetBoardTabs [data-board-create] 存在');
        await main.gwCall('organize', 'openBoardSourceModal', '', 'new');
        await wait(20);
        const modalTitle = host.document.getElementById('boardSourceTitle')?.textContent || '';
        assert.equal(modalTitle, '添加资源文件夹');
        assert.equal(host.document.getElementById('createLibraryOverlay')?.innerHTML || '', '', '旧 createLibraryOverlay 不得渲染');

        // 打开资产设置面板：不含「看板显示」区块、不含 visibility/edit/delete 控件
        await main.gwCall('settings', 'openStorageSettings', 'ai');
        await wait(20);
        const settingsModalHtml = host.document.getElementById('storageSettingsOverlay')?.innerHTML || '';
        assert.doesNotMatch(settingsModalHtml, /看板显示|data-board-visibility|data-board-edit|data-board-delete|data-source-board-delete|renderAssetBoardSettingsBody/);
    } finally {
        cleanupHost();
        dropTree(tree);
    }

    assert.doesNotMatch(settingsSrc, /renderAssetBoardSettingsBody|data-board-visibility|data-board-edit|data-board-delete|data-source-board-delete/);
    assert.doesNotMatch(organizeSrc, /function createPresetAssetBoard|function renderCreateLibraryModal|function openCreateLibraryModal|function removeGeneratedSourceBoard/);
    assert.doesNotMatch(managerCss, /\.board-settings-row|\.board-visibility-switch|\.board-library-edit-modal/);
    assert.ok(nodeFiles.includes('tests/frontend/remove-asset-boards.test.mjs'), '新测试文件必须登记到 tests/frontend/node-files.txt');
});

test('AC1 & 持久化冷读：管理员首次加载按路径去重迁移来源（已存在仅删看板定义），刷新零残留', async () => {
    const net = createMigrationFetch({
        role: 'admin',
        existingExtras: [{id: 'local_extra_existing', name: '已有目录', path: 'D:\\Assets\\Existing'}],
        initialRoots: [{id: 'root_existing', path: 'D:/Assets/Existing', source: 'persistent', active: true}],
    });
    const boards = {
        order: ['registry', 'library_a', 'library_b'],
        hidden: ['prompts'],
        customBoards: [
            {
                id: 'library_a',
                name: '品牌库A',
                preset: 'image',
                sources: [
                    {id: 'src_1', name: '品牌目录', path: 'D:\\Assets\\Brand\\'},
                    {id: 'src_2', name: '已有目录', path: 'D:/Assets/Existing'},
                ],
            },
            {
                id: 'library_b',
                name: '品牌库B',
                preset: 'all',
                sources: [
                    {id: 'src_3', name: '品牌目录副本', path: 'D:/Assets/Brand'},
                ],
            },
        ],
    };
    const host = installHost({embedded: false, boards, fetchImpl: net.fetchImpl});
    const cleanupHost = patchDocId(host.document);
    const tree = makeProductTree();
    try {
        const main = await loadProduct(tree);
        await bootProduct(host.document);
        await waitFor(() => {
            const p = JSON.parse(host.storage.getItem(ASSET_BOARD_KEY) || '{}');
            return p.migration?.status === 'done';
        });

        const rootPosts = net.requests.filter(r => r.url.includes('/api/storage-settings/roots') && r.method === 'POST');
        const extraPosts = net.requests.filter(r => r.url.includes('/api/asset-registry/reindex') && r.method === 'POST');
        assert.equal(rootPosts.length, 1, '重复/等价物理路径只自动授权 1 次允许根，且不重复登记已存在目录');
        assert.equal(extraPosts.length, 1, '已存在来源只删看板定义，新来源登记 1 次');

        const persisted = JSON.parse(host.storage.getItem(ASSET_BOARD_KEY) || '{}');
        assert.deepEqual(persisted.customBoards, [], '迁移完成后必须删除已转换的看板定义');
        assert.equal(persisted.migration?.status, 'done');
        assert.deepEqual(persisted.hidden, []);

        const isWritePost = r => r.method === 'POST' && (r.url.includes('/api/storage-settings/roots') || r.url.includes('/api/asset-registry/reindex'));
        // 模拟冷读（刷新后再次执行迁移）：幂等零写盘
        const beforeCount = net.requests.length;
        const second = await main.gwCall('organize', 'runAssetBoardOneTimeMigration', {trigger: 'boot'});
        assert.equal(second.status, 'noop');
        assert.equal(net.requests.filter(isWritePost).length, rootPosts.length + extraPosts.length, '二次加载零重复写 POST');
        assert.ok(net.requests.length === beforeCount, '冷读空待迁移账本不再请求网络');
    } finally {
        cleanupHost();
        dropTree(tree);
    }
});

test('AC1 & 安全底线：非管理员不静默授权允许根，保留未迁移看板并展示联系管理员提示', async () => {
    const net = createMigrationFetch({role: 'member'});
    const boards = {
        order: ['registry', 'library_member'],
        hidden: [],
        customBoards: [
            {
                id: 'library_member',
                name: '团队未授权目录',
                preset: 'all',
                sources: [{id: 'src_mem', name: '未授权素材', path: 'D:\\Team\\Secret'}],
            },
        ],
    };
    const host = installHost({embedded: false, boards, fetchImpl: net.fetchImpl});
    const cleanupHost = patchDocId(host.document);
    const tree = makeProductTree();
    try {
        await loadProduct(tree);
        await bootProduct(host.document);
        await waitFor(() => {
            const p = JSON.parse(host.storage.getItem(ASSET_BOARD_KEY) || '{}');
            return p.migration?.status === 'partial';
        });

        const rootPosts = net.requests.filter(r => r.url.includes('/api/storage-settings/roots') && r.method === 'POST');
        assert.equal(rootPosts.length, 0, '非管理员绝对不得静默调用 POST /api/storage-settings/roots');

        const persisted = JSON.parse(host.storage.getItem(ASSET_BOARD_KEY) || '{}');
        assert.equal(persisted.customBoards.length, 1, '未授权来源对应的看板定义不得删除');
        assert.equal(persisted.customBoards[0].id, 'library_member');
        assert.equal(persisted.migration?.status, 'partial');

        const noticeText = host.root.innerHTML || '';
        assert.match(noticeText, /data-board-migration-notice/);
        assert.match(noticeText, /请联系管理员授权/);
        assert.match(noticeText, /Secret/);
    } finally {
        cleanupHost();
        dropTree(tree);
    }
});

test('异步慢延迟（3s）与选态回落：完成前不得提前删看板或报完成，选中被删看板时回落到资产总览', async () => {
    const net = createMigrationFetch({
        role: 'admin',
        onPostRoot: async () => {
            await wait(3050);
            return null;
        },
    });
    const boards = {
        order: ['registry', 'library_slow'],
        hidden: [],
        customBoards: [
            {
                id: 'library_slow',
                name: '慢速迁移库',
                preset: 'all',
                sources: [{id: 'src_slow', name: '慢速目录', path: 'D:\\Assets\\Slow3s'}],
            },
        ],
    };
    const host = installHost({embedded: false, boards, fetchImpl: net.fetchImpl});
    const cleanupHost = patchDocId(host.document);
    const tree = makeProductTree();
    try {
        const main = await loadProduct(tree);
        main.setActiveTab('library_slow');
        await bootProduct(host.document);
        await waitFor(() => main.boardMigrationState.running === true, 1500);
        main.render();

        // 在 3s 慢请求完成前断言中间态：running=true，且 customBoards 仍保留在 localStorage
        const midPersisted = JSON.parse(host.storage.getItem(ASSET_BOARD_KEY) || '{}');
        assert.equal(midPersisted.customBoards.length, 1, '3s 慢迁移完成前不得提前删除看板定义');
        assert.equal(main.boardMigrationState.running, true, '3s 慢迁移期间 running 必须保持 true');
        assert.equal(main.boardMigrationState.completed, false, '完成前不得标记 completed');
        assert.match(host.root.innerHTML || host.document.getElementById('assetStatus')?.textContent || '', /正在将旧版资源库来源迁移为资源文件夹|请勿关闭页面/);

        // 等待 3s 慢请求落地完成
        await waitFor(() => !main.boardMigrationState.running && main.boardMigrationState.completed, 4500);
        const endPersisted = JSON.parse(host.storage.getItem(ASSET_BOARD_KEY) || '{}');
        assert.deepEqual(endPersisted.customBoards, [], '慢迁移完成后删除看板定义');
        assert.equal(main.boardMigrationState.running, false);
        assert.equal(main.boardMigrationState.completed, true);
        assert.equal(main.activeTab, 'registry', '被迁移删除的旧选中看板回落到资产总览 registry');
    } finally {
        cleanupHost();
        dropTree(tree);
    }
});

test('异步慢延迟（20s）与取消 + 乱序部分失败 + 写后刷新恢复：迟到响应不写错代际，中断/失败下次续跑', async () => {
    // 子阶段 A：20s 慢请求期间触发 pagehide 取消（立即解除阻塞并清理锁，迟到结果不得误删或覆盖）
    let slow20sTimer = null;
    let resolveSlow20s = null;
    const netA = createMigrationFetch({
        role: 'admin',
        onPostRoot: () => new Promise(resolve => {
            slow20sTimer = setTimeout(() => resolve(null), 20050);
            if (typeof slow20sTimer?.unref === 'function') slow20sTimer.unref();
            resolveSlow20s = resolve;
        }),
    });
    const hostA = installHost({
        embedded: false,
        boards: {
            order: ['registry', 'library_20s'],
            hidden: [],
            customBoards: [{id: 'library_20s', name: '20s慢库', preset: 'all', sources: [{id: 's20', name: 'S20', path: 'D:\\Assets\\Slow20s'}]}],
        },
        fetchImpl: netA.fetchImpl,
    });
    const cleanupA = patchDocId(hostA.document);
    const treeA = makeProductTree();
    try {
        const mainA = await loadProduct(treeA);
        mainA.openDeferredDomainGate();
        const migrationPromise = mainA.gwCall('organize', 'runAssetBoardOneTimeMigration', {trigger: 'boot'});
        await wait(120);
        assert.equal(mainA.boardMigrationState.running, true);
        assert.equal(JSON.parse(hostA.storage.getItem(ASSET_BOARD_KEY)).customBoards.length, 1);

        // 模拟切页 / 刷新触发取消
        globalThis.dispatchEvent?.(new Event('pagehide'));
        const resA = await migrationPromise;
        assert.equal(resA.status, 'cancelled', 'pagehide 后必须以 cancelled 返回且保留原看板定义');
        assert.equal(JSON.parse(hostA.storage.getItem(ASSET_BOARD_KEY)).customBoards.length, 1, '取消时绝不删除未完成看板');
        assert.equal(hostA.storage.getItem(ASSET_BOARD_LOCK_KEY) ?? null, null, '取消必须释放迁移互斥锁');
        if (slow20sTimer) clearTimeout(slow20sTimer);
        if (resolveSlow20s) resolveSlow20s(null);
        await wait(40);
        // 建议 1：20s 迟到请求真实结算后，不得误删看板或置为 completed
        assert.equal(JSON.parse(hostA.storage.getItem(ASSET_BOARD_KEY)).customBoards.length, 1, '迟到 20s 返回落地后不得删看板定义');
        assert.equal(mainA.boardMigrationState.completed, false, '迟到 20s 返回落地后不得置为 completed');
        assert.equal(mainA.boardMigrationState.running, false, '迟到 20s 返回落地后 running 保持 false');
    } finally {
        cleanupA();
        dropTree(treeA);
    }

    // 子阶段 B：乱序返回 + 部分失败（FailFirst 先 500、SlowOk 延迟 80ms 后成功）
    let failAttempt = 0;
    const netB = createMigrationFetch({
        role: 'admin',
        onPostRoot: async body => {
            if (body.path.includes('SlowOk')) {
                await wait(80);
                return null;
            }
            if (body.path.includes('FailFirst')) {
                failAttempt += 1;
                if (failAttempt === 1) {
                    return jsonResponse({detail: {code: 'ROOT_FAIL', message: '首次授权写入失败'}}, 500);
                }
            }
            return null;
        },
    });
    const hostB = installHost({
        embedded: false,
        boards: {
            order: ['registry', 'library_mix'],
            hidden: [],
            customBoards: [{
                id: 'library_mix',
                name: '混合来源库',
                preset: 'all',
                sources: [
                    {id: 's_ok', name: '先发起慢成功', path: 'D:\\Assets\\SlowOk'},
                    {id: 's_fail', name: '乱序先失败', path: 'D:\\Assets\\FailFirst'},
                ],
            }],
        },
        fetchImpl: netB.fetchImpl,
    });
    const cleanupB = patchDocId(hostB.document);
    const treeB = makeProductTree();
    try {
        const mainB = await loadProduct(treeB);
        await bootProduct(hostB.document);
        await waitFor(() => {
            const p = JSON.parse(hostB.storage.getItem(ASSET_BOARD_KEY) || '{}');
            return p.migration?.status === 'partial';
        }, 2000);

        // FailFirst 失败、SlowOk 乱序后成功 -> 仅保留 FailFirst 在 remainingBoards，SlowOk 已移出，写后刷新失败有提示不崩溃
        const mid = JSON.parse(hostB.storage.getItem(ASSET_BOARD_KEY) || '{}');
        assert.equal(mid.customBoards.length, 1);
        assert.deepEqual(mid.customBoards[0].sources.map(s => s.path), ['D:\\Assets\\FailFirst'], '乱序成功来源应精确从待迁移看板剔除，失败来源保留续跑');
        assert.equal(mid.migration?.status, 'partial');

        // 第二次重试/加载续跑 FailFirst，这次成功
        await mainB.gwCall('organize', 'runAssetBoardOneTimeMigration', {trigger: 'retry'});
        await wait(60);
        const finalPersisted = JSON.parse(hostB.storage.getItem(ASSET_BOARD_KEY) || '{}');
        assert.deepEqual(finalPersisted.customBoards, [], '中断/部分失败后再次加载续跑成功清空看板定义');
        assert.equal(finalPersisted.migration?.status, 'done');
    } finally {
        cleanupB();
        dropTree(treeB);
    }
});

test('并发迁移互斥锁：两个标签页同时打开资产页，只有一个标签页执行登记，绝不重复 POST', async () => {
    const net = createMigrationFetch({role: 'admin'});
    const host = installHost({
        embedded: false,
        boards: {
            order: ['registry', 'library_dup'],
            hidden: [],
            customBoards: [{id: 'library_dup', name: '并发测试库', preset: 'all', sources: [{id: 's1', name: '并发目录', path: 'D:\\Assets\\Concurrent'}]}],
        },
        fetchImpl: net.fetchImpl,
    });
    const cleanupHost = patchDocId(host.document);
    const tree = makeProductTree();
    try {
        const main = await loadProduct(tree);
        main.openDeferredDomainGate();
        // 预先由另一个标签页持有租约锁，并在 90ms 后完成迁移并清空 customBoards、释放锁
        host.storage.setItem(ASSET_BOARD_LOCK_KEY, JSON.stringify({owner: 'other_tab', acquiredAt: Date.now(), expiresAt: Date.now() + 10000}));
        const pendingTab = main.gwCall('organize', 'runAssetBoardOneTimeMigration', {tabId: 'current_tab', lockWaitMs: 3000});
        await wait(90);
        host.storage.setItem(ASSET_BOARD_KEY, JSON.stringify({order: ['registry'], hidden: [], customBoards: [], migration: {status: 'done', blockedBoards: [], updatedAt: new Date().toISOString()}}));
        host.storage.removeItem(ASSET_BOARD_LOCK_KEY);

        const result = await pendingTab;
        assert.equal(result.status, 'delegated', '后拿到锁的标签页检测到已完成迁移后应直接委托退出');
        assert.equal(net.requests.filter(r => r.method === 'POST').length, 0, '并发标签页绝不重复提交登记请求');
    } finally {
        cleanupHost();
        dropTree(tree);
    }
});

test('必改1 + 建议2：前置 getStorageSettings 返回 500 时退出 running、保留看板并支持真实 DOM 点击重试/收起', async () => {
    let failStorage = true;
    let storageCalls = 0;
    const net = createMigrationFetch({
        role: 'admin',
        onGetStorage: async () => {
            storageCalls += 1;
            // boot 阶段 loadAll 先成功一次；进入 runAssetBoardOneTimeMigration 的前置读取返回 500
            if (failStorage && storageCalls >= 2) {
                return jsonResponse({detail: {code: 'SETTINGS_READ_ERROR', message: '读取存储设置失败(500)'}}, 500);
            }
            return null;
        },
    });
    const host = installHost({
        embedded: false,
        boards: {
            order: ['registry', 'library_err'],
            hidden: [],
            customBoards: [{
                id: 'library_err',
                name: '前置失败库',
                preset: 'all',
                sources: [{id: 'src_err', name: '待恢复目录', path: 'D:\\Assets\\RetryStorage'}],
            }],
        },
        fetchImpl: net.fetchImpl,
    });
    const cleanupHost = patchDocId(host.document);
    const tree = makeProductTree();
    try {
        const main = await loadProduct(tree);
        await bootProduct(host.document);
        await waitFor(() => main.boardMigrationState.running === false && Boolean(main.boardMigrationState.failedMessage), 2500);

        assert.equal(main.boardMigrationState.running, false, '前置 getStorageSettings 500 后 running 必须置回 false，不得永久卡死');
        assert.equal(main.boardMigrationState.completed, false);
        assert.match(main.boardMigrationState.failedMessage, /读取存储设置失败/);
        const afterFailPersisted = JSON.parse(host.storage.getItem(ASSET_BOARD_KEY) || '{}');
        assert.equal(afterFailPersisted.customBoards.length, 1, '前置失败时不得删除看板定义');

        // 真实 DOM 存在重试与收起按钮；先用真实 DOM 点击 [data-board-migration-dismiss] 收起横幅，
        // 再用真实 DOM 点击 [data-board-migration-retry] 触发重跑。
        const retryBtn = host.document.querySelector('[data-board-migration-retry]');
        const dismissBtn = host.document.querySelector('[data-board-migration-dismiss]');
        assert.ok(retryBtn && dismissBtn, '错误横幅必须渲染真实可点击的重试与收起按钮');
        // 先断言重试按钮点击后的即时状态：running 必须归零，重渲染横幅应显示失败行而非「正在迁移…」
        host.root.dispatchEvent({type: 'click', target: retryBtn, preventDefault() {}});
        assert.equal(main.boardMigrationState.running, false, '点击重试后 running 必须立即归零，不得停留在「正在迁移…」');
        await waitFor(() => host.document.querySelector('[data-board-migration-retry]'), 2000);

        const retryNoticeText = host.document.querySelector('.board-migration-notice-body')?.textContent || '';
        assert.match(retryNoticeText, /无法访问旧素材文件夹|尚未完成迁移|迁移失败/, '重试点击后横幅应重渲染为失败行');
        assert.doesNotMatch(retryNoticeText, /正在将旧版资源库来源迁移/, '重试点击后横幅不得停留在「正在迁移…」');

        host.root.dispatchEvent({type: 'click', target: dismissBtn, preventDefault() {}});
        assert.equal(main.boardMigrationState.dismissed, true, '点击收起按钮应置 dismissed=true');
        assert.equal(host.document.querySelector('[data-board-migration-notice]'), null, '收起后提示横幅不再渲染');

        // 恢复接口成功并用真实 DOM 点击 [data-board-migration-retry] 触发重跑
        failStorage = false;
        host.root.dispatchEvent({type: 'click', target: retryBtn, preventDefault() {}});
        await waitFor(() => {
            const p = JSON.parse(host.storage.getItem(ASSET_BOARD_KEY) || '{}');
            return p.migration?.status === 'done';
        }, 2500);

        const afterRetryPersisted = JSON.parse(host.storage.getItem(ASSET_BOARD_KEY) || '{}');
        assert.deepEqual(afterRetryPersisted.customBoards, [], 'DOM 点击重试成功后删除看板定义');
        assert.equal(main.boardMigrationState.running, false);
        assert.equal(main.boardMigrationState.completed, true);
    } finally {
        cleanupHost();
        dropTree(tree);
    }
});

test('必改2：无法解析物理路径的 local_extra_* / root_* 未命中已知库时必须保留原看板，命中则扣减', async () => {
    const net = createMigrationFetch({
        role: 'admin',
        existingExtras: [{id: 'local_extra_known_by_id', name: '已知按ID匹配目录', path: 'D:\\Assets\\KnownById'}],
        initialRoots: [{id: 'root_known', path: 'D:/Assets/KnownById', source: 'persistent', active: true}],
    });
    const host = installHost({
        embedded: false,
        boards: {
            order: ['registry', 'library_unresolved', 'library_matched_id'],
            hidden: [],
            customBoards: [
                {
                    id: 'library_unresolved',
                    name: '无路径不可解析库',
                    preset: 'all',
                    sources: [{id: 'local_extra_unresolvable_99', name: '孤立条目', path: ''}],
                },
                {
                    id: 'library_matched_id',
                    name: '仅存已知ID库',
                    preset: 'all',
                    sources: [{id: 'local_extra_known_by_id', name: '已知ID条目', path: ''}],
                },
            ],
        },
        fetchImpl: net.fetchImpl,
    });
    const cleanupHost = patchDocId(host.document);
    const tree = makeProductTree();
    try {
        const main = await loadProduct(tree);
        await bootProduct(host.document);
        await waitFor(() => {
            const p = JSON.parse(host.storage.getItem(ASSET_BOARD_KEY) || '{}');
            return p.migration?.status === 'partial';
        }, 2500);

        const persisted = JSON.parse(host.storage.getItem(ASSET_BOARD_KEY) || '{}');
        assert.deepEqual(persisted.customBoards.map(b => b.id), ['library_unresolved'], '无法解析路径且未命中 known 库的 local_extra_* 必须保留，按 ID 命中已知库的应扣减');
        assert.equal(persisted.migration?.blockedBoards?.[0]?.path, 'local_extra_unresolvable_99');
        assert.match(host.root.innerHTML || '', /local_extra_unresolvable_99/);
        assert.match(host.root.innerHTML || '', /未能解析该来源的物理路径/);
    } finally {
        cleanupHost();
        dropTree(tree);
    }
});

test('必改3：20s 慢迁移期间 setActiveTab 切走立即取消解锁，切回后立即重跑不被旧 Promise 吞并', async () => {
    let attempt = 0;
    let firstSlowTimer = null;
    const net = createMigrationFetch({
        role: 'admin',
        onPostRoot: () => {
            attempt += 1;
            if (attempt === 1) {
                return new Promise(resolve => {
                    firstSlowTimer = setTimeout(() => resolve(null), 20050);
                    if (typeof firstSlowTimer?.unref === 'function') firstSlowTimer.unref();
                });
            }
            return Promise.resolve(null);
        },
    });
    const host = installHost({
        embedded: false,
        boards: {
            order: ['registry', 'library_tab_cancel'],
            hidden: [],
            customBoards: [{
                id: 'library_tab_cancel',
                name: '切页取消测试库',
                preset: 'all',
                sources: [{id: 's_tc', name: '慢切页目录', path: 'D:\\Assets\\SlowTabCancel'}],
            }],
        },
        fetchImpl: net.fetchImpl,
    });
    const cleanupHost = patchDocId(host.document);
    const tree = makeProductTree();
    try {
        const main = await loadProduct(tree);
        main.openDeferredDomainGate();
        const firstPromise = main.gwCall('organize', 'runAssetBoardOneTimeMigration', {trigger: 'boot'});
        await waitFor(() => attempt === 1 && main.boardMigrationState.running === true, 1500);

        // 20s 慢请求仍在途时，调用真实 setActiveTab('scripts') 切走标签页：必须立即取消并释放锁
        const tCancel = Date.now();
        main.setActiveTab('scripts');
        const firstRes = await firstPromise;
        assert.equal(firstRes.status, 'cancelled', 'setActiveTab 切走必须立即唤醒 Promise.race 并返回 cancelled');
        assert.ok(Date.now() - tCancel < 2000, '切页取消不得被 20s 慢请求阻塞');
        assert.equal(main.boardMigrationState.running, false);
        assert.equal(host.storage.getItem(ASSET_BOARD_LOCK_KEY) ?? null, null, '切页取消必须立即释放互斥锁');

        // 旧 20s 请求仍在后台悬停时，立即重新触发迁移：绝不能返回旧取消 Promise 而被吞掉
        const secondRes = await main.gwCall('organize', 'runAssetBoardOneTimeMigration', {trigger: 'retry'});
        assert.equal(secondRes.status, 'done', '立即重跑必须进入新一轮并成功迁移');
        assert.deepEqual(JSON.parse(host.storage.getItem(ASSET_BOARD_KEY) || '{}').customBoards, []);
        await wait(20);
    } finally {
        if (firstSlowTimer) clearTimeout(firstSlowTimer);
        cleanupHost();
        dropTree(tree);
    }
});

test('QIN-699 M3：多段同名相对路径（foo/output）零登记写请求、落 RELATIVE_PATH 终态并保留原看板', async () => {
    const net = createMigrationFetch({role: 'admin'});
    const host = installHost({
        embedded: false,
        boards: {
            order: ['registry', 'library_rel'],
            hidden: [],
            customBoards: [{id: 'library_rel', name: '多段相对库', preset: 'all', sources: [{id: 'src_rel', name: 'foo/output', path: 'foo/output'}]}],
        },
        fetchImpl: net.fetchImpl,
    });
    const cleanupHost = patchDocId(host.document);
    const tree = makeProductTree();
    try {
        const main = await loadProduct(tree);
        main.openDeferredDomainGate();
        const res = await main.gwCall('organize', 'runAssetBoardOneTimeMigration', {trigger: 'boot'});

        const writePosts = net.requests.filter(r => r.method === 'POST');
        assert.deepEqual(writePosts, [], '多段相对路径不得产生任何登记/写请求（零写）');
        assert.equal(res.status, 'partial', '多段相对路径迁移应停在 partial');

        const persisted = JSON.parse(host.storage.getItem(ASSET_BOARD_KEY) || '{}');
        assert.equal(persisted.customBoards.length, 1, '多段相对路径必须保留原看板定义');
        assert.equal(persisted.migration?.blockedBoards?.[0]?.code, 'RELATIVE_PATH', '多段相对路径必须落 RELATIVE_PATH 终态');
        assert.equal(persisted.migration?.blockedBoards?.[0]?.path, 'foo/output');
    } finally {
        cleanupHost();
        dropTree(tree);
    }
});

test('QIN-699 M3/审核建议：盘符根下单段相对名（含正则元字符 out+put）走切片比较、允许迁移', async () => {
    const net = createMigrationFetch({
        role: 'admin',
        existingExtras: [{id: 'src_meta', name: 'out+put', path: 'D:\\out+put'}],
    });
    const host = installHost({
        embedded: false,
        boards: {
            order: ['registry', 'library_meta'],
            hidden: [],
            customBoards: [{id: 'library_meta', name: '元字符目录库', preset: 'all', sources: [{id: 'src_meta', name: 'out+put', path: 'out+put'}]}],
        },
        fetchImpl: net.fetchImpl,
    });
    const cleanupHost = patchDocId(host.document);
    const tree = makeProductTree();
    try {
        const main = await loadProduct(tree);
        main.openDeferredDomainGate();
        const res = await main.gwCall('organize', 'runAssetBoardOneTimeMigration', {trigger: 'boot'});

        const persisted = JSON.parse(host.storage.getItem(ASSET_BOARD_KEY) || '{}');
        assert.equal(res.status, 'done', '盘符根下含元字符的单段相对名应在整段匹配下迁移成功');
        assert.deepEqual(persisted.customBoards, [], '迁移成功应将看板定义清空');
    } finally {
        cleanupHost();
        dropTree(tree);
    }
});

test('QIN-699 M2：AUTH_REQUIRED（401，可续跑）与 UNKNOWN（其它 4xx，终态）分类', async () => {
    // 子阶段 A：401 → AUTH_REQUIRED・保持 pending・保留看板
    const authNet = createMigrationFetch({
        role: 'admin',
        onPostRoot: async () => jsonResponse({detail: {code: 'UNAUTHORIZED', message: '登录已失效，请重新登录后重试'}}, 401),
    });
    const hostA = installHost({
        embedded: false,
        boards: {
            order: ['registry', 'library_auth'],
            hidden: [],
            customBoards: [{id: 'library_auth', name: '401 库', preset: 'all', sources: [{id: 'src_auth', name: '认证目录', path: 'D:\\Assets\\AuthOnly'}]}],
        },
        fetchImpl: authNet.fetchImpl,
    });
    const cleanupA = patchDocId(hostA.document);
    const treeA = makeProductTree();
    try {
        const mainA = await loadProduct(treeA);
        mainA.openDeferredDomainGate();
        const resA = await mainA.gwCall('organize', 'runAssetBoardOneTimeMigration', {trigger: 'boot'});
        assert.equal(resA.status, 'partial', '401 应停在 partial 且不删看板');
        const authPersisted = JSON.parse(hostA.storage.getItem(ASSET_BOARD_KEY) || '{}');
        assert.equal(authPersisted.customBoards.length, 1, '401 失败必须保留原看板定义');
        assert.equal(authPersisted.migration?.blockedBoards?.[0]?.code, 'AUTH_REQUIRED', '401 应归类为 AUTH_REQUIRED（可续跑）');
    } finally {
        cleanupA();
        dropTree(treeA);
    }

    // 子阶段 B：422 + 未知 code → UNKNOWN 终态
    const unknownNet = createMigrationFetch({
        role: 'admin',
        onPostRoot: async () => jsonResponse({detail: {code: 'WEIRD_CODE', message: 'Something weird happened'}}, 422),
    });
    const hostB = installHost({
        embedded: false,
        boards: {
            order: ['registry', 'library_unknown'],
            hidden: [],
            customBoards: [{id: 'library_unknown', name: '未知错误库', preset: 'all', sources: [{id: 'src_unknown', name: '未知目录', path: 'D:\\Assets\\UnknownFail'}]}],
        },
        fetchImpl: unknownNet.fetchImpl,
    });
    const cleanupB = patchDocId(hostB.document);
    const treeB = makeProductTree();
    try {
        const mainB = await loadProduct(treeB);
        mainB.openDeferredDomainGate();
        const resB = await mainB.gwCall('organize', 'runAssetBoardOneTimeMigration', {trigger: 'boot'});
        assert.equal(resB.status, 'partial', '422 应停在 partial 且不删看板');
        const unknownPersisted = JSON.parse(hostB.storage.getItem(ASSET_BOARD_KEY) || '{}');
        assert.equal(unknownPersisted.customBoards.length, 1, '422 失败必须保留原看板定义');
        assert.equal(unknownPersisted.migration?.blockedBoards?.[0]?.code, 'UNKNOWN', '422 未知 code 应归类为 UNKNOWN 终态');
        assert.match(unknownPersisted.migration?.blockedBoards?.[0]?.reason || '', /Something weird happened/);
    } finally {
        cleanupB();
        dropTree(treeB);
    }
});

test('QIN-699 M1/C1-3 负向：USER_CANCELLED 与纯路径场景渲染不含「请联系管理员授权」，取消场景汇总句归「需要你处理」', async () => {
    // 经迁移落盘的持久 meta（organize.js 迁移/处置写 → migration.blockedBoards）直接驱动渲染路径：
    // boardMigrationNoticeModel 只读持久 meta，customBoards 留空使迁移冷读 noop、不覆写种子状态。
    const seedNotice = async (code, reason) => {
        const net = createMigrationFetch({role: 'admin'});
        const host = installHost({
            embedded: false,
            boards: {
                order: ['registry'],
                hidden: [],
                customBoards: [],
                migration: {
                    status: 'partial',
                    blockedBoards: [{boardId: 'library_x', boardName: '待处理库', path: 'D:\\Team\\Secret', reason, code, sourceId: 'src_x'}],
                    updatedAt: new Date().toISOString(),
                },
            },
            fetchImpl: net.fetchImpl,
        });
        const cleanupHost = patchDocId(host.document);
        const tree = makeProductTree();
        try {
            await loadProduct(tree);
            await bootProduct(host.document);
            await waitFor(() => Boolean(host.document.querySelector('[data-board-migration-notice]')));
            const body = host.document.querySelector('.board-migration-notice-body')?.textContent || '';
            const persisted = JSON.parse(host.storage.getItem(ASSET_BOARD_KEY) || '{}');
            return {body, persisted};
        } finally {
            cleanupHost();
            dropTree(tree);
        }
    };

    // 场景 A：纯 USER_CANCELLED（来源：organize.js 取消恢复授权 → code=USER_CANCELLED 持久化）
    const cancelled = await seedNotice('USER_CANCELLED', '你已取消了恢复该目录的授权操作，可重试或选择不再迁移');
    assert.match(cancelled.body, /你已取消了恢复该目录的授权操作/, 'USER_CANCELLED 明细文案应渲染');
    assert.match(cancelled.body, /需要你处理/, 'USER_CANCELLED 汇总句应归「需要你处理」类');
    assert.doesNotMatch(cancelled.body, /请联系管理员授权/, 'USER_CANCELLED 场景渲染结果禁用授权字样');
    assert.equal(cancelled.persisted.migration?.blockedBoards?.[0]?.code, 'USER_CANCELLED', '冷读 noop 不得改写持久 blockedBoards');

    // 场景 B：纯路径类 RELATIVE_PATH
    const rel = await seedNotice('RELATIVE_PATH', '旧版来源记录的是相对路径「foo/output」，无法定位磁盘位置');
    assert.match(rel.body, /以下旧版来源缺少可直接使用的目录/, '纯路径场景应渲染路径类汇总句');
    assert.doesNotMatch(rel.body, /请联系管理员授权/, '纯路径场景渲染结果禁用授权字样');
});
