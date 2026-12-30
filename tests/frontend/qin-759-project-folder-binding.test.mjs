/**
 * QIN-759 (#1073) 新建项目弹窗「默认继承项目根 / 自定义选择项目文件夹」与卡片只读展示前端行为测试。
 *
 * 真实加载产品脚本 `web/js/controllers/projects-controller.js` 与 `web/pages/projects.html` 片段，
 * 验证模式切换选中态、实时预览、错误保留输入、慢请求禁用防重入、关闭取消丢弃旧响应、写后刷新失败保护、
 * 以及卡片与编辑弹窗只读展示。
 */
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { createContext, runInContext } from 'node:vm';

const controllerSource = [
  '../../web/js/modules/projects/shared.js',
  '../../web/js/modules/projects/render.js',
  '../../web/js/modules/projects/create-modal.js',
  '../../web/js/modules/projects/actions.js',
  '../../web/js/modules/projects/global-trash.js',
  '../../web/js/modules/projects/archive-io.js',
  '../../web/js/controllers/projects-controller.js',
].map(rel => readFileSync(new URL(rel, import.meta.url), 'utf8')).join('\n');
const htmlSource = readFileSync(
  new URL('../../web/pages/projects.html', import.meta.url),
  'utf8'
);

function createClassList(initial = []) {
  const set = new Set(initial);
  return {
    add(...names) { names.forEach(n => set.add(n)); },
    remove(...names) { names.forEach(n => set.delete(n)); },
    contains(name) { return set.has(name); },
    toggle(name, force) {
      if (force === undefined) {
        if (set.has(name)) { set.delete(name); return false; }
        set.add(name); return true;
      }
      if (force) { set.add(name); return true; }
      set.delete(name); return false;
    }
  };
}

function createMockElement(id, initialClasses = []) {
  const attrs = {};
  return {
    id,
    value: '',
    innerHTML: '',
    textContent: '',
    title: '',
    hidden: false,
    disabled: false,
    style: {},
    classList: createClassList(initialClasses),
    setAttribute(k, v) { attrs[k] = String(v); },
    getAttribute(k) { return Object.prototype.hasOwnProperty.call(attrs, k) ? attrs[k] : null; },
    removeAttribute(k) { delete attrs[k]; },
    appendChild() {},
    remove() {}
  };
}

function createHarness(fetchImpl) {
  const elements = {};
  const getEl = id => {
    if (!elements[id]) {
      elements[id] = createMockElement(id, id === 'newProjectWorkspaceModeDefault' ? ['active'] : []);
    }
    return elements[id];
  };
  getEl('newProjectWorkspaceCustomPanel').hidden = true;
  getEl('newProjectCreateError').hidden = true;
  getEl('newProjectSubmitBtn').textContent = '立即立项';
  getEl('newProjectTypeSelect').value = 'film';

  const toasts = [];
  const openedModals = [];
  const closedModals = [];
  const storageMap = new Map();

  const location = { search: '' };
  const context = createContext({
    URL,
    URLSearchParams,
    location,
    requestAnimationFrame: fn => fn(),
    setTimeout: fn => fn(),
    window: {
      location,
      addEventListener() {},
      requestAnimationFrame: fn => fn(),
      setTimeout: fn => fn(),
      lucide: { createIcons() {} },
      URLSearchParams,
      GWDegradation: {
        FORBIDDEN_MESSAGE: '权限不足',
        CONFLICT_MESSAGE: '版本冲突',
        SERVICE_UNAVAILABLE_MESSAGE: '后端服务暂不可用'
      }
    },
    document: {
      readyState: 'loading',
      addEventListener() {},
      getElementById: getEl,
      querySelector: () => null,
      querySelectorAll: () => [],
      body: { appendChild() {} },
      createElement: tag => createMockElement(tag)
    },
    HardwareDeck: {
      openModal: id => openedModals.push(id),
      closeModal: id => closedModals.push(id)
    },
    localStorage: {
      getItem: k => (storageMap.has(k) ? storageMap.get(k) : null),
      setItem: (k, v) => storageMap.set(k, String(v)),
      removeItem: k => storageMap.delete(k)
    },
    console: { log() {}, warn() {}, error() {} },
    fetch: fetchImpl
  });

  context.window.window = context.window;
  context.window.document = context.document;
  context.window.HardwareDeck = context.HardwareDeck;
  context.window.GWTopbarStatus = {
    snapshot: () => ({ phase: 'idle', text: '准备就绪' }),
    announce: (msg, opts = {}) => {
      toasts.push({ innerHTML: String(msg), textContent: String(msg), tone: opts?.tone || 'info', opts });
      return toasts.length;
    }
  };

  runInContext(controllerSource, context);

  const ctrl = context.window.WorkbenchProjects;
  return { ctrl, getEl, toasts, openedModals, closedModals, HardwareDeck: context.HardwareDeck };
}

