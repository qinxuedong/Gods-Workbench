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
import {workflowSourceId} from './workflow-assets.js';
import {REGISTRY_TAG_RECOMMENDATIONS} from './registry-constants.js';
import {formatStableAssetIdDisplay, registryAssetLinkedBoards} from './registry-filters-board.js';
import {registryModifiedTime, renderRegistryContentLabels} from './registry-filters-folder.js';
import {renderDetailCopyButton} from './registry-filters-group.js';
import {registryCardFormatLabel} from './registry-filters-structure.js';
import {detailMediaCanvasPersistId, detailViewerSourceLabel, detailViewerType, detailViewerUrl, registryCardMetaTagItems, registryImageVersionHistory} from './registry-grid-folder.js';
import {assetPreviewUrl} from './registry-grid-group.js';
import {ASSET_EDITABLE_TEXT_EXTENSIONS, assetFileExtension, detailMetaResolvedMap, detailMetaSettledIds, escapeAttr, escapeHtml, formatMediaDuration, formatVideoSegmentRange} from './registry-helpers.js';
import {detailMediaCanvasSpacePending, detailViewerState, registryDetailPanelCollapsed, registryStatCategory, registryStatus, registryTagEditorAssetId, setDetailMediaCanvasSpaceActiveId, setDetailMediaCanvasSpaceMediaElement, setDetailMediaCanvasSpacePending, setDetailMediaCanvasSpaceSurface, setDetailMediaCanvasSpaceTargetId} from './registry-state-group.js';

