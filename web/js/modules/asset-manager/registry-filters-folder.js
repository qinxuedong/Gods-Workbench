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

import {formatDate} from './formatters.js';
import {REGISTRY_OVERVIEW_STAT_GAP, REGISTRY_OVERVIEW_STAT_GAP_COUNT, REGISTRY_PAGE_SIZE} from './registry-constants.js';
import {normalizeRegistryContentLabels, registryProjectAssetCount} from './registry-filters-group.js';
import {escapeAttr, escapeHtml, registryContentLabelBusyAssets, registryContentLabelConflictByAsset, registryPendingNewItems, registryProjectAssetCounts} from './registry-helpers.js';
import {root} from './registry-session.js';
import {registryAssets, registryContentLabelEditorAssetId, registryFocusIndex, registryPageLoading, registryProjectFilterId, setRegistryAssets, setRegistryFocusIndex} from './registry-state-group.js';
import {projects, registryAssetStructures, registryBootstrapGeneration, registryBootstrapSettled, registryBootstrapSettledGeneration, registryExpandedStacks, registryFacets, registryGroupSimilar, registryPageHasMore, registryPendingNewIds, registryPendingVanishedIds, registryPrefetchTimer, registryPrefetchTimerIdle, registryProjectCountsStale, registryProjectFacetExpanded, setRegistryBootstrapGeneration, setRegistryBootstrapSettled, setRegistryBootstrapSettledGeneration, setRegistryPrefetchTimer, setRegistryPrefetchTimerIdle} from './registry-state-structure.js';
import {registryCardSize, registryDynamicPageSizeMemo} from './registry-state.js';

