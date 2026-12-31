import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';

const ROOT = path.resolve(import.meta.dirname, '../..');
const read = rel => readFileSync(path.join(ROOT, rel), 'utf8');

const FLOATING_DISMISSAL_SRC = read('web/js/core/floating-dismissal.js');
const STARTUP_NOTICE_SRC = read('web/js/core/startup-notice.js');
const WORKBENCH_SHELL_SRC = read('web/js/core/workbench-shell.js');
const SETTINGS_SRC = read('web/js/controllers/settings-controller.js');
const STARTUP_NOTICE_CSS = read('web/css/components/startup-notice.css');
const TEST_ORIGIN = 'https://workbench.example';

function toDatasetKey(attr) {
  return attr
    .slice(5)
    .replace(/-([a-z])/g, (_, ch) => ch.toUpperCase());
}

function toAttrName(prop) {
  return 'data-' + prop.replace(/[A-Z]/g, ch => '-' + ch.toLowerCase());
}

function parseSimpleSelector(part) {
  const trimmed = part.trim();
  if (!trimmed) return null;
  let rest = trimmed;
  let tag = null;
  let id = null;
  const classes = [];
  const attrs = [];
  const nots = [];

  rest = rest.replace(/:not\(([^)]+)\)/g, (_, inner) => {
    nots.push(inner.trim());
    return '';
  });

  rest = rest.replace(/\[([^\]=]+)(?:=(?:"([^"]*)"|'([^']*)'|([^\]]*)))?\]/g, (_, name, v1, v2, v3) => {
    attrs.push({
      name: name.trim(),
      hasValue: v1 !== undefined || v2 !== undefined || v3 !== undefined,
      value: v1 ?? v2 ?? v3 ?? '',
    });
    return '';
  });

  rest = rest.replace(/#([A-Za-z0-9_-]+)/g, (_, v) => {
    id = v;
    return '';
  });
  rest = rest.replace(/\.([A-Za-z0-9_-]+)/g, (_, v) => {
    classes.push(v);
    return '';
  });

  tag = rest.trim().toLowerCase() || null;
  return { tag, id, classes, attrs, nots };
}

function matchesSingle(el, selector) {
  if (!el || !selector) return false;
  const groups = selector.split(',').map(s => s.trim()).filter(Boolean);
  for (const group of groups) {
    const tokens = group.split(/\s+/).filter(Boolean);
    if (!tokens.length) continue;
    const matchToken = (node, tok) => {
      const spec = parseSimpleSelector(tok);
      if (!spec) return false;
      if (spec.tag && spec.tag !== '*' && node.tagName.toLowerCase() !== spec.tag) return false;
      if (spec.id && node.id !== spec.id) return false;
      for (const cls of spec.classes) {
        if (!node.classList.contains(cls)) return false;
      }
      for (const attr of spec.attrs) {
        if (attr.name === 'disabled') {
          if (!node.disabled && !node.hasAttribute('disabled')) return false;
        } else if (attr.name === 'hidden') {
          if (!node.hidden && !node.hasAttribute('hidden')) return false;
        } else if (attr.name === 'href') {
          if (!node.href && !node.hasAttribute('href')) return false;
        } else if (!node.hasAttribute(attr.name)) {
          return false;
        } else if (attr.hasValue && node.getAttribute(attr.name) !== attr.value) {
          return false;
        }
      }
      for (const neg of spec.nots) {
        if (matchToken(node, neg)) return false;
      }
      return true;
    };
    if (!matchToken(el, tokens[tokens.length - 1])) continue;
    if (tokens.length === 1) return true;
    let cur = el.parentNode;
    let idx = tokens.length - 2;
    while (cur && cur.tagName && idx >= 0) {
      if (matchToken(cur, tokens[idx])) idx -= 1;
      cur = cur.parentNode;
    }
    if (idx < 0) return true;
  }
  return false;
}

