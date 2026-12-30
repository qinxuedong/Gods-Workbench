// -*- coding: utf-8 -*-
/** 资产详情一次性工作流导入消费与顶栏项目上下文/窄切换。 */

let workflowProjectContextSettled = false;
// 入口 project_id 未必还存在于目录：校验通过才记住并保留，无效则剔除地址栏参数进入无项目态。
// 只有目录列表成功且明确不含该 ID 才判定无效；接口不可用不猜，保持原样。
function settleWorkflowProjectContext() {
  if (workflowProjectContextSettled) return;
  workflowProjectContextSettled = true;
  let candidate = '';
  try {
    candidate = String(new URLSearchParams(window.location.search).get('project_id') || '').trim();
  } catch (_) {
    return;
  }
  if (!candidate) return;
  (typeof window !== 'undefined' && window.GW?.apiFetch ? window.GW.apiFetch : fetch)('/api/asset-registry/projects?archived=false', { credentials: 'same-origin' })
    .then(res => (res && res.ok ? res.json() : null))
    .then(payload => {
      const list = Array.isArray(payload?.projects) ? payload.projects : [];
      const projects = list.filter(item => item && item.project_id && !item.archived_at && !item.deleted_at);
      if (!projects.length) return;
      if (projects.some(item => String(item.project_id) === candidate)) {
        try { localStorage.setItem('workspace_project_id', candidate); } catch (_) {}
        return;
      }
      // 项目不存在：校正为目录里真实可用的项目（优先本地记忆里仍有效的那个），
      // 不把入口的无效 ID 写进本地记忆。
      let remembered = '';
      try { remembered = String(localStorage.getItem('workspace_project_id') || ''); } catch (_) {}
      const picked = projects.find(item => String(item.project_id) === remembered) || projects[0];
      if (!picked) return;
      try {
        const url = new URL(window.location.href);
        url.searchParams.set('project_id', String(picked.project_id));
        window.history.replaceState({}, '', url.toString());
      } catch (_) {}
      renderProjectContextBadge();
    })
    .catch(() => {});
}

function renderProjectContextBadge() {
  const search = (typeof window !== 'undefined' && window.location?.search) || (typeof location !== 'undefined' && location?.search) || '';
  const params = typeof URLSearchParams !== 'undefined' ? new URLSearchParams(search) : { get: () => null, has: () => false };
  let projectId = String(params.get('project_id') || '').trim();
  let canvasId = String(params.get('canvas_id') || '').trim();
  if (!projectId && state.activeTaskId) {
    const task = state.workflowTasks?.find(t => (t.job_id || t.task_id) === state.activeTaskId);
    const sc = task?.source_context || task?.metadata?.source_context;
    if (sc?.project_id) projectId = String(sc.project_id).trim();
    if (sc?.canvas_id) canvasId = String(sc.canvas_id).trim();
  }
  let badge = wfGet('workflowProjectContextBadge');
  if (!projectId && !canvasId) {
    if (badge) badge.remove?.();
    return;
  }
  if (!badge && typeof document !== 'undefined') {
    badge = document.createElement('div');
    badge.id = 'workflowProjectContextBadge';
    badge.className = 'capsule-badge';
    badge.style.cssText = 'background:rgba(223,195,132,0.15);border:1px solid var(--gold);color:var(--gold);display:inline-flex;align-items:center;gap:6px;';
    const runway = wfGet('capsuleRunway');
    if (runway) {
      runway.appendChild(badge);
    } else {
      const actions = wfQuery('.workflow-sub-deck-actions');
      if (actions) actions.prepend(badge);
    }
  }
  if (!badge) return;
  const projectLabel = projectId ? `项目: ${escapeHtml(projectId)}` : '';
  // 项目中心是选择器，不带 project_id（对齐 BEHAVIOR-SPEC 4.5）；目标项目由本地记忆传递。
  const backProject = projectId ? `<a id="workflowBackToProjectLink" class="mini-link-btn" href="/static/pages/projects.html" style="margin-left:4px;">回到项目</a>` : '';
  const backCanvas = canvasId ? `<a id="workflowBackToCanvasLink" class="mini-link-btn" href="/static/pages/canvas.html?canvas_id=${encodeURIComponent(canvasId)}&project_id=${encodeURIComponent(projectId)}" style="margin-left:4px;">回到画布</a>` : '';
  badge.innerHTML = `<span>${projectLabel}</span>${backProject}${backCanvas}`;
}


