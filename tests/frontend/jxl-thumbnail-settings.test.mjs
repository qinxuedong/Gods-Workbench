/**
 * QIN-513：缩略图格式设置控件、即时保存与 API 契约。
 * QIN-782：缩略图格式默认项改为 WebP（默认选择、文案与兜底口径）。
 */
import assert from 'node:assert/strict';
import { readAssetManagerAggregate } from './asset-manager-aggregate.mjs';
import { readFileSync } from 'node:fs';
import test from 'node:test';

const ASSET_MANAGER = readAssetManagerAggregate();
const ASSET_MANAGER_SETTINGS = readFileSync(
  new URL('../../web/js/modules/asset-manager/settings.js', import.meta.url),
  'utf8'
);
const ASSET_MANAGER_API = readFileSync(
  new URL('../../web/js/modules/asset-manager/api.js', import.meta.url),
  'utf8'
);
const DIRECTORY_SETTINGS_CSS = readFileSync(
  new URL('../../web/css/pages/directory-settings.css', import.meta.url),
  'utf8'
);

function sliceBetween(source, startMarker, endMarker) {
  const start = source.indexOf(startMarker);
  const end = source.indexOf(endMarker, start);
  assert.ok(start >= 0 && end > start, `missing slice: ${startMarker} .. ${endMarker}`);
  return source.slice(start, end);
}

function createThumbnailFormatHarness(initialState = {format: 'webp', revision: 1}) {
  const renderSource = sliceBetween(
    ASSET_MANAGER_SETTINGS,
    'function renderThumbnailFormatOptions(){',
    'function renderAssetPreviewSettingsBody(){'
  );
  const snapshotSource = sliceBetween(
    ASSET_MANAGER_SETTINGS,
    'function applyThumbnailSettingsSnapshot(',
    'function thumbnailCacheSwitchResultText('
  );
  const factory = new Function(
    'initialState',
    `let thumbnailGeneratorState = initialState;
     function setThumbnailGeneratorState(value){ thumbnailGeneratorState = value; }
     ${renderSource}
     ${snapshotSource}
     return { renderThumbnailFormatOptions, applyThumbnailSettingsSnapshot, getState: () => thumbnailGeneratorState };`
  );
  return factory(initialState);
}

test('资产设置默认展示 WebP，默认推荐标注在 WebP 而非 JXL', () => {
  assert.match(ASSET_MANAGER, /format:'webp', revision:1/);
  assert.match(ASSET_MANAGER, /function renderThumbnailFormatOptions\(\)/);
  assert.match(ASSET_MANAGER, /value="jxl" data-thumbnail-format/);
  assert.match(ASSET_MANAGER, /value="webp" data-thumbnail-format/);
  assert.match(ASSET_MANAGER, /renderThumbnailFormatOptions\(\)/);

  const harness = createThumbnailFormatHarness({format: 'webp', revision: 1});
  const html = harness.renderThumbnailFormatOptions();
  const labels = html.split('<label').slice(1);
  const jxlLabel = labels.find(item => item.includes('value="jxl"'));
  const webpLabel = labels.find(item => item.includes('value="webp"'));
  assert.ok(jxlLabel && webpLabel, '缺少 JXL / WebP 单选项');
  assert.match(webpLabel, /value="webp" data-thumbnail-format checked/);
  assert.doesNotMatch(jxlLabel, /data-thumbnail-format checked/);
  assert.match(webpLabel, /默认推荐/);
  assert.doesNotMatch(jxlLabel, /默认推荐/);
  assert.match(jxlLabel, /体积更小/);
});

test('未知或缺失格式时前端默认选择与快照兜底均为 WebP', () => {
  const renderFallback = createThumbnailFormatHarness({format: undefined, revision: 1});
  const html = renderFallback.renderThumbnailFormatOptions();
  assert.match(html, /value="webp" data-thumbnail-format checked/);
  assert.doesNotMatch(html, /value="jxl" data-thumbnail-format checked/);

  const snapshotFallback = createThumbnailFormatHarness({format: undefined, revision: 1});
  snapshotFallback.applyThumbnailSettingsSnapshot({format: 'invalid', revision: 2});
  assert.equal(snapshotFallback.getState().format, 'webp');
  assert.equal(snapshotFallback.getState().revision, 2);

  const explicitJxl = createThumbnailFormatHarness({format: 'jxl', revision: 3});
  explicitJxl.applyThumbnailSettingsSnapshot({revision: 4});
  assert.equal(explicitJxl.getState().format, 'jxl');

  const explicitWebp = createThumbnailFormatHarness({format: 'jxl', revision: 3});
  explicitWebp.applyThumbnailSettingsSnapshot({format: 'webp', revision: 4});
  assert.equal(explicitWebp.getState().format, 'webp');
});

test('格式切换即时保存并携带设置版本', () => {
  assert.match(ASSET_MANAGER, /data-thumbnail-format/);
  assert.match(ASSET_MANAGER, /gwCall\('settings', 'persistThumbnailStorageSettings', \{format:nextFormat\}\)/);
  assert.match(ASSET_MANAGER, /expected_version:expectedVersion/);
  assert.match(ASSET_MANAGER, /revision:Number\(data\.revision \|\| expectedVersion \+ 1\)/);
});

test('资产管理 API 通过缩略图设置接口更新格式', () => {
  assert.match(ASSET_MANAGER_API, /updateThumbnailSettings\(payload, init = \{\}\)/);
  assert.match(ASSET_MANAGER_API, /request\('\/api\/asset-thumbnails\/settings'/);
  assert.match(DIRECTORY_SETTINGS_CSS, /\.directory-page \.thumbnail-format-options/);
  assert.match(DIRECTORY_SETTINGS_CSS, /\.directory-page \.thumbnail-format-option\.is-active/);
});