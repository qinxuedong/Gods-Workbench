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
 * QIN-806（#1164）：素材删除原地增量移除、409 自动重试、0ms 即时响应、
 * 3000ms 短提示自动收回与仅选中态显示删除按钮。
 *
 * 通过 createAssetViewHost 真实导入 `web/js/modules/asset-manager.js` 与
 * `web/js/modules/asset-manager/recycle.js` 在真实 DOM 宿主中验证运行行为。
 */

import test, { after, before } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

import { createAssetViewHost, wait } from './qin-602-asset-view-harness.mjs';

const REAL_SET_INTERVAL = globalThis.setInterval;
const REAL_SET_TIMEOUT = globalThis.setTimeout;
const ACTIVE_INTERVALS = new Set();
const PREV_CSS = globalThis.CSS;

before(() => {
    if (!globalThis.CSS) {
        globalThis.CSS = { escape: value => String(value ?? '').replace(/([^\w-])/g, '\\$1') };
    }
    globalThis.setInterval = (...args) => {
        const handle = REAL_SET_INTERVAL(...args);
        handle?.unref?.();
        ACTIVE_INTERVALS.add(handle);
        return handle;
    };
    globalThis.setTimeout = (fn, delay, ...rest) => {
        const handle = REAL_SET_TIMEOUT(fn, delay, ...rest);
        if (Number(delay) >= 5000) handle?.unref?.();
        return handle;
    };
});

after(() => {
    for (const handle of ACTIVE_INTERVALS) clearInterval(handle);
    ACTIVE_INTERVALS.clear();
    globalThis.setInterval = REAL_SET_INTERVAL;
    globalThis.setTimeout = REAL_SET_TIMEOUT;
    if (PREV_CSS === undefined) delete globalThis.CSS;
    else globalThis.CSS = PREV_CSS;
});

function jsonRes(data, status = 200) {
    return {
        status,
        ok: status >= 200 && status < 300,
        headers: { get: key => (String(key).toLowerCase() === 'content-type' ? 'application/json' : null) },
        json: async () => data,
        text: async () => JSON.stringify(data),
    };
}

function makeAsset(id, name, extra = {}) {
    return {
        id,
        name,
        kind: 'image',
        category: 'image',
        size: 2048,
        created_at: '2026-12-26T10:00:00Z',
        modified_at: '2026-12-26T10:00:00Z',
        storage_root_id: 'local',
        storage_root_name: '本地素材',
        storage_root_path: '<本地素材库路径>',
        relative_path: `${name}`,
        tags: [],
        ...extra,
    };
}

