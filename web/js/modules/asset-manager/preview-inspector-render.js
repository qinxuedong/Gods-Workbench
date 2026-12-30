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

import { applyLightboxTransform, markAssetFloatingSurface } from './preview-lightbox.js';
import { bindDetailViewerMediaMetaListeners, renderDetailViewerMetaRowItem } from './preview-inspector-actions.js';
import { clearDetailViewerFontFace, fitDetailFontLineWidth, initializeDetailFontPreview, renderDetailFontExpandButton, renderDetailFontSpecimen, renderDetailTextVersions, restoreDetailFontListScroll } from './preview-document.js';
import { detailItemStorageLocation, detailViewerCanRename, detailViewerFileItem, detailViewerFileKey, detailViewerMetaRows, detailViewerTypeLabel, renderDetailModelMedia } from './preview-inspector.js';
import { detailTruncateMiddleText, initializeDetailTextViewer, observeDetailTextViewerClose, renderDetailDocumentPreview, renderDetailTextConsoleStatus } from './preview-document-render.js';
import { detailVideoRemainingRows, positionDetailMediaVideoDock, syncDetailVideoControls } from './preview-video.js';
import { hydrateVideoDescriptions } from './preview-video-render.js';
import { hydrateVideoStoryboardImages, renderDetailVideoTranscriptTimeline } from './preview-video-storyboard.js';
import { initializeDetailAudioWaveform, renderDetailAudioPlaylist } from './preview-audio.js';
import { renderComfyAssetActions } from './preview-comfy.js';
import { ASSET_BROWSER_PREVIEW_EXTENSIONS, ASSET_DETAIL_INSPECTOR_COLLAPSED_KEY, ASSET_FONT_PREVIEW_EN, ASSET_FONT_PREVIEW_ZH, ASSET_FONT_PREVIEW_ZH_LINE, alignTimeToFps, apiJsonResponse, assetBoardById, assetFileExtension, assetPreviewUrl, assetThumb, assetVideoUrl, closeDetailPreview, detailMediaCanvasCoverflowVisible, detailMediaCanvasItems, detailMediaCanvasLibraryCollapsed, detailMediaCanvasLibraryWidth, detailMediaCanvasPersistId, detailViewerCanEditText, detailViewerFileInfoCache, detailViewerFileParams, detailViewerFontListCollapsed, detailViewerInspectorCollapsed, detailViewerItem, detailViewerMediaPreloads, detailViewerState, detailViewerType, detailViewerUrl, escapeAttr, escapeHtml, formatMediaDuration, isDetailMediaCanvasMode, refreshIcons, renderDetailProvenanceOrOriginal, renderDetailVideoSegments, renderDetailVideoStoryboardPanel, renderDetailVideoSummary, renderRegistryEditableTags, renderRegistryRelations, setDetailViewerInspectorCollapsed, workflowProvenanceLinks, workflowThumb } from '../asset-manager.js';
import assetManagerApi from './api.js';
import { detailViewerTags } from './tags.js';
import { renderDetailMediaCanvasLibrary } from './media-canvas-library.js';
import { renderDetailMediaCanvasToolbar } from './media-canvas-viewport-actions.js';
import { ensureDetailReferenceAssetIds, fitDetailMediaCanvas, observeDetailMediaCanvasViewport } from './media-canvas-viewport-render.js';
import { renderDetailMediaCanvas } from './media-canvas-viewport.js';
import { formatFileSize } from './formatters.js';
import { formatModelCount } from './organize-folders-actions.js';
import { renderDetailFontLibrary } from './organize-libraries.js';
import { hydrateDetailMediaCanvasLut, initializeDetailLutPreview, renderDetailLutWorkspace, restoreDetailLutListScroll } from './lut.js';
import { mountDetailReferenceCanvasCoverflow } from './coverflow-bridge.js';
import { renderProvenanceChain } from './provenance.js';
import { signalFlowAccentColor } from './settings-preferences.js';
import { workflowSourceId } from './workflow-assets.js';