function createDomEnvironment(options = {}) {
  const storageMap = new Map(Object.entries(options.initialStorage || {}));
  let storageThrowOnSet = Boolean(options.storageThrowOnSet);
  const windowListeners = new Map();
  const documentListeners = new Map();
  const authInvalidations = [];
  let fetchCalls = 0;

  class MockElement {
    constructor(tagName, ownerDoc) {
      this.tagName = String(tagName || 'div').toUpperCase();
      this.ownerDocument = ownerDoc;
      this.parentNode = null;
      this.children = [];
      this._attrs = new Map();
      this._classes = new Set();
      this._listeners = new Map();
      this._textContent = '';
      this._innerHTML = '';
      this.style = {};
      this.disabled = false;
      this.checked = false;
      this.hidden = false;
      this.type = '';
      this.href = '';
      this.target = '';
      this.rel = '';
      this.src = '';
      this.async = false;
      this.value = '';
      this.scrollTop = 0;
      this.sheet = tagName.toLowerCase() === 'link' ? {} : null;

      const self = this;
      this.classList = {
        add(...names) { names.filter(Boolean).forEach(n => self._classes.add(n)); },
        remove(...names) { names.forEach(n => self._classes.delete(n)); },
        contains(name) { return self._classes.has(name); },
        toggle(name, force) {
          const next = force !== undefined ? Boolean(force) : !self._classes.has(name);
          if (next) self._classes.add(name);
          else self._classes.delete(name);
          return next;
        },
      };

      this.dataset = new Proxy({}, {
        get(_, prop) {
          if (typeof prop !== 'string') return undefined;
          return self._attrs.get(toAttrName(prop));
        },
        set(_, prop, val) {
          if (typeof prop === 'string') self._attrs.set(toAttrName(prop), String(val));
          return true;
        },
        has(_, prop) {
          return typeof prop === 'string' && self._attrs.has(toAttrName(prop));
        },
        ownKeys() {
          return [...self._attrs.keys()].filter(k => k.startsWith('data-')).map(toDatasetKey);
        },
        getOwnPropertyDescriptor(_, prop) {
          if (typeof prop === 'string' && self._attrs.has(toAttrName(prop))) {
            return { enumerable: true, configurable: true, value: self._attrs.get(toAttrName(prop)) };
          }
          return undefined;
        },
      });
    }

    get parentElement() {
      return this.parentNode instanceof MockElement ? this.parentNode : null;
    }

    get isConnected() {
      let cur = this;
      while (cur) {
        if (cur === this.ownerDocument.documentElement || cur === this.ownerDocument.body || cur === this.ownerDocument.head) {
          return true;
        }
        cur = cur.parentNode;
      }
      return false;
    }

    get id() { return this._attrs.get('id') || ''; }
    set id(val) { this._attrs.set('id', String(val)); }

    get className() { return [...this._classes].join(' '); }
    set className(val) {
      this._classes.clear();
      String(val || '').split(/\s+/).filter(Boolean).forEach(c => this._classes.add(c));
    }

    get textContent() {
      if (this.children.length === 0) return this._textContent;
      return this._textContent + this.children.map(c => c.textContent).join('');
    }
    set textContent(val) {
      this._textContent = String(val ?? '');
      this.children = [];
    }

    get innerHTML() { return this._innerHTML; }
    set innerHTML(val) { this._innerHTML = String(val ?? ''); }

    setAttribute(name, value) {
      const k = String(name);
      const v = String(value);
      this._attrs.set(k, v);
      if (k === 'class') this.className = v;
      if (k === 'href') this.href = v;
      if (k === 'target') this.target = v;
      if (k === 'rel') this.rel = v;
      if (k === 'hidden') this.hidden = true;
      if (k === 'disabled') this.disabled = true;
    }

    getAttribute(name) {
      const k = String(name);
      if (k === 'href' && this.href) return this.href;
      return this._attrs.has(k) ? this._attrs.get(k) : null;
    }

    hasAttribute(name) {
      const k = String(name);
      if (k === 'href' && this.href) return true;
      if (k === 'hidden' && this.hidden) return true;
      if (k === 'disabled' && this.disabled) return true;
      return this._attrs.has(k);
    }

    removeAttribute(name) {
      const k = String(name);
      this._attrs.delete(k);
      if (k === 'hidden') this.hidden = false;
      if (k === 'disabled') this.disabled = false;
    }

    appendChild(child) {
      if (!child) return child;
      if (child.parentNode && child.parentNode.removeChild) {
        child.parentNode.removeChild(child);
      }
      child.parentNode = this;
      this.children.push(child);
      if (typeof options.onAppendChild === 'function') {
        options.onAppendChild(child, this);
      }
      return child;
    }

    removeChild(child) {
      const idx = this.children.indexOf(child);
      if (idx >= 0) {
        this.children.splice(idx, 1);
        child.parentNode = null;
      }
      return child;
    }

    remove() {
      if (this.parentNode) this.parentNode.removeChild(this);
    }

    contains(other) {
      let cur = other;
      while (cur) {
        if (cur === this) return true;
        cur = cur.parentNode;
      }
      return false;
    }

    matches(selector) {
      return matchesSingle(this, selector);
    }

    closest(selector) {
      let cur = this;
      while (cur && cur instanceof MockElement) {
        if (cur.matches(selector)) return cur;
        cur = cur.parentNode;
      }
      return null;
    }

    querySelectorAll(selector) {
      const out = [];
      const walk = node => {
        for (const child of node.children) {
          if (child.matches(selector)) out.push(child);
          walk(child);
        }
      };
      walk(this);
      return out;
    }

    querySelector(selector) {
      return this.querySelectorAll(selector)[0] || null;
    }

    getClientRects() {
      if (this.hidden || this.closest('[hidden]') || this.style.display === 'none') return [];
      return [{ width: 100, height: 32 }];
    }

    focus() {
      this.ownerDocument.activeElement = this;
    }

    select() {}

    addEventListener(type, fn, opts) {
      const capture = typeof opts === 'boolean' ? opts : Boolean(opts && opts.capture);
      const once = Boolean(opts && typeof opts === 'object' && opts.once);
      const list = this._listeners.get(type) || [];
      list.push({ fn, capture, once });
      this._listeners.set(type, list);
    }

    removeEventListener(type, fn, opts) {
      const capture = typeof opts === 'boolean' ? opts : Boolean(opts && opts.capture);
      const list = this._listeners.get(type) || [];
      this._listeners.set(type, list.filter(item => !(item.fn === fn && item.capture === capture)));
    }

    dispatchEvent(event) {
      const chain = [];
      let cur = this;
      while (cur) {
        chain.push(cur);
        cur = cur.parentNode;
      }
      const path = [...chain, this.ownerDocument, this.ownerDocument.defaultView];
      event.target = event.target || this;
      event.composedPath = () => path;
      event.defaultPrevented = false;
      event._stopped = false;
      event._immediateStopped = false;
      event.preventDefault = () => { event.defaultPrevented = true; };
      event.stopPropagation = () => { event._stopped = true; };
      event.stopImmediatePropagation = () => { event._stopped = true; event._immediateStopped = true; };

      const invokeList = (target, list, capturePhase) => {
        if (!list) return;
        for (const item of [...list]) {
          if (item.capture !== capturePhase) continue;
          event.currentTarget = target;
          if (item.once) {
            target.removeEventListener(event.type, item.fn, item.capture);
          }
          item.fn.call(target, event);
          if (event._immediateStopped) break;
        }
      };

      invokeList(this.ownerDocument, documentListeners.get(event.type), true);
      if (event._stopped) return !event.defaultPrevented;
      for (let i = chain.length - 1; i >= 0; i -= 1) {
        invokeList(chain[i], chain[i]._listeners.get(event.type), true);
        if (event._stopped) return !event.defaultPrevented;
      }

      for (let i = 0; i < chain.length; i += 1) {
        invokeList(chain[i], chain[i]._listeners.get(event.type), false);
        if (event._stopped) return !event.defaultPrevented;
      }
      invokeList(this.ownerDocument, documentListeners.get(event.type), false);
      return !event.defaultPrevented;
    }

    click() {
      const evt = { type: 'click', button: 0 };
      this.dispatchEvent(evt);
    }
  }

  const pageHref = options.href || `${TEST_ORIGIN}/static/pages/index.html`;
  const doc = {
    readyState: 'complete',
    baseURI: pageHref,
    activeElement: null,
    defaultView: null,
    createElement(tag) { return new MockElement(tag, doc); },
    getElementById(id) {
      return doc.documentElement.querySelector(`#${id}`);
    },
    querySelector(sel) {
      return doc.documentElement.querySelector(sel);
    },
    querySelectorAll(sel) {
      return doc.documentElement.querySelectorAll(sel);
    },
    addEventListener(type, fn, opts) {
      const capture = typeof opts === 'boolean' ? opts : Boolean(opts && opts.capture);
      const once = Boolean(opts && typeof opts === 'object' && opts.once);
      const list = documentListeners.get(type) || [];
      list.push({ fn, capture, once });
      documentListeners.set(type, list);
    },
    removeEventListener(type, fn, opts) {
      const capture = typeof opts === 'boolean' ? opts : Boolean(opts && opts.capture);
      const list = documentListeners.get(type) || [];
      documentListeners.set(type, list.filter(item => !(item.fn === fn && item.capture === capture)));
    },
    dispatchEvent(event) {
      const target = doc.activeElement || doc.body;
      return target.dispatchEvent(event);
    },
    execCommand: options.execCommand || (() => false),
  };

  doc.documentElement = new MockElement('html', doc);
  doc.head = new MockElement('head', doc);
  doc.body = new MockElement('body', doc);
  doc.documentElement.appendChild(doc.head);
  doc.documentElement.appendChild(doc.body);

  const localStorage = {
    getItem(k) { return storageMap.has(k) ? storageMap.get(k) : null; },
    setItem(k, v) {
      if (storageThrowOnSet) throw new Error('QuotaExceededError');
      storageMap.set(String(k), String(v));
    },
    removeItem(k) { storageMap.delete(String(k)); },
    clear() { storageMap.clear(); },
  };

  const urlObj = new URL(pageHref);
  const locationObj = {
    href: urlObj.href,
    origin: urlObj.origin,
    pathname: urlObj.pathname,
    search: urlObj.search,
    hash: urlObj.hash,
  };

  const authGate = {
    loaded: true,
    authenticated: options.authenticated !== undefined ? options.authenticated : true,
    revision: options.authRevision ?? 1,
    paused: new Set(),
    isAuthenticated() { return Boolean(this.loaded && this.authenticated); },
    invalidate(code, rev, endpoint) {
      authInvalidations.push({ code, rev, endpoint });
      if (options.invalidateSetsUnauth !== false) {
        this.authenticated = false;
        this.revision += 1;
      }
    },
  };

  const navigatorObj = {
    webdriver: Boolean(options.webdriver),
    clipboard: options.clipboard !== undefined ? options.clipboard : {
      async writeText() {},
    },
  };

  const fetchImpl = async (url, init) => {
    fetchCalls += 1;
    if (typeof options.fetch === 'function') {
      return options.fetch(url, init);
    }
    return {
      ok: true,
      status: 200,
      async json() { return { version: options.appVersion || '0.2.0' }; },
    };
  };

  const win = {
    document: doc,
    Element: MockElement,
    localStorage,
    location: locationObj,
    navigator: navigatorObj,
    GWAuthGate: authGate,
    GWTrustedLocal: options.trustedLocal || null,
    fetch: fetchImpl,
    console,
    URL,
    URLSearchParams,
    AbortController,
    Promise,
    CustomEvent: class CustomEvent {
      constructor(type, init = {}) {
        this.type = type;
        this.detail = init.detail;
      }
    },
    setTimeout,
    clearTimeout,
    queueMicrotask,
    requestAnimationFrame(cb) { cb(); return 1; },
    cancelAnimationFrame() {},
    getComputedStyle(el) {
      return {
        display: el.style?.display || (el.hidden ? 'none' : 'block'),
        visibility: el.style?.visibility || 'visible',
      };
    },
    addEventListener(type, fn, opts) {
      const once = Boolean(opts && typeof opts === 'object' && opts.once);
      const list = windowListeners.get(type) || [];
      list.push({ fn, once });
      windowListeners.set(type, list);
    },
    removeEventListener(type, fn) {
      const list = windowListeners.get(type) || [];
      windowListeners.set(type, list.filter(item => item.fn !== fn));
    },
    dispatchEvent(event) {
      const list = windowListeners.get(event.type) || [];
      for (const item of [...list]) {
        if (item.once) win.removeEventListener(event.type, item.fn);
        item.fn.call(win, event);
      }
      return true;
    },
    matchMedia() { return { matches: false, addEventListener() {}, removeEventListener() {} }; },
    history: { replaceState() {}, pushState() {} },
  };

  win.window = win;
  win.self = win;
  win.top = options.subframe ? {} : win;
  doc.defaultView = win;

  const ctx = vm.createContext(win);
  ctx.globalThis = win;
  if (options.crossOriginTop) {
    vm.runInContext(
      "Object.defineProperty(window, 'top', { configurable: true, get() { throw new Error('Blocked cross-origin frame'); } });",
      ctx
    );
  }

  function loadFloatingDismissal() {
    vm.runInContext(FLOATING_DISMISSAL_SRC, ctx, { filename: 'floating-dismissal.js' });
  }

  function loadStartupNotice() {
    vm.runInContext(STARTUP_NOTICE_SRC, ctx, { filename: 'startup-notice.js' });
  }

  function loadWorkbenchShell() {
    vm.runInContext(WORKBENCH_SHELL_SRC, ctx, { filename: 'workbench-shell.js' });
  }

  return {
    win,
    doc,
    ctx,
    storageMap,
    authGate,
    authInvalidations,
    windowListeners,
    get fetchCalls() { return fetchCalls; },
    setStorageThrowOnSet(flag) { storageThrowOnSet = Boolean(flag); },
    loadFloatingDismissal,
    loadStartupNotice,
    loadWorkbenchShell,
  };
}

