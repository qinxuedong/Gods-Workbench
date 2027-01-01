/** QIN-559：全屏浏览、视频帧步进与 Backquote 编辑手势。 */
import assert from 'node:assert/strict';
import path from 'node:path';
import { createAssetViewHost, wait } from './asset-view-harness.mjs';
import {readFileSync} from 'node:fs';
import {pathToFileURL} from 'node:url';
import test from 'node:test';

const MANAGER = [        '../../web/js/modules/asset-manager/registry-state.js', '../../web/js/modules/asset-manager/registry-index-jobs.js', '../../web/js/modules/asset-manager/registry-selection-group.js',
        '../../web/js/modules/asset-manager/registry-filters-folder.js', '../../web/js/modules/asset-manager/registry-events-click.js', '../../web/js/modules/asset-manager/registry-filters-font.js',
        '../../web/js/modules/asset-manager/registry-filters-version.js', '../../web/js/modules/asset-manager/registry-filters-board.js', '../../web/js/modules/asset-manager/registry-filters-detail.js',
        '../../web/js/modules/asset-manager/registry-events-structure.js', '../../web/js/modules/asset-manager/registry-filters-filter.js', '../../web/js/modules/asset-manager/registry-filters-tree.js',
        '../../web/js/modules/asset-manager/registry-filters-preview.js', '../../web/js/modules/asset-manager/registry-filters-facet.js', '../../web/js/modules/asset-manager/registry-filters-structure.js',
        '../../web/js/modules/asset-manager/registry-filters.js', '../../web/js/modules/asset-manager/registry-remote-actions.js', '../../web/js/modules/asset-manager/registry-directory-settings.js',
        '../../web/js/modules/asset-manager/registry-grid-tree.js', '../../web/js/modules/asset-manager/registry-tree-board.js', '../../web/js/modules/asset-manager/registry-tree-folder.js',
        '../../web/js/modules/asset-manager/registry-tree-group.js', '../../web/js/modules/asset-manager/registry-tree-rack.js', '../../web/js/modules/asset-manager/registry-tree.js',
        '../../web/js/modules/asset-manager/registry-filters-source.js', '../../web/js/modules/asset-manager/registry-grid-query.js', '../../web/js/modules/asset-manager/registry-grid.js',
        '../../web/js/modules/asset-manager/registry-helpers.js', '../../web/js/modules/asset-manager/registry-selection-board.js', '../../web/js/modules/asset-manager/registry-grid-group.js',
        '../../web/js/modules/asset-manager/image-codec-fallback.js', '../../web/js/modules/asset-manager/registry-selection.js', '../../web/js/modules/asset-manager/registry-filters-virtual.js',
        '../../web/js/modules/asset-manager/registry-grid-board.js', '../../web/js/modules/asset-manager/registry-tree-tree.js', '../../web/js/modules/asset-manager/registry-filters-group.js',
        '../../web/js/modules/asset-manager/registry-filters-rack.js', '../../web/js/modules/asset-manager/registry-events.js', '../../web/js/modules/asset-manager/registry-tree-query.js',
        '../../web/js/modules/asset-manager/domain-gate.js', '../../web/js/modules/asset-manager/registry-grid-folder.js', '../../web/js/modules/asset-manager/registry-grid-structure.js',
        '../../web/js/modules/asset-manager/registry-events-source.js', '../../web/js/modules/asset-manager/registry-grid-source.js', '../../web/js/modules/asset-manager/registry-filters-query.js',
        '../../web/js/modules/asset-manager/registry-events-tag.js', '../../web/js/modules/asset-manager/registry-filters-list.js', '../../web/js/modules/asset-manager/detail-drawer.js',
        '../../web/js/modules/asset-manager/registry-events-tree.js', '../../web/js/modules/asset-manager/registry-events-board.js', '../../web/js/modules/asset-manager/registry-state-structure.js',
        '../../web/js/modules/asset-manager/registry-tree-structure.js', '../../web/js/modules/asset-manager/registry-events-folder.js', '../../web/js/modules/asset-manager/registry-events-query.js',
        '../../web/js/modules/asset-manager/registry-render.js', '../../web/js/modules/asset-manager/registry-events-preview.js', '../../web/js/modules/asset-manager/registry-session.js',
        '../../web/js/modules/asset-manager/registry-state-group.js', '../../web/js/modules/asset-manager/preview.js', '../../web/js/modules/asset-manager/preview-audio.js', '../../web/js/modules/asset-manager/preview-batch-jobs.js', '../../web/js/modules/asset-manager/preview-comfy.js', '../../web/js/modules/asset-manager/preview-document-render.js', '../../web/js/modules/asset-manager/preview-document.js', '../../web/js/modules/asset-manager/preview-events-actions.js', '../../web/js/modules/asset-manager/preview-events-render.js', '../../web/js/modules/asset-manager/preview-events.js', '../../web/js/modules/asset-manager/preview-image-editor-render.js', '../../web/js/modules/asset-manager/preview-image-editor.js', '../../web/js/modules/asset-manager/preview-image.js', '../../web/js/modules/asset-manager/preview-inspector-actions.js', '../../web/js/modules/asset-manager/preview-inspector-controls.js', '../../web/js/modules/asset-manager/preview-inspector-render.js', '../../web/js/modules/asset-manager/preview-inspector.js', '../../web/js/modules/asset-manager/preview-lightbox.js', '../../web/js/modules/asset-manager/preview-state.js', '../../web/js/modules/asset-manager/preview-video-actions.js', '../../web/js/modules/asset-manager/preview-video-render.js', '../../web/js/modules/asset-manager/preview-video-storyboard-render.js', '../../web/js/modules/asset-manager/preview-video-storyboard.js', '../../web/js/modules/asset-manager/preview-video.js', '../../web/js/modules/asset-manager/coverflow-bridge.js'].map((rel) => readFileSync(new URL(rel, import.meta.url), 'utf8')).join('\n');
