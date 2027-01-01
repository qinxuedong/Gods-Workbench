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

import apiClient from '../../core/api-client.js';
import {createHttpCollectAdapter, openAssetCollectOverlay} from '../asset-collect-panel.js';
import {detailViewerVideoItem} from './detail-drawer.js';
import {gwCall} from './domain-gate.js';
import {readScriptWorkspaceAssets} from './registry-filters-board.js';
import {returnAssetManagerHome, runContentLabelJobForSelected} from './registry-filters-detail.js';
import {refreshRegistryContentLabels, rerenderRegistryContentLabelViews, submitRegistryContentLabels} from './registry-filters-filter.js';
import {canAddRegistryAssetToCanvas} from './registry-filters-group.js';
import {loadAll} from './registry-filters-list.js';
import {openVisualSearchSettings, scheduleAssetTouchbarReport, touchbarStableId} from './registry-filters-query.js';
import {activeRegistryVisibleAssets, setStatus} from './registry-filters-tree.js';
import {syncRegistryOnReveal} from './registry-filters-version.js';
import {relateSelectedRegistryAssets, render} from './registry-filters-virtual.js';
import {resetRegistryScroll} from './registry-filters.js';
import {createRegistryProject, seekDetailVideoTo} from './registry-grid-board.js';
import {alignTimeToFps, parseRegistryTagNames} from './registry-helpers.js';
import {prioritizedRegistryPreviewCall, registryActiveSelectedIds} from './registry-selection-board.js';
import {syncRegistrySelectionDom} from './registry-selection-group.js';
import {assetBoardById, captureRegistrySessionSelection, registrySessionFrameIsHidden, root} from './registry-session.js';
import {detailViewerState, registryAssets, registryContentLabelEditorAssetId, registrySelectionAnchorId, registryTagEditorAssetId, selectedRegistryAssetId, setRegistryBulkPanel, setRegistryContentLabelEditorAssetId, setRegistryDetail, setRegistryManageMode, setRegistrySelectionAnchorId, setRegistryTagEditorAssetId, setSelectedRegistryAssetId} from './registry-state-group.js';
import {activeTab, registrySelectedIds, scriptArchiveItems} from './registry-state-structure.js';
import {openRegistryAssetFromGlobalSearch} from './registry-tree-rack.js';

