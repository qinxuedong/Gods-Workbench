// -*- coding: utf-8 -*-
/** 中栏参数执行矩阵、属性提升、CAS 防抖落盘与画布契约导出。 */

/* ==================== 4. 中部参数执行矩阵（上下2行：上行选中节点全属性+提升按钮，下行工作流提取列表） ==================== */

function renderActuatorRack(wf) {
  renderSelectedNodePanel(wf);
  renderExtractedParamsList(wf);
}

/**
 * 渲染通用参数输入控件（供上行『用户选中的节点』与下行『工作流提取列表』复用）
 * 当属性为图像/视频上传控件（LoadImage / LoadVideo 等）时，同步提取并渲染「📤 上传 / 🗂️ 选择」双按钮及媒体预览详情卡片！
 */
function buildWidgetControlHtml(attrKey, value, fieldType, minVal, maxVal, stepVal, options, nodeObj = null) {
  const valStr = escapeHtml(value ?? "");
  const type = fieldType || "string";
  const [nid, fname] = String(attrKey || "").split(":");
  const resolvedNode =
    nodeObj || (state.currentWorkflow?.nodes || []).find((n) => String(n.node_id) === String(nid)) || null;
  const mediaMode = getMediaModeForWidget(resolvedNode, fname, type, value);

  if (mediaMode) {
    const detailHtml = buildNodeMediaDetailHtml(
      resolvedNode || { node_id: nid },
      { name: fname, value },
      mediaMode
    );
    return `
      <input class="param-input" type="text" value="${valStr}" data-widget-control="${escapeHtml(attrKey)}" placeholder="输入或上传/选择媒体文件..." />
      <div class="node-upload-actions">
        <button
          type="button"
          class="hw-btn btn-size-sm node-upload-btn"
          data-node-upload="${escapeHtml(nid)}"
          data-node-field="${escapeHtml(fname)}"
          data-media-mode="${escapeHtml(mediaMode)}"
          title="打开本地文件夹上传图像或视频"
        >📤 上传</button>
        <button
          type="button"
          class="hw-btn btn-size-sm node-upload-btn"
          data-node-select-asset="${escapeHtml(nid)}"
          data-node-field="${escapeHtml(fname)}"
          data-media-mode="${escapeHtml(mediaMode)}"
          title="从素材库选择已有图像或视频"
        >🗂️ 选择</button>
      </div>
      ${detailHtml}
    `;
  }

  if (type === "multiline" || String(value ?? "").length > 65 || String(value ?? "").includes("\n")) {
    return `<textarea class="param-textarea" data-widget-control="${escapeHtml(attrKey)}">${valStr}</textarea>`;
  }
  if (type === "select" && Array.isArray(options) && options.length > 0) {
    const optsHtml = options
      .map((opt) => `<option value="${escapeHtml(opt)}" ${opt === value ? "selected" : ""}>${escapeHtml(opt)}</option>`)
      .join("");
    return `<select class="param-select" data-widget-control="${escapeHtml(attrKey)}">${optsHtml}</select>`;
  }
  if ((type === "int" || type === "float") && maxVal !== null && maxVal !== undefined && maxVal <= 4096) {
    const minV = minVal ?? 0;
    const maxV = maxVal ?? 100;
    const stepV = stepVal ?? (type === "float" ? 0.1 : 1);
    return `
      <div class="slider-combo">
        <input class="param-range" type="range" min="${minV}" max="${maxV}" step="${stepV}" value="${valStr}" data-widget-control="${escapeHtml(attrKey)}" />
        <input class="param-num-input" type="number" min="${minV}" max="${maxV}" step="${stepV}" value="${valStr}" data-widget-control="${escapeHtml(attrKey)}" />
      </div>
    `;
  }
  return `<input class="param-input" type="${type === "int" || type === "float" ? "number" : "text"}" value="${valStr}" data-widget-control="${escapeHtml(attrKey)}" />`;
}

/**
 * 上行渲染：用户选中的节点（展示节点全部属性，未提升项左侧配备缩小一半的『⬆ 提升』按钮，已提升项不再显示『已提升』按钮）
 */
