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
 * QIN-765：全站统一上下文总线（WorkbenchContextProvider）与左上角能量球 / F1 全局智能体抽屉。
 *
 * 按 GW-DoD-v1 §4.2，本测试真实加载产品脚本（context-provider.js、global-agent-drawer.js、
 * workbench-shell.js、floating-dismissal.js、omnibar.js 与主页面控制器），由最小 DOM 宿主提供
 * 捕获/冒泡事件、焦点、sessionStorage 与脚本加载；不 mock 被测编排器，也不做源码文本匹配断言。
 */
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath, pathToFileURL } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const SCRIPT = {
  contextProvider: path.join(ROOT, 'web/js/core/context-provider.js'),
  drawer: path.join(ROOT, 'web/js/modules/global-agent-drawer.js'),
  shell: path.join(ROOT, 'web/js/core/workbench-shell.js'),
  floating: path.join(ROOT, 'web/js/core/floating-dismissal.js'),
  omnibar: path.join(ROOT, 'web/js/core/omnibar.js'),
  home: path.join(ROOT, 'web/js/controllers/home-controller.js'),
  projects: [
    'web/js/modules/projects/shared.js',
    'web/js/modules/projects/render.js',
    'web/js/modules/projects/create-modal.js',
    'web/js/modules/projects/actions.js',
    'web/js/modules/projects/global-trash.js',
    'web/js/modules/projects/archive-io.js',
    'web/js/controllers/projects-controller.js',
  ].map(rel => path.join(ROOT, rel)),
  production: path.join(ROOT, 'web/js/controllers/production-controller.js'),
  settings: path.join(ROOT, 'web/js/controllers/settings.js'),
  canvas: [
    'web/js/modules/canvas-workspace/shared.js',
    'web/js/modules/canvas-workspace/catalog-load.js',
    'web/js/modules/canvas-workspace/wiring.js',
    'web/js/modules/canvas-workspace/port-order.js',
    'web/js/modules/canvas-workspace/persistence-jobs.js',
    'web/js/modules/canvas-workspace/render.js',
    'web/js/modules/canvas-workspace/interactions.js',
    'web/js/modules/canvas-workspace/integrations.js',
    'web/js/modules/canvas-workspace.js',
  ].map(rel => path.join(ROOT, rel)),
};

const PRODUCT_GLOBALS = [
  'GWContextProvider',
  'GlobalAgentDrawer',
  'FloatingDismissal',
  'GWOmnibar',
  'GWWorkbenchShell',
  'GWTopbarStatus',
  'WorkbenchComfy',
  'WorkbenchHome',
  'WorkbenchProjects',
  'WorkbenchProduction',
  'CanvasWorkspaceEngine',
  'WorkbenchShortcuts',
  'HardwareDeck',
  'lucide',
  'Workspace',
  'GW',
  '__gwGlobalAgentShellBound',
  '__gwContextProviderQueue',
  '__gwPendingGlobalAgentToggle',
  '__gwComfyTaskEventsBound',
  '__gwComfyAuthBound',
  '__gwTopbarResizeBound',
];

const tempDirs = [];
let scriptSeq = 0;
test.after(() => {
  for (const dir of tempDirs.splice(0)) {
    try {
      rmSync(dir, { recursive: true, force: true });
    } catch (_) {
      /* Windows 句柄释放延迟 */
    }
  }
});

async function importFreshScript(sourcePath) {
  const dir = mkdtempSync(path.join(tmpdir(), 'gw-qin765-'));
  tempDirs.push(dir);
  const file = path.join(dir, `product-script-${++scriptSeq}.mjs`);
  const paths = Array.isArray(sourcePath) ? sourcePath : [sourcePath];
  const combined = paths.map(p => readFileSync(p, 'utf8')).join('\n');
  writeFileSync(file, combined, 'utf8');
  await import(pathToFileURL(file).href);
}

const wait = ms => new Promise(resolve => setTimeout(resolve, ms));

function jsonResponse(data, status = 200) {
  return {
    ok: status >= 200 && status < 300,
    status,
    headers: { get: name => (String(name).toLowerCase() === 'content-type' ? 'application/json' : null) },
    json: async () => data,
    text: async () => JSON.stringify(data),
  };
}

/* ------------------------------------------------------------------------- *
 * 最小 DOM 宿主：真实事件捕获/冒泡、焦点、sessionStorage 与脚本加载
 * ------------------------------------------------------------------------- */

class FakeEvent {
  constructor(type, init = {}) {
    this.type = String(type);
    this.bubbles = init.bubbles !== false;
    this.cancelable = init.cancelable !== false;
    this.defaultPrevented = false;
    this._stopped = false;
    this._immediateStopped = false;
    this.target = null;
    this.currentTarget = null;
    Object.assign(this, init);
  }
  preventDefault() {
    if (this.cancelable) this.defaultPrevented = true;
  }
  stopPropagation() {
    this._stopped = true;
  }
  stopImmediatePropagation() {
    this._stopped = true;
    this._immediateStopped = true;
  }
  composedPath() {
    return this._path || (this.target ? [this.target] : []);
  }
}

class FakeEventTarget {
  constructor() {
    this._listeners = new Map();
  }
  addEventListener(type, handler, options) {
    if (typeof handler !== 'function') return;
    const capture = typeof options === 'boolean' ? options : Boolean(options && options.capture);
    const list = this._listeners.get(type) || [];
    if (!list.some(item => item.handler === handler && item.capture === capture)) {
      list.push({ handler, capture });
    }
    this._listeners.set(type, list);
  }
  removeEventListener(type, handler, options) {
    const capture = typeof options === 'boolean' ? options : Boolean(options && options.capture);
    const list = this._listeners.get(type) || [];
    this._listeners.set(type, list.filter(item => !(item.handler === handler && item.capture === capture)));
  }
  dispatchEvent(event) {
    return dispatchEventOn(this, event);
  }
}

function camelToKebab(value) {
  return String(value).replace(/[A-Z]/g, letter => `-${letter.toLowerCase()}`);
}

function kebabToCamel(value) {
  return String(value).replace(/-([a-z])/g, (_, letter) => letter.toUpperCase());
}

function splitTopLevel(text, separator) {
  const parts = [];
  let current = '';
  let depth = 0;
  for (const char of String(text)) {
    if (char === '[' || char === '(') depth += 1;
    if (char === ']' || char === ')') depth = Math.max(0, depth - 1);
    if (char === separator && depth === 0) {
      parts.push(current);
      current = '';
      continue;
    }
    current += char;
  }
  parts.push(current);
  return parts;
}

function findClosing(text, start, openChar, closeChar) {
  let depth = 0;
  for (let index = start; index < text.length; index += 1) {
    if (text[index] === openChar) depth += 1;
    else if (text[index] === closeChar) {
      depth -= 1;
      if (depth === 0) return index;
    }
  }
  return -1;
}

function matchAttr(el, expression) {
  const match = /^([A-Za-z0-9_:-]+)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s\]]+)))?$/.exec(expression.trim());
  if (!match) return false;
  const name = match[1];
  if (!el.hasAttribute(name)) return false;
  const expected = match[2] ?? match[3] ?? match[4];
  if (expected === undefined) return true;
  return String(el.getAttribute(name)) === String(expected);
}

function matchCompound(el, compound, scopeEl) {
  let rest = String(compound || '').trim();
  if (!rest) return false;
  let matched = false;
  while (rest.length) {
    if (rest.startsWith(':scope')) {
      if (el !== scopeEl) return false;
      rest = rest.slice(6);
      matched = true;
      continue;
    }
    if (rest.startsWith(':not(')) {
      const end = findClosing(rest, 4, '(', ')');
      if (end < 0) return false;
      const inner = rest.slice(5, end);
      if (matchesSelector(el, inner, scopeEl)) return false;
      rest = rest.slice(end + 1);
      matched = true;
      continue;
    }
    if (rest[0] === '#') {
      const match = /^#([A-Za-z0-9_-]+)/.exec(rest);
      if (!match) return false;
      if (el.getAttribute('id') !== match[1]) return false;
      rest = rest.slice(match[0].length);
      matched = true;
      continue;
    }
    if (rest[0] === '.') {
      const match = /^\.([A-Za-z0-9_-]+)/.exec(rest);
      if (!match) return false;
      if (!el.classList.contains(match[1])) return false;
      rest = rest.slice(match[0].length);
      matched = true;
      continue;
    }
    if (rest[0] === '[') {
      const end = findClosing(rest, 0, '[', ']');
      if (end < 0) return false;
      if (!matchAttr(el, rest.slice(1, end))) return false;
      rest = rest.slice(end + 1);
      matched = true;
      continue;
    }
    if (rest[0] === '*') {
      rest = rest.slice(1);
      matched = true;
      continue;
    }
    const tagMatch = /^([A-Za-z][A-Za-z0-9-]*)/.exec(rest);
    if (tagMatch) {
      if (el.localName !== tagMatch[1].toLowerCase()) return false;
      rest = rest.slice(tagMatch[0].length);
      matched = true;
      continue;
    }
    return false;
  }
  return matched;
}

function tokenizeComplex(selector) {
  const tokens = [];
  let current = '';
  let depth = 0;
  let pendingCombinator = null;
  const pushCurrent = () => {
    if (!current.trim()) return;
    tokens.push({ compound: current.trim(), combinator: pendingCombinator });
    current = '';
    pendingCombinator = null;
  };
  for (const char of String(selector)) {
    if (char === '[' || char === '(') depth += 1;
    if (char === ']' || char === ')') depth = Math.max(0, depth - 1);
    if (depth === 0 && (char === ' ' || char === '>' || char === '\t' || char === '\n')) {
      pushCurrent();
      if (char === '>') pendingCombinator = '>';
      else if (!pendingCombinator) pendingCombinator = ' ';
      continue;
    }
    current += char;
  }
  pushCurrent();
  return tokens;
}

function matchComplex(el, selector, scopeEl) {
  const tokens = tokenizeComplex(selector);
  if (!tokens.length) return false;
  const matchAt = (node, index) => {
    if (!node || node.nodeType !== 1) return false;
    if (!matchCompound(node, tokens[index].compound, scopeEl)) return false;
    if (index === 0) return true;
    const combinator = tokens[index].combinator || ' ';
    if (combinator === '>') return matchAt(node.parentElement, index - 1);
    let parent = node.parentElement;
    while (parent) {
      if (matchAt(parent, index - 1)) return true;
      parent = parent.parentElement;
    }
    return false;
  };
  return matchAt(el, tokens.length - 1);
}