function handleUnauthenticatedComfyImport(event) {
  const button = event.target?.closest?.('#btnImportComfyUi');
  if (!button || !document.getElementById('workflowWorkbench')?.contains(button) || window.GWAuthGate?.isAuthenticated()) return;
  event.stopImmediatePropagation();
  showToast('请先登录神工坊，再导入 ComfyUI', true);
  window.HardwareDeck?.openAccountModal?.();
}
document.addEventListener('click', handleUnauthenticatedComfyImport, true);
function workflowAssetImportPrincipalKey() {
  if (state.authPrincipalKey) return state.authPrincipalKey;
  const auth = window.HardwareDeck?.authState || {};
  const principal = auth.principal || {};
  const subject = principal.subject || principal.user_id || principal.username || "";
  if (auth.authenticated !== true || !subject) return "";
  const key = JSON.stringify([principal.identity_domain || auth.auth_mode || "", subject]);
  state.authPrincipalKey = key;
  return key;
}

function clearAssetWorkflowImportQuery() {
  try {
    const current = new URL(window.location.href);
    current.searchParams.delete("import_asset_id");
    current.searchParams.delete("import_nonce");
    window.history.replaceState(window.history.state, "", `${current.pathname}${current.search}${current.hash}`);
    return true;
  } catch (_) {
    return false;
  }
}

function assetWorkflowImportFailure(message) {
  showToast(message, true);
  return { handled: true, status: "failed" };
}

async function importComfyAssetWorkflow(pending, lifecycle) {
  const stillCurrent = () => lifecycle === lifecycleAbortController
    && state.authPrincipalKey === pending.principal_key
    && window.GWAuthGate?.isAuthenticated();
  if (!stillCurrent()) return { status: "cancelled" };

  let response;
  try {
    response = await (typeof window !== 'undefined' && window.GW?.apiFetch ? window.GW.apiFetch : fetch)(`/api/asset-registry/assets/${encodeURIComponent(pending.asset_id)}/media`, {
      credentials: "same-origin",
      signal: lifecycle.signal,
    });
  } catch (error) {
    if (!stillCurrent()) return { status: "cancelled" };
    return { status: "failed", error };
  }
  if (!stillCurrent()) return { status: "cancelled" };
  if (!response.ok) return { status: "failed", error: new Error(`原始图像读取失败 (${response.status})`) };

  const declaredSize = Number(response.headers?.get?.("content-length") || 0);
  if (declaredSize > ASSET_WORKFLOW_IMPORT_MAX_BYTES) {
    return { status: "failed", error: new Error("原始图像超过工作流解析上限（4 MiB）") };
  }
  let blob;
  try {
    blob = await response.blob();
  } catch (error) {
    return { status: stillCurrent() ? "failed" : "cancelled", error };
  }
  if (!stillCurrent()) return { status: "cancelled" };
  if (blob.size > ASSET_WORKFLOW_IMPORT_MAX_BYTES) {
    return { status: "failed", error: new Error("原始图像超过工作流解析上限（4 MiB）") };
  }

  let bytes;
  try { bytes = new Uint8Array(await blob.slice(0, 12).arrayBuffer()); }
  catch (error) { return { status: "failed", error }; }
  const isPng = bytes.length >= 8 && bytes[0] === 0x89 && bytes[1] === 0x50 && bytes[2] === 0x4e
    && bytes[3] === 0x47 && bytes[4] === 0x0d && bytes[5] === 0x0a && bytes[6] === 0x1a && bytes[7] === 0x0a;
  const isWebp = bytes.length >= 12 && bytes[0] === 0x52 && bytes[1] === 0x49 && bytes[2] === 0x46
    && bytes[3] === 0x46 && bytes[8] === 0x57 && bytes[9] === 0x45 && bytes[10] === 0x42 && bytes[11] === 0x50;
  if (!isPng && !isWebp) return { status: "failed", error: new Error("原始图像不是可解析的 PNG 或 WebP") };
  if (!stillCurrent()) return { status: "cancelled" };

  const extension = isPng ? "png" : "webp";
  let file;
  try {
    file = new File([blob], `comfy-asset-${pending.nonce.slice(0, 8)}.${extension}`, {
      type: isPng ? "image/png" : "image/webp",
    });
  } catch (error) {
    return { status: "failed", error: new Error(error?.message || "当前浏览器不支持原图导入") };
  }
  const result = await handleUploadFile(file, {
    expectedPrincipalKey: pending.principal_key,
    expectedLifecycle: lifecycle,
    progressLabel: "正在解析原始图像并加载 ComfyUI 工作流…",
    suppressErrors: true,
  });
  if (result.status === "success") {
    assetWorkflowImportSelectedWorkflowId = result.workflowId || "";
    return result;
  }
  if (result.status === "unknown") {
    showToast("工作流创建结果未知，请先检查工作流列表；系统不会自动重试", true);
  } else if (result.status === "failed") {
    showToast(result.error?.message || "图像中的工作流解析失败", true);
  }
  return result;
}

