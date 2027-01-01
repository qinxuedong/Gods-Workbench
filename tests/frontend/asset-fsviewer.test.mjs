/** QIN-570：资产库 F 键真全屏查看当前素材（不再打开 Coverflow）。 */
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import test from 'node:test';
import {createAssetViewHost, wait} from './asset-view-harness.mjs';
import { readCssAggregate } from './css-aggregate.mjs';

const MANAGER = [        '../../web/js/modules/asset-manager/registry-selection.js', '../../web/js/modules/asset-manager/registry-index-jobs.js', '../../web/js/modules/asset-manager/registry-directory-settings.js',
        '../../web/js/modules/asset-manager/registry-events-click.js', '../../web/js/modules/asset-manager/registry-events-folder.js', '../../web/js/modules/asset-manager/registry-filters-font.js',
        '../../web/js/modules/asset-manager/registry-filters-version.js', '../../web/js/modules/asset-manager/registry-filters-list.js', '../../web/js/modules/asset-manager/registry-filters-source.js',
        '../../web/js/modules/asset-manager/registry-helpers.js', '../../web/js/modules/asset-manager/registry-render.js', '../../web/js/modules/asset-manager/registry-filters-filter.js',
        '../../web/js/modules/asset-manager/registry-events-structure.js', '../../web/js/modules/asset-manager/registry-filters-board.js', '../../web/js/modules/asset-manager/registry-filters-facet.js',
        '../../web/js/modules/asset-manager/registry-filters-folder.js', '../../web/js/modules/asset-manager/registry-filters-structure.js', '../../web/js/modules/asset-manager/registry-filters.js',
        '../../web/js/modules/asset-manager/registry-grid-source.js', '../../web/js/modules/asset-manager/registry-grid-tree.js', '../../web/js/modules/asset-manager/registry-remote-actions.js',
        '../../web/js/modules/asset-manager/registry-tree-board.js', '../../web/js/modules/asset-manager/registry-filters-group.js', '../../web/js/modules/asset-manager/registry-grid.js',
        '../../web/js/modules/asset-manager/registry-selection-board.js', '../../web/js/modules/asset-manager/registry-tree.js', '../../web/js/modules/asset-manager/detail-drawer.js',
        '../../web/js/modules/asset-manager/registry-grid-board.js', '../../web/js/modules/asset-manager/registry-grid-group.js', '../../web/js/modules/asset-manager/registry-tree-query.js',
        '../../web/js/modules/asset-manager/registry-filters-virtual.js', '../../web/js/modules/asset-manager/registry-grid-folder.js', '../../web/js/modules/asset-manager/registry-filters-rack.js',
        '../../web/js/modules/asset-manager/registry-structure-menu.js', '../../web/js/modules/asset-manager/registry-tree-tree.js', '../../web/js/modules/asset-manager/registry-tree-folder.js',
        '../../web/js/modules/asset-manager/registry-tree-group.js', '../../web/js/modules/asset-manager/registry-filters-detail.js', '../../web/js/modules/asset-manager/registry-grid-structure.js',
        '../../web/js/modules/asset-manager/registry-selection-group.js', '../../web/js/modules/asset-manager/registry-filters-query.js', '../../web/js/modules/asset-manager/registry-filters-tree.js',
        '../../web/js/modules/asset-manager/registry-events-source.js', '../../web/js/modules/asset-manager/registry-grid-query.js', '../../web/js/modules/asset-manager/registry-events-board.js',
        '../../web/js/modules/asset-manager/registry-events-query.js', '../../web/js/modules/asset-manager/registry-events.js', '../../web/js/modules/asset-manager/registry-state-structure.js',
        '../../web/js/modules/asset-manager/registry-tree-structure.js', '../../web/js/modules/asset-manager/registry-session.js', '../../web/js/modules/asset-manager/registry-events-preview.js',
        '../../web/js/modules/asset-manager/registry-state-group.js', '../../web/js/modules/asset-manager/domain-gate.js', '../../web/js/modules/asset-manager/preview.js', '../../web/js/modules/asset-manager/preview-audio.js', '../../web/js/modules/asset-manager/preview-batch-jobs.js', '../../web/js/modules/asset-manager/preview-comfy.js', '../../web/js/modules/asset-manager/preview-document-render.js', '../../web/js/modules/asset-manager/preview-document.js', '../../web/js/modules/asset-manager/preview-events-actions.js', '../../web/js/modules/asset-manager/preview-events-render.js', '../../web/js/modules/asset-manager/preview-events.js', '../../web/js/modules/asset-manager/preview-image-editor-render.js', '../../web/js/modules/asset-manager/preview-image-editor.js', '../../web/js/modules/asset-manager/preview-image.js', '../../web/js/modules/asset-manager/preview-inspector-actions.js', '../../web/js/modules/asset-manager/preview-inspector-controls.js', '../../web/js/modules/asset-manager/preview-inspector-render.js', '../../web/js/modules/asset-manager/preview-inspector.js', '../../web/js/modules/asset-manager/preview-lightbox.js', '../../web/js/modules/asset-manager/preview-state.js', '../../web/js/modules/asset-manager/preview-video-actions.js', '../../web/js/modules/asset-manager/preview-video-render.js', '../../web/js/modules/asset-manager/preview-video-storyboard-render.js', '../../web/js/modules/asset-manager/preview-video-storyboard.js', '../../web/js/modules/asset-manager/preview-video.js'].map((rel) => readFileSync(new URL(rel, import.meta.url), 'utf8')).join('\n');