function matchesSelector(el, selector, scopeEl = null) {
  const groups = splitTopLevel(selector, ',').map(part => part.trim()).filter(Boolean);
  return groups.some(group => matchComplex(el, group, scopeEl));
}

function walkDescendants(root, visit) {
  for (const child of root.children || []) {
    if (child.nodeType !== 1) continue;
    visit(child);
    walkDescendants(child, visit);
  }
}

function queryAll(root, selector) {
  const scopeEl = root.nodeType === 9 ? root.documentElement : root;
  const results = [];
  const groups = splitTopLevel(selector, ',').map(part => part.trim()).filter(Boolean);
  const check = el => {
    if (results.includes(el)) return;
    if (groups.some(group => matchComplex(el, group, scopeEl))) results.push(el);
  };
  if (root.nodeType === 9) {
    check(root.documentElement);
    walkDescendants(root.documentElement, check);
  } else {
    walkDescendants(root, check);
  }
  return results;
}

class FakeClassList {
  constructor(element) {
    this.element = element;
  }
  _list() {
    return String(this.element.getAttribute('class') || '').split(/\s+/).filter(Boolean);
  }
  _write(list) {
    this.element.setAttribute('class', [...new Set(list)].join(' '));
  }
  add(...names) {
    this._write([...this._list(), ...names]);
  }
  remove(...names) {
    this._write(this._list().filter(name => !names.includes(name)));
  }
  contains(name) {
    return this._list().includes(name);
  }
  toggle(name, force) {
    const has = this.contains(name);
    const next = force === undefined ? !has : Boolean(force);
    if (next) this.add(name);
    else this.remove(name);
    return next;
  }
  get length() {
    return this._list().length;
  }
}

class FakeElement extends FakeEventTarget {
  constructor(tagName, ownerDocument) {
    super();
    this.nodeType = 1;
    this.tagName = String(tagName || 'div').toUpperCase();
    this.localName = String(tagName || 'div').toLowerCase();
    this.ownerDocument = ownerDocument;
    this._attrs = new Map();
    this.children = [];
    this.parentElement = null;
    this.parentNode = null;
    this._text = '';
    this._innerHTML = '';
    this.hidden = false;
    this.disabled = false;
    this.value = '';
    this.style = { display: '', visibility: '', width: '' };
    this.scrollTop = 0;
    this.scrollHeight = 0;
    this.tabIndex = 0;
    this._classList = new FakeClassList(this);
    this.dataset = new Proxy({}, {
      get: (_, prop) => {
        if (typeof prop !== 'string') return undefined;
        const value = this.getAttribute(`data-${camelToKebab(prop)}`);
        return value === null ? undefined : value;
      },
      set: (_, prop, value) => {
        this.setAttribute(`data-${camelToKebab(String(prop))}`, value);
        return true;
      },
      deleteProperty: (_, prop) => {
        this.removeAttribute(`data-${camelToKebab(String(prop))}`);
        return true;
      },
      has: (_, prop) => this.hasAttribute(`data-${camelToKebab(String(prop))}`),
      ownKeys: () => [...this._attrs.keys()].filter(key => key.startsWith('data-')).map(key => kebabToCamel(key.slice(5))),
      getOwnPropertyDescriptor: () => ({ enumerable: true, configurable: true }),
    });
  }
  get id() {
    return this.getAttribute('id') || '';
  }
  set id(value) {
    this.setAttribute('id', value);
  }
  get src() {
    return this.getAttribute('src') || '';
  }
  set src(value) {
    this.setAttribute('src', value);
  }
  get href() {
    return this.getAttribute('href') || '';
  }
  set href(value) {
    this.setAttribute('href', value);
  }
  get rel() {
    return this.getAttribute('rel') || '';
  }
  get contentWindow() {
    return this._contentWindow || null;
  }
  get contentDocument() {
    return this._contentDocument || null;
  }
  set rel(value) {
    this.setAttribute('rel', value);
  }
  get className() {
    return this.getAttribute('class') || '';
  }
  set className(value) {
    this.setAttribute('class', value);
  }
  get classList() {
    return this._classList;
  }
  get firstChild() {
    return this.children[0] || null;
  }
  get firstElementChild() {
    return this.children.find(child => child.nodeType === 1) || null;
  }
  get lastElementChild() {
    const elements = this.children.filter(child => child.nodeType === 1);
    return elements[elements.length - 1] || null;
  }
  get nextElementSibling() {
    if (!this.parentElement) return null;
    const siblings = this.parentElement.children;
    const index = siblings.indexOf(this);
    return siblings[index + 1] || null;
  }
  get isConnected() {
    let current = this;
    while (current) {
      if (current === this.ownerDocument?.documentElement) return true;
      current = current.parentElement;
    }
    return false;
  }
  get textContent() {
    if (!this.children.length) return this._text;
    return this.children.map(child => child.textContent).join('');
  }
  set textContent(value) {
    this.children = [];
    this._text = String(value ?? '');
  }
  get innerHTML() {
    return this._innerHTML || this.textContent;
  }
  set innerHTML(value) {
    this.children = [];
    this._text = '';
    this._innerHTML = String(value ?? '');
  }
  appendChild(node) {
    if (!node) return node;
    if (node.parentElement) node.parentElement.removeChild(node);
    node.parentElement = this;
    node.parentNode = this;
    if (node.ownerDocument === undefined || node.ownerDocument === null) node.ownerDocument = this.ownerDocument;
    this.children.push(node);
    if (this.ownerDocument?._host && node.tagName === 'SCRIPT' && node.getAttribute('src')) {
      this.ownerDocument._host.enqueueScript(node);
    }
    return node;
  }
  insertBefore(node, reference) {
    if (!reference) return this.appendChild(node);
    if (node.parentElement) node.parentElement.removeChild(node);
    const index = this.children.indexOf(reference);
    node.parentElement = this;
    node.parentNode = this;
    if (index < 0) this.children.push(node);
    else this.children.splice(index, 0, node);
    return node;
  }
  removeChild(node) {
    const index = this.children.indexOf(node);
    if (index >= 0) this.children.splice(index, 1);
    node.parentElement = null;
    node.parentNode = null;
    return node;
  }
  remove() {
    if (this.parentElement) this.parentElement.removeChild(this);
  }
  replaceChildren(...nodes) {
    for (const child of [...this.children]) this.removeChild(child);
    nodes.forEach(node => this.appendChild(node));
  }
  setAttribute(name, value) {
    const key = String(name).toLowerCase();
    this._attrs.set(key, String(value));
    if (key === 'hidden') this.hidden = true;
  }
  getAttribute(name) {
    const key = String(name).toLowerCase();
    return this._attrs.has(key) ? this._attrs.get(key) : null;
  }
  hasAttribute(name) {
    return this._attrs.has(String(name).toLowerCase());
  }
  removeAttribute(name) {
    const key = String(name).toLowerCase();
    this._attrs.delete(key);
    if (key === 'hidden') this.hidden = false;
  }
  matches(selector) {
    return matchesSelector(this, selector, this);
  }
  closest(selector) {
    let current = this;
    while (current && current.nodeType === 1) {
      if (matchesSelector(current, selector, current)) return current;
      current = current.parentElement;
    }
    return null;
  }
  querySelector(selector) {
    return queryAll(this, selector)[0] || null;
  }
  querySelectorAll(selector) {
    return queryAll(this, selector);
  }
  contains(node) {
    let current = node;
    while (current) {
      if (current === this) return true;
      current = current.parentElement || null;
    }
    return false;
  }
  focus() {
    if (this.disabled) return;
    this.ownerDocument.activeElement = this;
    // 同源 iframe 内元素获得焦点时，父文档 activeElement 指向 iframe 元素本身（浏览器语义）。
    const frame = this.ownerDocument?._frame;
    if (frame && frame.ownerDocument) frame.ownerDocument.activeElement = frame;
  }
  blur() {
    if (this.ownerDocument?.activeElement === this) this.ownerDocument.activeElement = this.ownerDocument.body;
  }
  click() {
    const event = new FakeEvent('click', { bubbles: true, cancelable: true, button: 0 });
    this.dispatchEvent(event);
    if (!event.defaultPrevented && this.tagName === 'BUTTON' && (this.getAttribute('type') || 'submit').toLowerCase() === 'submit') {
      const form = this.closest('form');
      if (form) form.dispatchEvent(new FakeEvent('submit', { bubbles: true, cancelable: true }));
    }
  }
  scrollIntoView() {}
  setSelectionRange() {}
  getBoundingClientRect() {
    return { width: 0, height: 0, top: 0, left: 0, right: 0, bottom: 0 };
  }
}

function buildPath(target) {
  const windowNode = target?._isWindow ? target : (target?.nodeType === 9 ? target._window : target?.ownerDocument?._window);
  if (!windowNode) return [target];
  if (target === windowNode) return [windowNode];
  if (target.nodeType === 9) return [windowNode, target];
  const chain = [];
  let current = target;
  while (current && current.nodeType === 1) {
    chain.push(current);
    current = current.parentElement || null;
  }
  chain.reverse();
  return [windowNode, target.ownerDocument, ...chain];
}

function invokeListeners(node, event, captureMode) {
  const list = [...(node?._listeners?.get(event.type) || [])];
  event.currentTarget = node;
  for (const entry of list) {
    if (captureMode !== null && entry.capture !== captureMode) continue;
    entry.handler.call(node, event);
    if (event._immediateStopped) break;
  }
}

function dispatchEventOn(target, event) {
  if (!event || !event.type) return true;
  if (!event.target) event.target = target;
  event.currentTarget = null;
  const path = buildPath(target);
  event._path = path;
  for (let index = 0; index < path.length - 1; index += 1) {
    invokeListeners(path[index], event, true);
    if (event._stopped) break;
  }
  if (!event._stopped) invokeListeners(target, event, null);
  if (!event._stopped && event.bubbles) {
    for (let index = path.length - 2; index >= 0; index -= 1) {
      invokeListeners(path[index], event, false);
      if (event._stopped) break;
    }
  }
  return !event.defaultPrevented;
}

