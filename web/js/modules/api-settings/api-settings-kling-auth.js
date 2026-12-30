// API 设置域：可灵 CLI OAuth 登录轮询、账户查询、模型目录与离页清理
function klingRenderOauthBox(url, remoteHint){
    const box = klingEl('klingOauthLinkBox');
    if(!box) return;
    if(!url){
        box.hidden = true;
        box.innerHTML = '';
        return;
    }
    box.hidden = false;
    box.innerHTML = `
        <div>请打开以下官方 OAuth 链接完成授权（一次性内存交付，不落盘）：</div>
        <div><a href="${escapeAttr(url)}" target="_blank" rel="noopener noreferrer">${escapeHtml(url)}</a></div>
        <div class="hint">${escapeHtml(remoteHint || '远程部署时，OAuth 回调位于服务端 127.0.0.1:8787。')}</div>
    `;
}

async function startKlingLogin(){
    const current = klingSelectedProfile();
    const statusEl = klingEl('klingLoginStatus');
    if(current.profile_id === 'default'){
        if(statusEl) statusEl.textContent = 'default 档案为只读模式，请先切换至托管档案再登录。';
        return;
    }
    const gen = ++klingState.loginGen;
    klingStopLoginPoll();
    klingState.loginStartSubmitting = true;
    klingState.activeOauthUrl = null;
    klingRenderOauthBox(null);
    klingSyncButtonStates();
    if(statusEl) statusEl.textContent = '正在启动浏览器 OAuth 登录…';
    try{
        if(klingState.envPromise && klingState.envProfileId === current.profile_id){
            if(statusEl) statusEl.textContent = '正在等待当前档案状态探测完成，随后发起 OAuth 登录…';
            await klingState.envPromise.catch(() => {});
            if(gen !== klingState.loginGen) return;
        }
        const { data } = await klingFetchJson(
            '/api/cli/kling/login/start',
            {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ profile_id: current.profile_id }),
            },
            '启动可灵 OAuth 登录失败',
        );
        if(gen !== klingState.loginGen) return;
        klingState.activeLoginJobId = data?.job_id || null;
        klingState.activeLoginProfileId = current.profile_id;
        klingSetBadge('klingLoginStateBadge', '等待授权', 'awaiting_auth');
        const cancelBtn = klingEl('klingLoginCancelBtn');
        if(cancelBtn) cancelBtn.hidden = false;
        if(statusEl) statusEl.textContent = '登录进程已启动，正在等待官方 OAuth 链接与浏览器授权…';
        klingPollLoginStatus(gen, current.profile_id);
    }catch(error){
        if(gen !== klingState.loginGen) return;
        klingSetBadge('klingLoginStateBadge', '启动失败', 'failed');
        if(statusEl) statusEl.textContent = error?.message || '启动登录失败';
    }finally{
        klingState.loginStartSubmitting = false;
        klingSyncButtonStates();
    }
}