if(typeof document !== 'undefined' && typeof document.addEventListener === 'function'){
    document.addEventListener('keydown', event => {
        const input = event.target?.closest?.('[data-content-label-input]');
        if(!input || event.key !== 'Enter') return;
        event.preventDefault?.();
        event.stopPropagation?.();
        const assetId = input.dataset.contentLabelInput || '';
        const names = parseRegistryTagNames(input.value || '');
        void submitRegistryContentLabels(
            assetId,
            names.map(label => ({label, status: 'confirmed'})),
            {closeEditor: true, statusMessage: `已补充内容标签：${names.join('、')}`}
        );
    });
    document.addEventListener('click', event => {
        const contentLabelTrigger = event.target?.closest?.(
            '[data-content-label-editor],[data-content-label-confirm],[data-content-label-reject],[data-content-label-save],[data-content-label-refresh]'
        );
        if(!contentLabelTrigger) return;
        event.preventDefault?.();
        event.stopPropagation?.();
        if(contentLabelTrigger.hasAttribute('data-content-label-editor')){
            setRegistryContentLabelEditorAssetId(contentLabelTrigger.getAttribute('data-content-label-editor') || '');
            rerenderRegistryContentLabelViews();
            if(registryContentLabelEditorAssetId){
                requestAnimationFrame(() => document.querySelector(`[data-content-label-input="${registryContentLabelEditorAssetId}"]`)?.focus());
            }
            return;
        }
        if(contentLabelTrigger.hasAttribute('data-content-label-confirm')){
            const label = contentLabelTrigger.getAttribute('data-content-label-confirm') || '';
            const assetId = contentLabelTrigger.getAttribute('data-asset-id') || '';
            void submitRegistryContentLabels(assetId, [{label, status: 'confirmed'}], {
                statusMessage: `已确认内容标签：${label}`,
            });
            return;
        }
        if(contentLabelTrigger.hasAttribute('data-content-label-reject')){
            const label = contentLabelTrigger.getAttribute('data-content-label-reject') || '';
            const assetId = contentLabelTrigger.getAttribute('data-asset-id') || '';
            void submitRegistryContentLabels(assetId, [{label, status: 'rejected'}], {
                statusMessage: `已屏蔽内容标签：${label}`,
            });
            return;
        }
        if(contentLabelTrigger.hasAttribute('data-content-label-save')){
            const assetId = contentLabelTrigger.getAttribute('data-content-label-save') || '';
            const block = contentLabelTrigger.closest('[data-registry-content-labels]');
            const input = block?.querySelector('[data-content-label-input]')
                || [...document.querySelectorAll('[data-content-label-input]')].find(node => node.dataset.contentLabelInput === assetId);
            const names = parseRegistryTagNames(input?.value || '');
            void submitRegistryContentLabels(
                assetId,
                names.map(label => ({label, status: 'confirmed'})),
                {closeEditor: true, statusMessage: `已补充内容标签：${names.join('、')}`}
            );
            return;
        }
        if(contentLabelTrigger.hasAttribute('data-content-label-refresh')){
            const assetId = contentLabelTrigger.getAttribute('data-content-label-refresh') || '';
            void refreshRegistryContentLabels(assetId);
        }
    });
}
function handleRegistryTagClicks(event, target){
if(target.closest?.('[data-registry-bulk-close]')){ setRegistryBulkPanel(''); render(); return true; }
const registryTagSuggestion = target.closest?.('[data-registry-tag-suggestion]');
if(registryTagSuggestion){
        const input = document.getElementById('registryBulkTagInput');
        const tag = registryTagSuggestion.dataset.registryTagSuggestion || '';
        if(input && tag){ const names=parseRegistryTagNames(input.value); if(!names.includes(tag)) names.push(tag); input.value=names.join('，'); input.focus(); }
        return true;
    }
    if(target.closest?.('[data-registry-tags-save]')){
        return (async () => {
        const input = document.getElementById('registryBulkTagInput');
        await gwCall('tags', 'addRegistryAssetTags', registryActiveSelectedIds(assetBoardById(activeTab)), input?.value || '');
        return;

        })();
    }
    if(target.closest?.('[data-registry-add-to-canvas]')){
        return (async () => {
 await gwCall('canvas', 'attachSelectedRegistryAssetsToCanvas', false); return;
        })();
    }
    if(target.closest?.('[data-registry-create-canvas]')){
        return (async () => {
 await gwCall('canvas', 'attachSelectedRegistryAssetsToCanvas', true); return;
        })();
    }
    if(target.closest?.('[data-registry-relate]')){
        return (async () => {
 await relateSelectedRegistryAssets(); return;
        })();
    }
const registryTagEditor = target.closest?.('[data-registry-tag-editor]');
if(registryTagEditor){ setRegistryTagEditorAssetId(registryTagEditor.dataset.registryTagEditor || ''); render(); requestAnimationFrame(() => document.querySelector(`[data-registry-tag-input="${registryTagEditorAssetId}"]`)?.focus()); return true; }
const registryTagPreset = target.closest?.('[data-registry-tag-preset]');
if(registryTagPreset){
        const assetId = registryTagPreset.dataset.assetId || '';
        const input = [...document.querySelectorAll('[data-registry-tag-input]')].find(node => node.dataset.registryTagInput === assetId);
        const tag = registryTagPreset.dataset.registryTagPreset || '';
        if(input && tag){ const names=parseRegistryTagNames(input.value); if(!names.includes(tag)) names.push(tag); input.value=names.join('，'); input.focus(); }
        return true;
    }
const registryTagSave = target.closest?.('[data-registry-tag-save]');
    if(registryTagSave){
        return (async () => {
        const assetId = registryTagSave.dataset.registryTagSave || '';
        const input = [...document.querySelectorAll('[data-registry-tag-input]')].find(node => node.dataset.registryTagInput === assetId);
        await gwCall('tags', 'addRegistryAssetTags', [assetId], input?.value || '');
        return;

        })();
    }
const registryTagDelete = target.closest?.('[data-registry-tag-delete]');
    if(registryTagDelete){
        return (async () => {
 await gwCall('tags', 'deleteRegistryAssetTag', registryTagDelete.dataset.assetId || '', registryTagDelete.dataset.registryTagDelete || ''); return;
        })();
    }
const registryRelatedOpen = target.closest?.('[data-registry-related-open]');
    if(registryRelatedOpen){
        return (async () => {
 await prioritizedRegistryPreviewCall('openRegistryRelatedAsset', registryRelatedOpen.dataset.registryRelatedOpen || ''); return;
        })();
    }
const registryRelationDelete = target.closest?.('[data-registry-relation-delete]');
    if(registryRelationDelete){
        return (async () => {
 await gwCall('preview', 'removeRegistryAssetRelation', registryRelationDelete.dataset.assetId || '', registryRelationDelete.dataset.registryRelationDelete || ''); return;
        })();
    }
    return false;
}
function handleRegistryVideoClicks(event, target){
const videoJump = target.closest?.('[data-video-jump-sec]');
if(videoJump){
        event.stopPropagation();
        const segmentPanel = videoJump.closest?.('.asset-video-segments-panel');
        if(segmentPanel){
            segmentPanel.querySelectorAll('.asset-video-segment-chip[aria-current="location"]').forEach(current => {
                current.classList.remove('is-current');
                current.removeAttribute('aria-current');
            });
            videoJump.classList.add('is-current');
            videoJump.setAttribute('aria-current','location');
            segmentPanel.hidden = true;
            segmentPanel.classList.remove('is-open');
            segmentPanel.setAttribute('aria-hidden','true');
            segmentPanel.closest?.('.asset-video-detail')?.querySelector?.('[data-video-segments-toggle]')?.setAttribute('aria-expanded','false');
        }
        const rawSec = parseFloat(videoJump.dataset.videoJumpSec);
        const fps = parseFloat(videoJump.dataset.videoFrameRate || '') || 0;
        const assetId = videoJump.dataset.videoAssetId || selectedRegistryAssetId;
        const currentItem = detailViewerVideoItem();
        const effectiveFps = fps || Number(currentItem?.frame_rate || currentItem?.metadata?.frame_rate || 0);
        const sec = alignTimeToFps(rawSec, effectiveFps);
        if(Number.isFinite(sec)){
            if(detailViewerState.open){
                seekDetailVideoTo(sec, { play: true, fps: effectiveFps });
            } else if(assetId){
                gwCall('preview', 'showDetailPreview', 'registry', assetId, { startTime: sec, fps: effectiveFps });
            }
        }
        return true;
    }
const registryCard = target.closest?.('[data-registry-card]');
if(registryCard){
        registryCard.focus?.({preventScroll:true});
        const id = registryCard.dataset.registryCard || '';
        const visible = activeRegistryVisibleAssets();
        if(event.shiftKey){
            const anchorId = registrySelectionAnchorId || selectedRegistryAssetId || id;
            const anchorIndex = Math.max(0, visible.findIndex(item => item.id === anchorId));
            const targetIndex = Math.max(0, visible.findIndex(item => item.id === id));
            if(!(event.ctrlKey || event.metaKey)){ registrySelectedIds.clear(); captureRegistrySessionSelection({force:true}); }
            visible.slice(Math.min(anchorIndex,targetIndex), Math.max(anchorIndex,targetIndex) + 1).forEach(item => registrySelectedIds.add(item.id));
            setRegistrySelectionAnchorId(anchorId);
            setSelectedRegistryAssetId(id);
            setRegistryDetail(registryAssets.find(item => item.id === id) || null);
            setRegistryManageMode(true);
            syncRegistrySelectionDom();
        } else if(event.ctrlKey || event.metaKey){
            if(!registrySelectedIds.size && selectedRegistryAssetId && selectedRegistryAssetId !== id) registrySelectedIds.add(selectedRegistryAssetId);
            if(registrySelectedIds.has(id)) registrySelectedIds.delete(id); else registrySelectedIds.add(id);
            setRegistrySelectionAnchorId(id);
            setSelectedRegistryAssetId(id);
            setRegistryDetail(registryAssets.find(item => item.id === id) || null);
            setRegistryManageMode(registrySelectedIds.size > 0);
            syncRegistrySelectionDom();
        } else {
            registrySelectedIds.clear();
            captureRegistrySessionSelection({force:true});
            setRegistrySelectionAnchorId(id);
            setRegistryManageMode(false);
            setSelectedRegistryAssetId(id);
            setRegistryDetail(registryAssets.find(item => item.id === id) || null);
            syncRegistrySelectionDom();
        }
        return true;
    }
const registryPreview = target.closest?.('[data-registry-preview]');
if(registryPreview){ prioritizedRegistryPreviewCall('showDetailPreview', 'registry',registryPreview.dataset.registryPreview||'');return true; }
    if(target.closest?.('[data-project-create]')){
        return (async () => {
 await createRegistryProject();return;
        })();
    }
    return false;
}
root.addEventListener('click', async event => {
    if(event.target.closest?.('[data-open-visual-search-settings]')){ openVisualSearchSettings(); return; }
    if(event.target.closest?.('[data-registry-bulk-content-labels]')){ void runContentLabelJobForSelected(); return; }
    if(event.target.closest?.('[data-refresh-assets]')){ resetRegistryScroll(); loadAll().catch(err => setStatus(err.message || '刷新资产失败')); return; }
    if(event.target.closest?.('[data-asset-collect-open]')){
        const trigger = event.target.closest('[data-asset-collect-open]');
        try {
            const pair = await apiClient.fetch('/api/asset-collect/pair', {method:'POST'});
            if(!pair.ok) throw new Error('无法连接本机收集服务');
            let {pair_token} = await pair.json();
            let pairExpires = Date.now() + 50 * 60 * 1000;
            const adapter = createHttpCollectAdapter(async (...args) => {
                if(Date.now() >= pairExpires){
                    const renewed = await apiClient.fetch('/api/asset-collect/pair', {method:'POST'});
                    if(!renewed.ok) throw new Error('配对已失效，请重新登录');
                    pair_token = (await renewed.json()).pair_token;
                    pairExpires = Date.now() + 50 * 60 * 1000;
                }
                const [url, request = {}] = args;
                if(request.body instanceof FormData) request.body.set('pair_token', pair_token);
                else if(typeof request.body === 'string'){
                    const payload = JSON.parse(request.body);
                    payload.pair_token = pair_token;
                    request.body = JSON.stringify(payload);
                }
                request.headers = {...request.headers, 'X-Collect-Token':pair_token};
                args = [url, request];
                const response = await apiClient.fetch(...args);
                if(response.ok){
                    if(String(url).includes('/asset-collect/jobs/')){
                        const body = await response.json();
                        if(body.status === 'failed' && body.message) body.error_code = body.message;
                        return {ok:true, json:async () => body};
                    }
                    return response;
                }
                const body = await response.json().catch(() => ({}));
                const detail = body.detail || {};
                return {ok:false, status:response.status, json:async () => ({error_code:detail.code, message:detail.message})};
            });
            openAssetCollectOverlay(trigger, {adapter, pairToken:pair_token});
        } catch(error) {
            window.alert(error?.message || '无法连接本机收集服务');
        }
        return;
    }
    const create = event.target.closest?.('[data-script-create]');
    if(create){ gwCall('preview', 'openEpisodePipelineFromAsset', {projectId:localStorage.getItem('workspace_project_id') || ''}); return; }
    const open = event.target.closest?.('[data-script-open]');
    const copy = event.target.closest?.('[data-script-copy]');
    if(!open && !copy) return;
    const item = (scriptArchiveItems.length ? scriptArchiveItems : readScriptWorkspaceAssets()).find(value => String(value.id || '') === String((open || copy).dataset.scriptOpen || (open || copy).dataset.scriptCopy || ''));
    if(!item) return;
    if(open){ gwCall('preview', 'openEpisodePipelineFromAsset', item); return; }
    navigator.clipboard?.writeText(String(item.content || '')).then(() => setStatus('剧本正文已复制')).catch(() => setStatus('复制失败，请检查剪贴板权限'));
});
window.addEventListener('message', event => {
    if(event.origin && event.origin !== location.origin) return;
    if(event.data?.type === 'gw-touchbar-action'){
        if(event.origin !== location.origin || event.source !== window.parent || event.data.version !== 1) return;
        if(event.data.action_id === 'asset.open-detail' && selectedRegistryAssetId){
            prioritizedRegistryPreviewCall('openRegistryAsset', selectedRegistryAssetId).catch(err => setStatus(err.message || '打开素材失败'));
            return;
        }
        if(event.data.action_id === 'asset.add-to-canvas' && selectedRegistryAssetId){
            if(!canAddRegistryAssetToCanvas()){
                setStatus('当前账户没有将素材加入画布的权限');
                return;
            }
            registrySelectedIds.add(selectedRegistryAssetId);
            setRegistryManageMode(true);
            setRegistryBulkPanel('canvas');
            render();
        }
        return;
    }
    if(event.data?.type === 'gw-touchbar-request'){
        if(event.origin !== location.origin || event.source !== window.parent || event.data.version !== 1) return;
        // The shell may have missed the initial capability while this iframe
        // was inactive. Report the current, sanitized context as a handshake.
        scheduleAssetTouchbarReport();
        return;
    }
    if(event.data?.type === 'studio-theme') window.StudioTheme?.apply?.(event.data.theme);
    if(event.data?.type === 'asset-return-home') returnAssetManagerHome();
    if(event.data?.type === 'asset-global-search'){
        const assetId = touchbarStableId(event.data.asset_id);
        if(event.origin !== location.origin || event.source !== window.parent || !assetId) return;
        if(registrySessionFrameIsHidden()) return;

        const rawStart = event.data.start_sec;
        const startSec = rawStart == null || rawStart === '' ? null : Number(rawStart);
        openRegistryAssetFromGlobalSearch(assetId, Number.isFinite(startSec) ? Math.max(0, startSec) : null)
            .catch(err => setStatus(err.message || '打开素材失败'));
    }
    if(event.data?.type === 'asset-refresh'){
        resetRegistryScroll();
        loadAll().catch(err => setStatus(err.message || '刷新资产失败'));
    }
    if(event.data?.type === 'asset-sync'){
        // 切回页签=轻量增量同步；新素材自动插入但不动已加载内容（全量刷新语义保留在 asset-refresh）
        syncRegistryOnReveal().catch(err => setStatus(err.message || '增量同步资产失败'));
    }

    // 抽屉渲染、清单合同、首屏不请求策略均保持原样，只搬家入口。
    if(event.data?.type === 'gw-shell-governance-open'){
        if(event.origin !== location.origin || event.source !== window.parent || event.data.version !== 1) return;
        let trigger = null;
        try { trigger = event.data.trigger || window.parent.document?.querySelector('[data-vault-shell-governance]') || null; }
        catch (_) { trigger = null; }
        void gwCall('governance', 'openGovernanceDrawer', trigger);
    }
});

export { handleRegistryTagClicks, handleRegistryVideoClicks };
