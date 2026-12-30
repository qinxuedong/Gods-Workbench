// -*- coding: utf-8 -*-
/** 工作流目录树、文件夹管理与右键菜单操作。 */

async function refreshWorkflowList() {
  const principalKey = state.authPrincipalKey;
  try {
    let res = await apiFetch("/api/god_workflow/list");
    if (principalKey !== state.authPrincipalKey || !window.GWAuthGate?.isAuthenticated()) return;
    const items = res.items || [];

    if (state.currentWorkflow?.workflow_id && !items.some((w) => w.workflow_id === state.currentWorkflow.workflow_id)) {
      items.unshift(state.currentWorkflow);
    }
    state.workflows = items;
    const validIds = new Set(state.workflows.map((w) => w.workflow_id));
    if (!state._openTabsInitialized) {
      state.openWorkflowIds = state.workflows.map((w) => w.workflow_id);
      state._openTabsInitialized = true;
    } else {
      state.openWorkflowIds = state.openWorkflowIds.filter((id) => validIds.has(id));
    }
    if (Array.isArray(res.folders) && res.folders.length > 0) {
      state.folders = res.folders;
    } else {
      const fRes = await apiFetch("/api/god_workflow/folders");
      if (principalKey !== state.authPrincipalKey || !window.GWAuthGate?.isAuthenticated()) return;
      state.folders = fRes.folders || [];
    }
    for (const wf of state.workflows) {
      if (wf.source_url) recordClipboardHistory(wf.source_url);
    }
    renderWorkflowCatalog();
  } catch (err) {
    console.warn("获取工作流目录失败:", err);
  }
}

async function selectWorkflow(workflowId) {
  const principalKey = state.authPrincipalKey;
  const request = state.workflowSelectionRequest = {};
  const active = () => state.workflowSelectionRequest === request && principalKey === state.authPrincipalKey && window.GWAuthGate?.isAuthenticated();
  try {
    if (state.currentWorkflow) await flushWorkflowParams(state.currentWorkflow.workflow_id);
    if (!active()) return;
    const wf = await apiFetch(`/api/god_workflow/item/${encodeURIComponent(workflowId)}`);
    if (!active()) return;
    setCurrentWorkflow(normalizeMatureWorkflow(wf));
  } catch (err) {
    showToast(err.message, true);
  }
}


/* ==================== 1.4 工作流右键菜单（重命名 / 删除） ==================== */

function openWorkflowContextMenu(workflowId, clientX, clientY) {
  const menu = wfGet("wfContextMenu");
  if (!menu || !workflowId) return;
  state.contextMenuWfId = workflowId;
  menu.classList.add("open");
  menu.setAttribute("aria-hidden", "false");

  const menuW = 156;
  const menuH = 76;
  const left = Math.min(clientX, window.innerWidth - menuW - 8);
  const top = Math.min(clientY, window.innerHeight - menuH - 8);
  menu.style.left = `${Math.max(6, left)}px`;
  menu.style.top = `${Math.max(6, top)}px`;
}

function closeWorkflowContextMenu() {
  const menu = wfGet("wfContextMenu");
  if (!menu) return;
  menu.classList.remove("open");
  menu.setAttribute("aria-hidden", "true");
}

function startInlineRenameWorkflow(workflowId) {
  closeWorkflowContextMenu();
  if (!workflowId) return;
  const wfItem = state.workflows.find((w) => w.workflow_id === workflowId);
  if (wfItem?.folder_id) {
    state.collapsedFolders.delete(wfItem.folder_id);
  }
  state.renamingWorkflowId = workflowId;
  renderWorkflowCatalog();
  const inp = wfQuery(`[data-rename-wf-input="${CSS.escape(workflowId)}"]`);
  if (inp) {
    inp.focus();
    inp.select();
  }
}

