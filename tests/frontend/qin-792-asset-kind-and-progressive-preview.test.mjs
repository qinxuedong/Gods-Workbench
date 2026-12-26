// Copyright 2026 qinxuedong (Gods-Workbench Authors)
// SPDX-License-Identifier: FSL-1.1-Apache-2.0

import assert from 'node:assert/strict';
import path from 'node:path';
import test from 'node:test';
import { pathToFileURL } from 'node:url';
import { createAssetViewHost } from './qin-602-asset-view-harness.mjs';

function parseProgressiveNode(host, html) {
    const wrapper = host.document.createElement('div');
    wrapper.innerHTML = html;
    const node = wrapper.querySelector('[data-detail-media-canvas-node]');
    const clip = wrapper.querySelector('.asset-detail-media-node-clip');
    const img = wrapper.querySelector('img[data-detail-media-original-src]');
    const badge = wrapper.querySelector('[data-detail-progressive-badge]');
    assert.ok(node && clip && img && badge, 'renderDetailMediaCanvasNode 必须产出完整节点/clip/img/badge DOM');
    host.document.body.appendChild(wrapper);
    return { wrapper, node, clip, img, badge };
}

test('QIN-792 AC1：真实模块 assetPreviewUrl 优先 asset_id（含缺 storage_root_id/stored_name），远端项走 url', async () => {
    const host = await createAssetViewHost();
    try {
        const main = await import(pathToFileURL(path.join(host.tree, 'web/js/modules/asset-manager.js')).href);

        const localUrl = main.assetPreviewUrl('/api/asset-registry/assets/ast_001/media', 2048, {
            id: 'ast_001',
            name: 'hero_4k.png',
        });
        assert.match(localUrl, /^\/api\/media-preview\?/);
        assert.match(localUrl, /[?&]asset_id=ast_001(?:&|$)/);
        assert.match(localUrl, /[?&]w=2048(?:&|$)/);
        assert.doesNotMatch(localUrl, /[?&]url=/);

        const remoteUrl = main.assetPreviewUrl('/api/asset-registry/assets/ast_remote/media', 2048, {
            id: 'ast_remote',
            name: 'remote.png',
            is_remote: true,
        });
        assert.match(remoteUrl, /^\/api\/media-preview\?/);
        assert.match(remoteUrl, /[?&]url=/);
        assert.doesNotMatch(remoteUrl, /[?&]asset_id=/);
    } finally {
        host.dispose();
    }
});

test('QIN-792 AC2：真实模块统一分类、localItemKind 收敛、.psd 优先保图片预览与列表标签对齐', async () => {
    const host = await createAssetViewHost();
    try {
        const main = await import(pathToFileURL(path.join(host.tree, 'web/js/modules/asset-manager.js')).href);
        const organize = await import(pathToFileURL(path.join(host.tree, 'web/js/modules/asset-manager/organize.js')).href);
        const canvasBridge = await import(pathToFileURL(path.join(host.tree, 'web/js/modules/asset-manager/canvas-bridge.js')).href);

        // 未知后缀与二进制压缩包/工程文件绝不兜底成图片或文本
        for (const item of [
            { name: 'shot.frameref', kind: 'image' },
            { name: 'shot.frameref', kind: 'document' },
            { name: 'archive.zip', kind: 'text' },
            { name: 'comp.aep', kind: 'project_file' },
            { name: 'env.hdr' },
            { name: 'plate.exr' },
        ]) {
            assert.equal(main.assetKind(item), 'other', `${item.name} (${item.kind || 'none'}) 应归 other`);
            assert.equal(main.localItemKind(item), 'other', `localItemKind(${item.name}) 应归 other`);
            assert.equal(main.detailViewerType('registry', item), 'unsupported', `${item.name} 详情应归 unsupported`);
            assert.equal(main.detailViewerType('local', item), 'unsupported', `local ${item.name} 详情应归 unsupported`);
            assert.equal(organize.assetKindLabel(item), '其他文件', `assetKindLabel(${item.name}) 不得显示图片`);
            assert.equal(canvasBridge.canvasAssetKindLabel(item), '其他文件', `canvasAssetKindLabel(${item.name}) 不得显示图片`);
            assert.match(canvasBridge.renderCanvasAssetKindBadge(item), /data-lucide="file"/);
        }

        // .blend 归 model，不走文本
        const blend = { name: 'scene.blend', kind: 'document' };
        assert.equal(main.assetKind(blend), 'model');
        assert.equal(main.localItemKind(blend), 'model');
        assert.equal(main.detailViewerType('registry', blend), 'model');
        assert.equal(organize.assetKindLabel(blend), '模型');
        assert.equal(canvasBridge.canvasAssetKindLabel(blend), '模型');
        assert.match(canvasBridge.renderCanvasAssetKindBadge(blend), /data-lucide="box"/);

        // PM 选项 A：.psd 严格优先命中图片预览（即使携带 project_file/document），绝不归 text
        for (const kind of ['', 'image', 'project_file', 'document', 'text']) {
            const psd = { id: 'psd_1', name: 'layer.psd', kind };
            assert.equal(main.assetKind(psd), 'image', `.psd (kind=${kind}) 必须返回 image`);
            assert.equal(main.localItemKind(psd), 'image', `localItemKind(.psd, kind=${kind}) 必须返回 image`);
            assert.equal(main.detailViewerType('registry', psd), 'image', `.psd 详情必须走 image 预览`);
            assert.equal(main.detailViewerType('local', psd), 'image', `local .psd 详情必须走 image 预览`);
            assert.equal(organize.assetKindLabel(psd), '图片');
        }
    } finally {
        host.dispose();
    }
});

