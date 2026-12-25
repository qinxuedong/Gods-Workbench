// [QIN-790] 资产库大目录扫描长轮询（去除 120s 死限）与顶部芯片/左树父根计数同步闭环行为回归
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';

const MANAGER = readFileSync(new URL('../../web/js/modules/asset-manager.js', import.meta.url), 'utf8');
const CONTROLLER = readFileSync(new URL('../../web/js/controllers/assets-controller.js', import.meta.url), 'utf8');

function sliceBetween(src, startMarker, endMarker) {
  const start = src.indexOf(startMarker);
  const end = src.indexOf(endMarker, start);
  assert.ok(start >= 0 && end > start, `未找到源码切片: ${startMarker} .. ${endMarker}`);
  return src.slice(start, end);
}

const stateBlock = sliceBetween(
  MANAGER,
  'let currentStatusText =',
  '\nfunction currentStatusElement(){',
);
const setStatusSrc = sliceBetween(
  MANAGER,
  'function setStatus(',
  '\nfunction showAssetNotice(',
);
const waitJobSrc = sliceBetween(
  MANAGER,
  'async function waitForAssetIndexJob(',
  '\nasync function copyTextToClipboard',
);
const facetAndPollSrc = sliceBetween(
  MANAGER,
  'let registryFacetRefreshGeneration = 0;',
  '\nasync function reconcileRegistryIndexChanges(',
);
const reconcileSrc = sliceBetween(
  MANAGER,
  'async function applyRegistryIndexReconcile(',
  '\nfunction syncRegistryCardsInPlace(',
);
const qin790SectionSrc = sliceBetween(
  MANAGER,
  '// === QIN-790：',
  '\nfunction closeRegistrySelectMenus(){',
);
const startPollSrc = sliceBetween(
  MANAGER,
  'function startRegistryAutomaticIndexPolling(){',
  '\n    clearInterval(inboxBadgeTimer);',
);
const overviewStatsSrc = sliceBetween(
  MANAGER,
  'function renderRegistryOverviewStats(){',
  '\nfunction renderRegistryOverview(){',
);
const statusSigSrc = sliceBetween(
  MANAGER,
  'function registryStatusViewSignatureOf(',
  '\n// null 表示',
);