function renderSelectedNodePanel(wf) {
  const container = wfGet("selectedNodeContainer");
  const badgeEl = wfGet("selectedNodeBadge");
  const selectEl = wfGet("selectedNodeSelect");
  if (!container || !wf) return;

  const nodes = wf.nodes || [];
  // 渲染快速节点选择下拉框
  if (selectEl) {
    selectEl.innerHTML =
      `<option value="">-- 选择画布节点 (${nodes.length}) --</option>` +
      nodes
        .map((n) => {
          const wCount = (n.widgets || []).length;
          const pCount = (n.widgets || []).filter((w) => w.promoted).length;
          const suffix = pCount > 0 ? ` [✦${pCount}/${wCount}]` : ` (${wCount}属性)`;
          return `<option value="${escapeHtml(n.node_id)}" ${
            n.node_id === state.selectedNodeId ? "selected" : ""
          }>#${escapeHtml(n.node_id)} · ${escapeHtml(n.title)}${suffix}</option>`;
        })
        .join("");
  }

  const node = nodes.find((n) => n.node_id === state.selectedNodeId);
  if (!node) {
    if (badgeEl) badgeEl.textContent = "未选中";
    container.innerHTML = `
      <div style="padding:18px 8px;text-align:center;color:rgba(255,255,255,0.65);font-size:var(--gw-type-body-sm);">
        请在右侧画布点击任意节点卡片（或从上方下拉框选择），即可在此读取该节点的全部内部属性并点击「⬆ 提升」提取至下方列表。
      </div>
    `;
    return;
  }

  const widgets = node.widgets || [];
  const promotedCount = widgets.filter((w) => w.promoted).length;
  if (badgeEl) {
    badgeEl.textContent = `#${node.node_id} · ${promotedCount}/${widgets.length} 项已提取`;
  }

  const titleHasClass = String(node.title || "")
    .toLowerCase()
    .includes(String(node.class_type || "").toLowerCase());
  const classSuffixHtml = titleHasClass
    ? ""
    : ` <span style="opacity:0.7;">(${escapeHtml(node.class_type)})</span>`;

  const metaBarHtml = `
    <div class="selected-node-meta-bar">
      <div style="min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;">
        <b style="color:var(--primary);">#${escapeHtml(node.node_id)}</b> · ${escapeHtml(node.title)}${classSuffixHtml}
      </div>
      <span class="capsule-badge">${escapeHtml(node.category.toUpperCase())}</span>
    </div>
  `;

  if (widgets.length === 0) {
    const inNames = normalizePortList(node.input_ports || node.inputs).map((p) => p.name).join(", ") || "无";
    const outNames = normalizePortList(node.outputs).map((p) => p.name).join(", ") || "无";
    container.innerHTML = `
      ${metaBarHtml}
      <div class="hw-bay-row" style="padding:10px;font-size:var(--gw-type-body-sm);line-height:1.5;">
        <div>该节点为纯信号路由/连接节点，无内部标量输入属性 (widgets)。</div>
        <div style="font-family:var(--gw-font-mono);font-variant-numeric:tabular-nums;font-size:var(--gw-type-body-sm);opacity:0.85;">
          ● 输入端口 (Inputs): ${escapeHtml(inNames)}<br/>
          ● 输出端口 (Outputs): ${escapeHtml(outNames)}
        </div>
      </div>
    `;
    return;
  }

  const rowsHtml = widgets
    .map((w) => {
      const attrKey = `${node.node_id}:${w.name}`;
      const isPromoted = Boolean(w.promoted);
      const labelText = w.label || `${node.title} · ${w.name}`;
      const controlHtml = buildWidgetControlHtml(
        attrKey,
        w.value,
        w.value_type || w.field_type,
        w.min_val,
        w.max_val,
        w.step,
        w.options,
        node
      );
      const promoteBtnHtml = isPromoted
        ? ""
        : `<button
            type="button"
            class="hw-btn btn-size-sm btn-promote-param"
            data-promote-toggle="${escapeHtml(attrKey)}"
            title="点击将该输入属性提升至下方『工作流提取列表』"
          >⬆ 提升</button>`;

      return `
        <div class="node-attr-row ${isPromoted ? "is-promoted" : ""}" data-node-attr-row="${escapeHtml(attrKey)}">
          ${promoteBtnHtml}
          <div class="node-attr-main">
            <div class="param-label-row">
              <span title="${escapeHtml(labelText)}">${escapeHtml(labelText)}</span>
              <span class="param-node-badge">${escapeHtml(w.name)}</span>
            </div>
            ${controlHtml}
          </div>
        </div>
      `;
    })
    .join("");

  container.innerHTML = metaBarHtml + rowsHtml;

  // 绑定“⬆ 提升”按钮点击事件
  container.querySelectorAll("[data-promote-toggle]").forEach((btn) => {
    btn.addEventListener("click", () => {
      const key = btn.getAttribute("data-promote-toggle");
      const [nid, fname] = key.split(":");
      togglePromoteWidget(nid, fname);
    });
  });

  // 绑定上行属性值实时编辑事件及媒体「上传/选择」按钮事件
  bindWidgetControlsInContainer(container);
}

