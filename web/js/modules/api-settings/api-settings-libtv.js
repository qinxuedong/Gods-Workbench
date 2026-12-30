// API 设置域：LibTV CLI 状态机、环境渲染、安装编排与轮询调度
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
