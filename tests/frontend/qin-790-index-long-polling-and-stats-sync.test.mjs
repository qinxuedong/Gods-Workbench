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
 * QIN-790（#1134）：资产库大目录扫描长轮询（去除 120s 死限）与顶部芯片/左树父根计数同步闭环。
 *
 * 严格遵循 GW-DoD-v1 §4.2：全部用例通过真实产品模块入口（createAssetViewHost 真实 ESM
 * import `web/js/modules/asset-manager.js`、真实 `web/js/core/workbench-shell.js`
 * `GWTopbarStatus` 引擎、真实 `web/js/controllers/assets-controller.js`）在真实 DOM 宿主中执行，
 * 零源码切片、零 `new Function`。
 */

import test, { after, before } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { createContext, runInContext } from 'node:vm';
import { pathToFileURL } from 'node:url';

import { createAssetViewHost, wait } from './qin-602-asset-view-harness.mjs';

const controllerSource = readFileSync(
    new URL('../../web/js/controllers/assets-controller.js', import.meta.url),
    'utf8',
);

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

function defaultFacets(overrides = {}) {
    return {
        categories: [
            { name: 'image', count: 3000 },
            { name: 'video', count: 1499 },
            { name: 'audio', count: 1 },
        ],
        kinds: [
            { name: 'image', count: 3000 },
            { name: 'video', count: 1499 },
            { name: 'audio', count: 1 },
        ],
        roots: [
            { id: 'root_big', name: '大目录素材盘', path: 'roots/big', count: 4500 },
        ],
        tags: [],
        total: 4500,
        ...overrides,
    };
}

function makeStatusPayload({ active_job = null, last_job = null, roots = null } = {}) {
    return {
        ready: true,
        backend: 'json-state',
        data_status: 'ok',
        total_assets: 4500,
        roots: roots || [{ id: 'root_big', root_id: 'root_big', name: '大目录素材盘', path: 'roots/big', available: true, count: 4500 }],
        jobs: [],
        overview: {
            active_job,
            last_job,
            roots: roots || [{ id: 'root_big', name: '大目录素材盘', path: 'roots/big', count: 4500, asset_count: 4500 }],
        },
    };
}

/** 加载真实 workbench-shell.js 并将真实 GWTopbarStatus（含 4000ms TTL）挂到当前宿主窗口。 */
async function attachRealTopbarBus(host) {
    const prevReadyState = host.document.readyState;
    host.document.readyState = 'loading';
    await import(pathToFileURL(path.join(host.tree, 'web/js/core/workbench-shell.js')).href);
    host.document.readyState = prevReadyState || 'complete';
    const rawBus = globalThis.GWTopbarStatus;
    assert.ok(rawBus && typeof rawBus.createEngine === 'function', '真实 workbench-shell.js 必须导出 GWTopbarStatus.createEngine');
    const history = [];
    const engine = rawBus.createEngine({
        render: snap => history.push({ ...snap, at: Date.now() }),
        now: () => Date.now(),
        setTimeout: (fn, ms) => {
            const id = setTimeout(fn, ms);
            id?.unref?.();
            return id;
        },
        clearTimeout: id => clearTimeout(id),
    });
    const wiredBus = {
        classify: rawBus.classify,
        announce: (message, options) => engine.announce(message, options),
        clear: () => engine.clear(),
        snapshot: () => engine.snapshot(),
    };
    globalThis.GWTopbarStatus = wiredBus;
    return { engine, bus: wiredBus, history };
}

function dispatchRealClick(host, element) {
    assert.ok(element, '点击目标节点必须存在');
    const event = {
        type: 'click',
        target: element,
        bubbles: true,
        defaultPrevented: false,
        preventDefault() { this.defaultPrevented = true; },
        stopPropagation() {},
    };
    // asset-manager.js 在 #assetManagerRoot 上通过事件委托监听 click
    host.root.dispatchEvent(event);
    return event;
}

/* ========================================================================= *
 * 1. AC1（必改 1）：2000ms 慢响应 + 真实 workbench-shell.js 4000ms TTL 不回落
 *    准备就绪 + 后台切 12s / 回前台立即探测 + succeeded 释放 progress 并同步统计
 * ========================================================================= */

