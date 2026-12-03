// Copyright 2026 qinxuedong (Gods-Workbench Authors)
// SPDX-License-Identifier: FSL-1.1-Apache-2.0
//
// Licensed under the Functional Source License, Version 1.1, Apache 2.0
// Future License (the "License"); you may not use this file except in
// compliance with the License. You may obtain a copy of the License at
//     https://fsl.software/
// Unless required by applicable law or agreed to in writing, software
// distributed under the License is distributed on an "AS IS" BASIS,
// WITHOUT WARRANTIES OR CONDITIONS OF ANY KIND, either express or implied.
// See the License for the specific language governing permissions and
// limitations under the License.

import assert from 'node:assert/strict';
import path from 'node:path';
import test from 'node:test';
import {fileURLToPath, pathToFileURL} from 'node:url';
import {createAssetViewHost} from './qin-602-asset-view-harness.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));

function response(payload, status = 200) {
    return {ok: status >= 200 && status < 300, status, json: async () => payload};
}

async function loadPreview(host) {
    const modulePath = path.join(host.tree, 'web/js/modules/asset-manager/preview.js');
    return import(pathToFileURL(modulePath).href);
}

function idleOrUnexpectedFetch(url) {
    if (String(url).includes('/api/asset-inbox')) return new Promise(() => {});
    return Promise.reject(new Error(`unexpected test request: ${url}`));
}

function videoItem(assetId, updatedAt = 1) {
    return {
        id: assetId,
        asset_id: assetId,
        name: `${assetId}.mp4`,
        kind: 'video',
        storage_root_id: `root_${assetId}`,
        updated_at: updatedAt,
        url: `/api/asset-registry/assets/${assetId}/media`,
    };
}

async function mountPanel(host, item) {
    const container = host.document.createElement('div');
    container.innerHTML = host.main.renderDetailVideoStoryboardPanel(item, 'registry');
    host.document.body.appendChild(container);
    return {
        container,
        button: container.querySelector('[data-detail-video-storyboard-open]'),
        slot: container.querySelector('[data-storyboard-image]'),
    };
}

function click(host, button) {
    host.document.dispatchEvent({type: 'click', target: button, preventDefault() {}, stopPropagation() {}});
}

async function waitFor(assertion, setTimeoutImpl, timeout = 1000) {
    const started = performance.now();
    while (performance.now() - started < timeout) {
        if (assertion()) return;
        await new Promise(resolve => setTimeoutImpl(resolve, 5));
    }
    assert.ok(assertion(), '等待异步九宫格状态超时');
}

test('QIN-684：视频入口不受总开关控制，只读发现已有图，点击只打开预览', async () => {
    const calls = [];
    const host = await createAssetViewHost({
        tab: null,
        fetchImpl: async (url, init = {}) => {
            const target = String(url);
            calls.push({url: target, method: String(init.method || 'GET').toUpperCase()});
            if (target.includes('/video/storyboard')) {
                return response({image: 'media_output/god-cache/storyboards/asset-ready/storyboard.jpg', cached: true});
            }
            return idleOrUnexpectedFetch(target);
        },
    });
    try {
        const preview = await loadPreview(host);
        host.main.registryStatus.overview = {features: [{id: 'video_storyboard', enabled: false}]};
        assert.equal(host.main.detailVideoStoryboardEnabled(), false);

        const item = videoItem('asset-ready');
        const markup = host.main.renderDetailVideoStoryboardPanel(item, 'registry');
        assert.match(markup, /data-detail-video-storyboard-open="asset-ready"/);
        assert.match(markup, /data-storyboard-cover/);
        assert.match(markup, /api\/media-preview/);
        assert.equal(host.main.renderDetailVideoStoryboardPanel({id: 'image-1', name: 'cover.png', kind: 'image'}, 'registry'), '');

        const panel = await mountPanel(host, item);
        await host.main.gwCall('preview', 'hydrateVideoStoryboardImages', panel.container);
        assert.ok(calls.some(call => call.url.includes('cached_only=1')));
        assert.equal(panel.slot.dataset.storyboardState, 'ready');
        assert.equal(panel.slot.querySelector('[data-storyboard-cover]').hidden, true);
        assert.equal(panel.slot.querySelector('[data-storyboard-grid]').getAttribute('src'),
            '/api/download-output?path=media_output%2Fgod-cache%2Fstoryboards%2Fasset-ready%2Fstoryboard.jpg');

        click(host, panel.button);
        await waitFor(() => Boolean(host.document.querySelector('[data-video-storyboard-overlay]')), setTimeout);
        const dialog = host.document.querySelector('[data-video-storyboard-overlay] [role="dialog"]');
        assert.equal(dialog.getAttribute('aria-label'), '视频九宫格预览');
        assert.equal(dialog.querySelector('header'), null);
        assert.equal(dialog.querySelector('strong'), null);
        assert.equal(dialog.querySelector('[data-video-storyboard-close]').getAttribute('aria-label'), '关闭九宫格预览');
        assert.equal(dialog.querySelector('[data-video-storyboard-close]').hasAttribute('title'), false);
        assert.equal(calls.filter(call => call.method === 'POST').length, 0);
        await host.main.gwCall('preview', 'closeDetailVideoStoryboard');
    } finally {
        host.dispose();
    }
});

