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
import {deferredDomainsGateOpen, gwCall} from './domain-gate.js';
import {loadRegistryPrincipal} from './registry-filters-facet.js';
import {loadRegistryBootstrap} from './registry-filters-preview.js';
import {canManageProjectWorkspaceSettings, storageExtraLocalEntries, storageLocalLibraryNames} from './registry-filters-query.js';
import {openRegistryStructureRemoveDialog} from './registry-filters-source.js';
import {apiJsonResponse, directoryFieldInput, reportRegistryWriteRefreshFailure, setStatus} from './registry-filters-tree.js';
import {render} from './registry-filters-virtual.js';
import {openRegistryStructureCoverflow} from './registry-grid-board.js';
import {assetAllowedRootPaths, canBrowseServerDirectories, canManageAllowedRoots, cancelGlobalDirectorySettingsLoad, embeddedSettingsPage, permissionsSettingsPage, withDirectorySettingsTimeout} from './registry-helpers.js';
import {setRegistryStatus} from './registry-state-group.js';
import {allowedRootMutationSeq, assetAllowedRootPathsPromise, directorySettingsAbortController, directorySettingsLoadSeq, directorySettingsPagehideBound, directorySettingsReady, registryFacets, setAllowedRootMutationSeq, setAssetAllowedRootPathsPromise, setCurrentStatusText, setDirectorySettingsAbortController, setDirectorySettingsError, setDirectorySettingsLoadSeq, setDirectorySettingsPagehideBound, setDirectorySettingsReady, setPendingPurgeRoot, setRegistryFacets, storageSettingsState} from './registry-state-structure.js';
import {allowedRootSettingsState, clientSettingBusy, localLibraries, projectDirectoryTemplateManagerState, serverDirectoryBrowserState, setAllowedRootSettingsState, setServerDirectoryBrowserState} from './registry-state.js';
import {notifyShellTreeSnapshot} from './registry-tree-board.js';
import {refreshRegistryBootstrapTracked} from './registry-tree-rack.js';

