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

test('HTML 页面与 SPA 动态装载器按序引入拆解后的 projects 与 canvas-workspace 模块链', () => {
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

  const shellSrc = fs.readFileSync(path.join(ROOT, 'web/js/core/workbench-shell.js'), 'utf8');
  for (const name of ['shared', 'render', 'create-modal', 'actions', 'global-trash', 'archive-io']) {
    assert.ok(
      shellSrc.includes(`modules/projects/${name}.js`) || shellSrc.includes(`'${name}'`),
      `workbench-shell.js loadProjectsController must include ${name}.js`
    );
  }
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
