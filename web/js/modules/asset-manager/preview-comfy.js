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

import { ASSET_WORKFLOW_IMPORT_STORAGE_KEY, ASSET_WORKFLOW_IMPORT_TTL_MS, comfyDialogDocuments, comfyDialogTriggers, comfyImageGenerationByAssetId } from './preview-state.js';
import { assetAuthContext } from './preview-document-render.js';
import { assetAuthPrincipalKey } from './preview-inspector-actions.js';
import { escapeAttr, escapeHtml, root, setStatus } from '../asset-manager.js';

function comfyDialogHostWindow(){
    try {
        const topWindow = window.top;
        if(topWindow && topWindow !== window && topWindow.location.origin === window.location.origin && topWindow.document?.body){
            return topWindow;
        }
    } catch(_) {}
    return window;
}

function markComfyAssetDialog(overlay, hostWindow, {surface, content, close, trigger}={}){
    if(!overlay || !surface) return;
    const attributes = {
        'data-floating-surface': surface,
        'data-floating-kind': 'modal',
        'data-floating-content': content,
        'data-floating-dismiss': 'outside',
        'data-floating-escape': 'close-only',
    };
    if(typeof trigger === 'string' && trigger) attributes['data-floating-trigger'] = trigger;
    Object.entries(attributes).forEach(([name, value]) => overlay.setAttribute(name, String(value)));
    if(trigger && typeof trigger === 'object') comfyDialogTriggers.set(overlay, trigger);
    hostWindow.FloatingDismissal?.mark?.(overlay, {surface, kind:'modal', content, close, trigger});
}

function bindComfyDialogDocument(targetDocument, hostWindow){
    if(!targetDocument || comfyDialogDocuments.has(targetDocument)) return;
    comfyDialogDocuments.add(targetDocument);
    const clickHandler = handleComfyAssetDialogClick;
    const keydownHandler = hostWindow?.FloatingDismissal?.scan ? null : event => {
        const overlay = [...targetDocument.querySelectorAll('.hw-modal-backdrop.open')]
            .reverse()
            .find(node => String(node.dataset.floatingSurface || '').startsWith('comfy-'));
        if(!overlay) return;
        if(event.key === 'Escape'){
            event.preventDefault();
            closeComfyAssetDialog(overlay);
            return;
        }
        if(event.key !== 'Tab') return;
        const dialog = overlay.querySelector('[role="dialog"], [role="alertdialog"]');
        const focusable = [...(dialog?.querySelectorAll('a[href],button:not([disabled]),input:not([disabled]),select:not([disabled]),textarea:not([disabled]),[tabindex]:not([tabindex="-1"])') || [])];
        if(!focusable.length){
            event.preventDefault();
            dialog?.focus?.({preventScroll:true});
            return;
        }
        const active = targetDocument.activeElement;
        const index = focusable.indexOf(active);
        if(event.shiftKey && (index <= 0 || !dialog.contains(active))){
            event.preventDefault();
            focusable[focusable.length - 1].focus({preventScroll:true});
        } else if(!event.shiftKey && (index < 0 || index === focusable.length - 1)){
            event.preventDefault();
            focusable[0].focus({preventScroll:true});
        }
    };
    targetDocument.addEventListener('click', clickHandler);
    if(keydownHandler) targetDocument.addEventListener('keydown', keydownHandler);
    const cleanup = () => {
        targetDocument.removeEventListener('click', clickHandler);
        if(keydownHandler) targetDocument.removeEventListener('keydown', keydownHandler);
        comfyDialogDocuments.delete(targetDocument);
    };
    window.addEventListener('pagehide', cleanup, {once:true});
}

function comfyGeneration(item={}, type='image'){
    if(type !== 'image') return null;
    const generation = item?.metadata?.generation;
    const marker = generation?.comfyui;
    if(!generation || !marker || typeof marker !== 'object') return null;
    if(!marker.source && !marker.has_workflow && !marker.has_prompt_graph) return null;
    return generation;
}

