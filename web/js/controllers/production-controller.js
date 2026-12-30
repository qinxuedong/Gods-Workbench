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

/**
 * Gods' Workbench - 剧集制片控制器入口 (production-controller.js)
 */

window.WorkbenchProduction = (function () {
  'use strict';

  // 历史静态契约标识：demoProjectCatalog 已移除，运行时不保留示例目录或回落数据。
  const root = typeof window !== 'undefined' ? window : globalThis;
  const mods = (root.GW && root.GW.internal && root.GW.internal.productionModules) || {};
  const ctx = {};
  if (mods.state) Object.assign(ctx, mods.state(ctx));
  if (mods.backboneHelpers) Object.assign(ctx, mods.backboneHelpers(ctx));
  if (mods.stageView) Object.assign(ctx, mods.stageView(ctx));
  if (mods.episodeModal) Object.assign(ctx, mods.episodeModal(ctx));
  if (mods.stageEditor) Object.assign(ctx, mods.stageEditor(ctx));
  if (mods.conflictModal) Object.assign(ctx, mods.conflictModal(ctx));
  if (mods.orchestration) Object.assign(ctx, mods.orchestration(ctx));
  if (mods.timeline) Object.assign(ctx, mods.timeline(ctx));
  if (mods.timelineLut) Object.assign(ctx, mods.timelineLut(ctx));
  if (mods.reviewGate) Object.assign(ctx, mods.reviewGate(ctx));
  if (mods.routing) Object.assign(ctx, mods.routing(ctx));
  if (mods.sceneCatalog) Object.assign(ctx, mods.sceneCatalog(ctx));
  if (mods.s5s6Media) Object.assign(ctx, mods.s5s6Media(ctx));
  if (mods.s5s6Tasks) Object.assign(ctx, mods.s5s6Tasks(ctx));

  const { state } = ctx;
  const addReviewComment = (...a) => ctx.addReviewComment(...a);
  const addScene = (...a) => ctx.addScene(...a);
  const adoptStageDraft = (...a) => ctx.adoptStageDraft(...a);
  const applyTimelineClipLut = (...a) => ctx.applyTimelineClipLut(...a);
  const bindCurrentShot = (...a) => ctx.bindCurrentShot(...a);
  const bindProductionContext = (...a) => ctx.bindProductionContext(...a);
  const buildCanvasRefineUrl = (...a) => ctx.buildCanvasRefineUrl(...a);
  const cancelOrchestration = (...a) => ctx.cancelOrchestration(...a);
  const clearTimelineClipLut = (...a) => ctx.clearTimelineClipLut(...a);
  const closeConflictModal = (...a) => ctx.closeConflictModal(...a);
  const closeNewEpisodeModal = (...a) => ctx.closeNewEpisodeModal(...a);
  const exportCurrentStage = (...a) => ctx.exportCurrentStage(...a);
  const exportMasterVideo = (...a) => ctx.exportMasterVideo(...a);
  const extractS4Shots = (...a) => ctx.extractS4Shots(...a);
  const filterVideoProviders = (...a) => ctx.filterVideoProviders(...a);
  const generateAnimatic = (...a) => ctx.generateAnimatic(...a);
  const handleCreateEpisode = (...a) => ctx.handleCreateEpisode(...a);
  const hasEpisodesLoadError = (...a) => ctx.hasEpisodesLoadError(...a);
  const initRouting = (...a) => ctx.initRouting(...a);
  const isGenerationAlive = (...a) => ctx.isGenerationAlive(...a);
  const isProductionPageMounted = (...a) => ctx.isProductionPageMounted(...a);
  const isProjectContextReady = (...a) => ctx.isProjectContextReady(...a);
  const loadLatestExportColdRead = (...a) => ctx.loadLatestExportColdRead(...a);
  const loadLutAssets = (...a) => ctx.loadLutAssets(...a);
  const loadReviewForCurrentShot = (...a) => ctx.loadReviewForCurrentShot(...a);
  const loadTimelineManifest = (...a) => ctx.loadTimelineManifest(...a);
  const loadVideoModels = (...a) => ctx.loadVideoModels(...a);
  const loadVideoTasksColdRead = (...a) => ctx.loadVideoTasksColdRead(...a);
  const nextProject = (...a) => ctx.nextProject(...a);
  const openConflictModal = (...a) => ctx.openConflictModal(...a);
  const openCurrentShotInCanvas = (...a) => ctx.openCurrentShotInCanvas(...a);
  const openEpisode = (...a) => ctx.openEpisode(...a);
  const openInCanvas = (...a) => ctx.openInCanvas(...a);
  const openNewEpisodeModal = (...a) => ctx.openNewEpisodeModal(...a);
  const pauseOrchestration = (...a) => ctx.pauseOrchestration(...a);
  const playTimeline = (...a) => ctx.playTimeline(...a);
  const pollOrchestrationStatus = (...a) => ctx.pollOrchestrationStatus(...a);
  const prevProject = (...a) => ctx.prevProject(...a);
  const reloadBus = (...a) => ctx.reloadBus(...a);
  const renderEmptyShotsGuidance = (...a) => ctx.renderEmptyShotsGuidance(...a);
  const renderEpisodesLoadErrorState = (...a) => ctx.renderEpisodesLoadErrorState(...a);
  const renderL0Overview = (...a) => ctx.renderL0Overview(...a);
  const renderNotIntegratedState = (...a) => ctx.renderNotIntegratedState(...a);
  const renderOrchestrationBar = (...a) => ctx.renderOrchestrationBar(...a);
  const renderReviewPanel = (...a) => ctx.renderReviewPanel(...a);
  const renderS5S6Panels = (...a) => ctx.renderS5S6Panels(...a);
  const renderSceneCatalog = (...a) => ctx.renderSceneCatalog(...a);
  const renderShots = (...a) => ctx.renderShots(...a);
  const renderStageEditor = (...a) => ctx.renderStageEditor(...a);
  const renderStageRail = (...a) => ctx.renderStageRail(...a);
  const renderStageS4ShotsPanel = (...a) => ctx.renderStageS4ShotsPanel(...a);
  const renderTimelineLutPanel = (...a) => ctx.renderTimelineLutPanel(...a);
  const renderViewVisibility = (...a) => ctx.renderViewVisibility(...a);
  const requestCloseNewEpisodeModal = (...a) => ctx.requestCloseNewEpisodeModal(...a);
  const resolveConflict = (...a) => ctx.resolveConflict(...a);
  const resumeOrchestration = (...a) => ctx.resumeOrchestration(...a);
  const saveCurrentStage = (...a) => ctx.saveCurrentStage(...a);
  const selectCatalogShot = (...a) => ctx.selectCatalogShot(...a);
  const selectEpisode = (...a) => ctx.selectEpisode(...a);
  const selectEpisodeTab = (...a) => ctx.selectEpisodeTab(...a);
  const selectShot = (...a) => ctx.selectShot(...a);
  const selectStage = (...a) => ctx.selectStage(...a);
  const selectTimelineClip = (...a) => ctx.selectTimelineClip(...a);
  const setFocal = (...a) => ctx.setFocal(...a);
  const setStageDraft = (...a) => ctx.setStageDraft(...a);
  const setupIframeBridge = (...a) => ctx.setupIframeBridge(...a);
  const startOrchestration = (...a) => ctx.startOrchestration(...a);
  const startOrchestrationPolling = (...a) => ctx.startOrchestrationPolling(...a);
  const stopOrchestrationPolling = (...a) => ctx.stopOrchestrationPolling(...a);
  const stopS5TaskPolling = (...a) => ctx.stopS5TaskPolling(...a);
  const stopTimeline = (...a) => ctx.stopTimeline(...a);
  const submitI2vVideoTask = (...a) => ctx.submitI2vVideoTask(...a);
  const submitReviewDecision = (...a) => ctx.submitReviewDecision(...a);
  const submitSingleShotGenerate = (...a) => ctx.submitSingleShotGenerate(...a);
  const switchProject = (...a) => ctx.switchProject(...a);
  const syncPracticalIframe = (...a) => ctx.syncPracticalIframe(...a);
  const toggleCrossStageConfig = (...a) => ctx.toggleCrossStageConfig(...a);
  const toggleS4ShotsPanel = (...a) => ctx.toggleS4ShotsPanel(...a);
  const toggleSceneCard = (...a) => ctx.toggleSceneCard(...a);
  const triggerGenerate = (...a) => ctx.triggerGenerate(...a);
  const updateTimelineLutIntensity = (...a) => ctx.updateTimelineLutIntensity(...a);

  function unbindStageEditorInput() {
    if (state.stageEditorNode && state.stageEditorInputHandler) {
      try { state.stageEditorNode.removeEventListener?.('input', state.stageEditorInputHandler); } catch (_) {}
    }
    state.stageEditorNode = null;
    state.stageEditorInputHandler = null;
  }

  function bindStageEditorInput() {
    unbindStageEditorInput();
    const editor = document.getElementById('stageContentEditor');
    if (editor && typeof editor.addEventListener === 'function') {
      state.stageEditorNode = editor;
      state.stageEditorInputHandler = () => {
        if (!isProductionPageMounted()) return;
        const summaryInput = document.getElementById('stageEditSummary');
        setStageDraft(state.activeStageCode, {
          text: String(editor.value ?? ''),
          summary: summaryInput ? String(summaryInput.value ?? '') : '',
          dirty: true
        });
        renderStageRail();
      };
      editor.addEventListener('input', state.stageEditorInputHandler);
    }
  }

  function dispose() {
    state.disposed = true;
    state.lifecycleGen += 1;
    state.routingRequestSeq += 1;
    state.stageRequestSeq += 1;
    state.providersReqSeq += 1;
    if (state.routingAbortController && typeof state.routingAbortController.abort === 'function') {
      try { state.routingAbortController.abort(); } catch (_) {}
    }
    state.routingAbortController = null;
    if (state.stageAbortController && typeof state.stageAbortController.abort === 'function') {
      try { state.stageAbortController.abort(); } catch (_) {}
    }
    state.stageAbortController = null;
    stopOrchestrationPolling();
    stopS5TaskPolling();
    stopTimeline();
    unbindStageEditorInput();
    if (state.messageListenerBound && state.messageHandler && typeof window !== 'undefined' && typeof window.removeEventListener === 'function') {
      try { window.removeEventListener('message', state.messageHandler); } catch (_) {}
    }
    state.messageListenerBound = false;
    state.messageHandler = null;
    if (state.themeObserver && typeof state.themeObserver.disconnect === 'function') {
      try { state.themeObserver.disconnect(); } catch (_) {}
    }
    state.themeObserver = null;
    try { closeNewEpisodeModal({ restoreFocus: false }); } catch (_) {}
    try { closeConflictModal({ restoreFocus: false }); } catch (_) {}
  }

  async function rebind() {
    state.disposed = false;
    state.lifecycleGen += 1;
    setupIframeBridge();
    bindStageEditorInput();
    if (!isProductionPageMounted()) return false;
    return reloadBus();
  }

  async function init() {
    state.disposed = false;
    state.lifecycleGen += 1;
    const gen = state.lifecycleGen;
    setupIframeBridge();
    bindStageEditorInput();
    await initRouting();
    if (!isGenerationAlive(gen)) return;
    renderSceneCatalog();
    renderShots();
    if (hasEpisodesLoadError()) {
      renderEpisodesLoadErrorState();
      renderL0Overview();
    } else if (isProjectContextReady() && !state.shotList.length && !state.timelineClips.length) {
      renderEmptyShotsGuidance();
    }
    renderStageRail();
    renderStageEditor({ preserveLocalDraft: state.stageDirty });
    renderOrchestrationBar();
    setFocal(state.currentShot.focal);
    window.lucide?.createIcons();
  }

  if (typeof window !== 'undefined' && window.addEventListener) {
    window.addEventListener('beforeunload', () => {
      stopOrchestrationPolling();
      stopS5TaskPolling();
    });
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', init);
  } else {
    init();
  }

  // 向全站统一上下文总线注册制片页场景读取器（单一真源）。
  (function registerWorkbenchContextProvider() {
    const entry = ['production', () => {
      const params = new URLSearchParams(location.search || '');
      const stageNode = document.querySelector?.('[data-production-stage].active, [data-production-stage][aria-current="true"]');
      return {
        page: '制片页',
        projectId: state.projectId || params.get('project_id') || params.get('project') || null,
        episodeId: state.activeEpisodeId || params.get('episode_id') || params.get('episode') || null,
        stage: state.activeStageCode || stageNode?.getAttribute?.('data-production-stage') || state.currentShot?.stage || params.get('stage') || null,
        selectedAssetIds: [],
        selectedNodeIds: [],
        activeTaskIds: [],
        filters: {},
      };
    }, {}];
    if (window.GWContextProvider?.register) window.GWContextProvider.register(...entry);
    else (((window.GW = window.GW || {}).internal = window.GW.internal || {}).__gwContextProviderQueue = window.GW.internal.__gwContextProviderQueue || []).push(entry);
  })();

  return {
    initRouting,
    renderSceneCatalog,
    renderShots,
    selectEpisodeTab,
    toggleSceneCard,
    selectCatalogShot,
    selectEpisode,
    selectScene: toggleSceneCard,
    selectShot,
    reloadBus,
    setFocal,
    triggerGenerate,
    regenerateCurrentShot: triggerGenerate,
    addScene,
    switchProject,
    prevProject,
    nextProject,
    bindCurrentShot,
    bindProductionContext,
    loadTimelineManifest,
    playTimeline,
    stopTimeline,
    selectTimelineClip,
    loadLutAssets,
    applyTimelineClipLut,
    clearTimelineClipLut,
    updateTimelineLutIntensity,
    renderTimelineLutPanel,
    loadReviewForCurrentShot,
    addReviewComment,
    submitReviewDecision,
    renderReviewPanel,
    renderNotIntegratedState,
    selectStage,
    saveCurrentStage,
    adoptStageDraft,
    exportCurrentStage,
    toggleCrossStageConfig,
    startOrchestration,
    pollOrchestrationStatus,
    startOrchestrationPolling,
    stopOrchestrationPolling,
    pauseOrchestration,
    resumeOrchestration,
    cancelOrchestration,
    openConflictModal,
    closeConflictModal,
    resolveConflict,
    renderStageRail,
    renderStageEditor,
    renderOrchestrationBar,
    renderL0Overview,
    renderViewVisibility,
    openEpisode,
    openNewEpisodeModal,
    requestCloseNewEpisodeModal,
    closeNewEpisodeModal,
    handleCreateEpisode,
    syncPracticalIframe,
    buildCanvasRefineUrl,
    openInCanvas,
    openCurrentShotInCanvas,
    extractS4Shots,
    renderStageS4ShotsPanel,
    toggleS4ShotsPanel,
    filterVideoProviders,
    loadVideoModels,
    generateAnimatic,
    submitSingleShotGenerate,
    submitI2vVideoTask,
    loadVideoTasksColdRead,
    loadLatestExportColdRead,
    exportMasterVideo,
    stopS5TaskPolling,
    renderS5S6Panels,
    getState: () => ({
      ...state,
      timelineClips: [...state.timelineClips],
      backboneStages: [...state.backboneStages],
      orchestration: { ...(state.orchestration || {}) }
    }),
    dispose,
    rebind
  };
})();
