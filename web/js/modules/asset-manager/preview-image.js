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

import { previewState } from './preview-state.js';
import { isPrimaryDetailMediaElement, syncDetailMediaMetadataToInspector } from './preview-inspector-actions.js';
import { openDetailImageEditor } from './preview-image-editor.js';
import { renderDetailViewer } from './preview-inspector-render.js';
import { apiJsonResponse, assetPreviewUrl, detailActiveImageItem, detailImageVersionAssetId, detailViewerState, loadDetailImageVersions, normalizeRegistryAsset, refreshIcons, registryAssets, render, selectedRegistryAssetId, setRegistryAssets, setRegistryDetail, setStatus } from '../asset-manager.js';
import assetManagerApi from './api.js';
import { refreshDetailMediaCanvasSidebarDetail } from './media-canvas-library.js';
import { detailMediaCanvasSingleSelectedImageItem } from './media-canvas-selection.js';
function detailImageVersionUrl(assetId,version){
    return version?.is_original || version?.id==='original'
        ? `/api/asset-registry/assets/${encodeURIComponent(assetId)}/media`
        : `/api/asset-registry/assets/${encodeURIComponent(assetId)}/image-versions/${encodeURIComponent(version?.id || '')}/media`;
}

function selectDetailImageVersion(versionId,{render=true,announce=true}={}){
    const item=detailActiveImageItem();
    const assetId=detailImageVersionAssetId(item);
    const version=(detailViewerState.imageVersions || []).find(value=>String(value.id)===String(versionId));
    if(!item || !assetId || !version) return null;
    const edit=version.edit && typeof version.edit==='object' ? {...version.edit,asset_version_id:version.id,asset_version_number:Number(version.version_number||0)} : null;
    const url=detailImageVersionUrl(assetId,version),thumbnail=detailImageVersionPreviewUrl(item,assetId,version); detailViewerState.imageVersionPreviewUrl=thumbnail;
    const update=value=>value.id===item.id ? {
        ...value,url,reference_edit:edit,image_version_selection:String(version.id),asset_version_id:version.is_original?'':String(version.id),
        asset_version_number:Number(version.version_number||0),natural_w:Number(edit?.crop?.w || value.natural_w || value.width || 0),natural_h:Number(edit?.crop?.h || value.natural_h || value.height || 0),
    } : value;
    detailViewerState.mediaCanvasItems=detailViewerState.mediaCanvasItems.map(update);
    detailViewerState.items=detailViewerState.items.map(update);
    detailViewerState.imageVersionSelectedId=String(version.id);
    if(render) renderDetailViewer();
    if(announce) setStatus(`已切换到 ${version.is_original ? '原始素材' : `图片版本 V${Number(version.version_number||0)}`}`);
    return version;
}

async function editDetailImageVersion(versionId){
    const item=detailActiveImageItem();
    if(!item || !selectDetailImageVersion(versionId)) return;
    await openDetailImageEditor(item.id);
}

async function refreshRegistryAssetAfterImageVersion(assetId){
    const data=await apiJsonResponse(assetManagerApi.getRegistryAsset(assetId));
    const updated=normalizeRegistryAsset(data.asset || {});
    if(!updated.id) return;
    setRegistryAssets(registryAssets.map(item=>item.id===updated.id ? {...item,...updated} : item));
    if(selectedRegistryAssetId===updated.id) setRegistryDetail(updated);
}

async function deleteDetailImageVersion(versionId){
    const assetId=detailViewerState.imageVersionsAssetId || detailImageVersionAssetId();
    const version=(detailViewerState.imageVersions || []).find(value=>String(value.id)===String(versionId));
    if(!assetId || !version || version.is_original) return;
    if(!window.confirm(`删除图片版本 V${Number(version.version_number||0)}？引用该版本的画布将回退到原始素材。`)) return;
    await apiJsonResponse(assetManagerApi.deleteRegistryImageVersion(assetId, version.id));
    if(String(detailViewerState.imageVersionSelectedId)===String(version.id)) selectDetailImageVersion('original',{render:false,announce:false});
    await loadDetailImageVersions(detailActiveImageItem(),true);
    await refreshRegistryAssetAfterImageVersion(assetId);
    if(detailViewerState.open) renderDetailViewer(); else render();
    setStatus(`已删除图片版本 V${Number(version.version_number||0)}`);
}

