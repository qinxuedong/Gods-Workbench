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
 * QIN-746（GitHub #1048）创建剧集流水线提交表单 FormData 参数类型错误回归。
 *
 * 行为证据：按 QIN-602 同款做法把 web/js/modules/episode-pipeline.js 完整副本放入临时目录
 * （仅补 package.json {"type":"module"}），由原生 import() 真实加载执行（不切片、不正则匹配、
 * 不用 vm 片段）；在最小 DOM 宿主中注册其真实的文档级 submit 事件委托；宿主提供的 FormData 按浏览器语义
 * 校验参数（仅接受 FORM 元素，传入 Document 等会抛出同样的 TypeError），以此复现
 * `Failed to construct 'FormData': parameter 1 is not of type 'HTMLFormElement'.`。
 *
 * 覆盖：
 * 1. 空流水线引导卡片 form[data-create-form] 与新建弹窗 #createForm 两个入口提交，
 *    事件目标为表单元素、event.currentTarget 为 document（真实委托），POST /api/episode-pipelines
 *    请求体包含 title / seed / prompt_library_id / project_id 与 Idempotency-Key；
 * 2. 提交期间提交按钮 disabled 防重复点击，完成后恢复；
 * 3. 接口失败时在表单内 [data-error]（或 #createError）展示错误文案、不关闭弹窗、
 *    保留用户输入、不抛未捕获异常；
 * 4. 创建成功后更新选中流水线并重新读取 /api/episode-pipelines 刷新列表。
 */

import assert from 'node:assert/strict';
import {copyFileSync, mkdtempSync, rmSync, writeFileSync} from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import {fileURLToPath, pathToFileURL} from 'node:url';

import { EPISODE_PIPELINE_SCRIPT_PATHS } from './production-bundle-harness.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const PRODUCT_MODULES = EPISODE_PIPELINE_SCRIPT_PATHS.map(rel => path.join(ROOT, rel));

/* ------------------------------------------------------------------------- *
 * 最小 DOM 宿主：只实现产品脚本在该链路上真实用到的能力；未支持的 selector
 * 直接抛错，避免静默匹配失败把行为断言变成假绿。
 * ------------------------------------------------------------------------- */

function parseSelectorGroup(part) {
  const tokens = [];
  let rest = part.trim();
  if (!rest) throw new Error(`空选择器片段: ${part}`);
  const tag = /^[a-zA-Z][\w-]*/.exec(rest);
  if (tag) {
    tokens.push({kind: 'tag', value: tag[0].toUpperCase()});
    rest = rest.slice(tag[0].length);
  }
  while (rest) {
    if (rest.startsWith('#')) {
      const match = /^#([\w-]+)/.exec(rest);
      if (!match) throw new Error(`不支持的选择器: ${part}`);
      tokens.push({kind: 'id', value: match[1]});
      rest = rest.slice(match[0].length);
    } else if (rest.startsWith('.')) {
      const match = /^\.([\w-]+)/.exec(rest);
      if (!match) throw new Error(`不支持的选择器: ${part}`);
      tokens.push({kind: 'class', value: match[1]});
      rest = rest.slice(match[0].length);
    } else if (rest.startsWith('[')) {
      const end = rest.indexOf(']');
      if (end < 0) throw new Error(`不支持的选择器: ${part}`);
      const body = rest.slice(1, end).trim();
      const eq = body.indexOf('=');
      if (eq < 0) {
        tokens.push({kind: 'attr', name: body.toLowerCase(), value: null});
      } else {
        const name = body.slice(0, eq).trim().toLowerCase();
        let value = body.slice(eq + 1).trim();
        if ((value.startsWith('"') && value.endsWith('"')) || (value.startsWith("'") && value.endsWith("'"))) {
          value = value.slice(1, -1);
        }
        tokens.push({kind: 'attr', name, value});
      }
      rest = rest.slice(end + 1);
    } else {
      throw new Error(`不支持的选择器: ${part}`);
    }
  }
  return tokens;
}

const SELECTOR_CACHE = new Map();

function selectorGroups(selector) {
  if (!SELECTOR_CACHE.has(selector)) {
    SELECTOR_CACHE.set(selector, String(selector).split(',').map(parseSelectorGroup));
  }
  return SELECTOR_CACHE.get(selector);
}

