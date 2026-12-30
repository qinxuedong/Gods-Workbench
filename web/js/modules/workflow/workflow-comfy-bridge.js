// -*- coding: utf-8 -*-
/** 剪贴板链接解析、文件上传、定义补全与本地 ComfyUI 桥接同步。 */

async function fetchClipboardSnapshot() {
  let browserText = "";
  try {
    if (navigator.clipboard && navigator.clipboard.readText) {
      browserText = (await navigator.clipboard.readText())?.trim() || "";
      if (browserText) recordClipboardHistory(browserText);
    }
  } catch (_) {}

  let serverData = { latest: null, items: [] };
  try {
    const clipUrl = browserText
      ? `/api/god_workflow/clipboard?text=${encodeURIComponent(browserText)}`
      : "/api/god_workflow/clipboard";
    serverData = await apiFetch(clipUrl);
    if (serverData?.latest?.text) {
      recordClipboardHistory(serverData.latest.text);
    }
    for (const it of serverData?.items || []) {
      if (it?.text) recordClipboardHistory(it.text);
    }
  } catch (_) {}

  const latestText = browserText || serverData?.latest?.text || "";
  return { latestText, browserText, serverItems: serverData?.items || [] };
}

async function openClipboardModal() {
  const modal = wfGet("clipboardModal");
  if (!modal) return;
  modal.classList.add("open");
  await renderClipboardModalList();
}

async function renderClipboardModalList() {
  const container = wfGet("clipboardListContainer");
  if (!container) return;
  container.innerHTML = `<div style="padding:14px;text-align:center;">正在读取剪贴板最近复制内容...</div>`;

  const { latestText } = await fetchClipboardSnapshot();
  const merged = [];
  const seen = new Set();

  for (const raw of [latestText, ...state.clipboardHistory]) {
    const t = String(raw || "").trim();
    if (!t || seen.has(t)) continue;
    seen.add(t);
    const isLib = /liblib\.(art|tv|ai)|opencomfy=workflowdata-/i.test(t);
    merged.push({
      text: t,
      isRh: isLikelyRhLink(t),
      isLib,
      isLatest: t === latestText && !!latestText,
    });
  }

  if (merged.length === 0) {
    container.innerHTML = `
      <div class="hw-bay-row" style="text-align:center;padding:18px;">
        <div>当前剪贴板为空。请先复制 RunningHub / Liblib 链接或工作流 JSON，然后点击上方「🔄 刷新读取剪贴板」或直接按 Ctrl+V。</div>
      </div>
    `;
    return;
  }

  container.innerHTML = merged
    .map(
      (item, idx) => `
      <div class="clipboard-item-row" data-clip-idx="${idx}">
        <div class="clipboard-item-meta">
          <div class="clipboard-item-tag">
            ${item.isLatest ? "● [当前剪贴板最新内容] " : ""}${
        item.isLib ? "🔗 LiblibAI 工作流链接" : item.isRh ? "🔗 工作流链接 / JSON" : "📄 最近复制文本"
      }
          </div>
          <div class="clipboard-item-text">${escapeHtml(item.text.slice(0, 280))}</div>
        </div>
        <button type="button" class="hw-btn hw-btn-gold btn-size-sm">
          <span>⚡ 选择并解析</span>
        </button>
      </div>
    `
    )
    .join("");

  container.querySelectorAll(".clipboard-item-row").forEach((rowEl) => {
    rowEl.addEventListener("click", () => {
      const idx = Number(rowEl.getAttribute("data-clip-idx"));
      const chosen = merged[idx];
      if (!chosen) return;
      rowEl.classList.add("active");
      closeWorkflowSurface("clipboardModal");
      handleParseLink(chosen.text);
    });
  });
}

