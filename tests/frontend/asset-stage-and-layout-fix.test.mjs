// 回归测试（QIN-824）：真实模块执行 + 真实 DOM 行为 + 双主题 WCAG 对比度实算 + 静态契约护栏
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import vm from 'node:vm';

const assetManagerCss = readFileSync(new URL('../../web/css/pages/asset-manager.css', import.meta.url), 'utf8');
const assetVaultCss = readFileSync(new URL('../../web/css/pages/asset-vault.css', import.meta.url), 'utf8');
const mediaCanvasJs = readFileSync(new URL('../../web/js/modules/asset-manager/media-canvas.js', import.meta.url), 'utf8');
const canvasBridgeJs = readFileSync(new URL('../../web/js/modules/asset-manager/canvas-bridge.js', import.meta.url), 'utf8');
const assetManagerJs = readFileSync(new URL('../../web/js/modules/asset-manager.js', import.meta.url), 'utf8');

function extractFunctionSource(source, name) {
    const marker = `function ${name}(`;
    const start = source.indexOf(marker);
    assert.ok(start >= 0, `未找到函数声明 ${name}`);
    let depth = 0;
    let inSingle = false;
    let inDouble = false;
    let inTemplate = false;
    let escaped = false;
    let bodyStarted = false;
    for (let i = start; i < source.length; i += 1) {
        const ch = source[i];
        if (escaped) {
            escaped = false;
            continue;
        }
        if (ch === '\\' && (inSingle || inDouble || inTemplate)) {
            escaped = true;
            continue;
        }
        if (!inDouble && !inTemplate && ch === '\'') {
            inSingle = !inSingle;
            continue;
        }
        if (!inSingle && !inTemplate && ch === '"') {
            inDouble = !inDouble;
            continue;
        }
        if (!inSingle && !inDouble && ch === '`') {
            inTemplate = !inTemplate;
            continue;
        }
        if (inSingle || inDouble || inTemplate) continue;
        if (ch === '{') {
            depth += 1;
            bodyStarted = true;
        } else if (ch === '}') {
            depth -= 1;
            if (bodyStarted && depth === 0) return source.slice(start, i + 1);
        }
    }
    throw new Error(`函数 ${name} 大括号未闭合`);
}

function parseCssRule(cssText, selectorRegex) {
    const matches = [];
    const blockRe = /([^{}]+)\{([^{}]*)\}/g;
    let m;
    while ((m = blockRe.exec(cssText)) !== null) {
        const selector = m[1].trim();
        const body = m[2].trim();
        if (selectorRegex.test(selector)) {
            const props = {};
            for (const decl of body.split(';')) {
                const idx = decl.indexOf(':');
                if (idx <= 0) continue;
                const key = decl.slice(0, idx).trim().toLowerCase();
                const val = decl.slice(idx + 1).replace(/\s*!important\s*$/i, '').trim();
                props[key] = val;
            }
            matches.push({selector, props});
        }
    }
    return matches;
}

