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

  mods.loader = function (ctx) {
    const { ASSET_AUTO_STOP_MS, ASSET_POLL_INTERVAL_MS, DEMO_PIPELINE_FALLBACK, DEMO_PROJECTS_FALLBACK, STAGES, api } = ctx;
    const activateVideoContext = (...a) => ctx.activateVideoContext(...a);
    const archiveScriptAsset = (...a) => ctx.archiveScriptAsset(...a);
    const currentPipeline = (...a) => ctx.currentPipeline(...a);
    const invalidateAssetImageRuns = (...a) => ctx.invalidateAssetImageRuns(...a);
    const libraryOptions = (...a) => ctx.libraryOptions(...a);
    const loadPromptLibrariesWithItems = (...a) => ctx.loadPromptLibrariesWithItems(...a);
    const loadWithExplicitFallback = (...a) => ctx.loadWithExplicitFallback(...a);
    const localData = (...a) => ctx.localData(...a);
    const postStageSummaryToParent = (...a) => ctx.postStageSummaryToParent(...a);
    const q = (...a) => ctx.q(...a);
    const recordDegradation = (...a) => ctx.recordDegradation(...a);
    const recoverStageVersionConflict = (...a) => ctx.recoverStageVersionConflict(...a);
    const refreshChatGenerationSettings = (...a) => ctx.refreshChatGenerationSettings(...a);
    const render = (...a) => ctx.render(...a);
    const resetDegradations = (...a) => ctx.resetDegradations(...a);
    const stageFor = (...a) => ctx.stageFor(...a);
    const stageOutput = (...a) => ctx.stageOutput(...a);
    const state = ctx.state;
    const statusText = (...a) => ctx.statusText(...a);
    const stopStage = (...a) => ctx.stopStage(...a);
    const syncAuraScope = (...a) => ctx.syncAuraScope(...a);
    const syncStepParam = (...a) => ctx.syncStepParam(...a);
    const toast = (...a) => ctx.toast(...a);
    const writeWorkspace = (...a) => ctx.writeWorkspace(...a);

  async function load() {
    invalidateAssetImageRuns(); state.busy = true;
    // 每次重新读取都清空上一轮的降级清单：否则端点接入后用户点「重新读取」，
    // 陈旧横幅仍会显示「该功能尚未接入后端」，与真实状态相反地误导（审核发现 D1）。
    resetDegradations();
    void refreshChatGenerationSettings();
    q('#episodePipeline').innerHTML = '<div class="episode-loading panel">正在读取项目、提示词和模型配置…</div>';
    try {
      const [projects, libraries, providers, videoIdentity] = await Promise.all([
        loadWithExplicitFallback('/api/asset-registry/projects?archived=false', { projects: DEMO_PROJECTS_FALLBACK }),
        loadWithExplicitFallback('/api/prompt-libraries', { libraries: [{ id: 'episode', name: '系统剧集提示词库', items: [] }] }),
        loadWithExplicitFallback('/api/providers', { providers: [] }),
        api('/api/asset-auth/identity-binding').catch(() => null),
      ]);
      state.videoActorId = videoIdentity?.bound === true && typeof videoIdentity.user_id === 'string' ? videoIdentity.user_id : '';
      // 契约对齐：项目中心 API 的稳定实体 ID 字段为 project_id（见 docs/contracts/PROJECTS-HUB-INTERFACE-CATALOG.yaml，
// 黄金夹具 docs/fixtures/projects-hub-list-active.json 不含 id 字段）；此处归一化为内部 id，
// 否则项目下拉与项目名回退全部失效。
state.projects = (projects.projects || DEMO_PROJECTS_FALLBACK)
  .map(item => ({ ...item, id: item.id || item.project_id }));
      const libraryPayload = libraries.library && typeof libraries.library === 'object' ? libraries.library : libraries;
      state.activePromptLibraryId = String(libraryPayload?.active_library_id || ''); state.libraries = await loadPromptLibrariesWithItems(libraryPayload);
      state.providers = Array.isArray(providers.providers) ? providers.providers : [];
      if (state.projectId && !state.projects.some(item => item.id === state.projectId)) {
        // 尝试单项目查询，若存在则加入 state.projects；绝不强制重置为 proj-01
        try {
          // 只请求冻结的项目详情 GET；不得先向仅支持写操作的注册表单项路径发送请求。
          let singleP = null;
          try {
            singleP = await api(`/api/projects/${encodeURIComponent(state.projectId)}`);
          } catch (detailError) {
            // 保留失败显式登记，不把未知项目或服务错误静默吞掉。
            recordDegradation(`/api/projects/${encodeURIComponent(state.projectId)}`, detailError && detailError.code);
          }
          const pObj = singleP?.project || singleP;
          const pObjId = pObj && (pObj.id || pObj.project_id);
          if (pObjId) {
            state.projects.unshift({ id: pObjId, name: pObj.name || pObjId, title: pObj.name || pObjId });
          } else {
            const cachedName = localStorage.getItem('workspace_project_name') || state.projectId;
            state.projects.unshift({ id: state.projectId, name: cachedName, title: cachedName });
          }
        } catch (_) {
          const cachedName = localStorage.getItem('workspace_project_name') || state.projectId;
          state.projects.unshift({ id: state.projectId, name: cachedName, title: cachedName });
        }
      } else if (!state.projectId) {
        state.projectId = state.projects[0]?.id || 'proj-01';
      }
      libraryOptions();
      await loadPipelines();
    } catch (error) {
      console.warn('读取远端剧集流水线失败:', error);
      state.projects = DEMO_PROJECTS_FALLBACK;
      state.projectId = state.projectId || 'proj-01';
      state.libraries = [{ id: 'episode', name: '系统剧集提示词库', items: [] }];
      state.pipelines = [];
      state.selected = null;
      state.selectedPipelineId = '';
      render();
    } finally {
      state.busy = false;
    }
  }

  function createDefaultPipelineForProject(projectId) {
    const proj = state.projects.find(p => p.id === projectId);
    const projName = proj ? (proj.name || proj.title || projectId) : (localStorage.getItem('workspace_project_name') || projectId);
    if (projectId === 'proj-01') {
      return { ...DEMO_PIPELINE_FALLBACK, project_id: 'proj-01' };
    }
    return {
      pipeline_id: `pipe-init-${projectId}`,
      project_id: projectId,
      title: '第一集',
      seed: `${projName} 故事大纲与第一集创作线索。`,
      status: 'queued',
      progress: { percent: 0 },
      prompt_library_id: 'episode',
      stages: [
        { stage: 'script', label: '剧本生成', status: 'queued', result: { output_text: `### ${projName} EP01：第一集\n\n**场次一：序幕**\n围绕项目设定展开叙事线索与人物出场...\n` } },
        { stage: 'assets', label: '资产生成', status: 'queued', result: {} },
        { stage: 'video', label: '分镜脚本', status: 'queued', result: {} },
        { stage: 'audio_compose', label: '视频脚本', status: 'queued', result: {} }
      ]
    };
  }

  function clearAssetPoll(pipelineId, abort = false) {
    const run = state.assetRuns[pipelineId];
    if (!run) return;
    if (run.timer) window.clearTimeout(run.timer);
    if (run.autoStopTimer) window.clearTimeout(run.autoStopTimer);
    if (abort && run.controller) run.controller.abort();
    delete state.assetRuns[pipelineId];
  }
  function stageTimestamp(stage) {
    const value = stage?.updated_at || stage?.created_at;
    const numeric = Number(value);
    if (Number.isFinite(numeric) && numeric > 0) return numeric < 1e12 ? numeric * 1000 : numeric;
    const parsed = Date.parse(String(value || ''));
    return Number.isFinite(parsed) ? parsed : Date.now();
  }
  function ensureAssetRun(pipeline, startedAt = Date.now()) {
    if (!pipeline) return null;
    const existing = state.assetRuns[pipeline.pipeline_id];
    if (existing) return existing;
    const run = {pipelineId: pipeline.pipeline_id, startedAt, timer: 0, autoStopTimer: 0, controller: new AbortController(), stopRequested: false, timeoutNotified: false};
    const remaining = Math.max(0, ASSET_AUTO_STOP_MS - (Date.now() - startedAt));
    run.autoStopTimer = window.setTimeout(() => {
      if (!run.stopRequested && state.assetRuns[pipeline.pipeline_id] === run) {
        run.timeoutNotified = true;
        stopStage(pipeline, 'assets', true).catch(error => toast(error.message || '自动停止失败', true));
      }
    }, remaining);
    state.assetRuns[pipeline.pipeline_id] = run;
    return run;
  }
  function scheduleAssetPoll(pipelineId, delay = ASSET_POLL_INTERVAL_MS) {
    const run = state.assetRuns[pipelineId];
    if (!run || run.timer) return;
    run.timer = window.setTimeout(() => {
      run.timer = 0;
      pollAssetStage(pipelineId);
    }, delay);
  }
  function syncAssetPolling(pipeline) {
    const stage = stageFor(pipeline, 'assets');
    if (!pipeline) return;
    if (['running', 'cancel_requested', 'recovering'].includes(stage.status)) {
      const run = ensureAssetRun(pipeline, stageTimestamp(stage));
      if (run && Date.now() - run.startedAt >= ASSET_AUTO_STOP_MS && !run.stopRequested) {
        run.timeoutNotified = true;
        stopStage(pipeline, 'assets', true).catch(error => toast(error.message || '自动停止失败', true));
        return;
      }
      scheduleAssetPoll(pipeline.pipeline_id);
    } else clearAssetPoll(pipeline.pipeline_id);
  }
  function syncAllAssetPolling() { state.pipelines.forEach(syncAssetPolling); }
  function replacePipeline(snapshot) {
    if (!snapshot?.pipeline_id) return;
    const index = state.pipelines.findIndex(item => item.pipeline_id === snapshot.pipeline_id);
    if (index >= 0) state.pipelines[index] = snapshot;
    else state.pipelines.push(snapshot);
    if (state.selected?.pipeline_id === snapshot.pipeline_id || state.selectedPipelineId === snapshot.pipeline_id) state.selected = snapshot;
  }
  async function pollAssetStage(pipelineId) {
    const run = state.assetRuns[pipelineId];
    if (!run || run.stopRequested) return;
    const pipeline = state.pipelines.find(item => item.pipeline_id === pipelineId);
    if (!pipeline) return clearAssetPoll(pipelineId);
    if (Date.now() - run.startedAt >= ASSET_AUTO_STOP_MS) {
      run.timeoutNotified = true;
      return stopStage(pipeline, 'assets', true);
    }
    try {
      const payload = await api(`/api/episode-pipelines/${encodeURIComponent(pipelineId)}`);
      if (state.assetRuns[pipelineId] !== run || run.stopRequested) return;
      const snapshot = payload.pipeline || payload;
      replacePipeline(snapshot);
      const stage = stageFor(snapshot, 'assets');
      render();
      if (['running', 'cancel_requested', 'recovering'].includes(stage.status)) scheduleAssetPoll(pipelineId);
      else {
        clearAssetPoll(pipelineId);
        toast(`资产阶段${statusText(stage.status)}`);
      }
    } catch (error) {
      if (error?.name === 'AbortError') return;
      if (state.assetRuns[pipelineId] === run) {
        toast('资产状态读取暂时失败，继续重试', true);
        scheduleAssetPoll(pipelineId, ASSET_POLL_INTERVAL_MS * 2);
      }
    }
  }

  function isVirtualPipeline(pipeline) {
    if (!pipeline || !pipeline.pipeline_id) return true;
    const id = String(pipeline.pipeline_id);
    return id.startsWith('pipe-init-') || id === 'pipe-demo-01';
  }

  async function ensurePersistedPipeline(pipeline) {
    if (!isVirtualPipeline(pipeline)) return pipeline;
    const promptLibraryId = String(pipeline.prompt_library_id || 'episode');
    const promptItemIds = Object.fromEntries(STAGES.map(spec => [spec.key, spec.prompt]));
    const proj = state.projects.find(p => p.id === state.projectId);
    const projName = proj ? (proj.name || proj.title || state.projectId) : (localStorage.getItem('workspace_project_name') || state.projectId);
    const title = String(pipeline.title || '第一集').trim();
    const userDraft = String(q('[data-script-draft]')?.value || '').trim();
    const seed = userDraft || String(pipeline.seed || '').trim() || `${projName} 故事大纲与第一集创作线索。`;
    const data = await api('/api/episode-pipelines', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'Idempotency-Key': crypto.randomUUID ? crypto.randomUUID() : `episode-${Date.now()}`
      },
      body: JSON.stringify({
        project_id: state.projectId,
        title: title || '第一集',
        seed: seed,
        prompt_library_id: promptLibraryId,
        prompt_item_ids: promptItemIds
      })
    });
    const oldLocal = localData(pipeline);
    writeWorkspace(data, oldLocal);
    state.selected = data;
    state.selectedPipelineId = data.pipeline_id;
    await loadPipelines();
    return data;
  }

  async function loadPipelines() {
    if (!state.projectId) state.projectId = 'proj-01';
    // 显式降级（审核发现 D5 / 承接 D3）：此处原为 `try/catch` + `console.warn` 的**静默降级**，
    // 失败后把 incoming 置空，UI 会显示「尚未建立剧集或影片流水线」——读者会理解成
    // 「我没有流水线」，而不是「后端读取失败」。后端接口已真实接入
    // `/api/episode-pipelines`（GET/POST 实测 200 + data_status=ok），因此失败必须登记可见降级；
    // 回落值仍为空数组，可用性不变。
    const data = await loadWithExplicitFallback(`/api/episode-pipelines?project_id=${encodeURIComponent(state.projectId)}`, { pipelines: [] });
    const incoming = data.pipelines || [];
    const activeIds = new Set(incoming.map(item => item.pipeline_id));
    Object.keys(state.assetRuns).forEach(id => {
      if (!activeIds.has(id)) clearAssetPoll(id, true);
    });
    state.pipelines = incoming;
    state.selected = state.pipelines.find(item => item.pipeline_id === state.selectedPipelineId) || state.pipelines.find(item => item.pipeline_id === state.selected?.pipeline_id) || state.pipelines[0] || null;
    state.selectedPipelineId = state.selected?.pipeline_id || '';
    syncAuraScope(state.selected);
    activateVideoContext(state.selected);
    state.pipelines.forEach(item => {
      const text = stageOutput(item, stageFor(item, 'script'));
      if (text && ['succeeded', 'completed'].includes(stageFor(item, 'script').status)) archiveScriptAsset(item, text);
    });
    render(); postStageSummaryToParent();
    syncAllAssetPolling();
  }
  function openCreate() { q('#createPanel').hidden = false; q('#createForm [name="title"]').focus(); }
  function closeCreate() { q('#createPanel').hidden = true; q('#createError').textContent = ''; }
  async function create(event) {
    event.preventDefault();
    const form = event.target.closest('#createForm,[data-create-form]');
    const submit = form.querySelector('[type="submit"]');
    if (submit) submit.disabled = true;
    const errorEl = form.querySelector('[data-error]') || q('#createError');
    if (errorEl) errorEl.textContent = '';
    toast('正在执行：创建剧集流水线');
    try {
      const formData = new FormData(form);
      const promptLibraryId = String(formData.get('prompt_library_id') || 'episode');
      const promptItemIds = Object.fromEntries(STAGES.map(spec => [spec.key, spec.prompt]));
      const title = String(formData.get('title') || '').trim() || '第一集';
      const seed = String(formData.get('seed') || '').trim();
      const data = await api('/api/episode-pipelines', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'Idempotency-Key': crypto.randomUUID ? crypto.randomUUID() : `episode-${Date.now()}`
        },
        body: JSON.stringify({
          project_id: state.projectId,
          title: title,
          seed: seed,
          prompt_library_id: promptLibraryId,
          prompt_item_ids: promptItemIds
        })
      });
      closeCreate();
      state.selected = data;
      state.selectedPipelineId = data.pipeline_id;
      await loadPipelines();
      toast('剧集流水线已创建');
    } catch (error) {
      if (errorEl) errorEl.textContent = error.message || '创建失败';
    } finally {
      if (submit) submit.disabled = false;
    }
  }
  function pipelineFor(id) { return state.pipelines.find(item => item.pipeline_id === id) || currentPipeline(); }
  async function startStage(stage, pipelineId, options = {}) { let pipeline = pipelineFor(pipelineId); if (!pipeline) throw new Error('未找到剧集流水线'); if (isVirtualPipeline(pipeline)) { pipeline = await ensurePersistedPipeline(pipeline); } const current = stageFor(pipeline, stage); const {onAccepted, ...requestOptions} = options; try { await api(`/api/episode-pipelines/${encodeURIComponent(pipeline.pipeline_id)}/stages/${encodeURIComponent(stage)}/start`, {method: 'POST', headers: {'Content-Type': 'application/json'}, body: JSON.stringify({...requestOptions, expected_version: current.version})}); } catch (error) { await recoverStageVersionConflict(error); throw error; } if (typeof onAccepted === 'function') onAccepted(); state.activeStep = stage; syncStepParam(stage); await loadPipelines(); return currentPipeline(); }
  // 阶段 CAS 保存与状态同步辅助函数位于同域持久化模块



    return {
      clearAssetPoll,
      closeCreate,
      create,
      createDefaultPipelineForProject,
      ensureAssetRun,
      ensurePersistedPipeline,
      isVirtualPipeline,
      load,
      loadPipelines,
      openCreate,
      pipelineFor,
      pollAssetStage,
      replacePipeline,
      scheduleAssetPoll,
      stageTimestamp,
      startStage,
      syncAllAssetPolling,
      syncAssetPolling
    };
  };
})();
