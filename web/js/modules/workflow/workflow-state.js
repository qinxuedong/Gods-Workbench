// -*- coding: utf-8 -*-
/** 工作流工作台共享状态、生命周期工具、列折叠偏好与浮层/设置辅助。 */

const _gwWorkflowRegistry = (() => {
  const scope = typeof window !== "undefined" ? window : globalThis;
  const gw = (scope.GW = scope.GW || {});
  gw._workflow = gw._workflow || {};
  return gw._workflow;
})();

let workbenchRoot = null;
  let lifecycleAbortController = null;
  let lifecycleListeners = [];

  function listen(target, type, handler, options) {
    target?.addEventListener(type, handler, options);
    const remove = () => {
      target?.removeEventListener(type, handler, options);
      const index = lifecycleListeners.indexOf(remove);
      if (index >= 0) lifecycleListeners.splice(index, 1);
    };
    lifecycleListeners.push(remove);
    return remove;
  }
function wfGet(id) { return workbenchRoot?.querySelector(`#${CSS.escape(id)}`) || null; }
function wfQuery(selector) { return workbenchRoot?.querySelector(selector) || null; }
function wfQueryAll(selector) { return workbenchRoot ? workbenchRoot.querySelectorAll(selector) : []; }

const CLIPBOARD_STORAGE_KEY = "gods_workbench_clipboard_history_v1";
const COL_COLLAPSE_STORAGE_KEY = "gods_workbench_col_collapse_v1";
const WORKFLOW_API = "/api/god_workflow";
const ASSET_WORKFLOW_IMPORT_STORAGE_KEY = "gw.workflow.assetImport.pending.v1";
const ASSET_WORKFLOW_IMPORT_CONSUMED_STORAGE_KEY = "gw.workflow.assetImport.consumed.v1";
const ASSET_WORKFLOW_IMPORT_MAX_AGE_MS = 5 * 60 * 1000;
const ASSET_WORKFLOW_IMPORT_MAX_BYTES = 4 * 1024 * 1024;
let assetWorkflowImportInFlight = null;
let assetWorkflowImportSelectedWorkflowId = "";
// Target lifecycle routes: /api/god_workflow/documents, /folders and /canvas/*.

function loadColumnCollapsePrefs() {
  try {
    const raw = localStorage.getItem(COL_COLLAPSE_STORAGE_KEY);
    const parsed = raw ? JSON.parse(raw) : {};
    return {
      left: Boolean(parsed?.left),
      center: Boolean(parsed?.center),
    };
  } catch (_) {
    return { left: false, center: false };
  }
}

function saveColumnCollapsePrefs(left, center) {
  try {
    localStorage.setItem(
      COL_COLLAPSE_STORAGE_KEY,
      JSON.stringify({ left: Boolean(left), center: Boolean(center) })
    );
  } catch (_) {}
}

const initialColPrefs = loadColumnCollapsePrefs();

const state = {
  workflows: [],
  openWorkflowIds: [],
  _openTabsInitialized: false,
  folders: [],
  collapsedFolders: new Set(),
  renamingFolderId: null,
  renamingWorkflowId: null,
  contextMenuWfId: null,
  activeFolderId: "parsed_default",
  currentWorkflow: null,
  selectedNodeId: null,
  executionTarget: "rh_cloud",
  zoom: 1.0,
  panX: 20,
  panY: 20,
  activeTaskId: null,
  pollTimer: null,
  paramSaveTimer: null,
  parameterSaves: new Map(),
  submitting: false,
  submissionAttempt: null,
  pollGeneration: 0,
  clipboardHistory: loadLocalClipboardHistory(),
  mediaAssets: [],
  mediaAssetsByFilename: {},
  assetModalFilter: "all",
  assetFilterType: "all",
  pendingMediaTarget: null,
  leftColCollapsed: initialColPrefs.left,
  centerColCollapsed: initialColPrefs.center,
  comfyWindowRef: null,
  syncRevisions: {},
  comfySyncTimer: null,
  pendingDefinitionWorkflow: null,
};

