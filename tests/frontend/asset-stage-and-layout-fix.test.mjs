import { readCssAggregate } from './css-aggregate.mjs';
// Copyright 2026 qinxuedong (Gods-Workbench Authors)
// SPDX-License-Identifier: FSL-1.1-Apache-2.0
//
// Licensed under the Functional Source License, Version 1.1, Apache 2.0
// Future License (the "License"); you may not use this file except in
// compliance with the License. You may obtain a copy of the License at
//     https://fsl.software/
//
// Unless required by applicable law or agreed to in writing, software
// distributed under the License is distributed on an "AS IS" BASIS,
// WITHOUT WARRANTIES OR CONDITIONS OF ANY KIND, either express or implied.
// See the License for the specific language governing permissions and
// limitations under the License.

// QIN-824 (#1195)：统一素材画布背景、修复字体库/画布资产页排版并按黑金标准改造 LUT 详情查看器。
// 按 GW-DoD-v1 §4.2：全部行为测试通过 qin-602-asset-view-harness.mjs 原生 import() 加载真实产品模块
// （asset-manager.js / fonts.js / canvas-bridge.js / media-canvas.js），零源码切片、零 vm 执行、零假编排器；
// CSS 对比度测试按真实样式表顺序计算完整特异性 + !important 层叠胜出值与 WCAG 2.1 对比度。
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { createAssetViewHost, wait } from './qin-602-asset-view-harness.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const read = (rel) => String(rel).endsWith('.css') ? readCssAggregate(path.join(ROOT, rel)) : readFileSync(path.join(ROOT, rel), 'utf8');

async function withCleanIntervals(fn) {
    const origSetInterval = globalThis.setInterval;
    const origSetTimeout = globalThis.setTimeout;
    const intervals = [];
    const timeouts = [];
    globalThis.setInterval = (...args) => {
        const id = origSetInterval(...args);
        intervals.push(id);
        return id;
    };
    globalThis.setTimeout = (...args) => {
        const id = origSetTimeout(...args);
        timeouts.push(id);
        return id;
    };
    try {
        return await fn();
    } finally {
        for (const id of intervals) clearInterval(id);
        for (const id of timeouts) clearTimeout(id);
        globalThis.setInterval = origSetInterval;
        globalThis.setTimeout = origSetTimeout;
    }
}

function jsonResponse(data, status = 200) {
    return {
        ok: status >= 200 && status < 300,
        status,
        headers: { get: () => 'application/json' },
        json: async () => data,
        text: async () => JSON.stringify(data),
    };
}

function sampleFontsPayload(total = 2086) {
    return {
        total,
        face_total: total * 2,
        offline: false,
        facets: { categories: [{ id: 'sans-serif', count: total }] },
        families: [
            {
                family: 'Source Han Sans',
                display_name: '思源黑体',
                category: 'sans-serif',
                source: 'system',
                installed: true,
                faces: [{ weight: 400, style: 'normal' }],
            },
            {
                family: 'Inter',
                display_name: 'Inter',
                category: 'sans-serif',
                source: 'online',
                installed: false,
                faces: [{ weight: 400, style: 'normal' }],
            },
        ],
    };
}

function sampleCanvasPayload() {
    return {
        categories: [{ id: 'smart', name: '智能画布', count: 1 }],
        canvases: [{ canvas_id: 'cv_1', title: '分镜画布', kind: 'smart', updated_at: '2026-12-27T08:00:00Z' }],
        items: [
            {
                id: 'cv_1::n1',
                asset_id: 'ast_1',
                canvas_id: 'cv_1',
                canvas_title: '分镜画布',
                canvas_kind: 'smart',
                name: 'frame_01.png',
                url: '/api/asset-registry/assets/ast_1/media',
                kind: 'image',
                source: 'canvas_node',
            },
        ],
    };
}

// ============================================================================
// 真实 CSS 层叠 + 特异性 + !important + WCAG 2.1 对比度引擎（非单选择器正则）
// ============================================================================