function parseColor(raw, tokens) {
    let val = String(raw || '').trim();
    for (let i = 0; i < 6; i += 1) {
        const varMatch = val.match(/^var\(\s*(--[a-zA-Z0-9_-]+)\s*(?:,\s*(.+))?\)$/);
        if (!varMatch) break;
        const resolved = tokens[varMatch[1]];
        val = resolved !== undefined ? resolved : (varMatch[2] || '').trim();
    }
    const hexMatch = val.match(/^#([0-9a-fA-F]{6})$/);
    if (hexMatch) {
        const n = parseInt(hexMatch[1], 16);
        return {r: (n >> 16) & 255, g: (n >> 8) & 255, b: n & 255, a: 1};
    }
    const rgbSlash = val.match(/^rgba?\(\s*([\d.]+)\s+([\d.]+)\s+([\d.]+)(?:\s*\/\s*([\d.]+%?))?\s*\)$/i);
    if (rgbSlash) {
        const aRaw = rgbSlash[4];
        const a = aRaw === undefined ? 1 : (aRaw.endsWith('%') ? parseFloat(aRaw) / 100 : parseFloat(aRaw));
        return {r: parseFloat(rgbSlash[1]), g: parseFloat(rgbSlash[2]), b: parseFloat(rgbSlash[3]), a};
    }
    const rgbComma = val.match(/^rgba?\(\s*([\d.]+)\s*,\s*([\d.]+)\s*,\s*([\d.]+)(?:\s*,\s*([\d.]+))?\s*\)$/i);
    if (rgbComma) {
        return {
            r: parseFloat(rgbComma[1]),
            g: parseFloat(rgbComma[2]),
            b: parseFloat(rgbComma[3]),
            a: rgbComma[4] === undefined ? 1 : parseFloat(rgbComma[4]),
        };
    }
    throw new Error(`无法解析颜色值: ${raw} -> ${val}`);
}

function compositeOver(fg, bg) {
    const a = fg.a;
    return {
        r: fg.r * a + bg.r * (1 - a),
        g: fg.g * a + bg.g * (1 - a),
        b: fg.b * a + bg.b * (1 - a),
        a: 1,
    };
}

function relativeLuminance(c) {
    const lin = v => {
        const s = v / 255;
        return s <= 0.03928 ? s / 12.92 : Math.pow((s + 0.055) / 1.055, 2.4);
    };
    return 0.2126 * lin(c.r) + 0.7152 * lin(c.g) + 0.0722 * lin(c.b);
}

function contrastRatio(fg, bg) {
    const l1 = relativeLuminance(fg);
    const l2 = relativeLuminance(bg);
    return (Math.max(l1, l2) + 0.05) / (Math.min(l1, l2) + 0.05);
}

test('【真实行为 AC2】嵌入态字体库顶栏插入与副标题初态→就绪/缓存重入/代际竞态收敛', async () => {
    const fnNames = [
        'resolveFontsTopbarSubtitleFromDom',
        'updateAssetViewTopbarSubtitle',
        'restoreEmbeddedAssetTopbar',
        'runAssetViewRenderer',
        'renderActiveAssetView',
    ];
    const extracted = fnNames.map(name => extractFunctionSource(assetManagerJs, name)).join('\n\n');

    let topbarInserted = false;
    let subtitleNode = null;
    let workspaceState = {present: false, loading: false, error: false, total: null};

    const fakeRoot = {
        innerHTML: '',
        children: [],
        insertAdjacentHTML(pos, html) {
            assert.equal(pos, 'afterbegin', '嵌入态顶栏必须经 afterbegin 插入');
            topbarInserted = true;
            const spanMatch = html.match(/<div class="content-heading"><strong>([^<]*)<\/strong><span>([^<]*)<\/span><\/div>/);
            assert.ok(spanMatch, '嵌入态顶栏必须保留 .content-heading 结构');
            subtitleNode = {textContent: spanMatch[2]};
            this.innerHTML = `${html}${this.innerHTML}`;
            this.children = [{setAttribute() {}}, {setAttribute() {}}];
        },
        querySelector(sel) {
            if (sel === '.content-heading span') return topbarInserted ? subtitleNode : null;
            if (sel === '[data-fonts-workspace]') {
                if (!workspaceState.present) return null;
                return {
                    querySelector(sub) {
                        if (sub === '[data-fonts-loading]') return workspaceState.loading ? {} : null;
                        if (sub === '[data-fonts-error]') return workspaceState.error ? {} : null;
                        if (sub === '[data-fonts-total]') {
                            if (workspaceState.total === null) return null;
                            return {getAttribute: attr => (attr === 'data-fonts-total' ? String(workspaceState.total) : null)};
                        }
                        return null;
                    },
                };
            }
            return null;
        },
    };

    const renderFontsCalls = [];
    const sandbox = {
        activeTab: 'fonts',
        assetViewRenderSeq: 0,
        assetViewTopbarSnapshot: null,
        lastFontsTopbarSubtitle: '',
        root: fakeRoot,
        projects: [],
        registryProjectFilterId: '__all__',
        registryStatCategory: 'all',
        document: {
            documentElement: {
                classList: {contains: cls => cls === 'vault-shell-embedded'},
            },
        },
        assetBoardById: () => ({id: 'fonts', name: '字体库', system: true}),
        gwLoad: () => Promise.resolve({
            renderFontsManager() {
                renderFontsCalls.push(sandbox.assetViewRenderSeq);
                // 模拟 fonts.js 重写 root.innerHTML，清空顶栏后由 restoreEmbeddedAssetTopbar 补回
                topbarInserted = false;
                subtitleNode = null;
                fakeRoot.innerHTML = '<section data-fonts-workspace></section>';
            },
        }),
        renderRegistryOverview: () => '<div class="registry-overview-shell"></div>',
        renderRegistryToolbar: (_a, title, subtitle) => `<div class="registry-toolbar"><div class="content-heading"><strong>${title}</strong><span>${subtitle}</span></div></div>`,
        embeddedAssetTopbarMarkup: snap => `<div class="registry-overview-shell"></div><div class="registry-toolbar"><div class="content-heading"><strong>${snap.title}</strong><span>${snap.subtitle}</span></div></div>`,
        markInsertedTopbar: () => {},
        embeddedTopbarPresent: () => topbarInserted,
        scheduleRegistryOverviewStatsLayout: () => {},
        syncRegistryScrollTopButton: () => {},
        refreshIcons: () => {},
        showEmbeddedAssetViewFailure: (_seq, _domain, err) => { throw err; },
        console,
        Promise,
    };

    vm.runInNewContext(`${extracted}\nthis.__api = { renderActiveAssetView, updateAssetViewTopbarSubtitle, restoreEmbeddedAssetTopbar };`, sandbox);
    const {renderActiveAssetView, updateAssetViewTopbarSubtitle} = sandbox.__api;

    // 1. 首次冷启动（字库仍在加载）：顶栏插入且初态为「正在读取字库索引…」
    workspaceState = {present: true, loading: true, error: false, total: 0};
    renderActiveAssetView();
    assert.equal(topbarInserted, true, '首次进入字体库必须插入嵌入态顶栏');
    assert.equal(subtitleNode?.textContent, '正在读取字库索引…', '首次加载初态副标题应为「正在读取字库索引…」');
    await Promise.resolve();
    await Promise.resolve();
    assert.equal(topbarInserted, true, '域模块渲染后顶栏必须由 restoreEmbeddedAssetTopbar 恢复');
    assert.equal(subtitleNode?.textContent, '正在读取字库索引…', '字库加载中时恢复顶栏仍保持加载提示');

    // 2. 加载完成：受控入口写入就绪副标题；过期代际写入必须被守卫丢弃
    const seq1 = sandbox.assetViewRenderSeq;
    updateAssetViewTopbarSubtitle(seq1, '字体库 · 2,086 个家族');
    assert.equal(subtitleNode?.textContent, '字体库 · 2,086 个家族');
    updateAssetViewTopbarSubtitle(seq1 - 1, '过期代际不应写入');
    assert.equal(subtitleNode?.textContent, '字体库 · 2,086 个家族', '过期代际更新必须被丢弃');

    // 3. 缓存命中 / 视图重绘 / 重入字体库：副标题不得倒退卡死回「正在读取字库索引…」
    workspaceState = {present: true, loading: false, error: false, total: 2086};
    renderActiveAssetView();
    assert.equal(subtitleNode?.textContent, '字体库 · 2,086 个家族', '重绘同步插入顶栏不得回退到加载中');
    await Promise.resolve();
    await Promise.resolve();
    assert.equal(subtitleNode?.textContent, '字体库 · 2,086 个家族', '重绘异步恢复顶栏后仍保持就绪副标题');

    // 4. 竞态场景：即使上次未缓存（lastFontsTopbarSubtitle 为空）且异步通知被 seq 守卫丢弃，
    // 只要 fonts 工作区已画出 data-fonts-total，restoreEmbeddedAssetTopbar 也必须收敛到真实家族数
    sandbox.lastFontsTopbarSubtitle = '';
    workspaceState = {present: true, loading: false, error: false, total: 2086};
    renderActiveAssetView();
    await Promise.resolve();
    await Promise.resolve();
    assert.equal(subtitleNode?.textContent, '字体库 · 2,086 个家族', '竞态下须从已渲染字库工作区收敛真实家族数');

    // 5. 加载失败态：不得卡死在「正在读取字库索引…」
    sandbox.lastFontsTopbarSubtitle = '';
    workspaceState = {present: true, loading: false, error: true, total: 0};
    renderActiveAssetView();
    await Promise.resolve();
    await Promise.resolve();
    assert.equal(subtitleNode?.textContent, '字体库加载失败', '字库加载失败时须收敛为失败提示');
});

test('【真实行为 AC3】canvas-bridge.js 真实渲染输出无多余右花括号且包含工具栏完整四件套', () => {
    const fnSrc = extractFunctionSource(canvasBridgeJs, 'renderCanvasAssetsManager');
    const fakeRoot = {innerHTML: ''};
    const sandbox = {
        root: fakeRoot,
        canvasAssetsData: {items: [{id: 'a1'}]},
        activeCanvasAssetCategory: 'all',
        canvasAssetManageMode: false,
        canvasAssetQuery: '',
        canvasAssetSort: 'updated_desc',
        canvasAssetsLoading: false,
        selectedCanvasAssetIds: new Set(),
        normalizeCanvasAssetState: () => {},
        currentCanvasAssetItems: () => [{id: 'a1'}],
        groupCanvasAssetItems: () => [{id: 'g1'}],
        uniqueCanvasAssets: items => items,
        canvasAssetsForCategory: () => [{id: 'c1'}],
        selectedCanvasAsset: () => null,
        renderAssetTreePanel: () => '<aside class="asset-panel asset-nav"></aside>',
        escapeHtml: s => String(s),
        escapeAttr: s => String(s),
        canvasAssetViewTitle: () => '画布资产',
        canvasAssetViewSubtitle: () => '1 项素材',
        renderCanvasObjectBoard: () => '<div class="canvas-board"></div>',
        renderCanvasAssetGroup: () => '<div class="canvas-group"></div>',
        renderCanvasAssetDetail: () => '<div class="canvas-detail"></div>',
    };
    vm.runInNewContext(`${fnSrc}\nrenderCanvasAssetsManager();`, sandbox);

    const html = fakeRoot.innerHTML;
    assert.ok(!/<\/aside>\s*\}\s*<section/i.test(html), 'renderAssetTreePanel() 与主内容区之间不得存在多余右花括号 }');
    const toolsMatch = html.match(/<div class="asset-tools">([\s\S]*?)<\/div>/);
    assert.ok(toolsMatch, '必须渲染 .asset-tools 工具栏容器');
    const toolsHtml = toolsMatch[1];
    assert.match(toolsHtml, /data-canvas-asset-refresh[\s\S]*?刷新资源/, '工具栏必须包含「刷新资源」按钮');
    assert.match(toolsHtml, /id="canvasAssetSearch"/, '工具栏必须包含搜索框 #canvasAssetSearch');
    assert.match(toolsHtml, /<select id="canvasAssetSort"[^>]*style="width:124px;"/, '工具栏必须包含 124px 宽度的 #canvasAssetSort');
    assert.match(toolsHtml, /data-canvas-asset-manage[\s\S]*?批量管理/, '工具栏必须包含「批量管理」按钮（删按钮必红）');
});

