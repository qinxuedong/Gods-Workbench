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
 * QIN-828: LibTV CLI 视频生成前端真实模块运行时测试
 * 完整加载真实生产模块 `web/js/modules/api-settings.js` 与 `web/js/controllers/production-controller.js`
 * 在隔离 DOM/VM 沙箱中执行，禁止 `new Function` 切片伪测与源码正则伪测。
 */

import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(__dirname, '../..');
const readText = rel => fs.readFileSync(path.join(REPO_ROOT, rel), 'utf8');

function makeFakeElement(tag = 'div', id = '') {
  const attrs = new Map();
  const listeners = new Map();
  const classes = new Set();
  const children = [];
  let _innerHTML = '';
  let _value = '';
  const el = {
    tagName: String(tag).toUpperCase(),
    id,
    type: '',
    hidden: false,
    disabled: false,
    checked: false,
    open: false,
    href: '',
    src: '',
    title: '',
    textContent: '',
    dataset: {},
    style: {
      setProperty() {},
      removeProperty() {},
      getPropertyValue() { return ''; },
    },
    children,
    parentNode: null,
    get value() {
      return _value;
    },
    set value(v) {
      _value = v == null ? '' : String(v);
    },
    get innerHTML() {
      return _innerHTML;
    },
    set innerHTML(v) {
      _innerHTML = String(v ?? '');
      if (_innerHTML === '') {
        children.length = 0;
      }
    },
    get options() {
      return children.filter(c => c.tagName === 'OPTION');
    },
    get selectedOptions() {
      return el.options.filter(o => o.value === _value || o.selected);
    },
    classList: {
      add: (...names) => names.forEach(n => n && classes.add(n)),
      remove: (...names) => names.forEach(n => classes.delete(n)),
      toggle: (n, force) => (
        force === undefined
          ? (classes.has(n) ? (classes.delete(n), false) : (classes.add(n), true))
          : (force ? (classes.add(n), true) : (classes.delete(n), false))
      ),
      contains: n => classes.has(n),
    },
    get className() {
      return Array.from(classes).join(' ');
    },
    set className(v) {
      classes.clear();
      String(v || '').split(/\s+/).filter(Boolean).forEach(c => classes.add(c));
    },
    setAttribute(k, v) { attrs.set(k, String(v)); },
    getAttribute(k) { return attrs.has(k) ? attrs.get(k) : null; },
    removeAttribute(k) { attrs.delete(k); },
    hasAttribute(k) { return attrs.has(k); },
    addEventListener(type, fn) {
      if (!listeners.has(type)) listeners.set(type, []);
      listeners.get(type).push(fn);
    },
    removeEventListener(type, fn) {
      if (!listeners.has(type)) return;
      listeners.set(type, listeners.get(type).filter(f => f !== fn));
    },
    dispatchEvent(evt) {
      const e = evt && typeof evt === 'object' ? evt : { type: String(evt) };
      if (!e.target) e.target = el;
      if (!e.currentTarget) e.currentTarget = el;
      if (!e.preventDefault) e.preventDefault = () => {};
      if (!e.stopPropagation) e.stopPropagation = () => {};
      (listeners.get(e.type) || []).forEach(fn => fn(e));
    },
    appendChild(child) {
      child.parentNode = el;
      children.push(child);
      return child;
    },
    removeChild(child) {
      const idx = children.indexOf(child);
      if (idx >= 0) children.splice(idx, 1);
      child.parentNode = null;
      return child;
    },
    replaceChildren(...nodes) {
      children.forEach(c => { c.parentNode = null; });
      children.length = 0;
      nodes.forEach(n => {
        if (n && typeof n === 'object') el.appendChild(n);
      });
    },
    remove() {
      if (el.parentNode) el.parentNode.removeChild(el);
    },
    closest() { return null; },
    matches() { return false; },
    focus() {},
    blur() {},
    click() { el.dispatchEvent({ type: 'click' }); },
    querySelector(sel) {
      if (sel && sel.startsWith('#')) {
        const targetId = sel.slice(1);
        return children.find(c => c.id === targetId) || null;
      }
      if (sel && sel.startsWith('.')) {
        const cls = sel.slice(1);
        return children.find(c => c.classList.contains(cls)) || null;
      }
      return null;
    },
    querySelectorAll() { return []; },
  };
  return el;
}

function flushMicrotasks(rounds = 8) {
  let p = Promise.resolve();
  for (let i = 0; i < rounds; i += 1) {
    p = p.then(() => new Promise(resolve => setImmediate(resolve)));
  }
  return p;
}

