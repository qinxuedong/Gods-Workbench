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
import { applyRestoredDetailText, detailTextRequestGuard, invalidateDetailTextRequest, isDetailTextEditingActive } from './preview-document-render.js';
import { loadDetailViewerFileInfo, renderDetailViewer } from './preview-inspector-render.js';
import { navigateDetailPreview } from './preview-lightbox.js';
import { ASSET_DETAIL_FONT_PANEL_KEY, ASSET_FONT_PREVIEW_LETTERS_LOWER, ASSET_FONT_PREVIEW_LETTERS_UPPER, ASSET_FONT_PREVIEW_NUMBERS, ASSET_FONT_PREVIEW_PUNCTUATION, ASSET_FONT_PREVIEW_PUNCTUATION_ZH, activeAssetLibrary, apiJsonResponse, assetBoardById, canvasAssetsData, customAssetLibraryBaseItems, detailMediaCanvasPersistId, detailViewerCanEditText, detailViewerItem, detailViewerState, detailViewerTextCache, detailViewerType, detailViewerUrl, escapeAttr, escapeHtml, localAssets, localItemMap, refreshIcons, registryAssets, root, setDetailViewerFontExpandedPreference, setStatus } from '../asset-manager.js';
import assetManagerApi from './api.js';
import { registryDownloadName } from './organize-batch-ops.js';
import { textVersionActionLabel } from './organize-folders-actions.js';
import { detailViewerPromptText } from './organize-prompts.js';
import { formatDate } from './formatters.js';

function detailViewerTextKey(source, item={}){
    return `${source}:${item.id || detailViewerUrl(source, item) || item.name || ''}`;
}

function renderDetailFontExpandButton(panel, label){
    const expanded = detailViewerState.fontExpanded === panel;
    return `<button class="asset-detail-font-expand" type="button" data-detail-font-expand="${escapeAttr(panel)}" aria-pressed="${expanded}" title="${expanded ? `收回${label}` : `放大${label}`}"><i data-lucide="${expanded ? 'minimize-2' : 'maximize-2'}"></i></button>`;
}

function detailViewerFontItems(){
    let candidates = detailViewerState.items || [];
    if(detailViewerState.source === 'registry'){
        const board = assetBoardById(detailViewerState.originTab);
        candidates = board?.system === false ? customAssetLibraryBaseItems(board) : registryAssets;
    } else if(detailViewerState.source === 'asset'){
        candidates = (activeAssetLibrary()?.categories || []).flatMap(category => category.items || []);
    } else if(detailViewerState.source === 'localup'){
        candidates = localAssets || [];
    } else if(detailViewerState.source === 'local'){
        candidates = [...localItemMap.values()];
    } else if(detailViewerState.source === 'canvas-asset'){
        candidates = canvasAssetsData.items || [];
    }
    const current = detailViewerState.items[detailViewerState.index] || detailViewerItem(detailViewerState.source, detailViewerState.id);
    const unique = new Map();
    [...candidates, current].filter(Boolean).forEach(value => {
        if(detailViewerType(detailViewerState.source, value) === 'font') unique.set(String(value.id || detailViewerUrl(detailViewerState.source, value)), value);
    });
    return [...unique.values()].sort((left,right) => String(left.name || '').localeCompare(String(right.name || ''), 'zh-Hans-CN', {numeric:true, sensitivity:'base'}));
}

function restoreDetailFontListScroll(){
    const list = document.querySelector('.asset-detail-viewer .asset-detail-font-library-list');
    if(list) list.scrollTop = Math.max(0, Number(detailViewerState.fontListScrollTop || 0));
}

