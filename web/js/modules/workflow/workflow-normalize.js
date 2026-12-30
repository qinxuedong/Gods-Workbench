// -*- coding: utf-8 -*-
/** 工作流 API 代理、成熟格式归一化、重新解析提示与本地环境对比诊断。 */

function targetApiUrl(url, options = {}) {
  const map = [
    [/^\/api\/rh-workflow\/settings$/, '/api/god_workflow/settings'],
    [/^\/api\/rh-workflow\/assets\/list$/, '/api/god_workflow/assets/list'],
    [/^\/api\/rh-workflow\/assets\/upload$/, '/api/god_workflow/assets/upload'],
    [/^\/api\/rh-workflow\/list$/, '/api/god_workflow/list'],
    [/^\/api\/rh-workflow\/item\/([^/]+)\/name$/, '/api/god_workflow/item/$1/name'],
    [/^\/api\/rh-workflow\/item\/([^/]+)\/folder$/, '/api/god_workflow/item/$1/folder'],
    [/^\/api\/rh-workflow\/item\/([^/]+)\/params$/, '/api/god_workflow/item/$1/params'],
    [/^\/api\/rh-workflow\/item\/([^/]+)$/, '/api/god_workflow/item/$1'],
    [/^\/api\/rh-workflow\/parse-upload$/, '/api/god_workflow/parse-upload'],
    [/^\/api\/rh-workflow\/parse-link$/, '/api/god_workflow/parse-link'],
    [/^\/api\/rh-workflow\/execute$/, '/api/god_workflow/execute'],
    [/^\/api\/rh-workflow\/tasks\/(.+)$/, '/api/god_workflow/tasks/$1'],
    [/^\/api\/rh-workflow\/canvas-contract\/(.+)$/, '/api/god_workflow/canvas-contract/$1'],
    [/^\/api\/rh-workflow\/export\/([^?]+)/, '/api/god_workflow/export/$1'],
    [/^\/api\/rh-workflow\/auto-layout\/(.+)$/, '/api/god_workflow/auto-layout/$1'],
    [/^\/api\/rh-workflow\/compare-local\/(.+)$/, '/api/god_workflow/compare-local/$1'],
  ];
  for (const [pattern, replacement] of map) if (pattern.test(url)) return url.replace(pattern, replacement);
  return url;
}

/**
 * 后端文档位置以 {x, y} 表示，前端画布以 node.x / node.y 表示；
 * 统一在入站时投影出扁平的 x / y，出站时再合并回 position。
 */
function collapseNodePosition(node, index, total) {
  const position = node.position || {};
  const hasX = Number.isFinite(Number(position.x ?? node.x));
  const hasY = Number.isFinite(Number(position.y ?? node.y));
  return {
    x: hasX ? Number(position.x ?? node.x) : 40 + (index % 4) * 280,
    y: hasY ? Number(position.y ?? node.y) : 40 + Math.floor(index / 4) * 190,
    width: Number(position.width ?? node.width ?? 200),
    height: Number(position.height ?? node.height ?? 120),
  };
}

function expandNodePosition(node) {
  return { ...node, position: { ...(node.position || {}), x: Number(node.x) || 0, y: Number(node.y) || 0 } };
}