/** 返回画布右侧当前版本卡使用的短标签。 */
function detailImageVersionLabel(version){
    if(!version) return '';
    return version.is_original
        ? '原始素材'
        : `V${Number(version.version_number||0)}`;
}

/** 解析当前版本对象；异步切换 pending 时仍保持已提交版本。 */
function detailCurrentImageVersion(versions,selectedId){
    const items=Array.isArray(versions) ? versions : [];
    return items.find(version=>String(version.id)===String(selectedId||''))
        || items.find(version=>version.is_original)
        || null;
}

/** 生成当前版本卡预览地址，原始素材继续复用已有缩略图代理。 */
function detailImageVersionPreviewUrl(item,assetId,version){
    if(!item || !assetId || !version) return '';
    const url=detailImageVersionUrl(assetId,version);
    if(version.is_original) return assetPreviewUrl(item.url || url, 220, item) || url;
    return `${url}${url.includes('?')?'&':'?'}w=220`;
}

/** 把当前版本的管理动作映射到同一版本 id。 */
function detailImageVersionActions(version){
    if(!version) return null;
    const id=String(version.id);
    const label=detailImageVersionLabel(version);
    const original=Boolean(version.is_original);

    return {

        edit:{id,title:`编辑${label}`,ariaLabel:`编辑${label}`},
        delete:{
            id,disabled:original,
            title:original?'原始素材不能删除':`删除${label}`,
            ariaLabel:`删除${label}`,
        },
    };
}

/** 隐藏版本仍可从灰色按钮切换到卡片中查看。 */
function isDetailImageVersionSwitchable(version){
    return Boolean(version);
}

/** 以单一快照驱动切换条的待加载和失败提示。 */
function detailImageVersionSwitchStatus(state){
    const pendingId=String(state?.imageVersionSwitchPendingId||'');
    const error=String(state?.imageVersionSwitchError||'');
    return {
        pendingId,
        isPending:Boolean(pendingId),
        ariaBusy:pendingId?'true':'false',
        error,
        hasError:Boolean(error),
    };
}

/** 仅允许已打开画布中的单图切换到属于当前素材的版本。 */
function canStartDetailImageVersionSwitch(state,item,assetId,version){
    return Boolean(
        state?.open
        && item
        && assetId
        && state.imageVersionsAssetId===assetId
        && version
        && isDetailImageVersionSwitchable(version)
        && detailMediaCanvasSingleSelectedImageItem()?.id===item.id
    );
}

/** 防止迟到的媒体响应提交到已关闭、已换图或已改选的画布。 */
function isCurrentDetailImageVersionSwitch(generation,state,item,assetId,selectedId){
    return generation===previewState.detailImageVersionSwitchGeneration
        && detailViewerState===state
        && state.open
        && detailActiveImageItem()?.id===item.id
        && detailImageVersionAssetId()===assetId
        && String(state.imageVersionSelectedId||'')===selectedId
        && detailMediaCanvasSingleSelectedImageItem()?.id===item.id;
}

function refreshDetailImageVersionsPanelDom(){
    const body = document.querySelector('.asset-detail-viewer .asset-detail-viewer-body');
    body?.querySelector(':scope > .asset-detail-image-versions')?.remove();
    body?.classList.remove('asset-detail-has-image-versions','asset-detail-image-versions-collapsed');
    refreshDetailMediaCanvasSidebarDetail();
    refreshIcons();
}

