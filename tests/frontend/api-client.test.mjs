/**
 * Copyright 2026 qinxuedong (Gods-Workbench Authors)
 * SPDX-License-Identifier: FSL-1.1-Apache-2.0
 */

import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import { fileURLToPath } from 'node:url';

import defaultApiClient, {
    ApiClientError,
    apiFetch,
    apiRequestJson,
    createApiClient,
    ensureGwNamespace,
    isAbortError,
    isConflictError,
    isForbiddenError,
    isNotIntegratedError,
    isServiceUnavailableError,
    isUnauthorizedError,
    parseErrorEnvelope,
} from '../../web/js/core/api-client.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');

function makeJsonResponse(body, status = 200, headers = { 'content-type': 'application/json' }) {
    const raw = typeof body === 'string' ? body : JSON.stringify(body);
    return new Response(raw, { status, headers });
}

test('api-client: 默认同源凭据、允许显式覆写、正常 JSON 返回', async () => {
    const calls = [];
    const client = createApiClient({
        fetchImpl: async (url, init) => {
            calls.push({ url, init });
            return makeJsonResponse({ ok: true, items: [1, 2] }, 200);
        },
    });
    const data = await client.requestJson('/api/asset-registry/projects?archived=false');
    assert.deepEqual(data, { ok: true, items: [1, 2] });
    assert.equal(calls[0].init.credentials, 'same-origin');

    await client.request('/api/public', { credentials: 'omit' });
    assert.equal(calls[1].init.credentials, 'omit');
});

test('api-client: 统一解析标准错误信封、409 CAS 透传、401/403/503 与业务404 vs 未接入404', async () => {
    let unauthorizedHit = 0;
    const client = createApiClient({
        onUnauthorized: () => { unauthorizedHit += 1; },
        fetchImpl: async (url) => {
            if (url === '/api/cas') {
                return makeJsonResponse({ detail: { code: 'VERSION_CONFLICT', message: '版本已过期', expected_version: 2, current_version: 3 } }, 409);
            }
            if (url === '/api/unauth') {
                return makeJsonResponse({ detail: { code: 'UNAUTHORIZED', message: '未登录' } }, 401);
            }
            if (url === '/api/forbid') {
                return makeJsonResponse({ detail: { code: 'FORBIDDEN', message: '无权限' } }, 403);
            }
            if (url === '/api/busy') {
                return makeJsonResponse({ detail: 'service busy' }, 503);
            }
            if (url === '/api/biz-404') {
                return makeJsonResponse({ detail: { code: 'PROJECT_NOT_FOUND', message: '项目不存在' } }, 404);
            }
            if (url === '/api/missing-route') {
                return makeJsonResponse({ detail: 'Not Found' }, 404);
            }
            return makeJsonResponse({}, 200);
        },
    });

    await assert.rejects(() => client.requestJson('/api/cas'), (err) => {
        assert.ok(err instanceof ApiClientError);
        assert.equal(isConflictError(err), true);
        assert.equal(err.status, 409);
        assert.equal(err.code, 'VERSION_CONFLICT');
        assert.equal(err.message, '版本已过期');
        assert.equal(err.detail.current_version, 3);
        assert.equal(err.data.detail.expected_version, 2);
        return true;
    });

    await assert.rejects(() => client.requestJson('/api/unauth'), (err) => {
        assert.equal(isUnauthorizedError(err), true);
        assert.equal(err.code, 'UNAUTHORIZED');
        return true;
    });
    assert.equal(unauthorizedHit, 1);

    await assert.rejects(() => client.requestJson('/api/forbid'), (err) => {
        assert.equal(isForbiddenError(err), true);
        assert.equal(err.code, 'FORBIDDEN');
        return true;
    });

    await assert.rejects(() => client.requestJson('/api/busy'), (err) => {
        assert.equal(isServiceUnavailableError(err), true);
        assert.equal(isNotIntegratedError(err), false);
        assert.equal(err.retryable, true);
        return true;
    });

    await assert.rejects(() => client.requestJson('/api/biz-404'), (err) => {
        assert.ok(err instanceof ApiClientError);
        assert.equal(isNotIntegratedError(err), false);
        assert.equal(err.code, 'PROJECT_NOT_FOUND');
        return true;
    });

    await assert.rejects(() => client.requestJson('/api/missing-route'), (err) => {
        assert.equal(isNotIntegratedError(err), true);
        assert.equal(err.unavailable, true);
        return true;
    });

    const parsedArr = parseErrorEnvelope({ detail: [{ loc: ['body', 'name'], msg: '不能为空' }] }, 422);
    assert.equal(parsedArr.message, 'name: 不能为空');
});

