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

import { organizeState } from './organize-state.js';
import { confirmPhysicalRootReuseModal, confirmResourceFolderPurge, finalizeReusedPhysicalRoot } from './organize-dialogs.js';
import { fetchPhysicalRootAliasSuggestions, syncRemovedResourceFolderLibraries } from './organize-folders-actions.js';
import { normalizeAssetState, showAssetOrganizeToast } from './organize-folders-render.js';
import { ASSET_BOARD_SETTINGS_KEY, SYSTEM_ASSET_BOARDS, activeAssetCategory, activeAssetClassEntry, activeAssetClassFilter, activeAssetLibrary, activeTab, apiJsonResponse, applyRegistryAssetResponse, applyRegistryFilterDefinition, assetBoardById, assetCategories, assetKind, assetLibrary, assetTreeExpanded, assetTreeSelectedKey, canManageAllowedRoots, directorySettingsPage, ensureBuiltinLutsRegistered, escapeAttr, escapeHtml, invalidateAllowedRootMutation, loadAssetAllowedRootPaths, localLibraries, notifyShellTreeSnapshot, parseAssetClassFilterKey, permissionsSettingsPage, promptLibrary, readScriptWorkspaceAssets, refreshIcons, refreshRegistryAssets, refreshRegistryFacetData, registryAssets, registryAssetsQueryCache, registryExcludeTags, registryFacets, registryGroupSimilar, registryIncludeTags, registryProjectFilterId, registryQueryString, registryRequestSeq, registrySelectedIds, registryStatus, reindexAssetSource, render, renderAssetTreePanel, renderBoardNavigation, reportRegistryWriteRefreshFailure, resetRegistryScroll, root, saveAllowedRootPurge, saveAllowedRootRemoval, saveAssetTreeState, scriptArchiveItems, selectedAssetIds, selectedCanvasAssetIds, selectedLocalIds, selectedLocalUploadIds, selectedPromptIds, selectedWorkflowIds, setActiveProjectId, setActiveTab, setAssetLibrary, setAssetTreeSelectedKey, setBoardNavigationState, setPromptLibrary, setRegistryAssets, setRegistryBulkPanel, setRegistryDetail, setRegistryKind, setRegistryLoading, setRegistryManageMode, setRegistryNavFolder, setRegistryPageLoading, setRegistryProjectEntityFilter, setRegistryProjectFilterId, setRegistryQuery, setRegistryRackSnapshot, setRegistryRecentDays, setRegistryRequestSeq, setRegistryRootId, setRegistrySelectionAnchorId, setRegistryStatCategory, setRegistryStatus, setRegistryTotal, setRegistryTotalKnown, setSelectedRegistryAssetId, setStatus, storageCleanName, storageSettingsState } from '../asset-manager.js';
import { GW_DEFERRED } from './state.js';
import { applyStorageSettingsData } from './settings-directory-browser.js';
import { ensureCreateLibraryPathAllowedRoot, storageNewExtraId } from './settings-roots.js';
import { clearAssetRackFolder } from './settings-storage.js';
import assetManagerApi from './api.js';
import { formatDate } from './formatters.js';
import { pathCompareKey } from './path-utils.js';