function stripCssComments(css) {
    return css.replace(/\/\*[\s\S]*?\*\//g, '');
}

function parseCssRules(css) {
    const clean = stripCssComments(css);
    const rules = [];
    let i = 0;
    const len = clean.length;
    while (i < len) {
        while (i < len && /\s/.test(clean[i])) i += 1;
        if (i >= len) break;
        if (clean[i] === '@') {
            const headStart = i;
            while (i < len && clean[i] !== '{' && clean[i] !== ';') i += 1;
            if (clean[i] === ';') { i += 1; continue; }
            const atHead = clean.slice(headStart, i).trim();
            let depth = 0;
            const bodyStart = i + 1;
            for (; i < len; i += 1) {
                if (clean[i] === '{') depth += 1;
                else if (clean[i] === '}') {
                    depth -= 1;
                    if (depth === 0) { i += 1; break; }
                }
            }
            const body = clean.slice(bodyStart, i - 1);
            if (!atHead.startsWith('@keyframes') && !atHead.startsWith('@media')) {
                rules.push(...parseCssRules(body));
            }
            continue;
        }
        const selStart = i;
        while (i < len && clean[i] !== '{') i += 1;
        if (i >= len) break;
        const selectorText = clean.slice(selStart, i).trim();
        let depth = 0;
        const bodyStart = i + 1;
        for (; i < len; i += 1) {
            if (clean[i] === '{') depth += 1;
            else if (clean[i] === '}') {
                depth -= 1;
                if (depth === 0) { i += 1; break; }
            }
        }
        const declText = clean.slice(bodyStart, i - 1).trim();
        const decls = [];
        for (const part of declText.split(';')) {
            const idx = part.indexOf(':');
            if (idx < 0) continue;
            const prop = part.slice(0, idx).trim().toLowerCase();
            let rawVal = part.slice(idx + 1).trim();
            if (!prop || !rawVal) continue;
            const important = /!important\s*$/i.test(rawVal);
            rawVal = rawVal.replace(/!important\s*$/i, '').trim();
            decls.push({ prop, value: rawVal, important });
        }
        for (const sel of splitSelectors(selectorText)) {
            if (sel) rules.push({ selector: sel, decls });
        }
    }
    return rules;
}

function splitSelectors(text) {
    const out = [];
    let cur = '';
    let paren = 0;
    let bracket = 0;
    for (const ch of text) {
        if (ch === '(') paren += 1;
        else if (ch === ')') paren = Math.max(0, paren - 1);
        else if (ch === '[') bracket += 1;
        else if (ch === ']') bracket = Math.max(0, bracket - 1);
        if (ch === ',' && paren === 0 && bracket === 0) {
            if (cur.trim()) out.push(cur.trim());
            cur = '';
        } else {
            cur += ch;
        }
    }
    if (cur.trim()) out.push(cur.trim());
    return out;
}

function selectorSpecificity(sel) {
    const s = sel.replace(/:not\(([^)]+)\)/g, ' $1 ').replace(/:is\(([^)]+)\)/g, ' $1 ');
    const ids = (s.match(/#[A-Za-z_-][\w-]*/g) || []).length;
    const attrs = (s.match(/\[[^\]]+\]/g) || []).length;
    const classes = (s.match(/\.[A-Za-z_-][\w-]*/g) || []).length;
    const pseudoClasses = (s.match(/(?<!:):[A-Za-z-]+/g) || []).length;
    const stripped = s
        .replace(/\[[^\]]+\]/g, ' ')
        .replace(/#[A-Za-z_-][\w-]*/g, ' ')
        .replace(/\.[A-Za-z_-][\w-]*/g, ' ')
        .replace(/::?[A-Za-z-]+(\([^)]*\))?/g, ' ')
        .replace(/[>+~*]/g, ' ');
    const tags = (stripped.match(/\b[A-Za-z][A-Za-z0-9-]*\b/g) || []).length;
    return [ids, classes + attrs + pseudoClasses, tags];
}

function compareSpec(a, b) {
    for (let i = 0; i < 3; i += 1) {
        if (a[i] !== b[i]) return a[i] - b[i];
    }
    return 0;
}