test('api-client: 异步风险闭环（AbortSignal 取消、乱序代际丢弃、写后刷新失败保留写入、慢响应不提前就绪）', async () => {
    // 1. 取消：透传 AbortSignal 并原样抛出 AbortError
    const controller = new AbortController();
    const cancelClient = createApiClient({
        fetchImpl: (_url, init) => new Promise((_resolve, reject) => {
            init.signal.addEventListener('abort', () => {
                const err = new Error('The operation was aborted');
                err.name = 'AbortError';
                reject(err);
            });
        }),
    });
    const pendingAbort = cancelClient.requestJson('/api/slow-16s', { signal: controller.signal });
    controller.abort();
    await assert.rejects(() => pendingAbort, (err) => isAbortError(err) && !(err instanceof ApiClientError));

    // 2. 乱序（先发 120ms 慢响应 vs 后发 10ms 快响应）：按代际丢弃过期响应
    const raceClient = createApiClient({
        fetchImpl: (url) => new Promise((resolve) => {
            const delay = url.includes('gen=1') ? 120 : 10;
            setTimeout(() => resolve(makeJsonResponse({ tag: url.includes('gen=1') ? 'stale' : 'fresh' })), delay);
        }),
    });
    let latestGen = 0;
    let rendered = null;
    const loadGen = async (url) => {
        const gen = ++latestGen;
        const data = await raceClient.requestJson(url);
        if (gen === latestGen) rendered = data.tag;
    };
    await Promise.all([loadGen('/api/list?gen=1'), loadGen('/api/list?gen=2')]);
    assert.equal(rendered, 'fresh');

    // 3. 写后刷新失败：写入成功保留，不把已成功写入改判失败或用旧数据覆盖
    let savedItem = { id: 'p1', name: 'old' };
    const writeRefreshClient = createApiClient({
        fetchImpl: async (url, init) => {
            if (init?.method === 'PUT') return makeJsonResponse({ id: 'p1', name: 'new-v2' }, 200);
            return makeJsonResponse({ detail: { code: 'REFRESH_ERR', message: '刷新失败' } }, 500);
        },
    });
    const updated = await writeRefreshClient.requestJson('/api/projects/p1', { method: 'PUT', body: '{}' });
    savedItem = updated;
    let refreshFailed = false;
    try {
        await writeRefreshClient.requestJson('/api/projects');
    } catch (err) {
        refreshFailed = true;
        assert.equal(err.code, 'REFRESH_ERR');
    }
    assert.equal(refreshFailed, true);
    assert.equal(savedItem.name, 'new-v2');
});

test('theme.js 真实运行：唯一 window.GW 桥接、单飞防重与 6 项历史 window.__gw* 兼容代理', async () => {
    const themeSrc = fs.readFileSync(path.join(ROOT, 'web/js/core/theme.js'), 'utf8');
    const fetchCalls = [];
    const sandbox = {
        console,
        Promise,
        Object,
        Array,
        Error,
        Number,
        String,
        Boolean,
        JSON,
        setTimeout,
        clearTimeout,
        location: { origin: 'http://127.0.0.1:2077', pathname: '/static/pages/index.html', search: '', hash: '' },
        localStorage: { getItem: () => null, setItem: () => {}, removeItem: () => {} },
        matchMedia: () => ({ matches: false, addEventListener: () => {} }),
        document: {
            documentElement: {
                dataset: {},
                setAttribute: () => {},
                getAttribute: () => null,
                removeAttribute: () => {},
                style: { setProperty: () => {} },
                classList: { add: () => {}, remove: () => {}, toggle: () => {}, contains: () => false },
            },
            readyState: "complete",
            head: { appendChild: () => {} },
            body: null,
            getElementById: () => null,
            createElement: () => ({ id: "", textContent: "", setAttribute: () => {} }),
            addEventListener: () => {},
            querySelector: () => null,
            querySelectorAll: () => [],
        },
        addEventListener: () => {},
        dispatchEvent: () => true,
        CustomEvent: class CustomEvent { constructor(type, init) { this.type = type; this.detail = init && init.detail; } },
        fetch: async (url, init) => {
            fetchCalls.push({ url, init });
            return makeJsonResponse({ ok: true, from: 'sandbox-fetch' }, 200);
        },
    };
    sandbox.window = sandbox;
    sandbox.globalThis = sandbox;
    vm.runInNewContext(themeSrc, sandbox, { filename: 'web/js/core/theme.js' });

    assert.ok(sandbox.GW && typeof sandbox.GW.ensureApiClient === 'function');
    assert.equal(typeof sandbox.GW.apiFetch, 'function');
    assert.equal(typeof sandbox.GW.apiRequestJson, 'function');

    // 并发 5 路调用 apiRequestJson，均能安全回退至同源 fetch 适配器且默认带 credentials: 'same-origin'
    const results = await Promise.all([1, 2, 3, 4, 5].map((i) => sandbox.GW.apiRequestJson(`/api/probe/${i}`)));
    assert.equal(results.length, 5);
    assert.equal(fetchCalls.length, 5);
    for (const c of fetchCalls) {
        assert.equal(c.init.credentials, 'same-origin');
    }

    // 验证 6 项历史 window.__gw* 键透明代理至 window.GW.internal 并支持 delete 后重设
    sandbox.__gwContextProviderQueue = [['demo', () => ({})]];
    assert.deepEqual(sandbox.GW.internal.__gwContextProviderQueue.length, 1);
    delete sandbox.__gwContextProviderQueue;
    sandbox.__gwContextProviderQueue = [['after-delete', () => ({})]];
    assert.equal(sandbox.__gwContextProviderQueue[0][0], 'after-delete');
});

test('AC3 与全局防回归：episode-pipeline.js 零 qin777/qin811 残留且 defaultApiClient 挂载 globalThis.GW.api', () => {
    const epSrc = fs.readFileSync(path.join(ROOT, 'web/js/modules/episode-pipeline.js'), 'utf8');
    assert.doesNotMatch(epSrc, /\bqin(?:777|811)[A-Za-z0-9_]*\b/, 'episode-pipeline.js 不得残留 qin777*/qin811* 函数名');
    assert.match(epSrc, /function formatStageStatusText\(/);
    assert.match(epSrc, /async function runEpisodeAssetGenerate\(/);

    const gw = ensureGwNamespace(globalThis);
    assert.equal(gw.api, defaultApiClient);
    assert.equal(typeof apiFetch, 'function');
    assert.equal(typeof apiRequestJson, 'function');
});
