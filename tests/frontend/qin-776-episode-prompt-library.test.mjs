/**
 * QIN-776 剧集提示词库 system_prompt 注入、内置默认模板兜底与分镜大纲 index 契约专项测试。
 * 遵循 GW-DoD-v1 §4.2：不使用 vm、不注入内部测试钩子、不做源码切片；
 * 逐 harness 将原模块字节级复制到独立临时 .mjs 并校验 SHA-256 一致后真实动态 import() 完整模块，
 * 通过真实 DOM 渲染按钮 click / change 事件触发产品动作，观察真实网络请求体、localStorage 持久化与界面回读。
 */
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath, pathToFileURL } from 'node:url';

const VOID_TAGS = new Set(['area', 'base', 'br', 'col', 'embed', 'hr', 'img', 'input', 'link', 'meta', 'param', 'source', 'track', 'wbr']);
function toKebab(name) { return String(name).replace(/[A-Z]/g, ch => `-${ch.toLowerCase()}`); }

function escapeText(value) {
  return String(value ?? '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
}

function escapeAttr(value) {
  return escapeText(value).replace(/"/g, '&quot;');
}

function decodeEntities(value) {
  return String(value)
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/&amp;/g, '&');
}

class MiniText {
  constructor(text, doc) { this.nodeType = 3; this.ownerDocument = doc; this.parentNode = null; this.nodeValue = String(text); }
  get textContent() { return this.nodeValue; }
  set textContent(value) { this.nodeValue = String(value ?? ''); }
}

function splitSelectorList(selector) {
  const parts = [];
  let current = '';
  let depth = 0;
  let quote = '';
  for (const ch of String(selector)) {
    if (quote) { current += ch; if (ch === quote) quote = ''; continue; }
    if (ch === '"' || ch === "'") { quote = ch; current += ch; continue; }
    if (ch === '[' || ch === '(') depth += 1;
    if (ch === ']' || ch === ')') depth = Math.max(0, depth - 1);
    if (ch === ',' && depth === 0) { parts.push(current.trim()); current = ''; continue; }
    current += ch;
  }
  if (current.trim()) parts.push(current.trim());
  return parts.filter(Boolean);
}

function matchesCompound(el, compound) {
  if (!el || el.nodeType !== 1) return false;
  let rest = compound.trim();
  const tagMatch = rest.match(/^([a-zA-Z][\w:-]*|\*)/);
  if (tagMatch) {
    if (tagMatch[1] !== '*' && el.tagName.toLowerCase() !== tagMatch[1].toLowerCase()) return false;
    rest = rest.slice(tagMatch[0].length);
  } else if (!rest.startsWith('#') && !rest.startsWith('.') && !rest.startsWith('[')) {
    return false;
  }
  const tokenRe = /#([\w-]+)|\.([\w-]+)|\[([^\]]+)\]/g;
  let consumed = 0;
  let match;
  while ((match = tokenRe.exec(rest))) {
    if (match.index !== consumed) return false;
    consumed = match.index + match[0].length;
    if (match[1] && el.getAttribute('id') !== match[1]) return false;
    if (match[2] && !el.classList.contains(match[2])) return false;
    if (match[3]) {
      const attrExpr = match[3].trim();
      const eq = attrExpr.match(/^([^\s=~|^$*]+)\s*(?:=\s*(?:"([^"]*)"|'([^']*)'|([^\s]+)))?$/);
      if (!eq) return false;
      const [, name, dq, sq, bare] = eq;
      if (!el.hasAttribute(name)) return false;
      if (dq !== undefined || sq !== undefined || bare !== undefined) {
        const expected = dq ?? sq ?? bare;
        if (el.getAttribute(name) !== expected) return false;
      }
    }
  }
  return consumed === rest.length;
}

function matchesSelector(el, selector) {
  return splitSelectorList(selector).some(part => matchesCompound(el, part));
}

function walkElements(root, includeSelf, visit) {
  if (includeSelf && root.nodeType === 1 && visit(root) === false) return false;
  const children = root.childNodes || [];
  for (const child of children) {
    if (child.nodeType !== 1) continue;
    if (!walkElements(child, true, visit)) return false;
  }
  return true;
}

function serializeNode(node) {
  if (node.nodeType === 3) return escapeText(node.nodeValue);
  const attrs = [...node._attrs.entries()].map(([k, v]) => (v === '' && k === 'disabled' ? ' disabled' : ` ${k}="${escapeAttr(v)}"`)).join('');
  const tag = node.tagName.toLowerCase();
  if (VOID_TAGS.has(tag)) return `<${tag}${attrs}>`;
  return `<${tag}${attrs}>${serializeChildren(node)}</${tag}>`;
}

function serializeChildren(el) {
  return (el.childNodes || []).map(serializeNode).join('');
}

function parseHtmlInto(rootEl, html) {
  for (const child of rootEl.childNodes) child.parentNode = null;
  rootEl.childNodes = [];
  const doc = rootEl.ownerDocument;
  const stack = [rootEl];
  const tokenRe = /<!--[\s\S]*?-->|<\/?[a-zA-Z][a-zA-Z0-9:-]*(?:\s+[a-zA-Z_:][-a-zA-Z0-9_:.]*(?:\s*=\s*(?:"[^"]*"|'[^']*'|[^\s>]+))?)*\s*\/?>|[^<]+/g;
  let match;
  while ((match = tokenRe.exec(String(html || '')))) {
    const raw = match[0];
    if (raw.startsWith('<!--')) continue;
    if (raw.startsWith('</')) {
      const closeMatch = raw.match(/^<\/\s*([a-zA-Z0-9:-]+)/);
      if (!closeMatch) continue;
      const target = closeMatch[1].toLowerCase();
      for (let i = stack.length - 1; i >= 1; i -= 1) {
        if (stack[i].tagName.toLowerCase() === target) { stack.length = i; break; }
      }
      continue;
    }
    if (raw.startsWith('<')) {
      const tagMatch = raw.match(/^<\s*([a-zA-Z0-9:-]+)/);
      if (!tagMatch) continue;
      const tag = tagMatch[1];
      const node = new MiniElement(tag, doc);
      const attrSource = raw.slice(tagMatch[0].length).replace(/\/?>$/, '');
      const attrRe = /([a-zA-Z_:][-a-zA-Z0-9_:.]*)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>]+)))?/g;
      let am;
      while ((am = attrRe.exec(attrSource))) {
        const value = am[2] ?? am[3] ?? am[4] ?? '';
        node.setAttribute(am[1], decodeEntities(value));
      }
      const parent = stack[stack.length - 1];
      node.parentNode = parent;
      parent.childNodes.push(node);
      if (!VOID_TAGS.has(tag.toLowerCase()) && !raw.endsWith('/>')) stack.push(node);
      continue;
    }
    const text = decodeEntities(raw);
    if (text) {
      const textNode = new MiniText(text, doc);
      textNode.parentNode = stack[stack.length - 1];
      stack[stack.length - 1].childNodes.push(textNode);
    }
  }
}

