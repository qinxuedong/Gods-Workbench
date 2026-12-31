import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import test from 'node:test';

const source = [        '../../web/js/modules/asset-manager/registry-session.js', '../../web/js/modules/asset-manager/registry-tree-query.js', '../../web/js/modules/asset-manager/registry-tree-rack.js',
        '../../web/js/modules/asset-manager/registry-events-structure.js', '../../web/js/modules/asset-manager/registry-filters-preview.js', '../../web/js/modules/asset-manager/registry-grid-board.js',
        '../../web/js/modules/asset-manager/registry-filters-facet.js', '../../web/js/modules/asset-manager/registry-filters-folder.js', '../../web/js/modules/asset-manager/registry-filters-version.js',
        '../../web/js/modules/asset-manager/registry-filters.js', '../../web/js/modules/asset-manager/registry-grid-tree.js', '../../web/js/modules/asset-manager/registry-remote-actions.js',
        '../../web/js/modules/asset-manager/registry-tree-tree.js', '../../web/js/modules/asset-manager/registry-filters-rack.js', '../../web/js/modules/asset-manager/registry-filters-structure.js',
        '../../web/js/modules/asset-manager/registry-selection-board.js', '../../web/js/modules/asset-manager/registry-tree.js', '../../web/js/modules/asset-manager/registry-filters-group.js',
        '../../web/js/modules/asset-manager/registry-helpers.js', '../../web/js/modules/asset-manager/registry-grid.js', '../../web/js/modules/asset-manager/registry-grid-group.js',
        '../../web/js/modules/asset-manager/detail-drawer.js', '../../web/js/modules/asset-manager/domain-gate.js', '../../web/js/modules/asset-manager/image-codec-fallback.js',
        '../../web/js/modules/asset-manager/registry-filters-board.js', '../../web/js/modules/asset-manager/registry-grid-source.js', '../../web/js/modules/asset-manager/registry-tree-board.js',
        '../../web/js/modules/asset-manager/registry-tree-structure.js', '../../web/js/modules/asset-manager/registry-filters-source.js', '../../web/js/modules/asset-manager/registry-filters-query.js',
        '../../web/js/modules/asset-manager/registry-events-preview.js', '../../web/js/modules/asset-manager/registry-events-query.js', '../../web/js/modules/asset-manager/registry-events-source.js',
        '../../web/js/modules/asset-manager/registry-filters-virtual.js', '../../web/js/modules/asset-manager/registry-grid-query.js', '../../web/js/modules/asset-manager/registry-selection.js',
        '../../web/js/modules/asset-manager/registry-structure-menu.js', '../../web/js/modules/asset-manager/registry-tree-folder.js', '../../web/js/modules/asset-manager/registry-tree-group.js',
        '../../web/js/modules/asset-manager/registry-grid-folder.js', '../../web/js/modules/asset-manager/settings.js', '../../web/js/modules/asset-manager/settings-data-location.js', '../../web/js/modules/asset-manager/settings-directory-browser.js', '../../web/js/modules/asset-manager/settings-index-jobs-render.js', '../../web/js/modules/asset-manager/settings-index-jobs.js', '../../web/js/modules/asset-manager/settings-preferences.js', '../../web/js/modules/asset-manager/settings-roots-actions.js', '../../web/js/modules/asset-manager/settings-roots-render.js', '../../web/js/modules/asset-manager/settings-roots.js', '../../web/js/modules/asset-manager/settings-state.js', '../../web/js/modules/asset-manager/settings-storage.js', '../../web/js/modules/asset-manager/settings-templates.js', '../../web/js/modules/asset-manager/settings-thumbnails-render.js', '../../web/js/modules/asset-manager/settings-thumbnails.js', '../../web/js/modules/asset-manager/preview.js', '../../web/js/modules/asset-manager/preview-audio.js', '../../web/js/modules/asset-manager/preview-batch-jobs.js', '../../web/js/modules/asset-manager/preview-comfy.js', '../../web/js/modules/asset-manager/preview-document-render.js', '../../web/js/modules/asset-manager/preview-document.js', '../../web/js/modules/asset-manager/preview-events-actions.js', '../../web/js/modules/asset-manager/preview-events-render.js', '../../web/js/modules/asset-manager/preview-events.js', '../../web/js/modules/asset-manager/preview-image-editor-render.js', '../../web/js/modules/asset-manager/preview-image-editor.js', '../../web/js/modules/asset-manager/preview-image.js', '../../web/js/modules/asset-manager/preview-inspector-actions.js', '../../web/js/modules/asset-manager/preview-inspector-controls.js', '../../web/js/modules/asset-manager/preview-inspector-render.js', '../../web/js/modules/asset-manager/preview-inspector.js', '../../web/js/modules/asset-manager/preview-lightbox.js', '../../web/js/modules/asset-manager/preview-state.js', '../../web/js/modules/asset-manager/preview-video-actions.js', '../../web/js/modules/asset-manager/preview-video-render.js', '../../web/js/modules/asset-manager/preview-video-storyboard-render.js', '../../web/js/modules/asset-manager/preview-video-storyboard.js', '../../web/js/modules/asset-manager/preview-video.js'].map((rel) => readFileSync(new URL(rel, import.meta.url), 'utf8')).join('\n');