function registryCoverflowSourceMediaKind(source, item={}){
    if(workflowSourceId(item)) return '';
    const declaredKind = String(item?.kind || item?.type || item?.media_type || item?.mediaType || '').trim().toLowerCase();
    // A server-declared kind is authoritative. Only records without kind may
    // fall back to extension-based detailViewerType inference.
    if(['image','photo','picture'].includes(declaredKind)) return 'image';
    if(['video','movie','film'].includes(declaredKind)) return 'video';
    const inferred = detailViewerType(source || 'registry', item);
    return ['image','video'].includes(inferred) ? inferred : '';
}
function registrySuggestedTags(items=[]){
    const suggestions = [];
    items.forEach(item => {
        const visual = detailViewerType('registry', item);
        (REGISTRY_TAG_RECOMMENDATIONS[visual] || REGISTRY_TAG_RECOMMENDATIONS[item.kind] || REGISTRY_TAG_RECOMMENDATIONS.other).forEach(tag => suggestions.push(tag));
    });
    return [...new Set(suggestions)].slice(0, 12);
}
function renderRegistryCardMetaTagsHtml(item={}, category=registryStatCategory){
    const tags = registryCardMetaTagItems(item, category);
    if(!tags.length) return '';
    return `<span class="registry-card-meta-tags" data-registry-card-meta-tags>${tags.map(tag => `<span class="registry-card-meta-tag is-${tag.group}" data-registry-meta-tag="${escapeAttr(tag.id)}">${escapeHtml(tag.text)}</span>`).join('')}</span>`;
}
function renderRegistryImageVersionHistory(item={}){
    const versions=registryImageVersionHistory(item);
    if(!versions.length) return '';
    return `<div class="registry-detail-block registry-image-versions"><strong>版本历史</strong>${versions.slice(0,24).map(version=>`<div class="registry-detail-image-version ${version.is_hidden?'is-hidden':''}"><button type="button" data-registry-image-version-open="${escapeAttr(version.id)}" data-asset-id="${escapeAttr(item.id || '')}" title="打开此版本"><span><b>${version.is_original?'原始素材':`V${Number(version.version_number||0)}`}${version.is_hidden?' · 已隐藏':''}</b><small>${escapeHtml(version.created_at ? formatDate(version.created_at) : (version.is_original ? '当前为原始导入文件' : '—'))}</small></span><i data-lucide="chevron-right"></i></button><button type="button" data-registry-image-version-visibility="${escapeAttr(version.id)}" data-version-number="${Number(version.version_number||0)}" data-hidden="${version.is_hidden?'1':'0'}" data-asset-id="${escapeAttr(item.id || '')}" title="${version.is_original?'原始素材不能隐藏':version.is_hidden?'显示此版本':'隐藏此版本'}" aria-label="${version.is_hidden?'显示':'隐藏'}版本 V${Number(version.version_number||0)}" ${version.is_original?'disabled':''}><i data-lucide="${version.is_hidden?'eye-off':'eye'}"></i></button><button type="button" data-registry-image-version-edit="${escapeAttr(version.id)}" data-asset-id="${escapeAttr(item.id || '')}" title="编辑此版本" aria-label="编辑版本 V${Number(version.version_number||0)}"><i data-lucide="pencil"></i></button><button type="button" data-registry-image-version-delete="${escapeAttr(version.id)}" data-version-number="${Number(version.version_number||0)}" data-asset-id="${escapeAttr(item.id || '')}" title="${version.is_original?'原始素材不能删除':'删除此版本'}" aria-label="删除版本 V${Number(version.version_number||0)}" ${version.is_original?'disabled':''}><i data-lucide="trash-2"></i></button></div>`).join('')}</div>`;
}
function registryDetailPanelToggleButton(collapsed=registryDetailPanelCollapsed){
    return `<button class="hw-btn hw-btn-icon registry-detail-toggle" type="button" data-registry-detail-toggle aria-expanded="${!collapsed}" title="${collapsed ? '展开资产详情' : '折叠资产详情'}" aria-label="${collapsed ? '展开资产详情' : '折叠资产详情'}"><i data-lucide="${collapsed ? 'panel-right-open' : 'panel-right-close'}"></i></button>`;
}
function isDetailMetaSettled(item = {}){
    if(item?._detailMetaSettled) return true;
    const id = String(item?.asset_id || item?.id || '').trim();
    return Boolean(id && detailMetaSettledIds.has(id));
}
function detailViewerFileParams(source, item={}){
    const params = new URLSearchParams();
    const assetId = detailMediaCanvasPersistId(item, source);
    if(assetId && !item.is_remote) params.set('asset_id', assetId);
    else {
        const url = detailViewerUrl(source, item);
        if(url) params.set('url', url);
    }
    return params;
}
function detailViewerCanEditText(source, item={}){
    return source !== 'prompt'
        && !item.is_remote
        && ASSET_EDITABLE_TEXT_EXTENSIONS.has(assetFileExtension(item))
        && Boolean(detailMediaCanvasPersistId(item, source));
}
function detailMediaCanvasItems(){
    return (detailViewerState.mediaCanvasItems || []).filter(value => value?.id && ['image','video'].includes(detailViewerType(detailViewerState.source, value)));
}
function detailVideoStoryboardEnabled(){
    return Boolean((registryStatus?.overview?.features || []).find(feature => feature.id === 'video_storyboard')?.enabled);
}
function detailVideoStoryboardAssetId(item={},source=detailViewerState.source){
    return detailMediaCanvasPersistId(item,source);
}
function renderDetailVideoSegments(item={}, source=detailViewerState.source){
    if(detailViewerType(source, item) !== 'video') return '';
    const segments = item.metadata?.video_segments || item.video_segments;
    if(!Array.isArray(segments) || !segments.length) return '';
    const safeId = value => String(value || '').replace(/[^A-Za-z0-9_-]/g,'-') || 'video';
    const panelId = 'asset-video-segments-' + safeId(source) + '-' + safeId(item.asset_id || item.id);
    const fps = Number(item.frame_rate || item.metadata?.frame_rate || 0);
    const rows = segments.map((seg, index) => {
        const range = formatVideoSegmentRange(seg.start_sec, seg.end_sec);
        const tags = Array.isArray(seg.tags) ? seg.tags.join(' · ') : '';
        const lines = Array.isArray(seg.transcript) ? seg.transcript : [];
        const transcriptHtml = lines.map(line => '<div class="asset-detail-transcript-line"><button type="button" data-detail-transcript-seek="' + Number(line.start_sec) + '" data-detail-transcript-video="' + escapeAttr(item.id) + '">[台词] ' + escapeHtml(formatVideoSegmentRange(line.start_sec, line.end_sec)) + ' ' + escapeHtml(line.text || '') + '</button><button type="button" data-detail-transcript-copy="' + escapeAttr(line.text || '') + '" aria-label="复制台词">复制</button></div>').join('');
        return '<div class="asset-video-segment-row" data-video-segment-index="' + index + '"><div class="asset-video-segment-main"><button type="button" class="asset-video-segment-chip" data-video-jump-sec="' + escapeAttr(seg.start_sec) + '" data-video-jump-end="' + escapeAttr(seg.end_sec) + '" data-video-asset-id="' + escapeAttr(item.id) + '" data-video-frame-rate="' + (fps || '') + '" title="点击跳至 ' + escapeAttr(range) + ' 起播"><i data-lucide="play-circle"></i><strong>' + escapeHtml(range) + '</strong>' + (tags ? '<span class="chip-tags">' + escapeHtml(tags) + '</span>' : '') + '</button>' + transcriptHtml + '</div><div class="asset-video-description-cell" data-video-description-cell="' + index + '"><span class="asset-video-description-empty">暂无画面描述</span></div></div>';
    }).join('');
    return '<section id="' + escapeAttr(panelId) + '" class="asset-video-segments-panel" data-floating-surface="' + escapeAttr(panelId) + '" data-floating-kind="popover" data-floating-content="self" data-floating-dismiss="none" data-floating-escape="close-only" data-floating-open-class="is-open" aria-label="场景切片与画面描述" hidden aria-hidden="true"><header class="asset-video-segments-head"><strong>场景切片</strong><div class="asset-video-description-action" data-video-description-action><button class="hw-btn hw-btn-gold hw-btn-sm" type="button" data-video-description-run="' + escapeAttr(item.asset_id || item.id) + '" data-video-description-configured="pending" title="使用已配置的视觉模型生成此视频各镜头的摘要与标签" aria-label="生成画面描述">生成画面描述</button></div></header><div class="asset-video-segments-body"><div class="asset-video-segments-grid">' + rows + '</div></div></section>';
}
function detailMediaCanvasSelectedIds(){
    if(!(detailViewerState.mediaCanvasSelectedIds instanceof Set)){
        detailViewerState.mediaCanvasSelectedIds = new Set(detailViewerState.mediaCanvasSelectedIds || []);
    }
    return detailViewerState.mediaCanvasSelectedIds;
}
function detailMediaCanvasGroups(){
    if(!Array.isArray(detailViewerState.mediaCanvasGroups)) detailViewerState.mediaCanvasGroups = [];
    return detailViewerState.mediaCanvasGroups;
}
function detailMediaCanvasAnnotations(){
    return detailViewerState.mediaCanvasAnnotations || [];
}
function detailMediaCanvasDrawings(){
    if(!Array.isArray(detailViewerState.mediaCanvasDrawings)) detailViewerState.mediaCanvasDrawings = [];
    return detailViewerState.mediaCanvasDrawings;
}
function detailImageVersionSelection(item,versions=[]){
    const explicit=String(item?.image_version_selection || item?.asset_version_id || item?.reference_edit?.asset_version_id || '');
    if(explicit && versions.some(version=>String(version.id)===explicit)) return explicit;
    return String(versions.find(version=>version.is_original || version.id==='original')?.id || 'original');
}
function detailViewerVideo(videoId=''){
    const id = videoId || detailViewerState.mediaCanvasActiveId || '';
    const nodeVideo = id ? document.querySelector(`.asset-detail-viewer [data-detail-media-canvas-node="${CSS.escape(id)}"] video.asset-detail-player`) : null;
    return nodeVideo
        || document.querySelector('.asset-detail-viewer .asset-detail-media-node.is-active video.asset-detail-player')
        || document.querySelector('.asset-detail-viewer .asset-lightbox-video.asset-detail-player');
}
function beginDetailSpacePress(surface,targetId='',mediaElement=null,activeId=''){
    if(detailMediaCanvasSpacePending) return false;
    setDetailMediaCanvasSpacePending(true);
    setDetailMediaCanvasSpaceSurface(surface);
    setDetailMediaCanvasSpaceTargetId(String(targetId || ''));
    setDetailMediaCanvasSpaceActiveId(String(activeId || ''));
    setDetailMediaCanvasSpaceMediaElement(mediaElement);
    return true;
}
function renderRegistryStandardCardBodyInner(item={}, sourceBadge=''){
    const name = item.name || 'asset';
    const format = registryCardFormatLabel(item);
    const metaTags = renderRegistryCardMetaTagsHtml(item);
    return `<div class="registry-card-title-row"><div class="asset-card-name" data-registry-card-name title="${escapeAttr(name)}">${escapeHtml(name)}</div><span class="registry-card-format-inline" data-registry-card-format-inline aria-label="文件格式 ${escapeAttr(format)}">· ${escapeHtml(format)}</span></div>`
        + `<div class="registry-card-caption">${metaTags}${sourceBadge}</div>`;
}
function renderRegistryEditableTags(item={}, context='side'){
    const tags = Array.isArray(item.tags) ? item.tags : [];
    const editing = registryTagEditorAssetId === item.id;
    const suggestions = registrySuggestedTags([item]).slice(0, 6);
    return `<div class="registry-detail-block registry-editable-tags"><div class="registry-detail-heading"><strong>标签</strong><button type="button" data-registry-tag-editor="${escapeAttr(item.id || '')}" title="添加标签"><i data-lucide="plus"></i></button></div>
        <div class="registry-tag-chip-list">${tags.map(tag => `<span class="registry-tag-chip"><em>${escapeHtml(tag.name || tag.tag || String(tag))}</em>${tag.id ? `<button type="button" data-registry-tag-delete="${escapeAttr(tag.id)}" data-asset-id="${escapeAttr(item.id || '')}" title="删除标签 ${escapeAttr(tag.name || '')}" aria-label="删除标签 ${escapeAttr(tag.name || '')}"><i data-lucide="x"></i></button>` : ''}</span>`).join('') || '<span class="registry-tag-empty">暂无标签</span>'}</div>
        ${editing ? `<div class="registry-detail-tag-presets">${suggestions.map(tag => `<button type="button" data-registry-tag-preset="${escapeAttr(tag)}" data-asset-id="${escapeAttr(item.id || '')}">${escapeHtml(tag)}</button>`).join('')}</div><div class="registry-inline-tag-editor"><input id="registryTagInput-${escapeAttr(context)}" type="text" placeholder="输入标签，多个用逗号分隔" maxlength="500" data-registry-tag-input="${escapeAttr(item.id || '')}"><button class="hw-btn hw-btn-gold" type="button" data-registry-tag-save="${escapeAttr(item.id || '')}" data-tag-context="${escapeAttr(context)}"><i data-lucide="check"></i><span>添加</span></button><button class="hw-btn" type="button" data-registry-tag-editor=""><span>取消</span></button></div>` : ''}
    </div>${renderRegistryContentLabels(item, context)}`;
}
function resolveDetailMetaMetrics(item = {}){
    const id = String(item?.asset_id || item?.id || '').trim();
    const cached = id ? detailMetaResolvedMap.get(id) : null;
    return {
        width: Number(item?.width || item?.metadata?.width || cached?.width || 0),
        height: Number(item?.height || item?.metadata?.height || cached?.height || 0),
        frameRate: Number(item?.frame_rate || item?.metadata?.frame_rate || cached?.frameRate || 0),
        duration: Number(item?.duration || item?.metadata?.duration || cached?.duration || 0),
        settled: isDetailMetaSettled(item),
    };
}
function detailVideoStoryboardUrl(item={},source=detailViewerState.source){
    const assetId=detailVideoStoryboardAssetId(item,source);
    if(!assetId) return '';
    // 【修复问题1】九宫格预览同样使用按资产的 updated_at/indexed_at 版本，不再依赖全局 cache-bust
    const version=Number(item.updated_at || item.indexed_at || 0);
    return `/api/asset-registry/assets/${encodeURIComponent(assetId)}/video/storyboard?v=${encodeURIComponent(version)}`;
}
function detailMediaCanvasGroup(id){
    return detailMediaCanvasGroups().find(group => group.id === id) || null;
}
function detailMediaCanvasGroupForMember(id){
    return detailMediaCanvasGroups().find(group => (group.memberIds || []).includes(id)) || null;
}
function detailMediaCanvasRawObjectIds(){
    return [
        ...detailMediaCanvasItems().map(item => item.id),
        ...detailMediaCanvasAnnotations().map(note => note.id),
        ...detailMediaCanvasDrawings().map(drawing => drawing.id),
    ];
}
function detailMediaCanvasObjectIds(){
    const groupedIds = new Set(detailMediaCanvasGroups().flatMap(group => group.memberIds || []));
    const directlySelectableIds = [
        ...detailMediaCanvasItems().map(item => item.id),
        ...detailMediaCanvasAnnotations().map(note => note.id),
    ];
    return [...detailMediaCanvasGroups().map(group => group.id), ...directlySelectableIds.filter(id => !groupedIds.has(id))];
}
function detailActiveImageItem(){
    const activeId=detailViewerState.mediaCanvasActiveId;
    return detailMediaCanvasItems().find(item=>item.id===activeId) || detailViewerState.items?.[detailViewerState.index] || null;
}
function isDetailMediaCanvasMode(type=null){
    if(!detailViewerState.open) return false;
    const resolvedType = type || detailViewerType(detailViewerState.source, detailViewerState.items[detailViewerState.index] || {});
    return ['image','video'].includes(resolvedType) && (
        Boolean(detailViewerState.referenceCanvasMode)
        || Boolean(detailViewerState.referenceCanvasId)
        || Boolean(detailViewerState.mediaCanvasLibraryVisible)
        || detailMediaCanvasItems().length > 1
    );
}
function detailViewerVideoItem(videoId=''){
    const id = videoId || detailViewerState.mediaCanvasActiveId || '';
    return detailMediaCanvasItems().find(item => item.id === id) || detailViewerState.items[detailViewerState.index] || {};
}
function renderDetailUnsupportedCardHtml(source, item={}){
    const ext = assetFileExtension(item);
    const extBadge = ext ? `.${ext.toUpperCase()}` : '';
    const title = extBadge ? `暂不支持预览 ${extBadge} 格式` : '暂不支持预览该格式';
    const sizeText = typeof formatFileSize === 'function' ? formatFileSize(item.size || 0) : `${Number(item.size || 0)} B`;
    const pathText = String(item.relative_path || item.relativePath || item.path || item.name || '未知路径');
    const url = typeof detailViewerUrl === 'function' ? detailViewerUrl(source, item) : String(item.url || '');
    const canReveal = !item.is_remote && typeof detailViewerFileParams === 'function' && detailViewerFileParams(source, item).toString().length > 0;
    return `<div class="asset-detail-unsupported-card" data-detail-unsupported-card data-unsupported-ext="${escapeAttr(ext || 'unknown')}">
        <div class="asset-detail-unsupported-icon" aria-hidden="true"><i data-lucide="file-question"></i></div>
        <h3 class="asset-detail-unsupported-title">${escapeHtml(title)}</h3>
        <div class="asset-detail-unsupported-meta">
            <div class="asset-detail-unsupported-meta-row"><span>文件名称</span><strong title="${escapeAttr(item.name || '')}">${escapeHtml(item.name || '未命名素材')}</strong></div>
            <div class="asset-detail-unsupported-meta-row"><span>文件大小</span><strong>${escapeHtml(sizeText)}</strong></div>
            <div class="asset-detail-unsupported-meta-row"><span>文件路径</span><strong title="${escapeAttr(pathText)}">${escapeHtml(pathText)}</strong></div>
        </div>
        <div class="asset-detail-unsupported-actions">
            ${url ? `<a class="hw-btn" href="${escapeAttr(url)}" target="_blank" rel="noopener" download="${escapeAttr(item.name || '')}" data-detail-unsupported-download><i data-lucide="download"></i><span>打开 / 下载原文件</span></a>` : ''}
            ${canReveal ? `<button class="hw-btn" type="button" data-detail-file-reveal><i data-lucide="folder-search"></i><span>定位文件</span></button>` : ''}
        </div>
    </div>`;
}
function renderDetailVideoStoryboardPanel(item={},source=detailViewerState.source){
    if(detailViewerType(source,item)!=='video') return '';
    const assetId=detailVideoStoryboardAssetId(item,source);
    const url=detailVideoStoryboardUrl(item,source);
    if(!assetId || !url) return '';
    const version=String(Number(item.updated_at || item.indexed_at || 0) || '');
    const mediaUrl=detailViewerUrl(source,item) || `/api/asset-registry/assets/${encodeURIComponent(assetId)}/media`;
    const posterUrl=assetPreviewUrl(mediaUrl,512,{...item,id:assetId}) || mediaUrl;
    return `<section class="asset-video-storyboard-panel" aria-label="视频九宫格缩略图">
        <button type="button" data-detail-video-storyboard-open="${escapeAttr(assetId)}" data-storyboard-url="${escapeAttr(url)}" data-storyboard-version="${escapeAttr(version)}" aria-label="正在读取视频九宫格" aria-busy="true" title="正在读取九宫格">
            <div class="asset-video-storyboard-slot" data-storyboard-image="${escapeAttr(assetId)}" data-storyboard-version="${escapeAttr(version)}" data-storyboard-state="checking">
                ${posterUrl ? `<img class="asset-video-storyboard-cover" data-storyboard-cover src="${escapeAttr(posterUrl)}" alt="${escapeAttr(item.name || '视频封面')}" loading="lazy" decoding="async">` : `<span class="asset-video-storyboard-cover asset-video-storyboard-placeholder" data-storyboard-cover>视频封面暂不可用</span>`}
                <img class="asset-video-storyboard-grid" data-storyboard-grid alt="视频九宫格" loading="lazy" decoding="async" hidden>
                <span class="asset-video-storyboard-status" data-storyboard-status role="status" aria-live="polite">正在读取九宫格…</span>
            </div>
        </button>
    </section>`;
}
function renderDetailVideoSummary(item={},source=detailViewerState.source){
    if(detailViewerType(source,item)!=='video') return '';
    const assetId=detailVideoStoryboardAssetId(item,source);
    const metrics=typeof resolveDetailMetaMetrics === 'function'
        ? resolveDetailMetaMetrics(item)
        : {
            width: Number(item.width || item.metadata?.width || 0),
            height: Number(item.height || item.metadata?.height || 0),
            frameRate: Number(item.frame_rate || item.metadata?.frame_rate || 0),
            duration: Number(item.duration || item.metadata?.duration || 0),
            settled: Boolean(item._detailMetaSettled),
        };
    const {width, height, frameRate, duration, settled}=metrics;
    const versions=Array.isArray(item.versions) ? item.versions : [];
    const versionNum=Math.max(1, Number(item.version_count || versions.length || item.version || 1));
    const versionLabel='v' + String(Number.isFinite(versionNum) ? Math.floor(versionNum) : 1).padStart(3, '0');
    const linkedBoardCount=registryAssetLinkedBoards(item).length;
    const segments = item.metadata?.video_segments || item.video_segments;
    const hasSegments = Array.isArray(segments) && segments.length > 0;
    const safeId = value => String(value || '').replace(/[^A-Za-z0-9_-]/g,'-') || 'video';
    const segmentsPopoverId = hasSegments ? 'asset-video-segments-' + safeId(source) + '-' + safeId(item.asset_id || item.id) : '';

    const formatId = typeof formatStableAssetIdDisplay === 'function'
        ? formatStableAssetIdDisplay
        : (val, maxLen = 24) => {
            const text = String(val || '').trim();
            if(!text) return '未关联';
            if(text.length <= maxLen) return text;
            const headLen = Math.max(6, Math.floor((maxLen - 1) * 0.45));
            const tailLen = Math.max(6, maxLen - 1 - headLen);
            return text.slice(0, headLen) + '…' + text.slice(-tailLen);
        };
    const displayAssetId = assetId ? formatId(assetId) : '未关联';
    const copyIdButton = assetId && typeof renderDetailCopyButton === 'function'
        ? renderDetailCopyButton('id', assetId)
        : '';
    const resolutionText = width && height ? width + ' × ' + height : (settled ? '—' : '读取中');
    const frameRateText = frameRate ? (Number.isInteger(frameRate) ? frameRate : frameRate.toFixed(2)) + ' fps' : (settled ? '—' : '读取中');
    const durationText = Number.isFinite(duration) && duration > 0 && typeof formatMediaDuration === 'function'
        ? formatMediaDuration(duration)
        : (settled ? '—' : '读取中');

    // 回退记录更新时间；确无数据时显示「—」，不再出现「未知」。
    const updated=registryModifiedTime(item) || item.updated_at || item.canvas_updated_at || 0;
    const modified=['修改时间',updated ? formatDate(updated) : '—'];
    const values=[
        ['稳定 ID',displayAssetId,assetId,'asset_id',copyIdButton],
        ['格式',assetFileExtension(item).toUpperCase() || 'VIDEO'],
        ['大小',formatFileSize(item.size ?? item.size_bytes ?? 0)],
        ['关联库',String(linkedBoardCount)],
        ['当前版本',versionLabel],
        ['分辨率',resolutionText,resolutionText,'resolution'],
        ['帧率',frameRateText,frameRateText,'frame_rate'],
        ['时长',durationText,durationText,'duration'],
        ['素材来源',detailViewerSourceLabel(source,item)],
    ];
    if(!hasSegments) values.push(modified);
    const cells=values.map(([label,value,title='',field='',extraHtml=''])=>{
        const fieldAttrs = field ? ' data-detail-meta-field="' + escapeAttr(field) + '" data-detail-meta-asset-id="' + escapeAttr(assetId) + '"' : '';
        if(extraHtml){
            return '<div style="flex:1 1 100%;min-width:0;"><dt>' + escapeHtml(label) + '</dt><dd title="' + escapeAttr(title || value) + '" style="display:flex;align-items:center;justify-content:space-between;gap:6px;"><span' + fieldAttrs + ' style="overflow:hidden;text-overflow:ellipsis;white-space:nowrap;">' + escapeHtml(value) + '</span>' + extraHtml + '</dd></div>';
        }
        return '<div><dt>' + escapeHtml(label) + '</dt><dd' + fieldAttrs + ' title="' + escapeAttr(title || value) + '">' + escapeHtml(value) + '</dd></div>';
    }).join('');
    const footer=hasSegments
        ? '<div class="asset-video-summary-footer"><button id="' + escapeAttr(segmentsPopoverId + '-toggle') + '" type="button" class="asset-video-segments-toggle" data-video-segments-toggle aria-controls="' + escapeAttr(segmentsPopoverId) + '" aria-haspopup="true" aria-expanded="false">场景切片 (' + segments.length + ')</button><dl class="asset-video-summary-modified"><div><dt>修改时间</dt><dd title="' + escapeAttr(modified[1]) + '">' + escapeHtml(modified[1]) + '</dd></div></dl></div>'
        : '';
    return '<div class="asset-video-summary" data-detail-unified-meta="1"><dl class="asset-video-summary-grid">' + cells + '</dl>' + footer + '</div>';
}
function detailMediaCanvasSelectionObjectId(id){
    return detailMediaCanvasGroup(id)?.id || detailMediaCanvasGroupForMember(id)?.id || id;
}
function detailImageVersionAssetId(item=detailActiveImageItem()){
    return item && detailViewerType(detailViewerState.source,item)==='image' ? detailMediaCanvasPersistId(item) : '';
}
function detailMediaCanvasExpandedObjectIds(ids=[]){
    const expanded = [];
    ids.forEach(id => {
        const group = detailMediaCanvasGroup(id);
        (group ? group.memberIds || [] : [id]).forEach(memberId => {
            if(detailMediaCanvasRawObjectIds().includes(memberId) && !expanded.includes(memberId)) expanded.push(memberId);
        });
    });
    return expanded;
}
function detailMediaCanvasSelectionOrder(){
    const validIds = new Set(detailMediaCanvasObjectIds());
    const selected = detailMediaCanvasSelectedIds();
    const normalizedSelected = new Set();
    selected.forEach(id => {
        const objectId = detailMediaCanvasSelectionObjectId(id);
        if(validIds.has(objectId)) normalizedSelected.add(objectId);
    });
    const order = [];
    (detailViewerState.mediaCanvasSelectionOrder || []).forEach(id => {
        const objectId = detailMediaCanvasSelectionObjectId(id);
        if(normalizedSelected.has(objectId) && !order.includes(objectId)) order.push(objectId);
    });
    normalizedSelected.forEach(id => { if(!order.includes(id)) order.push(id); });
    detailViewerState.mediaCanvasSelectedIds = normalizedSelected;
    detailViewerState.mediaCanvasSelectionOrder = order;
    return order;
}

