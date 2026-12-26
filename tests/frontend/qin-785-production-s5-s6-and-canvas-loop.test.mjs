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
  assert.doesNotMatch(prodHtml, /按已登记对白音频驱动锁定镜头时长/, 'B1: #s5AnimaticMeta 不得做无条件音频驱动承诺');
  assert.match(prodHtml, /降级策略锁定镜头时长/, 'B1: #s5AnimaticMeta 必须诚实说明降级策略');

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
      return { ok: true, status: 200, json: async () => ({ items: [], data_status: 'ok' }) };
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

test('QIN-785 B1 & B2: S4 自动派生调用 POST /animatic（反证 M2）、透明展示 audio_mode/degraded_shots 及失败态不被 finally 清空', async () => {
  let animaticShouldFail = false;
  const animaticPosts = [];
  let manifestVersion = 0;

  const fetchImpl = async (url, init = {}) => {
    const u = String(url);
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
            episode_code: 'EP01',
            title: '第1集',
            backbone_stages: [
              {
                stage_code: 'S4',
                version: 1,
                current_content: {
                  shots: [
                    { shot_id: 'SC01_SH001', prompt: '海边夕阳', duration: 3.5 },
                    { shot_id: 'SC01_SH002', prompt: '人物特写', visual_asset_id: 'ast-2', duration: 2.5 },
                  ],
                },
              },
            ],
          }],
        }),
      };
    }
    if (u === '/api/episode-pipelines/pipe-1/animatic' && init.method === 'POST') {
      const body = JSON.parse(init.body);
      animaticPosts.push(body);
      if (animaticShouldFail) {
        return {
          ok: false,
          status: 400,
          json: async () => ({ detail: { code: 'INVALID_ANIMATIC_SHOTS', message: '缺少有效音频轨' } }),
        };
      }
      manifestVersion += 1;
      return {
        ok: true,
        status: 200,
        json: async () => ({
          artifact_kind: 'animatic',
          is_final_video: false,
          persisted: true,
          manifest_version: manifestVersion,
          audio_mode: 'silent_degraded',
          degraded_shots: [
            { shot_id: 'SC01_SH001', reason: 'missing_audio' },
            { shot_id: 'SC01_SH002', reason: 'missing_audio' },
          ],
          locked_durations: { SC01_SH001: 3.5, SC01_SH002: 2.5 },
        }),
      };
    }
    if (u.includes('/timeline-manifest')) {
      if (manifestVersion === 0) {
        return { ok: false, status: 404, json: async () => ({ detail: { code: 'TIMELINE_NOT_FOUND' } }) };
      }
      return {
        ok: true,
        status: 200,
        json: async () => ({
          timeline_manifest: {
            version: manifestVersion,
            metadata: {
              animatic: {
                artifact_kind: 'animatic',
                is_final_video: false,
                audio_mode: 'silent_degraded',
                degraded_shots: [
                  { shot_id: 'SC01_SH001', reason: 'missing_audio' },
                  { shot_id: 'SC01_SH002', reason: 'missing_audio' },
                ],
              },
            },
            tracks: [{ kind: 'video', clips: [{ shot_id: 'SC01_SH001', asset_id: 's4-placeholder-SC01_SH001', duration: 3.5 }] }],
          },
        }),
      };
    }
    return { ok: true, status: 200, json: async () => ({ providers: [], items: [], assets: [] }) };
  };

  const harness = createProductionHarness({ fetchImpl });
  await harness.api.initRouting('proj-1', false);

  // 正常 S4 保存后，首次点击生成动态样片（无显式 shots 参数，无既有 timeline_manifest）
  const okRes = await harness.api.generateAnimatic();
  assert.ok(okRes, 'generateAnimatic 必须返回真实服务端响应');
  assert.equal(animaticPosts.length, 1, '必须发起真实 POST /animatic 请求（反证 M2）');
  assert.equal(animaticPosts[0].audio_fallback_policy, 'degrade_silent');
  assert.equal(animaticPosts[0].shots.length, 2, '无既有时间线时必须从 S4 自动派生镜头列表');
  assert.equal(animaticPosts[0].shots[0].shot_id, 'SC01_SH001');
  assert.equal(harness.elements.get('btnGenerateAnimatic').disabled, false);
  assert.match(harness.elements.get('s5AnimaticMeta').textContent, /silent_degraded/);
  assert.match(harness.elements.get('s5AnimaticMeta').textContent, /SC01_SH001/);

  // 400 失败后，错误状态必须保留在 DOM（不被 finally 的 renderS5S6Panels 清空），且既有时间线不丢失
  animaticShouldFail = true;
  const failRes = await harness.api.generateAnimatic();
  assert.equal(failRes, null);
  assert.equal(harness.elements.get('btnGenerateAnimatic').disabled, false, '失败后必须解锁按钮');
  assert.equal(harness.elements.get('s5AnimaticStatus').dataset.animaticState, 'error');
  assert.match(harness.elements.get('s5AnimaticStatus').textContent, /样片失败/);
  assert.match(harness.elements.get('s5AnimaticMeta').textContent, /INVALID_ANIMATIC_SHOTS/);
  assert.equal(harness.api.getState().timelineClips.length, 1, '失败不得清空已有时间线');
});

