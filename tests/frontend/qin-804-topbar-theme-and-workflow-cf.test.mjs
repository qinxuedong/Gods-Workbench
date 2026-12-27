/**
 * QIN-804（GitHub #1160）：顶栏 CF 启停开关移至工作流工具栏（任务面板右侧），
 * 原位替换为全局主题切换按钮。
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, existsSync } from 'node:fs';
import { runInNewContext } from 'node:vm';

const root = new URL('../../', import.meta.url);
const read = rel => readFileSync(new URL(rel, root), 'utf8');
const shellSource = read('web/js/core/workbench-shell.js');
const themeSource = read('web/js/core/theme.js');
const workflowHtml = read('web/pages/workflow.html');
const baseCss = read('web/css/base/hardware-design-system.css');
const nodeFiles = read('tests/frontend/node-files.txt');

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

function createClassList() {
  const set = new Set();
  return {
    add(...names) { names.forEach(n => set.add(n)); },
    remove(...names) { names.forEach(n => set.delete(n)); },
    contains(name) { return set.has(name); },
    toggle(name, force) {
      if (typeof force === 'boolean') {
        if (force) set.add(name);
        else set.delete(name);
        return force;
      }
      if (set.has(name)) { set.delete(name); return false; }
      set.add(name);
      return true;
    },
    values() { return [...set]; }
  };
}

function createThemeAndShellHarness({
  initialStorage = {},
  failOnSet = false,
  withStudioTheme = true,
  sourceOverride = null
} = {}) {
  const storage = createStorage(initialStorage, { failOnSet });
  const winListeners = new Map();
  const docListeners = new Map();
  const postedToIframes = [];
  const toasts = [];
  let lucideCalls = 0;

  const docElAttrs = {};
  const bodyAttrs = {};
  const documentElement = {
    classList: createClassList(),
    style: { setProperty() {} },
    setAttribute(k, v) { docElAttrs[k] = String(v); },
    getAttribute(k) { return docElAttrs[k] ?? null; },
    dataset: {}
  };
  const body = {
    classList: createClassList(),
    setAttribute(k, v) { bodyAttrs[k] = String(v); },
    getAttribute(k) { return bodyAttrs[k] ?? null; },
    appendChild() {}
  };

  const innerSpan = {
    dataset: {},
    innerHTML: '<i data-lucide="moon" class="w-3.5 h-3.5"></i>'
  };
  const themeBtnAttrs = {};
  const themeBtn = {
    id: 'topbarThemeToggleBtn',
    dataset: { gwTheme: 'dark' },
    classList: createClassList(),
    title: '',
    setAttribute(k, v) { themeBtnAttrs[k] = String(v); },
    getAttribute(k) { return themeBtnAttrs[k] ?? null; },
    querySelector(sel) {
      return sel === '.btn-hw-round-inner' ? innerSpan : null;
    },
    closest(sel) {
      if (sel.includes('#topbarThemeToggleBtn') || sel.includes('data-gw-theme-toggle')) return themeBtn;
      return null;
    }
  };

  const mockIframe = {
    contentWindow: {
      postMessage(msg, target) {
        postedToIframes.push({ msg, target });
      }
    }
  };

  const rightDeck = {
    className: '',
    classList: createClassList(),
    innerHTML: ''
  };
  const navCluster = { id: 'navPillsGroup' };
  const deckSlot = {
    children: [navCluster, rightDeck],
    firstElementChild: navCluster,
    querySelector(sel) {
      if (sel.includes('deck-nav-cluster')) return navCluster;
      if (sel.includes('gw-shell-right')) return rightDeck;
      return null;
    },
    appendChild(node) {
      if (!this.children.includes(node)) this.children.push(node);
    }
  };

  const windowObj = {
    innerWidth: 1440,
    innerHeight: 900,
    location: { origin: 'http://127.0.0.1:2077', href: 'http://127.0.0.1:2077/static/pages/index.html', pathname: '/static/pages/index.html' },
    parent: null,
    localStorage: storage,
    lucide: { createIcons() { lucideCalls += 1; } },
    showWorkbenchToast(message, isError) { toasts.push({ message, isError: Boolean(isError) }); },
    addEventListener(type, fn) {
      if (!winListeners.has(type)) winListeners.set(type, []);
      winListeners.get(type).push(fn);
    },
    dispatchEvent(event) {
      const type = event?.type || event;
      for (const fn of winListeners.get(type) || []) fn(event);
      return true;
    },
    matchMedia() { return { matches: false, addEventListener() {} }; },
    getComputedStyle() { return { overflowY: 'auto', display: 'block', height: '900px' }; }
  };
  windowObj.parent = windowObj;

  const documentObj = {
    documentElement,
    body,
    head: { appendChild() {} },
    getElementById() { return null; },
    createElement(tag) {
      return { tagName: tag.toUpperCase(), style: {}, setAttribute() {}, classList: createClassList(), innerHTML: '' };
    },
    querySelector(sel) {
      if (sel === '.topbar-master-deck .recessed-deck-slot') return deckSlot;
      return null;
    },
    querySelectorAll(sel) {
      if (sel === '[data-gw-theme-toggle]') return [themeBtn];
      if (sel === 'iframe') return [mockIframe];
      return [];
    },
    addEventListener(type, fn) {
      if (!docListeners.has(type)) docListeners.set(type, []);
      docListeners.get(type).push(fn);
    }
  };

  class CustomEventPolyfill {
    constructor(type, init = {}) {
      this.type = type;
      this.detail = init.detail;
    }
  }

  const context = {
    window: windowObj,
    document: documentObj,
    localStorage: storage,
    location: windowObj.location,
    CustomEvent: CustomEventPolyfill,
    setTimeout: () => 1,
    clearTimeout: () => {},
    setInterval: () => 1,
    clearInterval: () => {},
    Set,
    String,
    Boolean,
    Error,
    Object,
    Array,
    Math
  };

  if (withStudioTheme) {
    runInNewContext(themeSource, context);
  }

  const src = sourceOverride ?? shellSource;
  const deckStart = src.indexOf('  function standardRightDeck() {');
  const deckEnd = src.indexOf('  function injectTrash()', deckStart);
  const themeStart = src.indexOf('  function readCurrentTheme() {');
  const themeEnd = src.indexOf('  let comfyBusy = false;', themeStart);
  const notifyStart = src.indexOf('  function notifyComfy(');
  const notifyEnd = src.indexOf('  function authReady()', notifyStart);

  assert.ok(deckStart > 0 && deckEnd > deckStart, '应定位到 standardRightDeck');
  assert.ok(themeStart > 0 && themeEnd > themeStart, '应定位到顶栏主题切换实现');
  assert.ok(notifyStart > 0 && notifyEnd > notifyStart, '应定位到 notifyComfy');

  runInNewContext(
    `${src.slice(deckStart, deckEnd)}\n${src.slice(notifyStart, notifyEnd)}\n${src.slice(themeStart, themeEnd)}`,
    context
  );

  return {
    context,
    window: windowObj,
    document: documentObj,
    storage,
    themeBtn,
    themeBtnAttrs,
    innerSpan,
    rightDeck,
    postedToIframes,
    toasts,
    docListeners,
    winListeners,
    getLucideCalls: () => lucideCalls,
    clickThemeButton() {
      const event = {
        target: themeBtn,
        preventDefault() {},
        stopPropagation() {}
      };
      for (const fn of docListeners.get('click') || []) fn(event);
    }
  };
}

function createComfyLifecycleHarness(states = []) {
  const start = shellSource.indexOf('  let comfyBusy = false;');
  const end = shellSource.indexOf('  function init()', start);
  const requests = [];
  const timers = new Map();
  let toggles = [];
  const winListeners = new Map();

  function makeToggle() {
    const classes = new Set();
    const attrs = {};
    let clickCount = 0;
    const handlers = {};
    return {
      classList: {
        toggle(name, on) { on ? classes.add(name) : classes.delete(name); },
        contains(name) { return classes.has(name); },
        add(name) { classes.add(name); }
      },
      setAttribute(name, value) { attrs[name] = String(value); },
      getAttribute(name) { return attrs[name] ?? null; },
      dataset: {},
      disabled: false,
      title: '',
      handlers,
      classes,
      attrs,
      addEventListener(name, fn) {
        handlers[name] ??= [];
        handlers[name].push(fn);
      },
      async click() {
        clickCount += 1;
        for (const fn of handlers.click || []) await fn();
      },
      getClickCount: () => clickCount
    };
  }

  const context = {
    document: {
      querySelectorAll: sel => (sel.includes('data-gw-comfy-toggle') ? toggles : [])
    },
    window: {
      GWAuthGate: { isAuthenticated: () => true, revision: 1 },
      HardwareDeck: { authState: { principal: { role: 'admin' } } },
      confirm: () => true,
      showToast: () => {},
      addEventListener(type, fn) {
        if (!winListeners.has(type)) winListeners.set(type, []);
        winListeners.get(type).push(fn);
      }
    },
    fetch: async (url, options) => {
      requests.push({ url, options });
      const next = states.shift() || { ok: true, status: 'offline', highlight: false };
      if (typeof next === 'function') return next(url, options);
      return { ok: true, status: 200, json: async () => next };
    },
    setInterval(fn, ms) {
      const id = timers.size + 1;
      timers.set(id, { fn, ms });
      return id;
    },
    clearInterval(id) { timers.delete(id); },
    setTimeout: () => 1,
    clearTimeout: () => {},
    Set,
    String,
    Boolean,
    Error,
    Object
  };

  runInNewContext(shellSource.slice(start, end), context);
  return {
    ...context,
    requests,
    timers,
    makeToggle,
    setToggles(list) { toggles = list; }
  };
}

test('AC1: standardRightDeck 移除顶栏 CF 并在回收站左侧渲染全局主题切换按钮', () => {
  const h = createThemeAndShellHarness();
  h.context.standardRightDeck();
  const markup = h.rightDeck.innerHTML;

  assert.doesNotMatch(markup, /data-gw-comfy-toggle/, '全站顶栏不得再包含 [data-gw-comfy-toggle]');
  assert.doesNotMatch(markup, />CF<\/span>/, '全站顶栏不得再包含 CF 标签');
  assert.match(markup, /id="topbarThemeToggleBtn"[^>]*data-gw-theme-toggle/);

  const themeIdx = markup.indexOf('id="topbarThemeToggleBtn"');
  const trashIdx = markup.indexOf('id="topbarUnifiedTrashBtn"');
  assert.ok(themeIdx > 0 && trashIdx > themeIdx, '主题切换按钮必须位于统一回收站左侧');
});

test('AC1 & 冷读: 点击顶栏主题按钮经 StudioTheme.set 切换暗/亮、写三键、广播 iframe 并支持冷读一致', () => {
  const h = createThemeAndShellHarness({ initialStorage: { studio_theme: 'dark' } });
  h.context.bindTopbarThemeToggle();

  assert.equal(h.themeBtn.dataset.gwTheme, 'dark');
  assert.equal(h.themeBtnAttrs['aria-pressed'], 'true');
  assert.match(h.innerSpan.innerHTML, /data-lucide="moon"/);

  // 点击切换到亮色
  h.clickThemeButton();
  assert.equal(h.storage.getItem('studio_theme'), 'light');
  assert.equal(h.storage.getItem('canvas_theme'), 'light');
  assert.equal(h.storage.getItem('theme'), 'light');
  assert.equal(h.document.documentElement.getAttribute('data-theme'), 'light');
  assert.equal(h.themeBtn.dataset.gwTheme, 'light');
  assert.equal(h.themeBtnAttrs['aria-pressed'], 'false');
  assert.match(h.innerSpan.innerHTML, /data-lucide="sun"/);
  assert.match(h.themeBtn.title, /亮色/);
  assert.ok(h.postedToIframes.some(p => p.msg?.type === 'studio-theme' && p.msg?.theme === 'light'));
  assert.equal(h.toasts.length, 0);

  // 冷读验证：用同一份持久化存储启动全新上下文，应直接呈现亮色与 sun 图标
  const cold = createThemeAndShellHarness({
    initialStorage: Object.fromEntries(h.storage._map.entries())
  });
  cold.context.bindTopbarThemeToggle();
  assert.equal(cold.document.documentElement.getAttribute('data-theme'), 'light');
  assert.equal(cold.themeBtn.dataset.gwTheme, 'light');
  assert.equal(cold.themeBtnAttrs['aria-pressed'], 'false');
  assert.match(cold.innerSpan.innerHTML, /data-lucide="sun"/);

  // 再次点击切回暗色
  cold.clickThemeButton();
  assert.equal(cold.storage.getItem('studio_theme'), 'dark');
  assert.equal(cold.themeBtn.dataset.gwTheme, 'dark');
  assert.equal(cold.themeBtnAttrs['aria-pressed'], 'true');
  assert.match(cold.innerSpan.innerHTML, /data-lucide="moon"/);
});

test('AC1: 设置页/外部触发 StudioTheme.set 或 storage 事件时顶栏按钮即时双向同步', () => {
  const h = createThemeAndShellHarness({ initialStorage: { studio_theme: 'dark' } });
  h.context.bindTopbarThemeToggle();

  h.window.StudioTheme.set('light', true);
  assert.equal(h.themeBtn.dataset.gwTheme, 'light');
  assert.equal(h.themeBtnAttrs['aria-pressed'], 'false');
  assert.match(h.innerSpan.innerHTML, /data-lucide="sun"/);

  // 重复调用 bindTopbarThemeToggle 不重复注册监听器
  const clickListenerCount = (h.docListeners.get('click') || []).length;
  h.context.bindTopbarThemeToggle();
  assert.equal((h.docListeners.get('click') || []).length, clickListenerCount);
});

test('AC1 & DoD 失败路径: StudioTheme 不可用或 localStorage 抛错时给出可见错误且不伪装成功', () => {
  // 1) StudioTheme 缺失
  const missing = createThemeAndShellHarness({ withStudioTheme: false });
  missing.context.bindTopbarThemeToggle();
  const okMissing = missing.context.toggleTopbarTheme();
  assert.equal(okMissing, false);
  assert.equal(missing.toasts.length, 1);
  assert.equal(missing.toasts[0].isError, true);
  assert.match(missing.toasts[0].message, /主题切换失败/);
  assert.equal(missing.themeBtn.dataset.gwTheme, 'dark');

  // 2) localStorage.setItem 抛 QuotaExceededError
  const failing = createThemeAndShellHarness({ initialStorage: { studio_theme: 'dark' } });
  failing.context.bindTopbarThemeToggle();
  failing.storage._failOnSet = true;
  const okFail = failing.context.toggleTopbarTheme();
  assert.equal(okFail, false);
  assert.equal(failing.storage.getItem('studio_theme'), 'dark', '失败时应保留原存储值');
  assert.equal(failing.document.documentElement.getAttribute('data-theme'), 'dark', '失败时不得切换 DOM 主题');
  assert.equal(failing.themeBtn.dataset.gwTheme, 'dark', '失败时按钮状态不得伪装为 light');
  assert.equal(failing.themeBtnAttrs['aria-pressed'], 'true');
  assert.equal(failing.toasts.length, 1);
  assert.equal(failing.toasts[0].isError, true);
  assert.match(failing.toasts[0].message, /QuotaExceededError|主题切换失败/);
});

test('AC2: workflow.html 在任务面板右侧承接 CF 控件，非工作流页不含 CF 开关且文案已更新', () => {
  const drawerIdx = workflowHtml.indexOf('id="btnViewTaskDrawer"');
  const cfIdx = workflowHtml.indexOf('data-gw-comfy-toggle');
  const toolbarEnd = workflowHtml.indexOf('<!-- 可缩放平移的全息节点与 SVG 贝塞尔连线舞台 -->');
  assert.ok(drawerIdx > 0 && cfIdx > drawerIdx && cfIdx < toolbarEnd, 'CF 控件必须位于 workflow.html 工具栏 #btnViewTaskDrawer 右侧');

  const importBtnMatch = workflowHtml.match(/<button[^>]*id="btnImportComfyUi"[^>]*>/);
  assert.ok(importBtnMatch, '应存在 #btnImportComfyUi');
  assert.doesNotMatch(importBtnMatch[0], /右上角 CF 开关/, '#btnImportComfyUi title 不得再写「右上角 CF 开关」');

  for (const page of ['index', 'projects', 'production', 'assets', 'settings', 'storyboard', 'agents', 'collab']) {
    assert.doesNotMatch(read(`web/pages/${page}.html`), /data-gw-comfy-toggle/, `${page}.html 不得包含 CF 开关`);
  }
});

test('AC2 & SPA 生命周期: 非工作流页空 DOM 安全空操作，切回工作流页幂等重绑并回放状态', async () => {
  const h = createComfyLifecycleHarness([{ ok: true, status: 'online', highlight: true }]);

  // 1) 非工作流页无 [data-gw-comfy-toggle]：绑定、渲染、探测均不得抛错
  h.setToggles([]);
  h.bindComfyControl();
  await h.pollComfyState();
  assert.equal(h.window.WorkbenchComfy.getStatus(), 'online');

  // 2) SPA 切回工作流页：新 DOM 节点单次绑定并立即回放 online 状态
  const toggle1 = h.makeToggle();
  h.setToggles([toggle1]);
  h.bindComfyControl();
  h.bindComfyControl(); // 重复调用必须幂等
  assert.equal((toggle1.handlers.click || []).length, 1, '重复 bindComfyControl 不得叠加 click 监听器');
  assert.equal(toggle1.dataset.gwComfyStatus, 'online');
  assert.equal(toggle1.attrs['aria-pressed'], 'true');

  // 3) 离开再切回新 DOM 节点：旧节点脱离，新节点正确绑定一次
  const toggle2 = h.makeToggle();
  h.setToggles([toggle2]);
  h.bindComfyControl();
  assert.equal((toggle2.handlers.click || []).length, 1);
  assert.equal(toggle2.dataset.gwComfyStatus, 'online');
});

test('AC4: 四宽与双主题样式及设置页 <=960px 窄屏顶栏规则齐备', () => {
  assert.match(baseCss, /\.gw-shell-theme-toggle\s*\{/);
  assert.match(baseCss, /html\[data-theme="light"\]\s+body\s+\.gw-shell-theme-toggle/);
  assert.match(baseCss, /\.gw-workflow-cf-control\s*\{/);
  assert.match(baseCss, /html\[data-theme="light"\]\s+body\s+\.gw-workflow-cf-label/);
  assert.match(baseCss, /@media\s*\(max-width:\s*960px\)\s*\{[\s\S]*?html\s+body\.gw-settings-page[\s\S]*?#navPillsGroup[\s\S]*?\.gw-shell-right/);
});

test('4.3 证伪测试: 破坏失败回滚提示逻辑时测试必失败，恢复真实源码时通过', () => {
  const brokenSource = shellSource.replace(
    'syncTopbarThemeButton(current);\n      notifyComfy(`主题切换失败：${error?.message || \'无法写入本地存储，请检查浏览器存储权限\'}`, true);',
    'syncTopbarThemeButton(next);'
  );
  assert.notEqual(brokenSource, shellSource, '证伪注入必须命中真实源码');

  const broken = createThemeAndShellHarness({
    initialStorage: { studio_theme: 'dark' },
    sourceOverride: brokenSource
  });
  broken.context.bindTopbarThemeToggle();
  broken.storage._failOnSet = true;
  broken.context.toggleTopbarTheme();

  // 被破坏的实现会错误将按钮标为 light 且无错误提示，断言必失败
  assert.throws(() => {
    assert.equal(broken.themeBtn.dataset.gwTheme, 'dark');
    assert.equal(broken.toasts.length, 1);
  });
});

test('卫生登记: node-files.txt 与 issue-1160.json 分片齐备', () => {
  assert.ok(
    nodeFiles.includes('tests/frontend/qin-804-topbar-theme-and-workflow-cf.test.mjs'),
    'node-files.txt 必须登记 qin-804-topbar-theme-and-workflow-cf.test.mjs'
  );
  assert.ok(
    existsSync(new URL('../hygiene/fixtures/admissions/issue-1160.json', import.meta.url)),
    '必须存在 issue-1160.json 洁净室准入分片'
  );
});
