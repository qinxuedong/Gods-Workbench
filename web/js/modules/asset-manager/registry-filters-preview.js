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
import {deferredDomainsGateOpen, gwCall} from './domain-gate.js';
import {startRegistryJxlProbeWait} from './image-codec-fallback.js';
import {reportRegistryBackgroundFailure} from './registry-filters-board.js';
import {getRegistryStatusInFlight, refreshRegistryAssetStructures} from './registry-filters-facet.js';
import {applyRegistryStatusSnapshot, beginRegistryBootstrapRequest, beginRegistryFolderTransitionView, finishRegistryAssetRequest, prepareRegistryWarmCacheFallback, resetRegistryAssetStructures, restoreRegistryFolderViewState, scheduleRegistryPrefetch, scheduleRegistryProjectCounts} from './registry-filters-filter.js';
import {awaitRegistryBootstrapAssets, isRegistryAbortError, trackRegistryBootstrapSettled} from './registry-filters-folder.js';
import {abortRegistryAssetRequests, beginRegistryAssetRequest, setRegistryAssetCache} from './registry-filters-group.js';
import {syncRegistryVaultFooter} from './registry-filters-rack.js';
import {renderBoardNavigation} from './registry-filters-source.js';
import {registryDirectoryScopeSignature} from './registry-filters-structure.js';
import {apiJsonResponse} from './registry-filters-tree.js';
import {render} from './registry-filters-virtual.js';
import {applyRegistryAssetResponse, markedOverviewMarkup, registryAssetPageCacheEntry, registryCacheRevision, resetRegistryScroll} from './registry-filters.js';
import {syncRegistryPreviewScope} from './registry-grid-folder.js';
import {explicitRegistryProjectContext, registryPendingNewItems, registryProjectAssetCounts, registryStatusMergeBudget} from './registry-helpers.js';
import {withRegistryPreviewInteraction} from './registry-selection-board.js';
import {registryQueryString, syncRegistryFolderTransitionBusy, validateCachedRegistryAssets} from './registry-selection.js';
import {assetBoardById, invalidateRegistryAssetCache, root, saveRegistrySnapshot} from './registry-session.js';
import {registryAssets, registryRequestSeq, registryStatus, setRegistryAssets, setRegistryPageLoading, setRegistryPresets, setRegistryRequestSeq} from './registry-state-group.js';
import {activeProjectId, activeTab, projects, registryRequestAbortController, registryStructureBootstrapPromise, registryVisibilityValidationPending, setActiveProjectId, setProjects, setRegistryBootstrapCompleted, setRegistryFacets, setRegistryLoadError, setRegistryNextCursor, setRegistryNextOffset, setRegistryPageHasMore, setRegistryPendingNewIds, setRegistryPendingVanishedIds, setRegistryReconcilePageIds, setRegistryRequestAbortController, setRegistryStructureBootstrapPromise, setRegistryVisibilityValidationPending, setRegistryWarmCacheVisible} from './registry-state-structure.js';
import {registryDirectoryScopeSettled, registryLoading, registryPendingFolderTransition, registryRefreshAfterCurrent, setRegistryDirectoryScopeSettled, setRegistryLoadingFrameRendered, setRegistryLoadingScopeKey, setRegistryLoadingValue, setRegistryPendingFolderTransition, setRegistryRefreshAfterCurrent} from './registry-state.js';
import {prepareRegistryAssetsRequestContext} from './registry-tree-structure.js';
import {renderAssetTreeBreadcrumb} from './registry-tree.js';

