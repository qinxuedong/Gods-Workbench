/**
 * Copyright 2026 qinxuedong (Gods-Workbench Authors)
 * SPDX-License-Identifier: FSL-1.1-Apache-2.0
 *
 * Licensed under the Functional Source License, Version 1.1, Apache 2.0
 * Future License (the "License"); you may not use this file except in
 * compliance with the License. You may obtain a copy of the License at
 *     https://fsl.software/
 *
 * Unless required by applicable law or agreed to in writing, software
 * distributed under the License is distributed on an "AS IS" BASIS,
 * WITHOUT WARRANTIES OR CONDITIONS OF ANY KIND, either express or implied.
 * See the License for the specific language governing permissions and
 * limitations under the License.
 */

import assetManagerApi from './api.js';
import {gwCall} from './domain-gate.js';
import {loadAssetAllowedRootPaths} from './registry-directory-settings.js';
import {refreshRegistryFacetData, waitForShotVectorJob} from './registry-filters-facet.js';
import {registryOwningStructures, registryPendingFreshCount} from './registry-filters-folder.js';
import {loadAll} from './registry-filters-list.js';
import {extractApiErrorCode, isVlmUnconfiguredError} from './registry-filters-query.js';
import {assetOrganizeFolderLabel, refreshIcons, renderAssetOrganizeMenu} from './registry-filters-rack.js';
import {setWorkspaceTaskContext, showAssetNotice} from './registry-filters-source.js';
import {assetOrganizeAbsPath, assetOrganizeTargetFromKey} from './registry-filters-structure.js';
import {apiJsonResponse, assetOrganizeDefaultRootId, reconcileRegistryIndexChanges, setStatus, showVlmConfigGuide} from './registry-filters-tree.js';
import {applyPendingRegistryAssets, createRegistryGroupStructure, createRegistryVersionStructure, relateSelectedRegistryAssets, releaseRegistryRelations} from './registry-filters-virtual.js';
import {assetOrganizeRequest, getShotVectorStatus, getVlmDescriptionSettings, submitContentLabelJob, submitShotVectorJob} from './registry-grid-board.js';
import {assetOrganizeErrorText, closeAssetOrganizeMenu} from './registry-grid-group.js';
import {releaseRegistryStructureMembers} from './registry-grid-tree.js';
import {syncRegistryContentLabelBusyUi} from './registry-grid.js';
import {formatContentLabelResultSummary} from './registry-helpers.js';
import {invalidateRegistryAssetCache} from './registry-session.js';
import {assetTreeSelectedKey, registryAssets, setAssetTreeSelectedKey} from './registry-state-group.js';
import {registryBootstrapCompleted, registryContentLabelBusy, registrySyncBusy, setAssetOrganizeMenu, setRegistryContentLabelBusy, setRegistrySyncBusy} from './registry-state-structure.js';
import {registryContentLabelJobSeq, registryLoading, setRegistryContentLabelJobSeq} from './registry-state.js';
import {assetOrganizePhysicalRootId, assetOrganizeValidateFolderName, expandAssetTreeAncestors} from './registry-tree.js';

