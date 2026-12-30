// API 设置域：可灵 CLI 安装轮询与多账户档案管理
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
