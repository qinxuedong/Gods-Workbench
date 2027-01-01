import assert from 'node:assert/strict';
import test, {after} from 'node:test';
import {findJsBlockEnd, openAssetModuleHost} from './asset-view-harness.mjs';
import vm from 'node:vm';
import { readFileSync } from 'node:fs';

const source = [
    '../../web/js/modules/asset-manager/detail-drawer.js',
    '../../web/js/modules/asset-manager/domain-gate.js',
    '../../web/js/modules/asset-manager/image-codec-fallback.js',
    '../../web/js/modules/asset-manager/registry-constants.js',
    '../../web/js/modules/asset-manager/registry-directory-settings.js',
    '../../web/js/modules/asset-manager/registry-events-board.js',
    '../../web/js/modules/asset-manager/registry-events-click.js',
    '../../web/js/modules/asset-manager/registry-events-folder.js',
    '../../web/js/modules/asset-manager/registry-events-group.js',
    '../../web/js/modules/asset-manager/registry-events-preview.js',
    '../../web/js/modules/asset-manager/registry-events-query.js',
    '../../web/js/modules/asset-manager/registry-events-selection.js',
    '../../web/js/modules/asset-manager/registry-events-source.js',
    '../../web/js/modules/asset-manager/registry-events-structure.js',
    '../../web/js/modules/asset-manager/registry-events-tag.js',
    '../../web/js/modules/asset-manager/registry-events-tree.js',
    '../../web/js/modules/asset-manager/registry-events.js',
    '../../web/js/modules/asset-manager/registry-filters-board.js',
    '../../web/js/modules/asset-manager/registry-filters-detail.js',
    '../../web/js/modules/asset-manager/registry-filters-facet.js',
    '../../web/js/modules/asset-manager/registry-filters-filter.js',
    '../../web/js/modules/asset-manager/registry-filters-folder.js',
    '../../web/js/modules/asset-manager/registry-filters-font.js',
    '../../web/js/modules/asset-manager/registry-filters-group.js',
    '../../web/js/modules/asset-manager/registry-filters-list.js',
    '../../web/js/modules/asset-manager/registry-filters-preview.js',
    '../../web/js/modules/asset-manager/registry-filters-query.js',
    '../../web/js/modules/asset-manager/registry-filters-rack.js',
    '../../web/js/modules/asset-manager/registry-filters-source.js',
    '../../web/js/modules/asset-manager/registry-filters-structure.js',
    '../../web/js/modules/asset-manager/registry-filters-tree.js',
    '../../web/js/modules/asset-manager/registry-filters-version.js',
    '../../web/js/modules/asset-manager/registry-filters-virtual.js',
    '../../web/js/modules/asset-manager/registry-filters.js',
    '../../web/js/modules/asset-manager/registry-grid-board.js',
    '../../web/js/modules/asset-manager/registry-grid-folder.js',
    '../../web/js/modules/asset-manager/registry-grid-group.js',
    '../../web/js/modules/asset-manager/registry-grid-query.js',
    '../../web/js/modules/asset-manager/registry-grid-source.js',
    '../../web/js/modules/asset-manager/registry-grid-structure.js',
    '../../web/js/modules/asset-manager/registry-grid-tree.js',
    '../../web/js/modules/asset-manager/registry-grid.js',
    '../../web/js/modules/asset-manager/registry-helpers.js',
    '../../web/js/modules/asset-manager/registry-index-jobs.js',
    '../../web/js/modules/asset-manager/registry-remote-actions.js',
    '../../web/js/modules/asset-manager/registry-render.js',
    '../../web/js/modules/asset-manager/registry-selection-board.js',
    '../../web/js/modules/asset-manager/registry-selection-group.js',
    '../../web/js/modules/asset-manager/registry-selection.js',
    '../../web/js/modules/asset-manager/registry-session.js',
    '../../web/js/modules/asset-manager/registry-state-group.js',
    '../../web/js/modules/asset-manager/registry-state-structure.js',
    '../../web/js/modules/asset-manager/registry-state.js',
    '../../web/js/modules/asset-manager/registry-structure-menu.js',
    '../../web/js/modules/asset-manager/registry-tree-board.js',
    '../../web/js/modules/asset-manager/registry-tree-folder.js',
    '../../web/js/modules/asset-manager/registry-tree-group.js',
    '../../web/js/modules/asset-manager/registry-tree-query.js',
    '../../web/js/modules/asset-manager/registry-tree-rack.js',
    '../../web/js/modules/asset-manager/registry-tree-structure.js',
    '../../web/js/modules/asset-manager/registry-tree-tree.js',
    '../../web/js/modules/asset-manager/registry-tree.js',
].map((p) => readFileSync(new URL(p, import.meta.url), 'utf8',)).join('\n');
const start = source.indexOf('function assetFileExtension(');
const end = start >= 0 ? findJsBlockEnd(source, start) : -1;
assert.ok(start >= 0 && end > start, '产品源码包含预览版本函数与两个 URL helper');
const helperSource = source.slice(start, end);
const fingerprintStart = source.indexOf('function assetPreviewVersionFingerprint(');
const fingerprintEnd = fingerprintStart >= 0 ? findJsBlockEnd(source, fingerprintStart) : -1;
assert.ok(fingerprintStart >= 0 && fingerprintEnd > fingerprintStart, '产品源码包含内容指纹 helper');
const fingerprintSource = source.slice(fingerprintStart, fingerprintEnd);
const videoUrlStart = source.indexOf('function assetVideoFingerprintUrl(');
const videoUrlEnd = videoUrlStart >= 0 ? findJsBlockEnd(source, videoUrlStart) : -1;
assert.ok(videoUrlStart >= 0 && videoUrlEnd > videoUrlStart, '产品源码包含视频 URL 指纹 helper');
const videoUrlSource = source.slice(videoUrlStart, videoUrlEnd);

