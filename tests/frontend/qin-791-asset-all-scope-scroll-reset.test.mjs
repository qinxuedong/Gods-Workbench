/**
 * Copyright 2026 qinxuedong (Gods-Workbench Authors)
 * SPDX-License-Identifier: FSL-1.1-Apache-2.0
 */

import test from 'node:test';
import assert from 'node:assert/strict';
import { createAssetViewHost, wait } from './qin-602-asset-view-harness.mjs';

const ALL_VISIBLE_CATEGORIES = 'image,video,audio,document,model,font,other';

function trackUnrefTimers() {
    const origSetTimeout = globalThis.setTimeout;
    const origSetInterval = globalThis.setInterval;
    const origCSS = globalThis.CSS;
    const timeouts = new Set();
    const intervals = new Set();
    if (!globalThis.CSS || typeof globalThis.CSS.escape !== 'function') {
        globalThis.CSS = { escape: (value) => String(value ?? '') };
    }
    globalThis.setTimeout = (...args) => {
        const handle = origSetTimeout(...args);
        timeouts.add(handle);
        return handle;
    };
    globalThis.setInterval = (...args) => {
        const handle = origSetInterval(...args);
        intervals.add(handle);
        return handle;
    };
    return () => {
        for (const handle of timeouts) clearTimeout(handle);
        for (const handle of intervals) clearInterval(handle);
        globalThis.setTimeout = origSetTimeout;
        globalThis.setInterval = origSetInterval;
        if (origCSS === undefined) delete globalThis.CSS;
        else globalThis.CSS = origCSS;
    };
}

function jsonResponse(data, status = 200) {
    return {
        ok: status >= 200 && status < 300,
        status,
        headers: { get: (k) => (String(k).toLowerCase() === 'content-type' ? 'application/json' : null) },
        json: async () => data,
        text: async () => JSON.stringify(data),
    };
}

function makeAsset(id, category, extra = {}) {
    const extMap = {
        image: 'png',
        video: 'mp4',
        audio: 'mp3',
        document: 'pdf',
        model: 'glb',
        font: 'ttf',
        other: 'bin',
    };
    const ext = extMap[category] || 'bin';
    return {
        id,
        kind: category === 'document' ? 'text' : category,
        media_type: category,
        category,
        title: `${category}-${id}`,
        display_path: `library/${category}/${id}.${ext}`,
        canonical_relpath: `library/${category}/${id}.${ext}`,
        relative_path: `library/${category}/${id}.${ext}`,
        storage_root_id: extra.rootId || 'root_a',
        root_id: extra.rootId || 'root_a',
        version: 1,
        updated_at: '2026-12-25T00:00:00Z',
        ...extra,
    };
}

