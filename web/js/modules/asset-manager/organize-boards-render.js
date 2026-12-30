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

import { organizeState, MIGRATION_USER_CANCELLED_REASON } from './organize-state.js';
import { acceptedAssetIndexJobId, attachPathToAssetBoard, matchesRelativePathSegment, normalizeRelativePath, writePersistedBoardNavigation } from './organize-folders.js';
import { acquireBoardMigrationLock, classifyMigrationFailure, raceMigrationCancel, releaseMigrationActionLock, resolveMigrationSourcePath } from './organize-boards.js';
import { closeActivePhysicalRootReuseModal, onLegacyRepairConfirmed } from './organize-dialogs.js';
import { waitForIndexedAssetSnapshot } from './organize-batch-ops.js';
import { ASSET_BOARD_MIGRATION_TAB_ID, activeTab, allowedRootSettingsState, apiJsonResponse, assetAllowedRootPaths, assetBoardById, boardMigrationSeq, boardMigrationState, boardSourceState, bumpBoardMigrationSeq, canManageAllowedRoots, escapeAttr, escapeHtml, loadAssetAllowedRootPaths, loadRegistryPrincipal, localLibraries, notifyShellTreeSnapshot, readBoardNavigationState, refreshIcons, refreshRegistryAssets, refreshRegistryFacetData, reindexAssetSource, releaseBoardMigrationLock, render, renderBoardNavigation, reportRegistryWriteRefreshFailure, setActiveTab, setBoardMigrationState, setBoardSourceState, setStatus, storageCleanName, waitForAssetIndexJob } from '../asset-manager.js';
import { applyStorageSettingsData } from './settings-directory-browser.js';
import { consumeAllowedRootRestoreCancelled, describeResourceFolderPathRejection, isAbsoluteDirectoryPath } from './settings-roots.js';
import assetManagerApi from './api.js';
import assetManagerHttp from './http.js';
import { markAssetFloatingSurface } from './preview-lightbox.js';
import { pathCompareKey } from './path-utils.js';

