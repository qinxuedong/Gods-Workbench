/**
 * QIN-805 (Issue #1162):
 * 验证：
 * 1. AC1：#productionStageRailDeck 位于 #productionWorkspace 内部，随 SPA 切页完整卸载；
 *    workbench-shell.js 的 disposeRouteController 补齐 agents.html 与 production.html，
 *    且 firstSidebar 兼容嵌套在 #productionWorkspaceBody 中的 <aside>。
 * 2. AC2：agents-controller.js 与 production-controller.js 实现幂等 dispose() 与代际守卫，
 *    慢请求晚到不向 document.body 顶部注入 #agentProjectContextBar，也不向首页左栏
 *    #contextBusContainer > .flex-1 注入 EP01 第1集；重入页面 rebind() 正常恢复。
 * 3. AC3：#agentProjectContextBar 瘦身为单行紧凑条，隐藏 55 位 UUID 视觉噪声，
 *    支持无项目名截断短 ID、复制 ID 成功反馈与剪贴板权限拒绝显式失败反馈。
 */
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { createContext, runInContext } from 'node:vm';

const shellSource = readFileSync(new URL('../../web/js/core/workbench-shell.js', import.meta.url), 'utf8');
const productionHtml = readFileSync(new URL('../../web/pages/production.html', import.meta.url), 'utf8');
const agentsSource = readFileSync(new URL('../../web/js/controllers/agents-controller.js', import.meta.url), 'utf8');
const productionSource = readFileSync(new URL('../../web/js/controllers/production-controller.js', import.meta.url), 'utf8');