async function consumeComfyAssetWorkflowImport(lifecycle) {
  const url = new URL(window.location.href);
  const assetId = url.searchParams.get("import_asset_id");
  const nonce = url.searchParams.get("import_nonce");
  if (!assetId && !nonce) return { handled: false, status: "none" };

  let pending;
  let consumed;
  try {
    const pendingRaw = window.sessionStorage.getItem(ASSET_WORKFLOW_IMPORT_STORAGE_KEY);
    const consumedRaw = window.sessionStorage.getItem(ASSET_WORKFLOW_IMPORT_CONSUMED_STORAGE_KEY);
    pending = pendingRaw ? JSON.parse(pendingRaw) : null;
    consumed = consumedRaw ? JSON.parse(consumedRaw) : [];
  } catch (_) {
    clearAssetWorkflowImportQuery();
    return assetWorkflowImportFailure("导入会话状态不可读取，已安全停止导入");
  }

  const validAssetId = typeof assetId === "string" && assetId.length > 0 && assetId.length <= 200 && !/[\u0000-\u001f\u007f]/.test(assetId);
  const validNonce = typeof nonce === "string" && /^[a-f0-9-]{24,80}$/i.test(nonce);
  const principalKey = workflowAssetImportPrincipalKey();
  const validPending = pending && pending.nonce === nonce && pending.asset_id === assetId
    && pending.principal_key === principalKey && Number.isFinite(pending.expires_at)
    && pending.expires_at >= Date.now() && pending.expires_at <= Date.now() + ASSET_WORKFLOW_IMPORT_MAX_AGE_MS + 30_000;
  if (!validAssetId || !validNonce || !validPending || !Array.isArray(consumed) || consumed.includes(nonce)) {
    clearAssetWorkflowImportQuery();
    try {
      if (pending?.nonce === nonce) window.sessionStorage.removeItem(ASSET_WORKFLOW_IMPORT_STORAGE_KEY);
    } catch (_) {}
    return assetWorkflowImportFailure("工作流导入请求已失效或与当前登录身份不匹配，请从资产详情重新发起");
  }
  if (!window.GWAuthGate?.isAuthenticated() || !principalKey || lifecycle !== lifecycleAbortController) {
    clearAssetWorkflowImportQuery();
    return assetWorkflowImportFailure("登录状态已变化，未读取原始图像");
  }
  if (assetWorkflowImportInFlight) return { handled: true, status: "in-flight" };

  assetWorkflowImportInFlight = nonce;
  try {
    const nextConsumed = [...consumed.filter(value => typeof value === "string"), nonce].slice(-32);
    window.sessionStorage.setItem(ASSET_WORKFLOW_IMPORT_CONSUMED_STORAGE_KEY, JSON.stringify(nextConsumed));
    if (!JSON.parse(window.sessionStorage.getItem(ASSET_WORKFLOW_IMPORT_CONSUMED_STORAGE_KEY) || "[]").includes(nonce)) {
      throw new Error("一次性导入状态无法保存");
    }
    window.sessionStorage.removeItem(ASSET_WORKFLOW_IMPORT_STORAGE_KEY);
    if (!clearAssetWorkflowImportQuery()) throw new Error("无法清理导入参数");
  } catch (_) {
    assetWorkflowImportInFlight = null;
    clearAssetWorkflowImportQuery();
    return assetWorkflowImportFailure("无法安全记录一次性导入状态，已停止导入");
  }

  try {
    const result = await importComfyAssetWorkflow(pending, lifecycle);
    if (result.status === "success") return { handled: true, ...result };
    if (result.status === "unknown") return { handled: true, ...result };
    if (result.status === "cancelled") return { handled: true, status: "cancelled" };
    return assetWorkflowImportFailure(result.error?.message || "图像中的工作流无法加载");
  } finally {
    if (assetWorkflowImportInFlight === nonce) assetWorkflowImportInFlight = null;
  }
}

