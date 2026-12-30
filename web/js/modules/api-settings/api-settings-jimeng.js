// API 设置域：即梦 CLI 与 Google CLI 状态、登录轮询与帮助面板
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
