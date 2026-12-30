/**
 * QIN-805 专项回归测试：
 * - AC1：#productionStageRailDeck 归属 #productionWorkspace；完整加载真实 workbench-shell.js 走 SPA 切页触发 dispose 并卸载六阶段条，nested aside 仍可被 firstSidebar 识别。
 * - AC2：agents-controller.js / production-controller.js 幂等 dispose()、非本页/缺主容器零兜底注入、跨 dispose→rebind 确定性乱序代际守卫、loadVideoModels/providersReqSeq 守卫与 rebind() 恢复。
 * - AC3：#agentProjectContextBar 瘦身为单行紧凑条，默认隐藏长 UUID、无名折叠短 ID、复制 ID 显式成功/失败反馈、回到项目中心不带 project_id。
 */
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { createContext, runInContext } from 'node:vm';

const productionHtml = readFileSync(new URL('../../web/pages/production.html', import.meta.url), 'utf8');
const shellSource = readFileSync(new URL('../../web/js/core/workbench-shell.js', import.meta.url), 'utf8');
const agentsSource = readFileSync(new URL('../../web/js/controllers/agents-controller.js', import.meta.url), 'utf8');
import { readProductionControllerBundle } from './production-bundle-harness.mjs';

const productionSource = readProductionControllerBundle();

