/**
 * Copyright 2026 qinxuedong (Gods-Workbench Authors)
 * SPDX-License-Identifier: FSL-1.1-Apache-2.0
 *
 * Licensed under the Functional Source License, Version 1.1, Apache 2.0
 * Future License (the "License"); you may not use this file except in
 * compliance with the License. You may obtain a copy of the License at
 *     https://fsl.software/
 *
 * Unless required by applicable law or agreed to in writing, software
 * distributed under the License is distributed on an "AS IS" BASIS,
 * WITHOUT WARRANTIES OR CONDITIONS OF ANY KIND, either express or implied.
 * See the License for the specific language governing permissions and
 * limitations under the License.
 */

/**
 * QIN-769：Space Hotbox 空格热盒多场景闭环前端行为测试。
 * 真实加载产品脚本（context-provider.js、floating-dismissal.js、space-hotbox.js、shortcuts.js），
 * 在最小 DOM 宿主中验证 Space 长短按仲裁、输入框/模态放行、双场景动作闭环、视口防溢出与设置热同步。
 */
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import vm from 'node:vm';
import { fileURLToPath } from 'node:url';
import { findJsFunctionEnd } from './asset-view-harness.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const SCRIPTS = {
  contextProvider: path.join(ROOT, 'web/js/core/context-provider.js'),
  floating: path.join(ROOT, 'web/js/core/floating-dismissal.js'),
  hotbox: path.join(ROOT, 'web/js/modules/space-hotbox.js'),
  shortcuts: path.join(ROOT, 'web/js/modules/shortcuts.js'),
};

class MiniClassList {
  constructor(initial = []) {
    this._set = new Set(initial);
  }
  add(...names) { names.forEach((n) => n && this._set.add(n)); }
  remove(...names) { names.forEach((n) => n && this._set.delete(n)); }
  contains(name) { return this._set.has(name); }
  has(name) { return this._set.has(name); }
  toggle(name, force) {
    if (force === undefined) {
      if (this._set.has(name)) { this._set.delete(name); return false; }
      this._set.add(name); return true;
    }
    if (force) this._set.add(name);
    else this._set.delete(name);
    return Boolean(force);
  }
  get value() { return Array.from(this._set).join(' '); }
}