function matchCompound(compound, el) {
    if (!compound) return false;
    if (/:hover|:focus|:active|:disabled|:before|:after|::before|::after/.test(compound)) return false;
    // 处理 :is(...) 伪类：必须至少命中括号内一个子选择器
    const isMatch = compound.match(/:is\(([^)]+)\)/);
    if (isMatch) {
        const alts = isMatch[1].split(',').map((s) => s.trim()).filter(Boolean);
        if (!alts.some((alt) => matchCompound(alt, el))) return false;
    }
    const clean = compound.replace(/:(?:is|where|not)\([^)]*\)/g, '');
    const attrMatches = [...clean.matchAll(/\[([^\]=~|^$*]+)(?:=["']?([^\]"']+)["']?)?\]/g)];
    for (const [, name, val] of attrMatches) {
        if (val === undefined) {
            if (!(name in (el.attrs || {}))) return false;
        } else if ((el.attrs || {})[name] !== val) {
            return false;
        }
    }
    const withoutAttr = clean.replace(/\[[^\]]+\]/g, '');
    const tagMatch = withoutAttr.match(/^([a-zA-Z][a-zA-Z0-9-]*)/);
    if (tagMatch && tagMatch[1].toLowerCase() !== el.tag) return false;
    const classMatches = [...withoutAttr.matchAll(/\.([A-Za-z_-][\w-]*)/g)].map((m) => m[1]);
    for (const cls of classMatches) {
        if (!(el.classes || []).includes(cls)) return false;
    }
    const idMatch = withoutAttr.match(/#([A-Za-z_-][\w-]*)/);
    if (idMatch && idMatch[1] !== el.id) return false;
    return true;
}

function selectorMatchesChain(selector, chain) {
    // chain: [html, body, ..., target]
    if (/:hover|:focus|:disabled|::before|::after/.test(selector)) return false;
    const tokens = selector.replace(/\s*>\s*/g, ' > ').trim().split(/\s+/).filter(Boolean);
    if (!tokens.length) return false;
    let ti = tokens.length - 1;
    let ci = chain.length - 1;
    if (!matchCompound(tokens[ti], chain[ci])) return false;
    ti -= 1;
    ci -= 1;
    while (ti >= 0) {
        if (tokens[ti] === '>') {
            ti -= 1;
            if (ci < 0 || !matchCompound(tokens[ti], chain[ci])) return false;
            ti -= 1;
            ci -= 1;
        } else {
            let matched = false;
            while (ci >= 0) {
                if (matchCompound(tokens[ti], chain[ci])) {
                    matched = true;
                    ci -= 1;
                    break;
                }
                ci -= 1;
            }
            if (!matched) return false;
            ti -= 1;
        }
    }
    return true;
}

function computeCascadedStyles(allRules, chain) {
    const winners = new Map();
    allRules.forEach((rule, order) => {
        if (!selectorMatchesChain(rule.selector, chain)) return;
        const spec = selectorSpecificity(rule.selector);
        for (const d of rule.decls) {
            const prev = winners.get(d.prop);
            const candidate = { ...d, spec, order };
            if (!prev) {
                winners.set(d.prop, candidate);
                continue;
            }
            if (candidate.important !== prev.important) {
                if (candidate.important) winners.set(d.prop, candidate);
                continue;
            }
            const cmp = compareSpec(candidate.spec, prev.spec);
            if (cmp > 0 || (cmp === 0 && candidate.order >= prev.order)) {
                winners.set(d.prop, candidate);
            }
        }
    });
    const out = {};
    for (const [k, v] of winners.entries()) out[k] = v.value;
    return out;
}

function extractCssVars(allRules, theme) {
    const vars = {};
    const htmlEl = { tag: 'html', classes: [], attrs: theme === 'light' ? { 'data-theme': 'light' } : { 'data-theme': 'dark' } };
    const bodyEl = { tag: 'body', classes: ['gw-signal', 'gw-page--asset-manager'], attrs: {} };
    for (const rule of allRules) {
        const s = rule.selector.trim();
        const isDarkRoot = s === ':root' || s === 'html' || s === 'body';
        const isLightRoot = s === 'html[data-theme="light"]' || s === ':root[data-theme="light"]';
        if (
            (theme === 'dark' && isDarkRoot)
            || (theme === 'light' && (isDarkRoot || isLightRoot))
            || selectorMatchesChain(s, [htmlEl])
            || selectorMatchesChain(s, [htmlEl, bodyEl])
        ) {
            for (const d of rule.decls) {
                if (d.prop.startsWith('--')) vars[d.prop] = d.value;
            }
        }
    }
    return vars;
}

