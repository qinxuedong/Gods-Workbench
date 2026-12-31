import { findJsBlockEnd } from './asset-view-harness.mjs';
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import path from "node:path";
import test, {after} from "node:test";
import {openAssetModuleHost} from "./asset-view-harness.mjs";

const repoRoot = process.cwd();
const managerSource = [
    'web/js/modules/asset-manager/detail-drawer.js',
    'web/js/modules/asset-manager/domain-gate.js',
    'web/js/modules/asset-manager/image-codec-fallback.js',
    'web/js/modules/asset-manager/registry-constants.js',
    'web/js/modules/asset-manager/registry-directory-settings.js',
    'web/js/modules/asset-manager/registry-events-board.js',
    'web/js/modules/asset-manager/registry-events-click.js',
    'web/js/modules/asset-manager/registry-events-folder.js',
    'web/js/modules/asset-manager/registry-events-group.js',
    'web/js/modules/asset-manager/registry-events-preview.js',
    'web/js/modules/asset-manager/registry-events-query.js',
    'web/js/modules/asset-manager/registry-events-selection.js',
    'web/js/modules/asset-manager/registry-events-source.js',
    'web/js/modules/asset-manager/registry-events-structure.js',
    'web/js/modules/asset-manager/registry-events-tag.js',
    'web/js/modules/asset-manager/registry-events-tree.js',
    'web/js/modules/asset-manager/registry-events.js',
    'web/js/modules/asset-manager/registry-filters-board.js',
    'web/js/modules/asset-manager/registry-filters-detail.js',
    'web/js/modules/asset-manager/registry-filters-facet.js',
    'web/js/modules/asset-manager/registry-filters-filter.js',
    'web/js/modules/asset-manager/registry-filters-folder.js',
    'web/js/modules/asset-manager/registry-filters-font.js',
    'web/js/modules/asset-manager/registry-filters-group.js',
    'web/js/modules/asset-manager/registry-filters-list.js',
    'web/js/modules/asset-manager/registry-filters-preview.js',
    'web/js/modules/asset-manager/registry-filters-query.js',
    'web/js/modules/asset-manager/registry-filters-rack.js',
    'web/js/modules/asset-manager/registry-filters-source.js',
    'web/js/modules/asset-manager/registry-filters-structure.js',
    'web/js/modules/asset-manager/registry-filters-tree.js',
    'web/js/modules/asset-manager/registry-filters-version.js',
    'web/js/modules/asset-manager/registry-filters-virtual.js',
    'web/js/modules/asset-manager/registry-filters.js',
    'web/js/modules/asset-manager/registry-grid-board.js',
    'web/js/modules/asset-manager/registry-grid-folder.js',
    'web/js/modules/asset-manager/registry-grid-group.js',
    'web/js/modules/asset-manager/registry-grid-query.js',
    'web/js/modules/asset-manager/registry-grid-source.js',
    'web/js/modules/asset-manager/registry-grid-structure.js',
    'web/js/modules/asset-manager/registry-grid-tree.js',
    'web/js/modules/asset-manager/registry-grid.js',
    'web/js/modules/asset-manager/registry-helpers.js',
    'web/js/modules/asset-manager/registry-index-jobs.js',
    'web/js/modules/asset-manager/registry-remote-actions.js',
    'web/js/modules/asset-manager/registry-render.js',
    'web/js/modules/asset-manager/registry-selection-board.js',
    'web/js/modules/asset-manager/registry-selection-group.js',
    'web/js/modules/asset-manager/registry-selection.js',
    'web/js/modules/asset-manager/registry-session.js',
    'web/js/modules/asset-manager/registry-state-group.js',
    'web/js/modules/asset-manager/registry-state-structure.js',
    'web/js/modules/asset-manager/registry-state.js',
    'web/js/modules/asset-manager/registry-structure-menu.js',
    'web/js/modules/asset-manager/registry-tree-board.js',
    'web/js/modules/asset-manager/registry-tree-folder.js',
    'web/js/modules/asset-manager/registry-tree-group.js',
    'web/js/modules/asset-manager/registry-tree-query.js',
    'web/js/modules/asset-manager/registry-tree-rack.js',
    'web/js/modules/asset-manager/registry-tree-structure.js',
    'web/js/modules/asset-manager/registry-tree-tree.js',
    'web/js/modules/asset-manager/registry-tree.js',
].map((p) => readFileSync(path.join(repoRoot, p), "utf8",)).join('\n');
const settingsSource = [
  "web/js/modules/asset-manager/settings.js",
  "web/js/modules/asset-manager/settings-state.js",
  "web/js/modules/asset-manager/settings-data-location.js",
  "web/js/modules/asset-manager/settings-directory-browser.js",
  "web/js/modules/asset-manager/settings-index-jobs.js",
  "web/js/modules/asset-manager/settings-index-jobs-render.js",
  "web/js/modules/asset-manager/settings-preferences.js",
  "web/js/modules/asset-manager/settings-roots.js",
  "web/js/modules/asset-manager/settings-roots-actions.js",
  "web/js/modules/asset-manager/settings-roots-render.js",
  "web/js/modules/asset-manager/settings-storage.js",
  "web/js/modules/asset-manager/settings-templates.js",
  "web/js/modules/asset-manager/settings-thumbnails.js",
  "web/js/modules/asset-manager/settings-thumbnails-render.js",
  'web/js/modules/asset-manager/registry-directory-settings.js',
].map((rel) => readFileSync(path.join(repoRoot, rel), "utf8")).join("\n");

