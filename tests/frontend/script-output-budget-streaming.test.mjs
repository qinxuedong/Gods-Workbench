/**
 * QIN-758: 剧集生成输出预算档位（设置页 + 剧集流水线热读取/SSE 流式）前端契约测试。
 * 1. 设置页读取/保存档位（8192 默认 / 16384 / 32768）并显示派生超时，409 冲突保留选择；
 * 2. 剧集流水线按设置档位发送 max_output_tokens 与 stream: true，消费 SSE delta/done，
 *    reasoning 不进入正文，thinking/生成中增量写入 auraTrace；
 * 3. 非流式 JSON 兜底、error 事件、非 2xx、中断、finish_reason=length 截断均清晰报错。
 */
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath, pathToFileURL } from 'node:url';
import vm from 'node:vm';
import { installHost, wait } from './asset-view-harness.mjs';

import { readEpisodePipelineBundle } from './production-bundle-harness.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const MODULE_SRC = readEpisodePipelineBundle(ROOT);
const SETTINGS_HTML = path.join(ROOT, 'web/pages/settings.html');
const SETTINGS_JS = path.join(ROOT, 'web/js/controllers/settings-controller.js');

const tick = () => new Promise(resolve => setImmediate(resolve));
const flush = async (n = 8) => {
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
    files: [],
    style: {},
    classList: { toggle: () => false, add: () => {}, remove: () => {} },
    addEventListener: () => {},
    setAttribute: () => {},
    getAttribute: () => null,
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

const DEFAULT_SNAPSHOT = {
  revision: 1,
  max_output_tokens: 8192,
  saved_max_output_tokens: null,
  allowed_max_output_tokens: [8192, 16384, 32768],
  source: 'default',
  timeout_seconds: 180,
  updated_at: null,
};

function sseResponse(eventsText, { chunkBytes = 3, status = 200, contentType = 'text/event-stream; charset=utf-8' } = {}) {
  const bytes = new TextEncoder().encode(eventsText);
  const chunks = [];
  for (let i = 0; i < bytes.length; i += chunkBytes) chunks.push(bytes.slice(i, i + chunkBytes));
  let index = 0;
  const readerState = { cancelled: false, released: false };
  const reader = {
    async read() {
      if (index < chunks.length) return { value: chunks[index++], done: false };
      return { value: undefined, done: true };
    },
    async cancel() { readerState.cancelled = true; },
    releaseLock() { readerState.released = true; },
  };
  return {
    ok: status >= 200 && status < 300,
    status,
    headers: { get: name => (String(name).toLowerCase() === 'content-type' ? contentType : null) },
    body: { getReader: () => reader },
    json: async () => { throw new Error('SSE 响应不是 JSON'); },
    readerState,
  };
}

function jsonFetchResponse(data, status = 200) {
  return {
    ok: status >= 200 && status < 300,
    status,
    headers: { get: name => (String(name).toLowerCase() === 'content-type' ? 'application/json' : null) },
    body: null,
    json: async () => data,
  };
}

function sseFrame(event) {
  return `data: ${JSON.stringify(event)}\n\n`;
}

function createHarness({ fetchHandler, settingsHandler, initialWorkspace = null } = {}) {
  const storage = new Map();
  const listeners = new Map();
  const requests = [];
  const fetchCalls = [];
  const traces = [];

  const pipelineId = 'ep-qin-758';
  if (initialWorkspace) {
    storage.set(`gwb_episode_workspace_v2:${pipelineId}`, JSON.stringify(initialWorkspace));
  }
  const toastEl = makeNode('div', { id: 'episodeToast' });
  const pipelineContainer = makeNode('div', { id: 'episodePipeline' });
  const draftEl = makeNode('textarea', {
    dataset: { scriptDraft: '' },
    value: '# 剧本规划稿\n\n## 方向确认\n太初有律，十三悬星。',
  });
  const elements = new Map([
    ['#episodeToast', toastEl],
    ['#episodePipeline', pipelineContainer],
    ['[data-script-draft]', draftEl],
  ]);

  let stageVersion = 1;
  let stageStatus = 'queued';
  let stageOutputText = '';
  let assetsVersion = 1;
  let assetsStatus = 'queued';

  const makePipeline = () => ({
    pipeline_id: pipelineId,
    project_id: 'proj-qin-758',
    title: '第一集 悬星',
    seed: '太初有律，十三悬星；天玄交沦，光暗相倾。',
    prompt_library_id: 'episode',
    stages: [
      { stage: 'script', status: stageStatus, version: stageVersion, output_text: stageOutputText, result: { output_text: stageOutputText } },
      { stage: 'assets', status: assetsStatus, version: assetsVersion, output_text: '' },
      { stage: 'video', status: 'queued', version: 1, output_text: '' },
      { stage: 'audio_compose', status: 'queued', version: 1, output_text: '' },
    ],
  });

  const api = async (url, options = {}) => {
    const method = (options.method || 'GET').toUpperCase();
    const body = options.body ? JSON.parse(options.body) : null;
    requests.push({ url, method, body });
    if (url === '/api/settings/chat-generation') {
      if (settingsHandler) return settingsHandler(method, body);
      return DEFAULT_SNAPSHOT;
    }
    if (url.startsWith('/api/asset-registry/projects')) {
      return { projects: [{ project_id: 'proj-qin-758', name: '测试项目' }] };
    }
    if (url === '/api/prompt-libraries') {
      return {
        libraries: [{
          id: 'episode',
          name: '当前项目剧集提示词库',
          items: [
            { id: 'episode_script_planning', positive: '请生成结构化剧本规划稿', negative: '禁止编造设定' },
          ],
        }],
      };
    }
    if (url === '/api/providers') {
      return {
        providers: [{
          id: 'custom-api',
          name: 'Custom API',
          enabled: true,
          chat_models: ['Qwen4-35B-A3B'],
          image_models: [],
          video_models: [],
        }],
      };
    }
    if (url === '/api/asset-auth/identity-binding') return { bound: true, user_id: 'user-qin-758' };
    if (url.startsWith('/api/episode-pipelines?')) return { pipelines: [makePipeline()] };
    if (url === `/api/episode-pipelines/${pipelineId}/stages/script/start`) {
      stageStatus = 'running';
      stageVersion += 1;
      return { stage: { stage: 'script', status: stageStatus, version: stageVersion } };
    }
    if (url === `/api/episode-pipelines/${pipelineId}/stages/script/complete`) {
      stageStatus = body?.status || 'succeeded';
      stageOutputText = String(body?.output_text || '');
      stageVersion += 1;
      return { stage: { stage: 'script', status: stageStatus, version: stageVersion, output_text: stageOutputText } };
    }
    if (url === `/api/episode-pipelines/${pipelineId}/stages/assets/start`) {
      assetsStatus = 'running';
      assetsVersion += 1;
      return { stage: { stage: 'assets', status: assetsStatus, version: assetsVersion } };
    }
    if (url === `/api/episode-pipelines/${pipelineId}/stages/assets/complete`) {
      assetsStatus = body?.status || 'succeeded';
      assetsVersion += 1;
      return { stage: { stage: 'assets', status: assetsStatus, version: assetsVersion } };
    }
    if (url === `/api/episode-pipelines/${pipelineId}/stages/assets/cancel`) {
      assetsStatus = 'cancelled';
      assetsVersion += 1;
      return { stage: { stage: 'assets', status: assetsStatus, version: assetsVersion } };
    }
    return {};
  };

  const fetchImpl = async (url, options = {}) => {
    const body = options.body ? JSON.parse(options.body) : null;
    fetchCalls.push({ url: String(url), method: (options.method || 'GET').toUpperCase(), body, options });
    if (fetchHandler) return fetchHandler(String(url), body, options);
    throw new Error(`未预期的 fetch 请求：${url}`);
  };

  const document = {
    body: makeNode('body'),
    documentElement: makeNode('html'),
    querySelector: selector => elements.get(selector) || null,
    getElementById: id => elements.get(`#${id}`) || null,
    querySelectorAll: () => [],
    addEventListener(type, fn) {
      if (!listeners.has(type)) listeners.set(type, []);
      listeners.get(type).push(fn);
    },
    dispatchClick(target) {
      const event = { target, preventDefault: () => {} };
      for (const fn of listeners.get('click') || []) fn(event);
    },
  };

  const windowObj = {
    location: { search: `?project_id=proj-qin-758&pipeline_id=${pipelineId}&step=script`, origin: 'http://127.0.0.1:2077', href: `http://127.0.0.1:2077/static/embeds/episode-pipeline.html?project_id=proj-qin-758&pipeline_id=${pipelineId}&step=script` },
    history: { replaceState: () => {} },
    parent: null,
    addEventListener: () => {},
    setTimeout: (fn) => { void fn; return 1; },
    clearTimeout: () => {},
    requestAnimationFrame: (fn) => { fn(); return 1; },
    crypto: globalThis.crypto,
    lucide: { createIcons: () => {} },
    dispatchEvent: () => {},
    AuraTraceBus: { publish: event => traces.push(event), setScope: () => {} },
  };
  windowObj.parent = windowObj;

  const sandbox = {
    window: windowObj,
    document,
    location: windowObj.location,
    history: windowObj.history,
    localStorage: {
      getItem: k => (storage.has(k) ? storage.get(k) : null),
      setItem: (k, v) => { storage.set(k, String(v)); },
      removeItem: k => { storage.delete(k); },
    },
    Workspace: {
      api,
      escapeHtml: s => String(s ?? ''),
      dateTime: () => '2026-12-23 01:00',
    },
    fetch: fetchImpl,
    TextDecoder,
    TextEncoder,
    URL,
    URLSearchParams,
    AbortController,
    CustomEvent: class CustomEvent { constructor(type, init) { this.type = type; this.detail = init?.detail; } },
    CSS: { escape: s => String(s) },
    console: { log: () => {}, warn: () => {}, error: () => {} },
    crypto: globalThis.crypto,
    setTimeout: (fn) => { void fn; return 1; },
    clearTimeout: () => {},
    requestAnimationFrame: (fn) => { fn(); return 1; },
  };

  vm.runInNewContext(MODULE_SRC, sandbox, { filename: 'episode-pipeline.js' });

  return {
    document,
    toastEl,
    requests,
    fetchCalls,
    traces,
    getStageStatus: () => stageStatus,
    getStageOutputText: () => stageOutputText,
    getAssetsStatus: () => assetsStatus,
  };
}

function startScript(h) {
  h.document.dispatchClick(makeNode('button', {
    dataset: { stageStart: 'script', pipelineId: 'ep-qin-758' },
  }));
}

test('QIN-758: 剧集流水线按设置档位 16384 发送 stream:true 并消费 SSE（thinking/delta/done）', async () => {
  const generated = '第一段，第二段。';
  const sseText = [
    sseFrame({ type: 'thinking' }),
    sseFrame({ type: 'thinking' }),
    sseFrame({ type: 'delta', text: '第一段，' }),
    sseFrame({ type: 'delta', text: '第二段。' }),
    sseFrame({
      type: 'done',
      reply: generated,
      provider_id: 'custom-api',
      model: 'Qwen4-35B-A3B',
      status_code: 200,
      finish_reason: 'stop',
      metrics: { output_tokens: 12, unavailable_reason: null },
      data_status: 'ok',
      data_gaps: [],
      agent: false,
    }),
    'data: [DONE]\n\n',
  ].join('');
  let responseRef = null;
  const h = createHarness({
    settingsHandler: () => ({
      revision: 2,
      max_output_tokens: 16384,
      saved_max_output_tokens: 16384,
      allowed_max_output_tokens: [8192, 16384, 32768],
      source: 'settings',
      timeout_seconds: 300,
      updated_at: '2026-12-23T00:00:00+00:00',
    }),
    fetchHandler: (url) => {
      assert.equal(url, '/api/chat');
      responseRef = sseResponse(sseText);
      return responseRef;
    },
  });
  await flush();

  startScript(h);
  await flush(30);

  assert.equal(h.getStageStatus(), 'completed');
  assert.equal(h.getStageOutputText(), generated);
  assert.equal(h.fetchCalls.length, 1);
  const call = h.fetchCalls[0];
  assert.equal(call.method, 'POST');
  assert.equal(call.options.body.includes('stream'), true);
  assert.equal(call.body.stream, true);
  assert.equal(call.body.max_output_tokens, 16384);
  assert.match(String(call.options.headers.Accept), /text\/event-stream/);
  assert.equal(call.options.credentials, 'same-origin');
  assert.ok(!h.requests.some(item => item.url === '/api/chat' || item.url === '/api/chat/agent'), '启用 fetch 后不应回退 Workspace.api JSON 路径');
  assert.ok(h.requests.some(item => item.url === '/api/settings/chat-generation' && item.method === 'GET'));
  assert.equal(responseRef.readerState.cancelled, true, '流结束后应 cancel reader');
  assert.equal(responseRef.readerState.released, true, '流结束后应 releaseLock');

  const thinkingTraces = h.traces.filter(t => t.tag === 'THINK' && /模型思考中（Qwen4-35B-A3B），等待正文…/.test(t.summary));
  assert.equal(thinkingTraces.length, 1, '连续 thinking 事件只发布一次思考提示');
  const progressTraces = h.traces.filter(t => t.tag === 'SYNTH' && /模型生成中…已接收 \d+ 字/.test(t.summary));
  assert.equal(progressTraces.length, 1, '增量不足 80 字时按节流只发布一次进度轨迹');
  assert.match(progressTraces[0].summary, /已接收 4 字/);
  assert.ok(!JSON.stringify(h.traces.map(t => t.summary)).includes('第一段，第二段。'), 'thinking/进度摘要不泄露正文');
});

test('QIN-758: 设置读取失败时只读回落默认档位 8192，不阻塞剧本生成', async () => {
  const h = createHarness({
    settingsHandler: () => { throw new Error('settings offline'); },
    fetchHandler: () => sseResponse([
      sseFrame({ type: 'delta', text: '默认档正文' }),
      sseFrame({ type: 'done', reply: '默认档正文', finish_reason: 'stop', status_code: 200, metrics: {}, data_status: 'ok', data_gaps: [], agent: false }),
      'data: [DONE]\n\n',
    ].join('')),
  });
  await flush();

  startScript(h);
  await flush(30);

  assert.equal(h.getStageStatus(), 'completed');
  assert.equal(h.getStageOutputText(), '默认档正文');
  assert.equal(h.fetchCalls[0].body.max_output_tokens, 8192);
  assert.equal(h.fetchCalls[0].body.stream, true);
});

test('QIN-758: 服务端返回非流式 JSON（Content-Type: application/json）时正常兜底', async () => {
  const h = createHarness({
    settingsHandler: () => ({
      revision: 3,
      max_output_tokens: 32768,
      saved_max_output_tokens: 32768,
      allowed_max_output_tokens: [8192, 16384, 32768],
      source: 'settings',
      timeout_seconds: 600,
      updated_at: '2026-12-23T00:00:00+00:00',
    }),
    fetchHandler: () => jsonFetchResponse({
      reply: '非流式兜底正文',
      finish_reason: 'stop',
      provider_id: 'custom-api',
      model: 'Qwen4-35B-A3B',
      status_code: 200,
    }),
  });
  await flush();

  startScript(h);
  await flush(30);

  assert.equal(h.getStageStatus(), 'completed');
  assert.equal(h.getStageOutputText(), '非流式兜底正文');
  assert.equal(h.fetchCalls[0].body.max_output_tokens, 32768);
  assert.equal(h.fetchCalls[0].body.stream, true);
});

test('QIN-758: 流式 done 返回 finish_reason=length 时按当前档位提示截断且不保存半截正文', async () => {
  const h = createHarness({
    settingsHandler: () => ({
      revision: 2,
      max_output_tokens: 16384,
      saved_max_output_tokens: 16384,
      allowed_max_output_tokens: [8192, 16384, 32768],
      source: 'settings',
      timeout_seconds: 300,
      updated_at: '2026-12-23T00:00:00+00:00',
    }),
    fetchHandler: () => sseResponse([
      sseFrame({ type: 'delta', text: '半截剧本' }),
      sseFrame({ type: 'done', reply: '半截剧本', finish_reason: 'length', status_code: 200, metrics: {}, data_status: 'ok', data_gaps: [], agent: false }),
      'data: [DONE]\n\n',
    ].join('')),
  });
  await flush();

  startScript(h);
  await flush(30);

  assert.match(h.toastEl.textContent, /模型输出被长度截断/);
  assert.match(h.toastEl.textContent, /当前输出预算 16384 tokens/);
  assert.match(h.toastEl.textContent, /设置页「剧集生成输出预算」/);
  assert.match(h.toastEl.className, /error/);
  assert.notEqual(h.getStageStatus(), 'succeeded');
  assert.equal(h.getStageOutputText(), '');
});

test('QIN-758: SSE error 事件与非 2xx JSON 错误均提示服务端 detail 且不把半截正文写入阶段', async () => {
  const errorHarness = createHarness({
    fetchHandler: () => sseResponse([
      sseFrame({ type: 'delta', text: '开头' }),
      sseFrame({ type: 'error', detail: { code: 'CHAT_PROVIDER_FAILED', message: '模型流式生成失败，请重试' } }),
      'data: [DONE]\n\n',
    ].join('')),
  });
  await flush();
  startScript(errorHarness);
  await flush(30);
  assert.match(errorHarness.toastEl.textContent, /模型流式生成失败，请重试/);
  assert.match(errorHarness.toastEl.className, /error/);
  assert.notEqual(errorHarness.getStageStatus(), 'succeeded');

  const httpHarness = createHarness({
    fetchHandler: () => jsonFetchResponse({ detail: { code: 'CHAT_CAPACITY_EXCEEDED', message: '当前并发已满，请稍后重试' } }, 503),
  });
  await flush();
  startScript(httpHarness);
  await flush(30);
  assert.match(httpHarness.toastEl.textContent, /当前并发已满，请稍后重试/);
  assert.match(httpHarness.toastEl.className, /error/);
  assert.notEqual(httpHarness.getStageStatus(), 'succeeded');
});

test('QIN-758: 流式响应无 done 事件即中断时提示重试', async () => {
  const h = createHarness({
    fetchHandler: () => sseResponse([
      sseFrame({ type: 'delta', text: '未完成的正文' }),
    ].join('')),
  });
  await flush();

  startScript(h);
  await flush(30);

  assert.match(h.toastEl.textContent, /模型流式响应意外中断，请重试/);
  assert.match(h.toastEl.className, /error/);
  assert.notEqual(h.getStageStatus(), 'succeeded');
});

test('QIN-758: 资产提取流式生成收到 AbortController 取消后中止读取且不伪造阶段成功', async () => {
  const readerStates = [];
  const signals = [];
  const h = createHarness({
    initialWorkspace: { scriptOutput: '已有剧本正文。', scriptDraft: '已有剧本正文。' },
    fetchHandler: (url, body, options) => {
      assert.equal(url, '/api/chat/agent');
      const state = { cancelled: false, released: false };
      readerStates.push(state);
      signals.push(options.signal);
      const reader = {
        read() {
          return new Promise((_resolve, reject) => {
            options.signal.addEventListener('abort', () => {
              reject(Object.assign(new Error('Aborted'), { name: 'AbortError' }));
            }, { once: true });
          });
        },
        async cancel() { state.cancelled = true; },
        releaseLock() { state.released = true; },
      };
      return {
        ok: true,
        status: 200,
        headers: { get: name => (String(name).toLowerCase() === 'content-type' ? 'text/event-stream; charset=utf-8' : null) },
        body: { getReader: () => reader },
        json: async () => ({}),
      };
    },
  });
  await flush();

  h.document.dispatchClick(makeNode('button', { dataset: { stageStart: 'assets', pipelineId: 'ep-qin-758' } }));
  await flush(20);
  assert.equal(h.fetchCalls.length, 1, 'QIN-777 串行提取：首轮仅发起第 1 路角色资产流式请求，在途并发度 <= 1');
  assert.equal(h.fetchCalls[0].body.prompt_item_id, 'episode_asset_character');
  assert.ok(signals.every(signal => signal && signal.aborted === false));

  h.document.dispatchClick(makeNode('button', { dataset: { stageStop: 'assets', pipelineId: 'ep-qin-758' } }));
  await flush(30);

  assert.equal(h.fetchCalls.length, 1, '第 1 路被中止后，后续场景/道具第 2/3 路绝不再发起');
  assert.ok(signals.every(signal => signal.aborted), '停止资产阶段应中止全部 fetch signal');
  assert.ok(readerStates.every(state => state.cancelled), '取消后应 cancel reader');
  assert.notEqual(h.getAssetsStatus(), 'succeeded');
  assert.ok(!h.requests.some(item => item.url.endsWith('/stages/assets/complete') && item.body?.status === 'succeeded'));
  assert.ok(!h.requests.some(item => item.method === 'PUT' && item.url.endsWith('/stages/S3')), '取消后不得覆写后端 S3');
  assert.ok(!JSON.stringify(h.traces.map(trace => trace.summary)).includes('模型已返回'), '取消后不得发布成功摘要');
});

// ---------------------------------------------------------------------------
// 设置页：剧集生成输出预算卡片（真实加载 settings.html + settings.js）
// ---------------------------------------------------------------------------

let scriptSeq = 0;
const tempDirs = [];
test.after(() => {
  for (const dir of tempDirs.splice(0)) {
    try { rmSync(dir, { recursive: true, force: true }); } catch (_) { /* Windows 句柄释放延迟 */ }
  }
});

async function importFreshSettingsScript() {
  const dir = mkdtempSync(path.join(tmpdir(), 'gw-qin758-'));
  tempDirs.push(dir);
  const file = path.join(dir, `settings-script-${++scriptSeq}.mjs`);
  writeFileSync(file, readFileSync(SETTINGS_JS, 'utf8'), 'utf8');
  await import(pathToFileURL(file).href);
}

function readBody(html) {
  const match = html.match(/<body[^>]*>([\s\S]*)<\/body>/i);
  const body = match ? match[1] : html;
  return body.replace(/<script[\s\S]*?<\/script>/gi, '');
}

function jsonResponse(data, status = 200) {
  return {
    ok: status >= 200 && status < 300,
    status,
    headers: { get: name => (String(name).toLowerCase() === 'content-type' ? 'application/json' : null) },
    json: async () => data,
    text: async () => JSON.stringify(data),
  };
}

function patchDocumentGetElementById(document) {
  const orig = document.getElementById.bind(document);
  document.getElementById = id => {
    const key = String(id);
    const inTree = document.querySelector(`[id="${key}"]`);
    return inTree || orig(key);
  };
}

function clickSelector(document, selector) {
  const node = document.querySelector(selector);
  assert.ok(node, `找不到可点击节点 ${selector}`);
  document.dispatchEvent({ type: 'click', target: node });
}

async function bootSettings(fetchImpl) {
  const requests = [];
  const host = installHost({
    embedded: false,
    theme: 'dark',
    fetchImpl: async (url, init) => {
      const method = String(init?.method || 'GET').toUpperCase();
      let body = null;
      if (init?.body) {
        try { body = JSON.parse(String(init.body)); } catch (_) { body = String(init.body); }
      }
      const entry = { url: String(url), method, body };
      requests.push(entry);
      if (String(url).includes('/static/prompt-registry/manifest.json')) return jsonResponse({ sources: [] });
      const handled = await fetchImpl(entry, init);
      if (handled) return handled;
      return jsonResponse({});
    },
  });
  globalThis.history = { replaceState() {} };
  globalThis.location.search = '?section=general';
  globalThis.location.pathname = '/static/pages/settings.html';
  globalThis.location.href = 'http://127.0.0.1:2077/static/pages/settings.html?section=general';
  globalThis.location.hash = '';
  globalThis.Workspace = {
    api: async () => ({}),
    escapeHtml: value => String(value ?? '').replace(/[&<>"']/g, char => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[char])),
    navigate() {},
  };
  host.document.body.innerHTML = readBody(readFileSync(SETTINGS_HTML, 'utf8'));
  patchDocumentGetElementById(host.document);
  await importFreshSettingsScript();
  await wait(40);
  return { host, document: host.document, requests };
}

test('QIN-758 设置页: 读取并保存 16384 档位，显示派生超时与立即生效提示', async () => {
  const run = await bootSettings(async (entry) => {
    if (entry.url.endsWith('/api/settings/chat-generation')) {
      if (entry.method === 'PUT') {
        assert.equal(entry.body.max_output_tokens, 16384);
        assert.equal(entry.body.expected_version, 1);
        return jsonResponse({
          revision: 2,
          max_output_tokens: 16384,
          saved_max_output_tokens: 16384,
          allowed_max_output_tokens: [8192, 16384, 32768],
          source: 'settings',
          timeout_seconds: 300,
          updated_at: '2026-12-23T00:00:00+00:00',
        });
      }
      return jsonResponse(DEFAULT_SNAPSHOT);
    }
    return null;
  });

  const card = run.document.querySelector('#chatGenerationBudgetCard');
  assert.ok(card, '设置页必须包含剧集生成输出预算卡片');
  assert.match(card.className, /bay-inset/);
  const select = run.document.querySelector('#chatGenerationBudgetSelect');
  assert.equal(select.value, '8192');
  assert.ok(select.hasAttribute('data-gw-select') || select.classList.contains('gw-native-select-input'), '档位下拉必须使用原生公共下拉增强标记');
  assert.equal(run.document.querySelector('#chatGenerationBudgetSave').disabled, false);
  assert.match(run.document.querySelector('#chatGenerationBudgetEffective').textContent, /当前生效档位：8192 tokens（超时 180 秒，来源：默认档位）/);
  assert.equal(run.document.querySelector('#chatGenerationBudgetStatus').classList.contains('hidden'), true);
  assert.equal(run.document.querySelector('#chatGenerationBudgetError').classList.contains('hidden'), true);
  assert.ok(run.requests.some(item => item.method === 'GET' && item.url.endsWith('/api/settings/chat-generation')));

  select.value = '16384';
  clickSelector(run.document, '#chatGenerationBudgetSave');
  await wait(60);

  const puts = run.requests.filter(item => item.method === 'PUT' && item.url.endsWith('/api/settings/chat-generation'));
  assert.equal(puts.length, 1);
  assert.deepEqual(puts[0].body, { max_output_tokens: 16384, expected_version: 1 });
  assert.match(
    run.document.querySelector('#chatGenerationBudgetStatus').textContent,
    /已保存：剧集生成输出预算 16384 tokens，立即生效（无需重启）。/,
  );
  assert.match(run.document.querySelector('#chatGenerationBudgetEffective').textContent, /当前生效档位：16384 tokens（超时 300 秒，来源：设置页保存值）/);
  assert.equal(select.value, '16384');
  assert.equal(run.document.querySelector('#chatGenerationBudgetSave').disabled, false);
  assert.equal(run.document.querySelector('#chatGenerationBudgetError').classList.contains('hidden'), true);
});

test('QIN-758 设置页: 保存遇到 409 版本冲突时提示重新读取并保留当前选择', async () => {
  const run = await bootSettings(async (entry) => {
    if (entry.url.endsWith('/api/settings/chat-generation')) {
      if (entry.method === 'PUT') {
        return jsonResponse({ detail: { code: 'VERSION_CONFLICT', message: '配置已被其他会话修改' } }, 409);
      }
      return jsonResponse({ ...DEFAULT_SNAPSHOT, revision: 3 });
    }
    return null;
  });

  const select = run.document.querySelector('#chatGenerationBudgetSelect');
  select.value = '32768';
  clickSelector(run.document, '#chatGenerationBudgetSave');
  await wait(60);

  const error = run.document.querySelector('#chatGenerationBudgetError');
  assert.equal(error.classList.contains('hidden'), false);
  assert.match(error.textContent, /版本冲突：设置已在别处修改，请点击「重新读取」后重试（当前选择已保留）。/);
  assert.equal(select.value, '32768');
  assert.equal(run.document.querySelector('#chatGenerationBudgetStatus').classList.contains('hidden'), true);
  assert.match(run.document.querySelector('#chatGenerationBudgetEffective').textContent, /当前生效档位：8192 tokens（超时 180 秒，来源：默认档位）/);

  // 非法档位不会发 PUT。
  select.value = '9999';
  clickSelector(run.document, '#chatGenerationBudgetSave');
  await wait(30);
  assert.match(run.document.querySelector('#chatGenerationBudgetError').textContent, /输出预算档位仅允许 8192、16384 或 32768。/);
  assert.equal(run.requests.filter(item => item.method === 'PUT').length, 1);
});
test('QIN-758 设置页: 慢保存 120ms 期间禁用控件不提前成功，返回后展示新派生超时', async () => {
  const run = await bootSettings(async (entry) => {
    if (entry.url.endsWith('/api/settings/chat-generation')) {
      if (entry.method === 'PUT') {
        assert.deepEqual(entry.body, { max_output_tokens: 16384, expected_version: 1 });
        await new Promise(resolve => setTimeout(resolve, 120));
        return jsonResponse({
          revision: 2,
          max_output_tokens: 16384,
          saved_max_output_tokens: 16384,
          allowed_max_output_tokens: [8192, 16384, 32768],
          source: 'settings',
          timeout_seconds: 300,
          updated_at: '2026-12-23T00:00:00+00:00',
        });
      }
      return jsonResponse(DEFAULT_SNAPSHOT);
    }
    return null;
  });

  const select = run.document.querySelector('#chatGenerationBudgetSelect');
  const saveBtn = run.document.querySelector('#chatGenerationBudgetSave');
  const status = run.document.querySelector('#chatGenerationBudgetStatus');
  select.value = '16384';
  clickSelector(run.document, '#chatGenerationBudgetSave');
  await wait(25);

  assert.equal(saveBtn.disabled, true, '保存中按钮必须禁用');
  assert.match(saveBtn.textContent, /正在保存…/);
  assert.equal(select.disabled, true, '保存中下拉必须禁用');
  assert.equal(status.classList.contains('hidden'), true, '保存中不得提前显示成功');

  await wait(180);
  assert.match(status.textContent, /已保存：剧集生成输出预算 16384 tokens，立即生效（无需重启）。/);
  assert.equal(saveBtn.disabled, false);
  assert.equal(saveBtn.textContent, '保存档位');
  assert.match(run.document.querySelector('#chatGenerationBudgetEffective').textContent, /当前生效档位：16384 tokens（超时 300 秒，来源：设置页保存值）/);
});

test('QIN-758 设置页: 连续读取乱序返回只采纳最新代际，后续 PUT 使用最新 revision', async () => {
  let getCalls = 0;
  const deferred = [];
  const run = await bootSettings(async (entry) => {
    if (entry.url.endsWith('/api/settings/chat-generation')) {
      if (entry.method === 'PUT') {
        assert.equal(entry.body.expected_version, 3);
        return jsonResponse({
          revision: 4,
          max_output_tokens: entry.body.max_output_tokens,
          saved_max_output_tokens: entry.body.max_output_tokens,
          allowed_max_output_tokens: [8192, 16384, 32768],
          source: 'settings',
          timeout_seconds: 180,
          updated_at: '2026-12-23T00:00:00+00:00',
        });
      }
      getCalls += 1;
      if (getCalls === 1) return jsonResponse(DEFAULT_SNAPSHOT);
      return new Promise(resolve => deferred.push(resolve));
    }
    return null;
  });

  clickSelector(run.document, '#chatGenerationBudgetReload');
  await wait(10);
  assert.equal(deferred.length, 1);
  clickSelector(run.document, '[data-section="smart-search"]');
  await wait(10);
  clickSelector(run.document, '[data-section="general"]');
  await wait(10);
  assert.equal(deferred.length, 2);

  deferred[1](jsonResponse({
    revision: 3,
    max_output_tokens: 32768,
    saved_max_output_tokens: 32768,
    allowed_max_output_tokens: [8192, 16384, 32768],
    source: 'settings',
    timeout_seconds: 600,
    updated_at: '2026-12-23T00:00:00+00:00',
  }));
  await wait(30);
  const select = run.document.querySelector('#chatGenerationBudgetSelect');
  assert.equal(select.value, '32768');
  assert.match(run.document.querySelector('#chatGenerationBudgetEffective').textContent, /当前生效档位：32768 tokens（超时 600 秒，来源：设置页保存值）/);

  deferred[0](jsonResponse({
    revision: 2,
    max_output_tokens: 16384,
    saved_max_output_tokens: 16384,
    allowed_max_output_tokens: [8192, 16384, 32768],
    source: 'settings',
    timeout_seconds: 300,
    updated_at: '2026-12-23T00:00:00+00:00',
  }));
  await wait(30);
  assert.equal(select.value, '32768', '旧代际响应不得覆盖最新选择');
  assert.match(run.document.querySelector('#chatGenerationBudgetEffective').textContent, /当前生效档位：32768 tokens/);

  select.value = '8192';
  clickSelector(run.document, '#chatGenerationBudgetSave');
  await wait(40);
  const puts = run.requests.filter(item => item.method === 'PUT' && item.url.endsWith('/api/settings/chat-generation'));
  assert.equal(puts.length, 1);
  assert.equal(puts[0].body.expected_version, 3, '保存必须携带最新代际读到的 revision');
});

test('QIN-758 设置页: 保存成功后重新读取失败不得否定已保存结果', async () => {
  let getCalls = 0;
  const run = await bootSettings(async (entry) => {
    if (entry.url.endsWith('/api/settings/chat-generation')) {
      if (entry.method === 'PUT') {
        return jsonResponse({
          revision: 2,
          max_output_tokens: 16384,
          saved_max_output_tokens: 16384,
          allowed_max_output_tokens: [8192, 16384, 32768],
          source: 'settings',
          timeout_seconds: 300,
          updated_at: '2026-12-23T00:00:00+00:00',
        });
      }
      getCalls += 1;
      if (getCalls === 1) return jsonResponse(DEFAULT_SNAPSHOT);
      return jsonResponse({ detail: { code: 'CHAT_GENERATION_SETTINGS_UNAVAILABLE', message: '配置文件损坏' } }, 503);
    }
    return null;
  });

  const select = run.document.querySelector('#chatGenerationBudgetSelect');
  select.value = '16384';
  clickSelector(run.document, '#chatGenerationBudgetSave');
  await wait(50);
  const status = run.document.querySelector('#chatGenerationBudgetStatus');
  assert.match(status.textContent, /已保存：剧集生成输出预算 16384 tokens，立即生效（无需重启）。/);

  clickSelector(run.document, '#chatGenerationBudgetReload');
  await wait(50);
  const error = run.document.querySelector('#chatGenerationBudgetError');
  assert.equal(error.classList.contains('hidden'), false);
  assert.match(error.textContent, /读取剧集生成输出预算失败/);
  assert.equal(status.classList.contains('hidden'), false, '写后刷新失败不得清掉已保存提示');
  assert.match(status.textContent, /已保存：剧集生成输出预算 16384 tokens/);
  assert.equal(select.value, '16384', '写后刷新失败不得回退已保存档位');
  assert.match(run.document.querySelector('#chatGenerationBudgetEffective').textContent, /当前生效档位：16384 tokens（超时 300 秒，来源：设置页保存值）/);
});
