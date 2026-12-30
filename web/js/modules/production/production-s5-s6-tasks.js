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

  mods.s5s6Tasks = function (ctx) {
    const { TERMINAL_TASK_STATUSES, VALID_ASPECT_RATIOS, state } = ctx;
    const extractS4Shots = (...a) => ctx.extractS4Shots(...a);
    const extractStructuredError = (...a) => ctx.extractStructuredError(...a);
    const isGenerationAlive = (...a) => ctx.isGenerationAlive(...a);
    const isProductionPageMounted = (...a) => ctx.isProductionPageMounted(...a);
    const loadShotDetail = (...a) => ctx.loadShotDetail(...a);
    const loadTimelineManifest = (...a) => ctx.loadTimelineManifest(...a);
    const nextIdempotencyKey = (...a) => ctx.nextIdempotencyKey(...a);
    const renderS5S6Panels = (...a) => ctx.renderS5S6Panels(...a);
    const renderShots = (...a) => ctx.renderShots(...a);
    const renderViewVisibility = (...a) => ctx.renderViewVisibility(...a);
    const requestJson = (...a) => ctx.requestJson(...a);
    const resolveCurrentI2vBinding = (...a) => ctx.resolveCurrentI2vBinding(...a);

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


    return {
      collectEpisodeEntityScope,
      confirmPaidGeneration,
      exportMasterVideo,
      generateAnimatic,
      loadLatestExportColdRead,
      loadVideoTasksColdRead,
      pollSingleShotStatus,
      pollVideoTaskStatus,
      scheduleS5Poll,
      submitI2vVideoTask,
      submitSingleShotGenerate
    };
  };
})();