function normalizeMatureWorkflow(raw) {
  const value = raw?.workflow || raw?.document || raw;
  if (!value || !Array.isArray(value.nodes)) return value;

  const rawLinks = value.links || value.connections || [];
  const normalizedLinks = rawLinks.map((link, i) => {
    const fromNode = String(link.from_node ?? link.source ?? "");
    const toNode = String(link.to_node ?? link.target ?? "");
    const rawFromSlot = link.source_slot ?? link.from_slot ?? 0;
    const rawToSlot = link.target_slot ?? link.to_slot ?? 0;
    const parsedFrom = typeof rawFromSlot === "number" ? rawFromSlot : parseInt(rawFromSlot, 10);
    const parsedTo = typeof rawToSlot === "number" ? rawToSlot : parseInt(rawToSlot, 10);
    return {
      ...link,
      id: link.id || `link_${i}`,
      from_node: fromNode,
      to_node: toNode,
      source: fromNode,
      target: toNode,
      source_slot: String(rawFromSlot),
      target_slot: String(rawToSlot),
      from_slot: !isNaN(parsedFrom) ? parsedFrom : 0,
      to_slot: !isNaN(parsedTo) ? parsedTo : 0,
    };
  });

  const nodes = value.nodes.map((node, index) => {
    const geometry = collapseNodePosition(node, index, value.nodes.length);
    const inputs = node.inputs && typeof node.inputs === "object" ? node.inputs : {};
    const widgets = Array.isArray(node.widgets)
      ? node.widgets.map((widget, widgetIndex) => widget && typeof widget === 'object' && !Array.isArray(widget) ? widget : ({
          name: `widget_${widgetIndex}`, label: `原生参数 ${widgetIndex + 1}`, value: widget,
          promoted: Boolean(node.metadata?.widget_promotions?.[`widget_${widgetIndex}`]),
          value_type: typeof widget === 'number' ? (Number.isInteger(widget) ? 'int' : 'float') : typeof widget === 'boolean' ? 'bool' : 'string',
        }))
      : Object.entries(inputs)
          // 过滤掉连线引用数组（如 ["1", 0]），避免将连线数据误显示为卡片 widget
          .filter(([_, v]) => !(Array.isArray(v) && v.length >= 2))
          .map(([name, v]) => ({
            name,
            value: v,
            value_type:
              typeof v === "number"
                ? Number.isInteger(v)
                  ? "int"
                  : "float"
                : typeof v === "boolean"
                ? "bool"
                : "string",
          }));

    const nodeId = String(node.node_id ?? node.id ?? index + 1);

    // 若 outputs 为空，从流出连线中推导该节点的输出端口
    let outputs = Array.isArray(node.raw_payload?.outputs) ? node.raw_payload.outputs : node.outputs;
    if (
      !outputs ||
      (Array.isArray(outputs) && outputs.length === 0) ||
      (typeof outputs === "object" && Object.keys(outputs).length === 0)
    ) {
      const outgoing = normalizedLinks.filter((lk) => lk.from_node === nodeId);
      if (outgoing.length > 0) {
        const derived = {};
        outgoing.forEach((lk, oIdx) => {
          const tName = String(lk.target_slot ?? lk.to_slot ?? "out");
          let dType = "MODEL";
          if (/clip|positive|negative|prompt/i.test(tName)) dType = "CLIP";
          else if (/model/i.test(tName)) dType = "MODEL";
          else if (/latent|samples/i.test(tName)) dType = "LATENT";
          else if (/vae/i.test(tName)) dType = "VAE";
          else if (/image/i.test(tName)) dType = "IMAGE";
          const portKey = String(lk.source_slot ?? lk.from_slot ?? oIdx);
          if (!derived[portKey]) {
            derived[portKey] = { name: dType, type: dType, data_type: dType };
          }
        });
        outputs = derived;
      }
    }

    return {
      ...node,
      node_id: nodeId,
      id: nodeId,
      class_type: node.class_type || node.kind || "Node",
      title: node.title || node.name || node.kind || "Node",
      x: geometry.x,
      y: geometry.y,
      width: geometry.width,
      height: geometry.height,
      category: node.category || "node",
      inputs,
      input_ports: Array.isArray(node.raw_payload?.inputs) ? node.raw_payload.inputs : inputs,
      outputs: outputs || {},
      widgets,
    };
  });

  const actuatorParams = deriveActuatorParamsFromWidgets(nodes, value.actuator_params);

  return {
    ...value,
    workflow_id: value.workflow_id || raw?.workflow_id,
    nodes,
    links: normalizedLinks,
    connections: normalizedLinks,
    actuator_params: actuatorParams,
    env_diff: value.env_diff || {},
    name: value.name || "workflow",
  };
}

/**
 * 提取列表以节点 widget.promoted 为基准真源，与已有 actuator_params 智能合并。
 */