function createDeferred() {
  let resolve;
  let reject;
  const promise = new Promise((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

async function flushMicrotasks(rounds = 8) {
  for (let i = 0; i < rounds; i += 1) {
    await Promise.resolve();
  }
}

function makeMockEl(id = '', tagName = 'div', attrs = {}) {
  const attributes = new Map(Object.entries(attrs).map(([k, v]) => [k, String(v)]));
  if (id) attributes.set('id', id);
  const listeners = new Map();
  const classes = new Set(String(attrs.class || '').split(/\s+/).filter(Boolean));
  const el = {
    id,
    tagName: tagName.toUpperCase(),
    children: [],
    parentNode: null,
    parentElement: null,
    style: {
      cssText: '',
      removeProperty(prop) { delete this[prop]; },
      setProperty(prop, val) { this[prop] = String(val); }
    },
    dataset: {},
    value: '',
    textContent: '',
    innerHTML: '',
    hidden: false,
    inert: false,
    tabIndex: 0,
    get className() { return [...classes].join(' '); },
    set className(val) {
      classes.clear();
      for (const token of String(val || '').split(/\s+/).filter(Boolean)) classes.add(token);
    },
    get attributes() {
      return [...attributes.entries()].map(([name, value]) => ({ name, value }));
    },
    classList: {
      add(...tokens) { tokens.forEach(t => classes.add(t)); },
      remove(...tokens) { tokens.forEach(t => classes.delete(t)); },
      contains(token) { return classes.has(token); },
      toggle(token, force) {
        if (force === undefined) {
          if (classes.has(token)) { classes.delete(token); return false; }
          classes.add(token);
          return true;
        }
        if (force) classes.add(token);
        else classes.delete(token);
        return Boolean(force);
      }
    },
    get firstChild() { return el.children[0] || null; },
    get firstElementChild() { return el.children[0] || null; },
    get lastElementChild() { return el.children[el.children.length - 1] || null; },
    get nextSibling() {
      if (!el.parentNode) return null;
      const idx = el.parentNode.children.indexOf(el);
      return idx >= 0 ? (el.parentNode.children[idx + 1] || null) : null;
    },
    get previousElementSibling() {
      if (!el.parentNode) return null;
      const idx = el.parentNode.children.indexOf(el);
      return idx > 0 ? (el.parentNode.children[idx - 1] || null) : null;
    },
    setAttribute(k, v) {
      attributes.set(k, String(v));
      if (k === 'id') el.id = String(v);
      if (k === 'class') el.className = String(v);
      if (k === 'href') el.href = String(v);
    },
    getAttribute(k) { return attributes.has(k) ? attributes.get(k) : null; },
    hasAttribute(k) { return attributes.has(k); },
    removeAttribute(k) { attributes.delete(k); },
    appendChild(child) {
      if (child.parentNode) child.remove();
      child.parentNode = el;
      child.parentElement = el;
      el.children.push(child);
      return child;
    },
    prepend(child) {
      if (child.parentNode) child.remove();
      child.parentNode = el;
      child.parentElement = el;
      el.children.unshift(child);
      return child;
    },
    insertBefore(child, ref) {
      if (child.parentNode) child.remove();
      const idx = ref ? el.children.indexOf(ref) : -1;
      if (idx < 0) el.children.unshift(child);
      else el.children.splice(idx, 0, child);
      child.parentNode = el;
      child.parentElement = el;
      return child;
    },
    replaceWith(nextNode) {
      const parent = el.parentNode;
      if (!parent) return;
      const idx = parent.children.indexOf(el);
      if (idx < 0) return;
      el.parentNode = null;
      el.parentElement = null;
      nextNode.parentNode = parent;
      nextNode.parentElement = parent;
      parent.children.splice(idx, 1, nextNode);
    },
    remove() {
      if (!el.parentNode) return;
      el.parentNode.children = el.parentNode.children.filter(c => c !== el);
      el.parentNode = null;
      el.parentElement = null;
    },
    contains(node) {
      if (!node) return false;
      if (node === el) return true;
      return el.children.some(child => child.contains(node));
    },
    matches(sel) {
      const parts = String(sel || '').split(',').map(s => s.trim()).filter(Boolean);
      return parts.some(part => {
        if (part === 'a') return el.tagName === 'A';
        if (part === 'button') return el.tagName === 'BUTTON';
        if (part === 'aside') return el.tagName === 'ASIDE';
        if (part === 'aside.gw-page-side') return el.tagName === 'ASIDE' && classes.has('gw-page-side');
        if (part === '.tree-node-card') return classes.has('tree-node-card');
        if (part === '.nav-pill-btn[href]') return classes.has('nav-pill-btn') && attributes.has('href');
        if (part === '.tree-node-card[href]') return classes.has('tree-node-card') && attributes.has('href');
        if (part === '.app-shell-workspace') return classes.has('app-shell-workspace');
        if (part === '[disabled]') return attributes.has('disabled');
        if (part === '[aria-disabled="true"]') return attributes.get('aria-disabled') === 'true';
        if (part.startsWith('#')) return el.id === part.slice(1);
        if (part.startsWith('.')) return classes.has(part.slice(1));
        return el.tagName === part.toUpperCase();
      });
    },
    closest(sel) {
      let cur = el;
      while (cur) {
        if (cur.matches(sel)) return cur;
        cur = cur.parentNode;
      }
      return null;
    },
    addEventListener(type, fn) {
      if (!listeners.has(type)) listeners.set(type, []);
      listeners.get(type).push(fn);
    },
    removeEventListener(type, fn) {
      if (!listeners.has(type)) return;
      listeners.set(type, listeners.get(type).filter(item => item !== fn));
    },
    emit(type, evt = {}) {
      for (const fn of [...(listeners.get(type) || [])]) {
        fn({
          target: el,
          button: 0,
          defaultPrevented: false,
          preventDefault() { this.defaultPrevented = true; },
          ...evt
        });
      }
    },
    querySelector(sel) {
      return el.querySelectorAll(sel)[0] || null;
    },
    querySelectorAll(sel) {
      const results = [];
      const visit = (node, directOnly) => {
        for (const child of node.children) {
          if (sel.startsWith(':scope > ')) {
            const sub = sel.slice(':scope > '.length);
            if (child.matches(sub)) results.push(child);
          } else {
            if (child.matches(sel)) results.push(child);
            if (!directOnly) visit(child, false);
          }
        }
      };
      visit(el, sel.startsWith(':scope > '));
      return results;
    },
    cloneNode(deep = true) {
      const copy = makeMockEl(el.id, el.tagName.toLowerCase(), Object.fromEntries(attributes.entries()));
      copy.textContent = el.textContent;
      copy.innerHTML = el.innerHTML;
      if (deep) {
        for (const child of el.children) copy.appendChild(child.cloneNode(true));
      }
      return copy;
    },
    focus() {},
    click() {}
  };
  if (attrs.href) el.href = String(attrs.href);
  return el;
}

test('AC1（静态契约辅助断言）：production.html 将 #productionStageRailDeck 归入 #productionWorkspace 且位于 #productionWorkspaceBody 之前', () => {
  const wsIdx = productionHtml.indexOf('id="productionWorkspace"');
  const railIdx = productionHtml.indexOf('id="productionStageRailDeck"');
  const bodyIdx = productionHtml.indexOf('id="productionWorkspaceBody"');
  const mainIdx = productionHtml.indexOf('id="productionMain"');
  assert.ok(wsIdx > 0, 'production.html 必须包含 #productionWorkspace');
  assert.ok(railIdx > wsIdx, '#productionStageRailDeck 必须位于 #productionWorkspace 内部');
  assert.ok(bodyIdx > railIdx, '#productionWorkspaceBody 必须位于 #productionStageRailDeck 之后');
  assert.ok(mainIdx > bodyIdx, '#productionMain 必须位于 #productionWorkspaceBody 内部');
});

test('AC1 & AC2（真实完整加载 workbench-shell.js）：SPA 切页触发 production/agents dispose()、卸载 #productionStageRailDeck 并识别嵌套侧栏', async () => {
  const docListeners = new Map();
  const winListeners = new Map();

  const body = makeMockEl('body', 'body');
  const head = makeMockEl('head', 'head');
  const header = makeMockEl('topbarMasterDeck', 'header', { class: 'topbar-master-deck' });
  const navToHome = makeMockEl('navHome', 'a', { class: 'nav-pill-btn', href: '/static/pages/index.html' });
  const navToAgents = makeMockEl('navAgents', 'a', { class: 'nav-pill-btn', href: '/static/pages/agents.html' });
  const navToProjects = makeMockEl('navProjects', 'a', { class: 'nav-pill-btn', href: '/static/pages/projects.html' });
  header.appendChild(navToHome);
  header.appendChild(navToAgents);
  header.appendChild(navToProjects);
  body.appendChild(header);

  // 初始挂载 production.html 工作区：#productionWorkspace > (#productionStageRailDeck + #productionWorkspaceBody > aside.gw-page-side + #productionMain)
  const prodWs = makeMockEl('productionWorkspace', 'div', { class: 'app-shell-workspace' });
  const railDeck = makeMockEl('productionStageRailDeck', 'div');
  const prodBody = makeMockEl('productionWorkspaceBody', 'div');
  const nestedAside = makeMockEl('productionSidebar', 'aside', { class: 'gw-page-side' });
  const treeNode = makeMockEl('epCard1', 'div', { class: 'tree-node-card' });
  nestedAside.appendChild(treeNode);
  const prodMain = makeMockEl('productionMain', 'main');
  prodBody.appendChild(nestedAside);
  prodBody.appendChild(prodMain);
  prodWs.appendChild(railDeck);
  prodWs.appendChild(prodBody);
  body.appendChild(prodWs);

  const doc = {
    readyState: 'complete',
    title: '剧集制片',
    head,
    body,
    documentElement: makeMockEl('html', 'html'),
    getElementById(id) {
      return body.querySelector(`#${id}`);
    },
    querySelector(sel) {
      return body.querySelector(sel);
    },
    querySelectorAll(sel) {
      return body.querySelectorAll(sel);
    },
    createElement(tag) {
      return makeMockEl('', tag);
    },
    importNode(node, deep) {
      return node.cloneNode(deep);
    },
    addEventListener(type, fn) {
      if (!docListeners.has(type)) docListeners.set(type, []);
      docListeners.get(type).push(fn);
    },
    removeEventListener(type, fn) {
      if (!docListeners.has(type)) return;
      docListeners.set(type, docListeners.get(type).filter(item => item !== fn));
    }
  };

  function dispatchDocClick(target) {
    for (const fn of [...(docListeners.get('click') || [])]) {
      fn({
        target,
        button: 0,
        metaKey: false,
        ctrlKey: false,
        shiftKey: false,
        altKey: false,
        defaultPrevented: false,
        preventDefault() { this.defaultPrevented = true; }
      });
    }
  }

  // 根据不同目标页构建 DOMParser 解析返回的真实工作区树
  class MockDOMParser {
    parseFromString(html) {
      const parsedBody = makeMockEl('parsedBody', 'body');
      let title = '工作台';
      if (html.includes('homeWorkspace')) {
        title = '首页';
        parsedBody.appendChild(makeMockEl('homeWorkspace', 'div', { class: 'app-shell-workspace' }));
      } else if (html.includes('agentsWorkspace')) {
        title = '智能体';
        const ws = makeMockEl('agentsWorkspace', 'div', { class: 'app-shell-workspace' });
        ws.appendChild(makeMockEl('agentsMain', 'main'));
        parsedBody.appendChild(ws);
      } else if (html.includes('projectsWorkspace')) {
        title = '项目中心';
        parsedBody.appendChild(makeMockEl('projectsWorkspace', 'div', { class: 'app-shell-workspace' }));
      }
      return {
        title,
        head: makeMockEl('parsedHead', 'head'),
        body: parsedBody,
        querySelector: sel => parsedBody.querySelector(sel),
        querySelectorAll: sel => parsedBody.querySelectorAll(sel)
      };
    }
  }

  let prodDisposeCount = 0;
  let agentsDisposeCount = 0;
  let agentsRebindCount = 0;
  let routeLoadedCount = 0;

  const locationObj = {
    origin: 'http://127.0.0.1:2077',
    pathname: '/static/pages/production.html',
    search: '',
    hash: '',
    href: 'http://127.0.0.1:2077/static/pages/production.html'
  };

  const historyObj = {
    pushState(_s, _t, url) {
      const u = new URL(String(url), locationObj.origin);
      locationObj.href = u.href;
      locationObj.pathname = u.pathname;
      locationObj.search = u.search;
      locationObj.hash = u.hash;
    },
    replaceState(_s, _t, url) {
      const u = new URL(String(url), locationObj.origin);
      locationObj.href = u.href;
      locationObj.pathname = u.pathname;
      locationObj.search = u.search;
      locationObj.hash = u.hash;
    }
  };

  const fetchMock = async (url) => {
    const u = String(url);
    if (u.includes('index.html')) {
      return { ok: true, status: 200, text: async () => '<div id="homeWorkspace" class="app-shell-workspace"></div>', json: async () => ({}) };
    }
    if (u.includes('agents.html')) {
      return { ok: true, status: 200, text: async () => '<div id="agentsWorkspace" class="app-shell-workspace"><main id="agentsMain"></main></div>', json: async () => ({}) };
    }
    if (u.includes('projects.html')) {
      return { ok: true, status: 200, text: async () => '<div id="projectsWorkspace" class="app-shell-workspace"></div>', json: async () => ({}) };
    }
    return { ok: true, status: 200, text: async () => '', json: async () => ({}) };
  };

  const storage = new Map();
  const localStorageMock = {
    getItem: k => storage.get(k) ?? null,
    setItem: (k, v) => storage.set(k, String(v)),
    removeItem: k => storage.delete(k)
  };

  const windowObj = {
    location: locationObj,
    history: historyObj,
    document: doc,
    localStorage: localStorageMock,
    sessionStorage: localStorageMock,
    fetch: fetchMock,
    DOMParser: MockDOMParser,
    URL,
    URLSearchParams,
    CustomEvent: class CustomEvent { constructor(type, init = {}) { this.type = type; this.detail = init.detail; } },
    MutationObserver: class MutationObserver { observe() {} disconnect() {} },
    WorkbenchProduction: { dispose() { prodDisposeCount += 1; } },
    WorkbenchAgents: { dispose() { agentsDisposeCount += 1; }, rebind() { agentsRebindCount += 1; } },
    addEventListener(type, fn) {
      if (!winListeners.has(type)) winListeners.set(type, []);
      winListeners.get(type).push(fn);
    },
    removeEventListener(type, fn) {
      if (!winListeners.has(type)) return;
      winListeners.set(type, winListeners.get(type).filter(item => item !== fn));
    },
    dispatchEvent(evt) {
      if (evt?.type === 'gw:route-loaded') routeLoadedCount += 1;
      for (const fn of [...(winListeners.get(evt?.type) || [])]) fn(evt);
    },
    setTimeout,
    clearTimeout,
    setInterval: () => 0,
    clearInterval: () => {},
    matchMedia: () => ({ matches: false, addEventListener() {}, removeEventListener() {} }),
    requestAnimationFrame: fn => fn(),
    scrollTo() {}
  };
  windowObj.window = windowObj;
  windowObj.self = windowObj;
  windowObj.top = windowObj;

  const ctx = createContext({
    ...windowObj,
    console,
    AbortController
  });

  // 完整执行真实 workbench-shell.js（零源码切片）
  runInContext(shellSource, ctx, { filename: 'web/js/core/workbench-shell.js' });
  await flushMicrotasks();

  // 1. 验证 firstSidebar 能穿透 #productionWorkspaceBody 找到嵌套的 aside.gw-page-side（bindSelection 已为 .tree-node-card 设置 role=button）
  assert.equal(treeNode.getAttribute('role'), 'button', 'firstSidebar 必须能找到嵌套在 #productionWorkspaceBody 内的 aside 并初始化 .tree-node-card');
  assert.equal(treeNode.getAttribute('aria-pressed'), 'false');
  assert.ok(doc.getElementById('productionStageRailDeck'), '切页前 #productionStageRailDeck 存在');

  // 2. 真实点击导航链接：production.html → index.html
  dispatchDocClick(navToHome);
  await flushMicrotasks(20);

  assert.equal(prodDisposeCount, 1, '从 production.html 切到 index.html 时真实 workbench-shell.js 必须调用 WorkbenchProduction.dispose()');
  assert.equal(doc.getElementById('productionStageRailDeck'), null, '切到 index.html 后 #productionStageRailDeck 必须随工作区卸载');
  assert.ok(doc.getElementById('homeWorkspace'), 'index.html 工作区应已挂载');
  assert.equal(routeLoadedCount, 1);

  // 3. 继续 SPA 切页：index.html → agents.html → projects.html
  dispatchDocClick(navToAgents);
  await flushMicrotasks(20);
  assert.ok(doc.getElementById('agentsWorkspace'), 'agents.html 工作区应已挂载');
  assert.ok(agentsRebindCount >= 1, '进入 agents.html 后应触发 WorkbenchAgents.rebind()');

  dispatchDocClick(navToProjects);
  await flushMicrotasks(20);
  assert.equal(agentsDisposeCount, 1, '从 agents.html 切到 projects.html 时真实 workbench-shell.js 必须调用 WorkbenchAgents.dispose()');
  assert.equal(doc.getElementById('productionStageRailDeck'), null, 'projects.html 不得残留 #productionStageRailDeck');
});

test('AC2（F2 P3 反假护栏）：未 dispose 时 #agentsMain 缺失或非 agents.html 路径调用 setProjectId/renderProjectContext 严禁向 document.body 兜底注入', async () => {
  const elements = new Map();
  let agentsMainMounted = false;
  let bodyPrependCount = 0;
  let bodyAppendCount = 0;

  const ensureEl = (id, tag = 'div') => {
    if (!elements.has(id)) elements.set(id, makeMockEl(id, tag));
    return elements.get(id);
  };
  ensureEl('agentList', 'div');
  ensureEl('agentTaskProject', 'select');

  const bodyEl = makeMockEl('body', 'body');
  const origPrepend = bodyEl.prepend.bind(bodyEl);
  const origAppend = bodyEl.appendChild.bind(bodyEl);
  bodyEl.prepend = child => { bodyPrependCount += 1; return origPrepend(child); };
  bodyEl.appendChild = child => { bodyAppendCount += 1; return origAppend(child); };

  const doc = {
    readyState: 'complete',
    body: bodyEl,
    getElementById(id) {
      if (id === 'agentsMain') return agentsMainMounted ? ensureEl('agentsMain', 'main') : null;
      return elements.get(id) || null;
    },
    querySelector(sel) {
      if (sel === '#agentProjectContextBar') return elements.get('agentProjectContextBar') || null;
      return null;
    },
    querySelectorAll() { return []; },
    createElement(tag) {
      const el = makeMockEl('', tag);
      const origSetAttr = el.setAttribute.bind(el);
      el.setAttribute = (k, v) => {
        origSetAttr(k, v);
        if (k === 'id') elements.set(String(v), el);
      };
      let _id = '';
      Object.defineProperty(el, 'id', {
        get: () => _id,
        set: v => {
          _id = String(v);
          if (_id) elements.set(_id, el);
        }
      });
      return el;
    },
    addEventListener() {}
  };

  const fetchMock = async (url) => {
    if (String(url).includes('/api/asset-registry/projects')) {
      return { ok: true, status: 200, json: async () => ({ projects: [{ project_id: 'prj-p3-guard', name: '护栏测试项目' }] }) };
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
      search: '?project_id=prj-p3-guard',
      href: 'http://127.0.0.1:2077/static/pages/agents.html?project_id=prj-p3-guard'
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

  runInContext(agentsSource, ctx, { filename: 'web/js/controllers/agents-controller.js' });
  const agents = ctx.window.WorkbenchAgents;
  await flushMicrotasks(15);

  // 场景 1：未 dispose、pathname 仍是 agents.html，但 #agentsMain 缺失 → 调用 setProjectId 严禁回落 document.body.prepend
  agents.setProjectId('prj-p3-guard');
  await flushMicrotasks(15);
  assert.equal(bodyPrependCount, 0, '#agentsMain 缺失且未 dispose 时绝不得向 document.body.prepend 兜底注入');
  assert.equal(bodyAppendCount, 0, '#agentsMain 缺失且未 dispose 时绝不得向 document.body.appendChild 兜底注入');
  assert.equal(elements.get('agentProjectContextBar'), undefined, '#agentsMain 缺失时不得创建 #agentProjectContextBar');

  // 场景 2：未 dispose、切到非 agents.html 路径（真实非智能体页无 #agentsMain）→ 亦不得向 body 注入或创建上下文条
  agentsMainMounted = false;
  windowObj.location.pathname = '/static/pages/index.html';
  windowObj.location.href = 'http://127.0.0.1:2077/static/pages/index.html';
  agents.setProjectId('prj-p3-guard');
  await flushMicrotasks(15);
  assert.equal(bodyPrependCount, 0, '非 agents.html 路径下不得向 body 注入');
  assert.equal(elements.get('agentProjectContextBar'), undefined, '非 agents.html 路径下不得渲染 #agentProjectContextBar');
});

test('AC2（F3 P2 确定性乱序测试）：agents 控制器 dispose() → rebind() 后新请求 B 先完成，旧慢请求 A 后达不得覆盖新代际上下文', async () => {
  const deferredA = createDeferred();
  const deferredB = createDeferred();
  const elements = new Map();
  let bodyPrependCount = 0;

  const ensureEl = (id, tag = 'div') => {
    if (!elements.has(id)) elements.set(id, makeMockEl(id, tag));
    return elements.get(id);
  };
  ensureEl('agentsMain', 'main');
  ensureEl('agentList', 'div');
  ensureEl('agentTaskProject', 'select');

  const bodyEl = makeMockEl('body', 'body');
  const origPrepend = bodyEl.prepend.bind(bodyEl);
  bodyEl.prepend = child => { bodyPrependCount += 1; return origPrepend(child); };

  const doc = {
    readyState: 'complete',
    body: bodyEl,
    getElementById(id) { return elements.get(id) || null; },
    querySelector(sel) {
      if (sel === '#agentProjectContextBar') return elements.get('agentProjectContextBar') || null;
      return null;
    },
    querySelectorAll() { return []; },
    createElement(tag) {
      const el = makeMockEl('', tag);
      let _id = '';
      Object.defineProperty(el, 'id', {
        get: () => _id,
        set: v => {
          _id = String(v);
          if (_id) elements.set(_id, el);
        }
      });
      return el;
    },
    addEventListener() {}
  };

  let projectReqCount = 0;
  const fetchMock = async (url) => {
    if (String(url).includes('/api/asset-registry/projects')) {
      projectReqCount += 1;
      if (projectReqCount === 1) return deferredA.promise;
      return deferredB.promise;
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
      search: '?project_id=prj-stale-A',
      href: 'http://127.0.0.1:2077/static/pages/agents.html?project_id=prj-stale-A'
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

  runInContext(agentsSource, ctx, { filename: 'web/js/controllers/agents-controller.js' });
  const agents = ctx.window.WorkbenchAgents;
  await flushMicrotasks(10);
  assert.equal(projectReqCount, 1, '代际 A 应已发起首轮项目校验请求');

  // 离页 dispose()（幂等）→ 切回新项目并 rebind()（state.disposed 已复位为 false，#agentsMain 正常挂载）
  agents.dispose();
  agents.dispose();
  windowObj.location.search = '?project_id=prj-fresh-B';
  windowObj.location.href = 'http://127.0.0.1:2077/static/pages/agents.html?project_id=prj-fresh-B';
  agents.rebind();
  await flushMicrotasks(10);
  assert.equal(projectReqCount, 2, '代际 B 应已发起第二轮项目校验请求');

  // 先放行新代际 B 响应并确认渲染完成
  deferredB.resolve({
    ok: true,
    status: 200,
    json: async () => ({
      projects: [{ project_id: 'prj-fresh-B', name: '新代际项目B' }]
    })
  });
  await flushMicrotasks(15);

  const barAfterB = elements.get('agentProjectContextBar');
  assert.ok(barAfterB, '代际 B 完成后必须渲染 #agentProjectContextBar');
  assert.equal(barAfterB.getAttribute('data-project-id'), 'prj-fresh-B');
  assert.match(barAfterB.innerHTML, /当前项目：新代际项目B/);

  // 再放行旧代际 A 慢响应（含哨兵项目名，且此时 state.disposed===false 且 #agentsMain 存在，完全依赖 lifecycleGen 拦截）
  deferredA.resolve({
    ok: true,
    status: 200,
    json: async () => ({
      projects: [
        { project_id: 'prj-stale-A', name: '旧代际哨兵项目A' },
        { project_id: 'prj-fresh-B', name: '被旧代际篡改的名称' }
      ]
    })
  });
  await flushMicrotasks(15);

  const barAfterLateA = elements.get('agentProjectContextBar');
  assert.equal(barAfterLateA.getAttribute('data-project-id'), 'prj-fresh-B', '旧代际慢响应不得篡改 data-project-id');
  assert.match(barAfterLateA.innerHTML, /当前项目：新代际项目B/, '旧代际慢响应不得覆盖新代际项目名称');
  assert.doesNotMatch(barAfterLateA.innerHTML, /旧代际哨兵项目A|被旧代际篡改的名称/);
  assert.equal(bodyPrependCount, 0);
});

test('AC2：剧集制片彻底移除 #contextBusContainer > .flex-1 兜底，慢请求离页不污染首页，切回 rebind 恢复渲染', async () => {
  const slowPipelines = createDeferred();
  let onProductionPage = true;
  let busListMounted = true;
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
      if (id === 'productionBusList' && !busListMounted) return null;
      return prodMap.get(id) || null;
    },
    querySelector(sel) {
      if (sel === '#contextBusContainer > .flex-1') {
        return homeBusContent;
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

  runInContext(productionSource, ctx, { filename: 'web/js/controllers/production-controller.js' });
  const prod = ctx.window.WorkbenchProduction;
  assert.equal(typeof prod.dispose, 'function', 'WorkbenchProduction 必须导出 dispose()');

  // 等待首轮 /api/projects 完成，让 /api/episode-pipelines 进入挂起态
  await flushMicrotasks(15);
  assert.equal(pipelineCalls, 1, '应已发起第一轮分集列表请求');

  // 立即模拟切到首页：dispose + 切换 pathname 与 DOM 到首页（首页存在 #contextBusContainer > .flex-1）
  prod.dispose();
  prod.dispose();
  onProductionPage = false;
  windowObj.location.pathname = '/static/pages/index.html';
  windowObj.location.href = 'http://127.0.0.1:2077/static/pages/index.html';

  // 放行慢请求：返回 EP01 第1集
  slowPipelines.resolve({
    ok: true,
    status: 200,
    json: async () => ({
      pipelines: [{ pipeline_id: 'ep-0001', project_id: 'prj-ep-01', title: '第1集', stages: [] }]
    })
  });
  await flushMicrotasks(20);

  assert.equal(homeBusContent.innerHTML, '<div data-home-bus="1">首页工作流节点</div>', '晚到响应不得向首页左栏写入 EP01 第1集');
  assert.doesNotMatch(homeBusContent.innerHTML, /EP01|第1集/);

  // 离页状态下外部（如 global-agent-drawer）调用 reloadBus 也不得污染首页
  const staleReload = await prod.reloadBus();
  assert.equal(staleReload, false);
  assert.equal(homeBusContent.innerHTML, '<div data-home-bus="1">首页工作流节点</div>');

  // 切回剧集制片页并验证：当 #productionBusList 缺失时也绝不回落 #contextBusContainer > .flex-1
  onProductionPage = true;
  busListMounted = false;
  windowObj.location.pathname = '/static/pages/production.html';
  windowObj.location.href = 'http://127.0.0.1:2077/static/pages/production.html?project_id=prj-ep-01';
  await prod.rebind();
  assert.equal(homeBusContent.innerHTML, '<div data-home-bus="1">首页工作流节点</div>', '无 #productionBusList 时不得回落写入 #contextBusContainer > .flex-1');

  // 恢复 #productionBusList 并 rebind()：恢复正常渲染
  busListMounted = true;
  prodBusList.innerHTML = '';
  const ok = await prod.rebind();
  assert.equal(ok, true, '切回剧集制片页 rebind() 应恢复成功');
  assert.match(prodBusList.innerHTML, /EP01/, '切回后应在 #productionBusList 正常渲染 EP01');
  prod.dispose();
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

  const statusEl = makeMockEl('agentCopyProjectIdStatus', 'span');
  const copyBtnEl = makeMockEl('agentCopyProjectIdBtn', 'button');

  const doc = {
    readyState: 'complete',
    body: makeMockEl('body', 'body'),
    getElementById(id) {
      if (id === 'agentCopyProjectIdStatus') return statusEl;
      if (id === 'agentCopyProjectIdBtn') return copyBtnEl;
      return elements.get(id) || null;
    },
    querySelector(sel) {
      if (sel === '#agentProjectContextBar') return elements.get('agentProjectContextBar') || null;
      return null;
    },
    querySelectorAll() { return []; },
    createElement(tag) {
      const el = makeMockEl('', tag);
      let _id = '';
      Object.defineProperty(el, 'id', {
        get: () => _id,
        set: v => {
          _id = String(v);
          if (_id) elements.set(_id, el);
        }
      });
      return el;
    },
    addEventListener() {}
  };

  let copiedText = '';
  let shouldRejectCopy = false;
  const navigatorMock = {
    clipboard: {
      async writeText(text) {
        if (shouldRejectCopy) throw new Error('NotAllowedError');
        copiedText = String(text);
      }
    }
  };

  let projectNameToReturn = '赛博霓虹';
  const fetchMock = async (url) => {
    if (String(url).includes('/api/asset-registry/projects')) {
      return {
        ok: true,
        status: 200,
        json: async () => ({
          projects: [{ project_id: fullUuid, name: projectNameToReturn }]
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
    location: windowObj.location,
    localStorage: windowObj.localStorage,
    navigator: navigatorMock,
    fetch: fetchMock,
    URL,
    URLSearchParams,
    AbortController,
    AbortSignal: { timeout: () => undefined },
    setTimeout,
    clearTimeout,
    console
  });

  runInContext(agentsSource, ctx, { filename: 'web/js/controllers/agents-controller.js' });
  const agents = ctx.window.WorkbenchAgents;
  await flushMicrotasks(20);

  const bar = elements.get('agentProjectContextBar');
  assert.ok(bar, '应渲染 #agentProjectContextBar');
  assert.equal(bar.getAttribute('data-project-id'), fullUuid, '完整 project_id 必须保存在 data-project-id');
  assert.match(bar.getAttribute('title') || '', new RegExp(fullUuid), '完整 project_id 必须保存在 title');

  const visibleText = bar.innerHTML.replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim();
  assert.match(visibleText, /当前项目：赛博霓虹/, '有名称时默认展示项目名');
  assert.equal(visibleText.includes(fullUuid), false, '默认视觉文本不得直接露出 55 字符完整 UUID');
  assert.match(bar.innerHTML, /id="agentCopyProjectIdBtn"/, '必须包含复制 ID 按钮');
  assert.match(bar.innerHTML, /href="\/static\/pages\/projects\.html"/, '回到项目中心链接必须指向 /static/pages/projects.html 且不带 project_id');
  assert.doesNotMatch(bar.innerHTML, /projects\.html\?project_id=/, '回到项目中心链接不得拼接 project_id');

  // 测试复制成功反馈
  const okCopied = await agents.copyProjectId(fullUuid);
  assert.equal(okCopied, true);
  assert.equal(copiedText, fullUuid);
  assert.equal(statusEl.textContent, '已复制');
  assert.equal(statusEl.getAttribute('data-copy-state'), 'copied');

  // 测试剪贴板拒绝时明确失败反馈（不得伪装成功）
  shouldRejectCopy = true;
  const failCopied = await agents.copyProjectId(fullUuid);
  assert.equal(failCopied, false);
  assert.equal(statusEl.textContent, '复制失败');
  assert.equal(statusEl.getAttribute('data-copy-state'), 'error');

  // 无名称项目：折叠为短 ID（如 prj-...fb55-3），仍不直接平铺 55 字符完整 UUID
  projectNameToReturn = '';
  agents.setProjectId(fullUuid);
  await flushMicrotasks(20);
  const unnamedVisible = bar.innerHTML.replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim();
  assert.match(unnamedVisible, /当前项目：prj-\.\.\.fb55-3/, '无名称项目应折叠展示短 ID');
  assert.equal(unnamedVisible.includes(fullUuid), false, '无名称项目默认视觉文本同样不得平铺完整 UUID');

  agents.dispose();
});

test('AC2 & B1：production loadVideoModels 非挂载/跨代际/同代际乱序守卫与 openEpisode 离页返回 null（确定性零跳过）', async () => {
  let onProductionPage = true;
  const s5VideoModelSelect = makeMockEl('s5VideoModelSelect', 'select');
  const s5VideoModelEmptyHint = makeMockEl('s5VideoModelEmptyHint', 'div');
  const prodMap = new Map([
    ['productionWorkspace', makeMockEl('productionWorkspace', 'div')],
    ['productionBusList', makeMockEl('productionBusList', 'div')],
    ['productionStageRail', makeMockEl('productionStageRail', 'div')],
    ['productionMain', makeMockEl('productionMain', 'main')],
    ['s5VideoModelSelect', s5VideoModelSelect],
    ['s5VideoModelEmptyHint', s5VideoModelEmptyHint],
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
    querySelector() { return null; },
    querySelectorAll() { return []; },
    addEventListener() {},
    removeEventListener() {}
  };

  const makeVideoProviderResponse = (providerId, providerName, modelId) => ({
    ok: true,
    status: 200,
    json: async () => ({
      providers: [
        {
          provider_id: providerId,
          name: providerName,
          enabled: true,
          video_protocol: 'newapi_video',
          video_models: [modelId]
        }
      ]
    })
  });

  let providersCalls = 0;
  let providersHandler = async () => makeVideoProviderResponse('prov-base', 'Baseline Video', 'model-baseline-ok');
  let manifestHandler = async () => ({ ok: false, status: 404, json: async () => ({ detail: { code: 'NOT_FOUND' } }) });

  const fetchMock = async (url) => {
    const u = String(url);
    if (u.includes('/api/providers')) {
      providersCalls += 1;
      return providersHandler(providersCalls);
    }
    if (u.includes('/api/projects/prj-ep-guard')) {
      return { ok: true, status: 200, json: async () => ({ project: { project_id: 'prj-ep-guard', name: '守卫测试项目' } }) };
    }
    if (u.includes('/api/episode-pipelines?project_id=prj-ep-guard')) {
      return {
        ok: true,
        status: 200,
        json: async () => ({
          pipelines: [{ pipeline_id: 'ep-guard-1', project_id: 'prj-ep-guard', title: '第1集', stages: [{ stage_code: 'S1', status: 'in_progress', version: 1 }] }]
        })
      };
    }
    if (u.includes('/api/episode-pipelines/ep-guard-1/timeline-manifest')) {
      return manifestHandler();
    }
    if (u.includes('/api/episode-pipelines/ep-guard-1')) {
      return {
        ok: true,
        status: 200,
        json: async () => ({
          pipeline: {
            pipeline_id: 'ep-guard-1',
            project_id: 'prj-ep-guard',
            title: '第1集',
            stages: [{ stage_code: 'S1', status: 'in_progress', version: 1, content: 'S1 剧本内容' }]
          }
        })
      };
    }
    return { ok: true, status: 200, json: async () => ({}) };
  };

  const storage = new Map([['workspace_project_id', 'prj-ep-guard']]);
  const windowObj = {
    location: {
      origin: 'http://127.0.0.1:2077',
      pathname: '/static/pages/production.html',
      search: '?project_id=prj-ep-guard',
      href: 'http://127.0.0.1:2077/static/pages/production.html?project_id=prj-ep-guard'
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

  runInContext(productionSource, ctx, { filename: 'web/js/controllers/production-controller.js' });
  const prod = ctx.window.WorkbenchProduction;
  await flushMicrotasks(20);

  // 1) 正向基线：确认合法 video_protocol + provider_id 哨兵确实可写入 videoModelOptions 与 #s5VideoModelSelect
  const baselineOpts = await prod.loadVideoModels();
  assert.equal(providersCalls, 1, '应确定性发起第 1 次 /api/providers 请求');
  assert.equal(baselineOpts.some(opt => opt.model === 'model-baseline-ok'), true, '正向基线应将合法视频模型写入返回值');
  assert.equal(prod.getState().videoModelOptions.some(opt => opt.model === 'model-baseline-ok'), true, '正向基线应写入 state.videoModelOptions');
  assert.match(s5VideoModelSelect.innerHTML, /Baseline Video · model-baseline-ok/, '正向基线应渲染到 #s5VideoModelSelect');

  // 2) 非挂载态单层 isGenerationAlive(gen) 守卫（不调 dispose，providersReqSeq 不变，仅切离 production.html）：覆盖 P4
  const unmountedDeferred = createDeferred();
  providersHandler = () => unmountedDeferred.promise;
  const unmountedPromise = prod.loadVideoModels();
  await flushMicrotasks(5);
  assert.equal(providersCalls, 2, '应确定性发起第 2 次 /api/providers 请求');

  onProductionPage = false;
  windowObj.location.pathname = '/static/pages/index.html';
  windowObj.location.href = 'http://127.0.0.1:2077/static/pages/index.html';

  unmountedDeferred.resolve(makeVideoProviderResponse('prov-stale-unmounted', 'Stale Unmounted', 'model-stale-unmounted'));
  const unmountedResult = await unmountedPromise;
  assert.equal(unmountedResult.some(opt => opt.model === 'model-stale-unmounted'), false, '离页未挂载时 isGenerationAlive 必须拦截晚到响应');
  assert.equal(prod.getState().videoModelOptions.some(opt => opt.model === 'model-stale-unmounted'), false, '离页未挂载时不得污染 state.videoModelOptions');
  assert.equal(prod.getState().videoModelOptions.some(opt => opt.model === 'model-baseline-ok'), true, '离页被拦截后应保留原基线模型列表');

  // 3) 跨代际 dispose() → rebind() 乱序守卫：A 挂起 → dispose → rebind → B 先完成 → A 晚到
  onProductionPage = true;
  windowObj.location.pathname = '/static/pages/production.html';
  windowObj.location.href = 'http://127.0.0.1:2077/static/pages/production.html?project_id=prj-ep-guard';

  const crossGenDeferredA = createDeferred();
  providersHandler = () => crossGenDeferredA.promise;
  const crossGenPromiseA = prod.loadVideoModels();
  await flushMicrotasks(5);
  assert.equal(providersCalls, 3, '应确定性发起跨代际旧请求 A');

  prod.dispose();
  const rebindOk = await prod.rebind();
  assert.equal(rebindOk, true, '切回 production.html 后 rebind() 应成功恢复挂载态');

  providersHandler = async () => makeVideoProviderResponse('prov-fresh-b', 'Fresh Video B', 'model-fresh-b');
  const crossGenResultB = await prod.loadVideoModels();
  assert.equal(providersCalls, 4, '新代际应发起请求 B');
  assert.equal(crossGenResultB.some(opt => opt.model === 'model-fresh-b'), true, '新代际请求 B 应成功写入返回值');
  assert.match(s5VideoModelSelect.innerHTML, /Fresh Video B · model-fresh-b/, '新代际请求 B 应渲染到 #s5VideoModelSelect');

  crossGenDeferredA.resolve(makeVideoProviderResponse('prov-stale-a', 'Stale Video A', 'model-stale-a'));
  const crossGenResultA = await crossGenPromiseA;
  assert.equal(crossGenResultA.some(opt => opt.model === 'model-stale-a'), false, '跨代际晚到旧响应 A 不得覆盖返回值');
  assert.equal(crossGenResultA.some(opt => opt.model === 'model-fresh-b'), true, '跨代际旧响应被拦截后应返回当前新代际列表 B');
  assert.equal(prod.getState().videoModelOptions.some(opt => opt.model === 'model-stale-a'), false, '跨代际晚到旧响应 A 不得污染 state.videoModelOptions');
  assert.match(s5VideoModelSelect.innerHTML, /Fresh Video B · model-fresh-b/, '#s5VideoModelSelect 应保持新代际 B');
  assert.doesNotMatch(s5VideoModelSelect.innerHTML, /model-stale-a|Stale Video A/, '#s5VideoModelSelect 不得被旧代际 A 污染');

  // 4) dispose() 单请求晚到守卫（无新请求 B 递增 reqSeq，验证 dispose 的代际/序列组合拦截）：覆盖 P7
  const disposeOnlyDeferred = createDeferred();
  providersHandler = () => disposeOnlyDeferred.promise;
  const disposeOnlyPromise = prod.loadVideoModels();
  await flushMicrotasks(5);
  assert.equal(providersCalls, 5, '应确定性发起 dispose 单请求测试');

  prod.dispose();
  const rebindAfterDisposeOk = await prod.rebind();
  assert.equal(rebindAfterDisposeOk, true, 'rebind() 后应回到挂载态');

  disposeOnlyDeferred.resolve(makeVideoProviderResponse('prov-stale-dispose', 'Stale After Dispose', 'model-stale-dispose'));
  const disposeOnlyResult = await disposeOnlyPromise;
  assert.equal(disposeOnlyResult.some(opt => opt.model === 'model-stale-dispose'), false, 'dispose() 后的旧请求晚到不得覆盖返回值');
  assert.equal(prod.getState().videoModelOptions.some(opt => opt.model === 'model-stale-dispose'), false, 'dispose() 后的旧请求晚到不得污染状态');
  assert.doesNotMatch(s5VideoModelSelect.innerHTML, /model-stale-dispose|Stale After Dispose/, '#s5VideoModelSelect 不得被 dispose 前旧请求污染');

  // 5) 同代际连续两次 loadVideoModels 乱序守卫（lifecycleGen 不变，单层验证 reqSeq !== state.providersReqSeq）：覆盖 P8
  const sameGenDeferredA2 = createDeferred();
  providersHandler = (callNum) => {
    if (callNum === 6) return sameGenDeferredA2.promise;
    return Promise.resolve(makeVideoProviderResponse('prov-samegen-b2', 'SameGen Fresh B2', 'model-samegen-b2'));
  };
  const sameGenPromiseA2 = prod.loadVideoModels();
  await flushMicrotasks(5);
  assert.equal(providersCalls, 6, '应确定性发起同代际旧请求 A2');

  const sameGenResultB2 = await prod.loadVideoModels();
  assert.equal(providersCalls, 7, '应确定性发起同代际新请求 B2');
  assert.equal(sameGenResultB2.some(opt => opt.model === 'model-samegen-b2'), true, '同代际新请求 B2 应写入返回值');
  assert.match(s5VideoModelSelect.innerHTML, /SameGen Fresh B2 · model-samegen-b2/, '#s5VideoModelSelect 应渲染同代际 B2');

  sameGenDeferredA2.resolve(makeVideoProviderResponse('prov-samegen-a2', 'SameGen Stale A2', 'model-samegen-a2'));
  const sameGenResultA2 = await sameGenPromiseA2;
  assert.equal(sameGenResultA2.some(opt => opt.model === 'model-samegen-a2'), false, '同代际旧请求 A2 晚到不得覆盖返回值');
  assert.equal(prod.getState().videoModelOptions.some(opt => opt.model === 'model-samegen-a2'), false, '同代际旧请求 A2 晚到不得污染状态');
  assert.match(s5VideoModelSelect.innerHTML, /SameGen Fresh B2 · model-samegen-b2/, '#s5VideoModelSelect 应保持同代际 B2');
  assert.doesNotMatch(s5VideoModelSelect.innerHTML, /model-samegen-a2|SameGen Stale A2/, '#s5VideoModelSelect 不得被同代际旧请求 A2 污染');

  // 6) openEpisode:1101 正向基线 + 挂起期间 dispose() 返回 null 守卫：覆盖 P6
  manifestHandler = async () => ({ ok: false, status: 404, json: async () => ({ detail: { code: 'NOT_FOUND' } }) });
  const baselineOpen = await prod.openEpisode('ep-guard-1', 'S1');
  assert.ok(baselineOpen && baselineOpen.stage_code === 'S1', '正向基线 openEpisode 应返回非空 S1 阶段对象');

  const slowManifest = createDeferred();
  manifestHandler = () => slowManifest.promise;
  const openEpisodePromise = prod.openEpisode('ep-guard-1', 'S1');
  await flushMicrotasks(15);

  prod.dispose();
  slowManifest.resolve({ ok: false, status: 404, json: async () => ({ detail: { code: 'NOT_FOUND' } }) });
  const disposedOpenResult = await openEpisodePromise;
  assert.equal(disposedOpenResult, null, 'openEpisode 挂起期间触发 dispose() 后应返回 null');
});
