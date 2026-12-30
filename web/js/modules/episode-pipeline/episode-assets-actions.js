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

  mods.assetsActions = function (ctx) {
    const { api, esc } = ctx;
    const assetTypeLabel = (...a) => ctx.assetTypeLabel(...a);
    const contextParams = (...a) => ctx.contextParams(...a);
    const currentPipeline = (...a) => ctx.currentPipeline(...a);
    const localData = (...a) => ctx.localData(...a);
    const pipelineFor = (...a) => ctx.pipelineFor(...a);
    const q = (...a) => ctx.q(...a);
    const render = (...a) => ctx.render(...a);
    const selectedProviderModel = (...a) => ctx.selectedProviderModel(...a);
    const stageFor = (...a) => ctx.stageFor(...a);
    const state = ctx.state;
    const toast = (...a) => ctx.toast(...a);
    const writeWorkspace = (...a) => ctx.writeWorkspace(...a);

  // 即梦 CLI 与 HTTP 代理资产卡片生图、轮询与本地落盘实现
  const JIMENG_IMAGE_POLL_INTERVAL_MS = 2500;
  const JIMENG_IMAGE_POLL_MAX_ATTEMPTS = 48;
  const JIMENG_IMAGE_POLL_TIMEOUT_MS = 120000;
  const JIMENG_COMPLETED_STATUSES = new Set(['completed', 'succeeded', 'success', 'done', 'finished']);
  const JIMENG_FAILED_STATUSES = new Set(['failed', 'fail', 'error', 'canceled', 'cancelled', 'rejected', 'interrupted']);
  const NON_JIMENG_IMAGE_PROTOCOL_ERROR = '当前图片模型协议暂未接入服务端生图，请切换即梦 CLI 或 OpenAI 兼容图片平台';
  const HTTP_PROXY_IMAGE_PROTOCOLS = new Set(['openai', 'apimart', 'grok']);
  const SUPPORTED_HTTP_IMAGE_REQUEST_MODES = new Set(['', 'openai', 'openai-json', 'newapi-sync-image']);
  const assetImageRuns = new Map();
  let assetImageRunSeq = 0;
  let assetImageScopeGeneration = 0;
  function assetImageRunKey(pipelineId, assetId) { return `${String(pipelineId || '')}\u0000${String(assetId || '')}`; }
  function isCurrentAssetImageRun(key, runGeneration, scopeGeneration) {
    if (scopeGeneration !== assetImageScopeGeneration) return false;
    const active = assetImageRuns.get(key);
    return Boolean(active && active.generation === runGeneration);
  }
  function clearAssetImageRun(key, runGeneration = null) {
    const active = assetImageRuns.get(key);
    if (!active) return;
    if (runGeneration !== null && active.generation !== runGeneration) return;
    if (active.timer) window.clearTimeout(active.timer);
    assetImageRuns.delete(key);
  }
  function invalidateAssetImageRuns() {
    assetImageScopeGeneration += 1;
    const activeRuns = [...assetImageRuns.values()];
    assetImageRuns.clear();
    for (const active of activeRuns) {
      if (active.timer) window.clearTimeout(active.timer);
      if (active.pipeline && active.assetId) {
        rollbackAssetImageState(active.pipeline, active.assetId, active.snapshot, {skipRender: true});
      }
      try { active.controller?.abort(); } catch (_) {}
      try { active.cancel?.(); } catch (_) {}
    }
  }
  function resolveProviderProtocol(selection) {
    const direct = String(selection?.protocol || '').trim().toLowerCase();
    if (direct) return direct;
    const providerId = String(selection?.provider_id || '').trim();
    if (!providerId) return '';
    const matched = (state.providers || []).find(
      item => item && (String(item.provider_id || '') === providerId || String(item.id || '') === providerId)
    );
    return String(matched?.protocol || '').trim().toLowerCase();
  }
  function resolveProviderImageMode(selection) {
    const direct = String(selection?.image_request_mode || '').trim().toLowerCase();
    if (direct) return direct;
    const providerId = String(selection?.provider_id || '').trim();
    if (!providerId) return 'openai';
    const matched = (state.providers || []).find(
      item => item && (String(item.provider_id || '') === providerId || String(item.id || '') === providerId)
    );
    return String(matched?.image_request_mode || 'openai').trim().toLowerCase();
  }
  function isSupportedHttpImageSelection(selection) {
    const protocol = resolveProviderProtocol(selection);
    if (!HTTP_PROXY_IMAGE_PROTOCOLS.has(protocol)) return false;
    return SUPPORTED_HTTP_IMAGE_REQUEST_MODES.has(resolveProviderImageMode(selection));
  }
  function isSupportedAssetImageSelection(selection) {
    const protocol = resolveProviderProtocol(selection);
    if (protocol === 'jimeng') return true;
    return isSupportedHttpImageSelection(selection);
  }
  function extractHttpImageUrl(payload) {
    const candidates = [
      payload?.urls?.[0],
      payload?.url,
      payload?.images?.[0],
      (payload?.image_items || [])[0]?.url,
    ];
    for (const candidate of candidates) {
      const value = String(candidate || '').trim();
      if (/^https?:\/\//i.test(value)) return value;
    }
    return '';
  }
  function jimengTaskErrorMessage(payload, fallback) {
    const raw = payload?.raw && typeof payload.raw === 'object' ? payload.raw : null;
    const msg = payload?.error?.message || payload?.error || payload?.message || raw?.error?.message || raw?.error || raw?.message || '';
    return String(msg || fallback).trim();
  }
  function commitAssetImageState(pipeline, assetId, updater, opts = {}) {
    const freshData = localData(pipeline);
    const target = freshData.assets.find(value => value.id === assetId);
    if (!target) return null;
    updater(target);
    writeWorkspace(pipeline, freshData);
    if (!opts.skipRender && currentPipeline()?.pipeline_id === pipeline?.pipeline_id) {
      try { render(); } catch (_) {}
    }
    return target;
  }
  function rollbackAssetImageState(pipeline, assetId, snapshot, opts = {}) {
    return commitAssetImageState(pipeline, assetId, target => {
      if (snapshot?.prevPreview) {
        target.status = 'ready';
        target.preview = snapshot.prevPreview;
        target.assetId = snapshot.prevAssetId || '';
      } else {
        target.status = 'pending';
        target.preview = '';
        target.assetId = '';
      }
    }, opts);
  }
  async function persistAndCommitJimengImage(pipeline, assetId, itemName, remoteUrl, context, guard) {
    if (!isCurrentAssetImageRun(guard.key, guard.runGeneration, guard.scopeGeneration)) return false;
    const projectId = String(context?.project_id || '').trim();
    if (!projectId) {
      const committed = commitAssetImageState(pipeline, assetId, target => {
        target.preview = remoteUrl;
        target.assetId = '';
        target.status = 'ready';
      });
      if (committed) toast(`${committed.name || itemName} 已生成（未绑定项目，当前仅展示临时外链）`);
      return Boolean(committed);
    }
    try {
      const persisted = await api('/api/online-image', {
        method: 'POST',
        headers: {'Content-Type': 'application/json'},
        body: JSON.stringify({url: remoteUrl, project_id: projectId}),
        signal: guard.controller.signal,
      });
      if (!isCurrentAssetImageRun(guard.key, guard.runGeneration, guard.scopeGeneration)) return false;
      const localAssetId = String(persisted?.asset_id || '').trim();
      const outputPath = String(persisted?.output || '').trim();
      if (!localAssetId && !outputPath) {
        throw new Error('本地落盘未返回有效本地地址');
      }
      const localUrl = localAssetId
        ? `/api/asset-registry/assets/${encodeURIComponent(localAssetId)}/media`
        : `/api/download-output?path=${encodeURIComponent(outputPath)}`;
      const committed = commitAssetImageState(pipeline, assetId, target => {
        target.assetId = localAssetId;
        target.preview = localUrl;
        target.status = 'ready';
      });
      if (committed) toast(`${committed.name || itemName} 已生成并落盘到本地项目`);
      return Boolean(committed);
    } catch (persistError) {
      if (!isCurrentAssetImageRun(guard.key, guard.runGeneration, guard.scopeGeneration) || persistError?.name === 'AbortError') {
        return false;
      }
      const reason = String(persistError?.message || '未知错误').trim();
      const committed = commitAssetImageState(pipeline, assetId, target => {
        target.preview = remoteUrl;
        target.assetId = '';
        target.status = 'ready';
      });
      if (committed) {
        toast(`${committed.name || itemName} 已生成，但本地落盘失败（${reason}），当前仅展示临时外链`, true);
      }
      return Boolean(committed);
    }
  }
  function pollJimengImageTask(pipeline, assetId, itemName, submitId, context, snapshot, guard) {
    return new Promise((resolve, reject) => {
      const startedAt = Date.now();
      let attempts = 0;
      let settled = false;
      const finishResolve = value => {
        if (settled) return;
        settled = true;
        clearAssetImageRun(guard.key, guard.runGeneration);
        resolve(value);
      };
      const finishReject = error => {
        if (settled) return;
        settled = true;
        clearAssetImageRun(guard.key, guard.runGeneration);
        reject(error);
      };
      const active = assetImageRuns.get(guard.key);
      if (active && active.generation === guard.runGeneration) {
        active.submitId = submitId;
        active.cancel = () => finishResolve(false);
      }
      const step = async () => {
        if (!isCurrentAssetImageRun(guard.key, guard.runGeneration, guard.scopeGeneration)) {
          finishResolve(false);
          return;
        }
        attempts += 1;
        try {
          const snapshotResult = await api(`/api/jimeng/tasks/${encodeURIComponent(submitId)}`, {
            signal: guard.controller.signal,
          });
          if (!isCurrentAssetImageRun(guard.key, guard.runGeneration, guard.scopeGeneration)) {
            finishResolve(false);
            return;
          }
          const taskStatus = String(snapshotResult?.status || '').trim().toLowerCase();
          const remoteUrl = extractHttpImageUrl(snapshotResult);
          if (JIMENG_COMPLETED_STATUSES.has(taskStatus)) {
            if (!remoteUrl) {
              throw new Error('即梦生图任务已完成但未返回图片地址');
            }
            const ok = await persistAndCommitJimengImage(pipeline, assetId, itemName, remoteUrl, context, guard);
            finishResolve(ok);
            return;
          }
          if (JIMENG_FAILED_STATUSES.has(taskStatus)) {
            throw new Error(jimengTaskErrorMessage(snapshotResult, '即梦生图任务失败'));
          }
          const elapsed = Date.now() - startedAt;
          if (attempts >= JIMENG_IMAGE_POLL_MAX_ATTEMPTS || elapsed >= JIMENG_IMAGE_POLL_TIMEOUT_MS) {
            throw new Error('即梦生图轮询超时，请稍后重试');
          }
          const entry = assetImageRuns.get(guard.key);
          if (!entry || entry.generation !== guard.runGeneration || guard.scopeGeneration !== assetImageScopeGeneration) {
            finishResolve(false);
            return;
          }
          entry.timer = window.setTimeout(() => { void step(); }, JIMENG_IMAGE_POLL_INTERVAL_MS);
        } catch (error) {
          if (!isCurrentAssetImageRun(guard.key, guard.runGeneration, guard.scopeGeneration) || error?.name === 'AbortError') {
            finishResolve(false);
            return;
          }
          rollbackAssetImageState(pipeline, assetId, snapshot);
          toast(error?.message || '即梦生图失败', true);
          const handledError = error instanceof Error ? error : new Error(String(error || '即梦生图失败'));
          handledError._jimengHandled = true;
          finishReject(handledError);
        }
      };
      const entry = assetImageRuns.get(guard.key);
      if (!entry || entry.generation !== guard.runGeneration || guard.scopeGeneration !== assetImageScopeGeneration) {
        finishResolve(false);
        return;
      }
      entry.timer = window.setTimeout(() => { void step(); }, JIMENG_IMAGE_POLL_INTERVAL_MS);
    });
  }
  async function runEpisodeAssetGenerate(pipeline, assetId, options = {}) {
    const data = localData(pipeline);
    const item = data.assets.find(value => value.id === assetId);
    if (!item) throw new Error('未找到对应资产卡片');
    const selection = selectedProviderModel(pipeline, 'asset_image', 'image');
    if (!selection.provider_id || !selection.model) throw new Error('请先选择图片模型');
    const protocol = resolveProviderProtocol(selection);
    if (protocol !== 'jimeng') {
      if (!isSupportedHttpImageSelection(selection)) {
        const protocolError = new Error(NON_JIMENG_IMAGE_PROTOCOL_ERROR);
        if (!item.preview && item.status !== 'pending') {
          commitAssetImageState(pipeline, assetId, target => { target.status = 'pending'; });
        }
        toast(protocolError.message, true);
        if (options.rethrow) throw protocolError;
        return false;
      }
    }
    const key = assetImageRunKey(pipeline?.pipeline_id, assetId);
    if (assetImageRuns.has(key)) return false;
    const snapshot = {
      prevStatus: String(item.status || 'pending'),
      prevPreview: String(item.preview || ''),
      prevAssetId: String(item.assetId || ''),
    };
    const itemName = String(item.name || assetId);
    const promptText = String(item.prompt || '').trim();
    const runGeneration = ++assetImageRunSeq;
    const scopeGeneration = assetImageScopeGeneration;
    const controller = new AbortController();
    const guard = {key, runGeneration, scopeGeneration, controller};
    assetImageRuns.set(key, {
      generation: runGeneration,
      controller,
      timer: 0,
      pipeline,
      pipelineId: String(pipeline?.pipeline_id || ''),
      assetId: String(assetId || ''),
      snapshot,
      submitId: '',
      cancel: null,
    });
    commitAssetImageState(pipeline, assetId, target => { target.status = 'running'; });
    try {
      const context = contextParams(pipeline, stageFor(pipeline, 'assets'));
      if (isSupportedHttpImageSelection(selection)) {
        const projectId = String(context?.project_id || '').trim();
        if (!projectId) {
          throw new Error('当前剧集未绑定项目，无法通过服务端代理落盘生图');
        }
        const result = await api('/api/ai/images/generate', {
          method: 'POST',
          headers: {'Content-Type': 'application/json'},
          body: JSON.stringify({
            provider_id: selection.provider_id,
            model: selection.model,
            prompt: promptText,
            project_id: projectId,
            aspect_ratio: '1:1',
            bucket: '02_references',
            name: itemName,
          }),
          signal: controller.signal,
        });
        if (!isCurrentAssetImageRun(key, runGeneration, scopeGeneration)) {
          clearAssetImageRun(key, runGeneration);
          return false;
        }
        const localAssetId = String(result?.asset_id || '').trim();
        const previewUrl = String(result?.preview_url || '').trim()
          || (localAssetId ? `/api/asset-registry/assets/${encodeURIComponent(localAssetId)}/media` : '');
        if (!localAssetId || !previewUrl) {
          throw new Error('服务端生图未返回有效本地资产地址');
        }
        const committed = commitAssetImageState(pipeline, assetId, target => {
          target.assetId = localAssetId;
          target.preview = previewUrl;
          target.status = 'ready';
        });
        clearAssetImageRun(key, runGeneration);
        if (committed) toast(`${committed.name || itemName} 已生成并落盘到本地项目`);
        return Boolean(committed);
      }
      const result = await api('/api/jimeng/images/generate', {
        method: 'POST',
        headers: {'Content-Type': 'application/json'},
        body: JSON.stringify({
          prompt: promptText,
          provider_id: selection.provider_id,
          model: selection.model,
          aspect_ratio: '1:1',
          poll_seconds: 0,
        }),
        signal: controller.signal,
      });
      if (!isCurrentAssetImageRun(key, runGeneration, scopeGeneration)) {
        clearAssetImageRun(key, runGeneration);
        return false;
      }
      const taskStatus = String(result?.status || '').trim().toLowerCase();
      const remoteUrl = extractHttpImageUrl(result);
      if (JIMENG_FAILED_STATUSES.has(taskStatus)) {
        throw new Error(jimengTaskErrorMessage(result, '即梦生图任务提交失败'));
      }
      if (JIMENG_COMPLETED_STATUSES.has(taskStatus)) {
        if (!remoteUrl) throw new Error('即梦生图任务已完成但未返回图片地址');
        const ok = await persistAndCommitJimengImage(pipeline, assetId, itemName, remoteUrl, context, guard);
        clearAssetImageRun(key, runGeneration);
        return ok;
      }
      if (remoteUrl && !result?.submit_id) {
        const ok = await persistAndCommitJimengImage(pipeline, assetId, itemName, remoteUrl, context, guard);
        clearAssetImageRun(key, runGeneration);
        return ok;
      }
      const submitId = String(result?.submit_id || '').trim();
      if (submitId) {
        toast(`${itemName} 已提交即梦生图，正在轮询结果...`);
        return await pollJimengImageTask(pipeline, assetId, itemName, submitId, context, snapshot, guard);
      }
      throw new Error('即梦生图未返回图片地址或任务编号');
    } catch (error) {
      if (error?._jimengHandled) {
        clearAssetImageRun(key, runGeneration);
        if (options.rethrow) throw error;
        return false;
      }
      if (!isCurrentAssetImageRun(key, runGeneration, scopeGeneration) || error?.name === 'AbortError') {
        clearAssetImageRun(key, runGeneration);
        return false;
      }
      clearAssetImageRun(key, runGeneration);
      rollbackAssetImageState(pipeline, assetId, snapshot);
      toast(error?.message || '图片生成失败', true);
      if (options.rethrow) throw error;
      return false;
    }
  }


  function assetRecord(pipelineId, assetId) { const pipeline = pipelineFor(pipelineId); if (!pipeline) return null; const data = localData(pipeline); const item = data.assets.find(value => value.id === assetId); return item ? {pipeline, data, item} : null; }
  function openAssetDetail(pipelineId, assetId, returnFocus = null) { const record = assetRecord(pipelineId, assetId); const dialog = q('#assetDetailDialog'); if (!record || !dialog) return; state.detailReturnFocus = returnFocus || document.activeElement; dialog.dataset.pipelineId = record.pipeline.pipeline_id; dialog.dataset.assetId = record.item.id; dialog.innerHTML = `<form method="dialog" class="asset-detail-shell" data-floating-content><div class="asset-detail-head"><div><span class="asset-detail-kicker">资产设定</span><h2>${esc(record.item.name)}</h2><p>${esc(assetTypeLabel(record.item.type))} · ${esc(record.item.status === 'ready' ? '图片已生成' : '图片待生成')}</p></div><button class="hw-btn hw-btn-icon" type="button" data-asset-detail-close aria-label="关闭资产详情" title="关闭">×</button></div><div class="asset-detail-body"><div class="asset-detail-media ${record.item.preview ? 'has-image' : ''}">${record.item.preview ? `<img data-detail-image src="${esc(record.item.preview)}" alt="${esc(record.item.name)}" title="双击查看大图">` : '<div class="asset-placeholder"><span>待生成图片</span><small>保存设定后可生成资产</small></div>'}</div><div class="asset-detail-fields"><label>资产名称<input data-asset-detail-field="name" value="${esc(record.item.name)}"></label><label>资产类型<select data-asset-detail-field="type"><option value="character"${record.item.type === 'character' ? ' selected' : ''}>角色</option><option value="scene"${record.item.type === 'scene' ? ' selected' : ''}>场景</option><option value="prop"${record.item.type === 'prop' ? ' selected' : ''}>道具</option><option value="other"${record.item.type === 'other' ? ' selected' : ''}>其他</option></select></label><label>资产设定提示词<textarea data-asset-detail-field="prompt" rows="9">${esc(record.item.prompt)}</textarea></label></div></div><div class="asset-detail-actions"><button class="hw-btn" type="button" data-asset-detail-regenerate data-pipeline-id="${esc(record.pipeline.pipeline_id)}" data-asset-id="${esc(record.item.id)}">重新生成</button><span></span><button class="hw-btn" type="button" data-asset-detail-close>取消</button><button class="hw-btn hw-btn-gold" type="button" data-asset-detail-save>保存修改</button></div></form>`; if (!dialog.open) dialog.showModal(); dialog.querySelector('[data-asset-detail-field="name"]')?.focus(); }
  function openAssetImage(pipelineId, assetId) { const record = assetRecord(pipelineId, assetId); const dialog = q('#assetImageDialog'); if (!record || !record.item.preview || !dialog) return; dialog.innerHTML = `<div class="asset-image-shell" data-floating-content><div class="asset-image-head"><strong>${esc(record.item.name)}</strong><button class="hw-btn hw-btn-icon" type="button" data-asset-image-close aria-label="关闭图片预览" title="关闭">×</button></div><img src="${esc(record.item.preview)}" alt="${esc(record.item.name)}"><p>双击卡片可编辑设定，点击空白关闭预览</p></div>`; if (!dialog.open) dialog.showModal(); }
  function saveAssetDetail(dialog) { const record = assetRecord(dialog.dataset.pipelineId, dialog.dataset.assetId); if (!record) throw new Error('资产卡片已不存在'); const name = String(dialog.querySelector('[data-asset-detail-field="name"]')?.value || '').trim(); const prompt = String(dialog.querySelector('[data-asset-detail-field="prompt"]')?.value || '').trim(); const type = String(dialog.querySelector('[data-asset-detail-field="type"]')?.value || 'other'); if (!name) throw new Error('资产名称不能为空'); if (!prompt) throw new Error('资产设定提示词不能为空'); record.item.name = name; record.item.prompt = prompt; record.item.type = ['character', 'scene', 'prop', 'other'].includes(type) ? type : 'other'; writeWorkspace(record.pipeline, record.data); dialog.close(); render(); toast('资产设定已保存'); }
  function closeAssetDialog(dialog) { if (dialog?.open) dialog.close(); }

    return {
      HTTP_PROXY_IMAGE_PROTOCOLS,
      JIMENG_COMPLETED_STATUSES,
      JIMENG_FAILED_STATUSES,
      JIMENG_IMAGE_POLL_INTERVAL_MS,
      JIMENG_IMAGE_POLL_MAX_ATTEMPTS,
      JIMENG_IMAGE_POLL_TIMEOUT_MS,
      NON_JIMENG_IMAGE_PROTOCOL_ERROR,
      SUPPORTED_HTTP_IMAGE_REQUEST_MODES,
      assetImageRunKey,
      assetImageRuns,
      assetRecord,
      clearAssetImageRun,
      closeAssetDialog,
      commitAssetImageState,
      extractHttpImageUrl,
      getAssetImageScopeGeneration: () => assetImageScopeGeneration,
      invalidateAssetImageRuns,
      isCurrentAssetImageRun,
      isSupportedAssetImageSelection,
      isSupportedHttpImageSelection,
      jimengTaskErrorMessage,
      openAssetDetail,
      openAssetImage,
      persistAndCommitJimengImage,
      pollJimengImageTask,
      resolveProviderImageMode,
      resolveProviderProtocol,
      rollbackAssetImageState,
      runEpisodeAssetGenerate,
      saveAssetDetail
    };
  };
})();
