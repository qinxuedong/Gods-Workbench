// [QIN-789] 同一物理 NAS 目录换盘符/UNC 挂载复用确认弹窗与防静默吞错行为回归测试
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';

const organizeSource = readFileSync(
  new URL('../../web/js/modules/asset-manager/organize.js', import.meta.url),
  'utf8',
);

function extractFunctionSlice(source, startMarker, endMarker) {
  const start = source.indexOf(startMarker);
  assert.ok(start >= 0, `未找到起始标记: ${startMarker}`);
  const end = endMarker ? source.indexOf(endMarker, start) : source.length;
  assert.ok(end > start, `未找到结束标记: ${endMarker}`);
  return source.slice(start, end);
}

// 构造轻量真实 DOM 宿主（事件委托、closest、querySelector、keydown、focus 追踪）
function createMiniDom() {
  const docListeners = new Map();
  let focusedEl = null;

  class MiniElement {
    constructor(tag = 'div', attrs = {}) {
      this.tagName = tag.toUpperCase();
      this.className = '';
      this.attrs = { ...attrs };
      this.dataset = {};
      this.style = {};
      this.disabled = false;
      this.textContent = '';
      this.children = [];
      this.parentNode = null;
      this.listeners = new Map();
      this._innerHTML = '';
    }
    set innerHTML(html) {
      this._innerHTML = String(html || '');
      this.children = [];
      // 解析弹窗中的关键按钮与错误节点，支撑真实 click 派发
      const btnRegex = /<button([^>]*)>([\s\S]*?)<\/button>/g;
      let match;
      while ((match = btnRegex.exec(this._innerHTML))) {
        const rawAttrs = match[1];
        const text = match[2].replace(/<[^>]+>/g, '').trim();
        const btn = new MiniElement('button');
        btn.textContent = text;
        btn.parentNode = this;
        const attrRegex = /([a-zA-Z0-9_-]+)(?:="([^"]*)")?/g;
        let am;
        while ((am = attrRegex.exec(rawAttrs))) {
          const [, k, v = ''] = am;
          btn.attrs[k] = v;
          if (k.startsWith('data-')) {
            const camel = k.slice(5).replace(/-([a-z])/g, (_, c) => c.toUpperCase());
            btn.dataset[camel] = v;
          }
        }
        this.children.push(btn);
      }
      if (this._innerHTML.includes('data-root-alias-error')) {
        const errDiv = new MiniElement('div', { 'data-root-alias-error': '' });
        errDiv.parentNode = this;
        this.children.push(errDiv);
      }
    }
    get innerHTML() {
      return this._innerHTML;
    }
    appendChild(child) {
      child.parentNode = this;
      this.children.push(child);
      return child;
    }
    remove() {
      if (this.parentNode) {
        const idx = this.parentNode.children.indexOf(this);
        if (idx >= 0) this.parentNode.children.splice(idx, 1);
        this.parentNode = null;
      }
    }
    focus() {
      focusedEl = this;
    }
    matches(selector) {
      const m = selector.match(/^\[([a-zA-Z0-9_-]+)(?:="([^"]*)")?\]$/);
      if (m) {
        if (!(m[1] in this.attrs)) return false;
        return m[2] === undefined ? true : this.attrs[m[1]] === m[2];
      }
      return this.tagName.toLowerCase() === selector.toLowerCase();
    }
    closest(selector) {
      let cur = this;
      while (cur) {
        if (cur.matches(selector)) return cur;
        cur = cur.parentNode;
      }
      return null;
    }
    querySelector(selector) {
      return this.querySelectorAll(selector)[0] || null;
    }
    querySelectorAll(selector) {
      const out = [];
      const visit = node => {
        for (const child of node.children) {
          if (child.matches(selector)) out.push(child);
          visit(child);
        }
      };
      visit(this);
      return out;
    }
    addEventListener(type, fn) {
      if (!this.listeners.has(type)) this.listeners.set(type, []);
      this.listeners.get(type).push(fn);
    }
    dispatchClick(target = this) {
      const event = { target, preventDefault() {}, stopPropagation() {} };
      for (const fn of this.listeners.get('click') || []) {
        fn(event);
      }
    }
  }

  const body = new MiniElement('body');
  const triggerBtn = new MiniElement('button', { id: 'triggerBtn' });
  body.appendChild(triggerBtn);
  focusedEl = triggerBtn;

  const document = {
    body,
    get activeElement() {
      return focusedEl;
    },
    createElement(tag) {
      return new MiniElement(tag);
    },
    addEventListener(type, fn) {
      if (!docListeners.has(type)) docListeners.set(type, []);
      docListeners.get(type).push(fn);
    },
    removeEventListener(type, fn) {
      const list = docListeners.get(type) || [];
      const idx = list.indexOf(fn);
      if (idx >= 0) list.splice(idx, 1);
    },
    dispatchKeydown(key) {
      const event = { key, preventDefault() {} };
      for (const fn of [...(docListeners.get('keydown') || [])]) {
        fn(event);
      }
    },
  };

  return { document, body, triggerBtn, getFocused: () => focusedEl };
}

