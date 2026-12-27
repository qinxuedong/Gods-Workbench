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

// QIN-795 (#1139)：画布资产目的地视图缩略图、去裸露 API URL、来源画布/时间与计数消歧行为回归测试。
// 基于真实产品模块（asset-manager.js + canvas-bridge.js）在最小 DOM 宿主中验证运行行为。
import assert from 'node:assert/strict';
import path from 'node:path';
import test from 'node:test';
import { pathToFileURL } from 'node:url';
import { createAssetViewHost } from './qin-602-asset-view-harness.mjs';

function sampleCanvasPayload() {
    return {
        categories: [
            { id: 'smart', name: '智能画布', count: 2 },
            { id: 'classic', name: '普通画布', count: 1 },
            { id: 'reference', name: '参考画布', count: 1 },
        ],
        canvases: [
            {
                canvas_id: 'cv_smart_1',
                title: '第一集分镜画布',
                kind: 'smart',
                updated_at: '2026-12-25T10:30:00Z',
                created_at: '2026-12-24T08:00:00Z',
            },
            {
                canvas_id: 'cv_smart_2',
                title: '空画布占位',
                kind: 'smart',
                updated_at: '2026-12-25T11:00:00Z',
            },
            {
                canvas_id: 'cv_classic_1',
                title: '美术概念画板',
                kind: 'classic',
                updated_at: '2026-12-25T14:20:00Z',
            },
            {
                canvas_id: 'cv_ref_1',
                title: '角色参考板',
                kind: 'reference',
                updated_at: '2026-12-26T09:15:00Z',
            },
            {
                canvas_id: 'cv_classic_2',
                title: '后期合成画布',
                kind: 'classic',
                updated_at: '2026-12-26T10:00:00Z',
            },
        ],
        items: [
            {
                id: 'cv_smart_1::node_png_1',
                asset_id: 'ast_png_001',
                canvas_id: 'cv_smart_1',
                canvas_title: '第一集分镜画布',
                canvas_kind: 'smart',
                name: 'shot_01_keyframe.png',
                url: '/api/asset-registry/assets/ast_png_001/media',
                kind: 'image',
                source: 'canvas_node',
            },
            {
                id: 'cv_ref_1::ref::0',
                asset_id: 'ast_ver_002',
                canvas_id: 'cv_ref_1',
                canvas_title: '',
                canvas_kind: 'reference',
                name: '/api/asset-registry/assets/ast_ver_002/image-versions/ver_3/media',
                url: '/api/asset-registry/assets/ast_ver_002/image-versions/ver_3/media',
                kind: 'image',
                source: 'reference_item',
            },
            {
                id: 'cv_classic_1::node_mp4_1',
                asset_id: '',
                canvas_id: 'cv_classic_1',
                canvas_title: '美术概念画板',
                canvas_kind: 'classic',
                name: 'animatic_cut.mp4',
                url: '/api/asset-registry/assets/ast_mp4_003/media',
                kind: 'video',
                source: 'canvas_node',
            },
            {
                id: 'cv_classic_2::node_mkv_1',
                asset_id: 'ast_mkv_004',
                canvas_id: 'cv_classic_2',
                canvas_title: '后期合成画布',
                canvas_kind: 'classic',
                name: 'composite_pass.mkv',
                url: '/api/asset-registry/assets/ast_mkv_004/media',
                kind: 'video',
                source: 'canvas_node',
            },
        ],
    };
}

