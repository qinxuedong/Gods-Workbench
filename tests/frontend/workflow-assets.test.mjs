import assert from 'node:assert/strict';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { createAssetViewHost, findJsFunctionEnd, openAssetModuleHost } from './asset-view-harness.mjs';
import test from 'node:test';
import {readFileSync} from 'node:fs';
import {createContext, runInContext} from 'node:vm';
import {workflowAssetId, workflowLibraryId, workflowCategoryId, workflowSourceId, zipWorkflowFiles} from '../../web/js/modules/asset-manager/workflow-assets.js';

test('素材页读取canonical标识，兼容旧字段但不覆盖长ID', () => {
    assert.equal(workflowAssetId({asset_id:'asset-current',id:'old'}),'asset-current');
    assert.equal(workflowLibraryId({library_id:'library-current',id:'old'}),'library-current');
    assert.equal(workflowCategoryId({category_id:'category-current',id:'old'}),'category-current');
    assert.equal(workflowAssetId({id:'legacy'}),'legacy');
});
test('仅同源工作台深链可以作为可编辑来源', () => {
    const origin='http://127.0.0.1:2077';
    assert.equal(workflowSourceId({url:'/static/pages/workflow.html?id=wf-1'},origin),'wf-1');
    for(const url of ['https://example.invalid/static/pages/workflow.html?id=wf-1','javascript:alert(1)',
        '/static/pages/workflow.html?id=..%2Fsecret','/static/other.html?id=wf-1']) {
        assert.equal(workflowSourceId({url},origin),'');
    }
});
test('批量导出限制在取得完整包前拒绝空集合、过多文档和超量字节', () => {
    assert.throws(()=>zipWorkflowFiles([]),/1～100/);
    assert.throws(()=>zipWorkflowFiles(Array(101).fill({name:'file.json',content:'{}'})),/1～100/);
    assert.throws(()=>zipWorkflowFiles([{name:'file.json',content:new Uint8Array(30*1024*1024+1)}]),/超过限制/);
});

