/**
 * Copyright 2026 qinxuedong (Gods-Workbench Authors)
 * SPDX-License-Identifier: FSL-1.1-Apache-2.0
 *
 * Licensed under the Functional Source License, Version 1.1, Apache 2.0
 * Future License (the "License"); you may not use this file except in
 * compliance with the License. You may obtain a copy of the License at
 *     https://fsl.software/
 *
 * Unless required by applicable law or agreed to in writing, software
 * distributed under the License is distributed on an "AS IS" BASIS,
 * WITHOUT WARRANTIES OR CONDITIONS OF ANY KIND, either express or implied.
 * See the License for the specific language governing permissions and
 * limitations under the License.
 */

import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';

const ROOT = process.cwd();

function readText(relPath) {
  return fs.readFileSync(path.join(ROOT, relPath), 'utf8');
}

function makeFakeElement(tag = 'div', id = '') {
  const attrs = new Map();
  const listeners = new Map();
  const classes = new Set();
  const children = [];
  const el = {
    tagName: tag.toUpperCase(),
    id,
    hidden: false,
    disabled: false,
    checked: true,
    value: '',
    href: '',
    src: '',
    textContent: '',
    innerHTML: '',
    dataset: {},
    style: {},
    children,
    parentNode: null,
    classList: {
      add: (...names) => names.forEach(n => classes.add(n)),
      remove: (...names) => names.forEach(n => classes.delete(n)),
      toggle: (n, force) => (force === undefined ? (classes.has(n) ? classes.delete(n) : classes.add(n)) : (force ? classes.add(n) : classes.delete(n))),
      contains: n => classes.has(n),
    },
    setAttribute(k, v) { attrs.set(k, String(v)); },
    getAttribute(k) { return attrs.has(k) ? attrs.get(k) : null; },
    removeAttribute(k) { attrs.delete(k); },
    addEventListener(type, fn) {
      if (!listeners.has(type)) listeners.set(type, []);
      listeners.get(type).push(fn);
    },
    removeEventListener(type, fn) {
      if (!listeners.has(type)) return;
      listeners.set(type, listeners.get(type).filter(f => f !== fn));
    },
    dispatchEvent(evt) {
      (listeners.get(evt.type) || []).forEach(fn => fn(evt));
    },
    appendChild(child) {
      child.parentNode = el;
      children.push(child);
      return child;
    },
    removeChild(child) {
      const idx = children.indexOf(child);
      if (idx >= 0) children.splice(idx, 1);
      child.parentNode = null;
      return child;
    },
    remove() {
      if (el.parentNode) el.parentNode.removeChild(el);
    },
    focus() {},
    querySelector: () => null,
    querySelectorAll: () => [],
  };
  return el;
}