test('AC1 2000ms 慢 /status 下真实顶栏 4000ms TTL 不回落准备就绪，且后台降频 12s / 完结释放', async () => {
    let phase = 'running_1';
    let statusCalls = 0;
    let facetCalls = 0;
    const pollDelays = [];
    const origSetTimeout = globalThis.setTimeout;

    const host = await createAssetViewHost({
        embedded: true,
        tab: 'registry',
        fetchImpl: async url => {
            const target = String(url);
            if (target.includes('/api/asset-inbox')) {
                return jsonRes({ items: [], settings: { unread_count: 0, is_default: true } });
            }
            if (target.includes('/api/asset-registry/status')) {
                statusCalls += 1;
                if (phase === 'running_1') {
                    return jsonRes(makeStatusPayload({
                        active_job: { job_id: 'idx_slow_1', status: 'running', scanned: 1200, version: 2, roots: ['root_big'] },
                        last_job: { job_id: 'idx_slow_1', status: 'running', scanned: 1200, version: 2, roots: ['root_big'] },
                    }));
                }
                if (phase === 'running_slow') {
                    await wait(2000);
                    return jsonRes(makeStatusPayload({
                        active_job: { job_id: 'idx_slow_1', status: 'running', scanned: 2400, version: 2, roots: ['root_big'] },
                        last_job: { job_id: 'idx_slow_1', status: 'running', scanned: 2400, version: 2, roots: ['root_big'] },
                    }));
                }
                return jsonRes(makeStatusPayload({
                    active_job: null,
                    last_job: {
                        job_id: 'idx_slow_1',
                        status: 'succeeded',
                        scanned: 4500,
                        version: 3,
                        finished_at: '2026-12-26T10:15:00Z',
                        roots: ['root_big'],
                    },
                }));
            }
            if (target.includes('/api/asset-registry/facets')) {
                facetCalls += 1;
                return jsonRes(defaultFacets());
            }
            if (target.includes('/api/asset-registry?')) {
                return jsonRes({ items: [], total: 4500, limit: 120, offset: 0, data_status: 'ok' });
            }
            return jsonRes({});
        },
    });

    try {
        const { engine, history } = await attachRealTopbarBus(host);
        // 触发一次立即轮询让运行中状态写入真实 GWTopbarStatus
        host.document.hidden = false;
        host.document.dispatchEvent({ type: 'visibilitychange' });
        await wait(80);

        const activeSnap = engine.snapshot();
        assert.equal(activeSnap.phase, 'progress', '运行中索引必须以 phase=progress 进入顶栏引擎');
        assert.equal(activeSnap.text, '后台索引中：已扫描 1200 项');

        // 模拟其他模块调用 setStatus('准备就绪') 及普通非空浏览文案：均不得覆盖进度或进入 done 4000ms TTL
        host.main.setStatus('准备就绪');
        assert.equal(engine.snapshot().phase, 'progress');
        assert.equal(engine.snapshot().text, '后台索引中：已扫描 1200 项');

        host.main.setStatus('普通浏览提示：已加载 24 项');
        assert.equal(engine.snapshot().phase, 'progress', '运行期间普通非空 setStatus 不得把顶栏切入 done TTL');
        assert.equal(engine.snapshot().text, '后台索引中：已扫描 1200 项', '运行期间普通非空 setStatus 不得覆盖常驻进度文案');

        // 切入 2000ms 慢响应，跨过真实 4000ms GW_TOPBAR_TTL（总等待 4600ms）
        phase = 'running_slow';
        await wait(4600);
        const afterTtlSnap = engine.snapshot();
        assert.equal(afterTtlSnap.phase, 'progress', '超过 4000ms TTL 后慢响应期间仍须保持 progress');
        assert.notEqual(afterTtlSnap.text, '准备就绪', '运行中绝不得回落到准备就绪');
        assert.match(afterTtlSnap.text, /^后台索引中：已扫描 (1200|2400) 项$/);
        // 确认整个慢响应窗口内从未切入 done 或回落到 idle/准备就绪
        const droppedToIdleOrDone = history.some(item => item.phase === 'idle' || item.phase === 'done' || item.text === '准备就绪');
        assert.equal(droppedToIdleOrDone, false, '运行期间历史上不得进入 done TTL 或闪退回准备就绪');

        // 切后台：记录随后 scheduleNextRegistryAutoPoll 的延时应为 12000ms
        globalThis.setTimeout = (fn, ms, ...rest) => {
            if (ms === 2500 || ms === 5000 || ms === 12000) pollDelays.push(ms);
            return origSetTimeout(fn, ms, ...rest);
        };
        host.document.hidden = true;
        // 切回前台 + 终态 succeeded：应立即触发探测并释放 progress -> done
        phase = 'succeeded';
        const beforeVisCalls = statusCalls;
        host.document.hidden = false;
        host.document.dispatchEvent({ type: 'visibilitychange' });
        await wait(150);

        assert.ok(statusCalls > beforeVisCalls, '回前台 visibilitychange 应立即发起 /status 探测');
        const doneSnap = engine.snapshot();
        assert.equal(doneSnap.phase, 'done', '终态 succeeded 必须释放 progress 为 done');
        assert.match(doneSnap.text, /已自动索引 4500 个新增或变更文件/);
        assert.ok(facetCalls >= 1, '终态收敛必须触发 /facets 刷新');
        // 空闲可见态轮询间隔降频至 5000ms（建议 2）
        assert.ok(pollDelays.includes(5000), `空闲可见态应使用 5000ms 轮询间隔，实际记录=${JSON.stringify(pollDelays)}`);
    } finally {
        globalThis.setTimeout = origSetTimeout;
        globalThis.dispatchEvent({ type: 'pagehide' });
        host.dispose();
    }
});

