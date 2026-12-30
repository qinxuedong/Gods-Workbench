/**
 * Copyright 2026 qinxuedong (Gods-Workbench Authors)
 * SPDX-License-Identifier: FSL-1.1-Apache-2.0
 */

import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import vm from 'node:vm';
import {
  REPO_ROOT,
  getEpisodePipelineScriptPaths,
  getProductionControllerScriptPaths,
  runEpisodePipelineBundle,
  runProductionControllerBundle,
} from './production-bundle-harness.mjs';

const EXPECTED_PRODUCTION_MODULES = [
  'backboneHelpers',
  'conflictModal',
  'episodeModal',
  'orchestration',
  'reviewGate',
  'routing',
  's5s6Media',
  's5s6Tasks',
  'sceneCatalog',
  'stageEditor',
  'stageView',
  'state',
  'timeline',
  'timelineLut',
];

const EXPECTED_EPISODE_MODULES = [
  'assetsActions',
  'assetsExtract',
  'assetsView',
  'chatLock',
  'loader',
  'prompts',
  'scriptActions',
  'scriptView',
  'stagePersist',
  'stageSync',
  'state',
  'storyboardActions',
  'storyboardCards',
  'storyboardView',
  'videoActions',
  'videoContext',
  'videoView',
];

const EXPECTED_WORKBENCH_PRODUCTION_KEYS = [
  'addReviewComment',
  'addScene',
  'adoptStageDraft',
  'applyTimelineClipLut',
  'bindCurrentShot',
  'bindProductionContext',
  'buildCanvasRefineUrl',
  'cancelOrchestration',
  'clearTimelineClipLut',
  'closeConflictModal',
  'closeNewEpisodeModal',
  'dispose',
  'exportCurrentStage',
  'exportMasterVideo',
  'extractS4Shots',
  'filterVideoProviders',
  'generateAnimatic',
  'getState',
  'handleCreateEpisode',
  'initRouting',
  'loadLatestExportColdRead',
  'loadLutAssets',
  'loadReviewForCurrentShot',
  'loadTimelineManifest',
  'loadVideoModels',
  'loadVideoTasksColdRead',
  'nextProject',
  'openConflictModal',
  'openCurrentShotInCanvas',
  'openEpisode',
  'openInCanvas',
  'openNewEpisodeModal',
  'pauseOrchestration',
  'playTimeline',
  'pollOrchestrationStatus',
  'prevProject',
  'rebind',
  'regenerateCurrentShot',
  'reloadBus',
  'renderL0Overview',
  'renderNotIntegratedState',
  'renderOrchestrationBar',
  'renderReviewPanel',
  'renderS5S6Panels',
  'renderSceneCatalog',
  'renderShots',
  'renderStageEditor',
  'renderStageRail',
  'renderStageS4ShotsPanel',
  'renderTimelineLutPanel',
  'renderViewVisibility',
  'requestCloseNewEpisodeModal',
  'resolveConflict',
  'resumeOrchestration',
  'saveCurrentStage',
  'selectCatalogShot',
  'selectEpisode',
  'selectEpisodeTab',
  'selectScene',
  'selectShot',
  'selectStage',
  'selectTimelineClip',
  'setFocal',
  'startOrchestration',
  'startOrchestrationPolling',
  'stopOrchestrationPolling',
  'stopS5TaskPolling',
  'stopTimeline',
  'submitI2vVideoTask',
  'submitReviewDecision',
  'submitSingleShotGenerate',
  'switchProject',
  'syncPracticalIframe',
  'toggleCrossStageConfig',
  'toggleS4ShotsPanel',
  'toggleSceneCard',
  'triggerGenerate',
  'updateTimelineLutIntensity',
];

function makeEl(id = '', extra = {}) {
  const attrs = new Map();
  const classes = new Set();
  const listeners = new Map();
  return {
    id,
    tagName: 'DIV',
    value: '',
    textContent: '',
    innerHTML: '',
    hidden: false,
    disabled: false,
    open: false,
    isConnected: true,
    dataset: {},
    style: {},
    children: [],
    parentElement: null,
    classList: {
      add: (...c) => c.forEach(x => classes.add(x)),
      remove: (...c) => c.forEach(x => classes.delete(x)),
      toggle: (c, f) => {
        const next = f === undefined ? !classes.has(c) : Boolean(f);
        if (next) classes.add(c);
        else classes.delete(c);
        return next;
      },
      contains: c => classes.has(c),
    },
    setAttribute: (k, v) => attrs.set(k, String(v)),
    getAttribute: k => (attrs.has(k) ? attrs.get(k) : null),
    removeAttribute: k => attrs.delete(k),
    addEventListener: (t, fn) => {
      const list = listeners.get(t) || [];
      list.push(fn);
      listeners.set(t, list);
    },
    removeEventListener: () => {},
    querySelector: () => null,
    querySelectorAll: () => [],
    closest: () => null,
    matches: () => false,
    appendChild(child) {
      this.children.push(child);
      return child;
    },
    showModal() {
      this.open = true;
    },
    close() {
      this.open = false;
    },
    focus() {},
    ...extra,
  };
}

