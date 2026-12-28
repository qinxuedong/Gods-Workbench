// Copyright 2026 qinxuedong (Gods-Workbench Authors)
// SPDX-License-Identifier: FSL-1.1-Apache-2.0
//
// Licensed under the Functional Source License, Version 1.1, Apache 2.0
// Future License (the "License"); you may not use this file except in
// compliance with the License. You may obtain a copy of the License at
//     https://fsl.software/
//
// Unless required by applicable law or agreed to in writing, software
// distributed under the License is distributed on an "AS IS" BASIS,
// WITHOUT WARRANTIES OR CONDITIONS OF ANY KIND, either express or implied.
// See the License for the specific language governing permissions and
// limitations under the License.

/**
 * QIN-823（#1192）前端真实行为契约测试：
 * 1. AC3 + B3 + B6 + B7：加载真实 web/js/modules/asset-manager.js，验证搜索模式徽标（hybrid 与任意 reason 下的 lexical_only）、
 *    点击直达 /static/pages/settings.html?section=smart-search、搜索态默认 relevance 排序状态机与清空恢复；
 * 2. AC4 + B8 + B9 + QIN-727 防撞：验证多选工具栏独立属性 data-registry-bulk-content-labels 不与 QIN-727 详情块冲突、
 *    未配置 VLM 409 可点击通知直达设置页、真实字段（scanned / assets / generated / reused / skipped / failed）、
 *    部分失败保留统计、cancelled/interrupted 区分、并发忙锁不递增 seq、写后刷新及刷新失败不覆写打标成功、2s/121s 慢任务分级与连续 3 次轮询错误止损；
 * 3. AC4 外壳侧栏菜单（web/js/controllers/assets-controller.js）：验证 organizeBridge() 为空时的显式初始化提示、
 *    未配置 VLM 不禁用菜单并弹可点击前往设置 Toast、已配置时经桥接调用 runContentLabelJob；
 * 4. AC5 + B10（web/pages/settings.html + web/js/controllers/settings.js）：验证扁平下载字节进度、六态状态机、
 *    下载期间禁用镜像下拉、pagehide/beforeunload 清理 pollTimer 及 ?section=smart-search 路由激活。
 */

import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import {createAssetViewHost, wait} from './qin-602-asset-view-harness.mjs';

const ROOT = path.resolve(import.meta.dirname, '..', '..');

function jsonResponse(body, status = 200) {
  return {
    ok: status >= 200 && status < 300,
    status,
    headers: new Map([['content-type', 'application/json']]),
    async json() { return body; },
    async text() { return JSON.stringify(body); },
  };
}

function makeSampleAsset(id = 'ast_vlm_1', name = 'BunnySitting.jpg') {
  return {
    asset_id: id,
    id,
    name,
    kind: 'image',
    size_bytes: 2048,
    width: 640,
    height: 480,
    created_at: '2026-01-02T00:00:00Z',
    version: 1,
    tags: [],
    content_labels: [],
    root_id: 'root_0123456789abcdef01234567',
    storage_root_id: 'root_0123456789abcdef01234567',
    canonical_relpath: name,
  };
}

function withManagedTimers(fn) {
  return async () => {
    const activeTimers = new Set();
    const origSetTimeout = globalThis.setTimeout;
    const origSetInterval = globalThis.setInterval;
    const origClearTimeout = globalThis.clearTimeout;
    const origClearInterval = globalThis.clearInterval;
    const origCSS = globalThis.CSS;
    if (!globalThis.CSS) {
      globalThis.CSS = { escape: (v) => String(v) };
    }
    globalThis.setTimeout = (cb, ms, ...args) => {
      const h = origSetTimeout((...a) => {
        activeTimers.delete(h);
        return cb(...a);
      }, ms, ...args);
      activeTimers.add(h);
      return h;
    };
    globalThis.setInterval = (cb, ms, ...args) => {
      const h = origSetInterval(cb, ms, ...args);
      activeTimers.add(h);
      return h;
    };
    try {
      await fn();
    } finally {
      for (const h of activeTimers) {
        origClearTimeout(h);
        origClearInterval(h);
      }
      activeTimers.clear();
      globalThis.setTimeout = origSetTimeout;
      globalThis.setInterval = origSetInterval;
      if (origCSS !== undefined) globalThis.CSS = origCSS;
    }
  };
}