async function runAssetBoardOneTimeMigration(options={}){
    if(organizeState.activeBoardMigration && organizeState.activeBoardMigration.seq === boardMigrationSeq){
        return organizeState.activeBoardMigration.promise;
    }
    const seq = bumpBoardMigrationSeq();
    const task = (async () => {
        const tabId = String(options.tabId || ASSET_BOARD_MIGRATION_TAB_ID);
        let stored = readBoardNavigationState();
        if(!stored.customBoards.length){
            writePersistedBoardNavigation([], {status:'done', blockedBoards:[], updatedAt:new Date().toISOString()});
            setBoardMigrationState({running:false, blockedBoards:[], failedMessage:'', completed:true, dismissed:false});
            return {status:'noop', migrated:0};
        }
        const lockResult = await acquireBoardMigrationLock(seq, {tabId, waitTimeoutMs:options.lockWaitMs});
        if(lockResult.cancelled || seq !== boardMigrationSeq) return {status:'cancelled', migrated:0};
        if(!lockResult.acquired) return {status:'busy', migrated:0};
        let convertedCount = 0;
        try {
            stored = readBoardNavigationState();
            if(!stored.customBoards.length){
                writePersistedBoardNavigation([], {status:'done', blockedBoards:[], updatedAt:new Date().toISOString()});
                setBoardMigrationState({running:false, blockedBoards:[], failedMessage:'', completed:true, dismissed:false});
                return {status:'delegated', migrated:0};
            }
            setBoardMigrationState({running:true, blockedBoards:[], failedMessage:'', completed:false, dismissed:false});
            setStatus('正在将旧版资源库来源迁移为资源文件夹…');
            render();

            const principalStep = await raceMigrationCancel(seq, loadRegistryPrincipal());
            if(principalStep.__cancelled || seq !== boardMigrationSeq) return {status:'cancelled', migrated:0};
            const settingsStep = await raceMigrationCancel(seq, apiJsonResponse(assetManagerApi.getStorageSettings()));
            if(settingsStep.__cancelled || seq !== boardMigrationSeq) return {status:'cancelled', migrated:0};
            applyStorageSettingsData(settingsStep.value || {});

            let allowedRoots = Array.isArray(allowedRootSettingsState?.roots) ? allowedRootSettingsState.roots : [];
            if(canManageAllowedRoots()){
                try {
                    const rootsStep = await raceMigrationCancel(seq, apiJsonResponse(assetManagerHttp.request('/api/storage-settings/roots', {method:'GET', credentials:'same-origin'})));
                    if(rootsStep.__cancelled || seq !== boardMigrationSeq) return {status:'cancelled', migrated:0};
                    allowedRoots = Array.isArray(rootsStep.value?.roots) ? rootsStep.value.roots : allowedRoots;
                } catch(_) {}
            }

            const existingByKey = new Map();
            localLibraries.forEach(lib => {
                const key = pathCompareKey(lib.path || '');
                if(key) existingByKey.set(key, lib);
            });
            const uniqueTasks = new Map();
            const relativeTerminal = new Map();
            stored.customBoards.forEach(board => {
                (board.sources || []).forEach(source => {
                    const direct = String(source.path || '').trim();
                    if(direct && !isAbsoluteDirectoryPath(direct)){
                        //  M3：相对路径先于 id 链判定；多段/含 .. 直接落 RELATIVE_PATH 终态（零写请求）。
                        const relNorm = normalizeRelativePath(direct);
                        const isMulti = relNorm.includes('/') || relNorm.split('/').some(seg => seg === '..');
                        if(isMulti){
                            const pathKey = pathCompareKey(direct);
                            const sourceName = String(source.name || `${board.name || '资源文件夹'}素材`).trim() || '用户素材';
                            relativeTerminal.set(pathKey, {code:'RELATIVE_PATH', terminal:true, reason:`相对路径“${direct}”无法直接使用，请指定绝对目录`, sourceName});
                            return;
                        }
                        // 单段相对目录名：走 id 链解析，整段结尾匹配才允许迁移。
                        const resolved = resolveMigrationSourcePath(source);
                        const pathKey = pathCompareKey(resolved);
                        if(!resolved || !pathKey || !isAbsoluteDirectoryPath(resolved) || !matchesRelativePathSegment(relNorm, resolved)){
                            relativeTerminal.set(pathKey || pathCompareKey(direct), {code:'RELATIVE_PATH', terminal:true, reason:`相对路径“${direct}”无法直接使用，请指定绝对目录`, sourceName:String(source.name || `${board.name || '资源文件夹'}素材`).trim() || '用户素材'});
                            return;
                        }
                        if(!uniqueTasks.has(pathKey)){
                            uniqueTasks.set(pathKey, {
                                pathKey,
                                path:resolved,
                                sourceName:String(source.name || `${board.name || '资源文件夹'}素材`).trim() || '用户素材',
                            });
                        }
                        return;
                    }
                    const resolvedPath = resolveMigrationSourcePath(source);
                    const pathKey = pathCompareKey(resolvedPath);
                    if(!resolvedPath || !pathKey) return;
                    if(!uniqueTasks.has(pathKey)){
                        uniqueTasks.set(pathKey, {
                            pathKey,
                            path:resolvedPath,
                            sourceName:String(source.name || `${board.name || '资源文件夹'}素材`).trim() || '用户素材',
                        });
                    }
                });
            });

            const outcomes = new Map();
            //  M3：相对路径终态先于任何请求落盘（零持久请求）。
            relativeTerminal.forEach((terminal, pathKey) => outcomes.set(pathKey, {ok:false, ...terminal}));
            const pathJobs = [...uniqueTasks.values()].map(async taskInfo => {
                if(existingByKey.has(taskInfo.pathKey)){
                    outcomes.set(taskInfo.pathKey, {ok:true, alreadyExisted:true});
                    return;
                }
                const rejection = describeResourceFolderPathRejection(taskInfo.path);
                if(rejection){
                    outcomes.set(taskInfo.pathKey, {ok:false, code:'NOT_PERMITTED', terminal:true, reason:rejection});
                    return;
                }
                const removedMatch = allowedRoots.find(rootItem => (
                    rootItem?.active === false &&
                    pathCompareKey(rootItem.path || '') &&
                    (pathCompareKey(taskInfo.path) === pathCompareKey(rootItem.path) || pathCompareKey(taskInfo.path).startsWith(`${pathCompareKey(rootItem.path)}/`))
                ));
                const activeMatch = allowedRoots.find(rootItem => (
                    rootItem?.active !== false &&
                    pathCompareKey(rootItem.path || '') &&
                    (pathCompareKey(taskInfo.path) === pathCompareKey(rootItem.path) || pathCompareKey(taskInfo.path).startsWith(`${pathCompareKey(rootItem.path)}/`))
                ));
                if(removedMatch && !activeMatch){
                    outcomes.set(taskInfo.pathKey, {ok:false, code:'ROOT_REMOVED', terminal:true, reason:'该文件夹曾被移出资源库，请在「设置 › 权限」恢复或手动添加'});
                    return;
                }
                try {
                    const source = await attachPathToAssetBoard('', taskInfo.sourceName, taskInfo.path, {silentMigration:true});
                    if(source){
                        convertedCount += 1;
                        outcomes.set(taskInfo.pathKey, {ok:true, source});
                    } else {
                        // attachPathToAssetBoard 返回 null：用户取消恢复确认 vs 其他未确认
                        if(consumeAllowedRootRestoreCancelled()){
                            outcomes.set(taskInfo.pathKey, {ok:false, code:'USER_CANCELLED', terminal:true, reason:MIGRATION_USER_CANCELLED_REASON});
                        } else {
                            outcomes.set(taskInfo.pathKey, {ok:false, code:'UNRESOLVED', terminal:true, reason:'迁移未确认，请手动添加该资源文件夹'});
                        }
                    }
                } catch(err){
                    const classification = classifyMigrationFailure(err);
                    outcomes.set(taskInfo.pathKey, {ok:false, code:classification.code, terminal:classification.terminal, reason:classification.reason});
                }
            });

            const jobsStep = await raceMigrationCancel(seq, Promise.allSettled(pathJobs));
            if(jobsStep.__cancelled || seq !== boardMigrationSeq) return {status:'cancelled', migrated:convertedCount};

            // 仅在全部在途请求结束后再读取最新 localStorage 扣减成功看板，保证慢请求完成前绝不删看板定义。
            const latest = readBoardNavigationState();
            const remainingBoards = [];
            const blockedBoards = [];
            latest.customBoards.forEach(board => {
                const pendingSources = [];
                (board.sources || []).forEach(source => {
                    // 相对路径：先以相对名判定，不进 id 链外的其他流程（未完结时保留原路径）。
                    const directPath = String(source.path || '').trim();
                    if(directPath && !isAbsoluteDirectoryPath(directPath)){
                        const relNorm = normalizeRelativePath(directPath);
                        const isMulti = relNorm.includes('/') || relNorm.split('/').some(seg => seg === '..');
                        const resolved = isMulti ? '' : resolveMigrationSourcePath(source);
                        const matched = !isMulti && resolved && isAbsoluteDirectoryPath(resolved) && matchesRelativePathSegment(relNorm, resolved);
                        const targetPath = matched ? resolved : directPath;
                        const pathKey = pathCompareKey(matched ? resolved : directPath);
                        const outcome = outcomes.get(pathKey);
                        if(outcome && outcome.ok){
                            // id 链解析成功并迁移完成 → 只扣该来源
                            return;
                        }
                        const blockedEntry = outcome ? {
                            boardId:board.id, boardName:board.name, path:targetPath,
                            reason:outcome.reason, code:outcome.code || 'RELATIVE_PATH', sourceId:String(source.id || ''),
                        } : {
                            boardId:board.id, boardName:board.name, path:targetPath,
                            reason:`相对路径“${directPath}”无法直接使用，请指定绝对目录`, code:'RELATIVE_PATH', sourceId:String(source.id || ''),
                        };
                        pendingSources.push({...source, path:targetPath, migrationState:'needs-attention', migrationReason:blockedEntry.code});
                        blockedBoards.push(blockedEntry);
                        return;
                    }
                    const resolvedPath = resolveMigrationSourcePath(source);
                    const pathKey = pathCompareKey(resolvedPath);
                    if(!resolvedPath || !pathKey){
                        const sid = String(source.id || '').trim();
                        const matchedById = sid ? localLibraries.some(lib => String(lib.id || '') === sid) : false;
                        // 仅当按 id 确切命中已知库、或属于无 id 的历史空壳占位条目时扣减；
                        // 未能解析物理路径的 local_extra_* / root_* 来源必须保留原看板与提示，严禁静默丢弃。
                        if(matchedById || !sid || !/^local_extra_|^root_/.test(sid)){
                            return;
                        }
                        pendingSources.push({...source, migrationState:'needs-attention', migrationReason:'UNRESOLVED'});
                        blockedBoards.push({boardId:board.id, boardName:board.name, path:sid, reason:'未能解析该来源的物理路径，请检查设置后重试', code:'UNRESOLVED', sourceId:sid});
                        return;
                    }
                    const outcome = outcomes.get(pathKey);
                    if(!outcome){
                        pendingSources.push({...source, path:resolvedPath, migrationState:'pending'});
                        blockedBoards.push({boardId:board.id, boardName:board.name, path:resolvedPath, reason:'迁移被中断，将在下次加载续跑', code:'INTERRUPTED', sourceId:String(source.id || '')});
                        return;
                    }
                    if(!outcome.ok){
                        pendingSources.push({...source, path:resolvedPath, migrationState:outcome.terminal === false ? 'pending' : 'needs-attention', migrationReason:outcome.code || 'UNKNOWN'});
                        blockedBoards.push({boardId:board.id, boardName:board.name, path:resolvedPath, reason:outcome.reason, code:outcome.code || 'UNKNOWN', sourceId:String(source.id || '')});
                    }
                });
                if(pendingSources.length){
                    remainingBoards.push({...board, sources:pendingSources});
                }
            });

            const migrationMeta = {
                status:remainingBoards.length ? 'partial' : 'done',
                blockedBoards,
                updatedAt:new Date().toISOString(),
                failedMessage:'',
                lastRun:{status:remainingBoards.length ? 'partial' : 'done', updatedAt:new Date().toISOString()},
            };
            writePersistedBoardNavigation(remainingBoards, migrationMeta);
            setBoardMigrationState({
                running:false,
                blockedBoards,
                failedMessage:'',
                completed:remainingBoards.length === 0,
                dismissed:false,
            });
            if(convertedCount > 0){
                void loadAssetAllowedRootPaths().catch(() => null);
                void refreshRegistryFacetData().catch(error => reportRegistryWriteRefreshFailure('来源迁移已完成，但目录计数刷新失败', error));
                void refreshRegistryAssets().catch(error => reportRegistryWriteRefreshFailure('来源迁移已完成，但列表刷新失败', error));
            }
            if(activeTab && !assetBoardById(activeTab) && !['inbox','local','assets'].includes(activeTab)) setActiveTab('registry');
            renderBoardNavigation();
            notifyShellTreeSnapshot();
            render();
            if(!remainingBoards.length){
                setStatus(convertedCount > 0 ? `已将 ${convertedCount} 个资源库来源迁移为资源文件夹` : '资源库结构已同步');
            } else {
                setStatus('部分资源库来源待管理员授权或迁移失败，已保留原看板定义');
            }
            return {status:remainingBoards.length ? 'partial' : 'done', migrated:convertedCount, blockedBoards};
        } catch(err) {
            if(seq !== boardMigrationSeq) return {status:'cancelled', migrated:convertedCount};
            const reason = err?.message || '读取资源设置或迁移旧版资源库来源失败，请点击重试。';
            const latest = readBoardNavigationState();
            const failedBlocked = [];
            latest.customBoards.forEach(board => {
                (board.sources || []).forEach(source => {
                    failedBlocked.push({
                        boardId:board.id,
                        boardName:board.name,
                        path:resolveMigrationSourcePath(source) || String(source.id || ''),
                        reason,
                        code:'INTERRUPTED',
                        sourceId:String(source.id || ''),
                    });
                });
            });
            writePersistedBoardNavigation(latest.customBoards, {
                status:'partial',
                blockedBoards:failedBlocked,
                updatedAt:new Date().toISOString(),
                failedMessage:reason,
                lastRun:{status:'partial', updatedAt:new Date().toISOString()},
            });
            setBoardMigrationState({
                running:false,
                blockedBoards:failedBlocked,
                failedMessage:reason,
                completed:false,
                dismissed:false,
            });
            setStatus('旧版资源库来源迁移失败，已保留原看板定义');
            renderBoardNavigation();
            render();
            return {status:'failed', error:reason, migrated:convertedCount, blockedBoards:failedBlocked};
        } finally {
            if(boardMigrationState.running && seq === boardMigrationSeq){
                setBoardMigrationState({...boardMigrationState, running:false});
            }
            releaseBoardMigrationLock(tabId);
        }
    })();
    organizeState.activeBoardMigration = {seq, promise:task};
    try {
        return await task;
    } finally {
        if(organizeState.activeBoardMigration?.promise === task) organizeState.activeBoardMigration = null;
    }
}