test('projects.html 声明新建项目存储位置控件、双主题样式与编辑弹窗只读目录展示', () => {
  for (const id of [
    'newProjectWorkspaceSection',
    'newProjectWorkspaceModeDefault',
    'newProjectWorkspaceModeCustom',
    'newProjectWorkspaceDefaultPanel',
    'newProjectWorkspacePreview',
    'newProjectWorkspaceCustomPanel',
    'newProjectWorkspaceDirInput',
    'newProjectPickWorkspaceDirBtn',
    'newProjectCreateError',
    'newProjectSubmitBtn',
    'editProjectWorkspaceDirDisplay'
  ]) {
    assert.ok(htmlSource.includes(`id="${id}"`), `缺少必需元素 #${id}`);
  }
  assert.ok(htmlSource.includes(':root[data-theme="light"] .gw-workspace-mode-btn.active'));
  assert.ok(htmlSource.includes('max-w-[520px]'));
});

test('打开新建弹窗加载默认根预览，切换模式清晰更新选中态', async () => {
  const calls = [];
  const { ctrl, getEl, openedModals } = createHarness(async url => {
    calls.push(url);
    if (String(url).includes('/api/settings/projects-root')) {
      return {
        ok: true,
        status: 200,
        json: async () => ({
          effective_projects_root: '/mnt/studio/projects',
          default_projects_root: '/mnt/studio/projects',
          source: 'settings'
        })
      };
    }
    return { ok: true, status: 200, json: async () => ({ projects: [] }) };
  });

  getEl('newProjectNameInput').value = '深渊回响';
  ctrl.openNewProjectModal();
  await new Promise(resolve => setImmediate(resolve));

  assert.ok(openedModals.includes('newProjectModal'));
  assert.ok(calls.some(u => String(u).includes('/api/settings/projects-root')));
  assert.equal(getEl('newProjectWorkspacePreview').textContent, '/mnt/studio/projects/深渊回响__<short_id>');
  assert.equal(getEl('newProjectWorkspaceModeDefault').classList.contains('active'), true);
  assert.equal(getEl('newProjectWorkspaceModeCustom').classList.contains('active'), false);
  assert.equal(getEl('newProjectWorkspaceCustomPanel').hidden, true);

  ctrl.setNewProjectWorkspaceMode('custom');
  assert.equal(getEl('newProjectWorkspaceModeDefault').classList.contains('active'), false);
  assert.equal(getEl('newProjectWorkspaceModeCustom').classList.contains('active'), true);
  assert.equal(getEl('newProjectWorkspaceModeCustom').getAttribute('aria-pressed'), 'true');
  assert.equal(getEl('newProjectWorkspaceDefaultPanel').hidden, true);
  assert.equal(getEl('newProjectWorkspaceCustomPanel').hidden, false);
});

test('异步失败（400/503）：弹窗明确报错、保留表单输入且不关闭弹窗', async () => {
  const { ctrl, getEl, closedModals } = createHarness(async (url, opts) => {
    if (opts?.method === 'POST' && String(url).includes('/api/asset-registry/projects')) {
      return {
        ok: false,
        status: 400,
        json: async () => ({
          detail: {
            code: 'PROJECT_WORKSPACE_OVERLAPS_ASSET_ROOT',
            message: '项目目录不得与已挂载的外部公共资产源目录重叠或互为父子路径'
          }
        })
      };
    }
    return { ok: true, status: 200, json: async () => ({ projects: [] }) };
  });

  ctrl.setNewProjectWorkspaceMode('custom');
  getEl('newProjectNameInput').value = '商单项目B';
  getEl('newProjectDescInput').value = '保留输入描述';
  getEl('newProjectWorkspaceDirInput').value = '/mnt/public_assets/conflict';

  await ctrl.handleCreateProject({ preventDefault() {} });

  assert.equal(closedModals.length, 0);
  assert.equal(getEl('newProjectNameInput').value, '商单项目B');
  assert.equal(getEl('newProjectDescInput').value, '保留输入描述');
  assert.equal(getEl('newProjectWorkspaceDirInput').value, '/mnt/public_assets/conflict');
  assert.equal(getEl('newProjectCreateError').hidden, false);
  assert.match(getEl('newProjectCreateError').textContent, /不得与已挂载的外部公共资产源目录重叠/);
  assert.equal(getEl('newProjectSubmitBtn').disabled, false);
});