function makeRegistryFetch({
    facets = null,
    onAssets = null,
    folders = [],
} = {}) {
    const defaultFacets = facets || {
        categories: [
            { name: 'image', count: 10 },
            { name: 'video', count: 5 },
            { name: 'audio', count: 3 },
            { name: 'document', count: 2 },
            { name: 'model', count: 0 },
            { name: 'font', count: 1 },
            { name: 'other', count: 4 },
            { name: 'archive', count: 2 },
            { name: 'lut', count: 6 },
        ],
        kinds: [
            { name: 'image', count: 10 },
            { name: 'video', count: 5 },
            { name: 'audio', count: 3 },
            { name: 'lut', count: 6 },
        ],
        roots: [
            { id: 'root_a', name: '主素材库', count: 27, availability: 'online' },
        ],
        tags: [
            { id: 'tag_draft', name: '草稿', count: 3 },
        ],
        collections: [],
    };
    return async (url, init) => {
        const target = String(url);
        if (target.includes('/api/asset-inbox')) return new Promise(() => {});
        if (target.includes('/api/asset-registry/facets')) return jsonResponse(defaultFacets);
        if (target.includes('/api/asset-registry/status')) {
            return jsonResponse({
                ok: true,
                total_assets: 27,
                revision: 'rev-1',
                features: {},
                active_jobs: [],
            });
        }
        if (target.includes('/api/asset-registry/folders')) {
            return jsonResponse({ items: folders, folders });
        }
        if (target.includes('/api/asset-registry/structures')) {
            return jsonResponse({ items: [] });
        }
        if (target.includes('/api/asset-registry/presets')) {
            return jsonResponse({ items: [] });
        }
        if (target.includes('/api/storage-settings')) {
            return jsonResponse({ revision: 's-1', roots: defaultFacets.roots });
        }
        if (target.includes('/api/asset-auth/status')) {
            return jsonResponse({ authenticated: true, auth_mode: 'local_account', principal: { user_id: 'u1', role: 'admin', groups: [] } });
        }
        if (target.includes('/api/projects')) {
            return jsonResponse({ items: [] });
        }
        if (target.includes('/api/asset-registry/assets')) {
            const parsed = new URL(target, 'http://localhost');
            if (onAssets) return onAssets(parsed, init);
            const category = parsed.searchParams.get('category') || '';
            if (category === 'model') return jsonResponse({ items: [], total: 0, total_known: true, offset: 0, limit: 24, has_more: false });
            if (category === 'audio') {
                return jsonResponse({
                    items: [makeAsset('aud-1', 'audio'), makeAsset('aud-2', 'audio'), makeAsset('aud-3', 'audio')],
                    total: 3,
                    total_known: true,
                    offset: 0,
                    limit: 24,
                    has_more: false,
                });
            }
            if (category === 'video') {
                return jsonResponse({
                    items: [makeAsset('vid-1', 'video'), makeAsset('vid-2', 'video')],
                    total: 5,
                    total_known: true,
                    offset: 0,
                    limit: 24,
                    has_more: false,
                });
            }
            if (category === 'image') {
                return jsonResponse({
                    items: [makeAsset('img-1', 'image'), makeAsset('img-2', 'image')],
                    total: 10,
                    total_known: true,
                    offset: 0,
                    limit: 24,
                    has_more: false,
                });
            }
            return jsonResponse({
                items: [
                    makeAsset('img-1', 'image'),
                    makeAsset('vid-1', 'video'),
                    makeAsset('aud-1', 'audio'),
                    makeAsset('doc-1', 'document'),
                    makeAsset('fnt-1', 'font'),
                    makeAsset('oth-1', 'other'),
                ],
                total: 27,
                total_known: true,
                offset: 0,
                limit: 24,
                has_more: false,
            });
        }
        return jsonResponse({ items: [] });
    };
}

async function clickEl(host, el) {
    assert.ok(el, 'expected target element to exist before click');
    host.root.dispatchEvent({
        type: 'click',
        target: el,
        button: 0,
        preventDefault() {},
        stopPropagation() {},
    });
    await wait(80);
}

test('QIN-791 AC1：全局与目录「全部」统一请求 7 类可见资产，顶部总量、7 类之和与页脚索引一致', async () => {
    const restoreTimers = trackUnrefTimers();
    const host = await createAssetViewHost({
        embedded: true,
        tab: 'registry',
        fetchImpl: makeRegistryFetch(),
    });
    try {
        await wait(80);
        const globalAssetReqs = host.requests.filter(r => r.url.startsWith('/api/asset-registry/assets'));
        assert.ok(globalAssetReqs.length > 0, '首屏应发起资产列表请求');
        const globalCategories = new URL(globalAssetReqs.at(-1).url, 'http://localhost').searchParams.get('category');
        assert.equal(globalCategories, ALL_VISIBLE_CATEGORIES, '全局「全部」必须请求 7 类全量可见资产（排除 LUT）');

        const statCards = [...host.root.querySelectorAll('[data-registry-stat]')];
        const valueOf = (id) => Number(
            statCards.find(el => el.dataset.registryStat === id)?.querySelector('strong')?.textContent?.replace(/,/g, '') || '0',
        );
        const totalChip = valueOf('');
        const sevenSum = ['image', 'video', 'audio', 'document', 'model', 'font', 'other']
            .reduce((sum, id) => sum + valueOf(id), 0);
        const footerTotal = Number(
            host.root.querySelector('.registry-vault-footer strong')?.textContent?.replace(/,/g, '') || '0',
        );
        assert.equal(totalChip, 27, '顶部资产总量应扣除 LUT(6) 并包含残余非 LUT 分类(archive=2)');
        assert.equal(valueOf('other'), 6, '未知残余非 LUT 分类应归入「其他」(4+2=6)');
        assert.equal(sevenSum, totalChip, '7 个可见分类计数之和必须等于顶部资产总量');
        assert.equal(footerTotal, totalChip, '底部页脚资产索引数必须与顶部资产总量一致');

        // 切入子目录后「全部」同样携带 7 类全量可见资产
        host.requests.length = 0;
        globalThis.window.GWAssetTreeBridge.activate('mine:root:root_a::sub/audio');
        await wait(120);
        const folderAssetReqs = host.requests.filter(r => r.url.startsWith('/api/asset-registry/assets'));
        assert.ok(folderAssetReqs.length > 0, '切入目录应发起列表请求');
        const folderParams = new URL(folderAssetReqs.at(-1).url, 'http://localhost').searchParams;
        assert.equal(folderParams.get('category'), ALL_VISIBLE_CATEGORIES, '目录「全部」同样应携带 7 类全量可见资产');
        assert.equal(folderParams.get('root_id'), 'root_a');
        assert.equal(folderParams.get('folder_path'), 'sub/audio');
    } finally {
        host.dispose();
        restoreTimers();
    }
});

