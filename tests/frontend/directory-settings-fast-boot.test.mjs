import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import test, { after } from "node:test";
import { fileURLToPath } from "node:url";
import { openAssetModuleHost } from "./asset-view-harness.mjs";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const SETTINGS_PATH = path.resolve(__dirname, "../../web/js/modules/asset-manager/settings.js");

const liveHosts = [];
let harnessSeq = 0;

after(() => {
  for (const h of liveHosts.splice(0)) {
    try { h.dispose(); } catch (_) {}
  }
});

function jsonBody(body) {
  return { status: 200, ok: true, json: async () => body };
}

async function createFastBootHarness({
  probeDelay = false,
  facetsDelay = false,
  workspacesDelay = false,
  statusDelay = false,
} = {}) {
  const state = {
    storageSettingsState: { open: false, dirs: {} },
    directorySettingsReady: false,
    directorySettingsError: "",
    registryStatus: null,
    currentStatusText: "",
    registryFacets: { kinds: [], categories: [], tags: [], collections: [], roots: [] },
    gwCalls: [],
    appliedRoots: [],
    requestedUrls: [],
  };
  const harnessKey = `__qin642FastBoot_${++harnessSeq}`;
  const sink = { appliedRoots: [] };
  globalThis[harnessKey] = sink;
  state.appliedRoots = sink.appliedRoots;

  let resolveSlowProbe;
  let resolveSlowFacets;
  let resolveSlowWorkspaces;
  let resolveSlowStatus;

  const fetchImpl = async (url) => {
    const target = String(url).replace(/^https?:\/\/[^/]+/, "");
    if (target === "/api/storage-settings/roots?probe=0") {
      state.requestedUrls.push(target);
      return jsonBody({
        revision: 1,
        roots: [{ id: "r1", path: "Z:\\Media", availability: "probing" }],
      });
    }
    if (target === "/api/storage-settings/roots") {
      state.requestedUrls.push(target);
      if (probeDelay) {
        const slow = await new Promise((r) => { resolveSlowProbe = r; });
        return jsonBody(slow);
      }
      return jsonBody({
        revision: 1,
        roots: [{ id: "r1", path: "Z:\\Media", availability: "available" }],
      });
    }
    if (target.startsWith("/api/workspaces")) {
      if (workspacesDelay) return jsonBody(await new Promise((r) => { resolveSlowWorkspaces = r; }));
      return jsonBody({ active_workspace_id: "ws_1" });
    }
    if (target.startsWith("/api/asset-registry/status")) {
      if (statusDelay) return jsonBody(await new Promise((r) => { resolveSlowStatus = r; }));
      return jsonBody({ ready: true });
    }
    if (target.startsWith("/api/asset-registry/facets")) {
      if (facetsDelay) return jsonBody(await new Promise((r) => { resolveSlowFacets = r; }));
      return jsonBody({ roots: [{ id: "r1" }] });
    }
    if (target.startsWith("/api/asset-thumbnails/settings")) {
      return jsonBody({ mode: "default" });
    }
    if (target === "/api/storage-settings") {
      return jsonBody({ dirs: { local: "/local" }, revision: 1 });
    }
    if (target.includes("/asset-auth/")) {
      return jsonBody({ principal: { role: "admin", local_mode: true } });
    }
    return jsonBody({});
  };

  const settingsLoader = `() => {
    const sink = globalThis[${JSON.stringify(harnessKey)}];
    GW_DEFERRED['settings'] = {
      applyStorageSettingsData: () => {},
      applyAllowedRootSettingsData: (data) => { sink.appliedRoots.push(data); },
      applyThumbnailSettingsSnapshot: () => {},
      applyWorkspaceSnapshot: () => {},
      renderGlobalDirectorySettings: () => {},
    };
    return Promise.resolve();
  }`;

  const host = await openAssetModuleHost({
    embedded: false,
    tab: null,
    fetchImpl,
    loaderPatches: { settings: settingsLoader },
  });
  liveHosts.push(host);
  if (!host.main.deferredDomainsGateOpen()) host.main.openDeferredDomainGate();

  const dirMod = await host.importRel("registry-directory-settings.js");
  const helperMod = await host.importRel("registry-helpers.js");
  const stateMod = await host.importRel("registry-state-structure.js");
  state.storageSettingsState = stateMod.storageSettingsState;

  const drainMicrotasks = async () => {
    for (let i = 0; i < 40; i += 1) await Promise.resolve();
  };
  const runtime = {
    loadGlobalDirectorySettings: async () => {
      await dirMod.loadGlobalDirectorySettings();
      await drainMicrotasks();
    },
    loadPermissionsAllowedRootsSettings: async () => {
      await dirMod.loadPermissionsAllowedRootsSettings();
      await drainMicrotasks();
    },
    cancelGlobalDirectorySettingsLoad: () => helperMod.cancelGlobalDirectorySettingsLoad(),
    getState: () => ({
      directorySettingsReady: stateMod.directorySettingsReady,
      directorySettingsError: stateMod.directorySettingsError,
    }),
  };

  return {
    state,
    runtime,
    loaderExports: dirMod,
    resolveSlowProbe: (v) => resolveSlowProbe?.(v),
    resolveSlowFacets: (v) => resolveSlowFacets?.(v),
    resolveSlowWorkspaces: (v) => resolveSlowWorkspaces?.(v),
    resolveSlowStatus: (v) => resolveSlowStatus?.(v),
  };
}