function buildRuntimeHarness(overrides = {}) {
  const statusEl = {
    textContent: '',
    attrs: new Map(),
    querySelector: () => null,
    setAttribute(k, v) { this.attrs.set(k, String(v)); },
    removeAttribute(k) { this.attrs.delete(k); },
  };
  const statsHost = { innerHTML: '' };
  const footerStrong = { textContent: '0' };
  const interruptedHost = { innerHTML: '' };
  const visibilityListeners = new Set();
  const timers = new Map();
  let nextTimerId = 1;
  let nowMs = 0;

  const doc = {
    hidden: false,
    querySelector(selector) {
      if (selector === '.registry-overview-stats') return statsHost;
      if (selector === '.registry-vault-footer strong') return footerStrong;
      if (selector === '[data-registry-index-interrupted-host]') return interruptedHost;
      return null;
    },
    createElement() {
      let html = '';
      return {
        set innerHTML(v) { html = String(v || ''); },
        get innerHTML() { return html; },
        querySelector(sel) {
          if (sel === '.registry-overview-stats') {
            const m = html.match(/<section class="registry-overview-stats"[^>]*>([\s\S]*?)<\/section>/);
            return m ? { innerHTML: m[1] } : null;
          }
          return null;
        },
      };
    },
    addEventListener(evt, fn) {
      if (evt === 'visibilitychange') visibilityListeners.add(fn);
    },
    removeEventListener(evt, fn) {
      if (evt === 'visibilitychange') visibilityListeners.delete(fn);
    },
  };

  const win = {
    setTimeout(fn, delay) {
      const id = nextTimerId++;
      timers.set(id, { id, fn, delay: Number(delay || 0), at: nowMs + Number(delay || 0) });
      return id;
    },
    clearTimeout(id) {
      timers.delete(id);
    },
    clearInterval() {},
  };

  const calls = {
    getWorkspaceJob: [],
    getRegistryStatus: 0,
    getRegistryFacets: 0,
    refreshRegistryAssets: 0,
    loadAssetAllowedRootPaths: 0,
    render: 0,
    notifyShellTreeSnapshot: 0,
    invalidateCache: [],
    httpRequests: [],
    reindexRequests: [],
  };

  const api = {
    getWorkspaceJob: overrides.getWorkspaceJob || (async id => {
      calls.getWorkspaceJob.push(id);
      return { job: { job_id: id, status: 'succeeded', result: { scanned: 12 } } };
    }),
    getRegistryFacets: overrides.getRegistryFacets || (async () => {
      calls.getRegistryFacets += 1;
      return {
        kinds: [{ name: 'image', count: 2472 }, { name: 'audio', count: 10 }],
        categories: [{ name: 'image', count: 2472 }, { name: 'audio', count: 10 }],
        tags: [],
        collections: [],
        roots: [{ id: 'root_nas', count: 2482 }],
      };
    }),
    reindexAssetSource: overrides.reindexAssetSource || (async (payload, opts) => {
      calls.reindexRequests.push({ payload, opts });
      return { job_id: 'job_index_fallback_001' };
    }),
  };

  const http = {
    request: overrides.httpRequest || (async (url, opts) => {
      calls.httpRequests.push({ url, opts });
      return { job: { job_id: 'job_index_retry_001', status: 'queued', version: 2 } };
    }),
  };

  const fakeDate = { now: () => nowMs };
  const fakeSetTimeout = (fn, delay) => win.setTimeout(fn, delay);
  const fakeClearTimeout = id => win.clearTimeout(id);
  const fakeClearInterval = id => win.clearInterval(id);

  const fn = new Function(
    'document', 'window', 'Date', 'setTimeout', 'clearTimeout', 'clearInterval',
    'apiJsonResponse', 'assetManagerApi', 'assetManagerHttp',
    'currentStatusElement', 'announceTopbarStatus', 'setWorkspaceTaskContext', 'markIndexState',
    'invalidateRegistryAssetCache', 'refreshRegistryAssets', 'loadAssetAllowedRootPaths',
    'activeTab', 'assetBoardById', 'render', 'notifyShellTreeSnapshot', 'refreshIcons',
    'getRegistryStatusInFlight', 'applyRegistryStatusForRequest', 'reconcileRegistryIndexChanges',
    'syncRegistryCardsInPlace', 'assetTreeGlobalRootsList', 'registryNavFolder', 'escapeAttr', 'escapeHtml',
    'canvasAssetsData',
    `
    let registryFacets = {kinds:[], categories:[], tags:[], collections:[], roots:[]};
    let registryStatus = {ready:true, backend:'json-state', revision:1, jobs:[], overview:{}};
    let registryTotal = 0;
    let registryTotalKnown = false;
    let registryStatCategory = '';
    let registryRequestSeq = 1;
    let registryAutoPollTimer = 0;
    let registryAutoPollBusy = false;
    let registryObservedJobKey = '';
    let inboxBadgeTimer = 0;
    const registryQueryString = () => 'limit=48';
    const registryCategoryCount = cat => Number((registryFacets.categories || []).find(i => i.name === cat)?.count || 0);
    const registryFacetKindCount = kind => Number((registryFacets.kinds || []).find(i => i.name === kind)?.count || 0);
    ${stateBlock}
    ${qin790SectionSrc}
    ${statusSigSrc}
    ${setStatusSrc}
    ${waitJobSrc}
    ${facetAndPollSrc}
    ${reconcileSrc}
    ${overviewStatsSrc}
    ${startPollSrc}
    }
    return {
      setStatus,
      waitForAssetIndexJob,
      refreshRegistryFacetData,
      pollRegistryAutomaticIndex,
      startRegistryAutomaticIndexPolling,
      stopRegistryAutomaticIndexPolling,
      retryInterruptedIndexJob,
      renderRegistryOverviewStats,
      renderRegistryIndexInterruptedBanner,
      registryStatusViewSignatureOf,
      registryStatusJobKey,
      getState: () => ({
        currentStatusText,
        activeIndexJobState,
        interruptedIndexJobState,
        indexRetryInFlight,
        registryFacets,
        registryStatus,
        registryAutoPollDisposed,
        registryAutoPollTimer,
        registryAutoPollBusy,
      }),
      setRegistryStatus: s => { registryStatus = s; },
      setRegistryFacets: f => { registryFacets = f; },
      setRegistryStatCategory: c => { registryStatCategory = c; },
      dismissInterrupted: id => { dismissedInterruptedJobIds.add(id); },
    };
    `,
  );

  const env = fn(
    doc, win, fakeDate, fakeSetTimeout, fakeClearTimeout, fakeClearInterval,
    async r => r, api, http,
    () => statusEl, () => false, () => {}, () => {},
    reason => calls.invalidateCache.push(reason),
    async () => { calls.refreshRegistryAssets += 1; },
    async () => { calls.loadAssetAllowedRootPaths += 1; },
    'registry', () => null,
    () => { calls.render += 1; },
    () => { calls.notifyShellTreeSnapshot += 1; },
    () => {},
    overrides.getRegistryStatusInFlight || (async () => {
      calls.getRegistryStatus += 1;
      return { ready: true, revision: 2, overview: { roots: [], active_job: null, last_job: null } };
    }),
    s => { env.setRegistryStatus(s); },
    async () => false,
    () => {},
    () => [{ id: 'root_nas', name: 'NAS', availability: 'online' }],
    { rootId: '' },
    v => String(v ?? ''),
    v => String(v ?? ''),
    { canvases: [] },
  );

  async function flushNextTimer() {
    if (!timers.size) return false;
    const next = [...timers.values()].sort((a, b) => a.at - b.at)[0];
    timers.delete(next.id);
    nowMs = Math.max(nowMs, next.at);
    await next.fn();
    for (let i = 0; i < 8; i += 1) await Promise.resolve();
    return true;
  }

  return {
    env,
    doc,
    statusEl,
    statsHost,
    footerStrong,
    interruptedHost,
    calls,
    timers,
    visibilityListeners,
    flushNextTimer,
    getNow: () => nowMs,
    advanceNow: ms => { nowMs += ms; },
  };
}

