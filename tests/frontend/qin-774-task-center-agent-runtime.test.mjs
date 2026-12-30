// Copyright 2026 qinxuedong (Gods-Workbench Authors)
// SPDX-License-Identifier: FSL-1.1-Apache-2.0
//
// Licensed under the Functional Source License, Version 1.1, Apache 2.0
// Future License (the "License"); you may not use this file except in
// compliance with the License. You may obtain a copy of the License at
//     https://fsl.software/
//
// Unless required by applicable law or agreed to in writing, software
// distributed under the License is distributed on an "AS IS" BASIS,
// WITHOUT WARRANTIES OR CONDITIONS OF ANY KIND, either express or implied.
// See the License for the specific language governing permissions and
// limitations under the License.

import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import vm from 'node:vm';

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const taskCenterJs = readFileSync(path.join(repoRoot, 'web/js/modules/task-center.js'), 'utf8');
const taskCenterI18nJs = readFileSync(path.join(repoRoot, 'web/js/modules/i18n/task-center.js'), 'utf8');

function createElement(tagName = 'div', id = '') {
  let html = '';
  let text = '';
  const classes = new Set();
  const attrs = new Map();
  const listeners = new Map();
  const el = {
    tagName: tagName.toUpperCase(),
    id,
    dataset: {},
    style: {},
    children: [],
    parentNode: null,
    hidden: false,
    disabled: false,
    open: false,
    value: '',
    scrollHeight: 0,
    scrollTop: 0,
    clientHeight: 0,
    classList: {
      add: (...tokens) => tokens.forEach((t) => classes.add(t)),
      remove: (...tokens) => tokens.forEach((t) => classes.delete(t)),
      toggle: (t, force) => {
        if (force === undefined) {
          if (classes.has(t)) classes.delete(t);
          else classes.add(t);
        } else if (force) classes.add(t);
        else classes.delete(t);
      },
      contains: (t) => classes.has(t),
    },
    set className(val) {
      classes.clear();
      String(val || '').split(/\s+/).filter(Boolean).forEach((t) => classes.add(t));
    },
    get className() {
      return [...classes].join(' ');
    },
    set innerHTML(val) { html = String(val ?? ''); },
    get innerHTML() { return html; },
    set textContent(val) { text = String(val ?? ''); },
    get textContent() { return text; },
    setAttribute(k, v) { attrs.set(k, String(v)); if (k === 'hidden') this.hidden = true; },
    getAttribute: (k) => attrs.get(k) ?? null,
    addEventListener(type, fn) {
      if (!listeners.has(type)) listeners.set(type, []);
      listeners.get(type).push(fn);
    },
    dispatch(type, event = {}) {
      const fns = listeners.get(type) || [];
      fns.forEach((fn) => fn({ target: el, preventDefault() {}, ...event }));
    },
    insertBefore(newNode) { newNode.parentNode = this; this.children.push(newNode); return newNode; },
    appendChild(child) { child.parentNode = this; this.children.push(child); return child; },
    remove() {},
    matches: () => false,
    closest: () => null,
    querySelector: () => null,
    querySelectorAll: () => [],
    showModal() { this.open = true; },
    close() { this.open = false; },
    focus() {},
    getClientRects: () => [{ left: 0, top: 0, width: 100, height: 30 }],
  };
  return el;
}

