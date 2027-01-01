/**
 * QIN-513：缩略图格式设置控件、即时保存与 API 契约。
 * QIN-782：缩略图格式默认项改为 WebP（默认选择、文案与兜底口径）。
 *
 * 【QIN-782 R1 M2】行为断言通过真实产品模块宿主
 * `createAssetViewHost()`（原生 import 整个 `web/js`）驱动资产设置弹层、
 * 真实 DOM 单选项与真实 change 事件链路；静态正则仅保留作契约锚点，不计为行为证据。
 */
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { createAssetViewHost, wait } from './asset-view-harness.mjs';

const ASSET_MANAGER = [        '../../web/js/modules/asset-manager/registry-events-folder.js', '../../web/js/modules/asset-manager/registry-filters.js', '../../web/js/modules/asset-manager/registry-remote-actions.js',
        '../../web/js/modules/asset-manager/registry-tree-query.js', '../../web/js/modules/asset-manager/registry-state-group.js', '../../web/js/modules/asset-manager/registry-tree-structure.js',
        '../../web/js/modules/asset-manager/registry-filters-folder.js', '../../web/js/modules/asset-manager/registry-filters-source.js', '../../web/js/modules/asset-manager/registry-events-click.js',
        '../../web/js/modules/asset-manager/registry-filters-font.js', '../../web/js/modules/asset-manager/registry-grid-board.js', '../../web/js/modules/asset-manager/registry-tree-tree.js',
        '../../web/js/modules/asset-manager/registry-state.js', '../../web/js/modules/asset-manager/registry-filters-board.js', '../../web/js/modules/asset-manager/registry-filters-detail.js',
        '../../web/js/modules/asset-manager/registry-filters-filter.js', '../../web/js/modules/asset-manager/registry-filters-list.js', '../../web/js/modules/asset-manager/registry-filters-preview.js',
        '../../web/js/modules/asset-manager/registry-filters-tree.js', '../../web/js/modules/asset-manager/registry-grid-folder.js', '../../web/js/modules/asset-manager/registry-helpers.js',
        '../../web/js/modules/asset-manager/registry-directory-settings.js', '../../web/js/modules/asset-manager/registry-render.js', '../../web/js/modules/asset-manager/registry-grid-structure.js',
        '../../web/js/modules/asset-manager/registry-selection.js', '../../web/js/modules/asset-manager/registry-session.js', '../../web/js/modules/asset-manager/registry-events-selection.js',
        '../../web/js/modules/asset-manager/registry-grid-tree.js', '../../web/js/modules/asset-manager/registry-events-source.js', '../../web/js/modules/asset-manager/registry-events-tag.js',
        '../../web/js/modules/asset-manager/detail-drawer.js', '../../web/js/modules/asset-manager/registry-tree-board.js', '../../web/js/modules/asset-manager/registry-filters-group.js',
        '../../web/js/modules/asset-manager/registry-filters-structure.js', '../../web/js/modules/asset-manager/registry-grid-group.js', '../../web/js/modules/asset-manager/registry-grid-query.js',
        '../../web/js/modules/asset-manager/registry-grid.js', '../../web/js/modules/asset-manager/registry-selection-board.js', '../../web/js/modules/asset-manager/registry-tree.js',
        '../../web/js/modules/asset-manager/registry-filters-query.js', '../../web/js/modules/asset-manager/registry-filters-virtual.js', '../../web/js/modules/asset-manager/registry-filters-rack.js',
        '../../web/js/modules/asset-manager/registry-index-jobs.js', '../../web/js/modules/asset-manager/registry-structure-menu.js', '../../web/js/modules/asset-manager/registry-tree-group.js',
        '../../web/js/modules/asset-manager/registry-filters-facet.js', '../../web/js/modules/asset-manager/domain-gate.js', '../../web/js/modules/asset-manager/registry-events-board.js',
        '../../web/js/modules/asset-manager/registry-filters-version.js', '../../web/js/modules/asset-manager/registry-grid-source.js', '../../web/js/modules/asset-manager/registry-tree-folder.js',
        '../../web/js/modules/asset-manager/registry-events-query.js', '../../web/js/modules/asset-manager/registry-selection-group.js', '../../web/js/modules/asset-manager/registry-events-preview.js',
        '../../web/js/modules/asset-manager/registry-events.js', '../../web/js/modules/asset-manager/registry-events-structure.js', '../../web/js/modules/asset-manager/settings.js', '../../web/js/modules/asset-manager/settings-data-location.js', '../../web/js/modules/asset-manager/settings-directory-browser.js', '../../web/js/modules/asset-manager/settings-index-jobs-render.js', '../../web/js/modules/asset-manager/settings-index-jobs.js', '../../web/js/modules/asset-manager/settings-preferences.js', '../../web/js/modules/asset-manager/settings-roots-actions.js', '../../web/js/modules/asset-manager/settings-roots-render.js', '../../web/js/modules/asset-manager/settings-roots.js', '../../web/js/modules/asset-manager/settings-state.js', '../../web/js/modules/asset-manager/settings-storage.js', '../../web/js/modules/asset-manager/settings-templates.js', '../../web/js/modules/asset-manager/settings-thumbnails-render.js', '../../web/js/modules/asset-manager/settings-thumbnails.js'].map((rel) => readFileSync(new URL(rel, import.meta.url), 'utf8')).join('\n');