function createProductionHarness({ search = '?project_id=proj-1&pipeline_id=pipe-1&stage=S5', fetchImpl, confirmImpl } = {}) {
  const elements = new Map();
  const reg = (tag, id, init = {}) => {
    const el = makeFakeElement(tag, id);
    Object.assign(el, init);
    elements.set(id, el);
    return el;
  };

  [
    ['div', 'productionWorkspace'],
    ['main', 'productionMain'],
    ['section', 'productionL0OverviewSection'],
    ['section', 'productionStagePracticalSection'],
    ['section', 'productionS5S6Workspace'],
    ['div', 'productionS5S6EmptyBanner'],
    ['div', 'sceneCatalogDeck'],
    ['div', 'productionStageRail'],
    ['div', 'productionS5S6TaskSlot'],
    ['div', 's5AnimaticPanel'],
    ['span', 's5AnimaticStatus'],
    ['div', 's5AnimaticMeta'],
    ['select', 'animaticFallbackPolicySelect', { value: 'degrade_silent' }],
    ['button', 'btnGenerateAnimatic'],
    ['div', 's5GeneratePanel'],
    ['select', 's5VideoModelSelect'],
    ['div', 's5VideoModelEmptyHint'],
    ['input', 's5DurationInput', { value: '4' }],
    ['select', 's5AspectRatioSelect', { value: '16:9' }],
    ['div', 's5CanvasBindHint'],
    ['button', 'btnSubmitSingleShotGen'],
    ['button', 'btnSubmitI2vTask'],
    ['div', 's5TaskStatusReadout'],
    ['div', 's5VideoTasksList'],
    ['div', 's6MasterExportPanel'],
    ['span', 's6ExportStatusBadge'],
    ['input', 's6ExportHwAccel', { checked: true }],
    ['button', 'btnExportMasterMp4'],
    ['div', 's6ExportErrorBox'],
    ['div', 's6ExportResultBox'],
    ['div', 's6ExportOutputPath'],
    ['div', 's6ExportOutputMeta'],
    ['a', 's6ExportDownloadLink'],
    ['a', 's6ExportAssetLink'],
    ['section', 'stageS4ShotsPanel'],
    ['div', 'stageS4ShotsList'],
    ['span', 'stageS4ShotCount'],
    ['button', 'stageS4ShotsToggleBtn'],
    ['div', 'stageS3AssetsPanel'],
    ['div', 'stageS3AssetsList'],
    ['span', 'stageS3AssetCount'],
    ['textarea', 'shotPromptInput', { value: '海边夕阳慢推镜头' }],
    ['input', 'shotNegativeInput', { value: '模糊' }],
    ['div', 'shotTrackList'],
    ['span', 'timelinePlaybackStatus'],
    ['div', 'productionReviewPanel'],
    ['textarea', 'stageContentEditor'],
    ['input', 'stageEditSummary'],
    ['span', 'stageSaveStatus'],
    ['div', 'currentProjectDisplayTitle'],
    ['div', 'episodesGrid'],
  ].forEach(([tag, id, init]) => reg(tag, id, init));

  const storageMap = new Map();
  let replacedUrl = `http://127.0.0.1:2077/static/pages/production.html${search}`;
  const navigatedUrls = [];

  const doc = {
    readyState: 'complete',
    body: makeFakeElement('body', 'body'),
    documentElement: makeFakeElement('html', 'html'),
    activeElement: null,
    getElementById: id => elements.get(id) || null,
    createElement: tag => makeFakeElement(tag),
    querySelector: () => null,
    querySelectorAll: () => [],
    addEventListener: () => {},
    removeEventListener: () => {},
  };

  const sandbox = {
    console,
    URL,
    URLSearchParams,
    setTimeout,
    clearTimeout,
    Promise,
    Date,
    Math,
    JSON,
    Map,
    Set,
    Array,
    Object,
    String,
    Number,
    Boolean,
    AbortController: globalThis.AbortController,
    document: doc,
    localStorage: {
      getItem: k => (storageMap.has(k) ? storageMap.get(k) : null),
      setItem: (k, v) => storageMap.set(k, String(v)),
      removeItem: k => storageMap.delete(k),
    },
    location: {
      origin: 'http://127.0.0.1:2077',
      href: replacedUrl,
      search,
      assign: u => navigatedUrls.push(u),
    },
    history: {
      replaceState: (_s, _t, u) => { replacedUrl = String(u); },
    },
    fetch: fetchImpl || (async () => ({ ok: true, status: 200, json: async () => ({}), text: async () => '{}' })),
    alert: () => {},
    addEventListener: () => {},
    removeEventListener: () => {},
    WorkbenchChatConfirm: confirmImpl || {
      confirmSend: async () => true,
      syncRecoveryControls: () => false,
    },
  };
  sandbox.window = sandbox;

  const context = vm.createContext(sandbox);
  vm.runInContext(readText('web/js/modules/episode-pipeline.js'), context, { filename: 'episode-pipeline.js' });
  vm.runInContext(readText('web/js/controllers/production-controller.js'), context, { filename: 'production-controller.js' });
  return {
    api: sandbox.WorkbenchProduction,
    elements,
    navigatedUrls,
    getReplacedUrl: () => replacedUrl,
  };
}