function renderScriptAssetsManager(){
    const items = scriptArchiveItems.length ? scriptArchiveItems : readScriptWorkspaceAssets();
    const cards = items.map(item => {
        const title = escapeHtml(item.title || item.name || '未命名剧本');
        const date = escapeHtml(formatDate(item.createdAt));
        const preview = escapeHtml(String(item.content || '').replace(/\s+/g, ' ').slice(0, 180) || '暂无正文预览');
        const fileName = escapeHtml(item.name || '剧本.md');
        const projectId = escapeHtml(item.projectId || '未绑定项目');
        const itemId = escapeAttr(item.id || '');

        return `<article class="script-asset-card">
            <div class="script-card-header">
                <span class="script-format-badge">MD</span>
                <span class="script-date">${date}</span>
            </div>
            <div class="script-card-body">
                <h3 class="script-card-title">${title}</h3>
                <p class="script-card-preview">${preview}</p>
            </div>
            <div class="script-card-meta">
                <span class="script-meta-file"><i data-lucide="file-text"></i>${fileName}</span>
                <span class="script-meta-project"><i data-lucide="folder"></i>${projectId}</span>
            </div>
            <div class="script-card-actions">
                <button type="button" class="hw-btn hw-btn-gold" data-script-open="${itemId}">
                    <i data-lucide="pencil"></i><span>继续创作</span>
                </button>
                <button type="button" class="hw-btn" data-script-copy="${itemId}">
                    <i data-lucide="copy"></i><span>复制正文</span>
                </button>
            </div>
        </article>`;
    }).join('');

    root.innerHTML = `${renderAssetTreePanel()}}<section class="asset-workspace-panel script-assets-panel">
        <header class="asset-workspace-panel-head">
            <div>
                <span class="asset-panel-kicker">WRITING ARCHIVE</span>
                <h2>剧本资产</h2>
                <p>每次完成的剧本都会以 Markdown 版本归档，审核意见和剧集上下文保持可追踪。</p>
            </div>
            <button type="button" class="asset-primary-action" data-script-create>
                <i data-lucide="plus"></i><span>创作剧本</span>
            </button>
        </header>
        ${items.length
            ? `<div class="script-asset-grid">${cards}</div>`
            : `<div class="script-assets-empty">
                <i data-lucide="file-text"></i>
                <h3>还没有剧本资产</h3>
                <p>在剧集四步工作流中完成剧本并保存，Markdown 会自动出现在这里。</p>
                <button type="button" class="asset-primary-action" data-script-create>
                    <i data-lucide="plus"></i><span>创作第一份剧本</span>
                </button>
            </div>`}
    </section>`;
    refreshIcons();
}

function resetBoardSelections(){
    registrySelectedIds.clear();
    setSelectedRegistryAssetId('');
    setRegistryDetail(null);
    setRegistryManageMode(false);
    setRegistrySelectionAnchorId('');
    setRegistryBulkPanel('');
    selectedAssetIds.clear();
    selectedWorkflowIds.clear();
    selectedPromptIds.clear();
    selectedLocalIds.clear();
    selectedLocalUploadIds.clear();
    selectedCanvasAssetIds.clear();
}

