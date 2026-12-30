// -*- coding: utf-8 -*-
/**
 * Gods-Workbench · 工作流工作台薄控制器入口
 * 职责：编排已按经典 <script src> 顺序加载的 web/js/modules/workflow/*.js 子模块，
 * 管理页面初始化/重绑/销毁/身份重置生命周期，并暴露冻结门面 WorkbenchWorkflow 与 WorkbenchWorkshop。
 */

async function initWorkbench() {
  const nextRoot = document.getElementById("workflowWorkbench");
  if (workbenchRoot && workbenchRoot !== nextRoot) disposeWorkbench();
  workbenchRoot = nextRoot;
  if (!window.GWAuthGate || !window.GWAuthGate.isAuthenticated()) {
    if (!window.GWAuthGate?.loaded) {
      // 支持控制器先于公共遥测脚本完成初始化：主动启动共享认证请求，避免 wait 自身死锁。
      try { await window.HardwareDeck?.syncAuth?.(); } catch (_) {}
    } else {
      try { await window.GWAuthGate?.wait?.(); } catch (_) {}
    }
  }
  // 认证未知/未认证时只停止受保护初始化；不向工作台插入额外横条或占位。
  if (!window.GWAuthGate?.isAuthenticated()) return;

  if (!workbenchRoot) { disposeWorkbench(); return; }
  renderProjectContextBadge();
  if (state.authLoading) return;
  if (!lifecycleAbortController) {
    lifecycleAbortController = new AbortController();
    applyColumnCollapseState();
    bindEvents();
  }
  const initializingLifecycle = lifecycleAbortController;
  state.authLoading = true;
  try {
  await loadSettingsState();
  if (initializingLifecycle !== lifecycleAbortController) return;
  await refreshMediaAssetsCache();
  if (initializingLifecycle !== lifecycleAbortController) return;
  await refreshWorkflowList();
  if (!window.GWAuthGate?.isAuthenticated() || initializingLifecycle !== lifecycleAbortController) return;

  // 认证与工作流列表就绪后再消费导入参数。
  // 导入成功后保留新建工作流，避免默认选择覆盖结果。
  // 无导入请求时继续既有深链与默认选择逻辑。
  await selectInitialWorkflow(
    initializingLifecycle
  );

  // 空工作台等待用户明确导入，不擅自抓取默认 RH 源。
  await restoreWorkflowTask();
  startComfySyncWatcher();
  } finally { if (initializingLifecycle === lifecycleAbortController) state.authLoading = false; }
}

// 结果未知任务：同一任务的同一错误最多自动弹出一次，已知悉后只在任务面板显示状态徽标。

function clearEmptyWorkbenchView() {
  state.currentWorkflow = null;
  state.selectedNodeId = null;
  renderWorkflowCatalog();
  const nodesLayer = wfGet("canvasNodesLayer");
  const svgGroup = wfGet("svgLinksGroup");
  if (nodesLayer) nodesLayer.innerHTML = "";
  if (svgGroup) svgGroup.innerHTML = "";
  const selContainer = wfGet("selectedNodeContainer");
  const actContainer = wfGet("actuatorCardsContainer");
  if (selContainer) {
    selContainer.innerHTML = `<div style="padding:18px 8px;text-align:center;color:rgba(255,255,255,0.65);font-size:var(--gw-type-body-sm);">请从左侧『工作流目录』点击打开任意工作流。</div>`;
  }
  if (actContainer) {
    actContainer.innerHTML = `<div style="padding:18px 8px;text-align:center;color:rgba(255,255,255,0.65);font-size:var(--gw-type-body-sm);">暂无激活工作流。</div>`;
  }
  const srcEl = wfGet("statSourceUrl");
  if (srcEl) {
    srcEl.innerHTML = `<span class="source-prefix">SOURCE:</span><span class="source-origin-text">--</span>`;
  }
}

/**
 * 关闭顶部已打开的工作流标签（保留左侧目录树中的归档，仅从顶部打开栏移除）
 */
async function closeOpenWorkflowTab(workflowId) {
  const idx = state.openWorkflowIds.indexOf(workflowId);
  if (idx === -1) return;
  state.openWorkflowIds.splice(idx, 1);

  if (state.currentWorkflow?.workflow_id === workflowId) {
    if (state.openWorkflowIds.length > 0) {
      const nextIdx = Math.min(idx, state.openWorkflowIds.length - 1);
      await selectWorkflow(state.openWorkflowIds[nextIdx]);
      return;
    }
    clearEmptyWorkbenchView();
    return;
  }
  renderWorkflowCatalog();
}

/**
 * 全部关闭顶部已打开的工作流标签（经二次弹窗确认后触发）
 */