function renderDetailTextVersions(){
    const versions = detailViewerState.textVersions || [];
    const selectedId = detailViewerState.selectedTextVersion?.id || '';
    let content = '';
    if(detailViewerState.textVersionsLoading) content = '<div class="asset-detail-version-empty"><i data-lucide="loader-2"></i><span>正在读取版本…</span></div>';
    else if(detailViewerState.textVersionError) content = `<div class="asset-detail-version-empty is-error"><i data-lucide="circle-alert"></i><span>${escapeHtml(detailViewerState.textVersionError)}</span></div>`;
    else if(!versions.length) content = '<div class="asset-detail-version-empty"><i data-lucide="history"></i><span>保存正文后会自动建立版本记录</span></div>';
    else content = versions.map(version => {
        const actor = version.updated_by_name || version.created_by_name || '系统';
        const changedAt = version.updated_at || version.created_at;
        const selected = version.id === selectedId;
        return `<article class="asset-detail-version-row ${selected ? 'is-active' : ''}" data-detail-version-row="${escapeAttr(version.id)}">
            <button class="asset-detail-version-main" type="button" data-detail-version-view="${escapeAttr(version.id)}" aria-pressed="${selected ? 'true' : 'false'}">
                <span class="asset-detail-version-number">v${Number(version.version_number || 0)}</span>
                <span class="asset-detail-version-copy"><strong>${escapeHtml(textVersionActionLabel(version.change_type))}</strong><small>${escapeHtml(actor)} · ${escapeHtml(formatDate(changedAt))}</small></span>
            </button>
            <div class="asset-detail-version-actions">
                <button type="button" data-detail-version-view="${escapeAttr(version.id)}" title="查看版本"><i data-lucide="eye"></i></button>
                <button type="button" data-detail-version-edit-id="${escapeAttr(version.id)}" title="编辑版本"><i data-lucide="pencil"></i></button>
                <button type="button" data-detail-version-restore="${escapeAttr(version.id)}" title="恢复为当前正文"><i data-lucide="rotate-ccw"></i></button>
                <button class="danger" type="button" data-detail-version-delete="${escapeAttr(version.id)}" title="删除版本"><i data-lucide="trash-2"></i></button>
            </div>
        </article>`;
    }).join('');
    return `<section class="asset-detail-versions">
        <header><div><strong>版本历史</strong><span>查看、编辑、删除或恢复正文</span></div><button type="button" data-detail-version-refresh title="刷新版本"><i data-lucide="refresh-cw"></i></button></header>
        <div class="asset-detail-version-list">${content}</div>
    </section>`;
}

function renderDetailFontSpecimen(){
    const scale = Math.round(Number(detailViewerState.fontScale || 1) * 100);
    return `<section class="asset-detail-font-specimen" data-detail-font-panel="glyph" aria-label="基础字形预览">
        <header><div><strong>基础字形</strong><span>16 字母 · 数字 · 标点</span></div><span class="asset-detail-font-specimen-tools"><em data-detail-font-scale>${scale}%</em>${renderDetailFontExpandButton('glyph', '基础字形')}</span></header>
        <div class="asset-detail-font-specimen-samples">
            <div><span>字母</span><p>${escapeHtml(ASSET_FONT_PREVIEW_LETTERS_UPPER)}</p><small>${escapeHtml(ASSET_FONT_PREVIEW_LETTERS_LOWER)}</small></div>
            <div><span>数字</span><p>${escapeHtml(ASSET_FONT_PREVIEW_NUMBERS)}</p></div>
            <div><span>标点</span><p>${escapeHtml(ASSET_FONT_PREVIEW_PUNCTUATION)}</p><small>${escapeHtml(ASSET_FONT_PREVIEW_PUNCTUATION_ZH)}</small></div>
        </div>
    </section>`;
}

function clearDetailViewerFontFace(){
    previewState.detailViewerFontLoadToken += 1;
    if(previewState.detailViewerFontFace && document.fonts?.delete) document.fonts.delete(previewState.detailViewerFontFace);
    previewState.detailViewerFontFace = null;
    document.querySelector('.asset-detail-viewer')?.style.removeProperty('--asset-font-preview-family');
}

function syncDetailFontLineWidth(overlay){
    const copy = overlay?.querySelector?.('.asset-detail-font-copy-zh');
    if(!copy) return;
    copy.style.setProperty('--asset-font-zh-line-width', '100%');
}

