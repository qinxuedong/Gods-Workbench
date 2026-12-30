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
 * Gods' Workbench - 剧集制片控制器 (production-controller.js)
 * 具备“剧集工作流总线”、“场次镜头目录”与“宽银幕视窗/调参推子台”三级联动，直通真实路由
 */

window.WorkbenchProduction = (function () {
  'use strict';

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

  // QIN-764: 剧集 S1～S6 唯一线性主干、CAS 并发保存、冲突对比浮窗与托管控制
  const FALLBACK_STAGES = [
    { code: 'S1', key: 'planning_outline', label: '策划大纲', shortLabel: 'S1 策划大纲' },
    { code: 'S2', key: 'script_review', label: '剧本审校', shortLabel: 'S2 剧本审校' },
    { code: 'S3', key: 'asset_styling', label: '资产定妆', shortLabel: 'S3 资产定妆' },
    { code: 'S4', key: 'storyboard_design', label: '分镜设计', shortLabel: 'S4 分镜设计' },
    { code: 'S5', key: 'preview_i2v', label: '样片与 I2V', shortLabel: 'S5 样片与 I2V' },
    { code: 'S6', key: 'timeline_master', label: '时间线与母带', shortLabel: 'S6 时间线与母带' }
  ];

  function backboneHelper() {
    if (typeof window !== 'undefined' && window.GWEpisodeBackbone) {
      return window.GWEpisodeBackbone;
    }
    const normalizeStageCode = raw => {
      const text = String(raw || '').trim().toUpperCase();
      if (/^S[1-6]$/.test(text)) return text;
      const byKey = FALLBACK_STAGES.find(s => s.key === String(raw || '').trim().toLowerCase());
      return byKey ? byKey.code : 'S1';
    };
    const statusLabel = status => ({
      not_started: '未开始',
      pending: '未开始',
      draft: '草稿中',
      running: '托管运行中',
      waiting_gate: '待门禁审阅',
      waiting_review: '待门禁审阅',
      paused: '已暂停',
      completed: '已完成',
      cancelled: '已终止',
      failed: '执行失败'
    }[String(status || 'not_started').toLowerCase()] || String(status || '未开始'));
    return {
      STAGES: FALLBACK_STAGES,
      normalizeStageCode,
      normalizeStatus: raw => String(raw || 'not_started').trim().toLowerCase() || 'not_started',
      statusLabel,
      extractBackboneStages(pipeline) {
        const list = Array.isArray(pipeline?.backbone_stages) ? pipeline.backbone_stages : [];
        const byCode = new Map(list.map(item => [normalizeStageCode(item?.stage_code || item?.stage_key), item]));
        return FALLBACK_STAGES.map(meta => {
          const found = byCode.get(meta.code) || {};
          return {
            stage_code: meta.code,
            stage_key: found.stage_key || meta.key,
            label: found.label || meta.label,
            shortLabel: meta.shortLabel,
            status: String(found.status || 'not_started').toLowerCase(),
            version: Number(found.version) || 1,
            current_content: found.current_content && typeof found.current_content === 'object' ? { ...found.current_content } : {},
            pending_drafts: Array.isArray(found.pending_drafts) ? [...found.pending_drafts] : [],
            exports: Array.isArray(found.exports) ? [...found.exports] : [],
            stale: Boolean(found.stale),
            stale_reason: String(found.stale_reason || ''),
            stale_source_stage: String(found.stale_source_stage || ''),
            stale_source_version: found.stale_source_version ?? null,
            updated_at: String(found.updated_at || '')
          };
        });
      },
      extractStageText(stage) {
        const content = stage?.current_content;
        if (typeof content === 'string') return content;
        if (!content || typeof content !== 'object') return '';
        if (typeof content.text === 'string') return content.text;
        if (typeof content.body === 'string') return content.body;
        if (typeof content.summary === 'string') return content.summary;
        const keys = Object.keys(content);
        return keys.length ? JSON.stringify(content, null, 2) : '';
      },
      extractS3Assets(stage) {
        const content = stage?.current_content;
        if (!content || typeof content !== 'object') return [];
        const candidates = Array.isArray(content.assets)
          ? content.assets
          : (Array.isArray(content.characters) ? content.characters : []);
        return candidates.filter(item => item && typeof item === 'object').map((item, idx) => ({
          id: String(item.asset_id || item.id || `s3-asset-${idx + 1}`),
          name: String(item.name || item.title || item.role || `资产 #${idx + 1}`),
          kind: String(item.kind || item.category || item.type || '定妆资产'),
          status: String(item.status || 'ready'),
          version: item.version ?? 1,
          canvas_id: String(item.canvas_id || '').trim(),
          entity_id: String(item.entity_id || '').trim()
        }));
      }
    };
  }

  function ensureBackboneStages() {
    if (!Array.isArray(state.backboneStages) || state.backboneStages.length !== 6) {
      state.backboneStages = backboneHelper().extractBackboneStages(state.pipeline || {});
    }
    return state.backboneStages;
  }

  function getActiveBackboneStage() {
    const stages = ensureBackboneStages();
    const code = backboneHelper().normalizeStageCode(state.activeStageCode);
    return stages.find(s => s.stage_code === code) || stages[0];
  }

  function stageDraftKey(stageCode = state.activeStageCode, pipelineId = state.pipelineId) {
    const code = backboneHelper().normalizeStageCode(stageCode);
    return `${pipelineId || '__none__'}:${code}`;
  }

  function getStageDraft(stageCode = state.activeStageCode, pipelineId = state.pipelineId) {
    return state.stageDrafts[stageDraftKey(stageCode, pipelineId)] || null;
  }

  function isStageDirty(stageCode = state.activeStageCode, pipelineId = state.pipelineId) {
    return Boolean(getStageDraft(stageCode, pipelineId)?.dirty);
  }

  function isStageSaving(stageCode = state.activeStageCode, pipelineId = state.pipelineId) {
    return Boolean(state.stageSavingMap[stageDraftKey(stageCode, pipelineId)]);
  }

  function syncActiveStageFlags() {
    state.stageDirty = isStageDirty(state.activeStageCode, state.pipelineId);
    state.stageSaving = isStageSaving(state.activeStageCode, state.pipelineId);
  }

  function setStageDraft(stageCode, { text, summary, dirty = true } = {}, pipelineId = state.pipelineId) {
    const code = backboneHelper().normalizeStageCode(stageCode);
    const key = stageDraftKey(code, pipelineId);
    const prev = state.stageDrafts[key] || { text: '', summary: '', dirty: false, revision: 0 };
    const next = {
      text: text !== undefined ? String(text) : prev.text,
      summary: summary !== undefined ? String(summary) : prev.summary,
      dirty: Boolean(dirty),
      revision: prev.revision + 1
    };
    state.stageDrafts[key] = next;
    if (pipelineId === state.pipelineId && code === state.activeStageCode) {
      state.stageDirty = next.dirty;
    }
    return next;
  }

  function clearStageDraft(stageCode = state.activeStageCode, pipelineId = state.pipelineId) {
    const code = backboneHelper().normalizeStageCode(stageCode);
    const key = stageDraftKey(code, pipelineId);
    const prev = state.stageDrafts[key];
    state.stageDrafts[key] = { text: '', summary: '', dirty: false, revision: (prev?.revision || 0) + 1 };
    if (pipelineId === state.pipelineId && code === state.activeStageCode) {
      state.stageDirty = false;
    }
  }

  function syncStageUrlParam(stageCode) {
    try {
      if (typeof window === 'undefined' || !window.location || !window.history?.replaceState) return;
      const url = new URL(window.location.href);
      url.searchParams.set('stage', stageCode);
      window.history.replaceState({}, '', url.toString());
    } catch (_) { /* 单元测试或受限环境跳过地址栏同步 */ }
  }

  function isOrchestrationActiveStatus(status) {
    const s = String(status || '').trim().toLowerCase();
    return s === 'running' || s === 'queued';
  }

  function isOrchestrationWaitingGate(status) {
    const s = String(status || '').trim().toLowerCase();
    return s === 'waiting_gate' || s === 'waiting_review';
  }

  function formatOrchestrationError(err) {
    if (!err) return '';
    if (typeof err === 'string') return err.trim();
    if (typeof err === 'object') {
      const detailObj = (err.detail && typeof err.detail === 'object')
        ? err.detail
        : (err.payload?.detail && typeof err.payload.detail === 'object' ? err.payload.detail : null);
      const detailStr = typeof err.detail === 'string'
        ? err.detail
        : (typeof err.payload?.detail === 'string' ? err.payload.detail : '');
      const msg = String(detailObj?.message || err.message || detailStr || err.reason || '').trim();
      const code = String(detailObj?.code || err.code || '').trim();
      const stage = String(detailObj?.stage_code || err.stage_code || err.stage || '').trim();
      if (msg && code && !msg.includes(code)) return `${msg} (${code})`;
      if (msg) return msg;
      if (code) return stage ? `${stage}: ${code}` : code;
      try { return JSON.stringify(err); } catch (_) { return '托管执行异常'; }
    }
    return String(err);
  }

  function stopOrchestrationPolling() {
    if (state.orchPollTimer) {
      clearTimeout(state.orchPollTimer);
      state.orchPollTimer = null;
    }
  }

  function startOrchestrationPolling(intervalMs = 1500) {
    stopOrchestrationPolling();
    if (!isProductionPageMounted() || !state.pipelineId) return;
    if (!isOrchestrationActiveStatus(state.orchestration?.status)) return;
    const targetPipelineId = state.pipelineId;
    const gen = state.lifecycleGen;
    state.orchPollTimer = setTimeout(async () => {
      state.orchPollTimer = null;
      if (!isGenerationAlive(gen) || !state.pipelineId || state.pipelineId !== targetPipelineId) return;
      await pollOrchestrationStatus();
      if (isGenerationAlive(gen) && state.pipelineId === targetPipelineId && isOrchestrationActiveStatus(state.orchestration?.status)) {
        startOrchestrationPolling(intervalMs);
      }
    }, intervalMs);
  }

  // QIN-784: L0 分集总览 + S1～S6 独占视图状态机、内嵌实战流双向同步与新建分集闭环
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

  function isValidConflictReturnFocus(el) {
    if (!el || typeof el.focus !== 'function') return false;
    const tag = String(el.tagName || '').toUpperCase();
    if (tag === 'BODY' || tag === 'HTML') return false;
    if (el.isConnected === false || el.hidden || el.disabled) return false;
    const modal = document.getElementById('stageConflictModal');
    if (modal && typeof modal.contains === 'function' && modal.contains(el)) return false;
    return true;
  }

  function captureConflictTrigger(fallbackEl = null) {
    const active = typeof document !== 'undefined' ? document.activeElement : null;
    if (isValidConflictReturnFocus(active)) return active;
    if (fallbackEl && typeof fallbackEl.focus === 'function') {
      const tag = String(fallbackEl.tagName || '').toUpperCase();
      if (tag !== 'BODY' && tag !== 'HTML') return fallbackEl;
    }
    return document.getElementById('stageSaveBtn') || document.getElementById('stageContentEditor') || null;
  }

  function resolveConflictReturnFocus(preferred) {
    if (isValidConflictReturnFocus(preferred)) return preferred;
    const saveBtn = document.getElementById('stageSaveBtn');
    if (isValidConflictReturnFocus(saveBtn)) return saveBtn;
    const editor = document.getElementById('stageContentEditor');
    if (isValidConflictReturnFocus(editor)) return editor;
    return null;
  }

  function closeConflictModal() {
    const modal = document.getElementById('stageConflictModal');
    if (modal) {
      modal.hidden = true;
      if (modal.style) modal.style.display = 'none';
    }
    if (typeof state.conflictDismissUnreg === 'function') {
      try { state.conflictDismissUnreg(); } catch (_) {}
      state.conflictDismissUnreg = null;
    }
    const focusTarget = resolveConflictReturnFocus(state.conflictReturnFocus);
    state.conflictReturnFocus = null;
    if (focusTarget) {
      try { focusTarget.focus({ preventScroll: true }); } catch (_) {
        try { focusTarget.focus(); } catch (__) {}
      }
      if (
        typeof document !== 'undefined' &&
        document.activeElement !== focusTarget &&
        typeof requestAnimationFrame === 'function'
      ) {
        requestAnimationFrame(() => {
          if (isValidConflictReturnFocus(focusTarget)) {
            try { focusTarget.focus({ preventScroll: true }); } catch (_) {
              try { focusTarget.focus(); } catch (__) {}
            }
          }
        });
      }
    }
  }

  function openConflictModal({ stageCode, localDraft, serverVersion, serverContent, serverStage, returnFocus }) {
    state.conflictState = {
      stageCode,
      localDraft: String(localDraft ?? ''),
      serverVersion: Number(serverVersion) || 1,
      serverContent: String(serverContent ?? ''),
      serverStage: serverStage || null
    };
    const triggerEl = (
      returnFocus &&
      typeof returnFocus.focus === 'function' &&
      String(returnFocus.tagName || '').toUpperCase() !== 'BODY' &&
      String(returnFocus.tagName || '').toUpperCase() !== 'HTML'
    )
      ? returnFocus
      : captureConflictTrigger();
    state.conflictReturnFocus = triggerEl;

    const modal = document.getElementById('stageConflictModal');
    const localEl = document.getElementById('conflictLocalDraft');
    const verEl = document.getElementById('conflictServerVersion');
    const serverEl = document.getElementById('conflictServerContent');
    if (localEl) localEl.textContent = state.conflictState.localDraft;
    if (verEl) verEl.textContent = `v${state.conflictState.serverVersion}`;
    if (serverEl) serverEl.textContent = state.conflictState.serverContent;

    if (typeof state.conflictDismissUnreg === 'function') {
      try { state.conflictDismissUnreg(); } catch (_) {}
      state.conflictDismissUnreg = null;
    }
    const fd = typeof window !== 'undefined' && window.FloatingDismissal?.register ? window.FloatingDismissal : null;
    if (fd && modal) {
      const unreg = fd.register(modal, {
        surface: 'stage-conflict',
        kind: 'modal',
        content: '#stageConflictDialog',
        trigger: triggerEl || '#stageSaveBtn',
        dismiss: 'outside',
        escape: 'close-only',
        isOpen: () => Boolean(modal && !modal.hidden),
        close: () => {
          if (modal && !modal.hidden) closeConflictModal();
        }
      });
      state.conflictDismissUnreg = typeof unreg === 'function' ? unreg : null;
    } else {
      const onKeyDown = ev => {
        if (ev.key === 'Escape') {
          ev.preventDefault?.();
          closeConflictModal();
        }
      };
      const onBackdropClick = ev => {
        if (ev.target === modal) closeConflictModal();
      };
      document.addEventListener?.('keydown', onKeyDown);
      modal?.addEventListener?.('click', onBackdropClick);
      state.conflictDismissUnreg = () => {
        document.removeEventListener?.('keydown', onKeyDown);
        modal?.removeEventListener?.('click', onBackdropClick);
      };
    }

    if (modal) {
      modal.hidden = false;
      if (modal.style) modal.style.display = 'flex';
    }

    const closeBtn = document.getElementById('conflictKeepDraftBtn') || document.getElementById('stageConflictCloseBtn');
    if (closeBtn && typeof closeBtn.focus === 'function') {
      try { closeBtn.focus(); } catch (_) {}
    }
  }

  async function handleStageVersionConflict(stageCode, localDraft, error, options = {}) {
    const helper = backboneHelper();
    const targetPipelineId = options.pipelineId || state.pipelineId;
    setStageDraft(stageCode, { text: localDraft, dirty: true }, targetPipelineId);
    let serverStage = error?.payload?.detail?.current_stage || error?.payload?.stage || null;
    let serverVersion = Number(error?.payload?.detail?.current_version || error?.payload?.detail?.actual_version || serverStage?.version || 0);
    if ((!serverStage || !serverVersion) && targetPipelineId) {
      try {
        const latest = await requestJson(`/api/episode-pipelines/${encodeURIComponent(targetPipelineId)}`);
        const latestPipeline = latest?.pipeline || latest;
        if (latestPipeline) {
          const latestStages = helper.extractBackboneStages(latestPipeline);
          serverStage = latestStages.find(s => s.stage_code === stageCode) || serverStage;
          serverVersion = Number(serverStage?.version || serverVersion || 1);
        }
      } catch (_) {}
    }
    const isStillCurrent =
      state.pipelineId === targetPipelineId &&
      state.activeStageCode === stageCode &&
      (options.reqSeq === undefined || options.reqSeq === state.stageRequestSeq);
    if (!isStillCurrent) {
      renderStageRail();
      return;
    }
    const serverContent = serverStage ? helper.extractStageText(serverStage) : '';
    const statusEl = document.getElementById('stageSaveStatus');
    if (statusEl) {
      statusEl.textContent = `版本冲突 (409)：服务端已更新至 v${serverVersion || '?'}，本地草稿已保留`;
    }
    // 保留本地输入不丢失
    renderStageEditor({ preserveLocalDraft: true });
    openConflictModal({
      stageCode,
      localDraft,
      serverVersion: serverVersion || (Number(getActiveBackboneStage()?.version || 1) + 1),
      serverContent,
      serverStage,
      returnFocus: options.returnFocus
    });
  }

  async function resolveConflict(action) {
    const conflict = state.conflictState;
    if (!conflict) {
      closeConflictModal();
      return null;
    }
    const { stageCode, localDraft, serverVersion, serverStage } = conflict;
    const stages = ensureBackboneStages();
    const idx = stages.findIndex(s => s.stage_code === stageCode);

    if (action === 'accept_server') {
      if (idx >= 0 && serverStage) {
        stages[idx] = { ...stages[idx], ...serverStage, stage_code: stageCode, version: serverVersion };
      } else if (idx >= 0) {
        stages[idx] = { ...stages[idx], version: serverVersion, current_content: { text: conflict.serverContent } };
      }
      clearStageDraft(stageCode);
      state.conflictState = null;
      closeConflictModal();
      renderStageRail();
      renderStageEditor({ preserveLocalDraft: false });
      return stages[idx] || null;
    }

    if (idx >= 0) {
      stages[idx] = { ...stages[idx], version: serverVersion };
    }
    state.conflictState = null;
    closeConflictModal();
    renderStageRail();

    if (action === 'force_resave') {
      return await saveCurrentStage({ text: localDraft, expectedVersion: serverVersion });
    }

    // keep_draft: 刷新本地版本号并保留编辑器草稿，待用户继续编辑或再次点击保存
    setStageDraft(stageCode, { text: localDraft, dirty: true });
    renderStageEditor({ preserveLocalDraft: true });
    const statusEl = document.getElementById('stageSaveStatus');
    if (statusEl) statusEl.textContent = `已同步至最新版本 v${serverVersion}，本地草稿已保留`;
    return stages[idx] || null;
  }

  async function saveCurrentStage(options = {}) {
    if (!state.pipelineId || state.episodesError) return null;
    const stage = getActiveBackboneStage();
    if (!stage) return null;
    const pipelineId = state.pipelineId;
    const stageCode = stage.stage_code;
    const writeKey = stageDraftKey(stageCode, pipelineId);
    if (state.stageSavingMap[writeKey]) return null;
    const reqSeq = state.stageRequestSeq;

    const editor = document.getElementById('stageContentEditor');
    const summaryInput = document.getElementById('stageEditSummary');
    const returnFocus = options.returnFocus || captureConflictTrigger(document.getElementById('stageSaveBtn') || editor);
    const text = options.text !== undefined ? String(options.text) : String(editor?.value ?? '');
    const summary = options.summary !== undefined ? String(options.summary) : String(summaryInput?.value ?? '').trim();
    const expectedVersion = Number.isFinite(Number(options.expectedVersion))
      ? Number(options.expectedVersion)
      : (Number(stage.version) || 1);
    const sentRevision = getStageDraft(stageCode, pipelineId)?.revision || 0;

    state.stageSavingMap[writeKey] = true;
    syncActiveStageFlags();
    const statusEl = document.getElementById('stageSaveStatus');
    if (statusEl) statusEl.textContent = `正在保存 ${stageCode} (v${expectedVersion})…`;
    renderStageEditor({ preserveLocalDraft: true });

    try {
      const payload = await requestJson(
        `/api/episode-pipelines/${encodeURIComponent(pipelineId)}/stages/${encodeURIComponent(stageCode)}`,
        {
          method: 'PUT',
          body: JSON.stringify({
            content: { ...(stage.current_content || {}), text },
            expected_version: expectedVersion,
            summary: summary || `手动更新 ${stageCode}`
          })
        }
      );
      const latestRevision = getStageDraft(stageCode, pipelineId)?.revision || 0;
      if (latestRevision === sentRevision) {
        clearStageDraft(stageCode, pipelineId);
      }
      const isStillCurrent =
        state.pipelineId === pipelineId &&
        state.activeStageCode === stageCode &&
        state.stageRequestSeq === reqSeq;
      if (isStillCurrent && summaryInput) summaryInput.value = '';
      if (state.pipelineId === pipelineId) state.orchLastError = '';
      applyUpdatedStage(
        payload?.stage || { ...stage, version: expectedVersion + 1, current_content: { ...(stage.current_content || {}), text } },
        payload?.pipeline || null,
        { targetStageCode: stageCode, reqSeq, pipelineId, preserveLocalDraft: isStageDirty(stageCode, pipelineId) }
      );
      if (isStillCurrent && statusEl) {
        const updated = getActiveBackboneStage();
        statusEl.textContent = `已保存 ${stageCode} · v${updated?.version || expectedVersion + 1}`;
      }
      return payload?.stage || ensureBackboneStages().find(s => s.stage_code === stageCode) || null;
    } catch (error) {
      const isStillCurrent =
        state.pipelineId === pipelineId &&
        state.activeStageCode === stageCode &&
        state.stageRequestSeq === reqSeq;
      if (error?.status === 409 || error?.code === 'VERSION_CONFLICT') {
        await handleStageVersionConflict(stageCode, text, error, { reqSeq, pipelineId, returnFocus });
        return null;
      }
      if (isStillCurrent && statusEl) statusEl.textContent = `保存失败：${error?.code || error?.message || 'REQUEST_FAILED'}`;
      return null;
    } finally {
      delete state.stageSavingMap[writeKey];
      syncActiveStageFlags();
      if (state.pipelineId === pipelineId && state.activeStageCode === stageCode && state.stageRequestSeq === reqSeq) {
        renderStageEditor({ preserveLocalDraft: isStageDirty(stageCode, pipelineId), preserveSaveStatus: true });
      }
    }
  }

  async function adoptStageDraft(draftId) {
    if (!state.pipelineId || !draftId) return null;
    const stage = getActiveBackboneStage();
    if (!stage) return null;
    const pipelineId = state.pipelineId;
    const stageCode = stage.stage_code;
    const writeKey = stageDraftKey(stageCode, pipelineId);
    if (state.stageSavingMap[writeKey]) return null;
    const reqSeq = state.stageRequestSeq;
    const sentRevision = getStageDraft(stageCode, pipelineId)?.revision || 0;
    const localTextAtSend = String(document.getElementById('stageContentEditor')?.value ?? '');

    state.stageSavingMap[writeKey] = true;
    syncActiveStageFlags();
    renderStageEditor({ preserveLocalDraft: true });
    try {
      const payload = await requestJson(
        `/api/episode-pipelines/${encodeURIComponent(pipelineId)}/stages/${encodeURIComponent(stageCode)}/drafts/${encodeURIComponent(draftId)}/adopt`,
        {
          method: 'POST',
          body: JSON.stringify({ expected_version: Number(stage.version) || 1 })
        }
      );
      const latestRevision = getStageDraft(stageCode, pipelineId)?.revision || 0;
      if (latestRevision === sentRevision) {
        clearStageDraft(stageCode, pipelineId);
      }
      const isStillCurrent =
        state.pipelineId === pipelineId &&
        state.activeStageCode === stageCode &&
        state.stageRequestSeq === reqSeq;
      applyUpdatedStage(payload?.stage, payload?.pipeline || null, {
        targetStageCode: stageCode,
        reqSeq,
        pipelineId,
        preserveLocalDraft: isStageDirty(stageCode, pipelineId)
      });
      const statusEl = document.getElementById('stageSaveStatus');
      if (isStillCurrent && statusEl) {
        statusEl.textContent = `已采纳草稿 ${draftId} · ${stageCode} v${getActiveBackboneStage()?.version || ''}`;
      }
      return payload?.stage || ensureBackboneStages().find(s => s.stage_code === stageCode) || null;
    } catch (error) {
      const isStillCurrent =
        state.pipelineId === pipelineId &&
        state.activeStageCode === stageCode &&
        state.stageRequestSeq === reqSeq;
      if (error?.status === 409 || error?.code === 'VERSION_CONFLICT') {
        await handleStageVersionConflict(stageCode, localTextAtSend, error, { reqSeq, pipelineId });
        return null;
      }
      const statusEl = document.getElementById('stageSaveStatus');
      if (isStillCurrent && statusEl) statusEl.textContent = `采纳草稿失败：${error?.code || error?.message || 'ADOPT_FAILED'}`;
      return null;
    } finally {
      delete state.stageSavingMap[writeKey];
      syncActiveStageFlags();
      if (state.pipelineId === pipelineId && state.activeStageCode === stageCode && state.stageRequestSeq === reqSeq) {
        renderStageEditor({ preserveLocalDraft: isStageDirty(stageCode, pipelineId), preserveSaveStatus: true });
      }
    }
  }

  async function exportCurrentStage(format = 'markdown') {
    if (state.stageSaving || !state.pipelineId) return null;
    const stage = getActiveBackboneStage();
    if (!stage) return null;
    state.stageSaving = true;
    renderStageEditor({ preserveLocalDraft: true, preserveSaveStatus: true });
    const statusEl = document.getElementById('stageSaveStatus');
    try {
      const payload = await requestJson(
        `/api/episode-pipelines/${encodeURIComponent(state.pipelineId)}/stages/${encodeURIComponent(stage.stage_code)}/export`,
        {
          method: 'POST',
          body: JSON.stringify({ format })
        }
      );
      if (statusEl) {
        const bucket = payload?.export?.bucket || payload?.bucket || '默认分桶';
        statusEl.textContent = `已导出 ${stage.stage_code} 至 ${bucket}`;
      }
      return payload;
    } catch (error) {
      if (statusEl) statusEl.textContent = `导出失败：${error?.code || error?.message || 'EXPORT_FAILED'}`;
      return null;
    } finally {
      state.stageSaving = false;
      renderStageEditor({ preserveLocalDraft: state.stageDirty, preserveSaveStatus: true });
    }
  }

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

  function setTimelinePlaybackStatus(text, kind = '') {
    const status = document.getElementById('timelinePlaybackStatus');
    if (!status) return;
    status.textContent = String(text || '');
    if (kind) status.setAttribute('data-gw-degradation', kind);
    else status.removeAttribute('data-gw-degradation');
    status.setAttribute('data-animatic-state', state.timelinePlaying ? 'playing' : (kind || 'ready'));
    const playButton = document.getElementById('timelinePlayToggle');
    if (playButton) {
      playButton.setAttribute('aria-pressed', String(Boolean(state.timelinePlaying)));
      playButton.setAttribute('data-animatic-state', state.timelinePlaying ? 'playing' : 'ready');
    }
    updateAnimaticFader();
  }

  function updateAnimaticFader() {
    const fader = document.getElementById('animaticStageFader');
    if (!fader) return;
    const total = state.timelineClips.length;
    const index = state.activeTimelineIndex < 0 ? 0 : state.activeTimelineIndex;
    const percent = total > 1 ? Math.min(100, Math.max(0, (index / (total - 1)) * 100)) : 0;
    const glow = fader.querySelector?.('.hw-fader-glow-bar');
    const thumb = fader.querySelector?.('.hw-fader-thumb-3d');
    if (glow) glow.style.width = `${percent}%`;
    if (thumb) thumb.style.left = `${percent}%`;
    fader.setAttribute('data-animatic-progress', String(percent));
    if (state.currentShot?.shot_id) fader.setAttribute('data-animatic-active-shot', state.currentShot.shot_id);
  }

  function timelineSeconds(value, fallback = 1) {
    if (typeof value === 'string') {
      const match = value.trim().match(/^([0-9]+(?:\.[0-9]+)?)(ms|s|sec|secs|seconds)?$/i);
      if (match) value = match[2]?.toLowerCase() === 'ms' ? Number(match[1]) / 1000 : match[1];
    }
    const number = Number(value);
    return Number.isFinite(number) && number > 0 ? number : fallback;
  }

  function timelineOffsetSeconds(value) {
    if (typeof value === 'string') {
      const match = value.trim().match(/^([0-9]+(?:\.[0-9]+)?)(ms|s|sec|secs|seconds)?$/i);
      if (match) value = match[2]?.toLowerCase() === 'ms' ? Number(match[1]) / 1000 : match[1];
    }
    const number = Number(value);
    return Number.isFinite(number) && number >= 0 ? number : 0;
  }

  function timelineClipSource(clip) {
    const overrides = clip?.overrides && typeof clip.overrides === 'object' ? clip.overrides : {};
    const raw = String(overrides.src || clip?.src || clip?.image_url || clip?.imageUrl || '').trim();
    return raw;
  }

  function timelineExplicitAudioSource(clip) {
    const overrides = clip?.overrides && typeof clip.overrides === 'object' ? clip.overrides : {};
    const audio = clip?.audio && typeof clip.audio === 'object' ? clip.audio : {};
    const raw = clip?.audio_url || clip?.audioUrl || clip?.dialogue_audio_url || clip?.dialogueAudioUrl
      || audio.url || audio.src || (typeof clip?.audio === 'string' ? clip.audio : '')
      || overrides.audio_url || overrides.audioUrl || overrides.audio_src
      || clip?.source?.audio_url || clip?.source?.audioUrl
      || (typeof clip?.source === 'string' ? clip.source : '') || '';
    return String(raw || '').trim();
  }

  function timelineAudioSource(clip) {
    const overrides = clip?.overrides && typeof clip.overrides === 'object' ? clip.overrides : {};
    return timelineExplicitAudioSource(clip)
      || String(overrides.src || clip?.src || clip?.source?.source_url || '').trim();
  }

  function timelineTrackKind(track) {
    return String(track?.kind || track?.type || track?.track_type || '').trim().toLowerCase();
  }

  function isAudioTimelineTrack(track) {
    return ['audio', 'dialogue', 'voice', 'sound', 'sfx'].includes(timelineTrackKind(track));
  }

  function timelineTrackSource(track) {
    const audio = track?.audio && typeof track.audio === 'object' ? track.audio : {};
    return String(track?.audio_url || track?.audioUrl || track?.dialogue_audio_url || track?.dialogueAudioUrl
      || audio.url || audio.src || track?.src || track?.url || '').trim();
  }

  function timelineManifestTracks(manifest) {
    const tracks = Array.isArray(manifest?.tracks) ? manifest.tracks : [];
    const audioTracks = Array.isArray(manifest?.audio_tracks)
      ? manifest.audio_tracks
      : (Array.isArray(manifest?.audioTracks) ? manifest.audioTracks : []);
    return [...tracks, ...audioTracks];
  }

  function buildAssetPreviewUrl(assetId) {
    const aid = String(assetId || '').trim();
    if (!aid) return '';
    const params = new URLSearchParams();
    params.set('asset_id', aid);
    if (state.projectId) params.set('project_id', state.projectId);
    return `/api/media-preview?${params.toString()}`;
  }

  function findS4ShotMeta(shotId, assetId = '') {
    const sid = String(shotId || '').trim();
    const aid = String(assetId || '').trim();
    if (!sid && !aid) return {};
    const s4Stage = (state.backboneStages || []).find(s => String(s?.stage_code || '').toUpperCase() === 'S4') || null;
    let list = [];
    const content = s4Stage?.current_content;
    if (content && typeof content === 'object') {
      list = Array.isArray(content.shots) ? content.shots
        : (Array.isArray(content.storyboard) ? content.storyboard : []);
    } else if (typeof content === 'string' && content.trim().startsWith('{')) {
      try {
        const parsed = JSON.parse(content);
        list = Array.isArray(parsed?.shots) ? parsed.shots : [];
      } catch (_) {}
    }
    const candidates = [...list, ...(state.shotList || [])];
    const match = candidates.find(item => {
      if (!item || typeof item !== 'object') return false;
      const itemSid = String(item.shot_id || item.id || item.code || '').trim();
      if (sid && itemSid === sid) return true;
      const itemAid = String(item.visual_asset_id || item.asset_id || '').trim();
      return Boolean(!sid && aid && itemAid === aid);
    }) || (aid ? candidates.find(item => {
      if (!item || typeof item !== 'object') return false;
      const itemAid = String(item.visual_asset_id || item.asset_id || '').trim();
      return itemAid === aid;
    }) : null);
    if (!match || typeof match !== 'object') return {};
    return {
      canvas_id: String(match.canvas_id || '').trim(),
      entity_id: String(match.entity_id || '').trim(),
      image_url: String(match.image_url || match.imageUrl || match.img || match.media_url || '').trim(),
      name: String(match.name || match.title || '').trim(),
      prompt: String(match.prompt || '').trim(),
      episode_id: String(match.episode_id || '').trim()
    };
  }

  function enrichTimelineClipWithS4Meta(clip) {
    if (!clip || typeof clip !== 'object') return clip;
    const s4Meta = findS4ShotMeta(clip.shot_id || clip.id, clip.asset_id);
    const canvasId = String(clip.canvas_id || s4Meta.canvas_id || state.pipeline?.canvas_id || '').trim();
    const entityId = String(clip.entity_id || s4Meta.entity_id || '').trim();
    const imageUrl = String(clip.imageUrl || clip.img || s4Meta.image_url || buildAssetPreviewUrl(clip.asset_id)).trim();
    return {
      ...clip,
      canvas_id: canvasId,
      entity_id: entityId,
      imageUrl,
      img: imageUrl
    };
  }

  function normalizeTimelineClip(raw, trackIndex = 0, clipIndex = 0) {
    if (!raw || typeof raw !== 'object') return null;
    const shotId = String(raw.shot_id || raw.id || '').trim();
    const assetId = String(raw.asset_id || '').trim();
    if (!shotId || !assetId) return null;
    const sourceShot = state.shotList.find(item => item.id === shotId || item.shot_id === shotId) || {};
    const s4Meta = findS4ShotMeta(shotId, assetId);
    const overrides = raw.overrides && typeof raw.overrides === 'object' ? { ...raw.overrides } : {};
    const duration = timelineSeconds(raw.duration ?? raw.target_duration
      ?? (raw.duration_ms == null ? undefined : Number(raw.duration_ms) / 1000));
    const at = timelineOffsetSeconds(raw.at ?? raw.start ?? raw.start_time
      ?? (raw.at_ms == null ? undefined : Number(raw.at_ms) / 1000));
    const imageUrl = timelineClipSource(raw) || sourceShot.imageUrl || sourceShot.img || s4Meta.image_url || buildAssetPreviewUrl(assetId);
    const canvasId = String(raw.canvas_id || sourceShot.canvas_id || s4Meta.canvas_id || state.pipeline?.canvas_id || '').trim();
    const entityId = String(raw.entity_id || sourceShot.entity_id || s4Meta.entity_id || '').trim();
    const camera = String(overrides.camera || raw.camera || sourceShot.camera || sourceShot.shotType || sourceShot.type || '').trim();
    const movement = String(overrides.movement || raw.movement || sourceShot.movement || '').trim();
    return {
      ...sourceShot,
      ...raw,
      id: shotId,
      shot_id: shotId,
      asset_id: assetId,
      canvas_id: canvasId,
      entity_id: entityId,
      imageUrl,
      img: imageUrl,
      code: String(sourceShot.code || raw.code || shotId).trim(),
      name: String(sourceShot.name || raw.name || s4Meta.name || shotId).trim(),
      type: String(sourceShot.type || raw.type || camera || '镜头').trim(),
      shotType: camera,
      camera,
      movement,
      duration,
      at,
      audio_url: timelineExplicitAudioSource(raw),
      overrides,
      timeline_track_index: trackIndex,
      timeline_clip_index: clipIndex,
      status: 'timeline'
    };
  }

  function normalizeTimelineAudioClip(raw, trackIndex = 0, clipIndex = 0) {
    if (!raw || typeof raw !== 'object') return null;
    const shotId = String(raw.shot_id || raw.id || '').trim();
    const source = timelineAudioSource(raw);
    if (!source) return null;
    return {
      ...raw,
      id: shotId,
      shot_id: shotId,
      asset_id: String(raw.asset_id || raw.audio_asset_id || '').trim(),
      audio_url: source,
      at: timelineOffsetSeconds(raw.at ?? raw.start ?? raw.start_time
        ?? (raw.at_ms == null ? undefined : Number(raw.at_ms) / 1000)),
      duration: timelineSeconds(raw.duration ?? raw.target_duration
        ?? (raw.duration_ms == null ? undefined : Number(raw.duration_ms) / 1000)),
      timeline_track_index: trackIndex,
      timeline_clip_index: clipIndex,
      status: 'timeline_audio'
    };
  }

  function flattenTimelineManifest(manifest) {
    const tracks = timelineManifestTracks(manifest);
    return tracks.flatMap((track, trackIndex) => {
      if (isAudioTimelineTrack(track)) return [];
      const clips = Array.isArray(track?.clips) ? track.clips : [];
      return clips.map((clip, clipIndex) => normalizeTimelineClip(clip, trackIndex, clipIndex)).filter(Boolean);
    }).sort((left, right) => left.at - right.at || left.timeline_track_index - right.timeline_track_index || left.timeline_clip_index - right.timeline_clip_index);
  }

  function flattenTimelineAudio(manifest) {
    const tracks = timelineManifestTracks(manifest);
    const clips = tracks.flatMap((track, trackIndex) => {
      const rawClips = Array.isArray(track?.clips) ? track.clips : [];
      const trackSource = timelineTrackSource(track);
      return rawClips
        .filter(clip => isAudioTimelineTrack(track)
          || Boolean(timelineExplicitAudioSource(clip)))
        .map((clip, clipIndex) => normalizeTimelineAudioClip(
          trackSource && !timelineExplicitAudioSource(clip) ? { ...clip, audio_url: trackSource } : clip,
          trackIndex,
          clipIndex
        ))
        .filter(Boolean);
    });
    return clips.sort((left, right) => left.at - right.at || left.timeline_track_index - right.timeline_track_index || left.timeline_clip_index - right.timeline_clip_index);
  }

  function manifestAudioSource(manifest) {
    const audio = manifest?.audio && typeof manifest.audio === 'object' ? manifest.audio : {};
    const declared = String(manifest?.audio_url || manifest?.audioUrl || manifest?.dialogue_audio_url || manifest?.dialogueAudioUrl
      || audio.url || audio.src || '').trim();
    if (declared) return declared;
    const tracks = timelineManifestTracks(manifest);
    const audioTrack = tracks.find(isAudioTimelineTrack);
    return timelineTrackSource(audioTrack);
  }

  function timelineAudioElement() {
    return document.getElementById('animaticAudioTrack');
  }

  function setTimelineAudioSource(source, currentTime = 0) {
    const audio = timelineAudioElement();
    if (!audio) return null;
    const normalized = String(source || '').trim();
    if (!normalized) {
      audio.pause?.();
      audio.removeAttribute?.('src');
      audio.src = '';
      audio.currentTime = 0;
      return audio;
    }
    if (audio.src !== normalized && audio.getAttribute?.('src') !== normalized) {
      audio.src = normalized;
      audio.setAttribute?.('src', normalized);
      audio.load?.();
    }
    try { audio.currentTime = Math.max(0, Number(currentTime) || 0); } catch (_) { /* 浏览器尚未加载媒体时忽略定位 */ }
    audio.setAttribute?.('data-animatic-source', normalized);
    return audio;
  }

  function timelineAudioForClip(clip) {
    if (!clip) return null;
    return state.timelineAudioClips.find(item => item.shot_id && item.shot_id === clip.shot_id)
      || state.timelineAudioClips.find(item => item.at <= clip.at && item.at + item.duration > clip.at)
      || null;
  }

  function syncTimelineAudio(index, { autoplay = false } = {}) {
    const audio = timelineAudioElement();
    if (!audio) return null;
    const clip = state.timelineClips[index];
    if (!clip) {
      audio.pause?.();
      return null;
    }
    const audioClip = timelineAudioForClip(clip);
    const source = state.timelineAudioSource || audioClip?.audio_url || clip.audio_url || '';
    if (!source) {
      audio.pause?.();
      audio.removeAttribute?.('data-animatic-source');
      audio.setAttribute?.('data-gw-degradation', 'not_integrated');
      return null;
    }
    const offset = state.timelineAudioSource ? clip.at : Math.max(0, Number(clip.at) - Number(audioClip?.at || 0));
    setTimelineAudioSource(source, offset);
    audio.removeAttribute?.('data-gw-degradation');
    audio.setAttribute?.('data-animatic-shot', clip.shot_id);
    if (autoplay && typeof audio.play === 'function') {
      const playResult = audio.play();
      if (playResult && typeof playResult.catch === 'function') {
        playResult.catch(() => setTimelinePlaybackStatus('点击“连续播放”启用对白音频', 'blocked'));
      }
    }
    return audioClip || { audio_url: source, at: offset };
  }

  function applyTimelineClip(index, { render = true } = {}) {
    const clip = state.timelineClips[index];
    if (!clip) return null;
    state.activeTimelineIndex = index;
    state.activeShotId = clip.shot_id;
    state.activeSceneId = clip.scene_id || state.activeSceneId;
    bindCurrentShot({
      ...clip,
      id: clip.shot_id,
      shot_id: clip.shot_id,
      name: clip.name || clip.shot_id,
      imageUrl: clip.imageUrl || timelineClipSource(clip),
      img: clip.imageUrl || timelineClipSource(clip),
      focal: clip.focal || 50,
      prompt: clip.prompt || '',
      camera: clip.camera,
      movement: clip.movement,
      duration: clip.duration,
      overrides: clip.overrides
    });
    syncTimelineAudio(index, { autoplay: state.timelinePlaying });
    updateAnimaticFader();
    if (render) renderShots();
    return state.currentShot;
  }

  async function loadTimelineManifest(pipelineId = state.pipelineId) {
    const targetPid = String(pipelineId || '').trim();
    const reqSeq = ++state.timelineManifestReqSeq;
    stopTimeline();
    state.timelineManifest = null;
    state.timelineClips = [];
    state.timelineAudioClips = [];
    state.timelineAudioSource = '';
    state.activeTimelineIndex = -1;
    setTimelinePlaybackStatus('读取时间线…');
    if (!targetPid) {
      if (isProjectContextReady()) {
        setTimelinePlaybackStatus('尚无时间线片段');
      } else {
        setTimelinePlaybackStatus('时间线未接入', 'not_integrated');
      }
      renderShots();
      renderS5S6Panels();
      return null;
    }
    try {
      const payload = await requestJson(`/api/episode-pipelines/${encodeURIComponent(targetPid)}/timeline-manifest`);
      if (reqSeq !== state.timelineManifestReqSeq || String(state.pipelineId || '').trim() !== targetPid) {
        return null;
      }
      const manifest = payload?.timeline_manifest || payload?.manifest || payload;
      const clips = flattenTimelineManifest(manifest);
      if (!manifest || !clips.length) {
        setTimelinePlaybackStatus('在 S4 完成分镜设计后自动生成场次与镜头');
        renderShots();
        renderS5S6Panels();
        return null;
      }
      state.timelineManifest = manifest;
      state.timelineClips = clips;
      state.timelineAudioClips = flattenTimelineAudio(manifest);
      state.timelineAudioSource = manifestAudioSource(manifest);
      if (!state.timelineAudioSource && state.timelineAudioClips.length === 1 && !state.timelineAudioClips[0].shot_id) {
        state.timelineAudioSource = state.timelineAudioClips[0].audio_url;
      }
      state.activeTimelineIndex = 0;
      applyTimelineClip(0, { render: false });
      setTimelinePlaybackStatus(`已载入 ${clips.length} 镜`);
      renderShots();
      renderS5S6Panels();
      if (!state.lutAssetsLoaded) {
        loadLutAssets().catch(() => {});
      }
      return manifest;
    } catch (error) {
      if (reqSeq !== state.timelineManifestReqSeq || String(state.pipelineId || '').trim() !== targetPid) {
        return null;
      }
      state.timelineManifest = null;
      state.timelineClips = [];
      state.timelineAudioClips = [];
      state.timelineAudioSource = '';
      state.activeTimelineIndex = -1;
      if (isProjectContextReady()) {
        setTimelinePlaybackStatus('在 S4 完成分镜设计后自动生成场次与镜头');
      } else {
        setTimelinePlaybackStatus('时间线未接入', 'not_integrated');
      }
      renderShots();
      renderS5S6Panels();
      return null;
    }
  }

  function scheduleTimelineAdvance() {
    if (!state.timelinePlaying || !state.timelineClips.length) return;
    if (state.timelineTimer) window.clearTimeout?.(state.timelineTimer);
    const current = state.timelineClips[state.activeTimelineIndex] || state.timelineClips[0];
    const delay = timelineSeconds(current?.duration) * 1000;
    state.timelineTimer = window.setTimeout(function timelineAdvance() {
      state.timelineTimer = null;
      if (!state.timelinePlaying) return;
      if (state.activeTimelineIndex >= state.timelineClips.length - 1) {
        state.timelinePlaying = false;
        syncTimelineAudio(state.activeTimelineIndex, { autoplay: false });
        timelineAudioElement()?.pause?.();
        setTimelinePlaybackStatus(`播放完成 · ${state.timelineClips.length} 镜`);
        return;
      }
      applyTimelineClip(state.activeTimelineIndex + 1);
      setTimelinePlaybackStatus(`连播中 · ${state.activeTimelineIndex + 1}/${state.timelineClips.length}`);
      scheduleTimelineAdvance();
    }, delay);
  }

  function playTimeline() {
    if (!state.timelineClips.length) {
      setTimelinePlaybackStatus('时间线未接入', 'not_integrated');
      return null;
    }
    if (state.activeTimelineIndex < 0 || state.activeTimelineIndex >= state.timelineClips.length) {
      applyTimelineClip(0);
    }
    state.timelinePlaying = true;
    syncTimelineAudio(state.activeTimelineIndex, { autoplay: true });
    setTimelinePlaybackStatus(`连播中 · ${state.activeTimelineIndex + 1}/${state.timelineClips.length}`);
    scheduleTimelineAdvance();
    return state.timelineClips[state.activeTimelineIndex];
  }

  function stopTimeline() {
    if (state.timelineTimer) window.clearTimeout?.(state.timelineTimer);
    state.timelineTimer = null;
    state.timelinePlaying = false;
    const audio = timelineAudioElement();
    if (audio) {
      audio.pause?.();
      try { audio.currentTime = 0; } catch (_) { /* 浏览器尚未加载媒体时忽略复位 */ }
    }
    if (state.timelineClips.length && state.activeTimelineIndex >= 0) {
      setTimelinePlaybackStatus(`已载入 ${state.timelineClips.length} 镜`);
    }
    return null;
  }

  function selectTimelineClip(index) {
    return Promise.resolve(applyTimelineClip(Number(index)));
  }

  function clampLutIntensity(value, fallback = 1) {
    const parsed = Number(value);
    if (!Number.isFinite(parsed)) return fallback;
    const clamped = Math.min(1, Math.max(0, parsed));
    return Math.round(clamped * 1e6) / 1e6;
  }

  function setTimelineLutStatus(message, kind = '') {
    state.lutStatusText = String(message || '');
    const statusEl = document.getElementById('timelineLutStatus');
    if (!statusEl) return;
    statusEl.textContent = state.lutStatusText;
    if (kind) {
      statusEl.setAttribute('data-gw-degradation', kind);
    } else {
      statusEl.removeAttribute('data-gw-degradation');
    }
  }

  function setTimelineLutLegacyNotice(message = '') {
    state.lutLegacyWarning = String(message || '');
    const noticeEl = document.getElementById('timelineLutLegacyNotice');
    if (!noticeEl) return;
    if (state.lutLegacyWarning) {
      noticeEl.textContent = state.lutLegacyWarning;
      noticeEl.classList?.remove('hidden');
      noticeEl.setAttribute('data-legacy-lut', 'true');
    } else {
      noticeEl.textContent = '';
      noticeEl.classList?.add('hidden');
      noticeEl.removeAttribute('data-legacy-lut');
    }
  }

  function updateTimelineLutIntensity(value) {
    const normalized = clampLutIntensity(value, 1);
    const slider = document.getElementById('timelineLutIntensity');
    if (slider) slider.value = String(normalized);
    const readout = document.getElementById('timelineLutIntensityValue');
    if (readout) readout.textContent = normalized.toFixed(2);
    return normalized;
  }

  function lutOptionLabel(asset) {
    if (!asset || typeof asset !== 'object') return '';
    return String(
      asset.metadata?.lut?.title
      || asset.title
      || asset.name
      || asset.asset_id
      || asset.id
      || ''
    ).trim();
  }

  function renderTimelineLutOptions(selectedAssetId = '') {
    const selectEl = document.getElementById('timelineLutSelect');
    if (!selectEl) return;
    const options = ['<option value="">不使用 LUT</option>'];
    const knownIds = new Set();
    for (const asset of state.lutAssets) {
      const id = String(asset?.asset_id || asset?.id || '').trim();
      if (!id || knownIds.has(id)) continue;
      knownIds.add(id);
      const label = lutOptionLabel(asset) || id;
      options.push(`<option value="${esc(id)}">${esc(label)}</option>`);
    }
    if (selectedAssetId && !knownIds.has(selectedAssetId)) {
      options.push(`<option value="${esc(selectedAssetId)}">已绑定但资产不可用 (${esc(selectedAssetId)})</option>`);
    }
    selectEl.innerHTML = options.join('');
    selectEl.value = selectedAssetId || '';
  }

  function renderTimelineLutPanel() {
    const rawLut = state.currentShot?.overrides?.lut;
    if (typeof rawLut === 'string' && rawLut.trim()) {
      // 旧版裸字符串只读兼容：显式提示用户重新选择已登记 LUT 资产或清除，避免无感知保存报 400。
      renderTimelineLutOptions('');
      updateTimelineLutIntensity(1);
      setTimelineLutLegacyNotice('旧版未登记 LUT，请重新选择已登记资产或清除');
      setTimelineLutStatus(`旧版未登记 LUT (${rawLut.trim()})`, 'degraded');
      return;
    }
    setTimelineLutLegacyNotice('');
    if (rawLut && typeof rawLut === 'object' && String(rawLut.lut_asset_id || '').trim()) {
      const lutAssetId = String(rawLut.lut_asset_id).trim();
      const intensity = updateTimelineLutIntensity(rawLut.intensity ?? 1);
      renderTimelineLutOptions(lutAssetId);
      const matched = state.lutAssets.find(item => String(item?.asset_id || item?.id || '').trim() === lutAssetId);
      if (matched) {
        setTimelineLutStatus(`已应用 · ${lutOptionLabel(matched)} (${intensity.toFixed(2)})`);
      } else if (state.lutAssetsLoaded) {
        setTimelineLutStatus(`已绑定但资产不可用 (${lutAssetId})`, 'degraded');
      } else {
        setTimelineLutStatus(`已应用 · ${lutAssetId} (${intensity.toFixed(2)})`);
      }
      return;
    }
    renderTimelineLutOptions('');
    updateTimelineLutIntensity(1);
    setTimelineLutStatus('未应用 LUT');
  }

  async function loadLutAssets() {
    try {
      const payload = await requestJson('/api/asset-registry/assets?kind=lut&limit=200&view=card');
      const rawAssets = Array.isArray(payload?.assets) ? payload.assets : [];
      state.lutAssets = rawAssets.filter(item => !item?.kind || String(item.kind).toLowerCase() === 'lut');
      state.lutAssetsLoaded = true;
      renderTimelineLutPanel();
      return state.lutAssets;
    } catch (_) {
      state.lutAssets = [];
      state.lutAssetsLoaded = false;
      renderTimelineLutPanel();
      return [];
    }
  }

  async function persistTimelineClipLut(lutAssetId, intensity = 1) {
    const pipelineId = String(state.pipelineId || '').trim();
    const manifest = state.timelineManifest;
    const shotId = String(state.currentShot?.shot_id || state.currentShot?.id || '').trim();
    if (!pipelineId || !manifest || !Array.isArray(manifest.tracks) || !shotId) {
      setTimelineLutStatus('时间线未接入，无法保存 LUT', 'not_integrated');
      return null;
    }
    const tracks = JSON.parse(JSON.stringify(manifest.tracks));
    const clip = tracks
      .flatMap(track => (Array.isArray(track?.clips) ? track.clips : []))
      .find(item => String(item?.shot_id || '') === shotId);
    if (!clip) {
      setTimelineLutStatus('时间线中未找到当前镜头片段', 'not_integrated');
      return null;
    }
    const nextOverrides = clip.overrides && typeof clip.overrides === 'object' ? { ...clip.overrides } : {};
    const cleanId = lutAssetId ? String(lutAssetId).trim() : '';
    if (cleanId) {
      nextOverrides.lut = {
        lut_asset_id: cleanId,
        intensity: clampLutIntensity(intensity, 1)
      };
    } else {
      delete nextOverrides.lut;
    }
    clip.overrides = nextOverrides;

    const applyBtn = document.getElementById('timelineLutApplyBtn');
    const clearBtn = document.getElementById('timelineLutClearBtn');
    state.lutBusy = true;
    if (applyBtn) applyBtn.disabled = true;
    if (clearBtn) clearBtn.disabled = true;
    setTimelineLutStatus(cleanId ? '正在写入 LUT…' : '正在清除 LUT…');
    try {
      const expectedVersion = Number(manifest.version || 1);
      const result = await requestJson(`/api/episode-pipelines/${encodeURIComponent(pipelineId)}/timeline-manifest`, {
        method: 'PUT',
        body: JSON.stringify({
          expected_version: expectedVersion,
          manifest_id: manifest.manifest_id,
          project_id: manifest.project_id || state.projectId,
          tracks,
          metadata: manifest.metadata && typeof manifest.metadata === 'object' ? manifest.metadata : {}
        })
      });
      const updatedManifest = result?.timeline_manifest || result?.manifest || result;
      state.timelineManifest = updatedManifest;
      state.timelineClips = flattenTimelineManifest(updatedManifest);
      const updatedClip = state.timelineClips.find(item => item.shot_id === shotId);
      state.currentShot.overrides = updatedClip?.overrides
        ? { ...updatedClip.overrides }
        : { ...nextOverrides };
      renderTimelineLutPanel();
      return updatedManifest;
    } catch (error) {
      if (error?.status === 409 || error?.code === 'VERSION_CONFLICT') {
        setTimelineLutStatus('时间线版本冲突，请刷新后重试', 'conflict');
      } else {
        setTimelineLutStatus(error?.message || 'LUT 保存失败', 'service_unavailable');
      }
      return null;
    } finally {
      state.lutBusy = false;
      if (applyBtn) applyBtn.disabled = false;
      if (clearBtn) clearBtn.disabled = false;
    }
  }

  async function applyTimelineClipLut(lutAssetIdArg, intensityArg) {
    const selectEl = document.getElementById('timelineLutSelect');
    const sliderEl = document.getElementById('timelineLutIntensity');
    const lutAssetId = lutAssetIdArg !== undefined
      ? String(lutAssetIdArg || '').trim()
      : String(selectEl?.value || '').trim();
    const intensity = intensityArg !== undefined ? intensityArg : (sliderEl?.value ?? 1);
    if (!lutAssetId) {
      return clearTimelineClipLut();
    }
    return persistTimelineClipLut(lutAssetId, intensity);
  }

  async function clearTimelineClipLut() {
    return persistTimelineClipLut(null, 1);
  }

  function bindPipelineContext(pipeline) {
    if (!pipeline || typeof pipeline !== 'object') return null;
    const { episodes, shots } = contextFromPipeline(pipeline);
    state.pipeline = pipeline;
    state.pipelineId = String(pipeline.pipeline_id || pipeline.id || '').trim();
    state.orchLastError = '';
    state.pipelineVersion = Number(pipeline.version) || 1;
    state.shotList = shots;
    state.episodes = episodes;
    state.currentEpisode = episodes[0] || null;
    state.activeEpisodeId = state.currentEpisode?.id || '';
    state.activeSceneId = state.currentEpisode?.scenes?.[0]?.id || '';
    state.activeShotId = state.currentEpisode?.scenes?.[0]?.shots?.[0]?.id || '';
    if (state.activeSceneId && state.activeShotId) {
      const firstShot = state.currentEpisode.scenes[0].shots[0];
      bindCurrentShot(firstShot);
    } else {
      state.currentShot = {
        id: '', shot_id: '', name: '尚未选择镜头', asset_id: '', canvas_id: '', entity_id: '',
        imageUrl: '', focal: 50, prompt: '',
        project_id: state.projectId || '', status: 'idle', next_action: 'storyboard', data_gaps: []
      };
      setShotStatusDotActive(false);
      resetReviewState('idle', 'storyboard', []);
      renderEmptyShotsGuidance();
      const promptEl = document.getElementById('shotPromptInput');
      if (promptEl) promptEl.value = '';
      const reviewPanel = document.getElementById('productionReviewPanel');
      if (reviewPanel) {
        reviewPanel.removeAttribute('data-gw-degradation');
        reviewPanel.innerHTML = '<div class="gw-type-body-sm font-mono" style="color: var(--text-muted, rgb(148 163 184));">在 S4 完成分镜设计后，即可在此审阅镜头并提交意见。</div>';
      }
    }
    renderSceneCatalog();
    renderContextBus();
    renderShots();
    hydrateBackboneFromPipeline(pipeline, { preserveLocalDraft: false });
    return { episodes, shots };
  }

  function renderContextBus() {
    const container = getProductionBusList();
    if (!container) return;
    if (!state.episodes.length) {
      if (isProjectContextReady()) {
        container.innerHTML = '<div class="p-2.5 gw-type-body-sm font-mono" style="color: var(--text-muted, rgb(148 163 184));">在 S4 完成分镜设计后自动生成场次与镜头</div>';
      } else {
        container.innerHTML = notIntegratedMarkup('项目制片数据未接入');
      }
      return;
    }
    container.innerHTML = state.episodes.map(episode => `
      <div class="relative pl-5" data-production-context-episode="${esc(episode.id)}">
        <div class="tree-node-card ${episode.id === state.activeEpisodeId ? 'active' : ''} px-2.5 py-1.5 flex items-center justify-between group cursor-pointer" data-production-episode="${esc(episode.id)}" aria-pressed="${episode.id === state.activeEpisodeId}" onclick="WorkbenchProduction.selectEpisode('${esc(episode.id)}', this)">
          <div class="flex items-center space-x-1.5 min-w-0">
            <span class="gw-type-body-sm font-mono text-[#dfc384] font-bold px-1 py-0.5 rounded bg-[#dfc384]/15 border border-[#dfc384]/30 shrink-0">${esc(episode.code)}</span>
            <span class="gw-type-body-md font-semibold text-slate-100 truncate">${esc(episode.name)}</span>
          </div>
          <span class="gw-type-body-sm font-mono text-slate-400 shrink-0">${Number(episode.totalShots || 0)} 镜</span>
        </div>
        <div class="ml-3 pl-3 border-l border-[#dfc384]/35 space-y-2 mt-2">
          ${(episode.scenes || []).map(scene => `
            <div class="tree-node-card px-2.5 py-1.5 flex items-center justify-between gw-type-body-sm cursor-pointer ${scene.id === state.activeSceneId ? 'active' : ''}" data-production-scene="${esc(scene.id)}" aria-pressed="${scene.id === state.activeSceneId}" onclick="WorkbenchProduction.toggleSceneCard('${esc(scene.id)}')">
              <span class="text-slate-300 truncate">${esc(scene.code)} ${esc(scene.name)}</span>
              <span class="gw-type-body-sm font-mono text-slate-400 shrink-0">${Number(scene.shotsCount || 0)} 镜</span>
            </div>`).join('') || '<div class="gw-type-body-sm text-slate-500">在 S4 完成分镜设计后自动生成场次与镜头</div>'}
        </div>
      </div>`).join('');
    window.lucide?.createIcons();
  }

  async function loadShotDetail(shotId) {
    if (!state.pipelineId || !shotId) return null;
    try {
      const shotEndpoint = `/api/episode-pipelines/${encodeURIComponent(state.pipelineId)}`
        + `/shots/${encodeURIComponent(shotId)}`;
      const body = await requestJson(shotEndpoint);
      const shot = body?.shot;
      if (!shot || state.activeShotId !== shotId) return shot || null;
      const merged = normalizeShot({ ...state.currentShot, ...shot }, state.activeSceneId, state.activeEpisodeId);
      bindCurrentShot(merged);
      state.shotList = state.shotList.map(item => item.id === shotId ? { ...item, ...merged } : item);
      renderSceneCatalog();
      renderShots();
      return merged;
    } catch (error) {
      if (state.activeShotId === shotId) {
        state.currentShot = { ...state.currentShot, status: 'unknown', next_action: 'reconcile_provider', data_gaps: [error.code || 'SHOT_CONTEXT_UNAVAILABLE'] };
        resetReviewState('unknown', 'reconcile_provider', state.currentShot.data_gaps);
        renderReviewPanel();
      }
      return null;
    }
  }

  function reviewPanelElement() {
    let panel = document.getElementById('productionReviewPanel');
    if (panel) return panel;
    const host = document.getElementById('shotNegativeInput')?.parentElement || document.getElementById('shotPromptInput')?.parentElement;
    if (!host?.insertAdjacentHTML) return null;
    host.insertAdjacentHTML('afterend', '<div id="productionReviewPanel" data-production-review-panel></div>');
    return document.getElementById('productionReviewPanel');
  }

  function reviewBinding(expectedVersion = state.review.expectedVersion) {
    const shot = state.currentShot || {};
    const binding = {
      project_id: shot.project_id || state.projectId,
      entity_id: shot.entity_id || '',
      episode_id: shot.episode_id || state.activeEpisodeId || '',
      scene_id: shot.scene_id || state.activeSceneId || '',
      shot_id: shot.shot_id || shot.id || state.activeShotId,
      canvas_id: shot.canvas_id || '',
      job_id: shot.job_id || '',
      asset_id: shot.asset_id || '',
      version_id: shot.version_id || '',
      version: shot.version ?? null,
      media_type: shot.media_type || shot.previewType || 'video',
      source: shot.source || undefined,
      version_media_url: shot.imageUrl || shot.img || shot.source?.source_url || undefined,
      expected_version: Number(expectedVersion || 1)
    };
    Object.keys(binding).forEach(key => {
      if (binding[key] === undefined || binding[key] === null || binding[key] === '') delete binding[key];
    });
    return binding;
  }

  function hydrateReview(detail = {}) {
    const session = detail.session || detail.review || {};
    const status = reviewStatusForSession(session);
    const approvalList = Array.isArray(detail.approvals) ? detail.approvals : [];
    const currentApproval = approvalList[approvalList.length - 1] || null;
    state.review = {
      sessionId: String(session.session_id || session.id || '').trim(),
      reviewId: String(session.review_id || session.session_id || session.id || '').trim(),
      assetId: String(session.asset_id || state.currentShot.asset_id || '').trim(),
      versionId: String(session.version_id || state.currentShot.version_id || '').trim(),
      version: session.asset_version ?? session.version ?? state.currentShot.version ?? null,
      expectedVersion: Number(session.expected_version ?? session.revision ?? session.version ?? detail.revision ?? 1),
      status,
      nextAction: nextActionForReview(status, String(session.next_action || currentApproval?.next_action || '').trim()),
      comments: Array.isArray(detail.comments) ? detail.comments : [],
      approvals: approvalList,
      delivery: detail.delivery || (Array.isArray(detail.deliveries) ? detail.deliveries.at(-1) : null),
      dataStatus: detail.data_status || 'ok',
      dataGaps: Array.isArray(detail.data_gaps) ? detail.data_gaps : []
    };
    state.reviewError = '';
    renderReviewPanel();
    return state.review;
  }

  async function loadReviewDetail(sessionId) {
    if (!sessionId) return null;
    const detail = await requestJson(`/api/asset-reviews/sessions/${encodeURIComponent(sessionId)}`);
    return hydrateReview(detail);
  }

  async function loadReviewForCurrentShot() {
    const shot = state.currentShot || {};
    if (!shot.asset_id || !shot.version_id) {
      const status = String(shot.status || 'not_integrated').toLowerCase();
      resetReviewState(status === 'completed' ? 'waiting' : status, nextActionForReview(status, shot.next_action || ''), shot.data_gaps || ['VERSION_NOT_READY']);
      renderReviewPanel();
      return null;
    }
    try {
      const query = new URLSearchParams({
        project_id: shot.project_id || state.projectId,
        shot_id: shot.shot_id || shot.id,
        version_id: shot.version_id
      });
      const list = await requestJson(`/api/asset-reviews/sessions?${query.toString()}`);
      const sessions = Array.isArray(list?.sessions) ? list.sessions : [];
      const matching = sessions.find(item =>
        String(item.asset_id || '') === String(shot.asset_id) &&
        (!item.version_id || String(item.version_id) === String(shot.version_id))
      );
      if (!matching) {
        state.review = {
          ...state.review,
          assetId: shot.asset_id,
          versionId: shot.version_id,
          version: shot.version ?? null,
          expectedVersion: Number(list?.revision) || 1,
          status: 'pending_review',
          nextAction: 'create_review',
          dataStatus: 'ok',
          dataGaps: []
        };
        renderReviewPanel();
        return null;
      }
      return await loadReviewDetail(matching.session_id || matching.id);
    } catch (error) {
      state.reviewError = error.code || 'ASSET_REVIEW_UNAVAILABLE';
      resetReviewState('waiting', 'configure_review', [state.reviewError]);
      renderReviewPanel();
      return null;
    }
  }

  async function ensureReviewSession() {
    if (state.review.sessionId) return state.review;
    const shot = state.currentShot || {};
    if (!shot.asset_id || !shot.version_id) {
      const error = new Error('当前镜头没有可审阅的精确版本');
      error.code = 'VERSION_NOT_READY';
      throw error;
    }
    const payload = {
      title: state.currentShot.name || shot.shot_id || shot.id,
      delivery_eligible: true,
      ...reviewBinding(state.review.expectedVersion || 1)
    };
    const created = await requestJson('/api/asset-reviews/sessions', {
      method: 'POST',
      body: JSON.stringify(payload)
    });
    const session = created?.session || {};
    hydrateReview({ ...created, session: { ...session, asset_id: session.asset_id || shot.asset_id, version_id: session.version_id || shot.version_id, version: session.version ?? shot.version } });
    return state.review;
  }

  function renderReviewPanel() {
    const panel = reviewPanelElement();
    if (!panel) return;
    const review = state.review || {};
    const shot = state.currentShot || {};
    const hasVersion = Boolean(shot.asset_id && shot.version_id);
    const blocked = !hasVersion || ['waiting', 'unknown', 'failed', 'not_integrated', 'queued', 'running'].includes(review.status);
    const terminal = ['approved', 'changes_requested', 'superseded'].includes(review.status);
    const statusLabel = {
      pending_review: '待审阅', approved: '已通过', changes_requested: '已退回修改', superseded: '旧版本已失效',
      waiting: '等待处理', unknown: '结果未知', failed: '生成失败', queued: '排队中', running: '生成中',
      not_integrated: '未接入'
    }[review.status] || review.status || '未接入';
    const nextLabel = {
      review: '请检查当前精确版本', create_review: '首次操作时建立审阅记录', deliver: '可进入交付记录',
      regenerate_version: '请重新生成新版本', configure_review: '审阅服务不可用，请检查配置', review_new_version: '请选择新版本',
      configure_executor: '请配置执行器', reconcile_provider: '请人工核对远端任务', poll_job: '请刷新读取任务状态',
      review_source: '请进入审阅', retry_generation: '可重试生成'
    }[review.nextAction] || review.nextAction || '请刷新读取';
    const comments = Array.isArray(review.comments) ? review.comments : [];
    const commentRows = comments.length
      ? comments.map(item => `<li class="gw-type-body-sm text-slate-300 border-t border-white/5 pt-1.5 mt-1.5"><span class="text-[#dfc384]">${esc(item.author_name || '审阅者')}</span>：${esc(item.body || '')}</li>`).join('')
      : '<li class="gw-type-body-sm text-slate-500">暂无评论</li>';
    panel.removeAttribute('data-gw-degradation');
    if (blocked) panel.setAttribute('data-gw-degradation', 'blocked');
    panel.innerHTML = `
      <div class="bay-inset p-3 rounded-lg border border-white/10" data-production-review-state="${esc(review.status || 'not_integrated')}">
        <div class="flex items-center justify-between gap-2">
          <span class="gw-type-body-sm font-mono text-slate-400">审阅状态</span>
          <strong class="gw-type-body-sm font-mono text-[#dfc384]">${esc(statusLabel)}</strong>
        </div>
        <div class="gw-type-body-sm font-mono text-slate-500 mt-1">版本：${esc(shot.version_id || '未接入')} · 下一步：${esc(nextLabel)}</div>
        ${state.reviewError ? `<div class="gw-type-body-sm text-amber-300 mt-1" data-gw-degradation="blocked">${esc(state.reviewError)}</div>` : ''}
        ${hasVersion && !blocked ? `
          <textarea id="productionReviewComment" rows="2" class="w-full mt-2 bg-[#0a0c10] border border-white/10 rounded-lg p-2 gw-type-body-sm font-mono text-slate-100" placeholder="记录当前精确版本的意见"></textarea>
          <div class="flex gap-1.5 mt-2">
            <button type="button" class="hw-btn btn-size-sm" onclick="WorkbenchProduction.addReviewComment()">评论</button>
            <button type="button" class="hw-btn btn-size-sm" ${terminal ? 'disabled aria-disabled="true"' : ''} onclick="WorkbenchProduction.submitReviewDecision('changes_requested')">退回修改</button>
            <button type="button" class="hw-btn btn-size-sm hw-btn-gold" ${terminal ? 'disabled aria-disabled="true"' : ''} onclick="WorkbenchProduction.submitReviewDecision('approved')">通过</button>
          </div>` : ''}
        <ul class="mt-2" data-production-review-comments>${commentRows}</ul>
      </div>`;
    window.lucide?.createIcons();
  }

  async function addReviewComment(body) {
    const text = String(body ?? document.getElementById('productionReviewComment')?.value ?? '').trim();
    if (!text) return null;
    try {
      await ensureReviewSession();
      const payload = { body: text, author_name: '制片页审阅者', reviewer_id: 'production-page', ...reviewBinding(state.review.expectedVersion) };
      const result = await requestJson(`/api/asset-reviews/sessions/${encodeURIComponent(state.review.sessionId)}/comments`, {
        method: 'POST',
        body: JSON.stringify(payload)
      });
      state.review.expectedVersion = Number(result?.comment?.expected_version) || state.review.expectedVersion;
      await loadReviewDetail(state.review.sessionId);
      return result?.comment || null;
    } catch (error) {
      state.reviewError = error.code || 'COMMENT_FAILED';
      renderReviewPanel();
      return null;
    }
  }

  async function submitReviewDecision(decision, note) {
    const normalized = decision === 'approved' ? 'approved' : (decision === 'changes_requested' ? 'changes_requested' : '');
    if (!normalized) return null;
    try {
      await ensureReviewSession();
      const payload = {
        decision: normalized,
        status: normalized,
        next_action: normalized === 'approved' ? 'deliver' : 'regenerate_version',
        note: String(note ?? document.getElementById('productionReviewComment')?.value ?? '').trim(),
        reviewer_id: 'production-page',
        ...reviewBinding(state.review.expectedVersion)
      };
      const result = await requestJson(`/api/asset-reviews/sessions/${encodeURIComponent(state.review.sessionId)}/approval`, {
        method: 'PUT',
        body: JSON.stringify(payload)
      });
      const session = result?.session || {};
      const approval = result?.approval || {};
      hydrateReview({
        session: { ...session, session_id: session.session_id || state.review.sessionId, review_id: session.review_id || state.review.reviewId, asset_id: session.asset_id || state.currentShot.asset_id, version_id: session.version_id || state.currentShot.version_id, version: session.version ?? state.currentShot.version },
        comments: state.review.comments,
        approvals: [...state.review.approvals, approval],
        delivery: state.review.delivery,
        data_status: result?.data_status || 'ok'
      });
      return result;
    } catch (error) {
      state.reviewError = error.code || 'REVIEW_DECISION_FAILED';
      renderReviewPanel();
      return null;
    }
  }

  // 2. 初始化与路由解析
  // allowFallback：项目读取失败时只回退一次，避免在坏数据上递归打转。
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
  function renderSceneCatalog() {
    syncEpisodeControls();
    const listContainer = document.getElementById('sceneCatalogList');
    const tagEl = document.getElementById('catalogEpisodeTag');
    if (!listContainer) return;
    const episodePills = document.getElementById('catalogEpisodePills');
    if (episodePills) {
      if (state.episodes.length) {
        episodePills.innerHTML = state.episodes.map(episode => `
            <button type="button" class="hw-btn btn-size-sm ${episode.id === state.activeEpisodeId ? 'engaged' : ''} font-mono cursor-pointer ep-pill-btn" data-production-episode="${esc(episode.id)}" aria-pressed="${episode.id === state.activeEpisodeId}" onclick="WorkbenchProduction.selectEpisodeTab('${esc(episode.id)}', this)">${esc(episode.code)}</button>
          `).join('');
      } else if (isProjectContextReady()) {
        const list = Array.isArray(state.projectPipelines) ? state.projectPipelines : [];
        episodePills.innerHTML = list.length
          ? list.map((item, idx) => {
              const pid = String(item?.pipeline_id || item?.id || '').trim();
              const code = `EP${String(idx + 1).padStart(2, '0')}`;
              const isSelected = pid === state.pipelineId;
              return `<button type="button" class="hw-btn btn-size-sm ${isSelected ? 'engaged' : ''} font-mono cursor-pointer ep-pill-btn" data-production-pipeline-pill="${esc(pid)}" aria-pressed="${isSelected}" onclick="WorkbenchProduction.openEpisode('${esc(pid)}', state.activeViewMode || 'S5')">${esc(code)}</button>`;
            }).join('')
          : '<span class="gw-type-body-sm font-mono" style="color: var(--text-muted, rgb(148 163 184));">暂无分集</span>';
      } else if (hasEpisodesLoadError()) {
        episodePills.innerHTML = '<span class="gw-type-body-sm font-mono text-amber-300" data-gw-degradation="error">分集列表读取失败，请重试加载</span>';
      } else {
        episodePills.innerHTML = notIntegratedMarkup('剧集数据未接入');
      }
    }
    if (!state.currentEpisode) {
      if (isProjectContextReady()) {
        if (tagEl) tagEl.textContent = state.pipelineId ? '0 镜' : '暂无分集';
        listContainer.innerHTML = '<div class="p-3 gw-type-body-sm font-mono" style="color: var(--text-muted, rgb(148 163 184));">在 S4 完成分镜设计后自动生成场次与镜头</div>';
      } else if (hasEpisodesLoadError()) {
        if (tagEl) tagEl.textContent = '读取失败';
        listContainer.innerHTML = episodesLoadErrorMarkup('场次与镜头读取失败');
      } else {
        if (tagEl) tagEl.textContent = '未接入';
        listContainer.innerHTML = notIntegratedMarkup('场次与镜头数据未接入');
      }
      window.lucide?.createIcons();
      return;
    }
    const focused = listContainer.contains(document.activeElement) ? document.activeElement : null;
    const focusShot = focused?.dataset.productionCatalogShot;
    const focusScene = focused?.dataset.productionCatalogScene;

    if (tagEl) {
      const epShotCount = Number(state.currentEpisode.totalShots);
      tagEl.textContent = `${state.currentEpisode.code} · ` +
        (Number.isFinite(epShotCount) && state.currentEpisode.totalShots !== null
          ? `${epShotCount} 镜`
          : '镜头数未接入');
    }

    const scenes = state.currentEpisode.scenes || [];
    if (scenes.length === 0) {
      listContainer.innerHTML = `
        <div class="bay-inset p-4 text-center text-slate-500 font-mono gw-type-body-sm rounded-xl">
          <i data-lucide="layers" class="w-6 h-6 mx-auto mb-1.5 text-slate-600"></i>
          <div>本剧集暂未配置场次</div>
        </div>
      `;
      window.lucide?.createIcons();
      return;
    }

    listContainer.innerHTML = scenes.map(sc => {
      const isCurrent = sc.id === state.activeSceneId;
      const isExpanded = sc.expanded !== false;

      // 状态徽章颜色与样式
      let statusBadgeClass = 'bg-white/10 text-slate-400 border border-white/10';
      if (sc.statusColor === 'champagne' || isCurrent) {
        statusBadgeClass = 'bg-[#dfc384]/20 text-[#dfc384] border border-[#dfc384]/40 font-bold';
      } else if (sc.statusColor === 'emerald') {
        statusBadgeClass = 'bg-emerald-500/15 text-emerald-400 border border-emerald-500/30';
      } else if (sc.statusColor === 'cyan') {
        statusBadgeClass = 'bg-cyan-500/15 text-cyan-400 border border-cyan-500/30';
      }

      // 场次内部镜头条目
      let shotsHtml = '';
      if (isExpanded && sc.shots && sc.shots.length > 0) {
        shotsHtml = `
          <div class="mt-2.5 pt-2 border-t border-white/5 space-y-1.5">
            ${sc.shots.map(sh => {
              const isShotActive = sh.id === state.activeShotId;
              let badgeColor = 'bg-slate-800 text-slate-400 border-slate-700';
              if (sh.status === 'OK') badgeColor = 'bg-emerald-500/20 text-emerald-400 border-emerald-500/40';
              else if (sh.status === 'EDIT') badgeColor = 'bg-[#dfc384]/25 text-[#dfc384] border-[#dfc384]/50 font-bold';
              else if (sh.status === 'SYNC') badgeColor = 'bg-cyan-500/20 text-cyan-300 border-cyan-500/40';
              else if (sh.status === 'WAIT') badgeColor = 'bg-slate-800 text-slate-500 border-slate-700';

              return `
                <div class="shot-row-item group flex items-center justify-between px-2 py-1.5 rounded-lg cursor-pointer transition ${isShotActive ? 'bg-[#dfc384]/15 border border-[#dfc384]/50 shadow-[0_0_8px_rgba(223,195,132,0.15)]' : 'bg-black/40 hover:bg-white/5 border border-white/5'}"
                     role="button" tabindex="0" data-production-catalog-shot="${esc(sh.id)}" aria-pressed="${isShotActive}" onkeydown="if(event.target===this&&(event.key==='Enter'||event.key===' ')){event.preventDefault();event.stopPropagation();this.click()}" onclick="event.stopPropagation(); WorkbenchProduction.selectCatalogShot('${sc.id}', '${sh.id}')">
                  <div class="flex items-center space-x-2 min-w-0">
                    <span class="gw-type-body-sm font-mono font-bold ${isShotActive ? 'text-[#dfc384]' : 'text-slate-400'} shrink-0">${esc(sh.code)}</span>
                    <span class="gw-type-body-sm text-slate-300 truncate">${esc(sh.type)} ${esc(sh.desc)}</span>
                  </div>
                  <span class="gw-type-body-sm font-mono px-1.5 py-0.5 rounded border shrink-0 ${badgeColor}">${esc(sh.status)}</span>
                </div>
              `;
            }).join('')}
          </div>
        `;
      }

      return `
        <!-- 场次卡片: ${sc.code} -->
        <div class="champagne-card p-2.5 transition relative cursor-pointer group ${isCurrent ? 'border-[#dfc384]/55 shadow-[0_0_12px_rgba(223,195,132,0.12)]' : 'border-white/5 hover:border-white/20'}"
             onclick="WorkbenchProduction.toggleSceneCard('${sc.id}')">
          <div class="flex items-start justify-between" role="button" tabindex="0" data-production-catalog-scene="${esc(sc.id)}" aria-pressed="${isCurrent}" aria-expanded="${isExpanded}" onkeydown="if(event.target===this&&(event.key==='Enter'||event.key===' ')){event.preventDefault();this.click()}">
            <div class="flex items-center space-x-1.5 min-w-0">
              <span class="gw-type-body-sm font-mono font-bold px-1.5 py-0.5 rounded bg-black/60 border border-white/10 text-slate-300 shrink-0">${esc(sc.code)}</span>
              <h4 class="gw-type-section text-slate-100 truncate">${esc(sc.name)}</h4>
            </div>
            <span class="gw-type-body-sm font-mono px-1.5 py-0.5 rounded shrink-0 ${statusBadgeClass}">${esc(sc.status)}</span>
          </div>

          <!-- 场次属性元数据 -->
          <div class="flex items-center space-x-3 mt-1.5 gw-type-body-sm font-mono text-slate-400">
            <span>${Number.isFinite(Number(sc.shotsCount)) && sc.shotsCount !== null && sc.shotsCount !== '' ? `${Number(sc.shotsCount)} 镜头` : '镜头数未接入'}</span>
            <span>·</span>
            <span>${(sc.duration === null || sc.duration === undefined || sc.duration === '') ? '时长未接入' : sc.duration}</span>
            <span>·</span>
            <span class="text-slate-300">${sc.tags || '常规场景'}</span>
          </div>

          <!-- 进度微型推子：真实渲染进度未接入，统一显式未接入（不画任何宽度） -->
          <div class="mt-2">
            <div class="hw-fader-track-horizontal w-full h-1">
              <div class="hw-fader-glow-bar" style="width: 0%;"></div>
            </div>
            <div class="gw-type-body-sm font-mono text-amber-300 mt-0.5" data-gw-degradation="not_integrated" title="本切片无真实场次渲染进度数据源">进度未接入</div>
          </div>

          ${shotsHtml}
        </div>
      `;
    }).join('');

    if (focusShot || focusScene) {
      [...listContainer.querySelectorAll('[data-production-catalog-shot], [data-production-catalog-scene]')]
        .find(button => focusShot ? button.dataset.productionCatalogShot === focusShot : button.dataset.productionCatalogScene === focusScene)?.focus();
    }
    window.lucide?.createIcons();
  }

  // 4. 切换场次卡片展开/激活
  function toggleSceneCard(scId) {
    if (!state.currentEpisode || !state.currentEpisode.scenes) return;
    state.currentEpisode.scenes.forEach(sc => {
      if (sc.id === scId) {
        sc.expanded = !sc.expanded;
        state.activeSceneId = sc.id;
        // 如果内部有镜头，默认激活其第一个
        if (sc.shots && sc.shots.length > 0) {
          selectCatalogShot(sc.id, sc.shots[0].id);
        }
      }
    });
    renderSceneCatalog();
  }

  // 5. 点击选中某个具体镜头，联动更新主视窗与右侧提示词/推子
  async function selectCatalogShot(scId, shId) {
    state.activeSceneId = scId;
    state.activeShotId = shId;

    let targetShot = null;
    let targetScene = null;

    if (state.currentEpisode && state.currentEpisode.scenes) {
      targetScene = state.currentEpisode.scenes.find(s => s.id === scId);
      if (targetScene && targetScene.shots) {
        targetShot = targetScene.shots.find(sh => sh.id === shId);
      }
    }

    if (targetShot) {
      bindCurrentShot({
        ...targetShot,
        id: targetShot.id,
        shot_id: targetShot.shot_id || targetShot.id,
        name: `${targetScene.code} · ${targetShot.code} ${targetShot.type} ${targetShot.desc}`,
        imageUrl: targetShot.imageUrl || targetShot.img || '',
        focal: targetShot.focal || 50,
        prompt: targetShot.prompt || ''
      });
    }

    renderSceneCatalog();
    if (targetShot) {
      await loadShotDetail(shId);
      await loadReviewForCurrentShot();
    }
    return state.currentShot;
  }

  // 6. 剧集分段标签切换 (EP01, EP02, EP03, EP04)
  function selectEpisodeTab(epId, btn) {
    if (!Array.isArray(state.episodes) || state.episodes.length === 0) return;
    state.activeEpisodeId = epId;
    const ep = state.episodes.find(e => e.id === epId) || state.episodes[0];
    state.currentEpisode = ep;

    if (btn && btn.parentElement) {
      btn.parentElement.querySelectorAll('button').forEach(b => {
        b.className = 'hw-btn btn-size-sm font-mono cursor-pointer ep-pill-btn';
        b.setAttribute('aria-pressed', 'false');
      });
      btn.className = 'hw-btn btn-size-sm engaged font-mono cursor-pointer ep-pill-btn';
      btn.setAttribute('aria-pressed', 'true');
    }

    if (ep.scenes && ep.scenes.length > 0) {
      state.activeSceneId = ep.scenes[0].id;
      if (ep.scenes[0].shots && ep.scenes[0].shots.length > 0) {
        selectCatalogShot(ep.scenes[0].id, ep.scenes[0].shots[0].id);
      }
    }

    renderSceneCatalog();
  }

  // 7. 监视器焦距元数据状态同步（仅同步真实镜头焦距按钮 aria-pressed，不做 CSS 假缩放）
  function setFocal(mm) {
    state.currentShot.focal = mm;
    document.querySelectorAll('[data-production-focal]').forEach(button => {
      const focalVal = Number(button.dataset.productionFocal ?? button.getAttribute('data-production-focal'));
      button.setAttribute('aria-pressed', String(focalVal === mm));
    });
  }

  // 8. 触发渲染生成
  // 当前页面只消费 T2 已登记的真实镜头；缺少工作流参数时明确阻塞，绝不显示演示进度。
  function triggerGenerate() {
    // 制片页的生成能力当前未接入真实 node_info_list，因此必须显式阻塞。
    const shot = state.currentShot || {};
    const errorCode = !state.pipelineId ? 'EPISODE_PIPELINE_NOT_FOUND'
      : (!shot.id ? 'SHOT_CONTEXT_NOT_FOUND' : (!shot.workflow_id ? 'WORKFLOW_CONTEXT_NOT_READY' : ''));
    if (errorCode) {
      state.currentShot = { ...shot, status: 'waiting', next_action: 'configure_executor', data_gaps: [errorCode] };
      resetReviewState('waiting', 'configure_executor', [errorCode]);
      renderReviewPanel();
      window.GWTopbarStatus?.announce?.(`镜头生成已阻塞：${errorCode}。未提交任务，也未伪造进度。`, { phase: 'done', tone: 'danger', durationMs: 5200 });
      return Promise.resolve(null);
    }
    // T2 的请求参数由工作流编辑器提供；制片页没有完整 node_info_list 时不猜测节点 schema。
    const message = '镜头生成参数未接入制片页：缺少真实 node_info_list，未提交任务，也未伪造进度。';
    state.currentShot = { ...shot, status: 'waiting', next_action: 'configure_executor', data_gaps: ['NODE_SCHEMA_REQUIRED'] };
    resetReviewState('waiting', 'configure_executor', ['NODE_SCHEMA_REQUIRED']);
    renderReviewPanel();
    window.GWTopbarStatus?.announce?.(message, { phase: 'done', tone: 'danger', durationMs: 5200 });
    return Promise.resolve(null);
  }

  // 9. 添加新场次：后端真实创建契约尚未接入，必须显式阻塞且保持本地状态不变。
  function addScene() {
    if (!state.currentEpisode) return blockProductionAction(
      'SCENE_CREATE_NOT_INTEGRATED',
      '场次创建尚未接入真实接口，未写入本地场次或镜头。'
    );
    return blockProductionAction(
      'SCENE_CREATE_NOT_INTEGRATED',
      '场次创建尚未接入真实接口，未写入本地场次或镜头。'
    );
  }

  function renderShots() {
    const track = document.getElementById('shotTrackList');
    if (!track) return;
    const displayShots = state.timelineClips.length ? state.timelineClips : state.shotList;
    if (!displayShots.length) {
      if (isProjectContextReady()) {
        track.innerHTML = '<div class="col-span-6 p-3 text-center gw-type-body-sm font-mono" style="color: var(--text-muted, rgb(148 163 184));">在 S4 完成分镜设计后自动生成场次与镜头</div>';
      } else if (hasEpisodesLoadError()) {
        track.innerHTML = `<div class="col-span-6">${episodesLoadErrorMarkup('镜头轨道读取失败')}</div>`;
      } else {
        track.innerHTML = notIntegratedMarkup('镜头数据未接入');
      }
      window.lucide?.createIcons();
      return;
    }

    track.innerHTML = displayShots.map((sh, index) => {
      const isTimeline = state.timelineClips.length > 0;
      const isActive = isTimeline ? index === state.activeTimelineIndex : sh.status === 'active';
      const camera = String(sh.camera || sh.shotType || sh.type || '').trim();
      const movement = String(sh.movement || '').trim();
      const label = [camera, movement].filter(Boolean).join(' · ');
      return `
        <div class="bay-inset p-1 rounded-lg cursor-pointer transition ${isActive ? 'border-2 border-[#dfc384]' : 'border border-white/5 hover:border-white/20'}"
             data-animatic-track="picture" data-timeline-index="${isTimeline ? index : ''}" data-timeline-active="${isActive}" aria-current="${isActive ? 'true' : 'false'}" onclick="${isTimeline ? `WorkbenchProduction.selectTimelineClip(${index})` : `WorkbenchProduction.selectShot('${esc(sh.id)}')`}">
          <div class="h-12 w-full rounded overflow-hidden mb-1 relative bg-black">
            ${sh.img ? `<img src="${esc(sh.img)}" class="w-full h-full object-cover" alt="${esc(sh.name || sh.id)}">` : '<div class="w-full h-full flex items-center justify-center text-slate-500">未接入</div>'}
            <span class="absolute bottom-0.5 right-0.5 gw-type-body-sm font-mono px-1 rounded bg-black/80 text-[#eddab3]">${esc(label || sh.type || '镜头')}</span>
          </div>
          <div class="flex items-center justify-between gw-type-body-sm font-mono">
            <span class="${isActive ? 'text-[#dfc384] font-bold' : 'text-slate-400'}">${esc(sh.code || sh.id)}</span>
            <span class="${sh.status === 'queued' ? 'text-amber-300' : 'text-slate-400'}"${sh.status === 'not_integrated' ? ' data-gw-degradation="not_integrated"' : ''}>${isTimeline ? `${timelineSeconds(sh.duration)}s` : (sh.status === 'queued' ? '排队' : (sh.status === 'not_integrated' ? '未接入' : esc(sh.status)))}</span>
          </div>
          <div class="mt-1 flex justify-end">
            <button type="button" class="gw-type-body-sm font-mono text-[#dfc384] hover:underline" data-canvas-refine-btn="S5" data-shot-id="${esc(sh.shot_id || sh.id)}" onclick="event.stopPropagation(); WorkbenchProduction.openInCanvas({ stageCode: 'S5', shotId: '${esc(sh.shot_id || sh.id)}', assetId: '${esc(sh.asset_id || '')}', canvasId: '${esc(sh.canvas_id || '')}' })">画布精修</button>
          </div>
        </div>
      `;
    }).join('');
  }

  function selectShot(shId) {
    if (state.timelineClips.length) {
      const index = state.timelineClips.findIndex(item => item.id === shId || item.shot_id === shId);
      if (index >= 0) return selectTimelineClip(index);
    }
    const target = state.shotList.find(item => item.id === shId);
    if (!target) return Promise.resolve(null);
    const sceneId = target.scene_id || state.activeSceneId;
    if (sceneId) return selectCatalogShot(sceneId, shId);
    bindCurrentShot(target);
    renderShots();
    return Promise.resolve(state.currentShot);
  }

  function selectEpisode(epId, el) {
    if (el && el.parentElement && el.parentElement.parentElement) {
      el.parentElement.parentElement.querySelectorAll('.tree-node-card').forEach(card => card.classList.remove('active'));
      el.classList.add('active');
    }
    selectEpisodeTab(epId);
  }

  function bindCurrentShot(shot) {
    if (!shot) return;
    state.currentShot = {
      id: shot.id || '',
      shot_id: shot.shot_id || shot.id || '',
      name: shot.name || '未命名镜头',
      imageUrl: shot.imageUrl || shot.img || '',
      focal: Number(shot.focal) || 50,
      prompt: shot.prompt || '',
      project_id: shot.project_id || state.projectId || '',
      entity_id: shot.entity_id || '',
      episode_id: shot.episode_id || state.activeEpisodeId || '',
      scene_id: shot.scene_id || state.activeSceneId || '',
      canvas_id: shot.canvas_id || '',
      job_id: shot.job_id || '',
      workflow_id: shot.workflow_id || '',
      target: shot.target || '',
      asset_id: shot.asset_id || '',
      version_id: shot.version_id || '',
      version: shot.version ?? null,
      media_type: shot.media_type || shot.previewType || '',
      camera: shot.camera || shot.shotType || shot.type || '',
      movement: shot.movement || shot.camera_movement || '',
      duration: shot.duration ?? null,
      at: shot.at ?? null,
      audio_url: timelineExplicitAudioSource(shot),
      overrides: shot.overrides && typeof shot.overrides === 'object' ? { ...shot.overrides } : {},
      status: String(shot.status || 'unknown').toLowerCase(),
      next_action: shot.next_action || nextActionForReview(String(shot.status || '').toLowerCase()),
      source: shot.source && typeof shot.source === 'object' ? { ...shot.source } : null,
      data_gaps: Array.isArray(shot.data_gaps) ? [...shot.data_gaps] : []
    };
    resetReviewState(state.currentShot.status, state.currentShot.next_action, state.currentShot.data_gaps);

    const titleEl = document.getElementById('currentShotTitle');
    if (titleEl) titleEl.textContent = state.currentShot.name;
    setShotStatusDotActive(Boolean(state.currentShot.id));

    const imgEl = document.getElementById('mainMonitorImage');
    if (imgEl) {
      if (state.currentShot.imageUrl) {
        imgEl.src = state.currentShot.imageUrl;
        imgEl.alt = state.currentShot.name;
        imgEl.style.display = 'block';
        imgEl.removeAttribute('data-gw-degradation');
        if (state.currentShot.asset_id) {
          imgEl.setAttribute('data-asset-id', state.currentShot.asset_id);
        } else {
          imgEl.removeAttribute('data-asset-id');
        }
        const monitorFrame = imgEl.parentElement;
        const emptyPlaceholder = monitorFrame?.querySelector?.('[data-production-empty-state]');
        if (emptyPlaceholder) {
          if (typeof emptyPlaceholder.remove === 'function') {
            emptyPlaceholder.remove();
          } else if (emptyPlaceholder.parentElement) {
            emptyPlaceholder.parentElement.removeChild(emptyPlaceholder);
          }
        }
      } else {
        imgEl.removeAttribute('src');
        imgEl.style.display = 'none';
        imgEl.setAttribute('data-gw-degradation', 'not_integrated');
        imgEl.alt = '镜头预览未接入';
        const monitorFrame = imgEl.parentElement;
        if (monitorFrame && !monitorFrame.querySelector('[data-production-empty-state]')) {
          monitorFrame.insertAdjacentHTML('beforeend', `<div data-production-empty-state>${notIntegratedMarkup('镜头预览未接入')}</div>`);
        }
      }
    }

    const promptInput = document.getElementById('shotPromptInput');
    if (promptInput) {
      promptInput.value = state.currentShot.prompt;
    }

    setFocal(state.currentShot.focal);
    renderTimelineLutPanel();
    renderReviewPanel();
  }

  function bindProductionContext(data) {
    if (!data) return;
    if (data.pipeline) {
      bindPipelineContext(data.pipeline);
    }
    if (data.project) {
      const proj = data.project;
      state.projectId = proj.project_id || proj.id || state.projectId;
      state.projectName = proj.name || state.projectName;
      if (state.projectId) localStorage.setItem('workspace_project_id', state.projectId);
      const title = document.getElementById('currentProjectDisplayTitle');
      if (title) {
        const cleanName = state.projectName.replace(/^《+|》+$/g, '').trim();
        title.textContent = `《${cleanName}》· 剧集制片`;
      }
      updateNavLinks(state.projectId);
    }
    if (Array.isArray(data.episodes)) {
      state.episodes = data.episodes.map(normalizeEpisode).filter(Boolean);
      state.currentEpisode = state.episodes[0] || null;
      state.activeEpisodeId = state.currentEpisode?.id || '';
      renderSceneCatalog();
      renderContextBus();
    }
    if (Array.isArray(data.shots)) {
      state.shotList = data.shots.map(item => normalizeShot(item)).filter(Boolean);
      renderShots();
    }
    if (data.currentShot) {
      bindCurrentShot(data.currentShot);
    }
    window.lucide?.createIcons();
  }

  async function reloadBus() {
    if (!isProductionPageMounted()) return false;
    const gen = state.lifecycleGen;
    const ok = await initRouting();
    if (!isGenerationAlive(gen)) return false;
    renderSceneCatalog();
    renderShots();
    if (hasEpisodesLoadError()) {
      renderEpisodesLoadErrorState();
      renderL0Overview();
    } else if (isProjectContextReady() && !state.shotList.length && !state.timelineClips.length) {
      renderEmptyShotsGuidance();
    }
    window.lucide?.createIcons();
    return ok;
  }

  // =========================================================================
  // QIN-785: S5 动态样片/I2V、S6 母带导出真接线与 S3～S5 ↔ 智能画布双向穿透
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

  async function generateAnimatic(options = {}) {
    const pipelineId = String(state.pipelineId || '').trim();
    if (!pipelineId || state.animaticInFlight) return null;
    const reqSeq = ++state.animaticReqSeq;
    state.animaticInFlight = true;
    state.animaticError = '';
    renderS5S6Panels();

    const policySelect = document.getElementById('animaticFallbackPolicySelect');
    const audioFallbackPolicy = String(options.audio_fallback_policy || policySelect?.value || 'degrade_silent').trim();
    const payload = { audio_fallback_policy: audioFallbackPolicy };
    if (Array.isArray(options.shots) && options.shots.length) {
      payload.shots = options.shots;
    } else if (!state.timelineClips.length) {
      const s4Shots = extractS4Shots();
      if (s4Shots.length) {
        payload.shots = s4Shots.map((s, idx) => {
          const sid = String(s.shot_id || s.id || `SC01_SH${String(idx + 1).padStart(3, '0')}`).trim();
          const vis = String(s.visual_asset_id || s.asset_id || `s4-frame-${sid}`).trim();
          const dur = Number(s.fallback_duration || s.duration || s.duration_sec || 3);
          const item = {
            shot_id: sid,
            visual_asset_id: vis,
            fallback_duration: Number.isFinite(dur) && dur > 0 ? dur : 3
          };
          if (s.audio_asset_id) item.audio_asset_id = String(s.audio_asset_id).trim();
          if (s.audio_duration != null) item.audio_duration = s.audio_duration;
          if (s.subtitle_vtt) item.subtitle_vtt = String(s.subtitle_vtt);
          if (s.canvas_id) item.canvas_id = String(s.canvas_id).trim();
          if (s.entity_id) item.entity_id = String(s.entity_id).trim();
          return item;
        });
      }
    }
    const currentVersion = Number(state.timelineManifest?.version || 0);
    if (Number.isInteger(currentVersion) && currentVersion >= 1) {
      payload.expected_version = currentVersion;
    }

    try {
      const result = await requestJson(`/api/episode-pipelines/${encodeURIComponent(pipelineId)}/animatic`, {
        method: 'POST',
        body: JSON.stringify(payload)
      });
      if (reqSeq !== state.animaticReqSeq || state.pipelineId !== pipelineId) return null;
      state.animaticError = '';
      state.animaticLastMeta = {
        audio_mode: result?.audio_mode || 'standard',
        total_duration: result?.total_duration ?? 0,
        locked_durations: result?.locked_durations || {},
        degraded_shots: Array.isArray(result?.degraded_shots) ? result.degraded_shots : []
      };
      if (result?.timeline_manifest) {
        state.timelineManifest = result.timeline_manifest;
      }
      await loadTimelineManifest(pipelineId);
      renderShots();
      renderViewVisibility();
      return result;
    } catch (error) {
      if (reqSeq !== state.animaticReqSeq || state.pipelineId !== pipelineId) return null;
      const err = extractStructuredError(error, '动态样片生成失败');
      state.animaticError = err.text;
      return null;
    } finally {
      if (reqSeq === state.animaticReqSeq && state.pipelineId === pipelineId) {
        state.animaticInFlight = false;
        renderS5S6Panels();
      }
    }
  }

  async function confirmPaidGeneration(message) {
    if (window.WorkbenchChatConfirm && typeof window.WorkbenchChatConfirm.confirmSend === 'function') {
      return Boolean(await window.WorkbenchChatConfirm.confirmSend({ message }));
    }
    return true;
  }

  function scheduleS5Poll(key, delayMs, fn) {
    if (!isProductionPageMounted()) return;
    if (state.s5PollTimers.has(key)) {
      clearTimeout(state.s5PollTimers.get(key));
    }
    const gen = state.lifecycleGen;
    function runPollTick() {
      state.s5PollTimers.delete(key);
      if (!isGenerationAlive(gen)) return;
      fn();
    }
    const timerId = setTimeout(runPollTick, delayMs);
    state.s5PollTimers.set(key, timerId);
  }

  async function pollSingleShotStatus(pipelineId, shotId, pollGen, intervalMs = 1500) {
    if (!isProductionPageMounted() || pollGen !== state.s5PollGeneration || state.pipelineId !== pipelineId) return null;
    const gen = state.lifecycleGen;
    try {
      const result = await requestJson(`/api/episode-pipelines/${encodeURIComponent(pipelineId)}/shots/${encodeURIComponent(shotId)}`);
      if (!isGenerationAlive(gen) || pollGen !== state.s5PollGeneration || state.pipelineId !== pipelineId) return null;
      const shot = result?.shot || {};
      const st = String(shot.status || 'unknown').toLowerCase();
      state.s5TaskStatusText = `单镜 ${shotId}：${st}${shot.job_id ? ` (${shot.job_id})` : ''}`;
      if (TERMINAL_TASK_STATUSES.has(st)) {
        delete state.shotGenInFlight[shotId];
        await loadTimelineManifest(pipelineId);
        if (state.activeShotId === shotId) await loadShotDetail(shotId);
        renderShots();
        renderS5S6Panels();
        return result;
      }
      renderS5S6Panels();
      scheduleS5Poll(`shot:${shotId}`, intervalMs, () => {
        pollSingleShotStatus(pipelineId, shotId, pollGen, intervalMs);
      });
      return result;
    } catch (error) {
      if (pollGen !== state.s5PollGeneration || state.pipelineId !== pipelineId) return null;
      delete state.shotGenInFlight[shotId];
      const err = extractStructuredError(error, '轮询镜头状态失败');
      state.s5TaskStatusText = `单镜轮询异常：${err.text}`;
      renderS5S6Panels();
      return null;
    }
  }

  async function submitSingleShotGenerate(options = {}) {
    const pipelineId = String(state.pipelineId || '').trim();
    const shot = state.currentShot || {};
    const shotId = String(options.shot_id || shot.shot_id || shot.id || '').trim();
    if (!pipelineId || !shotId) {
      state.s5TaskStatusText = '缺少分集或镜头上下文，未提交单镜生成';
      renderS5S6Panels();
      return null;
    }
    if (state.shotGenInFlight[shotId]) return null;

    const promptInput = document.getElementById('shotPromptInput');
    const negInput = document.getElementById('shotNegativeInput');
    const prompt = String(options.prompt ?? promptInput?.value ?? shot.prompt ?? '').trim();
    const negativePrompt = String(options.negative_prompt ?? negInput?.value ?? '').trim();
    if (!prompt) {
      state.s5TaskStatusText = '请先填写镜头正向视觉提示词';
      renderS5S6Panels();
      return null;
    }

    const confirmed = await confirmPaidGeneration(
      `即将为镜头 ${shotId} 提交真实工作流生成任务，可能产生算力/模型费用；本次不会自动重试。是否继续？`
    );
    if (!confirmed) {
      state.s5TaskStatusText = '已取消单镜生成提交';
      renderS5S6Panels();
      return null;
    }

    state.shotGenInFlight[shotId] = true;
    state.s5TaskStatusText = `正在提交单镜 ${shotId} 生成…`;
    renderS5S6Panels();
    const idempotencyKey = nextIdempotencyKey('shot', shotId);
    const pollGen = state.s5PollGeneration;

    try {
      const payload = {
        prompt,
        negative_prompt: negativePrompt,
        source_context: {
          project_id: state.projectId || '',
          pipeline_id: pipelineId,
          episode_id: String(state.activeEpisodeId || shot.episode_id || state.pipeline?.episode_id || pipelineId || '').trim(),
          shot_id: shotId
        }
      };
      if (options.workflow_id || shot.workflow_id) payload.workflow_id = options.workflow_id || shot.workflow_id;
      if (Array.isArray(options.node_info_list)) payload.node_info_list = options.node_info_list;

      const result = await requestJson(`/api/episode-pipelines/${encodeURIComponent(pipelineId)}/shots/${encodeURIComponent(shotId)}/generate`, {
        method: 'POST',
        headers: { 'Idempotency-Key': idempotencyKey },
        body: JSON.stringify(payload)
      });
      if (pollGen !== state.s5PollGeneration || state.pipelineId !== pipelineId) {
        return null;
      }
      const createdShot = result?.shot || {};
      const st = String(createdShot.status || 'queued').toLowerCase();
      state.s5TaskStatusText = `单镜 ${shotId} 已提交：${st}${createdShot.job_id ? ` (${createdShot.job_id})` : ''}`;
      if (TERMINAL_TASK_STATUSES.has(st)) {
        delete state.shotGenInFlight[shotId];
        await loadTimelineManifest(pipelineId);
        renderShots();
      } else {
        const pollMs = Number(options.pollIntervalMs || 1500);
        scheduleS5Poll(`shot:${shotId}`, pollMs, () => {
          pollSingleShotStatus(pipelineId, shotId, pollGen, pollMs);
        });
      }
      renderS5S6Panels();
      return result;
    } catch (error) {
      if (pollGen !== state.s5PollGeneration || state.pipelineId !== pipelineId) return null;
      delete state.shotGenInFlight[shotId];
      const err = extractStructuredError(error, '单镜生成提交失败');
      state.s5TaskStatusText = `单镜提交失败：${err.text}`;
      renderS5S6Panels();
      return null;
    }
  }

  async function pollVideoTaskStatus(pipelineId, shotId, jobId, pollGen, intervalMs = 1500) {
    if (pollGen !== state.s5PollGeneration || state.pipelineId !== pipelineId) return null;
    try {
      const result = await requestJson(`/api/video-tasks/${encodeURIComponent(jobId)}`);
      if (pollGen !== state.s5PollGeneration || state.pipelineId !== pipelineId) return null;
      const st = String(result?.status || 'unknown').toLowerCase();
      state.s5TaskStatusText = `I2V 任务 ${jobId}：${st}`;
      const existingIdx = state.s5VideoTasks.findIndex(item => item.job_id === jobId);
      if (existingIdx >= 0) {
        state.s5VideoTasks[existingIdx] = { ...state.s5VideoTasks[existingIdx], ...result };
      } else {
        state.s5VideoTasks = [result, ...state.s5VideoTasks];
      }
      if (TERMINAL_TASK_STATUSES.has(st)) {
        delete state.i2vInFlight[shotId];
        await loadTimelineManifest(pipelineId);
        renderShots();
        renderS5S6Panels();
        return result;
      }
      renderS5S6Panels();
      scheduleS5Poll(`i2v:${jobId}`, intervalMs, () => {
        pollVideoTaskStatus(pipelineId, shotId, jobId, pollGen, intervalMs);
      });
      return result;
    } catch (error) {
      if (pollGen !== state.s5PollGeneration || state.pipelineId !== pipelineId) return null;
      delete state.i2vInFlight[shotId];
      const err = extractStructuredError(error, '轮询 I2V 任务失败');
      state.s5TaskStatusText = `I2V 轮询异常：${err.text}`;
      renderS5S6Panels();
      return null;
    }
  }

  async function submitI2vVideoTask(options = {}) {
    const pipelineId = String(state.pipelineId || '').trim();
    const shot = state.currentShot || {};
    const shotId = String(options.shot_id || shot.shot_id || shot.id || 'default').trim();
    if (!pipelineId || state.i2vInFlight[shotId]) return null;

    const selectEl = document.getElementById('s5VideoModelSelect');
    const selectedVal = String(options.modelValue || selectEl?.value || '').trim();
    const matchedOpt = state.videoModelOptions.find(opt => opt.value === selectedVal) || null;
    if (!matchedOpt) {
      state.s5TaskStatusText = '未配置可用视频模型，无法提交 I2V';
      renderS5S6Panels();
      return null;
    }

    const promptInput = document.getElementById('shotPromptInput');
    const prompt = String(options.prompt || promptInput?.value || shot.prompt || '').trim();
    if (!prompt) {
      state.s5TaskStatusText = '请先填写镜头正向视觉提示词';
      renderS5S6Panels();
      return null;
    }

    const durationInput = document.getElementById('s5DurationInput');
    const duration = Number(options.duration ?? durationInput?.value ?? shot.duration ?? 4);
    if (!Number.isFinite(duration) || duration <= 0 || duration > 120) {
      state.s5TaskStatusText = '目标时长必须大于 0 且不超过 120 秒';
      renderS5S6Panels();
      return null;
    }

    const aspectSelect = document.getElementById('s5AspectRatioSelect');
    const aspectRatio = String(options.aspect_ratio || aspectSelect?.value || '16:9').trim();
    if (!VALID_ASPECT_RATIOS.has(aspectRatio)) {
      state.s5TaskStatusText = '画面比例仅支持 16:9、9:16 或 1:1';
      renderS5S6Panels();
      return null;
    }

    const productionContext = options.production_context || resolveCurrentI2vBinding();
    if (!productionContext.project_id || !productionContext.canvas_id || !productionContext.entity_id) {
      state.s5TaskStatusText = '当前镜头尚未绑定有效画布/实体上下文，请先在画布中精修绑定';
      renderS5S6Panels();
      return null;
    }

    const confirmed = await confirmPaidGeneration(
      `即将向已配置视频模型 ${matchedOpt.provider_name} / ${matchedOpt.model} 提交 I2V 任务（${duration}s · ${aspectRatio}），可能产生费用；本次不会自动重试。是否继续？`
    );
    if (!confirmed) {
      state.s5TaskStatusText = '已取消 I2V 视频生成提交';
      renderS5S6Panels();
      return null;
    }

    state.i2vInFlight[shotId] = true;
    state.s5TaskStatusText = `正在提交 I2V 视频任务（${matchedOpt.model}）…`;
    renderS5S6Panels();
    const idempotencyKey = nextIdempotencyKey('i2v', shotId);
    const pollGen = state.s5PollGeneration;

    // 严格 6 字段，遵守 gw/video_tasks/models.py VideoGenerationRequest extra="forbid"
    const payload = {
      prompt,
      provider_id: matchedOpt.provider_id,
      model: matchedOpt.model,
      duration,
      aspect_ratio: aspectRatio,
      production_context: {
        project_id: productionContext.project_id,
        canvas_id: productionContext.canvas_id,
        entity_id: productionContext.entity_id
      }
    };

    try {
      const result = await requestJson('/api/video-tasks', {
        method: 'POST',
        headers: { 'Idempotency-Key': idempotencyKey },
        body: JSON.stringify(payload)
      });
      if (pollGen !== state.s5PollGeneration || state.pipelineId !== pipelineId) {
        return null;
      }
      const jobId = String(result?.job_id || '').trim();
      const st = String(result?.status || 'queued').toLowerCase();
      state.s5TaskStatusText = `I2V 任务已入队：${jobId || 'pending'} (${st})`;
      if (jobId) {
        state.s5VideoTasks = [result, ...state.s5VideoTasks.filter(item => item.job_id !== jobId)];
      }
      if (!jobId || TERMINAL_TASK_STATUSES.has(st)) {
        delete state.i2vInFlight[shotId];
        await loadTimelineManifest(pipelineId);
        renderShots();
      } else {
        const pollMs = Number(options.pollIntervalMs || 1500);
        scheduleS5Poll(`i2v:${jobId}`, pollMs, () => {
          pollVideoTaskStatus(pipelineId, shotId, jobId, pollGen, pollMs);
        });
      }
      renderS5S6Panels();
      return result;
    } catch (error) {
      if (pollGen !== state.s5PollGeneration || state.pipelineId !== pipelineId) return null;
      delete state.i2vInFlight[shotId];
      const err = extractStructuredError(error, 'I2V 提交失败');
      state.s5TaskStatusText = `I2V 提交失败：${err.text}`;
      renderS5S6Panels();
      return null;
    }
  }

  function collectEpisodeEntityScope() {
    const scope = new Set();
    const pushId = val => {
      const s = String(val || '').trim();
      if (s) scope.add(s);
    };
    const addShotLike = item => {
      if (!item || typeof item !== 'object') return;
      pushId(item.entity_id);
      pushId(item.shot_id);
      pushId(item.id);
      pushId(item.asset_id);
    };
    (state.shotList || []).forEach(addShotLike);
    (state.timelineClips || []).forEach(addShotLike);
    extractS4Shots().forEach(addShotLike);
    const rawPipeShots = state.pipeline?.shots;
    if (Array.isArray(rawPipeShots)) {
      rawPipeShots.forEach(addShotLike);
    } else if (rawPipeShots && typeof rawPipeShots === 'object') {
      Object.values(rawPipeShots).forEach(addShotLike);
    }
    return scope;
  }

  async function loadVideoTasksColdRead(options = {}) {
    const pid = String(state.projectId || '').trim();
    const pipelineId = String(state.pipelineId || '').trim();
    if (!pid || !pipelineId) return [];
    const gen = state.s5PollGeneration;
    try {
      const payload = await requestJson('/api/video-tasks?limit=50');
      if (gen !== state.s5PollGeneration || state.pipelineId !== pipelineId) return [];
      const rawJobs = Array.isArray(payload?.items) ? payload.items
        : (Array.isArray(payload?.jobs) ? payload.jobs
          : (Array.isArray(payload?.tasks) ? payload.tasks : (Array.isArray(payload) ? payload : [])));
      const episodeEntities = collectEpisodeEntityScope();
      state.s5VideoTasks = rawJobs.filter(job => {
        if (!job || typeof job !== 'object') return false;
        const jobPid = String(job.project_id || job?.production_context?.project_id || '').trim();
        if (jobPid && jobPid !== pid) return false;
        const jobPipeId = String(job.pipeline_id || job?.production_context?.pipeline_id || '').trim();
        if (jobPipeId && jobPipeId !== pipelineId) return false;
        const jobEntity = String(job.entity_id || job?.production_context?.entity_id || job.shot_id || '').trim();
        if (episodeEntities.size > 0) {
          if (jobEntity && !episodeEntities.has(jobEntity)) return false;
        } else if (jobEntity) {
          return false;
        }
        return true;
      });
      // 对冷读恢复到的非终态任务恢复轮询（受 s5PollGeneration 守卫，离开页面自动清理）
      const pollMs = Number(options.pollIntervalMs || 1500);
      state.s5VideoTasks.forEach(job => {
        const jobId = String(job.job_id || '').trim();
        const st = String(job.status || '').toLowerCase();
        if (!jobId || TERMINAL_TASK_STATUSES.has(st)) return;
        const shotId = String(job.entity_id || job.shot_id || state.currentShot?.shot_id || 'default').trim();
        if (!state.s5PollTimers.has(`i2v:${jobId}`) || options.pollIntervalMs) {
          scheduleS5Poll(`i2v:${jobId}`, pollMs, () => {
            pollVideoTaskStatus(pipelineId, shotId, jobId, gen, pollMs);
          });
        }
      });
      renderS5S6Panels();
      return state.s5VideoTasks;
    } catch (_) {
      return [];
    }
  }

  async function loadLatestExportColdRead() {
    const pid = String(state.projectId || '').trim();
    const pipelineId = String(state.pipelineId || '').trim();
    if (!pid || !pipelineId) return null;
    const reqSeq = ++state.exportReqSeq;
    try {
      const payload = await requestJson(`/api/asset-registry/assets?project_id=${encodeURIComponent(pid)}&kind=video&limit=50`);
      if (reqSeq !== state.exportReqSeq || state.pipelineId !== pipelineId) return null;
      const items = Array.isArray(payload?.assets) ? payload.assets : [];
      const matched = items.find(item => {
        const meta = item?.metadata && typeof item.metadata === 'object' ? item.metadata : {};
        return meta.source === 'master_export' && String(meta.pipeline_id || '') === pipelineId;
      });
      if (matched) {
        state.s6LastExport = {
          pipeline_id: pipelineId,
          project_id: pid,
          asset_id: matched.asset_id,
          output: matched.display_path || matched.name || 'master.mp4',
          bytes: matched.size_bytes ?? 0,
          duration_seconds: matched.duration ?? 0,
          encoder: matched.metadata?.encoder || ''
        };
        renderS5S6Panels();
      }
      return state.s6LastExport;
    } catch (_) {
      return null;
    }
  }

  async function exportMasterVideo(options = {}) {
    const pipelineId = String(state.pipelineId || '').trim();
    if (!pipelineId || state.exportInFlight[pipelineId]) return null;
    const reqSeq = ++state.exportReqSeq;
    state.exportInFlight[pipelineId] = true;
    state.s6ExportError = '';
    renderS5S6Panels();

    const hwCheck = document.getElementById('s6ExportHwAccel');
    const useHw = typeof options.use_hardware_acceleration === 'boolean'
      ? options.use_hardware_acceleration
      : Boolean(hwCheck ? hwCheck.checked : true);
    // 不传 project_id 覆盖服务端真源（对齐 gw/api/routes_export.py:119-165）
    const payload = { use_hardware_acceleration: useHw };
    const epCode = String(options.episode_code || state.pipeline?.episode_code || '').trim();
    if (epCode) payload.episode_code = epCode;

    try {
      const result = await requestJson(`/api/episode-pipelines/${encodeURIComponent(pipelineId)}/export`, {
        method: 'POST',
        body: JSON.stringify(payload)
      });
      if (reqSeq !== state.exportReqSeq || state.pipelineId !== pipelineId) return null;
      state.s6LastExport = result;
      state.s6ExportError = '';
      renderS5S6Panels();
      return result;
    } catch (error) {
      if (reqSeq !== state.exportReqSeq || state.pipelineId !== pipelineId) return null;
      const err = extractStructuredError(error, '母带导出失败，请检查时间线片段与本地 FFmpeg 环境');
      state.s6ExportError = err.text;
      renderS5S6Panels();
      return null;
    } finally {
      delete state.exportInFlight[pipelineId];
      renderS5S6Panels();
    }
  }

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

  // QIN-765：向全站统一上下文总线注册制片页场景读取器（单一真源）。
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