async function bootRecycleHarness(options = {}) {
    const assets = (options.assets || [
        makeAsset('ast_1', 'shot_01.png'),
        makeAsset('ast_2', 'shot_02.png'),
        makeAsset('ast_3', 'shot_03.png'),
    ]).map(item => ({ ...item }));

    let revision = options.initialRevision ?? 10;
    const counters = {
        getAssets: 0,
        getFacets: 0,
        getStatus: 0,
        getAsset: 0,
        getStorageSettings: 0,
        deletes: [],
    };

    const host = await createAssetViewHost({
        tab: null,
        fetchImpl: async (url, init = {}) => {
            const method = String(init?.method || 'GET').toUpperCase();
            const href = String(url || '');
            if (href.startsWith('/api/storage-settings') || href.startsWith('/api/storage/settings') || href.startsWith('/api/settings/storage')) {
                counters.getStorageSettings += 1;
                if (options.storageSettingsDelayMs) {
                    await wait(options.storageSettingsDelayMs);
                }
                return jsonRes({
                    revision: 3,
                    dirs: { trash: '<本地回收站路径>', local: '<本地素材库路径>' },
                    local_library_read_only: {},
                });
            }
            if (href.startsWith('/api/asset-registry/status')) {
                counters.getStatus += 1;
                if (typeof options.onGetStatus === 'function') {
                    return options.onGetStatus({ revision, counters });
                }
                return jsonRes({
                    ready: true,
                    backend: 'sqlite',
                    revision,
                    jobs: [],
                    overview: { total: assets.length, total_assets: assets.length },
                });
            }
            if (href.startsWith('/api/asset-registry/facets')) {
                counters.getFacets += 1;
                return jsonRes({
                    kinds: [{ name: 'image', count: assets.length }],
                    categories: [{ name: 'image', count: assets.length }],
                    roots: [{ id: 'local', name: '本地素材', count: assets.length }],
                    tags: [],
                    collections: [],
                });
            }
            if (method === 'DELETE' && href.startsWith('/api/asset-registry/assets/')) {
                const assetId = decodeURIComponent(href.split('/api/asset-registry/assets/')[1].split('?')[0]);
                const body = init?.body ? JSON.parse(init.body) : {};
                counters.deletes.push({ assetId, expectedVersion: body.expected_version, headers: init?.headers || {} });
                if (options.deleteDelayMs) {
                    await wait(options.deleteDelayMs);
                }
                if (typeof options.onDelete === 'function') {
                    return options.onDelete({ assetId, body, revision, counters, setRevision: v => { revision = v; } });
                }
                revision += 1;
                return jsonRes({
                    deleted: true,
                    asset_id: assetId,
                    revision,
                    recycled: { entry_id: `rcy_${revision}`, asset_id: assetId, removed_previews: 2 },
                });
            }
            if (method === 'GET' && /^\/api\/asset-registry\/assets\/[^?]+/.test(href) && !href.includes('/provenance')) {
                counters.getAsset += 1;
                const assetId = decodeURIComponent(href.split('/api/asset-registry/assets/')[1].split('?')[0]);
                if (typeof options.onGetAsset === 'function') {
                    return options.onGetAsset({ assetId, revision, counters });
                }
                const found = assets.find(item => item.id === assetId);
                if (!found) {
                    return jsonRes({ detail: { code: 'ASSET_NOT_FOUND', message: '素材不存在' } }, 404);
                }
                return jsonRes({ asset: found, data_status: 'ok' });
            }
            if (href.startsWith('/api/asset-registry/assets')) {
                counters.getAssets += 1;
                return jsonRes({
                    items: assets,
                    total: assets.length,
                    total_known: true,
                    has_more: Boolean(options.hasMore),
                    revision,
                });
            }
            return jsonRes({});
        },
    });

    const origGetById = host.document.getElementById.bind(host.document);
    host.document.getElementById = (id) => {
        if (id === 'registryRecycleOverlay' || id === 'registryRecyclerSetupOverlay' || id === 'registryRecycleBinOverlay' || id === 'registryRecycleDontAsk') {
            return host.document.querySelector(`#${id}`);
        }
        return origGetById(id);
    };
    globalThis.localStorage.setItem('gw_recycler_setup_done', 'true');
    if (options.dontAsk) {
        globalThis.localStorage.setItem('gw_asset_registry_recycle_skip_confirm_v1', 'true');
    } else {
        globalThis.localStorage.removeItem('gw_asset_registry_recycle_skip_confirm_v1');
    }

    const manager = host.main;
    const recycle = await import(pathToFileURL(path.join(host.tree, 'web/js/modules/asset-manager/recycle.js')).href);
    const { GW_DEFERRED } = await import(pathToFileURL(path.join(host.tree, 'web/js/modules/asset-manager/state.js')).href);

    // 初始化本地缓存与 DOM 卡片列表
    manager.setRegistryAssets(assets.map(item => ({ ...item })));
    manager.setRegistryTotal(assets.length);
    manager.setRegistryTotalKnown(true);
    manager.setRegistryStatus({
        ready: true,
        backend: 'sqlite',
        revision,
        jobs: [],
        overview: { total: assets.length, total_assets: assets.length },
    });
    manager.registryFacets.kinds.splice(0, manager.registryFacets.kinds.length, { name: 'image', count: assets.length });
    manager.registryFacets.categories.splice(0, manager.registryFacets.categories.length, { name: 'image', count: assets.length });
    manager.registryFacets.roots.splice(0, manager.registryFacets.roots.length, { id: 'local', name: '本地素材', count: assets.length });

    if (options.prewarmSettings !== false) {
        manager.storageSettingsState.revision = 3;
        manager.storageSettingsState.dirs = { trash: '<本地回收站路径>', local: '<本地素材库路径>' };
    } else {
        manager.storageSettingsState.revision = null;
        manager.storageSettingsState.dirs = {};
    }

    manager.root.innerHTML = '';
    const scrollRoot = host.document.createElement('div');
    scrollRoot.className = 'registry-assets-scroll';
    scrollRoot.scrollTop = options.initialScrollTop ?? 420;
    const grid = host.document.createElement('div');
    grid.className = 'asset-grid registry-grid';
    for (const item of assets) {
        const card = host.document.createElement('article');
        card.className = 'asset-card registry-card';
        card.dataset.registryCard = item.id;
        const btn = host.document.createElement('button');
        btn.type = 'button';
        btn.className = 'registry-card-recycle';
        btn.dataset.registryRecycle = item.id;
        card.appendChild(btn);
        grid.appendChild(card);
    }
    scrollRoot.appendChild(grid);
    manager.root.appendChild(scrollRoot);

    counters.getAssets = 0;
    counters.getFacets = 0;
    counters.getStatus = 0;
    counters.getAsset = 0;
    counters.getStorageSettings = 0;
    counters.deletes.length = 0;

    return {
        host,
        manager,
        recycle,
        GW_DEFERRED,
        counters,
        scrollRoot,
        cleanup() {
            GW_DEFERRED.recycle?.invalidateRecycleOperations?.();
            host.dispose();
        },
    };
}

