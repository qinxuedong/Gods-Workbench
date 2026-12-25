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

  const documentObj = {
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
    addEventListener() {}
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

  // AC2: 禁止残留假控件、Ellen 占位文案、Titanium-v2 与渲染端点未接入
  for (const forbidden of [
    'FLUX.1-DEV + LoRA: Titanium-v2',
    'SHOT FLOW #04',
    '渲染端点未接入',
    'Ellen',
    '849201948',
    'Steps: 30',
    'LoRA 权重'
  ]) {
    assert.equal(html.includes(forbidden), false, `production.html 不得残留假控件或占位文案：${forbidden}`);
  }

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