function renderMediaNodeParametricSvg(item, edit, url, previewFallback=''){
    const sourceWidth = Math.max(1, Number(edit.source_width || item.natural_w || item.naturalWidth || item.metadata?.width || 1200));
    const sourceHeight = Math.max(1, Number(edit.source_height || item.natural_h || item.naturalHeight || item.metadata?.height || 800));
    const rawCrop = edit.crop && typeof edit.crop === 'object' ? edit.crop : {};
    const cropX = Math.max(0, Math.min(sourceWidth - 1, Number(rawCrop.x || 0)));
    const cropY = Math.max(0, Math.min(sourceHeight - 1, Number(rawCrop.y || 0)));
    const cropW = Math.max(1, Math.min(sourceWidth - cropX, Number(rawCrop.w || (sourceWidth - cropX))));
    const cropH = Math.max(1, Math.min(sourceHeight - cropY, Number(rawCrop.h || (sourceHeight - cropY))));
    const flipX = Boolean(edit.flip_x || edit.flipX);
    const flipY = Boolean(edit.flip_y || edit.flipY);
    const transform = (flipX || flipY)
        ? `transform="translate(${flipX ? cropW : 0}, ${flipY ? cropH : 0}) scale(${flipX ? -1 : 1}, ${flipY ? -1 : 1})"`
        : '';
    const groups = new Map((edit.groups || []).map(g => [g.id, g]));
    const layerSvgs = (edit.layers || []).map(layer => {
        const group = groups.get(layer.group_id);
        if(layer.hidden || group?.hidden) return '';
        if(layer.type === 'brush'){
            const paths = (layer.paths || []).map(path => {
                if(!path.points?.length) return '';
                const strokeColor = path.color || signalFlowAccentColor();
                const strokeWidth = Math.max(1, Number(path.width || 8));
                if(path.points.length === 1){
                    const pt = path.points[0];
                    return `<circle cx="${Number(pt.x || 0).toFixed(1)}" cy="${Number(pt.y || 0).toFixed(1)}" r="${(strokeWidth / 2).toFixed(1)}" fill="${escapeAttr(strokeColor)}" />`;
                }
                const d = path.points.map((pt, idx) => `${idx ? 'L' : 'M'}${Number(pt.x || 0).toFixed(1)},${Number(pt.y || 0).toFixed(1)}`).join(' ');
                return `<path d="${escapeAttr(d)}" fill="none" stroke="${escapeAttr(strokeColor)}" stroke-width="${strokeWidth}" stroke-linecap="round" stroke-linejoin="round" />`;
            }).join('');
            return `<g class="asset-detail-parametric-brush">${paths}</g>`;
        }
        if(layer.type === 'text'){
            const fontSize = Math.max(8, Number(layer.fontSize || layer.font_size || 32));
            const color = layer.color || '#ffffff';
            const lines = String(layer.text || '').split('\n');
            const texts = lines.map((line, idx) => {
                const y = Number(layer.y || 0) + (idx + 1) * fontSize * 1.05;
                return `<text x="${Number(layer.x || 0).toFixed(1)}" y="${y.toFixed(1)}" fill="${escapeAttr(color)}" font-family="Microsoft YaHei, sans-serif" font-weight="600" style="font-size:${fontSize}px;stroke:rgba(0,0,0,0.55);stroke-width:${Math.max(1, fontSize / 14)}" paint-order="stroke fill">${escapeHtml(line)}</text>`;
            }).join('');
            return `<g class="asset-detail-parametric-text">${texts}</g>`;
        }
        return '';
    }).join('');
    const safeId = escapeAttr(String(item.id || 'node').replace(/[^a-zA-Z0-9_-]/g, '_'));
    const clipId = `crop-clip-${safeId}`;
    return `<svg class="asset-detail-media-node-content asset-detail-parametric-svg" viewBox="0 0 ${cropW} ${cropH}" preserveAspectRatio="xMidYMid meet" data-detail-media-natural="${escapeAttr(item.id || '')}" data-preview-fallback="${escapeAttr(item.name || '图片')}" style="width:100%;height:100%;display:block;overflow:hidden;pointer-events:none;">
        <defs>
            <clipPath id="${clipId}">
                <rect x="0" y="0" width="${cropW}" height="${cropH}" />
            </clipPath>
        </defs>
        <g clip-path="url(#${clipId})">
            <g ${transform}>
                <image href="${escapeAttr(url)}" x="${-cropX}" y="${-cropY}" width="${sourceWidth}" height="${sourceHeight}" preserveAspectRatio="none" />
            </g>
            ${layerSvgs}
        </g>
    </svg>`;
}