function createDeferred() {
  let resolve;
  let reject;
  const promise = new Promise((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

test('AC2: HTML 真实 <script src> 清单完整包含 18+14 子模块且按依赖顺序位于薄入口之前', () => {
  const prodScripts = getProductionControllerScriptPaths();
  assert.equal(prodScripts[0], 'web/js/modules/episode-pipeline/episode-backbone.js');
  assert.equal(prodScripts[prodScripts.length - 1], 'web/js/controllers/production-controller.js');
  assert.equal(prodScripts.length, 16, 'production.html 应加载 backbone + 14 子模块 + 薄控制器');
  for (const rel of prodScripts) {
    assert.ok(fs.existsSync(path.join(REPO_ROOT, rel)), `production.html 引用脚本必须存在: ${rel}`);
  }

  const epScripts = getEpisodePipelineScriptPaths();
  assert.equal(epScripts[0], 'web/js/modules/episode-pipeline/episode-backbone.js');
  assert.equal(epScripts[epScripts.length - 1], 'web/js/modules/episode-pipeline.js');
  assert.equal(epScripts.length, 19, 'episode-pipeline.html 应加载 18 子模块 + 薄入口');
  for (const rel of epScripts) {
    assert.ok(fs.existsSync(path.join(REPO_ROOT, rel)), `episode-pipeline.html 引用脚本必须存在: ${rel}`);
  }
});

test('AC1: production.html 真实脚本清单加载后完整导出 78 个 WorkbenchProduction 公开键且真实方法接线可用', () => {
  const byId = new Map();
  const getEl = id => {
    if (!byId.has(id)) byId.set(id, makeEl(id));
    return byId.get(id);
  };
  const doc = {
    readyState: 'complete',
    documentElement: makeEl('html'),
    body: makeEl('body'),
    getElementById: getEl,
    querySelector: sel => (sel === '#productionWorkspace' ? getEl('productionWorkspace') : null),
    querySelectorAll: () => [],
    addEventListener: () => {},
    removeEventListener: () => {},
    createElement: tag => makeEl(tag),
  };
  const win = {
    document: doc,
    location: {
      origin: 'http://127.0.0.1:2077',
      pathname: '/static/pages/production.html',
      search: '?project_id=proj-split',
      href: 'http://127.0.0.1:2077/static/pages/production.html?project_id=proj-split',
    },
    history: { replaceState: () => {} },
    localStorage: { getItem: () => null, setItem: () => {}, removeItem: () => {} },
    addEventListener: () => {},
    removeEventListener: () => {},
    fetch: async () => ({ ok: true, status: 200, json: async () => ({ projects: [], pipelines: [] }) }),
    URL,
    URLSearchParams,
    AbortController,
    setTimeout,
    clearTimeout,
    console,
  };
  win.window = win;
  const beforeKeys = new Set(Object.keys(win));
  const ctx = vm.createContext(win);
  runProductionControllerBundle(ctx);

  assert.deepEqual(
    Object.keys(win.GW.internal.productionModules).sort(),
    EXPECTED_PRODUCTION_MODULES,
    'productionModules 注册键集合必须与 PM 确认的 14 子模块一致',
  );
  assert.deepEqual(
    Object.keys(win.WorkbenchProduction).sort(),
    EXPECTED_WORKBENCH_PRODUCTION_KEYS,
    'window.WorkbenchProduction 公开 API 必须完整保持 78 键零缺失',
  );
  for (const key of EXPECTED_WORKBENCH_PRODUCTION_KEYS) {
    assert.equal(typeof win.WorkbenchProduction[key], 'function', `WorkbenchProduction.${key} 必须是函数`);
  }

  const addedKeys = Object.keys(win).filter(k => !beforeKeys.has(k));
  const allowed = new Set(['GW', 'GWEpisodeBackbone', 'WorkbenchProduction']);
  for (const key of addedKeys) {
    assert.ok(allowed.has(key), `不得新增非白名单 window 全局键: ${key}`);
  }

  // 真实跨模块方法接线校验（防止子模块漏挂或空壳转发）
  assert.doesNotThrow(() => win.WorkbenchProduction.renderStageEditor());
  assert.doesNotThrow(() => win.WorkbenchProduction.renderL0Overview());
  assert.doesNotThrow(() => win.WorkbenchProduction.renderS5S6Panels());
  assert.doesNotThrow(() => win.WorkbenchProduction.selectEpisodeTab('overview'));
  assert.doesNotThrow(() => win.WorkbenchProduction.exportCurrentStage());
  assert.doesNotThrow(() => win.WorkbenchProduction.openCurrentShotInCanvas());
  const refineUrl = win.WorkbenchProduction.buildCanvasRefineUrl({ shotId: 'shot-1' });
  assert.equal(typeof refineUrl, 'string');
  assert.ok(refineUrl.includes('shot_id=shot-1') || refineUrl.includes('shot-1'));

  win.WorkbenchProduction.dispose();
});

test('AC1: episode-pipeline.html 真实脚本清单加载后 18 模块职责纯化且事件/跨模块真实接线闭环', async () => {
  const parentMessages = [];
  const docListeners = new Map();
  const winListeners = new Map();
  const replacedUrls = [];
  const apiCalls = [];
  const detailDialog = makeEl('assetDetailDialog', {
    querySelector(sel) {
      if (sel === '[data-asset-detail-field="name"]') return { value: '青霜剑·改', focus() {} };
      if (sel === '[data-asset-detail-field="prompt"]') return { value: '寒铁古剑特写提示词' };
      if (sel === '[data-asset-detail-field="type"]') return { value: 'prop' };
      return null;
    },
  });
  const byId = new Map([
    ['assetDetailDialog', detailDialog],
    ['assetImageDialog', makeEl('assetImageDialog')],
    ['episodePipeline', makeEl('episodePipeline')],
    ['episodeToast', makeEl('episodeToast')],
  ]);
  const doc = {
    readyState: 'complete',
    documentElement: makeEl('html'),
    body: makeEl('body'),
    getElementById: id => byId.get(id) || makeEl(id),
    querySelector: sel => {
      if (sel === '#assetDetailDialog') return detailDialog;
      if (sel === '#episodePipeline') return byId.get('episodePipeline');
      if (sel === '#episodeToast') return byId.get('episodeToast');
      return makeEl(sel);
    },
    querySelectorAll: () => [],
    addEventListener: (type, fn) => {
      const list = docListeners.get(type) || [];
      list.push(fn);
      docListeners.set(type, list);
    },
    removeEventListener: () => {},
    createElement: tag => makeEl(tag),
  };
  const win = {
    document: doc,
    location: {
      origin: 'http://127.0.0.1:2077',
      pathname: '/static/embeds/episode-pipeline.html',
      search: '?embedded=1&project_id=proj-split',
      href: 'http://127.0.0.1:2077/static/embeds/episode-pipeline.html?embedded=1&project_id=proj-split',
    },
    parent: { postMessage: (msg, origin) => parentMessages.push({ msg, origin }) },
    history: {
      state: null,
      replaceState: (_s, _t, url) => replacedUrls.push(String(url)),
    },
    CSS: { escape: s => String(s) },
    localStorage: {
      _map: new Map(),
      getItem(k) { return this._map.has(k) ? this._map.get(k) : null; },
      setItem(k, v) { this._map.set(k, String(v)); },
      removeItem(k) { this._map.delete(k); },
    },
    Workspace: {
      api: async url => {
        apiCalls.push(String(url));
        return { projects: [], pipelines: [], providers: [], items: [] };
      },
      escapeHtml: s => String(s ?? ''),
      dateTime: () => '2026-12-30',
    },
    addEventListener: (type, fn) => {
      const list = winListeners.get(type) || [];
      list.push(fn);
      winListeners.set(type, list);
    },
    removeEventListener: () => {},
    URL,
    URLSearchParams,
    AbortController,
    setTimeout: () => 1,
    clearTimeout: () => {},
    requestAnimationFrame: fn => {
      fn();
      return 1;
    },
    console,
  };
  win.window = win;
  const beforeKeys = new Set(Object.keys(win));
  const ctx = vm.createContext(win);
  runEpisodePipelineBundle(ctx);

  // 1. 模块注册键集合与职责纯化检查
  const epMods = win.GW.internal.episodeModules;
  assert.deepEqual(
    Object.keys(epMods).sort(),
    EXPECTED_EPISODE_MODULES,
    'episodeModules 注册键集合必须与 PM 确认的 17 工厂（+ backbone 共 18 子模块）一致',
  );
  const stateProbe = epMods.state({ state: {} });
  assert.equal('promptItem' in stateProbe, false, 'episode-state 不得重复导出 promptItem');
  const cardsProbe = epMods.storyboardCards({ STAGES: [], esc: s => s });
  assert.equal('generateOutline' in cardsProbe, false, 'episode-storyboard-cards 不得混入 LLM 生成动作');
  const lockProbe = epMods.chatLock({ state: { pipelines: [] } });
  assert.equal('openAssetDetail' in lockProbe, false, 'episode-chat-lock 不得混入资产弹窗 CRUD');
  assert.equal('switchStep' in lockProbe, false, 'episode-chat-lock 不得混入步骤导航');
  const sbActionsProbe = epMods.storyboardActions({});
  assert.equal(typeof sbActionsProbe.generateOutline, 'function');
  assert.equal(typeof sbActionsProbe.splitShots, 'function');
  assert.equal(typeof sbActionsProbe.reviseStoryboard, 'function');
  assert.equal(typeof sbActionsProbe.completeStoryboard, 'function');

  // 2. window 白名单
  const addedKeys = Object.keys(win).filter(k => !beforeKeys.has(k));
  const allowed = new Set(['GW', 'GWEpisodeBackbone', 'GWEpisodePipeline', 'switchStep']);
  for (const key of addedKeys) {
    assert.ok(allowed.has(key), `不得新增非白名单 window 全局键: ${key}`);
  }

  // 3. switchStep 真实状态/URL/postMessage 行为闭环
  parentMessages.length = 0;
  replacedUrls.length = 0;
  win.switchStep('assets', { silentParent: true });
  assert.equal(win.GWEpisodePipeline.getState().activeStep, 'assets');
  assert.ok(replacedUrls.some(u => u.includes('step=assets')));
  assert.equal(parentMessages.length, 0, 'silentParent=true 不得向父页面回发 postMessage');
  win.switchStep('video');
  assert.equal(win.GWEpisodePipeline.getState().activeStep, 'video');
  assert.equal(parentMessages.length, 1, '主动切换步骤必须通知父页面一次');
  assert.equal(parentMessages[0].msg.type, 'episode-step-changed');

  // 4. 真实跨模块事件接线：change [data-video-context-canvas] → changeVideoContextCanvas
  const changeHandlers = docListeners.get('change') || [];
  assert.ok(changeHandlers.length > 0, '薄入口必须注册 document change 监听器');
  assert.doesNotThrow(() => {
    for (const fn of changeHandlers) {
      fn({
        target: {
          value: 'canvas-99',
          matches: sel => sel === '[data-video-context-canvas]',
        },
      });
    }
  }, '触发 [data-video-context-canvas] 变更时 changeVideoContextCanvas 接线不得抛错');

  // 5. 真实跨模块消息接线：gw:production-sync-stage → applyEmbeddedTheme + resolveStageVersion + loadPipelines
  const pipelineObj = {
    pipeline_id: 'pipe-1',
    project_id: 'proj-split',
    stages: [{ stage: 'assets', version: 1, status: 'draft', result: {} }],
    backbone_stages: [{ stage_code: 'S3', version: 1, status: 'draft', current_content: {} }],
  };
  win.GWEpisodePipeline.setPipelines([pipelineObj], 'pipe-1');
  const apiCountBefore = apiCalls.length;
  const msgHandlers = winListeners.get('message') || [];
  assert.ok(msgHandlers.length > 0, '薄入口必须注册 window message 监听器');
  for (const fn of msgHandlers) {
    fn({
      origin: 'http://127.0.0.1:2077',
      data: {
        type: 'gw:production-sync-stage',
        theme: 'light',
        projectId: 'proj-split',
        pipelineId: 'pipe-1',
        step: 'assets',
        version: 5,
      },
    });
  }
  assert.equal(doc.documentElement.getAttribute('data-theme'), 'light', 'gw:production-sync-stage 必须同步主题');
  assert.ok(apiCalls.length > apiCountBefore, 'incomingVersion > localVersion 必须经 resolveStageVersion 触发静默刷新');

  // 6. 真实资产详情弹窗跨模块接线：dblclick [data-asset-card] → openAssetDetail → saveAssetDetail
  const wsKey = 'gwb_episode_workspace_v2:pipe-1';
  win.localStorage.setItem(
    wsKey,
    JSON.stringify({
      assets: [{ id: 'asset-1', name: '青霜剑', type: 'prop', prompt: '旧提示词', status: 'pending', preview: '' }],
    }),
  );
  const dblHandlers = docListeners.get('dblclick') || [];
  for (const fn of dblHandlers) {
    fn({
      target: {
        closest: sel =>
          sel === '[data-asset-card]'
            ? { dataset: { pipelineId: 'pipe-1', assetId: 'asset-1' } }
            : null,
      },
    });
  }
  assert.equal(detailDialog.open, true, '双击资产卡片必须通过 assetsActions.openAssetDetail 打开详情弹窗');
  const clickHandlers = docListeners.get('click') || [];
  for (const fn of clickHandlers) {
    fn({
      target: {
        closest: sel =>
          sel === 'button'
            ? {
                dataset: {},
                closest: () => null,
                matches: s => s === '[data-asset-detail-save]',
              }
            : null,
      },
    });
  }
  await new Promise(r => setImmediate(r));
  assert.equal(detailDialog.open, false, '点击保存后 assetsActions.saveAssetDetail 应关闭弹窗');
  const savedWs = JSON.parse(win.localStorage.getItem(wsKey));
  assert.equal(savedWs.assets[0].name, '青霜剑·改', '资产详情修改必须真实落盘');
});

test('异步风险矩阵：慢响应未落定不提前就绪、dispose 取消与跨 rebind 乱序响应丢弃', async () => {
  const byId = new Map();
  const getEl = id => {
    if (!byId.has(id)) byId.set(id, makeEl(id));
    return byId.get(id);
  };
  const doc = {
    readyState: 'complete',
    documentElement: makeEl('html'),
    body: makeEl('body'),
    getElementById: getEl,
    querySelector: sel => (sel === '#productionWorkspace' ? getEl('productionWorkspace') : null),
    querySelectorAll: () => [],
    addEventListener: () => {},
    removeEventListener: () => {},
    createElement: tag => makeEl(tag),
  };

  let providersRound = 0;
  const slowRound1 = createDeferred();
  const win = {
    document: doc,
    location: {
      origin: 'http://127.0.0.1:2077',
      pathname: '/static/pages/production.html',
      search: '?project_id=proj-async',
      href: 'http://127.0.0.1:2077/static/pages/production.html?project_id=proj-async',
    },
    history: { replaceState: () => {} },
    localStorage: { getItem: () => null, setItem: () => {}, removeItem: () => {} },
    addEventListener: () => {},
    removeEventListener: () => {},
    fetch: async url => {
      const u = String(url);
      if (u.includes('/api/providers')) {
        providersRound += 1;
        if (providersRound === 1) return slowRound1.promise;
        return {
          ok: true,
          status: 200,
          json: async () => ({
            providers: [
              {
                provider_id: 'fresh-video',
                name: 'Fresh Video',
                video_protocol: 'kling_cli',
                video_models: ['fresh-model-v2'],
                enabled: true,
              },
            ],
          }),
        };
      }
      if (u.includes('/api/projects/')) {
        return { ok: true, status: 200, json: async () => ({ project: { project_id: 'proj-async', name: 'Async Test' } }) };
      }
      return { ok: true, status: 200, json: async () => ({ projects: [{ project_id: 'proj-async', name: 'Async Test' }], pipelines: [] }) };
    },
    URL,
    URLSearchParams,
    AbortController,
    setTimeout,
    clearTimeout,
    console,
  };
  win.window = win;
  const ctx = vm.createContext(win);
  runProductionControllerBundle(ctx);

  const api = win.WorkbenchProduction;
  const firstCall = api.loadVideoModels();
  await new Promise(r => setTimeout(r, 60));
  assert.equal(api.getState().videoModelOptions.length, 0, '慢响应落定前不得提前写入 videoModelOptions');

  api.dispose();
  api.rebind();
  const secondOpts = await api.loadVideoModels();
  assert.equal(secondOpts.some(o => o.model === 'fresh-model-v2'), true, 'rebind 后新代际请求应正常落盘');

  slowRound1.resolve({
    ok: true,
    status: 200,
    json: async () => ({
      providers: [
        {
          provider_id: 'stale-video',
          name: 'Stale Video',
          video_protocol: 'kling_cli',
          video_models: ['stale-model-v1'],
          enabled: true,
        },
      ],
    }),
  });
  await firstCall;
  assert.equal(
    api.getState().videoModelOptions.some(o => o.model === 'stale-model-v1'),
    false,
    'dispose 前发起的迟到响应不得覆盖 rebind 后的新代际状态',
  );
  assert.equal(
    api.getState().videoModelOptions.some(o => o.model === 'fresh-model-v2'),
    true,
    '新代际状态必须保持完整',
  );
  api.dispose();
});