test('QIN-785 B3: GET /api/video-tasks 冷读真实 {items:[...]} 结构、过滤跨集任务、渲染 content_url 并恢复非终态轮询', async () => {
  let polledRunningJob = 0;

  const fetchImpl = async (url) => {
    const u = String(url);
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
            episode_code: 'EP01',
            title: '第1集',
            shots: [{ id: 'SC01_SH001', shot_id: 'SC01_SH001', canvas_id: 'cv-ep1', entity_id: 'ent-ep1' }],
          }],
        }),
      };
    }
    if (u.startsWith('/api/video-tasks?')) {
      return {
        ok: true,
        status: 200,
        json: async () => ({
          data_status: 'ok',
          items: [
            {
              job_id: 'vjob-done',
              project_id: 'proj-1',
              canvas_id: 'cv-ep1',
              entity_id: 'ent-ep1',
              model: 'jimeng-video-3.0',
              status: 'succeeded',
              content_url: 'https://cdn.example.invalid/vjob-done.mp4',
            },
            {
              job_id: 'vjob-running',
              project_id: 'proj-1',
              canvas_id: 'cv-ep1',
              entity_id: 'ent-ep1',
              model: 'jimeng-video-3.0',
              status: 'running',
            },
            {
              job_id: 'vjob-other-ep',
              project_id: 'proj-1',
              canvas_id: 'cv-other',
              entity_id: 'ent-other',
              model: 'jimeng-video-3.0',
              status: 'succeeded',
              content_url: 'https://cdn.example.invalid/other.mp4',
            },
          ],
        }),
      };
    }
    if (u === '/api/video-tasks/vjob-running') {
      polledRunningJob += 1;
      return {
        ok: true,
        status: 200,
        json: async () => ({
          job_id: 'vjob-running',
          status: 'succeeded',
          model: 'jimeng-video-3.0',
          content_url: 'https://cdn.example.invalid/vjob-running.mp4',
        }),
      };
    }
    if (u.includes('/timeline-manifest')) {
      return { ok: true, status: 200, json: async () => ({ timeline_manifest: { version: 1, tracks: [] } }) };
    }
    return { ok: true, status: 200, json: async () => ({ providers: [], assets: [] }) };
  };

  const harness = createProductionHarness({ fetchImpl });
  await harness.api.initRouting('proj-1', false);
  const items = await harness.api.loadVideoTasksColdRead({ pollIntervalMs: 15 });
  assert.equal(items.length, 2, '必须仅保留本集 2 条任务并过滤跨集任务 vjob-other-ep');
  assert.equal(items.some(it => it.job_id === 'vjob-other-ep'), false, '跨集任务不得串入本集列表');

  const listHtml = harness.elements.get('s5VideoTasksList').innerHTML;
  assert.match(listHtml, /vjob-done/, '必须渲染已完成任务');
  assert.match(listHtml, /data-video-task-link="vjob-done"/, '必须渲染可点击视频链接');
  assert.match(listHtml, /https:\/\/cdn\.example\.invalid\/vjob-done\.mp4/, '视频链接 href 必须指向真实 content_url');
  assert.doesNotMatch(listHtml, /vjob-other-ep/, 'DOM 不得出现跨集任务');

  await new Promise(r => setTimeout(r, 45));
  assert.ok(polledRunningJob >= 1, '冷读遇到 running 非终态任务必须自动恢复轮询');
  assert.match(harness.elements.get('s5VideoTasksList').innerHTML, /data-video-task-link="vjob-running"/);
  harness.api.stopS5TaskPolling();
});

