/**
 * Copyright 2026 qinxuedong (Gods-Workbench Authors)
 * SPDX-License-Identifier: FSL-1.1-Apache-2.0
 */

import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';

const REPO_ROOT = path.resolve(import.meta.dirname, '..', '..');

function readText(relPath) {
  return fs.readFileSync(path.join(REPO_ROOT, relPath), 'utf8');
}

function createFakeElement(tag = 'div', id = '') {
  const attrs = new Map();
  const classes = new Set();
  const listeners = new Map();
  const el = {
    tagName: tag.toUpperCase(),
    id,
    value: '',
    textContent: '',
    innerHTML: '',
    hidden: false,
    disabled: false,
    checked: false,
    focused: false,
    style: {},
    dataset: {},
    children: [],
    parentElement: null,
    classList: {
      add(...names) { names.forEach(n => classes.add(n)); },
      remove(...names) { names.forEach(n => classes.delete(n)); },
      toggle(name, force) {
        if (force === undefined) {
          if (classes.has(name)) classes.delete(name);
          else classes.add(name);
        } else if (force) {
          classes.add(name);
        } else {
          classes.delete(name);
        }
      },
      contains(name) { return classes.has(name); }
    },
    setAttribute(k, v) {
      attrs.set(k, String(v));
      if (k.startsWith('data-')) {
        const camel = k.slice(5).replace(/-([a-z])/g, (_, c) => c.toUpperCase());
        el.dataset[camel] = String(v);
      }
    },
    getAttribute(k) { return attrs.has(k) ? attrs.get(k) : null; },
    removeAttribute(k) { attrs.delete(k); },
    hasAttribute(k) { return attrs.has(k); },
    addEventListener(type, fn) {
      if (!listeners.has(type)) listeners.set(type, new Set());
      listeners.get(type).add(fn);
    },
    removeEventListener(type, fn) {
      listeners.get(type)?.delete(fn);
    },
    dispatchEvent(ev) {
      const set = listeners.get(ev.type);
      if (set) {
        for (const fn of [...set]) fn(ev);
      }
    },
    focus() { el.focused = true; },
    appendChild(child) {
      child.parentElement = el;
      el.children.push(child);
      return child;
    },
    insertBefore(child, ref) {
      child.parentElement = el;
      const idx = ref ? el.children.indexOf(ref) : -1;
      if (idx >= 0) el.children.splice(idx, 0, child);
      else el.children.push(child);
      return child;
    },
    replaceChildren(...nodes) {
      el.children.length = 0;
      for (const node of nodes) {
        if (node && typeof node === 'object') {
          node.parentElement = el;
          el.children.push(node);
        }
      }
    },
    querySelector(selector) {
      return el.querySelectorAll(selector)[0] || null;
    },
    querySelectorAll(selector) {
      const results = [];
      const attrMatch = selector.match(/^\[([^=\]]+)="([^"]+)"\]$/);
      const visit = node => {
        for (const child of node.children || []) {
          if (attrMatch && child.getAttribute(attrMatch[1]) === attrMatch[2]) {
            results.push(child);
          }
          visit(child);
        }
      };
      visit(el);
      return results;
    }
  };
  return el;
}

function createProductionHarness({ search = '?project_id=proj-1&pipeline_id=pipe-1', fetchImpl }) {
  const byId = new Map();
  const docListeners = new Map();

  const register = (tag, id, init = {}) => {
    const el = createFakeElement(tag, id);
    Object.assign(el, init);
    byId.set(id, el);
    return el;
  };

  // Core production & S1-S6 DOM
  register('span', 'currentProjectDisplayTitle');
  register('div', 'productionReviewPanel');
  register('div', 'sceneCatalogList');
  register('div', 'catalogEpisodePills');
  register('span', 'catalogEpisodeTag');
  register('div', 'shotTrackList');
  register('span', 'timelinePlaybackStatus');
  register('span', 'currentShotTitle');
  register('textarea', 'shotPromptInput');

  const rail = register('div', 'productionStageRail');
  for (const code of ['S1', 'S2', 'S3', 'S4', 'S5', 'S6']) {
    const btn = createFakeElement('button', `stageBtn_${code}`);
    btn.setAttribute('data-production-stage', code);
    const ver = createFakeElement('span');
    ver.setAttribute('data-stage-ver', code);
    const st = createFakeElement('span');
    st.setAttribute('data-stage-status', code);
    btn.appendChild(ver);
    btn.appendChild(st);
    rail.appendChild(btn);
  }

  register('h3', 'stageEditorTitle');
  register('span', 'stageVersionBadge');
  register('span', 'stageStatusBadge');
  register('span', 'stageStaleBadge', { hidden: true });
  register('input', 'stageEditSummary');
  register('button', 'stageSaveBtn');
  register('button', 'stageExportBtn');
  register('span', 'stageSaveStatus');
  register('textarea', 'stageContentEditor');
  register('div', 'stagePendingDraftsPanel', { hidden: true });
  register('div', 'stagePendingDraftsList');
  register('div', 'stageS3AssetsPanel', { hidden: true });
  register('div', 'stageS3AssetsList');
  register('span', 'stageS3AssetCount');

  register('span', 'orchStatusReadout');
  register('button', 'orchCopilotBtn');
  register('button', 'orchStageAutoBtn');
  register('button', 'orchCrossStageToggleBtn');
  register('button', 'orchCrossStageRunBtn');
  register('button', 'orchPauseBtn');
  register('button', 'orchResumeBtn');
  register('button', 'orchCancelBtn');
  register('div', 'orchCrossStagePanel', { hidden: true });
  register('select', 'orchStartStage', { value: 'S1' });
  register('select', 'orchEndStage', { value: 'S4' });
  register('input', 'orchMaxModelCalls', { value: '12' });

  const stopGates = ['S2', 'S4'].map(val => {
    const cb = createFakeElement('input');
    cb.value = val;
    cb.checked = true;
    return cb;
  });

  const conflictModal = register('div', 'stageConflictModal', { hidden: true });
  register('div', 'stageConflictDialog');
  register('button', 'stageConflictCloseBtn');
  register('pre', 'conflictLocalDraft');
  register('span', 'conflictServerVersion');
  register('pre', 'conflictServerContent');
  register('button', 'conflictKeepDraftBtn');
  register('button', 'conflictAcceptServerBtn');
  register('button', 'conflictForceResaveBtn');

  const storage = new Map();
  let currentHref = `http://localhost/production.html${search}`;
  const activeFocus = { value: byId.get('stageSaveBtn') };

  const document = {
    readyState: 'complete',
    get activeElement() { return activeFocus.value; },
    getElementById: id => byId.get(id) || null,
    querySelector: sel => {
      if (sel === 'input[name="orchStopGate"]:checked') return stopGates[0] || null;
      return null;
    },
    querySelectorAll: sel => {
      if (sel === 'input[name="orchStopGate"]:checked') return stopGates.filter(c => c.checked);
      return [];
    },
    addEventListener(type, fn) {
      if (!docListeners.has(type)) docListeners.set(type, new Set());
      docListeners.get(type).add(fn);
    },
    removeEventListener(type, fn) {
      docListeners.get(type)?.delete(fn);
    },
    dispatchEvent(ev) {
      const set = docListeners.get(ev.type);
      if (set) {
        for (const fn of [...set]) fn(ev);
      }
    }
  };

  const registeredProviders = [];
  const window = {
    document,
    location: {
      get href() { return currentHref; },
      get search() { return new URL(currentHref).search; },
      origin: 'http://localhost'
    },
    history: {
      replaceState(_s, _t, nextUrl) {
        currentHref = new URL(String(nextUrl), 'http://localhost').toString();
      }
    },
    localStorage: {
      getItem: k => (storage.has(k) ? storage.get(k) : null),
      setItem: (k, v) => storage.set(k, String(v)),
      removeItem: k => storage.delete(k)
    },
    fetch: fetchImpl,
    alert() {},
    setTimeout,
    clearTimeout,
    URL,
    URLSearchParams,
    AbortController,
    GWContextProvider: {
      register(key, fn) { registeredProviders.push({ key, fn }); }
    }
  };

  const context = vm.createContext({
    window,
    document,
    localStorage: window.localStorage,
    location: window.location,
    fetch: fetchImpl,
    URL,
    URLSearchParams,
    AbortController,
    console,
    setTimeout,
    clearTimeout
  });

  vm.runInContext(readText('web/js/modules/episode-pipeline.js'), context, { filename: 'episode-pipeline.js' });
  vm.runInContext(readText('web/js/controllers/production-controller.js'), context, { filename: 'production-controller.js' });

  return {
    window,
    document,
    byId,
    conflictModal,
    registeredProviders,
    getHref: () => currentHref
  };
}

function makeSamplePipeline(overrides = {}) {
  return {
    pipeline_id: 'pipe-1',
    project_id: 'proj-1',
    version: 3,
    backbone_stages: [
      {
        stage_code: 'S1',
        stage_key: 'planning_outline',
        label: '策划大纲',
        status: 'completed',
        version: 2,
        current_content: { text: '第一集策划大纲 v2' },
        pending_drafts: [
          { draft_id: 'draft-s1-1', source: 'copilot', content: { text: 'Copilot 优化大纲建议' } }
        ],
        stale: false
      },
      {
        stage_code: 'S2',
        stage_key: 'script_review',
        label: '剧本审校',
        status: 'draft',
        version: 1,
        current_content: { text: '第一集剧本初稿' },
        pending_drafts: [],
        stale: true,
        stale_source_stage: 'S1',
        stale_source_version: 2
      },
      {
        stage_code: 'S3',
        stage_key: 'asset_styling',
        label: '资产定妆',
        status: 'draft',
        version: 1,
        current_content: {
          text: 'S3 定妆说明',
          assets: [
            { asset_id: 'char-01', name: '林疏（主角定妆）', kind: '角色', status: 'locked', version: 2 }
          ]
        },
        pending_drafts: [],
        stale: false
      },
      { stage_code: 'S4', stage_key: 'storyboard_design', label: '分镜设计', status: 'not_started', version: 1, current_content: {} },
      { stage_code: 'S5', stage_key: 'preview_i2v', label: '样片与 I2V', status: 'not_started', version: 1, current_content: {} },
      { stage_code: 'S6', stage_key: 'timeline_master', label: '时间线与母带', status: 'not_started', version: 1, current_content: {} }
    ],
    orchestration: {
      status: 'idle',
      mode: '',
      current_stage: 'S1',
      model_calls_used: 0,
      max_model_calls: 12
    },
    production_context: { episodes: [] },
    ...overrides
  };
}

test('AC1/AC2/AC3 静态契约：production.html S1～S6、agents.html 指挥舱收敛与 workshop.html 兼容导流', () => {
  const productionHtml = readText('web/pages/production.html');
  for (const code of ['S1', 'S2', 'S3', 'S4', 'S5', 'S6']) {
    assert.match(productionHtml, new RegExp(`data-production-stage="${code}"`), `production.html 缺少 ${code} 导轨按钮`);
  }
  assert.match(productionHtml, /id="stageConflictModal"[^>]*role="dialog"[^>]*aria-modal="true"/);
  assert.match(productionHtml, /id="orchStartStage"[^>]*data-gw-select/);
  assert.match(productionHtml, /id="orchEndStage"[^>]*data-gw-select/);
  assert.match(productionHtml, /\/static\/js\/modules\/episode-pipeline\.js/);

  const agentsHtml = readText('web/pages/agents.html');
  assert.doesNotMatch(agentsHtml, /id="agentTaskForm"/, 'agents.html 应移除重复的 6 阶段创建表单 #agentTaskForm');
  assert.match(agentsHtml, /id="agentsMain"[^>]*grid-cols-12/);
  assert.match(agentsHtml, /id="agentSkillRoutingPanel"/);
  assert.match(agentsHtml, /id="agentCockpitQueueHost"/);
  assert.match(agentsHtml, /id="agentCockpitCostSummary"/);
  assert.match(agentsHtml, /id="agentOpenProductionBtn"/);
  assert.match(agentsHtml, /id="agentProviderSelect"[^>]*data-gw-select/);
  assert.match(agentsHtml, /id="agentModelSelect"[^>]*data-gw-select/);

  const workshopHtml = readText('web/pages/workshop.html');
  assert.match(workshopHtml, /id="workshopCompatBanner"[^>]*data-gw-compat-banner="production"/);
  assert.match(workshopHtml, /id="workshopGoProductionBtn"/);
  assert.match(workshopHtml, /production\.html/);
});

