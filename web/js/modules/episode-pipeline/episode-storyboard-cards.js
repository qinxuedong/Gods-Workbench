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

  mods.storyboardCards = function (ctx) {
    const { STAGES, esc } = ctx;
    const assetDocumentReady = (...a) => ctx.assetDocumentReady(...a);
    const callTextAgent = (...a) => ctx.callTextAgent(...a);
    const completeStage = (...a) => ctx.completeStage(...a);
    const iconSvg = (...a) => ctx.iconSvg(...a);
    const localData = (...a) => ctx.localData(...a);
    const modelOptions = (...a) => ctx.modelOptions(...a);
    const normalizeStoryboardOutline = (...a) => ctx.normalizeStoryboardOutline(...a);
    const outlineIsReady = (...a) => ctx.outlineIsReady(...a);
    const parseJson = (...a) => ctx.parseJson(...a);
    const parseShots = (...a) => ctx.parseShots(...a);
    const pendingAssetImages = (...a) => ctx.pendingAssetImages(...a);
    const q = (...a) => ctx.q(...a);
    const remember = (...a) => ctx.remember(...a);
    const render = (...a) => ctx.render(...a);
    const renderStoryboardModelBadge = (...a) => ctx.renderStoryboardModelBadge(...a);
    const selectedProviderModel = (...a) => ctx.selectedProviderModel(...a);
    const setPending = (...a) => ctx.setPending(...a);
    const startStageIfNeeded = (...a) => ctx.startStageIfNeeded(...a);
    const storyboardReviewFeedback = (...a) => ctx.storyboardReviewFeedback(...a);
    const storyboardRevisionChanged = (...a) => ctx.storyboardRevisionChanged(...a);
    const storyboardSource = (...a) => ctx.storyboardSource(...a);
    const switchStep = (...a) => ctx.switchStep(...a);
    const toast = (...a) => ctx.toast(...a);
    const updateInputData = (...a) => ctx.updateInputData(...a);
    const writeWorkspace = (...a) => ctx.writeWorkspace(...a);

  function storyboardModelSelector(pipeline, stage) {
    const spec = STAGES.find(item => item.key === stage.stage) || {};
    const modelKind = stage.modelKind || spec.modelKind || 'text';
    const options = modelOptions(modelKind);
    const selected = selectedProviderModel(pipeline, stage.stage, modelKind);
    return `<div class="flex items-center bg-[#07080c] border border-[#242735] px-3 py-1.5 rounded-lg shadow-inner gap-2.5">
      <span class="font-mono gw-type-body-sm text-[#717688]">文本推理模型</span>
      <select class="bg-[#14161f] border border-gold-primary/30 text-gold-light font-mono gw-type-body-md font-semibold rounded px-2 py-0.5 focus:outline-none focus:border-gold-primary cursor-pointer" data-stage-model="video" aria-label="选择文本推理模型" ${options.length ? '' : 'disabled'}>
        ${options.length ? options.map(item => `<option value="${esc(`${item.provider_id}:::${item.model}`)}"${item.provider_id === selected.provider_id && item.model === selected.model ? ' selected' : ''}>${esc(item.provider_name)} / ${esc(item.label)}</option>`).join('') : '<option>未配置模型</option>'}
      </select>
      <div class="h-4 w-px bg-[#20232f]"></div>
      <div class="flex items-center gap-1.5 pl-0.5">
        ${renderStoryboardModelBadge(options, selected)}

      </div>
    </div>`;
  }

  function storyboardOutlineCard(label, key, num, value, placeholder, tag) {
    return `<div class="w-full bg-[#11131a] rounded-lg p-3 border storyboard-outline-card transition-all shadow-md group" data-outline-field-wrap="${esc(key)}">
      <div class="flex items-center justify-between pb-2 border-b border-[#181a24]">
        <div class="flex items-center gap-2">
          <span class="font-mono gw-type-body-sm px-2 py-0.5 bg-gold-primary/20 text-gold-light font-extrabold border border-gold-primary/40 rounded">${esc(num)}</span>
          <span class="font-display font-bold gw-type-body-md text-gold-light">${esc(label)}</span>
          <span class="font-mono gw-type-body-sm text-[#6d7283]">${esc(tag)}</span>
        </div>
        <button class="hw-btn flex items-center gap-1 cursor-pointer" type="button" data-outline-expand aria-expanded="true">
          <span>收起</span>
          ${iconSvg('unfold_more', 'w-3 h-3 text-gold-dim')}
        </button>
      </div>
      <div class="outline-field-body pt-2.5">
        <div class="gw-text-surface-shell p-1.5">
          <textarea class="gw-text-surface w-full font-body p-2 resize-y" data-outline-field="${esc(key)}" data-gw-text-surface rows="3" placeholder="${esc(placeholder)}">${esc(value)}</textarea>
        </div>
      </div>
    </div>`;
  }

  function storyboardActsCard(acts) {
    return `<div class="w-full bg-[#11131a] rounded-lg p-3 border storyboard-outline-card transition-all shadow-md" data-outline-field-wrap="fiveActs">
      <div class="flex items-center justify-between pb-2 border-b border-[#181a24]">
        <div class="flex items-center gap-2">
          <span class="font-mono gw-type-body-sm px-2 py-0.5 bg-[#1e2230] text-gold-light font-extrabold border border-[#2e3448] rounded">04</span>
          <span class="font-display font-bold gw-type-body-md text-gold-light">五幕结构 (每行一条逐条展开)</span>
          <span class="font-mono gw-type-body-sm text-[#6d7283]">5-ACT DRAMATIC BEATS</span>
        </div>
        <button class="hw-btn flex items-center gap-1 cursor-pointer" type="button" data-outline-expand aria-expanded="true">
          <span>收起</span>
          ${iconSvg('unfold_more', 'w-3 h-3 text-gold-dim')}
        </button>
      </div>
      <div class="outline-field-body flex flex-col gap-2 pt-2.5">
        ${acts.map((act, index) => `<div class="gw-text-surface-shell flex items-start gap-2.5 p-2">
          <span class="font-mono gw-type-body-sm ${index === 1 ? 'bg-gold-primary/20 text-gold-light border-gold-primary/40' : index === 2 ? 'bg-amber-500/20 text-amber-300 border-amber-500/40' : 'gw-text-surface-badge'} border px-2 py-0.5 rounded shrink-0 font-bold">第 ${index + 1} 幕</span>
          <textarea class="gw-text-surface flex-1 p-1.5 resize-y" data-outline-act="${index}" data-gw-text-surface rows="2" placeholder="第 ${index + 1} 幕推进情节">${esc(act)}</textarea>
        </div>`).join('')}
      </div>
    </div>`;
  }

  function storyboardShotCard(shot, index) {
    return `<article class="storyboard-shot-card bg-gradient-to-b from-[#14161f] to-[#0c0d12] border border-[#222634] rounded-xl p-4 shadow-[0_8px_20px_rgba(0,0,0,0.7)] flex flex-col gap-3 group">
      <!-- 头部：镜号、时长、镜头类型 -->
      <div class="flex items-center justify-between pb-2 border-b border-[#1c1f2b]">
        <div class="flex items-center gap-2">
          <span class="w-2 h-2 rounded-full bg-gold-primary shadow-[0_0_6px_#dfc384]"></span>
          <span class="font-mono gw-type-body-sm font-bold text-gold-light">分镜 #${String(index + 1).padStart(2, '0')}</span>
          <span class="font-mono gw-type-body-sm px-1.5 py-0.5 bg-[#1b1e2a] text-[#a0a5b8] border border-[#2b3042] rounded">${esc(shot.shotType || 'A')} 类镜头</span>
        </div>
        <div class="flex items-center gap-1.5 bg-[#090a0e] px-2.5 py-0.5 rounded border border-[#1f222e]">
          ${iconSvg('timer', 'w-3.5 h-3.5 text-gold-dim')}
          <span class="font-mono gw-type-body-sm text-gold-primary font-bold">${Number(shot.duration || 8)}s</span>
        </div>
      </div>

      <!-- 参数调整格栅：标题、机位、景别、运动、转场 -->
      <div class="grid grid-cols-2 sm:grid-cols-5 gap-2 font-mono gw-type-body-sm">
        <div class="flex flex-col gap-1 col-span-2 sm:col-span-1">
          <span class="gw-type-body-sm text-[#6d7283]">镜头标题</span>
          <input class="bg-[#090b10] border border-[#222532] focus:border-gold-primary/50 text-[#e1e4ed] px-2 py-1 rounded gw-type-body-md focus:outline-none" data-shot-field="title" data-shot-id="${esc(shot.id)}" value="${esc(shot.title)}" placeholder="镜头简述">
        </div>
        <div class="flex flex-col gap-1">
          <span class="gw-type-body-sm text-[#6d7283]">机位视点</span>
          <input class="bg-[#090b10] border border-[#222532] focus:border-gold-primary/50 text-[#e1e4ed] px-2 py-1 rounded gw-type-body-md focus:outline-none" data-shot-field="camera" data-shot-id="${esc(shot.id)}" value="${esc(shot.camera)}" placeholder="如 平视/仰拍">
        </div>
        <div class="flex flex-col gap-1">
          <span class="gw-type-body-sm text-[#6d7283]">景别规模</span>
          <input class="bg-[#090b10] border border-[#222532] focus:border-gold-primary/50 text-[#e1e4ed] px-2 py-1 rounded gw-type-body-md focus:outline-none" data-shot-field="scene" data-shot-id="${esc(shot.id)}" value="${esc(shot.scene)}" placeholder="如 特写/中景">
        </div>
        <div class="flex flex-col gap-1">
          <span class="gw-type-body-sm text-[#6d7283]">运镜动作</span>
          <input class="bg-[#090b10] border border-[#222532] focus:border-gold-primary/50 text-[#e1e4ed] px-2 py-1 rounded gw-type-body-md focus:outline-none" data-shot-field="movement" data-shot-id="${esc(shot.id)}" value="${esc(shot.movement)}" placeholder="如 推进/固定">
        </div>
        <div class="flex flex-col gap-1">
          <span class="gw-type-body-sm text-[#6d7283]">转场意图</span>
          <input class="bg-[#090b10] border border-[#222532] focus:border-gold-primary/50 text-[#e1e4ed] px-2 py-1 rounded gw-type-body-md focus:outline-none" data-shot-field="transition" data-shot-id="${esc(shot.id)}" value="${esc(shot.transition)}" placeholder="如 硬切/闪白">
        </div>
      </div>

      <!-- 关键节拍描述区 -->
      <div class="flex flex-col gap-1">
        <div class="flex items-center justify-between gw-type-body-sm font-mono text-[#6d7283]">
          <span>关键节拍与剧本内容 (KEY BEATS)</span>
          <span>SHOT-ID: ${esc(shot.id)}</span>
        </div>
        <div class="bg-[#07080c] p-2.5 rounded-lg border border-[#1a1c26] shadow-inner">
          <textarea class="w-full bg-transparent border-0 text-[#d4d8e5] gw-type-body-sm leading-relaxed focus:outline-none focus:ring-0 resize-y" data-shot-field="content" data-shot-id="${esc(shot.id)}" rows="3" placeholder="填写该镜头的关键动作、台词与身位节拍">${esc(shot.content || shot.beats)}</textarea>
        </div>
      </div>
    </article>`;
  }

  async function generateOutline(pipeline, signal) { const data = updateInputData(pipeline); const source = storyboardSource(pipeline, data); const targetDuration = String(q('[data-script-duration]')?.value || '').trim() || '按剧本实际时长判断'; if (!source.trim()) throw new Error('请先完成剧本生成'); if (!assetDocumentReady(pipeline, data)) throw new Error('请先生成资产设定文档'); const pendingImages = pendingAssetImages(pipeline, data); let stageStarted = false; try { pipeline = (await startStageIfNeeded('video', pipeline, {asset_document_ready: true, onAccepted: () => { stageStarted = true; }})).pipeline; if (pendingImages) toast(`提示：还有 ${pendingImages} 项资产图片未生成或未完成，不影响分镜大纲生成`); const raw = await callTextAgent(pipeline, 'video', 'episode_prompt_segment_planning', `请严格按照已注入的系统提示词模板中的 JSON 契约执行，只返回一个合法裸 JSON 对象，不要使用 Markdown 代码块、不要解释。顶层字段必须严格且只能是 coreConflict、protagonistMotivation、informationGain、fiveActs、sceneQuality、shots，不得增删字段；fiveActs 必须正好包含 5 条非空中文推进，coreConflict、protagonistMotivation、informationGain、sceneQuality 必须为非空中文文本；shots 数量必须为 1-24 个并匹配目标时长，避免切得过碎。每个 shot 必须严格且只能是 index、title、scriptContent、shotType、keyBeats 五个字段：index 必须是整数数字且从 0 开始连续递增（第 1 个镜头 index 为 0，第 2 个为 1，依此类推，严禁从 1 开始编号，严禁使用字符串数字）；title 与 scriptContent 必须为非空中文文本；shotType 只能是 A、B、C、D 之一；keyBeats 至少包含 2 条非空中文短节拍字符串。资产连续性和武侠题材的身位、出招、兵器、空间方位必须写入可拍内容与关键节拍。\n\n目标时长：${targetDuration}\n\n剧本：\n${source}\n\n资产设定文档：\n${JSON.stringify(data.assets)}`, 'text', signal); const outline = normalizeStoryboardOutline(raw); const next = localData(pipeline); next.storyboard.outline = JSON.stringify(outline, null, 2); writeWorkspace(pipeline, next); render(); toast('分镜规划导演 agent 已生成符合模板的大纲'); } catch (error) { if (stageStarted) { const msg = signal?.aborted || error?.name === 'AbortError' ? '已取消本次分镜大纲生成' : '分镜大纲生成失败'; try { await completeStage('video', pipeline.pipeline_id, {status: 'failed', message: msg}); } catch (_) {} } throw error; } }
  async function splitShots(pipeline, signal) { const data = updateInputData(pipeline); if (!outlineIsReady(data.storyboard.outline)) throw new Error('请先补齐并确认大纲字段'); const raw = await callTextAgent(pipeline, 'video', 'episode_prompt_segment_split', `请严格按照已注入的系统提示词模板中的分镜拆分契约，只返回一个合法 JSON 对象（顶层为包含 shots 数组的对象），不要 Markdown、不要解释。每个镜头对象包含 index（从 0 开始的连续整数）、title、durationSec（数字秒）、shotType（A/B/C/D）、cameraPosition、shotSize、movement、transitionIntent、keyBeats（中文短节拍数组）、scriptContent（非空中文具体动作与台词）。请根据以下步骤1大纲拆分具体镜头，保持主线因果与镜头顺序连贯，不要丢失 scriptContent 与 keyBeats。\n\n步骤1大纲：\n${data.storyboard.outline}`, 'text', signal); data.storyboard.shots = parseShots(raw, data.storyboard.outline); if (!data.storyboard.shots.length) throw new Error('分镜拆分返回为空，无法进入下一步'); writeWorkspace(pipeline, data); render(); toast(`分镜师 agent 已拆分 ${data.storyboard.shots.length} 个镜头`); }
  async function reviseStoryboard(pipeline, signal) { const data = updateInputData(pipeline); const review = data.storyboard.review; if (!review || !data.storyboard.shots.length) throw new Error('没有可修改的分镜或审核意见'); const feedback = storyboardReviewFeedback(review); if (feedback.issues.length < 2 || feedback.suggestions.length < 2 || feedback.priority.length < 2) throw new Error('审核意见不完整，无法提交重拆分'); const outline = parseJson(data.storyboard.outline) || data.storyboard.outline; const revisionInput = {outline, currentShots: data.storyboard.shots, reviewFeedback: feedback}; setPending(pipeline, 'storyboardReview', 'revision'); render(); try { const raw = await callTextAgent(pipeline, 'video', 'episode_prompt_segment_split', `你是负责执行审核修改的分镜师 agent。必须先读取 reviewFeedback，再严格按 priority 顺序执行，并逐条落实全部 issues 和 suggestions；每条意见至少要改动一个对应镜头字段，修改必须体现在 durationSec、cameraPosition、shotSize、movement、transitionIntent、keyBeats、scriptContent 之一。严禁原样复述 currentShots，严禁只解释不改稿。保持镜头数量、index 顺序、角色资产、场景资产和主线因果连续。输出完整步骤2 JSON，顶层为包含 shots 数组的对象，shots 字段遵循已注入的分镜拆分系统提示词模板契约，且只返回裸 JSON。生成前自检：镜头总数不变、每条 priority 已执行、每条 issue/suggestion 都有对应字段变化。\n\n输入载荷：\n${JSON.stringify(revisionInput, null, 2)}`, 'text', signal); const nextShots = parseShots(raw, data.storyboard.outline); if (!nextShots.length) throw new Error('按审核意见重拆返回为空，无法更新分镜'); if (nextShots.length !== data.storyboard.shots.length) throw new Error('分镜拆分 agent 未保持镜头数量不变，请重新执行'); if (!storyboardRevisionChanged(data.storyboard.shots, nextShots)) throw new Error('分镜拆分 agent 未执行审核意见：返回结果未改变任何镜头字段'); data.storyboard.shots = nextShots; remember(pipeline, data, 'storyboard-revised', {text: JSON.stringify(nextShots).slice(0, 500), basedOn: review.at, promptItemId: 'episode_prompt_segment_split', reviewFeedback: feedback}); setPending(pipeline, 'storyboardReview', ''); writeWorkspace(pipeline, data); render(); toast('已按审核意见逐条修改并重新拆分分镜'); } catch (error) { setPending(pipeline, 'storyboardReview', ''); render(); throw error; } }
  async function completeStoryboard(pipeline) { const data = updateInputData(pipeline); if (!data.storyboard.shots.length) throw new Error('请先拆分分镜'); await completeStage('video', pipeline.pipeline_id, {text: JSON.stringify({outline: data.storyboard.outline, shots: data.storyboard.shots}), message: '分镜已确认'}); switchStep('audio_compose'); }

    return {
      completeStoryboard,
      generateOutline,
      reviseStoryboard,
      splitShots,
      storyboardActsCard,
      storyboardModelSelector,
      storyboardOutlineCard,
      storyboardShotCard
    };
  };
})();
