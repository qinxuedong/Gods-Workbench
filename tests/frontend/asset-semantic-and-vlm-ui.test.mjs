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
 * QIN-823（#1192）前端真实行为契约测试（零正则源码匹配、零伪造后端常量、零 vm 假元素片段）：
 * 1. AC3 + B3 + B6 + B7 + 2s 慢搜索代际丢弃：真实加载 web/js/modules/asset-manager.js，
 *    验证双轨徽标（hybrid + 全部 lexical_only reason）、?section=smart-search 跳转、排序状态机与 2s 慢响应防乱序；
 * 2. AC4 + B8 + B9 + B14 + B15 + B16 + QIN-727 防撞：真实加载 web/js/modules/asset-manager.js，
 *    验证后端真实错误码白名单（409/400 VLM_MODEL_UNAVAILABLE、400 VLM_PROVIDER_UNAVAILABLE）与非 VLM 409/500 隔离、
 *    121s 超时 is-warning 非成功样式、返回 code、onProgress 对象签名三阶段回调、failed 含 error_message、
 *    cancelled/interrupted 含 scanned、多选按钮 disabled + aria-busy="true" 并行忙态、并发锁不递增 seq 与写后刷新；
 * 3. AC4 + B14 + B16 + B17 外壳侧栏菜单：在真实 DOM 宿主中执行完整 web/js/controllers/assets-controller.js，
 *    真实打开右键菜单、点击未配置 VLM 项并真实点击 Toast「前往设置」按钮验证跳转、验证 bridge=null 零裸 fetch、
 *    验证 onProgress 对象消费（不出现 [object Object]）与非 VLM 权限 Error 不弹前往设置；
 * 4. AC5 + B10 + B17 设置页：将真实 web/pages/settings.html DOM 挂载进 installHost，导入真实 web/js/controllers/settings-controller.js
 *    并执行页面脚本绑定真实 DOM 节点，验证 ?section=smart-search 激活面板、扁平字节进度、六态状态机、
 *    running 态 mirrorSelect.disabled 与 pagehide 轮询清理。
 */

import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {pathToFileURL} from 'node:url';
import {createAssetViewHost, installHost, wait} from './asset-view-harness.mjs';

const ROOT = path.resolve(import.meta.dirname, '..', '..');
const SETTINGS_HTML_PATH = path.join(ROOT, 'web/pages/settings.html');
const SETTINGS_JS_PATH = path.join(ROOT, 'web/js/controllers/settings-controller.js');
const ASSETS_CONTROLLER_PATH = path.join(ROOT, 'web/js/controllers/assets-controller.js');

const tempDirs = [];
let tempScriptSeq = 0;

test.after(() => {
  for (const dir of tempDirs.splice(0)) {
    try { fs.rmSync(dir, {recursive: true, force: true}); } catch (_) {}
  }
});