test('AC1 真执行：冷启动 URL 恢复、S3 仅读后端真源、CAS 保存与防重入、409 冲突对比保留草稿', async () => {
  const calls = [];
  let stageSavePendingResolve = null;
  let saveCallCount = 0;

  const pipeline = makeSamplePipeline();
  const fetchImpl = async (url, options = {}) => {
    calls.push({ url, method: options.method || 'GET', body: options.body ? JSON.parse(options.body) : null });
    if (url.startsWith('/api/projects/')) {
      return { ok: true, status: 200, json: async () => ({ project: { project_id: 'proj-1', name: '神谕之地' } }) };
    }
    if (url.startsWith('/api/episode-pipelines?')) {
      return { ok: true, status: 200, json: async () => ({ pipelines: [pipeline] }) };
    }
    if (url.includes('/timeline-manifest')) {
      return { ok: true, status: 200, json: async () => ({ manifest: { tracks: [] } }) };
    }
    if (url === '/api/episode-pipelines/pipe-1/stages/S3' && options.method === 'PUT') {
      saveCallCount += 1;
      if (saveCallCount === 1) {
        return await new Promise(resolve => {
          stageSavePendingResolve = () => resolve({
            ok: true,
            status: 200,
            json: async () => ({
              stage: {
                ...pipeline.backbone_stages[2],
                version: 2,
                current_content: { text: '手改后的 S3 定妆说明', assets: [] }
              }
            })
          });
        });
      }
      // 第二次保存模拟 409 VERSION_CONFLICT
      return {
        ok: false,
        status: 409,
        json: async () => ({
          detail: {
            code: 'VERSION_CONFLICT',
            message: 'expected_version mismatch',
            current_version: 5,
            current_stage: {
              stage_code: 'S3',
              version: 5,
              status: 'draft',
              current_content: { text: '服务端并行更新的 v5 内容' }
            }
          }
        })
      };
    }
    if (url === '/api/episode-pipelines/pipe-1/stages/S1/drafts/draft-s1-1/adopt' && options.method === 'POST') {
      return {
        ok: true,
        status: 200,
        json: async () => ({
          stage: {
            ...pipeline.backbone_stages[0],
            version: 3,
            current_content: { text: 'Copilot 优化大纲建议' },
            pending_drafts: []
          }
        })
      };
    }
    return { ok: true, status: 200, json: async () => ({ pipeline }) };
  };

  const harness = createProductionHarness({
    search: '?project_id=proj-1&pipeline_id=pipe-1&stage=S3',
    fetchImpl
  });

  // 等待 init() 的异步微任务落定
  await new Promise(r => setTimeout(r, 20));

  const api = harness.window.WorkbenchProduction;
  assert.equal(api.getState().activeStageCode, 'S3', '冷启动 URL ?stage=S3 应恢复到 S3 阶段');
  assert.equal(harness.byId.get('stageS3AssetsPanel').hidden, false, 'S3 阶段应展示后端定妆资产面板');
  assert.match(harness.byId.get('stageS3AssetsList').innerHTML, /林疏（主角定妆）/);
  assert.equal(harness.byId.get('stageContentEditor').value, 'S3 定妆说明');

  // 触发保存并验证慢响应期间二次点击被防重入拦截
  harness.byId.get('stageContentEditor').value = '手改后的 S3 定妆说明';
  const p1 = api.saveCurrentStage();
  const p2 = api.saveCurrentStage();
  assert.equal(await p2, null, '保存进行中重复点击必须被防重入拦截');
  assert.equal(saveCallCount, 1, '重复点击不应发出第二条 PUT 请求');
  stageSavePendingResolve();
  await p1;

  assert.equal(api.getState().backboneStages.find(s => s.stage_code === 'S3').version, 2, '200 保存后版本号应同步为 v2');
  // 后端返回 assets: [] 时不得回落 localStorage 假数据
  assert.match(harness.byId.get('stageS3AssetsList').innerHTML, /暂无已登记定妆资产/);

  // 模拟 409 VERSION_CONFLICT：保留本地草稿 + 弹出 GW-UI-FW-01 对比浮窗
  harness.byId.get('stageContentEditor').value = '用户未丢失的本地草稿 v2-edit';
  await api.saveCurrentStage();
  assert.equal(harness.conflictModal.hidden, false, '409 冲突时应弹出 #stageConflictModal');
  assert.equal(harness.byId.get('stageContentEditor').value, '用户未丢失的本地草稿 v2-edit', '409 冲突不得清空本地输入');
  assert.equal(harness.byId.get('conflictLocalDraft').textContent, '用户未丢失的本地草稿 v2-edit');
  assert.equal(harness.byId.get('conflictServerVersion').textContent, 'v5');
  assert.equal(harness.byId.get('conflictServerContent').textContent, '服务端并行更新的 v5 内容');

  // Escape 关闭浮窗并返还焦点
  harness.document.dispatchEvent({ type: 'keydown', key: 'Escape', preventDefault() {} });
  assert.equal(harness.conflictModal.hidden, true, 'Escape 应关闭冲突对比弹窗');

  // 切回 S1 并显式采纳 Copilot 草稿
  await api.selectStage('S1', { skipFetch: true });
  assert.equal(harness.byId.get('stagePendingDraftsPanel').hidden, false);
  await api.adoptStageDraft('draft-s1-1');
  assert.equal(harness.byId.get('stageContentEditor').value, 'Copilot 优化大纲建议');
  assert.equal(harness.byId.get('stagePendingDraftsPanel').hidden, true);
});

test('AC1 异步竞态与托管闭环：阶段切换乱序丢弃 + 跨阶段托管 → 暂停 → 手改保存 → CAS 续跑 → 终止', async () => {
  const requests = [];
  let resolveSlowS2 = null;
  let pipeline = makeSamplePipeline();

  const fetchImpl = async (url, options = {}) => {
    const body = options.body ? JSON.parse(options.body) : null;
    requests.push({ url, method: options.method || 'GET', body });

    if (url.startsWith('/api/projects/')) {
      return { ok: true, status: 200, json: async () => ({ project: { project_id: 'proj-1', name: '神谕之地' } }) };
    }
    if (url.startsWith('/api/episode-pipelines?')) {
      return { ok: true, status: 200, json: async () => ({ pipelines: [pipeline] }) };
    }
    if (url.includes('/timeline-manifest')) {
      return { ok: true, status: 200, json: async () => ({ manifest: { tracks: [] } }) };
    }
    if (url === '/api/episode-pipelines/pipe-1' && (options.method || 'GET') === 'GET') {
      const getCount = requests.filter(r => r.url === '/api/episode-pipelines/pipe-1' && r.method === 'GET').length;
      if (getCount === 1) {
        // 慢响应（第一次切 S2）
        return await new Promise((resolve, reject) => {
          options.signal?.addEventListener?.('abort', () => {
            const err = new Error('Aborted');
            err.name = 'AbortError';
            reject(err);
          });
          resolveSlowS2 = () => resolve({
            ok: true,
            status: 200,
            json: async () => ({ pipeline: makeSamplePipeline({ version: 1 }) })
          });
        });
      }
      // 快响应（第二次切 S4）
      return {
        ok: true,
        status: 200,
        json: async () => ({
          pipeline: makeSamplePipeline({
            backbone_stages: pipeline.backbone_stages.map(s => (
              s.stage_code === 'S4' ? { ...s, version: 4, current_content: { text: 'S4 最新分镜稿' } } : s
            ))
          })
        })
      };
    }
    if (url === '/api/episode-pipelines/pipe-1/orchestration/run') {
      pipeline = {
        ...pipeline,
        orchestration: { status: 'running', mode: body.mode, current_stage: body.start_stage, max_model_calls: body.max_model_calls, model_calls_used: 1 }
      };
      return { ok: true, status: 202, json: async () => ({ orchestration: pipeline.orchestration, pipeline }) };
    }
    if (url === '/api/episode-pipelines/pipe-1/orchestration/pause') {
      pipeline = { ...pipeline, orchestration: { ...pipeline.orchestration, status: 'paused', current_stage: 'S2' } };
      return { ok: true, status: 200, json: async () => ({ orchestration: pipeline.orchestration, pipeline }) };
    }
    if (url === '/api/episode-pipelines/pipe-1/stages/S2' && options.method === 'PUT') {
      pipeline = {
        ...pipeline,
        backbone_stages: pipeline.backbone_stages.map(s => (
          s.stage_code === 'S2' ? { ...s, version: 2, current_content: body.content } : s
        ))
      };
      return { ok: true, status: 200, json: async () => ({ stage: pipeline.backbone_stages[1], pipeline }) };
    }
    if (url === '/api/episode-pipelines/pipe-1/orchestration/resume') {
      pipeline = { ...pipeline, orchestration: { ...pipeline.orchestration, status: 'running', current_stage: body.target_stage } };
      return { ok: true, status: 200, json: async () => ({ orchestration: pipeline.orchestration, pipeline }) };
    }
    if (url === '/api/episode-pipelines/pipe-1/orchestration/cancel') {
      pipeline = { ...pipeline, orchestration: { ...pipeline.orchestration, status: 'cancelled' } };
      return { ok: true, status: 200, json: async () => ({ orchestration: pipeline.orchestration, pipeline }) };
    }
    return { ok: true, status: 200, json: async () => ({ pipeline }) };
  };

  const harness = createProductionHarness({ search: '?project_id=proj-1&pipeline_id=pipe-1', fetchImpl });
  await new Promise(r => setTimeout(r, 20));

  const api = harness.window.WorkbenchProduction;

  // 1. 乱序竞态：先点 S2（慢），马上切 S4（快），慢 S2 晚到不得覆盖 S4
  const pS2 = api.selectStage('S2');
  const pS4 = api.selectStage('S4');
  await pS4;
  if (resolveSlowS2) resolveSlowS2();
  await pS2;

  assert.equal(api.getState().activeStageCode, 'S4', '晚到的 S2 响应不得覆盖当前 S4 阶段');
  assert.equal(harness.byId.get('stageContentEditor').value, 'S4 最新分镜稿');

  // 2. 跨阶段托管 -> 暂停 -> 切 S2 手改保存 -> 从当前版本继续（带 expected_version=2） -> 终止
  await api.startOrchestration('cross_stage_auto');
  const runReq = requests.find(r => r.url.endsWith('/orchestration/run'));
  assert.equal(runReq.body.from_stage, 'S1');
  assert.equal(runReq.body.to_stage, 'S4');
  assert.deepEqual(runReq.body.stage_range, ['S1', 'S2', 'S3', 'S4']);
  assert.deepEqual(runReq.body.stop_gates, ['S2', 'S4']);
  assert.equal(runReq.body.max_model_calls, 12);
  assert.equal(harness.byId.get('orchPauseBtn').disabled, false, '运行中应启用暂停按钮');

  await api.pauseOrchestration();
  assert.equal(harness.byId.get('orchResumeBtn').disabled, false, '暂停后应启用从当前版本继续按钮');

  await api.selectStage('S2', { skipFetch: true });
  harness.byId.get('stageContentEditor').value = '暂停期间人工修订的 S2 剧本';
  await api.saveCurrentStage();

  await api.resumeOrchestration();
  const resumeReq = requests.find(r => r.url.endsWith('/orchestration/resume'));
  assert.equal(resumeReq.body.target_stage, 'S2');
  assert.equal(resumeReq.body.expected_version, 2, '续跑必须携带手改保存后的最新 expected_version');

  await api.cancelOrchestration();
  assert.equal(api.getState().orchestration.status, 'cancelled');
});

test('AC1 返修回归（P1-1）：S3 发起单阶段托管与 Copilot 必须发送后端可识别的 target_stage 且停靠门准确落点 S3', async () => {
  const runPayloads = [];
  const pipeline = makeSamplePipeline();

  // 严格镜像 gw/episode_pipeline/service.py:_resolve_stage_range 语义（仅读取 target_stage / stage_code / from_stage，缺省回落 S1）
  const resolveBackendStageRange = (mode, payload) => {
    if (mode === 'copilot' || mode === 'stage_auto') {
      return [payload.target_stage || payload.stage_code || payload.from_stage || 'S1'];
    }
    if (Array.isArray(payload.stage_range) && payload.stage_range.length) {
      return [...new Set(payload.stage_range)];
    }
    return ['S1', 'S2', 'S3', 'S4'];
  };

  const fetchImpl = async (url, options = {}) => {
    const body = options.body ? JSON.parse(options.body) : null;
    if (url.startsWith('/api/projects/')) {
      return { ok: true, status: 200, json: async () => ({ project: { project_id: 'proj-1', name: '神谕之地' } }) };
    }
    if (url.startsWith('/api/episode-pipelines?')) {
      return { ok: true, status: 200, json: async () => ({ pipelines: [pipeline] }) };
    }
    if (url.includes('/timeline-manifest')) {
      return { ok: true, status: 200, json: async () => ({ manifest: { tracks: [] } }) };
    }
    if (url === '/api/episode-pipelines/pipe-1/orchestration/run') {
      const stageRange = resolveBackendStageRange(body.mode, body);
      const stopGates = Array.isArray(body.stop_gates)
        ? body.stop_gates
        : (body.mode === 'stage_auto' ? [stageRange[0]] : []);
      runPayloads.push({ body, stageRange, stopGates });
      return {
        ok: true,
        status: 202,
        json: async () => ({
          pipeline_id: 'pipe-1',
          mode: body.mode,
          stage_range: stageRange,
          stop_gates: stopGates,
          status: 'running'
        })
      };
    }
    return { ok: true, status: 200, json: async () => ({ pipeline }) };
  };

  const harness = createProductionHarness({ search: '?project_id=proj-1&pipeline_id=pipe-1&stage=S3', fetchImpl });
  await new Promise(r => setTimeout(r, 20));
  const api = harness.window.WorkbenchProduction;
  assert.equal(api.getState().activeStageCode, 'S3');

  await api.startOrchestration('stage_auto');
  assert.equal(runPayloads[0].body.target_stage, 'S3', 'stage_auto 必须发送 target_stage=S3');
  assert.deepEqual(runPayloads[0].stageRange, ['S3'], '后端解析 stage_range 必须为 ["S3"] 而非回落 S1');
  assert.deepEqual(runPayloads[0].stopGates, ['S3'], 'stage_auto 停靠门必须落在 S3');

  await api.startOrchestration('copilot');
  assert.equal(runPayloads[1].body.target_stage, 'S3', 'copilot 必须发送 target_stage=S3');
  assert.deepEqual(runPayloads[1].stageRange, ['S3'], 'copilot 后端解析 stage_range 必须为 ["S3"]');
  assert.deepEqual(runPayloads[1].stopGates, []);
});