function showPublicWorkflowPreview(preview) {
  const modal = wfGet('publicWorkflowPreviewModal');
  const body = wfGet('publicWorkflowPreviewBody');
  if (!modal || !body) return;
  const list = (values) => (Array.isArray(values) && values.length)
    ? `<ul>${values.map(value => `<li>${escapeHtml(String(value))}</li>`).join('')}</ul>`
    : '<p>公开详情未提供</p>';
  body.innerHTML = `
    <h3>${escapeHtml(preview.name || 'RunningHub 公开信息')}</h3>
    <p class="public-preview-notice">${escapeHtml(preview.message || '缺少原始拓扑，不能执行或导出为工作流。')}</p>
    <p>工作流 ID：${escapeHtml(preview.workflow_id || '')}</p>
    <section><h4>节点类型清单（${preview.node_types?.length || 0} 种）</h4>
      <p>类型清单不代表节点实例或连接关系。</p>${list(preview.node_types)}</section>
    <section><h4>模型清单（${preview.models?.length || 0} 项）</h4>${list(preview.models)}</section>`;
  // 解析期间按钮被禁用，需保留控件引用，关闭时再返回已恢复的按钮。
  modal._workflowReturnFocus = wfGet('btnParseLink');
  modal.classList.add('open');
}

async function readClipboardWorkflowImage() {
  // 只读取图片原有的二进制元数据；图片内容不用于推测工作流。
  try {
    if (!navigator.clipboard?.read) return null;
    for (const item of await navigator.clipboard.read()) {
      const type = item.types.find(value => value === 'image/png' || value === 'image/webp');
      if (type) return new File([await item.getType(type)], `clipboard-workflow.${type === 'image/png' ? 'png' : 'webp'}`, { type });
    }
  } catch (_) {}
  return null;
}

async function handleParseLink(rawLink) {
  const principalKey = state.authPrincipalKey;
  let text = String(rawLink ?? "").trim();

  if (!text) {
    const { latestText, browserText } = await fetchClipboardSnapshot();
    if (browserText && isLikelyRhLink(browserText)) {
      text = browserText;
    } else {
      const image = await readClipboardWorkflowImage();
      if (image) { await handleUploadFile(image); return; }
      if (latestText && isLikelyRhLink(latestText)) {
        text = latestText;
      } else {
      showToast(
        "剪贴板未检测到工作流链接、JSON 或带工作流的 PNG/WebP 图片",
        true,
        "📋 打开剪贴板",
        () => openClipboardModal()
      );
      await openClipboardModal();
      return;
      }
    }
  }

  recordClipboardHistory(text);

  const btn = wfGet("btnParseLink");
  const origText = btn ? btn.innerHTML : "";
  if (btn) {
    btn.disabled = true;
    btn.setAttribute?.("aria-busy", "true");
    btn.innerHTML = `<span>⏳ 正在解析...</span>`;
  }

  try {
    const sourceContext = typeof executionSourceContext === 'function' ? executionSourceContext() : {};
    const parsePayload = {
      url_or_text: text,
      folder_id: state.activeFolderId || "parsed_default",
    };
    if (sourceContext && Object.keys(sourceContext).length) {
      parsePayload.source_context = sourceContext;
    }
    const wf = await apiFetch("/api/god_workflow/parse-link", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(parsePayload),
    });
    if (principalKey !== state.authPrincipalKey || !window.GWAuthGate?.isAuthenticated()) return;
    if (wf.public_preview) {
      showPublicWorkflowPreview(wf.public_preview);
      return;
    }
    if (wf.folder_id) {
      state.collapsedFolders.delete(wf.folder_id);
      state.activeFolderId = wf.folder_id;
    }
    await refreshWorkflowList();
    if (principalKey !== state.authPrincipalKey || !window.GWAuthGate?.isAuthenticated()) return;
    setCurrentWorkflow(normalizeMatureWorkflow(wf));
    if (wf.split_group_count && wf.split_group_count > 1) {
      showToast(
        `✨ 检测到多工作流合集，已自动拆解为 ${wf.split_group_count} 个独立子工作流并归入专属目录！`
      );
    } else {
      showToast(`已成功解析工作流「${wf.name}」(${wf.nodes.length} 节点)`);
    }
    if (wf.needs_definition_resolution) await offerDefinitionResolution(wf);
  } catch (err) {
    showToast(err.message, true, "📋 打开剪贴板", () => openClipboardModal());
  } finally {
    if (btn) {
      btn.disabled = false;
      btn.setAttribute?.("aria-busy", "false");
      btn.innerHTML = origText;
    }
  }
}

