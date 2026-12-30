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
  if (typeof Workspace === 'undefined' || !Workspace) return;

  const root = typeof window !== 'undefined' ? window : globalThis;
  const mods = (root.GW && root.GW.internal && root.GW.internal.episodeModules) || {};
  const ctx = {};
  if (mods.state) Object.assign(ctx, mods.state(ctx));
  if (mods.prompts) Object.assign(ctx, mods.prompts(ctx));
  if (mods.assetsActions) Object.assign(ctx, mods.assetsActions(ctx));
  if (mods.stageSync) Object.assign(ctx, mods.stageSync(ctx));
  if (mods.scriptView) Object.assign(ctx, mods.scriptView(ctx));
  if (mods.assetsView) Object.assign(ctx, mods.assetsView(ctx));
  if (mods.storyboardCards) Object.assign(ctx, mods.storyboardCards(ctx));
  if (mods.storyboardView) Object.assign(ctx, mods.storyboardView(ctx));
  if (mods.storyboardActions) Object.assign(ctx, mods.storyboardActions(ctx));
  if (mods.videoView) Object.assign(ctx, mods.videoView(ctx));
  if (mods.loader) Object.assign(ctx, mods.loader(ctx));
  if (mods.scriptActions) Object.assign(ctx, mods.scriptActions(ctx));
  if (mods.videoContext) Object.assign(ctx, mods.videoContext(ctx));
  if (mods.videoActions) Object.assign(ctx, mods.videoActions(ctx));
  if (mods.chatLock) Object.assign(ctx, mods.chatLock(ctx));
  if (mods.stagePersist) Object.assign(ctx, mods.stagePersist(ctx));
  if (mods.assetsExtract) Object.assign(ctx, mods.assetsExtract(ctx));

  const { SCRIPT_DURATIONS, SCRIPT_GENRES, SCRIPT_MODES, SCRIPT_PACINGS, SCRIPT_STYLES, STAGES, dateTime, params } = ctx;
  const actionMessage = (...a) => ctx.actionMessage(...a);
  const activateVideoContext = (...a) => ctx.activateVideoContext(...a);
  const adoptBackendScript = (...a) => ctx.adoptBackendScript(...a);
  const assetGenerate = (...a) => ctx.assetGenerate(...a);
  const batchGenerateAssets = (...a) => ctx.batchGenerateAssets(...a);
  const cancelChatAction = (...a) => ctx.cancelChatAction(...a);
  const cancelVideoExport = (...a) => ctx.cancelVideoExport(...a);
  const cancelVideoTask = (...a) => ctx.cancelVideoTask(...a);
  const changeVideoContextCanvas = (...a) => ctx.changeVideoContextCanvas(...a);
  const changeVideoContextEntity = (...a) => ctx.changeVideoContextEntity(...a);
  const closeAssetDialog = (...a) => ctx.closeAssetDialog(...a);
  const closeCreate = (...a) => ctx.closeCreate(...a);
  const completeStoryboard = (...a) => ctx.completeStoryboard(...a);
  const completeVideoScript = (...a) => ctx.completeVideoScript(...a);
  const confirmScriptAndNext = (...a) => ctx.confirmScriptAndNext(...a);
  const create = (...a) => ctx.create(...a);
  const currentPipeline = (...a) => ctx.currentPipeline(...a);
  const generateAssets = (...a) => ctx.generateAssets(...a);
  const generateOutline = (...a) => ctx.generateOutline(...a);
  const generateScript = (...a) => ctx.generateScript(...a);
  const generateVideo = (...a) => ctx.generateVideo(...a);
  const generateVideoExport = (...a) => ctx.generateVideoExport(...a);
  const generateVideoScripts = (...a) => ctx.generateVideoScripts(...a);
  const handleChatActionClick = (...a) => ctx.handleChatActionClick(...a);
  const invalidateAssetImageRuns = (...a) => ctx.invalidateAssetImageRuns(...a);
  const load = (...a) => ctx.load(...a);
  const loadPipelines = (...a) => ctx.loadPipelines(...a);
  const localData = (...a) => ctx.localData(...a);
  const openAssetDetail = (...a) => ctx.openAssetDetail(...a);
  const openAssetImage = (...a) => ctx.openAssetImage(...a);
  const openCreate = (...a) => ctx.openCreate(...a);
  const pipelineFor = (...a) => ctx.pipelineFor(...a);
  const postStageSummaryToParent = (...a) => ctx.postStageSummaryToParent(...a);
  const q = (...a) => ctx.q(...a);
  const refreshVideoIdentity = (...a) => ctx.refreshVideoIdentity(...a);
  const render = (...a) => ctx.render(...a);
  const resolveStageVersion = (...a) => ctx.resolveStageVersion(...a);
  const resumeVideoPolls = (...a) => ctx.resumeVideoPolls(...a);
  const saveAssetDetail = (...a) => ctx.saveAssetDetail(...a);
  const saveScriptVersion = (...a) => ctx.saveScriptVersion(...a);
  const saveStageContent = (...a) => ctx.saveStageContent(...a);
  const scriptMode = (...a) => ctx.scriptMode(...a);
  const state = ctx.state;
  const stopStage = (...a) => ctx.stopStage(...a);
  const stopVideoPolls = (...a) => ctx.stopVideoPolls(...a);
  const syncAuraScope = (...a) => ctx.syncAuraScope(...a);
  const syncLocalScriptToBackend = (...a) => ctx.syncLocalScriptToBackend(...a);
  const toast = (...a) => ctx.toast(...a);
  const updateInputData = (...a) => ctx.updateInputData(...a);
  const writeWorkspace = (...a) => ctx.writeWorkspace(...a);

  function applyEmbeddedTheme(theme) {
    const normalized = theme === 'light' ? 'light' : 'dark';
    const isDark = normalized === 'dark';
    const rootEl = document.documentElement;
    if (!rootEl) return;
    rootEl.setAttribute('data-theme', normalized);
    rootEl.classList.toggle('studio-theme-dark', isDark);
    rootEl.classList.toggle('theme-dark', isDark);
    rootEl.classList.toggle('theme-light', !isDark);
  }
  function stepToStageCode(step) {
    if (step === 'assets') return 'S3';
    if (step === 'video' || step === 'audio_compose') return 'S4';
    return 'S2';
  }
  function syncStepParam(key) { const url = new URL(window.location.href); url.searchParams.set('step', key); history.replaceState(history.state, '', url); }
  function switchStep(key, options = {}) {
    const step = STAGES.some(item => item.key === key) ? key : 'script';
    state.activeStep = step;
    syncStepParam(step);
    render();
    q(`#episodeStepNav [data-step="${CSS.escape(state.activeStep)}"]`)?.focus();
    if (!options?.silentParent) {
      postStageSummaryToParent(step);
    }
  }
  Object.assign(ctx, { applyEmbeddedTheme, stepToStageCode, syncStepParam, switchStep });

  document.addEventListener('visibilitychange', () => { if (document.hidden) stopVideoPolls(); else resumeVideoPolls(); });
  window.addEventListener('pagehide', () => { stopVideoPolls(); invalidateAssetImageRuns(); });
  window.addEventListener('pageshow', () => { resumeVideoPolls(); void refreshVideoIdentity(); });
  window.addEventListener('focus', () => { void refreshVideoIdentity(); });
  window.addEventListener('storage', () => { void refreshVideoIdentity(); });
  window.switchStep = switchStep;
  window.GWEpisodePipeline = {
    switchStep,
    saveStageContent,
    setPipelines(list, selectedId) {
      state.pipelines = Array.isArray(list) ? list : [];
      state.selectedPipelineId = String(selectedId || state.pipelines[0]?.pipeline_id || '');
      state.selected = state.pipelines.find(item => String(item?.pipeline_id || '') === state.selectedPipelineId) || state.pipelines[0] || null;
    },
    getState: () => ({ activeStep: state.activeStep, selectedPipelineId: state.selectedPipelineId, projectId: state.projectId })
  };
  window.addEventListener('message', event => {
    if (window.location?.origin && window.location.origin !== 'null' && event.origin && event.origin !== window.location.origin) {
      return;
    }
    const data = event.data;
    if (!data || typeof data !== 'object') return;
    if (data.type === 'gw:theme-sync' && data.theme) {
      applyEmbeddedTheme(data.theme);
      return;
    }
    if (data.type === 'gw:production-sync-stage') {
      if (data.theme) applyEmbeddedTheme(data.theme);
      if (data.projectId && String(data.projectId) !== String(state.projectId || '')) {
        state.projectId = String(data.projectId);
      }
      if (data.pipelineId && String(data.pipelineId) !== String(state.selectedPipelineId || '')) {
        state.selectedPipelineId = String(data.pipelineId);
        const found = state.pipelines.find(item => String(item.pipeline_id || '') === state.selectedPipelineId);
        if (found) state.selected = found;
      }
      if (data.step) {
        switchStep(data.step, { silentParent: true });
      } else {
        render();
      }
      const incomingVersion = Number(data.version || 0);
      const localVersion = resolveStageVersion(currentPipeline(), state.activeStep, stepToStageCode(state.activeStep));
      if (incomingVersion > localVersion && typeof loadPipelines === 'function') {
        loadPipelines({ silent: true }).catch(() => {});
      }
      return;
    }
    if (data.type === 'navigate-step' && data.step) {
      switchStep(data.step, { silentParent: true });
    }
  });
  window.addEventListener('popstate', () => {
    const params = new URLSearchParams(window.location.search);
    const step = params.get('step');
    if (step && step !== state.activeStep) {
      state.activeStep = STAGES.some(item => item.key === step) ? step : 'script';
      render();
    }
  });
  document.addEventListener('click', event => {
    const dialog = event.target.closest('dialog');
    if (dialog && event.target === dialog) return closeAssetDialog(dialog);
    const knob = event.target.closest('[data-knob]');
    if (knob) {
      const type = knob.dataset.knob;
      const pipeline = currentPipeline();
      if (!pipeline) return;
      const data = localData(pipeline);
      if (type === 'genre') {
        const idx = (SCRIPT_GENRES.indexOf(data.scriptGenre) + 1) % SCRIPT_GENRES.length;
        data.scriptGenre = SCRIPT_GENRES[idx];
        toast(`题材预设已调整为：${data.scriptGenre}`);
      } else if (type === 'style') {
        const idx = (SCRIPT_STYLES.indexOf(data.scriptStyle) + 1) % SCRIPT_STYLES.length;
        data.scriptStyle = SCRIPT_STYLES[idx];
        toast(`视听风格已调整为：${data.scriptStyle}`);
      } else if (type === 'duration') {
        const idx = (SCRIPT_DURATIONS.indexOf(data.scriptDuration) + 1) % SCRIPT_DURATIONS.length;
        data.scriptDuration = SCRIPT_DURATIONS[idx];
        toast(`单集时长已调整为：${data.scriptDuration}`);
      }
      writeWorkspace(pipeline, data);
      render();
      return;
    }
    const target = event.target.closest('button');
    if (!target) return;
    const gotoBtn = target.closest('[data-goto-step]');
    if (gotoBtn) return switchStep(gotoBtn.dataset.gotoStep);
    const pipeline = target.dataset.pipelineId ? pipelineFor(target.dataset.pipelineId) : currentPipeline();
    const action = fn => { const message = actionMessage(target); if (message) toast(message); return Promise.resolve(fn()).catch(error => toast(error.message || '操作失败', true)); };
    if (target.matches('[data-history-item]')) {
      const at = Number(target.dataset.historyItem);
      const record = pipeline && localData(pipeline).history.find(item => item.at === at);
      if (record?.text) {
        const data = localData(pipeline);
        data.scriptOutput = record.text;
        writeWorkspace(pipeline, data);
        render();
        toast(`已加载历史版本 (${dateTime(at)})`);
      }
      return;
    }
    if (target.matches('#newEpisode,[data-open-create]')) return openCreate();
    if (target.matches('#closeCreate,#cancelCreate')) return closeCreate();
    if (target.matches('[data-retry]')) { toast('正在执行：重新读取剧集流水线'); return load(); }
    if (target.matches('[data-step]')) return switchStep(target.dataset.step); if (target.matches('[data-storyboard-substep]')) { const nextSub = Number(target.dataset.storyboardSubstep); if ([1, 2, 3].includes(nextSub)) { state.storyboardSubStep = nextSub; render(); } return; }
    if (target.matches('[data-toggle-script-editor]')) { state.scriptEditorMode = state.scriptEditorMode === 'edit' ? 'preview' : 'edit'; render(); return; }
    if (target.matches('[data-confirm-next]')) return action(() => confirmScriptAndNext(pipeline));
    if (target.matches('[data-sync-local-script]')) return action(() => syncLocalScriptToBackend(pipelineFor(target.dataset.pipelineId)));
    if (target.matches('[data-adopt-backend-script]')) return action(() => adoptBackendScript(pipelineFor(target.dataset.pipelineId)));
    if (target.matches('[data-asset-group]')) { if (pipeline) { state.assetGroups[pipeline.pipeline_id] = target.dataset.assetGroup || 'all'; render(); } return; }
    if (target.matches('[data-asset-detail-close],[data-asset-image-close]')) return closeAssetDialog(target.closest('dialog'));
    if (target.matches('[data-asset-detail-save]')) return action(() => saveAssetDetail(q('#assetDetailDialog')));
    if (target.matches('[data-asset-detail-regenerate]')) { const assetId = target.dataset.assetId; closeAssetDialog(q('#assetDetailDialog')); return action(() => assetGenerate(pipeline, assetId)); }
    if (target.matches('[data-chat-cancel]')) { cancelChatAction(target.dataset.pipelineId || pipeline?.pipeline_id || '', target.dataset.chatCancel); return; }
    if (handleChatActionClick(target)) return;
    if (target.matches('[data-stage-stop]')) return action(() => stopStage(pipelineFor(target.dataset.pipelineId), target.dataset.stageStop || target.dataset.stage, false));
    if (target.matches('[data-stage-start],[data-stage-retry]')) { const key = target.dataset.stageStart || target.dataset.stageRetry; const task = key === 'script' ? generateScript : key === 'assets' ? generateAssets : key === 'video' ? generateOutline : generateVideoScripts; return action(() => task(pipelineFor(target.dataset.pipelineId))); }
    if (target.matches('[data-save-script]')) return action(() => saveScriptVersion(pipeline));
    if (target.matches('[data-batch-generate-assets]')) return action(() => batchGenerateAssets(pipeline));
    if (target.matches('[data-asset-generate]')) return action(() => assetGenerate(pipeline, target.dataset.assetGenerate));
    if (target.matches('[data-asset-upload]')) { state.uploadAssetId = target.dataset.assetUpload; state.uploadPipelineId = target.dataset.pipelineId || pipeline?.pipeline_id || ''; return q('#asset-upload-input')?.click(); }
    if (target.matches('[data-outline-expand]')) { const field = target.closest('[data-outline-field-wrap]'); if (!field) return; const expanded = field.classList.toggle('is-expanded'); target.textContent = expanded ? '收起' : '展开'; target.setAttribute('aria-expanded', String(expanded)); return; }
    if (target.matches('[data-video-generate]')) return action(() => generateVideo(pipeline, target.dataset.videoGenerate));
    if (target.matches('[data-video-cancel]')) return action(() => cancelVideoTask(pipeline, target.dataset.videoCancel));
    if (target.matches('[data-video-export]')) return action(() => generateVideoExport(pipeline));
    if (target.matches('[data-video-export-cancel]')) return action(() => cancelVideoExport(pipeline));
    if (target.matches('[data-complete-storyboard]')) return action(() => completeStoryboard(pipeline));
    if (target.matches('[data-save-video-script]')) return action(() => { updateInputData(pipeline); toast('视频脚本已保存到当前工作区'); });
    if (target.matches('[data-complete-video-script]')) return action(() => completeVideoScript(pipeline));
  });
  document.addEventListener('dblclick', event => {
    const image = event.target.closest('[data-asset-image],[data-detail-image]');
    if (image) { const pipelineId = image.dataset.pipelineId || q('#assetDetailDialog')?.dataset.pipelineId; const assetId = image.dataset.assetId || q('#assetDetailDialog')?.dataset.assetId; if (pipelineId && assetId) openAssetImage(pipelineId, assetId); return; }
    const card = event.target.closest('[data-asset-card]');
    if (card && !event.target.closest('button,input,textarea,select,a')) openAssetDetail(card.dataset.pipelineId, card.dataset.assetId, card);
  });
  document.addEventListener('focusin', event => { const card = event.target.closest('[data-asset-card]'); if (card) state.focusedAsset = {pipelineId: card.dataset.pipelineId, assetId: card.dataset.assetId}; });
  document.addEventListener('pointerover', event => { const card = event.target.closest('[data-asset-card]'); if (card) state.focusedAsset = {pipelineId: card.dataset.pipelineId, assetId: card.dataset.assetId}; });
  document.addEventListener('keydown', event => { if (!(['~', '`', 'Dead'].includes(event.key) || event.code === 'Backquote') || event.target.matches('input,textarea,select,[contenteditable="true"]')) return; const card = event.target.closest('[data-asset-card]'); const target = card || (state.focusedAsset && document.querySelector(`[data-asset-card][data-pipeline-id="${CSS.escape(state.focusedAsset.pipelineId)}"][data-asset-id="${CSS.escape(state.focusedAsset.assetId)}"]`)); if (!target) return; event.preventDefault(); openAssetDetail(target.dataset.pipelineId, target.dataset.assetId, target); });
  /* GW (v3.4): 「·」/Backquote（无 shift，即非 ~）返回项目制片页。与上一条资产卡
     快捷键共存：焦点或最近悬停在资产卡上时让位给资产详情。编辑类目标与弹窗打开时忽略。 */
  function gotoProjectBoard() {
    if (window.parent && window.parent !== window) {
      try { window.parent.postMessage({ type: 'episode-open-project-board', projectId: state.projectId || '' }, location.origin); return; } catch (error) {}
    }
    const url = new URL('/static/pages/projects.html', window.location.origin);
    if (state.projectId) url.searchParams.set('project_id', state.projectId);
    window.location.href = url.href;
  }
  document.addEventListener('keydown', event => {
    const isDotKey = event.key === '·' || event.key === '`' || event.code === 'Backquote';
    if (!isDotKey || event.shiftKey || event.ctrlKey || event.metaKey || event.altKey || event.isComposing || event.defaultPrevented) return;
    if (event.target.matches('input,textarea,select,[contenteditable="true"]')) return;
    if (document.querySelector('dialog[open]')) return;
    // 资产卡快捷键优先（上一条监听器）：卡片聚焦或存在最近资产焦点时让位。
    if (event.target.closest('[data-asset-card]')) return;
    if (state.focusedAsset && document.querySelector(`[data-asset-card][data-pipeline-id="${CSS.escape(state.focusedAsset.pipelineId)}"][data-asset-id="${CSS.escape(state.focusedAsset.assetId)}"]`)) return;
    event.preventDefault();
    gotoProjectBoard();
  });
  document.addEventListener('change', event => { if (event.target.matches('[data-video-export-select]')) { const pipeline = currentPipeline(); if (!pipeline) return; const data = localData(pipeline); const item = data.videoScripts.find(value => value.id === event.target.dataset.videoExportSelect); if (item) { item.exportSelected = Boolean(event.target.checked); writeWorkspace(pipeline, data); render(); } return; } if (event.target.matches('#asset-upload-input')) { const file = event.target.files?.[0]; const pipeline = pipelineFor(state.uploadPipelineId); const data = localData(pipeline); const item = data.assets.find(value => value.id === state.uploadAssetId); if (item && file) { const reader = new FileReader(); reader.onload = () => { item.preview = String(reader.result || ''); item.status = 'ready'; writeWorkspace(pipeline, data); render(); toast(`${item.name} 已替换为本地图片`); }; reader.readAsDataURL(file); } event.target.value = ''; state.uploadAssetId = ''; state.uploadPipelineId = ''; } if (event.target.matches('[data-stage-model]')) { const pipeline = currentPipeline(); if (!pipeline) return; const data = localData(pipeline); const [provider_id, model] = String(event.target.value || '').split(':::'); data.models[event.target.dataset.stageModel] = {provider_id, model}; writeWorkspace(pipeline, data); render(); toast('当前阶段模型已保存'); } if (event.target.matches('[data-script-mode]')) { const pipeline = currentPipeline(); if (!pipeline) return; const data = updateInputData(pipeline); render(); toast(`剧本输入模式已切换为：${SCRIPT_MODES.find(item => item.key === data.scriptMode)?.label || SCRIPT_MODES[0].label}`); } if (event.target.matches('[data-video-context-canvas]')) { changeVideoContextCanvas(event.target.value); return; } if (event.target.matches('[data-video-context-entity]')) { changeVideoContextEntity(event.target.value); return; } if (event.target.matches('[data-pipeline-select]')) { invalidateAssetImageRuns(); state.selected = pipelineFor(event.target.value); state.selectedPipelineId = String(event.target.value || ''); syncAuraScope(state.selected); activateVideoContext(state.selected); render(); } });
  document.addEventListener('input', event => { if (event.target.matches('[data-script-draft]')) { const counter = q('#scriptDraftCharCount'); if (counter) counter.textContent = `CHARS: ${String(event.target.value.length).padStart(2, '0')}/120`; } if (event.target.matches('[data-script-pacing]')) { const label = q('[data-script-pacing-label]'); const value = SCRIPT_PACINGS[Number(event.target.value)] || '1.25x'; if (label) label.textContent = `PACING: ${value} SPEED`; } if (!event.target.matches('[data-script-draft],[data-script-output],[data-script-pacing],[data-outline],[data-outline-field],[data-outline-act],[data-shot-field],[data-video-field]')) return; const pipeline = currentPipeline(); if (pipeline) { const data = updateInputData(pipeline); if (event.target.matches('[data-outline-field],[data-outline-act]')) syncOutlineActions(data); } });
  q('#episodeStepNav')?.addEventListener('keydown', event => { if (!['ArrowLeft', 'ArrowRight', 'Home', 'End'].includes(event.key) || !currentPipeline()) return; event.preventDefault(); const index = Math.max(0, STAGES.findIndex(item => item.key === state.activeStep)); const next = event.key === 'ArrowRight' ? (index + 1) % STAGES.length : event.key === 'ArrowLeft' ? (index - 1 + STAGES.length) % STAGES.length : event.key === 'Home' ? 0 : STAGES.length - 1; switchStep(STAGES[next].key); });
  document.addEventListener('submit', event => {
    if (event.target.matches('#createForm,[data-create-form]')) {
      create(event);
    }
  });
  window.addEventListener('studio-lang-change', render);
  window.addEventListener('episode-asset-upload', event => { const pipeline = pipelineFor(state.uploadPipelineId); const file = event.detail?.file; const data = localData(pipeline); const item = data.assets.find(value => value.id === state.uploadAssetId); if (item && file) { const reader = new FileReader(); reader.onload = () => { item.preview = String(reader.result || ''); item.status = 'ready'; writeWorkspace(pipeline, data); render(); }; reader.readAsDataURL(file); } });
  q('#assetDetailDialog')?.addEventListener('close', () => { const target = state.detailReturnFocus; state.detailReturnFocus = null; if (target?.isConnected) target.focus(); });
  q('#assetImageDialog')?.addEventListener('close', () => { state.detailReturnFocus?.focus?.(); });
  load();
})();