class FakeDocument extends FakeEventTarget {
  constructor(host) {
    super();
    this.nodeType = 9;
    this._host = host;
    this._window = host.window;
    this.readyState = 'complete';
    this.hidden = false;
    this.visibilityState = 'visible';
    this.cookie = '';
    this.documentElement = new FakeElement('html', this);
    this.head = new FakeElement('head', this);
    this.body = new FakeElement('body', this);
    this.documentElement.appendChild(this.head);
    this.documentElement.appendChild(this.body);
    this.activeElement = this.body;
    this.baseURI = host.location.href;
    this.URL = host.location.href;
    this.fonts = { ready: Promise.resolve(), addEventListener() {} };
    this.adoptedStyleSheets = [];
  }
  createElement(tag) {
    return new FakeElement(tag, this);
  }
  createTextNode(text) {
    return { nodeType: 3, textContent: String(text), parentNode: null, parentElement: null, ownerDocument: this };
  }
  createDocumentFragment() {
    return new FakeElement('fragment', this);
  }
  getElementById(id) {
    const target = String(id);
    let found = null;
    const check = el => {
      if (!found && el.getAttribute('id') === target) found = el;
    };
    check(this.documentElement);
    walkDescendants(this.documentElement, check);
    return found;
  }
  querySelector(selector) {
    return this.querySelectorAll(selector)[0] || null;
  }
  querySelectorAll(selector) {
    return queryAll(this, selector);
  }
  contains(node) {
    return node === this || node === this.documentElement || Boolean(node && this.documentElement.contains(node));
  }
  execCommand() {
    return true;
  }
}

class FakeWindow extends FakeEventTarget {
  constructor() {
    super();
    this._isWindow = true;
    this.location = null;
    this.sessionStorage = createStorage();
    this.localStorage = createStorage();
    this.crypto = globalThis.crypto && typeof globalThis.crypto.randomUUID === 'function'
      ? globalThis.crypto
      : { randomUUID: () => '00000000-0000-4000-8000-000000000000' };
    this.navigator = { userAgent: 'node', clipboard: { writeText: async () => {}, readText: async () => '' } };
    this.innerWidth = 1440;
    this.innerHeight = 900;
    this.matchMedia = () => ({ matches: false, addEventListener() {}, removeEventListener() {} });
    this.getComputedStyle = () => ({ getPropertyValue() { return ''; }, display: 'block', visibility: 'visible' });
    this.requestAnimationFrame = callback => setTimeout(() => callback(Date.now()), 0);
    this.cancelAnimationFrame = id => clearTimeout(id);
  }
}

function createStorage(seed = {}) {
  const map = new Map(Object.entries(seed));
  return {
    getItem(key) {
      const name = String(key);
      return map.has(name) ? map.get(name) : null;
    },
    setItem(key, value) {
      map.set(String(key), String(value));
    },
    removeItem(key) {
      map.delete(String(key));
    },
    clear() {
      map.clear();
    },
    key(index) {
      return [...map.keys()][index] ?? null;
    },
    get length() {
      return map.size;
    },
    _dump() {
      return Object.fromEntries(map.entries());
    },
  };
}

function createLocation(initialHref, onAssign) {
  const url = new URL(initialHref);
  const location = {
    href: url.href,
    origin: url.origin,
    protocol: url.protocol,
    host: url.host,
    hostname: url.hostname,
    pathname: url.pathname,
    search: url.search,
    hash: url.hash,
    assign(next) {
      const resolved = new URL(String(next), location.href);
      if (onAssign) onAssign(String(next), resolved.href);
      location.href = resolved.href;
    },
    replace() {},
    reload() {},
    toString() {
      return location.href;
    },
  };
  return location;
}

async function createHost(options = {}) {
  const {
    pathname = '/static/pages/assets.html',
    search = '',
    readyState = 'complete',
    fetchImpl = null,
    sessionSeed = null,
    localStorageSeed = null,
  } = options;
  const host = {
    saved: new Map(),
    requests: [],
    assignedUrls: [],
    scriptErrors: [],
    scriptChain: Promise.resolve(),
    fetchImpl,
  };
  host.window = new FakeWindow();
  host.location = createLocation(`http://127.0.0.1:2077${pathname}${search}`, (raw, resolved) => {
    host.assignedUrls.push({ raw, resolved });
  });
  host.window.location = host.location;
  if (sessionSeed) {
    for (const [key, value] of Object.entries(sessionSeed)) host.window.sessionStorage.setItem(key, value);
  }
  if (localStorageSeed) {
    for (const [key, value] of Object.entries(localStorageSeed)) host.window.localStorage.setItem(key, value);
  }
  host.document = new FakeDocument(host);
  host.document.readyState = readyState;
  host.window.document = host.document;

  const put = (key, value) => {
    if (!host.saved.has(key)) host.saved.set(key, Object.getOwnPropertyDescriptor(globalThis, key));
    Object.defineProperty(globalThis, key, { configurable: true, writable: true, value });
  };
  for (const key of PRODUCT_GLOBALS) {
    if (!host.saved.has(key)) host.saved.set(key, Object.getOwnPropertyDescriptor(globalThis, key));
    try {
      delete globalThis[key];
    } catch (_) {}
  }
  put('window', globalThis);
  put('document', host.document);
  put('location', host.location);
  put('sessionStorage', host.window.sessionStorage);
  put('localStorage', host.window.localStorage);
  put('addEventListener', host.window.addEventListener.bind(host.window));
  put('removeEventListener', host.window.removeEventListener.bind(host.window));
  put('dispatchEvent', host.window.dispatchEvent.bind(host.window));
  put('Element', FakeElement);
  put('HTMLElement', FakeElement);
  put('Node', FakeElement);
  put('Event', FakeEvent);
  put('CustomEvent', FakeEvent);
  put('MutationObserver', class {
    constructor(callback) {
      this.callback = callback;
    }
    observe() {}
    disconnect() {}
    takeRecords() {
      return [];
    }
  });
  put('matchMedia', host.window.matchMedia);
  put('getComputedStyle', host.window.getComputedStyle);
  put('requestAnimationFrame', host.window.requestAnimationFrame);
  put('cancelAnimationFrame', host.window.cancelAnimationFrame);
  put('history', { replaceState() {}, pushState() {}, back() {}, forward() {} });
  put('navigator', host.window.navigator);
  put('isSecureContext', false);
  put('fetch', (url, init = {}) => host.fetch(url, init));

  host.setLocation = (nextPathname, nextSearch = '') => {
    const url = new URL(`http://127.0.0.1:2077${nextPathname}${nextSearch}`);
    host.location.href = url.href;
    host.location.pathname = url.pathname;
    host.location.search = url.search;
    host.location.hash = url.hash;
    host.location.origin = url.origin;
    host.document.baseURI = url.href;
    host.document.URL = url.href;
  };
  host.fetch = (url, init = {}) => {
    const entry = {
      url: String(url),
      method: String(init.method || 'GET').toUpperCase(),
      headers: init.headers || {},
      body: init.body,
      signal: init.signal,
    };
    host.requests.push(entry);
    if (host.fetchImpl) return host.fetchImpl(entry);
    return Promise.reject(new Error('QIN-765 测试宿主未配置 fetch 桩'));
  };
  host.enqueueScript = element => {
    const src = element.getAttribute('src') || '';
    if (!src) return;
    const clean = src.split('?')[0];
    if (!clean.startsWith('/static/')) return;
    const sourcePath = path.join(ROOT, 'web', clean.slice('/static/'.length));
    host.scriptChain = host.scriptChain.then(async () => {
      try {
        await importFreshScript(sourcePath);
        if (typeof element.onload === 'function') element.onload({ type: 'load', target: element });
        element.dispatchEvent(new FakeEvent('load'));
      } catch (error) {
        host.scriptErrors.push(error);
        if (typeof element.onerror === 'function') element.onerror(error);
      }
    });
  };
  host.flushScripts = async () => {
    // 懒加载链可能多级（Shell -> floating-dismissal -> onload 再挂抽屉）；
    // 必须等 scriptChain 稳定下来，不能只等第一次引用，否则慢机会偶发漏等后续脚本。
    for (let round = 0; round < 50; round += 1) {
      const pending = host.scriptChain;
      await pending;
      await wait(0);
      if (host.scriptChain === pending) return;
    }
    throw new Error('脚本懒加载链未在预期轮次内稳定');
  };
  host.dispose = () => {
    for (const [key, descriptor] of host.saved) {
      if (descriptor) Object.defineProperty(globalThis, key, descriptor);
      else delete globalThis[key];
    }
  };
  return host;
}

/* ------------------------------------------------------------------------- *
 * 真实页面骨架（按真实主页面顶栏/工作区结构最小构建）
 * ------------------------------------------------------------------------- */

function buildShellPage(document) {
  const header = document.createElement('header');
  header.className = 'topbar-master-deck';
  const upper = document.createElement('div');
  upper.className = 'master-deck-upper';
  const left = document.createElement('div');
  left.className = 'master-deck-upper-left';

  const orb = document.createElement('button');
  orb.className = 'launch-orb-btn';
  orb.setAttribute('type', 'button');
  orb.setAttribute('title', '智能体核心总线 (Agent Core)');
  orb.setAttribute('aria-label', '智能体核心总线');
  left.appendChild(orb);

  const topbarSubmitOrb = document.createElement('button');
  topbarSubmitOrb.className = 'launch-orb-btn';
  topbarSubmitOrb.setAttribute('type', 'submit');
  topbarSubmitOrb.setAttribute('title', '执行测试');
  topbarSubmitOrb.setAttribute('aria-label', '执行测试');
  left.appendChild(topbarSubmitOrb);

  upper.appendChild(left);
  header.appendChild(upper);
  document.body.appendChild(header);

  const workspace = document.createElement('div');
  workspace.id = 'testWorkspace';
  workspace.className = 'app-shell-workspace';
  const main = document.createElement('main');
  main.id = 'testMain';

  const pageInput = document.createElement('input');
  pageInput.id = 'pageDraftInput';
  pageInput.setAttribute('type', 'text');
  main.appendChild(pageInput);

  const form = document.createElement('form');
  const submitOrb = document.createElement('button');
  submitOrb.className = 'launch-orb-btn';
  submitOrb.setAttribute('type', 'submit');
  submitOrb.setAttribute('title', '执行测试');
  submitOrb.setAttribute('aria-label', '执行测试');
  form.appendChild(submitOrb);

  const igniteOrb = document.createElement('button');
  igniteOrb.className = 'launch-orb-btn';
  igniteOrb.setAttribute('type', 'button');
  igniteOrb.setAttribute('title', '一键立项点火');
  igniteOrb.setAttribute('aria-label', '一键立项点火');

  const outside = document.createElement('div');
  outside.id = 'outsideTarget';
  outside.textContent = '页面空白区域';

  main.appendChild(form);
  main.appendChild(igniteOrb);
  main.appendChild(outside);
  workspace.appendChild(main);
  document.body.appendChild(workspace);

  return { header, orb, topbarSubmitOrb, pageInput, form, submitOrb, igniteOrb, outside, workspace, main };
}

