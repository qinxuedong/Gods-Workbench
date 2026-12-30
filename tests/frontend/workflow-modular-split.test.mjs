/**
 * 工作流子模块顺序加载、冻结公开门面、单命名空间协作与异步代际守卫回归测试。
 * 真实按 web/pages/workflow.html 的经典 <script src> 顺序逐一载入全部子模块与薄控制器。
 */
import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { createContext, runInContext } from 'node:vm';
import { webcrypto } from 'node:crypto';

const ROOT = new URL('../../', import.meta.url);
const readRel = rel => readFileSync(new URL(rel, ROOT), 'utf8');

function extractWorkflowScriptPaths() {
  const html = readRel('web/pages/workflow.html');
  const paths = [];
  for (const match of html.matchAll(/<script\s+src="(\/static\/js\/(?:modules\/workflow\/[^"?]+|controllers\/workflow-controller\.js))(?:\?[^"]*)?"\s*><\/script>/g)) {
    paths.push(match[1].replace('/static/', 'web/'));
  }
  return paths;
}

function createWorkflowHarness(fetchImpl, options = {}) {
  const timers = new Map();
  let nextTimerId = 1;
  const elements = new Map();
  const listeners = new Map();
  const storage = new Map();
  const session = new Map();
  const invalidations = [];
  const apiFetchCalls = [];
  const rawFetchCalls = [];
  let currentHref = options.href || 'http://127.0.0.1:2077/static/pages/workflow.html?project_id=proj-a&canvas_id=cnv-1&canvas_version=2&project_version=3';

  const makeEl = id => {
    if (!elements.has(id)) {
      elements.set(id, {
        id,
        innerHTML: '',
        textContent: '',
        value: '',
        style: {},
        dataset: {},
        disabled: false,
        classList: { add() {}, remove() {}, toggle() {}, contains: () => false },
        setAttribute() {},
        removeAttribute() {},
        getAttribute: () => null,
        addEventListener() {},
        removeEventListener() {},
        querySelector: () => null,
        querySelectorAll: () => [],
        closest: () => null,
        contains: () => false,
      });
    }
    return elements.get(id);
  };

  const authGate = {
    revision: 1,
    loaded: true,
    paused: new Set(),
    isAuthenticated: () => true,
    wait: async () => true,
    invalidate(code, rev, domain) {
      invalidations.push({ code, rev, domain });
    },
  };

  const gwApiFetch = async (url, init = {}) => {
    apiFetchCalls.push({ url, init });
    return fetchImpl(url, init);
  };

  const rawFetch = async (url, init = {}) => {
    rawFetchCalls.push({ url, init });
    return fetchImpl(url, init);
  };

  const win = {
    GW: { apiFetch: gwApiFetch },
    GWAuthGate: authGate,
    GWDegradation: {
      statusKind: status => (status === 503 ? 'service_unavailable' : 'error'),
      noticeHtml: (_kind, msg) => `<div class="gw-notice">${msg}</div>`,
    },
    FloatingDismissal: {
      register() {},
      closeSurface: () => true,
    },
    location: {
      get href() { return currentHref; },
      set href(v) { currentHref = String(v); },
      get search() { return new URL(currentHref).search; },
      get pathname() { return new URL(currentHref).pathname; },
      get hash() { return new URL(currentHref).hash; },
    },
    history: {
      state: {},
      replaceState(_st, _title, nextUrl) {
        currentHref = new URL(String(nextUrl), currentHref).toString();
      },
    },
    localStorage: {
      getItem: k => (storage.has(k) ? storage.get(k) : null),
      setItem: (k, v) => storage.set(k, String(v)),
      removeItem: k => storage.delete(k),
    },
    sessionStorage: {
      getItem: k => (session.has(k) ? session.get(k) : null),
      setItem: (k, v) => session.set(k, String(v)),
      removeItem: k => session.delete(k),
    },
    addEventListener(type, fn) {
      const list = listeners.get(type) || [];
      list.push(fn);
      listeners.set(type, list);
    },
    removeEventListener(type, fn) {
      const list = listeners.get(type) || [];
      listeners.set(type, list.filter(x => x !== fn));
    },
    dispatchEvent(event) {
      for (const fn of listeners.get(event.type) || []) fn(event);
    },
    innerWidth: 1440,
    innerHeight: 900,
    open: () => null,
  };

  const doc = {
    readyState: 'loading',
    addEventListener() {},
    removeEventListener() {},
    getElementById: id => makeEl(id),
    createElement: () => makeEl(`dyn-${Math.random()}`),
    querySelector: () => null,
    querySelectorAll: () => [],
  };

  const context = createContext({
    window: win,
    document: doc,
    localStorage: win.localStorage,
    sessionStorage: win.sessionStorage,
    location: win.location,
    history: win.history,
    CSS: { escape: v => String(v) },
    AbortController,
    URL,
    URLSearchParams,
    crypto: webcrypto,
    console: { log() {}, warn() {}, error() {} },
    setTimeout: fn => {
      const id = nextTimerId++;
      timers.set(id, { kind: 'timeout', fn });
      return id;
    },
    clearTimeout: id => timers.delete(id),
    setInterval: fn => {
      const id = nextTimerId++;
      timers.set(id, { kind: 'interval', fn });
      return id;
    },
    clearInterval: id => timers.delete(id),
    fetch: rawFetch,
  });

  const scripts = extractWorkflowScriptPaths();
  for (const rel of scripts) {
    runInContext(readRel(rel), context, { filename: rel });
  }
  runInContext('workbenchRoot = { querySelector: id => document.getElementById(id.replace(/^#/, "")), querySelectorAll: () => [] };', context);

  return {
    context,
    win,
    doc,
    timers,
    storage,
    invalidations,
    apiFetchCalls,
    rawFetchCalls,
    scripts,
    getHref: () => currentHref,
    getState: () => runInContext('state', context),
    run: code => runInContext(code, context),
  };
}