async function handleRenameWorkflow(workflowId, newName) {
  const clean = String(newName || "").trim();
  if (!clean) {
    showToast("工作流名称不能为空", true);
    return;
  }
  try {
    await flushWorkflowParams(workflowId);
    const target = await apiFetch(`/api/god_workflow/item/${encodeURIComponent(workflowId)}`);
    const updated = await apiFetch(`/api/god_workflow/item/${encodeURIComponent(workflowId)}/name`, {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ name: clean, expected_version: target.revision ?? target.version }),
    });
    state.renamingWorkflowId = null;
    if (state.currentWorkflow?.workflow_id === workflowId) {
      state.currentWorkflow.name = updated.name;
      state.currentWorkflow.version = state.currentWorkflow.revision = updated.version;
      renderHeaderTelemetry(state.currentWorkflow);
    }
    await refreshWorkflowList();
    showToast(`工作流已重命名为「${updated.name}」`);
  } catch (err) {
    showToast(err.message, true);
  }
}

async function handleDeleteWorkflow(workflowId) {
  closeWorkflowContextMenu();
  if (!workflowId) return;
  const target = state.workflows.find((w) => w.workflow_id === workflowId);
  const wfName = target?.name || workflowId;
  try {
    await flushWorkflowParams(workflowId);
    const document = await apiFetch(`/api/god_workflow/item/${encodeURIComponent(workflowId)}`);
    await apiFetch(`/api/god_workflow/item/${encodeURIComponent(workflowId)}`, {
      method: "DELETE",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ expected_version: document.revision ?? document.version }),
    });
    state.openWorkflowIds = state.openWorkflowIds.filter((id) => id !== workflowId);
    const wasCurrent = state.currentWorkflow?.workflow_id === workflowId;
    if (wasCurrent) {
      state.currentWorkflow = null;
      state.selectedNodeId = null;
      clearEmptyWorkbenchView();
    }
    if (state.renamingWorkflowId === workflowId) {
      state.renamingWorkflowId = null;
    }
    await refreshWorkflowList();
    if (wasCurrent) {
      const nextId = state.openWorkflowIds[0] || state.workflows[0]?.workflow_id || null;
      if (nextId) {
        await selectWorkflow(nextId);
      } else {
        state.currentWorkflow = null;
        state.selectedNodeId = null;
        renderWorkflowCatalog();
      }
    }
    showToast(`已删除工作流「${wfName}」`);
  } catch (err) {
    showToast(err.message, true);
  }
}

/* ==================== 1.5 文件夹管理操作（新增 / 改名 / 删除 / 拖拽移动归类） ==================== */

async function handleCreateFolder() {
  const nameInput = wfGet("inputNewFolderName");
  const iconSelect = wfGet("selectNewFolderIcon");
  const bar = wfGet("newFolderInlineBar");
  const cleanName = (nameInput?.value || "").trim();
  const icon = iconSelect?.value || "📁";
  if (!cleanName) {
    showToast("请输入新文件夹名称", true);
    nameInput?.focus();
    return;
  }
  try {
    const created = await apiFetch("/api/god_workflow/folders", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ name: cleanName, icon }),
    });
    if (nameInput) nameInput.value = "";
    if (bar) bar.style.display = "none";
    state.collapsedFolders.delete(created.folder_id);
    state.activeFolderId = created.folder_id;
    await refreshWorkflowList();
    showToast(`已新建分类文件夹「${created.name}」`);
  } catch (err) {
    showToast(err.message, true);
  }
}

async function handleRenameFolder(folderId, newName) {
  const clean = String(newName || "").trim();
  if (!clean) {
    showToast("文件夹名称不能为空", true);
    return;
  }
  try {
    const updated = await apiFetch(`/api/god_workflow/folders/${encodeURIComponent(folderId)}`, {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ name: clean }),
    });
    state.renamingFolderId = null;
    await refreshWorkflowList();
    showToast(`文件夹已重命名为「${updated.name}」`);
  } catch (err) {
    showToast(err.message, true);
  }
}

