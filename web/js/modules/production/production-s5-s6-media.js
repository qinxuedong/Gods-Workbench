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
 */

(function () {
  'use strict';
  const root = typeof window !== 'undefined' ? window : globalThis;
  const gw = (root.GW = root.GW || {});
  const internal = (gw.internal = gw.internal || {});
  const mods = (internal.productionModules = internal.productionModules || {});

  mods.s5s6Media = function (ctx) {
    const { state } = ctx;
    const esc = (...a) => ctx.esc(...a);
    const isGenerationAlive = (...a) => ctx.isGenerationAlive(...a);
    const requestJson = (...a) => ctx.requestJson(...a);

  // =========================================================================
  // S5 动态样片/I2V、S6 母带导出真接线与 S3～S5 ↔ 智能画布双向穿透
  // =========================================================================

  const SUPPORTED_VIDEO_PROTOCOLS = new Set(['newapi_video', 'jimeng_cli', 'kling_cli', 'libtv_cli']);
  const VALID_ASPECT_RATIOS = new Set(['16:9', '9:16', '1:1']);
  const CANVAS_REFINE_STAGE_SET = new Set(['S3', 'S4', 'S5']);
  const TERMINAL_TASK_STATUSES = new Set(['completed', 'succeeded', 'failed', 'cancelled', 'canceled', 'interrupted', 'unknown']);

  function stopS5TaskPolling() {
    state.s5PollGeneration += 1;
    if (state.s5PollTimers && typeof state.s5PollTimers.forEach === 'function') {
      state.s5PollTimers.forEach(timerId => {
        try { clearTimeout(timerId); } catch (_) {}
      });
      state.s5PollTimers.clear();
    }
    // 清理本轮在途锁与样片代际，防止离开页面/切分集后导致按钮永久锁死（旧回包由 s5PollGeneration / animaticReqSeq 拦截）
    state.animaticReqSeq += 1;
    state.animaticInFlight = false;
    state.i2vInFlight = {};
    state.shotGenInFlight = {};
    renderS5S6Panels();
  }

  function nextIdempotencyKey(action, shotId = '') {
    state.idempotencyNonce += 1;
    const pid = String(state.pipelineId || 'none').replace(/[^A-Za-z0-9_-]/g, '_');
    const sid = String(shotId || 'shot').replace(/[^A-Za-z0-9_-]/g, '_');
    return `qin785-${action}-${pid}-${sid}-${Date.now()}-${state.idempotencyNonce}`;
  }

  function formatBytesHuman(bytes) {
    const n = Number(bytes);
    if (!Number.isFinite(n) || n < 0) return '0 B';
    if (n < 1024) return `${n} B`;
    if (n < 1024 * 1024) return `${(n / 1024).toFixed(1)} KB`;
    return `${(n / (1024 * 1024)).toFixed(2)} MB`;
  }

  function extractStructuredError(error, fallbackMessage = '操作失败') {
    const code = String(error?.detail?.code || error?.code || error?.payload?.detail?.code || '').trim();
    const message = String(error?.detail?.message || error?.payload?.detail?.message || error?.message || fallbackMessage).trim();
    return { code, message, text: code ? `${code}: ${message}` : message };
  }

  function buildCanvasRefineUrl({ stageCode = '', shotId = '', assetId = '', canvasId = '' } = {}) {
    const rawStage = String(stageCode || state.activeStageCode || 'S5').trim().toUpperCase();
    const fromStage = CANVAS_REFINE_STAGE_SET.has(rawStage) ? rawStage : 'S5';
    const params = new URLSearchParams();
    params.set('view', 'canvas');
    if (state.projectId) params.set('project_id', state.projectId);
    if (state.pipelineId) params.set('pipeline_id', state.pipelineId);
    const epId = String(state.activeEpisodeId || state.pipeline?.episode_id || state.pipelineId || '').trim();
    if (epId) params.set('episode_id', epId);
    const resolvedShotId = String(shotId || state.currentShot?.shot_id || state.currentShot?.id || state.activeShotId || '').trim();
    if (resolvedShotId) params.set('shot_id', resolvedShotId);
    params.set('from_stage', fromStage);
    const resolvedCanvasId = String(canvasId || state.currentShot?.canvas_id || state.pipeline?.canvas_id || '').trim();
    if (resolvedCanvasId) params.set('canvas_id', resolvedCanvasId);
    const resolvedAssetId = String(assetId || state.currentShot?.asset_id || '').trim();
    if (resolvedAssetId) params.set('asset_id', resolvedAssetId);
    return `storyboard.html?${params.toString()}`;
  }

  function openInCanvas(options = {}) {
    const url = buildCanvasRefineUrl(options);
    if (typeof window !== 'undefined' && window.location) {
      if (typeof window.location.assign === 'function') {
        window.location.assign(url);
      } else {
        window.location.href = url;
      }
    }
    return url;
  }

  function openCurrentShotInCanvas() {
    const stage = CANVAS_REFINE_STAGE_SET.has(String(state.activeStageCode || '').toUpperCase())
      ? String(state.activeStageCode).toUpperCase()
      : 'S5';
    return openInCanvas({
      stageCode: stage,
      shotId: state.currentShot?.shot_id || state.currentShot?.id || state.activeShotId || '',
      assetId: state.currentShot?.asset_id || '',
      canvasId: state.currentShot?.canvas_id || ''
    });
  }

  function extractS4Shots(stage) {
    const resolvedStage = stage || (state.backboneStages || []).find(s => String(s?.stage_code || '').toUpperCase() === 'S4') || null;
    const merged = new Map();
    const register = (raw) => {
      if (!raw || typeof raw !== 'object') return;
      const id = String(raw.shot_id || raw.id || raw.code || '').trim();
      if (!id) return;
      const prev = merged.get(id) || {};
      const item = {
        shot_id: id,
        name: String(raw.name || raw.title || raw.scene_title || prev.name || id).trim(),
        canvas_id: String(raw.canvas_id || prev.canvas_id || '').trim(),
        entity_id: String(raw.entity_id || prev.entity_id || '').trim(),
        asset_id: String(raw.asset_id || raw.visual_asset_id || prev.asset_id || '').trim(),
        visual_asset_id: String(raw.visual_asset_id || raw.asset_id || prev.visual_asset_id || '').trim(),
        image_url: String(raw.image_url || raw.imageUrl || raw.img || prev.image_url || '').trim(),
        status: String(raw.status || prev.status || 'ready').trim()
      };
      if (raw.duration != null) item.duration = raw.duration;
      else if (prev.duration != null) item.duration = prev.duration;
      if (raw.fallback_duration != null) item.fallback_duration = raw.fallback_duration;
      else if (prev.fallback_duration != null) item.fallback_duration = prev.fallback_duration;
      if (raw.audio_asset_id) item.audio_asset_id = String(raw.audio_asset_id).trim();
      else if (prev.audio_asset_id) item.audio_asset_id = prev.audio_asset_id;
      if (raw.audio_duration != null) item.audio_duration = raw.audio_duration;
      else if (prev.audio_duration != null) item.audio_duration = prev.audio_duration;
      if (raw.subtitle_vtt) item.subtitle_vtt = String(raw.subtitle_vtt);
      else if (prev.subtitle_vtt) item.subtitle_vtt = prev.subtitle_vtt;
      merged.set(id, item);
    };
    const content = resolvedStage?.current_content;
    if (content && typeof content === 'object') {
      const list = Array.isArray(content.shots) ? content.shots
        : (Array.isArray(content.storyboard) ? content.storyboard : []);
      list.forEach(register);
    } else if (typeof content === 'string' && content.trim().startsWith('{')) {
      try {
        const parsed = JSON.parse(content);
        const list = Array.isArray(parsed?.shots) ? parsed.shots : [];
        list.forEach(register);
      } catch (_) {}
    }
    (state.shotList || []).forEach(register);
    (state.timelineClips || []).forEach(register);
    return Array.from(merged.values());
  }

  function toggleS4ShotsPanel() {
    state.s4ShotsCollapsed = !state.s4ShotsCollapsed;
    renderStageS4ShotsPanel();
  }

  function renderStageS4ShotsPanel() {
    const panel = document.getElementById('stageS4ShotsPanel');
    const listEl = document.getElementById('stageS4ShotsList');
    const countEl = document.getElementById('stageS4ShotCount');
    const toggleBtn = document.getElementById('stageS4ShotsToggleBtn');
    if (!panel || !listEl) return;

    const isS4 = state.activeViewMode === 'S4';
    panel.hidden = !isS4;
    if (!isS4) return;

    const s4Stage = (state.backboneStages || []).find(s => String(s?.stage_code || '').toUpperCase() === 'S4') || null;
    const shots = extractS4Shots(s4Stage);
    if (countEl) countEl.textContent = `${shots.length} 镜`;
    if (toggleBtn) {
      toggleBtn.textContent = state.s4ShotsCollapsed ? '展开' : '收起';
      toggleBtn.setAttribute('aria-expanded', state.s4ShotsCollapsed ? 'false' : 'true');
    }
    listEl.hidden = Boolean(state.s4ShotsCollapsed);
    if (state.s4ShotsCollapsed) return;

    if (!shots.length) {
      listEl.innerHTML = '<span class="font-mono gw-type-body-sm" style="color: var(--text-muted, rgb(148 163 184));" data-s4-empty="true">当前分集 S4 尚无已登记分镜镜头</span>';
      return;
    }
    listEl.innerHTML = shots.map(item => `
      <div class="inline-flex items-center gap-1.5 px-2 py-1 rounded-lg border border-white/10" data-s4-shot-id="${esc(item.shot_id)}">
        <span class="font-mono font-semibold" style="color: var(--text-main, rgb(241 245 249));">${esc(item.shot_id)}</span>
        <span class="truncate max-w-[140px]" style="color: var(--text-muted, rgb(148 163 184));">${esc(item.name)}</span>
        <button type="button" class="hw-btn btn-size-sm shrink-0" data-canvas-refine-btn="S4" data-shot-id="${esc(item.shot_id)}" onclick="WorkbenchProduction.openInCanvas({ stageCode: 'S4', shotId: '${esc(item.shot_id)}', assetId: '${esc(item.asset_id)}', canvasId: '${esc(item.canvas_id)}' })">在画布中精修</button>
      </div>
    `).join('');
  }

  function filterVideoProviders(rawProviders) {
    const list = Array.isArray(rawProviders) ? rawProviders : [];
    const options = [];
    for (const item of list) {
      if (!item || typeof item !== 'object') continue;
      if (item.enabled === false) continue;
      const providerId = String(item.provider_id || '').trim();
      if (!providerId) continue;
      const videoProtocol = String(item.video_protocol || '').trim();
      if (!SUPPORTED_VIDEO_PROTOCOLS.has(videoProtocol)) continue;
      // 严格对齐 gw/settings/execution_config.py:280-295 _for_capability(..., "video")
      let models = null;
      if (item.video_models !== undefined && item.video_models !== null) {
        if (!Array.isArray(item.video_models) || !item.video_models.length) continue;
        models = item.video_models;
      } else if (Array.isArray(item.models) && item.models.length) {
        models = item.models;
      } else {
        continue;
      }
      const providerName = String(item.name || providerId).trim();
      for (const rawModel of models) {
        const modelId = typeof rawModel === 'string'
          ? rawModel.trim()
          : String(rawModel?.id || rawModel?.model || '').trim();
        if (!modelId) continue;
        options.push({
          value: `${providerId}::${modelId}`,
          provider_id: providerId,
          provider_name: providerName,
          model: modelId,
          video_protocol: videoProtocol
        });
      }
    }
    return options;
  }

  async function loadVideoModels() {
    const gen = state.lifecycleGen;
    const reqSeq = ++state.providersReqSeq;
    try {
      const payload = await requestJson('/api/providers');
      if (!isGenerationAlive(gen) || reqSeq !== state.providersReqSeq) return state.videoModelOptions;
      const providers = Array.isArray(payload) ? payload : (Array.isArray(payload?.providers) ? payload.providers : []);
      state.videoModelOptions = filterVideoProviders(providers);
      state.videoModelsLoaded = true;
    } catch (_) {
      if (!isGenerationAlive(gen) || reqSeq !== state.providersReqSeq) return state.videoModelOptions;
      state.videoModelOptions = [];
      state.videoModelsLoaded = false;
    }
    if (!isGenerationAlive(gen)) return state.videoModelOptions;
    renderS5S6Panels();
    return state.videoModelOptions;
  }

  function resolveCurrentI2vBinding() {
    const shot = state.currentShot || {};
    const projectId = String(shot.project_id || state.projectId || '').trim();
    const activeClip = state.timelineClips[state.activeTimelineIndex] || null;
    const canvasId = String(
      shot.canvas_id
      || activeClip?.canvas_id
      || state.pipeline?.canvas_id
      || ''
    ).trim();
    const entityId = String(
      shot.entity_id
      || activeClip?.entity_id
      || shot.asset_id
      || activeClip?.asset_id
      || shot.shot_id
      || shot.id
      || ''
    ).trim();
    return { project_id: projectId, canvas_id: canvasId, entity_id: entityId };
  }

  function renderS5S6Panels() {
    const animaticStatusEl = document.getElementById('s5AnimaticStatus');
    const animaticMetaEl = document.getElementById('s5AnimaticMeta');
    const animaticBtn = document.getElementById('btnGenerateAnimatic');
    const animaticMeta = state.animaticLastMeta || state.timelineManifest?.metadata?.animatic || null;
    if (animaticBtn) {
      animaticBtn.disabled = Boolean(state.animaticInFlight || !state.pipelineId);
      animaticBtn.textContent = state.animaticInFlight ? '正在组装动态样片…' : '生成/刷新动态样片';
    }
    if (animaticStatusEl) {
      if (state.animaticInFlight) {
        animaticStatusEl.textContent = '正在组装动态样片…';
        if (animaticStatusEl.dataset) animaticStatusEl.dataset.animaticState = 'running';
      } else if (state.animaticError) {
        animaticStatusEl.textContent = `样片失败：${state.animaticError}`;
        if (animaticStatusEl.dataset) animaticStatusEl.dataset.animaticState = 'error';
      } else if (animaticMeta) {
        const totalDur = Number(animaticMeta.total_duration || 0);
        const degradedCount = Array.isArray(animaticMeta.degraded_shots) ? animaticMeta.degraded_shots.length : 0;
        animaticStatusEl.textContent = `已锁定 ${totalDur.toFixed(1)}s${degradedCount ? `（静音降级 ${degradedCount} 镜）` : ''}`;
        if (animaticStatusEl.dataset) animaticStatusEl.dataset.animaticState = 'ready';
      } else {
        animaticStatusEl.textContent = '未生成动态样片';
        if (animaticStatusEl.dataset) animaticStatusEl.dataset.animaticState = 'idle';
      }
    }
    if (animaticMetaEl) {
      if (state.animaticError) {
        const prevDur = animaticMeta ? ` · 已保留既有时间线（${Number(animaticMeta.total_duration || 0).toFixed(1)}s）` : '';
        animaticMetaEl.textContent = `错误：${state.animaticError}${prevDur}`;
      } else if (animaticMeta) {
        const locked = animaticMeta.locked_durations && typeof animaticMeta.locked_durations === 'object'
          ? Object.keys(animaticMeta.locked_durations).length
          : 0;
        const degradedIds = Array.isArray(animaticMeta.degraded_shots)
          ? animaticMeta.degraded_shots.map(item => String(item?.shot_id || item || '').trim()).filter(Boolean)
          : [];
        const degradedText = degradedIds.length ? ` · 静音降级镜头：${degradedIds.join(', ')}` : '';
        animaticMetaEl.textContent = `模式：${animaticMeta.audio_mode || 'standard'} · 锁定时长镜头：${locked} 镜${degradedText} · is_final_video=false`;
      } else {
        animaticMetaEl.textContent = '尚未生成动态样片；点击上方按钮按 S4 分镜组装时间线';
      }
    }

    const selectEl = document.getElementById('s5VideoModelSelect');
    const emptyHint = document.getElementById('s5VideoModelEmptyHint');
    if (selectEl) {
      const currentVal = selectEl.value;
      if (!state.videoModelOptions.length) {
        selectEl.innerHTML = '<option value="">未配置可用视频模型</option>';
        selectEl.value = '';
        if (emptyHint) emptyHint.hidden = false;
      } else {
        selectEl.innerHTML = state.videoModelOptions.map(opt =>
          `<option value="${esc(opt.value)}">${esc(opt.provider_name)} · ${esc(opt.model)}</option>`
        ).join('');
        const keep = state.videoModelOptions.some(opt => opt.value === currentVal);
        selectEl.value = keep ? currentVal : state.videoModelOptions[0].value;
        if (emptyHint) emptyHint.hidden = true;
      }
    }

    const durationInput = document.getElementById('s5DurationInput');
    if (durationInput && state.currentShot?.duration && !document.activeElement?.isSameNode?.(durationInput)) {
      const lockedDur = Number(state.currentShot.duration);
      if (Number.isFinite(lockedDur) && lockedDur > 0 && lockedDur <= 120) {
        durationInput.value = String(lockedDur);
      }
    }

    const binding = resolveCurrentI2vBinding();
    const hasBinding = Boolean(binding.project_id && binding.canvas_id && binding.entity_id);
    const bindHint = document.getElementById('s5CanvasBindHint');
    if (bindHint) {
      bindHint.hidden = hasBinding || !state.pipelineId;
    }

    const shotId = String(state.currentShot?.shot_id || state.currentShot?.id || '').trim();
    const singleShotBtn = document.getElementById('btnSubmitSingleShotGen');
    if (singleShotBtn) {
      const busy = Boolean(shotId && state.shotGenInFlight[shotId]);
      singleShotBtn.disabled = busy || !state.pipelineId || !shotId;
      singleShotBtn.textContent = busy ? '单镜生成中…' : '生成当前镜头';
    }

    const i2vBtn = document.getElementById('btnSubmitI2vTask');
    if (i2vBtn) {
      const busy = Boolean(shotId && state.i2vInFlight[shotId]);
      i2vBtn.disabled = busy || !state.pipelineId || !state.videoModelOptions.length || !hasBinding;
      i2vBtn.textContent = busy ? 'I2V 生成中…' : '提交 I2V 视频';
    }

    const statusReadout = document.getElementById('s5TaskStatusReadout');
    if (statusReadout) {
      statusReadout.textContent = state.s5TaskStatusText || '等待任务提交';
    }

    const tasksListEl = document.getElementById('s5VideoTasksList');
    if (tasksListEl) {
      const tasks = Array.isArray(state.s5VideoTasks) ? state.s5VideoTasks.slice(0, 5) : [];
      tasksListEl.innerHTML = tasks.map(task => {
        const st = String(task.status || 'unknown').toLowerCase();
        const badgeCls = st === 'completed' || st === 'succeeded' ? 'text-emerald-300'
          : (st === 'failed' ? 'text-rose-300' : 'text-amber-300');
        const contentUrl = String(task.content_url || '').trim();
        const linkHtml = contentUrl
          ? `<a href="${esc(contentUrl)}" target="_blank" rel="noopener" class="text-amber-300 underline shrink-0" data-video-task-link="${esc(task.job_id || '')}">查看视频</a>`
          : '';
        return `
          <div class="flex items-center justify-between gap-2 px-2 py-1 rounded border border-white/10 font-mono gw-type-body-sm" data-video-task-id="${esc(task.job_id || '')}">
            <span class="truncate">${esc(task.model || task.job_id || 'video-task')}</span>
            <div class="flex items-center gap-2 shrink-0">
              ${linkHtml}
              <span class="${badgeCls} shrink-0">${esc(st)}</span>
            </div>
          </div>
        `;
      }).join('');
    }

    const exportBtn = document.getElementById('btnExportMasterMp4');
    const exportBadge = document.getElementById('s6ExportStatusBadge');
    const exportErrBox = document.getElementById('s6ExportErrorBox');
    const exportResultBox = document.getElementById('s6ExportResultBox');
    const exportOutputPath = document.getElementById('s6ExportOutputPath');
    const exportOutputMeta = document.getElementById('s6ExportOutputMeta');
    const exportDownloadLink = document.getElementById('s6ExportDownloadLink');
    const exportAssetLink = document.getElementById('s6ExportAssetLink');
    const isExporting = Boolean(state.pipelineId && state.exportInFlight[state.pipelineId]);

    if (exportBtn) {
      exportBtn.disabled = isExporting || !state.pipelineId;
      exportBtn.textContent = isExporting ? 'FFmpeg 母带压制中…' : '导出母带 MP4';
    }
    if (exportBadge) {
      exportBadge.textContent = isExporting ? '压制中…'
        : (state.s6ExportError ? '导出失败' : (state.s6LastExport ? '母带已就绪' : '待导出'));
    }
    if (exportErrBox) {
      exportErrBox.hidden = !state.s6ExportError;
      exportErrBox.textContent = state.s6ExportError || '';
    }
    if (exportResultBox) {
      const exp = state.s6LastExport;
      exportResultBox.hidden = !exp;
      if (exp) {
        if (exportOutputPath) exportOutputPath.textContent = exp.output || exp.name || 'master.mp4';
        if (exportOutputMeta) {
          const sizeStr = formatBytesHuman(exp.bytes ?? exp.size_bytes ?? 0);
          const durStr = exp.duration_seconds ? `${Number(exp.duration_seconds).toFixed(1)}s` : '';
          const encStr = exp.encoder ? ` · ${exp.encoder}` : '';
          exportOutputMeta.textContent = [sizeStr, durStr].filter(Boolean).join(' · ') + encStr;
        }
        if (exportDownloadLink) {
          const dlParams = new URLSearchParams();
          if (exp.asset_id) {
            dlParams.set('asset_id', exp.asset_id);
          } else if (exp.output) {
            dlParams.set('path', exp.output);
          }
          if (exp.project_id || state.projectId) {
            dlParams.set('project_id', exp.project_id || state.projectId);
          }
          exportDownloadLink.href = `/api/download-output?${dlParams.toString()}`;
        }
        if (exportAssetLink) {
          const assetParams = new URLSearchParams();
          if (exp.project_id || state.projectId) assetParams.set('project_id', exp.project_id || state.projectId);
          if (exp.asset_id) assetParams.set('asset_id', exp.asset_id);
          exportAssetLink.href = `assets.html?${assetParams.toString()}`;
          exportAssetLink.hidden = !exp.asset_id;
        }
      }
    }

    if (window.WorkbenchChatConfirm && typeof window.WorkbenchChatConfirm.syncRecoveryControls === 'function') {
      window.WorkbenchChatConfirm.syncRecoveryControls();
    }
  }


    return {
      CANVAS_REFINE_STAGE_SET,
      SUPPORTED_VIDEO_PROTOCOLS,
      TERMINAL_TASK_STATUSES,
      VALID_ASPECT_RATIOS,
      buildCanvasRefineUrl,
      extractS4Shots,
      extractStructuredError,
      filterVideoProviders,
      formatBytesHuman,
      loadVideoModels,
      nextIdempotencyKey,
      openCurrentShotInCanvas,
      openInCanvas,
      renderS5S6Panels,
      renderStageS4ShotsPanel,
      resolveCurrentI2vBinding,
      stopS5TaskPolling,
      toggleS4ShotsPanel
    };
  };
})();
