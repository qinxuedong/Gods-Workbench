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

  mods.stageView = function (ctx) {
    const { state } = ctx;
    const backboneHelper = (...a) => ctx.backboneHelper(...a);
    const esc = (...a) => ctx.esc(...a);
    const getActiveBackboneStage = (...a) => ctx.getActiveBackboneStage(...a);
    const getProductionBusList = (...a) => ctx.getProductionBusList(...a);
    const openEpisode = (...a) => ctx.openEpisode(...a);
    const openNewEpisodeModal = (...a) => ctx.openNewEpisodeModal(...a);
    const reloadBus = (...a) => ctx.reloadBus(...a);
    const renderOrchestrationBar = (...a) => ctx.renderOrchestrationBar(...a);
    const renderS5S6Panels = (...a) => ctx.renderS5S6Panels(...a);
    const renderStageEditor = (...a) => ctx.renderStageEditor(...a);
    const renderStageRail = (...a) => ctx.renderStageRail(...a);
    const renderStageS4ShotsPanel = (...a) => ctx.renderStageS4ShotsPanel(...a);
    const resetReviewState = (...a) => ctx.resetReviewState(...a);
    const stopOrchestrationPolling = (...a) => ctx.stopOrchestrationPolling(...a);
    const stopS5TaskPolling = (...a) => ctx.stopS5TaskPolling(...a);
    const stopTimeline = (...a) => ctx.stopTimeline(...a);
    const timelineAudioSource = (...a) => ctx.timelineAudioSource(...a);

  // L0 分集总览 + S1～S6 独占视图状态机、内嵌实战流双向同步与新建分集闭环
  const PRACTICAL_STAGE_SET = new Set(['S1', 'S2', 'S3', 'S4']);
  const MONITOR_STAGE_SET = new Set(['S5', 'S6']);

  function currentTheme() {
    if (typeof document === 'undefined') return 'dark';
    const attr = document.documentElement?.getAttribute?.('data-theme');
    if (attr === 'light' || attr === 'dark') return attr;
    return document.documentElement?.classList?.contains?.('theme-light') ? 'light' : 'dark';
  }

  function stageToEmbeddedStep(stageCode) {
    if (stageCode === 'S3') return 'assets';
    if (stageCode === 'S4') return 'video';
    return 'script';
  }

  function stepToStageCode(step, fallbackStage = '') {
    const raw = String(step || '').trim().toLowerCase();
    if (raw === 'episodes' || raw === 'l0') return 'L0';
    if (raw === 'assets') return 'S3';
    if (raw === 'video' || raw === 'audio_compose' || raw === 'storyboard') return 'S4';
    if (raw === 'script') {
      return fallbackStage === 'S1' ? 'S1' : 'S2';
    }
    return fallbackStage || 'S1';
  }

  function postMessageToPracticalIframe(payload) {
    const iframe = document.getElementById('productionPipelineIframe');
    if (!iframe || !iframe.contentWindow || typeof iframe.contentWindow.postMessage !== 'function') return false;
    const targetOrigin = (typeof window !== 'undefined' && window.location?.origin && window.location.origin !== 'null')
      ? window.location.origin
      : '*';
    try {
      iframe.contentWindow.postMessage(payload, targetOrigin);
      return true;
    } catch (_) {
      return false;
    }
  }

  function buildPracticalStageSyncPayload(stageCode) {
    const activeStage = getActiveBackboneStage();
    return {
      type: 'gw:production-sync-stage',
      projectId: state.projectId || '',
      pipelineId: state.pipelineId || '',
      stageCode,
      step: stageToEmbeddedStep(stageCode),
      version: Number(activeStage?.version || 1),
      orchestrationStatus: String(state.orchestration?.status || 'idle'),
      theme: currentTheme()
    };
  }

  function syncPracticalIframe(stageCode, { forceReload = false } = {}) {
    if (!PRACTICAL_STAGE_SET.has(stageCode)) return;
    const iframe = document.getElementById('productionPipelineIframe');
    if (!iframe || !state.projectId || !state.pipelineId) return;
    const step = stageToEmbeddedStep(stageCode);
    const key = `${state.projectId}::${state.pipelineId}`;
    const payload = buildPracticalStageSyncPayload(stageCode);
    const currentSrc = String(iframe.getAttribute?.('src') || iframe.src || '');
    const needLoad = forceReload || state.iframeBoundKey !== key || !currentSrc || currentSrc === 'about:blank';
    if (needLoad) {
      state.iframeBoundKey = key;
      const targetUrl = `/static/episode-pipeline.html?embedded=1&project_id=${encodeURIComponent(state.projectId)}&pipeline_id=${encodeURIComponent(state.pipelineId)}&step=${encodeURIComponent(step)}&stage=${encodeURIComponent(stageCode)}`;
      iframe.onload = () => {
        if (PRACTICAL_STAGE_SET.has(state.activeViewMode) && state.iframeBoundKey === key) {
          postMessageToPracticalIframe(buildPracticalStageSyncPayload(state.activeStageCode));
          postMessageToPracticalIframe({ type: 'gw:theme-sync', theme: currentTheme() });
        }
      };
      iframe.setAttribute?.('src', targetUrl);
      if (iframe.src !== targetUrl) iframe.src = targetUrl;
    } else {
      postMessageToPracticalIframe(payload);
    }
  }

  function renderViewVisibility() {
    const mode = state.activeViewMode || 'L0';
    const isL0 = mode === 'L0';
    const isPractical = PRACTICAL_STAGE_SET.has(mode);
    const isMonitor = MONITOR_STAGE_SET.has(mode);

    const viewModeAttr = isL0 ? 'L0' : (isPractical ? 'S1-S4' : 'S5-S6');
    const workspace = document.getElementById('productionWorkspace');
    if (workspace) {
      workspace.setAttribute('data-view-mode', viewModeAttr);
    }
    const main = document.getElementById('productionMain');
    if (main) {
      main.setAttribute('data-view-mode', viewModeAttr);
    }

    const l0Section = document.getElementById('productionL0OverviewSection');
    if (l0Section) l0Section.hidden = !isL0;

    const practicalSection = document.getElementById('productionStagePracticalSection');
    if (practicalSection) practicalSection.hidden = !isPractical;

    const s5s6Section = document.getElementById('productionS5S6Workspace');
    if (s5s6Section) s5s6Section.hidden = !isMonitor;

    const sceneDeck = document.getElementById('sceneCatalogDeck');
    if (sceneDeck) sceneDeck.hidden = !isMonitor;

    const emptyBanner = document.getElementById('productionS5S6EmptyBanner');
    if (emptyBanner) {
      const hasShotsOrTimeline = Boolean((state.shotList && state.shotList.length) || (state.timelineClips && state.timelineClips.length));
      emptyBanner.hidden = !(isMonitor && !hasShotsOrTimeline && !hasEpisodesLoadError());
    }

    const monitorEmptyHint = document.getElementById('mainMonitorEmptyHint');
    if (monitorEmptyHint) {
      monitorEmptyHint.hidden = Boolean(state.currentShot?.imageUrl);
    }

    renderStageS4ShotsPanel();
    if (isMonitor) {
      renderS5S6Panels();
    }
  }

  function resetPipelineRuntimeState() {
    stopOrchestrationPolling();
    stopS5TaskPolling();
    stopTimeline();
    state.pipelineId = '';
    state.pipelineVersion = 0;
    state.pipeline = null;
    state.projectPipelines = [];
    state.backboneStages = [];
    state.orchestration = { status: 'idle' };
    state.orchLastError = '';
    state.stageDirty = false;
    state.stageDrafts = {};
    state.stageSavingMap = {};
    state.stageSaving = false;
    state.episodes = [];
    state.currentEpisode = null;
    state.activeEpisodeId = '';
    state.activeSceneId = '';
    state.activeShotId = '';
    state.shotList = [];
    state.timelineManifestReqSeq += 1;
    state.timelineManifest = null;
    state.timelineClips = [];
    state.timelineAudioClips = [];
    state.timelineAudioSource = '';
    state.activeTimelineIndex = -1;
    state.animaticReqSeq += 1;
    state.animaticInFlight = false;
    state.animaticLastMeta = null;
    state.animaticError = '';
    state.s6LastExport = null;
    state.s6ExportError = '';
    state.iframeBoundKey = '';
    state.currentShot = {
      id: '', shot_id: '', name: '尚未选择镜头', asset_id: '', canvas_id: '', entity_id: '',
      imageUrl: '', focal: 50, prompt: '',
      project_id: state.projectId || '', status: 'idle', next_action: 'storyboard', data_gaps: []
    };
    resetReviewState('idle', 'storyboard', []);
    setShotStatusDotActive(false);

    const editor = document.getElementById('stageContentEditor');
    if (editor) {
      editor.value = '';
      editor.removeAttribute?.('data-stage-code');
    }
    const verBadge = document.getElementById('stageVersionBadge');
    if (verBadge) verBadge.textContent = 'v1';
    const shotTitle = document.getElementById('currentShotTitle');
    if (shotTitle) shotTitle.textContent = '尚未选择镜头';
    const prompt = document.getElementById('shotPromptInput');
    if (prompt) prompt.value = '';
    const monitor = document.getElementById('mainMonitorImage');
    if (monitor) {
      monitor.removeAttribute('src');
      monitor.style.display = 'none';
      monitor.removeAttribute('data-gw-degradation');
    }
    const episodeTag = document.getElementById('catalogEpisodeTag');
    if (episodeTag) episodeTag.textContent = '暂无分集';
    const episodePills = document.getElementById('catalogEpisodePills');
    if (episodePills) episodePills.innerHTML = '';
    const sceneList = document.getElementById('sceneCatalogList');
    if (sceneList) sceneList.innerHTML = '<div class="p-3 gw-type-body-sm font-mono" style="color: var(--text-muted, rgb(148 163 184));">在 S4 完成分镜设计后自动生成场次与镜头</div>';
    const shotTrack = document.getElementById('shotTrackList');
    if (shotTrack) shotTrack.innerHTML = '<div class="col-span-6 p-3 text-center gw-type-body-sm font-mono" style="color: var(--text-muted, rgb(148 163 184));">在 S4 完成分镜设计后自动生成场次与镜头</div>';
    const reviewPanel = document.getElementById('productionReviewPanel');
    if (reviewPanel) {
      reviewPanel.removeAttribute('data-gw-degradation');
      reviewPanel.innerHTML = '<div class="gw-type-body-sm font-mono" style="color: var(--text-muted, rgb(148 163 184));">在 S4 完成分镜设计后，即可在此审阅镜头并提交意见。</div>';
    }
  }

  function renderL0Overview() {
    const list = Array.isArray(state.projectPipelines) ? state.projectPipelines : [];
    const countText = `${list.length} 集`;
    const l0Badge = document.getElementById('l0EpisodeCountBadge');
    if (l0Badge) l0Badge.textContent = state.episodesLoading ? '加载中…' : (state.episodesError ? '—' : countText);
    const totalTag = document.getElementById('episodesTotalCountTag');
    if (totalTag) totalTag.textContent = state.episodesLoading ? '正在加载分集…' : (state.episodesError ? '读取失败' : `${list.length} 个分集`);

    const grid = document.getElementById('episodesGrid');
    if (!grid) return;

    if (state.episodesLoading) {
      grid.innerHTML = `
        <div class="champagne-card p-6 text-center space-y-2" data-l0-loading="true" role="status" aria-live="polite">
          <div class="gw-type-section" style="color: var(--text-main, rgb(241 245 249));">正在加载项目分集…</div>
          <p class="gw-type-body-sm font-mono" style="color: var(--text-muted, rgb(148 163 184));">请稍候，正在同步当前项目的制片流水线列表。</p>
        </div>
      `;
      return;
    }

    if (state.episodesError) {
      grid.innerHTML = `
        <div class="champagne-card p-6 text-center space-y-3" data-gw-degradation="error" role="alert">
          <div class="gw-type-section text-amber-300">分集数据读取失败</div>
          <p class="gw-type-body-sm font-mono" style="color: var(--text-muted, rgb(148 163 184));">${esc(state.episodesError)}</p>
          <div>
            <button type="button" class="hw-btn hw-btn-gold btn-size-sm" onclick="WorkbenchProduction.reloadBus()">重试加载</button>
          </div>
        </div>
      `;
      return;
    }

    if (!list.length) {
      grid.innerHTML = `
        <div class="champagne-card p-8 text-center space-y-4 max-w-xl mx-auto my-6" data-l0-empty="true">
          <div class="gw-type-title" style="color: var(--text-main, rgb(241 245 249));">该项目还没有创建分集</div>
          <p class="gw-type-body-md" style="color: var(--text-muted, rgb(148 163 184));">点击下方按钮新建第一集，即可直接进入 S1 策划大纲、S2 剧本审校、S3 资产定妆与 S4 分镜设计。</p>
          <div class="pt-1">
            <button type="button" id="btnCreateFirstEpisode" class="hw-btn hw-btn-gold" onclick="WorkbenchProduction.openNewEpisodeModal(this)">＋ 新建第一集</button>
          </div>
        </div>
      `;
      return;
    }

    const helper = backboneHelper();
    const cards = list.map((item, idx) => {
      const pid = String(item.pipeline_id || item.id || '').trim();
      const epCode = `EP.${String(idx + 1).padStart(2, '0')}`;
      const title = String(item.title || item.episode_title || item.name || `第 ${idx + 1} 集`).trim();
      const seed = String(item.seed || '').trim();
      const stages = helper.extractBackboneStages(item);
      const completedCount = stages.filter(s => s.status === 'completed').length;
      const activeStage = stages.find(s => s.status === 'running' || s.status === 'waiting_review' || s.status === 'waiting_gate')
        || stages.find(s => s.status !== 'completed')
        || stages[stages.length - 1];
      const isSelected = pid && pid === state.pipelineId;
      return `
        <article class="gw-l0-episode-card rounded-xl p-4 flex flex-col justify-between gap-3 cursor-pointer ${isSelected ? 'active' : ''}" data-l0-episode-card="${esc(pid)}" aria-selected="${isSelected ? 'true' : 'false'}" onclick="WorkbenchProduction.openEpisode('${esc(pid)}')">
          <div class="space-y-2 min-w-0">
            <div class="flex items-center justify-between gap-2">
              <span class="gw-stage-meta-tag">${esc(epCode)}</span>
              <span class="gw-type-body-sm font-mono" style="color: var(--text-muted, rgb(148 163 184));">${completedCount}/${stages.length || 6} 阶段完成</span>
            </div>
            <h2 class="gw-type-section truncate" style="color: var(--text-main, rgb(241 245 249));">${esc(title)}</h2>
            <p class="gw-type-body-sm line-clamp-2" style="color: var(--text-muted, rgb(148 163 184));">${esc(seed || '点击进入该分集 S1～S6 制片流程')}</p>
          </div>
          <div class="flex items-center justify-between pt-2 border-t gap-2" style="border-color: var(--gw-border-subtle, rgba(255,255,255,0.1));">
            <span class="gw-type-body-sm font-mono" style="color: var(--gold-primary, rgb(223 195 132));">${esc(activeStage?.shortLabel || 'S1 策划大纲')} · ${esc(helper.statusLabel(activeStage?.status || 'not_started'))}</span>
            <button type="button" class="hw-btn btn-size-sm shrink-0" onclick="event.stopPropagation(); WorkbenchProduction.openEpisode('${esc(pid)}')">进入制作</button>
          </div>
        </article>
      `;
    }).join('');
    grid.innerHTML = `<div class="grid grid-cols-1 md:grid-cols-2 xl:grid-cols-3 gap-4">${cards}</div>`;
  }

  function renderEmptyProjectState() {
    stopOrchestrationPolling();
    state.pipelineId = '';
    state.pipelineVersion = 0;
    state.pipeline = null;
    state.backboneStages = [];
    state.orchestration = { status: 'idle' };
    state.orchLastError = '';
    state.episodes = [];
    state.currentEpisode = null;
    state.activeEpisodeId = '';
    state.activeSceneId = '';
    state.activeShotId = '';
    state.shotList = [];
    state.timelineManifest = null;
    state.timelineClips = [];
    state.timelineAudioClips = [];
    state.iframeBoundKey = '';
    state.currentShot = {
      id: '', shot_id: '', name: '尚未选择镜头', asset_id: '', canvas_id: '', entity_id: '',
      imageUrl: '', focal: 50, prompt: '',
      project_id: state.projectId || '', status: 'idle', next_action: 'storyboard', data_gaps: []
    };
    resetReviewState('idle', 'storyboard', []);

    const busList = getProductionBusList();
    if (busList) {
      busList.innerHTML = `
        <div class="p-3 rounded-xl space-y-2 gw-type-body-sm" style="background: var(--gw-control-bg, rgb(12 15 21)); border: 1px solid var(--gw-border-subtle, rgba(255,255,255,0.1)); color: var(--text-muted, rgb(148 163 184));">
          <div>该项目尚无分集</div>
          <button type="button" class="hw-btn hw-btn-gold btn-size-sm w-full" onclick="WorkbenchProduction.openNewEpisodeModal(this)">＋ 新建第一集</button>
        </div>
      `;
    }
    const episodeTag = document.getElementById('catalogEpisodeTag');
    if (episodeTag) episodeTag.textContent = '暂无分集';
    const episodePills = document.getElementById('catalogEpisodePills');
    if (episodePills) episodePills.innerHTML = '';
    const sceneList = document.getElementById('sceneCatalogList');
    if (sceneList) {
      sceneList.innerHTML = '<div class="p-3 gw-type-body-sm font-mono" style="color: var(--text-muted, rgb(148 163 184));">新建分集并在 S4 完成分镜设计后，场次与镜头将在此展示。</div>';
    }
    const shotTitle = document.getElementById('currentShotTitle');
    if (shotTitle) shotTitle.textContent = '尚未选择镜头';
    const timelineStatus = document.getElementById('timelinePlaybackStatus');
    if (timelineStatus) {
      timelineStatus.removeAttribute('data-gw-degradation');
      timelineStatus.textContent = '在 S4 完成分镜设计后自动生成场次与镜头';
    }

    state.activeViewMode = 'L0';
    renderL0Overview();
    renderStageRail();
    renderStageEditor();
    renderOrchestrationBar();
    renderViewVisibility();
  }

  function hasEpisodesLoadError() {
    return Boolean(state.projectId && state.episodesError && state.projectName && state.projectName !== '项目数据未接入');
  }

  function isProjectContextReady() {
    return Boolean(state.projectId && !state.episodesError && state.projectName && state.projectName !== '项目数据未接入');
  }

  function episodesLoadErrorMarkup(summaryText) {
    const detail = esc(state.episodesError || '分集数据读取失败，请稍后重试');
    return `
      <div class="p-3 rounded-xl space-y-2 gw-type-body-sm" data-gw-degradation="error" role="alert" style="background: var(--gw-control-bg, rgb(12 15 21)); border: 1px solid rgba(245, 158, 11, 0.35); color: var(--text-main, rgb(241 245 249));">
        <div class="font-semibold text-amber-300">${esc(summaryText || '分集数据读取失败')}</div>
        <div class="font-mono" style="color: var(--text-muted, rgb(148 163 184));">${detail}</div>
        <div><button type="button" class="hw-btn hw-btn-gold btn-size-sm" onclick="WorkbenchProduction.reloadBus()">重试加载</button></div>
      </div>
    `;
  }

  function renderEpisodesLoadErrorState() {
    state.currentShot = {
      id: '', name: '分集数据读取失败', imageUrl: '', focal: 50, prompt: '',
      project_id: state.projectId || '', status: 'error', next_action: 'retry', data_gaps: []
    };
    setShotStatusDotActive(false);
    const busList = getProductionBusList();
    if (busList) {
      busList.innerHTML = episodesLoadErrorMarkup('分集列表读取失败');
    }
    const shotTitle = document.getElementById('currentShotTitle');
    if (shotTitle) shotTitle.textContent = '分集数据读取失败';
    const monitor = document.getElementById('mainMonitorImage');
    if (monitor) {
      monitor.removeAttribute('src');
      monitor.removeAttribute('data-gw-degradation');
      monitor.style.display = 'none';
      const oldNotInt = monitor.parentElement?.querySelector?.('[data-production-empty-state]');
      if (oldNotInt) oldNotInt.remove();
    }
    const tagEl = document.getElementById('catalogEpisodeTag');
    if (tagEl) tagEl.textContent = '读取失败';
    const episodePills = document.getElementById('catalogEpisodePills');
    if (episodePills) {
      episodePills.innerHTML = '<span class="gw-type-body-sm font-mono text-amber-300" data-gw-degradation="error">分集列表读取失败，请重试加载</span>';
    }
    const sceneList = document.getElementById('sceneCatalogList');
    if (sceneList) {
      sceneList.innerHTML = episodesLoadErrorMarkup('场次与镜头读取失败');
    }
    const track = document.getElementById('shotTrackList');
    if (track) {
      track.innerHTML = `<div class="col-span-6">${episodesLoadErrorMarkup('镜头轨道读取失败')}</div>`;
    }
    const timelineStatus = document.getElementById('timelinePlaybackStatus');
    if (timelineStatus) {
      timelineStatus.setAttribute('data-gw-degradation', 'error');
      timelineStatus.textContent = '分集数据读取失败，请重试加载';
    }
    renderViewVisibility();
  }

  function setShotStatusDotActive(active) {
    const dot = document.getElementById('currentShotStatusDot');
    if (!dot || !dot.classList) return;
    dot.classList.toggle('bg-emerald-400', Boolean(active));
    dot.classList.toggle('bg-slate-500/60', !active);
  }

  function renderEmptyShotsGuidance() {
    state.currentShot = {
      id: '', shot_id: '', name: '尚未选择镜头', asset_id: '', canvas_id: '', entity_id: '',
      imageUrl: '', focal: 50, prompt: '',
      project_id: state.projectId || '', status: 'idle', next_action: 'storyboard', data_gaps: []
    };
    setShotStatusDotActive(false);
    const shotTitle = document.getElementById('currentShotTitle');
    if (shotTitle) shotTitle.textContent = '尚未选择镜头';
    const monitor = document.getElementById('mainMonitorImage');
    if (monitor) {
      monitor.removeAttribute('src');
      monitor.removeAttribute('data-gw-degradation');
      monitor.style.display = 'none';
      const oldNotInt = monitor.parentElement?.querySelector?.('[data-production-empty-state]');
      if (oldNotInt) oldNotInt.remove();
    }
    const timelineStatus = document.getElementById('timelinePlaybackStatus');
    if (timelineStatus) {
      timelineStatus.removeAttribute('data-gw-degradation');
      timelineStatus.textContent = '在 S4 完成分镜设计后自动生成场次与镜头';
    }
    const tagEl = document.getElementById('catalogEpisodeTag');
    if (tagEl && isProjectContextReady()) {
      tagEl.textContent = state.currentEpisode?.code ? `${state.currentEpisode.code} · 0 镜` : '0 镜';
    }
    const sceneList = document.getElementById('sceneCatalogList');
    if (sceneList && (!state.currentEpisode?.scenes || !state.currentEpisode.scenes.length)) {
      sceneList.innerHTML = '<div class="p-3 gw-type-body-sm font-mono" style="color: var(--text-muted, rgb(148 163 184));">在 S4 完成分镜设计后自动生成场次与镜头</div>';
    }
    const track = document.getElementById('shotTrackList');
    if (track && !state.timelineClips.length && !state.shotList.length) {
      track.innerHTML = '<div class="col-span-6 p-3 text-center gw-type-body-sm font-mono" style="color: var(--text-muted, rgb(148 163 184));">在 S4 完成分镜设计后自动生成场次与镜头</div>';
    }
    renderViewVisibility();
  }

  function renderProjectBusEpisodes() {
    const busList = getProductionBusList();
    if (!busList) return;
    const list = Array.isArray(state.projectPipelines) ? state.projectPipelines : [];
    if (!list.length) return;
    const rows = list.map((item, idx) => {
      const pid = String(item.pipeline_id || item.id || '').trim();
      const epCode = `EP${String(idx + 1).padStart(2, '0')}`;
      const title = String(item.title || item.episode_title || item.name || `第 ${idx + 1} 集`).trim();
      const isSelected = pid === state.pipelineId;
      return `
        <div class="tree-node-card ${isSelected ? 'active' : ''} px-2.5 py-1.5 flex items-center justify-between gap-2 cursor-pointer" role="button" tabindex="0" data-production-pipeline="${esc(pid)}" aria-pressed="${isSelected ? 'true' : 'false'}" onclick="WorkbenchProduction.openEpisode('${esc(pid)}')">
          <div class="flex items-center gap-1.5 min-w-0">
            <span class="gw-type-body-sm font-mono text-[#dfc384] font-bold px-1 py-0.5 rounded bg-[#dfc384]/15 border border-[#dfc384]/30 shrink-0">${esc(epCode)}</span>
            <span class="gw-type-body-md font-semibold truncate">${esc(title)}</span>
          </div>
        </div>
      `;
    }).join('');
    busList.innerHTML = rows;
  }


    return {
      MONITOR_STAGE_SET,
      PRACTICAL_STAGE_SET,
      buildPracticalStageSyncPayload,
      currentTheme,
      episodesLoadErrorMarkup,
      hasEpisodesLoadError,
      isProjectContextReady,
      postMessageToPracticalIframe,
      renderEmptyProjectState,
      renderEmptyShotsGuidance,
      renderEpisodesLoadErrorState,
      renderL0Overview,
      renderProjectBusEpisodes,
      renderViewVisibility,
      resetPipelineRuntimeState,
      setShotStatusDotActive,
      stageToEmbeddedStep,
      stepToStageCode,
      syncPracticalIframe
    };
  };
})();