function createApiSettingsHarness({ fetchImpl } = {}) {
  const elements = new Map();
  const getOrCreate = (id, tag = 'div') => {
    if (!elements.has(id)) {
      const guessedTag = id.endsWith('Select') || id === 'cliProfileInput' || id === 'protocolInput' || id === 'videoProtocolInput'
        ? 'select'
        : (id.endsWith('Btn') ? 'button' : (id.endsWith('Input') ? 'input' : tag));
      elements.set(id, makeFakeElement(guessedTag, id));
    }
    return elements.get(id);
  };

  const apiSettingsPage = makeFakeElement('div', 'apiSettingsPage');
  apiSettingsPage.classList.add('api-settings-page');
  elements.set('apiSettingsPage', apiSettingsPage);

  // 预注册核心元素
  [
    'providerList', 'cliProviderList', 'specialProviderList',
    'libtvSpecialPanel', 'klingSpecialPanel', 'liblibSpecialPanel',
    'editorTitle', 'editorSub', 'basicBlockTitle', 'basicBlockDesc',
    'status', 'nameInput', 'idInput', 'baseInput', 'keyInput',
    'protocolInput', 'videoProtocolInput', 'cliProfileInput', 'cliProfileHint',
    'imageRequestModeInput', 'imageEditRouteInput', 'advancedProtocolSection',
    'advancedConfigBadge', 'imageGenEndpointInput', 'imageEditEndpointInput',
    'providerPresetOverlay', 'providerPresetGrid', 'saveBtn', 'probeBtn',
    'testUrlBtn', 'probeAsyncBtn', 'enabledInput', 'clearKeyBtn',
    'modelList', 'modelTabs', 'addProviderBtn', 'deleteProviderBtn',
  ].forEach(id => getOrCreate(id));

  const storageMap = new Map();
  const docListeners = new Map();
  const doc = {
    readyState: 'complete',
    body: makeFakeElement('body', 'body'),
    documentElement: makeFakeElement('html', 'html'),
    activeElement: null,
    getElementById: id => getOrCreate(id),
    createElement: tag => makeFakeElement(tag),
    querySelector: sel => {
      if (sel === '.api-settings-page') return apiSettingsPage;
      if (sel && sel.startsWith('#')) return getOrCreate(sel.slice(1));
      return null;
    },
    querySelectorAll: () => [],
    addEventListener: (type, fn) => {
      if (!docListeners.has(type)) docListeners.set(type, []);
      docListeners.get(type).push(fn);
    },
    removeEventListener: () => {},
  };

  const timers = new Set();
  const sandbox = {
    console,
    URL,
    URLSearchParams,
    setTimeout: (fn, ms) => {
      const id = setTimeout(fn, ms);
      timers.add(id);
      return id;
    },
    clearTimeout: id => {
      timers.delete(id);
      clearTimeout(id);
    },
    setInterval: () => 0,
    clearInterval: () => {},
    Promise,
    Date,
    Math,
    JSON,
    Map,
    Set,
    Array,
    Object,
    String,
    Number,
    Boolean,
    RegExp,
    Error,
    TypeError,
    encodeURIComponent,
    decodeURIComponent,
    AbortController: globalThis.AbortController,
    CustomEvent: class CustomEvent {
      constructor(type, init = {}) {
        this.type = type;
        this.detail = init.detail;
      }
    },
    document: doc,
    localStorage: {
      getItem: k => (storageMap.has(k) ? storageMap.get(k) : null),
      setItem: (k, v) => storageMap.set(k, String(v)),
      removeItem: k => storageMap.delete(k),
    },
    location: {
      origin: 'http://127.0.0.1:2077',
      href: 'http://127.0.0.1:2077/static/embeds/api-settings.html',
      search: '',
      pathname: '/static/embeds/api-settings.html',
    },
    history: { replaceState: () => {} },
    fetch: fetchImpl || (async () => ({ ok: true, status: 200, json: async () => ({}), text: async () => '{}' })),
    alert: () => {},
    confirm: () => true,
    getComputedStyle: () => new Proxy({}, { get: (_t, k) => (k === 'getPropertyValue' ? () => '' : '') }),
    addEventListener: () => {},
    removeEventListener: () => {},
    parent: { postMessage: () => {} },
    top: null,
  };
  sandbox.window = sandbox;
  sandbox.self = sandbox;

  const context = vm.createContext(sandbox);
  const apiHtml = readText('web/embeds/api-settings.html');
  const apiScriptPaths = [
    ...apiHtml.matchAll(/<script\s+src="\/static\/(js\/modules\/api-settings(?:\/[^"?]+)?\.js)(?:\?[^"]*)?"><\/script>/g),
  ].map(m => `web/${m[1]}`);
  for (const rel of apiScriptPaths) {
    vm.runInContext(readText(rel), context, { filename: rel });
  }

  return {
    context,
    elements,
    apiSettingsPage,
    cleanup: () => {
      for (const id of timers) clearTimeout(id);
      timers.clear();
    },
  };
}

