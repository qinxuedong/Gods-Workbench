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

import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { createAssetViewHost } from './qin-602-asset-view-harness.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(HERE, '../..');
const CSS_PATH = path.join(REPO_ROOT, 'web/css/pages/asset-manager.css');

test('QIN-661 AC1：画布查看器外层与工具栏约束横向不溢出，避免右侧面板被挤出视口', () => {
    const css = readCssAggregate(CSS_PATH);
    assert.match(css, /\.asset-lightbox \{[^}]*width:100%;\s*max-width:100%;/);
    assert.match(css, /\.asset-detail-viewer-page \{[^}]*max-width:100%;[^}]*min-width:0;[^}]*overflow:hidden;/);
    assert.match(css, /\.asset-detail-viewer-body \{[^}]*width:100%;\s*max-width:100%;\s*min-width:0;[^}]*overflow:hidden;/);
    assert.match(css, /\.asset-detail-media-canvas-stage \{[^}]*max-width:100%;\s*min-width:0;\s*overflow:hidden;/);
    assert.match(css, /\.asset-detail-media-toolbar-primary \{[^}]*flex-wrap:wrap;/);
});

test('QIN-661 AC2：LUT 页与主视图右侧详情栏折叠态保持在 Grid 内容区列内，起止高度与黑金样式一致', async () => {
    const css = readCssAggregate(CSS_PATH);
    assert.doesNotMatch(css, /\.registry-detail-panel\.is-collapsed\s*\{[^}]*position:\s*absolute/);
    assert.match(css, /\.registry-detail-panel\.is-collapsed\s*\{[^}]*position:relative;[^}]*height:100%;/);
    assert.match(css, /\.asset-manager-root\.asset-tree-layout\.asset-manager-root-page-lut\.registry-detail-collapsed\s*\{\s*grid-template-columns:240px minmax\(0,1fr\) 44px;\s*\}/);
    assert.match(css, /@media \(min-width: 821px\)\s*\{[^}]*\.registry-detail-panel\.is-collapsed \.registry-detail-expand\s*\{/);

    const host = await createAssetViewHost({ tab: 'lut' });
    try {
        const preview = await import(pathToFileURL(path.join(host.tree, 'web/js/modules/asset-manager/preview.js')).href);
        const main = await import(pathToFileURL(path.join(host.tree, 'web/js/modules/asset-manager.js')).href);
        const root = host.document.getElementById('assetManagerRoot');
        main.setActiveTab('lut');
        main.setRegistryDetailPanelCollapsed(false);
        root.classList.remove('registry-detail-collapsed');
        preview.toggleRegistryDetailPanel();
        assert.equal(main.registryDetailPanelCollapsed, true);
        assert.equal(root.classList.contains('registry-detail-collapsed'), true, 'LUT 折叠时必须同步添加 registry-detail-collapsed 根类');
        preview.toggleRegistryDetailPanel();
        assert.equal(main.registryDetailPanelCollapsed, false);
        assert.equal(root.classList.contains('registry-detail-collapsed'), false, 'LUT 展开时必须同步移除 registry-detail-collapsed 根类');
    } finally {
        host.dispose();
    }
});

