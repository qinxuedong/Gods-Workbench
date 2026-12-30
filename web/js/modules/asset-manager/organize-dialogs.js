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
import { acceptedAssetIndexJobId, executeResourceFolderAction } from './organize-folders.js';
import { assetOrganizeCreateFolder, assetOrganizeDeleteFolder, beginAssetOrganizeRename, customBoardWritableRoots, showAssetOrganizeToast } from './organize-folders-render.js';
import { migrationActionLockIsOurs, migrationActionLockLost, settleLegacySourceMigration } from './organize-boards.js';
import { apiJsonResponse, assetBoardById, assetOrganizeDefaultRootId, assetOrganizeDialog, assetOrganizeDropHint, assetOrganizeMenu, assetOrganizeOpenFolderInSystem, assetOrganizeWritableRoot, assetRackRoots, boardFolderCreateState, boardFolderSelection, boardSourceSelection, boardSourceState, closeAssetOrganizeMenu, escapeAttr, escapeHtml, localLibraries, refreshIcons, reindexAssetSource, root, setAssetOrganizeDialog, setAssetOrganizeDropHint, setBoardFolderCreateState, setStatus, storageCleanName } from '../asset-manager.js';
import { applyStorageSettingsData } from './settings-directory-browser.js';
import assetManagerApi from './api.js';
import { markAssetFloatingSurface } from './preview-lightbox.js';
// 指定目录成功后的回调（供 confirmBoardSource 在 legacy 上下文下调用）。
function onLegacyRepairConfirmed(boardId, sourceId, source){
    // 写回前重读校验持锁；已让渡则刷新提示（不覆盖他标签结果）。
    if(!migrationActionLockIsOurs(boardSourceState.legacyLockOwner || '')){
        migrationActionLockLost(boardSourceState.legacyLockOwner || '');
        return;
    }
    settleLegacySourceMigration(boardId, sourceId, source);
}

function confirmResourceFolderPurge(rootTarget, firstConfirmationSatisfied=false){
    const label = rootTarget.name || rootTarget.path || '资源文件夹';
    const first = firstConfirmationSatisfied || window.confirm(`清除“${label}”的索引与缓存？此操作不可恢复，且不会删除源文件。`);
    return first && window.confirm(`最后确认：清除“${label}”的索引与缓存，不会删除其中的任何源文件。`);
}

function renderHeadTreeInlineEdit(edit, inputId, saveAttr, cancelAttr){
    if(!edit || edit.placement !== 'head') return '';
    const label = edit.label || '名称';
    return `<div class="head-inline-edit">
        <input id="${escapeAttr(inputId)}" type="text" value="${escapeAttr(edit.value || '')}" placeholder="${escapeAttr(label)}">
        <button type="button" class="primary" ${saveAttr} title="保存"><i data-lucide="check"></i><span>保存</span></button>
        <button type="button" ${cancelAttr} title="取消"><i data-lucide="x"></i><span>取消</span></button>
    </div>`;
}

