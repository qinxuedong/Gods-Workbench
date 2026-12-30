/**
 * QIN-827: 可灵 CLI 接入真实视频生成（kling_cli 协议）前端运行态 DOM 行为回归测试
 * 通过 node:vm 真实加载并执行 web/js/modules/api-settings.js 与 web/js/controllers/production-controller.js，
 * 覆盖：#providerList 豁免回显、官方 body.availableModels 与 commands 目录解析、
 * /api/cli/kling/models 分流（不走 POST /api/providers/fetch-models）、
 * 慢响应 + 快速切档案 AbortController/代际乱序丢弃、403 只读保留、失败不污染、写后刷新回读，
 * 以及 production-controller.js 运行态放行 kling_cli 视频生成入口。
 */

import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import { fileURLToPath } from 'node:url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const REPO_ROOT = path.resolve(__dirname, '../..');

const apiSettingsHtml = fs.readFileSync(
  path.join(REPO_ROOT, 'web/embeds/api-settings.html'),
  'utf8',
);
const apiSettingsScriptPaths = [
  ...apiSettingsHtml.matchAll(/<script\s+src="\/static\/(js\/modules\/api-settings(?:\/[^"?]+)?\.js)(?:\?[^"]*)?"><\/script>/g),
].map(m => `web/${m[1]}`);
const apiSettingsScripts = apiSettingsScriptPaths.map(rel => ({
  filename: rel,
  source: fs.readFileSync(path.join(REPO_ROOT, rel), 'utf8'),
}));
const apiSettingsCss = fs.readFileSync(
  path.join(REPO_ROOT, 'web/css/pages/api-settings.css'),
  'utf8',
);
import { readProductionControllerBundle } from './production-bundle-harness.mjs';

const productionControllerJs = readProductionControllerBundle(REPO_ROOT);

function createClassList(initial = []) {
  const set = new Set(initial);
  return {
    add: (...names) => names.forEach(n => n && set.add(n)),
    remove: (...names) => names.forEach(n => set.delete(n)),
    toggle: (name, force) => {
      if (force === undefined) {
        if (set.has(name)) {
          set.delete(name);
          return false;
        }
        set.add(name);
        return true;
      }
      if (force) set.add(name);
      else set.delete(name);
      return Boolean(force);
    },
    contains: name => set.has(name),
    toArray: () => Array.from(set),
  };
}

function createMockElement(id = '', tagName = 'DIV') {
  const listeners = new Map();
  const attrs = new Map();
  const styleProps = new Map();
  let _innerHTML = '';
  let _textContent = '';
  const el = {
    id,
    tagName: tagName.toUpperCase(),
    value: '',
    checked: false,
    disabled: false,
    hidden: false,
    open: false,
    dataset: {},
    options: [],
    children: [],
    classList: createClassList(),
    style: new Proxy(
      {
        setProperty(k, v) { styleProps.set(k, String(v)); },
        removeProperty(k) { styleProps.delete(k); },
        getPropertyValue(k) { return styleProps.get(k) || ''; },
      },
      {
        get(target, prop) {
          if (prop in target) return target[prop];
          return styleProps.get(String(prop)) || '';
        },
        set(target, prop, val) {
          styleProps.set(String(prop), String(val));
          return true;
        },
      },
    ),
    get innerHTML() { return _innerHTML; },
    set innerHTML(v) { _innerHTML = String(v ?? ''); },
    get textContent() { return _textContent; },
    set textContent(v) { _textContent = String(v ?? ''); },
    getAttribute(k) { return attrs.has(k) ? attrs.get(k) : null; },
    setAttribute(k, v) { attrs.set(k, String(v)); },
    removeAttribute(k) { attrs.delete(k); },
    hasAttribute(k) { return attrs.has(k); },
    addEventListener(type, fn) {
      if (!listeners.has(type)) listeners.set(type, []);
      listeners.get(type).push(fn);
    },
    removeEventListener(type, fn) {
      const list = listeners.get(type) || [];
      listeners.set(type, list.filter(f => f !== fn));
    },
    dispatchEvent(event) {
      const ev = typeof event === 'string' ? { type: event } : event;
      ev.target = ev.target || el;
      ev.currentTarget = el;
      ev.preventDefault = ev.preventDefault || (() => {});
      ev.stopPropagation = ev.stopPropagation || (() => {});
      for (const fn of listeners.get(ev.type) || []) fn(ev);
      return true;
    },
    focus() {},
    blur() {},
    scrollIntoView() {},
    closest() { return null; },
    matches() { return false; },
    querySelector() { return null; },
    querySelectorAll() { return []; },
    appendChild(child) { el.children.push(child); return child; },
    replaceChildren(...nodes) { el.children = nodes; _innerHTML = ''; },
    remove() {},
  };
  return el;
}

