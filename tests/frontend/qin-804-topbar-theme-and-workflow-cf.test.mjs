/**
 * QIN-804（GitHub #1160）：顶栏 CF 启停开关移至工作流工具栏（任务面板右侧），
 * 原位替换为全局主题切换按钮。
 *
 * 契约护栏：
 * - 完整加载未切片的 `web/js/core/theme.js` 与 `web/js/core/workbench-shell.js`；
 * - 基于真实页面 HTML（`index.html`、`workflow.html`、`settings.html`）解析 DOM 树；
 * - 全程经由真实 `init()` / `popstate` SPA 切页 / DOM `click` 冒泡链路驱动，无源码切片与 CSS 正则。
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { runInNewContext } from 'node:vm';

const root = new URL('../../', import.meta.url);
const read = rel => readFileSync(new URL(rel, root), 'utf8');

const themeSource = read('web/js/core/theme.js');
const shellSource = read('web/js/core/workbench-shell.js');
const indexHtml = read('web/pages/index.html');
const workflowHtml = read('web/pages/workflow.html');
const settingsHtml = read('web/pages/settings.html');

const VOID_TAGS = new Set([
  'area', 'base', 'br', 'col', 'embed', 'hr', 'img', 'input',
  'link', 'meta', 'param', 'source', 'track', 'wbr'
]);

function decodeEntities(text) {
  return String(text || '')
    .replace(/&quot;/g, '"')
    .replace(/&#39;|&apos;/g, "'")
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&amp;/g, '&');
}

function camelToKebab(prop) {
  return String(prop).replace(/[A-Z]/g, ch => `-${ch.toLowerCase()}`);
}

function kebabToCamel(name) {
  return String(name).replace(/-([a-z])/g, (_, ch) => ch.toUpperCase());
}

class MiniStyle {
  constructor() {
    this._props = new Map();
    this.cssText = '';
  }
  setProperty(name, value) {
    this._props.set(String(name), String(value));
  }
  getPropertyValue(name) {
    return this._props.get(String(name)) || '';
  }
  removeProperty(name) {
    this._props.delete(String(name));
  }
}

class MiniClassList {
  constructor(el) {
    this._el = el;
  }
  _set() {
    const raw = this._el._attrs.get('class') || '';
    return new Set(raw.trim() ? raw.trim().split(/\s+/) : []);
  }
  _commit(set) {
    if (set.size === 0) this._el._attrs.delete('class');
    else this._el._attrs.set('class', [...set].join(' '));
  }
  add(...names) {
    const s = this._set();
    for (const n of names) if (n) s.add(String(n));
    this._commit(s);
  }
  remove(...names) {
    const s = this._set();
    for (const n of names) s.delete(String(n));
    this._commit(s);
  }
  contains(name) {
    return this._set().has(String(name));
  }
  toggle(name, force) {
    const s = this._set();
    const key = String(name);
    if (typeof force === 'boolean') {
      if (force) s.add(key);
      else s.delete(key);
      this._commit(s);
      return force;
    }
    if (s.has(key)) {
      s.delete(key);
      this._commit(s);
      return false;
    }
    s.add(key);
    this._commit(s);
    return true;
  }
}

class MiniNode {
  constructor(nodeType, ownerDocument) {
    this.nodeType = nodeType;
    this.ownerDocument = ownerDocument;
    this.parentNode = null;
    this.childNodes = [];
    this._listeners = new Map();
  }
  get isConnected() {
    let cur = this;
    while (cur) {
      if (cur === this.ownerDocument) return true;
      cur = cur.parentNode;
    }
    return false;
  }
  get children() {
    return this.childNodes.filter(n => n.nodeType === 1);
  }
  get firstChild() {
    return this.childNodes[0] || null;
  }
  get firstElementChild() {
    return this.children[0] || null;
  }
  get lastElementChild() {
    const els = this.children;
    return els.length ? els[els.length - 1] : null;
  }
  get nextSibling() {
    if (!this.parentNode) return null;
    const idx = this.parentNode.childNodes.indexOf(this);
    return idx >= 0 ? (this.parentNode.childNodes[idx + 1] || null) : null;
  }
  get nextElementSibling() {
    if (!this.parentNode) return null;
    const els = this.parentNode.children;
    const idx = els.indexOf(this);
    return idx >= 0 ? (els[idx + 1] || null) : null;
  }
  get previousElementSibling() {
    if (!this.parentNode) return null;
    const els = this.parentNode.children;
    const idx = els.indexOf(this);
    return idx > 0 ? els[idx - 1] : null;
  }
  appendChild(node) {
    if (!node) return node;
    if (node.parentNode) node.remove();
    node.parentNode = this;
    if (this.ownerDocument) setOwnerRecursive(node, this.ownerDocument);
    this.childNodes.push(node);
    if (node.nodeType === 1 && node.tagName === 'SCRIPT' && node.src && typeof node.onload === 'function') {
      queueMicrotask(() => node.onload?.());
    }
    return node;
  }
  append(...nodes) {
    for (const n of nodes) {
      if (typeof n === 'string') this.appendChild(new MiniText(n, this.ownerDocument));
      else if (n) this.appendChild(n);
    }
  }
  insertBefore(node, refNode) {
    if (!refNode) return this.appendChild(node);
    if (node.parentNode) node.remove();
    const idx = this.childNodes.indexOf(refNode);
    if (idx < 0) return this.appendChild(node);
    node.parentNode = this;
    if (this.ownerDocument) setOwnerRecursive(node, this.ownerDocument);
    this.childNodes.splice(idx, 0, node);
    return node;
  }
  remove() {
    if (!this.parentNode) return;
    const idx = this.parentNode.childNodes.indexOf(this);
    if (idx >= 0) this.parentNode.childNodes.splice(idx, 1);
    this.parentNode = null;
  }
  replaceWith(...nodes) {
    if (!this.parentNode) return;
    const parent = this.parentNode;
    const ref = this.nextSibling;
    this.remove();
    for (const n of nodes) {
      if (n) parent.insertBefore(n, ref);
    }
  }
  replaceChildren(...nodes) {
    for (const c of [...this.childNodes]) c.remove();
    this.append(...nodes);
  }
  after(...nodes) {
    if (!this.parentNode) return;
    const parent = this.parentNode;
    const ref = this.nextSibling;
    for (const n of nodes) {
      if (n) parent.insertBefore(n, ref);
    }
  }
  contains(target) {
    let cur = target;
    while (cur) {
      if (cur === this) return true;
      cur = cur.parentNode;
    }
    return false;
  }
  addEventListener(type, fn, opts) {
    const capture = typeof opts === 'boolean' ? opts : Boolean(opts?.capture);
    const once = typeof opts === 'object' && Boolean(opts?.once);
    if (!this._listeners.has(type)) this._listeners.set(type, []);
    this._listeners.get(type).push({ fn, capture, once });
  }
  removeEventListener(type, fn, opts) {
    const capture = typeof opts === 'boolean' ? opts : Boolean(opts?.capture);
    const list = this._listeners.get(type);
    if (!list) return;
    this._listeners.set(type, list.filter(item => !(item.fn === fn && item.capture === capture)));
  }
  dispatchEvent(event) {
    const evt = typeof event === 'string' ? { type: event } : event;
    if (!evt.target) evt.target = this;
    if (typeof evt.preventDefault !== 'function') {
      evt.defaultPrevented = false;
      evt.preventDefault = () => { evt.defaultPrevented = true; };
    }
    if (typeof evt.stopPropagation !== 'function') {
      evt._stopped = false;
      evt.stopPropagation = () => { evt._stopped = true; };
    }
    if (typeof evt.stopImmediatePropagation !== 'function') {
      evt._immediateStopped = false;
      evt.stopImmediatePropagation = () => { evt._stopped = true; evt._immediateStopped = true; };
    }
    const path = [];
    let cur = this;
    while (cur) {
      path.push(cur);
      cur = cur.parentNode;
    }
    // Capture phase (top-down, excluding target)
    for (let i = path.length - 1; i >= 1; i -= 1) {
      if (evt._stopped) break;
      invokeListeners(path[i], evt, true);
    }
    // Target phase
    if (!evt._stopped) {
      invokeListeners(this, evt, null);
    }
    // Bubble phase (bottom-up, excluding target)
    const bubbles = evt.bubbles !== false;
    if (bubbles) {
      for (let i = 1; i < path.length; i += 1) {
        if (evt._stopped) break;
        invokeListeners(path[i], evt, false);
      }
    }
    return !evt.defaultPrevented;
  }
}

function invokeListeners(node, evt, captureFilter) {
  const list = node._listeners.get(evt.type);
  if (!list || !list.length) return;
  for (const item of [...list]) {
    if (evt._immediateStopped) break;
    if (captureFilter !== null && item.capture !== captureFilter) continue;
    evt.currentTarget = node;
    if (item.once) node.removeEventListener(evt.type, item.fn, item.capture);
    item.fn.call(node, evt);
  }
}

function setOwnerRecursive(node, doc) {
  node.ownerDocument = doc;
  for (const c of node.childNodes) setOwnerRecursive(c, doc);
}

class MiniText extends MiniNode {
  constructor(text, ownerDocument) {
    super(3, ownerDocument);
    this.textContent = String(text ?? '');
  }
  cloneNode() {
    return new MiniText(this.textContent, this.ownerDocument);
  }
}

class MiniElement extends MiniNode {
  constructor(tagName, ownerDocument) {
    super(1, ownerDocument);
    this.tagName = String(tagName).toUpperCase();
    this._attrs = new Map();
    this.style = new MiniStyle();
    this.classList = new MiniClassList(this);
    this.dataset = new Proxy({}, {
      get: (_, prop) => {
        if (typeof prop !== 'string') return undefined;
        return this._attrs.get(`data-${camelToKebab(prop)}`);
      },
      set: (_, prop, value) => {
        if (typeof prop !== 'string') return true;
        this._attrs.set(`data-${camelToKebab(prop)}`, String(value));
        return true;
      },
      deleteProperty: (_, prop) => {
        if (typeof prop !== 'string') return true;
        this._attrs.delete(`data-${camelToKebab(prop)}`);
        return true;
      },
      ownKeys: () => [...this._attrs.keys()]
        .filter(k => k.startsWith('data-'))
        .map(k => kebabToCamel(k.slice(5))),
      getOwnPropertyDescriptor: (_, prop) => {
        if (typeof prop !== 'string') return undefined;
        const val = this._attrs.get(`data-${camelToKebab(prop)}`);
        return val === undefined ? undefined : { enumerable: true, configurable: true, value: val };
      }
    });
  }
  get attributes() {
    return [...this._attrs.entries()].map(([name, value]) => ({ name, value }));
  }
  getAttribute(name) {
    const key = String(name).toLowerCase();
    return this._attrs.has(key) ? this._attrs.get(key) : null;
  }
  setAttribute(name, value) {
    this._attrs.set(String(name).toLowerCase(), String(value));
  }
  removeAttribute(name) {
    this._attrs.delete(String(name).toLowerCase());
  }
  hasAttribute(name) {
    return this._attrs.has(String(name).toLowerCase());
  }
  get id() { return this.getAttribute('id') || ''; }
  set id(v) { this.setAttribute('id', v); }
  get className() { return this.getAttribute('class') || ''; }
  set className(v) { this.setAttribute('class', v); }
  get title() { return this.getAttribute('title') || ''; }
  set title(v) { this.setAttribute('title', v); }
  get type() { return this.getAttribute('type') || ''; }
  set type(v) { this.setAttribute('type', v); }
  get href() {
    const raw = this.getAttribute('href') || '';
    if (!raw) return '';
    try {
      return new URL(raw, this.ownerDocument?.baseURI || 'http://127.0.0.1:2077/static/pages/index.html').href;
    } catch (_) {
      return raw;
    }
  }
  set href(v) { this.setAttribute('href', v); }
  get src() { return this.getAttribute('src') || ''; }
  set src(v) { this.setAttribute('src', v); }
  get disabled() { return this.hasAttribute('disabled'); }
  set disabled(v) { if (v) this.setAttribute('disabled', ''); else this.removeAttribute('disabled'); }
  get hidden() { return this.hasAttribute('hidden'); }
  set hidden(v) { if (v) this.setAttribute('hidden', ''); else this.removeAttribute('hidden'); }
  get textContent() {
    return this.childNodes.map(c => c.textContent || '').join('');
  }
  set textContent(v) {
    this.childNodes = [];
    if (v !== null && v !== undefined && String(v).length > 0) {
      this.appendChild(new MiniText(String(v), this.ownerDocument));
    }
  }
  get innerHTML() {
    return this.childNodes.map(serializeNode).join('');
  }
  set innerHTML(html) {
    this.childNodes = [];
    const parsed = parseHtmlFragment(String(html ?? ''), this.ownerDocument);
    for (const node of parsed) this.appendChild(node);
  }
  cloneNode(deep = false) {
    const copy = new MiniElement(this.tagName, this.ownerDocument);
    for (const [k, v] of this._attrs.entries()) copy._attrs.set(k, v);
    if (deep) {
      for (const c of this.childNodes) copy.appendChild(c.cloneNode(true));
    }
    return copy;
  }
  matches(selector, scopeRoot = null) {
    return matchesSelectorList(this, selector, scopeRoot);
  }
  closest(selector) {
    let cur = this;
    while (cur && cur.nodeType === 1) {
      if (cur.matches(selector)) return cur;
      cur = cur.parentNode;
    }
    return null;
  }
  querySelector(selector) {
    return queryAll(this, selector)[0] || null;
  }
  querySelectorAll(selector) {
    return queryAll(this, selector);
  }
  click() {
    if (this.disabled) return;
    this.dispatchEvent({ type: 'click', button: 0, bubbles: true });
  }
  focus() {
    if (this.ownerDocument) this.ownerDocument.activeElement = this;
  }
}

function serializeNode(node) {
  if (node.nodeType === 3) return node.textContent;
  const tag = node.tagName.toLowerCase();
  const attrs = [...node._attrs.entries()]
    .map(([k, v]) => (v === '' ? ` ${k}` : ` ${k}="${String(v).replace(/"/g, '&quot;')}"`))
    .join('');
  if (VOID_TAGS.has(tag)) return `<${tag}${attrs}>`;
  return `<${tag}${attrs}>${node.innerHTML}</${tag}>`;
}

function parseAttributes(attrStr) {
  const attrs = new Map();
  const re = /([^\s=/>]+)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'=<>`]+)))?/g;
  let m;
  while ((m = re.exec(attrStr)) !== null) {
    const name = m[1].toLowerCase();
    const val = m[2] ?? m[3] ?? m[4] ?? '';
    attrs.set(name, decodeEntities(val));
  }
  return attrs;
}

function parseHtmlFragment(html, ownerDocument) {
  const rootNode = new MiniElement('fragment', ownerDocument);
  const stack = [rootNode];
  const src = String(html || '');
  let pos = 0;

  while (pos < src.length) {
    const lt = src.indexOf('<', pos);
    if (lt < 0) {
      const text = src.slice(pos);
      if (text) stack[stack.length - 1].appendChild(new MiniText(decodeEntities(text), ownerDocument));
      break;
    }
    if (lt > pos) {
      stack[stack.length - 1].appendChild(new MiniText(decodeEntities(src.slice(pos, lt)), ownerDocument));
    }
    if (src.startsWith('<!--', lt)) {
      const endComment = src.indexOf('-->', lt + 4);
      pos = endComment < 0 ? src.length : endComment + 3;
      continue;
    }
    if (src.slice(lt, lt + 9).toLowerCase() === '<!doctype') {
      const gt = src.indexOf('>', lt + 9);
      pos = gt < 0 ? src.length : gt + 1;
      continue;
    }
    if (src.startsWith('</', lt)) {
      const gt = src.indexOf('>', lt + 2);
      if (gt < 0) break;
      const closeTag = src.slice(lt + 2, gt).trim().toUpperCase();
      for (let i = stack.length - 1; i >= 1; i -= 1) {
        if (stack[i].tagName === closeTag) {
          stack.length = i;
          break;
        }
      }
      pos = gt + 1;
      continue;
    }
    // Find closing '>' outside quoted attribute values
    let gt = lt + 1;
    let quote = null;
    while (gt < src.length) {
      const ch = src[gt];
      if (quote) {
        if (ch === quote) quote = null;
      } else if (ch === '"' || ch === "'") {
        quote = ch;
      } else if (ch === '>') {
        break;
      }
      gt += 1;
    }
    if (gt >= src.length) break;
    const inner = src.slice(lt + 1, gt).trim();
    const selfClosing = inner.endsWith('/');
    const cleaned = selfClosing ? inner.slice(0, -1).trim() : inner;
    const spaceIdx = cleaned.search(/\s/);
    const tagRaw = spaceIdx < 0 ? cleaned : cleaned.slice(0, spaceIdx);
    const attrStr = spaceIdx < 0 ? '' : cleaned.slice(spaceIdx + 1);
    const tagLower = tagRaw.toLowerCase();
    if (!tagLower || !/^[a-z][a-z0-9:-]*$/i.test(tagLower)) {
      pos = gt + 1;
      continue;
    }
    const el = new MiniElement(tagLower, ownerDocument);
    for (const [k, v] of parseAttributes(attrStr).entries()) el._attrs.set(k, v);
    stack[stack.length - 1].appendChild(el);

    if (tagLower === 'script' || tagLower === 'style') {
      const closeRe = new RegExp(`</${tagLower}\\s*>`, 'i');
      const rest = src.slice(gt + 1);
      const match = closeRe.exec(rest);
      if (match) {
        el.appendChild(new MiniText(rest.slice(0, match.index), ownerDocument));
        pos = gt + 1 + match.index + match[0].length;
      } else {
        el.appendChild(new MiniText(rest, ownerDocument));
        pos = src.length;
      }
      continue;
    }

    if (!selfClosing && !VOID_TAGS.has(tagLower)) {
      stack.push(el);
    }
    pos = gt + 1;
  }

  for (const child of rootNode.childNodes) child.parentNode = null;
  return rootNode.childNodes;
}

function splitTopLevel(selector, delimiter) {
  const parts = [];
  let buf = '';
  let bracket = 0;
  let paren = 0;
  let quote = null;
  for (let i = 0; i < selector.length; i += 1) {
    const ch = selector[i];
    if (quote) {
      buf += ch;
      if (ch === quote) quote = null;
      continue;
    }
    if (ch === '"' || ch === "'") { quote = ch; buf += ch; continue; }
    if (ch === '[') bracket += 1;
    else if (ch === ']') bracket -= 1;
    else if (ch === '(') paren += 1;
    else if (ch === ')') paren -= 1;
    if (ch === delimiter && bracket === 0 && paren === 0) {
      parts.push(buf.trim());
      buf = '';
    } else {
      buf += ch;
    }
  }
  if (buf.trim()) parts.push(buf.trim());
  return parts;
}

function matchesSimpleSelector(el, simple, scopeRoot) {
  if (!el || el.nodeType !== 1) return false;
  if (simple === ':scope') return el === scopeRoot;
  if (simple === '*') return true;

  let rest = simple;
  // Strip :not(...) simple exclusions if present
  const notMatches = [];
  rest = rest.replace(/:not\(([^)]+)\)/g, (_, inner) => {
    notMatches.push(inner.trim());
    return '';
  });
  for (const excluded of notMatches) {
    if (matchesSimpleSelector(el, excluded, scopeRoot)) return false;
  }

  // Extract attribute selectors
  const attrRe = /\[\s*([^\s~|^$*=\]]+)\s*(?:([~|^$*]?=)\s*(?:"([^"]*)"|'([^']*)'|([^\]]*)))?\s*\]/g;
  let m;
  while ((m = attrRe.exec(rest)) !== null) {
    const attrName = m[1].toLowerCase();
    const op = m[2];
    const expected = m[3] ?? m[4] ?? (m[5] ? m[5].trim() : '');
    const actual = el.getAttribute(attrName);
    if (!op) {
      if (!el.hasAttribute(attrName)) return false;
    } else if (actual === null) {
      return false;
    } else if (op === '=' && actual !== expected) {
      return false;
    } else if (op === '*=' && !actual.includes(expected)) {
      return false;
    } else if (op === '^=' && !actual.startsWith(expected)) {
      return false;
    } else if (op === '$=' && !actual.endsWith(expected)) {
      return false;
    }
  }
  rest = rest.replace(attrRe, '');
  if (!rest) return true;

  // Tag / #id / .class tokens
  const tokenRe = /([#.]?[a-zA-Z0-9_-]+)/g;
  let t;
  while ((t = tokenRe.exec(rest)) !== null) {
    const tok = t[1];
    if (tok.startsWith('#')) {
      if (el.id !== tok.slice(1)) return false;
    } else if (tok.startsWith('.')) {
      if (!el.classList.contains(tok.slice(1))) return false;
    } else if (el.tagName !== tok.toUpperCase()) {
      return false;
    }
  }
  return true;
}

function tokenizeComplexSelector(sel) {
  const tokens = [];
  let i = 0;
  const s = sel.trim();
  while (i < s.length) {
    while (i < s.length && /\s/.test(s[i])) i += 1;
    if (i >= s.length) break;
    if (s[i] === '>') {
      tokens.push('>');
      i += 1;
      continue;
    }
    let start = i;
    let bracket = 0;
    let paren = 0;
    let quote = null;
    while (i < s.length) {
      const ch = s[i];
      if (quote) {
        if (ch === quote) quote = null;
      } else if (ch === '"' || ch === "'") {
        quote = ch;
      } else if (ch === '[') {
        bracket += 1;
      } else if (ch === ']') {
        bracket -= 1;
      } else if (ch === '(') {
        paren += 1;
      } else if (ch === ')') {
        paren -= 1;
      } else if ((ch === '>' || /\s/.test(ch)) && bracket === 0 && paren === 0) {
        break;
      }
      i += 1;
    }
    const part = s.slice(start, i).trim();
    if (part) {
      if (tokens.length > 0 && tokens[tokens.length - 1] !== '>') {
        tokens.push(' ');
      }
      tokens.push(part);
    }
  }
  return tokens;
}

function matchesComplexSelector(el, tokens, idx, scopeRoot) {
  if (!matchesSimpleSelector(el, tokens[idx], scopeRoot)) return false;
  if (idx === 0) return true;
  const combinator = tokens[idx - 1];
  const prevIdx = idx - 2;
  if (combinator === '>') {
    return Boolean(el.parentNode && matchesComplexSelector(el.parentNode, tokens, prevIdx, scopeRoot));
  }
  let ancestor = el.parentNode;
  while (ancestor && ancestor.nodeType === 1) {
    if (matchesComplexSelector(ancestor, tokens, prevIdx, scopeRoot)) return true;
    ancestor = ancestor.parentNode;
  }
  return false;
}

function matchesSelectorList(el, selector, scopeRoot = null) {
  const parts = splitTopLevel(String(selector || ''), ',');
  for (const part of parts) {
    const tokens = tokenizeComplexSelector(part);
    if (!tokens.length) continue;
    if (matchesComplexSelector(el, tokens, tokens.length - 1, scopeRoot)) return true;
  }
  return false;
}

function queryAll(rootNode, selector) {
  const results = [];
  const walk = node => {
    for (const child of node.children) {
      if (matchesSelectorList(child, selector, rootNode)) results.push(child);
      walk(child);
    }
  };
  walk(rootNode);
  return results;
}

class MiniDocument extends MiniNode {
  constructor(html, baseURI) {
    super(9, null);
    this.ownerDocument = this;
    this.baseURI = baseURI;
    this.readyState = 'complete';
    this.activeElement = null;
    const nodes = parseHtmlFragment(html, this);
    for (const n of nodes) this.appendChild(n);
    this.documentElement = this.children.find(n => n.tagName === 'HTML') || new MiniElement('html', this);
    if (!this.documentElement.parentNode) this.appendChild(this.documentElement);
    this.head = this.documentElement.children.find(n => n.tagName === 'HEAD') || new MiniElement('head', this);
    if (!this.head.parentNode) this.documentElement.appendChild(this.head);
    this.body = this.documentElement.children.find(n => n.tagName === 'BODY') || new MiniElement('body', this);
    if (!this.body.parentNode) this.documentElement.appendChild(this.body);
  }
  get title() {
    return this.head.querySelector('title')?.textContent || '';
  }
  set title(v) {
    let t = this.head.querySelector('title');
    if (!t) {
      t = this.createElement('title');
      this.head.appendChild(t);
    }
    t.textContent = String(v);
  }
  get scripts() {
    return this.querySelectorAll('script');
  }
  createElement(tag) {
    return new MiniElement(tag, this);
  }
  getElementById(id) {
    const target = String(id);
    const walk = node => {
      for (const child of node.children) {
        if (child.id === target) return child;
        const found = walk(child);
        if (found) return found;
      }
      return null;
    };
    return walk(this);
  }
  querySelector(selector) {
    return queryAll(this, selector)[0] || null;
  }
  querySelectorAll(selector) {
    return queryAll(this, selector);
  }
  importNode(node, deep = false) {
    const copy = node.cloneNode(deep);
    setOwnerRecursive(copy, this);
    return copy;
  }
}

function createStorage(initial = {}, { failOnSet = false } = {}) {
  const map = new Map(Object.entries(initial));
  return {
    _map: map,
    _failOnSet: failOnSet,
    getItem(k) {
      return map.has(k) ? map.get(k) : null;
    },
    setItem(k, v) {
      if (this._failOnSet) {
        const err = new Error('QuotaExceededError');
        err.name = 'QuotaExceededError';
        throw err;
      }
      map.set(k, String(v));
    },
    removeItem(k) {
      map.delete(k);
    },
    clear() {
      map.clear();
    }
  };
}

function createLocation(initialHref) {
  let current = new URL(initialHref);
  return {
    get href() { return current.href; },
    set href(v) { current = new URL(String(v), current.href); },
    get origin() { return current.origin; },
    get pathname() { return current.pathname; },
    get search() { return current.search; },
    get hash() { return current.hash; },
    _set(v) { current = new URL(String(v), current.href); }
  };
}

function bootFullShell({
  page = 'index',
  initialStorage = {},
  failOnSet = false,
  withStudioTheme = true,
  authenticated = true,
  role = 'admin',
  withIframe = false,
  fetchHandler = null
} = {}) {
  const pageHtmlMap = {
    index: indexHtml,
    workflow: workflowHtml,
    settings: settingsHtml
  };
  const pagePathMap = {
    index: '/static/pages/index.html',
    workflow: '/static/pages/workflow.html',
    settings: '/static/pages/settings.html'
  };
  const initialHref = `http://127.0.0.1:2077${pagePathMap[page]}`;
  const doc = new MiniDocument(pageHtmlMap[page], initialHref);
  const postedToIframes = [];
  if (withIframe) {
    const iframe = doc.createElement('iframe');
    iframe.id = 'testEmbeddedFrame';
    iframe.contentWindow = {
      postMessage(msg, target) {
        postedToIframes.push({ msg, target });
      }
    };
    doc.body.appendChild(iframe);
  }

  const storage = createStorage(initialStorage, { failOnSet });
  const loc = createLocation(initialHref);
  const winListeners = new Map();
  const toasts = [];
  const fetchCalls = [];
  let accountModalOpened = 0;
  let lucideCalls = 0;

  const windowObj = {
    document: doc,
    location: loc,
    localStorage: storage,
    innerWidth: 1440,
    innerHeight: 900,
    devicePixelRatio: 1,
    screen: { width: 1920, height: 1080 },
    history: {
      pushState(_s, _t, url) { if (url) loc._set(url); },
      replaceState(_s, _t, url) { if (url) loc._set(url); }
    },
    lucide: { createIcons() { lucideCalls += 1; } },
    showWorkbenchToast(message, isError) { toasts.push({ message, isError: Boolean(isError) }); },
    GWAuthGate: {
      isAuthenticated: () => authenticated,
      revision: 1,
      paused: new Set(),
      invalidate() {}
    },
    HardwareDeck: {
      authState: { authenticated, principal: authenticated ? { role } : null },
      openAccountModal() { accountModalOpened += 1; }
    },
    addEventListener(type, fn) {
      if (!winListeners.has(type)) winListeners.set(type, []);
      winListeners.get(type).push(fn);
    },
    removeEventListener(type, fn) {
      const list = winListeners.get(type);
      if (!list) return;
      winListeners.set(type, list.filter(item => item !== fn));
    },
    dispatchEvent(event) {
      const evt = typeof event === 'string' ? { type: event } : event;
      for (const fn of [...(winListeners.get(evt.type) || [])]) fn(evt);
      return true;
    },
    matchMedia() { return { matches: false, addEventListener() {} }; },
    getComputedStyle() {
      return {
        overflow: 'auto',
        overflowY: 'auto',
        display: 'block',
        height: '900px',
        getPropertyValue() { return '1'; }
      };
    },
    requestAnimationFrame: () => 1,
    setTimeout: () => 1,
    clearTimeout: () => {},
    setInterval: () => 1,
    clearInterval: () => {},
    scrollTo: () => {},
    confirm: () => true
  };
  windowObj.self = windowObj;
  windowObj.top = windowObj;
  windowObj.parent = windowObj;

  async function defaultFetch(url, options = {}) {
    const href = String(url);
    fetchCalls.push({ url: href, method: options.method || 'GET', body: options.body || null });
    if (fetchHandler) {
      const custom = await fetchHandler(href, options);
      if (custom) return custom;
    }
    if (href.endsWith('/static/pages/workflow.html')) {
      return { ok: true, status: 200, text: async () => workflowHtml };
    }
    if (href.endsWith('/static/pages/settings.html')) {
      return { ok: true, status: 200, text: async () => settingsHtml };
    }
    if (href.endsWith('/static/pages/index.html')) {
      return { ok: true, status: 200, text: async () => indexHtml };
    }
    return { ok: true, status: 200, json: async () => ({}), text: async () => '{}' };
  }

  class DOMParserPolyfill {
    parseFromString(html) {
      return new MiniDocument(html, loc.href);
    }
  }
  class CustomEventPolyfill {
    constructor(type, init = {}) {
      this.type = type;
      this.detail = init.detail;
      this.bubbles = init.bubbles ?? false;
    }
  }
  class EventPolyfill {
    constructor(type, init = {}) {
      this.type = type;
      this.bubbles = init.bubbles ?? false;
    }
  }
  class MutationObserverPolyfill {
    observe() {}
    disconnect() {}
  }

  const context = {
    window: windowObj,
    self: windowObj,
    document: doc,
    localStorage: storage,
    location: loc,
    history: windowObj.history,
    fetch: defaultFetch,
    DOMParser: DOMParserPolyfill,
    CustomEvent: CustomEventPolyfill,
    Event: EventPolyfill,
    MutationObserver: MutationObserverPolyfill,
    getComputedStyle: windowObj.getComputedStyle,
    requestAnimationFrame: windowObj.requestAnimationFrame,
    URL,
    URLSearchParams,
    console,
    Promise,
    Set,
    Map,
    Date,
    setTimeout: windowObj.setTimeout,
    clearTimeout: windowObj.clearTimeout,
    setInterval: windowObj.setInterval,
    clearInterval: windowObj.clearInterval
  };

  // 完整执行未切片的 theme.js 与 workbench-shell.js（后者会自动执行 init()）
  if (withStudioTheme) {
    runInNewContext(themeSource, context, { filename: 'web/js/core/theme.js' });
  }
  runInNewContext(shellSource, context, { filename: 'web/js/core/workbench-shell.js' });

  return {
    window: windowObj,
    document: doc,
    storage,
    location: loc,
    toasts,
    fetchCalls,
    postedToIframes,
    getAccountModalOpened: () => accountModalOpened,
    getLucideCalls: () => lucideCalls,
    setAuth(nextAuth, nextRole = 'admin') {
      authenticated = nextAuth;
      role = nextRole;
      windowObj.HardwareDeck.authState = { authenticated, principal: authenticated ? { role } : null };
      windowObj.dispatchEvent(new CustomEventPolyfill('gw-auth-state', { detail: { authenticated } }));
    }
  };
}

async function flushMicrotasks(rounds = 8) {
  for (let i = 0; i < rounds; i += 1) {
    await new Promise(resolve => setImmediate(resolve));
  }
}

test('QIN-804 AC1: 完整加载 shell 后顶栏无 CF 开关，原位主题按钮位于回收站左侧且支持双向点击切换、三键写入与 iframe 广播', () => {
  const h = bootFullShell({ page: 'index', withIframe: true });
  const topbar = h.document.querySelector('.topbar-master-deck');
  assert.ok(topbar, 'index.html 应解析出顶栏 .topbar-master-deck');
  assert.equal(topbar.querySelectorAll('[data-gw-comfy-toggle]').length, 0, '顶栏不得残留 CF 开关');

  const rightDeck = topbar.querySelector('.gw-shell-right');
  const themeBtn = rightDeck.querySelector('#topbarThemeToggleBtn');
  const trashBtn = rightDeck.querySelector('#topbarUnifiedTrashBtn');
  assert.ok(themeBtn && trashBtn, '顶栏右侧应同时包含主题按钮与回收站按钮');
  const buttons = rightDeck.querySelectorAll('button');
  assert.equal(buttons[0].id, 'topbarThemeToggleBtn', '主题按钮应位于回收站按钮紧左侧');
  assert.equal(buttons[1].id, 'topbarUnifiedTrashBtn');

  // 初始暗色态
  assert.equal(h.document.documentElement.getAttribute('data-theme'), 'dark');
  assert.equal(themeBtn.dataset.gwTheme, 'dark');
  assert.equal(themeBtn.getAttribute('aria-pressed'), 'true');
  assert.match(themeBtn.querySelector('.btn-hw-round-inner').innerHTML, /data-lucide="moon"/);

  // 真实 DOM click 冒泡到 init() 绑定的委托监听器：dark -> light
  themeBtn.click();
  assert.equal(h.document.documentElement.getAttribute('data-theme'), 'light');
  assert.equal(h.document.body.getAttribute('data-theme'), 'light');
  assert.equal(h.storage.getItem('studio_theme'), 'light');
  assert.equal(h.storage.getItem('canvas_theme'), 'light');
  assert.equal(h.storage.getItem('theme'), 'light');
  assert.equal(themeBtn.dataset.gwTheme, 'light');
  assert.equal(themeBtn.getAttribute('aria-pressed'), 'false');
  assert.match(themeBtn.querySelector('.btn-hw-round-inner').innerHTML, /data-lucide="sun"/);
  assert.ok(
    h.postedToIframes.some(p => p.msg?.type === 'studio-theme' && p.msg?.theme === 'light'),
    '主题切换必须通过 StudioTheme.set(next, true) 广播到同源 iframe'
  );

  // 再次真实点击：light -> dark
  themeBtn.click();
  assert.equal(h.document.documentElement.getAttribute('data-theme'), 'dark');
  assert.equal(h.storage.getItem('studio_theme'), 'dark');
  assert.equal(themeBtn.getAttribute('aria-pressed'), 'true');
  assert.match(themeBtn.querySelector('.btn-hw-round-inner').innerHTML, /data-lucide="moon"/);
});

test('QIN-804 AC1: 冷启动读取持久化主题、设置页事件与跨标签 storage 事件双向同步', () => {
  // 模拟持久化为 light 后冷启动进入 workflow.html
  const cold = bootFullShell({
    page: 'workflow',
    initialStorage: { studio_theme: 'light', canvas_theme: 'light', theme: 'light' }
  });
  const btn = cold.document.querySelector('#topbarThemeToggleBtn');
  assert.equal(cold.document.documentElement.getAttribute('data-theme'), 'light');
  assert.equal(btn.dataset.gwTheme, 'light');
  assert.equal(btn.getAttribute('aria-pressed'), 'false');
  assert.match(btn.querySelector('.btn-hw-round-inner').innerHTML, /data-lucide="sun"/);

  // 模拟设置页调用 StudioTheme.set('dark', true) 触发 studio-theme-change
  cold.window.StudioTheme.set('dark', true);
  assert.equal(btn.dataset.gwTheme, 'dark');
  assert.equal(btn.getAttribute('aria-pressed'), 'true');
  assert.match(btn.querySelector('.btn-hw-round-inner').innerHTML, /data-lucide="moon"/);

  // 模拟跨标签页 storage 事件写入 light
  cold.storage.setItem('studio_theme', 'light');
  cold.storage.setItem('canvas_theme', 'light');
  cold.storage.setItem('theme', 'light');
  cold.window.dispatchEvent({ type: 'storage', key: 'studio_theme', newValue: 'light' });
  assert.equal(cold.document.documentElement.getAttribute('data-theme'), 'light');
  assert.equal(btn.dataset.gwTheme, 'light');
  assert.equal(btn.getAttribute('aria-pressed'), 'false');
});

test('QIN-804 AC1: 存储写入异常或缺少 StudioTheme 时必须回滚状态并给出可见错误提示', () => {
  // 分支 1：localStorage.setItem 抛 QuotaExceededError
  const failStorage = bootFullShell({
    page: 'index',
    initialStorage: { studio_theme: 'dark', canvas_theme: 'dark', theme: 'dark' },
    failOnSet: true
  });
  const btn1 = failStorage.document.querySelector('#topbarThemeToggleBtn');
  btn1.click();
  assert.equal(failStorage.document.documentElement.getAttribute('data-theme'), 'dark');
  assert.equal(failStorage.storage.getItem('studio_theme'), 'dark');
  assert.equal(btn1.dataset.gwTheme, 'dark');
  assert.equal(btn1.getAttribute('aria-pressed'), 'true');
  assert.ok(
    failStorage.toasts.some(t => t.isError && /主题切换失败/.test(t.message)),
    '存储写入异常必须向用户展示错误提示'
  );

  // 分支 2：window.StudioTheme 缺失
  const noTheme = bootFullShell({ page: 'settings', withStudioTheme: false });
  const btn2 = noTheme.document.querySelector('#topbarThemeToggleBtn');
  btn2.click();
  assert.equal(btn2.dataset.gwTheme, 'dark');
  assert.ok(
    noTheme.toasts.some(t => t.isError && /主题服务不可用/.test(t.message)),
    '缺少 StudioTheme 时必须显式提示不可用'
  );
});

test('QIN-804 AC2: 工作流工具栏 DOM 布局与经由 init() 绑定的真实 CF 启停控制、权限门控及非工作流页无残留', async () => {
  // 1) 非工作流页（index.html / settings.html）：整页 0 个 CF 开关，且无进页探测请求
  for (const nonWorkflowPage of ['index', 'settings']) {
    const other = bootFullShell({ page: nonWorkflowPage });
    assert.equal(other.document.querySelectorAll('[data-gw-comfy-toggle]').length, 0, `${nonWorkflowPage}.html 不应出现 CF 开关`);
    assert.equal(other.fetchCalls.filter(c => c.url.includes('/comfy-control')).length, 0, '非工作流页不应自动探测 CF');
  }

  // 2) workflow.html：顶栏 0 个 CF，工具栏任务面板右侧 1 个 CF，导入按钮不再提及右上角 CF 开关
  let currentState = { ok: true, status: 'offline', highlight: false, managed: true };
  const wf = bootFullShell({
    page: 'workflow',
    authenticated: true,
    role: 'admin',
    fetchHandler: async (url, options) => {
      if (!url.includes('/api/god_workflow/comfy-control')) return null;
      if ((options.method || 'GET') === 'POST') {
        const body = JSON.parse(options.body || '{}');
        currentState = body.action === 'start'
          ? { ok: true, status: 'online', highlight: true, managed: true }
          : { ok: true, status: 'offline', highlight: false, managed: true };
        return { ok: true, status: 200, json: async () => currentState };
      }
      return { ok: true, status: 200, json: async () => currentState };
    }
  });

  assert.equal(wf.document.querySelector('.topbar-master-deck').querySelectorAll('[data-gw-comfy-toggle]').length, 0);
  const toolbar = wf.document.querySelector('.canvas-toolbar');
  const taskBtn = toolbar.querySelector('#btnViewTaskDrawer');
  const cfCtrl = toolbar.querySelector('.gw-workflow-cf-control');
  const cfToggle = toolbar.querySelector('[data-gw-comfy-toggle]');
  const importBtn = toolbar.querySelector('#btnImportComfyUi');
  assert.ok(taskBtn && cfCtrl && cfToggle && importBtn, 'workflow.html 工具栏应包含任务面板按钮、CF 开关与导入按钮');
  assert.ok(taskBtn.nextElementSibling?.classList.contains('divider-v'), '任务面板与 CF 开关之间应有分隔线');
  assert.ok(taskBtn.nextElementSibling?.nextElementSibling === cfCtrl, 'CF 开关应紧邻 #btnViewTaskDrawer 右侧');
  assert.doesNotMatch(importBtn.getAttribute('title') || '', /右上角.*CF\s*开关/, '导入按钮 tooltip 不应再指向右上角 CF 开关');
  assert.equal(wf.fetchCalls.filter(c => c.url.includes('/comfy-control')).length, 0, '进页不自动探测 CF');
  assert.equal(cfToggle.dataset.gwComfyStatus, 'untested');

  // 管理员点击工具栏 CF 开关 -> 触发真实 POST start 并亮起
  cfToggle.click();
  await flushMicrotasks();
  const postStarts = wf.fetchCalls.filter(c => c.url.includes('/comfy-control') && c.method === 'POST');
  assert.equal(postStarts.length, 1, '首次点击应经由 init() 绑定的 bindComfyControl 发送 1 次 POST /comfy-control');
  assert.equal(JSON.parse(postStarts[0].body).action, 'start');
  assert.equal(cfToggle.classList.contains('active'), true);
  assert.equal(cfToggle.getAttribute('aria-pressed'), 'true');
  assert.equal(cfToggle.dataset.gwComfyStatus, 'online');

  // 再次点击 -> POST stop 并熄灭
  cfToggle.click();
  await flushMicrotasks();
  const posts = wf.fetchCalls.filter(c => c.url.includes('/comfy-control') && c.method === 'POST');
  assert.equal(posts.length, 2);
  assert.equal(JSON.parse(posts[1].body).action, 'stop');
  assert.equal(cfToggle.classList.contains('active'), false);
  assert.equal(cfToggle.getAttribute('aria-pressed'), 'false');

  // 非管理员门控：点击提示仅限管理员且不发送请求
  wf.setAuth(true, 'viewer');
  const countBeforeViewer = wf.fetchCalls.length;
  cfToggle.click();
  await flushMicrotasks();
  assert.equal(wf.fetchCalls.length, countBeforeViewer);
  assert.ok(wf.toasts.some(t => t.isError && /仅限管理员/.test(t.message)));

  // 未登录门控：点击提示先登录并拉起认证弹窗，不发送请求
  wf.setAuth(false, null);
  const countBeforeAnon = wf.fetchCalls.length;
  cfToggle.click();
  await flushMicrotasks();
  assert.equal(wf.fetchCalls.length, countBeforeAnon);
  assert.equal(wf.getAccountModalOpened(), 1);
  assert.ok(wf.toasts.some(t => t.isError && /请先登录/.test(t.message)));
});

test('QIN-804 AC2: SPA 离开再返回工作流页经由真实 navigate() 幂等重绑 CF 开关并回放状态、无重复请求', async () => {
  let currentState = { ok: true, status: 'offline', highlight: false, managed: true };
  const h = bootFullShell({
    page: 'workflow',
    authenticated: true,
    role: 'admin',
    fetchHandler: async (url, options) => {
      if (!url.includes('/api/god_workflow/comfy-control')) return null;
      if ((options.method || 'GET') === 'POST') {
        const body = JSON.parse(options.body || '{}');
        currentState = body.action === 'start'
          ? { ok: true, status: 'online', highlight: true, managed: true }
          : { ok: true, status: 'offline', highlight: false, managed: true };
        return { ok: true, status: 200, json: async () => currentState };
      }
      return { ok: true, status: 200, json: async () => currentState };
    }
  });

  // 先在 workflow 页将 CF 置为 online
  const firstToggle = h.document.querySelector('[data-gw-comfy-toggle]');
  firstToggle.click();
  await flushMicrotasks();
  assert.equal(firstToggle.classList.contains('active'), true);

  // 通过真实 popstate -> navigate() 切到 settings.html（离开工作流页）
  h.location._set('/static/pages/settings.html');
  h.window.dispatchEvent({ type: 'popstate' });
  await flushMicrotasks(12);
  assert.equal(h.document.querySelectorAll('[data-gw-comfy-toggle]').length, 0, '离开工作流页后不应有 CF 开关');
  assert.ok(h.document.querySelector('#topbarThemeToggleBtn'), '切到设置页后顶栏主题按钮保持存在');

  // 再次通过真实 popstate -> navigate() 返回 workflow.html
  h.location._set('/static/pages/workflow.html');
  h.window.dispatchEvent({ type: 'popstate' });
  await flushMicrotasks(12);

  const reboundToggle = h.document.querySelector('[data-gw-comfy-toggle]');
  assert.ok(reboundToggle && reboundToggle !== firstToggle, '返回工作流页后应挂载全新 CF 开关节点');
  assert.equal(reboundToggle.classList.contains('active'), true, '重绑后应立即回放 comfyLastState=online');
  assert.equal(reboundToggle.getAttribute('aria-pressed'), 'true');

  // 再次点击新节点 -> 仅触发 1 次 POST stop，无重复绑定
  const postsBefore = h.fetchCalls.filter(c => c.url.includes('/comfy-control') && c.method === 'POST').length;
  reboundToggle.click();
  await flushMicrotasks();
  const postsAfter = h.fetchCalls.filter(c => c.url.includes('/comfy-control') && c.method === 'POST').length;
  assert.equal(postsAfter - postsBefore, 1, '返回工作流页点击一次只能发送 1 次 POST /comfy-control');
  assert.equal(reboundToggle.classList.contains('active'), false);
});
