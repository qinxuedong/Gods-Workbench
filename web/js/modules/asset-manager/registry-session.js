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
import {REGISTRY_ROUTE_PENDING_KEY, REGISTRY_SESSION_KEY, REGISTRY_SNAPSHOT_KEY, SYSTEM_ASSET_BOARDS} from './registry-constants.js';
import {registryAssets, registryManageMode, registryNavFolder, registrySelectionAnchorId, registryStatus, registryTotal, registryTotalKnown} from './registry-state-group.js';
import {activeTab, boardFolderSelection, boardSourceSelection, registryFacets, registrySelectedIds, registrySessionReady, registrySessionSelection, registrySessionSuspended, setRegistryCacheInvalidatedBy, setRegistryProjectCountsStale, setRegistrySessionSelection, storageSettingsState} from './registry-state-structure.js';
import {registrySessionStorageRevision, setRegistryDirectoryScopeSettled, setRegistryRenderedFolderDomCurrentKey, setRegistrySessionStorageRevision} from './registry-state.js';

const root = document.getElementById('assetManagerRoot');
const registryAssetsQueryCache = new Map();
const registryRenderedFolderDomCache = new Map();
function assetBoardById(id){ return SYSTEM_ASSET_BOARDS.find(item => item.id === id) || null; }
function saveRegistrySnapshot(){
    try {
        if(!Array.isArray(registryAssets) || !registryAssets.length) return false;
        const snapshot = {
            version: 1,
            savedAt: Date.now(),
            tab: activeTab,
            total: registryTotal,
            totalKnown: registryTotalKnown,
            facets: {
                kinds: Array.isArray(registryFacets?.kinds) ? registryFacets.kinds : [],
                categories: Array.isArray(registryFacets?.categories) ? registryFacets.categories : [],
                tags: Array.isArray(registryFacets?.tags) ? registryFacets.tags : [],
                collections: Array.isArray(registryFacets?.collections) ? registryFacets.collections : [],
                roots: Array.isArray(registryFacets?.roots) ? registryFacets.roots : [],
            },
            status: registryStatus && typeof registryStatus === 'object' ? registryStatus : {},
            items: registryAssets.slice(0, 60),
        };
        sessionStorage.setItem(REGISTRY_SNAPSHOT_KEY, JSON.stringify(snapshot));
        return true;
    } catch(_) { return false; }
}
function registrySessionResponseIsDefinitivelyInvalid(response){
    return response?.status === 401 || response?.status === 403;
}
async function waitRegistryHostBootstrap(){
    try { await window.parent?.GWTrustedLocal?.ready; } catch(_) {}
}
async function readRegistryStorageRevision(){
    try {
        const response = await apiClient.fetch('/api/storage-settings', {credentials:'same-origin', cache:'no-store'});
        if(!response.ok) return '';
        const data = await response.json();
        return data.revision == null ? '' : String(data.revision);
    } catch(_) { return ''; }
}
function registrySessionFrameIsHidden(){
    if(registrySessionSuspended) return true;
    let node = window.frameElement || null;
    while(node){
        if(node.hidden || node.inert || node.hasAttribute?.('hidden') || node.hasAttribute?.('inert') || node.style?.display === 'none') return true;
        try {
            if(typeof getComputedStyle === 'function' && getComputedStyle(node).display === 'none') return true;
        } catch(_) {}
        node = node.parentElement || node.parentNode || null;
    }
    return false;
}
function captureRegistrySessionSelection({force=false}={}){
    if(registrySessionSuspended || (activeTab !== 'registry' && assetBoardById(activeTab)?.system !== false)) return false;
    const selection = {
        ids:[...registrySelectedIds].map(id => String(id || '')).filter(Boolean),
        anchor:String(registrySelectionAnchorId || ''),
        manageMode:Boolean(registryManageMode),
    };
    if(!force && !selection.ids.length && registrySessionSelection?.ids?.length) return false;
    setRegistrySessionSelection(selection);
    return true;
}
function clearRegistryRenderedFolderDomCache(){
    registryRenderedFolderDomCache.clear();
    setRegistryRenderedFolderDomCurrentKey('');
}
function saveRegistryBrowseSession(){
    if(!registrySessionReady || !assetBoardById(activeTab)) return false;
    saveRegistrySnapshot();
    try {
        sessionStorage.setItem(REGISTRY_SESSION_KEY, JSON.stringify({
            tab:activeTab, folder:registryNavFolder, sources:boardSourceSelection,
            folders:boardFolderSelection, scroll:root.querySelector('.registry-assets-scroll')?.scrollTop || 0,
        }));
        return true;
    } catch(_) { return false; }
}
const registrySessionHostReady = waitRegistryHostBootstrap();
async function readRegistrySessionPrincipalProbe(){
    try {
        const response = await apiClient.fetch('/api/asset-auth/status', {credentials:'same-origin', cache:'no-store'});
        if(registrySessionResponseIsDefinitivelyInvalid(response)) return {state:'invalid', principal:''};
        if(!response.ok) return {state:'unavailable', principal:''};
        const data = await response.json();
        const principal = data.principal;
        if(!data.authenticated || !principal) return {state:'invalid', principal:''};
        if(data.auth_mode === 'local_account' && principal.user_id){
            return {state:'valid', principal:JSON.stringify([data.auth_mode, principal.user_id, principal.role, principal.groups || []])};
        }
        if(data.auth_mode === 'oidc' && principal.username && principal.issuer && principal.config_generation){
            return {state:'valid', principal:JSON.stringify([data.auth_mode, principal.username, principal.issuer, principal.audience || '', principal.config_generation, principal.role, principal.groups || []])};
        }
        return {state:'invalid', principal:''};
    } catch(_) { return {state:'unavailable', principal:''}; }
}
function invalidateRegistryAssetCache(reason=''){
    registryAssetsQueryCache.clear();
    clearRegistryRenderedFolderDomCache();
    setRegistryProjectCountsStale(true);
    // 目录索引的计数同样会因写入/索引任务而变，交回重算
    setRegistryDirectoryScopeSettled(null);
    if(reason) ((__gw_new) => (setRegistryCacheInvalidatedBy(__gw_new), __gw_new))(reason);
}
function saveRegistryBrowseSessionForRoute(){
    if(!saveRegistryBrowseSession()) return;
    try { sessionStorage.setItem(REGISTRY_ROUTE_PENDING_KEY, '1'); } catch(_) {}
}
async function readRegistrySessionPrincipal(){
    const result = await readRegistrySessionPrincipalProbe();
    return result.state === 'valid' ? result.principal : '';
}
const registrySessionPrincipal = registrySessionHostReady.then(readRegistrySessionPrincipal);
function acceptRegistryStorageRevision(revision, {invalidateCache=true}={}){
    const next = revision == null ? '' : String(revision);
    if(!next) return false;
    const previous = registrySessionStorageRevision;
    setRegistrySessionStorageRevision(next);
    const numeric = Number(next);
    storageSettingsState.revision = Number.isFinite(numeric) ? numeric : next;
    const changed = Boolean(previous && previous !== next);
    if(changed && invalidateCache) invalidateRegistryAssetCache('storage-revision');
    return changed;
}
const registrySessionStorageRevisionReady = registrySessionHostReady.then(readRegistryStorageRevision).then(revision => {
    acceptRegistryStorageRevision(revision, {invalidateCache:false});
    return registrySessionStorageRevision;
});
async function registrySessionSnapshot(){
    const urls = ['/api/asset-registry/status', '/api/storage-settings'];
    let responses;
    try { responses = await Promise.all(urls.map(url => apiClient.fetch(url, {credentials:'same-origin', cache:'no-store'}))); }
    catch(_) { return {state:'unavailable'}; }
    if(responses.some(registrySessionResponseIsDefinitivelyInvalid)) return {state:'invalid'};
    if(responses.some(response => !response.ok)) return {state:'unavailable'};
    let registry, storage;
    try { [registry, storage] = await Promise.all(responses.map(response => response.json())); }
    catch(_) { return {state:'unavailable'}; }
    if(registry.revision == null || storage.revision == null || !Number.isFinite(Number(registry.revision)) || !Number.isFinite(Number(storage.revision))) return {state:'unavailable'};
    await registrySessionStorageRevisionReady;
    if(!registrySessionStorageRevision) return {state:'unavailable'};
    const registryRevision = String(registry.revision);
    const storageRevision = String(storage.revision);
    return {state:'valid', registryRevision, storageRevision, key:`${registryRevision}:${storageRevision}`};
}

// 深模块脚本与缩略图/字体资源合计易超默认 250 条 Resource Timing 缓冲，放大标准容量避免真实资源条目被静默丢弃。
function ensureResourceTimingBufferCapacity(){
    try {
        if(typeof performance !== 'undefined' && typeof performance.setResourceTimingBufferSize === 'function') performance.setResourceTimingBufferSize(2048);
    } catch(_) {}
}
ensureResourceTimingBufferCapacity();

export { acceptRegistryStorageRevision, assetBoardById, captureRegistrySessionSelection };
export { clearRegistryRenderedFolderDomCache, invalidateRegistryAssetCache, readRegistrySessionPrincipal };
export { readRegistrySessionPrincipalProbe, registryAssetsQueryCache, registryRenderedFolderDomCache };
export { registrySessionFrameIsHidden, registrySessionPrincipal, registrySessionResponseIsDefinitivelyInvalid };
export { registrySessionSnapshot, registrySessionStorageRevisionReady, root, saveRegistryBrowseSession };
export { saveRegistryBrowseSessionForRoute, saveRegistrySnapshot };