function deletionHarness(getDocument, deleteDocument) {
    const source = [
    '../../web/js/modules/asset-manager.js',
    '../../web/js/modules/asset-manager/organize.js',
    '../../web/js/modules/asset-manager/organize-batch-ops.js',
    '../../web/js/modules/asset-manager/organize-boards-render.js',
    '../../web/js/modules/asset-manager/organize-boards.js',
    '../../web/js/modules/asset-manager/organize-dialogs.js',
    '../../web/js/modules/asset-manager/organize-folders-actions.js',
    '../../web/js/modules/asset-manager/organize-folders-render.js',
    '../../web/js/modules/asset-manager/organize-folders.js',
    '../../web/js/modules/asset-manager/organize-libraries-render.js',
    '../../web/js/modules/asset-manager/organize-libraries.js',
    '../../web/js/modules/asset-manager/organize-projects.js',
    '../../web/js/modules/asset-manager/organize-prompts.js',
    '../../web/js/modules/asset-manager/organize-state.js',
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
    '../../web/js/modules/asset-manager/media-canvas.js',
    '../../web/js/modules/asset-manager/media-canvas-annotations.js',
    '../../web/js/modules/asset-manager/media-canvas-events.js',
    '../../web/js/modules/asset-manager/media-canvas-export.js',
    '../../web/js/modules/asset-manager/media-canvas-library.js',
    '../../web/js/modules/asset-manager/media-canvas-selection-render.js',
    '../../web/js/modules/asset-manager/media-canvas-selection.js',
    '../../web/js/modules/asset-manager/media-canvas-state.js',
    '../../web/js/modules/asset-manager/media-canvas-timeline.js',
    '../../web/js/modules/asset-manager/media-canvas-viewport-actions.js',
    '../../web/js/modules/asset-manager/media-canvas-viewport-render.js',
    '../../web/js/modules/asset-manager/media-canvas-viewport.js',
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
    const start = source.indexOf('async function deleteWorkflowItem(');
    const body = source.slice(start, source.indexOf('\nasync function deleteSelectedWorkflows(', start));
    const frames = [];
    const context = createContext({
        findWorkflowItem: () => ({asset_id:'asset-one'}), workflowSourceId: () => 'workflow-one',
        pendingDeleteAssetId:'', workflowDeleteVersions:new Map(), workflowDeleteBusy:new Set(),
        selectedWorkflowIds:new Set(), selectedWorkflowId:'asset-one',
        assetManagerApi:{getWorkflowDocument:getDocument, deleteWorkflowDocument:deleteDocument},
        apiJsonResponse:async value=>value, loadAll:async()=>{}, setStatus:()=>{},
        render:()=>frames.push(context.workflowDeleteBusy.has('asset-one')),
    });
    // QIN-591：pendingDeleteAssetId/selectedWorkflowId 为跨文件写状态，域内写入经主文件导出的
    // setter（登记在案）；测试桩把 setter 落回夹具状态，VERSION_CONFLICT_MESSAGE 取主文件真实常量。
    runInContext([
        'function setPendingDeleteAssetId(value){ pendingDeleteAssetId = value; }',
        'function setSelectedWorkflowId(value){ selectedWorkflowId = value; }',
        "const VERSION_CONFLICT_MESSAGE = '内容已变化，请刷新';",
        body,
    ].join('\n'), context);
    return {context, frames, remove:()=>runInContext('deleteWorkflowItem("asset-one")', context)};
}

test('取版本期间重复点击不重复请求，确认后仅删除已捕获版本', async () => {
    let release, reads=0;
    const pending=new Promise(resolve=>release=resolve), deleted=[];
    const h=deletionHarness(()=>{reads++;return pending;}, async(id,version)=>deleted.push([id,version]));
    const first=h.remove();
    const duplicate=h.remove();
    release({version:3});await Promise.all([first,duplicate]);
    assert.equal(h.frames[0],true);
    assert.equal(reads,1);assert.deepEqual(deleted,[]);
    assert.equal(h.context.pendingDeleteAssetId,'asset-one');
    assert.equal(h.context.workflowDeleteBusy.size,0);
    await h.remove();
    assert.deepEqual(deleted,[['workflow-one',3]]);
});

test('删除请求期间重复确认只发一次，冲突后解除锁且不沿用旧确认', async () => {
    let reject, deletes=0;
    const pending=new Promise((resolve, fail)=>reject=fail);
    const h=deletionHarness(async()=>({version:2}),()=>{deletes++;return pending;});
    await h.remove();
    const confirmation=h.remove();
    const duplicate=h.remove();
    const settled=Promise.allSettled([confirmation,duplicate]);
    reject(new Error('版本冲突'));const results=await settled;
    assert.equal(deletes,1);
    assert.equal(results[0].status,'rejected');assert.match(results[0].reason.message,/版本冲突/);
    assert.equal(h.context.workflowDeleteBusy.size,0);
    assert.equal(h.context.pendingDeleteAssetId,'');
    assert.equal(h.context.workflowDeleteVersions.size,0);
});

function sourceBetween(source, startMarker, endMarker) {
    const start = source.indexOf(startMarker);
    const fnEnd = start >= 0 && /^(?:async\s+)?function\s/.test(startMarker) ? findJsFunctionEnd(source, start) : -1;
    const markerEnd = start >= 0 ? source.indexOf(endMarker, start) : -1;
    const end = fnEnd > start ? fnEnd : markerEnd;
    assert.notEqual(start, -1, `missing source marker: ${startMarker}`);
    assert.notEqual(end, -1, `missing source marker: ${endMarker}`);
    return source.slice(start, end);
}

async function closeWfHost(h) {
    const sg = await h.get('setDeferredDomainsOpen').catch(() => null);
    if (typeof sg === 'function') sg(false);
    await new Promise(resolve => setTimeout(resolve, 60));
    h.dispose();
}

async function registryTypeHarness() {
    const helperSrc = readFileSync(new URL('../../web/js/modules/asset-manager/registry-helpers.js', import.meta.url), 'utf8');
    assert.ok(helperSrc.includes('function assetKind('), 'assetKind implementation present');
    const host = await openAssetModuleHost();
    const [assetKind, detailViewerType, registryCoverflowSourceMediaKind] = await Promise.all([
        host.get('assetKind'),
        host.get('detailViewerType'),
        host.get('registryCoverflowSourceMediaKind'),
    ]);
    return {
        assetKind,
        detailViewerType,
        registryCoverflowSourceMediaKind,
        close: () => closeWfHost(host),
    };
}

test('工作流深链即使名称带图片扩展名也不分类为媒体', async () => {
    const h = await registryTypeHarness();
    try {
        const item = {name:'workflow-preview.png', url:'/static/pages/workflow.html?id=wf-preview'};
        assert.equal(h.assetKind(item), 'workflow');
        assert.equal(h.detailViewerType('registry', item), 'workflow');
        assert.equal(h.registryCoverflowSourceMediaKind('registry', {...item, kind:'image'}), '');
    } finally {
        await h.close();
    }
});

test('工作流深链不会进入画布媒体列表或生成媒体元素', async () => {
    const host = await createAssetViewHost();
    try {
        const main = await import(pathToFileURL(path.join(host.tree, 'web/js/modules/asset-manager.js')).href);
        const mediaCanvas = await import(pathToFileURL(path.join(host.tree, 'web/js/modules/asset-manager/media-canvas.js')).href);
        const item = {
            id: 'workflow-canvas-item',
            name: 'workflow-preview.png',
            url: '/static/pages/workflow.html?id=wf-preview',
        };
        main.detailViewerState.source = 'registry';
        main.detailViewerState.mediaCanvasItems = [item];
        main.detailViewerState.mediaCanvasLayout = {};
        const rendered = mediaCanvas.renderDetailMediaCanvasNode('registry', item);
        assert.equal(main.detailMediaCanvasItems().length, 0);
        assert.match(rendered, /workflow-file-icon/);
        assert.doesNotMatch(rendered, /<(?:img|video)\b/i);
        assert.doesNotMatch(rendered, /workflow\.html/i);
    } finally {
        host.dispose();
    }
});

function marqueeHarness(zone) {
    const source = [
    '../../web/js/modules/asset-manager.js',
    '../../web/js/modules/asset-manager/organize.js',
    '../../web/js/modules/asset-manager/organize-batch-ops.js',
    '../../web/js/modules/asset-manager/organize-boards-render.js',
    '../../web/js/modules/asset-manager/organize-boards.js',
    '../../web/js/modules/asset-manager/organize-dialogs.js',
    '../../web/js/modules/asset-manager/organize-folders-actions.js',
    '../../web/js/modules/asset-manager/organize-folders-render.js',
    '../../web/js/modules/asset-manager/organize-folders.js',
    '../../web/js/modules/asset-manager/organize-libraries-render.js',
    '../../web/js/modules/asset-manager/organize-libraries.js',
    '../../web/js/modules/asset-manager/organize-projects.js',
    '../../web/js/modules/asset-manager/organize-prompts.js',
    '../../web/js/modules/asset-manager/organize-state.js',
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
    '../../web/js/modules/asset-manager/media-canvas.js',
    '../../web/js/modules/asset-manager/media-canvas-annotations.js',
    '../../web/js/modules/asset-manager/media-canvas-events.js',
    '../../web/js/modules/asset-manager/media-canvas-export.js',
    '../../web/js/modules/asset-manager/media-canvas-library.js',
    '../../web/js/modules/asset-manager/media-canvas-selection-render.js',
    '../../web/js/modules/asset-manager/media-canvas-selection.js',
    '../../web/js/modules/asset-manager/media-canvas-state.js',
    '../../web/js/modules/asset-manager/media-canvas-timeline.js',
    '../../web/js/modules/asset-manager/media-canvas-viewport-actions.js',
    '../../web/js/modules/asset-manager/media-canvas-viewport-render.js',
    '../../web/js/modules/asset-manager/media-canvas-viewport.js',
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
    const beginSource = sourceBetween(source, 'function beginMarqueeSelection(event){', '\nfunction updateMarqueeSelection');
    let created = 0, prevented = 0;
    const area = {appendChild(){}};
    const detail = {};
    const target = {
        closest(selector) {
            if(zone === 'detail' && selector.includes('[data-registry-detail]')) return detail;
            if(zone === 'player' && selector.includes('.asset-detail-player')) return detail;
            if(selector === '.content-scroll') return area;
            return null;
        },
    };
    const context = createContext({
        marqueeTargetSelector: () => '[data-registry-card]',
        activeTab:'registry',
        assetBoardById:() => null,
        registrySelectedIds:new Set(),
        selectedAssetIds:new Set(),
        selectedPromptIds:new Set(),
        selectedLocalUploadIds:new Set(),
        selectedCanvasAssetIds:new Set(),
        document:{createElement:() => { created += 1; return {style:{}}; }},
        updateMarqueeSelection:() => {},
    });
    context.event = {
        button:0,
        clientX:10,
        clientY:10,
        target,
        preventDefault:() => { prevented += 1; },
    };
    runInContext(`${beginSource}\nbeginMarqueeSelection(event)`, context);
    return {context, created:() => created, prevented:() => prevented};
}

test('详情面板与预览播放器中的指针按下不启动框选', () => {
    for(const zone of ['detail', 'player']) {
        const h = marqueeHarness(zone);
        assert.equal(h.context.marqueeState, undefined, zone);
        assert.equal(h.created(), 0, zone);
        assert.equal(h.prevented(), 0, zone);
    }
});

async function endMarqueeHarness(hasSelection) {
    const clearSrc = readFileSync(new URL('../../web/js/modules/asset-manager/registry-tree-rack.js', import.meta.url), 'utf8');
    assert.ok(clearSrc.includes('function clearRegistrySelectionDom('), 'clearRegistrySelectionDom present');
    const h = await openAssetModuleHost();
    const rsg = await h.importRel('registry-state-group.js');
    (await h.get('setActiveTabValue'))('registry');
    (await h.get('setRegistrySessionSuspended'))(false);
    (await h.get('setMarqueeState'))({mode:'registry', moved:false, box:{remove(){}}});
    (await h.get('setPendingBatchDelete'))('batch');
    (await h.get('setSelectedRegistryAssetId'))(hasSelection ? 'asset-one' : '');
    (await h.get('setRegistryDetail'))(hasSelection ? {id:'asset-one'} : null);
    const selectedIds = await h.get('registrySelectedIds');
    selectedIds.clear();
    if (hasSelection) selectedIds.add('asset-one');
    (await h.get('setRegistrySelectionAnchorId'))(hasSelection ? 'asset-one' : '');
    (await h.get('setRegistryManageMode'))(hasSelection);
    (await h.get('setRegistryBulkPanel'))(hasSelection ? 'tags' : '');
    let renders = 0;
    let syncs = 0;
    const proto = Object.getPrototypeOf(h.root);
    const desc = Object.getOwnPropertyDescriptor(proto, 'innerHTML');
    if (desc?.set) {
        Object.defineProperty(h.root, 'innerHTML', {
            configurable: true,
            get: () => desc.get.call(h.root),
            set(v) { renders += 1; desc.set.call(h.root, v); },
        });
    }
    const origQuerySelector = h.root.querySelector.bind(h.root);
    h.root.querySelector = selector => {
        if (selector === '.registry-content') syncs += 1;
        return origQuerySelector(selector);
    };
    try {
        (await h.get('endMarqueeSelection'))();
        await new Promise(resolve => setTimeout(resolve, 20));
    } finally {
        await closeWfHost(h);
    }
    return {
        context: {
            get selectedRegistryAssetId() { return rsg.selectedRegistryAssetId; },
            get registryDetail() { return rsg.registryDetail; },
            registrySelectedIds: selectedIds,
        },
        renders: () => renders,
        syncs: () => syncs,
    };
}

test('无位移空白点击只在存在选择时局部清选中状态', async () => {
    const empty = await endMarqueeHarness(false);
    assert.equal(empty.renders(), 0);
    assert.equal(empty.syncs(), 0);

    const selected = await endMarqueeHarness(true);
    assert.equal(selected.renders(), 0);
    assert.equal(selected.syncs(), 1);
    assert.equal(selected.context.selectedRegistryAssetId, '');
    assert.equal(selected.context.registryDetail, null);
    assert.equal(selected.context.registrySelectedIds.size, 0);
});
