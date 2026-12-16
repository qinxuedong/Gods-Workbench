// [QIN-719] 目录设置收口：挂载列表迁回、扫描新增入口与定时夜间增量扫描配置真实产品模块校验
import assert from 'node:assert/strict';
import test from 'node:test';
import {
  bootProduct,
  dropTree,
  installHost,
  loadProduct,
  makeProductTree,
  wait,
} from './qin-602-asset-view-harness.mjs';

function jsonResponse(data, status = 200) {
  return {
    status,
    ok: status >= 200 && status < 300,
    headers: { get: name => (String(name).toLowerCase() === 'content-type' ? 'application/json' : null) },
    json: async () => data,
    text: async () => JSON.stringify(data),
  };
}

function patchDocumentGetElementById(document) {
  const orig = document.getElementById.bind(document);
  document.getElementById = id => {
    const key = String(id);
    const inTree = document.querySelector(`[id="${key}"]`);
    return inTree || orig(key);
  };
}

async function bootDirectoryProduct(name = 'directories', role = 'admin', routesHandler = null) {
  const roots = [
    { id: 'root_sys', path: 'D:/Sample/System', source: 'system', read_only: true, active: true, availability: 'available', aliases: [], alias_candidates: [] },
    { id: 'root_film', path: 'D:/Sample/Film', source: 'persistent', read_only: false, active: true, availability: 'available', aliases: [], alias_candidates: [] },
    { id: 'root_offline', path: 'D:/Sample/Offline', source: 'persistent', read_only: false, active: true, availability: 'offline', aliases: [], alias_candidates: [] },
    { id: 'root_removed', path: 'D:/Sample/Removed', source: 'persistent', read_only: false, active: false, availability: 'removed', availability_reason: 'MOUNT_ROOT_REMOVED', availability_message: '允许根已移除', aliases: [], alias_candidates: [] },
  ];
  let scheduleRevision = 3;
  let scheduleSnapshot = {
    revision: scheduleRevision,
    mode: 'off',
    daily_time: '02:30',
    interval_minutes: 60,
    next_run_at: null,
    last_triggered_at: null,
    last_job_id: null,
    last_outcome: '',
    last_message: '',
    has_active_index_job: false,
  };
  const captured = [];
  const fetchImpl = async (url, init, entry) => {
    const method = String(init?.method || 'GET').toUpperCase();
    let body = null;
    if (init?.body) {
      try { body = JSON.parse(String(init.body)); } catch (_) { body = String(init.body); }
    }
    captured.push({ url: String(url), method, headers: { ...(init?.headers || {}) }, body });
    if (routesHandler) {
      const handled = await routesHandler(String(url), init, entry);
      if (handled) return handled;
    }
    if (String(url).includes('/api/asset-auth/status')) {
      return jsonResponse({ authenticated: true, auth_mode: 'local_account', principal: { username: 'tester', role } });
    }
    if (String(url).includes('/api/asset-registry/facets')) {
      return jsonResponse({ kinds: [], categories: [], tags: [], collections: [], roots: [] });
    }
    if (String(url).includes('/api/asset-registry/status')) {
      return jsonResponse({ overview: { roots: [] }, jobs: [] });
    }
    if (String(url).includes('/api/asset-registry/scan-schedule')) {
      if (method === 'PUT') {
        scheduleRevision += 1;
        scheduleSnapshot = {
          ...scheduleSnapshot,
          ...body,
          revision: scheduleRevision,
          next_run_at: body?.mode === 'off' ? null : '2026-12-17T19:15:00Z',
          last_outcome: 'submitted',
          last_job_id: 'job_index_00000007',
          last_message: '已提交定时增量扫描任务 job_index_00000007',
          has_active_index_job: false,
        };
        delete scheduleSnapshot.expected_version;
        return jsonResponse(scheduleSnapshot);
      }
      return jsonResponse(scheduleSnapshot);
    }
    if (String(url).includes('/api/asset-registry/reindex')) {
      return jsonResponse({ job_id: 'job_index_00000009', job: { job_id: 'job_index_00000009', status: 'queued' } }, 202);
    }
    if (String(url).includes('/api/thumbnail-cache')) {
      return jsonResponse({ mode: 'source', directory: '', cache_folder: 'god-cache' });
    }
    if (String(url).includes('/api/storage-settings/roots')) {
      return jsonResponse({ roots, revision: 2 });
    }
    if (String(url).includes('/api/storage-settings')) {
      return jsonResponse({ dirs: { projects: 'D:/Sample/Projects' }, extra_local_entries: [], revision: 1 });
    }
    if (String(url).includes('/api/workspaces')) {
      return jsonResponse({ active_workspace_id: 'ws_local_01', workspaces: [], mappings: [] });
    }
    return jsonResponse({});
  };
  const host = installHost({ embedded: true, theme: 'dark', fetchImpl });
  const nodeProto = Object.getPrototypeOf(host.root);
  if (nodeProto && !nodeProto.contains) {
    nodeProto.contains = function (target) {
      let cur = target;
      while (cur) {
        if (cur === this) return true;
        cur = cur.parentNode;
      }
      return false;
    };
  }
  patchDocumentGetElementById(host.document);
  globalThis.location.search = `?settings=${name}&embedded=1`;
  globalThis.location.href = `http://127.0.0.1:2077/static/asset-manager.html?settings=${name}&embedded=1`;
  globalThis.confirm = () => true;
  globalThis.parent = { postMessage() {} };
  const tree = makeProductTree();
  const main = await loadProduct(tree);
  await bootProduct(host.document);
  await wait(60);
  return { host, document: host.document, tree, main, captured };
}