test('QIN-791 AC2：切换分类芯片先显式重置 scrollTop=0 与虚拟滚动缓存，再发第 1 页查询', async () => {
    const restoreTimers = trackUnrefTimers();
    let scrollTopAtQuery = -1;
    let videoQueryParams = null;
    let host;
    host = await createAssetViewHost({
        embedded: true,
        tab: 'registry',
        fetchImpl: makeRegistryFetch({
            onAssets: (parsed) => {
                const cat = parsed.searchParams.get('category') || '';
                if (cat === 'video') {
                    const scroll = host?.root?.querySelector('.registry-assets-scroll');
                    scrollTopAtQuery = scroll ? scroll.scrollTop : -1;
                    videoQueryParams = parsed.searchParams;
                    return jsonResponse({
                        items: [makeAsset('vid-1', 'video'), makeAsset('vid-2', 'video')],
                        total: 5,
                        total_known: true,
                        offset: 0,
                        limit: 24,
                        has_more: false,
                    });
                }
                return jsonResponse({
                    items: [makeAsset('img-1', 'image'), makeAsset('img-2', 'image')],
                    total: 10,
                    total_known: true,
                    offset: 0,
                    limit: 24,
                    has_more: false,
                });
            },
        }),
    });
    try {
        await wait(80);
        // 模拟用户在图片流中已滚动到 2400px 深处
        const scrollBefore = host.root.querySelector('.registry-assets-scroll');
        assert.ok(scrollBefore, '应存在 .registry-assets-scroll 容器');
        scrollBefore.scrollTop = 2400;

        const videoChip = host.root.querySelector('[data-registry-stat="video"]');
        await clickEl(host, videoChip);
        await wait(80);

        assert.equal(scrollTopAtQuery, 0, '发视频列表查询前 .registry-assets-scroll.scrollTop 必须已归零');
        assert.ok(videoQueryParams, '应发出视频分类查询');
        assert.equal(videoQueryParams.get('offset'), '0', '切换分类后必须从第 1 页 offset=0 开始查询');

        const scrollAfter = host.root.querySelector('.registry-assets-scroll');
        assert.equal(scrollAfter.scrollTop, 0, '新分类渲染完成后 scrollTop 必须保持为 0');
        const renderedIds = [...host.root.querySelectorAll('[data-registry-card]')].map(el => el.dataset.registryCard);
        assert.deepEqual(renderedIds, ['vid-1', 'vid-2'], '应从新分类第 1 页第 1 张开始渲染');
    } finally {
        host.dispose();
        restoreTimers();
    }
});

