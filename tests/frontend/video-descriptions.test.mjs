// [QIN-657] AI 分类设置迁移、镜头摘要读取与批量入口回归
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { pathToFileURL } from 'node:url';
import {createAssetViewHost, findJsBlockEnd, findJsFunctionEnd } from './asset-view-harness.mjs';
import vm from 'node:vm';

const settingsPage = readFileSync(new URL('../../web/pages/settings.html', import.meta.url), 'utf8');
const assetManager = [
    '../../web/js/modules/asset-manager/settings.js',
    '../../web/js/modules/asset-manager/settings-data-location.js',
    '../../web/js/modules/asset-manager/settings-directory-browser.js',
    '../../web/js/modules/asset-manager/settings-index-jobs-render.js',
    '../../web/js/modules/asset-manager/settings-index-jobs.js',
    '../../web/js/modules/asset-manager/settings-preferences.js',
    '../../web/js/modules/asset-manager/settings-roots-actions.js',
    '../../web/js/modules/asset-manager/settings-roots-render.js',
    '../../web/js/modules/asset-manager/settings-roots.js',
    '../../web/js/modules/asset-manager/settings-state.js',
    '../../web/js/modules/asset-manager/settings-storage.js',
    '../../web/js/modules/asset-manager/settings-templates.js',
    '../../web/js/modules/asset-manager/settings-thumbnails-render.js',
    '../../web/js/modules/asset-manager/settings-thumbnails.js',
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
const assetSettings = [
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
    '../../web/js/modules/asset-manager/settings-directory-browser.js',
].map((rel) => readFileSync(new URL(rel, import.meta.url), 'utf8')).join('\n');
const preview = [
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
const assetsController = readFileSync(new URL('../../web/js/controllers/assets-controller.js', import.meta.url), 'utf8');

function extractBlock(source, startMarker, endMarker) {
  const start = source.indexOf(startMarker);
  const isFn = /^\s*(?:async\s+)?function\s+[A-Za-z_$][\w$]*/.test(startMarker);
  const blockEnd = start < 0 ? -1 : isFn ? findJsFunctionEnd(source, start) : (/\bif\s*\(/.test(startMarker) ? findJsBlockEnd(source, start) : -1);
  const end = blockEnd > start ? blockEnd : source.indexOf(endMarker, start + startMarker.length);
  assert.ok(start >= 0 && end > start, `未能提取代码块: ${startMarker}`);
  return source.slice(start, end);
}

function extractFns(source, names) {
  return names.map(name => {
    const isAsync = source.includes(`async function ${name}(`);
    return extractBlock(source, `${isAsync ? 'async ' : ''}function ${name}(`, '');
  }).join('\n');
}

test('AC1: AI 分类与 VLM 设置集中在智能检索页，旧弹窗不再提供重复编辑器', () => {
  assert.match(settingsPage, /data-panel="smart-search"[\s\S]*?data-smart-media-ai/);
  assert.match(settingsPage, /id="assetVlmAutoToggle"[^>]*aria-pressed="false"/);
  assert.match(settingsPage, /asset_manager_local_caption_settings_v1/);
  assert.match(settingsPage, /API 与密钥配置/);
  assert.match(assetSettings, /AI 分类设置已迁至「设置 → 智能检索与媒体分析」/);
  assert.doesNotMatch(assetSettings, /function renderAssetAiSettingsBody\(/);
});

test('AC2: 根目录菜单与视频详情均提交同一个受控后台任务端点', () => {
  const previewRenderSrc = readFileSync(new URL('../../web/js/modules/asset-manager/preview-video-render.js', import.meta.url), 'utf8');
  assert.match(assetsController, /id: 'video-descriptions', attr: 'data-asset-organize-video-descriptions', label: '批量镜头描述与打标'/);
  assert.match(assetsController, /body:JSON\.stringify\(\{root_id:target\.rootId\}\)/);
  assert.match(previewRenderSrc, /body:JSON\.stringify\(\{asset_id:assetId\}\)/);
  assert.match(previewRenderSrc, /\/api\/asset-registry\/video-descriptions\/jobs/);
  assert.match(previewRenderSrc, /assetManagerApi\.getWorkspaceJob\(jobId\)/);
  assert.doesNotMatch(previewRenderSrc, /\/api\/asset-registry\/workspace-jobs/);
});

test('AC3: 分镜描述以文本节点安全展示，支持复制与时间轴摘要提示', () => {
  const renderList = extractBlock(preview, 'function renderVideoDescriptionList(', '\nfunction hydrateVideoDescriptionTimeline(');
  const timeline = extractBlock(preview, 'function hydrateVideoDescriptionTimeline(', '\nasync function hydrateVideoDescriptions(');
  assert.match(renderList, /summary\.textContent = parts\.summary/);
  assert.match(renderList, /tags\.textContent = parts\.tags\.length/);
  assert.match(renderList, /dataset\.videoDescriptionCopy = ''/);
  assert.match(renderList, /cell\.dataset\.videoDescriptionCell/);
  assert.doesNotMatch(renderList, /time\.textContent|formatDetailVideoTime/,
    '右列描述按场景对齐，不重复切片时间');
  assert.match(timeline, /parts\.summary/);
  assert.match(timeline, /parts\.tags/);
  assert.match(timeline, /dataset\.videoDescriptionSeek = String\(start\)/);
  assert.match(preview, /navigator\.clipboard\.writeText\(text\)/);
});

test('QIN-685: 未配置视觉模型时确认后跳到智能检索设置，不提交生成任务', async () => {
  class Element {
    constructor() { this.children = []; this.dataset = {}; this.style = {}; this.attributes = {}; this.isConnected = true; this.classList = classes(); }
    appendChild(child) { child.parent = this; this.children.push(child); return child; }
    append(...children) { children.forEach(child => this.appendChild(child)); }
    replaceChildren(...children) { this.children = children; children.forEach(child => { child.parent = this; }); }
    setAttribute(key,value) { this.attributes[key] = value; }
    querySelector(selector) {
      if(selector === '[data-video-description-action]') return this.actionHost || null;
      if(selector === '[data-video-description-run]') return this.children.find(child => 'videoDescriptionRun' in child.dataset) || null;
      return null;
    }
    querySelectorAll(selector) { return selector === '[data-video-description-cell]' ? this.cells || [] : []; }
  }
  const panel = new Element();
  const actionHost = new Element();
  panel.actionHost = actionHost;
  panel.cells = [];
  const cell = new Element();
  cell.dataset.videoDescriptionCell = '0';
  panel.cells.push(cell);
  const overlay = new Element();
  overlay.querySelector = selector => selector === '.asset-video-storyboard-panel' ? null
    : selector === '.asset-video-segments-panel' ? panel
      : selector === '[data-detail-video-progress]' ? null : null;
  let confirmResult = false;
  let jobRequests = 0;
  let settingsRequests = 0;
  const topWindow = {location:{href:''}};
  const window = {confirm:() => confirmResult, location:{href:''}, top:topWindow};
  const ctx = vm.createContext({
    document:{createElement:() => new Element()}, window,
    detailViewerState:{source:'registry'}, detailMediaCanvasPersistId:item => item.id,
    apiJsonResponse:async response => await response,
    apiClient:{fetch:(...a) => ctx.fetch(...a)},
    fetch:async url => {
      if(url === '/api/asset-registry/video-descriptions/settings') { settingsRequests += 1; return {configured:false}; }
      jobRequests += 1;
      throw new Error('不应提交未配置任务');
    },
    formatDetailVideoTime:value => String(value),
  });
  const helpers = extractFns(preview, ['videoDescriptionParts', 'renderVideoDescriptionList', 'hydrateVideoDescriptionTimeline']);
  const hydrate = extractFns(preview, ['hydrateVideoDescriptions']);
  const start = extractFns(preview, ['startVideoDescriptionJob']);
  vm.runInContext(`${helpers}\n${hydrate}\n${start}`, ctx);
  await ctx.hydrateVideoDescriptions(overlay, {id:'asset-1', metadata:{video_segments:[{start_sec:0, end_sec:2}]}});
  const button = actionHost.children[0];
  assert.ok(button);
  assert.equal(button.dataset.videoDescriptionConfigured, 'false');
  assert.equal(button.disabled, false, '未配置时按钮仍可点击以显示设置指引');
  button.dataset.videoDescriptionConfigured = 'pending';
  await ctx.startVideoDescriptionJob(button);
  assert.equal(button.dataset.videoDescriptionConfigured, 'false', '点击时会读取尚未加载的配置');
  assert.equal(settingsRequests, 2);
  await ctx.startVideoDescriptionJob(button);
  assert.equal(window.location.href, '', '取消时留在当前详情');
  confirmResult = true;
  await ctx.startVideoDescriptionJob(button);
  assert.equal(topWindow.location.href, '/static/pages/settings.html?section=smart-search', '嵌入资产库确认后导航顶层页面');
  assert.equal(window.location.href, '', '不能把设置页嵌进资产库 iframe');
  assert.equal(jobRequests, 0, '未配置时不提交生成任务');
});

function classes(...initial) {
  const values = new Set(initial);
  return { add: value => values.add(value), remove: value => values.delete(value), contains: value => values.has(value), toggle: (value, on) => on ? values.add(value) : values.delete(value) };
}

test('异步读取及切换平台后，增强下拉框解除禁用并显示当前模型', async () => {
  const nativePath = new URL('../../web/js/core/gw-native-select.js', import.meta.url);
  const imported = await import(nativePath.href);
  const native = imported.default || imported;
  const ids = ['assetAiProvider', 'assetAiModel', 'assetAiCaptionPrompt', 'assetAiClassifyPrompt', 'assetVlmPrompt', 'assetAiClassificationRule', 'assetAiAutoToggle', 'assetVlmAutoToggle', 'assetAiSettingsStatus', 'assetAiSave', 'assetVlmSave', 'assetAiRuleReset'];
  const nodes = Object.fromEntries(ids.map(id => [id, {
    id, value:'', disabled:false, textContent:'', classList:classes(), listeners:{}, attributes:{},
    addEventListener(type, fn) { this.listeners[type] = fn; },
    setAttribute(key, value) { this.attributes[key] = value; },
    getAttribute(key) { return this.attributes[key]; },
  }]));
  for (const node of [nodes.assetAiProvider, nodes.assetAiModel]) {
    Object.assign(node, {
      disabled:true, options:[{text:'正在读取中'}], parentElement:{classList:classes('gw-select-shell')},
      replaceChildren() { this.options = []; },
      appendChild(option) { this.options.push(option); },
    });
    native.sync(node);
    assert.equal(node.parentElement.classList.contains('is-disabled'), true);
    assert.equal(node.parentElement.classList.contains('is-loading'), true);
  }
  let resolveProviders;
  const providers = new Promise(resolve => { resolveProviders = resolve; });
  const response = value => ({ok:true, json:async () => value});
  const ctx = vm.createContext({
    document:{getElementById:id => nodes[id], createElement:() => ({value:'', textContent:'', get text() { return this.textContent; }})},
    window:{GWNativeSelect:native}, localStorage:{getItem:() => null, setItem() {}},
    fetch:async url => url === '/api/providers' ? response(await providers) : response(url.includes('video-descriptions') ? {auto_enabled:false} : {}),
  });
  const script = [...settingsPage.matchAll(/<script>([\s\S]*?)<\/script>/g)].map(match => match[1]).find(text => text.includes("const LOCAL_KEY = 'asset_manager_local_caption_settings_v1'"));
  assert.ok(script);
  vm.runInContext(script, ctx);
  resolveProviders({providers:[{id:'one', enabled:true, chat_models:['model-a']}, {id:'two', enabled:true, chat_models:['model-b']}]});
  await new Promise(resolve => setImmediate(resolve));
  for (const node of [nodes.assetAiProvider, nodes.assetAiModel]) {
    assert.equal(node.disabled, false);
    assert.equal(node.parentElement.classList.contains('is-disabled'), false);
    assert.equal(node.parentElement.classList.contains('is-loading'), false);
  }
  assert.equal(nodes.assetAiModel.value, 'model-a');
  nodes.assetAiProvider.value = 'two';
  nodes.assetAiProvider.listeners.change();
  assert.equal(nodes.assetAiModel.value, 'model-b');
  assert.equal(nodes.assetAiModel.parentElement.classList.contains('is-disabled'), false);
});

test('统一资产任务完成后读取单条详情并渲染新摘要与标签', async () => {
  class Element {
    constructor(tag='div') { this.tagName = tag; this.children = []; this.dataset = {}; this.style = {}; this.textContent = ''; this.isConnected = true; this.classList = classes(); }
    appendChild(child) { child.parent = this; this.children.push(child); return child; }
    append(...children) { children.forEach(child => this.appendChild(child)); }
    replaceChildren(...children) { this.children = children; children.forEach(child => { child.parent = this; }); }
    remove() { if(this.parent) this.parent.children = this.parent.children.filter(child => child !== this); }
    setAttribute() {}
    querySelector(selector) {
      if(selector === '.asset-video-segments-panel') return this.host || null;
      return null;
    }
    querySelectorAll(selector) { return selector === '[data-video-description-cell]' ? this.cells || [] : []; }
  }
  const host = new Element();
  host.cells = [new Element()];
  host.cells[0].dataset.videoDescriptionCell = '0';
  const overlay = new Element();
  overlay.host = host;
  const old = {id:'asset-1', metadata:{video_segments:[{start_sec:0, end_sec:2}]}};
  const state = {open:true, source:'registry', id:'asset-1', index:0, items:[old]};
  const updated = {id:'asset-1', metadata:{video_segments:[{start_sec:0, end_sec:2, summary:'新画面', tags:['人物','奔跑']}]}};
  let releaseDetail;
  let detail = new Promise(resolve => { releaseDetail = resolve; });
  let merged = null;
  const ctx = vm.createContext({
    document:{createElement:tag => new Element(tag), querySelector:selector => selector === '.asset-detail-viewer' ? overlay : null},
    detailViewerState:state, detailViewerVideoItem:() => state.items[state.index], detailViewerItem:(source,id) => source === 'registry' && id === old.id ? old : null,
    detailMediaCanvasPersistId:item => item?.id || '', setStatus() {},
    fetch:async () => ({poll_hint:{url:'x'}}), apiJsonResponse:async value => await value,
    apiClient:{fetch:(...a) => ctx.fetch(...a)},
    pollVideoDescriptionJob:async () => ({status:'succeeded', result:{generated:1}}),
    assetManagerApi:{getRegistryAsset:() => detail}, normalizeRegistryAsset:item => item,
    mergeRegistryAssetUpdate:item => { merged = item; state.items[0] = item; },
    formatDetailVideoTime:value => String(value), globalThis:{crypto:{randomUUID:() => 'test'}},
  });
  const helpers = extractFns(preview, ['videoDescriptionParts', 'renderVideoDescriptionList', 'hydrateVideoDescriptionTimeline']);
  const startJob = extractFns(preview, ['startVideoDescriptionJob']);
  vm.runInContext(`${helpers}\n${startJob}`, ctx);
  const button = {dataset:{videoDescriptionRun:'asset-1', videoDescriptionConfigured:'true'}, disabled:false, isConnected:true};
  const pending = ctx.startVideoDescriptionJob(button);
  await new Promise(resolve => setImmediate(resolve));
  releaseDetail({asset:updated});
  await pending;
  assert.equal(merged, updated);
  assert.equal(host.dataset.vlmVideoDescriptionList, '');
  const allText = node => [node.textContent, ...node.children.flatMap(allText)];
  assert.ok(allText(host.cells[0]).includes('新画面'));
  assert.ok(allText(host.cells[0]).includes('标签：人物 · 奔跑'));
  assert.ok(allText(host.cells[0]).includes('复制'));
  assert.equal(button.disabled, false);
  detail = new Promise(resolve => { releaseDetail = resolve; });
  merged = null;
  const delayed = ctx.startVideoDescriptionJob(button);
  await new Promise(resolve => setImmediate(resolve));
  state.items = [{id:'asset-2'}];
  releaseDetail({asset:updated});
  await delayed;
  assert.equal(merged, null, '切换素材后迟到的详情不得写回');
  assert.ok(allText(host.cells[0]).includes('新画面'), '切换素材后原右列不被迟到响应覆盖');
});

test('视频元数据迟到时，控制条获得时长后补挂镜头标记', () => {
  const markers = [];
  const track = {querySelectorAll:() => markers, appendChild:node => markers.push(node)};
  const progress = {max:'0', value:'0', dataset:{}, setAttribute() {}, closest:() => track};
  const description = {dataset:{assetId:'asset-1'}};
  const overlay = {querySelector:selector => selector === '[data-detail-video-progress]' ? progress : selector === '[data-vlm-video-description-list]' ? description : null};
  const controls = {
    dataset:{detailVideoFor:'asset-1'}, classList:classes(), setAttribute() {},
    querySelector:selector => selector === '[data-detail-video-progress]' ? progress : null,
    querySelectorAll:() => [], closest:() => overlay,
  };
  const item = {id:'asset-1', metadata:{video_segments:[{start_sec:2, summary:'画面', tags:['动作']}]}};
  const ctx = vm.createContext({
    document:{querySelector:() => controls, createElement:() => ({dataset:{}, style:{}, setAttribute() {}})},
    CSS:{escape:value => value}, detailViewerVideoItem:() => item,
    detailViewerVideoState:() => ({rate:1}), detailViewerState:{source:'registry'},
    detailMediaCanvasPersistId:value => value.id, detailVideoPoint:() => null,
    detailWritableStorageRoots:() => [], formatDetailVideoTime:value => String(value),
    detailTranscriptAt:() => ({start:0,end:3,text:'同时显示台词'}), detailTranscriptTime:value => String(value),
  });
  const helpers = extractFns(preview, ['videoDescriptionParts', 'hydrateVideoDescriptionTimeline']);
  const sync = extractFns(preview, ['syncDetailVideoControls']);
  vm.runInContext(`${helpers}\n${sync}`, ctx);
  ctx.hydrateVideoDescriptionTimeline(overlay, item, item.metadata.video_segments);
  assert.equal(markers.length, 0);
  const video = {duration:10, currentTime:0, paused:true, volume:1, playbackRate:1, closest:() => ({dataset:{detailMediaCanvasNode:'asset-1'}, classList:classes()})};
  ctx.syncDetailVideoControls(video);
  assert.equal(markers.length, 1);
  assert.match(progress.title, /同时显示台词/, '镜头标记与台词提示应同时保留');
  assert.equal(markers[0].dataset.videoDescriptionSeek, '2');
  assert.match(markers[0].title, /画面/);
  ctx.syncDetailVideoControls(video);
  assert.equal(markers.length, 1, '重复的时间更新不重复创建标记');
});

test('QIN-685: 场景切片折叠在摘要入口中，且零切片不显示空入口', () => {
  const segmentRenderer = extractBlock(assetManager, 'function renderDetailVideoSegments(', '\nfunction renderDetailVideoSummary(');
  const summaryRenderer = extractBlock(assetManager, 'function renderDetailVideoSummary(', '\nfunction detailMediaCanvasSelectedIds(');
  const context = vm.createContext({
    detailViewerState:{source:'registry'},
    detailViewerType:(_source,item) => item.kind || 'video',
    detailVideoStoryboardAssetId:() => 'asset-12345678',
    registryAssetLinkedBoards:() => [],
    registryModifiedTime:() => 1,
    formatDate:() => '2026-11-29',
    formatVideoSegmentRange:(start,end) => `${start}-${end}`,
    formatFileSize:() => '10 MB',
    assetFileExtension:() => 'mp4',
    detailViewerSourceLabel:() => '素材库',
    escapeAttr:value => String(value ?? ''),
    escapeHtml:value => String(value ?? ''),
  });
  vm.runInContext(`${segmentRenderer}\n${summaryRenderer}`, context);
  const item = {id:'asset-12345678', frame_rate:24, metadata:{video_segments:[
    {start_sec:0, end_sec:2, tags:['夜景'], transcript:[{start_sec:0.5, end_sec:1, text:'向前走'}]},
    {start_sec:2, end_sec:4, tags:['奔跑'], transcript:[]},
  ]}};
  const panel = context.renderDetailVideoSegments(item, 'registry');
  const summary = context.renderDetailVideoSummary(item, 'registry');
  assert.match(panel, /class="asset-video-segments-panel"[^>]* hidden aria-hidden="true"/);
  assert.match(panel, /data-floating-kind="popover" data-floating-content="self" data-floating-dismiss="none" data-floating-escape="close-only" data-floating-open-class="is-open"/);
  assert.doesNotMatch(panel, /data-floating-close=/);
  assert.match(panel, /id="asset-video-segments-registry-asset-12345678"/);
  assert.equal((panel.match(/class="asset-video-segment-chip"/g) || []).length, 2);
  assert.equal((panel.match(/class="asset-video-segment-row"/g) || []).length, 2);
  assert.equal((panel.match(/class="asset-video-description-cell" data-video-description-cell="\d+"/g) || []).length, 2);
  assert.match(panel, /class="asset-video-description-action" data-video-description-action/);
  assert.match(panel, /data-video-description-run="asset-12345678" data-video-description-configured="pending"[^>]*>生成画面描述/);
  assert.doesNotMatch(panel, /25 fps/, '浮窗标题不再显示帧率');
  assert.match(panel, /data-detail-transcript-seek="0\.5"/);
  assert.match(summary, /data-video-segments-toggle[^>]*aria-controls="asset-video-segments-registry-asset-12345678" aria-haspopup="true" aria-expanded="false">场景切片 \(2\)/);
  assert.match(summary, /asset-video-summary-modified[\s\S]*?修改时间[\s\S]*?2026-11-29/);
  assert.doesNotMatch(summary, /data-video-jump-sec/);

  item.metadata.video_segments = [{start_sec:0, end_sec:1}];
  assert.match(context.renderDetailVideoSummary(item, 'registry'), /场景切片 \(1\)/);
  item.metadata.video_segments = [];
  const emptySummary = context.renderDetailVideoSummary(item, 'registry');
  assert.doesNotMatch(emptySummary, /data-video-segments-toggle|asset-video-summary-footer/);
  assert.match(emptySummary, /修改时间/);
  item.metadata.video_segments = [{start_sec:0, end_sec:1}];
  assert.equal(context.renderDetailVideoSegments({...item, metadata:{video_segments:[]}}, 'registry'), '');
  assert.equal(context.renderDetailVideoSegments({...item, metadata:{video_segments:null}, video_segments:[]}, 'registry'), '');
  assert.equal(context.renderDetailVideoSegments({...item, kind:'image'}, 'registry'), '');
  assert.equal(context.renderDetailVideoSummary({...item, kind:'image'}, 'registry'), '');
  assert.match(assetManager, /<div class="asset-video-detail">\$\{renderDetailVideoSegments\(item,'registry'\)\}\$\{renderDetailVideoSummary\(item,'registry'\)\}<\/div>/);
  assert.match(preview, /<div class="asset-video-detail">\$\{renderDetailVideoSegments\(item,source\)\}\$\{renderDetailVideoSummary\(item,source\)\}<\/div>/);
  assert.match(preview, /async function hydrateDetailVideoSegmentsPopover\(/);
  assert.match(preview, /void hydrateDetailVideoSegmentsPopover\(scope,panel\)/);
});

test('QIN-685: 场景浮窗按视口定位并支持点击外部关闭', () => {
  class Panel {
    constructor(){ this.hidden = true; this.attributes = {}; this.style = {}; this.classes = new Set(); }
    setAttribute(key,value){ this.attributes[key] = value; }
    classList = {
      add:value => this.classes.add(value),
      remove:value => this.classes.delete(value),
      contains:value => this.classes.has(value),
    };
    closest(){ return scope; }
  }
  const panel = new Panel();
  const listeners = {};
  const toggle = {
    attributes:{},
    setAttribute(key,value){ this.attributes[key] = value; },
    focus(){ this.focused = true; },
    getBoundingClientRect:() => ({left:500, right:700, top:840, bottom:860}),
  };
  const scope = {
    querySelector:selector => selector === '.asset-video-segments-panel' ? panel : selector === '[data-video-segments-toggle]' ? toggle : null,
    getBoundingClientRect:() => ({left:400, right:700, width:300}),
  };
  const context = vm.createContext({
    window:{innerWidth:724, innerHeight:900},
    document:{documentElement:{clientWidth:724, clientHeight:900}, querySelectorAll:() => panel.classList.contains('is-open') ? [panel] : [], addEventListener:(type,handler) => { listeners[type] = handler; }},
    hydrateDetailVideoSegmentsPopover:() => {},
  });
  const helpers = extractFns(preview, ['closeDetailVideoSegmentsPopover', 'positionDetailVideoSegmentsPopover', 'setDetailVideoSegmentsPopoverOpen', 'closeOpenDetailVideoSegmentsPopovers', 'handleDetailVideoSegmentsPopoverClick']);
  vm.runInContext(helpers, context);
  assert.equal(context.setDetailVideoSegmentsPopoverOpen(scope, true), true);
  assert.equal(panel.hidden, false);
  assert.equal(panel.attributes['aria-hidden'], 'false');
  assert.equal(toggle.attributes['aria-expanded'], 'true');
  assert.equal(panel.style.width, '300px', '浮窗宽度与资产详情内容宽度一致');
  assert.equal(panel.style.left, '400px');
  assert.equal(panel.style.bottom, '66px');
  assert.equal(panel.style.maxHeight, '360px');
  context.handleDetailVideoSegmentsPopoverClick({target:{closest:() => null}, preventDefault(){}});
  assert.equal(panel.hidden, true);
  assert.equal(panel.classList.contains('is-open'), false);
  assert.equal(toggle.attributes['aria-expanded'], 'false');
  let close;
  context.window.FloatingDismissal = {register:(surface, options) => {
    assert.equal(surface, panel);
    close = options.close;
  }};
  context.setDetailVideoSegmentsPopoverOpen(scope, true);
  close();
  assert.equal(panel.hidden, true);
  assert.equal(toggle.attributes['aria-expanded'], 'false');
});

test('QIN-685: 点击切片按帧率跳到本素材对应时码并开始播放', () => {
  const classes = (...initial) => {
    const values = new Set(initial);
    return {add:value => values.add(value), remove:value => values.delete(value), contains:value => values.has(value)};
  };
  let currentItems = [];
  const scope = {querySelector:selector => selector === '[data-video-segments-toggle]' ? toggle : null};
  const panel = {
    hidden:false,
    attributes:{},
    style:{},
    classList:classes('is-open'),
    closest:() => scope,
    querySelectorAll:() => currentItems,
    setAttribute(key,value){ this.attributes[key] = value; },
  };
  scope.querySelector = selector => selector === '.asset-video-segments-panel' ? panel : selector === '[data-video-segments-toggle]' ? toggle : null;
  const toggle = {attributes:{'aria-expanded':'true'}, setAttribute(key,value){ this.attributes[key] = value; }};
  const oldCurrent = {attributes:{'aria-current':'location'}, classList:classes('is-current'), removeAttribute(key){ delete this.attributes[key]; }};
  const button = {
    dataset:{videoJumpSec:'1.234', videoJumpEnd:'2', videoFrameRate:'', videoAssetId:'asset-current'},
    attributes:{},
    classList:classes(),
    closest:selector => selector === '.asset-video-segments-panel' ? panel : null,
    setAttribute(key,value){ this.attributes[key] = value; },
    removeAttribute(key){ delete this.attributes[key]; },
  };
  currentItems = [oldCurrent];
  let requestedId = '';
  let seek = null;
  const context = vm.createContext({
    window:{innerWidth:900, innerHeight:900},
    document:{documentElement:{clientWidth:900, clientHeight:900}, querySelectorAll:() => panel.classList.contains('is-open') ? [panel] : []},
    detailViewerVideoItem:id => { requestedId = id; return {id, frame_rate:24}; },
    alignTimeToFps:(seconds,fps) => Math.round(seconds * fps) / fps,
    seekDetailVideoTo:(seconds,options) => { seek = {seconds,options}; },
  });
  const helpers = extractFns(preview, ['closeDetailVideoSegmentsPopover', 'markCurrentDetailVideoSegment', 'handleDetailVideoSegmentJump']);
  vm.runInContext(helpers, context);
  assert.equal(context.handleDetailVideoSegmentJump(button), true);
  assert.equal(requestedId, 'asset-current');
  assert.equal(seek.seconds, 1.25);
  assert.deepEqual({...seek.options}, {play:true, videoId:'asset-current', fps:24});
  assert.equal(button.attributes['aria-current'], 'location');
  assert.equal(button.classList.contains('is-current'), true);
  assert.equal(oldCurrent.attributes['aria-current'], undefined);
  assert.equal(oldCurrent.classList.contains('is-current'), false);
  assert.equal(panel.hidden, true);
  assert.equal(toggle.attributes['aria-expanded'], 'false');
});

test('QIN-685 AC3: 真实 registry 右栏切片点击经生产委托跳转并播放', async () => {
  const host = await createAssetViewHost({embedded:false, tab:null});
  try {
    const main = host.main;
    await import(pathToFileURL(path.join(host.tree, 'web/js/core/floating-dismissal.js')).href);
    await main.gwLoad('preview');

    const item = {
      id:'ast_qin685_video', name:'clip.mp4', kind:'video', mime_type:'video/mp4', frame_rate:24,
      metadata:{video_segments:[
        {start_sec:0, end_sec:1, summary:'开场'},
        {start_sec:1.234, end_sec:2, summary:'奔跑'},
      ]},
    };
    main.setRegistryAssets([item]);
    main.setRegistryDetail(item);
    main.setSelectedRegistryAssetId(item.id);
    main.setActiveTab('registry');

    const detailPanel = host.document.createElement('aside');
    detailPanel.className = 'registry-detail-panel';
    detailPanel.innerHTML = main.renderRegistryDetail();
    host.root.appendChild(detailPanel);
    const detail = host.root.querySelector('.registry-detail-panel');
    assert.ok(detail, '产品 registry 页面应渲染右侧详情面板');
    const jump = detail.querySelector('[data-video-jump-sec="1.234"]');
    assert.ok(jump, '右侧详情应由生产 renderer 输出场景切片');
    const scope = jump.closest('.asset-video-detail');
    const panel = scope.querySelector('.asset-video-segments-panel');
    const toggle = scope.querySelector('[data-video-segments-toggle]');

    Object.assign(main.detailViewerState, {
      open:true, source:'registry', id:item.id, index:0, items:[item],
    });
    const viewer = host.document.createElement('div');
    viewer.className = 'asset-detail-viewer';
    const video = host.document.createElement('video');
    video.className = 'asset-lightbox-video asset-detail-player';
    video.readyState = 1;
    video.networkState = 1;
    video.paused = true;
    video.currentTime = 0;
    video.playCount = 0;
    video.play = () => {
      video.playCount += 1;
      video.paused = false;
      return Promise.resolve();
    };
    viewer.appendChild(video);
    host.document.body.appendChild(viewer);

    const click = target => {
      const path = [];
      for (let node = target; node; node = node.parentNode) path.push(node);
      path.push(host.document);
      return {
        type:'click', target, button:0, defaultPrevented:false, immediatePropagationStopped:false,
        composedPath:() => path,
        preventDefault() { this.defaultPrevented = true; },
        stopPropagation() { this.propagationStopped = true; },
        stopImmediatePropagation() { this.immediatePropagationStopped = true; },
      };
    };
    const toggleClick = click(toggle);
    host.document.dispatchEvent(toggleClick);
    assert.equal(panel.hidden, false, '点击入口应打开真实场景浮窗');
    assert.equal(toggle.getAttribute('aria-expanded'), 'true');
    assert.equal(typeof globalThis.window.FloatingDismissal?.register, 'function',
      '场景浮窗应使用产品 FloatingDismissal');

    const jumpClick = click(jump);
    host.document.dispatchEvent(jumpClick);
    assert.equal(jumpClick.immediatePropagationStopped, false,
      '浮窗捕获阶段不得把内部切片点击当成关闭按钮消费');
    assert.equal(panel.hidden, false, '浮窗捕获阶段必须保留内部切片点选');
    if (!jumpClick.immediatePropagationStopped) host.root.dispatchEvent(jumpClick);
    assert.equal(jumpClick.propagationStopped, true, '资产库根节点生产委托应处理该切片点击');
    await new Promise(resolve => setImmediate(resolve));

    assert.equal(video.currentTime, 1.25, '24fps 下应定位到所选切片起点');
    assert.equal(video.playCount, 1, '真实 seekDetailVideoTo 应自动调用媒体播放');
    assert.equal(video.paused, false);
    assert.equal(jump.getAttribute('aria-current'), 'location');
    assert.equal(panel.hidden, true, '点击切片后浮窗应关闭');
    assert.equal(toggle.getAttribute('aria-expanded'), 'false');
    assert.equal(main.detailViewerState.open, true, '跳转不得关闭当前详情');
  } finally {
    host.dispose();
  }
});
