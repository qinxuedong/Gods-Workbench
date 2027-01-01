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

import {gwCall} from './domain-gate.js';
import {canAddRegistryAssetToCanvas, readWorkbenchAssetContext} from './registry-filters-group.js';
import {setStatus} from './registry-filters-tree.js';
import {render} from './registry-filters-virtual.js';
import {registryCanRecycle} from './registry-filters.js';
import {deleteRegistryRemoteAsset} from './registry-remote-actions.js';
import {prioritizedRegistryPreviewCall} from './registry-selection-board.js';
import {detailViewerState, registryAssets, registryBulkPanel, registryCanvasTargets, registryDetail, registryManageMode, selectedRegistryAssetId, setRegistryBulkPanel, setRegistryManageMode} from './registry-state-group.js';
import {registrySelectedIds} from './registry-state-structure.js';
import {openRegistryAssetFromGlobalSearch} from './registry-tree-rack.js';

(function registerWorkbenchAssetContextBridge() {
    const embedded = Boolean(window.parent && window.parent !== window);
    if (!embedded) {
        const entry = ['assets', readWorkbenchAssetContext, {}];
        if (window.GWContextProvider?.register) window.GWContextProvider.register(...entry);
        else (((window.GW = window.GW || {}).internal = window.GW.internal || {}).__gwContextProviderQueue = window.GW.internal.__gwContextProviderQueue || []).push(entry);
        return;
    }
    const ORIGIN = window.location.origin;
    const ASSET_CONTEXT_PUSH_THROTTLE_MS = 120;
    const GLOBAL_AGENT_KEY_MESSAGE = 'gw:global-agent-key';
    const GLOBAL_AGENT_OUTSIDE_POINTER = 'gw:global-agent-outside-pointer';
    const GLOBAL_AGENT_STATE_MESSAGE = 'gw:global-agent-state';
    const GLOBAL_AGENT_STATE_REQUEST = 'gw:global-agent-state-request';
    let globalAgentDrawerOpen = false;
    let pushTimer = 0;
    let lastPublished = '';
    let suppressClickUntil = 0;

    const postToParent = payload => {
        try {
            window.parent.postMessage(payload, ORIGIN);
        } catch (_) {}
    };
    const publishAssetContext = (force = false) => {
        const snapshot = readWorkbenchAssetContext();
        const signature = JSON.stringify(snapshot);
        if (!force && signature === lastPublished) return;
        lastPublished = signature;
        postToParent({ type: 'gw:asset-context', snapshot });
    };
    const scheduleAssetContextPublish = () => {
        if (pushTimer) return;
        pushTimer = window.setTimeout(() => {
            pushTimer = 0;
            publishAssetContext(false);
        }, ASSET_CONTEXT_PUSH_THROTTLE_MS);
    };

    // DOM 渲染变化与交互事件双触发，120ms 尾沿节流 + 签名去重，避免高频渲染造成消息风暴。
    try {
        const observeTarget = document.body || document.documentElement;
        if (observeTarget && typeof window.MutationObserver === 'function') {
            new window.MutationObserver(scheduleAssetContextPublish).observe(observeTarget, {
                childList: true,
                subtree: true,
                attributes: true,
                attributeFilter: ['class', 'hidden', 'aria-selected', 'aria-pressed', 'aria-checked', 'data-active', 'data-selected', 'value'],
            });
        }
    } catch (_) {}
    ['click', 'input', 'change', 'keyup', 'drop'].forEach(type => {
        document.addEventListener(type, scheduleAssetContextPublish, true);
    });

    // 挂在 window 捕获阶段，确保先于资产库自身的 document 捕获监听（如 Esc 关闭详情/反引号快捷键）。
    window.addEventListener('keydown', event => {
        const isF1 = event.key === 'F1' && !event.ctrlKey && !event.metaKey && !event.altKey;
        const isAltBackquote = Boolean(event.altKey) && !event.ctrlKey && !event.metaKey && !event.isComposing && event.code === 'Backquote';
        if (isF1 || isAltBackquote) {
            event.preventDefault();
            event.stopPropagation();
            if (typeof event.stopImmediatePropagation === 'function') event.stopImmediatePropagation();
            postToParent({ type: GLOBAL_AGENT_KEY_MESSAGE, action: 'toggle', key: isF1 ? 'F1' : 'Alt+Backquote' });
            return;
        }
        if (event.key === 'Escape' && globalAgentDrawerOpen) {
            event.preventDefault();
            event.stopPropagation();
            if (typeof event.stopImmediatePropagation === 'function') event.stopImmediatePropagation();
            postToParent({ type: GLOBAL_AGENT_KEY_MESSAGE, action: 'close', key: 'Escape' });
        }
    }, true);
    window.addEventListener('pointerdown', event => {
        if (!globalAgentDrawerOpen) return;
        suppressClickUntil = Date.now() + 400;
        event.preventDefault?.();
        event.stopPropagation?.();
        if (typeof event.stopImmediatePropagation === 'function') event.stopImmediatePropagation();
        postToParent({ type: GLOBAL_AGENT_OUTSIDE_POINTER });
    }, true);
    window.addEventListener('click', event => {
        if (Date.now() > suppressClickUntil) return;
        suppressClickUntil = 0;
        event.preventDefault?.();
        event.stopPropagation?.();
        if (typeof event.stopImmediatePropagation === 'function') event.stopImmediatePropagation();
    }, true);

    window.addEventListener('message', event => {
        if (!event.origin || !ORIGIN || event.origin !== ORIGIN) return;
        if (event.data?.type === 'gw:asset-context-request') {
            if (pushTimer) {
                window.clearTimeout(pushTimer);
                pushTimer = 0;
            }
            publishAssetContext(true);
        } else if (event.data?.type === GLOBAL_AGENT_STATE_MESSAGE) {
            globalAgentDrawerOpen = Boolean(event.data.open);
        }
    });
    publishAssetContext(true);
    postToParent({ type: GLOBAL_AGENT_STATE_REQUEST });
    document.addEventListener('DOMContentLoaded', () => {
        publishAssetContext(true);
        postToParent({ type: GLOBAL_AGENT_STATE_REQUEST });
    }, { once: true });

    (function registerAssetSpaceHotbox() {
        if (!window.GWSpaceHotbox?.__gwInitialized && document.head && !document.querySelector('script[data-gw-space-hotbox]')) {
            const script = document.createElement('script');
            script.src = '/static/js/modules/space-hotbox.js';
            script.async = false;
            script.dataset.gwSpaceHotbox = '1';
            document.head.appendChild(script);
        }

        const getSelectedAssetIds = (snapshot) => {
            // 批量作用集严格以勾选集 registrySelectedIds 为准，禁止混入单选高亮 .active
            if (typeof registrySelectedIds !== 'undefined' && registrySelectedIds?.size > 0) {
                return [...registrySelectedIds].map(String).filter(Boolean);
            }
            const fromSnap = Array.isArray(snapshot?.selectedAssetIds) ? snapshot.selectedAssetIds.filter(Boolean) : [];
            if (fromSnap.length) return fromSnap.map(String);
            const checked = Array.from(document.querySelectorAll(
                '[data-registry-card][aria-current="true"], [data-registry-card].selected, [data-asset-card][aria-current="true"], [data-asset-card].selected'
            )).map(el => el.dataset?.registryCard || el.dataset?.assetCard || '').filter(Boolean);
            if (checked.length) return [...new Set(checked)];
            if (typeof selectedRegistryAssetId === 'string' && selectedRegistryAssetId) {
                return [selectedRegistryAssetId];
            }
            const activeCard = document.querySelector('[data-registry-card].active, [data-asset-card].active');
            const activeId = activeCard?.dataset?.registryCard || activeCard?.dataset?.assetCard || '';
            if (activeId) return [activeId];
            const focused = document.activeElement?.closest?.('[data-registry-card], [data-asset-card]');
            const fid = focused?.dataset?.registryCard || focused?.dataset?.assetCard || '';
            return fid ? [fid] : [];
        };

        window.__gwConsumeHighlightDeepLink = function consumeHighlightDeepLink() {
            if (window.GW?.internal?.assetHighlightConsumed) return false;
            const params = new URLSearchParams(window.location.search || '');
            let deepLinkAssetId = String(params.get('highlight') || params.get('asset_id') || '').trim();
            if (!deepLinkAssetId && window.parent && window.parent !== window) {
                try {
                    const parentParams = new URL(window.parent.location.href).searchParams;
                    deepLinkAssetId = String(parentParams.get('highlight') || parentParams.get('asset_id') || '').trim();
                } catch (_) {}
            }
            if (!deepLinkAssetId) return false;
            ((window.GW = window.GW || {}).internal = window.GW.internal || {}).assetHighlightConsumed = true;
            if (typeof openRegistryAssetFromGlobalSearch === 'function') {
                void openRegistryAssetFromGlobalSearch(deepLinkAssetId);
                return true;
            }
            return false;
        };

        const findRegistryCardById = (assetId) => {
            if (!assetId || typeof document.querySelectorAll !== 'function') return null;
            const cards = document.querySelectorAll('[data-registry-card], [data-asset-card]');
            for (const card of cards) {
                if ((card.dataset?.registryCard || card.dataset?.assetCard || '') === assetId) return card;
            }
            return null;
        };

        const resolvePrimarySelectedAssetId = (ids) => {
            if (!ids.length) return '';
            if (typeof selectedRegistryAssetId === 'string' && selectedRegistryAssetId && ids.includes(selectedRegistryAssetId)) {
                return selectedRegistryAssetId;
            }
            return ids[0];
        };

        const provider = {
            isApplicable(snapshot) {
                if (typeof detailViewerState !== 'undefined' && detailViewerState?.open) return false;
                return getSelectedAssetIds(snapshot).length > 0;
            },
            describeAction(actionId, snapshot) {
                const ids = getSelectedAssetIds(snapshot);
                if (actionId === 'quick_preview') {
                    return { disabled: ids.length === 0 };
                }
                if (actionId === 'send_to_canvas') {
                    const canSend = typeof canAddRegistryAssetToCanvas === 'function' ? canAddRegistryAssetToCanvas() : true;
                    return { disabled: !canSend || ids.length === 0 };
                }
                if (actionId === 'locate_or_trash') {
                    const targetId = resolvePrimarySelectedAssetId(ids);
                    const targetItem = Array.isArray(registryAssets) ? registryAssets.find(v => v.id === targetId) : null;
                    const canTrash = !targetItem || targetItem.is_remote || (typeof registryCanRecycle === 'function' ? registryCanRecycle(targetItem) : true);
                    return {
                        label: canTrash ? '定位 / 移入回收站' : '定位选中素材（只读）',
                        danger: canTrash,
                        disabled: ids.length === 0,
                    };
                }
                return { disabled: ids.length === 0 };
            },
            execute(actionId, snapshot) {
                const ids = getSelectedAssetIds(snapshot);
                const firstId = resolvePrimarySelectedAssetId(ids);
                if (!firstId) return false;

                if (actionId === 'quick_preview') {
                    if (typeof prioritizedRegistryPreviewCall === 'function') {
                        prioritizedRegistryPreviewCall('showDetailPreview', 'registry', firstId);
                        return true;
                    }
                    window.dispatchEvent(new CustomEvent('gw:shortcut-preview', { detail: { assetId: firstId } }));
                    return true;
                }
                if (actionId === 'batch_tag') {
                    // 仅当勾选集为空时才将当前单选卡加入勾选集以打开批量栏；绝不污染用户已有的勾选集
                    if (typeof registrySelectedIds !== 'undefined' && registrySelectedIds?.size === 0 && firstId) {
                        registrySelectedIds.add(firstId);
                    }
                    const bulkTagBtn = document.querySelector('[data-registry-bulk-panel="tags"]');
                    if (bulkTagBtn && !bulkTagBtn.disabled) {
                        if (!bulkTagBtn.classList?.contains('is-active')) {
                            bulkTagBtn.click();
                        }
                        const input = document.getElementById('registryBulkTagInput');
                        input?.focus?.();
                        return true;
                    }
                    if (typeof registryBulkPanel !== 'undefined' && typeof render === 'function') {
                        setRegistryBulkPanel('tags');
                        render();
                        const input = document.getElementById('registryBulkTagInput');
                        input?.focus?.();
                        return true;
                    }
                    if (typeof setStatus === 'function') setStatus('当前视图暂不支持批量打标，请先在素材网格中选中素材。');
                    return false;
                }
                if (actionId === 'send_to_canvas') {
                    if (typeof canAddRegistryAssetToCanvas === 'function' && !canAddRegistryAssetToCanvas()) {
                        if (typeof setStatus === 'function') setStatus('当前账户没有将素材加入画布的权限');
                        return false;
                    }
                    // 对齐原生 TouchBar「加入画布」流程：打开画布批量面板并拉取目标画布列表，避免无选择入口静默空转
                    if (typeof registrySelectedIds !== 'undefined' && registrySelectedIds?.size === 0 && firstId) {
                        registrySelectedIds.add(firstId);
                    }
                    if (typeof registryManageMode !== 'undefined') ((__gw_new) => (setRegistryManageMode(__gw_new), __gw_new))(true);
                    if (typeof registryBulkPanel !== 'undefined' && typeof render === 'function') {
                        setRegistryBulkPanel('canvas');
                        render();
                        if (typeof registryCanvasTargets !== 'undefined' && Array.isArray(registryCanvasTargets) && !registryCanvasTargets.length && typeof gwCall === 'function') {
                            const loadPromise = gwCall('canvas', 'loadRegistryCanvasTargets');
                            if (loadPromise && typeof loadPromise.then === 'function') {
                                loadPromise.then(() => {
                                    if (typeof setStatus === 'function' && (!Array.isArray(registryCanvasTargets) || !registryCanvasTargets.length)) {
                                        setStatus('暂未获取到可用目标画布；素材挂接需项目上下文及后端挂接能力接入（当前暂不可用）。');
                                    }
                                }).catch((err) => {
                                    if (typeof setStatus === 'function') {
                                        const msg = err?.message ? `（${err.message}）` : '';
                                        setStatus(`当前无法加入画布：目标画布列表加载失败，素材注册表挂接能力暂未接入${msg}`);
                                    }
                                });
                            }
                        }
                        const selectEl = document.getElementById('registryCanvasTarget');
                        const titleEl = document.getElementById('registryNewCanvasTitle');
                        (selectEl && !selectEl.disabled ? selectEl : titleEl)?.focus?.();
                        return true;
                    }
                    const bulkCanvasBtn = document.querySelector('[data-registry-bulk-panel="canvas"]');
                    if (bulkCanvasBtn && !bulkCanvasBtn.disabled) {
                        if (!bulkCanvasBtn.classList?.contains('is-active')) {
                            bulkCanvasBtn.click();
                        }
                        return true;
                    }
                    if (typeof setStatus === 'function') setStatus('当前无法打开画布选择面板。');
                    return false;
                }
                if (actionId === 'send_to_agent') {
                    publishAssetContext(true);
                    if (window.parent && window.parent !== window) {
                        postToParent({ type: GLOBAL_AGENT_KEY_MESSAGE, action: 'toggle', key: 'F1', source: 'space-hotbox' });
                        return true;
                    }
                    if (window.GlobalAgentDrawer?.open) {
                        window.GlobalAgentDrawer.open({ source: 'space-hotbox', context: snapshot });
                        return true;
                    }
                    if (window.GlobalAgentDrawer?.toggle) {
                        window.GlobalAgentDrawer.toggle({ source: 'space-hotbox', context: snapshot });
                        return true;
                    }
                    return false;
                }
                if (actionId === 'locate_or_trash') {
                    const targetCard = findRegistryCardById(firstId);
                    targetCard?.scrollIntoView?.({ block: 'nearest' });
                    const targetItem = Array.isArray(registryAssets)
                        ? registryAssets.find(v => v.id === firstId) || (registryDetail?.id === firstId ? registryDetail : null)
                        : null;
                    if (targetItem) {
                        if (targetItem.is_remote && typeof deleteRegistryRemoteAsset === 'function') {
                            void deleteRegistryRemoteAsset(firstId);
                            return true;
                        }
                        if (typeof registryCanRecycle === 'function' && !registryCanRecycle(targetItem)) {
                            if (typeof setStatus === 'function') setStatus('当前素材来源为只读，已定位到对应卡片，无法移入回收站。');
                            return Boolean(targetCard);
                        }
                        if (typeof gwCall === 'function') {
                            void gwCall('recycle', 'openRegistryRecycleDialog', firstId);
                            return true;
                        }
                    }
                    if (targetCard) {
                        const cardBtn = targetCard.querySelector('[data-registry-recycle], [data-registry-delete-remote]');
                        const btnTargetId = cardBtn?.dataset?.registryRecycle || cardBtn?.dataset?.registryDeleteRemote || '';
                        if (cardBtn && btnTargetId === firstId && !cardBtn.disabled) {
                            cardBtn.click();
                            return true;
                        }
                    }
                    if (typeof setStatus === 'function') setStatus('未能定位到所选素材的可操作回收站入口。');
                    return false;
                }
                return false;
            },
        };

        const entry = ['asset', provider];
        if (window.GWSpaceHotbox?.registerScene) window.GWSpaceHotbox.registerScene(...entry);
        else { const q = (window.GW = window.GW || {}).internal || (window.GW.internal = {}); (q.spaceHotboxQueue = q.spaceHotboxQueue || []).push(entry); }

        // 资产库 iframe 独立运行时若未加载 shortcuts.js，由本桥接保证 Space 键同样进入热盒仲裁
        document.addEventListener('keydown', (event) => {
            if (window.WorkbenchShortcuts) return;
            const hotboxState = window.GWSpaceHotbox?.getState?.();
            if (event.code === 'Space' || event.key === ' ' || hotboxState === 'open' || hotboxState === 'pressing') {
                window.GWSpaceHotbox?.handleKeyDown?.(event, {
                    onShortPress: () => {
                        const ids = getSelectedAssetIds();
                        if (ids[0] && typeof prioritizedRegistryPreviewCall === 'function') {
                            prioritizedRegistryPreviewCall('showDetailPreview', 'registry', ids[0]);
                        }
                    },
                });
            }
        }, true);
    })();
})();
