// QIN-796（GitHub Issue #1140）：前端 503 有界退避重试、离视口取消、cache_only 自适应熔断与 provenance 按需加载测试。
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import test from 'node:test';

const repoRoot = process.cwd();
const assetManagerSource = readFileSync(path.join(repoRoot, 'web/js/modules/asset-manager.js'), 'utf8');
const previewModuleSource = readFileSync(path.join(repoRoot, 'web/js/modules/asset-manager/preview.js'), 'utf8');

function extractFunction(source, name) {
  const markers = [`async function ${name}(`, `function ${name}(`];
  let start = -1;
  for (const marker of markers) {
    start = source.indexOf(marker);
    if (start >= 0) break;
  }
  assert.ok(start >= 0, `未找到函数 ${name}`);
  const parenOpen = source.indexOf('(', start);
  let parenDepth = 0;
  let parenClose = -1;
  for (let i = parenOpen; i < source.length; i += 1) {
    if (source[i] === '(') parenDepth += 1;
    else if (source[i] === ')') {
      parenDepth -= 1;
      if (parenDepth === 0) { parenClose = i; break; }
    }
  }
  assert.ok(parenClose > parenOpen, `函数 ${name} 参数括号未闭合`);
  const open = source.indexOf('{', parenClose);
  let depth = 0;
  let quote = '';
  for (let i = open; i < source.length; i += 1) {
    const ch = source[i];
    if (quote) {
      if (ch === '\\') { i += 1; continue; }
      if (ch === quote) quote = '';
      continue;
    }
    if (ch === "'" || ch === '"' || ch === '`') { quote = ch; continue; }
    if (ch === '{') depth += 1;
    else if (ch === '}') {
      depth -= 1;
      if (depth === 0) return source.slice(start, i + 1);
    }
  }
  throw new Error(`函数 ${name} 括号未闭合`);
}

function makeFakeImage(src, attrs = {}, rect = { top: 100, bottom: 260 }) {
  const attrMap = new Map(Object.entries({ src, ...attrs }));
  const listeners = new Map();
  const requests = [];
  const img = {
    isConnected: true,
    complete: false,
    naturalWidth: 0,
    dataset: { registryPreviewVisible: 'true' },
    requests,
    listeners,
    _rect: rect,
    get src() { return attrMap.get('src') || ''; },
    set src(val) { attrMap.set('src', String(val)); if (val && !String(val).startsWith('data:')) requests.push(String(val)); },
    getAttribute(k) { return attrMap.has(k) ? attrMap.get(k) : null; },
    setAttribute(k, v) { attrMap.set(k, String(v)); },
    removeAttribute(k) { attrMap.delete(k); },
    hasAttribute(k) { return attrMap.has(k); },
    addEventListener(type, fn) { listeners.set(type, fn); },
    removeEventListener(type) { listeners.delete(type); },
    getBoundingClientRect() { return this._rect; },
  };
  return img;
}

test('AC1：503 失败触发有界退避重试（最多 2 次），超限后返回 false 交由占位降级，且跳过离线与 cache_only', async () => {
  const placeholder = 'data:image/svg+xml,%3Csvg xmlns=%22http://www.w3.org/2000/svg%22 width=%221%22 height=%221%22/%3E';
  const harness = new Function('setTimeout', 'clearTimeout', `
    const REGISTRY_PREVIEW_PLACEHOLDER = ${JSON.stringify(placeholder)};
    let registryPreviewQueue = [], registryPreviewActive = 0, registryPreviewInteractionCount = 0;
    let registryPreviewScheduleRevision = 1;
    const registryPreviewInFlight = new Set(), REGISTRY_PREVIEW_CONCURRENCY = 4;
    var REGISTRY_PREVIEW_RETRY_MAX = 2;
    var REGISTRY_PREVIEW_RETRY_BASE_MS = 10;
    var registryPreviewRetryTimers = new Map();
    const clearRegistryPreviewWatchdog = () => {};
    const finalizeRegistryPreviewLayout = () => {};
    ${extractFunction(assetManagerSource, 'clearRegistryPreviewRetryTimer')}
    ${extractFunction(assetManagerSource, 'clearRegistryPreviewRetryTimers')}
    ${extractFunction(assetManagerSource, 'cancelOffscreenRegistryPreviewRetries')}
    ${extractFunction(assetManagerSource, 'scheduleRegistryPreviewRetry')}
    ${extractFunction(assetManagerSource, 'takeRegistryPreviewImage')}
    ${extractFunction(assetManagerSource, 'pumpRegistryPreviewQueue')}
    return {
      scheduleRegistryPreviewRetry,
      cancelOffscreenRegistryPreviewRetries,
      pendingRetryCount: () => registryPreviewRetryTimers.size,
      queueLength: () => registryPreviewQueue.length,
    };
  `)(setTimeout, clearTimeout);

  const img = makeFakeImage('/api/media-preview?asset_id=a1&w=256&v=abc');
  // 第 1 次失败 → 安排第 1 次退避重试
  assert.equal(harness.scheduleRegistryPreviewRetry(img, { maxRetries: 2, baseDelayMs: 10 }), true);
  assert.equal(img.src, placeholder, '退避等待期间保持透明占位，不露破图');
  assert.equal(harness.pendingRetryCount(), 1);
  await new Promise(resolve => setTimeout(resolve, 35));
  assert.equal(img.requests.length, 1, '第 1 次退避到期应重发预览请求');
  assert.equal(img.requests[0], '/api/media-preview?asset_id=a1&w=256&v=abc');

  // 第 2 次失败 → 安排第 2 次退避重试
  assert.equal(harness.scheduleRegistryPreviewRetry(img, { maxRetries: 2, baseDelayMs: 10 }), true);
  await new Promise(resolve => setTimeout(resolve, 45));
  assert.equal(img.requests.length, 2, '第 2 次退避到期应重发预览请求');

  // 第 3 次失败 → 已达上限，返回 false 优雅降级占位，绝不无限重试
  assert.equal(harness.scheduleRegistryPreviewRetry(img, { maxRetries: 2, baseDelayMs: 10 }), false);
  assert.equal(harness.pendingRetryCount(), 0);

  // 离线来源与 cache_only=1 不进入退避重试
  const offlineImg = makeFakeImage('/api/media-preview?asset_id=off1&w=256', { 'data-registry-cache-only': '' });
  assert.equal(harness.scheduleRegistryPreviewRetry(offlineImg, { maxRetries: 2, baseDelayMs: 10 }), false);
  const cacheOnlyImg = makeFakeImage('/api/media-preview?asset_id=v1&w=256&cache_only=1');
  assert.equal(harness.scheduleRegistryPreviewRetry(cacheOnlyImg, { maxRetries: 2, baseDelayMs: 10 }), false);
});

