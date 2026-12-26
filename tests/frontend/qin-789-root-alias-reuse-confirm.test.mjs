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
 * QIN-789 (#1133) 前端真实模块行为回归测试。
 *
 * 严格遵循 GW-DoD-v1 §4.2：全部用例经 createAssetViewHost 真实 ESM import()
 * 加载产品模块 `web/js/modules/asset-manager.js`、`organize.js`、`settings.js`、
 * `preview.js` 与 `web/js/core/floating-dismissal.js`，零源码切片、零 new Function、
 * 零恒真桩绕过 ensureCreateLibraryPathAllowedRoot。
 */

import assert from 'node:assert/strict';
import path from 'node:path';
import test, { after, before } from 'node:test';
import { pathToFileURL } from 'node:url';

import { createAssetViewHost, wait } from './qin-602-asset-view-harness.mjs';

const REAL_SET_INTERVAL = globalThis.setInterval;
const ACTIVE_INTERVALS = new Set();

before(() => {
    globalThis.setInterval = (...args) => {
        const handle = REAL_SET_INTERVAL(...args);
        handle?.unref?.();
        ACTIVE_INTERVALS.add(handle);
        return handle;
    };
});

after(() => {
    for (const handle of ACTIVE_INTERVALS) clearInterval(handle);
    ACTIVE_INTERVALS.clear();
    globalThis.setInterval = REAL_SET_INTERVAL;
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

function makeClickEvent(target) {
    return {
        type: 'click',
        target,
        bubbles: true,
        defaultPrevented: false,
        preventDefault() { this.defaultPrevented = true; },
        stopPropagation() {},
    };
}

function makeKeyEvent(key) {
    return {
        type: 'keydown',
        key,
        defaultPrevented: false,
        preventDefault() { this.defaultPrevented = true; },
        stopPropagation() {},
    };
}

async function bootOrganizeHost(handlers = {}) {
    const calls = {
        suggestions: [],
        confirm: [],
        allowedRootsWrite: [],
        reindex: [],
        storageSettingsGet: 0,
    };
    const host = await createAssetViewHost({
        embedded: true,
        tab: 'registry',
        fetchImpl: async (url, init = {}) => {
            const target = String(url);
            const method = String(init?.method || 'GET').toUpperCase();
            let body = null;
            if (typeof init?.body === 'string' && init.body) {
                try { body = JSON.parse(init.body); } catch (_) { body = init.body; }
            }
            if (target.includes('/api/asset-inbox')) {
                return jsonRes({ items: [], settings: { unread_count: 0, is_default: true } });
            }
            if (target.includes('/api/storage-settings/roots')) {
                if (method === 'POST') {
                    calls.allowedRootsWrite.push({ url: target, method, body });
                    if (handlers.postAllowedRoot) return handlers.postAllowedRoot(body);
                    return jsonRes({ revision: 2, roots: [{ id: 'root_new', path: body?.path || '', active: true, aliases: [] }] });
                }
                return jsonRes({ revision: 1, roots: handlers.allowedRoots || [] });
            }
            if (target.includes('/api/storage-settings')) {
                if (method === 'GET') {
                    calls.storageSettingsGet += 1;
                    if (handlers.getStorageSettings) return handlers.getStorageSettings(calls.storageSettingsGet);
                    return jsonRes({
                        revision: 3,
                        dirs: { local: '<本地默认素材库>', extra_local_dirs: [] },
                        local_libraries: handlers.localLibraries || [
                            { id: 'local', kind: 'local', name: '本地素材', path: '<本地默认素材库>', builtin: true },
                        ],
                        extra_local_entries: [],
                    });
                }
                return jsonRes({ revision: 4 });
            }
            if (target.includes('/api/asset-registry/root-aliases/suggestions')) {
                calls.suggestions.push(body);
                return handlers.suggestions(body);
            }
            if (target.includes('/api/asset-registry/root-aliases/confirm')) {
                calls.confirm.push(body);
                return handlers.confirm(body);
            }
            if (target.includes('/api/asset-registry/reindex')) {
                calls.reindex.push(body);
                if (handlers.reindex) return handlers.reindex(body);
                return jsonRes({ job_id: 'job_reindex_1', status: 'queued' }, 202);
            }
            if (target.includes('/api/asset-registry/facets')) {
                return jsonRes({ categories: [], kinds: [], roots: [], tags: [], total: 0 });
            }
            if (target.includes('/api/asset-registry/status')) {
                return jsonRes({ ready: true, total_assets: 0, roots: [], jobs: [], overview: { roots: [] } });
            }
            if (target.includes('/api/asset-registry')) {
                return jsonRes({ items: [], total: 0 });
            }
            if (target.includes('/api/auth/me')) {
                return jsonRes({ authenticated: true, role: handlers.role || 'admin' });
            }
            return jsonRes({});
        },
    });

    // 加载真实 FloatingDismissal 浮层管理器，验证真实 Esc/层级栈协作
    await import(pathToFileURL(path.join(host.tree, 'web/js/core/floating-dismissal.js')).href);
    // 加载真实 organize 域模块与 GW_DEFERRED 分派表
    const { GW_DEFERRED } = await import(pathToFileURL(path.join(host.tree, 'web/js/modules/asset-manager/state.js')).href);
    const organize = await import(pathToFileURL(path.join(host.tree, 'web/js/modules/asset-manager/organize.js')).href);
    const deferredOrganize = GW_DEFERRED.organize || {};
    return { host, organize, deferredOrganize, calls };
}

test('QIN-789 AC2: 真实模块下别名建议 403/500 绝不静默吞错或新建重复根', async () => {
    const { host, organize, calls } = await bootOrganizeHost({
        suggestions: async () => jsonRes(
            { detail: { code: 'PATH_OUTSIDE_ALLOWED_ROOTS', message: '目标路径不在允许根目录内' } },
            403,
        ),
    });
    try {
        await assert.rejects(
            () => organize.attachPathToAssetBoard('', 'NAS', '<未授权路径>', { atomicRegistration: true }),
            err => err?.migrationCode === 'PERMISSION_DENIED' && /尚未授权/.test(err.message),
        );
        assert.equal(calls.allowedRootsWrite.length, 0);
        assert.equal(calls.reindex.length, 0);
    } finally {
        host.dispose();
    }

    const { host: host500, organize: org500, calls: calls500 } = await bootOrganizeHost({
        suggestions: async () => jsonRes(
            { detail: { code: 'INTERNAL_ERROR', message: '存储探测服务异常' } },
            500,
        ),
    });
    try {
        await assert.rejects(
            () => org500.attachPathToAssetBoard('', 'NAS', '<映射盘素材根>', { atomicRegistration: true }),
            /存储探测服务异常/,
        );
        assert.equal(calls500.allowedRootsWrite.length, 0);
        assert.equal(calls500.reindex.length, 0);
    } finally {
        host500.dispose();
    }
});

test('QIN-789 M4/AC2: 手输非原子路径弹窗前零写允许根，取消/Esc 零写入，复用确认不预写双根', async () => {
    const { host, organize, calls } = await bootOrganizeHost({
        suggestions: async () => jsonRes({
            path: '<映射盘素材根>',
            revision: 7,
            candidates: [{
                storage_root_id: 'local_extra_nas_unc',
                name: 'NAS 主库',
                root_id: 'root_orig_1',
                root_status: 'removed',
                asset_count: 320,
            }],
        }),
        confirm: async () => jsonRes({
            bound: true,
            restored: true,
            storage_root_id: 'local_extra_nas_unc',
            name: 'NAS 主库',
            root_id: 'root_orig_1',
            root_status: 'active',
            revision: 8,
        }),
    });
    try {
        // 1) 非原子手输入口（options = {}）：弹窗打开瞬间 allowed_roots 必须零写入
        const pendingCancel = organize.attachPathToAssetBoard('', 'NAS 主库', '<映射盘素材根>', {});
        await wait(40);

        const overlay = host.document.body.querySelector('.root-alias-confirm-overlay');
        assert.ok(overlay, '应弹出真实黑金复用确认浮窗');
        assert.equal(calls.allowedRootsWrite.length, 0, 'M4: 弹窗打开前不得预写 allowed_roots');
        // M8 副标题必须为 <p class="root-alias-confirm-subtitle"> 而非被 !important 覆盖的 <span>
        const subtitle = overlay.querySelector('p.root-alias-confirm-subtitle');
        assert.ok(subtitle, 'M8: 副标题应使用 p.root-alias-confirm-subtitle 避开 .storage-settings-head span 覆盖');

        // 按 Esc 取消：零写入
        host.document.dispatchEvent(makeKeyEvent('Escape'));
        const cancelResult = await pendingCancel;
        assert.equal(cancelResult, null);
        assert.equal(calls.allowedRootsWrite.length, 0, 'M4: 取消后不得残留 allowed_roots 写入');
        assert.equal(calls.confirm.length, 0);
        assert.equal(calls.reindex.length, 0);

        // 2) 再次非原子手输并点击主按钮复用：直接 confirm + reindex，不走 POST /storage-settings/roots
        const pendingReuse = organize.attachPathToAssetBoard('', 'NAS 主库', '<映射盘素材根>', {});
        await wait(40);
        const overlay2 = host.document.body.querySelector('.root-alias-confirm-overlay');
        assert.ok(overlay2);
        const primaryBtn = overlay2.querySelector('[data-root-alias-confirm]');
        assert.ok(primaryBtn);
        overlay2.dispatchEvent(makeClickEvent(primaryBtn));

        const reused = await pendingReuse;
        assert.equal(reused?.id, 'local_extra_nas_unc');
        assert.equal(reused?.job_id, 'job_reindex_1');
        assert.equal(calls.allowedRootsWrite.length, 0, 'M4: 复用分支不得调用 POST /storage-settings/roots 产生双根');
        assert.equal(calls.confirm.length, 1);
        assert.equal(calls.confirm[0].expected_version, 7);
        assert.equal(calls.reindex.length, 1);
        assert.deepEqual(calls.reindex[0].roots, ['local_extra_nas_unc']);
    } finally {
        host.dispose();
    }
});

test('QIN-789 AC2/慢 300ms: 300ms 慢确认防重入、409 冲突展示错误且显式新建副本才走登记', async () => {
    let confirmMode = 'conflict_409';
    const { host, organize, calls } = await bootOrganizeHost({
        suggestions: async () => jsonRes({
            path: '<映射盘素材根>',
            revision: 9,
            candidates: [{
                storage_root_id: 'local_extra_active',
                name: '活跃 NAS 库',
                root_id: 'root_active_1',
                root_status: 'active',
                asset_count: 120,
            }],
        }),
        confirm: async () => {
            if (confirmMode === 'conflict_409') {
                return jsonRes({ detail: { code: 'VERSION_CONFLICT', message: '版本冲突' } }, 409);
            }
            await wait(300);
            return jsonRes({
                bound: true,
                restored: false,
                storage_root_id: 'local_extra_active',
                name: '活跃 NAS 库',
                root_id: 'root_active_1',
                root_status: 'active',
                revision: 10,
            });
        },
    });
    try {
        // 1) 409 冲突 -> 展示错误且解锁按钮 -> 切换 300ms 慢确认 -> 连续双击仅发 1 次请求
        const pending = organize.attachPathToAssetBoard('', 'NAS', '<映射盘素材根>', { atomicRegistration: true });
        await wait(40);
        const overlay = host.document.body.querySelector('.root-alias-confirm-overlay');
        const confirmBtn = overlay.querySelector('[data-root-alias-confirm]');

        overlay.dispatchEvent(makeClickEvent(confirmBtn));
        await wait(40);
        const errEl = overlay.querySelector('[data-root-alias-error]');
        assert.match(errEl.textContent, /409 版本冲突/);
        assert.equal(confirmBtn.disabled, false);

        confirmMode = 'slow_300ms';
        overlay.dispatchEvent(makeClickEvent(confirmBtn));
        await wait(20);
        assert.equal(confirmBtn.disabled, true, '300ms 慢确认期间按钮必须禁用防重入');
        // 忙碌期连击与按 Esc 均无效
        overlay.dispatchEvent(makeClickEvent(confirmBtn));
        host.document.dispatchEvent(makeKeyEvent('Escape'));
        assert.ok(host.document.body.querySelector('.root-alias-confirm-overlay'), '忙碌期 Esc 不得关闭弹窗');

        const source = await pending;
        assert.equal(source?.id, 'local_extra_active');
        assert.equal(calls.confirm.length, 2, '409 一次 + 300ms 慢确认双击去重一次');

        // 2) 用户显式点击「仍新建独立副本」才走新建登记
        const pendingNew = organize.attachPathToAssetBoard('', '独立副本', '<映射盘素材根>', { atomicRegistration: true });
        await wait(40);
        const overlayNew = host.document.body.querySelector('.root-alias-confirm-overlay');
        const createNewBtn = overlayNew.querySelector('[data-root-alias-create-new]');
        assert.ok(createNewBtn);
        overlayNew.dispatchEvent(makeClickEvent(createNewBtn));
        const created = await pendingNew;
        assert.equal(created?.job_id, 'job_reindex_1');
        assert.equal(calls.reindex.length, 2);
        assert.ok(calls.reindex[1]?.register_root, '显式新建副本应携带 register_root');
    } finally {
        host.dispose();
    }
});

test('QIN-789 M7/慢 2000ms: 外层关闭同步销毁内层孤儿弹窗，2000ms 慢建议取消后零幽灵弹窗，写后刷新失败不误报', async () => {
    let suggestDelayMs = 0;
    let reindexShouldFail = false;
    const { host, organize, deferredOrganize, calls } = await bootOrganizeHost({
        suggestions: async () => {
            if (suggestDelayMs > 0) await wait(suggestDelayMs);
            return jsonRes({
                path: '<映射盘素材根>',
                revision: 11,
                candidates: [{
                    storage_root_id: 'local_extra_ghost',
                    name: '慢响应库',
                    root_id: 'root_ghost_1',
                    root_status: 'removed',
                    asset_count: 50,
                }],
            });
        },
        confirm: async () => jsonRes({
            bound: true,
            restored: true,
            storage_root_id: 'local_extra_ghost',
            name: '慢响应库',
            root_id: 'root_ghost_1',
            root_status: 'active',
            revision: 12,
        }),
        reindex: async () => {
            if (reindexShouldFail) {
                return jsonRes({ detail: { code: 'REINDEX_FAILED', message: '后台索引队列忙' } }, 503);
            }
            return jsonRes({ job_id: 'job_ok_1' }, 202);
        },
    });
    try {
        // 场景 A：内层弹窗打开时关闭外层 -> 内层立刻销毁，外层 Promise 立即收敛，零 confirm/reindex
        deferredOrganize.openBoardSourceModal();
        const pathInput = host.document.getElementById('boardSourcePath');
        const nameInput = host.document.getElementById('boardSourceName');
        assert.ok(pathInput && nameInput);
        pathInput.value = '<映射盘素材根>';
        nameInput.value = '慢响应库';

        const pOuter1 = deferredOrganize.confirmBoardSource({ atomicRegistration: true });
        await wait(50);
        assert.ok(host.document.body.querySelector('.root-alias-confirm-overlay'), '内层复用弹窗应已挂载');

        deferredOrganize.closeBoardSourceModal();
        await pOuter1;
        assert.equal(host.document.body.querySelector('.root-alias-confirm-overlay'), null, 'M7: 外层关闭必须同步销毁内层弹窗');
        assert.equal(calls.confirm.length, 0);
        assert.equal(calls.reindex.length, 0);

        // 场景 B：2000ms 慢建议期间关闭外层 -> 等待超过 2000ms 后绝不弹出幽灵弹窗
        suggestDelayMs = 2000;
        deferredOrganize.openBoardSourceModal();
        host.document.getElementById('boardSourcePath').value = '<映射盘素材根>';
        host.document.getElementById('boardSourceName').value = '慢响应库';
        const pOuter2 = deferredOrganize.confirmBoardSource({ atomicRegistration: true });
        await wait(150);
        deferredOrganize.closeBoardSourceModal();
        await pOuter2;
        await wait(2050);
        assert.equal(host.document.body.querySelector('.root-alias-confirm-overlay'), null, 'M7: 2000ms 慢建议迟到不得弹出幽灵弹窗');
        assert.equal(calls.confirm.length, 0);
        assert.equal(calls.reindex.length, 0);

        // 场景 C：confirm 成功但随后 reindex 失败 -> 不得把已成功的复用误报成失败异常，须返回带 refreshWarning 的 source
        suggestDelayMs = 0;
        reindexShouldFail = true;
        const pWarn = organize.attachPathToAssetBoard('', '慢响应库', '<映射盘素材根>', { atomicRegistration: true });
        await wait(40);
        const overlayWarn = host.document.body.querySelector('.root-alias-confirm-overlay');
        overlayWarn.dispatchEvent(makeClickEvent(overlayWarn.querySelector('[data-root-alias-confirm]')));
        const resWarn = await pWarn;
        assert.equal(resWarn?.id, 'local_extra_ghost');
        assert.match(String(resWarn?.refreshWarning || ''), /已关联\/恢复已有根.*增量索引失败/);
    } finally {
        host.dispose();
    }
});
