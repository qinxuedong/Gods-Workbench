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

import { currentAssetItems } from './organize-folders-render.js';
import { expectedAssetLibraryVersions } from './organize-libraries.js';
import { loadProjectBoard } from './organize-projects.js';
import { activeAssetCategoryId, activeAssetLibrary, activeAssetLibraryId, activeProjectId, activeTab, apiJsonResponse, assetBoardById, assetClipboard, assetKind, assetLibraries, assetLibrary, assetMoveTarget, boardFolderSelection, boardGroupSelection, detailViewerState, detailViewerVideo, escapeHtml, findAssetItem, gwSetAssetClipboard, refreshRegistryAssets, refreshRegistryFacetData, registryActiveSelectedIds, registryArchiveBusy, registryBoardCustomGroups, registryBoardGroupKey, registryCustomGroups, registryPdfBusy, registrySelectedIds, render, requireExpectedVersion, selectedAssetId, selectedAssetIds, selectedProjectEntityId, setAssetLibrary, setPendingBatchDelete, setRegistryArchiveBusy, setRegistryGroupMode, setRegistryPdfBusy, setSelectedAssetId, setStatus } from '../asset-manager.js';
import assetManagerApi from './api.js';
import { renderDetailViewer } from './preview-inspector-render.js';
import { formatDetailVideoTime } from './preview-video.js';
import { saveRegistryCustomGroups, saveRegistryViewSettings } from './settings-roots-render.js';
function selectedAsset(){
    const items = currentAssetItems();
    return items.find(item => item.id === selectedAssetId) || items[0] || null;
}

function addSelectedRegistryAssetsToGroup(board=assetBoardById(activeTab)){
    const selectedIds = registryActiveSelectedIds(board);
    if(!selectedIds.length){ setStatus('请先按 Ctrl 或 Shift 选择素材'); return; }
    const boardKey = registryBoardGroupKey(board);
    const groups = registryBoardCustomGroups(board);
    const name = String(window.prompt('输入自定义分组名称；同名分组会继续追加素材', '') || '').trim().slice(0, 40);
    if(!name) return;
    let group = groups.find(item => item.name.toLocaleLowerCase() === name.toLocaleLowerCase());
    if(!group){
        group = {id:`group_${Date.now().toString(36)}_${Math.random().toString(36).slice(2,6)}`, name, assetIds:[]};
        groups.push(group);
    }
    groups.forEach(item => { item.assetIds = (item.assetIds || []).filter(id => !selectedIds.includes(id)); });
    group.assetIds = [...new Set([...(group.assetIds || []), ...selectedIds])];
    registryCustomGroups[boardKey] = groups;
    if(board?.id){
        boardGroupSelection[board.id] = group.id;
        boardFolderSelection[board.id] = '';
    }
    setRegistryGroupMode('custom');
    saveRegistryCustomGroups();
    saveRegistryViewSettings();
    render();
    setStatus(`已将 ${selectedIds.length} 个素材加入“${group.name}”`);
}

function removeSelectedRegistryAssetsFromGroups(board=assetBoardById(activeTab)){
    const selectedIds = new Set(registryActiveSelectedIds(board));
    if(!selectedIds.size){ setStatus('请先选择已分组素材'); return; }
    const boardKey = registryBoardGroupKey(board);
    const groups = registryBoardCustomGroups(board);
    let removed = 0;
    groups.forEach(group => {
        const before = (group.assetIds || []).length;
        group.assetIds = [...new Set((group.assetIds || []).filter(id => !selectedIds.has(id)))];
        removed += before - group.assetIds.length;
    });
    if(!removed){ setStatus('所选素材不在自定义分组中'); return; }
    registryCustomGroups[boardKey] = groups;
    saveRegistryCustomGroups();
    render();
    setStatus(`已将 ${removed} 个分组项移出自定义分组`);
}

function registryDownloadName(response, fallback='资产打包.zip'){
    const custom = response.headers.get('x-archive-filename') || '';
    if(custom){ try { return decodeURIComponent(custom); } catch(_) {} }
    const disposition = response.headers.get('content-disposition') || '';
    const encoded = disposition.match(/filename\*=UTF-8''([^;]+)/i)?.[1];
    if(encoded){ try { return decodeURIComponent(encoded); } catch(_) {} }
    const plain = disposition.match(/filename="?([^";]+)"?/i)?.[1];
    return plain || fallback;
}