function klingPollLoginStatus(gen, profileId){
    klingStopLoginPoll();
    klingState.loginTimer = setTimeout(async () => {
        if(gen !== klingState.loginGen || profileId !== klingState.profileId) return;
        const timed = klingCreateTimedController(KLING_SHORT_TIMEOUT_MS);
        klingState.loginAbort = timed;
        const statusEl = klingEl('klingLoginStatus');
        try{
            const { data } = await klingFetchJson(
                `/api/cli/kling/login/status?profile_id=${encodeURIComponent(profileId)}`,
                undefined,
                '查询可灵登录状态失败',
                { signal: timed.signal },
            );
            if(gen !== klingState.loginGen || profileId !== klingState.profileId) return;
            if(data?.oauth_url){
                klingState.activeOauthUrl = data.oauth_url;
                klingRenderOauthBox(data.oauth_url, data.remote_hint);
            }
            const st = String(data?.state || 'idle');
            const terminal = new Set(['logged_in', 'logged_out', 'failed', 'canceled', 'timeout', 'unknown', 'interrupted']);
            if(terminal.has(st) || !data?.running){
                klingState.activeLoginJobId = null;
                klingState.activeLoginProfileId = null;
                klingState.activeOauthUrl = null;
                klingRenderOauthBox(null);
                const cancelBtn = klingEl('klingLoginCancelBtn');
                if(cancelBtn) cancelBtn.hidden = true;
                if(st === 'logged_in'){
                    klingSetBadge('klingLoginStateBadge', '已登录', 'logged_in');
                    if(statusEl) statusEl.textContent = `OAuth 登录成功${data?.masked_account ? `（${data.masked_account}）` : ''}。`;
                    loadKlingProfiles();
                    loadKlingStatus(profileId);
                } else if(st === 'canceled'){
                    klingSetBadge('klingLoginStateBadge', '已取消', 'idle');
                    if(statusEl) statusEl.textContent = '已取消登录。';
                } else if(st === 'timeout'){
                    klingSetBadge('klingLoginStateBadge', '已超时', 'failed');
                    if(statusEl) statusEl.textContent = '登录超时未完成，请重试。';
                } else {
                    klingSetBadge('klingLoginStateBadge', st === 'unknown' ? '状态未知' : '登录失败', 'failed');
                    if(statusEl) statusEl.textContent = `登录未完成（${data?.login_reason || st}）。`;
                }
                return;
            }
            klingSetBadge('klingLoginStateBadge', st === 'awaiting_auth' ? '等待浏览器授权' : '启动中', 'awaiting_auth');
            if(statusEl){
                statusEl.textContent = klingState.activeOauthUrl
                    ? '请在浏览器打开上方 OAuth 链接并完成授权…'
                    : '等待服务端返回 OAuth 授权链接…';
            }
            klingPollLoginStatus(gen, profileId);
        }catch(error){
            if(gen !== klingState.loginGen || (error?.name === 'AbortError' && !timed.isTimedOut())) return;
            klingSetBadge('klingLoginStateBadge', '轮询异常', 'failed');
            if(statusEl) statusEl.textContent = error?.message || '查询登录状态失败';
        }finally{
            timed.cleanup();
            if(klingState.loginAbort === timed) klingState.loginAbort = null;
        }
    }, KLING_POLL_INTERVAL_MS);
}

async function cancelKlingLogin(){
    const profileId = klingState.activeLoginProfileId || klingState.profileId;
    const jobId = klingState.activeLoginJobId;
    const statusEl = klingEl('klingLoginStatus');
    const payload = { profile_id: profileId };
    if(jobId) payload.job_id = jobId;
    try{
        await klingFetchJson(
            '/api/cli/kling/login/cancel',
            {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify(payload),
            },
            '取消登录失败',
        );
        ++klingState.loginGen;
        klingStopLoginPoll();
        klingState.activeLoginJobId = null;
        klingState.activeLoginProfileId = null;
        klingState.activeOauthUrl = null;
        klingRenderOauthBox(null);
        const cancelBtn = klingEl('klingLoginCancelBtn');
        if(cancelBtn) cancelBtn.hidden = true;
        klingSetBadge('klingLoginStateBadge', '已取消', 'idle');
        if(statusEl) statusEl.textContent = '已取消当前 OAuth 登录任务。';
    }catch(error){
        if(statusEl) statusEl.textContent = error?.message || '取消登录失败';
    }
}