test('QIN-661 AC3：多素材画布右侧面板折叠态保留触发属性并对齐 LUT 黑金窄条展开结构，且适配 dark/light 主题', async () => {
    const css = readCssAggregate(CSS_PATH);
    assert.match(css, /\.asset-detail-viewer-body\.asset-detail-media-library-layout > \.asset-detail-media-sidebar\.is-collapsed\s*\{/);
    assert.match(css, /\.asset-detail-media-sidebar-expand-label\s*\{[^}]*writing-mode:vertical-rl;/);
    const sidebarStart = css.indexOf('.asset-detail-viewer-body.asset-detail-media-library-layout > .asset-detail-media-sidebar.is-collapsed {');
    const sidebarEnd = css.indexOf('.asset-detail-media-sidebar-detail .asset-detail-facts > div:first-child {', sidebarStart);
    const sidebarCss = sidebarStart >= 0 && sidebarEnd > sidebarStart ? css.slice(sidebarStart, sidebarEnd) : '';
    assert.ok(sidebarCss.length > 0, 'asset-manager.css 缺少多素材画布折叠侧栏规则段');
    assert.match(sidebarCss, /background:var\(--card-gradient,var\(--panel\)\);/);
    assert.doesNotMatch(sidebarCss, /--vault-card/);

    const host = await createAssetViewHost({ tab: null });
    try {
        const media = await import(pathToFileURL(path.join(host.tree, 'web/js/modules/asset-manager/media-canvas.js')).href);
        const main = await import(pathToFileURL(path.join(host.tree, 'web/js/modules/asset-manager.js')).href);
        const item = { id: 'ast_1', name: 'Diff_00001.png', asset_type: 'image', media_type: 'image' };
        Object.assign(main.detailViewerState, {
            open: true,
            source: 'registry',
            originTab: 'registry',
            index: 0,
            items: [item],
            mediaCanvasItems: [item],
            mediaCanvasActiveId: item.id,
            mediaCanvasLibraryItems: [item],
            mediaCanvasLibraryVisible: true,
            mediaCanvasLibraryCollapsed: true,
            mediaCanvasSidebarView: 'detail',
        });
        main.setDetailMediaCanvasLibraryCollapsed(true);
        const collapsedHtml = media.renderDetailMediaCanvasLibrary();
        assert.match(collapsedHtml, /asset-detail-media-sidebar is-collapsed/);
        assert.match(collapsedHtml, /data-detail-media-library-toggle/);
        assert.match(collapsedHtml, /asset-detail-media-sidebar-expand/);
        assert.match(collapsedHtml, /资产详情/);
    } finally {
        host.dispose();
    }
});

test('QIN-661 AC5/AC6：文件名下移至文件格式同级首行、单行中间省略底部对齐，版本历史按钮左对齐且对齐黑金样式', async () => {
    const css = readCssAggregate(CSS_PATH);
    assert.match(css, /\.registry-detail-image-version > button:first-child\s*\{[^}]*justify-items:start;/);
    assert.match(css, /\.registry-detail-image-version\.is-selected\s*\{[^}]*border-color:var\(--gold-primary/);
    assert.match(css, /\.asset-detail-facts > div\s*\{[^}]*min-height:32px;\s*padding:8px 0 6px;[^}]*align-items:end;/);
    assert.match(css, /\.asset-detail-media-sidebar-detail \.asset-detail-facts > div\s*\{[^}]*min-height:32px;\s*padding:8px 0 6px;\s*align-items:end;/);
    assert.match(css, /\.asset-detail-media-sidebar-detail \.asset-detail-path span\s*\{[^}]*white-space:nowrap;/);

    const host = await createAssetViewHost({ tab: null });
    try {
        const preview = await import(pathToFileURL(path.join(host.tree, 'web/js/modules/asset-manager/preview.js')).href);
        const longName = 'ComfyUI_Very_Long_Asset_Name_With_Many_Tokens_00012_.png';
        const longPath = 'D:\\ComfyUI-Easy\\ComfyUI-Easy-Install\\ComfyUI\\output\\comfyui_00012_.png';
        const html = preview.renderDetailViewerInspectorContent(
            { id: 'ast_long', name: longName, size: 1363148, asset_type: 'image', absolute_path: longPath },
            'image',
            [],
            [['文件格式', 'PNG'], ['存储位置', longPath, 'path']],
            '/media',
        );
        assert.match(html, /D:\\ComfyUI.*\.\.\..*comfyui_00012_\.png/);
        assert.match(html, /title="ComfyUI_Very_Long_Asset_Name_With_Many_Tokens_00012_\.png"/);
    } finally {
        host.dispose();
    }
});

test('QIN-661 补充：画布工具栏独立于分栏铺满顶部，非画布（音频/LUT等）详情折叠后可正常展开', async () => {
    const css = readCssAggregate(CSS_PATH);
    assert.match(css, /\.asset-detail-viewer-page\.is-media-canvas-mode\s*\{\s*grid-template-rows:auto minmax\(0,1fr\) !important;\s*\}/);
    assert.match(css, /\.asset-detail-inspector\.is-collapsed \.asset-detail-inspector-head\s*\{[^}]*flex-direction:column;/);
    assert.match(css, /\.asset-detail-inspector\.is-collapsed \.asset-detail-inspector-head > strong\s*\{[^}]*writing-mode:vertical-rl;/);

    const host = await createAssetViewHost({ tab: null });
    try {
        const preview = await import(pathToFileURL(path.join(host.tree, 'web/js/modules/asset-manager/preview.js')).href);
        const main = await import(pathToFileURL(path.join(host.tree, 'web/js/modules/asset-manager.js')).href);
        assert.equal(typeof main.setDetailViewerInspectorCollapsed, 'function', '必须导出 setDetailViewerInspectorCollapsed 避免只读绑定赋值报错');
        main.setDetailViewerInspectorCollapsed(true);
        const overlay = host.document.createElement('div');
        overlay.className = 'asset-detail-viewer';
        overlay.innerHTML = '<div class="asset-detail-viewer-body asset-detail-inspector-collapsed"><aside class="asset-detail-inspector is-collapsed" data-detail-inspector><header class="asset-detail-inspector-head"><button type="button" data-detail-inspector-toggle></button></header></aside></div>';
        host.document.body.appendChild(overlay);
        preview.toggleDetailInspector();
        assert.equal(main.detailViewerInspectorCollapsed, false, '音频/LUT 等普通详情必须能正常展开');
        assert.equal(overlay.querySelector('[data-detail-inspector]').classList.contains('is-collapsed'), false);
    } finally {
        host.dispose();
    }
});