function buildAttachHarness(overrides = {}) {
  const attachSlice = extractFunctionSlice(
    organizeSource,
    'function acceptedAssetIndexJobId(',
    'let boardSourceFocusTarget = null;',
  );
  const helpersSlice = extractFunctionSlice(
    organizeSource,
    'async function fetchPhysicalRootAliasSuggestions(',
    null,
  );
  const dom = createMiniDom();
  const statuses = [];
  const registerCalls = [];
  const confirmCalls = [];
  const reindexCalls = [];
  const floatingRegistrations = [];
  let localLibraries = overrides.localLibraries ? [...overrides.localLibraries] : [];

  const assetManagerApi = {
    getStorageSettings: () => ({ kind: 'getStorageSettings' }),
    getRootAliasSuggestions: payload => ({ kind: 'getRootAliasSuggestions', payload }),
    confirmRootAlias: payload => ({ kind: 'confirmRootAlias', payload }),
    registerAssetRoot: payload => {
      registerCalls.push(payload);
      return { kind: 'registerAssetRoot', payload };
    },
  };

  const apiJsonResponse = async req => {
    if (req.kind === 'getStorageSettings') {
      return overrides.getStorageSettings
        ? overrides.getStorageSettings()
        : { revision: 3, local_libraries: localLibraries };
    }
    if (req.kind === 'getRootAliasSuggestions') {
      return overrides.getRootAliasSuggestions(req.payload);
    }
    if (req.kind === 'confirmRootAlias') {
      confirmCalls.push(req.payload);
      return overrides.confirmRootAlias(req.payload);
    }
    if (req.kind === 'registerAssetRoot') {
      return overrides.registerAssetRoot
        ? overrides.registerAssetRoot(req.payload)
        : { job_id: 'job_new_root_1' };
    }
    throw new Error(`unexpected api request: ${req.kind}`);
  };

  const factory = new Function(
    'document',
    'assetManagerApi',
    'apiJsonResponse',
    'ensureCreateLibraryPathAllowedRoot',
    'applyStorageSettingsData',
    'pathCompareKey',
    'storageCleanName',
    'storageNewExtraId',
    'storageSettingsState',
    'setStatus',
    'reindexAssetSource',
    'markAssetFloatingSurface',
    'refreshIcons',
    'escapeHtml',
    'escapeAttr',
    'getLocalLibraries',
    `
      let localLibraries = getLocalLibraries();
      const _apply = data => {
        applyStorageSettingsData(data);
        if (Array.isArray(data?.local_libraries)) localLibraries = data.local_libraries.slice();
      };
      ${attachSlice.replace(/applyStorageSettingsData\(/g, '_apply(')}
      ${helpersSlice.replace(/applyStorageSettingsData\(/g, '_apply(')}
      return { attachPathToAssetBoard, confirmPhysicalRootReuseModal };
    `,
  );

  const fns = factory(
    dom.document,
    assetManagerApi,
    apiJsonResponse,
    async () => true,
    () => {},
    v => String(v || '').trim().toLowerCase(),
    (v, fb) => String(v || fb || '用户素材').trim(),
    () => 'local_extra_new_1',
    { revision: 3 },
    msg => statuses.push(msg),
    async id => {
      reindexCalls.push(id);
      return { ok: true, data: { job_id: `job_reindex_${id}` } };
    },
    (overlay, opts) => floatingRegistrations.push({ overlay, opts }),
    () => {},
    v => String(v ?? ''),
    v => String(v ?? ''),
    () => localLibraries,
  );

  return {
    ...fns,
    dom,
    statuses,
    registerCalls,
    confirmCalls,
    reindexCalls,
    floatingRegistrations,
  };
}

