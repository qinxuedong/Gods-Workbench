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

  mods.routing = function (ctx) {
    const { MONITOR_STAGE_SET, PRACTICAL_STAGE_SET, state } = ctx;
    const applyTimelineClip = (...a) => ctx.applyTimelineClip(...a);
    const backboneHelper = (...a) => ctx.backboneHelper(...a);
    const bindCurrentShot = (...a) => ctx.bindCurrentShot(...a);
    const bindPipelineContext = (...a) => ctx.bindPipelineContext(...a);
    const blockProductionAction = (...a) => ctx.blockProductionAction(...a);
    const isGenerationAlive = (...a) => ctx.isGenerationAlive(...a);
    const isProductionPageMounted = (...a) => ctx.isProductionPageMounted(...a);
    const isStageDirty = (...a) => ctx.isStageDirty(...a);
    const loadLatestExportColdRead = (...a) => ctx.loadLatestExportColdRead(...a);
    const loadReviewForCurrentShot = (...a) => ctx.loadReviewForCurrentShot(...a);
    const loadShotDetail = (...a) => ctx.loadShotDetail(...a);
    const loadTimelineManifest = (...a) => ctx.loadTimelineManifest(...a);
    const loadVideoModels = (...a) => ctx.loadVideoModels(...a);
    const loadVideoTasksColdRead = (...a) => ctx.loadVideoTasksColdRead(...a);
    const renderEmptyProjectState = (...a) => ctx.renderEmptyProjectState(...a);
    const renderEmptyShotsGuidance = (...a) => ctx.renderEmptyShotsGuidance(...a);
    const renderEpisodesLoadErrorState = (...a) => ctx.renderEpisodesLoadErrorState(...a);
    const renderL0Overview = (...a) => ctx.renderL0Overview(...a);
    const renderNotIntegratedState = (...a) => ctx.renderNotIntegratedState(...a);
    const renderOrchestrationBar = (...a) => ctx.renderOrchestrationBar(...a);
    const renderProjectBusEpisodes = (...a) => ctx.renderProjectBusEpisodes(...a);
    const renderS5S6Panels = (...a) => ctx.renderS5S6Panels(...a);
    const renderSceneCatalog = (...a) => ctx.renderSceneCatalog(...a);
    const renderShots = (...a) => ctx.renderShots(...a);
    const renderStageEditor = (...a) => ctx.renderStageEditor(...a);
    const renderStageRail = (...a) => ctx.renderStageRail(...a);
    const renderViewVisibility = (...a) => ctx.renderViewVisibility(...a);
    const requestJson = (...a) => ctx.requestJson(...a);
    const resetPipelineRuntimeState = (...a) => ctx.resetPipelineRuntimeState(...a);
    const resetReviewState = (...a) => ctx.resetReviewState(...a);
    const resolveFallbackProjectId = (...a) => ctx.resolveFallbackProjectId(...a);
    const setupIframeBridge = (...a) => ctx.setupIframeBridge(...a);
    const stepToStageCode = (...a) => ctx.stepToStageCode(...a);
    const stopS5TaskPolling = (...a) => ctx.stopS5TaskPolling(...a);
    const syncPracticalIframe = (...a) => ctx.syncPracticalIframe(...a);
    const updateNavLinks = (...a) => ctx.updateNavLinks(...a);

  async function initRouting(projectIdOverride = '', allowFallback = true) {
    if (!isProductionPageMounted()) return false;
    setupIframeBridge();
    const gen = state.lifecycleGen;
    const routingSeq = ++state.routingRequestSeq;
    if (state.routingAbortController && typeof state.routingAbortController.abort === 'function') {
      try { state.routingAbortController.abort(); } catch (_) {}
    }
    const routingController = typeof AbortController === 'function' ? new AbortController() : null;
    state.routingAbortController = routingController;
    const reqOpts = routingController ? { signal: routingController.signal } : {};

    const params = new URLSearchParams(window.location.search);
    const rawUrlStage = String(params.get('stage') || '').trim();
    const rawUrlStep = String(params.get('step') || '').trim();
    const urlPipelineId = String(params.get('pipeline_id') || params.get('episode_pipeline_id') || '').trim();
    const pId = String(projectIdOverride || params.get('project_id') || localStorage.getItem('workspace_project_id') || '').trim();
    state.projectId = pId;
    state.episodesError = '';

    if (!pId) {
      state.projectName = '项目数据未接入';
      state.projectPipelines = [];
      state.episodesError = '缺少 project_id 上下文，请从项目中心进入项目。';
      renderNotIntegratedState();
      state.activeViewMode = 'L0';
      renderL0Overview();
      renderViewVisibility();
      updateNavLinks('');
      return false;
    }

    try {
      const body = await requestJson(`/api/projects/${encodeURIComponent(pId)}`, reqOpts);
      if (!isGenerationAlive(gen) || routingSeq !== state.routingRequestSeq || routingController?.signal?.aborted) return false;
      const proj = body?.project || body;
      if (!proj || !proj.project_id) {
        if (allowFallback) {
          const fallback = await resolveFallbackProjectId(pId);
          if (!isGenerationAlive(gen) || routingSeq !== state.routingRequestSeq) return false;
          if (fallback) return initRouting(fallback, false);
        }
        state.projectName = '项目数据未接入';
        state.projectPipelines = [];
        state.episodesError = '未找到对应项目，请返回项目中心重新选择。';
        renderNotIntegratedState();
        state.activeViewMode = 'L0';
        renderL0Overview();
        renderViewVisibility();
        updateNavLinks('');
        return false;
      }

      state.projectId = proj.project_id;
      state.projectName = proj.name || '未命名项目';
      localStorage.setItem('workspace_project_id', proj.project_id);

      const title = document.getElementById('currentProjectDisplayTitle');
      if (title) {
        const cleanName = state.projectName.replace(/^《+|》+$/g, '').trim();
        title.textContent = `《${cleanName}》· 剧集制片`;
      }

      updateNavLinks(state.projectId);
      resetPipelineRuntimeState();
      state.episodesLoading = true;
      renderL0Overview();
      let pipelinePayload = null;
      try {
        pipelinePayload = await requestJson(`/api/episode-pipelines?project_id=${encodeURIComponent(state.projectId)}`, reqOpts);
      } catch (epError) {
        if (epError?.name === 'AbortError' || !isGenerationAlive(gen) || routingSeq !== state.routingRequestSeq || routingController?.signal?.aborted) {
          return false;
        }
        state.episodesLoading = false;
        resetPipelineRuntimeState();
        state.episodesError = String(epError?.detail?.message || epError?.message || '分集数据读取失败，请稍后重试');
        state.activeViewMode = 'L0';
        renderEpisodesLoadErrorState();
        renderStageRail();
        renderStageEditor();
        renderOrchestrationBar();
        renderL0Overview();
        renderViewVisibility();
        return false;
      }
      if (!isGenerationAlive(gen) || routingSeq !== state.routingRequestSeq || routingController?.signal?.aborted) return false;
      state.episodesLoading = false;
      const pipelines = Array.isArray(pipelinePayload?.pipelines) ? pipelinePayload.pipelines : [];
      const requestedPipelineId = String(params.get('pipeline_id') || '').trim();
      const requestedRunId = String(params.get('run_id') || '').trim();
      const projectPipelines = pipelines.filter(item => String(item.project_id || '') === String(state.projectId));
      const candidatePipelines = projectPipelines.length ? projectPipelines : pipelines;
      state.projectPipelines = candidatePipelines;

      let pipeline = (requestedPipelineId
        ? candidatePipelines.find(item => String(item.pipeline_id || item.id || '').trim() === requestedPipelineId)
          || pipelines.find(item => String(item.pipeline_id || item.id || '').trim() === requestedPipelineId)
        : null)
        || (requestedRunId
          ? candidatePipelines.find(item => String(item.run_id || item.active_run_id || '').trim() === requestedRunId)
          : null)
        || candidatePipelines[0];
      if (!pipeline && requestedPipelineId) {
        try {
          const direct = await requestJson(`/api/episode-pipelines/${encodeURIComponent(requestedPipelineId)}`, reqOpts);
          if (!isGenerationAlive(gen) || routingSeq !== state.routingRequestSeq) return false;
          pipeline = direct?.pipeline || direct || null;
          if (pipeline) state.projectPipelines = [pipeline, ...state.projectPipelines];
        } catch (_) { pipeline = null; }
      }
      if (!pipeline) {
        // 项目正常加载但尚无分集：停在 L0 分集总览并展示「新建第一集」，严禁渲染「未接入」
        renderEmptyProjectState();
        return true;
      }

      const context = bindPipelineContext(pipeline);
      renderProjectBusEpisodes();
      renderL0Overview();

      let targetView = 'L0';
      if (rawUrlStage) {
        targetView = rawUrlStage.toUpperCase() === 'L0' ? 'L0' : backboneHelper().normalizeStageCode(rawUrlStage);
      } else if (rawUrlStep) {
        targetView = stepToStageCode(rawUrlStep, 'S2');
      } else if (requestedPipelineId || requestedRunId) {
        targetView = 'S1';
      } else {
        targetView = 'L0';
      }
      state.activeViewMode = targetView;
      if (targetView !== 'L0') {
        state.activeStageCode = targetView;
      }

      await loadTimelineManifest(state.pipelineId);
      if (!isGenerationAlive(gen) || routingSeq !== state.routingRequestSeq) return false;
      const requestedShotId = String(params.get('shot_id') || '').trim();
      const canvasReturned = params.get('canvas_return') === '1';
      if (state.timelineClips.length) {
        const matchedClipIdx = requestedShotId
          ? state.timelineClips.findIndex(item => String(item.shot_id || item.id || '') === requestedShotId)
          : -1;
        applyTimelineClip(matchedClipIdx >= 0 ? matchedClipIdx : 0, { render: false });
      } else if (requestedShotId) {
        const matchedShot = (state.shotList || []).find(item => String(item.shot_id || item.id || '') === requestedShotId);
        if (matchedShot) {
          state.activeShotId = matchedShot.id;
          bindCurrentShot(matchedShot);
        }
      }

      if ((!context?.shots?.length && !state.timelineClips.length) || !state.activeShotId) {
        resetReviewState('idle', 'storyboard', []);
        renderEmptyShotsGuidance();
      } else {
        await loadShotDetail(state.activeShotId);
        if (!isGenerationAlive(gen) || routingSeq !== state.routingRequestSeq) return false;
        await loadReviewForCurrentShot();
        if (!isGenerationAlive(gen) || routingSeq !== state.routingRequestSeq) return false;
      }

      renderStageRail();
      renderStageEditor({ preserveLocalDraft: isStageDirty(state.activeStageCode) });
      renderOrchestrationBar();
      renderViewVisibility();
      if (PRACTICAL_STAGE_SET.has(state.activeViewMode)) {
        syncPracticalIframe(state.activeViewMode, { forceReload: canvasReturned });
      } else if (MONITOR_STAGE_SET.has(state.activeViewMode)) {
        await Promise.allSettled([
          loadVideoModels(),
          loadVideoTasksColdRead(),
          loadLatestExportColdRead()
        ]);
        if (!isGenerationAlive(gen) || routingSeq !== state.routingRequestSeq) return false;
        renderS5S6Panels();
      }
      if (canvasReturned && typeof window !== 'undefined' && window.location && window.history?.replaceState) {
        try {
          const cleanUrl = new URL(window.location.href);
          cleanUrl.searchParams.delete('canvas_return');
          cleanUrl.searchParams.delete('canvas_updated');
          window.history.replaceState({}, '', cleanUrl.toString());
        } catch (_) {}
      }
      return true;
    } catch (error) {
      if (error?.name === 'AbortError' || !isGenerationAlive(gen) || routingSeq !== state.routingRequestSeq) {
        return false;
      }
      if (allowFallback) {
        const fallback = await resolveFallbackProjectId(pId);
        if (!isGenerationAlive(gen) || routingSeq !== state.routingRequestSeq) return false;
        if (fallback) return initRouting(fallback, false);
      }
      state.projectName = '项目数据未接入';
      state.projectPipelines = [];
      state.episodesError = String(error?.detail?.message || error?.message || '后端接口暂不可用，请稍后重试');
      renderNotIntegratedState();
      state.activeViewMode = 'L0';
      renderL0Overview();
      renderViewVisibility();
      updateNavLinks('');
      return false;
    }
  }

  async function switchProject(targetId) {
    if (!targetId) return null;
    stopS5TaskPolling();
    state.projectId = targetId;
    localStorage.setItem('workspace_project_id', targetId);

    // 更新 URL：项目切换是同一页面的上下文变更，用 replaceState 避免历史里堆出「上一个项目」的死链。
    if (typeof window !== 'undefined' && window.location) {
      const url = new URL(window.location.href);
      url.searchParams.set('project_id', targetId);
      window.history?.replaceState?.({}, '', url.toString());
    }

    const loaded = await initRouting(targetId);
    if (!loaded) {
      return blockProductionAction('PROJECT_NAVIGATION_UNAVAILABLE', '目标项目上下文读取失败，请刷新后重试。');
    }
    renderSceneCatalog();
    renderShots();
    window.lucide?.createIcons();
    return state.projectId;
  }

  async function switchAdjacentProject(direction) {
    if (!state.projectId) {
      return blockProductionAction('PROJECT_CONTEXT_REQUIRED', '缺少 project_id，未切换项目。');
    }
    try {
      const payload = await requestJson('/api/asset-registry/projects?archived=false');
      const projects = Array.isArray(payload?.projects) ? payload.projects : [];
      const projectIds = projects
        .map(project => String(project?.project_id || '').trim())
        .filter(Boolean);
      const currentIndex = projectIds.indexOf(String(state.projectId));
      const targetIndex = currentIndex + direction;
      const targetId = currentIndex >= 0 ? projectIds[targetIndex] : '';
      if (!targetId || targetId === state.projectId) {
        return blockProductionAction('PROJECT_NAVIGATION_NOT_AVAILABLE', '没有可切换的真实项目。');
      }
      return await switchProject(targetId);
    } catch (_) {
      return blockProductionAction('PROJECT_NAVIGATION_UNAVAILABLE', '真实项目列表读取失败，请刷新后重试。');
    }
  }

  function prevProject() {
    return switchAdjacentProject(-1);
  }

  function nextProject() {
    return switchAdjacentProject(1);
  }

  // 侧栏与分段选择共用当前目录状态，避免只同步外观。
  function syncEpisodeControls() {
    document.querySelectorAll('[data-production-episode]').forEach(button => {
      const selected = button.dataset.productionEpisode === state.activeEpisodeId;
      button.setAttribute('aria-pressed', String(selected));
      if (button.classList.contains('ep-pill-btn')) {
        button.classList.toggle('engaged', selected);
      } else {
        button.classList.toggle('active', selected);
      }
    });
    document.querySelectorAll('[data-production-scene]').forEach(button => {
      const scene = state.currentEpisode?.scenes?.find(item => item.id === button.dataset.productionScene);
      const selected = scene?.id === state.activeSceneId;
      button.classList.toggle('active', selected);
      button.setAttribute('aria-pressed', String(selected));
      button.setAttribute('aria-expanded', String(Boolean(scene && scene.expanded !== false)));
    });
  }

  // 3. 渲染场次镜头目录 (Scene Catalog Deck)

    return {
      initRouting,
      nextProject,
      prevProject,
      switchAdjacentProject,
      switchProject,
      syncEpisodeControls
    };
  };
})();