function bootApiSettingsRuntime(fetchImpl) {
  const byId = new Map();
  // 从真实 api-settings.html 提取所有 id，确保与真实模板 1:1 对齐
  for (const m of apiSettingsHtml.matchAll(/\bid="([^"]+)"/g)) {
    const id = m[1];
    if (!byId.has(id)) byId.set(id, createMockElement(id));
  }
  const pageRoot = createMockElement('apiSettingsPage', 'DIV');
  pageRoot.classList.add('api-settings-page');
  const docEl = createMockElement('html', 'HTML');
  const bodyEl = createMockElement('body', 'BODY');
  const docListeners = new Map();
  const winListeners = new Map();
  const storage = new Map();

  const documentMock = {
    documentElement: docEl,
    body: bodyEl,
    readyState: 'complete',
    getElementById(id) {
      if (!byId.has(id)) byId.set(id, createMockElement(id));
      return byId.get(id);
    },
    querySelector(sel) {
      if (sel === '.api-settings-page') return pageRoot;
      const idMatch = sel.match(/^#([A-Za-z0-9_-]+)$/);
      if (idMatch) return this.getElementById(idMatch[1]);
      return null;
    },
    querySelectorAll(sel) {
      if (sel === '.api-settings-page') return [pageRoot];
      return [];
    },
    createElement(tag) { return createMockElement('', tag); },
    addEventListener(type, fn) {
      if (!docListeners.has(type)) docListeners.set(type, []);
      docListeners.get(type).push(fn);
    },
    removeEventListener() {},
  };

  const windowMock = {
    document: documentMock,
    location: {
      origin: 'http://127.0.0.1:2077',
      href: 'http://127.0.0.1:2077/embeds/api-settings.html',
      search: '',
      hash: '',
    },
    parent: null,
    localStorage: {
      getItem: k => (storage.has(k) ? storage.get(k) : null),
      setItem: (k, v) => storage.set(k, String(v)),
      removeItem: k => storage.delete(k),
    },
    sessionStorage: {
      getItem: () => null,
      setItem() {},
      removeItem() {},
    },
    navigator: { clipboard: { writeText: async () => {} } },
    getComputedStyle: () => ({ animationName: '', backgroundImage: '', backgroundColor: '', boxShadow: '' }),
    lucide: { createIcons() {} },
    fetch: async (url, init) => {
      const resp = await fetchImpl(url, init);
      const rawText = await resp.text();
      return {
        ...resp,
        text: async () => rawText,
        json: async () => vm.runInContext('JSON.parse', context)(rawText),
      };
    },
    AbortController: globalThis.AbortController,
    URLSearchParams: globalThis.URLSearchParams,
    URL: globalThis.URL,
    Headers: globalThis.Headers,
    setTimeout: globalThis.setTimeout,
    clearTimeout: globalThis.clearTimeout,
    setInterval: globalThis.setInterval,
    clearInterval: globalThis.clearInterval,
    confirm: () => true,
    alert: () => {},
    postMessage() {},
    addEventListener(type, fn) {
      if (!winListeners.has(type)) winListeners.set(type, []);
      winListeners.get(type).push(fn);
    },
    removeEventListener() {},
    console,
    Date,
    Math,
    JSON,
    Object,
    Array,
    Set,
    Map,
    Promise,
    Error,
    RegExp,
    Number,
    String,
    Boolean,
    encodeURIComponent,
    decodeURIComponent,
    parseInt,
    parseFloat,
    isNaN,
    isFinite,
  };
  windowMock.window = windowMock;
  windowMock.self = windowMock;
  windowMock.globalThis = windowMock;

  const context = vm.createContext(windowMock);
  for (const script of apiSettingsScripts) {
    vm.runInContext(script.source, context, { filename: script.filename });
  }
  return { context, byId, pageRoot, windowMock };
}

function jsonResponse(payload, status = 200) {
  return {
    ok: status >= 200 && status < 300,
    status,
    headers: { get: () => 'application/json' },
    json: async () => payload,
    text: async () => JSON.stringify(payload),
  };
}

async function flushMicrotasks(rounds = 8) {
  for (let i = 0; i < rounds; i += 1) {
    await Promise.resolve();
  }
}