test('QIN-785 B4: 离开 S5 取消轮询后可靠解锁并发锁 + 慢请求乱序隔离 + I2V 400/503 错误回显', async () => {
  let postSeq = 0;
  let releaseFirstPost = null;
  let forceErrorStatus = 0;

  const fetchImpl = async (url, init = {}) => {
    const u = String(url);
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
            episode_code: 'EP01',
            title: '第1集',
            shots: [{ id: 'SC01_SH001', shot_id: 'SC01_SH001', prompt: '慢推', canvas_id: 'cv-1', entity_id: 'ent-1' }],
          }],
        }),
      };
    }
    if (u === '/api/providers') {
      return {
        ok: true,
        status: 200,
        json: async () => ({
          providers: [{ provider_id: 'jimeng', name: '即梦', video_protocol: 'jimeng_cli', video_models: ['jimeng-video-3.0'] }],
        }),
      };
    }
    if (u === '/api/video-tasks' && init.method === 'POST') {
      postSeq += 1;
      if (forceErrorStatus) {
        return {
          ok: false,
          status: forceErrorStatus,
          json: async () => ({ detail: { code: 'VIDEO_PROVIDER_UNAVAILABLE', message: '服务暂不可用' } }),
        };
      }
      if (postSeq === 1) {
        await new Promise(resolve => { releaseFirstPost = resolve; });
        return { ok: true, status: 202, json: async () => ({ job_id: 'vjob-stale-1', status: 'queued', model: 'jimeng-video-3.0' }) };
      }
      await new Promise(r => setTimeout(r, 300));
      return { ok: true, status: 202, json: async () => ({ job_id: 'vjob-fresh-2', status: 'queued', model: 'jimeng-video-3.0' }) };
    }
    if (u.startsWith('/api/video-tasks/')) {
      return { ok: true, status: 200, json: async () => ({ job_id: 'vjob-fresh-2', status: 'completed', model: 'jimeng-video-3.0' }) };
    }
    if (u.startsWith('/api/video-tasks?')) {
      return { ok: true, status: 200, json: async () => ({ items: [] }) };
    }
    if (u.includes('/timeline-manifest')) {
      return { ok: true, status: 200, json: async () => ({ timeline_manifest: { version: 1, tracks: [] } }) };
    }
    return { ok: true, status: 200, json: async () => ({ assets: [] }) };
  };

  const harness = createProductionHarness({ fetchImpl });
  await harness.api.initRouting('proj-1', false);
  await harness.api.loadVideoModels();
  harness.api.bindCurrentShot({ id: 'SC01_SH001', shot_id: 'SC01_SH001', project_id: 'proj-1', prompt: '慢推', canvas_id: 'cv-1', entity_id: 'ent-1' });

  // 发起第 1 次慢提交（挂起）
  const firstPromise = harness.api.submitI2vVideoTask({ pollIntervalMs: 20 });
  await new Promise(r => setTimeout(r, 20));
  assert.equal(harness.elements.get('btnSubmitI2vTask').disabled, true, '提交进行中按钮应禁用');

  // 模拟离开 S5（调用 stopS5TaskPolling）再回到 S5
  harness.api.stopS5TaskPolling();
  assert.equal(harness.elements.get('btnSubmitI2vTask').disabled, false, 'B4: 离开 S5 后必须释放并发锁并恢复按钮可点');

  // 回到 S5 立即发起第 2 次提交（含 300ms 真实延迟）
  const secondPromise = harness.api.submitI2vVideoTask({ pollIntervalMs: 20 });
  // 此时让第 1 次迟到请求返回（乱序）
  releaseFirstPost();
  const [res1, res2] = await Promise.all([firstPromise, secondPromise]);
  assert.equal(res1, null, '迟到的旧提交结果必须被代数守卫忽略');
  assert.equal(res2.job_id, 'vjob-fresh-2', '新提交必须正常落地');
  // 等待 20ms 轮询收到 completed 终态并解锁
  await new Promise(r => setTimeout(r, 50));
  assert.equal(harness.elements.get('btnSubmitI2vTask').disabled, false, '轮询完成终态后必须解锁按钮');

  // 503 错误回显与解锁
  forceErrorStatus = 503;
  const errRes = await harness.api.submitI2vVideoTask({ pollIntervalMs: 20 });
  assert.equal(errRes, null);
  assert.equal(harness.elements.get('btnSubmitI2vTask').disabled, false, '503 失败后必须解锁按钮');
  assert.match(harness.elements.get('s5TaskStatusReadout').textContent, /VIDEO_PROVIDER_UNAVAILABLE/);
  harness.api.stopS5TaskPolling();
});

