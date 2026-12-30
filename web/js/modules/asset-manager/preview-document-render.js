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

import { previewState, DETAIL_TEXT_ZOOM_STORAGE_KEY } from './preview-state.js';
import { applyLightboxTransform } from './preview-lightbox.js';
import { cancelDetailTextEdit, detailTextLineCount, detailTextSearchMatches, detailTextTextarea, detailViewerTextKey, syncDetailTextGutter, updateDetailTextSearchCount, updateDetailTextValue } from './preview-document.js';
import { assetFileExtension, assetPreviewUrl, detailMediaCanvasPersistId, detailViewerCanEditText, detailViewerState, detailViewerTextCache, detailViewerUrl, escapeAttr, escapeHtml, setStatus } from '../asset-manager.js';
import { saveDetailTextEdit } from './settings-roots-render.js';
function applyDetailMarkdownFormat(format){
    const textarea = document.querySelector('[data-detail-text-editor]');
    if(!textarea || !detailViewerState.textEditing) return;
    const start = textarea.selectionStart;
    const end = textarea.selectionEnd;
    const selected = textarea.value.slice(start, end);
    let before = '';
    let after = '';
    if(format === 'bold'){ before = '**'; after = '**'; }
    else if(format === 'italic'){ before = '*'; after = '*'; }
    else if(format === 'heading-1' || format === 'heading-2'){
        const lineStart = textarea.value.lastIndexOf('\n', Math.max(0, start - 1)) + 1;
        const lineEnd = textarea.value.indexOf('\n', start) < 0 ? textarea.value.length : textarea.value.indexOf('\n', start);
        const line = textarea.value.slice(lineStart, lineEnd);
        const content = line.replace(/^#{1,6}\s*/, '');
        const priorPrefixLength = line.length - content.length;
        const prefix = format === 'heading-1' ? '# ' : '## ';
        const replacement = prefix + content;
        const shift = prefix.length - priorPrefixLength;
        updateDetailTextValue(textarea, textarea.value.slice(0,lineStart) + replacement + textarea.value.slice(lineEnd), Math.max(lineStart + prefix.length, start + shift), Math.max(lineStart + prefix.length, end + shift));
        return;
    }
    else if(format === 'list'){
        const lineStart = textarea.value.lastIndexOf('\n', Math.max(0, start - 1)) + 1;
        const prefix = '- ';
        if(textarea.value.slice(lineStart, lineStart + prefix.length) !== prefix){
            updateDetailTextValue(textarea, textarea.value.slice(0, lineStart) + prefix + textarea.value.slice(lineStart), start + prefix.length, end + prefix.length);
        }
        return;
    }
    const selectedText = selected || '文本';
    const replacement = before + selectedText + after;
    updateDetailTextValue(textarea, textarea.value.slice(0,start) + replacement + textarea.value.slice(end),
        start + before.length, start + before.length + selectedText.length);
}

function replaceDetailTextMatches(replaceAll=false){
    const textarea = document.querySelector('[data-detail-text-editor]');
    const query = String(detailViewerState.textSearchQuery || '');
    if(!textarea || !detailViewerState.textEditing || !query) return;
    const source = textarea.value;
    const needle = query.toLocaleLowerCase();
    const replacement = String(detailViewerState.textReplaceValue || '');
    if(replaceAll){
        let cursor = 0;
        let output = '';
        let position = -1;
        const folded = source.toLocaleLowerCase();
        while((position = folded.indexOf(needle, cursor)) >= 0){
            output += source.slice(cursor, position) + replacement;
            cursor = position + needle.length;
        }
        if(cursor === 0) return;
        output += source.slice(cursor);
        detailViewerState.textSearchIndex = 0;
        updateDetailTextValue(textarea, output, Math.min(textarea.selectionStart, output.length));
        return;
    }
    const matches = detailTextSearchMatches(source, query);
    if(!matches.length) return;
    const index = Math.min(matches.length - 1, Number(detailViewerState.textSearchIndex || 0));
    const start = matches[index];
    const output = source.slice(0, start) + replacement + source.slice(start + query.length);
    detailViewerState.textSearchIndex = index;
    updateDetailTextValue(textarea, output, start, start + replacement.length);
}

async function copyDetailText(){
    const textarea = detailTextTextarea();
    const content = detailViewerState.textEditing
        ? String(textarea?.value || '')
        : String(detailViewerState.text || '');
    try {
        if(navigator.clipboard?.writeText) await navigator.clipboard.writeText(content);
        else {
            const field = document.createElement('textarea');
            field.value = content;
            field.style.position = 'fixed';
            field.style.opacity = '0';
            document.body.appendChild(field);
            field.select();
            const copied = document.execCommand('copy');
            field.remove();
            if(!copied) throw new Error('剪贴板不可用');
        }
        setStatus('已复制正文');
    } catch(_) {
        setStatus('复制失败，请检查剪贴板权限');
    }
}

function detailTextConsoleStatistics(value){
    const text = String(value || '');
    let words = text.length > 250000 ? null : 0;
    if(text.trim() && words !== null){
        if(typeof Intl.Segmenter === 'function'){
            const segmenter = new Intl.Segmenter('zh-CN', {granularity:'word'});
            for(const part of segmenter.segment(text)) if(part.isWordLike) words += 1;
        } else {
            words = (text.match(/[\p{L}\p{N}]+|[^\s]/gu) || []).length;
        }
    }
    const bytes = typeof TextEncoder === 'function' ? new TextEncoder().encode(text).length : unescape(encodeURIComponent(text)).length;
    return {lines:detailTextLineCount(text), words, bytes};
}

function formatDetailTextBytes(value){
    const bytes = Math.max(0, Number(value) || 0);
    if(bytes < 1024) return bytes.toLocaleString('zh-CN') + ' B';
    if(bytes < 1024 * 1024) return (bytes / 1024).toFixed(1) + ' KB';
    return (bytes / (1024 * 1024)).toFixed(2) + ' MB';
}

function renderDetailTextConsoleStatus(source, item){
    const state = detailViewerState;
    const selectedVersion = state.selectedTextVersion;
    const content = selectedVersion
        ? String(selectedVersion.content || '')
        : state.textEditing ? String(state.textDraft || '') : String(state.text || '');
    const stats = state.textLoaded || selectedVersion ? detailTextConsoleStatistics(content) : null;
    const readState = state.textError ? '读取失败' : state.textLoading ? '正在读取' : state.textTruncated ? '截断只读' : state.textLoaded ? '正文已读取' : '等待读取';
    const sourceLabel = source === 'registry' ? '注册资产原文件' : source === 'prompt' ? '提示词来源' : '当前素材正文';
    const editable = state.textLoaded && detailViewerCanEditText(source, item) && !state.textReadOnly && !state.textTruncated;
    const limit = Math.max(0, Number(state.textLimit) || 0);
    const progress = state.textLoading ? 0 : state.textLoaded ? 100 : 0;
    const versionCount = Array.isArray(state.textVersions) ? state.textVersions.length : 0;
    const versionLabel = state.textVersionsLoading ? '读取中…' : state.textVersionError ? '读取失败' : versionCount + ' 个版本';
    const encodingLabel = state.textEncoding ? String(state.textEncoding).toUpperCase() : '未提供';
    return `<section class="asset-detail-console-status-cards" aria-label="正文状态与统计">
        <article class="asset-detail-console-status-card"><header><strong>正文状态</strong><span>${escapeHtml(readState)}</span></header><div class="asset-detail-console-progress" role="presentation"><i style="width:${progress.toFixed(1)}%"></i></div><p>${escapeHtml(sourceLabel)}${limit ? ' · 读取上限 ' + escapeHtml(formatDetailTextBytes(limit)) : ''}${state.textError ? ' · ' + escapeHtml(state.textError) : state.textTruncated ? ' · 已按服务端上限截断' : ''}</p></article>
        <article class="asset-detail-console-status-card asset-detail-console-live-stats"><header><strong>正文统计</strong><span>按当前显示内容计算</span></header><div class="asset-detail-console-stat-values"><span><strong data-detail-text-stat="lines">${stats ? stats.lines.toLocaleString('zh-CN') : '—'}</strong><small>行</small></span><span><strong data-detail-text-stat="words">${stats?.words === null ? '—' : stats ? stats.words.toLocaleString('zh-CN') : '—'}</strong><small>词</small></span><span><strong data-detail-text-stat="bytes">${stats ? escapeHtml(formatDetailTextBytes(stats.bytes)) : '—'}</strong><small>UTF-8 字节</small></span></div></article>
        <article class="asset-detail-console-status-card"><header><strong>${source === 'prompt' ? '正文来源与权限' : '原文件与权限'}</strong><span>${editable ? '可编辑' : '只读'}</span></header><p>编码 ${escapeHtml(encodingLabel)} · ${state.textBom ? '含 BOM' : source === 'registry' ? '无 BOM' : 'BOM 未提供'}</p><button type="button" data-detail-text-inspector-toggle aria-expanded="${state.textInspectorOpen ? 'true' : 'false'}">${source === 'registry' ? '详情与版本：' + escapeHtml(versionLabel) : '查看详情'}</button></article>
    </section>`;
}

function updateDetailTextConsoleStats(){
    const state = detailViewerState;
    const editor = document.querySelector('[data-detail-text-editor],[data-detail-text-viewer]');
    if(!state?.open || !editor) return;
    const stats = detailTextConsoleStatistics(editor.value);
    document.querySelector('[data-detail-text-stat="lines"]')?.replaceChildren(document.createTextNode(stats.lines.toLocaleString('zh-CN')));
    document.querySelector('[data-detail-text-stat="words"]')?.replaceChildren(document.createTextNode(stats.words === null ? '—' : stats.words.toLocaleString('zh-CN')));
    document.querySelector('[data-detail-text-stat="bytes"]')?.replaceChildren(document.createTextNode(formatDetailTextBytes(stats.bytes)));
}

function scheduleDetailTextConsoleStats(){
    const state = detailViewerState;
    if(!state?.open) return;
    if(state.textStatsTimer) window.clearTimeout(state.textStatsTimer);
    state.textStatsTimer = window.setTimeout(() => {
        if(detailViewerState !== state) return;
        state.textStatsTimer = null;
        updateDetailTextConsoleStats();
    }, 160);
}

function normalizeDetailTextZoom(value){
    const parsed = Number.parseFloat(String(value ?? ''));
    if(!Number.isFinite(parsed) || parsed <= 0) return 1;
    return Math.max(.75, Math.min(2, Math.round(parsed * 20) / 20));
}

function readDetailTextStoredZoom(){
    if(typeof window.GWTextSurface?.readStoredZoom === 'function'){
        return normalizeDetailTextZoom(window.GWTextSurface.readStoredZoom(DETAIL_TEXT_ZOOM_STORAGE_KEY));
    }
    try{
        const raw = window.localStorage?.getItem?.(DETAIL_TEXT_ZOOM_STORAGE_KEY);
        return raw == null || raw === '' ? 1 : normalizeDetailTextZoom(raw);
    }catch(_){
        return 1;
    }
}

function writeDetailTextStoredZoom(value){
    const zoom = normalizeDetailTextZoom(value);
    if(typeof window.GWTextSurface?.writeStoredZoom === 'function'){
        window.GWTextSurface.writeStoredZoom(DETAIL_TEXT_ZOOM_STORAGE_KEY, zoom);
        return zoom;
    }
    try{
        window.localStorage?.setItem?.(DETAIL_TEXT_ZOOM_STORAGE_KEY, String(zoom));
    }catch(_){
        // 隐私模式或存储受限时静默降级，不中断缩放交互
    }
    return zoom;
}

function setDetailTextZoom(value){
    const state = detailViewerState;
    if(!state?.open) return;
    state.textZoom = writeDetailTextStoredZoom(value);
    const zoom = state.textZoom;
    const stage = document.querySelector('[data-detail-text-stage]');
    const grid = document.querySelector('[data-detail-text-grid]');
    const textArea = detailTextTextarea();
    const gutter = grid?.querySelector?.('[data-detail-text-gutter]');
    stage?.style.setProperty('--detail-text-zoom', String(zoom));
    const baseMetric = (element, property) => {
        if(!element) return 0;
        const key = property === 'fontSize' ? 'detailTextBaseFontSize' : 'detailTextBaseLineHeight';
        if(!element.dataset[key]){
            const measured = Number.parseFloat(getComputedStyle(element)[property]);
            if(Number.isFinite(measured) && measured > 0) element.dataset[key] = String(measured);
        }
        return Number.parseFloat(element.dataset[key] || '0');
    };
    const textStyle = textArea ? getComputedStyle(textArea) : null;
    const baseLineHeight = baseMetric(textArea, 'lineHeight');
    const lineHeight = baseLineHeight * zoom;
    if(grid && Number.isFinite(lineHeight) && lineHeight > 0) grid.dataset.detailTextLineHeight = String(lineHeight);
    if(textArea){
        textArea.style.removeProperty('width');
        textArea.style.removeProperty('height');
        textArea.style.lineHeight = lineHeight + 'px';
    }
    if(gutter){
        const gutterStyle = getComputedStyle(gutter);
        const paddingTop = Number.parseFloat(textStyle?.paddingTop || '') || 12;
        const paddingRight = Number.parseFloat(gutterStyle.paddingRight) || 8;
        const paddingBottom = Number.parseFloat(textStyle?.paddingBottom || '') || 12;
        const gutterLineHeight = baseMetric(gutter, 'lineHeight') * zoom;
        //  R3-B2：槽宽与正文列宽由 CSS 按 --detail-text-zoom 与行号位数一起算，
        // 这里不再写死 42px，否则内联样式会压过样式表，150%–200% 下多位数行号被裁掉。
        gutter.style.removeProperty('width');
        gutter.style.lineHeight = gutterLineHeight + 'px';
        gutter.style.padding = paddingTop + 'px ' + paddingRight + 'px ' + paddingBottom + 'px 0';
    }
    const label = document.querySelector('[data-detail-text-zoom="0"]');
    if(label) label.textContent = Math.round(zoom * 100) + '%';
    const slider = document.querySelector('[data-detail-text-zoom-slider]');
    if(slider) slider.value = String(zoom);
    if(textArea) syncDetailTextGutter(textArea);
}

function renderDetailDocumentPreview(source, item, type){
    const url = detailViewerUrl(source, item);
    const extension = assetFileExtension(item);
    if(type === 'pdf'){
        if(!url) return '<div class="asset-detail-document-message" role="alert">PDF 媒体地址不可用。</div>';
        return '<iframe class="asset-detail-pdf-frame" src="' + escapeAttr(url) + '" title="' + escapeAttr(item.name || 'PDF 文档预览') + '" loading="lazy"></iframe>';
    }
    if(type === 'office'){
        return '<section class="asset-detail-office-cover"><div><img src="' + escapeAttr(assetPreviewUrl(url,1280,item)) + '" alt="' + escapeAttr(item.name || 'Office 文档封面') + '"></div><article><strong>' + escapeHtml(item.name || '未命名文档') + '</strong><span>' + escapeHtml(extension.toUpperCase()) + ' · 只读预览</span><p>可使用详情顶部的按钮在本机 Office 或 LibreOffice 中打开，或导出 PDF。</p></article></section>';
    }
    if(type === 'text'){
        const selectedVersion = detailViewerState.selectedTextVersion;
        const viewingHistory = Boolean(selectedVersion);
        const historyEditing = viewingHistory && detailViewerState.textVersionEditing;
        if(viewingHistory){
            const historyContent = String(selectedVersion.content || '');
            const historyActions = historyEditing
                ? '<button type="button" data-detail-version-edit-cancel><i data-lucide="x"></i><span>取消</span></button><button class="primary" type="button" data-detail-version-edit-save><i data-lucide="save"></i><span>保存版本</span></button>'
                : '<button type="button" data-detail-version-current><i data-lucide="undo-2"></i><span>返回当前正文</span></button><button type="button" data-detail-version-edit><i data-lucide="pencil"></i><span>编辑此版本</span></button>';
            return '<section class="asset-detail-copy-shell asset-detail-console-editor-shell is-history"><header class="asset-detail-console-document-head"><div class="asset-detail-console-document-label"><span class="asset-detail-console-overline">历史正文快照</span><strong>' + escapeHtml(item.name || '未命名文档') + '</strong><span>版本 v' + Number(selectedVersion.version_number || 0) + ' · ' + escapeHtml(String(detailViewerState.textEncoding || '文本').toUpperCase()) + '</span></div><div class="asset-detail-console-version-actions">' + historyActions + '</div></header><div class="asset-detail-console-formatbar" aria-hidden="true"><span>历史版本只读查看</span></div><div class="asset-detail-text-grid" data-detail-text-grid data-detail-text-line-height="24"><pre class="asset-detail-text-gutter" data-detail-text-gutter aria-hidden="true">1</pre><textarea class="asset-detail-copy asset-detail-copy-editor" wrap="off" ' + (historyEditing ? 'data-detail-version-editor' : 'readonly') + ' aria-label="历史版本正文">' + escapeHtml(historyContent) + '</textarea></div></section>';
        }
        if(detailViewerState.textLoading){
            return '<section class="asset-detail-document-message is-loading" role="status"><i data-lucide="loader-2"></i><span>正在读取原文件正文…</span></section>';
        }
        if(detailViewerState.textError){
            return '<section class="asset-detail-document-message is-error" role="alert"><i data-lucide="circle-alert"></i><div><strong>正文读取失败</strong><span>' + escapeHtml(detailViewerState.textError) + '</span></div><button type="button" data-detail-text-retry><i data-lucide="refresh-cw"></i><span>重试</span></button></section>';
        }
        if(!detailViewerState.textLoaded){
            return '<section class="asset-detail-document-message is-loading" role="status"><i data-lucide="loader-2"></i><span>正在准备正文…</span></section>';
        }
        const text = String(detailViewerState.text || '');
        const editable = detailViewerCanEditText(source, item)
            && !detailViewerState.textReadOnly
            && !detailViewerState.textTruncated;
        const editing = Boolean(detailViewerState.textEditing && editable);
        const readLabel = detailViewerState.textTruncated
            ? '内容超过 4 MB · 截断只读'
            : detailViewerState.textReadOnly || !editable
                ? '只读预览'
                : editing ? '正在编辑原文件' : '原文件正文';
        const toolsDisabled = !editing || detailViewerState.textSaving;
        const markdownTools = '<div class="asset-detail-markdown-tools" role="toolbar" aria-label="正文格式工具"><button type="button" data-detail-markdown="bold" title="加粗" aria-label="加粗" ' + (toolsDisabled ? 'disabled' : '') + '><strong>B</strong></button><button type="button" data-detail-markdown="italic" title="斜体" aria-label="斜体" ' + (toolsDisabled ? 'disabled' : '') + '><em>I</em></button><button type="button" data-detail-markdown="heading-1" title="一级标题" ' + (toolsDisabled ? 'disabled' : '') + '>H1</button><button type="button" data-detail-markdown="heading-2" title="二级标题" ' + (toolsDisabled ? 'disabled' : '') + '>H2</button><button type="button" data-detail-markdown="list" title="列表" aria-label="插入列表" ' + (toolsDisabled ? 'disabled' : '') + '><i data-lucide="list"></i></button></div>';
        const editorTag = editing
            ? '<textarea class="asset-detail-copy asset-detail-copy-editor" data-detail-text-editor wrap="' + (detailViewerState.textWrapEnabled ? 'soft' : 'off') + '" spellcheck="false" ' + (detailViewerState.textSaving ? 'disabled' : '') + ' aria-label="正文编辑器">'
            : '<textarea class="asset-detail-copy" data-detail-text-viewer wrap="' + (detailViewerState.textWrapEnabled ? 'soft' : 'off') + '" readonly aria-label="正文预览">';
        const lineNumbers = 12;
        let initialGutter = '';
        for(let line = 1; line <= lineNumbers; line += 1) initialGutter += line + '\n';
        const matches = detailTextSearchMatches(editing ? (detailViewerState.textDraft || '') : text, detailViewerState.textSearchQuery);
        const matchLabel = matches.length
            ? String(Math.min(matches.length, Number(detailViewerState.textSearchIndex || 0) + 1)) + ' / ' + matches.length
            : '0 个匹配';
        const truncatedNotice = detailViewerState.textTruncated
            ? '<p class="asset-detail-text-notice" role="status">正文已按 ' + Number(detailViewerState.textLimit || 4194304).toLocaleString('zh-CN') + ' 字节截断；完整文件仍保留在原位置。</p>'
            : '';
        const saveErrorNotice = detailViewerState.textSaveError
            ? '<p class="asset-detail-text-save-error" role="alert">原文件未确认保存：' + escapeHtml(detailViewerState.textSaveError) + '；草稿仍保留在编辑器中。</p>'
            : '';
        const emptyNotice = text.length ? '' : '<p class="asset-detail-text-empty" role="status">正文读取成功，内容为空。</p>';
        const encodingLabel = detailViewerState.textEncoding ? escapeHtml(detailViewerState.textEncoding.toUpperCase()) : '文本';
        const toolbarCommands = '<div class="asset-detail-console-commands"><button type="button" data-detail-text-command="undo" title="撤销" aria-label="撤销" ' + (editing ? '' : 'disabled') + '><i data-lucide="undo-2"></i></button><button type="button" data-detail-text-command="redo" title="重做" aria-label="重做" ' + (editing ? '' : 'disabled') + '><i data-lucide="redo-2"></i></button><span>自动换行</span><button type="button" class="asset-detail-console-wrap ' + (detailViewerState.textWrapEnabled ? 'is-active' : '') + '" data-detail-text-wrap aria-pressed="' + (detailViewerState.textWrapEnabled ? 'true' : 'false') + '">' + (detailViewerState.textWrapEnabled ? '开启' : '关闭') + '</button></div>';
        const lowerActions = '<button type="button" data-detail-text-copy><i data-lucide="copy"></i><span>复制原文</span></button>'
            + (editing
                ? '<button type="button" data-detail-text-cancel ' + (detailViewerState.textSaving ? 'disabled' : '') + '><i data-lucide="x"></i><span>取消</span></button><button class="primary" type="button" data-detail-text-save ' + (detailViewerState.textSaving ? 'disabled' : '') + '><i data-lucide="' + (detailViewerState.textSaving ? 'loader-2' : 'save') + '"></i><span>' + (detailViewerState.textSaving ? '保存中…' : '保存正文到原文件') + '</span></button>'
                : '<button type="button" data-detail-text-edit ' + (editable ? '' : 'disabled') + ' title="' + (editable ? '编辑原文件正文' : '当前素材为只读或正文已截断') + '"><i data-lucide="pencil"></i><span>编辑正文</span></button>');
        return '<section class="asset-detail-copy-shell asset-detail-console-editor-shell ' + (editing ? 'is-editing' : '') + '" data-detail-text-stage style="--detail-text-zoom:' + Number(detailViewerState.textZoom || 1) + '">'
            + '<header class="asset-detail-console-document-head"><div class="asset-detail-console-document-label"><span class="asset-detail-console-overline">正文控制台 · ' + (source === 'prompt' ? '提示词当前内容' : '原文件为当前正文来源') + '</span><strong>' + escapeHtml(item.name || '未命名文档') + '</strong><div class="asset-detail-console-file-meta"><span>REF: ' + escapeHtml(String(detailMediaCanvasPersistId(item, source) || item.id || '未关联 ID')) + '</span><span>' + escapeHtml(extension.toUpperCase() || '文本') + '</span><span>' + encodingLabel + (detailViewerState.textBom ? ' · BOM' : '') + '</span><span class="asset-detail-console-write-state ' + (editable ? 'is-editable' : 'is-readonly') + '">' + (editing ? '编辑中' : editable ? '可编辑' : '只读') + '</span></div></div><span class="asset-detail-console-read-label">' + escapeHtml(readLabel) + '</span></header>'
            + '<div class="asset-detail-console-formatbar">' + markdownTools + toolbarCommands + '</div>'
            + '<div class="asset-detail-console-notices">' + truncatedNotice + saveErrorNotice + emptyNotice + '</div>'
            + '<div class="asset-detail-text-grid" data-detail-text-grid data-detail-text-line-height="24" data-current-line="1"><pre class="asset-detail-text-gutter" data-detail-text-gutter aria-hidden="true">' + initialGutter + '</pre>' + editorTag + escapeHtml(editing ? (detailViewerState.textDraft || '') : text) + '</textarea></div>'
            + '<div class="asset-detail-console-lower"><div class="asset-detail-console-find-row"><label class="asset-detail-console-input"><span>查找</span><input type="search" data-detail-text-search value="' + escapeAttr(detailViewerState.textSearchQuery || '') + '" placeholder="查找正文" aria-label="查找正文"></label><output data-detail-text-match-count aria-live="polite">' + matchLabel + '</output><button type="button" data-detail-text-find-prev title="上一个匹配">上一个</button><button type="button" data-detail-text-find-next title="下一个匹配">下一个</button><label class="asset-detail-console-input asset-detail-console-replace"><span>替换为</span><input type="text" data-detail-text-replace value="' + escapeAttr(detailViewerState.textReplaceValue || '') + '" placeholder="替换文本" aria-label="替换文本"></label><button type="button" data-detail-text-replace-one ' + (editing && detailViewerState.textSearchQuery ? '' : 'disabled') + '>替换</button><button type="button" data-detail-text-replace-all ' + (editing && detailViewerState.textSearchQuery ? '' : 'disabled') + '>全部替换</button></div>'
            + '<div class="asset-detail-console-control-row"><div class="asset-detail-console-scale"><label for="detailTextZoomSlider">缩放</label><button type="button" data-detail-text-zoom="-1" aria-label="缩小正文">−</button><input id="detailTextZoomSlider" type="range" data-detail-text-zoom-slider min="0.75" max="2" step="0.05" value="' + Number(detailViewerState.textZoom || 1) + '"><button type="button" data-detail-text-zoom="1" aria-label="放大正文">＋</button><button type="button" data-detail-text-zoom="0" aria-label="重置缩放">' + Math.round(Number(detailViewerState.textZoom || 1) * 100) + '%</button></div><div class="asset-detail-console-actions">' + lowerActions + '</div></div></div></section>';
    }
}

function initializeDetailTextViewer(overlay){
    const textArea = overlay.querySelector('[data-detail-text-editor],[data-detail-text-viewer],[data-detail-version-editor]');
    if(textArea){
        const sync = () => syncDetailTextGutter(textArea);
        textArea.addEventListener('scroll', sync, {passive:true});
        textArea.addEventListener('keyup', sync);
        textArea.addEventListener('click', sync);
        textArea.addEventListener('select', sync);
        sync();
    }
    setDetailTextZoom(detailViewerState.textZoom || 1);
    updateDetailTextSearchCount();
}

function adjustDetailPreviewZoom(direction){
    const overlay = document.querySelector('.asset-detail-viewer');
    if(!overlay?.querySelector('.asset-lightbox-image')) return;
    const current = Number(overlay.dataset.scale || 1);
    const next = Number(direction) === 0 ? 1 : Math.max(0.5, Math.min(6, current * (Number(direction) > 0 ? 1.25 : .8)));
    overlay.dataset.scale = String(next);
    if(next <= 1.01){ overlay.dataset.x = '0'; overlay.dataset.y = '0'; }
    applyLightboxTransform(overlay);
}

function adjustDetailTextZoomByWheel(event){
    event.preventDefault();
    if(Math.abs(Number(event.deltaY) || 0) < 1) return;
    const now = Date.now();
    if(now - previewState.detailTextWheelAt < 60) return;
    previewState.detailTextWheelAt = now;
    const step = event.deltaY < 0 ? .05 : -.05;
    setDetailTextZoom(Number(detailViewerState.textZoom || 1) + step);
}

function exitDetailTextEditFromBackquote(editor){
    if(!detailViewerState.textEditing) return;
    if(!editor || String(editor.value || '') === String(detailViewerState.text || '')){
        cancelDetailTextEdit();
        return;
    }
    saveDetailTextEdit().catch(err => setStatus(err.message || '正文保存失败'));
}

function assetAuthContext(){
    const candidates = [window];
    try {
        const topWindow = window.top;
        if(topWindow && topWindow !== window && topWindow.location.origin === window.location.origin){
            candidates.unshift(topWindow);
        }
    } catch(_) {}
    for(const candidate of candidates){
        try {
            const gate = candidate.GWAuthGate;
            const authState = candidate.HardwareDeck?.authState || {};
            const principal = authState.principal || {};
            if(typeof gate?.isAuthenticated === 'function' && gate.isAuthenticated()
                && (principal.subject || principal.user_id || principal.username)){
                return {gate, authState};
            }
        } catch(_) {}
    }
    return {gate:window.GWAuthGate, authState:window.HardwareDeck?.authState || {}};
}

function detailTruncateMiddleText(value, maxLen=34){
    const text = String(value ?? '');
    if(text.length <= maxLen) return text;
    const headLen = Math.max(8, Math.floor((maxLen - 3) * 0.45));
    const tailLen = Math.max(10, maxLen - 3 - headLen);
    return `${text.slice(0, headLen)}...${text.slice(-tailLen)}`;
}

function detailTextRequestGuard(kind, state, source, key){
    const generations = state.textRequestGenerations || (state.textRequestGenerations = {});
    const generation = generations[kind] = (Number(generations[kind]) || 0) + 1;
    return () => generations[kind] === generation && detailViewerState === state && state.open && state.source === source
        && detailViewerTextKey(source, state.items[state.index] || {}) === key;
}

function invalidateDetailTextRequest(kind, state=detailViewerState){
    const generations = state?.textRequestGenerations || (state.textRequestGenerations = {});
    generations[kind] = (Number(generations[kind]) || 0) + 1;
}

function invalidateDetailTextRequests(state=detailViewerState){
    for(const kind of ['content','versions','version','restore']) invalidateDetailTextRequest(kind, state);
}

function observeDetailTextViewerClose(overlay){
    if(typeof MutationObserver !== 'function' || !overlay?.parentElement || overlay.dataset.textCloseWatched === 'true') return;
    overlay.dataset.textCloseWatched = 'true';
    const state = detailViewerState;
    const observer = new MutationObserver(() => {
        if(document.querySelector('.asset-detail-viewer') === overlay) return;
        invalidateDetailTextRequests(state);
        observer.disconnect();
    });
    observer.observe(overlay.parentElement, {childList:true});
}

function applyRestoredDetailText(state, item, key, text){
    invalidateDetailTextRequest('content', state);
    invalidateDetailTextRequest('versions', state);
    Object.assign(state, {textReadOnly:false, textTruncated:false, selectedTextVersion:null,
        textVersionEditing:false, textEditing:false, textSaving:false});
    item.updated_at = Date.now();
    detailViewerTextCache.set(key, {text, truncated:false, expected_version:state.textExpectedVersion,
        encoding:state.textEncoding, limit:state.textLimit, read_only:false});

}

// 后置函数声明以保持既有下拉基线行号不变；文本/版本编辑态期间禁止后台水合全量重绘。
function isDetailTextEditingActive(){
    return Boolean(detailViewerState.open && (detailViewerState.textEditing || detailViewerState.textVersionEditing));
}

export { applyDetailMarkdownFormat, replaceDetailTextMatches, copyDetailText, detailTextConsoleStatistics, formatDetailTextBytes, renderDetailTextConsoleStatus, updateDetailTextConsoleStats, scheduleDetailTextConsoleStats, normalizeDetailTextZoom, readDetailTextStoredZoom, writeDetailTextStoredZoom, setDetailTextZoom, renderDetailDocumentPreview, initializeDetailTextViewer, adjustDetailPreviewZoom, adjustDetailTextZoomByWheel, exitDetailTextEditFromBackquote, assetAuthContext, detailTruncateMiddleText, detailTextRequestGuard, invalidateDetailTextRequest, invalidateDetailTextRequests, observeDetailTextViewerClose, applyRestoredDetailText, isDetailTextEditingActive };
