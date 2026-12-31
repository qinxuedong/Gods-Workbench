// [QIN-753] 设置页「项目媒体根路径（Projects Root）」配置卡（真实加载产品脚本 + DOM 宿主）
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { installHost, wait } from './asset-view-harness.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const SETTINGS_HTML = path.join(ROOT, 'web/pages/settings.html');
const SETTINGS_JS = path.join(ROOT, 'web/js/controllers/settings-controller.js');

let scriptSeq = 0;
const tempDirs = [];
test.after(() => {
  for (const dir of tempDirs.splice(0)) {
    try { rmSync(dir, { recursive: true, force: true }); } catch (_) { /* Windows 句柄释放延迟 */ }
  }
});

async function importFreshScript(sourcePath) {
  const dir = mkdtempSync(path.join(tmpdir(), 'gw-qin753-'));
  tempDirs.push(dir);
  const file = path.join(dir, `product-script-${++scriptSeq}.mjs`);
  writeFileSync(file, readFileSync(sourcePath, 'utf8'), 'utf8');
  await import(pathToFileURL(file).href);
}

function jsonResponse(data, status = 200) {
  return {
    ok: status >= 200 && status < 300,
    status,
    headers: { get: name => (String(name).toLowerCase() === 'content-type' ? 'application/json' : null) },
    json: async () => data,
    text: async () => JSON.stringify(data),
  };
}

function readBody(html) {
  const match = html.match(/<body[^>]*>([\s\S]*)<\/body>/i);
  const body = match ? match[1] : html;
  return body.replace(/<script[\s\S]*?<\/script>/gi, '');
}

function patchDocumentGetElementById(document) {
  const orig = document.getElementById.bind(document);
  document.getElementById = id => {
    const key = String(id);
    const inTree = document.querySelector(`[id="${key}"]`);
    return inTree || orig(key);
  };
}

function makeProjectsRootSnapshot({
  configured = false,
  projects_root = null,
  effective_projects_root = '<data_root>/projects',
  default_projects_root = '<data_root>/projects',
  source = 'default',
  revision = 1,
  disk_free_bytes = 512 * 1024 * 1024 * 1024,
  disk_total_bytes = 1024 * 1024 * 1024 * 1024,
  status = 'ok',
  error_code = null,
  error_message = null,
} = {}) {
  return {
    configured,
    projects_root,
    effective_projects_root,
    default_projects_root,
    source,
    revision,
    disk_free_bytes,
    disk_total_bytes,
    status,
    error_code,
    error_message,
  };
}

