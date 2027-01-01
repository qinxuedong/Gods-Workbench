/**
 * QIN-635：安装包 JXL 缩略图兼容、扩展名准入、回退重试与慢请求超时守卫。
 */
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { findJsFunctionEnd, openAssetModuleHost } from './asset-view-harness.mjs';

const ASSET_MANAGER = [
    '../../web/js/modules/asset-manager/preview.js',
    '../../web/js/modules/asset-manager/preview-audio.js',
    '../../web/js/modules/asset-manager/preview-batch-jobs.js',
    '../../web/js/modules/asset-manager/preview-comfy.js',
    '../../web/js/modules/asset-manager/preview-document-render.js',
    '../../web/js/modules/asset-manager/preview-document.js',
    '../../web/js/modules/asset-manager/preview-events-actions.js',
    '../../web/js/modules/asset-manager/preview-events-render.js',
    '../../web/js/modules/asset-manager/preview-events.js',
    '../../web/js/modules/asset-manager/preview-image-editor-render.js',
    '../../web/js/modules/asset-manager/preview-image-editor.js',
    '../../web/js/modules/asset-manager/preview-image.js',
    '../../web/js/modules/asset-manager/preview-inspector-actions.js',
    '../../web/js/modules/asset-manager/preview-inspector-controls.js',
    '../../web/js/modules/asset-manager/preview-inspector-render.js',
    '../../web/js/modules/asset-manager/preview-inspector.js',
    '../../web/js/modules/asset-manager/preview-lightbox.js',
    '../../web/js/modules/asset-manager/preview-state.js',
    '../../web/js/modules/asset-manager/preview-video-actions.js',
    '../../web/js/modules/asset-manager/preview-video-render.js',
    '../../web/js/modules/asset-manager/preview-video-storyboard-render.js',
    '../../web/js/modules/asset-manager/preview-video-storyboard.js',
    '../../web/js/modules/asset-manager/preview-video.js',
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
const PREVIEW_JS = [
    '../../web/js/modules/asset-manager/preview.js',
    '../../web/js/modules/asset-manager/preview-audio.js',
    '../../web/js/modules/asset-manager/preview-batch-jobs.js',
    '../../web/js/modules/asset-manager/preview-comfy.js',
    '../../web/js/modules/asset-manager/preview-document-render.js',
    '../../web/js/modules/asset-manager/preview-document.js',
    '../../web/js/modules/asset-manager/preview-events-actions.js',
    '../../web/js/modules/asset-manager/preview-events-render.js',
    '../../web/js/modules/asset-manager/preview-events.js',
    '../../web/js/modules/asset-manager/preview-image-editor-render.js',
    '../../web/js/modules/asset-manager/preview-image-editor.js',
    '../../web/js/modules/asset-manager/preview-image.js',
    '../../web/js/modules/asset-manager/preview-inspector-actions.js',
    '../../web/js/modules/asset-manager/preview-inspector-controls.js',
    '../../web/js/modules/asset-manager/preview-inspector-render.js',
    '../../web/js/modules/asset-manager/preview-inspector.js',
    '../../web/js/modules/asset-manager/preview-lightbox.js',
    '../../web/js/modules/asset-manager/preview-state.js',
    '../../web/js/modules/asset-manager/preview-video-actions.js',
    '../../web/js/modules/asset-manager/preview-video-render.js',
    '../../web/js/modules/asset-manager/preview-video-storyboard-render.js',
    '../../web/js/modules/asset-manager/preview-video-storyboard.js',
    '../../web/js/modules/asset-manager/preview-video.js',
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
].map((rel) => readFileSync(new URL(rel, import.meta.url), 'utf8')).join('\n');

function functionBody(source, name) {
  const start = source.indexOf(`function ${name}(`);
  assert.ok(start > 0, `未找到函数 ${name}`);
  const end = start > 0 ? findJsFunctionEnd(source, start) : -1;
  return source.slice(start, end > start ? end : undefined);
}

test('QIN-635：.jxl 纳入缩略图代理准入且不纳入浏览器直通集，preview.js 统一走 assetPreviewUrl', () => {
  assert.match(ASSET_MANAGER, /ASSET_IMAGE_PREVIEW_EXTENSIONS = new Set\(\[[^\]]*'jxl'/);
  assert.match(ASSET_MANAGER, /ASSET_PREVIEW_EXTENSIONS = new Set\(\[[^\]]*'jxl'/);
  assert.match(ASSET_MANAGER, /LOCAL_MEDIA_EXTS = \/\\\.\([^\n]*\|jxl\|/);
  const browserPreviewMatch = ASSET_MANAGER.match(/const ASSET_BROWSER_PREVIEW_EXTENSIONS = new Set\(\[([^\]]*)\]\);/);
  assert.ok(browserPreviewMatch);
  assert.doesNotMatch(browserPreviewMatch[1], /'jxl'/);
  assert.doesNotMatch(PREVIEW_JS, /`\/api\/media-preview\?w=220/);
  assert.match(PREVIEW_JS, /assetPreviewUrl\(item\.url \|\| url, 220, item\)/);
  assert.match(PREVIEW_JS, /class="asset-lightbox-image"[^>]*data-preview-fallback=/);
});

test('QIN-635：能力探测不支持 JXL 时 assetPreviewUrl 附带 fallback=webp，withPreviewFallbackUrl 幂等', async () => {
  const h = await openAssetModuleHost();
  try {
    const rsg = await h.importRel('registry-state-group.js');
    rsg.setClientJxlSupport(false);
    const assetPreviewUrl = await h.get('assetPreviewUrl');
    const withPreviewFallbackUrl = await h.get('withPreviewFallbackUrl');
    const jxlUrl = assetPreviewUrl('/api/asset-registry/assets/a1/media', 256, {
      id: 'a1',
      name: 'photo.jxl',
      storage_root_id: 'root1',
      updated_at: 100,
    });
    assert.match(jxlUrl, /^\/api\/media-preview\?/);
    assert.match(jxlUrl, /fallback=webp/);
    assert.equal(withPreviewFallbackUrl('/api/media-preview?w=256&asset_id=a1'), '/api/media-preview?w=256&asset_id=a1&fallback=webp');
    assert.equal(withPreviewFallbackUrl('/api/media-preview?w=256&fallback=webp'), '');
  } finally {
    h.dispose();
  }
});
test('QIN-635 DoD 慢档 9s/20s 与代际取消：超过 8s 触发回退与可见失败，切目录取消不写入新视图', async () => {
  const timers = new Map();
  let nextTimerId = 1;
  const fakeSetTimeout = (fn, ms) => {
    const id = nextTimerId++;
    timers.set(id, { fn, ms });
    return id;
  };
  const fakeClearTimeout = (id) => {
    timers.delete(id);
  };

  const h = await openAssetModuleHost();
  try {
    h.patchGlobal('setTimeout', fakeSetTimeout);
    h.patchGlobal('clearTimeout', fakeClearTimeout);
    h.patchGlobal('requestAnimationFrame', () => 1);
    h.patchGlobal('cancelAnimationFrame', () => {});
    (await h.get('setRegistryPreviewScheduleRevision'))(1);
    const attachRegistryPreviewWatchdog = await h.get('attachRegistryPreviewWatchdog');
    const disconnectRegistryPreviewScheduling = await h.get('disconnectRegistryPreviewScheduling');

    let replacedWith = null;
    const img = {
      isConnected: true,
      complete: false,
      naturalWidth: 0,
      dataset: { previewFallback: 'JXL' },
      attrs: { src: '/api/media-preview?w=256&asset_id=a1' },
      _src: '/api/media-preview?w=256&asset_id=a1',
      get src() { return this._src; },
      set src(v) { this._src = v; this.attrs.src = v; },
      getAttribute(k) { return this.attrs[k] || ''; },
      setAttribute(k, v) { this.attrs[k] = v; },
      removeAttribute(k) { delete this.attrs[k]; },
      addEventListener() {},
      replaceWith(node) { replacedWith = node; },
    };

    attachRegistryPreviewWatchdog(img, 1);
    // 3 秒内：尚未超时，保持 aria-busy=true 占位状态，未提前标就绪。
    assert.equal(img.attrs['aria-busy'], 'true');
    assert.notEqual(img.dataset.previewReady, 'true');
    assert.equal(timers.size, 1);

    // 超过 8 秒（模拟 9s）：首次触发 8000ms 看门狗，自动切换 fallback=webp 重试。
    const firstTimer = [...timers.values()][0];
    assert.equal(firstTimer.ms, 8000);
    timers.clear();
    firstTimer.fn();
    assert.equal(img.dataset.jxlFallbackAttempted, '1');
    assert.match(img.src, /fallback=webp/);
    assert.equal(replacedWith, null);

    // 再次超过 8 秒（模拟总计 20s 仍无响应）：触发可见失败占位，绝不无限转圈。
    const secondTimer = [...timers.values()][0];
    timers.clear();
    secondTimer.fn();
    assert.equal(img.dataset.registryPreviewFailed, 'true');
    assert.ok(replacedWith && replacedWith.className.includes('preview-unavailable'));

    // 代际取消：切目录后清理所有在途定时器，旧回调不生效。
    const staleImg = { ...img, attrs: { src: '/api/media-preview?w=256&asset_id=old' }, _src: '/api/media-preview?w=256&asset_id=old', dataset: { previewFallback: 'JXL' } };
    attachRegistryPreviewWatchdog(staleImg, 1);
    assert.equal(timers.size, 1);
    disconnectRegistryPreviewScheduling();
    assert.equal(timers.size, 0);
  } finally {
    h.dispose();
  }
});
test('QIN-701：仅已登记离线素材缩略图经队列转为缓存限定 URL', () => {
    const derive = new Function(functionBody(ASSET_MANAGER, 'registryDeferredPreviewSource')
        + '\nreturn registryDeferredPreviewSource;')();
    const node = (src, offline, online=false) => ({
        getAttribute: () => src,
        hasAttribute: name => (offline && name === 'data-registry-cache-only') || (online && name === 'data-registry-cache-first'),
    });
    const direct = '/api/media-preview?w=256&asset_id=clip&v=fp';
    assert.equal(derive(node(direct, true)), direct + '&cache_only=1');
    assert.equal(derive(node(direct, false)), direct);
    assert.equal(derive(node(direct, false, true)), direct + '&cache_only=1');
    const unversioned = '/api/media-preview?w=256&asset_id=clip';
    assert.equal(derive(node(unversioned, false, true)), unversioned);
    const legacy = '/api/media-preview?w=256&url=legacy';
    assert.equal(derive(node(legacy, true)), legacy);
    assert.equal(derive(node('/some-image.svg', true)), '/some-image.svg');
    assert.match(functionBody(ASSET_MANAGER, 'assetThumb'), /root_availability === 'offline'/);
    assert.match(functionBody(ASSET_MANAGER, 'deferRegistryPreviewThumb'), /registryDeferredPreviewSource\(image\)/);
});

test('QIN-701：离线视频缓存未命中不发无效的 WebP 重试，图片仍可回退', () => {
    const fallback = new Function(functionBody(ASSET_MANAGER, 'withPreviewFallbackUrl')
        + '\nreturn withPreviewFallbackUrl;')();
    const url = '/api/media-preview?asset_id=clip&cache_only=1';
    const poster = {classList:{contains: name => name === 'asset-video-poster'}};
    assert.equal(fallback(url, poster), '');
    assert.equal(fallback(url), url + '&fallback=webp');
});

test('QIN-711：在线图片不加 cache_only 预探测，离线资产与在线视频保持各自策略', async () => {
    const thumbFn = functionBody(ASSET_MANAGER, 'assetThumb');
    const policyFn = functionBody(ASSET_MANAGER, 'registryAssetPreviewPolicyAttr');
    assert.match(policyFn, /item\.root_availability === 'available' && kind === 'video'/);
    assert.ok(thumbFn.startsWith('function assetThumb('));
    const h = await openAssetModuleHost();
    try {
        const rsg = await h.importRel('registry-state-group.js');
        rsg.setClientJxlSupport(false);
        const assetThumb = await h.get('assetThumb');
        const onlineImg = assetThumb({ id: 'img1', name: 'a.png', kind: 'image', url: '/api/asset-registry/assets/img1/media', root_availability: 'available' });
        assert.doesNotMatch(onlineImg, /data-registry-cache-first/, '在线图片不得先发 cache_only=1 404 往返');
        assert.doesNotMatch(onlineImg, /data-registry-cache-only/);
        const offlineImg = assetThumb({ id: 'img2', name: 'b.png', kind: 'image', url: '/api/asset-registry/assets/img2/media', root_availability: 'offline' });
        assert.match(offlineImg, /data-registry-cache-only/, '离线图片仍保留 cache_only=1 策略');
        const onlineVideo = assetThumb({ id: 'vid1', name: 'c.mp4', kind: 'video', url: '/api/asset-registry/assets/vid1/media', root_availability: 'available' });
        assert.match(onlineVideo, /data-registry-cache-first/, '在线视频仍可先探缓存避免慢抽帧阻塞');
    } finally {
        h.dispose();
    }
});
test('QIN-711 S1：透明占位图 load 不得误清看门狗或标记 previewReady', () => {
    const timers = new Map();
    let nextTimerId = 1;
    const cleared = [];
    const placeholder = 'data:image/svg+xml,%3Csvg xmlns=%22http://www.w3.org/2000/svg%22 width=%221%22 height=%221%22/%3E';
    const factory = new Function('setTimeout', 'clearTimeout', `
        const REGISTRY_PREVIEW_PLACEHOLDER = ${JSON.stringify(placeholder)};
        const REGISTRY_PREVIEW_TIMEOUT_MS = 8000;
        const registryPreviewWatchdogs = new Map();
        let registryPreviewScheduleRevision = 1;
        const withPreviewFallbackUrl = () => '';
        const replaceImageWithPreviewUnavailable = () => {};
        ${functionBody(ASSET_MANAGER, 'clearRegistryPreviewWatchdog')}
        ${functionBody(ASSET_MANAGER, 'attachRegistryPreviewWatchdog')}
        return { attachRegistryPreviewWatchdog, registryPreviewWatchdogs };
    `);
    const { attachRegistryPreviewWatchdog, registryPreviewWatchdogs } = factory(
        (fn, ms) => { const id = nextTimerId++; timers.set(id, { fn, ms }); return id; },
        (id) => { cleared.push(id); timers.delete(id); }
    );
    const listeners = new Map();
    const img = {
        isConnected: true, complete: false, naturalWidth: 0,
        attrs: { src: '/api/media-preview?w=256&asset_id=a1' },
        dataset: {},
        getAttribute(name) { return this.attrs[name] || ''; },
        setAttribute(name, value) { this.attrs[name] = String(value); },
        removeAttribute(name) { delete this.attrs[name]; },
        addEventListener(type, fn) { listeners.set(type, fn); },
    };
    attachRegistryPreviewWatchdog(img, 1);
    assert.equal(registryPreviewWatchdogs.size, 1);
    const loadListener = listeners.get('load');
    assert.ok(loadListener);

    // 模拟冷重试把 src 设为透明占位图后触发的占位 load：不得清看门狗或标 previewReady
    img.attrs.src = placeholder;
    loadListener();
    assert.equal(registryPreviewWatchdogs.size, 1, '占位图 load 不得提前清掉看门狗');
    assert.equal(img.dataset.previewReady, undefined);
    assert.equal(cleared.length, 0);

    // 真实缩略图 load 完成：清掉看门狗并标 previewReady
    img.attrs.src = '/api/media-preview?w=256&asset_id=a1';
    loadListener();
    assert.equal(registryPreviewWatchdogs.size, 0, '真实缩略图 load 后应清掉看门狗');
    assert.equal(img.dataset.previewReady, 'true');
});
