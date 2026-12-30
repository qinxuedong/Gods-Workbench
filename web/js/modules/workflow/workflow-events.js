// -*- coding: utf-8 -*-
/** 工作流工作台 DOM 事件绑定与桥接消息监听。 */

function bindEvents() {
  listen(window, 'message', async event => {
    const session = state.comfyBridgeSession;
    if (!session || event.source !== session.window || event.origin !== session.origin || event.data?.nonce !== session.nonce ||
        session.principalKey !== state.authPrincipalKey || !window.GWAuthGate?.isAuthenticated() || Date.now() > session.expires) return;
    const send = value => session.window.postMessage({ ...value, nonce: session.nonce }, session.origin);
    if (event.data.kind === 'gw-comfy-ready') {
      send({ kind: 'gw-comfy-load', workflow_id: session.workflow_id, expected_version: session.expected_version,
        graph: session.graph, format: session.format, resolve_definitions: session.resolveDefinitions });
    } else if (event.data.kind === 'gw-comfy-loaded' && event.data.workflow_id === session.workflow_id) {
      clearTimeout(session.loadTimer);
      session.connected = true; showToast('ComfyUI 已确认加载工作流，可在宿主中回存');
    } else if (event.data.kind === 'gw-comfy-error') {
      clearTimeout(session.loadTimer);
      showToast(event.data.message || 'ComfyUI 加载失败', true);
    } else if (['gw-comfy-save', 'gw-comfy-resolved'].includes(event.data.kind) && event.data.workflow_id === session.workflow_id && !session.saving) {
      const automatic = event.data.kind === 'gw-comfy-resolved';
      if (automatic && (!session.resolveDefinitions || session.resolutionHandled)) return;
      if (automatic) session.resolutionHandled = true;
      session.saving = true;
      try {
        if (event.data.expected_version !== session.expected_version) throw new Error('宿主保存版本不一致');
        const draft = state.parameterSaves.get(session.workflow_id);
        if (automatic && (draft?.running || draft?.pending.size || draft?.positions.size)) throw new Error('工作台有未保存编辑，请保存后重新导入解析');
        const result = await apiFetch('/api/god_workflow/comfy-bridge/sync-saved', { method: 'POST',
          headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ workflow_id: session.workflow_id,
            expected_version: session.expected_version, workflow: event.data.graph,
            resolve_definitions: automatic || Boolean(event.data.api_prompt),
            api_prompt: event.data.api_prompt, field_maps: event.data.field_maps, virtual_node_ids: event.data.virtual_node_ids }) });
        if (state.comfyBridgeSession !== session || session.principalKey !== state.authPrincipalKey || !window.GWAuthGate?.isAuthenticated()) return;
        session.expected_version = result.version;
        send({ kind: 'gw-comfy-save-result', request_id: event.data.request_id, ok: true, version: result.version });
        if (state.currentWorkflow?.workflow_id === session.workflow_id) await selectWorkflow(session.workflow_id);
        if (automatic && state.comfyBridgeSession === session && session.principalKey === state.authPrincipalKey && window.GWAuthGate?.isAuthenticated()) showToast('ComfyUI 真实解析与定义补齐已回传，可继续工作');
      } catch (error) {
        if (state.comfyBridgeSession === session) {
          send({ kind: 'gw-comfy-save-result', request_id: event.data.request_id, ok: false });
          showToast(`ComfyUI 回存失败：${error.message}`, true);
        }
      } finally { session.saving = false; }
    }
  });
  // 左栏「工作流目录」、中栏「参数执行矩阵」与「本地 ComfyUI 诊断」三列统一折叠/展开事件绑定
  wfGet("btnCollapseLeftCol")?.addEventListener("click", (e) => {
    e.stopPropagation();
    toggleLeftColumnCollapse(true);
  });
  wfGet("btnExpandLeftCol")?.addEventListener("click", (e) => {
    e.stopPropagation();
    toggleLeftColumnCollapse(false);
  });
  wfGet("leftCollapsedRail")?.addEventListener("click", () => {
    toggleLeftColumnCollapse(false);
  });

  wfGet("btnCollapseCenterCol")?.addEventListener("click", (e) => {
    e.stopPropagation();
    toggleCenterColumnCollapse(true);
  });
  wfGet("btnExpandCenterCol")?.addEventListener("click", (e) => {
    e.stopPropagation();
    toggleCenterColumnCollapse(false);
  });
  wfGet("centerCollapsedRail")?.addEventListener("click", () => {
    toggleCenterColumnCollapse(false);
  });

  wfGet("envCollapsedRail")?.addEventListener("click", () => {
    setEnvDrawerOpen(true);
  });

  // 顶部工作流标签栏最左侧「✕ 全部关闭」按钮与二次确认弹窗事件
  const closeAllModal = wfGet("closeAllConfirmModal");
  wfGet("btnCloseAllWorkflows")?.addEventListener("click", () => {
    if (state.openWorkflowIds.length === 0) {
      showToast("当前顶部已无打开的工作流标签");
      return;
    }
    const countEl = wfGet("closeAllCountNum");
    if (countEl) {
      countEl.textContent = String(state.openWorkflowIds.length);
    }
    closeAllModal?.classList.add("open");
  });
  wfGet("btnConfirmCloseAll")?.addEventListener("click", () => {
    closeWorkflowSurface("closeAllConfirmModal");
    closeAllOpenWorkflowTabs();
  });

  // 切回工作台窗口时立即检查 ComfyUI 保存更新
  listen(window, "focus", () => {
    checkComfySavedSyncOnce();
  });

  // 工作流名称右键菜单（重命名 / 删除）事件绑定
  wfGet('ctxEditNativeWorkflow')?.addEventListener('click', async event => {
    event.stopPropagation();
    const workflowId = state.contextMenuWfId;
    closeWorkflowContextMenu();
    if (!workflowId) return;
    try {
      if (state.currentWorkflow?.workflow_id !== workflowId) await selectWorkflow(workflowId);
      await handleOpenInComfyUi();
    } catch (error) { showToast(`原生工作流打开失败：${error.message}`, true); }
  });
  wfGet("ctxRenameWf")?.addEventListener("click", (e) => {
    e.stopPropagation();
    if (state.contextMenuWfId) {
      startInlineRenameWorkflow(state.contextMenuWfId);
    }
  });
  wfGet("ctxDeleteWf")?.addEventListener("click", (e) => {
    e.stopPropagation();
    if (state.contextMenuWfId) {
      handleDeleteWorkflow(state.contextMenuWfId);
    }
  });
  // 左侧工作流目录：新建文件夹内联栏控制
  const newFolderBar = wfGet("newFolderInlineBar");
  const inputNewFolder = wfGet("inputNewFolderName");
  wfGet("btnNewFolder")?.addEventListener("click", () => {
    if (!newFolderBar) return;
    const isHidden = newFolderBar.style.display === "none";
    newFolderBar.style.display = isHidden ? "flex" : "none";
    if (isHidden) inputNewFolder?.focus();
  });
  wfGet("btnConfirmNewFolder")?.addEventListener("click", handleCreateFolder);
  wfGet("btnCancelNewFolder")?.addEventListener("click", () => {
    if (newFolderBar) newFolderBar.style.display = "none";
    if (inputNewFolder) inputNewFolder.value = "";
  });
  inputNewFolder?.addEventListener("keydown", (e) => {
    if (e.key === "Enter") {
      e.preventDefault();
      handleCreateFolder();
    } else if (e.key === "Escape") {
      if (newFolderBar) newFolderBar.style.display = "none";
    }
  });

  // 中栏上行：节点下拉选择器（选择空值时取消选中）
  wfGet("selectedNodeSelect")?.addEventListener("change", (e) => {
    const nid = e.target.value;
    selectCanvasNode(nid || null);
  });

  // 顶栏「🔗 画布对接契约」预览与导出弹窗
  const contractModal = wfGet("contractModal");
  wfGet("btnOpenContractModal")?.addEventListener("click", openContractModal);
  wfGet("btnCopyContractJson")?.addEventListener("click", async () => {
    const text = wfGet("contractJsonPreview")?.textContent || "";
    try {
      await navigator.clipboard.writeText(text);
      showToast("已复制外部画布对接精简契约 JSON");
    } catch (_) {
      showToast("已选中契约文本，请按 Ctrl+C 复制");
    }
  });
  wfGet("btnDownloadContractJson")?.addEventListener("click", () => {
    if (!state.currentWorkflow) return;
    window.open(workflowExportUrl(state.currentWorkflow.workflow_id, "canvas_contract"), "_blank");
  });

  // 解析与本地导入分开；CF 启停由全站顶栏负责。
  wfGet("btnParseLink").addEventListener("click", () => handleParseLink());
  wfGet("btnImportComfyUi")?.addEventListener("click", () => handleOpenInComfyUi());

  // 节点媒体文件隐藏上传控件 & 素材库弹窗事件
  wfGet("nodeMediaUploadInput")?.addEventListener("change", (e) => {
    const file = e.target.files?.[0];
    if (file) handleNodeMediaFileSelected(file);
    e.target.value = "";
  });

  const assetModal = wfGet("assetLibraryModal");
  const onUploadInAssetModal = () => {
    const target = state.pendingMediaTarget || { nodeId: state.selectedNodeId, fieldName: "image", mediaMode: "image" };
    triggerLocalMediaUploadForNode(target.nodeId, target.fieldName, target.mediaMode);
  };
  wfGet("btnUploadNewAssetInModal")?.addEventListener("click", onUploadInAssetModal);
  wfGet("btnUploadInAssetModal")?.addEventListener("click", onUploadInAssetModal);
  wfQueryAll("#assetLibraryModal [data-asset-filter], #assetLibraryModal [data-filter]").forEach((btn) => {
    btn.addEventListener("click", () => {
      state.assetFilterType = btn.getAttribute("data-asset-filter") || btn.getAttribute("data-filter") || "all";
      wfQueryAll("#assetLibraryModal [data-asset-filter], #assetLibraryModal [data-filter]").forEach((b) => {
        b.classList.toggle("active", b === btn);
        b.setAttribute("aria-pressed", String(b === btn));
      });
      renderAssetLibraryGrid();
    });
  });

  // 第三行「📋 剪贴板」按钮与剪贴板选择弹窗控制
  const clipboardModal = wfGet("clipboardModal");
  wfGet("btnOpenClipboardModal")?.addEventListener("click", () => openClipboardModal());
  wfGet("btnRefreshClipboardList")?.addEventListener("click", () => renderClipboardModalList());

  listen(window, "paste", (e) => {
    const activeTag = document.activeElement?.tagName?.toLowerCase();
    if (activeTag === "input" || activeTag === "textarea") return;
    const pasted = (e.clipboardData?.getData("text") || "").trim();
    if (!pasted) return;
    recordClipboardHistory(pasted);
    if (isLikelyRhLink(pasted)) {
      closeWorkflowSurface("clipboardModal");
      handleParseLink(pasted);
    } else if (clipboardModal?.classList.contains("open")) {
      renderClipboardModalList();
    }
  });

  wfGet("btnUploadWorkflowFile")?.addEventListener("click", () => wfGet("localFileInput")?.click());
  wfGet("localFileInput").addEventListener("change", (e) => {
    const file = e.target.files?.[0];
    if (file) handleUploadFile(file);
    e.target.value = "";
  });

  // 本地 ComfyUI 诊断列折叠与展开（与前两列完全统一）
  wfGet("btnOpenEnvDrawer")?.addEventListener("click", (e) => {
    e.stopPropagation();
    setEnvDrawerOpen(true);
  });
  wfGet("btnCloseEnvDrawer")?.addEventListener("click", (e) => {
    e.stopPropagation();
    setEnvDrawerOpen(false);
  });

  const refreshDiffHandler = async (e) => {
    if (e) e.stopPropagation();
    setEnvDrawerOpen(true);
    if (!state.currentWorkflow) return;
    const workflowId = state.currentWorkflow.workflow_id;
    try {
      const wf = await apiFetch(
        `/api/god_workflow/compare-local/${encodeURIComponent(workflowId)}`,
        { method: "POST" }
      );
      // 诊断是独立报告，禁止把报告当工作流替换或改写画布。
      if (state.currentWorkflow?.workflow_id !== workflowId) return;
      state.currentWorkflow.env_diff = wf;
      renderEnvironmentDiff(state.currentWorkflow);
      showToast(wf.diagnostic_message || "诊断结果未知", wf.status !== "compared");
    } catch (err) {
      if (state.currentWorkflow?.workflow_id === workflowId) {
        state.currentWorkflow.env_diff = {status: "failed", diagnostic_message: err.message};
        renderEnvironmentDiff(state.currentWorkflow);
      }
      showToast(err.message, true);
    }
  };
  wfGet("btnRefreshDiff")?.addEventListener("click", refreshDiffHandler);
  wfGet("localComfyBadge")?.addEventListener("click", refreshDiffHandler);

  function nextWorkflowSeed() {
  if (globalThis.crypto?.getRandomValues) {
    const buffer = new Uint32Array(1);
    globalThis.crypto.getRandomValues(buffer);
    return (buffer[0] % 9000000000) + 100000;
  }
  const now = Date.now() % 9000000000;
  return now + 100000;
}


  wfGet("btnRandomizeSeeds")?.addEventListener("click", () => {
    const wf = state.currentWorkflow;
    if (!wf) return;
    const updates = [];
    for (const node of wf.nodes || []) {
      for (const w of node.widgets || []) {
        if (w.name.toLowerCase().includes("seed")) {
          const newSeed = nextWorkflowSeed();
          w.value = newSeed;
          updates.push({ node_id: node.node_id, field_name: w.name, value: newSeed });
        }
      }
    }
    for (const p of wf.actuator_params || []) {
      if (p.field_name.toLowerCase().includes("seed")) {
        const match = updates.find((u) => u.node_id === p.node_id && u.field_name === p.field_name);
        p.field_value = match ? match.value : nextWorkflowSeed();
      }
    }
    renderActuatorRack(wf);
    renderNodeCanvas(wf, false);
    if (updates.length > 0) {
      schedulePersistWorkflowParams(updates);
    }
    showToast(updates.length > 0 ? "已生成新的随机采样种子 (Seed)" : "当前工作流无可变 Seed 字段");
  });

  wfGet("btnTargetRH")?.addEventListener("click", () => setExecutionTarget("rh_cloud"));
  wfGet("btnTargetLocal")?.addEventListener("click", () => setExecutionTarget("local_comfy"));
  wfGet("btnExecuteWorkflow")?.addEventListener("click", handleExecuteWorkflow);

  wfGet("btnExportApiJson")?.addEventListener("click", () => {
    if (!state.currentWorkflow) return;
    window.open(workflowExportUrl(state.currentWorkflow.workflow_id, "api"), "_blank");
  });
  wfGet("btnExportNodeList")?.addEventListener("click", () => {
    if (!state.currentWorkflow) return;
    window.open(workflowExportUrl(state.currentWorkflow.workflow_id, "node_info_list"), "_blank");
  });

  wfGet("btnZoomIn")?.addEventListener("click", () => {
    state.zoom = Math.min(1.8, +(state.zoom + 0.1).toFixed(2));
    applyCanvasTransform();
  });
  wfGet("btnZoomOut")?.addEventListener("click", () => {
    state.zoom = Math.max(0.25, +(state.zoom - 0.1).toFixed(2));
    applyCanvasTransform();
  });
  wfGet("btnZoomFit")?.addEventListener("click", () => {
    autoFitCanvas(state.currentWorkflow);
  });
  wfGet("btnAutoLayout").addEventListener("click", autoLayoutCurrentNodes);

  const viewport = wfGet("canvasViewport");
  viewport.addEventListener("mousedown", (e) => {
    if (
      e.target.closest(".canvas-node") ||
      e.target.closest("#envDiffDrawer") ||
      e.target.closest("#btnOpenEnvDrawer")
    ) {
      return;
    }
    viewport.classList.add("dragging");
    const startClientX = e.clientX;
    const startClientY = e.clientY;
    const sx = e.clientX - state.panX;
    const sy = e.clientY - state.panY;
    const onMove = (ev) => {
      state.panX = ev.clientX - sx;
      state.panY = ev.clientY - sy;
      applyCanvasTransform();
    };
    const onUp = (ev) => {
      viewport.classList.remove("dragging");
      window.removeEventListener("mousemove", onMove);
      window.removeEventListener("mouseup", onUp);
      // 点击空白画布（未产生实质性平移拖拽）时，取消当前选中节点并停止连线流光
      if (Math.hypot(ev.clientX - startClientX, ev.clientY - startClientY) < 5) {
        if (state.selectedNodeId !== null) {
          selectCanvasNode(null);
        }
      }
    };
    listen(window, "mousemove", onMove);
    listen(window, "mouseup", onUp);
  });

  // 支持直接将本地任意 ComfyUI 工作流文件 (.json / .png / .webp) 拖拽到画布加载
  viewport.addEventListener("dragover", (e) => {
    if (e.dataTransfer?.types?.includes("Files")) {
      e.preventDefault();
    }
  });
  viewport.addEventListener("drop", (e) => {
    const file = e.dataTransfer?.files?.[0];
    if (file && /\.(json|png|webp)$/i.test(file.name)) {
      e.preventDefault();
      handleUploadFile(file);
    }
  });

  viewport.addEventListener(
    "wheel",
    (e) => {
      if (e.target.closest("#envDiffDrawer")) return;
      e.preventDefault();
      const delta = e.deltaY < 0 ? 0.08 : -0.08;
      state.zoom = Math.min(1.8, Math.max(0.25, +(state.zoom + delta).toFixed(2)));
      applyCanvasTransform();
    },
    { passive: false }
  );

  // 设置弹窗控制（现已移至左侧最底部）
  const settingsModal = wfGet("settingsModal");
  wfGet("btnOpenSettings")?.addEventListener("click", async () => {
    try {
      await loadSettingsState();
    } catch (err) {
      console.warn("加载设置状态失败:", err);
    }
    if (settingsModal) {
      delete settingsModal._workflowSettingsSaved;
      settingsModal._workflowSettingsValues = workflowSettingsValues(settingsModal);
      settingsModal.classList.add("open");
    }
  });
  wfGet("btnSaveSettings")?.addEventListener("click", async () => {
    const payload = {
      comfy_url: wfGet("inputComfyUrl")?.value?.trim() || "",
      comfy_root_dir: wfGet("inputComfyRootDir")?.value?.trim() || "",
      local_models_dir: wfGet("inputLocalModelsDir")?.value?.trim() || "",
    };
    for (const [field, inputId, clearId] of [
      ["rh_api_key", "inputRhApiKey", "clearRhApiKey"],
      ["rh_access_token", "inputRhAccessToken", "clearRhAccessToken"],
    ]) {
      const value = wfGet(inputId)?.value?.trim() || "";
      if (wfGet(clearId)?.checked) payload[`clear_${field}`] = true;
      else if (value) payload[field] = value;
    }

    try {
      const saved = await apiFetch("/api/god_workflow/settings", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(payload),
      });
      applySavedSettings(saved);
      if (settingsModal) settingsModal._workflowSettingsSaved = true;
      closeWorkflowSurface("settingsModal");
      const credentialNote = saved?.has_rh_api_key || saved?.has_rh_access_token
        ? "凭据已生效"
        : "RH 凭据未配置，可在设置中填写";
      showToast(`配置已保存，${credentialNote}；正在刷新工作流与本地对比状态...`);
      if (state.currentWorkflow) {
        await refreshDiffHandler();
      }
    } catch (err) {
      showToast(err.message, true);
    }
  });

  // 本地目录选择交互与 Models 目录智能派生
  function deriveModelsDirFromRoot(rootVal) {
    if (!rootVal) return "";
    const cleanRoot = rootVal.trim().replace(/[\\/]+$/, "");
    if (!cleanRoot) return "";
    const sep = cleanRoot.includes("/") ? "/" : "\\";
    return `${cleanRoot}${sep}ComfyUI${sep}models`;
  }

  function handleRootDirInput() {
    const rootVal = wfGet("inputComfyRootDir")?.value?.trim() || "";
    const modelsInput = wfGet("inputLocalModelsDir");
    if (modelsInput && !modelsInput.value.trim() && rootVal) {
      modelsInput.value = deriveModelsDirFromRoot(rootVal);
    }
  }

  async function handlePickLocalDirectory(targetInputId, triggerBtnId) {
    const targetInput = wfGet(targetInputId);
    if (!targetInput) return;
    const triggerBtn = triggerBtnId ? wfGet(triggerBtnId) : null;
    const originalBtnText = triggerBtn ? triggerBtn.innerHTML : "";

    try {
      if (triggerBtn) {
        triggerBtn.innerHTML = "<span>⏳ 选择中...</span>";
        triggerBtn.disabled = true;
        triggerBtn.setAttribute?.("aria-busy", "true");
      }

      // 1. 优先调用后端原生 Windows 目录选择对话框，直接获取真实的绝对路径
      try {
        const title = targetInputId === "inputComfyRootDir"
          ? "选择本地 ComfyUI 安装根目录"
          : "选择本地 ComfyUI Models 目录路径";
        const res = await apiFetch("/api/god_workflow/browse_directory", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            initial_dir: targetInput.value.trim() || "",
            title: title
          })
        });
        if (res && res.selected_dir) {
          targetInput.value = res.selected_dir;
          showToast(`已选择目录：${res.selected_dir}`);
          if (targetInputId === "inputComfyRootDir") {
            handleRootDirInput();
          }
          return;
        } else if (res && res.status === "ok") {
          // 用户在原生对话框中点击了“取消”
          return;
        }
      } catch (backendErr) {
        console.warn("调用后端原生目录选择失败，转入浏览器前端降级方案:", backendErr);
      }

      // 2. 降级方案：尝试现代浏览器 window.showDirectoryPicker
      if (typeof window.showDirectoryPicker === "function") {
        try {
          const dirHandle = await window.showDirectoryPicker({ mode: "read" });
          if (dirHandle && dirHandle.name) {
            const currentVal = targetInput.value.trim();
            if (currentVal && (currentVal.includes("\\") || currentVal.includes("/"))) {
              const sep = currentVal.includes("\\") ? "\\" : "/";
              const parts = currentVal.split(/[/\\]/);
              parts[parts.length - 1] = dirHandle.name;
              targetInput.value = parts.join(sep);
            } else {
              targetInput.value = dirHandle.name;
            }
            showToast(`已选择目录：${dirHandle.name}（请核对并补全磁盘盘符绝对路径）`);
            if (targetInputId === "inputComfyRootDir") {
              handleRootDirInput();
            }
            return;
          }
        } catch (err) {
          if (err.name === "AbortError") return;
          console.warn("showDirectoryPicker 不可用或被取消:", err);
        }
      }

      // 3. 降级方案：创建临时 webkitdirectory 文件选择框
      const tempFileInput = document.createElement("input");
      tempFileInput.type = "file";
      tempFileInput.webkitdirectory = true;
      tempFileInput.style.display = "none";
      document.body.appendChild(tempFileInput);
      tempFileInput.addEventListener("change", () => {
        if (tempFileInput.files && tempFileInput.files.length > 0) {
          const file = tempFileInput.files[0];
          const relPath = file.webkitRelativePath || "";
          const dirName = relPath.split("/")[0] || file.name || "";
          if (dirName) {
            targetInput.value = dirName;
            showToast(`已选择目录：${dirName}（请核对磁盘盘符完整路径）`);
            if (targetInputId === "inputComfyRootDir") {
              handleRootDirInput();
            }
          }
        }
        document.body.removeChild(tempFileInput);
      }, { once: true });
    } catch (fallbackErr) {
      showToast("无法直接调起目录选择器，已为您聚焦输入框，请直接粘贴完整目录路径", true);
      try { targetInput.focus(); targetInput.select(); } catch (_) {}
    } finally {
      if (triggerBtn) {
        triggerBtn.innerHTML = originalBtnText;
        triggerBtn.disabled = false;
        triggerBtn.setAttribute?.("aria-busy", "false");
      }
    }
  }

  wfGet("btnBrowseComfyRootDir")?.addEventListener("click", () => handlePickLocalDirectory("inputComfyRootDir", "btnBrowseComfyRootDir"));
  wfGet("btnBrowseLocalModelsDir")?.addEventListener("click", () => handlePickLocalDirectory("inputLocalModelsDir", "btnBrowseLocalModelsDir"));
  wfGet("inputComfyRootDir")?.addEventListener("input", handleRootDirInput);
  wfGet("inputComfyRootDir")?.addEventListener("change", handleRootDirInput);

  const taskModal = wfGet("taskModal");
  wfGet("btnViewTaskDrawer")?.addEventListener("click", openWorkflowTasks);
  wfGet('workflowTaskList')?.addEventListener('click', event => {
    if (event.target?.closest?.('[data-task-load-more]')) { loadMoreWorkflowTasks(); return; }
    const row = event.target?.closest?.('[data-task-row]');
    if (row) expandWorkflowTask(row.dataset.taskRow);
  });
  wfGet('btnRefreshWorkflowTasks')?.addEventListener('click', openWorkflowTasks);
  wfGet('btnRetryTaskCollection')?.addEventListener('click', async event => {
    if (!state.activeTaskId) return;
    event.target.disabled = true;
    event.target.setAttribute?.("aria-busy", "true");
    try {
      const result = await apiFetch(`/api/god_workflow/tasks/${encodeURIComponent(state.activeTaskId)}/collect`, { method: 'POST' });
      startTaskPolling(state.activeTaskId, result.target);
    } catch (error) { showToast(`产物回收失败：${error.message}`, true); }
    finally { event.target.disabled = false; event.target.setAttribute?.("aria-busy", "false"); }
  });
  bindWorkflowOverlays();
}


Object.assign(_gwWorkflowRegistry, { bindEvents });