function preloadDetailViewerNeighbors(){
    if(preloadDetailViewerNeighbors._timer) clearTimeout(preloadDetailViewerNeighbors._timer);
    preloadDetailViewerNeighbors._timer = setTimeout(() => { preloadDetailViewerNeighbors._timer = null;
        const source = detailViewerState.source;
        [detailViewerState.index-1,detailViewerState.index+1].forEach(index => {
            const item = detailViewerState.items[index];
            if(!item || detailViewerType(source,item) !== 'image') return;
            const assetId = detailMediaCanvasPersistId(item,source);
            const currentUrl = detailViewerUrl(source,item);
            const url = assetId && !/\/image-versions\/[^/?#]+\/media(?:\?|#|$)/i.test(currentUrl) ? `/api/asset-registry/assets/${encodeURIComponent(assetId)}/media` : String(item.assetUrl || item.asset_url || item.original_url || currentUrl || '');
            const previewUrl = assetPreviewUrl(url, 1024, item) || url;
            if(!previewUrl || detailViewerMediaPreloads.has(previewUrl)) return;
            const image = new Image();
            detailViewerMediaPreloads.set(previewUrl,image);
            image.src = previewUrl;
        });
        while(detailViewerMediaPreloads.size > 6) detailViewerMediaPreloads.delete(detailViewerMediaPreloads.keys().next().value);
    }, 80); }

function renderDetailViewerMedia(source, item, type){
    const url = detailViewerUrl(source, item);
    const extension = assetFileExtension(item);
    if(type === 'workflow' || workflowSourceId(item)) return workflowThumb(item);
    if(type === 'video'){
        let videoSrc = assetVideoUrl(url, item);
        const startTime = detailViewerState.startTime;
        const fps = Number(item.frame_rate || item.metadata?.frame_rate || 0);
        if(startTime != null && Number.isFinite(Number(startTime)) && !videoSrc.includes('#t=')){
            const alignedTime = alignTimeToFps(Number(startTime), fps);
            videoSrc = `${videoSrc}#t=${alignedTime}`;
        }
        return `<video class="asset-lightbox-video asset-detail-player" data-detail-media-asset-id="${escapeAttr(String(item.asset_id || item.id || '').trim())}" src="${escapeAttr(videoSrc)}" poster="${escapeAttr(assetPreviewUrl(url, 1280, item))}" controls playsinline preload="metadata" data-frame-rate="${fps || ''}"></video>${renderDetailVideoTranscriptTimeline(item)}`;
    }
    if(type === 'audio'){
        const extensionLabel = assetFileExtension(item).toUpperCase() || 'AUDIO';
        return `<div class="asset-detail-audio">
            <div class="asset-detail-audio-filebar"><div><i data-lucide="audio-lines"></i><strong>${escapeHtml(item.name || '未命名音频')}</strong></div><span>${escapeHtml(extensionLabel)} · ${escapeHtml(formatFileSize(item.size || 0))} · <em data-detail-audio-duration>${escapeHtml(formatMediaDuration(item.duration || item.metadata?.duration))}</em></span></div>
            <div class="asset-detail-waveform-shell" data-detail-audio-waveform tabindex="0" aria-label="音频波形，上下滚轮缩放，点击定位播放位置">
                <div class="asset-detail-waveform-track"><canvas class="asset-detail-waveform" aria-hidden="true"></canvas><span class="asset-detail-waveform-playhead" aria-hidden="true"></span></div>
                <span class="asset-detail-waveform-status"><i data-lucide="loader-2"></i>正在解析详细波形…</span>
            </div>
            <div class="asset-detail-audio-player"><audio class="asset-detail-player" data-detail-media-asset-id="${escapeAttr(String(item.asset_id || item.id || '').trim())}" src="${escapeAttr(url)}" controls preload="metadata"></audio><span><i data-lucide="scan-line"></i>滚轮左右缩放 · 当前播放帧为缩放中心 · <b data-detail-audio-zoom>${Number(detailViewerState.audioZoom || 1).toFixed(1)}×</b></span></div>
        </div>`;
    }
    if(type === 'pdf' || type === 'office' || type === 'text') return renderDetailDocumentPreview(source, item, type);
    if(type === 'font'){
        const renderParagraphs = text => text.split(/\n\s*\n/).map(paragraph => `<p>${escapeHtml(paragraph)}</p>`).join('');
        const expanded = detailViewerState.fontExpanded || '';
        return `<div class="asset-detail-font-workspace ${detailViewerFontListCollapsed ? 'asset-detail-font-library-collapsed' : ''}" data-detail-font-workspace>
            ${renderDetailFontLibrary(item)}
            <div class="asset-detail-font-preview" data-detail-font-preview data-font-expanded="${escapeAttr(expanded)}">
            <span class="asset-detail-font-measure" data-detail-font-measure aria-hidden="true">${escapeHtml(ASSET_FONT_PREVIEW_ZH_LINE)}</span>
            <header class="asset-detail-font-preview-head">
                <div><i data-lucide="type"></i><strong>双语字形预览</strong></div>
                <span class="asset-detail-font-status" data-detail-font-status aria-live="polite"><span data-detail-font-load>正在载入当前字体</span><b data-detail-font-scale>${Math.round(Number(detailViewerState.fontScale || 1) * 100)}%</b><em>滚轮缩放</em></span>
            </header>
            <div class="asset-detail-font-split" data-font-expanded="${escapeAttr(expanded)}">
                <section class="asset-detail-font-pane asset-detail-font-pane-zh" data-detail-font-panel="zh" lang="zh-CN">
                    <header><div><strong>中文预览</strong><span>简体中文</span></div>${renderDetailFontExpandButton('zh', '中文预览')}</header>
                    <div class="asset-detail-font-copy asset-detail-font-copy-zh" tabindex="0">${renderParagraphs(ASSET_FONT_PREVIEW_ZH)}</div>
                </section>
                <div class="asset-detail-font-secondary">
                    <section class="asset-detail-font-pane asset-detail-font-pane-en" data-detail-font-panel="en" lang="en">
                        <header><div><strong>English Preview</strong><span>Latin</span></div>${renderDetailFontExpandButton('en', '英文预览')}</header>
                        <div class="asset-detail-font-copy asset-detail-font-copy-en" tabindex="0">${renderParagraphs(ASSET_FONT_PREVIEW_EN)}</div>
                    </section>
                    ${renderDetailFontSpecimen()}
                </div>
            </div>
            </div>
        </div>`;
    }
    if(type === 'lut') return renderDetailLutWorkspace(source, item);
    if(type === 'model') return renderDetailModelMedia(source, item);
    if(type === 'image'){
        const rawPreview = ASSET_BROWSER_PREVIEW_EXTENSIONS.has(extension) ? url : assetPreviewUrl(url, 2048, item);
        return `<img class="asset-lightbox-image" data-detail-media-asset-id="${escapeAttr(String(item.asset_id || item.id || '').trim())}" src="${escapeAttr(rawPreview)}" alt="${escapeAttr(item.name || '素材预览')}" data-preview-fallback="${escapeAttr(extension.toUpperCase() || 'IMAGE')}" draggable="false">`;
    }
    const thumbnail = source === 'workflow' ? workflowThumb(item) : assetThumb(item);
    return `<div class="asset-detail-thumbnail-fallback" aria-label="${escapeAttr(item.name || '素材缩略图')}"><div class="asset-thumb">${thumbnail}</div></div>`;
}

function renderDetailViewerMetaRows(rows, item){
    return rows.map(([label,value,kind]) => {
        const display = detailTruncateMiddleText(value);
        if(kind !== 'path') return renderDetailViewerMetaRowItem(label, value, kind, item, display);
        if(item.is_remote){
            return renderDetailViewerMetaRowItem(label, value, kind, item, display);
        }
        const canReveal = detailViewerFileParams(detailViewerState.source,item).toString().length > 0;
        return renderDetailViewerMetaRowItem(label, value, kind, item, display, canReveal);
    }).join('');
}

function renderDetailModelInspector(item, tags, rows, url){
    const info = detailViewerState.modelInfo;
    const geometry = info?.geometry || {};
    const previewSource = info?.preview_source || '';
    const fallback = ['logo','default'].includes(previewSource);
    const statusLabel = detailViewerState.modelInfoLoading ? '正在分析' : previewSource === 'logo' ? 'Logo 降级' : previewSource === 'default' ? '默认封面' : '预览可用';
    const statusClass = fallback ? 'is-fallback' : detailViewerState.modelInfoLoading ? 'is-loading' : 'is-ready';
    const registryMeta = detailViewerState.source === 'registry'
        ? `<section class="asset-detail-registry-meta">${workflowProvenanceLinks(item)}${renderProvenanceChain(item)}${renderRegistryEditableTags(item, 'viewer')}${renderRegistryRelations(item)}</section>`
        : (tags.length ? `<section class="asset-detail-tags"><strong>智能分类与标签</strong><div>${tags.map(tag => `<span>${escapeHtml(tag)}</span>`).join('')}</div></section>` : '');
    return `<aside class="asset-detail-inspector asset-detail-model-inspector ${detailViewerInspectorCollapsed ? 'is-collapsed' : ''}" data-detail-inspector>
        ${renderDetailInspectorHeader()}
        <div class="asset-detail-inspector-content">
            <div class="asset-detail-title asset-detail-model-title">
                <div><em class="${statusClass}">${escapeHtml(statusLabel)}</em></div></div>
            <dl class="asset-detail-model-summary">
                <div><dt>格式</dt><dd>${escapeHtml(info?.format || assetFileExtension(item).toUpperCase() || '3D')}</dd></div>
                <div><dt>面数</dt><dd>${escapeHtml(formatModelCount(geometry.faces))}</dd></div>
                <div><dt>材质</dt><dd>${escapeHtml(formatModelCount(geometry.materials))}</dd></div>
                <div><dt>大小</dt><dd>${escapeHtml(formatFileSize(item.size || 0))}</dd></div>
            </dl>
            ${info?.preview_source_detail ? `<section class="asset-detail-model-source"><strong>${escapeHtml(info.preview_source_label || '静态预览')}</strong><p>${escapeHtml(info.preview_source_detail)}</p></section>` : ''}
            <dl class="asset-detail-facts">${renderDetailViewerMetaRows([['文件名', String(item.name || '未命名素材')], ...rows], item)}</dl>
            ${registryMeta}
        </div>
    </aside>`;
}

function renderDetailViewerInspectorContent(item, type, tags, rows, url, extraContent='', source=detailViewerState.source){
    const editableName = type === 'audio' && detailViewerCanRename(source);
    const inspectorRows = type === 'video' ? detailVideoRemainingRows(rows) : rows;
    const factRows = editableName ? inspectorRows : [['文件名', String(item.name || '未命名素材')], ...inspectorRows]; const comfyActions = renderComfyAssetActions(item, type);
    return `
        ${editableName
            ? `<div class="asset-detail-title"><label class="asset-detail-name-editor"><span>文件名称</span><div><input type="text" value="${escapeAttr(item.name || '')}" data-detail-name-input aria-label="文件名称"><button type="button" data-detail-name-save title="保存文件名称"><i data-lucide="check"></i></button></div></label></div>`
            : ''}
        ${type === 'video' ? `${renderDetailVideoStoryboardPanel(item,source)}<div class="asset-video-detail">${renderDetailVideoSegments(item,source)}${renderDetailVideoSummary(item,source)}</div>` : ''}
        ${factRows.length ? `<dl class="asset-detail-facts">${renderDetailViewerMetaRows(factRows, item)}</dl>` : ''}
        ${comfyActions}${source === 'registry' ? `<section class="asset-detail-registry-meta">${workflowProvenanceLinks(item)}${renderProvenanceChain(item)}${(!workflowProvenanceLinks(item) && !renderProvenanceChain(item)) ? renderDetailProvenanceOrOriginal(item) : ''}${renderRegistryEditableTags(item, 'viewer')}${renderRegistryRelations(item)}</section>` : (tags.length ? `<section class="asset-detail-tags"><strong>智能分类与标签</strong><div>${tags.map(tag => `<span>${escapeHtml(tag)}</span>`).join('')}</div></section>` : '')}
        ${type === 'text' && detailViewerCanEditText(source, item) ? renderDetailTextVersions() : ''}
        ${extraContent}`;
}

function renderDetailInspectorHeader(){
    return `<header class="asset-detail-inspector-head">
        <button class="asset-detail-inspector-toggle" type="button" data-detail-inspector-toggle aria-expanded="${!detailViewerInspectorCollapsed}" title="${detailViewerInspectorCollapsed ? '展开资产详情' : '收起资产详情'}"><i data-lucide="${detailViewerInspectorCollapsed ? 'panel-right-open' : 'panel-right-close'}"></i></button>
        <strong>资产详情</strong>
        <i data-lucide="info" aria-hidden="true"></i>
    </header>`;
}

function renderDetailViewerInspector(item, type, tags, rows, url){
    if(type === 'model') return renderDetailModelInspector(item, tags, rows, url);
    const content = renderDetailViewerInspectorContent(item, type, tags, rows, url);
    return `<aside class="asset-detail-inspector ${detailViewerInspectorCollapsed ? 'is-collapsed' : ''}" data-detail-inspector>
        ${renderDetailInspectorHeader()}
        <div class="asset-detail-inspector-content">${content}</div>
    </aside>`;
}

function captureDetailViewerMediaNodes(overlay){
    const snapshot = new Map();
    overlay?.querySelectorAll?.('.asset-detail-media-node[data-detail-media-canvas-node] .asset-detail-media-node-content').forEach(media => {
        const node = media.closest('[data-detail-media-canvas-node]');
        const id = String(node?.dataset?.detailMediaCanvasNode || '');
        if(!id) return;
        snapshot.set(id, {
            media,
            tag: String(media.tagName || '').toLowerCase(),
            src: String(media.getAttribute('src') || ''),
            currentTime: Number(media.currentTime || 0),
            paused: media.paused !== false,
            muted: Boolean(media.muted),
            volume: Number(media.volume ?? 1),
            playbackRate: Number(media.playbackRate || 1),
        });
    });
    return snapshot;
}

function restoreDetailViewerMediaNodes(overlay,snapshot){
    if(!overlay || !snapshot?.size) return;
    const pending = [];
    overlay.querySelectorAll?.('.asset-detail-media-node[data-detail-media-canvas-node]').forEach(node => {
        const previous = snapshot.get(String(node.dataset.detailMediaCanvasNode || ''));
        const current = node.querySelector('.asset-detail-media-node-content');
        if(!previous || !current || previous.tag !== String(current.tagName || '').toLowerCase() || previous.tag === 'svg' || previous.src !== String(current.getAttribute('src') || '')) return;
        current.replaceWith(previous.media);
        pending.push(previous);
    });
    const restore = previous => {
        const media = previous.media;
        if(!media?.isConnected) return;
        if(media.tagName === 'VIDEO'){
            try { media.muted = previous.muted; media.volume = previous.volume; media.playbackRate = previous.playbackRate; } catch(_) {}
            if(Number.isFinite(previous.currentTime) && previous.currentTime > 0){
                try { media.currentTime = previous.currentTime; } catch(_) {}
            }
            if(!previous.paused) media.play?.().catch?.(() => {});
            syncDetailVideoControls(media);
        }
    };
    pending.forEach(previous => {
        restore(previous);
        previous.media.addEventListener?.('loadedmetadata', () => restore(previous), {once:true});
    });
}

function renderDetailViewer(){
    if(!detailViewerState.open){ document.querySelector('.asset-detail-viewer')?.remove(); return; }
    const item = detailViewerState.items[detailViewerState.index] || detailViewerItem(detailViewerState.source, detailViewerState.id);
    if(!item){ closeDetailPreview(); return; }
    const type = detailViewerType(detailViewerState.source, item);
    const textConsoleMode = type === 'text';
    const tags = detailViewerTags(item);
    const rows = detailViewerMetaRows(detailViewerState.source, item, type);
    const mediaCanvasMode = isDetailMediaCanvasMode(type);
    const canZoom = !mediaCanvasMode && ['image','model'].includes(type);
    const mediaCanvasIndex = mediaCanvasMode ? Math.max(0, detailMediaCanvasItems().findIndex(value => value.id === item.id)) : -1;
    const detailPositionLabel = mediaCanvasMode ? (detailMediaCanvasItems().length ? `${mediaCanvasIndex + 1} / ${detailMediaCanvasItems().length}` : '空画布') : `${detailViewerState.index + 1} / ${detailViewerState.items.length}`;
    const url = detailViewerUrl(detailViewerState.source, item);
    const officeEditable = detailViewerState.source === 'registry' && ['doc','docx','odt','ppt','pptx','odp','xls','xlsx','ods'].includes(assetFileExtension(item));
    let overlay = document.querySelector('.asset-detail-viewer');
    if(!overlay){
        overlay = document.createElement('div');
        overlay.className = 'asset-lightbox asset-detail-viewer';
        document.documentElement.appendChild(overlay);
    }
    const previousLibraryScrollTop = overlay.querySelector?.('[data-detail-media-library-grid]')?.scrollTop;
    if(Number.isFinite(previousLibraryScrollTop)) detailViewerState.mediaCanvasLibraryScrollTop = previousLibraryScrollTop;
    const previousMediaNodes = captureDetailViewerMediaNodes(overlay), previousCanvasViewport=overlay.querySelector('[data-detail-media-canvas-viewport]'), restoreCanvasViewportFocus=mediaCanvasMode&&previousCanvasViewport?.contains?.(document.activeElement);
    // 【修复浏览回顶】同一素材的查看器重渲染（详情/标签数据到达、busy 状态切换等）保留查看器内滚动位置；
    // 素材身份变化（用户显式翻页/打开新素材）才允许回顶。媒体库网格与字体列表滚动沿用既有契约，
    // 这里补齐 inspector 内容、正文/舞台与音频列表三个滚动容器。
    const sameDetailItemRender = overlay?.dataset?.detailItemId === String(item.id || '');
    const previousDetailScrollTops = sameDetailItemRender
        ? [...overlay.querySelectorAll('[data-detail-inspector] .asset-detail-inspector-content,.asset-detail-stage-content,.asset-detail-audio-list')].map(node => node.scrollTop)
        : [];
    const previousNameInput = sameDetailItemRender ? overlay.querySelector('[data-detail-name-input]') : null;
    const previousNameDefault = previousNameInput?.defaultValue ?? '';
    const preservedNameDraft = previousNameInput && previousNameInput.value !== previousNameDefault && String(item.name || '') === previousNameDefault
        ? previousNameInput.value
        : null;
    overlay.className = `asset-lightbox asset-detail-viewer asset-detail-type-${type}`;
    overlay.dataset.scale = '1';
    overlay.dataset.x = '0';
    overlay.dataset.y = '0';
    const showMediaLibrary = mediaCanvasMode;
    const textInspectorOpen = textConsoleMode && Boolean(detailViewerState.textInspectorOpen);
    const inspector = showMediaLibrary ? renderDetailMediaCanvasLibrary() : (!textConsoleMode || textInspectorOpen ? renderDetailViewerInspector(item, type, tags, rows, url) : '');
    const originLabel = assetBoardById(detailViewerState.originTab)?.name || detailViewerTypeLabel(type);
    const textStatusLabel = detailViewerState.textError ? '读取失败' : detailViewerState.textLoading ? '正在读取' : detailViewerState.textTruncated ? '截断只读' : detailViewerState.textLoaded ? '正文已读取' : '正文待读取';
    const textEncodingLabel = detailViewerState.textEncoding ? String(detailViewerState.textEncoding).toUpperCase() : '编码待读取';
    const textAssetRef = String(detailMediaCanvasPersistId(item, detailViewerState.source) || item.id || detailViewerState.id || '未关联资产 ID');
    overlay.innerHTML = `<div class="asset-detail-viewer-page ${mediaCanvasMode ? 'is-media-canvas-mode' : ''} ${textConsoleMode ? 'asset-detail-text-console-page' : ''}" data-floating-content role="dialog" aria-modal="true" aria-label="${escapeAttr(item.name || '素材详情')}" tabindex="-1">
        ${textConsoleMode ? `<header class="asset-detail-console-topbar">
            <div class="asset-detail-console-system"><span class="asset-detail-console-light"></span><strong>正文详情</strong><span>// ${escapeHtml(item.name || '未命名素材')}</span><span class="asset-detail-console-ref">REF: ${escapeHtml(textAssetRef)}</span></div>
            <div class="asset-detail-console-top-actions"><span>${escapeHtml(textStatusLabel)}</span><span>${escapeHtml(textEncodingLabel)}</span><button type="button" data-detail-text-inspector-toggle aria-expanded="${textInspectorOpen ? 'true' : 'false'}"><i data-lucide="sliders-horizontal"></i><span>${textInspectorOpen ? '隐藏详情' : detailViewerState.source === 'registry' ? '详情与版本' : '查看详情'}</span></button><button type="button" data-detail-viewer-close aria-label="关闭详情"><i data-lucide="x"></i></button></div>
        </header>` : mediaCanvasMode ? renderDetailMediaCanvasToolbar(detailViewerState.source, item) : `<header class="asset-detail-viewer-head">
            <nav class="asset-detail-breadcrumb" aria-label="详情路径"><button type="button" data-detail-breadcrumb="home">资产中心</button><i data-lucide="chevron-right"></i><button type="button" data-detail-breadcrumb="origin">${escapeHtml(originLabel)}</button><i data-lucide="chevron-right"></i><strong>${escapeHtml(item.name || '未命名素材')}</strong></nav>
            <div class="asset-detail-head-actions">
                <span data-detail-position-label>${detailPositionLabel}</span>
                <button type="button" data-detail-navigate="-1" ${detailViewerState.index <= 0 ? 'disabled' : ''} title="上一个素材（←）" aria-label="上一个素材"><i data-lucide="chevron-left"></i></button>
                <button type="button" data-detail-navigate="1" ${detailViewerState.index >= detailViewerState.items.length - 1 ? 'disabled' : ''} title="下一个素材（→）" aria-label="下一个素材"><i data-lucide="chevron-right"></i></button>
                ${['image','video'].includes(type) ? `<button type="button" data-detail-enter-fullscreen title="全屏查看（Enter）" aria-label="全屏查看"><i data-lucide="maximize-2"></i></button>` : ''}
                ${['image','video'].includes(type) ? `<button type="button" class="asset-detail-enter-canvas-btn" data-detail-enter-reference-canvas title="在参考画布中编排"><i data-lucide="layout-grid"></i><span>在参考画布中编排</span></button>` : ''}
                ${officeEditable ? `<button type="button" data-detail-office-pdf="${escapeAttr(item.id)}" title="通过 LibreOffice 导出 PDF"><i data-lucide="file-down"></i></button>` : ''}
                ${officeEditable ? `<button type="button" data-detail-office-open="${escapeAttr(item.id)}" title="使用本机 Office 或 LibreOffice 打开编辑"><i data-lucide="file-pen-line"></i></button>` : ''}
                ${url ? `<a href="${escapeAttr(url)}" target="_blank" rel="noopener" title="打开原文件"><i data-lucide="external-link"></i></a>` : ''}
                <button type="button" data-detail-viewer-close aria-label="关闭详情"><i data-lucide="x"></i></button>
            </div>
        </header>`}
        <div class="asset-detail-viewer-body ${type === 'audio' ? 'asset-detail-audio-layout' : ''} ${mediaCanvasMode ? 'asset-detail-media-canvas-layout' : ''} ${showMediaLibrary ? 'asset-detail-media-library-layout' : ''} ${showMediaLibrary && detailMediaCanvasLibraryCollapsed ? 'asset-detail-media-library-collapsed' : ''} ${detailViewerInspectorCollapsed && !showMediaLibrary && !textConsoleMode ? 'asset-detail-inspector-collapsed' : ''} ${textConsoleMode ? `asset-detail-text-console-body ${textInspectorOpen ? 'is-inspector-open' : ''}` : ''}" ${showMediaLibrary ? `style="--media-library-width:${detailMediaCanvasLibraryWidth}px"` : ''}>
            ${textConsoleMode ? `<section class="asset-detail-stage asset-detail-text-console-stage"><div class="asset-detail-stage-content"><div class="asset-detail-text-console-layout">
                ${renderDetailViewerMedia(detailViewerState.source, item, type)}
                ${renderDetailTextConsoleStatus(detailViewerState.source, item)}
                <footer class="asset-detail-console-footer"><span><i class="asset-detail-console-light"></i>${detailViewerState.source === 'prompt' ? '提示词正文' : '原文件正文'} · ${escapeHtml(detailViewerTypeLabel(type))}</span><span>神工坊 · 资产详情</span></footer>
            </div></div></section>` : `<section class="asset-detail-stage ${type === 'audio' ? 'asset-detail-audio-stage' : ''} ${mediaCanvasMode ? 'asset-detail-media-canvas-stage' : ''}">
                ${mediaCanvasMode ? renderDetailMediaCanvas(detailViewerState.source, item) : `
                    <button class="asset-detail-page-nav previous" type="button" data-detail-navigate="-1" ${detailViewerState.index <= 0 ? 'disabled' : ''} aria-label="上一个素材"><i data-lucide="chevron-left"></i></button>
                    <div class="asset-detail-stage-content">${renderDetailViewerMedia(detailViewerState.source, item, type)}</div>
                    <button class="asset-detail-page-nav next" type="button" data-detail-navigate="1" ${detailViewerState.index >= detailViewerState.items.length - 1 ? 'disabled' : ''} aria-label="下一个素材"><i data-lucide="chevron-right"></i></button>
                    ${canZoom ? `<div class="asset-detail-zoom-controls"><button type="button" data-detail-zoom="-1" aria-label="缩小"><i data-lucide="minus"></i></button><button type="button" data-detail-zoom="0">适应</button><button type="button" data-detail-zoom="1" aria-label="放大"><i data-lucide="plus"></i></button></div>` : ''}
                `}
            </section>`}
            ${type === 'audio' ? renderDetailAudioPlaylist(item) : ''}
            ${inspector}
        </div>
    </div>`;
    markAssetFloatingSurface(overlay, {surface:'asset-detail-viewer', content:'.asset-detail-viewer-page', close:closeDetailPreview});
    // 右侧详情栏对齐画布可视区顶部：工具栏高度按真实布局取值，避免窄屏换行后错位。
    if(mediaCanvasMode){
        const toolbarHeight = Math.round(overlay.querySelector('.asset-detail-media-canvas-toolbar')?.getBoundingClientRect().height || 82);
        overlay.style.setProperty('--detail-canvas-toolbar-height', `${toolbarHeight}px`);
    }
    observeDetailTextViewerClose(overlay);
    restoreDetailViewerMediaNodes(overlay,previousMediaNodes);if(restoreCanvasViewportFocus) overlay.querySelector('[data-detail-media-canvas-viewport]')?.focus?.({preventScroll:true});

    overlay.dataset.detailItemId = String(item.id || '');
    if(preservedNameDraft !== null){
        const nextNameInput = overlay.querySelector('[data-detail-name-input]');
        if(nextNameInput) nextNameInput.value = preservedNameDraft;
    }
    if(sameDetailItemRender && previousDetailScrollTops.length){
        // 同一素材重渲染：按捕获顺序恢复 inspector/正文/音频列表滚动，浏览中不自动回顶。
        const detailScrollables = overlay.querySelectorAll('[data-detail-inspector] .asset-detail-inspector-content,.asset-detail-stage-content,.asset-detail-audio-list');
        detailScrollables.forEach((node, index) => {
            const savedTop = previousDetailScrollTops[index];
            if(savedTop > 0) node.scrollTop = savedTop;
        });
    }
    refreshIcons();
    if(type === 'text') initializeDetailTextViewer(overlay);
    if(type === 'audio') initializeDetailAudioWaveform(overlay, item, url);
    if(type === 'video'){ hydrateVideoStoryboardImages(overlay); void hydrateVideoDescriptions(overlay, item); } bindDetailViewerMediaMetaListeners(overlay, type);
    if(type === 'font') initializeDetailFontPreview(overlay, url);
    else clearDetailViewerFontFace();
    if(type === 'lut') initializeDetailLutPreview(overlay, item);
    // 画布节点上的 LUT 预览：节点渲染完再补挂覆盖 canvas（节点重建后 canvas 会丢）。
    if(mediaCanvasMode) hydrateDetailMediaCanvasLut();
    if(mediaCanvasMode && detailMediaCanvasCoverflowVisible){
        const refShell = overlay.querySelector('.asset-detail-media-canvas-shell');
        refShell?.classList.add('gw-coverflow-embedded-host');
        mountDetailReferenceCanvasCoverflow(refShell);
    }
    applyLightboxTransform(overlay);
    if(mediaCanvasMode) requestAnimationFrame(() => {
        const grid = overlay.querySelector?.('[data-detail-media-library-grid]');
        if(grid) grid.scrollTop = Math.max(0,Number(detailViewerState.mediaCanvasLibraryScrollTop || 0));
        observeDetailMediaCanvasViewport();
        positionDetailMediaVideoDock();
    });
    if(type === 'font') requestAnimationFrame(restoreDetailFontListScroll);
    if(type === 'lut') requestAnimationFrame(restoreDetailLutListScroll);
    if(mediaCanvasMode && !detailViewerState.mediaCanvasFitted) requestAnimationFrame(fitDetailMediaCanvas);
}

function toggleDetailInspector(){
    const overlay = document.querySelector('.asset-detail-viewer');
    const body = overlay?.querySelector?.('.asset-detail-viewer-body');
    const inspector = overlay?.querySelector?.('[data-detail-inspector]');
    const button = inspector?.querySelector?.('[data-detail-inspector-toggle]');
    if(!body || !inspector || !button) return;
    const nextCollapsed = !detailViewerInspectorCollapsed; setDetailViewerInspectorCollapsed(nextCollapsed);
    try { localStorage.setItem(ASSET_DETAIL_INSPECTOR_COLLAPSED_KEY, String(detailViewerInspectorCollapsed)); } catch(_) {}
    body.classList.toggle('asset-detail-inspector-collapsed', detailViewerInspectorCollapsed);
    inspector.classList.toggle('is-collapsed', detailViewerInspectorCollapsed);
    button.setAttribute('aria-expanded', String(!detailViewerInspectorCollapsed));
    button.title = detailViewerInspectorCollapsed ? '展开资产详情' : '收起资产详情';
    button.innerHTML = `<i data-lucide="${detailViewerInspectorCollapsed ? 'panel-right-open' : 'panel-right-close'}"></i>`;
    refreshIcons();
    if(detailViewerType(detailViewerState.source, detailViewerState.items[detailViewerState.index] || {}) === 'font'){
        requestAnimationFrame(() => fitDetailFontLineWidth(overlay));
    }
}

function updateDetailViewerPath(item, value='', error='', revealable=false){
    const button = document.querySelector('.asset-detail-viewer [data-detail-file-reveal]');
    const label = button?.querySelector?.('[data-detail-path-value]');
    if(!button || !label) return;
    const fullText = value || error || '位置不可用';
    label.textContent = detailTruncateMiddleText(fullText);
    button.disabled = !revealable;
    button.title = revealable ? fullText : (error || '位置不可用');
    if(value && revealable) item.absolute_path = value; const copyPathBtn = button.parentElement?.querySelector?.('[data-detail-copy-kind="path"]'); if(copyPathBtn && value) copyPathBtn.dataset.detailCopyValue = value;
}

/** file-info 只接受 path，asset_id/url 一律会被后端以「缺少必填参数：path」拒绝。 */
function detailFileInfoParams(source, item={}, knownLibraries=[]){
    const location = detailItemStorageLocation(source, item, knownLibraries);
    const params = new URLSearchParams();
    if(location.absolute){
        params.set('path', location.absolute);
        if(location.rootId) params.set('root_id', location.rootId);
    }
    return params;
}

async function loadDetailViewerFileInfo(){
    if(!detailViewerState.open) return;
    let item = detailViewerFileItem();
    if(!item || item.is_remote) return;
    let location = detailItemStorageLocation(detailViewerState.source, item);
    if(!location.absolute && detailViewerState.source !== 'registry'){
        const candidate = detailMediaCanvasItems().find(value => String(value.id || '') === String(detailViewerState.mediaCanvasActiveId || '')) || item;
        if(candidate && ['image','video'].includes(detailViewerType(detailViewerState.source, candidate))){
            try {
                await ensureDetailReferenceAssetIds([candidate], {silent:true});
                item = detailViewerFileItem();
                location = detailItemStorageLocation(detailViewerState.source, item);
            } catch(_) {}
        }
    }
    const key = detailViewerFileKey(detailViewerState.source, item);
    const cached = detailViewerFileInfoCache.get(key);
    if(cached){
        updateDetailViewerPath(item, cached.path || location.value, cached.error || '', Boolean(cached.path));
        if(detailViewerType(detailViewerState.source, item) === 'model'){
            detailViewerState.modelInfo = cached.model_preview || null;
            detailViewerState.modelInfoLoading = false;
            detailViewerState.modelInfoError = cached.error || '';
            renderDetailViewer();
        }
        return;
    }
    const params = detailFileInfoParams(detailViewerState.source, item);
    if(!params.toString()){
        updateDetailViewerPath(item, location.value === '位置不可用' ? '' : location.value, '位置不可用', false);
        return;
    }
    try {
        const data = await apiJsonResponse(assetManagerApi.getAssetFileInfo(params.toString()));
        detailViewerFileInfoCache.set(key, {...data, path:location.absolute});
        if(detailViewerState.open && detailViewerFileKey(detailViewerState.source, detailViewerFileItem()) === key){
            updateDetailViewerPath(item, location.absolute, '', true);
            if(detailViewerType(detailViewerState.source, item) === 'model'){
                detailViewerState.modelInfo = data.model_preview || null;
                detailViewerState.modelInfoLoading = false;
                detailViewerState.modelInfoError = '';
                renderDetailViewer();
            }
        }
    } catch(err){
        const value = {error:err.message || '完整路径读取失败'};
        detailViewerFileInfoCache.set(key, value);
        if(detailViewerState.open && detailViewerFileKey(detailViewerState.source, detailViewerFileItem()) === key){
            updateDetailViewerPath(item, location.value, '位置不可用', false);
            if(detailViewerType(detailViewerState.source, item) === 'model'){
                detailViewerState.modelInfo = null;
                detailViewerState.modelInfoLoading = false;
                detailViewerState.modelInfoError = value.error;
                renderDetailViewer();
            }
        }
    }
}

export { renderMediaNodeParametricSvg, preloadDetailViewerNeighbors, renderDetailViewerMedia, renderDetailViewerMetaRows, renderDetailModelInspector, renderDetailViewerInspectorContent, renderDetailInspectorHeader, renderDetailViewerInspector, captureDetailViewerMediaNodes, restoreDetailViewerMediaNodes, renderDetailViewer, toggleDetailInspector, updateDetailViewerPath, detailFileInfoParams, loadDetailViewerFileInfo };
