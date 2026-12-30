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

  mods.videoActions = function (ctx) {
    const { api, videoPolls, videoRequests } = ctx;
    const assertCurrentVideoIdentity = (...a) => ctx.assertCurrentVideoIdentity(...a);
    const callTextAgent = (...a) => ctx.callTextAgent(...a);
    const completeStage = (...a) => ctx.completeStage(...a);
    const currentPipeline = (...a) => ctx.currentPipeline(...a);
    const localData = (...a) => ctx.localData(...a);
    const parseVideoScripts = (...a) => ctx.parseVideoScripts(...a);
    const pendingFor = (...a) => ctx.pendingFor(...a);
    const refreshVideoIdentity = (...a) => ctx.refreshVideoIdentity(...a);
    const render = (...a) => ctx.render(...a);
    const selectedVideoModel = (...a) => ctx.selectedVideoModel(...a);
    const setPending = (...a) => ctx.setPending(...a);
    const startStageIfNeeded = (...a) => ctx.startStageIfNeeded(...a);
    const state = ctx.state;
    const toast = (...a) => ctx.toast(...a);
    const updateInputData = (...a) => ctx.updateInputData(...a);
    const verifiedVideoContext = (...a) => ctx.verifiedVideoContext(...a);
    const videoRequestKey = (...a) => ctx.videoRequestKey(...a);
    const writeWorkspace = (...a) => ctx.writeWorkspace(...a);

  function stopVideoPolls() {
    for (const entry of videoPolls.values()) {
      if (entry.timer) window.clearTimeout(entry.timer);
      entry.controller?.abort();
    }
    videoPolls.clear();
  }
  function scheduleVideoPoll(pipeline, videoId, jobId, delay = 0) {
    if (!jobId || document.hidden || videoPolls.has(jobId)) return;
    const entry = {timer: 0, controller: null};
    entry.timer = window.setTimeout(() => {
      entry.timer = 0;
      void pollVideoTask(pipeline, videoId, jobId, entry);
    }, delay);
    videoPolls.set(jobId, entry);
  }
  function resumeVideoPolls(pipeline = currentPipeline()) {
    if (!pipeline || document.hidden) return;
    const data = localData(pipeline);
    for (const item of data.videoScripts) {
      if (item.videoStatus === 'running' && item.videoJobId) scheduleVideoPoll(pipeline, item.id, item.videoJobId, 250);
    }
    if (data.videoExportStatus === 'running' && data.videoExportJobId) scheduleVideoPoll(pipeline, '__export__', data.videoExportJobId, 250);
  }
  async function pollVideoTask(pipeline, videoId, jobId, entry = videoPolls.get(jobId)) {
    if (!entry || videoPolls.get(jobId) !== entry || document.hidden) return;
    const controller = new AbortController();
    entry.controller = controller;
    try {
      const result = await api(`/api/video-tasks/${encodeURIComponent(jobId)}`, {signal: controller.signal});
      if (videoPolls.get(jobId) !== entry) return;
      const status = String(result.status || '').toLowerCase();
      if (['succeeded', 'failed', 'canceled', 'interrupted'].includes(status)) {
        videoPolls.delete(jobId);
        const data = localData(pipeline);
        if (videoId === '__export__') {
          data.videoExportJobStatus = status;
          data.videoExportError = String(result.error?.message || result.error?.code || '');
          data.videoExportRemoteMayContinue = Boolean(result.remote_may_continue_or_bill);
          if (status === 'succeeded') {
            data.videoExportUrl = String(result.content_url || '');
            data.videoExportAssetId = String(result.asset_id || '');
            data.videoExportStatus = data.videoExportUrl ? 'ready' : 'failed';
            data.videoExportError = data.videoExportUrl ? '' : '导出完成，但未返回鉴权内容地址';
          } else {
            data.videoExportStatus = status === 'canceled' ? 'canceled' : 'failed';
          }
          data.videoExportSubmission = null;
          writeWorkspace(pipeline, data);
          render();
          toast(data.videoExportStatus === 'ready' ? '合并视频已导出' : data.videoExportError || '本地导出任务已结束', data.videoExportStatus !== 'ready');
          return;
        }
        const item = data.videoScripts.find(value => value.id === videoId);
        if (!item) return;
        item.videoJobStatus = status;
        item.videoRemoteMayContinue = Boolean(result.remote_may_continue_or_bill);
        item.videoError = String(result.error?.message || result.error?.code || '');
        if (status === 'succeeded') {
          item.videoUrl = String(result.content_url || '');
          item.assetId = String(result.asset_id || '');
          item.videoStatus = item.videoUrl ? 'ready' : 'failed';
          item.videoError = item.videoUrl ? '' : '任务已完成，但未返回鉴权内容地址';
        } else if (status === 'interrupted' && result.result_unknown) {
          item.videoStatus = 'unknown';
          item.videoError = '创建结果未知；为避免重复计费，未自动重新提交。';
        } else {
          item.videoStatus = status === 'canceled' ? 'canceled' : 'failed';
        }
        item.videoSubmission = null;
        writeWorkspace(pipeline, data);
        render();
        toast(status === 'succeeded' && item.videoUrl ? `${item.title} 视频已生成` : item.videoError || '视频任务已结束', status !== 'succeeded');
        return;
      }
      entry.controller = null;
      entry.timer = window.setTimeout(() => {
        entry.timer = 0;
        void pollVideoTask(pipeline, videoId, jobId, entry);
      }, 1800);
    } catch (error) {
      if (videoPolls.get(jobId) !== entry || error?.name === 'AbortError' || document.hidden) return;
      videoPolls.delete(jobId);
      const data = localData(pipeline);
      if (videoId === '__export__') {
        data.videoExportError = '状态查询暂时失败，可点击“继续查询导出”恢复。';
        writeWorkspace(pipeline, data);
        render();
      } else {
        const item = data.videoScripts.find(value => value.id === videoId);
        if (item) {
          // 保留 job_id 与运行状态；失败只停止本页轮询，不伪报任务终态。
          item.videoError = '状态查询暂时失败，可点击“继续查询”恢复。';
          writeWorkspace(pipeline, data);
          render();
        }
      }
      toast(error.message || '视频任务查询暂时失败；可恢复查询', true);
    }
  }
  function makeVideoIdempotencyKey() {
    if (window.crypto?.randomUUID) return `gwb-video-${window.crypto.randomUUID()}`;
    return `gwb-video-${Date.now().toString(36)}-${Math.random().toString(36).slice(2)}-${Math.random().toString(36).slice(2)}`;
  }
  async function generateVideo(pipeline, videoId) {
    const identity = await refreshVideoIdentity();
    assertCurrentVideoIdentity(identity);
    const data = updateInputData(pipeline);
    const item = data.videoScripts.find(value => value.id === videoId);
    if (!item || item.videoStatus === 'unknown') return;
    if (item.videoJobId && item.videoStatus === 'running') {
      scheduleVideoPoll(pipeline, videoId, item.videoJobId);
      return;
    }
    const requestKey = videoRequestKey(pipeline, videoId);
    if (videoRequests.has(requestKey)) return;
    let submission = item.videoSubmission;
    const recoveringSubmission = Boolean(submission);
    if (submission && (!submission.actor_id || submission.actor_id !== state.videoActorId)) {
      throw new Error('旧提交结果待确认且当前主体身份不匹配；禁止以另一账号重新提交，请回到原账号核查');
    }
    if (!submission) {
      if (!String(item.prompt || '').trim()) throw new Error('请先填写主提示词');
      const selection = selectedVideoModel(pipeline);
      if (!selection.provider_id || !selection.model) throw new Error('请先选择视频模型');
      videoRequests.add(requestKey);
      let context;
      try { context = await verifiedVideoContext(pipeline); assertCurrentVideoIdentity(identity); }
      catch (error) { videoRequests.delete(requestKey); throw error; }
      const prompt = [item.prompt, item.negative ? `避免出现：${item.negative}` : '', item.assets ? `资产文本引用：${item.assets}` : ''].filter(Boolean).join('\n\n');
      submission = {
        actor_id: String(state.videoActorId || ''),
        idempotency_key: makeVideoIdempotencyKey(),
        payload: {prompt, provider_id: selection.provider_id, model: selection.model, duration: 5, aspect_ratio: '16:9',
          production_context: {project_id: context.project_id, entity_id: context.entity_id, canvas_id: context.canvas_id}}
      };
      item.videoSubmission = submission;
    }
    item.videoStatus = 'submitting';
    item.videoJobId = '';
    item.videoUrl = '';
    item.assetId = '';
    item.videoError = '';
    item.videoRemoteMayContinue = false;
    writeWorkspace(pipeline, data);
    videoRequests.add(requestKey);
    render();
    try {
      assertCurrentVideoIdentity(identity);
      const result = await api('/api/video-tasks', {method: 'POST', headers: {'Content-Type': 'application/json', 'Idempotency-Key': submission.idempotency_key}, body: JSON.stringify(submission.payload)});
      const jobId = String(result.job_id || '');
      if (!jobId) throw new Error('视频任务未返回稳定 job_id；恢复时将沿用原幂等键');
      const currentData = localData(pipeline);
      const current = currentData.videoScripts.find(value => value.id === videoId);
      if (!current) return;
      current.videoJobId = jobId;
      current.videoStatus = ['queued', 'running'].includes(String(result.status || '').toLowerCase()) ? 'running' : String(result.status || 'running');
      current.videoJobStatus = String(result.status || 'queued');
      current.videoSubmission = null;
      current.videoError = '';
      writeWorkspace(pipeline, currentData);
      render();
      scheduleVideoPoll(pipeline, videoId, jobId, 250);
      toast(`${current.title} 已提交后台生成`);
    } catch (error) {
      const currentData = localData(pipeline);
      const current = currentData.videoScripts.find(value => value.id === videoId);
      if (current) {
        // 本次拒绝不能证明先前未知提交未被受理，恢复请求始终保留原键与载荷。
        const definitelyRejected = !recoveringSubmission && [400, 401, 403, 404, 422].includes(Number(error?.status));
        current.videoStatus = definitelyRejected ? 'failed' : 'submitting';
        current.videoSubmission = definitelyRejected ? null : submission;
        current.videoError = String(error?.message || '视频任务提交结果待确认');
        writeWorkspace(pipeline, currentData);
        render();
      }
      toast(error.message || '视频任务提交失败；可使用原幂等键恢复', true);
    } finally {
      videoRequests.delete(requestKey);
    }
  }
  async function generateVideoExport(pipeline) {
    const identity = await refreshVideoIdentity();
    assertCurrentVideoIdentity(identity);
    const data = updateInputData(pipeline);
    const requestKey = videoRequestKey(pipeline, '__export__');
    if (videoRequests.has(requestKey)) return;
    if (data.videoExportJobId && data.videoExportStatus === 'running') {
      scheduleVideoPoll(pipeline, '__export__', data.videoExportJobId);
      return;
    }
    const selected = data.videoScripts.filter(item => item.exportSelected && item.videoStatus === 'ready' && item.assetId);
    if (!selected.length && !data.videoExportSubmission) throw new Error('请至少选择一个已生成的视频镜头');
    let submission = data.videoExportSubmission;
    const recoveringSubmission = Boolean(submission);
    if (submission && (!submission.actor_id || submission.actor_id !== state.videoActorId)) {
      throw new Error('旧导出提交结果待确认且当前主体身份不匹配；请回到原账号核查');
    }
    if (!submission) {
      videoRequests.add(requestKey);
      let context;
      try { context = await verifiedVideoContext(pipeline); assertCurrentVideoIdentity(identity); }
      catch (error) { videoRequests.delete(requestKey); throw error; }
      submission = {
        actor_id: String(state.videoActorId || ''),
        idempotency_key: makeVideoIdempotencyKey(),
        payload: {asset_ids: selected.map(item => item.assetId), project_id: context.project_id,
          canvas_id: context.canvas_id, entity_id: context.entity_id, preset: 'h264_720p_30fps'}
      };
      data.videoExportSubmission = submission;
    }
    data.videoExportStatus = 'submitting';
    data.videoExportJobId = '';
    data.videoExportUrl = '';
    data.videoExportAssetId = '';
    data.videoExportError = '';
    data.videoExportRemoteMayContinue = false;
    writeWorkspace(pipeline, data);
    videoRequests.add(requestKey);
    render();
    try {
      assertCurrentVideoIdentity(identity);
      const result = await api('/api/video-exports', {method: 'POST', headers: {'Content-Type': 'application/json', 'Idempotency-Key': submission.idempotency_key}, body: JSON.stringify(submission.payload)});
      const jobId = String(result.job_id || '');
      if (!jobId) throw new Error('导出任务未返回稳定 job_id；恢复时将沿用原幂等键');
      const currentData = localData(pipeline);
      currentData.videoExportJobId = jobId;
      currentData.videoExportStatus = ['queued', 'running'].includes(String(result.status || '').toLowerCase()) ? 'running' : String(result.status || 'running');
      currentData.videoExportJobStatus = String(result.status || 'queued');
      currentData.videoExportSubmission = null;
      currentData.videoExportError = '';
      writeWorkspace(pipeline, currentData);
      render();
      scheduleVideoPoll(pipeline, '__export__', jobId, 250);
      toast('本地合并导出已提交');
    } catch (error) {
      const currentData = localData(pipeline);
      // 本次拒绝不能证明先前未知提交未被受理，恢复请求始终保留原键与载荷。
      const definitelyRejected = !recoveringSubmission && [400, 401, 403, 404, 422].includes(Number(error?.status));
      currentData.videoExportStatus = definitelyRejected ? 'failed' : 'submitting';
      currentData.videoExportSubmission = definitelyRejected ? null : submission;
      currentData.videoExportError = String(error?.message || '导出任务提交结果待确认');
      writeWorkspace(pipeline, currentData);
      render();
      toast(error.message || '导出提交失败；可使用原幂等键恢复', true);
    } finally {
      videoRequests.delete(requestKey);
    }
  }
  async function cancelVideoExport(pipeline) {
    const data = localData(pipeline);
    if (!data.videoExportJobId) return;
    const jobId = data.videoExportJobId;
    const active = videoPolls.get(jobId);
    if (active?.timer) window.clearTimeout(active.timer);
    active?.controller?.abort();
    videoPolls.delete(jobId);
    try {
      const result = await api(`/api/video-tasks/${encodeURIComponent(jobId)}/cancel`, {method: 'POST'});
      const currentData = localData(pipeline);
      currentData.videoExportStatus = String(result.status || '') === 'canceled' ? 'canceled' : 'running';
      currentData.videoExportJobStatus = String(result.status || '');
      currentData.videoExportRemoteMayContinue = Boolean(result.remote_may_continue_or_bill);
      currentData.videoExportError = '';
      writeWorkspace(pipeline, currentData);
      render();
      toast('本地视频导出已取消');
    } catch (error) {
      const currentData = localData(pipeline);
      currentData.videoExportStatus = 'running';
      currentData.videoExportError = '取消请求未确认，可恢复查询导出状态。';
      writeWorkspace(pipeline, currentData);
      render();
      resumeVideoPolls(pipeline);
      toast(error.message || '本地导出取消失败', true);
    }
  }
  async function cancelVideoTask(pipeline, videoId) {
    const data = localData(pipeline);
    const item = data.videoScripts.find(value => value.id === videoId);
    if (!item?.videoJobId) return;
    const jobId = item.videoJobId;
    const active = videoPolls.get(jobId);
    if (active?.timer) window.clearTimeout(active.timer);
    active?.controller?.abort();
    videoPolls.delete(jobId);
    try {
      const result = await api(`/api/video-tasks/${encodeURIComponent(jobId)}/cancel`, {method: 'POST'});
      const currentData = localData(pipeline);
      const current = currentData.videoScripts.find(value => value.id === videoId);
      if (!current) return;
      current.videoStatus = String(result.status || '') === 'canceled' ? 'canceled' : 'running';
      current.videoJobStatus = String(result.status || '');
      current.videoRemoteMayContinue = Boolean(result.remote_may_continue_or_bill);
      current.videoError = '';
      writeWorkspace(pipeline, currentData);
      render();
      toast(current.videoRemoteMayContinue ? '本地任务已取消；上游可能继续运行或计费' : '视频任务已取消');
    } catch (error) {
      const currentData = localData(pipeline);
      const current = currentData.videoScripts.find(value => value.id === videoId);
      if (current) {
        current.videoStatus = 'running';
        current.videoError = '取消请求未确认，可恢复查询任务状态。';
        writeWorkspace(pipeline, currentData);
        render();
        resumeVideoPolls(pipeline);
      }
      toast(error.message || '视频任务取消失败', true);
    }
  }

  async function generateVideoScripts(pipeline, signal) {
    if (pendingFor(pipeline, 'video_scripts')) return;
    setPending(pipeline, 'video_scripts', true);
    let stageStarted = false; try {
      const data = updateInputData(pipeline); render(); if (!data.storyboard.shots.length) throw new Error('请先拆分具体分镜'); const review = data.storyboard.review; pipeline = (await startStageIfNeeded('audio_compose', pipeline, {storyboard_ready: true, onAccepted: () => { stageStarted = true; }})).pipeline; if (!review || review.status !== 'passed') toast(review ? `提示：分镜审核 ${review.score} 分，仍可继续生成视频脚本` : '提示：尚未完成分镜审核，仍可继续生成视频脚本'); const raw = await callTextAgent(pipeline, 'audio_compose', 'episode_prompt_seedance_scene', `请为以下已拆分分镜生成逐镜头详细视频制作脚本，只返回 JSON，格式为 {"scripts":[{"shotId":"","title":"","prompt":"","negative":"","assets":""}]}。即使分镜审核未通过，也要按当前分镜生成脚本，不要自行阻断。\n\n${JSON.stringify(data.storyboard.shots)}`, 'text', signal); const next = localData(pipeline); next.videoScripts = parseVideoScripts(raw, next.storyboard.shots); writeWorkspace(pipeline, next); render(); toast('高级单镜提示词工程师 agent 已生成视频脚本');
    } catch (error) { if (stageStarted) { const msg = signal?.aborted || error?.name === 'AbortError' ? '已取消本次视频脚本生成' : '视频脚本生成失败'; try { await completeStage('audio_compose', pipeline.pipeline_id, {status: 'failed', message: msg}); } catch (_) {} } throw error;
    } finally { setPending(pipeline, 'video_scripts', false); render(); }
  }
  async function completeVideoScript(pipeline) { const data = updateInputData(pipeline); if (!data.videoScripts.length) throw new Error('请先生成详细视频脚本'); await completeStage('audio_compose', pipeline.pipeline_id, {text: JSON.stringify(data.videoScripts), message: '视频脚本已确认'}); }

    return {
      cancelVideoExport,
      cancelVideoTask,
      completeVideoScript,
      generateVideo,
      generateVideoExport,
      generateVideoScripts,
      makeVideoIdempotencyKey,
      pollVideoTask,
      resumeVideoPolls,
      scheduleVideoPoll,
      stopVideoPolls
    };
  };
})();
