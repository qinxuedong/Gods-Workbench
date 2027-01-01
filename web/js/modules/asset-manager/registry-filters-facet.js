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

import apiClient from '../../core/api-client.js';
import assetAuthApi from '../asset-auth/api.js';
import assetManagerApi from './api.js';
import {gwCall} from './domain-gate.js';
import {AssetRegistryDefaultEntityTypes, REGISTRY_STRUCTURE_QUERY_CHUNK_SIZE} from './registry-constants.js';
import {registryHasMoreAssets} from './registry-filters-folder.js';
import {normalizeRegistryAsset, setRegistryAssetCache} from './registry-filters-group.js';
import {scheduleAssetTouchbarReport} from './registry-filters-query.js';
import {registryStructureIsRenderable} from './registry-filters-rack.js';
import {setWorkspaceTaskContext} from './registry-filters-source.js';
import {normalizeRegistryAssetStructure} from './registry-filters-structure.js';
import {apiJsonResponse, setStatus, syncRegistryStatsUI} from './registry-filters-tree.js';
import {registryAssetPageCacheEntry, registryTotalFromResponse} from './registry-filters.js';
import {isRegistryStructureActiveAsset} from './registry-grid-folder.js';
import {registryStructurePresentationKey} from './registry-grid-group.js';
import {registryPreviewRecordVersion} from './registry-grid.js';
import {registryPreviewImageCache} from './registry-helpers.js';
import {registryQueryString} from './registry-selection.js';
import {acceptRegistryStorageRevision, assetBoardById, invalidateRegistryAssetCache, readRegistrySessionPrincipalProbe, registryAssetsQueryCache, registrySessionPrincipal, registrySessionResponseIsDefinitivelyInvalid, registrySessionSnapshot, root} from './registry-session.js';
import {detailViewerState, registryAssets, registryPageLoading, registryRequestSeq, registryStatus, registryTotal, selectedRegistryAssetId, setRegistryAssets, setRegistryDetail, setRegistryStatus, setSelectedProjectEntityId, setSelectedRegistryAssetId} from './registry-state-group.js';
import {activeProjectId, activeTab, projects, registryAssetStructures, registryFacetRefreshGeneration, registryFacets, registryNextCursor, registryNextOffset, registryPageHasMore, registryPrefetchAbortController, registryPrefetchInFlight, registrySelectedIds, registrySessionGeneration, setProjects, setRegistryAssetStructures, setRegistryFacetRefreshGeneration, setRegistryFacets, setRegistryNextCursor, setRegistryNextOffset, setRegistryPageHasMore, setRegistryPrefetchAbortController, setRegistryPrefetchInFlight, setRegistryPrefetchPromise, setRegistryPrincipal, setRegistrySelectedIds, setRegistrySessionNeedsRender} from './registry-state-structure.js';
import {projectBoard, registryAssetStructureRequestSeq, registryLoading, registrySessionStorageRevision, registryStatusRequestInFlight, setRegistryAssetStructureRequestSeq, setRegistryAssetStructuresRevision, setRegistryPrefetchQueryKey, setRegistryPrincipalLoading, setRegistryStatusRequestInFlight} from './registry-state.js';

