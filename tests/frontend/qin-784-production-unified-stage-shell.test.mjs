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

  const source = readText('web/js/controllers/production-controller.js');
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

  // AC4: 全站用户入口不再指向 workshop.html
  const homeJs = readText('web/js/controllers/home-controller.js');
  const projectsJs = readText('web/js/controllers/projects-controller.js');
  const episodePipelineJs = readText('web/js/modules/episode-pipeline.js');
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

test('QIN-784 B3/M4 回归：episode-pipeline silentParent 行为防环 + episode-stage-updated 回刷外层 CAS expected_version 且保护未保存草稿', async () => {
  // 1) 真执行 episode-pipeline.js 验证 M4（silentParent）与防环
  const postedToParent = [];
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
    localStorage: { getItem() { return null; }, setItem() {}, removeItem() {} },
    document: epDocument,
    parent: {
      postMessage(msg, targetOrigin) {
        postedToParent.push({ msg, targetOrigin });
      }
    },
    addEventListener(type, fn) {
      if (!epListeners.has(type)) epListeners.set(type, new Set());
      epListeners.get(type).add(fn);
    },
    dispatchEvent(ev) {
      for (const fn of epListeners.get(ev.type) || []) fn(ev);
    }
  };
  const epSandbox = {
    window: epWindow,
    document: epDocument,
    location: epLocation,
    history: epWindow.history,
    localStorage: epWindow.localStorage,
    Workspace: {
      api: async () => ({ pipelines: [] }),
      escapeHtml: s => String(s ?? ''),
      dateTime: s => String(s ?? '')
    },
    URL,
    URLSearchParams,
    CSS: { escape: s => String(s) },
    fetch: async () => ({ ok: true, status: 200, json: async () => ({ pipelines: [] }) }),
    setTimeout,
    clearTimeout,
    console
  };
  epSandbox.globalThis = epSandbox;
  epSandbox.self = epWindow;
  vm.runInContext(readText('web/js/modules/episode-pipeline.js'), vm.createContext(epSandbox));

  postedToParent.length = 0;
  epWindow.switchStep('assets', { silentParent: true });
  assert.equal(postedToParent.length, 0, 'silentParent=true 切换步骤不得向父页面回发 postMessage');

  epWindow.switchStep('assets');
  assert.equal(postedToParent.length, 1, '用户主动切换步骤必须向父页面发送一次 episode-step-changed');
  assert.equal(postedToParent[0].msg.type, 'episode-step-changed');
  assert.equal(postedToParent[0].msg.step, 'assets');
  assert.equal(postedToParent[0].msg.stageCode, 'S3');

  // 外层下发 gw:production-sync-stage 时必须静默切换（不回发 postMessage 死循环）
  postedToParent.length = 0;
  epWindow.dispatchEvent({
    type: 'message',
    origin: ORIGIN,
    data: { type: 'gw:production-sync-stage', stage: 'S4', pipelineId: 'pipe-ep1', projectId: 'proj-1' }
  });
  assert.equal(postedToParent.length, 0, '接收父页 gw:production-sync-stage 后不得回发 postMessage 形成回环');

  // 2) 外层 production-controller.js 接收 episode-stage-updated 后实时拉取最新 pipeline、更新 v1->v3 并刷新 CAS expected_version
  let serverVersion = 1;
  let savedPayload = null;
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
        updated.backbone_stages[1].current_content = { text: '内层 iframe 已保存的 v3 剧本' };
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

  // 模拟内层 iframe CAS 保存成功并推送 episode-stage-updated (version=3)
  serverVersion = 3;
  host.windowObj.dispatchEvent({
    type: 'message',
    origin: ORIGIN,
    data: { type: 'episode-stage-updated', pipelineId: 'pipe-ep1', stageCode: 'S2', step: 'script', version: 3 }
  });
  await new Promise(r => setTimeout(r, 20));
  assert.equal(host.byId.get('stageVersionBadge').textContent, 'v3', '收到 episode-stage-updated 后外层必须同步刷新版本号为 v3');

  // 在外层 CAS 抽屉输入本地未保存草稿，再收到 v4 推送时必须保护未保存草稿不被覆盖
  const editor = host.byId.get('stageContentEditor');
  editor.value = '外层手动未保存草稿';
  editor.dispatchEvent({ type: 'input' });
  serverVersion = 4;
  host.windowObj.dispatchEvent({
    type: 'message',
    origin: ORIGIN,
    data: { type: 'episode-stage-updated', pipelineId: 'pipe-ep1', stageCode: 'S2', step: 'script', version: 4 }
  });
  await new Promise(r => setTimeout(r, 20));
  assert.equal(editor.value, '外层手动未保存草稿', '存在未保存草稿时 iframe 回刷不得覆盖外层编辑器正文');
  assert.equal(host.byId.get('stageVersionBadge').textContent, 'v4', '同时必须刷新后端版本号 v4 以防自造 409');

  await host.controller.saveCurrentStage();
  assert.equal(savedPayload.expected_version, 4, '外层 CAS 保存必须携带回刷后的最新 expected_version=4');
});