function renderBoardSourceModal(){
    //  重要 1：指定目录复用「添加资源文件夹」弹窗（legacy 上下文）。
    // 弹窗主标题与确认按钮文案保持「添加资源文件夹 / 添加来源」统一不变；
    // legacy 上下文只变副标题 / 路径预填与占位提示，不改默认管道语义。
    const legacy = boardSourceState.legacy || null;
    const legacySubtitle = legacy ? '为旧版资源库来源指定一个绝对目录；成功后该来源将从待迁移账本中移除。' : '添加一个可上传和分类的素材目录。';
    let overlay = document.getElementById('boardSourceOverlay');
    if(!boardSourceState.open){ overlay?.remove(); return; }
    if(!overlay){
        overlay = document.createElement('div');
        overlay.id = 'boardSourceOverlay';
        overlay.className = 'storage-settings-overlay board-create-overlay';
        document.body.appendChild(overlay);
    }
    const errorHtml = boardSourceState.error
        ? `<div class="board-create-error" role="alert"><i data-lucide="alert-circle"></i><span>${escapeHtml(boardSourceState.error)}</span></div>`
        : '';
    const pickerStatus = boardSourceState.picking
        ? '正在选择文件夹；关闭可取消，本次尚未提交。'
        : boardSourceState.validating
            ? '正在检查服务端目录访问权限；关闭可取消，检查不会写入授权或来源。'
            : boardSourceState.saving
                ? '正在提交资源文件夹登记并受理索引任务…'
                : '';
    const pickerStatusHtml = pickerStatus
        ? `<p class="board-source-picker-status" role="status" aria-live="polite">${escapeHtml(pickerStatus)}</p>`
        : '';
    const fieldsDisabled = boardSourceState.saving || boardSourceState.picking || boardSourceState.validating;
    overlay.innerHTML = `<div class="board-source-modal" data-floating-content role="dialog" aria-modal="true" aria-labelledby="boardSourceTitle">
        <div class="storage-settings-head"><div><strong id="boardSourceTitle">添加资源文件夹</strong><span>${escapeHtml(legacySubtitle)}</span></div><button type="button" data-board-source-close aria-label="关闭" ${boardSourceState.saving ? 'disabled' : ''}><i data-lucide="x"></i></button></div>
        <div class="board-source-form-wrap"><div class="board-source-form-head"><strong>添加素材路径</strong><span>可选择已有来源，或添加新的本机 / NAS 路径。</span></div><div class="board-source-form">
            <label><span>已有来源</span><select id="boardSourceExisting" class="board-source-select" ${fieldsDisabled ? 'disabled' : ''}><option value="">新建素材路径</option>${localLibraries.map(lib => `<option value="${escapeAttr(lib.id)}" ${boardSourceState.existingId === lib.id ? 'selected' : ''}>${escapeHtml(lib.name)} · ${escapeHtml(lib.path || '')}</option>`).join('')}</select></label>
            <label><span>来源名称</span><input id="boardSourceName" maxlength="40" value="${escapeAttr(boardSourceState.name ?? '用户素材')}" placeholder="例如：NAS 品牌素材" ${fieldsDisabled ? 'disabled' : ''}></label>
            <label class="board-source-path-label"><span>素材路径</span><div class="board-source-path-row"><input id="boardSourcePath" value="${escapeAttr(boardSourceState.path || '')}" placeholder="${legacy ? 'D:\\Assets 或 NAS 共享目录（绝对路径，例如 D:\\Assets 或 /mnt/nas/assets）' : 'D:\\Assets 或 NAS 共享目录'}" ${fieldsDisabled ? 'disabled' : ''}><button class="hw-btn hw-btn-icon" type="button" data-board-source-pick aria-label="选择文件夹" title="选择文件夹" ${fieldsDisabled ? 'disabled' : ''}><i data-lucide="folder-open"></i></button></div></label>
            ${pickerStatusHtml}
            ${errorHtml}
        </div></div>
        <div class="board-create-actions"><button class="hw-btn" type="button" data-board-source-editor-cancel ${boardSourceState.saving ? 'disabled' : ''}>关闭</button><button class="hw-btn hw-btn-gold" type="button" data-board-source-confirm ${(boardSourceState.saving || boardSourceState.picking || boardSourceState.validating) ? 'disabled' : ''}><i data-lucide="${(boardSourceState.saving || boardSourceState.picking || boardSourceState.validating) ? 'loader-2' : 'folder-plus'}"></i><span>${boardSourceState.picking ? '正在选择…' : boardSourceState.validating ? '正在检查…' : boardSourceState.saving ? '正在添加…' : '添加来源'}</span></button></div>
    </div>`;
    markAssetFloatingSurface(overlay, {surface:'asset-board-source', content:'.board-source-modal', close:closeBoardSourceModal});
    refreshIcons();
}