test('QIN-785 B5: storyboard.html 真实执行 ?view=canvas&canvas_id=... 直达工作台并保留 canvas-workspace 暂存交接', () => {
  const sbHtml = readText('web/pages/storyboard.html');
  const scriptMatches = [...sbHtml.matchAll(/<script(?:\s[^>]*)?>([\s\S]*?)<\/script>/g)];
  const inlineRoutingScript = scriptMatches
    .map(m => m[1])
    .find(code => code.includes('deepCanvasId') && code.includes('handleCanvasOpen'));
  assert.ok(inlineRoutingScript, 'storyboard.html 必须包含带 deepCanvasId 分支的内联路由脚本');

  const els = new Map([
    ['canvasOverviewFrame', makeFakeElement('iframe', 'canvasOverviewFrame')],
    ['storyboardMatrixContent', makeFakeElement('div', 'storyboardMatrixContent')],
    ['canvasWorkspaceStage', makeFakeElement('div', 'canvasWorkspaceStage')],
    ['toolPanelContainer', makeFakeElement('div', 'toolPanelContainer')],
    ['storyboardSceneNavContainer', makeFakeElement('div', 'storyboardSceneNavContainer')],
    ['storyboardExportFooter', makeFakeElement('div', 'storyboardExportFooter')],
    ['workspaceCanvasTitle', makeFakeElement('span', 'workspaceCanvasTitle')],
    ['workspaceCanvasIdTag', makeFakeElement('span', 'workspaceCanvasIdTag')],
    ['workspaceCanvasVersion', makeFakeElement('span', 'workspaceCanvasVersion')],
    ['workspaceProjectBadge', makeFakeElement('span', 'workspaceProjectBadge')],
  ]);
  els.get('canvasWorkspaceStage').hidden = true;

  const dispatched = [];
  const sbWindow = {
    console,
    URL,
    URLSearchParams,
    setTimeout: () => 0,
    clearTimeout: () => {},
    CustomEvent: class CustomEvent {
      constructor(type, init = {}) {
        this.type = type;
        this.detail = init.detail;
      }
    },
    document: {
      body: makeFakeElement('body', 'body'),
      title: '',
      getElementById: id => els.get(id) || null,
      querySelector: () => null,
      querySelectorAll: () => [],
      createElement: tag => makeFakeElement(tag),
      addEventListener: () => {},
    },
    location: {
      origin: 'http://127.0.0.1:2077',
      search: '?view=canvas&project_id=proj-9&pipeline_id=pipe-9&from_stage=S4&shot_id=SC02_SH003&canvas_id=cv-9',
    },
    addEventListener: () => {},
    removeEventListener: () => {},
    dispatchEvent: evt => dispatched.push(evt),
  };
  sbWindow.window = sbWindow;

  vm.runInContext(inlineRoutingScript, vm.createContext(sbWindow), { filename: 'storyboard-inline-routing.js' });

  assert.equal(els.get('canvasWorkspaceStage').hidden, false, 'B5: 带 canvas_id 深链必须直达 #canvasWorkspaceStage');
  assert.equal(els.get('canvasOverviewFrame').hidden, true, 'B5: 带 canvas_id 深链不得落入画布总览 iframe');
  assert.equal(els.get('workspaceCanvasIdTag').textContent, 'cv-9');
  assert.equal(sbWindow.__gwPendingCanvasOpen?.id, 'cv-9', 'B5: 必须写入 __gwPendingCanvasOpen 防止脚本加载时序竞态');
  assert.equal(dispatched.some(e => e.type === 'gw:render-canvas-workspace' && e.detail?.id === 'cv-9'), true);
});