async function downloadSelectedRegistryArchive(board=assetBoardById(activeTab)){
    const assetIds = registryActiveSelectedIds(board);
    if(!assetIds.length || registryArchiveBusy) return;
    setRegistryArchiveBusy(true);
    render();
    setStatus(`正在打包 ${assetIds.length} 个素材...`);
    try {
        const response = await assetManagerApi.archiveRegistryAssets({asset_ids:assetIds, name:`${board?.name || '资产中心'}-${new Date().toISOString().slice(0,10)}`});
        if(!response.ok){
            const detail = await response.json().catch(() => ({}));
            throw new Error(detail.detail || `打包失败（${response.status}）`);
        }
        const blob = await response.blob();
        const url = URL.createObjectURL(blob);
        const link = document.createElement('a');
        link.href = url;
        link.download = registryDownloadName(response);
        document.body.appendChild(link);
        link.click();
        link.remove();
        setTimeout(() => URL.revokeObjectURL(url), 1000);
        setStatus(`已导出 ${assetIds.length} 个素材`);
    } finally {
        setRegistryArchiveBusy(false);
        render();
    }
}

async function downloadRegistryPdf(assetIds=[],name='资产导出'){
    const ids = [...new Set((assetIds || []).map(String).filter(Boolean))];
    if(!ids.length || registryPdfBusy) return;
    setRegistryPdfBusy(true);
    render();
    if(detailViewerState.open) renderDetailViewer();
    setStatus(`正在将 ${ids.length} 个文本/图片素材导出为 PDF…`);
    try {
        const response = await assetManagerApi.exportRegistryPdf({asset_ids:ids,name});
        if(!response.ok){
            const detail = await response.json().catch(() => ({}));
            throw new Error(detail.detail || `PDF 导出失败（${response.status}）`);
        }
        const blob = await response.blob();
        const url = URL.createObjectURL(blob);
        const link = document.createElement('a');
        link.href = url;
        link.download = registryDownloadName(response,`${name || '资产导出'}.pdf`);
        document.body.appendChild(link); link.click(); link.remove();
        setTimeout(() => URL.revokeObjectURL(url),1000);
        const exported = Number(response.headers.get('x-pdf-exported') || ids.length);
        const skipped = Number(response.headers.get('x-pdf-skipped') || 0);
        setStatus(`PDF 已导出 ${exported} 项${skipped ? `，跳过 ${skipped} 项不支持或不可用素材` : ''}`);
    } finally {
        setRegistryPdfBusy(false);
        render();
        if(detailViewerState.open) renderDetailViewer();
    }
}

function selectedAssetImageItems(){
    return [...selectedAssetIds].map(id => findAssetItem(id)).filter(item => item && assetKind(item) === 'image');
}

function renderAssetClipboardBar(){
    if(!assetClipboard?.ids?.length) return '';
    const modeLabel = assetClipboard.mode === 'cut' ? '剪切' : '复制';
    const sameTarget = assetClipboard.sourceLibraryId === activeAssetLibraryId && assetClipboard.sourceCategoryId === activeAssetCategoryId;
    const pasteText = sameTarget && assetClipboard.mode === 'cut' ? '选择其他分组后粘贴' : '粘贴到当前分组';
    return `<div class="asset-clipboard-bar">
        <div class="asset-clipboard-info"><i data-lucide="clipboard"></i><span>${escapeHtml(modeLabel)}了 ${assetClipboard.ids.length} 个素材</span></div>
        <div class="asset-tools">
            <button class="hw-btn hw-btn-gold" type="button" data-asset-paste-clipboard ${sameTarget && assetClipboard.mode === 'cut' ? 'disabled' : ''}><i data-lucide="clipboard-paste"></i><span>${escapeHtml(pasteText)}</span></button>
            <button class="hw-btn hw-btn-icon" type="button" data-asset-clear-clipboard title="清空剪贴板"><i data-lucide="x"></i></button>
        </div>
    </div>`;
}

function downloadUrl(url, filename='download'){
    if(!url) return;
    const link = document.createElement('a');
    link.href = url;
    link.download = filename || '';
    link.target = '_blank';
    document.body.appendChild(link);
    link.click();
    link.remove();
}

function assetDownloadName(item){
    let name = String(item?.name || 'asset');
    const urlPath = String(item?.url || '').split('?')[0];
    const dot = urlPath.lastIndexOf('.');
    const ext = dot > urlPath.lastIndexOf('/') ? urlPath.slice(dot) : '';
    if(ext && !name.toLowerCase().endsWith(ext.toLowerCase())) name += ext;
    return name;
}

function downloadAssetItem(id){
    const item = findAssetItem(id);
    if(!item || !item.url){ setStatus('没有可下载的素材'); return; }
    const name = assetDownloadName(item);
    // 走 /api/download-output 强制以附件形式下载（带正确文件名/后缀），而不是在浏览器里打开预览。
    downloadUrl(`/api/download-output?url=${encodeURIComponent(item.url)}&name=${encodeURIComponent(name)}`, name);
    setStatus('已开始下载');
}