test('运行态 AC1/AC2: api-settings.js 渲染 kling 于 #providerList、拉取模型分流 /api/cli/kling/models 并解析官方 body.availableModels', async () => {
  const calls = [];
  const fetchMock = async (url, init = {}) => {
    calls.push({ url: String(url), method: init.method || 'GET', signal: init.signal });
    if (String(url).startsWith('/api/providers') && (init.method || 'GET') === 'GET') {
      return jsonResponse({
        revision: 3,
        providers: [
          {
            id: 'kling-prod',
            name: '可灵生产账号',
            protocol: 'kling',
            base_url: '',
            video_protocol: 'kling_cli',
            cli_profile_id: 'team_cn',
            video_models: ['kling-v1'],
          },
        ],
      });
    }
    if (String(url).startsWith('/api/cli/kling/profiles')) {
      return jsonResponse({
        profiles: [
          { profile_id: 'default', label: '默认档案', region: 'cn' },
          { profile_id: 'team_cn', label: '国内主力', region: 'cn' },
        ],
      });
    }
    if (String(url).startsWith('/api/cli/kling/models')) {
      // 官方 @klingai/cli-cn body.availableModels 结构
      return jsonResponse({
        ok: true,
        status: 200,
        body: {
          availableModels: {
            text_to_video: [
              {
                model: 'kling-v2-master',
                arguments: [
                  { name: 'duration', allowedValues: ['5', '10'] },
                  { name: 'aspectRatio', allowedValues: ['16:9', '9:16'] },
                ],
              },
              { model: 'kling-v1-6' },
            ],
          },
        },
      });
    }
    return jsonResponse({ ok: true });
  };

  const { context, byId, windowMock } = bootApiSettingsRuntime(fetchMock);
  await vm.runInContext('loadProviders()', context);
  await flushMicrotasks();

  // #providerList 必须展示 kling Provider（豁免 CLI_PROTOCOLS 隐藏）
  assert.match(byId.get('providerList').innerHTML, /kling-prod/);
  assert.equal(byId.get('protocolInput').value, 'kling');
  assert.equal(byId.get('videoProtocolInput').value, 'kling_cli');
  assert.equal(byId.get('cliProfileIdInput').value, 'team_cn');
  assert.equal(windowMock.document.body.classList.contains('show-kling'), true);

  // 点击/触发拉取模型：必须走 GET /api/cli/kling/models?profile_id=team_cn，绝不走 POST /api/providers/fetch-models
  await vm.runInContext("performModelProbe('fetch-models')", context);
  await flushMicrotasks();

  assert.ok(
    calls.some(c => c.method === 'GET' && c.url === '/api/cli/kling/models?profile_id=team_cn'),
    `未命中 /api/cli/kling/models: ${JSON.stringify(calls)}`,
  );
  assert.ok(
    !calls.some(c => c.url.includes('/api/providers/fetch-models')),
    'kling 协议不得请求 POST /api/providers/fetch-models',
  );
  const fetched = vm.runInContext('lastFetchedAll', context);
  assert.deepEqual(Array.from(fetched), ['kling-v2-master', 'kling-v1-6']);
  assert.equal(byId.get('openPickerBtn').disabled, false);
  assert.match(byId.get('verifyResult').innerHTML, /kling-prod|team_cn/);
});

test('运行态 AC7: 慢响应 + 快速切换档案触发 AbortController 与代际 token 乱序丢弃旧响应', async () => {
  let resolveSlowA;
  const abortedSignals = [];
  const fetchMock = async (url, init = {}) => {
    const u = String(url);
    if (u.startsWith('/api/providers')) {
      return jsonResponse({
        revision: 4,
        providers: [
          {
            id: 'kling-a',
            name: '可灵 A',
            protocol: 'kling',
            base_url: '',
            video_protocol: 'kling_cli',
            cli_profile_id: 'team_cn',
            video_models: ['kling-old'],
          },
          {
            id: 'kling-b',
            name: '可灵 B',
            protocol: 'kling',
            base_url: '',
            video_protocol: 'kling_cli',
            cli_profile_id: 'team_global',
            video_models: ['kling-global-v1'],
          },
        ],
      });
    }
    if (u.startsWith('/api/cli/kling/profiles')) {
      return jsonResponse({
        profiles: [
          { profile_id: 'team_cn', label: '国内', region: 'cn' },
          { profile_id: 'team_global', label: '国际', region: 'global' },
        ],
      });
    }
    if (u.includes('profile_id=team_cn')) {
      return new Promise((resolve, reject) => {
        if (init.signal) {
          init.signal.addEventListener('abort', () => {
            abortedSignals.push('team_cn');
            const err = new Error('Aborted');
            err.name = 'AbortError';
            reject(err);
          });
        }
        resolveSlowA = () => resolve(jsonResponse({
          commands: { text_to_video: { models: [{ model: 'stale-cn-model' }] } },
        }));
      });
    }
    if (u.includes('profile_id=team_global')) {
      return jsonResponse({
        commands: { text_to_video: { models: [{ model: 'fresh-global-model' }] } },
      });
    }
    return jsonResponse({ ok: true });
  };

  const { context } = bootApiSettingsRuntime(fetchMock);
  await vm.runInContext('loadProviders()', context);
  await flushMicrotasks();

  // 启动慢请求（kling-a / team_cn），不等待其完成即切换至 kling-b 并发起新请求
  const slowPromise = vm.runInContext("performModelProbe('fetch-models')", context);
  await flushMicrotasks(2);
  vm.runInContext("selectProvider('kling-b')", context);
  await flushMicrotasks(2);
  await vm.runInContext("performModelProbe('fetch-models')", context);
  await flushMicrotasks();

  assert.ok(abortedSignals.includes('team_cn'), '切换档案时应中止旧的在途拉取请求');
  assert.deepEqual(Array.from(vm.runInContext('lastFetchedAll', context)), ['fresh-global-model']);

  // 慢请求晚到乱序返回：必须被代际 token 丢弃，不得覆写当前 kling-b 的目录
  resolveSlowA();
  await slowPromise;
  await flushMicrotasks();
  assert.deepEqual(Array.from(vm.runInContext('lastFetchedAll', context)), ['fresh-global-model']);
});

