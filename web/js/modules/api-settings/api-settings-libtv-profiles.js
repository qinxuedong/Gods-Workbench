// API 设置域：LibTV CLI 多账户档案、登录认证、模型目录与离页清理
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
