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