function openBoardSourceModal(boardId='', editor='new'){
    const active = typeof document !== 'undefined' ? document.activeElement : null;
    organizeState.boardSourceFocusTarget = (active && active !== document.body && typeof active.focus === 'function')
        ? active
        : (window.parent?.document?.getElementById('assetSidebarCreate') || document.querySelector('#assetBoardTabs [data-board-create]') || null);
    boardSourceState.abortController?.abort?.(); setBoardSourceState({open:true, boardId:'', editor:editor || 'new', existingId:'', name:'用户素材', nameCustom:false, pickedValidatedPath:'', path:'', error:'', saving:false, picking:false, validating:false, abortController:null, generation:Number(boardSourceState?.generation || 0)});
    renderBoardSourceModal();
}

function closeBoardSourceModal(){
    //  重要 1：legacy 上下文关闭时释放独立 action lock（finally 校验 owner）。
    if(boardSourceState.legacy){
        releaseMigrationActionLock(boardSourceState.legacyLockOwner || '');
        boardSourceState.legacy = null;
        boardSourceState.legacyLockOwner = '';
    }
    //  §7：关闭弹窗递增 generation 并复位 saving——迟到的返回不再触发
    // 成功文案 / 刷新 / 侧栏重绘；已在途的请求允许服务端完成（阶段B），真实
    // 状态由下次 facets/settings 刷新恢复。
    boardSourceState.generation = Number(boardSourceState.generation || 0) + 1;
    boardSourceState.abortController?.abort?.(); boardSourceState.abortController = null; closeActivePhysicalRootReuseModal(); boardSourceState.saving = false;
    boardSourceState.picking = false;
    boardSourceState.validating = false;
    boardSourceState.error = '';
    boardSourceState.open = false;
    renderBoardSourceModal();
    const focusTarget = organizeState.boardSourceFocusTarget;
    organizeState.boardSourceFocusTarget = null;
    if(focusTarget && typeof focusTarget.focus === 'function'){
        try { focusTarget.focus(); } catch(_) {}
    }
}