function deriveActuatorParamsFromWidgets(nodes, existingParams = []) {
  const paramsMap = new Map();
  if (Array.isArray(existingParams)) {
    for (const p of existingParams) {
      if (p && p.node_id && p.field_name) {
        paramsMap.set(`${p.node_id}:${p.field_name}`, { ...p });
      }
    }
  }

  const derived = [];
  for (const node of nodes || []) {
    const nid = String(node.node_id ?? node.id ?? "");
    for (const w of node.widgets || []) {
      if (!w || !w.promoted) continue;
      const key = `${nid}:${w.name}`;
      const existing = paramsMap.get(key) || {};
      derived.push({
        ...existing,
        node_id: nid,
        field_name: String(w.name),
        field_value: w.value !== undefined ? w.value : existing.field_value,
        label: w.label || existing.label || `${node.title || node.name || "Node"} · ${w.name}`,
        value_type: w.value_type || w.field_type || existing.value_type || "string",
        min_val: w.min_val ?? existing.min_val,
        max_val: w.max_val ?? existing.max_val,
        step: w.step ?? existing.step,
        options: w.options || existing.options,
        class_type: node.class_type || node.kind || existing.class_type,
        node_title: node.title || node.name || node.kind || existing.node_title,
      });
    }
  }

  if (derived.length === 0 && Array.isArray(existingParams) && existingParams.length > 0) {
    return existingParams;
  }
  return derived;
}

