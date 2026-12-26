import assert from 'node:assert/strict';
import path from 'node:path';
import test, {describe} from 'node:test';
import {pathToFileURL} from 'node:url';
import {createAssetViewHost, wait} from './qin-602-asset-view-harness.mjs';

function image(id, extra={}){
    return {id, asset_id:id, name:`${id}.png`, kind:'image', asset_type:'image', media_type:'image', mime_type:'image/png', url:`/assets/${id}.png`, image_version_selection:'original', ...extra};
}

function video(id, extra={}){
    return {id, asset_id:id, name:`${id}.mp4`, kind:'video', asset_type:'video', media_type:'video', mime_type:'video/mp4', url:`/assets/${id}.mp4`, ...extra};
}

function click(host, target){
    host.document.dispatchEvent({type:'click',target,preventDefault(){},stopPropagation(){}});
}

function pointer(host, type, target, pointerId=1, extra={}){
    host.document.dispatchEvent({type,target,pointerId,button:0,clientX:80,clientY:80,ctrlKey:false,metaKey:false,shiftKey:false,preventDefault(){},stopPropagation(){},...extra});
}

function key(host, type, target, keyValue=' ', code='Space'){
    host.document.dispatchEvent({type,target,key:keyValue,code,ctrlKey:false,metaKey:false,shiftKey:false,altKey:false,isComposing:false,preventDefault(){},stopPropagation(){}});
}

function installFocus(host, viewport){
    viewport.focus = function(options={}){
        this.focusOptions = options;
        host.document.activeElement = this;
    };
}

function installImageLoader(){
    const previous = globalThis.Image;
    globalThis.Image = class TestImage {
        set src(value){ this._src = String(value); }
        get src(){ return this._src || ''; }
    };
    return () => { if(previous === undefined) delete globalThis.Image; else globalThis.Image = previous; };
}

function trackTimers(){
    const originalTimeout = globalThis.setTimeout;
    const originalInterval = globalThis.setInterval;
    const timeouts = new Set();
    const intervals = new Set();
    globalThis.setTimeout = (...args)=>{ const id=originalTimeout(...args); timeouts.add(id); return id; };
    globalThis.setInterval = (...args)=>{ const id=originalInterval(...args); id?.unref?.(); intervals.add(id); return id; };
    return ()=>{
        for(const id of timeouts) clearTimeout(id);
        for(const id of intervals) clearInterval(id);
        globalThis.setTimeout = originalTimeout;
        globalThis.setInterval = originalInterval;
    };
}

function installReplaceWith(document){
    const prototype = Object.getPrototypeOf(document.body);
    const previousReplace = prototype.replaceWith;
    const previousQuery = prototype.querySelector;
    const previousQueryAll = prototype.querySelectorAll;
    const previousCss = globalThis.CSS;
    globalThis.CSS = {escape:value=>String(value).replace(/[^a-zA-Z0-9_-]/g,'\\$&')};
    const normalize = selector => String(selector).replace(/:scope\s*>\s*/g,'').replace(/\s*>\s*/g,'>');
    prototype.querySelector = function(selector){ return previousQuery.call(this,normalize(selector)); };
    prototype.querySelectorAll = function(selector){ return previousQueryAll.call(this,normalize(selector)); };
    prototype.replaceWith = function(...nodes){
        const parent = this.parentNode;
        const index = parent?.childNodes.indexOf(this) ?? -1;
        if(index < 0) return;
        nodes.forEach(node => { node.parentNode = parent; });
        parent.childNodes.splice(index,1,...nodes);
        this.parentNode = null;
    };
    return () => {
        if(previousReplace) prototype.replaceWith = previousReplace; else delete prototype.replaceWith;
        prototype.querySelector = previousQuery;
        prototype.querySelectorAll = previousQueryAll;
        if(previousCss === undefined) delete globalThis.CSS; else globalThis.CSS = previousCss;
    };
}