function createHarness(apiHandler, { embedded = false, role = 'editor', search = '' } = {}) {
  const elements = new Map();
  const ids = [
    'observationViews', 'observationRange', 'observationSource', 'observationLevel',
    'observationStatus', 'observationStableId', 'loadMoreEvents', 'loadMoreTasks',
    'loadMoreAssetVolumes', 'taskDetail', 'taskDetailTitle', 'taskDetailBody',
    'observabilityNotice', 'observabilityContent', 'taskRows', 'logRows', 'taskCount',
    'taskCursorState', 'refreshState', 'taskToast', 'failureList', 'longTaskProgress',
    'longTaskCount', 'taskStallAlertPanel', 'taskStallAlerts', 'taskStallAlertHeading',
    'taskStallAlertCount', 'healthRows', 'sourceRows', 'assetVolumeRows',
  ];
  ids.forEach((id) => elements.set(id, createElement(id === 'taskDetail' ? 'dialog' : 'div', id)));
  const startIndexBtn = createElement('button', 'startIndexBtn');
  const toolbarEl = createElement('div', 'toolbar');
  const rootParent = createElement('div', 'rootParent');
  rootParent.appendChild(toolbarEl);

  const docListeners = new Map();
  const winListeners = new Map();
  const requests = [];
  const navigations = [];

  const documentMock = {
    hidden: false,
    activeElement: null,
    documentElement: createElement('html', 'html'),
    querySelector(sel) {
      if (sel.startsWith('#')) return elements.get(sel.slice(1)) || null;
      if (sel === '[data-start-index]') return startIndexBtn;
      if (sel === '.observability-toolbar') return toolbarEl;
      return null;
    },
    querySelectorAll() { return []; },
    addEventListener(type, fn) {
      if (!docListeners.has(type)) docListeners.set(type, []);
      docListeners.get(type).push(fn);
    },
  };

  const initialSearch = search || (embedded ? '?embedded=1' : '?view=tasks');
  const i18nStore = {};
  const sandbox = {
    console,
    URL,
    URLSearchParams,
    AbortController,
    CSS: { escape: (v) => String(v) },
    HTMLElement: class HTMLElement {},
    document: documentMock,
    location: {
      href: `http://127.0.0.1/task-center.html${initialSearch}`,
      search: initialSearch,
      hash: '',
      origin: 'http://127.0.0.1',
      pathname: '/task-center.html',
    },
    history: { replaceState() {} },
    localStorage: { getItem: () => null, setItem() {} },
    setTimeout,
    clearTimeout,
    setInterval: () => 1,
    clearInterval: () => {},
    StudioI18n: {
      register(lang, dict) { i18nStore[lang] = { ...(i18nStore[lang] || {}), ...dict }; },
      t(key) { return i18nStore.zh?.[key] || key; },
      lang: () => 'zh',
      set() {},
    },
    Workspace: {
      escapeHtml: (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c])),
      dateTime: (v) => (v ? String(v) : '—'),
      timeValue: (v) => (v ? String(v) : '—'),
      navigate(page, params) { navigations.push({ page, params }); },
      api(url, opts = {}) {
        requests.push({ url, opts });
        if (url === '/api/asset-auth/status') {
          return Promise.resolve({ principal: { role } });
        }
        return apiHandler(url, opts);
      },
    },
  };
  sandbox.window = sandbox;
  sandbox.self = sandbox;
  sandbox.top = embedded
    ? { postMessage() {}, location: { href: 'http://127.0.0.1/static/pages/collab.html' } }
    : sandbox;
  sandbox.parent = sandbox.top;
  sandbox.addEventListener = (type, fn) => {
    if (!winListeners.has(type)) winListeners.set(type, []);
    winListeners.get(type).push(fn);
  };

  vm.createContext(sandbox);
  vm.runInContext(taskCenterI18nJs, sandbox);
  vm.runInContext(taskCenterJs, sandbox);

  const clickTarget = async (attrs) => {
    const fakeBtn = {
      dataset: {},
      matches(selector) {
        const m = /^\[([^\]]+)\]$/.exec(selector);
        if (!m) return false;
        return Object.prototype.hasOwnProperty.call(attrs, m[1]);
      },
      closest(sel) {
        if (sel === '[data-view]' && Object.prototype.hasOwnProperty.call(attrs, 'data-view')) return fakeBtn;
        if (sel === '[data-view-target]' && Object.prototype.hasOwnProperty.call(attrs, 'data-view-target')) return fakeBtn;
        if (sel === 'button,[data-nav]') return fakeBtn;
        return null;
      },
    };
    Object.entries(attrs).forEach(([k, v]) => {
      if (k.startsWith('data-')) {
        const camel = k.slice(5).replace(/-([a-z])/g, (_, ch) => ch.toUpperCase());
        fakeBtn.dataset[camel] = v;
      }
    });
    const handlers = docListeners.get('click') || [];
    handlers.forEach((fn) => fn({ target: fakeBtn, preventDefault() {} }));
    await new Promise((r) => setTimeout(r, 25));
  };

  return {
    elements,
    requests,
    navigations,
    location: sandbox.location,
    topLocation: sandbox.top.location,
    clickTarget,
  };
}