let fpHostPromise = null;
function getFpHost() {
    if (!fpHostPromise) fpHostPromise = openAssetModuleHost({
        fetchImpl: async () => ({ok: true, status: 200, headers: {get: () => 'application/json'}, json: async () => ({}), text: async () => '{}'}),
    });
    return fpHostPromise;
}
after(async () => { if (fpHostPromise) (await fpHostPromise).dispose(); });

async function loadHelpers() {
    const h = await getFpHost();
    const rsMod = await h.importRel('registry-state.js');
    const rsgMod = await h.importRel('registry-state-group.js');
    if (typeof rsMod.setThumbnailCacheVersion === 'function') rsMod.setThumbnailCacheVersion(9);
    else (await h.get('setThumbnailCacheVersion'))(9);
    rsgMod.setClientJxlSupport(true);
    return {
        assetPreviewUrl: await h.get('assetPreviewUrl'),
        assetVideoUrl: await h.get('assetVideoUrl'),
        assetPreviewVersionFingerprint: await h.get('assetPreviewVersionFingerprint'),
        assetVideoFingerprintUrl: await h.get('assetVideoFingerprintUrl'),
    };
}

test('preview and video URLs share stable UTC timestamp, size, and record version', async () => {
    const helpers = await loadHelpers();
    const item = {
        id: 'ast_0001',
        storage_root_id: 'local_extra_library',
        updated_at: '2026-11-30T01:02:03.456Z',
        modified_at: '2026-11-29T00:00:00Z',
        size_bytes: 4096,
        version: 7,
    };
    const image = new URL(helpers.assetPreviewUrl('/assets/photo.jpg', 256, item), 'http://local');
    const video = new URL(helpers.assetVideoUrl('/assets/clip.mkv', item), 'http://local');
    assert.equal(image.searchParams.get('v'), '1796000523456.4096.7');
    assert.equal(video.searchParams.get('v'), image.searchParams.get('v'));
    assert.equal(image.searchParams.get('asset_id'), 'ast_0001');
    assert.equal(video.searchParams.get('asset_id'), 'ast_0001');
    const browserVideo = new URL(helpers.assetVideoUrl(
        '/api/asset-registry/assets/ast_0001/media?download=1#playback',
        {...item, name: 'clip.mp4'},
    ), 'http://local');
    assert.equal(browserVideo.searchParams.get('download'), '1');
    assert.equal(browserVideo.searchParams.get('v'), image.searchParams.get('v'));
    assert.equal(browserVideo.hash, '#playback');

    const utcNaive = new URL(helpers.assetPreviewUrl('/assets/photo.jpg', 256, {
        ...item,
        updated_at: '2026-11-30T01:02:03.456',
    }), 'http://local');
    assert.equal(utcNaive.searchParams.get('v'), image.searchParams.get('v'));

    const changed = new URL(helpers.assetPreviewUrl('/assets/photo.jpg', 256, {
        ...item,
        updated_at: '2026-11-30T01:02:04.456Z',
    }), 'http://local');
    assert.notEqual(changed.searchParams.get('v'), image.searchParams.get('v'));
    const changedContent = new URL(helpers.assetVideoUrl('/assets/clip.mkv', {
        ...item,
        size_bytes: 4097,
    }), 'http://local');
    assert.notEqual(changedContent.searchParams.get('v'), image.searchParams.get('v'));
    const changedRecord = new URL(helpers.assetVideoUrl('/assets/clip.mkv', {
        ...item,
        version: 8,
    }), 'http://local');
    assert.notEqual(changedRecord.searchParams.get('v'), image.searchParams.get('v'));
});

