/** QIN-683：从真实画布资产入口验证选中切换与 Space 播控路由。 */
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { createAssetViewHost, wait } from './qin-602-asset-view-harness.mjs';
import {readCssAggregate} from './css-aggregate.mjs';

const ASSET_MANAGER_CSS = readCssAggregate(new URL('../../web/css/pages/asset-manager.css', import.meta.url));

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

function normalizeSelectorCombinators(document){
    const prototype=Object.getPrototypeOf(document.body);
    const query=prototype.querySelector,queryAll=prototype.querySelectorAll;
    const normalize=selector=>String(selector).replace(/\s*>\s*/g,'>');
    prototype.querySelector=function(selector){return query.call(this,normalize(selector));};
    prototype.querySelectorAll=function(selector){return queryAll.call(this,normalize(selector));};
    return ()=>{prototype.querySelector=query;prototype.querySelectorAll=queryAll;};
}

function uiEvent(type,values={}){
    return {
        type,repeat:false,ctrlKey:false,metaKey:false,altKey:false,isComposing:false,
        preventDefault(){this.defaultPrevented=true;},
        stopPropagation(){this.stopped=true;},
        stopImmediatePropagation(){this.stopped=true;},
        ...values,
    };
}

function installPlayback(media){
    media.paused=true;
    media.ended=false;
    media.playCalls=0;
    media.pauseCalls=0;
    media.play=()=>{media.playCalls+=1;media.paused=false;return Promise.resolve();};
    media.pause=()=>{media.pauseCalls+=1;media.paused=true;};
    return media;
}

function installAudioContextMock(){
    const previousContext=globalThis.AudioContext;
    const instances=[];
    let analyserIndex=0;
    class FakeAnalyser{
        constructor(){this.fftSize=256;this.level=analyserIndex++===0?.5:.25;}
        connect(){}
        getFloatTimeDomainData(samples){samples.fill(this.level);}
    }
    class FakeAudioContext{
        constructor(){this.state='running';this.destination={kind:'speakers'};this.directConnections=[];this.gains=[];instances.push(this);}
        createMediaElementSource(){const context=this;return {connect(target){context.directConnections.push(target);}};}
        createChannelSplitter(){return {connect(){}};}
        createAnalyser(){return new FakeAnalyser();}
        createGain(){const gain={gain:{value:1},connect(){}};this.gains.push(gain);return gain;}
        resume(){return Promise.resolve();}
    }
    globalThis.AudioContext=FakeAudioContext;
    return {
        instances,
        restore(){
            if(previousContext===undefined) delete globalThis.AudioContext; else globalThis.AudioContext=previousContext;
        },
    };
}

function trackTimers(){
    const originalTimeout=globalThis.setTimeout;
    const originalInterval=globalThis.setInterval;
    const timeouts=new Set(),intervals=new Set();
    globalThis.setTimeout=(...args)=>{const id=originalTimeout(...args);timeouts.add(id);return id;};
    globalThis.setInterval=(...args)=>{const id=originalInterval(...args);id?.unref?.();intervals.add(id);return id;};
    return ()=>{
        for(const id of timeouts) clearTimeout(id);
        for(const id of intervals) clearInterval(id);
        globalThis.setTimeout=originalTimeout;
        globalThis.setInterval=originalInterval;
    };
}

function video(id,canvasId='reference-qin-683'){
    return {
        id,asset_id:id,canvas_id:canvasId,canvas_kind:'reference',kind:'video',
        mime_type:'video/mp4',name:`${id}.mp4`,url:`/media/${id}.mp4`,media_url:`/media/${id}.mp4`,
        duration:90,metadata:{width:1920,height:1080,frame_rate:24},
    };
}