/**
 * 下行渲染：工作流提取列表（展示当前工作流所有被提升的属性，对于图像/视频加载节点同步提取渲染「上传 / 选择」按钮与预览详情）
 */
function renderExtractedParamsList(wf) {
  const container = wfGet("actuatorCardsContainer");
  const countBadge = wfGet("extractedCountBadge");
  if (!container || !wf) return;

  // 健壮性兜底：如果 wf.actuator_params 为空或未包含全部已提升参数，重新从 nodes 推导合并
  const derived = deriveActuatorParamsFromWidgets(wf.nodes, wf.actuator_params || []);
  if (derived.length > 0 || !Array.isArray(wf.actuator_params)) {
    wf.actuator_params = derived;
  }

  const params = wf.actuator_params || [];
  if (countBadge) {
    countBadge.textContent = `${params.length} 项已提取`;
  }

  if (params.length === 0) {
    container.innerHTML = `
      <div style="padding:18px 8px;text-align:center;color:rgba(255,255,255,0.65);font-size:var(--gw-type-body-sm);">
        当前『工作流提取列表』为空。<br/>请在上方『用户选中的节点』中点击任意属性左侧的「⬆ 提升」按钮将其提取至此。
      </div>
    `;
    return;
  }

  const nodeMap = new Map((wf.nodes || []).map((n) => [String(n.node_id), n]));

  container.innerHTML = params
    .map((p) => {
      const attrKey = `${p.node_id}:${p.field_name}`;
      const isSelectedNode = p.node_id === state.selectedNodeId;
      const nodeObj = nodeMap.get(String(p.node_id)) || {
        node_id: p.node_id,
        class_type: p.class_type,
        title: p.node_title,
      };
      const controlHtml = buildWidgetControlHtml(
        attrKey,
        p.field_value,
        p.value_type,
        p.min_val,
        p.max_val,
        p.step,
        p.options,
        nodeObj
      );
      return `
        <div
          class="node-attr-row is-promoted ${isSelectedNode ? "highlighted" : ""}"
          data-actuator-node="${escapeHtml(p.node_id)}"
          data-extracted-row="${escapeHtml(attrKey)}"
        >
          <div class="node-attr-main">
            <div class="param-label-row">
              <span title="${escapeHtml(p.label)}">${escapeHtml(p.label)}</span>
              <span style="display:inline-flex;align-items:center;gap:4px;">
                <span
                  class="param-node-badge"
                  style="cursor:pointer;"
                  data-jump-node="${escapeHtml(p.node_id)}"
                  title="点击在上方『用户选中的节点』及右侧画布中定位该节点"
                >#${escapeHtml(p.node_id)} · ${escapeHtml(p.field_name)}</span>
                <button
                  type="button"
                  class="hw-round-btn btn-size-sm btn-unpromote-icon"
                  data-promote-toggle="${escapeHtml(attrKey)}"
                  title="从工作流提取列表移除该属性" aria-label="从工作流提取列表移除 ${escapeHtml(p.field_name)}"
                ><span class="hw-round-inner">✕</span></button>
              </span>
            </div>
            ${controlHtml}
          </div>
        </div>
      `;
    })
    .join("");

  // 绑定取消提取图标
  container.querySelectorAll("[data-promote-toggle]").forEach((btn) => {
    btn.addEventListener("click", (e) => {
      e.stopPropagation();
      const key = btn.getAttribute("data-promote-toggle");
      const [nid, fname] = key.split(":");
      togglePromoteWidget(nid, fname);
    });
  });

  // 绑定点击节点徽章定位到上方『用户选中的节点』
  container.querySelectorAll("[data-jump-node]").forEach((badge) => {
    badge.addEventListener("click", (e) => {
      e.stopPropagation();
      selectCanvasNode(badge.getAttribute("data-jump-node"));
    });
  });

  // 绑定下行输入框及媒体「上传/选择」按钮与上行、画布的双向同步
  bindWidgetControlsInContainer(container);
}

