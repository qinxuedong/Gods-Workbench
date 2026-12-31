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
import assetManagerHttp from './http.js';
import {workflowLibraryId} from './workflow-assets.js';
import {gwLoad} from './domain-gate.js';
import {LOCAL_ASSET_PAGE_SIZE} from './registry-constants.js';
import {loadAssetAllowedRootPaths, loadLocalStorageSettings} from './registry-directory-settings.js';
import {markIndexState} from './registry-filters-board.js';
import {refreshRegistryFacetData} from './registry-filters-facet.js';
import {beginRegistryBootstrapRequest, maybeCheckpointSyncIndexStats, refreshScriptArchive, tryApplyRegistrySnapshot} from './registry-filters-filter.js';
import {trackRegistryBootstrapSettled, waitRegistryBootstrapSettled} from './registry-filters-folder.js';
import {loadRegistryBootstrap, refreshRegistryAssets} from './registry-filters-preview.js';
import {activeLocalUploadClassEntry} from './registry-filters-query.js';
import {clearInterruptedIndexJobState, handleInterruptedIndexJob, setWorkspaceTaskContext, syncRegistryInterruptedBanner} from './registry-filters-source.js';
import {assetInboxUnreadCount} from './registry-filters-structure.js';
import {apiJsonResponse, setStatus} from './registry-filters-tree.js';
import {render} from './registry-filters-virtual.js';
import {loadWorkspaceContext} from './registry-grid-board.js';
import {activeLocalLibraryKind, assetLibraries} from './registry-helpers.js';
import {clearActiveIndexJobState, registryIndexPollIntervalMs, updateActiveIndexJobProgress} from './registry-index-jobs.js';
import {assetBoardById, invalidateRegistryAssetCache} from './registry-session.js';
import {activeLocalUploadClassFilter, activeLocalUploadFolder, registryAssets, registryNavFolder, registryRequestSeq, selectedAssetIds, selectedCanvasAssetIds, selectedPromptIds, selectedWorkflowIds, setActiveAssetCategoryId, setActiveAssetLibraryId, setActiveLocalUploadClassFilter, setActiveLocalUploadFolder, setActiveWorkflowCategoryId, setActiveWorkflowLibraryId, setSelectedAssetId, setSelectedWorkflowId} from './registry-state-group.js';
import {activeTab, indexRetryInFlight, interruptedIndexJobState, localAssetsCursor, localAssetsLoading, localAssetsRequestId, registryAutoPollDisposed, registryBootstrapError, selectedLocalUploadIds, setIndexRetryInFlight, setLocalAssetsCursor, setLocalAssetsError, setLocalAssetsHasMore, setLocalAssetsLoading, setLocalAssetsRequestId, setRegistryBootstrapError, setRegistryFacets, setSelectedLocalUploadIds} from './registry-state-structure.js';
import {canvasAssetsRequestSeq, inboxLoaded, localAssets, localAssetsTotal, registryLoading, setApiProviders, setAssetLibrary, setCanvasAssetsDataValue, setCanvasAssetsLoadingValue, setCanvasAssetsRequestSeq, setLocalAssets, setLocalAssetsLoaded, setLocalAssetsTotal, setLocalUploadTree, setPromptLibrary, setRegistryLoadingValue} from './registry-state.js';
import {localUploadFolderExists, notifyShellTreeSnapshot} from './registry-tree-board.js';
import {assetTreeGlobalRootsList} from './registry-tree-folder.js';