function createProductionHarness({ search = '?project_id=proj-828&pipeline_id=pipe-828&stage=S5', fetchImpl, confirmImpl } = {}) {
  const elements = new Map();
  const reg = (tag, id, init = {}) => {
    const el = makeFakeElement(tag, id);
    Object.assign(el, init);
    elements.set(id, el);
    return el;
  };

  [
    ['div', 'productionWorkspace'],
    ['main', 'productionMain'],
    ['section', 'productionL0OverviewSection'],
    ['section', 'productionStagePracticalSection'],
    ['section', 'productionS5S6Workspace'],
    ['div', 'productionS5S6EmptyBanner'],
    ['div', 'sceneCatalogDeck'],
    ['div', 'productionStageRail'],
    ['div', 'productionS5S6TaskSlot'],
    ['div', 's5AnimaticPanel'],
    ['span', 's5AnimaticStatus'],
    ['div', 's5AnimaticMeta'],
    ['select', 'animaticFallbackPolicySelect', { value: 'degrade_silent' }],
    ['button', 'btnGenerateAnimatic'],
    ['div', 's5GeneratePanel'],
    ['select', 's5VideoModelSelect'],
    ['div', 's5VideoModelEmptyHint'],
    ['input', 's5DurationInput', { value: '5' }],
    ['select', 's5AspectRatioSelect', { value: '16:9' }],
    ['div', 's5CanvasBindHint'],
    ['button', 'btnSubmitSingleShotGen'],
    ['button', 'btnSubmitI2vTask'],
    ['div', 's5TaskStatusReadout'],
    ['div', 's5VideoTasksList'],
    ['div', 's6MasterExportPanel'],
    ['span', 's6ExportStatusBadge'],
    ['input', 's6ExportHwAccel', { checked: true }],
    ['button', 'btnExportMasterMp4'],
    ['div', 's6ExportErrorBox'],
    ['div', 's6ExportResultBox'],
    ['div', 's6ExportOutputPath'],
    ['div', 's6ExportOutputMeta'],
    ['a', 's6ExportDownloadLink'],
    ['a', 's6ExportAssetLink'],
    ['section', 'stageS4ShotsPanel'],
    ['div', 'stageS4ShotsList'],
    ['span', 'stageS4ShotCount'],
    ['button', 'stageS4ShotsToggleBtn'],
    ['section', 'stageS3AssetsPanel'],
    ['div', 'stageS3AssetsList'],
    ['span', 'stageS3AssetCount'],
    ['textarea', 'shotPromptInput', { value: '赛博雨夜推镜' }],
    ['input', 'shotNegativeInput', { value: '' }],
    ['div', 'shotTrackList'],
    ['span', 'timelinePlaybackStatus'],
    ['div', 'productionReviewPanel'],
    ['textarea', 'stageContentEditor'],
    ['input', 'stageEditSummary'],
    ['span', 'stageSaveStatus'],
    ['div', 'currentProjectDisplayTitle'],
    ['div', 'episodesGrid'],
    ['img', 'mainMonitorImage'],
    ['h3', 'currentShotTitle'],
  ].forEach(([tag, id, init]) => reg(tag, id, init));

  const storageMap = new Map();
  let replacedUrl = `http://127.0.0.1:2077/static/pages/production.html${search}`;
  const doc = {
    readyState: 'complete',
    body: makeFakeElement('body', 'body'),
    documentElement: makeFakeElement('html', 'html'),
    activeElement: null,
    getElementById: id => elements.get(id) || null,
    createElement: tag => makeFakeElement(tag),
    querySelector: () => null,
    querySelectorAll: () => [],
    addEventListener: () => {},
    removeEventListener: () => {},
  };

  const timers = new Set();
  const sandbox = {
    console,
    URL,
    URLSearchParams,
    setTimeout: (fn, ms) => {
      const id = setTimeout(fn, ms);
      timers.add(id);
      return id;
    },
    clearTimeout: id => {
      timers.delete(id);
      clearTimeout(id);
    },
    Promise,
    Date,
    Math,
    JSON,
    Map,
    Set,
    Array,
    Object,
    String,
    Number,
    Boolean,
    AbortController: globalThis.AbortController,
    document: doc,
    localStorage: {
      getItem: k => (storageMap.has(k) ? storageMap.get(k) : null),
      setItem: (k, v) => storageMap.set(k, String(v)),
      removeItem: k => storageMap.delete(k),
    },
    location: {
      origin: 'http://127.0.0.1:2077',
      href: replacedUrl,
      search,
      assign: () => {},
    },
    history: {
      replaceState: (_s, _t, u) => { replacedUrl = String(u); },
    },
    fetch: fetchImpl || (async () => ({ ok: true, status: 200, json: async () => ({}), text: async () => '{}' })),
    alert: () => {},
    addEventListener: () => {},
    removeEventListener: () => {},
    WorkbenchChatConfirm: confirmImpl || {
      confirmSend: async () => true,
      syncRecoveryControls: () => false,
    },
  };
  sandbox.window = sandbox;

  const context = vm.createContext(sandbox);
  vm.runInContext(readText('web/js/modules/episode-pipeline.js'), context, { filename: 'episode-pipeline.js' });
  vm.runInContext(readText('web/js/controllers/production-controller.js'), context, { filename: 'production-controller.js' });
  return {
    api: sandbox.WorkbenchProduction,
    elements,
    cleanup: () => {
      for (const id of timers) clearTimeout(id);
      timers.clear();
    },
  };
}