function closeAllOpenWorkflowTabs() {
  const count = state.openWorkflowIds.length;
  state.openWorkflowIds = [];
  clearEmptyWorkbenchView();
  if (count > 0) {
    showToast(`已关闭顶部全部 ${count} 个已打开工作流标签`);
  }
}


function setCurrentWorkflow(wf, options = {}) {
  state.currentWorkflow = wf;
  if (wf.workflow_id) {
    const entry = state.parameterSaves.get(wf.workflow_id);
    if (entry && !entry.running && !entry.pending.size && !entry.positions.size) entry.workflow = wf;
    state.syncRevisions[wf.workflow_id] = Number(wf.sync_revision ?? wf.version ?? 0);
    const existingIdx = state.workflows.findIndex((w) => w.workflow_id === wf.workflow_id);
    if (existingIdx === -1) {
      state.workflows.unshift(wf);
    } else {
      state.workflows[existingIdx] = { ...state.workflows[existingIdx], ...wf };
    }
  }
  if (wf.workflow_id && !state.openWorkflowIds.includes(wf.workflow_id)) {
    state.openWorkflowIds.push(wf.workflow_id);
  }
  if (Array.isArray(wf.split_workflow_ids)) {
    for (const sid of wf.split_workflow_ids) {
      if (sid && !state.openWorkflowIds.includes(sid)) {
        state.openWorkflowIds.push(sid);
      }
    }
  }
  if (wf.folder_id) {
    state.activeFolderId = wf.folder_id;
    state.collapsedFolders.delete(wf.folder_id);
  }

  // 默认自动选中第一个拥有可调属性的节点（若无则选中第一个节点）
  const nodes = wf.nodes || [];
  if (state.selectedNodeId === undefined || (state.selectedNodeId !== null && !nodes.some((n) => n.node_id === state.selectedNodeId))) {
    const firstWithWidgets = nodes.find((n) => Array.isArray(n.widgets) && n.widgets.length > 0);
    state.selectedNodeId = (firstWithWidgets || nodes[0])?.node_id || null;
  }

  const recTarget = wf.env_diff?.recommended_target || (wf.source_type === "rh_link" || wf.source === "runninghub" ? "rh_cloud" : "local_comfy");
  setExecutionTarget(recTarget);

  renderWorkflowCatalog();
  renderHeaderTelemetry(wf);
  renderEnvironmentDiff(wf);
  renderActuatorRack(wf);
  const autoFit = options.autoFit !== undefined ? Boolean(options.autoFit) : true;
  renderNodeCanvas(wf, autoFit);
  renderReparseNotice(wf);
}

/**
 * 旧工作流（后端判定 needs_reparse，如 LEGACY_RH_LINK_SLOTS）显示提示与一键「重新解析」。
 * 只读后端标记，不在前端自行推断；提示条动态插入画布视口上方，不改冻结页面结构。
 */

function renderHeaderTelemetry(wf) {
  const diff = wf.env_diff || {};
  const comfyDot = wfGet("localComfyDot");
  const drawerTabDot = wfGet("drawerTabDot");
  const comfyText = wfGet("localComfyText");
  const vramText = wfGet("vramText");
  const compTag = wfGet("completenessTag");

  if (diff.local_online) {
    if (comfyDot) comfyDot.className = "led-dot led-emerald";
    if (drawerTabDot) drawerTabDot.className = diff.can_run_locally ? "led-dot led-emerald" : "led-dot led-amber";
    if (comfyText) comfyText.textContent = diff.device_name ? `ONLINE (${diff.device_name})` : "ONLINE";
    if (vramText) vramText.textContent = diff.vram_summary || "ONLINE";
  } else {
    if (comfyDot) comfyDot.className = "led-dot led-amber";
    if (drawerTabDot) drawerTabDot.className = "led-dot led-amber";
    if (comfyText) comfyText.textContent = "未连接 / 待诊断";
    if (vramText) vramText.textContent = "STANDBY";
  }

  const modeLabels = {
    full_canvas: "FULL CANVAS JSON",
    api_prompt: "API PROMPT + DAG",
    public_metadata_only: "PUBLIC METADATA PREVIEW",
  };
  if (compTag) compTag.textContent = modeLabels[wf.data_completeness] || wf.data_completeness || (wf.source === 'comfyui' ? 'API JSON' : '源图已载入');

  const subIdEl = wfGet("currentWorkflowSubId");
  if (subIdEl) subIdEl.textContent = `${wf.name} · #${wf.workflow_id}`;
  const nodesCountEl = wfGet("statNodesCount");
  if (nodesCountEl) nodesCountEl.textContent = String(wf.nodes?.length || 0);
  const wiresCountEl = wfGet("statWiresCount");
  if (wiresCountEl) wiresCountEl.textContent = String(wf.links?.length || wf.connections?.length || 0);
  const parseOverheadEl = wfGet("statParseOverhead");
  if (parseOverheadEl) parseOverheadEl.textContent = `${wf.parse_overhead_ms || 0}ms`;

  const srcEl = wfGet("statSourceUrl");
  if (srcEl) {
    if (wf.source_url && /^https?:\/\//i.test(wf.source_url)) {
      srcEl.innerHTML = `<span class="source-prefix">SOURCE:</span><a class="source-origin-link" href="${escapeHtml(
        wf.source_url
      )}" target="_blank" rel="noopener noreferrer" title="${escapeHtml(
        wf.source_url
      )}">${escapeHtml(wf.source_url)} ↗</a>`;
    } else {
      const fallbackText = wf.source_url
        ? String(wf.source_url)
        : `LOCAL (${wf.workflow_id})`;
      srcEl.innerHTML = `<span class="source-prefix">SOURCE:</span><span class="source-origin-text" title="${escapeHtml(
        fallbackText
      )}">${escapeHtml(fallbackText)}</span>`;
    }
  }
  renderProjectContextBadge();
}


