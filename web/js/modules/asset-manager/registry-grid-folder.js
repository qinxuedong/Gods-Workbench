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

import {formatFileSize} from './formatters.js';
import {workflowSourceId} from './workflow-assets.js';
import {gwCall} from './domain-gate.js';
import {ASSET_LUT_PREVIEW_EXTENSIONS, REGISTRY_VIRTUAL_OVERSCAN_ROWS, sourceTagMeta} from './registry-constants.js';
import {registryKindIcon} from './registry-filters-folder.js';
import {activeWorkflowCategory, findLocalUpload, findPromptItem, localObjectUrl, normalizedImageEditVersions, registryAssetCategory, registryVisualType} from './registry-filters-query.js';
import {activeWorkflowLibrary, findAssetItem, findWorkflowItem, registryStructureMemberAsset} from './registry-filters-structure.js';
import {activeAssetCategory, localItemKind, registryHasActiveNonCategoryFilters, registryHasExclusionFilters} from './registry-filters.js';
import {cancelRegistryPreviewWorkForScopeChange, getRegistryCardMetaTagIds} from './registry-grid.js';
import {ASSET_BINARY_NON_TEXT_EXTENSIONS, ASSET_OFFICE_PREVIEW_EXTENSIONS, ASSET_TEXT_PREVIEW_EXTENSIONS, activeAssetLibrary, activeLocalLibraryName, activePromptLibrary, assetFileExtension, assetKind, assetSupportsImagePreview, canvasAssetViewTitle, escapeAttr, escapeHtml, findCanvasAssetItem, findLocalItem, formatMediaDuration} from './registry-helpers.js';
import {registryQueryString} from './registry-selection.js';
import {assetBoardById} from './registry-session.js';
import {detailViewerState, registryAssets, registryDetail, registryStatCategory, selectedAssetId, selectedCanvasAssetId, selectedLocalId, selectedLocalUploadId, selectedPromptId, selectedRegistryAssetId, selectedWorkflowId, setRegistryDetail, setSelectedRegistryAssetId} from './registry-state-group.js';
import {ASSET_3D_PREVIEW_EXTENSIONS, ASSET_AUDIO_PREVIEW_EXTENSIONS, ASSET_FONT_PREVIEW_EXTENSIONS, ASSET_IMAGE_EXTENSIONS, ASSET_VIDEO_EXTENSIONS, activeTab, fullscreenEscapeKeyDown, registryAspect, registryAssetStructures, registryFocusRestoreId, registryLoadError, registrySimple, setNativeFullscreenExitAbsorbEscape} from './registry-state-structure.js';
import {activeSharedFolderName, registryLayout, registryPreviewScopeKey, setRegistryPreviewScopeKey} from './registry-state.js';
import {registryNavFolderActive, registryNavFolderLabel} from './registry-tree.js';

