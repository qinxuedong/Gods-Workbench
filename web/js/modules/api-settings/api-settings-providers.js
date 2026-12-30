// API 设置域：服务商侧栏渲染、拖拽排序与编辑器视图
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
