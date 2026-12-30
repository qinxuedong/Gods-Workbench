/**
 * API 设置域模块化拆分回归与运行态行为测试：
 * - 验证 web/embeds/api-settings.html 声明的经典脚本链按顺序真实加载全部子模块与薄入口；
 * - 验证 window.onload 触发 refreshIcons()、服务商渲染、模型选择器与 pagehide 轮询停机契约；
 * - 验证全部新旧 JS 文件 <= 600 行、零工单日记注释且与 HTML 1:1 对应。
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import { fileURLToPath } from 'node:url';
import test from 'node:test';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const HTML_PATH = path.join(ROOT, 'web/embeds/api-settings.html');
const SUBDIR = path.join(ROOT, 'web/js/modules/api-settings');
const ENTRY_PATH = path.join(ROOT, 'web/js/modules/api-settings.js');

function readRepo(rel) {
  return fs.readFileSync(path.join(ROOT, rel), 'utf8');
}

function getOrderedApiSettingsScripts() {
  const html = fs.readFileSync(HTML_PATH, 'utf8');
  return [
    ...html.matchAll(
      /<script\s+src="\/static\/(js\/modules\/api-settings(?:\/[^"?]+)?\.js)(?:\?[^"]*)?"><\/script>/g,
    ),
  ].map(m => `web/${m[1]}`);
}

function createFakeElement(id = '') {
  const classes = new Set();
  const listeners = new Map();
  return {
    id,
    value: '',
    textContent: '',
    innerHTML: '',
    checked: false,
    disabled: false,
    hidden: false,
    style: {},
    dataset: {},
    options: [],
    classList: {
      add: (...c) => c.forEach(x => x && classes.add(x)),
      remove: (...c) => c.forEach(x => classes.delete(x)),
      toggle: (x, force) => (force === undefined ? (classes.has(x) ? classes.delete(x) : classes.add(x)) : (force ? classes.add(x) : classes.delete(x))),
      contains: x => classes.has(x),
    },
    setAttribute(k, v) { this[k] = String(v); },
    getAttribute(k) { return this[k] ?? null; },
    removeAttribute(k) { delete this[k]; },
    addEventListener(type, fn) {
      if (!listeners.has(type)) listeners.set(type, []);
      listeners.get(type).push(fn);
    },
    removeEventListener(type, fn) {
      const arr = listeners.get(type) || [];
      const idx = arr.indexOf(fn);
      if (idx >= 0) arr.splice(idx, 1);
    },
    dispatchEvent(ev) {
      for (const fn of listeners.get(ev.type) || []) fn(ev);
      return true;
    },
    querySelector: () => null,
    querySelectorAll: () => [],
    closest: () => null,
    focus: () => {},
    appendChild: () => {},
    replaceChildren: () => {},
  };
}

function createRuntimeContext() {
  const html = fs.readFileSync(HTML_PATH, 'utf8');
  const byId = new Map();
  for (const m of html.matchAll(/\bid="([^"]+)"/g)) {
    if (!byId.has(m[1])) byId.set(m[1], createFakeElement(m[1]));
  }
  const pageRoot = createFakeElement('apiSettingsPage');
  pageRoot.classList.add('api-settings-page');

  const windowListeners = new Map();
  const docListeners = new Map();
  let createIconsCalls = 0;
  const fetchCalls = [];
  const clearedTimers = [];

  const documentMock = {
    documentElement: createFakeElement('html'),
    body: createFakeElement('body'),
    visibilityState: 'visible',
    getElementById: id => byId.get(id) || null,
    querySelector: sel => (sel === '.api-settings-page' ? pageRoot : null),
    querySelectorAll: sel => (sel === '.api-settings-page' ? [pageRoot] : []),
    createElement: tag => createFakeElement(tag),
    addEventListener: (type, fn) => {
      if (!docListeners.has(type)) docListeners.set(type, []);
      docListeners.get(type).push(fn);
    },
    removeEventListener: () => {},
  };

  const sandbox = {
    console,
    document: documentMock,
    location: { href: 'http://127.0.0.1:2077/static/embeds/api-settings.html', search: '', hash: '', origin: 'http://127.0.0.1:2077' },
    localStorage: { getItem: () => null, setItem: () => {}, removeItem: () => {} },
    URL,
    URLSearchParams,
    AbortController,
    Set,
    Map,
    Promise,
    JSON,
    Math,
    Date,
    Object,
    Array,
    RegExp,
    Number,
    String,
    Boolean,
    encodeURIComponent,
    decodeURIComponent,
    parseInt,
    parseFloat,
    isNaN,
    isFinite,
    setTimeout: (fn, ms) => ({ fn, ms, id: Math.random() }),
    clearTimeout: t => { if (t) clearedTimers.push(t); },
    setInterval: (fn, ms) => ({ fn, ms, id: Math.random() }),
    clearInterval: t => { if (t) clearedTimers.push(t); },
    lucide: { createIcons: () => { createIconsCalls += 1; } },
    FloatingDismissal: { register: () => () => {}, closeSurface: () => {} },
    StudioI18n: { t: k => k, apply: () => {} },
    confirm: () => true,
    fetch: async (url, opts) => {
      fetchCalls.push({ url: String(url), opts: opts || {} });
      return {
        ok: true,
        status: 200,
        headers: { get: () => 'application/json' },
        json: async () => ({ providers: [], active: '', status: 'ok', profiles: [] }),
        text: async () => JSON.stringify({ providers: [], active: '', status: 'ok', profiles: [] }),
      };
    },
    addEventListener: (type, fn) => {
      if (!windowListeners.has(type)) windowListeners.set(type, []);
      windowListeners.get(type).push(fn);
    },
    removeEventListener: () => {},
    postMessage: () => {},
  };
  sandbox.window = sandbox;
  sandbox.self = sandbox;
  sandbox.parent = sandbox;
  sandbox.top = sandbox;
  sandbox.globalThis = sandbox;

  const ctx = vm.createContext(sandbox);
  const scripts = getOrderedApiSettingsScripts();
  for (const rel of scripts) {
    vm.runInContext(readRepo(rel), ctx, { filename: rel });
  }

  return {
    ctx,
    byId,
    windowListeners,
    fetchCalls,
    clearedTimers,
    getCreateIconsCalls: () => createIconsCalls,
    scripts,
  };
}

test('HTML 脚本链与磁盘子模块 1:1 对齐，全部文件 <= 600 行且零工单日记注释', () => {
  const scripts = getOrderedApiSettingsScripts();
  assert.ok(scripts.length >= 5, 'api-settings.html 必须按顺序引入拆分后的子模块与薄入口');
  assert.equal(scripts.at(-1), 'web/js/modules/api-settings.js', '薄入口 api-settings.js 必须位于加载链末尾');

  const diskSubmodules = fs.readdirSync(SUBDIR).filter(f => f.endsWith('.js')).sort();
  const htmlSubmodules = scripts
    .filter(s => s.startsWith('web/js/modules/api-settings/'))
    .map(s => path.basename(s))
    .sort();
  assert.deepEqual(htmlSubmodules, diskSubmodules, 'HTML 引入的子模块必须与目录内磁盘文件 1:1 匹配');

  for (const required of [
    'api-settings-providers.js',
    'api-settings-libtv.js',
    'api-settings-kling.js',
    'api-settings-models.js',
  ]) {
    assert.ok(diskSubmodules.includes(required), `缺少核心领域子模块: ${required}`);
  }

  for (const rel of scripts) {
    const content = readRepo(rel);
    const lineCount = content.split(/\r?\n/).length;
    assert.ok(lineCount <= 600, `${rel} 超出 600 行红线（当前 ${lineCount} 行）`);
    assert.doesNotMatch(
      content,
      /\/\/[^\n]*\b(?:QIN-\d+|MVP\d+|Phase\s*\d+|AC\d+)\b|\/\*[\s\S]*?\b(?:QIN-\d+|MVP\d+|Phase\s*\d+|AC\d+)\b[\s\S]*?\*\//i,
      `${rel} 不得包含工单/阶段日记注释`,
    );
  }

  const entryLines = fs.readFileSync(ENTRY_PATH, 'utf8').split(/\r?\n/).length;
  assert.ok(entryLines <= 600, `薄入口 api-settings.js 不得超过 600 行（当前 ${entryLines} 行）`);
});

test('真实按 HTML 顺序加载全部子模块后，window.onload 引导与核心函数契约完整可用', async () => {
  const { ctx, windowListeners, fetchCalls, clearedTimers, getCreateIconsCalls } = createRuntimeContext();

  for (const fnName of [
    'refreshIcons',
    'renderProviderList',
    'renderEditor',
    'selectProvider',
    'openModelPicker',
    'performModelProbe',
    'loadProviders',
    'saveProviders',
    'initLibtvPanel',
    'initKlingPanel',
    'stopJimengWaitingOnPageLeave',
    'stopCodexWaiting',
    'stopLibtvLoginOnPageLeave',
    'stopKlingLoginOnPageLeave',
  ]) {
    assert.equal(typeof ctx[fnName], 'function', `加载后全局作用域必须暴露 ${fnName}()`);
  }

  assert.equal(typeof ctx.onload, 'function', '薄入口必须挂载 window.onload');
  ctx.onload();
  assert.ok(getCreateIconsCalls() >= 1, 'window.onload 必须真实调用 refreshIcons() -> lucide.createIcons()');

  const pagehideHandlers = windowListeners.get('pagehide') || [];
  assert.ok(pagehideHandlers.length >= 4, '应注册 Jimeng/Codex/LibTV/Kling 全部 4 个 pagehide 清理监听');

  // 验证离页清理真实停止进行中的 LibTV / Kling 登录轮询并释放定时器
  vm.runInContext(`
    libtvState.installTimer = setTimeout(() => {}, 5000);
    libtvState.loginTimer = setTimeout(() => {}, 5000);
    libtvState.activeWebProfileId = 'p1';
    libtvState.activeWebJobId = 'j1';
    klingState.installTimer = setTimeout(() => {}, 5000);
    klingState.loginTimer = setTimeout(() => {}, 5000);
    klingState.activeLoginProfileId = 'kp1';
    klingState.activeLoginJobId = 'kj1';
  `, ctx);

  for (const handler of pagehideHandlers) handler();
  assert.ok(clearedTimers.length >= 4, 'pagehide 必须清理 LibTV 与 Kling 安装/登录轮询定时器');
  assert.ok(
    fetchCalls.some(c => c.url.includes('/api/cli/libtv/login/cancel') && c.opts.keepalive === true),
    'pagehide 必须以 keepalive 发送 LibTV 登录取消请求',
  );
  assert.ok(
    fetchCalls.some(c => c.url.includes('/api/cli/kling/login/cancel') && c.opts.keepalive === true),
    'pagehide 必须以 keepalive 发送 Kling 登录取消请求',
  );
});