function cancelBoardSourceEditor(){
    closeBoardSourceModal();
}

async function confirmBoardSource(options={}){
    //  §1/§7：确认忙碌守卫（忙碌中忽略重复确认）；capture 当前代际，
    // 关闭弹窗后迟到的返回不得触发成功文案/刷新/侧栏重绘（阶段B：服务端完成，UI 静默）。
    if(boardSourceState.saving) return;
    const generation = Number(boardSourceState.generation || 0);
    const existingId = String(document.getElementById('boardSourceExisting')?.value || '');
    const name = String(document.getElementById('boardSourceName')?.value || '用户素材').trim();
    const path = String(document.getElementById('boardSourcePath')?.value || '').trim();
    Object.assign(boardSourceState, {existingId, name, path, saving:true, error:''});
    renderBoardSourceModal();
    try {
        let source = null;
        if(existingId){
            const lib = localLibraries.find(item => item.id === existingId);
            if(lib) source = {id:lib.id, name:storageCleanName(name || lib.name, lib.name), path:lib.path};
            if(source){
                const reindexed = await reindexAssetSource(source.id);
                source.job_id = acceptedAssetIndexJobId(reindexed);
            }
            if(Number(boardSourceState.generation || 0) !== generation) return;
        } else {
            if(!path){ boardSourceState.error = '请输入素材路径'; setStatus(boardSourceState.error); return; }
            options = {...options, isStale: () => Number(boardSourceState.generation || 0) !== generation, signal: boardSourceState.abortController?.signal}; source = await attachPathToAssetBoard('', name, path, options);
            if(Number(boardSourceState.generation || 0) !== generation) return;
        }
        if(!source) return;
        const legacy = boardSourceState.legacy;
        if(legacy){
            //  重要 1：指定目录成功路径——写回前重读校验锁，再只扣该来源。
            onLegacyRepairConfirmed(legacy.boardId, legacy.sourceId, source);
            closeBoardSourceModal();
            return;
        }
        closeBoardSourceModal();
        if(source.path && source.id) assetAllowedRootPaths.set(source.id, source.path);
        void loadAssetAllowedRootPaths({force:true}).then(() => notifyShellTreeSnapshot()).catch(() => null);
        void refreshRegistryFacetData().catch(() => null);
        notifyShellTreeSnapshot();
        render();
        setStatus(source.refreshWarning || `已受理资源文件夹“${source.name}”，正在建立索引`);
        if(source?.job_id){
            waitForAssetIndexJob(source.job_id, source.name).catch(() => {}); waitForIndexedAssetSnapshot(source.job_id, source.name).catch(() => {});
        }
    } catch(err) {
        if(Number(boardSourceState.generation || 0) === generation){
            boardSourceState.error = err?.code === 'RESOURCE_FOLDER_BACKEND_UNAVAILABLE'
                ? '当前文件夹后端不可访问，需授权（共享）给后端'
                : (err?.message || '添加资源文件夹失败');
            setStatus(boardSourceState.error);
        }
    } finally {
        if(Number(boardSourceState.generation || 0) === generation){
            boardSourceState.saving = false;
            if(boardSourceState.open) renderBoardSourceModal();
        }
    }
}

export { runAssetBoardOneTimeMigration, renderBoardSourceModal, openBoardSourceModal, closeBoardSourceModal, cancelBoardSourceEditor, confirmBoardSource };