function renderComfyAssetActions(item={}, type='image'){
    const generation = comfyGeneration(item, type);
    const assetId = String(item?.id || item?.asset_id || '').trim();
    if(!generation || !assetId) return '';
    comfyImageGenerationByAssetId.set(assetId, generation);
    while(comfyImageGenerationByAssetId.size > 20){
        comfyImageGenerationByAssetId.delete(comfyImageGenerationByAssetId.keys().next().value);
    }
    return `<div class="asset-detail-comfy-actions" role="group" aria-label="ComfyUI 生成信息">
        <button class="hw-btn" type="button" data-comfy-prompt-open="${escapeAttr(assetId)}"><i data-lucide="text-search"></i><span>提示词</span></button>
        <button class="hw-btn" type="button" data-comfy-workflow-open="${escapeAttr(assetId)}"><i data-lucide="workflow"></i><span>工作流</span></button>
    </div>`;
}

function closeComfyAssetDialog(overlay){
    if(!overlay) return;
    let hostWindow = window;
    try { hostWindow = overlay.ownerDocument?.defaultView || (overlay.ownerDocument === document ? window : null); }
    catch(_) { hostWindow = null; }
    const closed = hostWindow?.FloatingDismissal?.closeSurface?.(overlay);
    if(!closed){
        overlay.remove();
        comfyDialogTriggers.get(overlay)?.focus?.({preventScroll:true});
    }
}

function openComfyPromptDialog(trigger, assetId){
    const generation = comfyImageGenerationByAssetId.get(String(assetId || ''));
    if(!generation) return;
    const prompt = String(generation.prompt || '');
    const negative = String(generation.negative_prompt || '');
    const hasPrompt = Boolean(prompt || negative);
    const hostWindow = comfyDialogHostWindow();
    const hostDocument = hostWindow.document || document;
    const overlay = hostDocument.createElement('div');
    overlay.className = 'hw-modal-backdrop open';
    overlay.style.zIndex = '2147483647';
    overlay.dataset.comfyAssetId = String(assetId || '');
    overlay.innerHTML = `<section class="hw-modal-dialog" data-floating-content role="dialog" aria-modal="true" aria-labelledby="comfyPromptDialogTitle" tabindex="-1" style="width:min(680px,calc(100vw - 24px));padding:20px;color:#e2e8f0;">
        <header style="margin-bottom:16px;"><h2 id="comfyPromptDialogTitle" class="gw-type-title-sm" style="margin:0;">生成提示词</h2></header>
        ${generation.truncated ? '<p class="gw-type-label-md" role="status">已保存的提示词可能被截断，内容不完整。</p>' : ''}
        ${prompt ? `<section style="margin:12px 0;"><strong class="gw-type-label-md">正向提示词</strong><pre style="max-height:32vh;overflow:auto;white-space:pre-wrap;overflow-wrap:anywhere;margin:8px 0;padding:12px;background:rgba(0,0,0,.3);">${escapeHtml(prompt)}</pre></section>` : ''}
        ${negative ? `<section style="margin:12px 0;"><strong class="gw-type-label-md">反向提示词</strong><pre style="max-height:24vh;overflow:auto;white-space:pre-wrap;overflow-wrap:anywhere;margin:8px 0;padding:12px;background:rgba(0,0,0,.3);">${escapeHtml(negative)}</pre></section>` : ''}
        ${hasPrompt ? '' : '<p class="gw-type-body-md">未提取到可用提示词。</p>'}
        <footer style="display:flex;justify-content:flex-end;gap:8px;margin-top:16px;"><button class="hw-btn" type="button" data-comfy-dialog-close>关闭</button><button class="hw-btn hw-btn-gold" type="button" data-comfy-prompt-copy ${hasPrompt ? '' : 'disabled'}><i data-lucide="copy"></i><span>复制提示词</span></button></footer>
    </section>`;
    hostDocument.body.appendChild(overlay);
    markComfyAssetDialog(overlay, hostWindow, {surface:'comfy-prompt-dialog', content:'[role="dialog"]', close:() => overlay.remove(), trigger});
    bindComfyDialogDocument(hostDocument, hostWindow);
    hostWindow.FloatingDismissal?.scan?.(overlay);
    hostWindow.lucide?.createIcons?.({root:overlay});
    overlay.querySelector('[role="dialog"]')?.focus?.({preventScroll:true});
}