async function activateAssetBoard(requestedId){
    resetRegistryScroll();
    const id = assetBoardById(requestedId) ? requestedId : 'registry';
    const board = assetBoardById(id);
    if(!board) return;
    const previousTab = activeTab;
    setActiveTab(id);
    if(previousTab === 'lut' && id !== 'lut'){
        GW_DEFERRED?.lut?.cancelLutAsyncOperations?.();
    }
    setRegistryRackSnapshot(null);
    setRegistryRequestSeq(registryRequestSeq + 1);
    setRegistryPageLoading(false);
    resetBoardSelections();
    renderBoardNavigation();
    if(id === 'projects'){
        // 进入项目视图：清空前置分类/标签筛选，初始化为全部项目素材
        setRegistryStatCategory('');
        setRegistryKind('');
        setRegistryQuery('');
        setRegistryRecentDays(0);
        registryIncludeTags.clear();
        registryExcludeTags.clear();
        setRegistryNavFolder({rootId:'', path:''});
        setRegistryRootId('');
        setRegistryProjectEntityFilter(null);
        if(!registryProjectFilterId) setRegistryProjectFilterId('__all__');
        const queryKey = registryQueryString();
        const cached = registryAssetsQueryCache.get(queryKey);
        if(cached) applyRegistryAssetResponse(cached);
        else { setRegistryAssets([]); setRegistryTotal(null); setRegistryTotalKnown(false); }
        setRegistryLoading(!cached);
        render();
        refreshRegistryAssets(false).then(() => { if(activeTab === id) render(); }).catch(err => setStatus(err.message || '项目素材加载失败'));
        return;
    }
    if(id !== 'projects' && registryProjectFilterId === '__all__'){
        setRegistryProjectFilterId('');
    }
    if(board.preset === 'lut' || (board.kinds || []).includes('lut')){
        try { await ensureBuiltinLutsRegistered(); } catch(err){ setStatus(err.message || '内置 LUT 登记失败'); }
    }
    if(id === 'lut'){
        // LUT 库是独立子页面：按 kind=lut 取数，客户端再按 .cube 收口。
        try { await ensureBuiltinLutsRegistered(); } catch(err){ setStatus(err.message || '内置 LUT 登记失败'); }
        applyRegistryFilterDefinition({kind:'lut'});
        const queryKey = registryQueryString();
        const cached = registryAssetsQueryCache.get(queryKey);
        if(cached) applyRegistryAssetResponse(cached);
        else { setRegistryAssets([]); setRegistryTotal(null); setRegistryTotalKnown(false); }
        setRegistryLoading(!cached);
        render();
        if(!cached){
            refreshRegistryAssets(false).then(() => { if(activeTab === id) render(); }).catch(err => setStatus(err.message || 'LUT 库加载失败'));
        }
        return;
    }
    // 点击「资产总览」彻底清除库/目录/分类/标签筛选，回到资产库首页
    if(board.id === 'registry'){
        clearAssetRackFolder();
        setRegistryNavFolder({rootId:'', path:''});
        setRegistryRootId('');
        setRegistryStatCategory('');
        setRegistryProjectFilterId('');
        setRegistryProjectEntityFilter(null);
        setActiveProjectId('');
        setAssetTreeSelectedKey('registry');
        applyRegistryFilterDefinition({groupSimilar:registryGroupSimilar});
        const queryKey = registryQueryString();
        const cached = registryAssetsQueryCache.get(queryKey);
        if(cached) applyRegistryAssetResponse(cached);
        else { setRegistryAssets([]); setRegistryTotal(null); setRegistryTotalKnown(false); }
        setRegistryLoading(!cached);
        render();
        saveAssetTreeState();
        notifyShellTreeSnapshot();
        try {
            await refreshRegistryAssets(false);
            if(activeTab === id) render();
        } catch(err){
            setStatus(err.message || '资产库加载失败');
        }
        notifyShellTreeSnapshot();
        return;
    }
    render();
}

//  M3：相对路径归一（分隔符统一、去首尾斜杠、casefold）。
function normalizeRelativePath(value=''){
    return String(value || '').trim().replace(/\\/g, '/').replace(/^\/+|\/+$/g, '').toLowerCase();
}

//  M3（审核建议）：单段相对名 + id 链解析结果的整段结尾匹配。
//   通用：absNorm.endsWith('/' + relNorm)
//   盘符根下：结构校验 /^[a-z]:\/[^/]+$/ 后用切片/全等比较（禁止拼正则，目录名含正则元字符不误匹配）
function matchesRelativePathSegment(relNorm, resolvedPath=''){
    const absNorm = normalizeRelativePath(resolvedPath);
    if(!absNorm || !relNorm) return false;
    if(absNorm === relNorm) return true;
    if(absNorm.endsWith(`/${relNorm}`)) return true;
    return /^[a-z]:\/[^/]+$/.test(absNorm) && absNorm.slice(3) === relNorm;
}

//  重要 2 / B4：合并写——只覆盖传入的 migrationPatch 字段，绝不整键覆盖他标签写入。
function writePersistedBoardNavigation(customBoards, migrationPatch){
    const base = (() => {
        try { return JSON.parse(localStorage.getItem(ASSET_BOARD_SETTINGS_KEY) || '{}') || {}; }
        catch(_) { return {}; }
    })();
    const nextState = {
        ...base,
        order:SYSTEM_ASSET_BOARDS.map(item => item.id),
        hidden:[],
        customBoards,
        migration:{...(typeof base.migration === 'object' && base.migration ? base.migration : {}), ...migrationPatch},
    };
    setBoardNavigationState(nextState);
    try { localStorage.setItem(ASSET_BOARD_SETTINGS_KEY, JSON.stringify(nextState)); } catch(_) {}
    return nextState;
}