test('AC1 & AC3: 连续删除原地增量移除、推进 revision、零全量刷新、不跳滚动条且 3000ms 短提示自动收回', async () => {
    const ctx = await bootRecycleHarness({ initialRevision: 10, initialScrollTop: 420 });
    try {
        await ctx.GW_DEFERRED.recycle.openRegistryRecycleDialog('ast_1');
        assert.ok(ctx.host.document.getElementById('registryRecycleOverlay'), '应立即打开确认弹窗');
        await ctx.recycle.confirmRegistryRecycle();

        // 弹窗立即关闭
        assert.equal(ctx.host.document.getElementById('registryRecycleOverlay'), null, '删除成功后弹窗应立即自动关闭');
        // 零全量刷新
        assert.equal(ctx.counters.getAssets, 0, '不得触发 refreshRegistryAssets 全量重拉');
        assert.equal(ctx.counters.getFacets, 0, '不得触发 refreshRegistryFacetData 全量重拉');
        // 本地状态与 DOM 原地移除
        assert.deepEqual(ctx.manager.registryAssets.map(v => v.id), ['ast_2', 'ast_3']);
        assert.equal(ctx.manager.registryStatus.revision, 11, '应使用后端返回的 revision 推进本地版本');
        assert.equal(ctx.manager.registryFacets.kinds[0].count, 2, '分面 kinds 计数应同步扣减');
        assert.equal(ctx.manager.registryFacets.roots[0].count, 2, '分面 roots 计数应同步扣减');
        assert.equal(ctx.scrollRoot.scrollTop, 420, '原地移除不得重置滚动位置');
        assert.equal(ctx.manager.root.querySelectorAll('[data-registry-card]').length, 2, 'DOM 仅原地移除对应卡片');

        // 连续删第二张直接携带推进后的 revision=11
        await ctx.GW_DEFERRED.recycle.openRegistryRecycleDialog('ast_2');
        await ctx.recycle.confirmRegistryRecycle();
        assert.equal(ctx.counters.deletes.length, 2);
        assert.equal(ctx.counters.deletes[1].expectedVersion, 11, '第二删应直接携带最新 revision，避免撞 409');
        assert.equal(ctx.manager.registryStatus.revision, 12);
        assert.equal(ctx.counters.getAssets, 0, '连续删除仍零全量重拉');

        // 短 Toast 存在且在 3500ms（> 3000ms）后自动收回
        assert.ok(ctx.host.document.querySelector('[data-asset-notice]'), '应弹出成功短 Toast');
        await wait(3500);
        assert.equal(ctx.host.document.querySelector('[data-asset-notice]'), null, '短 Toast 应在 3000ms 阈值后自动收回');
    } finally {
        ctx.cleanup();
    }
});

test('AC2: 首次 409 VERSION_CONFLICT 自动轻读最新 revision 重试 1 次成功', async () => {
    let attempt = 0;
    const ctx = await bootRecycleHarness({
        initialRevision: 10,
        onDelete: ({ assetId, body, setRevision }) => {
            attempt += 1;
            if (attempt === 1) {
                setRevision(15);
                return jsonRes({ detail: { code: 'VERSION_CONFLICT', message: '版本已过期' } }, 409);
            }
            assert.equal(body.expected_version, 15, '重试 DELETE 必须携带最新 revision=15');
            setRevision(16);
            return jsonRes({ deleted: true, asset_id: assetId, revision: 16, recycled: { entry_id: 'rcy_16', asset_id: assetId, removed_previews: 0 } });
        },
    });
    try {
        await ctx.GW_DEFERRED.recycle.openRegistryRecycleDialog('ast_1');
        await ctx.recycle.confirmRegistryRecycle();

        assert.equal(ctx.counters.deletes.length, 2, '409 后应自动重试 1 次 DELETE');
        assert.equal(ctx.counters.getStatus, 1, '应仅发起 1 次轻量 status 读取');
        assert.equal(ctx.counters.getAsset, 1, '应仅发起 1 次轻量单资产读取');
        assert.equal(ctx.counters.getAssets, 0, '409 自愈不得触发全量列表重拉');
        assert.equal(ctx.host.document.getElementById('registryRecycleOverlay'), null, '重试成功后应自动关闭弹窗');
        assert.equal(ctx.manager.registryStatus.revision, 16);
        assert.deepEqual(ctx.manager.registryAssets.map(v => v.id), ['ast_2', 'ast_3']);
    } finally {
        ctx.cleanup();
    }
});