const jsonResp = (data, status = 200) => ({
  ok: status >= 200 && status < 300,
  status,
  json: async () => data,
});

test('workflow.html 按经典 script src 顺序加载全部 10 个子模块与薄控制器并暴露冻结门面', () => {
  const scripts = extractWorkflowScriptPaths();
  assert.equal(scripts.length, 11, '应精确包含 10 个子模块与 1 个薄控制器');
  assert.equal(scripts[0], 'web/js/modules/workflow/workflow-state.js');
  assert.equal(scripts[scripts.length - 1], 'web/js/controllers/workflow-controller.js');
  for (const rel of scripts) {
    assert.ok(existsSync(fileURLToPath(new URL(rel, ROOT))), `脚本文件必须存在: ${rel}`);
  }

  const h = createWorkflowHarness(async () => jsonResp({}));
  assert.equal(Object.isFrozen(h.win.WorkbenchWorkflow), true);
  assert.equal(Object.isFrozen(h.win.WorkbenchWorkshop), true);
  assert.equal(typeof h.win.WorkbenchWorkflow.init, 'function');
  assert.equal(typeof h.win.WorkbenchWorkflow.rebind, 'function');
  assert.equal(typeof h.win.WorkbenchWorkflow.dispose, 'function');
  assert.equal(typeof h.win.WorkbenchWorkshop.prevProject, 'function');
  assert.equal(typeof h.win.WorkbenchWorkshop.nextProject, 'function');
  assert.equal(typeof h.win.WorkbenchWorkflow.restoreWorkflowTask, 'function');
  assert.equal(typeof h.win.WorkbenchWorkflow.getActiveTaskId, 'function');
  assert.equal(typeof h.win.WorkbenchWorkflow.getProjectContext, 'function');
  assert.equal(typeof h.win.WorkbenchWorkflow.renderProjectContextBadge, 'function');
  assert.equal(h.win.GW._workflow, undefined, '不引入无人读取的死注册表对象');
});

test('异步乱序与失败/取消：旧 selectWorkflow 慢回包被丢弃，401 停表失效，dispose 清理全部计时器', async () => {
  let resolveOld;
  const oldPromise = new Promise(resolve => { resolveOld = resolve; });

  const h = createWorkflowHarness(async url => {
    if (url.includes('/item/wf-old')) return oldPromise;
    if (url.includes('/item/wf-new')) {
      return jsonResp({ workflow_id: 'wf-new', name: '新工作流', version: 2, nodes: [], connections: [], actuator_params: [] });
    }
    if (url.includes('/unauthorized')) {
      return jsonResp({ detail: { code: 'UNAUTHORIZED', message: '未登录' } }, 401);
    }
    return jsonResp({});
  });

  const st = h.getState();
  st.authPrincipalKey = 'local_account:admin';

  const pOld = h.run('selectWorkflow("wf-old")');
  const pNew = h.run('selectWorkflow("wf-new")');
  await pNew;
  assert.equal(h.getState().currentWorkflow?.workflow_id, 'wf-new');

  resolveOld(jsonResp({ workflow_id: 'wf-old', name: '旧工作流', version: 1, nodes: [], connections: [], actuator_params: [] }));
  await pOld;
  assert.equal(h.getState().currentWorkflow?.workflow_id, 'wf-new', '慢返回的旧代际结果不得覆盖新选中工作流');

  st.pollTimer = h.run('setInterval(() => {}, 3000)');
  st.comfySyncTimer = h.run('setInterval(() => {}, 2500)');
  assert.equal(h.timers.size, 2);
  await assert.rejects(() => h.run('apiFetch("/api/god_workflow/unauthorized")'));
  assert.equal(h.timers.size, 0, '401 必须立即清理轮询与同步计时器');
  assert.equal(h.invalidations.length, 1);
  assert.equal(h.invalidations[0].code, 401);
  assert.equal(h.getState().currentWorkflow?.workflow_id, 'wf-new', '失败不得丢失既有有效工作流');

  st.pollTimer = h.run('setInterval(() => {}, 3000)');
  h.win.WorkbenchWorkflow.dispose();
  assert.equal(h.timers.size, 0, 'dispose 必须清理活动计时器');
});

test('顶栏项目窄切换经 window.GW.apiFetch 执行并清除原项目画布参数', async () => {
  const h = createWorkflowHarness(async url => {
    if (url.includes('/api/asset-registry/projects')) {
      return jsonResp({
        projects: [
          { project_id: 'proj-a', name: '项目甲' },
          { project_id: 'proj-b', name: '《项目乙》' },
        ],
      });
    }
    return jsonResp({});
  });

  await h.win.WorkbenchWorkshop.nextProject();
  assert.equal(h.apiFetchCalls.length, 1, '目录读取应经由 window.GW.apiFetch');
  assert.equal(h.rawFetchCalls.length, 0, '不应绕过 window.GW.apiFetch 直接裸调 fetch');
  const nextUrl = new URL(h.getHref());
  assert.equal(nextUrl.searchParams.get('project_id'), 'proj-b');
  assert.equal(nextUrl.searchParams.get('canvas_id'), null);
  assert.equal(nextUrl.searchParams.get('canvas_version'), null);
  assert.equal(nextUrl.searchParams.get('project_version'), null);
  assert.equal(h.doc.getElementById('workshopProjectTitle').textContent, '《项目乙》· 工作流');
  assert.equal(h.storage.get('workspace_project_id'), 'proj-b');
});
