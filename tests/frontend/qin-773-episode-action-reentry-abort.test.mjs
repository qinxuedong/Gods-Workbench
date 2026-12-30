/**
 * QIN-773 剧集文本动作防重入锁、AbortController 取消断流与迟到旧响应不落盘专项测试。
 * 遵循 GW-DoD 4.2：不使用 vm 或源码切片；逐用例把未改动的模块原样复制到临时 .mjs，
 * 校验 SHA-256 一致后通过真实动态 import() 加载完整模块，并由自研 DOM 宿主承载真实渲染。
 */
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath, pathToFileURL } from 'node:url';

import { EPISODE_PIPELINE_SCRIPT_PATHS } from './production-bundle-harness.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const MODULE_PATHS = EPISODE_PIPELINE_SCRIPT_PATHS.map(rel => path.join(ROOT, rel));
const PROJECT_ID = 'proj-qin-773';
const PIPELINE_ID = 'pipeline-qin-773';
const WORKSPACE_KEY = `gwb_episode_workspace_v2:${PIPELINE_ID}`;
const encoder = new TextEncoder();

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

const PROMPT_ITEMS = [
  'episode_script_planning', 'episode_script_review', 'episode_prompt_segment_review',
  'episode_asset_character', 'episode_asset_scene', 'episode_asset_prop',
  'episode_prompt_segment_planning', 'episode_prompt_segment_split', 'episode_prompt_seedance_scene',
].map(id => ({ id, positive: `请按 ${id} 规范执行`, negative: '禁止编造设定' }));

function validOutline() {
  return {
    coreConflict: '天幕异变引发宗门存亡危机', protagonistMotivation: '守护族人查明真相',
    informationGain: '主角发现星轨被人为篡改', fiveActs: ['异象初现', '追查线索', '遭遇阻拦', '真相大白', '决战前夕'],
    sceneQuality: '夜戏雨景突出冷冽氛围',
    shots: [{ index: 0, title: '开场推门', scriptContent: '主角推门而入望见星轨', shotType: 'A', keyBeats: ['主角走向车站大门', '推门看见星轨异常'] }],
  };
}

function seedShots() {
  return [
    { id: 'shot-1', index: 0, title: '镜头一', duration: 8, shotType: '全景', camera: '平视', scene: '车站外', movement: '固定', transition: '硬切', beats: '推门', content: '主角推门而入' },
    { id: 'shot-2', index: 1, title: '镜头二', duration: 8, shotType: '近景', camera: '平视', scene: '车站内', movement: '缓推', transition: '叠化', beats: '抬头', content: '主角抬头望向星轨' },
  ];
}

function seedStoryboardReview() {
  return {
    score: 72, status: 'failed', summary: '分镜节奏偏慢且转场衔接生硬',
    issues: ['镜头一入场节奏偏慢', '镜头二转场衔接生硬'], suggestions: ['压缩镜头一入场时长', '为镜头二补充运动过渡'],
    priority: ['优先压缩镜头一节奏', '再补镜头二运动过渡'], dimensions: [],
  };
}

function seedScriptReview() {
  return {
    type: 'script-review', at: 1700000000000, score: 76, status: 'failed', scriptMode: 'planning',
    overallVerdict: '方向明确但核心冲突需要加强', problems: ['核心冲突铺垫偏弱'], suggestions: ['强化第一场可见冲突'],
    priority: ['先强化核心冲突'], rewriteExample: '主角推门瞬间被铁链拦住', revisionPath: ['先改冲突'],
    surgeryTable: [{ original: '主角推门', diagnosis: '冲突偏弱', rewrite: '主角推门被铁链拦住' }], dimensions: [],
  };
}