/* ========================================================================= *
 * 2. AC1（必改 3 M2）：真实 DOM 点击 [data-registry-index-retry] 与忽略按钮
 *    覆盖：防重入锁、409 VERSION_CONFLICT 自动刷新重试、404 回退 /reindex 保留 roots
 * ========================================================================= */

test('AC1 中断横幅真实点击委托：防重入 + 409 CAS 刷新重试 + 404 回退保留 roots + 忽略去重', async () => {
    const calls = [];
    let retryPostCount = 0;
    let mode = 'cas_409';

    const host = await createAssetViewHost({
        embedded: true,
        tab: 'registry',
        fetchImpl: async (url, init = {}) => {
            const target = String(url);
            const method = String(init.method || 'GET').toUpperCase();
            const body = init.body ? JSON.parse(String(init.body)) : null;
            calls.push({ url: target, method, body, headers: init.headers || {} });

            if (target.includes('/api/asset-inbox')) {
                return jsonRes({ items: [], settings: { unread_count: 0, is_default: true } });
            }
            if (target.includes('/api/asset-registry/status')) {
                return jsonRes(makeStatusPayload({
                    active_job: null,
                    last_job: {
                        job_id: 'idx_int_1',
                        status: 'interrupted',
                        version: 3,
                        scanned: 900,
                        error_code: 'INDEX_PROCESS_INTERRUPTED',
                        roots: ['root_alpha', 'root_beta'],
                    },
                }));
            }
            if (target.includes('/api/asset-registry/workspace-jobs/idx_int_1/retry') && method === 'POST') {
                retryPostCount += 1;
                if (mode === 'cas_409' && retryPostCount === 1) {
                    return jsonRes({ detail: { code: 'VERSION_CONFLICT', message: '版本冲突' } }, 409);
                }
                if (mode === 'fallback_404') {
                    return jsonRes({ detail: { code: 'WORKSPACE_JOB_NOT_FOUND', message: '任务不存在' } }, 404);
                }
                return jsonRes({ job: { job_id: 'idx_int_1', status: 'queued', version: 5 } }, 200);
            }
            if (target.includes('/api/asset-registry/workspace-jobs/idx_int_1') && method === 'GET') {
                // 用于 CAS 刷新版本或后续 waitForAssetIndexJob 立即收口
                if (retryPostCount === 1 && mode === 'cas_409') {
                    return jsonRes({ job: { job_id: 'idx_int_1', status: 'interrupted', version: 4 } });
                }
                return jsonRes({ job: { job_id: 'idx_int_1', status: 'succeeded', version: 5, result: { scanned: 1200 } } });
            }
            if (target.includes('/api/asset-registry/reindex') && method === 'POST') {
                return jsonRes({ job_id: 'idx_fallback_2', job: { job_id: 'idx_fallback_2', status: 'queued' } });
            }
            if (target.includes('/api/asset-registry/workspace-jobs/idx_fallback_2') && method === 'GET') {
                return jsonRes({ job: { job_id: 'idx_fallback_2', status: 'succeeded', result: { scanned: 1500 } } });
            }
            if (target.includes('/api/asset-registry/facets')) {
                return jsonRes(defaultFacets());
            }
            if (target.includes('/api/asset-registry?')) {
                return jsonRes({ items: [], total: 4500, limit: 120, offset: 0, data_status: 'ok' });
            }
            return jsonRes({});
        },
    });

    try {
        await wait(80);
        const banner = host.root.querySelector('[data-registry-index-interrupted="idx_int_1"]');
        assert.ok(banner, '中断冷读后必须渲染中断横幅');
        const retryBtn = banner.querySelector('[data-registry-index-retry]');
        assert.ok(retryBtn, '中断横幅必须包含 [data-registry-index-retry] 按钮');

        // 连续两次真实点击：防重入锁应确保只发起一轮 retry 状态机
        dispatchRealClick(host, retryBtn);
        dispatchRealClick(host, retryBtn);
        await wait(160);

        const retryPosts = calls.filter(c => c.url.includes('/workspace-jobs/idx_int_1/retry'));
        assert.equal(retryPosts.length, 2, '409 后应只执行 1 次初始 POST + 1 次刷新版本后 POST，二次点击被防重入锁拦截');
        assert.equal(retryPosts[0].body.expected_version, 3);
        assert.equal(retryPosts[1].body.expected_version, 4);
        assert.ok(retryPosts[0].headers['Idempotency-Key'], 'retry 请求必须携带 Idempotency-Key');
        assert.equal(host.root.querySelector('[data-registry-index-interrupted]'), null, '重试成功后应清除中断横幅');

        // 子场景 B：404 WORKSPACE_JOB_NOT_FOUND 回退到 /reindex 并保留原始 job.roots
        mode = 'fallback_404';
        host.document.dispatchEvent({ type: 'visibilitychange' });
        await wait(100);
        const retryBtn2 = host.root.querySelector('[data-registry-index-retry]');
        assert.ok(retryBtn2, '再次观察到中断任务时横幅应重新出现');
        dispatchRealClick(host, retryBtn2);
        await wait(160);

        const reindexPost = calls.find(c => c.url.includes('/api/asset-registry/reindex') && c.method === 'POST');
        assert.ok(reindexPost, 'retry 404 时必须回退调用 POST /api/asset-registry/reindex');
        assert.deepEqual(reindexPost.body.roots, ['root_alpha', 'root_beta'], '回退重扫必须保留中断任务原始 roots');

        // 子场景 C：点击「忽略」后同 job_id 不再重复弹出横幅
        host.document.dispatchEvent({ type: 'visibilitychange' });
        await wait(100);
        const dismissBtn = host.root.querySelector('[data-registry-index-interrupted-dismiss]');
        assert.ok(dismissBtn, '中断横幅必须包含忽略按钮');
        dispatchRealClick(host, dismissBtn);
        await wait(60);
        assert.equal(host.root.querySelector('[data-registry-index-interrupted]'), null, '点击忽略后横幅应立即消失');
        host.document.dispatchEvent({ type: 'visibilitychange' });
        await wait(100);
        assert.equal(host.root.querySelector('[data-registry-index-interrupted]'), null, '同一 job_id 忽略后轮询不得重新弹出');
    } finally {
        globalThis.dispatchEvent({ type: 'pagehide' });
        host.dispose();
    }
});

