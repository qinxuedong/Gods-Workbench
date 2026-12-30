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

  mods.state = function (ctx) {
    const backendS3Assets = (...a) => ctx.backendS3Assets(...a);
    const backendScriptText = (...a) => ctx.backendScriptText(...a);
    const buildLocalData = (...a) => ctx.buildLocalData(...a);
    const formatStageStatusText = (...a) => ctx.formatStageStatusText(...a);
    const loadPipelines = (...a) => ctx.loadPipelines(...a);
    const promptMatch = (...a) => ctx.promptMatch(...a);
    const render = (...a) => ctx.render(...a);
    const resolvePromptDocument = (...a) => ctx.resolvePromptDocument(...a);
    const resolveStageOutput = (...a) => ctx.resolveStageOutput(...a);
    const resolveStageStatusClass = (...a) => ctx.resolveStageStatusClass(...a);
    const serializeWorkspaceForStorage = (...a) => ctx.serializeWorkspaceForStorage(...a);

  // 内置演示预览只使用内联占位，避免展示时请求外部图片。
  const DEMO_PREVIEW = 'data:image/svg+xml;charset=UTF-8,' + encodeURIComponent('<svg xmlns="http://www.w3.org/2000/svg" width="640" height="360" viewBox="0 0 640 360"><rect width="640" height="360" fill="#111418"/><rect x="24" y="24" width="592" height="312" rx="12" fill="none" stroke="#534a38"/><path d="M224 220l64-72 64 48 56-64 80 88z" fill="#302c24"/><circle cx="248" cy="116" r="20" fill="#534a38"/><text x="320" y="286" text-anchor="middle" font-family="sans-serif" style="font-size:var(--gw-type-body-md,14px)" fill="#b3a68c">示例占位</text></svg>');

  const {api, escapeHtml: esc, dateTime} = Workspace;
  const q = selector => document.querySelector(selector);
  const STAGES = [
    {key: 'script', label: '剧本生成', display: '剧本生成', modelKind: 'text', prompt: 'episode_script_planning'},
    {key: 'assets', label: '资产生成', display: '资产生成', modelKind: 'text', modelLabel: '图片模型（卡片生图）', prompt: 'episode_asset_character', promptItems: ['episode_asset_character', 'episode_asset_scene', 'episode_asset_prop']},
    {key: 'video', label: '视频生成', display: '分镜脚本', modelKind: 'text', prompt: 'episode_prompt_segment_planning', promptItems: ['episode_prompt_segment_planning', 'episode_prompt_segment_split', 'episode_prompt_segment_review']},
    {key: 'audio_compose', label: '声音&合成', display: '视频脚本', modelKind: 'text', prompt: 'episode_prompt_seedance_scene'},
  ];
  const SCRIPT_MODES = [
    {key: 'planning', label: '剧情描述生成剧本', prompt: 'episode_script_planning'},
    {key: 'writing', label: '图片生成连续性剧本', prompt: 'episode_script_writing'},
    {key: 'polish', label: '剧本优化重生系统', prompt: 'episode_script_polish'},
  ];
  const SCRIPT_GENRES = ['成长 / 剧情', '悬疑 / 惊悚', '科幻 / 赛博', '奇幻 / 冒险', '都市 / 职业', '热血 / 逆袭'];
  const SCRIPT_STYLES = ['电影感写实', '赛博朋克霓虹', '黑白胶片质感', '暗黑克苏鲁', '动漫二次元', '国风水墨'];
  const SCRIPT_DURATIONS = ['1分钟 (01:00)', '2分钟 (02:00)', '3分钟 (03:00)', '5分钟 (05:00)', '30秒 (00:30)'];
  const SCRIPT_PACINGS = ['0.75x', '1x', '1.25x', '1.5x', '2x'];
  function checksum(text) { let hash = 0; const str = String(text || ''); for (let i = 0; i < str.length; i++) { hash = ((hash << 5) - hash) + str.charCodeAt(i); hash |= 0; } return Math.abs(hash).toString(16).toUpperCase().padStart(6, '0').slice(-6); }
  const SCRIPT_REVIEW_DIMENSIONS = ['StoryProgress', 'CharacterEmotion', 'DialogueQuality', 'PaceControl', 'Readability', 'AntiAI', 'FormatCompliance'];
  const SCRIPT_DIMENSION_LABELS = {StoryProgress: '故事推进', CharacterEmotion: '角色与情感', DialogueQuality: '对白质量', PaceControl: '节奏控制', Readability: '追读力', AntiAI: '去 AI 味', FormatCompliance: '格式规范'};
  const SCRIPT_REVIEW_KEYS = ['score', 'status', 'overallVerdict', 'problems', 'suggestions', 'priority', 'rewriteExample', 'revisionPath', 'surgeryTable', 'dimensions'];
  const STORYBOARD_REVIEW_DIMENSIONS = ['NarrativeClarity', 'ShotContinuity', 'VisualExecutability', 'RhythmControl', 'AssetConsistency'];
  const STORYBOARD_DIMENSION_LABELS = {NarrativeClarity: '叙事清晰度', ShotContinuity: '镜头连续性', VisualExecutability: '可执行性', RhythmControl: '节奏控制', AssetConsistency: '资产一致性'};
  const STORYBOARD_REVIEW_KEYS = ['score', 'status', 'summary', 'issues', 'suggestions', 'priority', 'dimensions'];
  const STORYBOARD_REVISION_FIELDS = ['duration', 'camera', 'scene', 'movement', 'transition', 'beats', 'content', 'title', 'shotType'];
  const STORYBOARD_OUTLINE_KEYS = ['coreConflict', 'protagonistMotivation', 'informationGain', 'fiveActs', 'sceneQuality', 'shots'];
  const STORYBOARD_SHOT_KEYS = ['index', 'title', 'scriptContent', 'shotType', 'keyBeats'];
  const params = new URLSearchParams(location.search);
  const state = {projects: [], libraries: [], activePromptLibraryId: '', providers: [], projectId: params.get('project_id') || localStorage.getItem('workspace_project_id') || '', pipelines: [], selected: null, selectedPipelineId: params.get('pipeline_id') || '', activeStep: STAGES.some(item => item.key === params.get('step')) ? params.get('step') : 'script', busy: false, toastTimer: 0, uploadAssetId: '', uploadPipelineId: '', assetGroups: {}, focusedAsset: null, detailReturnFocus: null, pending: {}, assetRuns: {}, assetExtraction: null, assetExtractionSeq: 0, assetExtractionError: '', scriptSyncBusy: false, scriptEditorMode: 'preview', storyboardSubStep: 1, videoActorId: '', videoIdentityReadGeneration: 0, chatGeneration: {max_output_tokens: 8192, timeout_seconds: 180, revision: null, loaded: false}};
  const CHAT_OUTPUT_TOKEN_DEFAULT = 8192;
  const CHAT_OUTPUT_TOKEN_TIERS = [8192, 16384, 32768];
  const CHAT_OUTPUT_TIMEOUT_BY_TOKEN = {8192: 180, 16384: 300, 32768: 600};
  const WORKSPACE_KEY = 'gwb_episode_workspace_v2';
  const SCRIPT_ASSET_KEY = 'gwb_script_assets_v1';
  const ASSET_POLL_INTERVAL_MS = 2500;
  const ASSET_AUTO_STOP_MS = 120000;
  const videoPolls = new Map();
  const videoRequests = new Set();
  const VIDEO_CONTEXT_STORAGE_PREFIX = 'gwb_video_production_context_v1';
  const videoContext = {scopeKey: '', projectId: '', pipelineId: '', actorId: '', canvasId: '', entityId: '', canvases: [], nodes: [], loading: '', error: '', generation: 0, controller: null};

  const DEFAULT_ASSETS_DEMO = [
    { id: 'asset-01', name: '林浩', type: 'character', prompt: '根据剧本建立“林浩”的统一视觉设定，锁定面部五官与战术风衣材质，保持后续镜头连续性。', status: 'running', preview: DEMO_PREVIEW },
    { id: 'asset-02', name: '陈默', type: 'character', prompt: '根据剧本建立“陈默”的反派统一视觉设定，暗银色工装与义肢接口，保持后续镜头连贯。', status: 'pending', preview: '' },
    { id: 'asset-03', name: '韩锋', type: 'character', prompt: '根据剧本建立电竞战队队长“韩锋”设定，强化坚毅神态与定制团队战服细节。', status: 'pending', preview: '' },
    { id: 'asset-04', name: '网咖训练室', type: 'scene', prompt: '根据剧本建立“网咖训练室”的统一视觉设定，霓虹暗光、机房线缆阵列与主备服务器布局。', status: 'pending', preview: '' },
    { id: 'asset-05', name: '比赛舞台', type: 'scene', prompt: '根据剧本建立“总决赛比赛舞台”的统一视觉设定，环形穹顶屏幕，震撼万人观众席。', status: 'pending', preview: '' },
    { id: 'asset-06', name: '战术定制鼠标', type: 'prop', prompt: '根据剧本提取的特写道具：磨损碳纤维外壳、自制宏按键与裂痕指示灯。', status: 'pending', preview: '' },
    { id: 'asset-07', name: '深空避难所天台', type: 'scene', prompt: '金属网格地面、重型通风管排气，暴雨夜幕下的巨型霓虹全息广告倒影。', status: 'pending', preview: '' },
    { id: 'asset-08', name: '神经义眼扫描器', type: 'prop', prompt: '钛合金外壳战术目镜，边缘带有精密刻度与微光数据流接口。', status: 'pending', preview: '' },
    { id: 'asset-09', name: '战术数据芯片', type: 'prop', prompt: '泛着琥珀金光的微晶数据芯片，表面雕刻有加密电路与序列号。', status: 'pending', preview: '' },
    { id: 'asset-10', name: '地下竞技场过道', type: 'scene', prompt: '斑驳水泥墙面，涂鸦与昏黄警示灯交错，狭窄逼仄的工业通道。', status: 'pending', preview: '' },
    { id: 'asset-11', name: '裁判长', type: 'character', prompt: '身着笔挺制式黑色风衣，佩戴全息战术耳麦的冷峻中年裁判长。', status: 'pending', preview: '' },
    { id: 'asset-12', name: '主控中继终端', type: 'other', prompt: '三联屏折叠便携式终端机，正在高速跑动十六进制内核状态码。', status: 'pending', preview: '' },
    { id: 'asset-13', name: '备用能量液罐', type: 'other', prompt: '高压铝制荧光液压罐，装填淡蓝色战术镇静补充剂。', status: 'pending', preview: '' }
  ];

  function statusText(status) { return formatStageStatusText(status); }
  function statusClass(status) { return resolveStageStatusClass(status); }
  function resolveReadyTopbarBus() {
    const candidates = [window];
    if (window.parent && window.parent !== window) candidates.push(window.parent);
    if (window.top && window.top !== window && window.top !== window.parent) candidates.push(window.top);
    for (const host of candidates) {
      try {
        const bus = host?.GWTopbarStatus;
        if (bus && typeof bus.announce === 'function' && (typeof bus.snapshot !== 'function' || bus.snapshot() !== null)) {
          return bus;
        }
      } catch (_) {}
    }
    return null;
  }
  function toast(message, error = false) {
    const text = String(message || '操作完成');
    const durationMs = error ? 6200 : 5200;
    const bus = resolveReadyTopbarBus();
    if (bus) {
      let phase = 'done';
      let tone = error ? 'danger' : 'info';
      if (!error) {
        if (typeof bus.classify === 'function') {
          const classified = bus.classify(text, { idleText: bus.snapshot?.()?.idleText || '准备就绪' });
          phase = classified?.phase === 'progress' ? 'progress' : 'done';
          tone = classified?.tone || 'info';
        } else if (/正在|生成中|提交中|读取中|加载中|处理中/.test(text)) {
          phase = 'progress';
        }
      }
      bus.announce(text, { phase, tone, durationMs });
      return;
    }
    const el = q('#episodeToast');
    if (!el) return;
    el.textContent = text;
    el.className = `episode-toast visible${error ? ' error' : ''}`;
    window.clearTimeout(state.toastTimer);
    state.toastTimer = window.setTimeout(() => { el.className = 'episode-toast'; }, durationMs);
  }
  async function recoverStageVersionConflict(error) { const code = error?.code || error?.detail?.code; if (Number(error?.status || error?.statusCode) !== 409 || (code !== 'VERSION_CONFLICT' && code !== 'EPISODE_RUN_ACTIVE')) return; error.message = code === 'EPISODE_RUN_ACTIVE' ? '剧集托管运行中，请先暂停托管后再保存' : '内容已被更新，请刷新对比'; toast(error.message, true); await loadPipelines().catch(() => {}); }
  function libraryOptions() { const select = q('#promptLibrary'); if (!select) return; const preferred = state.libraries.find(item => item.id === 'episode') || state.libraries.find(item => item.id === 'system'); select.innerHTML = state.libraries.filter(item => item.id === 'episode' || item.id === 'system').map(item => `<option value="${esc(item.id)}"${item.id === preferred?.id ? ' selected' : ''}>${esc(item.name || item.id)}</option>`).join(''); select.disabled = !state.libraries.length; }
  function currentPipeline() { return state.selected || state.pipelines[0] || null; }
  function stageFor(pipeline, key) { return pipeline?.stages?.find(item => item.stage === key) || {stage: key, label: STAGES.find(item => item.key === key)?.label || key, status: 'pending', version: 0, result: {}}; }
  function scriptMode(pipeline) { const data = readWorkspace(pipeline); return SCRIPT_MODES.find(item => item.key === data.scriptMode) || SCRIPT_MODES[0]; }
  function stagePromptItem(pipeline, stage) { const spec = STAGES.find(item => item.key === stage?.stage); return stage?.stage === 'script' ? scriptMode(pipeline).prompt : stage?.prompt_item_id || spec?.prompt || ''; }
  // 阶段初始上下文可能为空对象，须保留流水线已有的稳定实体关联。
  function contextParams(pipeline, stage) { const context = {...(pipeline?.production_context || {}), ...(stage?.production_context || {})}; const spec = STAGES.find(item => item.key === stage?.stage); const promptItemId = stagePromptItem(pipeline, stage); return {project_id: context.project_id || state.projectId, entity_id: context.entity_id || '', canvas_id: context.canvas_id || '', episode_pipeline_id: pipeline?.pipeline_id || '', episode_stage: stage?.stage || '', episode_stage_job_id: stage?.job_id || '', episode_prompt_library_id: pipeline?.prompt_library_id || 'episode', episode_prompt_item_id: promptItemId, episode_prompt_item_ids: (spec?.promptItems || [promptItemId]).filter(Boolean).join(',')}; }
  function promptItem(pipeline, itemId) { return promptMatch(pipeline, itemId)?.item || null; }
  function promptDocument(pipeline, itemId) { return resolvePromptDocument(pipeline, itemId); }
  function promptMessage(documentPrompt, message) { const template = String(documentPrompt?.userTemplate || '').trim(); const content = String(message || '').trim(); if (!template) return content; return template.includes('{{message_1_content}}') ? template.replace(/\{\{message_1_content\}\}/g, content) : `${template}\n\n${content}`; }
  function scriptGenerationContext(data, mode) { return {script_mode: mode.key, output_mode: mode.label, genre: String(data.scriptGenre || ''), visual_style: String(data.scriptStyle || ''), episode_duration: String(data.scriptDuration || ''), pacing: String(data.scriptPacing || '')}; }
  function scriptGenerationSettingsText(context) { return `当前生成参数（必须纳入本次输出，不得忽略）：\n- 题材预设：${context.genre}\n- 视听风格：${context.visual_style}\n- 单集时长：${context.episode_duration}\n- 节奏：${context.pacing}\n- 输出模式：${context.output_mode}`; }
  function promptSource(pipeline, stage) { const doc = promptDocument(pipeline, stagePromptItem(pipeline, stage)); return `${doc.libraryName || '剧集提示词库'} · ${doc.name}`; }
  const SCRIPT_ARCHITECT_ROUTE = '/static/pages/production.html?stage=S2&step=script&agent=script-03';
  const SCRIPT_ARCHITECT_AGENT_ID = 'script-03';
  function auraAgentFor(stageKey) { return stageKey === 'script' || stageKey === 'video' ? 'script-03' : stageKey === 'audio_compose' ? 'vox-04' : stageKey === 'assets' ? 'flux-02' : 'aura-01'; }
  function auraOperation(stageKey, itemId) { const stage = STAGES.find(item => item.key === stageKey); return `${stage?.display || stageKey} · ${itemId || '文本模型执行'}`; }
  function auraScope(pipeline, stageKey) { const stage = stageFor(pipeline, stageKey); const context = stage?.production_context || pipeline?.production_context || {}; return {project_id: context.project_id || state.projectId || '', pipeline_id: pipeline?.pipeline_id || '', stage: stageKey, job_id: stage?.job_id || ''}; }
  function syncAuraScope(pipeline) { if (pipeline && window.AuraTraceBus?.setScope) window.AuraTraceBus.setScope({project_id: state.projectId || pipeline.project_id || '', pipeline_id: pipeline.pipeline_id || ''}); }
  function auraResultSummary(text) { const value = String(text || ''); return `模型已返回 ${value.length} 字符，校验和 ${checksum(value)}`; }
  function auraErrorType(error) { const name = String(error?.name || ''); return ['AbortError', 'TimeoutError', 'TypeError', 'SyntaxError'].includes(name) ? name : 'Error'; }
  function auraTrace(stageKey, tag, summary, detail, operation, status = '', pipeline = null) {
    if (!window.AuraTraceBus?.publish) return;
    const agentId = auraAgentFor(stageKey);
    window.AuraTraceBus.publish({tag, summary, detail, agentId, route: agentId === 'script-03' ? SCRIPT_ARCHITECT_ROUTE : 'episode-pipeline', operation: operation || auraOperation(stageKey, ''), stage: stageKey, status, scope: auraScope(pipeline, stageKey)});
  }
  function readWorkspace(pipeline) { if (!pipeline) return {}; try { const raw = JSON.parse(localStorage.getItem(`${WORKSPACE_KEY}:${pipeline.pipeline_id}`) || '{}'); return raw && typeof raw === 'object' ? raw : {}; } catch (_) { return {}; } }
  function writeWorkspace(pipeline, value) { if (!pipeline) return; try { localStorage.setItem(`${WORKSPACE_KEY}:${pipeline.pipeline_id}`, JSON.stringify(serializeWorkspaceForStorage(value))); } catch (_) {} }
  function readScriptAssets() { try { const value = JSON.parse(localStorage.getItem(SCRIPT_ASSET_KEY) || '[]'); return Array.isArray(value) ? value : []; } catch (_) { return []; } }
  function archiveScriptAsset(pipeline, text) { const content = String(text || '').trim(); if (!pipeline || !content) return; const assets = readScriptAssets(); if (assets.some(item => item.pipelineId === pipeline.pipeline_id && item.content === content)) return; assets.unshift({id: `script:${pipeline.pipeline_id}:${Date.now()}`, pipelineId: pipeline.pipeline_id, projectId: state.projectId, title: `${pipeline.title || '未命名剧集'} · 剧本`, name: `${pipeline.title || '未命名剧集'}.md`, kind: 'script', format: 'md', content, createdAt: Date.now()}); try { localStorage.setItem(SCRIPT_ASSET_KEY, JSON.stringify(assets.slice(0, 100))); } catch (_) {} }
  function stageResultText(stage) { return String(stage?.result?.output_text || '').trim(); }
  function localData(pipeline) { return buildLocalData(pipeline); }
  function remember(pipeline, data, type, payload) { data.history.unshift({type, at: Date.now(), ...payload}); data.history = data.history.slice(0, 80); writeWorkspace(pipeline, data); }
  function stageOutput(pipeline, stage) { return resolveStageOutput(pipeline, stage); }
  function pendingFor(pipeline, key) { return Boolean(pipeline && state.pending[pipeline.pipeline_id]?.[key]); }
  function setPending(pipeline, key, value) { if (!pipeline) return; state.pending[pipeline.pipeline_id] = state.pending[pipeline.pipeline_id] || {}; if (value) state.pending[pipeline.pipeline_id][key] = value; else delete state.pending[pipeline.pipeline_id][key]; }
  function stageLoading(pipeline, stage) { const pendingKey = stage.stage === 'script' ? 'scriptReview' : stage.stage === 'video' ? 'storyboardReview' : stage.stage === 'audio_compose' ? 'videoScripts' : ''; const pending = pendingKey && pendingFor(pipeline, pendingKey); if (stage.status !== 'running' && stage.status !== 'cancel_requested' && !pending) return ''; const label = stage.status === 'cancel_requested' ? '停止请求已发送，正在结束当前任务…' : pending === 'review' ? '审核 agent 正在分析结果…' : pending === 'revision' ? '正在按审核意见重新生成…' : stage.stage === 'assets' ? '资产提取 agent 正在整理提示词…' : stage.stage === 'video' ? '分镜 agent 正在处理当前步骤…' : stage.stage === 'audio_compose' ? '视频脚本 agent 正在生成逐镜内容…' : '模型正在生成内容，等待后台返回…'; return `<div class="stage-loading" role="status"><span class="loading-spinner" aria-hidden="true"></span><span>${esc(label)}</span></div>`; }
  function inlineLoading(label = '后台处理中') { return `<span class="inline-loading" role="status"><span class="loading-spinner" aria-hidden="true"></span>${esc(label)}</span>`; }
  function actionMessage(target) { if (target.matches('[data-stage-start],[data-stage-retry]')) { const key = target.dataset.stageStart || target.dataset.stageRetry; return `正在执行：${STAGES.find(item => item.key === key)?.display || key}，已发送后台任务`; } if (target.matches('[data-stage-stop]')) return '正在停止当前阶段，等待任务状态确认'; if (target.matches('[data-script-review]')) return '正在执行：剧本审核，等待审核 agent 返回评分与意见'; if (target.matches('[data-revise-script]')) return '正在执行：按审核意见重新生成剧本'; if (target.matches('[data-assets-refresh]')) return '正在执行：重新提取角色、场景和道具资产'; if (target.matches('[data-asset-generate],[data-asset-detail-regenerate]')) return '正在执行：生成资产图片，等待图片模型返回'; if (target.matches('[data-outline-generate]')) return '正在执行：生成分镜规划大纲'; if (target.matches('[data-shots-generate]')) return '正在执行：拆分具体分镜'; if (target.matches('[data-storyboard-review]')) return '正在执行：分镜审核，等待审核官返回评分'; if (target.matches('[data-revise-storyboard]')) return '正在执行：按审核意见重新生成分镜'; if (target.matches('[data-video-scripts-generate]')) return '正在执行：生成详细视频制作脚本'; if (target.matches('[data-video-generate]')) return '正在执行：生成当前镜头视频'; if (target.matches('[data-complete-storyboard]')) return '正在保存：确认分镜并进入视频脚本'; if (target.matches('[data-complete-video-script]')) return '正在保存：确认视频脚本'; if (target.matches('[data-save-script]')) return '正在保存：当前剧本版本'; return ''; }
  function providerPreference(provider) { const id = String(provider?.id || '').toLowerCase(); const configured = provider?.has_key === true || id === 'codex' || id === 'gemini-cli'; if (provider?.primary && configured) return 0; if (configured && id !== 'modelscope') return 1; if (provider?.primary) return 2; if (configured) return 3; return id === 'modelscope' ? 5 : 4; }
  function modelOptions(kind) { const field = kind === 'image' ? 'image_models' : kind === 'video' ? 'video_models' : 'chat_models'; const options = []; const providers = state.providers.filter(provider => provider && provider.enabled !== false).slice(); if (kind === 'text') providers.sort((left, right) => providerPreference(left) - providerPreference(right)); providers.forEach(provider => (provider[field] || []).forEach(model => options.push({provider_id: String(provider.id || provider.provider_id || ''), provider_name: String(provider.name || provider.id || provider.provider_id || ''), protocol: String(provider.protocol || '').trim().toLowerCase(), model: String(model), label: String(provider.model_names?.[model] || model)}))); return options; }
  function selectedProviderModel(pipeline, stageKey, kindOverride) { const data = localData(pipeline); const spec = STAGES.find(item => item.key === stageKey) || {}; const options = modelOptions(kindOverride || spec.modelKind || 'text'); const saved = data.models[stageKey] || (stageKey === 'asset_image' ? data.models.assets : null); return options.find(item => item.provider_id === saved?.provider_id && item.model === saved?.model) || options[0] || {provider_id: '', model: ''}; }
  function modelPicker(pipeline, stage) { const spec = STAGES.find(item => item.key === stage.stage) || {}; const modelKind = stage.modelKind || spec.modelKind || 'text'; const options = modelOptions(modelKind); const selected = selectedProviderModel(pipeline, stage.stage, modelKind); const label = stage.modelLabel || (modelKind === 'image' ? '图片模型' : modelKind === 'video' ? '视频模型' : '文本模型'); return `<label class="stage-model-picker"><span>${esc(label)}</span><select data-stage-model="${esc(stage.stage)}" aria-label="选择${esc(label)}" ${options.length ? '' : 'disabled'}>${options.length ? options.map(item => `<option value="${esc(`${item.provider_id}:::${item.model}`)}"${item.provider_id === selected.provider_id && item.model === selected.model ? ' selected' : ''}>${esc(item.provider_name)} / ${esc(item.label)}</option>`).join('') : '<option>未配置模型</option>'}</select></label>`; }
  function selectedVideoModel(pipeline) { const render = selectedProviderModel(pipeline, 'video_render', 'video'); return render.provider_id ? render : selectedProviderModel(pipeline, 'audio_compose', 'video'); /* selectedProviderModel(pipeline, 'audio_compose', 'video') remains the persisted-model compatibility route. */ }
  function splitSeed(text) { return [...new Set(String(text || '').split(/[\n。！？；，,、.!?;]+/).map(value => value.trim()).filter(value => value.length >= 2))].slice(0, 16); }
  function classifyAsset(value, index) { if (/(人物|男|女|少年|女孩|老人|狗|猫|主角|角色)/.test(value) || index === 0) return 'character'; if (/(室内|室外|街|房|屋|学校|工地|森林|雨|夜|场景|车站)/.test(value) || index === 1) return 'scene'; if (/(门|伞|车|手机|箱|刀|书|杯|道具|项链|红绳)/.test(value) || index === 2) return 'prop'; return 'other'; }
  function assetTypeLabel(type) { return ({character: '角色', scene: '场景', prop: '道具', other: '其他'}[type] || '其他'); }
  function assetSlug(value) { return String(value || '').trim().toLowerCase().replace(/[^\w\u4e00-\u9fff]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 42) || 'asset'; }
  function uniqueAssetId(asset, index, used) { const base = String(asset.id || `asset-${assetSlug(asset.type)}-${assetSlug(asset.name)}-${index + 1}`); let id = base; let suffix = 2; while (used.has(id)) id = `${base}-${suffix++}`; used.add(id); return id; }
  function assetDocumentReady(pipeline, data = localData(pipeline)) { return Boolean(backendS3Assets(pipeline).length || data.assets.length || stageResultText(stageFor(pipeline, 'assets'))); }
  function pendingAssetImages(pipeline, data = localData(pipeline)) { return data.assets.filter(item => item.status !== 'ready' && !item.preview).length; }
  function parseJson(text) { const raw = String(text || '').trim().replace(/^```(?:json)?\s*/i, '').replace(/\s*```$/i, ''); try { return JSON.parse(raw); } catch (_) { const match = raw.match(/\{[\s\S]*\}|\[[\s\S]*\]/); try { return match ? JSON.parse(match[0]) : null; } catch (__) { return null; } } }
  function outlineFields(value) { const parsed = parseJson(value); const source = parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed : {}; const fiveActs = Array.isArray(source.fiveActs) ? source.fiveActs.slice(0, 5).map(item => String(item || '')) : []; while (fiveActs.length < 5) fiveActs.push(''); return {coreConflict: String(source.coreConflict || ''), protagonistMotivation: String(source.protagonistMotivation || ''), informationGain: String(source.informationGain || ''), fiveActs, sceneQuality: String(source.sceneQuality || ''), shots: Array.isArray(source.shots) ? source.shots : []}; }
  function outlineIsReady(value) { try { normalizeStoryboardOutline(value); return true; } catch (_) { return false; } }
  function storyboardSource(pipeline, data = localData(pipeline)) { return backendScriptText(pipeline) || data.scriptOutput || stageResultText(stageFor(pipeline, 'script')) || data.scriptDraft || pipeline?.seed || ''; }
  function exactKeys(value, keys) { return value && typeof value === 'object' && !Array.isArray(value) && Object.keys(value).sort().join('|') === keys.slice().sort().join('|'); }
  function requiredChineseText(value, field) { if (typeof value !== 'string' || !value.trim() || !/[\u4e00-\u9fff]/.test(value)) throw new Error(`分镜规划返回格式不正确：${field} 必须是非空中文文本`); return value.trim(); }
  function normalizeStoryboardOutline(text) { const raw = String(text || '').trim(); if (!raw || raw.includes('```')) throw new Error('分镜规划返回格式不正确：只能返回裸 JSON，不能使用 Markdown 代码块'); let parsed; try { parsed = JSON.parse(raw); } catch (_) { throw new Error('分镜规划返回格式不正确：返回内容不是合法 JSON'); } if (!exactKeys(parsed, STORYBOARD_OUTLINE_KEYS)) throw new Error(`分镜规划返回格式不正确：顶层字段必须严格为 ${STORYBOARD_OUTLINE_KEYS.join('、')}`); if (!Array.isArray(parsed.fiveActs) || parsed.fiveActs.length !== 5) throw new Error('分镜规划返回格式不正确：fiveActs 必须正好包含 5 条推进'); if (!Array.isArray(parsed.shots) || !parsed.shots.length || parsed.shots.length > 24) throw new Error('分镜规划返回格式不正确：shots 必须包含 1-24 个镜头'); const shots = parsed.shots.map((shot, index) => { if (!exactKeys(shot, STORYBOARD_SHOT_KEYS)) throw new Error(`分镜规划返回格式不正确：shots[${index}] 字段必须严格为 ${STORYBOARD_SHOT_KEYS.join('、')}`); if (shot.index !== index) throw new Error(`分镜规划返回格式不正确：shots[${index}].index 必须为 ${index}`); const shotType = String(shot.shotType || '').trim().toUpperCase(); if (!['A', 'B', 'C', 'D'].includes(shotType)) throw new Error(`分镜规划返回格式不正确：shots[${index}].shotType 只能是 A、B、C、D`); if (!Array.isArray(shot.keyBeats) || shot.keyBeats.length < 2 || shot.keyBeats.some(item => typeof item !== 'string' || !item.trim() || !/[\u4e00-\u9fff]/.test(item))) throw new Error(`分镜规划返回格式不正确：shots[${index}].keyBeats 至少包含 2 条可执行中文短节拍`); return {index, title: requiredChineseText(shot.title, `shots[${index}].title`), scriptContent: requiredChineseText(shot.scriptContent, `shots[${index}].scriptContent`), shotType, keyBeats: shot.keyBeats.map(item => item.trim())}; }); return {coreConflict: requiredChineseText(parsed.coreConflict, 'coreConflict'), protagonistMotivation: requiredChineseText(parsed.protagonistMotivation, 'protagonistMotivation'), informationGain: requiredChineseText(parsed.informationGain, 'informationGain'), fiveActs: parsed.fiveActs.map((item, index) => requiredChineseText(item, `fiveActs[${index}]`)), sceneQuality: requiredChineseText(parsed.sceneQuality, 'sceneQuality'), shots}; }
  function parseAssets(text) { const parsed = parseJson(text); let list = Array.isArray(parsed) ? parsed : parsed?.assets; if (!Array.isArray(list) && parsed && typeof parsed === 'object') list = Object.entries(parsed).flatMap(([type, values]) => Array.isArray(values) ? values.map(value => ({...(typeof value === 'object' ? value : {name: value}), type})) : []); if (!Array.isArray(list)) list = splitSeed(text).map(name => ({name, type: ''})); return list.map((item, index) => { const name = String(item?.name || item?.title || item?.character || item?.scene || item?.prop || '').trim(); return {id: String(item?.id || `asset-draft-${index + 1}`), name: name.slice(0, 100) || `资产 ${index + 1}`, type: ['character', 'scene', 'prop', 'other'].includes(item?.type) ? item.type : classifyAsset(name, index), prompt: String(item?.prompt || item?.description || `根据剧本建立“${name}”的统一视觉设定，保持后续镜头连续。`).trim(), status: 'pending', preview: '', assetId: ''}; }).filter(item => item.name).slice(0, 24); }
  function shotTitle(value, index) { const text = String(value || '').replace(/\s+/g, ' ').slice(0, 38); return text || `镜头 ${String(index + 1).padStart(2, '0')}`; }
  function parseShots(text, fallbackSource) { const parsed = parseJson(text); const list = Array.isArray(parsed) ? parsed : parsed?.shots || parsed?.storyboard; const raw = Array.isArray(list) ? list : splitSeed(text || fallbackSource).map(content => ({content})); return raw.map((item, index) => ({id: String(item?.id || `shot-${index + 1}`), title: shotTitle(item?.title || item?.name || item?.scriptContent || item?.content, index), duration: Number(item?.durationSec || item?.duration || 8), shotType: String(item?.shotType || item?.shot_type || ['A', 'B', 'B', 'C', 'D'][index % 5]), camera: String(item?.cameraPosition || item?.camera || item?.angle || '中景'), scene: String(item?.shotSize || item?.scene || '根据剧本设定'), movement: String(item?.movement || '固定'), transition: String(item?.transitionIntent || item?.transition || '硬切'), beats: Array.isArray(item?.keyBeats) ? item.keyBeats.join('；') : String(item?.beats || item?.beat || item?.scriptContent || item?.content || ''), content: String(item?.scriptContent || item?.content || item?.description || item?.beats || '')})).filter(item => item.content || item.beats).slice(0, 24); }
  function storyboardRevisionChanged(previous, next) { if (!Array.isArray(previous) || !Array.isArray(next) || previous.length !== next.length) return false; return next.some((shot, index) => { const before = previous.find(item => item.id === shot.id) || previous[index] || {}; return STORYBOARD_REVISION_FIELDS.some(field => String(before[field] ?? '') !== String(shot[field] ?? '')); }); }
  function parseVideoScripts(text, shots) { const parsed = parseJson(text); const list = Array.isArray(parsed) ? parsed : parsed?.scripts || parsed?.shots; if (Array.isArray(list)) return list.map((item, index) => ({id: String(item?.id || shots[index]?.id || `shot-${index + 1}`), shotId: String(item?.shotId || shots[index]?.id || `shot-${index + 1}`), title: String(item?.title || shots[index]?.title || `镜头 ${index + 1}`), prompt: String(item?.prompt || item?.positive || item?.content || ''), negative: String(item?.negative || item?.negative_prompt || ''), assets: String(item?.assets || '{{character:主角}}, {{scene:当前场景}}, {{prop:关键道具}}')})); return shots.map(shot => ({id: shot.id, shotId: shot.id, title: shot.title, prompt: shot.content, negative: 'deformed hands, extra fingers, inconsistent character, flickering, text, watermark', assets: '{{character:主角}}, {{scene:当前场景}}, {{prop:关键道具}}'})); }
  function statusChip(status) { return `<span class="status ${statusClass(status)}"><i aria-hidden="true"></i>${esc(statusText(status))}</span>`; }
  function stageHeading(pipeline, stage, index) { const spec = STAGES[index]; return `<div class="stage-heading"><div><div class="stage-kicker">步骤 ${String(index + 1).padStart(2, '0')} / ${esc(spec.display)}</div><h3 class="sr-only">${esc(spec.label)}</h3><h2>${esc(spec.display)}</h2><p>提示词链路：${esc(promptSource(pipeline, stage))}</p></div><div class="stage-heading-tools">${modelPicker(pipeline, stage)}${statusChip(stage.status)}</div></div>${stageLoading(pipeline, stage)}`; }
  function stageActions(pipeline, stage, index, extra = '') { const previous = index ? stageFor(pipeline, STAGES[index - 1].key) : null; const documentReady = stage.stage === 'video' && assetDocumentReady(pipeline); const previousReady = !previous || previous.status === 'succeeded' || documentReady; const canStart = (stage.status === 'queued' || stage.status === 'succeeded' || ['failed', 'canceled', 'interrupted'].includes(stage.status)) && previousReady; const startText = index === 0 ? '开始生成剧本' : index === 1 ? '根据剧本生成资产' : index === 2 ? '生成分镜大纲' : '根据分镜生成视频脚本'; const running = ['running', 'cancel_requested', 'recovering'].includes(stage.status); const stop = stage.stage === 'assets' && running ? `<button class="hw-btn hw-btn-danger" type="button" data-stage-stop="${esc(stage.stage)}" data-pipeline-id="${esc(pipeline.pipeline_id)}" data-stage-version="${esc(stage.version || '')}" ${stage.status === 'cancel_requested' ? 'disabled' : ''}>${stage.status === 'cancel_requested' ? '停止中' : '停止任务'}</button>` : ''; const retry = canStart ? `<button class="hw-btn${stage.status === 'queued' ? ' hw-btn-gold' : ''}" type="button" data-stage-${stage.status === 'queued' ? 'start' : 'retry'}="${esc(stage.stage)}" data-pipeline-id="${esc(pipeline.pipeline_id)}">${esc(stage.status === 'queued' ? startText : '重新执行')}</button>` : ''; return `<div class="stage-actions">${retry}${stop}${extra}</div>`; }
  function reviewMarkup(review, kind = 'script') {
    if (!review) return '<div class="review-empty">尚未送审，生成结果后可提交审核 agent。</div>';
    const reviseAttr = kind === 'script' ? 'data-revise-script' : 'data-revise-storyboard';
    const problemItems = Array.isArray(review.problems) && review.problems.length ? review.problems : review.issues;
    const problems = Array.isArray(problemItems) && problemItems.length ? problemItems : ['模型未返回主要问题。'];
    const suggestions = Array.isArray(review.suggestions) && review.suggestions.length ? review.suggestions : ['模型未返回可执行修改意见。'];
    const priorities = Array.isArray(review.priority) && review.priority.length ? review.priority : ['先处理影响因果链和格式规范的高风险问题。'];
    const revisionPath = Array.isArray(review.revisionPath) && review.revisionPath.length ? review.revisionPath : [];
    const dimensions = Array.isArray(review.dimensions) && review.dimensions.length ? review.dimensions : [];
    const surgery = Array.isArray(review.surgeryTable) ? review.surgeryTable : [];
    const dimensionLabels = kind === 'storyboard' ? STORYBOARD_DIMENSION_LABELS : SCRIPT_DIMENSION_LABELS;
    const suggestionTitle = kind === 'storyboard' ? '修改建议' : '修改意见';
    const reviseTitle = kind === 'storyboard' ? '按审核意见重拆分' : '按意见修改';
    const statusLabel = review.status === 'passed' ? '审核通过' : '审核未通过';
    const summary = String(review.summary || review.overallVerdict || '分镜审核已返回结果');
    return `<div class="review-result">${kind === 'storyboard' ? '<div class="review-result-title">分镜审核结果</div>' : ''}<div class="review-top-grid"><section class="review-card review-score-card"><div class="review-card-title">综合评分</div><strong>${esc(review.score)}<small>/100</small></strong><b class="review-decision ${review.status === 'passed' ? 'pass' : 'revise'}">${statusLabel}</b><time>${esc(dateTime(review.at))}</time></section><section class="review-card review-dimensions-card"><div class="review-card-title">维度评分</div><div class="review-dimension-grid">${dimensions.map(item => { const key = String(item.key || item.name || ''); return `<div class="review-dimension-item"><div><strong>${esc(dimensionLabels[key] || key)}</strong><b>${esc(item.score)}</b></div><p>${esc(item.comment || '模型已完成该维度检查。')}</p></div>`; }).join('')}</div></section></div><section class="review-card review-summary-card"><div class="review-card-title">审核状态及描述</div><p>${esc(summary)}</p></section><section class="review-card"><div class="review-card-title">主要问题</div><ul class="review-list">${problems.map(item => `<li>${esc(item)}</li>`).join('')}</ul></section><section class="review-card"><div class="review-card-title">${suggestionTitle}</div><ul class="review-list">${suggestions.map(item => `<li>${esc(item)}</li>`).join('')}</ul></section><section class="review-card"><div class="review-card-title">执行优先级</div><ol class="review-list review-priority-list">${priorities.map(item => `<li>${esc(item)}</li>`).join('')}</ol></section>${revisionPath.length ? `<section class="review-card"><div class="review-card-title">修改路径</div><ol class="review-list review-priority-list">${revisionPath.map(item => `<li>${esc(item)}</li>`).join('')}</ol></section>` : ''}${surgery.length ? `<section class="review-card review-surgery-card"><div class="review-card-title">对白手术台</div>${surgery.map(item => `<div class="review-surgery-row"><div><span>原文</span><p>${esc(item.original || '—')}</p></div><div><span>诊断</span><p>${esc(item.diagnosis || '—')}</p></div><div><span>重写</span><p>${esc(item.rewrite || '—')}</p></div></div>`).join('')}</section>` : ''}${review.rewriteExample ? `<section class="review-card review-examples-card"><div class="review-card-title">优化方向示例</div><div class="review-example-body"><p>${esc(review.rewriteExample)}</p></div></section>` : ''}<div class="review-actions"><button class="hw-btn" type="button" ${reviseAttr}>${reviseTitle}</button>${kind === 'script' ? '<button class="hw-btn" type="button" data-confirm-next>确认，进入下一步</button>' : ''}</div></div>`;
  }
  function iconSvg(name, extraClass = '', size = 16) {
    const svgs = {
      hub: '<circle cx="12" cy="12" r="3" stroke-width="2"/><circle cx="19" cy="5" r="2.5" stroke-width="2"/><circle cx="5" cy="19" r="2.5" stroke-width="2"/><circle cx="19" cy="19" r="2.5" stroke-width="2"/><path d="M10 10.5L6.5 17.5M14 13.5L17.5 17.5M13.5 10.5L17.5 6.5" stroke-width="1.5"/>',
      memory: '<rect x="4" y="4" width="16" height="16" rx="2" stroke-width="2"/><rect x="9" y="9" width="6" height="6" stroke-width="1.5"/><path d="M9 1v3M15 1v3M9 20v3M15 20v3M20 9h3M20 14h3M1 9h3M1 14h3" stroke-width="2" stroke-linecap="round"/>',
      tune: '<path d="M4 21v-7M4 10V3M12 21v-9M12 8V3M20 21v-5M20 12V3M1 14h6M9 8h6M17 16h6" stroke-width="2" stroke-linecap="round"/>',
      unfold_more: '<path d="M8 9l4-4 4 4M16 15l-4 4-4-4" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"/>',
      theater_comedy: '<circle cx="12" cy="12" r="9" stroke-width="2"/><path d="M8 14.5c1 1.5 2.5 2 4 2s3-.5 4-2" stroke-width="1.5" stroke-linecap="round"/><circle cx="9" cy="10" r="1" fill="currentColor"/><circle cx="15" cy="10" r="1" fill="currentColor"/>',
      videocam: '<rect x="2" y="6" width="13" height="12" rx="2" stroke-width="2"/><path d="M15 10l6-4v12l-6-4v-4z" stroke-width="1.5" stroke-linejoin="round"/>',
      timer: '<circle cx="12" cy="13" r="8" stroke-width="2"/><path d="M12 9v4l2.5 2" stroke-width="1.5" stroke-linecap="round"/><path d="M10 2h4" stroke-width="2" stroke-linecap="round"/>',
      play_arrow: '<polygon points="7 4 19 12 7 20 7 4" fill="currentColor"/>',
      replay: '<path d="M3.05 11a9 9 0 1 1 .5 4m-.5 5v-5h5" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"/>',
      save: '<path d="M19 21H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h11l5 5v11a2 2 0 0 1-2 2z" stroke-width="2"/><polyline points="17 21 17 13 7 13 7 21" stroke-width="1.5"/><polyline points="7 3 7 8 15 8" stroke-width="1.5"/>',
      terminal: '<polyline points="4 17 10 11 4 5" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"/><line x1="12" y1="19" x2="20" y2="19" stroke-width="2" stroke-linecap="round"/>',
      cyclone: '<circle cx="12" cy="12" r="9" stroke-width="2"/><path d="M12 3a9 9 0 0 0-7 14.5M12 21a9 9 0 0 0 7-14.5" stroke-width="2" stroke-linecap="round"/><circle cx="12" cy="12" r="2.5" fill="currentColor"/>',
      history: '<circle cx="12" cy="12" r="9" stroke-width="2"/><polyline points="12 7 12 12 15 14" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"/>',
      check_circle: '<circle cx="12" cy="12" r="9" stroke-width="2"/><path d="M8 12l2.5 2.5 5.5-5.5" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"/>',
      warning: '<path d="M10.29 3.86L1.82 18a2 2 0 0 0 1.71 3h16.94a2 2 0 0 0 1.71-3L13.71 3.86a2 2 0 0 0-3.42 0z" stroke-width="2" stroke-linejoin="round"/><line x1="12" y1="9" x2="12" y2="13" stroke-width="2" stroke-linecap="round"/><line x1="12" y1="17" x2="12.01" y2="17" stroke-width="2" stroke-linecap="round"/>',
      flag: '<path d="M4 15s1-1 4-1 5 2 8 2 4-1 4-1V3s-1 1-4 1-5-2-8-2-4 1-4 1z" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"/><line x1="4" y1="22" x2="4" y2="15" stroke-width="2" stroke-linecap="round"/>',
      auto_fix_high: '<path d="M14.5 9.5l6-6a2.12 2.12 0 0 0-3-3l-6 6M18 16l2-2M12 22l-8.5-8.5a2.12 2.12 0 0 1 3-3L15 19l-3 3zM2 2l3 3" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"/>',
      arrow_back: '<line x1="19" y1="12" x2="5" y2="12" stroke-width="2" stroke-linecap="round"/><polyline points="12 19 5 12 12 5" stroke-width="2" stroke-linecap="round"/>',
      arrow_forward: '<line x1="5" y1="12" x2="19" y2="12" stroke-width="2" stroke-linecap="round"/><polyline points="12 5 19 12 12 19" stroke-width="2" stroke-linecap="round"/>',
      verified_user: '<path d="M12 22s8-4 8-10V5l-8-3-8 3v7c0 6 8 10 8 10z" stroke-width="2" stroke-linejoin="round"/><polyline points="9 12 11 14 15 10" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"/>',
      view_in_ar: '<path d="M21 16V8a2 2 0 0 0-1-1.73l-7-4a2 2 0 0 0-2 0l-7 4A2 2 0 0 0 3 8v8a2 2 0 0 0 1 1.73l7 4a2 2 0 0 0 2 0l7-4A2 2 0 0 0 21 16z" stroke-width="1.8" stroke-linejoin="round"/><polyline points="3.27 6.96 12 12.01 20.73 6.96" stroke-width="1.8" stroke-linecap="round"/><line x1="12" y1="22.08" x2="12" y2="12" stroke-width="1.8"/>',
      apartment: '<rect x="4" y="2" width="16" height="20" rx="2" stroke-width="1.8"/><path d="M9 22v-4h6v4M8 6h.01M16 6h.01M8 10h.01M16 10h.01M8 14h.01M16 14h.01" stroke-width="2" stroke-linecap="round"/>',
      mouse: '<rect x="6" y="3" width="12" height="18" rx="6" stroke-width="1.8"/><line x1="12" y1="7" x2="12" y2="11" stroke-width="2" stroke-linecap="round"/>',
      category: '<rect x="3" y="3" width="7" height="7" rx="1" stroke-width="1.8"/><rect x="14" y="3" width="7" height="7" rx="1" stroke-width="1.8"/><rect x="14" y="14" width="7" height="7" rx="1" stroke-width="1.8"/><rect x="3" y="14" width="7" height="7" rx="1" stroke-width="1.8"/>',
      draw: '<path d="M12 19l7-7 3 3-7 7-3-3zM18 13l-1.5-1.5M2 22l4-1 12-12-3-3L3 18l-1 4z" stroke-width="1.8" stroke-linejoin="round"/>',
      refresh: '<path d="M21.5 2v6h-6M21.34 15.57a10 10 0 1 1-.57-8.38l5.67-5.19" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"/>',
      bolt: '<polygon points="13 2 3 14 12 14 11 22 21 10 12 10 13 2" fill="currentColor"/>',
      thermostat: '<path d="M14 14.76V3.5a2.5 2.5 0 0 0-5 0v11.26a4.5 4.5 0 1 0 5 0z" stroke-width="1.8"/>',
      playlist_play: '<line x1="4" y1="6" x2="16" y2="6" stroke-width="2" stroke-linecap="round"/><line x1="4" y1="12" x2="14" y2="12" stroke-width="2" stroke-linecap="round"/><line x1="4" y1="18" x2="10" y2="18" stroke-width="2" stroke-linecap="round"/><polygon points="16 13 22 16.5 16 20 16 13" fill="currentColor"/>',
      expand_more: '<polyline points="6 9 12 15 18 9" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"/>',
      inbox: '<polyline points="22 12 16 12 14 15 10 15 8 12 2 12" stroke-width="1.8"/><path d="M5.45 5.11L2 12v6a2 2 0 0 0 2 2h16a2 2 0 0 0 2-2v-6l-3.45-6.89A2 2 0 0 0 16.76 4H7.24a2 2 0 0 0-1.79 1.11z" stroke-width="1.8"/>',
      account_circle: '<circle cx="12" cy="12" r="9" stroke-width="1.8"/><circle cx="12" cy="10" r="3" stroke-width="1.8"/><path d="M6.168 18.849a4 4 0 0 1 3.832-2.849h4a4 4 0 0 1 3.832 2.849" stroke-width="1.8"/>',
      movie_edit: '<path d="M4 4h10v16H4zM14 4l6 6M17 7l3 3M14 20l6-6" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"/>',
      view_timeline: '<rect x="3" y="4" width="18" height="16" rx="2" stroke-width="1.8"/><line x1="7" y1="8" x2="7" y2="12" stroke-width="2" stroke-linecap="round"/><line x1="12" y1="8" x2="12" y2="16" stroke-width="2" stroke-linecap="round"/><line x1="17" y1="12" x2="17" y2="16" stroke-width="2" stroke-linecap="round"/>',
      expand_all: '<polyline points="15 3 21 3 21 9" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"/><polyline points="9 21 3 21 3 15" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"/><polyline points="21 15 21 21 15 21" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"/><polyline points="3 9 3 3 9 3" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"/>',
      first_page: '<line x1="5" y1="4" x2="5" y2="20" stroke-width="2" stroke-linecap="round"/><polyline points="19 18 13 12 19 6" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"/>',
      last_page: '<line x1="19" y1="4" x2="19" y2="20" stroke-width="2" stroke-linecap="round"/><polyline points="5 6 11 12 5 18" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"/>',
      auto_awesome: '<path d="M12 2l2.4 5.6L20 10l-5.6 2.4L12 18l-2.4-5.6L4 10l5.6-2.4L12 2zM19 16l1.2 2.8L23 20l-2.8 1.2L19 24l-1.2-2.8L15 20l2.8-1.2L19 16z" stroke-width="1.5" stroke-linejoin="round"/>',
      lock: '<rect x="3" y="11" width="18" height="11" rx="2" ry="2" stroke-width="1.8"/><path d="M7 11V7a5 5 0 0 1 10 0v4" stroke-width="1.8"/>',
      movie: '<rect x="2" y="4" width="20" height="16" rx="2" stroke-width="1.8"/><line x1="2" y1="9" x2="22" y2="9" stroke-width="1.8"/><line x1="7" y1="4" x2="5" y2="9" stroke-width="1.8"/><line x1="13" y1="4" x2="11" y2="9" stroke-width="1.8"/><line x1="19" y1="4" x2="17" y2="9" stroke-width="1.8"/>',
      graphic_eq: '<line x1="4" y1="10" x2="4" y2="14" stroke-width="2" stroke-linecap="round"/><line x1="8" y1="6" x2="8" y2="18" stroke-width="2" stroke-linecap="round"/><line x1="12" y1="3" x2="12" y2="21" stroke-width="2" stroke-linecap="round"/><line x1="16" y1="7" x2="16" y2="17" stroke-width="2" stroke-linecap="round"/><line x1="20" y1="11" x2="20" y2="13" stroke-width="2" stroke-linecap="round"/>',
      rate_review: '<path d="M20 2H4c-1.1 0-2 .9-2 2v18l4-4h14c1.1 0 2-.9 2-2V4c0-1.1-.9-2-2-2z" stroke-width="1.8"/><path d="M12 11l4-4M8 15h2l5-5-2-2-5 5v2z" stroke-width="1.5"/>',
      chevron_left: '<polyline points="15 18 9 12 15 6" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"/>',
      chevron_right: '<polyline points="9 18 15 12 9 6" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"/>',
      history_edu: '<path d="M4 19.5A2.5 2.5 0 0 1 6.5 17H20M6.5 2H20v20H6.5A2.5 2.5 0 0 1 4 19.5v-15A2.5 2.5 0 0 1 6.5 2z" stroke-width="1.8"/>',
      precision_manufacturing: '<rect x="3" y="14" width="18" height="6" rx="1" stroke-width="1.8"/><path d="M6 14V8a2 2 0 0 1 2-2h8a2 2 0 0 1 2 2v6M12 6v4" stroke-width="1.8"/>'
    };
    const body = svgs[name] || '<circle cx="12" cy="12" r="9" stroke-width="2"/>';
    return `<svg class="inline-block shrink-0 ${extraClass}" width="${size}" height="${size}" viewBox="0 0 24 24" fill="none" stroke="currentColor" aria-hidden="true">${body}</svg>`;
  }

    return {
      ASSET_AUTO_STOP_MS,
      ASSET_POLL_INTERVAL_MS,
      CHAT_OUTPUT_TIMEOUT_BY_TOKEN,
      CHAT_OUTPUT_TOKEN_DEFAULT,
      CHAT_OUTPUT_TOKEN_TIERS,
      DEFAULT_ASSETS_DEMO,
      DEMO_PREVIEW,
      SCRIPT_ARCHITECT_AGENT_ID,
      SCRIPT_ARCHITECT_ROUTE,
      SCRIPT_ASSET_KEY,
      SCRIPT_DIMENSION_LABELS,
      SCRIPT_DURATIONS,
      SCRIPT_GENRES,
      SCRIPT_MODES,
      SCRIPT_PACINGS,
      SCRIPT_REVIEW_DIMENSIONS,
      SCRIPT_REVIEW_KEYS,
      SCRIPT_STYLES,
      STAGES,
      STORYBOARD_DIMENSION_LABELS,
      STORYBOARD_OUTLINE_KEYS,
      STORYBOARD_REVIEW_DIMENSIONS,
      STORYBOARD_REVIEW_KEYS,
      STORYBOARD_REVISION_FIELDS,
      STORYBOARD_SHOT_KEYS,
      VIDEO_CONTEXT_STORAGE_PREFIX,
      WORKSPACE_KEY,
      actionMessage,
      api,
      archiveScriptAsset,
      assetDocumentReady,
      assetSlug,
      assetTypeLabel,
      auraAgentFor,
      auraErrorType,
      auraOperation,
      auraResultSummary,
      auraScope,
      auraTrace,
      checksum,
      classifyAsset,
      contextParams,
      currentPipeline,
      dateTime,
      esc,
      exactKeys,
      iconSvg,
      inlineLoading,
      libraryOptions,
      localData,
      modelOptions,
      modelPicker,
      normalizeStoryboardOutline,
      outlineFields,
      outlineIsReady,
      params,
      parseAssets,
      parseJson,
      parseShots,
      parseVideoScripts,
      pendingAssetImages,
      pendingFor,
      promptDocument,
      promptItem,
      promptMessage,
      promptSource,
      providerPreference,
      q,
      readScriptAssets,
      readWorkspace,
      recoverStageVersionConflict,
      remember,
      requiredChineseText,
      resolveReadyTopbarBus,
      reviewMarkup,
      scriptGenerationContext,
      scriptGenerationSettingsText,
      scriptMode,
      selectedProviderModel,
      selectedVideoModel,
      setPending,
      shotTitle,
      splitSeed,
      stageActions,
      stageFor,
      stageHeading,
      stageLoading,
      stageOutput,
      stagePromptItem,
      stageResultText,
      state,
      statusChip,
      statusClass,
      statusText,
      storyboardRevisionChanged,
      storyboardSource,
      syncAuraScope,
      toast,
      uniqueAssetId,
      videoContext,
      videoPolls,
      videoRequests,
      writeWorkspace
    };
  };
})();
