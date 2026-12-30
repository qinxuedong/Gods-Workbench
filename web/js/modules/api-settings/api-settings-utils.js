// API 设置域：国际化、脏状态校验、标识推导与转义工具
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

function escapeHtml(str){
    return String(str || '').replace(/[&<>"']/g, s => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[s]));
}
function escapeAttr(str){ return escapeHtml(str).replace(/`/g, '&#96;'); }