function applyDetailFontScale(overlay, syncWidth=true){
    if(!overlay) return;
    const scale = Math.max(.5, Math.min(2.5, Number(detailViewerState.fontScale || 1)));
    overlay.style.setProperty('--asset-font-preview-zh-size', `${(23 * scale).toFixed(2)}px`);
    overlay.style.setProperty('--asset-font-preview-en-size', `${(29 * scale).toFixed(2)}px`);
    overlay.style.setProperty('--asset-font-preview-glyph-size', `${(22 * scale).toFixed(2)}px`);
    overlay.style.setProperty('--asset-font-preview-glyph-small-size', `${(17 * scale).toFixed(2)}px`);
    overlay.querySelectorAll('[data-detail-font-scale]').forEach(label => { label.textContent = `${Math.round(scale * 100)}%`; });
    if(syncWidth) syncDetailFontLineWidth(overlay);
}

function fitDetailFontLineWidth(overlay){
    if(!overlay?.querySelector?.('.asset-detail-font-copy-zh')) return;
    detailViewerState.fontLineWidth = 0;
    detailViewerState.fontFit = 1;
    applyDetailFontScale(overlay);
}

function adjustDetailFontScale(event){
    if(!event.target.closest?.('[data-detail-font-preview],.asset-detail-font-specimen')) return false;
    event.preventDefault();
    const current = Math.max(.5, Math.min(2.5, Number(detailViewerState.fontScale || 1)));
    const next = Math.max(.5, Math.min(2.5, Math.round((current + (event.deltaY < 0 ? .1 : -.1)) * 10) / 10));
    if(next === current) return true;
    detailViewerState.fontScale = next;
    applyDetailFontScale(document.querySelector('.asset-detail-viewer'));
    return true;
}

function toggleDetailFontPanel(panel){
    if(!['zh','en','glyph'].includes(panel)) return;
    const overlay = document.querySelector('.asset-detail-viewer');
    const root = overlay?.querySelector?.('[data-detail-font-preview]');
    const split = root?.querySelector?.('.asset-detail-font-split');
    if(!root || !split) return;
    const next = detailViewerState.fontExpanded === panel ? '' : panel;
    detailViewerState.fontExpanded = next;
    setDetailViewerFontExpandedPreference(next);
    try { localStorage.setItem(ASSET_DETAIL_FONT_PANEL_KEY, next); } catch(_) {}
    root.dataset.fontExpanded = next;
    split.dataset.fontExpanded = next;
    root.querySelectorAll('[data-detail-font-expand]').forEach(button => {
        const active = button.dataset.detailFontExpand === next;
        const label = button.dataset.detailFontExpand === 'zh' ? '中文预览' : button.dataset.detailFontExpand === 'en' ? '英文预览' : '基础字形';
        button.setAttribute('aria-pressed', String(active));
        button.title = active ? `收回${label}` : `放大${label}`;
        button.innerHTML = `<i data-lucide="${active ? 'minimize-2' : 'maximize-2'}"></i>`;
    });
    refreshIcons();
    requestAnimationFrame(() => fitDetailFontLineWidth(overlay));
}

async function initializeDetailFontPreview(overlay, url){
    clearDetailViewerFontFace();
    const root = overlay?.querySelector?.('[data-detail-font-preview]');
    const status = root?.querySelector?.('[data-detail-font-load]');
    const token = previewState.detailViewerFontLoadToken;
    if(!root || !status) return;
    applyDetailFontScale(overlay);
    if(!url || typeof FontFace === 'undefined' || !document.fonts){
        root.classList.add('is-error');
        status.textContent = '当前浏览器无法载入字体，已显示系统回退字形';
        return;
    }
    const family = `AssetDetailPreview${token}`;
    try {
        const face = await new FontFace(family, `url(${JSON.stringify(url)})`).load();
        if(token !== previewState.detailViewerFontLoadToken || !root.isConnected) return;
        document.fonts.add(face);
        previewState.detailViewerFontFace = face;
        overlay.style.setProperty('--asset-font-preview-family', `"${family}"`);
        await document.fonts.ready;
        await new Promise(resolve => requestAnimationFrame(resolve));
        if(token !== previewState.detailViewerFontLoadToken || !root.isConnected) return;
        fitDetailFontLineWidth(overlay);
        root.classList.add('is-ready');
        status.textContent = '当前字体已载入';
    } catch(err){
        if(token !== previewState.detailViewerFontLoadToken || !root.isConnected) return;
        root.classList.add('is-error');
        status.textContent = '字体载入失败，已显示系统回退字形';
    }
}