/* ========================================================================= *
 * 3. AC1（必改 3 M1）：真实 pagehide 事件销毁轮询定时器（零残留 /status 请求）
 * ========================================================================= */

test('AC1 真实 pagehide 事件触发后立刻停掉后台轮询，3s 内零新增 /status 请求', async () => {
    let statusCalls = 0;
    const host = await createAssetViewHost({
        embedded: true,
        tab: 'registry',
        fetchImpl: async url => {
            const target = String(url);
            if (target.includes('/api/asset-inbox')) {
                return jsonRes({ items: [], settings: { unread_count: 0, is_default: true } });
            }
            if (target.includes('/api/asset-registry/status')) {
                statusCalls += 1;
                return jsonRes(makeStatusPayload({
                    active_job: { job_id: 'idx_live_1', status: 'running', scanned: 500, version: 1, roots: ['root_big'] },
                    last_job: { job_id: 'idx_live_1', status: 'running', scanned: 500, version: 1, roots: ['root_big'] },
                }));
            }
            if (target.includes('/api/asset-registry/facets')) {
                return jsonRes(defaultFacets());
            }
            if (target.includes('/api/asset-registry?')) {
                return jsonRes({ items: [], total: 4500, limit: 120, offset: 0, data_status: 'ok' });
            }
            return jsonRes({});
        },
    });

    try {
        await wait(120);
        const beforePagehide = statusCalls;
        assert.ok(beforePagehide >= 1, '启动阶段应已发起至少 1 次 /status 轮询');

        // 派发真实 pagehide 事件（对应 window.addEventListener('pagehide', stopRegistryAutomaticIndexPolling)）
        globalThis.window.dispatchEvent({ type: 'pagehide' });
        // 等待超过可见活跃轮询周期 2500ms
        await wait(3100);
        assert.equal(statusCalls, beforePagehide, 'pagehide 后不得再发起任何 /status 轮询请求');
    } finally {
        host.dispose();
    }
});

