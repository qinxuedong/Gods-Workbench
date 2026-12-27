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

const OPEN_EVENT = 'gw:asset-coverflow-open';
const CLOSE_EVENT = 'gw:asset-coverflow-close';
const CHANGE_EVENT = 'gw:asset-coverflow-change';
const REQUEST_EDIT_EVENT = 'gw:asset-coverflow-request-edit';
const ADD_TO_REFERENCE_CANVAS_EVENT = 'gw:asset-coverflow-add-to-reference-canvas';
const STATUS_EVENT = 'gw:asset-coverflow-status';
const CLOSED_EVENT = 'gw:asset-coverflow-closed';
const REFERENCE_ASSET_MIME = 'application/x-gods-reference-asset';

const IMAGE_EXTENSIONS = new Set([
    'avif', 'bmp', 'gif', 'heic', 'heif', 'jpeg', 'jpg', 'png', 'svg', 'tif', 'tiff', 'webp',
]);
const VIDEO_EXTENSIONS = new Set([
    '3gp', 'avi', 'm4v', 'mkv', 'mov', 'mp4', 'mpeg', 'mpg', 'ogv', 'webm',
]);
const WINDOW_RADIUS = 3;
const AUTOPLAY_INTERVAL_MS = 5000;
const SAMPLE_HISTORY_COLLAPSED_COUNT = 5;
// 关闭后焦点归还触发控件时打的静默标记：脚本归还的焦点在 Esc / F 关闭路径仍会
// 命中 :focus-visible，下一次真实键盘 / 指针交互时移除。
const FOCUS_QUIET_ATTR = 'data-gw-coverflow-focus-quiet';
const DRAG_THRESHOLD = 42;
const WHEEL_THRESHOLD = 36;

let fullscreenView = null;
let embeddedView = null;
// QIN-589 返工二：记录当前静默监听的清理函数，避免连续程序化开关累积监听。
const quietFocusState = {revert: null};
function isBackquoteKey(event) {
    return event.code === 'Backquote' || ['·', '~', '`'].includes(event.key);
}

function isBackquoteShortcut(event) {
    return isBackquoteKey(event)
        && !event.ctrlKey && !event.metaKey && !event.altKey && !event.isComposing;
}

function asText(value, fallback = '') {
    const text = String(value == null ? '' : value).trim();
    return text || fallback;
}

function isElement(value) {
    return typeof Element !== 'undefined' && value instanceof Element;
}

function mediaUrl(value) {
    const raw = asText(value);
    if (!raw) return '';
    if (raw.startsWith('/')) return raw;
    if (raw.startsWith('data:image/') || raw.startsWith('data:video/') || raw.startsWith('blob:')) return raw;
    try {
        const parsed = new URL(raw, window.location.href);
        return ['http:', 'https:'].includes(parsed.protocol) ? parsed.href : '';
    } catch (_) {
        return '';
    }
}