function invalidateResourceFolderAction(){
    if(!organizeState.resourceFolderInternalViewSwitch){
        organizeState.resourceFolderActionSeq += 1;
        invalidateAllowedRootMutation();
    }
}

function resolveResourceFolderIdentity(rootTarget={}){
    const candidates = [rootTarget.id, rootTarget.rootId, ...(Array.isArray(rootTarget.aliases) ? rootTarget.aliases : [])]
        .map(value => String(value || '').trim()).filter(Boolean);
    const isAllowedRootId = value => /^root_[a-f0-9]{24}$/i.test(value);
    const isSourceId = value => /^local_extra_[a-z0-9]+(?:_[a-z0-9]+)?$/i.test(value);
    const normalizePath = value => String(value || '').split(String.fromCharCode(92)).join('/').replace(/\/+$/, '').toLocaleLowerCase();
    const facetFor = (ids) => (registryFacets.roots || []).find(item =>
        [item.id, ...(item.aliases || [])].map(String).some(value => ids.includes(value)));
    // 外壳侧栏的树节点可能只带登记来源身份（local_extra_*）——facet 组的别名里才有
    // 允许根身份（root_*）。按 id/别名命中同组后再取，避免误报「无法识别资源文件夹身份」。
    const groupIds = (facet) => facet ? [facet.id, ...(facet.aliases || [])].map(String).filter(Boolean) : [];
    const pool = [...new Set([...candidates, ...groupIds(facetFor(candidates))])];
    const allowedRootId = pool.find(isAllowedRootId) || '';
    let sourceId = pool.find(isSourceId) || '';
    if(allowedRootId && !sourceId){
        const targetPath = normalizePath(rootTarget.path);
        const facet = facetFor([allowedRootId]) || (targetPath ? (registryFacets.roots || []).find(item =>
            normalizePath(item.path) === targetPath) : null);
        sourceId = groupIds(facet).find(isSourceId) || '';
    }
    return allowedRootId ? {allowedRootId, sourceId} : null;
}

async function executeResourceFolderAction(rootTarget, action, options = {}){
    if(!['remove', 'purge'].includes(action)) return {status:'invalid-action'};
    const identity = resolveResourceFolderIdentity(rootTarget);
    if(!identity){
        const error = new Error('无法识别资源文件夹身份，请刷新清单后重试');
        setStatus(error.message);
        showAssetOrganizeToast(error.message);
        return {status:'invalid-target', error};
    }
    if(!canManageAllowedRoots()) return {status:'forbidden'};
    if(organizeState.resourceFolderActionBusy) return {status:'busy'};
    const token = ++organizeState.resourceFolderActionSeq;
    organizeState.resourceFolderActionBusy = token;
    const current = () => organizeState.resourceFolderActionBusy === token && organizeState.resourceFolderActionSeq === token;
    try {
        const confirmed = action === 'remove'
            ? window.confirm(`将“${rootTarget.name || rootTarget.path || '资源文件夹'}”移出资源库？此操作不会删除源文件。`)
            : confirmResourceFolderPurge(rootTarget, Boolean(options.firstConfirmationSatisfied));
        if(!confirmed){
            if(organizeState.resourceFolderActionBusy === token) organizeState.resourceFolderActionBusy = '';
            return {status:'cancelled'};
        }
        if(!current()) return {status:'stale'};
        if(action === 'remove'){
            const result = await saveAllowedRootRemoval(identity.allowedRootId, {throwOnError:true});
            if(!current()) return {status:'stale'};
            removeResourceFolderViewState(rootTarget, identity); if(typeof loadAssetAllowedRootPaths === 'function') void loadAssetAllowedRootPaths({force:true}).then(() => typeof notifyShellTreeSnapshot === 'function' && notifyShellTreeSnapshot()).catch(() => null);
            setStatus('资源文件夹已移出资源库');
            return {status:'removed', result};
        }
        const result = await saveAllowedRootPurge(identity.allowedRootId, {throwOnError:true});
        if(!current()) return {status:'stale'};
        removeResourceFolderViewState(rootTarget, identity); if(typeof loadAssetAllowedRootPaths === 'function') void loadAssetAllowedRootPaths({force:true}).then(() => typeof notifyShellTreeSnapshot === 'function' && notifyShellTreeSnapshot()).catch(() => null);
        setStatus('资源文件夹索引已清除');
        return {status:'purged', result};
    } catch(error){
        if(current()){
            setStatus(error?.message || '资源文件夹操作失败');
            showAssetOrganizeToast(error?.message || '资源文件夹操作失败');
        }
        return {status:current() ? 'failed' : 'stale', error};
    } finally {
        if(organizeState.resourceFolderActionBusy === token) organizeState.resourceFolderActionBusy = '';
    }
}

