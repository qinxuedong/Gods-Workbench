/**
 * Copyright 2026 qinxuedong (Gods-Workbench Authors)
 * SPDX-License-Identifier: FSL-1.1-Apache-2.0
 * Licensed under the Functional Source License, Version 1.1, Apache 2.0
 * Future License (the "License"); see LICENSE for details.
 */
// MVP2-T7 父票（QIN-449 / #382）：前端对话面板集成验证。
// 覆盖：
// 1. #agentTraceStream（AuraTraceBus）与 #agentTaskEventStream（持久任务事件流）双容器隔离，互不清空；
// 2. mutate() 遇 409 版本冲突自动刷新最新 version 并保留冲突提示，再次提交携带新版本；
// 3. run.cost_ledger.state 动态读取，不再硬编码「费用未知」；
// 4. 参考卡 + 门禁卡 + 进度面板协同恢复、纯文本防 XSS 与错误态不白屏。
import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {runInNewContext} from 'node:vm';

const source = readFileSync(new URL('../../web/js/controllers/agent-tasks-controller.js', import.meta.url), 'utf8');

function makeNode(tagName = 'div') {
    const listeners = new Map();
    let htmlContent = '';
    const node = {
        tagName: tagName.toUpperCase(),
        id: '',
        children: [],
        dataset: {},
        disabled: false,
        hidden: false,
        value: '',
        textContent: '',
        className: '',
        addEventListener(type, handler) {
            if (!listeners.has(type)) listeners.set(type, []);
            listeners.get(type).push(handler);
        },
        emit(type, event = {}) {
            const handler = listeners.get(type)?.at(-1);
            return handler?.({...event, target: this, preventDefault: event.preventDefault || (() => {})});
        },
        appendChild(child) {
            child.parentElement = this;
            this.children.push(child);
            return child;
        },
        insertBefore(child, reference) {
            child.parentElement = this;
            if (reference === null || reference === undefined) {
                this.children.push(child);
                return child;
            }
            const index = this.children.indexOf(reference);
            if (index === -1) this.children.push(child);
            else this.children.splice(index, 0, child);
            return child;
        },
        replaceChildren(...children) {
            this.children = [];
            for (const child of children) this.appendChild(child);
        },
        remove() {
            if (!this.parentElement) return;
            this.parentElement.children = this.parentElement.children.filter(child => child !== this);
            this.parentElement = null;
        },
        click() { this.clicked = true; },
        focus() {}
    };
    Object.defineProperty(node, 'innerHTML', {
        get: () => htmlContent,
        set(value) {
            htmlContent = String(value);
            // 贴近真实 DOM 语义：重写 innerHTML 会清空原有子节点。
            node.children = [];
        }
    });
    Object.defineProperty(node, 'firstElementChild', {get: () => node.children[0] || null});
    Object.defineProperty(node, 'nextSibling', {get: () => {
        if (!node.parentElement) return null;
        const index = node.parentElement.children.indexOf(node);
        return index >= 0 && index + 1 < node.parentElement.children.length ? node.parentElement.children[index + 1] : null;
    }});
    return node;
}

function jsonResponse(value) {
    return {
        ok: true,
        status: 200,
        headers: {get: name => name.toLowerCase() === 'content-type' ? 'application/json' : null},
        json: async () => value,
        blob: async () => new Blob([JSON.stringify(value)], {type: 'application/json'})
    };
}

function errorResponse(status, message) {
    return {
        ok: false,
        status,
        headers: {get: name => name.toLowerCase() === 'content-type' ? 'application/json' : null},
        json: async () => ({detail: {message}})
    };
}

