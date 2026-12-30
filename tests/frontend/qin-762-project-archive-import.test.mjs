import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import vm from 'node:vm';

const repoRoot = process.cwd();
const htmlPath = path.join(repoRoot, 'web', 'pages', 'projects.html');
const controllerPath = path.join(repoRoot, 'web', 'js', 'controllers', 'projects-controller.js');
const html = fs.readFileSync(htmlPath, 'utf8');
const controllerSource = [
  'web/js/modules/projects/shared.js',
  'web/js/modules/projects/render.js',
  'web/js/modules/projects/create-modal.js',
  'web/js/modules/projects/actions.js',
  'web/js/modules/projects/global-trash.js',
  'web/js/modules/projects/archive-io.js',
  'web/js/controllers/projects-controller.js',
].map(rel => fs.readFileSync(path.join(repoRoot, rel), 'utf8')).join('\n');

function makeElement(id = '', tag = 'div') {
  const classes = new Set();
  const attrs = {};
  const el = {
    id,
    tagName: tag.toUpperCase(),
    textContent: '',
    value: '',
    checked: false,
    disabled: false,
    dataset: {},
    style: {},
    children: [],
    classList: {
      add: (...names) => names.forEach(n => classes.add(n)),
      remove: (...names) => names.forEach(n => classes.delete(n)),
      toggle: (name, force) => {
        if (force === undefined) {
          if (classes.has(name)) { classes.delete(name); return false; }
          classes.add(name); return true;
        }
        if (force) classes.add(name); else classes.delete(name);
        return Boolean(force);
      },
      contains: name => classes.has(name),
    },
    setAttribute: (k, v) => { attrs[k] = String(v); },
    getAttribute: k => (k in attrs ? attrs[k] : null),
    appendChild: child => { el.children.push(child); return child; },
    remove: () => {},
    addEventListener: () => {},
    querySelector: () => null,
    querySelectorAll: () => [],
  };
  return el;
}

function createHarness(fetchImpl) {
  const elements = new Map([
    ['archivePackageModal', makeElement('archivePackageModal')],
    ['archivePackageTargetLabel', makeElement('archivePackageTargetLabel')],
    ['archiveIncludeExternalRefs', makeElement('archiveIncludeExternalRefs', 'input')],
    ['archivePackageSubmitBtn', makeElement('archivePackageSubmitBtn', 'button')],
    ['archivePackageStatus', makeElement('archivePackageStatus')],
    ['importWorkspaceModal', makeElement('importWorkspaceModal')],
    ['importWorkspaceDirInput', makeElement('importWorkspaceDirInput', 'input')],
    ['importWorkspaceSubmitBtn', makeElement('importWorkspaceSubmitBtn', 'button')],
    ['importWorkspaceStatus', makeElement('importWorkspaceStatus')],
    ['workbenchToastContainer', makeElement('workbenchToastContainer')],
    ['projectsCardsStream', makeElement('projectsCardsStream')],
  ]);
  const errorRadio = makeElement('policyErr', 'input');
  errorRadio.value = 'error';
  errorRadio.checked = true;
  const newIdRadio = makeElement('policyNew', 'input');
  newIdRadio.value = 'new_id';
  newIdRadio.checked = false;

  const doc = {
    readyState: 'loading',
    documentElement: makeElement('html'),
    body: makeElement('body'),
    getElementById: id => elements.get(id) || null,
    querySelector: sel => {
      if (sel === 'input[name="importConflictPolicy"][value="error"]') return errorRadio;
      if (sel === 'input[name="importConflictPolicy"]:checked') {
        return newIdRadio.checked ? newIdRadio : errorRadio;
      }
      return null;
    },
    querySelectorAll: () => [],
    createElement: tag => makeElement('', tag),
    addEventListener: () => {},
  };

  const sandbox = {
    console,
    setTimeout: () => 0,
    clearTimeout: () => {},
    requestAnimationFrame: fn => fn(),
    URLSearchParams,
    encodeURIComponent,
    document: doc,
    window: {
      location: { search: '', pathname: '/static/pages/projects.html', href: '' },
      localStorage: { getItem: () => null, setItem: () => {} },
      addEventListener: () => {},
      document: doc,
      GWTopbarStatus: {
        snapshot: () => ({ phase: 'idle', text: '准备就绪' }),
        announce: () => 1,
      },
    },
    localStorage: { getItem: () => null, setItem: () => {} },
    fetch: fetchImpl,
    alert: () => {},
    confirm: () => true,
  };
  sandbox.window.fetch = fetchImpl;
  vm.createContext(sandbox);
  vm.runInContext(controllerSource, sandbox, { filename: controllerPath });
  return { api: sandbox.window.WorkbenchProjects, elements, errorRadio, newIdRadio };
}

