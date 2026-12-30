/**
 * QIN-751: 验证剧集流水线真实加载模块时：
 * 1. 剧本生成与送审请求显式携带 system_prompt 与 max_output_tokens: 8192；
 * 2. 剧本/分镜送审接受外层单个 Markdown JSON 代码围栏并保留严格字段校验；
 * 3. finish_reason=length 截断或非 JSON 时清晰报错且不破坏已有剧本草稿。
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

const SCRIPT_REVIEW_DIMENSIONS = [
  'StoryProgress',
  'CharacterEmotion',
  'DialogueQuality',
  'PaceControl',
  'Readability',
  'AntiAI',
  'FormatCompliance',
];
const STORYBOARD_REVIEW_DIMENSIONS = [
  'NarrativeClarity',
  'ShotContinuity',
  'VisualExecutability',
  'RhythmControl',
  'AssetConsistency',
];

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

function createHarness({ chatHandler, initialWorkspace = null } = {}) {
  const storage = new Map();
  const listeners = new Map();
  const requests = [];

  const pipelineId = 'ep-qin-751';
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
  let stageOutputText = '# 剧本规划稿\n\n## 方向确认\n太初有律，十三悬星。';
  let assetsVersion = 1;
  let assetsStatus = 'queued';

  const makePipeline = () => ({
    pipeline_id: pipelineId,
    project_id: 'proj-qin-751',
    title: '第一集 悬星',
    seed: '太初有律，十三悬星；天玄交沦，光暗相倾。',
    prompt_library_id: 'episode',
    stages: [
      {
        stage: 'script',
        status: stageStatus,
        version: stageVersion,
        output_text: stageOutputText,
        result: { output_text: stageOutputText },
      },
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
      return { projects: [{ project_id: 'proj-qin-751', name: '测试项目' }] };
    }
    if (url === '/api/prompt-libraries') {
      return {
        libraries: [{
          id: 'episode',
          name: '当前项目剧集提示词库',
          items: [
            { id: 'episode_script_planning', positive: '请生成结构化剧本规划稿', negative: '禁止编造设定' },
            { id: 'episode_script_review', positive: '请按 7 维度审核剧本规划稿并返回 JSON', negative: '禁止返回解释文字' },
            { id: 'episode_prompt_segment_review', positive: '请按 5 维度审核分镜并返回 JSON', negative: '禁止遗漏维度' },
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
      return { bound: true, user_id: 'user-qin-751' };
    }
    if (url.startsWith('/api/episode-pipelines?')) {
      return { pipelines: [makePipeline()] };
    }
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
    location: { search: `?project_id=proj-qin-751&pipeline_id=${pipelineId}&step=script`, origin: 'http://127.0.0.1:2077', href: `http://127.0.0.1:2077/static/embeds/episode-pipeline.html?project_id=proj-qin-751&pipeline_id=${pipelineId}&step=script` },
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
    draftEl,
    getStageStatus: () => stageStatus,
    getStageOutputText: () => stageOutputText,
    readWorkspace: () => JSON.parse(storage.get(`gwb_episode_workspace_v2:${pipelineId}`) || '{}'),
  };
}

function validScriptReview(overrides = {}) {
  return {
    score: 88,
    status: 'passed',
    overallVerdict: '审核通过：规划稿结构完整，可进入写作阶段',
    problems: ['场次拆解缺少连续性线索'],
    suggestions: ['补充场次进出场方式与视觉信息'],
    priority: ['先补齐连续性线索'],
    rewriteExample: '场次 01：夜，废弃车站。主角进入画面，雨声压住呼吸。',
    revisionPath: ['补齐连续性线索', '明确情绪转折'],
    surgeryTable: [
      { original: '原文片段', diagnosis: '缺少可见冲突', rewrite: '改写片段：主角推门，铁链骤响。' },
    ],
    dimensions: SCRIPT_REVIEW_DIMENSIONS.map(name => ({
      name,
      score: 88,
      comment: `${name} 维度表现稳定`,
    })),
    ...overrides,
  };
}

function validStoryboardReview(overrides = {}) {
  return {
    score: 85,
    status: 'passed',
    summary: '分镜整体可拍性良好，叙事清晰',
    issues: ['镜头 2 连续性需补充', '镜头 1 景别较单一'],
    suggestions: ['补充镜头 2 的走位衔接', '镜头 1 增加近景切换'],
    priority: ['先修镜头 2 连续性', '再修镜头 1 景别'],
    dimensions: STORYBOARD_REVIEW_DIMENSIONS.map(key => ({
      key,
      score: 85,
      comment: `${key} 维度简评`,
    })),
    ...overrides,
  };
}

test('QIN-751: 生成剧本请求显式携带 system_prompt 与 max_output_tokens: 8192', async () => {
  const generatedScript = '# 第一集：十三悬星\n\n## 场次 01\n永夜天幕之下，微光初生。';
  let chatRequest = null;
  const h = createHarness({
    chatHandler: (url, body) => {
      assert.equal(url, '/api/chat');
      chatRequest = body;
      return {
        reply: generatedScript,
        finish_reason: 'stop',
        provider_id: 'custom-api',
        model: 'deepseek-v4.1-flash',
        status_code: 200,
      };
    },
  });
  await flush();

  h.document.dispatchClick(makeNode('button', {
    dataset: { stageStart: 'script', pipelineId: 'ep-qin-751' },
  }));
  await flush(16);

  assert.equal(h.getStageStatus(), 'completed');
  assert.equal(h.getStageOutputText(), generatedScript);
  assert.ok(chatRequest, '必须真实发起 /api/chat 请求');
  assert.equal(chatRequest.max_output_tokens, 8192);
  assert.match(chatRequest.system_prompt, /请生成结构化剧本规划稿/);
  assert.match(chatRequest.system_prompt, /禁止编造设定/);
});

test('QIN-751: 剧本送审接受 ```json 围栏并严格解析 7 维度与 surgeryTable', async () => {
  let reviewRequest = null;
  const fenced = `\`\`\`json\n${JSON.stringify(validScriptReview(), null, 2)}\n\`\`\``;
  const h = createHarness({
    chatHandler: (url, body) => {
      assert.equal(url, '/api/chat');
      reviewRequest = body;
      return {
        reply: fenced,
        finish_reason: 'stop',
        provider_id: 'custom-api',
        model: 'deepseek-v4.1-flash',
        status_code: 200,
      };
    },
  });
  await flush();

  h.document.dispatchClick(makeNode('button', { dataset: { scriptReview: '' } }));
  await flush(16);

  assert.match(h.toastEl.textContent, /已返回评分与意见/);
  assert.ok(reviewRequest, '必须真实发起剧本送审请求');
  assert.equal(reviewRequest.max_output_tokens, 8192);
  assert.match(reviewRequest.system_prompt, /请按 7 维度审核剧本规划稿并返回 JSON/);

  const workspace = h.readWorkspace();
  const review = workspace.history.find(item => item.type === 'script-review');
  assert.ok(review, '必须写入 script-review 历史记录');
  assert.equal(review.status, 'passed');
  assert.equal(review.score, 88);
  assert.equal(review.dimensions.length, 7);
  assert.equal(review.surgeryTable.length, 1);
  assert.equal(review.overallVerdict, '审核通过：规划稿结构完整，可进入写作阶段');
});

test('QIN-751: 分镜送审接受无语言标记的 ``` 围栏并保留 5 维度与阈值校验', async () => {
  let reviewRequest = null;
  const fenced = `\`\`\`\n${JSON.stringify(validStoryboardReview())}\n\`\`\``;
  const h = createHarness({
    initialWorkspace: {
      storyboard: {
        outline: '',
        shots: [{ id: 'shot-1', index: 1, title: '初入悬星', scriptContent: '主角踏入永夜。', shotType: '全景', keyBeats: '推门' }],
        review: null,
      },
    },
    chatHandler: (url, body) => {
      assert.equal(url, '/api/chat/agent');
      reviewRequest = body;
      return {
        reply: fenced,
        finish_reason: 'stop',
        provider_id: 'custom-api',
        model: 'deepseek-v4.1-flash',
        status_code: 200,
      };
    },
  });
  await flush();

  h.document.dispatchClick(makeNode('button', { dataset: { storyboardReview: '' } }));
  await flush(16);

  assert.match(h.toastEl.textContent, /已返回评分与意见/);
  assert.ok(reviewRequest, '必须真实发起分镜送审请求');
  assert.equal(reviewRequest.max_output_tokens, 8192);

  const workspace = h.readWorkspace();
  const review = workspace.storyboard.review;
  assert.ok(review, '必须写入分镜审核结果');
  assert.equal(review.status, 'passed');
  assert.equal(review.score, 85);
  assert.equal(review.dimensions.length, 5);
  assert.equal(review.issues.length, 2);
});

test('QIN-751: 送审 JSON 被长度截断（finish_reason=length）时明确报错且不破坏已有剧本草稿', async () => {
  const draft = '# 剧本规划稿\n\n## 方向确认\n已有草稿必须保留。';
  const h = createHarness({
    initialWorkspace: { scriptDraft: draft, scriptOutput: '' },
    chatHandler: () => ({
      reply: '{"score": 88, "status": "passed", "overallVerdict": "审核通过：半截',
      finish_reason: 'length',
      provider_id: 'custom-api',
      model: 'deepseek-v4.1-flash',
      status_code: 200,
    }),
  });
  await flush();
  h.draftEl.value = draft;

  h.document.dispatchClick(makeNode('button', { dataset: { scriptReview: '' } }));
  await flush(16);

  assert.match(h.toastEl.textContent, /长度截断/);
  assert.match(h.toastEl.className, /error/);
  const workspace = h.readWorkspace();
  assert.equal(workspace.scriptDraft, draft);
  assert.ok(!workspace.history || !workspace.history.some(item => item.type === 'script-review'));
});

test('QIN-751: 剧本送审提示词内置硬性 JSON 契约，不依赖外部提示词文档即可约束 status', async () => {
  let reviewRequest = null;
  const h = createHarness({
    chatHandler: (url, body) => {
      assert.equal(url, '/api/chat');
      reviewRequest = body;
      return {
        reply: JSON.stringify(validScriptReview()),
        finish_reason: 'stop',
        provider_id: 'custom-api',
        model: 'deepseek-v4.1-flash',
        status_code: 200,
      };
    },
  });
  await flush();

  h.document.dispatchClick(makeNode('button', { dataset: { scriptReview: '' } }));
  await flush(16);

  assert.ok(reviewRequest, '必须真实发起剧本送审请求');
  assert.match(reviewRequest.system_prompt, /status 只能是字符串 "passed" 或 "failed"/);
  assert.match(reviewRequest.system_prompt, /score >= 80 时必须为 "passed"/);
  assert.match(reviewRequest.message, /硬性输出格式/);
  assert.match(reviewRequest.message, /StoryProgress/);
  assert.match(reviewRequest.message, /surgeryTable/);
});

test('QIN-751: 剧本送审 status 大小写与首尾空白归一化后通过严格校验', async () => {
  const h = createHarness({
    chatHandler: () => ({
      reply: JSON.stringify(validScriptReview({ status: ' Passed ' })),
      finish_reason: 'stop',
      provider_id: 'custom-api',
      model: 'deepseek-v4.1-flash',
      status_code: 200,
    }),
  });
  await flush();

  h.document.dispatchClick(makeNode('button', { dataset: { scriptReview: '' } }));
  await flush(16);

  const workspace = h.readWorkspace();
  const review = workspace.history.find(item => item.type === 'script-review');
  assert.ok(review, '归一化后必须写入 script-review 历史记录');
  assert.equal(review.status, 'passed');
});

test('QIN-751: 非 JSON 与残缺围栏仍清晰报错，且不放宽字段完整性校验', async () => {
  const draft = '# 剧本规划稿\n\n## 方向确认\n原草稿。';
  const cases = [
    {
      reply: '抱歉，我无法按 JSON 返回。',
      expected: /返回内容不是合法 JSON/,
    },
    {
      reply: '```json\n{"score": 88}\n```\n额外解释',
      expected: /只能返回裸 JSON 或单个 Markdown JSON 代码块/,
    },
    {
      reply: `\`\`\`json\n${JSON.stringify(validScriptReview({ dimensions: SCRIPT_REVIEW_DIMENSIONS.slice(0, 6).map(name => ({ name, score: 88, comment: '缺少一个维度' })) }))}\n\`\`\``,
      expected: /dimensions 必须正好包含 7 个维度/,
    },
  ];
  for (const item of cases) {
    const h = createHarness({
      initialWorkspace: { scriptDraft: draft, scriptOutput: '' },
      chatHandler: () => ({
        reply: item.reply,
        finish_reason: 'stop',
        provider_id: 'custom-api',
        model: 'deepseek-v4.1-flash',
        status_code: 200,
      }),
    });
    await flush();
    h.draftEl.value = draft;

    h.document.dispatchClick(makeNode('button', { dataset: { scriptReview: '' } }));
    await flush(16);

    assert.match(h.toastEl.textContent, item.expected);
    assert.match(h.toastEl.className, /error/);
    const workspace = h.readWorkspace();
    assert.equal(workspace.scriptDraft, draft);
    assert.ok(!workspace.history || !workspace.history.some(entry => entry.type === 'script-review'));
  }
});