// 【QIN-653 AC5】快捷键提示随底部冗余区一起移除，键盘行为仍由下面的事件绑定断言覆盖。
const PREVIEW = ['../../web/js/modules/asset-manager/preview.js', '../../web/js/modules/asset-manager/preview-audio.js', '../../web/js/modules/asset-manager/preview-batch-jobs.js', '../../web/js/modules/asset-manager/preview-comfy.js', '../../web/js/modules/asset-manager/preview-document-render.js', '../../web/js/modules/asset-manager/preview-document.js', '../../web/js/modules/asset-manager/preview-events-actions.js', '../../web/js/modules/asset-manager/preview-events-render.js', '../../web/js/modules/asset-manager/preview-events.js', '../../web/js/modules/asset-manager/preview-image-editor-render.js', '../../web/js/modules/asset-manager/preview-image-editor.js', '../../web/js/modules/asset-manager/preview-image.js', '../../web/js/modules/asset-manager/preview-inspector-actions.js', '../../web/js/modules/asset-manager/preview-inspector-controls.js', '../../web/js/modules/asset-manager/preview-inspector-render.js', '../../web/js/modules/asset-manager/preview-inspector.js', '../../web/js/modules/asset-manager/preview-lightbox.js', '../../web/js/modules/asset-manager/preview-state.js', '../../web/js/modules/asset-manager/preview-video-actions.js', '../../web/js/modules/asset-manager/preview-video-render.js', '../../web/js/modules/asset-manager/preview-video-storyboard-render.js', '../../web/js/modules/asset-manager/preview-video-storyboard.js', '../../web/js/modules/asset-manager/preview-video.js'].map((rel) => readFileSync(new URL(rel, import.meta.url), 'utf8')).join('\n');
const COVERFLOW = readFileSync(new URL('../../web/js/modules/asset-manager/coverflow.js', import.meta.url), 'utf8');
const GUIDE = readFileSync(new URL('../../docs/guides/KEYBOARD-SHORTCUTS.md', import.meta.url), 'utf8');

function functionSource(source, name){
    let start = source.indexOf(`function ${name}(`);
    if(start < 0) start = source.indexOf(`async function ${name}(`);
    assert.ok(start >= 0, `缺少函数：${name}`);
    const open = source.indexOf('{', source.indexOf(')', start));
    let depth = 0;
    for(let index = open; index < source.length; index += 1){
        if(source[index] === '{') depth += 1;
        else if(source[index] === '}'){
            depth -= 1;
            if(depth === 0) return source.slice(start, index + 1);
        }
    }
    assert.fail(`函数未闭合：${name}`);
}