function createDeferred() {
  let resolve;
  let reject;
  const promise = new Promise((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

function makeMockEl(id = '', tag = 'div') {
  const attrs = new Map();
  const listeners = new Map();
  const el = {
    id,
    tagName: tag.toUpperCase(),
    className: '',
    innerHTML: '',
    textContent: '',
    value: '',
    hidden: false,
    disabled: false,
    style: {},
    dataset: {},
    children: [],
    parentNode: null,
    get firstChild() { return this.children[0] || null; },
    classList: {
      _set: new Set(),
      add(...cls) { cls.forEach(c => this._set.add(c)); },
      remove(...cls) { cls.forEach(c => this._set.delete(c)); },
      contains(c) { return this._set.has(c); },
      toggle(c, force) {
        if (force === undefined) {
          if (this._set.has(c)) { this._set.delete(c); return false; }
          this._set.add(c); return true;
        }
        if (force) this._set.add(c); else this._set.delete(c);
        return Boolean(force);
      }
    },
    setAttribute(k, v) { attrs.set(k, String(v)); this[k] = String(v); },
    getAttribute(k) { return attrs.has(k) ? attrs.get(k) : null; },
    removeAttribute(k) { attrs.delete(k); delete this[k]; },
    addEventListener(type, fn) {
      if (!listeners.has(type)) listeners.set(type, new Set());
      listeners.get(type).add(fn);
    },
    removeEventListener(type, fn) {
      listeners.get(type)?.delete(fn);
    },
    dispatch(type, evt = {}) {
      for (const fn of [...(listeners.get(type) || [])]) fn(evt);
    },
    appendChild(child) {
      child.parentNode = this;
      this.children.push(child);
      return child;
    },
    prepend(child) {
      child.parentNode = this;
      this.children.unshift(child);
    },
    insertBefore(child, ref) {
      child.parentNode = this;
      const idx = ref ? this.children.indexOf(ref) : -1;
      if (idx >= 0) this.children.splice(idx, 0, child);
      else this.children.unshift(child);
      return child;
    },
    remove() {
      this.isRemoved = true;
      if (this.parentNode && Array.isArray(this.parentNode.children)) {
        const idx = this.parentNode.children.indexOf(this);
        if (idx >= 0) this.parentNode.children.splice(idx, 1);
      }
      this.parentNode = null;
    },
    querySelector() { return null; },
    querySelectorAll() { return []; }
  };
  return el;
}

test('AC1：production.html 将 #productionStageRailDeck 归入 #productionWorkspace，workbench-shell 路由销毁与侧栏查找生效', () => {
  const wsStart = productionHtml.indexOf('<div id="productionWorkspace"');
  const railStart = productionHtml.indexOf('<section id="productionStageRailDeck"');
  const bodyWrapStart = productionHtml.indexOf('<div id="productionWorkspaceBody"');
  const asideStart = productionHtml.indexOf('<aside class="gw-side-bus-unified');
  const mainStart = productionHtml.indexOf('<main id="productionMain"');
  const headerEnd = productionHtml.indexOf('</header>');

  assert.ok(headerEnd > 0 && wsStart > headerEnd, '#productionWorkspace 应紧随顶栏之后');
  assert.ok(railStart > wsStart, '#productionStageRailDeck 必须位于 #productionWorkspace 内部，不能放在 header 与 workspace 之间');
  assert.ok(bodyWrapStart > railStart, '#productionWorkspaceBody 应位于六阶段条下方');
  assert.ok(asideStart > bodyWrapStart && mainStart > asideStart, '<aside> 与 #productionMain 应包裹在 #productionWorkspaceBody 内部');

  // 真实提取并执行 workbench-shell.js 中的 disposeRouteController 与 firstSidebar
  const fsStart = shellSource.indexOf('function firstSidebar(');
  const fsEnd = shellSource.indexOf('function syncRouteDeck(', fsStart);
  const dispStart = shellSource.indexOf('function disposeRouteController(');
  const dispEnd = shellSource.indexOf('function refreshRouteController(', dispStart);
  assert.ok(fsStart > 0 && fsEnd > fsStart && dispStart > 0 && dispEnd > dispStart);

  const calls = [];
  const nestedAside = { id: 'nestedAside' };
  const fakeWorkspace = {
    querySelector(sel) {
      if (sel === ':scope > aside') return null;
      if (sel === 'aside.gw-page-side, aside') return nestedAside;
      return null;
    }
  };

  const ctx = createContext({
    URL,
    console,
    location: { href: 'http://127.0.0.1:2077/static/pages/production.html' },
    window: {
      WorkbenchAgents: { dispose() { calls.push('agents:dispose'); } },
      WorkbenchProduction: { dispose() { calls.push('production:dispose'); } },
      WorkbenchWorkflow: { dispose() { calls.push('workflow:dispose'); } },
      WorkbenchWorkshop: { dispose() { calls.push('workshop:dispose'); } },
      WorkbenchCollab: { dispose() { calls.push('collab:dispose'); } }
    }
  });
  runInContext(`${shellSource.slice(fsStart, fsEnd)}\n${shellSource.slice(dispStart, dispEnd)}\nthis.__exports = { firstSidebar, disposeRouteController };`, ctx);

  assert.equal(ctx.__exports.firstSidebar(fakeWorkspace), nestedAside, 'firstSidebar 必须能找到嵌套在 #productionWorkspaceBody 中的侧栏');
  ctx.__exports.disposeRouteController('http://127.0.0.1:2077/static/pages/production.html', 'http://127.0.0.1:2077/static/pages/index.html');
  ctx.__exports.disposeRouteController('http://127.0.0.1:2077/static/pages/agents.html', 'http://127.0.0.1:2077/static/pages/index.html');
  ctx.__exports.disposeRouteController('http://127.0.0.1:2077/static/pages/agents.html?project_id=a', 'http://127.0.0.1:2077/static/pages/agents.html?project_id=b');
  assert.deepEqual(calls, ['production:dispose', 'agents:dispose', 'agents:dispose']);
});

test('AC2：智能体慢请求在离页 dispose() 后晚到不得向 document.body 顶部注入 #agentProjectContextBar，重入 rebind() 可恢复', async () => {
  const slowProjects = createDeferred();
  const elements = new Map();
  let agentsMounted = true;
  let bodyPrependCount = 0;
  let bodyAppendCount = 0;

  const ensureEl = (id, tag = 'div') => {
    if (!elements.has(id)) elements.set(id, makeMockEl(id, tag));
    return elements.get(id);
  };
  ensureEl('agentsMain', 'main');
  ensureEl('agentList', 'div');
  ensureEl('agentTaskProject', 'select');
  ensureEl('agentProviderSelect', 'select');
  ensureEl('agentModelSelect', 'select');

  const bodyEl = makeMockEl('body', 'body');
  bodyEl.prepend = () => { bodyPrependCount += 1; };
  bodyEl.appendChild = () => { bodyAppendCount += 1; };

  const doc = {
    readyState: 'complete',
    body: bodyEl,
    activeElement: null,
    getElementById(id) {
      if (id === 'agentsMain' && !agentsMounted) return null;
      return elements.get(id) || null;
    },
    createElement(tag) {
      const el = makeMockEl('', tag);
      const origIdDesc = Object.getOwnPropertyDescriptor(el, 'id');
      let _id = el.id;
      Object.defineProperty(el, 'id', {
        get() { return _id; },
        set(v) {
          _id = String(v);
          elements.set(_id, el);
        },
        configurable: true,
        enumerable: true
      });
      if (origIdDesc?.value) el.id = origIdDesc.value;
      return el;
    },
    addEventListener() {}
  };

  let fetchCount = 0;
  const fetchMock = async (url) => {
    if (String(url).includes('/api/asset-registry/projects')) {
      fetchCount += 1;
      if (fetchCount === 1) return slowProjects.promise;
      return {
        ok: true,
        status: 200,
        json: async () => ({
          projects: [{ project_id: 'prj-rebind-001', name: '重入项目' }]
        })
      };
    }
    if (String(url).includes('/api/chat/config')) {
      return { ok: true, status: 200, json: async () => ({ configured: false, providers: [] }) };
    }
    if (String(url).includes('/api/agent/config')) {
      return { ok: true, status: 200, json: async () => ({ ready: false, profiles: [] }) };
    }
    return { ok: false, status: 404, json: async () => ({}) };
  };

  const windowObj = {
    location: {
      origin: 'http://127.0.0.1:2077',
      pathname: '/static/pages/agents.html',
      search: '?project_id=prj-20261227-abcdef01-2345-6789-abcd-ef0123456789fb55-3',
      href: 'http://127.0.0.1:2077/static/pages/agents.html?project_id=prj-20261227-abcdef01-2345-6789-abcd-ef0123456789fb55-3'
    },
    history: { replaceState() {} },
    localStorage: { getItem: () => null, setItem() {}, removeItem() {} },
    addEventListener() {},
    removeEventListener() {},
    fetch: fetchMock,
    URL,
    URLSearchParams
  };

  const ctx = createContext({
    window: windowObj,
    document: doc,
    location: windowObj.location,
    localStorage: windowObj.localStorage,
    fetch: fetchMock,
    URL,
    URLSearchParams,
    AbortController,
    AbortSignal: { timeout: () => undefined },
    setTimeout,
    clearTimeout,
    console
  });

  runInContext(agentsSource, ctx);
  const agents = ctx.window.WorkbenchAgents;
  assert.equal(typeof agents.dispose, 'function', 'WorkbenchAgents 必须导出 dispose()');

  // 模拟立即切到首页：销毁控制器并移除 #agentsMain 与旧 bar
  agents.dispose();
  agents.dispose(); // 幂等验证
  agentsMounted = false;
  elements.delete('agentProjectContextBar');

  // 放行慢请求：不得向 document.body 注入任何节点
  slowProjects.resolve({
    ok: true,
    status: 200,
    json: async () => ({
      projects: [{ project_id: 'prj-20261227-abcdef01-2345-6789-abcd-ef0123456789fb55-3', name: '长风破浪' }]
    })
  });
  await new Promise(r => setTimeout(r, 25));

  assert.equal(bodyPrependCount, 0, '离页后慢响应绝不得向 document.body.prepend 注入上下文条');
  assert.equal(bodyAppendCount, 0, '离页后慢响应绝不得向 document.body.appendChild 注入上下文条');
  assert.equal(elements.get('agentProjectContextBar'), undefined, '离页后不得重建 #agentProjectContextBar');

  // 切回智能体页并 rebind()：应正常恢复
  agentsMounted = true;
  windowObj.location.search = '?project_id=prj-rebind-001';
  windowObj.location.href = 'http://127.0.0.1:2077/static/pages/agents.html?project_id=prj-rebind-001';
  agents.rebind();
  await new Promise(r => setTimeout(r, 25));

  const restoredBar = elements.get('agentProjectContextBar');
  assert.ok(restoredBar, 'rebind() 后应恢复渲染 #agentProjectContextBar');
  assert.equal(restoredBar.parentNode, elements.get('agentsMain'), '上下文条只能挂在 #agentsMain 下');
  assert.match(restoredBar.innerHTML, /当前项目：重入项目/);
});

test('AC2：剧集制片慢请求离页 dispose() 后晚到不得向首页 #contextBusContainer > .flex-1 注入 EP01 第1集，重入可恢复', async () => {
  const slowPipelines = createDeferred();
  let onProductionPage = true;
  const homeBusContent = makeMockEl('homeBusContent', 'div');
  homeBusContent.innerHTML = '<div data-home-bus="1">首页工作流节点</div>';

  const prodWorkspace = makeMockEl('productionWorkspace', 'div');
  const prodBusList = makeMockEl('productionBusList', 'div');
  const prodStageRail = makeMockEl('productionStageRail', 'div');
  const prodMain = makeMockEl('productionMain', 'main');
  const prodMap = new Map([
    ['productionWorkspace', prodWorkspace],
    ['productionBusList', prodBusList],
    ['productionStageRail', prodStageRail],
    ['productionMain', prodMain],
    ['currentProjectDisplayTitle', makeMockEl('currentProjectDisplayTitle', 'h1')],
    ['catalogEpisodePills', makeMockEl('catalogEpisodePills', 'div')],
    ['catalogEpisodeTag', makeMockEl('catalogEpisodeTag', 'span')],
    ['sceneCatalogList', makeMockEl('sceneCatalogList', 'div')],
    ['shotTrackList', makeMockEl('shotTrackList', 'div')],
    ['productionL0OverviewSection', makeMockEl('productionL0OverviewSection', 'section')],
    ['productionL0EpisodeGrid', makeMockEl('productionL0EpisodeGrid', 'div')]
  ]);

  const doc = {
    readyState: 'complete',
    documentElement: {
      getAttribute: () => 'dark',
      classList: { contains: () => false }
    },
    body: makeMockEl('body', 'body'),
    getElementById(id) {
      if (!onProductionPage) return null;
      return prodMap.get(id) || null;
    },
    querySelector(sel) {
      if (sel === '#contextBusContainer > .flex-1') {
        return onProductionPage ? prodBusList : homeBusContent;
      }
      return null;
    },
    querySelectorAll() { return []; },
    addEventListener() {},
    removeEventListener() {}
  };

  let pipelineCalls = 0;
  const fetchMock = async (url) => {
    const u = String(url);
    if (u.includes('/api/projects/prj-ep-01')) {
      return { ok: true, status: 200, json: async () => ({ project: { project_id: 'prj-ep-01', name: '测试剧集项目' } }) };
    }
    if (u.includes('/api/episode-pipelines?project_id=prj-ep-01')) {
      pipelineCalls += 1;
      if (pipelineCalls === 1) return slowPipelines.promise;
      return {
        ok: true,
        status: 200,
        json: async () => ({
          pipelines: [{ pipeline_id: 'ep-0001', project_id: 'prj-ep-01', title: '第1集', stages: [] }]
        })
      };
    }
    if (u.includes('/timeline-manifest')) {
      return { ok: false, status: 404, json: async () => ({ detail: { code: 'NOT_FOUND' } }) };
    }
    return { ok: true, status: 200, json: async () => ({}) };
  };

  const storage = new Map([['workspace_project_id', 'prj-ep-01']]);
  const windowObj = {
    location: {
      origin: 'http://127.0.0.1:2077',
      pathname: '/static/pages/production.html',
      search: '?project_id=prj-ep-01',
      href: 'http://127.0.0.1:2077/static/pages/production.html?project_id=prj-ep-01'
    },
    history: { replaceState() {} },
    localStorage: {
      getItem: k => storage.get(k) ?? null,
      setItem: (k, v) => storage.set(k, String(v)),
      removeItem: k => storage.delete(k)
    },
    addEventListener() {},
    removeEventListener() {},
    fetch: fetchMock,
    setTimeout,
    clearTimeout,
    URL,
    URLSearchParams
  };

  const ctx = createContext({
    window: windowObj,
    document: doc,
    location: windowObj.location,
    localStorage: windowObj.localStorage,
    fetch: fetchMock,
    URL,
    URLSearchParams,
    AbortController,
    setTimeout,
    clearTimeout,
    console
  });

  runInContext(productionSource, ctx);
  const prod = ctx.window.WorkbenchProduction;
  assert.equal(typeof prod.dispose, 'function', 'WorkbenchProduction 必须导出 dispose()');

  // 等第一个 /api/projects 完成，让 /api/episode-pipelines 进入挂起态
  await new Promise(r => setTimeout(r, 15));
  assert.equal(pipelineCalls, 1, '应已发起第一轮分集列表请求');

  // 立即模拟切到首页：dispose + 切换 DOM 到首页（存在 #contextBusContainer > .flex-1）
  prod.dispose();
  prod.dispose(); // 幂等
  onProductionPage = false;

  // 放行慢请求：返回 EP01 第1集
  slowPipelines.resolve({
    ok: true,
    status: 200,
    json: async () => ({
      pipelines: [{ pipeline_id: 'ep-0001', project_id: 'prj-ep-01', title: '第1集', stages: [] }]
    })
  });
  await new Promise(r => setTimeout(r, 25));

  assert.equal(homeBusContent.innerHTML, '<div data-home-bus="1">首页工作流节点</div>', '晚到响应不得向首页左栏写入 EP01 第1集');
  assert.doesNotMatch(homeBusContent.innerHTML, /EP01|第1集/);

  // 离页状态下外部（如 global-agent-drawer）调用 reloadBus 也不得污染首页
  const staleReload = await prod.reloadBus();
  assert.equal(staleReload, false);
  assert.equal(homeBusContent.innerHTML, '<div data-home-bus="1">首页工作流节点</div>');

  // 切回剧集制片页并 rebind()：恢复正常渲染
  onProductionPage = true;
  prodBusList.innerHTML = '';
  const ok = await prod.rebind();
  assert.equal(ok, true, '切回剧集制片页 rebind() 应恢复成功');
  assert.match(prodBusList.innerHTML, /EP01/, '切回后应在 #productionBusList 正常渲染 EP01');
});

test('AC3：#agentProjectContextBar 瘦身为单行紧凑条，隐藏长 UUID、无名截断短 ID、复制成功与权限失败显式反馈', async () => {
  const fullUuid = 'prj-20261227-abcdef01-2345-6789-abcd-ef0123456789fb55-3';
  const elements = new Map();
  const ensureEl = (id, tag = 'div') => {
    if (!elements.has(id)) elements.set(id, makeMockEl(id, tag));
    return elements.get(id);
  };
  ensureEl('agentsMain', 'main');
  ensureEl('agentList', 'div');
  ensureEl('agentTaskProject', 'select');
  ensureEl('agentProviderSelect', 'select');
  ensureEl('agentModelSelect', 'select');
  const statusEl = ensureEl('agentCopyProjectIdStatus', 'span');
  const copyBtnEl = ensureEl('agentCopyProjectIdBtn', 'button');

  const doc = {
    readyState: 'complete',
    body: makeMockEl('body', 'body'),
    activeElement: null,
    getElementById(id) { return elements.get(id) || null; },
    createElement(tag) {
      const el = makeMockEl('', tag);
      let _id = '';
      Object.defineProperty(el, 'id', {
        get() { return _id; },
        set(v) { _id = String(v); elements.set(_id, el); },
        configurable: true,
        enumerable: true
      });
      return el;
    },
    addEventListener() {}
  };

  const copied = [];
  let shouldRejectClipboard = false;
  const navigatorMock = {
    clipboard: {
      async writeText(text) {
        if (shouldRejectClipboard) throw new Error('NotAllowedError');
        copied.push(text);
      }
    }
  };

  const fetchMock = async (url) => {
    if (String(url).includes('/api/asset-registry/projects')) {
      return {
        ok: true,
        status: 200,
        json: async () => ({ projects: [{ project_id: fullUuid, name: '长风破浪' }] })
      };
    }
    return { ok: true, status: 200, json: async () => ({ configured: false, providers: [], ready: false, profiles: [] }) };
  };

  const windowObj = {
    location: {
      origin: 'http://127.0.0.1:2077',
      pathname: '/static/pages/agents.html',
      search: `?project_id=${fullUuid}`,
      href: `http://127.0.0.1:2077/static/pages/agents.html?project_id=${fullUuid}`
    },
    history: { replaceState() {} },
    localStorage: { getItem: () => null, setItem() {}, removeItem() {} },
    addEventListener() {},
    removeEventListener() {},
    fetch: fetchMock,
    URL,
    URLSearchParams
  };

  const ctx = createContext({
    window: windowObj,
    document: doc,
    navigator: navigatorMock,
    location: windowObj.location,
    localStorage: windowObj.localStorage,
    fetch: fetchMock,
    URL,
    URLSearchParams,
    AbortController,
    AbortSignal: { timeout: () => undefined },
    setTimeout,
    clearTimeout,
    console
  });

  runInContext(agentsSource, ctx);
  await new Promise(r => setTimeout(r, 25));

  const bar = elements.get('agentProjectContextBar');
  assert.ok(bar, '应生成单行紧凑上下文条');
  assert.doesNotMatch(bar.innerHTML, /<dl\b|<dt\b|当前项目上下文/, '不得再渲染双行大卡片');
  assert.match(bar.innerHTML, /当前项目：长风破浪/, '有项目名时应显示「当前项目：<项目名>」');
  assert.match(bar.innerHTML, /id="agentCopyProjectIdBtn"/, '应包含小号复制 ID 按钮');
  assert.match(bar.innerHTML, /href="\/static\/pages\/projects\.html"/, '右侧应保留不带 project_id 的回到项目中心链接');
  assert.equal(bar.getAttribute('data-project-id'), fullUuid, '完整 project_id 必须保存在 data-project-id');

  // 视觉纯文本（剥除 HTML 标签属性后）不得裸露 55 位完整 UUID
  const visibleText = bar.innerHTML.replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim();
  assert.equal(visibleText.includes(fullUuid), false, '默认视觉文本不得铺开展示 55 位完整 UUID');

  // 无项目名时展示截断短 ID
  ctx.window.WorkbenchAgents.setProjectId(fullUuid, null, { persist: false });
  const visibleNoName = bar.innerHTML.replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim();
  assert.match(visibleNoName, /当前项目：prj-\.\.\.fb55-3/, '无项目名时应展示截断短 ID');
  assert.equal(visibleNoName.includes(fullUuid), false, '无项目名时视觉文本仍不得裸露完整 55 位 UUID');

  // 复制 ID 成功反馈
  const okCopy = await ctx.window.WorkbenchAgents.copyProjectId(fullUuid);
  assert.equal(okCopy, true);
  assert.deepEqual(copied, [fullUuid], '复制按钮必须复制完整 project_id');
  assert.equal(statusEl.textContent, '已复制');
  assert.equal(statusEl.getAttribute('data-copy-state'), 'copied');
  assert.equal(copyBtnEl.getAttribute('data-copy-state'), 'copied');

  // 复制 ID 权限拒绝：显式失败反馈，不得伪装成功
  shouldRejectClipboard = true;
  const failCopy = await ctx.window.WorkbenchAgents.copyProjectId(fullUuid);
  assert.equal(failCopy, false);
  assert.equal(statusEl.textContent, '复制失败');
  assert.equal(statusEl.getAttribute('data-copy-state'), 'error');
  assert.equal(copyBtnEl.getAttribute('data-copy-state'), 'error');

  ctx.window.WorkbenchAgents.dispose();
});
