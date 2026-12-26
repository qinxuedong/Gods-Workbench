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
 * 3000ms 短提示自动收回、跨素材并发锁隔离、后台设置补拉与仅选中态显示删除按钮。
 *
 * 通过 createAssetViewHost 真实导入 `web/js/modules/asset-manager.js` 与
 * `web/js/modules/asset-manager/recycle.js`，并以真实 CSS 层叠计算验证 AC5。
 */

import test, { after, before } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

import { createAssetViewHost, wait } from './qin-602-asset-view-harness.mjs';

const REAL_SET_INTERVAL = globalThis.setInterval;
const REAL_SET_TIMEOUT = globalThis.setTimeout;
const REAL_CLEAR_INTERVAL = globalThis.clearInterval;
const REAL_CLEAR_TIMEOUT = globalThis.clearTimeout;
const TRACKED_INTERVALS = new Set();
const TRACKED_TIMEOUTS = new Set();
const PREV_CSS = globalThis.CSS;

function installTimerTracking() {
    globalThis.setInterval = (...args) => {
        const handle = REAL_SET_INTERVAL(...args);
        handle?.unref?.();
        TRACKED_INTERVALS.add(handle);
        return handle;
    };
    globalThis.setTimeout = (fn, delay, ...rest) => {
        const wrapped = (...cbArgs) => {
            TRACKED_TIMEOUTS.delete(handle);
            return fn(...cbArgs);
        };
        const handle = REAL_SET_TIMEOUT(wrapped, delay, ...rest);
        if (Number(delay) >= 5000) handle?.unref?.();
        TRACKED_TIMEOUTS.add(handle);
        return handle;
    };
    globalThis.clearInterval = (handle) => {
        TRACKED_INTERVALS.delete(handle);
        return REAL_CLEAR_INTERVAL(handle);
    };
    globalThis.clearTimeout = (handle) => {
        TRACKED_TIMEOUTS.delete(handle);
        return REAL_CLEAR_TIMEOUT(handle);
    };
}

function drainTrackedTimers() {
    for (const handle of [...TRACKED_INTERVALS]) {
        REAL_CLEAR_INTERVAL(handle);
        TRACKED_INTERVALS.delete(handle);
    }
    for (const handle of [...TRACKED_TIMEOUTS]) {
        REAL_CLEAR_TIMEOUT(handle);
        TRACKED_TIMEOUTS.delete(handle);
    }
}

before(() => {
    if (!globalThis.CSS) {
        globalThis.CSS = { escape: value => String(value ?? '').replace(/([^\w-])/g, '\\$1') };
    }
    installTimerTracking();
});

