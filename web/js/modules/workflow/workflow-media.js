// -*- coding: utf-8 -*-
/** 工作流媒体素材缓存、上传节点预览与素材库选择弹窗。 */

async function refreshMediaAssetsCache() {
  try {
    const res = await apiFetch("/api/god_workflow/assets/list");
    state.mediaAssets = res.items || [];
    state.mediaAssetsByFilename = {};
    for (const item of state.mediaAssets) {
      if (item.filename) {
        state.mediaAssetsByFilename[item.filename] = item;
        state.mediaAssetsByFilename[item.filename.toLowerCase()] = item;
      }
    }
    const countEl = wfGet("assetCountText");
    if (countEl) countEl.textContent = `共 ${state.mediaAssets.length} 项素材`;
  } catch (err) {
    console.warn("加载素材库缓存失败:", err);
  }
}


/* ==================== 4.8 上传节点（图像/视频）本地上传与素材库选择 ==================== */

function formatFileSize(bytes) {
  const n = Number(bytes) || 0;
  if (n <= 0) return "";
  if (n < 1024) return `${n} B`;
  if (n < 1024 * 1024) return `${(n / 1024).toFixed(1)} KB`;
  return `${(n / (1024 * 1024)).toFixed(2)} MB`;
}

function buildNodeMediaDetailHtml(node, mediaWidget, uploadMode) {
  if (!mediaWidget) return "";
  const valStr = String(mediaWidget.value ?? "").trim();
  const asset =
    node?._mediaAsset ||
    state.mediaAssetsByFilename[valStr] ||
    state.mediaAssetsByFilename[valStr.toLowerCase()] ||
    null;
  if (!asset && !valStr) return "";

  const filename = asset ? asset.filename : valStr;
  const mediaType = asset ? asset.media_type : uploadMode;
  const mediaUrl = asset ? asset.url : "";
  const sizeText = asset && asset.size_bytes ? formatFileSize(asset.size_bytes) : "";
  const initialRes = !asset
    ? "待上传/选择"
    : asset.width > 0 && asset.height > 0
      ? `${asset.width}×${asset.height}`
      : "解析中...";

  const previewHtml = !asset
    ? `<div
        class="node-media-thumb"
        style="display:flex;align-items:center;justify-content:center;font-size:var(--gw-icon-size-lg);color:var(--text-muted);"
        title="本地暂未上传该文件，请点击上方「📤 上传」或「🗂️ 选择」"
      >${mediaType === "video" ? "🎬" : "🖼️"}</div>`
    : mediaType === "video" || /\.(mp4|mov|webm|mkv|avi|gif)$/i.test(filename)
      ? `<video
          class="node-media-thumb"
          src="${escapeHtml(mediaUrl)}"
          muted
          loop
          playsinline
          preload="metadata"
          data-media-preview-node="${escapeHtml(node.node_id)}"
        ></video>`
      : `<img
          class="node-media-thumb"
          src="${escapeHtml(mediaUrl)}"
          alt="${escapeHtml(filename)}"
          loading="lazy"
          data-media-preview-node="${escapeHtml(node.node_id)}"
        />`;

  return `
    <div class="node-media-detail" data-node-media-detail="${escapeHtml(node.node_id)}">
      ${previewHtml}
      <div class="node-media-meta">
        <span class="node-media-filename" title="${escapeHtml(filename)}">${escapeHtml(filename)}</span>
        <div class="node-media-specs">
          <span>${mediaType === "video" ? "🎬 VIDEO" : "🖼️ IMAGE"}</span>
          <span data-media-res="${escapeHtml(node.node_id)}">${escapeHtml(initialRes)}</span>
          ${sizeText ? `<span>${escapeHtml(sizeText)}</span>` : ""}
        </div>
      </div>
    </div>
  `;
}

async function applyMediaAssetToNode(nodeId, fieldName, asset) {
  const wf = state.currentWorkflow;
  if (!wf || !asset) return;
  state.mediaAssetsByFilename[asset.filename] = asset;

  const nodeObj = (wf.nodes || []).find((n) => String(n.node_id) === String(nodeId));
  if (!nodeObj) return;
  nodeObj._mediaAsset = asset;

  let targetWidget = (nodeObj.widgets || []).find((w) => w.name === fieldName);
  if (!targetWidget && nodeObj.widgets && nodeObj.widgets.length > 0) {
    targetWidget = nodeObj.widgets[0];
  }
  const actualFieldName = targetWidget ? targetWidget.name : fieldName;
  if (targetWidget) {
    targetWidget.value = asset.filename;
    if (Array.isArray(targetWidget.options) && !targetWidget.options.includes(asset.filename)) {
      targetWidget.options.unshift(asset.filename);
    }
  }

  for (const p of wf.actuator_params || []) {
    if (String(p.node_id) === String(nodeId) && p.field_name === actualFieldName) {
      p.field_value = asset.filename;
      if (Array.isArray(p.options) && !p.options.includes(asset.filename)) {
        p.options.unshift(asset.filename);
      }
    }
  }

  renderActuatorRack(wf);
  renderNodeCanvas(wf, false);
  schedulePersistWorkflowParams([
    { node_id: String(nodeId), field_name: actualFieldName, value: asset.filename, asset_id: asset.asset_id },
  ]);
  showToast(`已为节点 #${nodeId} 加载媒体: ${asset.filename}`);
}