test('【真实行为 AC1】media-canvas.js 缩放变换真实执行按 24*scale 双层同步网格步进', () => {
    const fnSrc = extractFunctionSource(mediaCanvasJs, 'applyDetailMediaCanvasTransform');
    const grid = {style: {backgroundPosition: '', backgroundSize: ''}};
    const world = {style: {zoom: '', left: '', top: '', setProperty() {}}};
    const scaleLabel = {textContent: ''};
    const sandbox = {
        detailViewerState: {mediaCanvasScale: 1.35, mediaCanvasX: 10, mediaCanvasY: 20},
        document: {
            querySelector: sel => {
                if (sel.includes('data-detail-media-canvas-world')) return world;
                if (sel.includes('asset-detail-media-canvas-grid')) return grid;
                return null;
            },
            querySelectorAll: () => [scaleLabel],
        },
        Math,
        Number,
        String,
    };
    vm.runInNewContext(`${fnSrc}\napplyDetailMediaCanvasTransform();`, sandbox);
    assert.equal(grid.style.backgroundSize, `${24 * 1.35}px ${24 * 1.35}px,${24 * 1.35}px ${24 * 1.35}px`);
    assert.equal(grid.style.backgroundPosition, `${10 * 1.35}px ${20 * 1.35}px,${10 * 1.35}px ${20 * 1.35}px`);
    assert.equal(scaleLabel.textContent, '135%');

    sandbox.detailViewerState.mediaCanvasScale = 2;
    vm.runInNewContext('applyDetailMediaCanvasTransform();', sandbox);
    assert.equal(grid.style.backgroundSize, '48px 48px,48px 48px', '放大 200% 时须精确同步为 48px 双层网格');
});