async function flushTicks(count = 6) {
  for (let i = 0; i < count; i += 1) {
    await new Promise(resolve => setTimeout(resolve, 0));
  }
}

test('AC1 & AC2：首次启动自动弹出对齐 FSL-1.1 与 README 真源，默认不勾选且真实 FloatingDismissal 仅底部主按钮落盘', async () => {
  const env = createDomEnvironment({ appVersion: '0.2.0' });
  env.loadFloatingDismissal();
  env.loadStartupNotice();

  const triggerBtn = env.doc.createElement('button');
  triggerBtn.id = 'initialFocusAnchor';
  env.doc.body.appendChild(triggerBtn);
  triggerBtn.focus();

  const res = await env.win.GWStartupNotice.maybeAutoOpen();
  assert.equal(res.outcome, 'opened');

  const modal = env.doc.getElementById('gwStartupNoticeModal');
  assert.ok(modal && modal.classList.contains('open'), '弹窗应打开');
  assert.equal(
    modal.querySelector('[data-gw-startup-notice-kicker]').textContent,
    "GODS' WORKBENCH · 使用公告 · v0.2.0"
  );
  assert.equal(modal.querySelector('#gwStartupNoticeTitle').textContent, '本地优先，尊重创作');

  const fullText = modal.textContent;
  assert.match(fullText, /01 · 免费使用与授权边界（FSL-1\.1）/);
  assert.match(fullText, /02 · 禁止侵权转卖与篡改署名/);
  assert.match(fullText, /03 · 自愿赞助与支持作者/);
  assert.match(fullText, /04 · 本地隐私与合法使用说明/);
  assert.match(fullText, /2028-11-26/);
  assert.match(fullText, /Apache 2\.0/);
  assert.match(fullText, /343996519@qq\.com/);
  assert.match(fullText, /qinxuedong321@gmail\.com/);
  assert.match(fullText, /赞助属自愿支持，不包含商业授权/);
  assert.match(fullText, /关闭公告仅关闭提示，不代表购买、赞助或获得额外授权/);
  assert.doesNotMatch(fullText, /禁止商业创作/, '公告措辞绝不可写成与 FSL-1.1 矛盾的「禁止商业创作」');

  const checkbox = modal.querySelector('#gwStartupNoticeAckCheckbox');
  const closeX = modal.querySelector('[data-gw-startup-notice-close="x"]');
  const primaryClose = modal.querySelector('[data-gw-startup-notice-action="primary-close"]');
  assert.equal(checkbox.checked, false, '复选框必须默认不勾选');
  assert.equal(closeX.hasAttribute('data-floating-close'), true, '右上角 × 携带 data-floating-close');
  assert.equal(primaryClose.hasAttribute('data-floating-close'), false, '底部主按钮严禁携带 data-floating-close');
  assert.equal(primaryClose.classList.contains('hw-btn-gold'), true, '底部主按钮使用 hw-btn-gold');

  // 4.3 证伪：勾选后点右上角 ×、按 Escape、点击遮罩均绝不落盘
  checkbox.checked = true;
  closeX.click();
  assert.equal(env.win.GWStartupNotice.getState().open, false);
  assert.equal(env.storageMap.get('gw_startup_notice_ack_v1'), undefined, '点右上角 × 绝不写 localStorage');
  assert.equal(env.doc.activeElement, triggerBtn, '关闭后焦点必须返还给原聚焦元素');

  // 重开后默认仍不勾选；勾选 + Escape 绝不落盘
  await env.win.GWStartupNotice.open({ tab: 'notice', trigger: triggerBtn });
  const modal2 = env.doc.getElementById('gwStartupNoticeModal');
  const checkbox2 = modal2.querySelector('#gwStartupNoticeAckCheckbox');
  assert.equal(checkbox2.checked, false, '重开后复选框仍默认不勾选');
  checkbox2.checked = true;
  env.doc.dispatchEvent({ type: 'keydown', key: 'Escape' });
  assert.equal(env.win.GWStartupNotice.getState().open, false);
  assert.equal(env.storageMap.get('gw_startup_notice_ack_v1'), undefined, '按 Escape 绝不写 localStorage');

  // 重开后勾选 + 点击遮罩绝不落盘
  await env.win.GWStartupNotice.open({ tab: 'notice', trigger: triggerBtn });
  const modal3 = env.doc.getElementById('gwStartupNoticeModal');
  modal3.querySelector('#gwStartupNoticeAckCheckbox').checked = true;
  modal3.click();
  assert.equal(env.win.GWStartupNotice.getState().open, false);
  assert.equal(env.storageMap.get('gw_startup_notice_ack_v1'), undefined, '点击遮罩绝不写 localStorage');

  // 真实 FloatingDismissal 在场：勾选 + 点击底部主按钮「关闭公告」成功写入 <ver>:<rev>
  await env.win.GWStartupNotice.open({ tab: 'notice', trigger: triggerBtn });
  const modal4 = env.doc.getElementById('gwStartupNoticeModal');
  modal4.querySelector('#gwStartupNoticeAckCheckbox').checked = true;
  modal4.querySelector('[data-gw-startup-notice-action="primary-close"]').click();
  assert.equal(env.win.GWStartupNotice.getState().open, false);
  assert.equal(
    env.storageMap.get('gw_startup_notice_ack_v1'),
    `0.2.0:${env.win.GWStartupNotice.NOTICE_REVISION}`,
    '勾选后点底部「关闭公告」必须在真实 FloatingDismissal 在场下持久化确认键'
  );
  assert.equal(env.doc.activeElement, triggerBtn, '主按钮关闭后焦点同样返还触发元素');
});