test('QIN-785 HTML 契约：保留 #productionS5S6TaskSlot、新增外层 #stageS4ShotsPanel 与画布返回条', () => {
  const prodHtml = readText('web/pages/production.html');
  assert.match(prodHtml, /id="productionS5S6TaskSlot"/, '必须保留 QIN-784 预留槽位 #productionS5S6TaskSlot');
  assert.match(prodHtml, /id="stageS4ShotsPanel"/, '必须包含新增外层 S4 镜头条 #stageS4ShotsPanel');
  assert.match(prodHtml, /id="s5AnimaticPanel"/, '必须包含 S5 动态样片区');
  assert.match(prodHtml, /id="s5GeneratePanel"/, '必须包含 S5 单镜与 I2V 生成区');
  assert.match(prodHtml, /id="s6MasterExportPanel"/, '必须包含 S6 母带导出区');
  assert.match(prodHtml, /\/static\/js\/core\/chat-confirm-modal\.js/, 'production.html 必须加载 chat-confirm-modal.js');
  assert.doesNotMatch(prodHtml, /window\.confirm\s*\(/, '禁止使用浏览器原生 window.confirm');

  const sbHtml = readText('web/pages/storyboard.html');
  assert.match(sbHtml, /id="productionReturnBanner"/, 'storyboard.html 必须包含剧集制片返回条');
  assert.match(sbHtml, /id="btnReturnToProduction"/, 'storyboard.html 必须包含返回剧集制片按钮');
  assert.match(sbHtml, /id="btnWorkspaceReturnToProduction"/, '画布工作台顶栏必须包含返回剧集制片按钮');
});

test('QIN-785 AC1: 视频模型按 _for_capability("video") 精准过滤 + 付费确认拦截 + 缺 canvas_id 禁提 + I2V 严格 6 字段与轮询', async () => {
  const calls = [];
  let confirmCalls = 0;
  let allowConfirm = false;
  let videoPollCount = 0;

  const fetchImpl = async (url, init = {}) => {
    const u = String(url);
    calls.push({ url: u, method: init.method || 'GET', headers: init.headers || {}, body: init.body ? JSON.parse(init.body) : null });
    if (u.startsWith('/api/projects/')) {
      return { ok: true, status: 200, json: async () => ({ project: { project_id: 'proj-1', name: '测试项目' } }) };
    }
    if (u.startsWith('/api/episode-pipelines?')) {
      return {
        ok: true,
        status: 200,
        json: async () => ({
          pipelines: [{
            pipeline_id: 'pipe-1',
            project_id: 'proj-1',
            episode_id: 'ep-01',
            episode_code: 'EP01',
            title: '第1集',
            shots: [{ id: 'SC01_SH001', shot_id: 'SC01_SH001', name: '镜1', prompt: '海边夕阳', canvas_id: 'cv-1', entity_id: 'ent-1', duration: 5 }],
          }],
        }),
      };
    }
    if (u === '/api/providers') {
      return {
        ok: true,
        status: 200,
        json: async () => ({
          providers: [
            { provider_id: 'chat-only', name: 'ChatOnly', video_protocol: '', models: ['gpt-x'] },
            { provider_id: 'disabled-v', name: 'Disabled', enabled: false, video_protocol: 'newapi_video', video_models: ['v-0'] },
            { provider_id: 'empty-v', name: 'EmptyV', video_protocol: 'newapi_video', video_models: [], models: ['chat-1'] },
            { provider_id: 'jimeng', name: '即梦', video_protocol: 'jimeng_cli', video_models: ['jimeng-video-3.0'] },
          ],
        }),
      };
    }
    if (u === '/api/video-tasks' && init.method === 'POST') {
      return { ok: true, status: 202, json: async () => ({ job_id: 'vjob-001', status: 'queued', model: 'jimeng-video-3.0' }) };
    }
    if (u === '/api/video-tasks/vjob-001') {
      videoPollCount += 1;
      return { ok: true, status: 200, json: async () => ({ job_id: 'vjob-001', status: 'completed', model: 'jimeng-video-3.0' }) };
    }
    if (u.startsWith('/api/video-tasks?')) {
      return { ok: true, status: 200, json: async () => ({ jobs: [] }) };
    }
    if (u.includes('/timeline-manifest')) {
      return { ok: true, status: 200, json: async () => ({ timeline_manifest: { version: 1, tracks: [] } }) };
    }
    return { ok: true, status: 200, json: async () => ({ assets: [], shot: { shot_id: 'SC01_SH001', status: 'ready' } }) };
  };

  const harness = createProductionHarness({
    fetchImpl,
    confirmImpl: {
      confirmSend: async () => { confirmCalls += 1; return allowConfirm; },
      syncRecoveryControls: () => false,
    },
  });

  await harness.api.initRouting('proj-1', false);
  const models = await harness.api.loadVideoModels();
  assert.equal(models.length, 1, '必须剔除 chat-only / disabled / video_models:[]');
  assert.equal(models[0].provider_id, 'jimeng');
  assert.equal(models[0].model, 'jimeng-video-3.0');

  // 缺 canvas_id 时禁止提交（绝不传空串报 422）
  harness.api.bindCurrentShot({ id: 'SC01_SH001', shot_id: 'SC01_SH001', project_id: 'proj-1', prompt: '海边夕阳慢推镜头', canvas_id: '', entity_id: '' });
  const blockedRes = await harness.api.submitI2vVideoTask({ pollIntervalMs: 10 });
  assert.equal(blockedRes, null);
  assert.equal(confirmCalls, 0, '缺 canvas_id 应在付费确认前拦截');

  // 绑定完整上下文，但用户取消付费确认 → 零网络请求
  harness.api.bindCurrentShot({ id: 'SC01_SH001', shot_id: 'SC01_SH001', project_id: 'proj-1', prompt: '海边夕阳慢推镜头', canvas_id: 'cv-1', entity_id: 'ent-1', duration: 5 });
  allowConfirm = false;
  const cancelledRes = await harness.api.submitI2vVideoTask({ pollIntervalMs: 10 });
  assert.equal(cancelledRes, null);
  assert.equal(confirmCalls, 1);
  assert.equal(calls.filter(c => c.url === '/api/video-tasks' && c.method === 'POST').length, 0);

  // 用户确认后提交 → 校验严格 6 字段与 Idempotency-Key，并轮询至 completed
  allowConfirm = true;
  const okRes = await harness.api.submitI2vVideoTask({ pollIntervalMs: 10 });
  assert.equal(okRes.job_id, 'vjob-001');
  const postCall = calls.find(c => c.url === '/api/video-tasks' && c.method === 'POST');
  assert.ok(postCall.headers['Idempotency-Key'], '必须携带 Idempotency-Key');
  assert.deepEqual(
    Object.keys(postCall.body).sort(),
    ['aspect_ratio', 'duration', 'model', 'production_context', 'prompt', 'provider_id'],
    'POST /api/video-tasks 必须严格 6 字段匹配 extra=forbid'
  );
  assert.deepEqual(postCall.body.production_context, { project_id: 'proj-1', canvas_id: 'cv-1', entity_id: 'ent-1' });

  await new Promise(r => setTimeout(r, 40));
  assert.ok(videoPollCount >= 1, '提交 202 后必须轮询 GET /api/video-tasks/{job_id}');
  harness.api.stopS5TaskPolling();
});

test('QIN-785 AC2: S6 母带导出调用真实 POST /export（不覆盖 project_id）、回显下载/资产链接及失败保留时间线', async () => {
  let exportShouldFail = false;
  const exportPayloads = [];

  const fetchImpl = async (url, init = {}) => {
    const u = String(url);
    if (u.startsWith('/api/projects/')) {
      return { ok: true, status: 200, json: async () => ({ project: { project_id: 'proj-1', name: '测试项目' } }) };
    }
    if (u.startsWith('/api/episode-pipelines?')) {
      return { ok: true, status: 200, json: async () => ({ pipelines: [{ pipeline_id: 'pipe-1', project_id: 'proj-1', episode_code: 'EP01', title: '第1集' }] }) };
    }
    if (u === '/api/episode-pipelines/pipe-1/export' && init.method === 'POST') {
      exportPayloads.push(JSON.parse(init.body));
      if (exportShouldFail) {
        return { ok: false, status: 503, json: async () => ({ detail: { code: 'FFMPEG_NOT_FOUND', message: '本地未检测到 FFmpeg' } }) };
      }
      return {
        ok: true,
        status: 200,
        json: async () => ({
          pipeline_id: 'pipe-1',
          project_id: 'proj-1',
          bucket: '05_exports',
          asset_id: 'ast-master-01',
          output: '05_exports/EP01/master_20261226.mp4',
          bytes: 2097152,
          duration_seconds: 12.5,
          encoder: 'h264_nvenc',
        }),
      };
    }
    if (u.includes('/timeline-manifest')) {
      return { ok: true, status: 200, json: async () => ({ timeline_manifest: { version: 2, tracks: [{ kind: 'video', clips: [{ shot_id: 'SC01_SH001', asset_id: 'a1', duration: 4 }] }] } }) };
    }
    return { ok: true, status: 200, json: async () => ({ providers: [], jobs: [], assets: [] }) };
  };

  const harness = createProductionHarness({ fetchImpl });
  await harness.api.initRouting('proj-1', false);

  // 成功导出
  const exported = await harness.api.exportMasterVideo();
  assert.equal(exported.asset_id, 'ast-master-01');
  assert.equal('project_id' in exportPayloads[0], false, '不得在请求体覆盖服务端 project_id 真源');
  assert.equal(harness.elements.get('s6ExportResultBox').hidden, false);
  assert.match(harness.elements.get('s6ExportDownloadLink').href, /\/api\/download-output\?asset_id=ast-master-01&project_id=proj-1/);
  assert.match(harness.elements.get('s6ExportAssetLink').href, /assets\.html\?project_id=proj-1&asset_id=ast-master-01/);

  // 失败导出：报错、解锁按钮且保留现有时间线
  exportShouldFail = true;
  const failed = await harness.api.exportMasterVideo();
  assert.equal(failed, null);
  assert.equal(harness.elements.get('btnExportMasterMp4').disabled, false, '导出失败后必须可靠解锁按钮');
  assert.match(harness.elements.get('s6ExportErrorBox').textContent, /FFMPEG_NOT_FOUND/);
  assert.equal(harness.api.getState().timelineClips.length, 1, '导出失败不得清空现有时间线');
});

test('QIN-785 AC3: S3～S5 ↔ 智能画布双向 URL 参数与 canvas_updated/canvas_return 刷新契约', () => {
  const harness = createProductionHarness({ search: '?project_id=proj-9&pipeline_id=pipe-9&episode_id=ep-9&stage=S4&shot_id=SC02_SH003' });
  harness.api.bindCurrentShot({ id: 'SC02_SH003', shot_id: 'SC02_SH003', project_id: 'proj-9', canvas_id: 'cv-9', asset_id: 'ast-9' });
  const goUrl = harness.api.buildCanvasRefineUrl({ stageCode: 'S4', shotId: 'SC02_SH003', canvasId: 'cv-9', assetId: 'ast-9' });
  const goParams = new URLSearchParams(goUrl.split('?')[1]);
  assert.equal(goParams.get('view'), 'canvas');
  assert.equal(goParams.get('from_stage'), 'S4');
  assert.equal(goParams.get('shot_id'), 'SC02_SH003');
  assert.equal(goParams.get('canvas_id'), 'cv-9');

  // 真实加载 storyboard-controller.js 验证返程识别与更新标记
  const sbElements = new Map([
    ['productionReturnBanner', makeFakeElement('div', 'productionReturnBanner')],
    ['productionReturnContextText', makeFakeElement('span', 'productionReturnContextText')],
    ['btnReturnToProduction', makeFakeElement('a', 'btnReturnToProduction')],
    ['btnWorkspaceReturnToProduction', makeFakeElement('a', 'btnWorkspaceReturnToProduction')],
  ]);
  const sbSandbox = {
    console,
    URL,
    URLSearchParams,
    document: {
      readyState: 'complete',
      getElementById: id => sbElements.get(id) || null,
      querySelectorAll: () => [],
      addEventListener: () => {},
    },
    localStorage: { getItem: () => '', setItem: () => {}, removeItem: () => {} },
    location: {
      origin: 'http://127.0.0.1:2077',
      href: `http://127.0.0.1:2077/static/pages/${goUrl}`,
      search: `?${goUrl.split('?')[1]}`,
    },
    history: { replaceState: () => {} },
    fetch: async () => ({ ok: true, status: 200, json: async () => ({}) }),
    addEventListener: () => {},
  };
  sbSandbox.window = sbSandbox;
  const sbCtx = vm.createContext(sbSandbox);
  vm.runInContext(readText('web/js/controllers/storyboard-controller.js'), sbCtx, { filename: 'storyboard-controller.js' });

  const ctx = sbSandbox.WorkbenchStoryboard.parseProductionReturnContext();
  assert.equal(ctx.active, true);
  assert.equal(ctx.from_stage, 'S4');
  assert.equal(ctx.shot_id, 'SC02_SH003');
  assert.equal(sbElements.get('productionReturnBanner').hidden, false);

  const backBefore = sbSandbox.WorkbenchStoryboard.buildReturnToProductionUrl();
  assert.match(backBefore, /stage=S4/);
  assert.match(backBefore, /shot_id=SC02_SH003/);
  assert.match(backBefore, /canvas_return=1/);

  sbSandbox.WorkbenchStoryboard.markCanvasUpdatedForProduction();
  assert.match(sbElements.get('btnReturnToProduction').href, /canvas_updated=1/);
});
