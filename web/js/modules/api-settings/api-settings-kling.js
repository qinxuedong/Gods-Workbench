// API 设置域：可灵 CLI 状态机、区域切换、环境渲染与安装计划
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