async function loadDetailViewerText(){
    if(!detailViewerState.open) return;
    const requestState = detailViewerState;
    const source = requestState.source;
    const item = requestState.items[requestState.index]; if(!item || detailViewerType(requestState.source, item) !== 'text') return;
    const key = detailViewerTextKey(source, item);
    const isCurrent = detailTextRequestGuard('content', requestState, source, key);
    if(source === 'prompt'){
        Object.assign(requestState, {text:detailViewerPromptText(item), textDraft:detailViewerPromptText(item), textLoading:false, textLoaded:true, textError:'', textReadOnly:true});
        renderDetailViewer();
        return;
    }
    const params = detailTextVersionParams(item).query; params.set('limit', String(4 * 1024 * 1024));
    if(!params.get('asset_id')){
        Object.assign(requestState, {textLoading:false, textLoaded:false, textError:'该素材尚未关联统一资产 ID，无法安全读取原文件。'});
        renderDetailViewer();
        return;
    }
    Object.assign(requestState, {textLoading:true, textLoaded:false, textError:''});
    renderDetailViewer();
    try {
        const data = await apiJsonResponse(assetManagerApi.getAssetContent(params.toString()));
        if(!isCurrent()) return;
        if(typeof data.content !== 'string') throw new Error('正文响应缺少 content 字段');
        const content = data.content;
        Object.assign(requestState, {text:content, textDraft:content, textTruncated:Boolean(data.truncated), textExpectedVersion:typeof data.expected_version === 'string' ? data.expected_version : null, textEncoding:String(data.encoding || ''), textReadOnly:Boolean(data.read_only), textLimit:Number(data.limit || 0), textBom:Boolean(data.bom), textLoaded:true, textLoading:false, textError:''});
        detailViewerTextCache.set(key, {text:content, truncated:Boolean(data.truncated), expected_version:requestState.textExpectedVersion,
            encoding:requestState.textEncoding, limit:requestState.textLimit, read_only:requestState.textReadOnly});
        renderDetailViewer();
    } catch(err){
        if(isCurrent()){
            Object.assign(requestState, {textLoading:false, textLoaded:false, textError:err.message || '正文读取失败'});
            renderDetailViewer();
        }
    }
}

function detailTextVersionParams(item=detailViewerState.items[detailViewerState.index]){
    const assetId = detailMediaCanvasPersistId(item || {}, detailViewerState.source);
    const query = new URLSearchParams({asset_id:assetId || ''});
    return {
        query,
        payload:{asset_id:assetId || ''},
    };
}

async function loadDetailTextVersions(force=false){
    if(!detailViewerState.open) return;
    const requestState = detailViewerState;
    const source = requestState.source;
    const item = requestState.items[requestState.index];
    if(!item || detailViewerType(requestState.source, item) !== 'text' || !detailViewerCanEditText(requestState.source, item)) return;
    if(requestState.textVersionsLoading || (!force && requestState.textVersions.length)) return;
    const isCurrent = detailTextRequestGuard('versions', requestState, source, detailViewerTextKey(source, item));
    const {query} = detailTextVersionParams(item);
    requestState.textVersionsLoading = true;
    requestState.textVersionError = '';
    if(!isDetailTextEditingActive()) renderDetailViewer();
    try {
        const data = await apiJsonResponse(assetManagerApi.getAssetContentVersions(query.toString()));
        if(isCurrent()){
            requestState.textVersions = Array.isArray(data.versions) ? data.versions : [];
            requestState.textVersionsLoading = false;
            if(!isDetailTextEditingActive()) renderDetailViewer();
        }
    } catch(err){
        if(isCurrent()){
            requestState.textVersionsLoading = false;
            requestState.textVersionError = err.message || '版本读取失败';
            if(!isDetailTextEditingActive()) renderDetailViewer();
        }
    }
}