function registryStructureAssetType(item){
    if(!item || typeof item !== 'object' || item.__synthetic_placeholder || !(item.name || item.kind || item.type || item.visual_type || item.category || item.mime_type || item.mime || item.url || item.public_url || item.stored_name || item.storage_root_id || item.path || item.relative_path)) return '';
    return String(registryVisualType(item) || '').trim().toLowerCase();
}
function syncRegistryPreviewScope(queryKey=registryQueryString()){
    const nextScopeKey = [activeTab, registryLayout, queryKey].join('\u001f');
    if(registryPreviewScopeKey && registryPreviewScopeKey !== nextScopeKey){
        cancelRegistryPreviewWorkForScopeChange();
    }
    setRegistryPreviewScopeKey(nextScopeKey);
}
function registryVirtualCardHeight(item={}, cardWidth=176){
    const type = registryVisualType(item);
    const width = Number(item.width || item.metadata?.width || 0);
    const height = Number(item.height || item.metadata?.height || 0);
    const ratio = width > 0 && height > 0 ? width / height : type === 'video' ? 16 / 9 : 1;
    const innerWidth = Math.max(1, cardWidth - 2);
    const hasImagePreview = type === 'image' || type === 'video' || (type === 'audio' && assetSupportsImagePreview(item));
    const mediaHeight = hasImagePreview
        ? registryAspect === 'square'
            ? innerWidth
            : width > 0 && height > 0
                ? Math.max(96, Math.min(520, innerWidth / Math.max(.2, ratio)))
                : type === 'video'
                    ? innerWidth / (16 / 9)
                    : 96
        : 150;

      const bodyHeight = registrySimple ? 0 : registryAspect === 'square' ? 92 : 44;
    return Math.ceil(mediaHeight + bodyHeight + 14);
}
function registryGridColumnCount(template=''){
    const value = String(template || '').trim();
    const repeat = value.match(/repeat\(\s*([^,]+)\s*,/i);
    if(repeat){
        const count = Number(repeat[1]);
        return Number.isInteger(count) && count > 0 ? count : 0;
    }
    let depth = 0;
    let columns = 0;
    let hasTrack = false;
    for(const char of value){
        if(char === '(') depth += 1;
        else if(char === ')') depth = Math.max(0, depth - 1);
        if(/\s/.test(char) && depth === 0){
            if(hasTrack){ columns += 1; hasTrack = false; }
            continue;
        }
        hasTrack = true;
    }
    if(hasTrack) columns += 1;
    return columns;
}
function registryVirtualRowAt(layout, target, fallback=0){
    const rows = layout.rowTops || [];
    let low = 0;
    let high = rows.length - 1;
    while(low <= high){
        const middle = Math.floor((low + high) / 2);
        if(rows[middle] <= target) low = middle + 1;
        else high = middle - 1;
    }
    return Math.max(0, Math.min(rows.length - 1, high >= 0 ? high : fallback));
}
function restoreRegistryVirtualScroll(scrollRoot, previousScrollTop=0, anchorId='', anchorOffset=0){
    if(!scrollRoot) return;
    scrollRoot.scrollTop = Math.max(0, Number(previousScrollTop) || 0);
    if(!anchorId) return;
    const anchor = [...(scrollRoot.querySelectorAll?.('[data-registry-card]') || [])]
        .find(card => String(card?.dataset?.registryCard || '') === String(anchorId));
    if(!anchor) return;
    const scrollTop = scrollRoot.getBoundingClientRect?.().top || 0;
    const anchorTop = (anchor.getBoundingClientRect?.().top || 0) - scrollTop;
    scrollRoot.scrollTop = Math.max(0, scrollRoot.scrollTop + anchorTop - (Number(anchorOffset) || 0));
}
function registryAssetTypeIcon(item={}){
    return registryKindIcon(registryAssetCategory(item));
}
function registryMediaAspectStyle(item={}){
    if(!['image','video'].includes(registryVisualType(item))) return '';
    const width = Number(item.width || item.metadata?.width || 0);
    const height = Number(item.height || item.metadata?.height || 0);
    if(!Number.isFinite(width) || !Number.isFinite(height) || width <= 0 || height <= 0) return '';
    return `--asset-media-aspect:${(width / height).toFixed(6)}`;
}
function formatRegistryCardFps(raw){
    const value = Number(raw || 0);
    if(!Number.isFinite(value) || value <= 0) return '';
    return `${Number(value.toFixed(2))} fps`;
}
function registryImageVersionHistory(item={}){
    const versions=Array.isArray(item.versions) ? item.versions : [];
    const edits=normalizedImageEditVersions(versions);
    const originals=versions.filter(version=>String(version.metadata?.version_type || '')!=='image_edit');
    const original=originals.sort((left,right)=>Number(left.version_number||0)-Number(right.version_number||0))[0];
    const rows=[...edits];
    if(original) rows.push({...original,id:'original',version_number:0,is_original:true,is_hidden:false});
    return rows.sort((left,right)=>Number(right.version_number||0)-Number(left.version_number||0));
}
function detailViewerItem(source, id){
    if(source === 'registry') return registryDetail?.id === id ? registryDetail : registryAssets.find(item => item.id === id);
    if(source === 'asset') return findAssetItem(id);
    if(source === 'workflow') return findWorkflowItem(id);
    if(source === 'prompt') return findPromptItem(id);
    if(source === 'localup') return findLocalUpload(id);
    if(source === 'local') return findLocalItem(id);
    if(source === 'canvas-asset') return findCanvasAssetItem(id);
    return null;
}
function detailViewerType(source, item={}){
    if(workflowSourceId(item)) return 'workflow';
    const extension = assetFileExtension(item);
    const kind = source === 'local' ? localItemKind(item) : assetKind(item);
    if(source === 'prompt') return 'text';
    if(source === 'workflow') return extension === 'json' ? 'text' : 'unsupported';
    if(ASSET_LUT_PREVIEW_EXTENSIONS.includes(extension) || kind === 'lut') return 'lut';
    if(ASSET_3D_PREVIEW_EXTENSIONS.includes(extension)) return 'model';
    if(ASSET_FONT_PREVIEW_EXTENSIONS.includes(extension)) return 'font';
    if(ASSET_AUDIO_PREVIEW_EXTENSIONS.includes(extension) || kind === 'audio') return 'audio';
    if(ASSET_VIDEO_EXTENSIONS.has(extension) || kind === 'video') return 'video';
    if(extension === 'pdf') return 'pdf';
    if(ASSET_OFFICE_PREVIEW_EXTENSIONS.has(extension)) return 'office';
    if(ASSET_BINARY_NON_TEXT_EXTENSIONS.has(extension)) return 'unsupported';
    if(ASSET_IMAGE_EXTENSIONS.has(extension)) return 'image';
    if(ASSET_TEXT_PREVIEW_EXTENSIONS.has(extension)) return 'text';
    if(kind === 'lut' || kind === 'model' || kind === 'font' || kind === 'audio' || kind === 'video' || kind === 'text' || kind === 'image') return kind;
    return 'unsupported';
}
function detailViewerSourceLabel(source, item={}){
    if(source === 'registry') return item.storage_root_name || '统一资产';
    if(source === 'asset') return `${activeAssetLibrary()?.name || '托管资产'} / ${activeAssetCategory()?.name || '分组'}`;
    if(source === 'workflow') return `${activeWorkflowLibrary()?.name || '工作流'} / ${activeWorkflowCategory()?.name || '分组'}`;
    if(source === 'prompt') return activePromptLibrary()?.name || '提示词库';
    if(source === 'localup') return activeLocalLibraryName();
    if(source === 'local') return activeSharedFolderName || '素材来源';
    if(source === 'canvas-asset') return item.canvas_title || canvasAssetViewTitle();
    return '资产中心';
}
function detailMediaCanvasPersistId(item={}, source=detailViewerState.source){
    const direct = String(item.asset_id || item.assetId || (source === 'registry' ? item.id : '') || '').trim();
    if(direct) return direct;
    const url = String(item.assetUrl || item.public_url || item.url || '');
    try {
        const queryAssetId = new URL(url,window.location.origin).searchParams.get('asset_id');
        if(queryAssetId) return String(queryAssetId).trim();
    } catch(_) {}
    const match = url.match(/\/api\/asset-registry\/assets\/([^/?#]+)(?:\/|\?|#|$)/i);
    if(!match?.[1]) return '';
    try { return decodeURIComponent(match[1]); } catch(_) { return match[1]; }
}
function markFullscreenViewerExited({ fromNativeFullscreenChange = false } = {}){
    setNativeFullscreenExitAbsorbEscape(Boolean(fromNativeFullscreenChange && fullscreenEscapeKeyDown));
}
function detailReferenceFromTarget(target){
    const direct = target?.closest?.('[data-detail-source][data-detail-id]');
    if(direct) return {source:direct.dataset.detailSource || '', id:direct.dataset.detailId || ''};
    const registry = target?.closest?.('[data-registry-card]');
    if(registry) return {source:'registry', id:registry.dataset.registryCard || ''};
    const asset = target?.closest?.('[data-asset-card]');
    if(asset) return {source:'asset', id:asset.dataset.assetCard || ''};
    const workflow = target?.closest?.('[data-workflow-card]');
    if(workflow) return {source:'workflow', id:workflow.dataset.workflowCard || ''};
    const prompt = target?.closest?.('[data-prompt-row]');
    if(prompt) return {source:'prompt', id:prompt.dataset.promptRow || ''};
    const localUpload = target?.closest?.('[data-localup-card]');
    if(localUpload) return {source:'localup', id:localUpload.dataset.localupCard || ''};
    const local = target?.closest?.('[data-local-card]');
    if(local) return {source:'local', id:local.dataset.localCard || ''};
    const canvas = target?.closest?.('[data-canvas-asset-card]');
    if(canvas) return {source:'canvas-asset', id:canvas.dataset.canvasAssetCard || ''};
    return null;
}
function rectsIntersect(a, b){
    return a.left < b.right && a.right > b.left && a.top < b.bottom && a.bottom > b.top;
}
function isBackquoteKey(event){
    return event.code === 'Backquote' || ['·','~','`'].includes(event.key);
}
const REGISTRY_EMPTY_CATEGORY_HINTS = Object.freeze({
    image: '暂无图片资产。支持导入或索引 .png、.jpg、.webp、.gif、.psd、.svg、.exr 等常见图片格式。',
    video: '暂无视频资产。支持导入或索引 .mp4、.mov、.mkv、.webm、.avi 等常见视频格式。',
    audio: '暂无音频资产。支持导入或索引 .mp3、.wav、.flac、.aac、.ogg、.m4a、.opus 等常见音频格式。',
    document: '暂无文档资产。支持导入或索引 .pdf、.md、.txt、.docx、.xlsx、.pptx、.json、.srt 等常见文档格式。',
    model: '暂无模型资产。支持导入或索引 .glb、.gltf、.obj、.fbx、.stl、.blend、.usd、.safetensors、.onnx 等常见模型格式。',
    font: '暂无字体资产。支持导入或索引 .ttf、.otf、.ttc、.woff、.woff2 等常见字体格式。',
    other: '暂无其他类型资产。未归入图片、视频、音频、文档、模型或字体的已索引文件会自动归类于此。',
});
function isRegistryStructureActiveAsset(item){
    if(!registryStructureAssetType(item) || item.archived || item.hidden) return false;
    const status = String(item.status || '').trim().toLowerCase();
    if(status) return status === 'active';
    return true;
}
function registryVirtualRange(items, layout, scrollTop=0, viewportHeight=650){
    if(!items.length) return {start:0, end:0};
    const overscan = REGISTRY_VIRTUAL_OVERSCAN_ROWS;
    const startTarget = Math.max(0, scrollTop) - overscan * 260;
    const endTarget = Math.max(0, scrollTop) + Math.max(320, viewportHeight) + overscan * 260;
    const itemMaxBottoms = layout.itemMaxBottoms || [];
    let start = 0;
    if(itemMaxBottoms.length === items.length){
        let low = 0;
        let high = items.length;
        while(low < high){
            const middle = Math.floor((low + high) / 2);
            if(itemMaxBottoms[middle] < startTarget) low = middle + 1;
            else high = middle;
        }
        start = Math.min(items.length - 1, low);
    } else {
        const firstRow = Math.max(0, registryVirtualRowAt(layout, startTarget));
        start = Math.min(items.length - 1, firstRow * layout.cols);
    }
    const lastItem = Math.min(items.length - 1, registryVirtualRowAt(layout, endTarget));
    let end = Math.min(items.length, Math.max(start + 1, lastItem + 1));
    const focusId = String(registryFocusRestoreId || '');
    if(focusId){
        const focusIndex = items.findIndex(item => String(item?.id || '') === focusId);
        if(focusIndex >= 0){
            start = Math.min(start, focusIndex);
            end = Math.max(end, focusIndex + 1);
        }
    }
    return {start, end};
}
function registryCardMetaTagItems(item={}, category=registryStatCategory){
    const enabledIds = getRegistryCardMetaTagIds(category);
    const tags = [];
    const width = Number(item.width || item.metadata?.width || 0);
    const height = Number(item.height || item.metadata?.height || 0);
    const size = Number(item.size ?? item.size_bytes ?? 0);
    const duration = Number(item.duration || item.metadata?.duration || item.metadata?.video_metadata?.duration || 0);
    const fpsRaw = item.frame_rate || item.metadata?.frame_rate || item.metadata?.video_metadata?.fps || 0;
    const generation = item.metadata?.generation;
    const sourceTagMetaItem = generation && typeof generation === 'object' ? generation[sourceTagMeta.tagId] : null;
    const hasSourceTagMetaItem = Boolean(sourceTagMetaItem && typeof sourceTagMetaItem === 'object' && !Array.isArray(sourceTagMetaItem));
    const prompt = generation && typeof generation === 'object' ? generation.prompt : '';
    const hasPrompt = Boolean(
        (generation && typeof generation === 'object' && generation.has_prompt === true)
        || (typeof prompt === 'string' && prompt.trim().length > 0)
    );
    enabledIds.forEach(id => {
        if(id === 'resolution' && width > 0 && height > 0) tags.push({id, text:`${width}×${height}`, group:'tech'});
        else if(id === 'size' && Number.isFinite(size) && size > 0) tags.push({id, text:formatFileSize(size), group:'tech'});
        else if(id === 'duration' && Number.isFinite(duration) && duration > 0) tags.push({id, text:formatMediaDuration(duration), group:'tech'});
        else if(id === 'fps'){
            const fpsText = formatRegistryCardFps(fpsRaw);
            if(fpsText) tags.push({id, text:fpsText, group:'tech'});
        } else if(id === sourceTagMeta.tagId && hasSourceTagMetaItem) tags.push({id, text:sourceTagMeta.tagLabel, group:'source'});
        else if(id === 'prompt' && hasPrompt) tags.push({id, text:'提示词', group:'source'});
    });
    return tags;
}
function formatAssetVersionLabel(item = {}, mediaType = ''){
    const versions = Array.isArray(item.versions) ? item.versions : [];
    const imageCount = mediaType === 'image' ? registryImageVersionHistory(item).length : 0;
    const raw = Number(item.version_count || imageCount || versions.length || item.version || 0);
    const normalized = Number.isFinite(raw) && raw >= 1 ? Math.floor(raw) : 1;
    return `v${String(normalized).padStart(3, '0')}`;
}
function detailViewerUrl(source, item={}){
    if(source === 'local') return localObjectUrl(item);
    const explicit = item.url || item.public_url || '';
    if(explicit) return explicit;

    // 否则镜头命中后详情拿不到媒体地址，跳帧与预览都会退化成空播放器。
    if(source !== 'registry') return '';
    const assetId = detailMediaCanvasPersistId(item, source);
    return assetId ? `/api/asset-registry/assets/${encodeURIComponent(assetId)}/media` : '';
}
function registryStructureTypeDisplayName(item={}){
    const type = registryStructureAssetType(item);
    return {image:'图片', video:'视频', text:'文档', audio:'音频', model:'模型', font:'字体'}[type] || '同类型';
}
function currentDetailViewerReference(){
    const focused = detailReferenceFromTarget(document.activeElement);
    if(focused?.id) return focused;
    if(activeTab === 'registry' || assetBoardById(activeTab)?.system === false) return selectedRegistryAssetId ? {source:'registry', id:selectedRegistryAssetId} : null;
    if(activeTab === 'assets') return selectedAssetId ? {source:'asset', id:selectedAssetId} : null;
    if(activeTab === 'workflows') return selectedWorkflowId ? {source:'workflow', id:selectedWorkflowId} : null;
    if(activeTab === 'prompts') return selectedPromptId ? {source:'prompt', id:selectedPromptId} : null;
    if(activeTab === 'canvas-assets') return selectedCanvasAssetId ? {source:'canvas-asset', id:selectedCanvasAssetId} : null;
    if(activeTab === 'local'){
        if(selectedLocalUploadId && document.querySelector(`[data-localup-card="${CSS.escape(selectedLocalUploadId)}"]`)) return {source:'localup', id:selectedLocalUploadId};
        if(selectedLocalId && document.querySelector(`[data-local-card="${CSS.escape(selectedLocalId)}"]`)) return {source:'local', id:selectedLocalId};
    }
    return null;
}
function registryEmptyStateMarkup(customEmptyText=''){
    if(registryLoadError){
        return `<div class="empty-state registry-load-error" role="alert" data-registry-load-error><i data-lucide="alert-triangle"></i><span>资产列表加载失败：${escapeHtml(registryLoadError)}</span><button class="hw-btn btn-size-sm" type="button" data-registry-load-retry>重试</button></div>`;
    }
    if(registryNavFolderActive()){
        const text = customEmptyText || `“${registryNavFolderLabel() || '该目录'}”暂无已索引素材。素材进入统一索引后会自动显示在这里，可在设置中触发索引或等待后台扫描。`;
        return `<div class="empty-state" data-registry-empty-kind="folder">${escapeHtml(text)}</div>`;
    }
    if(registryHasExclusionFilters()){
        return `<div class="empty-state" data-registry-empty-kind="excluded"><span>没有符合条件的资产。可以清空排除条件。</span><button class="hw-btn btn-size-sm" type="button" data-registry-clear="exclude">清空排除条件</button></div>`;
    }
    if(registryHasActiveNonCategoryFilters()){
        return `<div class="empty-state" data-registry-empty-kind="filtered"><span>没有符合条件的资产，可调整或清空当前筛选条件。</span><button class="hw-btn btn-size-sm" type="button" data-registry-clear="all">清空筛选</button></div>`;
    }
    const categoryHint = registryStatCategory && REGISTRY_EMPTY_CATEGORY_HINTS[registryStatCategory];
    if(categoryHint){
        return `<div class="empty-state" data-registry-empty-kind="category" data-registry-empty-category="${escapeAttr(registryStatCategory)}">${escapeHtml(categoryHint)}</div>`;
    }
    const fallbackText = customEmptyText || '暂无已索引资产。可在资产设置中添加素材目录并触发索引，或直接导入文件。';
    return `<div class="empty-state" data-registry-empty-kind="empty">${escapeHtml(fallbackText)}</div>`;
}
function registryGroupStructureMembers(structure){
    return (structure?.members || [])
        .map(member => ({member, asset:registryStructureMemberAsset(structure, member.asset_id)}))
        .filter(value => value.asset && isRegistryStructureActiveAsset(value.asset));
}
function openRegistryStructureReferenceCanvasDetail(detail={}){
    const structureId = String(detail.structureId || '').trim();
    const structure = registryAssetStructures.get(structureId);
    if(!structure) throw new Error('版本结构不存在或已失效');
    const membersById = new Map(registryGroupStructureMembers(structure).map(value => [String(value.asset.id || ''), value.asset]));
    const requestedIds = Array.isArray(detail.assetIds) && detail.assetIds.length
        ? detail.assetIds.map(value => String(value || '').trim()).filter(Boolean)
        : (structure.members || []).map(member => String(member.asset_id || '').trim()).filter(Boolean);
    const items = requestedIds.map(assetId => membersById.get(assetId)).filter(Boolean);
    if(items.length < 2) throw new Error('当前结构至少需要两项可访问素材');
    const currentAssetId = String(detail.currentAssetId || structure.current_asset_id || items[0].id || '').trim();
    const current = items.find(item => String(item.id || '') === currentAssetId) || items[0];
    setSelectedRegistryAssetId(current.id);
    setRegistryDetail(current);
    if(!items.every(item => registryStructureAssetType(item) === 'image')){
        gwCall('preview', 'showDetailPreview', 'registry', current.id, {
            items,
            returnFocus:detail.trigger || document.activeElement,
        });
        return;
    }
    gwCall('preview', 'showDetailPreview', 'registry', current.id, {
        items,
        mediaCanvasItems:items,
        referenceCanvasMode:true,
        referenceCanvasStructureId:structureId,
        referenceCanvasTitle:structure.structure_type === 'version' ? '版本参考画布' : '组参考画布',
        returnFocus:detail.trigger || document.activeElement,
    });
    requestAnimationFrame(() => document.querySelector('[data-detail-media-canvas-viewport]')?.focus({preventScroll:true}));
}

export { currentDetailViewerReference, detailMediaCanvasPersistId, detailReferenceFromTarget, detailViewerItem };
export { detailViewerSourceLabel, detailViewerType, detailViewerUrl, formatAssetVersionLabel, isBackquoteKey };
export { isRegistryStructureActiveAsset, markFullscreenViewerExited, openRegistryStructureReferenceCanvasDetail };
export { rectsIntersect, registryAssetTypeIcon, registryCardMetaTagItems, registryEmptyStateMarkup };
export { registryGridColumnCount, registryGroupStructureMembers, registryImageVersionHistory };
export { registryMediaAspectStyle, registryStructureAssetType, registryStructureTypeDisplayName };
export { registryVirtualCardHeight, registryVirtualRange, restoreRegistryVirtualScroll, syncRegistryPreviewScope };