async function apiFetch(url, options = {}) {
  const authRevision = window.GWAuthGate?.revision;
  if (!window.GWAuthGate?.isAuthenticated()) {
    const error = new Error('请先登录后使用工作流'); error.status = 401; throw error;
  }
  const targetUrl = targetApiUrl(url, options);
  const { onRequestStart, ...requestOptions } = { credentials: 'same-origin', ...options };
  // 后端统一以 {x, y} 形态保存节点位置：出站时把前端的扁平坐标合并回 position。
  const toBackendNode = (node) => expandNodePosition(node);
  const currentRevision = () => state.currentWorkflow?.revision ?? state.currentWorkflow?.version ?? 1;
  if (url.endsWith('/name') && options.method === 'PUT' && options.body) {
    const body = JSON.parse(options.body);
    requestOptions.body = JSON.stringify({ name: body.name, expected_version: body.expected_version ?? currentRevision() });
  } else if (/\/item\/[^/]+\/folder$/.test(url) && options.method === 'PUT' && options.body) {
    const body = JSON.parse(options.body);
    requestOptions.body = JSON.stringify({ folder_id: body.folder_id, expected_version: body.expected_version });
  } else if (/\/item\/[^/]+\/params$/.test(url) && options.method === 'PUT' && options.body) {
    const body = JSON.parse(options.body);
    requestOptions.body = JSON.stringify({ widget_updates: body.widget_updates || [], positions: body.positions || [], expected_version: body.expected_version });
  } else if (/\/item\/[^/]+$/.test(url) && options.method === 'PUT' && options.body) {
    const body = JSON.parse(options.body);
    requestOptions.body = JSON.stringify({ payload: { ...normalizeMatureWorkflow(body.workflow || body), nodes: (body.workflow?.nodes || body.nodes || []).map(toBackendNode) }, expected_version: body.expected_version ?? currentRevision(), source: body.source || 'canvas' });
  }
  if (onRequestStart) onRequestStart(); const resp = await (typeof window !== 'undefined' && window.GW?.apiFetch ? window.GW.apiFetch : fetch)(targetUrl, requestOptions);
  const data = await resp.json().catch(() => ({}));
  if (!resp.ok) {
    const detail = data?.detail; const msg = detail?.message || detail || data?.message || `请求失败 (${resp.status})`; const error = new Error(msg); error.status = resp.status;
    // 透传统一错误包里的 CAS 元数据，供参数保存按服务端当前版本自愈。
    if (detail?.code) error.code = detail.code;
    // 保留统一错误包的跳转元数据（如 settings_path），只接受站内相对路径。
    if (typeof detail?.settings_path === 'string' && detail.settings_path.startsWith('/') && !detail.settings_path.startsWith('//')) error.settings_path = detail.settings_path;
    if (Number.isFinite(detail?.expected_version)) error.expected_version = detail.expected_version;
    if (Number.isFinite(detail?.current_version)) error.current_version = detail.current_version;
    // 挂载 detail 对象（当 detail 为对象时），供 409 COMFY_ADAPTER_CONFLICT 等错误使用
    if (detail && typeof detail === 'object') error.detail = detail;
    if (resp.status === 401) {
      if (window.GWAuthGate?.revision === authRevision) { clearInterval(state.comfySyncTimer); clearInterval(state.pollTimer); }
      window.GWAuthGate?.invalidate(401, authRevision, 'workflow');
    }
    throw error;
  }
  if (window.GWAuthGate?.revision !== authRevision || !window.GWAuthGate?.isAuthenticated()) {
    const error = new Error('登录状态已变化，请重新打开工作流'); error.status = 401; throw error;
  }
  if (data.data_gaps?.includes('asset_hub_registration_pending')) showToast('文档或素材已保存，统一资产登记待恢复', true);
  if (/\/export\/[^/]+$/.test(url)) return data.workflow || data;
  if (/\/auto-layout\/[^/]+$/.test(url)) return normalizeMatureWorkflow(data);
  if (/\/compare-local\/[^/]+$/.test(url)) return data;
  if (url.endsWith('/list')) return { ...data, items: data.items || data.document_summaries || [], folders: data.folders || [] };
  if (/\/item\/[^/]+$/.test(url) || /parse-(?:link|upload)$/.test(url)) return normalizeMatureWorkflow(data);
  if (/\/folders$/.test(url) && requestOptions.method === 'POST') return data.folder || data;
  if (/\/folders\//.test(url)) return data.folder || data;
  return data;
}


function renderReparseNotice(wf) {
  const viewport = wfGet('canvasViewport');
  let notice = wfGet('workflowReparseNotice');
  if (!wf?.needs_reparse) { notice?.remove?.(); return; }
  if (!notice && viewport?.parentNode && typeof document.createElement === 'function') {
    notice = document.createElement('div');
    notice.id = 'workflowReparseNotice';
    notice.className = 'workflow-reparse-notice gw-type-body-sm';
    notice.setAttribute?.('role', 'status');
    notice.style.cssText = 'display:flex;align-items:center;gap:10px;padding:6px 12px;border:1px solid #dfc384;border-radius:6px;margin:6px 0;';
    viewport.parentNode.insertBefore(notice, viewport);
  }
  if (!notice) return;
  notice.innerHTML = `<span>⚠️ 该工作流由旧版本保存，连线槽位可能不正确，建议重新解析（原版本会保留）。</span>`
    + `<button type="button" class="hw-btn btn-size-sm" id="btnWorkflowReparse">重新解析</button>`;
  wfGet('btnWorkflowReparse')?.addEventListener?.('click', () => reparseCurrentWorkflow());
}

/**
 * 调用 POST /workflows/{id}/reparse（携带 expected_version）。
 * 409 版本冲突：刷新工作流取最新版本后自动重试一次；再冲突则提示用户。
 * 422 REPARSE_SOURCE_UNAVAILABLE：提示「来源不可用」，数据未修改。
 */
async function reparseCurrentWorkflow() {
  const wf = state.currentWorkflow;
  if (!wf?.workflow_id || state.reparseRunning) return 'skipped';
  const id = wf.workflow_id;
  const btn = wfGet('btnWorkflowReparse');
  state.reparseRunning = true;
  if (btn) btn.disabled = true;
  const refresh = async () => {
    const fresh = normalizeMatureWorkflow(await apiFetch(`${WORKFLOW_API}/item/${encodeURIComponent(id)}`));
    if (state.currentWorkflow?.workflow_id === id) setCurrentWorkflow(fresh, { autoFit: false });
    return fresh;
  };
  const post = (version) => apiFetch(`${WORKFLOW_API}/workflows/${encodeURIComponent(id)}/reparse`, {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ expected_version: version }) });
  const versionOf = (value) => Number(value?.revision ?? value?.version ?? 1);
  try {
    let result;
    try {
      result = await post(versionOf(wf));
    } catch (error) {
      if (error.status !== 409) throw error;
      const fresh = await refresh();
      if (!fresh?.needs_reparse) { showToast('工作流已被更新，无需重新解析'); return 'refreshed'; }
      try { result = await post(versionOf(fresh)); }
      catch (retryError) {
        if (retryError.status === 409) { showToast('重新解析失败：工作流正在被其他操作修改，请稍后再试', true); return 'conflict'; }
        throw retryError;
      }
    }
    await refresh();
    showToast(result?.reparse_performed === false ? '工作流已是最新解析结果' : `重新解析完成，已生成新版本 v${String(result?.version ?? '').padStart(3, '0')}`);
    return 'ok';
  } catch (error) {
    if (error.status === 422) { showToast('来源不可用：保存的原始来源无法重新解析，工作流未做任何修改', true); return 'source_unavailable'; }
    showToast(`重新解析失败：${error.message}`, true);
    return 'error';
  } finally {
    state.reparseRunning = false;
    const current = wfGet('btnWorkflowReparse');
    if (current) current.disabled = false;
  }
}