test('QIN-791 AC3：点击顶部类型芯片清空目录过滤、同步树选中态并轻提示；空态按排除条件动态展示', async () => {
    const restoreTimers = trackUnrefTimers();
    const snapshots = [];
    const host = await createAssetViewHost({
        embedded: true,
        tab: 'registry',
        fetchImpl: makeRegistryFetch({
            onAssets: (parsed) => {
                const cat = parsed.searchParams.get('category') || '';
                const exclude = parsed.searchParams.get('exclude_tags') || '';
                if (exclude) {
                    return jsonResponse({ items: [], total: 0, total_known: true, offset: 0, limit: 24, has_more: false });
                }
                if (cat === 'model') {
                    return jsonResponse({ items: [], total: 0, total_known: true, offset: 0, limit: 24, has_more: false });
                }
                if (cat === 'audio') {
                    return jsonResponse({
                        items: [makeAsset('aud-1', 'audio'), makeAsset('aud-2', 'audio'), makeAsset('aud-3', 'audio')],
                        total: 3,
                        total_known: true,
                        offset: 0,
                        limit: 24,
                        has_more: false,
                    });
                }
                return jsonResponse({
                    items: [makeAsset('img-1', 'image')],
                    total: 10,
                    total_known: true,
                    offset: 0,
                    limit: 24,
                    has_more: false,
                });
            },
        }),
    });
    try {
        await wait(80);
        // 监听外壳树快照以验证左树选中态同步清除
        globalThis.window.parent = {
            GWAssetTreeHost: { onTreeSnapshot: (snap) => snapshots.push(snap) },
        };

        // 先切入某子目录
        globalThis.window.GWAssetTreeBridge.activate('mine:root:root_a::clips/demo');
        await wait(120);
        assert.ok(host.root.querySelector('[data-asset-rack-clear-folder]'), '进入子目录后应显示目录筛选条');

        // 点击顶部「音频」芯片
        host.requests.length = 0;
        const audioChip = host.root.querySelector('[data-registry-stat="audio"]');
        await clickEl(host, audioChip);
        await wait(80);

        const audioReq = host.requests.filter(r => r.url.startsWith('/api/asset-registry/assets')).at(-1);
        assert.ok(audioReq, '点击音频芯片应发起音频查询');
        const audioParams = new URL(audioReq.url, 'http://localhost').searchParams;
        assert.equal(audioParams.get('category'), 'audio');
        assert.equal(audioParams.get('root_id'), null, '点击顶部类型芯片应清空 root_id 过滤');
        assert.equal(audioParams.get('folder_path'), null, '点击顶部类型芯片应清空 folder_path 过滤');
        assert.equal(host.root.querySelector('[data-asset-rack-clear-folder]'), null, '目录筛选条应已清除');

        const activeAudioChip = host.root.querySelector('[data-registry-stat="audio"]');
        assert.ok(activeAudioChip?.classList.contains('active'), '音频芯片应处于选中高亮态');
        assert.equal(activeAudioChip?.getAttribute('aria-pressed'), 'true');
        assert.ok(snapshots.length > 0 && snapshots.at(-1)?.selected_key === 'registry', `左树选中态应同步回退到 registry，实际：${snapshots.at(-1)?.selected_key}`);

        const notice = host.document.querySelector('[data-asset-notice]');
        assert.ok(notice && notice.textContent.includes('已切换至全库音频'), `应弹出轻提示，实际：${notice?.textContent}`);
        assert.equal(notice.dataset.assetNoticePlacement, 'bottom', '切类轻提示必须定位于底部非遮挡区域，避免覆盖顶部统计芯片');
        assert.equal(notice.style.top, 'auto', '切类轻提示不得固定在顶部遮挡统计芯片行');
        assert.equal(notice.style.bottom, '56px', '切类轻提示应位于底部页脚上方');
        assert.equal(notice.style.pointerEvents, 'none', '切类轻提示容器必须禁用指针拦截，避免吞掉芯片点击');
        assert.equal(notice.querySelector('[data-asset-notice-close]')?.style.pointerEvents, 'auto', '轻提示关闭按钮应保持可点击');

        // 提示条仍在显示期间（未自动消失），立即点击空分类「模型」：应立即切换且未设排除条件时不得出现「可以清空排除条件」
        assert.ok(host.document.querySelector('[data-asset-notice]'), '二次点击芯片时提示条应仍在显示期间');
        const modelChip = host.root.querySelector('[data-registry-stat="model"]');
        await clickEl(host, modelChip);
        await wait(80);
        assert.ok(host.root.querySelector('[data-registry-stat="model"]')?.classList.contains('active'), '提示条显示期间点击其它统计芯片应立即生效');
        const modelEmpty = host.root.querySelector('[data-registry-empty-kind="category"]');
        assert.ok(modelEmpty, '空模型分类应渲染分类空态');
        assert.ok(!modelEmpty.textContent.includes('可以清空排除条件'), '未设排除条件时禁止出现「可以清空排除条件」');
        assert.ok(modelEmpty.textContent.includes('.glb') && modelEmpty.textContent.includes('.obj'), '空模型分类应提示支持的模型格式');
        assert.equal(host.root.querySelector('[data-registry-clear="exclude"]'), null, '未设排除条件时不应渲染清空排除按钮');

        // 切回全库并设置排除标签，使其命中空态：此时应出现「可以清空排除条件」与一键清空按钮
        const allChip = host.root.querySelector('[data-registry-stat=""]');
        await clickEl(host, allChip);
        await wait(80);

        // 通过真实 DOM 排除按钮触发排除标签
        const fakeExcludeBtn = host.document.createElement('button');
        fakeExcludeBtn.setAttribute('data-registry-tag-exclude', 'tag_draft');
        host.root.appendChild(fakeExcludeBtn);
        await clickEl(host, fakeExcludeBtn);
        await wait(80);

        const excludedEmpty = host.root.querySelector('[data-registry-empty-kind="excluded"]');
        assert.ok(excludedEmpty, '存在排除条件且结果为空时应渲染排除空态');
        assert.ok(excludedEmpty.textContent.includes('可以清空排除条件'), '存在排除条件时应提示可以清空排除条件');
        const clearExcludeBtn = host.root.querySelector('[data-registry-clear="exclude"]');
        assert.ok(clearExcludeBtn, '存在排除条件时应提供一键清空排除条件按钮');

        // 点击一键清空排除条件后恢复列表
        await clickEl(host, clearExcludeBtn);
        await wait(80);
        assert.equal(host.root.querySelector('[data-registry-empty-kind="excluded"]'), null, '清空排除条件后应恢复正常资产列表');
        assert.ok(host.root.querySelectorAll('[data-registry-card]').length > 0, '清空排除条件后应重新展示资产卡片');
    } finally {
        host.dispose();
        restoreTimers();
    }
});