test('AC3.1: 4 源下拉补齐、source=agent_runtime 筛选以及日志与剧集页跳转', async () => {
  const agentTask = {
    job_id: 'run_774_alpha',
    run_id: 'run_774_alpha',
    source: 'agent_runtime',
    job_type: 'agent_run',
    stage: 'script',
    status: 'running',
    project_id: 'prj_774_demo',
    cancellable: true,
    version: 4,
    updated_at: '2026-12-24T08:00:00Z',
  };
  const harness = createHarness(async (url) => {
    if (url.startsWith('/api/observability/tasks')) {
      return { data_status: 'ok', items: [agentTask], degraded_sources: [], data_gaps: [] };
    }
    if (url.startsWith('/api/observability/sources')) {
      return { data_status: 'ok', items: [] };
    }
    if (url.startsWith('/api/asset-registry/status')) {
      return { jobs: [] };
    }
    return { data_status: 'ok', items: [], events: [] };
  });

  await new Promise((r) => setTimeout(r, 30));
  const sourceSelect = harness.elements.get('observationSource');
  assert.match(sourceSelect.innerHTML, /value="agent_runtime"/);
  assert.match(sourceSelect.innerHTML, /value="god_canvas"/);
  assert.match(sourceSelect.innerHTML, /value="asset_registry"/);
  assert.match(sourceSelect.innerHTML, /value="video_tasks"/);

  // 切换到 source=agent_runtime，确认请求携带 source=agent_runtime
  sourceSelect.value = 'agent_runtime';
  sourceSelect.dispatch('change');
  await new Promise((r) => setTimeout(r, 30));
  assert.ok(
    harness.requests.some((r) => r.url.startsWith('/api/observability/tasks') && r.url.includes('source=agent_runtime')),
    '切换来源后必须携带 source=agent_runtime 请求后端',
  );

  const taskRowsHtml = harness.elements.get('taskRows').innerHTML;
  assert.match(taskRowsHtml, /data-task-source="agent_runtime"/);
  assert.match(taskRowsHtml, /data-open-task-logs="run_774_alpha"/);
  assert.match(taskRowsHtml, /data-open-task-episode="prj_774_demo"/);
  assert.match(taskRowsHtml, /data-quick-agent-action="pause"/);
  assert.match(taskRowsHtml, /data-quick-agent-action="cancel"/);

  // 跳转日志页（source=agent_runtime & job_id=run_774_alpha）
  await harness.clickTarget({ 'data-open-task-logs': 'run_774_alpha' });
  assert.ok(
    harness.requests.some(
      (r) =>
        r.url.startsWith('/api/observability/events') &&
        r.url.includes('source=agent_runtime') &&
        r.url.includes('job_id=run_774_alpha'),
    ),
    '点击日志跳转必须按 source=agent_runtime 与 job_id 请求运行事件',
  );

  // 跳转剧集页（真实制片路由 /static/pages/production.html）
  await harness.clickTarget({ 'data-open-task-episode': 'prj_774_demo', 'data-run-id': 'run_774_alpha' });
  assert.equal(
    harness.location.href,
    '/static/pages/production.html?project_id=prj_774_demo&run_id=run_774_alpha',
  );
});

test('AC3.2: 快捷取消附确认、CAS expected_version、写后刷新，且 403 不伪造终态', async () => {
  let rejectWith403 = false;
  let currentStatus = 'running';
  let currentVersion = 7;

  const harness = createHarness(async (url, opts = {}) => {
    if (url === '/api/agent/runs/run_774_ctrl') {
      return {
        run: {
          run_id: 'run_774_ctrl',
          project_id: 'prj_774',
          status: currentStatus,
          current_stage: 'storyboard',
          version: currentVersion,
        },
      };
    }
    if (url === '/api/agent/runs/run_774_ctrl/cancel' && opts.method === 'POST') {
      if (rejectWith403) {
        throw new Error('403 Forbidden: 权限不足');
      }
      const payload = JSON.parse(opts.body);
      assert.equal(payload.expected_version, 7);
      assert.ok(payload.idempotency_key && payload.idempotency_key.length >= 8);
      assert.ok(payload.request_id && payload.request_id.length >= 1);
      currentStatus = 'cancelled';
      currentVersion = 8;
      return { ok: true };
    }
    if (url.startsWith('/api/observability/tasks')) {
      return {
        data_status: 'ok',
        items: [
          {
            job_id: 'run_774_ctrl',
            run_id: 'run_774_ctrl',
            source: 'agent_runtime',
            job_type: 'agent_run',
            stage: 'storyboard',
            status: currentStatus,
            project_id: 'prj_774',
            cancellable: currentStatus === 'running',
            version: currentVersion,
          },
        ],
      };
    }
    if (url.startsWith('/api/asset-registry/status')) return { jobs: [] };
    return { data_status: 'ok', items: [], events: [] };
  });

  await new Promise((r) => setTimeout(r, 30));

  // 1) 403 失败路径：诚实提示，绝不本地伪造 cancelled 终态
  rejectWith403 = true;
  await harness.clickTarget({ 'data-quick-agent-action': 'cancel', 'data-run-id': 'run_774_ctrl' });
  assert.match(harness.elements.get('taskDetailBody').innerHTML, /data-run-task-action="cancel"/);
  await harness.clickTarget({ 'data-run-task-action': 'cancel' });
  assert.match(harness.elements.get('taskToast').textContent, /403|权限/);
  assert.doesNotMatch(harness.elements.get('taskRows').innerHTML, /status-chip cancelled/);

  // 2) 正常取消路径：携带 CAS version 并触发写后刷新
  rejectWith403 = false;
  const tasksCountBefore = harness.requests.filter((r) => r.url.startsWith('/api/observability/tasks')).length;
  await harness.clickTarget({ 'data-run-task-action': 'cancel' });
  const tasksCountAfter = harness.requests.filter((r) => r.url.startsWith('/api/observability/tasks')).length;
  assert.ok(tasksCountAfter > tasksCountBefore, '写操作成功后必须刷新任务列表');
  assert.match(harness.elements.get('taskRows').innerHTML, /status-chip cancelled/);
});

