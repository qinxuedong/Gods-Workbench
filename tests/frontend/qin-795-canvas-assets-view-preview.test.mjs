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
        ],
    };
}

test('QIN-795 AC1 & AC2：画布资产视图真实缩略图、零裸露 API URL、来源画布/时间与计数消歧', async () => {
    const host = await createAssetViewHost();
    try {
        const main = await import(pathToFileURL(path.join(host.tree, 'web/js/modules/asset-manager.js')).href);
        const canvasBridge = await import(pathToFileURL(path.join(host.tree, 'web/js/modules/asset-manager/canvas-bridge.js')).href);

        const payload = sampleCanvasPayload();
        main.setCanvasAssetsData(payload);
        main.setActiveCanvasAssetCategory('all');
        main.setActiveCanvasAssetCanvasId('');
        main.setSelectedCanvasAssetId('cv_ref_1::ref::0');

        // 1. 真实渲染画布资产视图
        canvasBridge.renderCanvasAssetsManager();
        const root = main.root;
        const cards = root.querySelectorAll('[data-canvas-asset-card]');
        assert.equal(cards.length, 3, '应渲染 3 张画布资产卡片');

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

        // 4. MP4 卡片（即使 item.asset_id 为空）也能从 URL 提取真实 ast_mp4_003 渲染首帧缩略图
        const mp4Card = root.querySelector('[data-canvas-asset-card="cv_classic_1::node_mp4_1"]');
        assert.ok(mp4Card, 'MP4 卡片应存在');
        const mp4Poster = mp4Card.querySelector('img.asset-video-poster');
        assert.ok(mp4Poster, 'MP4 卡片应渲染视频首帧缩略图');
        assert.match(mp4Poster.getAttribute('src') || '', /^\/api\/media-preview\?.*asset_id=ast_mp4_003(?:&|$)/);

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

        // 7. 顶部「画布」统计芯片与视图头部清晰消歧「画布数」与「画布内资产数」
        const statsWrapper = host.document.createElement('div');
        statsWrapper.innerHTML = main.renderRegistryOverviewStats();
        const canvasChip = statsWrapper.querySelector('[data-registry-stat="reference-canvas"]');
        assert.ok(canvasChip, '顶部画布统计芯片应存在');
        assert.equal(canvasChip.getAttribute('data-canvas-count'), '4');
        assert.equal(canvasChip.getAttribute('data-canvas-asset-count'), '3');
        assert.match(canvasChip.textContent || '', /4/, '芯片主数字应为 4 个画布');
        assert.match(canvasChip.textContent || '', /3 资产/, '芯片副标签应明确标注 3 资产消歧');
        assert.match(canvasChip.getAttribute('title') || '', /4 个画布 · 3 个资产/);

        const headingSub = root.querySelector('.content-heading span');
        assert.ok(headingSub, '视图头部副标题应存在');
        assert.match(headingSub.textContent || '', /共 4 个画布 · 含 3 个资产/, '视图头部应明确消歧画布数与资产数');
    } finally {
        host.dispose();
    }
});

test('QIN-795 GW-DoD-v1 异步风险：缩略图缺失降级、慢加载（300ms）加载态、切离取消与乱序守卫', async () => {
    let callCount = 0;
    let resolveSlow;
    let resolveFast;
    let resolveAfterLeave;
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

        // 2. 慢加载（300ms 延迟）+ 乱序守卫：慢请求 1 晚于快请求 2 返回，不得覆盖新数据
        interceptCanvasRefresh = true;
        main.setActiveTab('canvas-assets');
        const p1 = canvasBridge.refreshCanvasAssets();
        assert.equal(main.canvasAssetsLoading, true, '请求发起后应进入加载态');
        canvasBridge.renderCanvasAssetsManager();
        assert.ok(
            main.root.querySelector('[data-canvas-assets-loading="true"]'),
            '慢加载期间视图应展示加载态提示'
        );

        // 模拟慢加载期间发起第二次刷新（快请求先返回）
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

        // 延迟后旧请求 1 才回包：必须被乱序守卫丢弃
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

        // 3. 切离取消守卫：切离 canvas-assets 后，在途刷新完成不污染当前视图 DOM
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