function removeResourceFolderViewState(rootTarget, identity){
    registryAssetsQueryCache.clear();
    const ids = new Set([identity.allowedRootId, identity.sourceId].filter(Boolean));
    (registryFacets.roots || []).forEach(root => {
        const candidates = [root.id, ...(root.aliases || [])].map(String).filter(Boolean);
        if(candidates.some(id => ids.has(id))) candidates.forEach(id => ids.add(id));
    });
    registryFacets.roots = (registryFacets.roots || []).filter(root =>
        ![root.id, ...(root.aliases || [])].some(id => ids.has(String(id || ''))));
    setRegistryAssets(registryAssets.filter(item =>
        !ids.has(String(item.storage_root_id || '')) && !ids.has(String(item.root_id || ''))));
    if(registryStatus?.overview?.roots){
        registryStatus.overview.roots = registryStatus.overview.roots.filter(root =>
            ![root.id, ...(root.aliases || [])].some(id => ids.has(String(id || ''))));
    }
    const rootKeys = [...ids, rootTarget.rootId].filter(Boolean).map(String);
    if(rootTarget.key) assetTreeExpanded.delete(rootTarget.key);
    rootKeys.forEach(rootId => assetTreeExpanded.delete(`mine:root:${rootId}::__root__`));
    const selectedWithinRoot = rootKeys.some(rootId => String(assetTreeSelectedKey || '').startsWith(`mine:root:${rootId}`));
    if(activeTab === `source_library_${identity.sourceId}` || selectedWithinRoot){
        organizeState.resourceFolderInternalViewSwitch = true;
        try { setActiveTab('registry'); }
        finally { organizeState.resourceFolderInternalViewSwitch = false; }
        setAssetTreeSelectedKey('');
    }
    if(!directorySettingsPage && !permissionsSettingsPage){
        void refreshRegistryFacetData().catch(error => reportRegistryWriteRefreshFailure('资源文件夹已更新，但目录计数刷新失败', error));
        void refreshRegistryAssets().catch(error => reportRegistryWriteRefreshFailure('资源文件夹已更新，但列表刷新失败', error));
    }
    if(typeof syncRemovedResourceFolderLibraries === 'function') syncRemovedResourceFolderLibraries(ids); render(); if(typeof notifyShellTreeSnapshot === 'function') notifyShellTreeSnapshot();
}

//  用户自定义资源库看板的创建、编辑、来源绑定管理逻辑已全部移除；
// 添加资源文件夹统一复用 attachPathToAssetBoard('', name, path, options)。
function acceptedAssetIndexJobId(result){
    if(result?.ok !== true){
        const error = result?.error;
        const message = typeof error === 'string' ? error : error?.message;
        throw new Error(message || '索引任务提交失败');
    }
    const jobId = result.data?.job_id;
    if(typeof jobId !== 'string' || !jobId.trim()) throw new Error('索引任务未返回有效任务编号');
    return jobId.trim();
}

