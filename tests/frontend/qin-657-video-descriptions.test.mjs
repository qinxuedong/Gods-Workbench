// [QIN-657] AI 分类设置迁移、镜头摘要读取与批量入口回归
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import vm from 'node:vm';

const settingsPage = readFileSync(new URL('../../web/pages/settings.html', import.meta.url), 'utf8');
const assetManager = readFileSync(new URL('../../web/js/modules/asset-manager.js', import.meta.url), 'utf8');
const assetSettings = readFileSync(new URL('../../web/js/modules/asset-manager/settings.js', import.meta.url), 'utf8');
const preview = readFileSync(new URL('../../web/js/modules/asset-manager/preview.js', import.meta.url), 'utf8');
const assetsController = readFileSync(new URL('../../web/js/controllers/assets-controller.js', import.meta.url), 'utf8');

function extractBlock(source, startMarker, endMarker) {
  const start = source.indexOf(startMarker);
  const end = source.indexOf(endMarker, start);
  assert.ok(start >= 0 && end > start, `未能提取代码块: ${startMarker}`);
  return source.slice(start, end);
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
  assert.match(assetsController, /id: 'video-descriptions', attr: 'data-asset-organize-video-descriptions', label: '批量镜头描述与打标'/);
  assert.match(assetsController, /body:JSON\.stringify\(\{root_id:target\.rootId\}\)/);
  assert.match(preview, /body:JSON\.stringify\(\{asset_id:assetId\}\)/);
  assert.match(preview, /\/api\/asset-registry\/video-descriptions\/jobs/);
  assert.match(preview, /assetManagerApi\.getWorkspaceJob\(jobId\)/);
  assert.doesNotMatch(preview, /\/api\/asset-registry\/workspace-jobs/);
});