const ASSET_SNAPSHOT = {
  page: '资产库',
  projectId: 'proj-alpha',
  episodeId: 'EP02',
  stage: null,
  selectedAssetIds: ['asset-01', 'asset-02', 'asset-03', 'asset-04', 'asset-05', 'asset-06', 'asset-07', 'asset-08', 'asset-09', 'asset-10', 'asset-11', 'asset-12'],
  selectedNodeIds: [],
  activeTaskIds: [],
  filters: { tab: 'registry' },
};

async function bootShellHost(options = {}) {
  const { assetsProvider = true, ...hostOptions } = options;
  const host = await createHost({
    pathname: '/static/pages/assets.html',
    readyState: 'complete',
    ...hostOptions,
  });
  const dom = buildShellPage(host.document);
  // 模拟真实页面顺序：控制器先于 Shell 执行，把上下文提供器排入队列，context-provider.js 懒加载后排空。
  globalThis.__gwContextProviderQueue = assetsProvider
    ? [['assets', () => ({ ...ASSET_SNAPSHOT, selectedAssetIds: [...ASSET_SNAPSHOT.selectedAssetIds] }), {}]]
    : [];
  // 测试只聚焦本票链路，跳过无关的 shortcuts/omnibar 动态加载，避免注入无关脚本。
  globalThis.WorkbenchShortcuts = { bind() {} };
  globalThis.GWOmnibar = { init() {} };
  // 真实 assets.html 未预载 floating-dismissal.js：由 Shell 懒加载浮层栈后再加载抽屉脚本。
  await importFreshScript(SCRIPT.shell);
  await host.flushScripts();
  return { host, dom };
}

function createAssetFrame(host, options = {}) {
  const frame = host.document.createElement('iframe');
  frame.id = 'assetVaultFrame';
  frame.setAttribute('src', '/static/asset-manager.html?embedded=1&vault=1');
  frame.setAttribute('title', '资产库');
  const frameWindow = new FakeWindow();
  frameWindow.parent = host.window;
  frameWindow.top = host.window;
  frameWindow.location = createLocation('http://127.0.0.1:2077/static/asset-manager.html?embedded=1&vault=1');
  const frameDocument = new FakeDocument({ window: frameWindow, location: frameWindow.location });
  frameDocument._frame = frame;
  frameWindow.document = frameDocument;
  frameWindow.frameElement = frame;
  frame._contentWindow = frameWindow;
  frame._contentDocument = frameDocument;
  frame._posted = [];
  frameWindow.postMessage = (data, targetOrigin) => {
    frame._posted.push({ data, targetOrigin });
    if (typeof frame._onPostMessage === 'function') frame._onPostMessage(data, targetOrigin);
    if (options.deliverToChild) {
      frameWindow.dispatchEvent(new FakeEvent('message', {
        origin: 'http://127.0.0.1:2077',
        source: host.window,
        data,
      }));
    }
  };
  frame._postToParent = data => {
    host.window.dispatchEvent(new FakeEvent('message', {
      origin: 'http://127.0.0.1:2077',
      source: frameWindow,
      data,
    }));
  };
  return frame;
}

// 资产库嵌入页桥接的最小协议替身：真实产品桥接逻辑位于 asset-manager.js，
// 这里只复刻「iframe 内键盘/指针 -> postMessage -> 父页 Shell」的消息契约，
// 供 Node 宿主验证父页 origin/source 校验、状态同步与跨帧还焦。
function installFakeEmbeddedAgentBridge(host, frame) {
  const doc = frame.contentDocument;
  const win = frame.contentWindow;
  const state = { open: false, suppressClickUntil: 0, clicks: 0 };
  const inner = doc.createElement('button');
  inner.id = 'iframeActionButton';
  inner.setAttribute('type', 'button');
  inner.textContent = 'iframe 内操作';
  inner.addEventListener('click', () => {
    state.clicks += 1;
  });
  doc.body.appendChild(inner);
  win.addEventListener('message', event => {
    if (event.origin !== 'http://127.0.0.1:2077') return;
    if (event.data?.type === 'gw:global-agent-state') state.open = Boolean(event.data.open);
  });
  win.addEventListener('keydown', event => {
    const isF1 = event.key === 'F1' && !event.ctrlKey && !event.metaKey && !event.altKey;
    const isAltBackquote = Boolean(event.altKey) && !event.ctrlKey && !event.metaKey && !event.isComposing && event.code === 'Backquote';
    if (isF1 || isAltBackquote) {
      event.preventDefault();
      event.stopPropagation();
      event.stopImmediatePropagation();
      frame._postToParent({ type: 'gw:global-agent-key', action: 'toggle', key: isF1 ? 'F1' : 'Alt+Backquote' });
      return;
    }
    if (event.key === 'Escape' && state.open) {
      event.preventDefault();
      event.stopPropagation();
      event.stopImmediatePropagation();
      frame._postToParent({ type: 'gw:global-agent-key', action: 'close', key: 'Escape' });
    }
  }, true);
  win.addEventListener('pointerdown', event => {
    if (!state.open) return;
    state.suppressClickUntil = Date.now() + 400;
    event.preventDefault();
    event.stopPropagation();
    event.stopImmediatePropagation();
    frame._postToParent({ type: 'gw:global-agent-outside-pointer' });
  }, true);
  win.addEventListener('click', event => {
    if (Date.now() > state.suppressClickUntil) return;
    state.suppressClickUntil = 0;
    event.preventDefault();
    event.stopPropagation();
    event.stopImmediatePropagation();
  }, true);
  return { state, inner };
}

function keydown(target, init) {
  const event = new FakeEvent('keydown', { bubbles: true, cancelable: true, ...init });
  target.dispatchEvent(event);
  return event;
}

function drawerRoot(document) {
  return document.getElementById('gw-global-agent-drawer');
}

function drawerPart(document, selector) {
  const root = drawerRoot(document);
  assert.ok(root, '抽屉根节点应已创建');
  return root.querySelector(selector);
}

function capsuleLabels(document) {
  return document.querySelectorAll('#gw-global-agent-drawer .gw-gad-capsule-label').map(node => node.textContent);
}

function typeInto(input, value) {
  input.value = value;
  input.dispatchEvent(new FakeEvent('input', { bubbles: true }));
}

/* ------------------------------------------------------------------------- *
 * AC1：WorkbenchContextProvider 协议、规范化、路由回落、队列与资产桥接
 * ------------------------------------------------------------------------- */

test('QIN-765 AC1: WorkbenchContextProvider 固定 8 字段、默认路由兜底、队列排空、SPA 路由回落与资产 iframe 桥接', async () => {
  const host = await createHost({ pathname: '/static/pages/workflow.html', search: '?project_id=proj-workflow' });
  try {
    globalThis.__gwContextProviderQueue = [[
      'index',
      () => ({
        page: '控制台',
        projectId: 101,
        episodeId: '',
        stage: undefined,
        selectedAssetIds: new Set(['asset-1', 'asset-2', 'asset-1']),
        selectedNodeIds: ['node-9'],
        activeTaskIds: ['job-1'],
        filters: { viewMode: 'grid', empty: null },
      }),
      {},
    ]];
    await importFreshScript(SCRIPT.contextProvider);
    const provider = globalThis.GWContextProvider;
    assert.ok(provider && typeof provider.register === 'function' && typeof provider.getSnapshot === 'function');

    // 工作流页无专用控制器时由默认路由解析器兜底（AC1 工作流页 + 固定 8 字段）。
    const workflowSnapshot = provider.getSnapshot();
    assert.deepEqual(Object.keys(workflowSnapshot), [...provider.SNAPSHOT_KEYS]);
    assert.deepEqual(provider.SNAPSHOT_KEYS, ['page', 'projectId', 'episodeId', 'stage', 'selectedAssetIds', 'selectedNodeIds', 'activeTaskIds', 'filters']);
    assert.equal(workflowSnapshot.page, '工作流');
    assert.equal(workflowSnapshot.projectId, 'proj-workflow');
    assert.equal(workflowSnapshot.episodeId, null);
    assert.deepEqual(workflowSnapshot.selectedAssetIds, []);
    assert.deepEqual(workflowSnapshot.selectedNodeIds, []);
    assert.deepEqual(workflowSnapshot.activeTaskIds, []);
    assert.deepEqual(workflowSnapshot.filters, {});

    // 队列排空：控制器先于 context-provider 加载仍可注册；字段做规范化与拷贝隔离。
    host.setLocation('/static/pages/index.html');
    const consoleSnapshot = provider.getSnapshot();
    assert.equal(consoleSnapshot.page, '控制台');
    assert.equal(consoleSnapshot.projectId, '101');
    assert.equal(consoleSnapshot.episodeId, null);
    assert.equal(consoleSnapshot.stage, null);
    assert.deepEqual(consoleSnapshot.selectedAssetIds, ['asset-1', 'asset-2']);
    assert.deepEqual(consoleSnapshot.selectedNodeIds, ['node-9']);
    assert.deepEqual(consoleSnapshot.activeTaskIds, ['job-1']);
    assert.deepEqual(consoleSnapshot.filters, { viewMode: 'grid', empty: null });
    consoleSnapshot.selectedAssetIds.push('mutated');
    consoleSnapshot.filters.viewMode = 'list';
    assert.deepEqual(provider.getSnapshot().selectedAssetIds, ['asset-1', 'asset-2']);
    assert.equal(provider.getSnapshot().filters.viewMode, 'grid');

    // SPA 跨页路由切换：旧页面提供器不得残留串页。
    host.setLocation('/static/pages/projects.html');
    const projectsFallback = provider.getSnapshot();
    assert.equal(projectsFallback.page, '项目中心');
    assert.equal(projectsFallback.projectId, null);

    // 视图级提供器：storyboard 仅 ?view=canvas 生效，普通分镜列表回落默认。
    const unregisterCanvas = provider.register('storyboard', () => ({
      page: '画布/分镜',
      projectId: 'proj-canvas',
      selectedNodeIds: ['node-a'],
      filters: { canvasId: 'cv-01' },
    }), { view: 'canvas' });
    host.setLocation('/static/pages/storyboard.html', '?view=canvas');
    const canvasSnapshot = provider.getSnapshot();
    assert.equal(canvasSnapshot.projectId, 'proj-canvas');
    assert.deepEqual(canvasSnapshot.selectedNodeIds, ['node-a']);
    assert.deepEqual(canvasSnapshot.filters, { view: 'canvas', canvasId: 'cv-01' });
    host.setLocation('/static/pages/storyboard.html');
    const listSnapshot = provider.getSnapshot();
    assert.equal(listSnapshot.page, '画布/分镜');
    assert.deepEqual(listSnapshot.selectedNodeIds, []);
    unregisterCanvas();

    // 单个提供器抛错时回落到默认路由解析，不拖垮宿主。
    provider.register('settings', () => {
      throw new Error('controller state unavailable');
    });
    host.setLocation('/static/pages/settings.html', '?section=directories');
    const settingsFallback = provider.getSnapshot();
    assert.equal(settingsFallback.page, '设置页');
    assert.deepEqual(settingsFallback.filters, { section: 'directories' });

    // 资产库 iframe 同源桥接：接收 asset-manager.js postMessage 并广播 gw:context-updated。
    host.setLocation('/static/pages/assets.html');
    const updates = [];
    globalThis.addEventListener('gw:context-updated', event => updates.push(event.detail));
    globalThis.dispatchEvent(new FakeEvent('message', {
      origin: 'https://evil.example',
      data: { type: 'gw:asset-context', snapshot: { selectedAssetIds: ['evil'] } },
    }));
    assert.deepEqual(provider.getSnapshot().selectedAssetIds, [], '跨源消息必须被忽略');
    globalThis.dispatchEvent(new FakeEvent('message', {
      origin: 'http://127.0.0.1:2077',
      data: {
        type: 'gw:asset-context',
        snapshot: { projectId: 'proj-assets', selectedAssetIds: ['asset-9', 'asset-8'], filters: { tab: 'registry' } },
      },
    }));
    const bridged = provider.getSnapshot();
    assert.equal(bridged.page, '资产库');
    assert.equal(bridged.projectId, 'proj-assets');
    assert.deepEqual(bridged.selectedAssetIds, ['asset-9', 'asset-8']);
    assert.deepEqual(bridged.filters, { tab: 'registry' });
    assert.equal(updates.length, 1);
    assert.deepEqual(updates[0].selectedAssetIds, ['asset-9', 'asset-8']);
  } finally {
    host.dispose();
  }
});