test('AC1（GW-DoD-v1 异步·取消）：卡片滚出视口时立即中止未完成缩略图退避队列', async () => {
  const placeholder = 'data:image/svg+xml,%3Csvg xmlns=%22http://www.w3.org/2000/svg%22 width=%221%22 height=%221%22/%3E';
  const harness = new Function('setTimeout', 'clearTimeout', `
    const REGISTRY_PREVIEW_PLACEHOLDER = ${JSON.stringify(placeholder)};
    let registryPreviewQueue = [], registryPreviewActive = 0, registryPreviewInteractionCount = 0;
    let registryPreviewScheduleRevision = 1;
    const registryPreviewInFlight = new Set(), REGISTRY_PREVIEW_CONCURRENCY = 4;
    var REGISTRY_PREVIEW_RETRY_MAX = 2;
    var REGISTRY_PREVIEW_RETRY_BASE_MS = 30;
    var registryPreviewRetryTimers = new Map();
    const clearRegistryPreviewWatchdog = () => {};
    const finalizeRegistryPreviewLayout = () => {};
    ${extractFunction(assetManagerSource, 'clearRegistryPreviewRetryTimer')}
    ${extractFunction(assetManagerSource, 'clearRegistryPreviewRetryTimers')}
    ${extractFunction(assetManagerSource, 'cancelOffscreenRegistryPreviewRetries')}
    ${extractFunction(assetManagerSource, 'scheduleRegistryPreviewRetry')}
    ${extractFunction(assetManagerSource, 'takeRegistryPreviewImage')}
    ${extractFunction(assetManagerSource, 'pumpRegistryPreviewQueue')}
    return {
      scheduleRegistryPreviewRetry,
      cancelOffscreenRegistryPreviewRetries,
      pendingRetryCount: () => registryPreviewRetryTimers.size,
    };
  `)(setTimeout, clearTimeout);

  const img = makeFakeImage('/api/media-preview?asset_id=scroll1&w=256&v=1', {}, { top: 100, bottom: 260 });
  assert.equal(harness.scheduleRegistryPreviewRetry(img, { maxRetries: 2, baseDelayMs: 40 }), true);
  assert.equal(harness.pendingRetryCount(), 1);

  // 模拟快速滚动：卡片滚出视口（top=-500, bottom=-340），视口范围 [-96, 800]
  img._rect = { top: -500, bottom: -340 };
  harness.cancelOffscreenRegistryPreviewRetries(-96, 800);
  assert.equal(harness.pendingRetryCount(), 0, '离视口卡片的退避定时器必须被立即清除');
  assert.equal(img.dataset.registryPreviewSrc, '/api/media-preview?asset_id=scroll1&w=256&v=1', '离视口后恢复待激活 URL');
  assert.equal(img.dataset.registryPreviewLoaded, 'false');

  await new Promise(resolve => setTimeout(resolve, 60));
  assert.equal(img.requests.length, 0, '被取消的退避队列不得在离视口后继续发起网络请求');
});