async function selectDetailTextVersion(versionId, edit=false){
    if(!versionId || detailViewerState.textEditing) return;
    const requestState = detailViewerState;
    const source = requestState.source;
    const item = requestState.items[requestState.index];
    const isCurrent = detailTextRequestGuard('version', requestState, source, detailViewerTextKey(source, item || {}));
    const {query} = detailTextVersionParams(item);
    requestState.textVersionError = '';
    try {
        const data = await apiJsonResponse(assetManagerApi.getAssetContentVersion(versionId, query.toString()));
        if(!isCurrent()) return;
        if(!data.version || typeof data.version.content !== 'string') throw new Error('版本响应缺少 content 字段');
        requestState.selectedTextVersion = data.version;
        requestState.textVersionEditing = Boolean(edit);
        renderDetailViewer();
        if(edit) requestAnimationFrame(() => document.querySelector('[data-detail-version-editor]')?.focus());
    } catch(err){
        if(isCurrent()){
            requestState.textVersionError = err.message || '版本读取失败';
            renderDetailViewer();
        }
    }
}

function returnToCurrentDetailText(){
    detailViewerState.selectedTextVersion = null;
    detailViewerState.textVersionEditing = false;
    renderDetailViewer();
    requestAnimationFrame(() => document.querySelector('[data-detail-text-edit]')?.focus());
}

function startDetailTextVersionEdit(){
    if(!detailViewerState.selectedTextVersion) return;
    detailViewerState.textVersionEditing = true;
    renderDetailViewer();
    requestAnimationFrame(() => document.querySelector('[data-detail-version-editor]')?.focus());
}

function cancelDetailTextVersionEdit(){
    if(!detailViewerState.textVersionEditing) return false;
    detailViewerState.textVersionEditing = false;
    renderDetailViewer();
    return true;
}

async function deleteDetailTextVersion(versionId){
    const requestState = detailViewerState;
    const source = requestState.source;
    const item = requestState.items[requestState.index];
    const key = detailViewerTextKey(source, item || {});
    const version = requestState.textVersions.find(entry => entry.id === versionId);
    if(!versionId || !window.confirm(`确定删除版本 v${Number(version?.version_number || 0)}？删除后无法恢复。`)) return;
    const isCurrent = detailTextRequestGuard('version', requestState, source, key);
    const {query} = detailTextVersionParams(item);
    await apiJsonResponse(assetManagerApi.deleteAssetContentVersion(versionId, query.toString()));
    if(!isCurrent()) return;
    if(requestState.selectedTextVersion?.id === versionId) returnToCurrentDetailText();
    await loadDetailTextVersions(true);
    setStatus('文本版本已删除');
}