function disposeWorkbench() {
  state.workflowSelectionRequest = null;
  const pending = state.pendingDefinitionWorkflow;
  if (pending?.reservedBlank) { try { pending.window?.close(); } catch (_) {} }
  state.pendingDefinitionWorkflow = null;
  clearTimeout(state.comfyBridgeSession?.loadTimer);
  state.comfyBridgeSession = null;
  state.authLoading = false;
  clearInterval(state.comfySyncTimer);
  clearInterval(state.pollTimer);
  if (state.activeComfyPollingTaskId) {
    if (typeof window !== "undefined") {
      try { window.WorkbenchComfy?.endTask?.(state.activeComfyPollingTaskId); } catch (_) {}
    }
    state.activeComfyPollingTaskId = null;
  }
  clearTimeout(state.paramSaveTimer);
  ++state.pollGeneration;
  for (const entry of state.parameterSaves?.values() || []) clearTimeout(entry.timer);
  lifecycleListeners.splice(0).forEach((remove) => remove());
  lifecycleAbortController?.abort();
  lifecycleAbortController = null;
  workbenchRoot = null;
}
function rebindWorkbench() { initWorkbench(); settleWorkflowProjectContext(); }
function resetWorkflowIdentity() {
  disposeWorkbench();
  assetWorkflowImportSelectedWorkflowId = "";
  state.workflows = []; state.openWorkflowIds = []; state.folders = [];
  state.currentWorkflow = null; state.selectedNodeId = null; state.activeTaskId = null;
  state.clipboardHistory = []; state.mediaAssets = []; state.mediaAssetsByFilename = {};
  state.parameterSaves?.clear(); state.collapsedFolders?.clear(); state.syncRevisions = {};
  state.submissionAttempt = null; state.pendingMediaTarget = null; state._openTabsInitialized = false;
  state.authPrincipalKey = null;
  workbenchRoot = document.getElementById?.('workflowWorkbench') || null;
  if (workbenchRoot) {
    wfQueryAll('.modal-backdrop.open').forEach(modal => modal.classList.remove('open'));
    for (const id of ['taskModalBody', 'workflowTaskList', 'assetLibraryGrid', 'clipboardListContainer', 'publicWorkflowPreviewBody']) { const element = wfGet(id); if (element) element.innerHTML = ''; }
    clearEmptyWorkbenchView();
    renderHeaderTelemetry({ name: '--', workflow_id: '--', nodes: [], connections: [], env_diff: {} });
  }
}
// 匿名态不初始化受保护目录，但按钮仍给出登录反馈；根节点更换后同样有效。

window.WorkbenchWorkflow = Object.freeze({
  init: rebindWorkbench,
  rebind: rebindWorkbench,
  dispose: disposeWorkbench,
  getProjectContext: () => requireProjectContext(state.currentWorkflow),
  getActiveTaskId: () => state.activeTaskId,
  restoreWorkflowTask,
  renderProjectContextBadge,
});
window.addEventListener('gw-auth-state', (event) => {
  if (event.detail?.authenticated === true) {
    const principal = event.detail.principal || {};
    const key = JSON.stringify([principal.identity_domain || event.detail.auth_mode, principal.subject || principal.user_id || principal.username]);
    if (state.authPrincipalKey && state.authPrincipalKey !== key) resetWorkflowIdentity();
    state.authPrincipalKey = key;
    rebindWorkbench();
  } else resetWorkflowIdentity();
});
if (document.readyState === "loading") window.addEventListener("DOMContentLoaded", rebindWorkbench, { once: true }); else rebindWorkbench();


window.WorkbenchWorkshop = Object.freeze({
  prevProject: () => switchAdjacentWorkflowProject(-1),
  nextProject: () => switchAdjacentWorkflowProject(1),
});
