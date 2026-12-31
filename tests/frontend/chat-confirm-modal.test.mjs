/**
 * QIN-748 (GitHub #1050) 付费模型发送确认弹窗回归测试。
 *
 * 覆盖：
 * 1. 公共模块 chat-confirm-modal.js：黑金硬件浮窗（.hw-modal-backdrop / .hw-modal-dialog、
 *    role=alertdialog、aria-modal）、核心风险提示、取消（取消按钮 / 关闭按钮 / Esc / 点击遮罩）
 *    不发送且不写偏好、勾选后确认才持久化独立键、弹窗打开期间不叠加多个弹窗；
 * 2. GW-UI-FW-01：打开时焦点移入弹窗、Tab 循环捕获、关闭后焦点返还触发控件；
 * 3. localStorage 不可用（抛异常）时降级为每次弹窗且不阻断发送；
 * 4. 已启用「不再弹窗」时计费提示旁恢复入口可见，点击清除偏好并提示已恢复；
 * 5. 智能体页 agents-controller.js 与首页 home-controller.js 接入：取消不发请求、
 *    确认后只发一次、requestInFlight/重复提交保护不变、失败不重试且历史保留；
 * 6. 两页 HTML 均在控制器之前引入 chat-confirm-modal.js 并提供恢复入口。
 */
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { createContext, runInContext } from 'node:vm';

const MODAL_SRC = readFileSync(new URL('../../web/js/core/chat-confirm-modal.js', import.meta.url), 'utf8');
const AGENTS_SRC = readFileSync(new URL('../../web/js/controllers/agents-controller.js', import.meta.url), 'utf8');
const HOME_SRC = readFileSync(new URL('../../web/js/controllers/home-controller.js', import.meta.url), 'utf8');
const AGENTS_HTML = readFileSync(new URL('../../web/pages/agents.html', import.meta.url), 'utf8');
const INDEX_HTML = readFileSync(new URL('../../web/pages/index.html', import.meta.url), 'utf8');

const CORE_RISK_TEXT = '即将向服务端配置的真实模型发送此消息，可能产生费用；本次不会自动重试';
const SKIP_LABEL_TEXT = '不再弹窗（后续直接发送）';
const STORAGE_KEY = 'gw_chat_send_skip_confirm_v1';

// ---------------------------------------------------------------------------
// 最小 DOM 宿主：足够真实加载模块/控制器并通过事件驱动交互（无第三方依赖）
// ---------------------------------------------------------------------------