test('QIN-765 AC1: 各主页面控制器真实注册提供器，omnibar 通过单一真源读取快照', async () => {
  const host = await createHost({ pathname: '/static/pages/index.html', readyState: 'loading' });
  try {
    const defaultPage = host.document.createElement('input');
    defaultPage.id = 'defaultPage';
    host.document.body.appendChild(defaultPage);
    for (const panelName of ['general', 'directories']) {
      const panel = host.document.createElement('section');
      panel.setAttribute('data-panel', panelName);
      host.document.body.appendChild(panel);
    }
    const systemInfo = host.document.createElement('div');
    systemInfo.id = 'systemInfo';
    host.document.body.appendChild(systemInfo);
    globalThis.Workspace = {
      api: async () => ({}),
      escapeHtml: value => String(value ?? ''),
      navigate: () => {},
    };
    await importFreshScript(SCRIPT.contextProvider);
    const provider = globalThis.GWContextProvider;

    // 控制器以 readyState=loading 真实加载：DOMContentLoaded 未触发，但注册代码已执行。
    // 设置页 init() 在加载时即解析 location.search 的 section，因此先切到对应页面地址再加载。
    host.setLocation('/static/pages/index.html');
    await importFreshScript(SCRIPT.home);
    host.setLocation('/static/pages/projects.html');
    await importFreshScript(SCRIPT.projects);
    host.setLocation('/static/pages/production.html', '?project_id=proj-prod&episode_id=EP03');
    await importFreshScript(SCRIPT.production);
    host.setLocation('/static/pages/settings.html', '?section=directories');
    await importFreshScript(SCRIPT.settings);
    host.setLocation('/static/pages/storyboard.html', '?view=canvas&project_id=proj-canvas');
    await importFreshScript(SCRIPT.canvas);

    host.setLocation('/static/pages/index.html');
    const homeSnapshot = provider.getSnapshot();
    assert.equal(homeSnapshot.page, '控制台');
    assert.equal(homeSnapshot.filters.viewMode, 'grid');

    host.setLocation('/static/pages/projects.html');
    const projectsSnapshot = provider.getSnapshot();
    assert.equal(projectsSnapshot.page, '项目中心');
    assert.equal(projectsSnapshot.filters.filterScope, 'active');

    host.setLocation('/static/pages/production.html', '?project_id=proj-prod&episode_id=EP03');
    const productionSnapshot = provider.getSnapshot();
    assert.equal(productionSnapshot.page, '制片页');
    assert.equal(productionSnapshot.projectId, 'proj-prod');
    assert.equal(productionSnapshot.episodeId, 'EP03');

    host.setLocation('/static/pages/settings.html', '?section=directories');
    const settingsSnapshot = provider.getSnapshot();
    assert.equal(settingsSnapshot.page, '设置页');
    assert.equal(settingsSnapshot.stage, 'directories');
    assert.equal(settingsSnapshot.filters.section, 'directories');

    host.setLocation('/static/pages/storyboard.html', '?view=canvas&project_id=proj-canvas');
    const canvasSnapshot = provider.getSnapshot();
    assert.equal(canvasSnapshot.page, '画布/分镜');
    assert.equal(canvasSnapshot.projectId, 'proj-canvas');
    assert.equal(canvasSnapshot.stage, 'canvas');
    assert.deepEqual(canvasSnapshot.selectedNodeIds, []);

    // omnibar.js 真实加载：只暴露委托接口，读取同一份快照（单一真源）。
    host.document.readyState = 'loading';
    host.setLocation('/static/pages/settings.html', '?section=directories');
    await importFreshScript(SCRIPT.omnibar);
    assert.ok(globalThis.GWOmnibar && typeof globalThis.GWOmnibar.getContextSnapshot === 'function');
    const omnibarSnapshot = globalThis.GWOmnibar.getContextSnapshot();
    assert.equal(omnibarSnapshot.page, '设置页');
    assert.equal(omnibarSnapshot.stage, 'directories');
    assert.deepEqual(Object.keys(omnibarSnapshot), [...provider.SNAPSHOT_KEYS]);
  } finally {
    host.dispose();
  }
});

/* ------------------------------------------------------------------------- *
 * AC2 / AC3：F1、Alt+Backquote、能量球、非顶栏负向、Esc/外部关闭还焦、草稿保持
 * ------------------------------------------------------------------------- */