test('运行态 AC7: editor 403 只读保留已有模型与档案、拉取失败不污染且可重试、写后刷新回读一致', async () => {
  let storedItems = [
    {
      id: 'kling-ro',
      name: '可灵只读测试',
      protocol: 'kling',
      base_url: '',
      video_protocol: 'kling_cli',
      cli_profile_id: 'team_cn',
      video_models: ['kling-saved-v1'],
    },
  ];
  let revision = 5;
  let modelsHttpStatus = 403;
  let profilesHttpStatus = 403;
  let lastPutBody = null;

  const fetchMock = async (url, init = {}) => {
    const u = String(url);
    const method = (init.method || 'GET').toUpperCase();
    if (u.startsWith('/api/providers') && method === 'GET') {
      return jsonResponse({ revision, providers: JSON.parse(JSON.stringify(storedItems)) });
    }
    if (u.startsWith('/api/providers') && method === 'PUT') {
      lastPutBody = JSON.parse(init.body);
      storedItems = lastPutBody;
      revision += 1;
      return jsonResponse({ revision, providers: storedItems });
    }
    if (u.startsWith('/api/cli/kling/profiles')) {
      if (profilesHttpStatus !== 200) {
        return jsonResponse({ detail: { code: 'FORBIDDEN', message: '无治理权限' } }, profilesHttpStatus);
      }
      return jsonResponse({ profiles: [{ profile_id: 'team_cn', label: '国内', region: 'cn' }] });
    }
    if (u.startsWith('/api/cli/kling/models')) {
      if (modelsHttpStatus !== 200) {
        return jsonResponse({ detail: { code: 'FORBIDDEN', message: '拒绝访问' } }, modelsHttpStatus);
      }
      return jsonResponse({ commands: { text_to_video: { models: [{ model: 'kling-v2-master' }] } } });
    }
    return jsonResponse({ ok: true });
  };

  const { context, byId } = bootApiSettingsRuntime(fetchMock);
  await vm.runInContext('loadProviders()', context);
  await flushMicrotasks();

  // 403 档案列表：保留当前绑定档案并置只读提示
  assert.equal(byId.get('cliProfileIdInput').value, 'team_cn');
  assert.equal(byId.get('cliProfileIdInput').disabled, true);
  assert.equal(byId.get('klingCliProfileNotice').hidden, false);
  assert.match(byId.get('klingCliProfileNotice').textContent, /只读/);

  // 403 拉取模型：保留已保存视频模型，不静默清空
  await vm.runInContext("performModelProbe('fetch-models')", context);
  await flushMicrotasks();
  assert.deepEqual(
    Array.from(vm.runInContext("providers.find(p => p.id === 'kling-ro').video_models", context)),
    ['kling-saved-v1'],
  );
  assert.equal(vm.runInContext('providerProbePending', context), false);

  // 500 拉取失败：同样不污染已保存模型，且 pending 复位允许重试
  modelsHttpStatus = 500;
  await vm.runInContext("performModelProbe('fetch-models')", context);
  await flushMicrotasks();
  assert.deepEqual(
    Array.from(vm.runInContext("providers.find(p => p.id === 'kling-ro').video_models", context)),
    ['kling-saved-v1'],
  );
  assert.equal(vm.runInContext('providerProbePending', context), false);

  // 保存并执行写后刷新冷回读
  profilesHttpStatus = 200;
  await vm.runInContext('saveProviders()', context);
  await flushMicrotasks();
  assert.ok(Array.isArray(lastPutBody), 'saveProviders 必须提交 PUT /api/providers');
  assert.equal(lastPutBody[0].protocol, 'kling');
  assert.equal(lastPutBody[0].video_protocol, 'kling_cli');
  assert.equal(lastPutBody[0].cli_profile_id, 'team_cn');

  await vm.runInContext('loadProviders()', context);
  await flushMicrotasks();
  assert.equal(byId.get('protocolInput').value, 'kling');
  assert.equal(byId.get('videoProtocolInput').value, 'kling_cli');
  assert.equal(byId.get('cliProfileIdInput').value, 'team_cn');
});