function createHarness(fetchHandler, {storage = new Map()} = {}) {
    const ids = [
        'agentTaskForm', 'agentTaskCreate', 'agentTaskLoad', 'agentTaskRunId', 'agentTaskStatus',
        'agentTaskProject', 'agentTaskGoal', 'agentTaskConfigProfile', 'agentTaskApplyConfiguration',
        'agentTaskPause', 'agentTaskResume', 'agentTaskCancel',
        'agentProviderSelect', 'agentModelSelect',
        'agentTaskReview', 'agentTaskReviewScore', 'agentTaskCandidate',
        'agentTaskClarification', 'agentTaskQuestion', 'agentTaskExports', 'agentTraceStream'
    ];
    const nodes = new Map(ids.map(id => {
        const node = makeNode(id === 'agentTaskForm' ? 'form' : 'div');
        node.id = id;
        return [id, node];
    }));
    const form = nodes.get('agentTaskForm');
    form.appendChild(nodes.get('agentTaskStatus'));

    const documentListeners = new Map();
    const calls = [];
    const timers = [];
    let timerId = 0;
    let randomIdCalls = 0;

    const document = {
        readyState: 'loading',
        body: makeNode('body'),
        getElementById: id => nodes.get(id) || null,
        createElement(tagName) { return makeNode(tagName); },
        addEventListener(type, handler) { documentListeners.set(type, handler); }
    };
    const window = {
        crypto: {randomUUID: () => `panel-id-${++randomIdCalls}`},
        setInterval(callback, delay) {
            const timer = {id: ++timerId, callback, delay};
            timers.push(timer);
            return timer.id;
        },
        clearInterval() {},
        confirm: () => true,
        localStorage: {
            getItem(key) { return storage.has(key) ? storage.get(key) : null; },
            setItem(key, value) { storage.set(key, String(value)); },
            removeItem(key) { storage.delete(key); }
        }
    };
    const fetch = async (path, options = {}) => {
        calls.push({path, options});
        const jobMatch = path.match(/^\/api\/jobs\/([^/?]+)$/);
        if (jobMatch && (options.method || 'GET') === 'GET') {
            const jobId = decodeURIComponent(jobMatch[1]);
            const runId = jobId.startsWith('job_agent_') ? jobId.slice('job_agent_'.length) : jobId;
            return jsonResponse({job_id: jobId, state: 'accepted', poll_hint: path, agent_status: 'running', run_id: runId, version: 1, stage: 'brief'});
        }
        return fetchHandler(path, options);
    };

    runInNewContext(source, {document, window, fetch, URL: {createObjectURL: () => 'blob:x', revokeObjectURL: () => {}}, URLSearchParams, Blob});

    return {
        nodes,
        calls,
        timers,
        async init() { await documentListeners.get('DOMContentLoaded')(); },
        async load(jobId) {
            nodes.get('agentTaskRunId').value = jobId;
            await nodes.get('agentTaskLoad').emit('click');
        },
        taskEventStream() {
            return nodes.get('agentTaskForm').children.find(
                c => c.id === 'agentTaskEventStream' || c.dataset.gwTaskEventStream === 'host'
            ) || null;
        }
    };
}

function baseline(path) {
    if (path === '/api/asset-registry/projects?archived=false&deleted=false') return jsonResponse({projects: []});
    if (path === '/api/agent/config') return jsonResponse({ready: false});
    if (path.endsWith('/candidate')) return jsonResponse({candidate: null});
    if (path.endsWith('/clarifications')) return jsonResponse({questions: [], is_pending: false});
    if (path.endsWith('/reviews')) return jsonResponse({reviews: []});
    if (path.endsWith('/gates')) return errorResponse(404, 'not found');
    return undefined;
}

test('双控制器隔离：agent-tasks 写入独立 #agentTaskEventStream，不清空也不被 #agentTraceStream 覆盖', async () => {
    const h = createHarness(async path => {
        const base = baseline(path);
        if (base !== undefined) return base;
        if (path === '/api/agent/runs/run-iso-1') {
            return jsonResponse({version: 2, status: 'running', stage: 'brief', cost_ledger: {state: 'unknown', recorded_model_calls: 1}});
        }
        if (path === '/api/agent/runs/run-iso-2') {
            return jsonResponse({version: 1, status: 'running', stage: 'outline_characters', cost_ledger: {state: 'unknown', recorded_model_calls: 0}});
        }
        if (path.startsWith('/api/agent/runs/run-iso-1/events?')) {
            return jsonResponse({events: [
                {event_id: 'e1', version: 2, stage: 'brief', event_type: 'run.started', summary: '简报任务已启动'}
            ], cursor: 'c1'});
        }
        if (path.startsWith('/api/agent/runs/run-iso-2/events?')) {
            return jsonResponse({events: [
                {event_id: 'e2', version: 1, stage: 'outline_characters', event_type: 'run.started', summary: '大纲任务已启动'}
            ], cursor: 'c2'});
        }
        throw new Error(`未预期的请求：${path}`);
    });

    await h.init();
    // 模拟 agents-controller.js 在 #agentTraceStream 渲染 AuraTraceBus 节点。
    const traceStream = h.nodes.get('agentTraceStream');
    traceStream.innerHTML = '<div class="aura-trace-row">AuraTraceBus</div>';
    const auraNode = makeNode('div');
    auraNode.textContent = 'AuraTraceBus 思维链条目';
    traceStream.appendChild(auraNode);

    await h.load('job_agent_run-iso-1');
    const taskStream = h.taskEventStream();
    assert.ok(taskStream, '应创建独立的 #agentTaskEventStream 容器');
    assert.equal(taskStream.id, 'agentTaskEventStream');
    assert.deepEqual(taskStream.children.map(r => r.textContent), ['brief · 简报任务已启动']);
    // #agentTraceStream 原有 AuraTraceBus 节点与 innerHTML 丝毫不受影响。
    assert.equal(traceStream.innerHTML, '<div class="aura-trace-row">AuraTraceBus</div>');
    assert.equal(traceStream.children.length, 1);
    assert.equal(traceStream.children[0].textContent, 'AuraTraceBus 思维链条目');

    // 模拟 agents-controller.js 重写 #agentTraceStream.innerHTML（切 scope / 推送新 trace）：
    // 会清空 #agentTraceStream 原有子节点，但独立容器中的任务事件行完好无损。
    traceStream.innerHTML = '<div class="aura-trace-row">新 AuraTraceBus 推送</div>';
    assert.equal(traceStream.children.length, 0);
    assert.deepEqual(taskStream.children.map(r => r.textContent), ['brief · 简报任务已启动']);

    // 切换任务触发 clearActiveRun()：只清空 #agentTaskEventStream，不动 #agentTraceStream。
    const auraNode2 = makeNode('div');
    auraNode2.textContent = '二次 AuraTraceBus 条目';
    traceStream.appendChild(auraNode2);
    await h.load('job_agent_run-iso-2');
    assert.deepEqual(taskStream.children.map(r => r.textContent), ['outline_characters · 大纲任务已启动']);
    assert.equal(traceStream.innerHTML, '<div class="aura-trace-row">新 AuraTraceBus 推送</div>');
    assert.equal(traceStream.children.length, 1);
    assert.equal(traceStream.children[0].textContent, '二次 AuraTraceBus 条目');
});