test('QIN-785 S3/S4 外层容器渲染与“去画布精修”按钮点击导航契约', async () => {
  const fetchImpl = async (url) => {
    const u = String(url);
    if (u.startsWith('/api/projects/')) {
      return { ok: true, status: 200, json: async () => ({ project: { project_id: 'proj-7', name: '测试项目' } }) };
    }
    if (u.startsWith('/api/episode-pipelines?')) {
      return {
        ok: true,
        status: 200,
        json: async () => ({
          pipelines: [{
            pipeline_id: 'pipe-7',
            project_id: 'proj-7',
            episode_code: 'EP01',
            title: '第1集',
            backbone_stages: [
              {
                stage_code: 'S4',
                version: 1,
                current_content: {
                  shots: [{ shot_id: 'SC01_SH001', prompt: '海边夕阳', canvas_id: 'cv-s4-1', duration: 4 }],
                },
              },
            ],
          }],
        }),
      };
    }
    if (u.startsWith('/api/projects/proj-7/assets') || u.includes('/assets')) {
      return {
        ok: true,
        status: 200,
        json: async () => ({
          assets: [{ asset_id: 'ast-s3-1', name: '主角设定图', kind: 'character', canvas_id: 'cv-s3-1' }],
        }),
      };
    }
    return { ok: true, status: 200, json: async () => ({ providers: [], items: [], timeline_manifest: { version: 1, tracks: [] } }) };
  };

  const harness = createProductionHarness({
    search: '?project_id=proj-7&pipeline_id=pipe-7&stage=S4',
    fetchImpl,
  });
  await harness.api.initRouting('proj-7', false);

  const s4Html = harness.elements.get('stageS4ShotsList').innerHTML;
  assert.match(s4Html, /SC01_SH001/, 'S4 镜头条必须渲染真实分镜');
  assert.match(s4Html, /data-canvas-refine-btn="S4"/, 'S4 镜头条必须渲染“去画布精修”按钮');
  assert.match(s4Html, /data-shot-id="SC01_SH001"/, 'S4 按钮必须绑定 shot_id');
  assert.match(s4Html, /canvasId:\s*'cv-s4-1'/, 'S4 按钮点击动作必须传递 canvasId');

  // 点击触发 openInCanvas 导航验证
  const navUrl = harness.api.openInCanvas({ stageCode: 'S4', shotId: 'SC01_SH001', canvasId: 'cv-s4-1' });
  assert.match(navUrl, /storyboard\.html\?view=canvas/);
  assert.match(navUrl, /from_stage=S4/);
  assert.match(navUrl, /canvas_id=cv-s4-1/);
  assert.equal(harness.navigatedUrls[harness.navigatedUrls.length - 1], navUrl);

  const urlS3 = harness.api.buildCanvasRefineUrl({ stageCode: 'S3', assetId: 'ast-s3-1', canvasId: 'cv-s3-1' });
  assert.match(urlS3, /view=canvas/);
  assert.match(urlS3, /from_stage=S3/);
  assert.match(urlS3, /asset_id=ast-s3-1/);
  assert.match(urlS3, /canvas_id=cv-s3-1/);
});