test('AC2：在线视频 cache_only=1 连续未命中达阈值后熔断，不再刷屏 404；离线来源保持 cache_only=1', () => {
  const harness = new Function(`
    var REGISTRY_CACHE_FIRST_MISS_THRESHOLD = 3;
    var registryCacheFirstConsecutiveMisses = 0;
    ${extractFunction(assetManagerSource, 'resetRegistryCacheFirstProbeState')}
    ${extractFunction(assetManagerSource, 'recordRegistryCacheFirstHit')}
    ${extractFunction(assetManagerSource, 'recordRegistryCacheFirstMiss')}
    ${extractFunction(assetManagerSource, 'shouldBypassCacheFirstProbe')}
    ${extractFunction(assetManagerSource, 'registryDeferredPreviewSource')}
    return {
      resetRegistryCacheFirstProbeState,
      recordRegistryCacheFirstHit,
      recordRegistryCacheFirstMiss,
      shouldBypassCacheFirstProbe,
      registryDeferredPreviewSource,
    };
  `)();

  const onlineVideo = makeFakeImage('/api/media-preview?asset_id=vid1&w=256&v=fp1', { 'data-registry-cache-first': '' });
  const offlineAsset = makeFakeImage('/api/media-preview?asset_id=off1&w=256&v=fp2', { 'data-registry-cache-only': '' });

  // 初始未达阈值：在线视频尝试 cache_only=1
  assert.match(harness.registryDeferredPreviewSource(onlineVideo), /cache_only=1/);
  harness.recordRegistryCacheFirstMiss();
  harness.recordRegistryCacheFirstMiss();
  assert.equal(harness.shouldBypassCacheFirstProbe(), false);
  harness.recordRegistryCacheFirstMiss();
  assert.equal(harness.shouldBypassCacheFirstProbe(), true);

  // 达到阈值后：在线视频不再盲发 cache_only=1，直接走后端 preview_fast_cache 快路径
  const bypassed = harness.registryDeferredPreviewSource(onlineVideo);
  assert.equal(bypassed, '/api/media-preview?asset_id=vid1&w=256&v=fp1');
  assert.doesNotMatch(bypassed, /cache_only=1/);

  // 离线来源任何时候都必须保持 cache_only=1
  assert.match(harness.registryDeferredPreviewSource(offlineAsset), /cache_only=1/);

  // 命中缓存或重置会话后恢复探测
  harness.recordRegistryCacheFirstHit();
  assert.equal(harness.shouldBypassCacheFirstProbe(), false);
  assert.match(harness.registryDeferredPreviewSource(onlineVideo), /cache_only=1/);
});

test('AC2：普通扫描素材（has_provenance=false）不请求 /provenance，消除红色 404 噪音；产物素材正常加载', async () => {
  const requestedIds = [];
  const merged = [];
  const harness = new Function('assetManagerApi', 'mergeRegistryAssetUpdate', `
    let registryDetail = null;
    let registryAssets = [];
    let selectedRegistryAssetId = '';
    const detailViewerState = { open: false, items: [], mediaCanvasItems: [], index: 0, id: '', mediaCanvasActiveId: '' };
    const detailMediaCanvasItems = () => [];
    const detailMediaCanvasPersistId = () => '';
    const renderDetailViewer = () => {};
    const syncRegistrySelectionViews = () => true;
    const render = () => {};
    ${extractFunction(previewModuleSource, 'shouldHydrateRegistryAssetProvenance')}
    ${extractFunction(previewModuleSource, 'hydrateRegistryAssetProvenance')}
    return {
      shouldHydrateRegistryAssetProvenance,
      hydrateRegistryAssetProvenance,
      setDetail: d => { registryDetail = d; },
    };
  `)(
    {
      getRegistryAssetProvenance: async id => {
        requestedIds.push(id);
        return {
          ok: true,
          json: async () => ({ provenance: { task_id: 'task-99', version: 'v1' } }),
        };
      },
    },
    item => merged.push(item),
  );

  // 1. 普通本地扫描素材（has_provenance: false）→ 0 次 /provenance 网络请求
  const plainAsset = { id: 'plain-1', name: 'photo.png', has_provenance: false };
  assert.equal(harness.shouldHydrateRegistryAssetProvenance(plainAsset), false);
  harness.setDetail(plainAsset);
  await harness.hydrateRegistryAssetProvenance('plain-1', plainAsset);
  assert.deepEqual(requestedIds, [], '普通素材不得盲发 /provenance 触发 404');

  // 2. 已有内联 provenance → 0 次重复请求
  const inlineProvAsset = { id: 'prod-inline', provenance: { task_id: 't-1' }, has_provenance: true };
  assert.equal(harness.shouldHydrateRegistryAssetProvenance(inlineProvAsset), false);
  await harness.hydrateRegistryAssetProvenance('prod-inline', inlineProvAsset);
  assert.deepEqual(requestedIds, []);

  // 3. 标注 has_provenance: true 且尚未加载来源链 → 按需请求并合并
  const producedAsset = { id: 'prod-1', name: 'render.png', has_provenance: true };
  assert.equal(harness.shouldHydrateRegistryAssetProvenance(producedAsset), true);
  harness.setDetail(producedAsset);
  await harness.hydrateRegistryAssetProvenance('prod-1', producedAsset);
  assert.deepEqual(requestedIds, ['prod-1']);
  assert.equal(merged.length, 1);
  assert.equal(merged[0].provenance.task_id, 'task-99');
});