test('AC2 & 持久化冷读：未勾选同会话不重弹/冷读重弹、勾选同版本冷读不弹、新版本冷读失效重弹与存储抛错降级', async () => {
  const env1 = createDomEnvironment({ appVersion: '0.2.0' });
  env1.loadStartupNotice();
  assert.equal((await env1.win.GWStartupNotice.maybeAutoOpen()).outcome, 'opened');
  env1.doc.querySelector('[data-gw-startup-notice-action="primary-close"]').click();
  assert.equal(env1.storageMap.has('gw_startup_notice_ack_v1'), false);
  assert.equal((await env1.win.GWStartupNotice.maybeAutoOpen()).reason, 'session_dismissed');

  const env1Cold = createDomEnvironment({
    appVersion: '0.2.0',
    initialStorage: Object.fromEntries(env1.storageMap),
  });
  env1Cold.loadStartupNotice();
  assert.equal((await env1Cold.win.GWStartupNotice.maybeAutoOpen()).outcome, 'opened', '未勾选关闭后冷读应重新弹出');

  env1Cold.doc.querySelector('#gwStartupNoticeAckCheckbox').checked = true;
  env1Cold.doc.querySelector('[data-gw-startup-notice-action="primary-close"]').click();
  const persisted = Object.fromEntries(env1Cold.storageMap);

  const envSameVer = createDomEnvironment({ appVersion: '0.2.0', initialStorage: persisted });
  envSameVer.loadStartupNotice();
  const sameRes = await envSameVer.win.GWStartupNotice.maybeAutoOpen();
  assert.equal(sameRes.outcome, 'suppressed');
  assert.equal(sameRes.reason, 'already_acknowledged');

  const envNewVer = createDomEnvironment({ appVersion: '0.2.1', initialStorage: persisted });
  envNewVer.loadStartupNotice();
  const newRes = await envNewVer.win.GWStartupNotice.maybeAutoOpen();
  assert.equal(newRes.outcome, 'opened', '新版本 0.2.1 必须令旧版本记录失效并重新弹出');
  assert.match(envNewVer.doc.querySelector('[data-gw-startup-notice-kicker]').textContent, /v0\.2\.1/);

  const envQuota = createDomEnvironment({ appVersion: '0.2.0', storageThrowOnSet: true });
  envQuota.loadStartupNotice();
  await envQuota.win.GWStartupNotice.maybeAutoOpen();
  envQuota.doc.querySelector('#gwStartupNoticeAckCheckbox').checked = true;
  assert.doesNotThrow(() => {
    envQuota.doc.querySelector('[data-gw-startup-notice-action="primary-close"]').click();
  });
  assert.equal(envQuota.win.GWStartupNotice.getState().open, false);
});