test('QIN-785 R2-B1: Animatic 在途延迟 300ms 切分集后立即可用，旧集 200/400 迟到回包均不污染新集', async () => {
  let releaseEp1Animatic = null;
  let ep1ShouldFail = false;
  const animaticPostTargets = [];

  const fetchImpl = async (url, init = {}) => {
    const u = String(url);
    if (u.startsWith('/api/projects/')) {
      return { ok: true, status: 200, json: async () => ({ project: { project_id: 'proj-1', name: '测试项目' } }) };
    }
    if (u.startsWith('/api/episode-pipelines?')) {
      return {
        ok: true,
        status: 200,
        json: async () => ({
          pipelines: [
            {
              pipeline_id: 'pipe-1',
              project_id: 'proj-1',
              episode_code: 'EP01',
              title: '第1集',
              backbone_stages: [{ stage_code: 'S4', version: 1, current_content: { shots: [{ shot_id: 'SC01_SH001', duration: 3 }] } }],
            },
            {
              pipeline_id: 'pipe-2',
              project_id: 'proj-1',
              episode_code: 'EP02',
              title: '第2集',
              backbone_stages: [{ stage_code: 'S4', version: 1, current_content: { shots: [{ shot_id: 'SC02_SH001', duration: 4 }] } }],
            },
          ],
        }),
      };
    }
    if (u === '/api/episode-pipelines/pipe-1/animatic' && init.method === 'POST') {
      animaticPostTargets.push('pipe-1');
      await new Promise(resolve => { releaseEp1Animatic = resolve; });
      if (ep1ShouldFail) {
        return { ok: false, status: 400, json: async () => ({ detail: { code: 'ANIMATIC_AUDIO_MISSING', message: '旧集缺音频' } }) };
      }
      return {
        ok: true,
        status: 200,
        json: async () => ({
          artifact_kind: 'animatic',
          is_final_video: false,
          persisted: true,
          manifest_version: 1,
          audio_mode: 'silent_degraded',
          total_duration: 3.0,
          locked_durations: { SC01_SH001: 3.0 },
          degraded_shots: [{ shot_id: 'SC01_SH001', reason: 'missing_audio' }],
        }),
      };
    }
    if (u === '/api/episode-pipelines/pipe-2/animatic' && init.method === 'POST') {
      animaticPostTargets.push('pipe-2');
      await new Promise(r => setTimeout(r, 20));
      return {
        ok: true,
        status: 200,
        json: async () => ({
          artifact_kind: 'animatic',
          is_final_video: false,
          persisted: true,
          manifest_version: 1,
          audio_mode: 'silent_degraded',
          total_duration: 4.0,
          locked_durations: { SC02_SH001: 4.0 },
          degraded_shots: [{ shot_id: 'SC02_SH001', reason: 'missing_audio' }],
        }),
      };
    }
    if (u.includes('/timeline-manifest')) {
      return { ok: false, status: 404, json: async () => ({ detail: { code: 'TIMELINE_NOT_FOUND' } }) };
    }
    return { ok: true, status: 200, json: async () => ({ providers: [], items: [], assets: [] }) };
  };

  const harness = createProductionHarness({ fetchImpl });
  await harness.api.initRouting('proj-1', false);

  // 场景 1：旧集 pipe-1 样片 POST 在途延迟，切到 pipe-2 → 新集按钮立即可用且状态不显示旧集进行中
  ep1ShouldFail = false;
  const staleOkPromise = harness.api.generateAnimatic();
  await new Promise(r => setTimeout(r, 300));
  assert.equal(harness.elements.get('btnGenerateAnimatic').disabled, true, '旧集在途期间按钮应禁用');

  await harness.api.openEpisode('pipe-2', 'S5');
  assert.equal(harness.api.getState().pipelineId, 'pipe-2');
  assert.equal(harness.elements.get('btnGenerateAnimatic').disabled, false, 'R2-B1: 切到新分集后按钮必须立即可用，不得永久锁死');
  assert.notEqual(harness.elements.get('s5AnimaticStatus').dataset.animaticState, 'running', 'R2-B1: 新分集不得残留旧集组装中状态');

  // 释放旧集 200 迟到回包 → 不污染 pipe-2
  releaseEp1Animatic();
  const staleRes1 = await staleOkPromise;
  assert.equal(staleRes1, null, '旧集迟到 200 回包必须被忽略');
  assert.equal(harness.elements.get('btnGenerateAnimatic').disabled, false);

  // 新集 pipe-2 可正常发起并完成样片生成
  const ep2Res = await harness.api.generateAnimatic();
  assert.ok(ep2Res, 'R2-B1: 新分集必须能正常提交并完成样片生成');
  assert.equal(animaticPostTargets.filter(t => t === 'pipe-2').length, 1);
  assert.match(harness.elements.get('s5AnimaticStatus').textContent, /已锁定 4\.0s/);

  // 场景 2：切回 pipe-1 发起必 400 慢请求，再切到 pipe-2 → 迟到 400 不污染 pipe-2 状态
  await harness.api.openEpisode('pipe-1', 'S5');
  ep1ShouldFail = true;
  const staleErrPromise = harness.api.generateAnimatic();
  await new Promise(r => setTimeout(r, 30));
  await harness.api.openEpisode('pipe-2', 'S5');
  releaseEp1Animatic();
  const staleRes2 = await staleErrPromise;
  assert.equal(staleRes2, null);
  assert.notEqual(harness.elements.get('s5AnimaticStatus').dataset.animaticState, 'error', '旧集迟到 400 不得污染新分集错误态');
  assert.equal(harness.elements.get('btnGenerateAnimatic').disabled, false);
});