test('AC2: 409 轻读 Promise.allSettled — asset 404 时即便 status 失败仍走幽灵移除', async () => {
    const ctx = await bootRecycleHarness({
        initialRevision: 10,
        onDelete: () => jsonRes({ detail: { code: 'VERSION_CONFLICT', message: '版本已过期' } }, 409),
        onGetStatus: () => jsonRes({ detail: { code: 'INTERNAL_ERROR', message: 'status 瞬时失败' } }, 500),
        onGetAsset: () => jsonRes({ detail: { code: 'ASSET_NOT_FOUND', message: '不存在' } }, 404),
    });
    try {
        await ctx.GW_DEFERRED.recycle.openRegistryRecycleDialog('ast_1');
        await ctx.recycle.confirmRegistryRecycle();

        assert.equal(ctx.counters.deletes.length, 1, '确认 404 后不应再次发 DELETE');
        assert.equal(ctx.host.document.getElementById('registryRecycleOverlay'), null, '404 幽灵移除应自动关闭弹窗');
        assert.deepEqual(ctx.manager.registryAssets.map(v => v.id), ['ast_2', 'ast_3'], '幽灵卡片应原地移除');
        assert.ok(ctx.host.document.querySelector('[data-asset-notice]'), '应弹出已同步移除短提示');
    } finally {
        ctx.cleanup();
    }
});

test('AC2: 409 轻读 status 缺失有效 revision 或 403 只读失败时必须报错回滚、保留原卡片', async () => {
    const ctx1 = await bootRecycleHarness({
        initialRevision: 10,
        onDelete: () => jsonRes({ detail: { code: 'VERSION_CONFLICT', message: '版本已过期' } }, 409),
        onGetStatus: () => jsonRes({ ready: true, revision: null }, 200),
    });
    try {
        await ctx1.GW_DEFERRED.recycle.openRegistryRecycleDialog('ast_1');
        await assert.rejects(() => ctx1.recycle.confirmRegistryRecycle());
        assert.equal(ctx1.counters.deletes.length, 1, '无有效正整数 revision 时绝不得重发 DELETE');
        assert.equal(ctx1.manager.registryAssets.length, 3, '失败时不得移除原卡片');
        assert.equal(ctx1.manager.isRegistryAssetDeleting('ast_1'), false, '失败后必须释放防连点锁');
        const card1 = ctx1.manager.root.querySelector('[data-registry-card="ast_1"]');
        assert.equal(card1.classList.contains('is-deleting'), false, '失败后必须移除 .is-deleting 置灰态');
        assert.ok(ctx1.host.document.getElementById('registryRecycleOverlay'), '失败时应保留弹窗展示明确错误');
    } finally {
        ctx1.cleanup();
    }

    const ctx2 = await bootRecycleHarness({
        initialRevision: 10,
        onDelete: () => jsonRes({ detail: { code: 'SOURCE_READ_ONLY', message: '素材来源为只读，不能移入回收站' } }, 403),
    });
    try {
        await ctx2.GW_DEFERRED.recycle.openRegistryRecycleDialog('ast_1');
        await assert.rejects(() => ctx2.recycle.confirmRegistryRecycle(), /只读/);
        assert.equal(ctx2.manager.registryAssets.length, 3, '403 失败不得移除原卡片');
        assert.equal(ctx2.manager.isRegistryAssetDeleting('ast_1'), false);
    } finally {
        ctx2.cleanup();
    }
});