function handleDetailImageMediaEvent(event){
    const img = event?.target?.matches?.('.asset-detail-viewer img.asset-lightbox-image, .asset-detail-viewer .asset-detail-media-node:not(.is-video) img.asset-detail-media-node-content[data-detail-media-natural]')
        ? event.target
        : null;
    if(!img || !isPrimaryDetailMediaElement(img)) return;
    syncDetailMediaMetadataToInspector(img, {failed: event.type === 'error', eventType: event.type});
}

function cancelDetailImageVersionSwitch({refresh=true}={}){
    previewState.detailImageVersionSwitchGeneration += 1;
    const request = previewState.detailImageVersionSwitchRequest;
    previewState.detailImageVersionSwitchRequest = null;
    if(request){
        request.image.onload = null;
        request.image.onerror = null;
        try { request.image.src = ''; } catch(_) {}
        request.reject(new Error('图片版本切换已取消'));
    }
    detailViewerState.imageVersionSwitchPendingId = '';
    detailViewerState.imageVersionSwitchError = '';
    if(refresh && detailViewerState.open) refreshDetailMediaCanvasSidebarDetail();
}

function loadDetailImageVersionMedia(url){
    return new Promise((resolve,reject)=>{
        const image = new Image();
        const request = {image,reject};
        previewState.detailImageVersionSwitchRequest = request;
        image.onload = () => resolve({image,request});
        image.onerror = () => reject(new Error('目标图片版本媒体加载失败'));
        image.src = url;
    });
}

async function selectDetailImageVersionFromSwitcher(versionId){
    const item = detailMediaCanvasSingleSelectedImageItem();
    const assetId = detailImageVersionAssetId(item);
    const state = detailViewerState;
    const version = (state.imageVersions || []).find(value => String(value.id) === String(versionId));
    if(!canStartDetailImageVersionSwitch(state,item,assetId,version)) return;
    cancelDetailImageVersionSwitch({refresh:false});
    const generation = ++previewState.detailImageVersionSwitchGeneration;
    const selectedId = String(state.imageVersionSelectedId || '');
    state.imageVersionSwitchPendingId = String(version.id);
    state.imageVersionSwitchError = '';
    refreshDetailMediaCanvasSidebarDetail();
    const isCurrent = () => isCurrentDetailImageVersionSwitch(generation,state,item,assetId,selectedId);
    try {
        const {request} = await loadDetailImageVersionMedia(detailImageVersionUrl(assetId,version));
        if(!isCurrent()){
            if(detailViewerState === state && generation === previewState.detailImageVersionSwitchGeneration) cancelDetailImageVersionSwitch();
            return;
        }
        if(previewState.detailImageVersionSwitchRequest === request) previewState.detailImageVersionSwitchRequest = null;
        state.imageVersionSwitchPendingId = '';
        state.imageVersionSwitchError = '';
        selectDetailImageVersion(version.id);
    } catch(error){
        if(!isCurrent()) return;
        state.imageVersionSwitchPendingId = '';
        state.imageVersionSwitchError = `版本加载失败，已保留当前画面：${error?.message || '媒体不可用'}`;
        refreshDetailMediaCanvasSidebarDetail();
        setStatus('图片版本加载失败，已保留当前画面');
    } finally {
        if(previewState.detailImageVersionSwitchRequest?.image && previewState.detailImageVersionSwitchGeneration === generation){
            const image = previewState.detailImageVersionSwitchRequest.image;
            image.onload = null;
            image.onerror = null;
            previewState.detailImageVersionSwitchRequest = null;
        }
    }
}

export { detailImageVersionUrl, selectDetailImageVersion, editDetailImageVersion, refreshRegistryAssetAfterImageVersion, deleteDetailImageVersion, detailImageVersionLabel, detailCurrentImageVersion, detailImageVersionPreviewUrl, detailImageVersionActions, isDetailImageVersionSwitchable, detailImageVersionSwitchStatus, canStartDetailImageVersionSwitch, isCurrentDetailImageVersionSwitch, refreshDetailImageVersionsPanelDom, handleDetailImageMediaEvent, cancelDetailImageVersionSwitch, loadDetailImageVersionMedia, selectDetailImageVersionFromSwitcher };
