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
  const outsideEv = createEvent('pointerdown', { target: doc.body });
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