async function selectInitialWorkflow(lifecycle) {
  const assetImport = await consumeComfyAssetWorkflowImport(lifecycle);
  if (!window.GWAuthGate?.isAuthenticated() || lifecycle !== lifecycleAbortController) return;
  if (assetImport.status === "success" || !state.workflows.length) return;
  const requested = window.location ? new URL(window.location.href).searchParams.get('id') : null;
  const sticky = assetWorkflowImportSelectedWorkflowId && state.workflows.some(item => item.workflow_id === assetWorkflowImportSelectedWorkflowId)
    ? assetWorkflowImportSelectedWorkflowId : null;
  const nextWorkflow = sticky || requested || state.workflows[0].workflow_id;
  if (state.currentWorkflow?.workflow_id !== nextWorkflow) await selectWorkflow(nextWorkflow);
}

/* ==================== 工作流页顶栏项目窄切换 ==================== */
/**
 * workflow.html 顶栏左右箭头维持 WorkbenchWorkshop.prevProject/nextProject 绑定
 * （保持顶栏既有绑定文案不改写），但本页不装载影视工坊控制器，直接打开时
 * 箭头调用落空。此处给出同语义的页面级窄实现：切换在真实项目目录
 * （/api/asset-registry/projects）内循环，成功后写回地址栏 project_id、本地记忆
 * （workspace_project_id/workspace_project_name）、顶栏项目名与项目上下文徽标；
 * 目录读取失败或真实项目不足两个时给出明确提示，不静默无动作。
 * 本页经画布入口携带 canvas_id/project_id 等参数进入时，画布归属原项目——
 * 切换项目须同时清除 canvas_id/canvas_version/project_version，防止把另一项目
 * 的画布上下文混入新项目；settleWorkflowProjectContext/requireProjectContext
 * 的既有校验语义保持不变（本段不改写二者）。
 */

let workflowProjectSwitchInFlight = false;