test('AC3.3: 慢响应/乱序丢弃、AbortController 取消与单源降级不阻断健康源', async () => {
  let resolveSlowFirst = null;
  let firstSignal = null;
  let callIndex = 0;

  const harness = createHarness(
    (url, opts = {}) => {
      if (url.startsWith('/api/observability/tasks')) {
        callIndex += 1;
        if (callIndex === 1) {
          firstSignal = opts.signal;
          return new Promise((resolve) => {
            resolveSlowFirst = () =>
              resolve({
                data_status: 'ok',
                items: [{ job_id: 'stale_slow_task', source: 'god_canvas', status: 'running' }],
              });
          });
        }
        return Promise.resolve({
          data_status: 'degraded',
          degraded_sources: ['agent_runtime'],
          data_gaps: ['SOURCE_UNAVAILABLE:agent_runtime'],
          items: [
            {
              job_id: 'fresh_healthy_asset_job',
              source: 'asset_registry',
              job_type: 'asset.index',
              status: 'running',
            },
          ],
        });
      }
      if (url.startsWith('/api/asset-registry/status')) return Promise.resolve({ jobs: [] });
      return Promise.resolve({ data_status: 'ok', items: [], events: [] });
    },
    { embedded: true },
  );

  await new Promise((r) => setTimeout(r, 15));
  // 切换来源触发第二次请求，应取消第一次慢请求
  const sourceSelect = harness.elements.get('observationSource');
  sourceSelect.value = 'asset_registry';
  sourceSelect.dispatch('change');
  await new Promise((r) => setTimeout(r, 25));

  assert.equal(firstSignal?.aborted, true, '切源时必须通过 AbortController 取消前序慢请求');
  assert.match(harness.elements.get('taskRows').innerHTML, /fresh_healthy_asset_job/);
  // 单源降级提示中应包含具体降级源，且健康源正常渲染
  assert.match(harness.elements.get('observabilityNotice').innerHTML, /Agent 运行/);

  // 即使旧的慢响应晚到，也不得覆盖新列表
  resolveSlowFirst();
  await new Promise((r) => setTimeout(r, 25));
  assert.doesNotMatch(harness.elements.get('taskRows').innerHTML, /stale_slow_task/);
  assert.match(harness.elements.get('taskRows').innerHTML, /fresh_healthy_asset_job/);
});

