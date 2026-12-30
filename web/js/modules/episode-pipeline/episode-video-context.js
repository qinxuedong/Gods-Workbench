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

  mods.videoContext = function (ctx) {
    const { VIDEO_CONTEXT_STORAGE_PREFIX, api, esc, videoContext } = ctx;
    const currentPipeline = (...a) => ctx.currentPipeline(...a);
    const render = (...a) => ctx.render(...a);
    const state = ctx.state;

  function videoRequestKey(pipeline, videoId) { return `${pipeline?.pipeline_id || ''}\u0000${videoId || ''}`; }
  function videoContextProjectId(pipeline) { return String(pipeline?.project_id || state.projectId || ''); }
  function videoContextScopeKey(pipeline, actorId = state.videoActorId) {
    return JSON.stringify([String(actorId || ''), videoContextProjectId(pipeline), String(pipeline?.pipeline_id || '')]);
  }
  function videoContextPreferenceKey(actorId, projectId, pipelineId) {
    return `${VIDEO_CONTEXT_STORAGE_PREFIX}:${encodeURIComponent(actorId)}:${encodeURIComponent(projectId)}:${encodeURIComponent(pipelineId)}`;
  }
  function saveVideoContextPreference() {
    if (!videoContext.actorId || !videoContext.projectId || !videoContext.pipelineId) return;
    try {
      localStorage.setItem(videoContextPreferenceKey(videoContext.actorId, videoContext.projectId, videoContext.pipelineId),
        JSON.stringify({project_id: videoContext.projectId, pipeline_id: videoContext.pipelineId,
          canvas_id: videoContext.canvasId, entity_id: videoContext.entityId}));
    } catch (_) {}
  }
  function videoContextMatches(pipeline, generation, scopeKey = videoContextScopeKey(pipeline)) {
    return videoContext.generation === generation && videoContext.scopeKey === scopeKey &&
      videoContext.projectId === videoContextProjectId(pipeline) &&
      state.projectId === videoContext.projectId && currentPipeline()?.pipeline_id === pipeline?.pipeline_id;
  }
  function activateVideoContext(pipeline) {
    if (!pipeline?.pipeline_id) return;
    const projectId = videoContextProjectId(pipeline);
    const pipelineId = String(pipeline.pipeline_id);
    const actorId = String(state.videoActorId || '');
    const scopeKey = videoContextScopeKey(pipeline, actorId);
    if (videoContext.scopeKey === scopeKey) return;
    videoContext.controller?.abort();
    const generation = videoContext.generation + 1;
    const production = pipeline.production_context && typeof pipeline.production_context === 'object' ? pipeline.production_context : {};
    let canvasId = String(production.canvas_id || '');
    let entityId = String(production.entity_id || '');
    if (actorId) {
      try {
        const raw = localStorage.getItem(videoContextPreferenceKey(actorId, projectId, pipelineId));
        if (raw !== null) {
          const saved = JSON.parse(raw);
          canvasId = saved?.project_id === projectId && saved?.pipeline_id === pipelineId ? String(saved.canvas_id || '') : '';
          entityId = saved?.project_id === projectId && saved?.pipeline_id === pipelineId ? String(saved.entity_id || '') : '';
        }
      } catch (_) { canvasId = ''; entityId = ''; }
    }
    Object.assign(videoContext, {scopeKey, projectId, pipelineId, actorId, canvasId, entityId,
      canvases: [], nodes: [], loading: 'canvases', error: '', generation, controller: null});
    void loadVideoCanvases(pipeline, generation, scopeKey);
  }
  function videoContextReady(pipeline) {
    const scopeKey = videoContextScopeKey(pipeline);
    return videoContext.scopeKey === scopeKey && !videoContext.loading && !videoContext.error &&
      Boolean(videoContext.canvasId && videoContext.entityId &&
        videoContext.canvases.some(item => item.canvas_id === videoContext.canvasId && item.project_id === videoContext.projectId) &&
        videoContext.nodes.some(item => item.entity_id === videoContext.entityId));
  }
  function videoContextMessage(pipeline) {
    const sameScope = videoContext.scopeKey === videoContextScopeKey(pipeline);
    if (!sameScope || videoContext.loading === 'canvases') return '正在读取当前项目的真实画布与节点…';
    if (videoContext.loading === 'topology') return '正在读取所选画布拓扑…';
    if (videoContext.error) return videoContext.error;
    if (!videoContext.canvases.length) return '当前项目没有可选画布。请先前往项目中心创建画布与实体节点；本页不会自动修改画布。';
    if (!videoContext.canvasId) return '请选择目标画布和实体节点后，才能提交新的生成或导出请求。';
    if (!videoContext.canvases.some(item => item.canvas_id === videoContext.canvasId && item.project_id === videoContext.projectId)) return '已保存的画布当前不可见或已删除；请明确重新选择，不会自动切换。';
    if (!videoContext.nodes.length) return '所选画布没有可选实体节点；请先在项目画布中创建节点。';
    if (!videoContext.entityId) return '请选择该画布中的真实实体节点。';
    if (!videoContext.nodes.some(item => item.entity_id === videoContext.entityId)) return '已保存的实体节点已删除或不属于此画布；请明确重新选择。';
    return '上下文已从当前项目的画布拓扑读回；后端仍会在提交时重新校验权限与归属。';
  }
  function videoCanvasOptionLabel(item) { return String(item.title || item.name || item.canvas_id || '未命名画布'); }
  function videoNodeOptionLabel(item) { return String(item.label || item.title || item.name || item.entity_id || '未命名实体'); }
  async function loadVideoCanvases(pipeline, generation, scopeKey) {
    const controller = new AbortController();
    videoContext.controller = controller;
    try {
      const result = await api(`/api/canvases?project_id=${encodeURIComponent(videoContext.projectId)}`, {signal: controller.signal});
      if (!videoContextMatches(pipeline, generation, scopeKey)) return;
      videoContext.canvases = (Array.isArray(result.canvases) ? result.canvases : [])
        .filter(item => item && item.project_id === videoContext.projectId && typeof item.canvas_id === 'string');
      if (!videoContext.canvasId) {
        videoContext.loading = '';
        videoContext.nodes = [];
        render();
        return;
      }
      const selected = videoContext.canvases.find(item => item.canvas_id === videoContext.canvasId);
      if (!selected) {
        videoContext.loading = '';
        videoContext.nodes = [];
        render();
        return;
      }
      await loadVideoTopology(pipeline, generation, scopeKey, videoContext.canvasId);
    } catch (error) {
      if (error?.name === 'AbortError' || !videoContextMatches(pipeline, generation, scopeKey)) return;
      videoContext.loading = '';
      videoContext.error = `画布列表读取失败：${String(error?.message || '请求失败')}`;
      render();
    }
  }
  async function loadVideoTopology(pipeline, generation, scopeKey, canvasId) {
    videoContext.controller?.abort();
    const controller = new AbortController();
    videoContext.controller = controller;
    videoContext.loading = 'topology';
    videoContext.error = '';
    videoContext.nodes = [];
    render();
    try {
      const topology = await api(`/api/canvases/${encodeURIComponent(canvasId)}`, {signal: controller.signal});
      if (!videoContextMatches(pipeline, generation, scopeKey) || videoContext.canvasId !== canvasId) return;
      if (topology?.canvas_id !== canvasId || !Array.isArray(topology.nodes)) throw new Error('返回的画布拓扑与所选画布不匹配');
      videoContext.nodes = topology.nodes.filter(item => item && typeof item.entity_id === 'string' && item.entity_id);
      videoContext.loading = '';
      render();
    } catch (error) {
      if (error?.name === 'AbortError' || !videoContextMatches(pipeline, generation, scopeKey) || videoContext.canvasId !== canvasId) return;
      videoContext.loading = '';
      videoContext.error = `画布拓扑读取失败：${String(error?.message || '请求失败')}`;
      videoContext.nodes = [];
      render();
    }
  }
  async function verifiedVideoContext(pipeline) {
    activateVideoContext(pipeline);
    const generation = videoContext.generation;
    const scopeKey = videoContext.scopeKey;
    const projectId = videoContextProjectId(pipeline);
    const canvasId = videoContext.canvasId;
    const entityId = videoContext.entityId;
    if (!videoContextReady(pipeline)) throw new Error(videoContextMessage(pipeline));
    const controller = new AbortController();
    try {
      const list = await api(`/api/canvases?project_id=${encodeURIComponent(projectId)}`, {signal: controller.signal});
      if (!videoContextMatches(pipeline, generation, scopeKey) || videoContext.canvasId !== canvasId || videoContext.entityId !== entityId) throw new Error('上下文已切换，请确认后重新点击');
      const ownedCanvas = (list.canvases || []).find(item => item?.canvas_id === canvasId && item?.project_id === projectId);
      if (!ownedCanvas) throw new Error('目标画布已删除、不可见或不属于当前项目');
      const topology = await api(`/api/canvases/${encodeURIComponent(canvasId)}`, {signal: controller.signal});
      if (!videoContextMatches(pipeline, generation, scopeKey) || videoContext.canvasId !== canvasId || videoContext.entityId !== entityId) throw new Error('上下文已切换，请确认后重新点击');
      if (topology?.canvas_id !== canvasId || !Array.isArray(topology.nodes) || !topology.nodes.some(item => item?.entity_id === entityId)) {
        throw new Error('目标实体已删除或不属于所选画布；请重新选择后再提交');
      }
      return {project_id: projectId, canvas_id: canvasId, entity_id: entityId};
    } catch (error) {
      if (videoContextMatches(pipeline, generation, scopeKey) && videoContext.canvasId === canvasId && videoContext.entityId === entityId) {
        videoContext.error = String(error?.message || '画布或实体上下文验证失败');
        videoContext.loading = '';
        render();
      }
      throw error;
    }
  }
  function changeVideoContextCanvas(canvasId) {
    const pipeline = currentPipeline();
    if (!pipeline) return;
    activateVideoContext(pipeline);
    videoContext.controller?.abort();
    videoContext.generation += 1;
    videoContext.canvasId = String(canvasId || '');
    videoContext.entityId = '';
    videoContext.nodes = [];
    videoContext.loading = '';
    videoContext.error = '';
    saveVideoContextPreference();
    if (videoContext.canvasId && videoContext.canvases.some(item => item.canvas_id === videoContext.canvasId && item.project_id === videoContext.projectId)) {
      void loadVideoTopology(pipeline, videoContext.generation, videoContext.scopeKey, videoContext.canvasId);
    } else {
      render();
    }
  }
  function changeVideoContextEntity(entityId) {
    const pipeline = currentPipeline();
    if (!pipeline) return;
    activateVideoContext(pipeline);
    videoContext.entityId = String(entityId || '');
    videoContext.generation += 1;
    videoContext.error = '';
    saveVideoContextPreference();
    render();
  }
  async function refreshVideoIdentity() {
    const generation = ++state.videoIdentityReadGeneration;
    let actorId = '';
    try {
      const identity = await api('/api/asset-auth/identity-binding');
      actorId = identity?.bound === true && typeof identity.user_id === 'string' ? identity.user_id : '';
    } catch (_) {}
    if (generation !== state.videoIdentityReadGeneration) return null;
    const changed = actorId !== state.videoActorId;
    state.videoActorId = actorId;
    if (changed) {
      videoContext.controller?.abort();
      videoContext.scopeKey = '';
      activateVideoContext(currentPipeline());
      render();
    }
    return actorId ? {actorId, generation} : null;
  }
  function assertCurrentVideoIdentity(identity) {
    if (!identity?.actorId || identity.generation !== state.videoIdentityReadGeneration || identity.actorId !== state.videoActorId) {
      throw new Error('主体身份查询未完成、已过期或发生变化；本次未提交，请确认身份后重试');
    }
  }
  function videoContextMarkup(pipeline) {
    activateVideoContext(pipeline);
    const ready = videoContextReady(pipeline);
    const selectedCanvasExists = videoContext.canvases.some(item => item.canvas_id === videoContext.canvasId && item.project_id === videoContext.projectId);
    const selectedEntityExists = videoContext.nodes.some(item => item.entity_id === videoContext.entityId);
    const canvasOptions = ['<option value=""' + (!videoContext.canvasId ? ' selected' : '') + '>请选择目标画布</option>']
      .concat(videoContext.canvases.map(item => `<option value="${esc(item.canvas_id)}"${item.canvas_id === videoContext.canvasId ? ' selected' : ''}>${esc(videoCanvasOptionLabel(item))}</option>`));
    if (videoContext.canvasId && !selectedCanvasExists) canvasOptions.push(`<option value="${esc(videoContext.canvasId)}" selected>已失效画布 · ${esc(videoContext.canvasId)}</option>`);
    const entityOptions = ['<option value=""' + (!videoContext.entityId ? ' selected' : '') + '>请选择实体节点</option>']
      .concat(videoContext.nodes.map(item => `<option value="${esc(item.entity_id)}"${item.entity_id === videoContext.entityId ? ' selected' : ''}>${esc(videoNodeOptionLabel(item))} · ${esc(item.entity_id)}</option>`));
    if (videoContext.entityId && !selectedEntityExists) entityOptions.push(`<option value="${esc(videoContext.entityId)}" selected>已失效实体 · ${esc(videoContext.entityId)}</option>`);
    const message = videoContextMessage(pipeline);
    const nextStep = videoContext.canvases.length === 0 && !videoContext.loading && !videoContext.error
      ? `<a class="hw-btn" href="/static/pages/projects.html?project_id=${encodeURIComponent(videoContextProjectId(pipeline))}">前往项目中心查看画布</a>` : '';
    return `<div class="vs-context-controls" data-video-context-scope="${esc(videoContextProjectId(pipeline))}:${esc(pipeline?.pipeline_id || '')}">
      <label>目标画布<select data-video-context-canvas aria-label="选择目标画布" ${!videoContext.canvases.length || videoContext.loading === 'canvases' ? 'disabled' : ''}>${canvasOptions.join('')}</select></label>
      <label>目标实体<select data-video-context-entity aria-label="选择目标实体" ${!selectedCanvasExists || videoContext.loading === 'topology' || !videoContext.nodes.length ? 'disabled' : ''}>${entityOptions.join('')}</select></label>
      <p class="vs-task-note ${ready ? '' : 'is-warning'}" role="status" aria-live="polite">${esc(message)}</p>
      ${!state.videoActorId ? '<p class="vs-task-note is-warning">当前身份没有稳定绑定；选择仅留在本页面，不读取或写入其他账号的本地偏好。</p>' : ''}
      ${nextStep}
    </div>`;
  }
  function videoStatusLabel(item) {
    if (item.videoStatus === 'unknown') return '结果未知 · 禁止自动重提';
    if (item.videoStatus === 'submitting') return '提交结果待确认';
    if (item.videoStatus === 'running') return item.videoJobId ? '后台任务运行中' : '正在提交';
    if (item.videoStatus === 'canceled') return '已取消';
    if (item.videoStatus === 'failed') return '生成失败 · 可重试';
    return item.videoUrl ? '已生成视频' : '待生成';
  }

    return {
      activateVideoContext,
      assertCurrentVideoIdentity,
      changeVideoContextCanvas,
      changeVideoContextEntity,
      loadVideoCanvases,
      loadVideoTopology,
      refreshVideoIdentity,
      saveVideoContextPreference,
      verifiedVideoContext,
      videoCanvasOptionLabel,
      videoContextMarkup,
      videoContextMatches,
      videoContextMessage,
      videoContextPreferenceKey,
      videoContextProjectId,
      videoContextReady,
      videoContextScopeKey,
      videoNodeOptionLabel,
      videoRequestKey,
      videoStatusLabel
    };
  };
})();