function resolveVars(val, vars, depth = 0) {
    if (!val || depth > 8) return val;
    let out = '';
    let i = 0;
    const str = String(val);
    while (i < str.length) {
        if (str.slice(i, i + 4) === 'var(') {
            let p = 1;
            let j = i + 4;
            while (j < str.length && p > 0) {
                if (str[j] === '(') p += 1;
                else if (str[j] === ')') p -= 1;
                j += 1;
            }
            if (p === 0) {
                const inner = str.slice(i + 4, j - 1);
                let commaIdx = -1;
                let innerP = 0;
                for (let k = 0; k < inner.length; k += 1) {
                    if (inner[k] === '(') innerP += 1;
                    else if (inner[k] === ')') innerP -= 1;
                    else if (inner[k] === ',' && innerP === 0) { commaIdx = k; break; }
                }
                const name = (commaIdx >= 0 ? inner.slice(0, commaIdx) : inner).trim();
                const fb = commaIdx >= 0 ? inner.slice(commaIdx + 1).trim() : '';
                const resolved = vars[name];
                out += resolved ? resolveVars(resolved, vars, depth + 1) : (fb ? resolveVars(fb, vars, depth + 1) : '');
                i = j;
                continue;
            }
        }
        out += str[i];
        i += 1;
    }
    return out;
}

function parseColor(raw, vars) {
    const s = resolveVars(String(raw || '').trim(), vars).trim();
    if (!s || s === 'transparent') return [0, 0, 0, 0];
    const hex = s.match(/^#([0-9a-f]{3}|[0-9a-f]{6})$/i);
    if (hex) {
        const h = hex[1].length === 3 ? hex[1].split('').map((c) => c + c).join('') : hex[1];
        return [parseInt(h.slice(0, 2), 16), parseInt(h.slice(2, 4), 16), parseInt(h.slice(4, 6), 16), 1];
    }
    const rgb = s.match(/rgba?\(\s*([\d.]+)[\s,]+([\d.]+)[\s,]+([\d.]+)(?:\s*[/,]\s*([\d.%]+))?\s*\)/i);
    if (rgb) {
        let a = 1;
        if (rgb[4] !== undefined) a = rgb[4].endsWith('%') ? parseFloat(rgb[4]) / 100 : parseFloat(rgb[4]);
        return [parseFloat(rgb[1]), parseFloat(rgb[2]), parseFloat(rgb[3]), a];
    }
    const cm = s.match(/color-mix\(\s*in\s+srgb\s*,\s*([^,]+?)\s+([\d.]+)%\s*,\s*([^)]+)\)/i);
    if (cm) {
        const c1 = parseColor(cm[1], vars);
        const w1 = parseFloat(cm[2]) / 100;
        const c2 = parseColor(cm[3].replace(/\s+[\d.]+%\s*$/, ''), vars);
        return [
            c1[0] * w1 + c2[0] * (1 - w1),
            c1[1] * w1 + c2[1] * (1 - w1),
            c1[2] * w1 + c2[2] * (1 - w1),
            1,
        ];
    }
    throw new Error(`无法解析颜色表达式: ${raw} -> ${s}`);
}

function compositeOver(fg, bg) {
    const a = fg[3];
    return [
        fg[0] * a + bg[0] * (1 - a),
        fg[1] * a + bg[1] * (1 - a),
        fg[2] * a + bg[2] * (1 - a),
        1,
    ];
}

function relLuminance([r, g, b]) {
    const ch = (v) => {
        const x = Math.max(0, Math.min(255, v)) / 255;
        return x <= 0.03928 ? x / 12.92 : ((x + 0.055) / 1.055) ** 2.4;
    };
    return 0.2126 * ch(r) + 0.7152 * ch(g) + 0.0722 * ch(b);
}

function contrastRatio(fg, bg) {
    const l1 = relLuminance(fg);
    const l2 = relLuminance(bg);
    return (Math.max(l1, l2) + 0.05) / (Math.min(l1, l2) + 0.05);
}

// ============================================================================
// 测试 1：真实模块 AC2 — 嵌入态字体库异步失败（HTTP 500）、重试成功与缓存重入
// ============================================================================

