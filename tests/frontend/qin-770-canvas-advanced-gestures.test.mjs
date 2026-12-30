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
 * QIN-770 (#1086)：画布高阶手势打磨行为回归测试。
 * 真实加载产品脚本（canvas-gate-node.js、canvas-node-cards.js、canvas-node-menu.js、
 * canvas-gestures.js、canvas-workspace.js）到真实 DOM 宿主，验证：
 * - AC1: Ctrl+鼠标左键金色轨迹斜切删除节点与关联端口（含缩放/平移坐标与 CAS 落盘）
 * - AC2: Ctrl+鼠标右键金色轨迹划断连线（拦截右键菜单 + 精准断线 + CAS 落盘）
 * - AC3: 拖放同类型/兼容端口节点悬停高亮 + 黑金确认弹窗原地替换自动重连 + 取消回弹
 * - GW-DoD-v1 风险项：409/网络失败回滚、慢保存（300ms）防重入、Ctrl 松开/Esc 撤销、双主题样式、写后刷新无孤立连线与冷读一致性
 */

import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import vm from 'node:vm';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');

const CATALOG_FIXTURE = {
  version: 'gw.canvas-node-catalog/v1',
  total: 6,
  categories: [
    { category: 'input_asset', label: '输入与素材', kinds: ['text_prompt', 'image_asset'] },
    { category: 'ai_generate', label: 'AI 多模态生成', kinds: ['image_generate', 'workflow_tool', 'video_i2v'] },
    { category: 'group_export', label: '编组与落盘', kinds: ['project_export'] },
  ],
  nodes: [
    {
      kind: 'text_prompt',
      category: 'input_asset',
      category_label: '输入与素材',
      label_zh: '文本提示词',
      icon_key: 'text-prompt',
      inputs: [],
      outputs: [{ port_id: 'text', label: '文本输出', data_type: 'TEXT' }],
      default_params: { text: '' },
    },
    {
      kind: 'image_asset',
      category: 'input_asset',
      category_label: '输入与素材',
      label_zh: '图像素材',
      icon_key: 'image-asset',
      inputs: [],
      outputs: [{ port_id: 'image', label: '图像输出', data_type: 'IMAGE' }],
      default_params: { asset_id: null },
    },
    {
      kind: 'image_generate',
      category: 'ai_generate',
      category_label: 'AI 多模态生成',
      label_zh: 'AI 图像生成',
      icon_key: 'image-generate',
      inputs: [
        { port_id: 'prompt', label: '提示词', data_type: 'TEXT' },
        { port_id: 'reference_image', label: '参考图', data_type: 'IMAGE' },
      ],
      outputs: [{ port_id: 'image', label: '生成图像', data_type: 'IMAGE' }],
      default_params: { prompt: '', model: '' },
    },
    {
      kind: 'workflow_tool',
      category: 'ai_generate',
      category_label: 'AI 多模态生成',
      label_zh: '工作流工具节点',
      icon_key: 'workflow-tool',
      inputs: [
        { port_id: 'prompt', label: '文本参数', data_type: 'TEXT' },
        { port_id: 'image', label: '图像输入', data_type: 'IMAGE' },
        { port_id: 'video', label: '视频输入', data_type: 'VIDEO' },
      ],
      outputs: [
        { port_id: 'image', label: '图像输出', data_type: 'IMAGE' },
        { port_id: 'video', label: '视频输出', data_type: 'VIDEO' },
      ],
      default_params: { workflow_id: '' },
    },
    {
      kind: 'video_i2v',
      category: 'ai_generate',
      category_label: 'AI 多模态生成',
      label_zh: 'AI 图生视频',
      icon_key: 'video-i2v',
      inputs: [
        { port_id: 'image', label: '首帧图像', data_type: 'IMAGE' },
        { port_id: 'prompt', label: '运镜提示词', data_type: 'TEXT' },
      ],
      outputs: [{ port_id: 'video', label: '生成视频', data_type: 'VIDEO' }],
      default_params: { prompt: '', duration_sec: 5 },
    },
    {
      kind: 'project_export',
      category: 'group_export',
      category_label: '编组与落盘',
      label_zh: '项目落盘导出',
      icon_key: 'project-export',
      inputs: [
        { port_id: 'video', label: '视频输入', data_type: 'VIDEO' },
        { port_id: 'image', label: '图像输入', data_type: 'IMAGE' },
      ],
      outputs: [{ port_id: 'export_manifest', label: '导出回执', data_type: 'TEXT' }],
      default_params: { bucket: '05_exports' },
    },
  ],
};

function createDomHost(fetchImpl, stageRectOverride = null) {
  const storageMap = new Map();
  const localStorage = {
    getItem: (k) => (storageMap.has(String(k)) ? storageMap.get(String(k)) : null),
    setItem: (k, v) => { storageMap.set(String(k), String(v)); },
    removeItem: (k) => { storageMap.delete(String(k)); },
    clear: () => { storageMap.clear(); },
  };

  class MiniEvent {
    constructor(type, init = {}) {
      this.type = type;
      this.bubbles = init.bubbles !== false;
      this.cancelable = init.cancelable !== false;
      this.defaultPrevented = false;
      this._stopped = false;
      this._immediateStopped = false;
      this._path = [];
      this.target = null;
      this.currentTarget = null;
      Object.assign(this, init);
    }
    preventDefault() { this.defaultPrevented = true; }
    stopPropagation() { this._stopped = true; }
    stopImmediatePropagation() { this._stopped = true; this._immediateStopped = true; }
    composedPath() { return this._path.length ? [...this._path] : (this.target ? [this.target] : []); }
  }

  function attrToDatasetKey(attr) {
    return attr.slice(5).replace(/-([a-z])/g, (_, ch) => ch.toUpperCase());
  }

  function datasetKeyToAttr(key) {
    return `data-${key.replace(/[A-Z]/g, (m) => `-${m.toLowerCase()}`)}`;
  }

  class MiniElement {
    constructor(tagName, ownerDocument) {
      this.nodeType = 1;
      this.tagName = String(tagName || 'div').toUpperCase();
      this.ownerDocument = ownerDocument;
      this.parentNode = null;
      this.children = [];
      this.attributes = new Map();
      this.style = {};
      this.listeners = new Map();
      this.hidden = false;
      this.disabled = false;
      this.value = '';
      this.checked = false;
      this.type = '';
      this.id = '';
      this._textContent = '';
      this._innerHTML = '';
      this.offsetWidth = 248;
      this.offsetHeight = 176;
      const self = this;
      this.classList = {
        _set() { return new Set(String(self.attributes.get('class') || '').split(/\s+/).filter(Boolean)); },
        _save(s) { self.attributes.set('class', Array.from(s).join(' ')); },
        add(...cls) { const s = this._set(); cls.forEach((c) => c && s.add(c)); this._save(s); },
        remove(...cls) { const s = this._set(); cls.forEach((c) => s.delete(c)); this._save(s); },
        toggle(c, force) {
          const s = this._set();
          const has = s.has(c);
          const next = force === undefined ? !has : Boolean(force);
          if (next) s.add(c); else s.delete(c);
          this._save(s);
          return next;
        },
        contains(c) { return this._set().has(c); },
      };
      this.dataset = new Proxy({}, {
        get(_, prop) {
          return self.attributes.get(datasetKeyToAttr(String(prop)));
        },
        set(_, prop, val) {
          self.attributes.set(datasetKeyToAttr(String(prop)), String(val));
          return true;
        },
      });
    }
    get className() { return this.attributes.get('class') || ''; }
    set className(val) { this.attributes.set('class', String(val || '')); }
    get isConnected() {
      let cur = this;
      while (cur) {
        if (cur === this.ownerDocument.body || cur === this.ownerDocument.documentElement || cur === this.ownerDocument.head) return true;
        cur = cur.parentNode;
      }
      return false;
    }
    get textContent() {
      if (this.children.length) {
        return this.children.map((c) => c.textContent).join('') || this._textContent;
      }
      return this._textContent;
    }
    set textContent(v) {
      this.children = [];
      this._textContent = String(v ?? '');
      this._innerHTML = this._textContent;
    }
    get innerHTML() { return this._innerHTML; }
    set innerHTML(html) {
      this._innerHTML = String(html ?? '');
      this.children = [];
      parseHtmlInto(this, this._innerHTML, this.ownerDocument);
    }
    setAttribute(name, value) {
      const k = String(name).toLowerCase();
      const v = String(value ?? '');
      this.attributes.set(k, v);
      if (k === 'id') this.id = v;
      if (k === 'value') this.value = v;
      if (k === 'type') this.type = v;
      if (k === 'disabled') this.disabled = true;
      if (k === 'checked') this.checked = true;
      if (k === 'hidden') this.hidden = true;
    }
    getAttribute(name) {
      const k = String(name).toLowerCase();
      return this.attributes.has(k) ? this.attributes.get(k) : null;
    }
    appendChild(child) {
      if (child.parentNode) child.parentNode.removeChild(child);
      child.parentNode = this;
      this.children.push(child);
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
    get parentElement() {
      return this.parentNode && this.parentNode.nodeType === 1 ? this.parentNode : null;
    }
    get isConnected() {
      let cur = this;
      while (cur) {
        if (cur === this.ownerDocument?.documentElement) return true;
        cur = cur.parentNode;
      }
      return false;
    }
    hasAttribute(name) {
      return this.attributes.has(String(name || '').toLowerCase());
    }
    contains(other) {
      let cur = other;
      while (cur) {
        if (cur === this) return true;
        cur = cur.parentNode;
      }
      return false;
    }
    addEventListener(type, fn) {
      if (!this.listeners.has(type)) this.listeners.set(type, []);
      this.listeners.get(type).push(fn);
    }
    dispatchEvent(event) {
      const ev = event instanceof MiniEvent ? event : new MiniEvent(event.type || 'event', event);
      ev.target = ev.target || this;
      const path = [];
      let walker = this;
      while (walker) {
        path.push(walker);
        walker = walker.parentNode;
      }
      if (this.ownerDocument) path.push(this.ownerDocument);
      if (this.ownerDocument?._win) path.push(this.ownerDocument._win);
      ev._path = path;

      // Capture phase on window (runs before document capture, matching W3C DOM event model)
      const winCap = this.ownerDocument?._win?._captureListeners?.get(ev.type) || [];
      for (const fn of [...winCap]) {
        ev.currentTarget = this.ownerDocument._win;
        fn.call(this.ownerDocument._win, ev);
        if (ev._immediateStopped) break;
      }
      if (ev._stopped) return !ev.defaultPrevented;

      // Capture phase on document (mirrors real FloatingDismissal capture listeners)
      const docCap = this.ownerDocument?._captureListeners?.get(ev.type) || [];
      for (const fn of [...docCap]) {
        ev.currentTarget = this.ownerDocument;
        fn.call(this.ownerDocument, ev);
        if (ev._immediateStopped) break;
      }
      if (ev._stopped) return !ev.defaultPrevented;

      let cur = this;
      while (cur) {
        ev.currentTarget = cur;
        const fns = cur.listeners.get(ev.type) || [];
        for (const fn of [...fns]) {
          fn.call(cur, ev);
          if (ev._immediateStopped) break;
        }
        if (ev._stopped || !ev.bubbles) break;
        cur = cur.parentNode;
      }
      if (!ev._stopped && ev.bubbles && this.ownerDocument._win) {
        const wFns = this.ownerDocument._win._listeners.get(ev.type) || [];
        ev.currentTarget = this.ownerDocument._win;
        for (const fn of [...wFns]) {
          fn.call(this.ownerDocument._win, ev);
          if (ev._immediateStopped) break;
        }
      }
      return !ev.defaultPrevented;
    }
    focus() { this.ownerDocument.activeElement = this; }
    click() {
      if (this.disabled) return;
      this.dispatchEvent(new MiniEvent('click', { bubbles: true }));
    }
    getBoundingClientRect() {
      if (this.id === 'canvasTopologyStage' && stageRectOverride) {
        return { ...stageRectOverride };
      }
      const left = Number.parseFloat(this.style.left) || 0;
      const top = Number.parseFloat(this.style.top) || 0;
      return { left, top, width: this.offsetWidth, height: this.offsetHeight, right: left + this.offsetWidth, bottom: top + this.offsetHeight };
    }
    getClientRects() {
      return this.hidden ? [] : [this.getBoundingClientRect()];
    }
    matches(selector) {
      return selector.split(',').some((part) => matchSingleSelector(this, part.trim()));
    }
    closest(selector) {
      let cur = this;
      while (cur && cur.nodeType === 1) {
        if (cur.matches(selector)) return cur;
        cur = cur.parentNode;
      }
      return null;
    }
    querySelectorAll(selector) {
      const out = [];
      const walk = (el) => {
        for (const ch of el.children) {
          if (ch.matches(selector)) out.push(ch);
          walk(ch);
        }
      };
      walk(this);
      return out;
    }
    querySelector(selector) {
      return this.querySelectorAll(selector)[0] || null;
    }
  }

  function matchSingleSelector(el, sel) {
    if (!sel) return false;
    const parts = sel.split(/\s+/).filter(Boolean);
    const leaf = parts[parts.length - 1];
    if (!matchAtom(el, leaf)) return false;
    if (parts.length === 1) return true;
    let anc = el.parentNode;
    let idx = parts.length - 2;
    while (anc && idx >= 0) {
      if (matchAtom(anc, parts[idx])) idx -= 1;
      anc = anc.parentNode;
    }
    return idx < 0;
  }

  function matchAtom(el, atom) {
    let rem = atom;
    if (rem.includes(':not([disabled])')) {
      if (el.disabled || el.hasAttribute('disabled')) return false;
      rem = rem.replace(/:not\(\[disabled\]\)/g, '');
    }
    rem = rem.replace(/:not\([^)]*\)/g, '');
    const tagMatch = rem.match(/^([a-zA-Z0-9_-]+)/);
    if (tagMatch) {
      if (el.tagName !== tagMatch[1].toUpperCase()) return false;
      rem = rem.slice(tagMatch[1].length);
    }
    const idMatches = [...rem.matchAll(/#([a-zA-Z0-9_-]+)/g)];
    for (const m of idMatches) {
      if (el.id !== m[1]) return false;
    }
    const clsMatches = [...rem.matchAll(/\.([a-zA-Z0-9_-]+)/g)];
    for (const m of clsMatches) {
      if (!el.classList.contains(m[1])) return false;
    }
    const attrMatches = [...rem.matchAll(/\[([a-zA-Z0-9_-]+)(?:="([^"]*)")?\]/g)];
    for (const m of attrMatches) {
      const attrName = m[1].toLowerCase();
      if (!el.attributes.has(attrName)) return false;
      if (m[2] !== undefined && el.attributes.get(attrName) !== m[2]) return false;
    }
    return true;
  }

  const VOID_TAGS = new Set(['INPUT', 'IMG', 'BR', 'HR', 'PATH', 'CIRCLE', 'RECT', 'LINE']);
  function parseHtmlInto(parent, html, doc) {
    const stack = [parent];
    const tokenRe = /<(\/?)([a-zA-Z][a-zA-Z0-9-]*)([^>]*?)(\/?)>|([^<]+)/g;
    let match;
    while ((match = tokenRe.exec(html)) !== null) {
      if (match[5] !== undefined) {
        const text = match[5].replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&#39;/g, "'").replace(/&amp;/g, '&');
        if (text.trim()) {
          const cur = stack[stack.length - 1];
          cur._textContent = (cur._textContent || '') + text;
        }
        continue;
      }
      const isClose = Boolean(match[1]);
      const tag = match[2];
      const attrStr = match[3] || '';
      const selfClose = Boolean(match[4]) || VOID_TAGS.has(tag.toUpperCase());
      if (isClose) {
        if (stack.length > 1) stack.pop();
        continue;
      }
      const el = new MiniElement(tag, doc);
      const attrRe = /([a-zA-Z0-9_:-]+)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'>]+)))?/g;
      let am;
      while ((am = attrRe.exec(attrStr)) !== null) {
        const k = am[1];
        const v = am[2] ?? am[3] ?? am[4] ?? '';
        el.setAttribute(k, v);
      }
      stack[stack.length - 1].appendChild(el);
      if (!selfClose) stack.push(el);
    }
  }

  const doc = {
    _win: null,
    _captureListeners: new Map(),
    readyState: 'complete',
    activeElement: null,
    documentElement: null,
    head: null,
    body: null,
    createElement(tag) { return new MiniElement(tag, doc); },
    createElementNS(_ns, tag) { return new MiniElement(tag, doc); },
    getElementById(id) {
      return this.documentElement.querySelector(`#${id}`);
    },
    querySelector(sel) { return this.documentElement.querySelector(sel); },
    querySelectorAll(sel) { return this.documentElement.querySelectorAll(sel); },
    addEventListener(type, fn, opts) {
      const capture = opts === true || Boolean(opts && opts.capture);
      if (capture) {
        if (!this._captureListeners.has(type)) this._captureListeners.set(type, []);
        this._captureListeners.get(type).push(fn);
      } else {
        this.documentElement.addEventListener(type, fn);
      }
    },
    dispatchEvent(event) {
      const target = this.activeElement || this.body || this.documentElement;
      return target.dispatchEvent(event);
    },
  };
  doc.documentElement = new MiniElement('html', doc);
  doc.head = new MiniElement('head', doc);
  doc.body = new MiniElement('body', doc);
  doc.documentElement.appendChild(doc.head);
  doc.documentElement.appendChild(doc.body);
  doc.activeElement = doc.body;

  doc.body.innerHTML = `
    <div id="canvasWorkspaceStage">
      <span id="workspaceCanvasVersion">v1</span>
      <span id="workspaceCanvasSaveState" data-save-status="clean">已同步</span>
      <span id="workspaceCanvasZoomLabel">100%</span>
      <button id="btnOpenCanvasNodeMenu" type="button">添加节点</button>
      <button id="btnSaveCanvasTopology" type="button">保存拓扑</button>
      <button id="btnCanvasZoomReset" type="button">100%</button>
      <div id="canvasWorkspaceBanner" hidden></div>
      <div id="canvasTopologyStage">
        <div id="canvasTopologyViewport">
          <svg id="canvasTopologyWiresSvg"></svg>
          <div id="canvasTopologyNodesLayer"></div>
        </div>
        <div id="canvasMarqueeRect" hidden></div>
      </div>
    </div>
  `;

  const win = {
    document: doc,
    localStorage,
    location: { origin: 'http://127.0.0.1:2077', search: '?project_id=proj-demo' },
    URL,
    URLSearchParams,
    CustomEvent: class CustomEvent extends MiniEvent {
      constructor(type, init = {}) { super(type, init); this.detail = init.detail; }
    },
    Event: MiniEvent,
    MouseEvent: MiniEvent,
    KeyboardEvent: MiniEvent,
    Element: MiniElement,
    AbortController,
    CSS: { escape: (s) => String(s).replace(/["\\]/g, '\\$&') },
    getComputedStyle(el) {
      if (!el || el.hidden) return { display: 'none', visibility: 'hidden' };
      return {
        display: el.style?.display || 'block',
        visibility: el.style?.visibility || 'visible',
      };
    },
    requestAnimationFrame: (cb) => setTimeout(cb, 0),
    queueMicrotask,
    fetch: fetchImpl,
    setTimeout,
    clearTimeout,
    console,
    _listeners: new Map(),
    _captureListeners: new Map(),
    addEventListener(type, fn, opts) {
      const capture = opts === true || Boolean(opts && opts.capture);
      const map = capture ? this._captureListeners : this._listeners;
      if (!map.has(type)) map.set(type, []);
      map.get(type).push(fn);
    },
    removeEventListener(type, fn, opts) {
      const capture = opts === true || Boolean(opts && opts.capture);
      const map = capture ? this._captureListeners : this._listeners;
      const list = map.get(type);
      if (!list) return;
      const idx = list.indexOf(fn);
      if (idx >= 0) list.splice(idx, 1);
    },
    dispatchEvent(ev) {
      const e = ev instanceof MiniEvent ? ev : new MiniEvent(ev.type || 'event', ev);
      const list = this._listeners.get(e.type) || [];
      for (const fn of [...list]) fn.call(win, e);
      return !e.defaultPrevented;
    },
  };
  win.window = win;
  win.globalThis = win;
  doc._win = win;

  const ctx = vm.createContext(win);
  const scripts = [
    'web/js/core/floating-dismissal.js',
    'web/js/modules/canvas-gate-node.js',
    'web/js/modules/canvas-node-cards.js',
    'web/js/modules/canvas-node-menu.js',
    'web/js/modules/canvas-gestures.js',
    'web/js/modules/canvas-workspace/shared.js',
    'web/js/modules/canvas-workspace/catalog-load.js',
    'web/js/modules/canvas-workspace/wiring.js',
    'web/js/modules/canvas-workspace/port-order.js',
    'web/js/modules/canvas-workspace/persistence-jobs.js',
    'web/js/modules/canvas-workspace/render.js',
    'web/js/modules/canvas-workspace/interactions.js',
    'web/js/modules/canvas-workspace/integrations.js',
    'web/js/modules/canvas-workspace.js',
  ];
  for (const rel of scripts) {
    const code = readFileSync(path.join(ROOT, rel), 'utf-8');
    vm.runInContext(code, ctx, { filename: rel });
  }
  win.CanvasWorkspaceEngine.init();

  return { win, doc, MiniEvent, engine: win.CanvasWorkspaceEngine, gestures: win.GWCanvasGestures };
}

function makeInitialCanvas() {
  return {
    id: 'cv-qin770',
    canvas_id: 'cv-qin770',
    project_id: 'proj-demo',
    version: 3,
    viewport: { x: 0, y: 0, zoom: 1 },
    nodes: [
      {
        entity_id: 'node-prompt',
        kind: 'text_prompt',
        title: '文本提示词',
        position: { x: 80, y: 100 },
        params: { text: '赛博霓虹街头' },
      },
      {
        entity_id: 'node-ref',
        kind: 'image_asset',
        title: '参考图素材',
        position: { x: 80, y: 340 },
        params: { asset_id: 'ast-1' },
      },
      {
        entity_id: 'node-img-b',
        kind: 'image_generate',
        title: '生图节点 B',
        position: { x: 420, y: 160 },
        params: { prompt: '旧生图节点' },
      },
      {
        entity_id: 'node-export',
        kind: 'project_export',
        title: '项目导出',
        position: { x: 780, y: 160 },
        params: { bucket: '05_exports' },
      },
      {
        entity_id: 'node-img-a',
        kind: 'image_generate',
        title: '同类型节点 A',
        position: { x: 420, y: 420 },
        params: { prompt: '新生图节点' },
      },
    ],
    connections: [
      {
        connection_id: 'conn-prompt-b',
        from_node: 'node-prompt',
        from_port: 'text',
        to_node: 'node-img-b',
        to_port: 'prompt',
        data_type: 'TEXT',
      },
      {
        connection_id: 'conn-ref-b',
        from_node: 'node-ref',
        from_port: 'image',
        to_node: 'node-img-b',
        to_port: 'reference_image',
        data_type: 'IMAGE',
      },
      {
        connection_id: 'conn-b-export',
        from_node: 'node-img-b',
        from_port: 'image',
        to_node: 'node-export',
        to_port: 'image',
        data_type: 'IMAGE',
      },
    ],
  };
}

function createCanvasServerMock(initialCanvas, options = {}) {
  let stored = JSON.parse(JSON.stringify(initialCanvas));
  const patchCalls = [];

  async function fetchImpl(url, init = {}) {
    const u = String(url);
    const method = String(init.method || 'GET').toUpperCase();
    if (u.includes('/api/canvases/node-catalog')) {
      return { ok: true, status: 200, json: async () => CATALOG_FIXTURE };
    }
    if (u.includes('/api/asset-registry/assets')) {
      return { ok: true, status: 200, json: async () => ({ assets: [] }) };
    }
    if (u.includes('/api/canvases/cv-qin770') && method === 'GET') {
      return { ok: true, status: 200, json: async () => JSON.parse(JSON.stringify(stored)) };
    }
    if (u.includes('/api/canvases/cv-qin770') && method === 'PATCH') {
      const body = JSON.parse(init.body || '{}');
      patchCalls.push(body);
      if (options.delayMs) {
        await new Promise((r) => setTimeout(r, options.delayMs));
      }
      if (typeof options.onPatch === 'function') {
        const custom = await options.onPatch(body, stored);
        if (custom) return custom;
      }
      if (body.expected_version !== stored.version) {
        return {
          ok: false,
          status: 409,
          json: async () => ({ detail: { code: 'CANVAS_VERSION_CONFLICT', message: '版本冲突 (409)' } }),
        };
      }
      stored = {
        ...stored,
        version: stored.version + 1,
        viewport: body.viewport || stored.viewport,
        nodes: body.nodes,
        connections: body.connections,
      };
      return { ok: true, status: 200, json: async () => ({ canvas: { version: stored.version }, version: stored.version }) };
    }
    return { ok: false, status: 404, json: async () => ({ detail: { message: 'Not Found' } }) };
  }

  return {
    fetchImpl,
    patchCalls,
    getStored: () => JSON.parse(JSON.stringify(stored)),
  };
}

test('纯几何算法：金色轨迹斜切方向判定、矩形相交与贝塞尔曲线相交', () => {
  const server = createCanvasServerMock(makeInitialCanvas());
  const { gestures } = createDomHost(server.fetchImpl);

  assert.equal(gestures.GOLD_TRAIL_COLOR, '#dfc384');

  // 左上向右下斜切应判定为有效；反向右下向左上或原地点击应判定为无效
  assert.equal(gestures.isDiagonalSlashTopLeftToBottomRight([{ x: 10, y: 10 }, { x: 120, y: 90 }]), true);
  assert.equal(gestures.isDiagonalSlashTopLeftToBottomRight([{ x: 120, y: 90 }, { x: 10, y: 10 }]), false);
  assert.equal(gestures.isDiagonalSlashTopLeftToBottomRight([{ x: 10, y: 10 }, { x: 12, y: 12 }]), false);

  // 折线与节点矩形相交
  const rect = { x: 100, y: 100, width: 248, height: 176 };
  assert.equal(gestures.polylineIntersectsRect([{ x: 60, y: 60 }, { x: 380, y: 300 }], rect), true);
  assert.equal(gestures.polylineIntersectsRect([{ x: 10, y: 10 }, { x: 80, y: 80 }], rect), false);

  // 贝塞尔采样与折线相交
  const bezier = gestures.sampleCubicBezier({ x: 100, y: 100 }, { x: 220, y: 100 }, { x: 280, y: 200 }, { x: 400, y: 200 });
  assert.equal(bezier.length, 25);
  assert.equal(gestures.polylineIntersectsBezier([{ x: 250, y: 50 }, { x: 250, y: 260 }], bezier), true);
  assert.equal(gestures.polylineIntersectsBezier([{ x: 250, y: 10 }, { x: 300, y: 40 }], bezier), false);
});

test('AC1：Ctrl+鼠标左键金色轨迹斜切批量删节点与关联端口、缩放平移对齐、CAS 落盘与冷读一致', async () => {
  const server = createCanvasServerMock(makeInitialCanvas());
  // 模拟不同视口宽度偏移与画布缩放/平移（724/900/1440/1920 视口偏移均通过 clientToWorld 精确换算）
  const stageRect = { left: 140, top: 80, width: 900, height: 640, right: 1040, bottom: 720 };
  const { win, doc, MiniEvent, engine } = createDomHost(server.fetchImpl, stageRect);
  await engine.loadAndRenderCanvas('cv-qin770', { project_id: 'proj-demo' });

  // 设置非 1.0 缩放与非零平移，验证金色轨迹 SVG 坐标与光标精准重合
  engine.zoom = 0.75;
  engine.panX = 60;
  engine.panY = -20;
  engine.applyViewportTransform();

  const worldToClient = (wx, wy) => ({
    clientX: stageRect.left + engine.panX + wx * engine.zoom,
    clientY: stageRect.top + engine.panY + wy * engine.zoom,
  });

  // 从 node-prompt (80,100) 左上角斜切穿过 node-prompt 与 node-img-b (420,160)
  const pStart = worldToClient(60, 80);
  const pMid = worldToClient(220, 170);
  const pEnd = worldToClient(560, 260);

  const stageEl = doc.getElementById('canvasTopologyStage');
  stageEl.dispatchEvent(new MiniEvent('mousedown', { button: 0, ctrlKey: true, ...pStart }));
  win.dispatchEvent(new MiniEvent('mousemove', { button: 0, ctrlKey: true, ...pMid }));
  win.dispatchEvent(new MiniEvent('mousemove', { button: 0, ctrlKey: true, ...pEnd }));

  // 拖动过程中应实时渲染金色轨迹 SVG（#dfc384）并高亮命中节点
  const trailSvg = doc.getElementById('canvasGestureTrailSvg');
  assert.ok(trailSvg, '金色轨迹 SVG 图层应存在');
  assert.equal(trailSvg.getAttribute('data-gesture-mode'), 'delete-nodes');
  assert.match(trailSvg.innerHTML, /#dfc384/i);
  assert.match(trailSvg.innerHTML, /M 60\.0 80\.0/);

  const promptEl = doc.querySelector('[data-node-id="node-prompt"]');
  const imgBEl = doc.querySelector('[data-node-id="node-img-b"]');
  const refEl = doc.querySelector('[data-node-id="node-ref"]');
  assert.equal(promptEl.classList.contains('is-slash-delete-target'), true);
  assert.equal(imgBEl.classList.contains('is-slash-delete-target'), true);
  assert.equal(refEl.classList.contains('is-slash-delete-target'), false);

  // 松手提交批量删除与 CAS 落盘
  win.dispatchEvent(new MiniEvent('mouseup', { button: 0, ctrlKey: true, ...pEnd }));
  await new Promise((r) => setTimeout(r, 20));

  assert.equal(trailSvg.innerHTML, '', '松手后金色轨迹应清空');
  assert.equal(engine.nodes.some((n) => n.entity_id === 'node-prompt'), false);
  assert.equal(engine.nodes.some((n) => n.entity_id === 'node-img-b'), false);
  assert.equal(engine.nodes.some((n) => n.entity_id === 'node-ref'), true);
  assert.equal(engine.connections.length, 0, '关联端口连线应一并清除');
  assert.equal(server.patchCalls.length, 1);
  assert.equal(server.patchCalls[0].expected_version, 3);
  assert.equal(engine.currentCanvasMeta.version, 4);

  // 冷读一致性验证：重新加载画布后节点与连线与落盘一致
  await engine.loadAndRenderCanvas('cv-qin770', { project_id: 'proj-demo' });
  assert.equal(engine.nodes.length, 3);
  assert.equal(engine.connections.length, 0);
  assert.equal(doc.getElementById('canvasTopologyWiresSvg').querySelectorAll('.wire-group').length, 0);
});

test('AC2：Ctrl+鼠标右键金色轨迹划断连线、拦截右键菜单、精准断开与无残留 SVG 路径', async () => {
  const server = createCanvasServerMock(makeInitialCanvas());
  const { win, doc, MiniEvent, engine } = createDomHost(server.fetchImpl);
  await engine.loadAndRenderCanvas('cv-qin770', { project_id: 'proj-demo' });

  const stageEl = doc.getElementById('canvasTopologyStage');
  // 仅划过 conn-prompt-b（y ≈ 144..204, x ≈ 328..420）与 conn-ref-b（y ≈ 384..226, x ≈ 328..420），不划过 conn-b-export（x ≈ 668..780）
  stageEl.dispatchEvent(new MiniEvent('mousedown', { button: 2, ctrlKey: true, clientX: 375, clientY: 110 }));
  win.dispatchEvent(new MiniEvent('mousemove', { button: 2, ctrlKey: true, clientX: 375, clientY: 360 }));

  const trailSvg = doc.getElementById('canvasGestureTrailSvg');
  assert.equal(trailSvg.getAttribute('data-gesture-mode'), 'cut-wires');
  assert.match(trailSvg.innerHTML, /#dfc384/i);

  const hitWires = doc.getElementById('canvasTopologyWiresSvg').querySelectorAll('.wire-group.is-slash-cut-target');
  assert.equal(hitWires.length, 2, '应高亮 2 条相交连线');

  // 模拟松手及伴随的 contextmenu 事件，必须拦截浏览器菜单且不弹节点创建弹窗
  win.dispatchEvent(new MiniEvent('mouseup', { button: 2, ctrlKey: true, clientX: 375, clientY: 360 }));
  const ctxEv = new MiniEvent('contextmenu', { ctrlKey: true, clientX: 375, clientY: 360 });
  stageEl.dispatchEvent(ctxEv);
  assert.equal(ctxEv.defaultPrevented, true, 'Ctrl+右键划断必须拦截默认右键菜单');
  assert.equal(win.GWCanvasNodeMenu.isOpen(), false, '不得误弹节点创建菜单');

  await new Promise((r) => setTimeout(r, 20));
  assert.equal(engine.connections.length, 1);
  assert.equal(engine.connections[0].connection_id, 'conn-b-export');
  assert.equal(server.patchCalls.length, 1);
  assert.equal(server.patchCalls[0].expected_version, 3);
  // 写后刷新：SVG 中只剩 1 条连线，无残留孤立路径
  assert.equal(doc.getElementById('canvasTopologyWiresSvg').querySelectorAll('.wire-group').length, 1);
});

test('AC3：拖放同类型及跨类型兼容端口节点替换自动重连，以及取消回弹原位', async () => {
  const initial = makeInitialCanvas();
  // 追加一个跨类型但端口兼容的 workflow_tool 节点
  initial.nodes.push({
    entity_id: 'node-wf-compat',
    kind: 'workflow_tool',
    title: '兼容工作流节点',
    position: { x: 420, y: 660 },
    params: { workflow_id: 'wf-99' },
  });
  const server = createCanvasServerMock(initial);
  const { win, doc, MiniEvent, engine } = createDomHost(server.fetchImpl);
  await engine.loadAndRenderCanvas('cv-qin770', { project_id: 'proj-demo' });

  // 1) 将同类型节点 node-img-a (420,420) 拖动悬停到已连线节点 node-img-b (420,160) 上
  const nodeAEl = doc.querySelector('[data-node-id="node-img-a"]');
  nodeAEl.dispatchEvent(new MiniEvent('mousedown', { button: 0, clientX: 460, clientY: 460 }));
  win.dispatchEvent(new MiniEvent('mousemove', { button: 0, clientX: 460, clientY: 200 }));

  const nodeBEl = doc.querySelector('[data-node-id="node-img-b"]');
  assert.equal(nodeBEl.classList.contains('is-replace-drop-target'), true, '悬停兼容目标时应高亮替换提示');
  assert.ok(nodeBEl.querySelector('.gw-canvas-replace-badge'), '应显示替换提示徽标');

  // 松手后弹出自定义黑金确认框
  win.dispatchEvent(new MiniEvent('mouseup', { button: 0, clientX: 460, clientY: 200 }));
  const dialog = doc.querySelector('[data-gesture-dialog="replace-node"]');
  assert.ok(dialog, '松手后应弹出替换确认框');

  // 2) 点击「取消」：节点 A 回弹原位 (420, 420)，不改拓扑也不发 PATCH
  dialog.querySelector('[data-replace-action="cancel"]').click();
  assert.equal(doc.querySelector('[data-gesture-dialog="replace-node"]'), null);
  const nodeAAfterCancel = engine.nodes.find((n) => n.entity_id === 'node-img-a');
  assert.deepEqual({ x: nodeAAfterCancel.position.x, y: nodeAAfterCancel.position.y }, { x: 420, y: 420 });
  assert.equal(engine.nodes.some((n) => n.entity_id === 'node-img-b'), true);
  assert.equal(server.patchCalls.length, 0);

  // 3) 将跨类型兼容端口节点 node-wf-compat (420,660) 拖到 node-img-b (420,160) 上并点「确认替换并重连」
  const wfEl = doc.querySelector('[data-node-id="node-wf-compat"]');
  wfEl.dispatchEvent(new MiniEvent('mousedown', { button: 0, clientX: 460, clientY: 700 }));
  win.dispatchEvent(new MiniEvent('mousemove', { button: 0, clientX: 460, clientY: 200 }));
  win.dispatchEvent(new MiniEvent('mouseup', { button: 0, clientX: 460, clientY: 200 }));

  const dialog2 = doc.querySelector('[data-gesture-dialog="replace-node"]');
  assert.ok(dialog2);
  dialog2.querySelector('[data-replace-action="confirm"]').click();
  await new Promise((r) => setTimeout(r, 25));

  assert.equal(engine.nodes.some((n) => n.entity_id === 'node-img-b'), false, '目标节点 B 应被替换移除');
  const replacedWf = engine.nodes.find((n) => n.entity_id === 'node-wf-compat');
  assert.ok(replacedWf);
  assert.deepEqual({ x: replacedWf.position.x, y: replacedWf.position.y }, { x: 420, y: 160 }, '新节点应原地落位到 B 的坐标');

  // 验证全部入边（prompt:TEXT, image:IMAGE）与出边（image:IMAGE）按类型精准迁移到 workflow_tool 端口
  const inPrompt = engine.connections.find((c) => (c.from_node || c.from) === 'node-prompt');
  const inRef = engine.connections.find((c) => (c.from_node || c.from) === 'node-ref');
  const outExport = engine.connections.find((c) => (c.to_node || c.to) === 'node-export');
  assert.equal(inPrompt.to_node, 'node-wf-compat');
  assert.equal(inPrompt.to_port, 'prompt');
  assert.equal(inRef.to_node, 'node-wf-compat');
  assert.equal(inRef.to_port, 'image');
  assert.equal(outExport.from_node, 'node-wf-compat');
  assert.equal(outExport.from_port, 'image');
  assert.equal(server.patchCalls.length, 1);
  assert.equal(doc.getElementById('canvasTopologyWiresSvg').querySelectorAll('.wire-group').length, 3);
});

test('风险项：Ctrl 松开 / Esc 撤销轨迹不改拓扑；慢保存（300ms）防重入；409 冲突自动回滚；双主题样式注入', async () => {
  // (1) 拖动途中松开 Ctrl 或按 Esc：完整撤销轨迹且不改拓扑
  const server1 = createCanvasServerMock(makeInitialCanvas());
  const { win, doc, MiniEvent, engine } = createDomHost(server1.fetchImpl);
  await engine.loadAndRenderCanvas('cv-qin770', { project_id: 'proj-demo' });

  // 双主题样式验证（dark & light）
  const styleEl = doc.getElementById('gw-canvas-gestures-style');
  assert.ok(styleEl, '应注入手势样式表');
  assert.match(styleEl.textContent, /\[data-theme="light"\]/);
  assert.match(styleEl.textContent, /#dfc384/i);

  const stageEl = doc.getElementById('canvasTopologyStage');
  stageEl.dispatchEvent(new MiniEvent('mousedown', { button: 0, ctrlKey: true, clientX: 60, clientY: 80 }));
  win.dispatchEvent(new MiniEvent('mousemove', { button: 0, ctrlKey: true, clientX: 280, clientY: 220 }));
  // 松开 Ctrl 键撤销
  win.dispatchEvent(new MiniEvent('keyup', { key: 'Control' }));
  win.dispatchEvent(new MiniEvent('mouseup', { button: 0, ctrlKey: false, clientX: 280, clientY: 220 }));
  assert.equal(engine.nodes.length, 5, '松开 Ctrl 撤销后不得删除节点');
  assert.equal(doc.getElementById('canvasGestureTrailSvg').innerHTML, '');

  // 按 Esc 撤销 Ctrl+右键断线
  stageEl.dispatchEvent(new MiniEvent('mousedown', { button: 2, ctrlKey: true, clientX: 375, clientY: 110 }));
  win.dispatchEvent(new MiniEvent('mousemove', { button: 2, ctrlKey: true, clientX: 375, clientY: 360 }));
  win.dispatchEvent(new MiniEvent('keydown', { key: 'Escape' }));
  win.dispatchEvent(new MiniEvent('mouseup', { button: 2, ctrlKey: true, clientX: 375, clientY: 360 }));
  assert.equal(engine.connections.length, 3, '按 Esc 撤销后不得断开连线');

  // (2) 慢保存（300ms）：替换弹窗提交期间禁用按钮防重入
  const serverSlow = createCanvasServerMock(makeInitialCanvas(), { delayMs: 300 });
  const hostSlow = createDomHost(serverSlow.fetchImpl);
  await hostSlow.engine.loadAndRenderCanvas('cv-qin770', { project_id: 'proj-demo' });
  const aSlowEl = hostSlow.doc.querySelector('[data-node-id="node-img-a"]');
  aSlowEl.dispatchEvent(new hostSlow.MiniEvent('mousedown', { button: 0, clientX: 460, clientY: 460 }));
  hostSlow.win.dispatchEvent(new hostSlow.MiniEvent('mousemove', { button: 0, clientX: 460, clientY: 200 }));
  hostSlow.win.dispatchEvent(new hostSlow.MiniEvent('mouseup', { button: 0, clientX: 460, clientY: 200 }));

  const slowDialog = hostSlow.doc.querySelector('[data-gesture-dialog="replace-node"]');
  const confirmBtn = slowDialog.querySelector('[data-replace-action="confirm"]');
  const cancelBtn = slowDialog.querySelector('[data-replace-action="cancel"]');
  confirmBtn.click();
  // 立即检查禁用态并二次点击，验证防重入
  assert.equal(confirmBtn.disabled, true);
  assert.equal(cancelBtn.disabled, true);
  assert.equal(confirmBtn.getAttribute('aria-busy'), 'true');
  confirmBtn.click();
  await new Promise((r) => setTimeout(r, 360));
  assert.equal(serverSlow.patchCalls.length, 1, '慢保存期间连点确认不得重复发送 PATCH');

  // (3) 409 版本冲突回滚（斜切删节点 & 替换节点）
  const server409 = createCanvasServerMock(makeInitialCanvas(), {
    onPatch: async () => ({
      ok: false,
      status: 409,
      json: async () => ({ detail: { code: 'CANVAS_VERSION_CONFLICT', message: '检测到画布版本冲突 (409)' } }),
    }),
  });
  const host409 = createDomHost(server409.fetchImpl);
  await host409.engine.loadAndRenderCanvas('cv-qin770', { project_id: 'proj-demo' });

  const stage409 = host409.doc.getElementById('canvasTopologyStage');
  stage409.dispatchEvent(new host409.MiniEvent('mousedown', { button: 0, ctrlKey: true, clientX: 60, clientY: 80 }));
  host409.win.dispatchEvent(new host409.MiniEvent('mousemove', { button: 0, ctrlKey: true, clientX: 340, clientY: 290 }));
  host409.win.dispatchEvent(new host409.MiniEvent('mouseup', { button: 0, ctrlKey: true, clientX: 340, clientY: 290 }));
  await new Promise((r) => setTimeout(r, 25));

  assert.equal(host409.engine.nodes.length, 5, '409 冲突后应完整回滚本地节点');
  assert.equal(host409.engine.connections.length, 3, '409 冲突后应完整回滚本地连线');
  assert.equal(host409.engine.statusBanner?.kind, 'conflict');
  assert.match(host409.engine.statusBanner?.message || '', /已回滚本地拓扑/);
});

test('P1-2 回归：斜切删除 / 划断连线 / 替换确认保存在途（300ms 延迟）切换画布，旧画布回滚不得覆盖新画布拓扑', async () => {
  const newCanvasPayload = {
    id: 'cv-new-target',
    canvas_id: 'cv-new-target',
    project_id: 'proj-demo',
    version: 1,
    viewport: { x: 0, y: 0, zoom: 1 },
    nodes: [
      {
        entity_id: 'new-node',
        kind: 'text_prompt',
        title: '新画布唯一节点',
        position: { x: 100, y: 100 },
        params: { text: 'new canvas' },
      },
    ],
    connections: [],
  };

  function createSwitchableFetch(delayMs) {
    const oldServer = createCanvasServerMock(makeInitialCanvas(), { delayMs });
    return async function fetchImpl(url, init = {}) {
      const u = String(url);
      if (u.includes('/api/canvases/cv-new-target')) {
        return { ok: true, status: 200, json: async () => JSON.parse(JSON.stringify(newCanvasPayload)) };
      }
      return oldServer.fetchImpl(url, init);
    };
  }

  // (1) 斜切删除保存在途切画布
  {
    const { win, doc, MiniEvent, engine } = createDomHost(createSwitchableFetch(300));
    await engine.loadAndRenderCanvas('cv-qin770', { project_id: 'proj-demo' });

    const stageEl = doc.getElementById('canvasTopologyStage');
    stageEl.dispatchEvent(new MiniEvent('mousedown', { button: 0, ctrlKey: true, clientX: 60, clientY: 80 }));
    win.dispatchEvent(new MiniEvent('mousemove', { button: 0, ctrlKey: true, clientX: 340, clientY: 290 }));
    win.dispatchEvent(new MiniEvent('mouseup', { button: 0, ctrlKey: true, clientX: 340, clientY: 290 }));

    // 旧画布 PATCH 仍在 300ms 在途时立即切换到新画布
    await engine.loadAndRenderCanvas('cv-new-target', { project_id: 'proj-demo' });
    assert.deepEqual(engine.nodes.map((n) => n.entity_id), ['new-node']);

    // 等待旧画布延迟请求落回，验证新画布拓扑与提示条未被旧快照污染
    await new Promise((r) => setTimeout(r, 360));
    assert.equal(engine.currentCanvasId, 'cv-new-target');
    assert.deepEqual(engine.nodes.map((n) => n.entity_id), ['new-node']);
    assert.equal(engine.connections.length, 0);
    assert.equal(engine.statusBanner, null);
  }

  // (2) Ctrl+右键划断连线保存在途切画布
  {
    const { win, doc, MiniEvent, engine } = createDomHost(createSwitchableFetch(300));
    await engine.loadAndRenderCanvas('cv-qin770', { project_id: 'proj-demo' });

    const stageEl = doc.getElementById('canvasTopologyStage');
    stageEl.dispatchEvent(new MiniEvent('mousedown', { button: 2, ctrlKey: true, clientX: 375, clientY: 110 }));
    win.dispatchEvent(new MiniEvent('mousemove', { button: 2, ctrlKey: true, clientX: 375, clientY: 360 }));
    win.dispatchEvent(new MiniEvent('mouseup', { button: 2, ctrlKey: true, clientX: 375, clientY: 360 }));

    await engine.loadAndRenderCanvas('cv-new-target', { project_id: 'proj-demo' });
    await new Promise((r) => setTimeout(r, 360));
    assert.equal(engine.currentCanvasId, 'cv-new-target');
    assert.deepEqual(engine.nodes.map((n) => n.entity_id), ['new-node']);
    assert.equal(engine.connections.length, 0);
  }

  // (3) 替换确认保存在途切画布
  {
    const { win, doc, MiniEvent, engine } = createDomHost(createSwitchableFetch(300));
    await engine.loadAndRenderCanvas('cv-qin770', { project_id: 'proj-demo' });

    const nodeAEl = doc.querySelector('[data-node-id="node-img-a"]');
    nodeAEl.dispatchEvent(new MiniEvent('mousedown', { button: 0, clientX: 460, clientY: 460 }));
    win.dispatchEvent(new MiniEvent('mousemove', { button: 0, clientX: 460, clientY: 200 }));
    win.dispatchEvent(new MiniEvent('mouseup', { button: 0, clientX: 460, clientY: 200 }));

    const dialog = doc.querySelector('[data-gesture-dialog="replace-node"]');
    assert.ok(dialog);
    dialog.querySelector('[data-replace-action="confirm"]').click();

    // 提交在途切换画布：旧确认弹窗应同步关闭，且 300ms 后旧回包不得覆盖新画布
    await engine.loadAndRenderCanvas('cv-new-target', { project_id: 'proj-demo' });
    assert.equal(doc.querySelector('[data-gesture-dialog="replace-node"]'), null);
    await new Promise((r) => setTimeout(r, 360));
    assert.equal(engine.currentCanvasId, 'cv-new-target');
    assert.deepEqual(engine.nodes.map((n) => n.entity_id), ['new-node']);
    assert.equal(engine.connections.length, 0);
    assert.equal(engine.statusBanner, null);
  }
});

test('QA B1/B2/N1 回归：FloatingDismissal 全局捕获下替换弹窗确认/取消/Esc/遮罩/保存中守卫、light 断线高亮对比度、saveInFlight 友好提示', async () => {
  // (1) B2：light 主题下断线高亮连线必须具备深琥珀金高对比度覆盖（>= 4.0:1 对 light 舞台背景 #eae8e2）
  {
    const server = createCanvasServerMock(makeInitialCanvas());
    const { doc, engine } = createDomHost(server.fetchImpl);
    await engine.loadAndRenderCanvas('cv-qin770', { project_id: 'proj-demo' });
    const styleEl = doc.getElementById('gw-canvas-gestures-style');
    assert.ok(styleEl);
    assert.match(
      styleEl.textContent,
      /\[data-theme="light"\]\s+\.wire-group\.is-slash-cut-target\s+\.canvas-topology-wire-base\s*\{[^}]*stroke:\s*#b45309\s*!important;/i,
      'light 主题下断线高亮连线应覆盖为高对比度深琥珀金 #b45309'
    );
  }

  // (2) B1：真实加载 web/js/core/floating-dismissal.js 后，弹窗点击「取消」/ 按 Esc / 点遮罩均可关闭并回弹原位
  {
    const server = createCanvasServerMock(makeInitialCanvas());
    const { win, doc, MiniEvent, engine } = createDomHost(server.fetchImpl);
    assert.ok(win.FloatingDismissal, '应真实加载全局 FloatingDismissal');
    await engine.loadAndRenderCanvas('cv-qin770', { project_id: 'proj-demo' });

    const openDialogByDrag = () => {
      const nodeAEl = doc.querySelector('[data-node-id="node-img-a"]');
      nodeAEl.dispatchEvent(new MiniEvent('mousedown', { button: 0, clientX: 460, clientY: 460 }));
      win.dispatchEvent(new MiniEvent('mousemove', { button: 0, clientX: 460, clientY: 200 }));
      win.dispatchEvent(new MiniEvent('mouseup', { button: 0, clientX: 460, clientY: 200 }));
      const dlg = doc.querySelector('[data-gesture-dialog="replace-node"]');
      assert.ok(dlg, '拖放悬停松手后应弹出替换确认弹窗');
      assert.equal(dlg.getAttribute('data-floating-surface'), 'gw-canvas-replace-dialog');
      assert.ok(dlg.querySelector('[role="dialog"][data-floating-content="true"]'));
      return dlg;
    };

    // 2a) 点击「取消」按钮（经 document 捕获阶段 FloatingDismissal 校验与 close 回调）
    const dlgCancel = openDialogByDrag();
    dlgCancel.querySelector('[data-replace-action="cancel"]').click();
    assert.equal(doc.querySelector('[data-gesture-dialog="replace-node"]'), null, '点取消后弹窗 DOM 应移除');
    assert.equal(engine.gestures.replaceDialogState, null);
    const aAfterCancel = engine.nodes.find((n) => n.entity_id === 'node-img-a');
    assert.deepEqual({ x: aAfterCancel.position.x, y: aAfterCancel.position.y }, { x: 420, y: 420 }, '点取消后 A 应回弹原位');
    assert.equal(server.patchCalls.length, 0);

    // 2b) 按 Escape 键（经 document 捕获阶段 FloatingDismissal.handleKeydown）
    openDialogByDrag();
    doc.dispatchEvent(new MiniEvent('keydown', { key: 'Escape' }));
    assert.equal(doc.querySelector('[data-gesture-dialog="replace-node"]'), null, '按 Esc 后弹窗 DOM 应移除');
    assert.equal(engine.gestures.replaceDialogState, null);
    const aAfterEsc = engine.nodes.find((n) => n.entity_id === 'node-img-a');
    assert.deepEqual({ x: aAfterEsc.position.x, y: aAfterEsc.position.y }, { x: 420, y: 420 }, '按 Esc 后 A 应回弹原位');
    assert.equal(server.patchCalls.length, 0);

    // 2c) 点击遮罩空白处（经 document 捕获阶段 outside-dismiss）
    const dlgBackdrop = openDialogByDrag();
    dlgBackdrop.click();
    assert.equal(doc.querySelector('[data-gesture-dialog="replace-node"]'), null, '点遮罩空白处弹窗应关闭');
    assert.equal(engine.gestures.replaceDialogState, null);
    const aAfterBackdrop = engine.nodes.find((n) => n.entity_id === 'node-img-a');
    assert.deepEqual({ x: aAfterBackdrop.position.x, y: aAfterBackdrop.position.y }, { x: 420, y: 420 }, '点遮罩后 A 应回弹原位');
    assert.equal(server.patchCalls.length, 0);
  }

  // (3) B1 慢保存提交中：点击「确认替换并重连」不被 FloatingDismissal 吞掉，且 submitting 期间 Esc/点遮罩不得提前关窗
  {
    const serverSlow = createCanvasServerMock(makeInitialCanvas(), { delayMs: 120 });
    const { win, doc, MiniEvent, engine } = createDomHost(serverSlow.fetchImpl);
    await engine.loadAndRenderCanvas('cv-qin770', { project_id: 'proj-demo' });

    const nodeAEl = doc.querySelector('[data-node-id="node-img-a"]');
    nodeAEl.dispatchEvent(new MiniEvent('mousedown', { button: 0, clientX: 460, clientY: 460 }));
    win.dispatchEvent(new MiniEvent('mousemove', { button: 0, clientX: 460, clientY: 200 }));
    win.dispatchEvent(new MiniEvent('mouseup', { button: 0, clientX: 460, clientY: 200 }));

    const dlg = doc.querySelector('[data-gesture-dialog="replace-node"]');
    const confirmBtn = dlg.querySelector('[data-replace-action="confirm"]');
    confirmBtn.click();
    assert.equal(engine.gestures.replaceDialogState?.submitting, true, '点击确认后应进入 submitting 态');

    // 提交在途按 Esc 和点遮罩均不得关闭弹窗
    doc.dispatchEvent(new MiniEvent('keydown', { key: 'Escape' }));
    dlg.click();
    assert.ok(doc.querySelector('[data-gesture-dialog="replace-node"]'), '提交在途期间 Esc/点遮罩不得提前关闭弹窗');

    await new Promise((r) => setTimeout(r, 180));
    assert.equal(doc.querySelector('[data-gesture-dialog="replace-node"]'), null, 'PATCH 完成后弹窗应关闭');
    assert.equal(engine.nodes.some((n) => n.entity_id === 'node-img-b'), false, '目标节点 B 应被原地替换');
    assert.equal(serverSlow.patchCalls.length, 1);
  }

  // (4) N1：慢保存仍在途时再次斜切被 saveInFlight 拦截，应显示友好提示而非红色“保存失败”
  {
    const serverSlow = createCanvasServerMock(makeInitialCanvas(), { delayMs: 150 });
    const { win, doc, MiniEvent, engine } = createDomHost(serverSlow.fetchImpl);
    await engine.loadAndRenderCanvas('cv-qin770', { project_id: 'proj-demo' });

    const stageEl = doc.getElementById('canvasTopologyStage');
    // 第一刀：斜切 node-prompt，启动 150ms 在途 PATCH
    stageEl.dispatchEvent(new MiniEvent('mousedown', { button: 0, ctrlKey: true, clientX: 60, clientY: 80 }));
    win.dispatchEvent(new MiniEvent('mousemove', { button: 0, ctrlKey: true, clientX: 340, clientY: 290 }));
    win.dispatchEvent(new MiniEvent('mouseup', { button: 0, ctrlKey: true, clientX: 340, clientY: 290 }));

    // 立即第二刀：斜切 node-ref，触发 saveInFlight 拦截
    stageEl.dispatchEvent(new MiniEvent('mousedown', { button: 0, ctrlKey: true, clientX: 60, clientY: 320 }));
    win.dispatchEvent(new MiniEvent('mousemove', { button: 0, ctrlKey: true, clientX: 340, clientY: 530 }));
    win.dispatchEvent(new MiniEvent('mouseup', { button: 0, ctrlKey: true, clientX: 340, clientY: 530 }));
    await new Promise((r) => setTimeout(r, 15));

    assert.equal(engine.statusBanner?.kind, 'info', 'saveInFlight 拦截应使用 info 提示而非 error');
    assert.match(engine.statusBanner?.message || '', /当前有拓扑正在保存/);
    await new Promise((r) => setTimeout(r, 180));
    assert.equal(serverSlow.patchCalls.length, 1);
  }

  // (5) QA R1 回归：真实拖拽松手（mouseup）后浏览器紧随派发同次释放的外部 click（落点在拖拽节点/舞台），
  //     确认弹窗必须保持打开、不被 FloatingDismissal 误关，随后点「确认替换并重连」可正常完成替换落盘
  {
    const server = createCanvasServerMock(makeInitialCanvas());
    const { win, doc, MiniEvent, engine } = createDomHost(server.fetchImpl);
    await engine.loadAndRenderCanvas('cv-qin770', { project_id: 'proj-demo' });

    const stageEl = doc.getElementById('canvasTopologyStage');
    const nodeAEl = doc.querySelector('[data-node-id="node-img-a"]');
    nodeAEl.dispatchEvent(new MiniEvent('mousedown', { button: 0, clientX: 460, clientY: 460 }));
    win.dispatchEvent(new MiniEvent('mousemove', { button: 0, clientX: 460, clientY: 200 }));
    win.dispatchEvent(new MiniEvent('mouseup', { button: 0, clientX: 460, clientY: 200 }));

    // 模拟真实 Chromium 在 mouseup 后约 9ms 派发的同次拖拽释放 click（target 为 stageEl，位于弹窗外部）
    const trailingClick = new MiniEvent('click', { bubbles: true, clientX: 460, clientY: 200 });
    stageEl.dispatchEvent(trailingClick);
    assert.equal(trailingClick.defaultPrevented, true, '拖拽释放产生的外部 click 应被窗口捕获守卫拦截');

    const dlg = doc.querySelector('[data-gesture-dialog="replace-node"]');
    assert.ok(dlg, '拖拽释放 click 后替换确认弹窗必须保持打开');
    assert.ok(engine.gestures.replaceDialogState, 'replaceDialogState 必须保持存在');

    // 随后真实点击「确认替换并重连」应完成原地替换、重连与 CAS 落盘
    dlg.querySelector('[data-replace-action="confirm"]').click();
    await new Promise((r) => setTimeout(r, 25));
    assert.equal(doc.querySelector('[data-gesture-dialog="replace-node"]'), null);
    assert.equal(engine.nodes.some((n) => n.entity_id === 'node-img-b'), false);
    const movedA = engine.nodes.find((n) => n.entity_id === 'node-img-a');
    assert.deepEqual({ x: movedA.position.x, y: movedA.position.y }, { x: 420, y: 160 });
    assert.equal(server.patchCalls.length, 1);
  }
});