test('慢请求防重入与关闭取消丢弃迟到响应', async () => {
  let resolvePost;
  let postCount = 0;
  const { ctrl, getEl, closedModals } = createHarness(async (url, opts) => {
    if (opts?.method === 'POST' && String(url).includes('/api/asset-registry/projects')) {
      postCount += 1;
      return new Promise(resolve => { resolvePost = resolve; });
    }
    return { ok: true, status: 200, json: async () => ({ projects: [] }) };
  });

  getEl('newProjectNameInput').value = '慢提交项目';
  const p1 = ctrl.handleCreateProject({ preventDefault() {} });
  // 提交进行中按钮禁用，第二次触发被防重入拦截
  assert.equal(getEl('newProjectSubmitBtn').disabled, true);
  assert.equal(getEl('newProjectSubmitBtn').textContent, '正在创建…');
  await ctrl.handleCreateProject({ preventDefault() {} });
  assert.equal(postCount, 1);

  // 中途关闭弹窗取消提交，迟到响应不得污染卡片流
  ctrl.closeNewProjectModal();
  assert.ok(closedModals.includes('newProjectModal'));
  resolvePost({
    ok: true,
    status: 201,
    json: async () => ({
      project: {
        project_id: 'prj-late-001',
        version: 1,
        workspace_mode: 'default',
        workspace_dir: '慢提交项目__abcdef1234'
      }
    })
  });
  await p1;
  assert.equal(getEl('projectsCardsStream').innerHTML.includes('prj-late-001'), false);
});

test('ESC/背景点击（HardwareDeck.closeModal）取消在途提交：重开输入新内容后迟到 201 不误关新弹窗或清空输入', async () => {
  let resolvePost;
  const { ctrl, getEl, closedModals, HardwareDeck } = createHarness(async (url, opts) => {
    if (opts?.method === 'POST' && String(url).includes('/api/asset-registry/projects')) {
      return new Promise(resolve => { resolvePost = resolve; });
    }
    if (String(url).includes('/api/settings/projects-root')) {
      return {
        ok: true,
        status: 200,
        json: async () => ({ effective_projects_root: '/mnt/studio/projects', source: 'settings' })
      };
    }
    return { ok: true, status: 200, json: async () => ({ projects: [] }) };
  });

  ctrl.openNewProjectModal();
  getEl('newProjectNameInput').value = '旧会话项目';
  const pOld = ctrl.handleCreateProject({ preventDefault() {} });
  assert.equal(getEl('newProjectSubmitBtn').disabled, true);

  // 模拟 ESC / 背景点击走全局 HardwareDeck.closeModal，绕过 closeNewProjectModal()
  HardwareDeck.closeModal('newProjectModal');
  const closeCountAfterEsc = closedModals.length;
  assert.equal(getEl('newProjectSubmitBtn').disabled, false);

  // 立刻重新打开弹窗并输入新会话内容
  ctrl.openNewProjectModal();
  ctrl.setNewProjectWorkspaceMode('custom');
  getEl('newProjectNameInput').value = '新会话项目';
  getEl('newProjectWorkspaceDirInput').value = '/mnt/ext/new_session_dir';

  // 旧会话迟到 201 返回
  resolvePost({
    ok: true,
    status: 201,
    json: async () => ({
      project: {
        project_id: 'prj-late-esc-001',
        version: 1,
        workspace_mode: 'default',
        workspace_dir: '旧会话项目__1122334455'
      }
    })
  });
  await pOld;

  // 断言：新会话弹窗未被误关、新输入未被清空、卡片流未被旧响应污染
  assert.equal(closedModals.length, closeCountAfterEsc);
  assert.equal(getEl('newProjectNameInput').value, '新会话项目');
  assert.equal(getEl('newProjectWorkspaceDirInput').value, '/mnt/ext/new_session_dir');
  assert.equal(getEl('projectsCardsStream').innerHTML.includes('prj-late-esc-001'), false);
});

