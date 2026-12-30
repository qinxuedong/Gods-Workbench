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

  mods.backboneHelpers = function (ctx) {
    const { state } = ctx;
    const isGenerationAlive = (...a) => ctx.isGenerationAlive(...a);
    const isProductionPageMounted = (...a) => ctx.isProductionPageMounted(...a);
    const pollOrchestrationStatus = (...a) => ctx.pollOrchestrationStatus(...a);

  // 剧集 S1～S6 唯一线性主干、CAS 并发保存、冲突对比浮窗与托管控制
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


    return {
      FALLBACK_STAGES,
      backboneHelper,
      clearStageDraft,
      ensureBackboneStages,
      formatOrchestrationError,
      getActiveBackboneStage,
      getStageDraft,
      isOrchestrationActiveStatus,
      isOrchestrationWaitingGate,
      isStageDirty,
      isStageSaving,
      setStageDraft,
      stageDraftKey,
      startOrchestrationPolling,
      stopOrchestrationPolling,
      syncActiveStageFlags,
      syncStageUrlParam
    };
  };
})();