test('【真实模块 AC2】嵌入态字体库 HTTP 500 失败不重绘外层即收敛、重试就绪、重入保持与原地顶栏更新', async () => {
    let catalogMode = 'fail500';
    let catalogCalls = 0;
    const fetchImpl = async (url) => {
        const u = String(url);
        if (u.includes('/api/fonts/catalog')) {
            catalogCalls += 1;
            if (catalogMode === 'fail500') {
                return jsonResponse({ detail: 'catalog unavailable' }, 500);
            }
            if (catalogMode === 'slow_ok') {
                await wait(50);
                return jsonResponse(sampleFontsPayload(2086), 200);
            }
            return jsonResponse(sampleFontsPayload(2086), 200);
        }
        if (u.includes('/api/canvas-assets')) return jsonResponse(sampleCanvasPayload(), 200);
        if (u.includes('/api/asset-registry')) return jsonResponse({ items: [], total: 0, facets: {} }, 200);
        return jsonResponse({ ok: true, items: [] }, 200);
    };

    await withCleanIntervals(async () => {
    const host = await createAssetViewHost({ embedded: true, tab: null, fetchImpl });
    try {
        // 1) 首次进入字体库，/api/fonts/catalog 真实返回 HTTP 500（不人工重调 renderActiveAssetView）
        await host.setTab('fonts');
        await wait(120);
        assert.ok(catalogCalls >= 1, '进入字体库必须真实发起 /api/fonts/catalog 请求');
        assert.ok(host.root.querySelector('[data-fonts-error]'), 'HTTP 500 后工作区必须渲染 [data-fonts-error]');
        assert.ok(host.root.querySelector('[data-asset-view-topbar]'), '嵌入态顶栏必须由 afterbegin 正常挂载');
        const firstChild = host.root.children[0];
        const secondChild = host.root.children[1];
        assert.ok(
            firstChild?.hasAttribute?.('data-asset-view-topbar') && !firstChild?.hasAttribute?.('data-fonts-workspace'),
            '嵌入态总览顶栏必须位于 root.children[0]（不得被 afterbegin→beforeend 挤到末尾）'
        );
        assert.ok(
            secondChild?.querySelector?.('.content-heading'),
            '嵌入态工具栏顶栏（含 .content-heading）必须位于 root.children[1]（afterbegin 插入位置守卫）'
        );
        assert.equal(host.root.querySelectorAll('.content-heading').length, 1, '嵌入态字体库必须且仅存在 1 个 .content-heading');

        const errSubtitle = host.root.querySelector('.content-heading span')?.textContent?.trim();
        assert.equal(
            errSubtitle,
            '字体库加载失败',
            `HTTP 500 失败后顶栏副标题不得永久卡在「正在读取字库索引…」，实测=${errSubtitle}`
        );

        // 2) 恢复正常接口并点击真实「重试」按钮（不人工重调外层渲染）→ 完成后收敛为「字体库 · 2,086 个家族」
        catalogMode = 'slow_ok';
        const retryBtn = host.root.querySelector('[data-fonts-retry]');
        assert.ok(retryBtn, '失败态必须提供可点击的 [data-fonts-retry] 重试按钮');
        host.document.dispatchEvent({ type: 'click', target: retryBtn, preventDefault() {}, stopPropagation() {} });
        await wait(160);
        assert.equal(
            host.root.querySelector('.content-heading span')?.textContent?.trim(),
            '字体库 · 2,086 个家族',
            '重试成功后顶栏副标题必须收敛为家族总数'
        );

        // 3) 切离到画布资产再重入字体库（命中缓存）→ 副标题保持就绪态，不回退到加载文案
        await host.setTab('canvas-assets');
        await host.setTab('fonts');
        await wait(80);
        assert.equal(
            host.root.querySelector('.content-heading span')?.textContent?.trim(),
            '字体库 · 2,086 个家族',
            '切离再重入字体库必须保持就绪副标题'
        );
        assert.equal(host.root.querySelectorAll('.content-heading').length, 1, '重入后不得出现双标题');
    } finally {
        host.dispose();
    }
    });
});