async function runRegistryStructureAction(type='', assetIds=[]){
    const ids = [...new Set((assetIds||[]).map(value => String(value||'').trim()).filter(Boolean))];
    if(type === 'version') return createRegistryVersionStructure(ids);
    if(type === 'group') return createRegistryGroupStructure(ids);
    if(type === 'relation') return relateSelectedRegistryAssets(ids);

    if(type === 'release-version' || type === 'release-group'){
        const owning = registryOwningStructures(ids);
        const structure = type === 'release-version' ? owning.version : owning.group;
        if(!structure) throw new Error('选中素材不属于同一个结构，无法解除');
        return releaseRegistryStructureMembers(structure, ids);
    }
    if(type === 'release-relation') return releaseRegistryRelations(ids);
    return undefined;
}
async function syncRegistryOnReveal(){
    // 壳层切回资产页签（asset-sync）=轻量增量同步：对账差异 + 新素材自动前插，
    // 不重拉全量数据、不清空选择/分页/筛选；全量刷新仍归 asset-refresh / [data-refresh-assets]。
    if(registrySyncBusy) return;
    if(registryLoading) return; // 引导进行中，勿叠加请求
    if(!registryAssets.length && !registryBootstrapCompleted){
        await loadAll(); // 兜底首次进入
        return;
    }
    setRegistrySyncBusy(true);
    try {
        const pendingBefore = registryPendingFreshCount();
        const metadataChanged = await reconcileRegistryIndexChanges();
        // 发现新素材/消失素材（待看计数变化）或已显示素材元数据变化时，同步刷新 facet 统计
        if(registryPendingFreshCount() !== pendingBefore || metadataChanged){
            await refreshRegistryFacetData();
        }
        await applyPendingRegistryAssets();
    } finally {
        setRegistrySyncBusy(false);
    }
}
async function refreshAssetsAfterContentLabels(){
    try {
        invalidateRegistryAssetCache('content-labels');
        await loadAll();
        return true;
    } catch(_) {
        return false;
    }
}
async function gwAssetTreeCreateFolder(parentKey, folderName, options={}){
    await loadAssetAllowedRootPaths?.();
    let target = parentKey ? assetOrganizeTargetFromKey(parentKey) : null;
    let rootId = target?.rootId || '';
    if(!target){
        rootId = assetOrganizeDefaultRootId();
        if(!rootId) throw new Error('未找到可写挂载目录');
    }
    const physicalRootId = assetOrganizePhysicalRootId(target || rootId);
    const name = assetOrganizeValidateFolderName(folderName);
    const parentPath = target ? target.path : '';
    const newPath = parentPath ? `${parentPath}/${name}` : name;
    const abs = assetOrganizeAbsPath(rootId, newPath);
    if(!abs) throw new Error('挂载路径不可用，无法新建文件夹');
    const data = await assetOrganizeRequest('/api/local-assets/folders', {
        path: abs,
        root_id: physicalRootId,
    });
    if(options?.isCancelled?.()) return {cancelled:true, ...data};
    gwCall('organize', 'assetOrganizePushUndo', data, `新建文件夹「${name}」`, rootId);
    gwCall('organize', 'showAssetOrganizeToast', `已新建文件夹「${name}」`, {undoable:true});
    setStatus(`已新建文件夹「${name}」`, {skipTopbar: true});
    setAssetTreeSelectedKey(`mine:root:${rootId}::${newPath}`);
    expandAssetTreeAncestors(assetTreeSelectedKey);
    await gwCall('organize', 'assetOrganizeRefresh', rootId);
    return data;
}
async function gwAssetTreeDeleteFolder(key){
    await loadAssetAllowedRootPaths?.();
    const target = assetOrganizeTargetFromKey(key);
    if(!target || target.isRoot) return false;
    const label = assetOrganizeFolderLabel(target);
    const absPath = assetOrganizeAbsPath(target.rootId, target.path);
    try {
        const data = await assetOrganizeRequest('/api/local-assets/folders/delete', {
            path: absPath,
            root_id: assetOrganizePhysicalRootId(target),
        });
        gwCall('organize', 'assetOrganizePushUndo', data, `删除 ${label}`, target.rootId);
        gwCall('organize', 'showAssetOrganizeToast', `已移入回收站：${label}`, {undoable:true});
        setStatus(`已删除文件夹「${label}」`, {skipTopbar: true});
        setAssetTreeSelectedKey(`mine:root:${target.rootId}`);
        await gwCall('organize', 'assetOrganizeRefresh', target.rootId);
        return true;
    } catch(err) {
        gwCall('organize', 'showAssetOrganizeToast', assetOrganizeErrorText(err));
        setStatus(assetOrganizeErrorText(err));
        return false;
    }
}
async function waitForContentLabelJob(jobId, sourceName, options={}){
    const onProgress = typeof options.onProgress === 'function' ? options.onProgress : null;
    if(!jobId){
        const invalidOutcome = {ok:false, status:'invalid_job', job:null, code:'INVALID_JOB', message:'服务未返回 VLM 自动打标任务编号'};
        onProgress?.({status:invalidOutcome.status, message:invalidOutcome.message, job:null, code:invalidOutcome.code});
        return invalidOutcome;
    }
    const pollIntervalMs = Number.isFinite(Number(options.pollIntervalMs)) ? Math.max(0, Number(options.pollIntervalMs)) : 600;
    const slowNoticeMs = Number.isFinite(Number(options.slowNoticeMs)) ? Math.max(0, Number(options.slowNoticeMs)) : 2000;
    const timeoutMs = Number.isFinite(Number(options.timeoutMs)) ? Math.max(1, Number(options.timeoutMs)) : 120000;
    const maxConsecutiveErrors = Number.isFinite(Number(options.maxConsecutiveErrors)) ? Math.max(1, Number(options.maxConsecutiveErrors)) : 3;
    const now = typeof options.now === 'function' ? options.now : () => Date.now();
    const sleep = typeof options.sleep === 'function' ? options.sleep : (ms => new Promise(resolve => setTimeout(resolve, ms)));
    const startedAt = now();
    const deadline = startedAt + timeoutMs;
    let slowNoticeEmitted = false;
    let consecutiveErrors = 0;
    while(now() < deadline){
        try {
            const data = await apiJsonResponse(assetManagerApi.getWorkspaceJob(jobId));
            consecutiveErrors = 0;
            const job = data?.job || data || {};
            setWorkspaceTaskContext(job);
            const status = String(job.status || '').trim().toLowerCase();
            if(status === 'succeeded'){
                const result = job.result || {};
                const summary = formatContentLabelResultSummary(sourceName, 'succeeded', result);
                const refreshed = await refreshAssetsAfterContentLabels();
                const finalMsg = refreshed ? summary : `${summary}（列表刷新失败，请手动刷新查看最新标签）`;
                setStatus(finalMsg);
                showAssetNotice(finalMsg, 'success', 6000);
                const outcome = {ok:true, status:'succeeded', job, result, refreshed, code:null, message:finalMsg};
                onProgress?.({status:'succeeded', message:finalMsg, job, code:null});
                return outcome;
            }
            if(status === 'failed'){
                const result = job.result || {};
                const generated = Number(result.generated || 0);
                const failed = Number(result.failed || 0);
                const hasPartial = generated > 0;
                if(hasPartial) await refreshAssetsAfterContentLabels();
                const reason = String(job.error_message || job.error_code || '部分素材打标失败').trim();
                const summary = (generated > 0 || failed > 0)
                    ? `“${sourceName}”VLM 自动打标失败：成功 ${generated} 项、失败 ${failed} 项（${reason}）`
                    : `“${sourceName}”VLM 自动打标失败：${reason}`;
                setStatus(summary);
                showAssetNotice(summary, 'error', 8000);
                const errCode = job.error_code || null;
                const outcome = {ok:false, status:'failed', job, result, code:errCode, message:summary};
                onProgress?.({status:'failed', message:summary, job, code:errCode});
                return outcome;
            }
            if(status === 'cancelled' || status === 'interrupted'){
                const scanned = Number(job.scanned ?? job.result?.assets ?? 0);
                const suffix = job.error_code ? `，${job.error_code}` : '';
                const summary = `“${sourceName}”VLM 自动打标${status === 'cancelled' ? '已取消' : '已中断'}（已处理 ${scanned} 项${suffix}）`;
                setStatus(summary);
                showAssetNotice(summary, 'error', 6000);
                const errCode = job.error_code || null;
                const outcome = {ok:false, status, job, code:errCode, message:summary};
                onProgress?.({status, message:summary, job, code:errCode});
                return outcome;
            }
            const scanned = Number(job.scanned ?? job.result?.assets ?? 0);
            const elapsed = now() - startedAt;
            if(!slowNoticeEmitted && elapsed >= slowNoticeMs){
                slowNoticeEmitted = true;
                const slowMsg = `“${sourceName}”VLM 自动打标正在处理中（已扫描 ${scanned} 项），请稍候…`;
                setStatus(slowMsg);
                onProgress?.({status:'running', message:slowMsg, job, code:null, scanned, elapsed});
            } else {
                const progressMsg = `“${sourceName}”正在进行 VLM 自动打标… 已扫描 ${scanned} 项`;
                setStatus(progressMsg);
                onProgress?.({status:'running', message:progressMsg, job, code:null, scanned, elapsed});
            }
        } catch(err) {
            consecutiveErrors += 1;
            if(consecutiveErrors >= maxConsecutiveErrors){
                const errMsg = `“${sourceName}”读取 VLM 自动打标进度连续失败（${consecutiveErrors} 次）：${err?.message || '网络或服务异常'}`;
                const errCode = extractApiErrorCode(err) || 'POLL_ERROR';
                setStatus(errMsg);
                showAssetNotice(errMsg, 'error', 8000);
                const outcome = {ok:false, status:'poll_error', job:null, error:err, code:errCode, message:errMsg};
                onProgress?.({status:'poll_error', message:errMsg, job:null, code:errCode});
                return outcome;
            }
        }
        await sleep(pollIntervalMs);
    }
    const timeoutMsg = `“${sourceName}”VLM 自动打标仍在后台运行，可稍后刷新查看`;
    setStatus(timeoutMsg);
    showAssetNotice(timeoutMsg, 'warning', 8000);
    const timeoutOutcome = {ok:false, status:'timeout', job:null, code:'TIMEOUT', message:timeoutMsg};
    onProgress?.({status:'timeout', message:timeoutMsg, job:null, code:'TIMEOUT'});
    return timeoutOutcome;
}
async function runContentLabelJobWithGuard({rootId='', assetIds=[], sourceName='', options={}}={}){
    const onProgress = typeof options?.onProgress === 'function' ? options.onProgress : null;
    if(registryContentLabelBusy){
        const busyMsg = '已有 VLM 图片自动打标任务正在运行，请等待当前任务完成';
        setStatus(busyMsg);
        showAssetNotice(busyMsg, 'error', 5000);
        return {ok:false, status:'busy', seq:registryContentLabelJobSeq, job:null, code:'BUSY', message:busyMsg};
    }
    setRegistryContentLabelBusy(true);
    const seq = ((__gw_new) => (setRegistryContentLabelJobSeq(__gw_new), __gw_new))(registryContentLabelJobSeq + 1);
    syncRegistryContentLabelBusyUi();
    const labelTarget = sourceName || '资源根';
    const submittingMsg = `正在为“${labelTarget}”提交 VLM 自动打标任务…`;
    setStatus(submittingMsg);
    onProgress?.({status:'submitting', message:submittingMsg, job:null, code:null});
    try {
        const data = await submitContentLabelJob({rootId, assetIds});
        const outcome = await waitForContentLabelJob(data?.job_id, labelTarget, options);
        return {...outcome, seq};
    } catch(err) {
        const msg = err?.message || 'VLM 自动打标提交失败';
        const errCode = extractApiErrorCode(err);
        if(isVlmUnconfiguredError(err)){
            showVlmConfigGuide(msg);
            const outcome = {ok:false, status:'unconfigured', seq, job:null, code:errCode, message:msg};
            onProgress?.({status:'unconfigured', message:msg, job:null, code:errCode});
            return outcome;
        }
        setStatus(msg);
        showAssetNotice(msg, 'error', 8000);
        const failCode = errCode || 'SUBMIT_ERROR';
        const outcome = {ok:false, status:'submit_error', seq, job:null, error:err, code:failCode, message:msg};
        onProgress?.({status:'submit_error', message:msg, job:null, code:failCode});
        return outcome;
    } finally {
        if(seq === registryContentLabelJobSeq){
            setRegistryContentLabelBusy(false);
            syncRegistryContentLabelBusyUi();
        }
    }
}
function openAssetOrganizeMenu(event){
    const row = event.target?.closest?.('[data-asset-tree-node]');
    if(!row || !row.closest('.asset-tree-panel')) return;
    const target = assetOrganizeTargetFromKey(row.dataset.assetTreeNode || '');
    // 系统资源 / 收集箱 / 聚合根：不弹整理菜单，也不阻止原生菜单
    if(!target) return;
    event.preventDefault();
    event.stopPropagation();
    closeAssetOrganizeMenu();
    gwCall('organize', 'closeAssetOrganizeDialog', 'cancel');
    const host = document.createElement('div');
    host.innerHTML = renderAssetOrganizeMenu(target);
    const menu = host.firstElementChild;
    if(!menu) return;
    document.body.appendChild(menu);
    const shotVectorAction = menu.querySelector('[data-asset-organize-shot-vectors]');
    if(shotVectorAction){
        const rootId = String(target.rootId || '');
        getShotVectorStatus()
            .then(status => {
                if(!shotVectorAction.isConnected) return;
                const enabled = status?.enabled === true;
                const ready = status?.ready === true;
                shotVectorAction.disabled = !(enabled && ready);
                shotVectorAction.title = enabled && ready
                    ? '在此资源根内异步补跑可见图片与视频镜头的视觉向量'
                    : (status?.message || (!enabled ? '请先在设置中启用视觉语义检索' : '本地视觉模型或索引尚未就绪'));
            })
            .catch(() => {
                if(shotVectorAction.isConnected) shotVectorAction.title = '无法读取本地视觉模型状态';
            });
        shotVectorAction.addEventListener('click', async event => {
            event.preventDefault();
            event.stopPropagation();
            event.stopImmediatePropagation();
            if(shotVectorAction.disabled || !rootId) return;
            shotVectorAction.disabled = true;
            setStatus('正在提交视觉向量补跑任务…');
            try {
                const data = await submitShotVectorJob(rootId);
                closeAssetOrganizeMenu();
                await waitForShotVectorJob(data?.job_id, assetOrganizeFolderLabel(target));
            } catch(err) {
                shotVectorAction.disabled = false;
                setStatus(err?.message || '视觉向量补跑启动失败');
            }
        });
    }
    const contentLabelAction = menu.querySelector('[data-asset-organize-content-labels]');
    if(contentLabelAction){
        const rootId = String(target.rootId || '');
        getVlmDescriptionSettings()
            .then(settings => {
                if(!contentLabelAction.isConnected) return;
                const configured = settings?.configured === true;
                contentLabelAction.disabled = false;
                contentLabelAction.dataset.vlmConfigured = configured ? 'true' : 'false';
                contentLabelAction.title = configured
                    ? '使用已配置的 VLM 视觉模型为该资源根内的图片/视频批量生成中文内容标签'
                    : '尚未配置可用的 VLM 视觉模型，点击查看前往设置指引';
            })
            .catch(() => {
                if(contentLabelAction.isConnected) contentLabelAction.title = '无法读取 VLM 视觉模型配置';
            });
        contentLabelAction.addEventListener('click', async event => {
            event.preventDefault();
            event.stopPropagation();
            event.stopImmediatePropagation();
            if(!rootId) return;
            closeAssetOrganizeMenu();
            if(contentLabelAction.dataset.vlmConfigured === 'false'){
                showVlmConfigGuide();
                return;
            }
            setStatus('正在提交 VLM 图片自动打标任务…');
            await runContentLabelJobWithGuard({rootId, sourceName: assetOrganizeFolderLabel(target)});
        });
    }
    const margin = 10;
    const bounds = menu.getBoundingClientRect();
    menu.style.left = `${Math.max(margin, Math.min(event.clientX, window.innerWidth - bounds.width - margin))}px`;
    menu.style.top = `${Math.max(margin, Math.min(event.clientY, window.innerHeight - bounds.height - margin))}px`;
    // 焦点返还目标就是行按钮本身（它同时带 data-asset-tree-node 与 asset-tree-row 类）
    const trigger = row;
    setAssetOrganizeMenu({...target, trigger});
    window.FloatingDismissal?.mark?.(menu, {kind:'popover', content:'self', trigger, close:closeAssetOrganizeMenu});
    refreshIcons();
    requestAnimationFrame(() => menu.querySelector('button:not(:disabled)')?.focus({preventScroll:true}));
}

export { gwAssetTreeCreateFolder, gwAssetTreeDeleteFolder, openAssetOrganizeMenu, runContentLabelJobWithGuard };
export { runRegistryStructureAction, syncRegistryOnReveal };