class MiniElement {
  constructor(tagName, doc) {
    this.nodeType = 1;
    this.tagName = String(tagName).toUpperCase();
    this.ownerDocument = doc;
    this.parentNode = null;
    this.childNodes = [];
    this._attrs = new Map();
    this._listeners = new Map();
    this._disabled = false;
    this.style = {};
    this.dataset = new Proxy(Object.create(null), {
      get: (_target, prop) => (typeof prop === 'string' ? (this.getAttribute(`data-${toKebab(prop)}`) ?? undefined) : undefined),
      set: (_target, prop, value) => { if (typeof prop === 'string') this.setAttribute(`data-${toKebab(prop)}`, String(value)); return true; },
      deleteProperty: (_target, prop) => { if (typeof prop === 'string') this.removeAttribute(`data-${toKebab(prop)}`); return true; },
      has: (_target, prop) => (typeof prop === 'string' ? this.hasAttribute(`data-${toKebab(prop)}`) : false),
    });
    const self = this;
    this.classList = {
      add(...names) { const set = self._classSet(); names.forEach(n => set.add(n)); self._writeClassSet(set); },
      remove(...names) { const set = self._classSet(); names.forEach(n => set.delete(n)); self._writeClassSet(set); },
      toggle(name, force) {
        const set = self._classSet();
        const next = force === undefined ? !set.has(name) : Boolean(force);
        if (next) set.add(name); else set.delete(name);
        self._writeClassSet(set);
        return next;
      },
      contains(name) { return self._classSet().has(name); },
    };
  }
  _classSet() { return new Set(String(this.getAttribute('class') || '').split(/\s+/).filter(Boolean)); }
  _writeClassSet(set) { this.setAttribute('class', [...set].join(' ')); }
  get value() {
    if (this._value !== undefined) return this._value;
    if (this.tagName === 'TEXTAREA') return this.textContent;
    return this.getAttribute('value') || '';
  }
  set value(v) { this._value = String(v ?? ''); }
  get disabled() { return this._disabled; }
  set disabled(value) {
    this._disabled = Boolean(value);
    if (this._disabled) this._attrs.set('disabled', '');
    else this._attrs.delete('disabled');
  }
  get className() { return this.getAttribute('class') || ''; }
  set className(value) { this.setAttribute('class', String(value ?? '')); }
  get children() { return this.childNodes.filter(n => n.nodeType === 1); }
  get childElementCount() { return this.children.length; }
  get firstChild() { return this.childNodes[0] || null; }
  get firstElementChild() { return this.children[0] || null; }
  get nextSibling() {
    if (!this.parentNode) return null;
    const list = this.parentNode.childNodes;
    return list[list.indexOf(this) + 1] || null;
  }
  get previousSibling() {
    if (!this.parentNode) return null;
    const list = this.parentNode.childNodes;
    return list[list.indexOf(this) - 1] || null;
  }
  get nextElementSibling() {
    let cur = this.nextSibling;
    while (cur && cur.nodeType !== 1) cur = cur.nextSibling;
    return cur;
  }
  get isConnected() {
    let cur = this;
    while (cur) { if (cur.nodeType === 9) return true; cur = cur.parentNode; }
    return false;
  }
  get clientWidth() { return 640; }
  get clientHeight() { return 120; }
  get scrollWidth() { return 640; }
  get innerHTML() { return serializeChildren(this); }
  set innerHTML(value) { parseHtmlInto(this, value); }
  get outerHTML() { return serializeNode(this); }
  get textContent() { return this.nodeType === 3 ? this.nodeValue : this.childNodes.map(n => n.textContent).join(''); }
  set textContent(value) {
    for (const child of this.childNodes) child.parentNode = null;
    this.childNodes = [];
    const text = String(value ?? '');
    if (text) {
      const node = new MiniText(text, this.ownerDocument);
      node.parentNode = this;
      this.childNodes.push(node);
    }
  }
  setAttribute(name, value) {
    const key = String(name);
    this._attrs.set(key, String(value));
    if (key === 'disabled') this._disabled = true;
    if (key === 'value') this.value = String(value);
    if (key === 'type') this.type = String(value);
  }
  getAttribute(name) { return this._attrs.has(String(name)) ? this._attrs.get(String(name)) : null; }
  hasAttribute(name) { return this._attrs.has(String(name)); }
  removeAttribute(name) {
    const key = String(name);
    this._attrs.delete(key);
    if (key === 'disabled') this._disabled = false;
  }
  appendChild(child) { return this.insertBefore(child, null); }
  insertBefore(child, ref) {
    if (child.parentNode) child.parentNode.removeChild(child);
    child.parentNode = this;
    const index = ref ? this.childNodes.indexOf(ref) : -1;
    if (index < 0) this.childNodes.push(child);
    else this.childNodes.splice(index, 0, child);
    return child;
  }
  removeChild(child) {
    const index = this.childNodes.indexOf(child);
    if (index >= 0) this.childNodes.splice(index, 1);
    if (child.parentNode === this) child.parentNode = null;
    return child;
  }
  replaceChildren(...nodes) { this.textContent = ''; nodes.forEach(n => this.appendChild(n)); }
  remove() { if (this.parentNode) this.parentNode.removeChild(this); }
  contains(node) { for (let cur = node; cur; cur = cur.parentNode) if (cur === this) return true; return false; }
  addEventListener(type, fn) {
    if (!this._listeners.has(type)) this._listeners.set(type, []);
    this._listeners.get(type).push(fn);
  }
  removeEventListener(type, fn) {
    const list = this._listeners.get(type) || [];
    const idx = list.indexOf(fn);
    if (idx >= 0) list.splice(idx, 1);
  }
  dispatchEvent(event) { return dispatchMiniEvent(this, event, this.ownerDocument); }
  click() {
    if (this.disabled) return;
    const event = makeMiniEvent('click', { bubbles: true, cancelable: true });
    dispatchMiniEvent(this, event, this.ownerDocument);
  }
  focus() { this.ownerDocument.activeElement = this; }
  blur() { if (this.ownerDocument.activeElement === this) this.ownerDocument.activeElement = null; }
  showModal() { this.open = true; }
  close() { this.open = false; }
  getBoundingClientRect() { return { top: 0, left: 0, right: 100, bottom: 36, width: 100, height: 36 }; }
  matches(selector) { return matchesSelector(this, selector); }
  closest(selector) { for (let cur = this; cur && cur.nodeType === 1; cur = cur.parentNode) if (matchesSelector(cur, selector)) return cur; return null; }
  querySelector(selector) { return this.querySelectorAll(selector)[0] || null; }
  querySelectorAll(selector) {
    const out = [];
    walkElements(this, false, el => { if (matchesSelector(el, selector)) out.push(el); });
    return out;
  }
}

function makeMiniEvent(type, init = {}) {
  return {
    type,
    bubbles: init.bubbles !== false,
    cancelable: Boolean(init.cancelable),
    defaultPrevented: false,
    target: null,
    currentTarget: null,
    _propagationStopped: false,
    preventDefault() { if (this.cancelable) this.defaultPrevented = true; },
    stopPropagation() { this._propagationStopped = true; },
    stopImmediatePropagation() { this._propagationStopped = true; },
    ...init,
  };
}

function callListeners(node, event) {
  for (const fn of [...(node._listeners?.get(event.type) || [])]) {
    fn(event);
    if (event._propagationStopped) break;
  }
}

function dispatchMiniEvent(start, event, doc, win) {
  event.target = start;
  const path = [];
  for (let cur = start; cur; cur = cur.parentNode) path.push(cur);
  if (doc && !path.includes(doc)) path.push(doc);
  if (win && event.bubbles) path.push(win);
  for (const node of path) {
    if (!event.bubbles && node !== start) continue;
    event.currentTarget = node;
    callListeners(node, event);
    if (event._propagationStopped) break;
  }
  return !event.defaultPrevented;
}