test('P1-2 & P2-2 回归：embedded iframe 剧集页真实跳转 + 日志跳转清除残留 event_id', async () => {
  const harness = createHarness(
    async (url) => {
      if (url.startsWith('/api/observability/tasks')) {
        return {
          data_status: 'ok',
          items: [
            {
              job_id: 'run_774_embed',
              run_id: 'run_774_embed',
              source: 'agent_runtime',
              job_type: 'agent_run',
              stage: 'script',
              status: 'running',
              project_id: 'prj_774_embed',
              cancellable: true,
              version: 2,
            },
          ],
        };
      }
      if (url.startsWith('/api/asset-registry/status')) return { jobs: [] };
      return { data_status: 'ok', items: [], events: [] };
    },
    { embedded: true, search: '?embedded=1&view=logs&event_id=evt_stale_999' },
  );

  await new Promise((r) => setTimeout(r, 30));

  // P1-2: embedded iframe 点击剧集页必须导航顶层窗口到真实 /static/pages/production.html
  await harness.clickTarget({ 'data-open-task-episode': 'prj_774_embed', 'data-run-id': 'run_774_embed' });
  assert.equal(
    harness.topLocation.href,
    '/static/pages/production.html?project_id=prj_774_embed&run_id=run_774_embed',
    'embedded 模式下点击剧集页必须真实跳转顶层窗口到 production.html',
  );

  // P2-2: 预先选中了 event_id 深链后，点击某条 run 的「日志」必须清除残留 event_id
  const reqCountBefore = harness.requests.length;
  await harness.clickTarget({ 'data-open-task-logs': 'run_774_embed' });
  const newEventReqs = harness.requests
    .slice(reqCountBefore)
    .filter((r) => r.url.startsWith('/api/observability/events'));
  assert.ok(newEventReqs.length >= 1, '点击日志必须触发新的 /api/observability/events 请求');
  const latestEventUrl = newEventReqs[newEventReqs.length - 1].url;
  assert.match(latestEventUrl, /source=agent_runtime/);
  assert.match(latestEventUrl, /job_id=run_774_embed/);
  assert.doesNotMatch(latestEventUrl, /event_id=/, '点击运行任务日志时必须清除残留 event_id');
});

test('R2 P1-1 回归：embedded=1 嵌入态加载主体权限并支持暂停/取消与写后刷新', async () => {
  let currentStatus = 'running';
  let currentVersion = 5;
  const pausePayloads = [];

  const harness = createHarness(
    async (url, opts = {}) => {
      if (url === '/api/agent/runs/run_774_embed_ctrl') {
        return {
          run: {
            run_id: 'run_774_embed_ctrl',
            project_id: 'prj_774_embed',
            status: currentStatus,
            current_stage: 'video',
            version: currentVersion,
          },
        };
      }
      if (url === '/api/agent/runs/run_774_embed_ctrl/pause' && opts.method === 'POST') {
        const payload = JSON.parse(opts.body);
        pausePayloads.push(payload);
        currentStatus = 'paused';
        currentVersion = 6;
        return { ok: true };
      }
      if (url.startsWith('/api/observability/tasks')) {
        return {
          data_status: 'ok',
          items: [
            {
              job_id: 'run_774_embed_ctrl',
              run_id: 'run_774_embed_ctrl',
              source: 'agent_runtime',
              job_type: 'agent_run',
              stage: 'video',
              status: currentStatus,
              project_id: 'prj_774_embed',
              cancellable: currentStatus === 'running' || currentStatus === 'paused',
              version: currentVersion,
            },
          ],
        };
      }
      if (url.startsWith('/api/asset-registry/status')) return { jobs: [] };
      return { data_status: 'ok', items: [], events: [] };
    },
    { embedded: true, role: 'editor' },
  );

  await new Promise((r) => setTimeout(r, 30));
  assert.ok(
    harness.requests.some((r) => r.url === '/api/asset-auth/status'),
    'embedded 模式初始化必须拉取 /api/asset-auth/status 主体权限',
  );
  const rowsHtml = harness.elements.get('taskRows').innerHTML;
  assert.match(rowsHtml, /data-quick-agent-action="pause"/, 'embedded 模式下编辑权限应显示暂停按钮');
  assert.match(rowsHtml, /data-quick-agent-action="cancel"/, 'embedded 模式下编辑权限应显示取消按钮');

  // 触发快捷暂停 -> 详情确认区 -> 确认执行 -> 写后刷新
  await harness.clickTarget({ 'data-quick-agent-action': 'pause', 'data-run-id': 'run_774_embed_ctrl' });
  assert.match(
    harness.elements.get('taskDetailBody').innerHTML,
    /data-run-task-action="pause"/,
    'embedded 模式下详情弹窗必须渲染确认执行按钮',
  );
  const tasksCountBefore = harness.requests.filter((r) => r.url.startsWith('/api/observability/tasks')).length;
  await harness.clickTarget({ 'data-run-task-action': 'pause' });
  assert.equal(pausePayloads.length, 1);
  assert.equal(pausePayloads[0].expected_version, 5);
  assert.ok(pausePayloads[0].idempotency_key && pausePayloads[0].request_id);
  const tasksCountAfter = harness.requests.filter((r) => r.url.startsWith('/api/observability/tasks')).length;
  assert.ok(tasksCountAfter > tasksCountBefore, 'embedded 模式写操作成功后必须刷新任务列表');
  assert.match(harness.elements.get('taskRows').innerHTML, /status-chip paused/);

  // 只读权限（viewer）在 embedded 模式下不渲染写操作按钮
  const viewerHarness = createHarness(
    async (url) => {
      if (url.startsWith('/api/observability/tasks')) {
        return {
          data_status: 'ok',
          items: [
            {
              job_id: 'run_774_viewer',
              run_id: 'run_774_viewer',
              source: 'agent_runtime',
              status: 'running',
              project_id: 'prj_774_embed',
              cancellable: true,
              version: 1,
            },
          ],
        };
      }
      return { data_status: 'ok', items: [], events: [] };
    },
    { embedded: true, role: 'viewer' },
  );
  await new Promise((r) => setTimeout(r, 30));
  assert.doesNotMatch(viewerHarness.elements.get('taskRows').innerHTML, /data-quick-agent-action=/);
});