test('AC4: 慢请求 2000ms 下 0ms 弹出确认框、连点仅发 1 次 DELETE 且跨重绘保持 .is-deleting', async () => {
    const ctx = await bootRecycleHarness({
        prewarmSettings: false,
        storageSettingsDelayMs: 2000,
        deleteDelayMs: 2000,
    });
    try {
        const t0 = Date.now();
        await ctx.GW_DEFERRED.recycle.openRegistryRecycleDialog('ast_1');
        const elapsed = Date.now() - t0;
        assert.ok(elapsed < 100, `点击删除应 <100ms 即时弹窗，实测 ${elapsed}ms`);
        assert.ok(ctx.host.document.getElementById('registryRecycleOverlay'), '确认框应立即渲染');

        // 连点 3 次确认，仅允许发出 1 次 DELETE
        const p1 = ctx.recycle.confirmRegistryRecycle();
        const p2 = ctx.recycle.confirmRegistryRecycle();
        const p3 = ctx.GW_DEFERRED.recycle.openRegistryRecycleDialog('ast_1');
        assert.equal(ctx.manager.isRegistryAssetDeleting('ast_1'), true, '删除中应立即加锁');
        const card = ctx.manager.root.querySelector('[data-registry-card="ast_1"]');
        assert.equal(card.classList.contains('is-deleting'), true, '删除中卡片应立即置灰 .is-deleting');
        const btn = card.querySelector('[data-registry-recycle]');
        assert.equal(btn.disabled, true, '删除中卡片按钮应禁用防连点');
        // 跨重绘保态：模拟慢删期间重绘卡片/列表行，仍须保持 is-deleting 与 disabled
        const rerenderedHtml = ctx.manager.renderRegistryAssetSections(ctx.manager.registryAssets, null);
        assert.match(rerenderedHtml, /is-deleting/, '慢删期间重绘卡片应保留 .is-deleting');
        assert.match(rerenderedHtml, /data-registry-recycle="ast_1"[^>]*disabled/, '慢删期间重绘按钮应保持 disabled');

        await Promise.all([p1, p2, p3]);
        assert.equal(ctx.counters.deletes.length, 1, '慢请求期间连点多次仅可发出 1 次 DELETE');
        assert.equal(ctx.manager.isRegistryAssetDeleting('ast_1'), false, '删除完成后应释放锁');
    } finally {
        ctx.cleanup();
    }
});

test('取消 / 切目录代际作废：在途删除被 invalidateRecycleOperations 取消后不得污染新状态', async () => {
    const ctx = await bootRecycleHarness({ deleteDelayMs: 120 });
    try {
        await ctx.GW_DEFERRED.recycle.openRegistryRecycleDialog('ast_1');
        const pending = ctx.recycle.confirmRegistryRecycle();
        assert.equal(ctx.manager.isRegistryAssetDeleting('ast_1'), true);
        // 模拟切目录触发代际作废
        ctx.GW_DEFERRED.recycle.invalidateRecycleOperations();
        assert.equal(ctx.manager.isRegistryAssetDeleting('ast_1'), false, '代际作废应立即清理 deletingAssetIds');
        await pending.catch(() => {});
        assert.equal(ctx.manager.registryAssets.length, 3, '旧代际返回不得移除当前列表资产');
    } finally {
        ctx.cleanup();
    }
});

test('AC5: 网格卡片与列表视图均移除悬浮弹出规则，改为仅选中态与 :focus-visible 显示并适配双主题', () => {
    const managerCss = readFileSync(new URL('../../web/css/pages/asset-manager.css', import.meta.url), 'utf8');
    const vaultCss = readFileSync(new URL('../../web/css/pages/asset-vault.css', import.meta.url), 'utf8');

    assert.doesNotMatch(managerCss, /\.registry-card:hover\s*>\s*\.registry-card-recycle/, '网格卡片不得在 :hover 悬浮时弹出删除按钮');
    assert.doesNotMatch(managerCss, /\.registry-list-row:hover\s+\.registry-list-recycle/, '列表视图不得在 :hover 悬浮时弹出删除按钮');
    assert.match(managerCss, /\.registry-card:is\(\.active,\s*\.selected\)\s*>\s*\.registry-card-recycle\s*\{[^}]*opacity:\s*1/, '网格卡片应在选中态显示删除按钮');
    assert.match(managerCss, /\.registry-list-row:is\(\.active,\s*\.selected\)\s+\.registry-list-recycle\s*\{[^}]*opacity:\s*1/, '列表行应在选中态显示删除按钮');
    assert.match(managerCss, /\.registry-card-recycle:focus-visible\s*\{[^}]*opacity:\s*1/, '键盘焦点应可显示网格删除按钮');
    assert.match(managerCss, /\.registry-list-path\s+\.registry-list-recycle:focus-visible\s*\{[^}]*opacity:\s*1/, '键盘焦点应可显示列表删除按钮');
    assert.match(managerCss, /\.registry-card\.is-deleting\s*\{/, '暗色主题应包含 .registry-card.is-deleting 样式');
    assert.match(managerCss, /\.registry-list-row\.is-deleting\s*\{/, '暗色主题应包含 .registry-list-row.is-deleting 样式');
    assert.match(vaultCss, /html\[data-theme="light"\]\s+body\s+\.registry-card\.is-deleting/, '亮色主题应适配 .registry-card.is-deleting 样式');
});