test('AC1 返修回归（P1-2）：保存与采纳草稿在途切阶段后输入 S2 草稿，旧响应不得覆盖 S2 编辑器或清零 dirty，且分阶段草稿不静默丢失', async () => {
  let resolveSlowSaveS1 = null;
  let resolveSlowAdoptS1 = null;
  const pipeline = makeSamplePipeline();

  const fetchImpl = async (url, options = {}) => {
    if (url.startsWith('/api/projects/')) {
      return { ok: true, status: 200, json: async () => ({ project: { project_id: 'proj-1', name: '神谕之地' } }) };
    }
    if (url.startsWith('/api/episode-pipelines?')) {
      return { ok: true, status: 200, json: async () => ({ pipelines: [pipeline] }) };
    }
    if (url.includes('/timeline-manifest')) {
      return { ok: true, status: 200, json: async () => ({ manifest: { tracks: [] } }) };
    }
    if (url === '/api/episode-pipelines/pipe-1/stages/S1' && options.method === 'PUT') {
      return await new Promise(resolve => {
        resolveSlowSaveS1 = () => resolve({
          ok: true,
          status: 200,
          // 真实后端仅返回 stage（不含 pipeline）
          json: async () => ({
            stage: {
              ...pipeline.backbone_stages[0],
              version: 3,
              current_content: { text: 'S1 已保存的新内容 v3' }
            }
          })
        });
      });
    }
    if (url === '/api/episode-pipelines/pipe-1/stages/S1/drafts/draft-s1-1/adopt' && options.method === 'POST') {
      return await new Promise(resolve => {
        resolveSlowAdoptS1 = () => resolve({
          ok: true,
          status: 200,
          json: async () => ({
            stage: {
              ...pipeline.backbone_stages[0],
              version: 4,
              current_content: { text: 'S1 采纳后的内容 v4' },
              pending_drafts: []
            }
          })
        });
      });
    }
    return { ok: true, status: 200, json: async () => ({ pipeline }) };
  };

  const harness = createProductionHarness({ search: '?project_id=proj-1&pipeline_id=pipe-1&stage=S1', fetchImpl });
  await new Promise(r => setTimeout(r, 20));
  const api = harness.window.WorkbenchProduction;
  const editor = harness.byId.get('stageContentEditor');

  // 场景 1：S1 保存慢响应在途 -> 切 S2 -> 输入 S2 未保存草稿 -> S1 保存返回 -> S2 编辑器与 dirty 不受破坏
  editor.value = 'S1 正在保存的内容';
  editor.dispatchEvent({ type: 'input' });
  const slowSavePromise = api.saveCurrentStage();

  await api.selectStage('S2', { skipFetch: true });
  editor.value = 'S2 用户刚刚输入的未保存剧本草稿';
  editor.dispatchEvent({ type: 'input' });
  assert.equal(api.getState().stageDirty, true, 'S2 输入后 dirty 必须为 true');

  resolveSlowSaveS1();
  await slowSavePromise;

  assert.equal(api.getState().activeStageCode, 'S2', 'S1 旧响应返回后当前仍应停留在 S2');
  assert.equal(editor.value, 'S2 用户刚刚输入的未保存剧本草稿', 'S1 旧保存响应绝不得覆写 S2 编辑器');
  assert.equal(api.getState().stageDirty, true, 'S1 旧保存响应绝不得把 S2 的 dirty 清零');
  assert.equal(api.getState().backboneStages.find(s => s.stage_code === 'S1').version, 3, 'S1 缓存版本号应静默更新至 v3');

  // 场景 2：分阶段草稿防静默丢失：从 dirty 的 S2 切回 S1，应提示暂存且再次切回 S2 完整恢复草稿
  await api.selectStage('S1', { skipFetch: true });
  assert.match(harness.byId.get('stageSaveStatus').textContent, /已暂存 S2 未保存草稿/);
  await api.selectStage('S2', { skipFetch: true });
  assert.equal(editor.value, 'S2 用户刚刚输入的未保存剧本草稿', '切回 S2 必须完整恢复未保存草稿');
  assert.equal(api.getState().stageDirty, true, '切回 S2 后 dirty 仍为 true');

  // 场景 3：S1 采纳草稿在途 -> 切 S2 -> 保留 S2 未保存草稿 -> S1 采纳返回 -> 不得覆写 S2 编辑器与 dirty
  await api.selectStage('S1', { skipFetch: true });
  const slowAdoptPromise = api.adoptStageDraft('draft-s1-1');

  await api.selectStage('S2', { skipFetch: true });
  editor.value = 'S2 采纳在途期间的新草稿';
  editor.dispatchEvent({ type: 'input' });

  resolveSlowAdoptS1();
  await slowAdoptPromise;

  assert.equal(api.getState().activeStageCode, 'S2');
  assert.equal(editor.value, 'S2 采纳在途期间的新草稿', 'S1 旧采纳响应绝不得覆写 S2 编辑器');
  assert.equal(api.getState().stageDirty, true, 'S1 旧采纳响应绝不得清零 S2 dirty');
  assert.equal(api.getState().backboneStages.find(s => s.stage_code === 'S1').version, 4, 'S1 缓存版本号应更新至 v4');
});

test('AC2 真执行：agents.html 5 角色路由配置无自动付费调用 + 全屏指挥舱队列监控与一键跳转', async () => {
  const byId = new Map();
  const reg = (tag, id, init = {}) => {
    const el = createFakeElement(tag, id);
    Object.assign(el, init);
    byId.set(id, el);
    return el;
  };
  reg('div', 'agentList');
  reg('span', 'agentActiveRoleSummary');
  reg('div', 'agentSkillTags');
  reg('select', 'agentProviderSelect', { value: 'local' });
  reg('select', 'agentModelSelect', { value: 'qwen-local' });
  reg('a', 'agentOpenProductionBtn');
  reg('div', 'agentCockpitQueueHost');
  reg('span', 'agentCockpitCostSummary');
  reg('div', 'agentCockpitQueueList');
  reg('a', 'agentRunJumpProduction', { hidden: true });
  reg('span', 'agentTaskStatus');
  reg('div', 'agentTaskTimeline');

  const fetchCalls = [];
  const jsonResp = data => ({
    ok: true,
    status: 200,
    headers: { get: () => 'application/json' },
    text: async () => JSON.stringify(data),
    json: async () => data
  });
  const fetchImpl = async (url, options = {}) => {
    fetchCalls.push({ url, method: options.method || 'GET' });
    if (url === '/api/providers') {
      return jsonResp({ providers: [{ id: 'local', name: 'Local', models: ['qwen-local'] }] });
    }
    if (url.startsWith('/api/episode-pipelines')) {
      return jsonResp({
        pipelines: [
          {
            pipeline_id: 'pipe-99',
            project_id: 'proj-99',
            title: '《神谕之地》EP01',
            orchestration: { status: 'waiting_gate', current_stage: 'S2', run_id: 'run-99', model_calls_used: 3, max_model_calls: 10 },
            cost_ledger: { total_calls: 3, total_tokens: 4200, estimated_cost_usd: 0.012 }
          }
        ]
      });
    }
    return jsonResp({});
  };

  const document = {
    readyState: 'complete',
    body: { prepend() {}, appendChild() {} },
    createElement: tag => createFakeElement(tag),
    getElementById: id => byId.get(id) || null,
    querySelector: () => null,
    querySelectorAll: () => [],
    addEventListener() {},
    removeEventListener() {}
  };
  const storage = new Map([['workspace_project_id', 'proj-99']]);
  const window = {
    document,
    location: { href: 'http://localhost/agents.html?project_id=proj-99', search: '?project_id=proj-99', origin: 'http://localhost' },
    localStorage: {
      getItem: k => (storage.has(k) ? storage.get(k) : null),
      setItem: (k, v) => storage.set(k, String(v))
    },
    fetch: fetchImpl,
    addEventListener() {},
    removeEventListener() {},
    dispatchEvent() {},
    CustomEvent: class CustomEvent { constructor(type, init = {}) { this.type = type; this.detail = init.detail; } },
    URL,
    URLSearchParams,
    setTimeout,
    clearTimeout
  };
  const ctx = vm.createContext({
    window,
    document,
    localStorage: window.localStorage,
    location: window.location,
    fetch: fetchImpl,
    URL,
    URLSearchParams,
    console,
    setTimeout,
    clearTimeout
  });

  vm.runInContext(readText('web/js/controllers/agents-controller.js'), ctx, { filename: 'agents-controller.js' });
  vm.runInContext(readText('web/js/controllers/agent-tasks.js'), ctx, { filename: 'agent-tasks.js' });
  await new Promise(r => setTimeout(r, 30));

  // 验证 5 角色与零自动付费调用
  const clusterHtml = byId.get('agentList').innerHTML;
  for (const roleName of ['编导', '审片', '资产管家', '分镜', '值班员']) {
    assert.match(clusterHtml, new RegExp(roleName), `5 角色指挥舱应包含 ${roleName}`);
  }
  assert.equal(fetchCalls.some(c => c.method === 'POST'), false, '打开指挥舱时不得自动发起任何付费模型调用或 POST 任务');
  assert.equal(byId.get('agentOpenProductionBtn').getAttribute('href'), 'production.html?project_id=proj-99');

  // 验证后台编排队列渲染与一键跳转链接（纯 DOM 构造，不使用 innerHTML）
  const queueList = byId.get('agentCockpitQueueList');
  assert.equal(queueList.children.length, 1, '队列应渲染 1 条活跃编排记录');
  assert.equal(queueList.children[0].getAttribute('data-cockpit-pipeline-id'), 'pipe-99');
  const jumpLink = queueList.querySelector('[data-cockpit-jump-production="true"]');
  assert.ok(jumpLink, '应渲染一键跳转剧集主舞台链接');
  assert.equal(jumpLink.getAttribute('href'), 'production.html?project_id=proj-99&pipeline_id=pipe-99');
});

test('QA 返修回归（阻断 1/2/5）：[hidden] 强隐藏规则、#stageConflictModal FloatingDismissal 属性注册与冲突按钮完整可执行', async () => {
  const prodHtml = readText('web/pages/production.html');
  const agentsHtml = readText('web/pages/agents.html');
  assert.match(prodHtml, /\[hidden\]\s*\{\s*display:\s*none\s*!important;\s*\}/, 'production.html 必须包含 [hidden] 强隐藏规则防止 Tailwind .flex 覆盖');
  assert.match(agentsHtml, /\[hidden\]\s*\{\s*display:\s*none\s*!important;\s*\}/, 'agents.html 必须包含 [hidden] 强隐藏规则');
  assert.match(prodHtml, /id="stageConflictModal"[^>]*data-floating-surface="stage-conflict"/, '#stageConflictModal 必须声明 data-floating-surface');
  assert.match(prodHtml, /id="stageConflictModal"[^>]*data-floating-content="#stageConflictDialog"/, '#stageConflictModal 必须声明 data-floating-content 避免 FloatingDismissal 吞噬弹窗内按钮点击');
  assert.match(prodHtml, /id="stageConflictCloseBtn"[^>]*data-floating-close/, '#stageConflictCloseBtn 必须声明 data-floating-close');

  const registeredCalls = [];
  let pipeline = makeSamplePipeline();
  const fetchImpl = async (url, options = {}) => {
    if (url.startsWith('/api/projects/')) return { ok: true, status: 200, json: async () => ({ project: { project_id: 'proj-1', name: '神谕之地' } }) };
    if (url.startsWith('/api/episode-pipelines?')) return { ok: true, status: 200, json: async () => ({ pipelines: [pipeline] }) };
    if (url.includes('/timeline-manifest')) return { ok: true, status: 200, json: async () => ({ manifest: { tracks: [] } }) };
    if (url.endsWith('/stages/S1') && options.method === 'PUT') {
      const body = JSON.parse(options.body);
      if (body.expected_version < 3) {
        return {
          ok: false,
          status: 409,
          json: async () => ({
            detail: {
              code: 'VERSION_CONFLICT',
              current_version: 3,
              current_stage: { ...pipeline.backbone_stages[0], version: 3, current_content: { text: '服务端 v3 最新内容' } }
            }
          })
        };
      }
      return {
        ok: true,
        status: 200,
        json: async () => ({
          stage: { ...pipeline.backbone_stages[0], version: 4, current_content: body.content }
        })
      };
    }
    return { ok: true, status: 200, json: async () => ({ pipeline }) };
  };

  const harness = createProductionHarness({ search: '?project_id=proj-1&pipeline_id=pipe-1&stage=S1', fetchImpl });
  harness.window.FloatingDismissal = {
    register(el, opts) {
      registeredCalls.push({ el, opts });
    }
  };
  await new Promise(r => setTimeout(r, 20));
  const api = harness.window.WorkbenchProduction;

  // 验证跨阶段配置面板展开/折叠同步 display（阻断 5）
  assert.equal(api.toggleCrossStageConfig(true), true);
  assert.equal(harness.byId.get('orchCrossStagePanel').hidden, false);
  assert.equal(harness.byId.get('orchCrossStagePanel').style.display, 'flex');
  assert.equal(api.toggleCrossStageConfig(false), false);
  assert.equal(harness.byId.get('orchCrossStagePanel').hidden, true);
  assert.equal(harness.byId.get('orchCrossStagePanel').style.display, 'none');

  // 触发 409 冲突弹窗并验证 window.FloatingDismissal.register 被正确调用
  harness.byId.get('stageContentEditor').value = '本地编辑草稿 v1-local';
  await api.saveCurrentStage();
  assert.equal(harness.conflictModal.hidden, false);
  assert.equal(harness.conflictModal.style.display, 'flex');
  assert.equal(registeredCalls.length, 1, '应使用 window.FloatingDismissal.register 注册冲突弹窗');
  assert.equal(registeredCalls[0].opts.content, '#stageConflictDialog');

  // 验证冲突解决动作（force_resave）正常提交并关闭弹窗
  await api.resolveConflict('force_resave');
  assert.equal(harness.conflictModal.hidden, true);
  assert.equal(harness.conflictModal.style.display, 'none');
  assert.equal(api.getState().backboneStages.find(s => s.stage_code === 'S1').version, 4);
  assert.match(harness.byId.get('stageSaveStatus').textContent, /已保存 S1 · v4/, '保存成功后不得被 finally 立即覆写状态文案');
});

