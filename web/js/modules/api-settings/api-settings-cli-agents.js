// API 设置域：Codex CLI 与 Gemini CLI 状态、登录与帮助面板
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
