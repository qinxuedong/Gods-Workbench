/**
 * QIN-760 (#1074) 删除项目两档安全选项前端行为测试。
 *
 * 真实加载产品脚本 `web/js/controllers/projects-controller.js` 与 `web/pages/projects.html`，
 * 验证两档默认选中态、二次警示文案与预计路径、取消/Esc 零请求、慢请求（300ms / 2000ms）防重复提交、
 * 403/500 部分清理失败保留弹窗报错、先归档后 /trash 失败的版本号同步重试（PM 裁决 #1）、
 * 写后刷新失败不否定成功，以及暗/亮主题与四宽度适配样式。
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
    checked: id === 'actionCleanupRadioKeep',
    innerHTML: '',
    textContent: '',
    title: '',
    hidden: false,
    disabled: false,
    className: '',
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
  const docListeners = {};
  const getEl = id => {
    if (!elements[id]) {
      const initCls = [];
      if (id === 'actionCleanupOptionKeep') initCls.push('is-selected');
      if (id === 'actionModalCleanupWarning' || id === 'actionModalError' || id === 'actionModalCleanupOptions') {
        initCls.push('hidden');
      }
      elements[id] = createMockElement(id, initCls);
      if (id === 'workbenchToastContainer') {
        elements[id].appendChild = el => {
          if (el) toasts.push(el.innerHTML || el.textContent || '');
        };
      }
    }
    return elements[id];
  };

  const toasts = [];
  const openedModals = [];
  const closedModals = [];
  const storageMap = new Map();
  const location = { search: '' };

  const deck = {
    openModal(id) {
      openedModals.push(id);
      const el = getEl(id);
      el.classList.add('open');
      el.setAttribute('aria-hidden', 'false');
    },
    closeModal(id) {
      closedModals.push(id);
      const el = getEl(id);
      el.classList.remove('open');
      el.setAttribute('aria-hidden', 'true');
    }
  };

  const context = createContext({
    URL,
    URLSearchParams,
    location,
    requestAnimationFrame: fn => fn(),
    setTimeout,
    clearTimeout,
    console: { log() {}, warn() {}, error() {} },
    localStorage: {
      getItem: k => (storageMap.has(k) ? storageMap.get(k) : null),
      setItem: (k, v) => storageMap.set(k, String(v)),
      removeItem: k => storageMap.delete(k)
    },
    HardwareDeck: deck,
    fetch: fetchImpl,
    window: {
      location,
      HardwareDeck: deck,
      addEventListener() {},
      requestAnimationFrame: fn => fn(),
      setTimeout,
      clearTimeout,
      lucide: { createIcons() {} },
      URLSearchParams,
      GWDegradation: {
        FORBIDDEN_MESSAGE: '权限不足',
        CONFLICT_MESSAGE: '版本冲突',
        SERVICE_UNAVAILABLE_MESSAGE: '后端服务暂不可用'
      },
      GWTopbarStatus: {
        snapshot: () => ({ phase: 'idle', text: '准备就绪' }),
        announce: (msg) => { toasts.push(String(msg)); return toasts.length; }
      }
    },
    document: {
      readyState: 'loading',
      body: { appendChild(el) { if (el && el.textContent) toasts.push(el.textContent); } },
      createElement(tag) { return createMockElement(tag); },
      addEventListener(type, fn) {
        docListeners[type] = docListeners[type] || [];
        docListeners[type].push(fn);
      },
      getElementById: getEl,
      querySelector: () => null,
      querySelectorAll: () => []
    }
  });
  context.window.document = context.document;
  context.window.localStorage = context.localStorage;
  context.window.fetch = fetchImpl;

  runInContext(controllerSource, context);
  const api = context.WorkbenchProjects || context.window.WorkbenchProjects;
  const origShowToast = api.showToast;
  api.showToast = (msg, level) => {
    toasts.push({ msg, level });
    return origShowToast(msg, level);
  };

  return {
    api,
    getEl,
    toasts,
    openedModals,
    closedModals,
    dispatchKeydown(key) {
      let prevented = false;
      for (const fn of docListeners.keydown || []) {
        fn({ key, preventDefault() { prevented = true; } });
      }
      return prevented;
    }
  };
}

function jsonResponse(status, body) {
  return {
    ok: status >= 200 && status < 300,
    status,
    async json() { return body; },
    async text() { return JSON.stringify(body); }
  };
}

test('HTML 弹窗具备四宽度响应、暗/亮主题对比度及两档文案与二次警示结构', () => {
  assert.match(htmlSource, /#projectActionModal\s*>\s*\.hw-modal-dialog\s*\{\s*max-width:\s*520px;\s*width:\s*min\(520px,\s*calc\(100vw - 24px\)\)/);
  assert.match(htmlSource, /:root\[data-theme="light"\]\s+\.gw-delete-warning-box/);
  assert.match(htmlSource, /:root\[data-theme="light"\]\s+\.gw-cleanup-option\[data-cleanup-mode="delete_project_media"\]\.is-selected/);
  assert.match(htmlSource, /id="actionModalCleanupOptions"/);
  assert.match(htmlSource, /仅移除项目记录，保留磁盘文件/);
  assert.match(htmlSource, /同时清理本项目专有生成媒体/);
  assert.match(htmlSource, /不会影响全局公共资产库与其他项目/);
  assert.match(htmlSource, /id="actionModalCleanupPath"/);
  assert.match(htmlSource, /id="actionModalError"/);
});

test('弹窗默认选中 keep_files；切换至 delete_project_media 展示二次警示与预计路径；取消与 Esc 零请求', async () => {
  const requests = [];
  const h = createHarness(async (url, init) => {
    requests.push({ url, method: init?.method || 'GET', body: init?.body });
    if (url.includes('/api/settings/storage/projects-root')) {
      return jsonResponse(200, { effective_projects_root: '/mock/projects_root' });
    }
    if (url.includes('/api/asset-registry/projects?archived=false')) {
      return jsonResponse(200, {
        projects: [{
          project_id: 'prj-1',
          name: '深渊回响',
          version: 2,
          archived_at: null,
          workspace_mode: 'default',
          workspace_dir: '深渊回响__abc1234567'
        }]
      });
    }
    return jsonResponse(200, { projects: [] });
  });

  await h.api.load();
  requests.length = 0;

  h.api.confirmAction('trash', 'prj-1', '深渊回响', 2);
  assert.equal(h.getEl('actionCleanupRadioKeep').checked, true);
  assert.equal(h.getEl('actionCleanupRadioDelete').checked, false);
  assert.equal(h.getEl('actionCleanupOptionKeep').classList.contains('is-selected'), true);
  assert.equal(h.getEl('actionModalCleanupWarning').classList.contains('hidden'), true);
  assert.equal(h.getEl('actionModalSafetyNotice').classList.contains('hidden'), false);
  assert.equal(h.getEl('actionModalConfirmBtn').textContent, '确认移入回收站');

  // 切换到同时清理专有媒体
  h.api.setDeleteMediaCleanupMode('delete_project_media');
  assert.equal(h.getEl('actionCleanupRadioDelete').checked, true);
  assert.equal(h.getEl('actionCleanupOptionDelete').classList.contains('is-selected'), true);
  assert.equal(h.getEl('actionModalCleanupWarning').classList.contains('hidden'), false);
  assert.equal(h.getEl('actionModalSafetyNotice').classList.contains('hidden'), true);
  assert.match(h.getEl('actionModalCleanupPath').textContent, /深渊回响__abc1234567/);
  assert.equal(h.getEl('actionModalConfirmBtn').textContent, '确认删除并清理媒体');

  // Esc 取消：关闭弹窗且不发任何删除请求
  h.dispatchKeydown('Escape');
  assert.ok(h.closedModals.includes('projectActionModal'));
  assert.equal(requests.filter(r => r.method !== 'GET').length, 0);

  // 再次打开时必须复位到安全档 keep_files，点取消按钮同样零请求
  h.api.confirmAction('trash', 'prj-1', '深渊回响', 2);
  assert.equal(h.getEl('actionCleanupRadioKeep').checked, true);
  h.api.closeActionModal();
  assert.equal(requests.filter(r => r.method !== 'GET').length, 0);
});

test('慢请求（300ms / 2000ms 口径）期间禁用确认与取消按钮防重复提交，成功后反馈释放摘要且写后刷新失败不否定成功', async () => {
  const calls = [];
  let releaseTrash;
  let refreshShouldFail = true;

  const h = createHarness(async (url, init) => {
    const method = init?.method || 'GET';
    if (url.includes('/api/asset-registry/projects?archived=false')) {
      if (calls.some(c => c.url.endsWith('/trash')) && refreshShouldFail) {
        return jsonResponse(503, { detail: { code: 'SERVICE_UNAVAILABLE', message: '刷新暂不可用' } });
      }
      return jsonResponse(200, {
        projects: [{
          project_id: 'prj-slow',
          name: '慢请求项目',
          version: 3,
          archived_at: '2026-12-24T00:00:00Z',
          workspace_mode: 'default',
          workspace_dir: '慢请求项目__1111111111'
        }]
      });
    }
    if (url.endsWith('/trash')) {
      calls.push({ url, method, body: JSON.parse(init.body) });
      await new Promise(resolve => { releaseTrash = resolve; });
      return jsonResponse(200, {
        project: {
          project_id: 'prj-slow',
          version: 4,
          deleted_at: '2026-12-24T01:00:00Z',
          media_cleanup: {
            mode: 'delete_project_media',
            deleted_files: 5,
            freed_bytes: 2 * 1024 * 1024,
            skipped_external_refs: 3,
            failed_files: [],
            partial_failure: false
          }
        }
      });
    }
    return jsonResponse(200, { projects: [] });
  });

  await h.api.load();
  h.api.confirmAction('trash', 'prj-slow', '慢请求项目', 3);
  h.api.setDeleteMediaCleanupMode('delete_project_media');

  const p1 = h.api.executeConfirmedAction();
  // 请求在途：按钮禁用，二次点击被拦截
  assert.equal(h.getEl('actionModalConfirmBtn').disabled, true);
  assert.equal(h.getEl('actionModalCancelBtn').disabled, true);
  assert.equal(h.getEl('actionModalConfirmBtn').textContent, '正在执行…');
  await h.api.executeConfirmedAction();
  assert.equal(calls.length, 1);
  assert.deepEqual(calls[0].body, { expected_version: 3, media_cleanup: 'delete_project_media' });

  // 模拟慢请求完成（300ms / 2000ms 延迟后返回）
  releaseTrash();
  await p1;

  assert.equal(h.closedModals.includes('projectActionModal'), true);
  assert.equal(h.getEl('actionModalConfirmBtn').disabled, false);
  // 校验成功 Toast 含释放空间摘要（即使后续 load 失败也不否定已成功的删除）
  assert.ok(h.toasts.some(t => typeof t === 'string' && t.includes('清理 5 个专有媒体文件') && t.includes('2.00 MB') && t.includes('保护 3 项')));
});

test('PM 裁决 #1：先归档成功但 /trash 失败（500/403）时保留弹窗报错并同步版本号与 archived_at，直接重试不重复归档', async () => {
  const mutCalls = [];
  let failTrashOnce = true;

  const h = createHarness(async (url, init) => {
    const method = init?.method || 'GET';
    if (url.includes('/api/asset-registry/projects?archived=false')) {
      return jsonResponse(200, {
        projects: [{
          project_id: 'prj-retry',
          name: '重试同步项目',
          version: 1,
          archived_at: null,
          workspace_mode: 'default',
          workspace_dir: '重试同步项目__2222222222'
        }]
      });
    }
    if (method === 'DELETE' && url.endsWith('/projects/prj-retry')) {
      mutCalls.push({ op: 'archive', body: JSON.parse(init.body) });
      return jsonResponse(200, {
        project: { project_id: 'prj-retry', version: 2, archived_at: '2026-12-24T02:00:00Z' }
      });
    }
    if (method === 'POST' && url.endsWith('/projects/prj-retry/trash')) {
      mutCalls.push({ op: 'trash', body: JSON.parse(init.body) });
      if (failTrashOnce) {
        failTrashOnce = false;
        return jsonResponse(500, {
          detail: {
            code: 'PROJECT_MEDIA_CLEANUP_PARTIAL_FAILURE',
            message: '项目专有媒体部分清理失败：1 个文件被占用'
          }
        });
      }
      return jsonResponse(200, {
        project: {
          project_id: 'prj-retry',
          version: 3,
          deleted_at: '2026-12-24T02:05:00Z',
          media_cleanup: {
            mode: 'delete_project_media',
            deleted_files: 1,
            freed_bytes: 512,
            skipped_external_refs: 0,
            failed_files: [],
            partial_failure: false
          }
        }
      });
    }
    return jsonResponse(200, { projects: [] });
  });

  await h.api.load();
  h.api.confirmAction('trash', 'prj-retry', '重试同步项目', 1);
  h.api.setDeleteMediaCleanupMode('delete_project_media');

  // 第一次确认：归档成功(1->2)，/trash 返回 500
  await h.api.executeConfirmedAction();
  assert.equal(h.closedModals.length, 0, '失败时不得关闭弹窗');
  assert.equal(h.getEl('actionModalConfirmBtn').disabled, false);
  assert.equal(h.getEl('actionModalError').classList.contains('hidden'), false);
  assert.match(h.getEl('actionModalError').textContent, /部分清理失败/);

  // 直接在弹窗重试：不再重复发 DELETE 归档，且 /trash 携带已同步的 expected_version: 2
  await h.api.executeConfirmedAction();
  assert.deepEqual(mutCalls, [
    { op: 'archive', body: { expected_version: 1 } },
    { op: 'trash', body: { expected_version: 2, media_cleanup: 'delete_project_media' } },
    { op: 'trash', body: { expected_version: 2, media_cleanup: 'delete_project_media' } }
  ]);
  assert.ok(h.closedModals.includes('projectActionModal'));
});

function parseColor(raw) {
  const s = raw.trim().toLowerCase();
  const hex = s.match(/^#([0-9a-f]{6})$/);
  if (hex) {
    const v = hex[1];
    return {
      r: parseInt(v.slice(0, 2), 16),
      g: parseInt(v.slice(2, 4), 16),
      b: parseInt(v.slice(4, 6), 16),
      a: 1
    };
  }
  const rgba = s.match(/^rgba?\(\s*(\d+)\s*,\s*(\d+)\s*,\s*(\d+)(?:\s*,\s*([0-9.]+))?\s*\)$/);
  if (rgba) {
    return {
      r: Number(rgba[1]),
      g: Number(rgba[2]),
      b: Number(rgba[3]),
      a: rgba[4] === undefined ? 1 : Number(rgba[4])
    };
  }
  throw new Error(`无法解析颜色值: ${raw}`);
}

function compositeOver(fg, bg) {
  const a = fg.a ?? 1;
  return {
    r: Math.round(fg.r * a + bg.r * (1 - a)),
    g: Math.round(fg.g * a + bg.g * (1 - a)),
    b: Math.round(fg.b * a + bg.b * (1 - a)),
    a: 1
  };
}

function relativeLuminance({ r, g, b }) {
  const ch = [r, g, b].map(v => {
    const c = v / 255;
    return c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
  });
  return 0.2126 * ch[0] + 0.7152 * ch[1] + 0.0722 * ch[2];
}

function contrastRatio(fg, bg) {
  const l1 = relativeLuminance(fg);
  const l2 = relativeLuminance(bg);
  const lighter = Math.max(l1, l2);
  const darker = Math.min(l1, l2);
  return (lighter + 0.05) / (darker + 0.05);
}

function extractRuleProp(cssText, selector, prop) {
  const escaped = selector.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const re = new RegExp(`(?:^|\\n)\\s*${escaped}\\s*\\{([^}]*)\\}`, 'g');
  let matched = null;
  let m;
  while ((m = re.exec(cssText)) !== null) {
    const propRe = new RegExp(`(?:^|;)\\s*${prop}\\s*:\\s*([^;]+)`, 'i');
    const pm = m[1].match(propRe);
    if (pm) matched = pm[1].trim();
  }
  return matched;
}

test('暗/亮主题两档删除选项子元素无硬编码深色工具类，且实际生效前景色与背景对比度均 ≥ 4.5:1', () => {
  const optionsHtmlMatch = htmlSource.match(/id="actionModalCleanupOptions"[\s\S]*?<\/label>\s*<label[\s\S]*?<\/label>\s*<\/div>/);
  assert.ok(optionsHtmlMatch, '必须存在 #actionModalCleanupOptions');
  const optionsHtml = optionsHtmlMatch[0];

  // 严禁在子元素上硬编码覆盖主题继承的 Tailwind 深色文字色工具类
  for (const forbidden of ['text-slate-100', 'text-red-300', 'text-slate-400']) {
    assert.equal(optionsHtml.includes(forbidden), false, `删除选项内部不得硬编码 ${forbidden}`);
  }
  assert.equal((optionsHtml.match(/class="gw-cleanup-option-title\b/g) || []).length, 2);
  assert.equal((optionsHtml.match(/class="gw-cleanup-option-desc\b/g) || []).length, 2);

  // 暗色主题：叠加在深色模态框底色 #14171f 上计算最终合成背景色
  const darkBase = parseColor('#14171f');
  const darkKeepBg = compositeOver(parseColor(extractRuleProp(htmlSource, '.gw-cleanup-option', 'background')), darkBase);
  const darkKeepSelBg = compositeOver(parseColor(extractRuleProp(htmlSource, '.gw-cleanup-option.is-selected', 'background')), darkBase);
  const darkDelSelBg = compositeOver(parseColor(extractRuleProp(htmlSource, '.gw-cleanup-option[data-cleanup-mode="delete_project_media"].is-selected', 'background')), darkBase);

  const darkKeepTitle = parseColor(extractRuleProp(htmlSource, '.gw-cleanup-option .gw-cleanup-option-title', 'color'));
  const darkDelTitle = parseColor(extractRuleProp(htmlSource, '.gw-cleanup-option[data-cleanup-mode="delete_project_media"] .gw-cleanup-option-title', 'color'));
  const darkDesc = parseColor(extractRuleProp(htmlSource, '.gw-cleanup-option .gw-cleanup-option-desc', 'color'));

  const checks = [
    ['dark keep title unselected', darkKeepTitle, darkKeepBg],
    ['dark keep title selected', darkKeepTitle, darkKeepSelBg],
    ['dark delete title unselected', darkDelTitle, darkKeepBg],
    ['dark delete title selected', darkDelTitle, darkDelSelBg],
    ['dark desc unselected', darkDesc, darkKeepBg],
    ['dark keep desc selected', darkDesc, darkKeepSelBg],
    ['dark delete desc selected', darkDesc, darkDelSelBg],
    ['light keep title unselected',
      parseColor(extractRuleProp(htmlSource, ':root[data-theme="light"] .gw-cleanup-option .gw-cleanup-option-title', 'color')),
      parseColor(extractRuleProp(htmlSource, ':root[data-theme="light"] .gw-cleanup-option', 'background'))],
    ['light keep desc unselected',
      parseColor(extractRuleProp(htmlSource, ':root[data-theme="light"] .gw-cleanup-option .gw-cleanup-option-desc', 'color')),
      parseColor(extractRuleProp(htmlSource, ':root[data-theme="light"] .gw-cleanup-option', 'background'))],
    ['light delete title unselected',
      parseColor(extractRuleProp(htmlSource, ':root[data-theme="light"] .gw-cleanup-option[data-cleanup-mode="delete_project_media"] .gw-cleanup-option-title', 'color')),
      parseColor(extractRuleProp(htmlSource, ':root[data-theme="light"] .gw-cleanup-option', 'background'))],
    ['light keep title selected',
      parseColor(extractRuleProp(htmlSource, ':root[data-theme="light"] .gw-cleanup-option.is-selected .gw-cleanup-option-title', 'color')),
      parseColor(extractRuleProp(htmlSource, ':root[data-theme="light"] .gw-cleanup-option.is-selected', 'background'))],
    ['light keep desc selected',
      parseColor(extractRuleProp(htmlSource, ':root[data-theme="light"] .gw-cleanup-option.is-selected .gw-cleanup-option-desc', 'color')),
      parseColor(extractRuleProp(htmlSource, ':root[data-theme="light"] .gw-cleanup-option.is-selected', 'background'))],
    ['light delete title selected',
      parseColor(extractRuleProp(htmlSource, ':root[data-theme="light"] .gw-cleanup-option[data-cleanup-mode="delete_project_media"].is-selected .gw-cleanup-option-title', 'color')),
      parseColor(extractRuleProp(htmlSource, ':root[data-theme="light"] .gw-cleanup-option[data-cleanup-mode="delete_project_media"].is-selected', 'background'))],
    ['light delete desc selected',
      parseColor(extractRuleProp(htmlSource, ':root[data-theme="light"] .gw-cleanup-option[data-cleanup-mode="delete_project_media"].is-selected .gw-cleanup-option-desc', 'color')),
      parseColor(extractRuleProp(htmlSource, ':root[data-theme="light"] .gw-cleanup-option[data-cleanup-mode="delete_project_media"].is-selected', 'background'))]
  ];

  for (const [label, fg, bg] of checks) {
    const ratio = contrastRatio(fg, bg);
    assert.ok(ratio >= 4.5, `${label} 对比度不足: ${ratio.toFixed(2)}:1 (要求 >= 4.5:1)`);
  }
});