test('QIN-684：缺图点击单资产生成；同资产去重，2/16/30/120 秒保持生成中，121 秒失败可重试', async () => {
    const calls = [];
    const postAttempts = new Map();
    const postResolvers = new Map();
    const jobAssets = new Map();
    const images = new Map();
    const host = await createAssetViewHost({
        tab: null,
        fetchImpl: async (url, init = {}) => {
            const target = String(url);
            const method = String(init.method || 'GET').toUpperCase();
            calls.push({url: target, method, body: String(init.body || '')});
            if (target.includes('/video/storyboard')) {
                const assetId = decodeURIComponent(target.split('/assets/')[1].split('/')[0]);
                return response({image: images.get(assetId) || null, cached: Boolean(images.get(assetId))});
            }
            if (target.endsWith('/generate-storyboards')) {
                const assetId = JSON.parse(init.body).asset_ids[0];
                const attempt = (postAttempts.get(assetId) || 0) + 1;
                postAttempts.set(assetId, attempt);
                if (attempt === 1 && assetId === 'asset-failure') {
                    return response({detail: {message: '模拟生成失败'}}, 503);
                }
                const jobId = `sjob_${assetId}`;
                jobAssets.set(jobId, assetId);
                return new Promise(resolve => {
                    postResolvers.set(assetId, () => {
                        const output = `media_output/god-cache/storyboards/${assetId}/storyboard.jpg`;
                        images.set(assetId, output);
                        resolve(response({job_id: jobId, poll_hint: `/api/asset-thumbnails/jobs/${jobId}`}));
                    });
                });
            }
            if (target.includes('/asset-thumbnails/jobs/')) {
                const jobId = decodeURIComponent(target.split('/').pop());
                const assetId = jobAssets.get(jobId);
                return response({task: {job_id: jobId, status: 'succeeded', result: {
                    items: [{asset_id: assetId, status: 'generated', output: images.get(assetId)}],
                }}});
            }
            return idleOrUnexpectedFetch(target);
        },
    });
    const originalNow = Date.now;
    const originalSetTimeout = globalThis.setTimeout;
    const originalClearTimeout = globalThis.clearTimeout;
    let fakeNow = originalNow();
    let timerSequence = 0;
    const deadlineTimers = new Map();
    try {
        const preview = await loadPreview(host);
        Date.now = () => fakeNow;
        globalThis.setTimeout = (callback, delay, ...args) => {
            if (Number(delay) === 121000) {
                const timerId = ++timerSequence;
                deadlineTimers.set(timerId, () => callback(...args));
                return timerId;
            }
            return originalSetTimeout(callback, delay, ...args);
        };
        globalThis.clearTimeout = timerId => {
            if (deadlineTimers.delete(timerId)) return;
            return originalClearTimeout(timerId);
        };

        for (const [assetId, delay] of [
            ['asset-2s', 2000], ['asset-16s', 16000], ['asset-30s', 30000], ['asset-120s', 120000],
        ]) {
            const panel = await mountPanel(host, videoItem(assetId));
            await host.main.gwCall('preview', 'hydrateVideoStoryboardImages', panel.container);
            assert.equal(panel.slot.dataset.storyboardState, 'empty');
            assert.equal(panel.slot.querySelector('[data-storyboard-status]').hidden, true);
            assert.equal(panel.slot.querySelector('[data-storyboard-status]').textContent, '');
            click(host, panel.button);
            assert.equal(panel.slot.dataset.storyboardState, 'generating');
            assert.equal(panel.slot.querySelector('[data-storyboard-cover]').hidden, false);
            assert.equal(calls.filter(call => call.method === 'POST' && call.url.endsWith('/generate-storyboards')).length,
                postAttempts.size);

            const duplicate = await mountPanel(host, videoItem(assetId));
            await host.main.gwCall('preview', 'hydrateVideoStoryboardImages', duplicate.container);
            assert.equal(duplicate.slot.dataset.storyboardState, 'generating');
            click(host, duplicate.button);
            assert.equal(postAttempts.get(assetId), 1, '同资产并行入口不得重复 POST');

            fakeNow += delay;
            postResolvers.get(assetId)();
            await waitFor(() => panel.slot.dataset.storyboardState === 'ready', originalSetTimeout);
            await waitFor(() => Boolean(host.document.querySelector('[data-video-storyboard-overlay]')), originalSetTimeout);
            assert.equal(host.document.querySelector('[data-video-storyboard-overlay]').dataset.videoStoryboardAssetId, assetId);
            await host.main.gwCall('preview', 'closeDetailVideoStoryboard');
            assert.equal(duplicate.slot.dataset.storyboardState, 'ready');
            assert.equal(panel.slot.querySelector('[data-storyboard-cover]').hidden, true);
        }

        const timeoutPanel = await mountPanel(host, videoItem('asset-timeout'));
        await host.main.gwCall('preview', 'hydrateVideoStoryboardImages', timeoutPanel.container);
        click(host, timeoutPanel.button);
        assert.equal(timeoutPanel.slot.dataset.storyboardState, 'generating');
        const timeoutCallback = [...deadlineTimers.values()].at(-1);
        assert.equal(typeof timeoutCallback, 'function');
        fakeNow += 121000;
        timeoutCallback();
        await waitFor(() => timeoutPanel.slot.dataset.storyboardState === 'failed', originalSetTimeout);
        assert.equal(timeoutPanel.slot.querySelector('[data-storyboard-cover]').hidden, false);
        assert.match(timeoutPanel.slot.querySelector('[data-storyboard-status]').textContent, /超过 121 秒/);
        assert.equal(timeoutPanel.button.disabled, false);

        click(host, timeoutPanel.button);
        assert.equal(postAttempts.get('asset-timeout'), 2, '超时失败后封面可重试');
        fakeNow += 2000;
        postResolvers.get('asset-timeout')();
        await waitFor(() => timeoutPanel.slot.dataset.storyboardState === 'ready', originalSetTimeout);
    } finally {
        Date.now = originalNow;
        globalThis.setTimeout = originalSetTimeout;
        globalThis.clearTimeout = originalClearTimeout;
        host.dispose();
    }
});