async function handleUploadFile(file, options = {}) {
  if (!file) return { status: "failed", error: new Error("未提供待解析文件") };
  const principalKey = options.expectedPrincipalKey || state.authPrincipalKey;
  const expectedLifecycle = options.expectedLifecycle || null;
  const isActive = () => principalKey === state.authPrincipalKey && window.GWAuthGate?.isAuthenticated() && (!expectedLifecycle || expectedLifecycle === lifecycleAbortController);
  if (!isActive()) return { status: "cancelled" };
  const formData = new FormData(); formData.append("file", file); formData.append("folder_id", state.activeFolderId || "parsed_default");
  let submitted = false, wf = null;
  try {
    const sourceContext = typeof executionSourceContext === 'function' ? executionSourceContext() : {};
    if (sourceContext && Object.keys(sourceContext).length) formData.append("source_context", JSON.stringify(sourceContext));
    showToast(options.progressLabel || `正在解析本地文件 ${file.name}...`);
    wf = await apiFetch("/api/god_workflow/parse-upload", { method: "POST", body: formData, ...(expectedLifecycle?.signal ? { signal: expectedLifecycle.signal } : {}), onRequestStart: () => { submitted = true; } });
    if (!wf?.workflow_id) throw Object.assign(new Error("解析接口未返回工作流编号"), { outcomeUnknown: true });
    if (!isActive()) return { status: "unknown", workflowId: wf.workflow_id };
    if (wf.folder_id) { state.collapsedFolders.delete(wf.folder_id); state.activeFolderId = wf.folder_id; }
    setCurrentWorkflow(normalizeMatureWorkflow(wf)); await refreshWorkflowList();
    if (!isActive()) return { status: "unknown", workflowId: wf.workflow_id };
    if (wf.split_group_count && wf.split_group_count > 1) showToast(`✨ 检测到本地多工作流合集，已自动拆解为 ${wf.split_group_count} 个独立子工作流并归入专属目录！`);
    else showToast(`本地工作流「${wf.name}」解析完成 (${wf.nodes.length} 节点)！`);
    if (wf.needs_definition_resolution) await offerDefinitionResolution(wf);
    return { status: "success", workflowId: wf.workflow_id };
  } catch (err) {
    if (wf?.workflow_id && isActive()) return { status: "success", workflowId: wf.workflow_id, warning: err };
    const unknown = submitted && (err?.outcomeUnknown || !Number.isInteger(err?.status) || err.status >= 500 || !isActive());
    if (isActive() && !options.suppressErrors) showToast(err.message, true);
    return { status: unknown ? "unknown" : "failed", error: err };
  }
}

async function offerDefinitionResolution(wf) {
      state.pendingDefinitionWorkflow = { workflow_id: wf.workflow_id, principalKey: state.authPrincipalKey,
        window: null, reservedBlank: false };
      showToast('原 JSON 已保留，内部适配仍缺节点定义；可启动 CF 补齐，页面解析仅作最后补救', false, '启动 CF 后继续', () => {
        const pending = state.pendingDefinitionWorkflow;
        if (!pending || pending.principalKey !== state.authPrincipalKey || !window.GWAuthGate?.isAuthenticated()) return;
        if (!pending.window || pending.window.closed) {
          pending.window = window.open('', 'RH_Auto_ComfyUI_Tab');
          try { pending.reservedBlank = pending.window?.location.href === 'about:blank'; } catch (_) {}
        }
        if (window.WorkbenchComfy?.getStatus() !== 'online') window.WorkbenchComfy.start();
        else resumeDefinitionResolution();
      });
      await resumeDefinitionResolution();
}

async function resumeDefinitionResolution() {
  const pending = state.pendingDefinitionWorkflow;
  if (!pending || pending.checking || pending.principalKey !== state.authPrincipalKey || !window.GWAuthGate?.isAuthenticated()
      || state.currentWorkflow?.workflow_id !== pending.workflow_id) return;
  pending.checking = true;
  try {
    const control = await apiFetch('/api/god_workflow/comfy-control');
    if (state.pendingDefinitionWorkflow !== pending || pending.principalKey !== state.authPrincipalKey
        || state.currentWorkflow?.workflow_id !== pending.workflow_id || !control.highlight) return;
    await flushWorkflowParams(pending.workflow_id);
    if (state.currentWorkflow?.workflow_id !== pending.workflow_id || pending.principalKey !== state.authPrincipalKey) return;
    const internal = await apiFetch(`/api/god_workflow/item/${encodeURIComponent(pending.workflow_id)}/resolve-definitions`, {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ expected_version: state.currentWorkflow.revision ?? state.currentWorkflow.version }),
    });
    if (state.pendingDefinitionWorkflow !== pending || pending.principalKey !== state.authPrincipalKey
        || state.currentWorkflow?.workflow_id !== pending.workflow_id) return;
    setCurrentWorkflow(normalizeMatureWorkflow(internal.workflow), { autoFit: false });
    // 从等待队列移除后仅尝试一次；失败由用户明确重试，不重复打开/回传。
    state.pendingDefinitionWorkflow = null;
    if (!internal.needs_definition_resolution) {
      if (pending.reservedBlank) { try { pending.window?.close(); } catch (_) {} }
      showToast('工作台已补齐真实节点定义，可继续工作');
      return;
    }
    await handleOpenInComfyUi({ reservedWindow: pending.window, reservedBlank: pending.reservedBlank });
  } catch (error) { showToast(`定义补齐等待失败：${error.message}`, true); }
  finally { pending.checking = false; }
}