function renderCustomBoardFolderCreateModal(){
    let overlay = document.getElementById('boardFolderCreateOverlay');
    if(!boardFolderCreateState.open){ overlay?.remove(); return; }
    const board = assetBoardById(boardFolderCreateState.boardId);
    if(!board){ boardFolderCreateState.open = false; overlay?.remove(); return; }
    const roots = customBoardWritableRoots(board, boardFolderCreateState.parent);
    if(!roots.some(root => root.id === boardFolderCreateState.rootId)) boardFolderCreateState.rootId = roots[0]?.id || '';
    const selectedRoot = roots.find(root => root.id === boardFolderCreateState.rootId) || roots[0] || null;
    const parentLabel = boardFolderCreateState.parent || '根目录';
    const unavailableMessage = roots.length ? '' : '当前资源库没有可写素材来源';
    const error = boardFolderCreateState.error || unavailableMessage;
    if(!overlay){
        overlay = document.createElement('div');
        overlay.id = 'boardFolderCreateOverlay';
        overlay.className = 'storage-settings-overlay board-edit-overlay';
        document.body.appendChild(overlay);
    }
    overlay.innerHTML = `<div class="board-source-modal board-library-edit-modal" data-floating-content role="dialog" aria-modal="true" aria-labelledby="boardFolderCreateTitle">
        <div class="storage-settings-head"><div><strong id="boardFolderCreateTitle">新建文件夹</strong><span>在“${escapeHtml(board.name)}”的当前目录中创建实体文件夹。</span></div><button type="button" data-board-folder-create-close aria-label="关闭" ${boardFolderCreateState.saving ? 'disabled' : ''}><i data-lucide="x"></i></button></div>
        <div class="board-source-form board-library-edit-form">
            <label><span>文件夹名称</span><input id="boardFolderCreateName" maxlength="120" value="${escapeAttr(boardFolderCreateState.name || '')}" placeholder="新文件夹" ${boardFolderCreateState.saving ? 'disabled' : ''}></label>
            <label><span>存储来源</span>${roots.length > 1
                ? `<select id="boardFolderCreateRoot" ${boardFolderCreateState.saving ? 'disabled' : ''}>${roots.map(root => `<option value="${escapeAttr(root.id)}" ${root.id === selectedRoot?.id ? 'selected' : ''}>${escapeHtml(root.name)}${root.path ? ` · ${escapeHtml(root.path)}` : ''}</option>`).join('')}</select>`
                : `<input value="${escapeAttr(selectedRoot ? `${selectedRoot.name}${selectedRoot.path ? ` · ${selectedRoot.path}` : ''}` : '无可写来源')}" readonly>`}
            </label>
            <label><span>当前父目录</span><input value="${escapeAttr(parentLabel)}" readonly></label>
        </div>
        ${error ? `<div class="thumbnail-cache-error">${escapeHtml(error)}</div>` : ''}
        <div class="board-create-actions"><button class="hw-btn" type="button" data-board-folder-create-close ${boardFolderCreateState.saving ? 'disabled' : ''}>取消</button><button class="hw-btn hw-btn-gold" type="button" data-board-folder-create-confirm ${boardFolderCreateState.saving || !selectedRoot ? 'disabled' : ''}><i data-lucide="${boardFolderCreateState.saving ? 'loader-2' : 'folder-plus'}"></i><span>${boardFolderCreateState.saving ? '正在创建…' : '创建文件夹'}</span></button></div>
    </div>`;
    markAssetFloatingSurface(overlay, {surface:'asset-board-folder-create', content:'.board-library-edit-modal', close:closeCustomBoardFolderCreateModal});
    refreshIcons();
    if(!boardFolderCreateState.saving) requestAnimationFrame(() => {
        const input = document.getElementById('boardFolderCreateName');
        input?.focus();
        input?.select();
    });
}

function openCustomBoardFolderCreateModal(boardId){
    const board = assetBoardById(boardId);
    if(!board){ setStatus('当前资源库不存在'); return; }
    const selected = boardFolderSelection[board.id] || '';
    const parent = selected && selected !== '__root__' ? selected : '';
    const roots = customBoardWritableRoots(board, parent);
    const preferredIds = [
        board.sourceBoard ? String(board.rootId || '') : '',
        String(boardSourceSelection[board.id] || ''),
        String(board.sources?.[0]?.id || ''),
    ];
    const rootId = preferredIds.find(id => roots.some(root => root.id === id)) || roots[0]?.id || '';
    setBoardFolderCreateState({
        open:true, boardId:board.id, rootId, parent, name:'新文件夹', saving:false,
        error:roots.length ? '' : '当前资源库没有可写素材来源',
    });
    renderCustomBoardFolderCreateModal();
    if(!roots.length) setStatus(boardFolderCreateState.error);
}

