import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import { fileURLToPath } from 'node:url';

import defaultApiClient, {
    ApiClientError,
    createApiClient,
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

function makeJsonResponse(payload, status = 200, headers = {}) {
    const body = typeof payload === 'string' ? payload : JSON.stringify(payload);
    const map = new Map(Object.entries({ 'content-type': 'application/json', ...headers }).map(([k, v]) => [k.toLowerCase(), v]));
    return {
        ok: status >= 200 && status < 300,
        status,
        headers: { get: (k) => map.get(String(k).toLowerCase()) ?? null },
        text: async () => body,
        json: async () => (typeof payload === 'string' ? JSON.parse(payload) : payload),
        clone: () => makeJsonResponse(payload, status, headers),
    };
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

test('api-client: 统一解析标准错误信封、409 CAS 透传、401/403/503 与业务404 vs 未接入404', async () => {
    const parsed = parseErrorEnvelope({ detail: { code: 'VERSION_CONFLICT', message: '版本冲突', current_version: 9 } }, 409);
    assert.equal(parsed.code, 'VERSION_CONFLICT');
    assert.equal(parsed.message, '版本冲突');
    assert.equal(parsed.detail.current_version, 9);

    // 409 CAS 完整透传 detail / expected_version / current_version
    const casClient = createApiClient({
        fetchImpl: async () => makeJsonResponse({ detail: { code: 'VERSION_CONFLICT', message: '请刷新后重试', expected_version: 4, current_version: 5 } }, 409),
    });
    await assert.rejects(
        () => casClient.requestJson('/api/projects/p1', { method: 'PATCH' }),
        (err) => {
            assert.ok(err instanceof ApiClientError);
            assert.equal(err.status, 409);
            assert.equal(err.code, 'VERSION_CONFLICT');
            assert.equal(err.detail.current_version, 5);
            assert.equal(isConflictError(err), true);
            return true;
        },
    );

    // 401 / 403 / 503
    const c401 = createApiClient({ fetchImpl: async () => makeJsonResponse({ detail: { code: 'AUTH_REQUIRED', message: '请先登录' } }, 401) });
    await assert.rejects(() => c401.requestJson('/api/me'), (err) => isUnauthorizedError(err) && err.code === 'AUTH_REQUIRED');

    const c403 = createApiClient({ fetchImpl: async () => makeJsonResponse({ detail: { code: 'PROJECT_READ_ONLY', message: '无写权限' } }, 403) });
    await assert.rejects(() => c403.requestJson('/api/projects/p1', { method: 'POST' }), (err) => isForbiddenError(err) && err.code === 'PROJECT_READ_ONLY');

    const c503 = createApiClient({ fetchImpl: async () => makeJsonResponse({ detail: { code: 'SERVICE_UNAVAILABLE', message: '后端暂不可用' } }, 503) });
    await assert.rejects(() => c503.requestJson('/api/health'), (err) => isServiceUnavailableError(err) && err.status === 503);

    // 业务 404（带业务 code） vs 路由缺失未接入 404（FastAPI 默认 Not Found）
    const cBiz404 = createApiClient({ fetchImpl: async () => makeJsonResponse({ detail: { code: 'PROJECT_NOT_FOUND', message: '项目不存在' } }, 404) });
    await assert.rejects(
        () => cBiz404.requestJson('/api/projects/missing'),
        (err) => err.status === 404 && err.code === 'PROJECT_NOT_FOUND' && !isNotIntegratedError(err),
    );

    const cRoute404 = createApiClient({ fetchImpl: async () => makeJsonResponse({ detail: 'Not Found' }, 404) });
    await assert.rejects(
        () => cRoute404.requestJson('/api/unwired-route'),
        (err) => isNotIntegratedError(err) && err.status === 404,
    );
});

test('api-client: AbortSignal 透传取消、慢响应(120ms/2000ms)未落地前不提前就绪与 16s 超时中止', async () => {
    // 1) 真实 AbortSignal 透传取消
    const ac = new AbortController();
    const abortClient = createApiClient({
        fetchImpl: async (_url, init) => new Promise((_resolve, reject) => {
            init.signal.addEventListener('abort', () => {
                const e = new Error('aborted');
                e.name = 'AbortError';
                reject(e);
            });
        }),
    });
    const abortedReq = abortClient.requestJson('/api/slow', { signal: ac.signal });
    ac.abort();
    await assert.rejects(() => abortedReq, (err) => isAbortError(err));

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
        // 在到达一半延迟时检查：必须仍为 pending，不能提前就绪
        await new Promise((r) => setTimeout(r, Math.min(delayMs / 2, 100)));
        assert.equal(settled, false, `${delayMs}ms 慢响应尚未返回前不得提前就绪`);
        assert.equal(resolvedValue, null);
        const out = await pending;
        assert.equal(settled, true);
        assert.deepEqual(out, { ok: true, delayMs });
    }

    // 3) 16s 慢请求在 15s 兜底超时通过 AbortSignal 中止（使用虚拟时间推进验证 16s > 15s 阈值）
    let virtualNow = 0;
    const scheduled = [];
    const fakeSetTimeout = (fn, ms) => {
        const entry = { at: virtualNow + ms, fn, cancelled: false };
        scheduled.push(entry);
        return entry;
    };
    const fakeClearTimeout = (entry) => { if (entry) entry.cancelled = true; };
    const advanceTo = (targetMs) => {
        virtualNow = targetMs;
        for (const item of scheduled) {
            if (!item.cancelled && item.at <= virtualNow) {
                item.cancelled = true;
                item.fn();
            }
        }
    };

    const timeoutAc = new AbortController();
    let backendCompleted = false;
    const client16s = createApiClient({
        fetchImpl: async (_url, init) => new Promise((resolve, reject) => {
            const onAbort = () => {
                const e = new Error('timeout abort');
                e.name = 'AbortError';
                reject(e);
            };
            if (init.signal?.aborted) return onAbort();
            init.signal?.addEventListener('abort', onAbort);
            fakeSetTimeout(() => {
                backendCompleted = true;
                resolve(makeJsonResponse({ ok: true }, 200));
            }, 16000);
        }),
    });
    const guardTimer = fakeSetTimeout(() => timeoutAc.abort(), 15000);
    const req16s = client16s.requestJson('/api/very-slow-16s', { signal: timeoutAc.signal });
    advanceTo(14999);
    assert.equal(timeoutAc.signal.aborted, false, '15s 兜底前不应提前中止');
    advanceTo(15000);
    await assert.rejects(() => req16s, (err) => isAbortError(err));
    fakeClearTimeout(guardTimer);
    assert.equal(backendCompleted, false, '16s 慢响应在 15s 兜底中止时不得视为成功完成');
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

    // 1) 回退路径：默认失败回退至同源 fetch 适配器且带 credentials: 'same-origin'，并清除 _apiClientPromise 允许后续重试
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
    sandbox.GW._loadApiClient = () => {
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

    // 3) 6 项 qin-765 历史键透明代理至 window.GW.internal 且可配置（允许测试 delete）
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

test('AC1/AC2/AC3 静态守护：episode-pipeline 零 qin* 残留、global-agent-drawer 零裸 global.fetch、AC2 零非白名单根写入', () => {
    const epSrc = fs.readFileSync(path.join(ROOT, 'web/js/modules/episode-pipeline.js'), 'utf8');
    assert.equal(/qin777|qin811/i.test(epSrc), false, 'episode-pipeline.js 不得残留 qin777/qin811 函数名');

    const drawerSrc = fs.readFileSync(path.join(ROOT, 'web/js/modules/global-agent-drawer.js'), 'utf8');
    assert.equal(/\bawait\s+global\.fetch\s*\(/.test(drawerSrc), false, 'global-agent-drawer.js 不得残留裸 global.fetch(');

    const canvasSrc = fs.readFileSync(path.join(ROOT, 'web/js/modules/canvas-workspace.js'), 'utf8');
    assert.equal(/global\.__gwSpaceHotboxQueue/.test(canvasSrc), false, 'canvas-workspace.js 不得写入 global.__gwSpaceHotboxQueue');
    assert.equal(/global\.__gwTestDisableWindowOpen/.test(canvasSrc), false, 'canvas-workspace.js 不得读写 global.__gwTestDisableWindowOpen');

    const amSrc = fs.readFileSync(path.join(ROOT, 'web/js/modules/asset-manager.js'), 'utf8');
    assert.equal(/window\.__gwAssetHighlightConsumed/.test(amSrc), false, 'asset-manager.js 不得读写 window.__gwAssetHighlightConsumed');

    assert.ok(globalThis.GW && globalThis.GW.api === defaultApiClient);
});
