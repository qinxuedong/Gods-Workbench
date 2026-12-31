import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import {
    MOUNTED_BOARD, dropTree, installHost, loadProduct, makeProductTree, openAssetModuleHost, wait,
    findJsFunctionEnd,
} from './asset-view-harness.mjs';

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
].map((p) => readFileSync(new URL(p, import.meta.url), 'utf8')).join('\n');

/** 截取具名函数的源码片段，用于断言分支内部行为。 */
function functionBody(name) {
    const asyncPrefix = `async function ${name}(`;
    const asyncStart = source.indexOf(asyncPrefix);
    const syncStart = source.indexOf(`function ${name}(`);
    const start = asyncStart >= 0 && (syncStart < 0 || asyncStart <= syncStart) ? asyncStart : syncStart;
    assert.ok(start > 0, `未找到函数 ${name}`);
    const end = findJsFunctionEnd(source, start);
    return source.slice(start, end);
}

const PREVIEW_SOURCE_EDITS = [{ from: 'function activateRegistryPreviewImage(image, priority=false){', to: 'export function activateRegistryPreviewImage(image, priority=false){' }];

async function openPreviewHost() {
    const h = await openAssetModuleHost({ sourceEdits: PREVIEW_SOURCE_EDITS });
    h.patchGlobal('requestAnimationFrame', () => 1);
    h.patchGlobal('cancelAnimationFrame', () => {});
    const inFlight = await h.get('registryPreviewInFlight');
    inFlight.clear();
    (await h.get('setRegistryPreviewQueue'))([]);
    (await h.get('setRegistryPreviewActive'))(0);
    (await h.get('setRegistryPreviewInteractionCount'))(0);
    const stateNs = await h.importRel('registry-state.js');
    return { h, stateNs, active: () => stateNs.registryPreviewActive };
}

async function closePreviewHost(h) {
    const sg = await h.get('setDeferredDomainsOpen').catch(() => null);
    if (typeof sg === 'function') sg(false);
    await new Promise(resolve => setTimeout(resolve, 80));
    h.dispose();
}

test('QIN-609 AC1：全部缩略图统一走并发队列，immediate 直加载路径已删除', () => {
    const defer = functionBody('deferRegistryPreviewThumb');
    // deferred 标记：占位符 + data-src + loaded=false + aria-busy，不允许保留真实 src 直加载。
    assert.match(defer, /setAttribute\('src', REGISTRY_PREVIEW_PLACEHOLDER\)/);
    assert.match(defer, /setAttribute\('data-registry-preview-src', source\)/);
    assert.match(defer, /setAttribute\('data-registry-preview-loaded', 'false'\)/);
    assert.doesNotMatch(defer, /if\(immediate\)/);
    // 三处调用点（列表 / 结构 / 网格）不再传 immediate 第二参数。
    assert.doesNotMatch(source, /deferRegistryPreviewThumb\([^)]*,\s*Number\(index\)/);
    // QIN-735：与后端 _PREVIEW_DECODE_CONCURRENCY（上限 8）对齐，提升冷出图吞吐。
    assert.match(source, /const REGISTRY_PREVIEW_CONCURRENCY = 8;/);
});

test('QIN-609 AC1/AC3：IO 视口提前量收窄到 96px，settle 协议内请求收敛到视口必需集', () => {
    assert.match(source, /const REGISTRY_PREVIEW_ROOT_MARGIN = '96px 0px';/);
    assert.doesNotMatch(source, /REGISTRY_PREVIEW_ROOT_MARGIN = '200px/);
});

test('QIN-609 mutation 防线：滚轮预载提前量常量与预载语义不被静默移除', () => {
    // 把 REGISTRY_PREVIEW_SCROLL_AHEAD_COUNT 改成 0 的变异必须让本测试变红：
    // 预载 20 张是滚动体验的兜底，也是 AC2 请求级对比里「视口外请求」的来源。
    assert.match(source, /const REGISTRY_PREVIEW_SCROLL_AHEAD_COUNT = 20;/);
    // 预载激活不带 priority（走队尾 push）：与视口内插队（unshift）构成优先级对照面。
    const preloadLine = source.match(/\.slice\(0, REGISTRY_PREVIEW_SCROLL_AHEAD_COUNT\)[\s\S]{0,120}activateRegistryPreviewImage/);
    assert.ok(preloadLine, '未找到 wheel 预载激活调用');
    assert.doesNotMatch(preloadLine[0], /,\s*true\)/, 'wheel 预载不得插队');
});