function matchesSimple(element, tokens) {
  if (!element || element.nodeType !== 1) return false;
  return tokens.every(token => {
    if (token.kind === 'tag') return element.tagName === token.value;
    if (token.kind === 'id') return element.getAttribute('id') === token.value;
    if (token.kind === 'class') return element.classList.contains(token.value);
    if (token.kind === 'attr') {
      if (!element.hasAttribute(token.name)) return false;
      return token.value === null || element.getAttribute(token.name) === token.value;
    }
    return false;
  });
}

class StubClassList {
  constructor(element) { this.element = element; }
  _set() {
    return new Set(String(this.element.getAttribute('class') || '').split(/\s+/).filter(Boolean));
  }
  _write(set) { this.element.setAttribute('class', [...set].join(' ')); }
  add(...names) { const set = this._set(); names.forEach(name => set.add(name)); this._write(set); }
  remove(...names) { const set = this._set(); names.forEach(name => set.delete(name)); this._write(set); }
  toggle(name, force) {
    const set = this._set();
    const next = force === undefined ? !set.has(name) : Boolean(force);
    if (next) set.add(name); else set.delete(name);
    this._write(set);
    return next;
  }
  contains(name) { return this._set().has(name); }
  toString() { return [...this._set()].join(' '); }
}

class StubNode {
  constructor(document, tagName) {
    this.ownerDocument = document;
    this.nodeType = 1;
    this.tagName = String(tagName || 'div').toUpperCase();
    this.parentNode = null;
    this.childNodes = [];
    this.attributes = new Map();
    this.hidden = false;
    this.disabled = false;
    this.value = '';
    this._listeners = new Map();
    this._innerHTML = '';
    this._textContent = '';
    this.classList = new StubClassList(this);
  }

  get children() { return this.childNodes.filter(node => node.nodeType === 1); }
  get id() { return this.getAttribute('id') || ''; }
  set id(value) { this.setAttribute('id', value); }
  get className() { return this.getAttribute('class') || ''; }
  set className(value) { this.setAttribute('class', String(value ?? '')); }
  get textContent() { return this._textContent; }
  set textContent(value) { this._textContent = String(value ?? ''); }
  get innerHTML() { return this._innerHTML; }
  set innerHTML(value) {
    this._innerHTML = String(value ?? '');
    for (const child of this.childNodes) child.parentNode = null;
    this.childNodes = [];
  }

  setAttribute(name, value) { this.attributes.set(String(name).toLowerCase(), String(value)); }
  getAttribute(name) {
    const key = String(name).toLowerCase();
    return this.attributes.has(key) ? this.attributes.get(key) : null;
  }
  hasAttribute(name) { return this.attributes.has(String(name).toLowerCase()); }
  removeAttribute(name) { this.attributes.delete(String(name).toLowerCase()); }

  appendChild(child) {
    child.parentNode = this;
    this.childNodes.push(child);
    return child;
  }

  matches(selector) {
    return selectorGroups(selector).some(group => matchesSimple(this, group));
  }

  closest(selector) {
    let node = this;
    while (node && node.nodeType === 1) {
      if (node.matches(selector)) return node;
      node = node.parentNode;
    }
    return null;
  }

  querySelectorAll(selector) {
    const found = [];
    const visit = node => {
      for (const child of node.children) {
        if (child.matches(selector)) found.push(child);
        visit(child);
      }
    };
    visit(this);
    return found;
  }

  querySelector(selector) { return this.querySelectorAll(selector)[0] ?? null; }

  addEventListener(type, handler) {
    if (!this._listeners.has(type)) this._listeners.set(type, new Set());
    this._listeners.get(type).add(handler);
  }

  removeEventListener(type, handler) { this._listeners.get(type)?.delete(handler); }

  dispatchEvent(event) {
    if (!event.target) event.target = this;
    let current = this;
    while (current) {
      const handlers = [...(current._listeners?.get(event.type) || [])];
      event.currentTarget = current;
      for (const handler of handlers) handler.call(current, event);
      current = current.parentNode || null;
    }
    event.currentTarget = null;
    return !event.defaultPrevented;
  }
}

