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

  mods.stagePersist = function (ctx) {
    const { LEGACY_STAGE_LOCKED_MSG, SCRIPT_MODES, SCRIPT_PACINGS, STAGE_CODE_TO_LEGACY, api } = ctx;
    const archiveScriptAsset = (...a) => ctx.archiveScriptAsset(...a);
    const backendS3Assets = (...a) => ctx.backendS3Assets(...a);
    const backendScriptText = (...a) => ctx.backendScriptText(...a);
    const clearAssetPoll = (...a) => ctx.clearAssetPoll(...a);
    const currentPipeline = (...a) => ctx.currentPipeline(...a);
    const ensureAssetRun = (...a) => ctx.ensureAssetRun(...a);
    const ensurePersistedPipeline = (...a) => ctx.ensurePersistedPipeline(...a);
    const findBackboneStage = (...a) => ctx.findBackboneStage(...a);
    const isVirtualPipeline = (...a) => ctx.isVirtualPipeline(...a);
    const loadPipelines = (...a) => ctx.loadPipelines(...a);
    const localData = (...a) => ctx.localData(...a);
    const outlineFields = (...a) => ctx.outlineFields(...a);
    const pipelineFor = (...a) => ctx.pipelineFor(...a);
    const postStageSummaryToParent = (...a) => ctx.postStageSummaryToParent(...a);
    const postStageUpdatedToParent = (...a) => ctx.postStageUpdatedToParent(...a);
    const q = (...a) => ctx.q(...a);
    const readWorkspace = (...a) => ctx.readWorkspace(...a);
    const recoverStageVersionConflict = (...a) => ctx.recoverStageVersionConflict(...a);
    const remember = (...a) => ctx.remember(...a);
    const render = (...a) => ctx.render(...a);
    const stageContentText = (...a) => ctx.stageContentText(...a);
    const stageFor = (...a) => ctx.stageFor(...a);
    const stageHasContentModel = (...a) => ctx.stageHasContentModel(...a);
    const stageStatusNormalized = (...a) => ctx.stageStatusNormalized(...a);
    const startStage = (...a) => ctx.startStage(...a);
    const state = ctx.state;
    const switchStep = (...a) => ctx.switchStep(...a);
    const toast = (...a) => ctx.toast(...a);
    const writeWorkspace = (...a) => ctx.writeWorkspace(...a);

  function updateInputData(pipeline) { const data = localData(pipeline); const draft = q('[data-script-draft]'); if (draft) data.scriptDraft = draft.value; const output = q('[data-script-output]'); if (output) data.scriptOutput = output.value; const mode = q('[data-script-mode]'); if (mode && SCRIPT_MODES.some(item => item.key === mode.value)) data.scriptMode = mode.value; const genre = q('[data-script-genre]'); if (genre) data.scriptGenre = genre.value; const style = q('[data-script-style]'); if (style) data.scriptStyle = style.value; const duration = q('[data-script-duration]'); if (duration) data.scriptDuration = duration.value; const pacing = q('[data-script-pacing]'); if (pacing) data.scriptPacing = SCRIPT_PACINGS[Number(pacing.value)] || data.scriptPacing; const outline = q('[data-outline]'); if (outline) data.storyboard.outline = outline.value; const outlineFieldsPresent = document.querySelector('[data-outline-field]') || document.querySelector('[data-outline-act]'); if (!outline && outlineFieldsPresent) { const current = outlineFields(data.storyboard.outline); document.querySelectorAll('[data-outline-field]').forEach(input => { if (Object.prototype.hasOwnProperty.call(current, input.dataset.outlineField)) current[input.dataset.outlineField] = input.value; }); document.querySelectorAll('[data-outline-act]').forEach(input => { const index = Number(input.dataset.outlineAct); if (Number.isInteger(index) && index >= 0 && index < current.fiveActs.length) current.fiveActs[index] = input.value; }); data.storyboard.outline = JSON.stringify(current, null, 2); } document.querySelectorAll('[data-shot-field]').forEach(input => { const shot = data.storyboard.shots.find(item => item.id === input.dataset.shotId); if (shot) shot[input.dataset.shotField] = input.value; }); document.querySelectorAll('[data-video-field]').forEach(input => { const item = data.videoScripts.find(value => value.id === input.dataset.videoId); if (item) item[input.dataset.videoField] = input.value; }); writeWorkspace(pipeline, data); return data; }

  async function persistGeneratedScript(pipeline, text, useBackboneS2, mode, signal) {
    const summary = mode === 'revise' ? '剧本已按审核意见修改并保存' : '剧本模型生成已完成';
    const result = useBackboneS2
      ? await saveStageContent(pipeline, 'S2', {text}, {summary, signal})
      : await completeStage('script', pipeline.pipeline_id, {text, message: summary});
    if (result?.locked) {
      const target = result.pipeline || pipeline;
      const local = readWorkspace(target);
      local.scriptOutput = text;
      local.scriptLocalLocked = result.status || 'completed';
      writeWorkspace(target, local);
      render();
      toast(`已生成并保存在本地草稿，后端阶段已锁定未写入（${LEGACY_STAGE_LOCKED_MSG}）`, false);
      return result;
    }
    const target = result?.pipeline || pipeline;
    const local = readWorkspace(target);
    if (local.scriptLocalLocked) {
      local.scriptLocalLocked = '';
      writeWorkspace(target, local);
    }
    toast(mode === 'revise' ? '已按审核意见重新生成剧本，旧版本仍保留' : '剧本已生成并自动保存，点击送审继续');
    return result;
  }
  async function startStageIfNeeded(stage, pipeline, options = {}) {
    if (isVirtualPipeline(pipeline)) { pipeline = await ensurePersistedPipeline(pipeline); }
    const current = stageFor(pipeline, stage);
    const norm = stageStatusNormalized(current.status);
    if (norm === 'pending' || norm === 'failed') {
      await startStage(stage, pipeline.pipeline_id, options);
      const next = currentPipeline();
      if (stage === 'assets') ensureAssetRun(next);
      return {locked: false, status: 'running', pipeline: next};
    }
    if (norm === 'running') {
      options.onAccepted?.();
      if (stage === 'assets') ensureAssetRun(pipeline);
      return {locked: false, status: 'running', pipeline};
    }
    // completed / cancelled 终态绝不盲发 /start，返回显式 locked 标记供调用方如实提示
    return {locked: true, status: norm, pipeline};
  }
  async function stopStage(pipeline, stageKey, automatic = false) {
    const target = pipelineFor(pipeline?.pipeline_id);
    if (!target) throw new Error('未找到剧集流水线');
    const backbone = findBackboneStage(target, stageKey);
    const activeExtract = state.assetExtraction && state.assetExtraction.pipelineId === target.pipeline_id ? state.assetExtraction : null;
    if (activeExtract) {
      state.assetExtractionSeq += 1;
      activeExtract.controller?.abort();
      state.assetExtraction = null;
    }
    const run = ensureAssetRun(target);
    if (run) {
      run.stopRequested = true;
      if (run.timer) window.clearTimeout(run.timer);
      if (run.autoStopTimer) window.clearTimeout(run.autoStopTimer);
      if (run.controller) run.controller.abort();
    }
    if (stageHasContentModel(backbone)) {
      clearAssetPoll(target.pipeline_id);
      render();
      toast('已取消本次请求，已保存的版本不受影响');
      return;
    }
    const stage = stageFor(target, stageKey);
    const norm = stageStatusNormalized(stage.status);
    if (norm === 'completed' || norm === 'cancelled') {
      clearAssetPoll(target.pipeline_id);
      toast(norm === 'completed' ? '当前阶段已完成，无需停止' : '当前阶段已处于停止终态');
      return;
    }
    toast(automatic ? '资产生成超过 2 分钟，正在自动停止' : '正在停止资产生成，等待后台确认');
    try {
      const result = await api(`/api/episode-pipelines/${encodeURIComponent(target.pipeline_id)}/stages/${encodeURIComponent(stageKey)}/cancel`, {method: 'POST', headers: {'Content-Type': 'application/json'}, body: JSON.stringify({expected_version: stage.version || 1, message: automatic ? '资产生成超时自动停止' : '用户手动停止资产生成'})});
      await loadPipelines();
      const finalStatus = stageStatusNormalized(result.stage?.status || stageFor(currentPipeline(), stageKey).status || '');
      toast(finalStatus === 'completed' ? '资产生成已完成，无需停止' : (automatic ? '资产生成已自动停止，可重新执行' : '资产生成已停止，可重新执行'));
    } catch (error) {
      if ((error?.code || error?.detail?.code) === 'VERSION_CONFLICT') {
        if (run) run.stopRequested = false;
        await recoverStageVersionConflict(error);
      }
      throw error;
    } finally {
      clearAssetPoll(target.pipeline_id);
    }
  }
  async function completeStage(stage, pipelineId, payload = {}) {
    const pipeline = pipelineFor(pipelineId);
    if (!pipeline) throw new Error('未找到剧集流水线');
    const requestedStatus = payload.status === undefined ? 'completed' : String(payload.status);
    if (requestedStatus !== 'completed' && requestedStatus !== 'failed') {
      throw new Error(`非法阶段完成状态：${requestedStatus}（仅允许 completed 或 failed）`);
    }
    const current = stageFor(pipeline, stage);
    const normCurrent = stageStatusNormalized(current.status);
    if (normCurrent === 'completed' || normCurrent === 'cancelled') {
      await loadPipelines();
      return {locked: true, status: normCurrent, pipeline: pipelineFor(pipelineId) || pipeline};
    }
    if (normCurrent === 'pending' || normCurrent === 'failed') {
      await startStage(stage, pipeline.pipeline_id);
    }
    const fresh = stageFor(pipelineFor(pipelineId), stage);
    const normFresh = stageStatusNormalized(fresh.status);
    if (normFresh !== 'running' && normFresh !== 'failed') {
      await loadPipelines();
      return {locked: true, status: normFresh, pipeline: pipelineFor(pipelineId) || pipeline};
    }
    try {
      await api(`/api/episode-pipelines/${encodeURIComponent(pipeline.pipeline_id)}/stages/${encodeURIComponent(stage)}/complete`, {method: 'POST', headers: {'Content-Type': 'application/json'}, body: JSON.stringify({status: requestedStatus, output_asset_ids: payload.assets || [], output_text: String(payload.text || ''), source_job_id: String(payload.sourceJobId || ''), message: String(payload.message || ''), expected_version: fresh.version || 1})});
    } catch (error) {
      await recoverStageVersionConflict(error);
      throw error;
    }
    await loadPipelines();
    return {locked: false, status: requestedStatus, pipeline: pipelineFor(pipelineId) || pipeline};
  }
  async function reloadSinglePipeline(pipelineId, options = {}) {
    if (options.signal?.aborted) {
      const err = new Error('已取消本次请求');
      err.name = 'AbortError';
      throw err;
    }
    try {
      const fetchOpts = options.signal ? {signal: options.signal} : undefined;
      const fresh = await api(`/api/episode-pipelines/${encodeURIComponent(pipelineId)}`, fetchOpts);
      if (options.signal?.aborted) {
        const err = new Error('已取消本次请求');
        err.name = 'AbortError';
        throw err;
      }
      if (fresh && fresh.pipeline_id) {
        const idx = state.pipelines.findIndex(item => item.pipeline_id === fresh.pipeline_id);
        if (idx >= 0) state.pipelines[idx] = fresh;
        else state.pipelines.push(fresh);
        if (state.selected?.pipeline_id === fresh.pipeline_id || state.selectedPipelineId === fresh.pipeline_id) {
          state.selected = fresh;
        }
        return fresh;
      }
    } catch (error) {
      if (options.signal?.aborted || error?.name === 'AbortError') throw error;
      // 兼容仅 mock 列表接口的旧宿主，回退到 loadPipelines
    }
    if (options.signal?.aborted) {
      const err = new Error('已取消本次请求');
      err.name = 'AbortError';
      throw err;
    }
    await loadPipelines();
    return pipelineFor(pipelineId);
  }
  async function saveStageContent(pipeline, stageCode, contentPayload, options = {}) {
    if (!pipeline) throw new Error('未找到剧集流水线');
    const isCancelled = () => Boolean(options.signal?.aborted || (typeof options.isCurrent === 'function' && !options.isCurrent()));
    const makeAbortError = () => {
      const err = new Error('已取消本次请求');
      err.name = 'AbortError';
      return err;
    };
    if (isCancelled()) throw makeAbortError();
    if (isVirtualPipeline(pipeline)) {
      pipeline = await ensurePersistedPipeline(pipeline);
      if (isCancelled()) throw makeAbortError();
    }
    const upperCode = String(stageCode || '').toUpperCase();
    const legacyKey = STAGE_CODE_TO_LEGACY[upperCode] || String(stageCode || '').toLowerCase();
    const backboneStage = findBackboneStage(pipeline, upperCode);

    if (stageHasContentModel(backboneStage)) {
      const expectedVersion = Number(backboneStage.version) || 1;
      const contentObj = upperCode === 'S3'
        ? {
            assets: Array.isArray(contentPayload?.assets) ? contentPayload.assets : [],
            source_script_version: contentPayload?.source_script_version ?? null,
            text: JSON.stringify({
              assets: Array.isArray(contentPayload?.assets) ? contentPayload.assets : [],
              source_script_version: contentPayload?.source_script_version ?? null,
            }),
          }
        : {
            text: typeof contentPayload === 'string' ? contentPayload : String(contentPayload?.text || ''),
          };
      if (isCancelled()) throw makeAbortError();
      let putResp;
      try {
        const putInit = {
          method: 'PUT',
          headers: {'Content-Type': 'application/json'},
          body: JSON.stringify({
            content: contentObj,
            expected_version: expectedVersion,
            summary: String(options.summary || ''),
          }),
        };
        if (options.signal) putInit.signal = options.signal;
        putResp = await api(`/api/episode-pipelines/${encodeURIComponent(pipeline.pipeline_id)}/stages/${encodeURIComponent(upperCode)}`, putInit);
      } catch (error) {
        if (isCancelled() || error?.name === 'AbortError') throw makeAbortError();
        await recoverStageVersionConflict(error);
        throw error;
      }
      if (isCancelled()) throw makeAbortError();
      const reloaded = await reloadSinglePipeline(pipeline.pipeline_id, {signal: options.signal});
      if (isCancelled()) throw makeAbortError();
      const reloadedStage = findBackboneStage(reloaded, upperCode);
      const nextVersion = Number(reloadedStage?.version ?? putResp?.version ?? (expectedVersion + 1));
      if (upperCode === 'S2') {
        const expectedText = String(contentObj.text || '').trim();
        const actualText = stageContentText(reloadedStage);
        if (actualText !== expectedText) {
          throw new Error('后端 S2 回读校验不一致，请刷新页面后重试');
        }
        if (isCancelled()) throw makeAbortError();
        const local = readWorkspace(reloaded);
        local.scriptOutput = contentObj.text;
        local.scriptSyncedAt = Date.now();
        local.scriptSyncedVersion = nextVersion;
        local.scriptLocalLocked = '';
        writeWorkspace(reloaded, local);
      } else if (upperCode === 'S3') {
        const readAssets = backendS3Assets(reloaded);
        const s3Matched = readAssets.length === contentObj.assets.length && contentObj.assets.every((item, idx) => {
          const actual = readAssets[idx];
          return actual
            && String(actual.name || '').trim() === String(item.name || '').trim()
            && String(actual.type || '').trim() === String(item.type || '').trim()
            && String(actual.prompt || '').trim() === String(item.prompt || '').trim();
        });
        if (!s3Matched) {
          throw new Error('后端 S3 资产回读校验不一致，请刷新页面后重试');
        }
        if (isCancelled()) throw makeAbortError();
        const local = readWorkspace(reloaded);
        local.assets = contentObj.assets;
        local.localAssetsDraft = [];
        local.assetsSyncedAt = Date.now();
        local.assetsSyncedVersion = nextVersion;
        local.assetsLocalDraftOnly = false;
        local.assetsLockedStatus = '';
        writeWorkspace(reloaded, local);
      }
      if (isCancelled()) throw makeAbortError();
      render();
      postStageUpdatedToParent(legacyKey, { stageCode: upperCode, version: nextVersion });
      return {mode: 'backbone', locked: false, pipeline: reloaded, stage: reloadedStage, version: nextVersion};
    }

    // 模式 B：兼容不含 current_content 的旧后端
    if (isCancelled()) throw makeAbortError();
    const legacyStage = stageFor(pipeline, legacyKey);
    const norm = stageStatusNormalized(legacyStage.status);
    const markLegacyLockedDraft = (targetPipeline, lockedStatus) => {
      const local = readWorkspace(targetPipeline);
      if (upperCode === 'S3' && Array.isArray(contentPayload?.assets)) {
        local.localAssetsDraft = contentPayload.assets;
        local.assetsLocalDraftOnly = true;
        local.assetsLockedStatus = lockedStatus;
      } else if (upperCode === 'S2') {
        local.scriptOutput = typeof contentPayload === 'string' ? contentPayload : String(contentPayload?.text || '');
        local.scriptLocalLocked = lockedStatus;
      }
      writeWorkspace(targetPipeline, local);
      render();
    };
    if (norm === 'completed' || norm === 'cancelled') {
      markLegacyLockedDraft(pipeline, norm);
      if (!options.silentLockToast) toast(LEGACY_STAGE_LOCKED_MSG, false);
      return {mode: 'legacy_locked', locked: true, status: norm, pipeline, stage: legacyStage, version: Number(legacyStage.version) || 1};
    }
    const serialized = upperCode === 'S3'
      ? JSON.stringify({assets: Array.isArray(contentPayload?.assets) ? contentPayload.assets : [], source_script_version: contentPayload?.source_script_version ?? null})
      : (typeof contentPayload === 'string' ? contentPayload : String(contentPayload?.text || ''));
    const comp = await completeStage(legacyKey, pipeline.pipeline_id, {status: 'completed', text: serialized, message: String(options.summary || '阶段内容已保存')});
    if (isCancelled()) throw makeAbortError();
    if (comp?.locked) {
      const lockedPipeline = comp.pipeline || pipelineFor(pipeline.pipeline_id) || pipeline;
      markLegacyLockedDraft(lockedPipeline, comp.status || 'completed');
      if (!options.silentLockToast) toast(LEGACY_STAGE_LOCKED_MSG, false);
      return {mode: 'legacy_locked', locked: true, status: comp.status || 'completed', pipeline: lockedPipeline, stage: stageFor(lockedPipeline, legacyKey), version: Number(stageFor(lockedPipeline, legacyKey)?.version) || 1};
    }
    const reloaded = comp?.pipeline || pipelineFor(pipeline.pipeline_id);
    const reloadedLegacy = stageFor(reloaded, legacyKey);
    if (upperCode === 'S3' && Array.isArray(contentPayload?.assets)) {
      const local = readWorkspace(reloaded);
      local.assets = contentPayload.assets;
      local.localAssetsDraft = [];
      local.assetsSyncedAt = Date.now();
      local.assetsLocalDraftOnly = false;
      local.assetsLockedStatus = '';
      writeWorkspace(reloaded, local);
    } else if (upperCode === 'S2') {
      const local = readWorkspace(reloaded);
      local.scriptLocalLocked = '';
      writeWorkspace(reloaded, local);
    }
    postStageUpdatedToParent(legacyKey, { stageCode: upperCode, version: Number(reloadedLegacy?.version) || 1 });
    return {mode: 'legacy', locked: false, pipeline: reloaded, stage: reloadedLegacy, version: Number(reloadedLegacy?.version) || 1};
  }
  async function syncLocalScriptToBackend(pipeline) {
    if (!pipeline || state.scriptSyncBusy) return;
    const data = updateInputData(pipeline);
    const text = String(q('[data-script-output]')?.value || data.scriptOutput || '').trim();
    if (!text) throw new Error('本地草稿为空，无需同步');
    state.scriptSyncBusy = true;
    render();
    try {
      const saved = await saveStageContent(pipeline, 'S2', {text}, {summary: '同步本地剧本草稿到 S2'});
      if (!saved.locked) {
        archiveScriptAsset(saved.pipeline, text);
        toast(`本地剧本已同步到后端 S2（版本 v${saved.version}）`);
      }
    } finally {
      state.scriptSyncBusy = false;
      render();
    }
  }
  async function adoptBackendScript(pipeline) {
    if (!pipeline) return;
    const backendText = backendScriptText(pipeline);
    if (!backendText) throw new Error('后端 S2 暂无已保存剧本');
    const data = localData(pipeline);
    data.scriptOutput = backendText;
    data.scriptSyncedAt = Date.now();
    writeWorkspace(pipeline, data);
    render();
    postStageSummaryToParent();
    postStageUpdatedToParent('script', { stageCode: 'S2' });
    toast('已采用后端 S2 剧本版本');
  }
  async function confirmScriptAndNext(pipeline) {
    if (!pipeline) { switchStep('assets'); return; }
    const data = updateInputData(pipeline);
    const editorVal = String(q('[data-script-output]')?.value || '').trim();
    const localText = editorVal || String(data.scriptOutput || '').trim();
    const backendText = backendScriptText(pipeline);
    if (localText && localText !== backendText) {
      const saved = await saveStageContent(pipeline, 'S2', {text: localText}, {summary: '确认剧本并进入资产'});
      if (!saved.locked) {
        archiveScriptAsset(saved.pipeline, localText);
      }
    }
    switchStep('assets');
  }
  async function saveScriptVersionEntry(pipeline) {
    const data = updateInputData(pipeline);
    const text = String(q('[data-script-output]')?.value || data.scriptOutput || '').trim();
    if (!text) throw new Error('请先填写剧本正文');
    data.scriptOutput = text;
    remember(pipeline, data, 'script-generated', {text: text.slice(0, 500)});
    const saved = await saveStageContent(pipeline, 'S2', {text}, {summary: '手动保存剧本版本'});
    archiveScriptAsset(saved.pipeline || pipeline, text);
    render();
    if (!saved.locked) {
      toast(`当前剧本版本已保存到后端 S2（v${saved.version}）并归档`);
    }
  }

    return {
      adoptBackendScript,
      completeStage,
      confirmScriptAndNext,
      persistGeneratedScript,
      reloadSinglePipeline,
      saveScriptVersionEntry,
      saveStageContent,
      startStageIfNeeded,
      stopStage,
      syncLocalScriptToBackend,
      updateInputData
    };
  };
})();
