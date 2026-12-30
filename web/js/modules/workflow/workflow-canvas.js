// -*- coding: utf-8 -*-
/** 右栏全息硬件节点与 SVG 贝塞尔连线画布渲染、拖拽与自动布局。 */

/* ==================== 5. 右栏全息硬件节点与 SVG 贝塞尔连线画布（含上传节点媒体预览与选中连线流光） ==================== */

function renderNodeCanvas(wf, autoFit = true) {
  const nodesLayer = wfGet("canvasNodesLayer");
  const nodes = wf.nodes || [];

  nodesLayer.innerHTML = nodes
    .map((node) => {
      const isNoteNode =
        node.category === "note" ||
        /note/i.test(node.class_type || "") ||
        /备注|说明/.test(node.title || "");
      const uploadMode = isMediaUploadNode(node);
      const mediaWidget = uploadMode ? getMediaWidgetOfNode(node) : null;
      const missingClass = node.installed_locally === false ? "missing-local" : "";
      const selectedClass = node.node_id === state.selectedNodeId ? "selected" : "";
      const noteClass = isNoteNode ? "note-node" : "";

      const inPortsHtml = normalizePortList(node.input_ports || node.inputs)
        .map((inp) => {
          const color = PORT_COLORS[inp.data_type] || "#94a3b8";
          return `
            <div class="port-item">
              <span class="port-dot" style="background:${color};"></span>
              <span>${escapeHtml(inp.name)}</span>
            </div>
          `;
        })
        .join("");

      const outPortsHtml = normalizePortList(node.outputs)
        .map((outp) => {
          const color = PORT_COLORS[outp.data_type] || "#94a3b8";
          return `
            <div class="port-item">
              <span>${escapeHtml(outp.name)}</span>
              <span class="port-dot" style="background:${color};"></span>
            </div>
          `;
        })
        .join("");

      let bodyContentHtml = "";
      if (isNoteNode && (node.widgets || []).length > 0) {
        const firstW = node.widgets[0];
        bodyContentHtml = `
          <div
            class="node-note-body"
            data-canvas-widget="${escapeHtml(node.node_id)}.${escapeHtml(firstW.name)}"
            title="点击节点可在左侧『用户选中的节点』中编辑或提升该备注内容"
          >${escapeHtml(String(firstW.value ?? ""))}</div>
        `;
      } else {
        const widgetsHtml = (node.widgets || [])
          .slice(0, 6)
          .map(
            (w) => `
            <div class="node-widget-row ${w.promoted ? "promoted-widget" : ""}">
              <span class="node-widget-key">${w.promoted ? "✦ " : ""}${escapeHtml(w.name)}:</span>
              <span class="node-widget-val" data-canvas-widget="${escapeHtml(node.node_id)}.${escapeHtml(w.name)}" title="${escapeHtml(w.value)}">${escapeHtml(String(w.value ?? ""))}</span>
            </div>
          `
          )
          .join("");

        let uploadSectionHtml = "";
        if (uploadMode) {
          const fieldName = mediaWidget ? mediaWidget.name : uploadMode === "video" ? "video" : "image";
          const detailHtml = buildNodeMediaDetailHtml(node, mediaWidget || { name: fieldName, value: "" }, uploadMode);
          uploadSectionHtml = `
            <div class="node-upload-actions">
              <button
                type="button"
                class="hw-btn btn-size-sm node-upload-btn"
                data-node-upload="${escapeHtml(node.node_id)}"
                data-node-field="${escapeHtml(fieldName)}"
                data-media-mode="${escapeHtml(uploadMode)}"
                title="打开本地文件夹上传图像或视频"
              >📤 上传</button>
              <button
                type="button"
                class="hw-btn btn-size-sm node-upload-btn"
                data-node-select-asset="${escapeHtml(node.node_id)}"
                data-node-field="${escapeHtml(fieldName)}"
                data-media-mode="${escapeHtml(uploadMode)}"
                title="从素材库选择已有图像或视频"
              >🗂️ 选择</button>
            </div>
            ${detailHtml}
          `;
        }

        bodyContentHtml =
          widgetsHtml || uploadSectionHtml
            ? `<div class="node-widgets-box">${widgetsHtml}${uploadSectionHtml}</div>`
            : "";
      }

      const missingIcon =
        node.installed_locally === false
          ? `<span class="missing-node-icon" title="本地 ComfyUI 缺失节点: ${escapeHtml(node.class_type)}">
               <svg viewBox="0 0 16 16" width="13" height="13" fill="none" aria-label="缺失节点图标">
                 <path d="M8 1.6L14.8 13.6H1.2L8 1.6Z" stroke="#f43f5e" stroke-width="1.5" fill="rgba(244,63,94,0.22)" stroke-linejoin="round"/>
                 <path d="M8 5.8V9.2" stroke="#f43f5e" stroke-width="1.5" stroke-linecap="round"/>
                 <circle cx="8" cy="11.5" r="0.85" fill="#f43f5e"/>
               </svg>
             </span>`
          : "";

      const cardWidth = uploadMode ? Math.max(Number(node.width) || 195, 200) : node.width;

      return `
        <div
          class="hw-node-pod canvas-node ${noteClass} ${missingClass} ${selectedClass}"
          id="canvas-node-${escapeHtml(node.node_id)}"
          data-node-id="${escapeHtml(node.node_id)}"
          style="left:${node.x}px; top:${node.y}px; width:${cardWidth}px;"
        >
          <div class="node-header">
            <span class="node-title-text" title="${escapeHtml(node.class_type)}">${isNoteNode ? "📝 " : ""}${escapeHtml(node.title)}</span>
            <div style="display:flex;align-items:center;gap:4px;">
              ${missingIcon}
              <span class="node-id-pill">#${escapeHtml(node.node_id)}</span>
            </div>
          </div>
          ${inPortsHtml || outPortsHtml ? `
          <div class="node-ports-grid">
            <div class="ports-col-in">${inPortsHtml}</div>
            <div class="ports-col-out">${outPortsHtml}</div>
          </div>` : ""}
          ${bodyContentHtml}
        </div>
      `;
    })
    .join("");

  nodesLayer.querySelectorAll(".canvas-node").forEach((el) => {
    const nid = el.getAttribute("data-node-id");
    el.addEventListener("mousedown", (e) => {
      if (e.target.closest("[data-node-upload]") || e.target.closest("[data-node-select-asset]")) {
        e.stopPropagation();
        return;
      }
      startDragNode(e, nid, el);
    });
  });

  // 绑定上传节点上的「📤 上传」与「🗂️ 选择」按钮
  nodesLayer.querySelectorAll("[data-node-upload]").forEach((btn) => {
    btn.addEventListener("click", (e) => {
      e.stopPropagation();
      const nid = btn.getAttribute("data-node-upload");
      const fname = btn.getAttribute("data-node-field");
      const mode = btn.getAttribute("data-media-mode");
      selectCanvasNode(nid);
      triggerLocalMediaUploadForNode(nid, fname, mode);
    });
  });

  nodesLayer.querySelectorAll("[data-node-select-asset]").forEach((btn) => {
    btn.addEventListener("click", (e) => {
      e.stopPropagation();
      const nid = btn.getAttribute("data-node-select-asset");
      const fname = btn.getAttribute("data-node-field");
      const mode = btn.getAttribute("data-media-mode");
      selectCanvasNode(nid);
      openAssetLibraryModal(nid, fname, mode);
    });
  });

  // 媒体预览图片/视频加载后动态补全真实分辨率，若文件不存在则隐藏破损缩略图
  nodesLayer.querySelectorAll("[data-media-preview-node]").forEach((mediaEl) => {
    const nid = mediaEl.getAttribute("data-media-preview-node");
    const resSpan = nodesLayer.querySelector(`[data-media-res="${CSS.escape(nid)}"]`);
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

  renderSvgWires(wf);
  if (autoFit) {
    autoFitCanvas(wf);
  }
}

function autoFitCanvas(wf) {
  const viewport = wfGet("canvasViewport");
  if (!viewport || !wf || !wf.nodes || wf.nodes.length === 0) {
    applyCanvasTransform();
    return;
  }
  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  for (const n of wf.nodes) {
    const nx = Number(n.x) || 0;
    const ny = Number(n.y) || 0;
    const nw = Number(n.width) || 175;
    const nh = Number(n.height) || 130;
    minX = Math.min(minX, nx);
    minY = Math.min(minY, ny);
    maxX = Math.max(maxX, nx + nw);
    maxY = Math.max(maxY, ny + nh);
  }
  const graphW = Math.max(400, maxX - minX);
  const graphH = Math.max(300, maxY - minY);
  const vw = viewport.clientWidth || 920;
  const vh = viewport.clientHeight || 700;
  const marginX = 64;
  const marginY = 64;
  const scaleX = (vw - marginX * 2) / graphW;
  const scaleY = (vh - marginY * 2) / graphH;
  state.zoom = Math.min(1.0, Math.max(0.25, +Math.min(scaleX, scaleY).toFixed(2)));
  state.panX = Math.round((vw - graphW * state.zoom) / 2 - minX * state.zoom);
  state.panY = Math.round((vh - graphH * state.zoom) / 2 - minY * state.zoom);
  applyCanvasTransform();
}

/**
 * 渲染 SVG 贝塞尔连线：
 * 1. 基础连线粗细减小一半（stroke-width="1"）
 * 2. 当选中某个节点（state.selectedNodeId）时，所有流入该节点（to_node === selectedNodeId）
 *    与从该节点流出（from_node === selectedNodeId）的连线叠加循环流光特效，方向严格为“上一节点 -> 当前节点 -> 下一节点”
 */
function renderSvgWires(wf) {
  const svgGroup = wfGet("svgLinksGroup");
  if (!svgGroup || !wf) return;

  const canvasSvg = wfGet("canvasSvg");
  if (canvasSvg) {
    let maxW = 3200;
    let maxH = 2200;
    for (const n of wf.nodes || []) {
      maxW = Math.max(maxW, (Number(n.x) || 0) + (Number(n.width) || 200) + 600);
      maxH = Math.max(maxH, (Number(n.y) || 0) + (Number(n.height) || 200) + 600);
    }
    canvasSvg.style.width = `${maxW}px`;
    canvasSvg.style.height = `${maxH}px`;
  }

  const nodeMap = {};
  for (const n of wf.nodes || []) {
    const nid = String(n.node_id ?? n.id ?? "");
    if (nid) {
      nodeMap[nid] = n;
      if (n.node_id !== undefined) nodeMap[String(n.node_id)] = n;
      if (n.id !== undefined) nodeMap[String(n.id)] = n;
    }
  }

  const selId = state.selectedNodeId ? String(state.selectedNodeId) : null;
  const pathsHtml = [];

  for (const lk of wf.links || wf.connections || []) {
    const fromId = String(lk.from_node ?? lk.source ?? "");
    const toId = String(lk.to_node ?? lk.target ?? "");
    const src = nodeMap[fromId];
    const dst = nodeMap[toId];
    if (!src || !dst) continue;

    // 1. 计算目标节点的输入端口垂直插槽位置
    let toSlotIdx = 0;
    const targetName = String(lk.target_slot ?? lk.to_slot ?? "");
    const inPorts = normalizePortList(dst.input_ports || dst.inputs);
    const foundInIdx = inPorts.findIndex((p) => p.name === targetName);
    if (foundInIdx >= 0) {
      toSlotIdx = foundInIdx;
    } else {
      const pInt = parseInt(targetName, 10);
      toSlotIdx = (!isNaN(pInt) && pInt >= 0) ? pInt : 0;
    }

    // 2. 计算源节点的输出端口垂直插槽位置
    let fromSlotIdx = 0;
    const sourceName = String(lk.source_slot ?? lk.from_slot ?? "");
    const outPorts = normalizePortList(src.outputs);
    const foundOutIdx = outPorts.findIndex((p) => p.name === sourceName);
    if (foundOutIdx >= 0) {
      fromSlotIdx = foundOutIdx;
    } else {
      const pInt = parseInt(sourceName, 10);
      fromSlotIdx = (!isNaN(pInt) && pInt >= 0) ? pInt : 0;
    }

    const srcWidth = isMediaUploadNode(src) ? Math.max(Number(src.width) || 195, 200) : Number(src.width) || 195;
    const portPoint = (nodeId, side, slot, fallback) => {
      const stage = wfGet('canvasStage');
      const dot = wfQuery(`.canvas-node[data-node-id="${CSS.escape(nodeId)}"] .ports-col-${side} .port-item:nth-child(${slot + 1}) .port-dot`);
      if (!stage?.getBoundingClientRect || !dot?.getBoundingClientRect) return fallback;
      const bounds = stage.getBoundingClientRect(), port = dot.getBoundingClientRect();
      const zoom = state.zoom || 1;
      return [(port.left + port.width / 2 - bounds.left) / zoom, (port.top + port.height / 2 - bounds.top) / zoom];
    };
    const [x1, y1] = portPoint(fromId, 'out', fromSlotIdx, [(Number(src.x) || 0) + srcWidth, (Number(src.y) || 0) + 36 + fromSlotIdx * 17]);
    const [x2, y2] = portPoint(toId, 'in', toSlotIdx, [Number(dst.x) || 0, (Number(dst.y) || 0) + 36 + toSlotIdx * 17]);

    const dx = Math.max(55, Math.abs(x2 - x1) * 0.45);
    // 路径方向固定为 src (from_node) -> dst (to_node)
    const d = `M ${x1} ${y1} C ${x1 + dx} ${y1}, ${x2 - dx} ${y2}, ${x2} ${y2}`;

    // 数据类型推导与渐变色匹配
    let dType = lk.data_type || outPorts[fromSlotIdx]?.data_type || inPorts[toSlotIdx]?.data_type || "DEFAULT";
    if (dType === "DEFAULT" || dType === "LINK") {
      if (/clip|positive|negative|prompt/i.test(targetName)) dType = "CLIP";
      else if (/model/i.test(targetName)) dType = "MODEL";
      else if (/latent|samples/i.test(targetName)) dType = "LATENT";
      else if (/vae/i.test(targetName)) dType = "VAE";
      else if (/image/i.test(targetName)) dType = "IMAGE";
    }

    const gradId = PORT_COLORS[dType]
      ? `grad${
          dType === "VIDEO" || dType === "ANY"
            ? "MODEL"
            : dType === "AUDIO" || dType === "CONDITIONING"
            ? "CLIP"
            : dType
        }`
      : null;
    const dotColor = PORT_COLORS[dType] || "#94a3b8";
    const wireStroke = gradId ? `url(#${gradId})` : dotColor;

    const isIncomingToSelected = selId !== null && (String(toId) === selId || String(lk.to_node) === selId);
    const isOutgoingFromSelected = selId !== null && (String(fromId) === selId || String(lk.from_node) === selId);
    const isConnectedToSelected = isIncomingToSelected || isOutgoingFromSelected;
    const baseOpacity = selId ? (isConnectedToSelected ? "0.32" : "0.28") : "0.85";

    let flowSpindleHtml = "";
    if (isConnectedToSelected) {
      // 6 级同色同心锁相纺锤梯度：从首尾极细微光尖梢 (L=44, width=0.45px) 平滑过渡至中心饱满亮峰 (L=5, width=1.95px)
      const SPINDLE_STEPS = [
        { len: 44, width: 0.45, opacity: 0.16 },
        { len: 35, width: 0.75, opacity: 0.20 },
        { len: 26, width: 1.05, opacity: 0.24 },
        { len: 18, width: 1.35, opacity: 0.28 },
        { len: 11, width: 1.65, opacity: 0.32 },
        { len: 5, width: 1.95, opacity: 0.40 },
      ];
      const maxLen = 44;
      const dirAttr = isIncomingToSelected ? "in" : "out";
      flowSpindleHtml = SPINDLE_STEPS.map((st) => {
        const shift = (maxLen - st.len) / 2;
        return `<path
          class="wire-flow-glow"
          d="${d}"
          pathLength="100"
          stroke="${dotColor}"
          stroke-width="${st.width}"
          stroke-opacity="${st.opacity}"
          stroke-dasharray="${st.len} 200"
          style="--taper-shift: ${shift}px;"
          data-flow-direction="${dirAttr}"
        />`;
      }).join("");
    }

    pathsHtml.push(`
      <path d="${d}" fill="none" stroke="${wireStroke}" stroke-width="1" opacity="${baseOpacity}" />
      ${flowSpindleHtml}
      <circle cx="${x1}" cy="${y1}" r="2" fill="${dotColor}" opacity="${baseOpacity}" />
      <circle cx="${x2}" cy="${y2}" r="2" fill="${dotColor}" opacity="${baseOpacity}" />
    `);
  }

  svgGroup.innerHTML = pathsHtml.join("");
}

function selectCanvasNode(nodeId) {
  if (!state.currentWorkflow) return;
  state.selectedNodeId = nodeId ? String(nodeId) : null;
  wfQueryAll(".canvas-node").forEach((el) => {
    el.classList.toggle(
      "selected",
      state.selectedNodeId !== null && el.getAttribute("data-node-id") === state.selectedNodeId
    );
  });
  renderSelectedNodePanel(state.currentWorkflow);
  renderSvgWires(state.currentWorkflow);
  wfQueryAll("[data-actuator-node]").forEach((row) => {
    row.classList.toggle(
      "highlighted",
      state.selectedNodeId !== null && row.getAttribute("data-actuator-node") === state.selectedNodeId
    );
  });
}

function startDragNode(e, nodeId, el) {
  if (e.button !== 0) return;
  e.preventDefault();
  e.stopPropagation();
  selectCanvasNode(nodeId);

  const firstRow = wfQuery(`[data-actuator-node="${CSS.escape(nodeId)}"]`);
  if (firstRow) {
    firstRow.scrollIntoView({ behavior: "smooth", block: "nearest" });
  }

  const nodeObj = state.currentWorkflow?.nodes?.find((n) => n.node_id === nodeId);
  if (!nodeObj) return;

  const startX = e.clientX;
  const startY = e.clientY;
  const origX = Number(nodeObj.x) || 0;
  const origY = Number(nodeObj.y) || 0;

  const onMove = (ev) => {
    const dx = (ev.clientX - startX) / state.zoom;
    const dy = (ev.clientY - startY) / state.zoom;
    nodeObj.x = Math.round(origX + dx);
    nodeObj.y = Math.round(origY + dy);
    el.style.left = `${nodeObj.x}px`;
    el.style.top = `${nodeObj.y}px`;
    renderSvgWires(state.currentWorkflow);
  };

  const onUp = () => {
    window.removeEventListener("mousemove", onMove);
    window.removeEventListener("mouseup", onUp);
    if (nodeObj.x !== origX || nodeObj.y !== origY) {
      schedulePersistWorkflowParams([], [{ node_id: nodeId, x: nodeObj.x, y: nodeObj.y }]);
    }
  };

  listen(window, "mousemove", onMove);
  listen(window, "mouseup", onUp);
}

function applyCanvasTransform() {
  const stage = wfGet("canvasStage");
  const pctEl = wfGet("zoomPercentText");
  if (stage) {
    stage.style.transform = `translate(${state.panX}px, ${state.panY}px) scale(${state.zoom})`;
  }
  if (pctEl) {
    pctEl.textContent = `${Math.round(state.zoom * 100)}%`;
  }
}

async function autoLayoutCurrentNodes() {
  const wf = state.currentWorkflow;
  if (!wf || !wf.nodes) return;
  try {
    await flushWorkflowParams(wf.workflow_id);
    const dimensions = {};
    wfQueryAll('.canvas-node[data-node-id]').forEach((element) => {
      dimensions[element.dataset.nodeId] = { width: element.offsetWidth, height: element.offsetHeight };
    });
    const updatedWf = await apiFetch(
      `/api/god_workflow/auto-layout/${encodeURIComponent(wf.workflow_id)}`,
      { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ expected_version: wf.revision ?? wf.version, node_dimensions: dimensions }) }
    );
    const normalizedWf = normalizeMatureWorkflow(updatedWf);
    state.currentWorkflow = normalizedWf;
    renderNodeCanvas(normalizedWf, true);
    renderActuatorRack(normalizedWf);
    showToast("已按 Sugiyama 双向重心交叉最小化算法重新整理节点拓扑");
  } catch (err) {
    showToast(`自动拓扑整理失败: ${err.message}`, true);
  }
}


Object.assign(_gwWorkflowRegistry, { renderNodeCanvas, autoFitCanvas, renderSvgWires, selectCanvasNode, startDragNode, applyCanvasTransform, autoLayoutCurrentNodes });