function jsonResponse(body, status = 200) {
  return {
    ok: status >= 200 && status < 300,
    status,
    headers: {
      get(name) {
        return String(name).toLowerCase() === 'content-type' ? 'application/json' : null;
      },
    },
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
      globalThis.CSS = {escape: (v) => String(v)};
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

test('QIN-823 AC3/B3/B6/B7: 真实 asset-manager.js 双轨徽标（全 reason 参数化）、?section=smart-search 跳转、排序状态机与 2s 慢搜索防乱序', withManagedTimers(async () => {
  const assetListRequests = [];
  let responseMode = 'hybrid';
  let responseReason = null;
  let slowSearchGate = null;
  let slowSearchStarted = false;

  const host = await createAssetViewHost({
    tab: 'registry',
    fetchImpl: async (url) => {
      const href = String(url);
      if (href.includes('/api/asset-registry/assets?') || href.endsWith('/api/asset-registry/assets')) {
        assetListRequests.push(href);
        const decoded = decodeURIComponent(href);
        if (decoded.includes('search=慢查询2s') && slowSearchGate) {
          slowSearchStarted = true;
          await slowSearchGate;
          return jsonResponse({
            items: [makeSampleAsset('ast_stale_slow', 'StaleSlowResult.jpg')],
            assets: [makeSampleAsset('ast_stale_slow', 'StaleSlowResult.jpg')],
            total: 1,
            offset: 0,
            limit: 100,
            has_more: false,
            search_mode: 'lexical_only',
            semantic_reason: 'feature_disabled',
          });
        }
        if (decoded.includes('search=最新快查询')) {
          return jsonResponse({
            items: [makeSampleAsset('ast_latest_fast', 'LatestFastResult.jpg')],
            assets: [makeSampleAsset('ast_latest_fast', 'LatestFastResult.jpg')],
            total: 1,
            offset: 0,
            limit: 100,
            has_more: false,
            search_mode: 'hybrid',
            semantic_reason: null,
          });
        }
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

    // 3. 降级为 lexical_only：全量 reason 参数化（无白名单遗漏）
    const allReasons = [
      'feature_disabled',
      'model_not_ready',
      'index_missing',
      'no_visual_vectors',
      'index_storage_error',
      'query_vector_encode_error',
      'query_vector_unavailable',
      'engine_vector_search_degraded',
      null,
    ];
    for (const reason of allReasons) {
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

    // 5. 手动切换 sort=newest 后，继续搜索保持 newest；清空搜索再重新搜索恢复默认 relevance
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

    // 6. 风险矩阵「异步｜慢」：2s 慢搜索延迟注入，慢响应期间不提前标就绪，新代际完成后过期慢返回被 registryRequestSeq 丢弃
    let releaseSlowSearch;
    slowSearchGate = new Promise(resolve => { releaseSlowSearch = resolve; });
    slowSearchStarted = false;
    host.main.setRegistryQuery('慢查询2s');
    const slowPromise = host.main.refreshRegistryAssets(false);
    await wait(15);
    assert.equal(slowSearchStarted, true, '2s 慢查询请求应已在途');
    // 在 2s 慢请求尚未返回前，立即发起新一代快查询
    host.main.setRegistryQuery('最新快查询');
    await host.main.refreshRegistryAssets(false);
    host.main.render();
    await wait(15);
    assert.match(host.toolbar('registry'), /data-search-mode="hybrid"/, '最新快查询应已呈现 hybrid');
    assert.match(host.root.innerHTML, /LatestFastResult\.jpg/, '网格应展示最新快查询结果');

    // 模拟 2s 后旧慢请求才返回：必须被 registryRequestSeq 丢弃，不得覆写最新状态与列表
    releaseSlowSearch();
    await slowPromise;
    await wait(15);
    assert.match(host.toolbar('registry'), /data-search-mode="hybrid"/, '过期 2s 慢返回不得覆写最新 hybrid 状态');
    assert.match(host.root.innerHTML, /LatestFastResult\.jpg/, '过期 2s 慢返回不得覆写最新素材列表');
    assert.doesNotMatch(host.root.innerHTML, /StaleSlowResult\.jpg/, '过期慢返回数据不得混入当前结果');
  } finally {
    host.dispose();
  }
}));

test('QIN-823 AC4/B8/B9/B14/B15/B16: 真实 asset-manager.js VLM 真实错误码分类、warning 超时样式、§3.2 契约、按钮忙态与写后刷新', withManagedTimers(async () => {
  const jobPosts = [];
  let listFetchCount = 0;
  let postResponse = {status: 202, body: {job_id: 'job_vlm_001', status: 'queued'}};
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
        return jsonResponse(postResponse.body, postResponse.status);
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
    // 1. QIN-727 防撞：点击详情块 [data-registry-content-labels="ast_vlm_1"] 不得触发批量打标 POST
    jobPosts.length = 0;
    const fakeQ727Block = host.document.createElement('div');
    fakeQ727Block.setAttribute('data-registry-content-labels', 'ast_vlm_1');
    host.root.appendChild(fakeQ727Block);
    host.root.dispatchEvent({type: 'click', bubbles: true, target: fakeQ727Block, preventDefault() {}, stopPropagation() {}});
    await wait(20);
    assert.equal(jobPosts.length, 0, '点击 QIN-727 详情块绝不能误触发批量 VLM 打标任务');

    // 2. 进入真实多选态
    host.main.setRegistryAssets([sample]);
    host.main.render();
    await wait(20);
    const selectTrigger = host.root.querySelector('[data-registry-select="ast_vlm_1"]')
      || host.root.querySelector('[data-registry-card="ast_vlm_1"]');
    assert.ok(selectTrigger, '应渲染素材卡片以触发真实多选态');
    host.root.dispatchEvent({type: 'click', bubbles: true, shiftKey: false, ctrlKey: true, metaKey: false, target: selectTrigger, preventDefault() {}, stopPropagation() {}});
    await wait(20);
    const bridge = globalThis.window.GWAssetOrganizeBridge;
    assert.ok(bridge && typeof bridge.runContentLabelJob === 'function');
    assert.ok(typeof bridge.runContentLabelJobForSelected === 'function');

    const bulkBtn = host.root.querySelector('[data-registry-bulk-content-labels]');
    assert.ok(bulkBtn, '多选工具栏必须渲染独立属性 data-registry-bulk-content-labels');

    // 3. B14 真实后端错误码精确白名单验证（409/400 VLM_MODEL_UNAVAILABLE 与 400 VLM_PROVIDER_UNAVAILABLE）
    for (const tc of [
      {status: 409, code: 'VLM_MODEL_UNAVAILABLE', message: '尚未配置可用的 VLM 视觉模型'},
      {status: 400, code: 'VLM_MODEL_UNAVAILABLE', message: '请选择该平台已登记的模型'},
      {status: 400, code: 'VLM_PROVIDER_UNAVAILABLE', message: '请选择已启用的模型平台'},
    ]) {
      postResponse = {status: tc.status, body: {detail: {code: tc.code, message: tc.message}}};
      const progressEvents = [];
      const res = await bridge.runContentLabelJobForSelected({
        onProgress: (payload) => progressEvents.push(payload),
      });
      assert.equal(res.ok, false);
      assert.equal(res.status, 'unconfigured', `${tc.status} ${tc.code} 必须归类为 unconfigured`);
      assert.equal(res.code, tc.code, '返回对象必须携带精确后端错误 code');
      assert.equal(progressEvents[0]?.status, 'submitting', '提交前必须回调 onProgress(submitting)');
      assert.equal(progressEvents.at(-1)?.status, 'unconfigured', '终态必须回调 onProgress(unconfigured)');
      assert.equal(progressEvents.at(-1)?.code, tc.code);
      const actionBtn = host.document.body.querySelector('[data-asset-notice] [data-asset-notice-action]');
      assert.ok(actionBtn, `${tc.status} ${tc.code} 必须渲染可点击前往设置按钮`);
      globalThis.window.location.href = 'http://127.0.0.1:2077/static/pages/assets.html';
      actionBtn.dispatchEvent({type: 'click', bubbles: true, target: actionBtn, preventDefault() {}, stopPropagation() {}});
      assert.equal(globalThis.window.location.href, '/static/pages/settings.html?section=smart-search');
    }

    // 4. B14 反向隔离：非 VLM 409（INDEX_IDEMPOTENCY_CONFLICT）与含 "VLM" 字样的 500 绝不能误判为 unconfigured
    for (const tc of [
      {status: 409, code: 'INDEX_IDEMPOTENCY_CONFLICT', message: '幂等键冲突，请稍后重试'},
      {status: 500, code: 'INTERNAL_ERROR', message: 'VLM 推理进程崩溃'},
    ]) {
      postResponse = {status: tc.status, body: {detail: {code: tc.code, message: tc.message}}};
      const res = await bridge.runContentLabelJobForSelected();
      assert.equal(res.ok, false);
      assert.equal(res.status, 'submit_error', `${tc.status} ${tc.code} 绝不能误判为 unconfigured`);
      assert.equal(res.code, tc.code);
      const actionBtn = host.document.body.querySelector('[data-asset-notice] [data-asset-notice-action]');
      assert.equal(actionBtn, null, `${tc.status} ${tc.code} 不得渲染前往设置按钮`);
    }

    // 5. B16 成功态：onProgress 对象签名三阶段（submitting / running / succeeded）+ 2s 慢提示 + 写后刷新
    postResponse = {status: 202, body: {job_id: 'job_vlm_001', status: 'queued'}};
    jobPosts.length = 0;
    const progressEvents = [];
    let fakeNow = 1000;
    pollQueue = [
      {status: 'running', scanned: 2},
      {status: 'running', scanned: 5},
      {status: 'succeeded', scanned: 6, result: {assets: 6, generated: 4, reused: 1, skipped: 1, failed: 0}},
    ];
    const beforeRefresh = listFetchCount;
    const res = await bridge.runContentLabelJobForSelected({
      now: () => fakeNow,
      sleep: async () => { fakeNow += 2100; },
      pollIntervalMs: 100,
      slowNoticeMs: 2000,
      timeoutMs: 120000,
      onProgress: (payload) => progressEvents.push(payload),
    });
    assert.equal(res.ok, true);
    assert.equal(res.status, 'succeeded');
    assert.equal(res.code, null);
    assert.equal(jobPosts[0].body.asset_ids[0], 'ast_vlm_1');
    assert.ok(jobPosts[0].idempotencyKey);
    assert.match(res.message, /共 6 项/);
    assert.match(res.message, /新生成 4 项/);
    assert.match(res.message, /复用 1 项/);
    assert.match(res.message, /跳过 1 项/);
    assert.ok(listFetchCount > beforeRefresh, '打标成功后必须触发写后列表刷新');
    assert.ok(progressEvents.every(e => e && typeof e === 'object' && typeof e.status === 'string' && typeof e.message === 'string'), 'onProgress 必须传递 {status, message, job, code} 对象');
    assert.equal(progressEvents[0].status, 'submitting');
    assert.ok(progressEvents.some(e => e.status === 'running' && e.message.includes('已扫描 2 项')));
    assert.ok(progressEvents.some(e => e.status === 'running' && e.message.includes('请稍候')));
    assert.equal(progressEvents.at(-1).status, 'succeeded');

    // 6. B16③ 部分失败与全失败保留成功/失败计数与 error_message 原因段
    pollQueue = [
      {status: 'failed', error_code: 'VLM_API_KEY_EXPIRED', error_message: '视觉模型平台 API Key 已过期', result: {assets: 5, generated: 2, reused: 0, skipped: 0, failed: 3}},
    ];
    const partialRes = await bridge.runContentLabelJobForSelected({now: () => 1000, sleep: async () => {}});
    assert.equal(partialRes.ok, false);
    assert.equal(partialRes.status, 'failed');
    assert.equal(partialRes.code, 'VLM_API_KEY_EXPIRED');
    assert.match(partialRes.message, /成功 2 项、失败 3 项（视觉模型平台 API Key 已过期）/);

    // 7. B16④ cancelled 与 interrupted 显式区分且带已处理数 scanned
    pollQueue = [{status: 'cancelled', scanned: 7}];
    const cancelRes = await bridge.runContentLabelJobForSelected({now: () => 1000, sleep: async () => {}});
    assert.equal(cancelRes.status, 'cancelled');
    assert.match(cancelRes.message, /已取消（已处理 7 项）/);

    pollQueue = [{status: 'interrupted', scanned: 4, error_code: 'SERVER_SHUTDOWN'}];
    const intRes = await bridge.runContentLabelJobForSelected({now: () => 1000, sleep: async () => {}});
    assert.equal(intRes.status, 'interrupted');
    assert.equal(intRes.code, 'SERVER_SHUTDOWN');
    assert.match(intRes.message, /已中断（已处理 4 项，SERVER_SHUTDOWN）/);

    // 8. 写后刷新失败不得覆写打标成功
    listShouldFail = true;
    pollQueue = [{status: 'succeeded', result: {assets: 2, generated: 2, reused: 0, skipped: 0, failed: 0}}];
    const refreshFailRes = await bridge.runContentLabelJobForSelected({now: () => 1000, sleep: async () => {}});
    assert.equal(refreshFailRes.ok, true);
    assert.equal(refreshFailRes.refreshed, false);
    assert.match(refreshFailRes.message, /VLM 自动打标完成/);
    assert.match(refreshFailRes.message, /列表刷新失败/);
    listShouldFail = false;

    // 9. 连续 3 次轮询错误止损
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

    // 10. B15：121s 超时降级提示严禁使用 is-success 与 circle-check-big，必须使用 is-warning 非成功样式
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
    assert.equal(timeoutRes.code, 'TIMEOUT');
    assert.match(timeoutRes.message, /仍在后台运行/);
    const timeoutNotice = host.document.body.querySelector('[data-asset-notice]');
    assert.ok(timeoutNotice, '超时应渲染提示条');
    assert.match(timeoutNotice.className, /\bis-warning\b/, '超时提示条必须使用 is-warning 而非 is-success');
    assert.doesNotMatch(timeoutNotice.className, /\bis-success\b/, '超时提示条严禁使用 is-success');
    assert.doesNotMatch(timeoutNotice.innerHTML, /circle-check-big/, '超时提示条严禁出现成功勾图标');

    // 11. B16⑤⑥ 选中叠加运行中忙态：运行中多选按钮 disabled=true 且 aria-busy="true"，二次触发返回 busy 不递增 seq，结束后恢复
    let releaseFirst;
    const firstGate = new Promise(resolve => { releaseFirst = resolve; });
    pollQueue = [{status: 'running', scanned: 1}, {status: 'succeeded', result: {assets: 1, generated: 1}}];
    const p1 = bridge.runContentLabelJobForSelected({
      now: () => 1000,
      sleep: async () => { await firstGate; },
    });
    await wait(15);
    const busyBtn = host.root.querySelector('[data-registry-bulk-content-labels]');
    assert.equal(busyBtn.disabled, true, '运行中多选 VLM 按钮必须设为 disabled=true');
    assert.equal(busyBtn.getAttribute('aria-busy'), 'true', '运行中多选 VLM 按钮必须设置 aria-busy="true"');

    const p2 = await bridge.runContentLabelJobForSelected({now: () => 1000, sleep: async () => {}});
    assert.equal(p2.ok, false);
    assert.equal(p2.status, 'busy');
    assert.equal(p2.code, 'BUSY');
    releaseFirst();
    const r1 = await p1;
    assert.equal(r1.ok, true);
    assert.equal(p2.seq, r1.seq, '忙锁拒绝时不得递增 registryContentLabelJobSeq');
    assert.equal(busyBtn.disabled, false, '任务完成后多选 VLM 按钮必须恢复可用');
    assert.equal(busyBtn.getAttribute('aria-busy'), null, '任务完成后必须移除 aria-busy');
  } finally {
    host.dispose();
  }
}));

test('QIN-823 AC4/B14/B16/B17: 真实 import assets-controller.js 于 DOM 宿主（三处未配置跳转接线、空桥零裸 fetch、onProgress 对象消费、非 VLM Error 隔离）', withManagedTimers(async () => {
  let vlmConfiguredResponse = false;
  const rawContentLabelFetches = [];
  const controllerFetch = async (url, init = {}) => {
    const href = String(url);
    if (href.includes('/api/asset-registry/content-labels/jobs')) {
      rawContentLabelFetches.push({href, init});
    }
    if (href.includes('/api/asset-registry/video-descriptions/settings')) {
      return jsonResponse({configured: vlmConfiguredResponse});
    }
    if (href.includes('/api/asset-registry/asr/status')) {
      return jsonResponse({enabled: false, ready: false});
    }
    return jsonResponse({});
  };

  const host = installHost({
    embedded: false,
    theme: 'dark',
    fetchImpl: controllerFetch,
  });

  const origMutationObserver = globalThis.MutationObserver;
  const origCSS = globalThis.CSS;
  try {
    const enhanceNode = (node) => {
      if (!node || node._enhanced) return node;
      node._enhanced = true;
      Object.defineProperty(node, 'isConnected', {
        configurable: true,
        get() { return Boolean(this.parentNode); },
      });
      const origAppend = node.appendChild.bind(node);
      node.appendChild = (child) => {
        if (child && child._isFragment) {
          for (const item of [...child.childNodes]) origAppend(item);
          child.childNodes = [];
          return child;
        }
        return origAppend(child);
      };
      node.append = (...items) => {
        for (const item of items) {
          if (item === null || item === undefined) continue;
          if (typeof item === 'string') {
            node.childNodes.push({nodeType: 3, textContent: item, parentNode: node});
          } else {
            node.appendChild(item);
          }
        }
      };
      node.replaceChildren = (...items) => {
        node.childNodes = [];
        node.append(...items);
      };
      node.contains = (target) => {
        let cur = target;
        while (cur) {
          if (cur === node) return true;
          cur = cur.parentNode;
        }
        return false;
      };
      return node;
    };

    const origCreateElement = host.document.createElement.bind(host.document);
    host.document.createElement = (tag) => enhanceNode(origCreateElement(tag));
    host.document.createDocumentFragment = () => {
      const frag = enhanceNode(origCreateElement('div'));
      frag._isFragment = true;
      return frag;
    };
    enhanceNode(host.document.body);
    host.document.body.parentNode = host.document;

    let activeBridge = {
      canOrganize: () => true,
      canRunShotVectorJob: () => true,
      canRunAsrJob: () => false,
      canToggleAssetsVisibility: () => false,
      getShotVectorStatus: async () => ({enabled: true, ready: true}),
      runContentLabelJob: null,
    };

    const categories = host.document.createElement('div');
    categories.id = 'assetCategories';
    const frame = host.document.createElement('iframe');
    frame.id = 'assetVaultFrame';
    frame.contentDocument = {readyState: 'complete', addEventListener() {}, querySelector: () => null};
    frame.contentWindow = {
      get GWAssetOrganizeBridge() { return activeBridge; },
      postMessage() {},
      addEventListener() {},
      performance: {getEntriesByType: () => []},
    };
    const vaultStatus = host.document.createElement('div');
    vaultStatus.id = 'assetVaultStatus';
    host.document.body.appendChild(categories);
    host.document.body.appendChild(frame);
    host.document.body.appendChild(vaultStatus);

    const origGetById = host.document.getElementById.bind(host.document);
    host.document.getElementById = (id) => host.document.querySelector(`[id="${String(id)}"]`) || origGetById(id);

    globalThis.location.origin = 'http://127.0.0.1:2077';
    globalThis.location.pathname = '/static/pages/assets.html';
    globalThis.location.search = '';
    globalThis.location.href = 'http://127.0.0.1:2077/static/pages/assets.html';
    globalThis.window.innerWidth = 1440;
    globalThis.window.innerHeight = 900;
    globalThis.window.matchMedia = () => ({matches: false, addEventListener() {}, removeEventListener() {}});
    const topbarAnnouncements = [];
    globalThis.window.GWTopbarStatus = {
      snapshot: () => ({phase: 'idle', text: '准备就绪'}),
      announce: (text, opts = {}) => {
        const entry = {text: String(text ?? ''), opts: {...opts}};
        topbarAnnouncements.push(entry);
        return topbarAnnouncements.length;
      },
    };
    globalThis.MutationObserver = class { observe() {} disconnect() {} };
    globalThis.CSS = {escape: (v) => String(v)};

    // 以真实 ES 模块 import() 加载完整产品 assets-controller.js（无 node:vm）
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'gw-qin823-controller-'));
    tempDirs.push(dir);
    const controllerModFile = path.join(dir, `assets-controller-${++tempScriptSeq}.mjs`);
    fs.writeFileSync(controllerModFile, fs.readFileSync(ASSETS_CONTROLLER_PATH, 'utf8'), 'utf8');
    await import(pathToFileURL(controllerModFile).href);

    assert.ok(globalThis.window.GWAssetTreeHost?.onTreeSnapshot, 'assets-controller.js 必须暴露 GWAssetTreeHost.onTreeSnapshot');
    globalThis.window.GWAssetTreeHost.onTreeSnapshot({
      selected_key: 'mine:root:root_0123456789abcdef01234567',
      inbox_badge: 0,
      roots: [
        {
          id: 'root_0123456789abcdef01234567',
          rootId: 'root_0123456789abcdef01234567',
          key: 'mine:root:root_0123456789abcdef01234567',
          name: '主素材盘',
          path: 'roots/main',
          count: 10,
          expanded: false,
          hasChildren: false,
          children: [],
        },
      ],
    });
    await wait(20);

    const openMenuAndFindVlmItem = async () => {
      const entry = categories.querySelector('[data-asset-tree-entry="mine:root:root_0123456789abcdef01234567"]');
      assert.ok(entry, '树侧栏应渲染资源根条目');
      entry.dispatchEvent({
        type: 'contextmenu',
        bubbles: true,
        clientX: 120,
        clientY: 160,
        preventDefault() {},
        stopPropagation() {},
      });
      await wait(30);
      const menu = host.document.getElementById('assetOrganizeMenu');
      assert.ok(menu, '右键应真实打开 #assetOrganizeMenu');
      const buttons = menu.querySelectorAll('button');
      const vlmBtn = buttons.find(b => String(b.innerHTML || '').includes('VLM 图片自动打标'));
      assert.ok(vlmBtn, '菜单中必须存在「VLM 图片自动打标」项');
      return vlmBtn;
    };

    const assertToastActionNavigates = (label) => {
      assert.equal(host.document.querySelector('[id="assetOrganizeToast"]'), null, `${label}：收编顶栏后不得残留旧 #assetOrganizeToast 浮窗`);
      const last = topbarAnnouncements[topbarAnnouncements.length - 1];
      assert.ok(last, `${label}：必须通过 GWTopbarStatus.announce 播报提示`);
      assert.equal(last.opts?.durationMs, 8000, `${label}：显式前往设置动作须保持 8000ms`);
      const action = last.opts?.action;
      assert.ok(action && typeof action.onClick === 'function' && String(action.label || '').includes('前往设置'), `${label}：必须在顶栏动作槽提供「前往设置」按钮`);
      action.onClick();
      assert.equal(globalThis.location.href, '/static/pages/settings.html?section=smart-search', `${label}：点击顶栏「前往设置」必须跳转到 ?section=smart-search`);
    };

    // 1. 分支 A（预检未配置）：菜单项不禁用，点击弹 Toast「前往设置」并真实点击跳转（改坏 onClick 必红）
    vlmConfiguredResponse = false;
    const unconfBtn = await openMenuAndFindVlmItem();
    assert.equal(unconfBtn.disabled, false, '未配置 VLM 时菜单项不得硬禁用');
    assert.equal(unconfBtn.dataset.vlmConfigured, 'false');
    globalThis.location.href = 'http://127.0.0.1:2077/static/pages/assets.html';
    unconfBtn.dispatchEvent({type: 'click', bubbles: true, preventDefault() {}, stopPropagation() {}});
    await wait(20);
    assertToastActionNavigates('分支 A（预检未配置）');

    // 2. 分支 B（outcome.status === 'unconfigured'）：预检放行后提交返回未配置/平台禁用，点击 Toast「前往设置」必须跳转（M2b 改坏必红）
    vlmConfiguredResponse = true;
    activeBridge = {
      ...activeBridge,
      runContentLabelJob: async () => ({
        ok: false,
        status: 'unconfigured',
        code: 'VLM_PROVIDER_UNAVAILABLE',
        message: '请选择已启用的模型平台',
      }),
    };
    const outcomeUnconfBtn = await openMenuAndFindVlmItem();
    assert.equal(outcomeUnconfBtn.dataset.vlmConfigured, 'true');
    globalThis.location.href = 'http://127.0.0.1:2077/static/pages/assets.html';
    outcomeUnconfBtn.dispatchEvent({type: 'click', bubbles: true, preventDefault() {}, stopPropagation() {}});
    await wait(20);
    assertToastActionNavigates('分支 B（outcome=unconfigured）');

    // 3. 分支 C（catch 捕获带白名单错误码 VLM_PROVIDER_UNAVAILABLE / VLM_MODEL_UNAVAILABLE）：点击 Toast「前往设置」必须跳转（M2c 改坏必红）
    for (const code of ['VLM_PROVIDER_UNAVAILABLE', 'VLM_MODEL_UNAVAILABLE']) {
      activeBridge = {
        ...activeBridge,
        runContentLabelJob: async () => {
          const err = new Error(`平台或模型不可用（${code}）`);
          err.code = code;
          throw err;
        },
      };
      const catchUnconfBtn = await openMenuAndFindVlmItem();
      globalThis.location.href = 'http://127.0.0.1:2077/static/pages/assets.html';
      catchUnconfBtn.dispatchEvent({type: 'click', bubbles: true, preventDefault() {}, stopPropagation() {}});
      await wait(20);
      assertToastActionNavigates(`分支 C（catch ${code}）`);
    }

    // 4. 已配置但 bridge.runContentLabelJob 缺失：显式提示初始化中，绝不裸调 /api/asset-registry/content-labels/jobs
    activeBridge = {
      ...activeBridge,
      runContentLabelJob: null,
    };
    const noBridgeBtn = await openMenuAndFindVlmItem();
    noBridgeBtn.dispatchEvent({type: 'click', bubbles: true, preventDefault() {}, stopPropagation() {}});
    await wait(20);
    assert.equal(rawContentLabelFetches.length, 0, 'assets-controller.js 不得绕过桥接裸调 content-labels/jobs');
    assert.equal(host.document.querySelector('[id="assetOrganizeToast"]'), null, '桥接未就绪提示不得残留旧 #assetOrganizeToast 浮窗');
    const initAnnouncement = topbarAnnouncements[topbarAnnouncements.length - 1];
    assert.ok(initAnnouncement && initAnnouncement.text.includes('素材库视图正在初始化'), '桥接未就绪时必须通过顶栏给出显式提示');

    // 5. 已配置且桥接就绪：消费 onProgress 对象签名（不得出现 [object Object]）并呈现终态
    const bridgeCalls = [];
    activeBridge = {
      ...activeBridge,
      runContentLabelJob: async (rootId, name, opts) => {
        bridgeCalls.push({rootId, name});
        opts?.onProgress?.({status: 'running', message: '正在处理 3 项素材', job: {scanned: 3}, code: null});
        return {ok: true, status: 'succeeded', code: null, message: '“主素材盘”VLM 自动打标完成：共 3 项，新生成 3 项'};
      },
    };
    const okBtn = await openMenuAndFindVlmItem();
    okBtn.dispatchEvent({type: 'click', bubbles: true, preventDefault() {}, stopPropagation() {}});
    await wait(20);
    assert.equal(bridgeCalls.length, 1);
    assert.equal(bridgeCalls[0].rootId, 'root_0123456789abcdef01234567');
    assert.equal(host.document.querySelector('[id="assetOrganizeToast"]'), null, '终态提示不得残留旧 #assetOrganizeToast 浮窗');
    const doneAnnouncement = topbarAnnouncements[topbarAnnouncements.length - 1];
    assert.ok(doneAnnouncement && !doneAnnouncement.text.includes('[object Object]'));
    assert.ok(doneAnnouncement.text.includes('VLM 自动打标完成'));

    // 6. B14：桥接抛出无错误码的权限 Error（含 "VLM" 文案）绝不能误判为未配置并渲染「前往设置」按钮
    activeBridge = {
      ...activeBridge,
      runContentLabelJob: async () => {
        throw new Error('仅可对可管理的持久资源根运行 VLM 自动打标');
      },
    };
    const permBtn = await openMenuAndFindVlmItem();
    permBtn.dispatchEvent({type: 'click', bubbles: true, preventDefault() {}, stopPropagation() {}});
    await wait(20);
    assert.equal(host.document.querySelector('[id="assetOrganizeToast"]'), null, '权限报错不得残留旧 #assetOrganizeToast 浮窗');
    const permAnnouncement = topbarAnnouncements[topbarAnnouncements.length - 1];
    assert.ok(permAnnouncement && permAnnouncement.text.includes('仅可对可管理的持久资源根运行 VLM 自动打标'));
    assert.equal(permAnnouncement.opts?.action ?? null, null, '无错误码的权限 Error 不得渲染前往设置按钮');
  } finally {
    globalThis.MutationObserver = origMutationObserver;
    globalThis.CSS = origCSS;
    if (typeof host.dispose === 'function') host.dispose();
  }
}));

test('QIN-823 AC5/B10/B17: 真实 DOM 完整加载 settings.html 文档脚本（含 settings.js 与全部内联脚本），验证扁平字节进度、六态状态机、mirrorSelect 禁用与 pagehide 清理', withManagedTimers(async () => {
  const settingsHtml = fs.readFileSync(SETTINGS_HTML_PATH, 'utf8');

  let nextStatusPayload = {
    enabled: false,
    onnx_ready: false,
    runtime_backend: null,
    message: '模型尚未下载',
    image_vector_count: 12,
    shot_vector_count: 34,
    download_job: null,
  };

  const activeIntervals = new Map();
  let nextTimerId = 1;
  const clearedTimers = [];
  const winListeners = new Map();

  const host = installHost({
    embedded: false,
    theme: 'dark',
    fetchImpl: async (url) => {
      const href = String(url);
      if (href.includes('/static/prompt-registry/manifest.json')) return jsonResponse({sources: []});
      if (href.includes('/api/asset-registry/shot-vectors/status')) return jsonResponse(nextStatusPayload);
      if (href.includes('/api/asset-registry/shot-vectors/download')) return jsonResponse({download_job: nextStatusPayload.download_job}, 202);
      return jsonResponse({});
    },
  });

  const origSetInterval = globalThis.setInterval;
  const origClearInterval = globalThis.clearInterval;
  const origLucide = globalThis.lucide;
  try {
    globalThis.history = {replaceState() {}};
    globalThis.location.search = '?section=smart-search';
    globalThis.location.pathname = '/static/pages/settings.html';
    globalThis.location.href = 'http://127.0.0.1:2077/static/pages/settings.html?section=smart-search';
    globalThis.location.hash = '';
    globalThis.lucide = {createIcons() {}};
    globalThis.Workspace = {
      api: async () => ({}),
      escapeHtml: (v) => String(v ?? '').replace(/[&<>"']/g, (ch) => ({'&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;'}[ch])),
      navigate() {},
    };

    const origWinAdd = globalThis.window.addEventListener.bind(globalThis.window);
    globalThis.window.addEventListener = (type, fn, opts) => {
      if (!winListeners.has(type)) winListeners.set(type, []);
      winListeners.get(type).push(fn);
      return origWinAdd(type, fn, opts);
    };
    globalThis.setInterval = (fn) => {
      const id = nextTimerId++;
      activeIntervals.set(id, fn);
      return id;
    };
    globalThis.clearInterval = (id) => {
      clearedTimers.push(id);
      activeIntervals.delete(id);
    };

    // 1. 直接将完整 settings.html 挂载进真实 DOM 树，通过 DOM API 遍历文档内所有 <script> 节点按原始顺序执行（零正则抽取）
    host.document.body.innerHTML = settingsHtml;
    const origGetById = host.document.getElementById.bind(host.document);
    host.document.getElementById = (id) => host.document.querySelector(`[id="${String(id)}"]`) || origGetById(id);

    const smartPanel = host.document.querySelector('[data-panel="smart-search"]');
    assert.ok(smartPanel, '真实 settings.html DOM 必须包含 [data-panel="smart-search"]');
    assert.equal(
      smartPanel.classList.contains('active'),
      false,
      'settings.js 执行前 smart-search 面板不应静态自带 active 类',
    );

    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'gw-qin823-settings-'));
    tempDirs.push(dir);
    const domScripts = host.document.body.querySelectorAll('script');
    assert.ok(domScripts.length >= 6, '真实 settings.html DOM 应解析出完整 <script> 节点列表');

    let loadedSettingsController = false;
    let executedInlineScripts = 0;
    for (const scriptEl of domScripts) {
      const srcAttr = String(scriptEl.getAttribute('src') || '');
      if (srcAttr.includes('/static/js/controllers/settings-controller.js')) {
        const settingsModFile = path.join(dir, `settings-${++tempScriptSeq}.mjs`);
        fs.writeFileSync(settingsModFile, fs.readFileSync(SETTINGS_JS_PATH, 'utf8'), 'utf8');
        await import(pathToFileURL(settingsModFile).href);
        loadedSettingsController = true;
      } else if (!srcAttr) {
        const inlineCode = String(scriptEl.textContent || '').trim();
        if (!inlineCode) continue;
        const inlineModFile = path.join(dir, `settings-inline-${++tempScriptSeq}.mjs`);
        fs.writeFileSync(inlineModFile, inlineCode, 'utf8');
        await import(pathToFileURL(inlineModFile).href);
        executedInlineScripts += 1;
      }
    }
    await wait(30);
    assert.equal(loadedSettingsController, true, '必须按页面 <script src> 顺序真实加载 web/js/controllers/settings-controller.js');
    assert.ok(executedInlineScripts >= 4, '必须按页面 DOM 顺序执行 settings.html 全部内联脚本');

    assert.equal(
      smartPanel.classList.contains('active'),
      true,
      '?section=smart-search 必须由真实 settings.js 激活 smart-search 面板（active 类）',
    );
    const activePanels = [...host.document.querySelectorAll('[data-panel].active')]
      .map((el) => el.getAttribute('data-panel'));
    assert.deepEqual(
      activePanels,
      ['smart-search'],
      '深链 ?section=smart-search 只应激活 smart-search 面板，不得落在默认或其他面板',
    );

    const countEl = host.document.getElementById('shotVectorCount');
    const mirrorEl = host.document.getElementById('shotVectorMirror');
    const downloadBtn = host.document.getElementById('shotVectorDownloadBtn');
    const progressEl = host.document.getElementById('shotVectorDownloadProgress');
    assert.ok(countEl && mirrorEl && downloadBtn && progressEl, '真实 settings.html DOM 必须包含视觉模型卡片全部控件');

    // 状态 1：idle / null
    assert.equal(countEl.textContent, '已存图片向量：12 · 镜头帧向量：34');
    assert.equal(downloadBtn.disabled, false);
    assert.equal(mirrorEl.disabled, false);
    assert.equal(progressEl.classList.contains('hidden'), true);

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
    downloadBtn.dispatchEvent({type: 'click', bubbles: true, target: downloadBtn, preventDefault() {}, stopPropagation() {}});
    await wait(25);
    assert.equal(downloadBtn.disabled, true);
    assert.equal(mirrorEl.disabled, true, '下载运行中必须禁用镜像选择下拉');
    assert.equal(progressEl.classList.contains('hidden'), false);
    assert.match(progressEl.textContent, /vision_model_fp16\.onnx/);
    assert.match(progressEl.textContent, /50\.0 MB \/ 100\.0 MB/);
    assert.equal(activeIntervals.size, 1, 'running 态应启动 pollTimer');

    // 触发 pagehide 清理 pollTimer
    for (const fn of (winListeners.get('pagehide') || [])) fn();
    assert.equal(activeIntervals.size, 0, 'pagehide 必须清理 pollTimer');
    assert.ok(clearedTimers.length >= 1);

    // 重新触发 running，随后依次验证 completed / failed / cancelled / interrupted
    downloadBtn.dispatchEvent({type: 'click', bubbles: true, target: downloadBtn, preventDefault() {}, stopPropagation() {}});
    await wait(25);
    assert.equal(activeIntervals.size, 1);
    const pollFn = [...activeIntervals.values()][0];

    nextStatusPayload = {...nextStatusPayload, onnx_ready: true, download_job: {status: 'completed'}};
    await pollFn();
    assert.equal(downloadBtn.disabled, false);
    assert.equal(mirrorEl.disabled, false);
    assert.equal(activeIntervals.size, 0);
    assert.match(progressEl.textContent, /已下载就绪/);

    nextStatusPayload = {...nextStatusPayload, download_job: {status: 'failed', error: '网络超时'}};
    await pollFn();
    assert.equal(progressEl.classList.contains('hidden'), false);
    assert.match(progressEl.textContent, /模型下载失败：网络超时/);

    nextStatusPayload = {...nextStatusPayload, download_job: {status: 'cancelled'}};
    await pollFn();
    assert.match(progressEl.textContent, /模型下载已取消/);

    nextStatusPayload = {...nextStatusPayload, download_job: {status: 'interrupted'}};
    await pollFn();
    assert.match(progressEl.textContent, /模型下载已中断/);
  } finally {
    globalThis.setInterval = origSetInterval;
    globalThis.clearInterval = origClearInterval;
    globalThis.lucide = origLucide;
    if (typeof host.dispose === 'function') host.dispose();
  }
}));