test('QA 返修回归（阻断 3/4）：后端 waiting_review 识别、自动轮询同步当前阶段 Copilot 草稿、对象型 error 不渲染 [object Object]', async () => {
  let pollStep = 0;
  let pipeline = makeSamplePipeline({
    backbone_stages: makeSamplePipeline().backbone_stages.map(s => (
      s.stage_code === 'S1' ? { ...s, pending_drafts: [] } : s
    ))
  });

  const fetchImpl = async (url, options = {}) => {
    if (url.startsWith('/api/projects/')) return { ok: true, status: 200, json: async () => ({ project: { project_id: 'proj-1', name: '神谕之地' } }) };
    if (url.startsWith('/api/episode-pipelines?')) return { ok: true, status: 200, json: async () => ({ pipelines: [pipeline] }) };
    if (url.includes('/timeline-manifest')) return { ok: true, status: 200, json: async () => ({ manifest: { tracks: [] } }) };
    if (url === '/api/episode-pipelines/pipe-1/orchestration/run') {
      // 真实后端仅返回精简字段（不含 pipeline）
      return { ok: true, status: 202, json: async () => ({ pipeline_id: 'pipe-1', status: 'running', mode: 'copilot', stage_range: ['S1'] }) };
    }
    if (url === '/api/episode-pipelines/pipe-1/orchestration/status') {
      pollStep += 1;
      if (pollStep === 1) {
        // 模拟真实后端返回 waiting_review（不含 pipeline 字段），同时服务端 S1 已写入 Copilot 草稿
        pipeline = {
          ...pipeline,
          orchestration: { status: 'waiting_review', current_stage: 'S1', model_calls_used: 1, max_model_calls: 12 },
          backbone_stages: pipeline.backbone_stages.map(s => (
            s.stage_code === 'S1'
              ? { ...s, status: 'waiting_review', pending_drafts: [{ draft_id: 'draft-0001', source: 'copilot', content: { text: '自动轮询刷出的 Copilot 草稿' } }] }
              : s
          ))
        };
        return { ok: true, status: 200, json: async () => ({ pipeline_id: 'pipe-1', orchestration: pipeline.orchestration }) };
      }
      // 模拟 503 失败时后端返回对象型 error
      pipeline = {
        ...pipeline,
        orchestration: {
          status: 'paused',
          current_stage: 'S1',
          error: { code: 'MODEL_INVOCATION_FAILED', message: '阶段 S1 模型调用失败（已暂停等待恢复或人工介入）：RuntimeError', stage_code: 'S1' }
        }
      };
      return { ok: true, status: 200, json: async () => ({ pipeline_id: 'pipe-1', orchestration: pipeline.orchestration }) };
    }
    if (url === '/api/episode-pipelines/pipe-1') {
      return { ok: true, status: 200, json: async () => ({ pipeline }) };
    }
    return { ok: true, status: 200, json: async () => ({ pipeline }) };
  };

  const harness = createProductionHarness({ search: '?project_id=proj-1&pipeline_id=pipe-1&stage=S1', fetchImpl });
  await new Promise(r => setTimeout(r, 20));
  const api = harness.window.WorkbenchProduction;

  assert.equal(harness.byId.get('stagePendingDraftsPanel').hidden, true);
  await api.startOrchestration('copilot');
  // 验证启动运行后已挂起自动轮询定时器
  assert.ok(api.getState().orchPollTimer, 'startOrchestration 返回 running 后必须自动启动轮询定时器');
  api.stopOrchestrationPolling();

  // 执行一次轮询：即使 /orchestration/status 不含 pipeline，也会补拉整条 pipeline 刷新当前阶段 Copilot 草稿与 waiting_review 按钮态
  await api.pollOrchestrationStatus();
  assert.equal(harness.byId.get('stagePendingDraftsPanel').hidden, false, '当前阶段 S1 无需切走再切回即可看到 Copilot 候选草稿');
  assert.match(harness.byId.get('stagePendingDraftsList').innerHTML, /draft-0001/);
  assert.match(harness.byId.get('orchStatusReadout').textContent, /待门禁审阅/, 'waiting_review 应渲染中文状态而非原样英文');
  assert.equal(harness.byId.get('orchResumeBtn').disabled, false, 'waiting_review 必须启用「从当前版本继续」按钮');
  assert.equal(harness.byId.get('orchCancelBtn').disabled, false, 'waiting_review 必须启用「终止」按钮');

  // 执行第二次轮询：验证对象型 error 不得渲染为 [object Object]
  await api.pollOrchestrationStatus();
  const readoutText = harness.byId.get('orchStatusReadout').textContent;
  assert.ok(!readoutText.includes('[object Object]'), '对象型 orch.error 绝不得渲染为 [object Object]');
  assert.match(readoutText, /MODEL_INVOCATION_FAILED/);
});

test('QA 返修回归（阻断 6）：agents.html 队列识别 active_run_id/active_job_id、支持直接输入 run_id 查阅并透传 pipeline_id', async () => {
  const byId = new Map();
  const reg = (tag, id, init = {}) => {
    const el = createFakeElement(tag, id);
    Object.assign(el, init);
    byId.set(id, el);
    return el;
  };
  reg('div', 'agentCockpitQueueHost');
  reg('span', 'agentCockpitCostSummary');
  reg('div', 'agentCockpitQueueList');
  reg('a', 'agentRunJumpProduction', { hidden: true });
  reg('input', 'agentTaskRunId', { value: '' });
  reg('button', 'agentTaskLoad');
  reg('span', 'agentTaskStatus');
  reg('div', 'agentTaskTimeline');

  const jsonResp = (data, status = 200) => ({
    ok: status >= 200 && status < 300,
    status,
    headers: { get: () => 'application/json' },
    text: async () => JSON.stringify(data),
    json: async () => data
  });

  const fetchImpl = async url => {
    if (url.startsWith('/api/episode-pipelines')) {
      return jsonResp({
        pipelines: [
          {
            pipeline_id: 'pipe-live-1',
            project_id: 'proj-live-1',
            title: '《神谕之地》EP02',
            orchestration: {
              status: 'waiting_review',
              current_stage: 'S2',
              active_run_id: 'arun_live_001',
              active_job_id: 'job_live_001',
              model_calls_used: 2,
              max_model_calls: 12
            }
          }
        ]
      });
    }
    if (url === '/api/jobs/job_live_001') {
      return jsonResp({ job_id: 'job_live_001', run_id: 'arun_live_001', status: 'waiting_review' });
    }
    if (url === '/api/jobs/arun_standalone_999') {
      return jsonResp({ detail: { message: '任务不存在' } }, 404);
    }
    if (url === '/api/agent/runs/arun_live_001') {
      return jsonResp({
        run_id: 'arun_live_001',
        project_id: 'proj-live-1',
        status: 'waiting_review',
        stage: 'S2',
        version: 3,
        cost_ledger: { recorded_model_calls: 0, state: 'unknown' }
      });
    }
    if (url === '/api/agent/runs/arun_standalone_999') {
      return jsonResp({
        run_id: 'arun_standalone_999',
        project_id: 'proj-live-1',
        status: 'completed',
        stage: 'S1',
        version: 2,
        cost_ledger: { recorded_model_calls: 1, state: 'recorded' }
      });
    }
    if (url.includes('/events')) return jsonResp({ events: [] });
    if (url.includes('/candidate')) return jsonResp({ candidate: null });
    if (url.includes('/clarifications')) return jsonResp({ questions: [], is_pending: false });
    if (url.includes('/exports')) return jsonResp({ exports: [] });
    if (url.includes('/gates')) return jsonResp({ gates: [] });
    return jsonResp({});
  };

  const document = {
    readyState: 'complete',
    body: { prepend() {}, appendChild() {} },
    createElement: tag => createFakeElement(tag),
    getElementById: id => byId.get(id) || null,
    querySelector: () => null,
    querySelectorAll: () => [],
    addEventListener() {},
    removeEventListener() {}
  };
  const storage = new Map([['workspace_project_id', 'proj-live-1']]);
  const window = {
    document,
    location: { href: 'http://localhost/agents.html?project_id=proj-live-1', search: '?project_id=proj-live-1', origin: 'http://localhost' },
    localStorage: {
      getItem: k => (storage.has(k) ? storage.get(k) : null),
      setItem: (k, v) => storage.set(k, String(v)),
      removeItem: k => storage.delete(k)
    },
    fetch: fetchImpl,
    addEventListener() {},
    removeEventListener() {},
    dispatchEvent() {},
    URL,
    URLSearchParams,
    setTimeout: () => 0,
    clearTimeout() {},
    setInterval: () => 0,
    clearInterval() {}
  };
  const ctx = vm.createContext({
    window,
    document,
    localStorage: window.localStorage,
    location: window.location,
    fetch: fetchImpl,
    URL,
    URLSearchParams,
    console,
    setTimeout: window.setTimeout,
    clearTimeout: window.clearTimeout,
    setInterval: window.setInterval,
    clearInterval: window.clearInterval
  });

  vm.runInContext(readText('web/js/controllers/agent-tasks.js'), ctx, { filename: 'agent-tasks.js' });
  await new Promise(r => setTimeout(r, 30));

  // 1. 队列应正确读取 active_run_id / active_job_id 并渲染 [data-cockpit-load-run] 只读查阅按钮
  const queueList = byId.get('agentCockpitQueueList');
  assert.equal(queueList.children.length, 1);
  assert.equal(queueList.children[0].getAttribute('data-cockpit-run-id'), 'arun_live_001');
  const loadBtn = queueList.querySelector('[data-cockpit-load-run="arun_live_001"]');
  assert.ok(loadBtn, '后端返回 active_run_id/active_job_id 时必须渲染「只读查阅」按钮');

  // 2. 点击「只读查阅」加载后，跳转链接必须保留 pipeline_id，费用台账应同步显示已调用次数 2/12
  loadBtn.dispatchEvent({ type: 'click' });
  await new Promise(r => setTimeout(r, 30));
  assert.equal(byId.get('agentRunJumpProduction').hidden, false);
  assert.equal(
    byId.get('agentRunJumpProduction').getAttribute('href'),
    'production.html?project_id=proj-live-1&pipeline_id=pipe-live-1',
    '查阅运行详情后，跳转回剧集主舞台链接必须携带 pipeline_id'
  );
  assert.match(byId.get('agentCockpitCostSummary').textContent, /已调用 2\/12 次/);

  // 3. 手动输入独立 run_id（/api/jobs/{id} 返回 404）应自动回落 GET /api/agent/runs/{id} 成功读取
  byId.get('agentTaskRunId').value = 'arun_standalone_999';
  byId.get('agentTaskLoad').dispatchEvent({ type: 'click' });
  await new Promise(r => setTimeout(r, 30));
  assert.match(byId.get('agentTaskStatus').textContent, /已读取任务 arun_standalone_999；状态：completed/);
});

