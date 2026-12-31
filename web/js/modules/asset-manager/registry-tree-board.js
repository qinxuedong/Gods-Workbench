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
import {renderRegistryCardMetaTagsHtml, renderRegistryStandardCardBodyInner} from './detail-drawer.js';
import {REGISTRY_CARD_SIZE, REGISTRY_VIRTUAL_GAP, SYSTEM_BOARD_RACK_TABS} from './registry-constants.js';
import {registrySourceNames} from './registry-filters-folder.js';
import {isRegistryAssetDeleting, registryGroupHeaderMarkup} from './registry-filters-group.js';
import {findMatchedVideoSegment, registryVisualType} from './registry-filters-query.js';
import {gwAssetTreeSnapshot, registryGroupedSections, registryProjectedAssetItems} from './registry-filters-rack.js';
import {assetThumb} from './registry-filters-source.js';
import {registryCardFormatLabel} from './registry-filters-structure.js';
import {registryAssetTypeLabel, registryVirtualizationEnabled, renderRegistryRecycleButton} from './registry-filters.js';
import {registryMediaAspectStyle, registryVirtualCardHeight, registryVirtualRange} from './registry-grid-folder.js';
import {registryGroupIsCollapsed} from './registry-grid-group.js';
import {ensureMediaPreviewPlayer} from './registry-grid-structure.js';
import {deferRegistryPreviewThumb, registryCardMetaTagsSignature, registryPreviewRecordVersion, registryVirtualHeightCacheKey, registryVirtualStateKey} from './registry-grid.js';
import {escapeAttr, escapeHtml, formatMediaDuration, formatVideoSegmentRange, registryRootFolders, registryVirtualHeightCache} from './registry-helpers.js';
import {assetBoardById, root} from './registry-session.js';
import {activeLocalUploadClassFilter, activeLocalUploadFolder, registryNavFolder, registryRootId, selectedRegistryAssetId} from './registry-state-group.js';
import {activeTab, boardReferenceCanvasSelection, boardSourceSelection, registryAspect, registryQuery, registrySelectedIds, registrySimple, registryVisibilityValidationPending, registryWarmCacheVisible, savedScrollPositions} from './registry-state-structure.js';
import {assetTreeTab, boardHiddenFolders, localUploadTree, registryCardSize, registryLayout, registryLoading, registryVirtualHeightCacheMode, setRegistryVirtualHeightCacheMode, setRegistryVirtualState} from './registry-state.js';
import {renderAssetTreeMineTree} from './registry-tree-group.js';
import {registryRootIsOffline, renderRegistryGroupStructureCard, renderRegistryList, renderRegistryVersionStructureCard} from './registry-tree-structure.js';
import {renderAssetTreeSystemTree} from './registry-tree.js';