test('QIN-823 AC3/B3/B6/B7: 真实 asset-manager.js 双轨徽标（全 reason）、?section=smart-search 跳转与排序状态机', withManagedTimers(async () => {
  const assetListRequests = [];
  let responseMode = 'hybrid';
  let responseReason = null;

  const host = await createAssetViewHost({
    tab: 'registry',
    fetchImpl: async (url) => {
      const href = String(url);
      if (href.includes('/api/asset-registry/assets?') || href.endsWith('/api/asset-registry/assets')) {
        assetListRequests.push(href);
        return jsonResponse({
          items: [makeSampleAsset('ast_1', 'BunnySitting.jpg')],
          assets: [makeSampleAsset('ast_1', 'BunnySitting.jpg')],
          total: 1,
          offset: 0,
          limit: 100,
          has_more: false,
          search_mode: responseMode,
          semantic_reason: responseReason,
        });
      }
      return null;
    },
  });

  try {
    // 1. 初始无搜索词：默认排序为 newest，无相关性选项，无模式徽标
    host.main.setRegistryQuery('');
    const idleToolbar = host.toolbar('registry');
    assert.doesNotMatch(idleToolbar, /data-search-mode=/);
    assert.doesNotMatch(idleToolbar, /data-registry-select-option="relevance"/);

    // 2. 输入搜索词后进入混合检索态：默认请求 sort=relevance，渲染「语义+关键词」徽标与「相关性」排序选项
    responseMode = 'hybrid';
    responseReason = null;
    assetListRequests.length = 0;
    host.main.setRegistryQuery('兔子');
    await host.main.refreshRegistryAssets(false);
    assert.ok(assetListRequests.length >= 1, '应发起资产列表请求');
    assert.match(assetListRequests.at(-1), /sort=relevance/, '搜索态默认必须携带 sort=relevance');
    assert.match(assetListRequests.at(-1), /search=/);
    const hybridToolbar = host.toolbar('registry');
    assert.match(hybridToolbar, /data-search-mode="hybrid"/);
    assert.match(hybridToolbar, /语义\+关键词/);
    assert.match(hybridToolbar, /data-registry-select-option="relevance"/);

    // 3. 降级为 lexical_only（即使 semantic_reason 是未列在旧白名单的 index_storage_error / query_vector_encode_error / null）
    for (const reason of ['feature_disabled', 'index_storage_error', 'query_vector_encode_error', null]) {
      responseMode = 'lexical_only';
      responseReason = reason;
      await host.main.refreshRegistryAssets(false);
      const degradedToolbar = host.toolbar('registry');
      assert.match(degradedToolbar, /data-search-mode="lexical_only"/, `reason=${String(reason)} 必须渲染 lexical_only 引导按钮`);
      assert.match(degradedToolbar, /data-open-visual-search-settings/);
      assert.match(degradedToolbar, /仅关键词 · 前往设置开启/);
    }

    // 4. 点击引导按钮跳转至 /static/pages/settings.html?section=smart-search（禁止旧 hash #smart-search）
    host.main.render();
    await wait(20);
    const guideBtn = host.root.querySelector('[data-open-visual-search-settings]');
    assert.ok(guideBtn, '工具栏应真实挂载引导按钮');
    globalThis.window.location.href = 'http://127.0.0.1:2077/static/pages/assets.html';
    host.root.dispatchEvent({type: 'click', bubbles: true, target: guideBtn, preventDefault() {}, stopPropagation() {}});
    assert.equal(globalThis.window.location.href, '/static/pages/settings.html?section=smart-search');

    // 5. 手动切换 sort=newest 后，继续搜索应保持 sort=newest；清空搜索再重新搜索应恢复默认 relevance
    const newestOpt = host.root.querySelector('[data-registry-select-kind="sort"][data-registry-select-option="newest"]');
    assert.ok(newestOpt, '应渲染 newest 排序选项');
    assetListRequests.length = 0;
    host.root.dispatchEvent({type: 'click', bubbles: true, target: newestOpt, preventDefault() {}, stopPropagation() {}});
    await wait(30);
    assert.ok(assetListRequests.some(u => u.includes('sort=newest')), '搜索态手动选择 newest 必须发送 sort=newest');

    host.main.setRegistryQuery('');
    assetListRequests.length = 0;
    await host.main.refreshRegistryAssets(false);
    assert.ok(assetListRequests.at(-1).includes('sort=newest'), '清空搜索后应保持 newest');

    host.main.setRegistryQuery('日落');
    assetListRequests.length = 0;
    await host.main.refreshRegistryAssets(false);
    assert.ok(assetListRequests.at(-1).includes('sort=relevance'), '重新进入非空搜索应重置回 relevance');
  } finally {
    host.dispose();
  }
}));