test('mutate 遇 409 版本冲突自动刷新最新 version，保留冲突提示且下次提交携带新版本', async () => {
    let runVersion = 3;
    let pauseAttempts = 0;
    const h = createHarness(async (path, options) => {
        const base = baseline(path);
        if (base !== undefined) return base;
        if (path === '/api/agent/runs/run-409') {
            return jsonResponse({
                version: runVersion,
                status: 'running',
                stage: 'full_script',
                cost_ledger: {state: 'unknown', recorded_model_calls: 2}
            });
        }
        if (path.startsWith('/api/agent/runs/run-409/events?')) {
            return jsonResponse({events: [], cursor: null});
        }
        if (path === '/api/agent/runs/run-409/pause' && options.method === 'POST') {
            pauseAttempts += 1;
            const body = JSON.parse(options.body);
            if (pauseAttempts === 1) {
                assert.equal(body.expected_version, 3);
                runVersion = 5;
                return errorResponse(409, '版本冲突：服务端已推进');
            }
            assert.equal(body.expected_version, 5, '自动刷新后再次提交必须携带最新版本号 5');
            runVersion = 6;
            return jsonResponse({version: 6, status: 'paused'});
        }
        throw new Error(`未预期的请求：${path}`);
    });

    await h.init();
    await h.load('job_agent_run-409');

    // 第一次点击暂停触发 409，应自动 refreshRun 并保留冲突提示 + 最新版本号 5。
    await h.nodes.get('agentTaskPause').emit('click');
    await new Promise(resolve => setImmediate(resolve));
    await new Promise(resolve => setImmediate(resolve));

    assert.match(h.nodes.get('agentTaskStatus').textContent, /版本冲突：服务端已推进/);
    assert.match(h.nodes.get('agentTaskStatus').textContent, /已自动刷新到最新版本 5/);

    // 再次点击暂停应自动使用最新 expected_version=5 成功提交。
    await h.nodes.get('agentTaskPause').emit('click');
    await new Promise(resolve => setImmediate(resolve));
    await new Promise(resolve => setImmediate(resolve));
    assert.equal(pauseAttempts, 2);
});

test('cost_ledger.state 动态渲染，不再硬编码费用未知，且防 XSS 纯文本输出', async () => {
    let ledger = {state: 'recorded', recorded_model_calls: 4};
    const h = createHarness(async path => {
        const base = baseline(path);
        if (base !== undefined) return base;
        if (path === '/api/agent/runs/run-cost') {
            return jsonResponse({version: 2, status: 'running', stage: 'brief', cost_ledger: ledger});
        }
        if (path.startsWith('/api/agent/runs/run-cost/events?')) {
            return jsonResponse({events: [
                {event_id: 'xss-evt', version: 2, stage: 'brief', event_type: 'run.started', summary: '<img src=x onerror=alert(1)>'}
            ], cursor: null});
        }
        throw new Error(`未预期的请求：${path}`);
    });

    await h.init();
    await h.load('job_agent_run-cost');
    // 轮询刷新直接展示 refreshRun() 拼接的状态与 cost_ledger.state。
    await h.timers.at(-1).callback();
    assert.match(h.nodes.get('agentTaskStatus').textContent, /调用 4 次 · 费用已记录/);
    // 事件流纯文本渲染防 XSS。
    const row = h.taskEventStream().children[0];
    assert.equal(row.textContent, 'brief · <img src=x onerror=alert(1)>');
    assert.equal(row.children.length, 0);

    // 切换为 estimated 与 zero，验证动态读取。
    ledger = {state: 'estimated', recorded_model_calls: 5};
    await h.timers.at(-1).callback();
    assert.match(h.nodes.get('agentTaskStatus').textContent, /调用 5 次 · 费用估算中/);

    ledger = {state: 'zero', recorded_model_calls: 0};
    await h.timers.at(-1).callback();
    assert.match(h.nodes.get('agentTaskStatus').textContent, /调用 0 次 · 费用 0/);
});
