import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';

const ROOT = process.cwd();

const PROJECTS_CHAIN = [
  'web/js/modules/projects/shared.js',
  'web/js/modules/projects/render.js',
  'web/js/modules/projects/create-modal.js',
  'web/js/modules/projects/actions.js',
  'web/js/modules/projects/global-trash.js',
  'web/js/modules/projects/archive-io.js',
  'web/js/controllers/projects-controller.js',
];

const CANVAS_CHAIN = [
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

function extractScriptSrcs(html) {
  return [...html.matchAll(/<script\b[^>]*\bsrc="([^"]+)"/gi)].map((m) => m[1]);
}

function assertOrderedSubsequence(srcs, expectedSuffixes, label) {
  let lastIndex = -1;
  for (const suffix of expectedSuffixes) {
    const idx = srcs.findIndex((s, i) => i > lastIndex && s.includes(suffix));
    assert.ok(idx > lastIndex, `${label} must load ${suffix} in order`);
    lastIndex = idx;
  }
}

test('HTML 页面按序引入拆解后的 projects 与 canvas-workspace 模块链', () => {
  const projectsHtml = fs.readFileSync(path.join(ROOT, 'web/pages/projects.html'), 'utf8');
  assertOrderedSubsequence(
    extractScriptSrcs(projectsHtml),
    [
      'modules/projects/shared.js',
      'modules/projects/render.js',
      'modules/projects/create-modal.js',
      'modules/projects/actions.js',
      'modules/projects/global-trash.js',
      'modules/projects/archive-io.js',
      'controllers/projects-controller.js',
    ],
    'projects.html'
  );

  const storyboardHtml = fs.readFileSync(path.join(ROOT, 'web/pages/storyboard.html'), 'utf8');
  assertOrderedSubsequence(
    extractScriptSrcs(storyboardHtml),
    [
      'modules/canvas-workspace/shared.js',
      'modules/canvas-workspace/catalog-load.js',
      'modules/canvas-workspace/wiring.js',
      'modules/canvas-workspace/port-order.js',
      'modules/canvas-workspace/persistence-jobs.js',
      'modules/canvas-workspace/render.js',
      'modules/canvas-workspace/interactions.js',
      'modules/canvas-workspace/integrations.js',
      'modules/canvas-workspace.js',
    ],
    'storyboard.html'
  );
});

test('SPA 动态装载器（workbench-shell.js）按依赖顺序真实加载并执行 projects 模块链且可渲染非空全局回收站', async () => {
  const elements = new Map();
  const scripts = [];
  const loadedSrcs = [];
  const scriptErrors = [];
  const openedDrawers = [];

  function makeEl(id = '', tagName = 'DIV') {
    const classes = new Set();
    const attrs = new Map();
    const listeners = new Map();
    const el = {
      id,
      tagName: tagName.toUpperCase(),
      src: '',
      rel: '',
      href: '',
      innerHTML: '',
      textContent: '',
      title: '',
      hidden: false,
      disabled: false,
      checked: false,
      style: {},
      dataset: {},
      className: '',
      classList: {
        add(...cs) { cs.forEach((c) => classes.add(c)); },
        remove(...cs) { cs.forEach((c) => classes.delete(c)); },
        contains(c) { return classes.has(c); },
        toggle(c, force) {
          const on = force === undefined ? !classes.has(c) : Boolean(force);
          if (on) classes.add(c); else classes.delete(c);
          return on;
        },
      },
      setAttribute(k, v) { attrs.set(k, String(v)); },
      getAttribute(k) { return attrs.has(k) ? attrs.get(k) : null; },
      removeAttribute(k) { attrs.delete(k); },
      addEventListener(type, fn) {
        if (!listeners.has(type)) listeners.set(type, []);
        listeners.get(type).push(fn);
      },
      removeEventListener(type, fn) {
        const list = listeners.get(type);
        if (!list) return;
        const idx = list.indexOf(fn);
        if (idx >= 0) list.splice(idx, 1);
      },
      dispatchEvent(type) {
        const list = [...(listeners.get(type) || [])];
        listeners.delete(type);
        for (const fn of list) fn({ type, target: el });
      },
      querySelector() { return null; },
      querySelectorAll() { return []; },
      appendChild() {},
      remove() {},
    };
    return el;
  }

  function getEl(id) {
    if (!elements.has(id)) elements.set(id, makeEl(id));
    return elements.get(id);
  }

  const win = {
    location: {
      href: 'http://127.0.0.1:8000/static/pages/settings.html',
      origin: 'http://127.0.0.1:8000',
      pathname: '/static/pages/settings.html',
      search: '',
    },
    history: { replaceState() {} },
    addEventListener() {},
    removeEventListener() {},
    lucide: { createIcons() {} },
    HardwareDeck: {
      openDrawer(id) { openedDrawers.push(id); },
      closeDrawer() {},
      openModal() {},
      closeModal() {},
    },
    GWTopbarStatus: { announce() {} },
    GW: {},
  };

  let ctx;
  const bodyEl = makeEl('body', 'BODY');
  bodyEl.appendChild = (el) => {
    if (!el) return el;
    if (el.id) elements.set(el.id, el);
    if (el.tagName === 'SCRIPT' && el.src) {
      scripts.push(el);
      loadedSrcs.push(el.src);
      queueMicrotask(() => {
        try {
          const rel = path.join('web', el.src.replace(/^\/static\//, ''));
          const code = fs.readFileSync(path.join(ROOT, rel), 'utf8');
          vm.runInContext(code, ctx, { filename: rel });
        } catch (err) {
          scriptErrors.push({ src: el.src, message: err?.message || String(err) });
        }
        el.dispatchEvent('load');
      });
    }
    return el;
  };
  const headEl = makeEl('head', 'HEAD');

  const doc = {
    readyState: 'loading',
    baseURI: win.location.href,
    body: bodyEl,
    head: headEl,
    scripts,
    getElementById(id) {
      if (id === 'unifiedGlobalTrashDrawer') return elements.get(id) || null;
      return getEl(id);
    },
    querySelector: () => null,
    querySelectorAll: () => [],
    createElement: (tag) => makeEl('', tag),
    importNode: (node) => node,
    addEventListener() {},
  };

  class MockDOMParser {
    parseFromString(html) {
      return {
        getElementById(id) {
          if (html.includes(`id="${id}"`)) return makeEl(id, 'DIV');
          return null;
        },
      };
    }
  }

  const projectsHtml = fs.readFileSync(path.join(ROOT, 'web/pages/projects.html'), 'utf8');
  ctx = vm.createContext({
    window: win,
    self: win,
    document: doc,
    DOMParser: MockDOMParser,
    HardwareDeck: win.HardwareDeck,
    localStorage: { getItem: () => null, setItem() {}, removeItem() {} },
    sessionStorage: { getItem: () => null, setItem() {}, removeItem() {} },
    location: win.location,
    URL,
    URLSearchParams,
    console: { log() {}, warn() {}, error() {} },
    setTimeout,
    clearTimeout,
    fetch: async (url) => {
      const target = String(url);
      if (target.includes('/static/pages/projects.html')) {
        return { ok: true, status: 200, text: async () => projectsHtml };
      }
      if (target.includes('/api/storage-settings')) {
        return { ok: true, status: 200, json: async () => ({ dirs: {} }) };
      }
      if (target.includes('/api/asset-registry/governance/overview')) {
        return {
          ok: true,
          status: 200,
          json: async () => ({
            projects: [
              { id: 'p-dyn-1', project_id: 'p-dyn-1', name: '动态补载已删工程', project_type: 'film', scenes: 2, shots: 5, version: 2, deleted_at: '2026-12-30T01:00:00Z' },
            ],
            assets: [],
            canvases: [],
          }),
        };
      }
      if (target.includes('/api/asset-registry/recycle-bin')) {
        return { ok: true, status: 200, json: async () => ({ revision: 1, assets: [] }) };
      }
      return { ok: true, status: 200, json: async () => ({ projects: [] }) };
    },
  });

  const shellRel = 'web/js/core/workbench-shell.js';
  vm.runInContext(fs.readFileSync(path.join(ROOT, shellRel), 'utf8'), ctx, { filename: shellRel });
  assert.equal(win.WorkbenchProjects, undefined, 'settings page should not have WorkbenchProjects before dynamic load');
  assert.equal(typeof win.GWWorkbenchShell?.openGlobalTrashDrawer, 'function');

  const opened = await win.GWWorkbenchShell.openGlobalTrashDrawer();
  assert.deepEqual(scriptErrors, [], `dynamic script load produced runtime errors: ${JSON.stringify(scriptErrors)}`);
  assert.equal(opened, true, 'openGlobalTrashDrawer must succeed after dynamic load');
  assert.deepEqual(
    loadedSrcs,
    [
      '/static/js/modules/projects/shared.js',
      '/static/js/modules/projects/render.js',
      '/static/js/modules/projects/create-modal.js',
      '/static/js/modules/projects/actions.js',
      '/static/js/modules/projects/global-trash.js',
      '/static/js/modules/projects/archive-io.js',
      '/static/js/controllers/projects-controller.js',
    ],
    'loadProjectsController must append and execute projects module chain in strict dependency order'
  );
  assert.ok(win.WorkbenchProjects && typeof win.WorkbenchProjects === 'object');
  assert.equal(typeof win.WorkbenchProjects.openGlobalTrashDrawer, 'function');
  assert.equal(typeof win.WorkbenchProjects.refreshGlobalTrash, 'function');
  assert.ok(openedDrawers.includes('unifiedGlobalTrashDrawer'), 'HardwareDeck.openDrawer must be invoked');

  await win.WorkbenchProjects.refreshGlobalTrash();
  win.WorkbenchProjects.switchGlobalTrashTab('projects');
  const trashHtml = getEl('globalTrashContainer').innerHTML;
  assert.ok(trashHtml.includes('动态补载已删工程'), 'dynamically loaded global trash must render trashed project');
  assert.ok(trashHtml.includes('院线长片'), 'dynamically loaded global trash must render project type label');
  assert.ok(!trashHtml.includes('暂无已移入工程'), 'dynamically loaded global trash must not show empty state');
});

test('projects 模块链在真实 VM 中同步暴露完整 window.WorkbenchProjects 且零新增顶层全局', () => {
  const win = {
    location: { href: 'http://127.0.0.1:8000/static/pages/projects.html', origin: 'http://127.0.0.1:8000', search: '' },
    history: { replaceState() {} },
    addEventListener() {},
    removeEventListener() {},
    lucide: { createIcons() {} },
    GW: {},
  };
  const initialKeys = new Set(Object.keys(win));
  const ctx = vm.createContext({
    window: win,
    self: win,
    document: {
      readyState: 'complete',
      getElementById: () => null,
      querySelector: () => null,
      querySelectorAll: () => [],
      addEventListener() {},
    },
    localStorage: { getItem: () => null, setItem() {}, removeItem() {} },
    sessionStorage: { getItem: () => null, setItem() {}, removeItem() {} },
    location: win.location,
    URL,
    URLSearchParams,
    console,
    setTimeout,
    clearTimeout,
    fetch: async () => ({ ok: true, status: 200, json: async () => ({ projects: [] }) }),
  });

  for (const rel of PROJECTS_CHAIN) {
    vm.runInContext(fs.readFileSync(path.join(ROOT, rel), 'utf8'), ctx, { filename: rel });
  }

  assert.ok(win.WorkbenchProjects && typeof win.WorkbenchProjects === 'object');
  const requiredMethods = [
    'load', 'render', 'rebind', 'switchView', 'filterType', 'filterScope',
    'toggleArchived', 'search', 'selectProject', 'openProject', 'openEditProject',
    'handleUpdateProject', 'openGlobalTrashDrawer', 'switchGlobalTrashTab',
    'refreshGlobalTrash', 'restoreAssetFromTrash', 'restoreProjectContentFromTrash',
    'restoreCanvasFromTrash', 'openNewProjectModal', 'closeNewProjectModal',
    'setNewProjectWorkspaceMode', 'updateNewProjectWorkspacePreview',
    'pickNewProjectWorkspaceDir', 'handleCreateProject', 'openArchivePackageModal',
    'closeArchivePackageModal', 'handleExportProjectArchive',
    'openImportWorkspaceModal', 'closeImportWorkspaceModal', 'handleImportWorkspace',
    'confirmAction', 'closeActionModal', 'setDeleteMediaCleanupMode',
    'executeConfirmedAction', 'archiveProject', 'unarchiveProject',
    'trashProject', 'restoreTrashedProject', 'showToast',
  ];
  for (const method of requiredMethods) {
    assert.equal(typeof win.WorkbenchProjects[method], 'function', `WorkbenchProjects.${method} must be a function`);
  }

  const addedGlobals = Object.keys(win).filter((k) => !initialKeys.has(k));
  assert.deepEqual(addedGlobals, ['WorkbenchProjects'], `unexpected top-level globals: ${addedGlobals.join(', ')}`);
  assert.ok(win.GW._projectsModules && typeof win.GW._projectsModules.createRender === 'function');
});

test('canvas-workspace 模块链在真实 VM 中同步暴露完整 window.CanvasWorkspaceEngine 且零新增顶层全局', () => {
  const win = {
    location: { href: 'http://127.0.0.1:8000/static/pages/storyboard.html', origin: 'http://127.0.0.1:8000', search: '' },
    addEventListener() {},
    removeEventListener() {},
    GW: {},
  };
  const initialKeys = new Set(Object.keys(win));
  const ctx = vm.createContext({
    window: win,
    self: win,
    document: {
      readyState: 'complete',
      getElementById: () => null,
      querySelector: () => null,
      querySelectorAll: () => [],
      addEventListener() {},
    },
    localStorage: { getItem: () => null, setItem() {}, removeItem() {} },
    URL,
    URLSearchParams,
    console,
    setTimeout,
    clearTimeout,
    requestAnimationFrame: (fn) => setTimeout(fn, 0),
    cancelAnimationFrame: (id) => clearTimeout(id),
    fetch: async () => ({ ok: true, status: 200, json: async () => ({}) }),
  });

  for (const rel of CANVAS_CHAIN) {
    vm.runInContext(fs.readFileSync(path.join(ROOT, rel), 'utf8'), ctx, { filename: rel });
  }

  assert.ok(win.CanvasWorkspaceEngine && typeof win.CanvasWorkspaceEngine === 'object');
  const requiredMethods = [
    'init', 'abortAllInFlight', 'ensureCatalogLoaded', 'loadAndRenderCanvas',
    'collectShiftWiringSources', 'getInputPortCapacity', 'markDirty',
    'syncNodeSelectionClasses', 'onWiresMouseDown',
  ];
  for (const method of requiredMethods) {
    assert.equal(typeof win.CanvasWorkspaceEngine[method], 'function', `CanvasWorkspaceEngine.${method} must be a function`);
  }

  const addedGlobals = Object.keys(win).filter((k) => !initialKeys.has(k));
  assert.deepEqual(addedGlobals, ['CanvasWorkspaceEngine'], `unexpected top-level globals: ${addedGlobals.join(', ')}`);
  assert.ok(win.GW._canvasWorkspaceModules && typeof win.GW._canvasWorkspaceModules.registerIntegrations === 'function');
});

test('全部 16 个拆解后生产 JS 文件均 <= 600 行且零工单日记注释', () => {
  const diaryPattern = /\b(?:QIN-\d+|Phase\s*\d+|MVP\s*\d+|AC\d+)\b/i;
  for (const rel of [...PROJECTS_CHAIN, ...CANVAS_CHAIN]) {
    const src = fs.readFileSync(path.join(ROOT, rel), 'utf8');
    const lines = src.split('\n');
    assert.ok(lines.length <= 600, `${rel} exceeds 600 lines (${lines.length})`);
    for (let i = 0; i < lines.length; i += 1) {
      const line = lines[i];
      if (/^\s*(\/\/|\*|\/\*)/.test(line)) {
        assert.ok(!diaryPattern.test(line), `${rel}:${i + 1} contains ticket-diary comment: ${line.trim()}`);
      }
    }
  }
});

function createIsolatedProjectsRuntime(fetchImpl) {
  const elements = new Map();
  function makeEl(id = '') {
    const classes = new Set();
    const attrs = new Map();
    return {
      id,
      innerHTML: '',
      textContent: '',
      title: '',
      hidden: false,
      disabled: false,
      checked: false,
      style: {},
      dataset: {},
      className: '',
      classList: {
        add(...cs) { cs.forEach((c) => classes.add(c)); },
        remove(...cs) { cs.forEach((c) => classes.delete(c)); },
        contains(c) { return classes.has(c); },
        toggle(c, force) {
          const on = force === undefined ? !classes.has(c) : Boolean(force);
          if (on) classes.add(c); else classes.delete(c);
          return on;
        },
      },
      setAttribute(k, v) { attrs.set(k, String(v)); },
      getAttribute(k) { return attrs.has(k) ? attrs.get(k) : null; },
      removeAttribute(k) { attrs.delete(k); },
      addEventListener() {},
      removeEventListener() {},
      querySelector() { return null; },
      querySelectorAll() { return []; },
      appendChild() {},
      remove() {},
    };
  }
  function getEl(id) {
    if (!elements.has(id)) elements.set(id, makeEl(id));
    return elements.get(id);
  }
  const toasts = [];
  const win = {
    location: { href: 'http://127.0.0.1:8000/static/pages/projects.html', origin: 'http://127.0.0.1:8000', search: '' },
    history: { replaceState() {} },
    addEventListener() {},
    removeEventListener() {},
    lucide: { createIcons() {} },
    HardwareDeck: { openDrawer() {}, closeDrawer() {}, openModal() {}, closeModal() {} },
    GWTopbarStatus: { announce(text, opts) { toasts.push({ text, ...opts }); } },
    GW: {},
  };
  const bodyEl = makeEl('body');
  bodyEl.appendChild = (el) => { toasts.push(el?.textContent || el?.innerHTML || 'toast'); };
  const doc = {
    readyState: 'complete',
    body: bodyEl,
    getElementById: (id) => getEl(id),
    querySelector: () => null,
    querySelectorAll: () => [],
    createElement: (tag) => makeEl(tag),
    addEventListener() {},
  };
  const ctx = vm.createContext({
    window: win,
    self: win,
    document: doc,
    HardwareDeck: win.HardwareDeck,
    localStorage: { getItem: () => null, setItem() {}, removeItem() {} },
    sessionStorage: { getItem: () => null, setItem() {}, removeItem() {} },
    location: win.location,
    URL,
    URLSearchParams,
    console: { log() {}, warn() {}, error() {} },
    setTimeout,
    clearTimeout,
    fetch: fetchImpl,
  });

  // 严格逐文件独立 vm.runInContext 执行，模拟浏览器 <script src> 作用域隔离
  for (const rel of PROJECTS_CHAIN) {
    vm.runInContext(fs.readFileSync(path.join(ROOT, rel), 'utf8'), ctx, { filename: rel });
  }
  return { win, getEl, toasts };
}

test('B1 回归：逐文件独立作用域下全局回收站非空渲染工程/画布页签且恢复失败不抛 ReferenceError', async () => {
  const { win, getEl, toasts } = createIsolatedProjectsRuntime(async (url, opts = {}) => {
    if (opts.method === 'POST') throw new Error('network down');
    if (String(url).includes('/api/asset-registry/governance/overview')) {
      return {
        ok: true,
        status: 200,
        json: async () => ({
          projects: [
            { id: 'p-del-1', project_id: 'p-del-1', name: '已删工程甲', project_type: 'film', scenes: 2, shots: 5, version: 3, deleted_at: '2026-12-30T01:00:00Z' },
          ],
          assets: [],
          canvases: [
            { id: 'c-del-1', name: '已删画布甲', nodes_count: 7, deleted_at: '2026-12-30T01:00:00Z' },
          ],
        }),
      };
    }
    if (String(url).includes('/api/asset-registry/recycle-bin')) {
      return {
        ok: true,
        status: 200,
        json: async () => ({ revision: 1, assets: [] }),
      };
    }
    return { ok: true, status: 200, json: async () => ({ projects: [] }) };
  });

  await win.WorkbenchProjects.refreshGlobalTrash();
  win.WorkbenchProjects.switchGlobalTrashTab('projects');
  const projHtml = getEl('globalTrashContainer').innerHTML;
  assert.ok(projHtml.includes('已删工程甲'), 'projects tab must render trashed project name');
  assert.ok(projHtml.includes('院线长片'), 'projects tab must render getProjectTypeMeta label');
  assert.ok(projHtml.includes('2场/5镜'), 'projects tab must render rawNumber scenes/shots');
  assert.ok(!projHtml.includes('暂无已移入工程'), 'non-empty projects tab must not show empty state');

  win.WorkbenchProjects.switchGlobalTrashTab('canvases');
  const canvasHtml = getEl('globalTrashContainer').innerHTML;
  assert.ok(canvasHtml.includes('已删画布甲'), 'canvases tab must render trashed canvas name');
  assert.ok(canvasHtml.includes('7 Nodes'), 'canvases tab must render rawNumber nodes_count');

  await win.WorkbenchProjects.restoreAssetFromTrash('asset-1');
  await win.WorkbenchProjects.restoreCanvasFromTrash('c-del-1');
  assert.ok(toasts.length >= 2, 'failed asset/canvas restore must emit error notifications');
});

test('B1 回归：全局回收站网络异常与非 2xx 均展示降级提示而非假空态「暂无已移入工程」', async () => {
  for (const mode of ['reject', 'http503']) {
    const { win, getEl } = createIsolatedProjectsRuntime(async (url) => {
      if (String(url).includes('/api/asset-registry/governance/overview') || String(url).includes('/api/asset-registry/recycle-bin')) {
        if (mode === 'reject') throw new Error('offline');
        return { ok: false, status: 503, json: async () => ({ detail: 'unavailable' }) };
      }
      return { ok: true, status: 200, json: async () => ({ projects: [] }) };
    });

    win.WorkbenchProjects.switchGlobalTrashTab('projects');
    await win.WorkbenchProjects.refreshGlobalTrash();
    const html = getEl('globalTrashContainer').innerHTML;
    assert.ok(html.includes('data-gw-degradation'), `${mode}: must render degradation notice`);
    assert.ok(!html.includes('暂无已移入工程'), `${mode}: must never report fake empty state`);
  }
});

test('B2 回归：项目生命周期 4 项操作网络异常返回 {ok:false,message} 且 executeConfirmedAction 正确解锁按钮并报错', async () => {
  const { win, getEl } = createIsolatedProjectsRuntime(async (url, opts = {}) => {
    if (opts.method && opts.method !== 'GET') throw new Error('network failed');
    return { ok: true, status: 200, json: async () => ({ projects: [] }) };
  });

  const r1 = await win.WorkbenchProjects.archiveProject('p-1', 1);
  const r2 = await win.WorkbenchProjects.unarchiveProject('p-1', 1);
  const r3 = await win.WorkbenchProjects.trashProject('p-1', 1);
  const r4 = await win.WorkbenchProjects.restoreTrashedProject('p-1', 1);
  for (const [label, res] of [['archive', r1], ['unarchive', r2], ['trash', r3], ['restore', r4]]) {
    assert.equal(res.ok, false, `${label} must return ok:false on network failure`);
    assert.ok(typeof res.message === 'string' && res.message.length > 0, `${label} must return non-empty message`);
  }

  win.WorkbenchProjects.confirmAction('archive', 'p-1', '测试工程', 1);
  await win.WorkbenchProjects.executeConfirmedAction();
  assert.equal(getEl('actionModalConfirmBtn').disabled, false, 'confirm button must unlock after network failure');
  assert.ok(getEl('actionModalError').textContent.length > 0, 'actionModalError must display failure message');
});

test('B3 回归：projectsRootSnapshot 为空时 confirmAction(trash) 实际请求 /api/settings/projects-root 并更新路径预览', async () => {
  const requestedUrls = [];
  const { win, getEl } = createIsolatedProjectsRuntime(async (url) => {
    requestedUrls.push(String(url));
    if (String(url).includes('/api/settings/projects-root')) {
      return {
        ok: true,
        status: 200,
        json: async () => ({ effective_projects_root: '/mock_projects_root' }),
      };
    }
    return { ok: true, status: 200, json: async () => ({ projects: [] }) };
  });

  win.WorkbenchProjects.confirmAction('trash', 'p-1', '测试工程', 1);
  await new Promise((r) => setTimeout(r, 20));
  assert.ok(
    requestedUrls.some((u) => u.includes('/api/settings/projects-root')),
    'confirmAction(trash) must request /api/settings/projects-root when snapshot is null'
  );
  assert.ok(
    getEl('actionModalCleanupPath').textContent.includes('/mock_projects_root'),
    `cleanup path preview must update with root path, got: ${getEl('actionModalCleanupPath').textContent}`
  );
});
