// API 设置域：共享状态、预设模板与基础请求封装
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

let providers = [];
let providerRevision = null;
let providerSavePending = false;
let savedProvidersJson = '[]';
let selectedId = '';
let activeSpecialPanel = '';
let activeModelTab = 'image';
let lastRenderedProviderId = '';
const providerList = document.getElementById('providerList');
const cliProviderList = document.getElementById('cliProviderList');
const specialProviderList = document.getElementById('specialProviderList');
const libtvSpecialPanel = document.getElementById('libtvSpecialPanel');
const klingSpecialPanel = document.getElementById('klingSpecialPanel');
const liblibSpecialPanel = document.getElementById('liblibSpecialPanel');
const editorTitle = document.getElementById('editorTitle');
const editorSub = document.getElementById('editorSub');
const basicBlockTitle = document.getElementById('basicBlockTitle');
const basicBlockDesc = document.getElementById('basicBlockDesc');
const statusEl = document.getElementById('status');
const nameInput = document.getElementById('nameInput');
const idInput = document.getElementById('idInput');
const baseInput = document.getElementById('baseInput');
const protocolInput = document.getElementById('protocolInput');
const imageRequestModeInput = document.getElementById('imageRequestModeInput');
const imageEditRouteInput = document.getElementById('imageEditRouteInput');
const advancedProtocolSection = document.getElementById('advancedProtocolSection');
const advancedConfigBadge = document.getElementById('advancedConfigBadge');
const imageGenEndpointInput = document.getElementById('imageGenEndpointInput');
const imageEditEndpointInput = document.getElementById('imageEditEndpointInput');
const providerPresetOverlay = document.getElementById('providerPresetOverlay');
const providerPresetGrid = document.getElementById('providerPresetGrid');
const ENDPOINT_PATH_RE = /^(\/[^?#:\s\x00-\x1f]{0,255})?$/;
const providerRuntimeStatus = {};
const modelSearchByKind = { image: '', chat: '', video: '', audio: '' };
const modelSelectedIndices = { image: new Set(), chat: new Set(), video: new Set(), audio: new Set() };
const PROVIDER_PRESET_TEMPLATES = Object.freeze([
    { key: 'openai', idPrefix: 'openai', name: 'OpenAI', protocol: 'openai', base_url: 'https://api.openai.com/v1', image_request_mode: 'openai', video_protocol: null, desc: '官方 GPT / o 系列聊天与 gpt-image 生图' },
    { key: 'gemini', idPrefix: 'gemini', name: 'Google Gemini', protocol: 'gemini', base_url: 'https://generativelanguage.googleapis.com', image_request_mode: 'openai', video_protocol: null, desc: 'Gemini 原生协议对话、生图与视频能力' },
    { key: 'newapi', idPrefix: 'new-api', name: 'New API / 中转站', protocol: 'openai', base_url: 'https://api.example.com/v1', image_request_mode: 'newapi-sync-image', video_protocol: 'newapi_video', desc: 'OpenAI 兼容聚合中转，预设同步生图与视频接口' },
    { key: 'openrouter', idPrefix: 'openrouter', name: 'OpenRouter', protocol: 'openai', base_url: 'https://openrouter.ai/api/v1', image_request_mode: 'openai', video_protocol: null, desc: '多厂商统一路由网关（OpenAI 兼容）' },
    { key: 'siliconflow', idPrefix: 'siliconflow', name: '硅基流动 SiliconFlow', protocol: 'openai', base_url: 'https://api.siliconflow.cn/v1', image_request_mode: 'openai', video_protocol: null, desc: '国内高速开源模型推理（DeepSeek / Qwen / FLUX）' },
    { key: 'volcengine', fixedId: 'volcengine', idPrefix: 'volcengine', name: '火山方舟', protocol: 'volcengine', base_url: 'https://ark.cn-beijing.volces.com/api/v3', image_request_mode: 'openai', video_protocol: null, desc: '火山引擎方舟 Ark 与 Seedance 视频生成' },
    { key: 'modelscope', fixedId: 'modelscope', idPrefix: 'modelscope', name: 'ModelScope', protocol: 'openai', base_url: 'https://api-inference.modelscope.cn/v1', image_request_mode: 'openai', video_protocol: null, desc: '魔搭推理 API 与内置生图 / LoRA 生态' },
    { key: 'kling', idPrefix: 'kling', name: '可灵 CLI', protocol: 'kling', base_url: '', image_request_mode: 'openai', video_protocol: 'kling_cli', cli_profile_id: 'default', desc: '本机可灵 CLI 多账户视频生成（无需 API Key，消耗灵感值）' },
    { key: 'libtv', idPrefix: 'libtv', name: 'LibTV CLI', protocol: 'libtv', base_url: '', image_request_mode: 'openai', video_protocol: 'libtv_cli', cli_profile_id: 'default', desc: '通过本机 LibTV CLI 账户生成视频（支持多账户档案绑定，消耗积分）' },
    { key: 'custom', idPrefix: 'custom-api', name: '自定义 API', protocol: 'openai', base_url: '', image_request_mode: 'openai', video_protocol: null, desc: '空白草稿，自由填写请求地址、协议与模型' },
]);
function resetModelManageState(){
    ['image', 'chat', 'video', 'audio'].forEach(kind => {
        modelSearchByKind[kind] = '';
        modelSelectedIndices[kind].clear();
        const searchInput = document.querySelector(`[data-model-search="${kind}"]`);
        if(searchInput) searchInput.value = '';
    });
}
function setProviderRuntimeStatus(key, state, label){
    if(!key) return;
    providerRuntimeStatus[key] = { state: state || 'idle', label: String(label || '') };
}
function updateCliSidebarStatus(key){
    if(!cliProviderList || !key) return;
    const selector = key === 'libtv'
        ? '[data-special-panel="libtv"]'
        : `[data-cli-kind="${key}"]`;
    const card = cliProviderList.querySelector(selector);
    if(!card) return;
    const runtime = providerRuntimeStatus[key];
    card.classList.remove('is-probe-ok', 'is-probe-warn', 'is-probe-error');
    let statusTitle = key === 'libtv' ? '未检测' : '已启用';
    if(runtime?.state === 'ok'){ card.classList.add('is-probe-ok'); statusTitle = runtime.label || '已就绪'; }
    else if(runtime?.state === 'error'){ card.classList.add('is-probe-error'); statusTitle = runtime.label || '状态异常'; }
    else if(runtime?.state === 'warn'){ card.classList.add('is-probe-warn'); statusTitle = runtime.label || '待检查'; }
    const meta = card.querySelector('.provider-meta');
    if(meta && runtime?.label){
        meta.textContent = key === 'libtv' ? `服务器本机工具 · ${runtime.label}` : `CLI · ${runtime.label}`;
    }
    const dot = card.querySelector('.provider-status-dot');
    if(dot){
        dot.setAttribute('title', statusTitle);
        dot.setAttribute('aria-label', statusTitle);
    }
}
function handleAccessibleActionKey(event, fn){
    if(event.key === 'Enter' || event.key === ' '){
        event.preventDefault();
        fn();
    }
}
const keyInput = document.getElementById('keyInput');
const keyHint = document.getElementById('keyHint');
const volcArkKeyHint = document.getElementById('volcArkKeyHint');
const volcAkInput = document.getElementById('volcAkInput');
const volcSkInput = document.getElementById('volcSkInput');
const volcAssetKeyHint = document.getElementById('volcAssetKeyHint');
const volcProjectInput = document.getElementById('volcProjectInput');
const volcRegionInput = document.getElementById('volcRegionInput');
const jimengCliPanel = document.getElementById('jimengCliPanel');
const jimengCliStatus = document.getElementById('jimengCliStatus');
const jimengCredit = document.getElementById('jimengCredit');
const jimengLoginBox = document.getElementById('jimengLoginBox');
const jimengHelpOverlay = document.getElementById('jimengHelpOverlay');
const jimengHelpCommand = document.getElementById('jimengHelpCommand');
const jimengHelpOutput = document.getElementById('jimengHelpOutput');
const codexCliPanel = document.getElementById('codexCliPanel');
const codexCliStatus = document.getElementById('codexCliStatus');
const codexCliInfo = document.getElementById('codexPathInfo');
const codexLoginInfo = document.getElementById('codexLoginInfo');
const codexHelpOverlay = document.getElementById('codexHelpOverlay');
const codexHelpCommand = document.getElementById('codexHelpCommand');
const codexHelpOutput = document.getElementById('codexHelpOutput');
const geminiCliPanel = document.getElementById('geminiCliPanel');
const geminiCliStatus = document.getElementById('geminiCliStatus');
const geminiCliInfo = document.getElementById('geminiCliInfo');
const geminiCliHelpOverlay = document.getElementById('geminiCliHelpOverlay');
const geminiCliHelpCommand = document.getElementById('geminiCliHelpCommand');
const geminiCliHelpOutput = document.getElementById('geminiCliHelpOutput');
const settingsContent = document.getElementById('settingsContent');
const imageModelList = document.getElementById('imageModelList');
const chatModelList = document.getElementById('chatModelList');
const videoModelList = document.getElementById('videoModelList');
const audioModelBlock = document.getElementById('audioModelBlock');
const audioModelList = document.getElementById('audioModelList');
const videoProtocolInput = document.getElementById('videoProtocolInput');
const libtvCliProfileField = document.getElementById('libtvCliProfileField');
const cliProfileInput = document.getElementById('cliProfileInput');
const cliProfileHint = document.getElementById('cliProfileHint');
let libtvProviderProfileGen = 0;
let libtvModelFetchGen = 0;
let libtvProfileForbidden = false;
const msLoraBlock = document.getElementById('msLoraBlock');
const msLoraList = document.getElementById('msLoraList');
const VOLCENGINE_DEFAULT_BASE_URL = 'https://ark.cn-beijing.volces.com/api/v3';
const VOLCENGINE_DEFAULT_PROJECT_NAME = 'default';
const VOLCENGINE_DEFAULT_REGION = 'cn-beijing';
const MS_BUILTIN_IMAGE_MODELS = [
    'Tongyi-MAI/Z-Image-Turbo',
    'Qwen/Qwen-Image-2512',
    'Qwen/Qwen-Image-Edit-2511',
    'black-forest-labs/FLUX.2-klein-9B'
];
const MS_DEFAULT_BASE_URL = 'https://api-inference.modelscope.cn/v1';
const EXAMPLE_BASE_URL = 'https://api.example.com/v1';
const JIMENG_DEFAULT_IMAGE_MODELS = ['5.0Pro', '5.0', '4.7', '4.6', '4.5', '4.1', '4.0', '3.1', '3.0'];
const JIMENG_DEFAULT_VIDEO_MODELS = ['seedance2.0fast_vip', 'seedance2.0_vip', 'seedance2.0', 'seedance2.0fast', 'seedance2.0mini'];
const JIMENG_LEGACY_IMAGE_MODELS = new Set(['jimeng-image-2k', 'jimeng-image-4k']);
const JIMENG_LEGACY_VIDEO_MODELS = new Set(['jimeng-video-720p', 'jimeng-video-1080p']);
const CODEX_DEFAULT_IMAGE_MODELS = ['gpt-image-2'];
const CODEX_DEFAULT_CHAT_MODELS = ['gpt-5.5'];
const GEMINI_CLI_DEFAULT_IMAGE_MODELS = ['auto'];
const GEMINI_CLI_DEFAULT_CHAT_MODELS = ['auto'];
const CLI_PROTOCOLS = new Set(['jimeng', 'kling', 'codex', 'gemini-cli', 'libtv']);
let klingProviderProfileGen = 0;
let klingProviderModelsGen = 0;
let klingProviderProfileAbort = null;
let klingProviderModelsAbort = null;
function klingProviderInvalidateInFlight(){
    klingProviderProfileGen += 1;
    klingProviderModelsGen += 1;
    if(klingProviderProfileAbort){
        try { klingProviderProfileAbort.abort(); } catch(_) {}
        klingProviderProfileAbort = null;
    }
    if(klingProviderModelsAbort){
        try { klingProviderModelsAbort.abort(); } catch(_) {}
        klingProviderModelsAbort = null; providerProbePending = false;
    }
}
const MODEL_LIST_KEYS = Object.freeze(['image_models', 'video_models', 'audio_models', 'chat_models']);
function modelListKey(kind){
    const value = String(kind || '');
    if(MODEL_LIST_KEYS.includes(value)) return value;
    if(value === 'image') return 'image_models';
    if(value === 'video') return 'video_models';
    if(value === 'audio') return 'audio_models';
    return 'chat_models';
}
function modelKindLabel(kind){
    const key = modelListKey(kind);
    if(key === 'image_models') return tr('api.modelKindImage');
    if(key === 'video_models') return tr('api.modelKindVideo');
    if(key === 'audio_models') return '音频';
    return tr('api.modelKindChat');
}
// 空模型校验错误按「平台 ID + 模型列表键」维护，不记裸行索引，避免删除前置行后错位。
let modelRowErrors = new Set();
function modelRowErrorKey(providerId, key){ return `${String(providerId || '')}::${key}`; }
function hasModelRowError(item, key){ return modelRowErrors.has(modelRowErrorKey(item?.id, key)); }
function listHasEmptyModel(item, key){
    return (Array.isArray(item?.[key]) ? item[key] : []).some(model => !String(model || '').trim());
}
function pruneModelRowError(item, key){
    if(!item) return;
    if(!listHasEmptyModel(item, key)) modelRowErrors.delete(modelRowErrorKey(item.id, key));
}
function clearModelRowError(item, key){
    if(!item) return;
    modelRowErrors.delete(modelRowErrorKey(item.id, key));
}
function clearAllModelRowErrors(){ modelRowErrors.clear(); }
function discoverCli(provider, fallbackMessage){
    return requestJson(`/api/cli/discovery/${provider}`, undefined, fallbackMessage);
}
function probeCli(provider, fallbackMessage){
    return requestJson(`/api/cli/probe/${provider}`, {method:'POST'}, fallbackMessage);
}
async function discoverLibtv(){
    const status = document.getElementById('libtvDiscoveryStatus');
    status.textContent = '检测服务器路径中…';
    try{
        const {data} = await discoverCli('libtv', '检测 LibTV 路径失败');
        const installed = Boolean(data.installed);
        status.textContent = `${installed ? '服务器路径已发现' : '服务器路径未发现'}；版本和登录状态未知。`;
        setProviderRuntimeStatus('libtv', installed ? 'ok' : 'warn', installed ? '已发现路径' : '未发现路径');
    }catch(error){
        status.textContent = '服务器路径检测失败；版本和登录状态未知。';
        setProviderRuntimeStatus('libtv', 'error', '检测失败');
    }
    updateCliSidebarStatus('libtv');
}
function renderLiblibCredentials(){
    const item = providers.find(entry => entry.id === 'liblibai');
    const status = document.getElementById('liblibCredentialStatus');
    if(status){
        status.textContent = item?.has_liblib_access_key && item?.has_liblib_secret_key
            ? '已保存，未验证' : (item?.has_liblib_access_key || item?.has_liblib_secret_key ? '密钥不完整，未验证' : '未配置');
    }
    renderSpecialSidebar();
}
async function saveLiblibKeys(clear){
    const access = document.getElementById('liblibAccessKey');
    const secret = document.getElementById('liblibSecretKey');
    if(!Number.isInteger(providerRevision)) { setStatus('请先重新加载平台设置', 'error'); return; }
    if(!clear && location.protocol !== 'https:' && !['localhost', '127.0.0.1', '[::1]'].includes(location.hostname)) {
        setStatus('远程提交 LiblibAI 密钥需要 HTTPS', 'error'); return;
    }
    if(hasUnsavedChanges()) { setStatus('请先保存或放弃其他平台的修改', 'error'); return; }
    if(!clear && !access.value.trim() && !secret.value.trim()) { setStatus('请输入需要保存的密钥', 'error'); return; }
    if(clear && !window.confirm('清除服务器保存的 LiblibAI 密钥？')) return;
    let item = providers.find(entry => entry.id === 'liblibai');
    const created = !item;
    if(!item){
        if(clear) return;
        item = {id:'liblibai', name:'LiblibAI', base_url:'', protocol:'openai', enabled:false,
            image_models:[], chat_models:[], video_models:[]};
        providers.push(item);
    }
    item.liblib_access_key = clear ? undefined : access.value.trim() || undefined;
    item.liblib_secret_key = clear ? undefined : secret.value.trim() || undefined;
    item._clearLiblibAccessKey = clear;
    item._clearLiblibSecretKey = clear;
    const saved = await saveProviders();
    if(saved){ access.value = ''; secret.value = ''; renderLiblibCredentials(); }
    else{
        delete item.liblib_access_key; delete item.liblib_secret_key;
        delete item._clearLiblibAccessKey; delete item._clearLiblibSecretKey;
        if(created) providers = providers.filter(entry => entry !== item);
    }
}
const API_PROTOCOLS = ['openai', 'apimart', 'gemini', 'grok', 'volcengine', 'jimeng', 'kling', 'codex', 'gemini-cli', 'libtv'];
const CLI_PROVIDER_PRESETS = {
    jimeng:{id:'jimeng', name:'即梦 CLI', protocol:'jimeng'},
    codex:{id:'codex', name:'GPT CLI', protocol:'codex'},
    'gemini-cli':{id:'gemini-cli', name:'Gemini / Antigravity CLI', protocol:'gemini-cli'}
};
function mergeCliDefaultModels(existing, defaults, shouldDrop){
    const rows = [];
    const seen = new Set();
    (Array.isArray(existing) ? existing : []).forEach(model => {
        const name = String(model || '').trim();
        if(shouldDrop && shouldDrop(name)) return;
        if(name){
            if(seen.has(name)) return;
            seen.add(name);
        }
        // 保留空行（name 为空）与用户自定义行，不再用 unique() 静默丢弃空串。
        rows.push(model);
    });
    defaults.forEach(model => {
        if(seen.has(model)) return;
        seen.add(model);
        rows.push(model);
    });
    return rows;
}
function applyCliProtocolFields(item, protocol){
    if(!item) return;
    const value = String(protocol || item.protocol || '').toLowerCase();
    if(!CLI_PROTOCOLS.has(value)) return;
    item.base_url = '';
    item.protocol = value;
    if(value === 'jimeng' && !item.video_protocol) item.video_protocol = 'jimeng_cli';
    if(value === 'kling'){
        if(!item.video_protocol) item.video_protocol = 'kling_cli';
        if(!item.cli_profile_id) item.cli_profile_id = 'default';
    }
    if(value === 'libtv'){
        if(!item.video_protocol) item.video_protocol = 'libtv_cli';
        if(!item.cli_profile_id) item.cli_profile_id = 'default';
    }
}
function applyCliProtocolDefaults(item, protocol){
    if(!item) return;
    const value = String(protocol || item.protocol || '').toLowerCase();
    applyCliProtocolFields(item, value);
    if(value === 'jimeng'){
        item.image_models = mergeCliDefaultModels(item.image_models, JIMENG_DEFAULT_IMAGE_MODELS, name => JIMENG_LEGACY_IMAGE_MODELS.has(name));
        item.video_models = mergeCliDefaultModels(item.video_models, JIMENG_DEFAULT_VIDEO_MODELS, name => JIMENG_LEGACY_VIDEO_MODELS.has(name));
        item.chat_models = mergeCliDefaultModels(item.chat_models, [], null);
    } else if(value === 'codex'){
        item.image_models = mergeCliDefaultModels(item.image_models, CODEX_DEFAULT_IMAGE_MODELS, name => name.toLowerCase() === '$imagegen');
        item.chat_models = mergeCliDefaultModels(item.chat_models, CODEX_DEFAULT_CHAT_MODELS, null);
        item.video_models = [];
    } else if(value === 'gemini-cli'){
        item.image_models = mergeCliDefaultModels(item.image_models, GEMINI_CLI_DEFAULT_IMAGE_MODELS, null);
        item.chat_models = mergeCliDefaultModels(item.chat_models, GEMINI_CLI_DEFAULT_CHAT_MODELS, null);
        item.video_models = [];
    }
}
let providerDragId = '';

// 统一「无后端时显式降级」（用户 2026-09-21 裁决第 3 项）。
// 与 http-transport.js / workspace-common.js 同源：仅当 404 / 501 且响应**不含标准错误包**（对象型 detail）时判定「未接入」；
// 503 单独归类「服务暂不可用」；已实现接口的真实业务 404 原样透传。
const NOT_INTEGRATED_MESSAGE = '该功能尚未接入后端（未纳入当前切片）';
const SERVICE_UNAVAILABLE_MESSAGE = '后端服务暂时不可用，请稍后重试';
function degradationKind(status, data){
    const shared = window.GWDegradation;
    if(shared && typeof shared.statusKind === 'function') return shared.statusKind(status, data && data.detail);
    if(status === 503) return 'service_unavailable';
    if(status !== 404 && status !== 501) return '';
    const detail = data && data.detail;
    if(detail && typeof detail === 'object') return '';
    if(typeof detail === 'string' && detail.trim() && !/^(not found|not implemented)$/i.test(detail.trim())) return '';
    return 'not_integrated';
}
function degradationMessage(data, fallbackMessage){
    const detail = data && data.detail;
    if(detail && typeof detail === 'object') return detail.message || detail.msg || JSON.stringify(detail);
    return detail || (data && (data.error || data.message)) || fallbackMessage || '请求失败';
}
async function requestJson(url, options, fallbackMessage, {allowStatuses = []} = {}){
    const response = await (typeof window !== 'undefined' && window.GW?.apiFetch ? window.GW.apiFetch : fetch)(url, options);
    const data = await response.json().catch(() => ({}));
    if(!response.ok && !allowStatuses.includes(response.status)){
        const kind = degradationKind(response.status, data);
        const error = new Error(kind === 'not_integrated'
            ? `${NOT_INTEGRATED_MESSAGE}（HTTP ${response.status}）`
            : (kind === 'service_unavailable'
                ? `${SERVICE_UNAVAILABLE_MESSAGE}（HTTP ${response.status}）`
                : degradationMessage(data, fallbackMessage)));
        error.name = kind === 'not_integrated' ? 'NotIntegratedError'
            : (kind === 'service_unavailable' ? 'ServiceUnavailableError' : 'Error');
        error.code = kind === 'not_integrated' ? 'NOT_INTEGRATED'
            : (kind === 'service_unavailable' ? 'SERVICE_UNAVAILABLE' : (data?.detail?.code || 'REQUEST_FAILED'));
        error.unavailable = kind === 'not_integrated';
        error.retryable = kind === 'service_unavailable';
        error.status = response.status;
        error.data = data;
        throw error;
    }
    return {response, data};
}