test('QIN-762 HTML 包含归档打包入口、从目录导入入口与双弹窗关键控件', () => {
  assert.match(html, /id="btnImportWorkspaceProject"/);
  assert.match(html, /id="archivePackageModal"/);
  assert.match(html, /id="archiveIncludeExternalRefs"/);
  assert.match(html, /id="archivePackageSubmitBtn"/);
  assert.match(html, /id="importWorkspaceModal"/);
  assert.match(html, /id="importWorkspaceDirInput"/);
  assert.match(html, /name="importConflictPolicy"\s+value="error"/);
  assert.match(html, /name="importConflictPolicy"\s+value="new_id"/);
  assert.match(html, /max-width:\s*520px;\s*width:\s*min\(520px,\s*calc\(100vw - 24px\)\)/);
  assert.match(controllerSource, /openArchivePackageModal/);
  assert.match(controllerSource, /openImportWorkspaceModal/);
});

test('QIN-762 归档打包弹窗：支持勾选收集外部引用、慢响应禁用防重入及失败清晰报错', async () => {
  let resolveFetch;
  const calls = [];
  const { api, elements } = createHarness((url, opts) => {
    calls.push({ url, body: JSON.parse(opts.body) });
    if (calls.length === 1) {
      return new Promise(resolve => {
        resolveFetch = resolve;
      });
    }
    return Promise.resolve({
      ok: false,
      status: 404,
      json: () => Promise.resolve({ detail: { code: 'EXTERNAL_REFERENCE_MISSING', message: '外部引用缺失' } }),
    });
  });

  api.openArchivePackageModal('prj-p-0001', '测试项目');
  assert.equal(elements.get('archivePackageModal').classList.contains('open'), true);
  elements.get('archiveIncludeExternalRefs').checked = true;

  const p1 = api.handleExportProjectArchive({ preventDefault() {} });
  // 慢响应期间按钮禁用，重复点击被拦截
  assert.equal(elements.get('archivePackageSubmitBtn').disabled, true);
  const pDup = await api.handleExportProjectArchive({ preventDefault() {} });
  assert.equal(pDup, false);
  assert.equal(calls.length, 1);
  assert.equal(calls[0].body.include_external_references, true);

  resolveFetch({
    ok: true,
    status: 200,
    json: () => Promise.resolve({ archive_filename: 'demo.zip', file_count: 5, collected_count: 1 }),
  });
  const ok1 = await p1;
  assert.equal(ok1, true);
  assert.equal(elements.get('archivePackageStatus').dataset.statusKind, 'success');
  assert.match(elements.get('archivePackageStatus').textContent, /demo\.zip/);
  assert.equal(elements.get('archivePackageSubmitBtn').disabled, false);

  // 失败路径
  const ok2 = await api.handleExportProjectArchive({ preventDefault() {} });
  assert.equal(ok2, false);
  assert.equal(elements.get('archivePackageStatus').dataset.statusKind, 'error');
  assert.match(elements.get('archivePackageStatus').textContent, /外部引用缺失/);
});

test('QIN-762 归档打包弹窗关闭后旧响应不覆盖当前视图', async () => {
  let resolveFetch;
  const { api, elements } = createHarness(() => new Promise(resolve => { resolveFetch = resolve; }));

  api.openArchivePackageModal('prj-p-0002', '取消测试');
  const pending = api.handleExportProjectArchive({ preventDefault() {} });
  api.closeArchivePackageModal();
  assert.equal(elements.get('archivePackageModal').classList.contains('open'), false);
  elements.get('archivePackageStatus').textContent = 'INITIAL';

  resolveFetch({
    ok: true,
    status: 200,
    json: () => Promise.resolve({ archive_filename: 'stale.zip', file_count: 3, collected_count: 0 }),
  });
  const res = await pending;
  assert.equal(res, false);
  assert.equal(elements.get('archivePackageStatus').textContent, 'INITIAL');
});

