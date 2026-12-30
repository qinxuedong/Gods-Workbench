import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { createAssetViewHost } from './qin-602-asset-view-harness.mjs';
import test from 'node:test';

// QIN-550：上传素材（仅 stored_name 登记）预览与回读地址修复的静态契约。
const source = readFileSync(new URL('../../web/js/modules/asset-manager.js', import.meta.url), 'utf8');

/** 截取具名函数的源码片段，用于断言分支内部行为。 */
function functionBody(name) {
    const start = source.indexOf(`function ${name}(`);
    assert.ok(start > 0, `未找到函数 ${name}`);
    const next = source.indexOf('\nfunction ', start + 1);
    const fallback = source.indexOf('\nasync function ', start + 1);
    const end = Math.min(...[next, fallback].filter(index => index > 0));
    return source.slice(start, Number.isFinite(end) ? end : undefined);
}

test('AC3：normalizeRegistryAsset 对 stored_name 条目构造 /media 回读地址', () => {
    const body = functionBody('normalizeRegistryAsset');
    assert.match(body, /!item\.is_remote && assetId && \(item\.storage_root_id \|\| item\.stored_name\)/);
    assert.match(body, /`\/api\/asset-registry\/assets\/\$\{encodeURIComponent\(assetId\)\}\/media`/);
    assert.match(body, /url:\s*item\.latest_image_version_url\s*\|\|\s*item\.public_url\s*\|\|\s*item\.url\s*\|\|\s*localMediaUrl/);
});

test('AC3：assetPreviewUrl 真实行为——本地资产（含仅 stored_name 或仅 id）走 asset_id 模式，远端资产回退 url 模式', async () => {
    const host = await createAssetViewHost();
    try {
        const main = await import(pathToFileURL(path.join(host.tree, 'web/js/modules/asset-manager.js')).href);
        const storedUrl = main.assetPreviewUrl('/api/asset-registry/assets/ast_550/media', 256, {
            id: 'ast_550',
            name: 'upload.png',
            stored_name: 'upload.png',
            is_remote: false,
        });
        assert.match(storedUrl, /^\/api\/media-preview\?/);
        assert.match(storedUrl, /[?&]asset_id=ast_550(?:&|$)/);
        assert.doesNotMatch(storedUrl, /[?&]url=/);

        const minimalLocalUrl = main.assetPreviewUrl('/api/asset-registry/assets/ast_792/media', 512, {
            id: 'ast_792',
            name: 'shot.webp',
        });
        assert.match(minimalLocalUrl, /^\/api\/media-preview\?/);
        assert.match(minimalLocalUrl, /[?&]asset_id=ast_792(?:&|$)/);
        assert.doesNotMatch(minimalLocalUrl, /[?&]url=/);

        const remoteUrl = main.assetPreviewUrl('/api/asset-registry/assets/ast_remote/media', 256, {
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

test('AC3：assetVideoUrl 同族条件对齐，上传视频走 asset_id 转码模式', () => {
    const body = functionBody('assetVideoUrl');
    assert.match(body, /item\?\.id && \(item\?\.storage_root_id \|\| item\?\.stored_name\) && !item\?\.is_remote/);
    assert.match(body, /params\.set\('asset_id', String\(item\.id\)\)/);
});