function rollbackRegistryFolderTransition(requestId, queryKey, previousView, preserve){
    if(requestId !== registryRequestSeq || !preserve) return;
    const pending = registryPendingFolderTransition;
    if(pending?.requestId === requestId && pending.targetActiveTab === activeTab && registryQueryString() === queryKey) restoreRegistryFolderViewState(previousView);
    setRegistryPendingFolderTransition(null);
}
function refreshRegistryAssets(renderNow=true, options={}){
    const request = () => trackRegistryBootstrapSettled(refreshRegistryAssetsRequest(renderNow, options));
    return typeof withRegistryPreviewInteraction === 'function'
        ? withRegistryPreviewInteraction(request)
        : request();
}
async function refreshRegistryAssetsRequest(renderNow=true, options={}){
    const {requestOptions, reuseCache, invalidateCache, queryKey, warmCache, previousView, onCommit, preserveCommittedView, loadingSameScope, resetScroll} = prepareRegistryAssetsRequestContext(options);
    if(warmCache) return applyCachedRegistryAssetPage(queryKey, warmCache, requestOptions, renderNow);
    const requestId = ((__gw_new) => (setRegistryRequestSeq(__gw_new), __gw_new))(registryRequestSeq + 1); setRegistryLoadError('');
    syncRegistryPreviewScope(queryKey);
    abortRegistryAssetRequests();
    const signal = beginRegistryAssetRequest();
    setRegistryLoadingValue(true); setRegistryVisibilityValidationPending(reuseCache && !warmCache);
    setRegistryRefreshAfterCurrent(false);
    setRegistryPageLoading(false);
    setRegistryNextOffset(0);
    setRegistryNextCursor('');
    setRegistryPageHasMore(false); if(resetScroll) resetRegistryScroll({clearVirtualCache:true});
    if(invalidateCache) invalidateRegistryAssetCache('refresh');
    if(!preserveCommittedView) resetRegistryAssetStructures();
    // 筛选/排序变化后目录索引需要按新结果重算；但根作用域没变时（切文件夹、改搜索词、
    // 换分类）目录计数不会变，重置只会白白重拉一次 /folders 并多触发一次整页渲染。
    const directorySignature = registryDirectoryScopeSignature();
    if(directorySignature !== registryDirectoryScopeSettled){
        setRegistryDirectoryScopeSettled(directorySignature);
        gwCall('settings', 'resetAssetRackDirectoryIndex');
    }
    // 【审核 N1 加固】筛选/查询变化后旧对账跟踪页失效，避免跨筛选误删增量对账条目
    setRegistryReconcilePageIds(new Set());
    setRegistryPendingNewIds(new Set());
    setRegistryPendingVanishedIds(new Set());
    registryPendingNewItems.clear();
    setRegistryLoadingScopeKey(queryKey);
    beginRegistryFolderTransitionView(requestId, queryKey, previousView, onCommit, preserveCommittedView, renderNow, loadingSameScope, resetScroll);
    // 引导与切目录共享单航班；后台结果只允许当前请求代际合并。
    const statusRequest = getRegistryStatusInFlight()
        .then(statusData => applyRegistryStatusForRequest(statusData, requestId, queryKey))
        .catch(() => null);
    let folderDataApplied = false;
    try {
        let data = reuseCache ? await validateCachedRegistryAssets(queryKey, requestId, statusRequest) : null;
        if(requestId !== registryRequestSeq) return;
        if(!data){
            if(!preserveCommittedView) prepareRegistryWarmCacheFallback(reuseCache, renderNow);
            data = await apiJsonResponse(assetManagerApi.getRegistryAssets(queryKey, signal ? {signal} : {}));
            if(requestId !== registryRequestSeq) return;
        }
        if(requestId !== registryRequestSeq) return;
        if(preserveCommittedView && registryQueryString() !== queryKey) return;
        setRegistryAssetCache(queryKey, registryAssetPageCacheEntry(data));
        if(preserveCommittedView) resetRegistryAssetStructures();
        applyRegistryAssetResponse(data);
        // Establish the first visible-page baseline so the next incremental
        // poll can report assets that disappeared after initial load.
        setRegistryReconcilePageIds(new Set(registryAssets.map(item => item.id)));
        if(preserveCommittedView){ folderDataApplied = true; onCommit?.(); } else {
            await refreshRegistryAssetStructures({requestId});
            if(requestId !== registryRequestSeq) return;
            await Promise.race([statusRequest, registryStatusMergeBudget()]);
            if(requestId !== registryRequestSeq) return;
        }
        scheduleRegistryProjectCounts();
    } catch(err) {
        rollbackRegistryFolderTransition(requestId, queryKey, previousView, preserveCommittedView);
        if(isRegistryAbortError(err)) return;
        if(requestId === registryRequestSeq && !preserveCommittedView){ if(registryVisibilityValidationPending || resetScroll) ((__gw_new) => (setRegistryAssets(__gw_new), __gw_new))([]); if(resetScroll || !registryAssets.length) ((__gw_new) => (setRegistryLoadError(__gw_new), __gw_new))(err?.message || '资产列表加载失败'); }
        throw err;
    } finally {
        finishRegistryAssetRequest(requestId, preserveCommittedView, renderNow, resetScroll);
    }
    finishRegistryAssetRequestPost(requestId, queryKey, folderDataApplied);
}
function applyRegistryStatusForRequest(statusData, requestId, queryKey){
    if(!statusData || requestId !== registryRequestSeq || registryQueryString() !== queryKey) return;
    const hadKnownStatus = registryStatus?.ready === true || Number(registryStatus?.revision || 0) > 0;
    const previousRevision = registryCacheRevision();
    applyRegistryStatusSnapshot(statusData);
    if(previousRevision !== registryCacheRevision()){
        invalidateRegistryAssetCache('status-revision-changed');
        if(!hadKnownStatus) return;
        if(registryLoading){
            setRegistryRefreshAfterCurrent(true);
        } else {
            const refreshRequest = refreshRegistryAssets(false, {invalidateCache:true});
            const refreshRequestId = registryRequestSeq;
            void refreshRequest.then(() => {
                if(registryQueryString() === queryKey) render();
            }).catch(error => reportRegistryBackgroundFailure('版本变化后的目录刷新', error, refreshRequestId, queryKey));
        }
    }
}
function applyCachedRegistryAssetPage(queryKey, cached, options, renderNow){
    const onCommit = options?.folderTransition?.onCommit || registryPendingFolderTransition?.onCommit;
    const skipRegistryScrollRestore = Boolean(options?.resetScroll || options?.folderTransition || registryPendingFolderTransition);
    const requestId = ((__gw_new) => (setRegistryRequestSeq(__gw_new), __gw_new))(registryRequestSeq + 1);
    setRegistryLoadError('');
    if(options?.resetScroll) resetRegistryScroll({clearVirtualCache:true});
    syncRegistryPreviewScope(queryKey); abortRegistryAssetRequests(); setRegistryRequestAbortController(null);
    setRegistryPendingFolderTransition(null); setRegistryRefreshAfterCurrent(false); setRegistryLoadingValue(false);
    setRegistryVisibilityValidationPending(false); setRegistryWarmCacheVisible(false);
    setRegistryLoadingScopeKey(''); setRegistryLoadingFrameRendered(''); setRegistryPageLoading(false);
    setRegistryNextOffset(0); setRegistryNextCursor(''); setRegistryPageHasMore(false);
    resetRegistryAssetStructures(); applyRegistryAssetResponse(cached); syncRegistryFolderTransitionBusy(false);
    onCommit?.(); setRegistryReconcilePageIds(new Set(registryAssets.map(item => item.id)));
    if(renderNow) render({skipRegistryScrollRestore});
    void getRegistryStatusInFlight().then(statusData => applyRegistryStatusForRequest(statusData, requestId, queryKey)).catch(
        error => reportRegistryBackgroundFailure('缓存命中后的状态校对', error, requestId, queryKey),
    );
    void refreshRegistryAssetStructures({requestId}).then(changed => { if(changed && requestId === registryRequestSeq && registryQueryString() === queryKey) render(); });
    if(requestId === registryRequestSeq) scheduleRegistryPrefetch();
}
function finishRegistryAssetRequestPost(requestId, queryKey, folderDataApplied){
    if(requestId !== registryRequestSeq) return;
    if(registryRefreshAfterCurrent){
        setRegistryRefreshAfterCurrent(false);
        const refreshKey = registryQueryString();
        const refreshRequest = refreshRegistryAssets(false, {invalidateCache:true});
        const refreshRequestId = registryRequestSeq;
        void refreshRequest.then(() => { if(registryQueryString() === refreshKey) render(); }).catch(
            error => reportRegistryBackgroundFailure('强制目录刷新', error, refreshRequestId, refreshKey),
        );
    }
    if(folderDataApplied) void refreshRegistryAssetStructures({requestId}).then(changed => { if(changed && requestId === registryRequestSeq && registryQueryString() === queryKey) render(); });
}
async function loadRegistryBootstrap(requestId=beginRegistryBootstrapRequest()){
    const queryKey = registryQueryString(), jxlReady = startRegistryJxlProbeWait();
    const signal = registryRequestAbortController?.signal;
    const assetRequest = apiJsonResponse(assetManagerApi.getRegistryAssets(queryKey, signal ? {signal} : {}));
    let secondaryRequest = null;
    try {
        const assetData = await awaitRegistryBootstrapAssets(assetRequest, jxlReady);
        if(requestId !== registryRequestSeq) return false;
        setRegistryAssetCache(queryKey, registryAssetPageCacheEntry(assetData));
        const prevAssetFingerprint = registryAssets.map(a => `${a.id}:${a.updated_at || a.modified_at || 0}:${a.root_availability || ''}`).join(',');
        applyRegistryAssetResponse(assetData);

        // registryLoading 一并落下，翻页与回显才有「已加载」的准确口径。
        setRegistryRequestAbortController(null);
        setRegistryLoadingValue(false);
        const newAssetFingerprint = registryAssets.map(a => `${a.id}:${a.updated_at || a.modified_at || 0}:${a.root_availability || ''}`).join(',');
        const hasMountedCards = Boolean(root.querySelector('.registry-card'));
        const assetsChanged = prevAssetFingerprint !== newAssetFingerprint || !hasMountedCards;
        if(assetsChanged && (activeTab === 'registry' || assetBoardById(activeTab)?.system === false)){
            render();
        } else {
            syncRegistryVaultFooter();
        }
        saveRegistrySnapshot();
        // 【浏览预加载】首屏应用完成后的空闲时机预取下一页数据（只进缓存，不改游标）
        scheduleRegistryPrefetch(); const statusRequest = getRegistryStatusInFlight(() => assetManagerApi.getRegistryStatus()).catch(() => null);

        // 到达后若卡组构成变了再同步一次（render 自带滚动位置保存与还原）。
        const structureRequest = refreshRegistryAssetStructures({requestId});
        setRegistryStructureBootstrapPromise(structureRequest);
        const structuresChanged = await structureRequest;
        if(registryStructureBootstrapPromise === structureRequest) ((__gw_new) => (setRegistryStructureBootstrapPromise(__gw_new), __gw_new))(null);
        if(requestId !== registryRequestSeq) return false;
        if(structuresChanged && (activeTab === 'registry' || assetBoardById(activeTab)?.system === false)) render();
        // 【优化】次要数据并行请求，无需 500ms 强制延时
        secondaryRequest = Promise.all([
            apiJsonResponse(assetManagerApi.getRegistryFacets()),
            statusRequest,
            apiJsonResponse(assetManagerApi.getRegistryPresets()).catch(() => ({presets:[]})),
            apiJsonResponse(assetManagerApi.getRegistryProjects()).catch(() => ({projects:[]})),
        ]);
        const [facets, statusData, presetData, projectData] = await secondaryRequest;
        if(requestId !== registryRequestSeq) return false;
        setRegistryFacets({
            kinds:Array.isArray(facets.kinds) ? facets.kinds : [],
            categories:Array.isArray(facets.categories) ? facets.categories : [],
            tags:Array.isArray(facets.tags) ? facets.tags : [],
            collections:Array.isArray(facets.collections) ? facets.collections : [],
            roots:Array.isArray(facets.roots) ? facets.roots : [],
        });
        if(statusData && typeof statusData === 'object') applyRegistryStatusForRequest(statusData, requestId, queryKey);
        setRegistryPresets(Array.isArray(presetData.presets) ? presetData.presets : []);
        // 契约对齐：项目中心 API 的稳定实体 ID 字段为 project_id（见 docs/contracts/PROJECTS-HUB-INTERFACE-CATALOG.yaml，
        // 黄金夹具 docs/fixtures/projects-hub-list-active.json 不含 id）；归一化为内部 id，
        // 否则 activeProjectId 为 undefined、项目看板不加载、项目按钮 data-project 为空。
        setProjects((Array.isArray(projectData.projects) ? projectData.projects : [])
            .map(item => ({...item, id:item.id || item.project_id})));
        for(const proj of projects){
            if(typeof proj.asset_count === 'number'){
                registryProjectAssetCounts.set(proj.id, proj.asset_count);
            }
        }
        scheduleRegistryProjectCounts();
        if(explicitRegistryProjectContext && !projects.some(item => item.id === activeProjectId)){
            const error = new Error('项目不存在或无权访问');
            error.status = 404;
            error.code = 'PROJECT_NOT_FOUND';
            error.detail = {code:error.code, message:error.message};
            throw error;
        }
        if(!activeProjectId && projects.length) ((__gw_new) => (setActiveProjectId(__gw_new), __gw_new))(projects[0].id);
        if(activeProjectId){

            // await 会把首卡一起拖住（死锁）。闸门已开（后续刷新/切换）时保持原有 await 语义。
            const boardLoad = gwCall('organize', 'loadProjectBoard', activeProjectId, false);
            if(deferredDomainsGateOpen()) await boardLoad;
        }
        if(requestId !== registryRequestSeq) return false;
        if(activeTab === 'registry' || assetBoardById(activeTab)?.system === false){
            if(!root.querySelector('.registry-card')){
                render();
            } else {
                renderBoardNavigation();
                renderAssetTreeBreadcrumb();
                syncRegistryVaultFooter();

                // 分类计数与「资产总量」扣除 LUT 的口径都要等这一轮才算得对（否则永远停在未扣 LUT 的旧值）。

                // 注意容器类名是 .registry-overview-shell（renderRegistryOverview 的输出根），不是 .registry-overview。
                const overview = root.querySelector('.registry-overview-shell');
                if(overview){

                    // 否则判等永远不成立，facets 每到达一次都会整节点替换并丢掉顶栏标记。
                    const overviewMarkup = markedOverviewMarkup();
                    if(overview.outerHTML !== overviewMarkup) overview.outerHTML = overviewMarkup;
                }
            }
        }
        setRegistryBootstrapCompleted(true); // 引导完成，后续 asset-sync 走轻量增量而非重复引导
        saveRegistrySnapshot();
        return true;
    } catch(err) {
        if(secondaryRequest) void secondaryRequest.catch(() => {});
        if(requestId === registryRequestSeq) ((__gw_new) => (setRegistryLoadingValue(__gw_new), __gw_new))(false);
        if(requestId === registryRequestSeq) ((__gw_new) => (setRegistryRequestAbortController(__gw_new), __gw_new))(null);
        if(requestId === registryRequestSeq && isRegistryAbortError(err)) return false;
        throw err;
    }
}

export { applyRegistryStatusForRequest, loadRegistryBootstrap, refreshRegistryAssets };