async function restoreDetailTextVersion(versionId){
    const requestState = detailViewerState;
    const source = requestState.source;
    const item = requestState.items[requestState.index];
    const key = detailViewerTextKey(source, item || {});
    const version = requestState.textVersions.find(entry => entry.id === versionId);
    if(!versionId || !window.confirm(`确定将版本 v${Number(version?.version_number || 0)} 恢复为当前正文？系统会保留一条新的恢复记录。`)) return;
    const isCurrent = detailTextRequestGuard('restore', requestState, source, key);
    invalidateDetailTextRequest('version', requestState);
    const {payload, query} = detailTextVersionParams(item);
    if(!requestState.textExpectedVersion) throw new Error('缺少原文件版本指纹，请重新读取正文后再恢复');
    payload.expected_version = requestState.textExpectedVersion;
    let versionSnapshot = requestState.selectedTextVersion?.id === versionId ? requestState.selectedTextVersion : null;
    if(!versionSnapshot){
        const data = await apiJsonResponse(assetManagerApi.getAssetContentVersion(versionId, query.toString()));
        if(!isCurrent()) return;
        versionSnapshot = data.version;
    }
    const data = await apiJsonResponse(assetManagerApi.restoreAssetContentVersion(versionId, payload));
    if(!isCurrent()) return;
    const text = typeof data.content === 'string' ? data.content : String(versionSnapshot?.content || '');
    requestState.text = text; requestState.textDraft = text;
    requestState.textExpectedVersion = typeof data.expected_version === 'string' ? data.expected_version : null;
    requestState.textLoaded = true;
    requestState.textLoading = false;
    requestState.textError = '';
    requestState.textSaveError = '';
    applyRestoredDetailText(requestState, item, key, text);
    renderDetailViewer();
    await loadDetailTextVersions(true);
    loadDetailViewerFileInfo();
    setStatus(`已恢复版本 v${Number(version?.version_number || 0)}`);
}

function startDetailTextEdit(){
    const item = detailViewerState.items[detailViewerState.index];
    if(!item || !detailViewerCanEditText(detailViewerState.source, item) || detailViewerState.textLoading || detailViewerState.textError || detailViewerState.textTruncated || !detailViewerState.textLoaded) return;
    detailViewerState.textDraft = detailViewerState.text;
    detailViewerState.textSaveError = '';
    detailViewerState.textEditing = true;
    renderDetailViewer();
    requestAnimationFrame(() => {
        const editor = document.querySelector('[data-detail-text-editor]');
        editor?.focus();
        editor?.setSelectionRange?.(0, 0);
    });
}

function cancelDetailTextEdit(){
    //  R3：返回是否真的退出了编辑态，供顶栏 / Escape 关闭流程区分
    // 「用户拒绝丢弃草稿」与「已退回只读」，避免状态栏写出与画面矛盾的文案。
    if(!detailViewerState.textEditing || detailViewerState.textSaving) return false;
    if(String(detailViewerState.textDraft || '') !== String(detailViewerState.text || '')
        && !window.confirm('正文有未保存的修改，确定放弃吗？')) return false;
    detailViewerState.textDraft = detailViewerState.text;
    detailViewerState.textSaveError = '';
    detailViewerState.textEditing = false;
    renderDetailViewer();
    requestAnimationFrame(() => document.querySelector('[data-detail-text-edit]')?.focus());
    return true;
}

async function exportDetailOfficePdf(id, button){
    if(!id || button?.disabled) return;
    if(button) button.disabled = true;
    setStatus('正在通过 LibreOffice 转换 PDF…');
    try {
        const response = await assetManagerApi.downloadAssetContentPdf(id);
        if(response.status === 401) window.dispatchEvent(new CustomEvent('asset-auth-needed'));
        if(!response.ok){
            const detail = await response.json().catch(() => ({}));
            throw new Error(detail.detail || `PDF 转换失败（${response.status}）`);
        }
        const blob = await response.blob();
        const url = URL.createObjectURL(blob);
        const link = document.createElement('a');
        link.href = url;
        link.download = registryDownloadName(response, 'document.pdf');
        document.body.appendChild(link);
        link.click();
        link.remove();
        setTimeout(() => URL.revokeObjectURL(url), 1000);
        setStatus(`PDF 已导出：${link.download}`);
    } finally {
        if(button) button.disabled = false;
    }
}

function navigateDetailFontPreviewToId(id){
    if(!detailViewerState.open || !id) return;
    detailViewerState.fontListScrollTop = document.querySelector('.asset-detail-viewer .asset-detail-font-library-list')?.scrollTop || 0;
    const currentId = detailViewerState.items[detailViewerState.index]?.id || detailViewerState.id;
    const fonts = detailViewerFontItems();
    const currentIndex = fonts.findIndex(item => item.id === currentId);
    const nextIndex = fonts.findIndex(item => item.id === id);
    if(currentIndex < 0 || nextIndex < 0 || currentIndex === nextIndex) return;
    detailViewerState.items = fonts;
    detailViewerState.index = currentIndex;
    detailViewerState.id = currentId;
    navigateDetailPreview(nextIndex - currentIndex);
}