test('QIN-684：切换后迟到的 A 结果不绘入 B，生成失败保留封面并可再次 POST', async () => {
    const calls = [];
    const resolvers = new Map();
    const attempts = new Map();
    const images = new Map();
    const jobs = new Map();
    const host = await createAssetViewHost({
        tab: null,
        fetchImpl: async (url, init = {}) => {
            const target = String(url);
            const method = String(init.method || 'GET').toUpperCase();
            calls.push({url: target, method, body: String(init.body || '')});
            if (target.includes('/video/storyboard')) {
                const assetId = decodeURIComponent(target.split('/assets/')[1].split('/')[0]);
                return response({image: images.get(assetId) || null, cached: Boolean(images.get(assetId))});
            }
            if (target.endsWith('/generate-storyboards')) {
                const assetId = JSON.parse(init.body).asset_ids[0];
                const attempt = (attempts.get(assetId) || 0) + 1;
                attempts.set(assetId, attempt);
                if (assetId === 'asset-failure' && attempt === 1) {
                    return response({detail: {message: '模拟生成失败'}}, 503);
                }
                const jobId = `sjob_${assetId}_${attempt}`;
                jobs.set(jobId, assetId);
                return new Promise(resolve => {
                    resolvers.set(assetId, () => {
                        const output = `media_output/god-cache/storyboards/${assetId}/storyboard.jpg`;
                        images.set(assetId, output);
                        resolve(response({job_id: jobId, poll_hint: `/api/asset-thumbnails/jobs/${jobId}`}));
                    });
                });
            }
            if (target.includes('/asset-thumbnails/jobs/')) {
                const jobId = decodeURIComponent(target.split('/').pop());
                const assetId = jobs.get(jobId);
                return response({task: {status: 'succeeded', result: {
                    items: [{asset_id: assetId, status: 'generated', output: images.get(assetId)}],
                }}});
            }
            return idleOrUnexpectedFetch(target);
        },
    });
    try {
        const preview = await loadPreview(host);
        const first = await mountPanel(host, videoItem('asset-a'));
        const second = await mountPanel(host, videoItem('asset-b'));
        await Promise.all([
            host.main.gwCall('preview', 'hydrateVideoStoryboardImages', first.container),
            host.main.gwCall('preview', 'hydrateVideoStoryboardImages', second.container),
        ]);
        click(host, first.button);
        assert.equal(first.slot.dataset.storyboardState, 'generating');
        first.container.remove();
        resolvers.get('asset-a')();
        await waitFor(() => calls.some(call => call.url.includes('/asset-thumbnails/jobs/sjob_asset-a_1')), setTimeout);
        await waitFor(() => images.has('asset-a'), setTimeout);
        // A 的产物不会覆写 B 的入口；随后 B 仍可独立生成。
        assert.equal(second.slot.dataset.storyboardState, 'empty');
        assert.equal(second.slot.querySelector('[data-storyboard-grid]').getAttribute('src'), null);

        const failure = await mountPanel(host, videoItem('asset-failure'));
        await host.main.gwCall('preview', 'hydrateVideoStoryboardImages', failure.container);
        click(host, failure.button);
        await waitFor(() => failure.slot.dataset.storyboardState === 'failed', setTimeout);
        assert.equal(failure.slot.querySelector('[data-storyboard-cover]').hidden, false);
        assert.match(failure.slot.querySelector('[data-storyboard-status]').textContent, /失败|不可用/);
        click(host, failure.button);
        assert.equal(attempts.get('asset-failure'), 2);
        resolvers.get('asset-failure')();
        await waitFor(() => failure.slot.dataset.storyboardState === 'ready', setTimeout);
        assert.equal(calls.filter(call => call.method === 'POST' && call.url.endsWith('/generate-storyboards')
            && JSON.parse(call.body || '{}')?.asset_ids?.[0] === 'asset-failure').length, 2);
    } finally {
        host.dispose();
    }
});

