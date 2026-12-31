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
import {detailActiveImageItem, detailImageVersionAssetId, detailImageVersionSelection, detailViewerVideo, detailViewerVideoItem} from './detail-drawer.js';
import {gwCall} from './domain-gate.js';
import {REGISTRY_CARD_META_TAGS_STORAGE_KEY, assetOrganizeUndoStack, sourceTagMeta} from './registry-constants.js';
import {registryVisibleAssetList} from './registry-filters-folder.js';
import {normalizedImageEditVersions} from './registry-filters-query.js';
import {registryProjectedAssetItems, registryStructureCoverflowAssets, registryStructureIsRenderable, registryVisibleAssets} from './registry-filters-rack.js';
import {setWorkspaceContext} from './registry-filters-source.js';
import {assetOrganizeAbsPath, normalizeRegistryAssetStructure} from './registry-filters-structure.js';
import {apiJsonResponse, customAssetLibraryItems, setStatus} from './registry-filters-tree.js';
import {registryGroupStructureMembers, registryStructureAssetType} from './registry-grid-folder.js';
import {assetOrganizeRequestUrl, assetOrganizeRevealReason} from './registry-grid-group.js';
import {getRegistryCardMetaTagIds, loadRegistryCardMetaTagsPrefs, normalizeRegistryCardMetaTagList, openRegistryStructureNonImageFallback, registryCardMetaTagCategoryKey, registryCardMetaTagStorage} from './registry-grid.js';
import {alignTimeToFps, assetReindexRequests, assetTreeProjectData, formatVideoSegmentTime, registryVirtualHeightCache} from './registry-helpers.js';
import {assetBoardById} from './registry-session.js';
import {detailViewerState, registryStatCategory, setSelectedProjectEntityId} from './registry-state-group.js';
import {activeProjectId, activeTab, assetOrganizeVersion, projects, registryAssetStructures, registryBuiltinLutsEnsured, setActiveProjectId, setAssetOrganizeVersion, setProjects, setRegistryBuiltinLutsEnsured} from './registry-state-structure.js';
import {registryCardMetaTagsPrefs, setRegistryCardMetaTagsPrefs, setRegistryMetaTagsSaveError, setRegistryVirtualHeightCacheMode} from './registry-state.js';

