/**
 * QIN-812 (#1178): 剧集资产生成多协议分流（openai/apimart/grok -> POST /api/ai/images/generate，
 * jimeng 保持兼容，未支持协议/模式拦截）、GW-DoD-v1 异步超时/失败/并发/取消/乱序/写后刷新与 4.3 证伪测试。
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import { fileURLToPath } from 'node:url';

import { readEpisodePipelineBundle } from './production-bundle-harness.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const MODULE_SRC = readEpisodePipelineBundle(ROOT);

const tick = () => new Promise(resolve => setImmediate(resolve));
const flush = async (n = 10) => {
  for (let i = 0; i < n; i += 1) await tick();
};

function makeNode(tag = 'div', attrs = {}) {
  return {
    tagName: tag.toUpperCase(),
    id: attrs.id || '',
    className: attrs.className || '',
    dataset: { ...(attrs.dataset || {}) },
    value: attrs.value ?? '',
    textContent: '',
    innerHTML: '',
    disabled: false,
    hidden: false,
    open: false,
    files: [],
    style: {},
    isConnected: true,
    classList: { toggle: () => false, add: () => {}, remove: () => {} },
    addEventListener: () => {},
    removeEventListener: () => {},
    setAttribute: () => {},
    getAttribute: () => null,
    focus: () => {},
    close() { this.open = false; },
    showModal() { this.open = true; },
    closest(selector) { return this.matches(selector) ? this : null; },
    matches(selector) {
      return String(selector)
        .split(',')
        .map(s => s.trim())
        .some(part => {
          if (part.startsWith('#')) return this.id === part.slice(1);
          if (/^[a-zA-Z]+$/.test(part)) return this.tagName === part.toUpperCase();
          const m = part.match(/^\[([^=\]]+)(?:="([^"]*)")?\]$/);
          if (!m) return false;
          const attr = m[1];
          const expected = m[2];
          if (attr.startsWith('data-')) {
            const camel = attr.slice(5).replace(/-([a-z])/g, (_, c) => c.toUpperCase());
            if (!(camel in this.dataset)) return false;
            return expected === undefined ? true : String(this.dataset[camel]) === expected;
          }
          return false;
        });
    },
    querySelector: () => null,
    querySelectorAll: () => [],
  };
}

function createHarness({
  providers,
  pipelines,
  initialAssets,
  apiHandler,
  sharedStorage = null,
  sourceOverride = null,
  throwOnRenderAfterWrite = false,
} = {}) {
  const storage = sharedStorage || new Map();
  const docListeners = new Map();
  const winListeners = new Map();
  const requests = [];
  const toasts = [];

  const defaultPipelines = pipelines || [
    {
      pipeline_id: 'ep-qin-812-a',
      project_id: 'proj-qin-812',
      title: '第一集 通用代理生图',
      seed: '角色与场景设定',
      prompt_library_id: 'episode',
      stages: [
        { stage: 'script', status: 'succeeded', version: 1, result: { output_text: '剧本正文' } },
        { stage: 'assets', status: 'succeeded', version: 1, result: {} },
        { stage: 'video', status: 'queued', version: 1, result: {} },
        { stage: 'audio_compose', status: 'queued', version: 1, result: {} },
      ],
    },
    {
      pipeline_id: 'ep-qin-812-b',
      project_id: 'proj-qin-812',
      title: '第二集 切换目标',
      seed: '第二集设定',
      prompt_library_id: 'episode',
      stages: [
        { stage: 'script', status: 'succeeded', version: 1, result: { output_text: '第二集剧本' } },
        { stage: 'assets', status: 'succeeded', version: 1, result: {} },
        { stage: 'video', status: 'queued', version: 1, result: {} },
        { stage: 'audio_compose', status: 'queued', version: 1, result: {} },
      ],
    },
  ];

  const workspaceKey = `gwb_episode_workspace_v2:${defaultPipelines[0].pipeline_id}`;
  if (!storage.has(workspaceKey)) {
    const assets = initialAssets || [
      { id: 'asset-01', name: '林浩', type: 'character', prompt: '冷峻青年主角全身设定', status: 'pending', preview: '', assetId: '' },
      { id: 'asset-02', name: '训练室', type: 'scene', prompt: '霓虹赛博训练室全景', status: 'pending', preview: '', assetId: '' },
    ];
    storage.set(workspaceKey, JSON.stringify({
      assets,
      models: {},
      history: [],
      storyboard: { outline: '', shots: [], review: null },
      videoScripts: [],
    }));
  }

  const toastEl = makeNode('div', { id: 'episodeToast' });
  let toastText = '';
  let toastClass = '';
  Object.defineProperty(toastEl, 'textContent', {
    get: () => toastText,
    set: value => { toastText = String(value || ''); },
  });
  Object.defineProperty(toastEl, 'className', {
    get: () => toastClass,
    set: value => {
      toastClass = String(value || '');
      if (toastClass.includes('visible')) {
        toasts.push({ message: toastText, error: toastClass.includes('error') });
      }
    },
  });

  const pipelineContainer = makeNode('div', { id: 'episodePipeline' });
  let renderWriteThrowArmed = false;
  if (throwOnRenderAfterWrite) {
    let rawHtml = '';
    Object.defineProperty(pipelineContainer, 'innerHTML', {
      get: () => rawHtml,
      set: value => {
        if (renderWriteThrowArmed) {
          throw new Error('simulated DOM render failure after write');
        }
        rawHtml = String(value || '');
      },
    });
  }
  const elements = new Map([
    ['#episodeToast', toastEl],
    ['#episodePipeline', pipelineContainer],
    ['#assetDetailDialog', makeNode('dialog', { id: 'assetDetailDialog' })],
    ['#assetImageDialog', makeNode('dialog', { id: 'assetImageDialog' })],
    ['#episodeStepNav', makeNode('div', { id: 'episodeStepNav' })],
  ]);

  const api = async (url, options = {}) => {
    const method = (options.method || 'GET').toUpperCase();
    const body = options.body ? JSON.parse(options.body) : null;
    const signal = options.signal || null;
    requests.push({ url, method, body, signal });

    if (apiHandler) {
      const handled = await apiHandler({ url, method, body, signal, requests });
      if (handled !== undefined) return handled;
    }

    if (url.startsWith('/api/asset-registry/projects')) {
      return { projects: [{ project_id: 'proj-qin-812', name: 'QIN-812 项目' }] };
    }
    if (url === '/api/prompt-libraries') {
      return { libraries: [{ id: 'episode', name: '系统剧集提示词库', items: [] }] };
    }
    if (url === '/api/providers') {
      return {
        providers: providers || [
          {
            id: 'openai-img',
            name: 'OpenAI 图片平台',
            protocol: 'openai',
            image_request_mode: 'openai',
            enabled: true,
            image_models: ['gpt-image-1'],
            model_names: { 'gpt-image-1': 'GPT Image 1' },
          },
        ],
      };
    }
    if (url === '/api/asset-auth/identity-binding') {
      return { bound: true, user_id: 'user-qin-812' };
    }
    if (url === '/api/settings/chat-generation') {
      return { max_output_tokens: 8192, timeout_seconds: 180, revision: 1 };
    }
    if (url.startsWith('/api/episode-pipelines?')) {
      return { pipelines: defaultPipelines };
    }
    throw new Error(`未处理的测试接口: ${method} ${url}`);
  };

  const windowObj = {
    location: { search: '?project_id=proj-qin-812&step=assets', href: 'http://127.0.0.1:2077/static/embeds/episode-pipeline.html?project_id=proj-qin-812&step=assets' },
    history: { replaceState: () => {} },
    innerWidth: 1440,
    setTimeout: (fn, ms) => setTimeout(fn, ms),
    clearTimeout: id => clearTimeout(id),
    addEventListener: (type, fn) => {
      if (!winListeners.has(type)) winListeners.set(type, []);
      winListeners.get(type).push(fn);
    },
    removeEventListener: () => {},
    dispatchEvent: () => {},
    postMessage: () => {},
    parent: null,
    localStorage: {
      getItem: key => (storage.has(key) ? storage.get(key) : null),
      setItem: (key, value) => { storage.set(key, String(value)); },
      removeItem: key => { storage.delete(key); },
    },
    gwHttp: { api },
  };
  windowObj.parent = windowObj;

  const documentObj = {
    readyState: 'complete',
    documentElement: { dataset: { theme: 'dark' } },
    body: makeNode('body'),
    querySelector: selector => elements.get(selector) || null,
    querySelectorAll: () => [],
    getElementById: id => elements.get(`#${id}`) || null,
    createElement: tag => makeNode(tag),
    addEventListener: (type, fn) => {
      if (!docListeners.has(type)) docListeners.set(type, []);
      docListeners.get(type).push(fn);
    },
    removeEventListener: () => {},
  };

  const context = vm.createContext({
    window: windowObj,
    self: windowObj,
    globalThis: windowObj,
    document: documentObj,
    location: windowObj.location,
    history: windowObj.history,
    localStorage: windowObj.localStorage,
    Workspace: {
      api,
      escapeHtml: value => String(value ?? ''),
      dateTime: value => String(value ?? ''),
    },
    CSS: { escape: value => String(value) },
    requestAnimationFrame: () => 0,
    AbortController,
    AbortSignal,
    URLSearchParams,
    CustomEvent: class CustomEvent { constructor(type, init = {}) { this.type = type; this.detail = init.detail; } },
    Event: class Event { constructor(type) { this.type = type; } },
    console: { log: () => {}, warn: () => {}, error: () => {} },
    setTimeout,
    clearTimeout,
    Promise,
    Date,
    Math,
    JSON,
    Map,
    Set,
    Array,
    Object,
    String,
    Number,
    Boolean,
    Error,
    RegExp,
    encodeURIComponent,
    decodeURIComponent,
    parseInt,
    parseFloat,
    isNaN,
    isFinite,
  });

  vm.runInContext(sourceOverride || MODULE_SRC, context, { filename: 'episode-pipeline.js' });

  const clickButton = ({ dataset = {}, id = '' } = {}) => {
    const target = makeNode('button', { id, dataset });
    for (const fn of docListeners.get('click') || []) {
      fn({ target, preventDefault: () => {}, stopPropagation: () => {} });
    }
  };
  const dispatchWindowEvent = type => {
    for (const fn of winListeners.get(type) || []) fn({ type });
  };
  const readAssets = (pid = defaultPipelines[0].pipeline_id) => {
    const raw = storage.get(`gwb_episode_workspace_v2:${pid}`);
    return raw ? JSON.parse(raw).assets : [];
  };

  return {
    requests,
    toasts,
    storage,
    clickButton,
    dispatchWindowEvent,
    readAssets,
    armRenderFailure: value => { renderWriteThrowArmed = value; },
  };
}

test('AC3: openai/apimart/grok 协议走 POST /api/ai/images/generate 落盘冷读，不误调 /api/online-image', async () => {
  for (const protocol of ['openai', 'apimart', 'grok']) {
    const sharedStorage = new Map();
    const h = createHarness({
      sharedStorage,
      providers: [
        {
          provider_id: `${protocol}-img`,
          name: `${protocol} 图片平台`,
          protocol,
          image_request_mode: protocol === 'apimart' ? 'newapi-sync-image' : 'openai',
          enabled: true,
          image_models: ['img-v1'],
          model_names: { 'img-v1': 'Image V1' },
        },
      ],
      apiHandler: async ({ url, body }) => {
        if (url === '/api/ai/images/generate') {
          assert.equal(body.provider_id, `${protocol}-img`);
          assert.equal(body.model, 'img-v1');
          assert.equal(body.project_id, 'proj-qin-812');
          assert.equal(body.bucket, '02_references');
          return {
            asset_id: `ast_${protocol}_01`,
            preview_url: `/api/asset-registry/assets/ast_${protocol}_01/media`,
            data_status: 'ok',
          };
        }
      },
    });

    await flush();
    h.clickButton({ dataset: { assetGenerate: 'asset-01', pipelineId: 'ep-qin-812-a' } });
    await flush(12);

    assert.equal(h.requests.filter(r => r.url === '/api/ai/images/generate').length, 1);
    assert.equal(h.requests.filter(r => r.url === '/api/online-image').length, 0);
    assert.equal(h.requests.filter(r => r.url === '/api/jimeng/images/generate').length, 0);

    // 冷读新实例验证持久化
    const cold = createHarness({ sharedStorage });
    await flush();
    const persisted = cold.readAssets().find(item => item.id === 'asset-01');
    assert.equal(persisted.status, 'ready');
    assert.equal(persisted.assetId, `ast_${protocol}_01`);
    assert.equal(persisted.preview, `/api/asset-registry/assets/ast_${protocol}_01/media`);
  }
});

test('AC3: jimeng 协议继续走既有即梦 CLI 路由，未支持协议/模式明确拦截且不调 /api/online-image', async () => {
  // 1. jimeng 兼容
  const hJimeng = createHarness({
    providers: [
      {
        id: 'jimeng',
        name: '即梦 CLI',
        protocol: 'jimeng',
        enabled: true,
        image_models: ['seedream-5.5'],
      },
    ],
    apiHandler: async ({ url }) => {
      if (url === '/api/jimeng/images/generate') {
        return { status: 'succeeded', urls: ['https://cdn.example.com/j.png'] };
      }
      if (url === '/api/online-image') {
        return { asset_id: 'ast_jimeng_01', output: '02_references/j.png' };
      }
    },
  });
  await flush();
  hJimeng.clickButton({ dataset: { assetGenerate: 'asset-01', pipelineId: 'ep-qin-812-a' } });
  await flush(12);
  assert.equal(hJimeng.requests.filter(r => r.url === '/api/jimeng/images/generate').length, 1);
  assert.equal(hJimeng.requests.filter(r => r.url === '/api/ai/images/generate').length, 0);
  assert.equal(hJimeng.readAssets().find(i => i.id === 'asset-01').assetId, 'ast_jimeng_01');

  // 2. gemini 协议与 openai-async-image 模式均被拦截
  for (const badProvider of [
    { id: 'gemini-p', name: 'Gemini', protocol: 'gemini', enabled: true, image_models: ['imagen-3'] },
    { id: 'async-p', name: 'Async', protocol: 'openai', image_request_mode: 'openai-async-image', enabled: true, image_models: ['m1'] },
  ]) {
    const hBad = createHarness({ providers: [badProvider] });
    await flush();
    hBad.clickButton({ dataset: { assetGenerate: 'asset-01', pipelineId: 'ep-qin-812-a' } });
    await flush(10);
    hBad.clickButton({ dataset: { batchGenerateAssets: '', pipelineId: 'ep-qin-812-a' } });
    await flush(10);
    assert.equal(hBad.requests.filter(r => r.url === '/api/online-image').length, 0);
    assert.equal(hBad.requests.filter(r => r.url === '/api/ai/images/generate').length, 0);
    assert.equal(hBad.readAssets().find(i => i.id === 'asset-01').status, 'pending');
    assert.equal(hBad.toasts.at(-1)?.error, true);
    assert.match(hBad.toasts.at(-1)?.message || '', /暂未接入服务端生图/);
  }
});

test('GW-DoD-v1 异步慢/超时(504)与失败：错误可见，无旧图复位 pending，有旧图保留 ready', async () => {
  const h = createHarness({
    initialAssets: [
      { id: 'asset-01', name: '林浩', type: 'character', prompt: 'p1', status: 'pending', preview: '', assetId: '' },
      { id: 'asset-02', name: '训练室', type: 'scene', prompt: 'p2', status: 'ready', preview: '/api/asset-registry/assets/ast_old/media', assetId: 'ast_old' },
    ],
    apiHandler: async ({ url }) => {
      if (url === '/api/ai/images/generate') {
        throw new Error('上游图片生成请求超时，请稍后重试');
      }
    },
  });
  await flush();

  h.clickButton({ dataset: { assetGenerate: 'asset-01', pipelineId: 'ep-qin-812-a' } });
  await flush(10);
  const a1 = h.readAssets().find(i => i.id === 'asset-01');
  assert.equal(a1.status, 'pending');
  assert.equal(a1.preview, '');
  assert.equal(h.toasts.at(-1)?.error, true);
  assert.match(h.toasts.at(-1)?.message || '', /超时/);

  h.clickButton({ dataset: { assetGenerate: 'asset-02', pipelineId: 'ep-qin-812-a' } });
  await flush(10);
  const a2 = h.readAssets().find(i => i.id === 'asset-02');
  assert.equal(a2.status, 'ready');
  assert.equal(a2.assetId, 'ast_old');
  assert.equal(a2.preview, '/api/asset-registry/assets/ast_old/media');
});

test('GW-DoD-v1 并发防重入、取消/卸载中止与晚到乱序丢弃', async () => {
  let resolveSlow = null;
  let capturedSignal = null;
  const h = createHarness({
    apiHandler: ({ url, signal }) => {
      if (url === '/api/ai/images/generate') {
        capturedSignal = signal;
        return new Promise(resolve => { resolveSlow = resolve; });
      }
    },
  });
  await flush();

  // 同卡双击防并发双发
  h.clickButton({ dataset: { assetGenerate: 'asset-01', pipelineId: 'ep-qin-812-a' } });
  h.clickButton({ dataset: { assetGenerate: 'asset-01', pipelineId: 'ep-qin-812-a' } });
  await flush(8);
  assert.equal(h.requests.filter(r => r.url === '/api/ai/images/generate').length, 1);
  assert.equal(h.readAssets().find(i => i.id === 'asset-01').status, 'running');

  // 页面卸载触发中止并回滚，随后晚到响应被代际守卫丢弃
  h.dispatchWindowEvent('pagehide');
  await flush(6);
  assert.equal(capturedSignal?.aborted, true);
  assert.equal(h.readAssets().find(i => i.id === 'asset-01').status, 'pending');

  resolveSlow({ asset_id: 'ast_stale_late', preview_url: '/api/asset-registry/assets/ast_stale_late/media' });
  await flush(10);
  const afterLate = h.readAssets().find(i => i.id === 'asset-01');
  assert.equal(afterLate.status, 'pending');
  assert.equal(afterLate.assetId, '');
});

test('GW-DoD-v1 写后刷新失败不否定已落盘成功 & 批量生成分流汇总', async () => {
  // 1. 写后 render 抛错不影响已写入本地持久化结果
  const hRenderFail = createHarness({
    throwOnRenderAfterWrite: true,
    apiHandler: async ({ url }) => {
      if (url === '/api/ai/images/generate') {
        hRenderFail.armRenderFailure(true);
        return { asset_id: 'ast_saved_ok', preview_url: '/api/asset-registry/assets/ast_saved_ok/media' };
      }
    },
  });
  await flush();
  hRenderFail.clickButton({ dataset: { assetGenerate: 'asset-01', pipelineId: 'ep-qin-812-a' } });
  await flush(10);
  const saved = hRenderFail.readAssets().find(i => i.id === 'asset-01');
  assert.equal(saved.status, 'ready');
  assert.equal(saved.assetId, 'ast_saved_ok');

  // 2. 批量生成：一项成功一项失败，正确汇总
  let callIndex = 0;
  const hBatch = createHarness({
    apiHandler: async ({ url }) => {
      if (url === '/api/ai/images/generate') {
        callIndex += 1;
        if (callIndex === 1) {
          return { asset_id: 'ast_batch_1', preview_url: '/api/asset-registry/assets/ast_batch_1/media' };
        }
        throw new Error('上游限流');
      }
    },
  });
  await flush();
  hBatch.clickButton({ dataset: { batchGenerateAssets: '', pipelineId: 'ep-qin-812-a' } });
  await flush(16);
  assert.equal(hBatch.requests.filter(r => r.url === '/api/ai/images/generate').length, 2);
  assert.equal(hBatch.readAssets().find(i => i.id === 'asset-01').status, 'ready');
  assert.equal(hBatch.readAssets().find(i => i.id === 'asset-02').status, 'pending');
  assert.match(hBatch.toasts.at(-1)?.message || '', /成功 1 项，失败 1 项/);
});

test('GW-DoD-v1 4.3 证伪：破坏真实模块代理分流断言必红，恢复源码必绿', async () => {
  const brokenSrc = MODULE_SRC.replace(
    "const result = await api('/api/ai/images/generate', {",
    "const result = await api('/api/online-image', {",
  );
  assert.notEqual(brokenSrc, MODULE_SRC, '证伪替换必须命中真实产品代码');

  const hBroken = createHarness({
    sourceOverride: brokenSrc,
    apiHandler: async ({ url }) => {
      if (url === '/api/online-image') {
        return { asset_id: 'ast_wrong', preview_url: '/api/asset-registry/assets/ast_wrong/media' };
      }
    },
  });
  await flush();
  hBroken.clickButton({ dataset: { assetGenerate: 'asset-01', pipelineId: 'ep-qin-812-a' } });
  await flush(10);
  // 正常断言「必须调用 /api/ai/images/generate 且零 /api/online-image」在破坏源码后必然失败
  assert.throws(() => {
    assert.equal(hBroken.requests.filter(r => r.url === '/api/ai/images/generate').length, 1);
    assert.equal(hBroken.requests.filter(r => r.url === '/api/online-image').length, 0);
  });
});