function keyEvent(key, code='Backquote', target=null){
    return {
        type:'keydown', key, code, target,
        repeat:false, ctrlKey:false, metaKey:false, altKey:false, isComposing:false,
        defaultPrevented:false, prevented:false, stopped:false,
        preventDefault(){ this.defaultPrevented = true; this.prevented = true; },
        stopPropagation(){ this.stopped = true; },
    };
}
function dispatchBubbling(document,target,event){
    event.target=target;
    let current=target;
    while(current){
        current.dispatchEvent(event);
        if(event.stopped || current===document) break;
        current=current.parentNode || document;
    }
    return event;
}
function trackTimers(){
    const originalTimeout=globalThis.setTimeout;
    const originalInterval=globalThis.setInterval;
    const timeouts=new Set();
    const intervals=new Set();
    globalThis.setTimeout=(...args)=>{const id=originalTimeout(...args);timeouts.add(id);return id;};
    globalThis.setInterval=(...args)=>{const id=originalInterval(...args);id?.unref?.();intervals.add(id);return id;};
    return ()=>{
        for(const id of timeouts) clearTimeout(id);
        for(const id of intervals) clearInterval(id);
        globalThis.setTimeout=originalTimeout;
        globalThis.setInterval=originalInterval;
    };
}
function normalizeSelectorCombinators(document){
    const prototype=Object.getPrototypeOf(document.body);
    const query=prototype.querySelector;
    const queryAll=prototype.querySelectorAll;
    const normalize=selector=>String(selector).replace(/\s*>\s*/g,'>');
    prototype.querySelector=function(selector){return query.call(this,normalize(selector));};
    prototype.querySelectorAll=function(selector){return queryAll.call(this,normalize(selector));};
    return ()=>{prototype.querySelector=query;prototype.querySelectorAll=queryAll;};
}

function installFakeMediaPlayback(media, paused=true){
    media.paused=paused;
    media.ended=false;
    media.error=null;
    media.playCalls=0;
    media.pauseCalls=0;
    media.play=()=>{ media.playCalls+=1; media.paused=false; media.ended=false; return Promise.resolve(); };
    media.pause=()=>{ media.pauseCalls+=1; media.paused=true; };
    return media;
}