function workflowProjectDirectory() {
  return (typeof window !== 'undefined' && window.GW?.apiFetch ? window.GW.apiFetch : fetch)("/api/asset-registry/projects?archived=false", { credentials: "same-origin" }).then(async (response) => {
    if (!response || !response.ok) throw new Error("PROJECT_DIRECTORY_UNAVAILABLE");
    const payload = await response.json();
    const list = Array.isArray(payload?.projects) ? payload.projects : [];
    return list
      .filter((item) => item && !item.archived_at && !item.deleted_at)
      .map((item) => ({
        id: String(item.project_id || item.id || "").trim(),
        name: String(item.name || item.project_name || "").trim(),
      }))
      .filter((item) => item.id);
  });
}

function currentWorkflowProjectId() {
  try {
    const fromUrl = String(new URLSearchParams(window.location.search).get("project_id") || "").trim();
    if (fromUrl) return fromUrl;
  } catch (_) { /* URL 读取失败时退回本地记忆 */ }
  try {
    return String(localStorage.getItem("workspace_project_id") || "").trim();
  } catch (_) {
    return "";
  }
}

function applyWorkflowProjectSelection(project) {
  try {
    const url = new URL(window.location.href);
    url.searchParams.set("project_id", project.id);
    // 画布与版本参数归属原项目上下文，切换项目后必须一并清除以防跨项目混用。
    url.searchParams.delete("canvas_id");
    url.searchParams.delete("canvas_version");
    url.searchParams.delete("project_version");
    window.history.replaceState({}, "", url.toString());
  } catch (_) { /* 地址栏写失败不阻断选择，本地记忆仍会记录 */ }
  try {
    localStorage.setItem("workspace_project_id", project.id);
    if (project.name) localStorage.setItem("workspace_project_name", project.name);
  } catch (_) { /* 本地记忆写失败不阻断页面标题与徽标更新 */ }
  // #workshopProjectTitle 位于顶栏 <header>（workflow.html L85），在 workbenchRoot
  // （<main id=workflowWorkbench>，L210）之外，wfGet 只查 root 内会恒为 null（QA 真实
  // 浏览器刀口测诊出此根因）；与 workbench-shell.js 对同一元素的写入先例一致，改用
  // document.getElementById 全局查找。
  const title = document.getElementById("workshopProjectTitle");
  if (title) {
    const rawLabel = String(project.name || project.id || "").trim();
    const cleanLabel = rawLabel.replace(/^《+|》+$/g, "").trim();
    title.textContent = cleanLabel ? `《${cleanLabel}》· 工作流` : "工作流";
  }
  renderProjectContextBadge();
}

async function switchAdjacentWorkflowProject(direction) {
  if (workflowProjectSwitchInFlight) return; // 快速重复点击：丢弃后到者，避免乱序写回
  workflowProjectSwitchInFlight = true;
  let projects;
  try {
    projects = await workflowProjectDirectory();
  } catch (_) {
    showToast("项目目录读取失败，请刷新后重试。", true);
    return;
  } finally {
    workflowProjectSwitchInFlight = false;
  }
  if (projects.length < 2) {
    showToast(projects.length === 1 ? "仅有 1 个可切换项目，无法切换。" : "暂无可切换项目。", true);
    return;
  }
  const step = direction < 0 ? -1 : 1;
  let index = projects.findIndex((item) => item.id === currentWorkflowProjectId());
  if (index < 0) index = step > 0 ? -1 : 0; // 当前项目不在目录内（未记忆/已失效）：确定性地进入目录
  const target = projects[(index + step + projects.length) % projects.length];
  if (!target || target.id === currentWorkflowProjectId()) {
    showToast("暂无可切换项目。", true);
    return;
  }
  applyWorkflowProjectSelection(target);
}

// 页面级窄命名空间：仅供本页顶栏箭头绑定使用（见 workflow.html L84/L94）。

Object.assign(_gwWorkflowRegistry, { settleWorkflowProjectContext, renderProjectContextBadge, consumeComfyAssetWorkflowImport, selectInitialWorkflow, switchAdjacentWorkflowProject });