test('创建成功写后刷新失败不否定成功，且卡片与编辑弹窗只读展示路径摘要', async () => {
  let capturedBody = null;
  const { ctrl, getEl, closedModals } = createHarness(async (url, opts) => {
    if (opts?.method === 'POST' && String(url).includes('/api/asset-registry/projects')) {
      capturedBody = JSON.parse(opts.body);
      return {
        ok: true,
        status: 201,
        json: async () => ({
          project: {
            project_id: 'prj-custom-001',
            version: 1,
            workspace_mode: 'custom',
            workspace_dir: '/mnt/ext_ssd/client_commercial_very_long_folder_name'
          }
        })
      };
    }
    if (String(url).includes('/api/asset-registry/projects?archived=false')) {
      return { ok: false, status: 503, json: async () => ({ detail: { message: 'refresh failed' } }) };
    }
    return { ok: true, status: 200, json: async () => ({ projects: [] }) };
  });

  ctrl.setNewProjectWorkspaceMode('custom');
  getEl('newProjectNameInput').value = '外接盘商单';
  getEl('newProjectWorkspaceDirInput').value = '/mnt/ext_ssd/client_commercial_very_long_folder_name';

  await ctrl.handleCreateProject({ preventDefault() {} });
  await new Promise(resolve => setImmediate(resolve));

  assert.equal(capturedBody.workspace_mode, 'custom');
  assert.equal(capturedBody.workspace_dir, '/mnt/ext_ssd/client_commercial_very_long_folder_name');
  assert.ok(closedModals.includes('newProjectModal'));
  const cardsHtml = getEl('projectsCardsStream').innerHTML;
  assert.ok(cardsHtml.includes('data-gw-project-workspace'));
  assert.ok(cardsHtml.includes('/mnt/ext_ssd/client_commercial_very_long_folder_name'));

  // 打开编辑弹窗核验只读冻结路径展示
  ctrl.openEditProject('prj-custom-001');
  assert.equal(
    getEl('editProjectWorkspaceDirDisplay').textContent,
    '/mnt/ext_ssd/client_commercial_very_long_folder_name'
  );
  assert.match(getEl('editProjectWorkspaceDirDisplay').title, /已冻结/);
});

test('default 模式只读提示明确标注冻结子目录锚点与项目根切换说明', async () => {
  const { ctrl, getEl } = createHarness(async (url, opts) => {
    if (opts?.method === 'POST' && String(url).includes('/api/asset-registry/projects')) {
      return {
        ok: true,
        status: 201,
        json: async () => ({
          project: {
            project_id: 'prj-def-tip-001',
            version: 1,
            workspace_mode: 'default',
            workspace_dir: '默认锚点__aabbccddee'
          }
        })
      };
    }
    return { ok: true, status: 200, json: async () => ({ projects: [] }) };
  });

  ctrl.openNewProjectModal();
  getEl('newProjectNameInput').value = '默认锚点';
  await ctrl.handleCreateProject({ preventDefault() {} });
  ctrl.openEditProject('prj-def-tip-001');
  assert.match(getEl('editProjectWorkspaceDirDisplay').title, /锚点（已冻结）/);
  assert.match(getEl('editProjectWorkspaceDirDisplay').title, /若已切换项目根/);
});

test('双入口（顶栏「新建项目」与「一键立项点火」）均经标准入口打开并解析真实项目根预览', async () => {
  assert.equal(
    htmlSource.includes("HardwareDeck.openModal('newProjectModal')"),
    false,
    '不得存在绕过 WorkbenchProjects.openNewProjectModal() 的裸 openModal 入口'
  );
  const topbarMatch = htmlSource.match(/title="新建项目"\s+onclick="([^"]+)"/);
  const orbMatch = htmlSource.match(/title="一键立项点火"\s+onclick="([^"]+)"/);
  assert.ok(topbarMatch, '缺少顶栏「新建项目」按钮 onclick');
  assert.ok(orbMatch, '缺少「一键立项点火」按钮 onclick');
  assert.equal(topbarMatch[1], 'WorkbenchProjects.openNewProjectModal()');
  assert.equal(orbMatch[1], 'WorkbenchProjects.openNewProjectModal()');

  for (const [entryLabel, onclickExpr] of [
    ['顶栏新建项目', topbarMatch[1]],
    ['一键立项点火', orbMatch[1]]
  ]) {
    const calls = [];
    const { ctrl, getEl, openedModals } = createHarness(async url => {
      calls.push(String(url));
      if (String(url).includes('/api/settings/projects-root')) {
        return {
          ok: true,
          status: 200,
          json: async () => ({
            effective_projects_root: '/mnt/studio/projects',
            default_projects_root: '/mnt/studio/projects',
            source: 'settings'
          })
        };
      }
      return { ok: true, status: 200, json: async () => ({ projects: [] }) };
    });

    assert.equal(onclickExpr, 'WorkbenchProjects.openNewProjectModal()', `${entryLabel} 必须调用标准入口`);
    ctrl.openNewProjectModal();
    await new Promise(resolve => setImmediate(resolve));
    getEl('newProjectNameInput').value = '深渊回响测试片';
    ctrl.updateNewProjectWorkspacePreview();

    assert.ok(openedModals.includes('newProjectModal'), `${entryLabel} 应打开新建项目弹窗`);
    assert.ok(
      calls.some(u => u.includes('/api/settings/projects-root')),
      `${entryLabel} 应触发 /api/settings/projects-root 拉取`
    );
    const previewText = getEl('newProjectWorkspacePreview').textContent;
    assert.equal(
      previewText.includes('<ProjectsRoot>'),
      false,
      `${entryLabel} 预览不得停留在未解析占位符 <ProjectsRoot>`
    );
    assert.equal(previewText, '/mnt/studio/projects/深渊回响测试片__<short_id>');
  }
});
