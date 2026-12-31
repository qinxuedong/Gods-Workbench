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

// QIN-707 / QIN-708：字体库独立工作区（QIN-591 延后域模块 'fonts'）。
// 顶层零 DOM 依赖：仅 import、常量、GW_DEFERRED 注册与函数声明，
// document / window / FontFace 只在函数体内访问，保证 Node 无 DOM 环境可真实 ESM import。
// 结构：左共享树面板 + 工作区顶部页签/搜索（全部字库 Browse / 已安装 Installed）
// + 中字体筛选栏 + 右虚拟滚动样张舞台（FontFace 仅按当前渲染窗口调度）。
// QIN-708：Browse 改走 /api/fonts/catalog 视口页稀疏加载，Installed 按需拉 /api/fonts/library。

import apiClient from '../../core/api-client.js'; import {
    activeTab,
    apiJsonResponse,
    assetViewRenderSeq,
    escapeAttr,
    escapeHtml,
    refreshIcons,
    renderAssetTreePanel,
    root,
    setStatus,
    updateAssetViewTopbarSubtitle,
} from '../asset-manager.js';
import { markAssetFloatingSurface } from './preview-lightbox.js';
import { GW_DEFERRED } from './state.js';

const FONTS_LIBRARY_URL = '/api/fonts/library';
const FONTS_CATALOG_URL = '/api/fonts/catalog';
const FONTS_PREVIEW_URL = '/api/fonts/preview';
const FONTS_INSTALL_URL = '/api/fonts/install';
const FONTS_INSTALLED_URL = '/api/fonts/installed';
const FONTS_SETTINGS_URL = '/api/fonts/settings';
const FONTS_MEDIA_PREFIX = '/api/asset-registry/assets/';
const FONTS_ROW_HEIGHT = 148;
const FONTS_OVERSCAN = 4;
const FONTS_FACE_LRU_LIMIT = 64;
const FONTS_STAGE_FALLBACK_VIEWPORT = 720;
const FONTS_DETAIL_SURFACE = 'asset-font-detail';
const FONTS_SETTINGS_SURFACE = 'asset-font-settings';
const FONTS_PAGE_LIMIT = 60;
const FONTS_PAGE_CACHE_LIMIT = 24;
const FONTS_PAGE_CONCURRENCY = 2;
const FONTS_SEARCH_DEBOUNCE_MS = 200;

const FONTS_CATEGORY_LABELS = {
    'sans-serif': '无衬线',
    serif: '衬线',
    display: '展示',
    handwriting: '手写',
    monospace: '等宽',
};

const FONTS_SCRIPT_LABELS = {
    latin: '拉丁',
    han: '汉字',
    japanese: '日文假名',
    korean: '谚文',
    cyrillic: '西里尔',
    greek: '希腊',
    arabic: '阿拉伯',
    hebrew: '希伯来',
    devanagari: '天城文',
    thai: '泰文',
};

const FONTS_TABS = [
    {id: 'browse', label: '全部字库', en: 'Browse'},
    {id: 'installed', label: '已安装', en: 'Installed'},
];

const FONTS_SHOW_OPTIONS = [
    {id: 'all', label: '全部字体'},
    {id: 'installed', label: '已安装'},
    {id: 'not-installed', label: '未安装'},
];

const FONTS_SOURCE_LABELS = {
    local: '本地字体',
    'google-fonts': 'Google Fonts',
    noto: 'Noto',
    'cn-fonts': '国内开源中文字体',
};

const FONTS_PRESETS = [
    {id: 'zh', label: '句式 Sentence', text: '天地玄黄 宇宙洪荒 日月盈昃 辰宿列张'},
    {id: 'zh-hans', label: '简体试排 Simplified', text: '天地玄黄，宇宙洪荒。己已巳 戊戌戍 未末 2026 年 12 月', lang: 'zh'},
    {id: 'zh-hant', label: '繁体试排 Traditional', text: '天地玄黃，宇宙洪荒。己已巳 戊戌戍 未末 ２０２６ 年 １２ 月', lang: 'zh'},
    {id: 'en', label: '字母表 Alphabet', text: 'The quick brown fox jumps over the lazy dog'},
    {id: 'num', label: '数字 Numerals', text: '0123456789 ¥$€£ 9876543210'},
    {id: 'custom', label: '自定义', text: '神工坊 Gods-Workbench 字体样张 AaBbCc 123'},
];

//: 语言筛选没有具体族时，中文家族也默认切到中文试排。
const FONTS_CHINESE_LANGUAGES = new Set(['zh', 'zh_Hans', 'zh_Hant', 'zh-hans', 'zh-hant']);
const FONTS_CHINESE_PRESET_BY_LANGUAGE = {zh_Hans: 'zh-hans', 'zh-hans': 'zh-hans', zh_Hant: 'zh-hant', 'zh-hant': 'zh-hant'};

const FONTS_WEIGHT_LABELS = {
    100: 'Thin',
    200: 'ExtraLight',
    300: 'Light',
    400: 'Regular',
    500: 'Medium',
    600: 'SemiBold',
    700: 'Bold',
    800: 'ExtraBold',
    900: 'Black',
};

const FONTS_AXIS_LABELS = {
    wght: '字重',
    wdth: '字宽',
    slnt: '倾斜',
    ital: '斜体',
    opsz: '光学尺寸',
};

let fontsFetchSeq = 0;
let fontsViewSeq = 0;
let fontsLifecycle = 'idle';
let fontsError = '';
let fontsData = {
    total: 0,
    face_total: 0,
    families: [],
    facets: {categories: [], scripts: [], languages: [], sources: []},
};
let fontsCatalog = {
    status: 'idle',
    limit: FONTS_PAGE_LIMIT,
    total: 0,
    installedTotal: 0,
    faceTotal: 0,
    pages: new Map(),
    loading: new Set(),
    queue: [],
    facets: {categories: [], scripts: [], languages: [], sources: []},
    error: '',
    signature: '',
    offline: false,
};
let fontsLibrary = {
    status: 'idle',
    total: 0,
    faceTotal: 0,
    families: [],
    facets: {categories: [], scripts: [], languages: [], sources: []},
    error: '',
};
let fontsSettings = {
    system_install_default: false,
    mirror_base_url: '',
    proxy_url: '',
    preview_cache_limit_bytes: 0,
};
let fontsSettingsOpen = false;
let fontsSettingsLoaded = false;
let fontsPreviewEnabled = false;
let fontsTab = 'browse';
let fontsFilters = {
    category: '',
    language: '',
    script: '',
    source: '',
    show: 'all',
    query: '',
};
let fontsSpecimen = {
    preset: 'zh',
    text: FONTS_PRESETS[0].text,
    size: 44,
    dirty: false,
};
let fontsScrollTop = 0;
let fontsRenderedRange = {start: -1, end: -1};
let fontsDetailFamilyId = '';
let fontsAxes = {};
let fontsFaceGeneration = 0;
let fontsListenersBound = false;
let fontsLoadingInFlight = false;
let fontsSearchTimer = null;
const fontsLoadedFaces = new Map();
const fontsPendingFaces = new Set();
const fontsFaceLru = [];
const fontsActionLocks = new Set();
const fontsPreviewFailed = new Set();
// QIN-709：统一预览队列（并发 ≤2）与显式取消，避免大体积 CJK 字体并发直下。
const fontsPreviewQueue = [];
const fontsPreviewActive = new Map();
const fontsPreviewAborts = new Set();
// QIN-709：超过该体积的字面不随窗口自动下载，改为用户显式点击预览。
const FONTS_AUTO_PREVIEW_MAX_BYTES = 8 * 1024 * 1024;
const FONTS_PREVIEW_CONCURRENCY = 2;

function fontsEmptyFacets() {
    return {categories: [], scripts: [], languages: [], sources: []};
}

function fontsFaceKey(face) {
    const explicit = String(face?.face_key || '');
    if (explicit) return explicit;
    return `${String(face?.asset_id || '')}#${Number(face?.face_index || 0)}`;
}

function fontsCssName(face) {
    if (face?.asset_id) {
        const asset = String(face.asset_id).replace(/[^a-zA-Z0-9_-]/g, '-');
        return `gwfont-${asset}-${Number(face?.face_index || 0)}`;
    }
    return `gwfont-${fontsFaceKey(face).replace(/[^a-zA-Z0-9_-]/g, '-')}`;
}

function fontsFaceUrl(face) {
    const url = String(face?.url || '');
    if (url) return url;
    return `${FONTS_MEDIA_PREFIX}${encodeURIComponent(String(face?.asset_id || ''))}/media`;
}

function fontsPrimaryFace(family) {
    const faces = Array.isArray(family?.faces) ? family.faces : [];
    const parsed = faces.filter(face => face && face.parsed !== false && (face.face_key || face.asset_id || face.sha256));
    return parsed.find(face => !face.italic && Number(face.weight_class) === 400)
        || parsed[0]
        || null;
}

function fontsFamilySearchText(family) {
    const labels = family?.language_labels && typeof family.language_labels === 'object' ? family.language_labels : {};
    const languageNames = Object.entries(labels).flatMap(([code, label]) => {
        if (typeof label === 'string') return [code, label];
        return [code, label?.zh, label?.en];
    });
    const faces = (Array.isArray(family?.faces) ? family.faces : []).map(face => [
        face?.subfamily || '',
        face?.postscript_name || '',
        face?.weight_class ?? '',
        face?.format || '',
    ].join(' '));
    return [
        family?.family_name || '',
        family?.category || '',
        FONTS_CATEGORY_LABELS[family?.category] || '',
        family?.source || '',
        FONTS_SOURCE_LABELS[family?.source] || '',
        ...(Array.isArray(family?.languages) ? family.languages : []),
        ...languageNames,
        ...(Array.isArray(family?.scripts) ? family.scripts : []),
        ...(Array.isArray(family?.scripts) ? family.scripts : []).map(code => FONTS_SCRIPT_LABELS[code] || ''),
        ...faces,
    ].filter(Boolean).join(' ').toLowerCase();
}

let fontsInstalledCache = {signature: '', families: []};

function fontsStageRowCount() {
    if (fontsTab === 'installed') return fontsInstalledFamilies().length;
    return Number(fontsCatalog.total || 0);
}

function fontsInstalledFamilies() {
    const signature = fontsSignature();
    if (fontsInstalledCache.signature === signature) return fontsInstalledCache.families;
    const needle = String(fontsFilters.query || '').trim().toLowerCase();
    const families = (Array.isArray(fontsLibrary.families) ? fontsLibrary.families : []).filter(family => {
        if (!family) return false;
        if (fontsFilters.category && family.category !== fontsFilters.category) return false;
        if (fontsFilters.language && !(Array.isArray(family.languages) && family.languages.includes(fontsFilters.language))) return false;
        if (fontsFilters.script && !(Array.isArray(family.scripts) && family.scripts.includes(fontsFilters.script))) return false;
        if (fontsFilters.source && family.source !== fontsFilters.source) return false;
        if (fontsFilters.show === 'not-installed') return false;
        if (needle && !fontsFamilySearchText(family).includes(needle)) return false;
        return true;
    });
    fontsInstalledCache = {signature, families};
    return families;
}

function fontsFamilyAt(index) {
    const position = Number(index);
    if (!Number.isFinite(position) || position < 0) return null;
    if (fontsTab === 'installed') return fontsInstalledFamilies()[position] || null;
    const limit = fontsCatalog.limit;
    const pageIndex = Math.floor(position / limit);
    const page = fontsCatalog.pages.get(pageIndex);
    if (!page || page.status !== 'ready') return null;
    return page.families[position - pageIndex * limit] || null;
}

function fontsFindFamily(familyId) {
    const id = String(familyId || '');
    if (!id) return null;
    if (fontsTab === 'installed') {
        return fontsLibrary.families.find(family => family?.family_id === id) || null;
    }
    for (const page of fontsCatalog.pages.values()) {
        if (page.status !== 'ready') continue;
        const hit = page.families.find(family => family?.family_id === id);
        if (hit) return hit;
    }
    return null;
}

function fontsCurrentFacets() {
    if (fontsTab === 'installed') return fontsLibrary.facets || fontsEmptyFacets();
    return fontsCatalog.facets || fontsEmptyFacets();
}

