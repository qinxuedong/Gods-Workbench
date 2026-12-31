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

import { settingsState } from './settings-state.js';
import { renderStorageSettingsModal } from './settings-directory-browser.js';
import { storageKindExists } from './settings-index-jobs.js';
import { ASSET_RACK_COLLAPSED_KEY, ASSET_RACK_EXPANDED_KEY, ASSET_RACK_ROOT_KEY, DEFAULT_LOCAL_LIBRARY_NAME, STORAGE_KIND_LABELS, activeTab, apiJsonResponse, assetRackAutomaticItems, assetRackBoard, assetRackCollapsed, assetRackExpandedFolders, assetRackFolderTree, assetRackRootDiskPath, assetRackRoots, boardFolderSelection, boardSourceSelection, captureRegistryFolderViewState, customBoardFolderParentPaths, gwSetAssetRackCollapsed, loadAssetAllowedRootPaths, localLibraries, refreshRegistryAssets, registryAssets, registryDiskFolderCache, registryDiskFolderLoading, registryDiskFolderPermissionDenied, registryDiskFolderPermissionNoticed, registryIndexedFolders, registryNavFolder, registryNavFolderActive, registryRackSnapshot, registryRegisteredFoldersLoaded, render, root, savedScrollPositions, setRegistryDiskFolderPermissionDenied, setRegistryDiskFolderPermissionNoticed, setRegistryIndexedFolders, setRegistryNavFolder, setRegistryRackSnapshot, setRegistryRegisteredFolders, setRegistryRegisteredFoldersLoaded, setRegistryRootId, setStatus, stageRegistryFolderTransition, storageCleanName, storageSettingsState, takeRegistryFolderTransition, thumbnailGeneratorState } from '../asset-manager.js';
import assetManagerApi from './api.js';

function saveAssetRackCollapsed(collapsed){
    try { localStorage.setItem(ASSET_RACK_COLLAPSED_KEY, collapsed ? '1' : '0'); } catch(_) {}
}

function saveAssetRackExpandedFolders(){
    try { localStorage.setItem(ASSET_RACK_EXPANDED_KEY, JSON.stringify([...assetRackExpandedFolders])); } catch(_) {}
}

function storageKindEntries(){
    const base = [
        {key:'generated', label:STORAGE_KIND_LABELS.generated},
        {key:'upload', label:STORAGE_KIND_LABELS.upload}
    ];
    const libraries = (storageSettingsState.localLibraries?.length ? storageSettingsState.localLibraries : localLibraries)
        .map(lib => ({key:lib.kind || lib.id, label:storageCleanName(lib.name, DEFAULT_LOCAL_LIBRARY_NAME)}));
    return [...base, ...libraries];
}

function storageKindLabel(kind){ return storageKindEntries().find(item => item.key === kind)?.label || STORAGE_KIND_LABELS[kind] || kind; }

async function loadStorageFiles(kind, options={}){
    const append = Boolean(options.append);
    let nextKind = kind || 'generated';
    if(!storageKindExists(nextKind)) nextKind = 'generated';
    if(storageSettingsState.loading || storageSettingsState.loadingMore) return;
    const currentGrid = document.querySelector('[data-storage-file-grid]');
    const keepScrollTop = append && currentGrid ? currentGrid.scrollTop : null;
    storageSettingsState.kind = nextKind;
    if(append){
        if(!storageSettingsState.hasMore) return;
        storageSettingsState.loadingMore = true;
    } else {
        storageSettingsState.items = [];
        storageSettingsState.offset = 0;
        storageSettingsState.total = 0;
        storageSettingsState.hasMore = false;
        storageSettingsState.selected = new Set();
        storageSettingsState.loading = true;
    }
    if(!append) renderStorageSettingsModal();
    try {
        const offset = append ? storageSettingsState.offset : 0;
        const limit = storageSettingsState.pageSize || 80;
        const data = await apiJsonResponse(assetManagerApi.getStorageFiles(storageSettingsState.kind, offset, limit));
        const items = data.items || [];
        storageSettingsState.items = append ? [...storageSettingsState.items, ...items] : items;
        storageSettingsState.offset = offset + items.length;
        storageSettingsState.total = Number(data.total || storageSettingsState.items.length || 0);
        storageSettingsState.hasMore = Boolean(data.has_more);
        storageSettingsState.selected = new Set([...storageSettingsState.selected].filter(id => storageSettingsState.items.some(item => item.id === id)));
    } finally {
        storageSettingsState.loading = false;
        storageSettingsState.loadingMore = false;
        storageSettingsState.restoreScrollTop = keepScrollTop;
        renderStorageSettingsModal();
    }
}