async function handleDeleteFolder(folderId) {
  const folder = state.folders.find((f) => f.folder_id === folderId);
  if (!folder || folder.is_system) {
    showToast("系统默认文件夹不可删除", true);
    return;
  }
  try {
    const res = await apiFetch(`/api/god_workflow/folders/${encodeURIComponent(folderId)}`, {
      method: "DELETE",
    });
    state.collapsedFolders.delete(folderId);
    if (state.activeFolderId === folderId) {
      state.activeFolderId = "parsed_default";
    }
    if (state.currentWorkflow && state.currentWorkflow.folder_id === folderId) {
      state.currentWorkflow.folder_id = "parsed_default";
    }
    await refreshWorkflowList();
    showToast(
      res.migrated_workflows_count > 0
        ? `已删除文件夹「${folder.name}」，其下 ${res.migrated_workflows_count} 个工作流已移回「已解析工作流」`
        : `已删除文件夹「${folder.name}」`
    );
  } catch (err) {
    showToast(err.message, true);
  }
}

async function moveWorkflowToFolder(workflowId, targetFolderId) {
  if (!workflowId || !targetFolderId) return;
  try {
    await flushWorkflowParams(workflowId);
    const target = await apiFetch(`/api/god_workflow/item/${encodeURIComponent(workflowId)}`);
    const updatedWf = await apiFetch(`/api/god_workflow/item/${encodeURIComponent(workflowId)}/folder`, {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ folder_id: targetFolderId, expected_version: target.revision ?? target.version }),
    });
    state.collapsedFolders.delete(targetFolderId);
    if (state.currentWorkflow?.workflow_id === workflowId) {
      state.currentWorkflow.folder_id = updatedWf.folder_id;
      state.currentWorkflow.version = state.currentWorkflow.revision = updatedWf.version;
    }
    await refreshWorkflowList();
    const targetFolder = state.folders.find((f) => f.folder_id === targetFolderId);
    showToast(`已将「${updatedWf.name}」归类至文件夹「${targetFolder?.name || targetFolderId}」`);
  } catch (err) {
    showToast(err.message, true);
  }
}


function getSourceBadgeText(sourceType) {
  if (["liblib_link", "liblib"].includes(sourceType)) return "LIB";
  if (["local_file", "comfyui", "canvas"].includes(sourceType)) return "LOCAL";
  if (sourceType === "plugin_ingest") return "PLUG";
  if (["rh_link", "runninghub"].includes(sourceType)) return "RH";
  return "";
}