test('QIN-795 AC1 & AC2：画布资产视图真实缩略图、视频转码/直放、零裸露 API URL、来源/时间、计数消歧与选中态', async () => {
    const host = await createAssetViewHost();
    try {
        const main = await import(pathToFileURL(path.join(host.tree, 'web/js/modules/asset-manager.js')).href);
        const canvasBridge = await import(pathToFileURL(path.join(host.tree, 'web/js/modules/asset-manager/canvas-bridge.js')).href);

        const payload = sampleCanvasPayload();
        main.setCanvasAssetsData(payload);
        main.setActiveTab('canvas-assets');
        main.setActiveCanvasAssetCategory('all');
        main.setActiveCanvasAssetCanvasId('');
        main.setSelectedCanvasAssetId('cv_ref_1::ref::0');

        // 1. 真实渲染画布资产视图
        canvasBridge.renderCanvasAssetsManager();
        const root = main.root;
        const cards = root.querySelectorAll('[data-canvas-asset-card]');
        assert.equal(cards.length, 4, '应渲染 4 张画布资产卡片');

        // 2. PNG 卡片必须走真实 asset_id（ast_png_001），不得把组合键 cv_smart_1::node_png_1 传给 media-preview
        const pngCard = root.querySelector('[data-canvas-asset-card="cv_smart_1::node_png_1"]');
        assert.ok(pngCard, 'PNG 卡片应存在');
        const pngImg = pngCard.querySelector('img');
        assert.ok(pngImg, 'PNG 卡片应渲染 <img> 缩略图而非暂无预览');
        assert.match(pngImg.getAttribute('src') || '', /^\/api\/media-preview\?.*asset_id=ast_png_001(?:&|$)/);
        assert.doesNotMatch(pngImg.getAttribute('src') || '', /cv_smart_1/);

        // 3. 无扩展名但带 image-versions 的图片卡片同样渲染真实缩略图（?w=256）
        const verCard = root.querySelector('[data-canvas-asset-card="cv_ref_1::ref::0"]');
        assert.ok(verCard, '版本图卡片应存在');
        const verImg = verCard.querySelector('img');
        assert.ok(verImg, 'image-versions 卡片应渲染 <img> 缩略图');
        assert.equal(
            verImg.getAttribute('src'),
            '/api/asset-registry/assets/ast_ver_002/image-versions/ver_3/media?w=256'
        );

        // 4. MP4 卡片首帧走真实 asset_id，hover <video> 保持浏览器直放直链；
        //    MKV 非浏览器直放格式 hover <video> 必须走 /api/media-transcode?asset_id=ast_mkv_004（不得退化为 url= 或带组合 id）
        const mp4Card = root.querySelector('[data-canvas-asset-card="cv_classic_1::node_mp4_1"]');
        assert.ok(mp4Card, 'MP4 卡片应存在');
        const mp4Poster = mp4Card.querySelector('img.asset-video-poster');
        assert.ok(mp4Poster, 'MP4 卡片应渲染视频首帧缩略图');
        assert.match(mp4Poster.getAttribute('src') || '', /^\/api\/media-preview\?.*asset_id=ast_mp4_003(?:&|$)/);
        const mp4HoverVideo = mp4Card.querySelector('video.asset-video-hover[data-asset-hover-preview="video"]');
        assert.ok(mp4HoverVideo, 'MP4 卡片应渲染 hover <video>');
        assert.equal(
            mp4HoverVideo.getAttribute('src'),
            '/api/asset-registry/assets/ast_mp4_003/media',
            'MP4 浏览器直放格式应保持原直链'
        );

        const mkvCard = root.querySelector('[data-canvas-asset-card="cv_classic_2::node_mkv_1"]');
        assert.ok(mkvCard, 'MKV 卡片应存在');
        const mkvHoverVideo = mkvCard.querySelector('video.asset-video-hover[data-asset-hover-preview="video"]');
        assert.ok(mkvHoverVideo, 'MKV 卡片应渲染 hover <video>');
        const mkvVideoSrc = mkvHoverVideo.getAttribute('src') || '';
        assert.match(
            mkvVideoSrc,
            /^\/api\/media-transcode\?(?:.*&)?asset_id=ast_mkv_004(?:&|$)/,
            '非浏览器直放格式（.mkv）应走 asset_id 转码地址'
        );
        assert.doesNotMatch(mkvVideoSrc, /[?&]url=/, '组合 ID 的 MKV 不得退化为 url= 模式');
        assert.doesNotMatch(mkvVideoSrc, /cv_classic_2/, 'MKV 转码地址不得携带组合键');

        // 5. 全视图 DOM 可见文本严禁裸露 /api/ 或 /api/asset-registry/ URL 字符串
        const fullText = root.textContent || '';
        assert.doesNotMatch(fullText, /\/api\/asset-registry\//, '视图与详情面板不得裸露打印 /api/asset-registry/ URL');
        assert.doesNotMatch(fullText, /\/api\/media-preview/, '视图不得裸露打印 /api/media-preview URL');
        const detailLabel = root.querySelector('.detail-asset-label');
        assert.ok(detailLabel, '详情底部应渲染人类可读资产/版本标签');
        assert.match(detailLabel.textContent || '', /编辑版本 v3/, '应提取人类可读版本标签替代裸 URL');

        // 6. 来源画布名与更新时间从 canvases 正确回填且绝不显示「未知」
        const detailMetas = [...root.querySelectorAll('.detail-meta')];
        const sourceCanvasMeta = detailMetas.find(el => (el.textContent || '').includes('来源画布'));
        const updatedAtMeta = detailMetas.find(el => (el.textContent || '').includes('更新时间'));
        assert.ok(sourceCanvasMeta, '详情应包含来源画布字段');
        assert.ok(updatedAtMeta, '详情应包含更新时间字段');
        assert.match(sourceCanvasMeta.textContent || '', /角色参考板/, 'item.canvas_title 为空时应按 canvas_id 关联画布标题');
        assert.doesNotMatch(sourceCanvasMeta.textContent || '', /未知/, '来源画布不得显示未知');
        assert.doesNotMatch(updatedAtMeta.textContent || '', /未知/, 'ISO updated_at 格式化后不得显示未知');
        assert.match(updatedAtMeta.textContent || '', /2026/, '更新时间应渲染真实年份');

        // 7. 顶部「画布」统计芯片与视图头部清晰消歧「画布数」与「画布内资产数」，并校验芯片选中高亮态
        const statsWrapper = host.document.createElement('div');
        statsWrapper.innerHTML = main.renderRegistryOverviewStats();
        const canvasChip = statsWrapper.querySelector('[data-registry-stat="reference-canvas"]');
        assert.ok(canvasChip, '顶部画布统计芯片应存在');
        assert.equal(canvasChip.getAttribute('data-canvas-count'), '5');
        assert.equal(canvasChip.getAttribute('data-canvas-asset-count'), '4');
        assert.match(canvasChip.textContent || '', /5/, '芯片主数字应为 5 个画布');
        assert.match(canvasChip.textContent || '', /4 资产/, '芯片副标签应明确标注 4 资产消歧');
        assert.match(canvasChip.getAttribute('title') || '', /5 个画布 · 4 个资产/);
        assert.equal(canvasChip.classList.contains('active'), true, '进入 canvas-assets 后画布芯片必须具备 .active 高亮');
        assert.equal(canvasChip.getAttribute('aria-pressed'), 'true', '进入 canvas-assets 后画布芯片 aria-pressed 必须为 true');

        const headingSub = root.querySelector('.content-heading span');
        assert.ok(headingSub, '视图头部副标题应存在');
        assert.match(headingSub.textContent || '', /共 5 个画布 · 含 4 个资产/, '视图头部应明确消歧画布数与资产数');

        // 8. 卡片点击选中态护栏：初始选中 verCard，点击 pngCard 后选中态与右侧详情同步切换
        assert.equal(verCard.classList.contains('active'), true, '初始选中卡片应具备 .active');
        assert.equal(pngCard.classList.contains('active'), false, '未选中卡片不应具备 .active');
        root.dispatchEvent({ type: 'click', target: pngCard, preventDefault() {}, stopPropagation() {} });
        await new Promise(r => setTimeout(r, 30));
        const pngCardAfter = root.querySelector('[data-canvas-asset-card="cv_smart_1::node_png_1"]');
        const verCardAfter = root.querySelector('[data-canvas-asset-card="cv_ref_1::ref::0"]');
        assert.equal(pngCardAfter?.classList.contains('active'), true, '点击新卡片后该卡应具备 .active');
        assert.equal(verCardAfter?.classList.contains('active'), false, '点击新卡片后原选中卡应移除 .active');
        const detailNameAfter = root.querySelector('.asset-detail .detail-name');
        const detailLabelAfter = root.querySelector('.asset-detail .detail-asset-label');
        assert.equal((detailNameAfter?.textContent || '').trim(), 'shot_01_keyframe.png', '点击新卡片后详情名称应同步更新');
        assert.match(detailLabelAfter?.textContent || '', /shot_01_keyframe\.png/, '点击新卡片后详情底部标签应同步更新');
    } finally {
        host.dispose();
    }
});

test('QIN-795 GW-DoD-v1 异步风险：缩略图缺失降级、真实 300ms/2000ms 慢加载、切离取消与乱序守卫', async () => {
    let callCount = 0;
    let resolveSlow;
    let resolveFast;
    let resolveAfterLeave;
    let delayNextMs = 0;
    let delayedPayload = null;
    let interceptCanvasRefresh = false;
    const makeJsonResponse = (data) => ({
        ok: true,
        status: 200,
        headers: { get: () => 'application/json' },
        json: async () => data,
        text: async () => JSON.stringify(data),
    });
    const host = await createAssetViewHost({
        fetchImpl: (url) => {
            if (interceptCanvasRefresh && String(url).includes('/api/canvas-assets')) {
                if (delayNextMs > 0) {
                    const ms = delayNextMs;
                    const data = delayedPayload;
                    delayNextMs = 0;
                    delayedPayload = null;
                    return new Promise(resolve => {
                        setTimeout(() => resolve(makeJsonResponse(data)), ms);
                    });
                }
                callCount += 1;
                const current = callCount;
                return new Promise(resolve => {
                    if (current === 1) resolveSlow = (data) => resolve(makeJsonResponse(data));
                    else if (current === 2) resolveFast = (data) => resolve(makeJsonResponse(data));
                    else resolveAfterLeave = (data) => resolve(makeJsonResponse(data));
                });
            }
            if (String(url).includes('/api/asset-inbox')) return new Promise(() => {});
            return Promise.reject(new Error('QIN-795 测试宿主不提供网络'));
        },
    });
    try {
        const main = await import(pathToFileURL(path.join(host.tree, 'web/js/modules/asset-manager.js')).href);
        const canvasBridge = await import(pathToFileURL(path.join(host.tree, 'web/js/modules/asset-manager/canvas-bridge.js')).href);

        // 1. 失败降级：url 缺失的画布资产渲染优雅占位，无裸 URL，不发空 src 请求
        main.setCanvasAssetsData({
            categories: [{ id: 'smart', name: '智能画布', count: 1 }],
            canvases: [{ canvas_id: 'cv_fail', title: '缺失预览画布', kind: 'smart', updated_at: '2026-12-26T01:00:00Z' }],
            items: [{
                id: 'cv_fail::node_missing',
                asset_id: 'ast_missing',
                canvas_id: 'cv_fail',
                canvas_title: '缺失预览画布',
                canvas_kind: 'smart',
                name: 'missing_thumb.png',
                url: '',
                kind: 'image',
            }],
        });
        main.setActiveCanvasAssetCategory('all');
        canvasBridge.renderCanvasAssetsManager();
        const fallbackNode = main.root.querySelector('[data-canvas-asset-card="cv_fail::node_missing"] .preview-unavailable');
        assert.ok(fallbackNode, 'url 缺失时应渲染优雅占位而非破图');
        assert.match(fallbackNode.textContent || '', /暂无预览/);
        assert.doesNotMatch(main.root.textContent || '', /\/api\//);

        // 2. 真实 300ms 与 2000ms 慢加载档位：慢期间展示加载态，结束后退出加载态并渲染新卡片
        interceptCanvasRefresh = true;
        main.setActiveTab('canvas-assets');
        for (const delayMs of [300, 2000]) {
            const label = `慢加载画布_${delayMs}ms`;
            delayNextMs = delayMs;
            delayedPayload = {
                categories: [{ id: 'smart', name: '智能画布', count: 1 }],
                canvases: [{ canvas_id: `cv_slow_${delayMs}`, title: label, kind: 'smart', updated_at: '2026-12-26T12:00:00Z' }],
                items: [{
                    id: `cv_slow_${delayMs}::node_1`,
                    asset_id: `ast_slow_${delayMs}`,
                    canvas_id: `cv_slow_${delayMs}`,
                    canvas_title: label,
                    canvas_kind: 'smart',
                    name: `slow_${delayMs}.png`,
                    url: `/api/asset-registry/assets/ast_slow_${delayMs}/media`,
                    kind: 'image',
                }],
            };
            const startedAt = Date.now();
            const slowPromise = canvasBridge.refreshCanvasAssets();
            assert.equal(main.canvasAssetsLoading, true, `${delayMs}ms 慢请求在途时 canvasAssetsLoading 应为 true`);
            canvasBridge.renderCanvasAssetsManager();
            assert.ok(
                main.root.querySelector('[data-canvas-assets-loading="true"]'),
                `${delayMs}ms 慢加载期间视图应展示加载态提示`
            );
            await slowPromise;
            const elapsed = Date.now() - startedAt;
            assert.ok(elapsed >= delayMs - 30, `${delayMs}ms 档位应真实等待至少 ${delayMs - 30}ms（实测 ${elapsed}ms）`);
            assert.equal(main.canvasAssetsLoading, false, `${delayMs}ms 慢请求结束后应退出加载态`);
            canvasBridge.renderCanvasAssetsManager();
            assert.equal(
                main.root.querySelector('[data-canvas-assets-loading="true"]'),
                null,
                `${delayMs}ms 慢请求结束后应移除加载占位`
            );
            assert.equal(
                main.root.querySelectorAll('[data-canvas-asset-card]').length,
                1,
                `${delayMs}ms 慢请求结束后应正常渲染卡片`
            );
            assert.equal(main.canvasAssetsData.canvases[0]?.title, label);
        }

        // 3. 乱序守卫：慢请求 1 晚于快请求 2 返回，不得覆盖新数据
        const p1 = canvasBridge.refreshCanvasAssets();
        const p2 = canvasBridge.refreshCanvasAssets();
        const freshPayload = {
            categories: [{ id: 'smart', name: '智能画布', count: 1 }],
            canvases: [{ canvas_id: 'cv_fresh', title: '最新画布', kind: 'smart', updated_at: '2026-12-26T12:00:00Z' }],
            items: [{
                id: 'cv_fresh::node_1',
                asset_id: 'ast_fresh',
                canvas_id: 'cv_fresh',
                canvas_title: '最新画布',
                canvas_kind: 'smart',
                name: 'fresh.png',
                url: '/api/asset-registry/assets/ast_fresh/media',
                kind: 'image',
            }],
        };
        assert.equal(typeof resolveFast, 'function', '第二次刷新应发出受控网络请求');
        resolveFast(freshPayload);
        await p2;
        assert.equal(main.canvasAssetsLoading, false, '最新请求完成后应退出加载态');
        assert.equal(main.canvasAssetsData.canvases[0]?.title, '最新画布');

        await new Promise(r => setTimeout(r, 30));
        resolveSlow({
            categories: [],
            canvases: [{ canvas_id: 'cv_stale', title: '过期旧画布', kind: 'smart' }],
            items: [],
        });
        await p1;
        assert.equal(
            main.canvasAssetsData.canvases[0]?.title,
            '最新画布',
            '乱序晚到的旧回包不得覆盖新数据'
        );

        // 4. 切离取消守卫：切离 canvas-assets 后，在途刷新完成不污染当前视图 DOM
        const p3 = canvasBridge.refreshCanvasAssets();
        await new Promise(r => setTimeout(r, 10));
        main.setActiveTab('registry');
        const sentinelHtml = '<div data-other-view-sentinel="true">other-tab</div>';
        main.root.innerHTML = sentinelHtml;
        assert.equal(typeof resolveAfterLeave, 'function', '第三次刷新应发出受控网络请求');
        resolveAfterLeave(sampleCanvasPayload());
        await p3;
        await new Promise(r => setTimeout(r, 20));
        assert.ok(
            main.root.querySelector('[data-other-view-sentinel="true"]'),
            '切离 canvas-assets 后旧回包不得重绘污染当前视图'
        );
    } finally {
        interceptCanvasRefresh = false;
        await new Promise(r => setTimeout(r, 20));
        host.dispose();
    }
});

test('QIN-795 并发代际回归：loadAll 在途时并发 refreshRegistryAssets 不得导致 canvasAssetsLoading 永久卡死', async () => {
    const origSetInterval = globalThis.setInterval;
    const spawnedIntervals = [];
    globalThis.setInterval = (...args) => {
        const id = origSetInterval(...args);
        id?.unref?.();
        spawnedIntervals.push(id);
        return id;
    };
    let resolveCanvasAssets;
    const makeJsonResponse = (data) => ({
        ok: true,
        status: 200,
        headers: { get: () => 'application/json' },
        json: async () => data,
        text: async () => JSON.stringify(data),
    });
    const host = await createAssetViewHost({
        fetchImpl: (url) => {
            const u = String(url || '');
            if (u.includes('/api/canvas-assets')) {
                return new Promise(resolve => {
                    resolveCanvasAssets = (data) => resolve(makeJsonResponse(data));
                });
            }
            if (u.includes('/api/asset-inbox')) return new Promise(() => {});
            if (u.includes('/api/asset-registry/assets')) {
                return Promise.resolve(makeJsonResponse({ items: [], total: 0, page: 1, page_size: 48 }));
            }
            if (u.includes('/api/asset-registry/facets')) {
                return Promise.resolve(makeJsonResponse({ total: 0, categories: {}, tags: [], roots: [], projects: [] }));
            }
            if (u.includes('/api/asset-library')) {
                return Promise.resolve(makeJsonResponse({ library: { libraries: [], categories: [] } }));
            }
            if (u.includes('/api/prompt-libraries')) {
                return Promise.resolve(makeJsonResponse({ library: { libraries: [] } }));
            }
            if (u.includes('/api/providers')) {
                return Promise.resolve(makeJsonResponse({ providers: [] }));
            }
            if (u.includes('/api/settings') || u.includes('/api/storage')) {
                return Promise.resolve(makeJsonResponse({}));
            }
            return Promise.resolve(makeJsonResponse({}));
        },
    });
    try {
        const main = await import(pathToFileURL(path.join(host.tree, 'web/js/modules/asset-manager.js')).href);
        const canvasBridge = await import(pathToFileURL(path.join(host.tree, 'web/js/modules/asset-manager/canvas-bridge.js')).href);

        // 1. 启动 loadAll，待其进入第二批请求（/api/canvas-assets 在途）
        const loadAllPromise = main.loadAll();
        for (let i = 0; i < 40 && typeof resolveCanvasAssets !== 'function'; i += 1) {
            await new Promise(r => setTimeout(r, 15));
        }
        assert.equal(typeof resolveCanvasAssets, 'function', 'loadAll 应发起 /api/canvas-assets 请求');
        assert.equal(main.canvasAssetsLoading, true, 'loadAll 请求在途时 canvasAssetsLoading 应为 true');

        // 2. 在 /api/canvas-assets 尚未返回时并发触发 refreshRegistryAssets(false)（推进 registryRequestSeq）
        await main.refreshRegistryAssets(false);

        // 3. 放行 /api/canvas-assets 有效回包并等待全部 Promise 收敛
        const payload = sampleCanvasPayload();
        resolveCanvasAssets(payload);
        await loadAllPromise;
        await new Promise(r => setTimeout(r, 40));

        // 4. 断言 canvasAssetsLoading 已收敛为 false、数据已落盘、切入 canvas-assets 正常渲染卡片而非永久加载态
        assert.equal(main.canvasAssetsLoading, false, '并发 refreshRegistryAssets 后 canvasAssetsLoading 必须复位为 false');
        assert.equal(main.canvasAssetsData.canvases.length, 5, '画布列表不得为空');
        assert.equal(main.canvasAssetsData.items.length, 4, '画布资产列表不得为空');

        main.setActiveTab('canvas-assets');
        main.setActiveCanvasAssetCategory('all');
        canvasBridge.renderCanvasAssetsManager();
        assert.equal(
            main.root.querySelector('[data-canvas-assets-loading="true"]'),
            null,
            '切入 canvas-assets 后不得停留在永久加载占位'
        );
        assert.equal(
            main.root.querySelectorAll('[data-canvas-asset-card]').length,
            4,
            '切入 canvas-assets 后应正常渲染 4 张画布资产卡片'
        );
    } finally {
        for (const id of spawnedIntervals) clearInterval(id);
        globalThis.setInterval = origSetInterval;
        await new Promise(r => setTimeout(r, 30));
        host.dispose();
    }
});

test('QIN-795 异步失败降级回归：视口下方画布资产缩略图加载失败不得永久卡在 1x1 透明占位，必须重试并收敛为暂无预览', async () => {
    const origSetInterval = globalThis.setInterval;
    const origInnerHeight = globalThis.innerHeight;
    const spawnedIntervals = [];
    globalThis.setInterval = (...args) => {
        const id = origSetInterval(...args);
        id?.unref?.();
        spawnedIntervals.push(id);
        return id;
    };
    const host = await createAssetViewHost();
    try {
        globalThis.innerHeight = 900;
        const main = await import(pathToFileURL(path.join(host.tree, 'web/js/modules/asset-manager.js')).href);
        const canvasBridge = await import(pathToFileURL(path.join(host.tree, 'web/js/modules/asset-manager/canvas-bridge.js')).href);
        main.setCanvasAssetsData(sampleCanvasPayload());
        main.setActiveTab('canvas-assets');
        main.setActiveCanvasAssetCategory('all');
        canvasBridge.renderCanvasAssetsManager();

        const pngCard = main.root.querySelector('[data-canvas-asset-card="cv_smart_1::node_png_1"]');
        const pngImg = pngCard?.querySelector('img');
        assert.ok(pngCard && pngImg, '应渲染目标画布资产卡片与缩略图');
        // 模拟浏览器 HTMLImageElement.src、replaceWith 与 900 视口下方离屏卡片
        Object.defineProperty(pngImg, 'src', {
            configurable: true,
            get() { return this.getAttribute('src') || ''; },
            set(val) { this.setAttribute('src', String(val ?? '')); },
        });
        pngImg.replaceWith = (node) => {
            const p = pngImg.parentNode;
            if (!p) return;
            const idx = p.childNodes.indexOf(pngImg);
            if (idx >= 0) {
                node.parentNode = p;
                p.childNodes.splice(idx, 1, node);
                pngImg.parentNode = null;
            }
        };
        pngImg.getBoundingClientRect = () => ({
            top: 1200, bottom: 1380, left: 20, right: 200, width: 180, height: 180, x: 20, y: 1200,
        });

        const dispatchImgError = (img) => {
            let stopped = false;
            const event = {
                type: 'error',
                target: img,
                currentTarget: host.document,
                stopPropagation() { stopped = true; },
            };
            host.document.dispatchEvent(event);
            if (!stopped) {
                event.currentTarget = img;
                img.dispatchEvent(event);
            }
        };

        // 1. 首次 error 触发 fallback=webp（如未带），再触发重试 1（350ms）
        dispatchImgError(pngImg);
        if (pngImg.dataset.jxlFallbackAttempted === '1' && !pngImg.dataset.registryPreviewRetryCount) {
            dispatchImgError(pngImg);
        }
        assert.equal(pngImg.dataset.registryPreviewRetryCount, '1', '离屏画布卡片失败应进入第 1 次退避重试');
        await new Promise(r => setTimeout(r, 450));
        const srcAfterRetry1 = pngImg.getAttribute('src') || '';
        assert.match(srcAfterRetry1, /\/api\/media-preview\?.*asset_id=ast_png_001/, '第 1 次退避到期后不得因离屏永久停在 1x1 透明 SVG，应恢复真实预览 URL 继续重试');

        // 2. 第 2 次重试（700ms）
        dispatchImgError(pngImg);
        assert.equal(pngImg.dataset.registryPreviewRetryCount, '2', '应进入第 2 次退避重试');
        await new Promise(r => setTimeout(r, 820));
        const srcAfterRetry2 = pngImg.getAttribute('src') || '';
        assert.match(srcAfterRetry2, /\/api\/media-preview\?.*asset_id=ast_png_001/, '第 2 次退避到期后应恢复真实预览 URL 继续重试');

        // 3. 重试耗尽后必须收敛为 .preview-unavailable 优雅占位且零裸露 /api/
        dispatchImgError(pngImg);
        await new Promise(r => setTimeout(r, 50));
        const unavailable = pngCard.querySelector('.preview-unavailable');
        assert.ok(unavailable, '重试耗尽后离屏画布卡片必须替换为 .preview-unavailable 优雅占位');
        assert.match(unavailable.textContent || '', /暂无预览/, '占位应展示「暂无预览」文案');
        assert.equal(pngCard.querySelector('img'), null, '降级占位后不应残留 1x1 透明 img');
        assert.doesNotMatch(pngCard.textContent || '', /\/api\//, '降级卡片不得裸露 /api/ URL');
    } finally {
        globalThis.innerHeight = origInnerHeight;
        for (const id of spawnedIntervals) clearInterval(id);
        globalThis.setInterval = origSetInterval;
        await new Promise(r => setTimeout(r, 30));
        host.dispose();
    }
});
