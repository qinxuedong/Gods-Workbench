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

import { organizeState, MIGRATION_ALIAS_REASON, MIGRATION_AUTH_REASON, MIGRATION_CONFIG_CHANGED_REASON, MIGRATION_INDEX_FAILED_REASON, MIGRATION_ROOT_REMOVED_REASON, MIGRATION_USER_CANCELLED_REASON, boardMigrationCancelListeners } from './organize-state.js';
import { renderBoardSourceModal } from './organize-boards-render.js';
import { writePersistedBoardNavigation } from './organize-folders.js';
import { ASSET_BOARD_MIGRATION_LOCK_KEY, ASSET_BOARD_MIGRATION_TAB_ID, ASSET_BOARD_SETTINGS_KEY, allowedRootSettingsState, boardMigrationSeq, boardMigrationState, boardSourceState, cancelActiveBoardMigration, escapeHtml, loadAssetAllowedRootPaths, localLibraries, notifyShellTreeSnapshot, readBoardNavigationState, refreshIcons, refreshRegistryFacetData, render, renderBoardNavigation, setBoardMigrationState, setBoardNavigationState, setBoardSourceState, setStatus, storageExtraLocalEntries } from '../asset-manager.js';
import { isAbsoluteDirectoryPath } from './settings-roots.js';
import { markAssetFloatingSurface } from './preview-lightbox.js';
function notifyBoardMigrationSeqChanged(){
    for(const fn of [...boardMigrationCancelListeners]){
        try { fn(); } catch(_) {}
    }
}

function raceMigrationCancel(seq, promise){
    if(seq !== boardMigrationSeq) return Promise.resolve({__cancelled:true});
    let handler = null;
    const cancelPromise = new Promise(resolve => {
        handler = () => { if(seq !== boardMigrationSeq) resolve({__cancelled:true}); };
        boardMigrationCancelListeners.add(handler);
    });
    return Promise.race([
        Promise.resolve(promise).then(value => ({__cancelled:false, value})),
        cancelPromise,
    ]).finally(() => {
        if(handler) boardMigrationCancelListeners.delete(handler);
    });
}

function readMigrationLockRecord(){
    try {
        const raw = JSON.parse(localStorage.getItem(ASSET_BOARD_MIGRATION_LOCK_KEY) || 'null');
        if(raw && typeof raw === 'object' && Number(raw.expiresAt || 0) > Date.now() && raw.owner){
            return raw;
        }
        if(raw) localStorage.removeItem(ASSET_BOARD_MIGRATION_LOCK_KEY);
    } catch(_) {}
    return null;
}

async function acquireBoardMigrationLock(seq, {tabId=ASSET_BOARD_MIGRATION_TAB_ID, waitTimeoutMs=25000}={}){
    const deadline = Date.now() + Math.max(100, Number(waitTimeoutMs) || 25000);
    while(Date.now() < deadline){
        if(seq !== boardMigrationSeq) return {acquired:false, cancelled:true};
        const current = readMigrationLockRecord();
        if(!current || current.owner === tabId){
            const lockPayload = {owner:tabId, acquiredAt:Date.now(), expiresAt:Date.now() + 30000};
            try {
                localStorage.setItem(ASSET_BOARD_MIGRATION_LOCK_KEY, JSON.stringify(lockPayload));
                const verified = JSON.parse(localStorage.getItem(ASSET_BOARD_MIGRATION_LOCK_KEY) || 'null');
                if(verified?.owner === tabId) return {acquired:true, cancelled:false};
            } catch(_) {
                return {acquired:true, cancelled:false};
            }
        }
        await new Promise(resolve => {
            let done = false;
            const finish = () => {
                if(done) return;
                done = true;
                globalThis.removeEventListener?.('storage', onStorage);
                clearTimeout(timer);
                resolve();
            };
            const onStorage = event => {
                if(!event || event.key === ASSET_BOARD_MIGRATION_LOCK_KEY || event.key === ASSET_BOARD_SETTINGS_KEY){
                    finish();
                }
            };
            globalThis.addEventListener?.('storage', onStorage);
            const timer = setTimeout(finish, 30);
        });
    }
    return {acquired:false, cancelled:false};
}

