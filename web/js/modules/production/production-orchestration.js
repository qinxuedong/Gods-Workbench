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

  mods.orchestration = function (ctx) {
    const { state } = ctx;
    const backboneHelper = (...a) => ctx.backboneHelper(...a);
    const captureConflictTrigger = (...a) => ctx.captureConflictTrigger(...a);
    const ensureBackboneStages = (...a) => ctx.ensureBackboneStages(...a);
    const formatOrchestrationError = (...a) => ctx.formatOrchestrationError(...a);
    const getActiveBackboneStage = (...a) => ctx.getActiveBackboneStage(...a);
    const handleStageVersionConflict = (...a) => ctx.handleStageVersionConflict(...a);
    const hydrateBackboneFromPipeline = (...a) => ctx.hydrateBackboneFromPipeline(...a);
    const isOrchestrationActiveStatus = (...a) => ctx.isOrchestrationActiveStatus(...a);
    const isStageDirty = (...a) => ctx.isStageDirty(...a);
    const renderOrchestrationBar = (...a) => ctx.renderOrchestrationBar(...a);
    const renderStageEditor = (...a) => ctx.renderStageEditor(...a);
    const renderStageRail = (...a) => ctx.renderStageRail(...a);
    const requestJson = (...a) => ctx.requestJson(...a);
    const startOrchestrationPolling = (...a) => ctx.startOrchestrationPolling(...a);
    const stopOrchestrationPolling = (...a) => ctx.stopOrchestrationPolling(...a);

  function toggleCrossStageConfig(forceOpen) {
    const panel = document.getElementById('orchCrossStagePanel');
    const btn = document.getElementById('orchCrossStageToggleBtn');
    if (!panel) return false;
    const nextOpen = typeof forceOpen === 'boolean' ? forceOpen : Boolean(panel.hidden);
    panel.hidden = !nextOpen;
    if (panel.style) panel.style.display = nextOpen ? 'flex' : 'none';
    if (btn) btn.setAttribute('aria-expanded', String(nextOpen));
    return nextOpen;
  }

  async function startOrchestration(mode = 'stage_auto', overrides = {}) {
    if (state.orchBusy || !state.pipelineId) return null;
    const helper = backboneHelper();
    const normalizedMode = ['copilot', 'stage_auto', 'cross_stage_auto'].includes(mode) ? mode : 'stage_auto';
    let body = {
      mode: normalizedMode,
      action: overrides.action || 'generate'
    };

    if (normalizedMode === 'cross_stage_auto') {
      const startStage = helper.normalizeStageCode(
        overrides.from_stage || overrides.start_stage || document.getElementById('orchStartStage')?.value || state.activeStageCode
      );
      const endStage = helper.normalizeStageCode(
        overrides.to_stage || overrides.end_stage || document.getElementById('orchEndStage')?.value || 'S4'
      );
      const allCodes = helper.STAGE_CODES || ['S1', 'S2', 'S3', 'S4', 'S5', 'S6'];
      const startIdx = Math.max(0, allCodes.indexOf(startStage));
      const endIdx = Math.max(startIdx, allCodes.indexOf(endStage));
      const expandedRange = allCodes.slice(startIdx, endIdx + 1);
      const checkedGates = Array.isArray(overrides.stop_gates)
        ? overrides.stop_gates.map(helper.normalizeStageCode)
        : Array.from(document.querySelectorAll?.('input[name="orchStopGate"]:checked') || [])
            .map(el => helper.normalizeStageCode(el.value));
      const maxCallsRaw = overrides.max_model_calls ?? document.getElementById('orchMaxModelCalls')?.value ?? 12;
      const maxCalls = Math.max(1, Number(maxCallsRaw) || 12);
      body = {
        ...body,
        from_stage: startStage,
        to_stage: endStage,
        start_stage: startStage,
        end_stage: endStage,
        stage_range: expandedRange,
        stop_gates: checkedGates,
        max_model_calls: maxCalls
      };
    } else {
      const targetStage = helper.normalizeStageCode(
        overrides.target_stage || overrides.stage_code || overrides.from_stage || overrides.start_stage || state.activeStageCode
      );
      body = {
        ...body,
        target_stage: targetStage,
        stage_code: targetStage,
        from_stage: targetStage,
        to_stage: targetStage,
        start_stage: targetStage,
        end_stage: targetStage,
        stage_range: [targetStage]
      };
    }

    state.orchLastError = '';
    state.orchBusy = true;
    renderOrchestrationBar();
    try {
      const payload = await requestJson(
        `/api/episode-pipelines/${encodeURIComponent(state.pipelineId)}/orchestration/run`,
        {
          method: 'POST',
          body: JSON.stringify(body)
        }
      );
      state.orchLastError = '';
      if (payload?.pipeline) {
        state.pipeline = payload.pipeline;
        hydrateBackboneFromPipeline(payload.pipeline, { preserveLocalDraft: isStageDirty(state.activeStageCode) });
      } else if (payload?.orchestration) {
        state.orchestration = { ...payload.orchestration };
        renderStageRail();
        renderOrchestrationBar();
        if (isOrchestrationActiveStatus(state.orchestration.status)) {
          startOrchestrationPolling();
        }
      } else if (payload?.status) {
        state.orchestration = {
          ...state.orchestration,
          ...payload,
          error: payload.error ?? null,
          current_stage: payload.current_stage || (Array.isArray(payload.stage_range) ? payload.stage_range[0] : state.activeStageCode)
        };
        renderStageRail();
        renderOrchestrationBar();
        if (isOrchestrationActiveStatus(state.orchestration.status)) {
          startOrchestrationPolling();
        }
      }
      return payload;
    } catch (error) {
      state.orchLastError = `托管启动失败：${formatOrchestrationError(error) || 'ORCHESTRATION_FAILED'}`;
      return null;
    } finally {
      state.orchBusy = false;
      renderOrchestrationBar();
    }
  }

  async function pollOrchestrationStatus() {
    if (!state.pipelineId) return null;
    const targetPipelineId = state.pipelineId;
    try {
      const payload = await requestJson(
        `/api/episode-pipelines/${encodeURIComponent(targetPipelineId)}/orchestration/status`
      );
      if (state.pipelineId !== targetPipelineId) return null;
      if (payload?.pipeline) {
        state.pipeline = payload.pipeline;
        hydrateBackboneFromPipeline(payload.pipeline, {
          preserveLocalDraft: isStageDirty(state.activeStageCode),
          skipAutoPoll: true
        });
      } else {
        if (payload?.orchestration && typeof payload.orchestration === 'object') {
          state.orchestration = { ...payload.orchestration };
        }
        try {
          const fresh = await requestJson(`/api/episode-pipelines/${encodeURIComponent(targetPipelineId)}`);
          const freshPipeline = fresh?.pipeline || fresh;
          if (state.pipelineId === targetPipelineId && freshPipeline && typeof freshPipeline === 'object') {
            state.pipeline = freshPipeline;
            if (payload?.orchestration && typeof payload.orchestration === 'object' && !freshPipeline.orchestration) {
              freshPipeline.orchestration = { ...payload.orchestration };
            }
            hydrateBackboneFromPipeline(freshPipeline, {
              preserveLocalDraft: isStageDirty(state.activeStageCode),
              skipAutoPoll: true
            });
          } else if (state.pipelineId === targetPipelineId) {
            renderStageRail();
            renderStageEditor({ preserveLocalDraft: isStageDirty(state.activeStageCode) });
            renderOrchestrationBar();
          }
        } catch (_) {
          if (state.pipelineId === targetPipelineId) {
            renderStageRail();
            renderStageEditor({ preserveLocalDraft: isStageDirty(state.activeStageCode) });
            renderOrchestrationBar();
          }
        }
      }
      if (!isOrchestrationActiveStatus(state.orchestration?.status)) {
        stopOrchestrationPolling();
      }
      return payload;
    } catch (_) {
      return null;
    }
  }

  async function pauseOrchestration(reason = 'manual_pause') {
    if (state.orchBusy || !state.pipelineId) return null;
    stopOrchestrationPolling();
    state.orchLastError = '';
    state.orchBusy = true;
    renderOrchestrationBar();
    try {
      const payload = await requestJson(
        `/api/episode-pipelines/${encodeURIComponent(state.pipelineId)}/orchestration/pause`,
        {
          method: 'POST',
          body: JSON.stringify({ reason })
        }
      );
      state.orchLastError = '';
      if (payload?.orchestration) state.orchestration = { ...payload.orchestration };
      if (payload?.pipeline) hydrateBackboneFromPipeline(payload.pipeline, { preserveLocalDraft: isStageDirty(state.activeStageCode) });
      else {
        renderStageRail();
        renderOrchestrationBar();
      }
      return payload;
    } catch (error) {
      state.orchLastError = `托管暂停失败：${formatOrchestrationError(error) || 'PAUSE_FAILED'}`;
      return null;
    } finally {
      state.orchBusy = false;
      renderOrchestrationBar();
    }
  }

  async function resumeOrchestration(options = {}) {
    if (state.orchBusy || !state.pipelineId) return null;
    const helper = backboneHelper();
    const targetStage = helper.normalizeStageCode(options.target_stage || state.activeStageCode);
    const stage = ensureBackboneStages().find(s => s.stage_code === targetStage) || getActiveBackboneStage();
    const expectedVersion = Number.isFinite(Number(options.expected_version))
      ? Number(options.expected_version)
      : (Number(stage?.version) || 1);
    const returnFocus = options.returnFocus || captureConflictTrigger(
      document.getElementById('orchResumeBtn') || document.getElementById('stageSaveBtn')
    );

    state.orchLastError = '';
    state.orchBusy = true;
    renderOrchestrationBar();
    try {
      const payload = await requestJson(
        `/api/episode-pipelines/${encodeURIComponent(state.pipelineId)}/orchestration/resume`,
        {
          method: 'POST',
          body: JSON.stringify({
            expected_version: expectedVersion,
            target_stage: targetStage
          })
        }
      );
      state.orchLastError = '';
      if (payload?.pipeline) {
        state.pipeline = payload.pipeline;
        hydrateBackboneFromPipeline(payload.pipeline, { preserveLocalDraft: false });
      } else if (payload?.orchestration) {
        state.orchestration = { ...payload.orchestration };
        renderStageRail();
        renderOrchestrationBar();
        if (isOrchestrationActiveStatus(state.orchestration.status)) {
          startOrchestrationPolling();
        }
      } else if (payload?.status) {
        state.orchestration = { ...state.orchestration, ...payload, error: payload.error ?? null };
        renderStageRail();
        renderOrchestrationBar();
        if (isOrchestrationActiveStatus(state.orchestration.status)) {
          startOrchestrationPolling();
        }
      }
      return payload;
    } catch (error) {
      if (error?.status === 409 || error?.code === 'VERSION_CONFLICT') {
        state.orchLastError = `续跑失败：${formatOrchestrationError(error) || 'VERSION_CONFLICT'}`;
        const editor = document.getElementById('stageContentEditor');
        await handleStageVersionConflict(targetStage, editor?.value ?? '', error, { returnFocus });
        return null;
      }
      state.orchLastError = `续跑失败：${formatOrchestrationError(error) || 'RESUME_FAILED'}`;
      return null;
    } finally {
      state.orchBusy = false;
      renderOrchestrationBar();
    }
  }

  async function cancelOrchestration(reason = 'user_cancelled') {
    if (state.orchBusy || !state.pipelineId) return null;
    stopOrchestrationPolling();
    state.orchLastError = '';
    state.orchBusy = true;
    renderOrchestrationBar();
    try {
      const payload = await requestJson(
        `/api/episode-pipelines/${encodeURIComponent(state.pipelineId)}/orchestration/cancel`,
        {
          method: 'POST',
          body: JSON.stringify({ reason })
        }
      );
      state.orchLastError = '';
      if (payload?.orchestration) state.orchestration = { ...payload.orchestration };
      if (payload?.pipeline) hydrateBackboneFromPipeline(payload.pipeline, { preserveLocalDraft: isStageDirty(state.activeStageCode) });
      else {
        renderStageRail();
        renderOrchestrationBar();
      }
      return payload;
    } catch (error) {
      state.orchLastError = `终止失败：${formatOrchestrationError(error) || 'CANCEL_FAILED'}`;
      return null;
    } finally {
      state.orchBusy = false;
      renderOrchestrationBar();
    }
  }

  // 只有真正消费项目上下文的页面才携带参数（对齐 BEHAVIOR-SPEC-PRODUCTION-PROJECTS-HUB.md 4.5）。

    return {
      cancelOrchestration,
      pauseOrchestration,
      pollOrchestrationStatus,
      resumeOrchestration,
      startOrchestration,
      toggleCrossStageConfig
    };
  };
})();
