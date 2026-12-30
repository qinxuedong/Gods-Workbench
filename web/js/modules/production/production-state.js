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

  mods.state = function (ctx) {
    const renderOrchestrationBar = (...a) => ctx.renderOrchestrationBar(...a);
    const renderReviewPanel = (...a) => ctx.renderReviewPanel(...a);
    const renderStageEditor = (...a) => ctx.renderStageEditor(...a);
    const renderStageRail = (...a) => ctx.renderStageRail(...a);
    const setTimelinePlaybackStatus = (...a) => ctx.setTimelinePlaybackStatus(...a);
    const stopOrchestrationPolling = (...a) => ctx.stopOrchestrationPolling(...a);
    const stopTimeline = (...a) => ctx.stopTimeline(...a);
    const timelineAudioElement = (...a) => ctx.timelineAudioElement(...a);
    const timelineAudioSource = (...a) => ctx.timelineAudioSource(...a);

  // 历史静态契约标识：demoProjectCatalog 已移除，运行时不保留示例目录或回落数据。

  const state = {
    projectId: '',
    projectName: '项目数据未接入',
    pipelineId: '',
    pipelineVersion: 0,
    pipeline: null,
    episodes: [],
    activeEpisodeId: '',
    activeSceneId: '',
    activeShotId: '',
    timelineManifest: null,
    timelineClips: [],
    timelineAudioClips: [],
    timelineAudioSource: '',
    activeTimelineIndex: -1,
    timelinePlaying: false,
    timelineTimer: null,
    lutAssets: [],
    lutAssetsLoaded: false,
    lutBusy: false,
    lutStatusText: '未应用 LUT',
    lutLegacyWarning: '',
    currentEpisode: null,
    currentShot: {
      id: '',
      name: '镜头数据未接入',
      imageUrl: '',
      focal: 50,
      prompt: '',
      project_id: '',
      entity_id: '',
      episode_id: '',
      scene_id: '',
      canvas_id: '',
      shot_id: '',
      job_id: '',
      asset_id: '',
      version_id: '',
      version: null,
      status: 'not_integrated',
      next_action: 'review_context',
      source: null,
      data_gaps: []
    },
    shotList: [],
    review: {
      sessionId: '',
      reviewId: '',
      assetId: '',
      versionId: '',
      version: null,
      expectedVersion: null,
      status: 'not_integrated',
      nextAction: 'review_context',
      comments: [],
      approvals: [],
      delivery: null,
      dataStatus: 'degraded',
      dataGaps: []
    },
    reviewError: '',
    backboneStages: [],
    activeStageCode: 'S1',
    activeViewMode: 'L0',
    projectPipelines: [],
    episodesError: '',
    routingRequestSeq: 0,
    routingAbortController: null,
    creatingEpisode: false,
    newEpisodeModalSnapshot: '',
    newEpisodeDismissUnreg: null,
    newEpisodeReturnFocus: null,
    iframeBoundKey: '',
    themeObserver: null,
    s4ShotsCollapsed: false,
    s5PollGeneration: 0,
    s5PollTimers: new Map(),
    timelineManifestReqSeq: 0,
    animaticReqSeq: 0,
    animaticInFlight: false,
    animaticLastMeta: null,
    animaticError: '',
    providersReqSeq: 0,
    videoModelOptions: [],
    videoModelsLoaded: false,
    shotGenInFlight: {},
    i2vInFlight: {},
    s5VideoTasks: [],
    s5TaskStatusText: '等待任务提交',
    exportReqSeq: 0,
    exportInFlight: {},
    s6LastExport: null,
    s6ExportError: '',
    idempotencyNonce: 0,
    messageListenerBound: false,
    stageDirty: false,
    stageDrafts: {},
    stageSavingMap: {},
    stageSaving: false,
    stageRequestSeq: 0,
    stageAbortController: null,
    orchestration: { status: 'idle' },
    orchLastError: '',
    orchBusy: false,
    orchPollTimer: null,
    conflictState: null,
    conflictReturnFocus: null,
    conflictDismissUnreg: null,
    lifecycleGen: 0,
    disposed: false,
    messageHandler: null,
    stageEditorNode: null,
    stageEditorInputHandler: null
  };

  const esc = str => String(str ?? '').replace(/[&<>"']/g, c => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));

  function isProductionRoutePathname() {
    if (typeof window === 'undefined' || !window.location) return false;
    let pathname = typeof window.location.pathname === 'string' ? window.location.pathname : '';
    if (!pathname && typeof window.location.href === 'string' && window.location.href) {
      try {
        pathname = new URL(window.location.href, window.location.origin || 'http://localhost').pathname;
      } catch (_) {
        pathname = '';
      }
    }
    if (!pathname) return false;
    const normalized = pathname.replace(/\/+$/, '');
    return normalized === 'production.html' || normalized.endsWith('/production.html');
  }

  function isProductionPageMounted() {
    if (state.disposed || typeof document === 'undefined') return false;
    if (!isProductionRoutePathname()) return false;
    return Boolean(
      document.getElementById('productionWorkspace')
      || document.getElementById('productionBusList')
      || document.getElementById('productionStageRail')
      || document.getElementById('sceneCatalogList')
    );
  }

  function isGenerationAlive(gen) {
    return gen === state.lifecycleGen && isProductionPageMounted();
  }

  function getProductionBusList() {
    if (!isProductionPageMounted()) return null;
    return document.getElementById('productionBusList') || null;
  }

  function notIntegratedMarkup(message) {
    return `<div class="bay-inset p-4 text-center text-slate-500 font-mono gw-type-body-sm rounded-xl" data-gw-degradation="not_integrated"><i data-lucide="unlink" class="w-6 h-6 mx-auto mb-1.5 text-slate-600"></i><div>${esc(message)}</div></div>`;
  }

  async function requestJson(url, options = {}) {
    const fetchImpl = (typeof window !== 'undefined' && window.fetch)
      ? window.fetch.bind(window)
      : (typeof fetch !== 'undefined' ? fetch : null);
    if (!fetchImpl) throw new Error('fetch unavailable');
    const requestOptions = { credentials: 'same-origin', ...options };
    requestOptions.headers = { Accept: 'application/json', ...(options.headers || {}) };
    if (requestOptions.body && !requestOptions.headers['Content-Type']) {
      requestOptions.headers['Content-Type'] = 'application/json';
    }
    const response = await fetchImpl(url, requestOptions);
    let payload = null;
    try { payload = await response.json(); } catch (_) { payload = null; }
    if (!response.ok) {
      const detailMsg = typeof payload?.detail === 'string'
        ? payload.detail
        : (payload?.detail?.message || payload?.message || '');
      const error = new Error(detailMsg || `request failed: ${response.status}`);
      error.status = response.status;
      error.code = payload?.detail?.code || '';
      error.payload = payload;
      throw error;
    }
    return payload || {};
  }

  function resetReviewState(status = 'not_integrated', nextAction = 'review_context', dataGaps = []) {
    state.review = {
      sessionId: '',
      reviewId: '',
      assetId: state.currentShot.asset_id || '',
      versionId: state.currentShot.version_id || '',
      version: state.currentShot.version ?? null,
      expectedVersion: null,
      status,
      nextAction,
      comments: [],
      approvals: [],
      delivery: null,
      dataStatus: dataGaps.length ? 'degraded' : 'ok',
      dataGaps: [...dataGaps]
    };
    state.reviewError = '';
  }

  function reviewStatusForSession(session = {}) {
    const explicit = String(session.review_status || '').trim();
    if (explicit) return explicit;
    const status = String(session.status || '').trim();
    if (status === 'approved') return 'approved';
    if (status === 'rejected') return 'changes_requested';
    if (status === 'superseded') return 'superseded';
    return status === 'delivered' || status === 'open' ? 'pending_review' : 'not_integrated';
  }

  function nextActionForReview(status, fallback = '') {
    if (fallback) return fallback;
    return {
      pending_review: 'review',
      approved: 'deliver',
      changes_requested: 'regenerate_version',
      superseded: 'review_new_version',
      failed: 'retry_generation',
      waiting: 'configure_executor',
      unknown: 'reconcile_provider',
      queued: 'poll_job',
      running: 'poll_job',
      completed: 'review_source'
    }[status] || 'review_context';
  }

  function blockProductionAction(code, message, nextAction = 'review_context') {
    const shot = state.currentShot || {};
    state.currentShot = {
      ...shot,
      project_id: shot.project_id || state.projectId || '',
      status: 'waiting',
      next_action: nextAction,
      data_gaps: [code]
    };
    resetReviewState('waiting', nextAction, [code]);
    renderReviewPanel();
    window.GWTopbarStatus?.announce?.(`制片动作已阻塞：${code}。${message}`, { phase: 'done', tone: 'danger', durationMs: 5200 });
    return null;
  }

  function renderNotIntegratedState() {
    stopOrchestrationPolling();
    state.pipelineId = '';
    state.pipelineVersion = 0;
    state.pipeline = null;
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
    stopTimeline();
    state.timelineManifest = null;
    state.timelineClips = [];
    state.timelineAudioClips = [];
    state.timelineAudioSource = '';
    state.activeTimelineIndex = -1;
    const audio = timelineAudioElement();
    if (audio) {
      audio.pause?.();
      audio.removeAttribute?.('src');
      audio.src = '';
      try { audio.currentTime = 0; } catch (_) { /* 浏览器尚未加载媒体时忽略复位 */ }
    }
    state.currentShot = {
      id: '', name: '镜头数据未接入', imageUrl: '', focal: 50, prompt: '',
      project_id: state.projectId || '', status: 'not_integrated', next_action: 'review_context', data_gaps: []
    };
    state.shotList = [];
    resetReviewState('not_integrated', 'review_context');

    const title = document.getElementById('currentProjectDisplayTitle');
    if (title) title.textContent = '项目数据未接入 · 剧集制片';

    const contextBus = getProductionBusList();
    if (contextBus) contextBus.innerHTML = notIntegratedMarkup('项目制片数据未接入');

    const episodePills = document.getElementById('catalogEpisodePills');
    if (episodePills) episodePills.innerHTML = notIntegratedMarkup('剧集数据未接入');

    const episodeTag = document.getElementById('catalogEpisodeTag');
    if (episodeTag) episodeTag.textContent = '未接入';

    const sceneList = document.getElementById('sceneCatalogList');
    if (sceneList) sceneList.innerHTML = notIntegratedMarkup('场次与镜头数据未接入');

    const shotTitle = document.getElementById('currentShotTitle');
    if (shotTitle) shotTitle.textContent = state.currentShot.name;

    const prompt = document.getElementById('shotPromptInput');
    if (prompt) prompt.value = '';

    const monitor = document.getElementById('mainMonitorImage');
    if (monitor) {
      monitor.removeAttribute('src');
      monitor.alt = '镜头预览未接入';
      monitor.style.display = 'none';
      monitor.setAttribute('data-gw-degradation', 'not_integrated');
      const monitorFrame = monitor.parentElement;
      if (monitorFrame && !monitorFrame.querySelector('[data-production-empty-state]')) {
        monitorFrame.insertAdjacentHTML('beforeend', `<div data-production-empty-state>${notIntegratedMarkup('镜头预览未接入')}</div>`);
      }
    }

    const addSceneButton = document.querySelector('button[aria-label="新建场次"]');
    if (addSceneButton) {
      addSceneButton.disabled = true;
      addSceneButton.setAttribute('aria-disabled', 'true');
    }

    const trackLabel = document.querySelector('#shotTrackList')?.previousElementSibling?.querySelector('span');
    if (trackLabel) trackLabel.textContent = '镜头轨道未接入';
    setTimelinePlaybackStatus('时间线未接入', 'not_integrated');

    const reviewPanel = document.getElementById('productionReviewPanel');
    if (reviewPanel) {
      reviewPanel.setAttribute('data-gw-degradation', 'not_integrated');
      reviewPanel.innerHTML = notIntegratedMarkup('镜头审阅数据未接入');
    }
    renderStageRail();
    renderStageEditor();
    renderOrchestrationBar();
  }

  const PROJECT_CONTEXT_PAGES = new Set([
    'workshop.html', 'production.html', 'storyboard.html', 'canvas.html',
    'agents.html', 'workflow.html', 'collab.html'
  ]);

  // 地址栏只校正、不注入：已有 project_id 时保持与页面实际项目一致；
  // 无参数表示「未指定」，由 localStorage 兜底，不主动制造参数。
  function syncAddressBarProject(projectId) {
    try {
      const url = new URL(window.location.href);
      if (!url.searchParams.has('project_id')) return;
      const current = url.searchParams.get('project_id') || '';
      if (current === projectId) return;
      if (projectId) url.searchParams.set('project_id', projectId);
      else url.searchParams.delete('project_id');
      window.history.replaceState({}, '', url);
    } catch (_) {}
  }

  // 只有一个项目真的不在目录列表里，才判定「该项目不存在」并回退；
  // 列表接口本身失败说明后端可疑，此时不猜，保持原状态，避免把有效项目误降级。
  async function resolveFallbackProjectId(badId) {
    try {
      const payload = await requestJson('/api/asset-registry/projects?archived=false');
      const list = Array.isArray(payload?.projects) ? payload.projects : [];
      const projects = list.filter(item => item && item.project_id && !item.archived_at && !item.deleted_at);
      if (!projects.length) return null;
      if (projects.some(item => String(item.project_id) === String(badId))) return null;
      let remembered = '';
      try { remembered = String(localStorage.getItem('workspace_project_id') || ''); } catch (_) {}
      const picked = projects.find(item => String(item.project_id) === remembered) || projects[0];
      return picked ? String(picked.project_id) : null;
    } catch (_) {
      return null;
    }
  }

  // 更新页面导航栏上的链接动态设置 ?project_id；没有上下文时不伪造参数。
  function updateNavLinks(projectId) {
    // 每次上下文确定或切换都顺带校正地址栏，避免参数成为过期快照。
    syncAddressBarProject(projectId);
    const origin = (typeof window !== 'undefined' && window.location && window.location.origin && window.location.origin !== 'null')
      ? window.location.origin
      : 'http://localhost';
    document.querySelectorAll('#navPillsGroup a').forEach(a => {
      const href = a.getAttribute('href');
      if (href && !href.startsWith('http') && !href.startsWith('#')) {
        const url = new URL(href, origin);
        const page = url.pathname.split('/').pop();
        if (projectId && PROJECT_CONTEXT_PAGES.has(page)) {
          url.searchParams.set('project_id', projectId);
        } else {
          url.searchParams.delete('project_id');
        }
        a.setAttribute('href', page + url.search);
      }
    });
  }

  function normalizeShot(raw, sceneId = '', episodeId = '') {
    if (!raw || typeof raw !== 'object') return null;
    const id = String(raw.shot_id || raw.id || '').trim();
    if (!id) return null;
    const source = raw.source && typeof raw.source === 'object' ? { ...raw.source } : null;
    const assetId = String(raw.asset_id || '').trim();
    const imageUrl = String(raw.imageUrl || raw.image_url || raw.img || raw.media_url || source?.source_url || '').trim();
    const status = String(raw.status || raw.review_status || 'unknown').trim().toLowerCase();
    const version = raw.version ?? raw.asset_version ?? null;
    return {
      ...raw,
      id,
      shot_id: id,
      code: String(raw.code || id).trim(),
      name: String(raw.name || raw.title || id).trim(),
      type: String(raw.type || raw.shot_type || raw.media_type || '镜头').trim(),
      desc: String(raw.desc || raw.description || raw.prompt || '').trim(),
      prompt: String(raw.prompt || '').trim(),
      imageUrl,
      img: imageUrl,
      focal: Number(raw.focal) || 50,
      episode_id: String(raw.episode_id || episodeId || '').trim(),
      scene_id: String(raw.scene_id || sceneId || '').trim(),
      project_id: String(raw.project_id || state.projectId || '').trim(),
      asset_id: assetId,
      version_id: String(raw.version_id || '').trim(),
      version,
      status,
      next_action: String(raw.next_action || nextActionForReview(status)).trim(),
      source,
      data_gaps: Array.isArray(raw.data_gaps) ? raw.data_gaps.map(item => String(item)) : []
    };
  }

  function normalizeScene(raw, episodeId = '') {
    if (!raw || typeof raw !== 'object') return null;
    const id = String(raw.scene_id || raw.id || raw.code || '').trim();
    if (!id) return null;
    const shots = Array.isArray(raw.shots)
      ? raw.shots.map(item => normalizeShot(item, id, episodeId)).filter(Boolean)
      : [];
    return {
      ...raw,
      id,
      code: String(raw.code || id).trim(),
      name: String(raw.name || raw.title || id).trim(),
      status: String(raw.status || '未接入').trim(),
      statusColor: String(raw.statusColor || 'slate').trim(),
      shotsCount: raw.shotsCount ?? shots.length,
      shots,
      expanded: raw.expanded !== false
    };
  }

  function normalizeEpisode(raw) {
    if (!raw || typeof raw !== 'object') return null;
    const id = String(raw.episode_id || raw.id || raw.code || '').trim();
    if (!id) return null;
    const scenes = Array.isArray(raw.scenes)
      ? raw.scenes.map(item => normalizeScene(item, id)).filter(Boolean)
      : [];
    return {
      ...raw,
      id,
      code: String(raw.code || id).trim(),
      name: String(raw.name || raw.title || id).trim(),
      totalShots: raw.totalShots ?? scenes.reduce((count, scene) => count + scene.shots.length, 0),
      scenes,
      episodes: Array.isArray(raw.episodes) ? raw.episodes : undefined
    };
  }

  function contextFromPipeline(pipeline) {
    const context = pipeline?.production_context && typeof pipeline.production_context === 'object'
      ? pipeline.production_context : {};
    const episodeMap = new Map();
    const rawEpisodes = Array.isArray(context.episodes)
      ? context.episodes
      : (Array.isArray(context.episode_list) ? context.episode_list : []);
    rawEpisodes.map(normalizeEpisode).filter(Boolean).forEach(episode => episodeMap.set(episode.id, episode));

    const rawShots = Array.isArray(pipeline?.shots)
      ? pipeline.shots
      : (Array.isArray(context.shots) ? context.shots : []);
    rawShots.forEach(rawShot => {
      const episodeId = String(rawShot?.episode_id || 'EP01').trim();
      const sceneId = String(rawShot?.scene_id || 'SC01').trim();
      const episode = episodeMap.get(episodeId) || normalizeEpisode({ id: episodeId, code: episodeId, name: episodeId, scenes: [] });
      if (!episode) return;
      let scene = episode.scenes.find(item => item.id === sceneId);
      if (!scene) {
        scene = normalizeScene({ id: sceneId, code: sceneId, name: sceneId, shots: [] }, episodeId);
        episode.scenes.push(scene);
      }
      const normalized = normalizeShot(rawShot, sceneId, episodeId);
      if (normalized) {
        const index = scene.shots.findIndex(item => item.id === normalized.id);
        if (index >= 0) scene.shots[index] = { ...scene.shots[index], ...normalized };
        else scene.shots.push(normalized);
      }
      scene.shotsCount = scene.shots.length;
      episode.totalShots = episode.scenes.reduce((count, item) => count + item.shots.length, 0);
      episodeMap.set(episodeId, episode);
    });

    const episodes = [...episodeMap.values()];
    const shots = episodes.flatMap(episode => episode.scenes.flatMap(scene => scene.shots));
    return { episodes, shots };
  }


    return {
      PROJECT_CONTEXT_PAGES,
      blockProductionAction,
      contextFromPipeline,
      esc,
      getProductionBusList,
      isGenerationAlive,
      isProductionPageMounted,
      isProductionRoutePathname,
      nextActionForReview,
      normalizeEpisode,
      normalizeScene,
      normalizeShot,
      notIntegratedMarkup,
      renderNotIntegratedState,
      requestJson,
      resetReviewState,
      resolveFallbackProjectId,
      reviewStatusForSession,
      state,
      syncAddressBarProject,
      updateNavLinks
    };
  };
})();
