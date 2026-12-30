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

  mods.episodeModal = function (ctx) {
    const { PRACTICAL_STAGE_SET, state } = ctx;
    const bindPipelineContext = (...a) => ctx.bindPipelineContext(...a);
    const currentTheme = (...a) => ctx.currentTheme(...a);
    const getActiveBackboneStage = (...a) => ctx.getActiveBackboneStage(...a);
    const hydrateBackboneFromPipeline = (...a) => ctx.hydrateBackboneFromPipeline(...a);
    const isGenerationAlive = (...a) => ctx.isGenerationAlive(...a);
    const isProductionPageMounted = (...a) => ctx.isProductionPageMounted(...a);
    const isStageDirty = (...a) => ctx.isStageDirty(...a);
    const loadTimelineManifest = (...a) => ctx.loadTimelineManifest(...a);
    const postMessageToPracticalIframe = (...a) => ctx.postMessageToPracticalIframe(...a);
    const renderL0Overview = (...a) => ctx.renderL0Overview(...a);
    const renderOrchestrationBar = (...a) => ctx.renderOrchestrationBar(...a);
    const renderProjectBusEpisodes = (...a) => ctx.renderProjectBusEpisodes(...a);
    const renderS5S6Panels = (...a) => ctx.renderS5S6Panels(...a);
    const renderShots = (...a) => ctx.renderShots(...a);
    const renderStageEditor = (...a) => ctx.renderStageEditor(...a);
    const renderStageRail = (...a) => ctx.renderStageRail(...a);
    const renderViewVisibility = (...a) => ctx.renderViewVisibility(...a);
    const requestJson = (...a) => ctx.requestJson(...a);
    const resetReviewState = (...a) => ctx.resetReviewState(...a);
    const selectStage = (...a) => ctx.selectStage(...a);
    const setShotStatusDotActive = (...a) => ctx.setShotStatusDotActive(...a);
    const stepToStageCode = (...a) => ctx.stepToStageCode(...a);
    const stopS5TaskPolling = (...a) => ctx.stopS5TaskPolling(...a);
    const stopTimeline = (...a) => ctx.stopTimeline(...a);
    const syncActiveStageFlags = (...a) => ctx.syncActiveStageFlags(...a);
    const syncStageUrlParam = (...a) => ctx.syncStageUrlParam(...a);
    const timelineAudioSource = (...a) => ctx.timelineAudioSource(...a);

  async function openEpisode(pipelineId, targetStage = 'S1') {
    const pid = String(pipelineId || '').trim();
    if (!pid) return null;
    const gen = state.lifecycleGen;
    stopS5TaskPolling();
    stopTimeline();
    state.timelineManifestReqSeq += 1;
    state.timelineManifest = null;
    state.timelineClips = [];
    state.timelineAudioClips = [];
    state.timelineAudioSource = '';
    state.activeTimelineIndex = -1;
    state.s6LastExport = null;
    state.s6ExportError = '';
    state.animaticReqSeq += 1;
    state.animaticInFlight = false;
    state.animaticLastMeta = null;
    state.animaticError = '';
    state.s5TaskStatusText = '';
    state.s5VideoTasks = [];
    const found = (state.projectPipelines || []).find(item => String(item.pipeline_id || item.id || '').trim() === pid);
    if (found) {
      bindPipelineContext(found);
      renderProjectBusEpisodes();
      renderL0Overview();
    } else {
      state.pipelineId = pid;
      state.shotList = [];
      state.currentShot = {
        id: '', shot_id: '', name: '加载分集镜头…', asset_id: '', canvas_id: '', entity_id: '',
        imageUrl: '', focal: 50, prompt: '',
        project_id: state.projectId || '', status: 'idle', next_action: 'storyboard', data_gaps: []
      };
      setShotStatusDotActive(false);
      resetReviewState('idle', 'storyboard', []);
      const titleEl = document.getElementById('currentShotTitle');
      if (titleEl) titleEl.textContent = '加载分集镜头…';
      const monitorEl = document.getElementById('mainMonitorImage');
      if (monitorEl) {
        monitorEl.removeAttribute('src');
        monitorEl.removeAttribute('data-gw-degradation');
        monitorEl.style.display = 'none';
      }
      const promptEl = document.getElementById('shotPromptInput');
      if (promptEl) promptEl.value = '';
      const reviewPanel = document.getElementById('productionReviewPanel');
      if (reviewPanel) {
        reviewPanel.removeAttribute('data-gw-degradation');
        reviewPanel.innerHTML = '<div class="gw-type-body-sm font-mono" style="color: var(--text-muted, rgb(148 163 184));">在 S4 完成分镜设计后，即可在此审阅镜头并提交意见。</div>';
      }
    }
    renderShots();
    renderS5S6Panels();
    if (typeof window !== 'undefined' && window.location && window.history?.replaceState) {
      try {
        const url = new URL(window.location.href);
        url.searchParams.set('pipeline_id', pid);
        url.searchParams.set('stage', targetStage);
        window.history.replaceState({}, '', url.toString());
      } catch (_) {}
    }
    const stagePromise = selectStage(targetStage);
    const manifestPromise = loadTimelineManifest(pid);
    const [stageResult] = await Promise.all([stagePromise, manifestPromise]);
    if (!isGenerationAlive(gen)) return null;
    return stageResult;
  }

  function openNewEpisodeModal(trigger) {
    const modal = document.getElementById('newEpisodeModal');
    if (!modal) return;
    const dialog = document.getElementById('newEpisodeModalDialog');
    const projNameInput = document.getElementById('newEpisodeProjectName');
    const titleInput = document.getElementById('newEpisodeTitle');
    const seedInput = document.getElementById('newEpisodeSeed');
    const errBox = document.getElementById('newEpisodeError');
    const opener = (trigger && typeof trigger.focus === 'function') ? trigger : document.activeElement;
    state.newEpisodeReturnFocus = opener;

    if (projNameInput) projNameInput.value = state.projectName ? `${state.projectName} (${state.projectId || ''})` : (state.projectId || '当前项目');
    if (titleInput) titleInput.value = `第 ${(state.projectPipelines || []).length + 1} 集`;
    if (seedInput) seedInput.value = '';
    if (errBox) {
      errBox.hidden = true;
      errBox.textContent = '';
    }
    state.newEpisodeModalSnapshot = JSON.stringify([titleInput?.value || '', seedInput?.value || '']);
    modal.hidden = false;
    modal.classList?.remove('hidden');

    if (typeof state.newEpisodeDismissUnreg === 'function') {
      try { state.newEpisodeDismissUnreg(); } catch (_) {}
      state.newEpisodeDismissUnreg = null;
    }
    const dismissOpts = {
      kind: 'modal',
      content: dialog || modal,
      trigger: opener,
      close: () => closeNewEpisodeModal(true),
      beforeClose: () => canCloseNewEpisodeModal()
    };
    if (window.FloatingDismissal?.register) {
      state.newEpisodeDismissUnreg = window.FloatingDismissal.register(modal, dismissOpts);
      window.FloatingDismissal?.scan?.();
    }
    titleInput?.focus?.();
  }

  function canCloseNewEpisodeModal() {
    if (state.creatingEpisode) return false;
    const titleVal = document.getElementById('newEpisodeTitle')?.value || '';
    const seedVal = document.getElementById('newEpisodeSeed')?.value || '';
    const draft = JSON.stringify([titleVal, seedVal]);
    if (draft === state.newEpisodeModalSnapshot) return true;
    return typeof window.confirm === 'function' ? window.confirm('分集草稿尚未保存，确认关闭并丢弃吗？') : true;
  }

  function requestCloseNewEpisodeModal() {
    const modal = document.getElementById('newEpisodeModal');
    if (window.FloatingDismissal?.closeSurface && modal) {
      return window.FloatingDismissal.closeSurface(modal);
    }
    return closeNewEpisodeModal(false);
  }

  function closeNewEpisodeModal(force = false) {
    if (!force && !canCloseNewEpisodeModal()) return false;
    const modal = document.getElementById('newEpisodeModal');
    if (modal) {
      modal.hidden = true;
      modal.classList?.add('hidden');
    }
    if (typeof state.newEpisodeDismissUnreg === 'function') {
      try { state.newEpisodeDismissUnreg(); } catch (_) {}
      state.newEpisodeDismissUnreg = null;
    }
    window.FloatingDismissal?.scan?.();
    const opener = state.newEpisodeReturnFocus;
    state.newEpisodeReturnFocus = null;
    if (opener && typeof opener.focus === 'function' && (opener.isConnected !== false)) {
      try { opener.focus(); } catch (_) {}
    }
    return true;
  }

  async function handleCreateEpisode(event) {
    if (event?.preventDefault) event.preventDefault();
    if (state.creatingEpisode) return null;
    const titleInput = document.getElementById('newEpisodeTitle');
    const seedInput = document.getElementById('newEpisodeSeed');
    const errBox = document.getElementById('newEpisodeError');
    const btn = document.getElementById('btnSubmitEpisode');
    const title = String(titleInput?.value || '').trim();
    const seed = String(seedInput?.value || '').trim();
    if (!title || !state.projectId) return null;

    state.creatingEpisode = true;
    if (errBox) {
      errBox.hidden = true;
      errBox.textContent = '';
    }
    if (btn) {
      btn.disabled = true;
      btn.setAttribute('aria-busy', 'true');
    }

    try {
      const idempotencyKey = (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function')
        ? crypto.randomUUID()
        : `ep-${Date.now()}-${Math.random().toString(36).slice(2, 9)}`;
      const created = await requestJson('/api/episode-pipelines', {
        method: 'POST',
        headers: { 'Idempotency-Key': idempotencyKey },
        body: JSON.stringify({
          project_id: state.projectId,
          title,
          seed,
          prompt_library_id: 'episode',
          prompt_item_ids: {}
        })
      });
      const pipeline = created?.pipeline || created;
      const newPid = String(pipeline?.pipeline_id || pipeline?.id || '').trim();
      state.creatingEpisode = false;
      closeNewEpisodeModal(true);

      // 写后刷新分集网格，并直接进入该集 S1
      try {
        const refreshed = await requestJson(`/api/episode-pipelines?project_id=${encodeURIComponent(state.projectId)}`);
        const all = Array.isArray(refreshed?.pipelines) ? refreshed.pipelines : [];
        state.projectPipelines = all.filter(item => String(item.project_id || '') === String(state.projectId));
        if (!state.projectPipelines.length && pipeline) state.projectPipelines = [pipeline];
      } catch (_) {
        if (pipeline) state.projectPipelines = [pipeline, ...(state.projectPipelines || [])];
      }
      state.episodesError = '';
      renderL0Overview();
      renderProjectBusEpisodes();
      if (newPid) {
        await openEpisode(newPid, 'S1');
      }
      return pipeline;
    } catch (error) {
      const msg = String(error?.detail?.message || error?.message || '创建分集失败，请稍后重试');
      if (errBox) {
        errBox.hidden = false;
        errBox.textContent = msg;
      }
      return null;
    } finally {
      state.creatingEpisode = false;
      if (btn) {
        btn.disabled = false;
        btn.setAttribute('aria-busy', 'false');
      }
    }
  }

  async function syncPipelineFromIframe(targetPipelineId = state.pipelineId) {
    const pid = String(targetPipelineId || state.pipelineId || '').trim();
    if (!pid) return null;
    const seq = ++state.stageRequestSeq;
    try {
      const payload = await requestJson(`/api/episode-pipelines/${encodeURIComponent(pid)}`);
      if (seq !== state.stageRequestSeq || pid !== state.pipelineId) return null;
      const pipeline = payload?.pipeline || payload;
      if (pipeline && typeof pipeline === 'object') {
        state.pipeline = pipeline;
        state.projectPipelines = (state.projectPipelines || []).map(item =>
          String(item?.pipeline_id || item?.id || '').trim() === pid ? pipeline : item
        );
        hydrateBackboneFromPipeline(pipeline, { preserveLocalDraft: isStageDirty(state.activeStageCode) });
        renderStageRail();
        renderStageEditor({ preserveLocalDraft: isStageDirty(state.activeStageCode) });
        renderOrchestrationBar();
        renderL0Overview();
      }
      return pipeline;
    } catch (_) {
      return null;
    }
  }

  function setupIframeBridge() {
    if (typeof window === 'undefined' || state.disposed) return;
    if (!state.messageListenerBound && typeof window.addEventListener === 'function') {
      state.messageListenerBound = true;
      state.messageHandler = event => {
        if (!isProductionPageMounted()) return;
        if (window.location?.origin && window.location.origin !== 'null' && event.origin && event.origin !== window.location.origin) {
          return;
        }
        const data = event.data;
        if (!data || typeof data !== 'object') return;
        if (data.type === 'episode-step-changed' && data.step) {
          const incomingPid = String(data.pipelineId || '').trim();
          if (incomingPid && state.pipelineId && incomingPid !== state.pipelineId) {
            return;
          }
          const nextStage = stepToStageCode(data.step, state.activeStageCode);
          if (nextStage === 'L0') {
            state.activeViewMode = 'L0';
            syncStageUrlParam('L0');
            renderStageRail();
            renderViewVisibility();
          } else {
            state.activeViewMode = nextStage;
            state.activeStageCode = nextStage;
            syncActiveStageFlags();
            syncStageUrlParam(nextStage);
            renderStageRail();
            renderStageEditor({ preserveLocalDraft: isStageDirty(nextStage) });
            renderViewVisibility();
          }
          const activeBackbone = getActiveBackboneStage();
          const incomingVersion = Number(data.version || 0);
          const localVersion = Number(activeBackbone?.version || 0);
          const summaryStep = data.stageSummary && typeof data.stageSummary === 'object' ? data.stageSummary[data.step] : null;
          const summaryChanged = Boolean(summaryStep && activeBackbone && summaryStep.status && String(summaryStep.status) !== String(activeBackbone.status || ''));
          if (state.pipelineId && (incomingVersion > localVersion || summaryChanged)) {
            syncPipelineFromIframe(incomingPid || state.pipelineId);
          }
          return;
        }
        if (data.type === 'episode-stage-updated') {
          const incomingPid = String(data.pipelineId || '').trim();
          if (!incomingPid || incomingPid === state.pipelineId) {
            syncPipelineFromIframe(incomingPid || state.pipelineId);
          }
          return;
        }
        if (data.type === 'episode-open-project-board') {
          selectStage('L0');
        }
      };
      window.addEventListener('message', state.messageHandler);
    }
    if (!state.themeObserver && typeof MutationObserver === 'function' && typeof document !== 'undefined' && document.documentElement) {
      state.themeObserver = new MutationObserver(() => {
        if (!isProductionPageMounted()) return;
        if (PRACTICAL_STAGE_SET.has(state.activeViewMode)) {
          postMessageToPracticalIframe({ type: 'gw:theme-sync', theme: currentTheme() });
        }
      });
      state.themeObserver.observe(document.documentElement, { attributes: true, attributeFilter: ['data-theme', 'class'] });
    }
  }


    return {
      canCloseNewEpisodeModal,
      closeNewEpisodeModal,
      handleCreateEpisode,
      openEpisode,
      openNewEpisodeModal,
      requestCloseNewEpisodeModal,
      setupIframeBridge,
      syncPipelineFromIframe
    };
  };
})();