after(() => {
    drainTrackedTimers();
    globalThis.setInterval = REAL_SET_INTERVAL;
    globalThis.setTimeout = REAL_SET_TIMEOUT;
    globalThis.clearInterval = REAL_CLEAR_INTERVAL;
    globalThis.clearTimeout = REAL_CLEAR_TIMEOUT;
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

function makeAbortError() {
    const err = new Error('The operation was aborted.');
    err.name = 'AbortError';
    return err;
}

function delayWithSignal(ms, signal) {
    return new Promise((resolve, reject) => {
        if (!ms) {
            if (signal?.aborted) { reject(makeAbortError()); return; }
            resolve();
            return;
        }
        if (signal?.aborted) { reject(makeAbortError()); return; }
        const timer = REAL_SET_TIMEOUT(() => {
            signal?.removeEventListener?.('abort', onAbort);
            resolve();
        }, ms);
        const onAbort = () => {
            REAL_CLEAR_TIMEOUT(timer);
            reject(makeAbortError());
        };
        signal?.addEventListener?.('abort', onAbort, { once: true });
    });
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
        aborts: [],
    };

    const host = await createAssetViewHost({
        tab: null,
        fetchImpl: async (url, init = {}) => {
            const method = String(init?.method || 'GET').toUpperCase();
            const href = String(url || '');
            const signal = init?.signal;
            if (href.startsWith('/api/storage-settings') || href.startsWith('/api/storage/settings') || href.startsWith('/api/settings/storage')) {
                counters.getStorageSettings += 1;
                if (options.storageSettingsDelayMs) {
                    await delayWithSignal(options.storageSettingsDelayMs, signal);
                }
                return jsonRes({
                    revision: options.serverSettingsRevision ?? 42,
                    dirs: { trash: options.serverTrashDir ?? '<自定义回收站目录>', local: '<本地素材库路径>' },
                    local_library_read_only: {},
                });
            }
            if (href.startsWith('/api/asset-registry/status')) {
                counters.getStatus += 1;
                if (typeof options.onGetStatus === 'function') {
                    return options.onGetStatus({ revision, counters, signal });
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
                const onAbort = () => counters.aborts.push(assetId);
                signal?.addEventListener?.('abort', onAbort, { once: true });
                try {
                    const perAssetDelay = typeof options.deleteDelayMs === 'function'
                        ? options.deleteDelayMs(assetId)
                        : Number(options.deleteDelayMs || 0);
                    if (perAssetDelay) {
                        await delayWithSignal(perAssetDelay, signal);
                    }
                    if (typeof options.onDelete === 'function') {
                        return await options.onDelete({ assetId, body, revision, counters, signal, setRevision: v => { revision = v; } });
                    }
                    revision += 1;
                    return jsonRes({
                        deleted: true,
                        asset_id: assetId,
                        revision,
                        recycled: { entry_id: `rcy_${revision}`, asset_id: assetId, removed_previews: 2 },
                    });
                } finally {
                    signal?.removeEventListener?.('abort', onAbort);
                }
            }
            if (method === 'GET' && /^\/api\/asset-registry\/assets\/[^?]+/.test(href) && !href.includes('/provenance')) {
                counters.getAsset += 1;
                const assetId = decodeURIComponent(href.split('/api/asset-registry/assets/')[1].split('?')[0]);
                if (typeof options.onGetAsset === 'function') {
                    return options.onGetAsset({ assetId, revision, counters, signal });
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

    const manager = host.main;
    const recycle = await import(pathToFileURL(path.join(host.tree, 'web/js/modules/asset-manager/recycle.js')).href);
    const { GW_DEFERRED } = await import(pathToFileURL(path.join(host.tree, 'web/js/modules/asset-manager/state.js')).href);

    globalThis.localStorage.setItem(manager.ASSET_REGISTRY_RECYCLE_SETUP_KEY, 'true');
    if (options.dontAsk) {
        globalThis.localStorage.setItem(manager.ASSET_REGISTRY_RECYCLE_CONFIRM_KEY, 'true');
    } else {
        globalThis.localStorage.removeItem(manager.ASSET_REGISTRY_RECYCLE_CONFIRM_KEY);
    }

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
    grid.innerHTML = manager.renderRegistryAssetSections(assets, null);
    scrollRoot.appendChild(grid);
    manager.root.appendChild(scrollRoot);

    counters.getAssets = 0;
    counters.getFacets = 0;
    counters.getStatus = 0;
    counters.getAsset = 0;
    counters.getStorageSettings = 0;
    counters.deletes.length = 0;
    counters.aborts.length = 0;

    return {
        host,
        manager,
        recycle,
        GW_DEFERRED,
        counters,
        scrollRoot,
        getRevision: () => revision,
        async cleanup() {
            try {
                GW_DEFERRED.recycle?.invalidateRecycleOperations?.();
            } catch (_) {}
            try {
                host.window?.dispatchEvent?.({ type: 'pagehide' });
            } catch (_) {}
            drainTrackedTimers();
            await new Promise(resolve => REAL_SET_TIMEOUT(resolve, 0));
            drainTrackedTimers();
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

        assert.equal(ctx.host.document.getElementById('registryRecycleOverlay'), null, '删除成功后弹窗应立即自动关闭');
        assert.equal(ctx.counters.getAssets, 0, '不得触发 refreshRegistryAssets 全量重拉');
        assert.equal(ctx.counters.getFacets, 0, '不得触发 refreshRegistryFacetData 全量重拉');
        assert.deepEqual(ctx.manager.registryAssets.map(v => v.id), ['ast_2', 'ast_3']);
        assert.equal(ctx.manager.registryStatus.revision, 11, '应使用后端返回的 revision 推进本地版本');
        assert.equal(ctx.manager.registryFacets.kinds[0].count, 2, '分面 kinds 计数应同步扣减');
        assert.equal(ctx.manager.registryFacets.roots[0].count, 2, '分面 roots 计数应同步扣减');
        assert.equal(ctx.scrollRoot.scrollTop, 420, '原地移除不得重置滚动位置');
        assert.equal(ctx.manager.root.querySelectorAll('[data-registry-card]').length, 2, 'DOM 仅原地移除对应卡片');

        await ctx.GW_DEFERRED.recycle.openRegistryRecycleDialog('ast_2');
        await ctx.recycle.confirmRegistryRecycle();
        assert.equal(ctx.counters.deletes.length, 2);
        assert.equal(ctx.counters.deletes[1].expectedVersion, 11, '第二删应直接携带最新 revision，避免撞 409');
        assert.equal(ctx.manager.registryStatus.revision, 12);
        assert.equal(ctx.counters.getAssets, 0, '连续删除仍零全量重拉');

        assert.ok(ctx.host.document.querySelector('[data-asset-notice]'), '应弹出成功短 Toast');
        await wait(3500);
        assert.equal(ctx.host.document.querySelector('[data-asset-notice]'), null, '短 Toast 应在 3000ms 阈值后自动收回');
    } finally {
        await ctx.cleanup();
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
        await ctx.cleanup();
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
        await ctx.cleanup();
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
        await ctx1.cleanup();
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
        await ctx2.cleanup();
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

        const p1 = ctx.recycle.confirmRegistryRecycle();
        const p2 = ctx.recycle.confirmRegistryRecycle();
        const p3 = ctx.GW_DEFERRED.recycle.openRegistryRecycleDialog('ast_1');
        assert.equal(ctx.manager.isRegistryAssetDeleting('ast_1'), true, '删除中应立即加锁');
        const card = ctx.manager.root.querySelector('[data-registry-card="ast_1"]');
        assert.equal(card.classList.contains('is-deleting'), true, '删除中卡片应立即置灰 .is-deleting');
        const btn = card.querySelector('[data-registry-recycle]');
        assert.equal(btn.disabled, true, '删除中卡片按钮应禁用防连点');

        const rerenderedHtml = ctx.manager.renderRegistryAssetSections(ctx.manager.registryAssets, null);
        assert.match(rerenderedHtml, /is-deleting/, '慢删期间重绘卡片应保留 .is-deleting');
        assert.match(rerenderedHtml, /data-registry-recycle="ast_1"[^>]*disabled/, '慢删期间重绘按钮应保持 disabled');

        await Promise.all([p1, p2, p3]);
        assert.equal(ctx.counters.deletes.length, 1, '慢请求期间连点多次仅可发出 1 次 DELETE');
        assert.equal(ctx.manager.isRegistryAssetDeleting('ast_1'), false, '删除完成后应释放锁');
    } finally {
        await ctx.cleanup();
    }
});

test('AC4: 首次未缓存设置后台补拉途中立即确认删除，补拉返回后仍必须写入 storageSettingsState 缓存', async () => {
    const ctx = await bootRecycleHarness({
        prewarmSettings: false,
        storageSettingsDelayMs: 120,
        deleteDelayMs: 20,
        serverSettingsRevision: 42,
        serverTrashDir: '<自定义回收站目录>',
    });
    try {
        await ctx.GW_DEFERRED.recycle.openRegistryRecycleDialog('ast_1');
        assert.equal(ctx.counters.getStorageSettings, 1, '未缓存时应发起 1 次后台设置补拉');
        await ctx.recycle.confirmRegistryRecycle();
        assert.deepEqual(ctx.manager.registryAssets.map(v => v.id), ['ast_2', 'ast_3']);

        await wait(160);
        assert.equal(ctx.manager.storageSettingsState.revision, 42, '后台补拉返回后必须更新全局 settings revision 缓存');
        assert.equal(ctx.manager.storageSettingsState.dirs.trash, '<自定义回收站目录>', '后台补拉返回后必须写入回收站目录缓存');
    } finally {
        await ctx.cleanup();
    }
});

test('必改1 回归: 「不再提醒」直删模式下两张不同卡片并发慢删不得互相 abort 或死锁', async () => {
    const serverIds = new Set(['ast_1', 'ast_2', 'ast_3']);
    const ctx = await bootRecycleHarness({
        dontAsk: true,
        initialRevision: 10,
        deleteDelayMs: (assetId) => (assetId === 'ast_1' ? 180 : 40),
        onDelete: ({ assetId, revision, setRevision }) => {
            serverIds.delete(assetId);
            const next = revision + 1;
            setRevision(next);
            return jsonRes({
                deleted: true,
                asset_id: assetId,
                revision: next,
                recycled: { entry_id: `rcy_${next}`, asset_id: assetId, removed_previews: 0 },
            });
        },
    });
    try {
        const pA = ctx.GW_DEFERRED.recycle.openRegistryRecycleDialog('ast_1');
        await wait(20);
        const pB = ctx.GW_DEFERRED.recycle.openRegistryRecycleDialog('ast_2');
        await Promise.all([pA, pB]);

        assert.equal(ctx.counters.aborts.length, 0, '不同卡片并发直删不得互相触发 AbortSignal');
        assert.deepEqual([...serverIds], ['ast_3']);
        assert.deepEqual(ctx.manager.registryAssets.map(v => v.id), ['ast_3'], '并发删完两卡后前端列表必须同步移除，不得残留幽灵卡');
        assert.equal(ctx.manager.isRegistryAssetDeleting('ast_1'), false, 'A 的锁必须释放');
        assert.equal(ctx.manager.isRegistryAssetDeleting('ast_2'), false, 'B 的锁必须释放');
        assert.equal(ctx.manager.registryStatus.revision, 12, '本地 revision 必须推进到最新 12');
    } finally {
        await ctx.cleanup();
    }
});

test('必改1 回归: A 删除在途时打开 B 的确认弹窗，A 的成功收敛不得丢失且不得误关 B 弹窗', async () => {
    const ctx = await bootRecycleHarness({
        dontAsk: false,
        initialRevision: 10,
        deleteDelayMs: 140,
    });
    try {
        await ctx.GW_DEFERRED.recycle.openRegistryRecycleDialog('ast_1');
        const pA = ctx.recycle.confirmRegistryRecycle();
        await wait(20);
        await ctx.GW_DEFERRED.recycle.openRegistryRecycleDialog('ast_2');
        assert.ok(ctx.host.document.getElementById('registryRecycleOverlay'), 'B 的确认弹窗应打开');
        await pA;

        assert.deepEqual(ctx.manager.registryAssets.map(v => v.id), ['ast_2', 'ast_3'], 'A 成功后仍必须原地移除');
        assert.equal(ctx.manager.isRegistryAssetDeleting('ast_1'), false, 'A 的锁必须释放');
        assert.equal(ctx.manager.registryStatus.revision, 11, 'A 的 revision 推进不得被丢弃');
        assert.ok(ctx.host.document.getElementById('registryRecycleOverlay'), 'A 完成不得误关 B 当前打开的弹窗');
    } finally {
        await ctx.cleanup();
    }
});

test('取消 / 切目录代际作废：在途删除被 invalidateRecycleOperations 取消后不得污染新状态', async () => {
    const ctx = await bootRecycleHarness({ deleteDelayMs: 120 });
    try {
        await ctx.GW_DEFERRED.recycle.openRegistryRecycleDialog('ast_1');
        const pending = ctx.recycle.confirmRegistryRecycle();
        assert.equal(ctx.manager.isRegistryAssetDeleting('ast_1'), true);
        ctx.GW_DEFERRED.recycle.invalidateRecycleOperations();
        assert.equal(ctx.manager.isRegistryAssetDeleting('ast_1'), false, '代际作废应立即清理 deletingAssetIds');
        await pending.catch(() => {});
        assert.equal(ctx.manager.registryAssets.length, 3, '旧代际返回不得移除当前列表资产');
    } finally {
        await ctx.cleanup();
    }
});

// ---- CSS 层叠/特异性计算引擎（用于真实验证 AC5，而非源码正则） ----
function stripCssComments(css) {
    return css.replace(/\/\*[\s\S]*?\*\//g, '');
}

function parseCssRules(css) {
    const cleaned = stripCssComments(css);
    const rules = [];
    let i = 0;
    let order = 0;
    const parseBlock = (endAt) => {
        while (i < endAt) {
            const braceOpen = cleaned.indexOf('{', i);
            if (braceOpen === -1 || braceOpen >= endAt) break;
            const prelude = cleaned.slice(i, braceOpen).trim();
            let depth = 1;
            let j = braceOpen + 1;
            while (j < cleaned.length && depth > 0) {
                if (cleaned[j] === '{') depth += 1;
                else if (cleaned[j] === '}') depth -= 1;
                j += 1;
            }
            const body = cleaned.slice(braceOpen + 1, j - 1).trim();
            i = j;
            if (!prelude) continue;
            if (prelude.startsWith('@media')) {
                // 解析媒体查询内部规则以支持基础校验
                const prev = i;
                i = braceOpen + 1;
                parseBlock(j - 1);
                i = prev;
                continue;
            }
            if (prelude.startsWith('@')) continue;
            const declarations = {};
            for (const rawDecl of body.split(';')) {
                const colon = rawDecl.indexOf(':');
                if (colon === -1) continue;
                const prop = rawDecl.slice(0, colon).trim().toLowerCase();
                let val = rawDecl.slice(colon + 1).trim();
                const important = /!important\s*$/i.test(val);
                if (important) val = val.replace(/!important\s*$/i, '').trim();
                if (prop) declarations[prop] = { value: val, important };
            }
            for (const sel of splitTopLevelCommas(prelude)) {
                const trimmed = sel.trim();
                if (!trimmed) continue;
                rules.push({ selector: trimmed, declarations, order: order += 1 });
            }
        }
    };
    parseBlock(cleaned.length);
    return rules;
}

function splitTopLevelCommas(str) {
    const out = [];
    let buf = '';
    let paren = 0;
    let bracket = 0;
    for (let k = 0; k < str.length; k += 1) {
        const ch = str[k];
        if (ch === '(') paren += 1;
        else if (ch === ')') paren = Math.max(0, paren - 1);
        else if (ch === '[') bracket += 1;
        else if (ch === ']') bracket = Math.max(0, bracket - 1);
        if (ch === ',' && paren === 0 && bracket === 0) {
            if (buf.trim()) out.push(buf.trim());
            buf = '';
            continue;
        }
        buf += ch;
    }
    if (buf.trim()) out.push(buf.trim());
    return out;
}

function splitSelectorCombinators(selector) {
    const parts = [];
    let buf = '';
    let paren = 0;
    let bracket = 0;
    const flush = (comb) => {
        const s = buf.trim();
        if (s) parts.push({ compound: s, combinator: comb });
        buf = '';
    };
    for (let i = 0; i < selector.length; i += 1) {
        const ch = selector[i];
        if (ch === '(') paren += 1;
        else if (ch === ')') paren = Math.max(0, paren - 1);
        else if (ch === '[') bracket += 1;
        else if (ch === ']') bracket = Math.max(0, bracket - 1);
        if (paren === 0 && bracket === 0) {
            if (ch === '>') { flush('>'); continue; }
            if (/\s/.test(ch)) {
                if (buf.trim()) flush(' ');
                continue;
            }
        }
        buf += ch;
    }
    if (buf.trim()) parts.push({ compound: buf.trim(), combinator: null });
    return parts;
}

function computeSpecificity(selector) {
    let a = 0;
    let b = 0;
    let c = 0;
    const handle = (s) => {
        // :is(...) takes highest specificity among its arguments
        let rest = s.replace(/:is\(([^)]*)\)/g, (_, inner) => {
            let best = [0, 0, 0];
            for (const alt of inner.split(',')) {
                const sp = computeSpecificity(alt.trim());
                if (sp[0] > best[0] || (sp[0] === best[0] && (sp[1] > best[1] || (sp[1] === best[1] && sp[2] > best[2])))) {
                    best = sp;
                }
            }
            a += best[0]; b += best[1]; c += best[2];
            return '';
        });
        rest = rest.replace(/:not\(([^)]*)\)/g, (_, inner) => {
            const sp = computeSpecificity(inner.trim());
            a += sp[0]; b += sp[1]; c += sp[2];
            return '';
        });
        a += (rest.match(/#[a-zA-Z0-9_-]+/g) || []).length;
        rest = rest.replace(/#[a-zA-Z0-9_-]+/g, '');
        b += (rest.match(/\.[a-zA-Z0-9_-]+/g) || []).length;
        b += (rest.match(/\[[^\]]+\]/g) || []).length;
        b += (rest.match(/:[a-zA-Z-]+/g) || []).length;
        rest = rest.replace(/\.[a-zA-Z0-9_-]+|\[[^\]]+\]|:[a-zA-Z-]+/g, '');
        c += (rest.match(/\b[a-zA-Z][a-zA-Z0-9_-]*\b/g) || []).length;
    };
    handle(selector);
    return [a, b, c];
}

function compareSpecificity(s1, s2) {
    return (s1[0] - s2[0]) || (s1[1] - s2[1]) || (s1[2] - s2[2]);
}

function matchesCompound(node, compound) {
    if (!node) return false;
    let s = compound.trim();
    // :is(...)
    const isMatches = [];
    s = s.replace(/:is\(([^)]*)\)/g, (_, inner) => { isMatches.push(inner); return ''; });
    for (const inner of isMatches) {
        if (!inner.split(',').some(alt => matchesCompound(node, alt.trim()))) return false;
    }
    // :not(...)
    const notMatches = [];
    s = s.replace(/:not\(([^)]*)\)/g, (_, inner) => { notMatches.push(inner); return ''; });
    for (const inner of notMatches) {
        if (matchesCompound(node, inner.trim())) return false;
    }
    // attributes
    const attrs = [...s.matchAll(/\[([a-zA-Z0-9_-]+)(?:="([^"]*)")?\]/g)];
    s = s.replace(/\[[^\]]+\]/g, '');
    for (const [, name, val] of attrs) {
        if (val !== undefined) {
            if (node.attrs?.[name] !== val) return false;
        } else if (!(name in (node.attrs || {}))) return false;
    }
    // pseudo-classes
    const pseudos = [...s.matchAll(/:([a-zA-Z-]+)/g)].map(m => m[1]);
    s = s.replace(/:[a-zA-Z-]+/g, '');
    for (const pseudo of pseudos) {
        if (!node.pseudos?.has(pseudo)) return false;
    }
    // classes
    const classes = [...s.matchAll(/\.([a-zA-Z0-9_-]+)/g)].map(m => m[1]);
    s = s.replace(/\.[a-zA-Z0-9_-]+/g, '');
    for (const cls of classes) {
        if (!node.classes?.has(cls)) return false;
    }
    // ids
    const ids = [...s.matchAll(/#([a-zA-Z0-9_-]+)/g)].map(m => m[1]);
    s = s.replace(/#[a-zA-Z0-9_-]+/g, '');
    for (const id of ids) {
        if (node.id !== id) return false;
    }
    // tag
    const tag = s.trim();
    if (tag && tag !== '*' && node.tag !== tag.toLowerCase()) return false;
    return true;
}

function matchesSelector(ancestorsAndSelf, selector) {
    const parts = splitSelectorCombinators(selector);
    if (!parts.length) return false;
    const matchFrom = (nodeIdx, partIdx) => {
        if (!matchesCompound(ancestorsAndSelf[nodeIdx], parts[partIdx].compound)) return false;
        if (partIdx === 0) return true;
        const comb = parts[partIdx - 1].combinator;
        if (comb === '>') {
            return nodeIdx > 0 && matchFrom(nodeIdx - 1, partIdx - 1);
        }
        for (let k = nodeIdx - 1; k >= 0; k -= 1) {
            if (matchFrom(k, partIdx - 1)) return true;
        }
        return false;
    };
    return matchFrom(ancestorsAndSelf.length - 1, parts.length - 1);
}

function computeStyle(rules, ancestorsAndSelf) {
    const winners = {};
    for (const rule of rules) {
        if (!matchesSelector(ancestorsAndSelf, rule.selector)) continue;
        const spec = computeSpecificity(rule.selector);
        for (const [prop, decl] of Object.entries(rule.declarations)) {
            const prev = winners[prop];
            if (!prev) {
                winners[prop] = { ...decl, spec, order: rule.order };
                continue;
            }
            if (decl.important !== prev.important) {
                if (decl.important) winners[prop] = { ...decl, spec, order: rule.order };
                continue;
            }
            const cmp = compareSpecificity(spec, prev.spec);
            if (cmp > 0 || (cmp === 0 && rule.order >= prev.order)) {
                winners[prop] = { ...decl, spec, order: rule.order };
            }
        }
    }
    const out = {};
    for (const [k, v] of Object.entries(winners)) out[k] = v.value;
    return out;
}

test('AC5: 真实 CSS 层叠计算验证网格/列表删除按钮显隐、双主题与 .is-deleting 特异性', () => {
    const managerCss = readFileSync(new URL('../../web/css/pages/asset-manager.css', import.meta.url), 'utf8');
    const vaultCss = readFileSync(new URL('../../web/css/pages/asset-vault.css', import.meta.url), 'utf8');
    const rules = parseCssRules(`${managerCss}\n${vaultCss}`);

    for (const theme of ['dark', 'light']) {
        const makeGridChain = (cardClasses = [], cardPseudos = [], btnPseudos = []) => [
            { tag: 'html', classes: new Set(), attrs: { 'data-theme': theme }, pseudos: new Set() },
            { tag: 'body', classes: new Set(['gw-signal', 'gw-page--asset-manager']), attrs: {}, pseudos: new Set() },
            { tag: 'article', classes: new Set(['asset-card', 'registry-card', ...cardClasses]), attrs: {}, pseudos: new Set(cardPseudos) },
            { tag: 'button', classes: new Set(['registry-card-recycle']), attrs: {}, pseudos: new Set(btnPseudos) },
        ];
        const makeListChain = (rowClasses = [], rowPseudos = [], btnPseudos = []) => [
            { tag: 'html', classes: new Set(), attrs: { 'data-theme': theme }, pseudos: new Set() },
            { tag: 'body', classes: new Set(['gw-signal', 'gw-page--asset-manager']), attrs: {}, pseudos: new Set() },
            { tag: 'article', classes: new Set(['registry-list-row', ...rowClasses]), attrs: {}, pseudos: new Set(rowPseudos) },
            { tag: 'span', classes: new Set(['registry-list-path']), attrs: {}, pseudos: new Set() },
            { tag: 'button', classes: new Set(['registry-list-recycle']), attrs: {}, pseudos: new Set(btnPseudos) },
        ];

        // 1. 未选中默认 & :hover / :focus-within 下均必须隐藏且不可点击
        for (const pseudos of [[], ['hover'], ['focus-within']]) {
            const gs = computeStyle(rules, makeGridChain([], pseudos));
            assert.equal(gs.opacity, '0', `[${theme}] 网格未选中 ${pseudos.join(',') || 'default'} 必须 opacity:0`);
            assert.equal(gs['pointer-events'], 'none', `[${theme}] 网格未选中 ${pseudos.join(',') || 'default'} 必须 pointer-events:none`);

            const ls = computeStyle(rules, makeListChain([], pseudos));
            assert.equal(ls.opacity, '0', `[${theme}] 列表未选中 ${pseudos.join(',') || 'default'} 必须 opacity:0`);
            assert.equal(ls['pointer-events'], 'none', `[${theme}] 列表未选中 ${pseudos.join(',') || 'default'} 必须 pointer-events:none`);
        }

        // 2. 选中态 (.selected / .active) 必须可见可点
        for (const cls of ['selected', 'active']) {
            const gs = computeStyle(rules, makeGridChain([cls]));
            assert.equal(gs.opacity, '1', `[${theme}] 网格 .${cls} 必须 opacity:1`);
            assert.equal(gs['pointer-events'], 'auto', `[${theme}] 网格 .${cls} 必须 pointer-events:auto`);

            const ls = computeStyle(rules, makeListChain([cls]));
            assert.equal(ls.opacity, '1', `[${theme}] 列表 .${cls} 必须 opacity:1`);
            assert.equal(ls['pointer-events'], 'auto', `[${theme}] 列表 .${cls} 必须 pointer-events:auto`);
        }

        // 3. 键盘 :focus-visible 必须可见可点
        const gfv = computeStyle(rules, makeGridChain([], [], ['focus-visible']));
        assert.equal(gfv.opacity, '1', `[${theme}] 网格 :focus-visible 必须 opacity:1`);
        assert.equal(gfv['pointer-events'], 'auto', `[${theme}] 网格 :focus-visible 必须 pointer-events:auto`);

        const lfv = computeStyle(rules, makeListChain([], [], ['focus-visible']));
        assert.equal(lfv.opacity, '1', `[${theme}] 列表 :focus-visible 必须 opacity:1`);
        assert.equal(lfv['pointer-events'], 'auto', `[${theme}] 列表 :focus-visible 必须 pointer-events:auto`);

        // 4. 选中叠加只读禁用态 (.selected + :disabled) 保持低透可见不可用
        const gdis = computeStyle(rules, makeGridChain(['selected'], [], ['disabled']));
        assert.equal(gdis.opacity, '.34', `[${theme}] 网格选中只读禁用态应为 .34`);

        // 5. 选中叠加删除中态 (.selected.is-deleting + :disabled) 必须为 progress 且不被 .34 覆盖
        const gdel = computeStyle(rules, makeGridChain(['selected', 'is-deleting'], [], ['disabled']));
        assert.equal(gdel.opacity, '.45', `[${theme}] 网格选中删除中态应为 .45`);
        assert.equal(gdel.cursor, 'progress', `[${theme}] 网格选中删除中态 cursor 应为 progress`);
        assert.equal(gdel['pointer-events'], 'none', `[${theme}] 网格选中删除中态应禁用指针`);

        const ldel = computeStyle(rules, makeListChain(['selected', 'is-deleting'], [], ['disabled']));
        assert.equal(ldel.opacity, '.45', `[${theme}] 列表选中删除中态应为 .45`);
        assert.equal(ldel.cursor, 'progress', `[${theme}] 列表选中删除中态 cursor 应为 progress`);
        assert.equal(ldel['pointer-events'], 'none', `[${theme}] 列表选中删除中态应禁用指针`);

        // 6. 卡片 .is-deleting 本体置灰
        const cardDelStyle = computeStyle(rules, makeGridChain(['is-deleting']).slice(0, 3));
        assert.ok(cardDelStyle.opacity && Number(cardDelStyle.opacity) < 0.6, `[${theme}] 卡片 .is-deleting 本体必须置灰`);
        assert.equal(cardDelStyle['pointer-events'], 'none', `[${theme}] 卡片 .is-deleting 本体必须禁用交互`);
    }
});