/**
 * 上报 ComfyUI 页面适配冲突，引导用户升级或手动解决。
 * @param {Error} err - 包含 detail 的 409 错误
 * @param {Function|null} retry - 升级重试回调（upgradable 时使用），传 null 强制不给升级按钮
 * @returns {string} 'upgradable' 或 'manual'
 */
function reportComfyAdapterConflict(err, retry) {
  const detail = err.detail || {};
  const installed = detail.installed_version || 'unknown';
  const required = detail.required_version || '?';
  const hint = detail.fix_hint || err.message;
  const message = `${hint}（已安装版本：${installed}，需要版本：${required}）`;

  if (detail.upgradable === true && retry !== null) {
    showToast(message, true, '升级适配', retry);
    return 'upgradable';
  }
  showToast(message, true);
  return 'manual';
}

/**
 * 顶部工具栏「导入 ComfyUI」：
 * 1. 连接右上角 CF 已启动并就绪的本地 ComfyUI，不隐式启停服务；
 * 2. 按固定 ID 匹配已有工作流（不产生 工作流(1)、工作流(2) 等重复副本）；
 * 3. 若已打开 ComfyUI 标签页且桥接插件在线，直接复用该标签页页内切换对应工作流，不重复打开多个浏览器标签页。
 */
async function handleOpenInComfyUi(options = {}) {
  if (!window.GWAuthGate?.isAuthenticated()) { showToast('请先登录神工坊，再导入 ComfyUI', true); return; }
  const wf = state.currentWorkflow;
  if (!wf?.workflow_id) { showToast('请先选择或解析一个工作流，再导入 ComfyUI', true); return; }
  const btn = wfGet("btnImportComfyUi");
  if (btn?.disabled) return;
  const url = `/api/god_workflow/open-in-comfy/${encodeURIComponent(wf.workflow_id)}`;

  const origHtml = btn ? btn.innerHTML : "";
  if (btn) {
    btn.disabled = true;
    btn.setAttribute?.("aria-busy", "true");
    btn.innerHTML = `<span>正在导入...</span>`;
  }

  showToast(`正在导入 ComfyUI 工作流「${wf.name}」...`);

  const principalKey = state.authPrincipalKey;
  let win = options.reservedWindow && !options.reservedWindow.closed ? options.reservedWindow :
    state.comfyWindowRef && !state.comfyWindowRef.closed ? state.comfyWindowRef : null;
  let reservedBlank = Boolean(options.reservedBlank);
  try {
    // 点击当下预留窗口，避免异步请求结束后被浏览器拦截；不清空已有宿主图。
    if (!win) {
      win = window.open('', "RH_Auto_ComfyUI_Tab");
      try { reservedBlank = Boolean(win && win.location.href === 'about:blank'); } catch (_) {}
    }
    if (wf) await flushWorkflowParams(wf.workflow_id);
    if (state.authPrincipalKey !== principalKey || !window.GWAuthGate?.isAuthenticated() || state.currentWorkflow?.workflow_id !== wf.workflow_id) throw new Error('登录状态或选定工作流已变化，请重新导入');

    // 构建请求选项：options.adapterUpgrade 为 true 时携带 JSON body {"adapter_upgrade": true}
    const requestOptions = { method: "POST" };
    if (options.adapterUpgrade === true) {
      requestOptions.headers = { 'Content-Type': 'application/json' };
      requestOptions.body = JSON.stringify({ adapter_upgrade: true });
    }
    const res = await apiFetch(url, requestOptions);
    if (state.authPrincipalKey !== principalKey || !window.GWAuthGate?.isAuthenticated() || state.currentWorkflow?.workflow_id !== wf.workflow_id) throw new Error('登录状态或选定工作流已变化，请重新导入');
    const bridgeUrl = new URL(res.open_url);
    const nonce = crypto.randomUUID();
    bridgeUrl.searchParams.set('gw_nonce', nonce);
    bridgeUrl.searchParams.set('gw_origin', window.location.origin);
    const openUrl = bridgeUrl.href;
    clearTimeout(state.comfyBridgeSession?.loadTimer);
    state.comfyBridgeSession = wf ? { nonce, origin: bridgeUrl.origin, workflow_id: wf.workflow_id,
      expected_version: res.expected_version, graph: res.workflow_graph, window: win,
      principalKey, format: res.workflow_format || 'native', resolveDefinitions: res.resolve_definitions === true,
      expires: Date.now() + 30 * 60 * 1000 } : null;
    const session = state.comfyBridgeSession;
    const watchLoad = () => {
      clearTimeout(session.loadTimer);
      session.loadTimer = setTimeout(() => {
        if (state.comfyBridgeSession !== session || session.connected || session.principalKey !== state.authPrincipalKey || !window.GWAuthGate?.isAuthenticated()) return;
        showToast('未收到 ComfyUI 载入回执，请核对宿主画布、页面适配是否加载及缺失节点', true);
      }, 30000);
    };
    if (win && !win.closed) {
      state.comfyWindowRef = win;
      // 先建立消息会话，再导航，确保扩展初始化时能收到载入指令。
      win.location.href = openUrl;
      reservedBlank = false;
      watchLoad();
      try { win.focus(); } catch (_) {}
    } else win = null;

    if (wf && wf.workflow_id) {
      try {
        const refreshedWf = await apiFetch(`/api/god_workflow/item/${encodeURIComponent(wf.workflow_id)}`);
        if (state.authPrincipalKey !== principalKey || !window.GWAuthGate?.isAuthenticated()
            || state.comfyBridgeSession !== session || state.currentWorkflow?.workflow_id !== wf.workflow_id) return;
        setCurrentWorkflow(normalizeMatureWorkflow(refreshedWf), { autoFit: false });
      } catch (_) {}
    }

    // 升级了页面适配脚本：并入同一条提示（单条 toast 会被后续提示覆盖），提醒刷新 ComfyUI 页面。
    const upgradeNote = res.browser_adapter?.upgraded === true
      ? `页面适配已升级到 v${res.browser_adapter.adapter_version}，请刷新 ComfyUI 页面以加载新脚本；` : '';
    const toastMsg = upgradeNote + (win ? `已打开 ComfyUI，正在等待工作流「${wf.name}」载入确认` : '浏览器阻止了 ComfyUI 窗口，请点击打开或允许弹窗');

    if (!session.connected) showToast(
      toastMsg,
      !win,
      win ? "" : "🖥️ 点击打开 ComfyUI",
      win
        ? null
        : () => {
            if (state.comfyBridgeSession !== session || session.principalKey !== state.authPrincipalKey || !window.GWAuthGate?.isAuthenticated()) return;
            session.window = window.open('', "RH_Auto_ComfyUI_Tab");
            if (session.window) {
              state.comfyWindowRef = session.window;
              session.window.location.href = openUrl;
              watchLoad();
            }
          }
    );
  } catch (err) {
    if (reservedBlank) { try { win.close(); } catch (_) {} }
    // 先判 409 COMFY_ADAPTER_CONFLICT，其余（含本地地址未配置或无法连接）交给 reportComfyHostError。
    // 409 COMFY_ADAPTER_CONFLICT 特殊处理：若 upgradable=true 提供升级按钮；本身已是升级重试则强制按 manual 展示
    if (err.status === 409 && err.code === 'COMFY_ADAPTER_CONFLICT') {
      if (options.adapterUpgrade === true) {
        // 升级重试本身若再次 409 COMFY_ADAPTER_CONFLICT，不给升级按钮（避免循环）
        reportComfyAdapterConflict(err, null);
      } else {
        reportComfyAdapterConflict(err, () => handleOpenInComfyUi({ adapterUpgrade: true }));
      }
    } else {
      reportComfyHostError(err);
    }
  } finally {
    if (btn) {
      btn.disabled = false;
      btn.setAttribute?.("aria-busy", "false");
      btn.innerHTML = origHtml;
    }
  }
}

