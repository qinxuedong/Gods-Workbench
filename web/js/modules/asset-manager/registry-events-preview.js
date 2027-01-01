/**
 * Copyright 2026 qinxuedong (Gods-Workbench Authors)
 * SPDX-License-Identifier: FSL-1.1-Apache-2.0
 *
 * Licensed under the Functional Source License, Version 1.1, Apache 2.0
 * Future License (the "License"); you may not use this file except in
 * compliance with the License. You may obtain a copy of the License at
 *     https://fsl.software/
 *
 * Unless required by applicable law or agreed to in writing, software
 * distributed under the License is distributed on an "AS IS" BASIS,
 * WITHOUT WARRANTIES OR CONDITIONS OF ANY KIND, either express or implied.
 * See the License for the specific language governing permissions and
 * limitations under the License.
 */

import {beginDetailSpacePress, detailMediaCanvasAnnotations, detailMediaCanvasDrawings, detailMediaCanvasItems, detailMediaCanvasObjectIds, detailMediaCanvasSelectedIds, detailMediaCanvasSelectionObjectId, detailViewerVideo, detailViewerVideoItem, isDetailMediaCanvasMode} from './detail-drawer.js';
import {gwCall} from './domain-gate.js';
import {ALLOWED_ROOT_FIELD_KEY, THUMBNAIL_DIRECTORY_FIELD_KEY} from './registry-constants.js';
import {trapStorageSettingsFocus} from './registry-directory-settings.js';
import {currentCoverflowSpaceMedia, registryVisualType} from './registry-filters-query.js';
import {detailMediaCanvasSelectedCoverflowAssets, registryCoverflowSourceIsVisual, showAssetFailure} from './registry-filters-rack.js';
import {activeRegistryVisibleAssets, registryEditImageCandidate, setStatus} from './registry-filters-tree.js';
import {render} from './registry-filters-virtual.js';
import {openRegistryStructureReferenceCanvas} from './registry-grid-board.js';
import {currentDetailViewerReference, detailViewerItem, detailViewerType} from './registry-grid-folder.js';
import {saveAssetTreeEdit, savePromptTreeEdit, saveWorkflowTreeEdit} from './registry-grid-tree.js';
import {syncRegistryMetaTagsPanelDom} from './registry-grid.js';
import {editImageShortcutModalOpen, isBackquoteShortcut} from './registry-render.js';
import {prioritizedRegistryPreviewCall} from './registry-selection-board.js';
import {trapProjectDirectoryTemplateManagerFocus} from './registry-selection.js';
import {assetBoardById, captureRegistrySessionSelection} from './registry-session.js';
import {detailImageEditorState, detailMediaCanvasLibraryWidth, detailViewerState, registryAssets, registryDetail, registryFocusIndex, registryFullscreenViewerState, registryRecycleBinState, selectedRegistryAssetId, setRegistryDetail, setRegistryFocusIndex, setRegistryManageMode, setSelectedRegistryAssetId} from './registry-state-group.js';
import {activeTab, nativeFullscreenExitAbsorbEscape, pendingPurgeRoot, registryFocusRestoreId, registrySelectedIds, setFullscreenEscapeKeyDown, setNativeFullscreenExitAbsorbEscape, setPendingPurgeRoot, setRegistryFocusRestoreId, storageSettingsState} from './registry-state-structure.js';
import {boardFolderCreateState, boardSourceState, projectDirectoryTemplateManagerState, registryMetaTagsPanelOpen, registryVirtualState, serverDirectoryBrowserState, setAssetTreeEdit, setPromptTreeEdit, setRegistryMetaTagsPanelOpen, setRegistryMetaTagsSaveError, setServerDirectoryBrowserState, setWorkflowTreeEdit, thumbnailCacheSwitchState, thumbnailGeneratorState} from './registry-state.js';
import {closeDetailPreview} from './registry-tree-query.js';