function registryCardSourceBadge(item={}, board=null){
    const names = registrySourceNames(item);
    const multi = names.length > 1;
    const collectSources = Array.isArray(item.metadata?.collect_sources) ? item.metadata.collect_sources : [];
    const urlSource = String(collectSources[0]?.url || '').trim();
    const root = String(item.storage_root_id || '');
    const offline = registryRootIsOffline(item);
    let foreign = false;
    let icon = 'database';
    let title = names.join(' · ') + (offline ? ' · 离线' : '');
    if(board?.sourceBoard){
        foreign = Boolean(root) && root !== String(board.rootId);
    } else if(board?.system === false){
        const visibleSources = (board.sources || []).filter(source => !source.hidden).map(source => String(source.id));
        const selected = String(boardSourceSelection[board.id] || '');
        if(root){
            foreign = selected ? root !== selected : Boolean(visibleSources.length && !visibleSources.includes(root));
        } else {
            foreign = Boolean(board.automaticHidden);
        }
    } else {
        const scopeRoot = String(registryNavFolder.rootId || registryRootId || '');
        foreign = Boolean(scopeRoot) && Boolean(root) && root !== scopeRoot;
    }
    if(!multi && !urlSource && !foreign) return '';
    if(urlSource){
        icon = 'link';
        title = urlSource;
    }
    return `<span class="registry-card-source" title="${escapeAttr(title)}"><i data-lucide="${icon}"></i></span>`;
}
function localUploadFolderExists(path=''){
    const target = String(path || '');
    let found = !target;
    function walk(node){
        if(!node || found) return;
        if(String(node.path || '') === target){ found = true; return; }
        (node.children || []).forEach(walk);
    }
    walk(localUploadTree);
    return found;
}
function localUploadFolderContainsActive(folder){
    if(!folder) return false;
    if(activeLocalUploadClassFilter) return false;
    if(String(folder.path || '') === activeLocalUploadFolder) return true;
    return (folder.children || []).some(child => localUploadFolderContainsActive(child));
}
function customBoardFolderIsHidden(boardId, folderPath=''){
    const folder = String(folderPath || '').replace(/\\/g, '/').replace(/^\/+|\/+$/g, '');
    if(!folder) return false;
    return (boardHiddenFolders[boardId] || []).some(hidden => folder === hidden || folder.startsWith(`${hidden}/`));
}
function customBoardFolderRootIds(board, items=[]){
    if(!board) return [];
    const selected = board.sourceBoard ? String(board.rootId || '') : String(boardSourceSelection[board.id] || '');
    if(selected && selected !== '__automatic__') return [selected];
    const ids = new Set();
    if(!board.sourceBoard) (board.sources || []).filter(source => !source.hidden).forEach(source => ids.add(String(source.id || '')));
    (items || []).forEach(item => ids.add(String(item.storage_root_id || '')));
    return [...ids].filter(Boolean);
}
function customBoardFolderParentPaths(nodes=[]){
    return nodes.flatMap(node => node.children.length ? [node.path, ...customBoardFolderParentPaths(node.children)] : []);
}
function notifyShellTreeSnapshot(){
    // 每次渲染后同步外壳（推送快照；持久化改由用户点击分发时落盘，见 saveAssetTreeState）。
    if(!document.documentElement.classList.contains('vault-shell-embedded')) return;
    try { window.parent?.GWAssetTreeHost?.onTreeSnapshot?.(gwAssetTreeSnapshot()); } catch(_) {}
}
function systemBoardRackActive(){
    return SYSTEM_BOARD_RACK_TABS.includes(String(activeTab || ''));
}
function boardSourceLeafFolderName(pathValue){
    const raw = String(pathValue || '').trim().replace(/[\\/]+$/, '');
    if(!raw || /^[A-Za-z]:$/.test(raw)) return '';
    const parts = raw.split(/[\\/]+/).filter(Boolean);
    const leaf = parts[parts.length - 1] || '';
    return /^[A-Za-z]:$/.test(leaf) ? '' : leaf;
}
function renderLocalUploadFolderBranch(folder, depth=0){
    if(!folder) return '';
    const path = String(folder.path || '');
    const children = Array.isArray(folder.children) ? folder.children : [];
    const active = !activeLocalUploadClassFilter && path === activeLocalUploadFolder;
    const contains = !active && children.some(child => localUploadFolderContainsActive(child));
    const isPath = active || contains;
    const hasChildren = children.length > 0;
    return `<div class="asset-tree-node ${active ? 'is-selected' : ''} ${isPath ? 'is-path' : 'is-path-dim'}" style="--tree-depth:${Math.min(depth, 8)}" role="treeitem" aria-selected="${active}" aria-expanded="${hasChildren}" aria-level="${depth + 1}">
        <button class="asset-tree-row" type="button" data-localup-folder="${escapeAttr(path)}" aria-label="${escapeAttr(folder.name || '文件夹')}">
            <span class="asset-tree-twisty">${hasChildren ? '<i data-lucide="chevron-down"></i>' : ''}</span>
            <span class="asset-tree-dot"></span>
            <i class="asset-tree-icon" data-lucide="${active ? 'folder-open' : (depth ? 'folder' : 'upload-cloud')}"></i>
            <span class="asset-tree-name" title="${escapeAttr(folder.name || '文件夹')}">${escapeHtml(folder.name || '文件夹')}</span>
            <span class="asset-tree-count">${Number(folder.count || 0)}</span>
        </button>
        ${hasChildren ? `<div role="group">${children.map(child => renderLocalUploadFolderBranch(child, depth + 1)).join('')}</div>` : ''}
    </div>`;
}
function customBoardCachedFolderEntries(board, items=[]){
    return customBoardFolderRootIds(board, items).flatMap(rootId => registryRootFolders.get(rootId) || []);
}
function renderRegistryCard(item, index=0){
    if(item?.__registry_asset_structure){
        return item.__registry_asset_structure.structure_type === 'group'
            ? renderRegistryGroupStructureCard(item, index)
            : renderRegistryVersionStructureCard(item, index);
    }
    const selected = registrySelectedIds.has(item.id);
    const name = item.name || 'asset';
    const format = registryCardFormatLabel(item);
    const referenceCanvasId = boardReferenceCanvasSelection[activeTab] || '';
    const mediaAspectStyle = registryMediaAspectStyle(item);
    const transcriptMatch = item.transcript_search_match; const matchedSegment = transcriptMatch || (item.kind === 'video' ? findMatchedVideoSegment(item, registryQuery) : null);
    if (item.kind === 'video' && typeof window !== 'undefined' && !(window.GW?.bridges?.MediaPreviewPlayer || window.MediaPreviewPlayer)) {
        ensureMediaPreviewPlayer();
    }
    const fps = Number(item.frame_rate || item.metadata?.frame_rate || 0);
    const segmentBadge = matchedSegment ? `<span class="registry-card-segment-badge" data-video-jump-sec="${matchedSegment.start_sec}" data-video-jump-end="${matchedSegment.end_sec}" data-video-asset-id="${escapeAttr(item.id)}" data-video-frame-rate="${fps || ''}" title="命中片段：${escapeAttr(formatVideoSegmentRange(matchedSegment.start_sec, matchedSegment.end_sec))} ${escapeAttr(transcriptMatch?.text || (Array.isArray(matchedSegment.tags)?matchedSegment.tags.join(' · '):''))}"><i data-lucide="play-circle"></i><strong>${transcriptMatch ? '[台词] ' : ''}${escapeHtml(formatVideoSegmentRange(matchedSegment.start_sec, matchedSegment.end_sec))}</strong>${transcriptMatch ? `<span>${escapeHtml(transcriptMatch.text || '')}</span>` : ''}</span>` : '';

    // 方形模式（square）与简洁模式（simple）保留既有独立格式角标。
    const formatBadge = (registryAspect === 'square' || registrySimple)
        ? `<span class="registry-card-format" aria-label="文件格式 ${escapeAttr(format)}">${escapeHtml(format)}</span>`
        : '';
    const cardBody = registryAspect === 'square'
        ? `<div class="asset-card-body">
            <div class="registry-card-caption"><div class="asset-card-name" data-registry-card-name title="${escapeAttr(name)}">${escapeHtml(name)}</div><span class="registry-card-measure">${escapeHtml(item.kind === 'video' ? formatMediaDuration(item.duration || item.metadata?.duration) : formatFileSize(item.size || 0))}</span></div>
            <div class="asset-card-meta"><span>${escapeHtml(registryAssetTypeLabel(item))}</span><span>${escapeHtml(formatDate(item.created_at))}</span></div>
            <div class="registry-card-source" title="${escapeAttr(registrySourceNames(item).join(' · '))}"><i data-lucide="${registrySourceNames(item).length > 1 ? 'database-zap' : 'database'}"></i><span>${escapeHtml(registrySourceNames(item).join(' · '))}${registryRootIsOffline(item) ? ' · 离线' : ''}</span>${registrySourceNames(item).length > 1 ? `<em>${registrySourceNames(item).length} 库</em>` : ''}</div>
        </div>`
        : `<div class="asset-card-body">${renderRegistryStandardCardBodyInner(
            item,
            registryCardSourceBadge(item, assetBoardById(activeTab))
        )}</div>`;
    return `<article class="asset-card registry-card asset-type-${registryVisualType(item)} ${item.id === selectedRegistryAssetId ? 'active' : ''} ${selected ? 'selected' : ''}${typeof isRegistryAssetDeleting === 'function' && isRegistryAssetDeleting(item.id) ? ' is-deleting' : ''}" data-registry-card="${escapeAttr(item.id)}" draggable="true" data-registry-drag="${escapeAttr(item.id)}" data-registry-preview-version="${typeof registryPreviewRecordVersion === 'function' ? escapeAttr(registryPreviewRecordVersion(item)) : ''}" ${referenceCanvasId ? `data-reference-canvas-open="${escapeAttr(referenceCanvasId)}"` : ''} tabindex="0" role="button" aria-label="查看资产 ${escapeAttr(name)}">
        <input class="asset-card-check" type="checkbox" aria-label="选择 ${escapeAttr(name)}" data-registry-check="${escapeAttr(item.id)}" ${selected ? 'checked' : ''}>
        ${formatBadge}
        ${renderRegistryRecycleButton(item)}
        <div class="asset-thumb"${mediaAspectStyle ? ` style="${mediaAspectStyle}"` : ''}>${deferRegistryPreviewThumb(assetThumb(item))}${segmentBadge}<span class="registry-card-selection-overlay" aria-hidden="true"></span></div>
        ${cardBody}
    </article>`;
}
function syncRegistryStandardCardInPlace(card, item){
    let layoutChanged = false;
    let iconsChanged = false;
    if(!card || card.classList.contains('registry-list-row') || card.classList.contains('registry-structure-card') || registryAspect !== 'original'){
        return {layoutChanged, iconsChanged};
    }
    const inlineFormatNode = card.querySelector('[data-registry-card-format-inline]');
    if(inlineFormatNode){
        const format = registryCardFormatLabel(item);
        const nextFormatText = `· ${format}`;
        if(inlineFormatNode.textContent !== nextFormatText) inlineFormatNode.textContent = nextFormatText;
        inlineFormatNode.setAttribute('aria-label', `文件格式 ${format}`);
    }
    const captionNode = card.querySelector('.registry-card-caption');
    if(captionNode){
        const hadTags = Boolean(captionNode.querySelector('[data-registry-card-meta-tags]'));
        const nextCaptionHtml = `${renderRegistryCardMetaTagsHtml(item)}${registryCardSourceBadge(item, assetBoardById(activeTab))}`;
        if(captionNode.innerHTML !== nextCaptionHtml){
            captionNode.innerHTML = nextCaptionHtml;
            const hasTags = Boolean(captionNode.querySelector('[data-registry-card-meta-tags]'));
            if(hadTags !== hasTags) layoutChanged = true;
            if(nextCaptionHtml.includes('data-lucide=')) iconsChanged = true;
        }
    }
    return {layoutChanged, iconsChanged};
}
function registryVirtualMeasureCardHeights(items=[], options){
    const {contentWidth=0, cardWidth=0, cols=1, columnGap=REGISTRY_VIRTUAL_GAP, rowGap=REGISTRY_VIRTUAL_GAP, rowHeight=8, cacheMode=''} = options || {};
    if(!items.length || typeof document === 'undefined' || !document.body || typeof renderRegistryCard !== 'function') return;
    const missing = items.filter((item,index) => !registryVirtualHeightCache.has(registryVirtualHeightCacheKey(item,index,cacheMode)));
    if(!missing.length) return;
    const missingById = new Map(missing.map((item,index) => [String(item?.id || index), {item,index}]));
    const host = document.createElement('div');
    host.style.cssText = `position:fixed;left:-100000px;top:0;width:${contentWidth}px;visibility:hidden;pointer-events:none;contain:layout style`;
    const content = document.createElement('section');
    content.className = `asset-panel asset-content registry-content registry-layout-grid registry-aspect-${registryAspect} ${registrySimple ? 'registry-simple' : ''}`;
    content.style.cssText = `width:${contentWidth}px;--registry-card-size:${cardWidth}px`;
    const grid = document.createElement('div');
    grid.className = 'asset-grid registry-grid';
    grid.style.gridTemplateColumns = `repeat(${cols}, minmax(0px, 1fr))`;
    grid.style.gridAutoRows = `${rowHeight}px`;
    grid.style.columnGap = `${columnGap}px`;
    grid.style.rowGap = `${rowGap}px`;
    grid.innerHTML = missing.map(renderRegistryCard).join('');
    content.appendChild(grid);
    host.appendChild(content);
    document.body.appendChild(host);
    grid.querySelectorAll(':scope > .registry-card[data-registry-card]').forEach(card => {
        const id = String(card.dataset.registryCard || '');
        const entry = missingById.get(id);
        const height = Number(card.getBoundingClientRect().height || 0);
        if(entry && height > 0) registryVirtualHeightCache.set(registryVirtualHeightCacheKey(entry.item,entry.index,cacheMode), height);
    });
    host.remove();
}
function registryVirtualCardMarkup(item, index, layout){
    const markup = renderRegistryCard(item, index).trim();
    const position = layout.itemLayouts[index] || {left:0, top:0, width:layout.cardWidth};
    const end = markup.indexOf('>');
    if(end < 0) return markup;
    const style = `--registry-virtual-left:${position.left.toFixed(2)}px;--registry-virtual-top:${position.top.toFixed(2)}px;--registry-virtual-width:${position.width.toFixed(2)}px`;
    return `${markup.slice(0, end)} style="${style}"${markup.slice(end)}`;
}
function renderLocalUploadFolderPanel(){
    const tree = localUploadTree || {id:'__root__', path:'', name:'根目录', count:0, children:[]};
    const canRename = Boolean(activeLocalUploadFolder) && !activeLocalUploadClassFilter;
    return `<aside class="asset-panel asset-nav asset-tree-panel" aria-label="上传文件夹">
        <div class="asset-tree-tabs" role="group" aria-label="上传目录操作">
            <div class="asset-tree-tab active" role="heading" aria-level="2">上传资源</div>
            <button class="hw-btn hw-btn-icon" type="button" data-localup-back-to-tree title="返回资源入口" aria-label="返回资源入口"><i data-lucide="arrow-left"></i></button>
            <button class="asset-tree-tab" type="button" data-localup-folder-new title="新建文件夹" aria-label="新建文件夹"><i data-lucide="folder-plus"></i><span>新建</span></button>
        </div>
        <div class="asset-tree-scroll" role="tree" aria-label="上传文件夹树" tabindex="0">${renderLocalUploadFolderBranch(tree)}</div>
        <div class="asset-tree-footer">
            <button class="hw-btn" type="button" data-localup-folder-rename ${canRename ? '' : 'disabled'} title="重命名当前文件夹"><i data-lucide="pencil"></i><span>重命名文件夹</span></button>
        </div>
    </aside>`;
}
function registryVirtualLayout(items=[], width=0, measureMissing=true){
    const grid = root.querySelector('.registry-grid');
    const contentWidth = Math.max(320, Number(width) || grid?.clientWidth || root.querySelector('.registry-content')?.clientWidth || window.innerWidth || 1024);
    const gridStyle = grid ? getComputedStyle(grid) : {};
    const columnGap = Math.max(0, Number.parseFloat(gridStyle.columnGap || gridStyle.gap) || REGISTRY_VIRTUAL_GAP);
    const rowGap = Math.max(0, Number.parseFloat(gridStyle.getPropertyValue?.('--registry-masonry-gap')) || Number.parseFloat(gridStyle.rowGap || gridStyle.gap) || REGISTRY_VIRTUAL_GAP);
    const rowHeight = Math.max(1, Number.parseFloat(gridStyle.gridAutoRows) || 8);
    const preferred = Math.max(REGISTRY_CARD_SIZE.min, Math.min(REGISTRY_CARD_SIZE.max, Number(registryCardSize) || REGISTRY_CARD_SIZE.fallback));
    const cols = Math.max(1, Math.floor((contentWidth + columnGap) / (preferred + columnGap)));
    const availableCardWidth = (contentWidth - columnGap * Math.max(0, cols - 1)) / cols;
    const cardWidth = Math.max(96, Math.min(preferred, availableCardWidth));
    const pitch = rowHeight + rowGap;
    const cacheMode = `${cardWidth.toFixed(2)}:${registryAspect}:${registrySimple ? 1 : 0}:${typeof registryCardMetaTagsSignature === 'function' ? registryCardMetaTagsSignature() : ''}`;
    if(registryVirtualHeightCacheMode !== cacheMode){
        registryVirtualHeightCache.clear();
        setRegistryVirtualHeightCacheMode(cacheMode);
    }
    const measuredDomCards = grid?.querySelectorAll?.(':scope > .registry-card[data-registry-card]') || [];
    const itemById = new Map(items.map((item,index) => [String(item?.id || index), {item,index}]));
    measuredDomCards.forEach(card => {
        const id = String(card.dataset.registryCard || '');
        const entry = itemById.get(id);
        if(!entry) return;
        const thumb = card.querySelector?.('.asset-thumb');
        const expectedAspect = Number(entry.item?.width || entry.item?.metadata?.width || 0) > 0 && Number(entry.item?.height || entry.item?.metadata?.height || 0) > 0
            ? (Number(entry.item?.width || entry.item?.metadata?.width || 0) / Number(entry.item?.height || entry.item?.metadata?.height || 1)).toFixed(6)
            : '';
        const actualAspect = thumb?.style?.getPropertyValue?.('--asset-media-aspect') || '';
        const measuredWidth = Number(card.getBoundingClientRect().width || 0);
        const height = Number(card.getBoundingClientRect().height || 0);
        if(thumb && expectedAspect && actualAspect !== expectedAspect) return;
        if(measuredWidth > 0 && Math.abs(measuredWidth - cardWidth) > 1) return;
        if(id && height > 0) registryVirtualHeightCache.set(registryVirtualHeightCacheKey(entry.item,entry.index,cacheMode), height);
    });
    if(measureMissing) registryVirtualMeasureCardHeights(items, {contentWidth, cardWidth, cols, columnGap, rowGap, rowHeight, cacheMode});
    // 每次放入当前最短列，避免行优先占位留下大块空隙。
    const columnBottoms = Array(cols).fill(0);
    const itemLayouts = [];
    items.forEach((item,index) => {
        const cachedHeight = registryVirtualHeightCache.get(registryVirtualHeightCacheKey(item,index,cacheMode));
        const height = Math.max(1, Number(cachedHeight || registryVirtualCardHeight(item, cardWidth)) || 1);
        const column = columnBottoms.indexOf(Math.min(...columnBottoms));
        const top = columnBottoms[column];
        const span = Math.max(1, Math.ceil((height + rowGap) / pitch));
        itemLayouts.push({left:column * (cardWidth + columnGap), top, width:cardWidth,
            height, column, row:Math.floor(top / pitch), span});
        columnBottoms[column] = top + height + rowGap;
    });
    if(!items.length){
        registryVirtualHeightCache.clear();
    }
    const rowTops = itemLayouts.map(position => position.top);
    const rowHeights = itemLayouts.map(position => position.height);
    const itemMaxBottoms = [];
    let maxBottom = 0;
    itemLayouts.forEach(position => {
        maxBottom = Math.max(maxBottom, position.top + position.height);
        itemMaxBottoms.push(maxBottom);
    });
    const totalHeight = Math.max(0, ...columnBottoms) - (items.length ? rowGap : 0);
    return {cols, cardWidth, width:contentWidth, rowHeight, rowGap, rowHeights, rowTops, itemMaxBottoms, totalHeight, itemLayouts};
}
function registryVirtualGridMarkup(items=[], layout, range={start:0,end:0}){
    const before = layout.itemLayouts[range.start]?.top || 0;
    const after = Math.max(0, layout.totalHeight - before);
    const cards = items.slice(range.start, range.end).map((item, offset) => registryVirtualCardMarkup(item, range.start + offset, layout)).join('');
    return `<div class="registry-grid registry-grid-virtualized" data-registry-virtual-grid style="--registry-virtual-height:${layout.totalHeight.toFixed(2)}px">
        <div class="registry-virtual-spacer" data-registry-virtual-spacer="top" style="height:${before.toFixed(2)}px" aria-hidden="true"></div>
        ${cards}
        <div class="registry-virtual-spacer" data-registry-virtual-spacer="bottom" style="height:${after.toFixed(2)}px" aria-hidden="true"></div>
    </div>`;
}
function renderAssetTreePanel(extraClass=''){

    if(document.documentElement.classList.contains('vault-shell-embedded')) return '';
    if(activeTab === 'local') return renderLocalUploadFolderPanel();

    const mine = assetTreeTab === 'mine';
    const treeBody = mine ? renderAssetTreeMineTree() : renderAssetTreeSystemTree();
    return `<aside class="asset-panel asset-nav asset-tree-panel ${extraClass}" aria-label="资产导航树">
        <div class="asset-tree-tabs" role="tablist" aria-label="资产导航标签页">
            <button class="asset-tree-tab ${mine ? '' : 'active'}" type="button" role="tab" aria-selected="${mine ? 'false' : 'true'}" data-asset-tree-tab="system">系统资源</button>
            <button class="asset-tree-tab ${mine ? 'active' : ''}" type="button" role="tab" aria-selected="${mine ? 'true' : 'false'}" data-asset-tree-tab="mine">我的资源</button>
        </div>
        ${treeBody}
        <div class="asset-tree-footer">
            ${mine ? `<button class="hw-btn hw-btn-gold" type="button" data-asset-tree-mount aria-label="+ 添加资源文件夹"><i data-lucide="folder-plus"></i><span>+ 添加资源文件夹</span></button>` : ''}
        </div>
    </aside>`;
}
function renderRegistryVirtualGrid(items=[], board=null){
    const scrollRoot = root.querySelector('.registry-assets-scroll');
    const gridWidth = scrollRoot?.querySelector?.('.registry-grid')?.clientWidth || scrollRoot?.clientWidth || 0;
    const layout = registryVirtualLayout(items, gridWidth);
    const scrollTop = scrollRoot ? scrollRoot.scrollTop : (savedScrollPositions.registry || 0);
    const range = registryVirtualRange(items, layout, scrollTop, scrollRoot?.clientHeight || 650);
    setRegistryVirtualState({
        ...layout,
        width:layout.width,
        key:registryVirtualStateKey(items),
        start:range.start,
        end:range.end,
    });
    return registryVirtualGridMarkup(items, layout, range);
}
function renderRegistryAssetSections(items=[], board=null, emptyText='暂无匹配资产', allowGroupCollapse=true){
    const projectedItems = registryProjectedAssetItems(items); if(typeof registryVisibilityValidationPending !== 'undefined' && registryVisibilityValidationPending && !registryWarmCacheVisible) return '<div class="empty-state"><i data-lucide="loader"></i>正在加载…</div>';
    if(registryLoading && !projectedItems.length && !registryWarmCacheVisible) return '<div class="empty-state"><i data-lucide="loader"></i>正在加载…</div>';
    if(!projectedItems.length) return (emptyText && typeof emptyText === 'object' && emptyText.html) ? emptyText.html : `<div class="empty-state">${escapeHtml(emptyText)}</div>`;
    if(registryVirtualizationEnabled(projectedItems, board)) return renderRegistryVirtualGrid(projectedItems, board);
    const sections = registryGroupedSections(projectedItems, board);
    const grouped = sections.some(section => Boolean(section.name));
    if(registryLayout !== 'list' && !grouped) return `<div class="asset-grid registry-grid">${sections.flatMap(section => section.items).map(renderRegistryCard).join('')}</div>`;

    // 组内仍是既有单流瀑布流与同一套跨行测量口径；列表视图复用同一份标题，旧细线标题下线。
    if(registryLayout !== 'list'){
        return sections.map(section => section.name
            ? `<section class="registry-grid-band${registryGroupIsCollapsed(section, allowGroupCollapse) ? ' is-collapsed' : ''}" data-registry-group-name="${escapeAttr(section.name)}">${registryGroupHeaderMarkup(section, allowGroupCollapse)}<div class="asset-grid registry-grid"${registryGroupIsCollapsed(section, allowGroupCollapse) ? ' hidden' : ''}>${section.items.map(renderRegistryCard).join('')}</div></section>`
            : `<div class="asset-grid registry-grid">${section.items.map(renderRegistryCard).join('')}</div>`).join('');
    }
    return sections.map(section => `<section class="registry-asset-group ${section.name ? 'grouped' : 'ungrouped'}${section.name && registryGroupIsCollapsed(section, allowGroupCollapse) ? ' is-collapsed' : ''}"${section.name ? ` data-registry-group-name="${escapeAttr(section.name)}"` : ''}>${section.name ? registryGroupHeaderMarkup(section, allowGroupCollapse) : ''}${renderRegistryList(section.items).replace('class="registry-list"', `class="registry-list"${registryGroupIsCollapsed(section, allowGroupCollapse) ? ' hidden' : ''}`)}</section>`).join('');
}

export { boardSourceLeafFolderName, customBoardCachedFolderEntries, customBoardFolderIsHidden };
export { customBoardFolderParentPaths, customBoardFolderRootIds, localUploadFolderExists, notifyShellTreeSnapshot };
export { registryVirtualGridMarkup, registryVirtualLayout, registryVirtualMeasureCardHeights, renderAssetTreePanel };
export { renderLocalUploadFolderBranch, renderRegistryAssetSections, renderRegistryCard, renderRegistryVirtualGrid };
export { syncRegistryStandardCardInPlace, systemBoardRackActive };