function renderWorkflowCatalog() {
  const runway = wfGet("capsuleRunway");
  const treeList = wfGet("workflowTreeList");
  const btnCloseAll = wfGet("btnCloseAllWorkflows");
  const currentId = state.currentWorkflow?.workflow_id;

  // 1. 顶部已打开工作流快速切换胶囊栏（选中状态右上角带 × 关闭按钮）
  const wfById = new Map(state.workflows.map((w) => [w.workflow_id, w]));
  const openItems = state.openWorkflowIds.map((id) => wfById.get(id)).filter(Boolean);
  if (btnCloseAll) {
    btnCloseAll.disabled = openItems.length === 0;
  }

  if (runway) {
    if (openItems.length === 0) {
      runway.innerHTML = `<span style="font-size:var(--gw-type-body-sm);color:rgba(255,255,255,0.55);font-family:var(--gw-font-mono);font-variant-numeric:tabular-nums;padding-left:4px;">暂无已打开工作流（请从左侧目录点击打开）</span>`;
    } else {
      runway.innerHTML = openItems
        .map((item, idx) => {
          const isAct = item.workflow_id === currentId;
          const closeBtnHtml = isAct
            ? `<button type="button" class="hw-round-btn btn-size-sm wf-capsule-close" data-close-wf-tab="${escapeHtml(item.workflow_id)}" aria-label="关闭工作流 ${escapeHtml(item.name)}" title="关闭当前工作流标签"><span class="hw-round-inner">×</span></button>`
            : "";
          return `
            <div class="wf-capsule-slot">
            <button
              type="button"
              class="wf-capsule hw-btn btn-size-sm ${isAct ? "engaged active" : ""}"
              aria-pressed="${isAct}"
              data-wf-id="${escapeHtml(item.workflow_id)}"
              title="${escapeHtml(item.name)}（右键可重命名或删除）"
            >
              <span class="led-dot ${item.can_run_locally ? "led-emerald" : "led-amber"}" style="width:6px;height:6px;"></span>
              <span>${String(idx + 1).padStart(2, "0")}. ${escapeHtml(item.name)}</span>
            </button>
            ${closeBtnHtml}
            </div>
          `;
        })
        .join("");
    }

    runway.querySelectorAll(".wf-capsule[data-wf-id]").forEach((btn) => {
      const wfId = btn.getAttribute("data-wf-id");
      btn.addEventListener("click", (e) => {
        if (e.target.closest("[data-close-wf-tab]")) return;
        selectWorkflow(wfId);
      });
      btn.addEventListener("contextmenu", (e) => {
        e.preventDefault();
        e.stopPropagation();
        openWorkflowContextMenu(wfId, e.clientX, e.clientY);
      });
    });

    runway.querySelectorAll("[data-close-wf-tab]").forEach((closeBtn) => {
      closeBtn.addEventListener("click", (e) => {
        e.stopPropagation();
        closeOpenWorkflowTab(closeBtn.getAttribute("data-close-wf-tab"));
      });
    });
  }

  // 2. 左侧多文件夹分类工作流目录树（系统默认『已解析工作流』始终置顶常驻）
  const defaultFolder = {
    folder_id: "parsed_default",
    name: "已解析工作流",
    icon: "📥",
    is_system: true,
  };
  const customFolders = (state.folders || []).filter(
    (f) => f && f.folder_id !== "parsed_default"
  );
  const folders = [defaultFolder, ...customFolders];

  const folderIds = new Set(folders.map((f) => f.folder_id));
  const groupedWfs = {};
  for (const f of folders) {
    groupedWfs[f.folder_id] = [];
  }
  for (const wf of state.workflows) {
    const fid = folderIds.has(wf.folder_id) ? wf.folder_id : "parsed_default";
    (groupedWfs[fid] = groupedWfs[fid] || []).push(wf);
  }

  treeList.innerHTML = folders
    .map((folder) => {
      const fid = folder.folder_id;
      const wfItems = groupedWfs[fid] || [];
      const isCollapsed = state.collapsedFolders.has(fid);
      const isActiveFolder = state.activeFolderId === fid;
      const isRenaming = state.renamingFolderId === fid;

      let headerHtml = "";
      if (isRenaming) {
        headerHtml = `
          <div class="wf-folder-header active-folder" data-folder-header="${escapeHtml(fid)}">
            <input
              type="text"
              class="param-input input-rename-folder"
              data-rename-input="${escapeHtml(fid)}"
              value="${escapeHtml(folder.name)}"
              style="padding:2px 5px;font-size:var(--gw-type-body-sm);flex:1;"
            />
            <button type="button" class="hw-btn hw-btn-gold hw-btn-icon btn-size-sm btn-save-rename" aria-label="保存文件夹名称" data-save-rename="${escapeHtml(fid)}">✓</button>
            <button type="button" class="hw-round-btn btn-size-sm btn-cancel-rename" aria-label="取消文件夹重命名" data-cancel-rename="${escapeHtml(fid)}"><span class="hw-round-inner">✕</span></button>
          </div>
        `;
      } else {
        const deleteBtnHtml = folder.is_system
          ? ""
          : `<button type="button" class="hw-btn hw-btn-danger hw-btn-icon btn-size-sm folder-icon-btn danger" aria-label="删除文件夹 ${escapeHtml(folder.name)}" data-delete-folder="${escapeHtml(fid)}" title="删除文件夹（内部工作流将自动移回『已解析工作流』）">🗑</button>`;
        headerHtml = `
          <div class="wf-folder-header ${isActiveFolder ? "active-folder" : ""}" data-folder-header="${escapeHtml(fid)}">
            <button type="button" class="btn-segmented-item wf-folder-title-wrap" data-toggle-folder="${escapeHtml(fid)}" aria-expanded="${!isCollapsed}" aria-label="展开或折叠文件夹 ${escapeHtml(folder.name)}">
              <span class="wf-folder-arrow">${isCollapsed ? "▸" : "▾"}</span>
              <span style="font-size:var(--gw-icon-size-sm);">${escapeHtml(folder.icon || "📁")}</span>
              <span class="wf-folder-name" title="${escapeHtml(folder.name)}">${escapeHtml(folder.name)}</span>
            </button>
            <div class="wf-folder-actions">
              <span class="capsule-badge" title="文件夹内工作流数量">${wfItems.length}</span>
              <button type="button" class="hw-round-btn btn-size-sm folder-icon-btn" aria-label="重命名文件夹 ${escapeHtml(folder.name)}" data-rename-folder="${escapeHtml(fid)}" title="重命名文件夹"><span class="hw-round-inner">✎</span></button>
              ${deleteBtnHtml}
            </div>
          </div>
        `;
      }

      const childrenHtml =
        wfItems.length === 0
          ? `<div class="wf-empty-folder-hint">暂无工作流（可拖拽工作流至此）</div>`
          : wfItems
              .map((item, idx) => {
                const isAct = item.workflow_id === currentId;
                const isRenamingWf = state.renamingWorkflowId === item.workflow_id;
                const srcBadge = getSourceBadgeText(item.source_type || item.source);
                if (isRenamingWf) {
                  return `
                    <div class="wf-tree-item active" data-wf-rename-row="${escapeHtml(item.workflow_id)}" style="gap:4px;">
                      <input
                        type="text"
                        class="param-input"
                        data-rename-wf-input="${escapeHtml(item.workflow_id)}"
                        value="${escapeHtml(item.name)}"
                        style="padding:2px 5px;font-size:var(--gw-type-body-sm);flex:1;min-width:0;"
                      />
                      <button type="button" class="hw-btn hw-btn-gold hw-btn-icon btn-size-sm" aria-label="保存工作流名称" data-save-rename-wf="${escapeHtml(item.workflow_id)}">✓</button>
                      <button type="button" class="hw-round-btn btn-size-sm" aria-label="取消工作流重命名" data-cancel-rename-wf="${escapeHtml(item.workflow_id)}"><span class="hw-round-inner">✕</span></button>
                    </div>
                  `;
                }
                return `
                  <button type="button"
                    class="btn-segmented-item wf-tree-item ${isAct ? "active" : ""}"
                    aria-pressed="${isAct}"
                    data-wf-id="${escapeHtml(item.workflow_id)}"
                    draggable="true"
                    title="${escapeHtml(item.name)}（左键打开 · 右键重命名或删除 · 拖拽移动至其他文件夹）"
                  >
                    <div style="display:flex;align-items:center;gap:5px;min-width:0;flex:1;">
                      <span class="wf-tree-idx" style="font-family:var(--gw-font-mono);font-variant-numeric:tabular-nums;font-size:var(--gw-type-body-sm);">${String(
                        idx + 1
                      ).padStart(2, "0")}</span>
                      <span class="wf-tree-name">${escapeHtml(item.name)}</span>
                    </div>
                    ${srcBadge ? `<span class="wf-source-badge">${escapeHtml(srcBadge)}</span>` : ""}
                  </button>
                `;
              })
              .join("");

      return `
        <div class="wf-folder-group" data-folder-group="${escapeHtml(fid)}">
          ${headerHtml}
          <div class="wf-folder-children ${isCollapsed ? "collapsed" : ""}">
            ${childrenHtml}
          </div>
        </div>
      `;
    })
    .join("");

  // 绑定文件夹展开/折叠
  treeList.querySelectorAll("[data-folder-header]").forEach((hdr) => {
    const fid = hdr.getAttribute("data-folder-header");
    hdr.addEventListener("click", (e) => {
      if ((e.target.closest("button") && !e.target.closest("[data-toggle-folder]")) || e.target.closest("input")) {
        return;
      }
      state.activeFolderId = fid;
      if (state.collapsedFolders.has(fid)) {
        state.collapsedFolders.delete(fid);
      } else {
        state.collapsedFolders.add(fid);
      }
      renderWorkflowCatalog();
    });
  });

  // 绑定文件夹重命名触发
  treeList.querySelectorAll("[data-rename-folder]").forEach((btn) => {
    btn.addEventListener("click", (e) => {
      e.stopPropagation();
      state.renamingFolderId = btn.getAttribute("data-rename-folder");
      renderWorkflowCatalog();
      const inp = treeList.querySelector(`[data-rename-input="${state.renamingFolderId}"]`);
      if (inp) {
        inp.focus();
        inp.select();
      }
    });
  });

  // 绑定文件夹内联重命名保存与取消
  treeList.querySelectorAll("[data-save-rename]").forEach((btn) => {
    btn.addEventListener("click", (e) => {
      e.stopPropagation();
      const fid = btn.getAttribute("data-save-rename");
      const inp = treeList.querySelector(`[data-rename-input="${fid}"]`);
      handleRenameFolder(fid, inp?.value || "");
    });
  });
  treeList.querySelectorAll("[data-cancel-rename]").forEach((btn) => {
    btn.addEventListener("click", (e) => {
      e.stopPropagation();
      state.renamingFolderId = null;
      renderWorkflowCatalog();
    });
  });
  treeList.querySelectorAll("[data-rename-input]").forEach((inp) => {
    inp.addEventListener("keydown", (e) => {
      if (e.key === "Enter") {
        e.preventDefault();
        handleRenameFolder(inp.getAttribute("data-rename-input"), inp.value);
      } else if (e.key === "Escape") {
        state.renamingFolderId = null;
        renderWorkflowCatalog();
      }
    });
  });

  // 绑定工作流内联重命名保存与取消
  treeList.querySelectorAll("[data-save-rename-wf]").forEach((btn) => {
    btn.addEventListener("click", (e) => {
      e.stopPropagation();
      const wfId = btn.getAttribute("data-save-rename-wf");
      const inp = treeList.querySelector(`[data-rename-wf-input="${CSS.escape(wfId)}"]`);
      handleRenameWorkflow(wfId, inp?.value || "");
    });
  });
  treeList.querySelectorAll("[data-cancel-rename-wf]").forEach((btn) => {
    btn.addEventListener("click", (e) => {
      e.stopPropagation();
      state.renamingWorkflowId = null;
      renderWorkflowCatalog();
    });
  });
  treeList.querySelectorAll("[data-rename-wf-input]").forEach((inp) => {
    inp.addEventListener("keydown", (e) => {
      if (e.key === "Enter") {
        e.preventDefault();
        handleRenameWorkflow(inp.getAttribute("data-rename-wf-input"), inp.value);
      } else if (e.key === "Escape") {
        state.renamingWorkflowId = null;
        renderWorkflowCatalog();
      }
    });
  });

  // 绑定文件夹删除
  treeList.querySelectorAll("[data-delete-folder]").forEach((btn) => {
    btn.addEventListener("click", (e) => {
      e.stopPropagation();
      handleDeleteFolder(btn.getAttribute("data-delete-folder"));
    });
  });

  // 绑定工作流左键点击切换、右键重命名/删除菜单及拖拽归类
  treeList.querySelectorAll(".wf-tree-item[data-wf-id]").forEach((row) => {
    const wfId = row.getAttribute("data-wf-id");
    row.addEventListener("click", () => {
      selectWorkflow(wfId);
    });
    row.addEventListener("contextmenu", (e) => {
      e.preventDefault();
      e.stopPropagation();
      openWorkflowContextMenu(wfId, e.clientX, e.clientY);
    });
    row.addEventListener("dragstart", (e) => {
      e.dataTransfer?.setData("text/plain", wfId);
    });
  });

  treeList.querySelectorAll("[data-folder-group]").forEach((groupEl) => {
    const targetFid = groupEl.getAttribute("data-folder-group");
    groupEl.addEventListener("dragover", (e) => {
      e.preventDefault();
      groupEl.classList.add("drag-over");
    });
    groupEl.addEventListener("dragleave", () => {
      groupEl.classList.remove("drag-over");
    });
    groupEl.addEventListener("drop", (e) => {
      e.preventDefault();
      groupEl.classList.remove("drag-over");
      const draggedWfId = e.dataTransfer?.getData("text/plain");
      if (draggedWfId && targetFid) {
        moveWorkflowToFolder(draggedWfId, targetFid);
      }
    });
  });
}


Object.assign(_gwWorkflowRegistry, { refreshWorkflowList, selectWorkflow, renderWorkflowCatalog, openWorkflowContextMenu, closeWorkflowContextMenu, handleCreateFolder, handleRenameFolder, handleDeleteFolder, moveWorkflowToFolder });
