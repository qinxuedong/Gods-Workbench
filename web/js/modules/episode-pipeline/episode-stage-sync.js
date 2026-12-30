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
  const mods = (internal.episodeModules = internal.episodeModules || {});

  mods.stageSync = function (ctx) {
    const { DEFAULT_ASSETS_DEMO, SCRIPT_MODES, SCRIPT_PACINGS, WORKSPACE_KEY, assetImageRuns, esc, params } = ctx;
    const assetImageRunKey = (...a) => ctx.assetImageRunKey(...a);
    const assetSlug = (...a) => ctx.assetSlug(...a);
    const classifyAsset = (...a) => ctx.classifyAsset(...a);
    const currentPipeline = (...a) => ctx.currentPipeline(...a);
    const localData = (...a) => ctx.localData(...a);
    const parseJson = (...a) => ctx.parseJson(...a);
    const promptDocument = (...a) => ctx.promptDocument(...a);
    const readWorkspace = (...a) => ctx.readWorkspace(...a);
    const scriptMode = (...a) => ctx.scriptMode(...a);
    const selectedProviderModel = (...a) => ctx.selectedProviderModel(...a);
    const stageFor = (...a) => ctx.stageFor(...a);
    const stagePromptItem = (...a) => ctx.stagePromptItem(...a);
    const stageResultText = (...a) => ctx.stageResultText(...a);
    const state = ctx.state;
    const stepToStageCode = (...a) => ctx.stepToStageCode(...a);
    const uniqueAssetId = (...a) => ctx.uniqueAssetId(...a);
    const writeWorkspace = (...a) => ctx.writeWorkspace(...a);

  // 阶段状态归一化与父子页同步辅助函数
  const DEMO_BACKUP_KEY = `${WORKSPACE_KEY}:removed-demo-backup`;
  const DEMO_PURGE_FLAG_PREFIX = `${WORKSPACE_KEY}:demo-purge-v1:`;
  const STAGE_CODE_TO_LEGACY = {S1: 'script', S2: 'script', S3: 'assets', S4: 'video', S5: 'video', S6: 'audio_compose'};
  const LEGACY_TO_STAGE_CODE = {script: 'S2', assets: 'S3', video: 'S4', audio_compose: 'S6'};
  const ASSET_EXTRACT_STEPS = [
    {itemId: 'episode_asset_character', type: 'character', label: '角色'},
    {itemId: 'episode_asset_scene', type: 'scene', label: '场景'},
    {itemId: 'episode_asset_prop', type: 'prop', label: '道具'},
  ];

  function stageStatusNormalized(status) {
    const value = String(status || 'pending').trim().toLowerCase();
    if (value === 'queued') return 'pending';
    if (value === 'succeeded') return 'completed';
    if (value === 'canceled') return 'cancelled';
    if (['pending', 'running', 'completed', 'failed', 'cancelled', 'cancel_requested', 'interrupted', 'waiting_review', 'paused'].includes(value)) return value;
    return 'pending';
  }
  function formatStageStatusText(status) {
    const norm = stageStatusNormalized(status);
    return ({pending: '待开始', running: '执行中', cancel_requested: '停止中', completed: '已完成', failed: '失败', cancelled: '已停止', interrupted: '已中断', waiting_review: '待审阅', paused: '已暂停'}[norm] || '待开始');
  }
  function resolveStageStatusClass(status) {
    const norm = stageStatusNormalized(status);
    const mapped = {completed: 'succeeded', pending: 'queued', cancelled: 'canceled'}[norm];
    return String(mapped || norm || 'queued').replace(/[^a-z_]/g, '');
  }
  function findBackboneStage(pipeline, codeOrKey) {
    if (!pipeline || !Array.isArray(pipeline.backbone_stages)) return null;
    const raw = String(codeOrKey || '').trim();
    const upper = raw.toUpperCase();
    const targetCode = STAGE_CODE_TO_LEGACY[upper] ? upper : (LEGACY_TO_STAGE_CODE[raw.toLowerCase()] || upper);
    return pipeline.backbone_stages.find(item => {
      if (!item || typeof item !== 'object') return false;
      const code = String(item.stage_code || item.stage || item.stage_id || '').toUpperCase();
      return code === targetCode || String(item.legacy_stage_key || '').toLowerCase() === raw.toLowerCase();
    }) || null;
  }
  function findStage(pipeline, codeOrKey) {
    const backbone = findBackboneStage(pipeline, codeOrKey);
    if (backbone) return backbone;
    const raw = String(codeOrKey || '').trim();
    const upper = raw.toUpperCase();
    const legacyKey = STAGE_CODE_TO_LEGACY[upper] || raw.toLowerCase();
    if (Array.isArray(pipeline?.stages)) {
      const matched = pipeline.stages.find(item => {
        if (!item || typeof item !== 'object') return false;
        const s = String(item.stage || '').toLowerCase();
        const sid = String(item.stage_id || '').toUpperCase();
        const lkey = String(item.legacy_stage_key || '').toLowerCase();
        return s === legacyKey || sid === upper || lkey === legacyKey || String(item.stage || '').toUpperCase() === upper;
      });
      if (matched) return matched;
    }
    return stageFor(pipeline, legacyKey);
  }
  function stageHasContentModel(stage) {
    return Boolean(stage && typeof stage === 'object' && Object.prototype.hasOwnProperty.call(stage, 'current_content'));
  }
  function stageContentText(stage) {
    if (stageHasContentModel(stage)) {
      const cc = stage.current_content;
      if (typeof cc === 'string' && cc.trim()) return cc.trim();
      if (cc && typeof cc === 'object') {
        for (const key of ['text', 'script', 'script_text', 'body', 'output_text']) {
          if (typeof cc[key] === 'string' && cc[key].trim()) return cc[key].trim();
        }
      }
    }
    return String(stage?.result?.output_text || '').trim();
  }
  function backendScriptStage(pipeline) { return findStage(pipeline, 'S2'); }
  function backendScriptText(pipeline) {
    if (!pipeline) return '';
    const s2 = findStage(pipeline, 'S2');
    const text = stageContentText(s2);
    if (text) return text;
    return stageResultText(stageFor(pipeline, 'script'));
  }
  function normalizePersistedAssetItem(item, index) {
    if (!item || typeof item !== 'object') return null;
    const name = String(item.name || item.title || '').trim();
    if (!name) return null;
    const type = ['character', 'scene', 'prop', 'other'].includes(item.type || item.kind) ? (item.type || item.kind) : classifyAsset(name, index);
    const preview = String(item.preview || '');
    const rawStatus = String(item.status || '').toLowerCase();
    const status = (rawStatus === 'ready' || Boolean(preview)) ? 'ready' : 'pending';
    return {
      id: String(item.id || item.asset_id || `asset-${assetSlug(type)}-${assetSlug(name)}-${index + 1}`),
      name: name.slice(0, 100),
      type,
      prompt: String(item.prompt || item.description || '').trim(),
      status,
      preview,
      assetId: String(item.assetId || item.asset_id || ''),
    };
  }
  function backendS3Assets(pipeline) {
    if (!pipeline) return [];
    const s3 = findStage(pipeline, 'S3');
    let rawList = null;
    if (stageHasContentModel(s3) && s3.current_content && typeof s3.current_content === 'object') {
      if (Array.isArray(s3.current_content.assets)) rawList = s3.current_content.assets;
      else if (typeof s3.current_content.text === 'string' && s3.current_content.text.trim()) {
        const parsed = parseJson(s3.current_content.text);
        if (Array.isArray(parsed)) rawList = parsed;
        else if (Array.isArray(parsed?.assets)) rawList = parsed.assets;
      }
    }
    if (!rawList) {
      const legacyText = stageResultText(stageFor(pipeline, 'assets')) || stageResultText(s3);
      if (legacyText) {
        const parsed = parseJson(legacyText);
        if (Array.isArray(parsed)) rawList = parsed;
        else if (Array.isArray(parsed?.assets)) rawList = parsed.assets;
      }
    }
    if (!Array.isArray(rawList) || !rawList.length) return [];
    const used = new Set();
    return rawList.map((item, idx) => normalizePersistedAssetItem(item, idx)).filter(Boolean).map((item, idx) => ({...item, id: uniqueAssetId(item, idx, used)}));
  }
  function isDemoPreviewMode(pipeline) {
    return Boolean(params.get('demo') === '1' || pipeline?.pipeline_id === 'pipe-demo-01');
  }
  function isDemoPollutionAsset(item) {
    if (!item || typeof item !== 'object') return false;
    const id = String(item.id || '');
    const name = String(item.name || '');
    const type = String(item.type || '');
    const prompt = String(item.prompt || '');
    return DEFAULT_ASSETS_DEMO.some(demo => demo.id === id && demo.name === name && demo.type === type && demo.prompt === prompt);
  }
  function cleanupDemoPollutedAssets(pipeline, rawWorkspace) {
    if (!pipeline || !pipeline.pipeline_id || isDemoPreviewMode(pipeline)) return {cleaned: false, removedCount: 0, backupFailed: false};
    const flagKey = `${DEMO_PURGE_FLAG_PREFIX}${pipeline.pipeline_id}`;
    try {
      if (localStorage.getItem(flagKey) === '1') return {cleaned: false, removedCount: 0, backupFailed: false};
    } catch (_) {
      return {cleaned: false, removedCount: 0, backupFailed: false};
    }
    const list = Array.isArray(rawWorkspace?.assets) ? rawWorkspace.assets : [];
    const polluted = list.filter(item => isDemoPollutionAsset(item));
    if (!polluted.length) {
      try { localStorage.setItem(flagKey, '1'); } catch (_) {}
      return {cleaned: false, removedCount: 0, backupFailed: false};
    }
    // 先写独立备份键；备份写入失败则放弃删除，避免无备份丢数据，UI 层另有指纹过滤双保险。
    try {
      const existingRaw = localStorage.getItem(DEMO_BACKUP_KEY);
      const existing = existingRaw ? JSON.parse(existingRaw) : [];
      const backupList = Array.isArray(existing) ? existing : [];
      const seen = new Set(backupList.map(entry => `${entry?.pipeline_id || ''}:${entry?.id || ''}`));
      const nowIso = new Date().toISOString();
      polluted.forEach(item => {
        const key = `${pipeline.pipeline_id}:${item.id}`;
        if (!seen.has(key)) {
          backupList.push({pipeline_id: pipeline.pipeline_id, removed_at: nowIso, ...item});
          seen.add(key);
        }
      });
      localStorage.setItem(DEMO_BACKUP_KEY, JSON.stringify(backupList));
    } catch (_) {
      return {cleaned: false, removedCount: 0, backupFailed: true};
    }
    rawWorkspace.assets = list.filter(item => !isDemoPollutionAsset(item));
    try {
      localStorage.setItem(`${WORKSPACE_KEY}:${pipeline.pipeline_id}`, JSON.stringify(rawWorkspace));
      localStorage.setItem(flagKey, '1');
      return {cleaned: true, removedCount: polluted.length, backupFailed: false};
    } catch (_) {
      return {cleaned: false, removedCount: 0, backupFailed: true};
    }
  }
  function scriptSyncInfo(pipeline, data = localData(pipeline)) {
    const backendText = backendScriptText(pipeline);
    const localText = String(data?.scriptOutput || '').trim();
    if (!backendText && localText) {
      return {state: 'local_only', backendText: '', localText, localChars: localText.length, backendChars: 0};
    }
    if (backendText && localText && backendText !== localText) {
      return {state: 'diverged', backendText, localText, localChars: localText.length, backendChars: backendText.length};
    }
    return {state: backendText ? 'synced' : 'empty', backendText, localText, localChars: localText.length, backendChars: backendText.length};
  }
  function buildStageSummary(pipeline) {
    if (!pipeline) return null;
    const s2 = findStage(pipeline, 'S2');
    const s3 = findStage(pipeline, 'S3');
    const s4 = findStage(pipeline, 'S4');
    const s6 = findStage(pipeline, 'S6');
    const data = localData(pipeline);
    const realS3Assets = backendS3Assets(pipeline);
    return {
      script: {status: stageStatusNormalized(s2?.status), hasContent: Boolean(backendScriptText(pipeline))},
      assets: {status: stageStatusNormalized(s3?.status), hasContent: realS3Assets.length > 0},
      video: {status: stageStatusNormalized(s4?.status), hasContent: Boolean(stageContentText(s4))},
      audio_compose: {status: stageStatusNormalized(s6?.status), hasContent: Boolean(stageContentText(s6))},
      storyboard: {status: stageStatusNormalized(s4?.status), hasContent: Boolean(data?.storyboard?.shots?.length)},
    };
  }
  function resolveStageVersion(pipeline, step, stageCode) {
    const backbone = Array.isArray(pipeline?.backbone_stages) ? pipeline.backbone_stages : [];
    const matched = backbone.find(item => String(item?.stage_code || '').toUpperCase() === String(stageCode || '').toUpperCase());
    if (matched && Number.isFinite(Number(matched.version))) {
      return Number(matched.version);
    }
    const legacy = stageFor(pipeline, step);
    return Number(legacy?.version || 1);
  }
  function postStageSummaryToParent(stepOverride) {
    try {
      if (window.parent && window.parent !== window) {
        const pipeline = currentPipeline();
        const step = stepOverride || state.activeStep || 'script';
        const stageCode = stepToStageCode(step);
        const targetOrigin = (window.location && window.location.origin && window.location.origin !== 'null') ? window.location.origin : '*';
        window.parent.postMessage({
          type: 'episode-step-changed',
          step,
          stageCode,
          pipelineId: pipeline?.pipeline_id || state.selectedPipelineId || '',
          version: resolveStageVersion(pipeline, step, stageCode),
          stageSummary: buildStageSummary(pipeline),
        }, targetOrigin);
      }
    } catch (_) {}
  }
  function postStageUpdatedToParent(stepOverride, extra = {}) {
    try {
      if (window.parent && window.parent !== window) {
        const pipeline = currentPipeline();
        const step = stepOverride || state.activeStep || 'script';
        const stageCode = extra.stageCode || stepToStageCode(step);
        const targetOrigin = (window.location && window.location.origin && window.location.origin !== 'null') ? window.location.origin : '*';
        window.parent.postMessage({
          type: 'episode-stage-updated',
          step,
          stageCode,
          pipelineId: pipeline?.pipeline_id || state.selectedPipelineId || '',
          version: Number(extra.version || resolveStageVersion(pipeline, step, stageCode)),
          stageSummary: buildStageSummary(pipeline),
        }, targetOrigin);
      }
    } catch (_) {}
  }
  function serializeWorkspaceForStorage(value) {
    if (!value || typeof value !== 'object') return {};
    const copy = {...value};
    if (copy.assetsLocalDraftOnly && Array.isArray(copy.localAssetsDraft) && copy.localAssetsDraft.length && Array.isArray(copy.backendAssetsMirror)) {
      copy.assets = copy.backendAssetsMirror;
    }
    delete copy.backendAssetsMirror;
    return copy;
  }
  function buildLocalData(pipeline) {
    const value = readWorkspace(pipeline);
    if (pipeline && !isDemoPreviewMode(pipeline)) cleanupDemoPollutedAssets(pipeline, value);
    value.scriptMode = SCRIPT_MODES.some(item => item.key === value.scriptMode) ? value.scriptMode : SCRIPT_MODES[0].key;
    value.scriptDraft = String(value.scriptDraft ?? pipeline?.seed ?? '');
    value.scriptOutput = String(value.scriptOutput || '');
    value.scriptGenre = String(value.scriptGenre || '成长 / 剧情');
    value.scriptStyle = String(value.scriptStyle || '电影感写实');
    value.scriptDuration = String(value.scriptDuration || '1分钟 (01:00)');
    value.scriptPacing = SCRIPT_PACINGS.includes(String(value.scriptPacing || '')) ? String(value.scriptPacing) : '1.25x';
    const localAssets = Array.isArray(value.assets) ? value.assets : [];
    const safeLocalAssets = isDemoPreviewMode(pipeline) ? localAssets : localAssets.filter(item => !isDemoPollutionAsset(item));
    const serverAssets = isDemoPreviewMode(pipeline) ? [] : backendS3Assets(pipeline);
    let rawAssets;
    if (serverAssets.length) {
      const localById = new Map(safeLocalAssets.map(item => [String(item.id || ''), item]));
      const localByKey = new Map(safeLocalAssets.map(item => [`${item.type}:${item.name}`, item]));
      rawAssets = serverAssets.map(item => {
        const cached = localById.get(item.id) || localByKey.get(`${item.type}:${item.name}`);
        const preview = item.preview || cached?.preview || '';
        const assetId = item.assetId || cached?.assetId || '';
        const status = (item.status === 'ready' || Boolean(preview)) ? 'ready' : (cached?.status === 'running' ? 'running' : 'pending');
        return {...item, preview, assetId, status};
      });
    } else if (safeLocalAssets.length) {
      rawAssets = safeLocalAssets;
    } else if (isDemoPreviewMode(pipeline)) {
      rawAssets = DEFAULT_ASSETS_DEMO;
    } else {
      rawAssets = [];
    }
    const usedAssetIds = new Set();
    const backendMirror = rawAssets.map((item, index) => ({...item, id: uniqueAssetId(item, index, usedAssetIds)}));
    const rawDraftAssets = Array.isArray(value.localAssetsDraft) ? value.localAssetsDraft : [];
    const safeDraftAssets = isDemoPreviewMode(pipeline) ? rawDraftAssets : rawDraftAssets.filter(item => !isDemoPollutionAsset(item));
    const usedDraftIds = new Set();
    value.localAssetsDraft = safeDraftAssets.map((item, index) => ({...item, id: uniqueAssetId(item, index, usedDraftIds)}));
    value.backendAssetsMirror = backendMirror;
    const hasLockedLocalDraft = !isDemoPreviewMode(pipeline) && Boolean(value.assetsLocalDraftOnly) && value.localAssetsDraft.length > 0;
    value.assets = hasLockedLocalDraft ? value.localAssetsDraft : backendMirror;
    if (!isDemoPreviewMode(pipeline) && pipeline?.pipeline_id) {
      let repairedRunning = false;
      value.assets = value.assets.map(item => {
        if (item?.status !== 'running') return item;
        if (assetImageRuns.has(assetImageRunKey(pipeline.pipeline_id, item.id))) return item;
        repairedRunning = true;
        return {...item, status: item.preview ? 'ready' : 'pending'};
      });
      if (repairedRunning) {
        if (hasLockedLocalDraft) value.localAssetsDraft = value.assets;
        writeWorkspace(pipeline, value);
      }
    }
    value.storyboard = value.storyboard && typeof value.storyboard === 'object' ? value.storyboard : {outline: '', shots: [], review: null};
    value.storyboard.shots = Array.isArray(value.storyboard.shots) ? value.storyboard.shots : [];
    value.videoScripts = Array.isArray(value.videoScripts) ? value.videoScripts : [];
    value.history = Array.isArray(value.history) ? value.history : [];
    value.models = value.models && typeof value.models === 'object' ? value.models : {};
    value.pending = value.pending && typeof value.pending === 'object' ? value.pending : {};
    return value;
  }
  function resolveStageOutput(pipeline, stage) {
    const data = localData(pipeline);
    if (stage.stage === 'script') {
      const backendText = backendScriptText(pipeline);
      const hasBackbone = stageHasContentModel(findBackboneStage(pipeline, 'S2'));
      const normStatus = stageStatusNormalized(stage.status);
      if (!hasBackbone && (normStatus === 'completed' || normStatus === 'cancelled' || Boolean(data.scriptLocalLocked)) && data.scriptOutput) {
        return data.scriptOutput;
      }
      if (state.scriptEditorMode === 'edit' && data.scriptOutput) return data.scriptOutput;
      return backendText || data.scriptOutput || '';
    }
    return stageResultText(stage);
  }
  function buildScriptHeaderMeta(pipeline, stage, data) {
    const isRunning = ['running', 'cancel_requested', 'recovering'].includes(stageStatusNormalized(stage.status));
    const s2Stage = backendScriptStage(pipeline);
    const s2Version = Number(s2Stage?.version) || 1;
    const syncState = scriptSyncInfo(pipeline, data);
    const isDone = stageStatusNormalized(s2Stage?.status || stage.status) === 'completed' || Boolean(syncState.backendText);
    const statusLedColor = isRunning ? 'bg-brand-orange shadow-[0_0_6px_#f97316] animate-pulse' : isDone ? 'bg-brand-green shadow-[0_0_6px_#22c55e]' : 'bg-neutral-500';
    const hasBackboneS2 = stageHasContentModel(findBackboneStage(pipeline, 'S2'));
    const isLegacyLockedScript = !hasBackboneS2 && Boolean(data?.scriptLocalLocked) && Boolean(syncState.localText);
    const syncBannerHtml = isLegacyLockedScript
      ? `<div class="flex flex-wrap items-center justify-between gap-2 px-3 py-2 rounded border" data-script-sync-banner="local_locked" style="background: var(--surface-elevated, rgba(245,158,11,0.1)); border-color: var(--accent-gold-border, rgba(245,158,11,0.4)); color: var(--text-primary, inherit);">
          <span class="font-body gw-type-body-sm">本地草稿未入库（${syncState.localChars} 字）：${esc(LEGACY_STAGE_LOCKED_MSG)}</span>
        </div>`
      : syncState.state === 'local_only'
      ? `<div class="flex flex-wrap items-center justify-between gap-2 px-3 py-2 rounded border" data-script-sync-banner="local_only" style="background: var(--surface-elevated, rgba(223,195,132,0.08)); border-color: var(--accent-gold-border, rgba(223,195,132,0.35)); color: var(--text-primary, inherit);">
          <span class="font-body gw-type-body-sm">检测到本地未入库剧本（${syncState.localChars} 字），同步到 S2</span>
          <button type="button" class="hw-btn hw-btn-gold hw-btn-sm cursor-pointer" data-sync-local-script data-pipeline-id="${esc(pipeline.pipeline_id)}" ${state.scriptSyncBusy ? 'disabled' : ''}>${state.scriptSyncBusy ? '同步中…' : '同步到 S2'}</button>
        </div>`
      : syncState.state === 'diverged'
      ? `<div class="flex flex-wrap items-center justify-between gap-2 px-3 py-2 rounded border" data-script-sync-banner="diverged" style="background: var(--surface-elevated, rgba(245,158,11,0.1)); border-color: var(--accent-gold-border, rgba(245,158,11,0.4)); color: var(--text-primary, inherit);">
          <span class="font-body gw-type-body-sm">本地存在未同步草稿（本地 ${syncState.localChars} 字 / 后端 S2 v${s2Version} ${syncState.backendChars} 字）</span>
          <div class="flex items-center gap-2">
            <button type="button" class="hw-btn hw-btn-sm cursor-pointer" data-adopt-backend-script data-pipeline-id="${esc(pipeline.pipeline_id)}" ${state.scriptSyncBusy ? 'disabled' : ''}>采用后端版本</button>
            <button type="button" class="hw-btn hw-btn-gold hw-btn-sm cursor-pointer" data-sync-local-script data-pipeline-id="${esc(pipeline.pipeline_id)}" ${state.scriptSyncBusy ? 'disabled' : ''}>${state.scriptSyncBusy ? '同步中…' : '将本地草稿同步到 S2'}</button>
          </div>
        </div>`
      : '';

    return {isRunning, s2Stage, s2Version, syncState, isDone, statusLedColor, syncBannerHtml};
  }
  function buildAssetsStageMeta(pipeline, stage, data) {
    const activeExtraction = state.assetExtraction && state.assetExtraction.pipelineId === pipeline.pipeline_id ? state.assetExtraction : null;
    const extracting = Boolean(activeExtraction) || ['running', 'cancel_requested', 'recovering'].includes(stageStatusNormalized(stage.status));
    const textModel = selectedProviderModel(pipeline, 'assets', 'text');
    const hasTextModel = Boolean(textModel.provider_id && textModel.model);
    const textModelDisplay = hasTextModel ? `${textModel.provider_name || textModel.provider_id} / ${textModel.label || textModel.model}` : '未配置模型';
    const promptDoc = promptDocument(pipeline, stagePromptItem(pipeline, stage));
    const promptLink = promptDoc.source === 'builtin'
      ? `提示词链路：内置默认模板 · ${promptDoc.name}`
      : `提示词链路：${promptDoc.libraryName || '剧集提示词库'} · ${promptDoc.name}`;
    const s2Stage = backendScriptStage(pipeline);
    const s2Text = backendScriptText(pipeline);
    const s2Version = Number(s2Stage?.version) || 1;
    const s2MetaText = s2Text
      ? `当前已保存 S2 剧本：${s2Text.length} 字（版本 v${s2Version}）`
      : (data.scriptOutput ? `后端 S2 暂无剧本（本地草稿 ${data.scriptOutput.length} 字，提取时将先同步到 S2）` : '当前尚无已保存 S2 剧本，请先在 01 剧本生成并保存');
    const draftAssetsCount = Array.isArray(data?.localAssetsDraft) ? data.localAssetsDraft.length : 0;
    const backendAssetsCount = isDemoPreviewMode(pipeline) ? 0 : backendS3Assets(pipeline).length;
    const localDraftSummary = draftAssetsCount
      ? `本地草稿未入库（当前展示 ${draftAssetsCount} 项本地草稿${backendAssetsCount ? `，后端已存 ${backendAssetsCount} 项未改动` : ''}）：`
      : '本地草稿未入库：';
    const localDraftBanner = (!activeExtraction && data?.assetsLocalDraftOnly)
      ? `<div class="flex flex-wrap items-center justify-between gap-2 px-3 py-2 rounded-lg border" data-assets-local-draft-banner style="background: var(--gw-surface-card, #0e1015); border-color: var(--gw-border, rgba(223,195,132,0.45)); color: var(--gw-text, #f1f5f9);">
          <span class="font-body gw-type-body-sm" style="color: inherit;">${esc(localDraftSummary)}${esc(LEGACY_STAGE_LOCKED_MSG)}</span>
        </div>`
      : '';
    const extractionBanner = activeExtraction
      ? `<div class="flex items-center justify-between gap-3 px-3 py-2 rounded-lg border" data-asset-extraction-progress style="background: var(--gw-surface-card, #0e1015); border-color: var(--gw-border, rgba(223,195,132,0.35)); color: var(--gw-text, #f1f5f9);">
          <span class="font-mono gw-type-body-sm" style="color: inherit;">正在串行提取${esc(activeExtraction.currentKind || '资产')}（${activeExtraction.stepIndex || 1}/${activeExtraction.totalSteps || 3}）…</span>
        </div>`
      : `${localDraftBanner}${state.assetExtractionError ? `<div class="flex items-center justify-between gap-3 px-3 py-2 rounded-lg border" data-asset-extraction-error style="background: var(--gw-surface-card, #0e1015); border-color: rgba(239,68,68,0.45); color: var(--gw-text, #f1f5f9);">
          <span class="font-body gw-type-body-sm" style="color: inherit;">${esc(state.assetExtractionError)}</span>
        </div>` : ''}`;
    return {activeExtraction, extracting, textModel, hasTextModel, textModelDisplay, promptLink, s2MetaText, extractionBanner};
  }
  function renderAssetsTextModelStatus(hasTextModel) { return (
    hasTextModel
    ? `<span class="flex items-center gap-1 font-mono gw-type-body-sm text-emerald-400" data-text-model-status="configured">
    <span class="w-1.5 h-1.5 rounded-full bg-emerald-400 shadow-[0_0_5px_#34d399]"></span>已配置
    </span>`
    : `<span class="flex items-center gap-1 font-mono gw-type-body-sm text-amber-300" data-text-model-status="unconfigured" data-gw-degradation="not_integrated" title="尚未配置可用文本模型，请前往设置页添加">
    <span class="w-1.5 h-1.5 rounded-full bg-amber-400 animate-pulse shadow-[0_0_5px_#f59e0b]"></span>未配置模型
    </span>`
  ); }
  function renderAssetsTextModelBadge(hasTextModel) { return (
    hasTextModel
    ? `<span class="font-mono gw-type-body-sm px-2 py-0.5 rounded bg-emerald-500/10 text-emerald-300 border border-emerald-500/30 font-bold shrink-0">已配置</span>`
    : `<span class="font-mono gw-type-body-sm px-2 py-0.5 rounded bg-amber-500/10 text-amber-300 border border-amber-500/30 font-bold shrink-0" data-gw-degradation="not_integrated" title="尚未配置可用文本模型">未配置模型</span>`
  ); }
  function renderStoryboardModelBadge(options, selected) { const hasModel = Boolean(options.length && selected.provider_id && selected.model); return (
    hasModel
    ? `<span class="w-2 h-2 rounded-full bg-emerald-400 shadow-[0_0_8px_#34d399]"></span>
    <span class="font-mono gw-type-body-sm text-emerald-300 font-bold" data-storyboard-model-status="configured">已配置</span>`
    : `<span class="w-2 h-2 rounded-full bg-amber-400 shadow-[0_0_8px_#f59e0b] animate-pulse"></span>
    <span class="font-mono gw-type-body-sm text-amber-300 font-bold" data-storyboard-model-status="unconfigured" data-gw-degradation="not_integrated" title="尚未配置可用文本模型">未配置模型</span>`
  ); }
  const LEGACY_STAGE_LOCKED_MSG = '该旧流水线阶段状态已锁定，内容已保存在当前草稿或需迁移至 S1～S6 主舞台继续';
  const ASSET_CANCEL_PRESERVED_MSG = '已取消本次请求，已保存的版本不受影响';

    return {
      ASSET_CANCEL_PRESERVED_MSG,
      ASSET_EXTRACT_STEPS,
      DEMO_BACKUP_KEY,
      DEMO_PURGE_FLAG_PREFIX,
      LEGACY_STAGE_LOCKED_MSG,
      LEGACY_TO_STAGE_CODE,
      STAGE_CODE_TO_LEGACY,
      backendS3Assets,
      backendScriptStage,
      backendScriptText,
      buildAssetsStageMeta,
      buildLocalData,
      buildScriptHeaderMeta,
      buildStageSummary,
      cleanupDemoPollutedAssets,
      findBackboneStage,
      findStage,
      formatStageStatusText,
      isDemoPollutionAsset,
      isDemoPreviewMode,
      normalizePersistedAssetItem,
      postStageSummaryToParent,
      postStageUpdatedToParent,
      renderAssetsTextModelBadge,
      renderAssetsTextModelStatus,
      renderStoryboardModelBadge,
      resolveStageOutput,
      resolveStageStatusClass,
      resolveStageVersion,
      scriptSyncInfo,
      serializeWorkspaceForStorage,
      stageContentText,
      stageHasContentModel,
      stageStatusNormalized
    };
  };
})();