const ASSET_MANAGER_SETTINGS = ['../../web/js/modules/asset-manager/settings.js', '../../web/js/modules/asset-manager/settings-data-location.js', '../../web/js/modules/asset-manager/settings-directory-browser.js', '../../web/js/modules/asset-manager/settings-index-jobs-render.js', '../../web/js/modules/asset-manager/settings-index-jobs.js', '../../web/js/modules/asset-manager/settings-preferences.js', '../../web/js/modules/asset-manager/settings-roots-actions.js', '../../web/js/modules/asset-manager/settings-roots-render.js', '../../web/js/modules/asset-manager/settings-roots.js', '../../web/js/modules/asset-manager/settings-state.js', '../../web/js/modules/asset-manager/settings-storage.js', '../../web/js/modules/asset-manager/settings-templates.js', '../../web/js/modules/asset-manager/settings-thumbnails-render.js', '../../web/js/modules/asset-manager/settings-thumbnails.js'].map((rel) => readFileSync(new URL(rel, import.meta.url), 'utf8')).join('\n');
const ASSET_MANAGER_API = readFileSync(
  new URL('../../web/js/modules/asset-manager/api.js', import.meta.url),
  'utf8'
);
const DIRECTORY_SETTINGS_CSS = readFileSync(
  new URL('../../web/css/pages/directory-settings.css', import.meta.url),
  'utf8'
);

function jsonResponse(data, status = 200) {
  return {
    ok: status >= 200 && status < 300,
    status,
    statusText: status >= 200 && status < 300 ? 'OK' : 'Error',
    headers: { get: () => 'application/json' },
    json: async () => data,
    text: async () => JSON.stringify(data),
  };
}