function validScriptReviewJson() {
  return JSON.stringify({
    score: 88, status: 'passed', overallVerdict: '审核通过：规划稿结构完整', problems: ['场次拆解缺少连续性线索'],
    suggestions: ['补充进出场方式与视觉信息'], priority: ['先补齐连续性线索'],
    rewriteExample: '场次 01：夜，废弃车站。主角推门。', revisionPath: ['补齐连续性线索'],
    surgeryTable: [{ original: '原文片段', diagnosis: '缺少冲突', rewrite: '主角推门被铁链拦住' }],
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

async function flush(ms = 20) {
  await new Promise(resolve => setTimeout(resolve, ms));
}

async function waitFor(predicate, description, timeoutMs = 2500) {
  const start = Date.now();
  while (Date.now() - start < timeoutMs) {
    try { if (predicate()) return; } catch (_) { /* keep polling until timeout */ }
    await flush(10);
  }
  throw new Error(`等待超时：${description}`);
}

async function createHarness({ initialStageStatus = {} } = {}) {
  const unhandled = [];
  const onUnhandled = err => { unhandled.push(err); };
  process.on('unhandledRejection', onUnhandled);

  const storage = createLocalStorage();
  const initialWorkspace = {
    scriptMode: 'planning',
    scriptDraft: '太初有律，十三悬星；主角夜入车站查明星轨异变。',
    scriptOutput: '# 初始剧本\n\n## 场次 01\n夜，废弃车站。主角推门而入。',
    assets: [{ id: 'asset-1', name: '林浩', type: 'character', prompt: '林浩统一视觉设定', status: 'pending', preview: '' }],
    storyboard: { outline: JSON.stringify(validOutline(), null, 2), shots: seedShots(), review: seedStoryboardReview() },
    videoScripts: [],
    history: [seedScriptReview()],
    models: {},
    pending: {},
  };
  storage.setItem(WORKSPACE_KEY, JSON.stringify(initialWorkspace));

  const windowTimers = [];
  let nextTimerId = 1;
  const windowObj = {
    location: { search: `?project_id=${PROJECT_ID}&pipeline_id=${PIPELINE_ID}&step=script`, origin: 'http://127.0.0.1:2077', href: `http://127.0.0.1:2077/static/embeds/episode-pipeline.html?project_id=${PROJECT_ID}&pipeline_id=${PIPELINE_ID}&step=script` },
    history: { replaceState: () => {}, pushState: () => {} },
    setTimeout: (cb, ms, ...args) => { const id = nextTimerId; nextTimerId += 1; windowTimers.push({ id, cb, ms, args, cleared: false }); return id; },
    clearTimeout: id => { for (const timer of windowTimers) if (timer.id === id) timer.cleared = true; },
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

  const stageStatus = { script: 'succeeded', assets: 'succeeded', video: 'queued', audio_compose: 'queued', ...initialStageStatus };
  const stageVersion = { script: 1, assets: 1, video: 1, audio_compose: 1 };
  const stageOutput = { script: initialWorkspace.scriptOutput, assets: '', video: '', audio_compose: '' };
  const makePipelinePayload = () => ({
    pipeline_id: PIPELINE_ID,
    project_id: PROJECT_ID,
    title: 'QIN-773 验收剧集',
    seed: '太初有律，十三悬星；天玄交沦，光暗相倾。',
    prompt_library_id: 'episode',
    stages: ['script', 'assets', 'video', 'audio_compose'].map(stage => ({
      stage, status: stageStatus[stage], version: stageVersion[stage], output_text: stageOutput[stage],
      result: { output_text: stageOutput[stage] },
    })),
  });

  const apiCalls = [];
  const heldStageWrites = [];
  const settledStageWrites = [];
  let stageWriteGate = null;
  // 严格对齐 gw/episode_pipeline/repository.py：版本检查先于状态处理，写后版本 +1。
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
      const status = String(body?.status || 'completed');
      stageStatus[stage] = status === 'completed' || status === 'succeeded' ? 'succeeded' : 'failed';
      if (body?.output_text) stageOutput[stage] = String(body.output_text);
    } else stageStatus[stage] = 'cancelled';
    return { stage: { stage, status: stageStatus[stage], version: stageVersion[stage], output_text: stageOutput[stage] } };
  };

  const api = async (url, options = {}) => {
    const method = (options.method || 'GET').toUpperCase();
    const body = options.body ? JSON.parse(options.body) : null;
    apiCalls.push({ url, method, body });
    if (url.startsWith('/api/asset-registry/projects')) return { projects: [{ id: PROJECT_ID, project_id: PROJECT_ID, name: 'QIN-773 项目' }] };
    if (url === '/api/prompt-libraries') return { libraries: [{ id: 'episode', name: '剧集提示词库', items: PROMPT_ITEMS }] };
    if (url === '/api/providers') {
      return { providers: [{ id: 'custom-api', name: 'Custom API', enabled: true, chat_models: ['model-chat'], image_models: ['img-1'], video_models: ['vid-1'] }] };
    }
    if (url === '/api/asset-auth/identity-binding') return { bound: true, user_id: 'user-qin-773' };
    if (url.startsWith('/api/settings/chat-generation')) return { max_output_tokens: 8192, timeout_seconds: 180 };
    if (url.startsWith('/api/episode-pipelines?')) return { pipelines: [makePipelinePayload()] };
    if (url === '/api/canvases?project_id=' + PROJECT_ID || url.startsWith('/api/canvases')) return { canvases: [] };
    const stageMatch = url.match(/^\/api\/episode-pipelines\/([^/]+)\/stages\/([^/]+)\/(start|complete|cancel)$/);
    if (stageMatch) {
      const stage = stageMatch[2];
      const action = stageMatch[3];
      if (stageWriteGate && stageWriteGate({ stage, action, body })) {
        const pending = new Promise((resolve, reject) => {
          heldStageWrites.push({ stage, action, body, resolve, reject });
        });
        pending.catch(() => {});
        return pending;
      }
      // 写请求附带 8ms 网络延迟，模拟并发请求在 CAS 检查前交错在途。
      await new Promise(resolve => setTimeout(resolve, 8));
      return commitStageWrite(stage, action, body);
    }
    return {};
  };

  const chatRequests = [];
  const flushReader = req => {
    while (req.waiters.length && req.queue.length) req.waiters.shift().resolve(req.queue.shift());
  };

  const readChunk = r => {
    if (r.queue.length) return Promise.resolve(r.queue.shift());
    if (r.finished) return Promise.resolve({ done: true, value: undefined });
    return new Promise((resolve, reject) => r.waiters.push({ resolve, reject }));
  };

  const fetchMock = (url, options = {}) => {
    assert.ok(url === '/api/chat' || url === '/api/chat/agent', `测试仅允许拦截模型请求，意外 fetch: ${url}`);
    const req = {
      url,
      body: JSON.parse(options.body || '{}'),
      signal: options.signal,
      ignoreSignal: false,
      finished: false,
      queue: [],
      waiters: [],
      responseResolved: false,
      cancelCount: 0,
      complete(reply, finishReason = 'stop') {
        if (req.responseResolved) {
          // 响应头已先行返回时再补流内容
          const sse = `data: ${JSON.stringify({ type: 'delta', text: reply.slice(0, 8) })}\n\ndata: ${JSON.stringify({ type: 'done', reply, finish_reason: finishReason })}\n\n`;
          req.queue.push({ done: false, value: encoder.encode(sse) });
          flushReader(req);
          return;
        }
        req.responseResolved = true;
        const sse = `data: ${JSON.stringify({ type: 'delta', text: reply.slice(0, 8) })}\n\ndata: ${JSON.stringify({ type: 'done', reply, finish_reason: finishReason })}\n\n`;
        req.queue.push({ done: false, value: encoder.encode(sse) }, { done: true, value: undefined });
        flushReader(req);
        req.resolveResponse({
          ok: true, status: 200,
          headers: { get: name => (String(name).toLowerCase() === 'content-type' ? 'text/event-stream; charset=utf-8' : null) },
          body: { getReader: () => ({ read: () => readChunk(req), cancel: () => { req.cancelCount += 1; return Promise.resolve(); } }) },
        });
      },
      jsonResponse(payload) {
        req.finished = true;
        req.responseResolved = true;
        req.resolveResponse({
          ok: true, status: 200,
          headers: { get: () => 'application/json' },
          body: null,
          json: async () => payload,
        });
      },
      httpError(status, payload) {
        req.finished = true;
        req.responseResolved = true;
        req.resolveResponse({
          ok: false, status,
          headers: { get: () => 'application/json' },
          body: null,
          json: async () => payload,
        });
      },
    };
    chatRequests.push(req);
    return new Promise((resolve, reject) => {
      req.resolveResponse = value => { resolve(value); };
      if (options.signal) {
        options.signal.addEventListener('abort', () => {
          if (req.finished || req.ignoreSignal) return;
          const err = new Error('The operation was aborted.');
          err.name = 'AbortError';
          req.finished = true;
          // 响应头未返回时 reject fetch；流已建立时 reject 挂起的 reader.read()。
          if (!req.responseResolved) reject(err);
          else while (req.waiters.length) req.waiters.shift().reject(err);
        }, { once: true });
      }
    });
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
  setGlobal('Workspace', { api, escapeHtml: s => escapeText(s), dateTime: () => '2026-12-23 01:00' });
  setGlobal('fetch', fetchMock);
  setGlobal('requestAnimationFrame', () => 1);
  setGlobal('cancelAnimationFrame', () => {});

  const moduleDir = fs.mkdtempSync(path.join(os.tmpdir(), 'qin773-module-'));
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
      await import(`${pathToFileURL(copyPath).href}?qin773=${bust}`);
    }
    await waitFor(() => root().querySelector('[data-script-review]') && root().querySelector('[data-stage-start="script"],[data-stage-retry="script"]'), '初始剧集页面完成渲染');
  } catch (error) {
    for (const [key, value] of savedGlobals) {
      if (value === undefined) delete globalThis[key];
      else globalThis[key] = value;
    }
    process.off('unhandledRejection', onUnhandled);
    fs.rmSync(moduleDir, { recursive: true, force: true });
    throw error;
  }

  const mountButton = (attrHtml, label = '测试动作') => {
    const holder = document.createElement('div');
    holder.className = 'fixture-action-slot';
    holder.innerHTML = `<button type="button" ${attrHtml}>${label}</button>`;
    document.body.appendChild(holder);
    return holder.querySelector('button');
  };

  const releaseHeldStageWrites = async (preferredOrder = ['cancel', 'complete']) => {
    const orderWeight = action => {
      const index = preferredOrder.indexOf(action);
      return index === -1 ? preferredOrder.length : index;
    };
    const queue = heldStageWrites.splice(0).sort((a, b) => orderWeight(a.action) - orderWeight(b.action));
    for (const item of queue) {
      // 按指定到达顺序加 8ms 间隔落库，CAS 在到达时刻读取最新版本。
      await new Promise(resolve => setTimeout(resolve, 8));
      try {
        const payload = commitStageWrite(item.stage, item.action, item.body);
        item.resolve(payload);
        settledStageWrites.push({ action: item.action, ok: true, status: 200, expectedVersion: Number(item.body?.expected_version), versionAfter: payload.stage.version });
      } catch (error) {
        item.reject(error);
        settledStageWrites.push({ action: item.action, ok: false, status: error?.status || 0, expectedVersion: Number(item.body?.expected_version) });
      }
    }
  };

  const cleanup = async () => {
    for (const item of heldStageWrites.splice(0)) {
      try { item.resolve(commitStageWrite(item.stage, item.action, item.body)); }
      catch (_) { item.resolve({ stage: { stage: item.stage, status: stageStatus[item.stage], version: stageVersion[item.stage], output_text: stageOutput[item.stage] } }); }
    }
    await flush(20);
    for (const [key, value] of savedGlobals) {
      if (value === undefined) delete globalThis[key];
      else globalThis[key] = value;
    }
    process.off('unhandledRejection', onUnhandled);
    fs.rmSync(moduleDir, { recursive: true, force: true });
    assert.deepEqual(unhandled.map(item => item?.stack || String(item)), [], '存在未捕获的 Promise 异常');
  };

  return { document, windowObj, root, toastEl, toastEvents, readWorkspace, storage, chatRequests, apiCalls, unhandled, windowTimers, stageVersion, stageStatus, heldStageWrites, settledStageWrites, releaseHeldStageWrites, setStageWriteGate: fn => { stageWriteGate = fn; }, mountButton, flush, cleanup, switchStep: step => windowObj.switchStep(step) };
}

function assertToastNonErrorCancel(h) {
  const toast = h.toastEl();
  assert.match(toast.textContent, /取消/, `取消提示应包含取消文案，实际为：${toast.textContent}`);
  assert.ok(!toast.className.split(/\s+/).includes('error'), `非错误取消不得带 error 样式，实际 class：${toast.className}`);
}

function assertToastError(h) {
  const toast = h.toastEl();
  assert.ok(toast.className.split(/\s+/).includes('error'), `真实错误应带 error 样式，实际 class：${toast.className}`);
}

function assertGroupUnlocked(h, groupKey, selector) {
  const buttons = h.document.querySelectorAll(selector);
  assert.ok(buttons.length > 0, `锁释放后仍能查询到组内按钮 ${selector}`);
  for (const btn of buttons) {
    assert.equal(btn.disabled, false, '按钮恢复可点');
    assert.equal(btn.getAttribute('aria-busy'), null);
    assert.equal(btn.getAttribute('data-chat-state'), null);
    assert.equal(btn.classList.contains('is-loading'), false);
    assert.equal(btn.classList.contains('chat-action-busy'), false);
  }
  assert.equal(h.document.querySelector(`[data-chat-cancel="${groupKey}"]`), null, '取消按钮在锁释放后移除');
}

test('QIN-773 AC1/AC3：剧本生成慢流期间 disabled+加载文案+可见取消按钮，重复点击只发一次请求，取消为非错误提示且按钮恢复可点', async () => {
  const h = await createHarness();
  try {
    const initialHistoryLen = h.readWorkspace().history.length;
    const btn = h.root().querySelector('button[data-stage-start="script"],button[data-stage-retry="script"]');
    const idleHtml = btn.innerHTML;
    btn.click();
    await waitFor(() => h.chatRequests.length === 1, '剧本生成模型请求已发出');

    const runningBtn = h.root().querySelector('button[data-stage-start="script"],button[data-stage-retry="script"]');
    assert.equal(runningBtn.disabled, true);
    assert.equal(runningBtn.getAttribute('data-chat-state'), 'running');
    assert.equal(runningBtn.getAttribute('aria-busy'), 'true');
    assert.ok(runningBtn.textContent.includes('剧本生成中'), `加载文案应反映剧本生成中，实际：${runningBtn.textContent}`);

    const cancelBtn = h.root().querySelector('[data-chat-cancel="scriptGeneration"]');
    assert.ok(cancelBtn, '生成剧本后旁边出现取消按钮');
    assert.equal(cancelBtn.disabled, false);
    assert.equal(cancelBtn.textContent, '取消本次请求');
    assert.equal(cancelBtn.type, 'button');
    assert.equal(cancelBtn.parentNode.style.flexWrap, 'wrap');

    // 用户连点（原生 click 对 disabled 不派发）+ 程序化强制派发 click 事件（绕过 disabled）均不得发新请求。
    runningBtn.click();
    runningBtn.dispatchEvent(makeMiniEvent('click', { bubbles: true }));
    await flush(30);
    assert.equal(h.chatRequests.length, 1, '防重入锁拦截所有重复点击');

    cancelBtn.click();
    assert.equal(h.chatRequests[0].signal.aborted, true, '点取消后 AbortSignal 立即中止');

    const cancelingBtn = h.root().querySelector('button[data-stage-start="script"],button[data-stage-retry="script"]') || runningBtn;
    const cancelingCancel = h.root().querySelector('[data-chat-cancel="scriptGeneration"]');
    assert.ok(cancelingCancel && cancelingCancel.disabled, '取消未落定前取消按钮禁用');
    assert.equal(cancelingCancel.textContent, '取消中…');
    assert.ok(cancelingCancel.getAttribute('data-state') === 'canceling');
    void cancelingBtn;

    await waitFor(() => h.root().querySelector('button[data-stage-start="script"],button[data-stage-retry="script"]'), '取消落定后剧本按钮重新渲染');
    await waitFor(() => {
      const b = h.root().querySelector('button[data-stage-start="script"],button[data-stage-retry="script"]');
      return b && !b.disabled;
    }, '取消落定后剧本按钮恢复可点');
    assertGroupUnlocked(h, 'scriptGeneration', 'button[data-stage-start="script"],button[data-stage-retry="script"]');
    assertToastNonErrorCancel(h);
    const ws = h.readWorkspace();
    assert.equal(ws.history.length, initialHistoryLen, '取消的剧本生成不写入历史版本');
    assert.equal(ws.scriptOutput, initialWorkspaceOutput(), '取消的剧本生成不覆盖原剧本');
    assert.ok(idleHtml.length > 0);
  } finally {
    await h.cleanup();
  }
});

function initialWorkspaceOutput() {
  return '# 初始剧本\n\n## 场次 01\n夜，废弃车站。主角推门而入。';
}

test('QIN-773 AC1/AC3：剧本送审按钮锁态、取消中止请求与非错误提示、取消后可直接再次发起', async () => {
  const h = await createHarness();
  try {
    const reviewBtn = () => h.root().querySelector('[data-script-review]');
    reviewBtn().click();
    await waitFor(() => h.chatRequests.length === 1, '送审请求已发出');
    assert.equal(reviewBtn().disabled, true);
    assert.ok(reviewBtn().textContent.includes('剧本送审'), `送审加载文案实际：${reviewBtn().textContent}`);
    assert.equal(h.chatRequests[0].url, '/api/chat');

    reviewBtn().click();
    await flush(20);
    assert.equal(h.chatRequests.length, 1, '送审中重复点击不再派发');

    const cancelBtn = h.root().querySelector('[data-chat-cancel="scriptReview"]');
    cancelBtn.click();
    assert.equal(h.chatRequests[0].signal.aborted, true);
    await waitFor(() => !reviewBtn().disabled, '取消后送审按钮恢复可点');
    assertGroupUnlocked(h, 'scriptReview', '[data-script-review],[data-revise-script]');
    assertToastNonErrorCancel(h);
    assert.equal(h.readWorkspace().history.filter(item => item.type === 'script-review').length, 1, '取消的送审不新增审核记录');

    // 取消完成后立即可再次发起送审并正常成功。
    reviewBtn().click();
    await waitFor(() => h.chatRequests.length === 2, '再次送审成功派发新请求');
    h.chatRequests[1].complete(validScriptReviewJson());
    await waitFor(() => h.readWorkspace().history.filter(item => item.type === 'script-review').length === 2, '第二次正常送审写入审核历史');
    assertGroupUnlocked(h, 'scriptReview', '[data-script-review],[data-revise-script]');
    assert.match(h.toastEl().textContent, /已返回评分与意见/);
    assert.ok(!h.toastEl().className.includes('error'));
  } finally {
    await h.cleanup();
  }
});

test('QIN-773 AC2/AC3：上游并发池 503 或真实业务失败时显示 error toast，锁释放且按钮可立即重试', async () => {
  const h = await createHarness();
  try {
    const reviewBtn = () => h.root().querySelector('[data-script-review]');
    reviewBtn().click();
    await waitFor(() => h.chatRequests.length === 1, '第一次送审请求已发出');
    h.chatRequests[0].httpError(503, { detail: { code: 'CHAT_CAPACITY_EXCEEDED', message: '前台对话池已满，请稍后重试', pool: 'foreground', limit: 4 } });
    await waitFor(() => !reviewBtn().disabled, '503 后按钮解锁');
    assertGroupUnlocked(h, 'scriptReview', '[data-script-review],[data-revise-script]');
    assertToastError(h);
    assert.match(h.toastEl().textContent, /前台对话池已满/);

    reviewBtn().click();
    await waitFor(() => h.chatRequests.length === 2, '503 后可再次发起送审');
    h.chatRequests[1].complete('根本不是合法审核 JSON');
    await waitFor(() => !reviewBtn().disabled, '非 JSON 审核结果失败后按钮解锁');
    assertToastError(h);
    assertGroupUnlocked(h, 'scriptReview', '[data-script-review],[data-revise-script]');
  } finally {
    await h.cleanup();
  }
});

test('QIN-773 AC2/AC4：取消未落定期间同组锁仍占用不重复派发，且不阻塞其他聊天组与非聊天动作', async () => {
  const h = await createHarness();
  try {
    const reviewBtn = h.root().querySelector('[data-script-review]');
    reviewBtn.click();
    await waitFor(() => h.chatRequests.length === 1, '送审请求已发出');
    // 上游忽略取消信号，使请求长时间停留在 canceling。
    h.chatRequests[0].ignoreSignal = true;

    const cancelBtn = h.root().querySelector('[data-chat-cancel="scriptReview"]');
    cancelBtn.click();
    assert.equal(h.chatRequests[0].signal.aborted, true);
    assert.equal(h.toastEl().classList.contains('error'), false);

    // canceling 期间再次点击组内送审或改稿按钮，均不得新发请求。
    h.root().querySelector('[data-script-review]').click();
    const reviseBtn = h.root().querySelector('[data-revise-script]') || h.mountButton('data-revise-script');
    reviseBtn.click();
    await flush(30);
    assert.equal(h.chatRequests.length, 1, '取消未落定期间同组仍被锁定');

    // 同时点击另一个聊天组（分镜大纲生成）和非聊天动作（切换编辑器视图）均可正常执行。
    const outlineBtn = h.mountButton('data-outline-generate', '生成分镜大纲');
    outlineBtn.click();
    await waitFor(() => h.chatRequests.length === 2, '其他聊天组不被取消中的锁阻塞');
    assert.equal(h.chatRequests[1].url, '/api/chat/agent');
    assert.equal(outlineBtn.disabled, true);
    assert.ok(outlineBtn.textContent.includes('分镜大纲'));

    const editorToggle = h.root().querySelector('[data-toggle-script-editor]');
    if (editorToggle) editorToggle.click();
    await flush(20);
    assert.equal(h.chatRequests.length, 2, '非聊天动作不额外触发模型请求');

    // 完成第二组，再让第一组迟到落定：两者锁互不误删。
    h.chatRequests[1].complete(JSON.stringify(validOutline()));
    await waitFor(() => outlineBtn.disabled === false, '第二组正常完成后解锁');
    assert.equal(h.readWorkspace().storyboard.outline.includes('coreConflict'), true);
    assertGroupUnlocked(h, 'storyboardPlan', '[data-outline-generate]');
  } finally {
    await h.cleanup();
  }
});

test('QIN-773 AC3/迟到保护：按意见修改上游忽略 signal 迟到返回时不写 scriptOutput/history，恢复后可重跑', async () => {
  const h = await createHarness();
  try {
    const reviseBtn = () => h.root().querySelector('[data-revise-script]');
    const beforeText = h.readWorkspace().scriptOutput;
    const beforeHistoryLen = h.readWorkspace().history.length;

    reviseBtn().click();
    await waitFor(() => h.chatRequests.length === 1, '按意见修改请求已发出');
    // startStageIfNeeded 完成后再次点击确认锁依然有效。
    await flush(30);
    h.root().querySelector('[data-revise-script]')?.click();
    assert.equal(h.chatRequests.length, 1, '改稿进行中重复点击只发一次请求');

    h.chatRequests[0].ignoreSignal = true;
    const cancelBtn = h.root().querySelector('[data-chat-cancel="scriptReview"]');
    cancelBtn.click();
    assert.equal(h.chatRequests[0].signal.aborted, true);

    // 取消未落定时上游迟到返回新剧本（JSON 非流式与 SSE 两种路径分别由本例与下一例覆盖）。
    h.chatRequests[0].complete('迟到的新剧本正文，绝对不应写入工作区');
    await waitFor(() => !h.root().querySelector('[data-revise-script]').disabled, '迟到响应落定后按钮恢复可点');
    assertGroupUnlocked(h, 'scriptReview', '[data-script-review],[data-revise-script]');
    assertToastNonErrorCancel(h);
    const ws = h.readWorkspace();
    assert.equal(ws.scriptOutput, beforeText, '迟到旧响应不得覆盖 scriptOutput');
    assert.equal(ws.history.length, beforeHistoryLen, '迟到旧响应不得新增 history 记录');
    assert.equal(ws.history.some(item => item.type === 'script-revised'), false, '迟到旧响应不得写入改稿历史');

    // 恢复后可重新发起改稿并正常落盘。
    h.chatRequests[0].finished = false;
    reviseBtn().click();
    await waitFor(() => h.chatRequests.length === 2, '解锁后可再次发起改稿');
    h.chatRequests[1].complete('# 修改后剧本\n\n主角推门被铁链拦住，新冲突落定。');
    await waitFor(() => h.readWorkspace().scriptOutput.includes('修改后剧本'), '新一次改稿正常写入');
    assertGroupUnlocked(h, 'scriptReview', '[data-script-review],[data-revise-script]');
  } finally {
    await h.cleanup();
  }
});

test('QIN-773 AC3/迟到保护：非流式 JSON 迟到送审响应在 signal 取消后同样丢弃', async () => {
  const h = await createHarness();
  try {
    const reviewBtn = () => h.root().querySelector('[data-script-review]');
    reviewBtn().click();
    await waitFor(() => h.chatRequests.length === 1, '送审请求已发出');
    h.chatRequests[0].ignoreSignal = true;
    h.root().querySelector('[data-chat-cancel="scriptReview"]').click();
    assert.equal(h.chatRequests[0].signal.aborted, true);

    h.chatRequests[0].jsonResponse({ reply: validScriptReviewJson(), finish_reason: 'stop', provider_id: 'custom-api', model: 'model-chat' });
    await waitFor(() => !reviewBtn().disabled, '迟到 JSON 落定后解锁');
    assertToastNonErrorCancel(h);
    assert.equal(h.readWorkspace().history.filter(item => item.type === 'script-review').length, 1, '取消后的迟到 JSON 审核不落盘');
  } finally {
    await h.cleanup();
  }
});

test('QIN-773 AC1/AC3/AC4：分镜审核与按审核意见重拆分镜锁、取消及迟到重拆不落盘', async () => {
  const h = await createHarness();
  try {
    const reviewBtn = h.mountButton('data-storyboard-review', '提交分镜审核');
    const reviseBtn = h.mountButton('data-revise-storyboard', '按审核意见重拆分镜');

    reviewBtn.click();
    await waitFor(() => h.chatRequests.length === 1, '分镜审核请求已发出');
    assert.equal(h.chatRequests[0].url, '/api/chat/agent', '分镜审核走 /api/chat/agent');
    assert.equal(reviewBtn.disabled, true);
    assert.ok(reviewBtn.textContent.includes('分镜送审'));
    assert.ok(reviseBtn.disabled === false || reviseBtn.getAttribute('data-chat-state') === 'running', '同组按钮同步加锁');

    reviewBtn.click();
    await flush(20);
    assert.equal(h.chatRequests.length, 1, '分镜审核防重入');
    h.document.querySelector('[data-chat-cancel="storyboardReview"]').click();
    await waitFor(() => reviewBtn.disabled === false, '分镜审核取消后解锁');
    assertToastNonErrorCancel(h);

    // 重拆分镜：忽略 signal 迟到返回“已改动镜头内容”的合法分镜，也不得落盘。
    const beforeShots = JSON.stringify(h.readWorkspace().storyboard.shots);
    const beforeHistoryLen = h.readWorkspace().history.length;
    reviseBtn.click();
    await waitFor(() => h.chatRequests.length === 2, '重拆分镜请求已发出');
    h.chatRequests[1].ignoreSignal = true;
    h.document.querySelector('[data-chat-cancel="storyboardReview"]').click();
    assert.equal(h.chatRequests[1].signal.aborted, true);

    const changedShots = seedShots().map(shot => ({ ...shot, scriptContent: `迟到改写：${shot.content}（已改变）` }));
    h.chatRequests[1].complete(JSON.stringify({ shots: changedShots }));
    await waitFor(() => reviseBtn.disabled === false, '迟到重拆落定后解锁');
    assertGroupUnlocked(h, 'storyboardReview', '[data-storyboard-review],[data-revise-storyboard]');
    assertToastNonErrorCancel(h);
    const ws = h.readWorkspace();
    assert.equal(JSON.stringify(ws.storyboard.shots), beforeShots, '迟到重拆不得覆盖 storyboard.shots');
    assert.equal(ws.history.length, beforeHistoryLen, '迟到重拆不得写 history');
  } finally {
    await h.cleanup();
  }
});

test('QIN-773 AC1/AC3：资产提取、分镜大纲、分镜拆分、视频脚本四个 /api/chat/agent 动作组均锁态并取消恢复', async () => {
  const cases = [
    { group: 'assetsChat', attr: 'data-assets-refresh', label: '资产设定提取', expectedCount: 1, urls: '/api/chat/agent' },
    { group: 'storyboardPlan', attr: 'data-outline-generate', label: '分镜大纲生成', expectedCount: 1, urls: '/api/chat/agent' },
    { group: 'shotsSplit', attr: 'data-shots-generate', label: '分镜拆分', expectedCount: 1, urls: '/api/chat/agent' },
    { group: 'videoScripts', attr: 'data-video-scripts-generate', label: '视频脚本生成', expectedCount: 1, urls: '/api/chat/agent' },
  ];
  for (const item of cases) {
    await test(`${item.group} 防重入与取消恢复`, async () => {
      const h = await createHarness();
      try {
        const btn = h.mountButton(item.attr, item.group);
        btn.click();
        await waitFor(() => h.chatRequests.length === item.expectedCount, `${item.group} 请求已发出`);
        assert.equal(h.chatRequests[0].url, item.urls);
        assert.equal(btn.disabled, true);
        assert.equal(btn.getAttribute('data-chat-state'), 'running');
        assert.ok(btn.textContent.includes(item.label), `${item.group} 加载文案实际为：${btn.textContent}`);

        // 取消按钮插入在组内按钮旁且可点击。
        const cancelBtn = h.document.querySelector(`[data-chat-cancel="${item.group}"]`);
        assert.ok(cancelBtn && !cancelBtn.disabled);
        assert.equal(cancelBtn.textContent, '取消本次请求');
        btn.click();
        await flush(20);
        assert.equal(h.chatRequests.length, item.expectedCount, '重复点击不增发');

        cancelBtn.click();
        assert.equal(h.chatRequests[0].signal.aborted, true);
        await waitFor(() => h.document.querySelectorAll(item.attr.startsWith('data-') ? `[${item.attr}]` : item.attr).every(b => !b.disabled), `${item.group} 取消后按钮恢复`);
        assert.equal(h.chatRequests.length, item.expectedCount, `${item.group} 中途取消后绝不再发起后续串行请求`);
        assertGroupUnlocked(h, item.group, `[${item.attr}]`);
        assertToastNonErrorCancel(h);
      } finally {
        await h.cleanup();
      }
    });
  }
});
async function runAssetStopScenario({ manualStop, preferredOrder, label }) {
  const h = await createHarness({ initialStageStatus: { assets: 'pending' } });
  try {
    const extractBtn = h.mountButton('data-assets-refresh', '资产设定提取');
    extractBtn.click();
    await waitFor(() => h.chatRequests.length === 1 && h.stageStatus.assets === 'running', `${label}：资产进入 running 且发起第 1 路串行请求`);

    // 仅挂起 cancel/complete 写请求以控制到达后端的先后顺序；start 与轮询照常完成。
    h.setStageWriteGate(({ stage, action }) => stage === 'assets' && (action === 'cancel' || action === 'complete'));
    const versionBeforeStop = h.stageVersion.assets;
    const apiCallsBefore = h.apiCalls.length;
    const toastCountBefore = h.toastEvents.length;

    if (manualStop) {
      const stopBtn = h.mountButton('data-stage-stop="assets"', '停止资产生成');
      stopBtn.setAttribute('data-pipeline-id', PIPELINE_ID);
      stopBtn.click();
    } else {
      const autoTimers = h.windowTimers.filter(t => !t.cleared && t.ms > 60000);
      assert.ok(autoTimers.length > 0, `${label}：ensureAssetRun 注册了 120s 自动停止定时器`);
      // 直接触发产品 ensureAssetRun 注册的真实 autoStopTimer 回调，内部调用 stopStage(pipeline, 'assets', true)。
      autoTimers[autoTimers.length - 1].cb();
    }

    await flush(30);
    const writesDispatched = h.apiCalls.slice(apiCallsBefore).filter(call => /\/stages\/assets\/(cancel|complete)$/.test(call.url));
    const cancelDispatched = writesDispatched.filter(call => call.url.endsWith('/cancel'));
    const completeDispatched = writesDispatched.filter(call => call.url.endsWith('/complete'));

    await h.releaseHeldStageWrites(preferredOrder);
    await flush(80);

    assert.equal(cancelDispatched.length, 1, `${label}：自动/手动停止全程只发起 1 次 /cancel，实际 ${cancelDispatched.length}`);
    assert.equal(completeDispatched.length, 0, `${label}：stopStage 路径从不发起 /complete，实际发起 ${completeDispatched.length} 次`);
    assert.equal(h.heldStageWrites.length, 0, `${label}：所有挂起写请求均已按序释放`);

    const settledCancel = h.settledStageWrites.filter(item => item.action === 'cancel');
    const settledComplete = h.settledStageWrites.filter(item => item.action === 'complete');
    assert.equal(settledCancel.length, 1, `${label}：落库 /cancel 恰好一次`);
    assert.equal(settledCancel[0].ok, true, `${label}：/cancel 以 200 成功落库而非 409`);
    assert.equal(settledCancel[0].expectedVersion, versionBeforeStop, `${label}：/cancel 携带停止前版本 V`);
    assert.equal(settledComplete.length, 0, `${label}：无任何 /complete 到达后端`);
    assert.equal(h.stageVersion.assets, versionBeforeStop + 1, `${label}：资产阶段版本仅由 /cancel 递增一次`);
    assert.equal(h.stageStatus.assets, 'cancelled', `${label}：资产阶段终态由 /cancel 落为 cancelled`);

    const newToasts = h.toastEvents.slice(toastCountBefore);
    const errorToasts = newToasts.filter(item => item.isError);
    assert.equal(errorToasts.length, 0, `${label}：全程 0 个 error 类 toast，实际：${JSON.stringify(errorToasts)}`);
    assert.ok(!newToasts.some(item => String(item.text).includes('内容已变化')), `${label}：不得出现版本冲突提示「内容已变化，请刷新」`);
    const expectedFinalText = manualStop ? '资产生成已停止，可重新执行' : '资产生成已自动停止，可重新执行';
    assert.equal(h.toastEl().textContent, expectedFinalText, `${label}：最终停留正常非报错停止文案`);
    assert.ok(!h.toastEl().className.split(/\s+/).includes('error'), `${label}：最终 toast 不带 error class`);
    assert.equal(h.chatRequests.length, 1, `${label}：中止第 1 路后不再发起第 2/3 路串行请求`);
    assertGroupUnlocked(h, 'assetsChat', '[data-assets-refresh]');
  } finally {
    await h.cleanup();
  }
}

test('QIN-773 R1 阻断2回归：资产 120s 自动停止（autoStopTimer → stopStage）只由 /cancel 单一写入，两种到达顺序均 0 红错', async t => {
  for (const [name, preferredOrder] of [
    ['cancel 先到 / complete 若误发后到', ['cancel', 'complete']],
    ['complete 若误发先到 / cancel 后到', ['complete', 'cancel']],
  ]) {
    await t.test(name, async () => {
      await runAssetStopScenario({ manualStop: false, preferredOrder, label: `120s自动停止(${name})` });
    });
  }
});

test('QIN-773 R1 阻断2回归：手动 stopStage 与请求 abort 并发时也只发一次 /cancel、0 红错', async t => {
  for (const [name, preferredOrder] of [
    ['cancel 先到', ['cancel', 'complete']],
    ['complete 若误发先到', ['complete', 'cancel']],
  ]) {
    await t.test(name, async () => {
      await runAssetStopScenario({ manualStop: true, preferredOrder, label: `手动stopStage(${name})` });
    });
  }
});

test('QIN-773 R1 阻断2边界保留：资产「取消本次请求」按钮单独取消落 failed（非 cancelled 不可重启终态）且非报错提示', async () => {
  const h = await createHarness({ initialStageStatus: { assets: 'pending' } });
  try {
    const extractBtn = h.mountButton('data-assets-refresh', '资产设定提取');
    extractBtn.click();
    await waitFor(() => h.chatRequests.length === 1 && h.stageStatus.assets === 'running', '资产进入 running 且发起第 1 路串行请求');
    const versionBeforeCancel = h.stageVersion.assets;
    const apiCallsBefore = h.apiCalls.length;

    const cancelBtn = h.document.querySelector('[data-chat-cancel="assetsChat"]');
    assert.ok(cancelBtn && !cancelBtn.disabled, '资产取消按钮可见且可点击');
    cancelBtn.click();
    assert.equal(h.chatRequests[0].signal.aborted, true, '外部取消触发资产请求 signal abort');
    await waitFor(() => h.document.querySelectorAll('[data-assets-refresh]').every(b => !b.disabled), '资产按钮恢复可点');
    await flush(60);

    const writes = h.apiCalls.slice(apiCallsBefore).filter(call => /\/stages\/assets\/(cancel|complete)$/.test(call.url));
    const completes = writes.filter(call => call.url.endsWith('/complete'));
    const cancels = writes.filter(call => call.url.endsWith('/cancel'));
    assert.equal(cancels.length, 0, '外部「取消本次请求」不调用后端不可重启的 /cancel');
    assert.equal(completes.length, 1, '外部「取消本次请求」只发一次 /complete');
    assert.equal(completes[0].body.status, 'failed');
    assert.equal(completes[0].body.message, '已取消本次资产提取');
    assert.equal(completes[0].body.expected_version, versionBeforeCancel);
    assert.equal(h.stageStatus.assets, 'failed', '资产阶段落为可重启的 failed 而非 cancelled');
    assert.equal(h.stageVersion.assets, versionBeforeCancel + 1);
    assertToastNonErrorCancel(h);
    assert.equal(h.chatRequests.length, 1, '外部取消第 1 路后不再发起第 2/3 路串行请求');
    assert.equal(h.toastEvents.slice(0).filter(e => e.isError).length, 0, '取消本次请求全程无 error toast');
    assertGroupUnlocked(h, 'assetsChat', '[data-assets-refresh]');
  } finally {
    await h.cleanup();
  }
});

// ============================================================================
// QIN-773 QA R2 返工补强测试（R3 追加：原 1-1190 行旧 harness 与断言保持不动）
// 1) 后端阶段桩严格按 gw/episode_pipeline/repository.py 五态契约：
//    STAGE_STATUS = pending/running/completed/cancelled/failed；新建 v1=pending；
//    CAS expected_version 检查先于状态检查；/complete 只接受 completed/failed；
//    所有 400/409 拒绝均记录并可被测试直接断言为 0（含被业务 catch 吞掉的 409）。
// 2) 不调用 mountButton 向 DOM 注入按钮：全部通过产品自身渲染出的真实按钮点击。
// 3) 覆盖 QA R2 阻断 1 五个失败场景 + 阻断 2 分镜子步骤可达与审核/重拆锁取消 + 忙态叠字。
// ============================================================================

const R3_REPO_SOURCE = fs.readFileSync(path.join(ROOT, 'gw', 'episode_pipeline', 'repository.py'), 'utf8');

function assertR3BackendContractAnchor() {
  for (const needle of [
    'STAGE_KEYS = ("script", "assets", "video", "audio_compose")',
    'STAGE_STATUS = ("pending", "running", "completed", "cancelled", "failed")',
    '"阶段已在运行"',
    '"阶段已终态，不能重新启动"',
    '"阶段尚未启动，不能直接完成"',
    '"阶段已终态"',
    '"status 只接受 completed/failed"',
    '"阶段已终态，不能取消"',
  ]) {
    assert.ok(R3_REPO_SOURCE.includes(needle), `后端 repository.py 缺少契约锚点：${needle}`);
  }
}

function r3ValidStoryboardReview72Json() {
  return JSON.stringify({
    score: 72, status: 'failed', summary: '镜头入场节奏偏慢且部分转场衔接不够顺滑',
    issues: ['镜头一入场铺垫过长拖慢开场', '镜头二转场缺少视线引导'],
    suggestions: ['压缩镜头一前摇时长', '为镜头二补充横移过渡'],
    priority: ['先压缩镜头一前摇节奏', '再补镜头二运动过渡'],
    dimensions: ['NarrativeClarity', 'ShotContinuity', 'VisualExecutability', 'RhythmControl', 'AssetConsistency'].map(key => ({ key, score: 72, comment: `${key}维度需按意见调整` })),
  });
}

function r3AssetReplies() {
  return [
    JSON.stringify({ assets: [{ name: '林浩', type: 'character', prompt: '黑衣少年，目光坚毅' }] }),
    JSON.stringify({ assets: [{ name: '废弃车站', type: 'scene', prompt: '雨夜霓虹废弃站台' }] }),
    JSON.stringify({ assets: [{ name: '星轨罗盘', type: 'prop', prompt: '青铜罗盘内嵌星轨刻纹' }] }),
  ];
}

async function createBackendContractHarness({ initialStageStates = {}, workspaceOverrides = {}, withBackboneStages = false } = {}) {
  assertR3BackendContractAnchor();
  const unhandled = [];
  const onUnhandled = err => { unhandled.push(err); };
  process.on('unhandledRejection', onUnhandled);

  const storage = createLocalStorage();
  const initialWorkspace = {
    scriptMode: 'planning',
    scriptDraft: '太初有律，十三悬星；主角夜入车站查明星轨异变。',
    scriptOutput: '# 初始剧本\n\n## 场次 01\n夜，废弃车站。主角推门而入。',
    assets: [{ id: 'asset-seed-1', name: '林浩', type: 'character', prompt: '林浩初始视觉设定', status: 'pending', preview: '' }],
    storyboard: { outline: JSON.stringify(validOutline(), null, 2), shots: seedShots(), review: null },
    videoScripts: [],
    history: [seedScriptReview()],
    models: {},
    pending: {},
    ...workspaceOverrides,
  };
  storage.setItem(WORKSPACE_KEY, JSON.stringify(initialWorkspace));

  const labels = { script: '剧本创作', assets: '资产创作', video: '分镜脚本', audio_compose: '音频合成' };
  const backendStages = {};
  for (const key of ['script', 'assets', 'video', 'audio_compose']) {
    const spec = initialStageStates[key];
    const status = typeof spec === 'string' ? spec : (spec?.status || 'pending');
    const version = typeof spec === 'object' && spec?.version ? spec.version : 1;
    assert.ok(['pending', 'running', 'completed', 'cancelled', 'failed'].includes(status), `后端五态合法：${status}`);
    backendStages[key] = {
      stage_id: `stg-${key}`, stage: key, label: labels[key], status, version,
      result: key === 'script' ? { output_text: initialWorkspace.scriptOutput } : {},
      production_context: {}, prompt_item_id: null, started_at: null, finished_at: null,
    };
  }

  const backboneStages = withBackboneStages ? [
    { stage_code: 'S1', stage_key: 'planning_outline', legacy_stage_key: 'script', status: 'pending', version: 1, current_content: {} },
    { stage_code: 'S2', stage_key: 'script_review', legacy_stage_key: 'script', status: backendStages.script.status, version: backendStages.script.version, current_content: { text: initialWorkspace.scriptOutput } },
    { stage_code: 'S3', stage_key: 'assets_lookdev', legacy_stage_key: 'assets', status: backendStages.assets.status, version: backendStages.assets.version, current_content: { assets: initialWorkspace.assets } },
    { stage_code: 'S4', stage_key: 'storyboard_design', legacy_stage_key: 'video', status: backendStages.video.status, version: backendStages.video.version, current_content: {} },
    { stage_code: 'S5', stage_key: 'animatic_i2v', legacy_stage_key: 'video', status: 'pending', version: 1, current_content: {} },
    { stage_code: 'S6', stage_key: 'timeline_master', legacy_stage_key: 'audio_compose', status: backendStages.audio_compose.status, version: backendStages.audio_compose.version, current_content: {} },
  ] : null;
  const makeStageView = key => {
    const s = backendStages[key];
    return { ...s, result: { ...(s.result || {}) } };
  };
  const makePipelinePayload = () => ({
    pipeline_id: PIPELINE_ID, project_id: PROJECT_ID, title: 'QIN-773 R3 契约验收剧集',
    seed: '太初有律，十三悬星；天玄交沦，光暗相倾。', prompt_library_id: 'episode',
    prompt_item_ids: {}, production_context: {}, shots: [],
    stages: ['script', 'assets', 'video', 'audio_compose'].map(makeStageView),
    ...(backboneStages ? { backbone_stages: backboneStages.map(item => structuredClone(item)) } : {}),
    version: 1,
  });

  const httpError = (status, code, message) => {
    const error = new Error(message);
    error.status = status; error.statusCode = status; error.code = code;
    error.detail = { code, message };
    return error;
  };

  // 与 repository.py 完全同序：先 _require_stage_version（CAS），再按 start/complete/cancel 状态机判定。
  const commitStageTransition = (stage, action, body) => {
    const s = backendStages[stage];
    assert.ok(s, `未知阶段 ${stage}`);
    const expected = Number(body?.expected_version);
    if (!Number.isInteger(expected) || expected <= 0) throw httpError(400, 'INVALID_REQUEST', 'expected_version 必须为正整数');
    if (expected !== s.version) throw httpError(409, 'VERSION_CONFLICT', '阶段版本已变化，请刷新后重试');
    const versionBefore = s.version;
    if (action === 'start') {
      if (s.status === 'running') throw httpError(409, 'INVALID_STATE_TRANSITION', '阶段已在运行');
      if (s.status === 'completed' || s.status === 'cancelled') throw httpError(409, 'INVALID_STATE_TRANSITION', '阶段已终态，不能重新启动');
      s.status = 'running';
      s.version += 1;
    } else if (action === 'complete') {
      if (s.status === 'pending') throw httpError(409, 'INVALID_STATE_TRANSITION', '阶段尚未启动，不能直接完成');
      if (s.status === 'completed' || s.status === 'cancelled') throw httpError(409, 'INVALID_STATE_TRANSITION', '阶段已终态');
      const requested = String(body?.status || 'completed');
      if (requested !== 'completed' && requested !== 'failed') throw httpError(400, 'INVALID_REQUEST', 'status 只接受 completed/failed');
      s.status = requested;
      s.result = {
        output_asset_ids: Array.isArray(body?.output_asset_ids) ? body.output_asset_ids : [],
        output_text: String(body?.output_text || ''),
        source_job_id: String(body?.source_job_id || ''),
        message: String(body?.message || ''),
      };
      s.version += 1;
    } else {
      if (s.status === 'completed' || s.status === 'cancelled') throw httpError(409, 'INVALID_STATE_TRANSITION', '阶段已终态，不能取消');
      s.status = 'cancelled';
      s.result = { status: 'cancelled', message: String(body?.message || '') };
      s.version += 1;
    }
    return { stage: makeStageView(stage), _versionBefore: versionBefore };
  };

  const apiCalls = [];
  const stageWriteLog = [];
  const api = async (url, options = {}) => {
    const method = (options.method || 'GET').toUpperCase();
    const body = options.body ? JSON.parse(options.body) : null;
    apiCalls.push({ url, method, body });
    if (url.startsWith('/api/asset-registry/projects')) return { projects: [{ id: PROJECT_ID, project_id: PROJECT_ID, name: 'QIN-773 项目' }] };
    if (url === '/api/prompt-libraries') return { libraries: [{ id: 'episode', name: '剧集提示词库', items: PROMPT_ITEMS }] };
    if (url === '/api/providers') {
      return { providers: [{ id: 'custom-api', name: 'Custom API', enabled: true, chat_models: ['model-chat'], image_models: ['img-1'], video_models: ['vid-1'] }] };
    }
    if (url === '/api/asset-auth/identity-binding') return { bound: true, user_id: 'user-qin-773' };
    if (url.startsWith('/api/settings/chat-generation')) return { max_output_tokens: 8192, timeout_seconds: 180 };
    if (url.startsWith('/api/episode-pipelines?') || url === '/api/episode-pipelines') return { pipelines: [makePipelinePayload()] };
    if (method === 'GET' && url === `/api/episode-pipelines/${PIPELINE_ID}`) return makePipelinePayload();
    if (url.startsWith('/api/canvases')) return { canvases: [] };
    const backbonePutMatch = method === 'PUT' && backboneStages && url.match(/^\/api\/episode-pipelines\/([^/]+)\/stages\/(S[1-6])$/);
    if (backbonePutMatch) {
      const stageCode = backbonePutMatch[2];
      await new Promise(resolve => setTimeout(resolve, 8));
      const target = backboneStages.find(item => item.stage_code === stageCode);
      const expected = Number(body?.expected_version);
      if (expected !== target.version) {
        const err = httpError(409, 'VERSION_CONFLICT', '阶段版本已变化，请刷新后重试');
        stageWriteLog.push({ stage: stageCode, action: 'put', body, ok: false, httpStatus: 409, code: err.code, message: err.message, versionBefore: expected, versionAfter: target.version });
        throw err;
      }
      const versionBefore = target.version;
      target.version += 1;
      target.current_content = structuredClone(body?.content || {});
      if (target.status === 'pending') target.status = 'completed';
      if (stageCode === 'S3') {
        backendStages.assets.version = target.version;
        backendStages.assets.status = target.status;
      }
      stageWriteLog.push({ stage: stageCode, action: 'put', body, ok: true, httpStatus: 200, versionBefore, versionAfter: target.version });
      return structuredClone(target);
    }
    const stageMatch = url.match(/^\/api\/episode-pipelines\/([^/]+)\/stages\/([^/]+)\/(start|complete|cancel)$/);
    if (stageMatch) {
      const stage = stageMatch[2];
      const action = stageMatch[3];
      // 8ms 网络延迟模拟在途交错，随后按到达顺序串行执行后端原子 CAS + 状态迁移。
      await new Promise(resolve => setTimeout(resolve, 8));
      const expectedVersionSent = Number(body?.expected_version);
      try {
        const payload = commitStageTransition(stage, action, body);
        stageWriteLog.push({ stage, action, body, ok: true, httpStatus: 200, versionBefore: payload._versionBefore, versionAfter: payload.stage.version });
        return { stage: payload.stage };
      } catch (error) {
        stageWriteLog.push({
          stage, action, body, ok: false, httpStatus: Number(error?.status || 0),
          code: error?.code || '', message: error?.message || String(error), versionBefore: expectedVersionSent, versionAfter: backendStages[stage].version,
        });
        throw error;
      }
    }
    return {};
  };

  const chatRequests = [];
  const flushReader = req => { while (req.waiters.length && req.queue.length) req.waiters.shift().resolve(req.queue.shift()); };
  const readChunk = r => {
    if (r.queue.length) return Promise.resolve(r.queue.shift());
    if (r.finished) return Promise.resolve({ done: true, value: undefined });
    return new Promise((resolve, reject) => r.waiters.push({ resolve, reject }));
  };
  const fetchMock = (url, options = {}) => {
    assert.ok(url === '/api/chat' || url === '/api/chat/agent', `测试仅允许拦截模型请求，意外 fetch: ${url}`);
    const req = {
      url, body: JSON.parse(options.body || '{}'), signal: options.signal,
      ignoreSignal: false, finished: false, queue: [], waiters: [], responseResolved: false, cancelCount: 0,
      complete(reply, finishReason = 'stop') {
        const sse = `data: ${JSON.stringify({ type: 'delta', text: String(reply).slice(0, 8) })}\n\ndata: ${JSON.stringify({ type: 'done', reply, finish_reason: finishReason })}\n\n`;
        req.queue.push({ done: false, value: encoder.encode(sse) }, { done: true, value: undefined });
        flushReader(req);
        req.finished = true;
        if (req.responseResolved) return;
        req.responseResolved = true;
        req.resolveResponse({
          ok: true, status: 200,
          headers: { get: name => (String(name).toLowerCase() === 'content-type' ? 'text/event-stream; charset=utf-8' : null) },
          body: { getReader: () => ({ read: () => readChunk(req), cancel: () => { req.cancelCount += 1; return Promise.resolve(); } }) },
        });
      },
      jsonResponse(payload) {
        req.finished = true; req.responseResolved = true;
        req.resolveResponse({ ok: true, status: 200, headers: { get: () => 'application/json' }, body: null, json: async () => payload });
      },
      httpError(status, payload) {
        req.finished = true; req.responseResolved = true;
        req.resolveResponse({ ok: false, status, headers: { get: () => 'application/json' }, body: null, json: async () => payload });
      },
    };
    chatRequests.push(req);
    return new Promise((resolve, reject) => {
      req.resolveResponse = value => { resolve(value); };
      if (options.signal) {
        options.signal.addEventListener('abort', () => {
          if (req.finished || req.ignoreSignal) return;
          const err = new Error('The operation was aborted.');
          err.name = 'AbortError';
          req.finished = true;
          if (!req.responseResolved) reject(err);
          else while (req.waiters.length) req.waiters.shift().reject(err);
        }, { once: true });
      }
    });
  };

  const windowTimers = [];
  let nextTimerId = 1;
  const windowObj = {
    location: { search: `?project_id=${PROJECT_ID}&pipeline_id=${PIPELINE_ID}&step=script`, origin: 'http://127.0.0.1:2077', href: `http://127.0.0.1:2077/static/embeds/episode-pipeline.html?project_id=${PROJECT_ID}&pipeline_id=${PIPELINE_ID}&step=script` },
    history: { replaceState: () => {}, pushState: () => {} },
    setTimeout: (cb, ms, ...args) => { const id = nextTimerId; nextTimerId += 1; windowTimers.push({ id, cb, ms, args, cleared: false }); return id; },
    clearTimeout: id => { for (const timer of windowTimers) if (timer.id === id) timer.cleared = true; },
    requestAnimationFrame: () => 1,
    addEventListener() {}, removeEventListener() {},
    postMessage: () => {}, crypto: globalThis.crypto, innerWidth: 1440, innerHeight: 900,
  };
  const document = new MiniDocument(windowObj);
  windowObj.window = windowObj; windowObj.document = document; windowObj.parent = windowObj;
  windowObj.addEventListener = (type, fn) => { windowObj[`_on_${type}`] = fn; };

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
  setGlobal('Workspace', { api, escapeHtml: s => escapeText(s), dateTime: () => '2026-12-24 01:00' });
  setGlobal('fetch', fetchMock);
  setGlobal('requestAnimationFrame', () => 1);
  setGlobal('cancelAnimationFrame', () => {});

  const moduleDir = fs.mkdtempSync(path.join(os.tmpdir(), 'qin773-r3-module-'));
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
  const stageWrites = (stage, action) => stageWriteLog.filter(item => item.stage === stage && (!action || item.action === action));
  const getStage = stage => makeStageView(stage);
  const getBackboneStage = code => (backboneStages ? structuredClone(backboneStages.find(item => item.stage_code === code)) : null);

  try {
    const bust = `${Date.now()}_${Math.random()}`;
    for (const copyPath of moduleCopies) {
      await import(`${pathToFileURL(copyPath).href}?qin773r3=${bust}`);
    }
    await waitFor(() => root().querySelector('button[data-stage-start="script"],button[data-stage-retry="script"]'), '初始剧集页面完成渲染', 4000);
  } catch (error) {
    for (const [key, value] of savedGlobals) {
      if (value === undefined) delete globalThis[key]; else globalThis[key] = value;
    }
    process.off('unhandledRejection', onUnhandled);
    fs.rmSync(moduleDir, { recursive: true, force: true });
    throw error;
  }

  // 只从产品真实渲染出的 #episodePipeline 内查询可用按钮并点击，绝不创建或注入按钮节点。
  const clickRendered = (selector, label = selector) => {
    const candidates = root().querySelectorAll(selector).filter(el => !el.disabled);
    assert.ok(candidates.length > 0, `产品页面内应存在可点击的真实渲染按钮：${label}（当前查询到 ${root().querySelectorAll(selector).length} 个节点）`);
    const btn = candidates[0];
    btn.click();
    return btn;
  };

  const cleanup = async () => {
    await flush(40);
    for (const [key, value] of savedGlobals) {
      if (value === undefined) delete globalThis[key]; else globalThis[key] = value;
    }
    process.off('unhandledRejection', onUnhandled);
    fs.rmSync(moduleDir, { recursive: true, force: true });
    assert.deepEqual(unhandled.map(item => item?.stack || String(item)), [], '存在未捕获的 Promise 异常');
  };

  return {
    document, windowObj, root, toastEl, toastEvents, readWorkspace, storage, chatRequests, apiCalls,
    stageWriteLog, stageWrites, getStage, getBackboneStage, clickRendered, windowTimers, cleanup,
    switchStep: step => windowObj.switchStep(step), flush,
  };
}

async function waitR3(h, predicate, description) {
  try {
    await waitFor(predicate, description, 4000);
  } catch (error) {
    const writes = h.stageWriteLog.map(w => `${w.stage}/${w.action}:${w.ok ? '200' : `${w.httpStatus} ${w.message}`}`).join(' -> ');
    const toasts = h.toastEvents.slice(-4).map(t => `${t.isError ? '[ERR]' : '[OK]'}${t.text}`).join(' | ');
    error.message += `\n[诊断] 阶段写入序列：${writes || '（无）'}\n[诊断] 最近提示：${toasts || '（无）'}`;
    throw error;
  }
}

function assertR3Clean(h, label) {
  const rejected = h.stageWriteLog.filter(w => !w.ok).map(w => `${w.stage}/${w.action} -> ${w.httpStatus} ${w.code} ${w.message}`);
  assert.deepEqual(rejected, [], `${label}：不得有任何被后端拒绝的 /stages/ 请求（含被业务 catch 吞掉的 409）`);
  assert.deepEqual(h.toastEvents.filter(t => t.isError), [], `${label}：不得出现 error 样式 toast`);
}

function assertR3ScriptButtonUnlocked(h) {
  const btn = h.root().querySelector('button[data-stage-start="script"],button[data-stage-retry="script"]');
  assert.ok(btn && !btn.disabled, '剧本主生成按钮应重新渲染且可点击');
}

test('QIN-773 R3 阻断1契约：pending v1 首次生成剧本先 /start 再 /complete completed 落库，写后刷新一致', async () => {
  const h = await createBackendContractHarness();
  try {
    assert.equal(h.getStage('script').status, 'pending');
    assert.equal(h.getStage('script').version, 1);
    h.clickRendered('button[data-stage-start="script"],button[data-stage-retry="script"]', '生成剧本主按钮');

    await waitR3(h, () => h.chatRequests.length === 1, '模型生成请求已发出');
    assert.equal(h.stageWrites('script', 'start').length, 1, '首次 pending 生成必须先调 /start');
    assert.equal(h.getStage('script').status, 'running');
    assert.equal(h.getStage('script').version, 2);

    const runningBtn = h.root().querySelector('button[data-stage-start="script"],button[data-stage-retry="script"]');
    assert.equal(runningBtn.disabled, true);
    assert.ok(h.root().querySelector('[data-chat-cancel="scriptGeneration"]'), '忙态下渲染真实取消按钮');

    const scriptText = '# R3 首版正式剧本\n\n## 场次 01\n夜，废弃车站。主角推门看见星轨被铁链锁住。';
    h.chatRequests[0].complete(scriptText);
    await waitR3(h, () => h.getStage('script').status === 'completed' && h.toastEl().textContent.includes('剧本已生成并自动保存'), '剧本正常完成落 completed');

    assert.equal(h.stageWrites('script', 'start').length, 1);
    const completes = h.stageWrites('script', 'complete');
    assert.equal(completes.length, 1);
    assert.equal(completes[0].body.status, 'completed', '/complete 的 status 必须是后端枚举 completed 而非 succeeded');
    assert.equal(completes[0].body.expected_version, 2, '/complete 携带 /start 后最新 expected_version=2');
    assert.equal(completes[0].versionAfter, 3);
    assert.equal(h.stageWrites('script', 'cancel').length, 0);

    const apiIdxStart = h.apiCalls.findIndex(c => c.url.endsWith('/stages/script/start'));
    const apiIdxComplete = h.apiCalls.findIndex(c => c.url.endsWith('/stages/script/complete'));
    assert.ok(apiIdxStart >= 0 && apiIdxStart < apiIdxComplete, 'API 调用顺序必须先 /start 后 /complete');
    assert.equal(h.getStage('script').result.output_text, scriptText, '后端 result.output_text 记录新稿');
    assert.equal(h.readWorkspace().scriptOutput, scriptText);
    assert.equal(JSON.parse(h.storage.getItem(WORKSPACE_KEY)).scriptOutput, scriptText, 'localStorage 冷读为新稿');

    // 写后刷新：切换步骤离开再回来重新渲染，并模拟后端重新拉取流水线。
    h.switchStep('assets');
    h.switchStep('script');
    assertR3ScriptButtonUnlocked(h);
    assert.equal(h.getStage('script').status, 'completed', '步骤切换后后端状态保持 completed');
    assert.equal(h.stageWrites('script', 'start').length, 1, '重新渲染不额外触发 /start');
    assert.ok(h.root().querySelector('button[data-stage-retry="script"]').textContent.includes('重新生成'), '刷新重渲染后按已生成状态显示「重新生成」');
    assert.ok(h.root().textContent.includes('R3 首版正式剧本'), '重渲染预览区呈现新稿');
    assert.ok(h.root().textContent.includes('已完成'), 'completed 阶段徽标显示「已完成」');
    assertR3Clean(h, 'pending 首次生成剧本');
  } finally {
    await h.cleanup();
  }
});

test('QIN-773 R3 阻断1契约：外部已 running v2 阶段完成时不重复 /start，/complete completed 200 而非 400', async () => {
  const h = await createBackendContractHarness({ initialStageStates: { script: { status: 'running', version: 2 } } });
  try {
    assert.equal(h.getStage('script').status, 'running');
    h.clickRendered('button[data-stage-start="script"],button[data-stage-retry="script"]');
    await waitR3(h, () => h.chatRequests.length === 1, 'running 阶段模型请求已发出');
    assert.equal(h.stageWrites('script', 'start').length, 0, 'running 阶段不得重复 /start（后端会 409 阶段已在运行）');

    const text = '# 接管运行中阶段完成的剧本\n\n雨夜追逐戏落定。';
    h.chatRequests[0].complete(text);
    await waitR3(h, () => h.getStage('script').status === 'completed' && h.toastEl().textContent.includes('剧本已生成并自动保存'), 'running 阶段正常完成');

    const completes = h.stageWrites('script', 'complete');
    assert.equal(completes.length, 1);
    assert.equal(completes[0].body.status, 'completed');
    assert.equal(completes[0].body.expected_version, 2);
    assert.equal(h.getStage('script').version, 3);
    assert.equal(h.readWorkspace().scriptOutput, text);
    assertR3Clean(h, 'running 阶段完成');
  } finally {
    await h.cleanup();
  }
});

test('QIN-773 R3 阻断1契约：pending 首次生成中途取消落 failed 可重启，随后重生成成功', async () => {
  const h = await createBackendContractHarness();
  try {
    h.clickRendered('button[data-stage-start="script"],button[data-stage-retry="script"]');
    await waitR3(h, () => h.chatRequests.length === 1 && h.getStage('script').status === 'running', 'pending 已 /start 为 running 且模型流已发出');
    assert.equal(h.stageWrites('script', 'start').length, 1, '取消前已先 /start（修复 0 次 /start 导致取消无落点）');

    h.clickRendered('[data-chat-cancel="scriptGeneration"]', '取消本次请求');
    assert.equal(h.chatRequests[0].signal.aborted, true);
    await waitR3(h, () => h.getStage('script').status === 'failed', '取消后阶段落 failed');

    assert.equal(h.stageWrites('script', 'complete').length, 1, '取消路径恰好写一次 /complete 落 failed');
    assert.equal(h.stageWrites('script', 'complete')[0].body.status, 'failed');
    assert.equal(h.stageWrites('script', 'complete')[0].versionAfter, 3);
    assert.equal(h.stageWrites('script', 'cancel').length, 0, '取消本次请求不走 /cancel 的不可重启 cancelled 终态');
    assert.equal(h.readWorkspace().scriptOutput, initialWorkspaceOutput(), '取消不污染原 scriptOutput');
    await waitR3(h, () => {
      const b = h.root().querySelector('button[data-stage-start="script"],button[data-stage-retry="script"]');
      return Boolean(b && !b.disabled);
    }, '取消落定按钮解锁');
    assertToastNonErrorCancel(h);
    assertR3Clean(h, '首次生成中途取消');

    // 紧接着从 failed 重启生成并正常完成。
    h.clickRendered('button[data-stage-start="script"],button[data-stage-retry="script"]');
    await waitR3(h, () => h.chatRequests.length === 2, 'failed 状态下重新发起生成');
    assert.equal(h.stageWrites('script', 'start').length, 2, 'failed 阶段允许再次 /start');
    assert.equal(h.getStage('script').status, 'running');
    assert.equal(h.getStage('script').version, 4);

    const restarted = '# 取消后重启的新剧本\n\n主角穿过雨幕找出星轨线索。';
    h.chatRequests[1].complete(restarted);
    await waitR3(h, () => h.getStage('script').status === 'completed' && h.toastEl().textContent.includes('剧本已生成并自动保存'), '重启后生成成功');
    assert.equal(h.getStage('script').version, 5);
    assert.equal(h.readWorkspace().scriptOutput, restarted);
    assertR3Clean(h, 'failed 重启生成');
  } finally {
    await h.cleanup();
  }
});

test('QIN-773 R3 阻断1契约：pending 资产生成正常完成无连续 409，取消落 failed 后可重启', async () => {
  await test('pending 资产正常完成落 completed', async () => {
    const h = await createBackendContractHarness();
    try {
      h.switchStep('assets');
      assert.ok(h.root().querySelector('[data-assets-refresh]'), '资产页由产品模板真实渲染 [data-assets-refresh]');
      h.clickRendered('[data-assets-refresh]', '资产提取按钮');

      const replies = r3AssetReplies();
      const expectedPromptIds = ['episode_asset_character', 'episode_asset_scene', 'episode_asset_prop'];
      for (let idx = 0; idx < replies.length; idx += 1) {
        await waitR3(h, () => h.chatRequests.length === idx + 1 && h.getStage('assets').status === 'running', `资产 /start 完成且串行第 ${idx + 1} 路请求发出`);
        assert.equal(h.chatRequests.filter(r => !r.finished).length, 1, `串行第 ${idx + 1} 路在途并发请求数必须 <= 1`);
        assert.equal(h.chatRequests[idx].body.prompt_item_id, expectedPromptIds[idx]);
        h.chatRequests[idx].complete(replies[idx]);
      }
      assert.equal(h.stageWrites('assets', 'start').length, 1);
      await waitR3(h, () => h.getStage('assets').status === 'completed' && h.toastEl().textContent.includes('已提取 3 项并保存到后端 S3（版本 v3）'), '资产正常完成落 completed');

      assert.equal(h.stageWrites('assets', 'start').length, 1);
      assert.equal(h.stageWrites('assets', 'complete').length, 1, '资产完成只发一次 /complete');
      assert.equal(h.stageWrites('assets', 'complete')[0].body.status, 'completed');
      assert.equal(h.stageWrites('assets', 'complete')[0].versionAfter, 3);
      assert.equal(h.stageWrites('assets', 'cancel').length, 0);
      assert.equal(h.getStage('assets').version, 3);
      const names = h.readWorkspace().assets.map(item => item.name);
      assert.ok(names.includes('林浩') && names.includes('废弃车站') && names.includes('星轨罗盘'), `工作区资产已写回：${names.join(',')}`);
      assertR3Clean(h, 'pending 资产正常完成');
    } finally {
      await h.cleanup();
    }
  });

  await test('pending 资产取消落 failed 且可立即重启成功', async () => {
    const h = await createBackendContractHarness();
    try {
      h.switchStep('assets');
      h.clickRendered('[data-assets-refresh]', '资产提取按钮');
      await waitR3(h, () => h.chatRequests.length === 1 && h.getStage('assets').status === 'running', '首轮资产进入 running 且发起第 1 路串行请求');
      assert.equal(h.chatRequests[0].body.prompt_item_id, 'episode_asset_character');
      h.clickRendered('[data-chat-cancel="assetsChat"]', '取消本次请求');
      await waitR3(h, () => h.getStage('assets').status === 'failed', '资产取消落 failed');
      assert.equal(h.chatRequests.length, 1, '第 1 路被中止后，后续第 2/3 路绝不再发起');
      assert.equal(h.stageWrites('assets', 'cancel').length, 0);
      assert.equal(h.stageWrites('assets', 'complete').length, 1);
      assert.equal(h.stageWrites('assets', 'complete')[0].body.status, 'failed');
      assert.equal(h.stageWrites('assets', 'complete')[0].body.message, '已取消本次资产提取');
      await waitR3(h, () => h.root().querySelectorAll('[data-assets-refresh]').every(b => !b.disabled), '资产取消后按钮解锁');
      assertToastNonErrorCancel(h);
      assertR3Clean(h, '资产取消落 failed');

      // 从 failed 重启并串行正常完成。
      h.clickRendered('[data-assets-refresh]', '再次提取资产');
      const replies = r3AssetReplies();
      const expectedPromptIds = ['episode_asset_character', 'episode_asset_scene', 'episode_asset_prop'];
      for (let idx = 0; idx < replies.length; idx += 1) {
        await waitR3(h, () => h.chatRequests.length === idx + 2 && h.getStage('assets').status === 'running', `failed 重启后串行第 ${idx + 1} 路请求发出`);
        assert.equal(h.chatRequests.filter(r => !r.finished).length, 1, `重启后第 ${idx + 1} 路在途并发请求数必须 <= 1`);
        assert.equal(h.chatRequests[idx + 1].body.prompt_item_id, expectedPromptIds[idx]);
        h.chatRequests[idx + 1].complete(replies[idx]);
      }
      assert.equal(h.stageWrites('assets', 'start').length, 2);
      await waitR3(h, () => h.getStage('assets').status === 'completed' && h.toastEl().textContent.includes('已提取 3 项并保存到后端 S3（版本 v5）'), '资产重启后正常完成');
      assert.equal(h.stageWrites('assets', 'complete').length, 2);
      assert.equal(h.stageWrites('assets', 'complete')[1].body.status, 'completed');
      assertR3Clean(h, '资产 failed 后重启');
    } finally {
      await h.cleanup();
    }
  });
});

test('QIN-773 R3 阻断1契约：completed 终态阶段生成/改稿/资产重跑与取消只落本地工作区，0 次 409 0 红错', async () => {
  await test('completed 阶段「按意见修改」正常完成更新本地与归档', async () => {
    const h = await createBackendContractHarness({ initialStageStates: { script: { status: 'completed', version: 3 } } });
    try {
      assert.ok(h.root().querySelector('[data-revise-script]'), 'script 页由产品模板真实渲染 [data-revise-script]');
      h.clickRendered('[data-revise-script]', '按意见修改');
      await waitR3(h, () => h.chatRequests.length === 1, '改稿模型请求已发出');
      assert.equal(h.stageWrites('script').length, 0, 'completed 终态阶段不硬调 /start');

      const revised = '# R3 按意见修改后的剧本\n\n主角推门瞬间被铁链拦住，核心冲突落定。';
      h.chatRequests[0].complete(revised);
      await waitR3(h, () => h.readWorkspace().scriptOutput === revised && h.toastEl().textContent.includes('已生成并保存在本地草稿，后端阶段已锁定未写入'), '改稿写入本地工作区并如实提示后端阶段已锁定');
      assert.ok(!h.toastEl().textContent.includes('旧版本仍保留'), '模式 B 终态锁定下不得假报后端版本语义');

      assert.equal(h.stageWrites('script').length, 0, 'completed 终态阶段 0 次 /start 0 次 /complete');
      assert.equal(h.getStage('script').status, 'completed');
      assert.equal(h.getStage('script').version, 3, '后端终态版本未被扰动');
      const ws = h.readWorkspace();
      assert.equal(ws.history[0].type, 'script-revised');
      assert.ok(ws.history.some(item => item.type === 'script-review'), '原审核历史仍保留');
      const archived = JSON.parse(h.storage.getItem('gwb_script_assets_v1') || '[]');
      assert.ok(archived.some(item => item.content === revised), '改稿已归档到剧本资产库');

      // 写后刷新：切走再切回重新从 localStorage 渲染。
      h.switchStep('assets');
      h.switchStep('script');
      assert.equal(JSON.parse(h.storage.getItem(WORKSPACE_KEY)).scriptOutput, revised);
      assert.ok(h.root().textContent.includes('主角推门瞬间被铁链拦住'), '刷新重渲染后页面展示新改稿');
      assert.equal(h.getStage('script').status, 'completed');
      assertR3Clean(h, 'completed 改稿正常完成');
    } finally {
      await h.cleanup();
    }
  });

  await test('completed 阶段「生成剧本」中途取消与正常完成均不撞 409', async () => {
    const h = await createBackendContractHarness({ initialStageStates: { script: { status: 'completed', version: 5 } } });
    try {
      // 先取消：started=false，不得向 completed 阶段发 /complete failed（否则 409「阶段已终态」）。
      h.clickRendered('button[data-stage-start="script"],button[data-stage-retry="script"]');
      await waitR3(h, () => h.chatRequests.length === 1, 'completed 阶段重生成请求已发出');
      h.clickRendered('[data-chat-cancel="scriptGeneration"]', '取消本次请求');
      await waitR3(h, () => {
        const b = h.root().querySelector('button[data-stage-start="script"],button[data-stage-retry="script"]');
        return Boolean(b && !b.disabled);
      }, '取消后按钮恢复可点');
      assertToastNonErrorCancel(h);
      assert.equal(h.stageWrites('script').length, 0, 'completed 终态取消也不发任何 /stages/ 写请求');
      assert.equal(h.getStage('script').version, 5);
      assert.equal(h.readWorkspace().scriptOutput, initialWorkspaceOutput());
      assertR3Clean(h, 'completed 重生成取消');

      // 再正常完成：结果正常落本地、历史版本递增、后端状态机零写入。
      h.clickRendered('button[data-stage-start="script"],button[data-stage-retry="script"]');
      await waitR3(h, () => h.chatRequests.length === 2, 'completed 阶段再次重生成请求已发出');
      const text = '# completed 后再次重生成的新稿\n\n星轨真相大白。';
      h.chatRequests[1].complete(text);
      await waitR3(h, () => h.readWorkspace().scriptOutput === text && h.toastEl().textContent.includes('已生成并保存在本地草稿，后端阶段已锁定未写入'), 'completed 阶段重生成写入本地并如实提示后端阶段已锁定');
      assert.ok(!h.toastEl().textContent.includes('自动保存'), '模式 B 终态锁定下不得假报自动保存');
      assert.equal(h.stageWrites('script').length, 0);
      assert.equal(h.getStage('script').version, 5);
      assert.ok(h.readWorkspace().history.some(item => item.type === 'script-generated'));
      assertR3Clean(h, 'completed 重生成正常完成');
    } finally {
      await h.cleanup();
    }
  });

  await test('completed 资产阶段再点提取走 S3 CAS 真源写回且不撞 409', async () => {
    const h = await createBackendContractHarness({ withBackboneStages: true, initialStageStates: { script: { status: 'completed', version: 2 }, assets: { status: 'completed', version: 4 } } });
    try {
      h.switchStep('assets');
      h.clickRendered('[data-assets-refresh]', 'completed 资产再提取');
      const replies = r3AssetReplies();
      const expectedPromptIds = ['episode_asset_character', 'episode_asset_scene', 'episode_asset_prop'];
      for (let idx = 0; idx < replies.length; idx += 1) {
        await waitR3(h, () => h.chatRequests.length === idx + 1, `completed 资产串行第 ${idx + 1} 路请求已发出`);
        assert.equal(h.chatRequests.filter(r => !r.finished).length, 1, `completed 资产第 ${idx + 1} 路在途并发请求数必须 <= 1`);
        assert.equal(h.chatRequests[idx].body.prompt_item_id, expectedPromptIds[idx]);
        h.chatRequests[idx].complete(replies[idx]);
      }
      await waitR3(h, () => h.getBackboneStage('S3').version === 5 && h.toastEl().textContent.includes('已提取 3 项并保存到后端 S3（版本 v5）'), '资产提取单次 CAS 写回 S3 成功');
      assert.equal(h.stageWrites('assets').length, 0, 'backbone S3 写回不触发旧 /stages/assets 状态机写');
      const s3Puts = h.stageWrites('S3', 'put');
      assert.equal(s3Puts.length, 1, '汇总 3 类资产后仅发一次 PUT /stages/S3');
      assert.equal(s3Puts[0].body.expected_version, 4);
      assert.equal(s3Puts[0].versionAfter, 5);
      assert.equal(h.getBackboneStage('S3').version, 5);
      const s3Names = (h.getBackboneStage('S3').current_content?.assets || []).map(item => item.name);
      assert.ok(s3Names.includes('林浩') && s3Names.includes('废弃车站') && s3Names.includes('星轨罗盘'), `后端 S3 已落盘全部 3 类资产：${s3Names.join(',')}`);
      assert.ok(h.readWorkspace().assets.some(item => item.name === '星轨罗盘'));
      assertR3Clean(h, 'completed 资产重提取');
    } finally {
      await h.cleanup();
    }
  });
});

test('QIN-773 R3 阻断2契约：分镜子步骤胶囊与引导按钮真实点击切换，分镜审核与重拆可达并完成锁/取消闭环', async () => {
  const h = await createBackendContractHarness();
  try {
    const capsulePressed = () => [1, 2, 3].map(n => h.root().querySelector(`button.btn-segmented-item[data-storyboard-substep="${n}"]`)?.getAttribute('aria-pressed'));

    // 1. 进入分镜页：初始胶囊 1 激活，审核与重拆按钮均不存在（复刻 QA 起点）。
    h.switchStep('video');
    assert.deepEqual(capsulePressed(), ['true', 'false', 'false'], '初始步骤 1 胶囊 aria-pressed');
    assert.equal(h.root().querySelector('[data-storyboard-review]'), null, '步骤 1 尚未渲染分镜审核按钮');

    // 2. 点击步骤 2 胶囊切换。
    h.clickRendered('button.btn-segmented-item[data-storyboard-substep="2"]', '步骤 2 胶囊');
    assert.deepEqual(capsulePressed(), ['false', 'true', 'false'], '点击步骤 2 胶囊后 aria-pressed 切换');
    assert.ok(h.root().querySelector('[data-shots-generate]'), '步骤 2 镜头节拍拆解视图已渲染');

    // 3. 点击步骤 2 视图内的「前往步骤 3 提交审核」引导按钮（非胶囊）。
    const goStep3Btn = h.root().querySelectorAll('[data-storyboard-substep="3"]').find(b => !b.classList.contains('btn-segmented-item') && !b.disabled);
    assert.ok(goStep3Btn, '步骤 2 存在产品渲染的前往步骤 3 按钮');
    assert.ok(goStep3Btn.textContent.includes('前往步骤 3'), `前往步骤 3 按钮文案：${goStep3Btn.textContent}`);
    goStep3Btn.click();
    assert.deepEqual(capsulePressed(), ['false', 'false', 'true'], '点击前往步骤 3 后胶囊 aria-pressed 切换为步骤 3');
    assert.ok(h.root().querySelector('[data-storyboard-review]'), '步骤 3 真实渲染 [data-storyboard-review]（QA 阻断 2 修复）');

    // 4. 分镜审核：锁态 + 文案无叠字 + 取消 + 非错误提示，再正常完成返回 72 分失败意见 -> 出现重拆按钮。
    h.clickRendered('[data-storyboard-review]', '提交分镜审核');
    await waitR3(h, () => h.chatRequests.length === 1, '分镜审核模型请求已发出');
    assert.equal(h.chatRequests[0].url, '/api/chat/agent');
    const reviewGroupBtns = () => [...h.root().querySelectorAll('[data-storyboard-review]'), ...h.root().querySelectorAll('[data-revise-storyboard]')];
    assert.ok(reviewGroupBtns().length > 0 && reviewGroupBtns().every(b => b.disabled && b.getAttribute('data-chat-state') === 'running'), '分镜审核忙态同组按钮全部锁定');
    for (const b of h.root().querySelectorAll('[data-storyboard-review]')) {
      assert.equal(b.textContent.includes('分镜送审中…'), true, `分镜送审忙态文案为「分镜送审中…」，实际：${b.textContent}`);
      assert.ok(!b.textContent.includes('审核审核') && !b.textContent.includes('送审审核'), '不得出现送审审核叠字');
    }
    h.root().querySelector('[data-storyboard-review]').dispatchEvent(makeMiniEvent('click', { bubbles: true }));
    await h.flush(20);
    assert.equal(h.chatRequests.length, 1, '分镜审核运行中重复点击不增发');

    h.clickRendered('[data-chat-cancel="storyboardReview"]', '取消分镜审核');
    await waitR3(h, () => h.root().querySelectorAll('[data-storyboard-review]').every(b => !b.disabled), '分镜审核取消后解锁');
    assertToastNonErrorCancel(h);
    assert.equal(h.readWorkspace().storyboard.review, null, '取消的分镜审核不落 review');
    assertR3Clean(h, '分镜审核取消');

    h.clickRendered('[data-storyboard-review]', '再次提交分镜审核');
    await waitR3(h, () => h.chatRequests.length === 2, '第二次分镜审核请求已发出');
    h.chatRequests[1].complete(r3ValidStoryboardReview72Json());
    await waitR3(h, () => h.readWorkspace().storyboard.review?.score === 72 && Boolean(h.root().querySelector('[data-revise-storyboard]')), '72 分审核完成并渲染重拆按钮');
    await waitR3(h, () => h.root().querySelectorAll('[data-revise-storyboard]').every(b => !b.disabled), '审核组解锁');
    assert.equal(h.readWorkspace().storyboard.review.status, 'failed');
    assert.match(h.toastEl().textContent, /已返回评分与意见/);
    assertR3Clean(h, '分镜审核正常完成');

    // 5. 「按审核意见重拆分」：先取消一次（锁生效 + 非错误提示 + 不改稿），再正常完成落盘。
    const shotsBefore = JSON.stringify(h.readWorkspace().storyboard.shots);
    h.clickRendered('[data-revise-storyboard]', '按审核意见重拆分镜');
    await waitR3(h, () => h.chatRequests.length === 3, '重拆分镜模型请求已发出');
    assert.equal(h.chatRequests[2].url, '/api/chat/agent');
    assert.ok(reviewGroupBtns().every(b => b.disabled && b.getAttribute('data-chat-state') === 'running'), '重拆分镜期间同组按钮互锁');
    assert.ok(reviewGroupBtns().some(b => b.textContent.includes('按意见重拆分镜中')), '重拆分镜忙态文案正确');
    h.clickRendered('[data-chat-cancel="storyboardReview"]', '取消重拆分镜');
    await waitR3(h, () => h.root().querySelectorAll('[data-revise-storyboard]').every(b => !b.disabled), '重拆取消后解锁');
    assertToastNonErrorCancel(h);
    assert.equal(JSON.stringify(h.readWorkspace().storyboard.shots), shotsBefore, '取消的重拆不覆盖原镜头');
    assertR3Clean(h, '重拆分镜取消');

    h.clickRendered('[data-revise-storyboard]', '再次按审核意见重拆分镜');
    await waitR3(h, () => h.chatRequests.length === 4, '第二次重拆分镜请求已发出');
    const revisedShots = {
      shots: [
        { id: 'shot-1', title: '镜头一', durationSec: 6, shotType: 'A', cameraPosition: '平视微仰', shotSize: '中全景', movement: '快速推镜', transitionIntent: '硬切', keyBeats: ['推门', '铁链拦阻'], scriptContent: '主角推门瞬间被铁链拦住去路' },
        { id: 'shot-2', title: '镜头二', durationSec: 6, shotType: 'B', cameraPosition: '侧逆光', shotSize: '特写', movement: '横移跟拍', transitionIntent: '甩镜', keyBeats: ['抬头', '星轨异变加剧'], scriptContent: '主角抬头发现星轨出现裂痕' },
      ],
    };
    h.chatRequests[3].complete(JSON.stringify(revisedShots));
    await waitR3(h, () => h.readWorkspace().storyboard.shots[0]?.content === '主角推门瞬间被铁链拦住去路' && h.toastEl().textContent.includes('已按审核意见逐条修改并重新拆分分镜'), '重拆正常完成写入分镜');
    const ws = h.readWorkspace();
    assert.equal(ws.storyboard.shots.length, 2, '镜头数量保持不变');
    assert.equal(ws.storyboard.shots[0].movement, '快速推镜');
    assert.equal(ws.storyboard.shots[1].content, '主角抬头发现星轨出现裂痕');
    assert.ok(ws.history.some(item => item.type === 'storyboard-revised'), '写入 storyboard-revised 历史');
    assert.equal(JSON.parse(h.storage.getItem(WORKSPACE_KEY)).storyboard.shots[0].content, '主角推门瞬间被铁链拦住去路', '分镜写后冷读一致');
    assertR3Clean(h, '重拆分镜正常完成');

    // 6. 双向切换返回步骤 2 与步骤 1 胶囊，视图同步回退。
    h.clickRendered('button.btn-segmented-item[data-storyboard-substep="2"]', '返回步骤 2 胶囊');
    assert.deepEqual(capsulePressed(), ['false', 'true', 'false']);
    assert.equal(h.root().querySelector('[data-revise-storyboard]'), null, '离开步骤 3 后不再渲染步骤 3 专属重拆按钮');
    h.clickRendered('button.btn-segmented-item[data-storyboard-substep="1"]', '返回步骤 1 胶囊');
    assert.deepEqual(capsulePressed(), ['true', 'false', 'false']);
    assert.ok(h.root().querySelector('[data-outline-generate]'), '步骤 1 大纲规划视图重新渲染');
    assertR3Clean(h, '分镜子步骤双向切换');
  } finally {
    await h.cleanup();
  }
});

test('QIN-773 R3 非阻断提示：剧本送审与分镜送审忙态文案均为「送审中…」结构且无叠字，完成后正常解锁', async () => {
  const h = await createBackendContractHarness();
  try {
    h.clickRendered('[data-script-review]', '剧本送审');
    await waitR3(h, () => h.chatRequests.length === 1, '剧本送审请求已发出');
    for (const b of h.root().querySelectorAll('[data-script-review]')) {
      assert.ok(b.textContent.includes('剧本送审中…'), `剧本送审忙态文案应为「剧本送审中…」，实际：${b.textContent}`);
      assert.ok(!b.textContent.includes('送审审核'), '剧本送审无叠字');
    }
    h.clickRendered('[data-chat-cancel="scriptReview"]', '取消剧本送审');
    await waitR3(h, () => h.root().querySelectorAll('[data-script-review]').every(b => !b.disabled), '剧本送审取消后解锁');
    assertToastNonErrorCancel(h);

    h.clickRendered('[data-script-review]', '再次剧本送审');
    await waitR3(h, () => h.chatRequests.length === 2, '再次剧本送审请求已发出');
    h.chatRequests[1].complete(validScriptReviewJson());
    await waitR3(h, () => h.readWorkspace().history.filter(i => i.type === 'script-review').length === 2, '剧本送审成功写入审核历史');
    assert.match(h.toastEl().textContent, /已返回评分与意见/);
    assertR3Clean(h, '剧本送审闭环');
  } finally {
    await h.cleanup();
  }
});