async function logoutKlingProfile(){
    const current = klingSelectedProfile();
    const statusEl = klingEl('klingLoginStatus');
    if(current.profile_id === 'default') return;
    if(typeof window.confirm === 'function' && !window.confirm(`确认退出托管档案“${current.label || current.profile_id}”的可灵登录态吗？`)){
        return;
    }
    klingState.logoutSubmitting = true;
    klingSyncButtonStates();
    if(statusEl) statusEl.textContent = '正在退出登录并复检凭据…';
    let preserveLoginState = false;
    try{
        const { data } = await klingFetchJson(
            '/api/cli/kling/logout',
            {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ profile_id: current.profile_id, confirmed: true }),
            },
            '退出可灵登录失败',
        );
        if(data?.verified && data?.logged_in === false){
            klingSetBadge('klingLoginStateBadge', '已退出', 'idle');
            if(statusEl) statusEl.textContent = '已退出登录并通过复检。';
            loadKlingProfiles();
            loadKlingStatus(current.profile_id);
        } else {
            preserveLoginState = true;
            if(statusEl) statusEl.textContent = '退出复检结果未确认，保留当前登录态显示，请重新检测。';
        }
    }catch(error){
        // 503 或网络失败时绝不把 UI 伪装成“已退出/未登录”
        preserveLoginState = true;
        if(statusEl) statusEl.textContent = `${error?.message || '退出登录失败'}（保留当前登录态，请稍后复检）`;
    }finally{
        klingState.logoutSubmitting = false;
        if(preserveLoginState){
            klingState.lastLogoutPreserved = true;
        }
        klingSyncButtonStates();
    }
}

async function loadKlingAccount(){
    const gen = ++klingState.accountGen;
    if(klingState.accountAbort){ klingState.accountAbort.abort(); klingState.accountAbort = null; }
    const capturedProfileId = klingState.profileId || 'default';
    const timed = klingCreateTimedController(KLING_SHORT_TIMEOUT_MS);
    klingState.accountAbort = timed;
    const statusEl = klingEl('klingAccountStatus');
    const metaEl = klingEl('klingAccountMeta');
    klingSetButtonsDisabled(['klingFetchAccountBtn'], true);
    if(statusEl) statusEl.textContent = '正在查询会员与灵感值…';
    if(metaEl) metaEl.innerHTML = '';
    return klingWithSlowHints(klingEl('klingSlowHint'), async () => {
        try{
            const { data } = await klingFetchJson(
                `/api/cli/kling/account?profile_id=${encodeURIComponent(capturedProfileId)}`,
                undefined,
                '查询可灵账户余额失败',
                { signal: timed.signal },
            );
            if(gen !== klingState.accountGen || capturedProfileId !== (klingState.profileId || 'default')) return;
            const acc = data?.account || {};
            const labels = [
                ['membership_type', '会员类型'],
                ['plan_name', '套餐名称'],
                ['credits_balance', '积分余额'],
                ['inspiration_balance', '灵感值余额'],
                ['currency', '币种'],
                ['expires_at', '到期时间'],
            ];
            const rows = labels.filter(([k]) => acc[k] !== undefined && acc[k] !== null && acc[k] !== '');
            if(statusEl) statusEl.textContent = rows.length ? '已获取实时账户信息。' : '账户返回无可用字段。';
            if(metaEl){
                metaEl.innerHTML = rows.map(([, label], idx) => {
                    const key = rows[idx][0];
                    return `<div class="kling-meta-item"><div class="kling-meta-label">${escapeHtml(label)}</div><div class="kling-meta-value">${escapeHtml(String(acc[key]))}</div></div>`;
                }).join('');
            }
        }catch(error){
            if(gen !== klingState.accountGen || capturedProfileId !== (klingState.profileId || 'default') || (error?.name === 'AbortError' && !timed.isTimedOut())) return;
            if(metaEl) metaEl.innerHTML = '';
            if(statusEl) statusEl.textContent = error?.message || '查询账户余额失败';
        }finally{
            timed.cleanup();
            if(gen === klingState.accountGen){
                klingState.accountAbort = null;
                klingSetButtonsDisabled(['klingFetchAccountBtn'], false);
            }
        }
    });
}