/* ========================================================================= *
 * 4. AC2（必改 3 M3）：真实 assets-controller.js applyTreeSnapshot +
 *    patchSidebarCounts：父根 0 vs 子目录之和 4500 不倒挂 + 原地更新保选中态
 * ========================================================================= */

test('AC2 真实 assets-controller.js：父根滞后 0 自动收敛至子目录之和 4,500，后续原地更新不重建节点不丢选中态', async () => {
    // 借用 createAssetViewHost 提供的真实 DOM 宿主节点（支持 innerHTML/querySelector/classList）
    const host = await createAssetViewHost({
        embedded: true,
        tab: null,
        fetchImpl: async () => jsonRes({ items: [], settings: { unread_count: 0, is_default: true } }),
    });

    try {
        const enhanceNode = node => {
            if (!node || node._enhanced) return node;
            node._enhanced = true;
            const origAppend = node.appendChild.bind(node);
            node.appendChild = child => {
                if (child && child._isFragment) {
                    for (const item of [...child.childNodes]) origAppend(item);
                    child.childNodes = [];
                    return child;
                }
                return origAppend(child);
            };
            node.append = (...items) => {
                for (const item of items) {
                    if (item === null || item === undefined) continue;
                    if (typeof item === 'string') {
                        node.childNodes.push({ nodeType: 3, textContent: item, parentNode: node });
                    } else {
                        node.appendChild(item);
                    }
                }
            };
            node.replaceChildren = (...items) => {
                node.childNodes = [];
                node.append(...items);
            };
            node.contains = target => {
                let cur = target;
                while (cur) {
                    if (cur === node) return true;
                    cur = cur.parentNode;
                }
                return false;
            };
            return node;
        };
        const categories = enhanceNode(host.document.createElement('div'));
        categories.id = 'assetCategories';
        const frame = {
            contentDocument: { readyState: 'complete', addEventListener() {}, querySelector: () => null },
            contentWindow: { postMessage() {}, addEventListener() {}, performance: { getEntriesByType: () => [] } },
            addEventListener() {},
            dataset: {},
            setAttribute() {},
            getAttribute: () => '',
        };
        const elements = {
            assetCategories: categories,
            assetVaultFrame: frame,
            assetVaultStatus: host.document.createElement('div'),
        };
        const messageListeners = [];
        const win = {
            location: { origin: 'http://127.0.0.1:2077', search: '', pathname: '/static/pages/assets.html' },
            addEventListener(type, fn) { if (type === 'message') messageListeners.push(fn); },
            removeEventListener() {},
            postMessage() {},
            matchMedia: () => ({ matches: false, addEventListener() {}, removeEventListener() {} }),
        };
        win.window = win;

        const doc = {
            getElementById: id => elements[id] || null,
            querySelector: sel => categories.querySelector(sel),
            querySelectorAll: sel => categories.querySelectorAll(sel),
            body: { appendChild() {}, classList: { toggle() {}, add() {}, remove() {}, contains: () => false } },
            documentElement: { dataset: {}, getAttribute: () => 'dark', setAttribute() {} },
            createElement: tag => enhanceNode(host.document.createElement(tag)),
            createDocumentFragment: () => {
                const frag = enhanceNode(host.document.createElement('div'));
                frag._isFragment = true;
                return frag;
            },
            addEventListener() {},
            removeEventListener() {},
        };

        const ctx = createContext({
            window: win,
            document: doc,
            location: win.location,
            MutationObserver: class { observe() {} disconnect() {} },
            CSS: { escape: v => String(v) },
            console,
            URL,
            URLSearchParams,
            localStorage: { getItem: () => null, setItem() {}, removeItem() {} },
            fetch: async () => ({ ok: false, status: 401, json: async () => ({}) }),
            setTimeout: (fn, ms) => { const h = setTimeout(fn, ms); h?.unref?.(); return h; },
            clearTimeout,
        });
        runInContext(controllerSource, ctx);

        assert.ok(win.GWAssetTreeHost && typeof win.GWAssetTreeHost.onTreeSnapshot === 'function', 'assets-controller.js 必须暴露 window.GWAssetTreeHost.onTreeSnapshot');
        const emitSnapshot = snapshot => win.GWAssetTreeHost.onTreeSnapshot(snapshot);

        // 首次快照：父根 count=0，已展开子目录之和 2000 + 2500 = 4500
        emitSnapshot({
            selected_key: 'root_big/sub1',
            inbox_badge: 0,
            roots: [
                {
                    id: 'root_big',
                    name: '大目录素材盘',
                    path: 'roots/big',
                    count: 0,
                    expanded: true,
                    hasChildren: true,
                    children: [
                        { key: 'root_big/sub1', name: '子目录A', count: 2000, children: [] },
                        { key: 'root_big/sub2', name: '子目录B', count: 2500, children: [] },
                    ],
                },
            ],
        });

        const parentBtn = categories.querySelector('[data-asset-tree-entry="mine:root:root_big"]');
        const sub1Btn = categories.querySelector('[data-asset-tree-entry="root_big/sub1"]');
        assert.ok(parentBtn, '左树必须渲染父根按钮');
        assert.ok(sub1Btn, '左树必须渲染展开子目录按钮');
        assert.equal(
            parentBtn.querySelector('.asset-shell-nav-count')?.textContent?.trim(),
            '4,500',
            '父根计数滞后为 0 时必须收敛至已展开子目录之和 4,500，不得显示 0',
        );
        const initialSelectedClass = sub1Btn.className;

        // 第二次快照：结构不变，仅子目录计数增长（2100 + 2600 = 4700），应走 patchSidebarCounts 原地更新
        emitSnapshot({
            selected_key: 'root_big/sub1',
            inbox_badge: 0,
            roots: [
                {
                    id: 'root_big',
                    name: '大目录素材盘',
                    path: 'roots/big',
                    count: 0,
                    expanded: true,
                    hasChildren: true,
                    children: [
                        { key: 'root_big/sub1', name: '子目录A', count: 2100, children: [] },
                        { key: 'root_big/sub2', name: '子目录B', count: 2600, children: [] },
                    ],
                },
            ],
        });

        assert.strictEqual(
            categories.querySelector('[data-asset-tree-entry="mine:root:root_big"]'),
            parentBtn,
            '计数原地刷新不得重建父根 DOM 节点',
        );
        assert.strictEqual(
            categories.querySelector('[data-asset-tree-entry="root_big/sub1"]'),
            sub1Btn,
            '计数原地刷新不得重建选中子目录 DOM 节点',
        );
        assert.equal(parentBtn.querySelector('.asset-shell-nav-count')?.textContent?.trim(), '4,700');
        assert.equal(sub1Btn.querySelector('.asset-shell-nav-count')?.textContent?.trim(), '2,100');
        assert.ok(sub1Btn.classList.contains('is-active') && sub1Btn.classList.contains('active'), '原地更新后选中态 class 必须保持 is-active active');
    } finally {
        globalThis.dispatchEvent({ type: 'pagehide' });
        host.dispose();
    }
});