test('【真实对比度 AC4】LUT 详情查看器错误条与选中态在 dark/light 双主题满足 WCAG AA >= 4.5:1 且无暗色黑块回归', () => {
    const darkTokens = {
        '--panel': 'rgb(16 18 23)',
        '--card': 'rgb(23 25 32)',
        '--text': 'rgb(237 241 247)',
        '--muted': 'rgb(148 156 172)',
        '--gold-primary': 'rgb(223 195 132)',
        '--gold-light': 'rgb(245 227 183)',
        '--danger': 'rgb(248 113 113)',
    };
    const lightTokens = {
        '--gw-surface-panel': 'rgb(243 242 238)',
        '--gw-surface-card': 'rgb(252 251 248)',
        '--gw-text': 'rgb(30 32 36)',
        '--gw-text-muted': 'rgb(75 80 88)',
        '--gold-primary': 'rgb(117 85 28)',
        '--gold-deep': 'rgb(241 232 210)',
        '--danger': 'rgb(140 0 0)',
    };

    const darkErrRules = parseCssRule(assetManagerCss, /^\.asset-detail-lut-error$/);
    assert.ok(darkErrRules.length >= 1, '暗色 .asset-detail-lut-error 规则必须存在');
    const darkErr = darkErrRules[darkErrRules.length - 1].props;
    const darkStageBg = parseColor('var(--panel)', darkTokens);
    const darkErrBg = compositeOver(parseColor(darkErr.background, darkTokens), darkStageBg);
    const darkErrFg = parseColor(darkErr.color, darkTokens);
    const darkErrContrast = contrastRatio(darkErrFg, darkErrBg);
    assert.ok(darkErrContrast >= 4.5, `暗色 LUT 错误条对比度须 >= 4.5:1，当前仅 ${darkErrContrast.toFixed(2)}:1`);

    const lightErrRules = parseCssRule(assetVaultCss, /^html\[data-theme="light"\]\s+\.asset-detail-lut-error$/);
    assert.ok(lightErrRules.length >= 1, '亮色主题必须显式覆盖 .asset-detail-lut-error，禁止继承暗色深黑底');
    const lightErr = lightErrRules[lightErrRules.length - 1].props;
    const lightStageBg = parseColor('var(--gw-surface-panel)', lightTokens);
    const lightErrBg = compositeOver(parseColor(lightErr.background, lightTokens), lightStageBg);
    const lightErrFg = parseColor(lightErr.color, lightTokens);
    assert.ok(relativeLuminance(lightErrBg) > 0.7, '亮色 LUT 错误条必须为极浅状态底，禁止出现深黑块');
    const lightErrContrast = contrastRatio(lightErrFg, lightErrBg);
    assert.ok(lightErrContrast >= 4.5, `亮色 LUT 错误条对比度须 >= 4.5:1，当前仅 ${lightErrContrast.toFixed(2)}:1`);

    // 选中态样式与对比度检查（暗/亮双主题）
    const darkActiveRules = parseCssRule(assetManagerCss, /^\.asset-detail-lut-item\.is-active$/);
    assert.ok(darkActiveRules.length >= 1, '暗色 .asset-detail-lut-item.is-active 规则必须存在');
    const darkActive = darkActiveRules[darkActiveRules.length - 1].props;
    assert.equal(darkActive['border-color'], 'var(--gold-primary)', '暗色 LUT 选中项描边须消费 --gold-primary');
    const darkActiveBg = compositeOver(parseColor(darkActive.background, darkTokens), darkStageBg);
    const darkActiveFg = parseColor(darkActive.color, darkTokens);
    assert.ok(contrastRatio(darkActiveFg, darkActiveBg) >= 4.5, '暗色 LUT 选中项文字对比度须 >= 4.5:1');

    const lightActiveRules = parseCssRule(assetVaultCss, /^html\[data-theme="light"\]\s+\.asset-detail-lut-item\.is-active$/);
    assert.ok(lightActiveRules.length >= 1, '亮色 .asset-detail-lut-item.is-active 规则必须存在');
    const lightActive = lightActiveRules[lightActiveRules.length - 1].props;
    const lightActiveBg = compositeOver(parseColor(lightActive.background, lightTokens), lightStageBg);
    const lightActiveFg = parseColor(lightActive.color, lightTokens);
    assert.ok(contrastRatio(lightActiveFg, lightActiveBg) >= 4.5, '亮色 LUT 选中项文字对比度须 >= 4.5:1');
});

