// [QIN-720] 目录设置：设备与存储链路自检展示、并发模式切换与手动并发配置校验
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

function buildConcurrencySnapshot(revision, mode, manual) {
  const recommended = { video_concurrency: 4, hash_concurrency: 4, embedding_batch_size: 32 };
  return {
    revision,
    mode,
    manual: { ...manual },
    recommended,
    effective: mode === 'manual' ? { ...manual } : { ...recommended },
    detection: {
      cpu_cores: 24,
      physical_cpu_cores: 24,
      available_memory_bytes: 48 * 1024 ** 3,
      available_memory_gb: 48.0,
      cuda_available: true,
      gpu_name: 'NVIDIA GeForce RTX 5090',
      gpu_vram_bytes: 32 * 1024 ** 3,
      gpu_vram_gb: 31.8,
      storage_transport: 'local',
      has_network_mount: false,
      mounts: [{ path: 'D:/Sample/Film', transport: 'local', network: false, filesystem: 'NTFS' }],
    },
    limits: {
      video_concurrency: { min: 1, max: 4 },
      hash_concurrency: { min: 1, max: 4 },
      embedding_batch_size: { min: 1, max: 64, auto_max: 32 },
    },
    updated_at: null,
  };
}

async function bootDirectoryProduct() {
  let revision = 1;
  let mode = 'auto';
  let manual = { video_concurrency: 1, hash_concurrency: 2, embedding_batch_size: 8 };
  const captured = [];
  const fetchImpl = async (url, init) => {
    const method = String(init?.method || 'GET').toUpperCase();
    const textUrl = String(url);
    let body = null;
    if (init?.body) {
      try { body = JSON.parse(String(init.body)); } catch (_) { body = String(init.body); }
    }
    captured.push({ url: textUrl, method, headers: { ...(init?.headers || {}) }, body });
    if (textUrl.includes('/api/asset-auth/status')) {
      return jsonResponse({ authenticated: true, auth_mode: 'local_account', principal: { username: 'tester', role: 'admin' } });
    }
    if (textUrl.includes('/api/asset-registry/facets')) {
      return jsonResponse({ kinds: [], categories: [], tags: [], collections: [], roots: [] });
    }
    if (textUrl.includes('/api/asset-registry/status')) {
      return jsonResponse({ overview: { roots: [] }, jobs: [] });
    }
    if (textUrl.includes('/api/settings/index-concurrency')) {
      if (method === 'PUT') {
        revision += 1;
        mode = String(body?.mode || 'auto') === 'manual' ? 'manual' : 'auto';
        if (mode === 'manual') {
          manual = {
            video_concurrency: Number(body?.video_concurrency),
            hash_concurrency: Number(body?.hash_concurrency),
            embedding_batch_size: Number(body?.embedding_batch_size),
          };
        }
      }
      return jsonResponse(buildConcurrencySnapshot(revision, mode, manual));
    }
    if (textUrl.includes('/api/asset-registry/scan-schedule')) {
      return jsonResponse({
        revision: 1,
        mode: 'off',
        daily_time: '02:30',
        interval_minutes: 60,
        next_run_at: null,
        last_triggered_at: null,
        last_job_id: null,
        last_outcome: '',
        last_message: '',
        has_active_index_job: false,
      });
    }
    if (textUrl.includes('/api/thumbnail-cache')) {
      return jsonResponse({ mode: 'source', directory: '', cache_folder: 'god-cache' });
    }
    if (textUrl.includes('/api/storage-settings/roots')) {
      return jsonResponse({
        roots: [
          { id: 'root_film', path: 'D:/Sample/Film', source: 'persistent', read_only: false, active: true, availability: 'available', aliases: [], alias_candidates: [] },
        ],
        revision: 2,
      });
    }
    if (textUrl.includes('/api/storage-settings')) {
      return jsonResponse({ dirs: { projects: 'D:/Sample/Projects' }, extra_local_entries: [], revision: 1 });
    }
    if (textUrl.includes('/api/workspaces')) {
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
  globalThis.location.search = '?settings=directories&embedded=1';
  globalThis.location.href = 'http://127.0.0.1:2077/static/asset-manager.html?settings=directories&embedded=1';
  globalThis.confirm = () => true;
  globalThis.parent = { postMessage() {} };
  const tree = makeProductTree();
  const main = await loadProduct(tree);
  await bootProduct(host.document);
  await wait(80);
  return { host, document: host.document, tree, main, captured };
}

test('AC1/AC3 目录设置渲染自检结果与自动推荐并发（默认只读）', async () => {
  const run = await bootDirectoryProduct();
  try {
    const overlay = run.document.getElementById('storageSettingsOverlay');
    assert.ok(overlay.querySelector('[data-index-concurrency-settings]'), '目录设置存在索引并发配置区');
    assert.match(overlay.innerHTML, /索引并发与推理批量/);
    assert.match(overlay.innerHTML, /CPU 24 核/);
    assert.match(overlay.innerHTML, /NVIDIA GeForce RTX 5090/);
    assert.match(overlay.innerHTML, /本地磁盘/);
    assert.ok(overlay.querySelector('[data-index-concurrency-mode="auto"]'), '存在自动推荐模式按钮');
    assert.ok(overlay.querySelector('[data-index-concurrency-mode="manual"]'), '存在手动设置模式按钮');
    const videoInput = overlay.querySelector('#directoryVideoConcurrency');
    const hashInput = overlay.querySelector('#directoryHashConcurrency');
    const batchInput = overlay.querySelector('#directoryEmbeddingBatchSize');
    assert.ok(videoInput && hashInput && batchInput, '存在三项并发输入');
    assert.equal(videoInput.getAttribute('value'), '4');
    assert.equal(hashInput.getAttribute('value'), '4');
    assert.equal(batchInput.getAttribute('value'), '32');
    assert.equal(videoInput.hasAttribute('disabled'), true, '自动模式不允许直接编辑数值');
    assert.equal(hashInput.hasAttribute('disabled'), true);
    assert.equal(batchInput.hasAttribute('disabled'), true);
    assert.ok(run.captured.some(item => item.method === 'GET' && item.url.endsWith('/api/settings/index-concurrency')), '进入目录设置读取并发配置');
  } finally {
    dropTree(run.tree);
  }
});

test('AC3 手动设置保存携带 CAS 与范围值，切换自动保留手动值', async () => {
  const run = await bootDirectoryProduct();
  try {
    await run.main.gwCall('settings', 'selectIndexConcurrencyMode', 'manual');
    await wait(20);
    let overlay = run.document.getElementById('storageSettingsOverlay');
    const videoInput = overlay.querySelector('#directoryVideoConcurrency');
    const hashInput = overlay.querySelector('#directoryHashConcurrency');
    const batchInput = overlay.querySelector('#directoryEmbeddingBatchSize');
    assert.equal(videoInput.hasAttribute('disabled'), false, '手动模式输入可编辑');
    assert.equal(videoInput.getAttribute('value'), '1');
    assert.equal(hashInput.getAttribute('value'), '2');
    assert.equal(batchInput.getAttribute('value'), '8');
    videoInput.value = '2';
    hashInput.value = '3';
    batchInput.value = '12';

    await run.main.gwCall('settings', 'saveIndexConcurrencySettings');
    await wait(40);
    const manualPut = run.captured.filter(item => item.method === 'PUT' && item.url.endsWith('/api/settings/index-concurrency')).at(-1);
    assert.ok(manualPut, '保存手动并发配置发出 PUT 请求');
    assert.deepEqual(manualPut.body, {
      expected_version: 1,
      mode: 'manual',
      video_concurrency: 2,
      hash_concurrency: 3,
      embedding_batch_size: 12,
    });
    overlay = run.document.getElementById('storageSettingsOverlay');
    const html = overlay.innerHTML;
    assert.match(html, /手动并发配置已保存/);
    assert.match(html, /当前生效：视频切镜并发 2 · 文件哈希并发 3 · 推理批量 12/);

    await run.main.gwCall('settings', 'selectIndexConcurrencyMode', 'auto');
    await wait(20);
    await run.main.gwCall('settings', 'saveIndexConcurrencySettings');
    await wait(40);
    const autoPut = run.captured.filter(item => item.method === 'PUT' && item.url.endsWith('/api/settings/index-concurrency')).at(-1);
    assert.ok(autoPut, '切换自动模式发出 PUT 请求');
    assert.deepEqual(autoPut.body, { expected_version: 2, mode: 'auto' });
    overlay = run.document.getElementById('storageSettingsOverlay');
    assert.match(overlay.innerHTML, /已切换为自动推荐并发/);
    assert.match(overlay.innerHTML, /当前生效：视频切镜并发 4 · 文件哈希并发 4 · 推理批量 32/);
    assert.equal(overlay.querySelector('#directoryVideoConcurrency').hasAttribute('disabled'), true);
  } finally {
    dropTree(run.tree);
  }
});

test('AC3 手动输入越界在客户端被范围校验拦截且不发 PUT', async () => {
  const run = await bootDirectoryProduct();
  try {
    await run.main.gwCall('settings', 'selectIndexConcurrencyMode', 'manual');
    await wait(20);
    const overlay = run.document.getElementById('storageSettingsOverlay');
    overlay.querySelector('#directoryVideoConcurrency').value = '9';
    overlay.querySelector('#directoryHashConcurrency').value = '3';
    overlay.querySelector('#directoryEmbeddingBatchSize').value = '12';
    const before = run.captured.filter(item => item.method === 'PUT' && item.url.endsWith('/api/settings/index-concurrency')).length;
    await run.main.gwCall('settings', 'saveIndexConcurrencySettings');
    await wait(30);
    const after = run.captured.filter(item => item.method === 'PUT' && item.url.endsWith('/api/settings/index-concurrency')).length;
    assert.equal(after, before, '客户端校验失败不得发 PUT');
    assert.match(run.document.getElementById('storageSettingsOverlay').innerHTML, /视频切镜并发必须为 1–4 的整数/);
  } finally {
    dropTree(run.tree);
  }
});