test('QIN-765 AC2/AC3: F1 拦截与备用键、顶栏能量球呼出、非顶栏能量球不误触、Esc/外部关闭还焦与输入状态保持', async () => {
  const { host, dom } = await bootShellHost();
  try {
    assert.ok(globalThis.GWContextProvider && typeof globalThis.GWContextProvider.getSnapshot === 'function', 'Shell 应懒加载 context-provider.js');
    assert.ok(globalThis.GlobalAgentDrawer && typeof globalThis.GlobalAgentDrawer.toggle === 'function', 'Shell 应懒加载 global-agent-drawer.js');
    assert.ok(globalThis.FloatingDismissal && typeof globalThis.FloatingDismissal.register === 'function');
    assert.deepEqual(host.scriptErrors, []);

    const pageKeyHandler = [];
    globalThis.addEventListener('keydown', event => pageKeyHandler.push(event.key));

    // 页面表单先获得焦点与输入内容，验证抽屉不打断心流、不丢选区/表单。
    dom.pageInput.focus();
    typeInto(dom.pageInput, '页面正在编辑的内容');
    assert.equal(host.document.activeElement, dom.pageInput);

    // 1) F1 拦截浏览器默认帮助页并原地呼出。
    const openEvent = keydown(dom.pageInput, { key: 'F1', code: 'F1' });
    assert.equal(openEvent.defaultPrevented, true, 'F1 必须 preventDefault 拦截浏览器帮助页');
    const root = drawerRoot(host.document);
    assert.ok(root, '抽屉根节点应创建');
    assert.equal(root.hidden, false);
    assert.equal(root.classList.contains('is-open'), true);
    assert.equal(root.getAttribute('role'), 'dialog');
    assert.equal(root.getAttribute('aria-modal'), 'false');
    assert.equal(root.getAttribute('data-floating-dismiss'), 'outside');
    assert.equal(dom.orb.getAttribute('aria-expanded'), 'true');
    assert.equal(dom.orb.classList.contains('is-active'), true);
    assert.equal(dom.orb.classList.contains('gw-gad-orb-active'), true);
    assert.equal(host.document.activeElement, drawerPart(host.document, '.gw-gad-input'), '打开后焦点进入输入框');
    assert.equal(dom.pageInput.value, '页面正在编辑的内容', '打开抽屉不得丢失宿主表单内容');
    assert.equal(pageKeyHandler.includes('F1'), false, 'F1 被 Shell 捕获拦截，不应冒泡到页面监听');

    // 2) 再按一次 F1 收起并归还焦点到打开前控件。
    const closeEvent = keydown(drawerPart(host.document, '.gw-gad-input'), { key: 'F1', code: 'F1' });
    assert.equal(closeEvent.defaultPrevented, true);
    assert.equal(root.hidden, true);
    assert.equal(root.classList.contains('is-open'), false);
    assert.equal(dom.orb.getAttribute('aria-expanded'), 'false');
    assert.equal(dom.orb.classList.contains('gw-gad-orb-active'), false);
    assert.equal(host.document.activeElement, dom.pageInput, '关闭后焦点归还打开前的页面输入框');
    assert.equal(dom.pageInput.value, '页面正在编辑的内容');

    // 3) Alt+Backquote（兼容中文输入法 · 物理键位）呼出/收起，且不冒泡到页面快捷键。
    pageKeyHandler.length = 0;
    const altOpen = keydown(dom.pageInput, { key: '·', code: 'Backquote', altKey: true });
    assert.equal(altOpen.defaultPrevented, true, 'Alt+Backquote 必须被拦截');
    assert.equal(root.classList.contains('is-open'), true);
    assert.equal(pageKeyHandler.length, 0, 'Alt+Backquote 不得冒泡触发项目中心等裸反引号监听');
    const altClose = keydown(drawerPart(host.document, '.gw-gad-input'), { key: '`', code: 'Backquote', altKey: true });
    assert.equal(altClose.defaultPrevented, true);
    assert.equal(root.classList.contains('is-open'), false);
    assert.equal(host.document.activeElement, dom.pageInput);

    // 4) 无修饰裸反引号仍归页面既有快捷键，不得被抽屉劫持；组字中的 Alt+Backquote 也不触发。
    const bareBackquote = keydown(dom.pageInput, { key: '`', code: 'Backquote', altKey: false });
    assert.equal(bareBackquote.defaultPrevented, false);
    assert.equal(root.classList.contains('is-open'), false);
    assert.equal(pageKeyHandler.includes('`'), true, '裸反引号应继续冒泡给页面既有快捷键');
    const composingAlt = keydown(dom.pageInput, { key: '·', code: 'Backquote', altKey: true, isComposing: true });
    assert.equal(composingAlt.defaultPrevented, false);
    assert.equal(root.classList.contains('is-open'), false);

    // 5) 顶栏能量球点击呼出/再点收起。
    dom.orb.click();
    assert.equal(root.classList.contains('is-open'), true);
    assert.equal(dom.orb.getAttribute('aria-expanded'), 'true');
    assert.equal(host.document.activeElement, drawerPart(host.document, '.gw-gad-input'));
    await wait(5); // 让 floating-dismissal 的 rAF 聚焦调度执行完毕
    assert.equal(host.document.activeElement, drawerPart(host.document, '.gw-gad-input'), '触发器点击后的下一帧焦点仍应保持在输入框');
    dom.orb.click();
    assert.equal(root.classList.contains('is-open'), false);
    assert.equal(dom.orb.getAttribute('aria-expanded'), 'false');
    assert.equal(host.document.activeElement, dom.orb);

    // 6) 非顶栏能量球负向用例（PM 澄清第 2 条）：submit / 一键立项点火 / 顶栏非核心按钮均不得误触。
    dom.submitOrb.click();
    assert.equal(root.classList.contains('is-open'), false, '表单内提交型能量球不得呼出抽屉');
    dom.igniteOrb.click();
    assert.equal(root.classList.contains('is-open'), false, '「一键立项点火」能量球不得呼出抽屉');
    dom.topbarSubmitOrb.click();
    assert.equal(root.classList.contains('is-open'), false, '顶栏内非核心总线按钮不得呼出抽屉');

    // 7) 点击抽屉外部自动收起并还焦（GW-UI-FW-01 / dismiss: outside）。
    dom.pageInput.focus();
    keydown(dom.pageInput, { key: 'F1', code: 'F1' });
    assert.equal(root.classList.contains('is-open'), true);
    drawerPart(host.document, '.gw-gad-panel').click();
    assert.equal(root.classList.contains('is-open'), true, '点击抽屉内部不应关闭');
    dom.outside.click();
    assert.equal(root.classList.contains('is-open'), false, '点击抽屉外部空白处应收起');
    assert.equal(host.document.activeElement, dom.pageInput);

    // 8) Esc 关闭最顶层抽屉并归还焦点，不冒泡清空宿主选区/表单。
    pageKeyHandler.length = 0;
    keydown(dom.pageInput, { key: 'F1', code: 'F1' });
    const escEvent = keydown(drawerPart(host.document, '.gw-gad-input'), { key: 'Escape', code: 'Escape' });
    assert.equal(escEvent.defaultPrevented, true);
    assert.equal(root.classList.contains('is-open'), false);
    assert.equal(host.document.activeElement, dom.pageInput);
    assert.equal(dom.pageInput.value, '页面正在编辑的内容');
    assert.equal(pageKeyHandler.length, 0, 'Esc 关闭抽屉后不得继续冒泡触发宿主快捷键');

    // 9) 输入状态保持：草稿在关闭抽屉后保留，并写入 sessionStorage 供跨页冷读。
    keydown(dom.pageInput, { key: 'F1', code: 'F1' });
    const drawerInput = drawerPart(host.document, '.gw-gad-input');
    typeInto(drawerInput, '帮我检查当前项目的素材缺口');
    assert.equal(host.window.sessionStorage.getItem('gw.globalAgent.draft'), '帮我检查当前项目的素材缺口');
    keydown(drawerInput, { key: 'Escape', code: 'Escape' });
    assert.equal(root.classList.contains('is-open'), false);
    keydown(dom.pageInput, { key: 'F1', code: 'F1' });
    assert.equal(drawerPart(host.document, '.gw-gad-input').value, '帮我检查当前项目的素材缺口', '重新打开抽屉应保留草稿');
    keydown(drawerPart(host.document, '.gw-gad-input'), { key: 'Escape', code: 'Escape' });
  } finally {
    host.dispose();
  }
});