class StubDocument {
  constructor() {
    this.nodeType = 9;
    this.hidden = false;
    this.activeElement = null;
    this._listeners = new Map();
    this.documentElement = new StubNode(this, 'html');
    this.documentElement.parentNode = this;
    this.head = new StubNode(this, 'head');
    this.body = new StubNode(this, 'body');
    this.documentElement.appendChild(this.head);
    this.documentElement.appendChild(this.body);
  }
  createElement(tag) { return new StubNode(this, tag); }
  querySelectorAll(selector) {
    const found = this.documentElement.matches(selector) ? [this.documentElement] : [];
    return found.concat(this.documentElement.querySelectorAll(selector));
  }
  querySelector(selector) { return this.querySelectorAll(selector)[0] ?? null; }
  addEventListener(type, handler) {
    if (!this._listeners.has(type)) this._listeners.set(type, new Set());
    this._listeners.get(type).add(handler);
  }
  removeEventListener(type, handler) { this._listeners.get(type)?.delete(handler); }
  dispatchEvent(event) {
    const handlers = [...(this._listeners.get(event.type) || [])];
    event.currentTarget = this;
    for (const handler of handlers) handler.call(this, event);
    event.currentTarget = null;
    return !event.defaultPrevented;
  }
}

/**
 * 浏览器语义的 FormData：只接受 FORM 元素；传入 Document 或其他节点按真实浏览器
 * 抛出同样的 TypeError，用于在 Node 中复现参数类型错误。
 */
class BrowserLikeFormData {
  constructor(form) {
    if (!form || form.nodeType !== 1 || form.tagName !== 'FORM') {
      throw new TypeError("Failed to construct 'FormData': parameter 1 is not of type 'HTMLFormElement'.");
    }
    this._entries = new Map();
    for (const field of form.querySelectorAll('input[name],textarea[name],select[name]')) {
      this._entries.set(field.getAttribute('name'), field.value);
    }
  }
  get(name) { return this._entries.has(name) ? this._entries.get(name) : null; }
  has(name) { return this._entries.has(name); }
  entries() { return this._entries.entries(); }
}

function makeField(document, tag, name, value, extra = {}) {
  const node = document.createElement(tag);
  node.setAttribute('name', name);
  node.value = value;
  for (const [key, val] of Object.entries(extra)) node.setAttribute(key, val);
  return node;
}

function buildForm(document, {id = '', dataCreate = false, title, seed, promptLibraryId}) {
  const form = document.createElement('form');
  if (id) form.setAttribute('id', id);
  if (dataCreate) form.setAttribute('data-create-form', '');
  const titleInput = makeField(document, 'input', 'title', title);
  const librarySelect = makeField(document, 'select', 'prompt_library_id', promptLibraryId, dataCreate ? {} : {id: 'promptLibrary'});
  const seedField = makeField(document, 'textarea', 'seed', seed);
  const errorEl = document.createElement('span');
  if (dataCreate) errorEl.setAttribute('data-error', '');
  else errorEl.setAttribute('id', 'createError');
  const submit = document.createElement('button');
  submit.setAttribute('type', 'submit');
  for (const node of [titleInput, librarySelect, seedField, errorEl, submit]) form.appendChild(node);
  return {form, titleInput, librarySelect, seedField, errorEl, submit};
}

function stubElement(document, tag, id) {
  const node = document.createElement(tag);
  if (id) node.setAttribute('id', id);
  document.body.appendChild(node);
  return node;
}

function clone(value) { return JSON.parse(JSON.stringify(value)); }

const PIPELINE_STAGES = [
  {stage: 'script', label: '剧本生成', status: 'queued', result: {}},
  {stage: 'assets', label: '资产生成', status: 'queued', result: {}},
  {stage: 'video', label: '分镜脚本', status: 'queued', result: {}},
  {stage: 'audio_compose', label: '视频脚本', status: 'queued', result: {}},
];