async function loadRegistryPrincipal(){
    setRegistryPrincipalLoading(true);
    scheduleAssetTouchbarReport();
    try {
        const status = await apiJsonResponse(assetAuthApi.getStatus());
        setRegistryPrincipal(status?.principal && typeof status.principal === 'object'
            ? status.principal
            : null);
    } catch(_) {
        setRegistryPrincipal(null);
    } finally {
        setRegistryPrincipalLoading(false);
        scheduleAssetTouchbarReport();
    }
}
async function refreshRegistryAssetStructures({
    requestId=registryRequestSeq,
    assetIds=registryAssets.filter(isRegistryStructureActiveAsset).map(item => item.id),
    replace=true,
}={}){
    const eligibleAssetIds = new Set(
        registryAssets
            .filter(isRegistryStructureActiveAsset)
            .map(item => String(item?.id || '').trim())
            .filter(Boolean),
    );
    const ids = [...new Set((assetIds || [])
        .map(value => String(value || '').trim())
        .filter(value => value && eligibleAssetIds.has(value)))];
    const sequence = ((__gw_new) => (setRegistryAssetStructureRequestSeq(__gw_new), __gw_new))(registryAssetStructureRequestSeq + 1);
    if(!ids.length){
        const changed = replace && registryAssetStructures.size > 0;
        if(replace){
            registryAssetStructures.clear();
        }
        return changed;
    }
    if(typeof assetManagerApi.listAssetStructures !== 'function') return false;
    const before = registryStructurePresentationKey(registryAssetStructures);
    try {
        const pages = [];
        for(let index=0; index<ids.length; index+=REGISTRY_STRUCTURE_QUERY_CHUNK_SIZE){
            const page = await apiJsonResponse(assetManagerApi.listAssetStructures(
                ids.slice(index, index + REGISTRY_STRUCTURE_QUERY_CHUNK_SIZE)
            ));
            if(sequence !== registryAssetStructureRequestSeq || requestId !== registryRequestSeq) return false;
            pages.push(page);
        }
        const latestRevision = Number(pages[pages.length - 1]?.revision);
        if(Number.isFinite(latestRevision) && latestRevision >= 1) ((__gw_new) => (setRegistryAssetStructuresRevision(__gw_new), __gw_new))(latestRevision);
        const requestedIds = new Set(ids);
        const next = replace ? new Map() : new Map(registryAssetStructures);
        if(!replace){
            // The list endpoint is authoritative for every requested member.
            // Drop any previous projection it no longer returns before merging
            // the current response, while keeping unrelated loaded pages intact.
            [...next.entries()].forEach(([structureId, structure]) => {
                if((structure?.members || []).some(member => requestedIds.has(member.asset_id))){
                    next.delete(structureId);
                }
            });
        }
        pages.flatMap(page => Array.isArray(page?.items) ? page.items : []).forEach(value => {
            const structure = normalizeRegistryAssetStructure(value);
            if(registryStructureIsRenderable(structure)) next.set(structure.id, structure);
        });
        setRegistryAssetStructures(next);
        return before !== registryStructurePresentationKey(next);
    } catch(err) {
        if(sequence === registryAssetStructureRequestSeq && requestId === registryRequestSeq) setStatus(err.message || '合并结构读取失败');
        return false;
    }
}
function prefetchRegistryNextPage(){
    if(registryPrefetchInFlight || registryLoading || registryPageLoading || !registryHasMoreAssets()) return;
    if(document.hidden) return;
    if(activeTab !== 'registry' && assetBoardById(activeTab)?.system !== false) return;
    const offset = registryNextOffset;
    const cursor = registryNextCursor;
    if(!Number.isFinite(offset) || offset < 0) return;
    const queryKey = registryQueryString({offset,cursor});
    if(registryAssetsQueryCache.has(queryKey)) return; // 已预取过，无需重复
    setRegistryPrefetchInFlight(true);
    setRegistryPrefetchQueryKey(queryKey);
    const requestEpoch = registryRequestSeq;
    setRegistryPrefetchAbortController(typeof AbortController === 'function' ? new AbortController() : null);
    const signal = registryPrefetchAbortController?.signal;
    setRegistryPrefetchPromise(apiJsonResponse(assetManagerApi.getRegistryAssets(queryKey, signal ? {signal} : {}))
        .then(data => {
            if(requestEpoch === registryRequestSeq) setRegistryAssetCache(queryKey, registryAssetPageCacheEntry(data));
        })
        .catch(() => {})
        .finally(() => {
            setRegistryPrefetchInFlight(false);
            setRegistryPrefetchPromise(null);
            setRegistryPrefetchQueryKey('');
            setRegistryPrefetchAbortController(null);
        }));
}
async function refreshRegistryFacetData(options={}){

    // 覆盖新 facets（登记后连续刷新场景）。
    const generation = ((__gw_new) => (setRegistryFacetRefreshGeneration(__gw_new), __gw_new))(registryFacetRefreshGeneration + 1);
    const facets = await apiJsonResponse(assetManagerApi.getRegistryFacets({signal:options.signal})).catch(error => {
        if(options.strict) throw error;
        return null;
    });
    if(!facets) return;
    if(generation !== registryFacetRefreshGeneration) return;
    if(options.signal?.aborted) return;
    setRegistryFacets({
        kinds:Array.isArray(facets.kinds) ? facets.kinds : registryFacets.kinds,
        categories:Array.isArray(facets.categories) ? facets.categories : registryFacets.categories,
        tags:Array.isArray(facets.tags) ? facets.tags : registryFacets.tags,
        collections:Array.isArray(facets.collections) ? facets.collections : registryFacets.collections,
        roots:Array.isArray(facets.roots) ? facets.roots : registryFacets.roots,
    }); if(typeof syncRegistryStatsUI === 'function') syncRegistryStatsUI();
}
async function waitForShotVectorJob(jobId, sourceName){
    if(!jobId) return null;
    const deadline = Date.now() + 120000;
    while(Date.now() < deadline){
        try {
            const data = await apiJsonResponse(assetManagerApi.getWorkspaceJob(jobId));
            const job = data?.job || {};
            setWorkspaceTaskContext(job);
            if(job.status === 'succeeded'){
                const result = job.result || {};
                const totalAssets = Number(result.assets || 0);
                setStatus(`“${sourceName}”视觉向量补跑完成：图片 ${Number(result.images || 0)} 张、镜头 ${Number(result.shots || 0)} 个、${Number(result.frames || 0)} 帧（共处理 ${totalAssets} 项素材）${result.failed ? `，${Number(result.failed)} 项失败` : ''}`);
                return job;
            }
            if(['failed','cancelled','interrupted'].includes(job.status)){
                setStatus(`“${sourceName}”视觉向量补跑失败：${job.error_code || job.status}`);
                return job;
            }
            setStatus(`“${sourceName}”${job.progress?.phase === 'queued' ? '等待补跑' : '正在补跑视觉向量'}… 已处理 ${Number(job.progress?.scanned || 0)} 项`);
        } catch(_) {}
        await new Promise(resolve => setTimeout(resolve, 500));
    }
    setStatus(`“${sourceName}”视觉向量补跑仍在后台运行，可稍后刷新查看`);
    return null;
}
async function addRegistryProjectEntity(){
    if(!activeProjectId || !projectBoard?.project) return;
    const types = projectBoard.project.template?.entity_types || AssetRegistryDefaultEntityTypes;
    const typeHint = types.map(item => `${item.id}=${item.name}`).join('，');
    const entityType = String(window.prompt(`条目类型：${typeHint}`, types[0]?.id || 'task') || '').trim();
    if(!types.some(item => item.id === entityType)){ setStatus('请选择模板中已有的条目类型'); return; }
    const name = String(window.prompt('条目名称', '新条目') || '').trim();
    if(!name) return;
    const code = String(window.prompt('编号（可选）', '') || '').trim();
    const data = await apiJsonResponse(assetManagerApi.createRegistryProjectEntity(activeProjectId, {entity_type:entityType,name,code}));
    setSelectedProjectEntityId(data.entity?.id || '');
    await gwCall('organize', 'loadProjectBoard', activeProjectId);
}
async function editRegistryProjectTemplate(){
    const project = projectBoard?.project;
    if(!project) return;
    const raw = window.prompt('编辑项目模板 JSON（entity_types / gates）', JSON.stringify(project.template || {}, null, 2));
    if(raw === null) return;
    let template;
    try { template = JSON.parse(raw); }
    catch(_){ setStatus('模板 JSON 格式错误'); return; }
    const data = await apiJsonResponse(assetManagerApi.updateRegistryProject(project.id, {template}));
    if(data.project) ((__gw_new) => (setProjects(__gw_new), __gw_new))(projects.map(item => item.id === data.project.id ? data.project : item));
    await gwCall('organize', 'loadProjectBoard', project.id);
}
async function cycleRegistryProjectGate(id, status){
    const order = ['pending','in_progress','approved','blocked'];
    const next = order[(order.indexOf(status) + 1) % order.length];
    await apiJsonResponse(assetManagerApi.updateRegistryProjectGate(id, {status:next}));
    await gwCall('organize', 'loadProjectBoard', activeProjectId);
}
async function cycleRegistryProjectEntity(id, status){
    const order = ['pending','in_progress','approved','blocked'];
    const next = order[(order.indexOf(status) + 1) % order.length];
    await apiJsonResponse(assetManagerApi.updateRegistryProjectEntity(id, {status:next}));
    await gwCall('organize', 'loadProjectBoard', activeProjectId);
}
function getRegistryStatusInFlight(createRequest=() => assetManagerApi.getRegistryStatus()){
    if(!registryStatusRequestInFlight){
        const request = Promise.resolve().then(() => apiJsonResponse(createRequest()));
        setRegistryStatusRequestInFlight(request);
        request.then(
            () => { if(registryStatusRequestInFlight === request) ((__gw_new) => (setRegistryStatusRequestInFlight(__gw_new), __gw_new))(null); },
            () => { if(registryStatusRequestInFlight === request) ((__gw_new) => (setRegistryStatusRequestInFlight(__gw_new), __gw_new))(null); },
        );
    }
    return registryStatusRequestInFlight;
}
async function validateRegistrySession(generation){
    try {
        const [initialPrincipal, principalProbe] = await Promise.all([registrySessionPrincipal, readRegistrySessionPrincipalProbe()]);
        if(generation !== registrySessionGeneration) return null;
        if(principalProbe.state === 'invalid') return false;
        if(principalProbe.state !== 'valid') return null;
        const principal = principalProbe.principal;
        if(!initialPrincipal || principal !== initialPrincipal) return false;
        if(activeTab !== 'registry' && assetBoardById(activeTab)?.system !== false) return null;
        const snapshot = await registrySessionSnapshot();
        if(snapshot.state === 'invalid') return false;
        if(snapshot.state !== 'valid') return null;
        const expected = registryAssets.map(item => ({id:String(item.id || ''), version:registryPreviewRecordVersion(item), url:String(item.url || '')}));
        const expectedIds = new Set(expected.map(item => item.id).filter(Boolean));
        const previouslyComplete = expected.length > 0 && !registryPageHasMore;
        const received = [];
        const receivedIds = new Set();
        let offset = 0;
        let pageData = null;
        let tailPageFetched = false;
        while(true){
            const query = registryQueryString({offset});
            let response;
            try { response = await apiClient.fetch(`/api/asset-registry/assets?${query}`, {credentials:'same-origin', cache:'no-store'}); }
            catch(_) { return null; }
            if(registrySessionResponseIsDefinitivelyInvalid(response)) return false;
            if(!response.ok) return null;
            let data;
            try { data = await response.json(); } catch(_) { return null; }
            if(generation !== registrySessionGeneration) return null;
            pageData = data;
            const items = Array.isArray(data.items) ? data.items.map(normalizeRegistryAsset) : [];
            if(!items.length) break;
            items.forEach(item => {
                const id = String(item.id || '');
                if(!id || receivedIds.has(id)) return;
                receivedIds.add(id);
                received.push(item);
            });
            const rawNext = data.next_offset;
            const parsedNext = rawNext == null ? Number.NaN : Number(rawNext);
            const next = Number.isFinite(parsedNext) && parsedNext > offset ? parsedNext : offset + items.length;
            const hasMore = typeof data.has_more === 'boolean' ? data.has_more
                : (rawNext != null && Number.isFinite(parsedNext) && parsedNext > offset);
            const foundExpected = [...expectedIds].every(id => receivedIds.has(id));
            if(foundExpected){
                if(previouslyComplete && hasMore && !tailPageFetched && next > offset){
                    tailPageFetched = true;
                    offset = next;
                    continue;
                }
                break;
            }
            if(!hasMore || next <= offset) break;
            offset = next;
        }
        const freshById = new Map(received.map(item => [String(item.id || ''), item]));
        const freshStructures = new Map();
        let structureRevision = null;
        const structureAssetIds = received.filter(isRegistryStructureActiveAsset).map(item => item.id);
        for(let index=0; index<structureAssetIds.length; index+=REGISTRY_STRUCTURE_QUERY_CHUNK_SIZE){
            const page = await apiJsonResponse(assetManagerApi.listAssetStructures(structureAssetIds.slice(index, index+REGISTRY_STRUCTURE_QUERY_CHUNK_SIZE)));
            if(generation !== registrySessionGeneration) return null;
            if(page.revision == null || (structureRevision !== null && structureRevision !== page.revision)) return null;
            structureRevision = page.revision;
            (Array.isArray(page.items) ? page.items : []).forEach(value => {
                const structure = normalizeRegistryAssetStructure(value);
                if(registryStructureIsRenderable(structure) && structure.members.every(member => freshById.has(member.asset_id))) freshStructures.set(structure.id, structure);
            });
        }
        const latestSnapshot = await registrySessionSnapshot();
        if(latestSnapshot.state === 'invalid') return false;
        if(latestSnapshot.state !== 'valid') return null;
        const latestPrincipal = await readRegistrySessionPrincipalProbe();
        if(latestPrincipal.state === 'invalid') return false;
        if(latestPrincipal.state !== 'valid' || generation !== registrySessionGeneration) return null;
        if(principal !== latestPrincipal.principal) return false;
        if(snapshot.key !== latestSnapshot.key) return null;
        const storageRevisionChanged = snapshot.storageRevision !== registrySessionStorageRevision;
        const registryRevisionChanged = snapshot.registryRevision !== String(registryStatus?.revision ?? '');
        acceptRegistryStorageRevision(snapshot.storageRevision, {invalidateCache:false});
        if(registryRevisionChanged) ((__gw_new) => (setRegistryStatus(__gw_new), __gw_new))({...registryStatus, revision:Number.isFinite(Number(snapshot.registryRevision)) ? Number(snapshot.registryRevision) : snapshot.registryRevision});
        if(storageRevisionChanged || registryRevisionChanged) invalidateRegistryAssetCache('session-revision');
        const changed = new Set();
        const expectedById = new Map(expected.map(item => [item.id, item]));
        expected.forEach(item => {
            const fresh = freshById.get(item.id);
            if(!fresh || !item.id){ changed.add(item.id); return; }
            const same = item.version && item.version === registryPreviewRecordVersion(fresh) && item.url === String(fresh.url || '');
            if(!same) changed.add(item.id);
        });
        const retained = received;
        retained.forEach(item => {
            const id = String(item.id || '');
            const previous = expectedById.get(id);
            if(!previous){ changed.add(id); return; }
            if(!previous.version || previous.version !== registryPreviewRecordVersion(item) || previous.url !== String(item.url || '')) changed.add(id);
        });
        const structuresChanged = registryStructurePresentationKey(registryAssetStructures) !== registryStructurePresentationKey(freshStructures);
        const previousOrder = expected.map(item => item.id).join('\u0000');
        const nextOrder = retained.map(item => String(item.id || '')).join('\u0000');
        const listOrderChanged = previousOrder !== nextOrder;
        const detailItems = detailViewerState.open && detailViewerState.source === 'registry'
            ? [...(detailViewerState.items || []), ...(detailViewerState.mediaCanvasItems || [])] : [];
        const detailUnsafe = detailItems.some(item => {
            const id = String(item?.id || item?.asset_id || '');
            const fresh = freshById.get(id);
            return !id || !fresh || !registryPreviewRecordVersion(item)
                || registryPreviewRecordVersion(item) !== registryPreviewRecordVersion(fresh);
        });
        if(detailUnsafe){
            // 保留可能尚未保存的详情编辑状态，但不能重新展示已失效或不可见的素材。
            document.querySelectorAll('.asset-detail-viewer, [data-detail-media-lut-layer]').forEach(node => {
                if(!node.dataset.gwSessionUnavailable) node.dataset.gwSessionDisplay = node.style.display || '';
                node.dataset.gwSessionUnavailable = 'true'; node.style.display = 'none'; node.inert = true;
            });
        }
        if(changed.size || structuresChanged || listOrderChanged || storageRevisionChanged || registryRevisionChanged){
            // 隐藏期间先摘掉失效卡片，避免在校验与重绘之间露出旧素材。
            root.querySelectorAll('[data-registry-card]').forEach(card => {
                const id = String(card.dataset.registryCard || '');
                if(changed.has(id) || id.startsWith('structure:')) card.remove();
            });
            for(const key of registryPreviewImageCache.keys()){
                const imageAssetId = key.slice(0, key.lastIndexOf(':'));
                if(changed.has(imageAssetId) || key.startsWith('structure:')) { registryPreviewImageCache.delete(key); registryPreviewImageCache.__registryPreviewMetadata?.delete(key); }
            }
            const selectedDetailAffected = changed.has(selectedRegistryAssetId);
            setRegistryAssets(retained);
            setRegistrySelectedIds(new Set([...registrySelectedIds].filter(id => freshById.has(id))));
            if(selectedRegistryAssetId && !freshById.has(selectedRegistryAssetId)) { setSelectedRegistryAssetId(''); setRegistryDetail(null); }
            else if(changed.has(selectedRegistryAssetId)) ((__gw_new) => (setRegistryDetail(__gw_new), __gw_new))(null);
            const detailPanel = root.querySelector('.registry-detail-panel');
            if(detailPanel && selectedDetailAffected) detailPanel.innerHTML = '';
            setRegistryAssetStructures(freshStructures);
            setRegistrySessionNeedsRender(true);
        }
        if(pageData){
            registryTotalFromResponse(pageData);
            const rawNext = pageData.next_offset;
            const parsedNext = rawNext == null ? Number.NaN : Number(rawNext);
            setRegistryNextOffset(Number.isFinite(parsedNext) && parsedNext >= 0 ? parsedNext : received.length);
            setRegistryPageHasMore(typeof pageData.has_more === 'boolean' ? pageData.has_more
                : (Number.isFinite(Number(registryTotal)) && registryNextOffset < Number(registryTotal)));
            setRegistryNextCursor(registryPageHasMore && typeof pageData.next_cursor === 'string' ? pageData.next_cursor : '');
        }
        return true;
    } catch(_) { return null; }
}

export { addRegistryProjectEntity, cycleRegistryProjectEntity, cycleRegistryProjectGate };
export { editRegistryProjectTemplate, getRegistryStatusInFlight, loadRegistryPrincipal, prefetchRegistryNextPage };
export { refreshRegistryAssetStructures, refreshRegistryFacetData, validateRegistrySession, waitForShotVectorJob };