test('QIN-784 B4 回归：项目 200 但分集列表 500 时保留真实项目标题并支持 L0 错误横幅重试恢复', async () => {
  let failEpisodes = true;
  const host = createProductionHost({
    urlSearch: '?project_id=proj-partial',
    fetchImpl: async url => {
      const target = String(url);
      if (target.includes('/api/projects/')) {
        return { ok: true, status: 200, json: async () => ({ project: { project_id: 'proj-partial', name: '真实有效项目' } }) };
      }
      if (target.startsWith('/api/episode-pipelines?')) {
        if (failEpisodes) {
          return { ok: false, status: 500, json: async () => ({ detail: '分集服务超时' }) };
        }
        return { ok: true, status: 200, json: async () => ({ pipelines: [makePipeline({ project_id: 'proj-partial' })] }) };
      }
      if (target.includes('/timeline-manifest')) {
        return { ok: true, status: 200, json: async () => ({ manifest: { tracks: [] } }) };
      }
      return { ok: true, status: 200, json: async () => ({}) };
    }
  });

  await host.controller.initRouting();
  assert.equal(host.byId.get('currentProjectDisplayTitle').textContent, '《真实有效项目》· 剧集制片工坊', '分集 500 不得把已成功获取的项目标题回滚为「项目数据未接入」');
  assert.equal(host.byId.get('episodesGrid').innerHTML.includes('重试'), true, '分集 500 必须在 L0 展示可重试错误态');

  failEpisodes = false;
  await host.controller.initRouting();
  assert.equal(host.byId.get('episodesGrid').innerHTML.includes('第一集：启程'), true, '重试成功后 L0 应正常渲染分集卡片');
});

test('QIN-784 B6 回归：慢请求防重入（300ms 延迟提交锁钮）与快速切项目乱序/AbortError 丢弃陈旧响应', async () => {
  let slowAborted = false;
  let releaseSlow = null;
  const host = createProductionHost({
    urlSearch: '?project_id=proj-slow',
    fetchImpl: async (url, options = {}) => {
      const target = String(url);
      if (target.includes('/api/projects/proj-slow')) {
        options.signal?.addEventListener?.('abort', () => { slowAborted = true; });
        return await new Promise(resolve => {
          releaseSlow = () => resolve({ ok: true, status: 200, json: async () => ({ project: { project_id: 'proj-slow', name: '慢速旧项目' } }) });
        });
      }
      if (target.includes('/api/projects/proj-fast')) {
        return { ok: true, status: 200, json: async () => ({ project: { project_id: 'proj-fast', name: '快速新项目' } }) };
      }
      if (target.startsWith('/api/episode-pipelines?')) {
        const isFast = target.includes('proj-fast');
        return {
          ok: true,
          status: 200,
          json: async () => ({
            pipelines: isFast ? [makePipeline({ project_id: 'proj-fast', pipeline_id: 'pipe-fast', episode_title: '快项目第一集' })] : []
          })
        };
      }
      if (target === '/api/episode-pipelines' && options.method === 'POST') {
        await new Promise(r => setTimeout(r, 300));
        return {
          ok: true,
          status: 201,
          json: async () => ({ pipeline: makePipeline({ project_id: 'proj-fast', pipeline_id: 'pipe-slow-created', episode_title: '慢提交新分集' }) })
        };
      }
      if (target.includes('/timeline-manifest')) {
        return { ok: true, status: 200, json: async () => ({ manifest: { tracks: [] } }) };
      }
      return { ok: true, status: 200, json: async () => ({}) };
    }
  });

  // 1) 快速切项目：先发 proj-slow，再发 proj-fast；旧请求被 abort 且迟到响应被 routingRequestSeq 丢弃
  const slowTask = host.controller.initRouting('proj-slow', false);
  const fastTask = host.controller.initRouting('proj-fast', false);
  await fastTask;
  assert.equal(slowAborted, true, '快速切项目时前序在途请求必须被 AbortController 中止');
  releaseSlow();
  await slowTask;
  assert.equal(host.byId.get('currentProjectDisplayTitle').textContent, '《快速新项目》· 剧集制片工坊', '迟到的旧项目响应不得污染当前新项目标题');
  assert.equal(host.byId.get('episodesGrid').innerHTML.includes('快项目第一集'), true, '迟到的旧项目响应不得覆盖当前分集列表');

  // 2) 300ms 慢提交防重入：提交期间 btnSubmitEpisode 保持 disabled，完成后恢复
  host.controller.openNewEpisodeModal();
  host.byId.get('newEpisodeTitle').value = '慢提交新分集';
  const submitPromise = host.controller.handleCreateEpisode();
  assert.equal(host.byId.get('btnSubmitEpisode').disabled, true, '300ms 慢提交在途期间提交按钮必须锁定');
  await submitPromise;
  assert.equal(host.byId.get('btnSubmitEpisode').disabled, false, '慢提交完成后提交按钮必须恢复可用');
  assert.equal(host.byId.get('newEpisodeModal').hidden, true, '慢提交成功后关闭弹窗');
});