function closeCustomBoardFolderCreateModal(){
    if(boardFolderCreateState.saving) return;
    setBoardFolderCreateState({...boardFolderCreateState, open:false, error:''});
    renderCustomBoardFolderCreateModal();
}

/* ----- 弹窗：新建 / 删除确认 / 重名冲突 ----- */
function renderAssetOrganizeDialog(){
    const state = assetOrganizeDialog;
    if(!state) return '';
    if(state.kind === 'create'){
        return `<div class="asset-organize-dialog" data-floating-content role="dialog" aria-modal="true" aria-label="新建子文件夹">
            <header><strong>新建子文件夹</strong><button type="button" class="asset-organize-dialog-close" data-asset-organize-dialog-cancel aria-label="关闭"><i data-lucide="x"></i></button></header>
            <p class="asset-organize-dialog-hint">位置：${escapeHtml(state.locationLabel)}</p>
            <input class="asset-organize-dialog-input" data-asset-organize-dialog-input value="${escapeAttr(state.value || '')}" placeholder="文件夹名称" maxlength="120" aria-label="新文件夹名称">
            <p class="asset-organize-dialog-error" data-asset-organize-dialog-error></p>
            <footer><button class="hw-btn" type="button" data-asset-organize-dialog-cancel>取消</button><button class="hw-btn hw-btn-gold" type="button" data-asset-organize-dialog-confirm>创建</button></footer>
        </div>`;
    }
    if(state.kind === 'delete'){
        return `<div class="asset-organize-dialog" data-floating-content role="dialog" aria-modal="true" aria-label="删除确认">
            <header><strong>删除文件夹</strong><button type="button" class="asset-organize-dialog-close" data-asset-organize-dialog-cancel aria-label="关闭"><i data-lucide="x"></i></button></header>
            <p class="asset-organize-dialog-hint">「${escapeHtml(state.label)}」将移入应用回收站，不会永久删除；删除后可用 Ctrl+Z 撤销。</p>
            <footer><button class="hw-btn" type="button" data-asset-organize-dialog-cancel>取消</button><button class="hw-btn hw-btn-danger" type="button" data-asset-organize-dialog-confirm>删除</button></footer>
        </div>`;
    }
    if(state.kind === 'conflict'){
        return `<div class="asset-organize-dialog" data-floating-content role="dialog" aria-modal="true" aria-label="重名处理">
            <header><strong>目标位置已存在同名项</strong><button type="button" class="asset-organize-dialog-close" data-asset-organize-dialog-cancel aria-label="关闭"><i data-lucide="x"></i></button></header>
            <p class="asset-organize-dialog-hint">「${escapeHtml(state.name)}」在目标文件夹中已存在，请选择处理方式。</p>
            <footer class="asset-organize-dialog-choices">
                <button class="hw-btn" type="button" data-asset-organize-conflict="cancel">取消本次</button>
                <button class="hw-btn" type="button" data-asset-organize-conflict="skip">跳过</button>
                <button class="hw-btn" type="button" data-asset-organize-conflict="rename">改名</button>
                <button class="hw-btn hw-btn-gold" type="button" data-asset-organize-conflict="overwrite">覆盖</button>
            </footer>
        </div>`;
    }
    return '';
}

function syncAssetOrganizeDialog(){
    document.getElementById('assetOrganizeDialog')?.remove();
    if(!assetOrganizeDialog) return;
    const host = document.createElement('div');
    host.id = 'assetOrganizeDialog';
    host.className = 'storage-settings-overlay asset-organize-dialog-overlay';
    host.innerHTML = renderAssetOrganizeDialog();
    document.body.appendChild(host);
    window.FloatingDismissal?.mark?.(host, {kind:'modal', content:'[data-floating-content], [role="dialog"]', close:() => closeAssetOrganizeDialog('cancel'), removeOnClose:true});
    refreshIcons();
    const input = host.querySelector('[data-asset-organize-dialog-input]');
    if(input){
        input.focus();
        input.select?.();
        return;
    }
    requestAnimationFrame(() => host.querySelector('button:not([disabled])')?.focus({preventScroll:true}));
}