function createSettingsBackend(initial = {}) {
  const server = {
    snapshot: {
      mode: 'source',
      directory: '',
      cache_folder: 'god-cache',
      width: 256,
      format: 'webp',
      revision: 1,
      ...initial,
    },
    patches: [],
    patchHandler: null,
  };
  server.fetchImpl = async (url, init = {}) => {
    const target = String(url);
    const method = String(init.method || 'GET').toUpperCase();
    if (target.includes('/api/asset-thumbnails/settings')) {
      if (method === 'PATCH') {
        const body = JSON.parse(String(init.body || '{}'));
        server.patches.push(body);
        if (server.patchHandler) return await server.patchHandler(body);
        server.snapshot = {
          ...server.snapshot,
          mode: body.mode || server.snapshot.mode,
          directory: body.directory ?? server.snapshot.directory,
          format: body.format || server.snapshot.format,
          revision: Number(server.snapshot.revision || 1) + 1,
        };
        return jsonResponse({ ...server.snapshot, data_status: 'ok', data_gaps: [] });
      }
      return jsonResponse({ ...server.snapshot, data_status: 'ok', data_gaps: [] });
    }
    if (target.includes('/api/storage-settings')) return jsonResponse({ dirs: {}, revision: 1 });
    if (target.includes('/api/providers')) return jsonResponse({ providers: [] });
    if (target.includes('/api/assets/transcode-jpeg-lossless/scan')) {
      return jsonResponse({
        tool_status: {},
        jpeg_assets: 0,
        pending_count: 0,
        estimated_savings_min_bytes: 0,
        estimated_savings_max_bytes: 0,
      });
    }
    // 其余端点（首屏索引轮询等）与宿主默认一致一律拒绝，避免在测试宿主里拉起常驻定时器。
    return Promise.reject(new Error('QIN-782 测试宿主不提供网络'));
  };
  return server;
}

function installDomCompat(host) {
  // 真实产品代码在打开资产设置时使用 `element.contains()` 与 `instanceof HTMLElement`；
  // 测试宿主 StubNode 未提供这两项，这里只补齐宿主能力，不改动任何产品行为。
  if (!globalThis.HTMLElement) globalThis.HTMLElement = class HTMLElement {};
  const originalCreate = host.document.createElement.bind(host.document);
  host.document.createElement = tag => {
    const node = originalCreate(tag);
    if (typeof node.contains !== 'function') {
      node.contains = candidate => {
        let cursor = candidate || null;
        while (cursor) {
          if (cursor === node) return true;
          cursor = cursor.parentNode || null;
        }
        return false;
      };
    }
    return node;
  };
}

async function disposeHost(host) {
  // 真实产品模块的轮询定时器挂载在 window 上；先等弹层渲染排队的 rAF 回调落完并走产品自带的
  // 生命周期挂起清掉定时器，避免宿主 after() 卸载全局 document 后仍有回调访问 document。
  await wait(20);
  try { await globalThis.window?.GWAssetSessionLifecycle?.suspend?.(); } catch (_) {}
  host.dispose();
}

async function openSettingsHost(backend, hostOptions = {}) {
  const host = await createAssetViewHost({
    tab: null,
    fetchImpl: backend.fetchImpl,
    ...hostOptions,
  });
  installDomCompat(host);
  await host.main.gwCall('settings', 'openStorageSettings', 'ai');
  await wait(20);
  return host;
}

function radioByValue(document, value) {
  return document
    .querySelectorAll('input[name="thumbnailFormat"]')
    .find(input => input.getAttribute('value') === value);
}

function readFormatUi(document) {
  const radios = document.querySelectorAll('input[name="thumbnailFormat"]');
  const jxl = radioByValue(document, 'jxl');
  const webp = radioByValue(document, 'webp');
  return {
    count: radios.length,
    jxl,
    webp,
    jxlChecked: Boolean(jxl?.hasAttribute('checked')),
    webpChecked: Boolean(webp?.hasAttribute('checked')),
    jxlDisabled: Boolean(jxl?.hasAttribute('disabled')),
    webpDisabled: Boolean(webp?.hasAttribute('disabled')),
    jxlLabel: jxl?.closest('label') || null,
    webpLabel: webp?.closest('label') || null,
  };
}

function triggerFormatChange(host, value) {
  const radio = radioByValue(host.document, value);
  assert.ok(radio, `资产设置弹层缺少格式单选项 ${value}`);
  // StubNode 的 value 属性不会从 HTML 属性同步：显式模拟浏览器用户选中该 radio。
  radio.value = value;
  host.document.dispatchEvent({ type: 'change', target: radio });
}