test('QIN-791 异步风险：切换失败清空旧分类卡片并给明确错误态与重试入口', async () => {
    const restoreTimers = trackUnrefTimers();
    let failAudio = true;
    const host = await createAssetViewHost({
        embedded: true,
        tab: 'registry',
        fetchImpl: makeRegistryFetch({
            onAssets: (parsed) => {
                const cat = parsed.searchParams.get('category') || '';
                if (cat === 'audio' && failAudio) {
                    return Promise.resolve(jsonResponse({ detail: '后端查询超时' }, 500));
                }
                if (cat === 'audio') {
                    return Promise.resolve(jsonResponse({
                        items: [makeAsset('aud-recovered', 'audio')],
                        total: 1,
                        total_known: true,
                        offset: 0,
                        limit: 24,
                        has_more: false,
                    }));
                }
                return Promise.resolve(jsonResponse({
                    items: [makeAsset('img-old-1', 'image'), makeAsset('img-old-2', 'image')],
                    total: 2,
                    total_known: true,
                    offset: 0,
                    limit: 24,
                    has_more: false,
                }));
            },
        }),
    });
    try {
        await wait(80);
        assert.equal(host.root.querySelectorAll('[data-registry-card]').length, 2, '初始应有 2 张旧分类卡片');

        const audioChip = host.root.querySelector('[data-registry-stat="audio"]');
        await clickEl(host, audioChip);
        await wait(80);

        assert.equal(host.root.querySelectorAll('[data-registry-card]').length, 0, '切换失败不得残留旧分类卡片充当新分类结果');
        const errNode = host.root.querySelector('[data-registry-load-error]');
        assert.ok(errNode, '切换失败应渲染明确错误态');
        assert.equal(errNode.getAttribute('role'), 'alert');

        // 点击重试按钮后恢复
        failAudio = false;
        const retryBtn = host.root.querySelector('[data-registry-load-retry]');
        assert.ok(retryBtn, '错误态应提供重试按钮');
        await clickEl(host, retryBtn);
        await wait(80);

        assert.equal(host.root.querySelector('[data-registry-load-error]'), null, '重试成功后应清除错误态');
        const recovered = [...host.root.querySelectorAll('[data-registry-card]')].map(el => el.dataset.registryCard);
        assert.deepEqual(recovered, ['aud-recovered']);
    } finally {
        host.dispose();
        restoreTimers();
    }
});