async function loadWorkspaceContext(){
    try {
        const snapshot = await apiJsonResponse(assetManagerHttp.request('/api/workspaces', {method:'GET', credentials:'same-origin'}));
        setWorkspaceContext(snapshot);
    } catch(_) { setWorkspaceContext(null); }
}
async function reindexAssetSource(sourceId){
    if(!sourceId) return {ok:false, error:'缺少素材来源'};
    if(assetReindexRequests.has(sourceId)) return assetReindexRequests.get(sourceId);
    const nonce = globalThis.crypto?.randomUUID?.() || `${Date.now()}-${Math.random().toString(36).slice(2)}`;
    // 【修复问题7】索引任务启动失败不再吞成 null：结构化返回 {ok,error} 供调用方回显
    const request = apiJsonResponse(assetManagerApi.reindexAssetSource({roots:[sourceId], hash_files:true, max_files:250000, background:true}, {
        headers:{'Idempotency-Key':`asset-reindex:${sourceId}:${nonce}`},
    })).then(data => ({ok:true, data})).catch(err => ({ok:false, error:err?.message || '索引任务启动失败'})).finally(() => assetReindexRequests.delete(sourceId));
    assetReindexRequests.set(sourceId, request);
    return request;
}
function openRegistryStructureCoverflow(structureId, trigger=null){
    const structure = registryAssetStructures.get(String(structureId || '').trim());
    if(!structure || !['version','group'].includes(structure.structure_type)) return;
    const scopeAssets = registryStructureCoverflowAssets(structure);
    if(!scopeAssets.length){
        setStatus('当前结构没有可展示的素材');
        return;
    }
    const currentAssetId = scopeAssets.some(item => item.id === structure.current_asset_id)
        ? structure.current_asset_id
        : scopeAssets[0].id;
    gwCall('coverflow-bridge', 'openRegistryCoverflow', trigger, {
        scopeAssets,
        currentAssetId,
        structureId:structure.id,
        scope:structure.structure_type,
    });
}
function openRegistryStructureReferenceCanvas(structureId, trigger=null){
    const structure = registryAssetStructures.get(String(structureId || '').trim());
    if(!structure || structure.structure_type !== 'version') return;
    const members = registryGroupStructureMembers(structure);
    if(members.length < 2){
        setStatus('当前版本结构没有可预览的素材');
        return;
    }
    const assets = members.map(value => value.asset);
    const currentAssetId = assets.some(asset => asset.id === structure.current_asset_id)
        ? structure.current_asset_id
        : assets[0].id;
    if(!assets.every(asset => registryStructureAssetType(asset) === 'image')) return openRegistryStructureNonImageFallback(assets, currentAssetId, trigger);
    window.dispatchEvent(new CustomEvent('gw:asset-structure-reference-canvas-open', {detail:{
        source:'registry',
        structureId:structure.id,
        assetIds:assets.map(asset => asset.id),
        assets,
        currentAssetId,
        trigger,
    }}));
}
async function reloadRegistryAssetStructure(structureId){
    if(typeof assetManagerApi.getAssetStructure !== 'function') return null;
    const data = await apiJsonResponse(assetManagerApi.getAssetStructure(structureId));
    const structure = normalizeRegistryAssetStructure(data?.structure || {});
    if(registryStructureIsRenderable(structure)) registryAssetStructures.set(structure.id, structure);
    else registryAssetStructures.delete(structureId);
    return structure;
}
async function ensureBuiltinLutsRegistered(options={}){
    if(registryBuiltinLutsEnsured && !options.force) return null;
    const data = await apiJsonResponse(assetManagerApi.ensureBuiltinLuts());
    setRegistryBuiltinLutsEnsured(true);
    return data;
}
function registryVirtualItemsForActiveBoard(){
    const board = activeTab === 'registry' ? null : assetBoardById(activeTab);
    const base = board?.system === false ? registryVisibleAssetList(customAssetLibraryItems(board)) : registryVisibleAssets();
    return {board, items:registryProjectedAssetItems(base)};
}
function setRegistryCardMetaTagIds(category, nextIds, storage){
    const store = registryCardMetaTagStorage(storage);
    const key = registryCardMetaTagCategoryKey(category);
    const normalized = normalizeRegistryCardMetaTagList(nextIds, key);
    if(!registryCardMetaTagsPrefs) ((__gw_new) => (setRegistryCardMetaTagsPrefs(__gw_new), __gw_new))(loadRegistryCardMetaTagsPrefs(store));
    const nextPayload = {
        version: 1,
        categories: {
            ...registryCardMetaTagsPrefs.categories,
            [key]: normalized,
        },
    };
    if(!store || typeof store.setItem !== 'function'){
        setRegistryMetaTagsSaveError('本地偏好保存失败');
        if(typeof setStatus === 'function') setStatus('本地偏好保存失败');
        return {ok: false, error: '本地偏好保存失败'};
    }
    try {
        store.setItem(REGISTRY_CARD_META_TAGS_STORAGE_KEY, JSON.stringify(nextPayload));
    } catch(_) {
        setRegistryMetaTagsSaveError('本地偏好保存失败');
        if(typeof setStatus === 'function') setStatus('本地偏好保存失败');
        return {ok: false, error: '本地偏好保存失败'};
    }
    setRegistryCardMetaTagsPrefs(nextPayload);
    setRegistryMetaTagsSaveError('');
    if(typeof registryVirtualHeightCache !== 'undefined' && registryVirtualHeightCache?.clear){
        registryVirtualHeightCache.clear();
        setRegistryVirtualHeightCacheMode('');
    }
    return {ok: true, ids: normalized};
}
function ensureAssetTreeProjectData(projectId){

    const id = String(projectId || '');
    if(!id) return Promise.resolve(null);
    const existing = assetTreeProjectData.get(id);
    if(existing) return Promise.resolve(existing).then(() => assetTreeProjectData.get(id));
    const promise = apiJsonResponse(assetManagerApi.getRegistryProject(id))
        .then(detail => {
            assetTreeProjectData.set(id, detail || {entities:[], groups:[]});
            return detail;
        })
        .catch(() => { assetTreeProjectData.set(id, {entities:[], groups:[]}); return null; });
    assetTreeProjectData.set(id, promise);
    return promise;
}
async function assetOrganizeEnsureVersion(force=false){
    if(!force && assetOrganizeVersion > 0) return assetOrganizeVersion;
    const data = await apiJsonResponse(assetManagerHttp.request('/api/local-assets/organize/version', {method:'GET', credentials:'same-origin'}));
    const version = Number(data?.version);
    if(!Number.isFinite(version) || version <= 0) throw new Error('整理版本状态不可用，已拒绝写入');
    setAssetOrganizeVersion(version);
    return version;
}
function getShotVectorStatus(){
    return apiJsonResponse(assetManagerHttp.request('/api/asset-registry/shot-vectors/status', {method:'GET', credentials:'same-origin'}));
}
function submitShotVectorJob(rootId){
    const id = String(rootId || '');
    if(!id) return Promise.reject(new Error('资源根不可用'));
    const nonce = globalThis.crypto?.randomUUID?.() || `${Date.now()}-${Math.random().toString(36).slice(2)}`;
    return apiJsonResponse(assetManagerHttp.request('/api/asset-registry/shot-vectors/jobs', {
        method:'POST',
        credentials:'same-origin',
        headers:{'Content-Type':'application/json', 'Idempotency-Key':`shot-vectors:${id}:${nonce}`},
        body:JSON.stringify({root_id:id}),
    }));
}
function getVlmDescriptionSettings(){
    return apiJsonResponse(assetManagerHttp.request('/api/asset-registry/video-descriptions/settings', {method:'GET', credentials:'same-origin'}));
}
function submitContentLabelJob({rootId='', assetIds=[]}={}){
    const cleanRoot = String(rootId || '').trim();
    const cleanIds = Array.isArray(assetIds) ? [...new Set(assetIds.map(v => String(v || '').trim()).filter(Boolean))] : [];
    if(!cleanRoot && !cleanIds.length) return Promise.reject(new Error('请先选择素材或资源根'));
    const body = cleanRoot ? {root_id: cleanRoot} : {asset_ids: cleanIds};
    const nonce = globalThis.crypto?.randomUUID?.() || `${Date.now()}-${Math.random().toString(36).slice(2)}`;
    const scopeKey = cleanRoot || `assets-${cleanIds.length}`;
    return apiJsonResponse(assetManagerHttp.request('/api/asset-registry/content-labels/jobs', {
        method:'POST',
        credentials:'same-origin',
        headers:{'Content-Type':'application/json', 'Idempotency-Key':`content-labels:${scopeKey}:${nonce}`},
        body:JSON.stringify(body),
    }));
}
async function assetOrganizeOpenFolderInSystem(target){
    const abs = assetOrganizeAbsPath(target.rootId, target.path);
    if(!abs){ gwCall('organize', 'showAssetOrganizeToast', '挂载路径不可用，无法打开'); return; }
    try {
        const data = await apiJsonResponse(assetOrganizeRequestUrl('/api/local-assets/folders/open', {path:abs, root_id:target.rootId}));
        if(data?.status === 'opened'){
            gwCall('organize', 'showAssetOrganizeToast', '已在系统文件管理器中打开');
            setStatus('已在系统文件管理器中打开');
            return;
        }
        const reason = assetOrganizeRevealReason(data?.reason);
        gwCall('organize', 'showAssetOrganizeToast', `无法打开：${reason}`);
        setStatus(`无法打开：${reason}`);
    } catch(err) {
        gwCall('organize', 'showAssetOrganizeToast', err?.message || '无法打开文件夹');
        setStatus(err?.message || '无法打开文件夹');
    }
}
async function createRegistryProject(){
    const name = window.prompt('项目名称', '新项目');
    if(!String(name || '').trim()) return;
    const description = window.prompt('项目说明（可选）', '') || '';
    const data = await apiJsonResponse(assetManagerApi.createRegistryProject({name:String(name).trim(), description}));
    if(data.project){
        // 契约对齐：创建接口只回传 project_id / version（见 create_project.response_200_201），
        // 归一化后项目列表去重与选中才能生效。
        const createdPid = data.project.id || data.project.project_id;
        setProjects([{...data.project, id:createdPid, name:data.project.name || String(name).trim()},
                    ...projects.filter(item => item.id !== createdPid)]);
        setActiveProjectId(createdPid);
        setSelectedProjectEntityId('');
        await gwCall('organize', 'loadProjectBoard', activeProjectId);
    }
}
async function loadDetailImageVersions(item=detailActiveImageItem(),force=false){
    detailViewerState.cancelImageVersionSwitch?.({refresh:false});
    gwCall('media-canvas', 'cancelDetailMediaProgressiveUpgrades');
    document.querySelector('[data-registry-session-notice]')?.remove();
    const assetId=detailImageVersionAssetId(item);
    if(!assetId){
        detailViewerState.imageVersions=[]; detailViewerState.imageVersionsAssetId=''; detailViewerState.imageVersionsLoading=false; detailViewerState.imageVersionSelectedId='';
        if(detailViewerState.open) gwCall('preview', 'refreshDetailImageVersionsPanelDom');
        return [];
    }
    if(!force && detailViewerState.imageVersionsAssetId===assetId && detailViewerState.imageVersions.length) return detailViewerState.imageVersions;
    detailViewerState.imageVersionsAssetId=assetId; detailViewerState.imageVersionsLoading=true;
    if(detailViewerState.open) gwCall('preview', 'refreshDetailImageVersionsPanelDom');
    try {
        const data=await apiJsonResponse(assetManagerApi.getRegistryImageVersions(assetId, 500));
        if(detailImageVersionAssetId()!==assetId) return [];
        const received=Array.isArray(data.versions) ? data.versions : [];
        const originalValue=received.find(version=>version.is_original || version.id==='original');
        const original=originalValue ? {...originalValue,id:'original',version_number:0,is_original:true,is_hidden:false} : {
            id:'original',asset_id:assetId,version_number:0,is_original:true,is_hidden:false,edit:null,created_at:Number(item?.created_at||0),
        };
        const versions=[original,...normalizedImageEditVersions(received)];
        detailViewerState.imageVersions=versions;
        const selectedId=detailImageVersionSelection(detailActiveImageItem(),versions);
        detailViewerState.imageVersionSelectedId=selectedId;
        gwCall('preview', 'selectDetailImageVersion', selectedId,{render:false,announce:false});
        return versions;
    } finally {
        if(detailViewerState.imageVersionsAssetId===assetId){ detailViewerState.imageVersionsLoading=false; if(detailViewerState.open) gwCall('preview', 'refreshDetailImageVersionsPanelDom'); }
    }
}
function seekDetailVideoTo(seconds, { play = false, videoId = '', fps = 0 } = {}){
    const rawSec = Math.max(0, Number(seconds || 0));
    if(!Number.isFinite(rawSec)) return false;
    const video = detailViewerVideo(videoId);
    if(!video) return false;
    if(video.error || video.networkState === 3) return false;
    const item = detailViewerVideoItem(videoId);
    const effectiveFps = fps || Number(video.getAttribute('data-frame-rate') || item?.frame_rate || item?.metadata?.frame_rate || 0);
    const sec = alignTimeToFps(rawSec, effectiveFps);

    const performSeek = () => {
        try {
            video.currentTime = sec;
            if(play && video.paused && typeof video.play === 'function'){
                const playPromise = video.play();
                if(playPromise && typeof playPromise.catch === 'function'){
                    playPromise.catch(err => {
                        console.warn('[AssetManager] 自动起播被浏览器策略拦截:', err);
                        setStatus(`已跳帧至 ${formatVideoSegmentTime(sec)}（自动起播受浏览器策略限制，请手动点击播放）`);
                    });
                }
            }
            gwCall('preview', 'syncDetailVideoControls', video);
            // 跳帧目标已在本次定位中消费，后续重渲染不得再把播放位置拉回旧时间点。
            detailViewerState.startTime = null;
            setStatus(`已跳帧至 ${formatVideoSegmentTime(sec)}`);
            return true;
        } catch (err) {
            console.error('[AssetManager] seekDetailVideoTo 失败:', err);
            return false;
        }
    };

    if(video.readyState >= 1){
        return performSeek();
    } else {
        // 不要只等一帧就直接设置 currentTime，等待 loadedmetadata / canplay 事件准备就绪
        const onReady = () => {
            video.removeEventListener('loadedmetadata', onReady);
            video.removeEventListener('canplay', onReady);
            performSeek();
        };
        video.addEventListener('loadedmetadata', onReady, { once: true });
        video.addEventListener('canplay', onReady, { once: true });
        return true;
    }
}
function toggleRegistryCardMetaTag(tagId, checked, category=registryStatCategory, storage){
    if(!sourceTagMeta.idSet.has(tagId)) return {ok: false, error: '未知标签'};
    const key = registryCardMetaTagCategoryKey(category);
    const current = new Set(getRegistryCardMetaTagIds(key, storage));
    if(checked) current.add(tagId); else current.delete(tagId);
    const next = sourceTagMeta.ids.filter(id => current.has(id));
    return setRegistryCardMetaTagIds(key, next, storage);
}
async function assetOrganizeRequest(url, payload, {method='POST', retry=true}={}){
    // CAS：每次写操作都带 expected_version；冲突时回读一次最新版本再重试
    const version = await assetOrganizeEnsureVersion();
    try {
        const data = await apiJsonResponse(assetOrganizeRequestUrl(url, {...payload, expected_version:version}, {method}));
        const next = Number(data?.version);
        if(Number.isFinite(next) && next > 0) ((__gw_new) => (setAssetOrganizeVersion(__gw_new), __gw_new))(next);
        return data;
    } catch(err) {
        if(retry && err?.code === 'VERSION_CONFLICT'){
            await assetOrganizeEnsureVersion(true);
            return assetOrganizeRequest(url, payload, {method, retry:false});
        }
        throw err;
    }
}
async function openRegistryImageVersion(assetId,versionId,edit=false){
    gwCall('preview', 'showDetailPreview', 'registry',assetId);
    const versions=await loadDetailImageVersions(detailActiveImageItem(),true);
    const target=versions.find(version=>String(version.id)===String(versionId));
    if(!target) throw new Error('图片版本不存在');
    gwCall('preview', 'selectDetailImageVersion', target.id);
    if(edit) await gwCall('preview', 'openDetailImageEditor', detailActiveImageItem()?.id || assetId);
}
async function assetOrganizeUndoLast(){
    const entry = assetOrganizeUndoStack.pop();
    if(!entry){
        gwCall('organize', 'showAssetOrganizeToast', '没有可撤销的整理操作');
        return;
    }
    try {
        await assetOrganizeRequest('/api/local-assets/undo', {undo:entry.undo});
        gwCall('organize', 'showAssetOrganizeToast', `已撤销：${entry.label}`, {undoable:assetOrganizeUndoStack.length > 0});
        setStatus(`已撤销：${entry.label}`, {skipTopbar: true});
        await gwCall('organize', 'assetOrganizeRefresh', entry.rootId);
    } catch(err) {
        gwCall('organize', 'showAssetOrganizeToast', err?.message || '撤销失败');
        setStatus(err?.message || '撤销失败');
    }
}

export { assetOrganizeOpenFolderInSystem, assetOrganizeRequest, assetOrganizeUndoLast, createRegistryProject };
export { ensureAssetTreeProjectData, ensureBuiltinLutsRegistered, getShotVectorStatus, getVlmDescriptionSettings };
export { loadDetailImageVersions, loadWorkspaceContext, openRegistryImageVersion, openRegistryStructureCoverflow };
export { openRegistryStructureReferenceCanvas, registryVirtualItemsForActiveBoard, reindexAssetSource };
export { reloadRegistryAssetStructure, seekDetailVideoTo, setRegistryCardMetaTagIds, submitContentLabelJob };
export { submitShotVectorJob, toggleRegistryCardMetaTag };