test('【静态契约】背景网格、嵌入态字体库轨道、工具栏宽度与 LUT 零裸 hex 守卫', () => {
    assert.match(assetManagerCss, /\.asset-detail-stage \{[^}]*background:rgb\(8 10 14\);/);
    assert.match(assetManagerCss, /\.asset-detail-stage::before \{[^}]*linear-gradient\(to right,rgb\(255 255 255 \/ \.026\) 1px,transparent 1px\),linear-gradient\(to bottom,rgb\(255 255 255 \/ \.026\) 1px,transparent 1px\);[^}]*background-size:24px 24px;/);
    assert.match(assetManagerCss, /\.asset-detail-media-canvas-stage \{[^}]*background:rgb\(8 10 14\);/);
    assert.match(assetManagerCss, /\.asset-detail-media-canvas-grid \{[^}]*background-color:rgb\(8 10 14\);[^}]*background-size:24px 24px;/);
    assert.doesNotMatch(assetManagerCss, /\.asset-detail-(?:stage|media-canvas-stage)\s*\{[^}]*#171a18/);

    assert.match(assetVaultCss, /html\[data-theme="light"\] \.asset-detail-stage,\s*html\[data-theme="light"\] \.asset-detail-media-canvas-stage,\s*html\[data-theme="light"\] \.asset-detail-audio-stage \{\s*background-color: var\(--chassis-bg\) !important;/);
    assert.match(assetVaultCss, /html\[data-theme="light"\] \.asset-detail-stage::before \{\s*background-image:\s*linear-gradient\(to right, rgb\(45 42 34 \/ \.06\) 1px, transparent 1px\),\s*linear-gradient\(to bottom, rgb\(45 42 34 \/ \.06\) 1px, transparent 1px\) !important;/);
    assert.match(assetVaultCss, /html\[data-theme="light"\] \.asset-detail-media-canvas-grid \{\s*background-color: var\(--chassis-bg\) !important;\s*background-image:\s*linear-gradient\(to right, rgb\(45 42 34 \/ \.06\) 1px, transparent 1px\),\s*linear-gradient\(to bottom, rgb\(45 42 34 \/ \.06\) 1px, transparent 1px\) !important;/);

    assert.match(assetVaultCss, /:not\(\.asset-manager-root-page-inbox\):not\(\.asset-manager-root-page-fonts\)/);
    assert.match(assetVaultCss, /html\.vault-shell-embedded body\.gw-signal\.gw-page--asset-manager #assetManagerRoot\.asset-manager-root-page-fonts \{[\s\S]*?grid-template-columns: 0 minmax\(0,1fr\) !important;/);
    assert.match(assetVaultCss, /@media \(max-width: 900px\)[\s\S]*?#assetManagerRoot\.asset-manager-root-page-fonts \{[\s\S]*?grid-template-columns: minmax\(0,1fr\) !important;\s*grid-template-rows: auto auto minmax\(360px,1fr\) !important;/);

    assert.match(assetManagerCss, /\.content-toolbar \.asset-tools > \.gw-select-shell \{ flex:0 0 auto; width:auto; min-width:112px; max-width:180px; \}/);
    assert.match(assetVaultCss, /\.content-toolbar \.asset-tools > \.gw-select-shell > \.gw-select-trigger \{ min-height: 32px; height: 32px; padding: 0 10px; \}/);

    const lutRules = assetManagerCss.split(/\r?\n/).filter(line => /^\.asset-detail-lut-/.test(line));
    assert.ok(lutRules.length >= 40, 'LUT 详情查看器规则块不应缺失');
    const joined = lutRules.join('\n');
    assert.equal((joined.match(/#[0-9a-fA-F]{6}\b/g) || []).length, 0, 'LUT 详情规则禁止裸 6 位 hex');
    assert.match(assetManagerCss, /\.asset-detail-lut-item strong \{[^}]*font-size:var\(--gw-type-body-md\);[^}]*font-weight:var\(--gw-weight-medium\);/);
    assert.match(assetManagerCss, /\.asset-detail-lut-strength input\[type="range"\] \{[^}]*accent-color:var\(--gold-primary\);/);
});