function handleStorageFileGridScroll(event){
    const grid = event.currentTarget;
    if(!grid || storageSettingsState.loading || storageSettingsState.loadingMore || !storageSettingsState.hasMore) return;
    if(grid.scrollTop + grid.clientHeight >= grid.scrollHeight - 260){
        loadStorageFiles(storageSettingsState.kind, {append:true}).catch(err => setStatus(err.message || '加载更多图片失败'));
    }
}

async function deleteSelectedStorageFiles(){
    const selected = storageSettingsState.items.filter(item => storageSettingsState.selected.has(item.id));
    if(!selected.length) return;
    if(!confirm(`确认删除 ${selected.length} 张图片？此操作会删除磁盘文件。`)) return;
    const data = await apiJsonResponse(assetManagerApi.deleteStorageFiles({
        kind:storageSettingsState.kind,
        items:selected.map(item => item.rel),
    }));
    storageSettingsState.selected.clear();
    await loadStorageFiles(storageSettingsState.kind);
    setStatus(`已删除 ${data.removed || 0} 个文件`);
}

async function loadAssetRackDiskFolders(rootId, relPath=''){
    await loadAssetAllowedRootPaths();
    const id = String(rootId || '');
    if(!id) return [];
    if(id === '__automatic__'){
        // 自动归档没有单一物理根：对池内出现过的每个素材根分别浏览（404/无权即缓存空，自然降级）
        const rootIds = [...new Set(assetRackAutomaticItems().map(item => String(item.storage_root_id || '')).filter(Boolean))];
        const groups = await Promise.all(rootIds.map(child => loadAssetRackDiskFolders(child, relPath)));
        return groups.flat();
    }
    const rootPath = assetRackRootDiskPath(id);
    if(!rootPath) return [];
    const key = `${id}::${relPath}`;
    if(registryDiskFolderLoading.has(key)) return registryDiskFolderLoading.get(key);
    if(registryDiskFolderCache.has(key)) return registryDiskFolderCache.get(key) || [];
    const promise = (async () => {
        try {
            const base = rootPath.replace(/\\/g, '/').replace(/\/+$/g, '');
            const target = relPath ? `${base}/${relPath}` : base;
            const response = await apiClient.fetch(`/api/storage-settings/browse?path=${encodeURIComponent(target)}`, {credentials:'same-origin'});
            const data = await response.json().catch(() => ({}));
            if(!response.ok){
                //  非 admin 浏览磁盘目录被拒（403）时显式登记，不再静默
                if(response.status === 403){
                    setRegistryDiskFolderPermissionDenied(true);
                }
                registryDiskFolderCache.set(key, []);
                return [];
            }
            const excludedDirs = new Set(['god-recycler', 'god-cache', '.gods-workbench', String(thumbnailGeneratorState?.cacheFolder || '').trim().toLowerCase()].filter(Boolean));
            const entries = (Array.isArray(data?.directories) ? data.directories : []).map(item => {
                const abs = String(item?.path || '').replace(/\\/g, '/').replace(/\/+$/g, '');
                const rel = abs.startsWith(`${base}/`) ? abs.slice(base.length + 1) : String(item?.name || '');
                return {name: String(item?.name || rel), rel: rel.replace(/^\/+|\/+$/g, '')};
            }).filter(item => item.rel && !item.rel.split('/').some(seg => excludedDirs.has(seg.toLowerCase())));
            registryDiskFolderCache.set(key, entries); return entries;
        } catch(_) {
            registryDiskFolderCache.set(key, []);
            return [];
        }
    })();
    registryDiskFolderLoading.set(key, promise);
    void promise.finally(() => registryDiskFolderLoading.delete(key));
    return promise;
}