test('QA R3 返修回归：托管启动/暂停/续跑/终止返回非 2xx 时保留中文失败提示不被 finally 覆盖，并在后续成功操作后清除', async () => {
  const pipeline = makeSamplePipeline({ orchestration: { status: 'idle', current_stage: 'S1' } });
  let failRun = true;
  const fetchImpl = async (url, options = {}) => {
    const method = (options.method || 'GET').toUpperCase();
    if (url.startsWith('/api/projects/')) {
      return { ok: true, status: 200, json: async () => ({ project: { project_id: 'proj-1', name: '神谕之地' } }) };
    }
    if (url.startsWith('/api/episode-pipelines?')) {
      return { ok: true, status: 200, json: async () => ({ pipelines: [pipeline] }) };
    }
    if (url.includes('/timeline-manifest')) {
      return { ok: true, status: 200, json: async () => ({ manifest: { tracks: [] } }) };
    }
    if (url.includes('/api/episode-pipelines/pipe-1/orchestration/run') && method === 'POST') {
      if (failRun) {
        return {
          ok: false,
          status: 503,
          json: async () => ({
            detail: {
              code: 'ORCHESTRATION_START_FAILED',
              message: '没有可用的服务端模型配置，剧集托管未排队'
            }
          })
        };
      }
      return {
        ok: true,
        status: 202,
        json: async () => ({
          orchestration: { status: 'running', current_stage: 'S1', model_calls_used: 0, max_model_calls: 12 }
        })
      };
    }
    if (url.includes('/api/episode-pipelines/pipe-1/orchestration/pause') && method === 'POST') {
      return {
        ok: false,
        status: 503,
        json: async () => ({
          detail: { code: 'PAUSE_FAILED', message: '后端暂停指令超时' }
        })
      };
    }
    if (url.includes('/api/episode-pipelines/pipe-1/orchestration/resume') && method === 'POST') {
      return {
        ok: false,
        status: 503,
        json: async () => ({
          detail: { code: 'ORCHESTRATION_RESUME_FAILED', message: '续跑模型配额不足' }
        })
      };
    }
    if (url.includes('/api/episode-pipelines/pipe-1/orchestration/cancel') && method === 'POST') {
      return {
        ok: false,
        status: 500,
        json: async () => ({
          detail: { code: 'CANCEL_FAILED', message: '终止请求被服务端拒绝' }
        })
      };
    }
    return { ok: true, status: 200, json: async () => ({ pipeline }) };
  };

  const harness = createProductionHarness({ search: '?project_id=proj-1&pipeline_id=pipe-1&stage=S1', fetchImpl });
  await new Promise(r => setTimeout(r, 20));
  const api = harness.window.WorkbenchProduction;

  // 1. startOrchestration 返回 503 后，finally 执行完毕仍必须保留中文原因 + 错误码
  const startRes = await api.startOrchestration('stage_auto');
  assert.equal(startRes, null);
  const startReadout = harness.byId.get('orchStatusReadout').textContent;
  assert.match(startReadout, /托管启动失败：没有可用的服务端模型配置，剧集托管未排队 \(ORCHESTRATION_START_FAILED\)/);
  assert.doesNotMatch(startReadout, /\[object Object\]/);

  // 2. 后续启动成功应清除 orchLastError 并恢复正常托管状态文案
  failRun = false;
  const okRes = await api.startOrchestration('stage_auto');
  assert.ok(okRes);
  api.stopOrchestrationPolling();
  const okReadout = harness.byId.get('orchStatusReadout').textContent;
  assert.doesNotMatch(okReadout, /托管启动失败/);
  assert.match(okReadout, /托管状态：托管运行中/);

  // 3. pauseOrchestration / resumeOrchestration / cancelOrchestration 返回非 2xx 不抛出未捕获异常，且保留中文失败原因
  const pauseRes = await api.pauseOrchestration();
  assert.equal(pauseRes, null);
  assert.match(harness.byId.get('orchStatusReadout').textContent, /托管暂停失败：后端暂停指令超时 \(PAUSE_FAILED\)/);

  const resumeRes = await api.resumeOrchestration({ target_stage: 'S1', expected_version: 1 });
  assert.equal(resumeRes, null);
  assert.match(harness.byId.get('orchStatusReadout').textContent, /续跑失败：续跑模型配额不足 \(ORCHESTRATION_RESUME_FAILED\)/);

  const cancelRes = await api.cancelOrchestration();
  assert.equal(cancelRes, null);
  assert.match(harness.byId.get('orchStatusReadout').textContent, /终止失败：终止请求被服务端拒绝 \(CANCEL_FAILED\)/);
});

test('QA R4 返修回归（AC3 GW-UI-FW-01）：409 冲突浮窗关闭后焦点安全返还触发者（Esc/遮罩/关闭钮），且重启托管立即清除旧 error', async () => {
  const pipeline = makeSamplePipeline({
    orchestration: {
      status: 'paused',
      current_stage: 'S1',
      error: { code: 'ORCHESTRATION_START_FAILED', message: '上一轮旧模型配置错误' }
    }
  });
  const fetchImpl = async (url, options = {}) => {
    const method = (options.method || 'GET').toUpperCase();
    if (url.startsWith('/api/projects/')) {
      return { ok: true, status: 200, json: async () => ({ project: { project_id: 'proj-1', name: '神谕之地' } }) };
    }
    if (url.startsWith('/api/episode-pipelines?')) {
      return { ok: true, status: 200, json: async () => ({ pipelines: [pipeline] }) };
    }
    if (url.includes('/timeline-manifest')) {
      return { ok: true, status: 200, json: async () => ({ manifest: { tracks: [] } }) };
    }
    if (url.includes('/stages/S1') && method === 'PUT') {
      return {
        ok: false,
        status: 409,
        json: async () => ({
          detail: {
            code: 'VERSION_CONFLICT',
            message: '版本冲突',
            current_version: 5,
            current_stage: { stage_code: 'S1', version: 5, current_content: { text: '服务端 v5 正文' } }
          }
        })
      };
    }
    if (url.includes('/orchestration/run') && method === 'POST') {
      // 模拟真实后端 202 响应：仅有顶层 status，无 error 字段
      return {
        ok: true,
        status: 202,
        json: async () => ({ pipeline_id: 'pipe-1', status: 'running', stage_range: ['S1'] })
      };
    }
    return { ok: true, status: 200, json: async () => ({ pipeline }) };
  };

  const harness = createProductionHarness({ search: '?project_id=proj-1&pipeline_id=pipe-1&stage=S1', fetchImpl });
  await new Promise(r => setTimeout(r, 20));
  const api = harness.window.WorkbenchProduction;
  const saveBtn = harness.byId.get('stageSaveBtn');
  const modal = harness.byId.get('stageConflictModal');
  const bodyStub = { tagName: 'BODY', focus() { currentActive = bodyStub; } };
  let currentActive = bodyStub;
  Object.defineProperty(harness.document, 'activeElement', {
    configurable: true,
    get: () => currentActive
  });

  // 模拟 FloatingDismissal 注册器，校验 trigger 传入、返回 unreg 保存与框架标准 close 回调路径
  let registeredOpts = null;
  let unregCalls = 0;
  harness.window.FloatingDismissal = {
    register(_el, opts) {
      registeredOpts = opts;
      return () => { unregCalls += 1; };
    }
  };

  // 为 saveBtn 追踪 focus() 调用，并模拟在飞 disabled=true 导致浏览器 blur 掉回 BODY
  let saveBtnFocusCalls = 0;
  saveBtn.tagName = 'BUTTON';
  saveBtn.isConnected = true;
  saveBtn.focus = () => {
    saveBtnFocusCalls += 1;
    currentActive = saveBtn;
  };
  let disabledVal = false;
  Object.defineProperty(saveBtn, 'disabled', {
    get: () => disabledVal,
    set: v => {
      disabledVal = Boolean(v);
      if (disabledVal && currentActive === saveBtn) {
        currentActive = bodyStub;
      }
    }
  });

  // 1. 触发保存遇 409：即使请求在飞期间 saveBtn 被 disabled 导致 activeElement 掉回 BODY，仍能捕获 saveBtn 为触发者
  currentActive = saveBtn;
  await api.saveCurrentStage({ text: '本地未保存草稿' });
  assert.equal(modal.hidden, false);
  assert.equal(registeredOpts?.trigger, saveBtn, 'FloatingDismissal.register 必须显式传入触发者 trigger');

  // 2. 通过 FloatingDismissal 框架标准 close 回调（模拟 Esc / 点击遮罩）关闭：必须调用 unreg 且焦点安全返还 saveBtn
  assert.equal(typeof registeredOpts?.close, 'function', 'FloatingDismissal.register 必须传入框架支持的 close 回调而非 onClose');
  const beforeUnreg = unregCalls;
  const beforeFocus = saveBtnFocusCalls;
  registeredOpts.close();
  assert.equal(modal.hidden, true);
  assert.equal(unregCalls, beforeUnreg + 1, '关闭冲突弹窗必须调用保存的 unregister 函数');
  assert.equal(saveBtnFocusCalls, beforeFocus + 1, '关闭冲突弹窗后必须将焦点返还触发者 saveBtn');
  assert.equal(harness.document.activeElement, saveBtn, '关闭后 activeElement 必须是 saveBtn 而非 BODY');

  // 3. 重新触发 409 并点击关闭按钮路径（closeConflictModal）：同样安全返焦 saveBtn
  currentActive = saveBtn;
  await api.saveCurrentStage({ text: '本地未保存草稿2' });
  assert.equal(modal.hidden, false);
  api.closeConflictModal();
  assert.equal(modal.hidden, true);
  assert.equal(harness.document.activeElement, saveBtn, '点击关闭按钮后 activeElement 必须返还 saveBtn');

  // 4. 非阻断改进：startOrchestration 202 无 error 字段时必须立即清空旧 state.orchestration.error
  await api.startOrchestration('stage_auto');
  api.stopOrchestrationPolling();
  assert.equal(api.getState().orchestration.error, null, '重启托管 202 响应必须立即清空旧 error 字段');
  assert.doesNotMatch(harness.byId.get('orchStatusReadout').textContent, /上一轮旧模型配置错误/);
});

// ===========================================================================
// QIN-777 (#1101): 剧集 S2 剧本与 S3 资产提取断链修复行为测试
// ===========================================================================

