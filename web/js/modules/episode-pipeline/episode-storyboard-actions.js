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

  mods.storyboardActions = function (ctx) {
    const { STORYBOARD_REVIEW_DIMENSIONS, STORYBOARD_REVIEW_KEYS } = ctx;
    const assetDocumentReady = (...a) => ctx.assetDocumentReady(...a);
    const callTextAgent = (...a) => ctx.callTextAgent(...a);
    const completeStage = (...a) => ctx.completeStage(...a);
    const exactKeys = (...a) => ctx.exactKeys(...a);
    const localData = (...a) => ctx.localData(...a);
    const normalizeStoryboardOutline = (...a) => ctx.normalizeStoryboardOutline(...a);
    const outlineIsReady = (...a) => ctx.outlineIsReady(...a);
    const parseJson = (...a) => ctx.parseJson(...a);
    const parseShots = (...a) => ctx.parseShots(...a);
    const pendingAssetImages = (...a) => ctx.pendingAssetImages(...a);
    const q = (...a) => ctx.q(...a);
    const remember = (...a) => ctx.remember(...a);
    const render = (...a) => ctx.render(...a);
    const reviewList = (...a) => ctx.reviewList(...a);
    const setPending = (...a) => ctx.setPending(...a);
    const startStageIfNeeded = (...a) => ctx.startStageIfNeeded(...a);
    const storyboardRevisionChanged = (...a) => ctx.storyboardRevisionChanged(...a);
    const storyboardSource = (...a) => ctx.storyboardSource(...a);
    const strictReviewScore = (...a) => ctx.strictReviewScore(...a);
    const stripReviewJsonFence = (...a) => ctx.stripReviewJsonFence(...a);
    const switchStep = (...a) => ctx.switchStep(...a);
    const toast = (...a) => ctx.toast(...a);
    const updateInputData = (...a) => ctx.updateInputData(...a);
    const writeWorkspace = (...a) => ctx.writeWorkspace(...a);

  function strictStoryboardTextArray(value, field, min, max) { if (!Array.isArray(value) || value.length < min || value.length > max || value.some(item => typeof item !== 'string' || !item.trim() || !/[\u4e00-\u9fff]/.test(item))) throw new Error(`分镜审核返回格式不正确：${field} 必须是 ${min}-${max} 条中文字符串数组`); return value.map(item => item.trim()); }
  function normalizeStoryboardReview(text) { const raw = String(text || '').trim(); const jsonText = stripReviewJsonFence(raw, '分镜审核'); if (!jsonText) throw new Error('分镜审核返回格式不正确：返回内容为空'); let parsed; try { parsed = JSON.parse(jsonText); } catch (_) { throw new Error('分镜审核返回格式不正确：返回内容不是合法 JSON'); } if (!exactKeys(parsed, STORYBOARD_REVIEW_KEYS)) throw new Error(`分镜审核返回格式不正确：顶层字段必须严格为 ${STORYBOARD_REVIEW_KEYS.join('、')}`); const score = strictReviewScore(parsed.score, 'score'); const status = parsed.status === 'passed' || parsed.status === 'failed' ? parsed.status : ''; if (!status || (score >= 80 ? status !== 'passed' : status !== 'failed')) throw new Error('分镜审核返回格式不正确：status 必须与 80 分阈值一致'); if (typeof parsed.summary !== 'string' || !parsed.summary.trim() || !/[\u4e00-\u9fff]/.test(parsed.summary)) throw new Error('分镜审核返回格式不正确：summary 必须是非空中文审片结论'); const issues = strictStoryboardTextArray(parsed.issues, 'issues', 2, 100); const suggestions = strictStoryboardTextArray(parsed.suggestions, 'suggestions', 2, 100); const priority = strictStoryboardTextArray(parsed.priority, 'priority', 2, 5); if (!Array.isArray(parsed.dimensions) || parsed.dimensions.length !== STORYBOARD_REVIEW_DIMENSIONS.length) throw new Error('分镜审核返回格式不正确：dimensions 必须正好包含 5 个维度'); const dimensions = parsed.dimensions.map((item, index) => { if (!item || !exactKeys(item, ['key', 'score', 'comment']) || item.key !== STORYBOARD_REVIEW_DIMENSIONS[index]) throw new Error(`分镜审核返回格式不正确：dimensions[${index}] 必须严格对应 ${STORYBOARD_REVIEW_DIMENSIONS[index]}`); const dimensionScore = strictReviewScore(item.score, `dimensions[${index}].score`); if (typeof item.comment !== 'string' || !item.comment.trim() || !/[\u4e00-\u9fff]/.test(item.comment)) throw new Error(`分镜审核返回格式不正确：dimensions[${index}].comment 必须是非空中文简评`); return {key: item.key, name: item.key, score: dimensionScore, comment: item.comment.trim()}; }); return {score, status, summary: parsed.summary.trim(), overallVerdict: parsed.summary.trim(), issues, problems: issues, suggestions, priority, dimensions, revisionPath: [], rewriteExample: '', surgeryTable: [], reviewer: '严格分镜审片官', raw, at: Date.now()}; }
  function storyboardReviewFeedback(review) { const issues = reviewList(review?.issues || review?.problems); return {issues, suggestions: reviewList(review?.suggestions), priority: reviewList(review?.priority), dimensions: Array.isArray(review?.dimensions) ? review.dimensions.map(item => ({key: String(item.key || item.name || '审核维度'), score: Number(item.score || 0), comment: String(item.comment || '')})) : [], summary: String(review?.summary || review?.overallVerdict || '').trim()}; }
  async function generateOutline(pipeline, signal) { const data = updateInputData(pipeline); const source = storyboardSource(pipeline, data); const targetDuration = String(q('[data-script-duration]')?.value || '').trim() || '按剧本实际时长判断'; if (!source.trim()) throw new Error('请先完成剧本生成'); if (!assetDocumentReady(pipeline, data)) throw new Error('请先生成资产设定文档'); const pendingImages = pendingAssetImages(pipeline, data); let stageStarted = false; try { pipeline = (await startStageIfNeeded('video', pipeline, {asset_document_ready: true, onAccepted: () => { stageStarted = true; }})).pipeline; if (pendingImages) toast(`提示：还有 ${pendingImages} 项资产图片未生成或未完成，不影响分镜大纲生成`); const raw = await callTextAgent(pipeline, 'video', 'episode_prompt_segment_planning', `请严格按照已注入的系统提示词模板中的 JSON 契约执行，只返回一个合法裸 JSON 对象，不要使用 Markdown 代码块、不要解释。顶层字段必须严格且只能是 coreConflict、protagonistMotivation、informationGain、fiveActs、sceneQuality、shots，不得增删字段；fiveActs 必须正好包含 5 条非空中文推进，coreConflict、protagonistMotivation、informationGain、sceneQuality 必须为非空中文文本；shots 数量必须为 1-24 个并匹配目标时长，避免切得过碎。每个 shot 必须严格且只能是 index、title、scriptContent、shotType、keyBeats 五个字段：index 必须是整数数字且从 0 开始连续递增（第 1 个镜头 index 为 0，第 2 个为 1，依此类推，严禁从 1 开始编号，严禁使用字符串数字）；title 与 scriptContent 必须为非空中文文本；shotType 只能是 A、B、C、D 之一；keyBeats 至少包含 2 条非空中文短节拍字符串。资产连续性和武侠题材的身位、出招、兵器、空间方位必须写入可拍内容与关键节拍。\n\n目标时长：${targetDuration}\n\n剧本：\n${source}\n\n资产设定文档：\n${JSON.stringify(data.assets)}`, 'text', signal); const outline = normalizeStoryboardOutline(raw); const next = localData(pipeline); next.storyboard.outline = JSON.stringify(outline, null, 2); writeWorkspace(pipeline, next); render(); toast('分镜规划导演 agent 已生成符合模板的大纲'); } catch (error) { if (stageStarted) { const msg = signal?.aborted || error?.name === 'AbortError' ? '已取消本次分镜大纲生成' : '分镜大纲生成失败'; try { await completeStage('video', pipeline.pipeline_id, {status: 'failed', message: msg}); } catch (_) {} } throw error; } }
  async function splitShots(pipeline, signal) { const data = updateInputData(pipeline); if (!outlineIsReady(data.storyboard.outline)) throw new Error('请先补齐并确认大纲字段'); const raw = await callTextAgent(pipeline, 'video', 'episode_prompt_segment_split', `请严格按照已注入的系统提示词模板中的分镜拆分契约，只返回一个合法 JSON 对象（顶层为包含 shots 数组的对象），不要 Markdown、不要解释。每个镜头对象包含 index（从 0 开始的连续整数）、title、durationSec（数字秒）、shotType（A/B/C/D）、cameraPosition、shotSize、movement、transitionIntent、keyBeats（中文短节拍数组）、scriptContent（非空中文具体动作与台词）。请根据以下步骤1大纲拆分具体镜头，保持主线因果与镜头顺序连贯，不要丢失 scriptContent 与 keyBeats。\n\n步骤1大纲：\n${data.storyboard.outline}`, 'text', signal); data.storyboard.shots = parseShots(raw, data.storyboard.outline); if (!data.storyboard.shots.length) throw new Error('分镜拆分返回为空，无法进入下一步'); writeWorkspace(pipeline, data); render(); toast(`分镜师 agent 已拆分 ${data.storyboard.shots.length} 个镜头`); }
  async function reviseStoryboard(pipeline, signal) { const data = updateInputData(pipeline); const review = data.storyboard.review; if (!review || !data.storyboard.shots.length) throw new Error('没有可修改的分镜或审核意见'); const feedback = storyboardReviewFeedback(review); if (feedback.issues.length < 2 || feedback.suggestions.length < 2 || feedback.priority.length < 2) throw new Error('审核意见不完整，无法提交重拆分'); const outline = parseJson(data.storyboard.outline) || data.storyboard.outline; const revisionInput = {outline, currentShots: data.storyboard.shots, reviewFeedback: feedback}; setPending(pipeline, 'storyboardReview', 'revision'); render(); try { const raw = await callTextAgent(pipeline, 'video', 'episode_prompt_segment_split', `你是负责执行审核修改的分镜师 agent。必须先读取 reviewFeedback，再严格按 priority 顺序执行，并逐条落实全部 issues 和 suggestions；每条意见至少要改动一个对应镜头字段，修改必须体现在 durationSec、cameraPosition、shotSize、movement、transitionIntent、keyBeats、scriptContent 之一。严禁原样复述 currentShots，严禁只解释不改稿。保持镜头数量、index 顺序、角色资产、场景资产和主线因果连续。输出完整步骤2 JSON，顶层为包含 shots 数组的对象，shots 字段遵循已注入的分镜拆分系统提示词模板契约，且只返回裸 JSON。生成前自检：镜头总数不变、每条 priority 已执行、每条 issue/suggestion 都有对应字段变化。\n\n输入载荷：\n${JSON.stringify(revisionInput, null, 2)}`, 'text', signal); const nextShots = parseShots(raw, data.storyboard.outline); if (!nextShots.length) throw new Error('按审核意见重拆返回为空，无法更新分镜'); if (nextShots.length !== data.storyboard.shots.length) throw new Error('分镜拆分 agent 未保持镜头数量不变，请重新执行'); if (!storyboardRevisionChanged(data.storyboard.shots, nextShots)) throw new Error('分镜拆分 agent 未执行审核意见：返回结果未改变任何镜头字段'); data.storyboard.shots = nextShots; remember(pipeline, data, 'storyboard-revised', {text: JSON.stringify(nextShots).slice(0, 500), basedOn: review.at, promptItemId: 'episode_prompt_segment_split', reviewFeedback: feedback}); setPending(pipeline, 'storyboardReview', ''); writeWorkspace(pipeline, data); render(); toast('已按审核意见逐条修改并重新拆分分镜'); } catch (error) { setPending(pipeline, 'storyboardReview', ''); render(); throw error; } }
  async function completeStoryboard(pipeline) { const data = updateInputData(pipeline); if (!data.storyboard.shots.length) throw new Error('请先拆分分镜'); await completeStage('video', pipeline.pipeline_id, {text: JSON.stringify({outline: data.storyboard.outline, shots: data.storyboard.shots}), message: '分镜已确认'}); switchStep('audio_compose'); }

    return {
      completeStoryboard,
      generateOutline,
      normalizeStoryboardReview,
      reviseStoryboard,
      splitShots,
      storyboardReviewFeedback,
      strictStoryboardTextArray
    };
  };
})();