async function bootHost({postHandler} = {}) {
  const document = new StubDocument();
  const pipelineRoot = stubElement(document, 'section', 'episodePipeline');
  stubElement(document, 'nav', 'episodeStepNav');
  const degradation = stubElement(document, 'div', 'episodeDegradation');
  stubElement(document, 'div', 'episodeToast');
  const createPanel = stubElement(document, 'section', 'createPanel');
  createPanel.hidden = true;

  const onboarding = buildForm(document, {dataCreate: true, title: '第一集：霓虹', seed: '雨夜霓虹与旧芯片', promptLibraryId: 'episode'});
  const modal = buildForm(document, {id: 'createForm', title: '弹窗剧集', seed: '弹窗里的故事种子', promptLibraryId: 'episode'});
  createPanel.appendChild(modal.form);
  document.body.appendChild(onboarding.form);

  const storage = new Map();
  const localStorage = {
    getItem: key => (storage.has(String(key)) ? storage.get(String(key)) : null),
    setItem: (key, value) => { storage.set(String(key), String(value)); },
    removeItem: key => { storage.delete(String(key)); },
    clear: () => storage.clear(),
  };

  const location = {
    search: '?project_id=proj-ui-1',
    href: 'http://127.0.0.1:2077/static/embeds/episode-pipeline.html?project_id=proj-ui-1',
    origin: 'http://127.0.0.1:2077',
    pathname: '/static/embeds/episode-pipeline.html',
    hash: '',
    assign() {},
    replace() {},
    reload() {},
  };

  const requests = [];
  const pipelines = [];

  const api = async (url, options = {}) => {
    const target = String(url);
    const method = String(options.method || 'GET').toUpperCase();
    const record = {url: target, method, headers: options.headers ? {...options.headers} : {}, rawBody: options.body, body: null};
    requests.push(record);
    if (target === '/api/episode-pipelines' && method === 'POST') {
      record.body = JSON.parse(String(options.body || '{}'));
      if (postHandler) return postHandler(record, {pipelines, requests});
      throw new Error('测试未提供创建响应');
    }
    if (target === '/api/asset-registry/projects?archived=false') {
      return {projects: [{project_id: 'proj-ui-1', name: '测试项目'}]};
    }
    if (target === '/api/prompt-libraries') {
      return {libraries: [{id: 'episode', name: '系统剧集提示词库', items: []}]};
    }
    if (target === '/api/providers') return {providers: []};
    if (target === '/api/asset-auth/identity-binding') return {bound: true, user_id: 'tester'};
    if (target.startsWith('/api/episode-pipelines?project_id=')) return {pipelines: pipelines.map(clone)};
    if (target.startsWith('/api/canvases?')) return {canvases: []};
    throw new Error(`未预期的请求: ${method} ${target}`);
  };

  const windowListeners = new Map();
  const windowObj = {
    addEventListener(type, handler) {
      if (!windowListeners.has(type)) windowListeners.set(type, new Set());
      windowListeners.get(type).add(handler);
    },
    removeEventListener(type, handler) { windowListeners.get(type)?.delete(handler); },
    setTimeout() { return 0; },
    clearTimeout() {},
    location,
    history: {state: null, replaceState() {}},
    crypto: globalThis.crypto,
  };
  windowObj.parent = windowObj;
  windowObj.top = windowObj;
  windowObj.self = windowObj;

  const saved = new Map();
  const install = (key, value) => {
    saved.set(key, Object.getOwnPropertyDescriptor(globalThis, key));
    Object.defineProperty(globalThis, key, {configurable: true, writable: true, value});
  };
  install('document', document);
  install('window', windowObj);
  install('location', location);
  install('localStorage', localStorage);
  install('history', {state: null, replaceState() {}, pushState() {}});
  install('CSS', {escape: value => String(value)});
  install('FormData', BrowserLikeFormData);
  install('Workspace', {
    api,
    escapeHtml: value => String(value ?? ''),
    dateTime: value => String(value ?? ''),
  });

  const treeRoot = mkdtempSync(path.join(os.tmpdir(), 'gw-qin746-esm-'));
  const restoreGlobals = () => {
    for (const [key, descriptor] of saved) {
      if (descriptor) Object.defineProperty(globalThis, key, descriptor);
      else delete globalThis[key];
    }
  };
  try {
    // 真实加载完整产品脚本：整份文件原样复制到临时目录（仅补 type=module），由原生 import() 执行；
    // 脚本自己注册文档级 submit 委托并执行首屏 load()，测试不切片、不替换任何产品逻辑。
    writeFileSync(path.join(treeRoot, 'package.json'), '{"type":"module"}\n', 'utf8');
    for (let idx = 0; idx < PRODUCT_MODULES.length; idx += 1) {
      const srcPath = PRODUCT_MODULES[idx];
      const destFile = path.join(treeRoot, `${String(idx).padStart(2, '0')}-${path.basename(srcPath)}`);
      copyFileSync(srcPath, destFile);
      await import(pathToFileURL(destFile).href);
    }
  } catch (error) {
    restoreGlobals();
    try { rmSync(treeRoot, {recursive: true, force: true}); } catch (_) {}
    throw error;
  }

  const dispose = () => {
    restoreGlobals();
    try { rmSync(treeRoot, {recursive: true, force: true}); } catch (_) {}
  };

  const initialGet = () => requests.filter(item => item.url.startsWith('/api/episode-pipelines?project_id=') && item.method === 'GET');
  await waitFor(() => initialGet().length >= 1 && pipelineRoot.innerHTML.includes('从创建剧集'), '首屏空流水线引导卡片渲染');
  await waitFor(() => degradation.hidden === true, '首屏降级状态复位');

  return {
    document,
    windowObj,
    elements: {pipelineRoot, degradation, createPanel, onboarding, modal},
    requests,
    pipelines,
    initialGet,
    dispose,
  };
}