test('AC1: waitForAssetIndexJob 超过 120 秒模拟时钟仍持续轮询，状态栏不被 setStatus("") 覆盖且兼容 organize.js 富化文案，终态 succeeded 自动刷新', async () => {
  let pollCount = 0;
  const h = buildRuntimeHarness({
    getWorkspaceJob: async id => {
      pollCount += 1;
      if (pollCount === 2) throw new Error('transient network jitter');
      if (pollCount <= 60) {
        return { job: { job_id: id, status: 'running', progress: { phase: 'scanning', scanned: pollCount * 100 } } };
      }
      return { job: { job_id: id, status: 'succeeded', result: { scanned: 7500 } } };
    },
  });

  const waitPromise = h.env.waitForAssetIndexJob('job_index_790', '映射盘素材');
  for (let i = 0; i < 6; i += 1) await Promise.resolve();

  // 第 1 次轮询后：常驻进度文案生效，普通空串/准备就绪不能覆盖
  assert.equal(h.statusEl.textContent, '后台索引中：已扫描 100 项');
  h.env.setStatus('');
  assert.equal(h.statusEl.textContent, '后台索引中：已扫描 100 项');
  h.env.setStatus('准备就绪');
  assert.equal(h.statusEl.textContent, '后台索引中：已扫描 100 项');

  // 兼容 organize.js 的「已入库，补齐中」文案且同样受保护不被空串抹除
  h.env.setStatus('“映射盘素材”已入库，补齐中 12/50');
  assert.equal(h.statusEl.textContent, '“映射盘素材”已入库，补齐中 12/50');
  h.env.setStatus('');
  assert.equal(h.statusEl.textContent, '“映射盘素材”已入库，补齐中 12/50');

  // 推进模拟时钟超过 120,000ms（含网络抖动与后台降频）仍持续轮询直到第 61 次 succeeded
  let steps = 0;
  while (h.timers.size && steps < 100) {
    if (steps === 10) h.doc.hidden = true;
    if (steps === 12) h.doc.hidden = false;
    await h.flushNextTimer();
    steps += 1;
  }
  const finished = await waitPromise;
  assert.equal(finished.status, 'succeeded');
  assert.ok(h.getNow() > 120000, `模拟时钟应超过 120s，实际=${h.getNow()}ms`);
  assert.equal(h.calls.getRegistryFacets > 0, true);
  assert.equal(h.calls.notifyShellTreeSnapshot > 0, true);
  assert.match(h.statusEl.textContent, /索引完成，已扫描 7500 项/);
  assert.equal(h.env.getState().activeIndexJobState, null);
});