test('QIN-609 运行时：视口内激活插队首，先于先入队的 wheel 预载项出队赋 src', async () => {
    const env = await openPreviewHost();
    try {
        const {h} = env;
        const activate = await h.get('activateRegistryPreviewImage');
        const cap = await h.get('REGISTRY_PREVIEW_CONCURRENCY');
        const makeImg = (id) => ({
            id,
            isConnected: true,
            dataset: {registryPreviewSrc: `/thumb/${id}.png`},
            listeners: {},
            _src: null,
            set src(v){ this._src = v; },
            get src(){ return this._src; },
            addEventListener(name, fn){ this.listeners[name] = fn; },
            removeAttribute(){},
            closest(){ return null; },
        });
        const slots = Array.from({length: cap}, (_, i) => makeImg(`slot-${i}`));
        slots.forEach(img => assert.ok(activate(img, false), '占位项出队'));
        const pre1 = makeImg('pre1');
        const pre2 = makeImg('pre2');
        assert.ok(activate(pre1, false), '预载项队尾入队');
        assert.ok(activate(pre2, false), '预载项队尾入队');
        const viewport = makeImg('viewport');
        assert.ok(activate(viewport, true), '视口内项插队首');
        assert.equal(viewport._src, null, '并发满时新项排队');
        slots[0].listeners.load();
        assert.equal(viewport._src, '/thumb/viewport.png', '视口内项先于预载项出队赋 src');
        assert.equal(pre1._src, null, 'wheel 预载项仍排队');
        assert.equal(pre2._src, null, 'wheel 预载项仍排队');
    } finally {
        await closePreviewHost(env.h);
    }
});

test('QIN-609 运行时：断连项由 pump 清扫释放槽位，切目录后队列继续消化', async () => {
    const env = await openPreviewHost();
    try {
        const {h} = env;
        const activate = await h.get('activateRegistryPreviewImage');
        const cap = await h.get('REGISTRY_PREVIEW_CONCURRENCY');
        const makeImg = (id) => ({
            id,
            isConnected: true,
            dataset: {registryPreviewSrc: `/thumb/${id}.png`},
            listeners: {},
            _src: null,
            set src(v){ this._src = v; },
            get src(){ return this._src; },
            addEventListener(name, fn){ this.listeners[name] = fn; },
            removeAttribute(){},
            closest(){ return null; },
        });
        const zombies = Array.from({length: cap}, (_, i) => makeImg(`zombie-${i}`));
        zombies.forEach(img => { assert.ok(activate(img, true)); });
        zombies.forEach(img => { img.isConnected = false; });
        const fresh = makeImg('fresh');
        assert.equal(activate(fresh, true), true, '新卡激活');
        assert.equal(fresh._src, '/thumb/fresh.png', '断连槽位被清扫释放，新卡立即赋 src');
        const failed = makeImg('failed');
        assert.equal(activate(failed, true), true);
        failed.listeners.error();
        assert.equal(failed.dataset.registryPreviewFailed, 'true', '失败不误标成功');
        assert.notEqual(failed.dataset.registryPreviewLoaded, 'false', '失败项不回队重试');
    } finally {
        await closePreviewHost(env.h);
    }
});

test('QIN-609 AC2：视口内激活插队首，视口外 wheel 预载保持队尾', () => {
    const activate = functionBody('activateRegistryPreviewImage');
    assert.match(activate, /function activateRegistryPreviewImage\(image, priority=false\)/);
    assert.match(activate, /if\(priority\) registryPreviewQueue\.unshift\(image\);/);
    assert.match(activate, /else registryPreviewQueue\.push\(image\);/);
    // 两个视口内激活点（fallback 可见激活 + IO 回调）必须插队。
    const fallback = functionBody('scheduleRegistryPreviewFallback');
    assert.match(fallback, /const viewportTop = Math\.max\(rootRect\.top, 0\);/);
    assert.match(fallback, /const viewportBottom = Math\.min\(rootRect\.bottom, window\.innerHeight \|\| 0\);/);
    assert.match(fallback, /if\(visible\) activateRegistryPreviewImage\(image, inVisualViewport\);/);
    const schedule = functionBody('scheduleRegistryPreviewImages');
    assert.match(schedule, /activateRegistryPreviewImage\(image, true\);/);
    // wheel 预载（视口下方提前量）不插队：保持默认 push。
    const preloadLine = source.match(/\.slice\(0, REGISTRY_PREVIEW_SCROLL_AHEAD_COUNT\)[\s\S]{0,80}activateRegistryPreviewImage/);
    assert.ok(preloadLine, '未找到 wheel 预载激活调用');
    assert.doesNotMatch(preloadLine[0], /true\);/);
});

test('QIN-609 DoD 异步失败：失败不误标成功、不阻塞后续队列', () => {
    const pump = functionBody('pumpRegistryPreviewQueue');
    // load/error 分别释放槽位并区分成败标记；失败置 failed（不重试，避免风暴）。
    assert.match(pump, /entry\.onLoad = \(\) => entry\.finish\(true\)/);
    assert.match(pump, /entry\.onError = \(\) => entry\.finish\(false\)/);
    assert.match(pump, /if\(success === false\) image\.dataset\.registryPreviewFailed = 'true';/);
    // 槽位释放先于副作用守卫：失败/断连都要继续消化队列。
    assert.match(pump, /setRegistryPreviewActive\(Math\.max\(0, registryPreviewActive - 1\)\);/);
    assert.match(pump, /pumpRegistryPreviewQueue\(\);/);
});