test('AC3：赞助与商业授权面板切换、爱发电安全外链、邮箱一键复制成功与失败可见反馈（零二维码二进制）', async () => {
  const copied = [];
  let failCopy = false;
  const env = createDomEnvironment({
    appVersion: '0.2.0',
    clipboard: {
      async writeText(text) {
        if (failCopy) throw new Error('NotAllowedError');
        copied.push(text);
      },
    },
    execCommand: () => false,
  });
  env.loadStartupNotice();

  await env.win.GWStartupNotice.open({ tab: 'notice' });
  const modal = env.doc.getElementById('gwStartupNoticeModal');
  modal.querySelector('[data-gw-startup-notice-action="to-sponsor"]').click();

  assert.equal(env.win.GWStartupNotice.getState().tab, 'sponsor');
  assert.equal(modal.querySelector('[data-gw-startup-notice-panel="notice"]').hidden, true);
  assert.equal(modal.querySelector('[data-gw-startup-notice-panel="sponsor"]').hidden, false);
  assert.equal(modal.querySelectorAll('img').length, 0, '严禁包含二维码或未批准图片');

  const afdian = modal.querySelector('[data-gw-startup-notice-afdian]');
  assert.equal(afdian.href, 'https://ifdian.net/a/godsworkbench');
  assert.equal(afdian.target, '_blank');
  assert.equal(afdian.rel, 'noopener noreferrer');

  const copyQQ = modal.querySelector('[data-gw-copy-email="343996519@qq.com"]');
  const statusEl = modal.querySelector('[data-gw-copy-status]');
  copyQQ.click();
  await flushTicks();
  assert.deepEqual(copied, ['343996519@qq.com']);
  assert.equal(statusEl.getAttribute('data-copy-state'), 'ok');
  assert.match(statusEl.textContent, /已复制.*343996519@qq\.com/);

  failCopy = true;
  const copyGmail = modal.querySelector('[data-gw-copy-email="qinxuedong321@gmail.com"]');
  copyGmail.click();
  await flushTicks();
  assert.equal(statusEl.getAttribute('data-copy-state'), 'error');
  assert.match(statusEl.textContent, /复制失败/);
  assert.doesNotMatch(statusEl.textContent, /已复制/);

  modal.querySelector('[data-gw-startup-notice-action="to-notice"]').click();
  assert.equal(env.win.GWStartupNotice.getState().tab, 'notice');
  assert.equal(modal.querySelector('[data-gw-startup-notice-panel="notice"]').hidden, false);
});