function triggerLocalMediaUploadForNode(nodeId, fieldName, mediaMode) {
  state.pendingMediaTarget = { nodeId, fieldName, mediaMode };
  const fileInput = wfGet("nodeMediaUploadInput");
  if (!fileInput) return;
  fileInput.accept =
    mediaMode === "video"
      ? "video/*,.mp4,.mov,.webm,.mkv,.gif,image/*"
      : "image/*,.png,.jpg,.jpeg,.webp,.bmp,.gif,video/*";
  fileInput.value = "";
  fileInput.click();
}

async function handleNodeMediaFileSelected(file) {
  if (!file) return;
  const target = state.pendingMediaTarget;
  try {
    showToast(`正在上传媒体文件: ${file.name}...`);
    const form = new FormData();
    form.append("file", file);
    const asset = await apiFetch("/api/god_workflow/assets/upload", {
      method: "POST",
      body: form,
    });
    state.mediaAssetsByFilename[asset.filename] = asset;
    if (!state.mediaAssets.some((a) => a.asset_id === asset.asset_id)) {
      state.mediaAssets.unshift(asset);
    }

    if (target && target.nodeId) {
      await applyMediaAssetToNode(target.nodeId, target.fieldName, asset);
    }
    const assetModal = wfGet("assetLibraryModal");
    if (assetModal?.classList.contains("open")) {
      renderAssetLibraryGrid();
    }
  } catch (err) {
    showToast(`媒体上传失败: ${err.message}`, true);
  }
}

async function openAssetLibraryModal(nodeId, fieldName, mediaMode) {
  state.pendingMediaTarget = { nodeId, fieldName, mediaMode };
  state.assetFilterType = "all";
  wfQueryAll("#assetLibraryModal [data-asset-filter], #assetLibraryModal [data-filter]").forEach((btn) => {
    const active = (btn.getAttribute("data-asset-filter") || btn.getAttribute("data-filter") || "all") === state.assetFilterType;
    btn.classList.toggle("active", active);
    btn.setAttribute("aria-pressed", String(active));
  });

  const subText = wfGet("assetModalTargetHint");
  if (subText) {
    subText.textContent = `当前目标节点: #${nodeId} (${fieldName || "media"}) · 点击任一素材卡片即可直接载入节点`;
  }

  const modal = wfGet("assetLibraryModal");
  if (modal) modal.classList.add("open");

  await refreshMediaAssetsCache();
  renderAssetLibraryGrid();
}

function renderAssetLibraryGrid() {
  const grid = wfGet("assetLibraryGrid");
  if (!grid) return;

  const filtered = (state.mediaAssets || []).filter((item) => {
    if (state.assetFilterType === "all") return true;
    return item.media_type === state.assetFilterType;
  });

  if (filtered.length === 0) {
    grid.innerHTML = `
      <div style="grid-column: 1 / -1; padding: 28px 12px; text-align: center; color: var(--text-muted); font-size:var(--gw-type-body-sm);">
        当前素材库暂无匹配的图像/视频文件。<br/>可点击右上角「📤 上传新素材至库」上传本地图片或视频。
      </div>
    `;
    return;
  }

  grid.innerHTML = filtered
    .map((item) => {
      const sizeStr = formatFileSize(item.size_bytes);
      const resStr = item.width > 0 && item.height > 0 ? `${item.width}×${item.height}` : item.media_type.toUpperCase();
      const thumbHtml =
        item.media_type === "video"
          ? `<video class="asset-card-thumb" src="${escapeHtml(item.url)}" muted loop playsinline preload="metadata"></video>`
          : `<img class="asset-card-thumb" src="${escapeHtml(item.url)}" alt="${escapeHtml(item.filename)}" loading="lazy" />`;
      return `
        <div class="asset-card" data-select-asset-filename="${escapeHtml(item.filename)}">
          ${thumbHtml}
          <div class="asset-card-name" title="${escapeHtml(item.filename)}">${escapeHtml(item.filename)}</div>
          <div class="asset-card-sub">
            <span>${escapeHtml(resStr)}</span>
            <span>${escapeHtml(sizeStr)}</span>
          </div>
        </div>
      `;
    })
    .join("");

  grid.querySelectorAll("[data-select-asset-filename]").forEach((card) => {
    card.addEventListener("click", async () => {
      const filename = card.getAttribute("data-select-asset-filename");
      const asset = state.mediaAssetsByFilename[filename] || state.mediaAssets.find((a) => a.filename === filename);
      if (asset && state.pendingMediaTarget?.nodeId) {
        await applyMediaAssetToNode(
          state.pendingMediaTarget.nodeId,
          state.pendingMediaTarget.fieldName,
          asset
        );
        closeWorkflowSurface("assetLibraryModal");
      }
    });
  });
}


Object.assign(_gwWorkflowRegistry, { refreshMediaAssetsCache, buildNodeMediaDetailHtml, applyMediaAssetToNode, triggerLocalMediaUploadForNode, handleNodeMediaFileSelected, openAssetLibraryModal, renderAssetLibraryGrid });