test('AC1/AC2/AC3 目录设置渲染挂载列表、全库与单来源扫描入口、定时夜间扫描配置控件', async () => {
  const run = await bootDirectoryProduct();
  try {
    const overlay = run.document.getElementById('storageSettingsOverlay');
    assert.ok(overlay.querySelector('[data-allowed-roots-settings]'), '目录设置页渲染挂载列表');
    assert.ok(overlay.querySelector('[data-allowed-root="root_film"]'), '展示已挂载素材文件夹');
    assert.match(overlay.innerHTML, /在线/);
    assert.match(overlay.innerHTML, /已移除/);
    assert.ok(overlay.querySelector('[data-directory-scan-root="root_film"]'), '在线来源可触发单个来源扫描');
    assert.match(overlay.querySelector('[data-directory-scan-root="root_offline"]').outerHTML, /disabled/, '离线来源扫描按钮禁用');
    assert.equal(overlay.querySelector('[data-directory-scan-root="root_removed"]'), null, '已移除来源不得显示扫描入口');

    assert.ok(overlay.querySelector('[data-directory-scan-settings]'), '存在扫描新增 / 重新扫描区');
    assert.match(overlay.innerHTML, /全库扫描新增/);

    assert.ok(overlay.querySelector('[data-directory-schedule-settings]'), '存在定时夜间增量扫描区');
    assert.match(overlay.innerHTML, /定时夜间增量扫描/);
    assert.match(overlay.innerHTML, /每日夜间固定时段/);
    assert.match(overlay.innerHTML, /自定义间隔/);
    assert.match(overlay.innerHTML, /关闭/);
    assert.match(overlay.innerHTML, /id="directoryScanScheduleMode"[^>]*data-gw-select[^>]*class="gw-native-select-input"/, '新增下拉使用公共原生下拉组件规范');
    assert.ok(run.captured.some(item => item.method === 'GET' && item.url.endsWith('/api/asset-registry/scan-schedule')), '进入目录设置读取定时扫描配置');
  } finally {
    dropTree(run.tree);
  }
});