// ============================================================================
// 测试 2：真实模块 AC3 — canvas-bridge.js 原生 import() 真实渲染输出无孤立 } 且四件套齐全
// ============================================================================

test('【真实模块 AC3】canvas-bridge.js 真实渲染输出无多余右花括号且包含工具栏完整四件套', async () => {
    const fetchImpl = async (url) => {
        const u = String(url);
        if (u.includes('/api/canvas-assets')) return jsonResponse(sampleCanvasPayload(), 200);
        return jsonResponse({ items: [], total: 0, facets: {} }, 200);
    };
    await withCleanIntervals(async () => {
    const host = await createAssetViewHost({ embedded: true, tab: 'canvas-assets', fetchImpl });
    try {
        await wait(80);
        const strayBraces = [];
        const walk = (node) => {
            if (!node) return;
            if (node.nodeType === 3) {
                const t = String(node.nodeValue ?? node.textContent ?? '').trim();
                if (t === '}') strayBraces.push(t);
            }
            for (const ch of node.childNodes || []) walk(ch);
        };
        walk(host.root);
        assert.deepEqual(strayBraces, [], '画布资产页真实 DOM 不得包含孤立「}」文本节点');
        assert.ok(host.root.querySelector('[data-canvas-asset-refresh]'), '工具栏必须渲染「刷新资源」按钮');
        assert.ok(host.root.querySelector('.asset-search-wrap'), '工具栏必须渲染搜索框容器');
        assert.ok(host.root.querySelector('#canvasAssetSort'), '工具栏必须渲染 #canvasAssetSort 排序下拉');
        assert.ok(host.root.querySelector('[data-canvas-asset-manage]'), '工具栏必须渲染「批量管理」按钮');
    } finally {
        host.dispose();
    }
    });
});

// ============================================================================
// 测试 3：真实模块 AC1 — media-canvas.js 原生 import() 缩放变换双层同步 24*scale 网格
// ============================================================================

test('【真实模块 AC1】media-canvas.js 缩放变换真实执行按 24*scale 双层同步网格步进', async () => {
    await withCleanIntervals(async () => {
    const host = await createAssetViewHost({ embedded: true, tab: null });
    try {
        // 原生 import() 加载真实 media-canvas.js 导出函数
        const mediaCanvasUrl = pathToFileURL(path.join(host.tree, 'web/js/modules/asset-manager/media-canvas.js'));
        const mediaMod = await import(mediaCanvasUrl.href);
        const gridEl = host.document.createElement('div');
        gridEl.className = 'asset-detail-media-canvas-grid';
        gridEl.setAttribute('data-detail-media-canvas-grid', '');
        const worldEl = host.document.createElement('div');
        worldEl.className = 'asset-detail-media-canvas-world';
        worldEl.setAttribute('data-detail-media-canvas-world', '');
        const viewportEl = host.document.createElement('div');
        viewportEl.className = 'asset-detail-media-canvas-viewport';
        viewportEl.setAttribute('data-detail-media-canvas-viewport', '');
        viewportEl.appendChild(worldEl);
        const stageEl = host.document.createElement('div');
        stageEl.className = 'asset-detail-media-canvas-stage';
        stageEl.setAttribute('data-detail-media-canvas-stage', '');
        stageEl.appendChild(gridEl);
        stageEl.appendChild(viewportEl);
        const viewerEl = host.document.createElement('div');
        viewerEl.className = 'asset-detail-viewer';
        viewerEl.appendChild(stageEl);
        host.document.body.appendChild(viewerEl);

        assert.equal(typeof mediaMod.applyDetailMediaCanvasTransform, 'function', 'media-canvas.js 必须导出 applyDetailMediaCanvasTransform');
        mediaMod.applyDetailMediaCanvasTransform();

        assert.equal(
            gridEl.style.backgroundSize,
            '24px 24px,24px 24px',
            `1x 缩放背景网格必须为双层 24px 步进，实测=${gridEl.style.backgroundSize}`
        );
        if (typeof mediaMod.adjustDetailMediaCanvasZoom === 'function') {
            const origRaf = globalThis.requestAnimationFrame;
            globalThis.requestAnimationFrame = () => 0;
            try {
                mediaMod.adjustDetailMediaCanvasZoom(0.5);
                const m = String(gridEl.style.backgroundSize || '').match(/^([\d.]+)px\s+([\d.]+)px,\s*([\d.]+)px\s+([\d.]+)px$/);
                assert.ok(m, `缩放后背景网格必须保持双层同步格式，实测=${gridEl.style.backgroundSize}`);
                const vals = m.slice(1).map(Number);
                assert.ok(vals[0] > 24, `放大后网格步进必须大于 24px，实测=${vals[0]}`);
                assert.ok(vals.every((v) => Math.abs(v - vals[0]) < 1e-6), `双层背景网格 4 个维度必须严格同步，实测=${gridEl.style.backgroundSize}`);
            } finally {
                if (origRaf === undefined) delete globalThis.requestAnimationFrame;
                else globalThis.requestAnimationFrame = origRaf;
            }
        }
    } finally {
        host.dispose();
    }
    });
});