test('AC4：严格触发避让边界（iframe/embed/分享页/未认证/bootstrapping/登录窗/webdriver 与显式开关）', async () => {
  const cases = [
    { name: '子 iframe', opts: { subframe: true }, reason: 'subframe' },
    { name: '跨域子 iframe', opts: { crossOriginTop: true }, reason: 'subframe' },
    { name: 'embed=1', opts: { href: `${TEST_ORIGIN}/static/pages/index.html?embed=1` }, reason: 'embed_or_share' },
    { name: '分享页', opts: { href: `${TEST_ORIGIN}/static/asset-share.html` }, reason: 'embed_or_share' },
    { name: '未认证态', opts: { authenticated: false }, reason: 'unauthenticated' },
    { name: 'trusted_local bootstrapping', opts: { trustedLocal: { state: 'bootstrapping' } }, reason: 'bootstrapping' },
    { name: 'webdriver 默认静默', opts: { webdriver: true }, reason: 'webdriver' },
  ];

  for (const item of cases) {
    const env = createDomEnvironment(item.opts);
    env.loadStartupNotice();
    const res = await env.win.GWStartupNotice.maybeAutoOpen();
    assert.equal(res.outcome, 'suppressed', `${item.name} 不得自动弹出`);
    assert.equal(res.reason, item.reason, `${item.name} 抑制原因`);
    assert.equal(env.fetchCalls, 0, `${item.name} 避让时不应发起 /api/app-info 请求`);
  }

  const envAccount = createDomEnvironment();
  const accModal = envAccount.doc.createElement('div');
  accModal.id = 'accountModal';
  accModal.classList.add('open');
  envAccount.doc.body.appendChild(accModal);
  envAccount.loadStartupNotice();
  const accRes = await envAccount.win.GWStartupNotice.maybeAutoOpen();
  assert.equal(accRes.outcome, 'suppressed');
  assert.equal(accRes.reason, 'modal_open');

  const envExplicit = createDomEnvironment({
    webdriver: true,
    href: `${TEST_ORIGIN}/static/pages/index.html?show_startup_notice=1`,
  });
  envExplicit.loadStartupNotice();
  assert.equal((await envExplicit.win.GWStartupNotice.maybeAutoOpen()).outcome, 'opened');
});

test('风险项（异步失败 401 vs 非 401、异步取消/旧代际、并发防双实例）与 4.3 证伪', async () => {
  const env401 = createDomEnvironment({
    authRevision: 7,
    fetch: async () => ({ ok: false, status: 401, async json() { return { detail: { code: 'UNAUTHORIZED' } }; } }),
  });
  env401.loadStartupNotice();
  const res401 = await env401.win.GWStartupNotice.maybeAutoOpen();
  assert.equal(res401.outcome, 'unauthorized');
  assert.equal(env401.win.GWStartupNotice.getState().open, false, '401 绝不可弹出公告');
  assert.deepEqual(env401.authInvalidations, [{ code: 401, rev: 7, endpoint: '/api/app-info' }]);

  const env500 = createDomEnvironment({
    initialStorage: { gw_startup_notice_ack_v1: '0.1.9:old-rev' },
    fetch: async () => ({ ok: false, status: 500, async json() { return {}; } }),
  });
  env500.loadStartupNotice();
  const res500 = await env500.win.GWStartupNotice.maybeAutoOpen();
  assert.equal(res500.outcome, 'opened');
  const note500 = env500.doc.querySelector('[data-gw-startup-notice-version-note]');
  assert.equal(note500.hidden, false, '降级态必须可见提示');
  env500.doc.querySelector('#gwStartupNoticeAckCheckbox').checked = true;
  env500.doc.querySelector('[data-gw-startup-notice-action="primary-close"]').click();
  assert.equal(
    env500.storageMap.get('gw_startup_notice_ack_v1'),
    '0.1.9:old-rev',
    '非 401 降级兜底态绝不写入或覆盖既有 localStorage'
  );

  let resolveSlow;
  const envCancel = createDomEnvironment({
    fetch: () => new Promise(resolve => { resolveSlow = resolve; }),
  });
  envCancel.loadStartupNotice();
  const pendingAuto = envCancel.win.GWStartupNotice.maybeAutoOpen();
  await flushTicks(2);
  envCancel.win.GWStartupNotice.close({ reason: 'cancel-test' });
  resolveSlow({ ok: true, status: 200, async json() { return { version: '9.9.9' }; } });
  const cancelRes = await pendingAuto;
  assert.equal(cancelRes.outcome, 'cancelled');
  assert.equal(envCancel.win.GWStartupNotice.getState().open, false);
  assert.equal(envCancel.doc.getElementById('gwStartupNoticeModal'), null, '旧代际返回绝不能把弹窗重新打开');

  let resolveConcurrent;
  const envRace = createDomEnvironment({
    fetch: () => new Promise(resolve => { resolveConcurrent = resolve; }),
  });
  envRace.loadStartupNotice();
  const p1 = envRace.win.GWStartupNotice.maybeAutoOpen();
  const p2 = envRace.win.GWStartupNotice.maybeAutoOpen();
  await flushTicks(2);
  assert.equal(envRace.fetchCalls, 1, '并发 maybeAutoOpen 必须单飞只发 1 次请求');
  resolveConcurrent({ ok: true, status: 200, async json() { return { version: '0.2.0' }; } });
  await Promise.all([p1, p2]);
  assert.equal(envRace.doc.querySelectorAll('#gwStartupNoticeModal').length, 1);

  await Promise.all([
    envRace.win.GWStartupNotice.open({ tab: 'notice' }),
    envRace.win.GWStartupNotice.open({ tab: 'sponsor' }),
  ]);
  assert.equal(envRace.doc.querySelectorAll('#gwStartupNoticeModal').length, 1, '连续打开绝不可叠加双实例');
  assert.equal(envRace.win.GWStartupNotice.getState().tab, 'sponsor');
});