/**
 * 本地 ComfyUI 入口的地址错误分流。
 * - 409 COMFY_HOST_NOT_CONFIGURED：提示「未配置」，按服务端 settings_path 跳到设置；
 *   settings_path 就是当前页时直接打开本页设置弹窗，否则站内导航过去。
 * - 503 COMFY_HOST_UNREACHABLE：提示「连不上」，引导用 CF 控件启动或检查地址。
 * 其余错误保持原有「导入 ComfyUI 失败」文案。
 */
function reportComfyHostError(err) {
  if (err?.status === 409 && err.code === 'COMFY_HOST_NOT_CONFIGURED') {
    showToast('未配置 ComfyUI 地址：请先在设置中填写本地 ComfyUI 服务地址', true, '前往设置', () => openComfyHostSettings(err.settings_path));
    return 'not_configured';
  }
  if (err?.status === 503 && err.code === 'COMFY_HOST_UNREACHABLE') {
    showToast(`连不上 ComfyUI：${err.message || '已配置地址无法连接'}`, true);
    return 'unreachable';
  }
  showToast(`导入 ComfyUI 失败：${err?.message}`, true);
  return 'other';
}

function openComfyHostSettings(settingsPath) {
  const target = settingsPath || '/static/pages/workflow.html';
  let samePage = false;
  try { samePage = new URL(target, window.location.href).pathname === window.location.pathname; } catch (_) {}
  const opener = wfGet('btnOpenSettings');
  if (samePage && opener) { opener.click(); return 'modal'; }
  window.location.href = target;
  return 'navigate';
}

