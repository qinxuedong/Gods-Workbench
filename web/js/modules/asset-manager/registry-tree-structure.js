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

import {formatDate, formatFileSize} from './formatters.js';
import {renderProvenanceChain} from './provenance.js';
import {registryDetailPanelToggleButton, renderDetailVideoSegments, renderDetailVideoStoryboardPanel, renderDetailVideoSummary, renderRegistryEditableTags, renderRegistryImageVersionHistory, resolveDetailMetaMetrics} from './detail-drawer.js';
import {gwCall} from './domain-gate.js';
import {REGISTRY_CARD_SIZE, sourceTagMeta} from './registry-constants.js';
import {formatStableAssetIdDisplay, registryAssetLinkedBoards} from './registry-filters-board.js';
import {cloneRegistryTransitionValue, registryModifiedLabel, registrySourceNames} from './registry-filters-folder.js';
import {isRegistryAssetDeleting, marqueeTargetSelector, renderDetailCopyButton, renderRegistryGroupStructureRemoveButton, renderRegistryStructureCoverflowButton, renderRegistryVersionStructureRemoveButton, workflowProvenanceLinks} from './registry-filters-group.js';
import {registryVisualType, renderDetailProvenanceOrOriginal} from './registry-filters-query.js';
import {refreshIcons} from './registry-filters-rack.js';
import {assetThumb, registryVersionStructureMemberControl, renderRegistryGroupStructureListRow, renderRegistryGroupStructureStack, renderRegistryRelations, renderRegistryVersionStructureListRow} from './registry-filters-source.js';
import {registryStructureMemberAsset} from './registry-filters-structure.js';
import {prepareRegistryWarmCache, registryAssetTypeLabel, registryCacheRevision, registryFilterDefinition, registryLinkedBoardLabel, renderRegistryRecycleButton} from './registry-filters.js';
import {detailViewerType, formatAssetVersionLabel, rectsIntersect, registryAssetTypeIcon, registryGroupStructureMembers, registryMediaAspectStyle, registryStructureTypeDisplayName} from './registry-grid-folder.js';
import {registryMasonryThemeKey} from './registry-grid-group.js';
import {deferRegistryPreviewThumb, registryPreviewRecordVersion, registryStructurePreviewVersion} from './registry-grid.js';
import {assetFileExtension, escapeAttr, escapeHtml, formatAudioBitrate, formatMediaDuration} from './registry-helpers.js';
import {registryQueryString, selectedRegistryAsset} from './registry-selection.js';
import {assetBoardById, registryRenderedFolderDomCache, root} from './registry-session.js';
import {assetTreeSelectedKey, registryAssets, registryDetail, registryKind, registryNavFolder, registryPageLoading, registryProjectEntityFilter, registryProjectFilterId, registryRackSnapshot, registryRootId, registrySelectionAnchorId, registryStatCategory, selectedAssetIds, selectedCanvasAssetIds, selectedPromptIds, selectedRegistryAssetId, setRegistryDetail, setRegistryManageMode, setRegistrySelectionAnchorId, setSelectedAssetIds, setSelectedCanvasAssetIds, setSelectedPromptIds, setSelectedRegistryAssetId} from './registry-state-group.js';
import {activeProjectId, activeTab, boardFolderSelection, boardSourceSelection, marqueeState, registryAspect, registryCollectionId, registryFacets, registryPageHasMore, registrySelectedIds, registrySimple, savedScrollPositions, selectedLocalUploadIds, setMarqueeState, setRegistrySelectedIds, setSelectedLocalUploadIds} from './registry-state-structure.js';
import {assetTreeTab, registryCardSize, registryFolderTransitionHandoff, registryGroupMode, registryLayout, registryLoading, registryLoadingScopeKey, registryPendingFolderTransition, registryRenderedFolderDomCurrentKey, setRegistryFolderTransitionHandoff} from './registry-state.js';
import {registryAssetPrimaryPath} from './registry-tree.js';

