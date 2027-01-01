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

import {formatDate} from './formatters.js';
import {workflowSourceId} from './workflow-assets.js';
import {LUT_THUMB_SAMPLE_HEIGHT, LUT_THUMB_SAMPLE_WIDTH, REGISTRY_PREVIEW_PLACEHOLDER, REGISTRY_PREVIEW_TIMEOUT_MS} from './registry-constants.js';
import {assetVideoUrl, visibleAssetBoards} from './registry-filters-board.js';
import {registrySourceNames} from './registry-filters-folder.js';
import {renderRegistryGroupStructureRemoveButton, renderRegistryIndexInterruptedBanner, renderRegistryStructureCoverflowButton, renderRegistryVersionStructureRemoveButton} from './registry-filters-group.js';
import {registryVisualType} from './registry-filters-query.js';
import {refreshIcons, renderRegistryVersionStructureRemoveDialog} from './registry-filters-rack.js';
import {assetLibraryForItemId, lutPreviewIsAsset, registryStructureMemberAsset} from './registry-filters-structure.js';
import {registryAssetTypeLabel} from './registry-filters.js';
import {registryGroupStructureMembers, registryStructureTypeDisplayName} from './registry-grid-folder.js';
import {assetPreviewUrl, queueRegistryPreviewCold} from './registry-grid-group.js';
import {clearRegistryPreviewWatchdog, deferRegistryPreviewThumb, lutPreviewSourceUrl, registryAssetPreviewPolicyAttr, registryStructurePreviewVersion, withPreviewFallbackUrl} from './registry-grid.js';
import {assetFileExtension, assetKind, assetSupportsImagePreview, assetTabsEl, dismissedInterruptedJobIds, escapeAttr, escapeHtml, promptLibraries, registryPreviewInFlight, registryPreviewWatchdogs, workflowThumb} from './registry-helpers.js';
import {normalizeIndexJobRecord} from './registry-index-jobs.js';
import {activeTab, assetNoticeRemoveTimer, assetNoticeTimer, currentIndexState, currentStatusText, interruptedIndexJobState, registryAssetStructures, registryStructureMutationId, setAssetNoticeRemoveTimer, setAssetNoticeTimer, setInterruptedIndexJobState, setRegistryStructureRemoveState, setWorkspaceContextValue, setWorkspaceTaskContextValue, workspaceContext, workspaceTaskContext} from './registry-state-structure.js';
import {registryPreviewScheduleRevision, registryPreviewUnavailableIconsFrame, setRegistryPreviewSrcObserver, setRegistryPreviewUnavailableIconsFrame} from './registry-state.js';