test('QIN-765 AC2/UI: 抽屉注入样式遵守黑金浮窗作用域、主题变量、724/1920 宽度自适应与 reduced-motion', async () => {
  const { host } = await bootShellHost();
  try {
    keydown(host.document.body, { key: 'F1', code: 'F1' });
    const style = host.document.querySelector('style[data-gw-global-agent-drawer]');
    assert.ok(style, '应注入 data-gw-global-agent-drawer 作用域样式');
    const css = style.textContent;
    assert.match(css, /\.gw-gad-root\{position:fixed/);
    assert.match(css, /\.gw-gad-panel\{[^}]*width:min\(440px,calc\(100vw - 24px\)\)/);
    assert.match(css, /\.gw-gad-capsules\{[^}]*flex-wrap:wrap/);
    assert.match(css, /@media \(max-width:760px\)\{\.gw-gad-root\{top:8px;right:8px;bottom:8px;\}\.gw-gad-panel\{width:calc\(100vw - 16px\);/);
    assert.match(css, /@media \(prefers-reduced-motion:reduce\)\{\.gw-gad-panel\{transition:none;/);
    assert.match(css, /var\(--sf-raised,#182532\)/);
    assert.match(css, /var\(--sf-text,#eef5f7\)/);
    assert.match(css, /var\(--sf-line-strong/);
    assert.match(css, /var\(--sf-muted/);
    assert.match(css, /var\(--sf-amber/);
    // dark 沿用黑金语义变量回退值；light 在抽屉根节点局部覆盖 --sf-* 变量（不改全局 CSS），
    // 避免 shell 页面未定义 --sf-* 时浅色主题仍落回暗色。
    assert.match(css, /:where\(html\[data-theme="light"\],html\.theme-light,body\[data-theme="light"\],body\.theme-light\) \.gw-gad-root\{[^}]*--sf-raised:#eeede8;[^}]*--sf-text:#2d302d;[^}]*--sf-primary-fill:#9bd5c0;[^}]*\}/);
    assert.match(css, /\.gw-gad-panel\{[^}]*background:var\(--sf-raised,#182532\);color:var\(--sf-text,#eef5f7\)/);
    assert.match(css, /\.gw-gad-orb-active\{[^}]*box-shadow:[^}]*outline:2px solid var\(--sf-amber,#f2c66d\)/);
    // 根节点单例复用，不重复创建。
    keydown(host.document.body, { key: 'F1', code: 'F1' });
    keydown(host.document.body, { key: 'F1', code: 'F1' });
    assert.equal(host.document.querySelectorAll('#gw-global-agent-drawer').length, 1);
    assert.equal(host.document.querySelectorAll('style[data-gw-global-agent-drawer]').length, 1);
  } finally {
    host.dispose();
  }
});

/* ------------------------------------------------------------------------- *
 * AC3 / 异步：胶囊注入与摘除、发送防重、慢等待、失败降级、取消、乱序、全屏展开
 * ------------------------------------------------------------------------- */

test('QIN-765 AC3: 上下文胶囊自动注入、点击 × 临时摘除、发送体仅含保留上下文且成功后重置', async () => {
  const { host } = await bootShellHost();
  try {
    let resolveFetch = null;
    host.fetchImpl = entry => new Promise(resolve => {
      resolveFetch = () => resolve(jsonResponse({ reply: '已收到你的请求', provider_id: 'p1', model: 'm1' }));
    });
    keydown(host.document.body, { key: 'F1', code: 'F1' });
    const labels = capsuleLabels(host.document);
    assert.deepEqual(labels, [
      '当前页：资产库',
      '当前项目：proj-alpha / EP02',
      '已选 12 项素材',
      '筛选：tab=registry',
    ]);

    // 点击胶囊 × 临时摘除「已选 12 项素材」。
    const selectedCapsule = host.document.querySelector('#gw-global-agent-drawer .gw-gad-capsule[data-capsule-key="selectedAssets"]');
    assert.ok(selectedCapsule);
    selectedCapsule.click();
    assert.equal(host.document.querySelector('#gw-global-agent-drawer .gw-gad-capsule[data-capsule-key="selectedAssets"]'), null);
    assert.deepEqual(capsuleLabels(host.document), [
      '当前页：资产库',
      '当前项目：proj-alpha / EP02',
      '筛选：tab=registry',
    ]);

    const input = drawerPart(host.document, '.gw-gad-input');
    typeInto(input, '帮我整理已选素材');
    drawerPart(host.document, '.gw-gad-send').click();
    await wait(0);
    assert.equal(host.requests.length, 1);
    assert.equal(host.requests[0].url, '/api/chat/agent');
    assert.equal(host.requests[0].method, 'POST');
    assert.equal(host.requests[0].headers['Content-Type'], 'application/json');
    const body = JSON.parse(host.requests[0].body);
    assert.equal(body.message, '帮我整理已选素材');
    assert.equal(body.stream, false);
    assert.ok(body.system_prompt.includes('当前场景上下文'));
    assert.ok(body.system_prompt.includes('"page":"资产库"'));
    assert.ok(body.system_prompt.includes('"projectId":"proj-alpha"'));
    assert.ok(body.system_prompt.includes('"episodeId":"EP02"'));
    assert.ok(body.system_prompt.includes('"tab":"registry"'));
    assert.equal(body.system_prompt.includes('selectedAssetIds'), false, '已摘除胶囊对应的上下文不得进入请求');
    assert.equal(body.system_prompt.includes('asset-01'), false);

    // 发送中：禁止重复提交并展示等待态。
    const sendButton = drawerPart(host.document, '.gw-gad-send');
    assert.equal(sendButton.disabled, true);
    assert.equal(drawerPart(host.document, '.gw-gad-status').hidden, false);
    assert.match(drawerPart(host.document, '.gw-gad-status').textContent, /正在思考/);
    drawerPart(host.document, '.gw-gad-composer').dispatchEvent(new FakeEvent('submit', { bubbles: true, cancelable: true }));
    drawerPart(host.document, '.gw-gad-send').click();
    await wait(0);
    assert.equal(host.requests.length, 1, '发送中重复提交必须被拦截');

    resolveFetch();
    await wait(5);
    const messages = host.document.querySelectorAll('#gw-global-agent-drawer .gw-gad-msg');
    assert.equal(messages.length, 2);
    assert.equal(messages[0].textContent, '帮我整理已选素材');
    assert.equal(messages[1].textContent, '已收到你的请求');
    assert.equal(messages[1].getAttribute('data-status'), 'done');
    assert.equal(sendButton.disabled, false);
    assert.equal(drawerPart(host.document, '.gw-gad-status').hidden, true);
    assert.equal(input.value, '');
    // 发送成功后重置摘除状态，胶囊恢复自动注入。
    assert.deepEqual(capsuleLabels(host.document), [
      '当前页：资产库',
      '当前项目：proj-alpha / EP02',
      '已选 12 项素材',
      '筛选：tab=registry',
    ]);
  } finally {
    host.dispose();
  }
});

test('QIN-765 异步-慢: 300ms / 2000ms 延迟下保持等待态且不提前标已就绪，结束后正确渲染', async () => {
  const { host } = await bootShellHost();
  try {
    for (const delay of [300, 2000]) {
      host.fetchImpl = () => new Promise(resolve => {
        setTimeout(() => resolve(jsonResponse({ reply: `延迟 ${delay}ms 的回复` })), delay);
      });
      keydown(host.document.body, { key: 'F1', code: 'F1' });
      const input = drawerPart(host.document, '.gw-gad-input');
      const sendButton = drawerPart(host.document, '.gw-gad-send');
      const status = drawerPart(host.document, '.gw-gad-status');
      typeInto(input, `慢请求 ${delay}ms`);
      sendButton.click();
      await wait(Math.min(120, Math.floor(delay / 2)));
      assert.equal(sendButton.disabled, true, `${delay}ms 档位发送中必须保持禁用防重`);
      assert.equal(status.hidden, false, `${delay}ms 档位等待态必须可见`);
      const pendingMessages = host.document.querySelectorAll('#gw-global-agent-drawer .gw-gad-msg');
      assert.equal(pendingMessages[pendingMessages.length - 1].getAttribute('data-status'), 'pending');
      await wait(delay);
      const messages = host.document.querySelectorAll('#gw-global-agent-drawer .gw-gad-msg');
      const last = messages[messages.length - 1];
      assert.equal(last.textContent, `延迟 ${delay}ms 的回复`);
      assert.equal(last.getAttribute('data-status'), 'done');
      assert.equal(sendButton.disabled, false);
      assert.equal(status.hidden, true);
      keydown(drawerPart(host.document, '.gw-gad-input'), { key: 'Escape', code: 'Escape' });
    }
  } finally {
    host.dispose();
  }
});

test('QIN-765 异步-失败: 服务端未配置/报错展示清晰降级提示并保留用户草稿，不崩溃宿主页面', async () => {
  const { host, dom } = await bootShellHost();
  try {
    host.fetchImpl = async () => jsonResponse({
      detail: { code: 'CHAT_PROVIDER_NOT_CONFIGURED', message: '尚未配置可用模型' },
    }, 503);
    keydown(dom.pageInput, { key: 'F1', code: 'F1' });
    const input = drawerPart(host.document, '.gw-gad-input');
    typeInto(input, '这条消息失败后应保留');
    drawerPart(host.document, '.gw-gad-send').click();
    await wait(10);
    const errorBox = drawerPart(host.document, '.gw-gad-error');
    assert.equal(errorBox.hidden, false);
    assert.match(errorBox.textContent, /尚未配置可用模型/);
    assert.match(errorBox.textContent, /CHAT_PROVIDER_NOT_CONFIGURED/);
    assert.equal(input.value, '这条消息失败后应保留', '失败后应恢复用户草稿');
    assert.equal(host.window.sessionStorage.getItem('gw.globalAgent.draft'), '这条消息失败后应保留');
    const assistantMessage = host.document.querySelector('#gw-global-agent-drawer .gw-gad-msg--assistant');
    assert.equal(assistantMessage.getAttribute('data-status'), 'error');
    assert.match(assistantMessage.textContent, /尚未配置可用模型/);
    assert.equal(drawerPart(host.document, '.gw-gad-send').disabled, false);
    // 宿主页面仍可继续编辑与开关抽屉。
    dom.pageInput.focus();
    keydown(dom.pageInput, { key: 'Escape', code: 'Escape' });
    keydown(dom.pageInput, { key: 'F1', code: 'F1' });
    assert.equal(drawerRoot(host.document).classList.contains('is-open'), true);
  } finally {
    host.dispose();
  }
});

test('QIN-765 异步-取消/乱序: 关闭抽屉中止在途请求并保留草稿，迟到回包不污染重开后的状态，轮次按序渲染', async () => {
  const { host, dom } = await bootShellHost();
  try {
    const pending = [];
    host.fetchImpl = entry => new Promise((resolve, reject) => {
      pending.push({ entry, resolve, reject });
    });
    keydown(dom.pageInput, { key: 'F1', code: 'F1' });
    const input = drawerPart(host.document, '.gw-gad-input');
    typeInto(input, '在途请求会被取消');
    drawerPart(host.document, '.gw-gad-send').click();
    await wait(0);
    assert.equal(pending.length, 1);
    assert.equal(pending[0].entry.signal.aborted, false);
    // 关闭抽屉：中止在途请求、保留已输入草稿与消息记录。
    keydown(drawerPart(host.document, '.gw-gad-input'), { key: 'Escape', code: 'Escape' });
    assert.equal(pending[0].entry.signal.aborted, true, '关闭抽屉必须中止在途请求');
    assert.equal(drawerRoot(host.document).classList.contains('is-open'), false);
    // 迟到的旧回包不得写入重新打开的抽屉。
    pending[0].resolve(jsonResponse({ reply: '迟到的旧回复不应出现' }));
    await wait(10);
    keydown(dom.pageInput, { key: 'F1', code: 'F1' });
    const reopenedText = host.document.querySelector('#gw-global-agent-drawer .gw-gad-messages').textContent;
    assert.equal(reopenedText.includes('迟到的旧回复不应出现'), false, '迟到回包不得污染后续打开状态');
    assert.equal(drawerPart(host.document, '.gw-gad-send').disabled, false);
    // 新请求正常发送并按轮次顺序渲染。
    typeInto(drawerPart(host.document, '.gw-gad-input'), '第二轮正常消息');
    drawerPart(host.document, '.gw-gad-send').click();
    await wait(0);
    assert.equal(pending.length, 2);
    pending[1].resolve(jsonResponse({ reply: '第二轮回复' }));
    await wait(10);
    const turns = host.document.querySelectorAll('#gw-global-agent-drawer .gw-gad-msg');
    const assistantTurns = turns.filter(node => node.classList.contains('gw-gad-msg--assistant'));
    assert.equal(assistantTurns[assistantTurns.length - 1].textContent, '第二轮回复');
    assert.equal(assistantTurns[assistantTurns.length - 1].getAttribute('data-status'), 'done');
    // 关闭抽屉保留未发送草稿（草稿镜像到 sessionStorage）。
    keydown(drawerPart(host.document, '.gw-gad-input'), { key: 'Escape', code: 'Escape' });
    typeInto(drawerPart(host.document, '.gw-gad-input'), '未发送草稿');
    keydown(drawerPart(host.document, '.gw-gad-input'), { key: 'Escape', code: 'Escape' });
    keydown(dom.pageInput, { key: 'F1', code: 'F1' });
    assert.equal(drawerPart(host.document, '.gw-gad-input').value, '未发送草稿');
  } finally {
    host.dispose();
  }
});

test('QIN-765 AC2/持久化-冷读: 「全屏展开」携带 sessionStorage 活跃会话 ID 与 project_id 直达 agents.html', async () => {
  const { host } = await bootShellHost();
  try {
    keydown(host.document.body, { key: 'F1', code: 'F1' });
    const expand = drawerPart(host.document, '.gw-gad-expand');
    assert.equal(expand.textContent, '全屏展开');
    expand.click();
    assert.equal(host.assignedUrls.length, 1);
    const assigned = host.assignedUrls[0].raw;
    assert.match(assigned, /^\/static\/pages\/agents\.html\?session_id=gw-agent-[A-Za-z0-9_-]+&project_id=proj-alpha$/);
    const sessionId = host.window.sessionStorage.getItem('gw.globalAgent.sessionId');
    assert.ok(sessionId && /^[A-Za-z0-9._-]{1,128}$/.test(sessionId));
    assert.equal(assigned.includes(`session_id=${encodeURIComponent(sessionId)}`), true);

    // 冷读：新页面加载时从 sessionStorage 恢复同一会话 ID 与草稿。
    host.dispose();
    const coldHost = await bootShellHost({
      sessionSeed: {
        'gw.globalAgent.sessionId': 'gw-agent-seeded-001',
        'gw.globalAgent.draft': '冷启动恢复的草稿',
      },
    });
    try {
      keydown(coldHost.host.document.body, { key: 'F1', code: 'F1' });
      const coldInput = drawerPart(coldHost.host.document, '.gw-gad-input');
      assert.equal(coldInput.value, '冷启动恢复的草稿');
      drawerPart(coldHost.host.document, '.gw-gad-expand').click();
      assert.equal(
        coldHost.host.assignedUrls[0].raw,
        '/static/pages/agents.html?session_id=gw-agent-seeded-001&project_id=proj-alpha',
      );
    } finally {
      coldHost.host.dispose();
    }
  } finally {
    host.dispose();
  }
});

/* ------------------------------------------------------------------------- *
 * R1 返工：资产库 iframe 上下文桥接动态刷新 + 跨帧键盘/指针链路
 * ------------------------------------------------------------------------- */

test('QIN-765 R1 AC1/AC3: 资产库 iframe 桥接动态推送、缓存非空仍节流拉取、来源校验与胶囊实时刷新', async () => {
  const host = await createHost({ pathname: '/static/pages/assets.html' });
  try {
    const dom = buildShellPage(host.document);
    const frame = createAssetFrame(host);
    dom.main.appendChild(frame);
    const frameState = {
      snapshot: {
        page: '资产库',
        projectId: null,
        episodeId: null,
        stage: null,
        selectedAssetIds: [],
        selectedNodeIds: [],
        activeTaskIds: [],
        filters: { tab: 'registry' },
      },
    };
    const requests = [];
    frame._onPostMessage = (data, targetOrigin) => {
      if (data?.type !== 'gw:asset-context-request') return;
      requests.push({ data, targetOrigin });
      const snapshot = JSON.parse(JSON.stringify(frameState.snapshot));
      queueMicrotask(() => {
        host.window.dispatchEvent(new FakeEvent('message', {
          origin: 'http://127.0.0.1:2077',
          source: frame.contentWindow,
          data: { type: 'gw:asset-context', snapshot },
        }));
      });
    };
    globalThis.WorkbenchShortcuts = { bind() {} };
    globalThis.GWOmnibar = { init() {} };
    globalThis.__gwContextProviderQueue = [];
    await importFreshScript(SCRIPT.shell);
    await host.flushScripts();
    const provider = globalThis.GWContextProvider;

    // 首次读取：无缓存 -> 发起拉取；响应到达后快照更新。
    const first = provider.getSnapshot();
    assert.equal(first.page, '资产库');
    assert.equal(requests.length, 1, '首次读取应发起一次桥接拉取');
    assert.equal(requests[0].targetOrigin, 'http://127.0.0.1:2077');
    await wait(0);
    assert.deepEqual(provider.getSnapshot().filters, { tab: 'registry' });

    // 打开抽屉：胶囊来自 iframe 首帧快照。
    keydown(host.document.body, { key: 'F1', code: 'F1' });
    assert.deepEqual(capsuleLabels(host.document), ['当前页：资产库', '筛选：tab=registry']);

    // iframe 内切 tab + 勾选素材后主动推送：快照与抽屉胶囊实时刷新。
    frameState.snapshot = {
      ...frameState.snapshot,
      selectedAssetIds: ['wf-1', 'wf-2'],
      filters: { tab: 'workflows' },
    };
    frame._postToParent({ type: 'gw:asset-context', snapshot: frameState.snapshot });
    const pushed = provider.getSnapshot();
    assert.deepEqual(pushed.filters, { tab: 'workflows' });
    assert.deepEqual(pushed.selectedAssetIds, ['wf-1', 'wf-2']);
    assert.deepEqual(capsuleLabels(host.document), ['当前页：资产库', '已选 2 项素材', '筛选：tab=workflows']);

    // 同源但非 iframe 来源 / 跨源消息都必须被拒绝，不得污染单一真源。
    host.window.dispatchEvent(new FakeEvent('message', {
      origin: 'http://127.0.0.1:2077',
      source: new FakeWindow(),
      data: { type: 'gw:asset-context', snapshot: { selectedAssetIds: ['forged-source'], filters: { tab: 'evil' } } },
    }));
    host.window.dispatchEvent(new FakeEvent('message', {
      origin: 'https://evil.example',
      source: frame.contentWindow,
      data: { type: 'gw:asset-context', snapshot: { selectedAssetIds: ['forged-origin'], filters: { tab: 'evil' } } },
    }));
    assert.deepEqual(provider.getSnapshot().selectedAssetIds, ['wf-1', 'wf-2']);
    assert.deepEqual(provider.getSnapshot().filters, { tab: 'workflows' });

    // 缓存非空时父页仍节流拉取：推送丢失后，下一次读取通过 300ms 节流请求纠正缓存。
    await wait(330);
    frameState.snapshot = {
      ...frameState.snapshot,
      selectedAssetIds: ['prompt-7'],
      filters: { tab: 'prompts' },
    };
    const beforeRequests = requests.length;
    for (let index = 0; index < 6; index += 1) provider.getSnapshot();
    assert.equal(requests.length - beforeRequests, 1, '连续高频读取只能触发一次节流请求');
    await wait(0);
    const pulled = provider.getSnapshot();
    assert.deepEqual(pulled.filters, { tab: 'prompts' }, '缓存非空时也必须能通过拉取拿到 iframe 最新状态');
    assert.deepEqual(pulled.selectedAssetIds, ['prompt-7']);
    assert.deepEqual(capsuleLabels(host.document), ['当前页：资产库', '已选 1 项素材', '筛选：tab=prompts']);
    assert.equal(requests.length - beforeRequests, 1, '响应回写引发的读取不得突破 300ms 节流');
  } finally {
    host.dispose();
  }
});

test('QIN-765 R1 AC2/AC4: 焦点位于同源 iframe 内时 F1 / Alt+Backquote / Esc / 外部指针链路与跨帧还焦', async () => {
  const host = await createHost({ pathname: '/static/pages/assets.html' });
  try {
    const dom = buildShellPage(host.document);
    const frame = createAssetFrame(host, { deliverToChild: true });
    dom.main.appendChild(frame);
    const { state, inner } = installFakeEmbeddedAgentBridge(host, frame);
    globalThis.WorkbenchShortcuts = { bind() {} };
    globalThis.GWOmnibar = { init() {} };
    globalThis.__gwContextProviderQueue = [];
    await importFreshScript(SCRIPT.shell);
    await host.flushScripts();
    const drawer = globalThis.GlobalAgentDrawer;

    // 真实点击/聚焦 iframe 内元素：父文档 activeElement 指向 iframe，iframe 内记录具体控件。
    inner.focus();
    assert.equal(host.document.activeElement, frame);
    assert.equal(frame.contentDocument.activeElement, inner);

    // 1) iframe 内 F1：阻止默认帮助页、呼出抽屉并把焦点交给抽屉输入框。
    const f1 = keydown(inner, { key: 'F1', code: 'F1' });
    assert.equal(f1.defaultPrevented, true, 'iframe 内 F1 必须被拦截');
    assert.equal(drawer.isOpen(), true, 'iframe 内 F1 应呼出抽屉');
    assert.equal(host.document.activeElement, drawerPart(host.document, '.gw-gad-input'));
    assert.equal(dom.orb.getAttribute('aria-expanded'), 'true');
    assert.equal(state.open, true, '抽屉打开应把状态同步给 iframe');

    // 2) 再按 F1 收起并还焦到 iframe 内触发前控件。
    const closeF1 = keydown(drawerPart(host.document, '.gw-gad-input'), { key: 'F1', code: 'F1' });
    assert.equal(closeF1.defaultPrevented, true);
    assert.equal(drawer.isOpen(), false);
    assert.equal(frame.contentDocument.activeElement, inner, '关闭后焦点应回到 iframe 内原控件');
    assert.equal(host.document.activeElement, frame);
    assert.equal(state.open, false);

    // 3) iframe 内 Alt+Backquote 呼出；焦点留在 iframe 内时 Esc 收起并还焦。
    inner.focus();
    const alt = keydown(inner, { key: '·', code: 'Backquote', altKey: true });
    assert.equal(alt.defaultPrevented, true, 'iframe 内 Alt+Backquote 必须被拦截');
    assert.equal(drawer.isOpen(), true);
    assert.equal(state.open, true);
    inner.focus();
    const esc = keydown(inner, { key: 'Escape', code: 'Escape' });
    assert.equal(esc.defaultPrevented, true, '抽屉打开时 iframe 内 Esc 必须被拦截');
    assert.equal(drawer.isOpen(), false, '抽屉打开时 iframe 内 Esc 应收起抽屉');
    assert.equal(frame.contentDocument.activeElement, inner, 'Esc 关闭后焦点应回到 iframe 内原控件');
    assert.equal(state.open, false);

    // 4) 抽屉打开时在 iframe 内按下指针：关闭抽屉且外部点击不穿透 iframe 内容。
    inner.focus();
    keydown(inner, { key: 'F1', code: 'F1' });
    assert.equal(drawer.isOpen(), true);
    inner.focus();
    const pointer = new FakeEvent('pointerdown', { bubbles: true, cancelable: true });
    inner.dispatchEvent(pointer);
    assert.equal(pointer.defaultPrevented, true);
    assert.equal(drawer.isOpen(), false, 'iframe 内按下指针应关闭抽屉');
    const click = new FakeEvent('click', { bubbles: true, cancelable: true });
    inner.dispatchEvent(click);
    assert.equal(click.defaultPrevented, true, '外部点击应被消费，不穿透 iframe 内容');
    assert.equal(state.clicks, 0);

    // 5) 跨源 / 非 iframe 来源消息必须被拒绝，不得远程操控抽屉。
    host.window.dispatchEvent(new FakeEvent('message', {
      origin: 'https://evil.example',
      source: frame.contentWindow,
      data: { type: 'gw:global-agent-key', action: 'toggle', key: 'F1' },
    }));
    assert.equal(drawer.isOpen(), false, '跨源键盘桥消息必须被忽略');
    host.window.dispatchEvent(new FakeEvent('message', {
      origin: 'http://127.0.0.1:2077',
      source: new FakeWindow(),
      data: { type: 'gw:global-agent-key', action: 'toggle', key: 'F1' },
    }));
    assert.equal(drawer.isOpen(), false, '非 iframe 来源消息必须被忽略');

    // 6) iframe 重新加载后主动询问抽屉状态，父页回传当前开合状态。
    inner.focus();
    keydown(inner, { key: 'F1', code: 'F1' });
    assert.equal(drawer.isOpen(), true);
    frame._posted.length = 0;
    frame._postToParent({ type: 'gw:global-agent-state-request' });
    assert.equal(
      frame._posted.some(message => message.data?.type === 'gw:global-agent-state' && message.data.open === true),
      true,
      '父页应回复 iframe 当前抽屉状态',
    );
    keydown(drawerPart(host.document, '.gw-gad-input'), { key: 'Escape', code: 'Escape' });
    assert.equal(drawer.isOpen(), false);

    // 7) iframe 卸载后旧 source 的消息不再生效。
    frame.remove();
    host.window.dispatchEvent(new FakeEvent('message', {
      origin: 'http://127.0.0.1:2077',
      source: frame.contentWindow,
      data: { type: 'gw:global-agent-key', action: 'toggle', key: 'F1' },
    }));
    assert.equal(drawer.isOpen(), false, '已卸载 iframe 的旧 source 消息必须被忽略');
  } finally {
    host.dispose();
  }
});