function openAssetOrganizeDialog(state){
    setAssetOrganizeDialog(state);
    syncAssetOrganizeDialog();
}

function closeAssetOrganizeDialog(result='cancel'){
    const state = assetOrganizeDialog;
    setAssetOrganizeDialog(null);
    document.getElementById('assetOrganizeDialog')?.remove();
    if(state && typeof state.resolve === 'function'){
        try { state.resolve(result); } catch(_) {}
    }
}

function setAssetOrganizeDialogError(text=''){
    const el = document.querySelector('#assetOrganizeDialog [data-asset-organize-dialog-error]');
    if(el) el.textContent = String(text || '');
}

/* ----- 新建 / 改名 / 删除 / 在系统中打开 ----- */
function openAssetOrganizeCreateDialog(target, presetRootId=''){
    const rootId = String(presetRootId || target?.rootId || assetOrganizeDefaultRootId() || '');
    if(!assetOrganizeWritableRoot(rootId)){
        showAssetOrganizeToast('没有可写入的资源文件夹');
        return;
    }
    const parentPath = target ? String(target.path || '') : '';
    const locationLabel = parentPath
        ? `${assetRackRoots().find(root => String(root.id || '') === rootId)?.name || '资源文件夹'} / ${parentPath}`
        : `${assetRackRoots().find(root => String(root.id || '') === rootId)?.name || '资源文件夹'} / 根目录`;
    openAssetOrganizeDialog({kind:'create', rootId, parentPath, locationLabel, value:'新文件夹'});
}

/* ----- 拖拽：素材卡片 / 文件夹 ----- */
function clearAssetOrganizeDropHint(){
    if(assetOrganizeDropHint?.row){
        assetOrganizeDropHint.row.classList.remove('is-organize-drop-into', 'is-organize-drop-before', 'is-organize-drop-after');
    }
    setAssetOrganizeDropHint(null);
}

function applyAssetOrganizeDropHint(row, zone, before){
    if(assetOrganizeDropHint?.row === row && assetOrganizeDropHint.zone === zone) return;
    clearAssetOrganizeDropHint();
    if(zone === 'into') row.classList.add('is-organize-drop-into');
    else row.classList.add(before ? 'is-organize-drop-before' : 'is-organize-drop-after');
    setAssetOrganizeDropHint({row, zone});
}