// ============================================================================
// 测试 4：真实 CSS 层叠 AC4 — 完整特异性 + !important 顺序计算双主题对比度
// ============================================================================

test('【真实 CSS 层叠 AC4】LUT 错误条与选中态按完整层叠优先级在 dark/light 双主题满足 WCAG AA >= 4.5:1', () => {
    const tokensCss = read('web/css/base/hardware-tokens.css');
    const designCss = read('web/css/base/hardware-design-system.css');
    const managerCss = read('web/css/pages/asset-manager.css');
    const hwThemeCss = read('web/css/pages/asset-hardware-theme.css');
    const vaultCss = read('web/css/pages/asset-vault.css');
    const allRules = [
        ...parseCssRules(tokensCss),
        ...parseCssRules(designCss),
        ...parseCssRules(managerCss),
        ...parseCssRules(hwThemeCss),
        ...parseCssRules(vaultCss),
    ];

    for (const theme of ['dark', 'light']) {
        const vars = extractCssVars(allRules, theme);
        const htmlEl = { tag: 'html', classes: [], attrs: { 'data-theme': theme } };
        const bodyEl = { tag: 'body', classes: ['gw-signal', 'gw-page--asset-manager'], attrs: {} };
        const viewerEl = { tag: 'div', classes: ['asset-detail-viewer'], attrs: {} };
        const stageEl = { tag: 'div', classes: ['asset-detail-lut-stage'], attrs: {} };

        const stageStyles = computeCascadedStyles(allRules, [htmlEl, bodyEl, viewerEl, stageEl]);
        const stageBg = parseColor(stageStyles.background || stageStyles['background-color'] || (theme === 'light' ? 'rgb(243 242 238)' : 'rgb(16 18 23)'), vars);

        // 1) .asset-detail-lut-error 完整层叠（任意后置高特异性黑底黑字覆盖都会胜出并导致本断言失败）
        const errEl = { tag: 'div', classes: ['asset-detail-lut-error'], attrs: {} };
        const errStyles = computeCascadedStyles(allRules, [htmlEl, bodyEl, viewerEl, stageEl, errEl]);
        assert.ok(errStyles.background || errStyles['background-color'], `${theme} 主题 .asset-detail-lut-error 必须有有效背景色`);
        assert.ok(errStyles.color, `${theme} 主题 .asset-detail-lut-error 必须有有效前景色`);
        const errBg = compositeOver(parseColor(errStyles.background || errStyles['background-color'], vars), stageBg);
        const errFg = parseColor(errStyles.color, vars);
        const errRatio = contrastRatio(errFg, errBg);
        assert.ok(
            errRatio >= 4.5,
            `${theme} 主题 .asset-detail-lut-error 对比度必须 >= 4.5:1，实测=${errRatio.toFixed(2)}:1 (bg=${errStyles.background || errStyles['background-color']}, fg=${errStyles.color})`
        );
        if (theme === 'light') {
            assert.ok(
                relLuminance(errBg) > 0.7,
                `light 主题 .asset-detail-lut-error 必须是浅底表面（亮度 > 0.7），防止黑块回归，实测亮度=${relLuminance(errBg).toFixed(3)}`
            );
        }

        // 2) .asset-detail-lut-item.is-active 主文 + strong 字阶
        const itemEl = { tag: 'button', classes: ['asset-detail-lut-item', 'is-active'], attrs: {} };
        const itemStyles = computeCascadedStyles(allRules, [htmlEl, bodyEl, viewerEl, itemEl]);
        const itemBg = compositeOver(parseColor(itemStyles.background || itemStyles['background-color'], vars), stageBg);
        const itemFg = parseColor(itemStyles.color, vars);
        const itemRatio = contrastRatio(itemFg, itemBg);
        assert.ok(
            itemRatio >= 4.5,
            `${theme} 主题 .asset-detail-lut-item.is-active 对比度必须 >= 4.5:1，实测=${itemRatio.toFixed(2)}:1`
        );

        const strongEl = { tag: 'strong', classes: [], attrs: {} };
        const strongStyles = computeCascadedStyles(allRules, [htmlEl, bodyEl, viewerEl, itemEl, strongEl]);
        assert.equal(resolveVars(strongStyles['font-size'], vars).trim(), '14px', `${theme} 主题 LUT 项主名称字号必须为 14px`);
        assert.equal(resolveVars(strongStyles['line-height'], vars).trim(), '22px', `${theme} 主题 LUT 项主名称行高必须为 22px`);

        // 3) .asset-detail-lut-compare button.is-active 分段控件选中态
        const cmpEl = { tag: 'div', classes: ['asset-detail-lut-compare'], attrs: {} };
        const cmpBtnEl = { tag: 'button', classes: ['is-active'], attrs: {} };
        const cmpStyles = computeCascadedStyles(allRules, [htmlEl, bodyEl, viewerEl, cmpEl, cmpBtnEl]);
        const cmpBg = compositeOver(parseColor(cmpStyles.background || cmpStyles['background-color'], vars), stageBg);
        const cmpFg = parseColor(cmpStyles.color, vars);
        const cmpRatio = contrastRatio(cmpFg, cmpBg);
        assert.ok(
            cmpRatio >= 4.5,
            `${theme} 主题 .asset-detail-lut-compare button.is-active 对比度必须 >= 4.5:1，实测=${cmpRatio.toFixed(2)}:1`
        );
    }
});