function renderWorkspaceIndicator(){
    const host = document.querySelector('[data-workspace-indicator]');
    if(!host) return;
    const basis = workspaceTaskContext || workspaceContext;
    if(!basis){ host.hidden = true; return; }
    const workspaceId = basis.workspace_id || workspaceContext?.active_workspace_id || 'ws_local_01';
    const modeLabel = workspaceId === 'ws_nas_01' ? '连接 NAS 工作区' : '独立本机工作区';
    const compatible = workspaceContext?.compatibility?.status === 'compatible';
    const execution = workspaceTaskContext?.execution_machine_id || workspaceContext?.execution_machine_id || 'machine_local_01';
    const result = workspaceTaskContext?.result_root_label || workspaceContext?.result_root_label || modeLabel;
    const task = workspaceTaskContext?.job_id ? ` · 任务 ${workspaceTaskContext.job_id}` : '';
    host.hidden = false;
    host.innerHTML = `<i data-lucide="${compatible ? 'hard-drive' : 'shield-alert'}"></i><span class="workspace-indicator-mode">${escapeHtml(modeLabel)}</span><span class="workspace-indicator-detail">执行：${escapeHtml(execution)} · 结果：${escapeHtml(result)}${escapeHtml(task)}</span>`;
    refreshIcons?.();
}
function showAssetNotice(message,type='success',duration=8000,action=null){
    document.querySelector('[data-asset-notice]')?.remove();
    if(assetNoticeTimer){ clearTimeout(assetNoticeTimer); setAssetNoticeTimer(0); } if(assetNoticeRemoveTimer){ clearTimeout(assetNoticeRemoveTimer); setAssetNoticeRemoveTimer(0); }
    const notice=document.createElement('div');
    const normalizedType = type === 'error' ? 'error' : (type === 'warning' ? 'warning' : 'success');
    notice.className=`asset-operation-notice is-${normalizedType}`;
    notice.dataset.assetNotice='';
    notice.setAttribute('role',normalizedType === 'error' ? 'alert' : 'status');
    if(normalizedType === 'warning'){
        notice.style.borderColor='#9b7b3e';
        notice.style.background='#282112';
        notice.style.color='#f6e7c4';
    }
    const hasAction = Boolean(action && action.label && typeof action.onClick === 'function');
    const actionHtml = hasAction
        ? `<button class="hw-btn hw-btn-gold" type="button" data-asset-notice-action>${escapeHtml(action.label)}</button>`
        : '';
    const iconName = normalizedType === 'error' ? 'circle-alert' : (normalizedType === 'warning' ? 'clock-3' : 'circle-check-big');
    notice.innerHTML=`<i data-lucide="${iconName}"></i><strong>${escapeHtml(message)}</strong>${actionHtml}<button type="button" data-asset-notice-close aria-label="关闭提示"><i data-lucide="x"></i></button>`;
    if(hasAction){
        notice.querySelector('[data-asset-notice-action]')?.addEventListener('click', event => {
            event.preventDefault();
            event.stopPropagation();
            action.onClick();
        });
    }
    document.body.appendChild(notice);
    refreshIcons();
    requestAnimationFrame(()=>notice.classList.add('is-visible'));
    if(duration !== 0 && duration !== null) ((__gw_new) => (setAssetNoticeTimer(__gw_new), __gw_new))(setTimeout(()=>{ setAssetNoticeTimer(0); notice.classList.remove('is-visible'); setAssetNoticeRemoveTimer(setTimeout(()=>{ setAssetNoticeRemoveTimer(0); notice.remove(); },180)); },Math.max(1000,Number(duration||8000))));
}
function renderBoardNavigation(){
    if(!assetTabsEl) return;
    const boards = visibleAssetBoards();
    const embeddedVault = document.documentElement.classList.contains('vault-shell-embedded');
    assetTabsEl.innerHTML = `<div class="asset-board-list">${boards.map(board => {
        const active = board.id === activeTab;
        return `<button class="asset-board-tab btn-segmented-item ${active ? 'active' : ''} ${board.fixed ? 'fixed' : ''}" type="button" role="tab" aria-selected="${active}" tabindex="${active ? '0' : '-1'}" data-tab="${escapeAttr(board.id)}" title="${escapeAttr(board.name)}"><i data-lucide="${escapeAttr(board.icon)}"></i><span>${escapeHtml(board.name)}</span></button>`;
    }).join('')}<button class="hw-btn asset-board-add" type="button" data-board-create aria-label="+ 添加资源文件夹"><i data-lucide="folder-plus"></i><span>+ 添加资源文件夹</span></button></div>
    <div class="asset-board-menu-actions">
        ${embeddedVault ? '' : `<div id="assetStatus" class="asset-status" role="status" aria-live="polite"${currentIndexState ? ` data-gw-index-state="${escapeAttr(currentIndexState)}"` : ''}>${escapeHtml(currentStatusText)}</div>`}
        ${embeddedVault ? '' : '<button class="hw-btn" type="button" data-refresh-assets><i data-lucide="refresh-cw"></i><span>刷新</span></button>'}
        <button class="hw-btn" type="button" data-board-settings-open ${embeddedVault ? 'hidden aria-hidden="true" tabindex="-1"' : ''}><i data-lucide="panel-top"></i><span>资产设置</span></button>
    </div>`;
    refreshIcons();
}
function requireExpectedVersion(value, label){
    const version = Number(value);
    if(!Number.isSafeInteger(version) || version < 1) throw new Error(`${label}版本缺失，请刷新`);
    return version;
}
function openRegistryVersionStructureRemoveDialog(structureId, trigger=null){
    const structure = registryAssetStructures.get(String(structureId || ''));
    if(!structure || !['version','group'].includes(structure.structure_type)) return;
    setRegistryStructureRemoveState({open:true, structureId:structure.id, busy:false, error:'', trigger});
    renderRegistryVersionStructureRemoveDialog();
}
function lutCustomPreviewUrl(item={}){
    return String(item.metadata?.lut?.preview_url || item.metadata?.preview_url || item.preview_url || '').trim();
}
function contextSentinelBusy(scrollRoot, busy){
    // 【修复浏览刷新】哨兵忙态原地同步：不整树 render() 也同步 aria-busy 与加载文案，
    // 供网格快路径与分组/列表回退路径共用，消除加载前的整树重建。
    const sentinel = scrollRoot?.querySelector?.('.registry-infinite-sentinel');
    if(!sentinel) return;
    sentinel.setAttribute('aria-busy', String(Boolean(busy)));
    sentinel.innerHTML = busy
        ? '<i data-lucide="loader-2"></i><span>正在加载更多素材…</span>'
        : '<span>继续下滑自动加载</span>';
    refreshIcons();
}
function syncRegistryInterruptedBanner(){
    if(typeof document === 'undefined') return;
    const host = document.querySelector('[data-registry-index-interrupted-host]');
    if(!host) return;
    host.innerHTML = renderRegistryIndexInterruptedBanner();
    refreshIcons();
}
function replaceImageWithPreviewUnavailable(image){
    if(!image?.isConnected) return;
    clearRegistryPreviewWatchdog(image);
    const fallback = document.createElement('div');
    fallback.className = 'asset-file-icon preview-unavailable';
    fallback.innerHTML = `<i data-lucide="file-image"></i><span>${escapeHtml(image.dataset.previewFallback || '文件')}</span><small>暂无预览</small>`;
    image.replaceWith(fallback);
    // 看门狗替换不会触发 load/error，必须主动释放它占用的槽位。
    const entry = typeof registryPreviewInFlight !== 'undefined' && [...registryPreviewInFlight].find(candidate => candidate.image === image);
    if(entry){ image.removeAttribute('src'); entry.finish(false); }
    if(typeof requestAnimationFrame !== 'function') refreshIcons();
    else if(!registryPreviewUnavailableIconsFrame){
        setRegistryPreviewUnavailableIconsFrame(requestAnimationFrame(() => {
            setRegistryPreviewUnavailableIconsFrame(0);
            refreshIcons();
        }));
    }
}
function setWorkspaceContext(snapshot){
    setWorkspaceContextValue(snapshot || null);
    if(workspaceTaskContext && workspaceContext && workspaceTaskContext.workspace_id !== workspaceContext.active_workspace_id){
        setWorkspaceTaskContextValue(null);
    }
    renderWorkspaceIndicator(); document.querySelectorAll('[data-transfer-open]').forEach(button => { button.hidden = workspaceContext?.active_workspace_id !== 'ws_nas_01'; });
}
function setWorkspaceTaskContext(job){
    if(!job || !job.workspace_id) return;
    setWorkspaceTaskContextValue({
        workspace_id:String(job.workspace_id || ''),
        job_id:String(job.job_id || ''),
        execution_machine_id:String(job.execution_machine_id || ''),
        result_root_label:String(job.result_root_label || ''),
    });
    renderWorkspaceIndicator();
}
function assetLibraryVersionForItem(assetId){
    const library = assetLibraryForItemId(assetId);
    return requireExpectedVersion(library?.version, '素材库');
}
function promptCategoryVersion(categoryId){
    for(const lib of promptLibraries()) for(const category of lib.categories || []){
        if(String(category.id || category.category_id || '') === String(categoryId || '')){
            return requireExpectedVersion(category.version, '提示词分类');
        }
    }
    throw new Error('提示词分类已变化，请刷新');
}
function openRegistryStructureRemoveDialog(structureId, trigger=null){
    openRegistryVersionStructureRemoveDialog(structureId, trigger);
}
function renderRegistryLutThumb(item={}){
    const url = lutPreviewSourceUrl(item, 'registry');
    return `<span class="registry-lut-thumb" data-lut-thumb><canvas class="registry-lut-thumb-canvas" data-lut-thumb-url="${escapeAttr(url)}" data-lut-custom-preview-url="${escapeAttr(lutCustomPreviewUrl(item))}" width="${LUT_THUMB_SAMPLE_WIDTH}" height="${LUT_THUMB_SAMPLE_HEIGHT}" role="img" aria-label="${escapeAttr(item.name || 'LUT')} 样片预览"></canvas><span class="registry-lut-thumb-badge"><i data-lucide="palette"></i>LUT</span></span>`;
}
function handleInterruptedIndexJob(job, fallbackSourceName='素材库'){
    const normalized = normalizeIndexJobRecord(job);
    const jobId = normalized?.id || '';
    if(jobId && dismissedInterruptedJobIds.has(jobId)) return;
    setInterruptedIndexJobState({
        jobId,
        version: Number(normalized?.version || 0),
        roots: normalized?.roots || [],
        sourceName: normalized?.sourceName || fallbackSourceName || '素材库',
        errorCode: normalized?.error_code || '',
    });
    syncRegistryInterruptedBanner();
}
function clearInterruptedIndexJobState(jobId=''){
    if(!interruptedIndexJobState) return;
    if(jobId && interruptedIndexJobState.jobId && interruptedIndexJobState.jobId !== jobId) return;
    setInterruptedIndexJobState(null);
    syncRegistryInterruptedBanner();
}
function attachRegistryPreviewWatchdog(image, revision=registryPreviewScheduleRevision){
    if(!image || !image.isConnected) return;
    const src = image.getAttribute('src') || '';
    if(!src || src === REGISTRY_PREVIEW_PLACEHOLDER) return;
    if(image.complete && image.naturalWidth > 0){
        clearRegistryPreviewWatchdog(image);
        image.dataset.previewReady = 'true';
        image.removeAttribute('aria-busy');
        return;
    }
    clearRegistryPreviewWatchdog(image);
    image.setAttribute('aria-busy', 'true');
    if(image.dataset.previewWatchdogBound !== '1'){
        image.dataset.previewWatchdogBound = '1';
        image.addEventListener('load', () => {
            // 透明占位 SVG 触发的 load 不是真实缩略图就绪，不得提前清掉看门狗与忙态。
            if((image.getAttribute('src') || '') === REGISTRY_PREVIEW_PLACEHOLDER) return;
            clearRegistryPreviewWatchdog(image);
            if(!image.isConnected) return;
            image.dataset.previewReady = 'true';
            image.removeAttribute('aria-busy');
        });
    }
    const timer = setTimeout(() => {
        registryPreviewWatchdogs.delete(image);
        if(revision !== registryPreviewScheduleRevision || !image.isConnected) return;
        if(typeof queueRegistryPreviewCold === 'function' && queueRegistryPreviewCold(image)) return;
        const currentSrc = image.getAttribute('src') || image.src || '';
        const fallbackUrl = image.dataset.jxlFallbackAttempted !== '1' ? withPreviewFallbackUrl(currentSrc, image) : '';
        if(fallbackUrl){
            image.dataset.jxlFallbackAttempted = '1';
            attachRegistryPreviewWatchdog(image, revision);
            image.src = fallbackUrl;
            return;
        }
        image.dataset.registryPreviewFailed = 'true';
        image.removeAttribute('aria-busy');
        replaceImageWithPreviewUnavailable(image);
    }, REGISTRY_PREVIEW_TIMEOUT_MS);
    registryPreviewWatchdogs.set(image, timer);
}
function assetThumb(item){
    if(workflowSourceId(item)) return workflowThumb(item);

    if(lutPreviewIsAsset(item)) return renderRegistryLutThumb(item);
    const kind = assetKind(item), previewPolicy = item.root_availability === 'offline' ? ' data-registry-cache-only' : registryAssetPreviewPolicyAttr(item, kind), mediaUrl = String(item?.url || '').trim();
    // 首帧与视频分层显示，避免浏览器把 video poster 按元素尺寸拉伸。
    if(kind === 'video'){
        const poster = assetPreviewUrl(item.url, 256, item); if(!mediaUrl || !poster) return `<div class="asset-file-icon preview-unavailable"><i data-lucide="film"></i><span>${escapeHtml(assetFileExtension(item).toUpperCase() || 'VIDEO')}</span><small>暂无预览</small></div>`;
        return `<img class="asset-video-poster" src="${escapeAttr(poster)}" alt="${escapeAttr(item.name || '视频')}" ${previewPolicy} data-preview-fallback="${escapeAttr(assetFileExtension(item).toUpperCase() || 'VIDEO')}" loading="lazy" decoding="async"><video class="asset-video-hover" src="${escapeAttr(assetVideoUrl(item.url, item))}" muted preload="none" playsinline data-asset-hover-preview="video"></video>`;
    }
    if(kind === 'audio'){
        const cover = mediaUrl && assetSupportsImagePreview(item)
            ? `<img src="${escapeAttr(assetPreviewUrl(item.url, 384, item))}" alt="${escapeAttr(item.name || '音频')}" ${previewPolicy} data-preview-fallback="AUDIO" loading="lazy" decoding="async">`
            : '<div class="asset-file-icon"><i data-lucide="file-audio"></i><span>音频</span></div>';
        return `${cover}<audio src="${escapeAttr(item.url || item.public_url || '')}" preload="none" data-asset-hover-preview="audio"></audio>`;
    }
    if(assetSupportsImagePreview(item)){
        const format = assetFileExtension(item).toUpperCase() || 'IMAGE';
        const width = kind === 'text' ? 384 : 256;
        const previewSrc = assetPreviewUrl(item.url, width, item); return (!mediaUrl || !previewSrc) ? `<div class="asset-file-icon preview-unavailable"><i data-lucide="file-image"></i><span>${escapeHtml(format)}</span><small>暂无预览</small></div>` : `<img src="${escapeAttr(previewSrc)}" alt="${escapeAttr(item.name || 'asset')}" ${previewPolicy} data-preview-fallback="${escapeAttr(format)}" loading="lazy" decoding="async">`;
    }
    if(kind === 'text') return `<div class="asset-file-icon"><i data-lucide="file-text"></i><span>文本</span></div>`;
    return `<div class="asset-file-icon"><i data-lucide="file"></i><span>${escapeHtml(assetFileExtension(item).toUpperCase() || '文件')}</span></div>`;
}
function observeRegistryPreviewWatchdogs(scrollRoot, revision){
    if(typeof MutationObserver !== 'function' || !scrollRoot) return;
    const srcObserver = new MutationObserver(mutations => {
        if(revision !== registryPreviewScheduleRevision) return;
        mutations.forEach(mutation => {
            if(mutation.type === 'attributes' && mutation.target?.tagName === 'IMG'){
                attachRegistryPreviewWatchdog(mutation.target, revision);
            }
        });
    });
    srcObserver.observe(scrollRoot, {subtree:true, attributes:true, attributeFilter:['src']});
    setRegistryPreviewSrcObserver(srcObserver);
}
function registryVersionStructureMemberControl(structure, member){
    const asset = registryStructureMemberAsset(structure, member.asset_id);
    if(!asset) return '';
    const current = member.asset_id === structure.current_asset_id;
    const busy = registryStructureMutationId === structure.id;
    return `<button type="button" class="registry-structure-member-control ${current ? 'is-current' : ''}" data-registry-structure-current="${escapeAttr(member.asset_id)}" data-registry-structure-id="${escapeAttr(structure.id)}" title="${current ? '当前最终版本' : `设为最终版本：${escapeAttr(asset.name || '素材')}`}" aria-label="${current ? `当前最终版本：${escapeAttr(asset.name || '素材')}` : `设为最终版本：${escapeAttr(asset.name || '素材')}`}" aria-pressed="${current}" ${current || busy ? 'disabled' : ''}>${deferRegistryPreviewThumb(assetThumb(asset))}<span>${escapeHtml(current ? '当前' : `V${Math.max(1, member.sort_order + 1)}`)}</span></button>`;
}
function renderRegistryGroupStructureStack(structure){
    const members = registryGroupStructureMembers(structure);
    const layers = members.slice(0, 5).map(({asset}, index) => {
        const offset = index * 7;
        const rotation = (index - Math.min(2, members.length - 1) / 2) * 3;
        return `<span class="registry-structure-group-layer" style="--group-layer-index:${index};--group-layer-offset:${offset}px;--group-layer-rotation:${rotation.toFixed(2)}deg">${deferRegistryPreviewThumb(assetThumb(asset))}</span>`;
    }).join('');
    return `<button type="button" class="registry-structure-group-main" data-registry-structure-group-select="${escapeAttr(structure.id)}" aria-label="选择${escapeAttr(members[0]?.asset ? registryStructureTypeDisplayName(members[0].asset) : '素材')}组，共 ${members.length} 项素材"><span class="registry-structure-group-stack" aria-hidden="true">${layers}</span></button>`;
}
function renderRegistryGroupStructureListRow(item){
    const structure = item.__registry_asset_structure;
    const members = registryGroupStructureMembers(structure);
    const cover = registryStructureMemberAsset(structure, structure.current_asset_id) || members[0]?.asset;
    if(!cover || members.length < 2) return '';
    const visualType = registryVisualType(cover), groupTitle = `${registryStructureTypeDisplayName(cover)}组`, name = cover.name || groupTitle;
    return `<article class="registry-list-row registry-structure-list-row registry-structure-group-list-row asset-type-${escapeAttr(visualType)}" data-registry-structure-card="${escapeAttr(structure.id)}" data-registry-structure-type="group" data-registry-card="structure:${escapeAttr(structure.id)}" data-registry-preview-version="${typeof registryStructurePreviewVersion === 'function' ? escapeAttr(registryStructurePreviewVersion(structure)) : ''}" tabindex="0" role="row" aria-label="组结构：${escapeAttr(name)}，共 ${members.length} 项素材">
        <span role="cell"><i data-lucide="layers-2"></i></span>
        <span class="registry-list-name" role="cell"><button type="button" class="registry-structure-list-open registry-structure-group-list-toggle" data-registry-structure-group-select="${escapeAttr(structure.id)}"><span class="registry-list-thumb registry-structure-group-list-thumb">${deferRegistryPreviewThumb(assetThumb(cover))}</span><strong title="${escapeAttr(name)}">${escapeHtml(name)}</strong></button></span>
        <span class="registry-list-type" role="cell"><i data-lucide="layers-2"></i>组结构</span>
        <span role="cell">${members.length} 项</span>
        <span role="cell">${escapeHtml(formatDate(structure.updated_at || cover.updated_at || cover.created_at))}</span>
        <span class="registry-structure-list-members registry-structure-group-list-members" role="cell"><small>双击打开 Coverflow</small></span>
        <span class="registry-list-path registry-structure-list-path" role="cell"><span>${escapeHtml(registrySourceNames(cover).join(' · '))}</span>${renderRegistryStructureCoverflowButton(structure, 'registry-structure-list-coverflow')}${renderRegistryGroupStructureRemoveButton(structure, cover, 'registry-structure-list-remove')}</span>
    </article>`;
}
function renderRegistryRelations(item={}){
    const related = Array.isArray(item.related_assets) ? item.related_assets : [];
    return `<div class="registry-detail-block registry-related-block"><div class="registry-detail-heading"><strong>关联素材</strong><span>${related.length}</span></div>
        <div class="registry-related-list">${related.map(asset => `<article><button class="registry-related-main" type="button" data-registry-related-open="${escapeAttr(asset.id || '')}"><span class="registry-related-thumb">${assetThumb({...asset,url:asset.url || asset.public_url || ''})}</span><span><strong>${escapeHtml(asset.name || '未命名素材')}</strong><small>${escapeHtml(registryAssetTypeLabel(asset))}</small></span></button><button class="registry-related-remove" type="button" data-registry-relation-delete="${escapeAttr(asset.id || '')}" data-asset-id="${escapeAttr(item.id || '')}" title="解除关联"><i data-lucide="unlink"></i></button></article>`).join('') || '<div class="registry-related-empty">尚未建立关联</div>'}</div>
    </div>`;
}
function renderRegistryVersionStructureListRow(item){
    const structure = item.__registry_asset_structure;
    const current = registryStructureMemberAsset(structure, structure.current_asset_id);
    if(!current) return '';
    return `<article class="registry-list-row registry-structure-list-row asset-type-${escapeAttr(registryVisualType(current))}" data-registry-structure-card="${escapeAttr(structure.id)}" data-registry-structure-type="version" tabindex="0" role="row" aria-label="版本结构：${escapeAttr(current.name || '未命名素材')}">
        <span role="cell"><i data-lucide="git-branch"></i></span>
        <span class="registry-list-name" role="cell"><button type="button" class="registry-structure-list-open" data-registry-structure-open="${escapeAttr(structure.id)}"><span class="registry-list-thumb">${deferRegistryPreviewThumb(assetThumb(current))}</span><strong title="${escapeAttr(current.name || '')}">${escapeHtml(current.name || '未命名素材')}</strong></button></span>
        <span class="registry-list-type" role="cell"><i data-lucide="git-branch"></i>版本结构</span>
        <span role="cell">${structure.members.length} 个版本</span>
        <span role="cell">${escapeHtml(formatDate(structure.updated_at || current.updated_at || current.created_at))}</span>
        <span class="registry-structure-list-members" role="cell">${structure.members.map(member => registryVersionStructureMemberControl(structure, member)).join('')}</span>
        <span class="registry-list-path registry-structure-list-path" role="cell"><span>${escapeHtml(registrySourceNames(current).join(' · '))}</span>${renderRegistryStructureCoverflowButton(structure, 'registry-structure-list-coverflow')}${renderRegistryVersionStructureRemoveButton(structure, current, 'registry-structure-list-remove')}</span>
    </article>`;
}

export { assetLibraryVersionForItem, assetThumb, attachRegistryPreviewWatchdog, clearInterruptedIndexJobState };
export { contextSentinelBusy, handleInterruptedIndexJob, lutCustomPreviewUrl, observeRegistryPreviewWatchdogs };
export { openRegistryStructureRemoveDialog, promptCategoryVersion, registryVersionStructureMemberControl };
export { renderBoardNavigation, renderRegistryGroupStructureListRow, renderRegistryGroupStructureStack };
export { renderRegistryRelations, renderRegistryVersionStructureListRow, replaceImageWithPreviewUnavailable };
export { requireExpectedVersion, setWorkspaceContext, setWorkspaceTaskContext, showAssetNotice };
export { syncRegistryInterruptedBanner };