function registryVisibleViewportHeight(area){
    const viewportHeight = Math.max(1, Number(window.innerHeight) || 768);
    if(!area || typeof area.getBoundingClientRect !== 'function') return viewportHeight;
    const rect = area.getBoundingClientRect() || {};
    const top = Math.max(0, Math.min(Number(rect.top) || 0, viewportHeight));
    const bottom = Math.min(viewportHeight, Number(rect.bottom) || 0);
    const visible = bottom - top;
    // 页面滚动后容器顶边跑到窗口上方，可见高度自然退化成整屏高度，不会越过窗口。
    if(visible >= registryCardSize) return visible;
    // 内容还没撑开时容器只有内边距，此时按「容器顶边到窗口底边」估——与撑开后的可见高度同值，
    // 首屏与后续页因此不会在 120/100 之间跳变。
    return Math.max(1, viewportHeight - top);
}
function registryReachedLoadMoreBoundary(scrollRoot, lead){
    if(!scrollRoot) return false;
    const viewportHeight = Math.max(1, Number(window.innerHeight) || 768);
    const selfScrollable = Number(scrollRoot.scrollHeight) - Number(scrollRoot.clientHeight) > 8;
    if(selfScrollable){
        return scrollRoot.scrollTop + scrollRoot.clientHeight >= scrollRoot.scrollHeight - lead;
    }
    const sentinel = scrollRoot.querySelector?.('.registry-infinite-sentinel');
    if(!sentinel || typeof sentinel.getBoundingClientRect !== 'function') return false;
    return Number(sentinel.getBoundingClientRect().top) - lead <= viewportHeight;
}
function registryRecentProjects(){
    return [...projects]
        .sort((a, b) => {
            const timeA = new Date(a.updated_at || a.created_at || a.start_at || 0).getTime();
            const timeB = new Date(b.updated_at || b.created_at || b.start_at || 0).getTime();
            return timeB - timeA;
        })
        .slice(0, 5);
}
function registrySourceBoards(){

    return [];
}
function registryOwningStructures(assetIds=[]){
    const ids = [...new Set((assetIds || []).map(value => String(value || '').trim()).filter(Boolean))];
    if(ids.length < 2) return {version:null, group:null};
    const pick = (type) => [...registryAssetStructures.values()]
        .filter(structure => structure.structure_type === type && Array.isArray(structure.members) && structure.members.length >= 2)
        .find(structure => {
            const memberIds = new Set(structure.members.map(member => String(member.asset_id || '').trim()));
            return ids.every(id => memberIds.has(id));
        }) || null;
    return {version:pick('version'), group:pick('group')};
}
function registrySourceLabel(item={}, board=null){
    const sourceId = String(item.storage_root_id || '');
    const boardSource = (board?.sources || []).find(source => source.id === sourceId);
    const facet = (registryFacets.roots || []).find(source => String(source.id || '') === sourceId);
    return boardSource?.name || item.storage_root_name || facet?.name || '自动归档';
}
function registrySourceNames(item={}){
    const names = Array.isArray(item.source_names) ? item.source_names.map(String).filter(Boolean) : [];
    return names.length ? [...new Set(names)] : [item.storage_root_name || '统一资产'];
}
function registryModifiedTime(item={}){
    const raw = item.modified_at || item.lastModified || 0;
    if(typeof raw === 'number') return Number.isFinite(raw) ? raw : 0;
    const parsed = Date.parse(String(raw || ''));
    return Number.isFinite(parsed) ? parsed : 0;
}
function registryKindIcon(kind=''){
    return ({image:'image',video:'video',audio:'audio-lines',document:'file-text',workflow:'workflow',font:'type',model:'box',lut:'palette'})[String(kind || '').toLowerCase()] || 'file';
}
function registryHasMoreAssets(){
    return registryPageHasMore;
}
function isRegistryAbortError(error){
    return error?.name === 'AbortError' || String(error?.message || '').toLowerCase().includes('aborted');
}
function cancelRegistryPrefetchTimer(){
    // 取消未触发的空闲预取；进行中的请求由新鲜度检查与 loadMore 共享等待兜底，无需强行中断。
    if(!registryPrefetchTimer) return;
    if(registryPrefetchTimerIdle && typeof cancelIdleCallback === 'function') cancelIdleCallback(registryPrefetchTimer);
    else clearTimeout(registryPrefetchTimer);
    setRegistryPrefetchTimer(0);
    setRegistryPrefetchTimerIdle(false);
}
function registryPendingFreshCount(){
    return (registryPendingNewIds ? registryPendingNewIds.size : 0) + (registryPendingVanishedIds ? registryPendingVanishedIds.size : 0);
}
function registryPendingFreshNoticeText(){
    const fresh = registryPendingNewIds ? registryPendingNewIds.size : 0;
    const gone = registryPendingVanishedIds ? registryPendingVanishedIds.size : 0;
    if(fresh && gone) return `有 ${fresh} 个新素材、${gone} 个素材不可见，点击刷新网格`;
    if(fresh) return `有 ${fresh} 个新素材，点击刷新网格`;
    return `${gone} 个素材已不可见，点击刷新网格`;
}
function mergePendingRegistryAssetsIntoModel(){
    // 数据层前插：新素材(去重后)拼接原 registryAssets 头部，保证 asset_id 唯一；
    // registryTotal 已由对账更新，这里不重复累加。
    const newItems = [];
    registryPendingNewIds.forEach(id => {
        const item = registryPendingNewItems.get(id);
        if(item) newItems.push(item);
    });
    const existingIds = new Set(registryAssets.map(item => item.id));
    const deduped = newItems.filter(item => !existingIds.has(item.id));
    if(deduped.length){
        setRegistryAssets([...deduped, ...registryAssets]);
        // 头部插入使既有素材整体后移，同步校正键盘焦点索引，避免焦点漂移到别的卡片
        if(registryFocusIndex >= 0) ((__gw_new) => (setRegistryFocusIndex(__gw_new), __gw_new))(registryFocusIndex + (deduped.length));
    }
    return deduped;
}
function trackRegistryBootstrapSettled(request){
    setRegistryBootstrapGeneration(registryBootstrapGeneration + (1));
    const generation = registryBootstrapGeneration;
    const settleGeneration = () => {
        // 只推进落地代际，不回退：旧代际晚于新代际落地时不能把「新一代仍在途」抹掉。
        if(generation > registryBootstrapSettledGeneration) ((__gw_new) => (setRegistryBootstrapSettledGeneration(__gw_new), __gw_new))(generation);
        return true;
    };
    setRegistryBootstrapSettled(request.then(settleGeneration, settleGeneration));
    return request;
}
function isRegistryBootstrapPending(){
    return registryBootstrapSettledGeneration < registryBootstrapGeneration;
}
function renderRegistryContentLabels(item={}, context='side'){
    const assetId = String(item?.id || item?.asset_id || '').trim();
    if(!assetId) return '';
    const {auto, confirmed, rejected} = normalizeRegistryContentLabels(item);
    const editing = registryContentLabelEditorAssetId === assetId;
    const busy = registryContentLabelBusyAssets.has(assetId);
    const conflict = registryContentLabelConflictByAsset.get(assetId) || null;
    const renderChip = entry => {
        const isAuto = entry.status === 'auto';
        const pct = entry.confidence != null ? ` ${Math.round(entry.confidence * 100)}%` : '';
        const badgeText = isAuto ? `自动${pct}` : '已确认';
        const chipStyle = isAuto
            ? 'display:inline-flex;align-items:center;gap:5px;min-height:26px;max-width:100%;padding:3px 6px 3px 8px;border:1px solid var(--gold-primary, #c9a86a);border-radius:6px;background:color-mix(in srgb, var(--gold-primary, #c9a86a) 12%, var(--card));color:var(--text);'
            : 'display:inline-flex;align-items:center;gap:5px;min-height:26px;max-width:100%;padding:3px 6px 3px 8px;border:1px solid var(--line-2);border-radius:6px;background:var(--soft);color:var(--text);';
        const badgeStyle = isAuto
            ? 'font-size:var(--gw-type-label-md);line-height:1.2;padding:1px 5px;border-radius:999px;border:1px solid var(--gold-primary, #c9a86a);color:var(--gold-primary, #c9a86a);white-space:nowrap;flex:0 0 auto;'
            : 'font-size:var(--gw-type-label-md);line-height:1.2;padding:1px 5px;border-radius:999px;border:1px solid var(--line-2);color:var(--muted);white-space:nowrap;flex:0 0 auto;';
        const confirmBtnStyle = 'display:inline-flex;align-items:center;justify-content:center;width:18px;height:18px;padding:0;border:1px solid var(--gold-primary, #c9a86a);border-radius:4px;background:color-mix(in srgb, var(--gold-primary, #c9a86a) 16%, transparent);color:var(--gold-primary, #c9a86a);cursor:pointer;flex:0 0 auto;';
        const rejectBtnStyle = 'display:inline-flex;align-items:center;justify-content:center;width:18px;height:18px;padding:0;border:1px solid var(--line-2);border-radius:4px;background:transparent;color:var(--muted);cursor:pointer;flex:0 0 auto;';
        return `<span class="registry-content-label-chip is-${escapeAttr(entry.status)}" data-content-label-item="${escapeAttr(entry.label)}" data-content-label-status="${escapeAttr(entry.status)}" style="${chipStyle}">
            <em style="min-width:0;max-width:150px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;font-style:normal;font-size:var(--gw-type-label-md);font-weight:700;">${escapeHtml(entry.label)}</em>
            <small class="registry-content-label-badge" style="${badgeStyle}">${escapeHtml(badgeText)}</small>
            ${isAuto ? `<button type="button" data-content-label-confirm="${escapeAttr(entry.label)}" data-asset-id="${escapeAttr(assetId)}" title="一键确认 ${escapeAttr(entry.label)}" aria-label="确认内容标签 ${escapeAttr(entry.label)}" style="${confirmBtnStyle}" ${busy ? 'disabled' : ''}><i data-lucide="check" style="width:11px;height:11px;"></i></button>` : ''}
            <button type="button" data-content-label-reject="${escapeAttr(entry.label)}" data-asset-id="${escapeAttr(assetId)}" title="拒标/屏蔽 ${escapeAttr(entry.label)}" aria-label="拒标并屏蔽 ${escapeAttr(entry.label)}" style="${rejectBtnStyle}" ${busy ? 'disabled' : ''}><i data-lucide="x" style="width:11px;height:11px;"></i></button>
        </span>`;
    };
    const visibleChips = [...auto, ...confirmed].map(renderChip).join('');
    const summaryText = auto.length || confirmed.length
        ? `待审 ${auto.length} · 已确认 ${confirmed.length}`
        : '';
    const conflictHtml = conflict
        ? `<div class="registry-content-label-conflict" role="alert" data-content-label-conflict="${escapeAttr(assetId)}" style="margin-bottom:8px;padding:8px 10px;border:1px solid var(--danger, #dc2626);border-radius:6px;background:color-mix(in srgb, var(--danger, #dc2626) 10%, var(--card));display:flex;flex-wrap:wrap;align-items:center;justify-content:space-between;gap:8px;font-size:var(--gw-type-body-sm);color:var(--text);">
            <span style="min-width:0;flex:1 1 140px;word-break:break-word;">${escapeHtml(conflict.message)}${conflict.currentVersion ? `（当前版本 v${escapeHtml(String(conflict.currentVersion))}）` : ''}</span>
            <button class="hw-btn" type="button" data-content-label-refresh="${escapeAttr(assetId)}" ${busy ? 'disabled' : ''}><i data-lucide="refresh-cw"></i><span>刷新最新标签</span></button>
        </div>`
        : '';
    return `<div class="registry-detail-block registry-content-labels-block" data-registry-content-labels="${escapeAttr(assetId)}" data-content-label-context="${escapeAttr(context)}">
        <div class="registry-detail-heading">
            <strong>内容标签</strong>
            ${summaryText ? `<small style="margin-right:auto;margin-left:6px;color:var(--muted);font-size:var(--gw-type-label-md);">${escapeHtml(summaryText)}</small>` : ''}
            <button type="button" data-content-label-editor="${escapeAttr(editing ? '' : assetId)}" title="手动补充内容标签" aria-label="手动补充内容标签" ${busy ? 'disabled' : ''}><i data-lucide="plus"></i></button>
        </div>
        ${conflictHtml}
        <div class="registry-tag-chip-list">${visibleChips || '<span class="registry-tag-empty">暂无内容标签</span>'}</div>
        ${rejected.length ? `<div class="registry-content-label-rejected-hint" style="margin-top:6px;color:var(--muted);font-size:var(--gw-type-label-md);">已屏蔽 ${rejected.length} 项（不进入检索）</div>` : ''}
        ${editing ? `<div class="registry-inline-tag-editor" style="margin-top:8px;"><input id="registryContentLabelInput-${escapeAttr(context)}" type="text" placeholder="手动补充内容标签，多个用逗号分隔" maxlength="500" data-content-label-input="${escapeAttr(assetId)}" ${busy ? 'disabled' : ''}><button class="hw-btn hw-btn-gold" type="button" data-content-label-save="${escapeAttr(assetId)}" data-content-label-context="${escapeAttr(context)}" ${busy ? 'disabled' : ''}><i data-lucide="check"></i><span>保存</span></button><button class="hw-btn" type="button" data-content-label-editor="" ${busy ? 'disabled' : ''}><span>取消</span></button></div>` : ''}
    </div>`;
}
async function awaitRegistryBootstrapAssets(assetRequest, jxlReady){
    const assetData = await assetRequest;
    if(jxlReady) await jxlReady;
    return assetData;
}
function registryOverviewStatsTwoThirdsWidth(availableWidth, gap=REGISTRY_OVERVIEW_STAT_GAP, gapCount=REGISTRY_OVERVIEW_STAT_GAP_COUNT){
    const area = Math.max(0, Number(availableWidth) || 0);
    return (area - gap * gapCount) * 2 / 3 + gap * gapCount;
}
function registryOverviewShellContentWidth(shell){
    if(!shell) return 0;
    const styles = typeof getComputedStyle === 'function' ? getComputedStyle(shell) : null;
    const padding = (parseFloat(styles?.paddingLeft) || 0) + (parseFloat(styles?.paddingRight) || 0);
    return Math.max(0, (Number(shell.clientWidth) || 0) - padding);
}
function measureRegistryOverviewStatsIntrinsicWidth(stats){
    if(!stats) return 0;
    const previousWidth = stats.style.width;
    const previousGrid = stats.style.gridTemplateColumns;
    const previousMax = stats.style.maxWidth;
    stats.style.maxWidth = 'none';
    stats.style.width = 'max-content';
    stats.style.gridTemplateColumns = 'max-content repeat(12, max-content)';
    const width = Math.ceil(Number(stats.scrollWidth) || Number(stats.getBoundingClientRect?.().width) || 0);
    stats.style.width = previousWidth;
    stats.style.gridTemplateColumns = previousGrid;
    stats.style.maxWidth = previousMax;
    return width;
}
function cloneRegistryTransitionValue(value){
    if(value instanceof Set) return new Set([...value].map(cloneRegistryTransitionValue));
    if(Array.isArray(value)) return value.map(cloneRegistryTransitionValue);
    if(value && typeof value === 'object'){
        return Object.fromEntries(Object.entries(value).map(([key, item]) => [key, cloneRegistryTransitionValue(item)]));
    }
    return value;
}
function registryCategoryCountResolved(category){
    const categories = Array.isArray(registryFacets.categories) ? registryFacets.categories : [];
    if(category === 'other'){
        const known = new Set(['image', 'video', 'audio', 'document', 'model', 'font', 'lut']);
        return categories.reduce((sum, value) => {
            const name = String(value?.name || '');
            return (!name || name === 'other' || !known.has(name)) ? sum + Number(value?.count || 0) : sum;
        }, 0);
    }
    const item = categories.find(value => String(value.name || '') === category);
    return Number(item?.count || 0);
}
function registryDynamicPageSize(memo = registryDynamicPageSizeMemo){
    const area = root.querySelector('.registry-assets-scroll');
    const viewportHeight = Math.max(1, Number(window.innerHeight) || 768);
    const width = Math.max(1, Math.round(Number(area?.clientWidth) || Number(window.innerWidth) || 1024));
    const signature = `${width}x${viewportHeight}x${registryCardSize}`;
    if(memo.signature === signature && memo.size > 0) return memo.size;
    const height = registryVisibleViewportHeight(area);
    const columns = Math.max(1, Math.floor(width / (registryCardSize + 12)));
    const rows = Math.max(1, Math.ceil(height / registryCardSize));
    const size = Math.min(REGISTRY_PAGE_SIZE, Math.max(100, columns * rows * 2)); // 首屏与续页复用两屏预算。
    // 首屏那次就定稿：整场会话共用同一个页大小，预取 / 翻页 / 搜索重查询都不再重算。
    // 只有窗口宽度、高度或卡片尺寸变化（签名不同）才重新测量。
    memo.signature = signature;
    memo.size = size;
    return size;
}
function registryProjectCountsNeeded(){
    const recent = registryRecentProjects();
    if(!recent.length) return false;
    if(registryProjectCountsStale) return true;
    return recent.some(proj => {
        const id = String(proj?.id || '');
        if(registryProjectAssetCounts.has(id)) return false;
        return !(typeof proj?.asset_count === 'number' && Number.isFinite(proj.asset_count));
    });
}
function registryModifiedLabel(item={}){
    const value = registryModifiedTime(item);
    return value ? formatDate(value) : '—';
}
function renderRegistryPagination(){
    if(!registryAssets.length || !registryHasMoreAssets()) return '';
    // 旧版“加载全部结果后可按相似素材堆叠”入口已移除；保留无障碍
    // sentinel 标记供旧浏览器回退逻辑识别，用户无需点击分页控件。
    return `<div class="registry-infinite-sentinel" aria-live="polite" aria-busy="${registryPageLoading}">${registryPageLoading ? '<i data-lucide="loader-2"></i><span>正在加载更多素材…</span>' : '<span>继续下滑自动加载</span>'}<button type="button" data-registry-load-more hidden tabindex="-1" aria-hidden="true"></button></div>`;
}
function registryVisibleAssetList(items=[]){
    // Kept as a compatibility path for persisted filter definitions; stacking
    // is disabled at state level and therefore this branch is never active.
    if(!registryGroupSimilar || registryHasMoreAssets()) return items;
    const result = [];
    const groups = new Map();
    items.forEach(item => {
        const key = item.similar_key || item.id;
        if(!groups.has(key)) groups.set(key, []);
        groups.get(key).push(item);
    });
    groups.forEach((items, key) => {
        result.push(items[0]);
        if(items.length > 1 && registryExpandedStacks.has(key)) result.push(...items.slice(1));
    });
    return result;
}
function registryDisplayedItemKey(item={}){
    // 仅以卡片可见字段判定是否需要原地同步，避免内部索引字段触发无意义操作。
    return JSON.stringify({
        id:item.id || '',
        name:item.name || '',
        url:item.url || item.public_url || '',
        created_at:Number(item.created_at || 0),
        updated_at:Number(item.updated_at || 0),
        indexed_at:Number(item.indexed_at || 0),
        size:Number(item.size || 0),
        kind:item.kind || item.type || '',
        source_names:registrySourceNames(item),
        tags:(Array.isArray(item.tags) ? item.tags : []).map(tag => ({
            id:typeof tag === 'object' ? tag.id || '' : '',
            name:typeof tag === 'object' ? tag.name || tag.tag || '' : String(tag || ''),
        })),
    });
}
async function waitRegistryBootstrapSettled(){
    // 等的是**当前代际**的列表落地。等的过程里用户刷新开了新一代，就继续等新一代：
    // 旧代际落地只代表它自己被 abort 了，此时放行等于让非首屏链路抢在新列表前面。
    for(;;){
        if(!isRegistryBootstrapPending()) return true;
        const settled = registryBootstrapSettled;
        // 当前代际还没登记过终态（首屏列表尚未开始）：没有在途请求，不阻塞。
        if(!settled) return true;
        await settled;
    }
}
function registryCategoryCount(category){

    return registryCategoryCountResolved(category);
}
function renderRegistryProjectFacetSection(){
    const recent = registryRecentProjects();
    const isExpanded = registryProjectFacetExpanded;
    return `<section class="registry-facet-section registry-facet-projects">
        <div class="registry-facet-title">
            <button type="button" class="registry-project-toggle-btn hw-btn ${isExpanded ? 'is-active' : ''}" data-registry-project-toggle aria-expanded="${isExpanded}" title="${isExpanded ? '收起项目素材' : '展开最近项目素材'}">
                <span class="registry-project-toggle-label">
                    <i data-lucide="clapperboard"></i>
                    <strong>项目素材</strong>
                </span>
                <i data-lucide="${isExpanded ? 'chevron-down' : 'chevron-right'}"></i>
            </button>
        </div>
        ${isExpanded ? `
            <div class="registry-project-list" data-registry-project-list>
                ${recent.map(proj => {
                    const active = proj.id === registryProjectFilterId;
                    const count = registryProjectAssetCount(proj);
                    return `<button type="button" class="registry-facet-basic registry-project-facet-item ${active ? 'active' : ''}" data-registry-project-filter="${escapeAttr(proj.id)}" aria-pressed="${active}" title="${escapeAttr(proj.name)}">
                        <span class="registry-project-item-name">
                            <i data-lucide="folder-kanban" class="registry-project-item-icon"></i>
                            <span class="registry-project-item-text">${escapeHtml(proj.name)}</span>
                        </span>
                        <em>${Number(count || 0)}</em>
                    </button>`;
                }).join('') || '<div class="tree-empty registry-project-empty">暂无项目</div>'}
                ${registryProjectFilterId ? `<button type="button" class="hw-btn hw-btn-sm registry-project-clear-btn" data-registry-clear="project" title="清除项目筛选"><i data-lucide="x"></i><span>显示全部资产</span></button>` : ''}
            </div>
        ` : ''}
    </section>`;
}
function planRegistryOverviewStatsRow(availableWidth, intrinsicRowWidth, gap=REGISTRY_OVERVIEW_STAT_GAP, gapCount=REGISTRY_OVERVIEW_STAT_GAP_COUNT){
    const available = Math.max(0, Number(availableWidth) || 0);
    const intrinsic = Math.max(0, Number(intrinsicRowWidth) || 0);
    const constrained = registryOverviewStatsTwoThirdsWidth(available, gap, gapCount);
    if(intrinsic <= constrained) return {mode:'constrained', width:constrained, scroll:false, available, intrinsic, constrained};
    if(intrinsic <= available) return {mode:'expanded', width:intrinsic, scroll:false, available, intrinsic, constrained};
    return {mode:'scroll', width:available, scroll:true, available, intrinsic, constrained};
}

export { awaitRegistryBootstrapAssets, cancelRegistryPrefetchTimer, cloneRegistryTransitionValue };
export { isRegistryAbortError, isRegistryBootstrapPending, measureRegistryOverviewStatsIntrinsicWidth };
export { mergePendingRegistryAssetsIntoModel, planRegistryOverviewStatsRow, registryCategoryCount };
export { registryDisplayedItemKey, registryDynamicPageSize, registryHasMoreAssets, registryKindIcon };
export { registryModifiedLabel, registryModifiedTime, registryOverviewShellContentWidth, registryOwningStructures };
export { registryPendingFreshCount, registryPendingFreshNoticeText, registryProjectCountsNeeded };
export { registryReachedLoadMoreBoundary, registryRecentProjects, registrySourceLabel, registrySourceNames };
export { registryVisibleAssetList, registryVisibleViewportHeight, renderRegistryContentLabels };
export { renderRegistryPagination, renderRegistryProjectFacetSection, trackRegistryBootstrapSettled };
export { waitRegistryBootstrapSettled };