test('QIN-785 R2-B2: 单镜先发慢请求迟到返回不得误删后发在途请求锁与按钮禁用态', async () => {
  let shotPostSeq = 0;
  let releaseFirstShot = null;
  let releaseSecondShot = null;

  const fetchImpl = async (url, init = {}) => {
    const u = String(url);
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
            episode_code: 'EP01',
            title: '第1集',
            shots: [{ id: 'SC01_SH001', shot_id: 'SC01_SH001', prompt: '慢推镜头' }],
          }],
        }),
      };
    }
    if (u === '/api/episode-pipelines/pipe-1/shots/SC01_SH001/generate' && init.method === 'POST') {
      shotPostSeq += 1;
      if (shotPostSeq === 1) {
        await new Promise(resolve => { releaseFirstShot = resolve; });
        return { ok: true, status: 202, json: async () => ({ shot: { shot_id: 'SC01_SH001', job_id: 'shot-stale-1', status: 'queued' } }) };
      }
      if (shotPostSeq === 2) {
        await new Promise(resolve => { releaseSecondShot = resolve; });
        return { ok: true, status: 202, json: async () => ({ shot: { shot_id: 'SC01_SH001', job_id: 'shot-fresh-2', status: 'completed' } }) };
      }
      return { ok: true, status: 202, json: async () => ({ shot: { shot_id: 'SC01_SH001', job_id: `shot-dup-${shotPostSeq}`, status: 'completed' } }) };
    }
    if (u.includes('/timeline-manifest')) {
      return { ok: true, status: 200, json: async () => ({ timeline_manifest: { version: 1, tracks: [] } }) };
    }
    return { ok: true, status: 200, json: async () => ({ providers: [], items: [], assets: [] }) };
  };

  const harness = createProductionHarness({ fetchImpl });
  await harness.api.initRouting('proj-1', false);
  harness.api.bindCurrentShot({ id: 'SC01_SH001', shot_id: 'SC01_SH001', project_id: 'proj-1', prompt: '慢推镜头' });

  // 第 1 次单镜提交挂起
  try {
    const firstShotPromise = harness.api.submitSingleShotGenerate({ pollIntervalMs: 20 });
    await new Promise(r => setTimeout(r, 20));
    assert.equal(harness.elements.get('btnSubmitSingleShotGen').disabled, true);

    // 离开 S5 清理轮询与锁，再回到 S5 发起第 2 次单镜提交（同样处于在途挂起态）
    harness.api.stopS5TaskPolling();
    assert.equal(harness.elements.get('btnSubmitSingleShotGen').disabled, false);

    const secondShotPromise = harness.api.submitSingleShotGenerate({ pollIntervalMs: 20 });
    await new Promise(r => setTimeout(r, 20));
    assert.equal(harness.elements.get('btnSubmitSingleShotGen').disabled, true, '第 2 次提交在途时按钮必须保持禁用');

    // 此时第 1 次迟到请求先返回 → 绝不得误删第 2 次在途锁，按钮必须仍禁用，且无法并发插入第 3 次提交
    releaseFirstShot();
    const res1 = await firstShotPromise;
    assert.equal(res1, null, '第 1 次迟到回包必须被代际守卫丢弃');
    assert.equal(harness.elements.get('btnSubmitSingleShotGen').disabled, true, 'R2-B2: 旧请求迟到返回不得提前解锁第 2 次在途按钮');

    const blockedThird = await harness.api.submitSingleShotGenerate({ pollIntervalMs: 20 });
    assert.equal(blockedThird, null, 'R2-B2: 第 2 次仍在途时必须继续防重入拦截第 3 次提交');
    assert.equal(shotPostSeq, 2, 'R2-B2: 不得发出第 3 次重复 POST');

    // 释放第 2 次提交（终态 completed）→ 正常完成并解锁
    releaseSecondShot();
    const res2 = await secondShotPromise;
    assert.equal(res2?.shot?.job_id, 'shot-fresh-2');
    assert.equal(harness.elements.get('btnSubmitSingleShotGen').disabled, false);
  } finally {
    if (releaseFirstShot) releaseFirstShot();
    if (releaseSecondShot) releaseSecondShot();
    harness.api.stopS5TaskPolling();
  }
});