async function openCanvas(host, items, options={}){
    host.main.setRegistryAssets(items);
    await host.main.gwCall('preview','showDetailPreview','registry',items[0].id,{items,mediaCanvasItems:items,...options});
    await wait(20);
}

function createHost(options={}){
    return createAssetViewHost({
        tab:'registry',
        fetchImpl:async()=>({ok:true,status:200,json:async()=>({asset:{},versions:[]})}),
        ...options,
    });
}

function helpNodes(host){
    const root = host.document.querySelector('[data-detail-media-canvas-help]');
    assert.ok(root,'真实画布 DOM 中渲染快捷键栏');
    return {
        root,
        toggle:root.querySelector('[data-detail-media-canvas-help-toggle]'),
        hints:root.querySelector('[data-detail-media-canvas-help-hints]'),
        scale:root.querySelector('[data-detail-media-canvas-scale]'),
    };
}

describe('QIN-695：参考画布快捷键提示折叠',{concurrency:false},()=>{
test('快捷键栏默认折叠、可切换、离开收起且缩放文字就地更新', async t=>{
    const restoreTimers = trackTimers();
    const restoreImage = installImageLoader();
    const host = await createHost();
    const restoreDom = installReplaceWith(host.document);
    const mediaCanvas = await import(pathToFileURL(path.join(host.tree,'web/js/modules/asset-manager/media-canvas.js')).href);
    t.after(()=>{ host.dispose(); restoreDom(); restoreImage(); restoreTimers(); });
    const items = [image('qin-695-help-current'),image('qin-695-help-next')];
    await openCanvas(host,items,{referenceCanvasMode:true});
    const state = host.main.detailViewerState;
    const {root,toggle,hints,scale} = helpNodes(host);
    assert.equal(Object.hasOwn(state,'mediaCanvasHelpExpanded'),false,'新会话不显式写展开字段');
    assert.equal(root.classList.contains('is-expanded'),false,'默认折叠');
    assert.equal(toggle.getAttribute('aria-label'),'快捷键提示');
    assert.equal(toggle.getAttribute('aria-expanded'),'false');
    assert.equal(toggle.textContent.trim(),'','图标按钮没有可见文字');
    assert.ok(toggle.querySelector('[data-lucide="keyboard"]'),'折叠按钮使用 keyboard 图标');
    assert.match(hints.textContent,/Space/);
    assert.ok(hints, '折叠提示包装节点仍在 DOM 中，可见性由产品 CSS 在真实 Chrome 契约中验证');
    assert.equal(scale.textContent,`${Math.round(state.mediaCanvasScale*100)}%`,'折叠时百分比仍在栏内');

    const viewport = host.document.querySelector('[data-detail-media-canvas-viewport]');
    installFocus(host,viewport);
    const selected = host.document.querySelector(`[data-detail-media-canvas-node="${items[0].id}"]`);
    assert.ok(selected?.classList.contains('is-selected'),'打开后当前对象处于选中态');
    click(host,toggle);
    assert.equal(root.classList.contains('is-expanded'),true);
    assert.equal(toggle.getAttribute('aria-expanded'),'true');
    assert.equal(state.mediaCanvasHelpExpanded,true);
    assert.equal(host.document.activeElement,viewport,'点击图标后焦点回到画布视口');
    assert.deepEqual(viewport.focusOptions,{preventScroll:true});
    assert.equal(host.document.querySelector(`[data-detail-media-canvas-node="${items[0].id}"]`),selected,'切换只 patch 帮助栏 DOM');
    assert.ok(selected.classList.contains('is-selected'),'展开后保留对象选中态');

    click(host,hints.querySelector('span'));
    click(host,scale);
    assert.equal(root.classList.contains('is-expanded'),true,'点击提示文案或百分比不会切换');
    assert.equal(toggle.getAttribute('aria-expanded'),'true');
    click(host,toggle);
    assert.equal(root.classList.contains('is-expanded'),false,'再次点击收起');
    assert.equal(state.mediaCanvasHelpExpanded,false);
    assert.equal(host.document.activeElement,viewport,'收起后焦点仍在画布视口');
    assert.ok(selected.classList.contains('is-selected'),'收起后保留对象选中态');

    host.document.dispatchEvent({type:'mousemove',target:host.document.body,clientX:500,clientY:500});
    assert.equal(state.mediaCanvasHelpExpanded,false,'热区外移动不会展开');
    mediaCanvas.adjustDetailMediaCanvasZoom(1);
    assert.equal(scale.textContent,`${Math.round(state.mediaCanvasScale*100)}%`,'折叠时缩放原位更新百分比');
    assert.equal(state.mediaCanvasHelpExpanded,false,'折叠时缩放不改变展开态');
    click(host,toggle);
    mediaCanvas.adjustDetailMediaCanvasZoom(-1);
    assert.equal(scale.textContent,`${Math.round(state.mediaCanvasScale*100)}%`,'展开时缩放原位更新百分比');
    assert.equal(state.mediaCanvasHelpExpanded,true,'展开时缩放不改变展开态');
    host.document.dispatchEvent({type:'mouseleave',target:root,relatedTarget:host.document.body,clientX:600,clientY:500});
    assert.equal(root.classList.contains('is-expanded'),false,'鼠标真正离开根热区后收起');
    assert.equal(toggle.getAttribute('aria-expanded'),'false');
    assert.equal(state.mediaCanvasHelpExpanded,false,'离开热区同步清除会话展开态');
});

test('帮助栏 pointerdown 不框选，栏外仍可框选，Space 仅播控且中键抓手在两种状态可用', async t=>{
    const restoreTimers = trackTimers();
    const restoreImage = installImageLoader();
    const host = await createHost();
    const restoreDom = installReplaceWith(host.document);
    t.after(()=>{ host.dispose(); restoreDom(); restoreImage(); restoreTimers(); });
    const items = [image('qin-695-pan-current'),image('qin-695-pan-next')];
    await openCanvas(host,items,{referenceCanvasMode:true});
    const {root,toggle,hints,scale} = helpNodes(host);
    const viewport = host.document.querySelector('[data-detail-media-canvas-viewport]');
    installFocus(host,viewport);
    const selected = host.document.querySelector(`[data-detail-media-canvas-node="${items[0].id}"]`);
    assert.ok(selected.classList.contains('is-selected'));
    pointer(host,'pointerdown',toggle,11);
    pointer(host,'pointerdown',scale,12);
    pointer(host,'pointerdown',root,13);
    assert.equal(host.document.querySelector('.asset-detail-media-marquee'),null,'折叠栏图标、百分比与根节点都不启动框选');
    assert.ok(selected.classList.contains('is-selected'),'帮助栏 pointerdown 不改选中态');

    click(host,toggle);
    pointer(host,'pointerdown',toggle,14);
    pointer(host,'pointerdown',hints.querySelector('span'),15);
    assert.equal(host.document.querySelector('.asset-detail-media-marquee'),null,'展开栏按钮与提示条不启动框选');
    assert.ok(selected.classList.contains('is-selected'),'展开后 pointerdown 保留选中态');

    pointer(host,'pointerdown',viewport,16,{clientX:120,clientY:140});
    assert.ok(host.document.querySelector('.asset-detail-media-marquee'),'帮助栏外的空白画布仍能开始框选');
    pointer(host,'pointerup',viewport,16,{clientX:120,clientY:140});
    assert.equal(host.document.querySelector('.asset-detail-media-marquee'),null,'框选结束后清理选框');

    if(root.classList.contains('is-expanded')) click(host,toggle);
    for(const expanded of [true,false]){
        click(host,toggle);
        assert.equal(root.classList.contains('is-expanded'),expanded);
        const target = host.document.activeElement;
        assert.equal(target,viewport,'点击切换后 Space 事件目标为视口');
        key(host,'keydown',target);
        assert.equal(viewport.classList.contains('is-space-panning'),false,'Space 不进入画布抓手态');
        assert.equal(viewport.classList.contains('is-panning'),false,'Space 不触发画布平移');
        key(host,'keyup',target);
        assert.equal(viewport.classList.contains('is-space-panning'),false);
        const pointerId = 20+(expanded?1:0);
        pointer(host,'pointerdown',viewport,pointerId,{button:1,clientX:200,clientY:180});
        assert.ok(viewport.classList.contains('is-panning'),'中键启动画布抓手');
        pointer(host,'pointermove',viewport,pointerId,{button:1,clientX:240,clientY:210});
        assert.equal(host.document.querySelector('.asset-detail-media-marquee'),null,'中键抓手不退化成框选');
        pointer(host,'pointerup',viewport,pointerId,{button:1,clientX:240,clientY:210});
        assert.equal(viewport.classList.contains('is-panning'),false,'中键抬起后结束抓手态');
    }
});

test('重绘保留状态、卸载旧节点不误收起、关闭重开折叠，单媒体换素材保留状态', async t=>{
    const restoreTimers = trackTimers();
    const restoreImage = installImageLoader();
    const host = await createHost();
    const restoreDom = installReplaceWith(host.document);
    t.after(()=>{ host.dispose(); restoreDom(); restoreImage(); restoreTimers(); });
    const pair = [image('qin-695-render-current'),image('qin-695-render-next')];
    await openCanvas(host,pair,{referenceCanvasMode:true});
    let {root,toggle} = helpNodes(host);
    click(host,toggle);
    assert.equal(host.main.detailViewerState.mediaCanvasHelpExpanded,true);
    const oldRoot = root;
    await host.main.gwCall('preview','renderDetailViewer');
    ({root,toggle} = helpNodes(host));
    assert.notEqual(root,oldRoot,'完整重绘确实替换帮助栏节点');
    assert.ok(root.classList.contains('is-expanded'),'展开时同会话重绘保持展开');
    assert.equal(toggle.getAttribute('aria-expanded'),'true');
    host.document.dispatchEvent({type:'mouseleave',target:oldRoot,relatedTarget:root,clientX:20,clientY:20});
    host.document.dispatchEvent({type:'mouseleave',target:oldRoot,relatedTarget:null,clientX:20,clientY:20});
    assert.equal(host.main.detailViewerState.mediaCanvasHelpExpanded,true,'旧节点卸载产生的 leave 不清除会话状态');

    click(host,toggle);
    await host.main.gwCall('preview','renderDetailViewer');
    ({root,toggle} = helpNodes(host));
    assert.equal(host.main.detailViewerState.mediaCanvasHelpExpanded,false,'折叠时同会话重绘保持折叠');
    assert.equal(root.classList.contains('is-expanded'),false);
    click(host,host.document.querySelector('[data-detail-viewer-close]'));
    assert.equal(host.main.detailViewerState.open,false,'关闭按钮关闭查看器');
    await openCanvas(host,pair,{referenceCanvasMode:true});
    assert.equal(Object.hasOwn(host.main.detailViewerState,'mediaCanvasHelpExpanded'),false);
    assert.equal(helpNodes(host).toggle.getAttribute('aria-expanded'),'false','关闭后重新进入默认折叠');

    const next = image('qin-695-single-next');
    const singleItems = [image('qin-695-single-current'),next];
    await openCanvas(host,singleItems,{mediaCanvasItems:[singleItems[0]],referenceCanvasMode:true});
    ({root,toggle} = helpNodes(host));
    click(host,toggle);
    await host.main.gwCall('preview','navigateDetailPreview',1);
    assert.equal(host.main.detailViewerState.id,next.id);
    assert.equal(host.main.detailViewerState.mediaCanvasItems.length,1,'单对象详情走 replaceSingleMediaCanvas 路径');
    assert.equal(host.main.detailViewerState.mediaCanvasHelpExpanded,true,'同会话换素材保持展开');
    assert.equal(helpNodes(host).toggle.getAttribute('aria-expanded'),'true');

    await openCanvas(host,singleItems,{mediaCanvasItems:[singleItems[0]],referenceCanvasMode:true});
    assert.equal(helpNodes(host).toggle.getAttribute('aria-expanded'),'false');
    await host.main.gwCall('preview','navigateDetailPreview',1);
    assert.equal(Boolean(host.main.detailViewerState.mediaCanvasHelpExpanded),false,'缺席字段按折叠态保留');
    assert.equal(helpNodes(host).toggle.getAttribute('aria-expanded'),'false');
});

test('桩模块渲染参考图片、参考视频与详情画布的共用帮助栏结构', async t=>{
    const restoreTimers = trackTimers();
    const restoreImage = installImageLoader();
    const host = await createHost({theme:'dark'});
    const restoreDom = installReplaceWith(host.document);
    t.after(()=>{ host.dispose(); restoreDom(); restoreImage(); restoreTimers(); });
    const picture = image('qin-695-layout-picture');
    await openCanvas(host,[picture],{referenceCanvasMode:true});
    assert.equal(host.document.querySelector('[data-detail-media-canvas-viewport]').classList.contains('has-video-dock'),false,'参考图片没有视频停靠区');
    assert.ok(helpNodes(host).root,'参考图片渲染同一帮助栏');

    const movie = video('qin-695-layout-video');
    await openCanvas(host,[movie],{referenceCanvasMode:true});
    let viewport = host.document.querySelector('[data-detail-media-canvas-viewport]');
    assert.equal(viewport.classList.contains('has-video-dock'),true,'参考视频渲染视频停靠区');
    assert.ok(helpNodes(host).root,'参考视频渲染同一帮助栏');

    await openCanvas(host,[picture],{referenceCanvasMode:false});
    assert.equal(host.document.querySelector('[data-detail-media-canvas-viewport]'),null,'QIN-794 方案 A：单图默认进入轻量预览抽屉');
    const enterPictureCanvasBtn = host.document.querySelector('[data-detail-enter-reference-canvas]');
    assert.ok(enterPictureCanvasBtn,'轻量预览抽屉提供在参考画布中编排入口');
    host.document.dispatchEvent({type:'click',target:enterPictureCanvasBtn,preventDefault(){},stopPropagation(){}});
    await wait(15);
    viewport = host.document.querySelector('[data-detail-media-canvas-viewport]');
    assert.equal(viewport.classList.contains('has-video-dock'),false,'切入参考画布后详情媒体画布没有视频停靠区');
    assert.ok(helpNodes(host).root,'详情媒体画布复用同一帮助栏');

    const detailVideo = video('qin-695-layout-detail-video');
    await openCanvas(host,[detailVideo],{referenceCanvasMode:false});
    assert.equal(host.document.querySelector('[data-detail-media-canvas-viewport]'),null,'QIN-794 方案 A：单视频默认进入轻量预览抽屉');
    const enterVideoCanvasBtn = host.document.querySelector('[data-detail-enter-reference-canvas]');
    assert.ok(enterVideoCanvasBtn,'单视频轻量预览抽屉提供在参考画布中编排入口');
    host.document.dispatchEvent({type:'click',target:enterVideoCanvasBtn,preventDefault(){},stopPropagation(){}});
    await wait(15);
    viewport = host.document.querySelector('[data-detail-media-canvas-viewport]');
    assert.equal(viewport.classList.contains('has-video-dock'),true,'切入参考画布后详情视频画布有视频停靠区');
    assert.ok(helpNodes(host).root,'详情视频画布复用同一帮助栏结构');
});
});
