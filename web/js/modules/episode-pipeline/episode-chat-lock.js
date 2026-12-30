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

  mods.chatLock = function (ctx) {
    const { STAGES, esc } = ctx;
    const assetTypeLabel = (...a) => ctx.assetTypeLabel(...a);
    const currentPipeline = (...a) => ctx.currentPipeline(...a);
    const generateAssets = (...a) => ctx.generateAssets(...a);
    const generateOutline = (...a) => ctx.generateOutline(...a);
    const generateScript = (...a) => ctx.generateScript(...a);
    const generateVideoScripts = (...a) => ctx.generateVideoScripts(...a);
    const localData = (...a) => ctx.localData(...a);
    const pipelineFor = (...a) => ctx.pipelineFor(...a);
    const postStageSummaryToParent = (...a) => ctx.postStageSummaryToParent(...a);
    const q = (...a) => ctx.q(...a);
    const render = (...a) => ctx.render(...a);
    const reviseScript = (...a) => ctx.reviseScript(...a);
    const reviseStoryboard = (...a) => ctx.reviseStoryboard(...a);
    const sendReview = (...a) => ctx.sendReview(...a);
    const setPending = (...a) => ctx.setPending(...a);
    const splitShots = (...a) => ctx.splitShots(...a);
    const state = ctx.state;
    const toast = (...a) => ctx.toast(...a);
    const writeWorkspace = (...a) => ctx.writeWorkspace(...a);

  function assetRecord(pipelineId, assetId) { const pipeline = pipelineFor(pipelineId); if (!pipeline) return null; const data = localData(pipeline); const item = data.assets.find(value => value.id === assetId); return item ? {pipeline, data, item} : null; }
  function openAssetDetail(pipelineId, assetId, returnFocus = null) { const record = assetRecord(pipelineId, assetId); const dialog = q('#assetDetailDialog'); if (!record || !dialog) return; state.detailReturnFocus = returnFocus || document.activeElement; dialog.dataset.pipelineId = record.pipeline.pipeline_id; dialog.dataset.assetId = record.item.id; dialog.innerHTML = `<form method="dialog" class="asset-detail-shell" data-floating-content><div class="asset-detail-head"><div><span class="asset-detail-kicker">资产设定</span><h2>${esc(record.item.name)}</h2><p>${esc(assetTypeLabel(record.item.type))} · ${esc(record.item.status === 'ready' ? '图片已生成' : '图片待生成')}</p></div><button class="hw-btn hw-btn-icon" type="button" data-asset-detail-close aria-label="关闭资产详情" title="关闭">×</button></div><div class="asset-detail-body"><div class="asset-detail-media ${record.item.preview ? 'has-image' : ''}">${record.item.preview ? `<img data-detail-image src="${esc(record.item.preview)}" alt="${esc(record.item.name)}" title="双击查看大图">` : '<div class="asset-placeholder"><span>待生成图片</span><small>保存设定后可生成资产</small></div>'}</div><div class="asset-detail-fields"><label>资产名称<input data-asset-detail-field="name" value="${esc(record.item.name)}"></label><label>资产类型<select data-asset-detail-field="type"><option value="character"${record.item.type === 'character' ? ' selected' : ''}>角色</option><option value="scene"${record.item.type === 'scene' ? ' selected' : ''}>场景</option><option value="prop"${record.item.type === 'prop' ? ' selected' : ''}>道具</option><option value="other"${record.item.type === 'other' ? ' selected' : ''}>其他</option></select></label><label>资产设定提示词<textarea data-asset-detail-field="prompt" rows="9">${esc(record.item.prompt)}</textarea></label></div></div><div class="asset-detail-actions"><button class="hw-btn" type="button" data-asset-detail-regenerate data-pipeline-id="${esc(record.pipeline.pipeline_id)}" data-asset-id="${esc(record.item.id)}">重新生成</button><span></span><button class="hw-btn" type="button" data-asset-detail-close>取消</button><button class="hw-btn hw-btn-gold" type="button" data-asset-detail-save>保存修改</button></div></form>`; if (!dialog.open) dialog.showModal(); dialog.querySelector('[data-asset-detail-field="name"]')?.focus(); }
  function openAssetImage(pipelineId, assetId) { const record = assetRecord(pipelineId, assetId); const dialog = q('#assetImageDialog'); if (!record || !record.item.preview || !dialog) return; dialog.innerHTML = `<div class="asset-image-shell" data-floating-content><div class="asset-image-head"><strong>${esc(record.item.name)}</strong><button class="hw-btn hw-btn-icon" type="button" data-asset-image-close aria-label="关闭图片预览" title="关闭">×</button></div><img src="${esc(record.item.preview)}" alt="${esc(record.item.name)}"><p>双击卡片可编辑设定，点击空白关闭预览</p></div>`; if (!dialog.open) dialog.showModal(); }
  function saveAssetDetail(dialog) { const record = assetRecord(dialog.dataset.pipelineId, dialog.dataset.assetId); if (!record) throw new Error('资产卡片已不存在'); const name = String(dialog.querySelector('[data-asset-detail-field="name"]')?.value || '').trim(); const prompt = String(dialog.querySelector('[data-asset-detail-field="prompt"]')?.value || '').trim(); const type = String(dialog.querySelector('[data-asset-detail-field="type"]')?.value || 'other'); if (!name) throw new Error('资产名称不能为空'); if (!prompt) throw new Error('资产设定提示词不能为空'); record.item.name = name; record.item.prompt = prompt; record.item.type = ['character', 'scene', 'prop', 'other'].includes(type) ? type : 'other'; writeWorkspace(record.pipeline, record.data); dialog.close(); render(); toast('资产设定已保存'); }
  function closeAssetDialog(dialog) { if (dialog?.open) dialog.close(); }
  function applyEmbeddedTheme(theme) {
    const normalized = theme === 'light' ? 'light' : 'dark';
    const isDark = normalized === 'dark';
    const root = document.documentElement;
    if (!root) return;
    root.setAttribute('data-theme', normalized);
    root.classList.toggle('studio-theme-dark', isDark);
    root.classList.toggle('theme-dark', isDark);
    root.classList.toggle('theme-light', !isDark);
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
  // 文本模型按钮防重入锁、请求序号、取消按钮与「进行中 / 取消中 / 空闲」三态区分。
  const CHAT_LOCK_GROUPS = [
    {key: 'scriptGeneration', label: '剧本生成中…', selector: '[data-stage-start="script"],[data-stage-retry="script"]', pendingKeys: ['scriptGeneration']},
    {key: 'scriptReview', label: '剧本送审中…', selector: '[data-script-review],[data-revise-script]', pendingKeys: ['scriptReview']},
    {key: 'assetsChat', label: '资产提取中…', selector: '[data-assets-refresh],[data-stage-start="assets"],[data-stage-retry="assets"]', pendingKeys: []},
    {key: 'storyboardPlan', label: '大纲生成中…', selector: '[data-outline-generate],[data-stage-start="video"],[data-stage-retry="video"]', pendingKeys: []},
    {key: 'shotsSplit', label: '分镜拆分中…', selector: '[data-shots-generate]', pendingKeys: []},
    {key: 'storyboardReview', label: '分镜审核中…', selector: '[data-storyboard-review],[data-revise-storyboard]', pendingKeys: ['storyboardReview']},
    {key: 'videoScripts', label: '视频脚本生成中…', selector: '[data-video-scripts-generate],[data-stage-start="audio_compose"],[data-stage-retry="audio_compose"]', pendingKeys: ['video_scripts', 'videoScripts']},
  ];
  const chatActionRuns = new Map();
  let chatActionSeq = 0;

  function chatAbortError() { const error = new Error('已取消本次请求'); error.name = 'AbortError'; return error; }
  function chatRunKey(pipelineId, lockKey) { return `${String(pipelineId || '')}:${String(lockKey || '')}`; }
  function chatGroupForKey(lockKey) { return CHAT_LOCK_GROUPS.find(item => item.key === lockKey) || null; }

  function clearChatPendingFor(pipelineId, pendingKeys, fallbackPipeline) {
    const targets = state.pipelines.filter(item => item.pipeline_id === pipelineId);
    if (fallbackPipeline && fallbackPipeline.pipeline_id === pipelineId && !targets.includes(fallbackPipeline)) targets.push(fallbackPipeline);
    for (const pipeline of targets) for (const key of pendingKeys) setPending(pipeline, key, '');
  }

  function setChatButtonLabel(button, label) {
    const spans = Array.from(button.children || []).filter(el => String(el.tagName || '').toUpperCase() === 'SPAN' && String(el.textContent || '').trim());
    if (spans.length) spans[0].textContent = label;
    else button.textContent = label;
  }

  function applyChatBusyButton(button, run) {
    if (button.dataset.chatIdleHtml === undefined) {
      button.dataset.chatIdleHtml = button.innerHTML;
      button.dataset.chatIdleDisabled = button.disabled ? '1' : '0';
    } else {
      // 每次先还原原始结构再写加载文案，保证含图标/多 span 的按钮不叠加偏差。
      button.innerHTML = button.dataset.chatIdleHtml;
    }
    button.disabled = true;
    button.setAttribute('aria-busy', 'true');
    button.setAttribute('data-chat-state', run.state);
    button.classList.add('is-loading', 'chat-action-busy');
    button.classList.toggle('chat-action-canceling', run.state === 'canceling');
    button.style.opacity = '0.72';
    button.style.cursor = run.state === 'canceling' ? 'wait' : 'progress';
    setChatButtonLabel(button, run.state === 'canceling' ? '取消中…' : run.busyLabel);
  }

  function restoreChatButton(button) {
    if (button.dataset.chatIdleHtml === undefined) return;
    button.innerHTML = button.dataset.chatIdleHtml;
    button.disabled = button.dataset.chatIdleDisabled === '1';
    delete button.dataset.chatIdleHtml;
    delete button.dataset.chatIdleDisabled;
    button.removeAttribute('aria-busy');
    button.removeAttribute('data-chat-state');
    button.classList.remove('is-loading', 'chat-action-busy', 'chat-action-canceling');
    button.style.opacity = '';
    button.style.cursor = '';
  }

  function syncChatActionControls(pipeline) {
    const root = q('#episodePipeline');
    if (!root) return;
    const pipelineId = String(pipeline?.pipeline_id || '');
    for (const group of CHAT_LOCK_GROUPS) {
      const buttons = Array.from(document.querySelectorAll(group.selector));
      Array.from(document.querySelectorAll('[data-chat-cancel]')).forEach(cancel => {
        if (cancel.dataset.chatCancel === group.key) cancel.remove();
      });
      const run = pipelineId ? chatActionRuns.get(chatRunKey(pipelineId, group.key)) : null;
      buttons.forEach(button => { if (run) applyChatBusyButton(button, run); else restoreChatButton(button); });
      if (!run || !buttons.length) continue;
      const primary = buttons.find(button => button.isConnected !== false) || buttons[0];
      const cancel = document.createElement('button');
      cancel.type = 'button';
      cancel.className = 'hw-btn chat-cancel-btn';
      cancel.setAttribute('data-chat-cancel', group.key);
      cancel.setAttribute('data-pipeline-id', pipelineId);
      cancel.setAttribute('data-state', run.state);
      cancel.setAttribute('aria-label', run.state === 'canceling' ? '正在取消本次请求' : '取消本次请求');
      cancel.disabled = run.state === 'canceling';
      cancel.textContent = run.state === 'canceling' ? '取消中…' : '取消本次请求';
      cancel.style.flex = '0 0 auto';
      cancel.style.maxWidth = '100%';
      cancel.style.whiteSpace = 'nowrap';
      cancel.style.borderColor = 'rgba(223, 195, 132, 0.55)';
      cancel.style.cursor = run.state === 'canceling' ? 'wait' : 'pointer';
      const parent = primary.parentNode;
      if (parent) {
        if (parent.style) { parent.style.flexWrap = 'wrap'; parent.style.maxWidth = '100%'; }
        parent.insertBefore(cancel, primary.nextSibling);
      }
    }
  }

  function startChatAction(pipeline, group, busyLabel, invoke) {
    if (!pipeline || !group) return Promise.resolve();
    const pipelineId = String(pipeline.pipeline_id || '');
    const key = chatRunKey(pipelineId, group.key);
    const existing = chatActionRuns.get(key);
    // 同组锁进行中（含取消未落定）：直接忽略重复派发，不新发请求。
    if (existing) return existing.promise;
    const run = {
      key, id: ++chatActionSeq, pipelineId, lockKey: group.key,
      busyLabel: busyLabel || group.label, pendingKeys: group.pendingKeys || [],
      controller: new AbortController(), state: 'running', promise: null,
    };
    chatActionRuns.set(key, run);
    const pipelineForRun = () => state.pipelines.find(item => item.pipeline_id === pipelineId) || pipeline;
    syncChatActionControls(pipelineForRun());
    run.promise = (async () => {
      try {
        const result = await invoke(pipelineForRun(), run.controller.signal, () => chatActionRuns.get(key)?.id === run.id && !run.controller.signal.aborted);
        if (run.controller.signal.aborted && !result?.cancelHandled) toast('已取消本次请求', false);
      } catch (error) {
        if (run.controller.signal.aborted || error?.name === 'AbortError') {
          if (!error?.cancelHandled) toast('已取消本次请求', false);
        } else {
          toast(error?.message || '操作失败，请重试', true);
        }
      } finally {
        // 请求序号守卫：仅当前最新序号持有者可清理锁与 pending，迟到响应不得误删新请求锁。
        if (chatActionRuns.get(key)?.id === run.id) {
          chatActionRuns.delete(key);
          clearChatPendingFor(pipelineId, run.pendingKeys, pipeline);
          render();
        }
      }
    })();
    return run.promise;
  }

  function cancelChatAction(pipelineId, lockKey) {
    const run = chatActionRuns.get(chatRunKey(pipelineId, lockKey));
    if (!run || run.state === 'canceling') return;
    run.state = 'canceling';
    run.controller.abort();
    syncChatActionControls(pipelineFor(pipelineId) || currentPipeline());
    toast('正在取消本次请求…', false);
  }

  function handleChatActionClick(target) {
    const chatSelector = CHAT_LOCK_GROUPS.map(group => group.selector).join(',');
    if (!target || target.disabled) return Boolean(target?.matches && target.matches(chatSelector));
    const actions = [
      {selector: '[data-revise-script]', key: 'scriptReview', label: '按意见修改剧本中…', run: (p, signal) => reviseScript(p, signal)},
      {selector: '[data-revise-storyboard]', key: 'storyboardReview', label: '按意见重拆分镜中…', run: (p, signal) => reviseStoryboard(p, signal)},
      {selector: '[data-script-review]', key: 'scriptReview', label: '剧本送审中…', run: (p, signal) => sendReview(p, 'script', signal)},
      {selector: '[data-storyboard-review]', key: 'storyboardReview', label: '分镜送审中…', run: (p, signal) => sendReview(p, 'storyboard', signal)},
      {selector: '[data-assets-refresh],[data-stage-start="assets"],[data-stage-retry="assets"]', key: 'assetsChat', label: '资产设定提取中…', run: (p, signal) => generateAssets(p, signal)},
      {selector: '[data-stage-start="script"],[data-stage-retry="script"]', key: 'scriptGeneration', label: '剧本生成中…', run: (p, signal) => generateScript(p, signal)},
      {selector: '[data-outline-generate],[data-stage-start="video"],[data-stage-retry="video"]', key: 'storyboardPlan', label: '分镜大纲生成中…', run: (p, signal) => generateOutline(p, signal)},
      {selector: '[data-shots-generate]', key: 'shotsSplit', label: '分镜拆分中…', run: (p, signal) => splitShots(p, signal)},
      {selector: '[data-video-scripts-generate],[data-stage-start="audio_compose"],[data-stage-retry="audio_compose"]', key: 'videoScripts', label: '视频脚本生成中…', run: (p, signal) => generateVideoScripts(p, signal)},
    ];
    for (const item of actions) {
      if (!target.matches(item.selector)) continue;
      const fallback = currentPipeline();
      const pipeline = target.dataset.pipelineId ? (pipelineFor(target.dataset.pipelineId) || fallback) : fallback;
      if (pipeline) startChatAction(pipeline, chatGroupForKey(item.key), item.label, item.run);
      return true;
    }
    return false;
  }

    return {
      CHAT_LOCK_GROUPS,
      applyChatBusyButton,
      applyEmbeddedTheme,
      assetRecord,
      cancelChatAction,
      chatAbortError,
      chatActionRuns,
      chatGroupForKey,
      chatRunKey,
      clearChatPendingFor,
      closeAssetDialog,
      handleChatActionClick,
      openAssetDetail,
      openAssetImage,
      restoreChatButton,
      saveAssetDetail,
      setChatButtonLabel,
      startChatAction,
      stepToStageCode,
      switchStep,
      syncChatActionControls,
      syncStepParam
    };
  };
})();