function createDom({ readyState = 'complete' } = {}) {
  const byId = new Map();
  const docListeners = new Map();

  function classListOf(el) {
    const names = () => String(el.className || '').split(/\s+/).filter(Boolean);
    const write = list => { el.className = [...new Set(list)].join(' '); };
    return {
      add(...list) { const cur = names(); list.filter(Boolean).forEach(n => { if (!cur.includes(n)) cur.push(n); }); write(cur); },
      remove(...list) { write(names().filter(n => !list.includes(n))); },
      toggle(name, force) {
        const on = force === undefined ? !names().includes(name) : Boolean(force);
        const rest = names().filter(n => n !== name);
        if (on) rest.push(name);
        write(rest);
        return on;
      },
      contains(name) { return names().includes(name); }
    };
  }

  function matches(el, selector) {
    const part = String(selector || '').trim();
    if (!part) return false;
    if (part.startsWith('#')) return el.id === part.slice(1);
    if (part.startsWith('.')) return el.classList.contains(part.slice(1));
    const attr = /^\[([\w-]+)(?:=(?:"([^"]*)"|'([^']*)'))?\]$/.exec(part);
    if (attr) {
      const key = attr[1];
      if (!Object.prototype.hasOwnProperty.call(el.attributes, key)) return false;
      const expected = attr[2] !== undefined ? attr[2] : attr[3];
      return expected === undefined ? true : el.attributes[key] === expected;
    }
    return el.tagName === part.toUpperCase();
  }

  function walk(root, fn) {
    fn(root);
    for (const child of root.children || []) walk(child, fn);
  }

  function queryAll(root, selector) {
    const selectors = String(selector || '').split(',').map(s => s.trim()).filter(Boolean);
    const out = [];
    walk(root, node => {
      if (node === root) return;
      if (selectors.some(s => matches(node, s))) out.push(node);
    });
    return out;
  }

  function makeElement(tag, doc) {
    const el = {
      ownerDocument: doc,
      tagName: String(tag || 'div').toUpperCase(),
      id: '', className: '', value: '', textContent: '', innerHTML: '', title: '',
      children: [], parentNode: null, style: {}, attributes: {}, listeners: {},
      checked: false, disabled: false, hidden: false, type: '', options: [], selectedIndex: -1,
      scrollTop: 0, scrollHeight: 0
    };
    el.classList = classListOf(el);
    el.style.setProperty = (k, v) => { el.style[k] = v; };
    el.setAttribute = (k, v) => { el.attributes[k] = String(v); if (k === 'id') el.id = String(v); };
    el.getAttribute = k => (Object.prototype.hasOwnProperty.call(el.attributes, k) ? el.attributes[k] : null);
    el.hasAttribute = k => Object.prototype.hasOwnProperty.call(el.attributes, k);
    el.removeAttribute = k => { delete el.attributes[k]; };
    el.addEventListener = (type, fn) => { (el.listeners[type] ||= []).push(fn); };
    el.removeEventListener = (type, fn) => {
      const list = el.listeners[type];
      if (!list) return;
      const i = list.indexOf(fn);
      if (i >= 0) list.splice(i, 1);
    };
    el.appendChild = child => {
      if (child.parentNode && typeof child.parentNode.removeChild === 'function') child.parentNode.removeChild(child);
      child.parentNode = el;
      el.children.push(child);
      return child;
    };
    el.removeChild = child => {
      const i = el.children.indexOf(child);
      if (i >= 0) el.children.splice(i, 1);
      if (child.parentNode === el) child.parentNode = null;
      return child;
    };
    el.remove = () => { if (el.parentNode) el.parentNode.removeChild(el); };
    el.replaceChildren = (...nodes) => {
      el.children.slice().forEach(c => { c.parentNode = null; });
      el.children = [];
      nodes.forEach(n => el.appendChild(n));
    };
    el.insertAdjacentHTML = () => {};
    el.contains = node => {
      let cur = node;
      while (cur) { if (cur === el) return true; cur = cur.parentNode || null; }
      return false;
    };
    el.focus = () => { doc.activeElement = el; };
    el.blur = () => { if (doc.activeElement === el) doc.activeElement = null; };
    el.querySelector = sel => queryAll(el, sel)[0] || null;
    el.querySelectorAll = sel => queryAll(el, sel);
    el.dispatch = (type, ev = {}) => {
      const event = {
        type, target: el, defaultPrevented: false,
        preventDefault() { event.defaultPrevented = true; },
        stopPropagation() { event._stopped = true; },
        ...ev
      };
      let cur = el;
      while (cur) {
        const list = cur.listeners && cur.listeners[type];
        if (list) for (const fn of [...list]) fn(event);
        if (!event._bubbles || event._stopped) break;
        cur = cur.parentNode || null;
      }
      return event;
    };
    el.click = () => el.dispatch('click', { _bubbles: true });
    return el;
  }

  const body = makeElement('body', null);
  const document = {
    readyState,
    activeElement: null,
    body,
    createElement(tag) { return makeElement(tag, document); },
    getElementById(id) {
      if (byId.has(id)) return byId.get(id);
      const node = makeElement('div', document);
      node.id = id;
      byId.set(id, node);
      return node;
    },
    querySelector(sel) { return queryAll(body, sel)[0] || null; },
    querySelectorAll(sel) { return queryAll(body, sel); },
    addEventListener(type, fn) { (docListeners.get(type) || docListeners.set(type, []).get(type)).push(fn); },
    removeEventListener(type, fn) {
      const list = docListeners.get(type);
      if (!list) return;
      const i = list.indexOf(fn);
      if (i >= 0) list.splice(i, 1);
    },
    dispatchKey(key, extra = {}) {
      const event = {
        type: 'keydown', key, shiftKey: false, defaultPrevented: false,
        preventDefault() { event.defaultPrevented = true; },
        stopPropagation() {}
      };
      Object.assign(event, extra);
      const list = [...(docListeners.get('keydown') || [])];
      list.forEach(fn => fn(event));
      return event;
    }
  };
  body.ownerDocument = document;
  return { document, body, byId, walk, queryAll };
}

function textOf(node) {
  if (!node) return '';
  const children = (node.children || []).map(textOf);
  return [node.textContent || '', ...children].join(' ').replace(/\s+/g, ' ').trim();
}

function findNode(root, predicate) {
  let hit = null;
  const walk = node => {
    if (hit) return;
    if (predicate(node)) { hit = node; return; }
    (node.children || []).forEach(walk);
  };
  walk(root);
  return hit;
}

function findButton(root, text) {
  return findNode(root, node => node.tagName === 'BUTTON' && textOf(node) === text);
}

function findSkipCheckbox(root) {
  return findNode(root, node => node.tagName === 'INPUT' && node.type === 'checkbox');
}

function createStorage(initial = {}) {
  const store = new Map(Object.entries(initial));
  return {
    store,
    localStorage: {
      getItem(k) { return store.has(k) ? store.get(k) : null; },
      setItem(k, v) { store.set(k, String(v)); },
      removeItem(k) { store.delete(k); }
    }
  };
}

function createBrokenStorage() {
  const fail = () => { throw new Error('storage blocked by privacy mode'); };
  return { getItem: fail, setItem: fail, removeItem: fail };
}

function attachRecoveryControls(dom) {
  const button = dom.document.createElement('button');
  button.setAttribute('data-gw-confirm-skip-recovery', '');
  button.className = 'hw-btn';
  button.textContent = '恢复发送前确认';
  button.hidden = true;
  dom.body.appendChild(button);

  const status = dom.document.createElement('span');
  status.setAttribute('data-gw-confirm-skip-status', '');
  dom.body.appendChild(status);
  return { button, status };
}

function loadModule({ storage, brokenStorage = false, withRecovery = true, floatingDismissal = false } = {}) {
  const dom = createDom();
  const sandbox = { console, document: dom.document, setTimeout, clearTimeout };
  sandbox.window = sandbox;
  sandbox.localStorage = brokenStorage ? createBrokenStorage() : storage.localStorage;
  const recovery = withRecovery ? attachRecoveryControls(dom) : null;
  if (floatingDismissal) {
    sandbox.FloatingDismissal = {
      register(surface, options) {
        sandbox.__floating = { surface, options };
        return () => { sandbox.__floatingUnregistered = true; };
      }
    };
  }
  createContext(sandbox);
  runInContext(MODAL_SRC, sandbox);
  return { sandbox, dom, api: sandbox.window.WorkbenchChatConfirm, recovery };
}

function flush(ms = 5) {
  return new Promise(resolve => setTimeout(resolve, ms));
}

function okJson(data, status = 200) {
  return { ok: status >= 200 && status < 300, status, json: async () => data };
}

function buildContext(sandbox) {
  createContext(sandbox);
  return sandbox;
}

// ---------------------------------------------------------------------------
// 1. 公共模块：结构、规范与交互
// ---------------------------------------------------------------------------

test('QIN-748 模块：confirmSend 弹出黑金硬件浮窗并保留核心风险提示与「不再弹窗」选项', async () => {
  const storage = createStorage();
  const { dom, api } = loadModule({ storage });
  const trigger = dom.document.createElement('button');
  trigger.textContent = '发送';
  dom.body.appendChild(trigger);
  trigger.focus();

  const pending = api.confirmSend();
  const backdrop = dom.document.querySelector('#gwChatConfirmModal');
  assert.ok(backdrop, '必须创建自定义确认弹窗');
  assert.ok(backdrop.classList.contains('hw-modal-backdrop'), '遮罩必须使用 .hw-modal-backdrop');
  assert.ok(backdrop.classList.contains('open'), '弹窗必须以 open 态展示');

  const dialog = findNode(backdrop, node => node.classList.contains('hw-modal-dialog'));
  assert.ok(dialog, '弹窗必须使用 .hw-modal-dialog 黑金硬件对话框');
  assert.equal(dialog.getAttribute('role'), 'alertdialog');
  assert.equal(dialog.getAttribute('aria-modal'), 'true');
  assert.ok(dialog.getAttribute('aria-labelledby'), '必须有 aria-labelledby');
  assert.ok(dialog.getAttribute('aria-describedby'), '必须有 aria-describedby');

  const content = textOf(dialog);
  assert.ok(content.includes(CORE_RISK_TEXT), '必须保留核心计费风险提示');
  assert.ok(content.includes(SKIP_LABEL_TEXT), '必须展示「不再弹窗（后续直接发送）」选项文案');
  assert.ok(findButton(dialog, '取消'), '必须有取消按钮');
  assert.ok(findButton(dialog, '确认发送'), '必须有确认发送按钮');
  const closeBtn = findNode(dialog, node => node.tagName === 'BUTTON' && node.getAttribute('aria-label'));
  assert.ok(closeBtn, '必须有可见可访问的关闭按钮（aria-label）');

  const checkbox = findSkipCheckbox(dialog);
  assert.ok(checkbox, '必须有复选框');
  assert.equal(checkbox.checked, false, '「不再弹窗」默认不得勾选');
  assert.equal(dom.document.activeElement === checkbox || dialog.contains(dom.document.activeElement), true, '打开后焦点必须位于弹窗内部');

  findButton(dialog, '取消').click();
  assert.equal(await pending, false, '取消不得视为确认');
  assert.equal(dom.document.querySelector('#gwChatConfirmModal'), null, '关闭后必须移除弹窗节点');
  assert.equal(dom.document.activeElement, trigger, '关闭后焦点必须返还触发控件');
  assert.equal(storage.localStorage.getItem(STORAGE_KEY), null, '取消不得写入偏好');
});

test('QIN-748 模块：勾选后取消 / 关闭按钮 / Esc / 点击遮罩均不发送且绝不写偏好', async () => {
  const storage = createStorage();
  const { dom, api } = loadModule({ storage });

  const routes = [
    ['取消按钮', dialog => findButton(dialog, '取消').click()],
    ['右上角关闭按钮', dialog => findNode(dialog, n => n.tagName === 'BUTTON' && n.getAttribute('aria-label')).click()],
    ['Esc 键', () => dom.document.dispatchKey('Escape')],
    ['点击遮罩', () => dom.document.querySelector('#gwChatConfirmModal').dispatch('click', { target: dom.document.querySelector('#gwChatConfirmModal') })]
  ];

  for (const [name, cancel] of routes) {
    const pending = api.confirmSend();
    const backdrop = dom.document.querySelector('#gwChatConfirmModal');
    assert.ok(backdrop, `${name} 前应弹出确认弹窗`);
    const checkbox = findSkipCheckbox(backdrop);
    checkbox.checked = true;
    cancel(findNode(backdrop, n => n.classList.contains('hw-modal-dialog')));
    assert.equal(await pending, false, `${name} 必须按取消处理`);
    assert.equal(storage.localStorage.getItem(STORAGE_KEY), null, `${name} 不得写入「不再弹窗」偏好`);
    assert.equal(dom.document.querySelector('#gwChatConfirmModal'), null, `${name} 后弹窗必须移除`);
    assert.equal(api.isSkipEnabled(), false);
  }
});

test('QIN-748 模块：勾选确认才持久化；未勾选确认不写偏好；启用后直接放行且恢复入口可见可还原', async () => {
  const storage = createStorage();
  const first = loadModule({ storage });
  let pending = first.api.confirmSend();
  findButton(first.dom.body, '确认发送').click();
  assert.equal(await pending, true);
  assert.equal(storage.localStorage.getItem(STORAGE_KEY), null, '未勾选确认不得写偏好');
  assert.equal(first.recovery.button.hidden, true, '未启用时恢复入口隐藏');
  assert.equal(first.recovery.button.style.display, 'none', '未启用时必须以 display:none 压过 .hw-btn 的 flex');

  pending = first.api.confirmSend();
  const checkbox = findSkipCheckbox(first.dom.document.querySelector('#gwChatConfirmModal'));
  checkbox.checked = true;
  findButton(first.dom.body, '确认发送').click();
  assert.equal(await pending, true);
  assert.equal(storage.localStorage.getItem(STORAGE_KEY), '1', '勾选并确认才持久化偏好');
  assert.equal(first.recovery.button.hidden, false, '启用后恢复入口必须可见');
  assert.equal(first.recovery.button.style.display, '', '启用后清除内联 display 让 .hw-btn 恢复 flex');

  // 已启用时直接放行，不再弹出确认框
  assert.equal(await first.api.confirmSend(), true);
  assert.equal(first.dom.document.querySelector('#gwChatConfirmModal'), null, '已启用偏好时不得再创建弹窗');

  // 模拟刷新页面：同一 localStorage 下重新加载模块
  const reloaded = loadModule({ storage });
  assert.equal(reloaded.api.isSkipEnabled(), true, '刷新后偏好仍生效');
  assert.equal(await reloaded.api.confirmSend(), true);
  assert.equal(reloaded.dom.document.querySelector('#gwChatConfirmModal'), null);
  assert.equal(reloaded.recovery.button.hidden, false, '刷新后恢复入口仍可见');

  // 低干扰恢复入口：点击后清除偏好、提示已恢复、按钮隐藏
  reloaded.recovery.button.click();
  assert.equal(storage.localStorage.getItem(STORAGE_KEY), null, '点击恢复必须清除偏好');
  assert.equal(reloaded.recovery.status.textContent, '已恢复发送前确认');
  assert.equal(reloaded.recovery.button.hidden, true, '恢复后入口隐藏');
  assert.equal(reloaded.recovery.button.style.display, 'none', '恢复后入口必须 display:none');
  pending = reloaded.api.confirmSend();
  assert.ok(reloaded.dom.document.querySelector('#gwChatConfirmModal'), '恢复后再次发送必须重新弹窗');
  findButton(reloaded.dom.body, '取消').click();
  assert.equal(await pending, false);
});

test('QIN-748 模块：localStorage 不可用（抛异常）时降级为每次弹窗且不阻断发送', async () => {
  const { dom, api } = loadModule({ brokenStorage: true });
  assert.equal(api.isSkipEnabled(), false);

  let pending = api.confirmSend();
  let backdrop = dom.document.querySelector('#gwChatConfirmModal');
  assert.ok(backdrop, 'localStorage 异常时仍必须弹出确认框');
  findSkipCheckbox(backdrop).checked = true;
  findButton(backdrop, '确认发送').click();
  assert.equal(await pending, true, 'localStorage 异常不得阻断本次发送');

  pending = api.confirmSend();
  backdrop = dom.document.querySelector('#gwChatConfirmModal');
  assert.ok(backdrop, 'localStorage 异常时下一次发送仍必须弹窗（每次弹窗降级）');
  findButton(backdrop, '取消').click();
  assert.equal(await pending, false);
});

test('QIN-748 模块：弹窗打开期间重复调用不会叠加多个弹窗，重复调用返回 false', async () => {
  const storage = createStorage();
  const { dom, api } = loadModule({ storage });
  const first = api.confirmSend();
  const second = await api.confirmSend();
  assert.equal(second, false, '已打开弹窗时重复调用必须拒绝，避免二次发送');
  const backdrops = dom.document.querySelectorAll('.hw-modal-backdrop');
  assert.equal(backdrops.length, 1, '只允许存在一个确认弹窗');
  assert.equal(api.isDialogOpen(), true);
  findButton(backdrops[0], '确认发送').click();
  assert.equal(await first, true);
  assert.equal(dom.document.querySelectorAll('.hw-modal-backdrop').length, 0);
  assert.equal(api.isDialogOpen(), false);
});

test('QIN-748 模块：GW-UI-FW-01 焦点在弹窗内循环，Esc 只关闭当前弹窗；FloatingDismissal 关闭回调同样生效', async () => {
  const storage = createStorage();
  const { dom, api, sandbox } = loadModule({ storage, floatingDismissal: true });
  const trigger = dom.document.createElement('button');
  dom.body.appendChild(trigger);
  trigger.focus();

  const pending = api.confirmSend();
  const backdrop = dom.document.querySelector('#gwChatConfirmModal');
  const dialog = findNode(backdrop, n => n.classList.contains('hw-modal-dialog'));
  assert.ok(sandbox.__floating && sandbox.__floating.options.close, '已加载 FloatingDismissal 时必须注册关闭回调');
  assert.equal(sandbox.__floating.options.content, dialog);

  const closeBtn = findNode(dialog, n => n.tagName === 'BUTTON' && n.getAttribute('aria-label'));
  const checkbox = findSkipCheckbox(dialog);
  const cancelBtn = findButton(dialog, '取消');
  const confirmBtn = findButton(dialog, '确认发送');

  confirmBtn.focus();
  const tabEvent = dom.document.dispatchKey('Tab');
  assert.equal(tabEvent.defaultPrevented, true, '焦点在最后一个可聚焦元素时 Tab 必须捕获并循环');
  assert.equal(dom.document.activeElement, closeBtn, 'Tab 必须循环回第一个可聚焦元素');
  closeBtn.focus();
  dom.document.dispatchKey('Tab', { shiftKey: true });
  assert.equal(dom.document.activeElement, confirmBtn, 'Shift+Tab 必须反向循环到最后一个可聚焦元素');
  checkbox.focus();
  dom.document.dispatchKey('Tab');
  assert.equal(dom.document.activeElement, checkbox, '中间位置 Tab 不应被拦截');

  // 已注册 FloatingDismissal：统一关闭回调（模拟 Esc / 点击遮罩）必须按取消处理
  sandbox.__floating.options.close();
  assert.equal(await pending, false);
  assert.equal(dom.document.querySelector('#gwChatConfirmModal'), null);
  assert.equal(dom.document.activeElement, trigger, '关闭后焦点返还触发控件');
  assert.equal(sandbox.__floatingUnregistered, true, '关闭后必须从 FloatingDismissal 注销');
  assert.equal(storage.localStorage.getItem(STORAGE_KEY), null);
});

// ---------------------------------------------------------------------------
// 2. 智能体页接入（agents-controller.js）
// ---------------------------------------------------------------------------

async function createAgentsEnv({ storage = createStorage(), chatAgentHandler } = {}) {
  const dom = createDom();
  const calls = [];
  const traces = [];
  const alerts = [];
  let nativeConfirmCalls = 0;
  const pendingAgentResponses = [];

  const fetchMock = async (url, init = {}) => {
    const target = String(url);
    calls.push({ url: target, init });
    if (target.includes('/api/chat/config')) {
      return okJson({
        configured: true, configuration_status: 'ready', default_provider_id: 'deepseek',
        providers: [{ provider_id: 'deepseek', configured: true, models: ['deepseek-chat', 'deepseek-reasoner'], default_model: 'deepseek-chat' }]
      });
    }
    if (target.includes('/api/agent/config')) {
      return okJson({ ready: false, configured: false, providers: [], profiles: [] });
    }
    if (target.includes('/api/asset-registry/projects')) {
      return okJson({ projects: [{ project_id: 'projA', name: '工程 A' }] });
    }
    if (target.includes('/api/chat/agent')) {
      if (typeof chatAgentHandler === 'function') return await chatAgentHandler({ url: target, init, calls });
      return await new Promise(resolve => { pendingAgentResponses.push(resolve); });
    }
    return { ok: false, status: 404, json: async () => ({ detail: 'Not Found' }) };
  };

  const location = { search: '', origin: 'http://localhost', pathname: '/static/pages/agents.html', href: 'http://localhost/static/pages/agents.html', hash: '' };
  const sandbox = {
    console, setTimeout, clearTimeout, AbortController,
    URL: globalThis.URL, URLSearchParams: globalThis.URLSearchParams,
    AbortSignal: { timeout: () => undefined },
    CustomEvent: class { constructor(type, detail) { this.type = type; this.detail = detail; } },
    document: dom.document,
    localStorage: storage.localStorage,
    location,
    history: { replaceState() {} },
    fetch: fetchMock,
    alert(message) { alerts.push(String(message)); },
    confirm(message) { nativeConfirmCalls++; return true; },
    AuraTraceBus: { history: () => [], subscribe: () => () => {}, publish: trace => traces.push(trace) },
    lucide: { createIcons() {} }
  };
  sandbox.window = sandbox;
  sandbox.addEventListener = () => {};
  sandbox.removeEventListener = () => {};
  sandbox.dispatchEvent = () => {};

  buildContext(sandbox);
  runInContext(MODAL_SRC, sandbox);
  runInContext(AGENTS_SRC, sandbox);
  await flush(15);

  return {
    dom, sandbox, api: sandbox.WorkbenchAgents, calls, traces, alerts, pendingAgentResponses,
    get nativeConfirmCalls() { return nativeConfirmCalls; },
    postCalls: () => calls.filter(c => c.init && c.init.method === 'POST' && c.url.includes('/api/chat/agent'))
  };
}

test('QIN-748 智能体页：取消不请求；确认后仅发送一次并携带真实模型；弹窗打开期间重复提交不叠加弹窗', async () => {
  const env = await createAgentsEnv();
  const input = env.dom.document.getElementById('agentPromptInput');
  input.value = '请给我一份分镜建议';

  // 取消：不发起网络请求，输入保留
  const cancelled = env.api.sendTestPrompt({ preventDefault() {} });
  let backdrop = env.dom.document.querySelector('#gwChatConfirmModal');
  assert.ok(backdrop, '发送前必须弹出黑金确认弹窗');
  assert.ok(textOf(backdrop).includes(CORE_RISK_TEXT));
  findButton(backdrop, '取消').click();
  await cancelled;
  assert.equal(env.postCalls().length, 0, '取消不得发起模型请求');
  assert.equal(input.value, '请给我一份分镜建议', '取消不得丢失输入');

  // 弹窗打开期间再次提交：不得叠加弹窗，也不得在确认后造成两次请求
  const pending = env.api.sendTestPrompt({ preventDefault() {} });
  backdrop = env.dom.document.querySelector('#gwChatConfirmModal');
  const duplicate = env.api.sendTestPrompt({ preventDefault() {} });
  await duplicate;
  assert.equal(env.dom.document.querySelectorAll('.hw-modal-backdrop').length, 1, '只允许一个确认弹窗');
  findButton(backdrop, '确认发送').click();
  await flush(5);
  assert.equal(env.postCalls().length, 1, '确认后必须只发起一次请求');
  const body = JSON.parse(env.postCalls()[0].init.body);
  assert.equal(body.provider_id, 'deepseek');
  assert.equal(body.model, 'deepseek-chat');

  // 请求进行中（requestInFlight）再次提交：直接拦截
  input.value = '再发一次';
  await env.api.sendTestPrompt({ preventDefault() {} });
  assert.equal(env.postCalls().length, 1, 'requestInFlight 防重提交保护必须保持');
  assert.equal(env.dom.document.querySelector('#gwChatConfirmModal'), null, '进行中提交不得再弹确认框');

  env.pendingAgentResponses.shift()(okJson({ reply: '完成', provider_id: 'deepseek', model: 'deepseek-chat', metrics: { kind: 'end_to_end_output_tokens_per_second', output_tokens: 2, elapsed_seconds: 0.5, tokens_per_second: 4, usage_source: 'server', provider_id: 'deepseek', model: 'deepseek-chat' } }));
  await pending;
  assert.equal(env.nativeConfirmCalls, 0, '真实页面接入后不得再调用 window.confirm');
});

test('QIN-748 智能体页：确认后失败不自动重试、不伪造成功，既有历史保留；未勾选不写偏好', async () => {
  const env = await createAgentsEnv({
    chatAgentHandler: async () => okJson({ detail: { code: 'PROVIDER_ERROR', message: '上游真实模型失败' } }, 500)
  });
  const input = env.dom.document.getElementById('agentPromptInput');
  input.value = '请执行失败路径测试';

  const pending = env.api.sendTestPrompt({ preventDefault() {} });
  const backdrop = env.dom.document.querySelector('#gwChatConfirmModal');
  findButton(backdrop, '确认发送').click();
  await pending;
  await flush(5);

  assert.equal(env.postCalls().length, 1, '失败后不得自动重试');
  assert.ok(env.traces.some(t => t.status === 'service_unavailable' || t.status === 'not_integrated'), '失败必须如实暴露在消息链路中');
  assert.equal(env.traces.some(t => t.status === 'ok'), false, '失败不得伪造成功');
  assert.ok(env.traces.length >= 2, '失败前的输入记录与失败结果必须保留');
  assert.equal(env.sandbox.localStorage.getItem(STORAGE_KEY), null, '未勾选确认不得写偏好');

  // 再次发送仍需弹窗
  input.value = '再次发送';
  const again = env.api.sendTestPrompt({ preventDefault() {} });
  assert.ok(env.dom.document.querySelector('#gwChatConfirmModal'), '未勾选时每次发送都应弹窗');
  findButton(env.dom.document.querySelector('#gwChatConfirmModal'), '取消').click();
  await again;
});

test('QIN-748 智能体页：勾选「不再弹窗」确认后直接发送；恢复入口点击后重新弹窗', async () => {
  const env = await createAgentsEnv({
    chatAgentHandler: async () => okJson({ reply: '好', provider_id: 'deepseek', model: 'deepseek-chat', metrics: null })
  });
  const input = env.dom.document.getElementById('agentPromptInput');
  input.value = '开启免弹窗';

  const first = env.api.sendTestPrompt({ preventDefault() {} });
  const backdrop = env.dom.document.querySelector('#gwChatConfirmModal');
  findSkipCheckbox(backdrop).checked = true;
  findButton(backdrop, '确认发送').click();
  await first;
  await flush(5);
  assert.equal(env.sandbox.localStorage.getItem(STORAGE_KEY), '1', '勾选确认后必须持久化偏好');
  assert.equal(env.postCalls().length, 1);

  input.value = '第二次直接发';
  await env.api.sendTestPrompt({ preventDefault() {} });
  await flush(5);
  assert.equal(env.dom.document.querySelector('#gwChatConfirmModal'), null, '已启用偏好时不得再弹窗');
  assert.equal(env.postCalls().length, 2, '已启用偏好时直接发送');

  // 恢复入口（页面内预置 data-gw-confirm-skip-recovery 按钮，模拟 HTML 结构）
  const recoveryBtn = env.dom.document.createElement('button');
  recoveryBtn.setAttribute('data-gw-confirm-skip-recovery', '');
  recoveryBtn.hidden = true;
  env.dom.body.appendChild(recoveryBtn);
  env.sandbox.WorkbenchChatConfirm.syncRecoveryControls();
  assert.equal(recoveryBtn.hidden, false, '启用偏好后恢复入口必须可见');
  recoveryBtn.click();
  assert.equal(env.sandbox.localStorage.getItem(STORAGE_KEY), null, '恢复入口必须清除偏好');

  input.value = '恢复后再发';
  const fourth = env.api.sendTestPrompt({ preventDefault() {} });
  assert.ok(env.dom.document.querySelector('#gwChatConfirmModal'), '恢复后必须重新弹窗');
  findButton(env.dom.document.querySelector('#gwChatConfirmModal'), '确认发送').click();
  await fourth;
  await flush(5);
  assert.equal(env.postCalls().length, 3);
});

// ---------------------------------------------------------------------------
// 3. 首页接入（home-controller.js）
// ---------------------------------------------------------------------------

async function createHomeEnv({ storage = createStorage(), chatHandler } = {}) {
  const dom = createDom();
  const calls = [];
  const alerts = [];
  let nativeConfirmCalls = 0;
  const pendingChatResponses = [];
  const insertedHtml = [];
  const auraContentStubs = new Map();

  const stream = dom.document.getElementById('workbenchChatStream');
  stream.insertAdjacentHTML = (position, html) => {
    insertedHtml.push(String(html));
    const match = /id="(msg-b-\d+)"/.exec(String(html));
    if (match) {
      const stub = dom.document.createElement('div');
      stub.className = 'aura-content';
      auraContentStubs.set(match[1], stub);
      dom.document.getElementById(match[1]).appendChild(stub);
    }
  };
  const originalQuerySelector = dom.document.querySelector.bind(dom.document);
  dom.document.querySelector = selector => {
    const match = /^#(msg-b-\d+) \.aura-content$/.exec(String(selector || '').trim());
    if (match && auraContentStubs.has(match[1])) return auraContentStubs.get(match[1]);
    return originalQuerySelector(selector);
  };

  const fetchMock = async (url, init = {}) => {
    const target = String(url);
    calls.push({ url: target, init });
    if (target.includes('/api/chat/config')) {
      return okJson({
        configured: true,
        default_provider_id: 'provider-b',
        providers: [
          { provider_id: 'provider-a', configured: true, models: ['model-a'], default_model: 'model-a' },
          { provider_id: 'provider-b', configured: true, models: ['model-b'], default_model: 'model-b' }
        ]
      });
    }
    if (target === '/api/chat' || target.includes('/api/chat')) {
      if (typeof chatHandler === 'function') return await chatHandler({ url: target, init });
      return await new Promise(resolve => { pendingChatResponses.push(resolve); });
    }
    return { ok: false, status: 404, json: async () => ({ detail: 'Not Found' }) };
  };

  const location = { search: '', origin: 'http://localhost', pathname: '/static/pages/index.html', href: 'http://localhost/static/pages/index.html', hash: '' };
  const sandbox = {
    console, setTimeout, clearTimeout, AbortController,
    URL: globalThis.URL, URLSearchParams: globalThis.URLSearchParams,
    AbortSignal: { timeout: () => undefined },
    CustomEvent: class { constructor(type, detail) { this.type = type; this.detail = detail; } },
    document: dom.document,
    localStorage: storage.localStorage,
    location,
    history: { replaceState() {} },
    fetch: fetchMock,
    alert(message) { alerts.push(String(message)); },
    confirm() { nativeConfirmCalls++; return true; },
    lucide: { createIcons() {} }
  };
  sandbox.window = sandbox;
  sandbox.addEventListener = () => {};
  sandbox.removeEventListener = () => {};
  sandbox.dispatchEvent = () => {};

  buildContext(sandbox);
  runInContext(MODAL_SRC, sandbox);
  const homeSource = HOME_SRC.replace('    rebind: () =>', '    syncAuraBusStatus,\n    rebind: () =>');
  runInContext(homeSource, sandbox);
  const home = sandbox.WorkbenchHome;
  await home.syncAuraBusStatus();
  await flush(5);

  return {
    dom, sandbox, home, calls, alerts, pendingChatResponses, insertedHtml, auraContentStubs,
    get nativeConfirmCalls() { return nativeConfirmCalls; },
    postCalls: () => calls.filter(c => c.init && c.init.method === 'POST' && c.url === '/api/chat')
  };
}

test('QIN-748 首页：取消不请求且输入保留；确认后仅 POST 一次且不自动重试；进行中防重提交不变', async () => {
  const env = await createHomeEnv();
  const input = env.dom.document.getElementById('workbenchChatInput');
  input.value = '帮我分析这个镜头';

  const cancelled = env.home.handleChatSubmit({ preventDefault() {} });
  let backdrop = env.dom.document.querySelector('#gwChatConfirmModal');
  assert.ok(backdrop, '首页发送前必须弹出黑金确认弹窗');
  assert.ok(textOf(backdrop).includes(CORE_RISK_TEXT));
  findButton(backdrop, '取消').click();
  await cancelled;
  assert.equal(env.postCalls().length, 0, '取消不得发起模型请求');
  assert.equal(input.value, '帮我分析这个镜头', '取消不得丢失输入');

  // 弹窗打开期间重复提交：只允许一个弹窗
  const pending = env.home.handleChatSubmit({ preventDefault() {} });
  backdrop = env.dom.document.querySelector('#gwChatConfirmModal');
  await env.home.handleChatSubmit({ preventDefault() {} });
  assert.equal(env.dom.document.querySelectorAll('.hw-modal-backdrop').length, 1);
  findButton(backdrop, '确认发送').click();
  await flush(5);
  assert.equal(env.postCalls().length, 1, '确认后必须只发起一次请求');
  const body = JSON.parse(env.postCalls()[0].init.body);
  assert.equal(body.provider_id, 'provider-b');
  assert.equal(body.model, 'model-b');

  // auraState.sending 防重提交不变
  input.value = '重复发送';
  await env.home.handleChatSubmit({ preventDefault() {} });
  assert.equal(env.postCalls().length, 1, 'sending 期间重复提交必须被拦截');
  assert.equal(env.dom.document.querySelector('#gwChatConfirmModal'), null, '进行中提交不得再弹确认框');

  env.pendingChatResponses.shift()(okJson({ response: '完成' }));
  await pending;
  assert.equal(env.nativeConfirmCalls, 0, '首页接入后不得再调用 window.confirm');
  assert.equal(env.postCalls().length, 1, '成功响应后不得重复发送');
});

test('QIN-748 首页：确认后真实模型失败时错误如实展示、不重试、消息历史保留；未勾选不写偏好', async () => {
  const env = await createHomeEnv({
    chatHandler: async () => okJson({ detail: { code: 'CHAT_UPSTREAM_ERROR', message: '上游失败' } }, 503)
  });
  const input = env.dom.document.getElementById('workbenchChatInput');
  input.value = '失败路径';

  const pending = env.home.handleChatSubmit({ preventDefault() {} });
  const backdrop = env.dom.document.querySelector('#gwChatConfirmModal');
  findButton(backdrop, '确认发送').click();
  await pending;

  assert.equal(env.postCalls().length, 1, '失败后不得自动重试');
  assert.equal(env.insertedHtml.length, 2, '用户消息与回复气泡都必须保留（历史不丢失）');
  const bubble = [...env.auraContentStubs.values()][0];
  assert.ok(bubble, '回复气泡必须存在');
  assert.match(bubble.innerHTML, /未能完成本次指令|对话服务暂时不可用/, '失败必须如实展示在消息区');
  assert.doesNotMatch(bubble.innerHTML, /已成功执行/, '失败不得伪造成功');
  assert.equal(env.sandbox.localStorage.getItem(STORAGE_KEY), null, '未勾选确认不得写偏好');

  input.value = '再次发送';
  const again = env.home.handleChatSubmit({ preventDefault() {} });
  assert.ok(env.dom.document.querySelector('#gwChatConfirmModal'), '未勾选时每次发送都应弹窗');
  findButton(env.dom.document.querySelector('#gwChatConfirmModal'), '取消').click();
  await again;
});

test('QIN-748 首页：勾选「不再弹窗」确认后直接发送（刷新后仍生效），恢复入口点击后重新弹窗', async () => {
  const storage = createStorage();
  const env = await createHomeEnv({
    storage,
    chatHandler: async () => okJson({ response: '完成' })
  });
  const input = env.dom.document.getElementById('workbenchChatInput');
  input.value = '第一次';

  const first = env.home.handleChatSubmit({ preventDefault() {} });
  const backdrop = env.dom.document.querySelector('#gwChatConfirmModal');
  findSkipCheckbox(backdrop).checked = true;
  findButton(backdrop, '确认发送').click();
  await first;
  assert.equal(storage.localStorage.getItem(STORAGE_KEY), '1');
  assert.equal(env.postCalls().length, 1);

  input.value = '第二次免弹窗';
  await env.home.handleChatSubmit({ preventDefault() {} });
  assert.equal(env.dom.document.querySelector('#gwChatConfirmModal'), null, '已启用偏好时不得再弹窗');
  assert.equal(env.postCalls().length, 2);

  // 模拟刷新：共享 localStorage 重新创建页面环境
  const reloaded = await createHomeEnv({ storage, chatHandler: async () => okJson({ response: '完成' }) });
  const input2 = reloaded.dom.document.getElementById('workbenchChatInput');
  input2.value = '刷新后免弹窗';
  await reloaded.home.handleChatSubmit({ preventDefault() {} });
  assert.equal(reloaded.dom.document.querySelector('#gwChatConfirmModal'), null, '刷新后偏好仍生效');
  assert.equal(reloaded.postCalls().length, 1);

  // 恢复入口：页面预置按钮 + 模块同步可见性
  const recoveryBtn = reloaded.dom.document.createElement('button');
  recoveryBtn.setAttribute('data-gw-confirm-skip-recovery', '');
  recoveryBtn.hidden = true;
  reloaded.dom.body.appendChild(recoveryBtn);
  reloaded.sandbox.WorkbenchChatConfirm.syncRecoveryControls();
  assert.equal(recoveryBtn.hidden, false, '启用偏好后恢复入口必须可见');
  recoveryBtn.click();
  assert.equal(storage.localStorage.getItem(STORAGE_KEY), null, '恢复入口必须清除偏好');

  input2.value = '恢复后再发';
  const fourth = reloaded.home.handleChatSubmit({ preventDefault() {} });
  assert.ok(reloaded.dom.document.querySelector('#gwChatConfirmModal'), '恢复后必须重新弹窗');
  findButton(reloaded.dom.document.querySelector('#gwChatConfirmModal'), '确认发送').click();
  await fourth;
  assert.equal(reloaded.postCalls().length, 2);
});

// ---------------------------------------------------------------------------
// 4. 两页 HTML 接入与恢复入口静态核对
// ---------------------------------------------------------------------------

test('QIN-748 两页 HTML：控制器之前引入 chat-confirm-modal.js，并保留计费提示旁低干扰恢复入口', () => {
  for (const [name, html, controller] of [
    ['agents.html', AGENTS_HTML, '/static/js/controllers/agents-controller.js'],
    ['index.html', INDEX_HTML, '/static/js/controllers/home-controller.js']
  ]) {
    const modalIdx = html.indexOf('/static/js/core/chat-confirm-modal.js');
    const controllerIdx = html.indexOf(controller);
    assert.ok(modalIdx > -1, `${name} 必须引入 chat-confirm-modal.js`);
    assert.ok(controllerIdx > modalIdx, `${name} 必须在控制器之前引入确认弹窗模块`);
    assert.ok(html.includes('data-gw-confirm-skip-recovery'), `${name} 必须提供恢复发送前确认入口`);
    assert.ok(html.includes('data-gw-confirm-skip-status'), `${name} 必须提供恢复成功提示区`);
    assert.ok(html.includes('恢复发送前确认'), `${name} 恢复入口必须有明确文案`);
  }
  assert.ok(AGENTS_HTML.includes('id="agentBillingNotice"'), '智能体页计费提示条必须保留');
  assert.match(AGENTS_HTML, /data-gw-confirm-skip-recovery[^>]*hidden/, '恢复入口默认隐藏、仅在启用偏好后显示');
  assert.ok(INDEX_HTML.includes('发送消息可能产生真实模型费用；不会自动重试。'), '首页计费提示必须保留');
});