test('AC1/异步慢与取消: pollRegistryAutomaticIndex single-flight 防 300ms/2000ms 并发重叠，succeeded 终态自动刷新，pagehide 零定时器泄漏', async () => {
  let statusCalls = 0;
  let releaseSlow;
  const h = buildRuntimeHarness({
    getRegistryStatusInFlight: () => {
      statusCalls += 1;
      if (statusCalls === 1) {
        return new Promise(resolve => {
          releaseSlow = () => resolve({
            ready: true,
            revision: 2,
            overview: {
              roots: [{ id: 'root_nas', count: 100, asset_count: 100 }],
              active_job: { job_id: 'job_index_slow', status: 'running', scanned: 100, updated_at: '2026-12-26T00:00:01Z' },
              last_job: { job_id: 'job_index_slow', status: 'running', scanned: 100, updated_at: '2026-12-26T00:00:01Z' },
            },
          });
        });
      }
      return Promise.resolve({
        ready: true,
        revision: 3,
        overview: {
          roots: [{ id: 'root_nas', count: 2482, asset_count: 2482 }],
          active_job: null,
          last_job: { job_id: 'job_index_slow', status: 'succeeded', scanned: 2482, finished_at: '2026-12-26T00:05:00Z' },
        },
      });
    },
  });

  h.env.startRegistryAutomaticIndexPolling();
  assert.equal(h.timers.size, 1);

  // 触发第一次慢请求，并发再次调用 pollRegistryAutomaticIndex 必须被 single-flight 挡住
  const p1 = h.env.pollRegistryAutomaticIndex();
  const p2 = h.env.pollRegistryAutomaticIndex();
  assert.equal(statusCalls, 1, '慢请求在途时不得并发重入');
  h.advanceNow(2000);
  releaseSlow();
  await Promise.all([p1, p2]);
  assert.equal(h.statusEl.textContent, '后台索引中：已扫描 100 项');

  // 第二次轮询拿到 succeeded 终态：自动刷新分面、顶部芯片、左下角徽标与外层左树
  await h.env.pollRegistryAutomaticIndex();
  assert.equal(h.calls.getRegistryFacets >= 1, true);
  assert.equal(h.calls.notifyShellTreeSnapshot >= 1, true);
  assert.match(h.statsHost.innerHTML, /<1%/, '非零小类 10/2482 必须显示 <1% 而非 0%');
  assert.equal(h.footerStrong.textContent, '2,482');

  // pagehide 清理：零定时器残留、移除 visibilitychange 监听
  h.env.stopRegistryAutomaticIndexPolling();
  assert.equal(h.timers.size, 0);
  assert.equal(h.visibilityListeners.size, 0);
});

test('AC1/持久化恢复: 冷启动检测 interrupted 任务展示重扫引导，点击恢复走 retry CAS 并具防重入锁', async () => {
  let releaseRetry;
  const h = buildRuntimeHarness({
    httpRequest: (url, opts) => {
      h.calls.httpRequests.push({ url, opts });
      return new Promise(resolve => {
        releaseRetry = () => resolve({ job: { job_id: 'job_index_int_1', status: 'queued', version: 4 } });
      });
    },
    getWorkspaceJob: async id => ({ job: { job_id: id, status: 'succeeded', result: { scanned: 42 } } }),
  });

  h.env.setRegistryStatus({
    ready: true,
    revision: 5,
    overview: {
      roots: [{ id: 'root_nas', count: 100 }],
      active_job: null,
      last_job: { job_id: 'job_index_int_1', status: 'interrupted', version: 3, roots: ['root_nas'], updated_at: '2026-12-26T00:00:00Z' },
    },
  });

  h.env.startRegistryAutomaticIndexPolling();
  assert.match(h.interruptedHost.innerHTML, /上次索引已中断，点击重新扫描\/继续/);
  assert.match(h.interruptedHost.innerHTML, /data-registry-index-retry/);

  // 并发两次点击恢复：第二次必须被 indexRetryInFlight 防重入锁拦截
  const r1 = h.env.retryInterruptedIndexJob();
  const r2 = h.env.retryInterruptedIndexJob();
  assert.equal(h.calls.httpRequests.length, 1);
  assert.equal(h.calls.httpRequests[0].url, '/api/asset-registry/workspace-jobs/job_index_int_1/retry');
  assert.deepEqual(JSON.parse(h.calls.httpRequests[0].opts.body), { expected_version: 3 });

  releaseRetry();
  await Promise.all([r1, r2]);
  assert.equal(h.env.getState().indexRetryInFlight, false);
  assert.equal(h.interruptedHost.innerHTML, '');
  h.env.stopRegistryAutomaticIndexPolling();
});

