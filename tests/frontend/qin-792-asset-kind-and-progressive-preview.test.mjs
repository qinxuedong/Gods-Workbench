import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath, pathToFileURL } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const ASSET_MANAGER_PATH = path.join(ROOT, 'web/js/modules/asset-manager.js');
const MEDIA_CANVAS_PATH = path.join(ROOT, 'web/js/modules/asset-manager/media-canvas.js');

function readText(filePath) {
    return readFileSync(filePath, 'utf8');
}

function extractFunction(source, name) {
    const marker = `function ${name}(`;
    const start = source.indexOf(marker);
    assert.ok(start >= 0, `未找到函数 ${name}`);
    let parenDepth = 0;
    let paramsDone = false;
    let depth = 0;
    let inSingle = false;
    let inDouble = false;
    let inTemplate = false;
    let escaped = false;
    let bodyStarted = false;
    for (let i = start + marker.length - 1; i < source.length; i += 1) {
        const ch = source[i];
        if (escaped) {
            escaped = false;
            continue;
        }
        if (ch === '\\') {
            escaped = true;
            continue;
        }
        if (!inDouble && !inTemplate && ch === "'") {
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
        if (!paramsDone) {
            if (ch === '(') parenDepth += 1;
            else if (ch === ')') {
                parenDepth -= 1;
                if (parenDepth === 0) paramsDone = true;
            }
            continue;
        }
        if (ch === '{') {
            depth += 1;
            bodyStarted = true;
        } else if (ch === '}') {
            depth -= 1;
            if (bodyStarted && depth === 0) return source.slice(start, i + 1);
        }
    }
    throw new Error(`函数 ${name} 未找到匹配花括号`);
}

function buildAssetManagerRuntime() {
    const src = readText(ASSET_MANAGER_PATH);
    const lines = src.split(/\r?\n/);
    const constSlice = lines
        .filter((line) => /^const ASSET_(DOCUMENT_PREVIEW|3D_PREVIEW|FONT_PREVIEW_EXTENSIONS|LUT_PREVIEW|AUDIO_PREVIEW|PREVIEW_RENDER|EDITABLE_TEXT|IMAGE|BINARY_NON_TEXT|PREVIEW_EXTENSIONS|BROWSER|VIDEO)/.test(line))
        .join('\n');
    const fnNames = [
        'assetFileExtension',
        'assetSupportsImagePreview',
        'assetKind',
        'localItemKind',
        'assetPreviewUrl',
        'detailViewerType',
        'renderDetailUnsupportedCardHtml',
    ];
    const fnCode = fnNames.map((name) => extractFunction(src, name)).join('\n');
    const factory = new Function(
        'workflowSourceId',
        'applyClientJxlFallbackParam',
        'thumbnailCacheVersion',
        'escapeAttr',
        'escapeHtml',
        'formatFileSize',
        'detailViewerUrl',
        'detailViewerFileParams',
        `${constSlice}\n${fnCode}\nreturn { ASSET_IMAGE_EXTENSIONS, assetFileExtension, assetSupportsImagePreview, assetKind, localItemKind, assetPreviewUrl, detailViewerType, renderDetailUnsupportedCardHtml };`
    );
    return factory(
        () => '',
        () => {},
        'v1',
        (v) => String(v ?? '').replace(/"/g, '&quot;'),
        (v) => String(v ?? '').replace(/</g, '&lt;').replace(/>/g, '&gt;'),
        (bytes) => `${Number(bytes || 0)} B`,
        (_source, item) => `/api/asset-registry/assets/${encodeURIComponent(item.id || '')}/media`,
        (_source, item) => new URLSearchParams(item?.id ? { asset_id: item.id } : {})
    );
}

test('QIN-792 AC1：assetPreviewUrl 只要 item.id 非空且非远端即优先传 asset_id', () => {
    const rt = buildAssetManagerRuntime();
    const u1 = new URL(
        rt.assetPreviewUrl('/api/asset-registry/assets/ast_01/media', 2048, {
            id: 'ast_01',
            name: 'poster.png',
        }),
        'http://127.0.0.1:2077'
    );
    assert.equal(u1.pathname, '/api/media-preview');
    assert.equal(u1.searchParams.get('asset_id'), 'ast_01');
    assert.equal(u1.searchParams.get('w'), '2048');
    assert.equal(u1.searchParams.get('url'), null);

    // 远端素材不走 asset_id
    const uRemote = new URL(
        rt.assetPreviewUrl('/api/asset-registry/assets/ast_remote/media', 256, {
            id: 'ast_remote',
            name: 'remote.png',
            is_remote: true,
        }),
        'http://127.0.0.1:2077'
    );
    assert.equal(uRemote.searchParams.get('asset_id'), null);
    assert.equal(uRemote.searchParams.get('url'), '/api/asset-registry/assets/ast_remote/media');
});

test('QIN-792 AC2：未知格式返回 other/unsupported，二进制移出 text，图片仅限明确扩展名或 image/* MIME', () => {
    const rt = buildAssetManagerRuntime();
    assert.ok(rt.ASSET_IMAGE_EXTENSIONS.has('png'));
    assert.ok(!rt.ASSET_IMAGE_EXTENSIONS.has('frameref'));
    assert.ok(!rt.ASSET_IMAGE_EXTENSIONS.has('psd'));

    // .frameref 未知格式不再兜底当图片
    const frameref = { id: 'f1', name: 'shot_01.frameref', url: '/api/asset-registry/assets/f1/media' };
    assert.equal(rt.assetKind(frameref), 'other');
    assert.equal(rt.localItemKind(frameref), 'other');
    assert.equal(rt.detailViewerType('registry', frameref), 'unsupported');

    // 二进制 zip / psd / aep 移出 text，归入 other / unsupported
    for (const filename of ['archive.zip', 'layer.psd', 'motion.aep']) {
        const item = { id: 'b1', name: filename, kind: 'project_file', url: `/assets/${filename}` };
        assert.equal(rt.assetKind(item), 'other', `${filename} 不应归为 text 或 image`);
        assert.equal(rt.detailViewerType('registry', item), 'unsupported', `${filename} 详情应为 unsupported`);
    }

    // .blend 归入 model，严禁当 text 读取
    const blend = { id: 'm1', name: 'hero.blend', kind: 'project_file', url: '/assets/hero.blend' };
    assert.equal(rt.assetKind(blend), 'model');
    assert.equal(rt.detailViewerType('registry', blend), 'model');

    // 真实文本与真实图片保持正确分类
    assert.equal(rt.assetKind({ name: 'script.txt' }), 'text');
    assert.equal(rt.detailViewerType('registry', { name: 'script.txt' }), 'text');
    assert.equal(rt.assetKind({ name: 'still.png' }), 'image');
    assert.equal(rt.detailViewerType('registry', { name: 'still.png' }), 'image');
    assert.equal(rt.assetKind({ name: 'noext', mime_type: 'image/webp' }), 'image');

    // 详情「暂不支持预览」卡片包含扩展名、大小、路径与打开/下载操作
    const cardHtml = rt.renderDetailUnsupportedCardHtml('registry', {
        id: 'f1',
        name: 'shot_01.frameref',
        size: 4096,
        relative_path: 'project/shot_01.frameref',
    });
    assert.match(cardHtml, /暂不支持预览 \.FRAMEREF 格式/);
    assert.match(cardHtml, /4096 B/);
    assert.match(cardHtml, /project\/shot_01\.frameref/);
    assert.match(cardHtml, /data-detail-unsupported-download/);
    assert.match(cardHtml, /data-detail-file-reveal/);
    assert.ok(!cardHtml.includes('编辑图片'));
});

test('QIN-792 AC3：真实加载 media-canvas.js 验证 2048 渐进加载、慢/失败/取消/乱序守卫与缩放防跳变', async () => {
    const rt = buildAssetManagerRuntime();
    // 构造最小 DOM 宿主，直接 import 真实产品模块 media-canvas.js
    const listeners = new Map();
    const makeStubEl = () => ({
        style: {},
        dataset: {},
        classList: { add() {}, remove() {}, toggle() {}, contains: () => false },
        appendChild() {},
        removeChild() {},
        insertAdjacentHTML() {},
        setAttribute() {},
        removeAttribute() {},
        getAttribute: () => null,
        addEventListener() {},
        removeEventListener() {},
        querySelector: () => null,
        querySelectorAll: () => [],
        getBoundingClientRect: () => ({ width: 0, height: 0, left: 0, top: 0 }),
    });
    const fakeDocument = {
        addEventListener(type, fn) {
            listeners.set(type, fn);
        },
        removeEventListener() {},
        getElementById() {
            return makeStubEl();
        },
        querySelector() {
            return null;
        },
        querySelectorAll() {
            return [];
        },
        createElement() {
            return makeStubEl();
        },
        body: makeStubEl(),
        head: makeStubEl(),
        documentElement: makeStubEl(),
    };
    const prevDoc = globalThis.document;
    const prevWin = globalThis.window;
    const prevLocation = globalThis.location;
    const prevLocalStorage = globalThis.localStorage;
    globalThis.document = fakeDocument;
    globalThis.location = { origin: 'http://127.0.0.1:2077', protocol: 'http:', host: '127.0.0.1:2077', search: '' };
    globalThis.localStorage = { getItem: () => null, setItem() {}, removeItem() {} };
    globalThis.window = {
        addEventListener() {},
        removeEventListener() {},
        location: globalThis.location,
        localStorage: globalThis.localStorage,
        matchMedia: () => ({ matches: false, addEventListener() {}, removeEventListener() {} }),
    };

    const assetManagerMod = await import(`${pathToFileURL(ASSET_MANAGER_PATH).href}`);
    const mediaCanvasMod = await import(`${pathToFileURL(MEDIA_CANVAS_PATH).href}`);
    const detailViewerState = assetManagerMod.detailViewerState;
    const item1 = {
        id: 'img_1',
        name: 'huge_4k.png',
        url: '/api/asset-registry/assets/img_1/media',
        natural_w: 4096,
        natural_h: 2304,
    };
    Object.assign(detailViewerState, {
        open: true,
        source: 'registry',
        id: 'img_1',
        items: [item1],
        index: 0,
        mediaCanvasActiveId: 'img_1',
        mediaCanvasLayout: {},
        mediaCanvasSelectedIds: new Set(['img_1']),
        mediaCanvasSelectionOrder: ['img_1'],
        mediaCanvasGroups: [],
        mediaCanvasAnnotations: [],
        mediaCanvasDrawings: [],
        mediaCanvasFitted: true,
        mediaCanvasScale: 0.81,
    });

    try {
        // 1. 首屏渲染应使用 2048 轻量预览图 + aspect-ratio 占位 + 加载角标
        const html = mediaCanvasMod.renderDetailMediaCanvasNode('registry', item1);
        assert.match(html, /src="\/api\/media-preview\?[^"]*w=2048[^"]*asset_id=img_1/);
        assert.match(html, /data-detail-media-original-src="\/api\/asset-registry\/assets\/img_1\/media"/);
        assert.match(html, /data-detail-media-asset-id="img_1"/);
        assert.match(html, /data-detail-media-progressive="loading"/);
        assert.match(html, /aspect-ratio:4096 \/ 2304/);
        assert.match(html, /高清原图加载中…/);

        // 2. 模拟慢加载（300ms / 2000ms）后平滑升级为原图且隐藏角标
        const createdLoaders = [];
        const makeDomNode = (assetId, originalSrc, previewSrc) => {
            const textNode = { textContent: '高清原图加载中…' };
            const badge = {
                hidden: false,
                dataset: { state: 'loading' },
                querySelector: () => textNode,
            };
            const clip = { style: { aspectRatio: '4096 / 2304' } };
            const node = {
                dataset: { detailMediaCanvasNode: assetId },
                querySelector: (sel) => (sel.includes('progressive-badge') ? badge : null),
            };
            const img = {
                src: previewSrc,
                isConnected: true,
                dataset: {
                    detailMediaNatural: assetId,
                    detailMediaAssetId: assetId,
                    detailMediaOriginalSrc: originalSrc,
                    detailMediaProgressive: 'loading',
                },
                closest: (sel) => {
                    if (sel.includes('canvas-node')) return node;
                    if (sel.includes('node-clip')) return clip;
                    return null;
                },
            };
            return { img, badge, textNode, clip, node };
        };

        const previewUrl = rt.assetPreviewUrl(item1.url, 2048, item1);
        const dom1 = makeDomNode('img_1', item1.url, previewUrl);
        const fakeRoot1 = { querySelectorAll: () => [dom1.img] };
        mediaCanvasMod.hydrateDetailMediaCanvasProgressive(fakeRoot1, () => {
            const loader = { onload: null, onerror: null, src: '' };
            createdLoaders.push(loader);
            return loader;
        });
        assert.equal(createdLoaders.length, 1);
        assert.equal(createdLoaders[0].src, item1.url);
        // 加载期间仍展示 2048 预览图与角标
        assert.equal(dom1.img.src, previewUrl);
        assert.equal(dom1.badge.hidden, false);

        // 原图到达后无缝升级
        createdLoaders[0].onload();
        assert.equal(dom1.img.src, item1.url);
        assert.equal(dom1.img.dataset.detailMediaProgressive, 'original');
        assert.equal(dom1.badge.hidden, true);

        // 同比例从 2048 -> 4096 不触发重排/缩放跳变
        detailViewerState.mediaCanvasLayout.img_1 = { x: 0, y: 0, width: 2048, height: 1152, auto: true };
        detailViewerState.mediaCanvasFitted = true;
        detailViewerState.mediaCanvasScale = 0.81;
        item1.natural_w = 2048;
        item1.natural_h = 1152;
        mediaCanvasMod.captureDetailMediaCanvasNaturalSize({
            target: {
                closest: () => ({
                    ...dom1.img,
                    naturalWidth: 4096,
                    naturalHeight: 2304,
                }),
            },
        });
        assert.equal(detailViewerState.mediaCanvasLayout.img_1.width, 2048, '同比例原图升级不应改写画布盒宽导致缩放跳变');
        assert.equal(detailViewerState.mediaCanvasScale, 0.81, '同比例原图升级不应引发缩放比例跳变');
        assert.equal(detailViewerState.mediaCanvasFitted, true);

        // 3. 乱序守卫：切到 img_2 后，img_1 的迟到 onload 不得覆盖 img_2
        const domRace = makeDomNode('img_1', '/api/asset-registry/assets/img_1/media', previewUrl);
        let raceLoader = null;
        mediaCanvasMod.hydrateDetailMediaCanvasProgressive(
            { querySelectorAll: () => [domRace.img] },
            () => {
                raceLoader = { onload: null, onerror: null, src: '' };
                return raceLoader;
            }
        );
        domRace.img.dataset.detailMediaAssetId = 'img_2';
        domRace.img.src = '/api/media-preview?asset_id=img_2&w=2048';
        raceLoader.onload();
        assert.equal(domRace.img.src, '/api/media-preview?asset_id=img_2&w=2048');

        // 4. 取消守卫：关闭详情后迟到 onload 不得回写
        const domCancel = makeDomNode('img_3', '/api/asset-registry/assets/img_3/media', '/api/media-preview?asset_id=img_3&w=2048');
        let cancelLoader = null;
        mediaCanvasMod.hydrateDetailMediaCanvasProgressive(
            { querySelectorAll: () => [domCancel.img] },
            () => {
                cancelLoader = { onload: null, onerror: null, src: '' };
                return cancelLoader;
            }
        );
        detailViewerState.open = false;
        cancelLoader.onload();
        assert.equal(domCancel.img.src, '/api/media-preview?asset_id=img_3&w=2048');

        // 5. 失败降级：原图加载失败时保留 2048 预览图并显示清晰错误角标
        detailViewerState.open = true;
        const domFail = makeDomNode('img_4', '/api/asset-registry/assets/img_4/media', '/api/media-preview?asset_id=img_4&w=2048');
        let failLoader = null;
        mediaCanvasMod.hydrateDetailMediaCanvasProgressive(
            { querySelectorAll: () => [domFail.img] },
            () => {
                failLoader = { onload: null, onerror: null, src: '' };
                return failLoader;
            }
        );
        failLoader.onerror();
        assert.equal(domFail.img.src, '/api/media-preview?asset_id=img_4&w=2048');
        assert.equal(domFail.img.dataset.detailMediaProgressive, 'preview-fallback');
        assert.equal(domFail.badge.dataset.state, 'error');
        assert.match(domFail.textNode.textContent, /原图加载失败/);
    } finally {
        mediaCanvasMod.cancelDetailMediaProgressiveUpgrades();
        globalThis.document = prevDoc;
        globalThis.window = prevWin;
        globalThis.location = prevLocation;
        globalThis.localStorage = prevLocalStorage;
    }
});