function assetRackFolderKeys(){
    const keys = [];
    assetRackRoots().forEach(root => {
        keys.push(`${root.id}::${ASSET_RACK_ROOT_KEY}`);
        customBoardFolderParentPaths(assetRackFolderTree(root.id)).forEach(path => keys.push(`${root.id}::${path}`));
    });
    return keys;
}

async function loadAssetRackRegisteredFolders(force=false){
    if(settingsState.registryRegisteredFoldersLoading) return;
    if(registryRegisteredFoldersLoaded && !force) return;
    settingsState.registryRegisteredFoldersLoading = true;
    try {
        const data = await apiJsonResponse(assetManagerApi.getRegistryFolders(''));
        setRegistryRegisteredFolders(Array.isArray(data?.folders) ? data.folders : []);
        setRegistryIndexedFolders(Array.isArray(data?.indexed_folders) ? data.indexed_folders : []);
        setRegistryRegisteredFoldersLoaded(true);
    } catch(_) {
        setRegistryRegisteredFoldersLoaded(true);
    } finally {
        settingsState.registryRegisteredFoldersLoading = false;
    }
    // 总览态同样合并磁盘真实子目录（含空目录）； 403 时提示条需一次强制重绘
    const rootIds = assetRackRoots().map(root => String(root.id || '')).filter(Boolean);
    const diskResults = await Promise.all(rootIds.map(rootId => loadAssetRackDiskFolders(rootId)));
    if(registryDiskFolderPermissionDenied && !registryDiskFolderPermissionNoticed){
        setRegistryDiskFolderPermissionNoticed(true);
        if(activeTab === 'registry' || assetRackBoard()) render();
        return;
    }
    if((activeTab === 'registry' || assetRackBoard()) && (registryIndexedFolders.length || diskResults.some(entries => entries.length))) render();
}

function setAssetRackCollapsed(collapsed){
    gwSetAssetRackCollapsed(Boolean(collapsed));
    saveAssetRackCollapsed(assetRackCollapsed);
    render();
}

function toggleAssetRackFolder(key){
    const value = String(key || '');
    if(!value) return;
    if(assetRackExpandedFolders.has(value)){
        assetRackExpandedFolders.delete(value);
    } else {
        assetRackExpandedFolders.add(value);
        // 展开时懒加载该层级的磁盘子目录（含空目录）；有新增才重绘
        const separator = value.indexOf('::');
        const rootId = separator > 0 ? value.slice(0, separator) : '';
        const path = separator > 0 ? value.slice(separator + 2) : '';
        if(path){
            //  加载完成即重绘（无论有无子目录），呈现深层子目录或「空」标记
            void loadAssetRackDiskFolders(rootId, path).then(() => {
                if(assetRackExpandedFolders.has(value)) render();
            });
        }
    }
    saveAssetRackExpandedFolders();
    render();
}

function toggleAssetRackFoldersAll(){
    const keys = assetRackFolderKeys();
    if(!keys.length) return;
    const allExpanded = keys.every(key => assetRackExpandedFolders.has(key));
    keys.forEach(key => { if(allExpanded) assetRackExpandedFolders.delete(key); else assetRackExpandedFolders.add(key); });
    saveAssetRackExpandedFolders();
    render();
}