test("QIN-642: 目录设置首屏不被慢盘 probe=1、facets、workspaces 与 status 阻塞", async () => {
  const harness = await createFastBootHarness({
    probeDelay: true,
    facetsDelay: true,
    workspacesDelay: true,
    statusDelay: true,
  });

  assert.equal(typeof harness.loaderExports.loadGlobalDirectorySettings, "function", "loadGlobalDirectorySettings 应为真实 ESM 导出函数");
  await harness.runtime.loadGlobalDirectorySettings();
  assert.equal(harness.runtime.getState().directorySettingsReady, true, "首屏核心路径完成即应可交互");
  assert.ok(
    harness.state.requestedUrls.includes("/api/storage-settings/roots?probe=0"),
    "首屏应请求快速快照 probe=0",
  );
  assert.equal(harness.state.appliedRoots.length, 1);
  assert.equal(harness.state.appliedRoots[0].roots[0].availability, "probing");

  // 慢盘探活在后台完成后就地刷新允许根状态
  harness.resolveSlowProbe({
    revision: 1,
    roots: [{ id: "r1", path: "Z:\\Media", availability: "available" }],
  });
  await new Promise((r) => setImmediate(r));
  assert.equal(harness.state.appliedRoots.length, 2);
  assert.equal(harness.state.appliedRoots[1].roots[0].availability, "available");

  harness.resolveSlowFacets({ roots: [{ id: "r1" }] });
  harness.resolveSlowWorkspaces({ active_workspace_id: "ws_1" });
  harness.resolveSlowStatus({ ready: true });
});

test("QIN-642: 取消/重读后旧代际慢盘探活返回不得覆盖当前状态", async () => {
  const harness = await createFastBootHarness({ probeDelay: true });
  await harness.runtime.loadGlobalDirectorySettings();
  assert.equal(harness.state.appliedRoots.length, 1);

  harness.runtime.cancelGlobalDirectorySettingsLoad();
  harness.resolveSlowProbe({
    revision: 99,
    roots: [{ id: "r1", path: "Z:\\Stale", availability: "offline" }],
  });
  await new Promise((r) => setImmediate(r));
  assert.equal(harness.state.appliedRoots.length, 1, "已取消代际的迟到探活应被丢弃");
});

test("QIN-642: loadPermissionsAllowedRootsSettings 同样首屏走 probe=0 且后台异步探活", async () => {
  const harness = await createFastBootHarness({ probeDelay: true });
  assert.equal(typeof harness.loaderExports.loadPermissionsAllowedRootsSettings, "function", "loadPermissionsAllowedRootsSettings 应为真实 ESM 导出函数");
  await harness.runtime.loadPermissionsAllowedRootsSettings();
  assert.equal(harness.runtime.getState().directorySettingsReady, true);
  assert.ok(harness.state.requestedUrls.includes("/api/storage-settings/roots?probe=0"));
  assert.equal(harness.state.appliedRoots[0].roots[0].availability, "probing");

  harness.resolveSlowProbe({
    revision: 1,
    roots: [{ id: "r1", path: "Z:\\Media", availability: "available" }],
  });
  await new Promise((r) => setImmediate(r));
  assert.equal(harness.state.appliedRoots.length, 2);
  assert.equal(harness.state.appliedRoots[1].roots[0].availability, "available");
});

test("QIN-642: settings.js 正确渲染 probing 为「探活中」而非离线", () => {
  const settingsDir = path.dirname(SETTINGS_PATH);
  const settingsSource = fs
    .readdirSync(settingsDir)
    .filter((name) => name === "settings.js" || /^settings-.*\.js$/.test(name))
    .sort()
    .map((name) => fs.readFileSync(path.join(settingsDir, name), "utf8"))
    .join("\n");
  assert.match(settingsSource, /root\.availability === 'probing' \? '探活中'/);
  assert.match(settingsSource, /data-directory-retry/);
});