async function waitFor(predicate, label = '条件', timeoutMs = 1500) {
  const started = Date.now();
  while (Date.now() - started < timeoutMs) {
    if (predicate()) return;
    await new Promise(resolve => setTimeout(resolve, 5));
  }
  throw new Error(`等待超时：${label}`);
}

function deferred() {
  let resolve;
  let reject;
  const promise = new Promise((ok, fail) => { resolve = ok; reject = fail; });
  return {promise, resolve, reject};
}

function expectCreatePayload(record, {title, seed, promptLibraryId}) {
  assert.equal(record.headers['Content-Type'], 'application/json');
  assert.ok(typeof record.headers['Idempotency-Key'] === 'string' && record.headers['Idempotency-Key'].length > 0, '必须携带 Idempotency-Key');
  assert.deepEqual(record.body, {
    project_id: 'proj-ui-1',
    title,
    seed,
    prompt_library_id: promptLibraryId,
    prompt_item_ids: {
      script: 'episode_script_planning',
      assets: 'episode_asset_character',
      video: 'episode_prompt_segment_planning',
      audio_compose: 'episode_prompt_seedance_scene',
    },
  });
}

test('QIN-746 AC1/异步写后刷新：空流水线引导卡片提交表单成功构造 FormData 并 POST 创建', async () => {
  const gate = deferred();
  const host = await bootHost({
    postHandler: async (record, context) => {
      const created = {
        pipeline_id: 'pipe-ui-new',
        project_id: record.body.project_id,
        title: record.body.title,
        seed: record.body.seed,
        prompt_library_id: record.body.prompt_library_id,
        status: 'queued',
        progress: {percent: 0},
        stages: PIPELINE_STAGES,
      };
      const result = await gate.promise;
      context.pipelines.push(created);
      return result === 'use-default' ? created : result;
    },
  });
  try {
    const {onboarding, pipelineRoot, createPanel} = host.elements;
    const requestsBefore = host.requests.length;

    const submitEvent = {type: 'submit', preventDefault() { this.defaultPrevented = true; }};
    onboarding.form.dispatchEvent(submitEvent);

    assert.equal(submitEvent.defaultPrevented, true, '提交应被 preventDefault 阻止页面刷新');
    assert.equal(onboarding.submit.disabled, true, '提交期间提交按钮必须 disabled');
    await waitFor(() => host.requests.some(item => item.method === 'POST' && item.url === '/api/episode-pipelines'), '发送创建请求');
    const post = host.requests.find(item => item.method === 'POST' && item.url === '/api/episode-pipelines');
    expectCreatePayload(post, {title: '第一集：霓虹', seed: '雨夜霓虹与旧芯片', promptLibraryId: 'episode'});
    assert.equal(onboarding.errorEl.textContent, '', '成功提交前不应出现 FormData 类型错误文案');

    const initialGets = host.initialGet().length;
    gate.resolve('use-default');
    await waitFor(() => host.initialGet().length >= initialGets + 1 && pipelineRoot.innerHTML.includes('pipe-ui-new'), '创建成功后刷新流水线列表');
    assert.equal(onboarding.submit.disabled, false, '提交结束后按钮必须恢复可点');
    assert.equal(onboarding.errorEl.textContent, '', '创建成功不应写入错误文案');
    assert.equal(createPanel.hidden, true, '成功后创建弹窗保持关闭');
    assert.ok(pipelineRoot.innerHTML.includes('pipe-ui-new'), '刷新后的列表包含新建流水线');
    assert.ok(host.requests.slice(requestsBefore).some(item => item.method === 'GET' && item.url === '/api/episode-pipelines?project_id=proj-ui-1'), '写后重新读取流水线列表');
  } finally {
    host.dispose();
  }
});