test('AC3: 分镜描述以文本节点安全展示，支持复制与时间轴摘要提示', () => {
  const renderList = extractBlock(preview, 'function renderVideoDescriptionList(', '\nfunction hydrateVideoDescriptionTimeline(');
  const timeline = extractBlock(preview, 'function hydrateVideoDescriptionTimeline(', '\nasync function hydrateVideoDescriptions(');
  assert.match(renderList, /summary\.textContent = parts\.summary/);
  assert.match(renderList, /tags\.textContent = parts\.tags/);
  assert.match(renderList, /dataset\.videoDescriptionCopy = ''/);
  assert.match(timeline, /parts\.summary/);
  assert.match(timeline, /parts\.tags/);
  assert.match(timeline, /dataset\.videoDescriptionSeek = String\(start\)/);
  assert.match(preview, /navigator\.clipboard\.writeText\(text\)/);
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
    constructor(tag='div') { this.tagName = tag; this.children = []; this.dataset = {}; this.style = {}; this.textContent = ''; this.isConnected = true; }
    appendChild(child) { child.parent = this; this.children.push(child); return child; }
    append(...children) { children.forEach(child => this.appendChild(child)); }
    remove() { if(this.parent) this.parent.children = this.parent.children.filter(child => child !== this); }
    setAttribute() {}
    querySelector(selector) {
      if(selector === '[data-vlm-video-description-list]') return this.children.find(child => 'vlmVideoDescriptionList' in child.dataset) || null;
      if(selector === '.asset-video-segments-panel') return this.host || null;
      return null;
    }
  }
  const host = new Element();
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
    pollVideoDescriptionJob:async () => ({status:'succeeded', result:{generated:1}}),
    assetManagerApi:{getRegistryAsset:() => detail}, normalizeRegistryAsset:item => item,
    mergeRegistryAssetUpdate:item => { merged = item; state.items[0] = item; },
    formatDetailVideoTime:value => String(value), globalThis:{crypto:{randomUUID:() => 'test'}},
  });
  const helpers = extractBlock(preview, 'function videoDescriptionParts(', '\nasync function hydrateVideoDescriptions(');
  const startJob = extractBlock(preview, 'async function startVideoDescriptionJob(', '\nasync function copyVideoDescription(');
  vm.runInContext(`${helpers}\n${startJob}`, ctx);
  const button = {dataset:{videoDescriptionRun:'asset-1'}, disabled:false, isConnected:true};
  const pending = ctx.startVideoDescriptionJob(button);
  await new Promise(resolve => setImmediate(resolve));
  releaseDetail({asset:updated});
  await pending;
  assert.equal(merged, updated);
  const section = host.children.find(child => 'vlmVideoDescriptionList' in child.dataset);
  assert.ok(section);
  const allText = node => [node.textContent, ...node.children.flatMap(allText)];
  assert.ok(allText(section).includes('新画面'));
  assert.ok(allText(section).includes('标签：人物 · 奔跑'));
  assert.equal(button.disabled, false);
  detail = new Promise(resolve => { releaseDetail = resolve; });
  merged = null;
  const delayed = ctx.startVideoDescriptionJob(button);
  await new Promise(resolve => setImmediate(resolve));
  state.items = [{id:'asset-2'}];
  releaseDetail({asset:updated});
  await delayed;
  assert.equal(merged, null, '切换素材后迟到的详情不得写回');
  assert.equal(host.children.length, 1);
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
  const helpers = extractBlock(preview, 'function videoDescriptionParts(', '\nasync function hydrateVideoDescriptions(');
  const sync = extractBlock(preview, 'function syncDetailVideoControls(', '\nfunction handleDetailVideoMediaEvent(');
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
  const segmentRenderer = extractBlock(assetManager, 'function detailVideoSegmentsPopoverId(', '\nfunction renderDetailVideoSummary(');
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
  assert.match(panel, /data-floating-kind="popover" data-floating-content="self" data-floating-dismiss="none" data-floating-escape="close-only" data-floating-open-class="is-open" data-floating-close="gwCloseDetailVideoSegmentsPopover"/);
  assert.match(panel, /id="asset-video-segments-registry-asset-12345678"/);
  assert.equal((panel.match(/class="asset-video-segment-chip"/g) || []).length, 2);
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
  const scope = {querySelector:selector => selector === '.asset-video-segments-panel' ? panel : selector === '[data-video-segments-toggle]' ? toggle : null};
  const context = vm.createContext({
    window:{innerWidth:724, innerHeight:900},
    document:{documentElement:{clientWidth:724, clientHeight:900}, querySelectorAll:() => panel.classList.contains('is-open') ? [panel] : [], addEventListener:(type,handler) => { listeners[type] = handler; }},
  });
  const helpers = extractBlock(preview, 'function closeDetailVideoSegmentsPopover(', "\ndocument.addEventListener('click', event => {");
  vm.runInContext(helpers, context);
  assert.equal(context.setDetailVideoSegmentsPopoverOpen(scope, true), true);
  assert.equal(panel.hidden, false);
  assert.equal(panel.attributes['aria-hidden'], 'false');
  assert.equal(toggle.attributes['aria-expanded'], 'true');
  assert.equal(panel.style.left, '436px');
  assert.equal(panel.style.bottom, '66px');
  assert.equal(panel.style.maxHeight, '360px');
  context.handleDetailVideoSegmentsPopoverClick({target:{closest:() => null}, preventDefault(){}});
  assert.equal(panel.hidden, true);
  assert.equal(panel.classList.contains('is-open'), false);
  assert.equal(toggle.attributes['aria-expanded'], 'false');
  const floatingClose = extractBlock(assetManager, 'window.gwCloseDetailVideoSegmentsPopover = function(){', "\ndocument.addEventListener('keydown', event => {");
  vm.runInContext(floatingClose, context);
  context.setDetailVideoSegmentsPopoverOpen(scope, true);
  assert.equal(context.window.gwCloseDetailVideoSegmentsPopover(), true);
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
  const helpers = extractBlock(preview, 'function closeDetailVideoSegmentsPopover(', "\ndocument.addEventListener('click', event => {");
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