test('QIN-609 DoD 代际：断连节点跳过 aspect/remeasure 副作用，槽位照常释放', () => {
    const pump = functionBody('pumpRegistryPreviewQueue');
    // 在途登记：切目录 DOM 重建取消请求后 load/error 不触发，pump 每轮清扫断连项防槽位泄漏卡死。
    assert.match(pump, /registryPreviewInFlight/);
    assert.match(pump, /if\(!entry\.image\.isConnected\) entry\.finish\(undefined\);/);
    assert.match(pump, /if\(image\.isConnected\)\{/);
    // 切目录清队列的既有代际机制保留（revision + 队列清空）。
    const disconnect = functionBody('disconnectRegistryPreviewScheduling');
    assert.match(disconnect, /setRegistryPreviewQueueRevision\(registryPreviewQueueRevision \+ \(1\)\);/);
    assert.match(disconnect, /setRegistryPreviewQueue\(\[\]\);/);
});

test('QIN-609：失败节点不进虚拟化缓存，避免复用坏图', () => {
    const capture = functionBody('captureRegistryPreviewImages');
    assert.match(capture, /if\(image\.dataset\.registryPreviewFailed === 'true'\) return;/);
});

test('QIN-701：最终超时立即让出槽位，无需滚动、重绘或收到迟到事件', async () => {
    const env = await openPreviewHost();
    try {
        const {h} = env;
        const setup = {
            activateRegistryPreviewImage: await h.get('activateRegistryPreviewImage'),
            replaceImageWithPreviewUnavailable: await h.get('replaceImageWithPreviewUnavailable'),
            active: env.active,
        };
        const cap = await h.get('REGISTRY_PREVIEW_CONCURRENCY');
        const image = i => ({
            isConnected:true, loading:'lazy', complete:false, dataset:{registryPreviewSrc:'/thumb/' + i},
            listeners:new Map(), src:'',
            addEventListener(type, fn){ this.listeners.set(type, fn); },
            removeEventListener(type){ this.listeners.delete(type); },
            removeAttribute(name){ if(name === 'src') this.src = ''; },
            replaceWith(fallback){ this.fallback = fallback; this.isConnected = false; },
        });
        const images = Array.from({length: cap + 3}, (_, i) => image(i));
        images.forEach((node, index) => setup.activateRegistryPreviewImage(node, index !== cap));
        assert.equal(setup.active(), cap);
        assert.equal(images[cap].src, '');
        const late = images[0].listeners.get('load');
        setup.replaceImageWithPreviewUnavailable(images[0]);
        assert.equal(images[0].fallback.className, 'asset-file-icon preview-unavailable');
        assert.equal(images[cap + 1].src, '/thumb/' + (cap + 1), '在可见队列内先入先出，并优先于预载');
        assert.equal(images[cap + 1].loading, 'eager');
        assert.equal(images[cap + 2].src, '');
        images[cap + 1].listeners.get('load')();
        assert.equal(images[cap + 2].src, '/thumb/' + (cap + 2));
        assert.equal(images[cap].src, '');
        late();
        assert.equal(setup.active(), cap, '迟到的旧事件不能二次释放槽位');
    } finally {
        await closePreviewHost(env.h);
    }
});

test('QIN-701：在线缓存未命中转入冷队列，两路抽帧不妨碍后续缓存请求', async () => {
    const env = await openPreviewHost();
    try {
        const {h} = env;
        const setup = {
            activateRegistryPreviewImage: await h.get('activateRegistryPreviewImage'),
            queueRegistryPreviewCold: await h.get('queueRegistryPreviewCold'),
            active: env.active,
        };
        const cap = await h.get('REGISTRY_PREVIEW_CONCURRENCY');
        const image = i => ({
            isConnected:true, complete:false, src:'', listeners:new Map(), requests:[],
            dataset:{registryPreviewSrc:'/thumb/' + i + '?cache_only=1', registryPreviewLiveSrc:'/thumb/' + i},
            set src(value){ this._src = value; if(value) this.requests.push(value); },
            get src(){ return this._src || ''; },
            addEventListener(type, fn){ this.listeners.set(type, fn); },
            removeEventListener(type){ this.listeners.delete(type); },
            setAttribute(){},
            removeAttribute(name){ if(name === 'src') this.src = ''; },
        });
        const images = Array.from({length:cap + 3}, (_, i) => image(i));
        images.slice(0, cap + 2).forEach(node => setup.activateRegistryPreviewImage(node, true));
        assert.equal(setup.active(), cap);
        const stale = images[0].listeners.get('load');
        assert.equal(setup.queueRegistryPreviewCold(images[0]), true);
        assert.equal(images[0].src, '/thumb/0', '第一个可见冷任务无需等所有快请求完成');
        images.slice(1, 4).forEach(node => assert.equal(setup.queueRegistryPreviewCold(node), true));
        assert.deepEqual(images.slice(0, 4).map(node => node.requests.length), [2, 2, 1, 1]);
        assert.match(images[cap].src, /cache_only=1/);
        assert.match(images[cap + 1].src, /cache_only=1/);
        assert.equal(setup.queueRegistryPreviewCold(images[0]), false, '冷阶段不反复退回');
        stale();
        assert.equal(setup.active(), cap);
        setup.activateRegistryPreviewImage(images[cap + 2], true);
        images[cap].listeners.get('load')();
        assert.match(images[cap + 2].src, /cache_only=1/, '迟到的缓存工作仍可占用快槽');
        assert.equal(images[2].requests.length, 1);
        images[0].listeners.get('load')();
        assert.equal(images[2].src, '/thumb/2');
        assert.equal(setup.active(), cap);
    } finally {
        await closePreviewHost(env.h);
    }
});

test('QIN-711 R1/R3：pump 仅在 finish(true) 写热集合、cancel/冷重试保留占位不删 src、remeasure 按需触发', async () => {
    const env = await openPreviewHost();
    try {
    const {h} = env;
    const placeholder = await h.get('REGISTRY_PREVIEW_PLACEHOLDER');
    let remeasureCount = 0;
    h.patchGlobal('requestAnimationFrame', cb => { remeasureCount += 1; cb(Date.now()); return 0; });
    h.patchGlobal('cancelAnimationFrame', () => {});
    (await h.get('registryPreviewWarmUrls')).clear();
    (await h.get('setRegistryPreviewQueueRevision'))(0);
    (await h.get('setRegistryAspect'))('original');
    (await h.get('setRegistryVirtualRemeasureFrame'))(0);
    const setup = {
        activateRegistryPreviewImage: await h.get('activateRegistryPreviewImage'),
        queueRegistryPreviewCold: await h.get('queueRegistryPreviewCold'),
        cancelRegistryPreviewWorkForScopeChange: await h.get('cancelRegistryPreviewWorkForScopeChange'),
        rememberRegistryPreviewWarmUrl: await h.get('rememberRegistryPreviewWarmUrl'),
        registryPreviewWarmUrls: await h.get('registryPreviewWarmUrls'),
    };

    const makeMockImg = (url, {virtual = false, presetAspect = '', w = 200, h = 100} = {}) => {
        const thumb = {
            aspect: presetAspect,
            style: {
                getPropertyValue(name) { return name === '--asset-media-aspect' ? thumb.aspect : ''; },
                setProperty(name, value) { if (name === '--asset-media-aspect') thumb.aspect = value; },
            },
        };
        const img = {
            isConnected: true, complete: false, naturalWidth: w, naturalHeight: h,
            listeners: new Map(),
            attrs: {src: placeholder},
            dataset: {
                registryPreviewSrc: url.includes('cache_only=1') ? url : url,
                registryPreviewLiveSrc: url.replace('?cache_only=1', ''),
            },
            set src(v) { this._src = v; this.attrs.src = v; },
            get src() { return this._src || this.attrs.src || ''; },
            getAttribute(k) { return this.attrs[k] ?? null; },
            setAttribute(k, v) { this.attrs[k] = String(v); if (k === 'src') this._src = String(v); },
            removeAttribute(k) {
                if (k === 'src') assert.fail('排队、冷重试或取消期间严禁 removeAttribute(src) 导致破图');
                delete this.attrs[k];
            },
            addEventListener(type, fn) { this.listeners.set(type, fn); },
            removeEventListener(type) { this.listeners.delete(type); },
            closest(selector) {
                if (selector === '.asset-thumb') return thumb;
                if (selector === '[data-registry-virtual-grid]') return virtual ? {} : null;
                return null;
            },
        };
        return {img, thumb};
    };

    // 1. pump finish(true) 在非虚拟/比例未变时写热集合且不触发 remeasure
    const okNonVirtual = makeMockImg('/api/media-preview?w=256&asset_id=ok1&v=1');
    setup.activateRegistryPreviewImage(okNonVirtual.img, true);
    okNonVirtual.img.listeners.get('load')();
    assert.equal(setup.registryPreviewWarmUrls.has('/api/media-preview?w=256&asset_id=ok1&v=1'), true);
    assert.equal(remeasureCount, 0, '比例未变时不得无条件触发虚拟布局重测');

    // 2. 虚拟网格且已有比例时不触发 remeasure；缺失比例时更新纵横比并触发 1 次 remeasure
    const okPreset = makeMockImg('/api/media-preview?w=256&asset_id=ok2&v=1', {virtual: true, presetAspect: '1.5'});
    setup.activateRegistryPreviewImage(okPreset.img, true);
    okPreset.img.listeners.get('load')();
    assert.equal(remeasureCount, 0, '已有纵横比时不重测');

    const okNewAspect = makeMockImg('/api/media-preview?w=256&asset_id=ok3&v=1', {virtual: true, presetAspect: '', w: 300, h: 150});
    setup.activateRegistryPreviewImage(okNewAspect.img, true);
    okNewAspect.img.listeners.get('load')();
    assert.equal(okNewAspect.thumb.aspect, '2');
    assert.equal(remeasureCount, 1, '纵横比实际更新时应触发 1 次重测');

    // 3. finish(false) 不写热集合，且触发 1 次 remeasure
    const failItem = makeMockImg('/api/media-preview?w=256&asset_id=fail1&v=1');
    setup.activateRegistryPreviewImage(failItem.img, true);
    failItem.img.listeners.get('error')();
    assert.equal(setup.registryPreviewWarmUrls.has('/api/media-preview?w=256&asset_id=fail1&v=1'), false);
    assert.equal(remeasureCount, 2, '加载失败应触发 1 次重测');

    // 4. cancel 不写热集合且设占位 src（不删 src）
    const cancelItem = makeMockImg('/api/media-preview?w=256&asset_id=cancel1&v=1');
    setup.activateRegistryPreviewImage(cancelItem.img, true);
    setup.cancelRegistryPreviewWorkForScopeChange();
    assert.equal(cancelItem.img.attrs.src, placeholder, '取消在途预览应复位为占位图');
    assert.equal(setup.registryPreviewWarmUrls.has('/api/media-preview?w=256&asset_id=cancel1&v=1'), false);

    // 5. cache_only=1 / data: 不进热集合，且冷重试保留占位 src
    setup.rememberRegistryPreviewWarmUrl('/api/media-preview?w=256&asset_id=x&cache_only=1');
    setup.rememberRegistryPreviewWarmUrl('data:image/png;base64,abc');
    assert.equal(setup.registryPreviewWarmUrls.has('/api/media-preview?w=256&asset_id=x&cache_only=1'), false);
    assert.equal(setup.registryPreviewWarmUrls.has('data:image/png;base64,abc'), false);

    const cold1 = makeMockImg('/thumb/c1?cache_only=1');
    const cold2 = makeMockImg('/thumb/c2?cache_only=1');
    const cold3 = makeMockImg('/thumb/c3?cache_only=1');
    setup.activateRegistryPreviewImage(cold1.img, true);
    setup.activateRegistryPreviewImage(cold2.img, true);
    setup.activateRegistryPreviewImage(cold3.img, true);
    assert.equal(setup.queueRegistryPreviewCold(cold1.img), true);
    assert.equal(setup.queueRegistryPreviewCold(cold2.img), true);
    assert.equal(setup.queueRegistryPreviewCold(cold3.img), true);
    assert.equal(cold3.img.attrs.src, placeholder, '冷重试排队时必须保留透明占位图');
    } finally {
        await closePreviewHost(env.h);
    }
});

test('QIN-711 R1：deferRegistryPreviewThumb 真实执行命中热集合时直出真实 URL 且跳过排队', async () => {
    const placeholder = 'data:image/svg+xml,%3Csvg xmlns=%22http://www.w3.org/2000/svg%22 width=%221%22 height=%221%22/%3E';
    const makeImgNode = (attrs) => {
        const map = new Map(Object.entries(attrs));
        return {
            getAttribute: k => map.get(k) ?? null,
            setAttribute: (k, v) => { map.set(k, String(v)); },
            hasAttribute: k => map.has(k),
            removeAttribute: k => { map.delete(k); },
            dataset: {},
            _attrs: map,
        };
    };
    let lastImages = [];
    const fakeDocument = {
        createElement(tag) {
            assert.equal(tag, 'template');
            const holder = {
                _html: '',
                content: null,
                set innerHTML(html) {
                    this._html = html;
                    const matches = [...html.matchAll(/<img\b([^>]*)>/gi)];
                    lastImages = matches.map(m => {
                        const attrs = {};
                        for (const attr of m[1].matchAll(/([a-zA-Z0-9_-]+)="([^"]*)"/g)) attrs[attr[1]] = attr[2];
                        return makeImgNode(attrs);
                    });
                },
                get innerHTML() {
                    return lastImages.map(img => `<img ${[...img._attrs.entries()].map(([k, v]) => `${k}="${v}"`).join(' ')}>`).join('');
                },
                querySelectorAll: () => lastImages,
            };
            holder.content = holder;
            return holder;
        },
    };
    const env = await openPreviewHost();
    try {
    (await env.h.get('registryPreviewWarmUrls')).clear();
    env.h.patchGlobal('document', fakeDocument);
    const setup = {
        deferRegistryPreviewThumb: await env.h.get('deferRegistryPreviewThumb'),
        rememberRegistryPreviewWarmUrl: await env.h.get('rememberRegistryPreviewWarmUrl'),
    };

    const url = '/api/media-preview?w=256&rv=1&asset_id=a1&v=1.2.3&fallback=webp';
    setup.deferRegistryPreviewThumb(`<img src="${url}" alt="a.png" data-preview-fallback="PNG">`);
    assert.equal(lastImages[0].getAttribute('src'), placeholder);
    assert.equal(lastImages[0].getAttribute('data-registry-preview-src'), url);
    assert.equal(lastImages[0].getAttribute('data-registry-preview-loaded'), 'false');

    setup.rememberRegistryPreviewWarmUrl(url);
    const warmMarkup = setup.deferRegistryPreviewThumb(`<img src="${url}" alt="a.png" data-preview-fallback="PNG">`);
    assert.equal(lastImages[0].getAttribute('src'), url, '命中热集合必须保持真实 URL');
    assert.equal(lastImages[0].hasAttribute('data-registry-preview-src'), false, '命中热集合不得再进入延迟队列');
    assert.equal(lastImages[0].getAttribute('data-registry-preview-loaded'), 'true');
    assert.equal(lastImages[0].getAttribute('data-preview-ready'), 'true');
    assert.equal(lastImages[0].hasAttribute('aria-busy'), false);
    assert.match(warmMarkup, new RegExp(url.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')));
    } finally {
        await closePreviewHost(env.h);
    }
});

test('QIN-711 R1：GWAssetSessionLifecycle 失效与主体变更均清空热集合', async () => {
    const assetId = 'qin711-life-1';
    const asset = {
        id: assetId, asset_id: assetId, name: 'life.png', kind: 'image', media_type: 'image',
        mime_type: 'image/png', category: 'image', status: 'active', is_remote: false,
        storage_root_id: 'root1', stored_name: 'life.png', url: `/api/asset-registry/assets/${assetId}/media`,
        display_path: 'life.png', width: 512, height: 512, size_bytes: 1024, version: 1,
        updated_at: '2026-12-14T00:00:00Z', root_availability: 'available', metadata: {width: 512, height: 512},
    };
    let currentPrincipal = 'user-a';
    let sessionStatus = 200;
    const host = installHost({
        embedded: true, theme: 'dark', boards: MOUNTED_BOARD,
        fetchImpl: (url) => {
            const parsed = new URL(String(url), 'http://gods-workbench.test');
            if (parsed.pathname.endsWith('/api/auth/session')) {
                if (sessionStatus !== 200) return Promise.resolve(new Response('{"detail":{"code":"UNAUTHORIZED"}}', {status: sessionStatus}));
                return Promise.resolve(new Response(JSON.stringify({authenticated: true, principal: currentPrincipal, user: {username: currentPrincipal}}), {status: 200, headers: {'Content-Type': 'application/json'}}));
            }
            if (parsed.pathname.endsWith('/api/storage-settings')) {
                return Promise.resolve(new Response(JSON.stringify({revision: 1, allowed_roots: []}), {status: 200, headers: {'Content-Type': 'application/json'}}));
            }
            if (parsed.pathname.endsWith('/api/asset-registry/assets')) {
                return Promise.resolve(new Response(JSON.stringify({total: 1, items: [asset], limit: 1500, offset: 0, has_more: false, total_known: true}), {status: 200, headers: {'Content-Type': 'application/json'}}));
            }
            if (parsed.pathname.endsWith('/api/asset-registry/status')) {
                return Promise.resolve(new Response(JSON.stringify({ready: true, revision: 1, overview: {roots: [], features: []}}), {status: 200, headers: {'Content-Type': 'application/json'}}));
            }
            return Promise.resolve(new Response(JSON.stringify({items: [], structures: [], kinds: [], roots: [], folders: [], indexed_folders: [], projects: [], presets: []}), {status: 200, headers: {'Content-Type': 'application/json'}}));
        },
    });
    const prevCss = Object.getOwnPropertyDescriptor(globalThis, 'CSS');
    if (!globalThis.CSS) globalThis.CSS = {escape: v => String(v).replace(/[^a-zA-Z0-9_-]/g, '\\$&')};
    const proto = Object.getPrototypeOf(host.document.body);
    const prevInnerHTML = Object.getOwnPropertyDescriptor(proto, 'innerHTML');
    const prevSrc = Object.getOwnPropertyDescriptor(proto, 'src');
    const prevCurrentSrc = Object.getOwnPropertyDescriptor(proto, 'currentSrc');
    const prevIsConnected = Object.getOwnPropertyDescriptor(proto, 'isConnected');
    const prevQsa = Object.getOwnPropertyDescriptor(proto, 'querySelectorAll');
    Object.defineProperty(proto, 'innerHTML', {configurable: true, get: prevInnerHTML.get, set(v) {
        this.childNodes.forEach(n => { n.parentNode = null; });
        prevInnerHTML.set.call(this, v);
    }});
    Object.defineProperty(proto, 'src', {configurable: true, get() { return this.getAttribute('src') || ''; }, set(v) { this.setAttribute('src', String(v)); }});
    Object.defineProperty(proto, 'currentSrc', {configurable: true, get() { return this.src; }});
    Object.defineProperty(proto, 'isConnected', {configurable: true, get() { let n = this; while (n) { if (n === host.document.documentElement) return true; n = n.parentNode; } return false; }});
    proto.querySelectorAll = function(selector) {
        const m = String(selector).match(/^:scope\s*>\s*(.+)$/);
        if (m) return this.children.filter(node => node.matches(m[1]));
        return prevQsa.value.call(this, selector);
    };

    const tree = makeProductTree();
    try {
        const main = await loadProduct(tree);
        main.openDeferredDomainGate();
        await main.gwLoadNow('organize');
        await wait(60);
        main.setActiveTab('registry');
        main.setRegistryLoading(false);
        main.setRegistryAssets([asset]);
        main.render();
        const scroll = host.root.querySelector('.registry-assets-scroll');
        if (scroll) { scroll.clientWidth = 900; scroll.clientHeight = 600; }
        await wait(40);
        const img = host.root.querySelector('[data-registry-card] img');
        assert.ok(img);
        img.complete = true; img.naturalWidth = 256; img.naturalHeight = 256;
        img.dispatchEvent({type: 'load', target: img});
        await wait(10);

        // 切回重绘：热集合命中，跳过占位直出真实 URL
        main.render();
        const warmImg = host.root.querySelector('[data-registry-card] img');
        assert.equal(warmImg.hasAttribute('data-registry-preview-src'), false, '热集合命中时再渲染应跳过延迟队列');
        assert.equal(warmImg.getAttribute('data-registry-preview-loaded'), 'true');

        // 情况 A：GWAssetSessionLifecycle 会话失效（401）清空热集合
        await globalThis.GWAssetSessionLifecycle.suspend();
        sessionStatus = 401;
        assert.equal(await globalThis.GWAssetSessionLifecycle.resume(), false);
        main.render();
        const afterInvalidImg = host.root.querySelector('[data-registry-card] img');
        assert.equal(afterInvalidImg.hasAttribute('data-registry-preview-src'), true, '会话失效后必须清空热集合，不再直出');

        // 重新预热
        sessionStatus = 200;
        if (scroll) { scroll.clientWidth = 900; scroll.clientHeight = 600; }
        await wait(40);
        const rewarmImg = host.root.querySelector('[data-registry-card] img');
        rewarmImg.complete = true; rewarmImg.naturalWidth = 256; rewarmImg.naturalHeight = 256;
        rewarmImg.dispatchEvent({type: 'load', target: rewarmImg});
        await wait(10);

        // 情况 B：validateCachedRegistryAssets 检测到主体变更清空热集合
        await main.refreshRegistryAssets({reuseCache: false});
        currentPrincipal = 'user-b';
        await main.refreshRegistryAssets({reuseCache: true});
        const afterPrincipalImg = host.root.querySelector('[data-registry-card] img');
        assert.equal(afterPrincipalImg.hasAttribute('data-registry-preview-src'), true, '主体变更后必须清空热集合');
    } finally {
        await wait(80);
        dropTree(tree);
        Object.defineProperty(proto, 'innerHTML', prevInnerHTML);
        Object.defineProperty(proto, 'querySelectorAll', prevQsa);
        if (prevSrc) Object.defineProperty(proto, 'src', prevSrc); else delete proto.src;
        if (prevCurrentSrc) Object.defineProperty(proto, 'currentSrc', prevCurrentSrc); else delete proto.currentSrc;
        if (prevIsConnected) Object.defineProperty(proto, 'isConnected', prevIsConnected); else delete proto.isConnected;
        if (prevCss) Object.defineProperty(globalThis, 'CSS', prevCss); else delete globalThis.CSS;
    }
});

test('QIN-711 R1：JXL 探测写 sessionStorage、已有值跳过探针，loadRegistryBootstrap 以真实计时器与 Promise.race 等待且不死等', async () => {
    const makeStore = (init = {}) => {
        const map = new Map(Object.entries(init));
        return { getItem: k => map.get(k) ?? null, setItem: (k, v) => { map.set(k, String(v)); } };
    };
    const jsonResponse = data => ({
        ok: true, status: 200, headers: {get: () => 'application/json'},
        json: async () => data, text: async () => JSON.stringify(data),
    });
    const buildJxl = async (store, imageDelayMs = 15, neverSettle = false) => {
        let probeCount = 0;
        class FakeImage {
            constructor() { probeCount += 1; }
            set src(_v) {
                if (neverSettle) return;
                setTimeout(() => { this.onerror?.(); }, imageDelayMs);
            }
        }
        const h = await openAssetModuleHost({
            fetchImpl: async (url) => {
                const u = String(url);
                if (u.includes('/api/asset-registry/assets')) return jsonResponse({items: [{id: 'a1', kind: 'image'}], total: 1, has_more: false});
                if (u.includes('/api/asset-registry/facets')) return jsonResponse({kinds: [], categories: [], tags: [], collections: [], roots: []});
                if (u.includes('presets')) return jsonResponse({presets: []});
                if (u.includes('projects')) return jsonResponse({projects: []});
                if (u.includes('/auth')) return jsonResponse({principal: {role: 'admin', local_mode: true}});
                return jsonResponse({});
            },
        });
        h.patchGlobal('sessionStorage', store);
        h.patchGlobal('Image', FakeImage);
        (await h.get('setClientJxlSupport'))(null);
        const rsgNs = await h.importRel('registry-state-group.js');
        return {
            h,
            api: {
                detectJxlSupport: await h.get('detectJxlSupport'),
                applyClientJxlFallbackParam: await h.get('applyClientJxlFallbackParam'),
                startRegistryJxlProbeWait: await h.get('startRegistryJxlProbeWait'),
                awaitRegistryBootstrapAssets: await h.get('awaitRegistryBootstrapAssets'),
                getClientJxlSupport: () => rsgNs.clientJxlSupport,
            },
            getProbeCount: () => probeCount,
        };
    };

    // 1. 首次探测写入 sessionStorage
    const store1 = makeStore();
    const env1 = await buildJxl(store1, 10, false);
    try {
        assert.equal(await env1.api.detectJxlSupport(), false);
        assert.equal(env1.getProbeCount(), 1);
        assert.equal(store1.getItem('gw.client_jxl_support.v1'), '0');
    } finally {
        await closePreviewHost(env1.h);
    }

    // 2. 已有 sessionStorage 值时不再新建 Image 探针，直接决定 fallback=webp
    const store2 = makeStore({'gw.client_jxl_support.v1': '0'});
    const env2 = await buildJxl(store2, 10, false);
    try {
        assert.equal(await env2.api.detectJxlSupport(), false);
        assert.equal(env2.getProbeCount(), 0, '命中 sessionStorage 缓存时不得再次创建探测 Image');
        const params = new URLSearchParams();
        env2.api.applyClientJxlFallbackParam(params);
        assert.equal(params.get('fallback'), 'webp');
    } finally {
        await closePreviewHost(env2.h);
    }

    const runBootstrapReal = async env => {
        const {h, api} = env;
        (await h.get('setActiveTabValue'))('registry');
        (await h.get('setRegistryKind'))('');
        (await h.get('setRegistryQueryValue'))('');
        await h.domainApi('settings');
        await h.domainApi('preview');
        await h.domainApi('organize');
        const proto = Object.getPrototypeOf(h.root);
        const prev = Object.getOwnPropertyDescriptor(proto, 'innerHTML');
        let renders = 0;
        let supportAtFirstRender = 'NONE';
        Object.defineProperty(proto, 'innerHTML', { configurable: true, get: prev.get, set(v) {
            renders += 1;
            if (supportAtFirstRender === 'NONE') supportAtFirstRender = api.getClientJxlSupport();
            return prev.set.call(this, v);
        }});
        try {
            const begin = await h.get('beginRegistryBootstrapRequest');
            const reqId = begin();
            const t0 = Date.now();
            const loadBootstrap = await h.get('loadRegistryBootstrap');
            await loadBootstrap(reqId);
            const elapsed = Date.now() - t0;
            return {renders, renderSupportAtCall: supportAtFirstRender === 'NONE' ? null : supportAtFirstRender, elapsed};
        } finally {
            Object.defineProperty(proto, 'innerHTML', prev);
        }
    };

    // 3. loadRegistryBootstrap（真实计时器 + 真实 Promise.race）等待 18ms 探测完成后再 render
    const store3 = makeStore();
    const env3 = await buildJxl(store3, 18, false);
    let renderSupportAtCall = null;
    try {
        renderSupportAtCall = (await runBootstrapReal(env3)).renderSupportAtCall;
        assert.equal(renderSupportAtCall, false, 'loadRegistryBootstrap 应等待 JXL 探测完成后再触发首屏 render()');
    } finally {
        await closePreviewHost(env3.h);
    }

    // 4. 探测卡死时，真实 40ms Promise.race 超时不死等，仍能落入 render()
    const store4 = makeStore();
    const env4 = await buildJxl(store4, 0, true);
    try {
        const t0 = Date.now();
        const res = await runBootstrapReal(env4);
        const renderedOnTimeout = res.renders > 0;
        assert.equal(renderedOnTimeout, true, 'JXL 探测超时时 Promise.race 必须放行首屏 render()');
        assert.ok(Math.max(res.elapsed, Date.now() - t0) >= 30, '必须走真实 40ms 计时器等待');
    } finally {
        await closePreviewHost(env4.h);
    }
});