test('QIN-823 AC4/B8/B9: 真实 asset-manager.js VLM 批量打标、QIN-727 防撞、未配置 409 可点击引导、真实字段、并发锁与写后刷新', withManagedTimers(async () => {
  const jobPosts = [];
  let listFetchCount = 0;
  let postBehavior = 'unconfigured_409';
  let pollQueue = [];
  let listShouldFail = false;

  const sample = makeSampleAsset('ast_vlm_1', 'HeroShot.jpg');

  const host = await createAssetViewHost({
    tab: 'registry',
    fetchImpl: async (url, init = {}) => {
      const href = String(url);
      const method = String(init.method || 'GET').toUpperCase();
      if (href.includes('/api/asset-registry/assets?') || href.endsWith('/api/asset-registry/assets')) {
        listFetchCount += 1;
        if (listShouldFail) {
          return jsonResponse({detail: {message: '模拟刷新失败'}}, 500);
        }
        return jsonResponse({
          items: [sample],
          assets: [sample],
          total: 1,
          offset: 0,
          limit: 100,
          has_more: false,
          search_mode: 'lexical_only',
          semantic_reason: null,
        });
      }
      if (href.includes('/api/asset-registry/content-labels/jobs') && method === 'POST') {
        const body = init.body ? JSON.parse(String(init.body)) : {};
        jobPosts.push({href, body, idempotencyKey: init.headers?.['Idempotency-Key']});
        if (postBehavior === 'unconfigured_409') {
          return jsonResponse({
            detail: {code: 'VLM_NOT_CONFIGURED', message: '尚未配置可用的 VLM 视觉模型'},
          }, 409);
        }
        return jsonResponse({job_id: 'job_vlm_001', status: 'queued'}, 202);
      }
      if (href.includes('/api/asset-registry/workspace-jobs/job_vlm_001')) {
        const next = pollQueue.length ? pollQueue.shift() : {status: 'succeeded', result: {assets: 1, generated: 1, reused: 0, skipped: 0, failed: 0}};
        if (next instanceof Error) throw next;
        if (next && next.__httpError) return jsonResponse({detail: {message: next.message}}, next.__httpError);
        return jsonResponse({job: {job_id: 'job_vlm_001', ...next}});
      }
      return null;
    },
  });

  try {
    // 1. 确认 QIN-727 防撞：在 root 内点击 [data-registry-content-labels="ast_vlm_1"] 不得触发批量打标 POST
    jobPosts.length = 0;
    const fakeQ727Block = host.document.createElement('div');
    fakeQ727Block.setAttribute('data-registry-content-labels', 'ast_vlm_1');
    host.root.appendChild(fakeQ727Block);
    host.root.dispatchEvent({type: 'click', bubbles: true, target: fakeQ727Block, preventDefault() {}, stopPropagation() {}});
    await wait(20);
    assert.equal(jobPosts.length, 0, '点击 QIN-727 详情块绝不能误触发批量 VLM 打标任务');

    // 2. 选中素材并验证多选工具栏使用 data-registry-bulk-content-labels；409 未配置时弹 document.body 可点击通知直达设置页
    host.main.setRegistryAssets([sample]);
    host.main.render();
    await wait(20);
    // 勾选卡片复选框以真实进入多选态
    const selectTrigger = host.root.querySelector('[data-registry-select="ast_vlm_1"]')
      || host.root.querySelector('[data-registry-card="ast_vlm_1"]');
    assert.ok(selectTrigger, '应渲染素材卡片以触发真实多选态');
    host.root.dispatchEvent({type: 'click', bubbles: true, shiftKey: false, ctrlKey: true, metaKey: false, target: selectTrigger, preventDefault() {}, stopPropagation() {}});
    await wait(20);
    const bridge = globalThis.window.GWAssetOrganizeBridge;
    assert.ok(bridge && typeof bridge.runContentLabelJob === 'function', 'GWAssetOrganizeBridge 必须暴露 runContentLabelJob');
    assert.ok(typeof bridge.runContentLabelJobForSelected === 'function', 'GWAssetOrganizeBridge 必须暴露 runContentLabelJobForSelected');
    assert.ok(typeof bridge.submitContentLabelJob === 'function', 'GWAssetOrganizeBridge 必须暴露 submitContentLabelJob');

    const bulkBtn = host.root.querySelector('[data-registry-bulk-content-labels]');
    assert.ok(bulkBtn, '多选工具栏必须渲染独立属性 data-registry-bulk-content-labels');

    // 2a. 点击多选工具栏按钮，后端返回 409 未配置 VLM → document.body 通知内可点击「前往设置」直达 ?section=smart-search
    postBehavior = 'unconfigured_409';
    globalThis.window.location.href = 'http://127.0.0.1:2077/static/pages/assets.html';
    host.root.dispatchEvent({type: 'click', bubbles: true, target: bulkBtn, preventDefault() {}, stopPropagation() {}});
    await wait(40);
    assert.equal(jobPosts.length, 1);
    assert.deepEqual(jobPosts[0].body, {asset_ids: ['ast_vlm_1']});
    assert.ok(jobPosts[0].idempotencyKey, 'POST 必须携带 Idempotency-Key');
    const actionBtn = host.document.body.querySelector('[data-asset-notice] [data-asset-notice-action]');
    assert.ok(actionBtn, '409 未配置时必须在 document.body 通知中渲染可点击前往设置按钮');
    actionBtn.dispatchEvent({type: 'click', bubbles: true, target: actionBtn, preventDefault() {}, stopPropagation() {}});
    assert.equal(globalThis.window.location.href, '/static/pages/settings.html?section=smart-search');

    // 3. 测试成功态（真实字段 assets/generated/reused/skipped/failed + 写后刷新）与慢任务 2s 提示
    postBehavior = 'ok';
    jobPosts.length = 0;
    const progressLogs = [];
    let fakeNow = 1000;
    const fakeClock = () => fakeNow;

    pollQueue = [
      {status: 'running', scanned: 2},
      {status: 'running', scanned: 5},
      {status: 'succeeded', scanned: 6, result: {assets: 6, generated: 4, reused: 1, skipped: 1, failed: 0}},
    ];
    const beforeRefresh = listFetchCount;
    const res = await bridge.runContentLabelJobForSelected({
      now: fakeClock,
      sleep: async () => { fakeNow += 2100; },
      pollIntervalMs: 100,
      slowNoticeMs: 2000,
      timeoutMs: 120000,
      onProgress: (msg) => progressLogs.push(msg),
    });
    assert.equal(res.ok, true);
    assert.equal(res.status, 'succeeded');
    assert.match(res.message, /共 6 项/);
    assert.match(res.message, /新生成 4 项/);
    assert.match(res.message, /复用 1 项/);
    assert.match(res.message, /跳过 1 项/);
    assert.ok(listFetchCount > beforeRefresh, '打标成功后必须触发写后列表刷新');
    assert.ok(progressLogs.some(m => m.includes('已扫描 2 项')), '必须读取顶层 job.scanned');
    assert.ok(progressLogs.some(m => m.includes('请稍候')), '超过 2s 必须触发慢任务中间提示');

    // 4a. 部分失败（status=failed 但 generated=2, failed=3）保留两者计数
    pollQueue = [
      {status: 'failed', result: {assets: 5, generated: 2, reused: 0, skipped: 0, failed: 3}},
    ];
    const partialRes = await bridge.runContentLabelJobForSelected({
      now: () => 1000, sleep: async () => {},
    });
    assert.equal(partialRes.ok, false);
    assert.equal(partialRes.status, 'failed');
    assert.match(partialRes.message, /新生成 2 项/);
    assert.match(partialRes.message, /失败 3 项/);

    // 4b. cancelled 与 interrupted 显式区分（不得混报为失败）
    pollQueue = [{status: 'cancelled'}];
    const cancelRes = await bridge.runContentLabelJobForSelected({now: () => 1000, sleep: async () => {}});
    assert.equal(cancelRes.status, 'cancelled');
    assert.match(cancelRes.message, /已取消/);

    pollQueue = [{status: 'interrupted'}];
    const intRes = await bridge.runContentLabelJobForSelected({now: () => 1000, sleep: async () => {}});
    assert.equal(intRes.status, 'interrupted');
    assert.match(intRes.message, /已中断/);

    // 4c. 写后刷新失败不得覆写打标成功
    listShouldFail = true;
    pollQueue = [{status: 'succeeded', result: {assets: 2, generated: 2, reused: 0, skipped: 0, failed: 0}}];
    const refreshFailRes = await bridge.runContentLabelJobForSelected({now: () => 1000, sleep: async () => {}});
    assert.equal(refreshFailRes.ok, true);
    assert.equal(refreshFailRes.refreshed, false);
    assert.match(refreshFailRes.message, /VLM 自动打标完成/);
    assert.match(refreshFailRes.message, /列表刷新失败/);
    listShouldFail = false;

    // 4d. 连续 3 次轮询错误立刻止损（禁止静默吞错死等）
    pollQueue = [
      {__httpError: 503, message: '服务暂不可用'},
      {__httpError: 503, message: '服务暂不可用'},
      {__httpError: 503, message: '服务暂不可用'},
    ];
    const pollErrRes = await bridge.runContentLabelJobForSelected({
      now: () => 1000, sleep: async () => {}, maxConsecutiveErrors: 3,
    });
    assert.equal(pollErrRes.ok, false);
    assert.equal(pollErrRes.status, 'poll_error');
    assert.match(pollErrRes.message, /连续失败（3 次）/);

    // 4e. 121s 超时降级提示
    let t = 0;
    pollQueue = [
      {status: 'running', scanned: 1},
      {status: 'running', scanned: 2},
    ];
    const timeoutRes = await bridge.runContentLabelJobForSelected({
      now: () => t,
      sleep: async () => { t += 61000; },
      timeoutMs: 120000,
    });
    assert.equal(timeoutRes.ok, false);
    assert.equal(timeoutRes.status, 'timeout');
    assert.match(timeoutRes.message, /仍在后台运行/);

    // 4f. 并发忙锁：二次触发返回 busy 且绝不递增 seq
    let releaseFirst;
    const firstGate = new Promise(resolve => { releaseFirst = resolve; });
    pollQueue = [{status: 'running', scanned: 1}, {status: 'succeeded', result: {assets: 1, generated: 1}}];
    const p1 = bridge.runContentLabelJobForSelected({
      now: () => 1000,
      sleep: async () => { await firstGate; },
    });
    await wait(15);
    const p2 = await bridge.runContentLabelJobForSelected({now: () => 1000, sleep: async () => {}});
    assert.equal(p2.ok, false);
    assert.equal(p2.status, 'busy');
    releaseFirst();
    const r1 = await p1;
    assert.equal(r1.ok, true);
    assert.equal(p2.seq, r1.seq, '忙锁拒绝时不得递增 registryContentLabelJobSeq');
  } finally {
    host.dispose();
  }
}));

