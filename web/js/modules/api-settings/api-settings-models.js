// API 设置域：协议识别、CLI 档案同步与模型探测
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