/**
 * 绑定容器内媒体「📤 上传」「🗂️ 选择」按钮与缩略图分辨率探测
 */
function bindMediaUploadControlsInContainer(rootContainer) {
  rootContainer.querySelectorAll("[data-node-upload]").forEach((btn) => {
    btn.addEventListener("click", (e) => {
      e.stopPropagation();
      const nid = btn.getAttribute("data-node-upload");
      const fname = btn.getAttribute("data-node-field");
      const mode = btn.getAttribute("data-media-mode");
      selectCanvasNode(nid);
      triggerLocalMediaUploadForNode(nid, fname, mode);
    });
  });

  rootContainer.querySelectorAll("[data-node-select-asset]").forEach((btn) => {
    btn.addEventListener("click", (e) => {
      e.stopPropagation();
      const nid = btn.getAttribute("data-node-select-asset");
      const fname = btn.getAttribute("data-node-field");
      const mode = btn.getAttribute("data-media-mode");
      selectCanvasNode(nid);
      openAssetLibraryModal(nid, fname, mode);
    });
  });

  rootContainer.querySelectorAll("[data-media-preview-node]").forEach((mediaEl) => {
    const detailCard = mediaEl.closest(".node-media-detail");
    const resSpan = detailCard
      ? detailCard.querySelector("[data-media-res]")
      : rootContainer.querySelector(`[data-media-res="${CSS.escape(mediaEl.getAttribute("data-media-preview-node"))}"]`);
    if (mediaEl.tagName.toLowerCase() === "img") {
      mediaEl.addEventListener("load", () => {
        if (resSpan && mediaEl.naturalWidth > 0) {
          resSpan.textContent = `${mediaEl.naturalWidth}×${mediaEl.naturalHeight}`;
        }
      });
      mediaEl.addEventListener("error", () => {
        mediaEl.style.display = "none";
        if (resSpan) resSpan.textContent = "待上传/选择";
      });
    } else if (mediaEl.tagName.toLowerCase() === "video") {
      mediaEl.addEventListener("loadedmetadata", () => {
        if (resSpan && mediaEl.videoWidth > 0) {
          resSpan.textContent = `${mediaEl.videoWidth}×${mediaEl.videoHeight}`;
        }
      });
      mediaEl.addEventListener("error", () => {
        mediaEl.style.display = "none";
        if (resSpan) resSpan.textContent = "待上传/选择";
      });
    }
  });
}

/**
 * 绑定容器内所有 [data-widget-control="nodeId:fieldName"] 控件的实时修改与三处联动
 */