test('QIN-823 AC4/B8/B9: 外壳侧栏 assets-controller.js 不再裸调 fetch，未配置可点击引导且桥接空态显式提示', () => {
  const controllerSrc = fs.readFileSync(
    path.join(ROOT, 'web/js/controllers/assets-controller.js'),
    'utf8',
  );
  // 严禁在 assets-controller.js 中裸调 POST /api/asset-registry/content-labels/jobs
  assert.doesNotMatch(
    controllerSrc,
    /fetch\(\s*['"]\/api\/asset-registry\/content-labels\/jobs['"]/,
    'assets-controller.js 不得绕过桥接裸调 /api/asset-registry/content-labels/jobs',
  );
  // 必须经 currentBridge.runContentLabelJob 调用，并在桥接未就绪时给出显式初始化提示
  assert.match(controllerSrc, /currentBridge\?\.runContentLabelJob/);
  assert.match(controllerSrc, /素材库视图正在初始化，请稍后重试 VLM 图片自动打标/);
  // 未配置 VLM 时不禁用菜单项，改为 data-vlm-configured="false" 并在点击时弹可点击前往设置 Toast
  assert.match(controllerSrc, /contentLabelButton\.dataset\.vlmConfigured\s*=\s*configured\s*\?\s*'true'\s*:\s*'false'/);
  assert.match(controllerSrc, /data-shell-organize-toast-action/);
  assert.match(controllerSrc, /\/static\/pages\/settings\.html\?section=smart-search/);
});

test('QIN-823 AC5/B10: settings.html 真实内联脚本扁平字节进度、六态状态机、mirrorSelect 禁用与卸载清理 + settings.js 路由', async () => {
  const settingsHtml = fs.readFileSync(path.join(ROOT, 'web/pages/settings.html'), 'utf8');
  const settingsJs = fs.readFileSync(path.join(ROOT, 'web/js/controllers/settings.js'), 'utf8');

  // 验证 settings.js 确实解析 ?section= 参数并激活 smart-search 面板
  assert.match(settingsJs, /URLSearchParams\(window\.location\.search\)|searchParams\.get\(['"]section['"]\)/);
  assert.match(settingsHtml, /data-panel="smart-search"/);

  // 提取 settings.html 中包含 shotVectorStatus 的真实 <script> 块并在最小 DOM 沙箱中执行
  const scriptMatches = [...settingsHtml.matchAll(/<script>([\s\S]*?)<\/script>/g)];
  const shotScriptMatch = scriptMatches.find(m => m[1].includes("getElementById('shotVectorStatus')"));
  assert.ok(shotScriptMatch, 'settings.html 必须包含 shotVectorStatus 控制脚本');

  const makeEl = (id) => {
    const classes = new Set();
    const attrs = new Map();
    const listeners = new Map();
    return {
      id,
      textContent: '',
      value: 'auto',
      disabled: false,
      classList: {
        add(c) { classes.add(c); },
        remove(c) { classes.delete(c); },
        toggle(c, f) { if (f === undefined ? !classes.has(c) : Boolean(f)) classes.add(c); else classes.delete(c); },
        contains(c) { return classes.has(c); },
      },
      setAttribute(k, v) { attrs.set(k, String(v)); },
      getAttribute(k) { return attrs.get(k) ?? null; },
      addEventListener(type, fn) {
        if (!listeners.has(type)) listeners.set(type, []);
        listeners.get(type).push(fn);
      },
      async trigger(type) {
        for (const fn of (listeners.get(type) || [])) await fn();
      },
    };
  };

  const nodes = {
    shotVectorStatus: makeEl('shotVectorStatus'),
    shotVectorCount: makeEl('shotVectorCount'),
    shotVectorToggle: makeEl('shotVectorToggle'),
    shotVectorMirror: makeEl('shotVectorMirror'),
    shotVectorDownloadBtn: makeEl('shotVectorDownloadBtn'),
    shotVectorDownloadProgress: makeEl('shotVectorDownloadProgress'),
  };

  let nextStatusPayload = {
    enabled: false,
    onnx_ready: false,
    runtime_backend: null,
    message: '模型尚未下载',
    image_vector_count: 12,
    shot_vector_count: 34,
    download_job: null,
  };

  const winListeners = new Map();
  let activeIntervals = new Map();
  let nextTimerId = 1;
  let clearedTimers = [];

  const sandbox = {
    document: {
      getElementById: (id) => nodes[id] || null,
    },
    window: {
      addEventListener: (type, fn) => {
        if (!winListeners.has(type)) winListeners.set(type, []);
        winListeners.get(type).push(fn);
      },
    },
    fetch: async () => jsonResponse(nextStatusPayload),
    setInterval: (fn) => {
      const id = nextTimerId++;
      activeIntervals.set(id, fn);
      return id;
    },
    clearInterval: (id) => {
      clearedTimers.push(id);
      activeIntervals.delete(id);
    },
    Number,
    String,
    Error,
    JSON,
    Promise,
  };

  vm.runInNewContext(shotScriptMatch[1], sandbox);
  await wait(20);

  // 状态 1：idle / null
  assert.equal(nodes.shotVectorCount.textContent, '已存图片向量：12 · 镜头帧向量：34');
  assert.equal(nodes.shotVectorDownloadBtn.disabled, false);
  assert.equal(nodes.shotVectorMirror.disabled, false);
  assert.equal(nodes.shotVectorDownloadProgress.classList.contains('hidden'), true);

  // 状态 2：running（读取顶层扁平字段 file / downloaded_bytes / total_bytes，禁用 mirrorSelect 并启动轮询）
  nextStatusPayload = {
    ...nextStatusPayload,
    download_job: {
      status: 'running',
      file: 'vision_model_fp16.onnx',
      downloaded_bytes: 52428800,
      total_bytes: 104857600,
    },
  };
  await nodes.shotVectorDownloadBtn.trigger('click');
  await wait(20);
  assert.equal(nodes.shotVectorDownloadBtn.disabled, true);
  assert.equal(nodes.shotVectorMirror.disabled, true, '下载运行中必须禁用镜像选择下拉');
  assert.equal(nodes.shotVectorDownloadProgress.classList.contains('hidden'), false);
  assert.match(nodes.shotVectorDownloadProgress.textContent, /vision_model_fp16\.onnx/);
  assert.match(nodes.shotVectorDownloadProgress.textContent, /50\.0 MB \/ 100\.0 MB/);
  assert.equal(activeIntervals.size, 1, 'running 态应启动 pollTimer');

  // 触发 pagehide 必须清理 pollTimer
  for (const fn of (winListeners.get('pagehide') || [])) fn();
  assert.equal(activeIntervals.size, 0, 'pagehide 必须清理 pollTimer');
  assert.ok(clearedTimers.length >= 1);

  // 重新触发 running，再切到 completed、failed、cancelled、interrupted 全状态
  await nodes.shotVectorDownloadBtn.trigger('click');
  await wait(15);
  assert.equal(activeIntervals.size, 1);

  const pollFn = [...activeIntervals.values()][0];

  // 状态 3：completed
  nextStatusPayload = {...nextStatusPayload, onnx_ready: true, download_job: {status: 'completed'}};
  await pollFn();
  assert.equal(nodes.shotVectorDownloadBtn.disabled, false);
  assert.equal(nodes.shotVectorMirror.disabled, false);
  assert.equal(activeIntervals.size, 0);
  assert.match(nodes.shotVectorDownloadProgress.textContent, /已下载就绪/);

  // 状态 4：failed
  nextStatusPayload = {...nextStatusPayload, download_job: {status: 'failed', error: '网络超时'}};
  await pollFn();
  assert.match(nodes.shotVectorDownloadProgress.textContent, /模型下载失败：网络超时/);
  assert.equal(nodes.shotVectorMirror.disabled, false);

  // 状态 5：cancelled
  nextStatusPayload = {...nextStatusPayload, download_job: {status: 'cancelled'}};
  await pollFn();
  assert.match(nodes.shotVectorDownloadProgress.textContent, /已取消/);

  // 状态 6：interrupted
  nextStatusPayload = {...nextStatusPayload, download_job: {status: 'interrupted'}};
  await pollFn();
  assert.match(nodes.shotVectorDownloadProgress.textContent, /已中断/);
});
