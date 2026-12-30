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
import { fileURLToPath, pathToFileURL } from 'node:url';

import { createAssetViewHost, dropTree, installHost, loadProduct, makeProductTree, wait } from './qin-602-asset-view-harness.mjs';
import { readCssAggregate } from './css-aggregate.mjs';

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');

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

// ---- B1 + S1：并发响应乱序 revision 单调递增保护与焦点迁移 ----
test('B1/S1: 并发响应乱序返回时本地 revision 保持单调递增、后续删除首发零 409 且焦点迁移到相邻卡片', async () => {
    let serverRevision = 10;
    const serverIds = new Set(['ast_1', 'ast_2', 'ast_3', 'ast_4']);
    let releaseADelete;
    const aCommitted = new Promise(resolve => { releaseADelete = resolve; });
    let markACommitted;
    const waitACommitted = new Promise(resolve => { markACommitted = resolve; });
    let deleteCallIndex = 0;

    const ctx = await bootRecycleHarness({
        dontAsk: true,
        initialRevision: 10,
        assets: [
            makeAsset('ast_1', 'shot_01.png'),
            makeAsset('ast_2', 'shot_02.png'),
            makeAsset('ast_3', 'shot_03.png'),
            makeAsset('ast_4', 'shot_04.png'),
        ],
        onGetStatus: () => jsonRes({
            ready: true,
            backend: 'sqlite',
            revision: serverRevision,
            jobs: [],
            overview: { total: serverIds.size, total_assets: serverIds.size },
        }),
        onGetAsset: ({ assetId }) => (
            serverIds.has(assetId)
                ? jsonRes({ asset: makeAsset(assetId, `${assetId}.png`), data_status: 'ok' })
                : jsonRes({ detail: { code: 'ASSET_NOT_FOUND', message: '素材不存在' } }, 404)
        ),
        onDelete: async ({ assetId, body }) => {
            deleteCallIndex += 1;
            const expected = Number(body.expected_version);
            if (expected !== serverRevision) {
                return jsonRes({
                    detail: {
                        code: 'VERSION_CONFLICT',
                        message: `expected=${expected} actual=${serverRevision}`,
                    },
                }, 409);
            }
            serverRevision += 1;
            const committedRevision = serverRevision;
            serverIds.delete(assetId);
            if (assetId === 'ast_1') {
                markACommitted();
                // 故意延迟 A 的响应直到 B 已以 revision=12 完成后再返回，构造乱序回包
                await aCommitted;
            }
            return jsonRes({
                deleted: true,
                asset_id: assetId,
                revision: committedRevision,
                recycled: { entry_id: `rcy_${committedRevision}`, asset_id: assetId, removed_previews: 1 },
            });
        },
    });
    try {
        // A 先发出并提交至 serverRevision=11，但响应在途挂起
        const pA = ctx.GW_DEFERRED.recycle.openRegistryRecycleDialog('ast_1');
        await waitACommitted;
        // B 紧接着发出（首发 expected=10 撞 409 → 轻读 11 → 重试成功推进至 12 并先返回）
        await ctx.GW_DEFERRED.recycle.openRegistryRecycleDialog('ast_2');
        assert.equal(ctx.manager.registryStatus.revision, 12, 'B 先回包后本地 revision 应为 12');

        // 放行 A 的迟到响应（携带旧 revision=11），本地 revision 必须保持 12 绝不回退
        releaseADelete();
        await pA;
        assert.equal(ctx.manager.registryStatus.revision, 12, 'A 迟到响应(revision=11)到达后本地 revision 必须单调保持 12');

        // S1：模拟当前键盘焦点在待删卡片 ast_3 内，删除后焦点应迁移至相邻保留卡片 ast_4
        const card3 = ctx.manager.root.querySelector('[data-registry-card="ast_3"]');
        const card4 = ctx.manager.root.querySelector('[data-registry-card="ast_4"]');
        assert.ok(card3 && card4);
        let focusedTarget = null;
        card4.focus = () => { focusedTarget = card4; ctx.host.document.activeElement = card4; };
        ctx.host.document.activeElement = card3;

        const deletesBefore3 = ctx.counters.deletes.length;
        const statusBefore3 = ctx.counters.getStatus;
        await ctx.GW_DEFERRED.recycle.openRegistryRecycleDialog('ast_3');
        const deletesFor3 = ctx.counters.deletes.slice(deletesBefore3);
        assert.equal(deletesFor3.length, 1, '删除第三张卡应一次成功，不得因 revision 回退额外撞 409');
        assert.equal(deletesFor3[0].expectedVersion, 12, '第三张卡首发 expected_version 必须为 12');
        assert.equal(ctx.counters.getStatus, statusBefore3, '第三张卡首发零 409，不应触发额外 status 轻读');
        assert.equal(ctx.manager.registryStatus.revision, 13, '第三张卡删除后本地 revision 应推进至 13');
        assert.equal(focusedTarget, card4, '被删卡片持有焦点时，删除后焦点应迁移至相邻保留卡片');
        assert.ok(deleteCallIndex >= 4);
    } finally {
        await ctx.cleanup();
    }
});