function bindWidgetControlsInContainer(rootContainer) {
  bindMediaUploadControlsInContainer(rootContainer);

  rootContainer.querySelectorAll("[data-widget-control]").forEach((inputEl) => {
    const attrKey = inputEl.getAttribute("data-widget-control");
    const [nid, fname] = attrKey.split(":");

    const onValueChange = () => {
      const wf = state.currentWorkflow;
      if (!wf) return;
      const nodeObj = (wf.nodes || []).find((n) => n.node_id === nid);
      const wObj = nodeObj?.widgets?.find((w) => w.name === fname);
      const pObj = (wf.actuator_params || []).find((p) => p.node_id === nid && p.field_name === fname);

      const vType = wObj?.value_type || wObj?.field_type || pObj?.value_type || "string";
      let newVal = inputEl.value;
      if (vType === "int") newVal = parseInt(newVal, 10) || 0;
      else if (vType === "float") newVal = parseFloat(newVal) || 0.0;
      else if (vType === "bool") newVal = Boolean(inputEl.checked);

      if (wObj) wObj.value = newVal;
      if (pObj) pObj.field_value = newVal;
      if (nodeObj) { nodeObj.inputs ||= {}; nodeObj.inputs[fname] = newVal; }

      // 同步上下两行中所有绑定了相同 attrKey 的其余输入控件
      wfQueryAll(`[data-widget-control="${CSS.escape(attrKey)}"]`).forEach((peer) => {
        if (peer !== inputEl) {
          if (vType === "bool") peer.checked = newVal;
          else peer.value = String(newVal);
        }
      });

      // 同步更新右侧画布节点卡片上的属性值或 Note 备注内容
      const canvasValEl = wfQuery(`[data-canvas-widget="${CSS.escape(`${nid}.${fname}`)}"]`);
      if (canvasValEl) {
        canvasValEl.textContent = String(newVal);
      }

      // 防抖持久化到后端
      schedulePersistWorkflowParams([{ node_id: nid, field_name: fname, value: newVal }]);
    };

    inputEl.addEventListener("input", onValueChange);
    inputEl.addEventListener("change", onValueChange);
  });
}

/**
 * 切换单个节点属性的“提升（Promoted）”状态并同步更新上下两行与后端
 */
async function togglePromoteWidget(nodeId, fieldName) {
  const wf = state.currentWorkflow;
  if (!wf) return;
  const nidStr = String(nodeId);
  const nodeObj = (wf.nodes || []).find((n) => String(n.node_id ?? n.id) === nidStr);
  if (!nodeObj) return;
  const wObj = (nodeObj.widgets || []).find((w) => String(w.name) === String(fieldName));
  if (!wObj) return;

  const nextPromoted = !wObj.promoted;
  wObj.promoted = nextPromoted;

  // 1. 立即执行乐观更新：同步推导最新提取列表并即时重绘左右面板
  wf.actuator_params = deriveActuatorParamsFromWidgets(wf.nodes, wf.actuator_params);
  renderActuatorRack(wf);
  renderNodeCanvas(wf, false);

  try {
    schedulePersistWorkflowParams([{ node_id: nidStr, field_name: fieldName, value: wObj.value, promoted: nextPromoted }]);
    await flushWorkflowParams(wf.workflow_id);
    if (state.currentWorkflow?.workflow_id !== wf.workflow_id) return;
    const updatedRaw = wf;
    // 2. 规范化后端返回，确保 links、ports 与 actuator_params 100% 完整
    const normalizedWf = normalizeMatureWorkflow(updatedRaw);
    state.currentWorkflow = normalizedWf;
    renderActuatorRack(normalizedWf);
    renderNodeCanvas(normalizedWf, false);
    showToast(
      nextPromoted
        ? `已将「#${nidStr} ${wObj.label || fieldName}」提升至工作流提取列表`
        : `已从工作流提取列表移除「#${nidStr} ${wObj.label || fieldName}」`
    );
  } catch (err) {
    // 异常时回滚乐观更新
    wObj.promoted = !nextPromoted;
    wf.actuator_params = deriveActuatorParamsFromWidgets(wf.nodes, wf.actuator_params);
    renderActuatorRack(wf);
    renderNodeCanvas(wf, false);
    showToast(err.message, true);
  }
}

function schedulePersistWorkflowParams(widgetUpdates, positions = []) {
  const wf = state.currentWorkflow;
  if (!wf) return;
  let entry = state.parameterSaves.get(wf.workflow_id);
  if (!entry) {
    entry = { workflow: wf, pending: new Map(), positions: new Map(), running: null, timer: null };
    state.parameterSaves.set(wf.workflow_id, entry);
  }
  for (const update of widgetUpdates) {
    const key = JSON.stringify([String(update.node_id), update.field_name]);
    entry.pending.set(key, { ...entry.pending.get(key), ...update });
  }
  for (const position of positions) entry.positions.set(String(position.node_id), position);
  clearTimeout(entry.timer);
  entry.timer = setTimeout(() => flushWorkflowParams(wf.workflow_id).catch((err) => {
    showToast(`参数尚未保存：${err.message}`, true);
  }), 280);
  state.paramSaveTimer = entry.timer;
}

