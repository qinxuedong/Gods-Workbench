/**
 * Copyright 2026 qinxuedong (Gods-Workbench Authors)
 * SPDX-License-Identifier: FSL-1.1-Apache-2.0
 *
 * Licensed under the Functional Source License, Version 1.1, Apache 2.0
 * Future License (the "License"); you may not use this file except in
 * compliance with the License. You may obtain a copy of the License at
 *     https://fsl.software/
 *
 * Unless required by applicable law or agreed to in writing, software
 * distributed under the License is distributed on an "AS IS" BASIS,
 * WITHOUT WARRANTIES OR CONDITIONS OF ANY KIND, either express or implied.
 * See the License for the specific language governing permissions and
 * limitations under the License.
 *
 * canvas-node-cards.js — 智能画布 5 大类 15 种常用节点卡片组件库（QIN-768）
 * 对齐 GET /api/canvases/node-catalog 单一真源、GW-UI-SEL-01 与 GW-UI-THM-01。
 */

(function (global) {
  'use strict';

  const PORT_COLORS = Object.freeze({
    TEXT: 'rgb(56 189 248)',
    MODEL: 'rgb(223 195 132)',
    CLIP: 'rgb(56 189 248)',
    CONDITIONING: 'rgb(56 189 248)',
    IMAGE: 'rgb(16 185 129)',
    VIDEO: 'rgb(223 195 132)',
    AUDIO: 'rgb(56 189 248)',
    MASK: 'rgb(244 114 182)',
    LATENT: 'rgb(192 132 252)',
    VAE: 'rgb(244 63 94)',
    ANY: 'rgb(223 195 132)',
    CONDITION: 'rgb(165 243 252)',
    DEFAULT: 'rgb(148 163 184)',
  });

  const CATEGORY_META = Object.freeze({
    input_asset: { label: '输入与素材', badge: 'INPUT' },
    script_camera: { label: '编剧与镜头', badge: 'SCRIPT' },
    ai_generate: { label: 'AI 多模态生成', badge: 'GEN' },
    review_control: { label: '审批与控流', badge: 'CTRL' },
    group_export: { label: '编组与落盘', badge: 'OUT' },
  });

  const SHOT_SIZE_OPTIONS = [
    { value: 'extreme_wide', label: '大远景 (EWS)' },
    { value: 'wide', label: '全景 (WS)' },
    { value: 'medium', label: '中景 (MS)' },
    { value: 'close_up', label: '近景/特写 (CU)' },
    { value: 'extreme_close_up', label: '大特写 (ECU)' },
  ];

  const ASPECT_RATIO_OPTIONS = [
    { value: '16:9', label: '16:9 横屏' },
    { value: '9:16', label: '9:16 竖屏' },
    { value: '1:1', label: '1:1 方形' },
    { value: '2.39:1', label: '2.39:1 宽银幕' },
    { value: '4:3', label: '4:3 复古' },
  ];

  const RESOLUTION_OPTIONS = [
    { value: '1k', label: '1K 标准' },
    { value: '2k', label: '2K 高清' },
    { value: '4k', label: '4K 超清' },
  ];

  const MOVEMENT_OPTIONS = [
    { value: 'static', label: '固定机位 (Static)' },
    { value: 'push_in', label: '推镜 (Push In)' },
    { value: 'pull_out', label: '拉镜 (Pull Out)' },
    { value: 'pan_left', label: '左摇 (Pan Left)' },
    { value: 'pan_right', label: '右摇 (Pan Right)' },
    { value: 'orbit', label: '环绕 (Orbit)' },
    { value: 'handheld', label: '手持跟拍 (Handheld)' },
  ];

  const GATE_DECISION_OPTIONS = [
    { value: 'boolean', label: '布尔通过/驳回 (boolean)' },
    { value: 'choice', label: '多分支选择 (choice)' },
    { value: 'scoring', label: '评分阈值 (scoring)' },
  ];

  const RUN_STATE_LABELS = Object.freeze({
    idle: '待命',
    pending: '排队中',
    accepted: '已受理',
    running: '运行中',
    waiting_review: '待审批',
    paused: '已暂停',
    completed: '已完成',
    failed: '失败',
    cancelled: '已取消',
  });

  function escapeHtml(value) {
    return String(value ?? '').replace(/[&<>"']/g, (ch) => ({
      '&': '&amp;',
      '<': '&lt;',
      '>': '&gt;',
      '"': '&quot;',
      "'": '&#39;',
    }[ch]));
  }

  function deepClone(value) {
    if (value === null || value === undefined) return value;
    try {
      return JSON.parse(JSON.stringify(value));
    } catch (_) {
      return value;
    }
  }

  function normalizePortMaxConnections(value) {
    if (value === null) return null;
    if (value === undefined) return 1;
    const num = Number(value);
    return Number.isFinite(num) && num >= 1 ? Math.floor(num) : 1;
  }

  function dedupePorts(inPorts, outPorts) {
    const seen = new Set();
    const result = [];
    [...(inPorts || []), ...(outPorts || [])].forEach((p) => {
      const portId = String(p?.port_id || p?.name || '').trim();
      if (!portId || seen.has(portId)) return;
      seen.add(portId);
      const entry = {
        port_id: portId,
        data_type: String(p?.data_type || 'TEXT').toUpperCase(),
      };
      if (p && Object.prototype.hasOwnProperty.call(p, 'max_connections')) {
        entry.max_connections = normalizePortMaxConnections(p.max_connections);
      }
      result.push(entry);
    });
    return result;
  }

  function buildNodeFromCatalog(spec, overrides = {}) {
    if (!spec || !spec.kind) {
      throw new Error('缺少有效的节点目录项');
    }
    const inPorts = (Array.isArray(spec.inputs) ? spec.inputs : []).map((p) => ({
      port_id: p.port_id,
      name: p.label || p.port_id,
      data_type: p.data_type || 'TEXT',
      required: Boolean(p.required),
      max_connections: normalizePortMaxConnections(p.max_connections),
    }));
    const outPorts = (Array.isArray(spec.outputs) ? spec.outputs : []).map((p) => ({
      port_id: p.port_id,
      name: p.label || p.port_id,
      data_type: p.data_type || 'TEXT',
    }));
    const suffix = overrides.entity_id
      || `nd-${String(spec.kind).replace(/[^a-z0-9]+/gi, '-')}-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`;
    const params = Object.assign(
      {},
      deepClone(spec.default_params || {}),
      deepClone(overrides.params || {})
    );
    const node = {
      entity_id: suffix,
      kind: spec.kind,
      category: spec.category || 'input_asset',
      title: overrides.title || spec.label_zh || spec.kind,
      icon_key: spec.icon_key || spec.kind,
      position: overrides.position
        ? { x: Math.round(Number(overrides.position.x) || 0), y: Math.round(Number(overrides.position.y) || 0) }
        : { x: 80, y: 80 },
      refs: Object.assign({ asset_id: null, job_id: null }, overrides.refs || {}),
      in_ports: inPorts,
      out_ports: outPorts,
      ports: dedupePorts(inPorts, outPorts),
      params,
    };
    if (spec.kind === 'gate' && global.GodCanvasGateNode?.normalizeCondition) {
      node.condition = global.GodCanvasGateNode.normalizeCondition({
        decision_type: params.decision_type,
        options: params.options,
        threshold: params.threshold,
      });
    }
    return node;
  }

  function getPortColor(dataType) {
    const key = String(dataType || 'DEFAULT').toUpperCase();
    return PORT_COLORS[key] || PORT_COLORS.DEFAULT;
  }

  function renderSelectHtml(paramKey, currentValue, options, ariaLabel) {
    const val = String(currentValue ?? '');
    const optsHtml = options.map((opt) => {
      const selected = String(opt.value) === val ? ' selected' : '';
      return `<option value="${escapeHtml(opt.value)}"${selected}>${escapeHtml(opt.label)}</option>`;
    }).join('');
    return `<select class="gw-canvas-field-select gw-native-select-input" data-gw-select="true" data-param-key="${escapeHtml(paramKey)}" aria-label="${escapeHtml(ariaLabel)}">${optsHtml}</select>`;
  }

  function filterAssetsByMedia(assets, mediaType) {
    if (!Array.isArray(assets)) return [];
    const target = String(mediaType || '').toLowerCase();
    return assets.filter((item) => {
      if (!item || !item.asset_id) return false;
      const kind = String(item.kind || item.media_type || item.type || '').toLowerCase();
      const mime = String(item.mime_type || item.mime || '').toLowerCase();
      if (!target) return true;
      return kind.includes(target) || mime.startsWith(`${target}/`);
    });
  }

  function resolveAssetPreviewUrl(asset) {
    if (!asset) return '';
    return asset.thumb_url || asset.thumbnail_url || asset.preview_url || asset.url || asset.media_url || '';
  }

  function renderAssetMediaPreview(mediaType, asset, fallbackPath) {
    const previewUrl = resolveAssetPreviewUrl(asset);
    const label = asset?.title || asset?.filename || asset?.display_path || fallbackPath || '未选择素材';
    if (!previewUrl) {
      return `
        <div class="gw-canvas-media-preview is-empty" data-media-type="${escapeHtml(mediaType)}">
          <span class="gw-canvas-media-placeholder">${escapeHtml(label)}</span>
        </div>
      `;
    }
    if (mediaType === 'image') {
      return `
        <div class="gw-canvas-media-preview" data-media-type="image">
          <img src="${escapeHtml(previewUrl)}" alt="${escapeHtml(label)}" loading="lazy" />
        </div>
      `;
    }
    if (mediaType === 'video') {
      return `
        <div class="gw-canvas-media-preview" data-media-type="video">
          <video src="${escapeHtml(previewUrl)}" muted playsinline preload="metadata" controls></video>
        </div>
      `;
    }
    return `
      <div class="gw-canvas-media-preview is-audio" data-media-type="audio">
        <audio src="${escapeHtml(previewUrl)}" controls preload="metadata"></audio>
      </div>
    `;
  }

  function renderRadarSvg(params) {
    const az = Number(params?.azimuth_deg) || 0;
    const el = Number(params?.elevation_deg) || 0;
    const focal = Number(params?.focal_length_mm) || 35;
    const rad = ((az - 90) * Math.PI) / 180;
    const dist = Math.max(18, Math.min(34, 42 - Math.abs(el) * 0.25));
    const cx = 48 + Math.cos(rad) * dist;
    const cy = 48 + Math.sin(rad) * dist;
    return `
      <div class="gw-canvas-radar-embed" data-radar-embed="true">
        <svg viewBox="0 0 96 96" width="84" height="84" aria-label="机位雷达俯视示意图">
          <circle cx="48" cy="48" r="38" fill="none" stroke="rgb(223 195 132 / 0.28)" stroke-width="1" />
          <circle cx="48" cy="48" r="22" fill="none" stroke="rgb(223 195 132 / 0.18)" stroke-dasharray="3 3" stroke-width="1" />
          <line x1="48" y1="10" x2="48" y2="86" stroke="rgb(148 163 184 / 0.2)" stroke-width="1" />
          <line x1="10" y1="48" x2="86" y2="48" stroke="rgb(148 163 184 / 0.2)" stroke-width="1" />
          <line x1="${cx.toFixed(1)}" y1="${cy.toFixed(1)}" x2="48" y2="48" stroke="rgb(223 195 132)" stroke-width="1.6" />
          <circle cx="48" cy="48" r="4" fill="rgb(56 189 248)" />
          <circle cx="${cx.toFixed(1)}" cy="${cy.toFixed(1)}" r="4.5" fill="rgb(223 195 132)" />
        </svg>
        <div class="gw-canvas-radar-readout">
          <span>${escapeHtml(focal)}mm</span>
          <span>方位 ${escapeHtml(az)}°</span>
          <span>俯仰 ${escapeHtml(el)}°</span>
        </div>
      </div>
    `;
  }

  function renderCardBody(node, ctx) {
    const kind = String(node.kind || '');
    const params = node.params && typeof node.params === 'object' ? node.params : {};
    const runtime = ctx?.runtimeState || {};
    const assets = Array.isArray(ctx?.projectAssets) ? ctx.projectAssets : [];
    const findAsset = (id) => assets.find((a) => a && a.asset_id === id) || null;

    if (kind === 'text_prompt') {
      return `
        <div class="gw-canvas-card-fields">
          <label class="gw-canvas-field-label">提示词正文</label>
          <textarea class="gw-canvas-field-textarea" rows="3" data-param-key="text" placeholder="输入分镜、画面或系统提示词...">${escapeHtml(params.text || '')}</textarea>
          <label class="gw-canvas-field-label">负向提示词</label>
          <input class="gw-canvas-field-input" type="text" data-param-key="negative_prompt" value="${escapeHtml(params.negative_prompt || '')}" placeholder="可选：排除元素" />
        </div>
      `;
    }

    if (kind === 'image_asset' || kind === 'video_asset' || kind === 'audio_asset') {
      const mediaType = kind.split('_')[0];
      const matched = filterAssetsByMedia(assets, mediaType);
      const selectedId = String(params.asset_id || node.refs?.asset_id || '');
      const selectedAsset = findAsset(selectedId);
      const assetOptions = [{ value: '', label: matched.length ? '选择项目素材...' : '暂无匹配素材' }].concat(
        matched.map((item) => ({
          value: item.asset_id,
          label: item.title || item.filename || item.display_path || item.asset_id,
        }))
      );
      if (selectedId && !matched.some((item) => item.asset_id === selectedId)) {
        assetOptions.push({ value: selectedId, label: `${selectedId}（已引用）` });
      }
      return `
        <div class="gw-canvas-card-fields">
          <label class="gw-canvas-field-label">项目资产选择</label>
          ${renderSelectHtml('asset_id', selectedId, assetOptions, '选择项目资产')}
          ${renderAssetMediaPreview(mediaType, selectedAsset, params.display_path)}
        </div>
      `;
    }

    if (kind === 'llm_generate') {
      return `
        <div class="gw-canvas-card-fields">
          <label class="gw-canvas-field-label">系统提示词</label>
          <input class="gw-canvas-field-input" type="text" data-param-key="system_prompt" value="${escapeHtml(params.system_prompt || '')}" placeholder="角色/格式指令" />
          <label class="gw-canvas-field-label">补充提示词</label>
          <textarea class="gw-canvas-field-textarea" rows="2" data-param-key="prompt" placeholder="扩写或拆解指令...">${escapeHtml(params.prompt || '')}</textarea>
          <div class="gw-canvas-field-row">
            <div class="gw-canvas-field-col">
              <label class="gw-canvas-field-label">模型</label>
              <input class="gw-canvas-field-input" type="text" data-param-key="model" value="${escapeHtml(params.model || '')}" placeholder="默认路由" />
            </div>
            <div class="gw-canvas-field-col gw-canvas-field-col-sm">
              <label class="gw-canvas-field-label">温度</label>
              <input class="gw-canvas-field-input" type="number" step="0.1" min="0" max="2" data-param-key="temperature" value="${escapeHtml(params.temperature ?? 0.7)}" />
            </div>
          </div>
        </div>
      `;
    }

    if (kind === 'shot_frame') {
      return `
        <div class="gw-canvas-card-fields">
          <div class="gw-canvas-field-row">
            <div class="gw-canvas-field-col">
              <label class="gw-canvas-field-label">镜头编码</label>
              <input class="gw-canvas-field-input" type="text" data-param-key="shot_code" value="${escapeHtml(params.shot_code || 'SC01_SH001')}" />
            </div>
            <div class="gw-canvas-field-col gw-canvas-field-col-sm">
              <label class="gw-canvas-field-label">时长(s)</label>
              <input class="gw-canvas-field-input" type="number" step="0.5" min="0.1" data-param-key="duration_sec" value="${escapeHtml(params.duration_sec ?? 3)}" />
            </div>
          </div>
          <div class="gw-canvas-field-row">
            <div class="gw-canvas-field-col">
              <label class="gw-canvas-field-label">景别</label>
              ${renderSelectHtml('shot_size', params.shot_size || 'medium', SHOT_SIZE_OPTIONS, '景别')}
            </div>
            <div class="gw-canvas-field-col">
              <label class="gw-canvas-field-label">画幅</label>
              ${renderSelectHtml('aspect_ratio', params.aspect_ratio || '16:9', ASPECT_RATIO_OPTIONS, '画幅比例')}
            </div>
          </div>
        </div>
      `;
    }

    if (kind === 'camera_radar') {
      return `
        <div class="gw-canvas-card-fields">
          ${renderRadarSvg(params)}
          <div class="gw-canvas-field-row">
            <div class="gw-canvas-field-col gw-canvas-field-col-sm">
              <label class="gw-canvas-field-label">焦段(mm)</label>
              <input class="gw-canvas-field-input" type="number" min="8" max="400" data-param-key="focal_length_mm" value="${escapeHtml(params.focal_length_mm ?? 35)}" />
            </div>
            <div class="gw-canvas-field-col">
              <label class="gw-canvas-field-label">运镜</label>
              ${renderSelectHtml('movement', params.movement || 'static', MOVEMENT_OPTIONS, '运镜方式')}
            </div>
          </div>
          <div class="gw-canvas-field-row">
            <div class="gw-canvas-field-col">
              <label class="gw-canvas-field-label">方位角(°)</label>
              <input class="gw-canvas-field-input" type="number" min="-180" max="180" data-param-key="azimuth_deg" value="${escapeHtml(params.azimuth_deg ?? 0)}" />
            </div>
            <div class="gw-canvas-field-col">
              <label class="gw-canvas-field-label">俯仰角(°)</label>
              <input class="gw-canvas-field-input" type="number" min="-90" max="90" data-param-key="elevation_deg" value="${escapeHtml(params.elevation_deg ?? 0)}" />
            </div>
          </div>
        </div>
      `;
    }

    if (kind === 'image_generate' || kind === 'video_i2v') {
      const isVideo = kind === 'video_i2v';
      const outputAssetId = (runtime.output_asset_ids && runtime.output_asset_ids[0])
        || runtime.output?.asset_id
        || node.refs?.asset_id
        || '';
      const outAsset = findAsset(outputAssetId) || (runtime.output?.preview_url ? { preview_url: runtime.output.preview_url, title: outputAssetId } : null);
      return `
        <div class="gw-canvas-card-fields">
          <div class="gw-canvas-field-row">
            <div class="gw-canvas-field-col">
              <label class="gw-canvas-field-label">模型</label>
              <input class="gw-canvas-field-input" type="text" data-param-key="model" value="${escapeHtml(params.model || '')}" placeholder="默认模型" />
            </div>
            <div class="gw-canvas-field-col">
              <label class="gw-canvas-field-label">画幅</label>
              ${renderSelectHtml('aspect_ratio', params.aspect_ratio || '16:9', ASPECT_RATIO_OPTIONS, '画幅比例')}
            </div>
          </div>
          <div class="gw-canvas-field-row">
            ${isVideo
              ? `<div class="gw-canvas-field-col">
                  <label class="gw-canvas-field-label">时长(秒)</label>
                  <input class="gw-canvas-field-input" type="number" min="1" max="30" data-param-key="duration_sec" value="${escapeHtml(params.duration_sec ?? 5)}" />
                </div>`
              : `<div class="gw-canvas-field-col">
                  <label class="gw-canvas-field-label">分辨率</label>
                  ${renderSelectHtml('resolution_type', params.resolution_type || '2k', RESOLUTION_OPTIONS, '分辨率档位')}
                </div>`}
            <div class="gw-canvas-field-col">
              <label class="gw-canvas-field-label">目标分桶</label>
              <input class="gw-canvas-field-input" type="text" data-param-key="bucket" value="${escapeHtml(params.bucket || (isVideo ? '04_clips' : '02_references'))}" />
            </div>
          </div>
          <input class="gw-canvas-field-input" type="text" data-param-key="prompt" value="${escapeHtml(params.prompt || '')}" placeholder="${isVideo ? '运镜提示词（可选）' : '兜底提示词（可选）'}" />
          ${outAsset ? renderAssetMediaPreview(isVideo ? 'video' : 'image', outAsset, outputAssetId) : ''}
        </div>
      `;
    }

    if (kind === 'audio_tts') {
      const outputAssetId = (runtime.output_asset_ids && runtime.output_asset_ids[0]) || runtime.output?.asset_id || '';
      const outAsset = findAsset(outputAssetId) || (runtime.output?.preview_url ? { preview_url: runtime.output.preview_url, title: outputAssetId } : null);
      return `
        <div class="gw-canvas-card-fields">
          <textarea class="gw-canvas-field-textarea" rows="2" data-param-key="text" placeholder="台词文本（可由上游输入）">${escapeHtml(params.text || '')}</textarea>
          <div class="gw-canvas-field-row">
            <div class="gw-canvas-field-col">
              <label class="gw-canvas-field-label">音色</label>
              <input class="gw-canvas-field-input" type="text" data-param-key="voice" value="${escapeHtml(params.voice || 'default')}" />
            </div>
            <div class="gw-canvas-field-col gw-canvas-field-col-sm">
              <label class="gw-canvas-field-label">语速</label>
              <input class="gw-canvas-field-input" type="number" step="0.1" min="0.5" max="2.0" data-param-key="speed" value="${escapeHtml(params.speed ?? 1.0)}" />
            </div>
          </div>
          ${outAsset ? renderAssetMediaPreview('audio', outAsset, outputAssetId) : ''}
        </div>
      `;
    }

    if (kind === 'workflow_tool') {
      return `
        <div class="gw-canvas-card-fields">
          <label class="gw-canvas-field-label">工作流 ID *</label>
          <input class="gw-canvas-field-input" type="text" data-param-key="workflow_id" value="${escapeHtml(params.workflow_id || '')}" placeholder="例如 wf-txt2img-01" />
          <div class="gw-canvas-field-row">
            <div class="gw-canvas-field-col">
              <label class="gw-canvas-field-label">执行平台</label>
              <input class="gw-canvas-field-input" type="text" data-param-key="platform" value="${escapeHtml(params.platform || '')}" placeholder="工作流执行平台标识" />
            </div>
            <div class="gw-canvas-field-col">
              <label class="gw-canvas-field-label">分桶</label>
              <input class="gw-canvas-field-input" type="text" data-param-key="bucket" value="${escapeHtml(params.bucket || '02_references')}" />
            </div>
          </div>
        </div>
      `;
    }

    if (kind === 'gate') {
      const decisionType = params.decision_type || node.condition?.decision_type || 'boolean';
      const requireHuman = params.require_human_review !== false;
      const isWaiting = runtime.state === 'waiting_review';
      return `
        <div class="gw-canvas-card-fields">
          <div class="gw-canvas-gate-pill">SYSTEM 1 · 语义门禁</div>
          <label class="gw-canvas-field-label">决策类型</label>
          ${renderSelectHtml('decision_type', decisionType, GATE_DECISION_OPTIONS, '门禁决策类型')}
          <label class="gw-canvas-checkbox-row">
            <input type="checkbox" data-param-key="require_human_review" data-param-type="boolean"${requireHuman ? ' checked' : ''} />
            <span>暂停等待人工审批</span>
          </label>
          ${isWaiting ? `
            <div class="gw-canvas-gate-actions">
              <button type="button" class="gw-canvas-mini-btn is-approve" data-action="gate-approve">通过放行</button>
              <button type="button" class="gw-canvas-mini-btn is-reject" data-action="gate-reject">驳回分支</button>
            </div>
          ` : ''}
        </div>
      `;
    }

    if (kind === 'contact_sheet') {
      const cols = Number(params.columns) || 3;
      const previewIds = Array.isArray(runtime.output_asset_ids) ? runtime.output_asset_ids : [];
      const cells = [0, 1, 2].map((idx) => {
        const asset = findAsset(previewIds[idx]);
        const url = resolveAssetPreviewUrl(asset);
        return url
          ? `<span class="gw-canvas-sheet-cell"><img src="${escapeHtml(url)}" alt="印样 ${idx + 1}" /></span>`
          : `<span class="gw-canvas-sheet-cell is-blank">#${idx + 1}</span>`;
      }).join('');
      return `
        <div class="gw-canvas-card-fields">
          <div class="gw-canvas-field-row">
            <div class="gw-canvas-field-col">
              <label class="gw-canvas-field-label">联系表标题</label>
              <input class="gw-canvas-field-input" type="text" data-param-key="title" value="${escapeHtml(params.title || 'contact_sheet')}" />
            </div>
            <div class="gw-canvas-field-col gw-canvas-field-col-sm">
              <label class="gw-canvas-field-label">列数</label>
              <input class="gw-canvas-field-input" type="number" min="1" max="8" data-param-key="columns" value="${escapeHtml(cols)}" />
            </div>
          </div>
          <div class="gw-canvas-sheet-grid" style="grid-template-columns: repeat(${Math.min(4, Math.max(1, cols))}, minmax(0, 1fr));">${cells}</div>
        </div>
      `;
    }

    if (kind === 'scene_swimlane') {
      const members = Array.isArray(params.member_ids) ? params.member_ids : [];
      return `
        <div class="gw-canvas-swimlane-header-bar">
          <input class="gw-canvas-field-input gw-canvas-swimlane-code" type="text" data-param-key="scene_code" value="${escapeHtml(params.scene_code || 'SC01')}" aria-label="场次编号" />
          <input class="gw-canvas-field-input gw-canvas-swimlane-title" type="text" data-param-key="label" value="${escapeHtml(params.label || '场次泳道')}" aria-label="泳道标题" />
          <span class="gw-canvas-swimlane-count">${members.length} 个节点</span>
          <button type="button" class="gw-canvas-mini-btn" data-action="ungroup" title="Shift+G 解组">解组</button>
        </div>
      `;
    }

    if (kind === 'project_export') {
      return `
        <div class="gw-canvas-card-fields">
          <div class="gw-canvas-field-row">
            <div class="gw-canvas-field-col">
              <label class="gw-canvas-field-label">导出名 (ASCII)</label>
              <input class="gw-canvas-field-input" type="text" data-param-key="export_name" value="${escapeHtml(params.export_name || 'canvas_export')}" />
            </div>
            <div class="gw-canvas-field-col gw-canvas-field-col-sm">
              <label class="gw-canvas-field-label">分集</label>
              <input class="gw-canvas-field-input" type="text" data-param-key="episode_code" value="${escapeHtml(params.episode_code || '')}" placeholder="EP01" />
            </div>
          </div>
          <label class="gw-canvas-field-label">目标分桶</label>
          <input class="gw-canvas-field-input" type="text" data-param-key="bucket" value="${escapeHtml(params.bucket || '05_exports')}" />
        </div>
      `;
    }

    // 兜底：旧自定义工作流节点回环展示
    return `
      <div class="gw-canvas-card-fields">
        <div class="gw-canvas-custom-kind-note">自定义节点类型：<code>${escapeHtml(kind || 'custom')}</code></div>
      </div>
    `;
  }

  function renderPortsColumn(ports, direction, ctx = {}) {
    const inputPortCounts = ctx?.inputPortCounts || {};
    return (ports || []).map((p, idx) => {
      const color = getPortColor(p.data_type);
      const portId = p.port_id || p.name || `${direction}_${idx}`;
      const label = p.name || p.label || portId;
      if (direction === 'in') {
        const count = Number(inputPortCounts[portId] || 0);
        const countHtml = count > 1
          ? `<button type="button" class="port-count-badge" data-port-order-trigger="true" data-port-id="${escapeHtml(portId)}" title="点击查看并拖动调整顺序" aria-label="${escapeHtml(label)}已连接 ${count} 个，点击调整顺序">${count}</button>`
          : '';
        return `
          <div class="port-item" data-port-index="${idx}" data-port-id="${escapeHtml(portId)}" data-port-type="in" data-data-type="${escapeHtml(p.data_type || 'DEFAULT')}" title="按住拖到输出端口连线（${escapeHtml(p.data_type || 'DEFAULT')}）">
            <span class="port-dot" style="background:${color};" aria-hidden="true"></span>
            <span class="port-label">${escapeHtml(label)}</span>${countHtml}
          </div>
        `;
      }
      return `
        <div class="port-item" data-port-index="${idx}" data-port-id="${escapeHtml(portId)}" data-port-type="out" data-data-type="${escapeHtml(p.data_type || 'DEFAULT')}" title="按住拖到输入端口连线（${escapeHtml(p.data_type || 'DEFAULT')}）">
          <span class="port-label">${escapeHtml(label)}</span>
          <span class="port-dot" style="background:${color};" aria-hidden="true"></span>
        </div>
      `;
    }).join('');
  }

  function renderNodeCardElement(node, ctx = {}) {
    const isSwimlane = node.kind === 'scene_swimlane';
    const isSelected = Boolean(ctx.selected);
    const runtime = ctx.runtimeState || {};
    const runState = String(runtime.state || 'idle');
    const isBusy = runState === 'submitting' || runState === 'pending' || runState === 'accepted' || runState === 'running';
    const catMeta = CATEGORY_META[node.category] || { label: '节点', badge: 'NODE' };

    const nodeEl = document.createElement('div');
    nodeEl.className = `canvas-workspace-node gw-canvas-card${isSwimlane ? ' is-swimlane' : ''}${isSelected ? ' selected' : ''}`;
    nodeEl.dataset.nodeId = node.entity_id;
    nodeEl.dataset.nodeKind = String(node.kind || '');
    nodeEl.dataset.nodeCategory = String(node.category || '');
    nodeEl.dataset.runState = runState;

    if (global.GodCanvasGateNode?.isGate?.(node)) {
      nodeEl.classList.add('gate-node');
      nodeEl.dataset.gateCondition = global.GodCanvasGateNode
        .normalizeCondition(node.condition || node.params).decision_type;
    }

    nodeEl.style.left = `${Math.round(node.position?.x ?? 50)}px`;
    nodeEl.style.top = `${Math.round(node.position?.y ?? 50)}px`;
    if (isSwimlane && node.bounds) {
      nodeEl.style.width = `${Math.round(node.bounds.width)}px`;
      nodeEl.style.height = `${Math.round(node.bounds.height)}px`;
    }

    const inPorts = Array.isArray(node.in_ports) ? node.in_ports : [];
    const outPorts = Array.isArray(node.out_ports) ? node.out_ports : [];
    const runLabel = RUN_STATE_LABELS[runState] || runState;
    const errorText = runtime.error_message || runtime.error || '';
    const outputSummary = runtime.output?.text
      ? String(runtime.output.text).slice(0, 80)
      : (Array.isArray(runtime.output_asset_ids) && runtime.output_asset_ids.length
        ? `产物：${runtime.output_asset_ids.join(', ')}`
        : '');

    if (isSwimlane) {
      nodeEl.innerHTML = renderCardBody(node, ctx);
    } else {
      nodeEl.innerHTML = `
        <div class="node-header">
          <span class="gw-canvas-cat-badge">${escapeHtml(catMeta.badge)}</span>
          <span class="node-title-text" title="${escapeHtml(node.title || node.entity_id)}">${escapeHtml(node.title || node.entity_id)}</span>
          <span class="node-id-pill">${escapeHtml(node.entity_id)}</span>
        </div>
        <div class="ports-container">
          <div class="ports-col ports-col-in">${renderPortsColumn(inPorts, 'in', ctx)}</div>
          <div class="ports-col ports-col-out">${renderPortsColumn(outPorts, 'out', ctx)}</div>
        </div>
        ${renderCardBody(node, ctx)}
        <div class="gw-canvas-card-footer">
          <span class="gw-canvas-run-badge is-${escapeHtml(runState)}" data-run-badge="true">${escapeHtml(runLabel)}</span>
          <div class="gw-canvas-card-actions">
            <button type="button" class="gw-canvas-mini-btn" data-action="run-single" ${isBusy ? 'disabled' : ''} title="仅执行当前节点">
              ${isBusy ? '运行中…' : '试跑'}
            </button>
            <button type="button" class="gw-canvas-mini-btn is-primary" data-action="run-cascade" ${isBusy ? 'disabled' : ''} title="沿下游级联执行">
              级联
            </button>
          </div>
        </div>
        ${outputSummary ? `<div class="gw-canvas-output-note" title="${escapeHtml(outputSummary)}">${escapeHtml(outputSummary)}</div>` : ''}
        ${errorText ? `<div class="gw-canvas-error-note" role="alert">${escapeHtml(runtime.error_code ? `[${runtime.error_code}] ` : '')}${escapeHtml(errorText)}</div>` : ''}
      `;
    }

    // 阻断卡片内部控件的 mousedown 冒泡到拖拽处理器，并绑定参数与按钮回调
    nodeEl.querySelectorAll('input, textarea, select, button, audio, video').forEach((ctrl) => {
      ctrl.addEventListener('mousedown', (e) => e.stopPropagation());
    });

    nodeEl.querySelectorAll('[data-param-key]').forEach((field) => {
      const key = field.dataset.paramKey;
      const isBoolean = field.dataset.paramType === 'boolean';
      const isNumeric = field.type === 'number';
      const evtName = field.tagName === 'SELECT' || isBoolean ? 'change' : 'input';
      field.addEventListener(evtName, (e) => {
        e.stopPropagation();
        let val;
        if (isBoolean) val = Boolean(field.checked);
        else if (isNumeric) val = field.value === '' ? null : Number(field.value);
        else val = field.value;
        ctx.onParamChange?.(node, key, val);
      });
    });

    nodeEl.querySelectorAll('[data-action]').forEach((btn) => {
      btn.addEventListener('click', (e) => {
        e.stopPropagation();
        const action = btn.dataset.action;
        if (action === 'run-single') ctx.onRunNode?.(node, 'single');
        else if (action === 'run-cascade') ctx.onRunNode?.(node, 'cascade');
        else if (action === 'gate-approve') ctx.onResumeGate?.(node, { decision_type: 'boolean', result: { value: true } });
        else if (action === 'gate-reject') ctx.onResumeGate?.(node, { decision_type: 'boolean', result: { value: false } });
        else if (action === 'ungroup') ctx.onUngroup?.(node);
      });
    });

    if (typeof global.GWNativeSelect?.enhanceAll === 'function') {
      try {
        global.GWNativeSelect.enhanceAll(nodeEl);
      } catch (_) {}
    }

    return nodeEl;
  }

  global.GWCanvasNodeCards = Object.freeze({
    PORT_COLORS,
    CATEGORY_META,
    RUN_STATE_LABELS,
    buildNodeFromCatalog,
    dedupePorts,
    getPortColor,
    normalizePortMaxConnections,
    renderNodeCardElement,
  });
})(window);