function registryRootIsOffline(item={}){
    if(String(item.root_availability || '') === 'offline') return true;
    const sourceId = String(item.storage_root_id || item.root_id || '');
    return (registryFacets.roots || []).some(source =>
        String(source.id || '') === sourceId && String(source.availability || '') === 'offline'
    );
}
function registrySourcePath(item={}){
    const rootName = String(item.storage_root_name || '统一资产').trim();
    const relativePath = String(item.relative_path || '').replace(/\\/g, '/').replace(/^\/+/, '');
    return relativePath ? `${rootName}/${relativePath}` : rootName;
}
function renderRegistryDetail(){
    const item = registryDetail?.id === selectedRegistryAssetId ? registryDetail : selectedRegistryAsset();
    if(!item) return `<div class="panel-head"><div class="panel-title"><strong>资产详情</strong><span>选择素材查看</span></div><div class="panel-actions">${registryDetailPanelToggleButton()}</div></div><div class="detail-empty"><i data-lucide="library-big"></i><span>暂无资产</span></div>`;
    const tags = Array.isArray(item.tags) ? item.tags : [];
    const versions = Array.isArray(item.versions) ? item.versions : [];
    const storagePath = registryAssetPrimaryPath(item);
    const linkedBoards = registryAssetLinkedBoards(item);
    const classification = item.metadata?.classification || item.classification || {};
    const {width, height, frameRate, duration, settled} = resolveDetailMetaMetrics(item);
    const mediaType = detailViewerType('registry', item);
    const originalMediaUrl = mediaType === 'image' && item.id ? `/api/asset-registry/assets/${encodeURIComponent(item.id)}/media` : (item.url || '');
    const detailPreviewItem = mediaType === 'image' ? {...item,url:originalMediaUrl} : item;
    let comfyActions = '';
    const comfyMarker = item.metadata?.generation?.[sourceTagMeta.tagId];
    const assetId = String(item.id || item.asset_id || '').trim();
    const displayId = formatStableAssetIdDisplay(assetId);
    const versionLabel = formatAssetVersionLabel(item, mediaType);
    const formatLabel = assetFileExtension(item).toUpperCase() || registryAssetTypeLabel(item);
    const sourceRootLabel = item.storage_root_name || '统一资产';
    const resolutionText = width && height ? `${width} × ${height}` : (settled ? '—' : '读取中');
    const durationText = Number.isFinite(duration) && duration > 0 ? formatMediaDuration(duration) : (settled ? '—' : '读取中');
    if(mediaType === 'image' && assetId && comfyMarker && typeof comfyMarker === 'object'
        && (comfyMarker.source || comfyMarker.has_workflow || comfyMarker.has_prompt_graph)){
        comfyActions = `<div class="asset-detail-comfy-actions-slot" data-registry-comfy-actions="${escapeAttr(assetId)}"></div>`;
        Promise.resolve().then(() => gwCall('preview', 'renderComfyAssetActions', item, mediaType)).then(html => {
            const host = [...(root?.querySelectorAll?.('[data-registry-comfy-actions]') || [])]
                .find(node => node.dataset.registryComfyActions === assetId);
            if(!host || String(selectedRegistryAssetId) !== assetId) return;
            host.innerHTML = String(html || '');
            refreshIcons();
        }).catch(error => console.warn('[AssetManager] ' + sourceTagMeta.tagLabel + ' 详情入口加载失败:', error));
    }
    return `<div class="panel-head"><div class="panel-title"><strong>资产详情</strong><span>${escapeHtml(registryAssetTypeLabel(item))} · ${escapeHtml(sourceRootLabel)}</span></div>
        <div class="panel-actions">${item.is_remote ? `<button class="hw-btn hw-btn-icon" type="button" data-registry-delete-remote="${escapeAttr(item.id)}" title="删除 URL 资产"><i data-lucide="trash-2"></i></button>` : ''}${registryDetailPanelToggleButton()}</div></div>
        <div class="registry-review-entry"><button type="button" data-review-open><i data-lucide="messages-square"></i>审阅批注</button><button type="button" data-review-share-selected><i data-lucide="share-2"></i>创建分享</button></div>
        <div class="detail-scroll">
            <div class="detail-media"><button class="detail-media-frame detail-media-zoomable" type="button" aria-label="放大预览 ${escapeAttr(item.name || 'asset')}" data-registry-preview="${escapeAttr(item.id)}">${mediaType === 'video' ? `<span class="asset-thumb detail-media-video-thumb">${assetThumb(detailPreviewItem)}</span>` : assetThumb(detailPreviewItem)}</button></div>
            <div class="detail-body">
                <div class="detail-name">${escapeHtml(item.name || 'asset')}</div>
                ${mediaType === 'video' ? `${renderDetailVideoStoryboardPanel(item,'registry')}<div class="asset-video-detail">${renderDetailVideoSegments(item,'registry')}${renderDetailVideoSummary(item,'registry')}</div>` : `<div class="detail-meta-grid" data-detail-unified-meta="1">
                    <div class="detail-meta" style="grid-column:1 / -1;"><span>稳定 ID</span><strong title="${escapeAttr(assetId)}" style="display:flex;align-items:center;justify-content:space-between;gap:6px;min-width:0;"><span data-detail-meta-field="asset_id" style="overflow:hidden;text-overflow:ellipsis;white-space:nowrap;">${escapeHtml(displayId)}</span>${renderDetailCopyButton('id', assetId)}</strong></div>
                    ${mediaType === 'image' ? `<div class="detail-meta"><span>分辨率</span><strong data-detail-meta-field="resolution" data-detail-meta-asset-id="${escapeAttr(assetId)}" title="${escapeAttr(resolutionText)}">${escapeHtml(resolutionText)}</strong></div>` : ''}
                    ${mediaType === 'audio' ? `<div class="detail-meta"><span>时长</span><strong data-detail-meta-field="duration" data-detail-meta-asset-id="${escapeAttr(assetId)}" title="${escapeAttr(durationText)}">${escapeHtml(durationText)}</strong></div><div class="detail-meta"><span>码率</span><strong data-detail-meta-field="bitrate">${escapeHtml(formatAudioBitrate(item))}</strong></div>` : ''}
                    <div class="detail-meta"><span>格式</span><strong>${escapeHtml(formatLabel)}</strong></div>
                    <div class="detail-meta"><span>大小</span><strong>${escapeHtml(formatFileSize(item.size ?? item.size_bytes ?? 0))}</strong></div>
                    <div class="detail-meta"><span>来源根</span><strong title="${escapeAttr(sourceRootLabel)}">${escapeHtml(sourceRootLabel)}</strong></div>
                    <div class="detail-meta"><span>当前版本</span><strong>${escapeHtml(versionLabel)}</strong></div>
                    <div class="detail-meta"><span>关联库</span><strong>${linkedBoards.length}</strong></div>
                    ${mediaType === 'video' && frameRate ? `<div class="detail-meta"><span>帧率</span><strong>${Number.isInteger(frameRate) ? frameRate : frameRate.toFixed(2)} fps</strong></div>` : ''}
                </div>`}
                ${classification.summary ? `<div class="detail-caption"><strong>智能描述</strong><p>${escapeHtml(classification.summary)}</p></div>` : ''}
                ${workflowProvenanceLinks(item)}${renderProvenanceChain(item)}${(!workflowProvenanceLinks(item) && !renderProvenanceChain(item)) ? renderDetailProvenanceOrOriginal(item) : ''}
                ${comfyActions}
                ${renderRegistryEditableTags(item, 'side')}
                ${renderRegistryRelations(item)}
                <div class="registry-detail-block"><div style="display:flex;align-items:center;justify-content:space-between;gap:6px;"><strong>存储位置</strong>${renderDetailCopyButton('path', storagePath)}</div><button class="registry-storage-location" type="button" data-registry-file-reveal="${escapeAttr(item.id)}" ${storagePath && !item.is_remote ? '' : 'disabled'} title="${storagePath && !item.is_remote ? '在文件夹中显示此文件' : '位置不可用'}"><code style="overflow-wrap:anywhere;word-break:break-word;white-space:normal;text-align:left;">${escapeHtml(storagePath || '位置不可用')}</code><i data-lucide="folder-search"></i></button></div>
                <div class="registry-detail-block"><strong>关联素材库</strong><div class="registry-linked-board-list">${linkedBoards.map(board => `<button class="registry-linked-board-button" type="button" data-registry-linked-board="${escapeAttr(board.id)}" data-asset-id="${escapeAttr(item.id)}"><i data-lucide="library"></i><span>${escapeHtml(registryLinkedBoardLabel(board))}</span><i data-lucide="arrow-up-right"></i></button>`).join('') || '<span class="registry-linked-board-empty">暂无关联素材库</span>'}</div></div>
                ${mediaType === 'image' ? renderRegistryImageVersionHistory(item) : (versions.length ? `<div class="registry-detail-block"><strong>版本历史</strong>${versions.slice(0,8).map(version => `<div class="registry-detail-row"><span>v${version.version_number}</span><small>${escapeHtml(version.created_at ? formatDate(version.created_at) : '—')}</small></div>`).join('')}</div>` : '')}
            </div>
        </div>`;
}
function registryRenderedFolderDomKey(content, scroll){
    if(!content || !scroll || typeof document.createDocumentFragment !== 'function' || typeof scroll.replaceChildren !== 'function') return '';
    const viewportWidth = typeof window === 'undefined' ? 0 : Number(window.innerWidth || 0);
    const contentWidth = Math.round(Number(content.clientWidth || 0));
    if(viewportWidth <= 0 || contentWidth <= 0) return '';
    return JSON.stringify([
        registryQueryString(),
        registryCacheRevision(),
        registryAssets.map(item => [item.id, item.updated_at || '', item.indexed_at || '']),
        registryPageHasMore,
        registryPageLoading,
        registryLayout,
        registryGroupMode,
        registryAspect,
        Boolean(registrySimple),
        Number(registryCardSize) || REGISTRY_CARD_SIZE.fallback,
        registryMasonryThemeKey(),
        viewportWidth,
        contentWidth,
    ]);
}
function cacheRegistryFolderDom(scroll, cacheKey){
    if(!cacheKey || !registryRenderedFolderDomCurrentKey || registryRenderedFolderDomCurrentKey === cacheKey || !scroll.firstChild) return;
    const fragment = document.createDocumentFragment();
    while(scroll.firstChild) fragment.appendChild(scroll.firstChild);
    registryRenderedFolderDomCache.delete(registryRenderedFolderDomCurrentKey);
    registryRenderedFolderDomCache.set(registryRenderedFolderDomCurrentKey, fragment);
    while(registryRenderedFolderDomCache.size > 2){
        const oldest = registryRenderedFolderDomCache.keys().next().value;
        if(oldest === undefined) break;
        registryRenderedFolderDomCache.delete(oldest);
    }
}
function updateMarqueeSelection(event){
    if(!marqueeState) return;
    const distance = Math.hypot(event.clientX-marqueeState.startX, event.clientY-marqueeState.startY);
    if(!marqueeState.moved && distance < 4) return;
    marqueeState.moved = true;
    const left = Math.min(marqueeState.startX, event.clientX);
    const top = Math.min(marqueeState.startY, event.clientY);
    const right = Math.max(marqueeState.startX, event.clientX);
    const bottom = Math.max(marqueeState.startY, event.clientY);
    const areaRect = marqueeState.area.getBoundingClientRect();
    const boxLeft = left - areaRect.left + marqueeState.area.scrollLeft;
    const boxTop = top - areaRect.top + marqueeState.area.scrollTop;
    Object.assign(marqueeState.box.style, {
        left:`${boxLeft}px`,
        top:`${boxTop}px`,
        width:`${Math.max(1, right - left)}px`,
        height:`${Math.max(1, bottom - top)}px`
    });
    const rect = {left, top, right, bottom};
    if(marqueeState.mode === 'registry'){
        setRegistrySelectedIds(new Set(marqueeState.baseRegistry));
        let lastId = '';
        document.querySelectorAll(marqueeState.selector).forEach(el => {
            const id = el.dataset.registryCard || '';
            if(rectsIntersect(rect, el.getBoundingClientRect()) && id){ registrySelectedIds.add(id); lastId = id; }
            el.classList.toggle('selected', registrySelectedIds.has(id));
        });
        setSelectedRegistryAssetId('');
        setRegistryDetail(null);
        setRegistryManageMode(registrySelectedIds.size > 0);
        setRegistrySelectionAnchorId(lastId || registrySelectionAnchorId);
    } else if(activeTab === 'assets'){
        setSelectedAssetIds(new Set(marqueeState.baseAsset));
        document.querySelectorAll(marqueeState.selector).forEach(el => {
            if(rectsIntersect(rect, el.getBoundingClientRect())) selectedAssetIds.add(el.dataset.assetCard);
        });
    } else if(activeTab === 'prompts') {
        setSelectedPromptIds(new Set(marqueeState.basePrompt));
        document.querySelectorAll(marqueeState.selector).forEach(el => {
            if(rectsIntersect(rect, el.getBoundingClientRect())) selectedPromptIds.add(el.dataset.promptRow);
        });
    } else if(activeTab === 'local') {
        setSelectedLocalUploadIds(new Set(marqueeState.baseLocal));
        document.querySelectorAll(marqueeState.selector).forEach(el => {
            if(rectsIntersect(rect, el.getBoundingClientRect())) selectedLocalUploadIds.add(el.dataset.localupCard);
        });
    } else if(activeTab === 'canvas-assets') {
        setSelectedCanvasAssetIds(new Set(marqueeState.baseCanvasAsset));
        document.querySelectorAll(marqueeState.selector).forEach(el => {
            if(rectsIntersect(rect, el.getBoundingClientRect())) selectedCanvasAssetIds.add(el.dataset.canvasAssetCard);
        });
    }
    document.querySelectorAll('[data-asset-check]').forEach(input => { input.checked = selectedAssetIds.has(input.dataset.assetCheck); });
    document.querySelectorAll('[data-prompt-check]').forEach(input => { input.checked = selectedPromptIds.has(input.dataset.promptCheck); });
    document.querySelectorAll('[data-localup-check]').forEach(input => { input.checked = selectedLocalUploadIds.has(input.dataset.localupCheck); });
    document.querySelectorAll('[data-canvas-asset-check]').forEach(input => { input.checked = selectedCanvasAssetIds.has(input.dataset.canvasAssetCheck); });
    document.querySelectorAll('[data-registry-check]').forEach(input => { input.checked = registrySelectedIds.has(input.dataset.registryCheck); });
}
function captureRegistryFolderViewState(){
    return {
        activeTab,
        assetTreeTab,
        assetTreeSelectedKey,
        registryNavFolder:cloneRegistryTransitionValue(registryNavFolder),
        boardSourceSelection:cloneRegistryTransitionValue(boardSourceSelection),
        boardFolderSelection:cloneRegistryTransitionValue(boardFolderSelection),
        registryRootId,
        registryKind,
        registryStatCategory,
        registryCollectionId,
        registryProjectFilterId,
        registryProjectEntityFilter:cloneRegistryTransitionValue(registryProjectEntityFilter),
        activeProjectId,
        registryFilterDefinition:cloneRegistryTransitionValue(registryFilterDefinition()),
        registryRackSnapshot:cloneRegistryTransitionValue(registryRackSnapshot),
        registrySelectedIds:new Set(registrySelectedIds),
        selectedRegistryAssetId,
        registryDetail:cloneRegistryTransitionValue(registryDetail),
        scrollTop:Number(savedScrollPositions.registry || 0),
    };
}
function stageRegistryFolderTransition(previousView, onCommit=null){
    setRegistryFolderTransitionHandoff({
        previousView:registryFolderTransitionHandoff?.previousView || previousView || null,
        onCommit:onCommit || registryFolderTransitionHandoff?.onCommit || null,
    });
}
function takeRegistryFolderTransition(){
    const transition = registryFolderTransitionHandoff;
    setRegistryFolderTransitionHandoff(null);
    return transition;
}
function renderRegistryListRow(item, index=0){
    if(item?.__registry_asset_structure){
        return item.__registry_asset_structure.structure_type === 'group'
            ? renderRegistryGroupStructureListRow(item)
            : renderRegistryVersionStructureListRow(item);
    }
    const selected = registrySelectedIds.has(item.id);
    const name = item.name || 'asset';
    const tags = Array.isArray(item.tags) ? item.tags.slice(0, 4) : [];
    return `<article class="registry-list-row asset-type-${registryVisualType(item)} ${item.id === selectedRegistryAssetId ? 'active' : ''} ${selected ? 'selected' : ''}${typeof isRegistryAssetDeleting === 'function' && isRegistryAssetDeleting(item.id) ? ' is-deleting' : ''}" data-registry-card="${escapeAttr(item.id)}" draggable="true" data-registry-drag="${escapeAttr(item.id)}" data-registry-preview-version="${typeof registryPreviewRecordVersion === 'function' ? escapeAttr(registryPreviewRecordVersion(item)) : ''}" tabindex="0" role="row" aria-label="查看资产 ${escapeAttr(name)}">
        <span class="registry-list-check" role="cell"><input type="checkbox" aria-label="选择 ${escapeAttr(name)}" data-registry-check="${escapeAttr(item.id)}" ${selected ? 'checked' : ''}></span>
        <span class="registry-list-name" role="cell"><span class="registry-list-thumb">${deferRegistryPreviewThumb(assetThumb(item))}</span><strong data-registry-card-name title="${escapeAttr(name)}">${escapeHtml(name)}</strong></span>
        <span class="registry-list-type" role="cell"><i data-lucide="${escapeAttr(registryAssetTypeIcon(item))}"></i>${escapeHtml(registryAssetTypeLabel(item))}</span>
        <span role="cell">${escapeHtml(formatFileSize(item.size || 0))}</span>
        <span role="cell">${escapeHtml(registryModifiedLabel(item))}</span>
        <span class="registry-list-tags" role="cell">${tags.map(tag => `<em>${escapeHtml(tag.name || tag.tag || String(tag))}</em>`).join('') || '<small>—</small>'}${(item.tags || []).length > tags.length ? `<small>+${(item.tags || []).length - tags.length}</small>` : ''}</span>
        <span class="registry-list-path" role="cell" title="${escapeAttr(`${registrySourceNames(item).join(' · ')} / ${registrySourcePath(item)}`)}"><span>${escapeHtml(registrySourceNames(item).join(' · '))}</span>${renderRegistryRecycleButton(item, 'registry-list-recycle')}</span>
    </article>`;
}
function renderRegistryVersionStructureCard(item, index=0){
    const structure = item.__registry_asset_structure;
    const current = registryStructureMemberAsset(structure, structure.current_asset_id);
    if(!current) return '';
    const selected = current.id === selectedRegistryAssetId || structure.members.some(member => registrySelectedIds.has(member.asset_id));
    const mediaAspectStyle = registryMediaAspectStyle(current);
    const memberStrip = `<div class="registry-structure-member-strip" role="group" aria-label="切换版本">${structure.members.map(member => registryVersionStructureMemberControl(structure, member)).join('')}</div>`;
    return `<section class="asset-card registry-card registry-structure-card registry-structure-version asset-type-${escapeAttr(registryVisualType(current))} ${selected ? 'active' : ''}" data-registry-structure-card="${escapeAttr(structure.id)}" data-registry-structure-type="version" data-registry-card="structure:${escapeAttr(structure.id)}" data-registry-preview-version="${typeof registryStructurePreviewVersion === 'function' ? escapeAttr(registryStructurePreviewVersion(structure)) : ''}" tabindex="0" role="group" aria-label="版本结构：${escapeAttr(current.name || '未命名素材')}">
        <div class="registry-structure-main" data-registry-structure-open="${escapeAttr(structure.id)}" role="button" tabindex="0" aria-label="查看当前版本：${escapeAttr(current.name || '未命名素材')}">
            <div class="asset-thumb"${mediaAspectStyle ? ` style="${mediaAspectStyle}"` : ''}>
                ${deferRegistryPreviewThumb(assetThumb(current))}
                ${memberStrip}
            </div>
        </div>
        ${renderRegistryVersionStructureRemoveButton(structure, current)}
        ${renderRegistryStructureCoverflowButton(structure, 'registry-structure-version-coverflow')}
        <div class="asset-card-body">
            <div class="registry-card-caption">
                <div class="asset-card-name" data-registry-card-name title="${escapeAttr(current.name || '')}">${escapeHtml(current.name || '未命名素材')}</div>
                <span class="registry-card-measure">${escapeHtml(formatFileSize(Number(current.size_bytes ?? current.size ?? 0) || 0))}</span>
            </div>
            <div class="asset-card-meta"><span>${structure.members.length} 个版本</span><span>${escapeHtml(formatDate(current.created_at))}</span></div>
            <div class="registry-card-source" title="${escapeAttr(registrySourceNames(current).join(' · '))}"><i data-lucide="${registrySourceNames(current).length > 1 ? 'database-zap' : 'database'}"></i><span>${escapeHtml(registrySourceNames(current).join(' · '))}${registryRootIsOffline(current) ? ' · 离线' : ''}</span>${registrySourceNames(current).length > 1 ? `<em>${registrySourceNames(current).length} 库</em>` : ''}</div>
        </div>
    </section>`;
}
function renderRegistryGroupStructureCard(item, index=0){
    const structure = item.__registry_asset_structure;
    const members = registryGroupStructureMembers(structure);
    const cover = registryStructureMemberAsset(structure, structure.current_asset_id) || members[0]?.asset;
    if(!cover || members.length < 2) return '';
    const selected = members.some(value => registrySelectedIds.has(value.asset.id));
    const visualType = registryVisualType(cover), groupTitle = `${registryStructureTypeDisplayName(cover)}组`, name = cover.name || groupTitle;
    return `<section class="asset-card registry-card registry-structure-card registry-structure-group asset-type-${escapeAttr(visualType)} ${selected ? 'selected' : ''}" data-registry-structure-card="${escapeAttr(structure.id)}" data-registry-structure-type="group" data-registry-card="structure:${escapeAttr(structure.id)}" data-registry-preview-version="${typeof registryStructurePreviewVersion === 'function' ? escapeAttr(registryStructurePreviewVersion(structure)) : ''}" tabindex="0" role="group" aria-label="组结构：${escapeAttr(name)}，共 ${members.length} 项素材">
        ${renderRegistryGroupStructureStack(structure)}
        ${renderRegistryGroupStructureRemoveButton(structure, cover, 'registry-structure-group-remove-card')}
        ${renderRegistryStructureCoverflowButton(structure, 'registry-structure-group-coverflow')}
        <div class="asset-card-body">
            <div class="registry-card-caption">
                <div class="asset-card-name" data-registry-card-name title="${escapeAttr(name)}">${escapeHtml(name)}</div>
                <span class="registry-card-measure">${members.length} 项</span>
            </div>
            <div class="asset-card-meta"><span>${escapeHtml(groupTitle)}</span><span>${escapeHtml(formatDate(cover.created_at))}</span></div>
            <div class="registry-card-source" title="${escapeAttr(registrySourceNames(cover).join(' · '))}"><i data-lucide="${registrySourceNames(cover).length > 1 ? 'database-zap' : 'database'}"></i><span>${escapeHtml(registrySourceNames(cover).join(' · '))}${registryRootIsOffline(cover) ? ' · 离线' : ''}</span>${registrySourceNames(cover).length > 1 ? `<em>${registrySourceNames(cover).length} 库</em>` : ''}</div>
        </div>
    </section>`;
}
function beginMarqueeSelection(event){
    const selector = marqueeTargetSelector();
    if(!selector) return;
    if(event.button !== 0) return;
    if(event.target.closest?.('[data-registry-detail], .registry-detail-panel, .asset-detail-viewer, .asset-detail-stage, .asset-detail-stage-content, .asset-detail-player, .detail-media, [data-floating-content]')) return;
    if(event.target.closest?.('button,input,textarea,select,.side-upload-card,.upload-grid-card,.asset-search-wrap')) return;
    const area = event.target.closest?.('.content-scroll');
    if(!area) return;
    const registryMode = activeTab === 'registry' || assetBoardById(activeTab)?.system === false;
    if(registryMode && event.target.closest?.('[data-registry-card]')) return;
    event.preventDefault();
    const box = document.createElement('div');
    box.className = 'selection-marquee';
    area.appendChild(box);
    setMarqueeState({
        startX:event.clientX,
        startY:event.clientY,
        area,
        box,
        selector,
        mode:registryMode ? 'registry' : '',
        moved:false,
        baseRegistry:new Set(event.ctrlKey || event.metaKey || event.shiftKey ? registrySelectedIds : []),
        baseAsset:new Set(selectedAssetIds),
        basePrompt:new Set(selectedPromptIds),
        baseLocal:new Set(selectedLocalUploadIds),
        baseCanvasAsset:new Set(selectedCanvasAssetIds)
    });
    updateMarqueeSelection(event);
}
function withRegistryFolderTransition(options={}){
    const transition = takeRegistryFolderTransition();
    return transition && !options?.folderTransition ? {...options, folderTransition:transition} : options;
}
function renderRegistryList(items=[]){
    return `<div class="registry-list" role="table" aria-label="资产列表">
        <div class="registry-list-head" role="row"><span></span><span>缩略图 / 名称</span><span>类型</span><span>大小</span><span>修改时间</span><span>标签</span><span>来源路径</span></div>
        <div class="registry-list-body" role="rowgroup">${items.map(renderRegistryListRow).join('')}</div>
    </div>`;
}
function prepareRegistryAssetsRequestContext(options={}){
    const requestOptions = withRegistryFolderTransition(options);
    const reuseCache = Boolean(requestOptions?.reuseCache);
    const invalidateCache = requestOptions?.invalidateCache === undefined ? !reuseCache : Boolean(requestOptions.invalidateCache);
    const queryKey = registryQueryString();
    const warmCache = prepareRegistryWarmCache(queryKey, reuseCache && !invalidateCache);
    const inheritedTransition = registryPendingFolderTransition;
    const previousView = inheritedTransition?.previousView || requestOptions?.folderTransition?.previousView || null;
    const onCommit = requestOptions?.folderTransition?.onCommit || inheritedTransition?.onCommit || null;
    return {requestOptions, reuseCache, invalidateCache, queryKey, warmCache, previousView, onCommit,
        preserveCommittedView:Boolean(previousView), loadingSameScope:registryLoading && registryLoadingScopeKey === queryKey,
        resetScroll:Boolean(requestOptions?.resetScroll)};
}

export { beginMarqueeSelection, cacheRegistryFolderDom, captureRegistryFolderViewState };
export { prepareRegistryAssetsRequestContext, registryRenderedFolderDomKey, registryRootIsOffline };
export { registrySourcePath, renderRegistryDetail, renderRegistryGroupStructureCard, renderRegistryList };
export { renderRegistryListRow, renderRegistryVersionStructureCard, stageRegistryFolderTransition };
export { takeRegistryFolderTransition, updateMarqueeSelection };