class MiniDocument {
  constructor(win) {
    this.nodeType = 9;
    this.ownerDocument = this;
    this._listeners = new Map();
    this.activeElement = null;
    this.parentNode = null;
    this.childNodes = [];
    this.documentElement = new MiniElement('html', this);
    this.documentElement.parentNode = this;
    this.childNodes.push(this.documentElement);
    this.body = new MiniElement('body', this);
    this.head = new MiniElement('head', this);
    this.head.parentNode = this.documentElement;
    this.body.parentNode = this.documentElement;
    this.documentElement.childNodes.push(this.head, this.body);
    this._window = win;
    this.body.innerHTML = [
      '<div id="episodeToast" class="episode-toast"></div>',
      '<nav id="episodeStepNav"></nav>',
      '<main id="episodePipeline"></main>',
      '<section id="createPanel" hidden><form id="createForm"><input name="title"></form></section>',
      '<dialog id="assetDetailDialog"></dialog>',
      '<dialog id="assetImageDialog"></dialog>',
    ].join('');
  }
  createElement(tag) { return new MiniElement(tag, this); }
  createTextNode(text) { return new MiniText(text, this); }
  createDocumentFragment() { return new MiniElement('div', this); }
  getElementById(id) { let found = null; walkElements(this.documentElement, true, el => { if (el.getAttribute('id') === id) { found = el; return false; } }); return found; }
  querySelector(selector) { return this.documentElement.querySelector(selector); }
  querySelectorAll(selector) { const out = []; walkElements(this.documentElement, true, el => { if (matchesSelector(el, selector)) out.push(el); }); return out; }
  addEventListener(type, fn) { if (!this._listeners.has(type)) this._listeners.set(type, []); this._listeners.get(type).push(fn); }
  removeEventListener(type, fn) { const list = this._listeners.get(type) || []; const i = list.indexOf(fn); if (i >= 0) list.splice(i, 1); }
  dispatchEvent(event) { return dispatchMiniEvent(this, event, this, this._window); }
}

function createLocalStorage() {
  const map = new Map();
  return {
    getItem: k => (map.has(String(k)) ? map.get(String(k)) : null),
    setItem: (k, v) => { map.set(String(k), String(v)); },
    removeItem: k => { map.delete(String(k)); },
    clear: () => map.clear(),
    key: i => [...map.keys()][i] ?? null,
    get length() { return map.size; },
  };
}

import { EPISODE_PIPELINE_SCRIPT_PATHS } from './production-bundle-harness.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const MODULE_PATHS = EPISODE_PIPELINE_SCRIPT_PATHS.map(rel => path.join(ROOT, rel));
const PROJECT_ID = 'proj-qin-776';
const PIPELINE_ID = 'pipeline-qin-776';
const WORKSPACE_KEY = `gwb_episode_workspace_v2:${PIPELINE_ID}`;
const encoder = new TextEncoder();

function validOutline(conflict = '沈砚必须在封城前夺回被调换的军防图') {
  return {
    coreConflict: conflict,
    protagonistMotivation: '军防图若落入敌手，北关守军将腹背受敌',
    informationGain: '沈砚发现内鬼竟是平日最信任的副将',
    fiveActs: ['回城验匣发现封蜡裂痕', '副将借查案之名封锁城门', '剑穗线索指向旧部内鬼', '雨夜码头短兵相接争夺', '夺回真图引来追兵号角'],
    sceneQuality: '冷雨青石板路与潮湿灯笼光形成压抑氛围',
    shots: [
      { index: 0, title: '雨夜回城验匣', scriptContent: '沈砚收剑入檐下，左手托起密匣翻看封蜡。', shotType: 'A', keyBeats: ['沈砚收剑停在檐下', '左手翻看封蜡裂痕'] },
      { index: 1, title: '剑穗指向旧部', scriptContent: '沈砚抬眼望向巷口，右手抽出半截剑身。', shotType: 'B', keyBeats: ['右手抽剑抵住门缝', '抬眼锁定巷口人影'] },
    ],
  };
}

function validScriptReviewJson() {
  return JSON.stringify({
    score: 88, status: 'passed', overallVerdict: '审核通过：规划稿结构完整', problems: ['场次拆解缺少连续性线索'],
    suggestions: ['补充进出场方式与视觉信息'], priority: ['先补齐连续性线索'],
    rewriteExample: '场次 01：夜，雨码头。沈砚收剑入檐下。', revisionPath: ['补齐连续性线索'],
    surgeryTable: [{ original: '原文片段', diagnosis: '缺少冲突', rewrite: '沈砚翻看封蜡发现裂痕' }],
    dimensions: ['StoryProgress', 'CharacterEmotion', 'DialogueQuality', 'PaceControl', 'Readability', 'AntiAI', 'FormatCompliance'].map(name => ({ name, score: 88, comment: `${name}表现稳定` })),
  });
}

function validStoryboardReviewJson() {
  return JSON.stringify({
    score: 86, status: 'passed', summary: '分镜可拍性良好叙事清晰',
    issues: ['镜头二可加近景', '镜头一可压时长'], suggestions: ['补充近景切换', '压缩入场时长'],
    priority: ['先补近景', '再压时长'],
    dimensions: ['NarrativeClarity', 'ShotContinuity', 'VisualExecutability', 'RhythmControl', 'AssetConsistency'].map(key => ({ key, score: 86, comment: `${key}维度简评` })),
  });
}

async function flush(ms = 15) { await new Promise(resolve => setTimeout(resolve, ms)); }

async function waitFor(predicate, description, timeoutMs = 4000) {
  const start = Date.now();
  while (Date.now() - start < timeoutMs) {
    try { if (predicate()) return; } catch (_) { /* retry */ }
    await flush(10);
  }
  throw new Error(`等待超时：${description}`);
}

/**
 * 真实加载产品模块的测试宿主：
 * - 将原模块字节级复制到独立临时 .mjs，校验 SHA-256 一致后动态 import()，零 vm、零源码切片、零内部函数导出；
 * - 通过页面真实渲染出的按钮 click() 与 change 事件驱动业务动作，通过 Workspace.api 与 fetch 观察真实网络载荷与持久化落盘。
 */