function copyComfyPromptText(text){
    const hostWindow = comfyDialogHostWindow();
    const hostDocument = hostWindow.document || document;
    const clipboards = [...new Set([hostWindow.navigator?.clipboard, window.navigator?.clipboard])];
    let clipboardIndex = 0;
    const tryClipboard = () => {
        while(clipboardIndex < clipboards.length){
            const clipboard = clipboards[clipboardIndex++];
            if(typeof clipboard?.writeText !== 'function') continue;
            try { return Promise.resolve(clipboard.writeText(text)).catch(tryClipboard); }
            catch(_) {}
        }
        const input = hostDocument.createElement('textarea');
        input.value = text;
        input.setAttribute('readonly', '');
        input.style.position = 'fixed';
        input.style.left = '-9999px';
        input.style.opacity = '0';
        hostDocument.body.appendChild(input);
        input.focus?.();
        input.select?.();
        let copied = false;
        try { copied = hostDocument.execCommand('copy'); }
        catch(_) {}
        input.remove();
        return copied ? Promise.resolve() : Promise.reject(new Error('剪贴板不可用'));
    };
    return tryClipboard();
}

function createAssetWorkflowImportNonce(){
    const cryptoApi = window.crypto;
    if(cryptoApi?.randomUUID) return cryptoApi.randomUUID();
    if(!cryptoApi?.getRandomValues) return '';
    const bytes = new Uint8Array(24);
    cryptoApi.getRandomValues(bytes);
    return [...bytes].map(value => value.toString(16).padStart(2, '0')).join('');
}

function openComfyWorkflowConfirm(trigger, assetId){
    const generation = comfyImageGenerationByAssetId.get(String(assetId || ''));
    if(!generation) return;
    if(generation.comfyui?.has_workflow !== true){
        setStatus('该图像未包含可恢复的完整工作流');
        return;
    }
    const authContext = assetAuthContext();
    const principalKey = assetAuthPrincipalKey();
    if(!authContext.gate?.isAuthenticated() || !principalKey){
        setStatus('请先登录后再加载工作流');
        return;
    }
    const hostWindow = comfyDialogHostWindow();
    const hostDocument = hostWindow.document || document;
    const overlay = hostDocument.createElement('div');
    overlay.className = 'hw-modal-backdrop open';
    overlay.style.zIndex = '2147483647';
    overlay.innerHTML = `<section class="hw-modal-dialog" data-floating-content role="alertdialog" aria-modal="true" aria-labelledby="comfyWorkflowConfirmTitle" tabindex="-1" style="width:min(460px,calc(100vw - 24px));padding:20px;color:#e2e8f0;">
        <header style="display:flex;align-items:center;justify-content:space-between;gap:16px;margin-bottom:16px;"><h2 id="comfyWorkflowConfirmTitle" class="gw-type-title-sm" style="margin:0;">是否加载工作流？</h2><button class="hw-btn hw-btn-icon" type="button" data-comfy-dialog-close aria-label="关闭"><i data-lucide="x"></i></button></header>
        <p class="gw-type-body-md">确认后会从原始图像读取内嵌工作流，并在工作流工作台新建一份可编辑工作流。</p>
        <footer style="display:flex;justify-content:flex-end;gap:8px;margin-top:20px;"><button class="hw-btn" type="button" data-comfy-dialog-close>取消</button><button class="hw-btn hw-btn-gold" type="button" data-comfy-workflow-confirm="${escapeAttr(assetId)}">加载工作流</button></footer>
    </section>`;
    hostDocument.body.appendChild(overlay);
    markComfyAssetDialog(overlay, hostWindow, {surface:'comfy-workflow-confirm', content:'[role="alertdialog"]', close:() => overlay.remove(), trigger});
    bindComfyDialogDocument(hostDocument, hostWindow);
    hostWindow.FloatingDismissal?.scan?.(overlay);
    hostWindow.lucide?.createIcons?.({root:overlay});
    overlay.querySelector('[role="alertdialog"]')?.focus?.({preventScroll:true});
}