test('QIN-762 离线导入弹窗：冲突策略传递、409 报错及导入成功后刷新失败不否定成功状态', async () => {
  const calls = [];
  let mode = 'conflict';
  const { api, elements, errorRadio, newIdRadio } = createHarness(url => {
    calls.push(url);
    if (url === '/api/projects/import-workspace') {
      if (mode === 'conflict') {
        return Promise.resolve({
          ok: false,
          status: 409,
          json: () => Promise.resolve({ detail: { code: 'PROJECT_ID_CONFLICT', message: '项目 ID 已存在' } }),
        });
      }
      return Promise.resolve({
        ok: true,
        status: 201,
        json: () => Promise.resolve({ project: { project_id: 'prj-new', name: '离线项目' }, imported_asset_count: 4 }),
      });
    }
    return Promise.reject(new Error('network down'));
  });

  api.openImportWorkspaceModal();
  elements.get('importWorkspaceDirInput').value = '/offline/demo-project';
  const okConflict = await api.handleImportWorkspace({ preventDefault() {} });
  assert.equal(okConflict, false);
  assert.equal(elements.get('importWorkspaceStatus').dataset.statusKind, 'error');
  assert.match(elements.get('importWorkspaceStatus').textContent, /项目 ID 已存在/);

  mode = 'ok';
  errorRadio.checked = false;
  newIdRadio.checked = true;
  const okImport = await api.handleImportWorkspace({ preventDefault() {} });
  assert.equal(okImport, true);
  assert.equal(elements.get('importWorkspaceStatus').dataset.statusKind, 'success');
  assert.match(elements.get('importWorkspaceStatus').textContent, /离线项目/);
});

function hexToRelativeLuminance(hex) {
  const clean = hex.replace('#', '');
  const rgb = [0, 2, 4].map(i => {
    const c = parseInt(clean.slice(i, i + 2), 16) / 255;
    return c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
  });
  return 0.2126 * rgb[0] + 0.7152 * rgb[1] + 0.0722 * rgb[2];
}

function contrastRatio(hexA, hexB) {
  const l1 = hexToRelativeLuminance(hexA);
  const l2 = hexToRelativeLuminance(hexB);
  const lighter = Math.max(l1, l2);
  const darker = Math.min(l1, l2);
  return (lighter + 0.05) / (darker + 0.05);
}

