// API 设置域：服务商增删、预设模板、魔搭 LoRA 与持久化保存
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