//  重要 8 / B6：优先取绝对 source.path；相对（或为空）时走 id 解析链
// （localLibraries → extras → 允许根别名），仍失败则返回原值供分类。
function resolveMigrationSourcePath(source={}){
    const direct = String(source.path || '').trim();
    if(direct && isAbsoluteDirectoryPath(direct)) return direct;
    const sid = String(source.id || '').trim();
    if(sid){
        const lib = localLibraries.find(item => String(item.id || '') === sid);
        if(lib?.path) return String(lib.path).trim();
        const extra = storageExtraLocalEntries().find(item => String(item.id || '') === sid);
        if(extra?.path) return String(extra.path).trim();
        const rootItem = (allowedRootSettingsState?.roots || []).find(item => String(item.id || '') === sid || (Array.isArray(item.aliases) && item.aliases.map(String).includes(sid)));
        if(String(rootItem?.path || '').trim()) return String(rootItem.path).trim();
    }
    return direct;
}

async function acquireMigrationActionLock(tabId, waitTimeoutMs=25000){
    const actionOwner = `${tabId}:action:${globalThis.crypto?.randomUUID?.() || `${Date.now()}-${Math.random().toString(36).slice(2)}`}`;
    const deadline = Date.now() + Math.max(100, Number(waitTimeoutMs) || 25000);
    while(Date.now() < deadline){
        // 同标签在途迁移直接拒绝（调用方也应先判）
        if(boardMigrationState.running || organizeState.activeBoardMigration) return {acquired:false, cancelled:false, actionOwner};
        const current = readMigrationLockRecord();
        const unowned = !current || !current.owner;
        const expired = current && Number(current.expiresAt) <= Date.now();
        if(unowned || expired){
            const lockPayload = {owner:actionOwner, acquiredAt:Date.now(), expiresAt:Date.now() + 30000};
            try {
                localStorage.setItem(ASSET_BOARD_MIGRATION_LOCK_KEY, JSON.stringify(lockPayload));
                const verified = JSON.parse(localStorage.getItem(ASSET_BOARD_MIGRATION_LOCK_KEY) || 'null');
                if(verified?.owner === actionOwner && Number(verified.expiresAt) > Date.now()){
                    return {acquired:true, cancelled:false, actionOwner};
                }
            } catch(_) { return {acquired:true, cancelled:false, actionOwner}; }
        }
        await new Promise(resolve => setTimeout(resolve, 30));
    }
    return {acquired:false, cancelled:false, actionOwner};
}

//  重要 1：写回前重读校验锁（失主放弃写回）。
function migrationActionLockIsOurs(actionOwner){
    try {
        const raw = JSON.parse(localStorage.getItem(ASSET_BOARD_MIGRATION_LOCK_KEY) || 'null');
        return Boolean(raw && raw.owner === actionOwner && Number(raw.expiresAt) > Date.now());
    } catch(_) { return false; }
}

function releaseMigrationActionLock(actionOwner){
    try {
        const raw = JSON.parse(localStorage.getItem(ASSET_BOARD_MIGRATION_LOCK_KEY) || 'null');
        if(raw && raw.owner === actionOwner) localStorage.removeItem(ASSET_BOARD_MIGRATION_LOCK_KEY);
    } catch(_) {}
}

//  重要 1：处置写共享守卫——同标签 running 直接拒绝 + 独立 action lock（隔离迁移主任务）。
async function withMigrationActionLock(label, work){
    if(organizeState.boardMigrationActionBusy){ setStatus(`旧版资源库迁移处置进行中，请稍后再试`); return; }
    if(boardMigrationState.running || organizeState.activeBoardMigration){ setStatus('旧版资源文件夹迁移正在进行，请稍后再试'); return; }
    const lockResult = await acquireMigrationActionLock(ASSET_BOARD_MIGRATION_TAB_ID, 25000);
    if(!lockResult.acquired){ setStatus('旧版资源库迁移状态已被其他页面更新，请刷新确认'); return; }
    organizeState.boardMigrationActionBusy = true;
    try {
        await work(lockResult.actionOwner);
    } finally {
        organizeState.boardMigrationActionBusy = false;
        releaseMigrationActionLock(lockResult.actionOwner);
    }
}

