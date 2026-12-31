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
import {gwCall} from './domain-gate.js';
import {REGISTRY_INDEX_CHECKPOINT_SYNC_MS, REGISTRY_SNAPSHOT_KEY} from './registry-constants.js';
import {canRunShotVectorJob, readScriptWorkspaceAssets} from './registry-filters-board.js';
import {prefetchRegistryNextPage, refreshRegistryFacetData, waitForShotVectorJob} from './registry-filters-facet.js';
import {cancelRegistryPrefetchTimer, cloneRegistryTransitionValue, registryProjectCountsNeeded} from './registry-filters-folder.js';
import {abortRegistryAssetRequests, applyRegistryContentLabelsUpdate, beginRegistryAssetRequest, findRegistryAssetForContentLabels} from './registry-filters-group.js';
import {apiJsonResponse, reconcileRegistryIndexChanges, setStatus} from './registry-filters-tree.js';
import {render} from './registry-filters-virtual.js';
import {registryStatusViewSignatureOf} from './registry-filters.js';
import {submitShotVectorJob} from './registry-grid-board.js';
import {syncRegistryCardsInPlace} from './registry-grid-source.js';
import {refreshRegistryProjectCounts} from './registry-grid-tree.js';
import {registryContentLabelBusyAssets, registryContentLabelConflictByAsset} from './registry-helpers.js';
import {normalizeIndexJobRecord} from './registry-index-jobs.js';
import {syncRegistryFolderTransitionBusy} from './registry-selection.js';
import {assetBoardById, captureRegistrySessionSelection, registryAssetsQueryCache} from './registry-session.js';
import {detailViewerState, registryAssets, registryRequestSeq, setAssetTreeSelectedKey, setRegistryAssets, setRegistryContentLabelEditorAssetId, setRegistryDetail, setRegistryKind, setRegistryNavFolder, setRegistryPageLoading, setRegistryProjectEntityFilter, setRegistryProjectFilterId, setRegistryRackSnapshot, setRegistryRecentDays, setRegistryRequestSeq, setRegistryRootId, setRegistryStatCategory, setRegistryStatus, setRegistryTotal, setRegistryTotalKnown, setSelectedRegistryAssetId} from './registry-state-group.js';
import {activeIndexJobState, activeTab, registryAssetStructures, registryBootstrapCompleted, registryFirstScreenReady, registryPrefetchTimer, registryProjectCountsDirty, registryProjectCountsScheduled, registryQuery, registrySelectedIds, registryStatusRenderSignature, savedScrollPositions, setActiveProjectId, setActiveTabValue, setBoardFolderSelection, setBoardSourceSelection, setRegistryCollectionId, setRegistryFacets, setRegistryFirstScreenReady, setRegistryGroupSimilar, setRegistryNextCursor, setRegistryNextOffset, setRegistryPageHasMore, setRegistryPrefetchTimer, setRegistryPrefetchTimerIdle, setRegistryProjectCountsDirty, setRegistryProjectCountsScheduled, setRegistryQueryValue, setRegistryRequestAbortController, setRegistrySelectedIds, setRegistrySort, setRegistrySortManualForQuery, setRegistryStatusRenderSignature, setRegistryVisibilityValidationPending, setRegistryWarmCacheVisible, setScriptArchiveItems} from './registry-state-structure.js';
import {registryAssetStructureRequestSeq, registryLoading, setAssetTreeTab, setRegistryAssetStructureRequestSeq, setRegistryExcludeTags, setRegistryGroupMode, setRegistryIncludeTags, setRegistryLoadingFrameRendered, setRegistryLoadingScopeKey, setRegistryLoadingValue, setRegistryPendingFolderTransition, setRegistryVirtualState} from './registry-state.js';
import {closeRegistryStructureMenu} from './registry-structure-menu.js';