function sliceBetween(source, startMarker, endMarker) {
  const start = source.indexOf(startMarker);
  const blockEnd = /(?:function\s+[A-Za-z_$][\w$]*\s*\(|\bif\s*\()/.test(startMarker) ? findJsBlockEnd(source, start) : -1;
  const end = blockEnd > start ? blockEnd : source.indexOf(endMarker, start + startMarker.length);
  assert.ok(start >= 0 && end > start, `missing slice: ${startMarker} .. ${endMarker}`);
  return source.slice(start, end);
}

const nativeSetTimeoutForDir = globalThis.setTimeout;
const nativeClearTimeoutForDir = globalThis.clearTimeout;
let dirLoadHostPromise = null;
const dirFetchHook = { fetchImpl: null };
function getDirLoadHost() {
  if (!dirLoadHostPromise) {
    dirLoadHostPromise = openAssetModuleHost({
      fetchImpl: (url, init) => dirFetchHook.fetchImpl(url, init),
    });
  }
  return dirLoadHostPromise;
}
after(async () => { if (dirLoadHostPromise) (await dirLoadHostPromise).dispose(); });

async function createDirectoryLoaderHarness({
  principalDelay = 0,
  principalError = null,
  storageImpl = async () => ({ dirs: { local: "/data/local", upload: "/data/upload", generated: "/data/gen" }, revision: 1 }),
  rootsImpl = async () => ({ roots: [], revision: 1 }),
  tauriMode = false,
  tauriUploadCallImpl = async () => {},
  useFakeTimers = false,
} = {}) {
  const h = await getDirLoadHost();
  await h.setState('registryPrincipal', { role: 'admin', local_mode: true }).catch(() => {});
  await h.setState('directorySettingsReady', false);
  await h.setState('directorySettingsError', '');
  const timers = [];
  const clearedTimers = new Set();
  let nextTimerId = 1;
  const fakeSetTimeout = useFakeTimers
    ? (fn, ms) => {
        const id = nextTimerId++;
        timers.push({ id, fn, ms });
        return id;
      }
    : nativeSetTimeoutForDir;
  const fakeClearTimeout = useFakeTimers
    ? (id) => {
        clearedTimers.add(id);
      }
    : nativeClearTimeoutForDir;
  h.patchGlobal('setTimeout', fakeSetTimeout);
  h.patchGlobal('clearTimeout', fakeClearTimeout);
  if (tauriMode) {
    h.patchGlobal('__TAURI__', { core: { invoke: (command, args) => tauriUploadCallImpl(command, args) } });
  } else {
    h.patchGlobal('__TAURI__', undefined);
  }

  dirFetchHook.fetchImpl = async (url, init) => {
    const u = String(url);
    const jsonResp = (data) => ({ ok: true, status: 200, headers: { get: () => 'application/json' }, json: async () => data, text: async () => JSON.stringify(data) });
    if (u.includes('/api/asset-auth/status')) {
      return jsonResp({ principal: { role: 'admin', local_mode: true } });
    }
    if (u.includes('/api/storage-settings/roots')) {
      const data = await rootsImpl(init);
      return jsonResp(data);
    }
    if (u.endsWith('/api/storage-settings') || u.includes('/api/storage-settings?')) {
      const data = await storageImpl(init);
      return jsonResp(data);
    }
    if (u.includes('/api/asset-thumbnails/settings')) {
      return jsonResp({ enabled: true, revision: 1 });
    }
    if (u.includes('/api/asset-registry/status')) {
      return jsonResp({ overview: { roots: [] } });
    }
    if (u.includes('/api/asset-registry/facets')) {
      return jsonResp({ kinds: [], categories: [], tags: [], collections: [], roots: [] });
    }
    if (u.includes('/api/workspaces')) {
      return jsonResp({ workspaces: [], items: [] });
    }
    return jsonResp({});
  };

  const nsStruct = await h.importRel('registry-state-structure.js');
  const rsMod = await h.importRel('registry-constants.js');
  const queueArr = rsMod.deferredDomainQueue || [];
  const loadFn = await h.get('loadGlobalDirectorySettings');
  const cancelFn = await h.get('cancelGlobalDirectorySettingsLoad');
  const state = {
    get storageSettingsState() { return nsStruct.storageSettingsState; },
    get directorySettingsError() { return nsStruct.directorySettingsError; },
    get directorySettingsReady() { return nsStruct.directorySettingsReady; },
    get currentStatusText() { return nsStruct.currentStatusText; },
    get registryFacets() { return nsStruct.registryFacets; },
    get registryStatus() { return nsStruct.registryStatus; },
    get gwCalls() { return queueArr.filter(j => j.kind === 'call').map(j => [j.domain, j.fn]); },
  };
  return {
    runtime: {
      loadGlobalDirectorySettings: (...args) => loadFn(...args),
      cancelGlobalDirectorySettingsLoad: (...args) => cancelFn(...args),
      getState: () => ({
        directorySettingsReady: nsStruct.directorySettingsReady,
        directorySettingsError: nsStruct.directorySettingsError,
        currentStatusText: nsStruct.currentStatusText,
        registryFacets: nsStruct.registryFacets,
      }),
    },
    state,
    flushTimersMinMs(minMs) {
      for (const t of timers.slice()) {
        if (!clearedTimers.has(t.id) && t.ms <= minMs) {
          clearedTimers.add(t.id);
          t.fn();
        }
      }
    },
  };
}

function createDataLocationHarness({ fetchImpl, useFakeTimers = false } = {}) {
  const dataLocationSource = sliceBetween(
    settingsSource,
    "export const DATA_LOCATION_LOAD_TIMEOUT_MS = 8000;",
    "function selectedDataLocationCategories()",
  ).replace(/^export /gm, "").replace(/^import .*$/gm, "").replace(/^export \{.*$/gm, "");
  const clickSource = sliceBetween(
    settingsSource,
    "function handleDataLocationClick(event)",
    "function ensureDataLocationBindings(host)",
  );
  const timers = [];
  const clearedTimers = new Set();
  let nextTimerId = 1;
  const fakeSetTimeout = useFakeTimers
    ? (fn, ms) => {
        const id = nextTimerId++;
        timers.push({ id, fn, ms });
        return id;
      }
    : setTimeout;
  const fakeClearTimeout = useFakeTimers
    ? (id) => {
        clearedTimers.add(id);
      }
    : clearTimeout;

  const domCards = [];
  const cardEl = { outerHTML: "" };
  const rootEl = {
    querySelector(selector) {
      if (selector === "[data-board-data-location]") return cardEl;
      return null;
    },
  };
  const fakeDocument = {
    getElementById(id) {
      if (id === "assetManagerRoot") return rootEl;
      return null;
    },
  };

  const factory = new Function(
    "document",
    "fetch",
    "apiClient",
    "apiJsonResponse",
    "escapeHtml",
    "escapeAttr",
    "refreshIcons",
    "setTimeout",
    "clearTimeout",
    `${dataLocationSource}\n${clickSource}\nreturn {
      dataLocationState,
      renderDataLocationCard,
      refreshDataLocationDom,
      loadDataLocationData,
      handleDataLocationClick,
    };`,
  );

  const runtime = factory(
    fakeDocument,
    fetchImpl,
    { fetch: fetchImpl },
    async (req) => await req,
    (v) => String(v ?? ""),
    (v) => String(v ?? ""),
    () => {},
    fakeSetTimeout,
    fakeClearTimeout,
  );

  return {
    runtime,
    cardEl,
    domCards,
    flushTimersMinMs(minMs) {
      for (const t of timers.slice()) {
        if (!clearedTimers.has(t.id) && t.ms <= minMs) {
          clearedTimers.add(t.id);
          t.fn();
        }
      }
    },
  };
}

test("QIN-636: 目录设置正常与空态可在 3s 内渲染并在完成后标为 ready", async () => {
  const { runtime, state } = await createDirectoryLoaderHarness();
  const pending = runtime.loadGlobalDirectorySettings();
  assert.equal(runtime.getState().directorySettingsReady, false);
  assert.equal(runtime.getState().directorySettingsError, "");
  assert.ok(
    state.gwCalls.some((c) => c[0] === "settings" && c[1] === "renderGlobalDirectorySettings"),
    "进入读取时立即触发 loading 渲染",
  );
  await pending;
  assert.equal(runtime.getState().directorySettingsReady, true);
  assert.equal(runtime.getState().directorySettingsError, "");
  assert.equal(runtime.getState().currentStatusText, "目录已同步");
});

test("QIN-636: 8s 超时中止请求并展示重试，9s/20s 迟到返回不覆盖", async () => {
  let resolveSlowStorage;
  let aborted = false;
  const harness = await createDirectoryLoaderHarness({
    useFakeTimers: true,
    storageImpl: () => new Promise((resolve) => {
      resolveSlowStorage = resolve;
    }),
    rootsImpl: (init) =>
      new Promise(() => {
        init?.signal?.addEventListener?.("abort", () => {
          aborted = true;
        });
      }),
  });

  const promise = harness.runtime.loadGlobalDirectorySettings();
  await new Promise((r) => setImmediate(r));
  harness.flushTimersMinMs(8000);
  await promise;

  assert.equal(aborted, true, "超时后应中止在途请求");
  assert.equal(harness.runtime.getState().directorySettingsReady, false);
  assert.match(harness.runtime.getState().directorySettingsError, /超时/);

  // 模拟 9s / 20s 后迟到返回，不得将失败态改写为 ready
  resolveSlowStorage?.({ dirs: { local: "/late" }, revision: 1 });
  await Promise.resolve();
  assert.equal(harness.runtime.getState().directorySettingsReady, false);
  assert.match(harness.runtime.getState().directorySettingsError, /超时/);
});

test("QIN-636: Tauri 客户端模式读取上传源目录挂起时在 3s 降级，不阻塞目录设置就绪", async () => {
  const harness = await createDirectoryLoaderHarness({
    useFakeTimers: true,
    tauriMode: true,
    tauriUploadCallImpl: () => new Promise(() => {}),
  });

  const promise = harness.runtime.loadGlobalDirectorySettings();
  await new Promise((r) => setImmediate(r));
  harness.flushTimersMinMs(3000);
  await promise;

  assert.equal(harness.runtime.getState().directorySettingsReady, true);
  assert.equal(harness.runtime.getState().directorySettingsError, "");
});

test("QIN-636: 重试与乱序防覆盖——旧代际失败不得覆盖新代际成功，取消后旧请求不写回", async () => {
  let rejectFirst;
  let attempt = 0;
  const harness = await createDirectoryLoaderHarness({
    storageImpl: () => {
      attempt += 1;
      if (attempt === 1) {
        return new Promise((_, reject) => {
          rejectFirst = reject;
        });
      }
      return Promise.resolve({ dirs: { local: "/ok" }, revision: 2 });
    },
  });

  const first = harness.runtime.loadGlobalDirectorySettings();
  await new Promise((r) => setImmediate(r));
  const second = harness.runtime.loadGlobalDirectorySettings();
  await second;
  assert.equal(harness.runtime.getState().directorySettingsReady, true);

  rejectFirst(new Error("第一代请求迟到失败"));
  await first;
  assert.equal(harness.runtime.getState().directorySettingsReady, true);
  assert.equal(harness.runtime.getState().directorySettingsError, "");

  // 取消正在进行的第 3 代请求
  attempt = 0;
  const third = harness.runtime.loadGlobalDirectorySettings();
  await new Promise((r) => setImmediate(r));
  harness.runtime.cancelGlobalDirectorySettingsLoad();
  rejectFirst(new Error("取消后的失败"));
  await third;
  assert.equal(harness.runtime.getState().directorySettingsError, "");
});

test("QIN-636: 数据位置子卡片兼容 #assetManagerRoot、8s 超时离开 loading 且可点击重试恢复", async () => {
  let callCount = 0;
  let aborted = false;
  const harness = createDataLocationHarness({
    useFakeTimers: true,
    fetchImpl: (_url, init) => {
      callCount += 1;
      if (callCount === 1) {
        return new Promise(() => {
          init?.signal?.addEventListener?.("abort", () => {
            aborted = true;
          });
        });
      }
      return Promise.resolve({
        bootstrap_root: "/app",
        data_location: "/data",
        pointer: { revision: 1, present: false },
        disk: { free_bytes: 1024, total_bytes: 2048 },
        categories: [],
        active_jobs: 0,
      });
    },
  });

  const first = harness.runtime.loadDataLocationData();
  assert.equal(harness.runtime.dataLocationState.loading, true);
  assert.match(harness.cardEl.outerHTML, /正在读取数据位置…/);

  harness.flushTimersMinMs(8000);
  await first;

  assert.equal(aborted, true);
  assert.equal(harness.runtime.dataLocationState.loading, false);
  assert.equal(harness.runtime.dataLocationState.ready, false);
  assert.match(harness.cardEl.outerHTML, /超时/);
  assert.match(harness.cardEl.outerHTML, /data-data-location-retry/);

  // 点击重试按钮触发 force: true 恢复
  harness.runtime.handleDataLocationClick({
    target: {
      closest: (sel) => (sel === "[data-data-location-refresh]" ? {} : null),
    },
  });
  await new Promise((r) => setTimeout(r, 0));
  await new Promise((r) => setTimeout(r, 0));
  assert.equal(harness.runtime.dataLocationState.ready, true);
  assert.equal(harness.runtime.dataLocationState.error, "");
  assert.match(harness.cardEl.outerHTML, /\/data/);
});

test("QIN-636: 主目录设置渲染在失败/超时态输出显式重试按钮且不搬回 625 AC4 根操作", () => {
  assert.match(settingsSource, /data-directory-reload data-directory-retry/);
  assert.match(settingsSource, /data-data-location-refresh data-data-location-retry/);
  assert.doesNotMatch(
    sliceBetween(settingsSource, "if(permissionsSettingsPage){", "refreshIcons();"),
    /移出资源库|清除索引/,
  );
});