function fontsSignature() {
    return JSON.stringify([
        fontsFilters.category,
        fontsFilters.language,
        fontsFilters.script,
        fontsFilters.source,
        fontsFilters.show,
        fontsFilters.query,
    ]);
}

function fontsCatalogQuery(offset) {
    const params = [
        `offset=${Number(offset || 0)}`,
        `limit=${fontsCatalog.limit}`,
        `source=${encodeURIComponent(fontsFilters.source)}`,
        `q=${encodeURIComponent(fontsFilters.query)}`,
        `category=${encodeURIComponent(fontsFilters.category)}`,
        `language=${encodeURIComponent(fontsFilters.language)}`,
        `script=${encodeURIComponent(fontsFilters.script)}`,
        `show=${encodeURIComponent(fontsFilters.show)}`,
    ];
    return `${FONTS_CATALOG_URL}?${params.join('&')}`;
}

function fontsStageWindow(total) {
    const scrollEl = root.querySelector?.('[data-fonts-stage-scroll]');
    const viewport = Math.max(240, Number(scrollEl?.clientHeight || 0) || FONTS_STAGE_FALLBACK_VIEWPORT);
    const start = Math.max(0, Math.floor(fontsScrollTop / FONTS_ROW_HEIGHT) - FONTS_OVERSCAN);
    const end = Math.min(total, Math.ceil((fontsScrollTop + viewport) / FONTS_ROW_HEIGHT) + FONTS_OVERSCAN);
    return {start, end};
}

function refreshFontsIcons() {
    try {
        refreshIcons();
    } catch (_) {
        // 图标刷新失败不得影响字体工作区已渲染内容。
    }
}

function fontsFaceState(familyId) {
    const axes = fontsAxes[familyId] || {};
    const entries = Object.entries(axes);
    if (!entries.length) return '';
    return entries.map(([tag, value]) => `"${tag}" ${Number(value)}`).join(', ');
}

function fontsLoadedFaceReady(key) {
    return fontsLoadedFaces.has(key);
}

function fontsSourceBadge(family) {
    const source = String(family?.source || '');
    if (!source || source === 'local') return '';
    return `<em class="asset-fonts-badge is-source">${escapeHtml(FONTS_SOURCE_LABELS[source] || source)}</em>`;
}