test('QIN-684：生成期间详情栏重绘为新版本后，完成时会立即回填九宫格', async () => {
    const calls = [];
    const assetId = 'asset-version-switch';
    const output = `media_output/god-cache/storyboards/${assetId}/storyboard.jpg`;
    let image = '';
    let resolveSubmit;
    const host = await createAssetViewHost({
        tab: null,
        fetchImpl: async (url, init = {}) => {
            const target = String(url);
            const method = String(init.method || 'GET').toUpperCase();
            calls.push({url: target, method});
            if (target.includes('/video/storyboard')) {
                return response({image: image || null, cached: Boolean(image)});
            }
            if (target.endsWith('/generate-storyboards')) {
                return new Promise(resolve => {
                    resolveSubmit = () => {
                        image = output;
                        resolve(response({job_id: 'sjob_version-switch', poll_hint: '/api/asset-thumbnails/jobs/sjob_version-switch'}));
                    };
                });
            }
            if (target.includes('/asset-thumbnails/jobs/')) {
                return response({task: {status: 'succeeded', result: {
                    items: [{asset_id: assetId, status: 'generated', output}],
                }}});
            }
            return idleOrUnexpectedFetch(target);
        },
    });
    try {
        await loadPreview(host);
        const original = await mountPanel(host, videoItem(assetId, 1));
        await host.main.gwCall('preview', 'hydrateVideoStoryboardImages', original.container);
        assert.equal(original.slot.dataset.storyboardState, 'empty');

        click(host, original.button);
        await waitFor(() => typeof resolveSubmit === 'function', setTimeout);

        original.container.remove();
        const refreshed = await mountPanel(host, videoItem(assetId, 2));
        await host.main.gwCall('preview', 'hydrateVideoStoryboardImages', refreshed.container);
        // 轻量 DOM 宿主未实现 `delete dataset.foo` 到 removeAttribute 的映射。
        refreshed.slot.removeAttribute('data-storyboard-loading');
        assert.equal(refreshed.slot.dataset.storyboardState, 'generating');
        assert.equal(refreshed.button.dataset.storyboardVersion, '2');
        assert.deepEqual([...host.document.querySelectorAll('[data-storyboard-image]')]
            .map(node => node.dataset.storyboardVersion), ['2']);

        resolveSubmit();
        await waitFor(() => refreshed.slot.dataset.storyboardState === 'ready', setTimeout);
        assert.equal(refreshed.slot.querySelector('[data-storyboard-cover]').hidden, true);
        assert.equal(refreshed.slot.querySelector('[data-storyboard-grid]').getAttribute('src'),
            `/api/download-output?path=${encodeURIComponent(output)}`);
        assert.ok(calls.some(call => call.url.includes('cached_only=1')),
            '重绘后的新版本节点应在生成锁释放后只读回填');
    } finally {
        host.dispose();
    }
});