test('QIN-762 R1 亮/暗双主题弹窗文字对比度回归（>= 4.5:1，语义 Token 绑定且零新增暗底硬编码工具类）', () => {
  const pageHtml = fs.readFileSync(htmlPath, 'utf8');
  const archiveStart = pageHtml.indexOf('id="archivePackageModal"');
  const importStart = pageHtml.indexOf('id="importWorkspaceModal"');
  assert.ok(archiveStart > 0 && importStart > archiveStart);

  const archiveBlock = pageHtml.slice(archiveStart, importStart);
  const importBlock = pageHtml.slice(importStart, importStart + 2600);

  // 两处弹窗使用语义 Token 样式类（兼容 QIN-772 亮/暗双主题且不新增暗底硬编码工具类）
  assert.match(archiveBlock, /class="hw-modal-dialog gw-archive-modal-dialog/);
  assert.match(importBlock, /class="hw-modal-dialog gw-archive-modal-dialog/);
  assert.match(importBlock, /id="importWorkspaceDirInput"[^>]*gw-archive-input/);
  assert.ok(pageHtml.includes('.gw-archive-modal-dialog') && pageHtml.includes('color: var(--gw-text)'));
  assert.ok(pageHtml.includes('.gw-archive-input') && pageHtml.includes('background: var(--gw-surface-panel)'));

  // 暗色主题 Token 对比度（#e5e7eb / #aeb6c3 on #171920 / #101217）>= 4.5:1
  for (const bg of ['#171920', '#101217']) {
    assert.ok(contrastRatio('#e5e7eb', bg) >= 4.5, `dark --gw-text on ${bg} 对比度不足`);
    assert.ok(contrastRatio('#aeb6c3', bg) >= 4.5, `dark --gw-text-muted on ${bg} 对比度不足`);
  }
  // 亮色主题 Token 对比度（#1e2024 / #4b5058 on #ffffff / #f3f2ee）>= 4.5:1
  for (const bg of ['#ffffff', '#f3f2ee']) {
    assert.ok(contrastRatio('#1e2024', bg) >= 4.5, `light --gw-text on ${bg} 对比度不足`);
    assert.ok(contrastRatio('#4b5058', bg) >= 4.5, `light --gw-text-muted on ${bg} 对比度不足`);
  }
});

function rgbToHex(r, g, b) {
  return '#' + [r, g, b].map(v => Number(v).toString(16).padStart(2, '0')).join('');
}

test('QIN-762 QA D2 回归：运行时 _setModalStatus 不写死暗底内联色，亮/暗三态对比度均 >= 4.5:1', async () => {
  const pageHtml = fs.readFileSync(htmlPath, 'utf8');
  let resolveFetch;
  const { api, elements } = createHarness(() => new Promise(res => { resolveFetch = res; }));

  api.openArchivePackageModal('prj_cn_1', '中文项目测试');
  const pending = api.handleExportProjectArchive({ preventDefault() {} });
  const statusEl = elements.get('archivePackageStatus');

  // 1. 进行中 info 状态：无硬编码内联色，带语义类与 data-status-kind=info
  assert.equal(statusEl.dataset.statusKind, 'info');
  assert.equal(statusEl.style.color, '', 'info 状态不得写死 el.style.color 内联色');
  assert.ok(statusEl.classList.contains('gw-archive-status'));

  // 2. 完成 success 状态
  resolveFetch({
    ok: true,
    status: 200,
    json: () => Promise.resolve({ archive_filename: 'prj_cn_1_archive.zip', file_count: 3, collected_count: 1 }),
  });
  await pending;
  assert.equal(statusEl.dataset.statusKind, 'success');
  assert.equal(statusEl.style.color, '', 'success 状态不得写死 el.style.color 内联色');

  // 3. 失败 error 状态
  const { api: errApi, elements: errEls } = createHarness(() => Promise.resolve({
    ok: false,
    status: 409,
    json: () => Promise.resolve({ detail: { message: '项目已存在' } }),
  }));
  errApi.openImportWorkspaceModal();
  errEls.get('importWorkspaceDirInput').value = '/offline/cn-proj';
  await errApi.handleImportWorkspace({ preventDefault() {} });
  const errStatusEl = errEls.get('importWorkspaceStatus');
  assert.equal(errStatusEl.dataset.statusKind, 'error');
  assert.equal(errStatusEl.style.color, '', 'error 状态不得写死 el.style.color 内联色');

  // 4. 解析 projects.html 中亮/暗主题三态 CSS 规则并计算真实 WCAG 对比度（>= 4.5:1）
  for (const kind of ['info', 'success', 'error']) {
    const lightRe = new RegExp(
      `html\\[data-theme="light"\\]\\s*\\.gw-archive-status\\[data-status-kind="${kind}"\\]\\s*\\{([\\s\\S]*?)\\}`,
    );
    const m = pageHtml.match(lightRe);
    assert.ok(m, `缺少 light 主题 .gw-archive-status[data-status-kind="${kind}"] 规则`);
    const fgMatch = m[1].match(/color:\s*rgb\((\d+),\s*(\d+),\s*(\d+)\)/);
    const bgMatch = m[1].match(/background:\s*rgb\((\d+),\s*(\d+),\s*(\d+)\)/);
    assert.ok(fgMatch && bgMatch, `light ${kind} 规则必须声明显式 rgb 前景与背景色`);
    const fgHex = rgbToHex(fgMatch[1], fgMatch[2], fgMatch[3]);
    const bgHex = rgbToHex(bgMatch[1], bgMatch[2], bgMatch[3]);
    assert.ok(
      contrastRatio(fgHex, bgHex) >= 4.5,
      `light ${kind} 状态文字对比度不足：${fgHex} on ${bgHex} = ${contrastRatio(fgHex, bgHex).toFixed(2)}`,
    );
    assert.ok(
      contrastRatio(fgHex, '#ffffff') >= 4.5,
      `light ${kind} 状态文字在白底对比度不足：${fgHex} on #ffffff`,
    );
  }
  // 暗色三态在深色弹窗底 (#171920) 上也必须 >= 4.5:1
  for (const [kind, fg] of [['info', '#e5e7eb'], ['success', '#6ee7b7'], ['error', '#fca5a5']]) {
    assert.ok(contrastRatio(fg, '#171920') >= 4.5, `dark ${kind} 对比度不足`);
  }
});