describe('QIN-828 真实前端模块运行时测试（api-settings.js + production-controller.js）', () => {
  test('T1: api-settings.js 真实加载并执行 LibTV 选型显隐、档案下拉与 normalizeLibtvModelsToProbePayload', async () => {
    const fetchLog = [];
    const harness = createApiSettingsHarness({
      fetchImpl: async url => {
        fetchLog.push(String(url));
        if (String(url).includes('/api/cli/libtv/profiles')) {
          return {
            ok: true,
            status: 200,
            json: async () => ({
              profiles: [
                { profile_id: 'default', label: '默认账户', logged_in: true },
                { profile_id: 'studio_a', label: '工作室A', logged_in: true },
              ],
            }),
            text: async () => '{}',
          };
        }
        return { ok: true, status: 200, json: async () => ({ providers: [], revision: 1 }), text: async () => '{}' };
      },
    });
    try {
      const { context, elements } = harness;
      // 直接在真实加载的 api-settings.js 上下文中写入 LibTV provider 并调用 renderEditor
      vm.runInContext(`
        providers = [{
          id: 'libtv-main',
          provider_id: 'libtv-main',
          name: 'LibTV 主账户',
          base_url: '',
          protocol: 'libtv',
          video_protocol: 'libtv_cli',
          cli_profile_id: 'studio_a',
          video_models: ['wan2.6-t2v'],
          enabled: true
        }];
        providerRevision = 3;
        selectedId = 'libtv-main';
        renderEditor();
      `, context);
      await flushMicrotasks();

      assert.equal(context.document.body.classList.contains('show-libtv'), true, '选中 LibTV Provider 时必须挂载 body.show-libtv');
      assert.equal(elements.get('libtvCliProfileField').hidden, false, '选中 LibTV Provider 时档案选择器块必须显示');
      const profileSelect = elements.get('cliProfileInput');
      assert.equal(profileSelect.disabled, false, 'governor 200 响应下 #cliProfileInput 应可编辑');
      assert.equal(profileSelect.value, 'studio_a', '#cliProfileInput 应回显当前绑定的 studio_a');
      assert.ok(fetchLog.some(u => u.includes('/api/cli/libtv/profiles')), '选中 LibTV 时应自动请求档案列表');

      // 在真实加载的模块内直接调用 normalizeLibtvModelsToProbePayload（禁止 new Function 切片）
      const normalized = JSON.parse(vm.runInContext(`
        JSON.stringify(normalizeLibtvModelsToProbePayload([
          { key: 'wan2.6-t2v', name: 'Wan 2.6 文生视频' },
          { key: 'bad key with space', name: 'Bad Space' },
          { key: 'bad\\nkey', name: 'Bad Control' },
          { key: 'wan2.6-t2v', name: 'Duplicate' },
          { key: 'kling-v2', name: '' }
        ]));
      `, context));
      assert.equal(normalized.ok, true);
      assert.deepEqual(normalized.all, ['wan2.6-t2v', 'kling-v2']);
      assert.deepEqual(normalized.video_models, ['wan2.6-t2v', 'kling-v2']);
      assert.deepEqual(normalized.model_names, {
        'wan2.6-t2v': 'Wan 2.6 文生视频',
        'kling-v2': 'kling-v2',
      });
    } finally {
      harness.cleanup();
    }
  });

  test('T2: S2 回归 — 403 只读降级后切换/非 403 错误必须重置 libtvProfileForbidden，绝不泄漏禁用态', async () => {
    let profileMode = '403';
    const harness = createApiSettingsHarness({
      fetchImpl: async url => {
        if (String(url).includes('/api/cli/libtv/profiles')) {
          if (profileMode === '403') {
            return { ok: false, status: 403, json: async () => ({ detail: { message: 'forbidden' } }), text: async () => '{"detail":{"message":"forbidden"}}' };
          }
          if (profileMode === '500') {
            return { ok: false, status: 500, json: async () => ({ detail: { message: 'server error' } }), text: async () => '{"detail":{"message":"server error"}}' };
          }
          return {
            ok: true,
            status: 200,
            json: async () => ({ profiles: [{ profile_id: 'default', label: '默认' }, { profile_id: 'studio_b', label: 'B号' }] }),
            text: async () => '{}',
          };
        }
        return { ok: true, status: 200, json: async () => ({ providers: [], revision: 1 }), text: async () => '{}' };
      },
    });
    try {
      const { context, elements } = harness;
      vm.runInContext(`
        providers = [
          { id: 'libtv-1', provider_id: 'libtv-1', name: 'L1', base_url: '', protocol: 'libtv', video_protocol: 'libtv_cli', cli_profile_id: 'default', video_models: [] },
          { id: 'libtv-2', provider_id: 'libtv-2', name: 'L2', base_url: '', protocol: 'libtv', video_protocol: 'libtv_cli', cli_profile_id: 'studio_b', video_models: [] }
        ];
        selectedId = 'libtv-1';
      `, context);

      // 1. 403 → disabled = true & libtvProfileForbidden = true
      await vm.runInContext('loadLibtvProfileOptionsForProvider(providers[0])', context);
      assert.equal(elements.get('cliProfileInput').disabled, true, '403 必须将 #cliProfileInput 降级为只读禁用');
      assert.equal(vm.runInContext('libtvProfileForbidden', context), true);

      // 2. 切到另一 provider 且遇非 403 错误（500）→ 必须重置 libtvProfileForbidden = false 且不卡死禁用态
      profileMode = '500';
      vm.runInContext(`selectedId = 'libtv-2';`, context);
      await vm.runInContext('loadLibtvProfileOptionsForProvider(providers[1])', context);
      assert.equal(vm.runInContext('libtvProfileForbidden', context), false, '非 403 错误必须重置 libtvProfileForbidden');
      assert.equal(elements.get('cliProfileInput').disabled, false, '非 403 错误后不得残留 403 禁用态');
    } finally {
      harness.cleanup();
    }
  });

  test('T3: 乱序响应丢弃 — 旧 generation 档案列表晚到达时绝不覆盖新选中项', async () => {
    const resolvers = [];
    const harness = createApiSettingsHarness({
      fetchImpl: url => {
        if (String(url).includes('/api/cli/libtv/profiles')) {
          return new Promise(resolve => {
            resolvers.push(resolve);
          });
        }
        return Promise.resolve({ ok: true, status: 200, json: async () => ({ providers: [], revision: 1 }), text: async () => '{}' });
      },
    });
    try {
      const { context, elements } = harness;
      vm.runInContext(`
        providers = [
          { id: 'libtv-a', provider_id: 'libtv-a', name: 'A', base_url: '', protocol: 'libtv', video_protocol: 'libtv_cli', cli_profile_id: 'stale_p', video_models: [] },
          { id: 'libtv-b', provider_id: 'libtv-b', name: 'B', base_url: '', protocol: 'libtv', video_protocol: 'libtv_cli', cli_profile_id: 'fresh_p', video_models: [] }
        ];
        selectedId = 'libtv-a';
      `, context);

      const p1 = vm.runInContext('loadLibtvProfileOptionsForProvider(providers[0])', context);
      vm.runInContext(`selectedId = 'libtv-b';`, context);
      const p2 = vm.runInContext('loadLibtvProfileOptionsForProvider(providers[1])', context);

      assert.equal(resolvers.length, 2, '应发出 2 次档案列表请求');
      // 先让新请求（第 2 次）返回
      resolvers[1]({
        ok: true,
        status: 200,
        json: async () => ({ profiles: [{ profile_id: 'fresh_p', label: '新号' }] }),
        text: async () => '{}',
      });
      await p2;
      assert.equal(elements.get('cliProfileInput').value, 'fresh_p');

      // 再让旧请求（第 1 次）晚到返回
      resolvers[0]({
        ok: true,
        status: 200,
        json: async () => ({ profiles: [{ profile_id: 'stale_p', label: '旧号' }] }),
        text: async () => '{}',
      });
      await p1;
      assert.equal(elements.get('cliProfileInput').value, 'fresh_p', '乱序晚到的旧响应必须被丢弃，不得覆盖 fresh_p');
    } finally {
      harness.cleanup();
    }
  });

  test('T4: saveProviders() 真实序列化提交，保留 libtv cli_profile_id 绝不覆写为 default', async () => {
    let capturedPutBody = null;
    const harness = createApiSettingsHarness({
      fetchImpl: async (url, init = {}) => {
        if (String(url).includes('/api/providers') && String(init.method || 'GET').toUpperCase() === 'PUT') {
          capturedPutBody = JSON.parse(init.body);
          return {
            ok: true,
            status: 200,
            json: async () => ({ providers: capturedPutBody, revision: 6 }),
            text: async () => JSON.stringify({ providers: capturedPutBody, revision: 6 }),
          };
        }
        return { ok: true, status: 200, json: async () => ({ providers: [], revision: 5 }), text: async () => '{}' };
      },
    });
    try {
      const { context } = harness;
      vm.runInContext(`
        providers = [{
          id: 'libtv-save',
          provider_id: 'libtv-save',
          name: 'LibTV 工作室',
          base_url: '',
          protocol: 'libtv',
          video_protocol: 'libtv_cli',
          cli_profile_id: 'studio_vip',
          video_models: ['wan2.6-t2v'],
          enabled: true
        }];
        providerRevision = 5;
        selectedId = 'libtv-save';
      `, context);

      await vm.runInContext('saveProviders()', context);
      assert.ok(Array.isArray(capturedPutBody), 'saveProviders 必须向 PUT /api/providers 提交数组');
      const savedLibtv = capturedPutBody.find(p => p.id === 'libtv-save');
      assert.ok(savedLibtv, '提交体中必须包含 libtv-save');
      assert.equal(savedLibtv.protocol, 'libtv');
      assert.equal(savedLibtv.video_protocol, 'libtv_cli');
      assert.equal(savedLibtv.cli_profile_id, 'studio_vip', 'saveProviders 必须保留 studio_vip，绝不覆写为 default');
    } finally {
      harness.cleanup();
    }
  });

  test('T5: AC7 production-controller.js 真实加载并跑通 libtv_cli 选型、提交、排队/生成中轮询、终态渲染与刷新恢复', async () => {
    const submittedPayloads = [];
    let taskListResponse = [];
    let pollStep = 0;
    const makeFetch = () => async (url, init = {}) => {
      const u = String(url);
      const method = String(init.method || 'GET').toUpperCase();
      if (u.startsWith('/api/projects/')) {
        return { ok: true, status: 200, json: async () => ({ project: { project_id: 'proj-828', name: '测试项目' } }), text: async () => '{}' };
      }
      if (u.startsWith('/api/episode-pipelines?')) {
        return {
          ok: true,
          status: 200,
          json: async () => ({
            pipelines: [{
              pipeline_id: 'pipe-828',
              project_id: 'proj-828',
              episode_id: 'ep-01',
              episode_code: 'EP01',
              title: '第1集',
              shots: [{ id: 'SC01_SH001', shot_id: 'SC01_SH001', name: '镜1', prompt: '赛博雨夜推镜', canvas_id: 'cv-828', entity_id: 'ent-828', duration: 5 }],
            }],
          }),
          text: async () => '{}',
        };
      }
      if (u.includes('/api/providers')) {
        return {
          ok: true,
          status: 200,
          json: async () => ({
            providers: [
              {
                id: 'libtv-main',
                provider_id: 'libtv-main',
                name: 'LibTV CLI',
                protocol: 'libtv',
                video_protocol: 'libtv_cli',
                cli_profile_id: 'studio_a',
                video_models: ['wan2.6-t2v'],
                enabled: true,
              },
            ],
            revision: 2,
          }),
          text: async () => '{}',
        };
      }
      if (u === '/api/video-tasks' && method === 'POST') {
        const body = JSON.parse(init.body);
        submittedPayloads.push(body);
        const created = {
          job_id: 'job-libtv-ui-1',
          status: 'queued',
          provider_id: body.provider_id,
          model: body.model,
          prompt: body.prompt,
          production_context: body.production_context,
        };
        taskListResponse = [created];
        return { ok: true, status: 202, json: async () => created, text: async () => JSON.stringify(created) };
      }
      if (u.startsWith('/api/video-tasks/job-libtv-ui-1') && method === 'GET') {
        pollStep += 1;
        if (pollStep === 1) {
          const running = {
            job_id: 'job-libtv-ui-1',
            status: 'running',
            provider_id: 'libtv-main',
            model: 'wan2.6-t2v',
            production_context: { project_id: 'proj-828', canvas_id: 'cv-828', entity_id: 'ent-828' },
          };
          taskListResponse = [running];
          return { ok: true, status: 200, json: async () => running, text: async () => JSON.stringify(running) };
        }
        const done = {
          job_id: 'job-libtv-ui-1',
          status: 'succeeded',
          provider_id: 'libtv-main',
          model: 'wan2.6-t2v',
          content_url: '/api/video-tasks/job-libtv-ui-1/artifact',
          production_context: { project_id: 'proj-828', canvas_id: 'cv-828', entity_id: 'ent-828' },
        };
        taskListResponse = [done];
        return { ok: true, status: 200, json: async () => done, text: async () => JSON.stringify(done) };
      }
      if (u.includes('/api/video-tasks') && method === 'GET') {
        return {
          ok: true,
          status: 200,
          json: async () => ({ jobs: taskListResponse }),
          text: async () => JSON.stringify({ jobs: taskListResponse }),
        };
      }
      return { ok: true, status: 200, json: async () => ({}), text: async () => '{}' };
    };

    const extractTaskRow = (html, jobId) => {
      const marker = `data-video-task-id="${jobId}"`;
      const idx = html.indexOf(marker);
      assert.ok(idx >= 0, `任务列表缺少 ${marker}`);
      const nextIdx = html.indexOf('data-video-task-id="', idx + marker.length);
      return nextIdx >= 0 ? html.slice(idx, nextIdx) : html.slice(idx);
    };

    const h1 = createProductionHarness({ fetchImpl: makeFetch() });
    try {
      assert.ok(h1.api, 'production-controller.js 必须暴露 WorkbenchProduction');
      await h1.api.initRouting('proj-828', false);
      await flushMicrotasks();

      const sel = h1.elements.get('s5VideoModelSelect');
      const optMatch = String(sel.innerHTML).match(/value="([^"]*libtv-main[^"]*wan2\.6-t2v[^"]*)"/);
      const libtvValue = (
        sel.options.find(o => String(o.value).includes('libtv-main') && String(o.value).includes('wan2.6-t2v'))?.value
        || (optMatch && optMatch[1])
        || (String(sel.value).includes('libtv-main') ? String(sel.value) : '')
      );
      assert.ok(libtvValue, 'AC7: S5 视频模型下拉必须识别并展示 libtv_cli Provider 模型');
      sel.value = libtvValue;
      h1.elements.get('shotPromptInput').value = '赛博雨夜推镜';
      h1.elements.get('s5DurationInput').value = '5';
      h1.elements.get('s5AspectRatioSelect').value = '16:9';

      // 1. 真实调用 submitI2vVideoTask 触发 POST /api/video-tasks 并断言请求体与 queued 展示
      const submitted = await h1.api.submitI2vVideoTask({
        pollIntervalMs: 25,
        production_context: { project_id: 'proj-828', canvas_id: 'cv-828', entity_id: 'ent-828' },
      });
      assert.ok(submitted && submitted.job_id === 'job-libtv-ui-1', 'submitI2vVideoTask 必须返回已创建的任务');
      assert.equal(submittedPayloads.length, 1, '必须真实发出 1 次 POST /api/video-tasks');
      assert.equal(submittedPayloads[0].provider_id, 'libtv-main');
      assert.equal(submittedPayloads[0].model, 'wan2.6-t2v');
      assert.equal(submittedPayloads[0].prompt, '赛博雨夜推镜');
      assert.equal(submittedPayloads[0].duration, 5);
      assert.equal(submittedPayloads[0].aspect_ratio, '16:9');
      assert.deepEqual(submittedPayloads[0].production_context, {
        project_id: 'proj-828',
        canvas_id: 'cv-828',
        entity_id: 'ent-828',
      });

      const readout = h1.elements.get('s5TaskStatusReadout');
      const tasksList = h1.elements.get('s5VideoTasksList');
      assert.match(readout.textContent, /job-libtv-ui-1.*queued/, '入队后状态栏必须显示 queued');
      const queuedRow = extractTaskRow(tasksList.innerHTML, 'job-libtv-ui-1');
      assert.match(queuedRow, /text-amber-300[^>]*>queued</, 'queued 任务必须展示 amber 徽标与可见 queued 文本');

      // 2. 等待第一次真实轮询：queued → running
      await new Promise(resolve => setTimeout(resolve, 35));
      await flushMicrotasks();
      assert.ok(pollStep >= 1, '必须触发真实 pollVideoTaskStatus 轮询');
      if (pollStep === 1) {
        assert.match(readout.textContent, /job-libtv-ui-1.*running/, '生成中轮询后状态栏必须显示 running');
        const runningRow = extractTaskRow(tasksList.innerHTML, 'job-libtv-ui-1');
        assert.match(runningRow, /text-amber-300[^>]*>running</, 'running 任务必须展示可见 running 徽标');
      }

      // 3. 等待第二次真实轮询：running → succeeded（含成功徽标与「查看视频」播放链接）
      const waitStart = Date.now();
      while (pollStep < 2 && Date.now() - waitStart < 500) {
        await new Promise(resolve => setTimeout(resolve, 20));
        await flushMicrotasks();
      }
      await flushMicrotasks();
      assert.ok(pollStep >= 2, '轮询必须推进至终态 succeeded');
      assert.match(readout.textContent, /job-libtv-ui-1.*succeeded/, '终态后状态栏必须显示 succeeded');
      const doneRow = extractTaskRow(tasksList.innerHTML, 'job-libtv-ui-1');
      assert.match(doneRow, /text-emerald-300[^>]*>succeeded</, 'succeeded 任务必须展示 emerald 徽标与可见 succeeded 文本');
      assert.ok(
        doneRow.includes('href="/api/video-tasks/job-libtv-ui-1/artifact"')
          && doneRow.includes('data-video-task-link="job-libtv-ui-1"')
          && doneRow.includes('>查看视频<'),
        'succeeded 任务必须渲染可点击的「查看视频」播放链接'
      );

      // 4. 模拟刷新后恢复：全新沙箱实例读取已有 succeeded / interrupted / failed / canceled 四类终态任务
      taskListResponse = [
        { job_id: 'job-s1', status: 'succeeded', provider_id: 'libtv-main', model: 'wan2.6-t2v', content_url: '/api/video-tasks/job-s1/artifact', production_context: { project_id: 'proj-828' } },
        { job_id: 'job-i1', status: 'interrupted', result_unknown: true, provider_id: 'libtv-main', model: 'wan2.6-t2v', error: { code: 'VIDEO_CREATE_RESULT_UNKNOWN', message: '状态未知' }, production_context: { project_id: 'proj-828' } },
        { job_id: 'job-f1', status: 'failed', provider_id: 'libtv-main', model: 'wan2.6-t2v', error: { code: 'VIDEO_PROVIDER_FAILED', message: '生成失败' }, production_context: { project_id: 'proj-828' } },
        { job_id: 'job-c1', status: 'canceled', provider_id: 'libtv-main', model: 'wan2.6-t2v', production_context: { project_id: 'proj-828' } },
      ];
    } finally {
      h1.api?.stopS5TaskPolling?.();
      h1.cleanup();
    }

    const h2 = createProductionHarness({ fetchImpl: makeFetch() });
    try {
      await h2.api.initRouting('proj-828', false);
      await flushMicrotasks();
      const listHtml = h2.elements.get('s5VideoTasksList').innerHTML;

      const sRow = extractTaskRow(listHtml, 'job-s1');
      assert.match(sRow, /text-emerald-300[^>]*>succeeded</, '刷新恢复 succeeded 必须展示 emerald 徽标与 succeeded 文本');
      assert.ok(
        sRow.includes('href="/api/video-tasks/job-s1/artifact"')
          && sRow.includes('data-video-task-link="job-s1"')
          && sRow.includes('>查看视频<'),
        '刷新恢复 succeeded 必须保留「查看视频」链接'
      );

      const iRow = extractTaskRow(listHtml, 'job-i1');
      assert.match(iRow, /text-amber-300[^>]*>interrupted</, '刷新恢复 interrupted 必须展示 amber 徽标与 interrupted 文本');

      const fRow = extractTaskRow(listHtml, 'job-f1');
      assert.match(fRow, /text-rose-300[^>]*>failed</, '刷新恢复 failed 必须展示 rose 徽标与 failed 文本');

      const cRow = extractTaskRow(listHtml, 'job-c1');
      assert.match(cRow, /text-amber-300[^>]*>canceled</, '刷新恢复 canceled 必须展示 amber 徽标与 canceled 文本');
    } finally {
      h2.api?.stopS5TaskPolling?.();
      h2.cleanup();
    }
  });

  test('T6: HTML/CSS 静态契约补位 — gw-native-select 规范、.show-libtv 零裸 hex 与资源缓存版本', () => {
    const apiHtml = readText('web/embeds/api-settings.html');
    const apiCss = readText('web/css/pages/api-settings.css');
    assert.match(apiHtml, /<option value="libtv_cli">LibTV CLI<\/option>/);
    assert.match(
      apiHtml,
      /<select\s+id="cliProfileInput"[^>]*class="[^"]*\bgw-native-select-input\b[^"]*"[^>]*data-gw-select="true"/
    );
    assert.match(apiHtml, /api-settings\.css\?v=20261229-qin828/);
    assert.match(apiHtml, /api-settings\.js\?v=20261229-qin828/);
    const libtvBlockMatch = apiCss.match(/\/\* LibTV CLI[\s\S]*?\.api-settings-page\.show-libtv \.libtv-cli-profile-field[^}]*\}/);
    assert.ok(libtvBlockMatch, '应存在独立的 .show-libtv CSS 区块');
    assert.doesNotMatch(libtvBlockMatch[0], /#[0-9a-fA-F]{3,8}\b/, '.show-libtv 区块不得包含硬编码 hex');
  });
});