/**
 * 核对服务端文档版本；版本变化本身不证明来自 ComfyUI，编辑草稿优先保留。
 */
async function checkComfySavedSyncOnce() {
  if (!window.GWAuthGate?.isAuthenticated()) return;
  await resumeDefinitionResolution();
  const selected = state.currentWorkflow;
  const hasDraft = () => {
    const entry = selected && state.parameterSaves.get(selected.workflow_id);
    return Boolean(entry && (entry.running || entry.pending.size || entry.positions.size));
  };
  try {
    const res = await apiFetch("/api/god_workflow/comfy-bridge/sync-status");
    const revisions = res?.revisions || {};
    const syncedNow = new Set(res?.synced_now || []);

    let currentUpdated = false;
    let updatedWfId = null;

    for (const [wfId, revNum] of Object.entries(revisions)) {
      const rev = Number(revNum || 0);
      const prev = state.syncRevisions[wfId];
      if (selected?.workflow_id === wfId && hasDraft()) continue;
      state.syncRevisions[wfId] = rev;
      if ((prev !== undefined && rev > prev) || syncedNow.has(wfId)) {
        updatedWfId = wfId;
        if (state.currentWorkflow?.workflow_id === wfId) {
          currentUpdated = true;
        }
      }
    }

    if (updatedWfId) {
      await refreshWorkflowList();
      if (currentUpdated && state.currentWorkflow === selected && !hasDraft()) {
        const latestWf = await apiFetch(
          `/api/god_workflow/item/${encodeURIComponent(selected.workflow_id)}`
        );
        if (state.currentWorkflow !== selected || hasDraft() || Number(selected.version) >= Number(latestWf.version)) return;
        setCurrentWorkflow(latestWf, { autoFit: false });
        showToast(
          `工作流版本已更新：「${latestWf.name}」(#${latestWf.workflow_id})`
        );
      }
    }
  } catch (_) {}
}

function startComfySyncWatcher() {
  clearInterval(state.comfySyncTimer);
  if (!window.GWAuthGate?.isAuthenticated()) return;
  if (window.GWAuthGate?.paused?.has('workflow')) return;
  checkComfySavedSyncOnce();
  state.comfySyncTimer = setInterval(checkComfySavedSyncOnce, 2500);
}


Object.assign(_gwWorkflowRegistry, { fetchClipboardSnapshot, openClipboardModal, renderClipboardModalList, handleParseLink, handleUploadFile, handleOpenInComfyUi, checkComfySavedSyncOnce, startComfySyncWatcher });