function beginComfyWorkflowImport(trigger, assetId, overlay){
    const principalKey = assetAuthPrincipalKey();
    if(!assetAuthContext().gate?.isAuthenticated() || !principalKey){
        setStatus('登录状态已变化，请重新登录后再试');
        closeComfyAssetDialog(overlay);
        return;
    }
    const nonce = createAssetWorkflowImportNonce();
    if(!nonce){
        setStatus('当前环境无法安全创建一次性导入凭据');
        closeComfyAssetDialog(overlay);
        return;
    }
    const pending = {nonce, asset_id:String(assetId), principal_key:principalKey, expires_at:Date.now() + ASSET_WORKFLOW_IMPORT_TTL_MS};
    try {
        window.sessionStorage.setItem(ASSET_WORKFLOW_IMPORT_STORAGE_KEY, JSON.stringify(pending));
    } catch(_) {
        setStatus('浏览器会话存储不可用，无法安全跳转');
        closeComfyAssetDialog(overlay);
        return;
    }
    const url = new URL('/static/pages/workflow.html', window.location.origin);
    url.searchParams.set('import_asset_id', pending.asset_id);
    url.searchParams.set('import_nonce', nonce);
    closeComfyAssetDialog(overlay);
    try {
        if(window.top && window.top !== window) window.top.location.href = url.href;
        else window.location.href = url.href;
    } catch(_) {
        try { window.location.href = url.href; }
        catch(error){
            try { window.sessionStorage.removeItem(ASSET_WORKFLOW_IMPORT_STORAGE_KEY); } catch(_) {}
            setStatus(error?.message || '无法打开工作流工作台');
        }
    }
}

function handleComfyAssetDialogClick(event){
    const backdrop = event.target?.closest?.('.hw-modal-backdrop');
    if(backdrop && event.target === backdrop && String(backdrop.dataset.floatingSurface || '').startsWith('comfy-')){
        event.preventDefault();
        closeComfyAssetDialog(backdrop);
        return;
    }
    const closeButton = event.target?.closest?.('[data-comfy-dialog-close]');
    if(closeButton){
        event.preventDefault();
        closeComfyAssetDialog(closeButton.closest('.hw-modal-backdrop'));
        return;
    }
    const promptButton = event.target?.closest?.('[data-comfy-prompt-open]');
    if(promptButton){
        event.preventDefault();
        openComfyPromptDialog(promptButton, promptButton.dataset.comfyPromptOpen);
        return;
    }
    const workflowButton = event.target?.closest?.('[data-comfy-workflow-open]');
    if(workflowButton){
        event.preventDefault();
        openComfyWorkflowConfirm(workflowButton, workflowButton.dataset.comfyWorkflowOpen);
        return;
    }
    const confirmButton = event.target?.closest?.('[data-comfy-workflow-confirm]');
    if(confirmButton){
        event.preventDefault();
        beginComfyWorkflowImport(confirmButton, confirmButton.dataset.comfyWorkflowConfirm, confirmButton.closest('.hw-modal-backdrop'));
        return;
    }
    const copyButton = event.target?.closest?.('[data-comfy-prompt-copy]');
    if(copyButton){
        event.preventDefault();
        const dialog = copyButton.closest('.hw-modal-backdrop');
        const assetId = dialog?.dataset?.comfyAssetId;
        const generation = comfyImageGenerationByAssetId.get(String(assetId || ''));
        const text = [generation?.prompt, generation?.negative_prompt].filter(Boolean).join('\n\n');
        const label = copyButton.querySelector('span');
        if(!text){
            if(label) label.textContent = '没有可复制的提示词';
            return;
        }
        copyButton.disabled = true;
        if(label) label.textContent = '正在复制…';
        copyComfyPromptText(text).then(() => {
            if(label) label.textContent = '已复制';
            setStatus('提示词已复制');
        }).catch(() => {
            if(label) label.textContent = '复制失败';
            setStatus('复制失败，请检查浏览器剪贴板权限');
        }).finally(() => { copyButton.disabled = false; });
        return;
    }
}

export { comfyDialogHostWindow, markComfyAssetDialog, bindComfyDialogDocument, comfyGeneration, renderComfyAssetActions, closeComfyAssetDialog, openComfyPromptDialog, copyComfyPromptText, createAssetWorkflowImportNonce, openComfyWorkflowConfirm, beginComfyWorkflowImport, handleComfyAssetDialogClick };