test('QIN-791 异步风险：慢响应(300ms/2000ms)、取消与连续 3 次快切乱序返回零串类且 scrollTop=0', async () => {
    const restoreTimers = trackUnrefTimers();
    const pendingByCategory = new Map();
    const host = await createAssetViewHost({
        embedded: true,
        tab: 'registry',
        fetchImpl: makeRegistryFetch({
            onAssets: (parsed, init) => {
                const cat = parsed.searchParams.get('category') || '';
                if (cat === 'image' || cat === 'video' || cat === 'audio') {
                    return new Promise((resolve, reject) => {
                        const delay = cat === 'image' ? 2000 : (cat === 'video' ? 300 : 40);
                        const timer = setTimeout(() => {
                            resolve(jsonResponse({
                                items: [makeAsset(`${cat}-only-1`, cat)],
                                total: 1,
                                total_known: true,
                                offset: 0,
                                limit: 24,
                                has_more: false,
                            }));
                        }, delay);
                        if (timer && typeof timer.unref === 'function') timer.unref();
                        pendingByCategory.set(cat, { timer, aborted: false });
                        init?.signal?.addEventListener?.('abort', () => {
                            pendingByCategory.get(cat).aborted = true;
                        });
                    });
                }
                return Promise.resolve(jsonResponse({
                    items: [makeAsset('init-1', 'image')],
                    total: 1,
                    total_known: true,
                    offset: 0,
                    limit: 24,
                    has_more: false,
                }));
            },
        }),
    });
    try {
        await wait(80);
        const scroll = host.root.querySelector('.registry-assets-scroll');
        scroll.scrollTop = 1800;

        // 连续 3 次快切：image(2000ms) -> video(300ms) -> audio(40ms)
        // 不管早发请求是否晚到，最终只允许 audio 落地，零串类，且 scrollTop 保持 0
        host.root.dispatchEvent({ type: 'click', target: host.root.querySelector('[data-registry-stat="image"]'), button: 0, preventDefault() {}, stopPropagation() {} });
        await wait(15);
        // 慢请求在途时不得提前就绪
        assert.equal(host.root.querySelector('.registry-assets-scroll')?.getAttribute('aria-busy'), 'true', '慢请求在途时必须保持 aria-busy=true');

        host.root.dispatchEvent({ type: 'click', target: host.root.querySelector('[data-registry-stat="video"]'), button: 0, preventDefault() {}, stopPropagation() {} });
        await wait(15);
        host.root.dispatchEvent({ type: 'click', target: host.root.querySelector('[data-registry-stat="audio"]'), button: 0, preventDefault() {}, stopPropagation() {} });

        // 等待 audio(40ms) 与 video(300ms) 窗口过去，验证中途无串类
        await wait(420);
        assert.equal(pendingByCategory.get('image')?.aborted, true, '第 1 次切换的慢请求应已被取消');
        assert.equal(pendingByCategory.get('video')?.aborted, true, '第 2 次切换的慢请求应已被取消');

        const idsMid = [...host.root.querySelectorAll('[data-registry-card]')].map(el => el.dataset.registryCard);
        assert.deepEqual(idsMid, ['audio-only-1'], '快切后仅展示最后一次点击的音频分类，零串类');
        assert.equal(host.root.querySelector('.registry-assets-scroll')?.scrollTop, 0, '快切后 scrollTop 必须保持为 0');

        // 等满 2000ms 慢档位后再次确认无迟到覆盖
        await wait(1750);
        const idsFinal = [...host.root.querySelectorAll('[data-registry-card]')].map(el => el.dataset.registryCard);
        assert.deepEqual(idsFinal, ['audio-only-1'], '2000ms 迟到响应不得覆盖最终音频分类');
        assert.equal(host.root.querySelector('.registry-assets-scroll')?.scrollTop, 0);
    } finally {
        host.dispose();
        restoreTimers();
    }
});