test('资产库 Backquote 不再使用双击识别窗口', () => {
    assert.doesNotMatch(MANAGER, /detailBackquoteTappedTwice|DETAIL_BACKQUOTE_DOUBLE_TAP_MS/);
    assert.match(MANAGER, /if\(detailToggleShortcut && !keyboardEditing\)[\s\S]*?if\(event\.repeat\) return;[\s\S]*?if\(detailViewerState\.open\)\{\s*closeDetailPreview\(\)/);
});

test('全屏 Coverflow 的 Backquote 不进入编辑，F 与 Escape 退出', async () => {
    const prevSetInterval = globalThis.setInterval;
    const prevSetTimeout = globalThis.setTimeout;
    const intervals = new Set();
    const timeouts = new Set();
    globalThis.setInterval = (...args) => { const id = prevSetInterval(...args); id?.unref?.(); intervals.add(id); return id; };
    globalThis.setTimeout = (...args) => { const id = prevSetTimeout(...args); timeouts.add(id); return id; };
    const host = await createAssetViewHost({tab:'local'});
    const StubProto = Object.getPrototypeOf(host.document.body);
    const origAppend = StubProto.append;
    if(typeof StubProto.append !== 'function'){
        StubProto.append = function(...nodes){
            nodes.forEach(n => this.appendChild(typeof n === 'string' ? host.document.createTextNode(n) : n));
        };
    }
    const prevFloating = globalThis.window.FloatingDismissal;
    globalThis.window.FloatingDismissal = null;
    try {
        await import(pathToFileURL(path.join(host.tree, 'web/js/modules/asset-manager/coverflow.js')).href);
        let editCount = 0;
        let closeCount = 0;
        globalThis.window.addEventListener('gw:asset-coverflow-request-edit', () => { editCount += 1; });
        globalThis.window.addEventListener('gw:asset-coverflow-closed', () => { closeCount += 1; });

        globalThis.window.dispatchEvent(new globalThis.window.CustomEvent('gw:asset-coverflow-open', {
            detail:{
                mode:'fullscreen', source:'registry', scope:'library',
                assets:[{id:'asset-1', name:'shot-1.png', kind:'image', url:'/assets/shot-1.png'}],
                currentAssetId:'asset-1',
            },
        }));
        await wait(20);
        const surface = host.document.querySelector('[data-gw-coverflow="fullscreen"]');
        assert.ok(surface);
        const tap = keyEvent('`', 'Backquote', surface);
        surface.dispatchEvent(tap);
        assert.equal(editCount, 0);
        assert.equal(tap.prevented, true);
        surface.dispatchEvent(keyEvent('`', 'Backquote', surface));
        assert.equal(editCount, 0);

        surface.dispatchEvent(keyEvent('f', 'KeyF', surface));
        await wait(20);
        assert.equal(closeCount, 1);

        globalThis.window.dispatchEvent(new globalThis.window.CustomEvent('gw:asset-coverflow-open', {
            detail:{
                mode:'fullscreen', source:'registry', scope:'library',
                assets:[{id:'asset-1', name:'shot-1.png', kind:'image', url:'/assets/shot-1.png'}],
                currentAssetId:'asset-1',
            },
        }));
        await wait(20);
        const surface2 = host.document.querySelector('[data-gw-coverflow="fullscreen"]');
        surface2.dispatchEvent(keyEvent('Escape', 'Escape', surface2));
        await wait(20);
        assert.equal(closeCount, 2);
        assert.match(COVERFLOW, /assets:\s*view\.items\.map\(value => value\.raw\)/);
    } finally {
        globalThis.window.FloatingDismissal = prevFloating;
        if(origAppend) StubProto.append = origAppend; else delete StubProto.append;
        for(const id of intervals) clearInterval(id);
        for(const id of timeouts) clearTimeout(id);
        globalThis.setInterval = prevSetInterval;
        globalThis.setTimeout = prevSetTimeout;
        host.dispose();
    }
});

test('QIN-683：视频卡片与 Space 播控/中键抓手通过真实产品 DOM 同步', async () => {
    const restoreTimers=trackTimers();
    const previousCss=globalThis.CSS;
    globalThis.CSS={escape:value=>String(value).replace(/[^a-zA-Z0-9_-]/g,'\\$&')};
    const host=await createAssetViewHost({
        tab:'registry',
        fetchImpl:async()=>({ok:true,status:200,json:async()=>({asset:{},versions:[],items:[],total:0,roots:[]})}),
    });
    const restoreSelectors=normalizeSelectorCombinators(host.document);
    const nodePrototype=Object.getPrototypeOf(host.document.body);
    const originalReplaceWith=nodePrototype.replaceWith;
    if(typeof originalReplaceWith!=='function') nodePrototype.replaceWith=function(...nodes){
        const parent=this.parentNode;
        if(!parent || !Array.isArray(parent.childNodes)) return;
        const index=parent.childNodes.indexOf(this);
        if(index<0) return;
        const replacements=nodes.map(node=>typeof node==='string' ? host.document.createTextNode(node) : node);
        this.parentNode=null;
        replacements.forEach(node=>{node.parentNode=parent;});
        parent.childNodes.splice(index,1,...replacements);
    };
    try{
        const items=[
            {id:'qin-683-landscape',asset_id:'qin-683-landscape',name:'landscape.mp4',kind:'video',mime_type:'video/mp4',url:'/media/landscape.mp4',media_url:'/media/landscape.mp4',duration:90,metadata:{width:1920,height:1080,frame_rate:24}},
            {id:'qin-683-portrait',asset_id:'qin-683-portrait',name:'portrait.mp4',kind:'video',mime_type:'video/mp4',url:'/media/portrait.mp4',media_url:'/media/portrait.mp4',duration:60,metadata:{width:1080,height:1920,frame_rate:30}},
        ];
        host.main.setRegistryAssets(items);
        await host.main.gwCall('preview','showDetailPreview','registry',items[0].id,{
            items,mediaCanvasItems:items,referenceCanvasMode:true,
        });
        await wait(30);
        const state=host.main.detailViewerState;
        const doc=host.document;
        const layoutBefore=JSON.stringify(state.mediaCanvasLayout);
        let firstNode=doc.querySelector(`[data-detail-media-canvas-node="${items[0].id}"]`);
        const firstCard=firstNode?.querySelector('[data-detail-video-player-card]');
        assert.ok(firstCard,'活动且选中的视频节点渲染一体化播放器卡片');
        assert.ok(firstCard.querySelector('[data-detail-video-player-window] video'),'复用现有 video 元素并放在卡内画面窗口');
        assert.equal(firstNode.querySelectorAll('[data-detail-video-controls]').length,1);
        assert.equal(doc.querySelectorAll('[data-detail-video-player-card]').length,2,'画布中的每条视频都常驻完整播放器卡片');
        assert.ok(firstCard.querySelector('[data-detail-video-action="stop"]'));
        for(const action of ['set-in','set-out','clear-range','clip-file','clip-library','frame-file','frame-library','frame-copy','transcribe']){
            assert.ok(firstCard.querySelector(`[data-detail-video-action="${action}"]`),`卡片保留 ${action} 控件`);
        }
        assert.equal(firstCard.querySelector('[data-detail-video-action="jump-in"]'),null,'移除独立入点跳转按钮');
        assert.equal(firstCard.querySelector('[data-detail-video-action="jump-out"]'),null,'移除独立出点跳转按钮');
        assert.equal(firstCard.querySelector('[data-detail-video-action="jump-start"]'),null,'移除跳到开头按钮');
        assert.equal(firstCard.querySelector('[data-detail-video-action="jump-end"]'),null,'移除跳到片尾按钮');
        assert.equal(firstCard.querySelectorAll('[data-detail-video-action="rate-preset"]').length,4,'显示四档常用倍速');
        assert.ok(firstCard.querySelector('[data-detail-video-remaining]'),'显示剩余时间');
        assert.match(firstCard.textContent,/FEED：-/);
        assert.match(firstCard.textContent,/GENLOCK：-/);
        assert.match(firstCard.textContent,/BUFFER：-ms（-DROPS）/);
        assert.equal(firstNode.querySelector('[data-detail-video-dock]'),firstCard,'画面与控件共用同一张卡片，不再另挂下方 dock');

        const viewport=doc.querySelector('[data-detail-media-canvas-viewport]');
        viewport.clientWidth=724;
        viewport.clientHeight=700;
        state.mediaCanvasScale=0.5;
        state.mediaCanvasX=0;
        state.mediaCanvasY=0;
        await host.main.gwCall('preview','positionDetailMediaVideoDock');
        assert.equal(firstCard.style.width,`${state.mediaCanvasLayout[items[0].id].width+30}px`,'播放器外壳以未选中视频画面宽度加机壳边距固定尺寸');
        assert.equal(firstCard.style.transform,'none','播放器不反向抵消画布缩放，随画布一起缩放');
        assert.equal(firstCard.querySelector('[data-detail-video-player-window]').style.height,'','画面比例由 CSS aspect-ratio 保持 16:9');
        assert.equal(firstCard.style.maxHeight,'none','完整播放器卡片不受视口高度裁切');
        assert.equal(firstCard.style.overflowY,'visible','控制区不在卡片内部滚动裁切');
        assert.equal(firstCard.style.overflowX,'visible','适配后控件不被水平方向裁切');
        assert.equal(JSON.stringify(state.mediaCanvasLayout),layoutBefore,'自适应显示尺寸不得写回 mediaCanvasLayout');

        state.mediaCanvasSelectedIds=new Set([items[1].id]);
        state.mediaCanvasSelectionOrder=[items[1].id];
        state.mediaCanvasActiveId=items[1].id;
        state.index=1;
        state.id=items[1].id;
        await host.main.gwCall('preview','renderDetailViewer');
        await wait(20);
        assert.equal(doc.querySelectorAll('[data-detail-video-player-card]').length,2,'切换选中对象后所有播放器卡片都保留');
        firstNode=doc.querySelector(`[data-detail-media-canvas-node="${items[0].id}"]`);
        const secondNode=doc.querySelector(`[data-detail-media-canvas-node="${items[1].id}"]`);
        const secondVideo=installFakeMediaPlayback(secondNode.querySelector('video.asset-detail-player'));
        const firstVideo=installFakeMediaPlayback(doc.querySelector(`[data-detail-media-canvas-node="${items[0].id}"] video.asset-detail-player`));
        const secondCard=secondNode.querySelector('[data-detail-video-player-card]');
        assert.equal(secondCard.style.width,`${state.mediaCanvasLayout[items[1].id].width+30}px`,'切换选中视频时保持各自未选中画面尺寸');
        assert.equal(secondCard.querySelector('[data-detail-video-action="jump-in"]'),null,'新视频不渲染独立入点跳转按钮');
        assert.equal(secondCard.querySelector('[data-detail-video-action="jump-out"]'),null,'新视频不渲染独立出点跳转按钮');
        secondVideo.duration=90;
        state.videoRanges={...state.videoRanges,[items[1].id]:{inPoint:12,outPoint:42,rate:1}};
        const videoAction=action=>secondCard.querySelector(`[data-detail-video-action="${action}"]`) || {dataset:{detailVideoAction:action,detailVideoFor:items[1].id},closest:()=>secondCard};
        secondVideo.currentTime=55;
        await host.main.gwCall('preview','handleDetailVideoControl',videoAction('jump-start'));
        assert.equal(secondVideo.currentTime,0,'开头跳转不离开当前视频时间轴');
        await host.main.gwCall('preview','handleDetailVideoControl',videoAction('jump-in'));
        assert.equal(secondVideo.currentTime,12,'入点跳转定位到当前视频入点');
        await host.main.gwCall('preview','handleDetailVideoControl',videoAction('jump-out'));
        assert.equal(secondVideo.currentTime,42,'出点跳转定位到当前视频出点');
        await host.main.gwCall('preview','handleDetailVideoControl',videoAction('jump-end'));
        assert.equal(secondVideo.currentTime,90,'片尾跳转定位到当前视频末尾');
        secondVideo.paused=false;
        await host.main.gwCall('preview','handleDetailVideoControl',videoAction('stop'));
        assert.equal(secondVideo.paused,true,'停止先暂停当前视频');
        assert.equal(secondVideo.currentTime,12,'停止回到已设入点');
        await host.main.gwCall('preview','handleDetailVideoControl',videoAction('rate-preset'));
        assert.equal(secondVideo.playbackRate,0.5,'可见倍速预设直接设置播放速率');
        await host.main.gwCall('preview','handleDetailVideoControl',videoAction('rate-up'));
        assert.equal(secondVideo.playbackRate,0.6,'预设仍保留 0.1 步进倍速');
        const activeIdBefore=state.mediaCanvasActiveId;
        const press=keyEvent(' ','Space',secondNode);
        doc.dispatchEvent(press);
        assert.equal(press.prevented,true,'活动视频节点上的 Space 被播放器路由接管');
        assert.equal(firstVideo.playCalls,0,'短按只在松键时执行');
        doc.dispatchEvent({type:'keyup',key:' ',code:'Space',target:secondNode});
        await wait(10);
        assert.equal(secondVideo.playCalls,1,'短按播放当前活动且选中的视频');
        assert.equal(state.mediaCanvasActiveId,activeIdBefore,'Space 播控保持当前活动选择');

        const unselectedPress=keyEvent(' ','Space',firstNode);
        doc.dispatchEvent(unselectedPress);
        doc.dispatchEvent({type:'keyup',key:' ',code:'Space',target:firstNode});
        assert.equal(firstVideo.playCalls,0,'焦点在未选中视频节点时不播控该节点');
        assert.equal(secondVideo.paused,false,'未选中节点 Space 不暂停活动视频');

        doc.dispatchEvent({type:'play',target:secondVideo});
        const secondCardNode=doc.querySelector(`[data-detail-media-canvas-node="${items[1].id}"]`);
        assert.ok(secondCardNode.classList.contains('is-video-playing'),'原生 play 事件同步节点播放状态');
        const secondVideoWindow=secondCardNode.querySelector('[data-detail-video-player-window]');
        assert.ok(secondVideoWindow,'测试视频位于播放器画面窗口');
        doc.dispatchEvent({type:'pointerover',target:secondVideoWindow});
        assert.ok(!secondCardNode.classList.contains('is-video-center-play-revealed'),'播放中指针悬停不显示中央暂停键');
        doc.dispatchEvent({type:'pointerout',target:secondVideoWindow,relatedTarget:null});
        assert.ok(!secondCardNode.classList.contains('is-video-center-play-revealed'),'指针离开后暂停键仍保持隐藏');

        doc.dispatchEvent({type:'keydown',key:' ',code:'Space',target:secondNode,repeat:false,ctrlKey:false,metaKey:false,altKey:false,isComposing:false,preventDefault(){},stopPropagation(){}});
        doc.dispatchEvent({type:'keyup',key:' ',code:'Space',target:secondNode});
        await wait(10);
        assert.equal(secondVideo.paused,true,'再次短按暂停视频');

        secondVideo.paused=false;
        doc.dispatchEvent({type:'play',target:secondVideo});
        const activeViewport=doc.querySelector('[data-detail-media-canvas-viewport]');
        doc.dispatchEvent({type:'keydown',key:' ',code:'Space',target:secondNode,repeat:false,ctrlKey:false,metaKey:false,altKey:false,isComposing:false,preventDefault(){},stopPropagation(){}});
        await wait(320);
        assert.ok(!activeViewport.classList.contains('is-panning'),'长按 Space 不启动画布抓手');
        assert.equal(secondVideo.paused,false,'Space 长按时仍只控制播放状态');
        doc.dispatchEvent({type:'keyup',key:' ',code:'Space',target:secondNode});
        await wait(10);
        assert.ok(!activeViewport.classList.contains('is-panning'),'松开 Space 后画布仍非抓手状态');
        assert.equal(secondVideo.paused,true,'长按释放仍执行 Space 播放/暂停切换');

        secondVideo.playCalls=0;
        doc.fullscreenElement=secondVideo;
        const fullscreenDown=keyEvent(' ','Space',secondVideo);
        doc.dispatchEvent(fullscreenDown);
        assert.equal(fullscreenDown.prevented,true,'HTML media element 全屏时由当前活动表面接管 Space');
        doc.dispatchEvent({type:'keyup',key:' ',code:'Space',target:secondVideo});
        assert.equal(secondVideo.playCalls,1,'视频元素全屏短按播放当前视频');
        doc.fullscreenElement=null;
    } finally {
        restoreSelectors();
        if(originalReplaceWith) nodePrototype.replaceWith=originalReplaceWith; else delete nodePrototype.replaceWith;
        host.dispose();
        if(previousCss===undefined) delete globalThis.CSS; else globalThis.CSS=previousCss;
        restoreTimers();
    }
});

test('QIN-683：嵌入式 Coverflow 将视频 Space 交给播放器路由', async()=>{
    const restoreTimers=trackTimers();
    const host=await createAssetViewHost({tab:'local'});
    const bodyProto=Object.getPrototypeOf(host.document.body);
    const originalAppend=bodyProto.append;
    if(typeof originalAppend!=='function') bodyProto.append=function(...nodes){
        nodes.forEach(node=>this.appendChild(typeof node==='string' ? host.document.createTextNode(node) : node));
    };
    try{
        await import(pathToFileURL(path.join(host.tree,'web/js/modules/asset-manager/coverflow.js')).href);
        const mount=host.document.createElement('div');
        mount.dataset.detailMediaCoverflow='';
        host.document.body.appendChild(mount);
        globalThis.window.dispatchEvent(new globalThis.window.CustomEvent('gw:asset-coverflow-open',{
            detail:{mode:'editor',source:'registry',scope:'library',host:'[data-detail-media-coverflow]',assets:[{id:'qin-683-coverflow-video',name:'flow.mp4',kind:'video',url:'/media/flow.mp4'}],currentAssetId:'qin-683-coverflow-video'},
        }));
        await wait(20);
        const surface=host.document.querySelector('[data-gw-coverflow="editor"]');
        const slide=surface?.querySelector('[data-gw-coverflow-slide].is-current');
        const videoElement=slide?.querySelector('video[data-gw-coverflow-media="video"]');
        assert.ok(surface && slide && videoElement,'嵌入式 Coverflow 当前视频由真实产品模块渲染');
        const video=installFakeMediaPlayback(videoElement);
        const down=dispatchBubbling(host.document,slide,keyEvent(' ','Space',slide));
        assert.equal(down.stopped,false,'Coverflow 不拦截 Space 冒泡');
        assert.equal(video.playCalls,0,'Space keydown 不在松键前提前切换');
        dispatchBubbling(host.document,slide,{type:'keyup',key:' ',code:'Space',target:slide,stopped:false,preventDefault(){},stopPropagation(){this.stopped=true;}});
        assert.equal(video.playCalls,1,'嵌入式 Coverflow 当前视频短按播放');
        dispatchBubbling(host.document,slide,keyEvent(' ','Space',slide));
        dispatchBubbling(host.document,slide,{type:'keyup',key:' ',code:'Space',target:slide,stopped:false,preventDefault(){},stopPropagation(){this.stopped=true;}});
        assert.equal(video.paused,true,'再次短按暂停 Coverflow 视频');

        globalThis.window.dispatchEvent(new globalThis.window.CustomEvent('gw:asset-coverflow-close',{detail:{mode:'editor'}}));
        globalThis.window.dispatchEvent(new globalThis.window.CustomEvent('gw:asset-coverflow-open',{
            detail:{mode:'fullscreen',source:'registry',scope:'library',assets:[{id:'qin-683-coverflow-fullscreen-video',name:'flow-fullscreen.mp4',kind:'video',url:'/media/flow-fullscreen.mp4'}],currentAssetId:'qin-683-coverflow-fullscreen-video'},
        }));
        await wait(20);
        const fullscreenSurface=host.document.querySelector('[data-gw-coverflow="fullscreen"]');
        const fullscreenSlide=fullscreenSurface?.querySelector('[data-gw-coverflow-slide].is-current');
        const fullscreenVideoElement=fullscreenSlide?.querySelector('video[data-gw-coverflow-media="video"]');
        assert.ok(fullscreenSurface && fullscreenSlide && fullscreenVideoElement,'全屏 Coverflow 当前视频由产品模块渲染');
        const fullscreenVideo=installFakeMediaPlayback(fullscreenVideoElement);
        dispatchBubbling(host.document,fullscreenSlide,keyEvent(' ','Space',fullscreenSlide));
        dispatchBubbling(host.document,fullscreenSlide,{type:'keyup',key:' ',code:'Space',target:fullscreenSlide,stopped:false,preventDefault(){},stopPropagation(){this.stopped=true;}});
        assert.equal(fullscreenVideo.playCalls,1,'全屏 Coverflow 视频短按播放');
        dispatchBubbling(host.document,fullscreenSlide,keyEvent(' ','Space',fullscreenSlide));
        dispatchBubbling(host.document,fullscreenSlide,{type:'keyup',key:' ',code:'Space',target:fullscreenSlide,stopped:false,preventDefault(){},stopPropagation(){this.stopped=true;}});
        assert.equal(fullscreenVideo.paused,true,'全屏 Coverflow 视频再次短按暂停');
    } finally {
        globalThis.window.dispatchEvent(new globalThis.window.CustomEvent('gw:asset-coverflow-close',{detail:{mode:'editor'}}));
        globalThis.window.dispatchEvent(new globalThis.window.CustomEvent('gw:asset-coverflow-close',{detail:{mode:'fullscreen'}}));
        host.dispose();
        if(originalAppend) bodyProto.append=originalAppend; else delete bodyProto.append;
        restoreTimers();
    }
});

test('画布 F 使用选择集，视频 A/D 逐帧且 F 切换全屏', () => {
    const selection = functionSource(MANAGER, 'detailMediaCanvasSelectedCoverflowAssets');
    const openSelection = functionSource(MANAGER, 'openDetailMediaCanvasSelectionCoverflow');
    const toggleFullscreen = functionSource(MANAGER, 'toggleDetailVideoFullscreen');
    assert.match(selection, /detailMediaCanvasExpandedObjectIds\(detailMediaCanvasSelectionOrder\(\)\)/);
    assert.match(openSelection, /mode:'fullscreen'/);
    assert.match(openSelection, /assets,/);
    assert.match(openSelection, /currentAssetId,/);
    assert.doesNotMatch(MANAGER, /hasCanvasFullscreenSelection/);
    assert.match(MANAGER, /gwCall\('preview', 'stepDetailVideoFrame', key === 'd' \? 1 : -1\)/);
    assert.match(MANAGER, /detailMediaCanvasSelectedCoverflowAssets\(\)\.length <= 1\)\)\{\s*event\.preventDefault\(\);\s*gwCall\('preview', 'toggleDetailVideoFullscreen'\)/);
    assert.match(MANAGER, /key === 'f'\)\{\s*event\.preventDefault\(\);\s*gwCall\('preview', 'toggleDetailVideoFullscreen'\)/);
    assert.match(toggleFullscreen, /document\.fullscreenElement === video/);
    assert.match(PREVIEW, /data-detail-video-action="set-in"/);
    assert.match(PREVIEW, /data-detail-video-action="set-out"/);
    assert.doesNotMatch(PREVIEW, /data-detail-video-action="previous-frame"|data-detail-video-action="next-frame"/);
    assert.doesNotMatch(PREVIEW, /<kbd>A<\/kbd><kbd>D<\/kbd> 上一帧 \/ 下一帧/);
    assert.doesNotMatch(PREVIEW, /<kbd>F<\/kbd> 切换全屏/);
    assert.match(PREVIEW, /data-detail-video-action="toggle-rate-menu"/);
    assert.match(PREVIEW, /data-detail-video-action="rate-preset"/);
    assert.doesNotMatch(PREVIEW, /data-detail-video-action="rate-reset"/);
    assert.match(PREVIEW, /const presetRates=\{'1':\.5,'2':1,'3':1\.5,'4':2\}/);
    assert.match(MANAGER, /title="减速 0\.1 倍（X）"/);
    assert.match(MANAGER, /title="加速 0\.1 倍（C）"/);
});