// ---- AC5：真实渲染 DOM 节点 + 全 12 张页面样式表规则级联核对 ----
// 运行边界声明：Node 测试宿主不提供完整浏览器 CSSOM 级联与视口媒体查询引擎；
// 本测试从 web/embeds/asset-manager.html 动态读取全部 12 张页面样式表，
// 通过真实产品 manager.renderRegistryAssetSections 渲染出真实网格卡片与列表行 DOM 树
// （含产品真实双类名 registry-list-recycle registry-card-recycle 与 theme.js 完整属性类名），
// 按四宽（724/900/1440/1920）过滤 @media 并按 W3C 特异性/!important/源序执行确定性级联核对；
// 真实浏览器 getComputedStyle 像素/过渡回读由 PR §4.5 无头 Chromium 实测补齐。
function stripCssComments(css) {
    return css.replace(/\/\*[\s\S]*?\*\//g, '');
}

function matchesMediaPrelude(prelude, viewportWidth) {
    const query = prelude.replace(/^@media\s+/i, '').trim().toLowerCase();
    if (!query || query === 'all' || query === 'screen') return true;
    const branches = splitTopLevelCommas(query);
    return branches.some(branch => {
        const b = branch.trim();
        if (!b || /\bprint\b/.test(b) || /prefers-reduced-motion/.test(b) || /prefers-color-scheme/.test(b)) {
            return false;
        }
        const minMatches = [...b.matchAll(/min-width\s*:\s*([0-9.]+)px/g)];
        for (const m of minMatches) {
            if (viewportWidth < Number(m[1])) return false;
        }
        const maxMatches = [...b.matchAll(/max-width\s*:\s*([0-9.]+)px/g)];
        for (const m of maxMatches) {
            if (viewportWidth > Number(m[1])) return false;
        }
        return true;
    });
}

function parseCssRules(css, viewportWidth = 1440) {
    const cleaned = stripCssComments(css);
    const rules = [];
    let i = 0;
    let order = 0;
    const parseBlock = (endAt) => {
        while (i < endAt) {
            const braceOpen = cleaned.indexOf('{', i);
            if (braceOpen === -1 || braceOpen >= endAt) break;
            let prelude = cleaned.slice(i, braceOpen).trim();
            // 去掉前序 @import / @charset 语句残余
            const lastSemi = prelude.lastIndexOf(';');
            if (lastSemi !== -1) prelude = prelude.slice(lastSemi + 1).trim();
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
                if (matchesMediaPrelude(prelude, viewportWidth)) {
                    const prev = i;
                    i = braceOpen + 1;
                    parseBlock(j - 1);
                    i = prev;
                }
                continue;
            }
            if (prelude.startsWith('@layer')) {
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
    // 严格保留 > / + / ~ 组合器，不让带空格的 A > B 退化成后代选择器 A B
    const tokens = [];
    let buf = '';
    let paren = 0;
    let bracket = 0;
    let pendingComb = null;
    const flushCompound = () => {
        const s = buf.trim();
        if (s) {
            if (tokens.length && pendingComb) {
                tokens[tokens.length - 1].combinator = pendingComb;
            }
            tokens.push({ compound: s, combinator: null });
            buf = '';
            pendingComb = null;
        }
    };
    for (let i = 0; i < selector.length; i += 1) {
        const ch = selector[i];
        if (ch === '(') paren += 1;
        else if (ch === ')') paren = Math.max(0, paren - 1);
        else if (ch === '[') bracket += 1;
        else if (ch === ']') bracket = Math.max(0, bracket - 1);
        if (paren === 0 && bracket === 0) {
            if (ch === '>' || ch === '+' || ch === '~') {
                flushCompound();
                pendingComb = ch;
                continue;
            }
            if (/\s/.test(ch)) {
                if (buf.trim()) {
                    flushCompound();
                    pendingComb = ' ';
                }
                continue;
            }
        }
        buf += ch;
    }
    flushCompound();
    return tokens;
}

function computeSpecificity(selector) {
    let a = 0;
    let b = 0;
    let c = 0;
    const handle = (s) => {
        let rest = s.replace(/::[a-zA-Z-]+/g, () => { c += 1; return ''; });
        rest = rest.replace(/:is\(([^)]*)\)/g, (_, inner) => {
            let best = [0, 0, 0];
            for (const alt of splitTopLevelCommas(inner)) {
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

function matchesDomCompound(el, compound, dynamicPseudos) {
    if (!el || el.nodeType !== 1) return false;
    let s = compound.trim();
    // 伪元素（::before / ::after 等）不匹配元素本体
    if (/::[a-zA-Z-]+/.test(s)) return false;
    const isMatches = [];
    s = s.replace(/:is\(([^)]*)\)/g, (_, inner) => { isMatches.push(inner); return ''; });
    for (const inner of isMatches) {
        if (!splitTopLevelCommas(inner).some(alt => matchesDomCompound(el, alt.trim(), dynamicPseudos))) return false;
    }
    const notMatches = [];
    s = s.replace(/:not\(([^)]*)\)/g, (_, inner) => { notMatches.push(inner); return ''; });
    for (const inner of notMatches) {
        if (matchesDomCompound(el, inner.trim(), dynamicPseudos)) return false;
    }
    const attrs = [...s.matchAll(/\[([a-zA-Z0-9_-]+)(?:=(?:"([^"]*)"|'([^']*)'|([^\]]*)))?\]/g)];
    s = s.replace(/\[[^\]]+\]/g, '');
    for (const [, name, dq, sq, bare] of attrs) {
        const expected = dq ?? sq ?? bare;
        if (expected !== undefined) {
            if (String(el.getAttribute?.(name) ?? '') !== expected) return false;
        } else if (!el.hasAttribute?.(name)) {
            return false;
        }
    }
    const pseudos = [...s.matchAll(/:([a-zA-Z-]+)/g)].map(m => m[1]);
    s = s.replace(/:[a-zA-Z-]+/g, '');
    const elPseudos = dynamicPseudos?.get(el);
    for (const pseudo of pseudos) {
        if (pseudo === 'disabled') {
            if (!el.disabled && !el.hasAttribute?.('disabled')) return false;
        } else if (pseudo === 'enabled') {
            if (el.disabled || el.hasAttribute?.('disabled')) return false;
        } else if (!elPseudos?.has(pseudo)) {
            return false;
        }
    }
    const classes = [...s.matchAll(/\.([a-zA-Z0-9_-]+)/g)].map(m => m[1]);
    s = s.replace(/\.[a-zA-Z0-9_-]+/g, '');
    for (const cls of classes) {
        if (!el.classList?.contains(cls)) return false;
    }
    const ids = [...s.matchAll(/#([a-zA-Z0-9_-]+)/g)].map(m => m[1]);
    s = s.replace(/#[a-zA-Z0-9_-]+/g, '');
    for (const id of ids) {
        if (el.id !== id) return false;
    }
    const tag = s.trim();
    if (tag && tag !== '*' && String(el.localName || el.tagName || '').toLowerCase() !== tag.toLowerCase()) return false;
    return true;
}

function domAncestorsAndSelf(el) {
    const chain = [];
    let cur = el;
    while (cur && cur.nodeType === 1) {
        chain.unshift(cur);
        cur = cur.parentNode;
    }
    return chain;
}

function matchesDomSelector(el, selector, dynamicPseudos) {
    const parts = splitSelectorCombinators(selector);
    if (!parts.length) return false;
    const chain = domAncestorsAndSelf(el);
    const matchFrom = (nodeIdx, partIdx) => {
        if (!matchesDomCompound(chain[nodeIdx], parts[partIdx].compound, dynamicPseudos)) return false;
        if (partIdx === 0) return true;
        const comb = parts[partIdx - 1].combinator;
        if (comb === '>') {
            return nodeIdx > 0 && matchFrom(nodeIdx - 1, partIdx - 1);
        }
        if (comb === '+' || comb === '~') {
            return false;
        }
        for (let k = nodeIdx - 1; k >= 0; k -= 1) {
            if (matchFrom(k, partIdx - 1)) return true;
        }
        return false;
    };
    return matchFrom(chain.length - 1, parts.length - 1);
}

function computeDomStyle(rules, el, dynamicPseudos = new Map()) {
    const winners = {};
    for (const rule of rules) {
        if (!matchesDomSelector(el, rule.selector, dynamicPseudos)) continue;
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

function loadAllAssetManagerPageCss() {
    const html = readFileSync(new URL('../../web/embeds/asset-manager.html', import.meta.url), 'utf8');
    const hrefs = [...html.matchAll(/<link\s+rel="stylesheet"\s+href="\/static\/([^"?]+)(?:\?[^"]*)?"/g)].map(m => m[1]);
    assert.ok(hrefs.length >= 12, `asset-manager.html 应至少加载 12 张样式表，实际为 ${hrefs.length}`);
    return hrefs.map(rel => readCssAggregate(REPO_ROOT, `web/${rel}`)).join('\n');
}

function applyThemeToHostDom(doc, theme) {
    const dark = theme === 'dark';
    doc.documentElement.setAttribute('data-theme', theme);
    doc.documentElement.classList.toggle('studio-theme-dark', dark);
    doc.documentElement.classList.toggle('theme-dark', dark);
    doc.documentElement.classList.toggle('theme-light', !dark);
    doc.body.setAttribute('data-theme', theme);
    doc.body.classList.add('gw-signal', 'gw-page--asset-manager', 'gw-type-body-md');
    doc.body.classList.toggle('studio-theme-dark', dark);
    doc.body.classList.toggle('theme-dark', dark);
    doc.body.classList.toggle('theme-light', !dark);
}

async function mountRenderedAssetDom(layout) {
    const host = installHost({ embedded: true, theme: 'dark', fetchImpl: async () => jsonRes({}) });
    host.storage.setItem('asset_registry_view_settings_v2', JSON.stringify({ layout }));
    const tree = makeProductTree({}, [], []);
    const manager = await loadProduct(tree);
    const sample = makeAsset('ast_ac5', 'ac5_sample.png');
    manager.setRegistryAssets([sample]);
    manager.root.innerHTML = '';
    const scrollRoot = host.document.createElement('div');
    scrollRoot.className = 'registry-assets-scroll';
    scrollRoot.innerHTML = manager.renderRegistryAssetSections([sample], null);
    manager.root.appendChild(scrollRoot);
    return {
        host,
        tree,
        manager,
        card: manager.root.querySelector('[data-registry-card="ast_ac5"]'),
        button: manager.root.querySelector('[data-registry-recycle="ast_ac5"]'),
        dispose() {
            drainTrackedTimers();
            dropTree(tree);
        },
    };
}

test('AC5: 真实渲染 DOM 节点 + 全 12 张页面样式表规则级联（Node 无浏览器 CSSOM 边界）验证仅选中显示、双主题差异与 .is-deleting', async () => {
    const combinedCss = loadAllAssetManagerPageCss();
    const gridCtx = await mountRenderedAssetDom('grid');
    const listCtx = await mountRenderedAssetDom('list');
    try {
        assert.ok(gridCtx.card && gridCtx.button, '网格模式必须由真实产品渲染出卡片与删除按钮');
        assert.ok(listCtx.card && listCtx.button, '列表模式必须由真实产品渲染出行与删除按钮');
        assert.ok(
            listCtx.button.classList.contains('registry-list-recycle') && listCtx.button.classList.contains('registry-card-recycle'),
            '列表删除按钮必须保留产品真实双类名 registry-list-recycle + registry-card-recycle',
        );

        for (const width of [724, 900, 1440, 1920]) {
            const rules = parseCssRules(combinedCss, width);
            const themeButtonVisuals = {};

            for (const theme of ['dark', 'light']) {
                applyThemeToHostDom(gridCtx.host.document, theme);
                applyThemeToHostDom(listCtx.host.document, theme);

                for (const [label, ctx] of [['网格', gridCtx], ['列表', listCtx]]) {
                    const { card, button } = ctx;
                    card.classList.remove('selected', 'active', 'is-deleting');
                    button.disabled = false;
                    button.removeAttribute('disabled');

                    // 1. 未选中默认 & :hover / :focus-within 下均必须隐藏且不可点击（覆盖 N1）
                    for (const pseudo of [null, 'hover', 'focus-within']) {
                        const dyn = pseudo ? new Map([[card, new Set([pseudo])]]) : new Map();
                        const st = computeDomStyle(rules, button, dyn);
                        assert.equal(st.opacity, '0', `[${width}px/${theme}] ${label}未选中 ${pseudo || 'default'} 必须 opacity:0`);
                        assert.equal(st['pointer-events'], 'none', `[${width}px/${theme}] ${label}未选中 ${pseudo || 'default'} 必须 pointer-events:none`);
                    }

                    // 2. 选中态 (.selected / .active) 必须可见可点，并记录双主题视觉属性
                    for (const cls of ['selected', 'active']) {
                        card.classList.add(cls);
                        const st = computeDomStyle(rules, button);
                        assert.equal(st.opacity, '1', `[${width}px/${theme}] ${label} .${cls} 必须 opacity:1`);
                        assert.equal(st['pointer-events'], 'auto', `[${width}px/${theme}] ${label} .${cls} 必须 pointer-events:auto`);
                        if (cls === 'selected') {
                            themeButtonVisuals[`${theme}:${label}`] = {
                                background: st.background || st['background-color'] || '',
                                color: st.color || '',
                                borderColor: st['border-color'] || '',
                            };
                        }
                        card.classList.remove(cls);
                    }

                    // 3. 键盘 :focus-visible 必须可见可点
                    const fvStyle = computeDomStyle(rules, button, new Map([[button, new Set(['focus-visible'])]]));
                    assert.equal(fvStyle.opacity, '1', `[${width}px/${theme}] ${label} :focus-visible 必须 opacity:1`);
                    assert.equal(fvStyle['pointer-events'], 'auto', `[${width}px/${theme}] ${label} :focus-visible 必须 pointer-events:auto`);

                    // 4. 选中叠加只读禁用态 (.selected + :disabled) 保持 .34
                    card.classList.add('selected');
                    button.disabled = true;
                    button.setAttribute('disabled', '');
                    const disStyle = computeDomStyle(rules, button);
                    assert.equal(disStyle.opacity, '.34', `[${width}px/${theme}] ${label}选中只读禁用态应为 .34`);

                    // 5. 选中叠加删除中态 (.selected.is-deleting + :disabled) 必须为 .45 + progress + pointer-events:none
                    card.classList.add('is-deleting');
                    const delStyle = computeDomStyle(rules, button);
                    assert.equal(delStyle.opacity, '.45', `[${width}px/${theme}] ${label}选中删除中态应为 .45`);
                    assert.equal(delStyle.cursor, 'progress', `[${width}px/${theme}] ${label}选中删除中态 cursor 应为 progress`);
                    assert.equal(delStyle['pointer-events'], 'none', `[${width}px/${theme}] ${label}选中删除中态应禁用指针`);

                    // 6. 卡片/行 .is-deleting 本体置灰且禁用交互
                    const cardDelStyle = computeDomStyle(rules, card);
                    assert.ok(cardDelStyle.opacity && Number(cardDelStyle.opacity) < 0.6, `[${width}px/${theme}] ${label} .is-deleting 本体必须置灰`);
                    assert.equal(cardDelStyle['pointer-events'], 'none', `[${width}px/${theme}] ${label} .is-deleting 本体必须禁用交互`);

                    card.classList.remove('selected', 'is-deleting');
                    button.disabled = false;
                    button.removeAttribute('disabled');
                }
            }

            // 7. 双主题真实差异断言（覆盖 N2：浅色主题对比度不得被破坏成深色底或硬编码 #111）
            for (const label of ['网格', '列表']) {
                const darkVis = themeButtonVisuals[`dark:${label}`];
                const lightVis = themeButtonVisuals[`light:${label}`];
                assert.notEqual(darkVis.background, lightVis.background, `[${width}px] ${label}按钮 dark/light background 必须存在主题差异`);
                assert.notEqual(darkVis.color, lightVis.color, `[${width}px] ${label}按钮 dark/light color 必须存在主题差异`);
                assert.match(lightVis.background, /252\s+251\s+248/, `[${width}px] light 主题 ${label}按钮背景应为浅色底，实得: ${lightVis.background}`);
                assert.equal(lightVis.color, 'var(--gw-text)', `[${width}px] light 主题 ${label}按钮文字色应为 var(--gw-text)，实得: ${lightVis.color}`);
            }
        }
    } finally {
        gridCtx.dispose();
        listCtx.dispose();
    }
});

test('AC1 轮询联动: DELETE 返回最终落盘 revision 后下轮 pollRegistryAutomaticIndexCore 零全量重拉，且响应滞后 1 时必触发全量重拉', async () => {
    // 场景 A（修复后行为）：物理文件删除经历 delete_asset(10->11) + recycle_asset(11->12)，
    // DELETE 响应精确返回最终版本 12，下轮 /status 返回 12 -> 零全量列表/分面重拉。
    const alignedEnv = await bootRecycleHarness({
        initialRevision: 10,
        onDelete: async ({ assetId, setRevision }) => {
            setRevision(12);
            return jsonRes({
                asset_id: assetId,
                deleted: true,
                revision: 12,
                operation: { op_id: 'fop_aligned', state: 'done' },
            });
        },
    });
    try {
        await alignedEnv.GW_DEFERRED.recycle.openRegistryRecycleDialog('ast_1');
        await alignedEnv.recycle.confirmRegistryRecycle();
        assert.equal(alignedEnv.manager.registryStatus.revision, 12, 'DELETE 后本地 revision 应精确推进到 12');
        await alignedEnv.manager.pollRegistryAutomaticIndexCore();
        await wait(20);
        assert.equal(alignedEnv.counters.getStatus, 1, '应真实触发 1 次 /api/asset-registry/status 轮询');
        assert.equal(alignedEnv.counters.getAssets, 0, 'DELETE 响应 revision 与 /status 一致时不得触发全量列表重拉');
        assert.equal(alignedEnv.counters.getFacets, 0, 'DELETE 响应 revision 与 /status 一致时不得触发全量分面重拉');
    } finally {
        await alignedEnv.cleanup();
    }

    // 场景 B（反证场景）：若 DELETE 响应仍滞后 1 返回 11，而服务端实际已落盘到 12，
    // 下轮 /status 拿到 12 时 applyRegistryStatusForRequest 必然触发全量重拉（证明测试链路真实覆盖该回归点）。
    const laggedEnv = await bootRecycleHarness({
        initialRevision: 10,
        onDelete: async ({ assetId, setRevision }) => {
            setRevision(12);
            return jsonRes({
                asset_id: assetId,
                deleted: true,
                revision: 11,
                operation: { op_id: 'fop_lagged', state: 'done' },
            });
        },
    });
    try {
        await laggedEnv.GW_DEFERRED.recycle.openRegistryRecycleDialog('ast_1');
        await laggedEnv.recycle.confirmRegistryRecycle();
        assert.equal(laggedEnv.manager.registryStatus.revision, 11);
        await laggedEnv.manager.pollRegistryAutomaticIndexCore();
        await wait(20);
        assert.ok(laggedEnv.counters.getStatus >= 1, '应触发 /api/asset-registry/status 轮询');
        assert.ok(laggedEnv.counters.getAssets >= 1, 'DELETE 响应滞后 1 时下轮 /status 必须真实暴露全量列表重拉');
    } finally {
        await laggedEnv.cleanup();
    }
});
