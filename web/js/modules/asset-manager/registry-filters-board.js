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

import {GW_DEFERRED} from './state.js';
import {ASSET_BOARD_MIGRATION_LOCK_KEY, ASSET_BOARD_SETTINGS_KEY, MIGRATION_AUTH_CODES, MIGRATION_CANCELLED_CODES, MIGRATION_PATH_CODES, MIGRATION_STATUS_CODES, SCRIPT_ASSET_STORAGE_KEY, SYSTEM_ASSET_BOARDS} from './registry-constants.js';
import {abortRegistryAssetRequests, customAssetLibraryIncludesAsset} from './registry-filters-group.js';
import {assetOrganizeTargetFromKey} from './registry-filters-structure.js';
import {assetPreviewVersionFingerprint} from './registry-grid-group.js';
import {ASSET_BOARD_MIGRATION_TAB_ID, ASSET_BROWSER_VIDEO_EXTENSIONS, REGISTRY_INDEX_TERMINAL_STATUS_RE, assetFileExtension, canManageAllowedRoots, defaultBoardNavigationState, escapeAttr, escapeHtml} from './registry-helpers.js';
import {clearActiveIndexJobState, updateActiveIndexJobProgress} from './registry-index-jobs.js';
import {registryQueryString} from './registry-selection.js';
import {root} from './registry-session.js';
import {registryRequestSeq, setRegistryRequestSeq} from './registry-state-group.js';
import {ASSET_LIBRARY_PRESETS, activeIndexJobState, activeTab, boardMigrationSeq, currentIndexState, setActiveTabValue, setBoardMigrationSeq, setCurrentIndexState, setLastRenderedAssetTab} from './registry-state-structure.js';
import {boardMigrationState, boardNavigationState, setBoardMigrationState, setBoardNavigationState, thumbnailCacheVersion} from './registry-state.js';
import {assetRackRootDiskPath} from './registry-tree.js';