test('R2 P1-2 回归：409 REVISION_CONFLICT 提示状态变化并自动刷新列表与详情版本号', async () => {
  let currentStatus = 'running';
  let currentVersion = 7;
  let firstCancelConflict = true;
  const seenVersions = [];

  const harness = createHarness(
    async (url, opts = {}) => {
      if (url === '/api/agent/runs/run_774_conflict') {
        return {
          run: {
            run_id: 'run_774_conflict',
            project_id: 'prj_774',
            status: currentStatus,
            current_stage: 'storyboard',
            version: currentVersion,
          },
        };
      }
      if (url === '/api/agent/runs/run_774_conflict/cancel' && opts.method === 'POST') {
        const payload = JSON.parse(opts.body);
        seenVersions.push(payload.expected_version);
        if (firstCancelConflict) {
          firstCancelConflict = false;
          // 模拟服务端并发已推进到 version=9
          currentStatus = 'waiting_review';
          currentVersion = 9;
          const err = new Error('版本冲突');
          err.status = 409;
          err.code = 'REVISION_CONFLICT';
          throw err;
        }
        assert.equal(payload.expected_version, 9, '冲突自动刷新后再次提交必须携带最新版本号');
        currentStatus = 'cancelled';
        currentVersion = 10;
        return { ok: true };
      }
      if (url.startsWith('/api/observability/tasks')) {
        return {
          data_status: 'ok',
          items: [
            {
              job_id: 'run_774_conflict',
              run_id: 'run_774_conflict',
              source: 'agent_runtime',
              job_type: 'agent_run',
              stage: 'storyboard',
              status: currentStatus,
              project_id: 'prj_774',
              cancellable: currentStatus !== 'cancelled',
              version: currentVersion,
            },
          ],
        };
      }
      if (url.startsWith('/api/asset-registry/status')) return { jobs: [] };
      return { data_status: 'ok', items: [], events: [] };
    },
    { embedded: true, role: 'editor' },
  );

  await new Promise((r) => setTimeout(r, 30));
  await harness.clickTarget({ 'data-quick-agent-action': 'cancel', 'data-run-id': 'run_774_conflict' });
  const tasksBefore = harness.requests.filter((r) => r.url.startsWith('/api/observability/tasks')).length;
  const detailBefore = harness.requests.filter((r) => r.url === '/api/agent/runs/run_774_conflict').length;

  // 第一次取消命中 409 REVISION_CONFLICT
  await harness.clickTarget({ 'data-run-task-action': 'cancel' });
  assert.match(harness.elements.get('taskToast').textContent, /状态已变化/);
  const tasksAfter = harness.requests.filter((r) => r.url.startsWith('/api/observability/tasks')).length;
  const detailAfter = harness.requests.filter((r) => r.url === '/api/agent/runs/run_774_conflict').length;
  assert.ok(tasksAfter > tasksBefore, '409 冲突后必须自动刷新任务列表');
  assert.ok(detailAfter > detailBefore, '409 冲突后必须自动刷新当前详情以获取最新版本号');
  assert.doesNotMatch(harness.elements.get('taskRows').innerHTML, /status-chip cancelled/);

  // 刷新后再次确认并取消，应携带刷新后的 version=9 成功
  await harness.clickTarget({ 'data-confirm-task-action': 'cancel' });
  await harness.clickTarget({ 'data-run-task-action': 'cancel' });
  assert.deepEqual(seenVersions, [7, 9]);
  assert.match(harness.elements.get('taskRows').innerHTML, /status-chip cancelled/);
});