test('AC2/乱序防护: refreshRegistryFacetData 迟到旧代际响应不覆写新分面与芯片，且非零小类占比显示 <1%', async () => {
  let resolveFirst;
  let resolveSecond;
  let callIndex = 0;
  const h = buildRuntimeHarness({
    getRegistryFacets: () => {
      callIndex += 1;
      if (callIndex === 1) {
        return new Promise(resolve => { resolveFirst = resolve; });
      }
      return new Promise(resolve => { resolveSecond = resolve; });
    },
  });

  const pOld = h.env.refreshRegistryFacetData();
  const pNew = h.env.refreshRegistryFacetData();

  // 新响应先到达（10/2482 -> <1%），旧响应后到达（999/999）不得覆写
  resolveSecond({
    kinds: [{ name: 'image', count: 2472 }, { name: 'audio', count: 10 }],
    categories: [{ name: 'image', count: 2472 }, { name: 'audio', count: 10 }],
    tags: [],
    collections: [],
    roots: [{ id: 'root_nas', count: 2482 }],
  });
  await pNew;
  assert.match(h.statsHost.innerHTML, /2,482/);
  assert.match(h.statsHost.innerHTML, /<1%/);

  resolveFirst({
    kinds: [{ name: 'image', count: 5 }],
    categories: [{ name: 'image', count: 5 }],
    tags: [],
    collections: [],
    roots: [{ id: 'root_nas', count: 5 }],
  });
  await pOld;
  assert.equal(h.env.getState().registryFacets.roots[0].count, 2482);
  assert.equal(h.footerStrong.textContent, '2,482');
});

test('AC2/外层左树父根计数同步: 父根 0 而展开子节点合计 4,500 时消除倒挂，并支持展开态就地更新计数不丢选中态', () => {
  const sumSrc = sliceBetween(
    CONTROLLER,
    '  function sumDirectChildCounts(children) {',
    '\n  // 应用内嵌页推送的树快照',
  );
  const patchSrc = sliceBetween(
    CONTROLLER,
    '  function patchSidebarCounts(rows) {',
    '\n  function sumDirectChildCounts(children) {',
  );

  // 验证 sumDirectChildCounts + 倒挂修正逻辑
  const sumDirectChildCounts = new Function(`${sumSrc}\nreturn sumDirectChildCounts;`)();
  const children = [
    { key: 'mine:root:nas::dirA', count: 1500, children: [] },
    { key: 'mine:root:nas::dirB', count: 3000, children: [] },
  ];
  assert.equal(sumDirectChildCounts(children), 4500);

  // 验证 patchSidebarCounts 在父根已展开且含子节点时原地更新父根与子节点计数文本
  const domNodes = new Map([
    ['mine:root:nas', { countEl: { textContent: '0' } }],
    ['mine:root:nas::dirA', { countEl: { textContent: '1,200' } }],
    ['mine:root:nas::dirB', { countEl: { textContent: '2,800' } }],
  ]);
  const categories = {
    querySelector(sel) {
      const m = sel.match(/data-asset-tree-entry="([^"]+)"/);
      if (!m) return null;
      const entry = domNodes.get(m[1]);
      if (!entry) return null;
      return {
        querySelector(sub) {
          if (sub === '.asset-shell-nav-count') return entry.countEl;
          return null;
        },
      };
    },
  };
  const patchSidebarCounts = new Function('categories', 'CSS', `${patchSrc}\nreturn patchSidebarCounts;`)(
    categories,
    { escape: v => v },
  );
  const patched = patchSidebarCounts([
    {
      key: 'mine:root:nas',
      count: 4500,
      children,
    },
  ]);
  assert.equal(patched, true);
  assert.equal(domNodes.get('mine:root:nas').countEl.textContent, '4,500');
  assert.equal(domNodes.get('mine:root:nas::dirA').countEl.textContent, '1,500');
  assert.equal(domNodes.get('mine:root:nas::dirB').countEl.textContent, '3,000');
});