function detailTextLineCount(value){
    const text = String(value || '');
    let count = 1;
    for(let index = text.indexOf('\n'); index >= 0; index = text.indexOf('\n', index + 1)) count += 1;
    return count;
}

function syncDetailTextGutter(textarea){
    const grid = textarea?.closest?.('[data-detail-text-grid]');
    const gutter = grid?.querySelector?.('[data-detail-text-gutter]');
    if(!textarea || !gutter) return;
    const textStyle = getComputedStyle(textarea);
    const computedLineHeight = Number.parseFloat(textStyle.lineHeight);
    const lineHeight = Number.isFinite(computedLineHeight) && computedLineHeight > 0
        ? computedLineHeight
        : Number(grid.dataset.detailTextLineHeight || 24);
    const zoom = Number.parseFloat(textStyle.zoom) || 1;
    const paddingTop = Number.parseFloat(textStyle.paddingTop) || 12;
    grid.dataset.detailTextLineHeight = String(lineHeight);
    const lines = detailTextLineCount(textarea.value);
    //  R3-B2：行号槽宽在 CSS 里按位数计算，位数随实际行数上调，避免四位数以上被裁。
    const gutterDigits = Math.max(4, String(Math.max(1, lines)).length);
    if(grid.dataset.detailTextGutterDigits !== String(gutterDigits)){
        grid.dataset.detailTextGutterDigits = String(gutterDigits);
        grid.style.setProperty('--detail-text-gutter-digits', String(gutterDigits));
    }
    const first = Math.min(lines, Math.floor(Math.max(0, textarea.scrollTop) / lineHeight) + 1);
    const visible = Math.max(12, Math.ceil((textarea.clientHeight || 312) / lineHeight) + 3);
    const last = Math.min(lines, first + visible - 1);
    let labels = '';
    for(let line = first; line <= last; line += 1) labels += line + '\n';
    gutter.textContent = labels;
    gutter.style.transform = 'translateY(' + ((first - 1) * lineHeight - textarea.scrollTop) + 'px)';
    const currentLine = String(1 + (textarea.value.slice(0, textarea.selectionStart || 0).match(/\n/g) || []).length);
    grid.dataset.currentLine = currentLine;
    grid.style.setProperty('--detail-text-line-height', (lineHeight * zoom) + 'px');
    grid.style.setProperty('--detail-text-active-top', ((paddingTop + (Number(currentLine) - 1) * lineHeight - textarea.scrollTop) * zoom) + 'px');
}

function detailTextSearchMatches(text, query){
    const source = String(text || '').toLocaleLowerCase();
    const needle = String(query || '').toLocaleLowerCase();
    if(!needle) return [];
    const positions = [];
    let offset = 0;
    while((offset = source.indexOf(needle, offset)) >= 0){
        positions.push(offset);
        offset += needle.length;
    }
    return positions;
}

function detailTextTextarea(){
    return document.querySelector('[data-detail-text-editor],[data-detail-text-viewer],[data-detail-version-editor]');
}

function updateDetailTextSearchCount(){
    const currentEditor = detailViewerState.textEditing ? detailTextTextarea() : null;
    const matches = detailTextSearchMatches(currentEditor?.value ?? detailViewerState.text ?? '', detailViewerState.textSearchQuery);
    const label = document.querySelector('[data-detail-text-match-count]');
    if(label) label.textContent = matches.length
        ? String(Math.min(matches.length, Number(detailViewerState.textSearchIndex || 0) + 1)) + ' / ' + matches.length
        : '0 个匹配';
    return matches;
}