test('QIN-684：放大九宫格支持右键菜单、Ctrl+C 复制 PNG 与 Ctrl+Shift+S 另存 JPEG', async () => {
    const output = 'media_output/god-cache/storyboards/asset-actions/storyboard.jpg';
    let storyboardBlobRead = 0;
    const host = await createAssetViewHost({
        tab: null,
        fetchImpl: async url => {
            const target = String(url);
            if (target.includes('/video/storyboard')) return response({image: output, cached: true});
            if (target.includes('/api/download-output')) return {
                ok: true, status: 200, headers: {get: () => ''}, json: async () => ({}),
                blob: async () => new Blob(['storyboard'], {type: storyboardBlobRead++ === 0 ? 'image/jpeg' : 'image/png'}),
            };
            return idleOrUnexpectedFetch(target);
        },
    });
    const savedDescriptors = new Map(['ClipboardItem', 'createImageBitmap', 'showSaveFilePicker'].map(key => [key, Object.getOwnPropertyDescriptor(globalThis, key)]));
    const originalCreateElement = host.document.createElement.bind(host.document);
    const clipboardWrites = [];
    let clipboardWriteCalls = 0;
    let pickerOptions = null;
    let savedBlob = null;
    try {
        globalThis.ClipboardItem = class { constructor(data) { this.data = data; } };
        globalThis.createImageBitmap = async () => ({width: 90, height: 90, close() {}});
        globalThis.showSaveFilePicker = async options => {
            pickerOptions = options;
            return {createWritable: async () => ({
                write: async blob => { savedBlob = blob; },
                close: async () => {}, abort: async () => {},
            })};
        };
        host.document.createElement = tag => {
            const node = originalCreateElement(tag);
            if (String(tag).toLowerCase() === 'canvas') {
                node.getContext = () => ({drawImage() {}});
                node.toBlob = (callback, type) => callback(new Blob([type], {type}));
            }
            return node;
        };
        globalThis.navigator.clipboard.write = async items => {
            clipboardWriteCalls += 1;
            clipboardWrites.push(await items[0].data['image/png']);
        };
        await loadPreview(host);
        const panel = await mountPanel(host, videoItem('asset-actions'));
        await host.main.gwCall('preview', 'hydrateVideoStoryboardImages', panel.container);
        click(host, panel.button);
        await waitFor(() => Boolean(host.document.querySelector('[data-video-storyboard-overlay]')), setTimeout);
        const overlay = host.document.querySelector('[data-video-storyboard-overlay]');
        const image = overlay.querySelector('[data-storyboard-grid]');
        let contextPrevented = false;
        host.document.dispatchEvent({
            type: 'contextmenu', target: image, clientX: 30, clientY: 40,
            preventDefault() { contextPrevented = true; },
        });
        const menu = overlay.querySelector('[data-video-storyboard-context-menu]');
        assert.ok(menu, '右键图片应打开应用内操作菜单');
        assert.equal(menu.getAttribute('role'), 'menu');
        assert.match(menu.textContent, /复制图片/);
        assert.match(menu.textContent, /Ctrl\+C/);
        assert.match(menu.textContent, /另存为/);
        assert.match(menu.textContent, /Ctrl\+Shift\+S/);
        assert.equal(contextPrevented, true, '图片右键应阻止浏览器原生菜单');

        let copyPrevented = false;
        host.document.dispatchEvent({
            type: 'keydown', target: image, key: 'c', ctrlKey: true, shiftKey: false, altKey: false,
            preventDefault() { copyPrevented = true; }, stopImmediatePropagation() {},
        });
        assert.equal(copyPrevented, true);
        await waitFor(() => clipboardWriteCalls === 1, setTimeout);
        await waitFor(() => clipboardWrites.length === 1, setTimeout);
        assert.equal(clipboardWrites[0].type, 'image/png');
        assert.equal(overlay.querySelector('[data-video-storyboard-context-menu]'), null, '执行快捷键后应收起菜单');

        let savePrevented = false;
        host.document.dispatchEvent({
            type: 'keydown', target: image, key: 'S', ctrlKey: true, shiftKey: true, altKey: false,
            preventDefault() { savePrevented = true; }, stopImmediatePropagation() {},
        });
        await waitFor(() => Boolean(savedBlob), setTimeout);
        assert.equal(savePrevented, true);
        assert.equal(pickerOptions.suggestedName, '视频九宫格_asset-actions.jpg');
        assert.equal(pickerOptions.types[0].accept['image/jpeg'][0], '.jpg');
        assert.equal(savedBlob.type, 'image/jpeg');
    } finally {
        host.dispose();
        for (const [key, descriptor] of savedDescriptors) {
            if (descriptor) Object.defineProperty(globalThis, key, descriptor);
            else delete globalThis[key];
        }
    }
});
