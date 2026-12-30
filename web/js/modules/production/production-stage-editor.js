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

  mods.stageEditor = function (ctx) {
    const { MONITOR_STAGE_SET, PRACTICAL_STAGE_SET, state } = ctx;
    const adoptStageDraft = (...a) => ctx.adoptStageDraft(...a);
    const applyTimelineClip = (...a) => ctx.applyTimelineClip(...a);
    const backboneHelper = (...a) => ctx.backboneHelper(...a);
    const enrichTimelineClipWithS4Meta = (...a) => ctx.enrichTimelineClipWithS4Meta(...a);
    const ensureBackboneStages = (...a) => ctx.ensureBackboneStages(...a);
    const esc = (...a) => ctx.esc(...a);
    const formatOrchestrationError = (...a) => ctx.formatOrchestrationError(...a);
    const getActiveBackboneStage = (...a) => ctx.getActiveBackboneStage(...a);
    const getStageDraft = (...a) => ctx.getStageDraft(...a);
    const hasEpisodesLoadError = (...a) => ctx.hasEpisodesLoadError(...a);
    const isGenerationAlive = (...a) => ctx.isGenerationAlive(...a);
    const isOrchestrationActiveStatus = (...a) => ctx.isOrchestrationActiveStatus(...a);
    const isOrchestrationWaitingGate = (...a) => ctx.isOrchestrationWaitingGate(...a);
    const isStageDirty = (...a) => ctx.isStageDirty(...a);
    const loadLatestExportColdRead = (...a) => ctx.loadLatestExportColdRead(...a);
    const loadVideoModels = (...a) => ctx.loadVideoModels(...a);
    const loadVideoTasksColdRead = (...a) => ctx.loadVideoTasksColdRead(...a);
    const openInCanvas = (...a) => ctx.openInCanvas(...a);
    const renderEpisodesLoadErrorState = (...a) => ctx.renderEpisodesLoadErrorState(...a);
    const renderL0Overview = (...a) => ctx.renderL0Overview(...a);
    const renderS5S6Panels = (...a) => ctx.renderS5S6Panels(...a);
    const renderShots = (...a) => ctx.renderShots(...a);
    const renderStageS4ShotsPanel = (...a) => ctx.renderStageS4ShotsPanel(...a);
    const renderViewVisibility = (...a) => ctx.renderViewVisibility(...a);
    const requestJson = (...a) => ctx.requestJson(...a);
    const setStageDraft = (...a) => ctx.setStageDraft(...a);
    const startOrchestrationPolling = (...a) => ctx.startOrchestrationPolling(...a);
    const stopOrchestrationPolling = (...a) => ctx.stopOrchestrationPolling(...a);
    const stopS5TaskPolling = (...a) => ctx.stopS5TaskPolling(...a);
    const syncActiveStageFlags = (...a) => ctx.syncActiveStageFlags(...a);
    const syncPracticalIframe = (...a) => ctx.syncPracticalIframe(...a);
    const syncStageUrlParam = (...a) => ctx.syncStageUrlParam(...a);

  function renderStageRail() {
    const rail = document.getElementById('productionStageRail');
    if (!rail) return;
    const helper = backboneHelper();
    const stages = ensureBackboneStages();
    const orch = state.orchestration || {};
    const runningStage = isOrchestrationActiveStatus(orch.status) ? helper.normalizeStageCode(orch.current_stage) : '';
    const waitingGateStage = isOrchestrationWaitingGate(orch.status)
      ? helper.normalizeStageCode(orch.waiting_review_stage || orch.waiting_gate_stage || orch.current_stage)
      : '';
    const isL0Active = state.activeViewMode === 'L0';
    const l0Btn = rail.querySelector?.('[data-production-stage="L0"]');
    if (l0Btn) {
      l0Btn.classList?.toggle('active', isL0Active);
      l0Btn.setAttribute('aria-current', isL0Active ? 'true' : 'false');
    }
    const l0Badge = document.getElementById('l0EpisodeCountBadge');
    if (l0Badge) l0Badge.textContent = state.episodesLoading ? '加载中…' : (state.episodesError ? '—' : `${(state.projectPipelines || []).length} 集`);

    stages.forEach(stage => {
      const btn = rail.querySelector?.(`[data-production-stage="${stage.stage_code}"]`);
      if (!btn) return;
      const isActive = !isL0Active && stage.stage_code === state.activeStageCode;
      const isRunning = stage.status === 'running' || runningStage === stage.stage_code;
      const isGateWaiting = isOrchestrationWaitingGate(stage.status) || waitingGateStage === stage.stage_code;
      const isCompleted = stage.status === 'completed';

      btn.classList?.toggle('active', isActive);
      btn.classList?.toggle('gw-stage-running', isRunning);
      btn.classList?.toggle('gw-stage-gate-waiting', isGateWaiting);
      btn.classList?.toggle('gw-stage-completed', isCompleted);
      btn.setAttribute('aria-current', isActive ? 'true' : 'false');
      btn.setAttribute('data-stage-version', String(stage.version || 1));
      btn.setAttribute('data-stage-state', isGateWaiting ? 'waiting_review' : (isRunning ? 'running' : stage.status));
      if (stage.stale) btn.setAttribute('data-stage-stale', 'true');
      else btn.removeAttribute('data-stage-stale');
      const dirtyFlag = isStageDirty(stage.stage_code);
      if (dirtyFlag) btn.setAttribute('data-stage-dirty', 'true');
      else btn.removeAttribute('data-stage-dirty');

      const verTag = btn.querySelector?.(`[data-stage-ver="${stage.stage_code}"]`);
      if (verTag) verTag.textContent = `v${stage.version || 1}`;
      const statusTag = btn.querySelector?.(`[data-stage-status="${stage.stage_code}"]`);
      if (statusTag) {
        let label = helper.statusLabel(isGateWaiting ? 'waiting_review' : (isRunning ? 'running' : stage.status));
        if (stage.stale) label += ' · 待复核';
        if (dirtyFlag) label += ' · 未保存草稿';
        statusTag.textContent = label;
      }
    });
  }

  function renderStageEditor({ preserveLocalDraft = false, preserveSaveStatus = false } = {}) {
    const helper = backboneHelper();
    const stage = getActiveBackboneStage();
    if (!stage) return;

    const titleEl = document.getElementById('stageEditorTitle');
    if (titleEl) titleEl.textContent = `${stage.shortLabel || `${stage.stage_code} ${stage.label}`} · 阶段内容编辑`;
    const verEl = document.getElementById('stageVersionBadge');
    if (verEl) verEl.textContent = `v${stage.version || 1}`;
    const statusEl = document.getElementById('stageStatusBadge');
    if (statusEl) statusEl.textContent = helper.statusLabel(stage.status);
    const staleEl = document.getElementById('stageStaleBadge');
    if (staleEl) {
      if (stage.stale) {
        staleEl.hidden = false;
        staleEl.textContent = stage.stale_source_stage
          ? `上游 ${stage.stale_source_stage} 已更新·待复核`
          : '上游已更新·待复核';
      } else {
        staleEl.hidden = true;
      }
    }

    syncActiveStageFlags();
    const stageDraft = getStageDraft(stage.stage_code);
    const saveStatusEl = document.getElementById('stageSaveStatus');
    if (saveStatusEl && !state.stageSaving && !preserveSaveStatus) {
      saveStatusEl.textContent = state.pipelineId
        ? `当前阶段：${stage.shortLabel || stage.stage_code} · v${stage.version || 1}${state.stageDirty ? '（有未保存草稿）' : ''}`
        : '当前阶段：等待接入真实剧集流水线';
    }

    const editor = document.getElementById('stageContentEditor');
    if (editor) {
      if (!preserveLocalDraft) {
        editor.value = stageDraft?.dirty ? stageDraft.text : helper.extractStageText(stage);
      }
      editor.setAttribute('data-stage-code', stage.stage_code);
      editor.setAttribute('data-expected-version', String(stage.version || 1));
    }
    const summaryInput = document.getElementById('stageEditSummary');
    if (summaryInput && !preserveLocalDraft) {
      summaryInput.value = stageDraft?.dirty ? (stageDraft.summary || '') : '';
    }

    const saveBtn = document.getElementById('stageSaveBtn');
    if (saveBtn) {
      saveBtn.disabled = !state.pipelineId || state.stageSaving;
      saveBtn.setAttribute('aria-busy', String(Boolean(state.stageSaving)));
    }
    const exportBtn = document.getElementById('stageExportBtn');
    if (exportBtn) {
      exportBtn.disabled = !state.pipelineId || state.stageSaving;
    }

    // 待显式采纳的 Copilot 候选草稿
    const draftsPanel = document.getElementById('stagePendingDraftsPanel');
    const draftsList = document.getElementById('stagePendingDraftsList');
    const drafts = (Array.isArray(stage.pending_drafts) ? stage.pending_drafts : []).filter(
      draft => draft && String(draft.status || '').toLowerCase() !== 'adopted' && !draft.adopted_at
    );
    if (draftsPanel && draftsList) {
      if (drafts.length > 0) {
        draftsPanel.hidden = false;
        draftsList.innerHTML = drafts.map(draft => {
          const draftId = String(draft.draft_id || draft.id || '').trim();
          const preview = typeof draft.content === 'string'
            ? draft.content
            : (draft.content?.text || draft.summary || JSON.stringify(draft.content || {}));
          return `
            <div class="flex flex-wrap items-center justify-between gap-2 p-2 rounded border border-white/10" data-stage-draft-id="${esc(draftId)}">
              <div class="min-w-0 flex-1">
                <div class="font-mono gw-type-body-sm" style="color: var(--text-muted, rgb(148 163 184));">${esc(draftId)} · ${esc(draft.source || 'copilot')}</div>
                <div class="truncate">${esc(String(preview).slice(0, 140))}</div>
              </div>
              <button type="button" class="hw-btn hw-btn-gold btn-size-sm shrink-0" onclick="WorkbenchProduction.adoptStageDraft('${esc(draftId)}')">采纳草稿</button>
            </div>
          `;
        }).join('');
      } else {
        draftsPanel.hidden = true;
        draftsList.innerHTML = '';
      }
    }

    // S3 资产定妆真源面板（直接读取后端 S3.current_content，绝不回落 localStorage 假数据）
    const s3Panel = document.getElementById('stageS3AssetsPanel');
    const s3List = document.getElementById('stageS3AssetsList');
    const s3Count = document.getElementById('stageS3AssetCount');
    if (s3Panel && s3List) {
      if (stage.stage_code === 'S3') {
        s3Panel.hidden = false;
        const rawS3List = Array.isArray(stage?.current_content?.assets)
          ? stage.current_content.assets
          : (Array.isArray(stage?.current_content?.characters)
            ? stage.current_content.characters
            : (Array.isArray(stage?.current_content?.items) ? stage.current_content.items : []));
        const rawS3ById = new Map();
        rawS3List.forEach(raw => {
          if (raw && typeof raw === 'object') {
            const rid = String(raw.asset_id || raw.id || '').trim();
            if (rid) rawS3ById.set(rid, raw);
          }
        });
        const assets = helper.extractS3Assets(stage).map((item, idx) => {
          const rawMatch = rawS3ById.get(String(item.id || '').trim())
            || (rawS3List[idx] && typeof rawS3List[idx] === 'object' ? rawS3List[idx] : null);
          return {
            ...item,
            canvas_id: String(item.canvas_id || rawMatch?.canvas_id || '').trim(),
            entity_id: String(item.entity_id || rawMatch?.entity_id || '').trim()
          };
        });
        if (s3Count) s3Count.textContent = `${assets.length} 项`;
        s3List.innerHTML = assets.length
          ? assets.map(item => `
              <div class="p-2 rounded border border-white/10 flex items-center justify-between gap-2" data-s3-asset-id="${esc(item.id)}">
                <div class="min-w-0">
                  <div class="font-semibold truncate">${esc(item.name)}</div>
                  <div class="font-mono gw-type-body-sm" style="color: var(--text-muted, rgb(148 163 184));">${esc(item.kind)} · v${esc(item.version)} · ${esc(item.status)}</div>
                </div>
                <button type="button" class="hw-btn btn-size-sm shrink-0" data-canvas-refine-btn="S3" data-asset-id="${esc(item.id)}" onclick="WorkbenchProduction.openInCanvas({ stageCode: 'S3', assetId: '${esc(item.id)}', canvasId: '${esc(item.canvas_id || '')}' })">在画布中精修</button>
              </div>
            `).join('')
          : '<div class="col-span-full font-mono gw-type-body-sm" style="color: var(--text-muted, rgb(148 163 184));" data-s3-empty="true">当前后端 S3 阶段暂无已登记定妆资产（未使用本地示例回落）</div>';
      } else {
        s3Panel.hidden = true;
      }
    }
    renderStageS4ShotsPanel();
  }

  function renderOrchestrationBar() {
    const orch = state.orchestration || { status: 'idle' };
    const status = String(orch.status || 'idle').toLowerCase();
    const hasPipeline = Boolean(state.pipelineId);
    const isRunning = isOrchestrationActiveStatus(status);
    const isPausedOrGate = status === 'paused' || isOrchestrationWaitingGate(status);

    const readout = document.getElementById('orchStatusReadout');
    if (readout) {
      const labelMap = {
        idle: '空闲（可手改保存或发起单阶段/跨阶段托管）',
        queued: '排队中',
        running: '托管运行中',
        waiting_gate: '停靠门禁等待确认（可手改后从当前版本继续）',
        waiting_review: '待门禁审阅（可手改后从当前版本继续或终止）',
        paused: '已暂停（可手改保存后从当前版本继续）',
        completed: '本轮托管已完成',
        cancelled: '已终止',
        failed: '托管异常中止'
      };
      const gateStage = orch.waiting_review_stage || orch.waiting_gate_stage || orch.current_stage;
      const stageHint = gateStage ? ` · 阶段 ${gateStage}` : '';
      const budgetHint = orch.max_model_calls
        ? ` · 调用 ${Number(orch.model_calls_used || 0)}/${Number(orch.max_model_calls)}`
        : '';
      const errText = formatOrchestrationError(orch.error);
      const errHint = errText ? ` · ${errText}` : '';
      const baseText = `托管状态：${labelMap[status] || status}${stageHint}${budgetHint}${errHint}`;
      readout.textContent = state.orchLastError
        ? `${state.orchLastError}（当前${baseText}）`
        : baseText;
      readout.setAttribute('data-orchestration-status', status);
    }

    const setDisabled = (id, disabled) => {
      const el = document.getElementById(id);
      if (!el) return;
      el.disabled = Boolean(disabled);
      el.setAttribute('aria-busy', String(Boolean(state.orchBusy)));
    };

    const startBlocked = !hasPipeline || state.orchBusy || isRunning;
    setDisabled('orchCopilotBtn', startBlocked);
    setDisabled('orchStageAutoBtn', startBlocked);
    setDisabled('orchCrossStageToggleBtn', !hasPipeline || state.orchBusy);
    setDisabled('orchCrossStageRunBtn', startBlocked);
    setDisabled('orchPauseBtn', !hasPipeline || state.orchBusy || !isRunning);
    setDisabled('orchResumeBtn', !hasPipeline || state.orchBusy || !isPausedOrGate);
    setDisabled('orchCancelBtn', !hasPipeline || state.orchBusy || !(isRunning || isPausedOrGate));
  }

  function hydrateBackboneFromPipeline(pipeline, { preserveLocalDraft = false, skipAutoPoll = false } = {}) {
    const helper = backboneHelper();
    state.backboneStages = helper.extractBackboneStages(pipeline || {});
    state.orchestration = pipeline?.orchestration && typeof pipeline.orchestration === 'object'
      ? { ...pipeline.orchestration }
      : { status: 'idle' };
    renderStageRail();
    renderStageEditor({ preserveLocalDraft });
    renderOrchestrationBar();
    if (Array.isArray(state.timelineClips) && state.timelineClips.length) {
      state.timelineClips = state.timelineClips.map(clip => enrichTimelineClipWithS4Meta(clip));
      if (state.activeTimelineIndex >= 0 && state.timelineClips[state.activeTimelineIndex]) {
        applyTimelineClip(state.activeTimelineIndex, { render: false });
      }
      renderShots();
      renderS5S6Panels();
    }
    if (!skipAutoPoll) {
      if (isOrchestrationActiveStatus(state.orchestration?.status)) {
        startOrchestrationPolling();
      } else {
        stopOrchestrationPolling();
      }
    }
  }

  function applyUpdatedStage(updatedStage, pipelinePayload = null, options = {}) {
    const helper = backboneHelper();
    const targetPipelineId = options.pipelineId || state.pipelineId;
    if (targetPipelineId && state.pipelineId && targetPipelineId !== state.pipelineId) {
      return;
    }
    const targetCode = helper.normalizeStageCode(
      options.targetStageCode || updatedStage?.stage_code || updatedStage?.stage_key || state.activeStageCode
    );
    const isCurrentStage =
      targetCode === state.activeStageCode &&
      (options.reqSeq === undefined || options.reqSeq === state.stageRequestSeq);

    if (pipelinePayload && Array.isArray(pipelinePayload.backbone_stages)) {
      state.backboneStages = helper.extractBackboneStages(pipelinePayload);
      if (pipelinePayload.orchestration && typeof pipelinePayload.orchestration === 'object') {
        state.orchestration = { ...pipelinePayload.orchestration };
      }
      renderStageRail();
      if (isCurrentStage) {
        renderStageEditor({ preserveLocalDraft: Boolean(options.preserveLocalDraft || isStageDirty(state.activeStageCode)) });
      }
      renderOrchestrationBar();
      return;
    }
    if (!updatedStage || typeof updatedStage !== 'object') return;
    const stages = ensureBackboneStages();
    const idx = stages.findIndex(s => s.stage_code === targetCode);
    if (idx >= 0) {
      stages[idx] = {
        ...stages[idx],
        ...updatedStage,
        stage_code: targetCode,
        version: Number(updatedStage.version) || stages[idx].version,
        current_content: updatedStage.current_content && typeof updatedStage.current_content === 'object'
          ? { ...updatedStage.current_content }
          : stages[idx].current_content,
        pending_drafts: Array.isArray(updatedStage.pending_drafts)
          ? [...updatedStage.pending_drafts]
          : stages[idx].pending_drafts
      };
    }
    renderStageRail();
    if (isCurrentStage) {
      renderStageEditor({ preserveLocalDraft: Boolean(options.preserveLocalDraft || isStageDirty(state.activeStageCode)) });
    }
    renderOrchestrationBar();
  }

  async function selectStage(stageCode, { skipFetch = false, confirmDiscard } = {}) {
    const rawUpper = String(stageCode || '').trim().toUpperCase();
    if (rawUpper === 'L0' || rawUpper === 'EPISODES') {
      stopS5TaskPolling();
      state.activeViewMode = 'L0';
      syncStageUrlParam('L0');
      renderL0Overview();
      renderStageRail();
      renderViewVisibility();
      return null;
    }
    const helper = backboneHelper();
    const normalized = helper.normalizeStageCode(stageCode);
    if ((state.episodesError || (!state.pipelineId && !(state.projectPipelines || []).length)) && PRACTICAL_STAGE_SET.has(normalized)) {
      state.activeViewMode = 'L0';
      syncStageUrlParam('L0');
      renderL0Overview();
      renderStageRail();
      renderViewVisibility();
      return null;
    }
    const prevStageCode = state.activeStageCode;
    const prevStage = getActiveBackboneStage();
    let preservedPrevDraftStage = '';

    if (prevStage && prevStageCode !== normalized) {
      const editorEl = document.getElementById('stageContentEditor');
      const summaryEl = document.getElementById('stageEditSummary');
      const prevServerText = helper.extractStageText(prevStage);
      const prevEditorText = editorEl ? String(editorEl.value ?? '') : '';
      const hasPrevUnsaved = Boolean(
        state.stageDirty ||
        isStageDirty(prevStageCode) ||
        (editorEl && editorEl.getAttribute?.('data-stage-code') === prevStageCode && prevEditorText !== prevServerText)
      );
      if (hasPrevUnsaved) {
        if (typeof confirmDiscard === 'function' && confirmDiscard(prevStageCode) === false) {
          return prevStage;
        }
        setStageDraft(prevStageCode, {
          text: prevEditorText,
          summary: summaryEl ? String(summaryEl.value ?? '') : '',
          dirty: true
        });
        preservedPrevDraftStage = prevStageCode;
      }
    }

    const gen = state.lifecycleGen;
    const seq = ++state.stageRequestSeq;

    if (state.stageAbortController && typeof state.stageAbortController.abort === 'function') {
      try { state.stageAbortController.abort(); } catch (_) {}
    }
    const controller = typeof AbortController === 'function' ? new AbortController() : null;
    state.stageAbortController = controller;

    state.activeViewMode = normalized;
    state.activeStageCode = normalized;
    syncActiveStageFlags();
    syncStageUrlParam(normalized);
    renderStageRail();
    renderStageEditor({ preserveLocalDraft: false });
    renderViewVisibility();
    if (PRACTICAL_STAGE_SET.has(normalized)) {
      stopS5TaskPolling();
      syncPracticalIframe(normalized);
    } else if (MONITOR_STAGE_SET.has(normalized)) {
      if (hasEpisodesLoadError()) {
        renderEpisodesLoadErrorState();
      } else {
        loadVideoModels();
        loadVideoTasksColdRead();
        loadLatestExportColdRead();
        renderS5S6Panels();
      }
    }

    if (preservedPrevDraftStage) {
      const saveStatusEl = document.getElementById('stageSaveStatus');
      const activeStage = getActiveBackboneStage();
      if (saveStatusEl && activeStage) {
        saveStatusEl.textContent = `已暂存 ${preservedPrevDraftStage} 未保存草稿，切回可继续编辑 · 当前阶段：${activeStage.shortLabel || activeStage.stage_code} · v${activeStage.version || 1}${state.stageDirty ? '（有未保存草稿）' : ''}`;
      }
    }

    if (skipFetch || !state.pipelineId) {
      return getActiveBackboneStage();
    }

    try {
      const payload = await requestJson(
        `/api/episode-pipelines/${encodeURIComponent(state.pipelineId)}`,
        controller ? { signal: controller.signal } : {}
      );
      if (!isGenerationAlive(gen) || seq !== state.stageRequestSeq || controller?.signal?.aborted) {
        return null;
      }
      const pipeline = payload?.pipeline || payload;
      if (pipeline && typeof pipeline === 'object') {
        state.pipeline = pipeline;
        hydrateBackboneFromPipeline(pipeline, { preserveLocalDraft: isStageDirty(state.activeStageCode) });
      }
      return getActiveBackboneStage();
    } catch (error) {
      if (error?.name === 'AbortError' || seq !== state.stageRequestSeq) {
        return null;
      }
      return getActiveBackboneStage();
    }
  }


    return {
      applyUpdatedStage,
      hydrateBackboneFromPipeline,
      renderOrchestrationBar,
      renderStageEditor,
      renderStageRail,
      selectStage
    };
  };
})();
