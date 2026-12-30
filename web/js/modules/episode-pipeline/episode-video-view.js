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

  mods.videoView = function (ctx) {
    const { STAGES, api, esc, videoPolls, videoRequests } = ctx;
    const assetsMarkup = (...a) => ctx.assetsMarkup(...a);
    const bindAssetTrackSync = (...a) => ctx.bindAssetTrackSync(...a);
    const create = (...a) => ctx.create(...a);
    const currentPipeline = (...a) => ctx.currentPipeline(...a);
    const iconSvg = (...a) => ctx.iconSvg(...a);
    const load = (...a) => ctx.load(...a);
    const localData = (...a) => ctx.localData(...a);
    const modelPicker = (...a) => ctx.modelPicker(...a);
    const pendingFor = (...a) => ctx.pendingFor(...a);
    const promptSource = (...a) => ctx.promptSource(...a);
    const q = (...a) => ctx.q(...a);
    const resumeVideoPolls = (...a) => ctx.resumeVideoPolls(...a);
    const scriptMarkup = (...a) => ctx.scriptMarkup(...a);
    const selectedVideoModel = (...a) => ctx.selectedVideoModel(...a);
    const stageFor = (...a) => ctx.stageFor(...a);
    const state = ctx.state;
    const statusChip = (...a) => ctx.statusChip(...a);
    const statusClass = (...a) => ctx.statusClass(...a);
    const statusText = (...a) => ctx.statusText(...a);
    const storyboardMarkup = (...a) => ctx.storyboardMarkup(...a);
    const syncChatActionControls = (...a) => ctx.syncChatActionControls(...a);
    const videoContextMarkup = (...a) => ctx.videoContextMarkup(...a);
    const videoContextReady = (...a) => ctx.videoContextReady(...a);
    const videoRequestKey = (...a) => ctx.videoRequestKey(...a);
    const videoStatusLabel = (...a) => ctx.videoStatusLabel(...a);

  function videoScriptMarkup(pipeline, stage, data) {
    const scripts = data.videoScripts;
    const selectedVideoAssets = scripts.filter(item => item.exportSelected && item.videoStatus === 'ready' && item.assetId);
    const exportRequestKey = videoRequestKey(pipeline, '__export__');
    const exportWaiting = videoRequests.has(exportRequestKey) || (data.videoExportStatus === 'running' && data.videoExportJobId && videoPolls.has(data.videoExportJobId));
    const exportContentUrl = safeVideoScriptUrl(data.videoExportUrl);
    const exportDownloadUrl = safeVideoScriptDownloadUrl(data.videoExportUrl);
    const busy = pendingFor(pipeline, 'video_scripts');
    const completed = scripts.filter(item => item.videoUrl && item.videoStatus !== 'running').length;
    const running = scripts.filter(item => item.videoStatus === 'running').length;
    const failed = scripts.filter(item => item.videoStatus === 'failed').length;
    const progress = scripts.length ? Math.round(completed / scripts.length * 100) : 0;
    const videoModel = selectedVideoModel(pipeline);
    const canRender = Boolean(videoModel.provider_id);
    const contextReady = videoContextReady(pipeline);
    return `<section class="video-script-rack ${statusClass(stage.status)}" id="stage-video-script" aria-label="视频脚本工作区">
      <div class="vs-panel">
        <div class="vs-master-head">
          <div><h2>步骤 04 / 视频脚本</h2><p>提示词链路：${esc(promptSource(pipeline, stage))} · <span class="vs-kicker">PER-SHOT PROMPT GENERATION</span></p></div>
          ${modelPicker(pipeline, stage)}${statusChip(stage.status)}
        </div>
        <div class="vs-agent"><div class="vs-agent-copy">
          ${iconSvg('precision_manufacturing', 'vs-agent-icon')}
          <div><h3>高级单镜提示词工程师 AGENT</h3><p>根据当前分镜，使用文本模型生成每个镜头的详细视频制作脚本。单镜头出片使用右侧视频模型。</p></div>
        </div><button class="hw-btn hw-btn-gold" type="button" data-video-scripts-generate ${busy || !data.storyboard.shots.length ? 'disabled' : ''}>${busy ? '正在生成视频脚本…' : '生成详细视频脚本'}</button></div>
        ${busy ? '<p role="status" aria-live="polite">提示词工程师正在生成，请稍候。</p>' : ''}
      </div>
      <div class="vs-grid"><div class="video-script-list">
        ${scripts.length ? scripts.map((item, index) => {
          const contentUrl = safeVideoScriptUrl(item.videoUrl);
          const downloadUrl = safeVideoScriptDownloadUrl(item.videoUrl);
          const requestKey = videoRequestKey(pipeline, item.id);
          const statusLabel = videoStatusLabel(item);
          const waiting = videoRequests.has(requestKey) || (item.videoStatus === 'running' && item.videoJobId && videoPolls.has(item.videoJobId));
          const blocked = item.videoStatus === 'unknown';
          return `<article class="vs-panel video-script-card">
          <div class="vs-card-head"><h3>镜头组 #${String(index + 1).padStart(2, '0')}</h3><span class="vs-badge">绑定 ${esc(item.shotId)}</span><span class="vs-badge">${esc(statusLabel)}</span></div>
          <label class="vs-field">主提示词 (POSITIVE SCRIPT PROMPT)<textarea data-video-field="prompt" data-video-id="${esc(item.id)}" rows="4">${esc(item.prompt)}</textarea></label>
          <label class="vs-field">反向提示词 (NEGATIVE PROMPT)<textarea data-video-field="negative" data-video-id="${esc(item.id)}" rows="2">${esc(item.negative)}</textarea></label>
          <div class="vs-actions"><label>资产槽 / 文本引用<input data-video-field="assets" data-video-id="${esc(item.id)}" value="${esc(item.assets)}"></label>
            ${item.videoStatus === 'ready' && item.assetId ? `<label class="vs-export-select"><input type="checkbox" data-video-export-select="${esc(item.id)}" ${item.exportSelected ? 'checked' : ''}><span>纳入合并导出</span></label>` : ''}
            <button class="hw-btn hw-btn-gold" type="button" data-video-generate="${esc(item.id)}" ${busy || !canRender || waiting || blocked || (!contextReady && !(item.videoStatus === 'submitting' && item.videoSubmission) && !(item.videoStatus === 'running' && item.videoJobId)) ? 'disabled' : ''}>${item.videoStatus === 'submitting' ? '恢复原请求' : item.videoStatus === 'running' ? (waiting ? '查询中…' : '继续查询') : item.videoUrl ? '重新生成视频' : '生成此镜头'}</button>
            ${item.videoStatus === 'running' && item.videoJobId ? `<button class="hw-btn hw-btn-danger" type="button" data-video-cancel="${esc(item.id)}" ${waiting ? 'disabled' : ''}>取消任务</button>` : ''}
            ${downloadUrl ? `<a class="hw-btn" href="${esc(downloadUrl)}" download>下载视频</a>` : ''}
          </div>
          ${item.videoStatus === 'submitting' ? '<p class="vs-task-note">提交结果待确认；恢复时会使用已保存的原始参数与幂等键，不会另建请求。</p>' : ''}
          ${item.videoStatus === 'unknown' ? '<p class="vs-task-note is-warning">服务端标记创建结果未知。为避免重复计费，已禁止自动重提；请先人工核实上游任务。</p>' : ''}
          ${item.videoRemoteMayContinue && item.videoJobStatus !== 'succeeded' ? `<p class="vs-task-note is-warning">${item.videoStatus === 'canceled' ? '本地任务已取消，但' : '本地未确认任务成功；'}上游任务可能继续运行或计费。</p>` : ''}
          ${item.videoError ? `<p class="vs-task-note is-warning">${esc(item.videoError)}</p>` : ''}
          ${contentUrl ? `<video class="vs-video-preview" controls preload="metadata" src="${esc(contentUrl)}">浏览器不支持视频预览。</video>` : ''}
        </article>`;
        }).join('') : `<div class="vs-panel vs-empty"><h3>等待逐镜视频脚本</h3><p>${data.storyboard.shots.length ? `已有 ${data.storyboard.shots.length} 个分镜，点击上方按钮生成详细视频脚本。` : '请先完成分镜拆分，再开始逐镜提示词编译。'}</p><button class="hw-btn" type="button" data-goto-step="video">前往分镜脚本</button></div>`}
      </div><aside class="vs-rail" aria-label="视频生成控制机架">
        <section class="vs-panel"><h3>镜头出片进度 / SHOT OUTPUT</h3><div class="vs-dial" style="--vs-progress:${progress}" role="img" aria-label="已出片 ${completed} / ${scripts.length}"><div class="vs-dial-inner"><strong>${progress}%</strong><small>已生成镜头</small></div></div><span class="vs-readout">${completed} / ${scripts.length} SHOTS</span></section>
        <section class="vs-panel"><h3>任务状态 / RENDER STATUS</h3><dl class="vs-metrics"><dt>生成中</dt><dd>${running}</dd><dt>已出片</dt><dd>${completed}</dd><dt>失败待重试</dt><dd>${failed}</dd></dl></section>
        <section class="vs-panel"><h3>出片控制 / RENDER ENGINE</h3>${modelPicker(pipeline, {stage: 'video_render', modelKind: 'video', modelLabel: '视频模型'})}
          ${videoContextMarkup(pipeline)}
          <dl class="vs-metrics"><dt>单镜时长</dt><dd>5 秒</dd><dt>画幅</dt><dd>16:9</dd></dl>
          <p>运镜加速度、采样步数与种子锁定尚未对接，不作为生成参数提交。资产槽按文本引用随提示词发送，不自动附加参考图片。</p>
          ${!canRender ? '<p>暂无可用视频模型，请先在设置中配置。</p>' : ''}
        </section>
        <section class="vs-panel"><h3>合并导出 / LOCAL EXPORT</h3>
          <p>已选 ${selectedVideoAssets.length} 个本项目已生成镜头；导出在本机 FFmpeg 执行，不调用视频 Provider。</p>
          <button class="hw-btn hw-btn-gold" type="button" data-video-export ${exportWaiting || ((!selectedVideoAssets.length || !contextReady) && !data.videoExportSubmission && !(data.videoExportStatus === 'running' && data.videoExportJobId)) ? 'disabled' : ''}>${data.videoExportStatus === 'submitting' ? '恢复原导出请求' : data.videoExportStatus === 'running' ? (exportWaiting ? '导出处理中…' : '继续查询导出') : '合并导出 720p / 30fps'}</button>
          ${data.videoExportStatus ? `<p class="vs-task-note">导出状态：${esc(data.videoExportStatus)}${data.videoExportJobId ? ` · ${esc(data.videoExportJobId)}` : ''}</p>` : ''}
          ${data.videoExportStatus === 'running' && data.videoExportJobId ? '<button class="hw-btn hw-btn-danger" type="button" data-video-export-cancel>取消本地导出</button>' : ''}
          ${data.videoExportError ? `<p class="vs-task-note is-warning">${esc(data.videoExportError)}</p>` : ''}
          ${exportContentUrl ? `<video class="vs-video-preview" controls preload="metadata" src="${esc(exportContentUrl)}">浏览器不支持视频预览。</video><a class="hw-btn" href="${esc(exportDownloadUrl)}" download>下载合并视频</a>` : ''}
          ${data.videoExportStatus === 'submitting' ? '<p class="vs-task-note">恢复将使用已保存的原选择和幂等键。</p>' : ''}
        </section>
      </aside></div>
      <footer class="vs-panel vs-footer"><span class="vs-kicker">${esc(pipeline.title || '未命名剧集')} · ${scripts.length} 个镜头脚本</span><div class="vs-actions"><button class="hw-btn" type="button" data-goto-step="video">上一步：分镜脚本</button><button class="hw-btn" type="button" data-save-video-script ${busy || !scripts.length ? 'disabled' : ''}>保存脚本</button>${stage.status === 'running' && scripts.length ? `<button class="hw-btn hw-btn-gold" type="button" data-complete-video-script ${busy ? 'disabled' : ''}>保存视频脚本并完成阶段</button>` : ''}</div></footer>
    </section>`;
  }

  function safeVideoScriptUrl(value) {
    if (!value) return '';
    try {
      const url = new URL(value, location.origin);
      return url.origin === location.origin && /^\/api\/video-tasks\/[^/]+\/content$/.test(url.pathname) ? url.href : '';
    } catch (_) { return ''; }
  }

  function safeVideoScriptDownloadUrl(value) {
    const safeUrl = safeVideoScriptUrl(value);
    if (!safeUrl) return '';
    const url = new URL(safeUrl, location.origin);
    url.searchParams.set('download', '1');
    return url.href;
  }

  function pipelineMarkup(pipeline) {
    const data = localData(pipeline);
    const project = state.projects.find(item => item.id === state.projectId);
    const projectName = project ? (project.name || project.id) : '';
    const epIndex = state.pipelines.findIndex(item => item.pipeline_id === pipeline.pipeline_id);
    const epLabel = 'EP' + String((epIndex >= 0 ? epIndex : 0) + 1).padStart(2, '0');
    const stages = STAGES.map(spec => stageFor(pipeline, spec.key));
    const activeIndex = Math.max(0, STAGES.findIndex(item => item.key === state.activeStep));
    const stageViews = [scriptMarkup, assetsMarkup, storyboardMarkup, videoScriptMarkup];
    const progress = Math.round(Number(pipeline.progress?.percent || 0));

    if (state.activeStep === 'script') {
      return stageViews[0](pipeline, stages[0], data);
    }
    if (state.activeStep === 'assets') {
      return stageViews[1](pipeline, stages[1], data);
    }
    if (state.activeStep === 'video') {
      return stageViews[2](pipeline, stages[2], data);
    }
    if (state.activeStep === 'audio_compose') {
      return stageViews[3](pipeline, stages[3], data);
    }

    return `<section class="panel pipeline-shell"><div class="pipeline-title-row"><div class="pipeline-title-side"><h2 class="pipeline-page-title" title="EPISODE PIPELINE / ${esc(pipeline.pipeline_id)}"><span class="accent">剧集制片</span> / ${esc(projectName || '未选择项目')}</h2><div class="pipeline-status-side">${statusChip(pipeline.status)}<span>整体进度 ${progress}%</span></div></div><div><h2 class="pipeline-episode-title">${epLabel}-${esc(pipeline.title || '未命名剧集')}</h2><p>${esc(pipeline.seed || '尚未填写创作种子')}</p></div><div class="pipeline-meta-side"><button class="hw-btn hw-btn-gold" type="button" data-open-create${state.projectId ? '' : ' disabled'}>新建剧集</button><select data-pipeline-select aria-label="选择剧集">${state.pipelines.map(item => `<option value="${esc(item.pipeline_id)}"${item.pipeline_id === pipeline.pipeline_id ? ' selected' : ''}>${esc(item.title || item.pipeline_id)}</option>`).join('')}</select></div></div><div class="pipeline-progress"><span style="width:${Math.max(0, Math.min(100, progress))}%"></span></div><div class="stage-stack">${stageViews[activeIndex](pipeline, stages[activeIndex], data)}</div></section>`;
  }

  function stageSectionId(key) { return key === 'video' ? 'stage-storyboard' : key === 'audio_compose' ? 'stage-video-script' : `stage-${key}`; }

  function renderStepNav() {
    const nav = q('#episodeStepNav');
    if (!nav) return;
    if (STAGES.some(spec => spec.key === state.activeStep)) {
      nav.hidden = true;
      nav.innerHTML = '';
      if (window.EpisodeLiquidMetal) window.EpisodeLiquidMetal.refresh();
      return;
    }
    const pipeline = currentPipeline();
    if (!pipeline) { nav.hidden = true; nav.innerHTML = ''; if (window.EpisodeLiquidMetal) window.EpisodeLiquidMetal.refresh(); return; }
    const previousFocus = document.activeElement?.closest?.('#episodeStepNav') ? String(document.activeElement.dataset.step || '') : '';
    const stages = STAGES.map(spec => stageFor(pipeline, spec.key));
    nav.hidden = false;
    nav.innerHTML = STAGES.map((spec, index) => `<button type="button" class="btn-segmented-item workflow-step ${state.activeStep === spec.key ? 'is-active' : ''} ${statusClass(stages[index].status)}" data-step="${esc(spec.key)}" role="tab" aria-selected="${state.activeStep === spec.key}" aria-controls="${stageSectionId(spec.key)}" tabindex="${state.activeStep === spec.key ? '0' : '-1'}"><strong>${esc(spec.display)}</strong><small>${esc(statusText(stages[index].status))}</small></button>`).join('');
    if (previousFocus) nav.querySelector(`[data-step="${CSS.escape(previousFocus)}"]`)?.focus();
    if (window.EpisodeLiquidMetal) window.EpisodeLiquidMetal.refresh();
  }

  function emptyPipelineMarkup() {
    const proj = state.projects.find(p => p.id === state.projectId);
    const projectName = proj ? (proj.name || proj.title || state.projectId) : (localStorage.getItem('workspace_project_name') || state.projectId);
    const libraries = state.libraries || [];
    const libraryOpts = libraries.map(lib => `<option value="${esc(lib.id)}">${esc(lib.name || lib.id)}</option>`).join('') || '<option value="episode">系统剧集提示词库</option>';

    return `<section class="panel empty-pipeline-shell champagne-card rounded-xl p-8 max-w-3xl mx-auto my-10 flex flex-col gap-6 shadow-2xl border border-gold-primary/20 bg-gradient-to-b from-[#14161f] to-[#0c0d12]">
      <div class="flex items-center justify-between pb-4 border-b border-white/10">
        <div class="flex items-center gap-3">
          <div class="w-10 h-10 rounded-lg bg-gold-primary/10 border border-gold-primary/30 flex items-center justify-center text-gold-light shadow-[0_0_12px_rgba(223,195,132,0.2)]">
            ${iconSvg('theater_comedy', 'w-6 h-6 text-gold-primary')}
          </div>
          <div>
            <div class="flex items-center gap-2">
              <span class="font-mono gw-type-body-smst text-gold-dim font-bold">PROJECT WORKBENCH</span>
              <span class="text-neutral-600 font-mono">/</span>
              <span class="font-display gw-type-body-md text-gold-light font-bold">${esc(projectName || '未命名项目')}</span>
            </div>
            <h2 class="font-display gw-type-headline-sm text-neutral-100 font-medium mt-0.5">从创建剧集（或者影片）开始</h2>
          </div>
        </div>
        <div class="flex items-center gap-2">
          <span class="px-2.5 py-1 rounded bg-[#090a0d] font-mono gw-type-body-sm text-neutral-400 border border-white/5">EMPTY PIPELINE</span>
        </div>
      </div>

      <p class="font-body gw-type-body-md text-neutral-300 leading-relaxed">
        当前项目尚未建立剧集或影片流水线。创建首部剧集后，剧本生成、资产提取、分镜设计与视频脚本将共享整套持久化任务上下文与工程资产。
      </p>

      <form data-create-form class="flex flex-col gap-4 bg-[#090a0d]/80 p-5 rounded-lg border border-white/5">
        <div class="grid grid-cols-1 md:grid-cols-2 gap-4">
          <div class="flex flex-col gap-1.5">
            <label class="font-mono gw-type-body-md text-neutral-300r flex items-center justify-between">
              <span>剧集或影片名称 *</span>
              <span class="text-gold-dim font-normal">TITLE</span>
            </label>
            <input name="title" required maxlength="200" value="第一集" placeholder="例如：第一集 / 序幕 / 宣传短片" class="w-full bg-[#12141a] text-neutral-200 font-mono gw-type-body-md px-3.5 py-2 rounded border border-white/10 focus:outline-none focus:border-gold-primary/60 transition-all shadow-inner">
          </div>

          <div class="flex flex-col gap-1.5">
            <label class="font-mono gw-type-body-md text-neutral-300r flex items-center justify-between">
              <span>绑定提示词库</span>
              <span class="text-gold-dim font-normal">PROMPT LIBRARY</span>
            </label>
            <div class="relative">
              <select name="prompt_library_id" required class="w-full appearance-none bg-[#12141a] text-neutral-200 font-mono gw-type-body-md px-3.5 py-2 rounded border border-white/10 focus:outline-none focus:border-gold-primary/60 transition-all cursor-pointer">
                ${libraryOpts}
              </select>
              ${iconSvg('unfold_more', 'w-4 h-4 absolute right-3 top-2.5 text-neutral-400 pointer-events-none')}
            </div>
          </div>
        </div>

        <div class="flex flex-col gap-1.5">
          <label class="font-mono gw-type-body-md text-neutral-300r flex items-center justify-between">
            <span>创作种子 / 故事大纲</span>
            <span class="text-neutral-500 font-normal">SEED</span>
          </label>
          <textarea name="seed" maxlength="20000" rows="3" placeholder="在此输入本集或影片的故事大纲、核心冲突与主线线索（可选）..." class="w-full bg-[#12141a] text-neutral-200 font-body gw-type-body-md p-3 rounded border border-white/10 focus:outline-none focus:border-gold-primary/60 transition-all resize-none shadow-inner"></textarea>
        </div>

        <div class="flex items-center justify-between pt-2 border-t border-white/5 mt-1">
          <span class="form-error text-brand-red font-mono gw-type-body-sm" data-error role="alert"></span>
          <div class="flex items-center gap-3">
            <button class="hw-btn hw-btn-gold flex items-center gap-2 cursor-pointer" type="submit">
              ${iconSvg('play_arrow', 'w-4 h-4')}
              <span>创建剧集流水线并进入工坊</span>
            </button>
          </div>
        </div>
      </form>
    </section>`;
  }

  function render() {
    const root = q('#episodePipeline');
    renderStepNav();
    if (state.activeStep === 'script') {
      document.body.classList.add('is-script-step');
    } else {
      document.body.classList.remove('is-script-step');
    }
    if (state.activeStep === 'assets') {
      document.body.classList.add('is-assets-step');
    } else {
      document.body.classList.remove('is-assets-step');
    }
    if (!root) return;
    if (!state.projectId) { root.innerHTML = '<section class="panel episode-empty"><h2>先选择一个项目</h2><p>剧集流水线必须绑定项目，项目权限会在每次读取和写入时校验。</p></section>'; return; }
    if (!state.pipelines.length) { root.innerHTML = emptyPipelineMarkup(); return; }
    root.innerHTML = pipelineMarkup(currentPipeline()); syncChatActionControls(currentPipeline());
    if (state.activeStep === 'assets') {
      bindAssetTrackSync();
    }
    resumeVideoPolls(currentPipeline());
  }
  // 内置示例目录：**只在**真实 /api/asset-registry/projects 不可用时作为显式降级占位，
  // 必须在 UI 上标明「未接入」，不得被读成真实项目数据。
  const DEMO_PROJECTS_FALLBACK = [
    { id: 'proj-01', name: '《神谕之地》', title: '《神谕之地》' },
    { id: 'proj-02', name: '《赛博修真：重构法则》', title: '《赛博修真：重构法则》' },
    { id: 'proj-03', name: '《钛金纪元：序幕》', title: '《钛金纪元：序幕》' },
    { id: 'proj-05', name: '《霓虹脉冲 2099》', title: '《霓虹脉冲 2099》' }
  ];

  // 同上：该演示流水线不存在于任何后端，不可被当作真实任务快照。
  const DEMO_PIPELINE_FALLBACK = {
    pipeline_id: 'pipe-demo-01',
    project_id: 'proj-01',
    title: '第一集：深空信标',
    seed: '末日废土与神谕AI冲突，主角Ellen探索古代泰坦残骸，战术目镜与神经芯片接口连接。',
    status: 'running',
    progress: { percent: 65 },
    prompt_library_id: 'episode',
    stages: [
      { stage: 'script', label: '剧本生成', status: 'succeeded', result: { output_text: '### 《神谕之地》EP01：深空信标\n\n**场景一：暴雨天台**\n霓虹闪烁的废墟都市，暴雨倾泻。艾伦立于悬崖边缘，战术目镜扫描着远方的泰坦残骸...\n\n**场景二：神经芯片实验室**\n探针闪烁微弱琥珀光芒，生物芯片接入接口...' } },
      { stage: 'assets', label: '资产生成', status: 'succeeded', result: {} },
      { stage: 'video', label: '分镜脚本', status: 'running', result: {} },
      { stage: 'audio_compose', label: '视频脚本', status: 'queued', result: {} }
    ]
  };

  // 显式降级（用户 2026-09-21 裁决第 3 项 / Phase 9T）：本页原有的 `.catch(() => fallback)`
  // 是**静默降级**——后端未接入（404/501）时静默回落到内置演示数据，UI 上不说明来源，
  // 容易被读成真实数据。此处改为：仍保留可用回落（不破坏页面可用性），但把「未接入」
  // 写进页面可见的降级清单，并打 data-gw-degradation="not_integrated" 标记。
  const episodeDegradations = [];
  function recordDegradation(url, code) {
    const kind = code === 'NOT_INTEGRATED' ? 'not_integrated'
      : (code === 'SERVICE_UNAVAILABLE' ? 'service_unavailable' : 'error');
    if (!episodeDegradations.some(item => item.url === url && item.kind === kind)) {
      episodeDegradations.push({ url: String(url), kind });
    }
    const host = q('#episodeDegradation');
    if (!host) return;
    host.hidden = false;
    // 按 kind 归并，避免同一条文案重复堆叠；端点明细放进 title 便于核对。
    const groups = new Map();
    episodeDegradations.forEach(item => {
      const g = groups.get(item.kind) || { kind: item.kind, urls: [] };
      g.urls.push(item.url);
      groups.set(item.kind, g);
    });
    // 宿主元素上的单一标记按优先级汇总（未接入 > 服务不可用 > 其他），
    // 不使用「最后一次写入获胜」，否则同一页多个端点失败时标记不确定（审核发现 D2 同类问题）。
    host.dataset.gwDegradation = episodeDegradations.some(i => i.kind === 'not_integrated') ? 'not_integrated'
      : (episodeDegradations.some(i => i.kind === 'service_unavailable') ? 'service_unavailable' : 'error');
    host.innerHTML = [...groups.values()].map(group => {
      const text = group.kind === 'not_integrated' ? '该功能尚未接入后端（未纳入当前切片）'
        : (group.kind === 'service_unavailable' ? '后端服务暂时不可用，请稍后重试' : '后端请求失败');
      const suffix = group.urls.length > 1 ? ' ×' + group.urls.length : '';
      return `<span data-gw-degradation="${group.kind}" title="${esc(group.urls.join('\n'))}">${esc(text + suffix)}</span>`;
    }).join('');
    if (window.lucide?.createIcons) window.lucide.createIcons({attrs: {'aria-hidden': 'true'}});
  }
  // 重置本轮降级状态（审核发现 D1）：由 load() 在每次重新读取前调用。
  function resetDegradations() {
    episodeDegradations.length = 0;
    const host = q('#episodeDegradation');
    if (!host) return;
    host.hidden = true;
    host.removeAttribute('data-gw-degradation');
    host.textContent = '';
  }
  async function loadWithExplicitFallback(url, fallback) {
    try {
      return await api(url);
    } catch (error) {
      recordDegradation(url, error && error.code);
      return fallback;
    }
  }


    return {
      DEMO_PIPELINE_FALLBACK,
      DEMO_PROJECTS_FALLBACK,
      emptyPipelineMarkup,
      episodeDegradations,
      loadWithExplicitFallback,
      pipelineMarkup,
      recordDegradation,
      render,
      renderStepNav,
      resetDegradations,
      safeVideoScriptDownloadUrl,
      safeVideoScriptUrl,
      stageSectionId,
      videoScriptMarkup
    };
  };
})();
