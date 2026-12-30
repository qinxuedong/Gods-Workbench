/**
 * Copyright 2026 qinxuedong (Gods-Workbench Authors)
 * SPDX-License-Identifier: FSL-1.1-Apache-2.0
 */

import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import {
  readEpisodePipelineBundle,
  readProductionControllerBundle,
} from './production-bundle-harness.mjs';

const REPO_ROOT = path.resolve(import.meta.dirname, '..', '..');
const ORIGIN = 'http://127.0.0.1:2084';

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
    open: false,
    src: 'about:blank',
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
      if (k === 'src') el.src = String(v);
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
    remove() {
      if (el.parentElement) {
        const idx = el.parentElement.children.indexOf(el);
        if (idx >= 0) el.parentElement.children.splice(idx, 1);
      }
    },
    closest() { return null; },
    contains(node) {
      return node === el || el.children.some(c => c === node || (c.contains && c.contains(node)));
    },
    insertAdjacentHTML(_pos, html) { el.innerHTML += String(html || ''); },
    appendChild(child) {
      child.parentElement = el;
      el.children.push(child);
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
      const walk = node => {
        for (const child of node.children || []) {
          if (matchesSelector(child, selector)) results.push(child);
          walk(child);
        }
      };
      walk(el);
      return results;
    }
  };
  return el;
}

function matchesSelector(el, selector) {
  if (!el || !selector) return false;
  if (selector.startsWith('#')) return el.id === selector.slice(1);
  if (selector.startsWith('.')) return el.classList.contains(selector.slice(1));
  const attrMatch = selector.match(/^\[([^=\]]+)(?:="([^"]*)")?\]$/);
  if (attrMatch) {
    const val = el.getAttribute(attrMatch[1]);
    return attrMatch[2] === undefined ? val !== null : val === attrMatch[2];
  }
  return false;
}

function makePipeline(overrides = {}) {
  return {
    pipeline_id: 'pipe-ep1',
    project_id: 'proj-1',
    episode_number: 1,
    episode_title: '第一集：启程',
    status: 'draft',
    backbone_stages: [
      { stage_code: 'S1', title: '策划大纲', version: 1, status: 'draft', current_content: { text: '大纲正文' } },
      { stage_code: 'S2', title: '剧本审校', version: 1, status: 'not_started', current_content: { text: '' } },
      { stage_code: 'S3', title: '资产定妆', version: 1, status: 'not_started', current_content: { text: '', assets: [] } },
      { stage_code: 'S4', title: '分镜设计', version: 1, status: 'not_started', current_content: { text: '' } },
      { stage_code: 'S5', title: '样片与 I2V', version: 1, status: 'not_started', current_content: { text: '' } },
      { stage_code: 'S6', title: '时间线与母带', version: 1, status: 'not_started', current_content: { text: '' } }
    ],
    production_context: { episodes: [] },
    ...overrides
  };
}

function createProductionHost({ urlSearch = '?project_id=proj-1', fetchImpl }) {
  const byId = new Map();
  const stageButtons = [];
  const postedToIframe = [];
  const windowListeners = new Map();
  const replacedUrls = [];

  const register = (tag, id) => {
    const el = createFakeElement(tag, id);
    byId.set(id, el);
    return el;
  };

  const rail = register('div', 'productionStageRail');
  for (const code of ['L0', 'S1', 'S2', 'S3', 'S4', 'S5', 'S6']) {
    const btn = register('button', `stageBtn_${code}`);
    btn.setAttribute('data-production-stage', code);
    const ver = createFakeElement('span');
    ver.setAttribute('data-stage-ver', code);
    const st = createFakeElement('span');
    st.setAttribute('data-stage-status', code);
    btn.appendChild(ver);
    btn.appendChild(st);
    rail.appendChild(btn);
    stageButtons.push(btn);
  }

  register('span', 'l0EpisodeCountBadge');
  register('span', 'currentProjectDisplayTitle');
  register('span', 'prodStageReadout');
  register('div', 'productionBusList');
  register('aside', 'sceneCatalogDeck');
  register('span', 'catalogEpisodeTag');
  register('div', 'catalogEpisodePills');
  register('div', 'sceneCatalogList');
  register('div', 'shotTrackList');
  register('span', 'timelinePlaybackStatus');
  register('div', 'productionReviewPanel');
  const statusDot = register('span', 'currentShotStatusDot');
  statusDot.classList.add('bg-slate-500/60');
  const monitorParent = createFakeElement('div', 'monitorViewportFrame');
  const mainImg = register('img', 'mainMonitorImage');
  monitorParent.appendChild(mainImg);
  const titleRow = createFakeElement('div', 'monitorHeaderRow');
  const shotTitle = register('span', 'currentShotTitle');
  titleRow.appendChild(shotTitle);
  register('span', 'monitorShotMetaReadout');
  register('textarea', 'shotPromptInput');
  register('div', 'timelineLutPanel');

  const l0Section = register('section', 'productionL0OverviewSection');
  register('h2', 'l0ProjectTitle');
  register('p', 'l0ProjectSubtitle');
  register('span', 'episodesTotalCountTag');
  register('div', 'episodesGrid');
  register('button', 'l0CreateEpisodeBtn');

  const practicalSection = register('section', 'productionStagePracticalSection');
  practicalSection.hidden = true;
  const casDrawer = register('details', 'productionStageCasDrawer');
  casDrawer.open = false;
  register('section', 'productionStageBackbonePanel');
  const iframe = register('iframe', 'productionPipelineIframe');
  iframe.contentWindow = {
    postMessage(msg, targetOrigin) {
      postedToIframe.push({ msg, targetOrigin });
    }
  };

  const s5s6Section = register('section', 'productionS5S6Workspace');
  s5s6Section.hidden = true;
  const emptyBanner = register('div', 'productionS5S6EmptyBanner');
  emptyBanner.hidden = true;
  register('div', 'productionS5S6TaskSlot');

  const modal = register('div', 'newEpisodeModal');
  modal.hidden = true;
  register('div', 'newEpisodeModalDialog');
  register('input', 'newEpisodeTitle');
  register('textarea', 'newEpisodeSeed');
  const formError = register('div', 'newEpisodeError');
  formError.hidden = true;
  register('button', 'btnSubmitEpisode');
  register('button', 'newEpisodeCancelBtn');

  register('h3', 'stageEditorTitle');
  register('span', 'stageVersionBadge');
  register('span', 'stageStatusBadge');
  register('span', 'stageStaleBadge');
  register('textarea', 'stageContentEditor');
  register('input', 'stageEditSummary');
  register('span', 'stageSaveStatus');
  register('span', 'orchStatusReadout');
  register('div', 'stagePendingDraftsPanel');
  register('div', 'stagePendingDraftsList');
  register('div', 'stageS3AssetsPanel');
  register('span', 'stageS3AssetCount');
  register('div', 'stageS3AssetsList');

  const storageMap = new Map();
  const storage = {
    getItem(k) { return storageMap.has(k) ? storageMap.get(k) : null; },
    setItem(k, v) { storageMap.set(String(k), String(v)); },
    removeItem(k) { storageMap.delete(k); }
  };

  const docEl = createFakeElement('html');
  docEl.setAttribute('data-theme', 'dark');

  const locationObj = {
    origin: ORIGIN,
    pathname: '/static/pages/production.html',
    search: urlSearch,
    href: `${ORIGIN}/static/pages/production.html${urlSearch}`,
    hash: ''
  };

  const docListeners = new Map();
  const documentObj = {
    readyState: 'loading',
    documentElement: docEl,
    body: createFakeElement('body'),
    activeElement: null,
    getElementById(id) { return byId.get(id) || null; },
    querySelector(sel) {
      if (sel.startsWith('#')) return byId.get(sel.slice(1)) || null;
      if (sel === '[data-gw-topbar-title]') return byId.get('currentProjectDisplayTitle');
      return null;
    },
    querySelectorAll(sel) {
      if (sel === '[data-production-stage]') return stageButtons;
      return [];
    },
    createElement(tag) { return createFakeElement(tag); },
    addEventListener(type, fn) {
      if (!docListeners.has(type)) docListeners.set(type, new Set());
      docListeners.get(type).add(fn);
    },
    async dispatchDomReady() {
      const fns = [...(docListeners.get('DOMContentLoaded') || [])];
      for (const fn of fns) await fn();
    }
  };

  const windowObj = {
    location: locationObj,
    history: {
      replaceState(_state, _title, url) {
        const parsed = new URL(String(url), ORIGIN);
        locationObj.pathname = parsed.pathname;
        locationObj.search = parsed.search;
        locationObj.href = parsed.href;
        replacedUrls.push(parsed.href);
      }
    },
    localStorage: storage,
    document: documentObj,
    addEventListener(type, fn) {
      if (!windowListeners.has(type)) windowListeners.set(type, new Set());
      windowListeners.get(type).add(fn);
    },
    removeEventListener(type, fn) {
      windowListeners.get(type)?.delete(fn);
    },
    dispatchEvent(ev) {
      const set = windowListeners.get(ev.type);
      if (set) {
        for (const fn of [...set]) fn(ev);
      }
    },
    MutationObserver: class {
      constructor(cb) { this.cb = cb; }
      observe() {}
      disconnect() {}
    }
  };

  const sandbox = {
    window: windowObj,
    document: documentObj,
    location: locationObj,
    history: windowObj.history,
    localStorage: storage,
    URL,
    URLSearchParams,
    AbortController,
    MutationObserver: windowObj.MutationObserver,
    fetch: fetchImpl,
    setTimeout,
    clearTimeout,
    console,
    lucide: { createIcons() {} }
  };
  sandbox.globalThis = sandbox;
  sandbox.self = windowObj;

  const source = readProductionControllerBundle();
  vm.runInContext(source, vm.createContext(sandbox));

  return {
    controller: windowObj.WorkbenchProduction,
    byId,
    postedToIframe,
    replacedUrls,
    windowObj,
    documentObj,
    docEl
  };
}