function createEpisodeModuleHarness({
  pipeline,
  pipelines = null,
  initialStorage = {},
  providers = [{ id: 'p-llm', name: 'OpenAI', enabled: true, has_key: true, chat_models: ['gpt-5'], image_models: ['img-1'] }],
  chatHandler = null,
  putHandler = null,
  step = 'script',
} = {}) {
  const storageMap = new Map(Object.entries(initialStorage));
  const storage = {
    getItem(k) { return storageMap.has(k) ? storageMap.get(k) : null; },
    setItem(k, v) { storageMap.set(k, String(v)); },
    removeItem(k) { storageMap.delete(k); },
  };
  const pipelineList = Array.isArray(pipelines) && pipelines.length
    ? pipelines.map(item => structuredClone(item))
    : [structuredClone(pipeline)];
  let currentPipeline = pipelineList[0];
  const findPipelineById = id => pipelineList.find(item => item.pipeline_id === id) || currentPipeline;
  const apiCalls = [];
  const parentMessages = [];
  const docListeners = new Map();

  const rootListeners = new Map();
  const rootEl = {
    id: 'episodePipeline',
    innerHTML: '',
    querySelectorAll() { return []; },
    querySelector(sel) {
      if (sel === '[data-script-output]') return activeScriptOutputEl;
      return null;
    },
    addEventListener(type, fn) {
      if (!rootListeners.has(type)) rootListeners.set(type, new Set());
      rootListeners.get(type).add(fn);
    },
  };
  let toastTextValue = '';
  const toastHistory = [];
  const toastEl = {
    id: 'episodeToast',
    className: '',
    get textContent() { return toastTextValue; },
    set textContent(v) {
      toastTextValue = String(v ?? '');
      toastHistory.push(toastTextValue);
    },
  };
  const stepNavEl = { id: 'episodeStepNav', innerHTML: '', querySelector() { return null; }, addEventListener() {} };
  const scriptOutputEl = { value: '', matches: s => s === '[data-script-output]' };
  let activeScriptOutputEl = null;
  let activeScriptDraftEl = null;

  const documentStub = {
    body: { classList: { add() {}, remove() {} } },
    activeElement: null,
    querySelector(sel) {
      if (sel === '#episodePipeline') return rootEl;
      if (sel === '#episodeToast') return toastEl;
      if (sel === '#episodeStepNav') return stepNavEl;
      if (sel === '[data-script-output]') return activeScriptOutputEl;
      if (sel === '[data-script-draft]') return activeScriptDraftEl;
      return null;
    },
    getElementById(id) {
      return this.querySelector(`#${id}`);
    },
    querySelectorAll() { return []; },
    addEventListener(type, fn) {
      if (!docListeners.has(type)) docListeners.set(type, new Set());
      docListeners.get(type).add(fn);
    },
    dispatchInput(target) {
      if (target?.matches?.('[data-script-draft]')) activeScriptDraftEl = target;
      const evt = { target, preventDefault() {} };
      for (const fn of [...(docListeners.get('input') || [])]) fn(evt);
    },
    dispatchChange(target) {
      const evt = { target, preventDefault() {} };
      for (const fn of [...(docListeners.get('change') || [])]) fn(evt);
    },
    dispatchClick(target) {
      const evt = {
        target: {
          closest(sel) {
            const parts = sel.split(',').map(s => s.trim());
            return parts.some(p => target.matches(p)) ? target : null;
          },
        },
        preventDefault() {},
      };
      for (const fn of [...(rootListeners.get('click') || [])]) {
        fn(evt);
      }
      for (const fn of [...(docListeners.get('click') || [])]) {
        fn(evt);
      }
    },
  };

  const makeTarget = (attrs = {}) => ({
    dataset: attrs.dataset || {},
    disabled: false,
    children: [],
    matches(sel) {
      const parts = sel.split(',').map(s => s.trim());
      const allowed = ['button', ...(attrs.selectors || [])];
      return parts.some(p => allowed.includes(p));
    },
    closest(sel) {
      return this.matches(sel) ? this : null;
    },
    getAttribute(k) { return attrs.getAttribute?.[k] ?? null; },
    setAttribute() {},
    removeAttribute() {},
    querySelector() { return null; },
  });

  const api = async (url, options = {}) => {
    const method = String(options.method || 'GET').toUpperCase();
    const body = options.body ? JSON.parse(options.body) : null;
    apiCalls.push({ method, url, body, signal: options.signal || null });

    if (url.startsWith('/api/asset-registry/projects')) {
      return { projects: [{ id: currentPipeline.project_id, name: '测试项目' }] };
    }
    if (url.startsWith('/api/prompt-libraries')) {
      return { libraries: [] };
    }
    if (url.startsWith('/api/providers')) {
      return { providers };
    }
    if (url.startsWith('/api/settings/chat-generation')) {
      return { max_output_tokens: 8192, timeout_seconds: 180, revision: 1 };
    }
    if (method === 'GET' && url.startsWith('/api/episode-pipelines?')) {
      return { pipelines: pipelineList.map(item => structuredClone(item)) };
    }
    if (method === 'GET' && url.startsWith('/api/episode-pipelines/')) {
      const pid = decodeURIComponent(url.slice('/api/episode-pipelines/'.length).split('?')[0]);
      const matched = findPipelineById(pid);
      if (matched) return structuredClone(matched);
    }
    if (method === 'PUT' && url.includes('/stages/')) {
      const stageCode = url.split('/stages/')[1];
      if (putHandler) {
        return await putHandler({ stageCode, body, options, currentPipeline, setPipeline: p => { currentPipeline = p; } });
      }
      const target = currentPipeline.backbone_stages.find(s => s.stage_code === stageCode);
      if (Number(body.expected_version) !== Number(target.version)) {
        const err = new Error('版本冲突');
        err.status = 409;
        err.code = 'VERSION_CONFLICT';
        throw err;
      }
      target.version += 1;
      target.current_content = structuredClone(body.content);
      if (target.status === 'pending') target.status = 'completed';
      return structuredClone(target);
    }
    if (method === 'POST' && (url === '/api/chat/agent' || url === '/api/chat')) {
      if (chatHandler) return await chatHandler(url, body, options);
      return { reply: JSON.stringify({ assets: [] }) };
    }
    return {};
  };

  const sandbox = {
    console,
    setTimeout,
    clearTimeout,
    requestAnimationFrame: fn => { fn(); return 1; },
    cancelAnimationFrame: () => {},
    URL,
    URLSearchParams,
    AbortController,
    CSS: { escape: s => String(s) },
    localStorage: storage,
    document: documentStub,
    history: { state: {}, replaceState() {} },
    location: {
      origin: 'http://127.0.0.1:2077',
      href: `http://127.0.0.1:2077/static/episode-pipeline.html?project_id=${pipeline.project_id}&pipeline_id=${pipeline.pipeline_id}&step=${step}`,
      search: `?project_id=${pipeline.project_id}&pipeline_id=${pipeline.pipeline_id}&step=${step}`,
    },
    Workspace: {
      api,
      escapeHtml: s => String(s ?? '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;'),
      dateTime: () => '2026-12-25 12:00',
    },
  };
  sandbox.window = sandbox;
  sandbox.parent = {
    postMessage(msg, targetOrigin) { parentMessages.push({ msg, targetOrigin }); },
  };
  sandbox.addEventListener = () => {};
  sandbox.clearTimeout = clearTimeout;
  sandbox.setTimeout = setTimeout;

  vm.runInNewContext(readText('web/js/modules/episode-pipeline.js'), sandbox, { filename: 'episode-pipeline.js' });

  const flush = async (ticks = 12) => {
    for (let i = 0; i < ticks; i += 1) {
      await new Promise(r => setTimeout(r, 5));
    }
  };

  return {
    sandbox,
    storage,
    storageMap,
    apiCalls,
    parentMessages,
    rootEl,
    toastEl,
    toastHistory,
    makeTarget,
    documentStub,
    setScriptTextarea(val) {
      scriptOutputEl.value = val;
      activeScriptOutputEl = scriptOutputEl;
    },
    getPipeline: () => currentPipeline,
    flush,
  };
}

function makeBackbonePipeline({ s2Text = '', s2Version = 1, s2Status = 'pending', s3Assets = [], s3Version = 1, s3Status = 'pending' } = {}) {
  return {
    pipeline_id: 'ep-777',
    project_id: 'proj-777',
    title: '第 1 集：真源闭环',
    seed: '雨夜潜入旧港',
    prompt_library_id: 'episode',
    stages: [
      { stage: 'script', label: '剧本生成', status: s2Status, version: s2Version, result: { output_text: s2Text } },
      { stage: 'assets', label: '资产生成', status: s3Status, version: s3Version, result: {} },
      { stage: 'video', label: '分镜脚本', status: 'pending', version: 1, result: {} },
      { stage: 'audio_compose', label: '视频脚本', status: 'pending', version: 1, result: {} },
    ],
    backbone_stages: [
      { stage_code: 'S1', stage_key: 'planning_outline', legacy_stage_key: 'script', status: 'pending', version: 1, current_content: {} },
      { stage_code: 'S2', stage_key: 'script_review', legacy_stage_key: 'script', status: s2Status, version: s2Version, current_content: s2Text ? { text: s2Text } : {} },
      { stage_code: 'S3', stage_key: 'assets_lookdev', legacy_stage_key: 'assets', status: s3Status, version: s3Version, current_content: s3Assets.length ? { assets: s3Assets } : {} },
      { stage_code: 'S4', stage_key: 'storyboard_design', legacy_stage_key: 'video', status: 'pending', version: 1, current_content: {} },
      { stage_code: 'S5', stage_key: 'animatic_i2v', legacy_stage_key: 'video', status: 'pending', version: 1, current_content: {} },
      { stage_code: 'S6', stage_key: 'timeline_master', legacy_stage_key: 'audio_compose', status: 'pending', version: 1, current_content: {} },
    ],
  };
}

test('QIN-777 AC1/AC3: 后端 S2 为第一真源，本地未入库剧本显式 CAS 同步与回读校验，409 冲突绝不覆盖重试', async () => {
  const localDraft = '# 第一集 本地未入库剧本\n主角踏入雨夜码头。';
  const h = createEpisodeModuleHarness({
    pipeline: makeBackbonePipeline({ s2Text: '', s2Version: 1, s2Status: 'pending' }),
    initialStorage: {
      'gwb_episode_workspace_v2:ep-777': JSON.stringify({ scriptOutput: localDraft, assets: [] }),
    },
    step: 'script',
  });
  await h.flush();

  // 1. 后端为空而本地有草稿：显示显式同步横幅，且未经点击不写后端
  assert.match(h.rootEl.innerHTML, /data-script-sync-banner="local_only"/);
  assert.match(h.rootEl.innerHTML, /检测到本地未入库剧本/);
  assert.equal(h.apiCalls.filter(c => c.method === 'PUT').length, 0, '未经点击不得自动写后端');

  // 2. 点击「同步到 S2」走 PUT /stages/S2 (CAS) 并 GET 回读校验
  h.documentStub.dispatchClick(h.makeTarget({
    selectors: ['[data-sync-local-script]'],
    dataset: { syncLocalScript: '', pipelineId: 'ep-777' },
  }));
  await h.flush();

  const putCalls = h.apiCalls.filter(c => c.method === 'PUT' && c.url.endsWith('/stages/S2'));
  assert.equal(putCalls.length, 1, '必须发起一次 PUT /stages/S2');
  assert.equal(putCalls[0].body.expected_version, 1);
  assert.equal(putCalls[0].body.content.text, localDraft);
  assert.equal(h.getPipeline().backbone_stages.find(s => s.stage_code === 'S2').version, 2);
  assert.equal(JSON.parse(h.storage.getItem('gwb_episode_workspace_v2:ep-777')).scriptOutput, localDraft, '原 localStorage 剧本正文保留不删');

  // 3. 模拟后端版本被其他会话推进至 v3 后，点击「保存版本」触发 409 冲突：只发 1 次 PUT，绝不重试覆盖
  h.getPipeline().backbone_stages.find(s => s.stage_code === 'S2').version = 3;
  h.setScriptTextarea('# 本地冲突修改稿');
  h.documentStub.dispatchClick(h.makeTarget({
    selectors: ['[data-save-script]'],
    dataset: { saveScript: '', pipelineId: 'ep-777' },
  }));
  await h.flush();

  const allS2Puts = h.apiCalls.filter(c => c.method === 'PUT' && c.url.endsWith('/stages/S2'));
  assert.equal(allS2Puts.length, 2, '409 冲突不得自动二次重试覆盖');
  assert.match(h.toastEl.textContent, /内容已被更新，请刷新对比/);
});