test('QIN-683：参考画布点击选中后播放器跟随，Space 不抢图库且只播控活动选中视频',async()=>{
    const restoreTimers=trackTimers();
    const previousCss=globalThis.CSS;
    const audioMock=installAudioContextMock();
    globalThis.CSS={escape:value=>String(value).replace(/[^a-zA-Z0-9_-]/g,'\\$&')};
    const host=await createAssetViewHost({
        tab:'canvas-assets',
        fetchImpl:async()=>({ok:true,status:200,json:async()=>({items:[],total:0,roots:[],versions:[]})}),
    });
    const doc=host.document;
    const restoreSelectors=normalizeSelectorCombinators(doc);
    const nodePrototype=Object.getPrototypeOf(doc.body);
    const originalReplaceWith=nodePrototype.replaceWith;
    const originalAppend=nodePrototype.append;
    const originalFocus=nodePrototype.focus;
    const originalBlur=nodePrototype.blur;
    nodePrototype.focus=function(){doc.activeElement=this;};
    nodePrototype.blur=function(){if(doc.activeElement===this) doc.activeElement=null;};
    if(typeof originalAppend!=='function') nodePrototype.append=function(...nodes){nodes.forEach(node=>this.appendChild(typeof node==='string'?doc.createTextNode(node):node));};
    if(typeof originalReplaceWith!=='function') nodePrototype.replaceWith=function(...nodes){
        const parent=this.parentNode;
        if(!parent || !Array.isArray(parent.childNodes)) return;
        const index=parent.childNodes.indexOf(this);
        if(index<0) return;
        this.parentNode=null;
        const replacements=nodes.map(node=>typeof node==='string'?doc.createTextNode(node):node);
        replacements.forEach(node=>{node.parentNode=parent;});
        parent.childNodes.splice(index,1,...replacements);
    };
    try{
        const first=video('qin-683-video-first');
        const second=video('qin-683-video-second');
        second.metadata={width:1080,height:1920,frame_rate:24,video_segments:[
            {start_sec:15,summary:'第一段',tags:['街道'],transcript:[{start_sec:15,end_sec:22,text:'车辆驶过街道'}]},
            {start_sec:45,summary:'第二段',tags:['车辆']},
        ]};
        const third=video('qin-683-video-third');
        third.metadata={width:1920,height:1080,frame_rate:24,video_segments:[{start_sec:30,summary:'第三段'}]};
        const libraryOnly=video('qin-683-library-only','reference-library');
        host.main.setCanvasAssetsData({
            categories:[{id:'reference',name:'参考画布'}],
            canvases:[{id:'reference-qin-683',canvas_id:'reference-qin-683',kind:'reference',title:'QIN-683 参考画布'}],
            items:[first,second,third,libraryOnly],
        });
        host.main.setRegistryAssets([first,second,third,libraryOnly]);
        await host.setTab('canvas-assets');

        const entryCard=doc.querySelector(`[data-canvas-asset-card="${first.id}"]`);
        assert.ok(entryCard,'产品画布资产页呈现参考画布媒体卡片');
        dispatchBubbling(doc,entryCard,uiEvent('dblclick'));
        await wait(40);
        let state=host.main.detailViewerState;
        assert.equal(state.referenceCanvasMode,true,`点击画布资产进入产品参考画布查看器（open=${state.open}, source=${state.source}, type=${state.type}, canvasKind=${host.main.canvasAssetsData?.items?.[0]?.canvas_kind}）`);
        assert.equal(state.mediaCanvasActiveId,first.id,'产品入口以当前素材作为活动项');
        assert.equal(doc.querySelectorAll('[data-detail-video-player-card]').length,3,'同一画布的三条视频都常驻完整播放器卡');
        const initialVideoNodes=[...doc.querySelectorAll('[data-detail-media-canvas-world] .asset-detail-media-node.is-video')];
        assert.equal(initialVideoNodes.length,3,'同一画布中的三个视频节点都已渲染');
        initialVideoNodes.forEach(node=>{
            const style=node.getAttribute('style') || '';
            const width=Number(style.match(/(?:^|;)\s*width:([\d.]+)px/)?.[1]);
            const height=Number(style.match(/(?:^|;)\s*height:([\d.]+)px/)?.[1]);
            assert.ok(Math.abs(width/height-16/9)<.000001,`所有视频节点外框常驻 16:9（${node.dataset.detailMediaCanvasNode}: ${width}×${height}）`);
            assert.match(node.querySelector('[data-detail-video-frame]')?.getAttribute('style') || '',/aspect-ratio:\s*16\s*\/\s*9/,'每个视频都有常驻 16:9 画面框');
            const playerCard=node.querySelector('[data-detail-video-player-card]');
            assert.ok(playerCard,`每个视频都显示完整播放器卡（${node.dataset.detailMediaCanvasNode}）`);
            assert.equal(playerCard.dataset.detailVideoFor,node.dataset.detailMediaCanvasNode,'播放器卡控制其自身视频');
        });
        assert.match(ASSET_MANAGER_CSS,/\.asset-detail-media-node\.is-video\s*\{[^}]*box-sizing:\s*border-box/s,'视频框 CSS 尺寸与 16:9 布局尺寸一致');
        assert.match(ASSET_MANAGER_CSS,/\.asset-detail-media-node\s+\.asset-detail-media-node-content\s*\{[^}]*object-fit:\s*contain/s,'视频通过 contain 适配外框');
        assert.match(ASSET_MANAGER_CSS,/\.asset-detail-media-node\.is-video\s+\.asset-detail-video-player-window\s*\{[^}]*pointer-events:\s*auto/s,'未选中视频画面也能接收点选与拖拽');
        assert.match(ASSET_MANAGER_CSS,/\.asset-detail-media-node\.is-video-player-expanded\.is-selected\s+\.asset-detail-video-player-window[\s\S]*?border-color:\s*var\(--gw-keycap-gold\)/i,'选中播放器的画面框沿用金色高亮');
        assert.equal(doc.querySelector(`[data-detail-video-transcript-toggle="${first.id}"]`)?.hasAttribute('disabled'),true,'无转写时不开放空台词面板');
        assert.equal(doc.querySelector(`[data-detail-media-canvas-node="${first.id}"] [data-detail-video-action="jump-in"]`),null,'移除独立入点跳转按钮');
        assert.equal(doc.querySelector(`[data-detail-media-canvas-node="${first.id}"] [data-detail-video-action="jump-out"]`),null,'移除独立出点跳转按钮');

        let secondNode=doc.querySelector(`[data-detail-media-canvas-node="${second.id}"]`);
        assert.ok(secondNode,'第二个视频节点已由产品画布渲染');
        const pointer={button:0,pointerId:7,clientX:80,clientY:80};
        const secondNodeStyleBefore=secondNode.getAttribute('style');
        const secondLayoutBefore={...host.main.detailViewerState.mediaCanvasLayout[second.id]};
        const allVideoNodeStylesBefore=new Map(initialVideoNodes.map(node=>[node.dataset.detailMediaCanvasNode,node.getAttribute('style')]));
        const canvasScaleBeforeSelection=host.main.detailViewerState.mediaCanvasScale;
        assert.equal(secondLayoutBefore.width,1080,'竖屏原始布局宽度保持不变');
        assert.equal(secondLayoutBefore.height,1920,'竖屏原始布局高度保持不变');
        const secondFrame=secondNode.querySelector('[data-detail-video-frame]');
        const secondVideoBeforeMetadata=secondFrame.querySelector('video.asset-detail-player');
        secondVideoBeforeMetadata.videoWidth=1080;
        secondVideoBeforeMetadata.videoHeight=1920;
        const firstPlayerCardBefore=doc.querySelector(`[data-detail-media-canvas-node="${first.id}"] [data-detail-video-player-card]`);
        const secondPlayerCardBefore=secondNode.querySelector('[data-detail-video-player-card]');
        const worldBeforeSelection=doc.querySelector('[data-detail-media-canvas-world]');
        dispatchBubbling(doc,secondFrame,uiEvent('pointerdown',pointer));
        dispatchBubbling(doc,secondVideoBeforeMetadata,uiEvent('loadedmetadata'));
        await wait(25);
        assert.equal(host.main.detailViewerState.mediaCanvasActiveId,second.id,'按下视频画面即记录目标素材');
        assert.deepEqual(host.main.detailViewerState.mediaCanvasLayout[second.id],secondLayoutBefore,'点选触发视频元数据后仍不改写节点布局');
        assert.equal(host.main.detailViewerState.mediaCanvasScale,canvasScaleBeforeSelection,'点选触发视频元数据后画布缩放保持稳定');
        initialVideoNodes.forEach(node=>assert.equal(doc.querySelector(`[data-detail-media-canvas-node="${node.dataset.detailMediaCanvasNode}"]`)?.getAttribute('style'),allVideoNodeStylesBefore.get(node.dataset.detailMediaCanvasNode),'视频元数据到达后所有画布节点尺寸与位置保持稳定'));
        assert.strictEqual(doc.querySelector(`[data-detail-media-canvas-node="${second.id}"] [data-detail-video-player-card]`),secondPlayerCardBefore,'指针仍按下时保留目标播放器 DOM，避免打断点选或拖动');
        assert.strictEqual(doc.querySelector(`[data-detail-media-canvas-node="${first.id}"] [data-detail-video-player-card]`),firstPlayerCardBefore,'指针仍按下时其他播放器 DOM 保持稳定');
        dispatchBubbling(doc,doc,uiEvent('pointerup',pointer));
        await wait(40);
        assert.ok(doc.querySelector('[data-detail-media-canvas-world]')===worldBeforeSelection,'切换视频并释放后保留画布 DOM，避免整体闪动');
        initialVideoNodes.forEach(node=>assert.ok(doc.querySelector(`[data-detail-media-canvas-node="${node.dataset.detailMediaCanvasNode}"]`)===node,'切换视频后保留每个视频节点'));
        assert.equal(doc.querySelector('.asset-detail-media-canvas-filename strong')?.textContent,second.name,'顶栏文件名跟随当前视频');
        assert.equal(doc.querySelector('[data-detail-media-canvas-remove]')?.dataset.detailMediaCanvasRemove,second.id,'移除按钮目标跟随当前视频');
        assert.equal(host.main.detailViewerState.mediaCanvasActiveId,second.id,'点视频画面空白区域后活动选择跟随目标视频');
        assert.ok(doc.querySelector(`[data-detail-media-canvas-node="${second.id}"] [data-detail-video-player-card]`),'点视频画面后播放器卡跟随目标视频');
        assert.equal(doc.querySelectorAll('[data-detail-video-player-card]').length,3,'切换活动视频不隐藏其他播放器卡');
        secondNode=doc.querySelector(`[data-detail-media-canvas-node="${second.id}"]`);
        assert.ok(secondNode.classList.contains('is-selected'),'目标视频画布框处于选中状态');
        assert.ok(secondNode.classList.contains('is-video-player-expanded'),'目标视频保持展开播放器卡');
        assert.ok(doc.querySelector(`[data-detail-media-canvas-node="${first.id}"]`)?.classList.contains('is-selected')===false,'前一视频取消选中高亮');
        const secondVideoWindow=installPlayback(secondNode.querySelector('video.asset-detail-player'));
        assert.ok(secondVideoWindow,'竖屏视频仍由 contain 画面承载点击');
        assert.equal(secondVideoWindow.getAttribute('preload'),'auto','活动视频保留即时播放预载');
        const secondCenterPlay=secondNode.querySelector('[data-detail-video-action="toggle"]');
        dispatchBubbling(doc,secondCenterPlay,uiEvent('click',{detail:1}));
        await wait(40);
        assert.equal(host.main.detailViewerState.mediaCanvasActiveId,second.id,'点击另一视频的中央播放键后活动选择跟随目标视频');
        assert.ok(doc.querySelector(`[data-detail-media-canvas-node="${second.id}"] [data-detail-video-player-card]`),'中央播放键切换后控制卡稳定跟随目标视频');
        assert.equal(doc.querySelectorAll('[data-detail-video-player-card]').length,3,'中央播放键切换后所有播放器卡都保留');
        assert.deepEqual(host.main.detailViewerState.mediaCanvasLayout[second.id],secondLayoutBefore,'统一 16:9 显示框不写回竖屏素材布局');
        assert.ok(secondVideoWindow.playCalls>=1,'中央播放键仍操作点击目标视频');
        secondVideoWindow.pause();
        dispatchBubbling(doc,secondVideoWindow,uiEvent('pause'));
        secondVideoWindow.playCalls=0;
        secondVideoWindow.pauseCalls=0;
        const thirdFrame=doc.querySelector(`[data-detail-media-canvas-node="${third.id}"] [data-detail-video-frame]`);
        dispatchBubbling(doc,thirdFrame,uiEvent('pointerdown',{button:0,pointerId:8,clientX:88,clientY:88}));
        dispatchBubbling(doc,doc,uiEvent('pointerup',{pointerId:8,clientX:88,clientY:88}));
        await wait(40);
        assert.equal(host.main.detailViewerState.mediaCanvasActiveId,third.id,'连续点选第三条视频画面后活动项稳定跟随');
        assert.ok(doc.querySelector(`[data-detail-media-canvas-node="${third.id}"] [data-detail-video-player-card]`),'播放器卡跟随第三条视频');
        const secondFrameAgain=doc.querySelector(`[data-detail-media-canvas-node="${second.id}"] [data-detail-video-frame]`);
        dispatchBubbling(doc,secondFrameAgain,uiEvent('pointerdown',{button:0,pointerId:9,clientX:92,clientY:92}));
        dispatchBubbling(doc,doc,uiEvent('pointerup',{pointerId:9,clientX:92,clientY:92}));
        await wait(40);
        assert.equal(host.main.detailViewerState.mediaCanvasActiveId,second.id,'再次点选第二条视频画面后不会跳回先前活动项');
        assert.ok(doc.querySelector(`[data-detail-media-canvas-node="${second.id}"] [data-detail-video-player-card]`),'播放器卡跟随第二条视频');
        assert.equal(doc.querySelectorAll('[data-detail-video-player-card]').length,3,'多视频切换后所有播放器卡都保留');
        const staleThirdVideo=doc.querySelector(`[data-detail-media-canvas-node="${third.id}"] video.asset-detail-player`);
        ['loadedmetadata','timeupdate','error'].forEach(type=>dispatchBubbling(doc,staleThirdVideo,uiEvent(type)));
        assert.equal(host.main.detailViewerState.mediaCanvasActiveId,second.id,'旧视频迟到的媒体事件不会抢回活动项');
        assert.ok(doc.querySelector(`[data-detail-media-canvas-node="${second.id}"] [data-detail-video-player-card]`),'旧视频迟到事件后播放器卡仍跟随新活动视频');
        assert.equal(doc.querySelectorAll('[data-detail-video-player-card]').length,3,'旧视频迟到事件后所有播放器卡仍保留');
        secondNode=doc.querySelector(`[data-detail-media-canvas-node="${second.id}"]`);
        const canvasViewport=doc.querySelector('[data-detail-media-canvas-viewport]');
        canvasViewport.clientWidth=800;
        canvasViewport.clientHeight=500;
        dispatchBubbling(doc,secondVideoWindow,uiEvent('pointerdown',pointer));
        dispatchBubbling(doc,doc,uiEvent('pointerup',pointer));
        await wait(50);
        state=host.main.detailViewerState;
        assert.equal(state.mediaCanvasActiveId,second.id,'真实指针选择更新活动视频');
        secondNode=doc.querySelector(`[data-detail-media-canvas-node="${second.id}"]`);
        assert.deepEqual(state.mediaCanvasLayout[second.id],secondLayoutBefore,'播放器测量不写回画布素材布局');
        assert.equal(secondNode.getAttribute('style'),secondNodeStyleBefore,'视频被选中后画布节点的未选中尺寸与位置保持一致');
        let secondCard=doc.querySelector(`[data-detail-media-canvas-node="${second.id}"] [data-detail-video-player-card]`);
        assert.ok(secondCard,'点击选择后播放器卡跟随到新活动视频');
        assert.equal(secondCard.style.width,`${secondLayoutBefore.width+30}px`,'播放器以原视频画面宽度扩展外壳，不改变视频尺寸');
        assert.equal(secondCard.querySelector('[data-detail-video-player-window]')?.style.aspectRatio,'16 / 9','选中态播放窗也保持标准 16:9');
        assert.equal(secondCard.querySelector('video.asset-detail-player')?.getAttribute('preload'),'auto','活动视频保留即时播放预载');
        assert.equal(doc.querySelectorAll('[data-detail-video-player-card]').length,3,'切换后所有视频仍保留完整播放器卡');
        assert.ok(doc.querySelector(`[data-detail-media-canvas-node="${first.id}"] [data-detail-video-player-card]`),'旧活动节点仍保留自己的播放器卡');
        assert.equal(secondCard.querySelector('[data-detail-video-action="jump-in"]'),null,'新活动视频不渲染独立入点跳转按钮');
        assert.equal(secondCard.querySelector('[data-detail-video-action="jump-out"]'),null,'新活动视频不渲染独立出点跳转按钮');
        const timecode=secondCard.querySelector('.asset-detail-video-time-meta');
        const metaGroup=secondCard.querySelector('.asset-detail-video-meta-group');
        assert.ok(timecode && metaGroup,'时码移入播放器规格信息组');
        assert.equal(timecode.parentNode,metaGroup,'时码与分辨率规格在同一信息组');
        assert.equal(metaGroup.children[0],timecode,'时码排在分辨率信息之前');
        assert.equal(metaGroup.children[1],metaGroup.querySelector('.telemetry-specs'),'分辨率紧随时码');
        assert.equal(timecode.closest('.asset-detail-video-primary-controls'),null,'时码不再占据播放控制行');
        assert.doesNotMatch(timecode.textContent,/剩余/,'时码移除可见“剩余”文字');
        assert.match(ASSET_MANAGER_CSS,/\.asset-detail-video-time\.timecode-recessed\.asset-detail-video-time-meta\s*\{[^}]*font-size:\s*var\(--gw-type-metric-md\)[^}]*zoom:\s*\.96/s,'时码相对之前的 1.2 倍尺寸缩小 20%');
        assert.match(ASSET_MANAGER_CSS,/\.asset-detail-video-remaining\s*\{[^}]*font-size:\s*inherit/s,'剩余时长与当前/总时长继承相同字号');
        assert.match(ASSET_MANAGER_CSS,/\.asset-detail-video-progress-wrap,[\s\S]*?margin-inline:\s*34px/s,'播放与场景切片共用左右各 34px 内缩的轨道容器');
        assert.match(ASSET_MANAGER_CSS,/\.asset-detail-video-scene-slice-dot\s*\{[^}]*opacity:\s*\.5/s,'场景切片圆点透明度减半');
        const primaryControls=secondCard.querySelector('.asset-detail-video-primary-controls');
        const stopButton=primaryControls.querySelector('[data-detail-video-action="stop"]');
        const loopButton=primaryControls.querySelector('[data-detail-video-action="toggle-loop"]');
        assert.ok(stopButton && loopButton,'停止键右侧增加循环播放开关');
        assert.equal([...primaryControls.children].indexOf(loopButton),[...primaryControls.children].indexOf(stopButton)+1,'循环开关紧跟停止键');
        assert.equal(loopButton.getAttribute('aria-pressed'),'false','循环播放默认关闭');
        assert.match(ASSET_MANAGER_CSS,/\.asset-detail-video-loop\.is-active\s+\.hw-tactile-btn-inner|button\.asset-detail-video-loop\.is-active\s+\.hw-tactile-btn-inner/,'循环开启态使用显眼的高亮样式');
        const rangeRateRow=secondCard.querySelector('.asset-detail-video-range-rate-controls');
        const sourceRow=secondCard.querySelector('.asset-detail-video-telemetry');
        assert.ok(rangeRateRow,'SOURCE 行包含入/出点与倍速');
        assert.equal(rangeRateRow.parentNode,sourceRow,'入/出点与倍速和 SOURCE 位于同一行');
        assert.equal(sourceRow.hasAttribute('aria-hidden'),false,'交互式 SOURCE 行对辅助技术可见');
        assert.ok(rangeRateRow.querySelector('.asset-detail-video-range'),'SOURCE 行保留入/出点显示');
        assert.ok(rangeRateRow.querySelector('.asset-detail-video-rate'),'SOURCE 行保留 0.1 步进倍速');
        let rateMenuTrigger=secondCard.querySelector('[data-detail-video-action="toggle-rate-menu"]');
        const rateMenu=secondCard.querySelector('.asset-detail-video-rate-menu');
        assert.ok(rateMenuTrigger && rateMenu,'常用倍速收进单一菜单按钮');
        assert.equal(rateMenu.hasAttribute('hidden'),true,'倍速菜单初始收起');
        assert.equal(secondCard.querySelector('.asset-detail-video-rate-presets'),null,'不再显示独立横向倍速按钮组');
        assert.deepEqual([...rateMenu.querySelectorAll('[data-detail-video-rate-value]')].map(button=>button.dataset.detailVideoRateValue),['0.5','1.0','1.5','2.0'],'倍速菜单按 0.5、1、1.5、2 纵向排列');
        dispatchBubbling(doc,rateMenuTrigger,uiEvent('click',{detail:1}));
        assert.equal(rateMenu.hasAttribute('hidden'),false,'点击当前倍速打开菜单');
        const rate15=rateMenu.querySelector('[data-detail-video-rate-value="1.5"]');
        dispatchBubbling(doc,rate15,uiEvent('click',{detail:1}));
        assert.equal(rateMenu.hasAttribute('hidden'),true,'选择倍速后菜单自动收起');
        assert.equal(rateMenuTrigger.querySelector('[data-detail-video-rate]')?.textContent,'1.5×','倍速按钮显示选择的倍率');
        assert.equal(rateMenuTrigger.getAttribute('aria-expanded'),'false','倍速菜单状态同步到辅助技术');
        const transcriptToggle=secondCard.querySelector('[data-detail-video-transcript-toggle]');
        const transcribeButton=secondCard.querySelector('[data-detail-video-action="transcribe"]');
        const sourceGroup=secondCard.querySelector('.asset-detail-video-source-group');
        assert.ok(transcribeButton && sourceGroup,'SOURCE 行包含转写台词按钮');
        assert.equal(transcribeButton.parentNode,sourceGroup,'转写台词紧接台词按钮所在组');
        assert.equal([...sourceGroup.children].indexOf(transcribeButton),[...sourceGroup.children].indexOf(transcriptToggle)+1,'转写台词紧跟台词按钮');
        let sceneSliceToggle=secondCard.querySelector('[data-detail-video-action="toggle-scene-slice-axis"]');
        assert.ok(sceneSliceToggle,'转写台词后提供场景切片图标按钮');
        assert.equal(sceneSliceToggle.parentNode,sourceGroup,'场景切片按钮在 SOURCE 同一组');
        assert.equal([...sourceGroup.children].indexOf(sceneSliceToggle),[...sourceGroup.children].indexOf(transcribeButton)+1,'场景切片按钮紧跟转写台词');
        assert.equal(sceneSliceToggle.textContent.trim(),'','场景切片按钮只显示图标，不显示文字');
        assert.equal(secondCard.querySelector('.asset-detail-video-edit-controls [data-detail-video-action="transcribe"]'),null,'剪辑按钮组不再重复放置转写入口');
        const transcriptPanel=secondCard.querySelector('[data-detail-transcript-popover]');
        assert.ok(transcriptToggle && transcriptPanel,'SOURCE 旁提供台词按钮和上展面板');
        assert.equal(transcriptToggle.textContent.trim(),'台词','台词按钮保留清晰名称');
        assert.equal(transcriptToggle.hasAttribute('disabled'),false,'有真实转写内容时可打开台词');
        assert.equal(transcriptPanel.hasAttribute('hidden'),true,'台词面板默认收起');
        dispatchBubbling(doc,transcriptToggle,uiEvent('click',{detail:1}));
        assert.equal(transcriptPanel.hasAttribute('hidden'),false,'点击台词按钮向上展开已有转写');
        assert.match(transcriptPanel.textContent,/车辆驶过街道/,'展开内容来自真实转写文本');
        dispatchBubbling(doc,transcriptToggle,uiEvent('click',{detail:1}));
        assert.equal(transcriptPanel.hasAttribute('hidden'),true,'再次点击收起台词面板');
        assert.equal(secondCard.querySelector('.asset-detail-video-vu-meter [data-detail-video-vu-fill="left"]')?.style.width || '0%','0%','尚无真实电平时左声道不伪造宽度');
        let vuMeter=secondCard.querySelector('[data-detail-video-vu]');
        assert.equal(vuMeter?.querySelector('.vu-label'),null,'播放器不显示 VU 标题');
        assert.equal(vuMeter?.textContent.includes('VU'),false,'电平区只保留 L/R 声道标记');
        assert.equal(secondCard.querySelector('.asset-detail-video-vu-meter [data-detail-video-vu-value="right"]')?.textContent,'-','尚无真实电平时右声道保留占位符');
        for(const removedAction of ['jump-start','jump-end','previous-frame','next-frame']){
            assert.equal(secondCard.querySelector(`[data-detail-video-action="${removedAction}"]`),null,`不再显示 ${removedAction} 按钮`);
        }
        for(const iconAction of ['set-in','set-out','clear-range']){
            const iconButton=secondCard.querySelector(`.asset-detail-video-telemetry [data-detail-video-action="${iconAction}"]`);
            assert.ok(iconButton,`${iconAction} 移至 SOURCE 行`);
            assert.equal(iconButton.textContent.trim(),iconAction==='set-in'?'[':iconAction==='set-out'?']':'',`${iconAction} 只保留指定符号或图标`);
        }
        assert.equal(secondCard.querySelector('.asset-detail-video-primary-controls [data-detail-video-action="jump-in"]'),null,'移除单独跳转入点图标按钮');
        assert.equal(secondCard.querySelector('.asset-detail-video-primary-controls [data-detail-video-action="jump-out"]'),null,'移除单独跳转出点图标按钮');
        assert.equal(secondCard.querySelector('.asset-detail-video-control-panel .asset-detail-video-range-rate-controls'),null,'播放条上方不再重复占用一行');
        assert.ok(secondCard.querySelector('.asset-detail-video-edit-controls .asset-detail-video-range')===null,'剪辑行不再重复显示入/出点');
        const actionGroup=secondCard.querySelector('.asset-detail-video-action-group');
        assert.ok(actionGroup,'六项导出/截取操作并为一组');
        assert.equal(actionGroup.parentNode,sourceRow,'媒体导出操作位于倍速控制右侧的 SOURCE 行');
        const actionTooltips={
            'toggle-export-root-menu':'导出到库','clip-file':'截取到文件','clip-library':'截取到库',
            'frame-file':'单帧到文件','frame-library':'单帧到库','frame-copy':'复制帧（Ctrl+C）',
        };
        for(const [action,tooltip] of Object.entries(actionTooltips)){
            const button=actionGroup.querySelector(`[data-detail-video-action="${action}"]`);
            assert.ok(button,`${action} 位于图标操作组`);
            assert.equal(button.textContent.trim(),'',`${action} 不显示文字标签`);
            assert.equal(button.dataset.detailVideoTooltip,tooltip,`${action} 提示文案由上方自定义提示承载`);
        }
        assert.ok(actionGroup.querySelector('[data-detail-video-export-root-menu]'),'导出到库使用点击展开的来源菜单');
        const exportRootTrigger=actionGroup.querySelector('[data-detail-video-action="toggle-export-root-menu"]');
        const exportRootMenu=actionGroup.querySelector('[data-detail-video-export-root-menu]');
        assert.ok(exportRootTrigger && exportRootMenu,'导出素材库有独立菜单触发器和菜单面板');
        if(!exportRootTrigger.disabled){
            dispatchBubbling(doc,exportRootTrigger,uiEvent('click',{detail:1}));
            assert.equal(exportRootMenu.hasAttribute('hidden'),false,'点击导出到库图标打开素材库选择菜单');
            dispatchBubbling(doc,doc.body,uiEvent('click',{detail:1}));
            assert.equal(exportRootMenu.hasAttribute('hidden'),true,'点击菜单外关闭素材库菜单');
        }
        let sceneAxis=secondCard.querySelector('[data-detail-video-scene-slice-axis]');
        assert.ok(sceneAxis,'播放条下方提供独立场景切片轴');
        let sceneDots=sceneAxis.querySelectorAll('[data-video-description-marker]');
        assert.equal(sceneAxis.hasAttribute('hidden'),true,'场景切片轴默认收起');
        assert.equal(sceneSliceToggle.getAttribute('aria-expanded'),'false','场景切片按钮初始为收起状态');
        assert.equal(sceneDots.length,2,'切片轴为每段场景渲染一个跳转点');
        assert.equal(sceneDots[1].dataset.videoDescriptionSeek,'45','第二个场景点保留正确的时间');
        assert.equal(sceneDots[1].dataset.detailVideoFor,second.id,'切片点绑定当前播放器视频');
        assert.equal(sceneDots[0].getAttribute('aria-pressed'),'false','场景点初始未选中');
        assert.equal(sceneDots[0].classList.contains('is-selected'),false,'场景点初始没有高亮');
        assert.equal(secondCard.querySelector('.scrubber-track-bar [data-video-description-marker]'),null,'主播放条不再叠加粗场景标记');
        dispatchBubbling(doc,sceneSliceToggle,uiEvent('click',{detail:1}));
        assert.equal(sceneAxis.hasAttribute('hidden'),false,'点击场景切片图标展开时间轴');
        assert.equal(sceneSliceToggle.getAttribute('aria-expanded'),'true','场景切片按钮同步展开状态');
        const vuRows=vuMeter?.querySelectorAll('.vu-channels') || [];
        assert.equal(vuRows.length,2,'L/R 电平分别位于音量控制的上下');
        assert.equal(vuRows[0].querySelector('.vu-ch-name')?.textContent,'L','音量上方显示 L 声道');
        assert.equal(vuRows[1].querySelector('.vu-ch-name')?.textContent,'R','音量下方显示 R 声道');
        assert.equal(vuMeter?.children?.[1]?.classList?.contains('asset-detail-video-volume'),true,'音量滑块位于 L/R 之间');
        assert.equal(vuRows[0].querySelector('.vu-ch-value')?.textContent,'-','无真实 L 电平时显示占位符');
        assert.equal([...vuMeter.querySelectorAll('.vu-ch-value')].every(value=>value.classList.contains('vu-ch-value-single-line')),true,'左右声道读数采用单行样式');
        assert.equal(vuRows[0].querySelector('[data-detail-video-vu-unit]')?.hasAttribute('hidden'),true,'无真实电平时不显示 dB 单位');
        const volumeControl=secondCard.querySelector('.asset-detail-video-volume');
        assert.ok(volumeControl,'音量滑块带左右端点与数值');
        assert.equal(volumeControl.textContent.includes('音量'),false,'音量区不显示“音量”文字');
        assert.equal(volumeControl.querySelector('[data-detail-video-volume-min]')?.textContent,'0','音量滑块左侧显示 0');
        assert.equal(volumeControl.querySelector('[data-detail-video-volume-value]')?.textContent,'100%','音量滑块右侧显示当前百分比');
        assert.match(ASSET_MANAGER_CSS,/\.asset-detail-video-volume > span\s*\{[^}]*color:\s*#aab3c0/i,'音量左侧刻度与 L/R 使用相同颜色');
        assert.match(ASSET_MANAGER_CSS,/\.asset-detail-video-volume output\s*\{[^}]*color:\s*#aab3c0/i,'音量百分比与 L/R 使用相同颜色');
        assert.match(ASSET_MANAGER_CSS,/\.asset-detail-video-vu-meter \.vu-ch-name\s*\{[^}]*color:\s*#aab3c0/i,'L/R 标签使用共同基准颜色');
        assert.match(ASSET_MANAGER_CSS,/\.asset-detail-video-vu-meter \.vu-ch-value-unit\s*\{[^}]*font-size:\s*var\(--gw-type-button-xs\)/i,'dB 单位采用小于数值的已登记字阶');
        assert.equal(volumeControl.querySelector('[data-detail-video-volume]')?.getAttribute('aria-label'),'音量','音量滑块仍有无障碍名称');
        const sceneAxisPreferenceKey='gw.assetManager.detailVideoSceneSliceAxisVisible';
        assert.equal(host.storage.getItem(sceneAxisPreferenceKey),'true','打开切片轴时持久化全局显示偏好');
        let preferenceThirdNode=doc.querySelector('[data-detail-media-canvas-node="' + third.id + '"]');
        const preferenceThirdWindow=preferenceThirdNode?.querySelector('video.asset-detail-player');
        dispatchBubbling(doc,preferenceThirdWindow,uiEvent('pointerdown',{button:0,pointerId:12,clientX:90,clientY:90}));
        dispatchBubbling(doc,preferenceThirdNode,uiEvent('pointerup',{button:0,pointerId:12,clientX:90,clientY:90}));
        await wait(50);
        let thirdCard=doc.querySelector('[data-detail-media-canvas-node="' + third.id + '"] [data-detail-video-player-card]');
        assert.ok(thirdCard,'切换到第三条视频后仍可呈现播放器卡');
        assert.equal(thirdCard.querySelector('[data-detail-video-scene-slice-axis]')?.hasAttribute('hidden'),false,'切片轴显示偏好应用到后续素材');
        const thirdSliceToggle=thirdCard.querySelector('[data-detail-video-action="toggle-scene-slice-axis"]');
        assert.equal(thirdSliceToggle?.getAttribute('aria-expanded'),'true','后续素材切片按钮同步全局显示状态');
        dispatchBubbling(doc,thirdSliceToggle,uiEvent('click',{detail:1}));
        assert.equal(host.storage.getItem(sceneAxisPreferenceKey),'false','关闭切片轴时持久化全局隐藏偏好');
        secondNode=doc.querySelector('[data-detail-media-canvas-node="' + second.id + '"]');
        const restoredSecondWindow=secondNode?.querySelector('video.asset-detail-player');
        dispatchBubbling(doc,restoredSecondWindow,uiEvent('pointerdown',{button:0,pointerId:13,clientX:90,clientY:90}));
        dispatchBubbling(doc,secondNode,uiEvent('pointerup',{button:0,pointerId:13,clientX:90,clientY:90}));
        await wait(50);
        secondCard=doc.querySelector('[data-detail-media-canvas-node="' + second.id + '"] [data-detail-video-player-card]');
        sceneAxis=secondCard?.querySelector('[data-detail-video-scene-slice-axis]');
        sceneDots=sceneAxis?.querySelectorAll('[data-video-description-marker]') || [];
        assert.equal(sceneAxis?.hasAttribute('hidden'),true,'关闭状态也应用到后续素材');
        const restoredSliceToggle=secondCard?.querySelector('[data-detail-video-action="toggle-scene-slice-axis"]');
        dispatchBubbling(doc,restoredSliceToggle,uiEvent('click',{detail:1}));
        assert.equal(host.storage.getItem(sceneAxisPreferenceKey),'true','重新打开后全局偏好改回显示');
        vuMeter=secondCard?.querySelector('[data-detail-video-vu]');
        rateMenuTrigger=secondCard.querySelector('[data-detail-video-action="toggle-rate-menu"]');
        sceneSliceToggle=secondCard.querySelector('[data-detail-video-action="toggle-scene-slice-axis"]');
        let dragHeader=secondCard.querySelector('[data-detail-video-drag-handle]');
        assert.ok(dragHeader,'播放器标题栏是可拖动的画布节点抓手');
        let mediaCanvasViewport=doc.querySelector('[data-detail-media-canvas-viewport]');
        assert.equal(dragHeader.closest('[data-detail-media-canvas-node]')?.dataset.detailMediaCanvasNode,second.id,'播放器标题栏归属当前视频节点');
        assert.equal(dragHeader.closest('[data-detail-media-canvas-viewport]')?.hasAttribute('data-detail-media-canvas-viewport'),true,'播放器标题栏位于参考画布视口内');
        let playerWindow=secondCard.querySelector('[data-detail-video-player-window]');
        mediaCanvasViewport=doc.querySelector('[data-detail-media-canvas-viewport]');
        mediaCanvasViewport.clientWidth=800;
        mediaCanvasViewport.clientHeight=500;
        const canvasWorld=doc.querySelector('[data-detail-media-canvas-world]');
        const worldZoomBeforeZoom=canvasWorld.style.zoom;
        const viewportRect=mediaCanvasViewport.getBoundingClientRect();
        const zoomScaleBefore=state.mediaCanvasScale;
        const zoomXBefore=state.mediaCanvasX;
        const zoomYBefore=state.mediaCanvasY;
        const zoomLocalX=180-viewportRect.left;
        const zoomLocalY=160-viewportRect.top;
        const zoomWorldX=zoomLocalX/zoomScaleBefore-zoomXBefore;
        const zoomWorldY=zoomLocalY/zoomScaleBefore-zoomYBefore;
        const zoomEvent=dispatchBubbling(doc,playerWindow,uiEvent('wheel',{deltaY:-100,clientX:180,clientY:160}));
        assert.equal(zoomEvent.defaultPrevented,true,'在播放器画面滚轮由画布缩放接管');
        assert.ok(state.mediaCanvasScale>zoomScaleBefore,'播放器画面滚轮改变画布缩放');
        await wait(20);
        assert.ok(Math.abs(state.mediaCanvasX-(zoomLocalX/state.mediaCanvasScale-zoomWorldX))<0.001,'缩放后横向锚点保持稳定，不发生边界吸附');
        assert.ok(Math.abs(state.mediaCanvasY-(zoomLocalY/state.mediaCanvasScale-zoomWorldY))<0.001,'缩放后纵向锚点保持稳定，不发生边界吸附');
        secondNode=doc.querySelector(`[data-detail-media-canvas-node="${second.id}"]`);
        secondCard=doc.querySelector(`[data-detail-media-canvas-node="${second.id}"] [data-detail-video-player-card]`);
        assert.notEqual(canvasWorld.style.zoom,worldZoomBeforeZoom,'画布以布局缩放重排文字，不把控件当位图缩放');
        assert.equal(canvasWorld.style.transform || '','','画布位移不再通过合成层独立更新');
        assert.ok(Math.abs(parseFloat(canvasWorld.style.left)-state.mediaCanvasX)<.001,'画布横向位移使用布局坐标');
        assert.ok(Math.abs(parseFloat(canvasWorld.style.top)-state.mediaCanvasY)<.001,'画布纵向位移使用布局坐标');
        assert.equal(secondCard.style.transform,'none','播放器继承画布缩放，不通过本地变换抵消缩放');
        assert.deepEqual(state.mediaCanvasLayout[second.id],secondLayoutBefore,'滚轮缩放不修改视频画面固有宽高');
        assert.equal(secondCard.style.width,`${secondLayoutBefore.width+30}px`,'播放器外壳按原视频画面宽度留出机壳边距');
        sceneAxis=secondCard.querySelector('[data-detail-video-scene-slice-axis]');
        sceneDots=sceneAxis.querySelectorAll('[data-video-description-marker]');
        dragHeader=secondCard.querySelector('[data-detail-video-drag-handle]');
        playerWindow=secondCard.querySelector('[data-detail-video-player-window]');
        mediaCanvasViewport=doc.querySelector('[data-detail-media-canvas-viewport]');
        const panStartX=state.mediaCanvasX;
        const panStartY=state.mediaCanvasY;
        const panScale=state.mediaCanvasScale;
        dispatchBubbling(doc,playerWindow,uiEvent('pointerdown',{button:1,pointerId:8,clientX:60,clientY:60}));
        assert.equal(mediaCanvasViewport.classList.contains('is-panning'),true,'中键从播放器画面可抓动画布');
        dispatchBubbling(doc,doc,uiEvent('pointermove',{pointerId:8,clientX:105,clientY:60}));
        dispatchBubbling(doc,doc,uiEvent('pointerup',{pointerId:8,clientX:105,clientY:60}));
        assert.ok(Math.abs((state.mediaCanvasX-panStartX)*panScale-45)<0.001,'中键按鼠标屏幕位移 1:1 平移画布');
        assert.ok(Math.abs((state.mediaCanvasY-panStartY)*panScale)<0.001,'水平抓手拖动不引入纵向偏移');
        const postPanScale=state.mediaCanvasScale;
        const postPanX=state.mediaCanvasX;
        const postPanY=state.mediaCanvasY;
        const postPanLocalX=230-viewportRect.left;
        const postPanLocalY=190-viewportRect.top;
        const postPanWorldX=postPanLocalX/postPanScale-postPanX;
        const postPanWorldY=postPanLocalY/postPanScale-postPanY;
        const postPanZoom=dispatchBubbling(doc,playerWindow,uiEvent('wheel',{deltaY:-100,clientX:230,clientY:190}));
        assert.equal(postPanZoom.defaultPrevented,true,'抓手后播放器画面滚轮仍由画布缩放接管');
        await wait(20);
        assert.ok(Math.abs(state.mediaCanvasX-(postPanLocalX/state.mediaCanvasScale-postPanWorldX))<.001,'抓手后滚轮缩放仍锁定鼠标横向锚点');
        assert.ok(Math.abs(state.mediaCanvasY-(postPanLocalY/state.mediaCanvasScale-postPanWorldY))<.001,'抓手后滚轮缩放仍锁定鼠标纵向锚点');
        const nodePositionBefore=Number(state.mediaCanvasLayout[second.id]?.x || 0);
        const canvasOffsetBeforeMove={x:state.mediaCanvasX,y:state.mediaCanvasY};
        dispatchBubbling(doc,dragHeader,uiEvent('pointerdown',{button:0,pointerId:9,clientX:80,clientY:80}));
        assert.equal(secondNode.classList.contains('is-moving'),true,'播放器标题栏开始拖动活动视频节点');
        dispatchBubbling(doc,doc,uiEvent('pointermove',{pointerId:9,clientX:130,clientY:80}));
        assert.notEqual(Number(state.mediaCanvasLayout[second.id]?.x || 0),nodePositionBefore,'拖动播放器会更新节点画布位置');
        const movedNodePosition=Number(state.mediaCanvasLayout[second.id].x);
        await wait(20);
        assert.equal(Number(state.mediaCanvasLayout[second.id].x),movedNodePosition,'拖动后卡片异步测量不覆盖用户保存的画布坐标');
        dispatchBubbling(doc,doc,uiEvent('pointerup',{pointerId:9,clientX:130,clientY:80}));
        dispatchBubbling(doc,dragHeader,uiEvent('pointerdown',{button:0,pointerId:11,clientX:130,clientY:80}));
        dispatchBubbling(doc,doc,uiEvent('pointermove',{pointerId:11,clientX:-12000,clientY:-8000}));
        dispatchBubbling(doc,doc,uiEvent('pointerup',{pointerId:11,clientX:-12000,clientY:-8000}));
        await wait(20);
        assert.ok(Number(state.mediaCanvasLayout[second.id].x)<0 && Number(state.mediaCanvasLayout[second.id].y)<0,'素材可拖到画布左上边界以外并保留坐标');
        assert.deepEqual({x:state.mediaCanvasX,y:state.mediaCanvasY},canvasOffsetBeforeMove,'拖动节点越过视口边界不自动平移或重置画布');

        const selectedVideo=installPlayback(secondCard.querySelector('video.asset-detail-player'));
        const selectedFirstVideo=installPlayback(doc.querySelector(`[data-detail-media-canvas-node="${first.id}"] video.asset-detail-player`));
        selectedVideo.readyState=1;
        selectedVideo.currentTime=10;
        selectedVideo.playCalls=0;
        selectedVideo.pauseCalls=0;
        doc.activeElement=doc.body;
        const spaceAfterSwitch=dispatchBubbling(doc,doc.body,uiEvent('keydown',{key:' ',code:'Space',repeat:true}));
        assert.equal(spaceAfterSwitch.defaultPrevented,true,'切换视频后焦点落在 BODY 时 Space 仍由活动播放器接管');
        assert.equal(selectedVideo.playCalls,0,'重复 Space 不会额外切换当前视频');
        assert.equal(selectedFirstVideo.paused,true,'切换视频后的 Space 不播放首张视频');
        const volumeSlider=secondCard.querySelector('[data-detail-video-volume]');
        const volumePercent=secondCard.querySelector('[data-detail-video-volume-value]');
        volumeSlider.value='0.35';
        dispatchBubbling(doc,volumeSlider,uiEvent('input',{detail:1}));
        assert.equal(selectedVideo.volume,.35,'音量输入仍设置当前媒体音量');
        assert.equal(volumePercent?.textContent,'35%','音量输入后百分比立即同步');
        selectedVideo.volume=.8;
        dispatchBubbling(doc,selectedVideo,uiEvent('volumechange'));
        assert.equal(volumePercent?.textContent,'80%','原生音量变化后百分比同步实际媒体值');
        for(const [selector,controlName] of [['[data-detail-video-progress]','进度条'],['[data-detail-video-volume]','音量条']]){
            const slider=secondCard.querySelector(selector);
            slider.focus();
            dispatchBubbling(doc,slider,uiEvent('click',{detail:1}));
            await wait(10);
            assert.equal(doc.activeElement,doc.querySelector('[data-detail-media-canvas-viewport]'),'鼠标点击 '+controlName+' 后焦点从控件释放回画布视口');
            const spaceAfterSlider=dispatchBubbling(doc,doc.activeElement,uiEvent('keydown',{key:' ',code:'Space'}));
            dispatchBubbling(doc,doc.activeElement,uiEvent('keyup',{key:' ',code:'Space'}));
            await wait(10);
            assert.equal(spaceAfterSlider.defaultPrevented,true,controlName+' 点击后 Space 仍由播放器播控接管');
            assert.equal(selectedVideo.playCalls,1,controlName+' 点击后 Space 可以播放');
            selectedVideo.paused=true;
            selectedVideo.playCalls=0;
            selectedVideo.pauseCalls=0;
            slider.focus();
            dispatchBubbling(doc,slider,uiEvent('pointerup',{pointerId:7,pointerType:'mouse'}));
            await wait(10);
            assert.equal(doc.activeElement,doc.querySelector('[data-detail-media-canvas-viewport]'),'鼠标拖动结束时 '+controlName+' 焦点从控件释放回画布视口');
            const spaceAfterDrag=dispatchBubbling(doc,doc.activeElement,uiEvent('keydown',{key:' ',code:'Space'}));
            dispatchBubbling(doc,doc.activeElement,uiEvent('keyup',{key:' ',code:'Space'}));
            await wait(10);
            assert.equal(spaceAfterDrag.defaultPrevented,true,controlName+' 拖动后 Space 仍由播放器播控接管');
            assert.equal(selectedVideo.playCalls,1,controlName+' 拖动后 Space 可以播放');
            selectedVideo.paused=true;
            selectedVideo.playCalls=0;
            selectedVideo.pauseCalls=0;
        }
        for(const [key,rate] of [['1',.5],['2',1],['3',1.5],['4',2]]){
            const rateKey=dispatchBubbling(doc,secondNode,uiEvent('keydown',{key}));
            assert.equal(rateKey.defaultPrevented,true,`数字键 ${key} 由活动视频速度预设接管`);
            assert.equal(selectedVideo.playbackRate,rate,`数字键 ${key} 设置 ${rate} 倍速`);
            assert.equal(rateMenuTrigger.querySelector('[data-detail-video-rate]')?.textContent,`${rate.toFixed(1)}×`,`数字键 ${key} 更新速度按钮显示`);
        }
        const aFrame=dispatchBubbling(doc,secondNode,uiEvent('keydown',{key:'a',code:'KeyA'}));
        assert.equal(aFrame.defaultPrevented,true,'A 键继续作为上一帧快捷键');
        assert.ok(Math.abs(selectedVideo.currentTime-(10-1/24))<0.001,'A 键逐帧回退');
        const dFrame=dispatchBubbling(doc,secondNode,uiEvent('keydown',{key:'d',code:'KeyD'}));
        assert.equal(dFrame.defaultPrevented,true,'D 键继续作为下一帧快捷键');
        assert.ok(Math.abs(selectedVideo.currentTime-10)<0.001,'D 键逐帧前进');
        const setInButton=secondCard.querySelector('[data-detail-video-action="set-in"]');
        const setOutButton=secondCard.querySelector('[data-detail-video-action="set-out"]');
        const clearRangeButton=secondCard.querySelector('[data-detail-video-action="clear-range"]');
        selectedVideo.currentTime=7;
        const unsetInContext=dispatchBubbling(doc,setInButton,uiEvent('contextmenu',{button:2}));
        assert.equal(unsetInContext.defaultPrevented,true,'入点右键抑制浏览器原生菜单');
        assert.equal(selectedVideo.currentTime,7,'未设入点时右键不改变播放时间');
        selectedVideo.currentTime=12.5;
        setInButton.focus();
        dispatchBubbling(doc,setInButton,uiEvent('click',{detail:1}));
        await wait(10);
        assert.equal(state.videoRanges[second.id]?.inPoint,12.5,'左键设置入点写入当前视频状态');
        assert.equal(doc.querySelector(`[data-detail-media-canvas-node="${second.id}"] [data-detail-video-in]`)?.textContent,'0:12','图标入点按钮更新入点时间');
        selectedVideo.currentTime=32.5;
        dispatchBubbling(doc,setOutButton,uiEvent('click',{detail:1}));
        assert.equal(doc.querySelector(`[data-detail-media-canvas-node="${second.id}"] [data-detail-video-out]`)?.textContent,'0:32','图标出点按钮更新出点时间');
        selectedVideo.currentTime=1;
        const setInContext=dispatchBubbling(doc,setInButton,uiEvent('contextmenu',{button:2}));
        assert.equal(setInContext.defaultPrevented,true,'入点右键不显示浏览器菜单');
        assert.equal(selectedVideo.currentTime,12.5,'设置入点按钮右键跳到已有入点');
        const setOutContext=dispatchBubbling(doc,setOutButton,uiEvent('contextmenu',{button:2}));
        assert.equal(setOutContext.defaultPrevented,true,'出点右键不显示浏览器菜单');
        assert.equal(selectedVideo.currentTime,32.5,'设置出点按钮右键跳到已有出点');
        dispatchBubbling(doc,doc.querySelector(`[data-detail-media-canvas-node="${second.id}"] [data-detail-video-action="toggle-loop"]`),uiEvent('click',{detail:1}));
        assert.equal(selectedVideo.loop,true,'点击循环开关启用当前视频循环');
        assert.equal(doc.querySelector(`[data-detail-media-canvas-node="${second.id}"] [data-detail-video-action="toggle-loop"]`)?.getAttribute('aria-pressed'),'true','循环开关同步开启状态');
        assert.equal(doc.querySelector(`[data-detail-media-canvas-node="${second.id}"] [data-detail-video-action="toggle-loop"]`)?.classList.contains('is-active'),true,'循环启用时按钮高亮');
        dispatchBubbling(doc,doc.querySelector(`[data-detail-media-canvas-node="${second.id}"] [data-detail-video-action="toggle-loop"]`),uiEvent('click',{detail:1}));
        assert.equal(selectedVideo.loop,false,'再次点击循环开关关闭当前视频循环');
        assert.equal(doc.querySelector(`[data-detail-media-canvas-node="${second.id}"] [data-detail-video-action="toggle-loop"]`)?.getAttribute('aria-pressed'),'false','循环开关同步关闭状态');
        assert.equal(doc.querySelector(`[data-detail-media-canvas-node="${second.id}"] [data-detail-video-action="toggle-loop"]`)?.classList.contains('is-active'),false,'循环关闭时按钮恢复普通状态');
        const muteButton=doc.querySelector(`[data-detail-media-canvas-node="${second.id}"] [data-detail-video-action="mute"]`);
        assert.ok(muteButton,'播放器显示静音开关');
        assert.match(muteButton.title,/Q/,'静音按钮提示 Q 快捷键');
        selectedVideo.muted=false;
        selectedVideo.volume=1;
        const muteKey=dispatchBubbling(doc,muteButton,uiEvent('keydown',{key:'Q',code:'KeyQ'}));
        assert.equal(muteKey.defaultPrevented,true,'Q 键由活动视频静音快捷键接管');
        assert.equal(selectedVideo.muted,true,'Q 键静音当前活动视频');
        assert.equal(muteButton.getAttribute('aria-pressed'),'true','静音状态同步到辅助技术属性');
        assert.equal(muteButton.classList.contains('is-active'),true,'静音时按钮高亮');
        const repeatedMuteKey=dispatchBubbling(doc,muteButton,uiEvent('keydown',{key:'q',repeat:true}));
        assert.equal(Boolean(repeatedMuteKey.defaultPrevented),false,'按住 Q 不会重复切换静音');
        assert.equal(selectedVideo.muted,true,'重复 Q 不改变静音状态');
        const modifiedMuteKey=dispatchBubbling(doc,muteButton,uiEvent('keydown',{key:'q',ctrlKey:true}));
        assert.equal(Boolean(modifiedMuteKey.defaultPrevented),false,'带修饰键的 Q 留给其它组合操作');
        const shiftedMuteKey=dispatchBubbling(doc,muteButton,uiEvent('keydown',{key:'Q',shiftKey:true}));
        assert.equal(Boolean(shiftedMuteKey.defaultPrevented),false,'Shift+Q 留给其它组合操作');
        assert.equal(selectedVideo.muted,true,'Shift+Q 不改变静音状态');
        const composingMuteKey=dispatchBubbling(doc,muteButton,uiEvent('keydown',{key:'q',isComposing:true}));
        assert.equal(Boolean(composingMuteKey.defaultPrevented),false,'IME 组合输入期间不触发静音快捷键');
        assert.equal(selectedVideo.muted,true,'IME 组合输入期间静音状态保持不变');
        const muteInput=doc.createElement('input');
        secondCard.appendChild(muteInput);
        const inputMuteKey=dispatchBubbling(doc,muteInput,uiEvent('keydown',{key:'q'}));
        assert.equal(Boolean(inputMuteKey.defaultPrevented),false,'输入焦点中的 Q 保留文字输入');
        assert.equal(selectedVideo.muted,true,'输入焦点中的 Q 不改变播放器静音');
        muteInput.remove();
        dispatchBubbling(doc,muteButton,uiEvent('click',{detail:1}));
        assert.equal(selectedVideo.muted,false,'静音按钮点击可取消 Q 键开启的静音');
        assert.equal(muteButton.classList.contains('is-active'),false,'取消静音后按钮恢复普通状态');
        assert.equal(doc.querySelector(`[data-detail-media-canvas-node="${second.id}"] [data-detail-video-action="clear-range"]`)?.disabled,false,'设置点后清除图标可用');
        dispatchBubbling(doc,doc.querySelector(`[data-detail-media-canvas-node="${second.id}"] [data-detail-video-action="clear-range"]`),uiEvent('click',{detail:1}));
        assert.equal(doc.querySelector(`[data-detail-media-canvas-node="${second.id}"] [data-detail-video-in]`)?.textContent,'--:--','清除图标移除入点');
        assert.equal(doc.querySelector(`[data-detail-media-canvas-node="${second.id}"] [data-detail-video-out]`)?.textContent,'--:--','清除图标移除出点');
        assert.equal(doc.querySelector(`[data-detail-media-canvas-node="${second.id}"] [data-detail-video-action="clear-range"]`)?.disabled,true,'清除后图标禁用');
        secondNode=doc.querySelector(`[data-detail-media-canvas-node="${second.id}"]`);
        secondCard=doc.querySelector(`[data-detail-media-canvas-node="${second.id}"] [data-detail-video-player-card]`);
        mediaCanvasViewport=doc.querySelector('[data-detail-media-canvas-viewport]');
        playerWindow=secondCard.querySelector('[data-detail-video-player-window]');
        const firstVideo=doc.querySelector(`[data-detail-media-canvas-node="${first.id}"] video.asset-detail-player`);
        firstVideo.readyState=1;
        firstVideo.currentTime=7;
        const sceneMarker=sceneDots[1];
        sceneMarker.focus();
        dispatchBubbling(doc,sceneMarker,uiEvent('click',{detail:1}));
        await wait(10);
        assert.equal(selectedVideo.currentTime,45,'点击场景圆点跳转活动视频对应时间');
        assert.equal(firstVideo.currentTime,7,'场景点不误跳到 DOM 中较早的视频');
        assert.equal(sceneMarker.classList.contains('is-selected'),true,'点击切片点后将其高亮');
        assert.equal(sceneMarker.getAttribute('aria-pressed'),'true','切片点同步辅助技术选中状态');
        assert.equal(sceneDots[0].classList.contains('is-selected'),false,'选中切片时其他点保持灰色');
        dispatchBubbling(doc,sceneSliceToggle,uiEvent('click',{detail:1}));
        assert.equal(sceneAxis.hasAttribute('hidden'),true,'再次点击场景切片图标收起时间轴');

        const longPressDown=dispatchBubbling(doc,playerWindow,uiEvent('keydown',{key:' ',code:'Space'}));
        assert.equal(longPressDown.defaultPrevented,true,'Space 被播放器播控路由接管');
        await wait(180);
        assert.equal(mediaCanvasViewport.classList.contains('is-panning'),false,'按住 Space 不启动画布抓手');
        const panXBeforeSpace=state.mediaCanvasX;
        dispatchBubbling(doc,secondNode,uiEvent('pointerdown',{button:0,pointerId:10,clientX:50,clientY:90}));
        assert.equal(mediaCanvasViewport.classList.contains('is-panning'),false,'Space 加左键仍不会抓手平移');
        dispatchBubbling(doc,doc,uiEvent('pointerup',{button:0,pointerId:10,clientX:50,clientY:90}));
        dispatchBubbling(doc,playerWindow,uiEvent('keyup',{key:' ',code:'Space'}));
        await wait(10);
        assert.equal(selectedVideo.playCalls,1,'长按 Space 仍只切换当前视频播放');
        assert.equal(state.mediaCanvasX,panXBeforeSpace,'Space 不会改变画布位置');
        const middlePanStartX=state.mediaCanvasX;
        dispatchBubbling(doc,playerWindow,uiEvent('pointerdown',{button:1,pointerId:11,clientX:50,clientY:90}));
        assert.equal(mediaCanvasViewport.classList.contains('is-panning'),true,'中键按下进入画布抓手');
        dispatchBubbling(doc,doc,uiEvent('pointermove',{pointerId:11,clientX:70,clientY:90}));
        dispatchBubbling(doc,doc,uiEvent('pointermove',{pointerId:11,clientX:82,clientY:90}));
        dispatchBubbling(doc,doc,uiEvent('pointermove',{pointerId:11,clientX:95,clientY:90}));
        dispatchBubbling(doc,doc,uiEvent('pointerup',{pointerId:11,clientX:95,clientY:90}));
        assert.ok(Math.abs((state.mediaCanvasX-middlePanStartX)*state.mediaCanvasScale-45)<0.001,'中键抓手按鼠标屏幕位移 1:1 平移画布');
        assert.equal(selectedVideo.playCalls,1,'中键抓手不触发视频播放');
        selectedVideo.pause();
        selectedVideo.playCalls=0;
        selectedVideo.pauseCalls=0;
        const transportPlay=secondCard.querySelector('.asset-detail-video-primary-controls [data-detail-video-action="toggle"]');
        transportPlay.focus();
        dispatchBubbling(doc,transportPlay,uiEvent('click',{detail:1}));
        await wait(10);
        assert.equal(selectedVideo.playCalls,1,'运输栏播放键启动当前播放器视频');
        dispatchBubbling(doc,selectedVideo,uiEvent('play'));
        host.main.gwCallNow('preview','syncDetailVideoControls',selectedVideo);
        await wait(40);
        const leftVuValue=secondCard.querySelector('[data-detail-video-vu-value="left"]')?.textContent;
        const rightVuValue=secondCard.querySelector('[data-detail-video-vu-value="right"]')?.textContent;
        assert.match(leftVuValue || '',/^-?\d+ dB$/,'播放后 VU 左声道读数与单位分开显示');
        assert.match(rightVuValue || '',/^-?\d+ dB$/,'播放后 VU 右声道读数与单位分开显示');
        assert.equal(secondCard.querySelector('[data-detail-video-vu-unit]')?.hasAttribute('hidden'),false,'有真实电平时显示独立 dB 单位');
        assert.notEqual(secondCard.querySelector('[data-detail-video-vu-fill="left"]')?.style.width,'0%','左声道电平会驱动横向电平条');
        assert.notEqual(secondCard.querySelector('[data-detail-video-vu-fill="right"]')?.style.width,'0%','右声道电平会驱动横向电平');
        assert.equal(audioMock.instances[0]?.directConnections.includes(audioMock.instances[0]?.destination),true,'分析器保留视频原声直连扬声器');
        assert.equal(audioMock.instances[0]?.gains[0]?.gain.value,0,'电平分析支路零增益，不叠加或改变原声');
        dispatchBubbling(doc,playerWindow,uiEvent('pointerover'));
        assert.equal(secondNode.classList.contains('is-video-center-play-revealed'),false,'播放中悬停画面不显示中央暂停按钮');
        selectedVideo.pause();
        dispatchBubbling(doc,selectedVideo,uiEvent('pause'));
        await wait(20);
        assert.equal(secondCard.querySelector('[data-detail-video-vu-value="left"]')?.textContent,'-','暂停后停止显示实时电平');
        selectedVideo.pause();
        selectedVideo.playCalls=0;
        selectedVideo.pauseCalls=0;
        const shortDown=dispatchBubbling(doc,secondNode,uiEvent('keydown',{key:' ',code:'Space'}));
        dispatchBubbling(doc,secondNode,uiEvent('keyup',{key:' ',code:'Space'}));
        await wait(10);
        assert.equal(shortDown.defaultPrevented,true,'活动视频节点上的 Space 由产品键盘路由接管');
        assert.equal(selectedVideo.playCalls,1,'短按 Space 播放当前活动且选中的视频');

        const thirdNode=doc.querySelector(`[data-detail-media-canvas-node="${third.id}"]`);
        const thirdVideo=installPlayback(thirdNode.querySelector('video.asset-detail-player'));
        const inactiveNodeSpace=dispatchBubbling(doc,thirdNode,uiEvent('keydown',{key:' ',code:'Space'}));
        dispatchBubbling(doc,thirdNode,uiEvent('keyup',{key:' ',code:'Space'}));
        await wait(10);
        assert.equal(inactiveNodeSpace.defaultPrevented,true,'非活动视频节点的 Space 路由被接管');
        assert.equal(host.main.detailViewerState.mediaCanvasActiveId,second.id,'非活动节点 Space 不切换活动素材');
        assert.equal(thirdVideo.playCalls,0,'未选中的视频节点 Space 不会越权播放');
        assert.equal(selectedVideo.paused,false,'未选中节点 Space 不会暂停活动视频');
        assert.equal(selectedVideo.playCalls,1,'未选中节点 Space 不触发活动视频播控');

        const libraryTab=doc.querySelector('[data-detail-media-sidebar-view="library"]');
        assert.ok(libraryTab,'产品侧栏提供图库标签');
        dispatchBubbling(doc,libraryTab,uiEvent('click'));
        await wait(30);
        assert.equal(host.main.detailViewerState.referenceCanvasMode,true,'切换图库标签仍处于参考画布模式');
        const libraryItem=doc.querySelector(`[data-detail-media-library-item="${libraryOnly.id}"]`);
        assert.ok(libraryItem,'产品素材图库包含未上画布的视频');
        const playCallsBeforeLibrarySpace=selectedVideo.playCalls;
        const librarySpace=dispatchBubbling(doc,libraryItem,uiEvent('keydown',{key:' ',code:'Space'}));
        dispatchBubbling(doc,libraryItem,uiEvent('keyup',{key:' ',code:'Space'}));
        assert.equal(librarySpace.defaultPrevented,true,'图库 Space 继续由图库选择动作处理');
        assert.equal(state.mediaCanvasLibrarySelectedId,libraryOnly.id,'图库 Space 选择素材项');
        assert.equal(selectedVideo.playCalls,playCallsBeforeLibrarySpace,'图库 Space 不会播放活动视频');
        assert.equal(selectedVideo.pauseCalls,0,'图库 Space 不会暂停活动视频');

        const onCanvasLibraryItem=doc.querySelector(`[data-detail-media-library-item="${first.id}"]`);
        assert.ok(onCanvasLibraryItem,'图库能识别已在画布上的视频');
        const activateCanvasItem=dispatchBubbling(doc,onCanvasLibraryItem,uiEvent('keydown',{key:' ',code:'Space'}));
        dispatchBubbling(doc,onCanvasLibraryItem,uiEvent('keyup',{key:' ',code:'Space'}));
        await wait(30);
        assert.equal(activateCanvasItem.defaultPrevented,true,'图库中已上画布的视频由 Space 选择路由接管');
        assert.equal(host.main.detailViewerState.mediaCanvasActiveId,first.id,'Space 选择画布列表视频时活动播放器切换到该视频');
        assert.ok(doc.querySelector(`[data-detail-media-canvas-node="${first.id}"] [data-detail-video-player-card]`),'列表 Space 后一体化播放器卡跟随活动视频');
        const firstPlayerCard=doc.querySelector(`[data-detail-media-canvas-node="${first.id}"] [data-detail-video-player-card]`);
        firstPlayerCard.remove();
        const firstNode=doc.querySelector(`[data-detail-media-canvas-node="${first.id}"]`);
        dispatchBubbling(doc,firstNode,uiEvent('pointerdown',{button:0,pointerId:11,clientX:84,clientY:84}));
        dispatchBubbling(doc,firstNode,uiEvent('pointerup',{button:0,pointerId:11,clientX:84,clientY:84}));
        await wait(40);
        assert.ok(doc.querySelector(`[data-detail-media-canvas-node="${first.id}"] [data-detail-video-player-card]`),'活动选中视频缺失控制卡时，下一次选择同步会恢复播放器控件');
    }finally{
        restoreSelectors();
        if(originalReplaceWith) nodePrototype.replaceWith=originalReplaceWith; else delete nodePrototype.replaceWith;
        if(originalAppend) nodePrototype.append=originalAppend; else delete nodePrototype.append;
        nodePrototype.focus=originalFocus;
        nodePrototype.blur=originalBlur;
        host.dispose();
        if(previousCss===undefined) delete globalThis.CSS; else globalThis.CSS=previousCss;
        audioMock.restore();
        restoreTimers();
    }
});

test('QIN-683：素材库网格和列表 Space 继续进入既有预览路由',async()=>{
    const restoreTimers=trackTimers();
    const previousCss=globalThis.CSS;
    globalThis.CSS={escape:value=>String(value).replace(/[^a-zA-Z0-9_-]/g,'\\$&')};
    const host=await createAssetViewHost({tab:null});
    const nodePrototype=Object.getPrototypeOf(host.document.body);
    const originalQueryAll=nodePrototype.querySelectorAll;
        const originalFocus=nodePrototype.focus;
        const focusedRegistryCards=[];
        nodePrototype.focus=function(...args){
            if(this.matches?.('[data-registry-card]')) focusedRegistryCards.push(this);
            return originalFocus?.apply(this,args);
        };
    nodePrototype.querySelectorAll=function(selector){
        const scopeChild=String(selector).match(/^:scope\s*>\s*(.+)$/);
        if(scopeChild) return this.children.filter(child=>child.matches(scopeChild[1]));
        return originalQueryAll.call(this,String(selector).replace(/\s*>\s*/g,'>'));
    };
    const restoreSelectors=normalizeSelectorCombinators(host.document);
    try{
        const asset=video('qin-683-registry-space','registry-canvas');
        host.main.setRegistryAssets([asset]);
        await host.setTab('registry');
        const doc=host.document;
        const pressCard=async card=>{
            const focusCount=focusedRegistryCards.length;
            dispatchBubbling(doc,card,uiEvent('click',{button:0,detail:1}));
            assert.equal(focusedRegistryCards.length,focusCount+1,'鼠标选中网格/列表素材后主动保留素材卡键盘焦点');
            assert.equal(focusedRegistryCards.at(-1),card,'焦点落在刚才选中的素材卡');
            const down=dispatchBubbling(doc,card,uiEvent('keydown',{key:' ',code:'Space'}));
            assert.equal(down.defaultPrevented,true,'素材库媒体路由接管 Space 并阻止页面滚动');
            await wait(30);
            assert.equal(host.main.detailViewerState.open,true,'Space 通过真实产品预览入口打开详情');
            assert.equal(host.main.detailViewerState.id,asset.id,'预览打开当前卡片素材');
            host.main.closeDetailPreview();
            await wait(40);
        };
        let card=doc.querySelector(`[data-registry-card="${asset.id}"]`);
        assert.ok(card,'产品资产网格已渲染目标素材');
        await pressCard(card);

        const listButton=doc.querySelector('[data-registry-layout="list"]');
        assert.ok(listButton,'产品工具栏提供列表布局切换');
        dispatchBubbling(doc,listButton,uiEvent('click'));
        await wait(40);
        card=doc.querySelector(`.registry-list-row[data-registry-card="${asset.id}"]`);
        assert.ok(card,'产品资产列表已渲染目标素材');
        await pressCard(card);
    }finally{
        restoreSelectors();
        nodePrototype.querySelectorAll=originalQueryAll;
        if(originalFocus) nodePrototype.focus=originalFocus; else delete nodePrototype.focus;
        host.dispose();
        restoreTimers();
        if(previousCss===undefined) delete globalThis.CSS; else globalThis.CSS=previousCss;
    }
});