const PORT_COLORS = {
  MODEL: "#dfc384",
  CLIP: "#38bdf8",
  CONDITIONING: "#38bdf8",
  IMAGE: "#10b981",
  VIDEO: "#dfc384",
  AUDIO: "#38bdf8",
  LATENT: "#c084fc",
  VAE: "#f43f5e",
  ANY: "#dfc384",
};

function loadLocalClipboardHistory() {
  // 身份确认前不读取浏览器共享历史；持久历史只从主体化服务端接口召回。
  return [];
}

function recordClipboardHistory(text) {
  const clean = String(text || "").trim();
  if (!clean) return;
  state.clipboardHistory = [clean, ...state.clipboardHistory.filter((item) => item !== clean)].slice(0, 15);
}

function isLikelyRhLink(text) {
  const s = String(text || "").trim();
  if (!s) return false;
  if (/runninghub\.(cn|ai)/i.test(s)) return true;
  if (/liblib\.(art|tv|ai)/i.test(s)) return true;
  if (/opencomfy=workflowdata-/i.test(s)) return true;
  if (/^\d{15,22}$/.test(s)) return true;
  if (/(workflow|post)\/(\d{15,22})/i.test(s)) return true;
  if (s.startsWith("{") && (s.includes('"nodes"') || s.includes('"class_type"') || s.includes('"definitions"'))) {
    return true;
  }
  return false;
}

function formatByteSize(bytes) {
  const b = Number(bytes) || 0;
  if (b <= 0) return "";
  if (b < 1024) return `${b} B`;
  if (b < 1024 * 1024) return `${(b / 1024).toFixed(1)} KB`;
  return `${(b / (1024 * 1024)).toFixed(2)} MB`;
}

function isMediaUploadNode(node) {
  if (!node) return null;
  const ct = String(node.class_type || "").toLowerCase();
  if (ct.includes("loadvideo") || ct.includes("vhs_loadvideo")) {
    return "video";
  }
  if (
    ct.includes("loadimage") ||
    ct.includes("vhs_loadimage") ||
    ct.includes("loadmask") ||
    ct.includes("loadmedia")
  ) {
    return "image";
  }
  const widgets = node.widgets || [];
  if (node.category === "input") {
    for (const w of widgets) {
      const vt = String(w.value_type || w.field_type || "").toLowerCase();
      const wn = String(w.name || "").toLowerCase();
      if (vt === "video" || wn === "video") return "video";
      if (vt === "image" || vt === "media" || ["image", "file", "media"].includes(wn)) return "image";
    }
  }
  return null;
}

function getMediaModeForWidget(node, fieldName, fieldType, value) {
  const fname = String(fieldName || "").toLowerCase();
  const ftype = String(fieldType || "").toLowerCase();
  const valStr = String(value ?? "").toLowerCase();
  const nodeMode = isMediaUploadNode(node);
  if (fname === "video" || ftype === "video" || /\.(mp4|mov|webm|mkv|avi)$/i.test(valStr)) {
    return "video";
  }
  if (
    ftype === "media" ||
    ftype === "image" ||
    fname === "image" ||
    (nodeMode && ["image", "video", "file", "media"].includes(fname))
  ) {
    return nodeMode === "video" ? "video" : "image";
  }
  return null;
}