//  重要 1：写回前重读校验持锁——失主即放弃本地写并提示。
function migrationActionLockLost(actionOwner){
    // 锁过期/失主：刷新最新状态并提示。
    try { const fresh = (() => { try { return JSON.parse(localStorage.getItem(ASSET_BOARD_SETTINGS_KEY) || '{}') || {}; } catch(_) { return {}; } })(); setBoardNavigationState(fresh); } catch(_) {}
    setStatus('旧版资源库迁移状态已被其他页面更新，请刷新确认');
    return true;
}

//  중요 2：处置写后合并写——只动指定的 customBoards + migration 补丁。
function writeMigrationMetaMerge(customBoards, migrationPatch){
    writePersistedBoardNavigation(customBoards, migrationPatch);
    if(typeof renderBoardNavigation === 'function') renderBoardNavigation();
    if(typeof render === 'function') render();
}

//  重要 1：指定目录——复用既有「添加资源文件夹」弹窗（legacy 上下文）；
// 独立 action lock 在开弹窗时获取，在关闭时释放（锁只覆盖本标签本次处置写）。
async function openLegacySourceRepair(boardId, sourceId){
    if(organizeState.boardMigrationActionBusy){ setStatus('旧版资源库迁移处置进行中，请稍后再试'); return; }
    if(boardMigrationState.running || organizeState.activeBoardMigration){ setStatus('旧版资源文件夹迁移正在进行，请稍后再试'); return; }
    const lockResult = await acquireMigrationActionLock(ASSET_BOARD_MIGRATION_TAB_ID, 25000);
    if(!lockResult.acquired){ setStatus('旧版资源库迁移状态已被其他页面更新，请刷新确认'); return; }
    try {
        const state = readBoardNavigationState();
        const board = (state.customBoards || []).find(item => item.id === boardId);
        const source = (board?.sources || []).find(item => String(item.id || '') === String(sourceId));
        if(!board || !source){ setStatus('旧版资源库来源已不存在，请刷新后重试'); releaseMigrationActionLock(lockResult.actionOwner); return; }
        const direct = String(source.path || '').trim();
        setBoardSourceState({
            open:true,
            legacy:{boardId, sourceId},
            legacyLockOwner:lockResult.actionOwner,
            boardId:'',
            editor:'new',
            existingId:'',
            name:String(source.name || '用户素材').trim() || '用户素材',
            nameCustom:true,
            pickedValidatedPath:'',
            path:isAbsoluteDirectoryPath(direct) ? direct : '',
            error:'',
            saving:false,
            picking:false,
            validating:false,
            abortController:null,
            generation:Number(boardSourceState?.generation || 0) + 1,
        });
        renderBoardSourceModal();
    } catch(err){
        releaseMigrationActionLock(lockResult.actionOwner);
        throw err;
    }
}

//  重要 1/2：指定目录成功后只扣该来源——重读 → 移除 → 重算 → 清指纹 → 刷新。
function settleLegacySourceMigration(boardId, sourceId, source){
    const base = (() => { try { return JSON.parse(localStorage.getItem(ASSET_BOARD_SETTINGS_KEY) || '{}') || {}; } catch(_) { return {}; } })();
    const boards = (Array.isArray(base.customBoards) ? base.customBoards : [])
        .map(board => {
            if(board.id !== boardId) return board;
            const sources = (board.sources || []).filter(item => String(item.id || '') !== String(sourceId));
            if(!sources.length) return null;
            return {...board, sources};
        })
        .filter(Boolean);
    const blockedBoards = (Array.isArray(base.migration?.blockedBoards) ? base.migration.blockedBoards : [])
        .filter(entry => !(entry.boardId === boardId && String(entry.sourceId || '') === String(sourceId)));
    const status = boards.length ? 'partial' : 'done';
    writePersistedBoardNavigation(boards, {
        status,
        blockedBoards,
        updatedAt:new Date().toISOString(),
        dismissedFingerprint:'',
        dismissedAt:'',
        failedMessage:'',
        lastRun:{status, updatedAt:new Date().toISOString()},
    });
    // 内存镜像同步后刷新 facets/侧栏快照
    const now = {running:false, blockedBoards, failedMessage:'', completed:status === 'done', dismissed:false};
    setBoardMigrationState(now);
    void loadAssetAllowedRootPaths({force:true}).then(() => notifyShellTreeSnapshot()).catch(() => null);
    void refreshRegistryFacetData().catch(() => null);
    render();
    notifyShellTreeSnapshot();
    setStatus(`已为「${source?.name || '该旧来源'}」指定目录，已将其移出待迁移账本。`);
}

