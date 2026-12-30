import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import vm from "node:vm";

const homeControllerSource = readFileSync("web/js/controllers/home-controller.js", "utf8");
const settingsControllerSource = readFileSync("web/js/controllers/settings-controller.js", "utf8");

function makeElement(id) {
  const listeners = new Map();
  let html = "";
  const el = {
    id,
    disabled: false,
    textContent: "",
    className: "",
    dataset: {},
    style: {},
    isConnected: true,
    set innerHTML(val) {
      html = String(val);
    },
    get innerHTML() {
      return html;
    },
    addEventListener(type, fn) {
      const list = listeners.get(type) || [];
      list.push(fn);
      listeners.set(type, list);
    },
    async click() {
      const list = listeners.get("click") || [];
      for (const fn of list) {
        await fn({ currentTarget: el, target: el, preventDefault() {} });
      }
    },
  };
  return el;
}

function createHarness(kind) {
  const ids =
    kind === "home"
      ? ["systemInfo", "gwCheckUpdateBtn", "gwInstallUpdateBtn", "gwUpdateStatus", "gwUpdateNotes"]
      : ["systemInfo", "checkUpdate", "installUpdate", "updateStatus", "updateNotes"];
  const elements = new Map(ids.map((id) => [id, makeElement(id)]));
  const alerts = [];
  const doc = {
    body: makeElement("body"),
    documentElement: makeElement("html"),
    getElementById(id) {
      return elements.get(id) || null;
    },
    querySelector(sel) {
      if (typeof sel === "string" && sel.startsWith("#")) {
        return elements.get(sel.slice(1)) || null;
      }
      return null;
    },
    querySelectorAll() {
      return [];
    },
    addEventListener() {},
    createElement(tag) {
      return makeElement(tag);
    },
  };

  const win = {
    document: doc,
    location: { href: "http://127.0.0.1:2077/static/pages/settings.html", search: "", pathname: "/static/pages/settings.html" },
    history: { replaceState() {} },
    localStorage: { getItem: () => null, setItem() {}, removeItem() {} },
    addEventListener() {},
    alert(msg) {
      alerts.push(msg);
    },
  };
  win.parent = win;

  const fetchMock = async (url) => {
    if (String(url).includes("/api/app-info")) {
      return { ok: true, status: 200, json: async () => ({ version: "0.2.0" }), text: async () => "{}" };
    }
    if (String(url).includes("/api/asset-registry/status")) {
      return { ok: true, status: 200, json: async () => ({ backend: "sqlite", ready: true }), text: async () => "{}" };
    }
    return { ok: true, status: 200, json: async () => ({ sources: [] }), text: async () => "{}" };
  };

  const ctx = {
    window: win,
    document: doc,
    console,
    Promise,
    URL,
    URLSearchParams,
    setTimeout,
    clearTimeout,
    localStorage: win.localStorage,
    location: win.location,
    history: win.history,
    alert: win.alert,
    fetch: fetchMock,
    Workspace: {
      api: async (url) => {
        if (String(url).includes("/api/app-info")) return { version: "0.2.0" };
        if (String(url).includes("/api/asset-registry/status")) return { backend: "sqlite", ready: true };
        return {};
      },
      escapeHtml: (v) => String(v ?? ""),
      navigate() {},
    },
  };

  return {
    win,
    ctx,
    alerts,
    systemInfo: elements.get("systemInfo"),
    checkBtn: elements.get(kind === "home" ? "gwCheckUpdateBtn" : "checkUpdate"),
    installBtn: elements.get(kind === "home" ? "gwInstallUpdateBtn" : "installUpdate"),
    statusEl: elements.get(kind === "home" ? "gwUpdateStatus" : "updateStatus"),
    notesEl: elements.get(kind === "home" ? "gwUpdateNotes" : "updateNotes"),
  };
}

function extractSystemInfoBlock(source, kind) {
  if (kind === "home") {
    const start = source.indexOf("    // 读取系统状态与系统信息");
    const end = source.indexOf("    // 读取本地提示词来源快照", start);
    assert.ok(start > 0 && end > start, "必须能定位 home-controller.js 的系统信息与检查更新块");
    return `
      const esc = (v) => String(v ?? "");
      const classifyFetchFailure = async () => ({ kind: 'service_unavailable', message: 'unavailable' });
      const degradationMessage = () => 'unavailable';
      ${source.slice(start, end)}
    `;
  }
  const start = source.indexOf("  Promise.all([\n    api('/api/app-info')");
  const altStart = start > 0 ? start : source.indexOf("  Promise.all([\r\n    api('/api/app-info')");
  const end = source.indexOf("  init();", altStart);
  assert.ok(altStart > 0 && end > altStart, "必须能定位 settings.js 的系统信息与检查更新块");
  return `
    const { api, escapeHtml: esc } = Workspace;
    const q = (sel) => document.querySelector(sel);
    const degradationText = (_e, fb) => fb;
    ${source.slice(altStart, end)}
  `;
}

async function flush() {
  for (let i = 0; i < 6; i += 1) {
    await new Promise((resolve) => setTimeout(resolve, 0));
  }
}