async function createHarness(options = {}) {
  const unhandled = [];
  const onUnhandled = err => { unhandled.push(err); };
  process.on('unhandledRejection', onUnhandled);

  const storage = createLocalStorage();
  const initialWorkspace = {
    scriptMode: options.scriptMode || 'planning',
    scriptDraft: '雨夜码头，沈砚追查被调换的军防图。',
    scriptOutput: '第一场 夜雨码头。沈砚收剑入檐下，翻开密匣发现封蜡被换，副将带人围拢逼问军防图下落。',
    assets: [
      { id: 'asset-c1', name: '沈砚', type: 'character', prompt: '玄衣剑客', status: 'ready' },
      { id: 'asset-s1', name: '雨夜码头', type: 'scene', prompt: '雨夜青石码头', status: 'ready' },
    ],
    storyboard: { outline: options.initialOutline || '', shots: options.initialShots || [], review: options.initialReview || null },
    videoScripts: [],
    history: [],
    models: {},
    pending: {},
  };
  storage.setItem(WORKSPACE_KEY, JSON.stringify(initialWorkspace));

  const windowObj = {
    location: { search: `?project_id=${PROJECT_ID}&pipeline_id=${PIPELINE_ID}&step=${options.step || 'video'}`, origin: 'http://127.0.0.1:0', href: `http://127.0.0.1:0/static/embeds/episode-pipeline.html?project_id=${PROJECT_ID}&pipeline_id=${PIPELINE_ID}` },
    history: { replaceState: () => {}, pushState: () => {} },
    setTimeout: (cb, ms, ...args) => setTimeout(cb, ms, ...args),
    clearTimeout: id => clearTimeout(id),
    requestAnimationFrame: () => 1,
    addEventListener() {}, removeEventListener() {},
    postMessage: () => {},
    crypto: globalThis.crypto,
    innerWidth: 1440,
    innerHeight: 900,
  };
  const document = new MiniDocument(windowObj);
  windowObj.window = windowObj;
  windowObj.document = document;
  windowObj.parent = windowObj;
  windowObj.addEventListener = (type, fn) => { windowObj[`_on_${type}`] = fn; };

  const promptLibraryIdRef = { value: options.pipelinePromptLibraryId || 'episode' };
  const stageStatus = { script: 'succeeded', assets: 'succeeded', video: 'queued', audio_compose: 'queued' };
  const stageVersion = { script: 1, assets: 1, video: 1, audio_compose: 1 };
  const stageOutput = { script: initialWorkspace.scriptOutput, assets: JSON.stringify(initialWorkspace.assets), video: '', audio_compose: '' };
  const makePipelinePayload = () => ({
    pipeline_id: PIPELINE_ID,
    project_id: PROJECT_ID,
    title: 'QIN-776 验收剧集',
    seed: '雨夜夺图',
    prompt_library_id: promptLibraryIdRef.value,
    stages: ['script', 'assets', 'video', 'audio_compose'].map(stage => ({
      stage, status: stageStatus[stage], version: stageVersion[stage], output_text: stageOutput[stage],
      result: { output_text: stageOutput[stage] },
    })),
  });

  const apiCalls = [];
  const commitStageWrite = (stage, action, body) => {
    const expected = Number(body?.expected_version);
    if (!Number.isFinite(expected) || expected !== stageVersion[stage]) {
      const error = new Error('阶段版本已变化');
      error.status = 409;
      error.code = 'VERSION_CONFLICT';
      throw error;
    }
    stageVersion[stage] += 1;
    if (action === 'start') stageStatus[stage] = 'running';
    else if (action === 'complete') {
      const status = String(body?.status || 'succeeded');
      stageStatus[stage] = status === 'completed' || status === 'succeeded' ? 'succeeded' : status;
      if (body?.output_text) stageOutput[stage] = String(body.output_text);
    } else stageStatus[stage] = 'cancelled';
    return { stage: { stage, status: stageStatus[stage], version: stageVersion[stage], output_text: stageOutput[stage] } };
  };

  const api = async (url, callOptions = {}) => {
    const method = (callOptions.method || 'GET').toUpperCase();
    const body = callOptions.body ? JSON.parse(callOptions.body) : null;
    apiCalls.push({ url, method, body });
    if (url.startsWith('/api/asset-registry/projects')) return { projects: [{ id: PROJECT_ID, project_id: PROJECT_ID, name: 'QIN-776 项目' }] };
    if (url === '/api/prompt-libraries') {
      if (options.librariesError) { const err = new Error('模拟提示词库目录接口异常'); err.code = 'UPSTREAM_ERROR'; throw err; }
      return options.libraryPayload !== undefined ? options.libraryPayload : { library: { active_library_id: '', libraries: [] } };
    }
    if (url === '/api/prompt-libraries/items') {
      if (options.itemsError) { const err = new Error('模拟提示词条目接口异常'); err.code = 'UPSTREAM_ERROR'; throw err; }
      return options.itemsPayload !== undefined ? options.itemsPayload : { items: [] };
    }
    if (url === '/api/providers') {
      return { providers: [{ id: 'custom-api', name: 'Custom API', enabled: true, chat_models: ['model-chat'], image_models: ['img-1'], video_models: ['vid-1'] }] };
    }
    if (url === '/api/asset-auth/identity-binding') return { bound: true, user_id: 'user-qin-776' };
    if (url.startsWith('/api/settings/chat-generation')) return { max_output_tokens: 8192, timeout_seconds: 180, revision: 1 };
    if (url.startsWith('/api/episode-pipelines?')) return { pipelines: [makePipelinePayload()] };
    if (url.startsWith('/api/canvases')) return { canvases: [] };
    const stageMatch = url.match(/^\/api\/episode-pipelines\/([^/]+)\/stages\/([^/]+)\/(start|complete|cancel)$/);
    if (stageMatch) {
      await flush(5);
      return commitStageWrite(stageMatch[2], stageMatch[3], body);
    }
    if (method !== 'GET') {
      // 大纲等子步骤不写 complete（产品仅写 localStorage）；兼容其余幂等返回
      return {};
    }
    return {};
  };

  const chatRequests = [];
  const replyQueue = [];
  let customReplyResolver = options.replyResolver || null;
  let chatDelayMs = 0;

  const defaultReplyFor = (url, body) => {
    const msg = String(body?.message || '');
    const sys = String(body?.system_prompt || '');
    if (url === '/api/chat/agent') {
      if (msg.includes('从以下剧本中提取')) {
        return JSON.stringify({ assets: [
          { name: '沈砚', type: 'character', prompt: '玄衣剑客，冷峻眉目' },
          { name: '雨夜码头', type: 'scene', prompt: '冷雨青石长街' },
          { name: '军防图', type: 'prop', prompt: '羊皮卷密图' },
        ] });
      }
      if (msg.includes('严格分镜审片官')) return validStoryboardReviewJson();
      if (msg.includes('分镜拆分契约') || sys.includes('资深分镜师')) {
        return JSON.stringify({ shots: validOutline().shots.map(s => ({ ...s, durationSec: 6, cameraPosition: '平视中景', shotSize: '中景', movement: '缓推', transitionIntent: '硬切' })) });
      }
      if (msg.includes('视频制作脚本')) {
        return JSON.stringify({ scripts: [{ shotId: 'shot-1', title: '雨夜回城验匣', prompt: '低角度慢推雨夜檐下剑客验匣', negative: '模糊，变形', assets: '{{character:沈砚}}' }] });
      }
      return JSON.stringify(validOutline());
    }
    // /api/chat（剧本生成、审核、改稿）
    if (sys.includes('剧本审核') || msg.includes('剧本审核 agent')) return validScriptReviewJson();
    return '# 雨夜夺图剧本规划\n\n## 场次 01 夜雨码头\n沈砚收剑入檐下，左手翻看密匣封蜡，发现内鬼调换痕迹。';
  };

  const fetchMock = async (url, fetchOptions = {}) => {
    assert.ok(url === '/api/chat' || url === '/api/chat/agent', `测试仅拦截模型生成接口，意外 fetch: ${url}`);
    const body = JSON.parse(fetchOptions.body || '{}');
    const signal = fetchOptions.signal;
    const reqRecord = { url, body, aborted: false };
    chatRequests.push(reqRecord);
    if (signal) signal.addEventListener('abort', () => { reqRecord.aborted = true; }, { once: true });
    if (chatDelayMs > 0) await flush(chatDelayMs);
    if (signal?.aborted) { const err = new Error('The operation was aborted.'); err.name = 'AbortError'; throw err; }
    const reply = replyQueue.length ? replyQueue.shift() : (customReplyResolver ? customReplyResolver(url, body) : defaultReplyFor(url, body));
    const payload = typeof reply === 'string' ? reply : JSON.stringify(reply);
    const sse = `data: ${JSON.stringify({ type: 'delta', text: payload })}\n\ndata: ${JSON.stringify({ type: 'done', reply: payload, finish_reason: 'stop' })}\n\n`;
    const bytes = encoder.encode(sse);
    let sent = false;
    return {
      ok: true, status: 200,
      headers: { get: name => (String(name).toLowerCase() === 'content-type' ? 'text/event-stream; charset=utf-8' : null) },
      body: { getReader: () => ({ read: async () => { if (sent) return { done: true, value: undefined }; sent = true; return { done: false, value: bytes }; }, cancel: async () => {} }) },
    };
  };

  const savedGlobals = new Map();
  const setGlobal = (key, value) => {
    savedGlobals.set(key, Object.prototype.hasOwnProperty.call(globalThis, key) ? globalThis[key] : undefined);
    globalThis[key] = value;
  };
  setGlobal('window', windowObj);
  setGlobal('document', document);
  setGlobal('location', windowObj.location);
  setGlobal('history', windowObj.history);
  setGlobal('localStorage', storage);
  setGlobal('CSS', { escape: value => String(value) });
  setGlobal('Workspace', { api, escapeHtml: s => escapeText(s), dateTime: () => '2026-12-23 12:00' });
  setGlobal('fetch', fetchMock);
  setGlobal('requestAnimationFrame', () => 1);
  setGlobal('cancelAnimationFrame', () => {});

  const moduleDir = fs.mkdtempSync(path.join(os.tmpdir(), 'qin776-module-'));
  const moduleCopies = MODULE_PATHS.map((srcPath, idx) => {
    const dest = path.join(moduleDir, `${String(idx).padStart(2, '0')}-${path.basename(srcPath, '.js')}.mjs`);
    fs.copyFileSync(srcPath, dest);
    const expectedSha = crypto.createHash('sha256').update(fs.readFileSync(srcPath)).digest('hex');
    assert.equal(crypto.createHash('sha256').update(fs.readFileSync(dest)).digest('hex'), expectedSha);
    return dest;
  });

  const root = () => document.getElementById('episodePipeline');
  const toastEl = () => document.getElementById('episodeToast');
  const toastEvents = [];
  const toastNode = toastEl();
  const originalToastSetAttribute = toastNode.setAttribute.bind(toastNode);
  toastNode.setAttribute = (name, value) => {
    originalToastSetAttribute(name, value);
    if (String(name) === 'class' && String(value).includes('visible')) {
      const cls = String(value);
      toastEvents.push({ text: toastNode.textContent, className: cls, isError: cls.split(/\s+/).includes('error') });
    }
  };
  const readWorkspace = () => JSON.parse(storage.getItem(WORKSPACE_KEY) || '{}');

  try {
    const bust = `${Date.now()}_${Math.random()}`;
    for (const copyPath of moduleCopies) {
      await import(`${pathToFileURL(copyPath).href}?qin776=${bust}`);
    }
    await waitFor(() => !root().textContent.includes('正在读取项目、提示词和模型配置') && root().textContent.replace(/\s+/g, '').length > 30, '剧集流水线初始加载与渲染完成');
    await flush(20);
  } catch (error) {
    for (const [key, value] of savedGlobals) {
      if (value === undefined) delete globalThis[key];
      else globalThis[key] = value;
    }
    process.off('unhandledRejection', onUnhandled);
    fs.rmSync(moduleDir, { recursive: true, force: true });
    throw error;
  }

  const clickFirst = async (selector, description = selector) => {
    await waitFor(() => {
      const el = root().querySelector(selector);
      return Boolean(el && !el.disabled);
    }, `可点击按钮就绪：${description}`);
    const btn = root().querySelector(selector);
    btn.click();
  };

  const switchStepAndWait = async (step) => {
    windowObj.switchStep(step);
    await flush(40);
  };

  const cleanup = async () => {
    await flush(30);
    for (const [key, value] of savedGlobals) {
      if (value === undefined) delete globalThis[key];
      else globalThis[key] = value;
    }
    process.off('unhandledRejection', onUnhandled);
    fs.rmSync(moduleDir, { recursive: true, force: true });
    assert.deepEqual(unhandled.map(item => item?.stack || String(item)), [], '存在未捕获的 Promise 异常');
  };

  return {
    document, windowObj, root, toastEl, toastEvents, readWorkspace, storage, chatRequests, apiCalls,
    promptLibraryIdRef, flush, waitFor, clickFirst, switchStepAndWait, cleanup,
    queueChatReply: value => replyQueue.push(value),
    setReplyResolver: fn => { customReplyResolver = fn; },
    setChatDelay: ms => { chatDelayMs = ms; },
  };
}