async function downloadSelectedAssets(){
    const items = [...selectedAssetIds].map(id => findAssetItem(id)).filter(it => it?.url);
    if(!items.length){ setStatus('没有可下载的素材'); return; }
    if(items.length === 1){ downloadAssetItem(items[0].id); return; }
    setStatus(`正在打包 ${items.length} 个素材...`);
    try {
        const res = await assetManagerApi.downloadCanvasAssets({filename:'assets.zip', items:items.map(it => ({url:it.url, name:assetDownloadName(it)}))});
        if(!res.ok) throw new Error((await res.json().catch(() => ({}))).detail || '下载失败');
        const blob = await res.blob();
        const link = document.createElement('a');
        link.href = URL.createObjectURL(blob);
        link.download = 'assets.zip';
        document.body.appendChild(link);
        link.click();
        link.remove();
        setTimeout(() => URL.revokeObjectURL(link.href), 1200);
        setStatus(`已下载 ${items.length} 个素材`);
    } catch(err){
        setStatus(err.message || '下载失败');
    }
}

async function linkSelectedRegistryAssets(){
    if(!activeProjectId || !selectedProjectEntityId || !registrySelectedIds.size) return;
    const data = await apiJsonResponse(assetManagerApi.linkRegistryProjectAssets(activeProjectId, {entity_id:selectedProjectEntityId,asset_ids:[...registrySelectedIds],role:'reference'}));
    await loadProjectBoard(activeProjectId);
    setStatus(`已关联 ${data.linked || 0} 个素材`);
}

async function copyDetailVideoFrameToClipboard(videoId=''){
    const video = detailViewerVideo(videoId);
    if(!video || !(video.videoWidth > 0) || !(video.videoHeight > 0)) throw new Error('当前视频帧尚未载入');
    if(!navigator.clipboard?.write || typeof ClipboardItem === 'undefined') throw new Error('当前浏览器不支持复制视频帧到剪贴板');
    const canvas = document.createElement('canvas');
    canvas.width = video.videoWidth; canvas.height = video.videoHeight;
    canvas.getContext('2d')?.drawImage(video,0,0,canvas.width,canvas.height);
    const blobPromise = new Promise((resolve,reject) => canvas.toBlob(value => value ? resolve(value) : reject(new Error('当前视频帧生成失败')),'image/png'));
    await navigator.clipboard.write([new ClipboardItem({'image/png':blobPromise})]);
    setStatus(`已复制当前帧 · ${formatDetailVideoTime(video.currentTime || 0)}`);
}

async function deleteSelectedAssets(){
    if(!selectedAssetIds.size) return;
    const ids = [...selectedAssetIds];
    const data = await apiJsonResponse(assetManagerApi.deleteAssetLibraryItems({library_id:activeAssetLibraryId, asset_ids:ids, expected_version:requireExpectedVersion(activeAssetLibrary()?.version, '素材库'), expected_versions:expectedAssetLibraryVersions(ids)}));
    setAssetLibrary(data.library || assetLibrary);
    if(ids.includes(selectedAssetId)) setSelectedAssetId('');
    selectedAssetIds.clear();
    setPendingBatchDelete('');
    render();
    setStatus(`已删除 ${data.removed || ids.length} 个素材`);
}

function setAssetClipboard(mode){
    if(!selectedAssetIds.size) return;
    gwSetAssetClipboard({
        mode,
        ids:[...selectedAssetIds],
        sourceLibraryId:activeAssetLibraryId,
        sourceCategoryId:activeAssetCategoryId,
        items:[...selectedAssetIds].map(id => findAssetItem(id)).filter(Boolean)
    });
    selectedAssetIds.clear();
    setPendingBatchDelete('');
    render();
    const label = mode === 'cut' ? '剪切' : '复制';
    setStatus(`${label}了 ${assetClipboard.ids.length} 个素材，切换分组后粘贴`);
}