function trapStorageSettingsFocus(event){
    if(event.key !== 'Tab' || !storageSettingsState.open || projectDirectoryTemplateManagerState.open) return false;
    const dialog = document.querySelector('#storageSettingsOverlay [role="dialog"]');
    if(!dialog) return false;
    const focusables = [...dialog.querySelectorAll('button:not(:disabled),input:not(:disabled),select:not(:disabled),textarea:not(:disabled),[href]')]
        .filter(element => !element.hidden && element.getAttribute('aria-hidden') !== 'true');
    if(!focusables.length){ event.preventDefault(); dialog.focus(); return true; }
    const active = document.activeElement;
    const first = focusables[0];
    const last = focusables[focusables.length - 1];
    if(event.shiftKey && (active === first || !dialog.contains(active))){ event.preventDefault(); last.focus(); return true; }
    if(!event.shiftKey && (active === last || !dialog.contains(active))){ event.preventDefault(); first.focus(); return true; }
    return false;
}
async function saveStorageSettings(){
    gwCall('settings', 'syncStorageSettingsInputsToState');
    const dirs = {...(storageSettingsState.dirs || {})};
    delete dirs.upload;
    delete dirs.generated; delete dirs.local;

    const payload = {
        dirs,
        extra_local_entries:storageExtraLocalEntries().filter(entry => entry.path),
        local_library_names:storageLocalLibraryNames(),
        local_library_order:(localLibraries.length ? localLibraries : storageSettingsState.localLibraries || []).map(lib => lib.id).filter(Boolean)
    };
    if(Number.isFinite(Number(storageSettingsState.revision))) payload.expected_version = Number(storageSettingsState.revision);
    try {
        const data = await apiJsonResponse(assetManagerApi.updateStorageSettings(payload));
        gwCall('settings', 'applyStorageSettingsData', data || {});
        gwCall('settings', 'renderStorageSettingsModal');
        setStatus('保存目录已更新');
    } catch(error) {
        if(/revision|conflict|409/i.test(String(error?.message || ''))){
            try {
                gwCall('settings', 'applyStorageSettingsData', await apiJsonResponse(assetManagerApi.getStorageSettings()));
                gwCall('settings', 'renderStorageSettingsModal');
                setStatus('目录设置已被其他管理员更新，请检查最新值后重新保存');
            } catch(_) {}
        }
        throw error;
    }
}
function ensureDirectorySettingsPagehide(){ if(directorySettingsPagehideBound || typeof window === 'undefined' || typeof window.addEventListener !== 'function') return; setDirectorySettingsPagehideBound(true); window.addEventListener('pagehide', () => cancelGlobalDirectorySettingsLoad()); }
async function saveAllowedRootsRequest(url, method, payload, {throwOnError=false}={}){
    const hasSeqGuard = typeof allowedRootMutationSeq === 'number';
    const reqSeq = hasSeqGuard ? ((__gw_new) => (setAllowedRootMutationSeq(__gw_new), __gw_new))(allowedRootMutationSeq + 1) : 1;
    const isCurrentMutation = () => !hasSeqGuard || reqSeq === allowedRootMutationSeq;
    setAllowedRootSettingsState({...allowedRootSettingsState, saving:true, error:''});
    gwCall('settings', 'renderGlobalDirectorySettings');
    try {
        const data = await apiJsonResponse(assetManagerHttp.request(url, {
            method, credentials:'same-origin', headers:{'Content-Type':'application/json'}, body:JSON.stringify(payload)
        }));
        if(!isCurrentMutation()) return null;
        gwCall('settings', 'applyAllowedRootSettingsData', data);
        if(method === 'POST' && url === '/api/storage-settings/roots'){
            const input = document.getElementById('allowedRootPath');
            if(input) input.value = '';
        }
        let successMessage = '资源文件夹设置已更新';
        if(method === 'POST' && url.includes('/aliases/confirm')){
            successMessage = '路径别名已确认';
        } else if(method === 'POST' && url.includes('/restore')){
            successMessage = '资源文件夹已恢复并重新比对';
        } else if(method === 'DELETE' && url.includes('/purge')){
            successMessage = '已清除资源文件夹的索引与缓存记录（原始素材保留）';
        } else if(method === 'DELETE'){
            successMessage = '资源文件夹已移出资源库';
        }
        setStatus(successMessage);
        if(typeof embeddedSettingsPage === 'boolean' && embeddedSettingsPage && assetManagerApi?.getStorageSettings){
            void apiJsonResponse(assetManagerApi.getStorageSettings())
                .then(storage => {
                    if(isCurrentMutation() && storage) gwCall('settings', 'applyStorageSettingsData', storage);
                })
                .catch(error => {
                    if(isCurrentMutation()) reportRegistryWriteRefreshFailure('资源文件夹状态已更新，但存储配置刷新失败', error);
                });
        } else if(typeof loadRegistryBootstrap === 'function'){

            // 列表 500 若不 catch 会变成未处理拒绝，且用户只看到「已更新」。
            void refreshRegistryBootstrapTracked().catch(error => {
                if(isCurrentMutation()) reportRegistryWriteRefreshFailure('资源文件夹权限已保存，但列表刷新失败', error);
            });
        }
        return data;
    } catch(error){
        if(!isCurrentMutation()) return null;
        setAllowedRootSettingsState({
            ...allowedRootSettingsState,
            error:`${error.code ? `${error.code}：` : ''}${error.message || '资源文件夹设置失败'}`
        });
        setStatus(error.message || '资源文件夹设置失败');
        if(throwOnError) throw error;
        return null;
    } finally {
        if(isCurrentMutation()){
            setAllowedRootSettingsState({...allowedRootSettingsState, saving:false});
            gwCall('settings', 'renderGlobalDirectorySettings');
        } else if(allowedRootSettingsState.saving){
            setAllowedRootSettingsState({...allowedRootSettingsState, saving:false});
        }
    }
}
async function loadLocalStorageSettings(){
    try {
        const settings = await apiJsonResponse(assetManagerApi.getStorageSettings());
        if(settings){

            // 回填会改本地库与挂载目录，放行后补一次渲染让左树/面包屑跟上，等价于拆分前
            // 「回填完成再渲染」的可见结果；闸门已开时保持原行为，不额外渲染。
            const appliedAfterGate = !deferredDomainsGateOpen();
            gwCall('settings', 'applyStorageSettingsData', settings).then(() => {
                if(appliedAfterGate) render();
            }).catch(() => null);
        }
    } catch(_) {}
}
async function loadAssetAllowedRootPaths(options={}){
    // 历史索引根（root_xxx）不在本机库清单里，磁盘路径只能从允许根快照取；
    // 快照仅 admin 可读，editor 403 或冷启动未认证失败时不永久缓存空 Map，允许就绪后重试。
    const force = Boolean(options?.force);
    if(force) ((__gw_new) => (setAssetAllowedRootPathsPromise(__gw_new), __gw_new))(null);
    if(assetAllowedRootPathsPromise) return assetAllowedRootPathsPromise;
    const promise = (async () => {
        let succeeded = false;
        try {
            const snapshot = await apiJsonResponse(assetManagerHttp.request('/api/storage-settings/roots', {method:'GET', credentials:'same-origin'}));
            succeeded = true;
            gwCall('settings', 'applyAllowedRootSettingsData', snapshot);
            assetAllowedRootPaths.clear();
            (Array.isArray(snapshot?.roots) ? snapshot.roots : []).forEach(root => {
                const id = String(root?.id || '');
                const path = String(root?.path || '').trim();
                if(id && path) assetAllowedRootPaths.set(id, path);
                if(Array.isArray(root?.aliases)){
                    root.aliases.forEach(alias => {
                        const aliasId = String(alias || '').trim();
                        if(aliasId && path) assetAllowedRootPaths.set(aliasId, path);
                    });
                }
            });
        } catch(_) {}
        if(!succeeded && assetAllowedRootPathsPromise === promise) ((__gw_new) => (setAssetAllowedRootPathsPromise(__gw_new), __gw_new))(null);
        if(succeeded && typeof notifyShellTreeSnapshot === 'function') notifyShellTreeSnapshot();
        return assetAllowedRootPaths;
    })();
    setAssetAllowedRootPathsPromise(promise);
    return promise;
}
async function loadGlobalDirectorySettings(){
    ensureDirectorySettingsPagehide();
    const seq = ((__gw_new) => (setDirectorySettingsLoadSeq(__gw_new), __gw_new))(directorySettingsLoadSeq + 1);
    if(directorySettingsAbortController){ try { directorySettingsAbortController.abort(); } catch(_) {} }
    const controller = typeof AbortController === 'function' ? new AbortController() : null;
    setDirectorySettingsAbortController(controller);
    const isCurrentLoad = () => seq === directorySettingsLoadSeq;
    storageSettingsState.open = true; setDirectorySettingsReady(false); setDirectorySettingsError('');
    Promise.resolve(gwCall('settings', 'renderGlobalDirectorySettings')).catch(() => {});
    try {
        const signalInit = controller ? {signal: controller.signal} : {}; let refreshRootsPromise = Promise.resolve(null);
        const coreLoaded = await withDirectorySettingsTimeout((async () => {
            await loadRegistryPrincipal(); if(!isCurrentLoad()) return null;
            if(!canManageProjectWorkspaceSettings()) throw new Error('仅管理员可查看和修改目录设置');
            if(canManageAllowedRoots()) refreshRootsPromise = apiJsonResponse(assetManagerHttp.request('/api/storage-settings/roots', {method:'GET', credentials:'same-origin', ...signalInit})).catch(() => null);
            return await Promise.all([
                apiJsonResponse(assetManagerApi.getStorageSettings()),
                apiJsonResponse(assetManagerApi.getThumbnailSettings()),
                canManageAllowedRoots() ? apiJsonResponse(assetManagerHttp.request('/api/storage-settings/roots?probe=0', {method:'GET', credentials:'same-origin', ...signalInit})).catch(() => null) : Promise.resolve(null),
            ]);
        })(), 8000, '读取目录设置超时（超过 8 秒），请重试。', controller);
        if(!isCurrentLoad() || !coreLoaded) return;
        const [storage, thumbnail, quickRoots] = coreLoaded;
        Promise.resolve(gwCall('settings', 'applyStorageSettingsData', storage)).catch(() => {});
        if(quickRoots) Promise.resolve(gwCall('settings', 'applyAllowedRootSettingsData', quickRoots)).catch(() => {});
        Promise.resolve(gwCall('settings', 'applyThumbnailSettingsSnapshot', thumbnail, {loading:false})).catch(() => {});
        if(!isCurrentLoad()) return; setDirectorySettingsReady(true); setCurrentStatusText('目录已同步');
        Promise.resolve(gwCall('settings', 'renderGlobalDirectorySettings')).catch(() => {});
        Promise.allSettled([
            refreshRootsPromise.then(probed => { if(isCurrentLoad() && probed){ Promise.resolve(gwCall('settings', 'applyAllowedRootSettingsData', probed)).catch(() => {}); Promise.resolve(gwCall('settings', 'renderGlobalDirectorySettings')).catch(() => {}); } }).catch(() => null),
            apiJsonResponse(assetManagerApi.getRegistryStatus()).then(status => { if(isCurrentLoad() && status) ((__gw_new) => (setRegistryStatus(__gw_new), __gw_new))(status); }).catch(() => null),
            apiJsonResponse(assetManagerApi.getRegistryFacets()).then(facets => { if(isCurrentLoad() && facets) ((__gw_new) => (setRegistryFacets(__gw_new), __gw_new))({ kinds:Array.isArray(facets.kinds)?facets.kinds:registryFacets.kinds, categories:Array.isArray(facets.categories)?facets.categories:registryFacets.categories, tags:Array.isArray(facets.tags)?facets.tags:registryFacets.tags, collections:Array.isArray(facets.collections)?facets.collections:registryFacets.collections, roots:Array.isArray(facets.roots)?facets.roots:registryFacets.roots }); }).catch(() => null),
            apiJsonResponse(assetManagerHttp.request('/api/workspaces', {method:'GET', credentials:'same-origin', ...signalInit})).then(ws => { if(isCurrentLoad() && ws){ Promise.resolve(gwCall('settings', 'applyWorkspaceSnapshot', ws)).catch(() => {}); Promise.resolve(gwCall('settings', 'renderGlobalDirectorySettings')).catch(() => {}); } }).catch(() => null),

        ]).finally(() => { if(directorySettingsAbortController === controller) ((__gw_new) => (setDirectorySettingsAbortController(__gw_new), __gw_new))(null); });
    } catch(error){ if(directorySettingsAbortController === controller) ((__gw_new) => (setDirectorySettingsAbortController(__gw_new), __gw_new))(null); if(!isCurrentLoad()) return; setDirectorySettingsReady(false); setDirectorySettingsError(error?.name === 'AbortError' ? '读取目录设置已取消或超时，请重试。' : (error?.message || '目录设置读取失败')); Promise.resolve(gwCall('settings', 'renderGlobalDirectorySettings')).catch(() => {}); }
}
async function loadPermissionsAllowedRootsSettings(){
    ensureDirectorySettingsPagehide();
    const seq = ((__gw_new) => (setDirectorySettingsLoadSeq(__gw_new), __gw_new))(directorySettingsLoadSeq + 1);
    if(directorySettingsAbortController){ try { directorySettingsAbortController.abort(); } catch(_) {} }
    const controller = typeof AbortController === 'function' ? new AbortController() : null;
    setDirectorySettingsAbortController(controller);
    const isCurrentLoad = () => seq === directorySettingsLoadSeq;
    storageSettingsState.open = true; setDirectorySettingsReady(false); setDirectorySettingsError(''); Promise.resolve(gwCall('settings', 'renderGlobalDirectorySettings')).catch(() => {});
    try {
        const signalInit = controller ? {signal: controller.signal} : {};
        const coreLoaded = await withDirectorySettingsTimeout((async () => { await loadRegistryPrincipal(); if(!isCurrentLoad()) return null; if(!canManageAllowedRoots()) throw new Error('仅管理员可查看和修改允许根权限'); return await Promise.all([apiJsonResponse(assetManagerApi.getStorageSettings()), apiJsonResponse(assetManagerHttp.request('/api/storage-settings/roots?probe=0', {method:'GET', credentials:'same-origin', ...signalInit}))]); })(), 8000, '读取允许根权限超时（超过 8 秒），请重试。', controller);
        if(!isCurrentLoad() || !coreLoaded) return;
        const [storage, quickRoots] = coreLoaded;
        Promise.resolve(gwCall('settings', 'applyStorageSettingsData', storage)).catch(() => {});
        if(quickRoots) Promise.resolve(gwCall('settings', 'applyAllowedRootSettingsData', quickRoots)).catch(() => {});
        if(!isCurrentLoad()) return; setDirectorySettingsReady(true); setCurrentStatusText('权限配置已同步');
        Promise.resolve(gwCall('settings', 'renderGlobalDirectorySettings')).catch(() => {});
        Promise.allSettled([
            apiJsonResponse(assetManagerHttp.request('/api/storage-settings/roots', {method:'GET', credentials:'same-origin', ...signalInit})).then(probed => { if(isCurrentLoad() && probed){ Promise.resolve(gwCall('settings', 'applyAllowedRootSettingsData', probed)).catch(() => {}); Promise.resolve(gwCall('settings', 'renderGlobalDirectorySettings')).catch(() => {}); } }).catch(() => null),
            apiJsonResponse(assetManagerApi.getRegistryFacets()).then(facets => { if(isCurrentLoad() && facets) ((__gw_new) => (setRegistryFacets(__gw_new), __gw_new))({ kinds:Array.isArray(facets.kinds)?facets.kinds:registryFacets.kinds, categories:Array.isArray(facets.categories)?facets.categories:registryFacets.categories, tags:Array.isArray(facets.tags)?facets.tags:registryFacets.tags, collections:Array.isArray(facets.collections)?facets.collections:registryFacets.collections, roots:Array.isArray(facets.roots)?facets.roots:registryFacets.roots }); }).catch(() => null),
            apiJsonResponse(assetManagerHttp.request('/api/workspaces', {method:'GET', credentials:'same-origin', ...signalInit})).then(ws => { if(isCurrentLoad() && ws){ Promise.resolve(gwCall('settings', 'applyWorkspaceSnapshot', ws)).catch(() => {}); Promise.resolve(gwCall('settings', 'renderGlobalDirectorySettings')).catch(() => {}); } }).catch(() => null),
        ]).finally(() => { if(directorySettingsAbortController === controller) ((__gw_new) => (setDirectorySettingsAbortController(__gw_new), __gw_new))(null); });
    } catch(error){ if(directorySettingsAbortController === controller) ((__gw_new) => (setDirectorySettingsAbortController(__gw_new), __gw_new))(null); if(!isCurrentLoad()) return; setDirectorySettingsReady(false); setDirectorySettingsError(error?.name === 'AbortError' ? '读取允许根权限已取消或超时，请重试。' : (error?.message || '允许根权限读取失败')); Promise.resolve(gwCall('settings', 'renderGlobalDirectorySettings')).catch(() => {}); }
}
async function saveAllowedRootRemoval(rootId, options={}){
    const expectedVersion = Number(allowedRootSettingsState.revision || 1);
    return saveAllowedRootsRequest(`/api/storage-settings/roots/${encodeURIComponent(rootId)}`, 'DELETE', {expected_version:expectedVersion}, options);
}
async function saveAllowedRootPurge(rootId, options={}){
    const expectedVersion = Number(allowedRootSettingsState.revision || 1);
    return saveAllowedRootsRequest(`/api/storage-settings/roots/${encodeURIComponent(rootId)}/purge`, 'DELETE', {expected_version:expectedVersion}, options);
}
document.addEventListener('click', event => {
    const target = event.target?.closest?.(
        '[data-storage-root-add],[data-storage-root-delete],[data-storage-root-alias-confirm],' +
        '[data-storage-root-restore],[data-storage-root-purge-prompt],[data-purge-cancel],[data-purge-confirm],[data-resource-folder-remove],' +
        '[data-workspace-mode],[data-workspace-switch],[data-workspace-map-verify],[data-workspace-map-add]'
    );
    if(!target){
        if(event.target?.getAttribute?.('data-modal-backdrop') === 'purge-confirm'){
            setPendingPurgeRoot(null);
            gwCall('settings', 'renderGlobalDirectorySettings');
            return;
        }
        return;
    }
    event.preventDefault();
    if(target.hasAttribute('data-purge-cancel')){
        setPendingPurgeRoot(null);
        gwCall('settings', 'renderGlobalDirectorySettings');
        return;
    }
    const purgePromptId = target.getAttribute('data-storage-root-purge-prompt');
    if(purgePromptId){
        const purgePath = target.getAttribute('data-root-path') || '';
        setPendingPurgeRoot({id: purgePromptId, path: purgePath});
        gwCall('settings', 'renderGlobalDirectorySettings');
        return;
    }
    const workspaceModeId = target.getAttribute('data-workspace-mode');
    if(workspaceModeId){
        void gwCall('settings', 'selectWorkspaceTarget', workspaceModeId);
        return;
    }
    const workspaceSwitchId = target.getAttribute('data-workspace-switch');
    if(workspaceSwitchId){
        void gwCall('settings', 'switchWorkspace', workspaceSwitchId);
        return;
    }
    if(target.hasAttribute('data-workspace-map-verify')){
        void gwCall('settings', 'verifyWorkspaceMapping');
        return;
    }
    if(target.hasAttribute('data-workspace-map-add')){
        void gwCall('settings', 'addWorkspaceMapping');
        return;
    }
    if(allowedRootSettingsState.saving) return;
    const expectedVersion = Number(allowedRootSettingsState.revision || 1);
    const purgeConfirmId = target.getAttribute('data-purge-confirm');
    if(purgeConfirmId){
        const root = allowedRootSettingsState.roots?.find(item => String(item.id) === purgeConfirmId);
        setPendingPurgeRoot(null);
        gwCall('settings', 'renderGlobalDirectorySettings');
        if(root) void gwCall('organize', 'executeResourceFolderAction', root, 'purge', {firstConfirmationSatisfied:true});
        return;
    }
    const resourceFolderRemoveId = target.getAttribute('data-resource-folder-remove');
    if(resourceFolderRemoveId){
        const root = allowedRootSettingsState.roots?.find(item => String(item.id) === resourceFolderRemoveId);
        if(root) void gwCall('organize', 'executeResourceFolderAction', root, 'remove');
        return;
    }
    const restoreRootId = target.getAttribute('data-storage-root-restore');
    if(restoreRootId){
        void saveAllowedRootsRequest(`/api/storage-settings/roots/${encodeURIComponent(restoreRootId)}/restore`, 'POST', {expected_version: expectedVersion});
        return;
    }
    if(target.hasAttribute('data-storage-root-add')){
        const path = String(document.getElementById('allowedRootPath')?.value || '').trim();
        void gwCall('settings', 'registerAllowedRootPath', path);
        return;
    }
    const removeRootId = target.getAttribute('data-storage-root-delete');
    if(removeRootId){
        if(!window.confirm('将该资源文件夹移出资源库？已索引记录和源文件会保留，目录将停止扫描并显示为已移除。')) return;
        void saveAllowedRootsRequest(`/api/storage-settings/roots/${encodeURIComponent(removeRootId)}`, 'DELETE', {expected_version:expectedVersion});
        return;
    }
    const rootId = target.getAttribute('data-storage-root-alias-confirm');
    const path = target.getAttribute('data-storage-root-alias-path') || '';
    if(rootId && path){
        void saveAllowedRootsRequest(`/api/storage-settings/roots/${encodeURIComponent(rootId)}/aliases/confirm`, 'POST', {path, expected_version:expectedVersion});
    }
});
function handleDirectorySettingsClicks(event, target){
const directoryBrowserParent = target.closest?.('[data-server-directory-parent]');
    if(directoryBrowserParent && serverDirectoryBrowserState.parent){
        return (async () => {
        await gwCall('settings', 'loadServerDirectoryBrowser', serverDirectoryBrowserState.parent);
        return;

        })();
    }
const directoryBrowserEnter = target.closest?.('[data-server-directory-enter]');
    if(directoryBrowserEnter){
        return (async () => {
        await gwCall('settings', 'loadServerDirectoryBrowser', directoryBrowserEnter.dataset.serverDirectoryEnter || null);
        return;

        })();
    }
const directoryBrowserMount = target.closest?.('[data-server-directory-mount],[data-server-directory-mount-current]');
    if(directoryBrowserMount){
        return (async () => {
        const pathValue = directoryBrowserMount.dataset.serverDirectoryMount || directoryBrowserMount.dataset.serverDirectoryMountCurrent;
        if(serverDirectoryBrowserState.key === 'boardSource' && typeof serverDirectoryBrowserState.onSelect === 'function'){
            const onSelect = serverDirectoryBrowserState.onSelect;
            setServerDirectoryBrowserState({...serverDirectoryBrowserState, open:false, loading:false, saving:false, error:''});
            await onSelect(pathValue);
            gwCall('settings', 'renderServerDirectoryBrowserHost');
            return;
        }
        await gwCall('settings', 'saveDirectoryPath', serverDirectoryBrowserState.key || 'projects', pathValue, true);
        return;

        })();
    }
const clientDirectoryPicker = target.closest?.('[data-client-directory-picker]');
    if(clientDirectoryPicker){
        return (async () => {
        if(clientSettingBusy) return;
        await gwCall('settings', 'pickClientDirectoryNative');
        return;

        })();
    }
const directoryPicker = target.closest?.('[data-directory-picker]');
    if(directoryPicker){
        return (async () => {
        const key = directoryPicker.dataset.directoryPicker;
        const input = directoryFieldInput(key);
        if(!input || input.readOnly || !canBrowseServerDirectories()) return;
        await gwCall('settings', 'pickServerDirectoryNative', key);
        return;

        })();
    }
    if(target.closest('[data-directory-reload]')){
        return (async () => {
        if(directorySettingsReady && !window.confirm('重新读取将放弃当前未保存的目录修改，是否继续？')) return;
        if(permissionsSettingsPage){ await loadPermissionsAllowedRootsSettings(); return; }
        await loadGlobalDirectorySettings(); return;

        })();
    }
const structureRemove = target.closest?.('[data-registry-structure-remove]');
if(structureRemove){
        event.preventDefault();
        event.stopPropagation();
        openRegistryStructureRemoveDialog(structureRemove.dataset.registryStructureRemove || '', structureRemove);
        return true;
    }
const structureCoverflow = target.closest?.('[data-registry-structure-coverflow]');
if(structureCoverflow){
        event.preventDefault();
        event.stopPropagation();
        openRegistryStructureCoverflow(structureCoverflow.dataset.registryStructureCoverflow || '', structureCoverflow);
        return true;
    }
    return false;
}

export { handleDirectorySettingsClicks, loadAssetAllowedRootPaths, loadGlobalDirectorySettings };
export { loadLocalStorageSettings, loadPermissionsAllowedRootsSettings, saveAllowedRootPurge };
export { saveAllowedRootRemoval, saveAllowedRootsRequest, saveStorageSettings, trapStorageSettingsFocus };