function normalizePortList(ports) {
  if (Array.isArray(ports)) {
    return ports.map((p) => {
      if (p && typeof p === "object") {
        const name = String(p.name || p.label || "");
        let dType = String(p.data_type || p.type || "DEFAULT");
        if (dType === "DEFAULT") {
          if (/model/i.test(name)) dType = "MODEL";
          else if (/clip|positive|negative|prompt/i.test(name)) dType = "CLIP";
          else if (/image|images|filename/i.test(name)) dType = "IMAGE";
          else if (/latent|samples/i.test(name)) dType = "LATENT";
          else if (/vae/i.test(name)) dType = "VAE";
        }
        return { name, data_type: dType };
      }
      return { name: String(p ?? ""), data_type: "DEFAULT" };
    });
  }
  if (ports && typeof ports === "object" && ports !== null) {
    return Object.entries(ports).map(([name, val]) => {
      let dType = "DEFAULT";
      if (/model/i.test(name)) dType = "MODEL";
      else if (/clip|positive|negative|prompt/i.test(name)) dType = "CLIP";
      else if (/image|images|filename/i.test(name)) dType = "IMAGE";
      else if (/latent|samples/i.test(name)) dType = "LATENT";
      else if (/vae/i.test(name)) dType = "VAE";
      else if (Array.isArray(val)) dType = "LINK";
      else if (typeof val === "number") dType = "INT";
      else dType = "STRING";
      return { name, data_type: dType };
    });
  }
  return [];
}

function getMediaWidgetOfNode(node) {
  const widgets = node?.widgets || [];
  if (widgets.length === 0) return null;
  return (
    widgets.find((w) => {
      const vt = String(w.value_type || w.field_type || "").toLowerCase();
      const wn = String(w.name || "").toLowerCase();
      return vt === "media" || vt === "image" || vt === "video" || ["image", "video", "file", "media", "audio"].includes(wn);
    }) || widgets[0]
  );
}

function showToast(message, isError = false, actionLabel = "", onAction = null) {
  const action = (actionLabel && typeof onAction === "function")
    ? { label: String(actionLabel), onClick: onAction }
    : null;
  const bus = window.GWTopbarStatus;
  if (bus && typeof bus.announce === "function" && (typeof bus.snapshot !== "function" || bus.snapshot() !== null)) {
    bus.announce(message, {
      phase: "done",
      tone: isError ? "danger" : "info",
      durationMs: 5000,
      action,
    });
    return;
  }
  if (typeof window.showWorkbenchToast === "function") {
    window.showWorkbenchToast(message, isError, actionLabel, onAction, 5000);
  }
}