function selectAssetRackFolder(rootId, path, { force=false }={}){
    const stagedTransition = typeof takeRegistryFolderTransition === 'function' ? takeRegistryFolderTransition() : null, committedView = stagedTransition?.previousView || (typeof captureRegistryFolderViewState === 'function' ? captureRegistryFolderViewState() : null), onCommit = stagedTransition?.onCommit || null, root = String(rootId || '');
    const folder = path === '__root__' ? '__root__' : String(path || '').replace(/\\/g, '/').replace(/^\/+|\/+$/g, '');
    const board = assetRackBoard();
    if(board){
        if(!registryRackSnapshot) setRegistryRackSnapshot(registryAssets.slice());
        const currentRoot = String(boardSourceSelection[board.id] || '');
        const currentFolder = String(boardFolderSelection[board.id] || '');
        const same = currentRoot === root && currentFolder === folder;
        if(force && same){
            // 幂等模式：保持选中，不 toggle 清空
        } else {
            boardSourceSelection[board.id] = same ? '' : root;
            boardFolderSelection[board.id] = same ? '' : folder;
        }
        if(!board.sourceBoard) setRegistryRootId('');
        if(!same && folder && folder !== '__root__'){
            const segments = folder.split('/').filter(Boolean);
            segments.slice(0, -1).forEach((_segment, index) => assetRackExpandedFolders.add(`${root}::${segments.slice(0, index + 1).join('/')}`));
            saveAssetRackExpandedFolders();
        }
        savedScrollPositions.registry = 0;
        if(typeof stageRegistryFolderTransition === 'function') stageRegistryFolderTransition(committedView, onCommit); refreshRegistryAssets(true, {reuseCache:true}).catch(err => setStatus(err.message || '加载目录失败'));
        return;
    }
    const same = registryNavFolder.rootId === root && registryNavFolder.path === folder;
    if(force && same){
        // 幂等模式：保持选中，不 toggle 清空
    } else {
        setRegistryNavFolder(same ? {rootId:'', path:''} : {rootId:root, path:folder});
    }
    if(!same && folder){
        // 选中子目录时逐级展开父链，避免节点被折叠隐藏
        const segments = folder.split('/').filter(Boolean);
        segments.slice(0, -1).forEach((_segment, index) => assetRackExpandedFolders.add(`${root}::${segments.slice(0, index + 1).join('/')}`));
        saveAssetRackExpandedFolders();
    }
    savedScrollPositions.registry = 0;
    if(typeof stageRegistryFolderTransition === 'function') stageRegistryFolderTransition(committedView, onCommit); refreshRegistryAssets(true, {reuseCache:true}).catch(err => setStatus(err.message || '加载目录失败'));
}

function clearAssetRackFolder({refresh=true}={}){
    const committedView = typeof captureRegistryFolderViewState === 'function' ? captureRegistryFolderViewState() : null, board = assetRackBoard();
    if(board){
        if(!boardSourceSelection[board.id] && !boardFolderSelection[board.id]) return;
        boardSourceSelection[board.id] = '';
        boardFolderSelection[board.id] = '';
        if(!board.sourceBoard) setRegistryRootId('');
        setRegistryRackSnapshot(null);
        savedScrollPositions.registry = 0;
        if(refresh){ if(typeof stageRegistryFolderTransition === 'function') stageRegistryFolderTransition(committedView); refreshRegistryAssets(true, {reuseCache:true}).catch(err => setStatus(err.message || '加载目录失败')); }
        return;
    }
    if(!registryNavFolderActive()) return;
    setRegistryNavFolder({rootId:'', path:''});
    savedScrollPositions.registry = 0;
    if(refresh){ if(typeof stageRegistryFolderTransition === 'function') stageRegistryFolderTransition(committedView); refreshRegistryAssets(true, {reuseCache:true}).catch(err => setStatus(err.message || '加载目录失败')); }
}

async function createAssetRackFolder(rootId){
    const root = String(rootId || '').trim();
    if(!root){ setStatus('请先选择素材库根目录'); return; }
    const name = String(window.prompt('新建文件夹名称', '新文件夹') || '').trim().slice(0, 120);
    if(!name) return;
    try {
        // 登记按 parent_id === root_id 归属根目录，统一在根层登记，保证刷新后仍可归属展示
        await apiJsonResponse(assetManagerApi.createRegistryFolder({root_id:root, parent:root, name}));
        await loadAssetRackRegisteredFolders(true);
        assetRackExpandedFolders.add(`${root}::${ASSET_RACK_ROOT_KEY}`);
        assetRackExpandedFolders.add(`${root}::${name}`);
        saveAssetRackExpandedFolders();
        render();
        setStatus(`已登记文件夹“${name}”`);
    } catch(err){
        setStatus(err.message || '新建文件夹失败');
    }
}

export { saveAssetRackCollapsed, saveAssetRackExpandedFolders, storageKindEntries, storageKindLabel, loadStorageFiles, handleStorageFileGridScroll, deleteSelectedStorageFiles, loadAssetRackDiskFolders, assetRackFolderKeys, loadAssetRackRegisteredFolders, setAssetRackCollapsed, toggleAssetRackFolder, toggleAssetRackFoldersAll, selectAssetRackFolder, clearAssetRackFolder, createAssetRackFolder };