function isVersionConflictError(err) {
  return err?.status === 409 && (err.code === "VERSION_CONFLICT" || /expected_version/.test(err.message || ""));
}

// 版本冲突后取服务端当前版本：优先用 409 错误包自带的 current_version，否则回源查询一次。
async function fetchCurrentWorkflowVersion(workflowId, err) {
  if (Number.isFinite(err?.current_version) && err.current_version > 0) return err.current_version;
  try {
    const fresh = await apiFetch(`/api/god_workflow/item/${encodeURIComponent(workflowId)}`);
    return Number.isFinite(fresh?.version) && fresh.version > 0 ? fresh.version : null;
  } catch { return null; }
}

function applyWorkflowVersion(workflowId, version) {
  const entry = state.parameterSaves.get(workflowId);
  if (entry) { entry.workflow.version = entry.workflow.revision = version; }
  state.syncRevisions[workflowId] = version;
  if (state.currentWorkflow?.workflow_id === workflowId) {
    state.currentWorkflow.version = state.currentWorkflow.revision = version;
  }
}

async function flushWorkflowParams(workflowId) {
  const entry = state.parameterSaves.get(workflowId);
  if (!entry) return;
  clearTimeout(entry.timer);
  while (entry.running) await entry.running;
  if (!entry.pending.size && !entry.positions.size) return;
  const updates = [...entry.pending.values()];
  const positions = [...entry.positions.values()];
  entry.pending.clear();
  entry.positions.clear();
  entry.running = (async () => {
    try {
      const saved = await apiFetch(`/api/god_workflow/item/${encodeURIComponent(workflowId)}/params`, {
        method: "PUT", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ widget_updates: updates, positions, expected_version: entry.workflow.revision ?? entry.workflow.version }),
      });
      // 只回写版本，保留请求期间用户的新输入，不覆盖当前另一份工作流。
      applyWorkflowVersion(workflowId, saved.version);
      entry.conflictRetry = false;
    } catch (err) {
      for (const update of updates) {
        const key = JSON.stringify([String(update.node_id), update.field_name]);
        entry.pending.set(key, { ...update, ...entry.pending.get(key) });
      }
      for (const position of positions) {
        const key = String(position.node_id);
        if (!entry.positions.has(key)) entry.positions.set(key, position);
      }
      // CAS 版本过期：取回服务端当前版本后带原输入重试一次；再次冲突则抛给调用方，不循环。
      // 抛出前清掉重试标记，之后的新一轮保存仍能再自愈一次。
      if (!isVersionConflictError(err) || entry.conflictRetry) {
        entry.conflictRetry = false;
        throw err;
      }
      const refreshed = await fetchCurrentWorkflowVersion(workflowId, err);
      if (!refreshed) {
        entry.conflictRetry = false;
        throw err;
      }
      applyWorkflowVersion(workflowId, refreshed);
      entry.conflictRetry = true;
    } finally { entry.running = null; }
  })();
  await entry.running;
  if (entry.pending.size || entry.positions.size) await flushWorkflowParams(workflowId);
}

/* ==================== 4.5 外部画布加载精简契约预览与导出 ==================== */

function workflowExportUrl(workflowId, format) {
  const base = `/api/god_workflow/export/${encodeURIComponent(workflowId)}`;
  return `${base}?format=${encodeURIComponent(format)}`;
}

async function openContractModal() {
  const wf = state.currentWorkflow;
  if (!wf) {
    showToast("请先选择或解析一个工作流", true);
    return;
  }
  const modal = wfGet("contractModal");
  const pre = wfGet("contractJsonPreview");
  if (!modal || !pre) return;
  modal.classList.add("open");
  pre.textContent = "正在生成画布对接契约...";
  try {
    const contract = await apiFetch(workflowExportUrl(wf.workflow_id, "canvas_contract"));
    pre.textContent = JSON.stringify(contract, null, 2);
  } catch (err) {
    pre.textContent = `加载失败: ${err.message}`;
  }
}


Object.assign(_gwWorkflowRegistry, { renderActuatorRack, renderSelectedNodePanel, renderExtractedParamsList, togglePromoteWidget, schedulePersistWorkflowParams, flushWorkflowParams, workflowExportUrl, openContractModal });
