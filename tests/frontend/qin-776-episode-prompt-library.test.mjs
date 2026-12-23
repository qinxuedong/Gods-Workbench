/**
 * QIN-776（Issue #1099）：剧集提示词库打通 system_prompt 注入与内置默认模板兜底窄测。
 *
 * 覆盖：
 * - AC1：真实后端 GET /api/prompt-libraries（library_id、无 items）+ GET /api/prompt-libraries/items 归并，
 *   支持 id / item_id / name / tags 匹配与多级库回退，自定义 positive/negative 进入请求体 system_prompt。
 * - AC2：空库目录、缺条目或条目 positive 空白时回退内置默认模板，system_prompt 非空且 index 契约明确。
 * - AC3：11 个剧集提示词 key 内置模板全部非空完备，分镜规划内置示例可通过 normalizeStoryboardOutline 严格校验。
 * - AC4：内嵌 items 的旧契约不额外请求 /items，保持 item.id 精确匹配与非空 positive 优先级。
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const MODULE_SRC = fs.readFileSync(
  path.join(ROOT, 'web/js/modules/episode-pipeline.js'),
  'utf8',
);
const INSTRUMENTED_SRC = MODULE_SRC.replace(
  /\n  load\(\);\n\}\)\(\);\s*$/,
  '\n  window.__qin776Hooks = { promptItem, promptDocument, promptSource, normalizeStoryboardOutline };\n  load();\n})();\n',
);

const PIPELINE_ID = 'ep-qin-776';
const PROJECT_ID = 'proj-qin-776';
const STORAGE_KEY = `gwb_episode_workspace_v2:${PIPELINE_ID}`;

const ALL_PROMPT_KEYS = [
  'episode_script_planning',
  'episode_script_writing',
  'episode_script_polish',
  'episode_script_review',
  'episode_asset_character',
  'episode_asset_scene',
  'episode_asset_prop',
  'episode_prompt_segment_planning',
  'episode_prompt_segment_split',
  'episode_prompt_segment_review',
  'episode_prompt_seedance_scene',
];

const tick = () => new Promise(resolve => setImmediate(resolve));
const flush = async (n = 12) => {
  for (let i = 0; i < n; i += 1) await tick();
};

function makeNode(tag = 'div', attrs = {}) {
  const classSet = new Set(String(attrs.className || '').split(/\s+/).filter(Boolean));
  const node = {
    tagName: tag.toUpperCase(),
    id: attrs.id || '',
    dataset: { ...(attrs.dataset || {}) },
    value: attrs.value ?? '',
    textContent: '',
    innerHTML: '',
    disabled: false,
    hidden: false,
    open: false,
    files: [],
    style: {},
    parentNode: null,
    classList: {
      add: (...names) => names.forEach(name => classSet.add(name)),
      remove: (...names) => names.forEach(name => classSet.delete(name)),
      contains: name => classSet.has(name),
      toggle: (name, force) => {
        const next = force === undefined ? !classSet.has(name) : Boolean(force);
        if (next) classSet.add(name); else classSet.delete(name);
        return next;
      },
    },
    get className() { return [...classSet].join(' '); },
    set className(value) {
      classSet.clear();
      String(value || '').split(/\s+/).filter(Boolean).forEach(name => classSet.add(name));
    },
    addEventListener: () => {},
    removeEventListener: () => {},
    setAttribute(name, value) { (this.attributes || (this.attributes = {}))[name] = String(value); },
    getAttribute(name) { return this.attributes?.[name] ?? null; },
    removeAttribute(name) { if (this.attributes) delete this.attributes[name]; },
    focus: () => {},
    blur: () => {},
    click: () => {},
    showModal() { this.open = true; },
    close() { this.open = false; },
    closest(selector) {
      return this.matches(selector) ? this : (this.parentNode ? this.parentNode.closest(selector) : null);
    },
    matches(selector) {
      return String(selector)
        .split(',')
        .map(part => part.trim())
        .filter(Boolean)
        .some(part => {
          if (part.startsWith('#')) return this.id === part.slice(1);
          if (/^[a-zA-Z]+$/.test(part)) return this.tagName === part.toUpperCase();
          const m = part.match(/^\[([^=\]]+)(?:=["']?([^"'\]]*)["']?)?\]$/);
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

function buildValidOutline() {
  return {
    coreConflict: '沈砚必须在封城前夺回被调换的军防图',
    protagonistMotivation: '军防图若落入敌手，北关守军将腹背受敌',
    informationGain: '沈砚发现内鬼竟是平日最信任的副将',
    fiveActs: ['回城验匣发现封蜡破损', '副将封锁城门拖延出城', '剑穗旧痕暴露内鬼身份', '雨夜码头展开近身夺图', '夺回真图却引来援兵围追'],
    sceneQuality: '冷雨青石板路与灯笼暖光交错，冷暖对比强化肃杀对峙氛围',
    shots: [
      { index: 0, title: '雨夜回城验匣', scriptContent: '沈砚收剑立于檐下，左手托起密匣翻看封蜡，眉头紧锁。', shotType: 'A', keyBeats: ['沈砚收剑停在檐下', '翻看封蜡发现裂痕'] },
      { index: 1, title: '拔剑指向旧部', scriptContent: '沈砚抬眼望向巷口，右手拔剑三寸抵住门缝，沉声质问副将。', shotType: 'B', keyBeats: ['右手拔剑抵住门缝', '抬眼锁定巷口副将'] },
      { index: 2, title: '雨夜短兵相接', scriptContent: '副将挥刀劈开雨幕，沈砚侧身错步横剑格挡，火星溅湿青石板。', shotType: 'D', keyBeats: ['副将挥刀直劈面门', '沈砚侧步横剑格挡'] },
    ],
  };
}

function createHarness({ libraryResponse, itemsResponse, pipelinePromptLibraryId = 'episode', chatReply }) {
  const storage = new Map();
  const listeners = new Map();
  const requests = [];

  storage.set(STORAGE_KEY, JSON.stringify({
    scriptMode: 'planning',
    scriptOutput: '第一场 夜雨码头。沈砚收剑入檐下，翻开密匣发现封蜡被换，副将带人围拢逼问军防图下落。',
    scriptDraft: '',
    assets: [
      { id: 'asset-1', name: '沈砚', type: 'character', prompt: '黑衣束发剑客，佩青锋长剑', status: 'ready', preview: '' },
      { id: 'asset-2', name: '雨夜码头', type: 'scene', prompt: '冷雨青石板路，灯笼微光', status: 'ready', preview: '' },
    ],
    storyboard: { outline: '', shots: [], review: null },
    models: { video: { provider_id: 'custom-api', model: 'test-chat-model' } },
  }));

  const toastEl = makeNode('div', { id: 'episodeToast' });
  const pipelineContainer = makeNode('div', { id: 'episodePipeline' });
  const stepNav = makeNode('div', { id: 'episodeStepNav' });
  const degradationHost = makeNode('div', { id: 'episodeDegradation' });
  const durationEl = makeNode('select', { dataset: { scriptDuration: '' }, value: '1分钟 (01:00)' });
  const elements = new Map([
    ['#episodeToast', toastEl],
    ['#episodePipeline', pipelineContainer],
    ['#episodeStepNav', stepNav],
    ['#episodeDegradation', degradationHost],
    ['[data-script-duration]', durationEl],
  ]);

  const pipelineState = {
    pipeline_id: PIPELINE_ID,
    project_id: PROJECT_ID,
    title: '第一集 雨夜夺图',
    seed: '雨夜夺图',
    prompt_library_id: pipelinePromptLibraryId,
    prompt_item_ids: {},
    stages: [
      { stage: 'script', status: 'succeeded', version: 1, output_text: '雨夜夺图剧本' },
      { stage: 'assets', status: 'succeeded', version: 1, output_text: '资产设定' },
      // video 置为 running，startStageIfNeeded 直接放行，使测试聚焦前端大纲生成链路本身
      { stage: 'video', status: 'running', version: 1, output_text: '' },
      { stage: 'audio_compose', status: 'queued', version: 1, output_text: '' },
    ],
  };

  const api = async (url, options = {}) => {
    const method = (options.method || 'GET').toUpperCase();
    const body = options.body ? JSON.parse(options.body) : null;
    requests.push({ url, method, body });

    if (url === '/api/prompt-libraries') {
      return typeof libraryResponse === 'function' ? libraryResponse() : libraryResponse;
    }
    if (url === '/api/prompt-libraries/items') {
      return typeof itemsResponse === 'function' ? itemsResponse() : (itemsResponse || { items: [] });
    }
    if (url === '/api/providers') {
      return {
        providers: [{
          id: 'custom-api',
          name: 'Custom API',
          enabled: true,
          primary: true,
          has_key: true,
          chat_models: ['test-chat-model'],
          image_models: [],
          video_models: [],
        }],
      };
    }
    if (url.startsWith('/api/asset-registry/projects')) {
      return { projects: [{ project_id: PROJECT_ID, id: PROJECT_ID, name: '测试剧集项目' }] };
    }
    if (url === `/api/projects/${PROJECT_ID}`) {
      return { project_id: PROJECT_ID, id: PROJECT_ID, name: '测试剧集项目' };
    }
    if (url.startsWith('/api/projects?') || url === '/api/projects') {
      return { projects: [{ project_id: PROJECT_ID, id: PROJECT_ID, name: '测试剧集项目' }] };
    }
    if (url === '/api/asset-auth/identity-binding') {
      return { bound: false };
    }
    if (url.startsWith('/api/episode-pipelines') && method === 'GET') {
      return { pipelines: [pipelineState] };
    }
    if (url === '/api/settings/chat-generation') {
      return { max_output_tokens: 8192, timeout_seconds: 180, revision: 1 };
    }
    if (url === '/api/chat/agent' || url === '/api/chat') {
      const reply = typeof chatReply === 'function' ? chatReply(body) : chatReply;
      return { reply: reply ?? JSON.stringify(buildValidOutline()), provider_id: 'custom-api', model: 'test-chat-model' };
    }
    return {};
  };

  const document = {
    body: makeNode('body'),
    documentElement: makeNode('html'),
    hidden: false,
    activeElement: null,
    querySelector: selector => elements.get(selector) || null,
    getElementById: id => elements.get(`#${id}`) || null,
    querySelectorAll: () => [],
    createElement: tag => makeNode(tag),
    addEventListener(type, fn) {
      if (!listeners.has(type)) listeners.set(type, []);
      listeners.get(type).push(fn);
    },
    removeEventListener: () => {},
    dispatchClick(target) {
      const event = { target, preventDefault: () => {} };
      for (const fn of listeners.get('click') || []) fn(event);
    },
  };

  const windowObj = {
    location: {
      search: `?project_id=${PROJECT_ID}&pipeline_id=${PIPELINE_ID}&step=video`,
      origin: 'http://127.0.0.1:2077',
      href: `http://127.0.0.1:2077/static/embeds/episode-pipeline.html?project_id=${PROJECT_ID}&pipeline_id=${PIPELINE_ID}&step=video`,
    },
    history: { replaceState: () => {} },
    parent: null,
    addEventListener: () => {},
    setTimeout: () => 1,
    clearTimeout: () => {},
    requestAnimationFrame: fn => { fn(); return 1; },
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
      getItem: key => (storage.has(key) ? storage.get(key) : null),
      setItem: (key, value) => { storage.set(key, String(value)); },
      removeItem: key => { storage.delete(key); },
    },
    Workspace: {
      api,
      escapeHtml: value => String(value ?? '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;'),
      dateTime: () => '2026-12-23 23:00',
    },
    URL,
    URLSearchParams,
    AbortController,
    CustomEvent: class CustomEvent { constructor(type, init) { this.type = type; this.detail = init?.detail; } },
    CSS: { escape: s => String(s) },
    console: { log: () => {}, warn: () => {}, error: () => {} },
    crypto: globalThis.crypto,
    setTimeout: () => 1,
    clearTimeout: () => {},
    requestAnimationFrame: fn => { fn(); return 1; },
  };

  vm.runInNewContext(INSTRUMENTED_SRC, sandbox, { filename: 'episode-pipeline.js' });

  return {
    document,
    toastEl,
    pipelineContainer,
    requests,
    storage,
    hooks: windowObj.__qin776Hooks,
    pipelineState,
    clickOutlineGenerate() {
      document.dispatchClick(makeNode('button', { dataset: { outlineGenerate: '' } }));
    },
    savedWorkspace() {
      return JSON.parse(storage.get(STORAGE_KEY) || '{}');
    },
  };
}

test('AC1: 真实后端库契约（library_id、无 items）合并 /items 后经 active_library_id 回退注入自定义 system_prompt 并成功生成大纲', async () => {
  const h = createHarness({
    pipelinePromptLibraryId: 'episode',
    libraryResponse: {
      library: {
        version: 2,
        active_library_id: 'plib_custom',
        libraries: [
          { library_id: 'plib_other', name: '其他提示词库', categories: [] },
          { library_id: 'plib_custom', name: '我的剧集提示词库', categories: [] },
        ],
      },
    },
    itemsResponse: {
      items: [
        {
          item_id: 'pitem_0007',
          library_id: 'plib_custom',
          category_id: 'pcat_1',
          name: 'episode_prompt_segment_planning',
          tags: [],
          version: 1,
          positive: '自定义分镜导演提示词：以冷峻武侠视角规划五幕与镜头',
          negative: '严禁从1开始编号',
        },
        {
          item_id: 'pitem_0008',
          library_id: 'plib_other',
          category_id: 'pcat_1',
          name: '其他库的同名标签条目',
          tags: ['episode_prompt_segment_planning'],
          version: 1,
          positive: '其他库tag模板不应抢在active库之前',
          negative: '',
        },
      ],
      revision: 5,
    },
  });
  await flush();

  assert.ok(h.requests.some(r => r.url === '/api/prompt-libraries/items'), '库对象未内嵌 items 时必须补拉 /items');
  h.clickOutlineGenerate();
  await flush(24);

  assert.doesNotMatch(h.toastEl.className, /error/, `不应报错，实际 toast=${h.toastEl.textContent}`);
  assert.match(h.toastEl.textContent, /分镜规划导演 agent 已生成符合模板的大纲/);

  const agentCalls = h.requests.filter(r => r.url === '/api/chat/agent');
  assert.equal(agentCalls.length, 1);
  const { system_prompt: systemPrompt, message } = agentCalls[0].body;
  assert.ok(systemPrompt.trim().length > 0, 'system_prompt 必须非空');
  assert.match(systemPrompt, /自定义分镜导演提示词：以冷峻武侠视角规划五幕与镜头/);
  assert.match(systemPrompt, /负面约束：严禁从1开始编号/);
  assert.doesNotMatch(systemPrompt, /其他库tag模板/);

  // user 指令明确 index 从 0 开始连续整数，且不再幻觉引用模型看不到的库文档
  assert.match(message, /从 0 开始连续递增/);
  assert.match(message, /严禁从 1 开始编号/);
  assert.doesNotMatch(message, /当前剧集提示词库中的 episode_prompt_segment_planning 文档/);

  const saved = h.savedWorkspace();
  const outline = JSON.parse(saved.storyboard.outline);
  assert.equal(outline.shots.length, 3);
  assert.deepEqual(outline.shots.map(s => s.index), [0, 1, 2]);
  assert.ok(h.pipelineContainer.innerHTML.includes('我的剧集提示词库'), '提示词链路应显示匹配到的库名称而非 undefined');
});

test('AC1: 支持 item_id 精确匹配与 tags 业务键匹配，且 pipeline.prompt_library_id 指定库优先于 active 库', async () => {
  const h = createHarness({
    pipelinePromptLibraryId: 'plib_pinned',
    libraryResponse: {
      library: {
        active_library_id: 'plib_active',
        libraries: [
          { library_id: 'plib_active', name: '全局活跃库' },
          { library_id: 'plib_pinned', name: '项目绑定库' },
        ],
      },
    },
    itemsResponse: {
      items: [
        { item_id: 'pitem_active', library_id: 'plib_active', name: 'episode_prompt_segment_planning', tags: [], positive: '活跃库正文', negative: '' },
        { item_id: 'pitem_pinned', library_id: 'plib_pinned', name: '项目专属分镜导演', tags: ['episode_prompt_segment_planning'], positive: '绑定库tag条目正文', negative: '' },
      ],
    },
  });
  await flush();

  assert.equal(typeof h.hooks?.promptDocument, 'function');
  const pinned = h.hooks.promptDocument(h.pipelineState, 'episode_prompt_segment_planning');
  assert.equal(pinned.source, 'library');
  assert.equal(pinned.positive, '绑定库tag条目正文', '项目绑定库应优先于 active_library_id 库');

  const byItemId = h.hooks.promptDocument(h.pipelineState, 'pitem_active');
  assert.equal(byItemId.positive, '活跃库正文', '支持按后端 item_id 精确匹配条目');

  const byName = h.hooks.promptDocument(h.pipelineState, '项目专属分镜导演');
  assert.equal(byName.positive, '绑定库tag条目正文', '支持按条目 name 匹配条目');
});

test('AC2: 生产空库列表时注入非空内置兜底模板（含完整 index=0 契约与负面清单），大纲成功落盘', async () => {
  const h = createHarness({
    libraryResponse: { library: { version: 1, active_library_id: null, libraries: [] } },
  });
  await flush();

  assert.equal(h.requests.some(r => r.url === '/api/prompt-libraries/items'), false, '库目录为空时无需请求 /items');
  assert.match(h.pipelineContainer.innerHTML, /内置默认提示词库/);

  h.clickOutlineGenerate();
  await flush(24);

  assert.doesNotMatch(h.toastEl.className, /error/, `空库走内置兜底不应报错，实际 toast=${h.toastEl.textContent}`);
  const agentCalls = h.requests.filter(r => r.url === '/api/chat/agent');
  assert.equal(agentCalls.length, 1);
  const { system_prompt: systemPrompt, message } = agentCalls[0].body;
  assert.ok(systemPrompt.trim().length > 100, '内置兜底 system_prompt 必须为充分非空的规范文本');
  assert.match(systemPrompt, /分镜规划导演/);
  assert.match(systemPrompt, /index 必须是 JSON 整数数字/);
  assert.match(systemPrompt, /"index":\s*0/);
  assert.match(systemPrompt, /负面约束：/);
  assert.doesNotMatch(systemPrompt, /当前剧集提示词库中的/);
  assert.match(message, /index 必须是整数数字且从 0 开始连续递增/);
  assert.ok(JSON.parse(h.savedWorkspace().storyboard.outline).shots.length === 3);
});

test('AC2/AC3: 条目 positive 空白时回退内置模板；11 个内置模板 key 全部非空完备', async () => {
  const h = createHarness({
    libraryResponse: {
      library: {
        active_library_id: null,
        libraries: [{ library_id: 'plib_1', name: '草稿提示词库' }],
      },
    },
    itemsResponse: {
      items: [{ item_id: 'pitem_blank', library_id: 'plib_1', name: 'episode_prompt_segment_planning', positive: '   ', negative: '' }],
    },
  });
  await flush();

  h.clickOutlineGenerate();
  await flush(24);
  assert.doesNotMatch(h.toastEl.className, /error/);
  const call = h.requests.find(r => r.url === '/api/chat/agent');
  assert.match(call.body.system_prompt, /分镜规划导演/);
  assert.ok(h.pipelineContainer.innerHTML.includes('内置默认'));

  for (const key of ALL_PROMPT_KEYS) {
    const doc = h.hooks.promptDocument(h.pipelineState, key);
    assert.equal(doc.source, 'builtin', `${key} 应回退到内置模板`);
    assert.ok(doc.positive.trim().length >= 30, `${key} 内置 positive 应非空且完整`);
    assert.ok(doc.negative.trim().length >= 10, `${key} 内置 negative 负面清单应非空`);
    assert.match(doc.name, /内置默认/);
  }
});

test('AC3: episode_prompt_segment_planning 内置模板的字段结构示例能通过前端严格大纲校验器', async () => {
  const h = createHarness({
    libraryResponse: { library: { libraries: [] } },
  });
  await flush();
  const doc = h.hooks.promptDocument(h.pipelineState, 'episode_prompt_segment_planning');
  const exampleLine = doc.positive.split('\n').find(line => line.startsWith('{"coreConflict"'));
  assert.ok(exampleLine, '内置模板必须附带可解析的 JSON 字段结构示例');
  const example = JSON.parse(exampleLine);
  assert.deepEqual(example.shots.map(s => s.index), [0, 1]);
  const normalized = h.hooks.normalizeStoryboardOutline(exampleLine);
  assert.equal(normalized.shots[0].index, 0);
  assert.equal(normalized.shots[1].index, 1);
  assert.equal(normalized.fiveActs.length, 5);
});

test('AC4: 内嵌 items 的既有契约不额外请求 /items，保持 item.id 精确匹配与非空 positive 优先级', async () => {
  const h = createHarness({
    libraryResponse: {
      libraries: [{
        id: 'episode',
        name: '系统剧集提示词库',
        items: [
          { id: 'episode_prompt_segment_planning', name: '库内自定义分镜模板', positive: '旧契约自定义 positive 正文', negative: '旧契约负面清单' },
          { id: 'episode_prompt_segment_planning', name: '同名重复条目不应优先', positive: '重复条目正文', negative: '' },
        ],
      }],
    },
  });
  await flush();

  assert.equal(h.requests.some(r => r.url === '/api/prompt-libraries/items'), false, '自带 items 数组时不得额外请求 /items');

  h.clickOutlineGenerate();
  await flush(24);

  assert.doesNotMatch(h.toastEl.className, /error/, `旧契约下也应成功，toast=${h.toastEl.textContent}`);
  const call = h.requests.find(r => r.url === '/api/chat/agent');
  assert.match(call.body.system_prompt, /旧契约自定义 positive 正文/);
  assert.match(call.body.system_prompt, /负面约束：旧契约负面清单/);
  assert.doesNotMatch(call.body.system_prompt, /内置默认/);
});