async function attachPathToAssetBoard(boardId, sourceName, path, options={}){
    const cleanPath = String(path || '').trim();
    if(!cleanPath) throw new Error('未填写素材路径，已跳过索引');
    // （M4/M7）：先只读探测物理等价根并完成复用确认，显式新建分支才写允许根；
    // 全程透传代际守卫 isStale，外层关闭或用户取消时零写入、零孤儿弹窗。
    const isStale = typeof options?.isStale === 'function' ? options.isStale : () => false;
    const settings = await apiJsonResponse(assetManagerApi.getStorageSettings());
    if(isStale()) return null;
    applyStorageSettingsData(settings || {});
    const known = localLibraries.find(lib => pathCompareKey(lib.path) === pathCompareKey(cleanPath));
    let source = known ? {id:known.id, name:storageCleanName(sourceName || known.name, known.name), path:known.path} : null;
    let accepted = null;
    if(!source){
        // 物理等价根建议查询不再静默吞错；命中活跃/历史 removed 根强制确认复用。
        const suggestionData = await fetchPhysicalRootAliasSuggestions(cleanPath);
        if(isStale()) return null;
        const candidates = Array.isArray(suggestionData?.candidates) ? suggestionData.candidates : [];
        let forceCreateNew = false;
        if(candidates.length){
            if(options?.silentMigration){
                const aliasErr = new Error('发现映射盘/UNC 别名候选，请手动添加资源文件夹并确认');
                aliasErr.migrationCode = 'ALIAS_SUGGESTION';
                throw aliasErr;
            }
            const choice = await confirmPhysicalRootReuseModal(cleanPath, candidates, suggestionData?.revision, {isStale, signal:options?.signal});
            if(!choice || isStale()) return null;
            if(choice.action === 'create_new'){
                forceCreateNew = true;
            } else if(choice?.confirmation?.bound){
                source = await finalizeReusedPhysicalRoot(choice, sourceName, cleanPath, {isStale});
                if(!source || isStale()) return null;
            } else {
                return null;
            }
        }
        if(source && !forceCreateNew){ void 0;
        } else {
            const allowed = options.atomicRegistration ? true : await ensureCreateLibraryPathAllowedRoot(cleanPath);
            if(!allowed) return null;
            if(isStale()) return null;
            const id = storageNewExtraId();
            const cleanName = storageCleanName(sourceName, '用户素材');
            //  §6.1：attemptKey 挂确认会话——同会话自动重试复用同一键，
            // 服务端 job 提交幂等命中；新确认（重新点击）生成新键。
            const nonce = globalThis.crypto?.randomUUID?.() || `${Date.now()}-${Math.random().toString(36).slice(2)}`;
            const attemptKey = `asset-register:${id}:${nonce}`;
            const payload = {
                background:true,
                hash_files:true,
                max_files:250000,
                roots:[id],
                register_root:{id, name:cleanName, path:cleanPath, expected_version:Number(storageSettingsState.revision || 1), authorize_root:Boolean(options.atomicRegistration)},
            };
            setStatus(`正在校验并登记素材库“${cleanName}”…`);
            let lastError = null;
            for(let attempt = 0; attempt < 2; attempt++){
                try {
                    accepted = await apiJsonResponse(assetManagerApi.registerAssetRoot(payload, {headers:{'Idempotency-Key':attemptKey}}));
                    lastError = null;
                    break;
                } catch(err){
                    lastError = err;
                    // §6.1：仅网络错误/5xx 自动重试一次并复用同一 attemptKey；
                    // 4xx（含 VERSION_CONFLICT）不自动重试。
                    const retriable = !Number(err?.status) || Number(err.status) >= 500;
                    if(attempt === 0 && retriable) continue;
                    break;
                }
            }
            if(lastError){
                if(lastError?.code === 'ASSET_ROOT_ALREADY_REGISTERED'){
                    // §6.4 RESOLVING：刷新 settings 并按 pathCompareKey 解析现存身份，
                    // 以已登记身份完成流程（不重复登记）。
                    const saved = await apiJsonResponse(assetManagerApi.getStorageSettings());
                    applyStorageSettingsData(saved || {});
                    const existing = localLibraries.find(lib => pathCompareKey(lib.path) === pathCompareKey(cleanPath));
                    if(!existing) throw lastError;
                    source = {id:existing.id, name:storageCleanName(sourceName || existing.name, existing.name || '用户素材'), path:existing.path};
                } else if(lastError?.code === 'PATH_OUTSIDE_ALLOWED_ROOTS'){
                    // 非管理员路径未授权 → 明确提示，不显示成功。
                    //  M1/M2：抛出点显式挂 migrationCode，文案归一化不依赖后端原始 message。
                    const permErr = new Error('该文件夹尚未授权，请联系管理员');
                    permErr.migrationCode = 'PERMISSION_DENIED';
                    throw permErr;
                } else {
                    throw lastError;
                }
            } else {
                const saved = await apiJsonResponse(assetManagerApi.getStorageSettings());
                applyStorageSettingsData(saved || {});
                const created = localLibraries.find(lib => lib.id === id) || localLibraries.find(lib => pathCompareKey(lib.path) === pathCompareKey(cleanPath));
                source = {id:created?.id || id, name:created?.name || cleanName, path:created?.path || cleanPath};
            }
        }
    } else {
        //  §6.2：known 命中必提交纯 reindex（与 existingId 分支同口径）——
        // 重复添加与「登记成功但索引提交失败」的恢复统一，不重复登记、不重复写允许根。
        setStatus(`正在重建“${source.name}”索引…`);
        const reindexed = await reindexAssetSource(source.id);
        source.job_id = acceptedAssetIndexJobId(reindexed);
    }
    if(accepted?.job_id){
        source.job_id = accepted.job_id;
    }
    return source;
}