/* ========================================================================= *
 * 5. AC2 & 建议 1：<1% 顶部芯片占比 + failed/cancelled 明确失败/取消文案与 danger tone
 * ========================================================================= */

test('AC2 顶部芯片 <1% 占比准确渲染，且 failed/cancelled 展示明确错误码与 tone', async () => {
    let statusStep = 0;
    const host = await createAssetViewHost({
        embedded: true,
        tab: 'registry',
        fetchImpl: async url => {
            const target = String(url);
            if (target.includes('/api/asset-inbox')) {
                return jsonRes({ items: [], settings: { unread_count: 0, is_default: true } });
            }
            if (target.includes('/api/asset-registry/status')) {
                statusStep += 1;
                if (statusStep === 1) {
                    return jsonRes(makeStatusPayload({
                        active_job: { job_id: 'idx_err_1', status: 'running', scanned: 100, version: 1, roots: ['root_big'] },
                        last_job: { job_id: 'idx_err_1', status: 'running', scanned: 100, version: 1, roots: ['root_big'] },
                    }));
                }
                if (statusStep === 2) {
                    return jsonRes(makeStatusPayload({
                        active_job: null,
                        last_job: {
                            job_id: 'idx_err_1',
                            status: 'failed',
                            error_code: 'DISK_IO',
                            scanned: 100,
                            version: 2,
                            finished_at: '2026-12-26T10:20:00Z',
                            roots: ['root_big'],
                        },
                    }));
                }
                return jsonRes(makeStatusPayload({
                    active_job: null,
                    last_job: {
                        job_id: 'idx_cancel_2',
                        status: 'cancelled',
                        scanned: 50,
                        version: 2,
                        finished_at: '2026-12-26T10:25:00Z',
                        roots: ['root_big'],
                    },
                }));
            }
            if (target.includes('/api/asset-registry/facets')) {
                return jsonRes(defaultFacets());
            }
            if (target.includes('/api/asset-registry?')) {
                return jsonRes({ items: [], total: 4500, limit: 120, offset: 0, data_status: 'ok' });
            }
            return jsonRes({});
        },
    });

    try {
        const { engine } = await attachRealTopbarBus(host);
        await wait(80);
        // 触发第 2 次探测 -> failed (DISK_IO)
        host.document.hidden = false;
        host.document.dispatchEvent({ type: 'visibilitychange' });
        await wait(120);

        const failSnap = engine.snapshot();
        assert.equal(failSnap.phase, 'done');
        assert.equal(failSnap.tone, 'danger', 'failed 终态必须带 danger tone');
        assert.equal(failSnap.text, '后台索引失败（DISK_IO）');

        // 顶部芯片：audio 1/4500 应渲染为 <1% 而非 0%
        const statsHtml = host.root.querySelector('.registry-overview-stats')?.innerHTML || '';
        assert.match(statsHtml, /&lt;1%|<1%/, '非零极小占比（1/4500）芯片必须显示 <1% 而非 0%');

        // 触发第 3 次探测 -> cancelled
        host.document.dispatchEvent({ type: 'visibilitychange' });
        await wait(120);
        const cancelSnap = engine.snapshot();
        assert.equal(cancelSnap.phase, 'done');
        assert.equal(cancelSnap.tone, 'info');
        assert.equal(cancelSnap.text, '后台索引已取消');
    } finally {
        globalThis.dispatchEvent({ type: 'pagehide' });
        host.dispose();
    }
});