test('QIN-784 静态契约：L0～S6 唯一舞台壳层完备，彻底清理假控件、Ellen 占位与未接入硬编码', () => {
  const html = readText('web/pages/production.html');
  for (const code of ['L0', 'S1', 'S2', 'S3', 'S4', 'S5', 'S6']) {
    assert.match(html, new RegExp(`data-production-stage="${code}"`), `缺少导轨按钮 ${code}`);
  }
  assert.match(html, /id="productionL0OverviewSection"/, '缺少 L0 分集总览区');
  assert.match(html, /id="productionStagePracticalSection"/, '缺少 S1～S4 实战宿主区');
  assert.match(html, /<details id="productionStageCasDrawer"(?!\s+open\b)/, 'CAS 抽屉必须默认折叠');
  assert.match(html, /id="productionPipelineIframe"[^>]*data-embed-src="\/static\/embeds\/episode-pipeline\.html\?embedded=1"/, '必须声明内部 iframe 边界');
  assert.match(html, /id="productionS5S6Workspace"/, '缺少 S5～S6 监视器区');
  assert.match(html, /id="productionS5S6TaskSlot"/, '缺少 QIN-785 任务预留槽位');
  assert.match(html, /id="newEpisodeModal"[^>]*role="dialog"[^>]*aria-modal="true"/, '新建分集弹窗必须符合无障碍 dialog 规范');

  // AC2 / B4: 禁止残留假控件、Ellen 占位文案、Titanium-v2、渲染端点未接入与假焦段按钮
  for (const forbidden of [
    'FLUX.1-DEV + LoRA: Titanium-v2',
    'SHOT FLOW #04',
    '渲染端点未接入',
    'Ellen',
    '849201948',
    'Steps: 30',
    'LoRA 权重',
    '提交镜头渲染',
    '重新生成',
    '新建场次',
    'addScene()',
    'regenerateCurrentShot()',
    'triggerGenerate()',
    'setFocal(35)',
    'setFocal(50)',
    'setFocal(85)'
  ]) {
    assert.equal(html.includes(forbidden), false, `production.html 不得残留假控件或占位文案：${forbidden}`);
  }
  assert.match(html, /id="productionReviewPanel"/, '右侧审阅面板必须具备显式静态 #productionReviewPanel 容器');
  assert.match(html, /id="currentShotStatusDot"[^>]*bg-slate-500\/60/, '空态镜头状态点不得硬编码常亮 bg-emerald-400');
  // R3-B2: <=1056px 断点下 S1～S4 必须覆盖 height/flex 与外层 overflow，防止 iframe 塌缩为 150px
  assert.match(html, /@media\s*\(max-width:\s*1056px\)[\s\S]*#productionWorkspace\[data-view-mode="S1-S4"\][\s\S]*overflow:\s*hidden/, 'R3-B2: <=1056px 下 S1-S4 外层容器禁止套第二层纵向滚动条');
  assert.match(html, /@media\s*\(max-width:\s*1056px\)[\s\S]*#productionMain\[data-view-mode="S1-S4"\][\s\S]*flex:\s*1 1 0%[\s\S]*height:\s*100%/, 'R3-B2: <=1056px 下 S1-S4 主区必须覆盖 height:100% 与 flex:1 1 0% 防止 iframe 塌缩');

  // AC4: 全站用户入口不再指向 workshop.html
  const homeJs = readText('web/js/controllers/home-controller.js');
  const projectsJs = [
    'web/js/modules/projects/shared.js',
    'web/js/modules/projects/render.js',
    'web/js/modules/projects/create-modal.js',
    'web/js/modules/projects/actions.js',
    'web/js/modules/projects/global-trash.js',
    'web/js/modules/projects/archive-io.js',
    'web/js/controllers/projects-controller.js',
  ].map(readText).join('\n');
  const episodePipelineJs = readEpisodePipelineBundle();
  assert.doesNotMatch(homeJs, /\/static\/pages\/workshop\.html|workshop\.html\?/, 'home-controller.js 不得保留 workshop.html 导航链接');
  assert.doesNotMatch(projectsJs, /\/static\/pages\/workshop\.html|workshop\.html\?/, 'projects-controller.js 不得保留 workshop.html 导航链接');
  assert.doesNotMatch(episodePipelineJs, /workshop\.html/, 'episode-pipeline.js 不得保留 workshop.html 入口');
});

test('QIN-784 AC1/AC2 真执行：空项目默认进入 L0 总览且无「未接入」，S5 空镜头展示 S4 引导', async () => {
  const host = createProductionHost({
    urlSearch: '?project_id=proj-empty',
    fetchImpl: async url => {
      const target = String(url);
      if (target.includes('/api/projects/')) {
        return { ok: true, status: 200, json: async () => ({ project: { project_id: 'proj-empty', name: '全新空项目' } }) };
      }
      if (target.includes('/api/episode-pipelines')) {
        return { ok: true, status: 200, json: async () => ({ pipelines: [] }) };
      }
      return { ok: true, status: 200, json: async () => ({}) };
    }
  });

  await host.controller.initRouting();

  assert.equal(host.byId.get('productionL0OverviewSection').hidden, false, '空项目必须默认展示 L0 分集总览');
  assert.equal(host.byId.get('productionStagePracticalSection').hidden, true, 'L0 态必须隐藏 S1～S4 实战宿主');
  assert.equal(host.byId.get('productionS5S6Workspace').hidden, true, 'L0 态必须隐藏 S5～S6 监视器');
  assert.equal(host.byId.get('sceneCatalogDeck').hidden, true, 'L0 态必须折叠场次目录栏');
  assert.match(host.byId.get('episodesGrid').innerHTML, /新建第一集/, '空项目 L0 必须提供新建第一集主动作');
  assert.equal(host.byId.get('episodesGrid').innerHTML.includes('未接入'), false, '空项目不得显示「未接入」');
  assert.equal(host.byId.get('prodStageReadout').textContent.includes('未接入'), false, '空项目顶栏不得显示「未接入」');

  // 切到 S5 时展示 S4 引导横幅，且无「未接入」
  host.controller.selectStage('S5');
  assert.equal(host.byId.get('productionS5S6Workspace').hidden, false, 'S5 态必须显示监视器工作区');
  assert.equal(host.byId.get('productionS5S6EmptyBanner').hidden, false, '空镜头时 S5 必须显示 S4 引导横幅');
  assert.equal(host.byId.get('sceneCatalogList').innerHTML.includes('未接入'), false, '空镜头目录不得显示「未接入」');
});

test('QIN-784 AC1/AC3 真执行：新建分集防重入、500 保输入、成功后切入 S1 实战 iframe 与同源双向同步', async () => {
  let pipelines = [];
  let createAttempts = 0;
  let releasePendingCreate = null;
  const createRequests = [];

  const host = createProductionHost({
    urlSearch: '?project_id=proj-1',
    fetchImpl: async (url, options = {}) => {
      const target = String(url);
      if (target.includes('/api/projects/')) {
        return { ok: true, status: 200, json: async () => ({ project: { project_id: 'proj-1', name: '神谕之地' } }) };
      }
      if (target === '/api/episode-pipelines' && options.method === 'POST') {
        createAttempts += 1;
        createRequests.push({ headers: options.headers || {}, body: JSON.parse(options.body || '{}') });
        if (createAttempts === 1) {
          return { ok: false, status: 500, json: async () => ({ detail: '服务端临时不可用' }) };
        }
        return await new Promise(resolve => {
          releasePendingCreate = () => {
            const created = makePipeline({ pipeline_id: 'pipe-new-1', episode_title: '第一集：新星' });
            pipelines = [created];
            resolve({ ok: true, status: 201, json: async () => ({ pipeline: created }) });
          };
        });
      }
      if (target.startsWith('/api/episode-pipelines?')) {
        return { ok: true, status: 200, json: async () => ({ pipelines }) };
      }
      if (target.includes('/timeline-manifest')) {
        return { ok: true, status: 200, json: async () => ({ manifest: { tracks: [] } }) };
      }
      return { ok: true, status: 200, json: async () => ({}) };
    }
  });

  await host.controller.initRouting();
  host.controller.openNewEpisodeModal();
  assert.equal(host.byId.get('newEpisodeModal').hidden, false, '打开新建分集弹窗');

  host.byId.get('newEpisodeTitle').value = '第一集：新星';
  host.byId.get('newEpisodeSeed').value = '主角启程探索遗迹';

  // 第一次提交模拟 500：保留用户输入与弹窗，展示错误
  await host.controller.handleCreateEpisode();
  assert.equal(host.byId.get('newEpisodeModal').hidden, false, '500 失败时不得关闭弹窗');
  assert.equal(host.byId.get('newEpisodeTitle').value, '第一集：新星', '500 失败时必须保留标题输入');
  assert.equal(host.byId.get('newEpisodeSeed').value, '主角启程探索遗迹', '500 失败时必须保留创意输入');
  assert.equal(host.byId.get('newEpisodeError').hidden, false, '500 失败时必须展示错误提示');

  // 第二次提交：并发重入必须被防重入锁拦截
  const p1 = host.controller.handleCreateEpisode();
  const p2 = host.controller.handleCreateEpisode();
  assert.equal(createAttempts, 2, '在途期间重复点击不得发出第二个 POST 请求');
  releasePendingCreate();
  await Promise.all([p1, p2]);

  assert.ok(createRequests[1].headers['Idempotency-Key'], '新建分集必须携带 Idempotency-Key');
  assert.equal(host.byId.get('newEpisodeModal').hidden, true, '创建成功后关闭弹窗');
  assert.equal(host.byId.get('productionStagePracticalSection').hidden, false, '创建成功后自动切入 S1 实战流');
  assert.equal(host.byId.get('productionL0OverviewSection').hidden, true, '切入 S1 后隐藏 L0 总览');

  const iframe = host.byId.get('productionPipelineIframe');
  assert.match(iframe.src, /\/static\/(?:embeds\/)?episode-pipeline\.html\?.*embedded=1/, 'iframe 必须加载内嵌 S1～S4 实战页');
  assert.match(iframe.src, /pipeline_id=pipe-new-1/, 'iframe 必须携带新创建的 pipeline_id');

  // PM 补充护栏 1：iframe onload 重发 stage & theme 同步消息
  host.postedToIframe.length = 0;
  if (typeof iframe.onload === 'function') iframe.onload();
  assert.ok(host.postedToIframe.some(m => m.msg?.type === 'gw:production-sync-stage'), 'iframe onload 必须补发 gw:production-sync-stage');
  assert.ok(host.postedToIframe.some(m => m.msg?.type === 'gw:theme-sync'), 'iframe onload 必须补发 gw:theme-sync');

  // PM 补充护栏 1：外层在 S1 时，内层回报 step=script 不得误跳为 S2
  host.windowObj.dispatchEvent({
    type: 'message',
    origin: ORIGIN,
    data: { type: 'episode-step-changed', step: 'script', stage: 'S2' }
  });
  assert.equal(host.byId.get('stageBtn_S1').getAttribute('aria-current'), 'true', '外层在 S1 时内层 step=script 不得覆盖 S1 激活态');

  // 跨源消息必须被拒绝
  host.windowObj.dispatchEvent({
    type: 'message',
    origin: 'https://evil.example',
    data: { type: 'episode-step-changed', step: 'storyboard', stage: 'S4' }
  });
  assert.equal(host.byId.get('stageBtn_S4').getAttribute('aria-current'), 'false', '跨源 postMessage 必须被严格拒绝');

  // 同源切换至 S4 正常生效
  host.windowObj.dispatchEvent({
    type: 'message',
    origin: ORIGIN,
    data: { type: 'episode-step-changed', step: 'storyboard', stage: 'S4' }
  });
  assert.equal(host.byId.get('stageBtn_S4').getAttribute('aria-current'), 'true', '同源 step=storyboard 应同步外层至 S4');
});

test('QIN-784 AC3/AC4 真执行：冷启动深链直达 S2 与 workshop.html 白名单静默跳转', async () => {
  const sample = makePipeline({ pipeline_id: 'pipe-deep', episode_title: '第二集：深链' });
  const host = createProductionHost({
    urlSearch: '?project_id=proj-1&pipeline_id=pipe-deep&stage=S2',
    fetchImpl: async url => {
      const target = String(url);
      if (target.includes('/api/projects/')) {
        return { ok: true, status: 200, json: async () => ({ project: { project_id: 'proj-1', name: '神谕之地' } }) };
      }
      if (target.startsWith('/api/episode-pipelines?')) {
        return { ok: true, status: 200, json: async () => ({ pipelines: [sample] }) };
      }
      if (target.includes('/timeline-manifest')) {
        return { ok: true, status: 200, json: async () => ({ manifest: { tracks: [] } }) };
      }
      return { ok: true, status: 200, json: async () => ({}) };
    }
  });

  await host.controller.initRouting();
  assert.equal(host.byId.get('productionStagePracticalSection').hidden, false, '冷启动深链 S2 应直达实战视图');
  assert.equal(host.byId.get('productionL0OverviewSection').hidden, true, '冷启动深链 S2 不得停留在 L0');
  assert.equal(host.byId.get('stageBtn_S2').getAttribute('aria-current'), 'true', '冷启动深链应高亮 S2 导轨');

  // workshop.html 静默重定向脚本真执行
  const workshopHtml = readText('web/pages/workshop.html');
  const scriptMatches = [...workshopHtml.matchAll(/<script>([\s\S]*?)<\/script>/g)];
  const redirectScript = scriptMatches.find(m => m[1].includes('window.location.replace'))?.[1];
  assert.ok(redirectScript, 'workshop.html 必须包含静默重定向脚本');

  const redirectedTo = [];
  const wsSandbox = {
    URLSearchParams,
    window: {
      location: {
        search: '?project_id=proj-9&pipeline_id=ep-9&step=episodes&evil=drop',
        replace(target) { redirectedTo.push(target); }
      }
    }
  };
  vm.runInContext(redirectScript, vm.createContext(wsSandbox));
  assert.equal(redirectedTo.length, 1, 'workshop.html 必须调用一次 window.location.replace');
  const dest = new URL(redirectedTo[0], ORIGIN);
  assert.equal(dest.pathname, '/static/pages/production.html');
  assert.equal(dest.searchParams.get('project_id'), 'proj-9');
  assert.equal(dest.searchParams.get('pipeline_id'), 'ep-9');
  assert.equal(dest.searchParams.get('stage'), 'L0', 'step=episodes 必须映射为 stage=L0');
  assert.equal(dest.searchParams.has('evil'), false, '非白名单参数必须被剥离');
});

test('QIN-784 B2 回归：完整 DOM 执行 init() + reloadBus() + 深链 stage=S5/S6，0 镜头空态全程零「未接入」且状态点置灰', async () => {
  const zeroShotPipeline = makePipeline({
    pipeline_id: 'pipe-zero-shots',
    episode_title: '第一集：零镜头验证',
    production_context: { episodes: [] }
  });
  const host = createProductionHost({
    urlSearch: '?project_id=proj-zero&pipeline_id=pipe-zero-shots&stage=S5',
    fetchImpl: async url => {
      const target = String(url);
      if (target.includes('/api/projects/')) {
        return { ok: true, status: 200, json: async () => ({ project: { project_id: 'proj-zero', name: '零镜头剧集项目' } }) };
      }
      if (target.startsWith('/api/episode-pipelines?')) {
        return { ok: true, status: 200, json: async () => ({ pipelines: [zeroShotPipeline] }) };
      }
      if (target.includes('/timeline-manifest')) {
        return { ok: true, status: 200, json: async () => ({ manifest: { tracks: [] } }) };
      }
      return { ok: true, status: 200, json: async () => ({}) };
    }
  });

  await host.documentObj.dispatchDomReady();
  await host.controller.reloadBus();

  const inspectIds = [
    'catalogEpisodeTag',
    'catalogEpisodePills',
    'sceneCatalogList',
    'shotTrackList',
    'timelinePlaybackStatus',
    'productionReviewPanel',
    'prodStageReadout'
  ];
  for (const id of inspectIds) {
    const el = host.byId.get(id);
    const combined = `${el.textContent || ''} ${el.innerHTML || ''}`;
    assert.equal(combined.includes('未接入'), false, `S5 零镜头空态 #${id} 不得出现「未接入」：${combined}`);
    assert.equal(combined.includes('not_integrated'), false, `S5 零镜头空态 #${id} 不得出现 not_integrated：${combined}`);
  }
  assert.equal(host.byId.get('productionS5S6EmptyBanner').hidden, false, 'S5 零镜头必须显示 S4 引导横幅');
  assert.equal(host.byId.get('currentShotStatusDot').classList.contains('bg-emerald-400'), false, '零镜头空态状态点不得常亮绿点');
  assert.equal(host.byId.get('currentShotTitle').parentElement.children.length, 1, '审阅面板不得侵入 #currentShotTitle 所在监视器顶栏');

  // 切到 S6 并直接触发 renderShots() 同样不得出现未接入
  host.controller.selectStage('S6');
  host.controller.renderShots();
  assert.equal(host.byId.get('shotTrackList').innerHTML.includes('未接入'), false, 'S6 零镜头 #shotTrackList 不得出现「未接入」');
  assert.equal(host.byId.get('timelinePlaybackStatus').textContent.includes('未接入'), false, 'S6 零镜头 #timelinePlaybackStatus 不得出现「未接入」');

  // 假焦段缩放已清理：setFocal 不得写入 CSS scale(...)
  host.controller.setFocal(85);
  assert.equal(String(host.byId.get('mainMonitorImage').style.transform || '').includes('scale('), false, 'setFocal 不得写入假 CSS scale 缩放');
});

test('QIN-784 B3/M4/R2-B2 回归：真实父子窗口 postMessage 连通（P1 防环 + P2 backbone 真保存 + P3 legacy 真保存 → 外层刷新 CAS expected_version 且保护草稿）', async () => {
  let serverVersion = 1;
  let serverText = '初始剧本';
  let savedPayload = null;
  let legacyMode = false;
  const childToParentMessages = [];

  const host = createProductionHost({
    urlSearch: '?project_id=proj-1&pipeline_id=pipe-ep1&stage=S2',
    fetchImpl: async (url, options = {}) => {
      const target = String(url);
      if (target.includes('/api/projects/')) {
        return { ok: true, status: 200, json: async () => ({ project: { project_id: 'proj-1', name: '神谕之地' } }) };
      }
      if (target.startsWith('/api/episode-pipelines?')) {
        return { ok: true, status: 200, json: async () => ({ pipelines: [makePipeline()] }) };
      }
      if (target === '/api/episode-pipelines/pipe-ep1' && (!options.method || options.method === 'GET')) {
        const updated = makePipeline();
        updated.backbone_stages[1].version = serverVersion;
        updated.backbone_stages[1].status = 'ready';
        updated.backbone_stages[1].current_content = { text: serverText };
        return { ok: true, status: 200, json: async () => ({ pipeline: updated }) };
      }
      if (target.includes('/stages/S2') && options.method === 'PUT') {
        savedPayload = JSON.parse(options.body || '{}');
        return {
          ok: true,
          status: 200,
          json: async () => ({
            stage: { stage_code: 'S2', title: '剧本审校', version: serverVersion + 1, status: 'ready', current_content: { text: savedPayload.content.text } }
          })
        };
      }
      if (target.includes('/timeline-manifest')) {
        return { ok: true, status: 200, json: async () => ({ manifest: { tracks: [] } }) };
      }
      return { ok: true, status: 200, json: async () => ({}) };
    }
  });

  await host.documentObj.dispatchDomReady();
  assert.equal(host.byId.get('stageVersionBadge').textContent, 'v1', '初始 S2 版本徽标应为 v1');

  // 真实加载子页面 episode-pipeline.js 并与父页面 host 双向直连 postMessage
  const epListeners = new Map();
  const epDocEl = createFakeElement('html');
  const epDummyEl = createFakeElement('div');
  const epDocument = {
    documentElement: epDocEl,
    body: createFakeElement('body'),
    getElementById() { return epDummyEl; },
    querySelector() { return epDummyEl; },
    querySelectorAll() { return []; },
    addEventListener() {}
  };
  const epLocation = {
    origin: ORIGIN,
    pathname: '/static/embeds/episode-pipeline.html',
    search: '?embedded=1&project_id=proj-1&pipeline_id=pipe-ep1',
    href: `${ORIGIN}/static/embeds/episode-pipeline.html?embedded=1&project_id=proj-1&pipeline_id=pipe-ep1`
  };
  const epStorageMap = new Map();
  const epStorage = {
    getItem(k) { return epStorageMap.has(k) ? epStorageMap.get(k) : null; },
    setItem(k, v) { epStorageMap.set(String(k), String(v)); },
    removeItem(k) { epStorageMap.delete(k); }
  };
  const epWindow = {
    location: epLocation,
    history: {
      state: null,
      replaceState(_s, _t, u) {
        const parsed = new URL(String(u), ORIGIN);
        epLocation.search = parsed.search;
        epLocation.href = parsed.href;
      }
    },
    localStorage: epStorage,
    document: epDocument,
    parent: {
      postMessage(msg, targetOrigin) {
        childToParentMessages.push({ msg, targetOrigin });
        host.windowObj.dispatchEvent({ type: 'message', origin: ORIGIN, data: msg });
      }
    },
    addEventListener(type, fn) {
      if (!epListeners.has(type)) epListeners.set(type, new Set());
      epListeners.get(type).add(fn);
    },
    dispatchEvent(ev) {
      for (const fn of epListeners.get(ev.type) || []) fn(ev);
    },
    requestAnimationFrame: fn => setTimeout(fn, 0),
    cancelAnimationFrame: id => clearTimeout(id),
    setTimeout,
    clearTimeout
  };

  // 将外层 iframe.contentWindow.postMessage 真实转发至子窗口 epWindow
  host.byId.get('productionPipelineIframe').contentWindow = {
    postMessage(msg, targetOrigin) {
      host.postedToIframe.push({ msg, targetOrigin });
      epWindow.dispatchEvent({ type: 'message', origin: ORIGIN, data: msg });
    }
  };

  const epSandbox = {
    window: epWindow,
    document: epDocument,
    location: epLocation,
    history: epWindow.history,
    localStorage: epStorage,
    Workspace: {
      api: async (url, init = {}) => {
        const target = String(url);
        if (target.includes('/stages/S2') && init.method === 'PUT') {
          const parsedBody = JSON.parse(init.body || '{}');
          serverText = String(parsedBody?.content?.text || '');
          serverVersion += 1;
          return { stage: { stage_code: 'S2', version: serverVersion, status: 'ready', current_content: { text: serverText } }, version: serverVersion };
        }
        if (target.includes('/stages/script/complete') && init.method === 'POST') {
          const parsedBody = JSON.parse(init.body || '{}');
          serverText = String(parsedBody?.result?.output_text || parsedBody?.text || '');
          serverVersion += 1;
          const legacyPipe = {
            pipeline_id: 'pipe-ep1',
            project_id: 'proj-1',
            stages: [{ stage: 'script', status: 'completed', version: serverVersion, result: { output_text: serverText } }]
          };
          return { pipeline: legacyPipe };
        }
        if (target === '/api/episode-pipelines/pipe-ep1') {
          if (legacyMode) {
            return {
              pipeline_id: 'pipe-ep1',
              project_id: 'proj-1',
              stages: [{ stage: 'script', status: 'completed', version: serverVersion, result: { output_text: serverText } }]
            };
          }
          const updated = makePipeline();
          updated.backbone_stages[1].version = serverVersion;
          updated.backbone_stages[1].status = 'ready';
          updated.backbone_stages[1].current_content = { text: serverText };
          return updated;
        }
        if (legacyMode) {
          return {
            pipelines: [{
              pipeline_id: 'pipe-ep1',
              project_id: 'proj-1',
              stages: [{ stage: 'script', status: 'completed', version: serverVersion, result: { output_text: serverText } }]
            }]
          };
        }
        return { pipelines: [makePipeline()] };
      },
      escapeHtml: s => String(s ?? ''),
      dateTime: s => String(s ?? '')
    },
    URL,
    URLSearchParams,
    AbortController,
    CSS: { escape: s => String(s) },
    fetch: async () => ({ ok: true, status: 200, json: async () => ({ pipelines: [] }) }),
    setTimeout,
    clearTimeout,
    requestAnimationFrame: fn => setTimeout(fn, 0),
    cancelAnimationFrame: id => clearTimeout(id),
    console
  };
  epSandbox.globalThis = epSandbox;
  epSandbox.self = epWindow;
  vm.runInContext(readEpisodePipelineBundle(), vm.createContext(epSandbox));

  const initialPipe = makePipeline();
  epWindow.GWEpisodePipeline.setPipelines([initialPipe], 'pipe-ep1');

  // 1) M4 & P1 验证：外层真实调用 selectStage('S4') 下发带 step='video' 的 gw:production-sync-stage，内层必须静默切换且 0 回发（无回环）
  childToParentMessages.length = 0;
  epWindow.switchStep('assets', { silentParent: true });
  assert.equal(childToParentMessages.length, 0, 'silentParent=true 切换步骤不得向父页面回发 postMessage');

  epWindow.switchStep('assets');
  assert.equal(childToParentMessages.length, 1, '用户主动切换步骤必须向父页面发送一次 episode-step-changed');
  assert.equal(childToParentMessages[0].msg.type, 'episode-step-changed');
  assert.equal(childToParentMessages[0].msg.step, 'assets');
  assert.equal(childToParentMessages[0].msg.stageCode, 'S3');

  childToParentMessages.length = 0;
  await host.controller.selectStage('S4', { skipFetch: true });
  assert.equal(epWindow.GWEpisodePipeline.getState().activeStep, 'video', '外层切 S4 必须通过真实 gw:production-sync-stage(step=video) 驱动内层切至 video');
  assert.equal(childToParentMessages.length, 0, 'P1 防环：接收父页 gw:production-sync-stage 后不得向父页回发 postMessage');

  // 切回 S2 准备测试 P2（backbone CAS 保存）与 P3（legacy 保存）
  await host.controller.selectStage('S2', { skipFetch: true });

  // 2) P2 验证：真实调用内层 saveStageContent（backbone CAS 模式），真实发出 episode-stage-updated → 外层自动刷新 v1 -> v2
  legacyMode = false;
  serverVersion = 2; // 下次保存后变为 v3
  childToParentMessages.length = 0;
  await epWindow.GWEpisodePipeline.saveStageContent(initialPipe, 'S2', { text: '内层 backbone 真保存 v3' });
  await new Promise(r => setTimeout(r, 25));
  assert.ok(
    childToParentMessages.some(m => m.msg?.type === 'episode-stage-updated' && m.msg?.stageCode === 'S2' && m.msg?.version === 3),
    'P2 护栏：内层 backbone 保存成功后必须真实发送 episode-stage-updated (v3)'
  );
  assert.equal(host.byId.get('stageVersionBadge').textContent, 'v3', '外层收到内层真实保存通知后必须刷新版本号为 v3');

  // 外层输入未保存草稿，再由内层真实保存升至 v4：必须保留外层草稿且刷新 CAS expected_version=4
  const editor = host.byId.get('stageContentEditor');
  editor.value = '外层手动未保存草稿';
  editor.dispatchEvent({ type: 'input' });
  const pipeV3 = makePipeline();
  pipeV3.backbone_stages[1].version = 3;
  epWindow.GWEpisodePipeline.setPipelines([pipeV3], 'pipe-ep1');
  await epWindow.GWEpisodePipeline.saveStageContent(pipeV3, 'S2', { text: '内层 backbone 真保存 v4' });
  await new Promise(r => setTimeout(r, 25));
  assert.equal(editor.value, '外层手动未保存草稿', '存在未保存草稿时 iframe 回刷不得覆盖外层编辑器正文');
  assert.equal(host.byId.get('stageVersionBadge').textContent, 'v4', '同时必须刷新后端版本号 v4 以防自造 409');

  await host.controller.saveCurrentStage();
  assert.equal(savedPayload.expected_version, 4, '外层 CAS 保存必须携带回刷后的最新 expected_version=4');

  // 3) P3 验证：真实调用内层 saveStageContent（legacy 兼容模式，无 backbone_stages）→ 必须真实发出 episode-stage-updated 并驱动外层刷新至 v5
  legacyMode = true;
  serverVersion = 4; // 下次 legacy 保存后变为 v5
  const legacyPipe = {
    pipeline_id: 'pipe-ep1',
    project_id: 'proj-1',
    stages: [{ stage: 'script', status: 'running', version: 4, result: { output_text: '旧版正文' } }]
  };
  epWindow.GWEpisodePipeline.setPipelines([legacyPipe], 'pipe-ep1');
  childToParentMessages.length = 0;
  await epWindow.GWEpisodePipeline.saveStageContent(legacyPipe, 'S2', { text: '内层 legacy 真保存 v5' });
  await new Promise(r => setTimeout(r, 25));
  assert.ok(
    childToParentMessages.some(m => m.msg?.type === 'episode-stage-updated' && m.msg?.stageCode === 'S2' && m.msg?.version === 5),
    'P3 护栏：内层 legacy 保存成功后必须真实发送 episode-stage-updated (v5)'
  );
  assert.equal(host.byId.get('stageVersionBadge').textContent, 'v5', '外层收到 legacy 保存通知后必须刷新版本号为 v5');
});

test('QIN-784 B4/R2-B1 回归：单项目 500 重试恢复 + 跨项目切换（A 有镜头/剧本 → B 项目 200 列表 500）彻底隔离旧流水线，S5/S2 与 CAS 保存绝不触达 A', async () => {
  let failEpisodesB = true;
  const pipeRequests = [];
  const pipeA = makePipeline({
    pipeline_id: 'pipe-A',
    project_id: 'proj-A',
    title: 'A项目第一集',
    backbone_stages: [
      { stage_code: 'S1', title: '策划大纲', version: 1, status: 'completed', current_content: { text: 'A大纲' } },
      { stage_code: 'S2', title: '剧本审校', version: 5, status: 'ready', current_content: { text: 'A剧本v5' } },
      { stage_code: 'S3', title: '资产定妆', version: 1, status: 'not_started', current_content: { text: '', assets: [] } },
      { stage_code: 'S4', title: '分镜设计', version: 1, status: 'not_started', current_content: { text: '' } },
      { stage_code: 'S5', title: '样片与 I2V', version: 1, status: 'not_started', current_content: { text: '' } },
      { stage_code: 'S6', title: '时间线与母带', version: 1, status: 'not_started', current_content: { text: '' } }
    ],
    production_context: {
      episodes: [
        {
          id: 'ep-A',
          name: 'EP01',
          scenes: [
            {
              id: 'SC01',
              name: 'A专属场次',
              shots: [{ id: 'SH_A', code: 'SH_A', name: '项目A专属镜头', status: 'active' }]
            }
          ]
        }
      ]
    }
  });
  const pipeB = makePipeline({ pipeline_id: 'pipe-B', project_id: 'proj-B', title: 'B项目第一集' });

  const host = createProductionHost({
    urlSearch: '?project_id=proj-A',
    fetchImpl: async (url, options = {}) => {
      const target = String(url);
      if (target.includes('/api/episode-pipelines/pipe-A')) {
        pipeRequests.push({ url: target, method: options.method || 'GET' });
      }
      if (target.includes('/api/projects/proj-A')) {
        return { ok: true, status: 200, json: async () => ({ project: { project_id: 'proj-A', name: '项目A' } }) };
      }
      if (target.includes('/api/projects/proj-B')) {
        return { ok: true, status: 200, json: async () => ({ project: { project_id: 'proj-B', name: '项目B' } }) };
      }
      if (target.includes('/api/episode-pipelines?project_id=proj-A')) {
        return { ok: true, status: 200, json: async () => ({ pipelines: [pipeA] }) };
      }
      if (target.includes('/api/episode-pipelines?project_id=proj-B')) {
        if (failEpisodesB) {
          return { ok: false, status: 500, json: async () => ({ detail: 'B项目分集服务超时' }) };
        }
        return { ok: true, status: 200, json: async () => ({ pipelines: [pipeB] }) };
      }
      if (target.includes('/timeline-manifest')) {
        return { ok: true, status: 200, json: async () => ({ manifest: { tracks: [] } }) };
      }
      if (target.includes('/shots/SH_A')) {
        return { ok: true, status: 200, json: async () => ({ shot: { id: 'SH_A', name: '项目A专属镜头', status: 'active' } }) };
      }
      return { ok: true, status: 200, json: async () => ({}) };
    }
  });

  // 1) 先进入 A 项目并切至 S5，确认 A 项目上下文生效
  await host.controller.initRouting('proj-A', false);
  await host.controller.selectStage('S5', { skipFetch: true });
  assert.equal(host.controller.getState().pipelineId, 'pipe-A', `initRouting(proj-A) 失败: ${host.controller.getState().episodesError}`);
  assert.equal(host.controller.getState().shotList.length, 1);

  // 2) 切到项目 B（项目接口 200，分集列表 500）：走真实完整入口（initRouting + reloadBus），清空全部 A 流水线状态，仅保留 B 标题与可恢复错误态
  pipeRequests.length = 0;
  host.windowObj.location.search = '?project_id=proj-B';
  host.windowObj.location.href = `${ORIGIN}/static/pages/production.html?project_id=proj-B`;
  await host.controller.reloadBus();
  assert.equal(host.byId.get('currentProjectDisplayTitle').textContent, '《项目B》· 剧集制片', '分集 500 必须保留 B 项目真实标题');
  assert.equal(host.byId.get('episodesGrid').innerHTML.includes('重试'), true, '分集 500 必须在 L0 展示可重试错误态');
  assert.equal(host.byId.get('l0EpisodeCountBadge').textContent, '—', 'R3-B1：分集 500 时导轨 L0 徽标不得误显 0 集');
  assert.equal(host.byId.get('productionBusList').innerHTML.includes('正在加载项目分集'), false, 'R3-B1：分集 500 时左侧总线不得永久停留在加载占位');
  assert.equal(host.byId.get('productionBusList').innerHTML.includes('重试加载'), true, 'R3-B1：分集 500 时左侧总线应展示可重试错误态');
  assert.equal(host.controller.getState().pipelineId, '', 'R2-B1：跨项目 500 必须清空旧项目 pipelineId');
  assert.equal(host.controller.getState().shotList.length, 0, 'R2-B1：跨项目 500 必须清空旧项目 shotList');
  assert.equal(host.controller.getState().episodes.length, 0, 'R2-B1：跨项目 500 必须清空旧项目 episodes');

  // 3) 在 B 项目页点击 S5、S6 与 S2，并尝试 CAS 保存：绝不得展示 A 的镜头/剧本、绝不得出现「未接入」/not_integrated、绝不误显 S4 空镜头横幅、绝不触达 pipe-A
  for (const st of ['S5', 'S6']) {
    await host.controller.selectStage(st);
    assert.equal(host.byId.get('productionS5S6EmptyBanner').hidden, true, `R3-B1：分集 500 态切 ${st} 不得误显「尚未生成场次与镜头」空态横幅`);
    assert.equal(host.byId.get('currentShotTitle').textContent.includes('项目A专属镜头'), false, 'B 项目不得残留 A 项目镜头标题');
    assert.equal(host.byId.get('sceneCatalogList').innerHTML.includes('SC01'), false, 'B 项目不得残留 A 项目场次 SC01');
    for (const errId of ['catalogEpisodeTag', 'catalogEpisodePills', 'sceneCatalogList', 'shotTrackList', 'timelinePlaybackStatus', 'productionBusList']) {
      const el = host.byId.get(errId);
      const combined = `${el.textContent || ''} ${el.innerHTML || ''}`;
      assert.equal(combined.includes('未接入'), false, `R3-B1：分集 500 态 ${st} 下 #${errId} 不得出现「未接入」：${combined}`);
      assert.equal(combined.includes('not_integrated'), false, `R3-B1：分集 500 态 ${st} 下 #${errId} 不得出现 not_integrated：${combined}`);
    }
  }

  // 再次模拟真实冷启动 DOMContentLoaded(init) 命中 500 后切 S5，同样零「未接入」且无假 0 集
  await host.documentObj.dispatchDomReady();
  await host.controller.selectStage('S5');
  assert.equal(host.byId.get('l0EpisodeCountBadge').textContent, '—', 'R3-B1：冷启动 init() 命中 500 时 L0 徽标不得误显 0 集');
  assert.equal(host.byId.get('shotTrackList').innerHTML.includes('未接入'), false, 'R3-B1：冷启动 init() 命中 500 后切 S5 #shotTrackList 不得出现「未接入」');
  assert.equal(host.byId.get('sceneCatalogList').innerHTML.includes('未接入'), false, 'R3-B1：冷启动 init() 命中 500 后切 S5 #sceneCatalogList 不得出现「未接入」');

  await host.controller.selectStage('S2');
  assert.equal(host.byId.get('stageContentEditor').value.includes('A剧本v5'), false, 'B 项目不得残留 A 项目剧本内容');
  host.byId.get('stageContentEditor').value = '在 B 项目误写的文本';
  await host.controller.saveCurrentStage();
  assert.equal(pipeRequests.length, 0, `R2-B1：B 项目 500 态下绝不得向 A 项目 pipe-A 发出读写请求：${JSON.stringify(pipeRequests)}`);

  // 4) B 项目列表恢复后点「重试加载」(reloadBus) 正常加载 B 项目分集
  failEpisodesB = false;
  await host.controller.reloadBus();
  assert.equal(host.byId.get('episodesGrid').innerHTML.includes('B项目第一集'), true, '重试成功后 L0 应正常渲染 B 项目分集卡片');
  assert.equal(host.byId.get('l0EpisodeCountBadge').textContent, '1 集', '重试成功后导轨 L0 徽标应恢复为 1 集');
});

test('QIN-784 B6/R2-B3 回归：300ms/2000ms 分集列表加载延迟与慢提交锁钮防重入 + 快速切项目 AbortError/乱序丢弃', async () => {
  let slowAborted = false;
  let createCalls = 0;
  let listDelayMs = 300;
  let postDelayMs = 300;

  const host = createProductionHost({
    urlSearch: '?project_id=proj-list-slow',
    fetchImpl: async (url, options = {}) => {
      const target = String(url);
      if (target.includes('/api/projects/proj-list-slow')) {
        return { ok: true, status: 200, json: async () => ({ project: { project_id: 'proj-list-slow', name: '慢列表项目' } }) };
      }
      if (target.includes('/api/projects/proj-2000ms')) {
        return { ok: true, status: 200, json: async () => ({ project: { project_id: 'proj-2000ms', name: '两秒慢项目' } }) };
      }
      if (target.includes('/api/projects/proj-fast')) {
        return { ok: true, status: 200, json: async () => ({ project: { project_id: 'proj-fast', name: '快速新项目' } }) };
      }
      if (target.startsWith('/api/episode-pipelines?project_id=proj-list-slow')) {
        await new Promise(r => setTimeout(r, listDelayMs));
        return { ok: true, status: 200, json: async () => ({ pipelines: [makePipeline({ project_id: 'proj-list-slow', pipeline_id: 'pipe-300', title: '300ms加载分集' })] }) };
      }
      if (target.startsWith('/api/episode-pipelines?project_id=proj-2000ms')) {
        options.signal?.addEventListener?.('abort', () => { slowAborted = true; });
        await new Promise(r => setTimeout(r, 2000));
        return { ok: true, status: 200, json: async () => ({ pipelines: [makePipeline({ project_id: 'proj-2000ms', pipeline_id: 'pipe-2000', title: '2000ms迟到分集' })] }) };
      }
      if (target.startsWith('/api/episode-pipelines?project_id=proj-fast')) {
        return { ok: true, status: 200, json: async () => ({ pipelines: [makePipeline({ project_id: 'proj-fast', pipeline_id: 'pipe-fast', title: '快项目第一集' })] }) };
      }
      if (target === '/api/episode-pipelines' && options.method === 'POST') {
        createCalls += 1;
        await new Promise(r => setTimeout(r, postDelayMs));
        return {
          ok: true,
          status: 201,
          json: async () => ({ pipeline: makePipeline({ project_id: 'proj-fast', pipeline_id: `pipe-created-${createCalls}`, title: `慢提交分集-${postDelayMs}ms` }) })
        };
      }
      if (target.includes('/timeline-manifest')) {
        return { ok: true, status: 200, json: async () => ({ manifest: { tracks: [] } }) };
      }
      return { ok: true, status: 200, json: async () => ({}) };
    }
  });

  // 1) 300ms 分集列表加载：在途态显示加载态（不得提前误判为空项目），完成后渲染真实分集
  listDelayMs = 300;
  const list300Promise = host.controller.initRouting('proj-list-slow', false);
  await new Promise(r => setTimeout(r, 40));
  assert.equal(host.byId.get('episodesGrid').innerHTML.includes('data-l0-loading="true"'), true, '300ms 列表加载在途期间应显示加载态而非空态');
  assert.equal(host.byId.get('episodesGrid').innerHTML.includes('该项目还没有创建分集'), false, '300ms 列表加载在途不得误报空项目');
  await list300Promise;
  assert.equal(host.byId.get('episodesGrid').innerHTML.includes('300ms加载分集'), true, '300ms 列表加载完成后应渲染真实分集');

  // 2) 2000ms 慢列表加载期间快速切到 proj-fast：旧请求被 abort 且 2000ms 后迟到回包被 routingRequestSeq 丢弃
  const slow2000Task = host.controller.initRouting('proj-2000ms', false);
  await new Promise(r => setTimeout(r, 30));
  assert.equal(host.byId.get('episodesGrid').innerHTML.includes('data-l0-loading="true"'), true, '2000ms 列表加载在途期间应显示加载态');
  const fastTask = host.controller.initRouting('proj-fast', false);
  await fastTask;
  assert.equal(slowAborted, true, '2000ms 慢列表在途切项目时前序请求必须被 AbortController 中止');
  await slow2000Task;
  assert.equal(host.byId.get('currentProjectDisplayTitle').textContent, '《快速新项目》· 剧集制片', '2000ms 迟到响应不得污染新项目标题');
  assert.equal(host.byId.get('episodesGrid').innerHTML.includes('快项目第一集'), true, '2000ms 迟到响应不得覆盖新项目分集');
  assert.equal(host.byId.get('episodesGrid').innerHTML.includes('2000ms迟到分集'), false, '2000ms 迟到分集必须被丢弃');

  // 3) 300ms 与 2000ms 慢提交防重入锁钮验证
  for (const delay of [300, 2000]) {
    postDelayMs = delay;
    const callsBefore = createCalls;
    host.controller.openNewEpisodeModal();
    host.byId.get('newEpisodeTitle').value = `慢提交分集-${delay}ms`;
    const p1 = host.controller.handleCreateEpisode();
    const p2 = host.controller.handleCreateEpisode();
    assert.equal(host.byId.get('btnSubmitEpisode').disabled, true, `${delay}ms 慢提交在途期间提交按钮必须锁定`);
    await Promise.all([p1, p2]);
    assert.equal(createCalls, callsBefore + 1, `${delay}ms 慢提交期间重复触发不得发出第二个 POST`);
    assert.equal(host.byId.get('btnSubmitEpisode').disabled, false, `${delay}ms 慢提交完成后提交按钮必须恢复可用`);
    assert.equal(host.byId.get('newEpisodeModal').hidden, true, `${delay}ms 慢提交成功后关闭弹窗`);
  }
});