/** 截取具名函数的源码片段，用于断言分支内部行为。 */
function functionBody(name) {
    const start = source.indexOf(`function ${name}(`);
    assert.ok(start > 0, `未找到函数 ${name}`);
    const next = source.indexOf('\nfunction ', start + 1);
    const fallback = source.indexOf('\nasync function ', start + 1);
    const end = Math.min(...[next, fallback].filter(index => index > 0));
    return source.slice(start, Number.isFinite(end) ? end : undefined);
}

test('预览 URL 携带缓存所需参数：宽度 + 资产身份 + 版本（AC5）', () => {
    const preview = functionBody('assetPreviewUrl');
    // 宽度入参：卡片请求的宽度必须进入 URL，后端按宽度分桶命中缓存。
    assert.match(preview, /new URLSearchParams\(\{w:String\(width\)\}\)/);
    assert.match(preview, /Math\.max\(64, Math\.min\(2048, Math\.round\(Number\(w\) \|\| 256\)\)\)/);
    // 资产身份 + 版本：缺了 asset_id 后端就无法按稳定 ID 复用预生成产物。
    assert.match(preview, /params\.set\('asset_id', String\(item\.id\)\)/);
    assert.match(preview, /const fingerprint = typeof assetPreviewVersionFingerprint === 'function' \? assetPreviewVersionFingerprint\(item\) : '';\s*if\(fingerprint\) params\.set\('v', fingerprint\);/);
    assert.match(preview, /params\.set\('rv', ASSET_PREVIEW_RENDER_VERSION\)/);
    assert.match(preview, /return `\/api\/media-preview\?\$\{params\.toString\(\)\}`/);
});

test('卡片走预览接口，不直连文件系统也不出现裸缓存路径（AC5）', () => {
    const card = functionBody('assetThumb');
    // 图片 / 视频 / 音频卡片一律经 assetPreviewUrl 拼出预览接口地址。
    assert.match(card, /assetPreviewUrl\(item\.url, 256, item\)/);
    assert.match(card, /assetPreviewUrl\(item\.url, 384, item\)/);
    // 通用图片分支（卡片主体）：宽度按类型取 256 / 384，且必须过预览接口。
    assert.match(card, /const width = kind === 'text' \? 384 : 256;/);
    assert.match(card, /assetPreviewUrl\(item\.url, width, item\)/);
    assert.doesNotMatch(card, /media_output/);
    assert.doesNotMatch(card, /file:\/\//);
    // 整个前端都不把受管缓存目录当 URL 用：缓存位置是服务端的事。
    assert.doesNotMatch(source, /media_output/);
});

test('只有受支持的本地路径才走缓存预览，其余原样返回（AC5）', () => {
    const preview = functionBody('assetPreviewUrl');
    assert.match(preview, /const local = path\.startsWith\('\/output\/'\)/);
    assert.match(preview, /if\(!local\) return raw;/);
    // 视频走转码地址，且不复用图片预览的宽度分桶。
    assert.match(functionBody('assetVideoUrl'), /return `\/api\/media-transcode\?\$\{params\.toString\(\)\}`/);
});

test('批量生成与删除的载荷形状是 asset_ids（与后端一致）', () => {
    // 后端同时接受 asset_id / asset_ids；前端真实路径必须用批量形状。
    assert.match(source, /payload:\{asset_ids:ids, mode, directory, width:256, transcode_videos:transcodeVideos, replace_existing:true\}/);
    assert.match(functionBody('generateBoardAssetThumbnails'), /assetManagerApi\.generateThumbnails\(payload\)/);
    assert.match(source, /deleteThumbnails\(\{asset_ids:ids\}\)/);
    assert.match(source, /generateThumbnailStoryboards\(\{asset_ids:ids\}\)/);
    assert.match(source, /deleteThumbnailStoryboards\(\{asset_ids:ids\}\)/);
});

test('缓存目录切换后仍以已保存设置落盘，界面目录不直接当缓存根（AC5）', () => {
    const request = functionBody('thumbnailGeneratorRequest');
    // 界面目录与已保存目录不一致时先弹确认框，不直接拿去写盘。
    assert.match(request, /openThumbnailCacheSwitchDialog\(mode, directory\)/);
    assert.match(request, /payload:\{asset_ids:ids, mode, directory/);
});