document.addEventListener('keydown', event => {
    if(event.key === 'Escape'){
        if(registryMetaTagsPanelOpen){
            event.preventDefault();
            setRegistryMetaTagsPanelOpen(false);
            setRegistryMetaTagsSaveError('');
            syncRegistryMetaTagsPanelDom();
            render();
            return;
        }

        if(detailViewerState.mediaLutMenu?.open){
            event.preventDefault();
            gwCall('lut', 'closeDetailMediaLutMenu');
            return;
        }
        // 缓存目录切换弹窗属于最上层确认框，先于目录设置页自身状态处理。
        if(thumbnailCacheSwitchState.open){
            event.preventDefault();
            gwCall('settings', 'cancelThumbnailCacheSwitch');
            return;
        }
        if(pendingPurgeRoot){
            event.preventDefault();
            setPendingPurgeRoot(null);
            gwCall('settings', 'renderGlobalDirectorySettings');
            return;
        }
        if(serverDirectoryBrowserState.open){
            event.preventDefault();
            setServerDirectoryBrowserState({...serverDirectoryBrowserState, open:false, loading:false});
            gwCall('settings', 'renderServerDirectoryBrowserHost');
            return;
        }
    }
    if(event.key === 'Enter'){
        // 路径类字段 Enter 即保存：登记目录 / 允许根 / 上传与生成 / 项目工作区 / 回收站 / 缓存根目录。
        const storageInput = event.target?.closest?.('[id^="storageDir_"]')
            || (event.target?.id === 'thumbnailDirectory' ? event.target : null)
            || (event.target?.id === 'allowedRootPath' ? event.target : null);
        if(storageInput && !storageInput.readOnly){
            event.preventDefault();
            const key = storageInput.id === 'thumbnailDirectory'
                ? THUMBNAIL_DIRECTORY_FIELD_KEY
                : storageInput.id === 'allowedRootPath'
                    ? ALLOWED_ROOT_FIELD_KEY
                    : storageInput.id.replace('storageDir_', '');
            gwCall('settings', 'saveDirectoryPath', key, storageInput.value).catch(error => setStatus(error.message || '保存目录失败'));
            return;
        }
    }
    if(trapProjectDirectoryTemplateManagerFocus(event) || trapStorageSettingsFocus(event)) return;
    if(event.key === 'Escape' && projectDirectoryTemplateManagerState.open){
        event.preventDefault();
        gwCall('settings', 'closeProjectDirectoryTemplateManagerSheet');
        return;
    }
    if(event.key === 'Escape' && document.querySelector('[data-video-storyboard-overlay]')){
        event.preventDefault(); gwCall('preview', 'closeDetailVideoStoryboard'); return;
    }
    if(detailImageEditorState){
        const state=detailImageEditorState;
        const inline=event.target?.matches?.('[data-image-editor-inline-text]');
        const formControl=['INPUT','TEXTAREA','SELECT'].includes(String(event.target?.tagName||'').toUpperCase());
        if(inline){
            if(event.key==='Escape'){ event.preventDefault(); state.inlineTextId=''; gwCall('preview', 'renderDetailImageEditor'); }
            return;
        }
        if(formControl) return;
        if(event.key === 'Escape'){
            event.preventDefault();
            gwCall('preview', 'requestCloseDetailImageEditor', '退出编辑器')
                .catch(err => setStatus(err.message || '单图编辑关闭失败'));
            return;
        }
        if(isBackquoteShortcut(event)){
            event.preventDefault();
            event.stopPropagation();
            if(!event.repeat) gwCall('preview', 'requestCloseDetailImageEditor', '返回素材预览')
                .catch(err => setStatus(err.message || '单图编辑关闭失败'));
            return;
        }
        const key=String(event.key||'').toLowerCase();
        if(event.shiftKey && key==='n'){ event.preventDefault(); gwCall('preview', 'newDetailImageEditorBrushLayer', true); gwCall('preview', 'renderDetailImageEditor'); }
        else if((event.shiftKey || ((event.ctrlKey||event.metaKey)&&event.shiftKey)) && key==='g'){ event.preventDefault(); gwCall('preview', 'ungroupDetailImageEditorLayers'); }
        else if((event.ctrlKey||event.metaKey) && key==='g'){ event.preventDefault(); gwCall('preview', 'groupDetailImageEditorLayers'); }
        else if(event.key==='Enter' && state.tool==='crop' && state.cropDraft){ event.preventDefault(); gwCall('preview', 'applyDetailImageEditorCrop', state.cropDraft); }
        else if(event.key==='Delete' || event.key==='Backspace'){ event.preventDefault(); gwCall('preview', 'deleteDetailImageEditorLayers'); }
        else if(!event.ctrlKey && !event.metaKey && !event.altKey && key==='q'){ event.preventDefault(); gwCall('preview', 'setDetailImageEditorTool', 'select'); }
        else if(!event.ctrlKey && !event.metaKey && !event.altKey && key==='b'){ event.preventDefault(); gwCall('preview', 'setDetailImageEditorTool', 'brush'); }
        else if(!event.ctrlKey && !event.metaKey && !event.altKey && !event.isComposing && !event.repeat && key==='e'){ event.preventDefault(); gwCall('preview', 'setDetailImageEditorTool', 'eraser'); }
        else if(!event.ctrlKey && !event.metaKey && !event.altKey && key==='c'){ event.preventDefault(); gwCall('preview', 'setDetailImageEditorTool', 'crop'); }
        else if(!event.ctrlKey && !event.metaKey && !event.altKey && key==='t'){ event.preventDefault(); gwCall('preview', 'addDetailImageEditorText'); }
        else if(['+','=','add'].includes(key) && ['brush','eraser'].includes(state.tool)){ event.preventDefault(); state.brushWidth=Math.min(300,state.brushWidth+1); gwCall('preview', 'renderDetailImageEditor'); }
        else if(['-','subtract'].includes(key) && ['brush','eraser'].includes(state.tool)){ event.preventDefault(); state.brushWidth=Math.max(1,state.brushWidth-1); gwCall('preview', 'renderDetailImageEditor'); }
        return;
    }
    const keyboardEditing = ['INPUT','TEXTAREA','SELECT'].includes(String(event.target?.tagName || '').toUpperCase())
        || event.target?.isContentEditable
        || Boolean(event.target?.closest?.('[contenteditable]'));
    const interactiveTarget = event.target?.closest?.('button,a,input,textarea,select');
    const spaceKey=event.key===' ' || event.code==='Space';
    const focusedCoverflowSlide=event.target?.closest?.('[data-gw-coverflow-slide]');
    const coverflowSurface=event.target?.closest?.('[data-gw-coverflow]');
    if(spaceKey && !event.ctrlKey && !event.metaKey && !event.altKey && !event.isComposing
        && !keyboardEditing && (!interactiveTarget || focusedCoverflowSlide)){
        let playbackRoute = null;
        if(coverflowSurface){
            const media=currentCoverflowSpaceMedia();
            if(media) playbackRoute={surface:'coverflow',targetId:'',media,activeId:''};
        } else if(detailViewerState.open){
            const fullscreenMedia=document.fullscreenElement?.matches?.('video.asset-detail-player,audio.asset-detail-player')
                ? document.fullscreenElement : null;
            if(fullscreenMedia){
                const fullscreenNode=fullscreenMedia.closest?.('[data-detail-media-canvas-node]');
                const targetId=String(fullscreenNode?.dataset?.detailMediaCanvasNode || detailViewerState.items[detailViewerState.index]?.id || '');
                if(targetId) playbackRoute={surface:'detail',targetId,media:fullscreenMedia,activeId:''};
            } else {
                const eventTarget=event.target;
                const bodyFocusTarget=eventTarget===document.body || eventTarget===document.documentElement;
                const activeFocusIsEmpty=!document.activeElement || document.activeElement===document.body || document.activeElement===document.documentElement;
                const canvasFloatingSurfaceOpen=Boolean(
                    document.querySelector('.asset-detail-viewer [role="menu"]:not([hidden])')
                    || document.querySelector('.asset-detail-viewer [role="alertdialog"]:not([hidden])')
                    || document.querySelector('.asset-detail-viewer [data-detail-transcript-popover]:not([hidden])')
                    || document.querySelector('.asset-detail-media-context-menu:not([hidden])'));
                const eventCanvasViewport=eventTarget?.closest?.('[data-detail-media-canvas-viewport]');
                const canvasViewport=eventCanvasViewport && !canvasFloatingSurfaceOpen
                    ? eventCanvasViewport
                    : (detailViewerState.referenceCanvasMode && bodyFocusTarget && activeFocusIsEmpty && !canvasFloatingSurfaceOpen
                        ? document.querySelector('[data-detail-media-canvas-viewport]') : null);
                if(canvasViewport){
                    const focusedNode=event.target?.closest?.('[data-detail-media-canvas-node]');
                    const activeId=String(detailViewerState.mediaCanvasActiveId || '');
                    const focusedNodeId=String(focusedNode?.dataset?.detailMediaCanvasNode || '');
                    const focusedMatchesActive=!focusedNode || focusedNodeId===activeId;
                    const activeSelected=Boolean(activeId && detailMediaCanvasSelectedIds().has(detailMediaCanvasSelectionObjectId(activeId)));
                    const item=detailMediaCanvasItems().find(value=>String(value.id)===activeId);
                    const playTarget=activeSelected && focusedMatchesActive && item
                        && detailViewerType(detailViewerState.source,item)==='video' ? activeId : '';
                    const media=playTarget
                        ? document.querySelector(`.asset-detail-viewer [data-detail-media-canvas-node="${CSS.escape(playTarget)}"] video.asset-detail-player`)
                        : null;
                    if(playTarget && media){
                        playbackRoute={surface:focusedNode ? 'canvas-node' : 'canvas',targetId:playTarget,media,activeId};
                    } else if(focusedNode){
                        // Space 只播控当前视频；非活动节点不播放或切换当前项，Enter 负责激活。
                        playbackRoute={surface:'canvas-node',targetId:'',media:null,activeId};
                    } else if(!focusedNode){
                        // 空白画布接收 Space 事件以阻止页面滚动，但没有活动视频时不执行播控。
                        playbackRoute={surface:'canvas',targetId:'',media:null,activeId};
                    }
                } else if(!detailViewerState.referenceCanvasMode){
                    const item=detailViewerState.items[detailViewerState.index] || {};
                    const type=detailViewerType(detailViewerState.source,item);
                    if(type==='video' || type==='audio'){
                        const media=document.querySelector(`.asset-detail-viewer ${type}.asset-detail-player`);
                        if(media) playbackRoute={surface:'detail',targetId:String(item.id || ''),media,activeId:''};
                    }
                }
            }
        } else {
            // 单页资产管理器与金库 iframe 都接收素材卡 Space，避免只依赖外层快捷键模块。
            const registryCard=event.target?.closest?.('[data-registry-card]')
                || document.activeElement?.closest?.('[data-registry-card]');
            const registryAssetId=String(registryCard?.dataset?.registryCard || '');
            if(registryAssetId && !registryAssetId.startsWith('structure:')
                && registryAssets.some(item=>String(item.id || '')===registryAssetId)){
                event.preventDefault();
                if(!event.repeat) prioritizedRegistryPreviewCall('showDetailPreview','registry',registryAssetId);
                return;
            }
        }
        if(playbackRoute){
            event.preventDefault();
            if(!event.repeat) beginDetailSpacePress(playbackRoute.surface,playbackRoute.targetId,playbackRoute.media,playbackRoute.activeId);
            return;
        }
    }
    const editKey = String(event.key || '').toLowerCase() === 'e';
    if(editKey && !event.ctrlKey && !event.metaKey && !event.altKey && !event.isComposing && !event.repeat
        && !keyboardEditing
        && !['assetTreeEditInput','workflowTreeEditInput','promptTreeEditInput'].includes(event.target?.id || '')
        && !editImageShortcutModalOpen()
        && !detailViewerState.textEditing && !detailViewerState.textVersionEditing
        && !detailViewerState.mediaCanvasEditingAnnotationId){
        if(detailViewerState.open){
            if(detailViewerState.referenceCanvasMode){
                if(!detailViewerState.mediaCanvasSelectedIds?.size) return;
                event.preventDefault();
                gwCall('preview', 'enterCurrentDetailEditableContent').catch(err => setStatus(err.message || '无法打开单图编辑器'));
                return;
            }
            const item = detailViewerState.items[detailViewerState.index]
                || detailViewerItem(detailViewerState.source,detailViewerState.id);
            if(!item) return;
            event.preventDefault();
            if(detailViewerType(detailViewerState.source,item) !== 'image'){
                setStatus('当前素材不是图片，不能进入单图编辑器');
                return;
            }
            gwCall('preview', 'openDetailImageEditor', item.id, {item})
                .catch(err => setStatus(err.message || '无法打开单图编辑器'));
            return;
        }
        if(!editImageShortcutModalOpen()){
            const candidate = registryEditImageCandidate(event.target);
            if(candidate?.kind === 'multiple' || candidate?.kind === 'group' || candidate?.kind === 'missing'){
                event.preventDefault();
                setStatus(candidate.kind === 'multiple'
                    ? '请只选择一张图片进入单图编辑器'
                    : candidate.kind === 'group' ? '图片组不能直接进入单图编辑器' : '当前素材不可用，不能进入单图编辑器');
                return;
            }
            if(candidate?.kind === 'asset'){
                event.preventDefault();
                if(registryVisualType(candidate.item || {}) !== 'image'){
                    setStatus('当前素材不是图片，不能进入单图编辑器');
                    return;
                }
                const item = candidate.item;
                const contextCard=event.target?.closest?.('[data-registry-structure-card],[data-registry-card]')
                    || document.activeElement?.closest?.('[data-registry-structure-card],[data-registry-card]');
                const isContextCurrent=()=>Boolean(
                    (contextCard && contextCard.isConnected!==false && (contextCard===document.activeElement || contextCard.contains?.(document.activeElement)))
                    || String(selectedRegistryAssetId || '')===String(item.id || '')
                    || (registrySelectedIds.size===1 && registrySelectedIds.has(String(item.id || '')))
                );
                gwCall('preview', 'openDetailImageEditor', item.id, {item,isRequestCurrent:isContextCurrent})
                    .catch(err => setStatus(err.message || '无法打开单图编辑器'));
                return;
            }
        }
    }
    const libraryResizer = event.target?.closest?.('[data-detail-media-library-resizer]');
    if(libraryResizer && (event.key === 'ArrowLeft' || event.key === 'ArrowRight')){
        event.preventDefault();
        gwCall('media-canvas', 'setDetailMediaCanvasLibraryWidth', detailMediaCanvasLibraryWidth+(event.key === 'ArrowLeft' ? 16 : -16),true);
        return;
    }
    const mediaLibraryItem = event.target?.closest?.('[data-detail-media-library-item]');
    if(mediaLibraryItem && (event.key === 'Enter' || event.key === ' ')){
        event.preventDefault();
        gwCall('media-canvas', 'selectDetailMediaCanvasLibraryItem', mediaLibraryItem.dataset.detailMediaLibraryItem || '');
        return;
    }
    const detailToggleShortcut = isBackquoteShortcut(event);
    const focusedRegistryVersionStructure = event.target?.closest?.('[data-registry-structure-card][data-registry-structure-type="version"]')
        || document.activeElement?.closest?.('[data-registry-structure-card][data-registry-structure-type="version"]');
    if(detailToggleShortcut && focusedRegistryVersionStructure && !keyboardEditing && !detailViewerState.open){
        event.preventDefault();
        openRegistryStructureReferenceCanvas(
            focusedRegistryVersionStructure.dataset.registryStructureCard || '',
            focusedRegistryVersionStructure,
        );
        return;
    }
    if(detailToggleShortcut && detailViewerState.open){
        if(detailViewerState.textEditing
            && (event.target?.closest?.('[data-detail-text-editor]') || !keyboardEditing)){
            event.preventDefault();
            event.stopPropagation();
            if(!event.repeat){
                gwCall('preview', 'exitDetailTextEditFromBackquote', document.querySelector('[data-detail-text-editor]'));
            }
            return;
        }
        if(detailViewerState.textVersionEditing
            && (event.target?.closest?.('[data-detail-version-editor]') || !keyboardEditing)){
            event.preventDefault();
            event.stopPropagation();
            if(!event.repeat){
                gwCall('preview', 'cancelDetailTextVersionEdit');
            }
            return;
        }
    }
    if(detailToggleShortcut && !keyboardEditing){
        event.preventDefault();
        event.stopPropagation();
        if(event.repeat) return;
        if(detailViewerState.open){
            closeDetailPreview();
        } else {
            const reference = currentDetailViewerReference();
            if(reference?.id){
                gwCall('preview', 'showDetailPreview', reference.source,reference.id);
            }
        }
        return;
    }
    if(detailViewerState.open){
        if(event.key !== 'Escape') ((__gw_new) => (setNativeFullscreenExitAbsorbEscape(__gw_new), __gw_new))(false);
        if(event.key === 'Escape'){
            if(document.fullscreenElement || registryFullscreenViewerState) return;
            if(nativeFullscreenExitAbsorbEscape){
                setNativeFullscreenExitAbsorbEscape(false);
                setFullscreenEscapeKeyDown(false);
                event.preventDefault();
                return;
            }
            if(event.repeat){
                event.preventDefault();
                return;
            }
        }
        if(event.target.closest?.('[data-detail-version-editor]')){
            if(event.key === 'Escape'){
                event.preventDefault();
                gwCall('preview', 'cancelDetailTextVersionEdit');
            } else if((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === 's'){
                event.preventDefault();
                gwCall('settings', 'saveDetailTextVersionEdit').catch(err => setStatus(err.message || '版本保存失败'));
            }
            return;
        }
        if(event.target.closest?.('[data-detail-text-editor]')){
            if(event.key === 'Escape'){
                event.preventDefault();
                gwCall('preview', 'cancelDetailTextEdit');
            } else if((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === 's'){
                event.preventDefault();
                gwCall('settings', 'saveDetailTextEdit').catch(err => setStatus(err.message || '正文保存失败'));
            }
            return;
        }
        if(event.target.closest?.('[data-detail-name-input]')){
            if(event.key === 'Enter'){
                event.preventDefault();
                gwCall('settings', 'saveDetailViewerName').catch(err => setStatus(err.message || '名称保存失败'));
            }
            return;
        }
        if(keyboardEditing) return;
        const activeVideoItem = detailViewerVideoItem();
        const activeVideo = detailViewerType(detailViewerState.source,activeVideoItem) === 'video' ? detailViewerVideo() : null;
        if(activeVideo){
            const key = String(event.key || '').toLowerCase();
            if((event.ctrlKey || event.metaKey) && event.shiftKey && !event.altKey && key === 'c'){
                event.preventDefault(); gwCall('preview', 'exportDetailVideoFrame', '',false).catch(err => { setStatus(err.message || '单帧导出失败'); showAssetFailure('单帧导出失败',err); }); return;
            }
            if((event.ctrlKey || event.metaKey) && !event.shiftKey && !event.altKey && key === 'c'){
                event.preventDefault(); gwCall('organize', 'copyDetailVideoFrameToClipboard').catch(err => setStatus(err.message || '视频帧复制失败')); return;
            }
            if(!event.ctrlKey && !event.metaKey && !event.altKey && ['i','o','x','c','z'].includes(key)){
                event.preventDefault();
                const action = key === 'i' ? 'set-in' : key === 'o' ? 'set-out' : key === 'x' ? 'rate-down' : key === 'c' ? 'rate-up' : 'rate-reset';
                const activeVideoId=String((detailViewerState.referenceCanvasMode&&detailViewerState.mediaCanvasActiveId) || activeVideoItem?.id || '');
                const controls=[...document.querySelectorAll('.asset-detail-viewer [data-detail-video-controls]')]
                    .find(element=>String(element.dataset.detailVideoFor || '')===activeVideoId);
                if(key==='z'){
                    if(activeVideoId) gwCall('preview','setDetailVideoRate',0,activeVideoId).catch(err=>setStatus(err.message || '视频快捷操作失败'));
                } else {
                    const button=controls?.querySelector(`[data-detail-video-action="${action}"]`);
                    if(button) gwCall('preview','handleDetailVideoControl',button).catch(err=>setStatus(err.message || '视频快捷操作失败'));
                }
                return;
            }
        }
        const mediaCanvasActive = isDetailMediaCanvasMode();
        if(mediaCanvasActive && (event.ctrlKey || event.metaKey) && !event.shiftKey && !event.altKey && event.key.toLowerCase() === 'c' && detailMediaCanvasItems().length){
            event.preventDefault();
            gwCall('media-canvas', 'copyDetailMediaCanvasSelectionToClipboard').catch(err => setStatus(err.message || '图片复制失败'));
            return;
        }
        if(mediaCanvasActive && (detailMediaCanvasItems().length || detailMediaCanvasAnnotations().length || detailMediaCanvasDrawings().length)){
            if((event.ctrlKey || event.metaKey) && event.shiftKey && event.key.toLowerCase() === 'g'){
                event.preventDefault(); gwCall('media-canvas', 'ungroupDetailMediaCanvasSelection'); return;
            }
            if((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === 'g'){
                event.preventDefault(); gwCall('media-canvas', 'groupDetailMediaCanvasSelection'); return;
            }
            if((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === 'a'){
                event.preventDefault();
                detailViewerState.cancelImageVersionSwitch?.({refresh:false});
                gwCall('media-canvas', 'setDetailMediaCanvasSelection', detailMediaCanvasObjectIds());
                gwCall('media-canvas', 'syncDetailMediaCanvasSelectionDom');
                gwCall('media-canvas', 'refreshDetailMediaCanvasSidebarDetail');
                setStatus(`已全选画布内 ${detailMediaCanvasObjectIds().length} 个对象`);
                return;
            }
            if((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === 'z'){
                event.preventDefault(); gwCall('media-canvas', 'undoDetailMediaCanvas'); return;
            }
            if(event.key === 'Delete'){
                event.preventDefault(); gwCall('media-canvas', 'deleteDetailMediaCanvasSelection'); return;
            }
        }
        if(event.key === 'Escape' && detailViewerState.mediaCanvasContextMenu){
            event.preventDefault();
            gwCall('media-canvas', 'closeDetailMediaCanvasContextMenu');
            return;
        }
        if(event.key === 'Escape'){
            event.preventDefault();
            closeDetailPreview();
            return;
        }
        const detailType = detailViewerType(detailViewerState.source, detailViewerState.items[detailViewerState.index] || {});
        const focusedMediaNode = event.target.closest?.('[data-detail-media-canvas-node]');
        const focusedMediaCanvas = event.target.closest?.('[data-detail-media-canvas-viewport]');
        const key = String(event.key || '').toLowerCase();
        if(detailType === 'video' && !interactiveTarget
            && !event.ctrlKey && !event.metaKey && !event.altKey && key === 'f'
            && (document.fullscreenElement || detailMediaCanvasSelectedCoverflowAssets().length <= 1)){
            event.preventDefault();
            gwCall('preview', 'toggleDetailVideoFullscreen');
            return;
        }
        if((focusedMediaNode || focusedMediaCanvas) && !interactiveTarget
            && !event.ctrlKey && !event.metaKey && !event.altKey && key === 'f'){
            event.preventDefault();
            gwCall('coverflow-bridge', 'openDetailMediaCanvasSelectionCoverflow', event.target);
            return;
        }
        if(focusedMediaNode && !interactiveTarget && (event.key === 'Enter' || (event.key === ' ' && !event.isComposing && !event.ctrlKey && !event.metaKey && !event.altKey))){
            event.preventDefault();
            gwCall('media-canvas', 'activateDetailMediaCanvasItem', focusedMediaNode.dataset.detailMediaCanvasNode || '');
            return;
        }
        if(detailType === 'video' && !interactiveTarget
            && !event.ctrlKey && !event.metaKey && !event.altKey && ['a','d'].includes(key)){
            event.preventDefault();
            gwCall('preview', 'stepDetailVideoFrame', key === 'd' ? 1 : -1);
            return;
        }
        if(detailType === 'video' && !interactiveTarget
            && !event.ctrlKey && !event.metaKey && !event.altKey && key === 'f'){
            event.preventDefault();
            gwCall('preview', 'toggleDetailVideoFullscreen');
            return;
        }
        if(['image','video'].includes(detailType) && !isDetailMediaCanvasMode(detailType) && !interactiveTarget && !event.repeat && event.key === 'Enter'){
            event.preventDefault();
            const currentDetailItem = detailViewerState.items[detailViewerState.index] || detailViewerItem(detailViewerState.source, detailViewerState.id);
            if(currentDetailItem){
                gwCall('preview', 'openRegistryAssetFullscreenViewer', document.activeElement, {
                    currentAssetId:String(currentDetailItem.id || currentDetailItem.asset_id || ''),
                    items:detailViewerState.items,
                    source:detailViewerState.source,
                    fromDetailDrawer:true,
                });
            }
            return;
        }
        if(['ArrowLeft','ArrowRight'].includes(event.key)){
            event.preventDefault();
            if(isDetailMediaCanvasMode(detailType) && detailMediaCanvasItems().length > 1) gwCall('media-canvas', 'cycleDetailMediaCanvasItem', event.key === 'ArrowRight' ? 1 : -1);
            else gwCall('preview', 'navigateDetailPreview', event.key === 'ArrowRight' ? 1 : -1);
            return;
        }
    }
    if(event.key === 'Escape'){
        closeDetailPreview();
        if(boardSourceState.open) gwCall('organize', 'closeBoardSourceModal');
        if(boardFolderCreateState.open) gwCall('organize', 'closeCustomBoardFolderCreateModal');
        if(thumbnailGeneratorState.open) gwCall('settings', 'closeThumbnailGenerator');
        if(storageSettingsState.open) gwCall('settings', 'closeStorageSettings');
        if(registryRecycleBinState.open) gwCall('recycle', 'closeRegistryRecycleBin');
    }
    const editing = keyboardEditing;
    if((activeTab === 'registry' || assetBoardById(activeTab)?.system === false) && !editing){
        const visible = activeRegistryVisibleAssets();
        if((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === 'a'){
            event.preventDefault();
            visible.forEach(item => registrySelectedIds.add(item.id));
            setRegistryManageMode(true);
            render();
            return;
        }
        if(['ArrowLeft','ArrowRight','ArrowUp','ArrowDown'].includes(event.key) && visible.length){
            event.preventDefault();
            const current = Math.max(0, visible.findIndex(item => item.id === selectedRegistryAssetId));
            const grid = document.querySelector('.registry-grid');
            const virtualColumns = grid?.classList.contains('registry-grid-virtualized')
                ? Number(registryVirtualState.cols || 0)
                : 0;
            const columns = Math.max(1, virtualColumns || String(grid ? getComputedStyle(grid).gridTemplateColumns : '').split(' ').filter(Boolean).length || 1);
            const delta = event.key === 'ArrowLeft' ? -1 : event.key === 'ArrowRight' ? 1 : event.key === 'ArrowUp' ? -columns : columns;
            setRegistryFocusIndex(Math.max(0, Math.min(visible.length - 1, current + delta)));
            setRegistryFocusRestoreId(visible[registryFocusIndex].id);
            setSelectedRegistryAssetId(registryFocusRestoreId);
            setRegistryDetail(visible[registryFocusIndex]);
            render();
            requestAnimationFrame(() => {
                const card = document.querySelector(`[data-registry-card="${CSS.escape(registryFocusRestoreId)}"]`);
                card?.scrollIntoView({block:'nearest'});
                card?.focus({preventScroll:true});
            });
            return;
        }
        const registryFullscreenShortcut = event.key === 'Enter'
            || (String(event.key || '').toLowerCase() === 'f'
                && !event.ctrlKey && !event.metaKey && !event.altKey);
        if(String(event.key || '').toLowerCase() === 'f' && registryFullscreenViewerState){
            // 真全屏查看器打开时，F 仅负责关闭（捕获阶段监听已处理，此处兜底防穿透）。
            event.preventDefault();
            gwCall('preview', 'closeRegistryAssetFullscreenViewer');
            return;
        }
        if(registryFullscreenShortcut && !interactiveTarget){
            const current = registryAssets.find(item => item.id === selectedRegistryAssetId)
                || (registryDetail?.id === selectedRegistryAssetId ? registryDetail : null)
                || visible.find(item => item.id === selectedRegistryAssetId || item.asset_id === selectedRegistryAssetId)
                || null;
            if(current && registryCoverflowSourceIsVisual('registry', current)){
                event.preventDefault();
                if(event.key === 'Enter'){
                    gwCall('coverflow-bridge', 'openRegistryCoverflow', document.activeElement, {currentAssetId:String(current.asset_id || current.id || '')});
                } else {

                    gwCall('preview', 'openRegistryAssetFullscreenViewer', document.activeElement, {currentAssetId:String(current.asset_id || current.id || '')});
                }
                return;
            }
        }
        if(event.key === 'Escape' && registrySelectedIds.size){
            registrySelectedIds.clear();
            captureRegistrySessionSelection({force:true});
            setRegistryManageMode(false);
            render();
            return;
        }
    }
    if(event.target?.id === 'assetTreeEditInput'){
        if(event.key === 'Enter'){ event.preventDefault(); saveAssetTreeEdit().catch(err => setStatus(err.message || '保存失败')); }
        if(event.key === 'Escape'){ event.preventDefault(); setAssetTreeEdit(null); render(); }
    }
    if(event.target?.id === 'workflowTreeEditInput'){
        if(event.key === 'Enter'){ event.preventDefault(); saveWorkflowTreeEdit().catch(err => setStatus(err.message || '保存失败')); }
        if(event.key === 'Escape'){ event.preventDefault(); setWorkflowTreeEdit(null); render(); }
    }
    if(event.target?.id === 'promptTreeEditInput'){
        if(event.key === 'Enter'){ event.preventDefault(); savePromptTreeEdit().catch(err => setStatus(err.message || '保存失败')); }
        if(event.key === 'Escape'){ event.preventDefault(); setPromptTreeEdit(null); render(); }
    }
});