const GUIDE = readFileSync(new URL('../../docs/guides/KEYBOARD-SHORTCUTS.md', import.meta.url), 'utf8');
const CSS = readCssAggregate(new URL('../../web/css/pages/asset-manager.css', import.meta.url));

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

function createShowHarness(assetsPreview){
    return new Function('document', 'assetPreviewUrl', `
        ${functionSource(MANAGER, 'registryFullscreenViewerMediaUrl')}
        ${functionSource(MANAGER, 'registryFullscreenViewerPosterUrl')}
        ${functionSource(MANAGER, 'registryFullscreenViewerShow')}
        return {show:registryFullscreenViewerShow};
    `)(createFakeDocument(), assetsPreview);
}

function createFakeElement(tag){
    return {
        tagName: tag,
        src: '',
        alt: '',
        poster: '',
        controls: false,
        autoplay: false,
        playsInline: false,
        decoding: '',
        setAttribute(){},
        append(){},
    };
}

function createFakeDocument(){
    const created = [];
    return {
        created,
        createElement(tag){
            const element = createFakeElement(tag);
            created.push(element);
            return element;
        },
    };
}

function mediaKey(type,key=' ',code='Space',target=null){
    return {type,key,code,target,repeat:false,ctrlKey:false,metaKey:false,altKey:false,isComposing:false,
        defaultPrevented:false,prevented:false,stopped:false,
        preventDefault(){this.defaultPrevented=true;this.prevented=true;},stopPropagation(){this.stopped=true;}};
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

function createShowState(items){
    const spans = {name:{textContent:''}, count:{textContent:''}};
    const stages = [];
    return {
        items,
        index: 0,
        stages,
        overlay: {
            querySelector(selector){
                if(selector.includes('-stage')){
                    const stage = {children:[], replaceChildren(){ this.children.length = 0; }, append(child){ this.children.push(child); }};
                    stages.push(stage);
                    return stage;
                }
                if(selector.includes('-name')) return spans.name;
                if(selector.includes('-count')) return spans.count;
                return null;
            },
        },
        spans,
    };
}

test('F 路由真全屏查看器，Enter 保持 Coverflow，查看器内 F/Esc 关闭', () => {
    assert.match(MANAGER, /function openRegistryAssetFullscreenViewer\(trigger=null, options=\{\}\)\{/);
    // QIN-591：Enter/F 派发 gwCall 化（登记在案），快捷键语义不变。
    assert.match(MANAGER, /if\(event\.key === 'Enter'\)\{\s*gwCall\('coverflow-bridge', 'openRegistryCoverflow', document\.activeElement/);
    assert.match(MANAGER, /gwCall\('preview', 'openRegistryAssetFullscreenViewer', document\.activeElement, \{currentAssetId:String\(current\.asset_id \|\| current\.id \|\| ''\)\}\)/);
    assert.match(MANAGER, /toLowerCase\(\) === 'f' && registryFullscreenViewerState\)\{/);
    assert.match(MANAGER, /document\.addEventListener\('keydown', state\.onKeydown, true\)/);
    assert.match(MANAGER, /if\(registryFullscreenViewerState === state && !document\.fullscreenElement\)\{\s*closeRegistryAssetFullscreenViewer\(\);/);
    assert.match(MANAGER, /markAssetFloatingSurface\(overlay, \{surface:'asset-fsviewer'/);
    assert.match(MANAGER, /overlay\.tabIndex = -1;\s*overlay\.focus\(\{preventScroll:true\}\)/);
    assert.match(MANAGER, /enterPromise\.catch\(err => console\.warn\('\[AssetManager\] 进入真全屏失败（回落页面内覆盖层）:', err\)\)/);
    assert.match(GUIDE, /`F` \| 真全屏查看当前选中图片\/视频/);
    assert.match(GUIDE, /`Enter` \| 打开当前选中图片\/视频的 Coverflow 轮播/);
    assert.match(CSS, /\.gw-asset-fsviewer \{ position:fixed; inset:0;/);
});

test('QIN-683：真全屏视频短按 Space 播放/暂停，图片不播放',async()=>{
    const restoreTimers=trackTimers();
    const host=await createAssetViewHost({
        tab:'registry',
        fetchImpl:async()=>({ok:true,status:200,json:async()=>({asset:{},versions:[],items:[],total:0,roots:[]})}),
    });
    const bodyPrototype=Object.getPrototypeOf(host.document.body);
    const originalAppend=bodyPrototype.append;
    const originalHTMLElement=Object.getOwnPropertyDescriptor(globalThis,'HTMLElement');
    Object.defineProperty(globalThis,'HTMLElement',{configurable:true,writable:true,value:bodyPrototype.constructor});
    if(typeof originalAppend!=='function') bodyPrototype.append=function(...nodes){
        nodes.forEach(node=>this.appendChild(typeof node==='string' ? host.document.createTextNode(node) : node));
    };
    try{
        const clip={id:'qin-683-fs-video',asset_id:'qin-683-fs-video',name:'fs.mp4',kind:'video',mime_type:'video/mp4',url:'/media/fs.mp4',media_url:'/media/fs.mp4'};
        host.main.setRegistryAssets([clip]);
        await host.main.gwCall('preview','openRegistryAssetFullscreenViewer',null,{currentAssetId:clip.id});
        await wait(10);
        const overlay=host.document.querySelector('[data-gw-asset-fsviewer]');
        const video=overlay?.querySelector('[data-gw-asset-fsviewer-stage] video');
        assert.ok(video,'真全屏查看器创建原生 video 元素');
        video.paused=true; video.ended=false; video.playCalls=0; video.pauseCalls=0;
        video.play=()=>{video.playCalls+=1;video.paused=false;return Promise.resolve();};
        video.pause=()=>{video.pauseCalls+=1;video.paused=true;};
        const down=mediaKey('keydown',' ','Space',video);
        host.document.dispatchEvent(down);
        assert.equal(down.prevented,true,'真全屏拦截默认滚动');
        assert.equal(video.playCalls,1,'真全屏短按 Space 播放当前视频');
        host.document.dispatchEvent(mediaKey('keydown',' ','Space',video));
        assert.equal(video.paused,true,'再次短按暂停当前视频');

        const state=host.main.registryFullscreenViewerState;
        state.items=[{id:'qin-683-fs-image',mediaKind:'image',name:'still.png',mediaSrc:'/media/still.png'}];
        state.index=0;
        const imageSpace=mediaKey('keydown',' ','Space',overlay);
        host.document.dispatchEvent(imageSpace);
        assert.equal(imageSpace.prevented,true);
        assert.equal(video.playCalls,1,'当前项为图片时不触发视频播放');
    } finally {
        await host.main.gwCall('preview','closeRegistryAssetFullscreenViewer',{restoreFocus:false}).catch(()=>{});
        host.dispose();
        if(originalAppend) bodyPrototype.append=originalAppend; else delete bodyPrototype.append;
        if(originalHTMLElement) Object.defineProperty(globalThis,'HTMLElement',originalHTMLElement); else delete globalThis.HTMLElement;
        restoreTimers();
    }
});

test('查看器渲染原片地址并循环切换，底部状态行计数', () => {
    const harness = createShowHarness(url => `${url}!preview`);
    const items = [
        {id:'a', mediaKind:'image', name:'owl.png', mediaSrc:'/media/a.png'},
        {id:'b', mediaKind:'video', name:'clip.mp4', mediaSrc:'/media/b.mp4'},
        {id:'c', mediaKind:'image', name:'third.png', mediaSrc:'/media/c.png'},
    ];
    const state = createShowState(items);
    harness.show(state, 0);
    assert.equal(state.index, 0);
    assert.equal(state.spans.name.textContent, 'owl.png');
    assert.equal(state.spans.count.textContent, '1 / 3');
    harness.show(state, -1);
    assert.equal(state.index, 2);
    assert.equal(state.spans.count.textContent, '3 / 3');
    harness.show(state, 1);
    assert.equal(state.index, 1);
    assert.equal(state.spans.name.textContent, 'clip.mp4');
    assert.equal(state.spans.count.textContent, '2 / 3');
    harness.show(state, 3);
    assert.equal(state.index, 0);
    const stages = state.stages;
    assert.equal(stages[0].children[0].src, '/media/a.png');
    assert.equal(stages[0].children[0].alt, 'owl.png');
    assert.equal(stages[2].children[0].src, '/media/b.mp4');
    assert.equal(stages[2].children[0].controls, true);
    assert.equal(stages[2].children[0].autoplay, true);
    assert.equal(stages[2].children[0].playsInline, true);
    assert.equal(stages[2].children[0].poster, '/media/b.mp4!preview');
});

test('关闭真全屏查看器：移除监听与 overlay、退出全屏并返还焦点', () => {
    const closeHarness = new Function('document', `
        let registryFullscreenViewerState = null;
        // QIN-591：拆分后写入经主文件导出的 setter，桩把 setter 落回本夹具的局部状态。
        function setRegistryFullscreenViewerState(value){ registryFullscreenViewerState = value; }
        ${functionSource(MANAGER, 'closeRegistryAssetFullscreenViewer')}
        return {
            close:closeRegistryAssetFullscreenViewer,
            setState:value => { registryFullscreenViewerState = value; },
        };
    `)(createFakeCloseDocument());
    assert.equal(closeHarness.close(), false);

    const events = createFakeCloseDocument();
    const closeHarness2 = new Function('document', `
        let registryFullscreenViewerState = null;
        // QIN-591：拆分后写入经主文件导出的 setter，桩把 setter 落回本夹具的局部状态。
        function setRegistryFullscreenViewerState(value){ registryFullscreenViewerState = value; }
        ${functionSource(MANAGER, 'closeRegistryAssetFullscreenViewer')}
        return {
            close:closeRegistryAssetFullscreenViewer,
            setState:value => { registryFullscreenViewerState = value; },
        };
    `)(events);
    const state = {
        overlay:{remove(){ events.removedOverlay += 1; }},
        trigger:{focus(){ events.focusCalls += 1; }},
        onKeydown(){},
        onFullscreenChange(){},
    };
    closeHarness2.setState(state);
    assert.equal(closeHarness2.close(), true);
    assert.equal(events.removedOverlay, 1);
    assert.equal(events.focusCalls, 1);
    assert.equal(events.captureRemovals, 1);
    assert.equal(closeHarness2.close(), false);
});

function createFakeCloseDocument(){
    return {
        fullscreenElement: null,
        removedOverlay: 0,
        focusCalls: 0,
        captureRemovals: 0,
        removeEventListener(name, fn, options){
            if(name === 'keydown' && options === true) this.captureRemovals += 1;
        },
        exitFullscreen(){
            return {catch(){}};
        },
    };
}