test('QA Blocker 1 回归：剧集页按钮透传 pipeline_id 且 production-controller 优先选中目标剧集', async () => {
  const harness = createHarness(
    async (url) => {
      if (url.startsWith('/api/observability/tasks')) {
        return {
          data_status: 'ok',
          items: [
            {
              job_id: 'run_ep_0002',
              run_id: 'run_ep_0002',
              pipeline_id: 'ep-0002',
              source: 'agent_runtime',
              job_type: 'agent_run',
              stage: 'script',
              status: 'running',
              project_id: 'prj_774_ep',
              cancellable: true,
              version: 3,
            },
          ],
        };
      }
      if (url.startsWith('/api/asset-registry/status')) return { jobs: [] };
      return { data_status: 'ok', items: [], events: [] };
    },
    { embedded: true },
  );

  await new Promise((r) => setTimeout(r, 30));
  const rowsHtml = harness.elements.get('taskRows').innerHTML;
  assert.match(rowsHtml, /data-open-task-episode="prj_774_ep"/);
  assert.match(rowsHtml, /data-pipeline-id="ep-0002"/);

  await harness.clickTarget({
    'data-open-task-episode': 'prj_774_ep',
    'data-pipeline-id': 'ep-0002',
    'data-run-id': 'run_ep_0002',
  });
  assert.equal(
    harness.topLocation.href,
    '/static/pages/production.html?project_id=prj_774_ep&pipeline_id=ep-0002&run_id=run_ep_0002',
    '点击剧集页必须透传 pipeline_id=ep-0002 与 run_id=run_ep_0002',
  );

  // 验证 production-controller.js 路由初始化优先按 pipeline_id / run_id 匹配目标剧集而非硬编码首条
  const { readProductionControllerBundle } = await import('./production-bundle-harness.mjs');
  const prodControllerJs = readProductionControllerBundle(repoRoot);
  const matchBlock = prodControllerJs.match(
    /const requestedPipelineId =[\s\S]*?\|\| candidatePipelines\[0\];/,
  );
  assert.ok(matchBlock, 'production-controller.js 必须包含基于 pipeline_id/run_id 的剧集匹配逻辑');
  const selectPipeline = new Function(
    'params',
    'pipelines',
    'state',
    `${matchBlock[0]}\nreturn pipeline;`,
  );
  const mockPipelines = [
    { project_id: 'prj_774_ep', pipeline_id: 'ep-0001', run_id: 'run_ep_0001' },
    { project_id: 'prj_774_ep', pipeline_id: 'ep-0002', run_id: 'run_ep_0002' },
  ];
  const byPipelineId = selectPipeline(
    new URLSearchParams('project_id=prj_774_ep&pipeline_id=ep-0002&run_id=run_ep_0002'),
    mockPipelines,
    { projectId: 'prj_774_ep' },
  );
  assert.equal(byPipelineId?.pipeline_id, 'ep-0002');
  const byRunId = selectPipeline(
    new URLSearchParams('project_id=prj_774_ep&run_id=run_ep_0002'),
    mockPipelines,
    { projectId: 'prj_774_ep' },
  );
  assert.equal(byRunId?.pipeline_id, 'ep-0002');
});