/* ----- body 级浮层的点击委托（菜单/弹窗/toast 不在 #assetManagerRoot 内） ----- */
async function handleAssetOrganizeOverlayClick(event){
    const target = event.target;
    if(!target?.closest?.('#assetOrganizeMenu, #assetOrganizeDialog, #assetOrganizeToast')) return false;
    if(target.closest('[data-asset-organize-remove-root]') || target.closest('[data-asset-organize-purge-root]')){
        const current = assetOrganizeMenu;
        const action = target.closest('[data-asset-organize-remove-root]') ? 'remove' : 'purge';
        closeAssetOrganizeMenu();
        if(current?.isRoot) await executeResourceFolderAction(current, action);
        return true;
    }
    if(target.closest('[data-asset-organize-new]')){ const current = assetOrganizeMenu; closeAssetOrganizeMenu(); openAssetOrganizeCreateDialog(current); return true; }
    if(target.closest('[data-asset-organize-rename]')){ const current = assetOrganizeMenu; closeAssetOrganizeMenu(); if(current && !current.isRoot) beginAssetOrganizeRename(current); return true; }
    if(target.closest('[data-asset-organize-open]')){ const current = assetOrganizeMenu; closeAssetOrganizeMenu(); if(current) await assetOrganizeOpenFolderInSystem(current); return true; }
    if(target.closest('[data-asset-organize-delete]')){ const current = assetOrganizeMenu; closeAssetOrganizeMenu(); if(current && !current.isRoot) await assetOrganizeDeleteFolder(current); return true; }
    const conflictChoice = target.closest('[data-asset-organize-conflict]');
    if(conflictChoice){ closeAssetOrganizeDialog(conflictChoice.dataset.assetOrganizeConflict || 'cancel'); return true; }
    if(target.closest('[data-asset-organize-dialog-cancel]')){ closeAssetOrganizeDialog('cancel'); return true; }
    if(target.closest('[data-asset-organize-dialog-confirm]')){
        const state = assetOrganizeDialog;
        if(!state) return true;
        if(state.kind === 'delete'){ closeAssetOrganizeDialog('confirm'); return true; }
        if(state.kind === 'create'){
            const input = document.querySelector('#assetOrganizeDialog [data-asset-organize-dialog-input]');
            const confirmBtn = document.querySelector('#assetOrganizeDialog [data-asset-organize-dialog-confirm]');
            if(confirmBtn?.disabled) return true;
            try {
                setAssetOrganizeDialogError('');
                if(confirmBtn){ confirmBtn.disabled = true; confirmBtn.textContent = '创建中...'; }
                await assetOrganizeCreateFolder(state, input?.value || '');
                if(assetOrganizeDialog === state) closeAssetOrganizeDialog('created');
            } catch(err) {
                if(assetOrganizeDialog === state){
                    setAssetOrganizeDialogError(err?.message || '新建文件夹失败');
                    if(confirmBtn){ confirmBtn.disabled = false; confirmBtn.textContent = '创建'; }
                }
                setStatus(err?.message || '新建文件夹失败');
                showAssetOrganizeToast(err?.message || '新建文件夹失败');
            }
            return true;
        }
        return true;
    }
    if(target.id === 'assetOrganizeDialog'){ closeAssetOrganizeDialog('cancel'); return true; }
    return true;
}

function closeBoardEditModal(){}

function closeActivePhysicalRootReuseModal(){
    const fn = organizeState.activePhysicalRootReuseCloser;
    organizeState.activePhysicalRootReuseCloser = null;
    if(typeof fn === 'function'){
        try { fn(); } catch(_) {}
    }
}

async function finalizeReusedPhysicalRoot(choice, sourceName, cleanPath, options={}){
    const isStale = typeof options?.isStale === 'function' ? options.isStale : () => false;
    if(isStale()) return null;
    const targetId = String(choice?.confirmation?.storage_root_id || choice?.candidate?.storage_root_id || '');
    const fallbackName = storageCleanName(sourceName || choice?.confirmation?.name || choice?.candidate?.name, choice?.candidate?.name || '用户素材');
    let refreshWarning = '';
    try {
        const saved = await apiJsonResponse(assetManagerApi.getStorageSettings());
        if(isStale()) return null;
        applyStorageSettingsData(saved || {});
    } catch(_) {
        if(isStale()) return null;
        refreshWarning = `已关联/恢复已有根“${fallbackName}”，但刷新存储设置失败，请手动刷新`;
    }
    const registered = localLibraries.find(lib => String(lib.id) === targetId);
    const source = {
        id:targetId,
        name:storageCleanName(sourceName || choice?.confirmation?.name || choice?.candidate?.name, choice?.candidate?.name || '用户素材'),
        path:registered?.path || cleanPath,
    };
    if(isStale()) return null;
    if(!refreshWarning){
        setStatus(`已复用已有根“${source.name}”，正在增量对齐索引…`);
    }
    try {
        const reindexed = await reindexAssetSource(source.id);
        if(isStale()) return null;
        source.job_id = acceptedAssetIndexJobId(reindexed);
    } catch(_) {
        if(isStale()) return null;
        refreshWarning = refreshWarning || `已关联/恢复已有根“${source.name}”，但触发增量索引失败，请手动刷新或重建索引`;
    }
    if(refreshWarning){
        source.refreshWarning = refreshWarning;
    }
    return source;
}