async function pasteAssetClipboard(){
    if(!assetClipboard?.ids?.length) return;
    if(assetClipboard.mode === 'cut'){
        if(assetClipboard.sourceLibraryId === activeAssetLibraryId && assetClipboard.sourceCategoryId === activeAssetCategoryId) return;
        const sourceVersion = requireExpectedVersion(assetLibraries().find(lib => lib.id === assetClipboard.sourceLibraryId)?.version, '素材库');
        const data = await apiJsonResponse(assetManagerApi.moveAssetLibraryItems({library_id:assetClipboard.sourceLibraryId, target_library_id:activeAssetLibraryId, category_id:activeAssetCategoryId, asset_ids:assetClipboard.ids, expected_version:sourceVersion, expected_versions:expectedAssetLibraryVersions(assetClipboard.ids)}));
        setAssetLibrary(data.library || assetLibrary);
        setStatus(`已移动 ${data.moved || 0} 个素材`);
    } else {
        const items = (assetClipboard.items || []).map(item => ({url:item.url, name:item.name || 'asset'})).filter(item => item.url);
        const data = await apiJsonResponse(assetManagerApi.createAssetLibraryItemsBatch({
            library_id:activeAssetLibraryId,
            category_id:activeAssetCategoryId,
            expected_version:requireExpectedVersion(activeAssetLibrary()?.version, '素材库'),
            items,
        }));
        setAssetLibrary(data.library || assetLibrary);
        setStatus(`已复制 ${data.items?.length || 0} 个素材`);
    }
    gwSetAssetClipboard(null);
    selectedAssetIds.clear();
    setSelectedAssetId('');
    render();
}

async function moveSelectedAssets(){
    if(!selectedAssetIds.size || !assetMoveTarget) return;
    const [targetLibraryId, targetCategoryId] = assetMoveTarget.split('::');
    if(!targetLibraryId || !targetCategoryId) return;
    const ids = [...selectedAssetIds];
    const data = await apiJsonResponse(assetManagerApi.moveAssetLibraryItems({library_id:activeAssetLibraryId, target_library_id:targetLibraryId, category_id:targetCategoryId, asset_ids:ids, expected_version:requireExpectedVersion(activeAssetLibrary()?.version, '素材库'), expected_versions:expectedAssetLibraryVersions(ids)}));
    setAssetLibrary(data.library || assetLibrary);
    selectedAssetIds.clear();
    if(ids.includes(selectedAssetId)) setSelectedAssetId('');
    render();
    setStatus(`已移动 ${data.moved || 0} 个素材`);
}

// 快扫入库后 job 顶层 `enrich` 会持续存在到终态，用它判定「快照已提交」
// 可避免 500ms 轮询错过 `indexed`/`enriching` 的瞬时 phase 窗口。本函数只在快照
// 就绪时做一次首屏刷新与阶段文案，随后立即返回；终态文案、状态收口与失败处理
// 仍由既有 `waitForAssetIndexJob` 承担（该函数在 asset-manager.js，本票不可改）。
// 追加在文件末尾而非中段：保持既有原生下拉节点的精确行号零偏移。
async function waitForIndexedAssetSnapshot(jobId, sourceName='素材库'){
    if(!jobId) return null;
    const deadline = Date.now() + 120000;
    let snapshotRefreshed = false;
    while(Date.now() < deadline){
        try {
            const data = await apiJsonResponse(assetManagerApi.getWorkspaceJob(jobId));
            const job = data?.job || {};
            const status = String(job.status || '');
            const phase = String(job.progress?.phase || '');
            const terminal = status === 'succeeded' || ['failed','cancelled','interrupted'].includes(status);
            const snapshotReady = Boolean(job.enrich) || phase === 'indexed' || phase === 'enriching';
            if(snapshotReady){
                if(!snapshotRefreshed){
                    await Promise.allSettled([refreshRegistryAssets(false), refreshRegistryFacetData()]);
                    if(activeTab === 'registry' || assetBoardById(activeTab)?.system === false) render();
                    snapshotRefreshed = true;
                }
                if(terminal){
                    // 终态后不再写「正在补齐」：避免晚到的轮询把完成文案覆盖回进行中。
                    if(status === 'succeeded') setStatus(`素材库“${sourceName}”索引完成，已扫描 ${Number(job.result?.scanned || 0)} 项`);
                    return job;
                }
                // 顶尖栏单行约 230px（1440 实测），文案按此收短，避免被截断。
                setStatus(`“${sourceName}”已入库，补齐中 ${Number(job.enrich?.done || 0)}/${Number(job.enrich?.total || 0)}`);
            }else if(terminal){
                // 没有富化任务的单阶段 job：不重复刷新，直接交回既有终态处理。
                return job;
            }
        } catch(_) {}
        await new Promise(resolve => setTimeout(resolve, 500));
    }
    return null;
}

export { selectedAsset, addSelectedRegistryAssetsToGroup, removeSelectedRegistryAssetsFromGroups, registryDownloadName, downloadSelectedRegistryArchive, downloadRegistryPdf, selectedAssetImageItems, renderAssetClipboardBar, downloadUrl, assetDownloadName, downloadAssetItem, downloadSelectedAssets, linkSelectedRegistryAssets, copyDetailVideoFrameToClipboard, deleteSelectedAssets, setAssetClipboard, pasteAssetClipboard, moveSelectedAssets, waitForIndexedAssetSnapshot };