test('QIN-746 AC1/AC2：新建弹窗 #createForm 提交失败时展示错误、保留输入并恢复按钮', async () => {
  const gate = deferred();
  const host = await bootHost({
    postHandler: async () => gate.promise,
  });
  const unhandled = [];
  const onUnhandled = reason => unhandled.push(reason);
  process.on('unhandledRejection', onUnhandled);
  try {
    const {modal, createPanel, pipelineRoot} = host.elements;
    createPanel.hidden = false;
    const markupBefore = pipelineRoot.innerHTML;

    const submitEvent = {type: 'submit', preventDefault() { this.defaultPrevented = true; }};
    modal.form.dispatchEvent(submitEvent);

    assert.equal(submitEvent.defaultPrevented, true);
    assert.equal(modal.submit.disabled, true, '提交期间按钮必须 disabled 防止重复点击');
    await waitFor(() => host.requests.some(item => item.method === 'POST' && item.url === '/api/episode-pipelines'), '发送创建请求');
    const posts = host.requests.filter(item => item.method === 'POST' && item.url === '/api/episode-pipelines');
    assert.equal(posts.length, 1, '单次提交只产生一次创建请求');
    expectCreatePayload(posts[0], {title: '弹窗剧集', seed: '弹窗里的故事种子', promptLibraryId: 'episode'});

    gate.reject(new Error('创建失败：项目不存在'));
    await waitFor(() => modal.errorEl.textContent.includes('创建失败'), '展示失败文案');
    assert.equal(modal.errorEl.textContent, '创建失败：项目不存在');
    assert.equal(modal.submit.disabled, false, '失败后按钮必须恢复可点');
    assert.equal(createPanel.hidden, false, '失败不得关闭创建弹窗');
    assert.equal(modal.titleInput.value, '弹窗剧集', '失败不得丢失已填名称');
    assert.equal(modal.seedField.value, '弹窗里的故事种子', '失败不得丢失已填种子');
    assert.equal(modal.librarySelect.value, 'episode', '失败不得丢失所选提示词库');
    assert.equal(pipelineRoot.innerHTML, markupBefore, '失败不得把流水线列表渲染成创建成功状态');
    assert.equal(unhandled.length, 0, `不应抛出未捕获异常: ${unhandled.map(String).join('; ')}`);
  } finally {
    process.removeListener('unhandledRejection', onUnhandled);
    host.dispose();
  }
});

test('QIN-746 AC2：空流水线引导卡片失败时在表单内 [data-error] 展示错误并恢复按钮', async () => {
  const gate = deferred();
  const host = await bootHost({postHandler: async () => gate.promise});
  try {
    const {onboarding, createPanel} = host.elements;
    onboarding.form.dispatchEvent({type: 'submit', preventDefault() { this.defaultPrevented = true; }});
    assert.equal(onboarding.submit.disabled, true);
    await waitFor(() => host.requests.some(item => item.method === 'POST' && item.url === '/api/episode-pipelines'), '发送创建请求');
    gate.reject(new Error('创建失败：提示词库不可用'));
    await waitFor(() => onboarding.errorEl.textContent.includes('提示词库不可用'), '在表单内展示失败文案');
    assert.equal(onboarding.errorEl.textContent, '创建失败：提示词库不可用');
    assert.equal(onboarding.submit.disabled, false, '失败后按钮必须恢复可点');
    assert.equal(onboarding.titleInput.value, '第一集：霓虹');
    assert.equal(createPanel.hidden, true, '空流水线引导卡片流程不应打开弹窗');
    assert.equal(host.document.querySelector('#createError').textContent, '', '错误应写入当前表单内 [data-error] 而非弹窗外节点');
  } finally {
    host.dispose();
  }
});