//  重要 1/6：「不再迁移」——只删该条来源，不注销来源/不动允许根/不动索引。
async function confirmLegacySourceRetire(boardId, sourceId){
    return new Promise(resolve => {
        const state = (() => { try { return JSON.parse(localStorage.getItem(ASSET_BOARD_SETTINGS_KEY) || '{}') || {}; } catch(_) { return {}; } })();
        const board = (Array.isArray(state.customBoards) ? state.customBoards : []).find(item => item.id === boardId);
        const source = (board?.sources || []).find(item => String(item.id || '') === String(sourceId));
        if(!board || !source){ setStatus('旧版资源库来源已不存在，请刷新后重试'); resolve(false); return; }
        const overlay = document.createElement('div');
        overlay.className = 'storage-settings-overlay root-restore-confirm-overlay';
        overlay.innerHTML = `<section class="board-source-modal" data-floating-content role="dialog" aria-modal="true" aria-labelledby="retireConfirmTitle">
            <header class="storage-settings-head"><div><strong id="retireConfirmTitle">不再迁移该旧来源？</strong><span>将从待迁移账本中移除「${escapeHtml(String(source.name || sourceId))}」，不注销资源文件夹、不动索引。</span></div><button class="hw-btn" type="button" data-retire-cancel aria-label="关闭"><i data-lucide="x"></i></button></header>
            <p class="board-create-summary">${escapeHtml(String(source.path || sourceId))}</p>
            <div class="board-create-actions"><button class="hw-btn" type="button" data-retire-cancel>取消</button><button class="hw-btn hw-btn-gold" type="button" data-retire-confirm>不再迁移</button></div>
        </section>`;
        let finished = false;
        const close = confirmed => {
            if(finished) return;
            finished = true;
            overlay.remove();
            resolve(Boolean(confirmed));
        };
        document.body.appendChild(overlay);
        markAssetFloatingSurface(overlay, {surface:'asset-board-migration-retire-confirm', content:'[role="dialog"]', close:() => close(false)});
        overlay.addEventListener('click', event => {
            if(event.target.closest('[data-retire-cancel]')){ close(false); return; }
            if(event.target.closest('[data-retire-confirm]')) close(true);
        });
        refreshIcons();
    });
}

async function retireLegacySource(boardId, sourceId){
    return withMigrationActionLock('不再迁移', async owner => {
        const confirmed = await confirmLegacySourceRetire(boardId, sourceId);
        if(!confirmed) return;
        if(!migrationActionLockIsOurs(owner)){ migrationActionLockLost(owner); return; }
        const base = (() => { try { return JSON.parse(localStorage.getItem(ASSET_BOARD_SETTINGS_KEY) || '{}') || {}; } catch(_) { return {}; } })();
        const boards = (Array.isArray(base.customBoards) ? base.customBoards : [])
            .map(board => {
                if(board.id !== boardId) return board;
                const sources = (board.sources || []).filter(item => String(item.id || '') !== String(sourceId));
                if(!sources.length) return null;
                return {...board, sources};
            })
            .filter(Boolean);
        const blockedBoards = (Array.isArray(base.migration?.blockedBoards) ? base.migration.blockedBoards : [])
            .filter(entry => !(entry.boardId === boardId && String(entry.sourceId || '') === String(sourceId)));
        const status = boards.length ? 'partial' : 'done';
        writePersistedBoardNavigation(boards, {
            status,
            blockedBoards,
            updatedAt:new Date().toISOString(),
            failedMessage:'',
            dismissedFingerprint:'',
            dismissedAt:'',
            lastRun:{status, updatedAt:new Date().toISOString()},
        });
        setBoardMigrationState({running:false, blockedBoards, failedMessage:'', completed:status === 'done', dismissed:false});
        setStatus('已不再迁移该旧来源，已从待迁移账本中移除。');
    });
}