function scheduleRegistryProjectCounts(){

    // /assets?project_id= 请求（基线测量里每次点击 2 条）。
    if(!registryProjectCountsNeeded()){
        setRegistryProjectCountsDirty(false);
        return;
    }
    setRegistryProjectCountsDirty(true);
    if(!registryFirstScreenReady || registryProjectCountsScheduled) return;
    setRegistryProjectCountsScheduled(true);
    const run = () => {
        setRegistryProjectCountsScheduled(false);
        if(!registryProjectCountsDirty) return;
        setRegistryProjectCountsDirty(false);

        // 计数写进 Map 后会由这次刷新的终态渲染带出去。否则慢响应（/assets 被拖到
        // 1.5~5s）会多画一帧「加载态 + 新计数」，终态变成第 3 次重绘。
        void refreshRegistryProjectCounts(!registryLoading).catch(() => {});
    };
    if(typeof window.requestIdleCallback === 'function'){
        window.requestIdleCallback(run, {timeout:2000});
    } else {
        window.setTimeout(run, 0);
    }
}
async function refreshScriptArchive(){
    const projectId = String(localStorage.getItem('workspace_project_id') || '').trim();
    const localItems = readScriptWorkspaceAssets();
    if(!projectId){ setScriptArchiveItems(localItems); if(activeTab === 'scripts') render(); return; }
    try {
        const data = await apiJsonResponse(assetManagerApi.getEpisodePipelines(projectId));
        const remoteItems = (Array.isArray(data.pipelines) ? data.pipelines : []).flatMap(pipeline => {
            const stage = Array.isArray(pipeline.stages) ? pipeline.stages.find(item => item.stage === 'script') : null;
            const content = String(stage?.result?.output_text || '').trim();
            return content ? [{id:`pipeline-script:${pipeline.pipeline_id}`, pipelineId:pipeline.pipeline_id, projectId, title:`${pipeline.title || '未命名剧集'} · 剧本`, name:`${pipeline.title || '未命名剧集'}.md`, kind:'script', format:'md', content, createdAt:pipeline.updated_at || pipeline.created_at || Date.now()}] : [];
        });
        const merged = [...remoteItems, ...localItems].filter((item, index, list) => list.findIndex(value => value.pipelineId === item.pipelineId && value.content === item.content) === index);
        setScriptArchiveItems(merged.sort((a, b) => Number(b.createdAt || 0) - Number(a.createdAt || 0)));
        if(activeTab === 'scripts') render();
    } catch(_) { setScriptArchiveItems(localItems); if(activeTab === 'scripts') render(); }
}
function resetRegistryAssetStructures(){
    setRegistryAssetStructureRequestSeq(registryAssetStructureRequestSeq + (1));
    registryAssetStructures.clear();
    closeRegistryStructureMenu();
}
function applyRegistryStatusSnapshot(statusData){
    if(!statusData || typeof statusData !== 'object') return;
    const signature = registryStatusViewSignatureOf(statusData);
    setRegistryStatus(statusData);
    if(registryStatusRenderSignature === null){
        // 首屏状态在首次绘制前已由 loadAll 落地，这里只登记签名，不额外补帧
        setRegistryStatusRenderSignature(signature);
        return;
    }
    if(signature === registryStatusRenderSignature) return;
    setRegistryStatusRenderSignature(signature);
    // 列表刷新在途时不单独补帧：这一刻页面就是加载态，状态变化会并进这次刷新的终态渲染。
    // 否则慢响应场景（/assets 被拖到 1.5~5s）会多画一帧「加载态 + 新状态」的中间帧。
    if(registryLoading) return;
    if(activeTab === 'registry' || assetBoardById(activeTab)?.system === false) render();
}
function scheduleRegistryPrefetch(){
    // 空闲时机调度：requestIdleCallback 优先，回退 setTimeout；重复调度幂等。
    if(registryPrefetchTimer) return;
    const run = () => {
        setRegistryPrefetchTimer(0);
        setRegistryPrefetchTimerIdle(false);
        prefetchRegistryNextPage();
    };
    if(typeof requestIdleCallback === 'function'){
        setRegistryPrefetchTimerIdle(true);
        setRegistryPrefetchTimer(requestIdleCallback(run, {timeout: 2000}));
    } else {
        setRegistryPrefetchTimerIdle(false);
        setRegistryPrefetchTimer(setTimeout(run, 400));
    }
}
function maybeCheckpointSyncIndexStats(jobId=''){
    const now = Date.now();
    if(activeIndexJobState && (!jobId || !activeIndexJobState.jobId || activeIndexJobState.jobId === jobId)){
        if(now - Number(activeIndexJobState.lastFacetSyncAt || 0) < REGISTRY_INDEX_CHECKPOINT_SYNC_MS) return;
        activeIndexJobState.lastFacetSyncAt = now;
    }
    void refreshRegistryFacetData().catch(() => null);
}
function finalizeRegistryIndexReconcileStatus(job){
    const normalized = normalizeIndexJobRecord(job) || {};
    if(normalized.status === 'completed' || normalized.status === 'succeeded'){
        setStatus(`已自动索引 ${normalized.scanned} 个新增或变更文件`, {forceClearIndex:true, phase:'done'});
    }
}
function rerenderRegistryContentLabelViews(){
    if(detailViewerState?.open && detailViewerState?.source === 'registry'){
        gwCall('preview', 'renderDetailViewer');
    }
    render();
}
async function runShotVectorJob(rootId, sourceName){
    if(!canRunShotVectorJob(`mine:root:${String(rootId || '')}`)) throw new Error('仅可对可管理的持久资源根补跑视觉向量');
    const data = await submitShotVectorJob(rootId);
    return waitForShotVectorJob(data?.job_id, sourceName || '资源根');
}
function toggleCoverflowSpaceMedia(media){
    if(!media) return false;
    if(media.paused || media.ended){
        const playback=media.play?.();
        playback?.catch?.(err=>setStatus(err.message || '播放失败'));
    } else media.pause?.();
    return true;
}
function tryApplyRegistrySnapshot(){
    try {
        const raw = sessionStorage.getItem(REGISTRY_SNAPSHOT_KEY);
        if(!raw) return false;
        const snapshot = JSON.parse(raw);
        if(!snapshot || !Array.isArray(snapshot.items) || !snapshot.items.length) return false;
        if(registryAssets.length > 0 && registryBootstrapCompleted) return false;
        setRegistryAssets(snapshot.items);
        if(typeof snapshot.total === 'number') ((__gw_new) => (setRegistryTotal(__gw_new), __gw_new))(snapshot.total);
        setRegistryTotalKnown(Boolean(snapshot.totalKnown));
        if(snapshot.facets && typeof snapshot.facets === 'object') ((__gw_new) => (setRegistryFacets(__gw_new), __gw_new))(snapshot.facets);
        if(snapshot.status && typeof snapshot.status === 'object') ((__gw_new) => (setRegistryStatus(__gw_new), __gw_new))(snapshot.status);
        const skeleton = document.getElementById('assetManagerBootSkeleton');
        if(skeleton) skeleton.hidden = true;
        if(activeTab === 'registry' || assetBoardById(activeTab)?.system === false) render();
        return true;
    } catch(_) { return false; }
}
function navigateProvenanceNode(kind, id){
    const targetId = String(id || '').trim();
    if(!targetId) return;
    if(kind === 'asset' || kind === 'reference'){
        void gwCall('preview', 'openRegistryRelatedAsset', targetId).catch(err => setStatus(err?.message || '来源资产读取失败'));
        return;
    }
    if(kind === 'task'){
        window.location.assign(`/static/pages/collab.html?view=tasks&job_id=${encodeURIComponent(targetId)}`);
    }
}
function beginRegistryFolderTransitionView(requestId, queryKey, previousView, onCommit, preserve, renderNow, loadingSameScope, resetScroll=false){
    if(preserve){
        setRegistryPendingFolderTransition({requestId, queryKey, previousView, onCommit, targetActiveTab:activeTab});
        setRegistryLoadingFrameRendered(''); syncRegistryFolderTransitionBusy(true);
    } else {
        if(renderNow && !loadingSameScope) render({skipRegistryScrollRestore: Boolean(resetScroll)});
        setRegistryLoadingFrameRendered(queryKey);
    }
}
function prepareRegistryWarmCacheFallback(reuseCache, renderNow){
    setRegistryWarmCacheVisible(false);
    if(reuseCache){
        setRegistryVisibilityValidationPending(true);
        if(renderNow) render();
    }
}
function markRegistryFirstScreenReady(){
    setRegistryFirstScreenReady(true);
    if(registryProjectCountsDirty) scheduleRegistryProjectCounts();
}
function applyRegistryFilterDefinition(definition={}){
    setRegistryQueryValue(String(definition.query || ''));
    setRegistryKind(String(definition.kind || ''));
    setRegistryStatCategory(String(definition.category || ''));
    setRegistryCollectionId(String(definition.collectionId || ''));
    setRegistryRootId(String(definition.rootId || ''));
    setRegistryRecentDays(Number(definition.recentDays || 0));
    const explicitSort = String(definition.sort || '');
    setRegistrySort(explicitSort && explicitSort !== 'relevance' ? explicitSort : 'newest');
    setRegistrySortManualForQuery(Boolean(registryQuery.trim() && explicitSort && explicitSort !== 'relevance'));
    setRegistryProjectFilterId(String(definition.project_id || definition.projectId || ''));
    setRegistryIncludeTags(new Set(Array.isArray(definition.includeTags) ? definition.includeTags : []));
    setRegistryExcludeTags(new Set(Array.isArray(definition.excludeTags) ? definition.excludeTags : []));
    setRegistryGroupSimilar(false);
    if(['none','source','folder','custom'].includes(definition.groupMode)) ((__gw_new) => (setRegistryGroupMode(__gw_new), __gw_new))(definition.groupMode);
    setSelectedRegistryAssetId('');
    setRegistryDetail(null);
    registrySelectedIds.clear();
    captureRegistrySessionSelection({force:true});
    setRegistryPageLoading(false);
    setRegistryNextOffset(0);
    setRegistryNextCursor('');
    setRegistryPageHasMore(false);
    setRegistryVirtualState({key:'', start:0, end:0, cols:1, totalHeight:0, rowTops:[], rowHeights:[], itemLayouts:[]});
    resetRegistryAssetStructures();
}
function beginRegistryBootstrapRequest(){
    const requestId = ((__gw_new) => (setRegistryRequestSeq(__gw_new), __gw_new))(registryRequestSeq + 1);
    abortRegistryAssetRequests();
    beginRegistryAssetRequest();
    registryAssetsQueryCache.clear();
    resetRegistryAssetStructures();
    // 【浏览预加载】筛选/排序/看板变更 = 新查询语义：取消未触发的空闲预取；
    // 已写入缓存的上面的 clear() 覆盖；进行中的预取响应由新鲜度检查丢弃，不会污染新查询。
    cancelRegistryPrefetchTimer();
    setRegistryLoadingValue(true);
    setRegistryPageLoading(false);
    setRegistryNextOffset(0);
    setRegistryNextCursor('');
    setRegistryPageHasMore(false);
    setRegistryVirtualState({key:'', start:0, end:0, cols:1, totalHeight:0, rowTops:[], rowHeights:[], itemLayouts:[]});
    return requestId;
}
async function applyRegistryIndexReconcile(job){
    // 增量更新：静默合并已显示素材的元数据并刷新 facet 统计；网格顺序与滚动位置保持不变
    const metadataChanged = await reconcileRegistryIndexChanges();
    await refreshRegistryFacetData();
    if(metadataChanged && (activeTab === 'registry' || assetBoardById(activeTab)?.system === false)){
        // 原地更新（如新增标签）不打乱顺序：仅同步当前 DOM 的轻量字段，不整树重建
        syncRegistryCardsInPlace();
    }
    finalizeRegistryIndexReconcileStatus(job);
}
async function refreshRegistryContentLabels(assetId){
    const id = String(assetId || '').trim();
    if(!id) return null;
    registryContentLabelBusyAssets.add(id);
    rerenderRegistryContentLabelViews();
    try {
        const data = await apiJsonResponse(
            assetManagerHttp.request(`/api/asset-registry/assets/${encodeURIComponent(id)}/content-labels`, {
                method: 'GET',
                credentials: 'same-origin',
            })
        );
        applyRegistryContentLabelsUpdate(id, data);
        registryContentLabelConflictByAsset.delete(id);
        setStatus(`已刷新内容标签（v${Number(data.version || 1)}）`);
        return data;
    } catch(error) {
        setStatus(error?.message || '刷新内容标签失败');
        return null;
    } finally {
        registryContentLabelBusyAssets.delete(id);
        rerenderRegistryContentLabelViews();
    }
}
async function submitRegistryContentLabels(assetId, labels=[], options={}){
    const id = String(assetId || '').trim();
    const entries = (Array.isArray(labels) ? labels : [])
        .map(entry => ({
            label: String(entry?.label || '').trim(),
            status: String(entry?.status || '').trim(),
        }))
        .filter(entry => entry.label && (entry.status === 'confirmed' || entry.status === 'rejected'));
    if(!id || !entries.length){
        setStatus('请输入至少一个有效内容标签');
        return false;
    }
    registryContentLabelBusyAssets.add(id);
    rerenderRegistryContentLabelViews();
    try {
        let asset = findRegistryAssetForContentLabels(id);
        let expectedVersion = Number(asset?.version);
        if(!Number.isSafeInteger(expectedVersion) || expectedVersion < 1){
            const latest = await apiJsonResponse(
                assetManagerHttp.request(`/api/asset-registry/assets/${encodeURIComponent(id)}/content-labels`, {
                    method: 'GET',
                    credentials: 'same-origin',
                })
            );
            applyRegistryContentLabelsUpdate(id, latest);
            expectedVersion = Number(latest?.version);
        }
        if(!Number.isSafeInteger(expectedVersion) || expectedVersion < 1){
            throw new Error('资产版本缺失，请刷新后重试');
        }
        const res = await assetManagerHttp.request(
            `/api/asset-registry/assets/${encodeURIComponent(id)}/content-labels`,
            {
                method: 'PUT',
                credentials: 'same-origin',
                headers: {'Content-Type': 'application/json'},
                body: JSON.stringify({
                    expected_version: expectedVersion,
                    labels: entries,
                }),
            }
        );
        const data = await res.json().catch(() => ({}));
        if(res.status === 401){
            window.dispatchEvent(new CustomEvent('asset-auth-needed'));
            throw new Error('需要登录后才能审校内容标签');
        }
        if(res.status === 409){
            const detail = data?.detail && typeof data.detail === 'object' ? data.detail : {};
            const currentVersion = Number(detail.current_version);
            const message = detail.message || '内容标签版本冲突，请先刷新最新版本后再重试';
            registryContentLabelConflictByAsset.set(id, {
                message,
                expectedVersion,
                currentVersion: Number.isSafeInteger(currentVersion) ? currentVersion : null,
            });
            setStatus(`${message}（409 版本冲突）`);
            return false;
        }
        if(!res.ok){
            const detail = data?.detail;
            const message = (typeof detail === 'object' ? detail?.message : detail) || data?.message || '更新内容标签失败';
            throw new Error(message);
        }
        applyRegistryContentLabelsUpdate(id, data);
        registryContentLabelConflictByAsset.delete(id);
        if(options.closeEditor) ((__gw_new) => (setRegistryContentLabelEditorAssetId(__gw_new), __gw_new))('');
        setStatus(options.statusMessage || '内容标签已更新');
        return true;
    } catch(error) {
        setStatus(error?.message || '更新内容标签失败');
        return false;
    } finally {
        registryContentLabelBusyAssets.delete(id);
        rerenderRegistryContentLabelViews();
    }
}
function finishRegistryAssetRequest(requestId, preserve, renderNow, resetScroll=false){
    if(requestId !== registryRequestSeq) return;
    setRegistryRequestAbortController(null); setRegistryLoadingValue(false); setRegistryVisibilityValidationPending(false); setRegistryWarmCacheVisible(false);
    setRegistryLoadingScopeKey(''); setRegistryLoadingFrameRendered('');
    if(preserve){ setRegistryPendingFolderTransition(null); syncRegistryFolderTransitionBusy(false); }
    if(renderNow) render({skipRegistryScrollRestore: Boolean(preserve || resetScroll)});
    if(!registryLoading) scheduleRegistryPrefetch();
}
function restoreRegistryFolderViewState(snapshot){
    if(!snapshot || typeof snapshot !== 'object') return;
    setActiveTabValue(snapshot.activeTab || 'registry');
    setAssetTreeTab(snapshot.assetTreeTab || 'system');
    setAssetTreeSelectedKey(snapshot.assetTreeSelectedKey || '');
    setRegistryNavFolder(cloneRegistryTransitionValue(snapshot.registryNavFolder || {rootId:'', path:''}));
    setBoardSourceSelection(cloneRegistryTransitionValue(snapshot.boardSourceSelection || {}));
    setBoardFolderSelection(cloneRegistryTransitionValue(snapshot.boardFolderSelection || {}));
    setRegistryProjectEntityFilter(cloneRegistryTransitionValue(snapshot.registryProjectEntityFilter));
    setRegistryProjectFilterId(snapshot.registryProjectFilterId || '');
    setActiveProjectId(snapshot.activeProjectId || '');
    setRegistryRackSnapshot(cloneRegistryTransitionValue(snapshot.registryRackSnapshot));
    applyRegistryFilterDefinition(snapshot.registryFilterDefinition || {});
    setRegistrySelectedIds(new Set(snapshot.registrySelectedIds || []));
    setSelectedRegistryAssetId(snapshot.selectedRegistryAssetId || '');
    setRegistryDetail(cloneRegistryTransitionValue(snapshot.registryDetail));
    savedScrollPositions.registry = Math.max(0, Number(snapshot.scrollTop) || 0);
}

export { applyRegistryFilterDefinition, applyRegistryIndexReconcile, applyRegistryStatusSnapshot };
export { beginRegistryBootstrapRequest, beginRegistryFolderTransitionView, finishRegistryAssetRequest };
export { markRegistryFirstScreenReady, maybeCheckpointSyncIndexStats, navigateProvenanceNode };
export { prepareRegistryWarmCacheFallback, refreshRegistryContentLabels, refreshScriptArchive };
export { rerenderRegistryContentLabelViews, resetRegistryAssetStructures, restoreRegistryFolderViewState };
export { runShotVectorJob, scheduleRegistryPrefetch, scheduleRegistryProjectCounts, submitRegistryContentLabels };
export { toggleCoverflowSpaceMedia, tryApplyRegistrySnapshot };
