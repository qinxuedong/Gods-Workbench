/**
 * QIN-749: 验证剧集流水线真实加载模块调用 /api/chat 与 /api/chat/agent 时，
 * 正确发送 provider_id 并解析后端返回的 reply 字段（不再误报「模型返回空结果」）。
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

function createHarness({ chatHandler }) {
  const storage = new Map();
  const listeners = new Map();
  const requests = [];

  const toastEl = makeNode('div', { id: 'episodeToast' });
  const pipelineContainer = makeNode('div', { id: 'episodePipeline' });
  const draftEl = makeNode('textarea', {
    dataset: { scriptDraft: '' },
    value: '太初有律，十三悬星；天玄交沦，光暗相倾。',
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
    pipeline_id: 'ep-qin-749',
    project_id: 'proj-qin-749',
    title: '第一集 悬星',
    seed: '太初有律，十三悬星；天玄交沦，光暗相倾。',
    prompt_library_id: 'episode',
    stages: [
      { stage: 'script', status: stageStatus, version: stageVersion, output_text: stageOutputText },
      { stage: 'assets', status: assetsStatus, version: assetsVersion, output_text: '' },
      { stage: 'video', status: 'queued', version: 1, output_text: '' },
      { stage: 'audio_compose', status: 'queued', version: 1, output_text: '' },
    ],
  });

  const api = async (url, options = {}) => {
    const method = (options.method || 'GET').toUpperCase();
    const body = options.body ? JSON.parse(options.body) : null;
    requests.push({ url, method, body });

    if (url.startsWith('/api/asset-registry/projects')) {
      return { projects: [{ project_id: 'proj-qin-749', name: '测试项目' }] };
    }
    if (url === '/api/prompt-libraries') {
      return {
        libraries: [{
          id: 'episode',
          name: '当前项目剧集提示词库',
          items: [
            { id: 'episode_script_planning', positive: '请生成结构化剧本规划稿', negative: '' },
            { id: 'episode_asset_character', positive: '提取角色资产', negative: '' },
            { id: 'episode_asset_scene', positive: '提取场景资产', negative: '' },
            { id: 'episode_asset_prop', positive: '提取道具资产', negative: '' },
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
          chat_models: ['deepseek-v4.1-flash'],
          image_models: [],
          video_models: [],
        }],
      };
    }
    if (url === '/api/asset-auth/identity-binding') {
      return { bound: true, user_id: 'user-qin-749' };
    }
    if (url.startsWith('/api/episode-pipelines?')) {
      return { pipelines: [makePipeline()] };
    }
    if (url === '/api/episode-pipelines/ep-qin-749/stages/script/start') {
      stageStatus = 'running';
      stageVersion += 1;
      return { stage: { stage: 'script', status: stageStatus, version: stageVersion } };
    }
    if (url === '/api/episode-pipelines/ep-qin-749/stages/script/complete') {
      stageStatus = body?.status || 'succeeded';
      stageOutputText = String(body?.output_text || '');
      stageVersion += 1;
      return { stage: { stage: 'script', status: stageStatus, version: stageVersion, output_text: stageOutputText } };
    }
    if (url === '/api/episode-pipelines/ep-qin-749/stages/assets/start') {
      assetsStatus = 'running';
      assetsVersion += 1;
      return { stage: { stage: 'assets', status: assetsStatus, version: assetsVersion } };
    }
    if (url === '/api/episode-pipelines/ep-qin-749/stages/assets/complete') {
      assetsStatus = body?.status || 'succeeded';
      assetsVersion += 1;
      return { stage: { stage: 'assets', status: assetsStatus, version: assetsVersion } };
    }
    if (url === '/api/chat' || url === '/api/chat/agent') {
      return chatHandler(url, body);
    }
    return {};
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
    location: { search: '?project_id=proj-qin-749&pipeline_id=ep-qin-749&step=script', origin: 'http://127.0.0.1:2077', href: 'http://127.0.0.1:2077/static/embeds/episode-pipeline.html?project_id=proj-qin-749&pipeline_id=ep-qin-749&step=script' },
    history: { replaceState: () => {} },
    parent: null,
    addEventListener: () => {},
    setTimeout: (fn) => { void fn; return 1; },
    clearTimeout: () => {},
    requestAnimationFrame: (fn) => { fn(); return 1; },
    crypto: globalThis.crypto,
    lucide: { createIcons: () => {} },
    dispatchEvent: () => {},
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
    storage,
    getStageStatus: () => stageStatus,
    getStageOutputText: () => stageOutputText,
  };
}

test('QIN-749: 点击生成剧本正确发送 provider_id 并解析 /api/chat 的 reply 响应', async () => {
  const generatedScript = '# 第一集：十三悬星\n\n## 场次 01\n永夜天幕之下，微光初生。';
  const h = createHarness({
    chatHandler: (url, body) => {
      assert.equal(url, '/api/chat');
      assert.equal(body.provider_id, 'custom-api');
      assert.equal(body.provider, 'custom-api');
      assert.equal(body.model, 'deepseek-v4.1-flash');
      return {
        reply: generatedScript,
        provider_id: 'custom-api',
        model: 'deepseek-v4.1-flash',
        status_code: 200,
        metrics: { output_tokens: 42, elapsed_seconds: 1.2, tokens_per_second: 35.0, unavailable_reason: null },
        data_status: 'ok',
        data_gaps: [],
        agent: false,
      };
    },
  });
  await flush();

  const btn = makeNode('button', {
    dataset: { stageStart: 'script', pipelineId: 'ep-qin-749' },
  });
  h.document.dispatchClick(btn);
  await flush(16);

  assert.equal(h.getStageStatus(), 'completed');
  assert.equal(h.getStageOutputText(), generatedScript);
  assert.match(h.toastEl.textContent, /剧本已生成并自动保存/);
  assert.doesNotMatch(h.toastEl.textContent, /模型返回空结果/);

  const savedWorkspace = JSON.parse(h.storage.get('gwb_episode_workspace_v2:ep-qin-749'));
  assert.equal(savedWorkspace.scriptOutput, generatedScript);
  const archived = JSON.parse(h.storage.get('gwb_script_assets_v1'));
  assert.equal(archived[0].content, generatedScript);
});

test('QIN-749: /api/chat 返回空白 reply 时仍明确报错「模型返回空结果」并标记阶段失败', async () => {
  const h = createHarness({
    chatHandler: () => ({
      reply: '   ',
      provider_id: 'custom-api',
      model: 'deepseek-v4.1-flash',
      status_code: 200,
    }),
  });
  await flush();

  const btn = makeNode('button', {
    dataset: { stageStart: 'script', pipelineId: 'ep-qin-749' },
  });
  h.document.dispatchClick(btn);
  await flush(16);

  assert.equal(h.getStageStatus(), 'failed');
  assert.equal(h.toastEl.textContent, '模型返回空结果');
  assert.match(h.toastEl.className, /error/);
});

test('QIN-749: 兼容旧格式 message.content 且 /api/chat/agent 同样携带 provider_id 并解析 reply', async () => {
  const legacyScript = '# 兼容旧格式剧本正文';
  const h = createHarness({
    chatHandler: (url, body) => {
      assert.equal(body.provider_id, 'custom-api');
      if (url === '/api/chat') {
        return { message: { content: legacyScript } };
      }
      assert.equal(url, '/api/chat/agent');
      return {
        reply: JSON.stringify({
          assets: [{ name: '渊心', type: 'character', prompt: '暗夜遗胤' }],
        }),
        provider_id: 'custom-api',
        model: 'deepseek-v4.1-flash',
        agent: true,
      };
    },
  });
  await flush();

  h.document.dispatchClick(makeNode('button', {
    dataset: { stageStart: 'script', pipelineId: 'ep-qin-749' },
  }));
  await flush(16);
  assert.equal(h.getStageStatus(), 'completed');
  assert.equal(h.getStageOutputText(), legacyScript);

  h.document.dispatchClick(makeNode('button', {
    dataset: { assetsRefresh: '', pipelineId: 'ep-qin-749' },
  }));
  await flush(32);

  const agentCalls = h.requests.filter(r => r.url === '/api/chat/agent');
  assert.equal(agentCalls.length, 3, `toast=${h.toastEl.textContent}`);
  for (const call of agentCalls) {
    assert.equal(call.body.provider_id, 'custom-api');
  }
  const savedWorkspace = JSON.parse(h.storage.get('gwb_episode_workspace_v2:ep-qin-749'));
  assert.equal(savedWorkspace.assets[0].name, '渊心');
});
