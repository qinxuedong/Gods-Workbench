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

  mods.reviewGate = function (ctx) {
    const { state } = ctx;
    const bindCurrentShot = (...a) => ctx.bindCurrentShot(...a);
    const contextFromPipeline = (...a) => ctx.contextFromPipeline(...a);
    const esc = (...a) => ctx.esc(...a);
    const getProductionBusList = (...a) => ctx.getProductionBusList(...a);
    const hydrateBackboneFromPipeline = (...a) => ctx.hydrateBackboneFromPipeline(...a);
    const isProjectContextReady = (...a) => ctx.isProjectContextReady(...a);
    const nextActionForReview = (...a) => ctx.nextActionForReview(...a);
    const normalizeShot = (...a) => ctx.normalizeShot(...a);
    const notIntegratedMarkup = (...a) => ctx.notIntegratedMarkup(...a);
    const renderEmptyShotsGuidance = (...a) => ctx.renderEmptyShotsGuidance(...a);
    const renderSceneCatalog = (...a) => ctx.renderSceneCatalog(...a);
    const renderShots = (...a) => ctx.renderShots(...a);
    const requestJson = (...a) => ctx.requestJson(...a);
    const resetReviewState = (...a) => ctx.resetReviewState(...a);
    const reviewStatusForSession = (...a) => ctx.reviewStatusForSession(...a);
    const selectEpisode = (...a) => ctx.selectEpisode(...a);
    const setShotStatusDotActive = (...a) => ctx.setShotStatusDotActive(...a);
    const toggleSceneCard = (...a) => ctx.toggleSceneCard(...a);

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

    return {
      addReviewComment,
      bindPipelineContext,
      ensureReviewSession,
      hydrateReview,
      loadReviewDetail,
      loadReviewForCurrentShot,
      loadShotDetail,
      renderContextBus,
      renderReviewPanel,
      reviewBinding,
      reviewPanelElement,
      submitReviewDecision
    };
  };
})();