async function waitForAssetIndexJob(jobId, sourceName='素材库'){
    if(!jobId) return null;
    let consecutiveErrors = 0;
    while(typeof registryAutoPollDisposed === 'undefined' || !registryAutoPollDisposed){
        try {
            const data = await apiJsonResponse(assetManagerApi.getWorkspaceJob(jobId));
            consecutiveErrors = 0;
            const job = data?.job || {}, status = String(job.status || '').trim().toLowerCase();
            setWorkspaceTaskContext(job);
            if(status === 'succeeded' || status === 'completed'){
                if(typeof clearActiveIndexJobState === 'function') clearActiveIndexJobState(jobId); if(typeof clearInterruptedIndexJobState === 'function') clearInterruptedIndexJobState(jobId);
                markIndexState('indexed'); if(typeof invalidateRegistryAssetCache === 'function') invalidateRegistryAssetCache('index-job');
                await Promise.allSettled([refreshRegistryAssets(false), refreshRegistryFacetData()]);
                if(activeTab === 'registry' || assetBoardById(activeTab)?.system === false) render(); if(typeof notifyShellTreeSnapshot === 'function') notifyShellTreeSnapshot();
                setStatus(`素材库“${sourceName}”索引完成，已扫描 ${Number(job.result?.scanned ?? job.progress?.scanned ?? job.scanned ?? 0)} 项`, {forceClearIndex:true, phase:'done'});
                return job;
            }
            if(['failed','cancelled','interrupted'].includes(status)){
                if(typeof clearActiveIndexJobState === 'function') clearActiveIndexJobState(jobId); markIndexState('failed');
                if(status === 'interrupted' && typeof handleInterruptedIndexJob === 'function') handleInterruptedIndexJob({...job, job_id: job.job_id || jobId, sourceName}, sourceName);
                const message = ({LUT_CUBE_INVALID:'LUT 文件格式无效，请检查文件头和采样数据', LUT_CUBE_TOO_LARGE:'LUT 文件超过 64 MiB 上限'})[job.error_code] || job.error_code || status;
                await Promise.allSettled([loadAssetAllowedRootPaths(), refreshRegistryFacetData()]);
                if(activeTab === 'registry' || assetBoardById(activeTab)?.system === false) render(); if(typeof notifyShellTreeSnapshot === 'function') notifyShellTreeSnapshot();
                setStatus(status === 'interrupted' ? '上次索引已中断，点击重新扫描/继续' : `素材库“${sourceName}”索引失败：${message}`, {forceClearIndex:true, phase:'done', tone: status === 'cancelled' ? 'info' : 'danger'});
                return job;
            }
            const scanned = Number(job.progress?.scanned ?? job.scanned ?? 0), progressText = `后台索引中：已扫描 ${scanned} 项`;
            if(typeof updateActiveIndexJobProgress === 'function') updateActiveIndexJobProgress(jobId, sourceName, status || 'running', scanned, progressText);
            setStatus(progressText, {indexSticky:true, phase:'progress'}); if(typeof maybeCheckpointSyncIndexStats === 'function') maybeCheckpointSyncIndexStats(jobId);
        } catch(_) { consecutiveErrors += 1; }
        const baseDelay = typeof registryIndexPollIntervalMs === 'function' ? registryIndexPollIntervalMs() : ((typeof document !== 'undefined' && document.hidden) ? 12000 : 2500);
        await new Promise(resolve => setTimeout(resolve, consecutiveErrors > 0 ? Math.min(15000, baseDelay * Math.min(4, consecutiveErrors + 1)) : baseDelay));
    }
    return null;
}
async function loadLocalAssets({append=false}={}){
    if(append && localAssetsLoading) return localAssets;
    const requestId = append ? localAssetsRequestId : ((__gw_new) => (setLocalAssetsRequestId(__gw_new), __gw_new))(localAssetsRequestId + 1);
    const kind = activeLocalLibraryKind();
    if(!append){
        setLocalAssetsCursor('');
        setLocalAssetsHasMore(false);
        setLocalAssetsTotal(0);
    }
    setLocalAssetsError('');
    setLocalAssetsLoading(true);
    try {
        if(!append) await loadLocalStorageSettings();
        const data = await apiJsonResponse(assetManagerApi.getLocalAssets(kind, {
            limit:LOCAL_ASSET_PAGE_SIZE,
            ...(append && localAssetsCursor ? {cursor:localAssetsCursor} : {}),
        }));
        if(requestId !== localAssetsRequestId) return localAssets;
        const pageItems = Array.isArray(data.items) ? data.items : [];
        if(append){
            const seen = new Set(localAssets.map(item => item.id));
            setLocalAssets([...localAssets, ...pageItems.filter(item => !seen.has(item.id))]);
        } else {
            setLocalAssets(pageItems);
        }
        setLocalAssetsTotal(Number(data.total ?? data.count ?? localAssets.length) || 0);
        setLocalAssetsCursor(data.next_cursor || '');
        setLocalAssetsHasMore(Boolean(data.has_more));
        setLocalUploadTree(data.tree || {id:'__root__', path:'', name:'根目录', count:localAssetsTotal, items:[], children:[]});
    } catch(err) {
        if(requestId !== localAssetsRequestId) return localAssets;
        setLocalAssetsError(err?.message || '加载本地素材失败');
        if(!append){
            setLocalAssets([]);
            setLocalUploadTree({id:'__root__', path:'', name:'根目录', count:0, items:[], children:[]});
        }
    } finally {
        if(requestId === localAssetsRequestId){
            setLocalAssetsLoading(false);
            setLocalAssetsLoaded(true);
        }
    }
    if(requestId !== localAssetsRequestId) return localAssets;
    if(activeLocalUploadFolder && !localUploadFolderExists(activeLocalUploadFolder)) ((__gw_new) => (setActiveLocalUploadFolder(__gw_new), __gw_new))('');
    if(activeLocalUploadClassFilter && !activeLocalUploadClassEntry()) ((__gw_new) => (setActiveLocalUploadClassFilter(__gw_new), __gw_new))('');
    setSelectedLocalUploadIds(new Set([...selectedLocalUploadIds].filter(id => localAssets.some(item => item.id === id))));
    return localAssets;
}
async function loadAll(){

    tryApplyRegistrySnapshot();
    const registryRequestId = beginRegistryBootstrapRequest();
    setStatus('加载中...');
    const registryBootstrap = loadRegistryBootstrap(registryRequestId).catch(err => {
        if(registryRequestId !== registryRequestSeq) return;
        setRegistryLoadingValue(false);
        setRegistryFacets({kinds:[], categories:[], tags:[], collections:[], roots:[]});

        setRegistryBootstrapError(err.message || '统一资产注册表加载失败');
        if(!registryAssets.length) setStatus(registryBootstrapError);
        render();

        // 否则 catch 吞掉拒绝后 promise 恒 fulfill，失败标记会被同轮无条件清除。
        throw err;
    });

    // 不再拿 loadAll 的 catch（可能只是资产库/本地设置先失败）当「首屏已结束」。
    trackRegistryBootstrapSettled(registryBootstrap);
    const [assetData] = await Promise.all([
        apiJsonResponse(assetManagerApi.getAssetLibrary()),
        loadLocalStorageSettings(),
        // 本地目录可能包含大量文件，只有进入本地素材页时再扫描。
        // 共享目录同样按需读取，避免首屏被无关文件系统请求阻塞。
    ]);
    if(registryRequestId !== registryRequestSeq) return;
    setAssetLibrary(assetData.library || {libraries:[], categories:[]});
    setPromptLibrary({libraries:[]});
    setApiProviders([]);
    setCanvasAssetsDataValue({categories:[], canvases:[], items:[]});
    // 刷新时默认回到「默认资产库」
    const libs = assetLibraries();
    setActiveAssetLibraryId((libs.find(lib => lib.id === 'default') || libs[0])?.id || '');
    setActiveWorkflowLibraryId(workflowLibraryId(libs.find(lib => workflowLibraryId(lib) === 'default') || libs[0]));
    setActiveAssetCategoryId('');
    setActiveWorkflowCategoryId('');
    setSelectedAssetId('');
    setSelectedWorkflowId('');
    selectedAssetIds.clear();
    selectedWorkflowIds.clear();
    selectedPromptIds.clear();
    selectedCanvasAssetIds.clear();
    // The registry bootstrap owns the first card render. If it has already
    // supplied cards, rebuilding here would discard their node-local preview
    // state and can start a third request for the same viewport image. Other
    // tabs still render after their own data is ready.
    const registryOwnsActiveRender = activeTab === 'registry' || assetBoardById(activeTab)?.system === false;
    if(registryLoading || !registryOwnsActiveRender) render();
    setCanvasAssetsLoadingValue(true); const canvasReqSeq = ((__gw_new) => (setCanvasAssetsRequestSeq(__gw_new), __gw_new))(canvasAssetsRequestSeq + 1); Promise.all([
        apiJsonResponse(assetManagerApi.getPromptLibraries()).catch(() => ({library:{libraries:[]}})),
        apiJsonResponse(assetManagerApi.getProviders()).catch(() => ({providers:[]})),
        apiJsonResponse(assetManagerApi.getCanvasAssets()).catch(() => ({categories:[], canvases:[], items:[]})),
    ]).then(([promptData,providerData,canvasAssetData]) => {
        if(canvasReqSeq === canvasAssetsRequestSeq){ setCanvasAssetsLoadingValue(false); setCanvasAssetsDataValue({
            categories:Array.isArray(canvasAssetData.categories) ? canvasAssetData.categories : [],
            canvases:Array.isArray(canvasAssetData.canvases) ? canvasAssetData.canvases : [],
            items:Array.isArray(canvasAssetData.items) ? canvasAssetData.items : []
        }); if(activeTab === 'canvas-assets') render(); }
        if(registryRequestId !== registryRequestSeq) return;
        setPromptLibrary(promptData.library || {libraries:[]});
        setApiProviders(Array.isArray(providerData.providers) ? providerData.providers : []);
        if(['prompts','workflows'].includes(activeTab)) render();
    }).catch(() => { if(canvasReqSeq === canvasAssetsRequestSeq){ setCanvasAssetsLoadingValue(false); if(activeTab === 'canvas-assets') render(); } });
    setStatus('准备就绪');
    refreshScriptArchive();

    // 必须保持到用户重试成功或新一轮引导接管（loadRegistryBootstrap 的 catch 已吞掉
    // 拒绝，await 恒常继续，这里必须显式区分成败，否则错误条会被同轮无条件抹掉）。
    const bootstrapOk = await registryBootstrap.then(() => true, () => false);
    if(bootstrapOk && registryRequestId === registryRequestSeq) ((__gw_new) => (setRegistryBootstrapError(__gw_new), __gw_new))(''); if(bootstrapOk && registryRequestId === registryRequestSeq) window.__gwConsumeHighlightDeepLink?.();
}
function scheduleDeferredBootRequests(){
    const run = async () => {

        // 会抢在它前面；治理建议还会被 pending 闸门挡下，之后再无人补取。执行时按当前代际
        // 再确认一次（wait 内部会循环等新一代落地），两条链路最终都仍会补齐。
        await waitRegistryBootstrapSettled();

        // 不在列表在途时再发一条非首屏请求。夹具未加载该域函数时安全跳过。
        if(typeof loadWorkspaceContext === 'function') void loadWorkspaceContext();

        if(typeof loadAssetAllowedRootPaths === 'function') void loadAssetAllowedRootPaths();
        // 用户可能已经在首屏期间点开收集箱：已加载过就不再补一次，避免同一份数据读两遍。
        if(!inboxLoaded){
            void gwLoad('inbox').then(m => m.loadAssetInbox()).then(() => {
                if(assetInboxUnreadCount() > 0 && activeTab !== 'inbox') render();
            }).catch(() => null);
        }
    };
    const dispatch = () => {
        const launch = () => { void run(); };
        if(typeof window.requestIdleCallback === 'function'){
            window.requestIdleCallback(launch, {timeout:2000});
            return;
        }
        setTimeout(launch, 200);
    };
    // 调度时机绑定「首屏列表请求终态」而不是调用点：成功分支调用时列表也已落地，
    // 失败分支却可能只是资产库/本地设置先失败、列表仍在途 —— 必须等它落地再放行。
    void waitRegistryBootstrapSettled().then(dispatch);

    // 预热（即便排在首屏终态之后）仍会把 14 个域全部下载回首屏，既违背「首屏只加载
    // 列表与卡片模块」，也让首屏 JS 传输比 #679 基线多出近三成。网关本身带未注册回退，
    // 首次使用时加载对应域即可，行为不变。
}
async function retryInterruptedIndexJob(){

    if(indexRetryInFlight || !interruptedIndexJobState) return null;
    setIndexRetryInFlight(true);
    syncRegistryInterruptedBanner();
    const target = {...interruptedIndexJobState};
    const nonce = globalThis.crypto?.randomUUID?.() || `${Date.now()}-${Math.random().toString(36).slice(2)}`;
    const triggerFallbackReindex = async () => {
        const rootIds = (target.roots && target.roots.length)
            ? target.roots
            : (registryNavFolder?.rootId
                ? [String(registryNavFolder.rootId)]
                : assetTreeGlobalRootsList()
                    .filter(item => String(item?.availability || '').toLowerCase() !== 'offline')
                    .map(item => String(item?.id || ''))
                    .filter(Boolean));
        const payload = {
            ...(rootIds.length ? {roots: rootIds} : {}),
            hash_files: true,
            max_files: 250000,
            background: true,
        };
        const res = await apiJsonResponse(assetManagerApi.reindexAssetSource(payload, {
            headers: {'Idempotency-Key': `asset-reindex-recover:${nonce}`},
        }));
        return String(res?.job_id || res?.job?.job_id || '');
    };
    try {
        let nextJobId = '';
        if(target.jobId){
            let version = Number(target.version || 0);
            if(version < 1){
                const detail = await apiJsonResponse(assetManagerApi.getWorkspaceJob(target.jobId));
                version = Number(detail?.job?.version || 0);
            }
            const action = 'retry';
            const sendRetry = async expectedVersion => apiJsonResponse(assetManagerHttp.request(
                `/api/asset-registry/workspace-jobs/${encodeURIComponent(target.jobId)}/${encodeURIComponent(action)}`,
                {
                    method: 'POST',
                    credentials: 'same-origin',
                    headers: {
                        'Content-Type': 'application/json',
                        'Idempotency-Key': `asset-index-retry:${target.jobId}:${nonce}`,
                    },
                    body: JSON.stringify({expected_version: expectedVersion}),
                },
            ));
            try {
                if(version < 1) throw Object.assign(new Error('缺少任务版本号'), {code: 'WORKSPACE_JOB_NOT_FOUND'});
                const retried = await sendRetry(version);
                nextJobId = String(retried?.job?.job_id || retried?.job_id || target.jobId);
            } catch(err) {
                const code = String(err?.code || err?.detail?.code || '');
                if(code === 'VERSION_CONFLICT' || (err?.status === 409 && /VERSION_CONFLICT/.test(String(err?.message || '')))){
                    const fresh = await apiJsonResponse(assetManagerApi.getWorkspaceJob(target.jobId));
                    const freshVersion = Number(fresh?.job?.version || 0);
                    if(freshVersion >= 1){
                        const retried = await sendRetry(freshVersion);
                        nextJobId = String(retried?.job?.job_id || retried?.job_id || target.jobId);
                    } else {
                        nextJobId = await triggerFallbackReindex();
                    }
                } else if(code === 'WORKSPACE_JOB_NOT_FOUND' || code === 'INDEX_ACTION_CONFLICT' || err?.status === 404){
                    nextJobId = await triggerFallbackReindex();
                } else {
                    throw err;
                }
            }
        } else {
            nextJobId = await triggerFallbackReindex();
        }
        setIndexRetryInFlight(false);
        clearInterruptedIndexJobState(target.jobId);
        if(nextJobId){
            updateActiveIndexJobProgress(nextJobId, target.sourceName || '素材库', 'queued', 0, '后台索引中：已扫描 0 项');
            setStatus('后台索引中：已扫描 0 项', {indexSticky:true, phase:'progress'});
            void waitForAssetIndexJob(nextJobId, target.sourceName || '素材库').catch(() => {});
        }
        return nextJobId;
    } catch(err) {
        setIndexRetryInFlight(false);
        syncRegistryInterruptedBanner();
        setStatus(err?.message || '重新扫描启动失败，请稍后重试', {phase:'done', tone:'danger'});
        return null;
    }
}

export { loadAll, loadLocalAssets, retryInterruptedIndexJob, scheduleDeferredBootRequests, waitForAssetIndexJob };