test('R2 必改 #2：workbench-shell.js 认证监听非 { once: true }、bootstrapping 等待复检与模态避让解绑', async () => {
  const envAuth = createDomEnvironment({
    authenticated: false,
    onAppendChild(child) {
      if (child.tagName === 'SCRIPT' && String(child.src).includes('startup-notice.js')) {
        envAuth.loadStartupNotice();
        if (typeof child.onload === 'function') child.onload();
      }
      if (child.tagName === 'SCRIPT' && String(child.src).includes('floating-dismissal.js')) {
        envAuth.loadFloatingDismissal();
        child.dispatchEvent({ type: 'load' });
      }
    },
  });
  envAuth.loadWorkbenchShell();
  await flushTicks();
  assert.equal(envAuth.doc.getElementById('gwStartupNoticeModal'), null);

  envAuth.win.dispatchEvent(new envAuth.win.CustomEvent('gw-auth-state', { detail: { authenticated: false } }));
  await flushTicks();
  assert.equal(envAuth.doc.getElementById('gwStartupNoticeModal'), null);

  envAuth.authGate.authenticated = true;
  envAuth.win.dispatchEvent(new envAuth.win.CustomEvent('gw-auth-state', { detail: { authenticated: true } }));
  await flushTicks();
  assert.ok(envAuth.doc.getElementById('gwStartupNoticeModal')?.classList.contains('open'), '登录后必须自动弹出公告');

  let resolveBootstrap;
  const trustedLocal = {
    state: 'bootstrapping',
    ready: new Promise(resolve => { resolveBootstrap = resolve; }),
  };
  const envBoot = createDomEnvironment({
    authenticated: true,
    trustedLocal,
    onAppendChild(child) {
      if (child.tagName === 'SCRIPT' && String(child.src).includes('startup-notice.js')) {
        envBoot.loadStartupNotice();
        if (typeof child.onload === 'function') child.onload();
      }
      if (child.tagName === 'SCRIPT' && String(child.src).includes('floating-dismissal.js')) {
        envBoot.loadFloatingDismissal();
        child.dispatchEvent({ type: 'load' });
      }
    },
  });
  envBoot.loadWorkbenchShell();
  await flushTicks();
  assert.equal(envBoot.doc.getElementById('gwStartupNoticeModal'), null, 'bootstrapping 期间绝不提前弹窗');

  trustedLocal.state = 'entered';
  resolveBootstrap({ state: 'entered' });
  await flushTicks();
  assert.ok(envBoot.doc.getElementById('gwStartupNoticeModal')?.classList.contains('open'), 'bootstrapping 结束后必须复检弹出');

  const envBusy = createDomEnvironment({
    authenticated: true,
    onAppendChild(child) {
      if (child.tagName === 'SCRIPT' && String(child.src).includes('startup-notice.js')) {
        envBusy.loadStartupNotice();
        if (typeof child.onload === 'function') child.onload();
      }
    },
  });
  const acc = envBusy.doc.createElement('div');
  acc.id = 'accountModal';
  acc.classList.add('open');
  envBusy.doc.body.appendChild(acc);
  envBusy.loadWorkbenchShell();
  await flushTicks();
  assert.equal(envBusy.doc.getElementById('gwStartupNoticeModal'), null);

  acc.classList.remove('open');
  envBusy.win.dispatchEvent(new envBusy.win.CustomEvent('gw-auth-state', { detail: { authenticated: true } }));
  await flushTicks();
  assert.equal(envBusy.doc.getElementById('gwStartupNoticeModal'), null, '命中模态避让后已解绑监听，不再突兀补弹');

  // 4) /api/app-info 返回 401 时壳层回到 waiting_auth，重新登录后必须再次评估并弹出
  let shellAuthStep = 0;
  const envRelogin = createDomEnvironment({
    authenticated: true,
    fetch: async () => {
      shellAuthStep += 1;
      if (shellAuthStep === 1) {
        return { ok: false, status: 401, async json() { return { detail: { code: 'UNAUTHORIZED' } }; } };
      }
      return { ok: true, status: 200, async json() { return { version: '0.2.0' }; } };
    },
    onAppendChild(child) {
      if (child.tagName === 'SCRIPT' && String(child.src).includes('startup-notice.js')) {
        envRelogin.loadStartupNotice();
        if (typeof child.onload === 'function') child.onload();
      }
      if (child.tagName === 'SCRIPT' && String(child.src).includes('floating-dismissal.js')) {
        envRelogin.loadFloatingDismissal();
        child.dispatchEvent({ type: 'load' });
      }
    },
  });
  envRelogin.loadWorkbenchShell();
  await flushTicks();
  assert.equal(envRelogin.doc.getElementById('gwStartupNoticeModal'), null, '首次 401 时绝不弹出');
  assert.equal(envRelogin.authInvalidations.length, 1);

  envRelogin.authGate.authenticated = true;
  envRelogin.authGate.revision += 1;
  envRelogin.win.dispatchEvent(new envRelogin.win.CustomEvent('gw-auth-state', { detail: { authenticated: true } }));
  await flushTicks();
  assert.ok(envRelogin.doc.getElementById('gwStartupNoticeModal')?.classList.contains('open'), '401 后重新登录必须自动弹出公告');
});

