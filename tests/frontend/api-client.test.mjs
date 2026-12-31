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

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const ROOT = path.resolve(__dirname, '../..');

function makeJsonResponse(payload, status = 200, headers = { 'content-type': 'application/json' }) {
    const raw = typeof payload === 'string' ? payload : JSON.stringify(payload);
    return new Response(raw, { status, headers });
}

test('api-client: 默认同源凭据、允许显式覆写、正常 JSON 返回', async () => {
    const calls = [];
    const client = createApiClient({
        fetchImpl: async (url, init) => {
            calls.push({ url, init });
            return makeJsonResponse({ ok: true, id: 'proj-1' }, 200);
        },
    });

    const data = await client.requestJson('/api/projects');
    assert.deepEqual(data, { ok: true, id: 'proj-1' });
    assert.equal(calls.length, 1);
    assert.equal(calls[0].init.credentials, 'same-origin');

    await client.fetch('/api/public', { credentials: 'omit', method: 'GET' });
    assert.equal(calls[1].init.credentials, 'omit');
});

test('api-client: 统一解析标准错误信封、422 校验数组、409 CAS 透传、401 onUnauthorized/403/503 与业务404 vs 未接入404', async () => {
    const parsed = parseErrorEnvelope({ detail: { code: 'VERSION_CONFLICT', message: '版本冲突', current_version: 9 } }, 409);
    assert.equal(parsed.code, 'VERSION_CONFLICT');
    assert.equal(parsed.message, '版本冲突');
    assert.equal(parsed.detail.current_version, 9);

    const parsedArr = parseErrorEnvelope({ detail: [{ loc: ['body', 'name'], msg: '不能为空' }] }, 422);
    assert.equal(parsedArr.message, 'name: 不能为空');

    let unauthorizedHit = 0;
    const client = createApiClient({
        onUnauthorized: () => { unauthorizedHit += 1; },
        fetchImpl: async (url) => {
            if (url === '/api/cas') {
                return makeJsonResponse({
                    detail: {
                        code: 'VERSION_CONFLICT',
                        message: '请刷新后重试',
                        expected_version: 4,
                        current_version: 5,
                    },
                }, 409);
            }
            if (url === '/api/unauth') {
                return makeJsonResponse({ detail: { code: 'AUTH_REQUIRED', message: '请先登录' } }, 401);
            }
            if (url === '/api/forbid') {
                return makeJsonResponse({ detail: { code: 'PROJECT_READ_ONLY', message: '无写权限' } }, 403);
            }
            if (url === '/api/busy') {
                return makeJsonResponse({ detail: { code: 'SERVICE_UNAVAILABLE', message: '后端暂不可用' } }, 503);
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

    // 409 CAS 完整透传 detail / expected_version / current_version / data
    await assert.rejects(
        () => client.requestJson('/api/cas', { method: 'PATCH' }),
        (err) => {
            assert.ok(err instanceof ApiClientError);
            assert.equal(isConflictError(err), true);
            assert.equal(err.status, 409);
            assert.equal(err.code, 'VERSION_CONFLICT');
            assert.equal(err.message, '请刷新后重试');
            assert.equal(err.detail.expected_version, 4);
            assert.equal(err.detail.current_version, 5);
            assert.equal(err.data.detail.expected_version, 4);
            assert.equal(err.data.detail.current_version, 5);
            return true;
        },
    );

    // 401 触发 onUnauthorized 回调并标注未认证
    await assert.rejects(() => client.requestJson('/api/unauth'), (err) => {
        assert.ok(err instanceof ApiClientError);
        assert.equal(isUnauthorizedError(err), true);
        assert.equal(err.status, 401);
        assert.equal(err.code, 'AUTH_REQUIRED');
        return true;
    });
    assert.equal(unauthorizedHit, 1);

    // 403 权限不足
    await assert.rejects(() => client.requestJson('/api/forbid', { method: 'POST' }), (err) => {
        assert.ok(err instanceof ApiClientError);
        assert.equal(isForbiddenError(err), true);
        assert.equal(err.status, 403);
        assert.equal(err.code, 'PROJECT_READ_ONLY');
        return true;
    });

    // 503 服务不可用（retryable 且非 NOT_INTEGRATED）
    await assert.rejects(() => client.requestJson('/api/busy'), (err) => {
        assert.equal(isServiceUnavailableError(err), true);
        assert.equal(isNotIntegratedError(err), false);
        assert.equal(err.retryable, true);
        assert.equal(err.status, 503);
        return true;
    });

    // 业务 404（含业务 code，不落入 NOT_INTEGRATED）
    await assert.rejects(() => client.requestJson('/api/biz-404'), (err) => {
        assert.ok(err instanceof ApiClientError);
        assert.equal(err.status, 404);
        assert.equal(err.code, 'PROJECT_NOT_FOUND');
        assert.equal(isNotIntegratedError(err), false);
        return true;
    });

    // 路由缺失未接入 404（FastAPI 默认 Not Found -> NOT_INTEGRATED / unavailable）
    await assert.rejects(() => client.requestJson('/api/missing-route'), (err) => {
        assert.equal(isNotIntegratedError(err), true);
        assert.equal(err.unavailable, true);
        assert.equal(err.status, 404);
        return true;
    });
});

test('api-client: AbortSignal 透传取消与慢响应(120ms/2000ms)未落地前不提前就绪', async () => {
    // 1) 调用方 AbortController.abort() 经 AbortSignal 透传取消，原样抛出 AbortError（非 ApiClientError）
    const ac = new AbortController();
    const abortClient = createApiClient({
        fetchImpl: async (_url, init) => new Promise((_resolve, reject) => {
            init.signal.addEventListener('abort', () => {
                const e = new Error('The operation was aborted');
                e.name = 'AbortError';
                reject(e);
            });
        }),
    });
    const abortedReq = abortClient.requestJson('/api/slow', { signal: ac.signal });
    ac.abort();
    await assert.rejects(() => abortedReq, (err) => isAbortError(err) && !(err instanceof ApiClientError));

    // 2) 慢响应 120ms / 2000ms：响应到达前 Promise 严格处于未决态，不得提前标就绪
    for (const delayMs of [120, 2000]) {
        let settled = false;
        let resolvedValue = null;
        const slowClient = createApiClient({
            fetchImpl: async () => new Promise((resolve) => {
                setTimeout(() => resolve(makeJsonResponse({ ok: true, delayMs }, 200)), delayMs);
            }),
        });
        const pending = slowClient.requestJson(`/api/slow/${delayMs}`).then((v) => {
            settled = true;
            resolvedValue = v;
            return v;
        });
        await new Promise((r) => setTimeout(r, Math.min(delayMs / 2, 100)));
        assert.equal(settled, false, `${delayMs}ms 慢响应尚未返回前不得提前就绪`);
        assert.equal(resolvedValue, null);
        const out = await pending;
        assert.equal(settled, true);
        assert.deepEqual(out, { ok: true, delayMs });
    }
});

test('theme.js 真实运行：唯一 window.GW 桥接、单飞防重（loader 仅调用 1 次）与 6 项历史 window.__gw* 兼容代理', async () => {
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
            readyState: 'complete',
            head: { appendChild: () => {} },
            body: null,
            getElementById: () => null,
            createElement: () => ({ id: '', textContent: '', setAttribute: () => {} }),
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

    // 1) 回退路径：动态 import 失败时确定性回退至同源 fetch 适配器并清空 _apiClientPromise 允许后续重连
    const results = await Promise.all([1, 2, 3].map((i) => sandbox.GW.apiRequestJson(`/api/probe/${i}`)));
    assert.equal(results.length, 3);
    assert.equal(fetchCalls.length, 3);
    for (const c of fetchCalls) {
        assert.equal(c.init.credentials, 'same-origin');
    }

    // 2) 单飞防重实测：5 路并发调用 ensureApiClient() 返回同一 Promise 引用且 loader 仅触发 1 次
    let loadCalls = 0;
    let resolveLoader;
    const fakeClient = { request: async () => makeJsonResponse({ ok: true }), requestJson: async () => ({ ok: true }) };
    sandbox.GW.internal._loadApiClient = () => {
        loadCalls += 1;
        return new Promise((resolve) => { resolveLoader = resolve; });
    };
    const p1 = sandbox.GW.ensureApiClient();
    const p2 = sandbox.GW.ensureApiClient();
    const p3 = sandbox.GW.ensureApiClient();
    const p4 = sandbox.GW.ensureApiClient();
    const p5 = sandbox.GW.ensureApiClient();
    assert.equal(p1, p2);
    assert.equal(p1, p3);
    assert.equal(p1, p4);
    assert.equal(p1, p5);
    await Promise.resolve();
    assert.equal(loadCalls, 1, '5 路并发 ensureApiClient 必须单飞防重，仅加载 1 次');
    resolveLoader({ default: fakeClient });
    const loaded = await Promise.all([p1, p2, p3, p4, p5]);
    assert.ok(loaded.every((c) => c === fakeClient));
    assert.equal(sandbox.GW.api, fakeClient);
    // 已就绪后再次调用不再触发 loader
    const again = await sandbox.GW.ensureApiClient();
    assert.equal(again, fakeClient);
    assert.equal(loadCalls, 1);

    // 3) 6 项历史 window.__gw* 键透明代理至 window.GW.internal 且可配置（允许测试 delete 后重设）
    for (const key of [
        '__gwGlobalAgentShellBound',
        '__gwContextProviderQueue',
        '__gwPendingGlobalAgentToggle',
        '__gwComfyTaskEventsBound',
        '__gwComfyAuthBound',
        '__gwTopbarResizeBound',
    ]) {
        const desc = Object.getOwnPropertyDescriptor(sandbox, key);
        assert.ok(desc && desc.configurable === true && typeof desc.get === 'function', `${key} 必须是可配置透明代理`);
    }
    sandbox.__gwContextProviderQueue = [['demo', () => ({})]];
    assert.equal(sandbox.GW.internal.__gwContextProviderQueue.length, 1);
    delete sandbox.__gwContextProviderQueue;
    sandbox.__gwContextProviderQueue = [['after-delete', () => ({})]];
    assert.equal(sandbox.__gwContextProviderQueue[0][0], 'after-delete');
});

import {
    PRODUCTION_CONTROLLER_SCRIPT_PATHS,
    readEpisodePipelineBundle,
} from './production-bundle-harness.mjs';

test('静态护栏：episode-pipeline 零 qin* 残留、已迁移文件零旧根写入/裸 global.fetch 与 defaultApiClient 挂载', () => {
    const epSrc = readEpisodePipelineBundle(ROOT);
    assert.doesNotMatch(epSrc, /\bqin(?:777|811)[A-Za-z0-9_]*\b/, 'episode-pipeline.js 不得残留 qin777/qin811 函数名');
    assert.match(epSrc, /function formatStageStatusText\(/);
    assert.match(epSrc, /async function runEpisodeAssetGenerate\(/);

    const drawerSrc = fs.readFileSync(path.join(ROOT, 'web/js/modules/global-agent-drawer.js'), 'utf8');
    assert.equal(/\bawait\s+global\.fetch\s*\(/.test(drawerSrc), false, 'global-agent-drawer.js 不得残留裸 global.fetch(');

    const checks = [
        ['web/js/controllers/assets-controller.js', /window\.__gwAssetBrowseRouteSaveBound/],
        ['web/js/core/workbench-shell.js', /window\.__gw(?:TopbarThemeBound|TopbarMessageBound|PendingGlobalAgentToggle|GlobalAgentShellBound|ComfyTaskEventsBound|ComfyAuthBound|TopbarResizeBound)\b/],
        ['web/js/modules/canvas-workspace.js', /(?:window|global)\.__gw(?:SpaceHotboxQueue|TestDisableWindowOpen|ContextProviderQueue)\b/],
        ['web/js/modules/asset-manager.js', /window\.__gw(?:AssetHighlightConsumed|ContextProviderQueue)\b/],
        ['web/js/modules/space-hotbox.js', /(?:window|global)\.__gwSpaceHotboxQueue\b/],
        ['web/js/core/touch-mouse.js', /window\.__touchMouseBridgeInstalled\b/],
        ['web/js/modules/task-center.js', /window\.__taskCenterPrincipal\b/],
        ['web/js/controllers/home-controller.js', /window\.__gwContextProviderQueue\b/],
        ['web/js/controllers/projects-controller.js', /window\.__gwContextProviderQueue\b/],
        ...PRODUCTION_CONTROLLER_SCRIPT_PATHS.map(p => [p, /window\.__gwContextProviderQueue\b/]),
        ['web/js/controllers/settings-controller.js', /window\.__gwContextProviderQueue\b/],
    ];
    for (const [relPath, forbidden] of checks) {
        const src = fs.readFileSync(path.join(ROOT, relPath), 'utf8');
        assert.equal(forbidden.test(src), false, `${relPath} 不得残留旧根挂载 ${forbidden}`);
    }

    const gw = ensureGwNamespace(globalThis);
    assert.equal(gw.api, defaultApiClient);
    assert.equal(typeof apiFetch, 'function');
    assert.equal(typeof apiRequestJson, 'function');
});