test('QA Blocker 2 回归：点击日志仅限定日志视图，切回任务页或切源不锁死任务列表', async () => {
  const allTasks = [
    {
      job_id: 'run_ep_0002',
      run_id: 'run_ep_0002',
      pipeline_id: 'ep-0002',
      source: 'agent_runtime',
      job_type: 'agent_run',
      stage: 'script',
      status: 'running',
      project_id: 'prj_774_ep',
      cancellable: true,
      version: 2,
    },
    {
      job_id: 'vid_0001',
      source: 'video_tasks',
      job_type: 'video.generate',
      stage: 'render',
      status: 'completed',
      project_id: 'prj_774_ep',
      cancellable: false,
    },
  ];

  const harness = createHarness(
    async (url) => {
      if (url.startsWith('/api/observability/tasks')) {
        const parsed = new URL(url, 'http://127.0.0.1');
        const sourceFilter = parsed.searchParams.get('source') || '';
        const jobFilter = parsed.searchParams.get('job_id') || '';
        const filtered = allTasks.filter((t) => {
          if (sourceFilter && sourceFilter !== 'all' && t.source !== sourceFilter) return false;
          if (jobFilter && t.job_id !== jobFilter && t.run_id !== jobFilter) return false;
          return true;
        });
        return { data_status: 'ok', items: filtered, degraded_sources: [], data_gaps: [] };
      }
      if (url.startsWith('/api/asset-registry/status')) return { jobs: [] };
      return { data_status: 'ok', items: [], events: [] };
    },
    { embedded: true },
  );

  await new Promise((r) => setTimeout(r, 30));
  assert.match(harness.elements.get('taskRows').innerHTML, /run_ep_0002/);
  assert.match(harness.elements.get('taskRows').innerHTML, /vid_0001/);

  // 1) 点击某条 run 的「日志」：日志请求带 source=agent_runtime & job_id=run_ep_0002
  const reqIdxBeforeLog = harness.requests.length;
  await harness.clickTarget({ 'data-open-task-logs': 'run_ep_0002' });
  const postLogReqs = harness.requests.slice(reqIdxBeforeLog);
  assert.ok(
    postLogReqs.some(
      (r) =>
        r.url.startsWith('/api/observability/events') &&
        r.url.includes('source=agent_runtime') &&
        r.url.includes('job_id=run_ep_0002'),
    ),
    '点击日志必须按 run_id 查询运行事件',
  );
  assert.ok(
    postLogReqs
      .filter((r) => r.url.startsWith('/api/observability/tasks'))
      .every((r) => !r.url.includes('job_id=')),
    '点击日志不得把 job_id 锁定到 /api/observability/tasks 请求上',
  );

  // 2) 切回「任务」Tab：应返回全部 2 条任务而非被锁死为 1 条
  await harness.clickTarget({ 'data-view': 'tasks' });
  assert.match(harness.elements.get('taskRows').innerHTML, /run_ep_0002/);
  assert.match(harness.elements.get('taskRows').innerHTML, /vid_0001/);

  // 3) 切换来源为 all 与 video_tasks：均正常返回匹配全集
  const sourceSelect = harness.elements.get('observationSource');
  sourceSelect.value = 'all';
  sourceSelect.dispatch('change');
  await new Promise((r) => setTimeout(r, 30));
  assert.match(harness.elements.get('taskRows').innerHTML, /run_ep_0002/);
  assert.match(harness.elements.get('taskRows').innerHTML, /vid_0001/);

  sourceSelect.value = 'video_tasks';
  sourceSelect.dispatch('change');
  await new Promise((r) => setTimeout(r, 30));
  assert.doesNotMatch(harness.elements.get('taskRows').innerHTML, /run_ep_0002/);
  assert.match(harness.elements.get('taskRows').innerHTML, /vid_0001/);
  assert.ok(
    harness.requests
      .filter((r) => r.url.startsWith('/api/observability/tasks'))
      .every((r) => !r.url.includes('job_id=')),
    '整个切换链路中任务查询不应残留 job_id 过滤参数',
  );
});

test('QA Blocker 3 回归：embedded 态单源损坏返回 degraded 空列表时清空陈旧行并展示降级源提示', async () => {
  let degradeNext = false;
  const harness = createHarness(
    async (url) => {
      if (url.startsWith('/api/observability/tasks')) {
        if (!degradeNext) {
          return {
            data_status: 'ok',
            items: [
              {
                job_id: 'vid_prev_round',
                source: 'video_tasks',
                job_type: 'video.generate',
                stage: 'render',
                status: 'completed',
              },
            ],
            degraded_sources: [],
            data_gaps: [],
          };
        }
        return {
          data_status: 'degraded',
          items: [],
          degraded_sources: ['agent_runtime'],
          data_gaps: ['SOURCE_UNAVAILABLE:agent_runtime'],
        };
      }
      if (url.startsWith('/api/asset-registry/status')) return { jobs: [] };
      return { data_status: 'ok', items: [], events: [] };
    },
    { embedded: true },
  );

  await new Promise((r) => setTimeout(r, 30));
  assert.match(harness.elements.get('taskRows').innerHTML, /vid_prev_round/);

  // 下一轮任务源真实降级且 items=[]
  degradeNext = true;
  const sourceSelect = harness.elements.get('observationSource');
  sourceSelect.value = 'agent_runtime';
  sourceSelect.dispatch('change');
  await new Promise((r) => setTimeout(r, 30));

  const taskRowsHtml = harness.elements.get('taskRows').innerHTML;
  const noticeHtml = harness.elements.get('observabilityNotice').innerHTML;
  assert.doesNotMatch(taskRowsHtml, /vid_prev_round/, '降级空结果不得保留上一轮陈旧任务行');
  assert.match(noticeHtml, /notice-degraded/, '降级空结果必须在顶部横幅渲染 .notice-degraded');
  assert.match(noticeHtml, /Agent 运行/, '顶部降级横幅必须指明具体降级源「Agent 运行」');
  assert.match(noticeHtml, /data-gw-degradation="error"/, '顶部横幅需保持错误态降级标记');
});