function fileExtension(value) {
    const source = asText(value).split(/[?#]/, 1)[0].toLowerCase();
    const match = source.match(/\.([a-z0-9]+)$/);
    return match ? match[1] : '';
}

function mediaKind(asset, source) {
    const kind = asText(asset?.kind || asset?.type || asset?.media_type || asset?.mediaType).toLowerCase();
    // A declared media kind is authoritative. A video/audio record may use a
    // generic image-looking preview URL, but its primary slide must still use
    // the correct original media element.
    if (['image', 'photo', 'picture'].includes(kind)) return 'image';
    if (['video', 'movie', 'film'].includes(kind)) return 'video';
    if (['audio', 'document', 'file', 'model', 'text'].includes(kind)) return '';
    const mime = asText(asset?.mime_type || asset?.mimeType).toLowerCase();
    if (mime.startsWith('image/')) return 'image';
    if (mime.startsWith('video/')) return 'video';
    const extension = fileExtension(source || asset?.name || asset?.url || asset?.public_url);
    if (IMAGE_EXTENSIONS.has(extension)) return 'image';
    if (VIDEO_EXTENSIONS.has(extension)) return 'video';
    return '';
}

function isImageAsset(asset, source) {
    return mediaKind(asset, source) === 'image';
}

function isVideoAsset(asset, source) {
    return mediaKind(asset, source) === 'video';
}

function normalizeAssets(values) {
    const seen = new Set();
    return (Array.isArray(values) ? values : []).map((asset, index) => {
        if (!asset || typeof asset !== 'object') return null;
        const id = asText(asset.id || asset.asset_id || asset.assetId);
        const mediaSrc = mediaUrl(
            asset.mediaSrc || asset.media_src || asset.fullSrc || asset.full_src || asset.fullUrl || asset.full_url
            || asset.mediaUrl || asset.media_url || asset.url || asset.public_url || asset.src || asset.previewUrl || asset.preview_url,
        );
        const kind = mediaKind(asset, mediaSrc);
        const allowNonVisual = Boolean(asset.allowNonVisual);
        const resolvedKind = kind || (allowNonVisual ? (asText(asset.visualType || asset.mediaKind || asset.kind, 'file').toLowerCase()) : '');
        if (!id || (!mediaSrc && !allowNonVisual) || !resolvedKind || seen.has(id)) return null;
        seen.add(id);
        const isNonVisual = !kind && allowNonVisual;
        const candidateBackdrop = mediaUrl(
            asset.backdropSrc || asset.backdrop_src || asset.thumbnailSrc || asset.thumbnail_url || asset.thumbnailUrl
            || asset.previewUrl || asset.preview_url || asset.src,
        );
        // A video needs an image poster for the slide preview. Do not
        // assign the video URL to an <img> when no preview is available.
        const backdropSrc = isNonVisual
            ? ''
            : (candidateBackdrop && (resolvedKind === 'image' || candidateBackdrop !== mediaSrc)
                ? candidateBackdrop
                : (resolvedKind === 'image' ? mediaSrc : ''));
        return {
            id,
            mediaSrc,
            backdropSrc,
            mediaKind: resolvedKind,
            isNonVisual,
            name: asText(asset.name || asset.title || asset.filename, `素材 ${index + 1}`),
            raw: asset,
        };
    }).filter(Boolean);
}

function positiveModulo(value, length) {
    return ((value % length) + length) % length;
}

function emit(type, detail) {
    window.dispatchEvent(new CustomEvent(type, {detail}));
}

function status(view, message) {
    emit(STATUS_EVENT, {
        mode: view?.mode || 'fullscreen',
        source: view?.source || '',
        scope: view?.scope || '',
        structureId: view?.structureId || '',
        message,
    });
}

function resolveHost(value) {
    if (isElement(value)) return value;
    if (typeof value === 'string' && value.trim()) {
        try {
            return document.querySelector(value);
        } catch (_) {
            return null;
        }
    }
    return document.querySelector('[data-image-editor-overlay] .asset-image-editor-shell');
}

function createIcon(name) {
    const icon = document.createElement('i');
    icon.setAttribute('data-lucide', name);
    icon.setAttribute('aria-hidden', 'true');
    return icon;
}

function createButton({className = '', label, title = label, icon, action, index} = {}) {
    const button = document.createElement('button');
    button.type = 'button';
    button.className = className;
    button.setAttribute('aria-label', label || '操作');
    if (title) button.title = title;
    if (action) button.dataset.gwCoverflowAction = action;
    if (index !== undefined) button.dataset.gwCoverflowIndex = String(index);
    if (icon) button.append(createIcon(icon));
    return button;
}

function refreshIcons(container) {
    if (window.lucide?.createIcons) window.lucide.createIcons({nodes: [container]});
}

function viewItem(view) {
    return view.items[view.currentIndex] || null;
}

function announceChange(view, reason) {
    const item = viewItem(view);
    if (!item) return;
    emit(CHANGE_EVENT, {
        mode: view.mode,
        source: view.source,
        scope: view.scope,
        structureId: view.structureId,
        assetId: item.id,
        currentAssetId: item.id,
        asset: item.raw,
        reason,
    });
}

function requestEdit(view) {
    const item = viewItem(view);
    if (!item) return;
    if (item.mediaKind !== 'image') {
        status(view, '当前素材不是图片，不能进入单图编辑器');
        return;
    }
    emit(REQUEST_EDIT_EVENT, {
        mode: view.mode,
        source: view.source,
        scope: view.scope,
        structureId: view.structureId,
        assetId: item.id,
        currentAssetId: item.id,
        asset: item.raw,
        assets: view.items.map(value => value.raw),
        total: view.total,
        hasMore: view.hasMore,
        loadMore: view.loadMore,
        trigger: view.trigger,
        parent: view.parent,
    });
}

function requestAddToReferenceCanvas(view) {
    const item = viewItem(view);
    if (!item || view.mode !== 'editor' || view.scope !== 'reference-canvas') return;
    if (item.mediaKind !== 'image') {
        status(view, '当前素材不是图片，不能加入参考画布');
        return;
    }
    emit(ADD_TO_REFERENCE_CANVAS_EVENT, {
        mode: view.mode,
        source: view.source,
        scope: view.scope,
        structureId: view.structureId,
        assetId: item.id,
        currentAssetId: item.id,
        asset: item.raw,
    });
}

function stableTriggerSelector(trigger) {
    if (!isElement(trigger)) return '';
    const structureCard = trigger.closest?.('[data-registry-structure-card]');
    const structureId = asText(structureCard?.dataset?.registryStructureCard);
    if (structureId) {
        return `[data-registry-structure-card="${CSS.escape(structureId)}"]`;
    }
    const registryCard = trigger.closest?.('[data-registry-card]');
    const assetId = asText(registryCard?.dataset?.registryCard);
    if (assetId) {
        return `[data-registry-card="${CSS.escape(assetId)}"]`;
    }
    return '';
}

function resolveTrigger(view) {
    if (view?.triggerSelector) {
        const current = document.querySelector(view.triggerSelector);
        if (current) return current;
    }
    return view?.trigger?.isConnected ? view.trigger : null;
}

function createView(detail, mode) {
    const items = normalizeAssets(detail?.assets);
    const requestedId = asText(detail?.currentAssetId || detail?.assetId);
    const requestedIndex = items.findIndex(item => item.id === requestedId);
    const trigger = isElement(detail?.trigger) ? detail.trigger : (isElement(document.activeElement) ? document.activeElement : null);
    const parent = isElement(detail?.parent) ? detail.parent : asText(detail?.parent);
    const reportedTotal = Number(detail?.total);
    const loadMore = typeof detail?.loadMore === 'function' ? detail.loadMore : null;
    return {
        mode,
        source: asText(detail?.source),
        scope: asText(detail?.scope),
        structureId: asText(detail?.structureId),
        items,
        currentIndex: requestedIndex >= 0 ? requestedIndex : 0,
        trigger,
        // Registry cards are rebuilt by render/reconciliation while a
        // Coverflow is open. Keep their stable identity and resolve the
        // current DOM node when focus is restored after close.
        triggerSelector: stableTriggerSelector(trigger),
        parent: parent || null,
        host: mode === 'editor' ? resolveHost(detail?.host) : null,
        elements: {},
        drag: null,
        wheelDistance: 0,
        lastWheelAt: 0,
        previousBodyOverflow: '',
        total: Number.isFinite(reportedTotal) ? Math.max(items.length, Math.floor(reportedTotal)) : items.length,
        hasMore: Boolean(detail?.hasMore && loadMore),
        loadMore,
        loadingMore: false,
        closed: false,
        suppressSlideClickUntil: 0,
        zoomMode: 'fit',
        zoomPercent: 100,
        channel: 'rgb',
        sampleEnabled: false,
        samples: [],
        samplesExpanded: false,
        sampleDetailsIndex: -1,
        filmstripRadius: WINDOW_RADIUS,
        autoplay: false,
        autoplayTimer: null,
        mediaGeneration: 0,
        filterId: 'gw-coverflow-filter-' + Math.random().toString(36).slice(2),
    };
}

function offsetIndexes(view) {
    if (!view.items.length) return [];
    const offsets = [];
    const seen = new Set();
    const radius = view.mode === 'fullscreen' ? filmstripRadius(view) : WINDOW_RADIUS;
    const candidates = [0];
    for (let distance = 1; distance <= radius; distance += 1) {
        candidates.push(-distance, distance);
    }
    candidates.forEach(offset => {
        const index = positiveModulo(view.currentIndex + offset, view.items.length);
        if (seen.has(index)) return;
        seen.add(index);
        offsets.push({index, offset});
    });
    return offsets.sort((left, right) => left.offset - right.offset);
}

function filmstripRadius(view) {
    const filmstrip = view.elements?.filmstrip;
    const viewportWidth = Number(filmstrip?.clientWidth)
        || Math.max(320, (Number(window.innerWidth) || 1280) - 390);
    // 112px 缩略图 + 8px 间距；两端各多留一张，滚动时边缘仍有素材可见。
    return Math.max(WINDOW_RADIUS, Math.ceil(viewportWidth / 120 / 2) + 1);
}

function pauseAutoplay(view) {
    if (!view) return;
    view.autoplay = false;
    if (view.autoplayTimer !== null) clearTimeout(view.autoplayTimer);
    view.autoplayTimer = null;
    view.elements?.autoplay?.setAttribute('aria-pressed', 'false');
    view.elements?.autoplay?.classList.remove('is-active');
}

function scheduleAutoplay(view) {
    if (!view.autoplay || view.closed || fullscreenView !== view || view.mode !== 'fullscreen') return;
    if (viewItem(view)?.mediaKind === 'video') { pauseAutoplay(view); return; }
    view.autoplayTimer = setTimeout(async () => {
        view.autoplayTimer = null;
        if (!view.autoplay || view.closed || fullscreenView !== view) return;
        await move(view, 1, 'autoplay');
        scheduleAutoplay(view);
    }, AUTOPLAY_INTERVAL_MS);
}

function toggleAutoplay(view) {
    if (view.autoplay) { pauseAutoplay(view); return; }
    if (viewItem(view)?.mediaKind === 'video') { status(view, '当前为视频素材，自动浏览已暂停'); return; }
    view.autoplay = true;
    view.elements.autoplay?.setAttribute('aria-pressed', 'true');
    view.elements.autoplay?.classList.add('is-active');
    scheduleAutoplay(view);
}

function intrinsicSize(media, item) {
    const raw = item?.raw || {};
    const width = Number(media?.naturalWidth || media?.videoWidth || raw.width || raw.pixel_width || raw.pixelWidth || 0);
    const height = Number(media?.naturalHeight || media?.videoHeight || raw.height || raw.pixel_height || raw.pixelHeight || 0);
    return width > 0 && height > 0 ? {width, height} : null;
}

function applyZoom(view) {
    const media = view.elements?.media;
    const canvas = view.elements?.canvas;
    const size = intrinsicSize(media, viewItem(view));
    if (!media || !canvas || !size) return;
    const width = canvas.clientWidth || 0;
    const height = canvas.clientHeight || 0;
    if (!width || !height) return;
    const fit = Math.min(width / size.width, height / size.height);
    const target = view.zoomMode === 'fit' ? fit : Math.max(0.1, Math.min(8, view.zoomPercent / 100));
    // FIT 以素材固有尺寸作基准；否则 width:auto 的图片只会停留在原始 CSS 像素大小。
    media.style.width = `${Number((size.width * fit).toFixed(3))}px`;
    media.style.height = `${Number((size.height * fit).toFixed(3))}px`;
    media.style.setProperty('--gw-coverflow-zoom', String(target / fit));
    const percent = Math.round(target * 100);
    if (view.elements.zoomRange) view.elements.zoomRange.value = String(Math.max(10, Math.min(800, percent)));
    if (view.elements.zoomValue) view.elements.zoomValue.textContent = percent + '%';
    const activeAction = view.zoomMode === 'fit'
        ? 'zoom-fit'
        : ({100: 'zoom-100', 200: 'zoom-200', 400: 'zoom-400'}[Number(view.zoomPercent)] || '');
    (view.elements.zoomButtons || []).forEach(button => {
        const active = button.dataset.gwCoverflowAction === activeAction;
        button.classList.toggle('is-active', active);
        button.setAttribute('aria-pressed', String(active));
    });
}

function metadataValue(raw, keys) {
    const nested = raw.metadata || raw.technical_metadata || {};
    for (const key of keys) {
        const value = raw[key] ?? nested[key];
        if ((typeof value === 'string' || typeof value === 'number') && String(value).trim()) return String(value);
    }
    return '-';
}

function updateMetadata(view) {
    const item = viewItem(view);
    const metadata = view.elements?.metadata;
    if (!item || !metadata) return;
    const size = intrinsicSize(view.elements.media, item);
    const values = [
        ['ID', item.id || '-'],
        ['尺寸', size ? size.width + ' × ' + size.height : '-'],
        ['色域', metadataValue(item.raw || {}, ['color_space_identifier', 'color_space', 'colorSpace'])],
        ['位深', metadataValue(item.raw || {}, ['bit_depth', 'bitDepth', 'bits_per_channel', 'bitsPerChannel'])],
    ];
    metadata.replaceChildren();
    values.forEach(([label, value]) => {
        const field = document.createElement('span');
        field.className = 'gw-coverflow-metadata-item';
        const name = document.createElement('small');
        name.textContent = label;
        const output = document.createElement('strong');
        output.textContent = value || '-';
        field.append(name, output);
        metadata.append(field);
    });
}

const CHANNEL_MATRICES = {
    rgb: '1 0 0 0 0 0 1 0 0 0 0 0 1 0 0 0 0 0 1 0',
    r: '1 0 0 0 0 1 0 0 0 0 1 0 0 0 0 0 0 0 1 0',
    g: '0 1 0 0 0 0 1 0 0 0 0 1 0 0 0 0 0 0 1 0',
    b: '0 0 1 0 0 0 0 1 0 0 0 0 1 0 0 0 0 0 1 0',
    alpha: '0 0 0 1 0 0 0 0 1 0 0 0 0 1 0 0 0 0 0 1',
    luma: '0.2126 0.7152 0.0722 0 0 0.2126 0.7152 0.0722 0 0 0.2126 0.7152 0.0722 0 0 0 0 0 1 0',
};

function clearSample(view) {
    if (view.elements?.sampleCoordinates) view.elements.sampleCoordinates.textContent = 'X: -  |  Y: -';
    if (view.elements?.sampleReadout) view.elements.sampleReadout.textContent = (String(view.channel || 'rgb').toUpperCase()) + ': -';
}

function setChannel(view, channel) {
    if (!Object.hasOwn(CHANNEL_MATRICES, channel)) return;
    if (view.channel !== channel) pauseAutoplay(view);
    view.channel = channel;
    applyChannel(view);
}

function setSampleMode(view, enabled, {clear = true} = {}) {
    if (view.mode !== 'fullscreen') return;
    view.sampleEnabled = Boolean(enabled);
    view.elements?.stage?.classList.toggle('is-sampling', view.sampleEnabled);
    view.elements?.sampleButton?.classList.toggle('is-active', view.sampleEnabled);
    view.elements?.sampleButton?.setAttribute('aria-pressed', String(view.sampleEnabled));
    if (clear) clearSample(view);
}

function closeSampleDetails(view) {
    const details = view.elements?.sampleDetails;
    if (details) {
        details.hidden = true;
        details.setAttribute('hidden', '');
        details.replaceChildren();
    }
    view.sampleDetailsIndex = -1;
}

function renderSampleHistory(view) {
    const history = view.elements?.sampleHistory;
    const toggle = view.elements?.sampleHistoryToggle;
    if (!history || !toggle) return;
    history.replaceChildren();
    const shownSamples = view.samplesExpanded
        ? view.samples.map((sample, index) => ({sample, index}))
        : view.samples.slice(0, SAMPLE_HISTORY_COLLAPSED_COUNT).map((sample, index) => ({sample, index}));
    shownSamples.reverse().forEach(({sample, index}) => {
        const swatch = document.createElement('button');
        swatch.type = 'button';
        swatch.className = 'gw-coverflow-sample-swatch' + (view.sampleDetailsIndex === index ? ' is-selected' : '');
        swatch.dataset.gwCoverflowSwatchIndex = String(index);
        swatch.setAttribute('aria-label', '查看取样颜色 ' + sample.hex);
        swatch.title = sample.hex;
        swatch.style.backgroundColor = sample.hex;
        history.append(swatch);
    });
    const hasOverflow = view.samples.length > SAMPLE_HISTORY_COLLAPSED_COUNT;
    toggle.hidden = !hasOverflow;
    if (!hasOverflow) {
        toggle.setAttribute('hidden', '');
        return;
    }
    toggle.removeAttribute('hidden');
    toggle.setAttribute('aria-expanded', String(view.samplesExpanded));
    toggle.textContent = view.samplesExpanded ? '−' : '+' + (view.samples.length - SAMPLE_HISTORY_COLLAPSED_COUNT);
    toggle.setAttribute('aria-label', view.samplesExpanded
        ? '收起取样色样'
        : '展开其余 ' + (view.samples.length - SAMPLE_HISTORY_COLLAPSED_COUNT) + ' 个取样色样');
    toggle.title = toggle.getAttribute('aria-label');
}

function showSampleDetails(view, index) {
    const sample = view.samples[index];
    const details = view.elements?.sampleDetails;
    if (!sample || !details) return;
    view.sampleDetailsIndex = index;
    details.replaceChildren();
    const title = document.createElement('strong');
    title.className = 'gw-coverflow-sample-details-title';
    title.textContent = '取样颜色';
    const hex = document.createElement('code');
    hex.className = 'gw-coverflow-sample-details-hex';
    hex.textContent = sample.hex;
    const rgba = document.createElement('span');
    rgba.textContent = 'RGBA  ' + sample.sourceRgba.join(', ');
    const location = document.createElement('span');
    location.textContent = 'X ' + sample.x + '  ·  Y ' + sample.y + '  ·  ' + sample.channel.toUpperCase();
    const copy = createButton({className: 'gw-coverflow-sample-copy', label: '复制色值', icon: 'copy', action: 'copy-sample'});
    copy.dataset.gwCoverflowSampleIndex = String(index);
    const copyLabel = document.createElement('span');
    copyLabel.textContent = '复制';
    copy.append(copyLabel);
    details.append(title, hex, rgba, location, copy);
    refreshIcons(details);
    details.hidden = false;
    details.removeAttribute('hidden');
    renderSampleHistory(view);
}

async function copySampleColor(view, index) {
    const sample = view.samples[index];
    if (!sample) return;
    try {
        await navigator.clipboard.writeText(sample.hex);
        status(view, '已复制色值 ' + sample.hex);
    } catch (_) {
        status(view, '无法访问剪贴板，请手动复制 ' + sample.hex);
    }
}

function applyChannel(view) {
    if (!view.elements?.media || !view.elements?.filterMatrix) return;
    view.elements.filterMatrix.setAttribute('values', CHANNEL_MATRICES[view.channel] || CHANNEL_MATRICES.rgb);
    view.elements.media.style.setProperty('filter', 'url(#' + view.filterId + ')');
    view.elements.channelButtons?.forEach(button => {
        const selected = button.dataset.gwCoverflowChannel === view.channel;
        button.classList.toggle('is-active', selected);
        button.setAttribute('aria-pressed', String(selected));
    });
    clearSample(view);
}

function sampleAtPointer(view, event, {commit = false} = {}) {
    const media = view.elements?.media;
    const canvas = view.elements?.canvas;
    if (!view.sampleEnabled || !media || !canvas) return null;
    const size = intrinsicSize(media, viewItem(view));
    const bounds = canvas.getBoundingClientRect?.();
    if (!size || !bounds?.width || !bounds?.height) return null;
    const fit = Math.min(bounds.width / size.width, bounds.height / size.height);
    const scale = view.zoomMode === 'fit' ? fit : view.zoomPercent / 100;
    const x = Math.floor((event.clientX - (bounds.left + bounds.width / 2 - size.width * scale / 2)) / scale);
    const y = Math.floor((event.clientY - (bounds.top + bounds.height / 2 - size.height * scale / 2)) / scale);
    if (x < 0 || y < 0 || x >= size.width || y >= size.height) { clearSample(view); return null; }
    try {
        const sampleCanvas = document.createElement('canvas');
        sampleCanvas.width = 1;
        sampleCanvas.height = 1;
        const context = sampleCanvas.getContext('2d', {willReadFrequently: true});
        if (!context || (media.tagName.toLowerCase() === 'video' && media.readyState < 2)) throw new Error('帧不可读');
        context.drawImage(media, x, y, 1, 1, 0, 0, 1, 1);
        const [sourceR, sourceG, sourceB, a] = context.getImageData(0, 0, 1, 1).data;
        let r = sourceR;
        let g = sourceG;
        let b = sourceB;
        if (view.channel === 'r') g = b = r;
        else if (view.channel === 'g') r = b = g;
        else if (view.channel === 'b') r = g = b;
        else if (view.channel === 'alpha') r = g = b = a;
        else if (view.channel === 'luma') r = g = b = Math.round(0.2126 * r + 0.7152 * g + 0.0722 * b);
        const hex = [r, g, b].map(value => Number(value).toString(16).padStart(2, '0')).join('').toUpperCase();
        view.elements.sampleCoordinates.textContent = 'X: ' + x + '  |  Y: ' + y;
        view.elements.sampleReadout.textContent = String(view.channel || 'rgb').toUpperCase() + ': #' + hex;
        const sample = {
            hex: '#' + hex,
            rgba: [r, g, b, a],
            sourceRgba: [sourceR, sourceG, sourceB, a],
            x,
            y,
            channel: view.channel || 'rgb',
        };
        if (commit) {
            view.lastSampleCommitAt = Date.now();
            view.samples.unshift(sample);
            view.samplesExpanded = false;
            closeSampleDetails(view);
            renderSampleHistory(view);
            setSampleMode(view, false, {clear: false});
        }
        return sample;
    } catch (_) {
        view.elements.sampleCoordinates.textContent = 'X: -  |  Y: -';
        view.elements.sampleReadout.textContent = String(view.channel || 'rgb').toUpperCase() + ': 不可用';
        return null;
    }
}

function createChannelFilter(view) {
    if (typeof document.createElementNS !== 'function') {
        const fallback = document.createElement('span');
        fallback.className = 'gw-coverflow-filter-defs';
        return {svg: fallback, matrix: {setAttribute() {}}};
    }
    const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
    svg.setAttribute('class', 'gw-coverflow-filter-defs');
    svg.setAttribute('aria-hidden', 'true');
    const filter = document.createElementNS('http://www.w3.org/2000/svg', 'filter');
    filter.setAttribute('id', view.filterId);
    filter.setAttribute('color-interpolation-filters', 'sRGB');
    const matrix = document.createElementNS('http://www.w3.org/2000/svg', 'feColorMatrix');
    matrix.setAttribute('type', 'matrix');
    matrix.setAttribute('values', CHANNEL_MATRICES.rgb);
    filter.append(matrix);
    svg.append(filter);
    return {svg, matrix};
}

function syncImageOnlyControls(view, current) {
    const isImage = current?.mediaKind === 'image';
    const isVisual = isImage || current?.mediaKind === 'video';
    if (!isImage && view.sampleEnabled) setSampleMode(view, false);
    if (view.elements?.tools) {
        view.elements.tools.hidden = !isVisual;
        if (!isVisual) view.elements.tools.setAttribute('hidden', '');
        else view.elements.tools.removeAttribute('hidden');
    }
    if (view.elements?.sampleCoordinates) view.elements.sampleCoordinates.hidden = !isImage;
    if (view.elements?.sampleReadout) view.elements.sampleReadout.hidden = !isImage;
    if (view.elements?.zoomRange) view.elements.zoomRange.disabled = !isVisual;
    (view.elements?.zoomButtons || []).forEach(button => { button.disabled = !isVisual; });
    (view.elements?.channelButtons || []).forEach(button => { button.disabled = !isImage; });
    if (view.elements?.sampleButton) view.elements.sampleButton.disabled = !isImage;
    if (view.elements?.addToReferenceCanvasButton) {
        view.elements.addToReferenceCanvasButton.disabled = !isImage;
        view.elements.addToReferenceCanvasButton.hidden = !isImage;
    }
}

function renderSlides(view, {focusCurrent = false} = {}) {
    const {track, filmstrip, count, currentName} = view.elements;
    if (!track || !filmstrip) return;
    const current = viewItem(view);
    const total = Math.max(view.items.length, Number(view.total) || 0);
    view.filmstripRadius = view.mode === 'fullscreen' ? filmstripRadius(view) : WINDOW_RADIUS;
    if (count) count.textContent = current ? (view.currentIndex + 1) + ' / ' + total : '0 / ' + total;
    if (currentName) currentName.textContent = current?.name || '-';
    syncImageOnlyControls(view, current);
    track.replaceChildren();
    filmstrip.replaceChildren();
    view.elements.media = null;
    if (!current) {
        const empty = document.createElement('p');
        empty.className = 'gw-coverflow-empty';
        empty.textContent = '当前素材范围没有可展示的素材';
        track.append(empty);
        refreshIcons(track);
        updateMetadata(view);
        return;
    }
    const generation = ++view.mediaGeneration;
    const slide = document.createElement('div');
    slide.className = 'gw-coverflow-slide is-current';
    slide.dataset.gwCoverflowSlide = '';
    slide.dataset.gwCoverflowIndex = String(view.currentIndex);
    slide.dataset.gwCoverflowMediaKind = current.mediaKind;
    slide.setAttribute('aria-current', 'true');
    let media = null;
    if (current.isNonVisual) {
        const card = document.createElement('div');
        card.className = 'gw-coverflow-media gw-coverflow-file-card';
        card.dataset.gwCoverflowMedia = current.mediaKind;
        card.style.cssText = 'display:flex;flex-direction:column;align-items:center;justify-content:center;gap:12px;min-width:260px;max-width:420px;padding:28px 24px;border-radius:12px;background:var(--surface-2, var(--bg-elevated, rgba(24,26,32,0.9)));border:1px solid var(--gw-border, var(--border-subtle, rgba(255,255,255,0.16)));color:var(--text-primary, inherit);text-align:center;';
        const iconWrap = document.createElement('span');
        iconWrap.className = 'gw-coverflow-file-icon';
        iconWrap.append(createIcon(current.raw?.iconName || (current.mediaKind === 'audio' ? 'file-audio' : (current.mediaKind === 'text' ? 'file-text' : 'file'))));
        const badge = document.createElement('span');
        badge.className = 'gw-coverflow-file-type';
        badge.textContent = asText(current.raw?.typeLabel || current.raw?.fileExt, current.mediaKind.toUpperCase());
        badge.style.cssText = 'font-size:12px;letter-spacing:0.06em;opacity:0.85;';
        const title = document.createElement('strong');
        title.className = 'gw-coverflow-file-name';
        title.textContent = current.name;
        title.style.cssText = 'font-size:15px;word-break:break-word;';
        card.append(iconWrap, badge, title);
        const sizeLabel = asText(current.raw?.sizeLabel);
        if (sizeLabel) {
            const meta = document.createElement('small');
            meta.className = 'gw-coverflow-file-size';
            meta.textContent = sizeLabel;
            meta.style.cssText = 'font-size:12px;opacity:0.75;';
            card.append(meta);
        }
        if (current.mediaKind === 'audio' && current.mediaSrc) {
            const audio = document.createElement('audio');
            audio.controls = true;
            audio.preload = 'metadata';
            audio.src = current.mediaSrc;
            audio.style.cssText = 'width:100%;max-width:320px;margin-top:4px;';
            card.append(audio);
        }
        media = card;
        slide.append(card);
    } else {
        media = document.createElement(current.mediaKind === 'video' ? 'video' : 'img');
        media.className = 'gw-coverflow-media';
        media.dataset.gwCoverflowMedia = current.mediaKind;
        media.draggable = false;
        if (current.mediaKind === 'video') {
            media.src = current.mediaSrc;
            media.muted = true;
            media.playsInline = true;
            media.preload = 'metadata';
            if (current.backdropSrc) media.poster = current.backdropSrc;
            media.setAttribute('aria-label', current.name);
        } else {
            media.src = current.mediaSrc;
            media.alt = current.name;
            media.decoding = 'async';
            media.loading = 'eager';
        }
        const ready = () => {
            if (view.closed || generation !== view.mediaGeneration || viewItem(view)?.id !== current.id) return;
            applyZoom(view);
            applyChannel(view);
            updateMetadata(view);
        };
        media.addEventListener(current.mediaKind === 'video' ? 'loadedmetadata' : 'load', ready);
        media.addEventListener('error', () => {
            if (!view.closed && generation === view.mediaGeneration && viewItem(view)?.id === current.id) slide.classList.add('is-unavailable');
        }, {once: true});
        slide.append(media);
    }
    if (view.mode === 'editor' && current.mediaKind === 'image') {
        slide.dataset.gwCoverflowDragAsset = current.id;
        slide.addEventListener('dragstart', event => {
            if (!event.dataTransfer) return;
            event.dataTransfer.effectAllowed = 'copy';
            event.dataTransfer.setData(REFERENCE_ASSET_MIME, current.id);
            event.dataTransfer.setData('text/plain', current.id);
            emit('gw:asset-coverflow-dragstart', {mode: view.mode, source: view.source, scope: view.scope, structureId: view.structureId, assetId: current.id});
        });
        const handle = document.createElement('span');
        handle.className = 'gw-coverflow-drag-handle';
        handle.dataset.gwCoverflowDragHandle = '';
        handle.draggable = true;
        handle.tabIndex = -1;
        handle.setAttribute('aria-hidden', 'true');
        handle.title = '拖动图片到参考画布';
        handle.append(createIcon('grip-vertical'));
        slide.append(handle);
    }
    track.append(slide);
    view.elements.media = current.isNonVisual ? null : media;
    if (!current.isNonVisual) {
        applyZoom(view);
        applyChannel(view);
    }
    updateMetadata(view);
    offsetIndexes(view).forEach(({index}) => {
        const item = view.items[index];
        const button = createButton({className: 'gw-coverflow-filmstrip-item' + (index === view.currentIndex ? ' is-current' : ''), label: '切换到 ' + item.name, title: '', index});
        button.dataset.gwCoverflowFilmstripItem = '';
        button.setAttribute('aria-current', index === view.currentIndex ? 'true' : 'false');
        button.tabIndex = index === view.currentIndex ? 0 : -1;
        const preview = item.mediaKind === 'video' ? item.backdropSrc : (item.backdropSrc || (item.isNonVisual ? '' : item.mediaSrc));
        if (preview) {
            const thumbnail = document.createElement('img');
            thumbnail.src = preview;
            thumbnail.alt = '';
            thumbnail.loading = 'lazy';
            thumbnail.draggable = false;
            button.append(thumbnail);
        } else {
            const placeholder = document.createElement('span');
            placeholder.className = 'gw-coverflow-filmstrip-placeholder';
            placeholder.style.cssText = 'display:flex;flex-direction:column;align-items:center;justify-content:center;gap:2px;width:100%;height:100%;font-size:10px;opacity:0.85;';
            placeholder.append(createIcon(item.raw?.iconName || (item.mediaKind === 'video' ? 'film' : (item.mediaKind === 'audio' ? 'file-audio' : (item.mediaKind === 'text' ? 'file-text' : 'file')))));
            const tag = document.createElement('span');
            tag.textContent = asText(item.raw?.fileExt || item.raw?.typeLabel, item.mediaKind.toUpperCase()).slice(0, 6);
            placeholder.append(tag);
            button.append(placeholder);
        }
        button.addEventListener('click', () => selectIndex(view, index, 'filmstrip'));
        filmstrip.append(button);
    });
    const currentThumb = Array.from(filmstrip.children).find(button => Number(button.dataset.gwCoverflowIndex) === view.currentIndex);
    if (currentThumb && filmstrip.clientWidth) {
        const left = Number(currentThumb.offsetLeft);
        const width = Number(currentThumb.offsetWidth);
        if (Number.isFinite(left) && Number.isFinite(width)) {
            filmstrip.scrollLeft = Math.max(0, left - (filmstrip.clientWidth - width) / 2);
        }
    }
    refreshIcons(track);
    if (focusCurrent) requestAnimationFrame(() => view.elements.previous?.focus?.({preventScroll: true}));
}

function selectIndex(view, nextIndex, reason, {focusCurrent = false} = {}) {
    if (!view.items.length) return;
    const normalized = positiveModulo(nextIndex, view.items.length);
    if (normalized === view.currentIndex && reason !== 'initial') return;
    if (reason !== 'autoplay') pauseAutoplay(view);
    view.currentIndex = normalized;
    if (viewItem(view)?.mediaKind === 'video') pauseAutoplay(view);
    setSampleMode(view, false);
    clearSample(view);
    renderSlides(view, {focusCurrent});
    announceChange(view, reason);
}

async function loadMoreItems(view) {
    if (!view?.hasMore || !view.loadMore || view.loadingMore || view.closed) return false;
    view.loadingMore = true;
    status(view, '正在加载更多图片…');
    try {
        const payload = await view.loadMore();
        if (view.closed) return false;
        const additions = normalizeAssets(payload?.assets || payload?.items);
        const known = new Set(view.items.map(item => item.id));
        const appended = additions.filter(item => !known.has(item.id));
        if (appended.length) view.items.push(...appended);
        const reportedTotal = Number(payload?.total);
        view.total = Number.isFinite(reportedTotal)
            ? Math.max(view.items.length, Math.floor(reportedTotal))
            : Math.max(view.total, view.items.length);
        view.hasMore = Boolean(payload?.hasMore);
        if (appended.length) renderSlides(view);
        return appended.length > 0;
    } catch (_) {
        if (!view.closed) status(view, '继续加载 Coverflow 图片失败');
        view.hasMore = false;
        return false;
    } finally {
        view.loadingMore = false;
    }
}

async function move(view, delta, reason, {focusCurrent = false} = {}) {
    if (!delta || !view.items.length) return;
    const atEnd = delta > 0 && view.currentIndex >= view.items.length - 1;
    if (atEnd && view.hasMore) {
        const appended = await loadMoreItems(view);
        if (!appended && view.hasMore) {
            status(view, '继续切换以加载下一页图片');
            return;
        }
    }
    if (view.items.length < 2) return;
    selectIndex(view, view.currentIndex + delta, reason, {focusCurrent});
}

function stagePointerDown(view, event) {
    if (view.sampleEnabled) {
        event.stopPropagation();
        return;
    }
    if (event.button !== 0 || event.target.closest?.('[data-gw-coverflow-action]')) return;
    if (event.target.closest?.('[data-gw-coverflow-drag-handle]')) {
        event.stopPropagation();
        return;
    }
    if (view.mode === 'fullscreen') view.elements.stage?.focus?.({preventScroll: true});
    const slide = event.target.closest?.('[data-gw-coverflow-slide]');
    event.stopPropagation();
    view.drag = {
        pointerId: event.pointerId,
        startX: event.clientX,
        currentX: event.clientX,
        index: Number(slide?.dataset?.gwCoverflowIndex),
        hasMoved: false,
    };
    view.elements.stage?.setPointerCapture?.(event.pointerId);
    view.elements.stage?.classList.add('is-dragging');
}

function stagePointerMove(view, event) {
    if (!view.drag || view.drag.pointerId !== event.pointerId) return;
    event.stopPropagation();
    view.drag.currentX = event.clientX;
    const offset = Math.max(-180, Math.min(180, event.clientX - view.drag.startX));
    if (Math.abs(offset) > 5) view.drag.hasMoved = true;
    view.elements.stage?.style.setProperty('--gw-coverflow-drag', `${offset}px`);
}

function stagePointerEnd(view, event) {
    if (!view.drag || view.drag.pointerId !== event.pointerId) return;
    event.stopPropagation();
    const drag = view.drag;
    view.drag = null;
    view.elements.stage?.releasePointerCapture?.(event.pointerId);
    view.elements.stage?.classList.remove('is-dragging');
    view.elements.stage?.style.removeProperty('--gw-coverflow-drag');
    const delta = drag.currentX - drag.startX;
    if (Math.abs(delta) >= DRAG_THRESHOLD) {
        view.suppressSlideClickUntil = performance.now() + 350;
        void move(view, delta < 0 ? 1 : -1, 'drag');
    } else if (!drag.hasMoved && Number.isInteger(drag.index) && drag.index >= 0) {
        selectIndex(view, drag.index, 'pointer', {focusCurrent: true});
    }
}

function stageWheel(view, event) {
    pauseAutoplay(view);
    const delta = Math.abs(event.deltaX) > Math.abs(event.deltaY) ? event.deltaX : event.deltaY;
    if (!delta) return;
    event.preventDefault();
    event.stopPropagation();
    const now = performance.now();
    if (now - view.lastWheelAt > 260) view.wheelDistance = 0;
    view.lastWheelAt = now;
    view.wheelDistance += delta;
    if (Math.abs(view.wheelDistance) < WHEEL_THRESHOLD) return;
    void move(view, view.wheelDistance > 0 ? 1 : -1, 'wheel');
    view.wheelDistance = 0;
}

/**
 * QIN-589 AC1：关闭 Coverflow 焦点归还触发控件时，脚本归还的焦点在 Esc / F 关闭
 * 路径仍会命中金色 :focus-visible。归还瞬间在触发控件上打静默标记，下一次真实
 * 键盘 / 指针交互时移除——焦点归还（AC2）与 Tab 可见焦点框都不受影响。
 */
/** QIN-589 返工二：清理上一对静默监听，避免连续程序化开关时累积。 */
function clearFocusQuiet() {
    const previous = quietFocusState.revert;
    quietFocusState.revert = null;
    if (typeof previous === 'function') previous();
}

function markTriggerFocusQuiet(trigger) {
    clearFocusQuiet();
    if (!isElement(trigger)) return;
    trigger.setAttribute(FOCUS_QUIET_ATTR, '');
    let done = false;
    const revert = () => {
        if (done) return;
        done = true;
        if (quietFocusState.revert === revert) quietFocusState.revert = null;
        if (trigger.isConnected) trigger.removeAttribute(FOCUS_QUIET_ATTR);
        document.removeEventListener('keydown', revert, true);
        document.removeEventListener('pointerdown', revert, true);
    };
    quietFocusState.revert = revert;
    document.addEventListener('keydown', revert, true);
    document.addEventListener('pointerdown', revert, true);
}

function closeFullscreen({restoreFocus = false, notify = true} = {}) {
    const view = fullscreenView;
    if (!view) return false;
    fullscreenView = null;
    view.closed = true;
    pauseAutoplay(view);
    setSampleMode(view, false);
    view.samples.length = 0;
    view.samplesExpanded = false;
    closeSampleDetails(view);
    view.stageResizeObserver?.disconnect();
    view.stageResizeObserver = null;
    view.removeNestedBackdropDismiss?.();
    if (view.overlay?.isConnected) view.overlay.remove();
    document.body.style.overflow = view.previousBodyOverflow;
    if (notify) emit(CLOSED_EVENT, {mode: 'fullscreen', source: view.source});
    if (restoreFocus) {
        requestAnimationFrame(() => {
            const trigger = resolveTrigger(view);
            trigger?.focus?.({preventScroll: true});
            if (trigger && document.activeElement === trigger) markTriggerFocusQuiet(trigger);
        });
    }
    return true;
}

function requestFullscreenClose() {
    const overlay = fullscreenView?.overlay;
    if (!overlay) return;
    if (window.FloatingDismissal?.closeSurface?.(overlay)) return;
    closeFullscreen({restoreFocus: true});
}

function destroyEmbedded({notify = true} = {}) {
    const view = embeddedView;
    if (!view) return false;
    embeddedView = null;
    view.closed = true;
    pauseAutoplay(view);
    view.sampleEnabled = false;
    view.container?.remove();
    view.host?.classList.remove('gw-coverflow-embedded-host');
    if (notify) emit(CLOSED_EVENT, {mode: 'editor', source: view.source});
    return true;
}

function handleKeydown(view, event) {
    if (event.defaultPrevented) return;
    if (view.mode === 'fullscreen' && event.key === 'Tab'
        && !event.ctrlKey && !event.altKey && !event.metaKey
        && !isTextEditingTarget(event.target)) {
        event.preventDefault();
        event.stopPropagation();
        const channels = Object.keys(CHANNEL_MATRICES);
        const current = Math.max(0, channels.indexOf(view.channel));
        const direction = event.shiftKey ? -1 : 1;
        setChannel(view, channels[(current + direction + channels.length) % channels.length]);
        return;
    }
    if (event.key === 'ArrowLeft') {
        event.preventDefault();
        event.stopPropagation();
        void move(view, -1, 'keyboard', {focusCurrent: true});
    } else if (event.key === 'ArrowRight') {
        event.preventDefault();
        event.stopPropagation();
        void move(view, 1, 'keyboard', {focusCurrent: true});
    } else if (String(event.key || '').toLowerCase() === 'e'
        && !event.ctrlKey && !event.metaKey && !event.altKey
        && !event.isComposing && !event.repeat
        && (view.mode === 'fullscreen' || !document.querySelector('[data-image-editor-overlay]'))) {
        event.preventDefault();
        event.stopPropagation();
        requestEdit(view);
    } else if (view.mode === 'fullscreen'
        && !event.ctrlKey && !event.metaKey && !event.altKey
        && String(event.key || '').toLowerCase() === 'f') {
        event.preventDefault();
        event.stopPropagation();
        requestFullscreenClose();
    } else if (view.mode === 'fullscreen' && isBackquoteShortcut(event)) {
        event.preventDefault();
        event.stopPropagation();
    } else if (event.key === 'Escape' && view.mode === 'fullscreen' && !window.FloatingDismissal) {
        event.preventDefault();
        event.stopPropagation();
        requestFullscreenClose();
    }
}

function isTextEditingTarget(target) {
    if (!target) return false;
    const tagName = String(target.tagName || '').toLowerCase();
    if (tagName === 'textarea') return true;
    if (tagName === 'input') {
        const type = String(target.type || 'text').toLowerCase();
        return !['button', 'submit', 'reset', 'checkbox', 'radio', 'range', 'color', 'file', 'image', 'hidden'].includes(type);
    }
    for (let node = target; node && node !== document; node = node.parentNode) {
        if (node.isContentEditable) return true;
        const value = node.getAttribute?.('contenteditable');
        if (value !== null && value !== undefined && String(value).toLowerCase() !== 'false') return true;
    }
    return false;
}

function createSurface(view) {
    const container = document.createElement('section');
    container.className = 'gw-coverflow gw-coverflow--' + (view.mode === 'editor' ? 'embedded' : 'fullscreen');
    container.dataset.gwCoverflow = view.mode;
    if (view.mode === 'fullscreen') {
        container.setAttribute('role', 'dialog');
        container.setAttribute('aria-modal', 'true');
        container.setAttribute('aria-label', 'Coverflow 素材查看器');
        container.setAttribute('data-floating-content', '');
    } else {
        container.setAttribute('role', 'region');
        container.setAttribute('aria-label', '素材 Coverflow 轮播');
    }

    const filter = createChannelFilter(view);
    const header = document.createElement('header');
    header.className = 'gw-coverflow-header';
    const headerMain = document.createElement('div');
    headerMain.className = 'gw-coverflow-header-main';
    const heading = document.createElement('div');
    heading.className = 'gw-coverflow-heading';
    heading.append(createIcon('images'));
    const headingText = document.createElement('strong');
    headingText.textContent = view.mode === 'fullscreen' ? "GODS' WORKBENCH" : 'Coverflow';
    heading.append(headingText);
    const currentName = document.createElement('span');
    currentName.className = 'gw-coverflow-current-name';
    currentName.setAttribute('aria-live', 'polite');
    heading.append(currentName);
    const count = document.createElement('span');
    count.className = 'gw-coverflow-count';
    headerMain.append(heading);
    const metadata = document.createElement('div');
    metadata.className = 'gw-coverflow-metadata';
    if (view.mode === 'fullscreen') headerMain.append(metadata);
    const headerActions = document.createElement('div');
    headerActions.className = 'gw-coverflow-header-actions';
    let addToReferenceCanvasButton = null;
    if (view.mode === 'editor' && view.scope === 'reference-canvas') {
        addToReferenceCanvasButton = createButton({className: 'gw-coverflow-control gw-coverflow-add-to-reference-canvas', label: '将当前图片加入参考画布', icon: 'plus', action: 'add-to-reference-canvas'});
        headerActions.append(addToReferenceCanvasButton);
    }
    if (view.mode === 'fullscreen') {
        headerActions.append(createButton({className: 'gw-coverflow-control gw-coverflow-close', label: '关闭 Coverflow', icon: 'x', action: 'close'}));
    }
    if (headerActions.childElementCount) headerMain.append(headerActions);
    header.append(headerMain);

    let zoomRange = null;
    let zoomValue = null;
    const channelButtons = [];
    const zoomButtons = [];
    let tools = null;
    let sampleReadout = null;
    let sampleCoordinates = null;
    let sampleButton = null;
    let sampleHistory = null;
    let sampleHistoryToggle = null;
    let sampleDetails = null;
    let autoplay = null;
    if (view.mode === 'fullscreen') {
        tools = document.createElement('div');
        tools.className = 'gw-coverflow-tools';
        const zoom = document.createElement('div');
        zoom.className = 'gw-coverflow-zoom';
        zoom.setAttribute('aria-label', '查看缩放');
        const zoomIcon = createIcon('zoom-in');
        zoomIcon.className = 'gw-coverflow-zoom-icon';
        zoomValue = document.createElement('output');
        zoomValue.className = 'gw-coverflow-zoom-value';
        zoomValue.textContent = 'FIT';
        zoomRange = document.createElement('input');
        zoomRange.type = 'range';
        zoomRange.min = '10';
        zoomRange.max = '800';
        zoomRange.step = '1';
        zoomRange.value = '100';
        zoomRange.setAttribute('aria-label', '缩放百分比');
        zoomRange.dataset.gwCoverflowZoomRange = '';
        const zoomPresets = document.createElement('div');
        zoomPresets.className = 'gw-coverflow-zoom-presets';
        [['FIT', '适合窗口', 'zoom-fit'], ['1:1', '原始像素 1:1', 'zoom-100'], ['200%', '200%', 'zoom-200'], ['400%', '400%', 'zoom-400']].forEach(([text, label, action]) => {
            const button = createButton({className: 'gw-coverflow-tool-button', label, action});
            button.textContent = text;
            button.setAttribute('aria-pressed', 'false');
            zoomButtons.push(button);
            zoomPresets.append(button);
        });
        zoom.append(zoomIcon, zoomValue, zoomRange, zoomPresets);
        const channelGroup = document.createElement('label');
        channelGroup.className = 'gw-coverflow-channel';
        const channelLabel = document.createElement('span');
        channelLabel.textContent = 'CHANNELS:';
        const channelOptions = document.createElement('div');
        channelOptions.className = 'gw-coverflow-channel-options';
        channelOptions.setAttribute('role', 'group');
        channelOptions.setAttribute('aria-label', '预览通道');
        [['rgb', 'RGB'], ['r', 'R'], ['g', 'G'], ['b', 'B'], ['alpha', 'ALPHA'], ['luma', 'LUMA']].forEach(([value, label]) => {
            const button = createButton({className: 'gw-coverflow-channel-button', label: '显示 ' + label + ' 通道'});
            button.textContent = label;
            button.dataset.gwCoverflowChannel = value;
            button.setAttribute('aria-pressed', String(value === 'rgb'));
            channelButtons.push(button);
            channelOptions.append(button);
        });
        channelGroup.append(channelLabel, channelOptions);
        const sampleGroup = document.createElement('div');
        sampleGroup.className = 'gw-coverflow-sample-group';
        sampleHistoryToggle = createButton({className: 'gw-coverflow-sample-history-toggle', label: '展开取样色样', action: 'fold-samples'});
        sampleHistoryToggle.hidden = true;
        sampleHistoryToggle.setAttribute('hidden', '');
        sampleHistory = document.createElement('div');
        sampleHistory.className = 'gw-coverflow-sample-history';
        sampleHistory.setAttribute('role', 'group');
        sampleHistory.setAttribute('aria-label', '已取样颜色');
        sampleDetails = document.createElement('div');
        sampleDetails.className = 'gw-coverflow-sample-details';
        sampleDetails.hidden = true;
        sampleDetails.setAttribute('hidden', '');
        sampleButton = createButton({className: 'gw-coverflow-tool-button gw-coverflow-sample-button', label: '吸管取样', icon: 'pipette', action: 'sample'});
        sampleButton.setAttribute('aria-pressed', 'false');
        sampleGroup.append(sampleHistoryToggle, sampleHistory, sampleDetails, sampleButton);
        tools.append(zoom, channelGroup, sampleGroup);
    }

    const stage = document.createElement('div');
    stage.className = 'gw-coverflow-stage';
    stage.dataset.gwCoverflowStage = '';
    stage.tabIndex = -1;
    stage.setAttribute('aria-roledescription', 'carousel');
    const previous = createButton({className: 'gw-coverflow-control gw-coverflow-previous', label: '上一项素材', icon: 'chevron-left', action: 'previous'});
    const canvas = document.createElement('div');
    canvas.className = 'gw-coverflow-canvas';
    canvas.dataset.gwCoverflowCanvas = '';
    const track = document.createElement('div');
    track.className = 'gw-coverflow-track';
    canvas.append(track);
    if (view.mode === 'fullscreen') {
        sampleCoordinates = document.createElement('output');
        sampleCoordinates.className = 'gw-coverflow-sample-coordinates';
        sampleCoordinates.textContent = 'X: -  |  Y: -';
        sampleReadout = document.createElement('output');
        sampleReadout.className = 'gw-coverflow-sample-readout';
        sampleReadout.textContent = 'RGB: -';
        canvas.append(sampleCoordinates, sampleReadout);
    }
    const next = createButton({className: 'gw-coverflow-control gw-coverflow-next', label: '下一项素材', icon: 'chevron-right', action: 'next'});
    stage.append(canvas);

    const bottom = document.createElement('div');
    bottom.className = 'gw-coverflow-bottom';
    if (tools) bottom.append(tools);
    const filmstripRow = document.createElement('div');
    filmstripRow.className = 'gw-coverflow-filmstrip-row';
    filmstripRow.append(previous, count);
    const filmstrip = document.createElement('div');
    filmstrip.className = 'gw-coverflow-filmstrip';
    filmstrip.setAttribute('role', 'group');
    filmstrip.setAttribute('aria-label', '素材胶片条');
    filmstripRow.append(filmstrip, next);
    if (view.mode === 'fullscreen') {
        autoplay = createButton({className: 'gw-coverflow-tool-button gw-coverflow-autoplay', label: '自动浏览（5 秒）', action: 'autoplay'});
        autoplay.textContent = '自动浏览';
        autoplay.setAttribute('aria-pressed', 'false');
        filmstripRow.append(autoplay);
    }
    bottom.append(filmstripRow);
    container.append(filter.svg, header, stage, bottom);

    view.container = container;
    view.elements = {container, stage, canvas, track, filmstrip, count, currentName, metadata, previous, next,
        tools, addToReferenceCanvasButton,
        zoomRange, zoomValue, zoomButtons, channelButtons, sampleCoordinates, sampleReadout, sampleButton,
        sampleHistory, sampleHistoryToggle, sampleDetails, autoplay, filterMatrix: filter.matrix};
    renderSampleHistory(view);
    stage.addEventListener('pointerdown', event => stagePointerDown(view, event));
    stage.addEventListener('pointermove', event => { stagePointerMove(view, event); sampleAtPointer(view, event); });
    stage.addEventListener('click', event => {
        if (!view.sampleEnabled) return;
        event.stopPropagation();
        sampleAtPointer(view, event, {commit: true});
    });
    stage.addEventListener('pointerup', event => stagePointerEnd(view, event));
    stage.addEventListener('pointercancel', event => stagePointerEnd(view, event));
    stage.addEventListener('pointerleave', () => { if (view.sampleEnabled) clearSample(view); });
    stage.addEventListener('wheel', event => stageWheel(view, event), {passive: false});
    stage.addEventListener('dblclick', event => {
        const recentSample = Number(event.detail) > 1
            && Date.now() - Number(view.lastSampleCommitAt || 0) <= 500;
        if (view.sampleEnabled || recentSample) return;
        const slide = event.target?.closest?.('[data-gw-coverflow-slide]')
            || document.elementFromPoint?.(event.clientX, event.clientY)?.closest?.('[data-gw-coverflow-slide]');
        if (!slide) return;
        selectIndex(view, Number(slide.dataset.gwCoverflowIndex), 'double-click', {focusCurrent: true});
        requestEdit(view);
    });
    zoomRange?.addEventListener('input', () => {
        pauseAutoplay(view);
        view.zoomMode = 'manual';
        view.zoomPercent = Number(zoomRange.value) || 100;
        applyZoom(view);
    });
    container.addEventListener('pointerdown', event => {
        const action = event.target?.closest?.('[data-gw-coverflow-action]')?.dataset.gwCoverflowAction;
        if (action !== 'autoplay') pauseAutoplay(view);
    }, true);
    container.addEventListener('keydown', event => {
        const action = event.target?.closest?.('[data-gw-coverflow-action]')?.dataset.gwCoverflowAction;
        if (action !== 'autoplay') pauseAutoplay(view);
    }, true);
    container.addEventListener('click', event => {
        if (view.mode === 'editor') event.stopPropagation();
        const sampleSwatch = event.target.closest?.('[data-gw-coverflow-swatch-index]');
        if (sampleSwatch) {
            const index = Number(sampleSwatch.dataset.gwCoverflowSwatchIndex);
            if (view.sampleDetailsIndex === index) closeSampleDetails(view);
            else showSampleDetails(view, index);
            return;
        }
        if (!event.target.closest?.('.gw-coverflow-sample-group')) closeSampleDetails(view);
        const channelButton = event.target.closest?.('[data-gw-coverflow-channel]');
        if (channelButton) {
            setChannel(view, channelButton.dataset.gwCoverflowChannel || 'rgb');
            return;
        }
        const target = event.target.closest?.('[data-gw-coverflow-action]');
        const action = target?.dataset.gwCoverflowAction;
        if (action === 'previous') void move(view, -1, 'button');
        else if (action === 'next') void move(view, 1, 'button');
        else if (action === 'add-to-reference-canvas') requestAddToReferenceCanvas(view);
        else if (action === 'close') requestFullscreenClose();
        else if (action === 'zoom-fit') { view.zoomMode = 'fit'; applyZoom(view); }
        else if (action === 'zoom-100' || action === 'zoom-200' || action === 'zoom-400') {
            view.zoomMode = 'manual';
            view.zoomPercent = Number(action.slice(5));
            applyZoom(view);
        } else if (action === 'sample') {
            setSampleMode(view, !view.sampleEnabled);
        } else if (action === 'fold-samples') {
            view.samplesExpanded = !view.samplesExpanded;
            renderSampleHistory(view);
        } else if (action === 'copy-sample') {
            void copySampleColor(view, Number(target.dataset.gwCoverflowSampleIndex));
        } else if (action === 'autoplay') toggleAutoplay(view);
    });
    if (view.mode === 'editor') {
        ['pointerdown', 'pointermove', 'pointerup', 'pointercancel', 'dragstart', 'dragend'].forEach(type => {
            container.addEventListener(type, event => event.stopPropagation());
        });
        container.addEventListener('dblclick', event => event.stopPropagation());
    }
    container.addEventListener('keydown', event => {
        const spacePlaybackKey=(event.key===' ' || event.code==='Space')
            && !event.ctrlKey && !event.metaKey && !event.altKey && !event.isComposing;
        const parentEditorShortcut = event.key === 'Escape'
            || event.key === '·' || event.code === 'Backquote'
            || (view.mode === 'editor' && (event.key === ' ' || event.code === 'Space'))
            || (view.mode === 'editor'
                && document.querySelector('[data-image-editor-overlay]')
                && String(event.key || '').toLowerCase() === 'e'
                && !event.ctrlKey && !event.metaKey && !event.altKey
                && !event.isComposing && !event.repeat);
        if (view.mode === 'editor' && !parentEditorShortcut && !spacePlaybackKey) event.stopPropagation();
        handleKeydown(view, event);
    });
    return container;
}

function openFullscreen(view) {
    closeFullscreen({notify: false});
    // 重新打开即视为一次真实交互：撤掉上一次关闭留下的静默监听与标记。
    clearFocusQuiet();
    const overlay = document.createElement('div');
    overlay.className = 'gw-coverflow-overlay';
    overlay.dataset.gwCoverflowOverlay = '';
    overlay.dataset.floatingFocusTrap = 'false';
    // QIN-589：舞台改纯深色实底，不再挂模糊大图与 screen 混合遮罩。
    const surface = createSurface(view);
    overlay.append(surface);
    view.overlay = overlay;
    view.previousBodyOverflow = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    document.body.append(overlay);
    fullscreenView = view;
    if (view.parent) {
        // FloatingDismissal's document capture listener normally owns
        // backdrop dismissal. A full-screen child is a body sibling of its
        // group dialog, though, so stop the child backdrop click at window
        // capture and close it through the same registered surface API. This
        // preserves the parent modal instead of treating one click as outside
        // both sibling surfaces.
        const closeNestedBackdrop = event => {
            if (event.target !== overlay) return;
            event.preventDefault();
            event.stopImmediatePropagation();
            requestFullscreenClose();
        };
        window.addEventListener('click', closeNestedBackdrop, true);
        view.removeNestedBackdropDismiss = () => {
            window.removeEventListener('click', closeNestedBackdrop, true);
        };
    }
    overlay.addEventListener('click', event => {
        if (event.target === overlay && !window.FloatingDismissal) requestFullscreenClose();
    });
    window.FloatingDismissal?.mark?.(overlay, {
        surface: 'asset-coverflow',
        kind: 'modal',
        content: surface,
        close: () => closeFullscreen({restoreFocus: true}),
        trigger: view.trigger,
        parent: view.parent,
    });
    renderSlides(view);
    refreshIcons(overlay);
    requestAnimationFrame(() => surface.querySelector('[data-gw-coverflow-action="close"]')?.focus({preventScroll: true}));
    // 舞台尺寸变化时重新计算 FIT 缩放比例。
    const canvas = view.elements.canvas;
    const filmstrip = view.elements.filmstrip;
    view.lastCanvasSize = `${canvas.clientWidth}x${canvas.clientHeight}:${filmstrip.clientWidth}`;
    view.stageResizeObserver = new ResizeObserver(() => {
        const size = `${canvas.clientWidth}x${canvas.clientHeight}:${filmstrip.clientWidth}`;
        if (view.closed || fullscreenView !== view || size === view.lastCanvasSize) return;
        view.lastCanvasSize = size;
        const radius = filmstripRadius(view);
        if (radius !== view.filmstripRadius) renderSlides(view);
        applyZoom(view);
    });
    view.stageResizeObserver.observe(canvas);
    view.stageResizeObserver.observe(filmstrip);
}

function mountEmbedded(view) {
    destroyEmbedded({notify: false});
    if (!view.host?.isConnected) {
        status(view, '无法找到素材编辑器的 Coverflow 挂载位置');
        return;
    }
    const surface = createSurface(view);
    surface.dataset.gwCoverflowEmbedded = '';
    view.host.classList.add('gw-coverflow-embedded-host');
    view.host.append(surface);
    embeddedView = view;
    renderSlides(view);
    refreshIcons(surface);
}

function open(detail) {
    const mode = detail?.mode === 'editor' ? 'editor' : 'fullscreen';
    const view = createView(detail, mode);
    if (!view.items.length) status(view, '当前素材范围没有可展示的素材');
    if (mode === 'editor') {
        closeFullscreen({notify: false});
        mountEmbedded(view);
    } else {
        openFullscreen(view);
    }
}

window.addEventListener(OPEN_EVENT, event => open(event.detail || {}));
window.addEventListener(CLOSE_EVENT, event => {
    const mode = event.detail?.mode;
    if (!mode || mode === 'fullscreen') requestFullscreenClose();
    if (!mode || mode === 'editor') destroyEmbedded();
});