test('QIN-777 AC2: 彻底清理 localStorage 演示假资产污染并写入备份键，严格保留用户手改资产且空态不造假卡', async () => {
  const pollutedAssets = [
    { id: 'asset-01', name: '林浩', type: 'character', prompt: '根据剧本建立“林浩”的统一视觉设定，锁定面部五官与战术风衣材质，保持后续镜头连续性。', status: 'running', preview: '' },
    { id: 'asset-02', name: '陈默', type: 'character', prompt: '用户手改后的陈默提示词（必须保留）', status: 'pending', preview: '' },
    { id: 'asset-user-1', name: '老码头灯塔', type: 'scene', prompt: '暴雨中的锈蚀铁塔', status: 'pending', preview: '' },
  ];
  const h = createEpisodeModuleHarness({
    pipeline: makeBackbonePipeline({ s2Text: '雨夜码头剧本文本', s2Version: 2, s2Status: 'completed', s3Assets: [] }),
    initialStorage: {
      'gwb_episode_workspace_v2:ep-777': JSON.stringify({ scriptOutput: '雨夜码头剧本文本', assets: pollutedAssets }),
    },
    step: 'assets',
  });
  await h.flush();

  const cleanedWs = JSON.parse(h.storage.getItem('gwb_episode_workspace_v2:ep-777'));
  const backup = JSON.parse(h.storage.getItem('gwb_episode_workspace_v2:removed-demo-backup') || '[]');
  assert.equal(backup.length, 1, '仅完全匹配演示指纹的 asset-01 进入备份键');
  assert.equal(backup[0].id, 'asset-01');
  assert.deepEqual(cleanedWs.assets.map(a => a.id), ['asset-02', 'asset-user-1'], '用户改过 prompt 的 asset-02 与真实资产必须保留');
  assert.equal(h.storage.getItem('gwb_episode_workspace_v2:demo-purge-v1:ep-777'), '1', '幂等清理标记已落盘');

  // 无真实资产的全新流水线：空态显示 S2 字数与版本号，绝不注入 DEFAULT_ASSETS_DEMO
  const emptyH = createEpisodeModuleHarness({
    pipeline: makeBackbonePipeline({ s2Text: '十二字真实剧本正文内容测', s2Version: 4, s2Status: 'completed', s3Assets: [] }),
    step: 'assets',
  });
  await emptyH.flush();
  assert.match(emptyH.rootEl.innerHTML, /从已确认剧本提取资产/);
  assert.match(emptyH.rootEl.innerHTML, /12 字（版本 v4）/);
  assert.doesNotMatch(emptyH.rootEl.innerHTML, /网咖训练室|林浩/);
  assert.match(emptyH.rootEl.innerHTML, /data-text-model-status="configured"/, '已配置文本模型显示已配置，不再硬编码未接入');
  assert.doesNotMatch(emptyH.rootEl.innerHTML, /text-\[#857d6d\]r|font-boldr/, '已清理无效 Tailwind 拼写类名');
});

test('QIN-777 AC4: S2→S3 串行顺序提取（并发度<=1）、一次性 CAS 写 S3 并回读，取消不覆写后端已保存资产', async () => {
  let inFlight = 0;
  let maxInFlight = 0;
  const order = [];
  const h = createEpisodeModuleHarness({
    pipeline: makeBackbonePipeline({ s2Text: '已保存 S2 剧本', s2Version: 2, s2Status: 'completed', s3Assets: [] }),
    chatHandler: async (_url, body) => {
      inFlight += 1;
      maxInFlight = Math.max(maxInFlight, inFlight);
      order.push(body.prompt_item_id);
      await new Promise(r => setTimeout(r, 15));
      inFlight -= 1;
      if (body.prompt_item_id === 'episode_asset_character') {
        return { reply: JSON.stringify({ assets: [{ name: '沈青', type: 'character', prompt: '黑衣剑客' }] }) };
      }
      if (body.prompt_item_id === 'episode_asset_scene') {
        return { reply: JSON.stringify({ assets: [{ name: '孤烟渡口', type: 'scene', prompt: '秋水长天古渡口' }] }) };
      }
      return { reply: JSON.stringify({ assets: [{ name: '断水剑', type: 'prop', prompt: '玄铁长剑' }] }) };
    },
    step: 'assets',
  });
  await h.flush();

  h.documentStub.dispatchClick(h.makeTarget({
    selectors: ['[data-assets-refresh]'],
    dataset: { assetsRefresh: '', pipelineId: 'ep-777' },
  }));
  await h.flush(25);

  assert.equal(maxInFlight, 1, '串行顺序提取同一时刻在途请求数必须 <= 1');
  assert.deepEqual(order, ['episode_asset_character', 'episode_asset_scene', 'episode_asset_prop']);
  const s3Puts = h.apiCalls.filter(c => c.method === 'PUT' && c.url.endsWith('/stages/S3'));
  assert.equal(s3Puts.length, 1, '三类汇总后一次性 PUT /stages/S3');
  assert.equal(s3Puts[0].body.content.source_script_version, 2);
  assert.equal(s3Puts[0].body.content.assets.length, 3);
  assert.equal(h.getPipeline().backbone_stages.find(s => s.stage_code === 'S3').version, 2);

  // 取消场景：正在提取第 1 类时取消，绝不调用 /cancel 且不覆写后端已有 S3 资产
  let abortSeen = false;
  const cancelH = createEpisodeModuleHarness({
    pipeline: makeBackbonePipeline({
      s2Text: '已保存 S2 剧本',
      s2Version: 2,
      s2Status: 'completed',
      s3Assets: [{ id: 'keep-1', name: '保留资产', type: 'character', prompt: '原有已保存资产', status: 'pending', preview: '' }],
      s3Version: 3,
      s3Status: 'completed',
    }),
    chatHandler: async (_url, _body, options) => new Promise((_resolve, reject) => {
      options.signal.addEventListener('abort', () => {
        abortSeen = true;
        const err = new Error('Aborted');
        err.name = 'AbortError';
        reject(err);
      }, { once: true });
    }),
    step: 'assets',
  });
  await cancelH.flush();
  cancelH.documentStub.dispatchClick(cancelH.makeTarget({
    selectors: ['[data-assets-refresh]'],
    dataset: { assetsRefresh: '', pipelineId: 'ep-777' },
  }));
  await cancelH.flush(4);
  cancelH.documentStub.dispatchClick(cancelH.makeTarget({
    selectors: ['[data-stage-stop]'],
    dataset: { stageStop: 'assets', pipelineId: 'ep-777' },
  }));
  await cancelH.flush(8);

  assert.equal(abortSeen, true, '取消必须中止在途提取请求');
  assert.equal(cancelH.apiCalls.filter(c => c.url.endsWith('/cancel')).length, 0, 'Mode A 取消绝不调用终态 /cancel');
  assert.equal(cancelH.apiCalls.filter(c => c.method === 'PUT' && c.url.endsWith('/stages/S3')).length, 0, '取消不得覆写已入库 S3');
  assert.equal(cancelH.getPipeline().backbone_stages.find(s => s.stage_code === 'S3').current_content.assets[0].name, '保留资产');
});

test('QIN-777 AC3/PM#3: workshop.html updateStepButtons 去伪存真（不按位置打假 done）与同源 stageSummary 校验', () => {
  const html = readText('web/pages/workshop.html');
  assert.doesNotMatch(html, /activeIdx !== -1 && idx < activeIdx/, 'workshop.html 不得再按步骤位置序号渲染假 done');
  assert.match(html, /function isStepDone\(stepKey, summary\)/, 'workshop.html 必须存在 isStepDone 真实阶段判定函数');
  assert.match(html, /event\.origin && event\.origin !== window\.location\.origin/, 'messageHandler 必须校验同源 origin');

  // 真实提取并执行 isStepDone 函数验证 5 个步骤（含第 5 步 storyboard 兜底）
  const fnMatch = html.match(/function isStepDone\(stepKey, summary\) \{[\s\S]*?\n      \}/);
  assert.ok(fnMatch, '可提取 isStepDone 函数体');
  const isStepDone = vm.runInNewContext(`(${fnMatch[0]})`);
  assert.equal(isStepDone('script', null), false, '摘要未到达时不得打假 done');
  assert.equal(isStepDone('script', { script: { status: 'pending', hasContent: false } }), false, 'S2 pending 无内容不得打 done');
  assert.equal(isStepDone('script', { script: { status: 'pending', hasContent: true } }), true, 'S2 有真实正文时显示 done');
  assert.equal(isStepDone('assets', { assets: { status: 'completed', hasContent: false } }), true, 'S3 completed 时显示 done');
  assert.equal(isStepDone('storyboard', { script: { status: 'completed', hasContent: true } }), false, '第 5 步 storyboard 缺失时安全兜底 false');
  assert.equal(isStepDone('storyboard', { storyboard: { status: 'pending', hasContent: true } }), true, '第 5 步 storyboard 有分镜内容时为 true');
});

function makeLegacyModeBPipeline({ scriptStatus = 'completed', scriptVersion = 2, scriptText = '旧后端已有剧本正文', assetsStatus = 'completed', assetsVersion = 2, assetsText = '' } = {}) {
  return {
    pipeline_id: 'ep-777-legacy',
    project_id: 'proj-777',
    title: '第 1 集：模式 B 旧后端兼容',
    seed: '雨夜旧港',
    prompt_library_id: 'episode',
    stages: [
      { stage: 'script', label: '剧本生成', status: scriptStatus, version: scriptVersion, result: { output_text: scriptText } },
      { stage: 'assets', label: '资产生成', status: assetsStatus, version: assetsVersion, result: assetsText ? { output_text: assetsText } : {} },
      { stage: 'video', label: '分镜脚本', status: 'pending', version: 1, result: {} },
      { stage: 'audio_compose', label: '视频脚本', status: 'pending', version: 1, result: {} },
    ],
    backbone_stages: [
      { stage_code: 'S1', stage_key: 'planning_outline', legacy_stage_key: 'script', status: 'pending', version: 1 },
      { stage_code: 'S2', stage_key: 'script_review', legacy_stage_key: 'script', status: scriptStatus, version: scriptVersion },
      { stage_code: 'S3', stage_key: 'assets_lookdev', legacy_stage_key: 'assets', status: assetsStatus, version: assetsVersion },
    ],
  };
}

test('QIN-777 R1 阻断1回归 & R2 N-1 回归：模式 B 旧后端 S3 completed/cancelled（含非空既有后端资产）提取不假报、本地草稿分键隔离可见且经普通 input/writeWorkspace 后不丢失', async () => {
  const existingBackendAssets = [
    { id: 'srv-1', name: '老船长', type: 'character', prompt: '后端原有角色', status: 'pending', preview: '' },
    { id: 'srv-2', name: '雾港灯塔', type: 'scene', prompt: '后端原有场景', status: 'pending', preview: '' },
  ];
  for (const lockedStatus of ['completed', 'cancelled']) {
    const h = createEpisodeModuleHarness({
      pipeline: makeLegacyModeBPipeline({
        assetsStatus: lockedStatus,
        assetsVersion: 5,
        assetsText: JSON.stringify({ assets: existingBackendAssets }),
      }),
      initialStorage: {
        'gwb_episode_workspace_v2:ep-777-legacy': JSON.stringify({
          scriptDraft: '雨夜旧港原草稿',
          scriptOutput: '旧后端已有剧本正文',
          assets: existingBackendAssets,
        }),
      },
      chatHandler: async (_url, body) => {
        if (body.prompt_item_id === 'episode_asset_character') {
          return { reply: JSON.stringify({ assets: [{ name: '铜钟匠新角', type: 'character', prompt: '油灯雨衣' }] }) };
        }
        if (body.prompt_item_id === 'episode_asset_scene') {
          return { reply: JSON.stringify({ assets: [{ name: '废弃船坞新景', type: 'scene', prompt: '暗夜海雾' }] }) };
        }
        return { reply: JSON.stringify({ assets: [{ name: '黄铜六分仪新物', type: 'prop', prompt: '复古铜灯' }] }) };
      },
      step: 'assets',
    });
    await h.flush();

    h.documentStub.dispatchClick(h.makeTarget({
      selectors: ['[data-assets-refresh]'],
      dataset: { assetsRefresh: '', pipelineId: 'ep-777-legacy' },
    }));
    await h.flush(25);

    const stageWrites = h.apiCalls.filter(c => c.method !== 'GET' && c.url.includes('/stages/'));
    assert.equal(stageWrites.length, 0, `模式 B S3 ${lockedStatus} 锁定下不得向后端发出任何阶段写请求`);
    assert.ok(
      h.toastHistory.every(msg => !msg.includes('保存到后端 S3') && !msg.includes('版本 v5')),
      `模式 B S3 ${lockedStatus} 锁定下 toast 历史绝不得假报保存到后端 S3 或冒充版本号，实际：${JSON.stringify(h.toastHistory)}`
    );
    assert.match(
      h.toastEl.textContent,
      /该旧流水线阶段状态已锁定，内容已保存在当前草稿或需迁移至 S1～S6 主舞台继续/,
      `模式 B S3 ${lockedStatus} 终态最终 toast 必须保留锁定提示`
    );
    assert.match(h.rootEl.innerHTML, /data-assets-local-draft-banner/, '资产区必须渲染持久的本地草稿未入库横幅');
    assert.match(
      h.rootEl.innerHTML,
      /data-assets-local-draft-banner[^>]*style="[^"]*background:\s*var\(--sf-surface[^"]*color:\s*var\(--sf-text[^"]*"[\s\S]*?<span[^>]*style="[^"]*color:\s*inherit;?[^"]*"/,
      'R3 N-3 护栏：资产草稿未入库横幅必须使用不透明 --sf-surface / --sf-text 主题 token 并在内层 span 显式声明 color: inherit，避免 light 主题下对比度失效'
    );
    assert.match(h.rootEl.innerHTML, /铜钟匠新角/, '模式 B 锁定提取后的新草稿角色必须在资产区 DOM 真实可见');
    assert.match(h.rootEl.innerHTML, /废弃船坞新景/, '模式 B 锁定提取后的新草稿场景必须在资产区 DOM 真实可见');
    assert.match(h.rootEl.innerHTML, /黄铜六分仪新物/, '模式 B 锁定提取后的新草稿道具必须在资产区 DOM 真实可见');

    let ws = JSON.parse(h.storage.getItem('gwb_episode_workspace_v2:ep-777-legacy'));
    assert.equal(ws.assetsLocalDraftOnly, true, '本地工作区必须标记 assetsLocalDraftOnly=true');
    assert.equal(ws.assetsLockedStatus, lockedStatus);
    assert.deepEqual(
      ws.localAssetsDraft.map(a => a.name),
      ['铜钟匠新角', '废弃船坞新景', '黄铜六分仪新物'],
      '未入库草稿必须保存在独立字段 localAssetsDraft'
    );
    assert.deepEqual(
      ws.assets.map(a => a.name),
      ['老船长', '雾港灯塔'],
      'local.assets 必须继续严格保持后端 S3 缓存镜像，不被草稿混写'
    );

    // 模拟一次普通 input（触发 updateInputData -> writeWorkspace）与一次 script-mode change
    h.documentStub.dispatchInput({
      value: '雨夜旧港原草稿新',
      dataset: {},
      matches: sel => sel.split(',').map(s => s.trim()).includes('[data-script-draft]'),
    });
    h.documentStub.dispatchChange({
      value: 'detail',
      dataset: {},
      matches: sel => sel.split(',').map(s => s.trim()).includes('[data-script-mode]'),
    });
    await h.flush(10);

    ws = JSON.parse(h.storage.getItem('gwb_episode_workspace_v2:ep-777-legacy'));
    assert.equal(ws.scriptDraft, '雨夜旧港原草稿新', '普通 input 的写盘必须生效');
    assert.equal(ws.assetsLocalDraftOnly, true);
    assert.deepEqual(
      ws.localAssetsDraft.map(a => a.name),
      ['铜钟匠新角', '废弃船坞新景', '黄铜六分仪新物'],
      '经过普通 input/writeWorkspace 后，localAssetsDraft 草稿必须完整留存不得被冲毁'
    );
    assert.deepEqual(
      ws.assets.map(a => a.name),
      ['老船长', '雾港灯塔'],
      '经过普通 input/writeWorkspace 后，local.assets 仍保持后端 S3 缓存镜像'
    );
    assert.match(h.rootEl.innerHTML, /铜钟匠新角/, '普通写盘并重渲染后新草稿资产仍须在资产区 DOM 可见');
  }
});

test('QIN-777 R1 阻断2回归：模式 B 旧后端 S2 completed/cancelled 终态锁定下生成剧本与按意见修改 0 写请求且不假报自动保存', async () => {
  for (const lockedStatus of ['completed', 'cancelled']) {
    const h = createEpisodeModuleHarness({
      pipeline: makeLegacyModeBPipeline({ scriptStatus: lockedStatus, scriptVersion: 2, scriptText: '后端原有 S2 剧本' }),
      initialStorage: {
        'gwb_episode_workspace_v2:ep-777-legacy': JSON.stringify({
          scriptDraft: '雨夜旧港新构思',
          scriptOutput: '后端原有 S2 剧本',
          history: [{ type: 'script-review', at: '2026-12-25', score: 72, status: 'failed', overallVerdict: '需加强冲突', problems: ['开场偏慢'], suggestions: ['提前引爆冲突'], priority: ['加强冲突'], dimensions: [] }],
          assets: [],
        }),
      },
      chatHandler: async (_url, body) => ({
        reply: body.message.includes('审核意见') ? '# 模式 B 锁定下按意见改稿正文' : '# 模式 B 锁定下新生成剧本正文',
      }),
      step: 'script',
    });
    await h.flush();

    // 1. 生成剧本
    h.documentStub.dispatchClick(h.makeTarget({
      selectors: ['[data-stage-start="script"]'],
      dataset: { stageStart: 'script', pipelineId: 'ep-777-legacy' },
    }));
    await h.flush(20);

    let stageWrites = h.apiCalls.filter(c => c.method !== 'GET' && c.url.includes('/stages/'));
    assert.equal(stageWrites.length, 0, `模式 B S2 ${lockedStatus} 生成剧本必须 0 阶段写请求`);
    assert.ok(
      h.toastHistory.every(msg => !msg.includes('自动保存')),
      `模式 B S2 ${lockedStatus} 生成剧本绝不得假报自动保存，实际：${JSON.stringify(h.toastHistory)}`
    );
    assert.match(h.toastEl.textContent, /已生成并保存在本地草稿，后端阶段已锁定未写入/);
    assert.match(h.toastEl.textContent, /该旧流水线阶段状态已锁定，内容已保存在当前草稿或需迁移至 S1～S6 主舞台继续/);
    assert.match(h.rootEl.innerHTML, /data-script-sync-banner="local_locked"/, '界面必须同步显示本地草稿未入库横幅');
    assert.match(h.rootEl.innerHTML, /模式 B 锁定下新生成剧本正文/, `模式 B S2 ${lockedStatus} 锁定下预览正文必须与横幅一致展示本地草稿正文`);

    // 2. 按意见修改剧本
    h.toastHistory.length = 0;
    h.documentStub.dispatchClick(h.makeTarget({
      selectors: ['[data-revise-script]'],
      dataset: { reviseScript: '', pipelineId: 'ep-777-legacy' },
    }));
    await h.flush(20);

    stageWrites = h.apiCalls.filter(c => c.method !== 'GET' && c.url.includes('/stages/'));
    assert.equal(stageWrites.length, 0, `模式 B S2 ${lockedStatus} 按意见修改必须 0 阶段写请求`);
    assert.ok(
      h.toastHistory.every(msg => !msg.includes('旧版本仍保留') && !msg.includes('自动保存')),
      `模式 B S2 ${lockedStatus} 按意见修改绝不得假报后端版本语义，实际：${JSON.stringify(h.toastHistory)}`
    );
    assert.match(h.toastEl.textContent, /已生成并保存在本地草稿，后端阶段已锁定未写入/);
    assert.match(h.rootEl.innerHTML, /模式 B 锁定下按意见改稿正文/, `模式 B S2 ${lockedStatus} 按意见修改后预览正文必须展示最新本地草稿`);
    assert.equal(h.getPipeline().stages.find(s => s.stage === 'script').version, 2, '后端 S2 版本号未被扰动');
  }
});

test('QIN-777 R1 阻断3回归：模式 A S3 PUT 提交窗口内取消必须中止请求、不覆写本地镜像且仅发一致取消提示', async () => {
  const originalAssets = [
    { id: 'keep-1', name: '老船长', type: 'character', prompt: '原有已入库角色', status: 'pending', preview: '' },
  ];
  let putSignalRef = null;
  let resolveSlowPut = null;
  const h = createEpisodeModuleHarness({
    pipeline: makeBackbonePipeline({
      s2Text: '已保存 S2 剧本',
      s2Version: 2,
      s2Status: 'completed',
      s3Assets: originalAssets,
      s3Version: 2,
      s3Status: 'completed',
    }),
    initialStorage: {
      'gwb_episode_workspace_v2:ep-777': JSON.stringify({
        scriptOutput: '已保存 S2 剧本',
        assets: originalAssets,
        assetsSyncedVersion: 2,
        assetsSyncedAt: 1700000000000,
      }),
    },
    chatHandler: async (_url, body) => {
      if (body.prompt_item_id === 'episode_asset_character') {
        return { reply: JSON.stringify({ assets: [{ name: '新角色A', type: 'character', prompt: '新提取角色' }] }) };
      }
      if (body.prompt_item_id === 'episode_asset_scene') {
        return { reply: JSON.stringify({ assets: [{ name: '新场景B', type: 'scene', prompt: '新提取场景' }] }) };
      }
      return { reply: JSON.stringify({ assets: [{ name: '新道具C', type: 'prop', prompt: '新提取道具' }] }) };
    },
    putHandler: async ({ stageCode, options }) => {
      assert.equal(stageCode, 'S3');
      putSignalRef = options.signal;
      return await new Promise((resolve, reject) => {
        resolveSlowPut = resolve;
        if (options.signal) {
          options.signal.addEventListener('abort', () => {
            const err = new Error('Aborted');
            err.name = 'AbortError';
            reject(err);
          }, { once: true });
        }
      });
    },
    step: 'assets',
  });
  await h.flush();

  // 发起资产提取并等待进入 PUT /stages/S3 慢网络提交窗口
  h.documentStub.dispatchClick(h.makeTarget({
    selectors: ['[data-assets-refresh]'],
    dataset: { assetsRefresh: '', pipelineId: 'ep-777' },
  }));
  await h.flush(20);
  assert.ok(putSignalRef, 'PUT /stages/S3 必须收到透传的 AbortSignal');
  assert.equal(putSignalRef.aborted, false, '取消前 signal 未中止');

  // 在 PUT 慢响应窗口内点击「取消本次请求」
  h.documentStub.dispatchClick(h.makeTarget({
    selectors: ['[data-chat-cancel]', '[data-chat-cancel="assetsChat"]'],
    dataset: { chatCancel: 'assetsChat', pipelineId: 'ep-777' },
  }));
  await h.flush(15);

  assert.equal(putSignalRef.aborted, true, '点击取消必须立即 abort 在途 PUT /stages/S3');
  assert.ok(
    h.toastHistory.every(msg => !msg.includes('保存到后端 S3')),
    `提交窗口取消后绝不得出现「保存到后端 S3」成功 toast，实际：${JSON.stringify(h.toastHistory)}`
  );
  const cancelToasts = h.toastHistory.filter(msg => msg.includes('已取消本次请求'));
  assert.equal(cancelToasts.length, 1, `取消落定提示必须唯一且不重复连发，实际：${JSON.stringify(h.toastHistory)}`);
  assert.match(cancelToasts[0], /已取消本次请求，已保存的版本不受影响/);

  // 后端与本地已同步镜像均保持原有版本 v2 与原有资产
  assert.equal(h.getPipeline().backbone_stages.find(s => s.stage_code === 'S3').version, 2);
  const ws = JSON.parse(h.storage.getItem('gwb_episode_workspace_v2:ep-777'));
  assert.equal(ws.assetsSyncedVersion, 2);
  assert.equal(ws.assetsSyncedAt, 1700000000000);
  assert.equal(ws.assets[0].name, '老船长');
  if (resolveSlowPut) resolveSlowPut({});
});

test('QIN-777 R1 阻断3加固：S3 回读校验必须核对字段内容而非仅长度，同长度但名称篡改时拒绝判成功', async () => {
  const h = createEpisodeModuleHarness({
    pipeline: makeBackbonePipeline({ s2Text: '已保存 S2 剧本', s2Version: 2, s2Status: 'completed', s3Assets: [], s3Version: 1 }),
    chatHandler: async (_url, body) => {
      if (body.prompt_item_id === 'episode_asset_character') {
        return { reply: JSON.stringify({ assets: [{ name: '沈青', type: 'character', prompt: '黑衣剑客' }] }) };
      }
      return { reply: JSON.stringify({ assets: [] }) };
    },
    putHandler: async ({ stageCode, currentPipeline }) => {
      const target = currentPipeline.backbone_stages.find(s => s.stage_code === stageCode);
      target.version += 1;
      // 模拟回读长度相同（1 项）但字段被篡改
      target.current_content = { assets: [{ id: 'tampered', name: '被篡改角色', type: 'character', prompt: '无关内容' }] };
      target.status = 'completed';
      return structuredClone(target);
    },
    step: 'assets',
  });
  await h.flush();

  h.documentStub.dispatchClick(h.makeTarget({
    selectors: ['[data-assets-refresh]'],
    dataset: { assetsRefresh: '', pipelineId: 'ep-777' },
  }));
  await h.flush(20);

  assert.ok(h.toastHistory.every(msg => !msg.includes('保存到后端 S3')), '回读字段不一致绝不得弹成功 toast');
  assert.match(h.toastEl.textContent, /后端 S3 资产回读校验不一致/);
});

test('QIN-777 R2 T-1 护栏回归：下游 PUT/GET 不监听 signal 且延迟正常 resolve、但在途期间切换剧集导致 isCurrent() 失效时，saveStageContent 后置 isCancelled() 必须拦截迟到响应不覆写本地镜像且不弹成功提示', async () => {
  const originalAssets = [
    { id: 'keep-1', name: '老船长', type: 'character', prompt: '原有已入库角色', status: 'pending', preview: '' },
  ];
  const ep1 = makeBackbonePipeline({
    s2Text: '已保存 S2 剧本',
    s2Version: 2,
    s2Status: 'completed',
    s3Assets: originalAssets,
    s3Version: 2,
    s3Status: 'completed',
  });
  const ep2 = makeBackbonePipeline({
    s2Text: '第 2 集剧本',
    s2Version: 1,
    s2Status: 'completed',
    s3Assets: [],
    s3Version: 1,
    s3Status: 'pending',
  });
  ep2.pipeline_id = 'ep-777-other';
  ep2.title = '第 2 集：切换目标集';

  let putSignalRef = null;
  let resolveNonCooperativePut = null;
  const h = createEpisodeModuleHarness({
    pipeline: ep1,
    pipelines: [ep1, ep2],
    initialStorage: {
      'gwb_episode_workspace_v2:ep-777': JSON.stringify({
        scriptOutput: '已保存 S2 剧本',
        assets: originalAssets,
        assetsSyncedVersion: 2,
        assetsSyncedAt: 1700000000000,
      }),
    },
    chatHandler: async (_url, body) => {
      if (body.prompt_item_id === 'episode_asset_character') {
        return { reply: JSON.stringify({ assets: [{ name: '迟到响应角色', type: 'character', prompt: '不应覆写镜像' }] }) };
      }
      return { reply: JSON.stringify({ assets: [] }) };
    },
    putHandler: async ({ stageCode, body, options, currentPipeline }) => {
      assert.equal(stageCode, 'S3');
      putSignalRef = options.signal;
      // 故意不监听 options.signal，模拟非协作式下游在延迟后正常 resolve
      return await new Promise(resolve => {
        resolveNonCooperativePut = () => {
          const target = currentPipeline.backbone_stages.find(s => s.stage_code === stageCode);
          target.version += 1;
          target.current_content = structuredClone(body.content);
          target.status = 'completed';
          resolve(structuredClone(target));
        };
      });
    },
    step: 'assets',
  });
  await h.flush();

  h.documentStub.dispatchClick(h.makeTarget({
    selectors: ['[data-assets-refresh]'],
    dataset: { assetsRefresh: '', pipelineId: 'ep-777' },
  }));
  await h.flush(20);
  assert.ok(resolveNonCooperativePut, '提取流程应已进入 PUT /stages/S3 在途窗口');
  assert.equal(putSignalRef?.aborted, false, '未点击取消前 signal.aborted 必须为 false');

  // 在 PUT 在途期间切换到另一集，仅使 isCurrent() 失效而不 abort signal
  h.documentStub.dispatchChange({
    value: 'ep-777-other',
    dataset: {},
    matches: sel => sel.split(',').map(s => s.trim()).includes('[data-pipeline-select]'),
  });
  await h.flush(5);
  assert.equal(putSignalRef?.aborted, false, '切换剧集走非 signal 代际/选中集失效路径，signal.aborted 仍为 false');

  // 让迟到的 PUT 正常 resolve（随后回读 GET 也会正常 resolve）
  resolveNonCooperativePut();
  await h.flush(20);

  assert.ok(
    h.toastHistory.every(msg => !msg.includes('保存到后端 S3')),
    `非 signal 代际失效的迟到 PUT 正常 resolve 后，绝不得触发「保存到后端 S3」成功提示，实际：${JSON.stringify(h.toastHistory)}`
  );
  const ws = JSON.parse(h.storage.getItem('gwb_episode_workspace_v2:ep-777'));
  assert.equal(ws.assetsSyncedVersion, 2, '迟到响应不得推进本地已同步版本号');
  assert.equal(ws.assetsSyncedAt, 1700000000000, '迟到响应不得更新本地同步时间戳');
  assert.deepEqual(ws.assets.map(a => a.name), ['老船长'], '迟到响应不得覆写 ep-777 的本地已保存资产镜像');
});