class MiniElement {
  constructor(tagName, ownerDocument) {
    this.tagName = String(tagName || 'DIV').toUpperCase();
    this.ownerDocument = ownerDocument;
    this.children = [];
    this.parentElement = null;
    this.parentNode = null;
    this.attributes = new Map();
    this.dataset = {};
    this.style = {};
    this.classList = new MiniClassList();
    this.hidden = false;
    this.disabled = false;
    this.isContentEditable = false;
    this.tabIndex = 0;
    this.textContent = '';
    this._listeners = new Map();
    this._rect = { width: 240, height: 220, left: 0, top: 0 };
  }
  get id() { return this.attributes.get('id') || ''; }
  set id(v) { this.attributes.set('id', String(v)); }
  set className(v) { this.classList = new MiniClassList(String(v || '').split(/\s+/).filter(Boolean)); }
  get className() { return this.classList.value; }
  set innerHTML(v) {
    if (!v) this.children = [];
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
  setAttribute(k, v) {
    this.attributes.set(k, String(v));
    if (k.startsWith('data-')) {
      const camel = k.slice(5).replace(/-([a-z])/g, (_, c) => c.toUpperCase());
      this.dataset[camel] = String(v);
    }
  }
  getAttribute(k) { return this.attributes.has(k) ? this.attributes.get(k) : null; }
  hasAttribute(k) { return this.attributes.has(k); }
  removeAttribute(k) { this.attributes.delete(k); }
  appendChild(child) {
    child.parentElement = this;
    child.parentNode = this;
    this.children.push(child);
    return child;
  }
  remove() {
    if (!this.parentNode) return;
    const idx = this.parentNode.children.indexOf(this);
    if (idx >= 0) this.parentNode.children.splice(idx, 1);
    this.parentNode = null;
    this.parentElement = null;
  }
  contains(node) {
    if (!node) return false;
    if (node === this) return true;
    return this.children.some((c) => c.contains(node));
  }
  addEventListener(type, fn) {
    if (!this._listeners.has(type)) this._listeners.set(type, []);
    this._listeners.get(type).push(fn);
  }
  removeEventListener(type, fn) {
    const arr = this._listeners.get(type);
    if (!arr) return;
    const idx = arr.indexOf(fn);
    if (idx >= 0) arr.splice(idx, 1);
  }
  dispatchEvent(ev) {
    ev.target = ev.target || this;
    const arr = (this._listeners.get(ev.type) || []).slice();
    for (const fn of arr) fn(ev);
    return !ev.defaultPrevented;
  }
  click() {
    this.dispatchEvent(createEvent('click', { target: this }));
  }
  focus() {
    this.ownerDocument.activeElement = this;
  }
  getBoundingClientRect() {
    return { ...this._rect };
  }
  matches(selector) {
    return selector.split(',').some((raw) => {
      const s = raw.trim();
      if (!s) return false;
      if (s === 'dialog[open]') return this.tagName === 'DIALOG' && this.attributes.has('open');
      if (s.startsWith('.')) {
        return s.slice(1).split('.').every((cls) => this.classList.contains(cls));
      }
      const attrMatch = s.match(/^\[([^=\]]+)(?:="([^"]*)")?\]$/);
      if (attrMatch) {
        const [, attr, val] = attrMatch;
        if (!this.attributes.has(attr)) return false;
        return val === undefined ? true : this.attributes.get(attr) === val;
      }
      if (s === 'input:not([disabled])') return this.tagName === 'INPUT' && !this.disabled;
      if (s === 'textarea:not([disabled])') return this.tagName === 'TEXTAREA' && !this.disabled;
      return this.tagName === s.toUpperCase();
    });
  }
  closest(selector) {
    let cur = this;
    while (cur) {
      if (cur.matches && cur.matches(selector)) return cur;
      cur = cur.parentElement;
    }
    return null;
  }
  querySelectorAll(selector) {
    const out = [];
    const walk = (node) => {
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
}

function createEvent(type, extra = {}) {
  return {
    type,
    key: '',
    code: '',
    ctrlKey: false,
    metaKey: false,
    altKey: false,
    shiftKey: false,
    repeat: false,
    isComposing: false,
    defaultPrevented: false,
    propagationStopped: false,
    preventDefault() { this.defaultPrevented = true; },
    stopPropagation() { this.propagationStopped = true; },
    stopImmediatePropagation() { this.propagationStopped = true; },
    ...extra,
  };
}

function createHost({ pathname = '/static/pages/storyboard.html', search = '?view=canvas', innerWidth = 1440, innerHeight = 900 } = {}) {
  const timers = new Map();
  let nextTimerId = 1;
  const docListeners = new Map();
  const winListeners = new Map();

  const doc = {
    readyState: 'complete',
    activeElement: null,
    createElement(tag) { return new MiniElement(tag, doc); },
    addEventListener(type, fn) {
      if (!docListeners.has(type)) docListeners.set(type, []);
      docListeners.get(type).push(fn);
    },
    removeEventListener(type, fn) {
      const arr = docListeners.get(type);
      if (!arr) return;
      const idx = arr.indexOf(fn);
      if (idx >= 0) arr.splice(idx, 1);
    },
    dispatchEvent(ev) {
      const arr = (docListeners.get(ev.type) || []).slice();
      for (const fn of arr) {
        fn(ev);
        if (ev.propagationStopped) break;
      }
      return !ev.defaultPrevented;
    },
    querySelectorAll(sel) {
      return [...doc.head.querySelectorAll(sel), ...doc.body.querySelectorAll(sel)];
    },
    querySelector(sel) {
      return doc.querySelectorAll(sel)[0] || null;
    },
    getElementById(id) {
      return doc.querySelectorAll('*').find((el) => el.id === id) || null;
    },
  };
  doc.documentElement = new MiniElement('HTML', doc);
  doc.head = new MiniElement('HEAD', doc);
  doc.body = new MiniElement('BODY', doc);
  doc.documentElement.appendChild(doc.head);
  doc.documentElement.appendChild(doc.body);

  class CustomEventPolyfill {
    constructor(type, init = {}) {
      this.type = type;
      this.detail = init.detail;
    }
  }

  const win = {
    document: doc,
    location: { pathname, search, href: `http://127.0.0.1:2077${pathname}${search}`, origin: 'http://127.0.0.1:2077' },
    innerWidth,
    innerHeight,
    CustomEvent: CustomEventPolyfill,
    Element: MiniElement,
    requestAnimationFrame: (fn) => fn(),
    getComputedStyle: () => ({ display: 'block', visibility: 'visible' }),
    setTimeout(fn, ms) {
      const id = nextTimerId++;
      timers.set(id, { fn, ms });
      return id;
    },
    clearTimeout(id) { timers.delete(id); },
    addEventListener(type, fn) {
      if (!winListeners.has(type)) winListeners.set(type, []);
      winListeners.get(type).push(fn);
    },
    removeEventListener(type, fn) {
      const arr = winListeners.get(type);
      if (!arr) return;
      const idx = arr.indexOf(fn);
      if (idx >= 0) arr.splice(idx, 1);
    },
    dispatchEvent(ev) {
      const arr = (winListeners.get(ev.type) || []).slice();
      for (const fn of arr) fn(ev);
      return true;
    },
    console,
    URLSearchParams,
    Map,
    Set,
    Array,
    Object,
    Number,
    String,
    Boolean,
    Math,
    JSON,
    Date,
  };
  win.window = win;
  win.self = win;
  win.globalThis = win;

  const ctx = vm.createContext(win);
  for (const key of ['contextProvider', 'floating', 'hotbox', 'shortcuts']) {
    vm.runInContext(readFileSync(SCRIPTS[key], 'utf8'), ctx, { filename: SCRIPTS[key] });
  }

  function flushTimers() {
    const pending = Array.from(timers.entries());
    timers.clear();
    for (const [, entry] of pending) entry.fn();
  }

  return { win, doc, timers, flushTimers };
}

test('AC1：输入框/文本域/contenteditable 与模态弹窗内严格放行原生 Space', () => {
  const { win, doc, timers } = createHost();
  win.GWContextProvider.register('storyboard', () => ({
    page: '画布/分镜',
    stage: 'canvas',
    selectedNodeIds: ['node_1'],
    selectedAssetIds: [],
    activeTaskIds: [],
    filters: {},
  }), { view: 'canvas' });
  win.GWSpaceHotbox.registerScene('canvas', {
    isApplicable: () => true,
    execute: () => true,
  });

  const input = doc.createElement('input');
  const textarea = doc.createElement('textarea');
  const editable = doc.createElement('div');
  editable.isContentEditable = true;
  doc.body.appendChild(input);
  doc.body.appendChild(textarea);
  doc.body.appendChild(editable);

  for (const el of [input, textarea, editable]) {
    doc.activeElement = el;
    const ev = createEvent('keydown', { key: ' ', code: 'Space', target: el });
    doc.dispatchEvent(ev);
    assert.equal(ev.defaultPrevented, false, `焦点在 ${el.tagName} 内不得拦截原生空格`);
    assert.equal(win.GWSpaceHotbox.getState(), 'idle');
    assert.equal(timers.size, 0);
  }

  // 阻塞模态弹窗开启时同样严格放行
  doc.activeElement = doc.body;
  const dialog = doc.createElement('dialog');
  dialog.setAttribute('open', '');
  doc.body.appendChild(dialog);
  const evModal = createEvent('keydown', { key: ' ', code: 'Space', target: doc.body });
  doc.dispatchEvent(evModal);
  assert.equal(evModal.defaultPrevented, false);
  assert.equal(win.GWSpaceHotbox.getState(), 'idle');
});

test('AC1：短按 Space 保留素材库快速预览，长按 Space 原地呼出热盒并阻断预览', () => {
  const { win, doc, flushTimers } = createHost({ pathname: '/static/pages/assets.html', search: '' });
  const previewCalls = [];
  win.addEventListener('gw:shortcut-preview', (ev) => previewCalls.push(ev.detail));

  win.GWContextProvider.register('assets', () => ({
    page: '资产库',
    stage: 'assets',
    selectedAssetIds: ['asset_001'],
    selectedNodeIds: [],
    activeTaskIds: [],
    filters: {},
  }));
  win.GWSpaceHotbox.registerScene('asset', {
    isApplicable: (snap) => snap.selectedAssetIds.length > 0,
    execute: () => true,
  });

  const card = doc.createElement('div');
  card.setAttribute('data-registry-card', 'asset_001');
  doc.body.appendChild(card);
  doc.activeElement = card;

  // 1) 短按：未到阈值即松开 -> 触发原有快速预览，不打开热盒
  doc.dispatchEvent(createEvent('keydown', { key: ' ', code: 'Space', target: card }));
  assert.equal(win.GWSpaceHotbox.getState(), 'pressing');
  doc.dispatchEvent(createEvent('keyup', { key: ' ', code: 'Space', target: card }));
  assert.equal(win.GWSpaceHotbox.getState(), 'idle');
  assert.equal(previewCalls.length, 1);

  // 2) 长按：达到阈值 -> 打开热盒，松手无高亮仅关闭，不再触发短按预览
  doc.dispatchEvent(createEvent('keydown', { key: ' ', code: 'Space', target: card }));
  flushTimers();
  assert.equal(win.GWSpaceHotbox.getState(), 'open');
  assert.equal(win.GWSpaceHotbox.getActiveScene(), 'asset');
  doc.dispatchEvent(createEvent('keyup', { key: ' ', code: 'Space', target: card }));
  assert.equal(win.GWSpaceHotbox.getState(), 'idle');
  assert.equal(previewCalls.length, 1);
});

test('AC2：画布与素材库双场景独立菜单执行、Esc/blur/外部点击取消无穿透', () => {
  const { win, doc, flushTimers } = createHost();
  const executed = [];
  let activeScene = 'canvas';

  win.GWContextProvider.register('storyboard', () => ({
    page: activeScene === 'canvas' ? '画布/分镜' : '资产库',
    stage: activeScene === 'canvas' ? 'canvas' : 'assets',
    selectedNodeIds: activeScene === 'canvas' ? ['node_A'] : [],
    selectedAssetIds: activeScene === 'asset' ? ['asset_X'] : [],
    activeTaskIds: [],
    filters: {},
  }), { view: 'canvas' });

  win.GWSpaceHotbox.registerScene('canvas', {
    isApplicable: (snap) => snap.selectedNodeIds.length > 0,
    execute: (id, snap) => { executed.push({ scene: 'canvas', id, snap }); return true; },
  });
  win.GWSpaceHotbox.registerScene('asset', {
    isApplicable: (snap) => snap.selectedAssetIds.length > 0,
    execute: (id, snap) => { executed.push({ scene: 'asset', id, snap }); return true; },
  });

  // 画布场景长按打开 -> 下方向键选中首项 run_node -> 松开 Space 执行
  doc.dispatchEvent(createEvent('keydown', { key: ' ', code: 'Space', target: doc.body }));
  flushTimers();
  assert.equal(win.GWSpaceHotbox.getActiveScene(), 'canvas');
  assert.equal(win.GWSpaceHotbox.getActiveActions().length, 6);
  doc.dispatchEvent(createEvent('keydown', { key: 'ArrowDown', code: 'ArrowDown', target: doc.body }));
  doc.dispatchEvent(createEvent('keyup', { key: ' ', code: 'Space', target: doc.body }));
  assert.equal(executed.length, 1);
  assert.equal(executed[0].scene, 'canvas');
  assert.equal(executed[0].id, 'run_node');

  // 切换为素材库场景 -> 长按打开 -> 点击 send_to_agent 执行
  activeScene = 'asset';
  doc.dispatchEvent(createEvent('keydown', { key: ' ', code: 'Space', target: doc.body }));
  flushTimers();
  assert.equal(win.GWSpaceHotbox.getActiveScene(), 'asset');
  assert.equal(win.GWSpaceHotbox.getActiveActions().length, 5);
  const menu = win.GWSpaceHotbox.getMenuElement();
  const agentBtn = menu.querySelectorAll('.gw-shb-item').find((b) => b.dataset.actionId === 'send_to_agent');
  assert.ok(agentBtn);
  agentBtn.click();
  assert.equal(executed.length, 2);
  assert.equal(executed[1].scene, 'asset');
  assert.equal(executed[1].id, 'send_to_agent');

  // Esc 取消与外部点击阻断穿透
  doc.dispatchEvent(createEvent('keydown', { key: ' ', code: 'Space', target: doc.body }));
  flushTimers();
  assert.equal(win.GWSpaceHotbox.getState(), 'open');
  doc.dispatchEvent(createEvent('keydown', { key: 'Escape', code: 'Escape', target: doc.body }));
  assert.equal(win.GWSpaceHotbox.getState(), 'idle');
  assert.equal(executed.length, 2);

  doc.dispatchEvent(createEvent('keydown', { key: ' ', code: 'Space', target: doc.body }));
  flushTimers();
  const outsideEv = createEvent('click', { target: doc.body });
  doc.dispatchEvent(outsideEv);
  assert.equal(outsideEv.defaultPrevented, true);
  assert.equal(outsideEv.propagationStopped, true);
  assert.equal(win.GWSpaceHotbox.getState(), 'idle');
  assert.equal(executed.length, 2);
});

test('AC3 与 UI 风险：四宽视口防溢出回弹与设置热同步即时生效', () => {
  const { win, doc, flushTimers } = createHost();
  for (const vw of [724, 900, 1440, 1920]) {
    const pos = win.GWSpaceHotbox.clampPosition(vw - 10, 880, 240, 220, vw, 900);
    assert.ok(pos.left >= 12 && pos.left + 240 <= vw - 12, `视口 ${vw} 水平防溢出失败`);
    assert.ok(pos.top >= 12 && pos.top + 220 <= 900 - 12, `视口 ${vw} 垂直防溢出失败`);
  }

  win.GWContextProvider.register('storyboard', () => ({
    page: '画布/分镜',
    stage: 'canvas',
    selectedNodeIds: ['node_1'],
    selectedAssetIds: [],
    activeTaskIds: [],
    filters: {},
  }), { view: 'canvas' });
  win.GWSpaceHotbox.registerScene('canvas', { isApplicable: () => true, execute: () => true });

  // 热更新：重排并禁用 delete_node，阈值改 320ms
  win.dispatchEvent(new win.CustomEvent('gw:space-hotbox-settings-updated', {
    detail: {
      revision: 3,
      enabled: true,
      hold_threshold_ms: 320,
      scenes: {
        canvas: [
          { id: 'send_to_agent', enabled: true },
          { id: 'run_node', enabled: true },
          { id: 'delete_node', enabled: false },
        ],
        asset: [],
      },
    },
  }));
  assert.equal(win.GWSpaceHotbox.getSettings().hold_threshold_ms, 320);

  doc.dispatchEvent(createEvent('keydown', { key: ' ', code: 'Space', target: doc.body }));
  flushTimers();
  const ids = win.GWSpaceHotbox.getActiveActions().map((a) => a.id);
  assert.equal(ids[0], 'send_to_agent');
  assert.equal(ids.includes('delete_node'), false);
  win.GWSpaceHotbox.close();

  // 关闭总开关后不再呼出
  win.GWSpaceHotbox.applySettings({ enabled: false, hold_threshold_ms: 220, scenes: {} });
  doc.dispatchEvent(createEvent('keydown', { key: ' ', code: 'Space', target: doc.body }));
  assert.equal(win.GWSpaceHotbox.getState(), 'idle');
});

test('P2-1 回归：焦点在真实按钮/链接/交互控件上时放行原生 Space，不吞键不呼出热盒', () => {
  const { win, doc, timers, flushTimers } = createHost({ pathname: '/static/pages/assets.html', search: '' });
  win.GWContextProvider.register('assets', () => ({
    page: '资产库',
    stage: 'assets',
    selectedAssetIds: ['asset_001'],
    selectedNodeIds: [],
    activeTaskIds: [],
    filters: {},
  }));
  win.GWSpaceHotbox.registerScene('asset', {
    isApplicable: (snap) => snap.selectedAssetIds.length > 0,
    execute: () => true,
  });

  const toolbarBtn = doc.createElement('button');
  const navLink = doc.createElement('a');
  navLink.setAttribute('href', '/static/pages/projects.html');
  const roleBtn = doc.createElement('div');
  roleBtn.setAttribute('role', 'button');
  const card = doc.createElement('div');
  card.setAttribute('data-registry-card', 'asset_001');
  const cardInnerBtn = doc.createElement('button');
  card.appendChild(cardInnerBtn);
  doc.body.appendChild(toolbarBtn);
  doc.body.appendChild(navLink);
  doc.body.appendChild(roleBtn);
  doc.body.appendChild(card);

  for (const el of [toolbarBtn, navLink, roleBtn, cardInnerBtn]) {
    doc.activeElement = el;
    const ev = createEvent('keydown', { key: ' ', code: 'Space', target: el });
    doc.dispatchEvent(ev);
    assert.equal(ev.defaultPrevented, false, `焦点在 ${el.tagName} 交互控件上不得拦截原生 Space`);
    assert.equal(win.GWSpaceHotbox.getState(), 'idle');
    assert.equal(timers.size, 0);
  }

  // 焦点落在卡片容器本身时，仍可正常进入热盒长按仲裁
  doc.activeElement = card;
  const cardEv = createEvent('keydown', { key: ' ', code: 'Space', target: card });
  doc.dispatchEvent(cardEv);
  assert.equal(cardEv.defaultPrevented, true);
  assert.equal(win.GWSpaceHotbox.getState(), 'pressing');
  flushTimers();
  assert.equal(win.GWSpaceHotbox.getState(), 'open');
  win.GWSpaceHotbox.close();
});

test('P1-1 回归：设置页 saveSpaceHotboxSettings 真实 JSON.stringify 请求体并在 409/422 失败时保留草稿', async () => {
  const settingsSrc = readFileSync(path.join(ROOT, 'web/js/controllers/settings-controller.js'), 'utf8');
  const reqStart = settingsSrc.indexOf('async function agentCallLimitRequest(');
  const reqEnd = settingsSrc.indexOf('  function setAgentCallLimitStatus(', reqStart);
  const saveStart = settingsSrc.indexOf('async function saveSpaceHotboxSettings(');
  const saveEnd = settingsSrc.indexOf('  const hotboxThresholdEl =', saveStart);
  assert.ok(reqStart > 0 && reqEnd > reqStart, '应能定位 agentCallLimitRequest 源码');
  assert.ok(saveStart > 0 && saveEnd > saveStart, '应能定位 saveSpaceHotboxSettings 源码');

  const fetchCalls = [];
  let nextResponse = { ok: true, status: 200, json: async () => ({ revision: 2, enabled: true, hold_threshold_ms: 300, scenes: { canvas: [], asset: [] } }) };
  const feedbacks = [];
  let appliedSnapshot = null;
  const dispatched = [];

  const sandbox = {
    fetch: async (url, init) => {
      fetchCalls.push({ url, init });
      return nextResponse;
    },
    q: (sel) => (sel === '#spaceHotboxThresholdInput' ? { value: '300' } : null),
    spaceHotboxState: {
      busy: false,
      dirty: false,
      revision: 1,
      draft: {
        enabled: true,
        hold_threshold_ms: 300,
        scenes: {
          canvas: [{ id: 'run_node', enabled: true }],
          asset: [{ id: 'quick_preview', enabled: true }],
        },
      },
    },
    setSpaceHotboxFeedback: (msg, type) => feedbacks.push({ msg, type }),
    syncSpaceHotboxButtons: () => {},
    renderSpaceHotboxPanel: () => {},
    applySpaceHotboxSnapshot: (snap) => { appliedSnapshot = snap; },
    CustomEvent: class { constructor(type, init) { this.type = type; this.detail = init?.detail; } },
    window: { dispatchEvent: (ev) => dispatched.push(ev) },
    localStorage: { setItem: () => {} },
    Date,
    Number,
    Boolean,
    String,
    Error,
    JSON,
  };
  const ctx = vm.createContext(sandbox);
  vm.runInContext(
    `${settingsSrc.slice(reqStart, reqEnd)}\n${settingsSrc.slice(saveStart, saveEnd)}\nthis.__save = saveSpaceHotboxSettings;`,
    ctx,
  );

  // 1) 正常保存：body 必须是合法 JSON 字符串，绝不能是 [object Object]
  await sandbox.__save();
  assert.equal(fetchCalls.length, 1);
  assert.equal(fetchCalls[0].url, '/api/settings/space-hotbox');
  assert.equal(fetchCalls[0].init.method, 'PUT');
  assert.equal(fetchCalls[0].init.headers['Content-Type'], 'application/json');
  assert.equal(typeof fetchCalls[0].init.body, 'string');
  assert.notEqual(fetchCalls[0].init.body, '[object Object]');
  const parsedBody = JSON.parse(fetchCalls[0].init.body);
  assert.equal(parsedBody.expected_version, 1);
  assert.equal(parsedBody.hold_threshold_ms, 300);
  assert.deepEqual(parsedBody.scenes.canvas, [{ id: 'run_node', enabled: true }]);
  assert.equal(appliedSnapshot?.revision, 2);
  assert.equal(dispatched.length, 1);

  // 2) 409/422 失败：提示服务端错误并保留草稿 dirty=true
  nextResponse = {
    ok: false,
    status: 409,
    json: async () => ({ detail: { code: 'SPACE_HOTBOX_VERSION_CONFLICT', message: '配置版本已过期，请刷新后重试' } }),
  };
  await sandbox.__save();
  assert.equal(sandbox.spaceHotboxState.dirty, true);
  assert.equal(feedbacks.at(-1).type, 'error');
  assert.match(feedbacks.at(-1).msg, /配置版本已过期/);
});

test('P1-2 & P1-3 回归：素材库热盒真实批量打标接线、多选非首卡不误点首卡删除，且消费 highlight 深链', () => {
  const assetSrc = [
    'web/js/modules/asset-manager/detail-drawer.js',
    'web/js/modules/asset-manager/domain-gate.js',
    'web/js/modules/asset-manager/image-codec-fallback.js',
    'web/js/modules/asset-manager/registry-constants.js',
    'web/js/modules/asset-manager/registry-directory-settings.js',
    'web/js/modules/asset-manager/registry-events-board.js',
    'web/js/modules/asset-manager/registry-events-click.js',
    'web/js/modules/asset-manager/registry-events-folder.js',
    'web/js/modules/asset-manager/registry-events-group.js',
    'web/js/modules/asset-manager/registry-events-preview.js',
    'web/js/modules/asset-manager/registry-events-query.js',
    'web/js/modules/asset-manager/registry-events-selection.js',
    'web/js/modules/asset-manager/registry-events-source.js',
    'web/js/modules/asset-manager/registry-events-structure.js',
    'web/js/modules/asset-manager/registry-events-tag.js',
    'web/js/modules/asset-manager/registry-events-tree.js',
    'web/js/modules/asset-manager/registry-events.js',
    'web/js/modules/asset-manager/registry-filters-board.js',
    'web/js/modules/asset-manager/registry-filters-detail.js',
    'web/js/modules/asset-manager/registry-filters-facet.js',
    'web/js/modules/asset-manager/registry-filters-filter.js',
    'web/js/modules/asset-manager/registry-filters-folder.js',
    'web/js/modules/asset-manager/registry-filters-font.js',
    'web/js/modules/asset-manager/registry-filters-group.js',
    'web/js/modules/asset-manager/registry-filters-list.js',
    'web/js/modules/asset-manager/registry-filters-preview.js',
    'web/js/modules/asset-manager/registry-filters-query.js',
    'web/js/modules/asset-manager/registry-filters-rack.js',
    'web/js/modules/asset-manager/registry-filters-source.js',
    'web/js/modules/asset-manager/registry-filters-structure.js',
    'web/js/modules/asset-manager/registry-filters-tree.js',
    'web/js/modules/asset-manager/registry-filters-version.js',
    'web/js/modules/asset-manager/registry-filters-virtual.js',
    'web/js/modules/asset-manager/registry-filters.js',
    'web/js/modules/asset-manager/registry-grid-board.js',
    'web/js/modules/asset-manager/registry-grid-folder.js',
    'web/js/modules/asset-manager/registry-grid-group.js',
    'web/js/modules/asset-manager/registry-grid-query.js',
    'web/js/modules/asset-manager/registry-grid-source.js',
    'web/js/modules/asset-manager/registry-grid-structure.js',
    'web/js/modules/asset-manager/registry-grid-tree.js',
    'web/js/modules/asset-manager/registry-grid.js',
    'web/js/modules/asset-manager/registry-helpers.js',
    'web/js/modules/asset-manager/registry-index-jobs.js',
    'web/js/modules/asset-manager/registry-remote-actions.js',
    'web/js/modules/asset-manager/registry-render.js',
    'web/js/modules/asset-manager/registry-selection-board.js',
    'web/js/modules/asset-manager/registry-selection-group.js',
    'web/js/modules/asset-manager/registry-selection.js',
    'web/js/modules/asset-manager/registry-session.js',
    'web/js/modules/asset-manager/registry-state-group.js',
    'web/js/modules/asset-manager/registry-state-structure.js',
    'web/js/modules/asset-manager/registry-state.js',
    'web/js/modules/asset-manager/registry-structure-menu.js',
    'web/js/modules/asset-manager/registry-tree-board.js',
    'web/js/modules/asset-manager/registry-tree-folder.js',
    'web/js/modules/asset-manager/registry-tree-group.js',
    'web/js/modules/asset-manager/registry-tree-query.js',
    'web/js/modules/asset-manager/registry-tree-rack.js',
    'web/js/modules/asset-manager/registry-tree-structure.js',
    'web/js/modules/asset-manager/registry-tree-tree.js',
    'web/js/modules/asset-manager/registry-tree.js',
].map((p) => readFileSync(path.join(ROOT, p), 'utf8')).join('\n');
  const start = assetSrc.indexOf('(function registerAssetSpaceHotbox()');
  const end = assetSrc.indexOf(';', findJsFunctionEnd(assetSrc, assetSrc.indexOf('function registerAssetSpaceHotbox(', start))) + 1;
  assert.ok(start > 0 && end > start, '应能定位 registerAssetSpaceHotbox 代码块');
  const iifeCode = assetSrc.slice(start, end);

  let registeredProvider = null;
  const recycleCalls = [];
  const openedGlobalAssets = [];
  const statusMessages = [];
  const bulkTagClicks = [];
  let tagInputFocused = false;
  let cardAClicked = false;
  let cardBScrolled = false;

  const cardA = {
    dataset: { registryCard: 'asset_A' },
    scrollIntoView: () => {},
    querySelector: () => ({
      dataset: { registryRecycle: 'asset_A' },
      disabled: false,
      click: () => { cardAClicked = true; },
    }),
  };
  const cardB = {
    dataset: { registryCard: 'asset_B' },
    scrollIntoView: () => { cardBScrolled = true; },
    querySelector: () => ({
      dataset: { registryRecycle: 'asset_B' },
      disabled: false,
      click: () => {},
    }),
  };
  let bulkTagBtnVisible = true;
  const bulkTagBtn = {
    disabled: false,
    classList: { contains: () => false },
    click: () => bulkTagClicks.push('tags'),
  };

  const sandbox = {
    window: {
      location: { search: '?highlight=asset_OUT_9' },
      GWSpaceHotbox: {
        __gwInitialized: true,
        registerScene: (_scene, provider) => { registeredProvider = provider; },
      },
      dispatchEvent: () => {},
    },
    document: {
      head: null,
      activeElement: null,
      querySelector: (sel) => {
        if (sel === '[data-registry-bulk-panel="tags"]') return bulkTagBtnVisible ? bulkTagBtn : null;
        return null;
      },
      querySelectorAll: (sel) => (sel.includes('[data-registry-card]') ? [cardA, cardB] : []),
      getElementById: (id) => (id === 'registryBulkTagInput' ? { focus: () => { tagInputFocused = true; } } : null),
      addEventListener: () => {},
    },
    URLSearchParams,
    Set,
    Array,
    String,
    Boolean,
    registrySelectedIds: new Set(['asset_B', 'asset_C']),
    selectedRegistryAssetId: 'asset_B',
    registryAssets: [
      { id: 'asset_A', can_recycle: true, is_remote: false },
      { id: 'asset_B', can_recycle: true, is_remote: false },
      { id: 'asset_RO', can_recycle: false, is_remote: false },
    ],
    registryCanRecycle: (item) => Boolean(item?.can_recycle),
    gwCall: (domain, fn, ...args) => recycleCalls.push({ domain, fn, args }),
    openRegistryAssetFromGlobalSearch: (id) => openedGlobalAssets.push(id),
    setStatus: (msg) => statusMessages.push(msg),
    publishAssetContext: () => {},
    postToParent: () => {},
    GLOBAL_AGENT_KEY_MESSAGE: 'gw:agent-key',
  };
  sandbox.window.parent = sandbox.window;
  const ctx = vm.createContext(sandbox);
  vm.runInContext(iifeCode, ctx);
  assert.ok(registeredProvider, 'asset 场景 provider 必须注册成功');

  // 1) P1-2：batch_tag 命中真实 [data-registry-bulk-panel="tags"] 并聚焦输入框；无入口时返回 false 不伪成功
  assert.equal(registeredProvider.execute('batch_tag', { selectedAssetIds: ['asset_B', 'asset_C'] }), true);
  assert.deepEqual(bulkTagClicks, ['tags']);
  assert.equal(tagInputFocused, true);
  bulkTagBtnVisible = false;
  assert.equal(registeredProvider.execute('batch_tag', { selectedAssetIds: ['asset_B'] }), false);
  assert.ok(statusMessages.some((m) => m.includes('暂不支持批量打标')));

  // 2) P1-3：多选非首卡 [asset_B, asset_C] -> 绝不误点首卡 asset_A 的删除按钮，精确对 asset_B 发起回收站确认
  assert.equal(registeredProvider.execute('locate_or_trash', { selectedAssetIds: ['asset_B', 'asset_C'] }), true);
  assert.equal(cardAClicked, false, '严禁误点 DOM 首张卡片 asset_A 的删除按钮');
  assert.equal(cardBScrolled, true, '应定位滚动至选中卡片 asset_B');
  assert.deepEqual(recycleCalls, [{ domain: 'recycle', fn: 'openRegistryRecycleDialog', args: ['asset_B'] }]);

  // 只读素材不触发回收站弹窗
  sandbox.registrySelectedIds = new Set(['asset_RO']);
  sandbox.selectedRegistryAssetId = 'asset_RO';
  const roDesc = registeredProvider.describeAction('locate_or_trash', { selectedAssetIds: ['asset_RO'] });
  assert.equal(roDesc.danger, false);
  registeredProvider.execute('locate_or_trash', { selectedAssetIds: ['asset_RO'] });
  assert.equal(recycleCalls.length, 1, '只读素材不得触发 openRegistryRecycleDialog');

  // 3) P1-4：资产库深链参数 ?highlight=asset_OUT_9 真实消费并定位打开
  assert.equal(sandbox.window.__gwConsumeHighlightDeepLink(), true);
  assert.deepEqual(openedGlobalAssets, ['asset_OUT_9']);
});

test('P1-4 & P2-2 回归：画布热盒读取 nodeRuntimeStates、脏态先保存再跳转与单选禁用打组', async () => {
  const canvasSrc = readFileSync(path.join(ROOT, 'web/js/modules/canvas-workspace/integrations.js'), 'utf8');
  const start = canvasSrc.indexOf('(function registerCanvasSpaceHotbox()');
  const end = canvasSrc.lastIndexOf('  };');
  assert.ok(start > 0 && end > start, '应能定位 registerCanvasSpaceHotbox 代码块');
  const iifeCode = canvasSrc.slice(start, end);

  let registeredProvider = null;
  const banners = [];
  let groupCalls = 0;
  let saveResult = { ok: false, message: '版本冲突 409' };
  let saveCalls = 0;

  const engine = {
    nodes: [
      { entity_id: 'n1', kind: 'prompt_text', title: '提示词', refs: { asset_id: null } },
      { entity_id: 'n2', kind: 'image_gen', title: '生图', refs: { asset_id: null } },
    ],
    selectedNodeIds: new Set(['n1']),
    selectedNodeId: 'n1',
    isDirty: true,
    nodeRuntimeStates: new Map([
      ['n1', { state: 'completed', output_asset_ids: ['asset_out_42'] }],
    ]),
    isCanvasActive: () => true,
    groupSelectedNodes: () => {
      groupCalls += 1;
      return engine.selectedNodeIds.size >= 2 ? { entity_id: 'group_1' } : null;
    },
    ungroupSelectedNodes: () => true,
    saveTopology: async () => {
      saveCalls += 1;
      return saveResult;
    },
    showBanner: (level, msg) => banners.push({ level, msg }),
  };

  const sandbox = {
    global: {
      CanvasWorkspaceEngine: engine,
      location: { href: '/static/pages/storyboard.html?view=canvas' },
      GWSpaceHotbox: {
        registerScene: (_scene, provider) => { registeredProvider = provider; },
      },
    },
    Map,
    Set,
    Array,
    String,
    Boolean,
    Promise,
    encodeURIComponent,
  };
  const ctx = vm.createContext(sandbox);
  vm.runInContext(iifeCode, ctx);
  assert.ok(registeredProvider, 'canvas 场景 provider 必须注册成功');

  // P2-2：单选 1 张非泳道卡片时，toggle_group 必须禁用且执行返回 false
  assert.equal(registeredProvider.describeAction('toggle_group').disabled, true);
  assert.equal(registeredProvider.execute('toggle_group', {}), false);

  // 多选 2 张非泳道卡片时，toggle_group 启用并真实调用 groupSelectedNodes
  engine.selectedNodeIds = new Set(['n1', 'n2']);
  assert.equal(registeredProvider.describeAction('toggle_group').disabled, false);
  assert.equal(registeredProvider.execute('toggle_group', {}), true);
  assert.equal(groupCalls, 2);

  // P1-4：从 nodeRuntimeStates 读取输出资产；画布 dirty 且保存失败时取消跳转
  const outDesc = registeredProvider.describeAction('view_output');
  assert.equal(outDesc.disabled, false);
  assert.equal(outDesc.badge, '有输出');
  const navFailed = await registeredProvider.execute('view_output', {});
  assert.equal(navFailed, false);
  assert.equal(saveCalls, 1);
  assert.equal(sandbox.global.location.href, '/static/pages/storyboard.html?view=canvas');
  assert.ok(banners.some((b) => b.level === 'error'));

  // 保存成功后跳转至带 highlight 参数的资产库页
  saveResult = { ok: true };
  const navOk = await registeredProvider.execute('view_output', {});
  assert.equal(navOk, true);
  assert.equal(saveCalls, 2);
  assert.equal(sandbox.global.location.href, '/static/pages/assets.html?highlight=asset_out_42');
});

test('R2 P1-1 回归：热盒 open 态消费所有非导航按键，严禁 Delete/Backspace/Tab/Ctrl+S 穿透触发底层画布动作', () => {
  const { win, doc, flushTimers } = createHost();
  win.GWContextProvider.register('storyboard', () => ({
    page: '画布/分镜',
    stage: 'canvas',
    selectedNodeIds: ['node_1'],
    selectedAssetIds: [],
    activeTaskIds: [],
    filters: {},
  }), { view: 'canvas' });
  win.GWSpaceHotbox.registerScene('canvas', {
    isApplicable: () => true,
    execute: () => true,
  });

  // 模拟画布在冒泡/捕获链后挂载的底层全局快捷键监听（Delete/Backspace/Tab/Ctrl+S）
  const leakedKeys = [];
  doc.addEventListener('keydown', (e) => {
    if (e.defaultPrevented || e.propagationStopped) return;
    leakedKeys.push(e.key);
  });

  // 长按 Space 打开热盒
  doc.dispatchEvent(createEvent('keydown', { key: ' ', code: 'Space', target: doc.body }));
  flushTimers();
  assert.equal(win.GWSpaceHotbox.getState(), 'open');

  for (const spec of [
    { key: 'Delete', code: 'Delete' },
    { key: 'Backspace', code: 'Backspace' },
    { key: 'Tab', code: 'Tab' },
    { key: 's', code: 'KeyS', ctrlKey: true },
  ]) {
    const ev = createEvent('keydown', { ...spec, target: doc.body });
    doc.dispatchEvent(ev);
    assert.equal(ev.defaultPrevented, true, `热盒 open 态按 ${spec.key} 必须 preventDefault`);
    assert.equal(ev.propagationStopped, true, `热盒 open 态按 ${spec.key} 必须 stopImmediatePropagation`);
    assert.equal(win.GWSpaceHotbox.getState(), 'open', `按非导航键 ${spec.key} 不应破坏热盒状态`);
  }
  assert.deepEqual(leakedKeys, [], '热盒打开期间严禁任何非导航键穿透到底层画布快捷键');

  // 确认画布 onKeyDown 防线二源码存在 GWSpaceHotbox open 态守卫
  const canvasSrc = readFileSync(path.join(ROOT, 'web/js/modules/canvas-workspace/interactions.js'), 'utf8');
  assert.match(canvasSrc, /if\s*\(\s*global\.GWSpaceHotbox\?\.getState\?\.\(\)\s*===\s*'open'\s*\)\s*return;/);

  win.GWSpaceHotbox.close();
});

test('R2 P2-1 回归：pressing 态按任意其他键立即回退 idle、清除定时器且不触发短按预览', () => {
  const { win, doc, timers, flushTimers } = createHost({ pathname: '/static/pages/assets.html', search: '' });
  const previewCalls = [];
  win.addEventListener('gw:shortcut-preview', (ev) => previewCalls.push(ev.detail));

  win.GWContextProvider.register('assets', () => ({
    page: '资产库',
    stage: 'assets',
    selectedAssetIds: ['asset_001'],
    selectedNodeIds: [],
    activeTaskIds: [],
    filters: {},
  }));
  win.GWSpaceHotbox.registerScene('asset', {
    isApplicable: (snap) => snap.selectedAssetIds.length > 0,
    execute: () => true,
  });

  const card = doc.createElement('div');
  card.setAttribute('data-registry-card', 'asset_001');
  doc.body.appendChild(card);
  doc.activeElement = card;

  // 按住 Space 进入 pressing
  doc.dispatchEvent(createEvent('keydown', { key: ' ', code: 'Space', target: card }));
  assert.equal(win.GWSpaceHotbox.getState(), 'pressing');
  assert.equal(timers.size, 1);

  // 按住 Space 期间按下其他键（如 'a'）：立即回退 idle、清除定时器、放行 'a'
  const otherEv = createEvent('keydown', { key: 'a', code: 'KeyA', target: card });
  doc.dispatchEvent(otherEv);
  assert.equal(otherEv.defaultPrevented, false, '其他键应保留其正常按键行为');
  assert.equal(win.GWSpaceHotbox.getState(), 'idle');
  assert.equal(timers.size, 0, 'pressing 态遇其他键必须立即清除长按定时器');

  // 即使后续时间推进且松开 Space，也不应打开热盒或触发短按预览
  flushTimers();
  assert.equal(win.GWSpaceHotbox.getState(), 'idle');
  doc.dispatchEvent(createEvent('keyup', { key: ' ', code: 'Space', target: card }));
  assert.equal(win.GWSpaceHotbox.getState(), 'idle');
  assert.equal(previewCalls.length, 0, 'pressing 被其他键中断后松开 Space 不得触发短按预览');
});

test('QA 阻断 1 回归：FloatingDismissal.register 正确传参 (el, options) 并由 close 回调统一管理外点关闭', () => {
  const { win, doc, flushTimers } = createHost();
  const regCalls = [];
  let unregistered = 0;
  win.FloatingDismissal = {
    register: (el, opts) => {
      regCalls.push({ el, opts });
      return () => { unregistered += 1; };
    },
    hasOpen: () => false,
  };
  win.GWContextProvider.register('storyboard', () => ({
    page: '画布/分镜',
    stage: 'canvas',
    selectedNodeIds: ['node_1'],
    selectedAssetIds: [],
    activeTaskIds: [],
    filters: {},
  }), { view: 'canvas' });
  win.GWSpaceHotbox.registerScene('canvas', { isApplicable: () => true, execute: () => true });

  doc.dispatchEvent(createEvent('keydown', { key: ' ', code: 'Space', target: doc.body }));
  flushTimers();
  assert.equal(win.GWSpaceHotbox.getState(), 'open');
  assert.equal(regCalls.length, 1);
  assert.equal(regCalls[0].el, win.GWSpaceHotbox.getMenuElement(), '第一参数必须是菜单 DOM 元素');
  assert.equal(regCalls[0].opts.kind, 'popover');
  assert.equal(regCalls[0].opts.dismiss, 'outside');
  assert.equal(typeof regCalls[0].opts.close, 'function', '关闭回调键名必须为 close');

  // 确认不再使用 pointerdown 提前关菜单
  const pdEv = createEvent('pointerdown', { target: doc.body });
  doc.dispatchEvent(pdEv);
  assert.equal(win.GWSpaceHotbox.getState(), 'open', 'pointerdown 阶段不得提前移除菜单以免 click 穿透');

  // 模拟 FloatingDismissal 在 click 捕获阶段调用 close
  regCalls[0].opts.close();
  assert.equal(win.GWSpaceHotbox.getState(), 'idle');
});

test('QA 阻断 2 回归：素材卡片内 input[type=checkbox] 长按 Space 正常呼出热盒且不误取消勾选，普通表单 checkbox 仍放行', () => {
  const { win, doc, timers, flushTimers } = createHost({ pathname: '/static/pages/assets.html', search: '' });
  win.GWContextProvider.register('assets', () => ({
    page: '资产库',
    stage: 'assets',
    selectedAssetIds: ['ast_0001', 'ast_0005'],
    selectedNodeIds: [],
    activeTaskIds: [],
    filters: {},
  }));
  win.GWSpaceHotbox.registerScene('asset', {
    isApplicable: (snap) => snap.selectedAssetIds.length > 0,
    execute: () => true,
  });

  const card = doc.createElement('article');
  card.setAttribute('data-registry-card', 'ast_0001');
  const cardCheckbox = doc.createElement('input');
  cardCheckbox.setAttribute('type', 'checkbox');
  cardCheckbox.setAttribute('data-registry-check', 'ast_0001');
  cardCheckbox.checked = true;
  card.appendChild(cardCheckbox);
  doc.body.appendChild(card);

  const plainCheckbox = doc.createElement('input');
  plainCheckbox.setAttribute('type', 'checkbox');
  doc.body.appendChild(plainCheckbox);

  const textInput = doc.createElement('input');
  textInput.setAttribute('type', 'text');
  card.appendChild(textInput);

  // 普通表单 checkbox 与卡片内文本输入框仍放行原生 Space
  for (const el of [plainCheckbox, textInput]) {
    doc.activeElement = el;
    const ev = createEvent('keydown', { key: ' ', code: 'Space', target: el });
    doc.dispatchEvent(ev);
    assert.equal(ev.defaultPrevented, false);
    assert.equal(win.GWSpaceHotbox.getState(), 'idle');
    assert.equal(timers.size, 0);
  }

  // 卡片内复选框：长按 Space 正常呼出热盒，且 Space 已被 preventDefault 不会取消勾选
  doc.activeElement = cardCheckbox;
  const cbEv = createEvent('keydown', { key: ' ', code: 'Space', target: cardCheckbox });
  doc.dispatchEvent(cbEv);
  assert.equal(cbEv.defaultPrevented, true);
  assert.equal(win.GWSpaceHotbox.getState(), 'pressing');
  flushTimers();
  assert.equal(win.GWSpaceHotbox.getState(), 'open');
  assert.equal(cardCheckbox.checked, true);
  win.GWSpaceHotbox.close();
});

test('QA 阻断 3/4/5 回归：iframe 回退父页 highlight 深链、batch_tag 不污染勾选集、send_to_canvas 打开画布面板并拉取目标列表', () => {
  const assetSrc = [
    'web/js/modules/asset-manager/detail-drawer.js',
    'web/js/modules/asset-manager/domain-gate.js',
    'web/js/modules/asset-manager/image-codec-fallback.js',
    'web/js/modules/asset-manager/registry-constants.js',
    'web/js/modules/asset-manager/registry-directory-settings.js',
    'web/js/modules/asset-manager/registry-events-board.js',
    'web/js/modules/asset-manager/registry-events-click.js',
    'web/js/modules/asset-manager/registry-events-folder.js',
    'web/js/modules/asset-manager/registry-events-group.js',
    'web/js/modules/asset-manager/registry-events-preview.js',
    'web/js/modules/asset-manager/registry-events-query.js',
    'web/js/modules/asset-manager/registry-events-selection.js',
    'web/js/modules/asset-manager/registry-events-source.js',
    'web/js/modules/asset-manager/registry-events-structure.js',
    'web/js/modules/asset-manager/registry-events-tag.js',
    'web/js/modules/asset-manager/registry-events-tree.js',
    'web/js/modules/asset-manager/registry-events.js',
    'web/js/modules/asset-manager/registry-filters-board.js',
    'web/js/modules/asset-manager/registry-filters-detail.js',
    'web/js/modules/asset-manager/registry-filters-facet.js',
    'web/js/modules/asset-manager/registry-filters-filter.js',
    'web/js/modules/asset-manager/registry-filters-folder.js',
    'web/js/modules/asset-manager/registry-filters-font.js',
    'web/js/modules/asset-manager/registry-filters-group.js',
    'web/js/modules/asset-manager/registry-filters-list.js',
    'web/js/modules/asset-manager/registry-filters-preview.js',
    'web/js/modules/asset-manager/registry-filters-query.js',
    'web/js/modules/asset-manager/registry-filters-rack.js',
    'web/js/modules/asset-manager/registry-filters-source.js',
    'web/js/modules/asset-manager/registry-filters-structure.js',
    'web/js/modules/asset-manager/registry-filters-tree.js',
    'web/js/modules/asset-manager/registry-filters-version.js',
    'web/js/modules/asset-manager/registry-filters-virtual.js',
    'web/js/modules/asset-manager/registry-filters.js',
    'web/js/modules/asset-manager/registry-grid-board.js',
    'web/js/modules/asset-manager/registry-grid-folder.js',
    'web/js/modules/asset-manager/registry-grid-group.js',
    'web/js/modules/asset-manager/registry-grid-query.js',
    'web/js/modules/asset-manager/registry-grid-source.js',
    'web/js/modules/asset-manager/registry-grid-structure.js',
    'web/js/modules/asset-manager/registry-grid-tree.js',
    'web/js/modules/asset-manager/registry-grid.js',
    'web/js/modules/asset-manager/registry-helpers.js',
    'web/js/modules/asset-manager/registry-index-jobs.js',
    'web/js/modules/asset-manager/registry-remote-actions.js',
    'web/js/modules/asset-manager/registry-render.js',
    'web/js/modules/asset-manager/registry-selection-board.js',
    'web/js/modules/asset-manager/registry-selection-group.js',
    'web/js/modules/asset-manager/registry-selection.js',
    'web/js/modules/asset-manager/registry-session.js',
    'web/js/modules/asset-manager/registry-state-group.js',
    'web/js/modules/asset-manager/registry-state-structure.js',
    'web/js/modules/asset-manager/registry-state.js',
    'web/js/modules/asset-manager/registry-structure-menu.js',
    'web/js/modules/asset-manager/registry-tree-board.js',
    'web/js/modules/asset-manager/registry-tree-folder.js',
    'web/js/modules/asset-manager/registry-tree-group.js',
    'web/js/modules/asset-manager/registry-tree-query.js',
    'web/js/modules/asset-manager/registry-tree-rack.js',
    'web/js/modules/asset-manager/registry-tree-structure.js',
    'web/js/modules/asset-manager/registry-tree-tree.js',
    'web/js/modules/asset-manager/registry-tree.js',
].map((p) => readFileSync(path.join(ROOT, p), 'utf8')).join('\n');
  const start = assetSrc.indexOf('(function registerAssetSpaceHotbox()');
  const end = assetSrc.indexOf(';', findJsFunctionEnd(assetSrc, assetSrc.indexOf('function registerAssetSpaceHotbox(', start))) + 1;
  const iifeCode = assetSrc.slice(start, end);

  let registeredProvider = null;
  const openedGlobalAssets = [];
  const gwCalls = [];
  let renderCalls = 0;
  let canvasSelectFocused = false;
  const bulkTagBtn = { disabled: false, classList: { contains: () => false }, click: () => {} };

  const parentWin = {
    location: { href: 'http://localhost:8000/static/pages/assets.html?highlight=ast_PARENT_7' },
  };
  const sandbox = {
    window: {
      location: { search: '?embedded=1&vault=1' },
      parent: parentWin,
      GWSpaceHotbox: {
        __gwInitialized: true,
        registerScene: (_scene, provider) => { registeredProvider = provider; },
      },
      dispatchEvent: () => {},
    },
    document: {
      head: null,
      activeElement: null,
      querySelector: (sel) => (sel === '[data-registry-bulk-panel="tags"]' ? bulkTagBtn : null),
      querySelectorAll: (sel) => {
        if (sel.includes('.active')) return [{ dataset: { registryCard: 'ast_ACTIVE_ONLY' } }];
        return [];
      },
      getElementById: (id) => {
        if (id === 'registryCanvasTarget') return { disabled: false, focus: () => { canvasSelectFocused = true; } };
        if (id === 'registryBulkTagInput') return { focus: () => {} };
        return null;
      },
      addEventListener: () => {},
    },
    URL,
    URLSearchParams,
    Set,
    Array,
    String,
    Boolean,
    registrySelectedIds: new Set(['ast_B', 'ast_C']),
    selectedRegistryAssetId: 'ast_ACTIVE_ONLY',
    registryManageMode: false,
    registryBulkPanel: '',
    registryCanvasTargets: [],
    registryAssets: [],
    canAddRegistryAssetToCanvas: () => true,
    render: () => { renderCalls += 1; },
    gwCall: (domain, fn, ...args) => gwCalls.push({ domain, fn, args }),
    openRegistryAssetFromGlobalSearch: (id) => openedGlobalAssets.push(id),
    setStatus: () => {},
    publishAssetContext: () => {},
    postToParent: () => {},
    GLOBAL_AGENT_KEY_MESSAGE: 'gw:agent-key',
  };
  sandbox.setRegistryManageMode = (value) => { sandbox.registryManageMode = value; };
  sandbox.setRegistryBulkPanel = (value) => { sandbox.registryBulkPanel = value; };
  const ctx = vm.createContext(sandbox);
  vm.runInContext(iifeCode, ctx);

  // 阻断 3：iframe 自身无 highlight 时回退读取同源父页 URL 参数
  assert.equal(sandbox.window.__gwConsumeHighlightDeepLink(), true);
  assert.deepEqual(openedGlobalAssets, ['ast_PARENT_7']);

  // 阻断 4：已有勾选集 [B, C] + 单选高亮 A 时执行 batch_tag，绝不把 A 混入勾选集
  assert.equal(registeredProvider.execute('batch_tag', { selectedAssetIds: ['ast_ACTIVE_ONLY', 'ast_B', 'ast_C'] }), true);
  assert.deepEqual([...sandbox.registrySelectedIds], ['ast_B', 'ast_C']);

  // 阻断 5：send_to_canvas 打开画布面板并主动加载目标画布列表
  assert.equal(registeredProvider.execute('send_to_canvas', {}), true);
  assert.equal(sandbox.registryManageMode, true);
  assert.equal(sandbox.registryBulkPanel, 'canvas');
  assert.ok(renderCalls >= 1);
  assert.equal(canvasSelectFocused, true);
  assert.deepEqual(gwCalls, [{ domain: 'canvas', fn: 'loadRegistryCanvasTargets', args: [] }]);
});

test('QA R2 回归：settings.html #spaceHotboxEnabledToggle 使用项目滑动开关结构且 send_to_canvas 失败时给出明确中文提示', async () => {
  const settingsHtml = readFileSync(path.join(ROOT, 'web/pages/settings.html'), 'utf8');
  assert.match(
    settingsHtml,
    /id="spaceHotboxEnabledToggle"[^>]*class="[^"]*\btoggle\b[^"]*\bhw-slide-toggle\b[^"]*"[^>]*><span class="hw-slide-peg" aria-hidden="true"><\/span><\/button>/,
    '#spaceHotboxEnabledToggle 必须使用 toggle hw-slide-toggle 与 hw-slide-peg 可见滑动开关结构',
  );

  const assetSrc = [
    'web/js/modules/asset-manager/detail-drawer.js',
    'web/js/modules/asset-manager/domain-gate.js',
    'web/js/modules/asset-manager/image-codec-fallback.js',
    'web/js/modules/asset-manager/registry-constants.js',
    'web/js/modules/asset-manager/registry-directory-settings.js',
    'web/js/modules/asset-manager/registry-events-board.js',
    'web/js/modules/asset-manager/registry-events-click.js',
    'web/js/modules/asset-manager/registry-events-folder.js',
    'web/js/modules/asset-manager/registry-events-group.js',
    'web/js/modules/asset-manager/registry-events-preview.js',
    'web/js/modules/asset-manager/registry-events-query.js',
    'web/js/modules/asset-manager/registry-events-selection.js',
    'web/js/modules/asset-manager/registry-events-source.js',
    'web/js/modules/asset-manager/registry-events-structure.js',
    'web/js/modules/asset-manager/registry-events-tag.js',
    'web/js/modules/asset-manager/registry-events-tree.js',
    'web/js/modules/asset-manager/registry-events.js',
    'web/js/modules/asset-manager/registry-filters-board.js',
    'web/js/modules/asset-manager/registry-filters-detail.js',
    'web/js/modules/asset-manager/registry-filters-facet.js',
    'web/js/modules/asset-manager/registry-filters-filter.js',
    'web/js/modules/asset-manager/registry-filters-folder.js',
    'web/js/modules/asset-manager/registry-filters-font.js',
    'web/js/modules/asset-manager/registry-filters-group.js',
    'web/js/modules/asset-manager/registry-filters-list.js',
    'web/js/modules/asset-manager/registry-filters-preview.js',
    'web/js/modules/asset-manager/registry-filters-query.js',
    'web/js/modules/asset-manager/registry-filters-rack.js',
    'web/js/modules/asset-manager/registry-filters-source.js',
    'web/js/modules/asset-manager/registry-filters-structure.js',
    'web/js/modules/asset-manager/registry-filters-tree.js',
    'web/js/modules/asset-manager/registry-filters-version.js',
    'web/js/modules/asset-manager/registry-filters-virtual.js',
    'web/js/modules/asset-manager/registry-filters.js',
    'web/js/modules/asset-manager/registry-grid-board.js',
    'web/js/modules/asset-manager/registry-grid-folder.js',
    'web/js/modules/asset-manager/registry-grid-group.js',
    'web/js/modules/asset-manager/registry-grid-query.js',
    'web/js/modules/asset-manager/registry-grid-source.js',
    'web/js/modules/asset-manager/registry-grid-structure.js',
    'web/js/modules/asset-manager/registry-grid-tree.js',
    'web/js/modules/asset-manager/registry-grid.js',
    'web/js/modules/asset-manager/registry-helpers.js',
    'web/js/modules/asset-manager/registry-index-jobs.js',
    'web/js/modules/asset-manager/registry-remote-actions.js',
    'web/js/modules/asset-manager/registry-render.js',
    'web/js/modules/asset-manager/registry-selection-board.js',
    'web/js/modules/asset-manager/registry-selection-group.js',
    'web/js/modules/asset-manager/registry-selection.js',
    'web/js/modules/asset-manager/registry-session.js',
    'web/js/modules/asset-manager/registry-state-group.js',
    'web/js/modules/asset-manager/registry-state-structure.js',
    'web/js/modules/asset-manager/registry-state.js',
    'web/js/modules/asset-manager/registry-structure-menu.js',
    'web/js/modules/asset-manager/registry-tree-board.js',
    'web/js/modules/asset-manager/registry-tree-folder.js',
    'web/js/modules/asset-manager/registry-tree-group.js',
    'web/js/modules/asset-manager/registry-tree-query.js',
    'web/js/modules/asset-manager/registry-tree-rack.js',
    'web/js/modules/asset-manager/registry-tree-structure.js',
    'web/js/modules/asset-manager/registry-tree-tree.js',
    'web/js/modules/asset-manager/registry-tree.js',
].map((p) => readFileSync(path.join(ROOT, p), 'utf8')).join('\n');
  const start = assetSrc.indexOf('(function registerAssetSpaceHotbox()');
  const end = assetSrc.indexOf(';', findJsFunctionEnd(assetSrc, assetSrc.indexOf('function registerAssetSpaceHotbox(', start))) + 1;
  const iifeCode = assetSrc.slice(start, end);

  let registeredProvider = null;
  const statuses = [];
  const sandbox = {
    window: {
      location: { search: '' },
      GWSpaceHotbox: {
        __gwInitialized: true,
        registerScene: (_scene, provider) => { registeredProvider = provider; },
      },
      dispatchEvent: () => {},
    },
    document: {
      head: null,
      activeElement: null,
      querySelector: () => null,
      querySelectorAll: () => [],
      getElementById: () => null,
      addEventListener: () => {},
    },
    URL,
    URLSearchParams,
    Set,
    Array,
    String,
    Boolean,
    registrySelectedIds: new Set(['ast_001']),
    selectedRegistryAssetId: 'ast_001',
    registryManageMode: false,
    registryBulkPanel: '',
    registryCanvasTargets: [],
    registryAssets: [],
    canAddRegistryAssetToCanvas: () => true,
    render: () => {},
    gwCall: () => Promise.reject(new Error('HTTP 400')),
    setStatus: (msg) => statuses.push(msg),
    publishAssetContext: () => {},
    postToParent: () => {},
    GLOBAL_AGENT_KEY_MESSAGE: 'gw:agent-key',
  };
  sandbox.setRegistryManageMode = (value) => { sandbox.registryManageMode = value; };
  sandbox.setRegistryBulkPanel = (value) => { sandbox.registryBulkPanel = value; };
  const ctx = vm.createContext(sandbox);
  vm.runInContext(iifeCode, ctx);

  assert.equal(registeredProvider.execute('send_to_canvas', {}), true);
  await Promise.resolve();
  await Promise.resolve();
  assert.ok(statuses.some((m) => m.includes('无法加入画布') && m.includes('HTTP 400')), `应输出明确中文不可用说明，实际收到: ${JSON.stringify(statuses)}`);
});