function savedOutlineGenerated(h, expectedConflict = null) {
  try {
    const o = JSON.parse(h.readWorkspace().storyboard?.outline || '{}');
    const first = Array.isArray(o.shots) ? o.shots[0] : null;
    if (!first || first.index !== 0 || first.title !== '雨夜回城验匣') return false;
    return expectedConflict ? o.coreConflict === expectedConflict : true;
  } catch (_) { return false; }
}

function assertSystemPromptNonBlank(systemPrompt) {
  assert.equal(typeof systemPrompt, 'string');
  assert.ok(systemPrompt.trim().length > 20, `system_prompt 不得为空白字符串，实际长度 ${String(systemPrompt).length}`);
  assert.notEqual(systemPrompt.trim(), '');
  return true;
}

test('AC1 / GW-DoD 异步-写后刷新: 真实后端库契约合并 /items 后注入自定义 system_prompt，大纲落盘、界面回读与冷读一致', async () => {
  const h = await createHarness({
    step: 'video',
    pipelinePromptLibraryId: 'episode',
    libraryPayload: {
      library: {
        active_library_id: 'plib_main',
        libraries: [{ library_id: 'plib_main', name: '我的剧集提示词库', categories: [] }],
      },
    },
    itemsPayload: {
      items: [
        { item_id: 'pitem_001', library_id: 'plib_main', name: 'episode_prompt_segment_planning', tags: ['分镜', 'planning'], positive: 'CUSTOM_PLANNING_SYSTEM_资深分镜统筹角色设定', negative: 'CUSTOM_PLANNING_NEGATIVE_禁止编造镜头' },
      ],
    },
  });
  try {
    assert.ok(h.apiCalls.some(c => c.url === '/api/prompt-libraries/items' && c.method === 'GET'), '应从 /api/prompt-libraries/items 拉取条目并合并');
    assert.match(h.root().innerHTML, /我的剧集提示词库/, '链路文案应显示命中库名');
    assert.ok(!h.root().innerHTML.includes('undefined'), '链路文案不得出现 undefined');

    const before = h.chatRequests.length;
    await h.clickFirst('[data-outline-generate]', '生成结构化大纲按钮');
    await h.waitFor(() => h.chatRequests.length > before && savedOutlineGenerated(h), '大纲生成请求完成并写入本地存储');

    const sent = h.chatRequests[h.chatRequests.length - 1].body;
    assertSystemPromptNonBlank(sent.system_prompt);
    assert.ok(sent.system_prompt.includes('CUSTOM_PLANNING_SYSTEM_资深分镜统筹角色设定'), 'system_prompt 必须包含自定义条目 positive');
    assert.ok(sent.system_prompt.includes('CUSTOM_PLANNING_NEGATIVE_禁止编造镜头'), 'system_prompt 必须包含非空 negative 约束');
    assert.ok(!sent.system_prompt.includes('内置默认'), '命中自定义库时不应使用内置模板');
    assert.ok(!String(sent.message).includes('当前剧集提示词库中的'), 'user 指令不得再声称引用未传入的提示词库文档');
    assert.match(String(sent.message), /从 0 开始/);
    assert.ok(!h.toastEvents.some(t => t.isError), '生成过程不应出现 error toast');

    // 持久化冷读回读与写后界面刷新
    const saved = JSON.parse(h.storage.getItem(WORKSPACE_KEY)).storyboard.outline;
    const parsed = JSON.parse(saved);
    assert.equal(parsed.shots[0].index, 0);
    assert.equal(parsed.shots[1].index, 1);
    await h.flush(40);
    const coreTextarea = h.root().querySelector('[data-outline-field="coreConflict"]');
    assert.ok(coreTextarea, '大纲生成后界面渲染核心冲突输入框');
    assert.equal(coreTextarea.value, parsed.coreConflict, '界面刷新后输入框值与落盘大纲一致');
  } finally {
    await h.cleanup();
  }
});