async function waitFor(predicate, { timeout = 8000, interval = 10, label = '条件' } = {}) {
  const deadline = Date.now() + timeout;
  while (Date.now() < deadline) {
    if (predicate()) return;
    await wait(interval);
  }
  assert.ok(predicate(), `等待超时：${label}`);
}

function assertExplicitJxlUi(ui, context) {
  assert.equal(ui.count, 2, `${context} 应渲染两个格式单选项`);
  assert.equal(ui.jxlChecked, true, `${context} JXL 应选中`);
  assert.equal(ui.webpChecked, false, `${context} WebP 不应选中`);
  assert.equal(ui.jxlLabel?.classList.contains('is-active'), true, `${context} JXL 卡片应高亮`);
  assert.equal(ui.webpLabel?.classList.contains('is-active'), false, `${context} WebP 卡片不应高亮`);
}

test('静态契约：默认值、控件文案、API 与样式锚点', () => {
  assert.match(ASSET_MANAGER, /format:'webp', revision:1/);
  assert.match(ASSET_MANAGER, /function renderThumbnailFormatOptions\(\)/);
  assert.match(ASSET_MANAGER, /value="jxl" data-thumbnail-format/);
  assert.match(ASSET_MANAGER, /value="webp" data-thumbnail-format/);
  assert.match(ASSET_MANAGER_SETTINGS, /默认推荐 · 兼容性更广/);
  assert.doesNotMatch(ASSET_MANAGER_SETTINGS, /JXL[\s\S]{0,120}默认推荐/);
  assert.match(ASSET_MANAGER, /data-thumbnail-format/);
  assert.match(ASSET_MANAGER, /gwCall\('settings', 'persistThumbnailStorageSettings', \{format:nextFormat\}\)/);
  assert.match(ASSET_MANAGER, /expected_version:expectedVersion/);
  assert.match(ASSET_MANAGER, /revision:Number\(data\.revision \|\| expectedVersion \+ 1\)/);
  assert.match(ASSET_MANAGER_API, /updateThumbnailSettings\(payload, init = \{\}\)/);
  assert.match(ASSET_MANAGER_API, /request\('\/api\/asset-thumbnails\/settings'/);
  assert.match(DIRECTORY_SETTINGS_CSS, /\.directory-page \.thumbnail-format-options/);
  assert.match(DIRECTORY_SETTINGS_CSS, /\.directory-page \.thumbnail-format-option\.is-active/);
});

test('真实资产设置弹层：落盘缺省 format 时默认选中 WebP、JXL 未选中，默认推荐只在 WebP', async () => {
  const backend = createSettingsBackend();
  delete backend.snapshot.format;
  const host = await openSettingsHost(backend);
  try {
    assert.equal(host.main.thumbnailGeneratorState.format, 'webp');
    const ui = readFormatUi(host.document);
    assert.equal(ui.count, 2, '应渲染 JXL / WebP 两个单选项');
    assert.equal(ui.webpChecked, true, 'WebP 应默认选中');
    assert.equal(ui.jxlChecked, false, 'JXL 不应被选中');
    assert.equal(ui.webpDisabled, false);
    assert.equal(ui.jxlDisabled, false);
    assert.equal(ui.webpLabel?.classList.contains('is-active'), true);
    assert.equal(ui.jxlLabel?.classList.contains('is-active'), false);
    const webpText = ui.webpLabel?.textContent || '';
    const jxlText = ui.jxlLabel?.textContent || '';
    assert.match(webpText, /默认推荐/);
    assert.doesNotMatch(jxlText, /默认推荐/, '默认推荐不得再标注在 JXL 上');
    assert.match(webpText, /兼容性更广/);
    assert.match(jxlText, /体积更小/);
  } finally {
    await disposeHost(host);
  }
});

test('真实资产设置弹层：显式 JXL 保持选中，缺失/非法快照按口径兜底 WebP', async () => {
  const backend = createSettingsBackend({ format: 'jxl', revision: 3 });
  const host = await openSettingsHost(backend);
  try {
    assert.equal(host.main.thumbnailGeneratorState.format, 'jxl');
    let ui = readFormatUi(host.document);
    assertExplicitJxlUi(ui, '显式 JXL 快照');
    assert.match(ui.webpLabel?.textContent || '', /默认推荐/);
    assert.doesNotMatch(ui.jxlLabel?.textContent || '', /默认推荐/);

    // 当前显式 jxl + 快照缺/非法 format：沿用 QIN-513「缺省时保留现值」，保留显式 JXL。
    const afterMissing = await host.main.gwCall(
      'settings',
      'applyThumbnailSettingsSnapshot',
      { revision: 4 },
      {}
    );
    assert.equal(afterMissing.format, 'jxl');
    assert.equal(afterMissing.revision, 4);
    const afterInvalid = await host.main.gwCall(
      'settings',
      'applyThumbnailSettingsSnapshot',
      { format: 'invalid', revision: 5 },
      {}
    );
    assert.equal(afterInvalid.format, 'jxl');
    assert.equal(afterInvalid.revision, 5);
    await host.main.gwCall('settings', 'renderStorageSettingsModal');
    ui = readFormatUi(host.document);
    assertExplicitJxlUi(ui, '显式 JXL 遇到缺省快照');

    // 快照显式切回 webp：渲染随状态刷新。
    const afterWebp = await host.main.gwCall(
      'settings',
      'applyThumbnailSettingsSnapshot',
      { format: 'webp', revision: 6 },
      {}
    );
    assert.equal(afterWebp.format, 'webp');
    await host.main.gwCall('settings', 'renderStorageSettingsModal');
    ui = readFormatUi(host.document);
    assert.equal(ui.webpChecked, true);
    assert.equal(ui.jxlChecked, false);
  } finally {
    await disposeHost(host);
  }

  for (const snapshotFormat of [undefined, 'invalid']) {
    const invalidBackend = createSettingsBackend({ format: snapshotFormat, revision: 2 });
    const invalidHost = await openSettingsHost(invalidBackend);
    try {
      assert.equal(
        invalidHost.main.thumbnailGeneratorState.format,
        'webp',
        `快照 format=${String(snapshotFormat)} 应回落 webp`
      );
      const ui = readFormatUi(invalidHost.document);
      assert.equal(ui.webpChecked, true, `快照 format=${String(snapshotFormat)} 时 WebP 应选中`);
      assert.equal(ui.jxlChecked, false, `快照 format=${String(snapshotFormat)} 时 JXL 不应选中`);
      assert.equal(ui.jxlLabel?.classList.contains('is-active'), false);
    } finally {
      await disposeHost(invalidHost);
    }
  }
});

test('真实事件链路：切到 JXL 即时保存携带 expected_version，保存中禁用且防重入，写后刷新选中态', async () => {
  const backend = createSettingsBackend({ format: 'webp', revision: 1 });
  let releasePatch = null;
  backend.patchHandler = body =>
    new Promise(resolve => {
      releasePatch = () => {
        backend.snapshot = {
          ...backend.snapshot,
          mode: body.mode,
          directory: body.directory,
          format: body.format,
          revision: Number(backend.snapshot.revision || 1) + 1,
        };
        resolve(jsonResponse({ ...backend.snapshot, data_status: 'ok', data_gaps: [] }));
      };
    });
  const host = await openSettingsHost(backend);
  try {
    triggerFormatChange(host, 'jxl');
    await waitFor(() => backend.patches.length === 1, { label: '发出 PATCH' });
    assert.deepEqual(backend.patches[0], {
      mode: 'source',
      directory: '',
      format: 'jxl',
      expected_version: 1,
    });
    assert.equal(host.main.thumbnailGeneratorState.savingFormat, true);
    assert.equal(host.main.thumbnailGeneratorState.format, 'jxl');
    let ui = readFormatUi(host.document);
    assert.equal(ui.jxlDisabled, true, '保存中 JXL 单选应禁用');
    assert.equal(ui.webpDisabled, true, '保存中 WebP 单选应禁用');
    assert.equal(ui.jxlChecked, true, '乐观选中 JXL 与状态一致');
    assert.equal(ui.webpChecked, false);

    // 保存中重复触发 change：必须被 savingFormat 拦截，不产生第二次 PATCH。
    triggerFormatChange(host, 'webp');
    await wait(30);
    assert.equal(backend.patches.length, 1, '保存中重复切换不得重复提交');
    assert.equal(host.main.thumbnailGeneratorState.format, 'jxl');
    assert.equal(host.main.thumbnailGeneratorState.savingFormat, true);

    releasePatch();
    await waitFor(() => host.main.thumbnailGeneratorState.savingFormat === false, {
      label: '首次保存完成',
    });
    assert.equal(host.main.thumbnailGeneratorState.format, 'jxl');
    assert.equal(host.main.thumbnailGeneratorState.revision, 2);
    assert.equal(host.main.thumbnailGeneratorState.error, '');
    ui = readFormatUi(host.document);
    assertExplicitJxlUi(ui, '保存成功后刷新');
    assert.equal(ui.jxlDisabled, false, '保存结束后解除禁用');
    assert.equal(ui.webpDisabled, false);

    // 再切回 WebP：携带递增后的 expected_version=2，写后刷新回默认选中 WebP。
    backend.patchHandler = null;
    triggerFormatChange(host, 'webp');
    await waitFor(() => host.main.thumbnailGeneratorState.savingFormat === false && backend.patches.length === 2, {
      label: '写后刷新切回 WebP',
    });
    assert.deepEqual(backend.patches[1], {
      mode: 'source',
      directory: '',
      format: 'webp',
      expected_version: 2,
    });
    assert.equal(host.main.thumbnailGeneratorState.format, 'webp');
    assert.equal(host.main.thumbnailGeneratorState.revision, 3);
    ui = readFormatUi(host.document);
    assert.equal(ui.webpChecked, true);
    assert.equal(ui.jxlChecked, false);
    assert.equal(ui.jxlDisabled, false);
  } finally {
    await disposeHost(host);
  }
});

test('真实事件链路：保存失败回滚到切换前格式（默认 WebP 与显式 JXL 两向）并展示错误文案', async () => {
  for (const initialFormat of ['webp', 'jxl']) {
    const backend = createSettingsBackend({ format: initialFormat, revision: 4 });
    backend.patchHandler = () =>
      Promise.resolve(
        jsonResponse({ detail: { code: 'INTERNAL_ERROR', message: '保存缩略图格式失败' } }, 500)
      );
    const host = await openSettingsHost(backend);
    try {
      assert.equal(host.main.thumbnailGeneratorState.format, initialFormat);
      const nextFormat = initialFormat === 'webp' ? 'jxl' : 'webp';
      triggerFormatChange(host, nextFormat);
      // 提交瞬间是乐观状态：先切到目标格式并禁用单选。
      assert.equal(host.main.thumbnailGeneratorState.savingFormat, true);
      assert.equal(host.main.thumbnailGeneratorState.format, nextFormat);
      let ui = readFormatUi(host.document);
      assert.equal(ui.jxlDisabled, true);
      assert.equal(ui.webpDisabled, true);

      await waitFor(() => host.main.thumbnailGeneratorState.savingFormat === false, {
        label: `${initialFormat} 失败回滚完成`,
      });
      assert.equal(backend.patches.length, 1);
      assert.equal(host.main.thumbnailGeneratorState.format, initialFormat, '失败后应回滚到切换前格式');
      assert.equal(host.main.thumbnailGeneratorState.revision, 4, '失败不得改动本地版本号');
      assert.equal(host.main.thumbnailGeneratorState.error, '保存缩略图格式失败');
      ui = readFormatUi(host.document);
      if (initialFormat === 'webp') {
        assert.equal(ui.webpChecked, true, '失败回滚后 WebP 重新选中');
        assert.equal(ui.jxlChecked, false);
      } else {
        assertExplicitJxlUi(ui, 'JXL 失败回滚后');
      }
      assert.equal(ui.jxlDisabled, false);
      assert.equal(ui.webpDisabled, false);
      const overlayText = host.document.getElementById('storageSettingsOverlay')?.textContent || '';
      assert.match(overlayText, /保存缩略图格式失败/, '保存失败应在资产设置弹层展示错误文案');
    } finally {
      await disposeHost(host);
    }
  }
});

test('真实慢请求 1500ms / 5000ms：保存中全程禁用、重复切换不提交，返回后刷新选中态', async () => {
  for (const delayMs of [1500, 5000]) {
    const backend = createSettingsBackend({ format: 'webp', revision: 1 });
    backend.patchHandler = body =>
      new Promise(resolve => {
        setTimeout(() => {
          backend.snapshot = {
            ...backend.snapshot,
            mode: body.mode,
            directory: body.directory,
            format: body.format,
            revision: Number(backend.snapshot.revision || 1) + 1,
          };
          resolve(jsonResponse({ ...backend.snapshot, data_status: 'ok', data_gaps: [] }));
        }, delayMs);
      });
    const host = await openSettingsHost(backend);
    try {
      const startedAt = Date.now();
      triggerFormatChange(host, 'jxl');
      assert.equal(host.main.thumbnailGeneratorState.savingFormat, true);
      let ui = readFormatUi(host.document);
      assert.equal(ui.jxlDisabled, true, `${delayMs}ms：请求开始时 JXL 即禁用`);
      assert.equal(ui.webpDisabled, true, `${delayMs}ms：请求开始时 WebP 即禁用`);

      await wait(Math.floor(delayMs / 2));
      assert.equal(host.main.thumbnailGeneratorState.savingFormat, true, `${delayMs}ms：慢请求中途仍保存中`);
      ui = readFormatUi(host.document);
      assert.equal(ui.jxlDisabled, true, `${delayMs}ms：慢请求中途禁用保持`);
      assert.equal(ui.webpDisabled, true, `${delayMs}ms：慢请求中途禁用保持`);

      // 慢请求悬而未决时再次切换：不得重复提交，状态仍保持乐观值。
      triggerFormatChange(host, 'webp');
      await wait(30);
      assert.equal(backend.patches.length, 1, `${delayMs}ms：保存中重复切换不得发第二次 PATCH`);
      assert.equal(host.main.thumbnailGeneratorState.format, 'jxl');
      assert.equal(host.main.thumbnailGeneratorState.savingFormat, true);

      await waitFor(() => host.main.thumbnailGeneratorState.savingFormat === false, {
        timeout: delayMs + 3000,
        label: `${delayMs}ms 慢请求完成`,
      });
      const elapsed = Date.now() - startedAt;
      assert.ok(elapsed >= delayMs - 5, `${delayMs}ms：应在真实延迟后完成，实际 ${elapsed}ms`);
      assert.equal(host.main.thumbnailGeneratorState.format, 'jxl');
      assert.equal(host.main.thumbnailGeneratorState.revision, 2);
      assert.equal(host.main.thumbnailGeneratorState.error, '');
      ui = readFormatUi(host.document);
      assertExplicitJxlUi(ui, `${delayMs}ms 写后刷新`);
      assert.equal(ui.jxlDisabled, false);
      assert.equal(ui.webpDisabled, false);
      assert.deepEqual(backend.patches[0], {
        mode: 'source',
        directory: '',
        format: 'jxl',
        expected_version: 1,
      });
    } finally {
      await disposeHost(host);
    }
  }
});