test('AC2 全库与单个已挂载来源触发增量 reindex 并携带幂等键', async () => {
  const run = await bootDirectoryProduct();
  try {
    await run.main.gwCall('settings', 'submitDirectoryScan', '');
    const allRequest = run.captured.filter(item => item.method === 'POST' && item.url.endsWith('/api/asset-registry/reindex')).at(-1);
    assert.ok(allRequest, '全库扫描发出 reindex 请求');
    assert.equal(allRequest.body.background, true);
    assert.equal(allRequest.body.hash_files, true);
    assert.equal(allRequest.body.max_files, 250000);
    assert.equal(allRequest.body.roots, undefined);
    const allKey = Object.entries(allRequest.headers).find(([key]) => key.toLowerCase() === 'idempotency-key')?.[1] || '';
    assert.ok(allKey.startsWith('directory-scan:all:'), `全库幂等键应为 directory-scan:all:*，实际 ${allKey}`);
    await wait(20);
    assert.match(run.document.getElementById('storageSettingsOverlay').innerHTML, /已提交全库扫描新增任务/);

    await run.main.gwCall('settings', 'submitDirectoryScan', 'root_film');
    const singleRequest = run.captured.filter(item => item.method === 'POST' && item.url.endsWith('/api/asset-registry/reindex')).at(-1);
    assert.ok(singleRequest, '单来源扫描发出 reindex 请求');
    assert.deepEqual(singleRequest.body.roots, ['root_film']);
    assert.equal(singleRequest.body.background, true);
    assert.equal(singleRequest.body.hash_files, true);
    const singleKey = Object.entries(singleRequest.headers).find(([key]) => key.toLowerCase() === 'idempotency-key')?.[1] || '';
    assert.ok(singleKey.startsWith('directory-scan:root_film:'), `单来源幂等键应为 directory-scan:root_film:*，实际 ${singleKey}`);
    await wait(20);
    assert.match(run.document.getElementById('storageSettingsOverlay').innerHTML, /已提交该资源文件夹的扫描新增任务/);
  } finally {
    dropTree(run.tree);
  }
});

test('AC3 保存定时夜间增量扫描配置携带期望版本与周期参数并回显调度结果', async () => {
  const run = await bootDirectoryProduct();
  try {
    const modeEl = run.document.getElementById('directoryScanScheduleMode');
    const dailyEl = run.document.getElementById('directoryScanScheduleDailyTime');
    const intervalEl = run.document.getElementById('directoryScanScheduleInterval');
    assert.ok(modeEl && dailyEl && intervalEl, '定时扫描表单字段存在');
    modeEl.value = 'daily';
    dailyEl.value = '03:15';
    intervalEl.value = '90';

    await run.main.gwCall('settings', 'saveDirectoryScheduleSettings');
    const putRequest = run.captured.filter(item => item.method === 'PUT' && item.url.endsWith('/api/asset-registry/scan-schedule')).at(-1);
    assert.ok(putRequest, '保存定时扫描配置发出 PUT 请求');
    assert.equal(putRequest.body.expected_version, 3);
    assert.equal(putRequest.body.mode, 'daily');
    assert.equal(putRequest.body.daily_time, '03:15');
    assert.equal(putRequest.body.interval_minutes, 90);
    await wait(20);
    const html = run.document.getElementById('storageSettingsOverlay').innerHTML;
    assert.match(html, /定时增量扫描配置已保存/);
    assert.match(html, /2026-12-17T19:15:00Z/);
    assert.match(html, /job_index_00000007/);
    assert.match(html, /已提交/);
  } finally {
    dropTree(run.tree);
  }
});

test('AC1 权限子页不再渲染挂载列表，仅引导前往目录设置', async () => {
  const run = await bootDirectoryProduct('permissions');
  try {
    const overlay = run.document.getElementById('storageSettingsOverlay');
    assert.equal(overlay.querySelector('[data-allowed-roots-settings]'), null, '权限子页不渲染允许根列表');
    assert.ok(overlay.querySelector('[data-allowed-roots-migrated]'), '权限子页显示迁移提示');
    assert.match(overlay.innerHTML, /目录设置/);
    assert.match(overlay.innerHTML, /settings\.html\?section=directories/);
  } finally {
    dropTree(run.tree);
  }
});