function confirmPhysicalRootReuseModal(path, candidates, expectedVersion, options={}){
    const isStale = typeof options?.isStale === 'function' ? options.isStale : () => false;
    if(isStale()) return Promise.resolve(null);
    return new Promise(resolve => {
        const list = Array.isArray(candidates) ? candidates : [];
        const previousFocus = typeof document !== 'undefined' ? document.activeElement : null;
        const overlay = document.createElement('div');
        overlay.className = 'storage-settings-overlay root-alias-confirm-overlay';
        const itemsHtml = list.map(candidate => {
            const isRemoved = String(candidate.root_status || '') === 'removed';
            const statusText = isRemoved ? '历史已移除根' : '当前活跃根';
            const count = Number(candidate.asset_count || 0);
            const name = escapeHtml(candidate.name || candidate.storage_root_id || '已有来源');
            const btnLabel = list.length > 1
                ? `关联/恢复「${name}」（保留原资产 ID 与画布引用）`
                : '关联/恢复已有根（保留原资产 ID 与画布引用）';
            return `<div class="root-alias-candidate-row" data-root-alias-item="${escapeAttr(candidate.storage_root_id)}" data-root-status="${escapeAttr(isRemoved ? 'removed' : 'active')}" style="display:flex;flex-direction:column;gap:8px;padding:10px 12px;border:1px solid var(--border, var(--gw-border));border-radius:6px;background:var(--gw-control-bg, var(--card));">
                <div style="display:flex;flex-wrap:wrap;align-items:center;justify-content:space-between;gap:6px;">
                    <strong>${name}</strong>
                    <span style="font-size:var(--gw-type-body-sm);line-height:var(--gw-leading-body-sm);color:var(--text-muted, var(--gw-text-muted));">${statusText} · ${count} 条已有资产</span>
                </div>
                <button class="hw-btn hw-btn-gold" type="button" data-root-alias-confirm="${escapeAttr(candidate.storage_root_id)}" style="width:100%;justify-content:center;">${btnLabel}</button>
            </div>`;
        }).join('');
        overlay.innerHTML = `<section class="board-source-modal" data-floating-content role="dialog" aria-modal="true" aria-labelledby="rootAliasConfirmTitle" style="max-width:560px;width:min(560px, calc(100vw - 32px));">
            <header class="storage-settings-head">
                <div>
                    <strong id="rootAliasConfirmTitle">检测到同一物理目录的已有素材根</strong>
                    <p class="root-alias-confirm-subtitle" style="margin:4px 0 0;font-size:var(--gw-type-body-sm);line-height:var(--gw-leading-body-sm);color:var(--text-muted, var(--gw-text-muted));">建议优先关联或恢复已有根，保留原有 asset_id 与画布/项目引用。</p>
                </div>
                <button class="hw-btn" type="button" data-root-alias-cancel data-root-alias-close aria-label="关闭" title="关闭"><i data-lucide="x"></i></button>
            </header>
            <p class="board-create-summary" style="word-break:break-word;">${escapeHtml(path)}</p>
            <div class="root-alias-candidate-list" style="display:flex;flex-direction:column;gap:10px;margin:10px 0;">${itemsHtml}</div>
            <p class="root-alias-warning-note" role="note" style="font-size:var(--gw-type-body-sm);line-height:var(--gw-leading-body-sm);margin:8px 0;color:var(--gw-warning, var(--gold-primary));">警示：若选择新建独立副本，系统将为同一批文件生成全新 asset_id，导致重复索引且既有画布引用不会自动衔接。</p>
            <div class="board-create-error" data-root-alias-error role="alert" style="display:none;"></div>
            <div class="board-create-actions" style="display:flex;flex-wrap:wrap;gap:8px;justify-content:flex-end;margin-top:12px;">
                <button class="hw-btn" type="button" data-root-alias-create-new>仍新建独立副本（显式警示将产生重复索引）</button>
                <button class="hw-btn" type="button" data-root-alias-cancel>取消</button>
            </div>
        </section>`;
        document.body.appendChild(overlay);

        let finished = false;
        let busy = false;
        const setBusy = flag => {
            busy = Boolean(flag);
            for(const btn of overlay.querySelectorAll('button')){
                btn.disabled = busy;
            }
        };
        const showError = msg => {
            const errEl = overlay.querySelector('[data-root-alias-error]');
            if(!errEl) return;
            errEl.textContent = String(msg || '素材路径别名确认失败');
            errEl.style.display = 'flex';
        };
        const onKeydown = event => {
            if(event.key === 'Escape' && !busy){
                event.preventDefault();
                close(null);
            }
        };
        const close = value => {
            if(finished) return;
            finished = true;
            if(organizeState.activePhysicalRootReuseCloser === forceClose) organizeState.activePhysicalRootReuseCloser = null;
            document.removeEventListener('keydown', onKeydown, true);
            overlay.remove();
            if(previousFocus && typeof previousFocus.focus === 'function'){
                try { previousFocus.focus(); } catch(_) {}
            }
            resolve(value);
        };
        const forceClose = () => close(null);
        closeActivePhysicalRootReuseModal();
        organizeState.activePhysicalRootReuseCloser = forceClose;
        document.addEventListener('keydown', onKeydown, true);
        if(typeof markAssetFloatingSurface === 'function'){
            markAssetFloatingSurface(overlay, {
                surface:'asset-root-alias-confirm',
                content:'[role="dialog"]',
                close:() => { if(!busy) close(null); },
            });
        }
        overlay.addEventListener('click', async event => {
            if(busy || finished) return;
            if(isStale()){ close(null); return; }
            if(event.target === overlay || event.target.closest('[data-root-alias-cancel]')){
                close(null);
                return;
            }
            if(event.target.closest('[data-root-alias-create-new]')){
                close({action:'create_new'});
                return;
            }
            const button = event.target.closest('[data-root-alias-confirm]');
            if(!button) return;
            const candidate = list.find(item => String(item.storage_root_id) === String(button.dataset.rootAliasConfirm));
            if(!candidate) return;
            const originalLabel = button.textContent;
            setBusy(true);
            button.textContent = '正在关联/恢复…';
            try {
                const confirmation = await apiJsonResponse(assetManagerApi.confirmRootAlias({
                    path,
                    storage_root_id:candidate.storage_root_id,
                    expected_version:Number(expectedVersion),
                }));
                if(finished || isStale()){
                    close(null);
                    return;
                }
                close({action:'reuse', candidate, confirmation});
            } catch(err) {
                if(finished || isStale()){
                    close(null);
                    return;
                }
                setBusy(false);
                button.textContent = originalLabel;
                const msg = err?.code === 'VERSION_CONFLICT'
                    ? '素材库状态已变更（409 版本冲突），请关闭弹窗后重试'
                    : (err?.message || '素材路径别名确认失败');
                showError(msg);
                if(typeof setStatus === 'function') setStatus(msg);
            }
        });
        if(typeof refreshIcons === 'function') refreshIcons();
        const primaryBtn = overlay.querySelector('[data-root-alias-confirm]');
        if(primaryBtn && typeof primaryBtn.focus === 'function'){
            try { primaryBtn.focus(); } catch(_) {}
        }
    });
}

export { onLegacyRepairConfirmed, confirmResourceFolderPurge, renderHeadTreeInlineEdit, renderCustomBoardFolderCreateModal, openCustomBoardFolderCreateModal, closeCustomBoardFolderCreateModal, renderAssetOrganizeDialog, syncAssetOrganizeDialog, openAssetOrganizeDialog, closeAssetOrganizeDialog, setAssetOrganizeDialogError, openAssetOrganizeCreateDialog, clearAssetOrganizeDropHint, applyAssetOrganizeDropHint, handleAssetOrganizeOverlayClick, closeBoardEditModal, closeActivePhysicalRootReuseModal, finalizeReusedPhysicalRoot, confirmPhysicalRootReuseModal };