export { beginDetailSpacePress, detailActiveImageItem, detailImageVersionAssetId, detailImageVersionSelection };
export { detailMediaCanvasAnnotations, detailMediaCanvasDrawings, detailMediaCanvasExpandedObjectIds };
export { detailMediaCanvasGroup, detailMediaCanvasGroupForMember, detailMediaCanvasGroups, detailMediaCanvasItems };
export { detailMediaCanvasObjectIds, detailMediaCanvasRawObjectIds, detailMediaCanvasSelectedIds };
export { detailMediaCanvasSelectionObjectId, detailMediaCanvasSelectionOrder, detailVideoStoryboardEnabled };
export { detailViewerCanEditText, detailViewerFileParams, detailViewerVideo, detailViewerVideoItem };
export { isDetailMediaCanvasMode, isDetailMetaSettled, registryCoverflowSourceMediaKind };
export { registryDetailPanelToggleButton, registrySuggestedTags, renderDetailUnsupportedCardHtml };
export { renderDetailVideoSegments, renderDetailVideoStoryboardPanel, renderDetailVideoSummary };
export { renderRegistryCardMetaTagsHtml, renderRegistryEditableTags, renderRegistryImageVersionHistory };
export { renderRegistryStandardCardBodyInner, resolveDetailMetaMetrics };