test('AC1: 支持 item_id 精确、name 与 tags 匹配；指定库 → episode 库 → active 库 → 其他库逐级回退，空 positive 不阻断回退', async () => {
  // 场景 1：pipeline 指定库优先于 active 库，且支持 tags 业务键匹配
  const h1 = await createHarness({
    step: 'video',
    pipelinePromptLibraryId: 'plib_pref',
    libraryPayload: { library: { active_library_id: 'plib_active', libraries: [
      { library_id: 'plib_pref', name: '指定提示词库' },
      { library_id: 'plib_active', name: '默认激活库' },
    ] } },
    itemsPayload: { items: [
      { item_id: 'it_pref_tag', library_id: 'plib_pref', name: '我的自定义分镜规划文档', tags: ['episode_prompt_segment_planning'], positive: 'POS_FROM_PREF_TAGS' },
      { item_id: 'it_active_id', library_id: 'plib_active', name: 'episode_prompt_segment_planning', tags: [], positive: 'POS_FROM_ACTIVE_ID' },
    ] },
  });
  try {
    await h1.clickFirst('[data-outline-generate]');
    await h1.waitFor(() => savedOutlineGenerated(h1), '场景1大纲生成');
    assert.ok(h1.chatRequests[0].body.system_prompt.includes('POS_FROM_PREF_TAGS'), '指定库优先且 tags 匹配生效');
  } finally { await h1.cleanup(); }

  // 场景 2：指定 episode 库条目 positive 为空白时跳过，回退到 active_library_id 库 item_id 精确匹配
  const h2 = await createHarness({
    step: 'video',
    pipelinePromptLibraryId: 'episode',
    libraryPayload: { library: { active_library_id: 'plib_active', libraries: [
      { library_id: 'episode', name: '剧集库' },
      { library_id: 'plib_active', name: '默认激活库' },
    ] } },
    itemsPayload: { items: [
      { item_id: 'it_ep_blank', library_id: 'episode', name: 'episode_prompt_segment_planning', positive: '   ' },
      { item_id: 'episode_prompt_segment_planning', library_id: 'plib_active', name: '自定义文档名', positive: 'POS_FROM_ACTIVE_ITEM_ID' },
    ] },
  });
  try {
    await h2.clickFirst('[data-outline-generate]');
    await h2.waitFor(() => savedOutlineGenerated(h2), '场景2大纲生成');
    assert.ok(h2.chatRequests[0].body.system_prompt.includes('POS_FROM_ACTIVE_ITEM_ID'), '空白 positive 跳过并回退 active 库 item_id 精确匹配');
  } finally { await h2.cleanup(); }

  // 场景 3：前三级库均无匹配条目时，回退到其余包含匹配条目的库（name 精确匹配）
  const h3 = await createHarness({
    step: 'video',
    pipelinePromptLibraryId: 'plib_missing',
    libraryPayload: { library: { active_library_id: 'plib_active_empty', libraries: [
      { library_id: 'plib_missing', name: '空指定库' },
      { library_id: 'plib_active_empty', name: '空激活库' },
      { library_id: 'plib_extra', name: '扩展共享库' },
    ] } },
    itemsPayload: { items: [
      { item_id: 'it_extra_name', library_id: 'plib_extra', name: 'episode_prompt_segment_planning', positive: 'POS_FROM_EXTRA_NAME' },
    ] },
  });
  try {
    await h3.clickFirst('[data-outline-generate]');
    await h3.waitFor(() => savedOutlineGenerated(h3), '场景3大纲生成');
    assert.ok(h3.chatRequests[0].body.system_prompt.includes('POS_FROM_EXTRA_NAME'), '其他库 name 匹配兜底命中');
    assert.match(h3.root().innerHTML, /扩展共享库/, '链路文案显示实际命中的扩展库名称');
  } finally { await h3.cleanup(); }
});

test('AC2: 生产空库列表与条目 positive 空白（即使带 text）均回退内置兜底模板，user 指令明确 index 从 0 整数契约，界面标识内置默认', async () => {
  const hEmpty = await createHarness({
    step: 'video',
    libraryPayload: { library: { active_library_id: '', libraries: [] } },
  });
  try {
    assert.match(hEmpty.root().innerHTML, /内置默认提示词库/, '空库时顶部链路文案可辨识为内置默认模板');
    await hEmpty.clickFirst('[data-outline-generate]');
    await hEmpty.waitFor(() => savedOutlineGenerated(hEmpty), '空库内置模板生成大纲');
    const sent = hEmpty.chatRequests[0].body;
    assertSystemPromptNonBlank(sent.system_prompt);
    assert.match(sent.system_prompt, /资深短剧分镜规划导演/);
    assert.match(sent.system_prompt, /index 必须是 JSON 整数数字/);
    assert.match(sent.system_prompt, /从 0 开始连续递增/);
    assert.match(sent.system_prompt, /"index":\s*0/);
    assert.match(sent.system_prompt, /负面约束：/);
    assert.ok(!String(sent.message).includes('请严格按照当前剧集提示词库中的'), 'user 指令移除幻觉文档引用');
    assert.match(String(sent.message), /index 必须是整数数字且从 0 开始连续递增/);
    assert.match(String(sent.message), /严禁使用字符串数字/);
    assert.match(String(sent.message), /shotType 只能是 A、B、C、D/);
    assert.match(String(sent.message), /keyBeats 至少包含 2 条/);
  } finally { await hEmpty.cleanup(); }

  const hBlank = await createHarness({
    step: 'video',
    libraryPayload: { library: { active_library_id: 'plib_b', libraries: [{ library_id: 'plib_b', name: '空白正文库' }] } },
    itemsPayload: { items: [{ item_id: 'b1', library_id: 'plib_b', name: 'episode_prompt_segment_planning', positive: '   ', text: 'SHOULD_NOT_REPLACE_BLANK_POSITIVE' }] },
  });
  try {
    await hBlank.clickFirst('[data-outline-generate]');
    await hBlank.waitFor(() => savedOutlineGenerated(hBlank), '空白 positive 回退内置生成');
    const sys = hBlank.chatRequests[0].body.system_prompt;
    assert.ok(!sys.includes('SHOULD_NOT_REPLACE_BLANK_POSITIVE'), '条目 positive 空白时必须走内置兜底而非 text 字段');
    assert.match(sys, /资深短剧分镜规划导演/);
    assert.match(hBlank.root().innerHTML, /内置默认提示词库/);
  } finally { await hBlank.cleanup(); }
});

test('AC2 / GW-DoD 异步-失败、异步-写后刷新: 模型仍返回从 1 编号时明确报错且不覆盖已保存大纲，恢复后正常刷新落盘', async () => {
  const goodA = validOutline('初始已保存的正确核心冲突');
  const h = await createHarness({ step: 'video', initialOutline: JSON.stringify(goodA, null, 2) });
  try {
    const badOneBased = validOutline('错误的一起始编号大纲');
    badOneBased.shots = badOneBased.shots.map((s, i) => ({ ...s, index: i + 1 }));
    h.queueChatReply(JSON.stringify(badOneBased));
    await h.clickFirst('[data-outline-generate]');
    await h.waitFor(() => h.toastEvents.some(t => t.isError), '出现 error 提示');
    const errToast = h.toastEvents.filter(t => t.isError).pop();
    assert.ok(errToast.text.includes('shots[0].index 必须为 0'), `错误提示与校验规则一致，实际：${errToast.text}`);
    const unchanged = JSON.parse(h.readWorkspace().storyboard.outline);
    assert.equal(unchanged.coreConflict, goodA.coreConflict, '失败时不得覆盖已保存的正确大纲');

    // 恢复合法模型返回（index=0 起）→ 成功覆盖并刷新界面
    const goodB = validOutline('修复后重新生成的正确核心冲突');
    h.queueChatReply(JSON.stringify(goodB));
    await h.clickFirst('[data-outline-generate]');
    await h.waitFor(() => {
      const o = JSON.parse(h.readWorkspace().storyboard.outline);
      return o.coreConflict === goodB.coreConflict;
    }, '合法返回成功覆盖大纲');
    const afterSuccess = h.toastEvents.filter(t => !t.isError).pop();
    assert.ok(afterSuccess && afterSuccess.text.includes('大纲'), '成功后有明确非错误提示');
    await h.flush(40);
    assert.equal(h.root().querySelector('[data-outline-field="coreConflict"]').value, goodB.coreConflict, '界面输入框刷新为最新落盘值');
  } finally { await h.cleanup(); }
});