async function refreshCASReadState(){
    if(organizeState.casRefreshInFlight) return;
    organizeState.casRefreshInFlight = true;
    try {
        const results = await Promise.allSettled([
            apiJsonResponse(assetManagerApi.getAssetLibrary()),
            apiJsonResponse(assetManagerApi.getPromptLibraries()),
            apiJsonResponse(assetManagerApi.getPromptLibraryItems()),
            apiJsonResponse(assetManagerApi.getRegistryStatus()),
        ]);
        if(results[0].status === 'fulfilled') setAssetLibrary(results[0].value.library || assetLibrary);
        if(results[1].status === 'fulfilled') setPromptLibrary(results[1].value.library || promptLibrary);
        if(results[2].status === 'fulfilled') organizeState.promptItemSnapshot = results[2].value;
        if(results[3].status === 'fulfilled') setRegistryStatus(results[3].value);
        await Promise.allSettled([refreshRegistryAssets(false), refreshRegistryFacetData()]);
        normalizeAssetState();
        render();
    } finally {
        organizeState.casRefreshInFlight = false;
    }
}

function assetViewTitle(){
    const entry = activeAssetClassEntry();
    if(entry) return entry.tag || '智能分类';
    return activeAssetCategory()?.name || '图片资产';
}

function assetViewSubtitle(items){
    const libName = activeAssetLibrary()?.name || '资产库';
    const entry = activeAssetClassEntry();
    if(entry) return `${libName} / 智能分类：${entry.label} / ${items.length} 个素材`;
    return `${libName} / ${items.length} 个素材`;
}

function assetItemsForClassFilter(key=activeAssetClassFilter){
    const parsed = parseAssetClassFilterKey(key);
    if(!parsed) return [];
    return assetCategories().flatMap(cat => cat.items || []).filter(item => {
        const flat = Array.isArray(item?.classification?.flat) ? item.classification.flat : [];
        return flat.some(entry => String(entry.dimension || '') === parsed.dimension && String(entry.tag || '') === parsed.tag);
    });
}

function assetKindLabel(item){
    const kind = assetKind(item);
    const map = {
        image:'图片', video:'视频', audio:'音频', workflow:'工作流',
        text:'文本', model:'模型', lut:'LUT', font:'字体',
    };
    return map[kind] || '其他文件';
}

export { renderScriptAssetsManager, resetBoardSelections, activateAssetBoard, normalizeRelativePath, matchesRelativePathSegment, writePersistedBoardNavigation, invalidateResourceFolderAction, resolveResourceFolderIdentity, executeResourceFolderAction, removeResourceFolderViewState, acceptedAssetIndexJobId, attachPathToAssetBoard, refreshCASReadState, assetViewTitle, assetViewSubtitle, assetItemsForClassFilter, assetKindLabel };