test('QIN-789 AC2: 别名建议接口返回 403/500 时绝不静默吞错或新建重复根', async () => {
  const err403 = Object.assign(new Error('目标路径不在允许根目录内'), {
    status: 403,
    code: 'PATH_OUTSIDE_ALLOWED_ROOTS',
  });
  const h403 = buildAttachHarness({
    getRootAliasSuggestions: async () => {
      throw err403;
    },
  });
  await assert.rejects(
    () => h403.attachPathToAssetBoard('', 'NAS', '<映射盘素材根>', { atomicRegistration: true }),
    err => err.migrationCode === 'PERMISSION_DENIED' && /尚未授权/.test(err.message),
  );
  assert.equal(h403.registerCalls.length, 0);

  const err500 = Object.assign(new Error('后端探测服务异常'), { status: 500, code: 'INTERNAL_ERROR' });
  const h500 = buildAttachHarness({
    getRootAliasSuggestions: async () => {
      throw err500;
    },
  });
  await assert.rejects(
    () => h500.attachPathToAssetBoard('', 'NAS', '<映射盘素材根>', { atomicRegistration: true }),
    err => err === err500,
  );
  assert.equal(h500.registerCalls.length, 0);
});

test('QIN-789 AC2: 命中历史 removed 根弹出黑金复用确认，防重入并保留原 root_id', async () => {
  let resolveConfirm;
  const h = buildAttachHarness({
    getRootAliasSuggestions: async () => ({
      path: '<映射盘素材根>',
      revision: 7,
      candidates: [
        {
          storage_root_id: 'local_extra_nas_unc',
          name: 'NAS 主库',
          root_id: 'root_orig_1',
          root_status: 'removed',
          asset_count: 3420,
        },
      ],
    }),
    confirmRootAlias: () =>
      new Promise(resolve => {
        resolveConfirm = resolve;
      }),
    getStorageSettings: () => ({
      revision: 8,
      local_libraries: [
        { id: 'local_extra_nas_unc', name: 'NAS 主库', path: '<UNC 素材根>' },
      ],
    }),
  });

  const pending = h.attachPathToAssetBoard('', 'NAS 新盘符', '<映射盘素材根>', {
    atomicRegistration: true,
  });
  await new Promise(r => setTimeout(r, 10));

  const overlay = h.dom.body.children.find(c => c.className.includes('root-alias-confirm-overlay'));
  assert.ok(overlay, '应挂载复用确认浮窗');
  assert.equal(h.floatingRegistrations.length, 1);
  assert.match(overlay.innerHTML, /历史已移除根/);
  assert.match(overlay.innerHTML, /3420 条已有资产/);
  assert.match(overlay.innerHTML, /关联\/恢复已有根（保留原资产 ID 与画布引用）/);
  assert.match(overlay.innerHTML, /仍新建独立副本（显式警示将产生重复索引）/);

  const confirmBtn = overlay.querySelector('[data-root-alias-confirm]');
  assert.ok(confirmBtn);
  // 模拟慢接口期间连点两次：第二次点击应被防重入守卫拦截
  overlay.dispatchClick(confirmBtn);
  assert.equal(confirmBtn.disabled, true);
  overlay.dispatchClick(confirmBtn);
  assert.equal(h.confirmCalls.length, 1);
  assert.equal(h.confirmCalls[0].expected_version, 7);

  resolveConfirm({
    bound: true,
    restored: true,
    storage_root_id: 'local_extra_nas_unc',
    name: 'NAS 主库',
    root_id: 'root_orig_1',
    root_status: 'active',
    revision: 8,
  });

  const source = await pending;
  assert.equal(source.id, 'local_extra_nas_unc');
  assert.equal(source.job_id, 'job_reindex_local_extra_nas_unc');
  assert.equal(h.registerCalls.length, 0, '复用确认不得触发新建根');
  assert.deepEqual(h.reindexCalls, ['local_extra_nas_unc']);
  assert.equal(h.dom.getFocused(), h.dom.triggerBtn, '关闭浮窗后焦点返还触发者');
});