test('AC2 / GW-DoD 异步-失败: /api/prompt-libraries 或 /items 异常回落内置模板不伪装自定义成功（附慢响应不提前覆盖健壮性验证）', async () => {
  // 场景 A：/api/prompt-libraries 接口失败 → 显式 fallback 空库 → 内置模板兜底生成成功，顶部显示内置默认而非自定义库
  const hLibFail = await createHarness({ step: 'video', librariesError: true });
  try {
    assert.match(hLibFail.root().innerHTML, /内置默认提示词库/);
    await hLibFail.clickFirst('[data-outline-generate]');
    await hLibFail.waitFor(() => savedOutlineGenerated(hLibFail), '库目录异常时内置兜底生成完成');
    assertSystemPromptNonBlank(hLibFail.chatRequests[0].body.system_prompt);
    assert.match(hLibFail.chatRequests[0].body.system_prompt, /资深短剧分镜规划导演/);
    assert.ok(hLibFail.root().textContent.includes('内置默认提示词库'), '界面未把失败伪装成自定义库成功');
  } finally { await hLibFail.cleanup(); }

  // 场景 B：库对象存在（无内嵌 items）但 /items 接口失败 → 降级为空条目 → 内置兜底模板成功生成
  const hItemsFail = await createHarness({
    step: 'video',
    libraryPayload: { library: { active_library_id: 'plib_x', libraries: [{ library_id: 'plib_x', name: '异常条目库' }] } },
    itemsError: true,
  });
  try {
    assert.ok(hItemsFail.apiCalls.some(c => c.url === '/api/prompt-libraries/items'), '库无内嵌 items 时尝试拉取 /items');
    await hItemsFail.clickFirst('[data-outline-generate]');
    await hItemsFail.waitFor(() => savedOutlineGenerated(hItemsFail), '/items 异常时内置兜底生成完成');
    assert.match(hItemsFail.chatRequests[0].body.system_prompt, /资深短剧分镜规划导演/);
    assert.match(hItemsFail.root().innerHTML, /内置默认提示词库/);
  } finally { await hItemsFail.cleanup(); }

  // 场景 C：慢响应（延迟 1200ms）期间不得提前用模型结果覆盖已保存大纲，完成后一次性写入正确数据
  const beforeConflict = '慢响应前已保存的旧核心冲突内容';
  const hSlow = await createHarness({ step: 'video', initialOutline: JSON.stringify(validOutline(beforeConflict), null, 2) });
  try {
    hSlow.setChatDelay(1200);
    const startAt = Date.now();
    hSlow.root().querySelector('[data-outline-generate]').click();
    await hSlow.waitFor(() => hSlow.chatRequests.length === 1, '慢响应请求已发出');
    await hSlow.flush(200);
    assert.equal(JSON.parse(hSlow.readWorkspace().storyboard.outline).coreConflict, beforeConflict, '慢响应未返回前不得提前写入模型大纲结果');
    await hSlow.waitFor(() => savedOutlineGenerated(hSlow, '沈砚必须在封城前夺回被调换的军防图'), '慢响应完成后写入模型返回的新大纲', 4000);
    assert.ok(Date.now() - startAt >= 1150, '确实经历了慢响应等待');
    await hSlow.flush(80);
  } finally { await hSlow.cleanup(); }
});

test('AC3 / GW-DoD 选中态: 11 个内置模板 key 全经真实入口注入非空 system_prompt，子步骤胶囊选中态切换与往返正确', async () => {
  const h = await createHarness({ step: 'script', scriptMode: 'planning' });
  try {
    const captured = [];
    const recordSince = async (before, label, waitPredicate) => {
      await waitFor(waitPredicate, `${label} 完成`);
      const reqs = h.chatRequests.slice(before);
      assert.ok(reqs.length >= 1, `${label} 应发出模型请求`);
      return reqs.map(r => r.body.system_prompt);
    };

    // 1. episode_script_planning
    let b = h.chatRequests.length;
    await h.clickFirst('button[data-stage-start="script"],button[data-stage-retry="script"]', '规划模式生成剧本');
    let sysList = await recordSince(b, 'episode_script_planning', () => h.chatRequests.length > b && !h.toastEvents.some(t => t.isError && t.text.includes('请先在当前阶段')));
    await h.waitFor(() => sysList.some(s => s.includes('资深短剧编剧与故事架构师')), 'planning 内置模板注入');
    assert.ok(sysList.every(assertSystemPromptNonBlank));

    // 4. episode_script_review（剧本审核）
    b = h.chatRequests.length;
    await h.clickFirst('[data-script-review]', '剧本审核按钮');
    await h.waitFor(() => h.chatRequests.length > b, '剧本审核请求发出');
    await h.waitFor(() => h.chatRequests.slice(b).some(r => r.body.system_prompt.includes('严苛、专业的短剧剧本审核官')), 'script_review 内置模板注入');

    // 2. episode_script_writing（切换真实模式下拉为 writing）
    const modeSelect = h.root().querySelector('[data-script-mode]');
    assert.ok(modeSelect, '页面存在剧本模式下拉');
    modeSelect.value = 'writing';
    modeSelect.dispatchEvent({ type: 'change', bubbles: true, cancelable: true, preventDefault() {}, stopPropagation() {}, defaultPrevented: false });
    await h.flush(30);
    b = h.chatRequests.length;
    await h.clickFirst('button[data-stage-start="script"],button[data-stage-retry="script"]', '写作模式生成剧本');
    await h.waitFor(() => h.chatRequests.slice(b).some(r => r.body.system_prompt.includes('擅长把参考画面与既有剧情延展为连贯')), 'script_writing 内置模板注入');

    // 3. episode_script_polish
    const modeSelect2 = h.root().querySelector('[data-script-mode]');
    modeSelect2.value = 'polish';
    modeSelect2.dispatchEvent({ type: 'change', bubbles: true, cancelable: true, preventDefault() {}, stopPropagation() {}, defaultPrevented: false });
    await h.flush(30);
    b = h.chatRequests.length;
    await h.clickFirst('button[data-stage-start="script"],button[data-stage-retry="script"]', '优化模式生成剧本');
    await h.waitFor(() => h.chatRequests.slice(b).some(r => r.body.system_prompt.includes('资深剧本医生与改稿编剧')), 'script_polish 内置模板注入');

    // 5/6/7. episode_asset_character / scene / prop（资产提取一次真实按钮触发三个提示词）
    await h.switchStepAndWait('assets');
    b = h.chatRequests.length;
    await h.clickFirst('[data-assets-refresh]', '资产设定提取按钮');
    await h.waitFor(() => h.chatRequests.length >= b + 3, '三类资产提取请求全部发出');
    await h.waitFor(() => !h.toastEvents.some(t => t.isError && t.text.includes('提取')), '资产提取无错误');
    const assetSys = h.chatRequests.slice(b, b + 3).map(r => r.body.system_prompt);
    assetSys.forEach(assertSystemPromptNonBlank);
    assert.ok(assetSys.some(s => s.includes('影视美术统筹与角色设定师')), 'character 内置模板注入');
    assert.ok(assetSys.some(s => s.includes('影视美术场景统筹')), 'scene 内置模板注入');
    assert.ok(assetSys.some(s => s.includes('影视道具统筹')), 'prop 内置模板注入');

    // 8. episode_prompt_segment_planning（分镜大纲）
    await h.switchStepAndWait('video');
    b = h.chatRequests.length;
    await h.clickFirst('[data-outline-generate]', '分镜大纲按钮');
    await h.waitFor(() => savedOutlineGenerated(h), '分镜大纲生成完成');
    assert.ok(h.chatRequests.slice(b).some(r => r.body.system_prompt.includes('资深短剧分镜规划导演')), 'segment_planning 内置模板注入');

    // 9. episode_prompt_segment_split（点击真实子步骤 2 胶囊进入拆分步骤）
    const sub2 = h.root().querySelector('.btn-segmented-item[data-storyboard-substep="2"]');
    assert.ok(sub2, '存在子步骤 2 胶囊按钮');
    sub2.click();
    await h.flush(40);
    assert.equal(h.root().querySelector('.btn-segmented-item[data-storyboard-substep="2"]')?.getAttribute('aria-pressed'), 'true', '子步骤 2 胶囊激活态更新');
    b = h.chatRequests.length;
    await h.clickFirst('[data-shots-generate]', '确认大纲并拆分分镜按钮');
    await h.waitFor(() => (h.readWorkspace().storyboard?.shots || []).length > 0, '分镜拆分落盘');
    assert.ok(h.chatRequests.slice(b).some(r => r.body.system_prompt.includes('资深分镜师，擅长把已确认的分镜大纲拆分')), 'segment_split 内置模板注入');

    // 10. episode_prompt_segment_review（进入子步骤 3 审片并点击分镜审核按钮）
    const sub3 = h.root().querySelector('.btn-segmented-item[data-storyboard-substep="3"]');
    assert.ok(sub3, '存在子步骤 3 胶囊按钮');
    sub3.click();
    await h.flush(40);
    b = h.chatRequests.length;
    await h.clickFirst('[data-storyboard-review]', '分镜审核按钮');
    await h.waitFor(() => h.readWorkspace().storyboard?.review?.score === 86, '分镜审核结果落盘');
    assert.ok(h.chatRequests.slice(b).some(r => r.body.system_prompt.includes('严格、专业的分镜审核官')), 'segment_review 内置模板注入');

    // 11. episode_prompt_seedance_scene（视频脚本生成）
    await h.switchStepAndWait('audio_compose');
    b = h.chatRequests.length;
    await h.clickFirst('[data-video-scripts-generate]', '视频脚本生成按钮');
    await h.waitFor(() => (h.readWorkspace().videoScripts || []).length > 0, '视频脚本生成落盘');
    assert.ok(h.chatRequests.slice(b).some(r => r.body.system_prompt.includes('高级单镜视频生成提示词工程师')), 'seedance_scene 内置模板注入');

    // 选中态往返：切回分镜步骤，依次点击子步骤 3、2、1 胶囊，验证 aria-pressed 与实际渲染子步骤同步
    await h.switchStepAndWait('video');
    for (const target of [3, 2, 1]) {
      const capsule = h.root().querySelector(`.btn-segmented-item[data-storyboard-substep="${target}"]`);
      assert.ok(capsule, `子步骤 ${target} 胶囊存在`);
      capsule.click();
      await h.flush(30);
      for (const check of [1, 2, 3]) {
        const node = h.root().querySelector(`.btn-segmented-item[data-storyboard-substep="${check}"]`);
        assert.equal(node.getAttribute('aria-pressed'), check === target ? 'true' : 'false', `点击子步骤 ${target} 后胶囊 ${check} 选中态唯一且正确`);
      }
    }
  } finally {
    await h.cleanup();
  }
});

