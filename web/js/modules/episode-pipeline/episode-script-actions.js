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

  mods.scriptActions = function (ctx) {
    const { CHAT_OUTPUT_TIMEOUT_BY_TOKEN, CHAT_OUTPUT_TOKEN_DEFAULT, CHAT_OUTPUT_TOKEN_TIERS, SCRIPT_ARCHITECT_AGENT_ID, SCRIPT_ARCHITECT_ROUTE, SCRIPT_MODES, SCRIPT_PACINGS, SCRIPT_REVIEW_DIMENSIONS, SCRIPT_REVIEW_KEYS, STORYBOARD_REVIEW_DIMENSIONS, STORYBOARD_REVIEW_KEYS, api } = ctx;
    const archiveScriptAsset = (...a) => ctx.archiveScriptAsset(...a);
    const auraAgentFor = (...a) => ctx.auraAgentFor(...a);
    const auraErrorType = (...a) => ctx.auraErrorType(...a);
    const auraOperation = (...a) => ctx.auraOperation(...a);
    const auraResultSummary = (...a) => ctx.auraResultSummary(...a);
    const auraTrace = (...a) => ctx.auraTrace(...a);
    const backendScriptText = (...a) => ctx.backendScriptText(...a);
    const chatAbortError = (...a) => ctx.chatAbortError(...a);
    const checksum = (...a) => ctx.checksum(...a);
    const completeStage = (...a) => ctx.completeStage(...a);
    const contextParams = (...a) => ctx.contextParams(...a);
    const exactKeys = (...a) => ctx.exactKeys(...a);
    const findBackboneStage = (...a) => ctx.findBackboneStage(...a);
    const localData = (...a) => ctx.localData(...a);
    const outlineFields = (...a) => ctx.outlineFields(...a);
    const parseVideoScripts = (...a) => ctx.parseVideoScripts(...a);
    const pendingFor = (...a) => ctx.pendingFor(...a);
    const persistGeneratedScript = (...a) => ctx.persistGeneratedScript(...a);
    const promptDocument = (...a) => ctx.promptDocument(...a);
    const promptMessage = (...a) => ctx.promptMessage(...a);
    const q = (...a) => ctx.q(...a);
    const remember = (...a) => ctx.remember(...a);
    const render = (...a) => ctx.render(...a);
    const runEpisodeAssetGenerate = (...a) => ctx.runEpisodeAssetGenerate(...a);
    const saveScriptVersionEntry = (...a) => ctx.saveScriptVersionEntry(...a);
    const scriptGenerationContext = (...a) => ctx.scriptGenerationContext(...a);
    const scriptGenerationSettingsText = (...a) => ctx.scriptGenerationSettingsText(...a);
    const scriptMode = (...a) => ctx.scriptMode(...a);
    const selectedProviderModel = (...a) => ctx.selectedProviderModel(...a);
    const setPending = (...a) => ctx.setPending(...a);
    const stageFor = (...a) => ctx.stageFor(...a);
    const stageHasContentModel = (...a) => ctx.stageHasContentModel(...a);
    const stageResultText = (...a) => ctx.stageResultText(...a);
    const startStageIfNeeded = (...a) => ctx.startStageIfNeeded(...a);
    const state = ctx.state;
    const toast = (...a) => ctx.toast(...a);
    const writeWorkspace = (...a) => ctx.writeWorkspace(...a);

  function updateInputData(pipeline) { const data = localData(pipeline); const draft = q('[data-script-draft]'); if (draft) data.scriptDraft = draft.value; const output = q('[data-script-output]'); if (output) data.scriptOutput = output.value; const mode = q('[data-script-mode]'); if (mode && SCRIPT_MODES.some(item => item.key === mode.value)) data.scriptMode = mode.value; const genre = q('[data-script-genre]'); if (genre) data.scriptGenre = genre.value; const style = q('[data-script-style]'); if (style) data.scriptStyle = style.value; const duration = q('[data-script-duration]'); if (duration) data.scriptDuration = duration.value; const pacing = q('[data-script-pacing]'); if (pacing) data.scriptPacing = SCRIPT_PACINGS[Number(pacing.value)] || data.scriptPacing; const outline = q('[data-outline]'); if (outline) data.storyboard.outline = outline.value; const outlineFieldsPresent = document.querySelector('[data-outline-field]') || document.querySelector('[data-outline-act]'); if (!outline && outlineFieldsPresent) { const current = outlineFields(data.storyboard.outline); document.querySelectorAll('[data-outline-field]').forEach(input => { if (Object.prototype.hasOwnProperty.call(current, input.dataset.outlineField)) current[input.dataset.outlineField] = input.value; }); document.querySelectorAll('[data-outline-act]').forEach(input => { const index = Number(input.dataset.outlineAct); if (Number.isInteger(index) && index >= 0 && index < current.fiveActs.length) current.fiveActs[index] = input.value; }); data.storyboard.outline = JSON.stringify(current, null, 2); } document.querySelectorAll('[data-shot-field]').forEach(input => { const shot = data.storyboard.shots.find(item => item.id === input.dataset.shotId); if (shot) shot[input.dataset.shotField] = input.value; }); document.querySelectorAll('[data-video-field]').forEach(input => { const item = data.videoScripts.find(value => value.id === input.dataset.videoId); if (item) item[input.dataset.videoField] = input.value; }); writeWorkspace(pipeline, data); return data; }
  function requestPayload(pipeline, stageKey, itemId, message, kindOverride, generationContext = null, systemPromptOverride = '') { const selection = selectedProviderModel(pipeline, stageKey, kindOverride); if (!selection.provider_id || !selection.model) throw new Error('请先在当前阶段选择已配置模型'); const documentPrompt = promptDocument(pipeline, itemId); const context = contextParams(pipeline, stageFor(pipeline, stageKey)); const isScriptAgent = stageKey === 'script'; const payload = {conversation_id: '', message: promptMessage(documentPrompt, message), system_prompt: systemPromptOverride || `${documentPrompt.positive}\n\n${documentPrompt.negative ? `负面约束：${documentPrompt.negative}` : ''}`, mode: 'agent', model: selection.model, ms_model: selection.provider_id === 'modelscope' ? selection.model : '', provider_id: selection.provider_id, provider: selection.provider_id, image_model: '', image_provider: '', prompt_library_id: context.episode_prompt_library_id, prompt_item_id: itemId, max_output_tokens: chatOutputTokens(), production_context: context, agent_id: isScriptAgent ? SCRIPT_ARCHITECT_AGENT_ID : '', agent_route: isScriptAgent ? SCRIPT_ARCHITECT_ROUTE : ''}; if (generationContext && typeof generationContext === 'object') payload.generation_context = generationContext; return payload; }
  function chatOutputTokens() { const value = Number(state.chatGeneration?.max_output_tokens); return CHAT_OUTPUT_TOKEN_TIERS.includes(value) ? value : CHAT_OUTPUT_TOKEN_DEFAULT; }
  async function refreshChatGenerationSettings() {
    try {
      const snapshot = await api('/api/settings/chat-generation');
      const value = Number(snapshot?.max_output_tokens);
      if (CHAT_OUTPUT_TOKEN_TIERS.includes(value)) {
        state.chatGeneration = {max_output_tokens: value, timeout_seconds: Number(snapshot?.timeout_seconds) || CHAT_OUTPUT_TIMEOUT_BY_TOKEN[value] || 180, revision: Number.isInteger(snapshot?.revision) ? snapshot.revision : state.chatGeneration.revision, loaded: true};
      }
    } catch (_) { /* 设置读取失败只读回落默认 8192，不阻塞剧集生成，也不写盘。 */ }
    return chatOutputTokens();
  }
  function responseText(response) { const candidates = [response?.reply, response?.response, response?.message?.content, response?.message?.text, response?.content]; for (const candidate of candidates) { if (candidate === null || candidate === undefined) continue; const text = typeof candidate === 'object' ? JSON.stringify(candidate) : String(candidate).trim(); if (text) return text; } throw new Error('模型返回空结果'); }
  function responseFinishReason(response) { const reason = response?.finish_reason ?? response?.agent_finish_reason ?? ''; return typeof reason === 'string' ? reason.trim().toLowerCase() : ''; }
  function ensureNotTruncated(response) { if (responseFinishReason(response) === 'length') throw new Error(`模型输出被长度截断（finish_reason=length，当前输出预算 ${chatOutputTokens()} tokens），请到设置页「剧集生成输出预算」提高档位或缩短输入后重试`); }
  async function streamTextRequest(url, payload, options = {}) {
    const { signal, onDelta, onThinking } = options;
    const fetchImpl = typeof fetch === 'function' ? fetch : null;
    if (!fetchImpl) {
      // 旧运行宿主（无 fetch，如既有前端测试沙箱）保留 Workspace.api 的 JSON 路径。
      return await api(url, {method: 'POST', headers: {'Content-Type': 'application/json'}, body: JSON.stringify(payload), signal});
    }
    const streamPayload = {...payload, stream: true};
    const response = await fetchImpl(url, {method: 'POST', credentials: 'same-origin', headers: {'Content-Type': 'application/json', 'Accept': 'text/event-stream, application/json'}, body: JSON.stringify(streamPayload), signal});
    const contentType = String(response.headers?.get?.('content-type') || '').toLowerCase();
    if (!response.ok) {
      let data = {};
      try { data = await response.json(); } catch (_) { data = {}; }
      const detail = data && typeof data.detail === 'object' && data.detail ? data.detail : {};
      const message = detail.message || (typeof data?.detail === 'string' ? data.detail : '') || `请求失败（HTTP ${response.status}）`;
      const error = new Error(message);
      error.status = response.status;
      error.statusCode = response.status;
      error.code = String(detail.code || '');
      error.detail = detail;
      throw error;
    }
    if (!contentType.includes('text/event-stream') || !response.body?.getReader) {
      const data = await response.json(); if (signal?.aborted) throw chatAbortError(); return data;
    }
    const reader = response.body.getReader();
    const decoder = new TextDecoder('utf-8');
    let buffer = '';
    let full = '';
    let doneEvent = null;
    let finished = false;
    const consume = (chunk) => {
      buffer += chunk;
      let boundary = buffer.indexOf('\n\n');
      while (boundary !== -1) {
        const rawEvent = buffer.slice(0, boundary);
        buffer = buffer.slice(boundary + 2);
        boundary = buffer.indexOf('\n\n');
        for (const line of rawEvent.split(/\r?\n/)) {
          if (!line.startsWith('data:')) continue;
          const data = line.slice(5).trim();
          if (!data || data === '[DONE]') continue;
          let event;
          try { event = JSON.parse(data); } catch (_) { continue; }
          if (event?.type === 'delta') {
            const text = typeof event.text === 'string' ? event.text : '';
            if (text) { full += text; if (typeof onDelta === 'function') onDelta(text, full); }
          } else if (event?.type === 'thinking') {
            if (typeof onThinking === 'function') onThinking();
          } else if (event?.type === 'done') {
            doneEvent = event;
          } else if (event?.type === 'error') {
            const detail = event.detail && typeof event.detail === 'object' ? event.detail : {};
            const error = new Error(detail.message || '模型流式生成失败');
            error.code = String(detail.code || 'CHAT_PROVIDER_FAILED');
            error.detail = detail;
            throw error;
          }
        }
      }
    };
    try {
      while (true) {
        const {value, done} = await reader.read(); if (signal?.aborted) throw chatAbortError();
        if (done) break;
        consume(decoder.decode(value, {stream: true}));
        if (doneEvent) break;
      }
      consume(decoder.decode());
      if (!doneEvent) throw new Error('模型流式响应意外中断，请重试');
      if (!doneEvent.reply && full) doneEvent.reply = full;
      finished = true;
      return doneEvent;
    } finally {
      try { await reader.cancel(); } catch (_) {}
      if (finished) { try { reader.releaseLock?.(); } catch (_) {} }
    }
  }
  async function callTextAgent(pipeline, stageKey, itemId, message, kindOverride = 'text', signal) {
    if (signal?.aborted) throw chatAbortError(); await refreshChatGenerationSettings();
    if (signal?.aborted) throw chatAbortError(); const payload = requestPayload(pipeline, stageKey, itemId, message, kindOverride);
    const operation = auraOperation(stageKey, itemId);
    auraTrace(stageKey, 'INPUT', `已接收：${operation}`, {itemId, provider: payload.provider, model: payload.model}, operation, 'running', pipeline);
    auraTrace(stageKey, 'THINK', `已路由至 ${auraAgentFor(stageKey)}，等待模型返回`, {route: '/api/chat/agent', prompt_item_id: itemId}, operation, 'running', pipeline);
    let sawThinking = false;
    let lastReported = 0;
    const onThinking = () => { if (sawThinking) return; sawThinking = true; auraTrace(stageKey, 'THINK', `模型思考中（${payload.model}），等待正文…`, {route: '/api/chat/agent', prompt_item_id: itemId}, operation, 'running', pipeline); };
    const onDelta = (_chunk, full) => { if (lastReported && full.length - lastReported < 80) return; lastReported = full.length; auraTrace(stageKey, 'SYNTH', `模型生成中…已接收 ${String(full || '').length} 字`, {route: '/api/chat/agent', prompt_item_id: itemId}, operation, 'running', pipeline); };
    try {
      const response = await streamTextRequest('/api/chat/agent', payload, {signal, onDelta, onThinking});
      if (signal?.aborted) throw chatAbortError(); ensureNotTruncated(response);
      const text = responseText(response);
      auraTrace(stageKey, 'SYNTH', auraResultSummary(text), {content_chars: text.length, content_checksum: checksum(text)}, operation, 'succeeded', pipeline);
      return text;
    } catch (error) {
      auraTrace(stageKey, 'EXEC', `执行失败（${auraErrorType(error)}）`, {route: '/api/chat/agent', error_type: auraErrorType(error)}, operation, 'failed', pipeline);
      throw error;
    }
  }
  async function callTextModel(pipeline, stageKey, itemId, message, generationContext, signal, systemPromptOverride = '') {
    if (signal?.aborted) throw chatAbortError(); await refreshChatGenerationSettings();
    if (signal?.aborted) throw chatAbortError(); const payload = requestPayload(pipeline, stageKey, itemId, message, 'text', generationContext, systemPromptOverride);
    payload.mode = 'chat';
    const operation = auraOperation(stageKey, itemId);
    auraTrace(stageKey, 'INPUT', `已接收：${operation}`, {generation_context: payload.generation_context || null, itemId, provider: payload.provider, model: payload.model}, operation, 'running', pipeline);
    auraTrace(stageKey, 'THINK', `已路由至 ${auraAgentFor(stageKey)}，等待模型返回`, {route: '/api/chat', agent_id: payload.agent_id || '', agent_route: payload.agent_route || '', prompt_item_id: itemId, mode: payload.mode}, operation, 'running', pipeline);
    let sawThinking = false;
    let lastReported = 0;
    const onThinking = () => { if (sawThinking) return; sawThinking = true; auraTrace(stageKey, 'THINK', `模型思考中（${payload.model}），等待正文…`, {route: '/api/chat', prompt_item_id: itemId}, operation, 'running', pipeline); };
    const onDelta = (_chunk, full) => { if (lastReported && full.length - lastReported < 80) return; lastReported = full.length; auraTrace(stageKey, 'SYNTH', `模型生成中…已接收 ${String(full || '').length} 字`, {route: '/api/chat', prompt_item_id: itemId}, operation, 'running', pipeline); };
    try {
      const response = await streamTextRequest('/api/chat', payload, {signal, onDelta, onThinking});
      if (signal?.aborted) throw chatAbortError(); ensureNotTruncated(response);
      const text = responseText(response);
      auraTrace(stageKey, 'SYNTH', auraResultSummary(text), {content_chars: text.length, content_checksum: checksum(text)}, operation, 'succeeded', pipeline);
      return text;
    } catch (error) {
      auraTrace(stageKey, 'EXEC', `执行失败（${auraErrorType(error)}）`, {route: '/api/chat', error_type: auraErrorType(error)}, operation, 'failed', pipeline);
      throw error;
    }
  }
  function reviewList(value) { const values = Array.isArray(value) ? value : String(value || '').split(/\n|\r|；|;/).map(item => item.replace(/^\s*[-*•●]\s*/, '').trim()).filter(Boolean); return values.map(item => typeof item === 'object' ? String(item.text || item.content || item.message || item.note || JSON.stringify(item)) : String(item)).filter(Boolean); }
  function strictReviewTextArray(value, field) { if (!Array.isArray(value) || !value.length || value.some(item => typeof item !== 'string' || !item.trim())) throw new Error(`剧本审核返回格式不正确：${field} 必须是非空字符串数组`); return value.map(item => item.trim()); }
  function strictReviewScore(value, field) { if (typeof value !== 'number' || !Number.isInteger(value) || value < 0 || value > 100) throw new Error(`剧本审核返回格式不正确：${field} 必须是 0-100 的整数`); return value; }
  function strictStoryboardTextArray(value, field, min, max) { if (!Array.isArray(value) || value.length < min || value.length > max || value.some(item => typeof item !== 'string' || !item.trim() || !/[\u4e00-\u9fff]/.test(item))) throw new Error(`分镜审核返回格式不正确：${field} 必须是 ${min}-${max} 条中文字符串数组`); return value.map(item => item.trim()); }
  function stripReviewJsonFence(text, label) { const raw = String(text || '').trim(); if (!raw) return ''; if (!raw.includes('```')) return raw; const match = raw.match(/^```(?:json)?[ \t]*\r?\n?([\s\S]*?)```$/i); if (!match || match[1].includes('```')) throw new Error(`${label}返回格式不正确：只能返回裸 JSON 或单个 Markdown JSON 代码块`); return match[1].trim(); }
  function normalizeScriptReview(text) {
    const raw = String(text || '').trim();
    const jsonText = stripReviewJsonFence(raw, '剧本审核');
    if (!jsonText) throw new Error('剧本审核返回格式不正确：返回内容为空');
    let parsed;
    try { parsed = JSON.parse(jsonText); } catch (_) { throw new Error('剧本审核返回格式不正确：返回内容不是合法 JSON'); }
    if (!parsed || Array.isArray(parsed) || typeof parsed !== 'object') throw new Error('剧本审核返回格式不正确：顶层必须是 JSON 对象');
    const expectedKeys = SCRIPT_REVIEW_KEYS.slice().sort().join('|');
    if (Object.keys(parsed).sort().join('|') !== expectedKeys) throw new Error(`剧本审核返回格式不正确：顶层字段必须严格为 ${SCRIPT_REVIEW_KEYS.join('、')}`);
    const score = strictReviewScore(parsed.score, 'score');
    const status = typeof parsed.status === 'string' ? parsed.status.trim().toLowerCase() : '';
    if (status !== 'passed' && status !== 'failed') throw new Error(`剧本审核返回格式不正确：status 只能是 passed 或 failed（实际收到：${JSON.stringify(parsed.status)}）`);
    const verdictPrefix = status === 'passed' ? '审核通过' : '审核未通过';
    if (typeof parsed.overallVerdict !== 'string' || !parsed.overallVerdict.trim().startsWith(verdictPrefix)) throw new Error(`剧本审核返回格式不正确：status 为 ${status} 时，overallVerdict 必须以“${verdictPrefix}”开头`);
    const problems = strictReviewTextArray(parsed.problems, 'problems');
    const suggestions = strictReviewTextArray(parsed.suggestions, 'suggestions');
    const priority = strictReviewTextArray(parsed.priority, 'priority');
    const revisionPath = strictReviewTextArray(parsed.revisionPath, 'revisionPath');
    if (typeof parsed.rewriteExample !== 'string' || !parsed.rewriteExample.trim()) throw new Error('剧本审核返回格式不正确：rewriteExample 必须是非空字符串');
    if (!Array.isArray(parsed.surgeryTable) || parsed.surgeryTable.length < 1 || parsed.surgeryTable.length > 3 || parsed.surgeryTable.some(item => !item || typeof item !== 'object' || Object.keys(item).sort().join('|') !== 'diagnosis|original|rewrite' || ['original', 'diagnosis', 'rewrite'].some(key => typeof item[key] !== 'string' || !item[key].trim()))) throw new Error('剧本审核返回格式不正确：surgeryTable 必须包含 1-3 条且每条严格包含 original、diagnosis、rewrite');
    if (!Array.isArray(parsed.dimensions) || parsed.dimensions.length !== SCRIPT_REVIEW_DIMENSIONS.length) throw new Error('剧本审核返回格式不正确：dimensions 必须正好包含 7 个维度');
    parsed.dimensions.forEach((item, index) => { if (!item || typeof item !== 'object' || Object.keys(item).sort().join('|') !== 'comment|name|score' || item.name !== SCRIPT_REVIEW_DIMENSIONS[index]) throw new Error(`剧本审核返回格式不正确：dimensions[${index}] 必须严格包含 name、score、comment，且 name 为 ${SCRIPT_REVIEW_DIMENSIONS[index]}`); strictReviewScore(item.score, `dimensions[${index}].score`); if (typeof item.comment !== 'string' || !item.comment.trim()) throw new Error(`剧本审核返回格式不正确：dimensions[${index}].comment 不能为空`); });
    return {score, status, overallVerdict: parsed.overallVerdict.trim(), problems, suggestions, priority, rewriteExample: parsed.rewriteExample.trim(), revisionPath, surgeryTable: parsed.surgeryTable.map(item => ({original: item.original.trim(), diagnosis: item.diagnosis.trim(), rewrite: item.rewrite.trim()})), dimensions: parsed.dimensions.map(item => ({name: item.name, score: item.score, comment: item.comment.trim()})), reviewer: '审核管 agent', raw, at: Date.now()};
  }
  function normalizeStoryboardReview(text) { const raw = String(text || '').trim(); const jsonText = stripReviewJsonFence(raw, '分镜审核'); if (!jsonText) throw new Error('分镜审核返回格式不正确：返回内容为空'); let parsed; try { parsed = JSON.parse(jsonText); } catch (_) { throw new Error('分镜审核返回格式不正确：返回内容不是合法 JSON'); } if (!exactKeys(parsed, STORYBOARD_REVIEW_KEYS)) throw new Error(`分镜审核返回格式不正确：顶层字段必须严格为 ${STORYBOARD_REVIEW_KEYS.join('、')}`); const score = strictReviewScore(parsed.score, 'score'); const status = parsed.status === 'passed' || parsed.status === 'failed' ? parsed.status : ''; if (!status || (score >= 80 ? status !== 'passed' : status !== 'failed')) throw new Error('分镜审核返回格式不正确：status 必须与 80 分阈值一致'); if (typeof parsed.summary !== 'string' || !parsed.summary.trim() || !/[\u4e00-\u9fff]/.test(parsed.summary)) throw new Error('分镜审核返回格式不正确：summary 必须是非空中文审片结论'); const issues = strictStoryboardTextArray(parsed.issues, 'issues', 2, 100); const suggestions = strictStoryboardTextArray(parsed.suggestions, 'suggestions', 2, 100); const priority = strictStoryboardTextArray(parsed.priority, 'priority', 2, 5); if (!Array.isArray(parsed.dimensions) || parsed.dimensions.length !== STORYBOARD_REVIEW_DIMENSIONS.length) throw new Error('分镜审核返回格式不正确：dimensions 必须正好包含 5 个维度'); const dimensions = parsed.dimensions.map((item, index) => { if (!item || !exactKeys(item, ['key', 'score', 'comment']) || item.key !== STORYBOARD_REVIEW_DIMENSIONS[index]) throw new Error(`分镜审核返回格式不正确：dimensions[${index}] 必须严格对应 ${STORYBOARD_REVIEW_DIMENSIONS[index]}`); const dimensionScore = strictReviewScore(item.score, `dimensions[${index}].score`); if (typeof item.comment !== 'string' || !item.comment.trim() || !/[\u4e00-\u9fff]/.test(item.comment)) throw new Error(`分镜审核返回格式不正确：dimensions[${index}].comment 必须是非空中文简评`); return {key: item.key, name: item.key, score: dimensionScore, comment: item.comment.trim()}; }); return {score, status, summary: parsed.summary.trim(), overallVerdict: parsed.summary.trim(), issues, problems: issues, suggestions, priority, dimensions, revisionPath: [], rewriteExample: '', surgeryTable: [], reviewer: '严格分镜审片官', raw, at: Date.now()}; }
  function storyboardReviewFeedback(review) { const issues = reviewList(review?.issues || review?.problems); return {issues, suggestions: reviewList(review?.suggestions), priority: reviewList(review?.priority), dimensions: Array.isArray(review?.dimensions) ? review.dimensions.map(item => ({key: String(item.key || item.name || '审核维度'), score: Number(item.score || 0), comment: String(item.comment || '')})) : [], summary: String(review?.summary || review?.overallVerdict || '').trim()}; }
  function reviewRevisionText(review) { return JSON.stringify({overallVerdict: review?.overallVerdict || '', problems: review?.problems || [], suggestions: review?.suggestions || [], priority: review?.priority || [], revisionPath: review?.revisionPath || [], surgeryTable: review?.surgeryTable || [], dimensions: review?.dimensions || []}, null, 2); }
  function scriptReviewMode(data, review = null) { const latestVersion = Array.isArray(data?.history) ? data.history.find(item => ['script-generated', 'script-revised'].includes(item.type) && item.scriptMode) : null; const key = String(review?.scriptMode || latestVersion?.scriptMode || data?.scriptMode || 'planning'); return SCRIPT_MODES.find(item => item.key === key) || SCRIPT_MODES[0]; }
  function scriptReviewRules(mode) { return mode.key === 'planning'
    ? '这是“剧本规划稿”审核，不是成片剧本审核。不得因为缺少“场次标题+景别/动作+角色台词”的成片格式扣分；这些要求只适用于完整剧本正文。必须检查方向确认、故事核心、角色档案、关系矩阵、三幕结构、场次拆解、视觉符号与资产线索、写作防错八个规划章节及其字段完整性、因果链和可拍性。场次拆解应检查场景/时间、戏剧目标、可见冲突、情绪转折、进出场方式、连续性线索和视觉信息，但不强制虚构成片对白。FormatCompliance 只评价规划稿结构与字段是否符合当前规划提示词。'
    : mode.key === 'writing'
      ? '这是“完整剧本正文”审核。必须检查是否具备可直接拍摄的场次标题、时间/地点、景别或镜头动作、角色行为与角色台词，并结合单集时长、竖屏节奏和视觉连续性判断格式是否可执行。'
      : '这是“剧本优化重生”审核。按完整可拍剧本正文检查格式，同时检查是否保留原故事结构、角色动机和关键视觉信息，是否具体降 AI 味并增强动作、对白和节奏。'; }
  function scriptReviewFormatRules() { return '硬性输出格式（优先级高于提示词文档中的任何格式示例，必须严格遵守）：只返回一个合法 JSON 对象，禁止 Markdown 代码块、禁止任何额外字段或解释；顶层字段必须严格且仅为 score、status、overallVerdict、problems、suggestions、priority、rewriteExample、revisionPath、surgeryTable、dimensions，不得增删字段。score 必须是 0-100 的整数；status 只能是字符串 "passed" 或 "failed"，score >= 80 时必须为 "passed"，score < 80 时必须为 "failed"；overallVerdict 必须是非空字符串，status 为 "passed" 时必须以“审核通过”开头，status 为 "failed" 时必须以“审核未通过”开头；problems、suggestions、priority、revisionPath 必须是非空字符串数组；rewriteExample 必须是非空字符串；surgeryTable 必须包含 1-3 条对象，每条严格且仅为 {"original":"","diagnosis":"","rewrite":""} 且三个字段均为非空字符串；dimensions 必须正好 7 条并按 StoryProgress、CharacterEmotion、DialogueQuality、PaceControl、Readability、AntiAI、FormatCompliance 顺序排列，每条严格且仅为 {"name":"","score":0,"comment":""}，name 必须与顺序一致，score 为 0-100 整数，comment 为非空字符串。'; }
  function scriptReviewSystemPrompt(pipeline, mode) { const documentPrompt = promptDocument(pipeline, 'episode_script_review'); return `${documentPrompt.positive}\n\n当前模式规则优先级高于通用成片审核规则：${scriptReviewRules(mode)}\n\n${scriptReviewFormatRules()}\n\n${documentPrompt.negative ? `负面约束：${documentPrompt.negative}` : ''}`; }
  function scriptRevisionSystemPrompt(pipeline, mode) { const documentPrompt = promptDocument(pipeline, mode.prompt); const rules = mode.key === 'planning'
    ? '这是规划稿重写。保持并补齐规划稿的八个章节及其字段，不要把它改成只含场次标题、景别、动作和对白的成片剧本；不得为了修复格式意见而丢失方向确认、关系矩阵、资产线索或写作防错。'
    : '这是成片剧本重写。按审核意见输出可直接拍摄的完整 Markdown 剧本，保留原故事核心与角色关系，补齐场次标题、时间地点、景别/镜头动作、角色行为和台词，确保符合单集时长与竖屏节奏。';
    return `${documentPrompt.positive}\n\n当前模式规则优先级高于通用剧本格式规则：${rules}\n\n${documentPrompt.negative ? `负面约束：${documentPrompt.negative}` : ''}`; }
  function scriptReviewInstruction(mode, text) {
    const rules = scriptReviewRules(mode);
    return `你是 Gods' Workbench 的剧本审核 agent。当前输出模式：${mode.label}（${mode.key}）。${rules}${scriptReviewFormatRules()}已注入的剧本审核系统提示词中的审核标准与风格要求一并遵守，但格式冲突时一律以本消息的硬性输出格式为准。审核意见必须针对当前模式，不得把另一种模式的格式要求当作扣分依据。\n\n待审核内容：\n${text}`;
  }
  function scriptRevisionInstruction(mode, text, review, generationContext) {
    const settings = scriptGenerationSettingsText(generationContext);
    const rules = mode.key === 'planning'
      ? '这是规划稿重写。保持并补齐规划稿的八个章节及其字段，不要把它改成只含场次标题、景别、动作和对白的成片剧本；不得为了修复格式意见而丢失方向确认、关系矩阵、资产线索或写作防错。'
      : '这是成片剧本重写。按审核意见输出可直接拍摄的完整 Markdown 剧本，保留原故事核心与角色关系，补齐场次标题、时间地点、景别/镜头动作、角色行为和台词，确保符合单集时长与竖屏节奏。';
    return `${settings}\n\n你是剧本修改 agent。当前输出模式：${mode.label}（${mode.key}）。${rules}只输出修改后的 Markdown 正文，不要解释生成过程。\n\n原稿：\n${text}\n\n审核意见：\n${reviewRevisionText(review)}`;
  }
  async function generateScript(pipeline, signal) {
    if (pendingFor(pipeline, 'scriptGeneration')) return;
    const data = updateInputData(pipeline);
    const source = String(data.scriptDraft || pipeline.seed || '');
    if (!source.trim()) throw new Error('请先输入剧情或创作种子');
    const mode = SCRIPT_MODES.find(item => item.key === data.scriptMode) || SCRIPT_MODES[0];
    const generationContext = scriptGenerationContext(data, mode);
    const settings = scriptGenerationSettingsText(generationContext);
    const message = mode.key === 'planning' ? `${settings}\n\n请按当前提示词文档，把以下剧情描述生成可供后续写作的剧本规划稿，只输出规划稿正文，不要解释生成过程。\n\n${source}` : mode.key === 'writing' ? `${settings}\n\n请按当前提示词文档，把以下输入写成可直接送审的完整中文剧本正文，只输出 Markdown 剧本，不要解释生成过程。\n\n${source}` : `${settings}\n\n请按当前提示词文档，对以下剧本做保结构、降 AI 味、增强可拍性的优化重生，只输出优化后的 Markdown 剧本正文，不要解释生成过程。\n\n${source}`;
    requestPayload(pipeline, 'script', mode.prompt, message, 'text', generationContext);
    const pendingPipeline = pipeline;
    setPending(pendingPipeline, 'scriptGeneration', true);
    render();
    let started = false;
    try {
      const useBackboneS2 = stageHasContentModel(findBackboneStage(pipeline, 'S2')); if (!useBackboneS2) { pipeline = (await startStageIfNeeded('script', pipeline, {onAccepted: () => { started = true; }})).pipeline; }
      setPending(pipeline, 'scriptGeneration', true);
      render();
      const text = await callTextModel(pipeline, 'script', mode.prompt, message, generationContext, signal);
      const next = localData(pipeline);
      next.scriptMode = mode.key;
      next.scriptOutput = text;
      remember(pipeline, next, 'script-generated', {text: text.slice(0, 500), scriptMode: mode.key, promptItemId: mode.prompt});
      archiveScriptAsset(pipeline, text);
      const scriptSaved = await persistGeneratedScript(pipeline, text, useBackboneS2, 'generate', signal);
      if (scriptSaved?.pipeline) pipeline = scriptSaved.pipeline;
    } catch (error) {
      if (started) { const canceled = signal?.aborted || error?.name === 'AbortError'; try { await completeStage('script', pipeline.pipeline_id, {status: 'failed', message: canceled ? '已取消本次剧本生成' : '剧本生成失败，请重试'}); }
        catch (_) { /* Preserve the original error and any locally saved output. */ }
      }
      throw error;
    } finally {
      setPending(pendingPipeline, 'scriptGeneration', '');
      setPending(pipeline, 'scriptGeneration', '');
      render();
    }
  }
  async function saveScriptVersion(pipeline) { return saveScriptVersionEntry(pipeline); }
  async function sendReview(pipeline, kind = 'script', signal) { const data = updateInputData(pipeline); const text = kind === 'script' ? (data.scriptOutput || stageResultText(stageFor(pipeline, 'script')) || data.scriptDraft) : JSON.stringify(data.storyboard.shots); if (!text.trim()) throw new Error('没有可审核的内容'); const itemId = kind === 'script' ? 'episode_script_review' : 'episode_prompt_segment_review'; const reviewer = kind === 'script' ? '审核管 agent' : '分镜审核官 agent'; const pendingKey = kind === 'script' ? 'scriptReview' : 'storyboardReview'; const mode = kind === 'script' ? scriptReviewMode(data) : null; const generationContext = mode ? scriptGenerationContext(data, mode) : null; setPending(pipeline, pendingKey, 'review'); render(); try { const instruction = kind === 'script' ? scriptReviewInstruction(mode, text) : `你是 Gods' Workbench 的严格分镜审片官。请严格按已注入的分镜审核系统提示词模板与下述格式契约审核以下步骤2分镜，只返回一个合法 JSON 对象，不要 Markdown、不要解释、不要额外字段。顶层字段必须严格为 score、status、summary、issues、suggestions、priority、dimensions；score 为 0-100 整数，80 及以上 status 必须为 passed，否则必须为 failed；issues 至少 2 条，suggestions 至少 2 条，priority 必须按执行顺序返回 2-5 条；dimensions 必须按 NarrativeClarity、ShotContinuity、VisualExecutability、RhythmControl、AssetConsistency 顺序各返回 key、score、comment。每条意见必须具体到镜头和可改字段，并能直接用于按审核意见重拆分。\n\n${text}`; const raw = kind === 'script' ? await callTextModel(pipeline, 'script', itemId, instruction, generationContext, signal, scriptReviewSystemPrompt(pipeline, mode)) : await callTextAgent(pipeline, 'video', itemId, instruction, 'text', signal); const review = kind === 'script' ? {...normalizeScriptReview(raw), scriptMode: mode.key, generationContext} : normalizeStoryboardReview(raw); if (kind === 'script') remember(pipeline, data, 'script-review', review); else { data.storyboard.review = review; remember(pipeline, data, 'storyboard-review', review); } setPending(pipeline, pendingKey, ''); render(); toast(`${reviewer} 已返回评分与意见`); } catch (error) { setPending(pipeline, pendingKey, ''); render(); throw error; } }
  async function reviseScript(pipeline, signal) { const data = updateInputData(pipeline); const review = data.history.find(item => item.type === 'script-review'); const text = backendScriptText(pipeline) || data.scriptOutput || stageResultText(stageFor(pipeline, 'script')); if (!review || !text) throw new Error('没有可修改的剧本或审核意见'); const mode = scriptReviewMode(data, review); const generationContext = review.generationContext || scriptGenerationContext(data, mode); const promptItemId = mode.prompt; const pendingPipeline = pipeline; const useBackboneS2 = stageHasContentModel(findBackboneStage(pipeline, 'S2')); let started = false; setPending(pipeline, 'scriptReview', 'revision'); render(); try { if (!useBackboneS2) { pipeline = (await startStageIfNeeded('script', pipeline, {onAccepted: () => { started = true; }})).pipeline; } setPending(pipeline, 'scriptReview', 'revision'); render(); const raw = await callTextModel(pipeline, 'script', promptItemId, scriptRevisionInstruction(mode, text, review, generationContext), generationContext, signal, scriptRevisionSystemPrompt(pipeline, mode)); data.scriptMode = mode.key; data.scriptOutput = raw; remember(pipeline, data, 'script-revised', {text: raw.slice(0, 500), basedOn: review.at, scriptMode: mode.key, promptItemId}); archiveScriptAsset(pipeline, raw); setPending(pipeline, 'scriptReview', ''); await persistGeneratedScript(pipeline, raw, useBackboneS2, 'revise', signal); render(); } catch (error) { if (started) { const canceled = signal?.aborted || error?.name === 'AbortError'; try { await completeStage('script', pipeline.pipeline_id, {status: 'failed', message: canceled ? '已取消本次剧本修改' : '按审核意见修改失败，请重试'}); } catch (_) {} } setPending(pendingPipeline, 'scriptReview', ''); setPending(pipeline, 'scriptReview', ''); render(); throw error; } }
  // 资产串行提取逻辑位于同域资产提取模块
  // 即梦 CLI 与代理生图及轮询逻辑位于同域资产动作模块
  async function assetGenerate(pipeline, assetId, options = {}) { return runEpisodeAssetGenerate(pipeline, assetId, options); }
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
      assetGenerate,
      callTextAgent,
      callTextModel,
      chatOutputTokens,
      completeVideoScript,
      ensureNotTruncated,
      generateScript,
      generateVideoScripts,
      normalizeScriptReview,
      normalizeStoryboardReview,
      refreshChatGenerationSettings,
      requestPayload,
      responseFinishReason,
      responseText,
      reviewList,
      reviewRevisionText,
      reviseScript,
      saveScriptVersion,
      scriptReviewFormatRules,
      scriptReviewInstruction,
      scriptReviewMode,
      scriptReviewRules,
      scriptReviewSystemPrompt,
      scriptRevisionInstruction,
      scriptRevisionSystemPrompt,
      sendReview,
      storyboardReviewFeedback,
      streamTextRequest,
      strictReviewScore,
      strictReviewTextArray,
      strictStoryboardTextArray,
      stripReviewJsonFence,
      updateInputData
    };
  };
})();