test('QIN-792 AC3：2048 渐进加载唯一入口、预览态防跳变、重渲染后角标必收敛与取消/乱序守卫', async () => {
    const host = await createAssetViewHost();
    try {
        const main = await import(pathToFileURL(path.join(host.tree, 'web/js/modules/asset-manager.js')).href);
        const mediaCanvas = await import(pathToFileURL(path.join(host.tree, 'web/js/modules/asset-manager/media-canvas.js')).href);

        const item1 = {
            id: 'big_1',
            name: 'nas_27mb.png',
            url: '/api/asset-registry/assets/big_1/media',
            natural_w: 3200,
            natural_h: 1800,
        };
        main.detailViewerState.open = true;
        main.detailViewerState.source = 'registry';
        main.detailViewerState.items = [item1];
        main.detailViewerState.index = 0;
        main.detailViewerState.mediaCanvasItems = [item1];
        main.detailViewerState.mediaCanvasLayout = {
            big_1: { x: 0, y: 0, width: 3200, height: 1800, auto: true },
        };

        const html = mediaCanvas.renderDetailMediaCanvasNode('registry', item1);
        assert.match(html, /src="\/api\/media-preview\?[^"]*w=2048[^"]*asset_id=big_1/);
        assert.match(html, /data-detail-media-aspect/);
        assert.match(html, /aspect-ratio:3200 \/ 1800/);
        assert.match(html, /高清原图加载中…/);

        const { wrapper, node, img, badge } = parseProgressiveNode(host, html);

        // M4 护栏：2048 预览图 load（1787x1005）不得覆写原图 natural_w/natural_h 或改写 layoutBox
        Object.defineProperty(img, 'naturalWidth', { value: 1787, configurable: true });
        Object.defineProperty(img, 'naturalHeight', { value: 1005, configurable: true });
        mediaCanvas.captureDetailMediaCanvasNaturalSize({ target: img });
        assert.equal(item1.natural_w, 3200, '预览阶段不得覆写 item.natural_w');
        assert.equal(item1.natural_h, 1800, '预览阶段不得覆写 item.natural_h');
        assert.equal(main.detailViewerState.mediaCanvasLayout.big_1.width, 3200, '预览阶段不得改写 layoutBox.width');
        assert.equal(main.detailViewerState.mediaCanvasLayout.big_1.height, 1800, '预览阶段不得改写 layoutBox.height');

        // M3 护栏：原图预载进行中发生 DOM 重建（旧 node 脱离、img 迁入新 article 且配新 badge），原图 onload 后新 badge 必隐藏
        const loaders = [];
        mediaCanvas.hydrateDetailMediaCanvasProgressive(wrapper, () => {
            const loader = { onload: null, onerror: null, src: '' };
            loaders.push(loader);
            return loader;
        });
        assert.equal(loaders.length, 1);

        // 模拟 restoreDetailViewerMediaNodes：移除旧 node，将原 img 迁入新建 article + 新 badge
        const freshNode = host.document.createElement('article');
        freshNode.dataset.detailMediaCanvasNode = 'big_1';
        const freshClip = host.document.createElement('div');
        freshClip.className = 'asset-detail-media-node-clip';
        const freshBadge = host.document.createElement('div');
        freshBadge.dataset.detailProgressiveBadge = 'big_1';
        freshBadge.dataset.state = 'loading';
        freshBadge.hidden = false;
        freshBadge.innerHTML = '<span></span><span>高清原图加载中…</span>';
        node.remove();
        freshClip.appendChild(img);
        freshClip.appendChild(freshBadge);
        freshNode.appendChild(freshClip);
        wrapper.appendChild(freshNode);

        loaders[0].onload();
        assert.equal(img.dataset.detailMediaProgressive, 'original');
        assert.equal(img.src, '/api/asset-registry/assets/big_1/media');
        assert.equal(freshBadge.hidden, true, '重渲染后的新可见角标必须在原图加载完成后隐藏');
        assert.equal(freshBadge.dataset.state, 'done');
        assert.equal(badge.hidden, false, '旧脱离节点的角标不应替代当前可见角标');

        // 原图失败分支同样在重建后更新新可见角标
        const item2 = {
            id: 'big_err',
            name: 'broken_orig.png',
            url: '/api/asset-registry/assets/big_err/media',
            natural_w: 2400,
            natural_h: 1350,
        };
        main.detailViewerState.mediaCanvasItems = [item2];
        main.detailViewerState.mediaCanvasLayout = { big_err: { x: 0, y: 0, width: 2400, height: 1350, auto: true } };
        const parsedErr = parseProgressiveNode(host, mediaCanvas.renderDetailMediaCanvasNode('registry', item2));
        const errLoaders = [];
        mediaCanvas.hydrateDetailMediaCanvasProgressive(parsedErr.wrapper, () => {
            const loader = { onload: null, onerror: null, src: '' };
            errLoaders.push(loader);
            return loader;
        });
        const newErrNode = host.document.createElement('article');
        newErrNode.dataset.detailMediaCanvasNode = 'big_err';
        const newErrBadge = host.document.createElement('div');
        newErrBadge.dataset.detailProgressiveBadge = 'big_err';
        newErrBadge.dataset.state = 'loading';
        newErrBadge.innerHTML = '<span></span><span>高清原图加载中…</span>';
        parsedErr.node.remove();
        newErrNode.appendChild(parsedErr.img);
        newErrNode.appendChild(newErrBadge);
        parsedErr.wrapper.appendChild(newErrNode);
        errLoaders[0].onerror();
        assert.equal(parsedErr.img.dataset.detailMediaProgressive, 'preview-fallback');
        assert.equal(newErrBadge.dataset.state, 'error');
        assert.match(newErrBadge.textContent, /原图加载失败，已保留预览图/);

        // 取消/代际守卫：cancelDetailMediaProgressiveUpgrades 后迟到 onload 不得覆盖 src
        const item3 = {
            id: 'big_cancel',
            name: 'cancel.png',
            url: '/api/asset-registry/assets/big_cancel/media',
            natural_w: 2400,
            natural_h: 1600,
        };
        main.detailViewerState.mediaCanvasItems = [item3];
        main.detailViewerState.mediaCanvasLayout = { big_cancel: { x: 0, y: 0, width: 2400, height: 1600, auto: true } };
        const parsedCancel = parseProgressiveNode(host, mediaCanvas.renderDetailMediaCanvasNode('registry', item3));
        const cancelLoaders = [];
        mediaCanvas.hydrateDetailMediaCanvasProgressive(parsedCancel.wrapper, () => {
            const loader = { onload: null, onerror: null, src: '' };
            cancelLoaders.push(loader);
            return loader;
        });
        const staleOnload = cancelLoaders[0].onload;
        const previewSrcBefore = parsedCancel.img.src;
        mediaCanvas.cancelDetailMediaProgressiveUpgrades();
        assert.equal(cancelLoaders[0].onload, null, '取消时必须主动置空 loader.onload');
        staleOnload();
        assert.equal(parsedCancel.img.src, previewSrcBefore, '取消后的迟到 onload 不得覆盖 img.src');
    } finally {
        host.dispose();
    }
});