test('图像编辑器单次 Backquote 返回预览，指南同步', () => {
    const closeEditor = functionSource(MANAGER, 'closeDetailImageEditor');
    const restoreView = functionSource(MANAGER, 'restoreDetailImageEditorCoverflow');
    const loadText = functionSource(MANAGER, 'loadDetailViewerText');
    assert.match(closeEditor, /restoreDetailImageEditorCoverflow\(state\)/);
    assert.match(restoreView, /gw:asset-coverflow-open/);
    assert.match(loadText, /detailTextVersionParams\(item\)\.query/);
    assert.match(loadText, /params\.set\('limit', String\(4 \* 1024 \* 1024\)\)/);
    assert.match(loadText, /assetManagerApi\.getAssetContent\(params\.toString\(\)\)/);
    assert.match(loadText, /typeof data\.content !== 'string'/);
    assert.match(MANAGER, /gwCall\('preview', 'requestCloseDetailImageEditor', '返回素材预览'\)/);
    assert.match(MANAGER, /gwCall\('preview', 'exitDetailTextEditFromBackquote'/);
    assert.doesNotMatch(MANAGER, /detailTextEditorBackquoteInput/);
    assert.doesNotMatch(GUIDE, /500ms 内双击/);
    assert.match(MANAGER, /const registryFullscreenShortcut = event\.key === 'Enter'[\s\S]*?!event\.ctrlKey && !event\.metaKey && !event\.altKey/);
    // QIN-570：F 改为真全屏查看，Enter 保持 Coverflow，指南拆行
    assert.match(GUIDE, /`F` \| 真全屏查看当前选中图片\/视频/);
    assert.match(GUIDE, /`Enter` \| 打开当前选中图片\/视频的 Coverflow 轮播/);
    assert.match(GUIDE, /即时打开或关闭当前素材预览/);
    assert.match(GUIDE, /`A` \/ `D`/);
});