function fontsFormatMb(value) {
    const bytes = Number(value || 0);
    if (!bytes) return '未知体积';
    return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

function fontsNeedsExplicitPreview(family, face) {
    if (!face) return false;
    if (String(family?.distribution || 'direct') === 'guide') return false;
    if (face.origin === 'local' || face.cached) return false;
    return fontsPreviewNeedsExplicitClick(face);
}

function renderFontsFamilyRow(family, index) {
    const faces = Array.isArray(family?.faces) ? family.faces : [];
    const guide = String(family?.distribution || 'direct') === 'guide';
    const primary = fontsPrimaryFace(family);
    const cssName = primary ? fontsCssName(primary) : '';
    const weight = primary && Number(primary.weight_class) > 0 ? Number(primary.weight_class) : 400;
    const faceKey = primary ? fontsFaceKey(primary) : '';
    const style = primary && !guide
        ? `font-family:'${escapeAttr(cssName)}', var(--gw-font-body); font-weight:${weight};${fontsFaceState(family.family_id) ? ` font-variation-settings:${escapeAttr(fontsFaceState(family.family_id))};` : ''}`
        : '';
    const formats = [...new Set(faces.map(face => String(face?.format || '').toUpperCase()).filter(Boolean))].join(' / ') || '未标注';
    const collection = faces.some(face => ['ttc', 'otc'].includes(String(face?.format || '').toLowerCase()));
    const categoryLabel = FONTS_CATEGORY_LABELS[family.category] || family.category || '未标注';
    const faceState = faceKey && fontsLoadedFaceReady(faceKey) ? 'ready' : '';
    const faceFailed = Boolean(faceKey && fontsPreviewFailed.has(faceKey));
    const needsClick = fontsNeedsExplicitPreview(family, primary);
    const cta = needsClick
        ? `<button type="button" class="hw-btn asset-fonts-preview-cta" data-fonts-preview-cta="${escapeAttr(faceKey)}" data-fonts-face-family="${escapeAttr(family.family_id)}" title="该字体体积较大，点击后才下载预览">点击预览 · 首次需下载 ${escapeHtml(fontsFormatMb(primary?.size))}</button>`
        : '';
    const guideBadge = guide ? '<em class="asset-fonts-badge is-guide">官方获取</em>' : '';
    const rowMeta = guide
        ? `目录收录 · ${escapeHtml(family.license || '许可待核')}`
        : `${faces.length} 个字面 · ${escapeHtml(formats)}${collection ? ' · 集合字体默认字面' : ''}`;
    return `<article class="asset-fonts-row${guide ? ' is-guide' : ''}" data-fonts-family-row="${escapeAttr(family.family_id)}" data-fonts-row-index="${index}" data-fonts-distribution="${escapeAttr(family?.distribution || 'direct')}" tabindex="0" aria-label="${escapeAttr(`${family.family_name || '未命名字体'} 家族详情`)}" style="height:${FONTS_ROW_HEIGHT}px">
        <header class="asset-fonts-row-head">
            <div class="asset-fonts-row-title">
                <strong>${escapeHtml(family.family_name || '未命名字体')}</strong>
                <span>${escapeHtml(categoryLabel)} · ${rowMeta}</span>
            </div>
            <div class="asset-fonts-row-actions">
                ${family.installed ? '<em class="asset-fonts-badge is-installed">已安装</em>' : '<em class="asset-fonts-badge">未安装</em>'}
                ${guideBadge}
                ${fontsSourceBadge(family)}
                <em class="asset-fonts-badge is-face-error" data-fonts-face-error-key="${escapeAttr(faceKey)}"${faceFailed ? '' : ' hidden'}>预览失败</em>
                ${(Array.isArray(family.variable_axes) && family.variable_axes.length) ? '<em class="asset-fonts-badge is-variable">可变字体</em>' : ''}
                ${cta}
                <button type="button" class="hw-btn asset-fonts-detail-btn" data-fonts-detail-open="${escapeAttr(family.family_id)}"><i data-lucide="info"></i><span>详情</span></button>
            </div>
        </header>
        <p class="asset-fonts-row-specimen" data-fonts-face-key="${escapeAttr(faceKey)}" data-fonts-face-family="${escapeAttr(family.family_id)}" data-fonts-face-state="${faceState}" style="${style}">${escapeHtml(fontsSpecimen.text || FONTS_PRESETS[0].text)}</p>
    </article>`;
}

function fontsSkeletonRow(index) {
    return `<div class="asset-fonts-skeleton-row" data-fonts-skeleton="${index}" style="height:${FONTS_ROW_HEIGHT}px" aria-hidden="true"></div>`;
}

function paintFontsStageWindow(visibleCount, start, end, force = false) {
    const rowsEl = root.querySelector?.('[data-fonts-stage-rows]');
    if (!rowsEl) return;
    if (!force && fontsRenderedRange.start === start && fontsRenderedRange.end === end) return;
    fontsRenderedRange = {start, end};
    rowsEl.style.transform = `translateY(${start * FONTS_ROW_HEIGHT}px)`;
    const parts = [];
    for (let index = start; index < end; index += 1) {
        const family = fontsFamilyAt(index);
        parts.push(family ? renderFontsFamilyRow(family, index) : fontsSkeletonRow(index));
    }
    rowsEl.innerHTML = parts.join('');
    scheduleFontsVisibleFaces();
    refreshFontsIcons();
    ensureFontsCatalogPages(start, end);
}

function paintFontsStageRows() {
    const scrollEl = root.querySelector?.('[data-fonts-stage-scroll]');
    if (!scrollEl) return;
    const total = fontsStageRowCount();
    paintFontsMatchedCount();
    fontsRenderedRange = {start: -1, end: -1};
    const loading = fontsTab === 'installed'
        ? fontsLibrary.status === 'loading'
        : fontsCatalog.status === 'loading';
    const error = fontsTab === 'installed' ? fontsLibrary.error : fontsCatalog.error;
    const lifecycle = fontsLifecycle === 'idle' ? 'loading' : fontsLifecycle;
    let markup = '';
    if (lifecycle === 'loading' && !total) {
        markup = '<div class="asset-fonts-state" data-fonts-loading role="status"><i data-lucide="loader-circle"></i><strong>正在读取字库索引…</strong><span>合并本地、已安装与在线字体家族</span></div>';
    } else if (lifecycle === 'error' && !total) {
        markup = `<div class="asset-fonts-state is-error" data-fonts-error role="alert"><i data-lucide="triangle-alert"></i><strong>字体库加载失败</strong><span>${escapeHtml(fontsError || error || '请稍后重试')}</span><button class="hw-btn hw-btn-gold" type="button" data-fonts-retry>重试</button></div>`;
    } else if (fontsFilters.show === 'not-installed' && !total && !loading) {
        markup = '<div class="asset-fonts-state" data-fonts-not-installed-empty><i data-lucide="cloud-download"></i><strong>未安装的在线字体需先获取预览或安装</strong><span>切换「全部字体」可浏览在线字库索引</span></div>';
    } else if (!total && !loading) {
        markup = '<div class="asset-fonts-state" data-fonts-empty><i data-lucide="type"></i><strong>没有匹配的字体家族</strong><span>可清空筛选或搜索关键词后重试</span></div>';
    } else {
        markup = `<div class="asset-fonts-stage-spacer" data-fonts-stage-spacer style="height:${fontsStageRowCount() * FONTS_ROW_HEIGHT}px"><div class="asset-fonts-stage-rows" data-fonts-stage-rows></div></div>`;
    }
    scrollEl.innerHTML = markup;
    if (total) {
        const {start, end} = fontsStageWindow(total);
        paintFontsStageWindow(total, start, end, true);
    }
    scrollEl.scrollTop = fontsScrollTop;
    refreshFontsIcons();
}

function handleFontsStageScroll(event) {
    const scrollEl = event?.target;
    if (!scrollEl?.matches?.('[data-fonts-stage-scroll]')) return;
    if (activeTab !== 'fonts') return;
    fontsScrollTop = Math.max(0, Number(scrollEl.scrollTop || 0));
    const total = fontsStageRowCount();
    if (!total) return;
    const {start, end} = fontsStageWindow(total);
    paintFontsStageWindow(total, start, end);
}

function trimFontsCatalogPages() {
    if (fontsCatalog.pages.size <= FONTS_PAGE_CACHE_LIMIT) return;
    const currentPage = Math.floor(fontsScrollTop / FONTS_ROW_HEIGHT / fontsCatalog.limit);
    const candidates = [...fontsCatalog.pages.keys()]
        .filter(pageIndex => !fontsCatalog.loading.has(pageIndex))
        .sort((left, right) => Math.abs(right - currentPage) - Math.abs(left - currentPage));
    while (fontsCatalog.pages.size > FONTS_PAGE_CACHE_LIMIT && candidates.length) {
        const pageIndex = candidates.shift();
        fontsCatalog.pages.delete(pageIndex);
    }
}

function pumpFontsCatalogQueue() {
    while (fontsCatalog.loading.size < FONTS_PAGE_CONCURRENCY && fontsCatalog.queue.length) {
        const pageIndex = fontsCatalog.queue.shift();
        void fetchFontsCatalogPage(pageIndex);
    }
}

function ensureFontsCatalogPages(start, end) {
    if (fontsTab !== 'browse' || fontsCatalog.status === 'idle') return;
    const limit = fontsCatalog.limit;
    const first = Math.max(0, Math.floor(start / limit));
    const last = Math.max(first, Math.floor(Math.max(0, end - 1) / limit));
    for (let pageIndex = first; pageIndex <= last; pageIndex += 1) {
        if (pageIndex * limit >= fontsCatalog.total) break;
        const page = fontsCatalog.pages.get(pageIndex);
        if (page && (page.status === 'ready' || page.status === 'error')) continue;
        if (fontsCatalog.loading.has(pageIndex) || fontsCatalog.queue.includes(pageIndex)) continue;
        fontsCatalog.queue.push(pageIndex);
    }
    pumpFontsCatalogQueue();
    trimFontsCatalogPages();
}

async function fetchFontsCatalogPage(pageIndex) {
    const seq = fontsFetchSeq;
    const signature = fontsCatalog.signature;
    fontsCatalog.loading.add(pageIndex);
    try {
        const response = await apiClient.fetch(fontsCatalogQuery(pageIndex * fontsCatalog.limit), {
            method: 'GET',
            credentials: 'same-origin',
            headers: {Accept: 'application/json'},
        });
        const payload = await apiJsonResponse(response);
        if (seq !== fontsFetchSeq || signature !== fontsCatalog.signature) return;
        if (activeTab !== 'fonts' || fontsTab !== 'browse') return;
        const families = Array.isArray(payload?.families) ? payload.families : [];
        fontsCatalog.pages.set(pageIndex, {status: 'ready', families});
        if (pageIndex === 0) {
            fontsCatalog.status = 'ready';
            fontsCatalog.error = '';
            fontsCatalog.total = Number(payload?.total || 0);
            fontsCatalog.installedTotal = Number(payload?.installed_total || 0);
            fontsCatalog.faceTotal = Number(payload?.face_total || 0);
            fontsCatalog.facets = normalizeFontsFacets(payload?.facets);
            fontsCatalog.offline = Boolean(payload?.offline);
            fontsData = {
                total: fontsCatalog.total,
                face_total: fontsCatalog.faceTotal,
                families,
                facets: fontsCatalog.facets,
            };
            fontsLifecycle = 'ready';
            fontsError = '';
            pruneFontsFilters();
        }
        paintFontsTopbar();
        paintFontsFilterSections();
        paintFontsStageChrome();
        paintFontsFooter();
        paintFontsStageRows();
        if (pageIndex === 0) notifyFontsTopbarSubtitle();
    } catch (error) {
        if (seq !== fontsFetchSeq || signature !== fontsCatalog.signature) return;
        fontsCatalog.pages.set(pageIndex, {status: 'error', families: []});
        if (pageIndex === 0) {
            fontsCatalog.status = 'error';
            fontsCatalog.error = String(error?.message || '字体库加载失败');
            fontsCatalog.total = 0;
            fontsCatalog.installedTotal = 0;
            fontsLifecycle = 'error';
            fontsError = fontsCatalog.error;
            setStatus?.('字体库加载失败', {tone: 'error'});
        }
        paintFontsWorkspace();
    } finally {
        fontsCatalog.loading.delete(pageIndex);
        pumpFontsCatalogQueue();
    }
}

async function fetchFontsCatalogFirstPage() {
    fontsCatalog.pages.clear();
    fontsCatalog.loading.clear();
    fontsCatalog.queue.length = 0;
    fontsCatalog.status = 'loading';
    fontsCatalog.signature = fontsSignature();
    const seq = ++fontsFetchSeq;
    fontsLoadingInFlight = true;
    fontsLifecycle = fontsLifecycle === 'error' ? 'loading' : fontsLifecycle;
    paintFontsWorkspace();
    await fetchFontsCatalogPage(0);
    if (seq === fontsFetchSeq) fontsLoadingInFlight = false;
}

async function fetchFontsLibrary() {
    const seq = fontsFetchSeq;
    fontsLibrary.status = 'loading';
    fontsLibrary.error = '';
    paintFontsWorkspace();
    try {
        const response = await apiClient.fetch(FONTS_LIBRARY_URL, {
            method: 'GET',
            credentials: 'same-origin',
            headers: {Accept: 'application/json'},
        });
        const payload = await apiJsonResponse(response);
        if (seq !== fontsFetchSeq || activeTab !== 'fonts' || fontsTab !== 'installed') return;
        fontsLibrary.status = 'ready';
        fontsLibrary.total = Number(payload?.total || 0);
        fontsLibrary.faceTotal = Number(payload?.face_total || 0);
        fontsLibrary.families = Array.isArray(payload?.families) ? payload.families : [];
        fontsLibrary.facets = normalizeFontsFacets(payload?.facets);
        fontsInstalledCache = {signature: '', families: []};
        paintFontsWorkspace();
    } catch (error) {
        if (seq !== fontsFetchSeq || activeTab !== 'fonts') return;
        fontsLibrary.status = 'error';
        fontsLibrary.error = String(error?.message || '字体库加载失败');
        paintFontsWorkspace();
        setStatus?.('字体库加载失败', {tone: 'error'});
    }
}

function fontsMarkFaceState(key, state) {
    const nodes = root.querySelectorAll?.('[data-fonts-face-key]') || [];
    for (const node of nodes) {
        if (node.dataset?.fontsFaceKey !== key) continue;
        node.dataset.fontsFaceState = state;
        node.classList?.toggle?.('is-face-ready', state === 'ready');
        node.classList?.toggle?.('is-face-error', state === 'error');
        node.classList?.toggle?.('is-face-downloading', state === 'downloading');
    }
    // 失败必须可见：详情状态文案、详情重试按钮、行内失败徽标同步切换。
    for (const node of root.querySelectorAll?.('[data-fonts-face-status-key]') || []) {
        if (node.dataset?.fontsFaceStatusKey !== key) continue;
        const failed = state === 'error';
        node.classList?.toggle?.('is-error', failed);
        node.classList?.toggle?.('is-downloading', state === 'downloading');
        if (state === 'downloading') {
            node.textContent = '下载中…';
        } else {
            node.textContent = failed ? '预览失败' : String(node.dataset?.fontsFaceStatusLabel || '');
        }
    }
    for (const node of root.querySelectorAll?.('[data-fonts-face-retry]') || []) {
        if (node.dataset?.fontsFaceRetry !== key) continue;
        if (state === 'error') node.removeAttribute?.('hidden');
        else node.setAttribute?.('hidden', '');
    }
    for (const node of root.querySelectorAll?.('[data-fonts-face-error-key]') || []) {
        if (node.dataset?.fontsFaceErrorKey !== key) continue;
        if (state === 'error') node.removeAttribute?.('hidden');
        else node.setAttribute?.('hidden', '');
    }
}

function fontsEvictFaces() {
    if (fontsFaceLru.length <= FONTS_FACE_LRU_LIMIT) return;
    const visibleKeys = new Set();
    for (const node of root.querySelectorAll?.('[data-fonts-face-key]') || []) {
        const key = node.dataset?.fontsFaceKey;
        if (key) visibleKeys.add(key);
    }
    let guard = 0;
    while (fontsFaceLru.length > FONTS_FACE_LRU_LIMIT && guard < fontsFaceLru.length) {
        guard += 1;
        const key = fontsFaceLru[0];
        if (visibleKeys.has(key)) {
            fontsFaceLru.push(fontsFaceLru.shift());
            continue;
        }
        fontsFaceLru.shift();
        const entry = fontsLoadedFaces.get(key);
        fontsLoadedFaces.delete(key);
        if (entry && typeof document !== 'undefined' && document.fonts?.delete) {
            try { document.fonts.delete(entry.fontFace); } catch (_) {}
        }
    }
}

async function fontsRemoteFaceUrl(face, generation, familyId, signal) {
    const response = await apiClient.fetch(FONTS_PREVIEW_URL, {
        method: 'POST',
        credentials: 'same-origin',
        headers: {Accept: 'application/json', 'Content-Type': 'application/json'},
        body: JSON.stringify({family_id: String(familyId || ''), face_key: fontsFaceKey(face)}),
        signal,
    });
    if (generation !== fontsFaceGeneration) return '';
    const payload = await apiJsonResponse(response);
    return String(payload?.url || '');
}

function fontsAttachFace(face, generation, url) {
    const key = fontsFaceKey(face);
    const cssName = fontsCssName(face);
    const weight = Number(face.weight_class) > 0 ? Number(face.weight_class) : 400;
    let fontFace;
    try {
        fontFace = new FontFace(cssName, `url("${url || fontsFaceUrl(face)}")`, {
            weight: String(weight),
            style: face.italic ? 'italic' : 'normal',
        });
    } catch (_) {
        fontsPendingFaces.delete(key);
        fontsMarkFaceState(key, 'error');
        return;
    }
    fontFace.load().then(loaded => {
        fontsPendingFaces.delete(key);
        if (generation !== fontsFaceGeneration || activeTab !== 'fonts') {
            // 过期代际：不写入 document.fonts；若该 face 仍在可视窗内，用当前代际重排一次。
            if (activeTab === 'fonts') scheduleFontsVisibleFaces();
            return;
        }
        try { document.fonts.add(loaded); } catch (_) {}
        fontsLoadedFaces.set(key, {fontFace: loaded, cssName});
        fontsFaceLru.push(key);
        fontsEvictFaces();
        fontsMarkFaceState(key, 'ready');
    }).catch(() => {
        fontsPendingFaces.delete(key);
        if (generation !== fontsFaceGeneration) return;
        fontsMarkFaceState(key, 'error');
    });
}

function fontsPreviewAbortAll() {
    for (const controller of fontsPreviewAborts) {
        try {
            controller.abort();
        } catch (_) {
            // 取消失败不影响后续队列清理。
        }
    }
    fontsPreviewAborts.clear();
}

function fontsCancelPreviewWork() {
    // 只作废在途请求与等待队列，已加载 FontFace 保留（样张/字号变更后继续可用）。
    fontsFaceGeneration += 1;
    fontsPreviewQueue.length = 0;
    fontsPreviewActive.clear();
    fontsPendingFaces.clear();
    fontsPreviewAbortAll();
}

function fontsInvalidateFaces() {
    fontsCancelPreviewWork();
    fontsReleaseAllFaces();
}

function fontsPreviewNeedsExplicitClick(face) {
    return Number(face?.size || 0) > FONTS_AUTO_PREVIEW_MAX_BYTES;
}

function fontsPreviewCtaLabel(face) {
    return `点击预览 · 首次需下载 ${fontsFormatMb(face?.size)}`;
}

function fontsSetPreviewDownloading(key, face, active) {
    // 确定性「下载中 · 体积」反馈（同步 POST 无进度，绝不伪造百分比）。
    for (const node of root.querySelectorAll?.('[data-fonts-preview-cta]') || []) {
        if (node.dataset?.fontsPreviewCta !== key) continue;
        if (active) {
            node.classList?.add?.('is-preview-downloading');
            node.textContent = `下载中 · ${fontsFormatMb(face?.size)}`;
            node.setAttribute?.('aria-busy', 'true');
            if ('disabled' in node) node.disabled = true;
        } else {
            node.classList?.remove?.('is-preview-downloading');
            node.textContent = fontsPreviewCtaLabel(face);
            node.removeAttribute?.('aria-busy');
            if ('disabled' in node) node.disabled = false;
        }
    }
}

function fontsEnqueuePreview(face, familyId, options = {}) {
    const explicit = Boolean(options.explicit);
    if (!face || face.parsed === false) return;
    if (!(face.face_key || face.asset_id || face.sha256)) return;
    if (typeof document === 'undefined' || typeof FontFace === 'undefined' || !document.fonts) return;
    const origin = String(face.origin || 'local');
    if (origin !== 'local' && !fontsPreviewEnabled) return;
    // 大体积 CJK 字面不随渲染窗口自动下载，必须由用户显式点击。
    if (!explicit && origin !== 'local' && !face.cached && fontsPreviewNeedsExplicitClick(face)) return;
    const key = fontsFaceKey(face);
    if (fontsLoadedFaces.has(key) || fontsPendingFaces.has(key) || fontsPreviewFailed.has(key)) return;
    if (fontsPreviewQueue.some(item => item.key === key)) return;
    if (fontsPreviewActive.has(key)) return;
    fontsPendingFaces.add(key);
    if (origin === 'local' || face.cached) {
        // 本地/已缓存字面直接同步挂载，保持改动前的立即加载时序（不进并发队列）。
        fontsAttachFace(face, fontsFaceGeneration, '');
        return;
    }
    fontsPreviewQueue.push({key, face, familyId: String(familyId || ''), generation: fontsFaceGeneration});
    fontsPumpPreviewQueue();
}

function fontsPumpPreviewQueue() {
    while (fontsPreviewActive.size < FONTS_PREVIEW_CONCURRENCY && fontsPreviewQueue.length) {
        const item = fontsPreviewQueue.shift();
        if (item.generation !== fontsFaceGeneration) {
            fontsPendingFaces.delete(item.key);
            continue;
        }
        fontsPreviewActive.set(item.key, item);
        fontsRunPreview(item).catch(() => {
            fontsPendingFaces.delete(item.key);
            fontsMarkFaceState(item.key, 'error');
        }).finally(() => {
            // 按 item 身份收尾：取消后同 key 重新入队时不得误删新的活跃项。
            if (fontsPreviewActive.get(item.key) === item) fontsPreviewActive.delete(item.key);
            fontsPumpPreviewQueue();
        });
    }
}

async function fontsRunPreview(item) {
    const {key, face, familyId, generation} = item;
    const origin = String(face.origin || 'local');
    if (generation !== fontsFaceGeneration) {
        fontsPendingFaces.delete(key);
        return;
    }
    if (origin !== 'local' && !fontsPreviewEnabled) {
        fontsPendingFaces.delete(key);
        return;
    }
    if (origin === 'local' || face.cached) {
        fontsAttachFace(face, generation, '');
        return;
    }
    const controller = typeof AbortController !== 'undefined' ? new AbortController() : null;
    if (controller) fontsPreviewAborts.add(controller);
    // 同步 POST 无进度：只给确定性「下载中 · 体积」，绝不显示百分比。
    fontsMarkFaceState(key, 'downloading');
    fontsSetPreviewDownloading(key, face, true);
    try {
        const url = await fontsRemoteFaceUrl(face, generation, familyId, controller?.signal);
        if (generation !== fontsFaceGeneration || activeTab !== 'fonts') {
            fontsPendingFaces.delete(key);
            return;
        }
        if (!url) {
            fontsPendingFaces.delete(key);
            fontsPreviewFailed.add(key);
            fontsMarkFaceState(key, 'error');
            return;
        }
        fontsAttachFace(face, generation, url);
    } catch (error) {
        fontsPendingFaces.delete(key);
        // 取消不算失败：不写 fontsPreviewFailed，重来可选。
        if (error?.name === 'AbortError' || generation !== fontsFaceGeneration) {
            fontsMarkFaceState(key, '');
            return;
        }
        fontsPreviewFailed.add(key);
        fontsMarkFaceState(key, 'error');
    } finally {
        if (controller) fontsPreviewAborts.delete(controller);
        fontsSetPreviewDownloading(key, face, false);
        if (!fontsLoadedFaces.has(key) && !fontsPreviewFailed.has(key)) fontsMarkFaceState(key, '');
    }
}

function fontsLoadFace(face, generation, familyId) {
    // 兼容既有调用点：所有入口统一入队，不允许绕过并发上限。
    fontsEnqueuePreview(face, familyId);
}

function fontsRetryFace(familyId, faceKey) {
    const key = String(faceKey || '');
    if (!key) return;
    // 重试必须先清掉失败标记，否则 fontsLoadFace 会因命中该集合直接返回。
    fontsPreviewFailed.delete(key);
    fontsMarkFaceState(key, '');
    const family = fontsFindFamily(familyId);
    const face = (family?.faces || []).find(item => fontsFaceKey(item) === key);
    if (!face) return;
    fontsPreviewEnabled = true;
    paintFontsStageChrome();
    // 重试与「点击预览」同权：显式触发，可越过体积阈值但仍受并发 ≤2 约束。
    fontsEnqueuePreview(face, familyId, {explicit: true});
}

function scheduleFontsVisibleFaces() {
    if (activeTab !== 'fonts') return;
    const generation = fontsFaceGeneration;
    // 【QIN-707 审核 B2】仅对当前渲染窗口（start..end，含 overscan）调度默认字面，
    // 不遍历全部筛选结果；离开窗口的家族交由 LRU（上限 64）淘汰。
    const start = Math.max(0, Number(fontsRenderedRange.start));
    const end = Math.max(start, Number(fontsRenderedRange.end));
    for (let index = start; index < end; index += 1) {
        const family = fontsFamilyAt(index);
        if (!family) continue;
        const primary = fontsPrimaryFace(family);
        if (primary) fontsLoadFace(primary, generation, family.family_id);
    }
    if (fontsDetailFamilyId) {
        const family = fontsFindFamily(fontsDetailFamilyId);
        if (family) {
            for (const face of Array.isArray(family.faces) ? family.faces : []) {
                fontsLoadFace(face, generation, family.family_id);
            }
        }
    }
}

function fontsReleaseAllFaces() {
    if (typeof document !== 'undefined' && document.fonts?.delete) {
        for (const entry of fontsLoadedFaces.values()) {
            try { document.fonts.delete(entry.fontFace); } catch (_) {}
        }
    }
    fontsLoadedFaces.clear();
    fontsFaceLru.length = 0;
    fontsPendingFaces.clear();
    // 失败标记不在此清理：换页/筛选重绘后仍需保留「预览失败 + 重试」入口，
    // 离页时由 cancelFontsAsyncOperations 统一清理。
}

function fontsFilterChip(kind, value, label, count, extra = '') {
    const active = String(fontsFilters[kind] || '') === String(value);
    return `<button type="button" class="asset-fonts-chip ${active ? 'is-active' : ''}" data-fonts-filter-${kind}="${escapeAttr(value)}" aria-pressed="${active}" ${extra}><span>${escapeHtml(label)}</span><small>${Number(count || 0)}</small></button>`;
}

function renderFontsFilterSections() {
    const facets = fontsCurrentFacets();
    const categories = [`<button type="button" class="asset-fonts-chip ${fontsFilters.category ? '' : 'is-active'}" data-fonts-filter-category="" aria-pressed="${fontsFilters.category ? 'false' : 'true'}"><span>全部</span><small>${Number(fontsStageRowCount() || 0)}</small></button>`]
        .concat((Array.isArray(facets.categories) ? facets.categories : [])
            .map(item => fontsFilterChip('category', item.id, FONTS_CATEGORY_LABELS[item.id] || item.id, item.count)))
        .join('');
    const languages = (Array.isArray(facets.languages) ? facets.languages : [])
        .map(item => fontsFilterChip(
            'language',
            item.id,
            `${item.label_zh || item.id}${item.label_en ? ` / ${item.label_en}` : ''}`,
            item.count,
            `title="${escapeAttr(`${item.label_zh || item.id} / ${item.label_en || item.id}`)}" data-fonts-language-code="${escapeAttr(item.id)}" data-fonts-language-zh="${escapeAttr(item.label_zh || item.id)}" data-fonts-language-en="${escapeAttr(item.label_en || item.id)}"`,
        ))
        .join('') || '<span class="asset-fonts-filter-empty">暂无语言</span>';
    const scripts = (Array.isArray(facets.scripts) ? facets.scripts : [])
        .map(item => fontsFilterChip('script', item.id, FONTS_SCRIPT_LABELS[item.id] || item.id, item.count))
        .join('') || '<span class="asset-fonts-filter-empty">暂无文字系统</span>';
    const sources = (Array.isArray(facets.sources) ? facets.sources : [])
        .map(item => fontsFilterChip('source', item.id, FONTS_SOURCE_LABELS[item.id] || item.id, item.count))
        .join('') || '<span class="asset-fonts-filter-empty">暂无来源</span>';
    const showOptions = FONTS_SHOW_OPTIONS.map(item => {
        const active = fontsFilters.show === item.id;
        return `<button type="button" class="asset-fonts-chip ${active ? 'is-active' : ''}" data-fonts-filter-show="${escapeAttr(item.id)}" aria-pressed="${active}"><span>${escapeHtml(item.label)}</span></button>`;
    }).join('');
    const hasFilter = Boolean(fontsFilters.category || fontsFilters.language || fontsFilters.script || fontsFilters.source || fontsFilters.query || fontsFilters.show !== 'all');
    const systemChecked = fontsSettings.system_install_default ? 'true' : 'false';
    return `<section class="asset-fonts-filter-group" aria-label="分类"><h4>分类</h4><div class="asset-fonts-chip-list">${categories}</div></section>
        <section class="asset-fonts-filter-group" aria-label="语言"><h4>语言</h4><div class="asset-fonts-chip-list">${languages}</div></section>
        <section class="asset-fonts-filter-group" aria-label="文字"><h4>文字</h4><div class="asset-fonts-chip-list">${scripts}</div></section>
        <section class="asset-fonts-filter-group" aria-label="来源"><h4>来源</h4><div class="asset-fonts-chip-list">${sources}</div></section>
        <section class="asset-fonts-filter-group" aria-label="显示"><h4>显示</h4><div class="asset-fonts-chip-list">${showOptions}</div></section>
        <section class="asset-fonts-filter-group" aria-label="系统字体"><h4>系统字体</h4>
            <button type="button" class="asset-fonts-switch ${fontsSettings.system_install_default ? 'is-on' : ''}" role="switch" aria-checked="${systemChecked}" data-fonts-system-fonts title="${fontsSettings.system_install_default ? '新安装默认写入系统字体目录' : '新安装默认仅本工作区可用'}" aria-label="新安装默认同步到系统字体目录：${fontsSettings.system_install_default ? '已开启' : '已关闭'}"><span class="asset-fonts-switch-track" aria-hidden="true"></span><span class="asset-fonts-switch-copy"><strong>系统字体</strong><small>${fontsSettings.system_install_default ? '已开启 · 新安装写入系统字体目录' : '默认关闭 · 仅本工作区可用'}</small></span></button>
        </section>
        ${hasFilter ? '<button type="button" class="hw-btn asset-fonts-filter-clear" data-fonts-filter-clear><i data-lucide="filter-x"></i><span>清空筛选</span></button>' : ''}`;
}

function paintFontsFilterSections() {
    const host = root.querySelector?.('[data-fonts-filter-sections]');
    if (!host) return;
    host.innerHTML = renderFontsFilterSections();
    refreshFontsIcons();
}

function renderFontsStageToolbar() {
    const presets = FONTS_PRESETS.map(preset => {
        const active = fontsSpecimen.preset === preset.id;
        return `<button type="button" class="asset-fonts-preset ${active ? 'is-active' : ''}" data-fonts-preset="${escapeAttr(preset.id)}" aria-pressed="${active}">${escapeHtml(preset.label)}</button>`;
    }).join('');
    const size = Number(fontsSpecimen.size) || 44;
    const matched = fontsStageRowCount();
    const previewChecked = fontsPreviewEnabled ? 'true' : 'false';
    return `<div class="asset-fonts-toolbar">
        <div class="asset-fonts-presets" role="group" aria-label="样张预设">${presets}</div>
        <label class="asset-fonts-specimen-input"><span>样张文本</span><input type="text" data-fonts-specimen-text value="${escapeAttr(fontsSpecimen.text)}" maxlength="120" aria-label="样张文本" placeholder="输入要预览的文字"></label>
        <label class="asset-fonts-size"><span>字号</span><input type="range" min="14" max="120" step="1" value="${size}" data-fonts-size aria-label="样张字号"><output data-fonts-size-value>${size}px</output></label>
        <button type="button" class="asset-fonts-switch asset-fonts-preview-toggle ${fontsPreviewEnabled ? 'is-on' : ''}" role="switch" aria-checked="${previewChecked}" data-fonts-preview-toggle title="开启后按渲染窗口下载在线字体预览"><span class="asset-fonts-switch-track" aria-hidden="true"></span><span class="asset-fonts-switch-copy"><strong>在线预览</strong><small>默认关闭 · 开启后按窗口下载</small></span></button>
        <span class="asset-fonts-toolbar-count">当前筛选 <strong data-fonts-matched="${matched}">${matched.toLocaleString('zh-CN')}</strong> 个家族</span>
        <button class="hw-btn asset-fonts-settings-btn" type="button" data-fonts-settings-open title="字体设置" aria-label="字体设置"><i data-lucide="settings"></i><span>设置</span></button>
        <button class="hw-btn asset-fonts-refresh" type="button" data-fonts-refresh title="刷新字体库" aria-label="刷新字体库"><i data-lucide="refresh-cw"></i><span>刷新</span></button>
    </div>`;
}

function paintFontsMatchedCount() {
    const matched = fontsStageRowCount();
    const node = root.querySelector?.('[data-fonts-matched]');
    if (!node) return;
    node.setAttribute?.('data-fonts-matched', String(matched));
    node.textContent = matched.toLocaleString('zh-CN');
}

function paintFontsStageChrome() {
    const host = root.querySelector?.('[data-fonts-stage-toolbar]');
    if (!host) return;
    host.innerHTML = renderFontsStageToolbar();
    refreshFontsIcons();
}

function renderFontsFooter() {
    const total = fontsStageRowCount();
    const faceTotal = fontsTab === 'installed'
        ? Number(fontsLibrary.faceTotal || 0)
        : Number(fontsCatalog.faceTotal || 0);
    const scope = fontsTab === 'installed' ? '已安装托管字体' : '本地 + 在线字库索引';
    const offline = fontsCatalog.offline
        ? '<em class="asset-fonts-offline" data-fonts-offline-hint>离线模式：仅显示索引与已缓存字面</em>'
        : '';
    return `<span>共 <strong data-fonts-total="${total}">${total.toLocaleString('zh-CN')}</strong> 个家族</span><span>${faceTotal.toLocaleString('zh-CN')} 个字面 · ${scope}</span>${offline}`;
}

function paintFontsFooter() {
    const host = root.querySelector?.('[data-fonts-footer]');
    if (!host) return;
    host.innerHTML = renderFontsFooter();
}

function renderFontsHeading() {
    const subtitle = fontsLifecycle === 'ready'
        ? `字体库 · ${Number(fontsCatalog.total || 0).toLocaleString('zh-CN')} 个家族`
        : '字体库';
    return `<div class="content-toolbar registry-toolbar asset-fonts-heading"><div class="content-heading"><strong>字体库</strong><span>${escapeHtml(subtitle)}</span></div></div>`;
}

function renderFontsTopbarMarkup() {
    const tabs = FONTS_TABS.map(tab => {
        const active = fontsTab === tab.id;
        return `<button type="button" class="asset-fonts-tab ${active ? 'is-active' : ''}" role="tab" data-fonts-tab="${escapeAttr(tab.id)}" aria-selected="${active}" title="${escapeAttr(`${tab.label}（${tab.en}）`)}"><span>${escapeHtml(tab.label)}</span><em>${escapeHtml(tab.en)}</em><small data-fonts-tab-count="${escapeAttr(tab.id)}">0</small></button>`;
    }).join('');
    return `<div class="asset-fonts-topbar" data-fonts-topbar>
        <div class="asset-fonts-tabs" role="tablist" aria-label="字库范围">${tabs}</div>
        <label class="asset-fonts-top-search"><i data-lucide="search"></i><input type="search" data-fonts-search value="${escapeAttr(fontsFilters.query)}" placeholder="按字体家族名称搜索" aria-label="搜索字体家族"></label>
    </div>`;
}

function fontsTabCounts() {
    const browse = Number(fontsCatalog.total || 0);
    const installed = fontsCatalog.status === 'ready'
        ? Number(fontsCatalog.installedTotal || 0)
        : Number(fontsLibrary.total || 0);
    return {browse, installed};
}

function paintFontsTopbar() {
    const counts = fontsTabCounts();
    const tabs = root.querySelectorAll?.('[data-fonts-tab]') || [];
    for (const tab of tabs) {
        const id = tab.dataset?.fontsTab || '';
        const active = id === fontsTab;
        tab.classList?.toggle?.('is-active', active);
        tab.setAttribute?.('aria-selected', String(active));
        const count = tab.querySelector?.('[data-fonts-tab-count]');
        if (count) count.textContent = String(Number(counts[id] || 0));
    }
    const searchInput = root.querySelector?.('[data-fonts-search]');
    if (searchInput && searchInput.value !== fontsFilters.query) searchInput.value = fontsFilters.query;
}

function paintFontsWorkspace() {
    const layout = root.querySelector?.('[data-fonts-layout]');
    if (!layout) return;
    paintFontsTopbar();
    paintFontsFilterSections();
    paintFontsStageChrome();
    paintFontsStageRows();
    paintFontsFooter();
    syncFontsDetail();
    syncFontsSettings();
}

function repaintFontsStageList() {
    if (fontsTab === 'installed' && fontsLibrary.status === 'ready') {
        // 已安装集合很小且完整在前端：页内筛选/搜索只重排，不重复请求 /library。
        fontsScrollTop = 0;
        fontsInvalidateFaces();
        paintFontsWorkspace();
        return;
    }
    const signature = fontsSignature();
    const tabReady = fontsTab === 'installed'
        ? fontsLibrary.status === 'ready'
        : (fontsCatalog.status === 'ready' && fontsCatalog.pages.has(0));
    if (signature === fontsCatalog.signature && tabReady) {
        // 同签名重复操作不产生冗余请求（服务器端筛选下每次真实变更才 +1）。
        fontsScrollTop = 0;
        fontsInvalidateFaces();
        paintFontsWorkspace();
        return;
    }
    fontsScrollTop = 0;
    fontsInvalidateFaces();
    fontsFetchSeq += 1;
    fontsCatalog.signature = fontsSignature();
    fontsCatalog.pages.clear();
    fontsCatalog.loading.clear();
    fontsCatalog.queue.length = 0;
    const scrollEl = root.querySelector?.('[data-fonts-stage-scroll]');
    if (scrollEl) scrollEl.scrollTop = 0;
    if (fontsTab === 'installed') {
        fontsLibrary.status = 'loading';
        paintFontsWorkspace();
        void fetchFontsLibrary();
        return;
    }
    fontsCatalog.total = 0;
    fontsCatalog.faceTotal = 0;
    fontsCatalog.status = 'loading';
    paintFontsWorkspace();
    void fetchFontsCatalogFirstPage();
}

function notifyFontsTopbarSubtitle() {
    if (typeof document === 'undefined' || !document.documentElement.classList.contains('vault-shell-embedded')) return;
    const seq = fontsViewSeq;
    if (!seq || seq !== assetViewRenderSeq || activeTab !== 'fonts') return;
    updateAssetViewTopbarSubtitle(seq, `字体库 · ${Number(fontsCatalog.total || 0).toLocaleString('zh-CN')} 个家族`);
}

function normalizeFontsFacets(facets) {
    const value = facets && typeof facets === 'object' ? facets : {};
    return {
        categories: Array.isArray(value.categories) ? value.categories : [],
        scripts: Array.isArray(value.scripts) ? value.scripts : [],
        languages: Array.isArray(value.languages) ? value.languages : [],
        sources: Array.isArray(value.sources) ? value.sources : [],
    };
}

function pruneFontsFilters() {
    const facets = fontsCurrentFacets();
    if (fontsFilters.category && !(facets.categories || []).some(item => item.id === fontsFilters.category)) fontsFilters.category = '';
    if (fontsFilters.language && !(facets.languages || []).some(item => item.id === fontsFilters.language)) fontsFilters.language = '';
    if (fontsFilters.script && !(facets.scripts || []).some(item => item.id === fontsFilters.script)) fontsFilters.script = '';
    if (fontsFilters.source && !(facets.sources || []).some(item => item.id === fontsFilters.source)) fontsFilters.source = '';
}

async function ensureFontsLibrary(force = false) {
    if (!force && (fontsCatalog.status === 'ready' || fontsLoadingInFlight)) return;
    const seq = ++fontsFetchSeq;
    fontsLoadingInFlight = true;
    fontsCatalog.status = 'loading';
    fontsCatalog.error = '';
    fontsCatalog.signature = fontsSignature();
    fontsCatalog.pages.clear();
    fontsCatalog.loading.clear();
    fontsCatalog.queue.length = 0;
    fontsLifecycle = 'loading';
    fontsError = '';
    paintFontsWorkspace();
    try {
        const response = await apiClient.fetch(fontsCatalogQuery(0), {
            method: 'GET',
            credentials: 'same-origin',
            headers: {Accept: 'application/json'},
        });
        const payload = await apiJsonResponse(response);
        if (seq !== fontsFetchSeq || activeTab !== 'fonts') return;
        fontsLoadingInFlight = false;
        const families = Array.isArray(payload?.families) ? payload.families : [];
        fontsCatalog.pages.set(0, {status: 'ready', families});
        fontsCatalog.status = 'ready';
        fontsCatalog.total = Number(payload?.total || 0);
        fontsCatalog.installedTotal = Number(payload?.installed_total || 0);
        fontsCatalog.faceTotal = Number(payload?.face_total || 0);
        fontsCatalog.facets = normalizeFontsFacets(payload?.facets);
        fontsCatalog.offline = Boolean(payload?.offline);
        fontsData = {
            total: fontsCatalog.total,
            face_total: fontsCatalog.faceTotal,
            families,
            facets: fontsCatalog.facets,
        };
        pruneFontsFilters();
        fontsLifecycle = 'ready';
        fontsError = '';
        fontsScrollTop = 0;
        paintFontsWorkspace();
        notifyFontsTopbarSubtitle();
    } catch (error) {
        if (seq !== fontsFetchSeq || activeTab !== 'fonts') return;
        fontsLoadingInFlight = false;
        fontsCatalog.status = 'error';
        fontsLifecycle = 'error';
        fontsError = String(error?.message || '字体库加载失败');
        paintFontsWorkspace();
        setStatus?.('字体库加载失败', {tone: 'error'});
    }
}

function renderFontsManager() {
    // 与「LUT 库」同构：首段即共享左树面板，随后中栏筛选 + 右栏虚拟滚动样张舞台（三栏）。
    fontsViewSeq = assetViewRenderSeq;
    fontsScrollTop = 0;
    if (fontsLifecycle === 'idle') fontsLifecycle = 'loading';
    const embeddedVault = document.documentElement.classList.contains('vault-shell-embedded');
    root.innerHTML = `${renderAssetTreePanel()}
    <section class="asset-panel asset-content asset-fonts-content" data-fonts-workspace style="--asset-font-preview-glyph-size:${Number(fontsSpecimen.size) || 44}px">
        ${embeddedVault ? '' : renderFontsHeading()}
        ${renderFontsTopbarMarkup()}
        <div class="asset-fonts-layout" data-fonts-layout>
            <aside class="asset-fonts-filters" data-fonts-filters aria-label="字体筛选">
                <div class="asset-fonts-filter-sections" data-fonts-filter-sections></div>
            </aside>
            <section class="asset-fonts-stage-panel" data-fonts-stage aria-label="字体样张舞台">
                <div data-fonts-stage-toolbar></div>
                <div class="asset-fonts-stage-scroll" data-fonts-stage-scroll tabindex="0"></div>
                <div class="asset-fonts-footer" data-fonts-footer></div>
            </section>
        </div>
    </section>`;
    ensureFontsDelegatedListeners();
    paintFontsWorkspace();
    void ensureFontsSettings();
    void ensureFontsLibrary();
}

function fontsDetailFamily() {
    if (!fontsDetailFamilyId) return null;
    return fontsFindFamily(fontsDetailFamilyId);
}

function fontsDetailValue(value, fallback = '未标注') {
    const text = String(value ?? '').trim();
    return text ? escapeHtml(text) : `<span class="asset-fonts-meta-empty">${fallback}</span>`;
}

function renderFontsDetailAxes(family) {
    const axes = Array.isArray(family.variable_axes) ? family.variable_axes : [];
    if (!axes.length) return '';
    const current = fontsAxes[family.family_id] || {};
    return `<section class="asset-fonts-detail-block" aria-label="可变轴">
        <header class="asset-fonts-detail-block-head"><strong>可变轴</strong><span>${axes.length} 个轴</span></header>
        <div class="asset-fonts-axes">${axes.map(axis => {
            const value = Number.isFinite(Number(current[axis.tag])) ? Number(current[axis.tag]) : Number(axis.default);
            return `<label class="asset-fonts-axis"><span>${escapeHtml(FONTS_AXIS_LABELS[axis.tag] || axis.tag)} <small>${escapeHtml(axis.tag)}</small></span><input type="range" min="${Number(axis.min)}" max="${Number(axis.max)}" step="0.5" value="${value}" data-fonts-axis="${escapeAttr(axis.tag)}" data-fonts-axis-family="${escapeAttr(family.family_id)}" aria-label="${escapeAttr(`${family.family_name} ${axis.tag}`)}"><output data-fonts-axis-value="${escapeAttr(axis.tag)}">${value}</output></label>`;
        }).join('')}</div>
    </section>`;
}

function fontsFaceStatusLabel(face, failed = false) {
    if (failed) return '预览失败';
    if (face?.system) return '系统已装';
    if (face?.installed) return '已安装';
    if (face?.cached) return '已缓存';
    return '未缓存';
}

function renderFontsDetailFaceActions(family, face) {
    const key = fontsFaceKey(face);
    const origin = String(face?.origin || 'local');
    const failed = fontsPreviewFailed.has(key);
    const label = fontsFaceStatusLabel(face);
    const installButton = face?.installed
        ? ''
        : `<button type="button" class="hw-btn asset-fonts-face-action" data-fonts-face-install="${escapeAttr(key)}" data-fonts-face-family="${escapeAttr(family.family_id)}">安装</button>`;
    const uninstallButton = face?.entry_id
        ? `<button type="button" class="hw-btn asset-fonts-face-action" data-fonts-uninstall-entry="${escapeAttr(face.entry_id)}">卸载</button>`
        : '';
    const retryButton = origin === 'local'
        ? ''
        : `<button type="button" class="hw-btn asset-fonts-face-action asset-fonts-face-retry" data-fonts-face-retry="${escapeAttr(key)}" data-fonts-face-family="${escapeAttr(family.family_id)}"${failed ? '' : ' hidden'}>重试预览</button>`;
    const needsClick = fontsNeedsExplicitPreview(family, face);
    const previewButton = origin === 'local'
        ? ''
        : needsClick
            ? `<button type="button" class="hw-btn asset-fonts-face-action" data-fonts-preview-cta="${escapeAttr(key)}" data-fonts-face-family="${escapeAttr(family.family_id)}">点击预览 · 首次需下载 ${escapeHtml(fontsFormatMb(face?.size))}</button>`
            : `<button type="button" class="hw-btn asset-fonts-face-action" data-fonts-face-preview="${escapeAttr(key)}" data-fonts-face-family="${escapeAttr(family.family_id)}">预览</button>`;
    return `<span class="asset-fonts-face-status${failed ? ' is-error' : ''}" data-fonts-face-status-key="${escapeAttr(key)}" data-fonts-face-status-label="${escapeAttr(label)}">${escapeHtml(failed ? '预览失败' : label)}</span>${retryButton}${previewButton}${installButton}${uninstallButton}`;
}

function renderFontsDetailFaces(family) {
    const faces = Array.isArray(family.faces) ? family.faces : [];
    if (!faces.length) return '<section class="asset-fonts-detail-block" aria-label="字面列表"><div class="asset-fonts-meta-empty">未标注</div></section>';
    return `<section class="asset-fonts-detail-block" aria-label="字重样张">
        <header class="asset-fonts-detail-block-head"><strong>字重与字面</strong><span>${faces.length} 个字面</span></header>
        <div class="asset-fonts-detail-faces">${faces.map(face => {
            const key = fontsFaceKey(face);
            const cssName = fontsCssName(face);
            const weight = Number(face.weight_class) > 0 ? Number(face.weight_class) : 400;
            const subfamily = face.subfamily || FONTS_WEIGHT_LABELS[weight] || '未标注';
            const meta = [
                `字重 ${face.weight_class ?? '未标注'}`,
                `格式 ${face.format || '未标注'}`,
                face.italic ? '斜体' : '',
                face.variable ? '可变' : '',
            ].filter(Boolean).join(' · ');
            const state = fontsLoadedFaceReady(key) ? 'ready' : '';
            return `<article class="asset-fonts-detail-face">
                <header><strong>${escapeHtml(subfamily)}</strong><span>${escapeHtml(meta)}</span></header>
                <p class="asset-fonts-detail-specimen" data-fonts-detail-face="${escapeAttr(key)}" data-fonts-face-key="${escapeAttr(key)}" data-fonts-face-family="${escapeAttr(family.family_id)}" data-fonts-face-state="${state}" style="font-family:'${escapeAttr(cssName)}', var(--gw-font-body); font-weight:${weight};${fontsFaceState(family.family_id) ? ` font-variation-settings:${escapeAttr(fontsFaceState(family.family_id))};` : ''}">${escapeHtml(fontsSpecimen.text || FONTS_PRESETS[0].text)}</p>
                <div class="asset-fonts-detail-face-actions">${renderFontsDetailFaceActions(family, face)}</div>
                ${face.parsed === false ? `<small class="asset-fonts-detail-fallback">元数据降级：${escapeHtml(face.parse_error || '解析失败')}</small>` : ''}
            </article>`;
        }).join('')}</div>
    </section>`;
}

function renderFontsDetailSystemToggle(family) {
    const entryIds = Array.isArray(family.entry_ids) ? family.entry_ids.filter(Boolean) : [];
    if (!family.installed || !entryIds.length) return '';
    const on = Boolean(family.system);
    return `<section class="asset-fonts-detail-block" aria-label="系统字体副本">
        <header class="asset-fonts-detail-block-head"><strong>系统字体</strong><span>${on ? '已写入系统字体目录' : '仅本工作区可用'}</span></header>
        <button type="button" class="asset-fonts-switch ${on ? 'is-on' : ''}" role="switch" aria-checked="${on ? 'true' : 'false'}" data-fonts-family-system="${escapeAttr(family.family_id)}" title="切换该系统家族的字体副本" aria-label="系统字体副本：${on ? '已开启' : '已关闭'}"><span class="asset-fonts-switch-track" aria-hidden="true"></span><span class="asset-fonts-switch-copy"><strong>系统字体${on ? '已开启' : '已关闭'}</strong><small>切换后立即写入或移除系统字体目录</small></span></button>
    </section>`;
}

async function copyFontsOfficialUrl(button, url) {
    if (!url) return;
    const label = button.textContent || '复制链接';
    let copied = false;
    try {
        if (navigator?.clipboard?.writeText) {
            await navigator.clipboard.writeText(url);
            copied = true;
        }
    } catch (_) {
        copied = false;
    }
    button.textContent = copied ? '已复制' : '复制失败，请手动选择';
    setTimeout(() => {
        button.textContent = label;
    }, 1600);
}

function renderFontsDetailDistribution(family) {
    const guide = String(family?.distribution || 'direct') === 'guide';
    if (!guide) return '';
    const officialUrl = String(family?.official_url || '');
    const note = String(family?.distribution_note || '该字体授权不允许程序化下载。');
    return `<section class="asset-fonts-detail-block is-guide" aria-label="官方获取">
        <header class="asset-fonts-detail-block-head"><strong>官方获取</strong><span>本工作区不镜像该字体</span></header>
        <p class="asset-fonts-detail-note">${escapeHtml(note)}</p>
        <div class="asset-fonts-official">
            <code class="asset-fonts-official-url" data-fonts-official-url>${escapeHtml(officialUrl || '未登记官方地址')}</code>
            <button type="button" class="hw-btn" data-fonts-official-copy="${escapeAttr(officialUrl)}"${officialUrl ? '' : ' disabled'}>复制链接</button>
        </div>
        <p class="asset-fonts-detail-note">本地导入：将字体文件下载后加入任一素材库字体来源，即会以「本地字体」来源出现在本工作区。</p>
    </section>`;
}

function renderFontsDetailOverlay(family) {
    const faces = Array.isArray(family.faces) ? family.faces : [];
    const guide = String(family?.distribution || 'direct') === 'guide';
    const collection = faces.some(face => ['ttc', 'otc'].includes(String(face?.format || '').toLowerCase()));
    const languages = Array.isArray(family.languages) ? family.languages : [];
    const labels = family.language_labels && typeof family.language_labels === 'object' ? family.language_labels : {};
    const languageText = languages.map(code => {
        const label = labels[code];
        if (typeof label === 'string') return label;
        if (label?.zh) return `${label.zh}${label.en ? ` / ${label.en}` : ''}`;
        return code;
    }).join('、');
    const scripts = Array.isArray(family.scripts) ? family.scripts : [];
    const scriptText = scripts.map(code => {
        const label = FONTS_SCRIPT_LABELS[code];
        return label ? `${label} / ${code}` : code;
    }).join('、');
    const categoryLabel = FONTS_CATEGORY_LABELS[family.category] || family.category || '未标注';
    const canUninstall = Boolean(family.installed && (family.entry_ids?.length || family.origin === 'installed'));
    return `<div class="asset-fonts-detail-layer" data-fonts-detail-layer>
        <aside class="asset-fonts-detail" role="dialog" aria-modal="true" aria-label="${escapeAttr(family.family_name || '未命名字体')} 字体家族详情" data-fonts-detail="${escapeAttr(family.family_id)}">
            <header class="asset-fonts-detail-head">
                <div><strong>${escapeHtml(family.family_name || '未命名字体')}</strong><span>${escapeHtml(categoryLabel)} · ${faces.length} 个字面 · ${family.installed ? '已安装' : '未安装'}</span></div>
                <div class="asset-fonts-detail-head-actions">
                    ${guide
                        ? `<button type="button" class="hw-btn hw-btn-gold" data-fonts-install-family="${escapeAttr(family.family_id)}" disabled aria-disabled="true" title="该字体不允许程序化下载">安装整族</button>`
                        : `<button type="button" class="hw-btn hw-btn-gold" data-fonts-install-family="${escapeAttr(family.family_id)}">安装整族</button>`}
                    ${canUninstall ? `<button type="button" class="hw-btn" data-fonts-uninstall-family="${escapeAttr(family.family_id)}">卸载</button>` : ''}
                    <button type="button" class="hw-btn hw-btn-icon" data-fonts-detail-close aria-label="关闭详情" title="关闭详情"><i data-lucide="x"></i></button>
                </div>
            </header>
            <div class="asset-fonts-detail-scroll">
                ${renderFontsDetailDistribution(family)}
                ${renderFontsDetailSystemToggle(family)}
                ${collection ? '<p class="asset-fonts-detail-note" data-fonts-collection-note>集合字体默认字面：预览按集合默认字面渲染，逐字面元数据来自真实解析。</p>' : ''}
                ${renderFontsDetailFaces(family)}
                ${renderFontsDetailAxes(family)}
                <section class="asset-fonts-detail-block" aria-label="字体信息">
                    <header class="asset-fonts-detail-block-head"><strong>字体信息</strong></header>
                    <dl class="asset-fonts-meta">
                        <div><dt>分类</dt><dd>${escapeHtml(categoryLabel)}</dd></div>
                        <div><dt>来源</dt><dd>${escapeHtml(FONTS_SOURCE_LABELS[family.source] || family.source || '未标注')}</dd></div>
                        <div><dt>语言</dt><dd>${languageText ? escapeHtml(languageText) : '<span class="asset-fonts-meta-empty">未标注</span>'}</dd></div>
                        <div><dt>文字系统</dt><dd>${scriptText ? escapeHtml(scriptText) : '<span class="asset-fonts-meta-empty">未标注</span>'}</dd></div>
                        <div><dt>设计师</dt><dd>${fontsDetailValue(family.designer)}</dd></div>
                        <div><dt>厂商</dt><dd>${fontsDetailValue(family.manufacturer)}</dd></div>
                        <div><dt>授权</dt><dd>${fontsDetailValue(family.license)}</dd></div>
                        <div><dt>授权链接</dt><dd>${fontsDetailValue(family.license_url)}</dd></div>
                        <div><dt>版权</dt><dd>${fontsDetailValue(family.copyright)}</dd></div>
                    </dl>
                </section>
            </div>
        </aside>
    </div>`;
}

function fontsFloatingSurfaceOptions(surface, content, onClose) {
    return {
        surface,
        kind: 'modal',
        content,
        close: onClose,
    };
}

function syncFontsDetail() {
    const host = root.querySelector?.('[data-fonts-workspace]');
    if (!host) return;
    const existing = host.querySelector('[data-fonts-detail-layer]');
    if (!fontsDetailFamilyId) {
        if (existing) existing.remove();
        return;
    }
    const family = fontsDetailFamily();
    if (!family) {
        fontsDetailFamilyId = '';
        if (existing) existing.remove();
        return;
    }
    if (existing) existing.remove();
    host.insertAdjacentHTML('beforeend', renderFontsDetailOverlay(family));
    const layer = host.querySelector('[data-fonts-detail-layer]');
    if (layer) {
        markAssetFloatingSurface(layer, {
            surface: FONTS_DETAIL_SURFACE,
            kind: 'modal',
            content: '.asset-fonts-detail',
            close: () => closeFontFamilyDetail(),
        });
    }
    refreshFontsIcons();
    scheduleFontsVisibleFaces();
}

function renderFontsSettingsOverlay() {
    const limitMb = Math.max(0, Math.round(Number(fontsSettings.preview_cache_limit_bytes || 0) / (1024 * 1024)));
    return `<div class="asset-fonts-settings-layer" data-fonts-settings-layer>
        <aside class="asset-fonts-settings" role="dialog" aria-modal="true" aria-label="字体设置">
            <header class="asset-fonts-settings-head"><strong>字体设置</strong><button type="button" class="hw-btn hw-btn-icon" data-fonts-settings-close aria-label="关闭设置"><i data-lucide="x"></i></button></header>
            <label class="asset-fonts-setting"><span>镜像基础地址</span><input type="text" data-fonts-setting-mirror value="${escapeAttr(fontsSettings.mirror_base_url || '')}" placeholder="https://mirror.example.com/fonts"></label>
            <label class="asset-fonts-setting"><span>代理地址</span><input type="text" data-fonts-setting-proxy value="${escapeAttr(fontsSettings.proxy_url || '')}" placeholder="http://127.0.0.1:7890"></label>
            <label class="asset-fonts-setting"><span>预览缓存配额（MB）</span><input type="number" min="16" max="10240" step="16" data-fonts-setting-cache value="${limitMb}"></label>
            <label class="asset-fonts-setting is-inline"><input type="checkbox" data-fonts-setting-system ${fontsSettings.system_install_default ? 'checked' : ''}><span>安装时默认同步到系统字体目录</span></label>
            <footer class="asset-fonts-settings-foot"><span data-fonts-settings-status></span><button type="button" class="hw-btn hw-btn-gold" data-fonts-settings-save>保存</button></footer>
        </aside>
    </div>`;
}

function syncFontsSettings() {
    const host = root.querySelector?.('[data-fonts-workspace]');
    if (!host) return;
    const existing = host.querySelector('[data-fonts-settings-layer]');
    if (!fontsSettingsOpen) {
        if (existing) existing.remove();
        return;
    }
    if (existing) existing.remove();
    host.insertAdjacentHTML('beforeend', renderFontsSettingsOverlay());
    const layer = host.querySelector('[data-fonts-settings-layer]');
    if (layer) {
        markAssetFloatingSurface(layer, fontsFloatingSurfaceOptions(
            FONTS_SETTINGS_SURFACE,
            '.asset-fonts-settings',
            () => closeFontsSettings(),
        ));
    }
    refreshFontsIcons();
}

async function loadFontsSettings() {
    try {
        const response = await apiClient.fetch(FONTS_SETTINGS_URL, {
            method: 'GET',
            credentials: 'same-origin',
            headers: {Accept: 'application/json'},
        });
        const payload = await apiJsonResponse(response);
        if (payload?.settings && typeof payload.settings === 'object') {
            fontsSettings = {...fontsSettings, ...payload.settings};
            fontsSettingsLoaded = true;
        }
    } catch (_) {
        // 设置读取失败不阻塞字体浏览；保存时会再次校验。
    }
}

async function saveFontsSettings(patch) {
    try {
        const response = await apiClient.fetch(FONTS_SETTINGS_URL, {
            method: 'PUT',
            credentials: 'same-origin',
            headers: {Accept: 'application/json', 'Content-Type': 'application/json'},
            body: JSON.stringify(patch || {}),
        });
        const payload = await apiJsonResponse(response);
        if (payload?.settings && typeof payload.settings === 'object') {
            fontsSettings = {...fontsSettings, ...payload.settings};
            fontsSettingsLoaded = true;
        }
        paintFontsFilterSections();
        paintFontsStageChrome();
        return true;
    } catch (error) {
        setStatus?.(String(error?.message || '字体设置保存失败'), {tone: 'error'});
        return false;
    }
}

async function ensureFontsSettings() {
    // 工作区一进入就必须拿到持久化设置（尤其 system_install_default），
    // 否则安装会用本地默认 false 覆盖用户偏好。
    if (fontsSettingsLoaded) return fontsSettings;
    await loadFontsSettings();
    paintFontsFilterSections();
    paintFontsStageChrome();
    syncFontsSettings();
    return fontsSettings;
}

async function setFontsSystemPreference(value) {
    fontsSettings.system_install_default = Boolean(value);
    paintFontsFilterSections();
    paintFontsStageChrome();
    await saveFontsSettings({system_install_default: Boolean(value)});
}

function openFontsSettings() {
    fontsSettingsOpen = true;
    syncFontsSettings();
    if (!fontsSettingsLoaded) {
        void ensureFontsSettings().then(() => syncFontsSettings());
    }
}

function closeFontsSettings() {
    fontsSettingsOpen = false;
    const existing = root.querySelector?.('[data-fonts-settings-layer]');
    if (existing) existing.remove();
}

function openFontFamilyDetail(familyId) {
    const id = String(familyId || '');
    if (!id) return;
    const family = fontsFindFamily(id);
    if (!family) return;
    fontsDetailFamilyId = id;
    if (!fontsAxes[id]) fontsAxes[id] = {};
    // 中文家族默认切到中文试排（用户手动改过样张则不覆盖）。
    const scripts = Array.isArray(family.scripts) ? family.scripts : [];
    if (scripts.includes('han') || scripts.includes('Hani')) {
        const variants = Array.isArray(family.language_ids) ? family.language_ids : [];
        applyFontsChineseSpecimen(variants.includes('zh_Hant') ? 'zh_Hant' : 'zh_Hans');
    }
    syncFontsDetail();
}

function closeFontFamilyDetail() {
    fontsDetailFamilyId = '';
    const existing = root.querySelector?.('[data-fonts-detail-layer]');
    if (existing) existing.remove();
}

function applyFontsAxisToDom(familyId) {
    const settings = fontsFaceState(familyId);
    const nodes = root.querySelectorAll?.('[data-fonts-face-family]') || [];
    for (const node of nodes) {
        if (node.dataset?.fontsFaceFamily !== familyId) continue;
        if (settings) node.style.fontVariationSettings = settings;
        else node.style.removeProperty?.('font-variation-settings');
    }
}

function syncFontsPresetButtons() {
    const nodes = root.querySelectorAll?.('[data-fonts-preset]') || [];
    for (const node of nodes) {
        const active = node.dataset?.fontsPreset === fontsSpecimen.preset;
        node.classList?.toggle?.('is-active', active);
        node.setAttribute?.('aria-pressed', String(active));
    }
}

function applyFontsChineseSpecimen(languageCode) {
    // 用户手动编辑过样张后不再自动覆盖。
    if (fontsSpecimen.dirty) return;
    const code = String(languageCode || '');
    const presetId = FONTS_CHINESE_PRESET_BY_LANGUAGE[code]
        || (FONTS_CHINESE_LANGUAGES.has(code) ? 'zh' : '');
    if (!presetId) return;
    const matched = FONTS_PRESETS.find(item => item.id === presetId);
    if (!matched || fontsSpecimen.preset === matched.id) return;
    fontsSpecimen.preset = matched.id;
    fontsSpecimen.text = matched.text;
    const input = root.querySelector?.('[data-fonts-specimen-text]');
    if (input) input.value = matched.text;
    syncFontsPresetButtons();
}

function toggleFontsFilter(kind, value) {
    if (!(kind in fontsFilters)) return;
    fontsFilters[kind] = fontsFilters[kind] === value ? '' : value;
    if (kind === 'language') applyFontsChineseSpecimen(fontsFilters.language);
    paintFontsFilterSections();
    repaintFontsStageList();
}

function setFontsTab(tabId) {
    const next = tabId === 'installed' ? 'installed' : 'browse';
    fontsTab = next;
    if (next === 'installed') {
        fontsFilters.show = 'installed';
    } else if (fontsFilters.show === 'installed') {
        fontsFilters.show = 'all';
    }
    paintFontsTopbar();
    paintFontsFilterSections();
    repaintFontsStageList();
}

function setFontsShow(value) {
    fontsFilters.show = FONTS_SHOW_OPTIONS.some(item => item.id === value) ? value : 'all';
    fontsTab = fontsFilters.show === 'installed' ? 'installed' : 'browse';
    paintFontsTopbar();
    paintFontsFilterSections();
    repaintFontsStageList();
}

function clearFontsFilters() {
    fontsFilters = {category: '', language: '', script: '', source: '', show: 'all', query: ''};
    fontsTab = 'browse';
    paintFontsTopbar();
    paintFontsFilterSections();
    repaintFontsStageList();
}

async function installFontsFamily(familyId, faceKeys = [], system = null) {
    const key = `install:${familyId}`;
    if (fontsActionLocks.has(key)) return false;
    fontsActionLocks.add(key);
    try {
        if (system === null && !fontsSettingsLoaded) await ensureFontsSettings();
        const body = {
            family_id: String(familyId || ''),
            face_keys: Array.isArray(faceKeys) ? faceKeys : [],
            system: system === null ? Boolean(fontsSettings.system_install_default) : Boolean(system),
        };
        const response = await apiClient.fetch(FONTS_INSTALL_URL, {
            method: 'POST',
            credentials: 'same-origin',
            headers: {Accept: 'application/json', 'Content-Type': 'application/json'},
            body: JSON.stringify(body),
        });
        const payload = await apiJsonResponse(response);
        refreshFontsAfterMutation();
        setStatus?.(`已安装 ${Number(payload?.entries?.length || 0)} 个字面`, {tone: 'success'});
        return true;
    } catch (error) {
        setStatus?.(String(error?.message || '字体安装失败'), {tone: 'error'});
        return false;
    } finally {
        fontsActionLocks.delete(key);
    }
}

async function uninstallFontsEntry(entryId) {
    const key = `uninstall:${entryId}`;
    if (fontsActionLocks.has(key)) return false;
    fontsActionLocks.add(key);
    try {
        const response = await apiClient.fetch(`${FONTS_INSTALLED_URL}/${encodeURIComponent(entryId)}`, {
            method: 'DELETE',
            credentials: 'same-origin',
            headers: {Accept: 'application/json'},
        });
        await apiJsonResponse(response);
        refreshFontsAfterMutation();
        setStatus?.('已卸载字体', {tone: 'success'});
        return true;
    } catch (error) {
        setStatus?.(String(error?.message || '卸载失败'), {tone: 'error'});
        return false;
    } finally {
        fontsActionLocks.delete(key);
    }
}

async function uninstallFontsFamily(familyId) {
    const family = fontsFindFamily(familyId);
    if (!family) return false;
    const entryIds = [...new Set((family.faces || []).map(face => String(face.entry_id || '')).filter(Boolean))];
    if (!entryIds.length) return false;
    for (const entryId of entryIds) {
        await uninstallFontsEntry(entryId);
    }
    closeFontFamilyDetail();
    return true;
}

async function toggleFontsFamilySystem(familyId) {
    const family = fontsFindFamily(familyId);
    if (!family || !family.installed) return false;
    const entryIds = [...new Set((family.entry_ids || []).map(item => String(item || '')).filter(Boolean))];
    if (!entryIds.length) return false;
    const key = `system:${familyId}`;
    if (fontsActionLocks.has(key)) return false;
    const next = !family.system;
    fontsActionLocks.add(key);
    try {
        for (const entryId of entryIds) {
            const response = await apiClient.fetch(`${FONTS_INSTALLED_URL}/${encodeURIComponent(entryId)}`, {
                method: 'PATCH',
                credentials: 'same-origin',
                headers: {Accept: 'application/json', 'Content-Type': 'application/json'},
                body: JSON.stringify({system: next}),
            });
            await apiJsonResponse(response);
        }
        family.system = next;
        for (const face of family.faces || []) {
            if (face.installed) face.system = next;
        }
        // 只重绘行与详情，不整页重取，避免把已打开的详情浮层一起清掉。
        paintFontsStageRows();
        syncFontsDetail();
        setStatus?.(next ? '已写入系统字体目录' : '已从系统字体目录移除', {tone: 'success'});
        return true;
    } catch (error) {
        setStatus?.(String(error?.message || '系统字体切换失败'), {tone: 'error'});
        return false;
    } finally {
        fontsActionLocks.delete(key);
    }
}

function refreshFontsAfterMutation() {
    fontsFetchSeq += 1;
    fontsCatalog.pages.clear();
    fontsCatalog.loading.clear();
    fontsCatalog.queue.length = 0;
    fontsCatalog.total = 0;
    fontsCatalog.faceTotal = 0;
    fontsPreviewFailed.clear();
    if (fontsTab === 'installed') {
        fontsLibrary.status = 'loading';
        paintFontsWorkspace();
        void fetchFontsLibrary();
        return;
    }
    fontsCatalog.status = 'loading';
    paintFontsWorkspace();
    void fetchFontsCatalogFirstPage();
}

function handleFontsClick(event) {
    const target = event?.target;
    if (!target?.closest) return;
    const workspace = target.closest('[data-fonts-workspace]');
    if (!workspace) return;
    const systemSwitch = target.closest('[data-fonts-system-fonts]');
    if (systemSwitch) {
        void setFontsSystemPreference(!fontsSettings.system_install_default);
        return;
    }
    const familySystemSwitch = target.closest('[data-fonts-family-system]');
    if (familySystemSwitch) {
        void toggleFontsFamilySystem(familySystemSwitch.dataset.fontsFamilySystem || '');
        return;
    }
    const previewToggle = target.closest('[data-fonts-preview-toggle]');
    if (previewToggle) {
        fontsPreviewEnabled = !fontsPreviewEnabled;
        if (!fontsPreviewEnabled) {
            // 关闭在线预览：作废在途请求与等待队列，已加载字面保留避免闪回。
            fontsCancelPreviewWork();
        }
        paintFontsFilterSections();
        paintFontsStageChrome();
        paintFontsStageRows();
        scheduleFontsVisibleFaces();
        return;
    }
    if (target.closest('[data-fonts-settings-open]')) {
        openFontsSettings();
        return;
    }
    if (target.closest('[data-fonts-settings-close]')) {
        closeFontsSettings();
        return;
    }
    if (target.closest('[data-fonts-settings-save]')) {
        const mirror = root.querySelector?.('[data-fonts-setting-mirror]')?.value || '';
        const proxy = root.querySelector?.('[data-fonts-setting-proxy]')?.value || '';
        const cacheMb = Number(root.querySelector?.('[data-fonts-setting-cache]')?.value || 0);
        const system = Boolean(root.querySelector?.('[data-fonts-setting-system]')?.checked);
        void saveFontsSettings({
            mirror_base_url: mirror,
            proxy_url: proxy,
            preview_cache_limit_bytes: Math.max(16, Math.round(cacheMb || 256)) * 1024 * 1024,
            system_install_default: system,
        }).then(ok => {
            const node = root.querySelector?.('[data-fonts-settings-status]');
            if (node) node.textContent = ok ? '已保存' : '保存失败';
        });
        return;
    }
    const retryFace = target.closest('[data-fonts-face-retry]');
    if (retryFace) {
        fontsRetryFace(
            retryFace.dataset.fontsFaceFamily || '',
            retryFace.dataset.fontsFaceRetry || '',
        );
        return;
    }
    const previewFace = target.closest('[data-fonts-face-preview], [data-fonts-preview-cta]');
    if (previewFace) {
        fontsPreviewEnabled = true;
        paintFontsStageChrome();
        const familyId = previewFace.dataset.fontsFaceFamily || '';
        const faceKey = previewFace.dataset.fontsFacePreview || previewFace.dataset.fontsPreviewCta || '';
        // 点击预览等同用户主动重试：先清失败标记，再重新加载该字面。
        fontsPreviewFailed.delete(faceKey);
        fontsMarkFaceState(faceKey, '');
        const family = fontsFindFamily(familyId);
        const face = (family?.faces || []).find(item => fontsFaceKey(item) === faceKey);
        if (face) fontsEnqueuePreview(face, familyId, {explicit: true});
        return;
    }
    const officialCopy = target.closest('[data-fonts-official-copy]');
    if (officialCopy) {
        void copyFontsOfficialUrl(officialCopy, officialCopy.dataset.fontsOfficialCopy || '');
        return;
    }
    const installFace = target.closest('[data-fonts-face-install]');
    if (installFace) {
        const familyId = installFace.dataset.fontsFaceFamily || '';
        const faceKey = installFace.dataset.fontsFaceInstall || '';
        void installFontsFamily(familyId, [faceKey]);
        return;
    }
    const installFamily = target.closest('[data-fonts-install-family]');
    if (installFamily) {
        void installFontsFamily(installFamily.dataset.fontsInstallFamily || '', []);
        return;
    }
    const uninstallEntry = target.closest('[data-fonts-uninstall-entry]');
    if (uninstallEntry) {
        void uninstallFontsEntry(uninstallEntry.dataset.fontsUninstallEntry || '');
        return;
    }
    const uninstallFamily = target.closest('[data-fonts-uninstall-family]');
    if (uninstallFamily) {
        void uninstallFontsFamily(uninstallFamily.dataset.fontsUninstallFamily || '');
        return;
    }
    const detailClose = target.closest('[data-fonts-detail-close]');
    if (detailClose) {
        closeFontFamilyDetail();
        return;
    }
    const detailOpen = target.closest('[data-fonts-detail-open]');
    if (detailOpen) {
        openFontFamilyDetail(detailOpen.dataset.fontsDetailOpen || '');
        return;
    }
    // 【QIN-707 审核 B3】点击列表行任意非交互区域同样打开家族详情（保留「详情」按钮可达性）。
    const rowNode = target.closest('[data-fonts-family-row]');
    if (rowNode && !target.closest('button, a, input, select, textarea')) {
        openFontFamilyDetail(rowNode.dataset.fontsFamilyRow || '');
        return;
    }
    const tabButton = target.closest('[data-fonts-tab]');
    if (tabButton) {
        setFontsTab(tabButton.dataset.fontsTab || 'browse');
        return;
    }
    const clear = target.closest('[data-fonts-filter-clear]');
    if (clear) {
        clearFontsFilters();
        return;
    }
    const show = target.closest('[data-fonts-filter-show]');
    if (show) {
        setFontsShow(show.dataset.fontsFilterShow || 'all');
        return;
    }
    for (const kind of ['category', 'language', 'script', 'source']) {
        const chip = target.closest(`[data-fonts-filter-${kind}]`);
        if (chip) {
            toggleFontsFilter(kind, chip.dataset[`fontsFilter${kind[0].toUpperCase()}${kind.slice(1)}`] || '');
            return;
        }
    }
    const preset = target.closest('[data-fonts-preset]');
    if (preset) {
        const matched = FONTS_PRESETS.find(item => item.id === preset.dataset.fontsPreset);
        if (matched) {
            fontsSpecimen.preset = matched.id;
            fontsSpecimen.text = matched.text;
            fontsSpecimen.dirty = false;
            const input = root.querySelector?.('[data-fonts-specimen-text]');
            if (input) input.value = matched.text;
            syncFontsPresetButtons();
            fontsScrollTop = 0;
            fontsCancelPreviewWork();
            paintFontsStageRows();
        }
        return;
    }
    if (target.closest('[data-fonts-refresh]') || target.closest('[data-fonts-retry]')) {
        if (fontsTab === 'installed') {
            fontsFetchSeq += 1;
            void fetchFontsLibrary();
        } else {
            void ensureFontsLibrary(true);
        }
    }
}

function scheduleFontsSearchRepaint() {
    fontsFetchSeq += 1;
    if (fontsSearchTimer) clearTimeout(fontsSearchTimer);
    fontsSearchTimer = setTimeout(() => {
        fontsSearchTimer = null;
        if (activeTab !== 'fonts') return;
        repaintFontsStageList();
    }, FONTS_SEARCH_DEBOUNCE_MS);
}

function handleFontsInput(event) {
    const target = event?.target;
    if (!target?.matches) return;
    if (target.matches('[data-fonts-search]')) {
        fontsFilters.query = String(target.value || '');
        fontsCatalog.total = 0;
        fontsCatalog.faceTotal = 0;
        fontsInstalledCache = {signature: '', families: []};
        paintFontsFilterSections();
        paintFontsMatchedCount();
        scheduleFontsSearchRepaint();
        return;
    }
    if (target.matches('[data-fonts-specimen-text]')) {
        fontsSpecimen.preset = 'custom';
        fontsSpecimen.text = String(target.value || '');
        // 用户手动改过样张后，语言切换不再自动覆盖文本。
        fontsSpecimen.dirty = true;
        syncFontsPresetButtons();
        fontsScrollTop = 0;
        fontsCancelPreviewWork();
        paintFontsStageRows();
        return;
    }
    if (target.matches('[data-fonts-size]')) {
        const size = Math.max(14, Math.min(120, Number(target.value) || 44));
        fontsSpecimen.size = size;
        const output = root.querySelector?.('[data-fonts-size-value]');
        if (output) output.textContent = `${size}px`;
        // 样张字号经 CSS 自定义属性下传（排版治理要求，禁止动态裸 font-size 赋值）。
        const workspace = root.querySelector?.('[data-fonts-workspace]');
        workspace?.style?.setProperty('--asset-font-preview-glyph-size', `${size}px`);
        paintFontsStageRows();
        return;
    }
    if (target.matches('[data-fonts-axis]')) {
        const familyId = target.dataset.fontsAxisFamily || fontsDetailFamilyId;
        const tag = target.dataset.fontsAxis || '';
        if (!familyId || !tag) return;
        const value = Number(target.value);
        if (!fontsAxes[familyId]) fontsAxes[familyId] = {};
        fontsAxes[familyId][tag] = value;
        const output = root.querySelector?.(`[data-fonts-axis-value="${tag}"]`);
        if (output) output.textContent = String(value);
        applyFontsAxisToDom(familyId);
    }
}

function handleFontsKeydown(event) {
    const key = event?.key;
    if (key !== 'Enter' && key !== ' ') return;
    const target = event?.target;
    if (!target?.matches?.('[data-fonts-family-row]')) return;
    if (activeTab !== 'fonts') return;
    event.preventDefault?.();
    openFontFamilyDetail(target.dataset?.fontsFamilyRow || '');
}

function ensureFontsDelegatedListeners() {
    if (fontsListenersBound) return;
    if (typeof document === 'undefined') return;
    fontsListenersBound = true;
    document.addEventListener('click', handleFontsClick);
    document.addEventListener('input', handleFontsInput);
    document.addEventListener('keydown', handleFontsKeydown);
    document.addEventListener('scroll', handleFontsStageScroll, true);
}

function cancelFontsAsyncOperations() {
    // 离页清理：在途 API 响应与 FontFace 加载全部作废，已注入的字体从 document.fonts 移除。
    fontsFetchSeq += 1;
    fontsInvalidateFaces();
    // 离页统一清理失败标记：重进字体库时允许重新自动预览（瞬时故障可自愈）。
    fontsPreviewFailed.clear();
    fontsLoadingInFlight = false;
    closeFontFamilyDetail();
    closeFontsSettings();
    if (fontsSearchTimer) {
        clearTimeout(fontsSearchTimer);
        fontsSearchTimer = null;
    }
    fontsCatalog.pages.clear();
    fontsCatalog.loading.clear();
    fontsCatalog.queue.length = 0;
    fontsLibrary.status = 'idle';
    if (fontsLifecycle === 'loading') fontsLifecycle = 'idle';
    fontsViewSeq = 0;
    fontsScrollTop = 0;
    fontsRenderedRange = {start: -1, end: -1};
}

// 【QIN-591】域函数面注册：主文件 gwCall('fonts', fn) / gwLoad('fonts') 经由此对象分派。
GW_DEFERRED['fonts'] = {
    cancelFontsAsyncOperations,
    openFontFamilyDetail,
    renderFontsManager,
};

export {
    cancelFontsAsyncOperations,
    openFontFamilyDetail,
    renderFontsManager,
};
