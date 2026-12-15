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

// QIN-707：字体库独立工作区（QIN-591 延后域模块 'fonts'）。
// 顶层零 DOM 依赖：仅 import、常量、GW_DEFERRED 注册与函数声明，
// document / window / FontFace 只在函数体内访问，保证 Node 无 DOM 环境可真实 ESM import。
// 结构：左共享树面板（renderAssetTreePanel）+ 工作区顶部页签/搜索（全部字库 Browse / 已安装 Installed）
// + 中字体筛选栏 + 右虚拟滚动样张舞台（FontFace 仅按当前渲染窗口调度）。

import {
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
import { markAssetFloatingSurface } from './preview.js';
import { GW_DEFERRED } from './state.js';

const FONTS_LIBRARY_URL = '/api/fonts/library';
const FONTS_MEDIA_PREFIX = '/api/asset-registry/assets/';
const FONTS_ROW_HEIGHT = 148;
const FONTS_OVERSCAN = 4;
const FONTS_FACE_LRU_LIMIT = 64;
const FONTS_STAGE_FALLBACK_VIEWPORT = 720;
const FONTS_DETAIL_SURFACE = 'asset-font-detail';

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

const FONTS_SOURCE_LABELS = {local: '本地字体'};

const FONTS_PRESETS = [
    {id: 'zh', label: '句式 Sentence', text: '天地玄黄 宇宙洪荒 日月盈昃 辰宿列张'},
    {id: 'en', label: '字母表 Alphabet', text: 'The quick brown fox jumps over the lazy dog'},
    {id: 'num', label: '数字 Numerals', text: '0123456789 ¥$€£ 9876543210'},
    {id: 'custom', label: '自定义', text: '神工坊 Gods-Workbench 字体样张 AaBbCc 123'},
];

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
    data_status: 'idle',
    total: 0,
    face_total: 0,
    families: [],
    facets: {categories: [], scripts: [], languages: [], sources: []},
};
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
};
let fontsScrollTop = 0;
let fontsVisibleFamilies = [];
let fontsRenderedRange = {start: -1, end: -1};
let fontsDetailFamilyId = '';
let fontsAxes = {};
let fontsFaceGeneration = 0;
let fontsListenersBound = false;
let fontsLoadingInFlight = false;
const fontsLoadedFaces = new Map();
const fontsPendingFaces = new Set();
const fontsFaceLru = [];

function fontsCssName(face) {
    const asset = String(face?.asset_id || '').replace(/[^a-zA-Z0-9_-]/g, '-');
    return `gwfont-${asset}-${Number(face?.face_index || 0)}`;
}

function fontsFaceKey(face) {
    return `${String(face?.asset_id || '')}#${Number(face?.face_index || 0)}`;
}

function fontsFaceUrl(face) {
    return `${FONTS_MEDIA_PREFIX}${encodeURIComponent(String(face?.asset_id || ''))}/media`;
}