test('AC3: 内置分镜规划模板附带的字段结构示例 JSON 原样经真实 generateOutline 严格校验通过并落盘', async () => {
  const h = await createHarness({ step: 'video' });
  try {
    await h.clickFirst('[data-outline-generate]');
    await h.waitFor(() => h.chatRequests.length === 1 && savedOutlineGenerated(h), '首轮生成拿到真实注入提示词');
    const systemPrompt = h.chatRequests[0].body.system_prompt;
    const exampleLine = systemPrompt.split('\n').find(line => line.startsWith('{"coreConflict":'));
    assert.ok(exampleLine, '内置分镜规划模板 system_prompt 必须附带完整 JSON 字段结构示例');

    const before = h.readWorkspace().storyboard.outline;
    h.queueChatReply(exampleLine);
    await h.clickFirst('[data-outline-generate]');
    await h.waitFor(() => {
      const cur = h.readWorkspace().storyboard.outline;
      return cur !== before && JSON.parse(cur).shots.length === 2;
    }, '示例 JSON 直接作为模型返回通过严格大纲校验');
    const parsed = JSON.parse(h.readWorkspace().storyboard.outline);
    assert.equal(parsed.shots[0].index, 0);
    assert.equal(parsed.shots[1].index, 1);
    assert.equal(h.toastEvents.filter(t => t.isError).length, 0, '示例 JSON 不应触发任何格式错误提示');
  } finally { await h.cleanup(); }
});

test('AC4: 内嵌 items 旧契约不额外请求 /items，保持 id 精确匹配与 positive 优先级；库 id 归一兼容 id 与 library_id', async () => {
  const h = await createHarness({
    step: 'video',
    pipelinePromptLibraryId: 'episode',
    libraryPayload: {
      libraries: [{
        id: 'episode',
        name: '旧内嵌剧集库',
        items: [
          { id: 'pitem-name-collision', name: 'episode_prompt_segment_planning', positive: 'SHOULD_NOT_WIN_BY_NAME_WHEN_ID_DIFFERS' },
          { id: 'episode_prompt_segment_planning', name: '剧集大纲专属模板', positive: 'LEGACY_ID_MATCH_POSITIVE', negative: 'LEGACY_ID_MATCH_NEG' },
        ],
      }],
    },
  });
  try {
    assert.equal(h.apiCalls.filter(c => c.url === '/api/prompt-libraries/items').length, 0, '库对象已自带 items 时不得额外请求 /api/prompt-libraries/items');
    await h.clickFirst('[data-outline-generate]');
    await h.waitFor(() => savedOutlineGenerated(h), '旧契约下大纲生成');
    const sys = h.chatRequests[0].body.system_prompt;
    assert.ok(sys.includes('LEGACY_ID_MATCH_POSITIVE'), '按 item.id 精确匹配优先于 name 匹配');
    assert.ok(!sys.includes('SHOULD_NOT_WIN_BY_NAME_WHEN_ID_DIFFERS'));
    assert.ok(sys.includes('LEGACY_ID_MATCH_NEG'));
    assert.match(h.root().innerHTML, /旧内嵌剧集库 · 剧集大纲专属模板/);
  } finally { await h.cleanup(); }
});

test('GW-DoD 宽度 724/900/1440/1920 与主题 dark/light: 提示词来源文案在四种宽度与两种主题标识下均完整可辨识', async () => {
  const h = await createHarness({
    step: 'video',
    libraryPayload: { library: { active_library_id: 'plib_w', libraries: [{ library_id: 'plib_w', name: '多宽度验证提示词库' }] } },
    itemsPayload: { items: [{ item_id: 'pw1', library_id: 'plib_w', name: 'episode_prompt_segment_planning', tags: [], positive: 'WIDTH_THEME_TEST_CUSTOM_POSITIVE' }] },
  });
  try {
    for (const theme of ['dark', 'light']) {
      h.document.documentElement.setAttribute('data-theme', theme);
      for (const width of [724, 900, 1440, 1920]) {
        h.windowObj.innerWidth = width;
        // 通过真实公开接口 switchStep 触发产品 render() 重绘链路文案区域
        h.windowObj.switchStep('video');
        await h.flush(10);
        const html = h.root().innerHTML;
        assert.ok(html.includes('提示词链路锁定：'), `主题 ${theme} 宽度 ${width} 下展示提示词链路标识`);
        assert.ok(html.includes('多宽度验证提示词库 · episode_prompt_segment_planning'), `主题 ${theme} 宽度 ${width} 下来源库名与文档名完整呈现`);
        assert.ok(!html.includes('undefined'), '文案不出现未定义值');
      }
    }
  } finally { await h.cleanup(); }
});