function selectDetailTextSearchMatch(direction=1){
    const matches = updateDetailTextSearchCount();
    if(!matches.length) return;
    const index = (Number(detailViewerState.textSearchIndex || 0) + direction + matches.length) % matches.length;
    detailViewerState.textSearchIndex = index;
    const textarea = document.querySelector('[data-detail-text-editor],[data-detail-text-viewer]');
    if(!textarea) return;
    const start = matches[index];
    textarea.focus();
    textarea.setSelectionRange(start, start + String(detailViewerState.textSearchQuery || '').length);
    syncDetailTextGutter(textarea);
    updateDetailTextSearchCount();
}

function updateDetailTextValue(textarea, value, selectionStart, selectionEnd=selectionStart){
    if(!textarea) return;
    textarea.value = value;
    textarea.setSelectionRange(selectionStart, selectionEnd);
    textarea.dispatchEvent(new Event('input', {bubbles:true}));
    syncDetailTextGutter(textarea);
    updateDetailTextSearchCount();
}

async function saveDetailTextEdit(){
    const item = detailViewerState.items[detailViewerState.index];
    const editor = document.querySelector('[data-detail-text-editor]');
    const state = detailViewerState;
    if(!item || !editor || !detailViewerCanEditText(state.source, item) || state.textSaving) return;
    const source = state.source;
    const key = detailViewerTextKey(source, item);
    const isCurrent = () => detailViewerState === state && state.open && state.source === source
        && detailViewerTextKey(source, state.items[state.index] || {}) === key;
    if(!state.textExpectedVersion) throw new Error('缺少原文件版本指纹，请重新读取正文后再保存');
    const {payload} = detailTextVersionParams(item);
    const content = editor.value;
    state.textDraft = content;
    state.textSaving = true;
    state.textSaveError = '';
    renderDetailViewer();
    try {
        const data = await apiJsonResponse(assetManagerApi.updateAssetContent({
            ...payload,
            content,
            expected_version:state.textExpectedVersion,
        }));
        if(!isCurrent()) return;
        if(typeof data.content !== 'string' || typeof data.expected_version !== 'string'){
            throw new Error('保存响应缺少正文或新版本指纹');
        }
        state.text = data.content;
        state.textDraft = data.content;
        state.textExpectedVersion = data.expected_version;
        state.textTruncated = false;
        state.textLoaded = true;
        state.textLoading = false;
        state.textReadOnly = false;
        state.textEditing = false;
        state.textSaving = false;
        state.textSaveError = '';
        detailViewerTextCache.set(key, {
            text:data.content,
            truncated:false,
            expected_version:data.expected_version,
            encoding:state.textEncoding,
            limit:state.textLimit,
            read_only:false,
        });
        item.updated_at = Date.now();
        renderDetailViewer();
        loadDetailViewerFileInfo();
        await loadDetailTextVersions(true);
        if(isCurrent()) setStatus('正文已保存到原文件');
    } catch(err){
        if(isCurrent()){
            state.textSaving = false;
            state.textEditing = true;
            state.textSaveError = err.message || '原文件保存失败，编辑内容已保留';
            renderDetailViewer();
        } else {
            return;
        }
        throw err;
    }
}

export { detailViewerTextKey, renderDetailFontExpandButton, detailViewerFontItems, restoreDetailFontListScroll, renderDetailTextVersions, renderDetailFontSpecimen, clearDetailViewerFontFace, syncDetailFontLineWidth, applyDetailFontScale, fitDetailFontLineWidth, adjustDetailFontScale, toggleDetailFontPanel, initializeDetailFontPreview, loadDetailViewerText, detailTextVersionParams, loadDetailTextVersions, selectDetailTextVersion, returnToCurrentDetailText, startDetailTextVersionEdit, cancelDetailTextVersionEdit, deleteDetailTextVersion, restoreDetailTextVersion, startDetailTextEdit, cancelDetailTextEdit, saveDetailTextEdit, exportDetailOfficePdf, navigateDetailFontPreviewToId, detailTextLineCount, syncDetailTextGutter, detailTextSearchMatches, detailTextTextarea, updateDetailTextSearchCount, selectDetailTextSearchMatch, updateDetailTextValue };
