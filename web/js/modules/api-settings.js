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
// category: 'allround'（全能）| 'value'（性价比）| 'free'（免费），推荐面板按分组分节展示
function refreshIcons(){ if(window.lucide) lucide.createIcons(); }
function tr(key){ return window.StudioI18n ? window.StudioI18n.t(key) : key; }
function trf(key, vars={}){
    let text = tr(key);
    Object.entries(vars).forEach(([name, value]) => {
        text = text.replaceAll(`{${name}}`, String(value ?? ''));
    });
    return text;
}
function setStatus(text, kind='info'){
    statusEl.textContent = text || '';
    statusEl.dataset.kind = kind;
}
function updateDirtyState(){
    const dirty = providerRevision !== null && !providerSavePending && hasUnsavedChanges();
    document.querySelectorAll('.api-page-save-btn').forEach(btn => btn.classList.toggle('is-dirty', dirty));
    if(settingsApiToolbar){
        settingsApiToolbar.querySelectorAll('.api-page-save-btn').forEach(btn => btn.classList.toggle('is-dirty', dirty));
    }
}
function rememberSavedProviders(){
    syncEditor();
    savedProvidersJson = JSON.stringify(providers);
    updateDirtyState();
}
function hasUnsavedChanges(){
    if(providerRevision === null) return false;
    if(providerSavePending) return true;
    syncEditor();
    return JSON.stringify(providers) !== savedProvidersJson;
}
function confirmLeaveEditor(){
    if(providerSavePending){ setStatus(tr('api.waitForSave'), 'warning'); return false; }
    if(!hasUnsavedChanges()) return true;
    if(!window.confirm(tr('api.discardChanges'))) return false;
    providers = JSON.parse(savedProvidersJson);
    clearAllModelRowErrors();
    selectedId = providers.some(item => item.id === selectedId) ? selectedId : (providers[0]?.id || '');
    renderEditor();
    return true;
}
function validateEditor(){
    const item = provider();
    const error = document.getElementById('baseError');
    if(error) error.textContent = '';
    baseInput.removeAttribute('aria-invalid');
    const genErr = document.getElementById('imageGenEndpointError');
    const editErr = document.getElementById('imageEditEndpointError');
    if(genErr) genErr.textContent = '';
    if(editErr) editErr.textContent = '';
    imageGenEndpointInput?.removeAttribute('aria-invalid');
    imageEditEndpointInput?.removeAttribute('aria-invalid');
    if(!item || CLI_PROTOCOLS.has(item.protocol)) return true;
    if(baseInput.value.trim()){
        try {
            const value = baseInput.value.trim();
            const url = new URL(value);
            if(!/^https?:\/\//i.test(value) || !url.hostname || url.username || url.password || url.search || url.hash) throw new Error();
        } catch(_) {
            baseInput.setAttribute('aria-invalid', 'true');
            if(error) error.textContent = tr('api.invalidUrl');
            setStatus(tr('api.fixFields'), 'error');
            baseInput.focus();
            return false;
        }
    }
    if(advancedProtocolSection && !advancedProtocolSection.hidden){
        for(const [input, errEl] of [[imageGenEndpointInput, genErr], [imageEditEndpointInput, editErr]]){
            if(!input) continue;
            const pathVal = input.value.trim();
            if(pathVal && !ENDPOINT_PATH_RE.test(pathVal)){
                advancedProtocolSection.open = true;
                input.setAttribute('aria-invalid', 'true');
                if(errEl) errEl.textContent = tr('api.invalidEndpointPath');
                setStatus(tr('api.fixFields'), 'error');
                input.focus();
                return false;
            }
        }
    }
    return true;
}
function checkAutofillReview(){
    const inputs = [nameInput, baseInput, keyInput, volcAkInput, volcSkInput];
    const autofilled = inputs.some(input => input?.offsetParent !== null && input
        && (input.matches(':-webkit-autofill') || getComputedStyle(input).boxShadow.includes('100px')));
    const review = document.getElementById('autofillReview');
    const ack = document.getElementById('autofillAck');
    if(!autofilled){ review.hidden = true; return true; }
    review.hidden = false;
    if(ack.checked) return true;
    setStatus(tr('api.autofillUnconfirmed'), 'warning');
    ack.focus();
    return false;
}
// 显式降级判定：命中未接入 / 不可用时不得退回泛泛的「失败」文案。
function degradationLabel(error, fallback){
    if(error && error.code === 'NOT_INTEGRATED') return NOT_INTEGRATED_MESSAGE;
    if(error && error.code === 'SERVICE_UNAVAILABLE') return SERVICE_UNAVAILABLE_MESSAGE;
    return fallback;
}
let studioApiBroadcastChannel = null;
let studioApiBroadcastTimer = 0;
let studioApiBroadcastTypes = new Set();
const studioApiBroadcastSource = `api-settings-${Date.now()}-${Math.random().toString(36).slice(2)}`;
function emitStudioApiChange(type){
    const message = { type, updated_at:Date.now(), source:studioApiBroadcastSource };
    try {
        studioApiBroadcastChannel = studioApiBroadcastChannel || new BroadcastChannel('studio-api');
        studioApiBroadcastChannel.postMessage(message);
    } catch(e) {}
    try { window.parent?.postMessage(message, '*'); } catch(e) {}
    if(window.top && window.top !== window.parent) {
        try { window.top.postMessage(message, '*'); } catch(e) {}
    }
}
function broadcastStudioApiChange(type='providers-changed'){
    studioApiBroadcastTypes.add(type);
    if(studioApiBroadcastTimer) clearTimeout(studioApiBroadcastTimer);
    studioApiBroadcastTimer = setTimeout(() => {
        const types = Array.from(studioApiBroadcastTypes);
        studioApiBroadcastTypes.clear();
        studioApiBroadcastTimer = 0;
        types.forEach(emitStudioApiChange);
    }, 120);
}
function normalizeId(value){
    return String(value || '').trim().toLowerCase().replace(/[^a-z0-9_-]/g, '-').replace(/^-+|-+$/g, '').replace(/-+/g, '-').slice(0, 40);
}
// 平台凭据按稳定ID加密保存；改名不改变凭据归属。
function deriveIdFromName(name, existingId){
    if(existingId) return existingId;
    let id = normalizeId(name);
    if(!id){
        id = 'api-' + Math.random().toString(36).slice(2, 8);
    }
    let candidate = id, i = 2;
    while(providers.some(p => p.id === candidate)){
        candidate = `${id}-${i++}`;
    }
    return candidate;
}
function updateIdPreview(){
    const item = provider();
    if(!item) return;
    const isBuiltin = item.id === 'comfly' || item.id === 'modelscope' || item.id === 'volcengine' || item.id === 'jimeng';
    const idPreview = document.getElementById('idPreview');
    if(!idPreview) return;
    if(isBuiltin){
        idPreview.textContent = item.id;
        return;
    }
    idPreview.textContent = deriveIdFromName(nameInput.value, item.id);
}
function provider(){
    return visibleProviders().find(item => item.id === selectedId) || visibleProviders()[0];
}
function isProviderTemporarilyHidden(item){
    return item.id === 'liblibai';
}
function visibleProviders(){
    return (providers || []).filter(item => !isProviderTemporarilyHidden(item));
}
function isFixedProvider(itemOrId){
    const id = typeof itemOrId === 'string' ? itemOrId : itemOrId?.id;
    // 即梦 CLI 不再是固定平台：可删除、可排序，未添加则不存在。
    return id === 'modelscope' || id === 'volcengine';
}
function unique(values){
    const seen = new Set();
    return values.map(v => String(v || '').trim()).filter(v => v && !seen.has(v) && seen.add(v));
}
function workflowNodeTitle(node){
    return (node?._meta?.title || node?.class_type || node?._class || node?.type || 'Node').toString();
}
function workflowNodeClass(node){
    return (node?.class_type || node?._class || node?.type || '').toString();
}
function workflowNodeCategory(node){
    const text = `${workflowNodeTitle(node)} ${workflowNodeClass(node)}`.toLowerCase();
    if(/text|prompt|clip/.test(text)) return 'prompt';
    if(/lora/.test(text)) return 'lora';
    if(/ksampler|k sampler|sampler|scheduler|guid|cfg/.test(text)) return 'sampler';
    if(/video|movie|mp4|webm|frame/.test(text)) return 'video';
    if(/audio|sound|voice|music|wav|mp3/.test(text)) return 'audio';
    if(/image|mask|resize|scale|crop|photo|picture|preview|save/.test(text)) return 'image';
    return 'misc';
}
function volcengineArkKeyHintText(item){
    return item?.has_key ? '方舟 API Key 已加密保存。' : '还没有保存方舟 API Key。';
}
function volcengineAssetKeyHintText(item){
    const ak = item?.has_volcengine_access_key ? 'AK 已加密保存' : 'AK 未保存';
    const sk = item?.has_volcengine_secret_key ? 'SK 已加密保存' : 'SK 未保存';
    return `${ak} · ${sk}`;
}
function isApimartProviderContext(item){
    const baseUrl = String(baseInput?.value || item?.base_url || '').trim().toLowerCase();
    return baseUrl.includes('apimart.ai');
}
function updateApimartDomesticHint(item=provider()){
    const hasKey = Boolean(item?.has_key || (keyInput?.value || '').trim());
    document.body.classList.toggle('show-apimart-domestic-hint', Boolean(isApimartProviderContext(item) && hasKey));
}
function normalizeProviderBaseInput(){
    const protocol = String(protocolInput?.value || provider()?.protocol || 'openai');
    const value = String(baseInput?.value || '').trim();
    if(!value || !['openai', 'apimart', 'grok'].includes(protocol)) return value;
    try {
        const url = new URL(value);
        if(!['http:', 'https:'].includes(url.protocol) || url.username || url.password || url.search || url.hash) return value;
        let path = url.pathname.replace(/\/+$/, '');
        if(!path.split('/').includes('v1')) path += '/v1';
        url.pathname = path;
        baseInput.value = url.href;
    } catch(_) { return value; }
    return baseInput.value;
}
function syncEditor(){
    const item = provider();
    if(!item) return;
    const oldId = item.id;
    const isBuiltin = item.id === 'comfly' || item.id === 'modelscope' || item.id === 'volcengine' || item.id === 'jimeng';
    // 内置和自定义平台的 ID 都保持稳定；新建时若没有 ID 才生成一次。
    const nextId = isBuiltin ? item.id : deriveIdFromName(nameInput.value, item.id);
    item.id = nextId;
    if(oldId !== item.id) selectedId = item.id;
    item.name = nameInput.value.trim() || item.id;
    const isCliItem = CLI_PROTOCOLS.has(String(item.protocol || '').toLowerCase());
    const selectedProtocol = isCliItem
        ? String(item.protocol).toLowerCase()
        : item.id === 'modelscope'
        ? 'openai'
        : item.id === 'volcengine'
        ? 'volcengine'
        : (protocolInput?.value || 'openai');
    item.base_url = CLI_PROTOCOLS.has(selectedProtocol) ? '' : normalizeProviderBaseInput();
    // 固定平台不从协议下拉读取
    item.protocol = selectedProtocol;
    item.video_protocol = (videoProtocolInput?.value === 'newapi_video' || videoProtocolInput?.value === 'jimeng_cli' || videoProtocolInput?.value === 'kling_cli' || videoProtocolInput?.value === 'libtv_cli')
        ? videoProtocolInput.value
        : null;
    const cliProfileIdInput = document.getElementById('cliProfileIdInput');
    if(selectedProtocol === 'kling'){
        item.cli_profile_id = String(cliProfileIdInput?.value || item.cli_profile_id || 'default').trim() || 'default';
    } else if(selectedProtocol === 'libtv'){
        item.cli_profile_id = String(cliProfileInput?.value || item.cli_profile_id || 'default').trim() || 'default';
    } else {
        item.cli_profile_id = 'default';
    }
    item.image_request_mode = normalizeImageRequestMode(
        item.id === 'modelscope' || item.id === 'volcengine' || CLI_PROTOCOLS.has(selectedProtocol)
            ? 'openai'
            : (imageRequestModeInput?.value || item.image_request_mode)
    );
    item.image_edit_route = normalizeImageEditRoute(
        item.id === 'modelscope' || item.id === 'volcengine' || CLI_PROTOCOLS.has(selectedProtocol)
            ? 'general'
            : (imageEditRouteInput?.value || item.image_edit_route)
    );
    const supportsAdvancedEndpoints = item.id !== 'modelscope' && item.id !== 'volcengine' && !CLI_PROTOCOLS.has(selectedProtocol);
    item.image_generation_endpoint = supportsAdvancedEndpoints ? (imageGenEndpointInput?.value.trim() || '') : '';
    item.image_edit_endpoint = supportsAdvancedEndpoints ? (imageEditEndpointInput?.value.trim() || '') : '';
    const key = keyInput.value.trim();
    if(key){ item.api_key = key; delete item._clearKey; }
    else delete item.api_key;
    if(item.id === 'volcengine'){
        const ak = volcAkInput?.value.trim() || '';
        const sk = volcSkInput?.value.trim() || '';
        if(ak){ item.volcengine_access_key_id = ak; delete item._clearVolcengineAccessKey; }
        else delete item.volcengine_access_key_id;
        if(sk){ item.volcengine_secret_access_key = sk; delete item._clearVolcengineSecretKey; }
        else delete item.volcengine_secret_access_key;
        item.volcengine_project_name = (volcProjectInput?.value.trim() || VOLCENGINE_DEFAULT_PROJECT_NAME);
        item.volcengine_region = (volcRegionInput?.value.trim() || VOLCENGINE_DEFAULT_REGION);
    }
}
function updateProtocolFromInput(){
    const item = provider();
    if(!item || !protocolInput || item.id === 'modelscope' || item.id === 'volcengine') return;
    const value = String(protocolInput.value || 'openai').toLowerCase();
    item.protocol = API_PROTOCOLS.includes(value) ? value : 'openai';
    if(CLI_PROTOCOLS.has(item.protocol)) item.base_url = '';
    applyCliProtocolFields(item, item.protocol);
    // 切协议清空校验错误标记，内存中的空行保留，下次保存由 validateModelRows 拦截。
    clearAllModelRowErrors();
    document.body.classList.toggle('show-jimeng', item.protocol === 'jimeng');
    document.body.classList.toggle('show-kling', item.protocol === 'kling');
    document.body.classList.toggle('show-codex', item.protocol === 'codex');
    document.body.classList.toggle('show-gemini-cli', item.protocol === 'gemini-cli');
    document.body.classList.toggle('show-libtv', item.protocol === 'libtv');
    clearVerifyResult();
    // 协议会改变整个表单（如即梦 CLI 账户面板、默认模型、Key 占位）。renderEditor 是唯一切换这些的入口，
    // 这里复跑一次让面板立即出现；保存并恢复 Key 输入框，避免已填写的 Key 被 renderEditor 清空。
    const savedKey = keyInput ? keyInput.value : '';
    renderEditor();
    if(keyInput) keyInput.value = savedKey;
    updateApimartDomesticHint(item);
}
function isVolcengineProvider(item){
    return String(item?.protocol || '').toLowerCase() === 'volcengine';
}
function readFileAsDataUrl(file){
    return new Promise((resolve, reject) => {
        const reader = new FileReader();
        reader.onload = () => resolve(String(reader.result || ''));
        reader.onerror = () => reject(reader.error || new Error('读取图片失败'));
        reader.readAsDataURL(file);
    });
}
function loadImageForThumbnail(src){
    return new Promise((resolve, reject) => {
        const img = new Image();
        img.onload = () => resolve(img);
        img.onerror = () => reject(new Error('图片解析失败'));
        img.src = src;
    });
}
function sortedProviders(){
    const order = ['modelscope', 'volcengine'];
    return visibleProviders().sort((a, b) => {
        const ai = order.indexOf(a.id);
        const bi = order.indexOf(b.id);
        if(ai === -1 && bi === -1) return 0;
        if(ai === -1) return 1;
        if(bi === -1) return -1;
        return ai - bi;
    });
}
function providerDragAttrs(item){
    if(isFixedProvider(item)) return '';
    const id = escapeAttr(item.id);
    return ` draggable="true" data-provider-id="${id}" ondragstart="handleProviderDragStart(event,'${id}')" ondragover="handleProviderDragOver(event,'${id}')" ondrop="handleProviderDrop(event,'${id}')" ondragend="handleProviderDragEnd()"`;
}
function renderCliSidebar(){
    if(!cliProviderList) return;
    const cliDefs = [
        {kind:'jimeng', name:'即梦 CLI', icon:'image'},
        {kind:'codex', name:'GPT CLI', icon:'terminal'},
        {kind:'gemini-cli', name:'Gemini / Antigravity CLI', icon:'sparkles'},
    ];
    const itemsHtml = cliDefs.map(def => {
        const existing = providers.find(p => p.id === def.kind || String(p.protocol || '').toLowerCase() === def.kind);
        const isActive = !activeSpecialPanel && Boolean(existing && existing.id === selectedId);
        const runtime = providerRuntimeStatus[def.kind];
        let stateClass = existing ? 'has-key' : 'is-disabled';
        let statusTitle = existing ? '已启用' : '未启用';
        if(runtime?.state === 'ok'){ stateClass = 'is-probe-ok'; statusTitle = runtime.label || '已就绪'; }
        else if(runtime?.state === 'error'){ stateClass = 'is-probe-error'; statusTitle = runtime.label || '状态异常'; }
        else if(runtime?.state === 'warn'){ stateClass = 'is-probe-warn'; statusTitle = runtime.label || '待检查'; }
        const metaText = runtime?.label
            ? `CLI · ${runtime.label}`
            : (existing ? 'CLI 本机账户 · 已启用' : 'CLI 本机账户 · 点击启用');
        return `
            <button class="btn-segmented-item provider-card cli-side-card ${isActive ? 'active' : ''} ${stateClass}" aria-pressed="${isActive}" type="button" data-cli-kind="${escapeAttr(def.kind)}" onclick="addCliProvider('${escapeAttr(def.kind)}')">
                <span class="provider-mark"><i data-lucide="${def.icon}" class="w-4 h-4"></i></span>
                <span class="provider-info">
                    <div class="provider-name">${escapeHtml(existing?.name || def.name)}</div>
                    <div class="provider-meta">${escapeHtml(metaText)}</div>
                </span>
                <span class="provider-side-meta">
                    <span class="provider-status-dot" title="${escapeAttr(statusTitle)}" aria-label="${escapeAttr(statusTitle)}"></span>
                </span>
            </button>
        `;
    }).join('');
    const libtvActive = activeSpecialPanel === 'libtv';
    const libtvRuntime = providerRuntimeStatus.libtv;
    const libtvStateClass = libtvRuntime?.state === 'ok' ? 'is-probe-ok' : libtvRuntime?.state === 'error' ? 'is-probe-error' : libtvRuntime?.state === 'warn' ? 'is-probe-warn' : '';
    const libtvMeta = libtvRuntime?.label ? `服务器本机工具 · ${libtvRuntime.label}` : '服务器本机工具';
    const libtvTitle = libtvRuntime?.label || '未检测';
    const libtvHtml = `
        <button class="btn-segmented-item provider-card cli-side-card ${libtvActive ? 'active' : ''} ${libtvStateClass}" aria-pressed="${libtvActive}" type="button" data-special-panel="libtv" onclick="selectSpecialPanel('libtv')">
            <span class="provider-mark"><i data-lucide="tv" class="w-4 h-4"></i></span>
            <span class="provider-info">
                <div class="provider-name">LibTV CLI</div>
                <div class="provider-meta">${escapeHtml(libtvMeta)}</div>
            </span>
            <span class="provider-side-meta">
                <span class="provider-status-dot" title="${escapeAttr(libtvTitle)}" aria-label="${escapeAttr(libtvTitle)}"></span>
            </span>
        </button>
    `;
    const klingActive = activeSpecialPanel === 'kling';
    const klingRuntime = providerRuntimeStatus.kling;
    const klingStateClass = klingRuntime?.state === 'ok' ? 'is-probe-ok' : klingRuntime?.state === 'error' ? 'is-probe-error' : klingRuntime?.state === 'warn' ? 'is-probe-warn' : '';
    const klingMeta = klingRuntime?.label ? `服务器本机工具 · ${klingRuntime.label}` : '服务器本机工具';
    const klingTitle = klingRuntime?.label || '未检测';
    const klingHtml = `
        <button class="btn-segmented-item provider-card cli-side-card ${klingActive ? 'active' : ''} ${klingStateClass}" aria-pressed="${klingActive}" type="button" data-special-panel="kling" onclick="selectSpecialPanel('kling')">
            <span class="provider-mark"><i data-lucide="film" class="w-4 h-4"></i></span>
            <span class="provider-info">
                <div class="provider-name">可灵 CLI</div>
                <div class="provider-meta">${escapeHtml(klingMeta)}</div>
            </span>
            <span class="provider-side-meta">
                <span class="provider-status-dot" title="${escapeAttr(klingTitle)}" aria-label="${escapeAttr(klingTitle)}"></span>
            </span>
        </button>
    `;
    cliProviderList.innerHTML = itemsHtml + libtvHtml + klingHtml;
}
function renderSpecialSidebar(){
    if(!specialProviderList) return;
    const item = providers.find(entry => entry.id === 'liblibai');
    const configured = Boolean(item?.has_liblib_access_key && item?.has_liblib_secret_key);
    const partial = Boolean(item?.has_liblib_access_key || item?.has_liblib_secret_key);
    const stateClass = configured ? 'has-key' : (partial ? 'missing-key' : '');
    const metaText = configured ? '已配置密钥' : (partial ? '密钥不完整' : '未配置');
    const isActive = activeSpecialPanel === 'liblib';
    specialProviderList.innerHTML = `
        <button class="btn-segmented-item provider-card cli-side-card ${isActive ? 'active' : ''} ${stateClass}" aria-pressed="${isActive}" type="button" data-special-panel="liblib" onclick="selectSpecialPanel('liblib')">
            <span class="provider-mark"><i data-lucide="globe" class="w-4 h-4"></i></span>
            <span class="provider-info">
                <div class="provider-name">LiblibAI 官网与 API</div>
                <div class="provider-meta">${escapeHtml(metaText)}</div>
            </span>
            <span class="provider-side-meta">
                <span class="provider-status-dot" title="${escapeAttr(metaText)}" aria-label="${escapeAttr(metaText)}"></span>
            </span>
        </button>
    `;
}
function selectSpecialPanel(panel){
    if(activeSpecialPanel === panel) return;
    if(!activeSpecialPanel && !confirmLeaveEditor()) return;
    if(activeSpecialPanel === 'libtv' && panel !== 'libtv' && typeof libtvInvalidateInFlightOnLeave === 'function'){
        libtvInvalidateInFlightOnLeave();
    }
    if(activeSpecialPanel === 'kling' && panel !== 'kling' && typeof klingInvalidateInFlightOnLeave === 'function'){
        klingInvalidateInFlightOnLeave();
    }
    klingProviderInvalidateInFlight();
    activeSpecialPanel = panel;
    renderEditor();
    updateDirtyState();
    if(panel === 'libtv' && typeof initLibtvPanel === 'function') initLibtvPanel();
    if(panel === 'kling' && typeof initKlingPanel === 'function') initKlingPanel();
}
function renderProviderList(){
    const httpProviders = sortedProviders().filter(item => {
        const proto = String(item.protocol || 'openai').toLowerCase();
        return proto === 'kling' || proto === 'libtv' || !CLI_PROTOCOLS.has(proto);
    });
    if(!httpProviders.length){
        providerList.innerHTML = `<div class="empty">${escapeHtml(tr('api.noProviders'))}</div>`;
    } else {
        providerList.innerHTML = httpProviders.map(item => {
            const active = !activeSpecialPanel && item.id === selectedId ? 'active' : '';
            const runtime = providerRuntimeStatus[item.id];
            const isLibtvItem = String(item.protocol || '').toLowerCase() === 'libtv';
            let stateClass = item.enabled === false ? 'is-disabled' : (isLibtvItem || item.has_key || item.has_wallet_key ? 'has-key' : 'missing-key');
            let statusTitle = item.enabled === false ? '已停用' : (isLibtvItem ? `LibTV 档案：${item.cli_profile_id || 'default'}` : (item.has_key || item.has_wallet_key ? '已配置密钥' : '未配置密钥'));
            if(runtime?.state === 'ok'){ stateClass = 'is-probe-ok'; statusTitle = runtime.label || '目录已验证'; }
            else if(runtime?.state === 'error'){ stateClass = 'is-probe-error'; statusTitle = runtime.label || '探测异常'; }
            const protocolLabel = isLibtvItem ? 'LIBTV CLI' : String(item.protocol || 'openai').toUpperCase();
            if(item.id === 'modelscope'){
                return `
                    <button class="btn-segmented-item provider-card provider-card-banner ${active} ${stateClass}" aria-pressed="${Boolean(active)}" type="button" onclick="selectProvider('${escapeHtml(item.id)}')">
                        <span class="provider-banner-inner">
                            <span class="provider-logo-wrap">
                                <span class="provider-logo-fallback">ModelScope</span>
                            </span>
                            <span class="provider-status-dot" title="${escapeAttr(statusTitle)}" aria-label="${escapeAttr(statusTitle)}"></span>
                            <span class="provider-protocol-pill">OpenAI</span>
                        </span>
                    </button>
                `;
            }
            if(item.id === 'volcengine'){
                return `
                    <button class="btn-segmented-item provider-card provider-card-banner ${active} ${stateClass}" aria-pressed="${Boolean(active)}" type="button" onclick="selectProvider('${escapeHtml(item.id)}')">
                        <span class="provider-banner-inner">
                            <span class="provider-logo-wrap">
                                <span class="provider-logo-fallback">火山引擎</span>
                            </span>
                            <span class="provider-status-dot" title="${escapeAttr(statusTitle)}" aria-label="${escapeAttr(statusTitle)}"></span>
                            <span class="provider-protocol-pill">Ark</span>
                        </span>
                    </button>
                `;
            }
            return `
                <button class="btn-segmented-item provider-card provider-card-sortable ${active} ${stateClass}" aria-pressed="${Boolean(active)}" type="button" onclick="selectProvider('${escapeHtml(item.id)}')"${providerDragAttrs(item)}>
                    <span class="provider-drag-handle" aria-hidden="true"><i data-lucide="grip-vertical" class="w-3.5 h-3.5"></i></span>
                    <span class="provider-mark"><i data-lucide="${item.has_key ? 'key-round' : 'key'}" class="w-4 h-4"></i></span>
                    <span class="provider-info">
                        <div class="provider-name">${escapeHtml(item.name || item.id)}</div>
                        <div class="provider-meta">${escapeHtml(runtime?.label || (isLibtvItem ? `账户档案：${item.cli_profile_id || 'default'}` : (item.base_url || '未配置地址')))}</div>
                    </span>
                    <span class="provider-side-meta">
                        <span class="provider-status-dot" title="${escapeAttr(statusTitle)}" aria-label="${escapeAttr(statusTitle)}"></span>
                        <span class="provider-protocol-pill">${escapeHtml(protocolLabel)}</span>
                    </span>
                </button>
            `;
        }).join('');
    }
    renderCliSidebar();
    renderSpecialSidebar();
    refreshIcons();
}
function handleProviderDragStart(event, id){
    const item = providers.find(provider => provider.id === id);
    if(!item || isFixedProvider(item)){
        event.preventDefault();
        return;
    }
    providerDragId = id;
    event.currentTarget.classList.add('is-dragging');
    event.dataTransfer.effectAllowed = 'move';
    event.dataTransfer.setData('text/plain', id);
}
function handleProviderDragOver(event, id){
    if(!providerDragId || providerDragId === id || isFixedProvider(id)) return;
    event.preventDefault();
    event.dataTransfer.dropEffect = 'move';
    providerList?.querySelectorAll('.provider-card-drop-target').forEach(el => el.classList.remove('provider-card-drop-target'));
    event.currentTarget.classList.add('provider-card-drop-target');
}
function handleProviderDrop(event, targetId){
    event.preventDefault();
    providerList?.querySelectorAll('.provider-card-drop-target').forEach(el => el.classList.remove('provider-card-drop-target'));
    const sourceId = providerDragId || event.dataTransfer.getData('text/plain');
    providerDragId = '';
    if(!sourceId || sourceId === targetId || isFixedProvider(sourceId) || isFixedProvider(targetId)) return;
    const sourceIndex = providers.findIndex(item => item.id === sourceId);
    const targetIndex = providers.findIndex(item => item.id === targetId);
    if(sourceIndex < 0 || targetIndex < 0) return;
    const [moved] = providers.splice(sourceIndex, 1);
    const adjustedTargetIndex = providers.findIndex(item => item.id === targetId);
    providers.splice(adjustedTargetIndex, 0, moved);
    renderProviderList();
    saveProviders();
}
function handleProviderDragEnd(){
    providerDragId = '';
    providerList?.querySelectorAll('.is-dragging,.provider-card-drop-target').forEach(el => {
        el.classList.remove('is-dragging', 'provider-card-drop-target');
    });
}
function availableModelTabsForProvider(item){
    if(!item) return ['image', 'chat', 'video'];
    const proto = String(item.protocol || 'openai').toLowerCase();
    const hasAudio = Array.isArray(item.audio_models) && item.audio_models.length > 0;
    if(proto === 'jimeng') return hasAudio ? ['image', 'video', 'audio'] : ['image', 'video'];
    if(proto === 'kling') return hasAudio ? ['video', 'audio'] : ['video'];
    if(proto === 'libtv') return ['video'];
    if(proto === 'codex' || proto === 'gemini-cli') return hasAudio ? ['image', 'chat', 'audio'] : ['image', 'chat'];
    return hasAudio ? ['image', 'chat', 'video', 'audio'] : ['image', 'chat', 'video'];
}
function updateModelTabCounts(item){
    const counts = {
        image: (item?.image_models || []).length,
        chat: (item?.chat_models || []).length,
        video: (item?.video_models || []).length,
        audio: (item?.audio_models || []).length,
    };
    const map = {
        image: 'tabCountImage',
        chat: 'tabCountChat',
        video: 'tabCountVideo',
        audio: 'tabCountAudio',
    };
    Object.entries(map).forEach(([kind, id]) => {
        const el = document.getElementById(id);
        if(el) el.textContent = String(counts[kind]);
    });
}
function selectModelTab(kind){
    const item = provider();
    const allowed = availableModelTabsForProvider(item);
    const next = allowed.includes(kind) ? kind : (allowed[0] || 'image');
    activeModelTab = next;
    const panelIds = {
        image: 'imageModelBlock',
        chat: 'chatModelBlock',
        video: 'videoModelBlock',
        audio: 'audioModelBlock',
    };
    const tabIds = {
        image: 'tabBtnImage',
        chat: 'tabBtnChat',
        video: 'tabBtnVideo',
        audio: 'tabBtnAudio',
    };
    Object.entries(tabIds).forEach(([k, id]) => {
        const btn = document.getElementById(id);
        if(!btn) return;
        const visible = allowed.includes(k);
        btn.hidden = !visible;
        const active = visible && k === next;
        btn.classList.toggle('active', active);
        btn.setAttribute('aria-selected', String(active));
    });
    Object.entries(panelIds).forEach(([k, id]) => {
        const panel = document.getElementById(id);
        if(!panel) return;
        panel.hidden = !(allowed.includes(k) && k === next);
    });
}
function renderEditor(){
    if(libtvSpecialPanel) libtvSpecialPanel.hidden = activeSpecialPanel !== 'libtv';
    if(klingSpecialPanel) klingSpecialPanel.hidden = activeSpecialPanel !== 'kling';
    if(liblibSpecialPanel) liblibSpecialPanel.hidden = activeSpecialPanel !== 'liblib';
    if(activeSpecialPanel){
        document.getElementById('providerEmptyState').hidden = true;
        document.getElementById('providerEditor').hidden = true;
        stopCodexWaiting();
        stopJimengWaitingOnPageLeave();
        googleSelectionGeneration++;
        renderProviderList();
        return;
    }
    const item = provider();
    document.getElementById('providerEmptyState').hidden = Boolean(item);
    document.getElementById('providerEditor').hidden = !item;
    if(!item){
        stopCodexWaiting();
        googleSelectionGeneration++;
        editorTitle.textContent = tr('api.provider');
        [nameInput, idInput, baseInput, keyInput].forEach(input => { if(input) input.value = ''; });
        [imageModelList, chatModelList, videoModelList, audioModelList].forEach(list => {
            if(list) list.innerHTML = `<div class="empty">${escapeHtml(tr('api.noModels'))}</div>`;
        });
        renderProviderList();
        return;
    }
    editorTitle.textContent = item.name || item.id;
    nameInput.value = item.name || '';
    idInput.value = item.id || '';
    updateIdPreview();
    clearVerifyResult();
    baseInput.placeholder = EXAMPLE_BASE_URL;
    baseInput.value = item.base_url || '';
    const rawProto = String(item.protocol || 'openai').toLowerCase();
    const isCliProvider = CLI_PROTOCOLS.has(rawProto);
    if(protocolInput){
        protocolInput.value = rawProto === 'kling'
            ? 'kling'
            : (item.id === 'volcengine' ? 'volcengine' : (isCliProvider ? 'openai' : rawProto));
        protocolInput.disabled = FIXED_PROTOCOL_PROVIDER_IDS.has(item.id) || isCliProvider;
        protocolInput.title = protocolInput.disabled ? '内置平台使用固定协议' : '';
    }
    if(imageRequestModeInput){
        imageRequestModeInput.value = normalizeImageRequestMode(item.image_request_mode);
        imageRequestModeInput.disabled = item.id === 'modelscope' || item.id === 'volcengine' || isCliProvider;
        imageRequestModeInput.title = '';
    }
    if(imageEditRouteInput){
        imageEditRouteInput.value = normalizeImageEditRoute(item.image_edit_route);
        imageEditRouteInput.disabled = item.id === 'modelscope' || item.id === 'volcengine' || isCliProvider;
    }
    updateAdvancedSectionUi(item, lastRenderedProviderId !== item.id);
    // 仅恢复本页尚未保存的草稿；服务端快照从不提供密钥原文。
    keyInput.value = item.api_key || '';
    keyInput.placeholder = item.has_key ? `${tr('api.keepCurrentKey')} ${item.key_preview || ''}` : tr('api.enterKey');
    keyHint.textContent = item.has_key ? tr('api.keySaved') : tr('api.noKey');
    if(videoProtocolInput) videoProtocolInput.value = item.video_protocol || '';
    const isModelScope = item.id === 'modelscope';
    const isVolcengine = item.id === 'volcengine' || rawProto === 'volcengine';
    const isStandaloneVolcengine = item.id === 'volcengine';
    const isJimeng = rawProto === 'jimeng';
    const isKling = rawProto === 'kling';
    const isCodex = rawProto === 'codex';
    const isGeminiCli = rawProto === 'gemini-cli';
    const isLibtv = rawProto === 'libtv';
    if(editorSub){
        editorSub.textContent = isCliProvider ? '管理本机 CLI 运行环境、登录态与可用模型' : tr('api.editorSub');
    }
    if(basicBlockTitle){
        basicBlockTitle.textContent = isCliProvider ? '本机 CLI 环境与账户' : tr('api.basicInfo');
    }
    if(basicBlockDesc){
        basicBlockDesc.textContent = isCliProvider ? '通过服务器本机命令行工具调用，无需配置请求地址或 API Key' : tr('api.basicHint');
    }
    if(isVolcengine){
        item.base_url = item.base_url || VOLCENGINE_DEFAULT_BASE_URL;
        item.protocol = 'volcengine';
        item.volcengine_project_name = item.volcengine_project_name || VOLCENGINE_DEFAULT_PROJECT_NAME;
        item.volcengine_region = item.volcengine_region || VOLCENGINE_DEFAULT_REGION;
        keyInput.placeholder = item.has_key ? `保持当前方舟 API Key ${item.key_preview || ''}` : '输入方舟 API Key';
        keyHint.textContent = volcengineArkKeyHintText(item);
        if(volcArkKeyHint) volcArkKeyHint.textContent = volcengineArkKeyHintText(item);
        if(volcAkInput){
            volcAkInput.value = item.volcengine_access_key_id || '';
            volcAkInput.placeholder = item.has_volcengine_access_key ? `保持当前 AK ${item.volcengine_access_key_preview || ''}` : 'Access Key ID';
        }
        if(volcSkInput){
            volcSkInput.value = item.volcengine_secret_access_key || '';
            volcSkInput.placeholder = item.has_volcengine_secret_key ? `保持当前 SK ${item.volcengine_secret_key_preview || ''}` : 'Secret Access Key';
        }
        if(volcAssetKeyHint) volcAssetKeyHint.textContent = volcengineAssetKeyHintText(item);
        if(volcProjectInput) volcProjectInput.value = item.volcengine_project_name || VOLCENGINE_DEFAULT_PROJECT_NAME;
        if(volcRegionInput) volcRegionInput.value = item.volcengine_region || VOLCENGINE_DEFAULT_REGION;
    }
    if(isJimeng){
        applyCliProtocolFields(item, 'jimeng');
        keyInput.placeholder = '即梦 CLI 使用本机 dreamina login，无需 API Key';
        keyHint.textContent = '请先在终端安装 dreamina CLI，并执行 dreamina login';
    }
    if(isKling){
        applyCliProtocolFields(item, 'kling');
        keyInput.placeholder = '可灵 CLI 使用本机 OAuth 登录档案，无需 API Key';
        keyHint.textContent = '请在左侧「可灵 CLI」面板管理登录与多账号档案';
    }
    if(isCodex){
        applyCliProtocolFields(item, 'codex');
        keyInput.placeholder = 'Codex CLI 不使用 HTTP API Key';
        keyHint.textContent = '本机命令路径、执行开关、登录观察与生成能力分别核对。';
    }
    if(isGeminiCli){
        applyCliProtocolFields(item, 'gemini-cli');
        keyInput.placeholder = 'Gemini / Antigravity CLI 不使用 HTTP API Key';
        keyHint.textContent = 'Gemini 与 Antigravity 分别检测；路径存在不代表登录或生成就绪。';
    }
    if(isLibtv){
        applyCliProtocolFields(item, 'libtv');
        keyInput.placeholder = 'LibTV CLI 使用本机账户档案，无需 API Key';
        keyHint.textContent = '请在左侧 LibTV CLI 面板完成本机账户登录，并在上方选择绑定档案。';
    }
    document.body.classList.toggle('show-ms', isModelScope);
    document.body.classList.toggle('show-volcengine', isVolcengine);
    document.body.classList.toggle('show-volcengine-standalone', isStandaloneVolcengine);
    const volcKeys = document.querySelector('.volcengine-key-stack');
    if(volcKeys) volcKeys.hidden = !isStandaloneVolcengine;
    document.body.classList.toggle('show-jimeng', isJimeng);
    document.body.classList.toggle('show-kling', isKling);
    document.body.classList.toggle('show-codex', isCodex);
    document.body.classList.toggle('show-gemini-cli', isGeminiCli);
    document.body.classList.toggle('show-libtv', isLibtv);
    document.body.classList.toggle('is-cli-provider', isCliProvider);
    const klingProviderBlock = document.getElementById('klingProviderConfigBlock');
    if(klingProviderBlock){
        klingProviderBlock.hidden = !isKling;
        if(isKling){
            syncKlingProfileSelector(item);
        } else {
            klingProviderInvalidateInFlight();
        }
    }
    if(libtvCliProfileField){
        libtvCliProfileField.hidden = !isLibtv;
        if(isLibtv){
            loadLibtvProfileOptionsForProvider(item);
        } else {
            libtvProviderProfileGen++;
        }
    }
    updateApimartDomesticHint(item);
    updateProbeAvailability();
    if(msLoraBlock) msLoraBlock.style.display = isModelScope ? 'block' : 'none';
    if(jimengCliPanel){
        jimengCliPanel.hidden = !isJimeng;
        jimengCliPanel.style.display = isJimeng ? 'flex' : 'none';
        if(isJimeng) refreshJimengStatus();
        else stopJimengWaitingOnPageLeave();
    }
    if(codexCliPanel){
        codexCliPanel.hidden = !isCodex;
        codexCliPanel.style.display = isCodex ? 'flex' : 'none';
        if(isCodex) refreshCodexStatus(false);
        else stopCodexWaiting();
    }
    if(geminiCliPanel){
        geminiCliPanel.hidden = !isGeminiCli;
        geminiCliPanel.style.display = isGeminiCli ? 'flex' : 'none';
        if(isGeminiCli) refreshGeminiCliStatus(false);
        else googleSelectionGeneration++;
    }
    const deleteBtn = document.getElementById('deleteBtn');
    if(deleteBtn) deleteBtn.style.display = 'inline-flex';
    renderModels('image');
    renderModels('chat');
    renderModels('video');
    renderModels('audio');
    updateModelTabCounts(item);
    const allowedTabs = availableModelTabsForProvider(item);
    if(lastRenderedProviderId !== item.id || !allowedTabs.includes(activeModelTab)){
        const firstNonEmpty = allowedTabs.find(k => (item[modelListKey(k)] || []).length > 0);
        activeModelTab = firstNonEmpty || allowedTabs[0] || 'image';
        lastRenderedProviderId = item.id;
    }
    selectModelTab(activeModelTab);
    if(isModelScope) renderMsLoras();
    else if(msLoraList) msLoraList.innerHTML = '';
    renderProviderList();
    updateDirtyState();
}
function showVerifyResult(html){ const el = document.getElementById('verifyResult'); if(el){ el.style.display = 'block'; el.innerHTML = html; } }
function clearVerifyResult(){ const el = document.getElementById('verifyResult'); if(el){ el.style.display = 'none'; el.innerHTML = ''; } }
function prettyJson(value){
    try { return JSON.stringify(value, null, 2); } catch(_) { return String(value || ''); }
}
function jimengCreditText(raw){
    if(!raw) return '';
    const parts = [];
    const seen = new Set();
    const visit = value => {
        if(!value || typeof value !== 'object') return;
        Object.entries(value).forEach(([key, item]) => {
            const low = key.toLowerCase();
            if(/credit|balance|quota|point|coin|积分|余额/.test(low) && item !== null && typeof item !== 'object'){
                const label = `${key}: ${item}`;
                if(!seen.has(label)){ seen.add(label); parts.push(label); }
            }
            if(item && typeof item === 'object') visit(item);
        });
    };
    visit(raw);
    return parts.join(' · ') || prettyJson(raw);
}
function selectImageEditRoute(route){
    const item = provider();
    if(!item) return;
    const normalized = normalizeImageEditRoute(route);
    item.image_edit_route = normalized;
    if(imageEditRouteInput) imageEditRouteInput.value = normalized;
    syncImageEditRouteButtons(normalized);
    refreshAdvancedConfigBadge(item);
    updateDirtyState();
}
function syncImageEditRouteButtons(route){
    const normalized = normalizeImageEditRoute(route);
    document.querySelectorAll('#imageEditRouteGroup .advanced-route-btn').forEach(btn => {
        const active = btn.dataset.editRoute === normalized;
        btn.classList.toggle('active', active);
        btn.setAttribute('aria-checked', String(active));
    });
}
function refreshAdvancedConfigBadge(item = provider()){
    if(!advancedConfigBadge || !item) return;
    const customized = normalizeImageEditRoute(item.image_edit_route) !== 'general'
        || Boolean((imageGenEndpointInput?.value ?? item.image_generation_endpoint ?? '').trim())
        || Boolean((imageEditEndpointInput?.value ?? item.image_edit_endpoint ?? '').trim());
    advancedConfigBadge.hidden = !customized;
}
function updateAdvancedSectionUi(item, resetOpen = false){
    if(!advancedProtocolSection) return;
    const rawProto = String(item?.protocol || 'openai').toLowerCase();
    const eligible = Boolean(item) && item.id !== 'modelscope' && item.id !== 'volcengine' && !CLI_PROTOCOLS.has(rawProto);
    advancedProtocolSection.hidden = !eligible;
    if(!eligible){
        advancedProtocolSection.open = false;
        return;
    }
    if(resetOpen) advancedProtocolSection.open = false;
    const route = normalizeImageEditRoute(item.image_edit_route);
    if(imageEditRouteInput) imageEditRouteInput.value = route;
    syncImageEditRouteButtons(route);
    if(imageGenEndpointInput) imageGenEndpointInput.value = item.image_generation_endpoint || '';
    if(imageEditEndpointInput) imageEditEndpointInput.value = item.image_edit_endpoint || '';
    const genErr = document.getElementById('imageGenEndpointError');
    const editErr = document.getElementById('imageEditEndpointError');
    if(genErr) genErr.textContent = '';
    if(editErr) editErr.textContent = '';
    imageGenEndpointInput?.removeAttribute('aria-invalid');
    imageEditEndpointInput?.removeAttribute('aria-invalid');
    refreshAdvancedConfigBadge(item);
}
function setJimengStatus(text, ok=null){
    if(!jimengCliStatus) return;
    jimengCliStatus.textContent = text || '状态未知';
    jimengCliStatus.classList.toggle('ok', ok === true);
    jimengCliStatus.classList.toggle('bad', ok === false);
    setProviderRuntimeStatus('jimeng', ok === true ? 'ok' : ok === false ? 'error' : 'warn', text || '状态未知');
    updateCliSidebarStatus('jimeng');
}
let jimengLoginTimer = null;
let jimengFlowGeneration = 0;
let jimengPollingEnabled = false;
let jimengPollAbort = null;
let jimengPollScheduled = false;
let jimengActionBusy = false;
function setJimengActionBusy(busy){
    jimengActionBusy = Boolean(busy);
    ['jimengLoginBtn', 'jimengCreditBtn', 'jimengLogoutBtn'].forEach(id => {
        const button = document.getElementById(id);
        if(button){ button.disabled = jimengActionBusy; button.setAttribute('aria-busy', String(jimengActionBusy)); }
    });
}
function clearJimengPoll({invalidate=false, clearBox=false}={}){
    if(jimengLoginTimer) clearTimeout(jimengLoginTimer);
    jimengLoginTimer = null;
    jimengPollScheduled = false;
    jimengPollingEnabled = false;
    if(invalidate){
        jimengFlowGeneration += 1;
        if(jimengPollAbort) jimengPollAbort.abort();
        jimengPollAbort = null;
    }
    if(clearBox && jimengLoginBox){
        jimengLoginBox.replaceChildren();
        jimengLoginBox.hidden = true;
    }
}
function renderJimengLoginBox(data){
    if(!jimengLoginBox) return;
    jimengLoginBox.replaceChildren();
    if(!data?.running){
        jimengLoginBox.hidden = true;
        return;
    }
    jimengLoginBox.hidden = false;
    const uri = typeof data.verification_uri === 'string' ? data.verification_uri : '';
    const userCode = typeof data.user_code === 'string' ? data.user_code : '';
    if(uri && userCode){
        try {
            const parsed = new URL(uri);
            const outer = [...parsed.searchParams.entries()];
            let official = false;
            if(parsed.protocol === 'https:' && parsed.hostname === 'jimeng.jianying.com' && !parsed.port &&
                parsed.pathname === '/ai-tool/cli-auth' && !parsed.username && !parsed.password && !parsed.hash &&
                outer.length === 2 && parsed.searchParams.getAll('qr_source_aid').length === 1 &&
                parsed.searchParams.get('qr_source_aid') === '513695' && parsed.searchParams.getAll('verification_uri').length === 1){
                const inner = new URL(parsed.searchParams.get('verification_uri'));
                const innerParams = [...inner.searchParams.entries()];
                official = inner.protocol === 'https:' && inner.hostname === 'jimeng.jianying.com' && !inner.port &&
                    inner.pathname === '/passport/open/scan_user_code/' && !inner.username && !inner.password && !inner.hash &&
                    innerParams.length === 1 && innerParams[0][0] === 'user_code' && innerParams[0][1] === userCode && /^[A-Za-z0-9-]{4,64}$/.test(userCode);
            }
            if(parsed.protocol === 'https:' && !parsed.username && !parsed.password && !parsed.hash && (official || !parsed.search)){
                const note = document.createElement('p');
                note.textContent = official ? '请本人打开官方授权页面并扫码确认。授权地址含一次性代码，请勿分享。' : '请在新标签页打开 Dreamina 授权页面，并输入下方用户代码。不要将代码分享给他人。';
                const link = document.createElement('a');
                link.href = parsed.href;
                link.target = '_blank';
                link.rel = 'noopener noreferrer';
                link.textContent = '打开 Dreamina 授权页面';
                const codeLabel = document.createElement('strong');
                codeLabel.textContent = `用户代码：${userCode}`;
                if(official) jimengLoginBox.append(note, link);
                else jimengLoginBox.append(note, link, codeLabel);
                return;
            }
        } catch(_) {}
    }
    const note = document.createElement('p');
    note.textContent = data.output_seen
        ? 'CLI 输出格式无法识别，请在服务器本机终端完成登录。'
        : '登录进程已启动，正在等待授权材料；不会伪造二维码或链接。';
    jimengLoginBox.appendChild(note);
}
function applyJimengObservation(data){
    renderJimengLoginBox(data);
    const executionInfo = document.getElementById('jimengExecutionInfo');
    if(executionInfo) executionInfo.textContent = cliObservationText(data);
    if(data?.running){
        setJimengStatus(data.state === 'awaiting_authorization' ? '等待本人授权...' : '登录操作运行中...', null);
    } else if(data?.logged_in === true){
        setJimengStatus('最近一次 login 成功（非实时状态）', true);
    } else if(data?.logged_in === false && data?.last_operation === 'logout'){
        setJimengStatus('最近一次 logout 成功（非实时状态）', false);
    } else if(data?.last_operation === 'login' && data?.last_operation_failed){
        setJimengStatus('登录命令异常；可查询余额确认账户当前是否可用', null);
    } else if(data?.last_operation_failed || data?.result_unknown){
        setJimengStatus('最近操作失败或结果未知', null);
    } else {
        setJimengStatus('登录状态未知（仅观察本进程最近操作）', null);
    }
}
async function refreshJimengStatus(){
    if(!jimengCliPanel || jimengCliPanel.hidden || jimengPollAbort) return;
    const generation = jimengFlowGeneration;
    const abortController = new AbortController();
    jimengPollAbort = abortController;
    try {
        const {data} = await requestJson('/api/jimeng/status', {signal:abortController.signal}, '读取 Dreamina CLI 状态失败');
        if(generation === jimengFlowGeneration) applyJimengObservation(data);
    } catch(e){
        if(generation === jimengFlowGeneration && e.name !== 'AbortError'){
            setJimengStatus(`${degradationMessage(e.data, e.message || '读取状态失败')}；账户状态未知`, null);
        }
    } finally {
        if(jimengPollAbort === abortController) jimengPollAbort = null;
    }
}
function jimengSharedActionConfirmed(action){
    return window.confirm(`${action}会修改服务器本机的 Dreamina 共享账户状态，影响同一服务器上的其他使用者。继续吗？`);
}
async function configureCliExecution(){
    try {
        const {data} = await requestJson('/api/cli/setup', undefined, '读取 CLI 配置失败');
        const enabled = !data.enabled;
        if(!enabled && data.environment_override){
            const message = '服务器环境变量仍强制启用 CLI；请由服务器管理员调整后重启服务。';
            if(codexCliPanel && !codexCliPanel.hidden) setCodexStatus(message, null);
            else setJimengStatus(message, null);
            return false;
        }
        if(!window.confirm(`${enabled ? '启用' : '关闭'}服务器本机 CLI 账户操作？该配置影响服务器上的共享账户。`)) return false;
        await requestJson('/api/cli/setup', {method:'PUT', headers:{'Content-Type':'application/json'}, body:JSON.stringify({expected_version:data.version, enabled, google_cli:data.google_cli})}, '保存 CLI 配置失败');
        if(codexCliPanel && !codexCliPanel.hidden) await refreshCodexStatus(false, true);
        else await refreshJimengStatus();
        return enabled;
    } catch(e){
        if(codexCliPanel && !codexCliPanel.hidden) setCodexStatus(e.message || 'CLI 配置失败', false);
        else setJimengStatus(e.message || 'CLI 配置失败', false);
        return false;
    }
}
// 切换只停止旧选择的展示和轮询，服务端已确认的安装继续。
let googleSelectionGeneration = 0;
async function selectGoogleCli(){
    const generation = ++googleSelectionGeneration;
    const choice = document.getElementById('googleCliChoice');
    if(!choice) return;
    const selected = choice.value;
    setGeminiCliStatus("读取选择中...");
    if(geminiCliInfo) geminiCliInfo.textContent = "";
    try {
        const {data} = await requestJson('/api/cli/setup', undefined, '读取 CLI 配置失败');
        if(generation !== googleSelectionGeneration) return;
        await requestJson('/api/cli/setup', {method:'PUT', headers:{'Content-Type':'application/json'}, body:JSON.stringify({expected_version:data.version, enabled:data.enabled, google_cli:selected})}, '保存 CLI 选择失败');
        if(generation === googleSelectionGeneration) await refreshGeminiCliStatus(false, selected);
    } catch(e){
        if(generation !== googleSelectionGeneration) return;
        if(e.status === 403){ await refreshGeminiCliStatus(false, choice.value); return; }
        setGeminiCliStatus(e.message || 'CLI 选择失败', false);
    }
}
async function mayInstallCli(setStatus){
    try {
        await requestJson('/api/cli/setup', undefined, '无法确认安装权限');
        return true;
    } catch(e){
        setStatus(e.status === 403 ? '仅治理用户可安装 CLI' : '无法确认安装权限', false);
        return false;
    }
}
// 只有未安装才进入下载确认。已有命令即使运行失败也不得被覆盖。
async function checkBeforeInstall(provider, setStatus){
    setStatus('正在检查现有安装...', null);
    try {
        const {data} = await probeCli(provider, '检查现有安装失败');
        if(data.state === 'not_installed'){
            setStatus('路径未发现', null);
            return 'missing';
        }
        if(data.state === 'ready'){
            setStatus(`可运行 · ${data.version || '版本未知'} · 已跳过安装`, true);
            return 'ready';
        }
        setStatus('现有 CLI 无法运行，未覆盖。请检查安装后重试', false);
    } catch(e){ setStatus(e.message || '检查现有安装失败', false); }
    return 'failed';
}
async function installSelectedGoogleCli(){
    const generation = googleSelectionGeneration;
    const current = () => generation === googleSelectionGeneration;
    if(!await mayInstallCli((...args) => { if(current()) setGeminiCliStatus(...args); }) || !current()) return false;
    const selected = document.getElementById('googleCliChoice')?.value === 'agy' ? 'agy' : 'gemini';
    const state = await checkBeforeInstall(selected, (...args) => { if(current()) setGeminiCliStatus(...args); });
    if(!current() || state !== 'missing') return;
    const description = selected === 'agy' ? 'Antigravity CLI 1.5.29，下载约 300 MB，安装期间约需 600 MB 空间' : 'Gemini CLI 0.73.0 与隔离 Node 22.24.0，下载约 60 MB，安装期间约需 500 MB 空间；不安装可选组件';
    if(!window.confirm(`将在服务器的神工坊数据目录安装 ${description}（仅 Windows x64），从官方来源下载并校验摘要，不覆盖已有命令。继续吗？`)) return;
    const installPath = selected === 'agy' ? '/api/cli/install/agy' : '/api/cli/install/gemini';
    try {
        await requestJson(installPath, {method:'POST', headers:{'Content-Type':'application/json'}, body:JSON.stringify({confirmed:true})}, '启动安装失败');
        for(let i = 0; i < 900 && current(); i++){
            const {data} = await requestJson(installPath, undefined, '读取安装状态失败');
            if(!current()) return;
            setGeminiCliStatus(data.message, data.state === 'failed' ? false : null);
            if(data.state !== 'running'){
                if(data.state === 'done'){
                    const probe = await probeCli(selected, '安装后检测失败');
                    if(!current()) return;
                    if(probe.data.state !== 'ready'){ setGeminiCliStatus('安装结束，但 CLI 未通过运行检测', false); return; }
                    await refreshGeminiCliStatus(false, selected);
                    if(!current()) return;
                    setGeminiCliStatus(`可运行${probe.data.version ? ` · ${probe.data.version}` : ''}`, true);
                }
                return;
            }
            await new Promise(resolve => setTimeout(resolve, 1000));
        }
        if(current()) setGeminiCliStatus('安装仍在进行，请稍后重新检测', null);
    } catch(e){ if(current()) setGeminiCliStatus(e.message || '安装失败', false); }
}
async function showGoogleLoginGuide(){
    const generation = googleSelectionGeneration;
    const selected = document.getElementById('googleCliChoice')?.value === 'agy' ? 'agy' : 'gemini';
    try {
        const {data} = await requestJson(`/api/cli/login-guide/${selected}`, undefined, '读取登录指引失败');
        if(generation !== googleSelectionGeneration) return;
        if(!data.argv?.length){ setGeminiCliStatus('服务器未发现所选 CLI，请先安装', false); return; }
        const quote = value => `'${String(value).replaceAll("'", "''")}'`;
        const command = data.shell === 'powershell' ? `Windows PowerShell：& ${data.argv.map(quote).join(' ')}` : `服务器终端程序：${data.argv[0]}${data.argv[1] ? `；参数：${data.argv[1]}` : ''}`;
        if(geminiCliInfo) geminiCliInfo.textContent = `请在服务器终端运行：${command}\n按 CLI 官方提示完成登录；远程部署时本机回调可能无法访问。当前登录状态未知。`;
        setGeminiCliStatus('请在服务器终端完成登录', null);
    } catch(e){ if(generation === googleSelectionGeneration) setGeminiCliStatus(e.message || '读取登录指引失败', false); }
}
async function startJimengLogin(){
    if(jimengActionBusy) return;
    try {
        const {data} = await requestJson('/api/jimeng/status', undefined, '读取 CLI 状态失败');
        if(!data.installed){ setJimengStatus('服务器未发现 dreamina，请先按官方指引安装', false); return; }
        const probe = await probeCli('jimeng', '检测即梦 CLI 失败');
        if(probe.data.state !== 'ready'){ setJimengStatus('即梦 CLI 无法运行，请检查服务器依赖和权限', false); return; }
        if(!data.execution_enabled && !(await configureCliExecution())) return;
    } catch(e){ setJimengStatus(e.message || '读取 CLI 状态失败', false); return; }
    if(!jimengSharedActionConfirmed('登录')) return;
    clearJimengPoll({invalidate:true, clearBox:true});
    const generation = jimengFlowGeneration;
    jimengPollingEnabled = true;
    setJimengActionBusy(true);
    setJimengStatus('正在启动本机登录操作...', null);
    if(jimengCredit) jimengCredit.textContent = '';
    try {
        const {data} = await requestJson('/api/jimeng/login/start', {method:'POST'}, '启动登录失败');
        if(generation !== jimengFlowGeneration) return;
        applyJimengObservation(data);
        if(data.running) scheduleJimengPoll(generation);
        else jimengPollingEnabled = false;
    } catch(e){
        if(generation === jimengFlowGeneration){
            jimengPollingEnabled = false;
            setJimengStatus(`${degradationMessage(e.data, e.message || '登录操作失败')}；账户状态未知`, null);
            if(jimengLoginBox){
                jimengLoginBox.replaceChildren();
                jimengLoginBox.hidden = true;
            }
        }
    } finally {
        setJimengActionBusy(false);
    }
}
function scheduleJimengPoll(generation){
    if(!jimengPollingEnabled || generation !== jimengFlowGeneration || jimengPollScheduled) return;
    jimengPollScheduled = true;
    jimengLoginTimer = setTimeout(() => {
        jimengPollScheduled = false;
        jimengLoginTimer = null;
        pollJimengLogin(generation);
    }, 2500);
}
async function pollJimengLogin(generation= jimengFlowGeneration){
    if(!jimengPollingEnabled || generation !== jimengFlowGeneration || jimengPollAbort) return;
    const abortController = new AbortController();
    jimengPollAbort = abortController;
    let shouldContinue = false;
    try {
        const {data} = await requestJson('/api/jimeng/login/status', {signal:abortController.signal}, '读取登录状态失败');
        if(generation !== jimengFlowGeneration) return;
        applyJimengObservation(data);
        shouldContinue = data.running === true;
        if(!shouldContinue) jimengPollingEnabled = false;
    } catch(e){
        if(generation === jimengFlowGeneration && e.name !== 'AbortError'){
            jimengPollingEnabled = false;
            setJimengStatus(`${degradationMessage(e.data, e.message || '登录检测失败')}；账户状态未知`, null);
            if(jimengLoginBox){
                jimengLoginBox.replaceChildren();
                jimengLoginBox.hidden = true;
            }
        }
    } finally {
        if(jimengPollAbort === abortController) jimengPollAbort = null;
        if(shouldContinue && jimengPollingEnabled && generation === jimengFlowGeneration){
            scheduleJimengPoll(generation);
        }
    }
}
async function refreshJimengCredit(){
    if(jimengActionBusy) return;
    setJimengActionBusy(true);
    setJimengStatus('正在查询余额...', null);
    try {
        const {data} = await requestJson('/api/jimeng/credit', undefined, '查询余额失败');
        if(jimengCredit) jimengCredit.textContent = `余额查询完成（不代表实时登录状态）：${jimengCreditText(data.raw)}`;
        setJimengStatus('余额查询完成；登录状态仍以操作观察为准', null);
    } catch(e){
        setJimengStatus(`${degradationMessage(e.data, e.message || '查询余额失败')}；登录状态未知`, null);
        if(jimengCredit) jimengCredit.textContent = '';
    } finally {
        setJimengActionBusy(false);
    }
}
async function logoutJimeng(){
    if(jimengActionBusy || !jimengSharedActionConfirmed('退出登录')) return;
    clearJimengPoll({invalidate:true, clearBox:true});
    setJimengActionBusy(true);
    setJimengStatus('正在执行本机 logout...', null);
    try {
        const {data} = await requestJson('/api/jimeng/logout', {method:'POST'}, '退出登录失败');
        if(data.logged_in === false && data.last_operation === 'logout'){
            setJimengStatus('最近一次 logout 成功（不代表其他终端状态）', false);
        } else {
            setJimengStatus('退出命令已结束，账户状态未知', null);
        }
        if(jimengCredit) jimengCredit.textContent = '';
    } catch(e){
        setJimengStatus(`${degradationMessage(e.data, e.message || '退出操作失败')}；账户状态未知`, null);
        if(jimengCredit) jimengCredit.textContent = '';
    } finally {
        setJimengActionBusy(false);
    }
}
function stopJimengWaitingOnPageLeave(){
    // 只取消本页等待和轮询，不会隐式终止服务器已接管的登录进程。
    clearJimengPoll({invalidate:true, clearBox:true});
}
window.addEventListener('pagehide', stopJimengWaitingOnPageLeave);
function openJimengHelp(){
    if(!jimengHelpOverlay) return;
    jimengHelpOverlay.style.display = 'flex';
    loadJimengHelp();
}
function closeJimengHelp(){
    if(jimengHelpOverlay) jimengHelpOverlay.style.display = 'none';
}
async function loadJimengHelp(){
    if(!jimengHelpOutput) return;
    jimengHelpOutput.textContent = '加载中...';
    try {
        const command = jimengHelpCommand?.value || '';
        const {data} = await requestJson('/api/jimeng/help', {
            method:'POST',
            headers:{'Content-Type':'application/json'},
            body:JSON.stringify({command})
        }, '加载帮助失败');
        jimengHelpOutput.textContent = data.text || prettyJson(data.raw);
    } catch(e){
        jimengHelpOutput.textContent = e.message || String(e);
    }
}
let codexStatusRevision = 0;
let pendingCodexDiscovery = null;
function setCodexStatus(text, ok=null){
    codexStatusRevision++;
    if(!codexCliStatus) return;
    codexCliStatus.textContent = text || '未检测';
    codexCliStatus.classList.toggle('ok', ok === true);
    codexCliStatus.classList.toggle('bad', ok === false);
    setProviderRuntimeStatus('codex', ok === true ? 'ok' : ok === false ? 'error' : 'warn', text || '未检测');
    updateCliSidebarStatus('codex');
}
function cliObservationText(data){
    return `${data.installed === true ? '路径已发现' : data.installed === false ? '路径未发现' : '路径未观察'} · 执行${data.execution_enabled === true ? '已启用' : data.execution_enabled === false ? '未启用' : '开关未观察'} · 登录${data.logged_in === true ? '已观察' : data.logged_in === false ? '未登录' : '未知'} · 生成${data.generation_ready === true ? '已验证' : '未接入'}`;
}
// 重复渲染共享正在进行的路径观察，主动检测、安装及配置变更仍强制重新读取。
function refreshCodexStatus(showInfo=true, force=false){
    if(showInfo || force) return readCodexStatus(showInfo);
    if(!pendingCodexDiscovery){
        pendingCodexDiscovery = readCodexStatus(false).finally(() => { pendingCodexDiscovery = null; });
    }
    return pendingCodexDiscovery;
}
async function readCodexStatus(showInfo){
    if(!codexCliPanel || codexCliPanel.hidden) return;
    setCodexStatus('检测中...');
    const revision = codexStatusRevision;
    try {
        const {data} = await requestJson('/api/codex/status', undefined, '读取 GPT CLI 状态失败');
        if(revision !== codexStatusRevision) return;
        if(showInfo && !data.installed){ setCodexStatus('路径未发现', null); await installCodexCli(); return; }
        let probe = null;
        if(showInfo && data.installed) probe = (await probeCli('codex', '检测 Codex CLI 失败')).data;
        if(revision !== codexStatusRevision) return;
        let accountEnabled = null;
        try { const setup = (await requestJson('/api/cli/setup', undefined, '读取 CLI 配置失败')).data; if(typeof setup.enabled === 'boolean') accountEnabled = setup.enabled; }
        catch(e) { /* 普通用户无权读取共享账户配置，保持未知。 */ }
        if(revision !== codexStatusRevision) return;
        setCodexStatus(probe ? (probe.state === 'ready' ? `可运行${probe.version ? ` · ${probe.version}` : ' · 版本未知'}` : '无法运行') : (data.installed ? '路径已发现' : '路径未发现'), probe ? probe.state === 'ready' : null);
        if(codexCliInfo){
            const parts = [];
            parts.push(`${data.installed ? '路径已发现' : '路径未发现'} · 账户执行${accountEnabled === null ? '未知' : accountEnabled ? '已启用' : '未启用'} · 帮助执行${data.execution_enabled ? '已启用' : '未启用'} · 生成未接入`);
            if(data.version) parts.push(data.version);
            if(data.path) parts.push(data.path);
            if(data.message) parts.push(data.message);
            codexCliInfo.textContent = parts.join(' · ');
            if(!data.installed || !accountEnabled) codexLoginInfo.textContent = '登录未知';
        }
    } catch(e){
        if(revision !== codexStatusRevision) return;
        setCodexStatus(degradationLabel(e, '检测失败'), false);
        if(codexCliInfo) codexCliInfo.textContent = e.message || String(e);
    }
}
async function checkCodexLogin(){
    codexLoginInfo.textContent = '登录未知';
    setCodexStatus('正在检测登录...');
    const revision = codexStatusRevision;
    try {
        const {data} = await requestJson('/api/cli/codex/login-status', undefined, '读取 Codex 登录状态失败');
        if(revision !== codexStatusRevision) return;
        const labels = {observed:data.logged_in ? '已观察到登录凭据' : '未登录', execution_disabled:'请先启用 CLI 执行', not_installed:'服务器未发现 Codex', failed:'检测失败，登录状态未知', unknown:'无法确认登录状态'};
        codexLoginInfo.textContent = data.state === 'observed' ? labels.observed : '登录未知';
        setCodexStatus(labels[data.state] || '登录状态未知', data.state === 'observed' ? data.logged_in : null);
    } catch(e){ if(revision === codexStatusRevision) setCodexStatus(e.message || '读取登录状态失败', false); }
}
async function installCodexCli(){
    let revision = ++codexStatusRevision;
    const update = (...args) => {
        if(revision !== codexStatusRevision) return;
        setCodexStatus(...args);
        revision = codexStatusRevision;
    };
    if(!await mayInstallCli(update) || revision !== codexStatusRevision) return false;
    const state = await checkBeforeInstall('codex', update);
    if(revision !== codexStatusRevision) return false;
    if(state !== 'missing') return state === 'ready';
    if(!window.confirm('将在服务器的神工坊数据目录安装 Codex CLI 0.175.0（Windows x64），从 OpenAI 官方发行页下载约 200 MB 并校验 SHA-256；需要额外磁盘空间，不覆盖已有命令。继续吗？')) return false;
    try {
        await requestJson('/api/cli/install/codex', {method:'POST', headers:{'Content-Type':'application/json'}, body:JSON.stringify({confirmed:true})}, '启动安装失败');
        for(let i = 0; i < 900; i++){
            const {data} = await requestJson('/api/cli/install/codex', undefined, '读取安装状态失败');
            setCodexStatus(data.message, data.state === 'failed' ? false : null);
            if(data.state !== 'running'){
                if(data.state === 'done'){
                    const probe = await probeCli('codex', '安装后检测失败');
                    if(probe.data.state !== 'ready'){ setCodexStatus('安装结束，但 CLI 未通过运行检测', false); return false; }
                    await refreshCodexStatus(false, true);
                    setCodexStatus(`可运行${probe.data.version ? ` · ${probe.data.version}` : ''}`, true);
                    return true;
                }
                return false;
            }
            await new Promise(resolve => setTimeout(resolve, 1000));
        }
        setCodexStatus('安装仍在进行，请稍后重新检测', null);
    } catch(e){ setCodexStatus(e.message || '安装失败', false); }
    return false;
}
let codexLoginPolling = false;
let codexLoginGeneration = 0;
function stopCodexWaiting(){
    codexLoginGeneration += 1;
    codexLoginPolling = false;
    const box = document.getElementById('codexLoginBox');
    if(box){ box.replaceChildren(); box.hidden = true; }
}
window.addEventListener('pagehide', stopCodexWaiting);
document.addEventListener('visibilitychange', () => {
    if(document.visibilityState === 'hidden') stopCodexWaiting();
});
async function startCodexLogin(){
    if(codexLoginPolling) return;
    const initial = codexLoginGeneration;
    try {
        const path = await requestJson('/api/codex/status', undefined, '读取 Codex 状态失败');
        if(initial !== codexLoginGeneration) return;
        if(!path.data.installed && !(await installCodexCli())) return;
        const {data} = await requestJson('/api/cli/setup', undefined, '读取 CLI 配置失败');
        if(initial !== codexLoginGeneration) return;
        if(!data.enabled && !(await configureCliExecution())) return;
    } catch(e){ if(initial === codexLoginGeneration) setCodexStatus(e.message || '读取 CLI 配置失败', false); return; }
    if(initial !== codexLoginGeneration) return;
    if(!window.confirm('登录将修改服务器本机共享的 Codex 账户状态，可能影响其他使用者。继续吗？')) return;
    codexLoginInfo.textContent = '登录未知';
    codexLoginPolling = true;
    const generation = ++codexLoginGeneration;
    const box = document.getElementById('codexLoginBox');
    try {
        let result = await requestJson('/api/cli/codex/login', {method:'POST'}, '启动 Codex 登录失败');
        for(let i = 0; i < 450; i++){
            if(generation !== codexLoginGeneration) return;
            const data = result.data;
            const canAuthorize = data.running && data.verification_uri === 'https://auth.openai.com/codex/device'
                && /^[A-Z0-9]{4}-[A-Z0-9]{4}$/.test(data.user_code || '');
            if(box){
                box.replaceChildren();
                box.hidden = !data.running;
                if(canAuthorize){
                    const link = document.createElement('a');
                    link.href = data.verification_uri; link.target = '_blank'; link.rel = 'noopener noreferrer';
                    link.textContent = '打开 OpenAI 授权页面';
                    const code = document.createElement('strong'); code.textContent = `用户代码：${data.user_code}`;
                    box.append(link, code);
                } else if(data.running) box.textContent = '正在等待可验证的授权信息';
            }
            if(!data.running){
                if(data.logged_in === true){
                    codexLoginInfo.textContent = '最近一次登录成功';
                    setCodexStatus('最近一次登录成功', true);
                } else if(data.last_operation_failed){
                    setCodexStatus('Codex 设备授权失败，登录状态未知。请检查服务器能否访问 OpenAI 后重试。', null);
                } else {
                    setCodexStatus('登录未完成，状态未知', null);
                }
                return;
            }
            setCodexStatus(canAuthorize ? '等待本人授权...' : '正在等待 Codex 返回设备授权码...', null);
            await new Promise(resolve => setTimeout(resolve, 2000));
            if(generation !== codexLoginGeneration) return;
            if(document.visibilityState === 'hidden'){
                if(box){ box.replaceChildren(); box.hidden = true; }
                return;
            }
            result = await requestJson('/api/cli/codex/login', undefined, '读取 Codex 登录状态失败');
        }
        setCodexStatus('等待超时，登录状态未知', null);
    } catch(e){ if(generation === codexLoginGeneration) setCodexStatus(e.message || 'Codex 登录失败', false); }
    finally {
        if(generation === codexLoginGeneration) stopCodexWaiting();
    }
}
function openCodexHelp(){
    if(!codexHelpOverlay) return;
    codexHelpOverlay.style.display = 'flex';
    loadCodexHelp();
}
function closeCodexHelp(){
    if(codexHelpOverlay) codexHelpOverlay.style.display = 'none';
}
async function loadCodexHelp(){
    if(!codexHelpOutput) return;
    codexHelpOutput.textContent = '加载中...';
    try {
        const command = codexHelpCommand?.value || '';
        const {data} = await requestJson('/api/codex/help', {
            method:'POST',
            headers:{'Content-Type':'application/json'},
            body:JSON.stringify({command})
        }, '加载帮助失败');
        codexHelpOutput.textContent = data.text || prettyJson(data.raw);
    } catch(e){
        codexHelpOutput.textContent = e.message || String(e);
    }
}
let googleStatusRevision = 0;
function setGeminiCliStatus(text, ok=null){
    googleStatusRevision++;
    if(!geminiCliStatus) return;
    geminiCliStatus.textContent = text || '未检测';
    geminiCliStatus.classList.toggle('ok', ok === true);
    geminiCliStatus.classList.toggle('bad', ok === false);
    setProviderRuntimeStatus('gemini-cli', ok === true ? 'ok' : ok === false ? 'error' : 'warn', text || '未检测');
    updateCliSidebarStatus('gemini-cli');
}
async function refreshGeminiCliStatus(showInfo=true, selectedOverride=null){
    if(!geminiCliPanel || geminiCliPanel.hidden) return;
    const generation = googleSelectionGeneration;
    setGeminiCliStatus('检测中...');
    const revision = googleStatusRevision;
    try {
        const choice = document.getElementById('googleCliChoice');
        let selected = choice?.value || 'gemini';
        try {
            const config = await requestJson('/api/cli/setup', undefined, '读取 CLI 配置失败');
            if(generation !== googleSelectionGeneration) return;
            selected = selectedOverride || config.data.google_cli;
            if(choice) choice.value = selected;
        } catch(_) { /* 非治理角色仅使用本次界面的选择。 */ }
        if(generation !== googleSelectionGeneration) return;
        selected = selected === 'agy' ? 'agy' : 'gemini';
        const {data} = await discoverCli(selected, '读取 Gemini / Antigravity CLI 状态失败');
        if(generation !== googleSelectionGeneration) return;
        if(showInfo && revision !== googleStatusRevision) return;
        if(showInfo && !data.installed){ setGeminiCliStatus('路径未发现', null); await installSelectedGoogleCli(); return; }
        let probe = null;
        if(showInfo && data.installed) probe = (await probeCli(selected, '检测 CLI 失败')).data;
        if(generation !== googleSelectionGeneration) return;
        // 迟到的路径信息可以补全说明，但不能覆盖用户刚收到的权限提示。
        if(revision === googleStatusRevision) setGeminiCliStatus(probe ? (probe.state === 'ready' ? `可运行${probe.version ? ` · ${probe.version}` : ' · 版本未知'}` : '无法运行') : (data.installed ? '路径已发现' : '路径未发现'), probe ? probe.state === 'ready' : null);
        if(geminiCliInfo){
            const parts = [];
            parts.push(`${data.command} · ${data.installed ? '路径已发现' : '路径未发现'} · 可执行与登录状态未知 · 生成未接入`);
            if(data.command_candidates?.length) parts.push(`命令候选：${data.command_candidates.join(' / ')}`);
            if(data.version) parts.push(data.version);
            if(data.path) parts.push(data.path);
            if(data.message) parts.push(data.message);
            geminiCliInfo.textContent = parts.join(' · ');
        }
    } catch(e){
        if(generation !== googleSelectionGeneration) return;
        if(revision !== googleStatusRevision) return;
        setGeminiCliStatus(degradationLabel(e, '检测失败'), false);
        if(geminiCliInfo) geminiCliInfo.textContent = e.message || String(e);
    }
}
function openGeminiCliHelp(){
    if(!geminiCliHelpOverlay) return;
    geminiCliHelpOverlay.style.display = 'flex';
    loadGeminiCliHelp();
}
function closeGeminiCliHelp(){
    if(geminiCliHelpOverlay) geminiCliHelpOverlay.style.display = 'none';
}
async function loadGeminiCliHelp(){
    if(!geminiCliHelpOutput) return;
    geminiCliHelpOutput.textContent = '加载中...';
    try {
        const command = geminiCliHelpCommand?.value || '';
        const {data} = await requestJson('/api/gemini-cli/help', {
            method:'POST',
            headers:{'Content-Type':'application/json'},
            body:JSON.stringify({command})
        }, '加载帮助失败');
        geminiCliHelpOutput.textContent = data.text || prettyJson(data.raw);
    } catch(e){
        geminiCliHelpOutput.textContent = e.message || String(e);
    }
}
function currentProviderApiKey(item){
    return keyInput.value.trim();
}
function normalizeImageRequestMode(value){
    const mode = String(value || '').trim().toLowerCase();
    return ['openai', 'openai-json', 'openai-video-proxy', 'openai-responses', 'openai-async-image', 'tudou-async', 'newapi-sync-image'].includes(mode) ? mode : 'openai';
}
function normalizeImageEditRoute(value){
    const route = String(value || '').trim().toLowerCase();
    return ['general', 'auto', 'chat'].includes(route) ? route : 'general';
}
function imageRequestModeLabel(mode){
    const normalized = normalizeImageRequestMode(mode);
    if(normalized === 'openai-json') return 'OpenAI JSON';
    if(normalized === 'openai-video-proxy') return 'OpenAI 中转';
    if(normalized === 'openai-responses') return 'OpenAI RS';
    if(normalized === 'openai-async-image') return 'OpenAI 异步图片';
    if(normalized === 'tudou-async') return '土豆 GPT-Image-2 异步';
    if(normalized === 'newapi-sync-image') return '中转 / New API同步';
    return 'OpenAI 标准';
}
function applyDetectedImageRequestMode(mode){
    const item = provider();
    if(!item || !imageRequestModeInput) return false;
    const detected = normalizeImageRequestMode(mode);
    const changed = normalizeImageRequestMode(item.image_request_mode) !== detected || normalizeImageRequestMode(imageRequestModeInput.value) !== detected;
    imageRequestModeInput.value = detected;
    item.image_request_mode = detected;
    return changed;
}
function applyDetectedProtocol(protocol){
    const item = provider();
    const detected = String(protocol || '').toLowerCase();
    if(!item || !protocolInput || !API_PROTOCOLS.includes(detected)) return false;
    if(String(protocolInput.value || '').toLowerCase() === detected && String(item.protocol || '').toLowerCase() === detected) return false;
    protocolInput.value = detected;
    item.protocol = detected;
    item.base_url = CLI_PROTOCOLS.has(detected) ? '' : (baseInput?.value.trim() || item.base_url || '');
    if(detected === 'volcengine'){
        item.video_models = unique(item.video_models || []);
        item.volcengine_project_name = item.volcengine_project_name || VOLCENGINE_DEFAULT_PROJECT_NAME;
        item.volcengine_region = item.volcengine_region || VOLCENGINE_DEFAULT_REGION;
    }
    applyCliProtocolFields(item, detected);
    clearAllModelRowErrors();
    protocolInput.dispatchEvent(new Event('change'));
    return true;
}


let providerProbePending = false;
const modelProbeEndpoints = Object.freeze({
    'fetch-models': '/api/providers/fetch-models',
    'test-connection': '/api/providers/test-connection',
    'probe-async': '/api/providers/probe-async',
});
function supportsHttpModelDiscovery(item){
    return ['openai','apimart','grok','gemini'].includes(String(item?.protocol || 'openai').toLowerCase());
}
function supportsModelDiscovery(item){
    const proto = String(item?.protocol || 'openai').toLowerCase();
    return supportsHttpModelDiscovery(item) || CLI_PROTOCOLS.has(proto);
}
function updateProbeAvailability(){
    const item = provider();
    const supported = supportsHttpModelDiscovery(item);
    const discoverySupported = supportsModelDiscovery(item);
    const isCli = CLI_PROTOCOLS.has(String(item?.protocol || '').toLowerCase());
    const busy = providerProbePending || providerSavePending;
    // HTTP 专属探测按钮在 CLI 下保持 hidden + disabled；拉取模型与选择器对所有平台（含 CLI）可见可用。
    ['testUrlBtn','probeAsyncBtn'].forEach(id => {
        const button = document.getElementById(id);
        if(!button) return;
        button.hidden = isCli;
        button.disabled = !supported || busy;
        button.setAttribute('aria-busy', String(busy));
    });
    const fetchButton = document.getElementById('fetchModelsBtn');
    const isLibtvProvider = String(item?.protocol || '').toLowerCase() === 'libtv';
    if(fetchButton){
        fetchButton.hidden = false;
        fetchButton.disabled = !discoverySupported || busy || (isLibtvProvider && libtvProfileForbidden);
        fetchButton.setAttribute('aria-busy', String(busy));
    }
    const toolbarActions = document.getElementById('modelsToolbarActions');
    if(toolbarActions) toolbarActions.hidden = false;
    const notice = document.getElementById('probeSupportNote');
    if(notice) notice.textContent = (isLibtvProvider && libtvProfileForbidden)
        ? '当前角色无权读取 LibTV 账户与模型目录，请联系管理员配置。'
        : supported
        ? '目录探测只验证模型可见性；分类为建议，图片、聊天和视频生成能力仍需实际验证。'
        : isCli
        ? tr('api.cliProbeUnsupported')
        : '当前未接入该协议的模型目录探测；请手动配置控制台模型 ID，生成能力另行验证。';
    const pickerButton = document.getElementById('openPickerBtn');
    if(pickerButton){
        pickerButton.hidden = false;
        pickerButton.disabled = !item || lastFetchedProviderId !== item.id || !lastFetchedAll.length;
        pickerButton.style.removeProperty('opacity');
    }
}
async function syncKlingProfileSelector(item){
    const select = document.getElementById('cliProfileIdInput');
    const notice = document.getElementById('klingCliProfileNotice');
    if(!select || !item) return;
    const savedProfileId = String(item.cli_profile_id || 'default').trim() || 'default';
    const renderOptions = (profiles) => {
        const list = Array.isArray(profiles) ? profiles : [];
        const seen = new Set();
        const opts = [];
        list.forEach(p => {
            const pid = String(p?.profile_id || '').trim();
            if(!pid || seen.has(pid)) return;
            seen.add(pid);
            const regionTag = p?.region ? ` · ${p.region}` : '';
            const label = p?.label ? `${pid}（${p.label}${regionTag}）` : `${pid}${regionTag}`;
            opts.push({ value: pid, label });
        });
        if(!seen.has('default')){
            opts.unshift({ value: 'default', label: 'default（默认档案）' });
            seen.add('default');
        }
        if(!seen.has(savedProfileId)){
            opts.push({ value: savedProfileId, label: `${savedProfileId}（当前绑定）` });
        }
        select.innerHTML = opts.map(o => `<option value="${escapeAttr(o.value)}">${escapeHtml(o.label)}</option>`).join('');
        select.value = savedProfileId;
    };
    renderOptions([]);
    if(notice){ notice.hidden = true; notice.textContent = ''; }
    klingProviderProfileGen += 1;
    const gen = klingProviderProfileGen;
    if(klingProviderProfileAbort){
        try { klingProviderProfileAbort.abort(); } catch(_) {}
    }
    const ctrl = typeof AbortController === 'function' ? new AbortController() : null;
    klingProviderProfileAbort = ctrl;
    try {
        const {data} = await requestJson('/api/cli/kling/profiles', {
            method: 'GET',
            signal: ctrl?.signal,
        }, '读取可灵 CLI 档案列表失败');
        if(gen !== klingProviderProfileGen || selectedId !== item.id) return;
        renderOptions(data?.profiles || []);
        select.disabled = false;
        if(notice){ notice.hidden = true; notice.textContent = ''; }
    } catch(err){
        if(err?.name === 'AbortError' || gen !== klingProviderProfileGen || selectedId !== item.id) return;
        select.value = savedProfileId;
        if(err?.status === 403){
            select.disabled = true;
            if(notice){
                notice.hidden = false;
                notice.textContent = '当前角色无权查看或变更可灵 CLI 档案，已以只读模式保留当前绑定档案与视频模型。';
            }
        } else if(notice){
            notice.hidden = false;
            notice.textContent = `档案列表暂不可用（${err?.message || '请稍后重试'}），已保留当前绑定档案。`;
        }
    } finally {
        if(klingProviderProfileAbort === ctrl) klingProviderProfileAbort = null;
    }
}
function updateCliProfileFromInput(){
    const item = provider();
    if(!item || !cliProfileInput) return;
    if(String(item.protocol || '').toLowerCase() !== 'libtv') return;
    item.cli_profile_id = String(cliProfileInput.value || 'default').trim() || 'default';
    renderProviderList();
    updateDirtyState();
}
function renderCliProfileSelectOptions(currentId, profiles, forbidden){
    if(!cliProfileInput) return;
    const normalizedCurrent = String(currentId || 'default').trim() || 'default';
    const seen = new Set();
    const options = [];
    (Array.isArray(profiles) ? profiles : []).forEach(entry => {
        const pid = String(entry?.profile_id || entry?.id || '').trim();
        if(!pid || seen.has(pid)) return;
        seen.add(pid);
        const label = String(entry?.label || entry?.display_name || pid).trim();
        const suffix = entry?.logged_in === true ? '（已登录）' : (entry?.logged_in === false ? '（未登录）' : '');
        options.push({ value: pid, text: label !== pid ? `${label} (${pid})${suffix}` : `${pid}${suffix}` });
    });
    if(!seen.has(normalizedCurrent)){
        options.unshift({ value: normalizedCurrent, text: normalizedCurrent === 'default' ? 'default（默认账户）' : `${normalizedCurrent}（当前绑定）` });
    }
    cliProfileInput.innerHTML = options.map(opt => `<option value="${escapeAttr(opt.value)}">${escapeHtml(opt.text)}</option>`).join('');
    cliProfileInput.value = normalizedCurrent;
    cliProfileInput.disabled = Boolean(forbidden);
    if(cliProfileHint){
        cliProfileHint.textContent = forbidden
            ? '当前角色无权读取 LibTV 账户目录，已只读显示当前绑定档案；请联系管理员配置。'
            : '绑定已登录的 LibTV CLI 账户档案，多个平台项可分别绑定不同账户。';
    }
}
async function loadLibtvProfileOptionsForProvider(item){
    if(!item || !cliProfileInput) return;
    const targetProviderId = item.id;
    const currentProfileId = String(item.cli_profile_id || 'default').trim() || 'default';
    const myGen = ++libtvProviderProfileGen;
    libtvProfileForbidden = false;
    renderCliProfileSelectOptions(currentProfileId, [], false);
    try {
        const { data } = await requestJson('/api/cli/libtv/profiles', { method: 'GET' }, '读取 LibTV 账户列表失败');
        if(myGen !== libtvProviderProfileGen || selectedId !== targetProviderId) return;
        libtvProfileForbidden = false;
        const profiles = Array.isArray(data?.profiles) ? data.profiles : (Array.isArray(data) ? data : []);
        renderCliProfileSelectOptions(currentProfileId, profiles, false);
        updateProbeAvailability();
    } catch(error){
        if(myGen !== libtvProviderProfileGen || selectedId !== targetProviderId) return;
        if(error?.status === 403){
            libtvProfileForbidden = true;
            renderCliProfileSelectOptions(currentProfileId, [], true);
            updateProbeAvailability();
            return;
        }
        libtvProfileForbidden = false;
        renderCliProfileSelectOptions(currentProfileId, [], false);
        updateProbeAvailability();
    }
}
function normalizeLibtvModelsToProbePayload(rawModels){
    const list = Array.isArray(rawModels) ? rawModels : (Array.isArray(rawModels?.models) ? rawModels.models : []);
    const all = [];
    const modelNames = {};
    const seen = new Set();
    list.forEach(entry => {
        if(!entry || typeof entry !== 'object') return;
        const key = String(entry.key || entry.id || '').trim();
        if(!key || /\s|[\x00-\x1f]/.test(key) || seen.has(key)) return;
        seen.add(key);
        all.push(key);
        const displayName = String(entry.name || key).trim() || key;
        modelNames[key] = displayName;
    });
    return {
        ok: true,
        all,
        image_models: [],
        chat_models: [],
        video_models: all.slice(),
        audio_models: [],
        model_names: modelNames,
        model_names_by_kind: { image: {}, chat: {}, video: { ...modelNames }, audio: {} },
        message: all.length ? `已从 LibTV CLI 读取 ${all.length} 个视频模型。` : '当前 LibTV 账户未返回可用视频模型。',
    };
}
async function performModelProbe(kind){
    normalizeProviderBaseInput();
    const item = provider();
    if(!item || providerProbePending || providerSavePending) return;
    syncEditor();
    const protocol = String(item.protocol || 'openai').toLowerCase();
    if(kind === 'fetch-models' && protocol === 'kling'){
        const profileId = String(item.cli_profile_id || 'default').trim() || 'default';
        klingProviderModelsGen += 1;
        const gen = klingProviderModelsGen;
        if(klingProviderModelsAbort){
            try { klingProviderModelsAbort.abort(); } catch(_) {}
        }
        const ctrl = typeof AbortController === 'function' ? new AbortController() : null;
        klingProviderModelsAbort = ctrl;
        providerProbePending = true;
        updateProbeAvailability();
        setStatus('正在读取可灵 CLI 账号可用视频模型…');
        showVerifyResult('<span class="verify-detail">正在读取可灵 CLI 账号可用视频模型…</span>');
        try {
            const {data} = await requestJson(`/api/cli/kling/models?profile_id=${encodeURIComponent(profileId)}`, {
                method: 'GET',
                signal: ctrl?.signal,
            }, '读取可灵 CLI 模型目录失败');
            if(gen !== klingProviderModelsGen || selectedId !== item.id) return;
            const t2v = data?.commands?.text_to_video || data?.commands?.['text-to-video'] || data?.availableModels?.text_to_video || data?.availableModels?.['text-to-video'] || data?.body?.availableModels?.text_to_video || data?.body?.availableModels?.['text-to-video'] || {};
            const rawModels = Array.isArray(t2v?.models) ? t2v.models : (Array.isArray(t2v) ? t2v : []);
            const videoModels = [];
            const modelNames = {};
            rawModels.forEach(entry => {
                if(typeof entry === 'string' && entry.trim()){
                    videoModels.push(entry.trim());
                } else if(entry && typeof entry === 'object'){
                    const mid = String(entry.id || entry.model || entry.name || '').trim();
                    if(mid){
                        videoModels.push(mid);
                        if(entry.label || entry.display_name) modelNames[mid] = String(entry.label || entry.display_name);
                    }
                }
            });
            const normalized = {
                ok: true,
                all: videoModels, models: videoModels,
                image_models: [],
                chat_models: [],
                video_models: videoModels,
                audio_models: [],
                model_names: modelNames,
                message: `已从可灵档案 ${profileId} 读取 ${videoModels.length} 个文生视频模型`,
            };
            setFetchedModelState(normalized);
            const openButton = document.getElementById('openPickerBtn');
            if(openButton){ openButton.disabled = lastFetchedAll.length === 0; openButton.style.removeProperty('opacity'); }
            setProviderRuntimeStatus(item.id, 'ok', `可灵目录 (${videoModels.length})`);
            renderProviderList();
            showVerifyResult(`<div class="verify-summary-card"><div class="verify-success">${escapeHtml(normalized.message)}</div></div>`);
            setStatus(normalized.message, 'success');
            if(lastFetchedAll.length) openModelPicker();
        } catch(error){
            if(error?.name === 'AbortError' || gen !== klingProviderModelsGen || selectedId !== item.id) return;
            const msg = error?.status === 403
                ? '当前角色无权拉取可灵 CLI 模型目录（403），已保留当前已配置的视频模型。'
                : degradationLabel(error, error.message || '读取可灵 CLI 模型目录失败');
            setProviderRuntimeStatus(item.id, 'error', error?.status === 403 ? '只读权限' : '探测失败');
            renderProviderList();
            setStatus(msg, error?.status === 403 ? 'warning' : 'error');
            showVerifyResult(`<div class="verify-summary-card"><div class="verify-error">${escapeHtml(msg)}</div></div>`);
        } finally {
            if(klingProviderModelsAbort === ctrl) klingProviderModelsAbort = null;
            providerProbePending = false;
            updateProbeAvailability();
        }
        return;
    }
    const isCliFetch = kind === 'fetch-models' && CLI_PROTOCOLS.has(protocol);
    if(!isCliFetch && !supportsHttpModelDiscovery(item)){
        setStatus('该协议的HTTP模型目录探测未接入，请查看专用面板或手动配置模型。', 'warning');
        return;
    }
    if(!isCliFetch){
        if(!baseInput.value.trim()){ setStatus('请先填写请求地址', 'warning'); baseInput.focus(); return; }
        if(!validateEditor() || !checkAutofillReview()) return;
    }
    const profileId = protocol === 'libtv' ? (String(item.cli_profile_id || 'default').trim() || 'default') : '';
    const myFetchGen = ++libtvModelFetchGen;
    const payload = isCliFetch
        ? {base_url:'', provider_id:item.id, protocol}
        : {base_url:baseInput.value.trim(), api_key:currentProviderApiKey(item),
            provider_id:item.id, protocol,
            image_request_mode:imageRequestModeInput?.value || item.image_request_mode || 'openai'};
    const revision = providerRevision;
    const isCurrentProbe = () => selectedId === payload.provider_id && providerRevision === revision
        && myFetchGen === libtvModelFetchGen
        && String(provider()?.protocol || 'openai').toLowerCase() === payload.protocol
        && (protocol !== 'libtv' || (String(provider()?.cli_profile_id || 'default').trim() || 'default') === profileId)
        && (isCliFetch || (baseInput.value.trim() === payload.base_url && currentProviderApiKey(provider()) === payload.api_key));
    providerProbePending = true;
    updateProbeAvailability();
    setStatus(isCliFetch ? '正在读取 CLI 支持的模型类别…' : '正在同步读取上游模型目录…');
    showVerifyResult(`<span class="verify-detail">${isCliFetch ? '正在读取 CLI 支持的模型类别…' : '正在同步读取模型目录…'}</span>`);
    try {
        let data;
        if(isCliFetch && protocol === 'libtv'){
            const resp = await requestJson(
                `/api/cli/libtv/models?type=video&profile_id=${encodeURIComponent(profileId)}`,
                { method: 'GET' },
                '读取 LibTV 视频模型目录失败'
            );
            libtvProfileForbidden = false;
            data = normalizeLibtvModelsToProbePayload(resp.data);
        } else {
            const resp = await requestJson(modelProbeEndpoints[kind], {method:'POST',
                headers:{'Content-Type':'application/json'}, body:JSON.stringify(payload)}, '模型目录探测失败');
            data = resp.data;
        }
        if(!isCurrentProbe()){
            setStatus('配置已变化，请重新探测当前平台。', 'warning');
            return;
        }
        const ok = data.ok === true;
        const className = ok ? 'verify-success' : 'verify-error';
        const message = data.message || (ok ? '模型目录已可见，生成能力尚未验证。' : '未取得可用模型目录。');
        if(ok && kind !== 'probe-async'){
            setFetchedModelState(data);
            const openButton = document.getElementById('openPickerBtn');
            if(openButton){ openButton.disabled = lastFetchedAll.length === 0; openButton.style.removeProperty('opacity'); }
            setProviderRuntimeStatus(item.id, 'ok', lastFetchedAll.length ? `目录可用 (${lastFetchedAll.length})` : '地址已验证');
        } else {
            setProviderRuntimeStatus(item.id, ok ? 'ok' : 'error', ok ? '探测通过' : '探测异常');
        }
        renderProviderList();
        const pickerQuickBtn = (ok && kind !== 'probe-async' && lastFetchedAll.length)
            ? `<button class="hw-btn hw-btn-sm hw-btn-gold" type="button" onclick="openModelPicker()">${escapeHtml(trf('api.probeOpenPicker', {count: lastFetchedAll.length}))}</button>`
            : '';
        showVerifyResult(`<div class="verify-summary-card">
            <div class="verify-summary-head">
                <div class="${className}">${escapeHtml(message)}</div>
                ${pickerQuickBtn}
            </div>
            <div class="verify-detail">同步探测已结束 · 目录适配器：${escapeHtml(payload.protocol)}${ok && lastFetchedAll.length ? ` · 已发现 ${lastFetchedAll.length} 个模型` : ''} · 生成能力尚未验证</div>
            ${kind === 'probe-async' ? `<details class="verify-response"><summary>查看已完成探测的摘要</summary><pre>${escapeHtml(JSON.stringify(data.raw || {},null,2))}</pre></details>` : ''}
        </div>`);
        setStatus(message, ok ? 'success' : 'error');
        if(ok && kind !== 'probe-async'){
            setStatus(`已读取 ${lastFetchedAll.length} 个模型；分类为建议，选择后保存配置，生成能力尚未验证。`, 'success');
            if(kind === 'fetch-models' && lastFetchedAll.length) openModelPicker();
        }
    } catch(error){
        if(!isCurrentProbe()) return;
        if(protocol === 'libtv' && error?.status === 403){
            libtvProfileForbidden = true;
            renderCliProfileSelectOptions(profileId, [], true);
        }
        const message = (protocol === 'libtv' && error?.status === 403)
            ? '当前角色无权读取 LibTV 模型目录，请联系管理员配置。'
            : degradationLabel(error, error.message || '模型目录探测失败');
        setProviderRuntimeStatus(item.id, 'error', '探测失败');
        renderProviderList();
        setStatus(message, 'error');
        showVerifyResult(`<div class="verify-summary-card"><div class="verify-error">${escapeHtml(message)}；已保留当前协议与图片接口配置。</div></div>`);
    } finally {
        providerProbePending = false;
        updateProbeAvailability();
    }
}
async function probeAsync(){ return performModelProbe('probe-async'); }
async function testConnection(){ return performModelProbe('test-connection'); }
let lastFetchedAll = [];          // 全部模型 id 列表
let lastFetchedProviderId = '';
let lastFetchedSuggestion = null; // 后端自动分类建议
let lastFetchedModelNames = {};   // {模型 id: 官方完整展示名}
let lastFetchedModelNamesByKind = { image: {}, video: {}, audio: {}, chat: {} };
let lastFetchedModelDescriptions = {};   // {模型 id: 官方中文介绍}
let lastFetchedModelDescriptionsByKind = { image: {}, video: {}, audio: {}, chat: {} };

const PICKER_COLUMN_ORDER = Object.freeze(['image', 'video', 'audio', 'chat']);
const PICKER_COLUMN_LABELS = Object.freeze({
    image: '图像',
    video: '视频',
    audio: '音频',
    chat: 'LLM',
});

function setFetchedModelState(data){
    lastFetchedProviderId = selectedId;
    lastFetchedAll = Array.isArray(data?.all) ? data.all : [];
    lastFetchedSuggestion = {
        image: new Set(data?.image_models || []),
        video: new Set(data?.video_models || []),
        audio: new Set(data?.audio_models || []),
        chat: new Set(data?.chat_models || []),
    };
    lastFetchedModelNames = (data?.model_names && typeof data.model_names === 'object') ? {...data.model_names} : {};
    const byKind = (data?.model_names_by_kind && typeof data.model_names_by_kind === 'object') ? data.model_names_by_kind : {};
    lastFetchedModelNamesByKind = {
        image: (byKind.image && typeof byKind.image === 'object') ? {...byKind.image} : {},
        video: (byKind.video && typeof byKind.video === 'object') ? {...byKind.video} : {},
        audio: (byKind.audio && typeof byKind.audio === 'object') ? {...byKind.audio} : {},
        chat: (byKind.chat && typeof byKind.chat === 'object') ? {...byKind.chat} : {},
    };
    lastFetchedModelDescriptions = (data?.model_descriptions && typeof data.model_descriptions === 'object') ? {...data.model_descriptions} : {};
    const descByKind = (data?.model_descriptions_by_kind && typeof data.model_descriptions_by_kind === 'object') ? data.model_descriptions_by_kind : {};
    lastFetchedModelDescriptionsByKind = {
        image: (descByKind.image && typeof descByKind.image === 'object') ? {...descByKind.image} : {},
        video: (descByKind.video && typeof descByKind.video === 'object') ? {...descByKind.video} : {},
        audio: (descByKind.audio && typeof descByKind.audio === 'object') ? {...descByKind.audio} : {},
        chat: (descByKind.chat && typeof descByKind.chat === 'object') ? {...descByKind.chat} : {},
    };
}
function formatJimengOfficialName(raw, kind = ''){
    const lower = String(raw || '').trim().toLowerCase();
    if(kind === 'image'){
        const m = raw.match(/^(\d+(?:\.\d+)?)\s*(pro|fast|mini|lite|vip)?$/i);
        if(m){
            const suffix = m[2] ? (m[2].toLowerCase() === 'vip' ? 'VIP' : m[2][0].toUpperCase() + m[2].slice(1).toLowerCase()) : '';
            return suffix ? `Seedream ${m[1]} ${suffix}` : `Seedream ${m[1]}`;
        }
    }
    if(kind === 'video'){
        const sm = lower.match(/^seedance\s*(\d+(?:\.\d+)?)\s*(pro|fast|mini|lite)?(?:[_\s-]*(vip))?$/);
        if(sm){
            const parts = ['Seedance', sm[1]];
            if(sm[2]) parts.push(sm[2][0].toUpperCase() + sm[2].slice(1));
            if(sm[3]) parts.push('VIP');
            return parts.join(' ');
        }
        const lm = lower.match(/^(\d+(?:\.\d+)?)[_\s-]*(pro|fast|mini|lite)?(?:[_\s-]*(vip))?$/);
        if(lm){
            const parts = ['即梦视频', lm[1]];
            if(lm[2]) parts.push(lm[2][0].toUpperCase() + lm[2].slice(1));
            if(lm[3]) parts.push('VIP');
            return parts.join(' ');
        }
    }
    return '';
}
function modelDisplayName(model, item, kind = ''){
    const raw = String(model || '').trim();
    if(!raw) return '';
    if(kind && lastFetchedModelNamesByKind?.[kind]?.[raw]) return String(lastFetchedModelNamesByKind[kind][raw]);
    if(lastFetchedProviderId === item?.id && lastFetchedModelNames?.[raw]) return String(lastFetchedModelNames[raw]);
    if(item?.model_names && typeof item.model_names === 'object' && item.model_names[raw]) return String(item.model_names[raw]);
    if(String(item?.protocol || '').toLowerCase() === 'jimeng'){
        const official = formatJimengOfficialName(raw, kind);
        if(official) return official;
    }
    return raw;
}
function modelDescription(model, item, kind = ''){
    const raw = String(model || '').trim();
    if(!raw) return '';
    if(kind && lastFetchedModelDescriptionsByKind?.[kind]?.[raw]) return String(lastFetchedModelDescriptionsByKind[kind][raw]);
    if(lastFetchedProviderId === item?.id && lastFetchedModelDescriptions?.[raw]) return String(lastFetchedModelDescriptions[raw]);
    if(item?.model_descriptions && typeof item.model_descriptions === 'object' && item.model_descriptions[raw]) return String(item.model_descriptions[raw]);
    return '';
}
function modelNewestSortTuple(modelId, cat = ''){
    const lower = String(modelId || '').trim().toLowerCase();
    const familyBoost = (cat === 'video' && lower.includes('seedance')) ? 1 : 0;
    let dateVal = 0;
    let withoutDate = lower;
    const ymd = lower.match(/(20[2-9]\d)[-._]?([01]\d)[-._]?([0-3]\d)/);
    if(ymd){
        dateVal = Number(`${ymd[1]}${ymd[2]}${ymd[3]}`) || 0;
        withoutDate = lower.slice(0, ymd.index) + ' ' + lower.slice(ymd.index + ymd[0].length);
    } else {
        const md = lower.match(/(?<![0-9])([01]\d)-([0-3]\d)(?![0-9])/);
        if(md){
            dateVal = Number(`2025${md[1]}${md[2]}`) || 0;
            withoutDate = lower.slice(0, md.index) + ' ' + lower.slice(md.index + md[0].length);
        }
    }
    let major = 0;
    let minor = 0;
    const re = /(?<![a-z0-9.])(\d{1,2})(?:[._-](\d{1,2}))?(?![0-9])/gi;
    let match;
    while((match = re.exec(withoutDate)) !== null){
        const candMajor = Number(match[1]) || 0;
        const candMinor = match[2] !== undefined ? (Number(match[2]) || 0) : 0;
        if(candMajor > major || (candMajor === major && candMinor > minor)){
            major = candMajor;
            minor = candMinor;
        }
    }
    const isVip = /(?<![a-z])vip(?![a-z])/i.test(lower) ? 1 : 0;
    let tier = 1;
    if(/(?<![a-z])(?:ultra|opus|max)(?![a-z])/i.test(lower)) tier = 4;
    else if(/(?<![a-z])(?:pro|sonnet|hd|high|plus)(?![a-z])/i.test(lower)) tier = 3;
    else if(/(?<![a-z])(?:fast|turbo|flash)(?![a-z])/i.test(lower)) tier = 2;
    else if(/(?<![a-z])(?:mini|lite|nano|haiku)(?![a-z])/i.test(lower)) tier = 0;
    return [familyBoost, major, minor, dateVal, isVip, tier, lower];
}
function compareModelsNewestFirst(a, b, cat = ''){
    const ta = modelNewestSortTuple(a, cat);
    const tb = modelNewestSortTuple(b, cat);
    for(let i = 0; i < 6; i++){
        if(ta[i] !== tb[i]) return tb[i] - ta[i];
    }
    return ta[6].localeCompare(tb[6]);
}

async function fetchModels(){ return performModelProbe('fetch-models'); }

// —— 模型选择器浮层 ——
// 按「分类::模型ID」建键，避免跨分类同 ID（如 3.0 同时属于图像与视频）互相覆盖；勾选 = 纳入该分类
let pickerState = { entries: {}, selected: {} };
let pickerInitialStateJson = '';
let pickerVisibleKeys = [];
function pickerEntryKey(cat, id){ return `${cat}::${id}`; }
function openModelPicker(){
    const item = provider();
    if(!item || lastFetchedProviderId !== item.id || !lastFetchedAll.length){ alert('请先读取当前平台的模型目录'); return; }
    const existing = {
        image: new Set(item.image_models || []),
        video: new Set(item.video_models || []),
        audio: new Set(item.audio_models || []),
        chat: new Set(item.chat_models || []),
    };
    pickerState = { entries: {}, selected: {} };
    const seenIds = new Set();
    const addEntry = (cat, rawId) => {
        const id = String(rawId || '').trim();
        if(!id) return;
        const key = pickerEntryKey(cat, id);
        if(!pickerState.entries[key]){
            pickerState.entries[key] = { key, id, cat };
            pickerState.selected[key] = existing[cat].has(id);
        }
        seenIds.add(id);
    };
    PICKER_COLUMN_ORDER.forEach(cat => {
        (lastFetchedSuggestion?.[cat] || []).forEach(id => addEntry(cat, id));
    });
    // 未命中分类建议的拉取模型默认归入 LLM 列，确保不丢失任何上游模型。
    lastFetchedAll.forEach(id => {
        const clean = String(id || '').trim();
        if(clean && !seenIds.has(clean)) addEntry('chat', clean);
    });
    pickerInitialStateJson = JSON.stringify(pickerState);
    const overlay = document.getElementById('modelPickerOverlay');
    overlay.style.display = 'flex';
    renderModelPicker();
    // 异步目录响应开窗不经过同步触发控件，立即把键盘焦点送入模态框。
    overlay.querySelector('[data-picker-close]')?.focus({preventScroll: true});
}
function closeModelPicker(){
    if(JSON.stringify(pickerState) !== pickerInitialStateJson && !window.confirm('放弃尚未应用的模型选择？')) return;
    document.getElementById('modelPickerOverlay').style.display = 'none';
}
function renderModelPicker(){
    const item = provider();
    const groups = { image: [], video: [], audio: [], chat: [] };
    const totals = { all: 0, image: 0, video: 0, audio: 0, chat: 0 };
    const selecteds = { all: 0, image: 0, video: 0, audio: 0, chat: 0 };
    Object.values(pickerState.entries).forEach(entry => {
        if(!groups[entry.cat]) return;
        groups[entry.cat].push(entry);
        totals[entry.cat]++;
        totals.all++;
        if(pickerState.selected[entry.key]){
            selecteds[entry.cat]++;
            selecteds.all++;
        }
    });
    PICKER_COLUMN_ORDER.forEach(cat => {
        groups[cat].sort((a, b) => compareModelsNewestFirst(
            modelDisplayName(a.id, item, cat) || a.id,
            modelDisplayName(b.id, item, cat) || b.id,
            cat
        ));
    });
    const activeCols = PICKER_COLUMN_ORDER.filter(cat => groups[cat].length > 0);
    pickerVisibleKeys = [];
    document.getElementById('pickerCount').textContent = `共 ${totals.all} 个模型 · ${activeCols.length} 个分类`;
    const colsHtml = activeCols.map(cat => {
        const rowsHtml = groups[cat].map(entry => {
            const index = pickerVisibleKeys.length;
            pickerVisibleKeys.push(entry.key);
            const checked = Boolean(pickerState.selected[entry.key]);
            const label = modelDisplayName(entry.id, item, cat);
            const description = modelDescription(entry.id, item, cat);
            const showRawId = !description && label && label !== entry.id && String(item?.protocol || '').toLowerCase() !== 'jimeng';
            const subtitle = description || (showRawId ? entry.id : '');
            const rowTitle = description ? `${label || entry.id} · ${description}` : (label || entry.id);
            return `
                <button type="button" class="btn-segmented-item picker-row ${checked?'has-sel':''}" data-picker-index="${index}" data-picker-cat="${cat}" data-model-id="${escapeAttr(entry.id)}" aria-pressed="${checked}" onclick="togglePickerRowByIndex(${index})">
                    <span class="picker-checkbox ${checked?'checked':''}" aria-hidden="true">
                        <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="3" stroke-linecap="round" stroke-linejoin="round"><polyline points="20 6 9 17 4 12"></polyline></svg>
                    </span>
                    <span class="picker-model-name" title="${escapeAttr(rowTitle)}">
                        <span class="picker-model-label">${escapeHtml(label || entry.id)}</span>
                        ${subtitle ? `<span class="${description ? 'picker-model-desc' : 'picker-model-id'}">${escapeHtml(subtitle)}</span>` : ''}
                    </span>
                </button>
            `;
        }).join('');
        const allSelected = totals[cat] > 0 && selecteds[cat] === totals[cat];
        const partialSelected = selecteds[cat] > 0 && selecteds[cat] < totals[cat];
        const selectAllState = allSelected ? 'true' : (partialSelected ? 'mixed' : 'false');
        return `
            <section class="picker-col" data-picker-col="${cat}" aria-label="${PICKER_COLUMN_LABELS[cat]}模型列表">
                <div class="picker-col-head">
                    <span class="picker-col-title-wrap">
                        <span class="picker-col-title">${PICKER_COLUMN_LABELS[cat]}</span>
                        <button type="button" class="picker-select-all" data-picker-select-all="${cat}" role="checkbox" aria-checked="${selectAllState}" aria-label="全选${PICKER_COLUMN_LABELS[cat]}模型" title="${allSelected ? '取消全选' : '全选'}" onclick="togglePickerCategory('${cat}')">
                            <span class="picker-checkbox" aria-hidden="true">
                                <svg class="picker-check-mark" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="3" stroke-linecap="round" stroke-linejoin="round"><polyline points="20 6 9 17 4 12"></polyline></svg>
                                <svg class="picker-check-dash" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="3" stroke-linecap="round"><line x1="6" y1="12" x2="18" y2="12"></line></svg>
                            </span>
                        </button>
                    </span>
                    <span class="picker-col-count">${selecteds[cat]}/${totals[cat]}</span>
                </div>
                <div class="picker-col-list">${rowsHtml}</div>
            </section>
        `;
    }).join('');
    document.getElementById('pickerList').innerHTML = activeCols.length
        ? `<div class="picker-columns" data-col-count="${activeCols.length}" style="--picker-cols:${activeCols.length}">${colsHtml}</div>`
        : `<div style="padding:32px;text-align:center;color:var(--faint);font-size:var(--gw-type-body-sm)">暂无可用模型</div>`;
    // 底部汇总（仅展示有拉取结果的分类）
    const sumMap = [
        ['image', 'sumImage', '图像'],
        ['video', 'sumVideo', '视频'],
        ['audio', 'sumAudio', '音频'],
        ['chat', 'sumChat', 'LLM'],
    ];
    sumMap.forEach(([cat, elId, title]) => {
        const el = document.getElementById(elId);
        if(!el) return;
        el.hidden = totals[cat] === 0;
        el.textContent = `${title} ${selecteds[cat]}`;
        el.classList.toggle('picker-sum-chip-empty', selecteds[cat] === 0);
    });
    const sumUnsel = document.getElementById('sumUnsel');
    if(sumUnsel){ sumUnsel.textContent = `未选 ${totals.all - selecteds.all}`; }
}
function togglePickerRow(key){
    if(!pickerState.entries[key]) return;
    pickerState.selected[key] = !pickerState.selected[key];
    syncModelPickerSelection();
}
function syncModelPickerSelection(){
    const totals = { image: 0, video: 0, audio: 0, chat: 0, all: 0 };
    const selecteds = { image: 0, video: 0, audio: 0, chat: 0, all: 0 };
    Object.values(pickerState.entries).forEach(entry => {
        if(!PICKER_COLUMN_ORDER.includes(entry.cat)) return;
        totals[entry.cat]++;
        totals.all++;
        if(pickerState.selected[entry.key]){
            selecteds[entry.cat]++;
            selecteds.all++;
        }
    });
    document.querySelectorAll('#pickerList [data-picker-index]').forEach(row => {
        const key = pickerVisibleKeys[Number(row.dataset.pickerIndex)];
        const checked = Boolean(key && pickerState.selected[key]);
        row.classList.toggle('has-sel', checked);
        row.setAttribute('aria-pressed', String(checked));
        const box = row.querySelector('.picker-checkbox');
        if(box) box.classList.toggle('checked', checked);
    });
    PICKER_COLUMN_ORDER.forEach(cat => {
        const selectAll = document.querySelector(`#pickerList [data-picker-select-all="${cat}"]`);
        if(selectAll){
            const allSelected = totals[cat] > 0 && selecteds[cat] === totals[cat];
            const partialSelected = selecteds[cat] > 0 && selecteds[cat] < totals[cat];
            selectAll.setAttribute('aria-checked', allSelected ? 'true' : (partialSelected ? 'mixed' : 'false'));
            selectAll.title = allSelected ? '取消全选' : '全选';
        }
        const countEl = document.querySelector(`#pickerList [data-picker-col="${cat}"] .picker-col-count`);
        if(countEl) countEl.textContent = `${selecteds[cat]}/${totals[cat]}`;
    });
    const sumMap = [
        ['image', 'sumImage', '图像'],
        ['video', 'sumVideo', '视频'],
        ['audio', 'sumAudio', '音频'],
        ['chat', 'sumChat', 'LLM'],
    ];
    sumMap.forEach(([cat, elId, title]) => {
        const el = document.getElementById(elId);
        if(!el) return;
        el.hidden = totals[cat] === 0;
        el.textContent = `${title} ${selecteds[cat]}`;
        el.classList.toggle('picker-sum-chip-empty', selecteds[cat] === 0);
    });
    const sumUnsel = document.getElementById('sumUnsel');
    if(sumUnsel){ sumUnsel.textContent = `未选 ${totals.all - selecteds.all}`; }
}
function togglePickerCategory(cat){
    const entries = Object.values(pickerState.entries).filter(entry => entry.cat === cat);
    if(!entries.length) return;
    const allSelected = entries.every(entry => pickerState.selected[entry.key]);
    entries.forEach(entry => { pickerState.selected[entry.key] = !allSelected; });
    syncModelPickerSelection();
    document.querySelector(`[data-picker-select-all="${cat}"]`)?.focus({preventScroll:true});
}
function togglePickerRowByIndex(index){
    const key = pickerVisibleKeys[index];
    if(typeof key !== 'string') return;
    togglePickerRow(key);
    document.querySelector(`[data-picker-index="${index}"]`)?.focus({preventScroll:true});
}
function applyModelPicker(){
    const item = provider(); if(!item) return;
    const picked = { image: [], video: [], audio: [], chat: [] };
    const modelNames = {};
    PICKER_COLUMN_ORDER.forEach(cat => {
        const entries = Object.values(pickerState.entries)
            .filter(entry => entry.cat === cat && pickerState.selected[entry.key])
            .sort((a, b) => compareModelsNewestFirst(
                modelDisplayName(a.id, item, cat) || a.id,
                modelDisplayName(b.id, item, cat) || b.id,
                cat
            ));
        entries.forEach(entry => {
            picked[cat].push(entry.id);
            const label = modelDisplayName(entry.id, item, cat);
            if(label && label !== entry.id && !modelNames[entry.id]) modelNames[entry.id] = label;
        });
    });
    item.image_models = picked.image;
    item.video_models = picked.video;
    item.audio_models = picked.audio;
    item.chat_models = picked.chat;
    item.model_names = modelNames;
    item._pickerApplied = true;
    renderModels('image'); renderModels('video'); renderModels('audio'); renderModels('chat');
    updateModelTabCounts(item);
    selectModelTab(activeModelTab);
    renderMsLoras();
    updateDirtyState();
    const parts = [
        `图像 ${picked.image.length}`,
        `视频 ${picked.video.length}`,
        ...(picked.audio.length ? [`音频 ${picked.audio.length}`] : []),
        `LLM ${picked.chat.length}`,
    ];
    setStatus(`已应用 · ${parts.join(' / ')}，点保存生效`);
    pickerInitialStateJson = JSON.stringify(pickerState);
    window.FloatingDismissal.closeSurface(document.getElementById('modelPickerOverlay'));
}
const FIXED_PROTOCOL_PROVIDER_IDS = new Set(['modelscope', 'volcengine']);
function providerSupportsModelProtocol(item){
    return Boolean(item) && !FIXED_PROTOCOL_PROVIDER_IDS.has(item.id) && !CLI_PROTOCOLS.has(String(item.protocol || '').toLowerCase());
}
function modelProtocolSelectHtml(kind, index, model, item){
    if(!providerSupportsModelProtocol(item)) return '';
    if(kind === 'video' || kind === 'audio') return '';
    const map = (item.model_protocols && typeof item.model_protocols === 'object') ? item.model_protocols : {};
    let current = String(map[String(model || '').trim()] || '').toLowerCase();
    const opt = (val, label) => `<option value="${val}" ${current === val ? 'selected' : ''}>${label}</option>`;
    return `<select class="model-protocol-select" aria-label="${escapeAttr(model || '新模型')} 使用协议" title="该模型使用的协议，默认跟随平台全局协议" onchange="updateModelProtocol('${kind}', ${index}, this.value)">
        <option value="" ${current === '' ? 'selected' : ''}>跟随平台</option>
        ${opt('openai', 'OpenAI')}
        ${opt('gemini', 'Gemini')}
    </select>`;
}
function modelListContainer(kind){
    if(kind === 'image') return imageModelList;
    if(kind === 'video') return videoModelList;
    if(kind === 'audio') return audioModelList;
    return chatModelList;
}
function visibleModelEntries(kind, item){
    const key = modelListKey(kind);
    const models = Array.isArray(item?.[key]) ? item[key] : [];
    const query = String(modelSearchByKind[kind] || '').trim().toLowerCase();
    return models.map((model, index) => ({ model, index })).filter(({ model }) => {
        if(!query) return true;
        const raw = String(model || '').toLowerCase();
        const label = String(modelDisplayName(model, item, kind) || '').toLowerCase();
        return raw.includes(query) || label.includes(query);
    });
}
function syncModelManageBar(kind, item, entries){
    const bar = document.querySelector(`[data-model-manage-bar="${kind}"]`);
    if(!bar) return;
    const key = modelListKey(kind);
    const total = Array.isArray(item?.[key]) ? item[key].length : 0;
    bar.hidden = total === 0;
    const selected = modelSelectedIndices[kind];
    // 清理越界索引
    for(const idx of Array.from(selected)){
        if(idx < 0 || idx >= total) selected.delete(idx);
    }
    const visibleIndices = entries.map(e => e.index);
    const allVisibleSelected = visibleIndices.length > 0 && visibleIndices.every(i => selected.has(i));
    const selectAllBtn = bar.querySelector(`[data-model-select-all="${kind}"]`);
    if(selectAllBtn){
        selectAllBtn.setAttribute('aria-pressed', String(allVisibleSelected));
        selectAllBtn.disabled = visibleIndices.length === 0;
    }
    const batchDelBtn = bar.querySelector(`[data-model-batch-delete="${kind}"]`);
    if(batchDelBtn){
        const count = selected.size;
        batchDelBtn.disabled = count === 0;
        const label = tr('api.modelBatchDelete');
        batchDelBtn.textContent = count > 0 ? `${label} (${count})` : label;
    }
}
function setModelSearch(kind, value){
    modelSearchByKind[kind] = String(value || '');
    renderModels(kind);
}
function toggleModelRowSelect(kind, index){
    const selected = modelSelectedIndices[kind];
    if(selected.has(index)) selected.delete(index);
    else selected.add(index);
    renderModels(kind);
}
function toggleSelectAllModels(kind){
    const item = provider();
    if(!item) return;
    const entries = visibleModelEntries(kind, item);
    const selected = modelSelectedIndices[kind];
    const allSelected = entries.length > 0 && entries.every(e => selected.has(e.index));
    if(allSelected) entries.forEach(e => selected.delete(e.index));
    else entries.forEach(e => selected.add(e.index));
    renderModels(kind);
}
function removeSelectedModels(kind){
    const item = provider();
    if(!item) return;
    const key = modelListKey(kind);
    if(!Array.isArray(item[key])) return;
    const indices = Array.from(modelSelectedIndices[kind]).filter(i => i >= 0 && i < item[key].length).sort((a, b) => b - a);
    if(!indices.length) return;
    const removedNames = [];
    indices.forEach(idx => {
        const removed = String(item[key][idx] || '').trim();
        item[key].splice(idx, 1);
        if(removed) removedNames.push(removed);
    });
    removedNames.forEach(removed => {
        if(item.model_protocols && typeof item.model_protocols === 'object' && !modelProtocolStillUsed(item, removed)){
            delete item.model_protocols[removed];
        }
        if(item.model_names && typeof item.model_names === 'object' && !modelProtocolStillUsed(item, removed)){
            delete item.model_names[removed];
        }
    });
    modelSelectedIndices[kind].clear();
    pruneModelRowError(item, key);
    renderModels(kind);
    if(kind === 'image') renderMsLoras();
    updateDirtyState();
    setStatus(trf('api.modelBatchDeleted', { count: indices.length, kind: modelKindLabel(kind) }), 'success');
}
function clearAllModels(kind){
    const item = provider();
    if(!item) return;
    const key = modelListKey(kind);
    const models = Array.isArray(item[key]) ? item[key] : [];
    if(!models.length) return;
    if(!window.confirm(trf('api.modelClearConfirm', { kind: modelKindLabel(kind), count: models.length }))) return;
    const removedNames = models.map(m => String(m || '').trim()).filter(Boolean);
    item[key] = [];
    removedNames.forEach(removed => {
        if(item.model_protocols && typeof item.model_protocols === 'object' && !modelProtocolStillUsed(item, removed)){
            delete item.model_protocols[removed];
        }
        if(item.model_names && typeof item.model_names === 'object' && !modelProtocolStillUsed(item, removed)){
            delete item.model_names[removed];
        }
    });
    modelSelectedIndices[kind].clear();
    modelSearchByKind[kind] = '';
    const searchInput = document.querySelector(`[data-model-search="${kind}"]`);
    if(searchInput) searchInput.value = '';
    pruneModelRowError(item, key);
    renderModels(kind);
    if(kind === 'image') renderMsLoras();
    updateDirtyState();
    setStatus(trf('api.modelBatchDeleted', { count: removedNames.length || models.length, kind: modelKindLabel(kind) }), 'success');
}
function setDefaultModel(kind, index){
    const item = provider();
    if(!item) return;
    const key = modelListKey(kind);
    if(!Array.isArray(item[key]) || index <= 0 || index >= item[key].length) return;
    const [chosen] = item[key].splice(index, 1);
    item[key].unshift(chosen);
    modelSelectedIndices[kind].clear();
    renderModels(kind);
    if(kind === 'image') renderMsLoras();
    updateDirtyState();
    setStatus(trf('api.modelSetDefaultDone', { model: String(chosen || '').trim(), kind: modelKindLabel(kind) }), 'success');
}
function renderModels(kind){
    const item = provider();
    const key = modelListKey(kind);
    const list = modelListContainer(kind);
    const models = item?.[key] || [];
    updateModelTabCounts(item);
    const entries = visibleModelEntries(kind, item);
    syncModelManageBar(kind, item, entries);
    if(!list) return;
    if(!models.length){
        list.innerHTML = `<div class="empty">${escapeHtml(tr('api.noModels'))}</div>`;
        return;
    }
    if(!entries.length){
        list.innerHTML = `<div class="empty">${escapeHtml(tr('api.modelSearchEmpty'))}</div>`;
        return;
    }
    const showProtocol = kind !== 'video' && kind !== 'audio' && providerSupportsModelProtocol(item);
    const kindLabel = modelKindLabel(kind);
    const requiredLabel = tr('api.modelIdRequired');
    const defaultBadgeLabel = tr('api.modelDefaultBadge');
    const setDefaultLabel = tr('api.modelSetDefault');
    const selected = modelSelectedIndices[kind];
    list.innerHTML = entries.map(({ model, index }) => {
        const label = modelDisplayName(model, item, kind);
        const trimmed = String(model || '').trim();
        const invalid = !trimmed && hasModelRowError(item, key);
        const checked = selected.has(index);
        const defaultControl = trimmed
            ? (index === 0
                ? `<span class="model-default-badge" data-model-default="true">${escapeHtml(defaultBadgeLabel)}</span>`
                : `<span class="hw-btn hw-btn-sm model-set-default-btn" role="button" tabindex="0" onclick="setDefaultModel('${kind}', ${index})" onkeydown="handleAccessibleActionKey(event, () => setDefaultModel('${kind}', ${index}))" title="${escapeAttr(setDefaultLabel)}">${escapeHtml(setDefaultLabel)}</span>`)
            : '';
        return `
            <div class="model-row${showProtocol ? ' has-protocol' : ''}${invalid ? ' is-invalid' : ''}" data-model-index="${index}">
                <span class="model-row-check-btn" role="checkbox" tabindex="0" aria-checked="${checked}" aria-label="${escapeAttr('选择模型 ' + (trimmed || String(index + 1)))}" onclick="toggleModelRowSelect('${kind}', ${index})" onkeydown="handleAccessibleActionKey(event, () => toggleModelRowSelect('${kind}', ${index}))"><i data-lucide="check"></i></span>
                <div class="model-id-field">
                    ${label && label !== model ? `<div class="model-display-name">${escapeHtml(label)}</div>` : ''}
                    <input aria-label="${escapeAttr(kindLabel)}模型 ID ${index + 1}" spellcheck="false" autocomplete="off" value="${escapeAttr(model)}" oninput="updateModel('${kind}', ${index}, this.value, this)"${invalid ? ' aria-invalid="true"' : ''}>
                    ${invalid ? `<div class="model-row-error" role="alert">${escapeHtml(requiredLabel)}</div>` : ''}
                </div>
                ${defaultControl}
                ${modelProtocolSelectHtml(kind, index, model, item)}
                <button class="hw-btn hw-btn-danger hw-btn-icon btn-size-sm" type="button" onclick="removeModel('${kind}', ${index})" aria-label="${escapeAttr('删除模型 ' + (model || String(index + 1)))}" title="删除"><i data-lucide="trash-2" class="w-4 h-4"></i></button>
            </div>
        `;
    }).join('');
    refreshIcons();
}
function msLoraTargetOptions(selected){
    const item = provider();
    const models = unique([selected, ...MS_BUILTIN_IMAGE_MODELS, ...((item?.image_models) || [])]);
    return models.filter(Boolean).map(model => `<option value="${escapeAttr(model)}" ${model === selected ? 'selected' : ''}>${escapeHtml(model)}</option>`).join('');
}
function normalizeLoraStrength(value){
    const n = Number(value);
    if(!Number.isFinite(n)) return 0.8;
    return Math.max(0, Math.min(2, n));
}
function renderMsLoras(){
    const item = provider();
    if(!msLoraList || !item || item.id !== 'modelscope') return;
    item.ms_loras = Array.isArray(item.ms_loras) ? item.ms_loras : [];
    if(!item.ms_loras.length){
        msLoraList.innerHTML = `<div class="lora-empty">${tr('api.loraEmpty')}</div>`;
        return;
    }
    msLoraList.innerHTML = item.ms_loras.map((lora, index) => {
        const target = lora.target_model || lora.model || MS_BUILTIN_IMAGE_MODELS[0];
        const strength = normalizeLoraStrength(lora.strength ?? lora.default_strength ?? 0.8);
        return `
            <div class="lora-row">
                <label class="lora-field">
                    <span>${tr('api.loraId')}</span>
                    <input value="${escapeAttr(lora.id || '')}" placeholder="${escapeAttr(tr('api.loraIdPlaceholder'))}" oninput="updateMsLora(${index}, 'id', this.value)">
                </label>
                <label class="lora-field">
                    <span>${tr('api.loraTargetModel')}</span>
                    <select onchange="updateMsLora(${index}, 'target_model', this.value)">${msLoraTargetOptions(target)}</select>
                </label>
                <label class="lora-field">
                    <span>${tr('api.loraDefaultStrength')}</span>
                    <input type="number" min="0" max="2" step="0.05" value="${strength}" oninput="updateMsLora(${index}, 'strength', this.value)">
                </label>
                <button class="hw-btn hw-btn-danger hw-btn-icon btn-size-sm" type="button" onclick="removeMsLora(${index})" aria-label="删除 LoRA ${escapeAttr(lora.id || String(index + 1))}" title="${escapeAttr(tr('common.delete'))}"><i data-lucide="trash-2" class="w-4 h-4"></i></button>
            </div>
        `;
    }).join('');
    refreshIcons();
}
function addMsLora(){
    const item = provider();
    if(!item || item.id !== 'modelscope') return;
    item.ms_loras = Array.isArray(item.ms_loras) ? item.ms_loras : [];
    item.ms_loras.push({
        id:'',
        name:'',
        target_model: (item.image_models || [])[0] || MS_BUILTIN_IMAGE_MODELS[0],
        strength:0.8,
        enabled:true,
        note:''
    });
    renderMsLoras();
}
function updateMsLora(index, field, value){
    const item = provider();
    if(!item || item.id !== 'modelscope') return;
    item.ms_loras = Array.isArray(item.ms_loras) ? item.ms_loras : [];
    const lora = item.ms_loras[index];
    if(!lora) return;
    if(field === 'strength') lora.strength = normalizeLoraStrength(value);
    else lora[field] = value;
}
function removeMsLora(index){
    const item = provider();
    if(!item || item.id !== 'modelscope') return;
    item.ms_loras = Array.isArray(item.ms_loras) ? item.ms_loras : [];
    item.ms_loras.splice(index, 1);
    renderMsLoras();
}
function selectProvider(id){
    if(!activeSpecialPanel && id !== selectedId && !confirmLeaveEditor()) return;
    if(isProviderTemporarilyHidden(providers.find(item => item.id === id))) return;
    if(!activeSpecialPanel) syncEditor();
    if(activeSpecialPanel === 'libtv' && typeof libtvInvalidateInFlightOnLeave === 'function'){
        libtvInvalidateInFlightOnLeave();
    }
    if(activeSpecialPanel === 'kling' && typeof klingInvalidateInFlightOnLeave === 'function'){
        klingInvalidateInFlightOnLeave();
    }
    klingProviderInvalidateInFlight();
    activeSpecialPanel = '';
    clearAllModelRowErrors();
    resetModelManageState();
    selectedId = id;
    renderEditor();
}
function renderProviderPresetGrid(){
    if(!providerPresetGrid) return;
    providerPresetGrid.innerHTML = PROVIDER_PRESET_TEMPLATES.map(preset => {
        const exists = preset.fixedId && providers.some(item => item.id === preset.fixedId);
        const pill = exists ? '已存在 · 跳转' : String(preset.protocol || 'openai').toUpperCase();
        return `
            <button class="hw-btn preset-card" type="button" data-preset-key="${escapeAttr(preset.key)}" onclick="applyProviderPreset('${escapeAttr(preset.key)}')">
                <span class="preset-card-head">
                    <span class="preset-card-name">${escapeHtml(preset.name)}</span>
                    <span class="provider-protocol-pill">${escapeHtml(pill)}</span>
                </span>
                <span class="preset-card-desc">${escapeHtml(preset.desc)}</span>
                ${preset.base_url ? `<span class="preset-card-url">${escapeHtml(preset.base_url)}</span>` : ''}
            </button>
        `;
    }).join('');
}
function openProviderPresetPicker(){
    if(!providerPresetOverlay) return;
    renderProviderPresetGrid();
    providerPresetOverlay.style.display = 'flex';
    refreshIcons();
}
function closeProviderPresetPicker(){
    if(providerPresetOverlay) providerPresetOverlay.style.display = 'none';
}
function applyProviderPreset(presetKey){
    const preset = PROVIDER_PRESET_TEMPLATES.find(entry => entry.key === presetKey);
    if(!preset) return;
    closeProviderPresetPicker();
    if(!activeSpecialPanel && !confirmLeaveEditor()) return;
    if(!activeSpecialPanel) syncEditor();
    activeSpecialPanel = '';
    clearAllModelRowErrors();
    resetModelManageState();
    if(preset.fixedId){
        const existing = providers.find(item => item.id === preset.fixedId);
        if(existing){
            selectedId = existing.id;
            renderEditor();
            setStatus(trf('api.presetSwitched', { name: existing.name || preset.name }), 'info');
            return;
        }
    }
    let id = preset.fixedId || preset.idPrefix || 'custom-api';
    let index = 2;
    while(providers.some(item => item.id === id)) id = `${preset.idPrefix || 'custom-api'}-${index++}`;
    providers.push({
        id,
        name: preset.name,
        base_url: preset.base_url || '',
        protocol: preset.protocol || 'openai',
        image_request_mode: preset.image_request_mode || 'openai',
        image_edit_route: 'general',
        image_generation_endpoint: '',
        image_edit_endpoint: '',
        video_protocol: preset.video_protocol || null,
        cli_profile_id: preset.cli_profile_id || 'default',
        enabled: true,
        primary: false,
        image_models: [],
        chat_models: [],
        video_models: [],
        audio_models: [],
        has_key: false,
        key_preview: ''
    });
    selectedId = id;
    renderEditor();
    setStatus(trf('api.presetApplied', { name: preset.name }), 'info');
    if(preset.protocol === 'libtv') nameInput?.focus();
    else if(!preset.base_url || preset.base_url === EXAMPLE_BASE_URL) baseInput?.focus();
    else keyInput?.focus();
}
function addProvider(){
    if(!activeSpecialPanel && !confirmLeaveEditor()) return;
    if(!activeSpecialPanel) syncEditor();
    activeSpecialPanel = '';
    clearAllModelRowErrors();
    resetModelManageState();
    let id = 'custom-api';
    let index = 2;
    while(providers.some(item => item.id === id)) id = `custom-api-${index++}`;
    providers.push({id, name:'API', base_url:'', protocol:'openai', image_request_mode:'openai', image_edit_route:'general', image_generation_endpoint:'', image_edit_endpoint:'', enabled:true, primary:false, image_models:[], chat_models:[], video_models:[], has_key:false, key_preview:''});
    selectedId = id;
    renderEditor();
}
async function addCliProvider(kind){
    if(!activeSpecialPanel && !confirmLeaveEditor()) return;
    const preset = CLI_PROVIDER_PRESETS[kind];
    if(!preset) return;
    if(!activeSpecialPanel) syncEditor();
    activeSpecialPanel = '';
    clearAllModelRowErrors();
    let item = providers.find(provider => provider.id === preset.id);
    if(!item) item = providers.find(provider => String(provider.protocol || '').toLowerCase() === preset.protocol);
    const created = !item;
    const alreadyExists = !created;
    if(!item){
        item = {
            id:preset.id,
            name:preset.name,
            base_url:'',
            protocol:preset.protocol,
            image_request_mode:'openai',
            image_edit_route:'general',
            image_generation_endpoint:'',
            image_edit_endpoint:'',
            enabled:true,
            primary:false,
            image_models:[],
            chat_models:[],
            video_models:[],
            model_protocols:{},
            has_key:false,
            key_preview:''
        };
        providers.push(item);
    }
    item.id = preset.id;
    item.name = item.name || preset.name;
    item.base_url = '';
    item.protocol = preset.protocol;
    if(created) applyCliProtocolDefaults(item, preset.protocol);
    else applyCliProtocolFields(item, preset.protocol);
    selectedId = item.id;
    renderProviderList();
    renderEditor();
    if(alreadyExists) return;
    const ok = await saveProviders();
    if(ok){
        selectedId = item.id;
        renderEditor();
        setStatus(`${preset.name} 配置已保存；路径、登录与生成能力仍需分别验证。`, 'warning');
    }
}
async function deleteProvider(){
    if(providerSavePending) return;
    const item = provider();
    if(!item) return;
    if(!window.confirm(tr('api.confirmDeleteProvider'))) return;
    syncEditor();
    const previous = providers;
    const previousId = selectedId;
    const previousKeys = [keyInput, volcAkInput, volcSkInput].filter(Boolean).map(input => [input, input.value]);
    providers = providers.filter(p => p.id !== item.id);
    selectedId = providers[0]?.id || '';
    renderEditor();
    const ok = await saveProviders();
    if(!ok){
        const errorText = statusEl.textContent;
        providers = previous;
        selectedId = previousId;
        clearAllModelRowErrors();
        renderEditor();
        previousKeys.forEach(([input, value]) => { input.value = value; });
        setStatus(errorText, 'error');
    }
}
async function saveVolcengineAssetKeys(){
    const item = provider();
    if(!item || item.id !== 'volcengine') return;
    const ak = volcAkInput?.value.trim() || '';
    const sk = volcSkInput?.value.trim() || '';
    if(!ak && !sk){ alert('请输入火山素材库 AK 或 SK'); return; }
    syncEditor();
    const ok = await saveProviders();
    if(ok){
        if(volcAkInput) volcAkInput.value = '';
        if(volcSkInput) volcSkInput.value = '';
    }
}
async function clearVolcengineAssetKeys(){
    const item = provider();
    if(!item || item.id !== 'volcengine') return;
    if(!confirm('确认清除火山素材库 AK/SK？')) return;
    if(volcAkInput) volcAkInput.value = '';
    if(volcSkInput) volcSkInput.value = '';
    delete item.volcengine_access_key_id;
    delete item.volcengine_secret_access_key;
    item._clearVolcengineAccessKey = true;
    item._clearVolcengineSecretKey = true;
    const ok = await saveProviders();
    if(ok){
        if(volcAkInput) volcAkInput.value = '';
        if(volcSkInput) volcSkInput.value = '';
    }
}
function addModel(kind){
    const item = provider();
    if(!item) return;
    const key = modelListKey(kind);
    item[key] = [...(item[key] || []), ''];
    // 再次新增行清除该列表的错误标记，新空行等下次保存校验再标红。
    clearModelRowError(item, key);
    renderModels(kind);
    if(kind === 'image') renderMsLoras();
    const input = modelListContainer(kind)?.querySelector(`[data-model-index="${item[key].length - 1}"] input`);
    if(input){
        input.scrollIntoView({block:'nearest'});
        input.focus();
    }
    setStatus(tr('api.modelRowAddedStatus'));
}
function modelProtocolStillUsed(item, name){
    if(!item || !name) return false;
    const lists = ['image_models', 'chat_models', 'video_models'];
    return lists.some(k => Array.isArray(item[k]) && item[k].includes(name));
}
function sanitizeModelProtocols(item){
    const source = (item?.model_protocols && typeof item.model_protocols === 'object') ? item.model_protocols : {};
    const imageChatModels = new Set([...(item?.image_models || []), ...(item?.chat_models || [])].map(model => String(model || '').trim()).filter(Boolean));
    const out = {};
    Object.entries(source).forEach(([rawName, rawProto]) => {
        const name = String(rawName || '').trim();
        const proto = String(rawProto || '').trim().toLowerCase();
        if(!name) return;
        if(imageChatModels.has(name) && (proto === 'openai' || proto === 'gemini')){
            out[name] = proto;
        }
    });
    return out;
}
function applyAutoModelProtocols(item){
    if(!providerSupportsModelProtocol(item)) return;
    if(!item.model_protocols || typeof item.model_protocols !== 'object') item.model_protocols = {};
    [...(item.image_models || []), ...(item.chat_models || [])].forEach(model => {
        const name = String(model || '').trim();
        if(!name) return;
        if(name.toLowerCase().includes('gemini') && !item.model_protocols[name]){
            item.model_protocols[name] = 'gemini';
        }
    });
}
function updateModel(kind, index, value, inputEl){
    const item = provider();
    if(!item) return;
    const key = modelListKey(kind);
    if(!Array.isArray(item[key])) return;
    const oldName = String(item[key][index] || '').trim();
    const newName = String(value || '').trim();
    item[key][index] = value;
    if(newName){
        if(inputEl){
            const row = inputEl.closest('.model-row');
            if(row){
                row.classList.remove('is-invalid');
                row.querySelector('.model-row-error')?.remove();
            }
            inputEl.removeAttribute('aria-invalid');
        }
        pruneModelRowError(item, key);
    }
    // 重命名时迁移该模型的协议覆盖
    if(item.model_protocols && typeof item.model_protocols === 'object' && oldName && oldName !== newName){
        if(Object.prototype.hasOwnProperty.call(item.model_protocols, oldName)){
            const proto = item.model_protocols[oldName];
            // 旧名称在其他列表里不再使用时才删除旧键
            const stillUsedElsewhere = (() => {
                const lists = ['image_models', 'chat_models', 'video_models'];
                return lists.some(k => Array.isArray(item[k]) && item[k].some((m, i) => !(k === key && i === index) && String(m || '').trim() === oldName));
            })();
            if(!stillUsedElsewhere) delete item.model_protocols[oldName];
            if(newName) item.model_protocols[newName] = proto;
        }
    }
    if(item.model_names && typeof item.model_names === 'object' && oldName && oldName !== newName){
        if(Object.prototype.hasOwnProperty.call(item.model_names, oldName)){
            const label = item.model_names[oldName];
            if(!modelProtocolStillUsed(item, oldName)) delete item.model_names[oldName];
            if(newName && label && label !== newName) item.model_names[newName] = label;
        }
    }
    if(kind === 'image') renderMsLoras();
}
function updateModelProtocol(kind, index, value){
    const item = provider();
    const key = kind === 'image' ? 'image_models' : kind === 'video' ? 'video_models' : 'chat_models';
    const name = String(item[key]?.[index] || '').trim();
    if(!name) return;
    if(!item.model_protocols || typeof item.model_protocols !== 'object') item.model_protocols = {};
    const proto = String(value || '').trim().toLowerCase();
    if(kind !== 'video' && (proto === 'openai' || proto === 'gemini')){
        item.model_protocols[name] = proto;
    } else {
        delete item.model_protocols[name];
    }
}
function removeModel(kind, index){
    const item = provider();
    if(!item) return;
    const key = modelListKey(kind);
    if(!Array.isArray(item[key])) return;
    const removed = String(item[key][index] || '').trim();
    item[key].splice(index, 1);
    if(modelSelectedIndices[kind] && modelSelectedIndices[kind].size){
        const remapped = new Set();
        modelSelectedIndices[kind].forEach(idx => {
            if(idx < index) remapped.add(idx);
            else if(idx > index) remapped.add(idx - 1);
        });
        modelSelectedIndices[kind] = remapped;
    }
    // 清理不再使用的协议覆盖
    if(removed && item.model_protocols && typeof item.model_protocols === 'object' && !modelProtocolStillUsed(item, removed)){
        delete item.model_protocols[removed];
    }
    if(removed && item.model_names && typeof item.model_names === 'object' && !modelProtocolStillUsed(item, removed)){
        delete item.model_names[removed];
    }
    pruneModelRowError(item, key);
    renderModels(kind);
    if(kind === 'image') renderMsLoras();
}
async function loadProviders(){
    setStatus(tr('api.loading'));
    try {
        const {data} = await requestJson('/api/providers', undefined, tr('api.loadFailed'));
        const previousId = selectedId;
        providers = Array.isArray(data.providers) ? data.providers : [];
        providerRevision = Number.isInteger(data.revision) ? data.revision : null;
        selectedId = visibleProviders().some(item => item.id === previousId)
            ? previousId : (sortedProviders()[0]?.id || '');
        clearAllModelRowErrors();
        renderEditor();
        renderLiblibCredentials();
        rememberSavedProviders();
        setStatus('');
    } catch(err) {
        setStatus(degradationLabel(err, tr('api.loadFailed')));
    }
}
// 空模型 ID 必须显式阻止保存：`unique()` 会安静丢弃空串，界面显示 10 行、落盘 9 行，
// 用户会误判「保存成功」。这里校验全部平台的三个列表，就地给出可读错误并聚焦该行，不发起 PUT。
function validateModelRows(){
    for(const item of providers){
        for(const key of MODEL_LIST_KEYS){
            const models = Array.isArray(item[key]) ? item[key] : [];
            const emptyIndex = models.findIndex(model => !String(model || '').trim());
            if(emptyIndex < 0) continue;
            modelRowErrors = new Set([modelRowErrorKey(item.id, key)]);
            if(item.id !== selectedId){
                selectedId = item.id;
                renderEditor();
            }
            const kind = key === 'image_models' ? 'image' : key === 'video_models' ? 'video' : key === 'audio_models' ? 'audio' : 'chat';
            selectModelTab(kind);
            renderModels(kind);
            const input = modelListContainer(kind)?.querySelector(`[data-model-index="${emptyIndex}"] input`);
            if(input){
                input.scrollIntoView({block:'center'});
                input.focus();
            }
            const platformName = item.name || item.id;
            setStatus(`${platformName}：${trf('api.modelRowEmptyStatus', {kind:modelKindLabel(kind), index:emptyIndex + 1})}`, 'error');
            return false;
        }
    }
    clearAllModelRowErrors();
    return true;
}
async function saveProviders(){
    if(providerSavePending) return false;
    if(!Number.isInteger(providerRevision)){
        setStatus(tr('api.reloadRequired'));
        return false;
    }
    syncEditor();
    if(!validateEditor() || !checkAutofillReview()) return false;
    if(!validateModelRows()) return false;
    providers.forEach(item => {
        // 已登记ID不再重新标准化，否则大小写变化会改变凭据归属。
        item.id = String(item.id || '');
        item.protocol = item.id === 'volcengine'
            ? 'volcengine'
            : API_PROTOCOLS.includes(String(item.protocol || '').toLowerCase()) ? String(item.protocol).toLowerCase() : 'openai';
        const isCliProtocol = CLI_PROTOCOLS.has(item.protocol);
        item.image_request_mode = normalizeImageRequestMode(
            item.id === 'modelscope' || item.id === 'volcengine' || isCliProtocol
                ? 'openai'
                : item.image_request_mode
        );
        item.image_edit_route = normalizeImageEditRoute(
            item.id === 'modelscope' || item.id === 'volcengine' || isCliProtocol
                ? 'general'
                : item.image_edit_route
        );
        applyCliProtocolFields(item, item.protocol);
        item.cli_profile_id = (item.protocol === 'kling' || item.protocol === 'libtv')
            ? (String(item.cli_profile_id || 'default').trim() || 'default')
            : 'default';
        const supportsAdvancedEndpoints = item.id !== 'modelscope' && item.id !== 'volcengine' && !isCliProtocol;
        item.image_generation_endpoint = supportsAdvancedEndpoints ? String(item.image_generation_endpoint || '').trim() : '';
        item.image_edit_endpoint = supportsAdvancedEndpoints ? String(item.image_edit_endpoint || '').trim() : '';
        item.image_models = unique(item.image_models || []);
        item.chat_models = unique(item.chat_models || []);
        item.video_models = unique(item.video_models || []);
        item.audio_models = unique(item.audio_models || []);
        applyAutoModelProtocols(item);
        item.model_protocols = sanitizeModelProtocols(item);
        const modelNameSource = (item.model_names && typeof item.model_names === 'object') ? item.model_names : {};
        const modelNameMap = {};
        [...item.image_models, ...item.video_models, ...item.audio_models, ...item.chat_models].forEach(model => {
            const raw = String(model || '').trim();
            const label = String(modelNameSource[raw] || modelDisplayName(raw, item) || '').trim();
            if(raw && label && label !== raw) modelNameMap[raw] = label;
        });
        item.model_names = modelNameMap;
        item.ms_loras = (Array.isArray(item.ms_loras) ? item.ms_loras : []).map(lora => ({
            id:String(lora.id || '').trim(),
            name:String(lora.name || lora.id || '').trim(),
            target_model:String(lora.target_model || '').trim(),
            strength:normalizeLoraStrength(lora.strength ?? 0.8),
            enabled:lora.enabled !== false,
            note:String(lora.note || '').trim()
        })).filter(lora => lora.id && lora.target_model);
    });
    if(new Set(providers.map(item => item.id)).size !== providers.length){
        alert(tr('api.duplicateId'));
        return false;
    }
    setStatus(tr('api.saving'));
    providerSavePending = true;
    document.getElementById('settingsContent')?.setAttribute('aria-busy', 'true');
    const heldControls = Array.from(document.querySelectorAll('.layout input, .layout select, .layout button'))
        .map(control => [control, control.disabled]);
    heldControls.forEach(([control]) => { control.disabled = true; });
    try {
        const {data} = await requestJson(`/api/providers?expected_version=${providerRevision}`, {
            method:'PUT',
            headers:{'Content-Type':'application/json'},
            body:JSON.stringify(providers.map(item => ({
                id:item.id,
                name:item.name,
                base_url:item.base_url,
                protocol:(item.id === 'modelscope') ? 'openai' : item.id === 'volcengine' ? 'volcengine' : (item.protocol || 'openai'),
                image_request_mode:item.image_request_mode || 'openai',
                image_edit_route:item.image_edit_route || 'general',
                image_generation_endpoint:item.image_generation_endpoint || '',
                image_edit_endpoint:item.image_edit_endpoint || '',
                enabled:item.enabled !== false,
                primary:false,
                image_models:item.image_models || [],
                chat_models:item.chat_models || [],
                video_models:item.video_models || [],
                audio_models:item.audio_models || [],
                video_protocol:item.video_protocol || null,
                cli_profile_id:(item.protocol === 'kling' || item.protocol === 'libtv') ? (item.cli_profile_id || 'default') : 'default',
                model_names:(item.model_names && typeof item.model_names === 'object') ? item.model_names : {},
                model_protocols:(item.model_protocols && typeof item.model_protocols === 'object') ? item.model_protocols : {},
                ms_loras:item.id === 'modelscope' ? (item.ms_loras || []) : [],
                ms_defaults_version:item.id === 'modelscope' ? (item.ms_defaults_version || 1) : 0,
                volcengine_project_name:item.id === 'volcengine' ? (item.volcengine_project_name || VOLCENGINE_DEFAULT_PROJECT_NAME) : '',
                volcengine_region:item.id === 'volcengine' ? (item.volcengine_region || VOLCENGINE_DEFAULT_REGION) : '',
                volcengine_access_key_id:item.volcengine_access_key_id || undefined,
                volcengine_secret_access_key:item.volcengine_secret_access_key || undefined,
                liblib_access_key:item.liblib_access_key || undefined,
                liblib_secret_key:item.liblib_secret_key || undefined,
                clear_liblib_access_key:item._clearLiblibAccessKey === true,
                clear_liblib_secret_key:item._clearLiblibSecretKey === true,
                api_key:item.api_key || undefined,
                wallet_api_key:item.wallet_api_key || undefined,
                clear_key:item._clearKey === true,
                clear_wallet_key:item._clearWalletKey === true,
                clear_volcengine_access_key_id:item._clearVolcengineAccessKey === true,
                clear_volcengine_secret_access_key:item._clearVolcengineSecretKey === true
            })))
        }, tr('api.saveFailed'));
        providers = data.providers || providers;
        providerRevision = data.revision;
        clearAllModelRowErrors();
        providers.forEach(item => {
            delete item.api_key;
            delete item.wallet_api_key;
            delete item.volcengine_access_key_id;
            delete item.volcengine_secret_access_key;
            delete item.liblib_access_key;
            delete item.liblib_secret_key;
            delete item._clearKey;
            delete item._clearWalletKey;
            delete item._clearVolcengineAccessKey;
            delete item._clearVolcengineSecretKey;
        });
        selectedId = provider()?.id || providers[0]?.id || '';
        renderEditor();
        rememberSavedProviders();
        document.getElementById('autofillAck').checked = false;
        document.getElementById('autofillReview').hidden = true;
        setStatus(tr('api.saved'), 'success');
        // 广播变更，画布等其他 iframe 立即重新拉取最新平台/模型列表
        broadcastStudioApiChange('providers-changed');
        return true;
    } catch(err) {
        const msg = err.status === 403
            ? '当前角色无权修改可灵 CLI 账号档案（403），已保留原有配置。'
            : (err.code === 'VERSION_CONFLICT' ? tr('api.versionConflict') : (err.message || tr('api.saveFailed')));
        setStatus(msg, 'error');
        return false;
    } finally {
        providerSavePending = false;
        document.getElementById('settingsContent')?.setAttribute('aria-busy', 'false');
        heldControls.forEach(([control, disabled]) => { control.disabled = disabled; });
        updateProbeAvailability();
    }
}
function escapeHtml(str){
    return String(str || '').replace(/[&<>"']/g, s => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[s]));
}
function escapeAttr(str){ return escapeHtml(str).replace(/`/g, '&#96;'); }
const pickerFloatingSurfaces = Object.freeze([
    [providerPresetOverlay, document.getElementById('openPresetPickerBtn'), closeProviderPresetPicker],
    [document.getElementById('modelPickerOverlay'), document.getElementById('openPickerBtn'), closeModelPicker],
    [jimengHelpOverlay, document.getElementById('openJimengHelpBtn'), closeJimengHelp],
    [codexHelpOverlay, document.getElementById('openCodexHelpBtn'), closeCodexHelp],
    [geminiCliHelpOverlay, document.getElementById('openGeminiHelpBtn'), closeGeminiCliHelp],
]);
function registerPickerFloatingSurfaces(){
    const dismissal = window.FloatingDismissal;
    if(!dismissal) return;
    pickerFloatingSurfaces.forEach(([overlay, trigger, close]) => {
        if(!overlay || !trigger) return;
        dismissal.register(overlay, {
            kind: 'modal',
            content: '[data-floating-content]',
            trigger,
            close,
        });
    });
}
function closePickerFromControl(event){
    if(!(event.target instanceof Element)) return;
    const control = event.target.closest('button[data-picker-close]');
    if(!control) return;
    const overlay = control.closest('[data-floating-surface]');
    if(!overlay) return;
    window.FloatingDismissal?.closeSurface(overlay);
}
document.addEventListener('click', closePickerFromControl);
document.addEventListener('input', event => {
    if(event.target.matches('input:not([type="checkbox"])')) document.getElementById('autofillAck').checked = false;
});
window.addEventListener('beforeunload', event => {
    if(!hasUnsavedChanges()) return;
    event.preventDefault();
    event.returnValue = '';
});
// 父壳用Ajax切页不会触发iframe的beforeunload；同源导航前同样保护当前草稿。
try {
    if(window.parent !== window){
        const parentDocument = window.parent.document;
        const protectParentNavigation = event => {
            if(!window.frameElement?.isConnected){ parentDocument.removeEventListener('click', protectParentNavigation, true); return; }
            const section = event.target.closest('button[data-section]');
            if(section && section.dataset.section !== 'api-settings'){
                if(!confirmLeaveEditor()){ event.preventDefault(); event.stopImmediatePropagation(); }
                return;
            }
            const link = event.target.closest('a[href]');
            if(!link || link.target === '_blank' || event.ctrlKey || event.metaKey || event.shiftKey || event.altKey) return;
            const url = new URL(link.href, parentDocument.location.href);
            if(url.origin !== location.origin || !url.pathname.startsWith('/static/pages/')) return;
            if(!confirmLeaveEditor()){ event.preventDefault(); event.stopImmediatePropagation(); }
        };
        parentDocument.addEventListener('click', protectParentNavigation, true);
        window.addEventListener('pagehide', () => parentDocument.removeEventListener('click', protectParentNavigation, true));
    }
} catch(_) { /* 非同源宿主只使用浏览器退出保护。 */ }
registerPickerFloatingSurfaces();
window.addEventListener('message', event => {
    if(event.data?.type === 'studio-theme' && window.StudioTheme) window.StudioTheme.set(event.data.theme);
    if(event.data?.type === 'studio-lang' && window.StudioI18n) {
        window.StudioI18n.set(event.data.lang);
        renderEditor();
    }
});
let settingsApiToolbar = null;
function updateSettingsApiToolbarLabels(){
    if(!settingsApiToolbar) return;
    const labels = [
        ['[data-api-settings-action="delete"] [data-i18n="api.delete"]', 'api.delete'],
        ['[data-api-settings-action="save"] [data-i18n="api.save"]', 'api.save'],
    ];
    labels.forEach(([selector, key]) => {
        const label = settingsApiToolbar.querySelector(selector);
        if(label) label.textContent = tr(key);
    });
}
function mountSettingsApiToolbar(){
    if(window.parent === window || !document.documentElement.classList.contains('workspace-embedded')) return;
    try {
        const parentDocument = window.parent.document;
        if(!parentDocument.location.pathname.endsWith('/pages/settings.html')) return;
        const panel = parentDocument.querySelector('[data-panel="api-settings"]');
        const header = panel?.querySelector(':scope > .gw-settings-panel-head');
        const hostActions = header?.lastElementChild;
        const providerEditor = document.getElementById('providerEditor');
        const deleteButton = document.getElementById('deleteBtn');
        const saveButton = document.querySelector('.api-page-save-btn');
        if(!hostActions || !providerEditor || !deleteButton || !saveButton) return;

        parentDocument.querySelector('[data-api-settings-toolbar]')?.remove();
        document.documentElement.classList.add('settings-host');
        const toolbar = parentDocument.createElement('div');
        toolbar.dataset.apiSettingsToolbar = 'true';
        toolbar.setAttribute('role', 'group');
        toolbar.style.cssText = 'display:flex;align-items:center;gap:8px;flex-shrink:0;';
        const actions = [
            [deleteButton, 'delete', deleteProvider],
            [saveButton, 'save', saveProviders],
        ];
        actions.forEach(([button, name, action]) => {
            button.removeAttribute('onclick');
            button.dataset.apiSettingsAction = name;
            button.addEventListener('click', async () => {
                if(button.disabled) return;
                button.disabled = true;
                try { await action(); }
                finally { button.disabled = false; }
            });
            toolbar.appendChild(button);
        });
        hostActions.appendChild(toolbar);
        settingsApiToolbar = toolbar;
        const syncVisibility = () => {
            const hidden = providerEditor.hidden;
            toolbar.hidden = hidden;
            toolbar.style.display = hidden ? 'none' : 'flex';
        };
        const observer = new MutationObserver(syncVisibility);
        observer.observe(providerEditor, {attributes:true, attributeFilter:['hidden']});
        syncVisibility();
        window.addEventListener('pagehide', () => {
            observer.disconnect();
            toolbar.remove();
            settingsApiToolbar = null;
        }, {once:true});
        updateSettingsApiToolbarLabels();
    } catch(_) { /* 非同源或不可访问的宿主继续使用 iframe 内原有操作。 */ }
}
window.addEventListener('studio-lang-change', () => {
    renderEditor();
    updateSettingsApiToolbarLabels();
});
window.onload = () => {
    if(window.StudioTheme) window.StudioTheme.apply(window.StudioTheme.get());
    if(window.StudioI18n) window.StudioI18n.apply();
    loadProviders();
    // 平台名输入时实时预览生成的 ID
    if(nameInput) nameInput.addEventListener('input', updateIdPreview);
    if(protocolInput) protocolInput.addEventListener('change', updateProtocolFromInput);
    if(baseInput) baseInput.addEventListener('input', () => updateApimartDomesticHint());
    if(baseInput) baseInput.addEventListener('blur', normalizeProviderBaseInput);
    if(imageRequestModeInput) imageRequestModeInput.addEventListener('change', () => {
        const item = provider();
        if(!item) return;
        item.image_request_mode = normalizeImageRequestMode(imageRequestModeInput.value);
    });
    if(imageEditRouteInput) imageEditRouteInput.addEventListener('change', () => {
        const item = provider();
        if(!item) return;
        item.image_edit_route = normalizeImageEditRoute(imageEditRouteInput.value);
        syncImageEditRouteButtons(item.image_edit_route);
        refreshAdvancedConfigBadge(item);
    });
    [imageGenEndpointInput, imageEditEndpointInput].forEach(input => {
        if(!input) return;
        input.addEventListener('input', () => {
            input.removeAttribute('aria-invalid');
            const errId = input === imageGenEndpointInput ? 'imageGenEndpointError' : 'imageEditEndpointError';
            const errEl = document.getElementById(errId);
            if(errEl) errEl.textContent = '';
            refreshAdvancedConfigBadge();
        });
    });
    [keyInput].forEach(input => {
        if(input){
            input.addEventListener('input', () => {
                if(input === keyInput) updateApimartDomesticHint();
                updateDirtyState();
            });
            input.addEventListener('paste', event => {
                const targetId = selectedId;
                const clipText = event?.clipboardData?.getData?.('text') || '';
                setTimeout(async () => {
                    if(!targetId || selectedId !== targetId || activeSpecialPanel || providerSavePending) return;
                    const item = providers.find(p => p.id === targetId);
                    if(!item) return;
                    const pasted = (keyInput.value || clipText).trim();
                    if(!pasted) return;
                    const hadPrevKey = Object.prototype.hasOwnProperty.call(item, 'api_key');
                    const prevKey = item.api_key;
                    const hadClearKey = Object.prototype.hasOwnProperty.call(item, '_clearKey');
                    const prevClearKey = item._clearKey;
                    item.api_key = pasted;
                    delete item._clearKey;
                    const ok = await saveProviders();
                    if(ok){
                        if(selectedId === targetId) keyInput.value = '';
                    } else {
                        if(hadPrevKey) item.api_key = prevKey;
                        else delete item.api_key;
                        if(hadClearKey) item._clearKey = prevClearKey;
                        // 保留输入框内容便于用户修正后重试；不调用 updateDirtyState() 以免 syncEditor() 再次写入 item.api_key。
                    }
                }, 0);
            });
        }
    });
    document.addEventListener('input', event => {
        if(event.target.closest('#providerEditor')) updateDirtyState();
    });
    document.addEventListener('change', event => {
        if(event.target.closest('#providerEditor')) updateDirtyState();
    });
    // 首屏静态图标渲染：loadProviders() 为异步，此处统一刷新一次以替换初始 HTML 中的 data-lucide 占位
    refreshIcons();
    mountSettingsApiToolbar();
};

// ---------------------------------------------------------------------------
// QIN-825 LibTV CLI 受控安装、登录/退出、多账户档案与模型目录
// ---------------------------------------------------------------------------
const LIBTV_SHORT_TIMEOUT_MS = 30000;
const LIBTV_SLOW_HINT_MS = 3000;
const LIBTV_LONG_HINT_MS = 20000;
const LIBTV_POLL_INTERVAL_MS = 1500;
const libtvState = {
    initialized: false,
    readonly: false,
    profileId: 'default',
    defaultProfileId: 'default',
    version: 0,
    profiles: [],
    warnings: [],
    modelType: 'video',
    envGen: 0,
    envAbort: null,
    profilesGen: 0,
    profilesAbort: null,
    modelsGen: 0,
    modelsAbort: null,
    installGen: 0,
    installTimer: null,
    installRunning: false,
    installSubmitting: false,
    loginGen: 0,
    loginTimer: null,
    loginAbort: null,
    phoneLoginGen: 0,
    phoneLoginAbort: null,
    phoneStartSubmitting: false,
    phoneVerifySubmitting: false,
    webStartSubmitting: false,
    logoutSubmitting: false,
    activeWebJobId: null,
    activeWebProfileId: null,
    lastStatus: null,
};

function libtvSetButtonsDisabled(ids, disabled){
    ids.forEach(id => {
        const btn = libtvEl(id);
        if(btn) btn.disabled = Boolean(disabled) || libtvState.readonly;
    });
}

function libtvInvalidateInFlightOnLeave(){
    ++libtvState.envGen;
    if(libtvState.envAbort){ libtvState.envAbort.abort(); libtvState.envAbort = null; }
    ++libtvState.profilesGen;
    if(libtvState.profilesAbort){ libtvState.profilesAbort.abort(); libtvState.profilesAbort = null; }
    ++libtvState.modelsGen;
    if(libtvState.modelsAbort){ libtvState.modelsAbort.abort(); libtvState.modelsAbort = null; }
    ++libtvState.phoneLoginGen;
    if(libtvState.phoneLoginAbort){ libtvState.phoneLoginAbort.abort(); libtvState.phoneLoginAbort = null; }
    ++libtvState.installGen;
    libtvStopInstallPoll();
    ++libtvState.loginGen;
    libtvStopLoginPoll();
}

function libtvEl(id){ return document.getElementById(id); }

function libtvSetBadge(id, text, state){
    const el = libtvEl(id);
    if(!el) return;
    el.textContent = String(text || '');
    el.dataset.state = String(state || 'idle');
}

function libtvSyncButtonStates(){
    const ro = libtvState.readonly;
    const set = (id, disabled) => {
        const btn = libtvEl(id);
        if(btn) btn.disabled = ro || Boolean(disabled);
    };
    set('libtvInstallPlanBtn', false);
    set('libtvInstallConfirmBtn', libtvState.installSubmitting || libtvState.installRunning);
    set('libtvUpgradeConfirmBtn', libtvState.installSubmitting || libtvState.installRunning);
    set('libtvInstallCancelBtn', false);
    set('libtvCreateProfileBtn', false);
    set('libtvPhoneStartBtn', libtvState.phoneStartSubmitting);
    set('libtvCaptchaRetryBtn', libtvState.phoneStartSubmitting);
    set('libtvPhoneResendBtn', libtvState.phoneStartSubmitting);
    set('libtvPhoneVerifyBtn', libtvState.phoneVerifySubmitting);
    set('libtvWebStartBtn', libtvState.webStartSubmitting);
    set('libtvLoginCancelBtn', false);
    set('libtvLogoutBtn', libtvState.logoutSubmitting);
    set('libtvFetchModelsBtn', Boolean(libtvState.modelsAbort));
    set('libtvRefreshStatusBtn', false);
    set('libtvProfilesRefreshBtn', false);
    libtvRenderAuthScope();
}

function libtvSetReadonly(isReadonly){
    libtvState.readonly = Boolean(isReadonly);
    const notice = libtvEl('libtvReadonlyNotice');
    if(notice) notice.hidden = !libtvState.readonly;
    libtvSyncButtonStates();
}

function libtvSelectedProfile(){
    return libtvState.profiles.find(item => item.profile_id === libtvState.profileId) || {
        profile_id: 'default',
        label: '默认账户',
        kind: 'default',
        status: 'active',
        is_default: libtvState.defaultProfileId === 'default',
    };
}

function libtvCreateTimedController(timeoutMs, externalAbort){
    const controller = new AbortController();
    let timedOut = false;
    const timer = setTimeout(() => { timedOut = true; controller.abort(); }, timeoutMs);
    if(externalAbort){
        if(externalAbort.aborted) controller.abort();
        else externalAbort.addEventListener('abort', () => controller.abort(), { once: true });
    }
    return {
        signal: controller.signal,
        abort: () => controller.abort(),
        isTimedOut: () => timedOut,
        cleanup: () => clearTimeout(timer),
    };
}

function libtvWithSlowHints(hintEl, fn){
    const slowTimer = setTimeout(() => {
        if(hintEl){ hintEl.textContent = '请求响应较慢，请稍候…（请勿重复点击）'; hintEl.hidden = false; }
    }, LIBTV_SLOW_HINT_MS);
    const longTimer = setTimeout(() => {
        if(hintEl){ hintEl.textContent = '操作仍在服务端执行，未提前判定成功；如需停止请点击取消。'; hintEl.hidden = false; }
    }, LIBTV_LONG_HINT_MS);
    return Promise.resolve().then(fn).finally(() => {
        clearTimeout(slowTimer);
        clearTimeout(longTimer);
        if(hintEl) hintEl.hidden = true;
    });
}

async function libtvFetchJson(url, options = {}, fallbackMessage = '请求失败', { allowStatuses = [], signal } = {}){
    const opts = { ...options };
    if(signal) opts.signal = signal;
    const result = await requestJson(url, opts, fallbackMessage, { allowStatuses });
    if(result.response?.status === 403) libtvSetReadonly(true);
    return result;
}

function libtvRenderEnvMeta(data){
    const box = libtvEl('libtvEnvMeta');
    if(!box) return;
    if(!data){ box.innerHTML = ''; return; }
    const kindMap = { managed: '受控目录', path: '系统 PATH', user_home: '用户主目录', none: '未发现' };
    const loginText = data.logged_in === true ? '已登录' : (data.logged_in === false ? '未登录' : '未知');
    const items = [
        ['平台', data.platform || '未知'],
        ['来源', kindMap[data.executable_kind] || '未知'],
        ['版本', data.version || '未知'],
        ['登录态', loginText],
        ['凭据来源', data.token_source || '—'],
        ['账号', data.masked_account || '—'],
    ];
    box.innerHTML = items.map(([label, val]) => (
        `<div class="libtv-meta-item"><div class="libtv-meta-label">${escapeHtml(label)}</div><div class="libtv-meta-value">${escapeHtml(val)}</div></div>`
    )).join('');
}

function libtvRenderAuthScope(){
    const isDefault = libtvState.profileId === 'default';
    const record = libtvSelectedProfile();
    const isDeleting = record?.status === 'deleting';
    const defaultHint = libtvEl('libtvDefaultReadonlyHint');
    const managed = libtvEl('libtvManagedAuthControls');
    if(defaultHint) defaultHint.hidden = !isDefault;
    if(managed) managed.hidden = isDefault || libtvState.readonly || isDeleting;
    const renameInput = libtvEl('libtvRenameProfileLabel');
    const renameBtn = libtvEl('libtvRenameProfileBtn');
    const delBtn = libtvEl('libtvDeleteProfileBtn');
    const setDefBtn = libtvEl('libtvSetDefaultProfileBtn');
    if(renameInput) renameInput.disabled = isDefault || libtvState.readonly || isDeleting;
    if(renameBtn) renameBtn.disabled = isDefault || libtvState.readonly || isDeleting;
    if(delBtn) delBtn.disabled = isDefault || libtvState.readonly;
    if(setDefBtn) setDefBtn.disabled = libtvState.readonly || isDeleting || record?.is_default === true;
    if(delBtn) delBtn.textContent = isDeleting ? '重试删除' : '删除档案';
}

function libtvRenderProfiles(){
    const list = libtvEl('libtvProfileList');
    if(!list) return;
    if(!libtvState.profiles.length){
        list.innerHTML = '<p class="hint">暂无档案记录。</p>';
        return;
    }
    list.innerHTML = libtvState.profiles.map(item => {
        const selected = item.profile_id === libtvState.profileId;
        const statusText = item.status === 'deleting' ? '删除中' : (item.last_status === 'logged_in' ? '已登录' : (item.last_status === 'logged_out' ? '未登录' : '未知'));
        const defaultBadge = item.is_default ? '<span class="libtv-badge" data-state="ok">默认</span>' : '';
        const kindBadge = item.kind === 'default' ? '<span class="libtv-badge" data-state="idle">只读</span>' : '';
        return `
            <button type="button" class="libtv-profile-card" aria-pressed="${selected}" data-libtv-profile-id="${escapeAttr(item.profile_id)}" onclick="selectLibtvProfile('${escapeAttr(item.profile_id)}')">
                <span class="libtv-profile-card-head">
                    <span class="libtv-profile-name">${escapeHtml(item.label || item.profile_id)}</span>
                    <span class="libtv-profile-badges">${defaultBadge}${kindBadge}</span>
                </span>
                <span class="libtv-profile-meta">${escapeHtml(item.profile_id)} · ${escapeHtml(statusText)}${item.masked_account ? ` · ${escapeHtml(item.masked_account)}` : ''}</span>
            </button>
        `;
    }).join('');
    const warnBox = libtvEl('libtvProfileWarnings');
    if(warnBox){
        if(libtvState.warnings.length){
            warnBox.textContent = `档案目录提示：${libtvState.warnings.join('、')}`;
            warnBox.hidden = false;
        } else {
            warnBox.hidden = true;
            warnBox.textContent = '';
        }
    }
    libtvRenderAuthScope();
    refreshIcons();
}

function libtvRenderInstallState(data){
    const badgeState = data?.state === 'done' ? 'ok' : (data?.state === 'failed' ? 'failed' : (data?.state || 'idle'));
    const labelMap = {
        idle: '未开始', running: '安装中', done: '已完成',
        failed: '失败', cancelled: '已取消', interrupted: '已中断',
    };
    libtvSetBadge('libtvInstallStateBadge', labelMap[data?.state] || data?.state || '未开始', badgeState);
    const prog = libtvEl('libtvInstallProgress');
    if(prog) prog.textContent = data?.message || '尚未开始。';
    const running = data?.state === 'running';
    libtvState.installRunning = running;
    const cancelBtn = libtvEl('libtvInstallCancelBtn');
    const installBtn = libtvEl('libtvInstallConfirmBtn');
    const upgradeBtn = libtvEl('libtvUpgradeConfirmBtn');
    if(cancelBtn) cancelBtn.hidden = !running || libtvState.readonly;
    if(installBtn) installBtn.hidden = running || libtvState.readonly || !(data?.supported && !data?.installed);
    if(upgradeBtn) upgradeBtn.hidden = running || libtvState.readonly || !(data?.supported && data?.installed && data?.upgrade_available);
    libtvSetButtonsDisabled(['libtvInstallConfirmBtn', 'libtvUpgradeConfirmBtn'], libtvState.installSubmitting || running);
}

function libtvRenderLoginState(data){
    const state = data?.state || 'idle';
    const labelMap = {
        idle: '空闲', starting: '启动中', code_sent: '待验码',
        captcha_required: '需人机验证', verifying: '校验中',
        waiting_browser: '等待授权', done: '已登录', logged_out: '已退出',
        timeout: '已超时', cancelled: '已取消', interrupted: '已中断',
        failed: '失败', unknown: '未知', logging_out: '退出中',
    };
    libtvSetBadge('libtvLoginStateBadge', labelMap[state] || state, state);
    const statusEl = libtvEl('libtvLoginStatus');
    if(statusEl) statusEl.textContent = data?.message || (state === 'idle' ? '尚未发起登录操作。' : `状态：${labelMap[state] || state}`);
    const captchaRow = libtvEl('libtvCaptchaRow');
    const codeRow = libtvEl('libtvCodeRow');
    const cancelBtn = libtvEl('libtvLoginCancelBtn');
    if(captchaRow) captchaRow.hidden = state !== 'captcha_required';
    if(codeRow) codeRow.hidden = state !== 'code_sent';
    const canCancel = ['starting', 'code_sent', 'captcha_required', 'verifying', 'waiting_browser'].includes(state) || data?.running === true;
    if(cancelBtn) cancelBtn.hidden = !canCancel || libtvState.readonly;
    const linkBox = libtvEl('libtvOauthLinkBox');
    if(linkBox){
        if(data?.oauth_url){
            const safeUrl = escapeAttr(data.oauth_url);
            linkBox.innerHTML = `请在浏览器打开官方授权链接完成登录：<a href="${safeUrl}" target="_blank" rel="noopener noreferrer">${escapeHtml(data.oauth_url)}</a>（远程部署时回调落在服务器本机 127.0.0.1，请优先使用手机验证码登录）`;
            linkBox.hidden = false;
        } else if(!['starting', 'waiting_browser'].includes(state)){
            linkBox.hidden = true;
            linkBox.innerHTML = '';
        }
    }
}

function libtvStopInstallPoll(){
    if(libtvState.installTimer){ clearTimeout(libtvState.installTimer); libtvState.installTimer = null; }
}

function libtvScheduleInstallPoll(gen){
    libtvStopInstallPoll();
    libtvState.installTimer = setTimeout(async () => {
        if(gen !== libtvState.installGen) return;
        try{
            const { data } = await libtvFetchJson('/api/cli/libtv/install', undefined, '读取安装状态失败');
            if(gen !== libtvState.installGen) return;
            libtvRenderInstallState(data);
            if(data.state === 'running'){
                libtvScheduleInstallPoll(gen);
            } else if(data.state === 'done'){
                await loadLibtvStatus();
            }
        }catch(_e){
            if(gen === libtvState.installGen) libtvSetBadge('libtvInstallStateBadge', '未知', 'warn');
        }
    }, LIBTV_POLL_INTERVAL_MS);
}

function libtvStopLoginPoll(){
    if(libtvState.loginTimer){ clearTimeout(libtvState.loginTimer); libtvState.loginTimer = null; }
    if(libtvState.loginAbort){ libtvState.loginAbort.abort(); libtvState.loginAbort = null; }
}

function libtvScheduleLoginPoll(profileId, gen){
    libtvStopLoginPoll();
    libtvState.loginTimer = setTimeout(async () => {
        if(gen !== libtvState.loginGen || profileId !== libtvState.profileId) return;
        const timed = libtvCreateTimedController(LIBTV_SHORT_TIMEOUT_MS);
        libtvState.loginAbort = timed;
        try{
            const { data } = await libtvFetchJson(
                `/api/cli/libtv/login/web/status?profile_id=${encodeURIComponent(profileId)}`,
                undefined,
                '读取登录状态失败',
                { signal: timed.signal },
            );
            if(gen !== libtvState.loginGen || profileId !== libtvState.profileId) return;
            libtvRenderLoginState(data);
            if(['starting', 'waiting_browser'].includes(data.state) || data.running === true){
                libtvScheduleLoginPoll(profileId, gen);
            } else {
                if(libtvState.activeWebProfileId === profileId){
                    libtvState.activeWebJobId = null;
                    libtvState.activeWebProfileId = null;
                }
                if(data.state === 'done'){
                    await loadLibtvProfiles();
                    await loadLibtvStatus();
                }
            }
        }catch(_e){
            if(gen === libtvState.loginGen) libtvSetBadge('libtvLoginStateBadge', '未知', 'warn');
        }finally{
            timed.cleanup();
        }
    }, LIBTV_POLL_INTERVAL_MS);
}

async function initLibtvPanel(){
    if(libtvState.readonly) return;
    await loadLibtvProfiles();
    await loadLibtvStatus();
    refreshIcons();
}

async function loadLibtvStatus({ preserveLoginState = false } = {}){
    const gen = ++libtvState.envGen;
    if(libtvState.envAbort) libtvState.envAbort.abort();
    const timed = libtvCreateTimedController(LIBTV_SHORT_TIMEOUT_MS);
    libtvState.envAbort = timed;
    libtvSetBadge('libtvEnvStateBadge', '检测中…', 'idle');
    const profileId = libtvState.profileId || 'default';
    return libtvWithSlowHints(libtvEl('libtvSlowHint'), async () => {
        try{
            const { data } = await libtvFetchJson(
                `/api/cli/libtv/status?profile_id=${encodeURIComponent(profileId)}`,
                undefined,
                '探测 LibTV 环境失败',
                { signal: timed.signal },
            );
            if(gen !== libtvState.envGen || profileId !== (libtvState.profileId || 'default')) return;
            libtvSetReadonly(false);
            libtvState.lastStatus = data;
            const stateLabels = {
                ready_logged_in: '已登录可用',
                ready_logged_out: '已安装未登录',
                upgrade_available: '可升级至 1.2.2',
                not_installed: '未安装',
                platform_unsupported: '需手动安装',
                installing: '安装中',
                unknown: '状态未知',
            };
            libtvSetBadge('libtvEnvStateBadge', stateLabels[data.state] || data.state, data.state);
            libtvRenderEnvMeta(data);
            libtvRenderInstallState({ ...data.install, supported: data.supported, installed: data.installed, upgrade_available: data.upgrade_available });
            if(!preserveLoginState){
                libtvRenderLoginState(data.login);
            }
            if(data.install?.state === 'running'){
                const igen = ++libtvState.installGen;
                libtvScheduleInstallPoll(igen);
            }
            if(data.installed){
                setProviderRuntimeStatus('libtv', data.logged_in === true ? 'ok' : 'warn', data.logged_in === true ? '已发现路径' : '未登录');
            } else {
                setProviderRuntimeStatus('libtv', 'warn', '未发现路径');
            }
            updateCliSidebarStatus('libtv');
            refreshIcons();
        }catch(error){
            if(gen !== libtvState.envGen || profileId !== (libtvState.profileId || 'default') || (error?.name === 'AbortError' && !timed.isTimedOut())) return;
            if(error?.status === 403){
                libtvSetReadonly(true);
                libtvSetBadge('libtvEnvStateBadge', '只读', 'warn');
                return;
            }
            libtvSetBadge('libtvEnvStateBadge', '探测失败', 'failed');
            const meta = libtvEl('libtvEnvMeta');
            if(meta && !(libtvState.lastStatus && libtvState.lastStatus.profile_id === profileId)){
                meta.innerHTML = `<div class="hint">${escapeHtml(error?.message || '环境探测失败')}</div>`;
            }
        }finally{
            timed.cleanup();
        }
    });
}

async function loadLibtvInstallPlan(){
    const gen = ++libtvState.installGen;
    const box = libtvEl('libtvInstallPlanBox');
    try{
        const { data } = await libtvFetchJson('/api/cli/libtv/install', undefined, '读取安装计划失败');
        if(gen !== libtvState.installGen) return;
        libtvSetReadonly(false);
        libtvRenderInstallState(data);
        if(box){
            if(data.supported){
                box.textContent = `目标版本：${data.target_version} · 平台：${data.platform} · 大小：${data.expected_size} 字节 · SHA-256：${data.expected_sha256} · 受控目录：${data.install_dir_label}`;
            } else {
                box.textContent = data.manual_install_message || '当前平台暂不支持自动安装，请按官方指引手动安装 1.2.2。';
            }
            box.hidden = false;
        }
        if(data.state === 'running') libtvScheduleInstallPoll(gen);
        refreshIcons();
    }catch(error){
        if(error?.status === 403){ libtvSetReadonly(true); return; }
        const prog = libtvEl('libtvInstallProgress');
        if(prog) prog.textContent = error?.message || '读取安装计划失败';
    }
}

async function startLibtvInstall(action){
    if(libtvState.readonly || libtvState.installSubmitting || libtvState.installRunning) return;
    const label = action === 'upgrade' ? '升级至 LibTV CLI 1.2.2' : '安装 LibTV CLI 1.2.2';
    if(!window.confirm(`确认在服务器受控目录${label}？不会修改系统 PATH 或 ~/.libtv。`)) return;
    if(libtvState.installSubmitting || libtvState.installRunning) return;
    libtvState.installSubmitting = true;
    libtvSetButtonsDisabled(['libtvInstallConfirmBtn', 'libtvUpgradeConfirmBtn', 'libtvInstallPlanBtn'], true);
    const gen = ++libtvState.installGen;
    try{
        const { data } = await libtvFetchJson(
            '/api/cli/libtv/install',
            {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ confirmed: true, action }),
            },
            '启动安装失败',
        );
        if(gen !== libtvState.installGen) return;
        libtvRenderInstallState(data);
        if(data.state === 'running') libtvScheduleInstallPoll(gen);
    }catch(error){
        if(gen !== libtvState.installGen) return;
        if(!libtvState.installRunning){
            const prog = libtvEl('libtvInstallProgress');
            if(prog) prog.textContent = error?.message || '启动安装失败';
        }
    }finally{
        libtvState.installSubmitting = false;
        libtvSetButtonsDisabled(['libtvInstallConfirmBtn', 'libtvUpgradeConfirmBtn', 'libtvInstallPlanBtn'], libtvState.installRunning);
    }
}

async function cancelLibtvInstall(){
    libtvStopInstallPoll();
    try{
        const { data } = await libtvFetchJson('/api/cli/libtv/install/cancel', { method: 'POST' }, '取消安装失败');
        libtvRenderInstallState(data);
    }catch(error){
        const prog = libtvEl('libtvInstallProgress');
        if(prog) prog.textContent = error?.message || '取消安装失败';
    }
}

async function loadLibtvProfiles(){
    const gen = ++libtvState.profilesGen;
    if(libtvState.profilesAbort) libtvState.profilesAbort.abort();
    const timed = libtvCreateTimedController(LIBTV_SHORT_TIMEOUT_MS);
    libtvState.profilesAbort = timed;
    try{
        const { data } = await libtvFetchJson(
            '/api/cli/libtv/profiles',
            undefined,
            '读取档案列表失败',
            { signal: timed.signal },
        );
        if(gen !== libtvState.profilesGen) return;
        libtvSetReadonly(false);
        libtvState.version = Number(data.version) || 0;
        libtvState.defaultProfileId = data.default_profile_id || 'default';
        libtvState.profiles = Array.isArray(data.profiles) ? data.profiles : [];
        libtvState.warnings = Array.isArray(data.warnings) ? data.warnings : [];
        if(!libtvState.profiles.some(item => item.profile_id === libtvState.profileId)){
            libtvState.profileId = libtvState.defaultProfileId || 'default';
        }
        libtvRenderProfiles();
    }catch(error){
        if(gen !== libtvState.profilesGen || (error?.name === 'AbortError' && !timed.isTimedOut())) return;
        if(error?.status === 403){ libtvSetReadonly(true); return; }
        const statusEl = libtvEl('libtvProfileStatus');
        if(statusEl) statusEl.textContent = error?.message || '读取档案列表失败';
    }finally{
        timed.cleanup();
    }
}

function selectLibtvProfile(profileId){
    ++libtvState.loginGen;
    libtvStopLoginPoll();
    ++libtvState.phoneLoginGen;
    if(libtvState.phoneLoginAbort){ libtvState.phoneLoginAbort.abort(); libtvState.phoneLoginAbort = null; }
    ++libtvState.modelsGen;
    if(libtvState.modelsAbort){ libtvState.modelsAbort.abort(); libtvState.modelsAbort = null; }
    libtvSetButtonsDisabled(['libtvFetchModelsBtn'], false);
    libtvState.profileId = profileId || 'default';
    const box = libtvEl('libtvModelsList');
    if(box) box.innerHTML = '';
    const mStatus = libtvEl('libtvModelsStatus');
    if(mStatus) mStatus.textContent = '选择类型后点击拉取。';
    libtvRenderProfiles();
    loadLibtvStatus();
}

async function createLibtvProfile(){
    const input = libtvEl('libtvNewProfileLabel');
    const label = String(input?.value || '').trim();
    const statusEl = libtvEl('libtvProfileStatus');
    if(!label || label.length > 48){
        if(statusEl) statusEl.textContent = '请输入 1-48 字的档案名称。';
        return;
    }
    try{
        const { data } = await libtvFetchJson(
            '/api/cli/libtv/profiles',
            {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ expected_version: libtvState.version, label }),
            },
            '新建档案失败',
        );
        if(input) input.value = '';
        libtvState.version = Number(data.version) || 0;
        libtvState.defaultProfileId = data.default_profile_id || 'default';
        libtvState.profiles = Array.isArray(data.profiles) ? data.profiles : [];
        if(data.profile?.profile_id) libtvState.profileId = data.profile.profile_id;
        libtvRenderProfiles();
        if(statusEl) statusEl.textContent = '已新建托管档案。';
        await loadLibtvStatus();
    }catch(error){
        if(statusEl) statusEl.textContent = error?.message || '新建档案失败';
    }
}

async function renameActiveLibtvProfile(){
    const input = libtvEl('libtvRenameProfileLabel');
    const label = String(input?.value || '').trim();
    const statusEl = libtvEl('libtvProfileStatus');
    const profileId = libtvState.profileId;
    if(!profileId || profileId === 'default' || !label){
        if(statusEl) statusEl.textContent = '请输入新的托管档案名称。';
        return;
    }
    try{
        const { data } = await libtvFetchJson(
            `/api/cli/libtv/profiles/${encodeURIComponent(profileId)}`,
            {
                method: 'PATCH',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ expected_version: libtvState.version, label }),
            },
            '重命名失败',
        );
        if(input) input.value = '';
        libtvState.version = Number(data.version) || 0;
        libtvState.defaultProfileId = data.default_profile_id || 'default';
        libtvState.profiles = Array.isArray(data.profiles) ? data.profiles : [];
        libtvRenderProfiles();
        if(statusEl) statusEl.textContent = '已重命名档案。';
    }catch(error){
        if(statusEl) statusEl.textContent = error?.message || '重命名失败';
    }
}

async function setDefaultLibtvProfile(){
    const statusEl = libtvEl('libtvProfileStatus');
    const profileId = libtvState.profileId;
    try{
        const { data } = await libtvFetchJson(
            `/api/cli/libtv/profiles/${encodeURIComponent(profileId)}`,
            {
                method: 'PATCH',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ expected_version: libtvState.version, set_default: true }),
            },
            '设为默认失败',
        );
        libtvState.version = Number(data.version) || 0;
        libtvState.defaultProfileId = data.default_profile_id || 'default';
        libtvState.profiles = Array.isArray(data.profiles) ? data.profiles : [];
        libtvRenderProfiles();
        if(statusEl) statusEl.textContent = '已更新默认档案。';
    }catch(error){
        if(statusEl) statusEl.textContent = error?.message || '设为默认失败';
    }
}

async function deleteActiveLibtvProfile(){
    const statusEl = libtvEl('libtvProfileStatus');
    const profileId = libtvState.profileId;
    if(!profileId || profileId === 'default') return;
    if(!window.confirm(`确认删除托管档案 ${profileId}？其隔离目录将被清理。`)) return;
    try{
        const { data } = await libtvFetchJson(
            `/api/cli/libtv/profiles/${encodeURIComponent(profileId)}`,
            {
                method: 'DELETE',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ expected_version: libtvState.version, confirmed: true }),
            },
            '删除档案失败',
        );
        libtvState.version = Number(data.version) || 0;
        libtvState.defaultProfileId = data.default_profile_id || 'default';
        libtvState.profiles = Array.isArray(data.profiles) ? data.profiles : [];
        libtvState.profileId = libtvState.defaultProfileId || 'default';
        libtvRenderProfiles();
        if(statusEl) statusEl.textContent = '已删除托管档案。';
        await loadLibtvStatus();
    }catch(error){
        if(statusEl) statusEl.textContent = error?.message || '删除档案失败';
        await loadLibtvProfiles();
    }
}

async function startLibtvPhoneLogin(){
    if(libtvState.readonly || libtvState.phoneStartSubmitting) return;
    const profileId = libtvState.profileId;
    const phone = String(libtvEl('libtvPhoneInput')?.value || '').trim();
    const captcha = String(libtvEl('libtvCaptchaInput')?.value || '').trim();
    const statusEl = libtvEl('libtvLoginStatus');
    if(profileId === 'default'){
        if(statusEl) statusEl.textContent = 'default 档案只读，请先新建并选择托管档案。';
        return;
    }
    if(!/^1[3-9]\d{9}$/.test(phone)){
        if(statusEl) statusEl.textContent = '请输入合法的 11 位大陆手机号。';
        return;
    }
    const payload = { profile_id: profileId, phone };
    if(captcha) payload.captcha = captcha;
    libtvState.phoneStartSubmitting = true;
    libtvSetButtonsDisabled(['libtvPhoneStartBtn', 'libtvCaptchaRetryBtn', 'libtvPhoneResendBtn'], true);
    const gen = ++libtvState.phoneLoginGen;
    if(libtvState.phoneLoginAbort) libtvState.phoneLoginAbort.abort();
    const timed = libtvCreateTimedController(LIBTV_SHORT_TIMEOUT_MS);
    libtvState.phoneLoginAbort = timed;
    return libtvWithSlowHints(libtvEl('libtvSlowHint'), async () => {
        try{
            const { data } = await libtvFetchJson(
                '/api/cli/libtv/login/phone/start',
                {
                    method: 'POST',
                    headers: { 'Content-Type': 'application/json' },
                    body: JSON.stringify(payload),
                },
                '发送验证码失败',
                { signal: timed.signal },
            );
            if(gen !== libtvState.phoneLoginGen || profileId !== libtvState.profileId) return;
            libtvRenderLoginState(data);
        }catch(error){
            if(gen !== libtvState.phoneLoginGen || profileId !== libtvState.profileId || (error?.name === 'AbortError' && !timed.isTimedOut())) return;
            if(statusEl) statusEl.textContent = error?.message || '发送验证码失败';
        }finally{
            timed.cleanup();
            libtvState.phoneStartSubmitting = false;
            libtvSetButtonsDisabled(['libtvPhoneStartBtn', 'libtvCaptchaRetryBtn', 'libtvPhoneResendBtn'], false);
        }
    });
}

async function verifyLibtvPhoneLogin(){
    if(libtvState.readonly || libtvState.phoneVerifySubmitting) return;
    const profileId = libtvState.profileId;
    const phone = String(libtvEl('libtvPhoneInput')?.value || '').trim();
    const code = String(libtvEl('libtvCodeInput')?.value || '').trim();
    const statusEl = libtvEl('libtvLoginStatus');
    if(!/^[0-9]{6}$/.test(code)){
        if(statusEl) statusEl.textContent = '请输入 6 位数字验证码。';
        return;
    }
    libtvState.phoneVerifySubmitting = true;
    libtvSetButtonsDisabled(['libtvPhoneVerifyBtn'], true);
    const gen = ++libtvState.phoneLoginGen;
    if(libtvState.phoneLoginAbort) libtvState.phoneLoginAbort.abort();
    const timed = libtvCreateTimedController(LIBTV_SHORT_TIMEOUT_MS);
    libtvState.phoneLoginAbort = timed;
    return libtvWithSlowHints(libtvEl('libtvSlowHint'), async () => {
        try{
            const { data } = await libtvFetchJson(
                '/api/cli/libtv/login/phone/verify',
                {
                    method: 'POST',
                    headers: { 'Content-Type': 'application/json' },
                    body: JSON.stringify({ profile_id: profileId, phone, code }),
                },
                '校验验证码失败',
                { signal: timed.signal },
            );
            if(gen !== libtvState.phoneLoginGen || profileId !== libtvState.profileId) return;
            const codeInput = libtvEl('libtvCodeInput');
            if(codeInput) codeInput.value = '';
            libtvRenderLoginState(data);
            if(data.state === 'done'){
                await loadLibtvProfiles();
                await loadLibtvStatus();
            }
        }catch(error){
            if(gen !== libtvState.phoneLoginGen || profileId !== libtvState.profileId || (error?.name === 'AbortError' && !timed.isTimedOut())) return;
            if(statusEl) statusEl.textContent = error?.message || '校验验证码失败';
        }finally{
            timed.cleanup();
            libtvState.phoneVerifySubmitting = false;
            libtvSetButtonsDisabled(['libtvPhoneVerifyBtn'], false);
        }
    });
}

async function startLibtvWebLogin(){
    if(libtvState.readonly || libtvState.webStartSubmitting) return;
    const profileId = libtvState.profileId;
    const statusEl = libtvEl('libtvLoginStatus');
    if(profileId === 'default'){
        if(statusEl) statusEl.textContent = 'default 档案只读，请先新建并选择托管档案。';
        return;
    }
    libtvState.webStartSubmitting = true;
    libtvSetButtonsDisabled(['libtvWebStartBtn'], true);
    const gen = ++libtvState.loginGen;
    try{
        const { data } = await libtvFetchJson(
            '/api/cli/libtv/login/web/start',
            {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ profile_id: profileId }),
            },
            '启动浏览器登录失败',
        );
        if(gen !== libtvState.loginGen || profileId !== libtvState.profileId) return;
        libtvState.activeWebJobId = data.job_id || null;
        libtvState.activeWebProfileId = profileId;
        libtvRenderLoginState(data);
        if(['starting', 'waiting_browser'].includes(data.state) || data.running === true){
            libtvScheduleLoginPoll(profileId, gen);
        }
    }catch(error){
        if(gen !== libtvState.loginGen || profileId !== libtvState.profileId) return;
        if(statusEl) statusEl.textContent = error?.message || '启动浏览器登录失败';
    }finally{
        libtvState.webStartSubmitting = false;
        libtvSetButtonsDisabled(['libtvWebStartBtn'], false);
    }
}

async function cancelLibtvLogin(){
    const profileId = libtvState.profileId;
    const jobId = libtvState.activeWebProfileId === profileId ? libtvState.activeWebJobId : null;
    libtvStopLoginPoll();
    ++libtvState.loginGen;
    ++libtvState.phoneLoginGen;
    if(libtvState.phoneLoginAbort){ libtvState.phoneLoginAbort.abort(); libtvState.phoneLoginAbort = null; }
    const payload = { profile_id: profileId };
    if(jobId) payload.job_id = jobId;
    try{
        const { data } = await libtvFetchJson(
            '/api/cli/libtv/login/cancel',
            {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify(payload),
            },
            '取消登录失败',
        );
        if(profileId !== libtvState.profileId) return;
        libtvState.activeWebJobId = null;
        libtvState.activeWebProfileId = null;
        libtvRenderLoginState(data);
    }catch(error){
        if(profileId !== libtvState.profileId) return;
        const statusEl = libtvEl('libtvLoginStatus');
        if(statusEl) statusEl.textContent = error?.message || '取消登录失败';
    }
}

async function logoutLibtvProfile(){
    if(libtvState.readonly || libtvState.logoutSubmitting) return;
    const profileId = libtvState.profileId;
    if(profileId === 'default') return;
    if(!window.confirm(`确认退出托管档案 ${profileId} 的 LibTV 登录？`)) return;
    libtvState.logoutSubmitting = true;
    libtvSetButtonsDisabled(['libtvLogoutBtn'], true);
    libtvStopLoginPoll();
    try{
        const { data } = await libtvFetchJson(
            '/api/cli/libtv/logout',
            {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ profile_id: profileId, confirmed: true }),
            },
            '退出登录失败',
            { allowStatuses: [503] },
        );
        if(profileId !== libtvState.profileId) return;
        const loggedOut = data?.state === 'logged_out';
        libtvRenderLoginState(data);
        const list = libtvEl('libtvModelsList');
        if(loggedOut && list) list.innerHTML = '';
        await loadLibtvProfiles();
        await loadLibtvStatus({ preserveLoginState: !loggedOut });
        if(!loggedOut && profileId === libtvState.profileId){
            libtvRenderLoginState(data);
        }
    }catch(error){
        if(profileId !== libtvState.profileId) return;
        libtvSetBadge('libtvLoginStateBadge', '失败', 'failed');
        const statusEl = libtvEl('libtvLoginStatus');
        if(statusEl) statusEl.textContent = error?.message || '退出登录失败';
    }finally{
        libtvState.logoutSubmitting = false;
        libtvSetButtonsDisabled(['libtvLogoutBtn'], false);
    }
}

function selectLibtvModelType(kind){
    const nextType = kind === 'image' ? 'image' : 'video';
    if(libtvState.modelType !== nextType){
        ++libtvState.modelsGen;
        if(libtvState.modelsAbort){ libtvState.modelsAbort.abort(); libtvState.modelsAbort = null; }
        libtvSetButtonsDisabled(['libtvFetchModelsBtn'], false);
    }
    libtvState.modelType = nextType;
    const vBtn = libtvEl('libtvModelTypeVideoBtn');
    const iBtn = libtvEl('libtvModelTypeImageBtn');
    if(vBtn){ vBtn.classList.toggle('active', libtvState.modelType === 'video'); vBtn.setAttribute('aria-pressed', String(libtvState.modelType === 'video')); }
    if(iBtn){ iBtn.classList.toggle('active', libtvState.modelType === 'image'); iBtn.setAttribute('aria-pressed', String(libtvState.modelType === 'image')); }
}

async function loadLibtvModels(){
    const capturedProfileId = libtvState.profileId || 'default';
    const capturedType = libtvState.modelType || 'video';
    const gen = ++libtvState.modelsGen;
    if(libtvState.modelsAbort) libtvState.modelsAbort.abort();
    const timed = libtvCreateTimedController(LIBTV_SHORT_TIMEOUT_MS);
    libtvState.modelsAbort = timed;
    const statusEl = libtvEl('libtvModelsStatus');
    const listEl = libtvEl('libtvModelsList');
    libtvSetButtonsDisabled(['libtvFetchModelsBtn'], true);
    if(statusEl) statusEl.textContent = '拉取模型目录中…';
    return libtvWithSlowHints(libtvEl('libtvSlowHint'), async () => {
        try{
            const { data } = await libtvFetchJson(
                `/api/cli/libtv/models?profile_id=${encodeURIComponent(capturedProfileId)}&type=${encodeURIComponent(capturedType)}`,
                undefined,
                '拉取模型目录失败',
                { signal: timed.signal },
            );
            if(
                gen !== libtvState.modelsGen
                || capturedProfileId !== (libtvState.profileId || 'default')
                || capturedType !== (libtvState.modelType || 'video')
            ) return;
            const items = Array.isArray(data) ? data : [];
            if(statusEl) statusEl.textContent = items.length ? `已获取 ${items.length} 个模型。` : '当前目录无可用模型。';
            if(listEl){
                listEl.innerHTML = items.map(item => (
                    `<div class="libtv-model-item"><div class="libtv-model-name">${escapeHtml(item.name || item.key)}</div><div class="libtv-model-key">${escapeHtml(item.key)}</div></div>`
                )).join('');
            }
        }catch(error){
            if(
                gen !== libtvState.modelsGen
                || capturedProfileId !== (libtvState.profileId || 'default')
                || capturedType !== (libtvState.modelType || 'video')
                || (error?.name === 'AbortError' && !timed.isTimedOut())
            ) return;
            if(statusEl) statusEl.textContent = error?.message || '拉取模型目录失败';
        }finally{
            timed.cleanup();
            if(gen === libtvState.modelsGen){
                libtvState.modelsAbort = null;
                libtvSetButtonsDisabled(['libtvFetchModelsBtn'], false);
            }
        }
    });
}

function stopLibtvLoginOnPageLeave(){
    libtvStopInstallPoll();
    libtvStopLoginPoll();
    if(libtvState.activeWebProfileId && libtvState.activeWebJobId){
        const payload = JSON.stringify({
            profile_id: libtvState.activeWebProfileId,
            job_id: libtvState.activeWebJobId,
        });
        try{
            (typeof window !== 'undefined' && window.GW?.apiFetch ? window.GW.apiFetch : fetch)('/api/cli/libtv/login/cancel', {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: payload,
                keepalive: true,
            }).catch(() => {});
        }catch(_e){}
    }
}
window.addEventListener('pagehide', stopLibtvLoginOnPageLeave);

/* ── QIN-826 可灵 CLI 配置与多账户管理 ─────────────────────────────────── */
const KLING_SHORT_TIMEOUT_MS = 30000;
const KLING_SLOW_HINT_MS = 3000;
const KLING_LONG_HINT_MS = 20000;
const KLING_POLL_INTERVAL_MS = 1500;
const KLING_SELECTED_PROFILE_KEY = 'gw.kling.selected_profile_id';
const klingState = {
    initialized: false,
    readonly: false,
    managedProfilesSupported: true,
    profileId: 'default',
    defaultProfileId: 'default',
    version: 0,
    profiles: [],
    warnings: [],
    selectedInstallRegion: null,
    newProfileRegion: null,
    lastInstallPlan: null,
    activeInstallRegion: null,
    activeInstallJobId: null,
    installRunning: false,
    installSubmitting: false,
    envGen: 0,
    envAbort: null,
    envPromise: null,
    envProfileId: null,
    profilesGen: 0,
    profilesAbort: null,
    modelsGen: 0,
    modelsAbort: null,
    accountGen: 0,
    accountAbort: null,
    installGen: 0,
    installTimer: null,
    loginGen: 0,
    loginTimer: null,
    loginAbort: null,
    loginStartSubmitting: false,
    logoutSubmitting: false,
    activeLoginJobId: null,
    activeLoginProfileId: null,
    activeOauthUrl: null,
    lastStatus: null,
};

function klingReadStoredProfileId(){
    try{
        const val = window.localStorage?.getItem(KLING_SELECTED_PROFILE_KEY);
        return (typeof val === 'string' && val.trim()) ? val.trim() : null;
    }catch(_e){ return null; }
}

function klingWriteStoredProfileId(profileId){
    try{
        if(profileId && typeof profileId === 'string'){
            window.localStorage?.setItem(KLING_SELECTED_PROFILE_KEY, profileId);
        } else {
            window.localStorage?.removeItem(KLING_SELECTED_PROFILE_KEY);
        }
    }catch(_e){}
}

function klingEl(id){ return document.getElementById(id); }

function klingSetBadge(id, text, state){
    const el = klingEl(id);
    if(!el) return;
    el.textContent = String(text || '');
    el.dataset.state = String(state || 'idle');
}

function klingSetButtonsDisabled(ids, disabled){
    ids.forEach(id => {
        const btn = klingEl(id);
        if(btn) btn.disabled = Boolean(disabled) || klingState.readonly;
    });
}

function klingStopInstallPoll(){
    if(klingState.installTimer){
        clearTimeout(klingState.installTimer);
        klingState.installTimer = null;
    }
}

function klingStopLoginPoll(){
    if(klingState.loginTimer){
        clearTimeout(klingState.loginTimer);
        klingState.loginTimer = null;
    }
    if(klingState.loginAbort){
        klingState.loginAbort.abort();
        klingState.loginAbort = null;
    }
}

function klingInvalidateInFlightOnLeave(){
    ++klingState.envGen;
    if(klingState.envAbort){ klingState.envAbort.abort(); klingState.envAbort = null; }
    ++klingState.profilesGen;
    if(klingState.profilesAbort){ klingState.profilesAbort.abort(); klingState.profilesAbort = null; }
    ++klingState.modelsGen;
    if(klingState.modelsAbort){ klingState.modelsAbort.abort(); klingState.modelsAbort = null; }
    ++klingState.accountGen;
    if(klingState.accountAbort){ klingState.accountAbort.abort(); klingState.accountAbort = null; }
    ++klingState.installGen;
    klingStopInstallPoll();
    ++klingState.loginGen;
    klingStopLoginPoll();
}

function klingSelectedProfile(){
    return klingState.profiles.find(item => item.profile_id === klingState.profileId) || {
        profile_id: 'default',
        label: '默认账户',
        kind: 'default',
        region: null,
        region_mode: 'inherit_installed',
        status: 'active',
        is_default: klingState.defaultProfileId === 'default',
    };
}

function klingCreateTimedController(timeoutMs, externalAbort){
    const controller = new AbortController();
    let timedOut = false;
    const timer = setTimeout(() => { timedOut = true; controller.abort(); }, timeoutMs);
    if(externalAbort){
        if(externalAbort.aborted) controller.abort();
        else externalAbort.addEventListener('abort', () => controller.abort(), { once: true });
    }
    const scope = { signal: controller.signal };
    scope.abort = () => controller.abort();
    scope.isTimedOut = () => timedOut;
    scope.cleanup = () => clearTimeout(timer);
    return scope;
}

function klingWithSlowHints(hintEl, fn){
    const slowTimer = setTimeout(() => {
        if(hintEl){ hintEl.textContent = '请求响应较慢，请稍候…（请勿重复点击）'; hintEl.hidden = false; }
    }, KLING_SLOW_HINT_MS);
    const longTimer = setTimeout(() => {
        if(hintEl){ hintEl.textContent = '操作仍在服务端执行，未提前判定成功；如需停止请点击取消。'; hintEl.hidden = false; }
    }, KLING_LONG_HINT_MS);
    return Promise.resolve().then(fn).finally(() => {
        clearTimeout(slowTimer);
        clearTimeout(longTimer);
        if(hintEl) hintEl.hidden = true;
    });
}

async function klingFetchJson(url, options = {}, fallbackMessage = '请求失败', { allowStatuses = [], signal } = {}){
    const opts = { ...options };
    if(signal) opts.signal = signal;
    try{
        const result = await requestJson(url, opts, fallbackMessage, { allowStatuses });
        if(result.response?.status === 403){
            klingSetReadonly(true);
        } else if(result.response?.ok && klingState.readonly){
            klingSetReadonly(false);
        }
        return result;
    }catch(error){
        if(error?.status === 403) klingSetReadonly(true);
        throw error;
    }
}

function klingRenderRegionPickers(){
    const installCn = klingEl('klingInstallRegionCnBtn');
    const installGlobal = klingEl('klingInstallRegionGlobalBtn');
    if(installCn) installCn.setAttribute('aria-pressed', String(klingState.selectedInstallRegion === 'cn'));
    if(installGlobal) installGlobal.setAttribute('aria-pressed', String(klingState.selectedInstallRegion === 'global'));
    const profileCn = klingEl('klingProfileRegionCnBtn');
    const profileGlobal = klingEl('klingProfileRegionGlobalBtn');
    if(profileCn) profileCn.setAttribute('aria-pressed', String(klingState.newProfileRegion === 'cn'));
    if(profileGlobal) profileGlobal.setAttribute('aria-pressed', String(klingState.newProfileRegion === 'global'));
}

function selectKlingInstallRegion(region){
    if(region !== 'cn' && region !== 'global') return;
    klingState.selectedInstallRegion = region;
    klingRenderRegionPickers();
    if(klingState.lastInstallPlan){
        klingRenderInstallPlan(klingState.lastInstallPlan);
    } else {
        const progressEl = klingEl('klingInstallProgress');
        if(progressEl){
            progressEl.textContent = `已选择目标区域：${region === 'cn' ? '中国大陆版 (cn)' : '国际版 (global)'}。请点击“查看安装计划”。`;
        }
    }
    klingSyncButtonStates();
}

function selectKlingProfileRegion(region){
    if(region !== 'cn' && region !== 'global') return;
    klingState.newProfileRegion = region;
    klingRenderRegionPickers();
    klingSyncButtonStates();
}

function klingIsDefaultProfile(item){
    if(!item) return false;
    return item.is_default === true || item.profile_id === klingState.defaultProfileId;
}

function klingRenderAuthScope(){
    const current = klingSelectedProfile();
    const isDefault = current.profile_id === 'default' || current.kind === 'default';
    const isDeleting = current.status === 'deleting';
    const readonlyHint = klingEl('klingDefaultReadonlyHint');
    const controls = klingEl('klingManagedAuthControls');
    if(readonlyHint) readonlyHint.hidden = !isDefault;
    if(controls) controls.hidden = isDefault;

    const renameInput = klingEl('klingRenameProfileLabel');
    const renameBtn = klingEl('klingRenameProfileBtn');
    const deleteBtn = klingEl('klingDeleteProfileBtn');
    const setDefaultBtn = klingEl('klingSetDefaultProfileBtn');
    if(renameInput){
        renameInput.disabled = klingState.readonly || isDefault || isDeleting;
        if(!renameInput.value || renameInput.dataset.profileId !== current.profile_id){
            renameInput.value = isDefault ? '' : (current.label || '');
            renameInput.dataset.profileId = current.profile_id;
        }
    }
    if(renameBtn) renameBtn.disabled = klingState.readonly || isDefault || isDeleting;
    if(deleteBtn) deleteBtn.disabled = klingState.readonly || isDefault || isDeleting;
    if(setDefaultBtn) setDefaultBtn.disabled = klingState.readonly || isDeleting || klingIsDefaultProfile(current);
}

function klingSyncButtonStates(){
    const ro = klingState.readonly;
    const unsupported = !klingState.managedProfilesSupported;
    const regionChosen = klingState.selectedInstallRegion === 'cn' || klingState.selectedInstallRegion === 'global';
    const set = (id, disabled) => {
        const btn = klingEl(id);
        if(btn) btn.disabled = ro || Boolean(disabled);
    };
    set('klingInstallPlanBtn', false);
    set('klingInstallConfirmBtn', !regionChosen || klingState.installSubmitting || klingState.installRunning);
    set('klingUpgradeConfirmBtn', !regionChosen || klingState.installSubmitting || klingState.installRunning);
    set('klingInstallCancelBtn', false);
    set('klingCreateProfileBtn', unsupported);
    set('klingLoginStartBtn', klingState.loginStartSubmitting);
    set('klingLoginCancelBtn', false);
    set('klingLogoutBtn', klingState.logoutSubmitting);
    set('klingFetchAccountBtn', Boolean(klingState.accountAbort));
    set('klingFetchModelsBtn', Boolean(klingState.modelsAbort));
    set('klingRefreshStatusBtn', false);
    set('klingProfilesRefreshBtn', false);
    const unsupNotice = klingEl('klingProfilesUnsupportedNotice');
    if(unsupNotice) unsupNotice.hidden = !unsupported;
    klingRenderRegionPickers();
    klingRenderAuthScope();
}

function klingSetReadonly(isReadonly){
    klingState.readonly = Boolean(isReadonly);
    const notice = klingEl('klingReadonlyNotice');
    if(notice) notice.hidden = !klingState.readonly;
    klingSyncButtonStates();
}

function klingRenderEnvMeta(data){
    const box = klingEl('klingEnvMeta');
    if(!box) return;
    if(!data){ box.innerHTML = ''; return; }
    const sourceMap = { path: '宿主 PATH 复用', managed: '受控安装目录', none: '未安装' };
    const regionMap = { cn: '中国大陆版 (cn)', global: '国际版 (global)' };
    const loginText = data.logged_in === true ? '已登录' : (data.logged_in === false ? '未登录' : '未知');
    const nodeInfo = data.node || {};
    const nodeText = nodeInfo.available
        ? `${nodeInfo.version || '已就绪'}（${nodeInfo.source === 'managed_node' ? '托管 Node' : (nodeInfo.source === 'managed_gemini' ? '复用 Gemini Node' : '宿主 Node')}）`
        : (nodeInfo.version ? `版本不兼容（${nodeInfo.version}）` : '未检测到兼容 Node');
    const regionText = data.region_ambiguous
        ? '双区并存（需指定档案）'
        : (regionMap[data.region] || (data.region_mode === 'inherit_installed' ? '沿用已安装区域' : '未选区'));
    const items = [
        ['命令来源', sourceMap[data.cli_source] || '未知'],
        ['当前区域', regionText],
        ['CLI 版本', data.version || '未知'],
        ['Node 运行时', nodeText],
        ['登录状态', loginText],
        ['当前档案', data.profile_id || klingState.profileId],
    ];
    if(data.masked_account) items.push(['脱敏账号', data.masked_account]);
    box.innerHTML = items.map(([label, value]) => (
        `<div class="kling-meta-item"><div class="kling-meta-label">${escapeHtml(label)}</div><div class="kling-meta-value">${escapeHtml(value)}</div></div>`
    )).join('');
}

function klingUpdateSidebarStatus(state, label){
    providerRuntimeStatus.kling = { state, label };
    renderCliSidebar();
    refreshIcons();
}

function initKlingPanel(){
    klingRenderRegionPickers();
    klingSyncButtonStates();
    if(!klingState.initialized){
        klingState.initialized = true;
    }
    loadKlingInstallPlan({ silent: true });
    loadKlingProfiles().then(() => loadKlingStatus(klingState.profileId));
}

async function discoverKling(){
    const statusEl = klingEl('klingDiscoveryStatus');
    if(statusEl) statusEl.textContent = '正在检测服务器路径…';
    try{
        const { data } = await discoverCli('kling', '检测可灵 CLI 路径失败');
        const installed = Boolean(data?.installed);
        if(statusEl){
            statusEl.textContent = installed
                ? '已检测到服务器存在可灵 CLI 路径（路径存在不代表已登录或可生成）。'
                : '服务器未检测到可灵 CLI；请选择区域后执行受控安装。';
        }
        klingUpdateSidebarStatus(installed ? 'warn' : '', installed ? '已发现路径' : '未安装');
    }catch(error){
        if(statusEl) statusEl.textContent = error?.message || '检测路径失败';
    }
}

async function loadKlingStatus(profileIdOverride){
    const gen = ++klingState.envGen;
    if(klingState.envAbort){ klingState.envAbort.abort(); klingState.envAbort = null; }
    const timed = klingCreateTimedController(KLING_SHORT_TIMEOUT_MS);
    klingState.envAbort = timed;
    const pid = profileIdOverride || klingState.profileId || 'default';
    klingState.envProfileId = pid;
    const statusEl = klingEl('klingDiscoveryStatus');
    klingSetButtonsDisabled(['klingRefreshStatusBtn'], true);
    if(statusEl) statusEl.textContent = '正在探测服务器环境、Node 与登录状态…';
    const task = klingWithSlowHints(klingEl('klingSlowHint'), async () => {
        try{
            const { data } = await klingFetchJson(
                `/api/cli/kling/status?profile_id=${encodeURIComponent(pid)}`,
                undefined,
                '探测可灵 CLI 状态失败',
                { signal: timed.signal },
            );
            if(gen !== klingState.envGen) return;
            klingState.lastStatus = data;
            if(typeof data?.managed_profiles_supported === 'boolean'){
                klingState.managedProfilesSupported = data.managed_profiles_supported;
            }
            klingRenderEnvMeta(data);
            const isInstalled = data?.cli_source === 'managed' || data?.cli_source === 'path';
            if(data?.region_ambiguous){
                klingSetBadge('klingEnvStateBadge', '双区需选档案', 'warn');
                if(statusEl) statusEl.textContent = '检测到双区受控包并存，请新建或切换至指定区域托管档案。';
                klingUpdateSidebarStatus('warn', '双区需选档案');
            } else if(!isInstalled){
                klingSetBadge('klingEnvStateBadge', '未安装', 'idle');
                if(statusEl) statusEl.textContent = '尚未安装可灵 CLI；请先手动选择中国大陆版或国际版后再安装。';
                klingUpdateSidebarStatus('', '未安装');
            } else if(data?.logged_in === true){
                klingSetBadge('klingEnvStateBadge', '已登录', 'ready_logged_in');
                if(statusEl) statusEl.textContent = `可灵 CLI ${data.version || ''} 已就绪并登录${data.masked_account ? `（${data.masked_account}）` : ''}。`;
                klingUpdateSidebarStatus('ok', '已登录');
            } else if(data?.logged_in === false){
                klingSetBadge('klingEnvStateBadge', '未登录', 'warn');
                if(statusEl) statusEl.textContent = `可灵 CLI ${data.version || ''} 已安装但当前档案未登录。`;
                klingUpdateSidebarStatus('warn', '未登录');
            } else {
                klingSetBadge('klingEnvStateBadge', '状态未知', 'unknown');
                if(statusEl) statusEl.textContent = `已检测到可灵 CLI，登录态待确认（${data?.login_reason || 'unknown'}）。`;
                klingUpdateSidebarStatus('warn', '状态未知');
            }
            klingSyncButtonStates();
        }catch(error){
            if(gen !== klingState.envGen || (error?.name === 'AbortError' && !timed.isTimedOut())) return;
            klingSetBadge('klingEnvStateBadge', '探测失败', 'failed');
            if(statusEl) statusEl.textContent = error?.message || '探测可灵 CLI 状态失败';
            klingUpdateSidebarStatus('error', '探测失败');
        }finally{
            timed.cleanup();
            if(gen === klingState.envGen){
                klingState.envAbort = null;
                klingState.envPromise = null;
                klingState.envProfileId = null;
                klingSetButtonsDisabled(['klingRefreshStatusBtn'], false);
            }
        }
    });
    klingState.envPromise = task;
    return task;
}

function klingRenderInstallPlan(data){
    klingState.lastInstallPlan = data;
    const box = klingEl('klingInstallPlanBox');
    const progressEl = klingEl('klingInstallProgress');
    const installBtn = klingEl('klingInstallConfirmBtn');
    const upgradeBtn = klingEl('klingUpgradeConfirmBtn');
    const cancelBtn = klingEl('klingInstallCancelBtn');
    const regions = data?.regions || {};
    const selected = klingState.selectedInstallRegion;
    const nodeInfo = data?.node || {};

    let anyRunningRegion = null;
    for(const r of ['cn', 'global']){
        if(regions[r]?.running){
            anyRunningRegion = r;
            break;
        }
    }
    klingState.installRunning = Boolean(anyRunningRegion);
    klingState.activeInstallRegion = anyRunningRegion;
    klingState.activeInstallJobId = anyRunningRegion ? (regions[anyRunningRegion]?.task?.job_id || null) : null;

    if(box){
        if(!selected){
            box.hidden = false;
            box.textContent = `目标版本：${regions.cn?.version || '0.5.13'}；Node 运行时：${nodeInfo.available ? (nodeInfo.version || '兼容') : (nodeInfo.can_auto_install_node ? '缺失（win-x64 将自动托管安装 Node）' : '缺失且当前平台不支持自动安装 Node')}。请先手动选择“中国大陆版 (cn)”或“国际版 (global)”。`;
        } else {
            const info = regions[selected] || {};
            const regionLabel = selected === 'cn' ? '中国大陆版 (cn)' : '国际版 (global)';
            const pkgLabel = info.package || (selected === 'cn' ? '@klingai/cli-cn' : '@klingai/cli-global');
            const installedVer = info.installed_version || '未安装';
            box.hidden = false;
            box.textContent = `所选区域：${regionLabel} · 包名：${pkgLabel} · 目标版本：${info.version || '0.5.13'} · 当前版本：${installedVer} · Node：${nodeInfo.available ? (nodeInfo.version || '已就绪') : (nodeInfo.can_auto_install_node ? '将托管安装 Node 22' : '缺少兼容 Node')}`;
        }
    }

    const activeRegionInfo = selected ? regions[selected] : null;
    const job = anyRunningRegion ? (regions[anyRunningRegion]?.task || activeRegionInfo?.task) : (activeRegionInfo?.task || null);
    if(anyRunningRegion){
        klingSetBadge('klingInstallStateBadge', `安装中 (${anyRunningRegion})`, 'warn');
        if(progressEl) progressEl.textContent = job?.stage_message || job?.message || `正在执行 ${anyRunningRegion} 区域安装任务…`;
        if(installBtn) installBtn.hidden = true;
        if(upgradeBtn) upgradeBtn.hidden = true;
        if(cancelBtn) cancelBtn.hidden = false;
    } else if(selected && activeRegionInfo){
        if(cancelBtn) cancelBtn.hidden = true;
        if(activeRegionInfo.installability === 'unsupported'){
            klingSetBadge('klingInstallStateBadge', '仅支持手动安装', 'failed');
            if(installBtn) installBtn.hidden = true;
            if(upgradeBtn) upgradeBtn.hidden = true;
            if(progressEl) progressEl.textContent = activeRegionInfo.manual_guide || '官方发行包存在未固定运行依赖，请按手动指引安装。';
        } else if(activeRegionInfo.installability === 'missing_node' || activeRegionInfo.block_reason === 'missing_node'){
            klingSetBadge('klingInstallStateBadge', '缺少 Node.js', 'warn');
            if(installBtn) installBtn.hidden = true;
            if(upgradeBtn) upgradeBtn.hidden = true;
            const reqNode = nodeInfo?.required ? `（需要 Node.js ${nodeInfo.required}）` : '';
            if(progressEl) progressEl.textContent = activeRegionInfo.manual_guide || data?.manual_guide || `当前主机缺少满足要求的 Node.js${reqNode}，请先按官方指引手动安装 Node.js 与可灵 CLI。`;
        } else if(activeRegionInfo.installed && !activeRegionInfo.upgrade_available){
            klingSetBadge('klingInstallStateBadge', '已是最新', 'done');
            if(installBtn) installBtn.hidden = true;
            if(upgradeBtn) upgradeBtn.hidden = true;
            if(progressEl) progressEl.textContent = `${selected} 区域受控包已是目标版本 ${activeRegionInfo.installed_version}。`;
        } else if(activeRegionInfo.installed && activeRegionInfo.upgrade_available){
            klingSetBadge('klingInstallStateBadge', '可升级', 'upgrade_available');
            if(installBtn) installBtn.hidden = true;
            if(upgradeBtn) upgradeBtn.hidden = false;
            if(progressEl) progressEl.textContent = `${selected} 区域可从 ${activeRegionInfo.installed_version} 升级至 ${activeRegionInfo.version}。`;
        } else {
            const st = job?.state || 'idle';
            const isFailed = st === 'failed' || st === 'interrupted';
            const badgeText = st === 'failed' ? '上次失败' : (st === 'interrupted' ? '上次中断' : (st === 'canceled' ? '已取消' : '待安装'));
            klingSetBadge('klingInstallStateBadge', badgeText, isFailed ? 'failed' : 'idle');
            if(installBtn) installBtn.hidden = false;
            if(upgradeBtn) upgradeBtn.hidden = true;
            if(progressEl){
                if(isFailed){
                    const errDetail = job?.error_message || job?.stage_message || (job?.error_code ? `安装失败（${job.error_code}）` : '上次安装未完成，请重试。');
                    progressEl.textContent = job?.error_code && !String(errDetail).includes(job.error_code)
                        ? `${errDetail}（${job.error_code}）`
                        : errDetail;
                } else if(st === 'canceled'){
                    progressEl.textContent = job?.stage_message || '上次安装已取消，可重新点击确认安装。';
                } else {
                    progressEl.textContent = job?.stage_message || job?.message || `已就绪，点击“确认安装 ${activeRegionInfo.version || '0.5.13'}”开始受控安装。`;
                }
            }
        }
    } else {
        if(installBtn) installBtn.hidden = true;
        if(upgradeBtn) upgradeBtn.hidden = true;
        if(cancelBtn) cancelBtn.hidden = true;
        klingSetBadge('klingInstallStateBadge', '待选区', 'idle');
        if(progressEl) progressEl.textContent = '请先手动选择中国大陆版 (cn) 或国际版 (global)。';
    }
    klingSyncButtonStates();
}

async function loadKlingInstallPlan({ silent = false } = {}){
    const gen = ++klingState.installGen;
    const progressEl = klingEl('klingInstallProgress');
    if(!silent && progressEl) progressEl.textContent = '正在获取安装计划…';
    try{
        const { data } = await klingFetchJson('/api/cli/kling/install', undefined, '读取可灵 CLI 安装计划失败');
        if(gen !== klingState.installGen) return;
        klingRenderInstallPlan(data);
        if(klingState.installRunning){
            klingScheduleInstallPoll(gen);
        }
    }catch(error){
        if(gen !== klingState.installGen) return;
        if(!silent && progressEl) progressEl.textContent = error?.message || '读取安装计划失败';
    }
}

function klingScheduleInstallPoll(gen){
    klingStopInstallPoll();
    klingState.installTimer = setTimeout(async () => {
        if(gen !== klingState.installGen) return;
        try{
            const { data } = await klingFetchJson('/api/cli/kling/install', undefined, '轮询安装进度失败');
            if(gen !== klingState.installGen) return;
            const wasRunning = klingState.installRunning;
            klingRenderInstallPlan(data);
            if(klingState.installRunning){
                klingScheduleInstallPoll(gen);
            } else if(wasRunning){
                loadKlingStatus();
            }
        }catch(_error){
            if(gen === klingState.installGen) klingScheduleInstallPoll(gen);
        }
    }, KLING_POLL_INTERVAL_MS);
}

async function startKlingInstall(action){
    const region = klingState.selectedInstallRegion;
    const progressEl = klingEl('klingInstallProgress');
    if(region !== 'cn' && region !== 'global'){
        if(progressEl) progressEl.textContent = '请先手动选择安装区域（中国大陆版 cn 或国际版 global），系统不会自动猜区。';
        return;
    }
    const gen = ++klingState.installGen;
    klingState.installSubmitting = true;
    klingSyncButtonStates();
    if(progressEl) progressEl.textContent = `正在提交 ${region} 区域${action === 'upgrade' ? '升级' : '安装'}任务…`;
    try{
        const { data } = await klingFetchJson(
            '/api/cli/kling/install',
            {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ action, region, confirmed: true }),
            },
            '启动可灵 CLI 安装失败',
        );
        if(gen !== klingState.installGen) return;
        klingState.activeInstallRegion = region;
        klingState.activeInstallJobId = data?.job_id || null;
        if(data?.state === 'skipped' || data?.state === 'already_latest'){
            if(progressEl) progressEl.textContent = data?.message || '已是目标版本。';
            loadKlingInstallPlan({ silent: true });
            loadKlingStatus();
            return;
        }
        klingState.installRunning = true;
        klingSetBadge('klingInstallStateBadge', `安装中 (${region})`, 'warn');
        if(progressEl) progressEl.textContent = data?.message || '任务已启动，正在下载并校验官方包…';
        const cancelBtn = klingEl('klingInstallCancelBtn');
        if(cancelBtn) cancelBtn.hidden = false;
        klingScheduleInstallPoll(gen);
    }catch(error){
        if(gen !== klingState.installGen) return;
        if(progressEl) progressEl.textContent = error?.message || '启动安装失败';
    }finally{
        klingState.installSubmitting = false;
        klingSyncButtonStates();
    }
}

async function cancelKlingInstall(){
    const region = klingState.activeInstallRegion || klingState.selectedInstallRegion;
    const progressEl = klingEl('klingInstallProgress');
    if(region !== 'cn' && region !== 'global'){
        if(progressEl) progressEl.textContent = '请先选择要取消的区域。';
        return;
    }
    const payload = { region };
    if(klingState.activeInstallJobId) payload.job_id = klingState.activeInstallJobId;
    try{
        const { data } = await klingFetchJson(
            '/api/cli/kling/install/cancel',
            {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify(payload),
            },
            '取消安装失败',
        );
        klingStopInstallPoll();
        klingState.installRunning = false;
        if(progressEl) progressEl.textContent = data?.canceled ? '已取消进行中的安装任务。' : '当前无进行中的安装任务。';
        loadKlingInstallPlan({ silent: true });
    }catch(error){
        if(progressEl) progressEl.textContent = error?.message || '取消安装失败';
    }
}

function klingRenderProfiles(){
    const listEl = klingEl('klingProfileList');
    const warnEl = klingEl('klingProfileWarnings');
    if(warnEl){
        if(Array.isArray(klingState.warnings) && klingState.warnings.length){
            warnEl.textContent = klingState.warnings.join('；');
            warnEl.hidden = false;
        } else {
            warnEl.hidden = true;
        }
    }
    if(!listEl) return;
    const profiles = Array.isArray(klingState.profiles) ? klingState.profiles : [];
    listEl.innerHTML = profiles.map(item => {
        const active = item.profile_id === klingState.profileId;
        const isDefaultKind = item.profile_id === 'default' || item.kind === 'default';
        const regionBadge = item.region ? item.region : '只读复用';
        const statusText = item.last_status === 'logged_in' ? '已登录' : (item.last_status === 'logged_out' ? '未登录' : '未检测');
        return `
            <button class="kling-profile-card" type="button" aria-pressed="${active}" data-profile-id="${escapeAttr(item.profile_id)}" onclick="selectKlingProfile('${escapeAttr(item.profile_id)}')">
                <span class="kling-profile-card-head">
                    <span class="kling-profile-name">${escapeHtml(item.label || item.profile_id)}</span>
                    <span class="kling-profile-badges">
                        <span class="kling-badge" data-state="${isDefaultKind ? 'idle' : 'ok'}">${escapeHtml(regionBadge)}</span>
                        ${klingIsDefaultProfile(item) ? '<span class="kling-badge" data-state="ok">默认</span>' : ''}
                    </span>
                </span>
                <span class="kling-profile-meta">${escapeHtml(statusText)}${item.masked_account ? ` · ${escapeHtml(item.masked_account)}` : ''}</span>
            </button>
        `;
    }).join('');
    klingSyncButtonStates();
}

function selectKlingProfile(profileId){
    if(!profileId || profileId === klingState.profileId) return;
    klingState.profileId = profileId;
    klingWriteStoredProfileId(profileId);
    klingStopLoginPoll();
    klingState.activeOauthUrl = null;
    const oauthBox = klingEl('klingOauthLinkBox');
    if(oauthBox){ oauthBox.hidden = true; oauthBox.innerHTML = ''; }
    const modelsList = klingEl('klingModelsList');
    if(modelsList) modelsList.innerHTML = '';
    const accMeta = klingEl('klingAccountMeta');
    if(accMeta) accMeta.innerHTML = '';
    klingRenderProfiles();
    loadKlingStatus(profileId);
}

async function loadKlingProfiles(){
    const gen = ++klingState.profilesGen;
    if(klingState.profilesAbort){ klingState.profilesAbort.abort(); klingState.profilesAbort = null; }
    const timed = klingCreateTimedController(KLING_SHORT_TIMEOUT_MS);
    klingState.profilesAbort = timed;
    try{
        const { data } = await klingFetchJson('/api/cli/kling/profiles', undefined, '读取可灵档案失败', { signal: timed.signal });
        if(gen !== klingState.profilesGen) return;
        klingState.version = Number(data?.version || 0);
        klingState.defaultProfileId = data?.default_profile_id || 'default';
        klingState.profiles = Array.isArray(data?.profiles) ? data.profiles : [];
        klingState.warnings = Array.isArray(data?.warnings) ? data.warnings : [];
        if(typeof data?.managed_profiles_supported === 'boolean'){
            klingState.managedProfilesSupported = data.managed_profiles_supported;
        }
        const stored = klingReadStoredProfileId();
        if(klingState.profileId === 'default' && stored && klingState.profiles.some(p => p.profile_id === stored)){
            klingState.profileId = stored;
        } else if(!klingState.profiles.some(p => p.profile_id === klingState.profileId)){
            klingState.profileId = klingState.defaultProfileId || 'default';
        }
        klingWriteStoredProfileId(klingState.profileId);
        klingRenderProfiles();
    }catch(error){
        if(gen !== klingState.profilesGen || (error?.name === 'AbortError' && !timed.isTimedOut())) return;
        const st = klingEl('klingProfileStatus');
        if(st) st.textContent = error?.message || '读取档案失败';
    }finally{
        timed.cleanup();
        if(gen === klingState.profilesGen) klingState.profilesAbort = null;
    }
}

async function createKlingProfile(){
    const input = klingEl('klingNewProfileLabel');
    const st = klingEl('klingProfileStatus');
    const label = String(input?.value || '').trim();
    const region = klingState.newProfileRegion;
    if(!label){
        if(st) st.textContent = '请输入 1-48 字的档案名称。';
        return;
    }
    if(region !== 'cn' && region !== 'global'){
        if(st) st.textContent = '请先手动选择新档案区域（cn 或 global），创建后不可改区。';
        return;
    }
    klingSetButtonsDisabled(['klingCreateProfileBtn'], true);
    try{
        const { data } = await klingFetchJson(
            '/api/cli/kling/profiles',
            {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({
                    expected_version: klingState.version,
                    label,
                    region,
                }),
            },
            '创建可灵档案失败',
        );
        if(input) input.value = '';
        klingState.version = Number(data?.version || klingState.version);
        klingState.profiles = Array.isArray(data?.profiles) ? data.profiles : [];
        klingState.defaultProfileId = data?.default_profile_id || klingState.defaultProfileId;
        const created = klingState.profiles[klingState.profiles.length - 1];
        if(created?.profile_id){
            klingState.profileId = created.profile_id;
            klingWriteStoredProfileId(created.profile_id);
        }
        klingRenderProfiles();
        if(st) st.textContent = `已创建 ${region} 区域托管档案“${label}”。`;
        loadKlingStatus(klingState.profileId);
    }catch(error){
        if(st) st.textContent = error?.message || '创建档案失败';
    }finally{
        klingSetButtonsDisabled(['klingCreateProfileBtn'], false);
    }
}

async function renameActiveKlingProfile(){
    const current = klingSelectedProfile();
    const input = klingEl('klingRenameProfileLabel');
    const st = klingEl('klingProfileStatus');
    const label = String(input?.value || '').trim();
    if(current.profile_id === 'default' || !label) return;
    try{
        const { data } = await klingFetchJson(
            `/api/cli/kling/profiles/${encodeURIComponent(current.profile_id)}`,
            {
                method: 'PATCH',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ expected_version: klingState.version, label }),
            },
            '重命名档案失败',
        );
        klingState.version = Number(data?.version || klingState.version);
        klingState.profiles = Array.isArray(data?.profiles) ? data.profiles : [];
        klingRenderProfiles();
        if(st) st.textContent = `已重命名为“${label}”。`;
    }catch(error){
        if(st) st.textContent = error?.message || '重命名失败';
    }
}

async function setDefaultKlingProfile(){
    const current = klingSelectedProfile();
    const st = klingEl('klingProfileStatus');
    try{
        const { data } = await klingFetchJson(
            `/api/cli/kling/profiles/${encodeURIComponent(current.profile_id)}`,
            {
                method: 'PATCH',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ expected_version: klingState.version, set_default: true }),
            },
            '设置默认档案失败',
        );
        klingState.version = Number(data?.version || klingState.version);
        klingState.defaultProfileId = data?.default_profile_id || current.profile_id;
        klingState.profiles = Array.isArray(data?.profiles) ? data.profiles : [];
        klingRenderProfiles();
        if(st) st.textContent = `已将“${current.label || current.profile_id}”设为默认档案。`;
    }catch(error){
        if(st) st.textContent = error?.message || '设置默认档案失败';
    }
}

async function deleteActiveKlingProfile(){
    const current = klingSelectedProfile();
    const st = klingEl('klingProfileStatus');
    if(current.profile_id === 'default') return;
    if(typeof window.confirm === 'function' && !window.confirm(`确认删除托管档案“${current.label || current.profile_id}”及其本地凭据目录吗？`)){
        return;
    }
    try{
        const { data } = await klingFetchJson(
            `/api/cli/kling/profiles/${encodeURIComponent(current.profile_id)}`,
            {
                method: 'DELETE',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ expected_version: klingState.version, confirmed: true }),
            },
            '删除档案失败',
        );
        klingState.version = Number(data?.version || klingState.version);
        klingState.defaultProfileId = data?.default_profile_id || 'default';
        klingState.profiles = Array.isArray(data?.profiles) ? data.profiles : [];
        klingState.profileId = klingState.defaultProfileId;
        klingWriteStoredProfileId(klingState.profileId);
        klingRenderProfiles();
        if(st) st.textContent = '已删除托管档案。';
        loadKlingStatus(klingState.profileId);
    }catch(error){
        if(st) st.textContent = error?.message || '删除档案失败';
    }
}

function klingRenderOauthBox(url, remoteHint){
    const box = klingEl('klingOauthLinkBox');
    if(!box) return;
    if(!url){
        box.hidden = true;
        box.innerHTML = '';
        return;
    }
    box.hidden = false;
    box.innerHTML = `
        <div>请打开以下官方 OAuth 链接完成授权（一次性内存交付，不落盘）：</div>
        <div><a href="${escapeAttr(url)}" target="_blank" rel="noopener noreferrer">${escapeHtml(url)}</a></div>
        <div class="hint">${escapeHtml(remoteHint || '远程部署时，OAuth 回调位于服务端 127.0.0.1:8787。')}</div>
    `;
}

async function startKlingLogin(){
    const current = klingSelectedProfile();
    const statusEl = klingEl('klingLoginStatus');
    if(current.profile_id === 'default'){
        if(statusEl) statusEl.textContent = 'default 档案为只读模式，请先切换至托管档案再登录。';
        return;
    }
    const gen = ++klingState.loginGen;
    klingStopLoginPoll();
    klingState.loginStartSubmitting = true;
    klingState.activeOauthUrl = null;
    klingRenderOauthBox(null);
    klingSyncButtonStates();
    if(statusEl) statusEl.textContent = '正在启动浏览器 OAuth 登录…';
    try{
        if(klingState.envPromise && klingState.envProfileId === current.profile_id){
            if(statusEl) statusEl.textContent = '正在等待当前档案状态探测完成，随后发起 OAuth 登录…';
            await klingState.envPromise.catch(() => {});
            if(gen !== klingState.loginGen) return;
        }
        const { data } = await klingFetchJson(
            '/api/cli/kling/login/start',
            {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ profile_id: current.profile_id }),
            },
            '启动可灵 OAuth 登录失败',
        );
        if(gen !== klingState.loginGen) return;
        klingState.activeLoginJobId = data?.job_id || null;
        klingState.activeLoginProfileId = current.profile_id;
        klingSetBadge('klingLoginStateBadge', '等待授权', 'awaiting_auth');
        const cancelBtn = klingEl('klingLoginCancelBtn');
        if(cancelBtn) cancelBtn.hidden = false;
        if(statusEl) statusEl.textContent = '登录进程已启动，正在等待官方 OAuth 链接与浏览器授权…';
        klingPollLoginStatus(gen, current.profile_id);
    }catch(error){
        if(gen !== klingState.loginGen) return;
        klingSetBadge('klingLoginStateBadge', '启动失败', 'failed');
        if(statusEl) statusEl.textContent = error?.message || '启动登录失败';
    }finally{
        klingState.loginStartSubmitting = false;
        klingSyncButtonStates();
    }
}

function klingPollLoginStatus(gen, profileId){
    klingStopLoginPoll();
    klingState.loginTimer = setTimeout(async () => {
        if(gen !== klingState.loginGen || profileId !== klingState.profileId) return;
        const timed = klingCreateTimedController(KLING_SHORT_TIMEOUT_MS);
        klingState.loginAbort = timed;
        const statusEl = klingEl('klingLoginStatus');
        try{
            const { data } = await klingFetchJson(
                `/api/cli/kling/login/status?profile_id=${encodeURIComponent(profileId)}`,
                undefined,
                '查询可灵登录状态失败',
                { signal: timed.signal },
            );
            if(gen !== klingState.loginGen || profileId !== klingState.profileId) return;
            if(data?.oauth_url){
                klingState.activeOauthUrl = data.oauth_url;
                klingRenderOauthBox(data.oauth_url, data.remote_hint);
            }
            const st = String(data?.state || 'idle');
            const terminal = new Set(['logged_in', 'logged_out', 'failed', 'canceled', 'timeout', 'unknown', 'interrupted']);
            if(terminal.has(st) || !data?.running){
                klingState.activeLoginJobId = null;
                klingState.activeLoginProfileId = null;
                klingState.activeOauthUrl = null;
                klingRenderOauthBox(null);
                const cancelBtn = klingEl('klingLoginCancelBtn');
                if(cancelBtn) cancelBtn.hidden = true;
                if(st === 'logged_in'){
                    klingSetBadge('klingLoginStateBadge', '已登录', 'logged_in');
                    if(statusEl) statusEl.textContent = `OAuth 登录成功${data?.masked_account ? `（${data.masked_account}）` : ''}。`;
                    loadKlingProfiles();
                    loadKlingStatus(profileId);
                } else if(st === 'canceled'){
                    klingSetBadge('klingLoginStateBadge', '已取消', 'idle');
                    if(statusEl) statusEl.textContent = '已取消登录。';
                } else if(st === 'timeout'){
                    klingSetBadge('klingLoginStateBadge', '已超时', 'failed');
                    if(statusEl) statusEl.textContent = '登录超时未完成，请重试。';
                } else {
                    klingSetBadge('klingLoginStateBadge', st === 'unknown' ? '状态未知' : '登录失败', 'failed');
                    if(statusEl) statusEl.textContent = `登录未完成（${data?.login_reason || st}）。`;
                }
                return;
            }
            klingSetBadge('klingLoginStateBadge', st === 'awaiting_auth' ? '等待浏览器授权' : '启动中', 'awaiting_auth');
            if(statusEl){
                statusEl.textContent = klingState.activeOauthUrl
                    ? '请在浏览器打开上方 OAuth 链接并完成授权…'
                    : '等待服务端返回 OAuth 授权链接…';
            }
            klingPollLoginStatus(gen, profileId);
        }catch(error){
            if(gen !== klingState.loginGen || (error?.name === 'AbortError' && !timed.isTimedOut())) return;
            klingSetBadge('klingLoginStateBadge', '轮询异常', 'failed');
            if(statusEl) statusEl.textContent = error?.message || '查询登录状态失败';
        }finally{
            timed.cleanup();
            if(klingState.loginAbort === timed) klingState.loginAbort = null;
        }
    }, KLING_POLL_INTERVAL_MS);
}

async function cancelKlingLogin(){
    const profileId = klingState.activeLoginProfileId || klingState.profileId;
    const jobId = klingState.activeLoginJobId;
    const statusEl = klingEl('klingLoginStatus');
    const payload = { profile_id: profileId };
    if(jobId) payload.job_id = jobId;
    try{
        await klingFetchJson(
            '/api/cli/kling/login/cancel',
            {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify(payload),
            },
            '取消登录失败',
        );
        ++klingState.loginGen;
        klingStopLoginPoll();
        klingState.activeLoginJobId = null;
        klingState.activeLoginProfileId = null;
        klingState.activeOauthUrl = null;
        klingRenderOauthBox(null);
        const cancelBtn = klingEl('klingLoginCancelBtn');
        if(cancelBtn) cancelBtn.hidden = true;
        klingSetBadge('klingLoginStateBadge', '已取消', 'idle');
        if(statusEl) statusEl.textContent = '已取消当前 OAuth 登录任务。';
    }catch(error){
        if(statusEl) statusEl.textContent = error?.message || '取消登录失败';
    }
}

async function logoutKlingProfile(){
    const current = klingSelectedProfile();
    const statusEl = klingEl('klingLoginStatus');
    if(current.profile_id === 'default') return;
    if(typeof window.confirm === 'function' && !window.confirm(`确认退出托管档案“${current.label || current.profile_id}”的可灵登录态吗？`)){
        return;
    }
    klingState.logoutSubmitting = true;
    klingSyncButtonStates();
    if(statusEl) statusEl.textContent = '正在退出登录并复检凭据…';
    let preserveLoginState = false;
    try{
        const { data } = await klingFetchJson(
            '/api/cli/kling/logout',
            {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ profile_id: current.profile_id, confirmed: true }),
            },
            '退出可灵登录失败',
        );
        if(data?.verified && data?.logged_in === false){
            klingSetBadge('klingLoginStateBadge', '已退出', 'idle');
            if(statusEl) statusEl.textContent = '已退出登录并通过复检。';
            loadKlingProfiles();
            loadKlingStatus(current.profile_id);
        } else {
            preserveLoginState = true;
            if(statusEl) statusEl.textContent = '退出复检结果未确认，保留当前登录态显示，请重新检测。';
        }
    }catch(error){
        // 503 或网络失败时绝不把 UI 伪装成“已退出/未登录”
        preserveLoginState = true;
        if(statusEl) statusEl.textContent = `${error?.message || '退出登录失败'}（保留当前登录态，请稍后复检）`;
    }finally{
        klingState.logoutSubmitting = false;
        if(preserveLoginState){
            klingState.lastLogoutPreserved = true;
        }
        klingSyncButtonStates();
    }
}

async function loadKlingAccount(){
    const gen = ++klingState.accountGen;
    if(klingState.accountAbort){ klingState.accountAbort.abort(); klingState.accountAbort = null; }
    const capturedProfileId = klingState.profileId || 'default';
    const timed = klingCreateTimedController(KLING_SHORT_TIMEOUT_MS);
    klingState.accountAbort = timed;
    const statusEl = klingEl('klingAccountStatus');
    const metaEl = klingEl('klingAccountMeta');
    klingSetButtonsDisabled(['klingFetchAccountBtn'], true);
    if(statusEl) statusEl.textContent = '正在查询会员与灵感值…';
    if(metaEl) metaEl.innerHTML = '';
    return klingWithSlowHints(klingEl('klingSlowHint'), async () => {
        try{
            const { data } = await klingFetchJson(
                `/api/cli/kling/account?profile_id=${encodeURIComponent(capturedProfileId)}`,
                undefined,
                '查询可灵账户余额失败',
                { signal: timed.signal },
            );
            if(gen !== klingState.accountGen || capturedProfileId !== (klingState.profileId || 'default')) return;
            const acc = data?.account || {};
            const labels = [
                ['membership_type', '会员类型'],
                ['plan_name', '套餐名称'],
                ['credits_balance', '积分余额'],
                ['inspiration_balance', '灵感值余额'],
                ['currency', '币种'],
                ['expires_at', '到期时间'],
            ];
            const rows = labels.filter(([k]) => acc[k] !== undefined && acc[k] !== null && acc[k] !== '');
            if(statusEl) statusEl.textContent = rows.length ? '已获取实时账户信息。' : '账户返回无可用字段。';
            if(metaEl){
                metaEl.innerHTML = rows.map(([, label], idx) => {
                    const key = rows[idx][0];
                    return `<div class="kling-meta-item"><div class="kling-meta-label">${escapeHtml(label)}</div><div class="kling-meta-value">${escapeHtml(String(acc[key]))}</div></div>`;
                }).join('');
            }
        }catch(error){
            if(gen !== klingState.accountGen || capturedProfileId !== (klingState.profileId || 'default') || (error?.name === 'AbortError' && !timed.isTimedOut())) return;
            if(metaEl) metaEl.innerHTML = '';
            if(statusEl) statusEl.textContent = error?.message || '查询账户余额失败';
        }finally{
            timed.cleanup();
            if(gen === klingState.accountGen){
                klingState.accountAbort = null;
                klingSetButtonsDisabled(['klingFetchAccountBtn'], false);
            }
        }
    });
}

async function loadKlingModels(){
    const gen = ++klingState.modelsGen;
    if(klingState.modelsAbort){ klingState.modelsAbort.abort(); klingState.modelsAbort = null; }
    const capturedProfileId = klingState.profileId || 'default';
    const timed = klingCreateTimedController(KLING_SHORT_TIMEOUT_MS);
    klingState.modelsAbort = timed;
    const statusEl = klingEl('klingModelsStatus');
    const listEl = klingEl('klingModelsList');
    klingSetButtonsDisabled(['klingFetchModelsBtn'], true);
    if(statusEl) statusEl.textContent = '正在拉取模型目录…';
    if(listEl) listEl.innerHTML = '';
    return klingWithSlowHints(klingEl('klingSlowHint'), async () => {
        try{
            const { data } = await klingFetchJson(
                `/api/cli/kling/models?profile_id=${encodeURIComponent(capturedProfileId)}`,
                undefined,
                '拉取可灵模型目录失败',
                { signal: timed.signal },
            );
            if(gen !== klingState.modelsGen || capturedProfileId !== (klingState.profileId || 'default')) return;
            const commands = data?.commands && typeof data.commands === 'object' ? data.commands : {};
            const entries = Object.entries(commands);
            if(statusEl) statusEl.textContent = entries.length ? `已获取 ${entries.length} 个生成命令的模型规格。` : '当前目录无可用模型。';
            if(listEl){
                listEl.innerHTML = entries.map(([cmd, spec]) => {
                    const models = Array.isArray(spec?.models) ? spec.models : [];
                    const params = (spec?.params && typeof spec.params === 'object') ? spec.params : {};
                    const modes = Array.isArray(spec?.modes) ? spec.modes : (Array.isArray(params.modes) ? params.modes : []);
                    const aspects = Array.isArray(spec?.aspect_ratios) ? spec.aspect_ratios : (Array.isArray(params.aspect_ratios) ? params.aspect_ratios : []);
                    const durations = Array.isArray(spec?.durations) ? spec.durations : (Array.isArray(params.durations) ? params.durations : []);
                    const summaryParts = [];
                    if(modes.length) summaryParts.push(`模式: ${modes.join(', ')}`);
                    if(aspects.length) summaryParts.push(`比例: ${aspects.join(', ')}`);
                    if(durations.length) summaryParts.push(`时长: ${durations.join(', ')}`);
                    for(const [pk, pv] of Object.entries(params)){
                        if(pk === 'modes' || pk === 'aspect_ratios' || pk === 'durations') continue;
                        if(pv === null || pv === undefined) continue;
                        const text = Array.isArray(pv) ? pv.join(', ') : (typeof pv === 'object' ? JSON.stringify(pv) : String(pv));
                        if(text) summaryParts.push(`${pk}: ${text}`);
                    }
                    const modelLabels = models.map(m => typeof m === 'string' ? m : String(m?.model || m?.id || m?.name || '')).filter(Boolean);
                    return `
                        <div class="kling-model-item">
                            <div class="kling-model-name">${escapeHtml(cmd)}</div>
                            <div class="kling-model-key">${escapeHtml(modelLabels.length ? modelLabels.join(', ') : '未列出模型')}</div>
                            ${summaryParts.length ? `<div class="kling-meta-label">${escapeHtml(summaryParts.join(' · '))}</div>` : ''}
                        </div>
                    `;
                }).join('');
            }
        }catch(error){
            if(gen !== klingState.modelsGen || capturedProfileId !== (klingState.profileId || 'default') || (error?.name === 'AbortError' && !timed.isTimedOut())) return;
            if(listEl) listEl.innerHTML = '';
            if(statusEl) statusEl.textContent = error?.message || '拉取模型目录失败';
        }finally{
            timed.cleanup();
            if(gen === klingState.modelsGen){
                klingState.modelsAbort = null;
                klingSetButtonsDisabled(['klingFetchModelsBtn'], false);
            }
        }
    });
}

function stopKlingLoginOnPageLeave(){
    klingStopInstallPoll();
    klingStopLoginPoll();
    if(klingState.activeLoginProfileId && klingState.activeLoginJobId){
        const payload = JSON.stringify({
            profile_id: klingState.activeLoginProfileId,
            job_id: klingState.activeLoginJobId,
        });
        try{
            (typeof window !== 'undefined' && window.GW?.apiFetch ? window.GW.apiFetch : fetch)('/api/cli/kling/login/cancel', {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: payload,
                keepalive: true,
            }).catch(() => {});
        }catch(_e){}
    }
}
window.addEventListener('pagehide', stopKlingLoginOnPageLeave);
