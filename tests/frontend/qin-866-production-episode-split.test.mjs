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
  EPISODE_PIPELINE_SCRIPT_PATHS,
  PRODUCTION_CONTROLLER_SCRIPT_PATHS,
  REPO_ROOT,
  runEpisodePipelineBundle,
  runProductionControllerBundle,
} from './production-bundle-harness.mjs';

function extractScriptSrcs(htmlRelPath) {
  const html = fs.readFileSync(path.join(REPO_ROOT, htmlRelPath), 'utf8');
  return [...html.matchAll(/<script\s+[^>]*src="([^"]+)"/g)].map(m => m[1].split('?')[0]);
}

function makeEl(id = '') {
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
    appendChild(child) {
      this.children.push(child);
      return child;
    },
    focus() {},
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

test('AC2: production.html 与 embeds/episode-pipeline.html 严格按依赖顺序通过经典 <script src> 加载全部子模块', () => {
  const prodSrcs = extractScriptSrcs('web/pages/production.html');
  const expectedProdSrcs = PRODUCTION_CONTROLLER_SCRIPT_PATHS.map(p => `/static/${p.slice('web/'.length)}`);
  let lastIdx = -1;
  for (const expected of expectedProdSrcs) {
    const idx = prodSrcs.indexOf(expected);
    assert.ok(idx > lastIdx, `production.html 缺少或乱序加载脚本: ${expected}`);
    lastIdx = idx;
  }

  const epSrcs = extractScriptSrcs('web/embeds/episode-pipeline.html');
  const expectedEpSrcs = EPISODE_PIPELINE_SCRIPT_PATHS.map(p => `/static/${p.slice('web/'.length)}`);
  lastIdx = -1;
  for (const expected of expectedEpSrcs) {
    const idx = epSrcs.indexOf(expected);
    assert.ok(idx > lastIdx, `episode-pipeline.html 缺少或乱序加载脚本: ${expected}`);
    lastIdx = idx;
  }
});

test('AC1: production-controller 拆解后同步挂载 WorkbenchProduction 与 GWEpisodeBackbone 且零新增 window.* 污染', () => {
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

  assert.equal(typeof win.GWEpisodeBackbone?.extractBackboneStages, 'function');
  assert.equal(typeof win.GWEpisodeBackbone?.normalizeStageCode, 'function');
  assert.equal(typeof win.WorkbenchProduction?.dispose, 'function');
  assert.equal(typeof win.WorkbenchProduction?.rebind, 'function');
  assert.equal(typeof win.WorkbenchProduction?.selectStage, 'function');
  assert.equal(typeof win.WorkbenchProduction?.filterVideoProviders, 'function');
  assert.equal(Object.keys(win.GW.internal.productionModules).length, 14);

  const addedKeys = Object.keys(win).filter(k => !beforeKeys.has(k));
  const allowed = new Set(['GW', 'GWEpisodeBackbone', 'WorkbenchProduction']);
  for (const key of addedKeys) {
    assert.ok(allowed.has(key), `不得新增非白名单 window 全局键: ${key}`);
  }
  win.WorkbenchProduction.dispose();
});

test('AC1: episode-pipeline 拆解后同步挂载 GWEpisodePipeline、GWEpisodeBackbone、switchStep 且零新增 window.* 污染', () => {
  const parentMessages = [];
  const doc = {
    readyState: 'complete',
    documentElement: makeEl('html'),
    body: makeEl('body'),
    getElementById: id => makeEl(id),
    querySelector: () => makeEl('root'),
    querySelectorAll: () => [],
    addEventListener: () => {},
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
    history: { replaceState: () => {} },
    CSS: { escape: s => String(s) },
    localStorage: { getItem: () => null, setItem: () => {}, removeItem: () => {} },
    Workspace: {
      api: async () => ({ projects: [], pipelines: [], providers: [], items: [] }),
      escapeHtml: s => String(s ?? ''),
      dateTime: () => '2026-12-30',
    },
    addEventListener: () => {},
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

  assert.equal(typeof win.GWEpisodeBackbone?.extractBackboneStages, 'function');
  assert.equal(typeof win.GWEpisodeBackbone?.normalizeStageCode, 'function');
  assert.equal(typeof win.GWEpisodePipeline?.switchStep, 'function');
  assert.equal(typeof win.GWEpisodePipeline?.saveStageContent, 'function');
  assert.equal(typeof win.switchStep, 'function');
  assert.equal(Object.keys(win.GW.internal.episodeModules).length, 16);

  const addedKeys = Object.keys(win).filter(k => !beforeKeys.has(k));
  const allowed = new Set(['GW', 'GWEpisodeBackbone', 'GWEpisodePipeline', 'switchStep']);
  for (const key of addedKeys) {
    assert.ok(allowed.has(key), `不得新增非白名单 window 全局键: ${key}`);
  }

  parentMessages.length = 0;
  win.switchStep('assets', { silentParent: true });
  assert.equal(parentMessages.length, 0, 'silentParent=true 不得向父页面回发 postMessage');
  win.switchStep('assets');
  assert.equal(parentMessages.length, 1, '主动切换步骤必须通知父页面一次');
  assert.equal(parentMessages[0].msg.type, 'episode-step-changed');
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

  // 旧代际迟到返回：不得覆盖新代际状态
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