async function bootSettings({ fetchImpl, section = 'directories', theme = 'dark' } = {}) {
  const requests = [];
  const host = installHost({
    embedded: false,
    theme,
    fetchImpl: async (url, init) => {
      const method = String(init?.method || 'GET').toUpperCase();
      let body = null;
      if (init?.body) {
        try { body = JSON.parse(String(init.body)); } catch (_) { body = String(init.body); }
      }
      const req = { url: String(url), method, body };
      requests.push(req);
      if (fetchImpl) {
        const res = await fetchImpl(req);
        if (res) return res;
      }
      if (req.url.includes('/static/prompt-registry/manifest.json')) {
        return jsonResponse({ snapshotId: 'snap-test', sources: [] });
      }
      if (req.url.includes('/api/asset-registry/preferences/team')) {
        return jsonResponse({ preferences: {} });
      }
      if (req.url.includes('/api/app-info')) {
        return jsonResponse({ version: '1.0.0-test' });
      }
      if (req.url.includes('/api/asset-registry/status')) {
        return jsonResponse({ backend: 'sqlite', ready: true });
      }
      if (req.url.includes('/api/settings/agent-call-limit')) {
        return jsonResponse({ revision: 1, max_model_calls_per_run: 30, saved: false, default_max_model_calls_per_run: 30, min: 1, max: 500, effective: { value: 30, source: 'default' }, env_override: { active: false, valid: false, value: null } });
      }
      return jsonResponse({});
    },
  });

  const html = readFileSync(SETTINGS_HTML, 'utf8');
  host.document.body.innerHTML = readBody(html);
  patchDocumentGetElementById(host.document);
  globalThis.history = { replaceState() {} };
  globalThis.location.pathname = '/static/pages/settings.html';
  globalThis.location.search = `?section=${section}`;
  globalThis.location.hash = `#section=${section}`;
  globalThis.location.href = `http://127.0.0.1:2077/static/pages/settings.html?section=${section}#section=${section}`;
  globalThis.Workspace = {
    api: async (url, init) => {
      const res = await globalThis.fetch(url, init);
      const data = await res.json();
      if (!res.ok) {
        const detail = data?.detail || {};
        const err = new Error(detail.message || `HTTP ${res.status}`);
        err.status = res.status;
        err.code = detail.code || '';
        err.detail = detail;
        throw err;
      }
      return data;
    },
    escapeHtml: value => String(value ?? '').replace(/[&<>"']/g, ch => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[ch])),
    navigate: () => {},
  };

  await importFreshScript(SETTINGS_JS);
  await wait(30);
  return { host, requests, document: host.document };
}

function clickNode(document, selector) {
  const node = document.querySelector(selector);
  assert.ok(node, `找不到节点 ${selector}`);
  node.dispatchEvent({ type: 'click', target: node });
  document.dispatchEvent({ type: 'click', target: node });
}

test('QIN-753 AC3: 加载默认回落、保存自定义路径、更新 revision 与恢复默认闭环', async () => {
  let state = makeProjectsRootSnapshot();
  const { document, requests } = await bootSettings({
    fetchImpl: async req => {
      if (!req.url.includes('/api/settings/projects-root')) return null;
      if (req.method === 'GET') return jsonResponse(state);
      if (req.method === 'PUT') {
        assert.equal(req.body.expected_version, state.revision);
        if (req.body.reset_default) {
          state = makeProjectsRootSnapshot({ revision: state.revision + 1 });
        } else {
          state = makeProjectsRootSnapshot({
            configured: true,
            projects_root: req.body.projects_root,
            effective_projects_root: req.body.projects_root,
            source: 'custom',
            revision: state.revision + 1,
          });
        }
        return jsonResponse(state);
      }
      return null;
    },
  });

  const badge = document.querySelector('#projectsRootSourceBadge');
  const effective = document.querySelector('#projectsRootEffectivePath');
  const disk = document.querySelector('#projectsRootDiskSpace');
  const input = document.querySelector('#projectsRootInput');
  const btnSave = document.querySelector('#btnSaveProjectsRoot');
  const btnReset = document.querySelector('#btnResetProjectsRoot');
  const feedback = document.querySelector('#projectsRootFeedback');

  assert.equal(badge.textContent, '默认回落');
  assert.equal(badge.dataset.source, 'default');
  assert.equal(effective.textContent, '<data_root>/projects');
  assert.match(disk.textContent, /512\.0 GB/);

  // 保存自定义路径
  input.value = '<custom_media_drive>/GW_Projects';
  clickNode(document, '#btnSaveProjectsRoot');
  await wait(30);

  assert.equal(badge.textContent, '用户自定义');
  assert.equal(badge.dataset.source, 'custom');
  assert.equal(effective.textContent, '<custom_media_drive>/GW_Projects');
  assert.equal(feedback.dataset.state, 'ok');
  assert.match(feedback.textContent, /已保存/);

  // 恢复默认（必须携带更新后的 revision=2）
  clickNode(document, '#btnResetProjectsRoot');
  await wait(30);

  const putCalls = requests.filter(r => r.url.includes('/api/settings/projects-root') && r.method === 'PUT');
  assert.equal(putCalls.length, 2);
  assert.equal(putCalls[0].body.expected_version, 1);
  assert.equal(putCalls[1].body.expected_version, 2);
  assert.equal(putCalls[1].body.reset_default, true);
  assert.equal(badge.textContent, '默认回落');
  assert.equal(feedback.dataset.state, 'ok');
});

test('QIN-753 异步/失败: 400 非法路径、409 冲突与 503 写盘失败明确报错且保留用户输入', async () => {
  const errors = [
    { status: 400, detail: { code: 'INVALID_PROJECTS_ROOT', message: '项目媒体根路径必须为绝对路径' } },
    { status: 409, detail: { code: 'VERSION_CONFLICT', message: '存储设置版本冲突，请刷新' } },
    { status: 503, detail: { code: 'STORAGE_WRITE_FAILED', message: '保存项目媒体根路径失败，原配置未变更' } },
  ];
  let idx = 0;
  const { document } = await bootSettings({
    fetchImpl: async req => {
      if (!req.url.includes('/api/settings/projects-root')) return null;
      if (req.method === 'GET') return jsonResponse(makeProjectsRootSnapshot());
      if (req.method === 'PUT') {
        const err = errors[idx++];
        return jsonResponse({ detail: err.detail }, err.status);
      }
      return null;
    },
  });

  const input = document.querySelector('#projectsRootInput');
  const btnSave = document.querySelector('#btnSaveProjectsRoot');
  const feedback = document.querySelector('#projectsRootFeedback');

  for (const [val, expectedText] of [
    ['relative/bad', '绝对路径'],
    ['<drive>/conflict', '保存冲突'],
    ['<drive>/disk_err', '原配置未变更'],
  ]) {
    input.value = val;
    clickNode(document, '#btnSaveProjectsRoot');
    await wait(25);
    assert.equal(feedback.dataset.state, 'error');
    assert.equal(feedback.getAttribute('role'), 'alert');
    assert.match(feedback.textContent, new RegExp(expectedText));
    assert.equal(input.value, val, '失败时必须保留用户输入');
    assert.equal(btnSave.disabled, false);
  }
});

test('QIN-753 异步/慢: 延迟保存期间按钮与输入禁用且不提前标成功（覆盖 300ms 延迟）', async () => {
  let resolvePut;
  const { document } = await bootSettings({
    fetchImpl: async req => {
      if (!req.url.includes('/api/settings/projects-root')) return null;
      if (req.method === 'GET') return jsonResponse(makeProjectsRootSnapshot());
      if (req.method === 'PUT') {
        return await new Promise(resolve => {
          resolvePut = () => resolve(jsonResponse(makeProjectsRootSnapshot({
            configured: true,
            projects_root: req.body.projects_root,
            effective_projects_root: req.body.projects_root,
            source: 'custom',
            revision: 2,
          })));
        });
      }
      return null;
    },
  });

  const input = document.querySelector('#projectsRootInput');
  const btnSave = document.querySelector('#btnSaveProjectsRoot');
  const btnReset = document.querySelector('#btnResetProjectsRoot');
  const feedback = document.querySelector('#projectsRootFeedback');

  input.value = '<slow_drive>/Projects';
  clickNode(document, '#btnSaveProjectsRoot');
  await wait(300);

  assert.equal(btnSave.disabled, true, '300ms 慢响应期间保存按钮必须保持禁用');
  assert.equal(btnReset.disabled, true, '300ms 慢响应期间恢复默认按钮必须保持禁用');
  assert.equal(input.disabled, true, '300ms 慢响应期间输入框必须保持禁用');
  assert.equal(feedback.dataset.state, 'pending', '慢响应未完成前不得提前标成功');

  resolvePut();
  await wait(25);
  assert.equal(btnSave.disabled, false);
  assert.equal(feedback.dataset.state, 'ok');
});

test('QIN-753 异步/取消与乱序: 切换分区取消旧读取，乱序返回仅采纳最新代际快照', async () => {
  const pendingGets = [];
  const { document } = await bootSettings({
    section: 'general',
    fetchImpl: async req => {
      if (!req.url.includes('/api/settings/projects-root')) return null;
      return await new Promise(resolve => {
        pendingGets.push(resolve);
      });
    },
  });

  const dirBtn = document.querySelector('[data-section="directories"]');
  const genBtn = document.querySelector('[data-section="general"]');
  const effective = document.querySelector('#projectsRootEffectivePath');

  // 1. 进入 directories 发起第 1 次读取，随后立即切回 general（取消）
  clickNode(document, '[data-section="directories"]');
  await wait(10);
  assert.equal(pendingGets.length, 1);
  clickNode(document, '[data-section="general"]');
  await wait(10);
  pendingGets[0](jsonResponse(makeProjectsRootSnapshot({
    configured: true,
    projects_root: '<stale_cancelled_path>',
    effective_projects_root: '<stale_cancelled_path>',
    source: 'custom',
    revision: 9,
  })));
  await wait(20);
  assert.notEqual(effective.textContent, '<stale_cancelled_path>', '切走分区后的旧响应不得覆盖当前状态');

  // 2. 连续触发两次读取并乱序返回（第 2 次先返回，第 1 次后返回）
  clickNode(document, '[data-section="directories"]');
  await wait(10);
  clickNode(document, '[data-section="directories"]');
  await wait(10);
  assert.equal(pendingGets.length, 3);

  // 先返回最新（index 2）
  pendingGets[2](jsonResponse(makeProjectsRootSnapshot({
    configured: true,
    projects_root: '<latest_gen_path>',
    effective_projects_root: '<latest_gen_path>',
    source: 'custom',
    revision: 5,
  })));
  await wait(15);
  assert.equal(effective.textContent, '<latest_gen_path>');

  // 再返回较旧（index 1）-> 必须被丢弃
  pendingGets[1](jsonResponse(makeProjectsRootSnapshot({
    configured: true,
    projects_root: '<older_out_of_order_path>',
    effective_projects_root: '<older_out_of_order_path>',
    source: 'custom',
    revision: 2,
  })));
  await wait(15);
  assert.equal(effective.textContent, '<latest_gen_path>', '旧乱序响应不得覆盖最新代际状态');
});

test('QIN-753 异步/写后刷新: 保存成功后背景刷新失败不得否定已成功保存', async () => {
  let getCount = 0;
  const { document } = await bootSettings({
    fetchImpl: async req => {
      if (!req.url.includes('/api/settings/projects-root')) return null;
      if (req.method === 'GET') {
        getCount += 1;
        if (getCount === 1) return jsonResponse(makeProjectsRootSnapshot({ revision: 1 }));
        return jsonResponse({ detail: { code: 'SERVICE_UNAVAILABLE', message: '短暂不可达' } }, 503);
      }
      if (req.method === 'PUT') {
        return jsonResponse(makeProjectsRootSnapshot({
          configured: true,
          projects_root: req.body.projects_root,
          effective_projects_root: req.body.projects_root,
          source: 'custom',
          revision: 2,
        }));
      }
      return null;
    },
  });

  const input = document.querySelector('#projectsRootInput');
  const btnSave = document.querySelector('#btnSaveProjectsRoot');
  const effective = document.querySelector('#projectsRootEffectivePath');
  const feedback = document.querySelector('#projectsRootFeedback');

  input.value = '<saved_ok_drive>/Projects';
  clickNode(document, '#btnSaveProjectsRoot');
  await wait(35);

  assert.equal(getCount >= 2, true, '应触发写后刷新');
  assert.equal(effective.textContent, '<saved_ok_drive>/Projects');
  assert.equal(feedback.dataset.state, 'ok', '写后刷新失败不得否定已成功保存');
});

test('QIN-753 AC3 冷加载与草稿保护: 冷加载自动回填已持久化路径，未提交编辑草稿不被后台刷新覆盖', async () => {
  let state = makeProjectsRootSnapshot({
    configured: true,
    projects_root: '<persisted_media_drive>/GW_Projects',
    effective_projects_root: '<persisted_media_drive>/GW_Projects',
    source: 'custom',
    revision: 3,
  });
  const { document } = await bootSettings({
    section: 'directories',
    fetchImpl: async req => {
      if (!req.url.includes('/api/settings/projects-root')) return null;
      if (req.method === 'GET') return jsonResponse(state);
      if (req.method === 'PUT') {
        state = makeProjectsRootSnapshot({
          configured: !req.body.reset_default,
          projects_root: req.body.reset_default ? null : req.body.projects_root,
          effective_projects_root: req.body.reset_default ? '<data_root>/projects' : req.body.projects_root,
          source: req.body.reset_default ? 'default' : 'custom',
          revision: state.revision + 1,
        });
        return jsonResponse(state);
      }
      return null;
    },
  });

  const input = document.querySelector('#projectsRootInput');
  const badge = document.querySelector('#projectsRootSourceBadge');
  assert.equal(badge.textContent, '用户自定义');
  assert.equal(
    input.value,
    '<persisted_media_drive>/GW_Projects',
    '冷加载已持久化路径时，输入框必须自动回填 snapshot.projects_root'
  );

  // 用户开始编辑未提交草稿后，切换分区再切回不得覆盖草稿
  input.value = '<draft_drive>/Unsaved_Edit';
  input.dispatchEvent({ type: 'input', target: input });
  clickNode(document, '[data-section="general"]');
  clickNode(document, '[data-section="directories"]');
  await wait(30);
  assert.equal(
    input.value,
    '<draft_drive>/Unsaved_Edit',
    '用户正在编辑的未提交草稿不得被重新读取覆盖'
  );

  // 保存成功后清除脏标记，后续切回目录设置应同步服务端最新真值
  clickNode(document, '#btnSaveProjectsRoot');
  await wait(30);
  assert.equal(input.value, '<draft_drive>/Unsaved_Edit');
  state = makeProjectsRootSnapshot({
    configured: true,
    projects_root: '<server_updated_drive>/GW_Projects_V2',
    effective_projects_root: '<server_updated_drive>/GW_Projects_V2',
    source: 'custom',
    revision: 5,
  });
  clickNode(document, '[data-section="general"]');
  clickNode(document, '[data-section="directories"]');
  await wait(30);
  assert.equal(
    input.value,
    '<server_updated_drive>/GW_Projects_V2',
    '保存清脏后重新进入目录分区应回填最新持久化路径'
  );
});

test('QIN-753 UI 主题与响应式结构: 支持 dark/light 主题样式与长路径换行防溢出', () => {
  const html = readFileSync(SETTINGS_HTML, 'utf8');
  assert.match(html, /html\[data-theme="light"\]\s+\.gw-projects-root-path/);
  assert.match(html, /html\[data-theme="light"\]\s+\.gw-projects-root-input/);
  assert.match(html, /word-break:\s*break-all/);
  assert.match(html, /@media\s*\(max-width:\s*900px\)/);
  assert.match(html, /id="projectsRootCard"/);
});