test('运行态 AC7: production-controller.js 运行态放行 kling_cli 视频 Provider 并可执行提交与状态展示', async () => {
  const byId = new Map();
  const docMock = {
    body: createMockElement('body', 'BODY'),
    documentElement: createMockElement('html', 'HTML'),
    getElementById(id) {
      if (!byId.has(id)) byId.set(id, createMockElement(id));
      return byId.get(id);
    },
    querySelector: () => null,
    querySelectorAll: () => [],
    createElement: tag => createMockElement('', tag),
    addEventListener() {},
  };
  const winMock = {
    document: docMock,
    location: {
      search: '?project_id=prj-kling-ui',
      origin: 'http://127.0.0.1:2077',
      href: 'http://127.0.0.1:2077/pages/production.html?project_id=prj-kling-ui',
    },
    localStorage: { getItem: () => null, setItem() {}, removeItem() {} },
    alert() {},
    lucide: { createIcons() {} },
    URLSearchParams: globalThis.URLSearchParams,
    URL: globalThis.URL,
    fetch: async () => jsonResponse({ ok: true }),
    setTimeout: globalThis.setTimeout,
    clearTimeout: globalThis.clearTimeout,
    console,
  };
  winMock.window = winMock;
  const ctx = vm.createContext(winMock);
  vm.runInContext(productionControllerJs, ctx, { filename: 'production-controller.js' });
  assert.ok(winMock.WorkbenchProduction, 'WorkbenchProduction 必须正常挂载');
  assert.equal(typeof winMock.WorkbenchProduction.filterVideoProviders, 'function');

  const options = winMock.WorkbenchProduction.filterVideoProviders([
    {
      provider_id: 'kling-prod',
      name: '可灵生产',
      protocol: 'kling',
      video_protocol: 'kling_cli',
      video_models: ['kling-v2-master'],
      enabled: true,
    },
    {
      provider_id: 'unsupported-p',
      name: '未支持协议',
      video_protocol: 'legacy_unknown',
      video_models: ['foo'],
      enabled: true,
    },
  ]);
  assert.equal(options.length, 1);
  assert.equal(options[0].provider_id, 'kling-prod');
  assert.equal(options[0].model, 'kling-v2-master');
  assert.equal(options[0].video_protocol, 'kling_cli');
});

test('AC6/视觉红线: api-settings.css 独立 .show-kling 规则与语义 token 护栏（零硬编码 hex）', () => {
  assert.match(apiSettingsHtml, /id="cliProfileIdInput"[^>]*class="gw-native-select"/);
  assert.match(apiSettingsHtml, /id="klingCreditsHint"[^>]*>.*灵感值.*<\/p>/);
  assert.doesNotMatch(apiSettingsHtml, /id="klingCliPanel"/);
  assert.match(
    apiSettingsCss,
    /\.api-settings-page:is\(\.show-jimeng,\.show-codex,\.show-gemini-cli\) :is\(#testUrlBtn,#probeAsyncBtn,\.image-request-mode-wrap\) \{ display:none; \}/,
  );
  assert.match(apiSettingsCss, /\.api-settings-page\.show-kling :is\(#testUrlBtn,#probeAsyncBtn,\.image-request-mode-wrap\) \{ display:none; \}/);
  const idx = apiSettingsCss.indexOf('.kling-provider-config');
  assert.ok(idx > 0);
  const snippet = apiSettingsCss.slice(idx, idx + 450);
  assert.doesNotMatch(snippet, /#[0-9a-fA-F]{3,8}\b/);
  assert.match(snippet, /var\(--panel-raised\)/);
  assert.match(snippet, /var\(--muted\)/);
});
