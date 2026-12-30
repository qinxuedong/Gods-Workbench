/**
 * QIN-811: 剧集资产生成接通即梦 CLI 生图、受控轮询、/api/online-image 本地落盘、
 * 非 jimeng 协议拦截与 GW-DoD-v1 异步/并发/取消/乱序/冷读/4.3 证伪行为验证。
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
  const node = {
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
    classList: {
      toggle: () => false,
      add: () => {},
      remove: () => {},
    },
    addEventListener: () => {},
    removeEventListener: () => {},
    setAttribute: () => {},
    getAttribute: () => null,
    focus: () => {},
    close() { this.open = false; },
    showModal() { this.open = true; },
    closest(selector) {
      return this.matches(selector) ? this : null;
    },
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
  return node;
}

function createHarness({
  providers,
  pipelines,
  initialAssets,
  apiHandler,
  sharedStorage = null,
  sourceOverride = null,
} = {}) {
  const storage = sharedStorage || new Map();
  const docListeners = new Map();
  const winListeners = new Map();
  const requests = [];
  const toasts = [];
  let nowMs = 1_700_000_000_000;
  let nextTimerId = 1;
  const timers = new Map();

  const defaultPipelines = pipelines || [
    {
      pipeline_id: 'ep-qin-811-a',
      project_id: 'proj-qin-811',
      title: '第一集 资产测试',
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
      pipeline_id: 'ep-qin-811-b',
      project_id: 'proj-qin-811',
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
      { id: 'asset-03', name: '战术鼠标', type: 'prop', prompt: '磨损碳纤维定制鼠标', status: 'pending', preview: '', assetId: '' },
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
  const detailDialog = makeNode('dialog', { id: 'assetDetailDialog' });
  const imageDialog = makeNode('dialog', { id: 'assetImageDialog' });
  const stepNav = makeNode('div', { id: 'episodeStepNav' });
  const elements = new Map([
    ['#episodeToast', toastEl],
    ['#episodePipeline', pipelineContainer],
    ['#assetDetailDialog', detailDialog],
    ['#assetImageDialog', imageDialog],
    ['#episodeStepNav', stepNav],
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
      return { projects: [{ project_id: 'proj-qin-811', name: 'QIN-811 项目' }] };
    }
    if (url === '/api/prompt-libraries') {
      return { libraries: [{ id: 'episode', name: '系统剧集提示词库', items: [] }] };
    }
    if (url === '/api/providers') {
      return {
        providers: providers || [
          {
            id: 'jimeng',
            name: '即梦 CLI',
            protocol: 'jimeng',
            enabled: true,
            image_models: ['seedream-5.5'],
            model_names: { 'seedream-5.5': 'Seedream 5.5' },
          },
        ],
      };
    }
    if (url === '/api/asset-auth/identity-binding') {
      return { bound: true, user_id: 'user-qin-811' };
    }
    if (url === '/api/settings/chat-generation') {
      return { max_output_tokens: 8192, timeout_seconds: 180, revision: 1 };
    }
    if (url.startsWith('/api/episode-pipelines?')) {
      return { pipelines: defaultPipelines };
    }
    throw new Error(`未处理的测试接口: ${method} ${url}`);
  };

  const setTimeoutStub = (fn, delay = 0) => {
    const id = nextTimerId++;
    timers.set(id, { id, fn, delay: Number(delay) || 0, dueAt: nowMs + (Number(delay) || 0) });
    return id;
  };
  const clearTimeoutStub = id => {
    timers.delete(id);
  };

  const advanceTime = async ms => {
    nowMs += ms;
    const due = [...timers.values()]
      .filter(item => item.dueAt <= nowMs)
      .sort((a, b) => a.dueAt - b.dueAt || a.id - b.id);
    for (const item of due) {
      if (!timers.has(item.id)) continue;
      timers.delete(item.id);
      item.fn();
      await flush(8);
    }
  };

  const CustomDate = class extends Date {
    constructor(...args) { super(...(args.length ? args : [nowMs])); }
    static now() { return nowMs; }
  };

  const windowObj = {
    location: { search: '?project_id=proj-qin-811&step=assets', href: 'http://127.0.0.1:2077/static/embeds/episode-pipeline.html?project_id=proj-qin-811&step=assets' },
    history: { replaceState: () => {} },
    setTimeout: setTimeoutStub,
    clearTimeout: clearTimeoutStub,
    requestAnimationFrame: () => 0,
    addEventListener(type, fn) {
      if (!winListeners.has(type)) winListeners.set(type, []);
      winListeners.get(type).push(fn);
    },
    dispatchEvent(type, event = {}) {
      for (const fn of winListeners.get(type) || []) fn(event);
    },
    crypto: { randomUUID: () => 'uuid-qin-811' },
  };

  const documentObj = {
    hidden: false,
    activeElement: null,
    body: makeNode('body'),
    documentElement: makeNode('html'),
    querySelector: selector => elements.get(selector) || null,
    querySelectorAll: () => [],
    getElementById: id => elements.get(`#${id}`) || null,
    addEventListener(type, fn) {
      if (!docListeners.has(type)) docListeners.set(type, []);
      docListeners.get(type).push(fn);
    },
    dispatch(type, event) {
      for (const fn of docListeners.get(type) || []) fn(event);
    },
  };

  const localStorageObj = {
    getItem: key => (storage.has(key) ? storage.get(key) : null),
    setItem: (key, value) => { storage.set(key, String(value)); },
    removeItem: key => { storage.delete(key); },
  };

  const sandbox = {
    window: windowObj,
    document: documentObj,
    location: windowObj.location,
    history: windowObj.history,
    localStorage: localStorageObj,
    URLSearchParams,
    AbortController,
    CSS: { escape: value => String(value) },
    Date: CustomDate,
    setTimeout: setTimeoutStub,
    clearTimeout: clearTimeoutStub,
    requestAnimationFrame: windowObj.requestAnimationFrame,
    console: { log: () => {}, warn: () => {}, error: () => {} },
    Workspace: {
      api,
      escapeHtml: value => String(value ?? ''),
      dateTime: value => String(value ?? ''),
    },
  };
  windowObj.document = documentObj;
  windowObj.localStorage = localStorageObj;

  vm.runInContext(sourceOverride || MODULE_SRC, vm.createContext(sandbox), {
    filename: 'episode-pipeline.js',
  });

  const readAssets = (pipelineId = defaultPipelines[0].pipeline_id) => {
    const raw = storage.get(`gwb_episode_workspace_v2:${pipelineId}`);
    return raw ? JSON.parse(raw).assets || [] : [];
  };

  const clickButton = (attrs) => {
    const target = makeNode('button', attrs);
    documentObj.dispatch('click', { target, preventDefault: () => {} });
  };

  const changeSelect = (attrs, value) => {
    const target = makeNode('select', { ...attrs, value });
    documentObj.dispatch('change', { target });
  };

  return {
    storage,
    requests,
    toasts,
    timers,
    pipelineContainer,
    windowObj,
    documentObj,
    readAssets,
    clickButton,
    changeSelect,
    advanceTime,
    getNow: () => nowMs,
  };
}

test('AC1+AC2: 即梦直出图片仅发送合法字段，并通过 /api/online-image 落盘为稳定本地地址', async () => {
  const h = createHarness({
    apiHandler: async ({ url, method, body }) => {
      if (url === '/api/jimeng/images/generate' && method === 'POST') {
        assert.deepEqual(Object.keys(body).sort(), ['aspect_ratio', 'model', 'poll_seconds', 'prompt', 'provider_id']);
        assert.equal(body.provider_id, 'jimeng');
        assert.equal(body.model, 'seedream-5.5');
        assert.equal(body.aspect_ratio, '1:1');
        assert.equal(body.poll_seconds, 0);
        assert.equal('size' in body, false);
        assert.equal('n' in body, false);
        assert.equal('production_context' in body, false);
        return {
          protocol: 'jimeng',
          submit_id: 'sub_direct_1',
          status: 'completed',
          urls: ['https://cdn.dreamina.example/out-1.png'],
        };
      }
      if (url === '/api/online-image' && method === 'POST') {
        assert.deepEqual(body, {
          url: 'https://cdn.dreamina.example/out-1.png',
          project_id: 'proj-qin-811',
        });
        return {
          url: body.url,
          output: 'projects/proj-qin-811/02_references/online-abc.img',
          asset_id: 'ast_local_01',
          project_id: 'proj-qin-811',
          storage_domain: 'project_owned',
          data_status: 'ok',
        };
      }
      return undefined;
    },
  });

  await flush();
  h.clickButton({ dataset: { assetGenerate: 'asset-01', pipelineId: 'ep-qin-811-a' } });
  await flush(12);

  const asset = h.readAssets().find(item => item.id === 'asset-01');
  assert.equal(asset.status, 'ready');
  assert.equal(asset.assetId, 'ast_local_01');
  assert.equal(asset.preview, '/api/asset-registry/assets/ast_local_01/media');
  assert.equal(h.toasts.at(-1)?.error, false);
  assert.match(h.toasts.at(-1)?.message || '', /已生成并落盘到本地项目/);
});

test('AC1+GW-DoD-v1(慢 2500ms): 即梦异步 submit_id 轮询 querying 不提前标就绪，完成后落盘', async () => {
  let pollCount = 0;
  const h = createHarness({
    apiHandler: async ({ url, method }) => {
      if (url === '/api/jimeng/images/generate' && method === 'POST') {
        return { protocol: 'jimeng', submit_id: 'sub_slow_1', status: 'queued', urls: [] };
      }
      if (url === '/api/jimeng/tasks/sub_slow_1' && method === 'GET') {
        pollCount += 1;
        if (pollCount === 1) {
          return { protocol: 'jimeng', submit_id: 'sub_slow_1', status: 'querying', urls: [] };
        }
        return {
          protocol: 'jimeng',
          submit_id: 'sub_slow_1',
          status: 'completed',
          urls: ['https://cdn.dreamina.example/slow-ok.png'],
        };
      }
      if (url === '/api/online-image' && method === 'POST') {
        return { asset_id: 'ast_slow_01', output: 'projects/p/02_references/slow.img' };
      }
      return undefined;
    },
  });

  await flush();
  h.clickButton({ dataset: { assetGenerate: 'asset-01', pipelineId: 'ep-qin-811-a' } });
  await flush(10);

  // 提交后仍为 running，且已安排 2500ms 轮询
  assert.equal(h.readAssets().find(i => i.id === 'asset-01').status, 'running');
  assert.ok([...h.timers.values()].some(t => t.delay === 2500));

  // 第 1 次 2500ms 轮询返回 querying，不得提前标 ready
  await h.advanceTime(2500);
  assert.equal(pollCount, 1);
  assert.equal(h.readAssets().find(i => i.id === 'asset-01').status, 'running');

  // 第 2 次 2500ms 轮询返回 completed 并完成本地落盘
  await h.advanceTime(2500);
  assert.equal(pollCount, 2);
  const asset = h.readAssets().find(i => i.id === 'asset-01');
  assert.equal(asset.status, 'ready');
  assert.equal(asset.assetId, 'ast_slow_01');
  assert.equal(asset.preview, '/api/asset-registry/assets/ast_slow_01/media');
});

test('AC1+GW-DoD-v1(慢超兜底上限): 超过 120000ms 轮询超时必须复位 pending 并弹错', async () => {
  let pollCount = 0;
  const h = createHarness({
    apiHandler: async ({ url, method }) => {
      if (url === '/api/jimeng/images/generate' && method === 'POST') {
        return { protocol: 'jimeng', submit_id: 'sub_timeout_1', status: 'queued', urls: [] };
      }
      if (url === '/api/jimeng/tasks/sub_timeout_1' && method === 'GET') {
        pollCount += 1;
        return { protocol: 'jimeng', submit_id: 'sub_timeout_1', status: 'querying', urls: [] };
      }
      return undefined;
    },
  });

  await flush();
  h.clickButton({ dataset: { assetGenerate: 'asset-01', pipelineId: 'ep-qin-811-a' } });
  await flush(10);

  for (let step = 0; step < 50; step += 1) {
    await h.advanceTime(2500);
    if (h.readAssets().find(i => i.id === 'asset-01').status === 'pending') break;
  }

  assert.equal(pollCount, 48);
  const asset = h.readAssets().find(i => i.id === 'asset-01');
  assert.equal(asset.status, 'pending');
  assert.equal(asset.preview, '');
  assert.equal(h.toasts.at(-1)?.error, true);
  assert.match(h.toasts.at(-1)?.message || '', /超时/);
  // 超时后不再残留轮询定时器
  assert.equal([...h.timers.values()].some(t => t.delay === 2500), false);
});

test('AC1+GW-DoD-v1(失败不丢旧数据): 初次失败复位 pending，详情重新生成失败保留旧图与 assetId', async () => {
  const h = createHarness({
    initialAssets: [
      { id: 'asset-01', name: '林浩', type: 'character', prompt: '主角', status: 'pending', preview: '', assetId: '' },
      { id: 'asset-02', name: '训练室', type: 'scene', prompt: '场景', status: 'ready', preview: '/api/asset-registry/assets/ast_keep/media', assetId: 'ast_keep' },
    ],
    apiHandler: async ({ url, method }) => {
      if (url === '/api/jimeng/images/generate' && method === 'POST') {
        return { protocol: 'jimeng', submit_id: 'sub_fail_1', status: 'failed', error: '即梦积分不足' };
      }
      return undefined;
    },
  });

  await flush();
  h.clickButton({ dataset: { assetGenerate: 'asset-01', pipelineId: 'ep-qin-811-a' } });
  await flush(10);
  const a1 = h.readAssets().find(i => i.id === 'asset-01');
  assert.equal(a1.status, 'pending');
  assert.equal(a1.preview, '');
  assert.equal(h.toasts.at(-1)?.error, true);
  assert.match(h.toasts.at(-1)?.message || '', /即梦积分不足/);

  // 详情弹窗「重新生成」失败时必须保留原图与 assetId
  h.clickButton({ dataset: { assetDetailRegenerate: '', assetId: 'asset-02', pipelineId: 'ep-qin-811-a' } });
  await flush(10);
  const a2 = h.readAssets().find(i => i.id === 'asset-02');
  assert.equal(a2.status, 'ready');
  assert.equal(a2.assetId, 'ast_keep');
  assert.equal(a2.preview, '/api/asset-registry/assets/ast_keep/media');
  assert.equal(h.toasts.at(-1)?.error, true);
});

test('AC2+GW-DoD-v1(持久化失败点): /api/online-image 落盘失败时降级展示外链、清空旧 assetId 并弹错告警', async () => {
  const h = createHarness({
    initialAssets: [
      { id: 'asset-01', name: '林浩', type: 'character', prompt: '主角', status: 'ready', preview: '/api/asset-registry/assets/ast_old/media', assetId: 'ast_old' },
    ],
    apiHandler: async ({ url, method }) => {
      if (url === '/api/jimeng/images/generate' && method === 'POST') {
        return { protocol: 'jimeng', submit_id: 'sub_pfail', status: 'completed', urls: ['https://cdn.dreamina.example/fresh.png'] };
      }
      if (url === '/api/online-image' && method === 'POST') {
        throw new Error('禁止访问受限地址（SSRF 403）');
      }
      return undefined;
    },
  });

  await flush();
  h.clickButton({ dataset: { assetGenerate: 'asset-01', pipelineId: 'ep-qin-811-a' } });
  await flush(12);

  const asset = h.readAssets().find(i => i.id === 'asset-01');
  assert.equal(asset.status, 'ready');
  assert.equal(asset.preview, 'https://cdn.dreamina.example/fresh.png');
  assert.equal(asset.assetId, '');
  assert.equal(h.toasts.at(-1)?.error, true);
  assert.match(h.toasts.at(-1)?.message || '', /本地落盘失败/);
  assert.match(h.toasts.at(-1)?.message || '', /SSRF 403/);
  assert.doesNotMatch(h.toasts.at(-1)?.message || '', /已生成并落盘到本地项目/);
});

test('AC2: 批量生成统一复用 assetGenerate，单项失败不阻断其余项', async () => {
  const h = createHarness({
    apiHandler: async ({ url, method, body }) => {
      if (url === '/api/jimeng/images/generate' && method === 'POST') {
        if (body.prompt.includes('训练室')) {
          return { protocol: 'jimeng', submit_id: 'sub_b2', status: 'failed', error: '单卡生成异常' };
        }
        const tag = body.prompt.includes('主角') ? 'a1' : 'a3';
        return { protocol: 'jimeng', submit_id: `sub_${tag}`, status: 'completed', urls: [`https://cdn.dreamina.example/${tag}.png`] };
      }
      if (url === '/api/online-image' && method === 'POST') {
        const id = body.url.includes('a1') ? 'ast_b1' : 'ast_b3';
        return { asset_id: id, output: `projects/p/02_references/${id}.img` };
      }
      return undefined;
    },
  });

  await flush();
  h.clickButton({ dataset: { batchGenerateAssets: '', pipelineId: 'ep-qin-811-a' } });
  await flush(30);

  const assets = h.readAssets();
  assert.equal(assets.find(i => i.id === 'asset-01').status, 'ready');
  assert.equal(assets.find(i => i.id === 'asset-01').assetId, 'ast_b1');
  assert.equal(assets.find(i => i.id === 'asset-02').status, 'pending');
  assert.equal(assets.find(i => i.id === 'asset-02').preview, '');
  assert.equal(assets.find(i => i.id === 'asset-03').status, 'ready');
  assert.equal(assets.find(i => i.id === 'asset-03').assetId, 'ast_b3');
  assert.ok(h.toasts.some(t => t.error && t.message.includes('单卡生成异常')));
});

test('AC3: 非 jimeng 协议严禁请求 /api/online-image，且 resolveProviderProtocol 兼容 provider_id 与 id', async () => {
  const h = createHarness({
    providers: [
      {
        id: 'openai-img',
        name: '通用图片平台',
        protocol: 'openai_compatible',
        enabled: true,
        image_models: ['gpt-image-1'],
        model_names: { 'gpt-image-1': 'GPT Image 1' },
      },
    ],
  });

  await flush();
  h.clickButton({ dataset: { assetGenerate: 'asset-01', pipelineId: 'ep-qin-811-a' } });
  await flush(10);
  h.clickButton({ dataset: { batchGenerateAssets: '', pipelineId: 'ep-qin-811-a' } });
  await flush(10);

  assert.equal(h.requests.filter(r => r.url === '/api/online-image').length, 0);
  assert.equal(h.requests.filter(r => r.url === '/api/jimeng/images/generate').length, 0);
  assert.equal(h.readAssets().find(i => i.id === 'asset-01').status, 'pending');
  assert.equal(h.toasts.at(-1)?.error, true);
  assert.match(h.toasts.at(-1)?.message || '', /暂未接入服务端生图/);

  // 验证仅提供 provider_id（无 id）时也能正确识别 jimeng 协议
  const h2 = createHarness({
    providers: [
      {
        provider_id: 'jimeng-alt',
        name: '即梦备用',
        protocol: 'jimeng',
        enabled: true,
        image_models: ['seedream-5.5'],
        model_names: { 'seedream-5.5': 'Seedream 5.5' },
      },
    ],
    apiHandler: async ({ url, method }) => {
      if (url === '/api/jimeng/images/generate' && method === 'POST') {
        return { protocol: 'jimeng', submit_id: 'sub_alt', status: 'completed', urls: ['https://cdn.dreamina.example/alt.png'] };
      }
      if (url === '/api/online-image' && method === 'POST') {
        return { asset_id: 'ast_alt', output: 'projects/p/02_references/alt.img' };
      }
      return undefined;
    },
  });
  await flush();
  h2.clickButton({ dataset: { assetGenerate: 'asset-01', pipelineId: 'ep-qin-811-a' } });
  await flush(12);
  assert.equal(h2.requests.filter(r => r.url === '/api/jimeng/images/generate').length, 1);
  assert.equal(h2.readAssets().find(i => i.id === 'asset-01').assetId, 'ast_alt');
});

test('GW-DoD-v1(并发防双写 + 跨卡并行不覆盖): 同卡连点去重，两卡乱序返回互不覆盖', async () => {
  let resolveA;
  let resolveB;
  const h = createHarness({
    apiHandler: async ({ url, method, body }) => {
      if (url === '/api/jimeng/images/generate' && method === 'POST') {
        if (body.prompt.includes('主角')) {
          return new Promise(resolve => { resolveA = resolve; });
        }
        return new Promise(resolve => { resolveB = resolve; });
      }
      if (url === '/api/online-image' && method === 'POST') {
        const id = body.url.includes('card-a') ? 'ast_card_a' : 'ast_card_b';
        return { asset_id: id, output: `projects/p/02_references/${id}.img` };
      }
      return undefined;
    },
  });

  await flush();
  // 同卡快速连点两次：只应发出 1 次提交
  h.clickButton({ dataset: { assetGenerate: 'asset-01', pipelineId: 'ep-qin-811-a' } });
  h.clickButton({ dataset: { assetGenerate: 'asset-01', pipelineId: 'ep-qin-811-a' } });
  // 并行点击第二张卡
  h.clickButton({ dataset: { assetGenerate: 'asset-02', pipelineId: 'ep-qin-811-a' } });
  await flush(8);

  assert.equal(h.requests.filter(r => r.url === '/api/jimeng/images/generate').length, 2);

  // 故意让卡 B 先返回，卡 A 后返回
  resolveB({ protocol: 'jimeng', status: 'completed', urls: ['https://cdn.dreamina.example/card-b.png'] });
  await flush(10);
  resolveA({ protocol: 'jimeng', status: 'completed', urls: ['https://cdn.dreamina.example/card-a.png'] });
  await flush(10);

  const assets = h.readAssets();
  assert.equal(assets.find(i => i.id === 'asset-01').assetId, 'ast_card_a');
  assert.equal(assets.find(i => i.id === 'asset-02').assetId, 'ast_card_b');
});

test('GW-DoD-v1(取消与乱序): 切剧集与 pagehide 中止在途请求，旧代际延后返回绝不写入', async () => {
  let deferredResolve;
  let capturedSignal;
  const h = createHarness({
    apiHandler: async ({ url, method, signal }) => {
      if (url === '/api/jimeng/images/generate' && method === 'POST') {
        capturedSignal = signal;
        return new Promise(resolve => { deferredResolve = resolve; });
      }
      return undefined;
    },
  });

  await flush();
  h.clickButton({ dataset: { assetGenerate: 'asset-01', pipelineId: 'ep-qin-811-a' } });
  await flush(6);
  assert.equal(capturedSignal.aborted, false);

  // 切换剧集触发代际作废
  h.changeSelect({ dataset: { pipelineSelect: '' } }, 'ep-qin-811-b');
  await flush(6);
  assert.equal(capturedSignal.aborted, true);

  // 旧请求在切换后延后 resolve，绝不可调用 /api/online-image 或写入 ready
  deferredResolve({ protocol: 'jimeng', status: 'completed', urls: ['https://cdn.dreamina.example/stale.png'] });
  await flush(10);
  assert.equal(h.requests.filter(r => r.url === '/api/online-image').length, 0);
  assert.equal(h.readAssets('ep-qin-811-a').find(i => i.id === 'asset-01').preview, '');

  // 验证 pagehide 也会清理在途轮询与中止信号
  let pollSignal = null;
  const h2 = createHarness({
    apiHandler: async ({ url, method, signal }) => {
      if (url === '/api/jimeng/images/generate' && method === 'POST') {
        return { protocol: 'jimeng', submit_id: 'sub_hide_1', status: 'queued', urls: [] };
      }
      if (url === '/api/jimeng/tasks/sub_hide_1' && method === 'GET') {
        pollSignal = signal;
        return new Promise(() => {});
      }
      return undefined;
    },
  });
  await flush();
  h2.clickButton({ dataset: { assetGenerate: 'asset-01', pipelineId: 'ep-qin-811-a' } });
  await flush(8);
  await h2.advanceTime(2500);
  assert.equal(pollSignal.aborted, false);
  h2.windowObj.dispatchEvent('pagehide');
  assert.equal(pollSignal.aborted, true);
  assert.equal([...h2.timers.values()].some(t => t.delay === 2500), false);
});

test('GW-DoD-v1(持久化冷读): 新实例仅从 localStorage 冷读与上次成功落盘完全一致', async () => {
  const sharedStorage = new Map();
  const h1 = createHarness({
    sharedStorage,
    apiHandler: async ({ url, method }) => {
      if (url === '/api/jimeng/images/generate' && method === 'POST') {
        return { protocol: 'jimeng', status: 'completed', urls: ['https://cdn.dreamina.example/cold.png'] };
      }
      if (url === '/api/online-image' && method === 'POST') {
        return { asset_id: 'ast_cold_01', output: 'projects/p/02_references/cold.img' };
      }
      return undefined;
    },
  });

  await flush();
  h1.clickButton({ dataset: { assetGenerate: 'asset-01', pipelineId: 'ep-qin-811-a' } });
  await flush(12);
  assert.equal(h1.readAssets().find(i => i.id === 'asset-01').assetId, 'ast_cold_01');

  // 创建全新隔离沙盒实例仅共享 localStorage，验证冷读一致
  const h2 = createHarness({ sharedStorage });
  await flush(10);
  const coldAsset = h2.readAssets().find(i => i.id === 'asset-01');
  assert.equal(coldAsset.status, 'ready');
  assert.equal(coldAsset.assetId, 'ast_cold_01');
  assert.equal(coldAsset.preview, '/api/asset-registry/assets/ast_cold_01/media');
  assert.match(h2.pipelineContainer.innerHTML, /\/api\/asset-registry\/assets\/ast_cold_01\/media/);
});

test('GW-DoD-v1(4.3 证伪用例): 破坏协议分流逻辑时真实模块测试必然失败', async () => {
  const brokenSrc = MODULE_SRC.replaceAll(
    "if (protocol !== 'jimeng') {",
    "if (false && protocol !== 'jimeng') {",
  );
  assert.notEqual(brokenSrc, MODULE_SRC, '证伪突变必须命中真实协议分流守卫');

  const h = createHarness({
    sourceOverride: brokenSrc,
    providers: [
      {
        id: 'openai-img',
        name: '通用图片平台',
        protocol: 'openai_compatible',
        enabled: true,
        image_models: ['gpt-image-1'],
        model_names: { 'gpt-image-1': 'GPT Image 1' },
      },
    ],
    apiHandler: async ({ url }) => {
      if (url === '/api/jimeng/images/generate') {
        return { protocol: 'jimeng', status: 'completed', urls: ['https://cdn.dreamina.example/bad.png'] };
      }
      if (url === '/api/online-image') {
        return { asset_id: 'ast_bad', output: 'projects/p/02_references/bad.img' };
      }
      return undefined;
    },
  });

  await flush();
  h.clickButton({ dataset: { assetGenerate: 'asset-01', pipelineId: 'ep-qin-811-a' } });
  await flush(12);

  // 正常断言「非 jimeng 协议零生图请求」在破坏源码后必然失败
  assert.throws(() => {
    assert.equal(h.requests.filter(r => r.url === '/api/jimeng/images/generate').length, 0);
  });
});

test('R1必改1(取消回滚): 切剧集切回与重新生成取消必须按快照回滚持久化状态且按钮不永久 disabled', async () => {
  const h = createHarness({
    initialAssets: [
      { id: 'asset-01', name: '林浩', type: 'character', prompt: '冷峻青年', status: 'pending', preview: '', assetId: '' },
      { id: 'asset-02', name: '训练室', type: 'scene', prompt: '霓虹网咖', status: 'ready', preview: '/api/asset-registry/assets/ast_prev/media', assetId: 'ast_prev' },
    ],
    apiHandler: async ({ url, method }) => {
      if (url === '/api/jimeng/images/generate' && method === 'POST') {
        return new Promise(() => {});
      }
      return undefined;
    },
  });

  await flush();
  // 分别触发无旧图初次生图（asset-01）与有旧图重新生成（asset-02）
  h.clickButton({ dataset: { assetGenerate: 'asset-01', pipelineId: 'ep-qin-811-a' } });
  h.clickButton({ dataset: { assetDetailRegenerate: '', assetId: 'asset-02', pipelineId: 'ep-qin-811-a' } });
  await flush(6);
  assert.equal(h.readAssets('ep-qin-811-a').find(i => i.id === 'asset-01').status, 'running');
  assert.equal(h.readAssets('ep-qin-811-a').find(i => i.id === 'asset-02').status, 'running');

  // 切剧集 ep-a -> ep-b -> ep-a
  h.changeSelect({ dataset: { pipelineSelect: '' }, value: 'ep-qin-811-b' });
  await flush(6);
  h.changeSelect({ dataset: { pipelineSelect: '' }, value: 'ep-qin-811-a' });
  await flush(6);

  const a1 = h.readAssets('ep-qin-811-a').find(i => i.id === 'asset-01');
  const a2 = h.readAssets('ep-qin-811-a').find(i => i.id === 'asset-02');
  assert.equal(a1.status, 'pending');
  assert.equal(a1.preview, '');
  assert.equal(a1.assetId, '');
  assert.equal(a2.status, 'ready');
  assert.equal(a2.preview, '/api/asset-registry/assets/ast_prev/media');
  assert.equal(a2.assetId, 'ast_prev');
  assert.doesNotMatch(h.pipelineContainer.innerHTML, /data-asset-generate="asset-01"[^>]*disabled/);
});

test('R1必改1(pagehide与强杀冷读): pagehide 中断及孤儿 running 残留冷读必须自动收敛且按钮可重试', async () => {
  const sharedStorage = new Map();
  const h1 = createHarness({
    sharedStorage,
    apiHandler: async ({ url, method }) => {
      if (url === '/api/jimeng/images/generate' && method === 'POST') {
        return { protocol: 'jimeng', submit_id: 'sub_hide_cold', status: 'queued', urls: [] };
      }
      if (url === '/api/jimeng/tasks/sub_hide_cold' && method === 'GET') {
        return new Promise(() => {});
      }
      return undefined;
    },
  });

  await flush();
  h1.clickButton({ dataset: { assetGenerate: 'asset-01', pipelineId: 'ep-qin-811-a' } });
  await flush(6);
  assert.equal(h1.readAssets('ep-qin-811-a').find(i => i.id === 'asset-01').status, 'running');

  // 触发 pagehide 后持久化状态应立刻回滚，且新实例冷读不再卡死 running / disabled
  h1.windowObj.dispatchEvent('pagehide');
  await flush(4);
  assert.equal(h1.readAssets('ep-qin-811-a').find(i => i.id === 'asset-01').status, 'pending');

  const h2 = createHarness({ sharedStorage });
  await flush(8);
  assert.equal(h2.readAssets('ep-qin-811-a').find(i => i.id === 'asset-01').status, 'pending');
  assert.doesNotMatch(h2.pipelineContainer.innerHTML, /data-asset-generate="asset-01"[^>]*disabled/);

  // 模拟进程强杀（未触发 pagehide），localStorage 残留孤儿 running 时冷读必须自动兜底收敛
  const orphanStorage = new Map();
  orphanStorage.set('gwb_episode_workspace_v2:ep-qin-811-a', JSON.stringify({
    assets: [
      { id: 'asset-01', name: '林浩', type: 'character', prompt: '主角', status: 'running', preview: '', assetId: '' },
      { id: 'asset-02', name: '训练室', type: 'scene', prompt: '场景', status: 'running', preview: '/api/asset-registry/assets/ast_keep/media', assetId: 'ast_keep' },
    ],
    models: { asset_image: { provider_id: 'jimeng-cli', model: 'jimeng-4.0' } },
  }));
  const h3 = createHarness({ sharedStorage: orphanStorage });
  await flush(8);
  const assetsAfterCold = h3.readAssets('ep-qin-811-a');
  assert.equal(assetsAfterCold.find(i => i.id === 'asset-01').status, 'pending');
  assert.equal(assetsAfterCold.find(i => i.id === 'asset-02').status, 'ready');
  assert.doesNotMatch(h3.pipelineContainer.innerHTML, /data-asset-generate="asset-01"[^>]*disabled/);
});

test('R1必改2(批量异步轮询失败汇总): 批量生图首项异步轮询失败次项成功时必须计入失败并最终弹出错误态汇总 Toast', async () => {
  let pollCount = 0;
  let submitCount = 0;
  const h = createHarness({
    initialAssets: [
      { id: 'asset-01', name: '林浩', type: 'character', prompt: '主角', status: 'pending', preview: '', assetId: '' },
      { id: 'asset-02', name: '训练室', type: 'scene', prompt: '场景', status: 'pending', preview: '', assetId: '' },
    ],
    apiHandler: async ({ url, method }) => {
      if (url === '/api/jimeng/images/generate' && method === 'POST') {
        submitCount += 1;
        if (submitCount === 1) {
          return { protocol: 'jimeng', submit_id: 'sub_batch_fail', status: 'queued', urls: [] };
        }
        return { protocol: 'jimeng', status: 'completed', urls: ['https://cdn.dreamina.example/batch_ok.png'] };
      }
      if (url === '/api/jimeng/tasks/sub_batch_fail' && method === 'GET') {
        pollCount += 1;
        if (pollCount === 1) return { protocol: 'jimeng', submit_id: 'sub_batch_fail', status: 'querying', urls: [] };
        return { protocol: 'jimeng', submit_id: 'sub_batch_fail', status: 'failed', error: { message: '积分不足' } };
      }
      if (url === '/api/online-image' && method === 'POST') {
        return { asset_id: 'ast_batch_ok', output: 'projects/p/02_references/batch_ok.img' };
      }
      return undefined;
    },
  });

  await flush();
  h.clickButton({ dataset: { batchGenerateAssets: '' } });
  await flush(8);
  await h.advanceTime(2500);
  await h.advanceTime(2500);
  await flush(12);

  const assets = h.readAssets('ep-qin-811-a');
  assert.equal(assets.find(i => i.id === 'asset-01').status, 'pending');
  assert.equal(assets.find(i => i.id === 'asset-02').status, 'ready');
  assert.equal(assets.find(i => i.id === 'asset-02').assetId, 'ast_batch_ok');

  const lastToast = h.toasts[h.toasts.length - 1];
  assert.equal(lastToast.error, true, '批量结束最终停留 Toast 必须为错误态汇总，不得被单项成功覆盖');
  assert.match(lastToast.message, /批量生图完成：成功 1 项，失败 1 项/);
});