function classifyMigrationFailure(err){
    const code = String(err?.migrationCode || '').trim().toUpperCase();
    const status = Number(err?.status) || 0;
    const codeName = String(err?.code || '').trim().toUpperCase();
    const message = String(err?.message || '').trim();
    if(code === 'PERMISSION_DENIED' || status === 403){
        return {code:'PERMISSION_DENIED', terminal:true, reason:MIGRATION_AUTH_REASON};
    }
    if(code === 'AUTH_REQUIRED' || status === 401){
        return {code:'AUTH_REQUIRED', terminal:false, reason:message || '登录已失效，请重新登录后重试'};
    }
    if(code === 'NOT_PERMITTED'){
        return {code:'NOT_PERMITTED', terminal:true, reason:message || '该路径不可作为资源文件夹'};
    }
    if(code === 'ROOT_REMOVED'){
        return {code:'ROOT_REMOVED', terminal:true, reason:MIGRATION_ROOT_REMOVED_REASON};
    }
    if(code === 'USER_CANCELLED'){
        return {code:'USER_CANCELLED', terminal:true, reason:MIGRATION_USER_CANCELLED_REASON};
    }
    if(code === 'ALIAS_SUGGESTION'){
        return {code:'ALIAS_SUGGESTION', terminal:true, reason:message || MIGRATION_ALIAS_REASON};
    }
    if(code === 'ROOT_CONFIG_CHANGED'){
        return {code:'ROOT_CONFIG_CHANGED', terminal:true, reason:MIGRATION_CONFIG_CHANGED_REASON};
    }
    if(code === 'INVALID_PATH' || codeName === 'INVALID_PATH' || (status === 400 && codeName === 'INVALID_PATH')){
        return {code:'INVALID_PATH', terminal:true, reason:message || '路径不合法'};
    }
    if(code === 'INDEX_JOB_FAILED'){
        return {code:'INDEX_JOB_FAILED', terminal:false, reason:MIGRATION_INDEX_FAILED_REASON};
    }
    if(code === 'RELATIVE_PATH'){
        return {code:'RELATIVE_PATH', terminal:true, reason:message || '相对路径无法直接使用，请指定绝对目录'};
    }
    if(status === 409 && codeName === 'VERSION_CONFLICT'){
        return {code:'INTERRUPTED', terminal:false, reason:'配置已变化，可再次重试'};
    }
    if(status === 429){
        return {code:'INTERRUPTED', terminal:false, reason:message || '请求过于频繁，请稍后重试迁移'};
    }
    if(status >= 500){
        return {code:'INTERRUPTED', terminal:false, reason:message || '迁移被中断，将在下次加载续跑'};
    }
    if(!status){
        // 网络层 TypeError → INTERRUPTED 可续跑；其它无状态码/未知异常 → UNKNOWN 终态
        const networkText = String(err?.message || '') + ' ' + String(err?.name || '');
        if(/failed to fetch|networkerror|load failed/i.test(networkText)){
            return {code:'INTERRUPTED', terminal:false, reason:message || '迁移被中断，将在下次加载续跑'};
        }
        return {code:'UNKNOWN', terminal:true, reason:message || '资源文件夹迁移失败'};
    }
    // 其它 4xx 与未知异常 → UNKNOWN 终态（禁止复用 UNRESOLVED 文案）
    return {code:'UNKNOWN', terminal:true, reason:message || '资源文件夹迁移失败'};
}

function cancelAssetBoardMigration(){
    cancelActiveBoardMigration();
}

export { notifyBoardMigrationSeqChanged, raceMigrationCancel, readMigrationLockRecord, acquireBoardMigrationLock, resolveMigrationSourcePath, acquireMigrationActionLock, migrationActionLockIsOurs, releaseMigrationActionLock, withMigrationActionLock, migrationActionLockLost, writeMigrationMetaMerge, openLegacySourceRepair, settleLegacySourceMigration, confirmLegacySourceRetire, retireLegacySource, classifyMigrationFailure, cancelAssetBoardMigration };