test('QIN-789 AC2: 确认接口 409 冲突展示错误且不静默新建；Esc/取消零写入', async () => {
  const h = buildAttachHarness({
    getRootAliasSuggestions: async () => ({
      path: '<映射盘素材根>',
      revision: 9,
      candidates: [
        {
          storage_root_id: 'local_extra_active',
          name: '活跃 NAS 库',
          root_id: 'root_active_1',
          root_status: 'active',
          asset_count: 120,
        },
      ],
    }),
    confirmRootAlias: async () => {
      throw Object.assign(new Error('版本冲突'), { status: 409, code: 'VERSION_CONFLICT' });
    },
  });

  const pending = h.attachPathToAssetBoard('', 'NAS', '<映射盘素材根>', {
    atomicRegistration: true,
  });
  await new Promise(r => setTimeout(r, 10));

  const overlay = h.dom.body.children.find(c => c.className.includes('root-alias-confirm-overlay'));
  const confirmBtn = overlay.querySelector('[data-root-alias-confirm]');
  overlay.dispatchClick(confirmBtn);
  await new Promise(r => setTimeout(r, 10));

  const errEl = overlay.querySelector('[data-root-alias-error]');
  assert.match(errEl.textContent, /409 版本冲突/);
  assert.equal(confirmBtn.disabled, false, '失败后应解除禁用');
  assert.equal(h.registerCalls.length, 0);

  // 按 Esc 取消关闭，不落盘
  h.dom.document.dispatchKeydown('Escape');
  const result = await pending;
  assert.equal(result, null);
  assert.equal(h.registerCalls.length, 0);
  assert.equal(h.reindexCalls.length, 0);
});

test('QIN-789 AC2: 用户显式点击「仍新建独立副本」后才走新建根流程', async () => {
  const h = buildAttachHarness({
    getRootAliasSuggestions: async () => ({
      path: '<映射盘素材根>',
      revision: 4,
      candidates: [
        {
          storage_root_id: 'local_extra_nas_unc',
          name: 'NAS 主库',
          root_id: 'root_orig_1',
          root_status: 'removed',
          asset_count: 50,
        },
      ],
    }),
    confirmRootAlias: async () => {
      throw new Error('不应调用 confirmRootAlias');
    },
  });

  const pending = h.attachPathToAssetBoard('', '独立副本', '<映射盘素材根>', {
    atomicRegistration: true,
  });
  await new Promise(r => setTimeout(r, 10));

  const overlay = h.dom.body.children.find(c => c.className.includes('root-alias-confirm-overlay'));
  const createNewBtn = overlay.querySelector('[data-root-alias-create-new]');
  assert.ok(createNewBtn);
  overlay.dispatchClick(createNewBtn);

  const source = await pending;
  assert.equal(h.confirmCalls.length, 0);
  assert.equal(h.registerCalls.length, 1);
  assert.equal(source.job_id, 'job_new_root_1');
});