function currentStatusElement(){
    const local = document.getElementById('assetStatus');
    if(local) return local;
    try {
        if(window.parent !== window) return window.parent.document.getElementById('assetVaultStatus');
    } catch(_) {}
    return null;
}
function readScriptWorkspaceAssets(){
    try {
        const value = JSON.parse(localStorage.getItem(SCRIPT_ASSET_STORAGE_KEY) || '[]');
        return Array.isArray(value) ? value.filter(item => item && item.kind === 'script') : [];
    } catch(_) { return []; }
}
function normalizeStoredCustomBoards(rawBoards){
    return (Array.isArray(rawBoards) ? rawBoards : []).map(item => {
        const preset = ASSET_LIBRARY_PRESETS.find(value => value.id === item?.preset) || ASSET_LIBRARY_PRESETS[3];
        return {
            id:String(item?.id || ''),
            name:String(item?.name || preset.name).slice(0, 32),
            preset:preset.id,
            icon:preset.icon,
            category:String(item?.category || preset.category || ''),
            kinds:[...preset.kinds],
            extensions:[...preset.extensions],
            sources:(Array.isArray(item?.sources) ? item.sources : []).map(source => ({id:String(source?.id || ''), name:String(source?.name || '用户素材'), path:String(source?.path || ''), hidden:Boolean(source?.hidden), migrationState:String(source?.migrationState || 'pending'), migrationReason:String(source?.migrationReason || '')})).filter(source => source.id || source.path),
            automaticHidden:Boolean(item?.automaticHidden),
            excludedSourceIds:[...new Set((Array.isArray(item?.excludedSourceIds) ? item.excludedSourceIds : []).map(String).filter(Boolean))],
            system:false,
        };
    }).filter((item, index, list) => /^library_[a-z0-9_]+$/i.test(item.id) && list.findIndex(value => value.id === item.id) === index);
}
function saveBoardNavigationState(){

    const raw = (() => { try { return JSON.parse(localStorage.getItem(ASSET_BOARD_SETTINGS_KEY) || '{}') || {}; } catch(_) { return {}; } })();
    const next = {...raw, order:SYSTEM_ASSET_BOARDS.map(item => item.id), hidden:[]};
    try { localStorage.setItem(ASSET_BOARD_SETTINGS_KEY, JSON.stringify(next)); }
    catch(_) {}
}
function releaseBoardMigrationLock(owner=ASSET_BOARD_MIGRATION_TAB_ID){
    try {
        const raw = JSON.parse(localStorage.getItem(ASSET_BOARD_MIGRATION_LOCK_KEY) || 'null');
        if(raw && raw.owner === owner) localStorage.removeItem(ASSET_BOARD_MIGRATION_LOCK_KEY);
    } catch(_) {}
}
function boardMigrationFingerprint(blockedBoards){
    const list = Array.isArray(blockedBoards) ? blockedBoards : [];
    return list.map(item => `${item?.boardId || ''}::${item?.sourceId || item?.path || ''}::${item?.code || ''}`).sort().join('|');
}
function boardMigrationSummaryLine(blocked){
    const list = Array.isArray(blocked) ? blocked : [];
    if(!list.length) return '';
    const codes = new Set(list.map(item => String(item?.code || '')));
    const hasAuth = [...codes].some(code => MIGRATION_AUTH_CODES.includes(code));
    const hasCancelled = [...codes].some(code => MIGRATION_CANCELLED_CODES.includes(code));
    const hasPath = [...codes].some(code => MIGRATION_PATH_CODES.includes(code));
    const hasPending = [...codes].some(code => MIGRATION_STATUS_CODES.includes(code));
    const groups = [hasAuth, hasCancelled, hasPath].filter(Boolean).length;
    if(!groups){
        return hasPending ? '上次迁移被中断，可再次重试；已保留对应看板定义' : '';
    }
    let line;
    if(groups > 1) line = '部分来源需要授权或恢复目录，另一部分需要你指定目录或不再迁移';
    else if(hasAuth) line = '部分来源需要授权或恢复已移除的目录后才能迁移，请联系管理员授权后重试';
    else if(hasCancelled) line = '部分来源的迁移已被你取消，需要你处理：可重新发起迁移或选择不再迁移';
    else line = '以下旧版来源缺少可直接使用的目录，请指定目录或选择不再迁移';
    if(hasPending) line += '，另有来源可重试';
    return line;
}
function readBoardMigrationMeta(){
    try {
        const raw = JSON.parse(localStorage.getItem(ASSET_BOARD_SETTINGS_KEY) || '{}');
        return raw?.migration && typeof raw.migration === 'object' ? raw.migration : {};
    } catch(_) { return {}; }
}
function visibleAssetBoards(){

    return [...SYSTEM_ASSET_BOARDS];
}
function markInsertedTopbar(){
    // 顶栏固定由「总览 + 工具栏」两段组成，afterbegin 插入后即前两个子节点。

    // insertAdjacentHTML 的原模板串，改成「生成时带属性」会无谓扩大本票范围。
    for(const node of [...root.children].slice(0, 2)) node.setAttribute('data-asset-view-topbar', '');
}
function resolveFontsTopbarSubtitleFromDom(){
    const ws = root?.querySelector?.('[data-fonts-workspace]');
    if(!ws) return '';
    if(ws.querySelector('[data-fonts-loading]')) return '正在读取字库索引…';
    if(ws.querySelector('[data-fonts-error]')) return '字体库加载失败';
    const totalEl = ws.querySelector('[data-fonts-total]');
    if(totalEl){
        const raw = totalEl.getAttribute?.('data-fonts-total') ?? totalEl.dataset?.fontsTotal ?? '';
        const total = Number(raw);
        if(raw !== '' && Number.isFinite(total)) return `字体库 · ${total.toLocaleString('zh-CN')} 个家族`;
    }
    return '';
}
function isIndexTerminalStatusText(rawText=''){
    return REGISTRY_INDEX_TERMINAL_STATUS_RE.test(String(rawText || '').trim());
}
function formatStableAssetIdDisplay(assetId, maxLen = 24){
    const text = String(assetId || '').trim();
    if(!text) return '未关联';
    if(text.length <= maxLen) return text;
    const headLen = Math.max(6, Math.floor((maxLen - 1) * 0.45));
    const tailLen = Math.max(6, maxLen - 1 - headLen);
    return `${text.slice(0, headLen)}…${text.slice(-tailLen)}`;
}
function canRunShotVectorJob(key){
    const target = assetOrganizeTargetFromKey(key);
    return Boolean(target?.isRoot && canManageAllowedRoots()
        && assetRackRootDiskPath(target.rootId)
        && [target.rootId, target.id, ...(target.aliases || [])].some(id => /^root_[a-f0-9]{24}$/i.test(String(id || ''))));
}
function clearPersistedBoardMigrationFailure(){
    try{
        const raw = JSON.parse(localStorage.getItem(ASSET_BOARD_SETTINGS_KEY) || '{}') || {};
        const migration = raw.migration && typeof raw.migration === 'object' ? raw.migration : {};
        raw.migration = {...migration, blockedBoards:[], failedMessage:''};
        localStorage.setItem(ASSET_BOARD_SETTINGS_KEY, JSON.stringify(raw));
    }catch(_){}
}
function persistBoardMigrationFailedMessage(reason){
    const message = String(reason || '').trim();
    if(!message) return;
    try{
        const raw = JSON.parse(localStorage.getItem(ASSET_BOARD_SETTINGS_KEY) || '{}') || {};
        const migration = raw.migration && typeof raw.migration === 'object' ? raw.migration : {};
        raw.migration = {...migration, failedMessage:message, updatedAt:new Date().toISOString()};
        localStorage.setItem(ASSET_BOARD_SETTINGS_KEY, JSON.stringify(raw));
    }catch(_){}
}
function persistBoardMigrationDismissal(fingerprint){
    const fp = String(fingerprint || '').trim();
    try{
        const raw = JSON.parse(localStorage.getItem(ASSET_BOARD_SETTINGS_KEY) || '{}') || {};
        const migration = raw.migration && typeof raw.migration === 'object' ? raw.migration : {};
        raw.migration = {...migration, dismissedFingerprint:fp, dismissedAt:new Date().toISOString()};
        localStorage.setItem(ASSET_BOARD_SETTINGS_KEY, JSON.stringify(raw));
    }catch(_){}
}
function bumpBoardMigrationSeq(){
    setBoardMigrationSeq(boardMigrationSeq + (1));
    GW_DEFERRED.organize?.notifyBoardMigrationSeqChanged?.();
    return boardMigrationSeq;
}
function isDefaultBoardSourceName(nameValue){
    const name = String(nameValue || '').trim();
    return !name || name === '用户素材' || name === '上传素材';
}
function reportRegistryBackgroundFailure(operation, error, requestId, queryKey){
    if(error?.name === 'AbortError') return;
    if(requestId != null && requestId !== registryRequestSeq) return;
    if(queryKey != null && (typeof window === 'undefined' || registryQueryString() !== queryKey)) return;
    const errorType = typeof error?.name === 'string' ? error.name : 'Error';
    console.warn(`[asset-manager] ${operation}失败（${errorType}）`);
}
function assetVideoFingerprintUrl(raw, fingerprint){
    if(!raw || !fingerprint) return raw;
    const hashIndex = raw.indexOf('#');
    const hash = hashIndex >= 0 ? raw.slice(hashIndex) : '';
    const withoutHash = hashIndex >= 0 ? raw.slice(0, hashIndex) : raw;
    const queryIndex = withoutHash.indexOf('?');
    const pathname = queryIndex >= 0 ? withoutHash.slice(0, queryIndex) : withoutHash;
    const params = new URLSearchParams(queryIndex >= 0 ? withoutHash.slice(queryIndex + 1) : '');
    params.set('v', fingerprint);
    return `${pathname}?${params.toString()}${hash}`;
}
function markIndexState(state=''){
    setCurrentIndexState(String(state || ''));
    const el = currentStatusElement();
    if(!el) return;
    if(currentIndexState) el.setAttribute('data-gw-index-state', currentIndexState);
    else el.removeAttribute('data-gw-index-state');
}
function readBoardNavigationState(){
    const fallback = defaultBoardNavigationState();
    try {
        const raw = JSON.parse(localStorage.getItem(ASSET_BOARD_SETTINGS_KEY) || '{}');

        // 历史 hidden 偏好强制清空，系统分类入口固定全部显示。
        const customBoards = normalizeStoredCustomBoards(raw.customBoards);
        const systemOrder = SYSTEM_ASSET_BOARDS.map(item => item.id);
        const hadHidden = Array.isArray(raw.hidden) && raw.hidden.length > 0;
        const migration = raw.migration && typeof raw.migration === 'object'
            ? {
                status:String(raw.migration.status || 'idle'),
                blockedBoards:Array.isArray(raw.migration.blockedBoards) ? raw.migration.blockedBoards.map(entry => ({
                    boardId:String(entry?.boardId || ''),
                    boardName:String(entry?.boardName || ''),
                    path:String(entry?.path || ''),
                    reason:String(entry?.reason || ''),
                    code:String(entry?.code || ''),
                    sourceId:String(entry?.sourceId || ''),
                })) : [],
                updatedAt:String(raw.migration.updatedAt || ''),
                dismissedFingerprint:String(raw.migration.dismissedFingerprint || ''),
                dismissedAt:String(raw.migration.dismissedAt || ''),
                lastRun:raw.migration.lastRun && typeof raw.migration.lastRun === 'object' ? raw.migration.lastRun : null,
                failedMessage:String(raw.migration.failedMessage || ''),
            }
            : {...fallback.migration};
        const nextState = {...raw, order:systemOrder, hidden:[], customBoards, migration};
        if(hadHidden){
            try { localStorage.setItem(ASSET_BOARD_SETTINGS_KEY, JSON.stringify(nextState)); } catch(_) {}
        }
        return nextState;
    } catch(_) {
        return fallback;
    }
}
function boardMigrationNoticeModel(){
    if(boardMigrationState.running){
        return {running:true, blockedBoards:[], failedMessage:'', dismissed:false, fingerprint:'', line:''};
    }
    const meta = readBoardMigrationMeta();
    const blocked = (Array.isArray(meta.blockedBoards) ? meta.blockedBoards : []).map(entry => ({
        boardId:String(entry?.boardId || ''),
        boardName:String(entry?.boardName || ''),
        path:String(entry?.path || ''),
        reason:String(entry?.reason || ''),
        code:String(entry?.code || ''),
        sourceId:String(entry?.sourceId || ''),
    }));
    const fingerprint = boardMigrationFingerprint(blocked);
    const dismissed = Boolean(fingerprint) && String(meta.dismissedFingerprint || '') === fingerprint;
    const persistedMessage = String(meta.failedMessage || '').trim();
    const summaryLine = boardMigrationSummaryLine(blocked);
    return {running:false, blockedBoards:blocked, dismissed, fingerprint, failedMessage:persistedMessage, line:persistedMessage || summaryLine};
}
function assetVideoUrl(url, item={}){
    const raw = String(url || '');
    const extension = assetFileExtension({...item, url:raw});
    const isCompositeCanvasId = Boolean(item?.canvas_id) || String(item?.id || '').includes('::'), registryMatch = raw.match(/^\/api\/asset-registry\/assets\/([^/?#]+)\/media$/i); let explicitAssetId = String(item?.asset_id || '').trim(); if(!explicitAssetId && registryMatch){ try { explicitAssetId = decodeURIComponent(registryMatch[1]); } catch(_) { explicitAssetId = registryMatch[1]; } } const fingerprint = (explicitAssetId || (!isCompositeCanvasId && item?.id)) && (item?.storage_root_id || item?.stored_name) && !item?.is_remote && typeof assetPreviewVersionFingerprint === 'function' ? assetPreviewVersionFingerprint(item) : '';
    if(!raw || ASSET_BROWSER_VIDEO_EXTENSIONS.has(extension)) return assetVideoFingerprintUrl(raw, fingerprint);
    const params = new URLSearchParams();
    if(explicitAssetId && !item?.is_remote && (isCompositeCanvasId || item?.storage_root_id || item?.stored_name)){ params.set('asset_id', explicitAssetId); if(fingerprint) params.set('v', fingerprint); } else if(!isCompositeCanvasId && item?.id && (item?.storage_root_id || item?.stored_name) && !item?.is_remote){
        params.set('asset_id', String(item.id));
        if(fingerprint) params.set('v', fingerprint);
    } else {
        params.set('url', raw);
        if(thumbnailCacheVersion) params.set('v', String(thumbnailCacheVersion));
    }
    return `/api/media-transcode?${params.toString()}`;
}
function resolveEffectiveStatusText(text='准备就绪', options={}){
    const rawText = typeof text === 'string' ? text.trim() : '';
    const isEnrichProgress = /已入库，补齐中/.test(rawText);
    const isIndexSticky = Boolean(options?.indexSticky) || isEnrichProgress;
    const isTerminalRelease = Boolean(options?.forceClearIndex) || isIndexTerminalStatusText(rawText);
    if(isTerminalRelease){
        clearActiveIndexJobState();
        return rawText || '准备就绪';
    }
    if(isIndexSticky && rawText){
        if(activeIndexJobState){
            activeIndexJobState.stickyText = rawText;
        } else if(isEnrichProgress){
            updateActiveIndexJobProgress('', '素材库', 'running', 0, rawText);
        }
        return rawText;
    }
    if(activeIndexJobState){
        return activeIndexJobState.stickyText || `后台索引中：已扫描 ${Number(activeIndexJobState.scanned || 0)} 项`;
    }
    return rawText || '准备就绪';
}
function registryAssetLinkedBoards(item={}){
    return visibleAssetBoards().filter(board => board.system === false && customAssetLibraryIncludesAsset(board,item));
}
function cancelActiveBoardMigration(){
    bumpBoardMigrationSeq();
    if(boardMigrationState.running){
        setBoardMigrationState({...boardMigrationState, running:false});
    }
    releaseBoardMigrationLock();
}
function ensureBoardNavigationState(){
    if(!boardNavigationState) ((__gw_new) => (setBoardNavigationState(__gw_new), __gw_new))(readBoardNavigationState());
    return boardNavigationState;
}
function hydrateBoardMigrationMirror(){
    const model = boardMigrationNoticeModel();
    setBoardMigrationState({...boardMigrationState, dismissed:model.dismissed});
    return model;
}
function renderBoardMigrationNotice(){
    const model = boardMigrationNoticeModel();
    if(model.running){
        return `<div class="board-migration-notice is-running" role="status" data-board-migration-notice><i data-lucide="loader-2"></i><span>正在将旧版资源库来源迁移为资源文件夹，请勿关闭页面…</span></div>`;
    }
    const blocked = model.blockedBoards || [];
    const failedMessage = String(model.failedMessage || '').trim();
    const line = String(model.line || '').trim();
    if(model.dismissed || (!blocked.length && !failedMessage)) return '';
    const detailItems = blocked.map(item => {
        const buttons = item?.sourceId ? `<span class="board-migration-notice-item-actions"><button type="button" class="hw-btn btn-size-sm" data-board-migration-repair="${escapeAttr(item.boardId || '')}::${escapeAttr(item.sourceId)}">指定目录</button><button type="button" class="hw-btn btn-size-sm" data-board-migration-retire="${escapeAttr(item.boardId || '')}::${escapeAttr(item.sourceId)}">不再迁移</button></span>` : '';
        return `<li><strong>${escapeHtml(item.boardName || item.boardId || '未命名资源库')}</strong>${item.path ? `（<code>${escapeHtml(item.path)}</code>）` : ''}：${escapeHtml(item.reason || '尚未完成迁移')}${buttons}</li>`;
    }).join('');
    return `<div class="board-migration-notice is-warning" role="alert" data-board-migration-notice>
        <div class="board-migration-notice-body">
            <i data-lucide="alert-triangle"></i>
            <div>
                <strong>部分旧版资源库尚未完成迁移，已保留其看板定义</strong>
                <p>${escapeHtml(line || '请管理员授权相关目录后重试迁移，未授权前不会删除对应看板定义。')}</p>
                ${detailItems ? `<ul>${detailItems}</ul>` : ''}
            </div>
        </div>
        <div class="board-migration-notice-actions">
            <button type="button" class="hw-btn btn-size-sm" data-board-migration-retry>重试迁移</button>
            <button type="button" class="hw-btn btn-size-sm" data-board-migration-dismiss aria-label="关闭提示">收起</button>
        </div>
    </div>`;
}
function setActiveTab(v){
    if(activeTab !== v){
        if(activeTab === 'lut'){
            setRegistryRequestSeq(registryRequestSeq + (1));
            abortRegistryAssetRequests();
        }
        GW_DEFERRED.recycle?.invalidateRecycleOperations?.();

        if(activeTab !== 'fonts') ((__gw_new) => (setLastRenderedAssetTab(__gw_new), __gw_new))(v);
        GW_DEFERRED.organize?.invalidateResourceFolderAction?.();
        if(boardMigrationState.running){
            cancelActiveBoardMigration();
        }
    }
    setActiveTabValue(v);
}

export { assetVideoFingerprintUrl, assetVideoUrl, boardMigrationFingerprint, bumpBoardMigrationSeq };
export { canRunShotVectorJob, cancelActiveBoardMigration, clearPersistedBoardMigrationFailure, currentStatusElement };
export { ensureBoardNavigationState, formatStableAssetIdDisplay, hydrateBoardMigrationMirror };
export { isDefaultBoardSourceName, isIndexTerminalStatusText, markIndexState, markInsertedTopbar };
export { normalizeStoredCustomBoards, persistBoardMigrationDismissal, persistBoardMigrationFailedMessage };
export { readBoardMigrationMeta, readBoardNavigationState, readScriptWorkspaceAssets, registryAssetLinkedBoards };
export { releaseBoardMigrationLock, renderBoardMigrationNotice, reportRegistryBackgroundFailure };
export { resolveEffectiveStatusText, resolveFontsTopbarSubtitleFromDom, saveBoardNavigationState, setActiveTab };
export { visibleAssetBoards };