async function loadKlingModels(){
    const gen = ++klingState.modelsGen;
    if(klingState.modelsAbort){ klingState.modelsAbort.abort(); klingState.modelsAbort = null; }
    const capturedProfileId = klingState.profileId || 'default';
    const timed = klingCreateTimedController(KLING_SHORT_TIMEOUT_MS);
    klingState.modelsAbort = timed;
    const statusEl = klingEl('klingModelsStatus');
    const listEl = klingEl('klingModelsList');
    klingSetButtonsDisabled(['klingFetchModelsBtn'], true);
    if(statusEl) statusEl.textContent = '正在拉取模型目录…';
    if(listEl) listEl.innerHTML = '';
    return klingWithSlowHints(klingEl('klingSlowHint'), async () => {
        try{
            const { data } = await klingFetchJson(
                `/api/cli/kling/models?profile_id=${encodeURIComponent(capturedProfileId)}`,
                undefined,
                '拉取可灵模型目录失败',
                { signal: timed.signal },
            );
            if(gen !== klingState.modelsGen || capturedProfileId !== (klingState.profileId || 'default')) return;
            const commands = data?.commands && typeof data.commands === 'object' ? data.commands : {};
            const entries = Object.entries(commands);
            if(statusEl) statusEl.textContent = entries.length ? `已获取 ${entries.length} 个生成命令的模型规格。` : '当前目录无可用模型。';
            if(listEl){
                listEl.innerHTML = entries.map(([cmd, spec]) => {
                    const models = Array.isArray(spec?.models) ? spec.models : [];
                    const params = (spec?.params && typeof spec.params === 'object') ? spec.params : {};
                    const modes = Array.isArray(spec?.modes) ? spec.modes : (Array.isArray(params.modes) ? params.modes : []);
                    const aspects = Array.isArray(spec?.aspect_ratios) ? spec.aspect_ratios : (Array.isArray(params.aspect_ratios) ? params.aspect_ratios : []);
                    const durations = Array.isArray(spec?.durations) ? spec.durations : (Array.isArray(params.durations) ? params.durations : []);
                    const summaryParts = [];
                    if(modes.length) summaryParts.push(`模式: ${modes.join(', ')}`);
                    if(aspects.length) summaryParts.push(`比例: ${aspects.join(', ')}`);
                    if(durations.length) summaryParts.push(`时长: ${durations.join(', ')}`);
                    for(const [pk, pv] of Object.entries(params)){
                        if(pk === 'modes' || pk === 'aspect_ratios' || pk === 'durations') continue;
                        if(pv === null || pv === undefined) continue;
                        const text = Array.isArray(pv) ? pv.join(', ') : (typeof pv === 'object' ? JSON.stringify(pv) : String(pv));
                        if(text) summaryParts.push(`${pk}: ${text}`);
                    }
                    const modelLabels = models.map(m => typeof m === 'string' ? m : String(m?.model || m?.id || m?.name || '')).filter(Boolean);
                    return `
                        <div class="kling-model-item">
                            <div class="kling-model-name">${escapeHtml(cmd)}</div>
                            <div class="kling-model-key">${escapeHtml(modelLabels.length ? modelLabels.join(', ') : '未列出模型')}</div>
                            ${summaryParts.length ? `<div class="kling-meta-label">${escapeHtml(summaryParts.join(' · '))}</div>` : ''}
                        </div>
                    `;
                }).join('');
            }
        }catch(error){
            if(gen !== klingState.modelsGen || capturedProfileId !== (klingState.profileId || 'default') || (error?.name === 'AbortError' && !timed.isTimedOut())) return;
            if(listEl) listEl.innerHTML = '';
            if(statusEl) statusEl.textContent = error?.message || '拉取模型目录失败';
        }finally{
            timed.cleanup();
            if(gen === klingState.modelsGen){
                klingState.modelsAbort = null;
                klingSetButtonsDisabled(['klingFetchModelsBtn'], false);
            }
        }
    });
}

function stopKlingLoginOnPageLeave(){
    klingStopInstallPoll();
    klingStopLoginPoll();
    if(klingState.activeLoginProfileId && klingState.activeLoginJobId){
        const payload = JSON.stringify({
            profile_id: klingState.activeLoginProfileId,
            job_id: klingState.activeLoginJobId,
        });
        try{
            (typeof window !== 'undefined' && window.GW?.apiFetch ? window.GW.apiFetch : fetch)('/api/cli/kling/login/cancel', {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: payload,
                keepalive: true,
            }).catch(() => {});
        }catch(_e){}
    }
}
window.addEventListener('pagehide', stopKlingLoginOnPageLeave);