test('AC4：设置页 #systemInfo 唯一常驻入口（使用公告 / 赞助作者）与 CSS 双主题 Token 合规', async () => {
  const start = SETTINGS_SRC.indexOf("  Promise.all([\n    api('/api/app-info')");
  const altStart = start > 0 ? start : SETTINGS_SRC.indexOf("  Promise.all([\r\n    api('/api/app-info')");
  const end = SETTINGS_SRC.indexOf('  init();', altStart);
  assert.ok(altStart > 0 && end > altStart, '必须定位 settings.js 的 #systemInfo 块');

  const env = createDomEnvironment({ appVersion: '0.2.0' });
  env.loadStartupNotice();

  const systemInfo = env.doc.createElement('div');
  systemInfo.id = 'systemInfo';
  const checkUpdate = env.doc.createElement('button');
  checkUpdate.id = 'checkUpdate';
  const installUpdate = env.doc.createElement('button');
  installUpdate.id = 'installUpdate';
  const btnNotice = env.doc.createElement('button');
  btnNotice.id = 'btnOpenStartupNotice';
  const btnSponsor = env.doc.createElement('button');
  btnSponsor.id = 'btnOpenSponsorModal';
  const updateStatus = env.doc.createElement('span');
  updateStatus.id = 'updateStatus';
  const updateNotes = env.doc.createElement('div');
  updateNotes.id = 'updateNotes';
  [systemInfo, checkUpdate, installUpdate, btnNotice, btnSponsor, updateStatus, updateNotes].forEach(el => {
    env.doc.body.appendChild(el);
  });

  env.ctx.Workspace = {
    api: async url => {
      if (String(url).includes('/api/app-info')) return { version: '0.2.0' };
      if (String(url).includes('/api/asset-registry/status')) return { backend: 'sqlite', ready: true };
      return {};
    },
    escapeHtml: v => String(v ?? ''),
  };

  const snippet = `
    const { api, escapeHtml: esc } = Workspace;
    const q = sel => document.querySelector(sel);
    const degradationText = (_e, fb) => fb;
    ${SETTINGS_SRC.slice(altStart, end)}
  `;
  vm.runInContext(snippet, env.ctx, { filename: 'settings-system-info.js' });
  await flushTicks();

  assert.match(systemInfo.innerHTML, /id="btnOpenStartupNotice"[^>]*>使用公告<\/button>/);
  assert.match(systemInfo.innerHTML, /id="btnOpenSponsorModal"[^>]*>赞助作者<\/button>/);

  btnSponsor.click();
  await flushTicks();
  assert.equal(env.win.GWStartupNotice.getState().open, true);
  assert.equal(env.win.GWStartupNotice.getState().tab, 'sponsor');

  btnNotice.click();
  await flushTicks();
  assert.equal(env.win.GWStartupNotice.getState().open, true);
  assert.equal(env.win.GWStartupNotice.getState().tab, 'notice');

  // R2 必改 #3 & GW-UI-THM-01：startup-notice.css 零裸 6 位 hex，且暗色规则绝不引用 --gw-surface-overlay
  assert.equal((STARTUP_NOTICE_CSS.match(/(?<![0-9a-fA-F])#[0-9a-fA-F]{6}\b/g) || []).length, 0, 'startup-notice.css 严禁裸 6 位 hex');
  const lightStart = STARTUP_NOTICE_CSS.indexOf('html[data-theme="light"]');
  assert.ok(lightStart > 0, 'startup-notice.css 必须包含亮色主题规则');
  const darkPart = STARTUP_NOTICE_CSS.slice(0, lightStart);
  const lightPart = STARTUP_NOTICE_CSS.slice(lightStart);
  assert.doesNotMatch(darkPart, /--gw-surface-overlay/, '暗色规则绝不可消费未定义的 --gw-surface-overlay');
  assert.match(darkPart, /--gw-surface-card/, '暗色弹窗表面必须消费 --gw-surface-card');
  assert.match(lightPart, /--gw-surface-overlay/, '亮色弹窗表面必须消费 --gw-surface-overlay');
  assert.match(STARTUP_NOTICE_CSS, /prefers-reduced-motion:\s*reduce/, '必须遵守 prefers-reduced-motion 降动效');
});

test('GW-UI-FW-01：Escape 仅关闭最顶层公告弹窗不误关下层模态，Tab/Shift+Tab 焦点循环不逃逸', async () => {
  const env = createDomEnvironment({ appVersion: '0.2.0' });
  env.loadFloatingDismissal();
  env.loadStartupNotice();

  // 注册下层模态浮窗
  const lowerBackdrop = env.doc.createElement('div');
  lowerBackdrop.id = 'lowerOverlayModal';
  lowerBackdrop.className = 'hw-modal-backdrop open';
  const lowerDialog = env.doc.createElement('div');
  lowerDialog.className = 'hw-modal-dialog';
  const lowerBtn = env.doc.createElement('button');
  lowerBtn.type = 'button';
  lowerBtn.textContent = '下层按钮';
  lowerDialog.appendChild(lowerBtn);
  lowerBackdrop.appendChild(lowerDialog);
  env.doc.body.appendChild(lowerBackdrop);

  let lowerClosed = false;
  env.win.FloatingDismissal.register(lowerBackdrop, {
    surface: 'lower-test-modal',
    kind: 'modal',
    content: lowerDialog,
    close: () => {
      lowerClosed = true;
      lowerBackdrop.classList.remove('open');
    },
  });

  // 打开顶层启动公告弹窗
  await env.win.GWStartupNotice.open({ tab: 'notice', version: '0.2.0' });
  assert.equal(env.win.GWStartupNotice.getState().open, true);

  const closeX = env.doc.querySelector('[data-gw-startup-notice-close="x"]');
  const primaryClose = env.doc.querySelector('[data-gw-startup-notice-action="primary-close"]');
  assert.ok(closeX && primaryClose);

  // Tab 从末尾循环至首个可聚焦控件，Shift+Tab 从首个循环回末尾
  primaryClose.focus();
  env.doc.dispatchEvent({ type: 'keydown', key: 'Tab', shiftKey: false });
  assert.equal(env.doc.activeElement, closeX, 'Tab 到达弹窗末尾应循环回到右上角关闭按钮');

  closeX.focus();
  env.doc.dispatchEvent({ type: 'keydown', key: 'Tab', shiftKey: true });
  assert.equal(env.doc.activeElement, primaryClose, 'Shift+Tab 在首个控件应循环回到末尾主按钮');

  // Escape 仅关顶层启动公告，下层模态保持打开
  env.doc.dispatchEvent({ type: 'keydown', key: 'Escape' });
  assert.equal(env.win.GWStartupNotice.getState().open, false, '顶层启动公告应被 Escape 关闭');
  assert.equal(lowerClosed, false, 'Escape 严禁连带关闭下层模态');
  assert.equal(lowerBackdrop.classList.contains('open'), true, '下层模态应保持打开态');
});