function escapeHtml(str) {
  return String(str ?? "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}


function moveColumnFocusOnCollapse(element, wasCollapsed, shouldCollapse, expandId, collapseId, active) {
  if (!element || wasCollapsed === shouldCollapse) return;
  const expandButton = wfGet(expandId);
  const collapseButton = wfGet(collapseId);
  if (shouldCollapse && active && element.contains(active)) {
    expandButton?.focus?.();
  } else if (!shouldCollapse && active === expandButton) {
    collapseButton?.focus?.();
  }
}

function applyColumnCollapseState() {
  const leftEl = wfGet("leftBusSidebar") || wfQuery(".left-bus-sidebar");
  const centerEl = wfGet("centerActuatorRack") || wfQuery(".center-actuator-rack");
  if (leftEl) {
    const shouldCollapse = Boolean(state.leftColCollapsed);
    const wasCollapsed = leftEl.classList.contains("collapsed");
    const active = document.activeElement;
    leftEl.classList.toggle("collapsed", shouldCollapse);
    moveColumnFocusOnCollapse(leftEl, wasCollapsed, shouldCollapse, "btnExpandLeftCol", "btnCollapseLeftCol", active);
    for (const id of ["btnCollapseLeftCol", "btnExpandLeftCol"]) wfGet(id)?.setAttribute?.("aria-expanded", String(!shouldCollapse));
  }
  if (centerEl) {
    const shouldCollapse = Boolean(state.centerColCollapsed);
    const wasCollapsed = centerEl.classList.contains("collapsed");
    const active = document.activeElement;
    centerEl.classList.toggle("collapsed", shouldCollapse);
    moveColumnFocusOnCollapse(centerEl, wasCollapsed, shouldCollapse, "btnExpandCenterCol", "btnCollapseCenterCol", active);
    for (const id of ["btnCollapseCenterCol", "btnExpandCenterCol"]) wfGet(id)?.setAttribute?.("aria-expanded", String(!shouldCollapse));
  }
}

function toggleLeftColumnCollapse(forceCollapsed) {
  state.leftColCollapsed = typeof forceCollapsed === "boolean" ? forceCollapsed : !state.leftColCollapsed;
  applyColumnCollapseState();
  saveColumnCollapsePrefs(state.leftColCollapsed, state.centerColCollapsed);
}

function toggleCenterColumnCollapse(forceCollapsed) {
  state.centerColCollapsed = typeof forceCollapsed === "boolean" ? forceCollapsed : !state.centerColCollapsed;
  applyColumnCollapseState();
  saveColumnCollapsePrefs(state.leftColCollapsed, state.centerColCollapsed);
}


function applySavedSettings(s) {
  // 保存后立即更新掩码，并清空输入；不向页面回填密钥。
  if (!s || typeof s !== "object") return;
  const apiKeyHint = wfGet("maskedApiKeyHint");
  if (apiKeyHint) {
    apiKeyHint.textContent = s.has_rh_api_key ? `(已配置${s.rh_api_key_source === "local" ? "·本地加密" : "·环境变量"}: ${s.rh_api_key_masked})` : "(未配置)";
    apiKeyHint.classList.toggle("active", Boolean(s.has_rh_api_key));
  }
  const tokenHint = wfGet("maskedTokenHint");
  if (tokenHint) {
    tokenHint.textContent = s.has_rh_access_token ? `(已配置${s.rh_access_token_source === "local" ? "·本地加密" : "·环境变量"}: ${s.rh_access_token_masked})` : "(未配置)";
    tokenHint.classList.toggle("active", Boolean(s.has_rh_access_token));
  }
  const apiKeyInput = wfGet("inputRhApiKey");
  if (apiKeyInput) apiKeyInput.value = "";
  const tokenInput = wfGet("inputRhAccessToken");
  if (tokenInput) tokenInput.value = "";
  for (const id of ["clearRhApiKey", "clearRhAccessToken"]) {
    const checkbox = wfGet(id);
    if (checkbox) checkbox.checked = false;
  }
  state.providerStatus = s.provider_status || {};
}

async function loadSettingsState() {
  try {
    const s = await apiFetch("/api/god_workflow/settings");
    const comfyUrlInput = wfGet("inputComfyUrl");
    if (comfyUrlInput) {
      // 未配置时保持为空，只用 placeholder 提示，不预填默认地址。
      comfyUrlInput.value = (s.comfy_url || s.comfy_url_active || "").trim();
    }
    const rootInput = wfGet("inputComfyRootDir");
    if (rootInput) rootInput.value = s.comfy_root_dir || "";
    const modelsInput = wfGet("inputLocalModelsDir");
    if (modelsInput) modelsInput.value = s.local_models_dir || "";

    applySavedSettings(s);
  } catch (err) {
    if (err.status === 401) return;
    console.warn("加载设置失败:", err);
  }
}


function setEnvDrawerOpen(isOpen) {
  const drawer = wfGet("envDiffDrawer");
  if (!drawer) return;
  const open = Boolean(isOpen);
  const wasOpen = !drawer.classList.contains("collapsed");
  const active = document.activeElement;
  const openButton = wfGet("btnOpenEnvDrawer");
  const closeButton = wfGet("btnCloseEnvDrawer");
  drawer.classList.toggle("collapsed", !open);
  drawer.classList.toggle("open", open);
  if (wasOpen !== open && !open && active && drawer.contains(active)) openButton?.focus?.();
  if (wasOpen !== open && open && active === openButton) closeButton?.focus?.();
  for (const id of ["btnOpenEnvDrawer", "btnCloseEnvDrawer", "btnExpandEnvCol"]) wfGet(id)?.setAttribute?.("aria-expanded", String(open));
}

function workflowSettingsValues(modal) {
  return JSON.stringify([...modal.querySelectorAll('input:not([readonly]), textarea, select')]
    .map(element => [element.id, element.type === 'checkbox' ? element.checked : element.value]));
}

function closeWorkflowSurface(id) {
  const modal = wfGet(id);
  return Boolean(modal && window.FloatingDismissal?.closeSurface?.(modal));
}

function setWorkflowTaskTrigger(triggerId) {
  const modal = wfGet("taskModal");
  const trigger = triggerId ? wfGet(triggerId) : null;
  if (modal && window.FloatingDismissal?.register) {
    window.FloatingDismissal.register(modal, { trigger });
  }
}

function bindWorkflowOverlays() {
  const floating = window.FloatingDismissal;
  if (!floating) return;
  const definitions = [
    ['settingsModal', 'btnOpenSettings', ['btnCloseSettings', 'btnCancelSettings']],
    ['taskModal', 'btnViewTaskDrawer', ['btnCloseTaskModal', 'btnCloseTaskFooter']],
    ['clipboardModal', 'btnOpenClipboardModal', ['btnCloseClipboardModal', 'btnCloseClipboardFooter']],
    ['publicWorkflowPreviewModal', 'btnParseLink', ['btnClosePublicWorkflowPreview', 'btnClosePublicWorkflowPreviewFooter']],
    ['contractModal', 'btnOpenContractModal', ['btnCloseContractModal', 'btnCloseContractFooter']],
    ['assetLibraryModal', null, ['btnCloseAssetModal', 'btnCloseAssetFooter']],
    ['closeAllConfirmModal', 'btnCloseAllWorkflows', ['btnCloseConfirmAllModal', 'btnCancelCloseAll']],
  ];
  for (const [id, triggerId, closeIds] of definitions) {
    const modal = wfGet(id);
    if (!modal) continue;
    const card = modal.querySelector('.modal-card') || modal;
    const accessibleName = modal.querySelector('.modal-title')?.textContent?.trim() || '工作流对话框';
    modal.setAttribute('role', 'dialog');
    modal.setAttribute('aria-modal', 'true');
    modal.setAttribute('aria-label', accessibleName);
    card.tabIndex = -1;
    card.setAttribute('aria-label', accessibleName);
    if (triggerId) wfGet(triggerId)?.setAttribute('aria-controls', id);
    closeIds.forEach(closeId => wfGet(closeId)?.setAttribute('data-floating-close', ''));
    const unregister = floating.register(modal, {
      surface: `workflow-${id}`,
      kind: 'modal',
      content: card,
      trigger: triggerId ? wfGet(triggerId) : null,
      isOpen: () => modal.classList.contains('open'),
      beforeClose: () => id !== 'settingsModal' || modal._workflowSettingsSaved ||
        modal._workflowSettingsValues === undefined || modal._workflowSettingsValues === workflowSettingsValues(modal) ||
        window.confirm('配置尚未保存，确认关闭并保留当前草稿？'),
      close: () => {
        modal.classList.remove('open');
        delete modal._workflowReturnFocus;
        delete modal._workflowSettingsSaved;
      },
    });
    lifecycleListeners.push(unregister);
  }
  const contextMenu = wfGet("wfContextMenu");
  if (contextMenu) {
    const contextMenuIsOpen = () => contextMenu.classList.contains("open");
    const unregister = floating.register(contextMenu, {
      surface: "workflow-context-menu",
      kind: "popover",
      content: "self",
      isOpen: contextMenuIsOpen,
      close: closeWorkflowContextMenu,
    });
    lifecycleListeners.push(unregister);
  }
}


Object.assign(_gwWorkflowRegistry, { state, PORT_COLORS, wfGet, wfQuery, wfQueryAll, listen, showToast, escapeHtml, applyColumnCollapseState, loadSettingsState, bindWorkflowOverlays });