function fontsPrimaryFace(family) {
    const faces = Array.isArray(family?.faces) ? family.faces : [];
    const parsed = faces.filter(face => face && face.parsed !== false && face.asset_id);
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

function fontsFilteredFamilies() {
    const category = fontsFilters.category;
    const language = fontsFilters.language;
    const script = fontsFilters.script;
    const source = fontsFilters.source;
    const show = fontsFilters.show;
    const needle = String(fontsFilters.query || '').trim().toLowerCase();
    return (Array.isArray(fontsData.families) ? fontsData.families : []).filter(family => {
        if (!family) return false;
        if (fontsTab === 'installed' && family.installed !== true) return false;
        if (category && family.category !== category) return false;
        if (language && !(Array.isArray(family.languages) && family.languages.includes(language))) return false;
        if (script && !(Array.isArray(family.scripts) && family.scripts.includes(script))) return false;
        if (source && family.source !== source) return false;
        if (show === 'installed' && family.installed !== true) return false;
        if (show === 'not-installed' && family.installed === true) return false;
        if (needle && !fontsFamilySearchText(family).includes(needle)) return false;
        return true;
    });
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

function renderFontsFamilyRow(family, index) {
    const faces = Array.isArray(family?.faces) ? family.faces : [];
    const primary = fontsPrimaryFace(family);
    const cssName = primary ? fontsCssName(primary) : '';
    const weight = primary && Number(primary.weight_class) > 0 ? Number(primary.weight_class) : 400;
    const faceKey = primary ? fontsFaceKey(primary) : '';
    const style = primary
        ? `font-family:'${escapeAttr(cssName)}', var(--gw-font-body); font-weight:${weight};${fontsFaceState(family.family_id) ? ` font-variation-settings:${escapeAttr(fontsFaceState(family.family_id))};` : ''}`
        : '';
    const formats = [...new Set(faces.map(face => String(face?.format || '').toUpperCase()).filter(Boolean))].join(' / ') || '未标注';
    const collection = faces.some(face => ['ttc', 'otc'].includes(String(face?.format || '').toLowerCase()));
    const categoryLabel = FONTS_CATEGORY_LABELS[family.category] || family.category || '未标注';
    const faceState = faceKey && fontsLoadedFaceReady(faceKey) ? 'ready' : '';
    return `<article class="asset-fonts-row" data-fonts-family-row="${escapeAttr(family.family_id)}" data-fonts-row-index="${index}" tabindex="0" aria-label="${escapeAttr(`${family.family_name || '未命名字体'} 家族详情`)}" style="height:${FONTS_ROW_HEIGHT}px">
        <header class="asset-fonts-row-head">
            <div class="asset-fonts-row-title">
                <strong>${escapeHtml(family.family_name || '未命名字体')}</strong>
                <span>${escapeHtml(categoryLabel)} · ${faces.length} 个字面 · ${escapeHtml(formats)}${collection ? ' · 集合字体默认字面' : ''}</span>
            </div>
            <div class="asset-fonts-row-actions">
                ${family.installed ? '<em class="asset-fonts-badge is-installed">已安装</em>' : '<em class="asset-fonts-badge">未安装</em>'}
                ${(Array.isArray(family.variable_axes) && family.variable_axes.length) ? '<em class="asset-fonts-badge is-variable">可变字体</em>' : ''}
                <button type="button" class="hw-btn asset-fonts-detail-btn" data-fonts-detail-open="${escapeAttr(family.family_id)}"><i data-lucide="info"></i><span>详情</span></button>
            </div>
        </header>
        <p class="asset-fonts-row-specimen" data-fonts-face-key="${escapeAttr(faceKey)}" data-fonts-face-family="${escapeAttr(family.family_id)}" data-fonts-face-state="${faceState}" style="${style}">${escapeHtml(fontsSpecimen.text || FONTS_PRESETS[0].text)}</p>
    </article>`;
}

function paintFontsStageWindow(visible, start, end) {
    const rowsEl = root.querySelector?.('[data-fonts-stage-rows]');
    if (!rowsEl) return;
    if (fontsRenderedRange.start === start && fontsRenderedRange.end === end) return;
    fontsRenderedRange = {start, end};
    rowsEl.style.transform = `translateY(${start * FONTS_ROW_HEIGHT}px)`;
    rowsEl.innerHTML = visible.slice(start, end).map((family, offset) => renderFontsFamilyRow(family, start + offset)).join('');
    scheduleFontsVisibleFaces();
    refreshFontsIcons();
}

function paintFontsStageRows() {
    const scrollEl = root.querySelector?.('[data-fonts-stage-scroll]');
    if (!scrollEl) return;
    const visible = fontsFilteredFamilies();
    fontsVisibleFamilies = visible;
    paintFontsMatchedCount();
    fontsRenderedRange = {start: -1, end: -1};
    let markup = '';
    if (fontsLifecycle === 'loading' && !(fontsData.families || []).length) {
        markup = '<div class="asset-fonts-state" data-fonts-loading role="status"><i data-lucide="loader-circle"></i><strong>正在读取本地字体…</strong><span>解析字体元数据与家族信息</span></div>';
    } else if (fontsLifecycle === 'error') {
        markup = `<div class="asset-fonts-state is-error" data-fonts-error role="alert"><i data-lucide="triangle-alert"></i><strong>字体库加载失败</strong><span>${escapeHtml(fontsError || '请稍后重试')}</span><button class="hw-btn hw-btn-gold" type="button" data-fonts-retry>重试</button></div>`;
    } else if (fontsFilters.show === 'not-installed' && !visible.length) {
        markup = '<div class="asset-fonts-state" data-fonts-not-installed-empty><i data-lucide="cloud-download"></i><strong>在线字库将在后续版本接入</strong><span>当前仅展示本机已登记字体</span></div>';
    } else if (!visible.length) {
        markup = '<div class="asset-fonts-state" data-fonts-empty><i data-lucide="type"></i><strong>没有匹配的字体家族</strong><span>可清空筛选或搜索关键词后重试</span></div>';
    } else {
        markup = `<div class="asset-fonts-stage-spacer" data-fonts-stage-spacer style="height:${visible.length * FONTS_ROW_HEIGHT}px"><div class="asset-fonts-stage-rows" data-fonts-stage-rows></div></div>`;
    }
    scrollEl.innerHTML = markup;
    if (fontsLifecycle === 'ready' && visible.length) {
        const {start, end} = fontsStageWindow(visible.length);
        paintFontsStageWindow(visible, start, end);
    }
    scrollEl.scrollTop = fontsScrollTop;
    refreshFontsIcons();
}

function handleFontsStageScroll(event) {
    const scrollEl = event?.target;
    if (!scrollEl?.matches?.('[data-fonts-stage-scroll]')) return;
    if (activeTab !== 'fonts') return;
    fontsScrollTop = Math.max(0, Number(scrollEl.scrollTop || 0));
    const visible = fontsFilteredFamilies();
    if (!visible.length) return;
    const {start, end} = fontsStageWindow(visible.length);
    paintFontsStageWindow(visible, start, end);
}

function fontsMarkFaceState(key, state) {
    const nodes = root.querySelectorAll?.('[data-fonts-face-key]') || [];
    for (const node of nodes) {
        if (node.dataset?.fontsFaceKey !== key) continue;
        node.dataset.fontsFaceState = state;
        node.classList?.toggle?.('is-face-ready', state === 'ready');
        node.classList?.toggle?.('is-face-error', state === 'error');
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

function fontsLoadFace(face, generation) {
    if (!face || !face.asset_id || face.parsed === false) return;
    if (typeof document === 'undefined' || typeof FontFace === 'undefined' || !document.fonts) return;
    const key = fontsFaceKey(face);
    if (fontsLoadedFaces.has(key) || fontsPendingFaces.has(key)) return;
    fontsPendingFaces.add(key);
    const cssName = fontsCssName(face);
    const weight = Number(face.weight_class) > 0 ? Number(face.weight_class) : 400;
    let fontFace;
    try {
        fontFace = new FontFace(cssName, `url("${fontsFaceUrl(face)}")`, {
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

function scheduleFontsVisibleFaces() {
    if (activeTab !== 'fonts') return;
    const generation = fontsFaceGeneration;
    // 【QIN-707 审核 B2】仅对当前渲染窗口（start..end，含 overscan）调度默认字面，
    // 不遍历全部筛选结果；离开窗口的家族交由 LRU（上限 64）淘汰。
    const start = Math.max(0, Number(fontsRenderedRange.start));
    const end = Math.min(fontsVisibleFamilies.length, Number(fontsRenderedRange.end));
    for (let index = start; index < end; index += 1) {
        const family = fontsVisibleFamilies[index];
        if (!family) continue;
        const primary = fontsPrimaryFace(family);
        if (primary) fontsLoadFace(primary, generation);
    }
    if (fontsDetailFamilyId) {
        const family = (fontsData.families || []).find(item => item.family_id === fontsDetailFamilyId);
        if (family) {
            for (const face of Array.isArray(family.faces) ? family.faces : []) fontsLoadFace(face, generation);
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
}

function fontsFilterChip(kind, value, label, count, extra = '') {
    const active = String(fontsFilters[kind] || '') === String(value);
    return `<button type="button" class="asset-fonts-chip ${active ? 'is-active' : ''}" data-fonts-filter-${kind}="${escapeAttr(value)}" aria-pressed="${active}" ${extra}><span>${escapeHtml(label)}</span><small>${Number(count || 0)}</small></button>`;
}

function renderFontsFilterSections() {
    const facets = fontsData.facets || {};
    const categories = [`<button type="button" class="asset-fonts-chip ${fontsFilters.category ? '' : 'is-active'}" data-fonts-filter-category="" aria-pressed="${fontsFilters.category ? 'false' : 'true'}"><span>全部</span><small>${Number(fontsData.total || (Array.isArray(fontsData.families) ? fontsData.families.length : 0) || 0)}</small></button>`]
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
    return `<section class="asset-fonts-filter-group" aria-label="分类"><h4>分类</h4><div class="asset-fonts-chip-list">${categories}</div></section>
        <section class="asset-fonts-filter-group" aria-label="语言"><h4>语言</h4><div class="asset-fonts-chip-list">${languages}</div></section>
        <section class="asset-fonts-filter-group" aria-label="文字"><h4>文字</h4><div class="asset-fonts-chip-list">${scripts}</div></section>
        <section class="asset-fonts-filter-group" aria-label="来源"><h4>来源</h4><div class="asset-fonts-chip-list">${sources}</div></section>
        <section class="asset-fonts-filter-group" aria-label="显示"><h4>显示</h4><div class="asset-fonts-chip-list">${showOptions}</div></section>
        <section class="asset-fonts-filter-group" aria-label="系统字体"><h4>系统字体</h4>
            <button type="button" class="asset-fonts-switch" role="switch" aria-checked="false" aria-disabled="true" data-fonts-system-fonts title="系统字体由操作系统管理，本版本只读展示"><span class="asset-fonts-switch-track" aria-hidden="true"></span><span class="asset-fonts-switch-copy"><strong>系统字体</strong><small>只读 · 由操作系统管理</small></span></button>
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
    const matched = fontsFilteredFamilies().length;
    return `<div class="asset-fonts-toolbar">
        <div class="asset-fonts-presets" role="group" aria-label="样张预设">${presets}</div>
        <label class="asset-fonts-specimen-input"><span>样张文本</span><input type="text" data-fonts-specimen-text value="${escapeAttr(fontsSpecimen.text)}" maxlength="120" aria-label="样张文本" placeholder="输入要预览的文字"></label>
        <label class="asset-fonts-size"><span>字号</span><input type="range" min="14" max="120" step="1" value="${size}" data-fonts-size aria-label="样张字号"><output data-fonts-size-value>${size}px</output></label>
        <span class="asset-fonts-toolbar-count">当前筛选 <strong data-fonts-matched="${matched}">${matched.toLocaleString('zh-CN')}</strong> 个家族</span>
        <button class="hw-btn asset-fonts-refresh" type="button" data-fonts-refresh title="刷新字体库" aria-label="刷新字体库"><i data-lucide="refresh-cw"></i><span>刷新</span></button>
    </div>`;
}

function paintFontsMatchedCount() {
    const matched = fontsVisibleFamilies.length;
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
    const total = Number(fontsData.total || 0);
    const faceTotal = Number(fontsData.face_total || 0);
    return `<span>共 <strong data-fonts-total="${total}">${total.toLocaleString('zh-CN')}</strong> 个家族</span><span>${faceTotal.toLocaleString('zh-CN')} 个字面 · 本地字体库</span>`;
}

function paintFontsFooter() {
    const host = root.querySelector?.('[data-fonts-footer]');
    if (!host) return;
    host.innerHTML = renderFontsFooter();
}

function renderFontsHeading() {
    const subtitle = fontsLifecycle === 'ready'
        ? `字体库 · ${Number(fontsData.total || 0).toLocaleString('zh-CN')} 个家族`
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
    const families = Array.isArray(fontsData.families) ? fontsData.families : [];
    const installed = families.filter(family => family && family.installed === true).length;
    const browse = families.length || Number(fontsData.total || 0);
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
}

function repaintFontsStageList() {
    fontsScrollTop = 0;
    fontsFaceGeneration += 1;
    const scrollEl = root.querySelector?.('[data-fonts-stage-scroll]');
    if (scrollEl) scrollEl.scrollTop = 0;
    paintFontsStageRows();
    paintFontsFooter();
}

function notifyFontsTopbarSubtitle() {
    if (typeof document === 'undefined' || !document.documentElement.classList.contains('vault-shell-embedded')) return;
    const seq = fontsViewSeq;
    if (!seq || seq !== assetViewRenderSeq || activeTab !== 'fonts') return;
    updateAssetViewTopbarSubtitle(seq, `字体库 · ${Number(fontsData.total || 0).toLocaleString('zh-CN')} 个家族`);
}

function normalizeFontsLibrary(payload) {
    const facets = payload?.facets && typeof payload.facets === 'object' ? payload.facets : {};
    return {
        data_status: String(payload?.data_status || 'ok'),
        total: Number(payload?.total || 0),
        face_total: Number(payload?.face_total || 0),
        families: Array.isArray(payload?.families) ? payload.families : [],
        facets: {
            categories: Array.isArray(facets.categories) ? facets.categories : [],
            scripts: Array.isArray(facets.scripts) ? facets.scripts : [],
            languages: Array.isArray(facets.languages) ? facets.languages : [],
            sources: Array.isArray(facets.sources) ? facets.sources : [],
        },
    };
}

function pruneFontsFilters() {
    const facets = fontsData.facets || {};
    if (fontsFilters.category && !(facets.categories || []).some(item => item.id === fontsFilters.category)) fontsFilters.category = '';
    if (fontsFilters.language && !(facets.languages || []).some(item => item.id === fontsFilters.language)) fontsFilters.language = '';
    if (fontsFilters.script && !(facets.scripts || []).some(item => item.id === fontsFilters.script)) fontsFilters.script = '';
    if (fontsFilters.source && !(facets.sources || []).some(item => item.id === fontsFilters.source)) fontsFilters.source = '';
}

async function ensureFontsLibrary(force = false) {
    if (!force && (fontsLifecycle === 'ready' || fontsLoadingInFlight)) return;
    const seq = ++fontsFetchSeq;
    fontsLoadingInFlight = true;
    fontsLifecycle = 'loading';
    fontsError = '';
    paintFontsWorkspace();
    try {
        const response = await fetch(FONTS_LIBRARY_URL, {
            method: 'GET',
            credentials: 'same-origin',
            headers: {Accept: 'application/json'},
        });
        const payload = await apiJsonResponse(response);
        if (seq !== fontsFetchSeq || activeTab !== 'fonts') return;
        fontsLoadingInFlight = false;
        fontsData = normalizeFontsLibrary(payload);
        pruneFontsFilters();
        fontsLifecycle = 'ready';
        fontsError = '';
        fontsScrollTop = 0;
        paintFontsWorkspace();
        notifyFontsTopbarSubtitle();
    } catch (error) {
        if (seq !== fontsFetchSeq || activeTab !== 'fonts') return;
        fontsLoadingInFlight = false;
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
    void ensureFontsLibrary();
}

function fontsDetailFamily() {
    if (!fontsDetailFamilyId) return null;
    return (fontsData.families || []).find(family => family.family_id === fontsDetailFamilyId) || null;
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
                ${face.parsed === false ? `<small class="asset-fonts-detail-fallback">元数据降级：${escapeHtml(face.parse_error || '解析失败')}</small>` : ''}
            </article>`;
        }).join('')}</div>
    </section>`;
}

function renderFontsDetailOverlay(family) {
    const faces = Array.isArray(family.faces) ? family.faces : [];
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
    return `<div class="asset-fonts-detail-layer" data-fonts-detail-layer>
        <aside class="asset-fonts-detail" role="dialog" aria-modal="true" aria-label="${escapeAttr(family.family_name || '未命名字体')} 字体家族详情" data-fonts-detail="${escapeAttr(family.family_id)}">
            <header class="asset-fonts-detail-head">
                <div><strong>${escapeHtml(family.family_name || '未命名字体')}</strong><span>${escapeHtml(categoryLabel)} · ${faces.length} 个字面 · ${family.installed ? '已安装' : '未安装'}</span></div>
                <button type="button" class="hw-btn hw-btn-icon" data-fonts-detail-close aria-label="关闭详情" title="关闭详情"><i data-lucide="x"></i></button>
            </header>
            <div class="asset-fonts-detail-scroll">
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

function openFontFamilyDetail(familyId) {
    const id = String(familyId || '');
    if (!id) return;
    const family = (fontsData.families || []).find(item => item.family_id === id);
    if (!family) return;
    fontsDetailFamilyId = id;
    if (!fontsAxes[id]) fontsAxes[id] = {};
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

function toggleFontsFilter(kind, value) {
    if (!(kind in fontsFilters)) return;
    fontsFilters[kind] = fontsFilters[kind] === value ? '' : value;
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

function handleFontsClick(event) {
    const target = event?.target;
    if (!target?.closest) return;
    const workspace = target.closest('[data-fonts-workspace]');
    if (!workspace) return;
    if (target.closest('[data-fonts-system-fonts]')) {
        // 系统字体开关：只读展示，无存储与网络副作用。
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
            const input = root.querySelector?.('[data-fonts-specimen-text]');
            if (input) input.value = matched.text;
            syncFontsPresetButtons();
            fontsScrollTop = 0;
            fontsFaceGeneration += 1;
            paintFontsStageRows();
        }
        return;
    }
    if (target.closest('[data-fonts-refresh]') || target.closest('[data-fonts-retry]')) {
        void ensureFontsLibrary(true);
    }
}

function handleFontsInput(event) {
    const target = event?.target;
    if (!target?.matches) return;
    if (target.matches('[data-fonts-search]')) {
        fontsFilters.query = String(target.value || '');
        paintFontsFilterSections();
        repaintFontsStageList();
        return;
    }
    if (target.matches('[data-fonts-specimen-text]')) {
        fontsSpecimen.preset = '';
        fontsSpecimen.text = String(target.value || '');
        syncFontsPresetButtons();
        fontsScrollTop = 0;
        fontsFaceGeneration += 1;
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
    fontsFaceGeneration += 1;
    fontsLoadingInFlight = false;
    fontsReleaseAllFaces();
    closeFontFamilyDetail();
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