test('falls back to valid modified_at and omits incomplete or malformed fingerprints', async () => {
    const helpers = await loadHelpers();
    const base = {
        id: 'ast_0002',
        storage_root_id: 'local_extra_library',
        size_bytes: 0,
        version: 1,
    };
    const fallback = new URL(helpers.assetPreviewUrl('/assets/photo.png', 256, {
        ...base,
        updated_at: 'not-a-date',
        modified_at: '2026-01-02T03:04:05Z',
    }), 'http://local');
    assert.equal(fallback.searchParams.get('v'), '1767323045000.0.1');

    for (const item of [
        base,
        { ...base, updated_at: 'bad', modified_at: 'also-bad', size_bytes: 'NaN' },
        { ...base, updated_at: '2026-01-02T03:04:05Z', size_bytes: 4, version: 0 },
    ]) {
        const image = new URL(helpers.assetPreviewUrl('/assets/photo.png', 256, item), 'http://local');
        const video = new URL(helpers.assetVideoUrl('/assets/clip.mkv', item), 'http://local');
        assert.equal(image.searchParams.has('v'), false);
        assert.equal(video.searchParams.has('v'), false);
        assert.equal(`${image.search}${video.search}`.includes('NaN'), false);
    }
});

test('remote, nonlocal, SVG, data, and blob URLs keep their existing bypass behavior', async () => {
    const helpers = await loadHelpers();
    const remote = helpers.assetPreviewUrl('/assets/photo.jpg', 256, {
        id: 'remote-1', storage_root_id: 'remote', is_remote: true,
    });
    assert.equal(new URL(remote, 'http://local').searchParams.get('url'), '/assets/photo.jpg');
    assert.equal(new URL(remote, 'http://local').searchParams.get('v'), '9');
    assert.equal(helpers.assetPreviewUrl('https://cdn.example.test/vector.svg'), 'https://cdn.example.test/vector.svg');
    assert.equal(helpers.assetPreviewUrl('data:image/png;base64,abc'), 'data:image/png;base64,abc');
    assert.equal(helpers.assetPreviewUrl('blob:preview'), 'blob:preview');
    assert.equal(helpers.assetVideoUrl('/assets/clip.mp4'), '/assets/clip.mp4');
});
