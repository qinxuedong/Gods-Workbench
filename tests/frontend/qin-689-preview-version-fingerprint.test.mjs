import assert from 'node:assert/strict';
import test from 'node:test';
import vm from 'node:vm';
import { readFileSync } from 'node:fs';

const source = readFileSync(
    new URL('../../web/js/modules/asset-manager.js', import.meta.url),
    'utf8',
);
const start = source.indexOf('function assetFileExtension(');
const end = source.indexOf('function assetThumb(', start);
assert.ok(start >= 0 && end > start, '产品源码包含预览版本函数与两个 URL helper');
const helperSource = source.slice(start, end);
const fingerprintStart = source.indexOf('function assetPreviewVersionFingerprint(');
const fingerprintEnd = source.indexOf('\n}', fingerprintStart) + 2;
assert.ok(fingerprintStart >= 0 && fingerprintEnd > fingerprintStart, '产品源码包含内容指纹 helper');
const fingerprintSource = source.slice(fingerprintStart, fingerprintEnd);
const videoUrlStart = source.indexOf('function assetVideoFingerprintUrl(');
const videoUrlEnd = source.indexOf('\n}', videoUrlStart) + 2;
assert.ok(videoUrlStart >= 0 && videoUrlEnd > videoUrlStart, '产品源码包含视频 URL 指纹 helper');
const videoUrlSource = source.slice(videoUrlStart, videoUrlEnd);

function loadHelpers() {
    const sandbox = {
        ASSET_PREVIEW_EXTENSIONS: new Set(['jpg', 'png', 'webp']),
        ASSET_VIDEO_EXTENSIONS: new Set(['mp4', 'mov', 'mkv']),
        ASSET_BROWSER_VIDEO_EXTENSIONS: new Set(['mp4']),
        ASSET_PREVIEW_RENDER_VERSION: 'test-render-v1',
        thumbnailCacheVersion: 9,
        URL,
        URLSearchParams,
        applyClientJxlFallbackParam() {},
    };
    vm.createContext(sandbox);
    vm.runInContext(helperSource, sandbox, { filename: 'qin-689-preview-url-helpers' });
    vm.runInContext(fingerprintSource, sandbox, { filename: 'qin-689-preview-fingerprint' });
    vm.runInContext(videoUrlSource, sandbox, { filename: 'qin-689-video-url-fingerprint' });
    return sandbox;
}

test('preview and video URLs share stable UTC timestamp, size, and record version', () => {
    const helpers = loadHelpers();
    const item = {
        id: 'ast_0001',
        storage_root_id: 'local_extra_library',
        updated_at: '2026-11-30T01:02:03.456Z',
        modified_at: '2026-11-29T00:00:00Z',
        size_bytes: 4096,
        version: 7,
    };
    const image = new URL(helpers.assetPreviewUrl('/assets/photo.jpg', 256, item), 'http://local');
    const video = new URL(helpers.assetVideoUrl('/assets/clip.mov', item), 'http://local');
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
    const changedContent = new URL(helpers.assetVideoUrl('/assets/clip.mov', {
        ...item,
        size_bytes: 4097,
    }), 'http://local');
    assert.notEqual(changedContent.searchParams.get('v'), image.searchParams.get('v'));
    const changedRecord = new URL(helpers.assetVideoUrl('/assets/clip.mov', {
        ...item,
        version: 8,
    }), 'http://local');
    assert.notEqual(changedRecord.searchParams.get('v'), image.searchParams.get('v'));
});

test('falls back to valid modified_at and omits incomplete or malformed fingerprints', () => {
    const helpers = loadHelpers();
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
        const video = new URL(helpers.assetVideoUrl('/assets/clip.mov', item), 'http://local');
        assert.equal(image.searchParams.has('v'), false);
        assert.equal(video.searchParams.has('v'), false);
        assert.equal(`${image.search}${video.search}`.includes('NaN'), false);
    }
});

test('remote, nonlocal, SVG, data, and blob URLs keep their existing bypass behavior', () => {
    const helpers = loadHelpers();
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