function renderEnvironmentDiff(wf) {
  const diff = wf.env_diff || {};
  const totalN = diff.required_nodes_count ?? diff.total_nodes_required ?? 0;
  const verified = diff.status === "compared" && totalN > 0;
  const instN = diff.installed_nodes_count || 0;
  const totalM = diff.required_models_count ?? diff.total_models_required ?? 0;
  const instM = diff.installed_models_count || 0;

  wfGet("diffNodeRatio").textContent = verified ? `${instN} / ${totalN}` : "未确认";
  wfGet("diffModelRatio").textContent = verified ? `${instM} / ${totalM}` : "未确认";

  const nPct = !verified ? 0 : totalN > 0 ? Math.round((instN / totalN) * 100) : 100;
  const mPct = !verified ? 0 : totalM > 0 ? Math.round((instM / totalM) * 100) : 100;

  const nBar = wfGet("diffNodeBar");
  const mBar = wfGet("diffModelBar");
  nBar.style.width = `${nPct}%`;
  nBar.style.background = nPct === 100 ? "#34d399" : "#f59e0b";
  mBar.style.width = `${mPct}%`;
  mBar.style.background = mPct === 100 ? "#34d399" : "#f43f5e";

  const container = wfGet("missingItemsContainer");
  const cardsHtml = [];

  for (const m of diff.missing_models || []) {
    const dlBtn = m.download_url
      ? `<a class="mini-link-btn" href="${escapeHtml(m.download_url)}" target="_blank" rel="noopener noreferrer" title="打开模型下载直链">⬇ HF直链</a>`
      : "";
    cardsHtml.push(`
      <div class="missing-item-card">
        <div class="missing-item-head">
          <span style="font-weight:700;">[缺失模型 · ${escapeHtml(m.model_type)}]</span>
          ${dlBtn}
        </div>
        <div class="missing-item-title">${escapeHtml(m.filename)}</div>
      </div>
    `);
  }

  for (const ctype of diff.missing_nodes || []) {
    cardsHtml.push(`
      <div class="missing-item-card node-warn">
        <div class="missing-item-head">
          <span style="font-weight:700;">[缺失节点 · CUSTOM NODE]</span>
          <span>ComfyUI Manager</span>
        </div>
        <div class="missing-item-title">${escapeHtml(ctype)}</div>
      </div>
    `);
  }

  if (!verified) {
    cardsHtml.length = 0;
    cardsHtml.push(`<div class="missing-item-card node-warn">${escapeHtml(diff.diagnostic_message || "尚未诊断，本地环境就绪状态未知")}</div>`);
  } else if (cardsHtml.length === 0) {
    cardsHtml.push(`
      <div class="missing-item-card ready-ok">
        <div class="missing-item-head">
          <span style="font-weight:700;">✓ 本地环境 100% 齐备</span>
        </div>
        <div style="font-size:var(--gw-type-body-sm);">所有节点与模型均已在本地就绪，可直接本地运行！</div>
      </div>
    `);
  }

  container.innerHTML = cardsHtml.join("");
  wfGet("diffSummaryText").textContent = diff.diagnostic_message || "";
  wfGet("recommendedTargetHint").textContent =
    !verified ? "状态未知，请先完成诊断" : diff.recommended_target === "local_comfy" ? "推荐: 本地 ComfyUI 运行" : "推荐: RH 云端免装运行";
}


Object.assign(_gwWorkflowRegistry, { targetApiUrl, apiFetch, normalizeMatureWorkflow, deriveActuatorParamsFromWidgets, renderReparseNotice, reparseCurrentWorkflow, renderEnvironmentDiff });