for (const kind of ["home", "settings"]) {
  const source = kind === "home" ? homeControllerSource : settingsControllerSource;
  const label = kind === "home" ? "home-controller.js" : "settings.js";

  test(`QIN-809 (${label}): 无 Tauri 宿主时原地降级且不弹 alert，晚挂载/同源 iframe 可动态解析 invoke`, async () => {
    const h = createHarness(kind);
    vm.runInNewContext(extractSystemInfoBlock(source, kind), h.ctx, { filename: label });
    await flush();

    await h.checkBtn.click();
    assert.equal(h.statusEl.textContent, "请在桌面客户端中检查更新");
    assert.equal(h.alerts.length, 0, "不得调用 window.alert");

    // 模拟宿主晚挂载到同源 window.parent
    const parentCalls = [];
    h.win.parent = {
      __TAURI__: {
        core: {
          invoke: async (cmd) => {
            parentCalls.push(cmd);
            return { status: "up_to_date" };
          },
        },
      },
    };
    await h.checkBtn.click();
    assert.deepEqual(parentCalls, ["check_for_updates"]);
    assert.equal(h.statusEl.textContent, "已是最新正式版本");
    assert.equal(h.statusEl.dataset.updateState, "ok");
    assert.equal(h.installBtn.style.display, "none");

    // 模拟跨域 parent 抛 SecurityError 时安全降级而不崩溃
    delete h.win.__TAURI__;
    Object.defineProperty(h.win, "parent", {
      configurable: true,
      get() {
        throw new Error("Blocked a frame with origin");
      },
    });
    await h.checkBtn.click();
    assert.equal(h.statusEl.textContent, "请在桌面客户端中检查更新");
  });

  test(`QIN-809 (${label}): available 状态精确展示版本号（去重 v）与摘要，点击立即升级防连点并在非重启返回时恢复按钮`, async () => {
    const h = createHarness(kind);
    let resolveInstall;
    const installPromise = new Promise((resolve) => {
      resolveInstall = resolve;
    });
    const calls = [];
    h.win.__TAURI__ = {
      core: {
        invoke: async (cmd) => {
          calls.push(cmd);
          if (cmd === "check_for_updates") {
            return { status: "available", available_version: "v0.3.0", release_notes: "修复若干问题\n优化性能" };
          }
          if (cmd === "install_update") {
            await installPromise;
            return undefined;
          }
          return null;
        },
      },
    };

    vm.runInNewContext(extractSystemInfoBlock(source, kind), h.ctx, { filename: label });
    await flush();

    await h.checkBtn.click();
    assert.equal(h.statusEl.textContent, "发现新版本 v0.3.0");
    assert.equal(h.statusEl.dataset.updateState, "available");
    assert.equal(h.notesEl.textContent, "修复若干问题\n优化性能");
    assert.equal(h.notesEl.style.display, "");
    assert.equal(h.installBtn.style.display, "");

    const clickInstall = h.installBtn.click();
    assert.equal(h.statusEl.textContent, "正在下载并校验更新…");
    assert.equal(h.installBtn.disabled, true);
    assert.equal(h.checkBtn.disabled, true);

    // 并发连点不得重复发起 install_update
    await h.installBtn.click();
    assert.deepEqual(calls, ["check_for_updates", "install_update"]);

    resolveInstall();
    await clickInstall;
    assert.equal(h.installBtn.disabled, false, "非重启返回时必须恢复升级按钮");
    assert.equal(h.checkBtn.disabled, false, "非重启返回时必须恢复检查按钮");
  });

  test(`QIN-809 (${label}): available 仅提供 version 字段时同样显式展示，失败态含错误语义色并可重试`, async () => {
    const h = createHarness(kind);
    let mode = "error-payload";
    h.win.__TAURI__ = {
      core: {
        invoke: async (cmd) => {
          if (cmd === "check_for_updates") {
            if (mode === "error-payload") return { status: "error", message: "网络超时" };
            if (mode === "reject") throw new Error("连接被拒绝");
            return { status: "available", version: "0.2.1" };
          }
          throw new Error("验签失败");
        },
      },
    };

    vm.runInNewContext(extractSystemInfoBlock(source, kind), h.ctx, { filename: label });
    await flush();

    await h.checkBtn.click();
    assert.equal(h.statusEl.textContent, "网络超时");
    assert.equal(h.statusEl.dataset.updateState, "error");
    assert.equal(h.checkBtn.disabled, false);

    mode = "reject";
    await h.checkBtn.click();
    assert.match(h.statusEl.textContent, /检查更新失败：连接被拒绝/);
    assert.equal(h.statusEl.dataset.updateState, "error");
    assert.equal(h.checkBtn.disabled, false);

    mode = "version-only";
    await h.checkBtn.click();
    assert.equal(h.statusEl.textContent, "发现新版本 v0.2.1");
    assert.equal(h.statusEl.dataset.updateState, "available");

    await h.installBtn.click();
    assert.match(h.statusEl.textContent, /升级失败：验签失败/);
    assert.equal(h.statusEl.dataset.updateState, "error");
    assert.equal(h.installBtn.disabled, false);
    assert.equal(h.checkBtn.disabled, false);
  });

  test(`QIN-809 (${label}): 检查请求进行中连点只发起一次 invoke`, async () => {
    const h = createHarness(kind);
    let resolveCheck;
    let count = 0;
    h.win.__TAURI__ = {
      core: {
        invoke: async () => {
          count += 1;
          return new Promise((resolve) => {
            resolveCheck = resolve;
          });
        },
      },
    };

    vm.runInNewContext(extractSystemInfoBlock(source, kind), h.ctx, { filename: label });
    await flush();

    const p1 = h.checkBtn.click();
    const p2 = h.checkBtn.click();
    assert.equal(count, 1);
    assert.equal(h.checkBtn.disabled, true);
    resolveCheck({ status: "up_to_date" });
    await Promise.all([p1, p2]);
    assert.equal(h.statusEl.textContent, "已是最新正式版本");
    assert.equal(h.checkBtn.disabled, false);
  });
}