// ============================================================================
// 测试 5：静态契约守卫（明确标注为静态段，不冒充运行时行为证据）
// ============================================================================

test('【静态契约】舞台无 #171a18、嵌入态字体库轨道、工具栏宽度与 LUT 零新增裸 hex 守卫', () => {
    const managerCss = read('web/css/pages/asset-manager.css');
    const vaultCss = read('web/css/pages/asset-vault.css');

    for (const sel of ['.asset-detail-stage', '.asset-detail-media-canvas-stage', '.asset-detail-media-canvas-grid']) {
        const idx = managerCss.indexOf(sel);
        assert.ok(idx >= 0, `asset-manager.css 缺少 ${sel}`);
        const block = managerCss.slice(idx, managerCss.indexOf('}', idx) + 1);
        assert.ok(!block.includes('#171a18'), `${sel} 不得残留 #171a18`);
    }

    assert.match(managerCss, /\.content-toolbar\s+\.asset-tools\s*>\s*\.gw-select-shell\s*\{[^}]*min-width:\s*112px/, '画布资产工具栏排序下拉外壳须紧凑约束');
    assert.match(managerCss, /\.content-toolbar\s+\.asset-tools\s*>\s*\.gw-select-shell\s*>\s*\.gw-select-trigger\s*\{[^}]*height:\s*32px/, '排序下拉触发器高度须锁定 32px');

    const lightDetailStart = vaultCss.indexOf('html[data-theme="light"] body.gw-signal.gw-page--asset-manager .registry-content .registry-card.active');
    assert.ok(lightDetailStart >= 0, 'asset-vault.css 缺少详情/卡片亮色主题规则段');
    const lightDetailBlock = vaultCss.slice(lightDetailStart).replace(/\/\*[\s\S]*?\*\//g, '');
    assert.ok(lightDetailBlock.includes('html[data-theme="light"] .asset-detail-lut-error'), '亮色主题规则段必须覆盖 .asset-detail-lut-error');
    assert.equal((lightDetailBlock.match(/(?<![0-9a-fA-F])#[0-9a-fA-F]{6}\b/g) || []).length, 0, '亮色主题规则段禁止引入裸 6 位 hex');
});
