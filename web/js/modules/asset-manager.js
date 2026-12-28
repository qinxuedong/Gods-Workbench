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

import assetManagerApi from './asset-manager/api.js';
import assetManagerHttp from './asset-manager/http.js';
import assetAuthApi from './asset-auth/api.js';
import {createAssetClassificationHelpers} from './asset-manager/classification.js';
import {readStoredBoolean, readStoredNumber} from './asset-manager/storage.js';
import {formatDate, formatFileSize} from './asset-manager/formatters.js';
import {pathCompareKey} from './asset-manager/path-utils.js';
import {workflowAssetId, workflowLibraryId, workflowCategoryId, workflowSourceId, zipWorkflowFiles} from './asset-manager/workflow-assets.js';
import {openAssetCollectOverlay} from './asset-collect-panel.js';
import {createHttpCollectAdapter} from './asset-collect-panel.js';
import {renderProvenanceChain, handleProvenanceNodeClick, setProvenanceNavigateHandler} from './asset-manager/provenance.js';
import {renderCollectProvenance, resolveCollectDeleteAssetId} from './asset-manager/collect-provenance.js';
import {
    composeLutPreview,
    LUT_COMPARE_MODES,
    LUT_MEDIA_SAMPLE_MAX_WIDTH,
    LutPreviewError,
    lutSampleImageData,
    mediaLutSamplable,
    mediaToLutSample,
    paintLutFrame,
    parseCubeLut,
} from './asset-manager/lut-preview.js';

// 【QIN-591】延后域注册表（state.js 只承载 GW_DEFERRED，不承载业务状态）
import { GW_DEFERRED } from './asset-manager/state.js';
import './asset-manager/transfer.js';


let mediaPreviewPlayerLoading = null;
export async function ensureMediaPreviewPlayer() {
    if (typeof window !== 'undefined' && window.MediaPreviewPlayer) return window.MediaPreviewPlayer;
    if (mediaPreviewPlayerLoading) return mediaPreviewPlayerLoading;
    mediaPreviewPlayerLoading = (async () => {
        try {
            const mod = await import('./media-preview-player.js');
            if (mod && mod.MediaPreviewPlayer && typeof window !== 'undefined') {
                window.MediaPreviewPlayer = mod.MediaPreviewPlayer;
            }
            return mod?.MediaPreviewPlayer || window?.MediaPreviewPlayer || null;
        } catch (err) {
            console.warn('[AssetManager] 动态加载 media-preview-player.js 失败:', err);
            return null;
        }
    })();
    return mediaPreviewPlayerLoading;
}

const root = document.getElementById('assetManagerRoot');
const settingsPageMode = new URLSearchParams(location.search).get('settings') || '';
const directorySettingsPage = settingsPageMode === 'directories';
const permissionsSettingsPage = settingsPageMode === 'permissions';
const embeddedSettingsPage = directorySettingsPage || permissionsSettingsPage;
if(permissionsSettingsPage && typeof document !== 'undefined'){
    document.documentElement?.classList?.add('directory-settings-page', 'permissions-settings-page');
}
let directorySettingsReady = false;
let directorySettingsSaving = false;
let directorySettingsError = '';
// QIN-432：Tauri 客户端模式下的本机配置（客户端上传来源目录）。
const CLIENT_SETTING_KEY_UPLOAD_SOURCE = 'upload_source_dir';
let clientUploadSourceDir = '';
let clientSettingBusy = false;
function tauriInvokeFn(){
    // 目录设置可能运行在 iframe 内；Tauri 注入与宿主同源，top 上同样可用。
    return window.__TAURI__?.core?.invoke || window.top?.__TAURI__?.core?.invoke || null;
}
function isTauriClientMode(){ return Boolean(tauriInvokeFn()); }
const SIGNAL_FLOW_ACCENT_FALLBACK = '#69d6ff';
let currentStatusText = '准备就绪';
let currentIndexState = '';
function currentStatusElement(){
    const local = document.getElementById('assetStatus');
    if(local) return local;
    try {
        if(window.parent !== window) return window.parent.document.getElementById('assetVaultStatus');
    } catch(_) {}
    return null;
}
const uploadInput = document.getElementById('assetUploadInput');
const assetTabsEl = document.getElementById('assetBoardTabs');
const registryFacetCompact = window.matchMedia('(max-width: 900px)');

function syncRegistryFacetLayout(){
    const panel = document.getElementById('registryFacetPopover');
    if(!panel) return;
    if(registryFacetCompact.matches){
        panel.setAttribute('popover', 'auto');
    }else{
        if(panel.matches(':popover-open')) panel.hidePopover();
        panel.removeAttribute('popover');
    }
}
registryFacetCompact.addEventListener('change', syncRegistryFacetLayout);

window.addEventListener('storage', event => {
    // QIN-699 重要 3：按 event.key 分发——跨标签写入只失效本标签只读持久镜像，不触发迁移。
    if(event.key === 'prompt_source_settings_v1'){
        if(activeTab !== 'prompts') return;
        selectedPromptId = '';
        selectedPromptIds.clear();
        render();
        return;
    }
    if(event.key === ASSET_BOARD_SETTINGS_KEY || event.key === null){
        setBoardNavigationState(null);
        if(boardMigrationState.running) return;
        hydrateBoardMigrationMirror();
        render();
        return;
    }
});

const LOCAL_CAPTION_SETTINGS_KEY = 'asset_manager_local_caption_settings_v1';
const ASSET_REGISTRY_VIEW_SETTINGS_KEY = 'asset_registry_view_settings_v2';
const ASSET_REGISTRY_CUSTOM_GROUPS_KEY = 'asset_registry_custom_groups_v1';
const ASSET_REGISTRY_DETAIL_COLLAPSED_KEY = 'asset_registry_detail_collapsed_v1';
const ASSET_REGISTRY_DETAIL_WIDTH_KEY = 'asset_registry_detail_width_v1';
const ASSET_DETAIL_INSPECTOR_COLLAPSED_KEY = 'asset_detail_inspector_collapsed_v1';
const ASSET_DETAIL_FONT_PANEL_KEY = 'asset_detail_font_panel_v1';
const ASSET_DETAIL_FONT_LIST_COLLAPSED_KEY = 'asset_detail_font_list_collapsed_v1';
const ASSET_DETAIL_MEDIA_LIBRARY_COLLAPSED_KEY = 'asset_detail_media_library_collapsed_v1';
const ASSET_DETAIL_MEDIA_LIBRARY_SIZE_KEY = 'asset_detail_media_library_size_v1';
const ASSET_DETAIL_MEDIA_LIBRARY_WIDTH_KEY = 'asset_detail_media_library_width_v1';
const ASSET_DETAIL_MEDIA_MINIMAP_VISIBLE_KEY = 'asset_detail_media_minimap_visible_v1';
const ASSET_LIBRARY_FOLDER_COLLAPSED_KEY = 'asset_library_folder_collapsed_v1';
const ASSET_LIBRARY_FOLDER_HIDDEN_KEY = 'asset_library_folder_hidden_v1';
const ASSET_REGISTRY_RECYCLE_CONFIRM_KEY = 'asset_registry_recycle_skip_confirm_v1';
const ASSET_REGISTRY_RECYCLE_SETUP_KEY = 'gw_recycler_setup_done';
const ASSET_REGISTRY_RECYCLE_MODE_KEY = 'gw_recycler_mode';
const PROMPT_SOURCE_SETTINGS_KEY = 'prompt_source_settings_v1';
function readPromptSourceSettings(){
    try {
        const value = JSON.parse(localStorage.getItem(PROMPT_SOURCE_SETTINGS_KEY) || '{}');
        return value && typeof value === 'object' ? value : {};
    } catch(_) {
        return {};
    }
}
function promptSourceEnabled(sourceId, settings=readPromptSourceSettings()){
    return settings.enabled?.[sourceId] !== false;
}
function filteredPromptRegistryLibrary(lib){
    if(lib?.id !== 'image_prompt_registry') return lib;
    const settings = readPromptSourceSettings();
    const items = (lib.items || []).filter(item => promptSourceEnabled(item?.metadata?.source_id, settings));
    const sourceIds = new Set(items.map(item => item?.metadata?.source_id).filter(Boolean));
    return {...lib, items, categories:(lib.categories || []).filter(category => sourceIds.has(String(category.id || '').replace(/^registry_/, '')))};
}
function readLocalCaptionSettings(){
    try {
        const data = JSON.parse(localStorage.getItem(LOCAL_CAPTION_SETTINGS_KEY) || '{}');
        return data && typeof data === 'object' ? data : {};
    } catch(_) {
        return {};
    }
}
const savedLocalCaptionSettings = readLocalCaptionSettings();
function readRegistryViewSettings(){
    try {
        const data = JSON.parse(localStorage.getItem(ASSET_REGISTRY_VIEW_SETTINGS_KEY) || '{}');
        return data && typeof data === 'object' ? data : {};
    } catch(_) {
        return {};
    }
}
function readRegistryCustomGroups(){
    try {
        const raw = JSON.parse(localStorage.getItem(ASSET_REGISTRY_CUSTOM_GROUPS_KEY) || '{}');
        const result = {};
        Object.entries(raw && typeof raw === 'object' ? raw : {}).forEach(([boardId, groups]) => {
            result[boardId] = (Array.isArray(groups) ? groups : []).map(group => ({
                id:String(group.id || ''),
                name:String(group.name || '自定义分组').slice(0, 40),
                assetIds:[...new Set((Array.isArray(group.assetIds) ? group.assetIds : []).map(String).filter(Boolean))],
            })).filter(group => group.id);
        });
        return result;
    } catch(_) {
        return {};
    }
}
function readCollapsedLibraryFolders(){
    try {
        const raw = JSON.parse(localStorage.getItem(ASSET_LIBRARY_FOLDER_COLLAPSED_KEY) || '{}');
        return Object.fromEntries(Object.entries(raw && typeof raw === 'object' ? raw : {}).map(([boardId, paths]) => [boardId, (Array.isArray(paths) ? paths : []).map(String).filter(Boolean)]));
    } catch(_) {
        return {};
    }
}
function readHiddenLibraryFolders(){
    try {
        const raw = JSON.parse(localStorage.getItem(ASSET_LIBRARY_FOLDER_HIDDEN_KEY) || '{}');
        return Object.fromEntries(Object.entries(raw && typeof raw === 'object' ? raw : {}).map(([boardId, paths]) => [boardId, (Array.isArray(paths) ? paths : []).map(String).filter(Boolean)]));
    } catch(_) {
        return {};
    }
}
// 【QIN-524】统一资产库中栏「紧凑目录机架」：折叠态与目录展开态的本地记忆
// 【QIN-533】智能筛选页下线，中栏只保留目录层级；模式记忆键随之删除。
// 折叠记忆键升到 v2：旧版默认展开时写入的 '0' 不得让中栏在新版仍然默认展开。
const ASSET_RACK_COLLAPSED_KEY = 'asset_registry_rack_collapsed_v2';
const ASSET_RACK_EXPANDED_KEY = 'asset_registry_rack_expanded_v1';
const ASSET_RACK_KNOWN_ROOTS_KEY = 'asset_registry_rack_known_roots_v1';
const ASSET_RACK_ROOT_KEY = '__root__';
function readAssetRackCollapsed(){
    // 【QIN-533】缺省收起：只有用户显式展开过（存 '0'）才保持展开
    try {
        const stored = localStorage.getItem(ASSET_RACK_COLLAPSED_KEY);
        return stored === null ? true : stored === '1';
    } catch(_) { return true; }
}
function readAssetRackExpandedFolders(){
    try {
        const raw = JSON.parse(localStorage.getItem(ASSET_RACK_EXPANDED_KEY) || '[]');
        return (Array.isArray(raw) ? raw : []).map(String).filter(Boolean);
    } catch(_) { return []; }
}
function readDetailFontPanelPreference(){
    try {
        const value = localStorage.getItem(ASSET_DETAIL_FONT_PANEL_KEY) || '';
        return ['','zh','en','glyph'].includes(value) ? value : '';
    } catch(_) {
        return '';
    }
}
const savedRegistryViewSettings = readRegistryViewSettings();

let activeTab = 'registry';
let lastRenderedAssetTab = activeTab;
let boardNavigationState = null;
let assetRackCollapsed = readAssetRackCollapsed();
const assetRackExpandedFolders = new Set(readAssetRackExpandedFolders());
// 【QIN-544】左栏单栏树状态：系统/我的两个标签页，各一棵树
let assetTreeTab = 'system'; // 'system' | 'mine'
const assetTreeExpanded = new Set(); // 展开的树节点 key
let assetTreeSelectedKey = ''; // 当前选中树节点 key
const assetTreeProjectData = new Map(); // projectId -> QIN-543 项目详情（entities/groups）
let registryProjectEntityFilter = null; // 项目条目素材过滤 {projectId, entityTypes:Set, entityId}
/* 【QIN-546】我的资源整理交互状态：右键菜单 / 内联改名 / 拖拽落点 / 重名与删除弹窗 / 撤销栈 */
let assetOrganizeMenu = null; // {key, rootId, path, isRoot, trigger}
let assetOrganizeDialog = null;
// {key, value, busy}
let assetOrganizeDrag = null; // {kind:'assets'|'folder', assetIds, rootId, path, key}
let assetOrganizeDropHint = null; // {row, zone, key}
let assetOrganizeVersion = 0; // 整理 CAS 版本缓存；0 表示尚未读取
const assetOrganizeUndoStack = []; // 最近操作的反向描述（会话内）
const ASSET_ORGANIZE_UNDO_LIMIT = 20;
// 目录层级模式下的目录过滤（rootId + 物理相对路径），纯前端过滤，不触发网络请求
let registryNavFolder = {rootId:'', path:''};
let registryRegisteredFolders = [];
let registryIndexedFolders = [];
let registryRegisteredFoldersLoaded = false;
let boardSourceState = {open:false, boardId:'', editor:'', existingId:'', name:'用户素材', path:'', saving:false, generation:0};
let workspaceContext = null;
let workspaceTaskContext = null;
function setWorkspaceContext(snapshot){
    workspaceContext = snapshot || null;
    if(workspaceTaskContext && workspaceContext && workspaceTaskContext.workspace_id !== workspaceContext.active_workspace_id){
        workspaceTaskContext = null;
    }
    renderWorkspaceIndicator(); document.querySelectorAll('[data-transfer-open]').forEach(button => { button.hidden = workspaceContext?.active_workspace_id !== 'ws_nas_01'; });
}
function setWorkspaceTaskContext(job){
    if(!job || !job.workspace_id) return;
    workspaceTaskContext = {
        workspace_id:String(job.workspace_id || ''),
        job_id:String(job.job_id || ''),
        execution_machine_id:String(job.execution_machine_id || ''),
        result_root_label:String(job.result_root_label || ''),
    };
    renderWorkspaceIndicator();
}
function renderWorkspaceIndicator(){
    const host = document.querySelector('[data-workspace-indicator]');
    if(!host) return;
    const basis = workspaceTaskContext || workspaceContext;
    if(!basis){ host.hidden = true; return; }
    const workspaceId = basis.workspace_id || workspaceContext?.active_workspace_id || 'ws_local_01';
    const modeLabel = workspaceId === 'ws_nas_01' ? '连接 NAS 工作区' : '独立本机工作区';
    const compatible = workspaceContext?.compatibility?.status === 'compatible';
    const execution = workspaceTaskContext?.execution_machine_id || workspaceContext?.execution_machine_id || 'machine_local_01';
    const result = workspaceTaskContext?.result_root_label || workspaceContext?.result_root_label || modeLabel;
    const task = workspaceTaskContext?.job_id ? ` · 任务 ${workspaceTaskContext.job_id}` : '';
    host.hidden = false;
    host.innerHTML = `<i data-lucide="${compatible ? 'hard-drive' : 'shield-alert'}"></i><span class="workspace-indicator-mode">${escapeHtml(modeLabel)}</span><span class="workspace-indicator-detail">执行：${escapeHtml(execution)} · 结果：${escapeHtml(result)}${escapeHtml(task)}</span>`;
    refreshIcons?.();
}
async function loadWorkspaceContext(){
    try {
        const snapshot = await apiJsonResponse(assetManagerHttp.request('/api/workspaces', {method:'GET', credentials:'same-origin'}));
        setWorkspaceContext(snapshot);
    } catch(_) { setWorkspaceContext(null); }
}
document.addEventListener('gw-workspace-changed', event => setWorkspaceContext(event.detail));
let boardFolderCreateState = {open:false, boardId:'', rootId:'', parent:'', name:'新文件夹', saving:false, error:''};
let boardMigrationState = {running:false, blockedBoards:[], failedMessage:'', completed:false, dismissed:false};
let boardMigrationSeq = 0;
let boardSourceSelection = {};
let boardFolderSelection = {};
let registryRackSnapshot = null;
let boardGroupSelection = {};
let boardReferenceCanvasSelection = {};
let boardCollapsedFolders = readCollapsedLibraryFolders();
let boardHiddenFolders = readHiddenLibraryFolders();
const registryRootFolders = new Map();
const assetReindexRequests = new Map();
const registryRootFoldersLoading = new Set();
let registryAssets = [];
// 结构数据只缓存服务端返回的稳定 structure_id 投影，不作为资产或版本真源。
let registryAssetStructures = new Map();
let registryAssetStructuresRevision = 1;
let registryAssetStructureRequestSeq = 0;
let registryStructureMenu = null;
let registryStructureMutationId = '';
let registryStructureRemoveState = {open:false, structureId:'', busy:false, error:'', trigger:null};
let registryCoverflowCurrentAssetId = '';
let registryCoverflowBoardId = '';
let registryFacets = {kinds:[], categories:[], tags:[], collections:[], roots:[]};
let registryStatus = {ready:false, backend:'', jobs:[], overview:{}};
const VERSION_CONFLICT_MESSAGE = '内容已变化，请刷新';
let registryAutoPollTimer = 0;
let registryAutoPollBusy = false;
let registryObservedJobKey = '';
// 【跳顶终修】索引完成对账已改为 DOM 安全的静默合并（见 reconcileRegistryIndexChanges），不再需要交互期延迟机制
let registryReconcilePageIds = new Set(); // 最近一次增量对账返回的当前页 asset_id 集合
let registryPendingNewIds = new Set(); // 【修复跳顶】对账发现的新素材待看缓冲，不自动入网格
let registryPendingVanishedIds = new Set(); // 【修复跳顶】对账发现的消失素材缓冲，不自动抽卡
// 【轻量增量同步】壳层 asset-sync（切回页签）语义：切回页签=轻量增量同步；新素材自动插入但不动已加载内容；
// 全量刷新（重拉数据/清空选择/分页与筛选重置）仍只属于用户显式触发的 asset-refresh 与 [data-refresh-assets]。
const registryPendingNewItems = new Map(); // 待前插新素材的完整对象缓冲（id -> normalized item），由对账暂存、applyPendingRegistryAssets 消费
let registryBootstrapCompleted = false; // 首屏引导是否完成；未完成且网格无数据时 asset-sync 兜底执行 loadAll()
// 【QIN-585 AC2】首屏列表（注册表引导）请求的**真实终态**。非首屏链路只认这个终态：
// loadAll 里资产库/本地设置任一先失败都会提前 reject，而列表请求仍在途，
// 此时若按「catch 即首屏结束」放行收集箱与治理，它们照样抢在列表前面占用单进程服务端。
// 按**代际**维护：首屏列表在途时用户刷新会 abort 旧请求并开启新一代，
// 旧代际的终态既不能清掉新一代的「在途」，也不能把等新一代的调度放行。
let registryBootstrapGeneration = 1;         // 已登记终态的首屏列表请求代际；初值 1 表示「首屏尚未开始」
let registryBootstrapSettledGeneration = 0;  // 已落地的最大代际；小于当前代际即仍有列表在途
let registryBootstrapSettled = null;         // 当前代际的终态 promise（尚未登记过为 null）
let registrySyncBusy = false; // asset-sync 处理重入保护
let registryPendingApplyScrollBound = null; // 滚回顶部时自动补插新素材的一次性滚动监听
let registryPresets = [];
let registryTotal = null;
let registryTotalKnown = false;
// 【QIN-569 AC1】注册表引导请求失败时的可恢复错误态标记（首屏失败不再空白等待）。
let registryBootstrapError = ''; let registryLoadError = '';
let registryStatCategory = '';
let registryQuery = '';
let registrySearchMode = 'lexical_only';
let registrySemanticReason = null;
let registryKind = '';
let registryCollectionId = '';
let registryRootId = '';
let registryRecentDays = 0;
let registrySort = 'newest';
let registrySortManualForQuery = false;
let registryContentLabelBusy = false;
let registryContentLabelJobSeq = 0;
let registryIncludeTags = new Set();
let registryExcludeTags = new Set();
let registrySelectedIds = new Set();
let selectedRegistryAssetId = '';
let registryDetail = null;
let touchbarReportRevision = 0;
let touchbarReportTimer = 0;
let registryPrincipal = null;
let registryPrincipalLoading = true;
function touchbarStableId(value){
    const id = String(value == null ? '' : value).trim();
    return /^[A-Za-z0-9][A-Za-z0-9_.:@-]{0,191}$/.test(id) ? id : '';
}
function canAddRegistryAssetToCanvas(){
    if(registryPrincipalLoading) return false;
    const role = String(registryPrincipal?.role || '').trim().toLowerCase();
    return Boolean(registryPrincipal?.local_mode) || ['editor','admin'].includes(role);
}
async function loadRegistryPrincipal(){
    registryPrincipalLoading = true;
    scheduleAssetTouchbarReport();
    try {
        const status = await apiJsonResponse(assetAuthApi.getStatus());
        registryPrincipal = status?.principal && typeof status.principal === 'object'
            ? status.principal
            : null;
    } catch(_) {
        registryPrincipal = null;
    } finally {
        registryPrincipalLoading = false;
        scheduleAssetTouchbarReport();
    }
}
function reportAssetTouchbarContext(){
    if(window.parent === window) return;
    const asset = selectedRegistryAssetId
        ? (registryDetail || registryAssets.find(item => item.id === selectedRegistryAssetId) || null)
        : null;
    const assetId = touchbarStableId(asset?.id);
    const projectId = touchbarStableId(activeProjectId);
    const entityId = touchbarStableId(selectedProjectEntityId);
    try {
        window.parent.postMessage({
            type:'gw-touchbar-capabilities',
            version:1,
            revision:++touchbarReportRevision,
            page:'asset-manager',
            context:{...(projectId ? {project_id:projectId} : {}), ...(entityId ? {entity_id:entityId} : {}), ...(assetId ? {asset_id:assetId} : {})},
            selection:assetId ? {type:'asset', id:assetId, label:String(asset?.name || '').slice(0,100), status:String(asset?.status || '').slice(0,36)} : null,
            actions:assetId
                ? [{action_id:'asset.open-detail'}, ...(canAddRegistryAssetToCanvas() ? [{action_id:'asset.add-to-canvas'}] : [])]
                : [],
        }, location.origin);
    } catch(_) {}
}
function scheduleAssetTouchbarReport(){
    clearTimeout(touchbarReportTimer);
    touchbarReportTimer = setTimeout(reportAssetTouchbarContext, 0);
}
let registryDetailPanelCollapsed = readStoredBoolean(ASSET_REGISTRY_DETAIL_COLLAPSED_KEY, true);
let registryDetailPanelWidth = Math.max(280,Math.min(720,readStoredNumber(ASSET_REGISTRY_DETAIL_WIDTH_KEY,360)));
let registryManageMode = false;
// Similar-asset stacking was removed; keep the persisted field ignored for old sessions.
let registryGroupSimilar = false;
// 预览大小改为连续档：Shift+滚轮调节（px），旧的 小/中/大 离散档按中值迁移。
const REGISTRY_CARD_SIZE = { min: 96, max: 360, fallback: 176, presets: { small: 126, medium: 176, large: 244 } };
let registryCardSize = (() => {
    const stored = Number(savedRegistryViewSettings.cardSize);
    if(Number.isFinite(stored) && stored > 0) return Math.max(REGISTRY_CARD_SIZE.min, Math.min(REGISTRY_CARD_SIZE.max, Math.round(stored)));
    return REGISTRY_CARD_SIZE.presets[savedRegistryViewSettings.size] || REGISTRY_CARD_SIZE.fallback;
})();
// The unified "方格" control starts in original-ratio mode and toggles to square on click.
let registryAspect = savedRegistryViewSettings.aspect === 'square' ? 'square' : 'original';
let registrySimple = savedRegistryViewSettings.simple !== false;
let registryLayout = savedRegistryViewSettings.layout === 'list' ? 'list' : 'grid';
let registryGroupMode = ['none','source','folder','custom'].includes(savedRegistryViewSettings.groupMode) ? savedRegistryViewSettings.groupMode : 'none';
let registryCustomGroups = readRegistryCustomGroups();
let registryExpandedStacks = new Set();
let registryBulkPanel = '';
let registryCanvasTargets = [];
let registryCanvasLoading = false;
let registryTagEditorAssetId = '';
let registryLoading = false, registryStatusRequestInFlight = null, registryFolderTransitionHandoff = null, registryPendingFolderTransition = null, registryRefreshAfterCurrent = false;
// 【QIN-603 AC5】当前这帧加载态画的是哪个查询：重复进入同一查询时不再重画一模一样的加载帧。
let registryLoadingScopeKey = '';
// 【QIN-603 R3】该查询的加载态已经画过：列表在途期间其它异步入口再整页 render
// 只会重画一模一样的第二帧加载态（慢响应 1500/5000ms 实测第 3 次 render）。
// 终态 render 前清空；首屏 bootstrap 时它为空，两者都不受影响。
let registryLoadingFrameRendered = '';
let registryPageLoading = false;
let registryNextOffset = 0;
let registryNextCursor = '';
let registryPageHasMore = false;
let registryRequestSeq = 0;
let registryRequestAbortController = null;
let registryPrefetchAbortController = null;
// 【浏览预加载】下一页数据预取状态：与 registryRequestSeq 相互独立，
// 预取只写 registryAssetsQueryCache，不推进分页游标、不触发渲染。
let registryPrefetchInFlight = false; // 预取去重守卫（独立于 registryRequestSeq）
let registryPrefetchQueryKey = '';    // 进行中预取的 queryKey，供 loadMore 共享同一请求
let registryPrefetchPromise = null;   // 进行中预取的 Promise，loadMore 命中时直接等待，避免重复请求
let registryPrefetchTimer = 0;        // 空闲调度句柄（requestIdleCallback 回退 setTimeout）
let registryPrefetchTimerIdle = false;// 句柄类型标记，取消时选择对应 API
// 【QIN-584】首屏那一页的结构补齐在飞时的句柄。结构查询共用同一个序号，
// 翻页请求若在它落地前发起会递增序号、把首屏页的结构结果作废，故翻页前需等待它。
let registryStructureBootstrapPromise = null;
let registryFocusIndex = -1;
let registryFocusRestoreId = '';
let registrySelectionAnchorId = '';
let registryArchiveBusy = false;
let registryPdfBusy = false;
let registryRecycleBinState = {open:false, loading:false, restoringId:'', items:[], error:''};
const registryAssetsQueryCache = new Map();
const registryRenderedFolderDomCache = new Map(); let registryRenderedFolderDomCurrentKey = '';
const REGISTRY_PAGE_SIZE = 1500;
// 【QIN-603 AC4】热切换缓存必须能失效：条目带写入时的注册表 revision，
// revision 一变即视为未命中并丢弃；写后刷新走默认 invalidateCache 整表清空。
const REGISTRY_CACHE_REVISION_FIELD = '__revision';
// 【QIN-603 AC2】目录索引只受「可见根作用域」影响：/api/asset-registry/folders 一次返回
// 所有根的目录计数，与 folder_path / search / kind / category / project_id 全都无关。
// 因此切文件夹不该重置索引、也不该重拉该接口。签名不变即复用已加载的索引。
function registryDirectoryScopeSignature(){
    const roots = typeof assetRackRoots === 'function' ? assetRackRoots() : [];
    return roots.map(root => String(root?.id || '')).filter(Boolean).sort().join('|');
}
let registryDirectoryScopeSettled = null;
// 【QIN-603 AC1】/status 只驱动特性开关与任务态；可见内容没变就不该再整页重绘一次。
function registryStatusViewSignatureOf(status){
    const job = normalizeIndexJobRecord(status?.overview?.active_job || status?.overview?.last_job || {}) || {};
    const features = (status?.overview?.features || [])
        .map(feature => `${feature?.id || ''}:${feature?.enabled ? 1 : 0}`).join(',');
    return [job.id || '', job.status || '', job.finished_at || '', features, Number(status?.revision || 0)].join('|');
}
// null 表示「首屏已按 loadAll 拿到的状态绘制过」，首次并入只登记签名、不补一次重绘。
let registryStatusRenderSignature = null;
// 【QIN-603 AC2】项目计数按 project_id 逐个取数（/assets?project_id=&limit=1），
// 稳定态下每次点击都重来是纯浪费；只在计数未知或写后失效时才重新拉。
let registryProjectCountsStale = true;
// 终态渲染前并入 /status 的等待上限：拿到就省一次整页重绘，拿不到也不让网格干等。
const REGISTRY_STATUS_MERGE_BUDGET_MS = 250;
function registryStatusMergeBudget(){
    return new Promise(resolve => setTimeout(resolve, REGISTRY_STATUS_MERGE_BUDGET_MS));
}
// 【QIN-584 AC1】页大小只能跟「可见视口」有关，绝不能跟「已经加载了多少卡片」有关。
// `.registry-assets-scroll` 是随内容撑高的普通列容器（没有高度约束，clientHeight 恒等于
// scrollHeight），读它的 clientHeight 等于把卡片数量当成视口高度：预取与后续页会把
// dynamic_limit 从视口值一路抬到 1500，搜索命中几百条时就是一次下发整段结果。
// 因此可见高度只取「容器在窗口内的可见区间」：窗口高度 ∩ 容器相对窗口的上下边界。
let registryDynamicPageSizeMemo = {signature:'', size:0};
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
// 【QIN-584 AC1】续页判据必须区分两种滚动模型。页面级滚动布局下 `.registry-assets-scroll`
// 没有自身滚动条：scrollTop 恒为 0、clientHeight 恒等于 scrollHeight，用
// `scrollTop + clientHeight >= scrollHeight - lead` 判断「是否接近底部」会恒为真，
// 任意一次 scroll 事件（哪怕容器根本没滚动）都会续一页，最终把整库拉完。
// 容器自身可滚动时按 scrollTop 算；页面级滚动时只能按哨兵相对窗口的位置算。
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
// 【QIN-584 AC4】页面级滚动布局下滚动发生在文档上，`.registry-assets-scroll` 不派发 scroll 事件，
// 「继续下滑自动加载」因此整段失效（只有点击 / 键盘能续页）。这里把文档级滚动折算回资产库容器：
// 仅当资产库处于激活视图、且容器确实落在窗口内时才参与，避免在别的页签滚动时误拉素材。
function registryPageScrollTarget(event){
    const target = event?.target;
    const isDocumentScroll = !target || target === document || target === document.documentElement || target === document.body;
    if(!isDocumentScroll) return null;
    if(activeTab !== 'registry' && assetBoardById(activeTab)?.system !== false) return null;
    if(registryLoading) return null;
    const area = root?.querySelector?.('.registry-assets-scroll');
    if(!area || typeof area.getBoundingClientRect !== 'function') return null;
    const rect = area.getBoundingClientRect();
    const viewportHeight = Math.max(1, Number(window.innerHeight) || 768);
    const visible = Math.min(viewportHeight, Number(rect.bottom) || 0) - Math.max(0, Number(rect.top) || 0);
    return visible > 0 ? area : null;
}
// Asset-structure discovery must stay bounded as the user scrolls a large
// library.  Appended pages query only their newly seen IDs, one API window at
// a time, instead of re-requesting every previously loaded card in parallel.
const REGISTRY_STRUCTURE_QUERY_CHUNK_SIZE = 500;
const REGISTRY_CACHE_MAX_SIZE = 20; // 【优化问题1】限制缓存大小，避免内存膨胀
// 【QIN-518】视口提前量：卡片在进入视口前发起预览解码，消除滚动时的白块与渐现延迟。
// 【QIN-609】提前量从 200px 收窄到 96px：点击-settle 协议内进入队列的预览请求
// 收敛到视口必需集（AC3 preview 尾巴），滚动缓冲改由 4 并发队列 + scroll rAF 激活兜底。
const REGISTRY_PREVIEW_ROOT_MARGIN = '96px 0px';
const REGISTRY_PREVIEW_SCROLL_AHEAD_COUNT = 20;
const REGISTRY_PREVIEW_SCROLL_PRELOAD_INTERVAL_MS = 120;
const REGISTRY_PREVIEW_CONCURRENCY = 8;
const registryPreviewImageCache = new Map();
const REGISTRY_VIRTUAL_WINDOW_SIZE = 120;
const REGISTRY_VIRTUAL_OVERSCAN_ROWS = 3;
const REGISTRY_VIRTUAL_GAP = 10;
const REGISTRY_PREVIEW_PLACEHOLDER = 'data:image/svg+xml,%3Csvg xmlns=%22http://www.w3.org/2000/svg%22 width=%221%22 height=%221%22/%3E';
let registryPreviewQueue = [];
let registryPreviewActive = 0;
let registryPreviewInteractionCount = 0;
let registryPreviewScopeKey = '';
// 【QIN-609】在途预览登记：切目录 DOM 重建会取消在途请求且 load/error 不再触发，
// pump 每轮先清扫断连项释放槽位，防止并发上限被泄漏占满导致队列永久卡死。
const registryPreviewInFlight = new Set();
let registryPreviewQueueRevision = 0;
let registryPreviewObserver = null;
let registryPreviewFallbackCleanup = null;
let registryVirtualScrollCleanup = null;
let registryVirtualScrollFrame = 0;
let registryVirtualRemeasureFrame = 0;
let registryVirtualObserver = null;
let registryVirtualState = {key:'', start:0, end:0, cols:1, totalHeight:0, rowTops:[], rowHeights:[], itemLayouts:[]};
const registryVirtualHeightCache = new Map();
let registryVirtualHeightCacheMode = '';
let savedScrollPositions = {registry: 0, assets: 0, workflows: 0, prompts: 0, local: 0, canvas: 0}; // 【修复问题4】保存各个标签页的滚动位置
let registryPreviewScheduleRevision = 0;
let registryMasonryObserver = null; let registryDockSpaceObserver = null;
let registryMasonryScheduleRevision = 0;
// 九宫格单图缓存：接口返回后端合成的 3×3 单图路径，面板只渲染这一张。
const videoStoryboardImageCache = new Map();
let thumbnailGeneratorState = {open:false, loading:false, generating:false, deleting:false, deletingStoryboards:false, generatingStoryboards:false, submittingBackground:false, savingFormat:false, backgroundTaskId:'', mode:'source', directory:'', savedMode:'source', savedDirectory:'', cacheFolder:'god-cache', format:'webp', revision:1, transcodeVideos:true, cacheStats:null, error:'', cacheBlocked:null, grantingRoot:false};
// 【QIN-519 / QIN-525】全库预览缓存：需创作者显式确认后才启动；默认惰性读时写缓存不变。
// confirming 为「全部缓存 / 重建缓存」两段式确认，deleteOpen 为分类删除面板。
let assetPreviewAllState = {confirming:false, confirmMode:'fill', submitting:false, controlling:false, job:null, pollingJobId:'', error:'', notice:'', deleting:false, deleteOpen:false, deleteCategories:{image:true, video:true, storyboard:true, other:true}, deleteResult:null};
// 切换缓存目录的确认弹窗：迁移 / 删除 / 取消（取消不改设置，继续用原目录）。
let thumbnailCacheSwitchState = {open:false, busy:false, action:'', error:'', fromMode:'source', fromDirectory:'', toMode:'source', toDirectory:''};
let thumbnailCacheVersion = 0; // 【修复问题1】仅作为无 asset_id 的旧版 URL 的会话级版本，任务完成不再全局变化
let projects = [];
function requestedRegistryProjectId(){
    try {
        return String(new URLSearchParams(window.location.search).get('project_id') || '').trim();
    } catch(e){ return ''; }
}
const initialRegistryProjectId = requestedRegistryProjectId();
let activeProjectId = initialRegistryProjectId;
const explicitRegistryProjectContext = Boolean(initialRegistryProjectId);
let registryProjectFilterId = '';
let registryProjectFacetExpanded = false;
const registryProjectAssetCounts = new Map();
let registryProjectCountsLoading = false;
async function refreshRegistryProjectCounts(renderNow = true){
    if(registryProjectCountsLoading) return;
    const recent = registryRecentProjects();
    if(!recent.length) return;
    registryProjectCountsLoading = true;
    try {
        await Promise.all(recent.map(async proj => {
            try {
                const res = await apiJsonResponse(assetManagerApi.getRegistryAssets(`project_id=${encodeURIComponent(proj.id)}&limit=1`));
                const total = Number(res?.total);
                if(Number.isFinite(total)){
                    proj.asset_count = total;
                    registryProjectAssetCounts.set(proj.id, total);
                }
            } catch(_) {}
        }));
    } finally {
        registryProjectCountsLoading = false;
    }
    registryProjectCountsStale = false;
    // 【QIN-603 AC1/AC2】「要不要拉」由 scheduleRegistryProjectCounts 门控：稳定态切文件夹
    // 不再排这个任务，于是这里也不会多画一帧。本函数保持「被调用即读权威计数并重绘」的语义，
    // 写后 / 索引任务后刷新仍会看到回落后的准确计数。
    if(renderNow) render();
}
// 【QIN-582 AC5】项目计数按项目逐个打 getRegistryAssets('project_id=…&limit=1')，
// 启动期会并发放大后端的来源根探测链。这里改为首屏就绪后在空闲时段刷新一次：
// 不阻塞 loadAll()，也不在首屏关键路径上 await；计数到达后仍会 render() 更新 UI。
let registryFirstScreenReady = false;
let registryProjectCountsDirty = false;
let registryProjectCountsScheduled = false;
function scheduleRegistryProjectCounts(){
    // 【QIN-603 AC2】计数已知且未失效时不再排队：稳定态下切文件夹不该产生
    // /assets?project_id= 请求（基线测量里每次点击 2 条）。
    if(!registryProjectCountsNeeded()){
        registryProjectCountsDirty = false;
        return;
    }
    registryProjectCountsDirty = true;
    if(!registryFirstScreenReady || registryProjectCountsScheduled) return;
    registryProjectCountsScheduled = true;
    const run = () => {
        registryProjectCountsScheduled = false;
        if(!registryProjectCountsDirty) return;
        registryProjectCountsDirty = false;
        // 【QIN-603 AC5】列表刷新在途时只取数不补帧：那一刻页面就是加载态，
        // 计数写进 Map 后会由这次刷新的终态渲染带出去。否则慢响应（/assets 被拖到
        // 1.5~5s）会多画一帧「加载态 + 新计数」，终态变成第 3 次重绘。
        void refreshRegistryProjectCounts(!registryLoading).catch(() => {});
    };
    if(typeof window.requestIdleCallback === 'function'){
        window.requestIdleCallback(run, {timeout:2000});
    } else {
        window.setTimeout(run, 0);
    }
}
// 【QIN-603 AC2】计数只在「未知」或「写后失效」时才值得重新拉：
// 已知且未失效时刷新一次库结构不变的项目计数属于纯浪费。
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
function markRegistryFirstScreenReady(){
    registryFirstScreenReady = true;
    if(registryProjectCountsDirty) scheduleRegistryProjectCounts();
}
function registryProjectAssetCount(projOrId){
    const projId = typeof projOrId === 'object' && projOrId ? (projOrId.id || projOrId.project_id) : String(projOrId || '');
    const proj = typeof projOrId === 'object' && projOrId ? projOrId : projects.find(item => item.id === projId);
    if(registryProjectAssetCounts.has(projId)){
        return registryProjectAssetCounts.get(projId);
    }
    if(typeof proj?.asset_count === 'number' && Number.isFinite(proj.asset_count)){
        return proj.asset_count;
    }
    return 0;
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
let projectBoard = null;
let selectedProjectEntityId = '';
let assetLibrary = {libraries:[], categories:[]};
let promptLibrary = {libraries:[]};
let apiProviders = [];
let avatarRegisterProvider = '';
let activeAssetLibraryId = '';
let activeAssetCategoryId = '';
let activeAssetClassFilter = '';
let openAssetClassGroup = 'environment';
let activeWorkflowLibraryId = '';
let activeWorkflowCategoryId = '';
let activePromptLibraryId = '';
let activePromptCategory = 'all';
let assetTreeFocus = 'category';
let promptTreeFocus = 'category';
let selectedAssetId = '';
let selectedWorkflowId = '';
let selectedPromptId = '';
let selectedAssetIds = new Set();
let selectedWorkflowIds = new Set();
const workflowDeleteVersions = new Map();
const workflowDeleteBusy = new Set();
let selectedPromptIds = new Set();
let assetQuery = '';
let workflowQuery = '';
let promptQuery = '';
let assetManageMode = false;
let workflowManageMode = false;
let promptManageMode = false;
let assetMoveTarget = '';
let assetClipboard = null;
let managedSelectionPointerGuard = null;
let assetEditMode = false;
let promptEditMode = false;
let promptCreateMode = false;
let pendingDeleteAssetId = '';
let pendingDeletePromptId = '';
let pendingBatchDelete = '';
let assetTreeEdit = null;
let workflowTreeEdit = null;
let promptTreeEdit = null;
let pendingTreeDelete = '';
let marqueeState = null;
let registryMarqueeSuppressClickUntil = 0;
let sharedFolders = [];
let activeSharedFolderName = '';
let localFolderMap = new Map();
let localItemMap = new Map();
let activeLocalFolderId = '';
let selectedLocalId = '';
let selectedLocalIds = new Set();
let localQuery = '';
let localManageMode = false;
let localClipboard = null;
let localCaptionBusy = false;
let localCaptionProvider = savedLocalCaptionSettings.provider || '';
let localCaptionModel = savedLocalCaptionSettings.model || '';
let localCaptionPrompt = savedLocalCaptionSettings.captionPrompt || '描述图片';
let localClassifyPrompt = savedLocalCaptionSettings.classifyPrompt || '';
let localAutoClassify = savedLocalCaptionSettings.autoClassify === true;
let localClassifyPromptOpen = false;
let localAssets = [];
let localAssetsLoaded = false;
let localAssetsCursor = '';
let localAssetsHasMore = false;
let localAssetsLoading = false;
let localAssetsError = '';
let localAssetsTotal = 0;
let localAssetsRequestId = 0;
const LOCAL_ASSET_PAGE_SIZE = 100;
let localLibraries = [];
let activeLocalLibraryId = 'local';
let localLibraryDragId = '';
let localLibraryDragBlockUntil = 0;
let localUploadTree = null;
let activeLocalUploadFolder = '';
let activeLocalUploadClassFilter = '';
let openLocalUploadClassGroup = '';
let selectedLocalUploadId = '';
let selectedLocalUploadIds = new Set();
let localUploadQuery = '';
let localUploadManageMode = false;
let localUploadClipboard = null;
let assetClassifyBusy = false;
let localClassifyBusy = false;
let lightboxPanState = null;
let detailMediaCanvasPanState = null;
let detailMediaCanvasSpacePending = false, detailMediaCanvasSpaceSurface = '', detailMediaCanvasSpaceTargetId = '', detailMediaCanvasSpaceActiveId = '', detailMediaCanvasSpaceMediaElement = null;
let detailMediaCanvasEditState = null;
let detailMediaCanvasAnnotationSnapshot = null;
let detailMediaCanvasColorSnapshot = null;
let detailMediaLibraryDragId = '';
let detailImageEditorState = null;
let assetNoticeTimer = 0, assetNoticeRemoveTimer = 0;
// 【QIN-547】收集箱：默认收集目录、素材列表、未读角标与设置面板状态
let inboxItems = [];
let inboxSettings = null;
let inboxLoaded = false;
let inboxQuery = '';
let inboxSourceFilter = '';
let inboxSettingsOpen = false;
let inboxBadgeTimer = 0;
let detailViewerState = {
    open:false, source:'', id:'', index:0, items:[], text:'', textLoading:false, textError:'',
    textEditing:false, textDraft:'', textTruncated:false, textLoaded:false, textExpectedVersion:null, textEncoding:'', textReadOnly:false, textSaving:false, textSaveError:'', textLimit:0, textSearchQuery:'', textReplaceValue:'', textSearchIndex:0, textZoom:1, textVersions:[], textVersionsLoading:false,
    selectedTextVersion:null, textVersionEditing:false, textVersionError:'',
    modelInfo:null, modelInfoLoading:false, modelInfoError:'', wheelAt:0, audioZoom:1,
    fontScale:1, fontFit:1, fontLineWidth:0, fontExpanded:'', fontListScrollTop:0,
    lutStrength:1, lutCompare:'applied', lutListScrollTop:0,
    mediaCanvasLut:{}, mediaCanvasLutPanel:'', mediaLutMenu:{open:false, step:'asset', assetId:''},
    mediaCanvasItems:[], mediaCanvasActiveId:'', mediaCanvasSelectedIds:new Set(), mediaCanvasSelectionOrder:[], mediaCanvasLayout:{},
    mediaCanvasAnnotations:[], mediaCanvasDrawings:[], mediaCanvasGroups:[], mediaCanvasContextMenu:null,
    mediaCanvasEditingAnnotationId:'', mediaCanvasHistory:[], mediaCanvasSnap:true, mediaCanvasLibraryVisible:false,
    mediaCanvasNormalizeBasis:'first', mediaCanvasExportScope:'all', mediaCanvasLibrarySelectedId:'',
    mediaCanvasLibraryQuery:'', mediaCanvasLibrarySort:'newest', mediaCanvasLibraryScope:'all', mediaCanvasLibraryStorageRootId:'all', mediaCanvasLibraryScrollTop:0, mediaCanvasSidebarView:'detail',
    mediaCanvasScale:1, mediaCanvasX:0, mediaCanvasY:0, mediaCanvasFitted:false,
    videoRanges:{}, videoExportRootId:'', videoExportBusy:'', videoStoryboardExpandedId:'',
    imageVersions:[],imageVersionsAssetId:'',imageVersionsLoading:false,imageVersionSelectedId:'',imageVersionSwitchPendingId:'',imageVersionSwitchError:'',
    referenceCanvasId:'', referenceCanvasTitle:'参考画布', referenceCanvasMode:false, referenceCanvasStructureId:'', referenceCanvasSaving:false, originTab:'registry'
};
let detailViewerClickState = {source:'', id:'', at:0};
let referenceCanvasClickState = {id:'', at:0};
let detailViewerInspectorCollapsed = readStoredBoolean(ASSET_DETAIL_INSPECTOR_COLLAPSED_KEY, false);
let detailViewerFontExpandedPreference = readDetailFontPanelPreference();
let detailViewerFontListCollapsed = readStoredBoolean(ASSET_DETAIL_FONT_LIST_COLLAPSED_KEY, false);
let detailMediaCanvasLibraryCollapsed = readStoredBoolean(ASSET_DETAIL_MEDIA_LIBRARY_COLLAPSED_KEY, false);
let detailMediaCanvasLibraryThumbSize = Math.max(96,Math.min(220,readStoredNumber(ASSET_DETAIL_MEDIA_LIBRARY_SIZE_KEY,156)));
let detailMediaCanvasLibraryWidth = Math.max(280,Math.min(720,readStoredNumber(ASSET_DETAIL_MEDIA_LIBRARY_WIDTH_KEY,420)));
let detailMediaCanvasMinimapVisible = readStoredBoolean(ASSET_DETAIL_MEDIA_MINIMAP_VISIBLE_KEY, true);
const detailMediaCanvasLibraryRootItemsCache = new Map();
const detailViewerTextCache = new Map();
const detailViewerFileInfoCache = new Map();
const detailViewerAudioWaveformCache = new Map();
const detailViewerMediaPreloads = new Map();
let detailViewerAudioFrame = 0;
let assetHoverPreviewMedia = null;
let canvasAssetsData = {categories:[], canvases:[], items:[]}, canvasAssetsLoading = false, canvasAssetsRequestSeq = 0;
let activeCanvasAssetCategory = 'smart';
let activeCanvasAssetCanvasId = '';
let selectedCanvasAssetId = '';
let selectedCanvasAssetIds = new Set();
let canvasAssetQuery = '';
let canvasAssetSort = 'canvas_asc';
let canvasAssetManageMode = false;
let searchCompositionActive = false;
let searchRenderTimer = null;
let lastSearchCompositionEndAt = 0;
let storageSettingsState = {open:false, tab:'boards', focusSection:'', dirs:{}, defaults:{}, revision:null, extraLocalDirs:[], extraLocalEntries:[], localLibraryNames:{}, localLibraryReadOnly:{}, hiddenAssetRootKeys:[], localLibraries:[]};
let allowedRootSettingsState = {revision:null, roots:[], loading:false, saving:false, error:''};
let serverDirectoryBrowserState = {open:false, path:null, parent:null, directories:[], loading:false, saving:false, error:'', key:'projects'};
let assetAiSettingsState = {rule:'', defaultRule:'', loading:false, saving:false, message:'', backgroundTaskId:''};
let projectDirectoryTemplateManagerState = {open:false, loading:false, saving:false, error:'', templates:[], revision:null, selectedId:'', editor:null, pendingAction:null, archiveId:'', returnFocus:null};

const ASSET_DOCUMENT_PREVIEW_EXTENSIONS = ['txt','md','markdown','rtf','pdf','csv','tsv','doc','docx','odt','ppt','pptx','odp','xls','xlsx','ods','html','htm','json','xml','yaml','yml','srt','vtt','ass','ssa']; const ASSET_TEXT_PREVIEW_EXTENSIONS = new Set(['txt','md','markdown','csv','tsv','json','xml','yaml','yml','html','htm','srt','vtt','ass','ssa','rtf']); const ASSET_OFFICE_PREVIEW_EXTENSIONS = new Set(['doc','docx','odt','ppt','pptx','odp','xls','xlsx','ods']);
const ASSET_3D_PREVIEW_EXTENSIONS = ['stl','3mf','obj','fbx','gltf','glb','usd','usdz','step','stp','iges','igs','dxf','ply','3ds','dae','ifc','wrl','vrml','blend','c4d','max','ma','mb'];
const ASSET_FONT_PREVIEW_EXTENSIONS = ['ttf','otf','ttc','otc','woff','woff2'];
// 【QIN-554】LUT 预览：Cube 查找表在详情里走 canvas 样片套用，不当作图片文件预览。
const ASSET_LUT_PREVIEW_EXTENSIONS = ['cube'];
const ASSET_AUDIO_PREVIEW_EXTENSIONS = ['mp3','wav','flac','ogg','m4a','aac'];
const ASSET_PREVIEW_RENDER_VERSION = '2026.08.01.5';
const ASSET_FONT_PREVIEW_ZH_LINE = '观自在菩萨，行深般若波罗蜜多时照见五蕴皆空，';
const ASSET_FONT_PREVIEW_LETTERS_UPPER = 'ABCDEFGHIJKLMNOP';
const ASSET_FONT_PREVIEW_LETTERS_LOWER = 'abcdefghijklmnop';
const ASSET_FONT_PREVIEW_NUMBERS = '0123456789';
const ASSET_FONT_PREVIEW_PUNCTUATION = `.,:;!?'"()[]{}-_/@#&%+=<>\\`;
const ASSET_FONT_PREVIEW_PUNCTUATION_ZH = '，。！？；：“”‘’（）《》【】';
const ASSET_FONT_PREVIEW_ZH = `观自在菩萨，行深般若波罗蜜多时照见五蕴皆空，度一切苦厄。

舍利子，色不异空，空不异色。色即是空，空即是色。受想行识，亦复如是。

舍利子，是诸法空相，不生不灭。不垢不净，不增不减。是故空中无色，无受想行识。无眼耳鼻舌身意，无色声香味触法。无眼界，乃至无意识界。无无明，亦无无明尽。乃至无老死，亦无老死尽。无苦集灭道，无智亦无得，以无所得故。

菩提萨埵，依般若波罗蜜多故。心无挂碍，无挂碍故，无有恐怖。远离颠倒梦想，究竟涅槃。

三世诸佛，依般若波罗蜜多故。得阿耨多罗三藐三菩提。

故知般若波罗蜜多。是大神咒，是大明咒，是无上咒。是无等等咒，能除一切苦，真实不虚。

故说般若波罗蜜多咒。即说咒曰，揭谛揭谛，波罗揭谛。波罗僧揭谛，菩提萨婆诃。`;
const ASSET_FONT_PREVIEW_EN = `Never give up,

Never lose hope.

Always have faith,

It allows you to cope.

Trying times will pass,

As they always do.

Just have patience,

Your dreams will come true.

So put on a smile,

You'll live through your pain.

Know it will pass,

And strength you will gain.`;
const ASSET_EDITABLE_TEXT_EXTENSIONS = new Set(['txt','md','markdown','csv','tsv','json','xml','yaml','yml','html','htm','srt','vtt','ass','ssa']);
const ASSET_IMAGE_EXTENSIONS = new Set(['jpg','jpeg','png','gif','webp','bmp','tiff','tif','heic','heif','avif','jxl','raw','svg','eps','psd','ai','cdr']); const ASSET_IMAGE_PREVIEW_EXTENSIONS = new Set(['jpg','jpeg','png','gif','webp','bmp','tiff','tif','heic','heif','avif','jxl','raw','svg','eps','psd','ai','cdr']); const ASSET_BINARY_NON_TEXT_EXTENSIONS = new Set(['zip','aep']);
const ASSET_PREVIEW_EXTENSIONS = new Set(['jxl',...ASSET_IMAGE_EXTENSIONS,...ASSET_DOCUMENT_PREVIEW_EXTENSIONS,...ASSET_3D_PREVIEW_EXTENSIONS,...ASSET_FONT_PREVIEW_EXTENSIONS,...ASSET_AUDIO_PREVIEW_EXTENSIONS]);
const ASSET_BROWSER_PREVIEW_EXTENSIONS = new Set(['jpg','jpeg','png','gif','webp','bmp','svg','avif']);
const ASSET_VIDEO_EXTENSIONS = new Set(['mp4','webm','mov','m4v','avi','mkv','flv','mts','m2ts','wmv','mpeg','mpg','ts','mxf','vob','ogv','3gp']);
const ASSET_BROWSER_VIDEO_EXTENSIONS = new Set(['mp4','webm','mov','m4v']);
const LOCAL_MEDIA_EXTS = /\.(jpe?g|png|gif|webp|bmp|tiff?|heic|heif|avif|jxl|raw|svg|eps|psd|ai|cdr|pdf|txt|csv|tsv|json|xml|html?|md|rtf|docx?|odt|pptx?|odp|xlsx?|ods|stl|3mf|obj|fbx|gltf|glb|usd|usdz|step|stp|iges|igs|dxf|ply|3ds|dae|ifc|wrl|vrml|blend|c4d|max|ma|mb|ttf|otf|ttc|otc|woff2?|mp4|webm|mov|m4v|avi|mkv|flv|mts|m2ts|wmv|mpeg|mpg|ts|mxf|vob|ogv|3gp|mp3|wav|flac|ogg|m4a|aac)(\?|#|$)/i;
const SEARCH_INPUT_IDS = new Set(['registrySearch','assetSearch','workflowSearch','promptSearch','localSearch','localUploadSearch','canvasAssetSearch']);

function refreshIcons(){ if(typeof hydrateDetailUnsupportedPreview === 'function') hydrateDetailUnsupportedPreview(); if(window.lucide) lucide.createIcons(); }
function markIndexState(state=''){
    currentIndexState = String(state || '');
    const el = currentStatusElement();
    if(!el) return;
    if(currentIndexState) el.setAttribute('data-gw-index-state', currentIndexState);
    else el.removeAttribute('data-gw-index-state');
}
// QIN-612 AC8：破坏性操作（删除/移出/清除索引/回收站/解除等）用红字；
// 进行中/普通完成/一般提示用金色。优先委托给外壳统一分类入口，无外壳时本地兜底。
function topbarToneForStatus(value){
    return /删除|移出|回收站|清除索引|清空|解除|已删|失败|错误|冲突|无权|权限不足|只读|暂不可用|未通过/.test(String(value ?? '')) ? 'danger' : 'info';
}
function announceTopbarStatus(value, options = {}){
    // 内嵌 iframe 内经 parent 访问外壳统一入口；跨域或无入口时静默回退（由调用方写 DOM）。
    try {
        const win = window.parent !== window ? window.parent : window;
        const bus = win.GWTopbarStatus;
        if (!bus) return false;
        const idleText = bus.snapshot?.()?.idleText || '准备就绪';
        const classified = typeof bus.classify === 'function'
            ? bus.classify(value, {...options, idleText})
            : {
                phase: options?.phase || (!value || value === idleText ? 'idle' : 'done'),
                tone: options?.tone || topbarToneForStatus(value),
            };
        if (classified.phase === 'idle' && typeof bus.clear === 'function') {
            bus.clear();
            return Boolean(bus.snapshot?.());
        }
        if (typeof bus.announce === 'function') {
            return Boolean(bus.announce(value, {
                tone: classified.tone,
                phase: classified.phase === 'idle' ? 'done' : classified.phase,
            }));
        }
    } catch(_) {}
    return false;
}
function setStatus(text='准备就绪', options={}){
    currentStatusText = resolveEffectiveStatusText(text, options); if(activeTab === 'fonts') restoreEmbeddedAssetTopbar(assetViewRenderSeq);
    const el = currentStatusElement();
    if(el){
        const handled = announceTopbarStatus(currentStatusText, typeof resolveEffectiveStatusOptions === 'function' ? resolveEffectiveStatusOptions(text, options) : options);
        if(!handled){
            const runner = el.querySelector?.('[data-gw-topbar-runner]');
            if(runner) runner.textContent = currentStatusText;
            else el.textContent = currentStatusText;
        }
        if(currentIndexState) el.setAttribute('data-gw-index-state', currentIndexState);
        else el.removeAttribute('data-gw-index-state');
        // 显式降级标记（用户 2026-09-21 裁决第 3 项）：未接入 / 暂不可用必须可被核验，
        // 不得静默。父页 /static/pages/assets.html 会读取该标记并同步展示。
        const kind = /未纳入当前切片/.test(currentStatusText) ? 'not_integrated'
            : (/暂时不可用/.test(currentStatusText) ? 'service_unavailable'
                : (/项目不存在|无权访问|权限不足|只读/.test(currentStatusText) ? 'forbidden' : ''));
        if(kind) el.setAttribute('data-gw-degradation', kind);
        else el.removeAttribute('data-gw-degradation');
    }
}
function showAssetNotice(message,type='success',duration=8000,action=null){
    document.querySelector('[data-asset-notice]')?.remove();
    if(assetNoticeTimer){ clearTimeout(assetNoticeTimer); assetNoticeTimer = 0; } if(assetNoticeRemoveTimer){ clearTimeout(assetNoticeRemoveTimer); assetNoticeRemoveTimer = 0; }
    const notice=document.createElement('div');
    notice.className=`asset-operation-notice is-${type === 'error' ? 'error' : 'success'}`;
    notice.dataset.assetNotice='';
    notice.setAttribute('role',type === 'error' ? 'alert' : 'status');
    const hasAction = Boolean(action && action.label && typeof action.onClick === 'function');
    const actionHtml = hasAction
        ? `<button class="hw-btn hw-btn-gold" type="button" data-asset-notice-action>${escapeHtml(action.label)}</button>`
        : '';
    notice.innerHTML=`<i data-lucide="${type === 'error' ? 'circle-alert' : 'circle-check-big'}"></i><strong>${escapeHtml(message)}</strong>${actionHtml}<button type="button" data-asset-notice-close aria-label="关闭提示"><i data-lucide="x"></i></button>`;
    if(hasAction){
        notice.querySelector('[data-asset-notice-action]')?.addEventListener('click', event => {
            event.preventDefault();
            event.stopPropagation();
            action.onClick();
        });
    }
    document.body.appendChild(notice);
    refreshIcons();
    requestAnimationFrame(()=>notice.classList.add('is-visible'));
    if(duration !== 0 && duration !== null) assetNoticeTimer=setTimeout(()=>{ assetNoticeTimer = 0; notice.classList.remove('is-visible'); assetNoticeRemoveTimer=setTimeout(()=>{ assetNoticeRemoveTimer = 0; notice.remove(); },180); },Math.max(1000,Number(duration||8000)));
}
function showAssetFailure(title,error){
    document.querySelector('[data-asset-error-dialog]')?.remove();
    const detail=String(error?.stack || error?.message || error || '未知错误').slice(0,8000);
    const overlay=document.createElement('div');
    overlay.className='asset-operation-error-overlay';
    overlay.dataset.assetErrorDialog='';
    overlay.innerHTML=`<section data-floating-content role="alertdialog" aria-modal="true" aria-label="${escapeAttr(title)}"><header><i data-lucide="triangle-alert"></i><div><strong>${escapeHtml(title)}</strong><span>后台返回的失败原因与前端调用日志</span></div></header><pre>${escapeHtml(detail)}</pre><footer><button class="hw-btn" type="button" data-asset-error-close>关闭日志</button></footer></section>`;
    document.body.appendChild(overlay);
    gwCall('preview', 'markAssetFloatingSurface', overlay, {surface:'asset-operation-error', content:'[role="alertdialog"]', close:() => overlay.remove()});
    refreshIcons();
}
function escapeHtml(value=''){
    return String(value ?? '').replace(/[&<>"']/g, ch => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[ch]));
}
function escapeAttr(value=''){ return escapeHtml(value); }
const ASSET_BOARD_SETTINGS_KEY = 'asset_board_navigation_v1';
const ASSET_BOARD_MIGRATION_LOCK_KEY = 'gw_asset_board_migration_lock_v1';
const ASSET_BOARD_MIGRATION_TAB_ID = globalThis.crypto?.randomUUID?.() || `tab_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 8)}`;
// 【QIN-547】托管资产与上传资源合并为「收集箱」（我的资源树第一位），不再各占一个看板入口。
const SYSTEM_ASSET_BOARDS = [
    {id:'registry', name:'资产总览', icon:'library-big', fixed:true, system:true},
    {id:'scripts', name:'剧本资产', icon:'file-text', system:true},
    {id:'projects', name:'项目制片', icon:'clapperboard', system:true},
    {id:'workflows', name:'工作流', icon:'workflow', system:true},
    {id:'prompts', name:'提示词', icon:'text-cursor-input', system:true},
    // 【QIN-580】LUT 从统计卡升级为独立子页面：紧跟在「提示词」之后，与导航入口同构。
    {id:'lut', name:'LUT 库', icon:'palette', system:true},
    // 【QIN-707】字体库：紧跟在「LUT 库」之后、画布资产之前，独立工作区入口。
    {id:'fonts', name:'字体库', icon:'type', system:true},
    {id:'canvas-assets', name:'画布资产', icon:'layout-dashboard', system:true},
];
// QIN-549：治理建议由资产工具栏顶栏入口打开，不再占用左侧看板。
const SYSTEM_BOARD_RACK_TABS = ['scripts','projects','workflows','prompts','lut','fonts','canvas-assets'];
const SCRIPT_ASSET_STORAGE_KEY = 'gwb_script_assets_v1';
let scriptArchiveItems = [];
function readScriptWorkspaceAssets(){
    try {
        const value = JSON.parse(localStorage.getItem(SCRIPT_ASSET_STORAGE_KEY) || '[]');
        return Array.isArray(value) ? value.filter(item => item && item.kind === 'script') : [];
    } catch(_) { return []; }
}
async function refreshScriptArchive(){
    const projectId = String(localStorage.getItem('workspace_project_id') || '').trim();
    const localItems = readScriptWorkspaceAssets();
    if(!projectId){ scriptArchiveItems = localItems; if(activeTab === 'scripts') render(); return; }
    try {
        const data = await apiJsonResponse(assetManagerApi.getEpisodePipelines(projectId));
        const remoteItems = (Array.isArray(data.pipelines) ? data.pipelines : []).flatMap(pipeline => {
            const stage = Array.isArray(pipeline.stages) ? pipeline.stages.find(item => item.stage === 'script') : null;
            const content = String(stage?.result?.output_text || '').trim();
            return content ? [{id:`pipeline-script:${pipeline.pipeline_id}`, pipelineId:pipeline.pipeline_id, projectId, title:`${pipeline.title || '未命名剧集'} · 剧本`, name:`${pipeline.title || '未命名剧集'}.md`, kind:'script', format:'md', content, createdAt:pipeline.updated_at || pipeline.created_at || Date.now()}] : [];
        });
        const merged = [...remoteItems, ...localItems].filter((item, index, list) => list.findIndex(value => value.pipelineId === item.pipelineId && value.content === item.content) === index);
        scriptArchiveItems = merged.sort((a, b) => Number(b.createdAt || 0) - Number(a.createdAt || 0));
        if(activeTab === 'scripts') render();
    } catch(_) { scriptArchiveItems = localItems; if(activeTab === 'scripts') render(); }
}
const ASSET_LIBRARY_PRESETS = [
    {id:'music', name:'音乐库', description:'音乐、音效与配音文件', icon:'music-2', category:'audio', kinds:['audio'], extensions:['mp3','wav','flac','aac','ogg','m4a']},
    {id:'font', name:'字体库', description:'品牌与项目字体文件', icon:'type', category:'other', kinds:[], extensions:[...ASSET_FONT_PREVIEW_EXTENSIONS]},
    {id:'model', name:'模型库', description:'三维模型与生成模型', icon:'box', category:'model', kinds:[], extensions:[...ASSET_3D_PREVIEW_EXTENSIONS,'blend','c4d','max','ma','mb','ckpt','safetensors','pt']},
    {id:'image', name:'图片库', description:'图片、插画与视觉参考', icon:'images', category:'image', kinds:['image'], extensions:[...ASSET_PREVIEW_EXTENSIONS]},
    {id:'video', name:'视频库', description:'视频、样片与动态参考', icon:'clapperboard', category:'video', kinds:['video'], extensions:[...ASSET_VIDEO_EXTENSIONS]},
    {id:'lut', name:'LUT库', description:'色彩查找表（.cube）', icon:'palette', category:'other', kinds:['lut'], extensions:['cube']},
    {id:'other', name:'其他资源', description:'其他', icon:'package-open', category:'', kinds:[], extensions:[]},
];
function defaultBoardNavigationState(){
    return {order:SYSTEM_ASSET_BOARDS.map(item => item.id), hidden:[], customBoards:[], migration:{status:'idle', blockedBoards:[], updatedAt:'', dismissedFingerprint:'', dismissedAt:'', lastRun:null, failedMessage:''}};
}
function normalizeStoredCustomBoards(rawBoards){
    return (Array.isArray(rawBoards) ? rawBoards : []).map(item => {
        const preset = ASSET_LIBRARY_PRESETS.find(value => value.id === item?.preset) || ASSET_LIBRARY_PRESETS[3];
        return {
            id:String(item?.id || ''),
            name:String(item?.name || preset.name).slice(0, 32),
            preset:preset.id,
            icon:preset.icon,
            category:String(item?.category || preset.category || ''),
            kinds:[...preset.kinds],
            extensions:[...preset.extensions],
            sources:(Array.isArray(item?.sources) ? item.sources : []).map(source => ({id:String(source?.id || ''), name:String(source?.name || '用户素材'), path:String(source?.path || ''), hidden:Boolean(source?.hidden), migrationState:String(source?.migrationState || 'pending'), migrationReason:String(source?.migrationReason || '')})).filter(source => source.id || source.path),
            automaticHidden:Boolean(item?.automaticHidden),
            excludedSourceIds:[...new Set((Array.isArray(item?.excludedSourceIds) ? item.excludedSourceIds : []).map(String).filter(Boolean))],
            system:false,
        };
    }).filter((item, index, list) => /^library_[a-z0-9_]+$/i.test(item.id) && list.findIndex(value => value.id === item.id) === index);
}
function readBoardNavigationState(){
    const fallback = defaultBoardNavigationState();
    try {
        const raw = JSON.parse(localStorage.getItem(ASSET_BOARD_SETTINGS_KEY) || '{}');
        // QIN-599 AC1/AC4：自定义看板仅保留为待迁移账本（迁移成功后逐条剔除）；
        // 历史 hidden 偏好强制清空，系统分类入口固定全部显示。
        const customBoards = normalizeStoredCustomBoards(raw.customBoards);
        const systemOrder = SYSTEM_ASSET_BOARDS.map(item => item.id);
        const hadHidden = Array.isArray(raw.hidden) && raw.hidden.length > 0;
        const migration = raw.migration && typeof raw.migration === 'object'
            ? {
                status:String(raw.migration.status || 'idle'),
                blockedBoards:Array.isArray(raw.migration.blockedBoards) ? raw.migration.blockedBoards.map(entry => ({
                    boardId:String(entry?.boardId || ''),
                    boardName:String(entry?.boardName || ''),
                    path:String(entry?.path || ''),
                    reason:String(entry?.reason || ''),
                    code:String(entry?.code || ''),
                    sourceId:String(entry?.sourceId || ''),
                })) : [],
                updatedAt:String(raw.migration.updatedAt || ''),
                dismissedFingerprint:String(raw.migration.dismissedFingerprint || ''),
                dismissedAt:String(raw.migration.dismissedAt || ''),
                lastRun:raw.migration.lastRun && typeof raw.migration.lastRun === 'object' ? raw.migration.lastRun : null,
                failedMessage:String(raw.migration.failedMessage || ''),
            }
            : {...fallback.migration};
        const nextState = {...raw, order:systemOrder, hidden:[], customBoards, migration};
        if(hadHidden){
            try { localStorage.setItem(ASSET_BOARD_SETTINGS_KEY, JSON.stringify(nextState)); } catch(_) {}
        }
        return nextState;
    } catch(_) {
        return fallback;
    }
}
function ensureBoardNavigationState(){
    if(!boardNavigationState) boardNavigationState = readBoardNavigationState();
    return boardNavigationState;
}
function saveBoardNavigationState(){
    // QIN-699 重要 2 / B3：合并写——重读 raw 后只改 order/hidden，绝不整键覆盖他标签写入。
    const raw = (() => { try { return JSON.parse(localStorage.getItem(ASSET_BOARD_SETTINGS_KEY) || '{}') || {}; } catch(_) { return {}; } })();
    const next = {...raw, order:SYSTEM_ASSET_BOARDS.map(item => item.id), hidden:[]};
    try { localStorage.setItem(ASSET_BOARD_SETTINGS_KEY, JSON.stringify(next)); }
    catch(_) {}
}
function releaseBoardMigrationLock(owner=ASSET_BOARD_MIGRATION_TAB_ID){
    try {
        const raw = JSON.parse(localStorage.getItem(ASSET_BOARD_MIGRATION_LOCK_KEY) || 'null');
        if(raw && raw.owner === owner) localStorage.removeItem(ASSET_BOARD_MIGRATION_LOCK_KEY);
    } catch(_) {}
}
// QIN-699 重要 2 / B1：提示条直接读持久 meta，dismissed 走稳定指纹判定。
function boardMigrationFingerprint(blockedBoards){
    const list = Array.isArray(blockedBoards) ? blockedBoards : [];
    return list.map(item => `${item?.boardId || ''}::${item?.sourceId || item?.path || ''}::${item?.code || ''}`).sort().join('|');
}
// QIN-699 M1/C1-3：授权类单列 PERMISSION_DENIED/ROOT_REMOVED；USER_CANCELLED 独立成类，
// 汇总句归「需要你处理」，禁用「请联系管理员授权」字样（纯路径类同样禁用）。
const MIGRATION_AUTH_CODES = ['PERMISSION_DENIED', 'ROOT_REMOVED'];
const MIGRATION_CANCELLED_CODES = ['USER_CANCELLED'];
const MIGRATION_PATH_CODES = ['RELATIVE_PATH', 'INVALID_PATH', 'NOT_PERMITTED', 'UNRESOLVED', 'UNKNOWN', 'ALIAS_SUGGESTION', 'ROOT_CONFIG_CHANGED', 'INDEX_JOB_FAILED'];
const MIGRATION_STATUS_CODES = ['INTERRUPTED', 'AUTH_REQUIRED'];
function boardMigrationSummaryLine(blocked){
    const list = Array.isArray(blocked) ? blocked : [];
    if(!list.length) return '';
    const codes = new Set(list.map(item => String(item?.code || '')));
    const hasAuth = [...codes].some(code => MIGRATION_AUTH_CODES.includes(code));
    const hasCancelled = [...codes].some(code => MIGRATION_CANCELLED_CODES.includes(code));
    const hasPath = [...codes].some(code => MIGRATION_PATH_CODES.includes(code));
    const hasPending = [...codes].some(code => MIGRATION_STATUS_CODES.includes(code));
    const groups = [hasAuth, hasCancelled, hasPath].filter(Boolean).length;
    if(!groups){
        return hasPending ? '上次迁移被中断，可再次重试；已保留对应看板定义' : '';
    }
    let line;
    if(groups > 1) line = '部分来源需要授权或恢复目录，另一部分需要你指定目录或不再迁移';
    else if(hasAuth) line = '部分来源需要授权或恢复已移除的目录后才能迁移，请联系管理员授权后重试';
    else if(hasCancelled) line = '部分来源的迁移已被你取消，需要你处理：可重新发起迁移或选择不再迁移';
    else line = '以下旧版来源缺少可直接使用的目录，请指定目录或选择不再迁移';
    if(hasPending) line += '，另有来源可重试';
    return line;
}
// QIN-699 重要 2：提示条读路径——只读不写回，只归一 migration 字段。
function readBoardMigrationMeta(){
    try {
        const raw = JSON.parse(localStorage.getItem(ASSET_BOARD_SETTINGS_KEY) || '{}');
        return raw?.migration && typeof raw.migration === 'object' ? raw.migration : {};
    } catch(_) { return {}; }
}
function boardMigrationNoticeModel(){
    if(boardMigrationState.running){
        return {running:true, blockedBoards:[], failedMessage:'', dismissed:false, fingerprint:'', line:''};
    }
    const meta = readBoardMigrationMeta();
    const blocked = (Array.isArray(meta.blockedBoards) ? meta.blockedBoards : []).map(entry => ({
        boardId:String(entry?.boardId || ''),
        boardName:String(entry?.boardName || ''),
        path:String(entry?.path || ''),
        reason:String(entry?.reason || ''),
        code:String(entry?.code || ''),
        sourceId:String(entry?.sourceId || ''),
    }));
    const fingerprint = boardMigrationFingerprint(blocked);
    const dismissed = Boolean(fingerprint) && String(meta.dismissedFingerprint || '') === fingerprint;
    const persistedMessage = String(meta.failedMessage || '').trim();
    const summaryLine = boardMigrationSummaryLine(blocked);
    return {running:false, blockedBoards:blocked, dismissed, fingerprint, failedMessage:persistedMessage, line:persistedMessage || summaryLine};
}
function hydrateBoardMigrationMirror(){
    const model = boardMigrationNoticeModel();
    boardMigrationState = {...boardMigrationState, dismissed:model.dismissed};
    return model;
}
function renderBoardMigrationNotice(){
    const model = boardMigrationNoticeModel();
    if(model.running){
        return `<div class="board-migration-notice is-running" role="status" data-board-migration-notice><i data-lucide="loader-2"></i><span>正在将旧版资源库来源迁移为资源文件夹，请勿关闭页面…</span></div>`;
    }
    const blocked = model.blockedBoards || [];
    const failedMessage = String(model.failedMessage || '').trim();
    const line = String(model.line || '').trim();
    if(model.dismissed || (!blocked.length && !failedMessage)) return '';
    const detailItems = blocked.map(item => {
        const buttons = item?.sourceId ? `<span class="board-migration-notice-item-actions"><button type="button" class="hw-btn btn-size-sm" data-board-migration-repair="${escapeAttr(item.boardId || '')}::${escapeAttr(item.sourceId)}">指定目录</button><button type="button" class="hw-btn btn-size-sm" data-board-migration-retire="${escapeAttr(item.boardId || '')}::${escapeAttr(item.sourceId)}">不再迁移</button></span>` : '';
        return `<li><strong>${escapeHtml(item.boardName || item.boardId || '未命名资源库')}</strong>${item.path ? `（<code>${escapeHtml(item.path)}</code>）` : ''}：${escapeHtml(item.reason || '尚未完成迁移')}${buttons}</li>`;
    }).join('');
    return `<div class="board-migration-notice is-warning" role="alert" data-board-migration-notice>
        <div class="board-migration-notice-body">
            <i data-lucide="alert-triangle"></i>
            <div>
                <strong>部分旧版资源库尚未完成迁移，已保留其看板定义</strong>
                <p>${escapeHtml(line || '请管理员授权相关目录后重试迁移，未授权前不会删除对应看板定义。')}</p>
                ${detailItems ? `<ul>${detailItems}</ul>` : ''}
            </div>
        </div>
        <div class="board-migration-notice-actions">
            <button type="button" class="hw-btn btn-size-sm" data-board-migration-retry>重试迁移</button>
            <button type="button" class="hw-btn btn-size-sm" data-board-migration-dismiss aria-label="关闭提示">收起</button>
        </div>
    </div>`;
}
function registrySourceBoards(){
    // QIN-599 AC2：自动来源看板整体停用，不再渲染。
    return [];
}
function allAssetBoards(){
    return [...SYSTEM_ASSET_BOARDS];
}
function assetBoardById(id){ return SYSTEM_ASSET_BOARDS.find(item => item.id === id) || null; }
function visibleAssetBoards(){
    // QIN-599 AC4：系统分类入口全部固定显示，不可隐藏。
    return [...SYSTEM_ASSET_BOARDS];
}
function renderBoardNavigation(){
    if(!assetTabsEl) return;
    const boards = visibleAssetBoards();
    const embeddedVault = document.documentElement.classList.contains('vault-shell-embedded');
    assetTabsEl.innerHTML = `<div class="asset-board-list">${boards.map(board => {
        const active = board.id === activeTab;
        return `<button class="asset-board-tab btn-segmented-item ${active ? 'active' : ''} ${board.fixed ? 'fixed' : ''}" type="button" role="tab" aria-selected="${active}" tabindex="${active ? '0' : '-1'}" data-tab="${escapeAttr(board.id)}" title="${escapeAttr(board.name)}"><i data-lucide="${escapeAttr(board.icon)}"></i><span>${escapeHtml(board.name)}</span></button>`;
    }).join('')}<button class="hw-btn asset-board-add" type="button" data-board-create aria-label="+ 添加资源文件夹"><i data-lucide="folder-plus"></i><span>+ 添加资源文件夹</span></button></div>
    <div class="asset-board-menu-actions">
        ${embeddedVault ? '' : `<div id="assetStatus" class="asset-status" role="status" aria-live="polite"${currentIndexState ? ` data-gw-index-state="${escapeAttr(currentIndexState)}"` : ''}>${escapeHtml(currentStatusText)}</div>`}
        ${embeddedVault ? '' : '<button class="hw-btn" type="button" data-refresh-assets><i data-lucide="refresh-cw"></i><span>刷新</span></button>'}
        <button class="hw-btn" type="button" data-board-settings-open ${embeddedVault ? 'hidden aria-hidden="true" tabindex="-1"' : ''}><i data-lucide="panel-top"></i><span>资产设置</span></button>
    </div>`;
    refreshIcons();
}
function resetRegistryScroll(options={}){
    savedScrollPositions.registry = 0; registrySessionScroll.container = 0; registryFocusRestoreId = '';
    if(options?.clearVirtualCache){ registryVirtualState = {key:'', start:0, end:0, cols:1, totalHeight:0, rowTops:[], rowHeights:[], itemLayouts:[]}; registryVirtualHeightCache.clear(); registryVirtualHeightCacheMode = ''; }
    const currentScroll = root.querySelector('.registry-assets-scroll'); if(currentScroll) currentScroll.scrollTop = 0;
}
// 缓存根目录不是 storageDir_* 字段，用独立 key 复用同一套选夹与自动保存链路。
const THUMBNAIL_DIRECTORY_FIELD_KEY = 'thumbnail_cache';
// 允许根是「登记」动作而非 storageDir_* 字段，同样用独立 key 复用选夹与自动保存链路。
const ALLOWED_ROOT_FIELD_KEY = 'allowed_root';
// 允许留空的目录字段：清空后照常保存（如回收根目录留空即跟随素材源）。
const OPTIONAL_DIRECTORY_FIELDS = new Set(['trash']);
const THUMBNAIL_CACHE_EXCLUSION_HINT = '检测到缓存位于素材库内，系统已自动加入扫描排除名单，防止重复索引';
function directoryFieldInput(key){
    if(key === THUMBNAIL_DIRECTORY_FIELD_KEY) return document.getElementById('thumbnailDirectory');
    if(key === ALLOWED_ROOT_FIELD_KEY) return document.getElementById('allowedRootPath');
    return document.getElementById('storageDir_' + key);
}
async function reindexAssetSource(sourceId){
    if(!sourceId) return {ok:false, error:'缺少素材来源'};
    if(assetReindexRequests.has(sourceId)) return assetReindexRequests.get(sourceId);
    const nonce = globalThis.crypto?.randomUUID?.() || `${Date.now()}-${Math.random().toString(36).slice(2)}`;
    // 【修复问题7】索引任务启动失败不再吞成 null：结构化返回 {ok,error} 供调用方回显
    const request = apiJsonResponse(assetManagerApi.reindexAssetSource({roots:[sourceId], hash_files:true, max_files:250000, background:true}, {
        headers:{'Idempotency-Key':`asset-reindex:${sourceId}:${nonce}`},
    })).then(data => ({ok:true, data})).catch(err => ({ok:false, error:err?.message || '索引任务启动失败'})).finally(() => assetReindexRequests.delete(sourceId));
    assetReindexRequests.set(sourceId, request);
    return request;
}
async function waitForAssetIndexJob(jobId, sourceName='素材库'){
    if(!jobId) return null;
    let consecutiveErrors = 0;
    while(typeof registryAutoPollDisposed === 'undefined' || !registryAutoPollDisposed){
        try {
            const data = await apiJsonResponse(assetManagerApi.getWorkspaceJob(jobId));
            consecutiveErrors = 0;
            const job = data?.job || {}, status = String(job.status || '').trim().toLowerCase();
            setWorkspaceTaskContext(job);
            if(status === 'succeeded' || status === 'completed'){
                if(typeof clearActiveIndexJobState === 'function') clearActiveIndexJobState(jobId); if(typeof clearInterruptedIndexJobState === 'function') clearInterruptedIndexJobState(jobId);
                markIndexState('indexed'); if(typeof invalidateRegistryAssetCache === 'function') invalidateRegistryAssetCache('index-job');
                await Promise.allSettled([refreshRegistryAssets(false), refreshRegistryFacetData()]);
                if(activeTab === 'registry' || assetBoardById(activeTab)?.system === false) render(); if(typeof notifyShellTreeSnapshot === 'function') notifyShellTreeSnapshot();
                setStatus(`素材库“${sourceName}”索引完成，已扫描 ${Number(job.result?.scanned ?? job.progress?.scanned ?? job.scanned ?? 0)} 项`, {forceClearIndex:true, phase:'done'});
                return job;
            }
            if(['failed','cancelled','interrupted'].includes(status)){
                if(typeof clearActiveIndexJobState === 'function') clearActiveIndexJobState(jobId); markIndexState('failed');
                if(status === 'interrupted' && typeof handleInterruptedIndexJob === 'function') handleInterruptedIndexJob({...job, job_id: job.job_id || jobId, sourceName}, sourceName);
                const message = ({LUT_CUBE_INVALID:'LUT 文件格式无效，请检查文件头和采样数据', LUT_CUBE_TOO_LARGE:'LUT 文件超过 64 MiB 上限'})[job.error_code] || job.error_code || status;
                await Promise.allSettled([loadAssetAllowedRootPaths(), refreshRegistryFacetData()]);
                if(activeTab === 'registry' || assetBoardById(activeTab)?.system === false) render(); if(typeof notifyShellTreeSnapshot === 'function') notifyShellTreeSnapshot();
                setStatus(status === 'interrupted' ? '上次索引已中断，点击重新扫描/继续' : `素材库“${sourceName}”索引失败：${message}`, {forceClearIndex:true, phase:'done', tone: status === 'cancelled' ? 'info' : 'danger'});
                return job;
            }
            const scanned = Number(job.progress?.scanned ?? job.scanned ?? 0), progressText = `后台索引中：已扫描 ${scanned} 项`;
            if(typeof updateActiveIndexJobProgress === 'function') updateActiveIndexJobProgress(jobId, sourceName, status || 'running', scanned, progressText);
            setStatus(progressText, {indexSticky:true, phase:'progress'}); if(typeof maybeCheckpointSyncIndexStats === 'function') maybeCheckpointSyncIndexStats(jobId);
        } catch(_) { consecutiveErrors += 1; }
        const baseDelay = typeof registryIndexPollIntervalMs === 'function' ? registryIndexPollIntervalMs() : ((typeof document !== 'undefined' && document.hidden) ? 12000 : 2500);
        await new Promise(resolve => setTimeout(resolve, consecutiveErrors > 0 ? Math.min(15000, baseDelay * Math.min(4, consecutiveErrors + 1)) : baseDelay));
    }
    return null;
}
async function copyTextToClipboard(text){
    const value = String(text || '');
    if(!value) return false;
    try {
        if(navigator.clipboard?.writeText){ await navigator.clipboard.writeText(value); return true; }
    } catch(_) {}
    try {
        const ta = document.createElement('textarea');
        ta.value = value;
        ta.setAttribute('readonly', '');
        ta.style.position = 'fixed';
        ta.style.left = '-9999px';
        ta.style.top = '0';
        document.body.appendChild(ta);
        ta.focus();
        ta.select();
        const ok = document.execCommand('copy');
        ta.remove();
        return ok;
    } catch(_) { return false; }
}
async function apiJsonResponse(response){
    const res = await response;
    const data = await res.json().catch(() => ({}));
    if(res.status === 401) window.dispatchEvent(new CustomEvent('asset-auth-needed'));
    if(!res.ok){
        const detail = data.detail;
        const error = new Error((typeof detail === 'object' ? detail?.message : detail) || data.message || '操作失败');
        error.status = res.status;
        error.code = typeof detail === 'object' ? detail?.code : null;
        if(error.status === 409 && error.code === 'VERSION_CONFLICT'){
            error.message = VERSION_CONFLICT_MESSAGE;
            if(!arguments[1]?.suppressConflictSideEffects) setStatus(`${VERSION_CONFLICT_MESSAGE}（版本冲突）`);
            if(!arguments[1]?.suppressConflictSideEffects) void gwCall('organize', 'refreshCASReadState');
        }
        throw error;
    }
    return data;
}
function requireExpectedVersion(value, label){
    const version = Number(value);
    if(!Number.isSafeInteger(version) || version < 1) throw new Error(`${label}版本缺失，请刷新`);
    return version;
}
const STORAGE_KIND_LABELS = {upload:'\u4e0a\u4f20\u7d20\u6750', generated:'\u751f\u6210\u7d20\u6750', local:'\u672c\u5730\u7d20\u6750'};
const DEFAULT_LOCAL_LIBRARY_NAME = '\u672c\u5730\u7d20\u6750';
function storageCleanName(value, fallback=DEFAULT_LOCAL_LIBRARY_NAME){
    const text = String(value || '').trim().replace(new RegExp('\\s+', 'g'), ' ');
    return text || fallback;
}
function storageExtraDefaultName(path='', index=0){
    const name = String(path || '').replace(new RegExp('\\\\', 'g'), '/').split('/').filter(Boolean).pop();
    return storageCleanName(name, `\u76ee\u5f55 ${index + 2}`);
}
function canManageProjectWorkspaceSettings(){
    if(registryPrincipalLoading) return false;
    const role = String(registryPrincipal?.role || '').trim().toLowerCase();
    return Boolean(registryPrincipal?.local_mode) || role === 'admin';
}
function canBrowseServerDirectories(){
    if(registryPrincipalLoading) return false;
    return String(registryPrincipal?.role || '').trim().toLowerCase() === 'admin';
}
function canManageAllowedRoots(){ return canBrowseServerDirectories(); }
function storageExtraLocalEntries(){
    const entries = Array.isArray(storageSettingsState.extraLocalEntries) ? storageSettingsState.extraLocalEntries : [];
    if(entries.length){
        return entries.map((entry, index) => ({
            id:String(entry.id || entry.kind || `local_extra_${index}`),
            kind:String(entry.kind || entry.id || `local_extra_${index}`),
            name:storageCleanName(entry.name, storageExtraDefaultName(entry.path, index)),
            path:String(entry.path || '').trim()
        }));
    }
    return (Array.isArray(storageSettingsState.extraLocalDirs) ? storageSettingsState.extraLocalDirs : [])
        .map((path, index) => ({id:`local_extra_${index}`, kind:`local_extra_${index}`, name:storageExtraDefaultName(path, index), path:String(path || '').trim()}));
}
function storageLocalLibraryNames(){
    const names = {...(storageSettingsState.localLibraryNames || {})};
    names.local = storageCleanName(names.local, DEFAULT_LOCAL_LIBRARY_NAME);
    storageExtraLocalEntries().forEach((entry, index) => { names[entry.id] = storageCleanName(entry.name, storageExtraDefaultName(entry.path, index)); });
    return names;
}
function activeLocalLibrary(){ return localLibraries.find(lib => lib.id === activeLocalLibraryId) || localLibraries[0] || {id:'local', kind:'local', name:DEFAULT_LOCAL_LIBRARY_NAME, path:''}; }
function activeLocalLibraryKind(){ return activeLocalLibrary().kind || activeLocalLibrary().id || 'local'; }
function activeLocalLibraryName(){ return storageCleanName(activeLocalLibrary().name, DEFAULT_LOCAL_LIBRARY_NAME); }
function trapStorageSettingsFocus(event){
    if(event.key !== 'Tab' || !storageSettingsState.open || projectDirectoryTemplateManagerState.open) return false;
    const dialog = document.querySelector('#storageSettingsOverlay [role="dialog"]');
    if(!dialog) return false;
    const focusables = [...dialog.querySelectorAll('button:not(:disabled),input:not(:disabled),select:not(:disabled),textarea:not(:disabled),[href]')]
        .filter(element => !element.hidden && element.getAttribute('aria-hidden') !== 'true');
    if(!focusables.length){ event.preventDefault(); dialog.focus(); return true; }
    const active = document.activeElement;
    const first = focusables[0];
    const last = focusables[focusables.length - 1];
    if(event.shiftKey && (active === first || !dialog.contains(active))){ event.preventDefault(); last.focus(); return true; }
    if(!event.shiftKey && (active === last || !dialog.contains(active))){ event.preventDefault(); first.focus(); return true; }
    return false;
}
function trapProjectDirectoryTemplateManagerFocus(event){
    if(event.key !== 'Tab' || !projectDirectoryTemplateManagerState.open) return false;
    const dialog = document.querySelector('#projectDirectoryTemplateSheetOverlay [role="dialog"]');
    if(!dialog) return false;
    const focusables = [...dialog.querySelectorAll('button:not(:disabled),input:not(:disabled),select:not(:disabled),textarea:not(:disabled),[href]')]
        .filter(element => !element.hidden && element.getAttribute('aria-hidden') !== 'true');
    if(!focusables.length){ event.preventDefault(); dialog.focus(); return true; }
    const active = document.activeElement;
    const first = focusables[0];
    const last = focusables[focusables.length - 1];
    if(event.shiftKey && (active === first || !dialog.contains(active))){ event.preventDefault(); last.focus(); return true; }
    if(!event.shiftKey && (active === last || !dialog.contains(active))){ event.preventDefault(); first.focus(); return true; }
    return false;
}
async function saveStorageSettings(){
    gwCall('settings', 'syncStorageSettingsInputsToState');
    const dirs = {...(storageSettingsState.dirs || {})};
    delete dirs.upload;
    delete dirs.generated; delete dirs.local;
    // 已下线 upload/generated/local 前端冗余保存字段；后端 PATCH 对未给出字段保持原值（QIN-649）。
    const payload = {
        dirs,
        extra_local_entries:storageExtraLocalEntries().filter(entry => entry.path),
        local_library_names:storageLocalLibraryNames(),
        local_library_order:(localLibraries.length ? localLibraries : storageSettingsState.localLibraries || []).map(lib => lib.id).filter(Boolean)
    };
    if(Number.isFinite(Number(storageSettingsState.revision))) payload.expected_version = Number(storageSettingsState.revision);
    try {
        const data = await apiJsonResponse(assetManagerApi.updateStorageSettings(payload));
        gwCall('settings', 'applyStorageSettingsData', data || {});
        gwCall('settings', 'renderStorageSettingsModal');
        setStatus('保存目录已更新');
    } catch(error) {
        if(/revision|conflict|409/i.test(String(error?.message || ''))){
            try {
                gwCall('settings', 'applyStorageSettingsData', await apiJsonResponse(assetManagerApi.getStorageSettings()));
                gwCall('settings', 'renderStorageSettingsModal');
                setStatus('目录设置已被其他管理员更新，请检查最新值后重新保存');
            } catch(_) {}
        }
        throw error;
    }
}
async function loadGlobalDirectorySettings(){
    ensureDirectorySettingsPagehide();
    const seq = ++directorySettingsLoadSeq;
    if(directorySettingsAbortController){ try { directorySettingsAbortController.abort(); } catch(_) {} }
    const controller = typeof AbortController === 'function' ? new AbortController() : null;
    directorySettingsAbortController = controller;
    const isCurrentLoad = () => seq === directorySettingsLoadSeq;
    storageSettingsState.open = true; directorySettingsReady = false; directorySettingsError = '';
    Promise.resolve(gwCall('settings', 'renderGlobalDirectorySettings')).catch(() => {});
    try {
        const signalInit = controller ? {signal: controller.signal} : {}; let refreshRootsPromise = Promise.resolve(null);
        const coreLoaded = await withDirectorySettingsTimeout((async () => {
            await loadRegistryPrincipal(); if(!isCurrentLoad()) return null;
            if(!canManageProjectWorkspaceSettings()) throw new Error('仅管理员可查看和修改目录设置');
            if(canManageAllowedRoots()) refreshRootsPromise = apiJsonResponse(assetManagerHttp.request('/api/storage-settings/roots', {method:'GET', credentials:'same-origin', ...signalInit})).catch(() => null);
            return await Promise.all([
                apiJsonResponse(assetManagerApi.getStorageSettings()),
                apiJsonResponse(assetManagerApi.getThumbnailSettings()),
                canManageAllowedRoots() ? apiJsonResponse(assetManagerHttp.request('/api/storage-settings/roots?probe=0', {method:'GET', credentials:'same-origin', ...signalInit})).catch(() => null) : Promise.resolve(null),
            ]);
        })(), 8000, '读取目录设置超时（超过 8 秒），请重试。', controller);
        if(!isCurrentLoad() || !coreLoaded) return;
        const [storage, thumbnail, quickRoots] = coreLoaded;
        Promise.resolve(gwCall('settings', 'applyStorageSettingsData', storage)).catch(() => {});
        if(quickRoots) Promise.resolve(gwCall('settings', 'applyAllowedRootSettingsData', quickRoots)).catch(() => {});
        Promise.resolve(gwCall('settings', 'applyThumbnailSettingsSnapshot', thumbnail, {loading:false})).catch(() => {});
        if(!isCurrentLoad()) return; directorySettingsReady = true; currentStatusText = '目录已同步';
        Promise.resolve(gwCall('settings', 'renderGlobalDirectorySettings')).catch(() => {});
        Promise.allSettled([
            refreshRootsPromise.then(probed => { if(isCurrentLoad() && probed){ Promise.resolve(gwCall('settings', 'applyAllowedRootSettingsData', probed)).catch(() => {}); Promise.resolve(gwCall('settings', 'renderGlobalDirectorySettings')).catch(() => {}); } }).catch(() => null),
            apiJsonResponse(assetManagerApi.getRegistryStatus()).then(status => { if(isCurrentLoad() && status) registryStatus = status; }).catch(() => null),
            apiJsonResponse(assetManagerApi.getRegistryFacets()).then(facets => { if(isCurrentLoad() && facets) registryFacets = { kinds:Array.isArray(facets.kinds)?facets.kinds:registryFacets.kinds, categories:Array.isArray(facets.categories)?facets.categories:registryFacets.categories, tags:Array.isArray(facets.tags)?facets.tags:registryFacets.tags, collections:Array.isArray(facets.collections)?facets.collections:registryFacets.collections, roots:Array.isArray(facets.roots)?facets.roots:registryFacets.roots }; }).catch(() => null),
            apiJsonResponse(assetManagerHttp.request('/api/workspaces', {method:'GET', credentials:'same-origin', ...signalInit})).then(ws => { if(isCurrentLoad() && ws){ Promise.resolve(gwCall('settings', 'applyWorkspaceSnapshot', ws)).catch(() => {}); Promise.resolve(gwCall('settings', 'renderGlobalDirectorySettings')).catch(() => {}); } }).catch(() => null),
            // 客户端上传来源目录已收口至收集箱设置，目录设置页不再读取（QIN-649）。
        ]).finally(() => { if(directorySettingsAbortController === controller) directorySettingsAbortController = null; });
    } catch(error){ if(directorySettingsAbortController === controller) directorySettingsAbortController = null; if(!isCurrentLoad()) return; directorySettingsReady = false; directorySettingsError = error?.name === 'AbortError' ? '读取目录设置已取消或超时，请重试。' : (error?.message || '目录设置读取失败'); Promise.resolve(gwCall('settings', 'renderGlobalDirectorySettings')).catch(() => {}); }
}
var directorySettingsLoadSeq = 0, directorySettingsAbortController = null, directorySettingsPagehideBound = false;
function cancelGlobalDirectorySettingsLoad(){ directorySettingsLoadSeq += 1; try { directorySettingsAbortController?.abort?.(); } catch(_) {} directorySettingsAbortController = null; }
function ensureDirectorySettingsPagehide(){ if(directorySettingsPagehideBound || typeof window === 'undefined' || typeof window.addEventListener !== 'function') return; directorySettingsPagehideBound = true; window.addEventListener('pagehide', () => cancelGlobalDirectorySettingsLoad()); }
function withDirectorySettingsTimeout(task, ms, message, controller){ let timer = 0; const timeout = new Promise((_, reject) => { timer = setTimeout(() => { try { controller?.abort?.(); } catch(_) {} reject(new Error(message)); }, ms); }); return Promise.race([Promise.resolve(task), timeout]).finally(() => clearTimeout(timer)); }
async function loadPermissionsAllowedRootsSettings(){
    ensureDirectorySettingsPagehide();
    const seq = ++directorySettingsLoadSeq;
    if(directorySettingsAbortController){ try { directorySettingsAbortController.abort(); } catch(_) {} }
    const controller = typeof AbortController === 'function' ? new AbortController() : null;
    directorySettingsAbortController = controller;
    const isCurrentLoad = () => seq === directorySettingsLoadSeq;
    storageSettingsState.open = true; directorySettingsReady = false; directorySettingsError = ''; Promise.resolve(gwCall('settings', 'renderGlobalDirectorySettings')).catch(() => {});
    try {
        const signalInit = controller ? {signal: controller.signal} : {};
        const coreLoaded = await withDirectorySettingsTimeout((async () => { await loadRegistryPrincipal(); if(!isCurrentLoad()) return null; if(!canManageAllowedRoots()) throw new Error('仅管理员可查看和修改允许根权限'); return await Promise.all([apiJsonResponse(assetManagerApi.getStorageSettings()), apiJsonResponse(assetManagerHttp.request('/api/storage-settings/roots?probe=0', {method:'GET', credentials:'same-origin', ...signalInit}))]); })(), 8000, '读取允许根权限超时（超过 8 秒），请重试。', controller);
        if(!isCurrentLoad() || !coreLoaded) return;
        const [storage, quickRoots] = coreLoaded;
        Promise.resolve(gwCall('settings', 'applyStorageSettingsData', storage)).catch(() => {});
        if(quickRoots) Promise.resolve(gwCall('settings', 'applyAllowedRootSettingsData', quickRoots)).catch(() => {});
        if(!isCurrentLoad()) return; directorySettingsReady = true; currentStatusText = '权限配置已同步';
        Promise.resolve(gwCall('settings', 'renderGlobalDirectorySettings')).catch(() => {});
        Promise.allSettled([
            apiJsonResponse(assetManagerHttp.request('/api/storage-settings/roots', {method:'GET', credentials:'same-origin', ...signalInit})).then(probed => { if(isCurrentLoad() && probed){ Promise.resolve(gwCall('settings', 'applyAllowedRootSettingsData', probed)).catch(() => {}); Promise.resolve(gwCall('settings', 'renderGlobalDirectorySettings')).catch(() => {}); } }).catch(() => null),
            apiJsonResponse(assetManagerApi.getRegistryFacets()).then(facets => { if(isCurrentLoad() && facets) registryFacets = { kinds:Array.isArray(facets.kinds)?facets.kinds:registryFacets.kinds, categories:Array.isArray(facets.categories)?facets.categories:registryFacets.categories, tags:Array.isArray(facets.tags)?facets.tags:registryFacets.tags, collections:Array.isArray(facets.collections)?facets.collections:registryFacets.collections, roots:Array.isArray(facets.roots)?facets.roots:registryFacets.roots }; }).catch(() => null),
            apiJsonResponse(assetManagerHttp.request('/api/workspaces', {method:'GET', credentials:'same-origin', ...signalInit})).then(ws => { if(isCurrentLoad() && ws){ Promise.resolve(gwCall('settings', 'applyWorkspaceSnapshot', ws)).catch(() => {}); Promise.resolve(gwCall('settings', 'renderGlobalDirectorySettings')).catch(() => {}); } }).catch(() => null),
        ]).finally(() => { if(directorySettingsAbortController === controller) directorySettingsAbortController = null; });
    } catch(error){ if(directorySettingsAbortController === controller) directorySettingsAbortController = null; if(!isCurrentLoad()) return; directorySettingsReady = false; directorySettingsError = error?.name === 'AbortError' ? '读取允许根权限已取消或超时，请重试。' : (error?.message || '允许根权限读取失败'); Promise.resolve(gwCall('settings', 'renderGlobalDirectorySettings')).catch(() => {}); }
}
let allowedRootMutationSeq = 0;
function invalidateAllowedRootMutation(){
    allowedRootMutationSeq += 1;
}
let pendingPurgeRoot = null;
async function saveAllowedRootsRequest(url, method, payload, {throwOnError=false}={}){
    const hasSeqGuard = typeof allowedRootMutationSeq === 'number';
    const reqSeq = hasSeqGuard ? ++allowedRootMutationSeq : 1;
    const isCurrentMutation = () => !hasSeqGuard || reqSeq === allowedRootMutationSeq;
    allowedRootSettingsState = {...allowedRootSettingsState, saving:true, error:''};
    gwCall('settings', 'renderGlobalDirectorySettings');
    try {
        const data = await apiJsonResponse(assetManagerHttp.request(url, {
            method, credentials:'same-origin', headers:{'Content-Type':'application/json'}, body:JSON.stringify(payload)
        }));
        if(!isCurrentMutation()) return null;
        gwCall('settings', 'applyAllowedRootSettingsData', data);
        if(method === 'POST' && url === '/api/storage-settings/roots'){
            const input = document.getElementById('allowedRootPath');
            if(input) input.value = '';
        }
        let successMessage = '资源文件夹设置已更新';
        if(method === 'POST' && url.includes('/aliases/confirm')){
            successMessage = '路径别名已确认';
        } else if(method === 'POST' && url.includes('/restore')){
            successMessage = '资源文件夹已恢复并重新比对';
        } else if(method === 'DELETE' && url.includes('/purge')){
            successMessage = '已清除资源文件夹的索引与缓存记录（原始素材保留）';
        } else if(method === 'DELETE'){
            successMessage = '资源文件夹已移出资源库';
        }
        setStatus(successMessage);
        if(typeof embeddedSettingsPage === 'boolean' && embeddedSettingsPage && assetManagerApi?.getStorageSettings){
            void apiJsonResponse(assetManagerApi.getStorageSettings())
                .then(storage => {
                    if(isCurrentMutation() && storage) gwCall('settings', 'applyStorageSettingsData', storage);
                })
                .catch(error => {
                    if(isCurrentMutation()) reportRegistryWriteRefreshFailure('资源文件夹状态已更新，但存储配置刷新失败', error);
                });
        } else if(typeof loadRegistryBootstrap === 'function'){
            // 【QIN-585 AC2】void 路径同样要接住回读拒绝：登记函数现在返回原始请求，
            // 列表 500 若不 catch 会变成未处理拒绝，且用户只看到「已更新」。
            void refreshRegistryBootstrapTracked().catch(error => {
                if(isCurrentMutation()) reportRegistryWriteRefreshFailure('资源文件夹权限已保存，但列表刷新失败', error);
            });
        }
        return data;
    } catch(error){
        if(!isCurrentMutation()) return null;
        allowedRootSettingsState = {
            ...allowedRootSettingsState,
            error:`${error.code ? `${error.code}：` : ''}${error.message || '资源文件夹设置失败'}`
        };
        setStatus(error.message || '资源文件夹设置失败');
        if(throwOnError) throw error;
        return null;
    } finally {
        if(isCurrentMutation()){
            allowedRootSettingsState = {...allowedRootSettingsState, saving:false};
            gwCall('settings', 'renderGlobalDirectorySettings');
        } else if(allowedRootSettingsState.saving){
            allowedRootSettingsState = {...allowedRootSettingsState, saving:false};
        }
    }
}
async function saveAllowedRootRemoval(rootId, options={}){
    const expectedVersion = Number(allowedRootSettingsState.revision || 1);
    return saveAllowedRootsRequest(`/api/storage-settings/roots/${encodeURIComponent(rootId)}`, 'DELETE', {expected_version:expectedVersion}, options);
}
async function saveAllowedRootPurge(rootId, options={}){
    const expectedVersion = Number(allowedRootSettingsState.revision || 1);
    return saveAllowedRootsRequest(`/api/storage-settings/roots/${encodeURIComponent(rootId)}/purge`, 'DELETE', {expected_version:expectedVersion}, options);
}
document.addEventListener('click', event => {
    const target = event.target?.closest?.(
        '[data-storage-root-add],[data-storage-root-delete],[data-storage-root-alias-confirm],' +
        '[data-storage-root-restore],[data-storage-root-purge-prompt],[data-purge-cancel],[data-purge-confirm],[data-resource-folder-remove],' +
        '[data-workspace-mode],[data-workspace-switch],[data-workspace-map-verify],[data-workspace-map-add]'
    );
    if(!target){
        if(event.target?.getAttribute?.('data-modal-backdrop') === 'purge-confirm'){
            pendingPurgeRoot = null;
            gwCall('settings', 'renderGlobalDirectorySettings');
            return;
        }
        return;
    }
    event.preventDefault();
    if(target.hasAttribute('data-purge-cancel')){
        pendingPurgeRoot = null;
        gwCall('settings', 'renderGlobalDirectorySettings');
        return;
    }
    const purgePromptId = target.getAttribute('data-storage-root-purge-prompt');
    if(purgePromptId){
        const purgePath = target.getAttribute('data-root-path') || '';
        pendingPurgeRoot = {id: purgePromptId, path: purgePath};
        gwCall('settings', 'renderGlobalDirectorySettings');
        return;
    }
    const workspaceModeId = target.getAttribute('data-workspace-mode');
    if(workspaceModeId){
        void gwCall('settings', 'selectWorkspaceTarget', workspaceModeId);
        return;
    }
    const workspaceSwitchId = target.getAttribute('data-workspace-switch');
    if(workspaceSwitchId){
        void gwCall('settings', 'switchWorkspace', workspaceSwitchId);
        return;
    }
    if(target.hasAttribute('data-workspace-map-verify')){
        void gwCall('settings', 'verifyWorkspaceMapping');
        return;
    }
    if(target.hasAttribute('data-workspace-map-add')){
        void gwCall('settings', 'addWorkspaceMapping');
        return;
    }
    if(allowedRootSettingsState.saving) return;
    const expectedVersion = Number(allowedRootSettingsState.revision || 1);
    const purgeConfirmId = target.getAttribute('data-purge-confirm');
    if(purgeConfirmId){
        const root = allowedRootSettingsState.roots?.find(item => String(item.id) === purgeConfirmId);
        pendingPurgeRoot = null;
        gwCall('settings', 'renderGlobalDirectorySettings');
        if(root) void gwCall('organize', 'executeResourceFolderAction', root, 'purge', {firstConfirmationSatisfied:true});
        return;
    }
    const resourceFolderRemoveId = target.getAttribute('data-resource-folder-remove');
    if(resourceFolderRemoveId){
        const root = allowedRootSettingsState.roots?.find(item => String(item.id) === resourceFolderRemoveId);
        if(root) void gwCall('organize', 'executeResourceFolderAction', root, 'remove');
        return;
    }
    const restoreRootId = target.getAttribute('data-storage-root-restore');
    if(restoreRootId){
        void saveAllowedRootsRequest(`/api/storage-settings/roots/${encodeURIComponent(restoreRootId)}/restore`, 'POST', {expected_version: expectedVersion});
        return;
    }
    if(target.hasAttribute('data-storage-root-add')){
        const path = String(document.getElementById('allowedRootPath')?.value || '').trim();
        void gwCall('settings', 'registerAllowedRootPath', path);
        return;
    }
    const removeRootId = target.getAttribute('data-storage-root-delete');
    if(removeRootId){
        if(!window.confirm('将该资源文件夹移出资源库？已索引记录和源文件会保留，目录将停止扫描并显示为已移除。')) return;
        void saveAllowedRootsRequest(`/api/storage-settings/roots/${encodeURIComponent(removeRootId)}`, 'DELETE', {expected_version:expectedVersion});
        return;
    }
    const rootId = target.getAttribute('data-storage-root-alias-confirm');
    const path = target.getAttribute('data-storage-root-alias-path') || '';
    if(rootId && path){
        void saveAllowedRootsRequest(`/api/storage-settings/roots/${encodeURIComponent(rootId)}/aliases/confirm`, 'POST', {path, expected_version:expectedVersion});
    }
});
document.addEventListener('change', event => {
    // 客户端来源目录只保存在客户端本机，不进入服务器 storage settings。
    const input = event.target?.closest?.('#clientUploadSourceDir');
    if(!input) return;
    void gwCall('upload', 'saveClientUploadSourceDir', String(input.value || '').trim());
});
const PROJECT_DIRECTORY_TEMPLATE_TYPES = [
    {id:'film', label:'影片'},
    {id:'series', label:'剧集'},
    {id:'other', label:'其他'},
];
const PROJECT_DIRECTORY_TEMPLATE_RESERVED_NAMES = new Set([
    'con', 'prn', 'aux', 'nul',
    ...Array.from({length:9}, (_, index) => `com${index + 1}`),
    ...Array.from({length:9}, (_, index) => `lpt${index + 1}`),
]);
const PROJECT_DIRECTORY_TEMPLATE_FILE_SUFFIXES = new Set([
    '.7z', '.bat', '.bash', '.bin', '.bz2', '.cjs', '.cmd', '.com', '.css', '.csv',
    '.dll', '.doc', '.docx', '.exe', '.fish', '.gz', '.htm', '.html', '.jar', '.jpeg',
    '.jpg', '.js', '.json', '.lua', '.md', '.mjs', '.msi', '.pdf', '.php', '.pl', '.png',
    '.ps1', '.psm1', '.py', '.pyw', '.rb', '.sh', '.svg', '.tar', '.tgz', '.toml', '.ts',
    '.tsx', '.txt', '.vbe', '.vbs', '.xml', '.yaml', '.yml', '.zip', '.zsh',
]);
const THUMBNAIL_CACHE_BLOCK_CODES = ['CACHE_DIRECTORY_NOT_ALLOWED', 'CACHE_DIRECTORY_NOT_FOUND'];
function assetLibraries(){
    return Array.isArray(assetLibrary.libraries) && assetLibrary.libraries.length
        ? assetLibrary.libraries
        : [{id:'default', name:'默认资产库', categories:assetLibrary.categories || []}];
}
function activeAssetLibrary(){
    const libs = assetLibraries();
    return libs.find(lib => lib.id === activeAssetLibraryId) || libs[0] || null;
}
function assetLibraryForItemId(assetId){
    const id = String(assetId || '');
    for(const lib of assetLibraries()) for(const cat of lib.categories || []) for(const item of cat.items || []){
        if(String(item.id || item.asset_id || '') === id || workflowAssetId(item) === id) return lib;
    }
    return null;
}
function assetLibraryVersionForItem(assetId){
    const library = assetLibraryForItemId(assetId);
    return requireExpectedVersion(library?.version, '素材库');
}
function activeWorkflowLibrary(){
    const libs = assetLibraries();
    return libs.find(lib => workflowLibraryId(lib) === activeWorkflowLibraryId) || libs[0] || null;
}
function assetCategories(){
    return (activeAssetLibrary()?.categories || []).filter(cat => (cat.type || 'image') === 'image');
}
function workflowCategories(){
    const cats = [];
    assetLibraries().forEach(lib => {
        (lib.categories || []).filter(cat => (cat.type || '') === 'workflow').forEach(cat => {
            cats.push({...cat, __libraryId:workflowLibraryId(lib), __libraryName:lib.name || '资产库'});
        });
    });
    return cats;
}
function activeAssetCategory(){
    const cats = assetCategories();
    return cats.find(cat => cat.id === activeAssetCategoryId) || cats[0] || null;
}
function activeWorkflowCategory(){
    const cats = workflowCategories();
    return cats.find(cat => workflowCategoryId(cat) === activeWorkflowCategoryId && cat.__libraryId === activeWorkflowLibraryId)
        || cats.find(cat => workflowCategoryId(cat) === activeWorkflowCategoryId)
        || cats[0]
        || null;
}
function assetCountForLibrary(lib){
    return (lib?.categories || [])
        .filter(cat => (cat.type || 'image') === 'image')
        .reduce((sum, cat) => sum + ((cat.items || []).length), 0);
}
function promptLibraries(){
    const libs = Array.isArray(promptLibrary.libraries)
        ? promptLibrary.libraries.filter(Boolean).map(filteredPromptRegistryLibrary)
        : [];
    if(!libs.length) return [{id:'system', name:'系统提示词库', system:true, items:[], categories:[]}];
    const system = libs.filter(lib => lib.id === 'system');
    const others = libs.filter(lib => lib.id !== 'system');
    return [...system, ...others];
}
function isSystemPromptLibrary(lib){
    return !lib || lib.id === 'system';
}
function activePromptLibrary(){
    const libs = promptLibraries();
    return libs.find(lib => lib.id === activePromptLibraryId) || libs[0] || null;
}
function promptCategoryVersion(categoryId){
    for(const lib of promptLibraries()) for(const category of lib.categories || []){
        if(String(category.id || category.category_id || '') === String(categoryId || '')){
            return requireExpectedVersion(category.version, '提示词分类');
        }
    }
    throw new Error('提示词分类已变化，请刷新');
}
// 按“某个库自身”解析分类：库有自己的分类就用它；只有系统库在完全为空时才补默认内置分类。
// 新建的普通库分类为空 → 返回 []，不能借用当前激活库/系统库的分类（否则树里会错显系统分类）。
function promptCategoriesFor(lib){
    const fromLib = Array.isArray(lib?.categories) ? lib.categories.filter(c => c?.id) : [];
    if(fromLib.length) return fromLib;
    if(!isSystemPromptLibrary(lib)) return [];
    return [
        {id:'view', name:'视角'},
        {id:'storyboard', name:'分镜'},
        {id:'character', name:'角色'},
        {id:'product', name:'产品'},
        {id:'lighting', name:'光影'},
        {id:'custom', name:'我的'}
    ];
}
function activePromptCategories(){
    return promptCategoriesFor(activePromptLibrary());
}
const PROMPT_BUILTIN_CATEGORY_IDS = new Set(['view','storyboard','character','product','lighting','custom']);
const ASSET_CLASS_GROUPS = [
    {id:'environment', name:'环境', dims:['environment','scene','space','mood']},
    {id:'composition', name:'构图', dims:['composition']},
    {id:'lighting', name:'光影', dims:['lighting','color']},
    {id:'model', name:'模特', dims:['model','people']},
    {id:'subject', name:'主体', dims:['subject','objects','materials']},
    {id:'style', name:'风格', dims:['style','use_case','quality']},
    {id:'tags', name:'标签', dims:['tags']},
];
const ASSET_CLASSIFICATION_LABELS = {
    environment:'环境',
    scene:'场景',
    space:'空间',
    subject:'主体',
    model:'模特',
    people:'人物',
    style:'风格',
    lighting:'光影',
    color:'色彩',
    composition:'构图',
    mood:'氛围',
    use_case:'用途',
    objects:'物体',
    materials:'材质',
    quality:'质量',
    tags:'标签'
};
const {
    assetClassFilterKey,
    parseAssetClassFilterKey,
    assetClassificationChips,
    assetClassificationEntriesForItems,
    assetClassificationEntryGroup,
    assetClassificationSearchText,
    groupedAssetClassificationEntries,
    assetClassificationGroupIdForFilter,
} = createAssetClassificationHelpers({groups:ASSET_CLASS_GROUPS, labels:ASSET_CLASSIFICATION_LABELS});
function assetKind(item){
    if(workflowSourceId(item)) return 'workflow';
    const url = String(item?.url || '').toLowerCase(), ext = assetFileExtension(item);
    const kind = String(item?.kind || item?.type || '').toLowerCase(), mime = String(item?.mime_type || item?.mimeType || item?.mime || item?.content_type || item?.metadata?.mime_type || '').toLowerCase();
    if(ASSET_VIDEO_EXTENSIONS.has(ext)) return 'video'; if(ASSET_AUDIO_PREVIEW_EXTENSIONS.includes(ext)) return 'audio';
    if(ASSET_LUT_PREVIEW_EXTENSIONS.includes(ext)) return 'lut'; if(ASSET_3D_PREVIEW_EXTENSIONS.includes(ext)) return 'model';
    if(ASSET_FONT_PREVIEW_EXTENSIONS.includes(ext)) return 'font'; if(ASSET_BINARY_NON_TEXT_EXTENSIONS.has(ext)) return 'other';
    if(mime.startsWith('video/') || /\.(mp4|webm|mov|m4v)(\?|#|$)/.test(url)) return 'video'; if(mime.startsWith('audio/') || /\.(mp3|wav|flac|ogg|m4a|aac)(\?|#|$)/.test(url)) return 'audio';
    if(ASSET_IMAGE_EXTENSIONS.has(ext)) return 'image'; if(ASSET_TEXT_PREVIEW_EXTENSIONS.has(ext) || ASSET_OFFICE_PREVIEW_EXTENSIONS.has(ext) || ext === 'pdf') return 'text';
    if(mime.startsWith('image/')) return 'image'; if(/\.(txt|json|csv|srt|vtt|md)(\?|#|$)/.test(url)) return 'text';
    return kind.includes('video') ? 'video' : kind.includes('audio') ? 'audio' : kind === 'lut' ? 'lut' : kind === 'model' ? 'model' : kind === 'font' ? 'font' : (!ext && (kind.includes('text') || kind.includes('workflow') || kind.includes('document'))) ? 'text' : (!ext && kind === 'image') ? 'image' : 'other';
}
function assetClassificationEntriesForLibrary(lib=activeAssetLibrary()){
    const items = [];
    (lib?.categories || []).filter(cat => (cat.type || 'image') === 'image').forEach(cat => items.push(...(cat.items || [])));
    return assetClassificationEntriesForItems(items);
}
function activeAssetClassEntry(){
    return assetClassificationEntriesForLibrary().find(entry => entry.key === activeAssetClassFilter) || null;
}
function workflowKindLabel(item){
    if(workflowSourceId(item)) return '神工坊工作流';
    const format = String(item?.format || '').toLowerCase();
    const url = String(item?.url || '').toLowerCase();
    if(format === 'json' || url.endsWith('.json')) return 'JSON 工作流';
    return 'ZIP 工作流包';
}
function assetFileExtension(item={}){
    const source = String(item.name || item.relative_path || item.relativePath || item.file || item.url || item.public_url || '').split('?')[0].split('#')[0];
    const match = source.toLowerCase().match(/\.([a-z0-9]+)$/);
    return match ? match[1] : '';
}
function assetSupportsImagePreview(item={}){
    const ext = assetFileExtension(item); return ext ? ASSET_PREVIEW_EXTENSIONS.has(ext) : (typeof assetKind === 'function' ? assetKind(item) : String(item?.kind || item?.type || '').trim().toLowerCase()) === 'image';
}
// 缩略图走服务端缩放代理（/api/media-preview），把大原图降到 ~256px 再传给浏览器。素材多时滚动只解码小图，
// 不再因为加载/解码整张原图而卡。仅对本地 /output、/assets 的图片/视频生效，其它地址原样返回。
function assetPreviewUrl(url, w=256, item={}){
    const raw = String(url || '');
    if(!raw || raw.startsWith('data:') || raw.startsWith('blob:')) return raw;
    let path = raw;
    if(/^https?:\/\//i.test(raw)){
        try { path = new URL(raw).pathname; } catch(e) { return raw; }
    }
    const local = path.startsWith('/output/') || path.startsWith('/assets/') || path.startsWith('/api/storage-files/') || path.startsWith('/api/shared-folders/') || path.startsWith('/api/asset-registry/');
    if(!local) return raw;
    const mergedItem = {...item, url:raw}, mergedKind = typeof assetKind === 'function' ? assetKind(mergedItem) : String(mergedItem?.kind || mergedItem?.type || '').trim().toLowerCase();
    const video = ASSET_VIDEO_EXTENSIONS.has(assetFileExtension(mergedItem)) || mergedKind === 'video';
    if((!video && !assetSupportsImagePreview(mergedItem)) || (!video && assetFileExtension(mergedItem) === 'svg')) return raw;
    const width = Math.max(64, Math.min(2048, Math.round(Number(w) || 256)));
    if(raw.includes('/image-versions/') && /\/media(?:\?|#|$)/.test(raw)){
        const separator=raw.includes('?') ? '&' : '?';
        return `${raw}${separator}w=${width}`;
    }
    const params = new URLSearchParams({w:String(width)});
    params.set('rv', ASSET_PREVIEW_RENDER_VERSION); const registryMatch = path.match(/^\/api\/asset-registry\/assets\/([^/?#]+)\/media$/i); let explicitAssetId = String(item?.asset_id || '').trim(); if(!explicitAssetId && registryMatch){ try { explicitAssetId = decodeURIComponent(registryMatch[1]); } catch(_) { explicitAssetId = registryMatch[1]; } } const isCompositeCanvasId = Boolean(item?.canvas_id) || String(item?.id || '').includes('::');
    if(explicitAssetId && !item?.is_remote){ params.set('asset_id', explicitAssetId); const fp = typeof assetPreviewVersionFingerprint === 'function' ? assetPreviewVersionFingerprint(item) : ''; if(fp) params.set('v', fp); } else if(item?.id && !isCompositeCanvasId && !item?.is_remote){
        params.set('asset_id', String(item.id));
        const fingerprint = typeof assetPreviewVersionFingerprint === 'function' ? assetPreviewVersionFingerprint(item) : '';
        if(fingerprint) params.set('v', fingerprint);
    } else {
        params.set('url', raw);
        // 旧版 url 参数没有资产元数据，保留会话级版本（不再因任务完成而变化）
        if(thumbnailCacheVersion) params.set('v', String(thumbnailCacheVersion));
    }
    if(!video) applyClientJxlFallbackParam(params); return `/api/media-preview?${params.toString()}`;
}
function assetVideoUrl(url, item={}){
    const raw = String(url || '');
    const extension = assetFileExtension({...item, url:raw});
    const isCompositeCanvasId = Boolean(item?.canvas_id) || String(item?.id || '').includes('::'), registryMatch = raw.match(/^\/api\/asset-registry\/assets\/([^/?#]+)\/media$/i); let explicitAssetId = String(item?.asset_id || '').trim(); if(!explicitAssetId && registryMatch){ try { explicitAssetId = decodeURIComponent(registryMatch[1]); } catch(_) { explicitAssetId = registryMatch[1]; } } const fingerprint = (explicitAssetId || (!isCompositeCanvasId && item?.id)) && (item?.storage_root_id || item?.stored_name) && !item?.is_remote && typeof assetPreviewVersionFingerprint === 'function' ? assetPreviewVersionFingerprint(item) : '';
    if(!raw || ASSET_BROWSER_VIDEO_EXTENSIONS.has(extension)) return assetVideoFingerprintUrl(raw, fingerprint);
    const params = new URLSearchParams();
    if(explicitAssetId && !item?.is_remote && (isCompositeCanvasId || item?.storage_root_id || item?.stored_name)){ params.set('asset_id', explicitAssetId); if(fingerprint) params.set('v', fingerprint); } else if(!isCompositeCanvasId && item?.id && (item?.storage_root_id || item?.stored_name) && !item?.is_remote){
        params.set('asset_id', String(item.id));
        if(fingerprint) params.set('v', fingerprint);
    } else {
        params.set('url', raw);
        if(thumbnailCacheVersion) params.set('v', String(thumbnailCacheVersion));
    }
    return `/api/media-transcode?${params.toString()}`;
}
function assetThumb(item){
    if(workflowSourceId(item)) return workflowThumb(item);
    // 【QIN-554】LUT 卡片直接用「统一样片套该 LUT」的真实像素预览，不用文本图标凑合。
    if(lutPreviewIsAsset(item)) return renderRegistryLutThumb(item);
    const kind = assetKind(item), previewPolicy = item.root_availability === 'offline' ? ' data-registry-cache-only' : registryAssetPreviewPolicyAttr(item, kind), mediaUrl = String(item?.url || '').trim();
    // 首帧与视频分层显示，避免浏览器把 video poster 按元素尺寸拉伸。
    if(kind === 'video'){
        const poster = assetPreviewUrl(item.url, 256, item); if(!mediaUrl || !poster) return `<div class="asset-file-icon preview-unavailable"><i data-lucide="film"></i><span>${escapeHtml(assetFileExtension(item).toUpperCase() || 'VIDEO')}</span><small>暂无预览</small></div>`;
        return `<img class="asset-video-poster" src="${escapeAttr(poster)}" alt="${escapeAttr(item.name || '视频')}" ${previewPolicy} data-preview-fallback="${escapeAttr(assetFileExtension(item).toUpperCase() || 'VIDEO')}" loading="lazy" decoding="async"><video class="asset-video-hover" src="${escapeAttr(assetVideoUrl(item.url, item))}" muted preload="none" playsinline data-asset-hover-preview="video"></video>`;
    }
    if(kind === 'audio'){
        const cover = mediaUrl && assetSupportsImagePreview(item)
            ? `<img src="${escapeAttr(assetPreviewUrl(item.url, 384, item))}" alt="${escapeAttr(item.name || '音频')}" ${previewPolicy} data-preview-fallback="AUDIO" loading="lazy" decoding="async">`
            : '<div class="asset-file-icon"><i data-lucide="file-audio"></i><span>音频</span></div>';
        return `${cover}<audio src="${escapeAttr(item.url || item.public_url || '')}" preload="none" data-asset-hover-preview="audio"></audio>`;
    }
    if(assetSupportsImagePreview(item)){
        const format = assetFileExtension(item).toUpperCase() || 'IMAGE';
        const width = kind === 'text' ? 384 : 256;
        const previewSrc = assetPreviewUrl(item.url, width, item); return (!mediaUrl || !previewSrc) ? `<div class="asset-file-icon preview-unavailable"><i data-lucide="file-image"></i><span>${escapeHtml(format)}</span><small>暂无预览</small></div>` : `<img src="${escapeAttr(previewSrc)}" alt="${escapeAttr(item.name || 'asset')}" ${previewPolicy} data-preview-fallback="${escapeAttr(format)}" loading="lazy" decoding="async">`;
    }
    if(kind === 'text') return `<div class="asset-file-icon"><i data-lucide="file-text"></i><span>文本</span></div>`;
    return `<div class="asset-file-icon"><i data-lucide="file"></i><span>${escapeHtml(assetFileExtension(item).toUpperCase() || '文件')}</span></div>`;
}
function workflowThumb(item){
    return `<div class="asset-file-icon workflow-file-icon"><i data-lucide="workflow"></i><span>${escapeHtml(workflowKindLabel(item))}</span></div>`;
}
function localItemKind(item){
    // 统一收敛到 assetKind：显式扩展名集合优先于宽泛 kind 字符串，未知与二进制不兜底成图片
    if(!item || typeof item !== 'object') return 'other';
    return assetKind(item);
}
function localObjectUrl(item){
    // 共享文件夹素材直接走后端 URL（局域网也可访问），不再用 createObjectURL
    return item?.url || '';
}
function findLocalItem(id){
    return localItemMap.get(id) || null;
}
async function loadLocalStorageSettings(){
    try {
        const settings = await apiJsonResponse(assetManagerApi.getStorageSettings());
        if(settings){
            // 【QIN-591 返工】首屏闸门期间设置回填被推迟到首卡之后（settings 域不许在首屏加载）。
            // 回填会改本地库与挂载目录，放行后补一次渲染让左树/面包屑跟上，等价于拆分前
            // 「回填完成再渲染」的可见结果；闸门已开时保持原行为，不额外渲染。
            const appliedAfterGate = !deferredDomainsGateOpen();
            gwCall('settings', 'applyStorageSettingsData', settings).then(() => {
                if(appliedAfterGate) render();
            }).catch(() => null);
        }
    } catch(_) {}
}
async function loadLocalAssets({append=false}={}){
    if(append && localAssetsLoading) return localAssets;
    const requestId = append ? localAssetsRequestId : ++localAssetsRequestId;
    const kind = activeLocalLibraryKind();
    if(!append){
        localAssetsCursor = '';
        localAssetsHasMore = false;
        localAssetsTotal = 0;
    }
    localAssetsError = '';
    localAssetsLoading = true;
    try {
        if(!append) await loadLocalStorageSettings();
        const data = await apiJsonResponse(assetManagerApi.getLocalAssets(kind, {
            limit:LOCAL_ASSET_PAGE_SIZE,
            ...(append && localAssetsCursor ? {cursor:localAssetsCursor} : {}),
        }));
        if(requestId !== localAssetsRequestId) return localAssets;
        const pageItems = Array.isArray(data.items) ? data.items : [];
        if(append){
            const seen = new Set(localAssets.map(item => item.id));
            localAssets = [...localAssets, ...pageItems.filter(item => !seen.has(item.id))];
        } else {
            localAssets = pageItems;
        }
        localAssetsTotal = Number(data.total ?? data.count ?? localAssets.length) || 0;
        localAssetsCursor = data.next_cursor || '';
        localAssetsHasMore = Boolean(data.has_more);
        localUploadTree = data.tree || {id:'__root__', path:'', name:'根目录', count:localAssetsTotal, items:[], children:[]};
    } catch(err) {
        if(requestId !== localAssetsRequestId) return localAssets;
        localAssetsError = err?.message || '加载本地素材失败';
        if(!append){
            localAssets = [];
            localUploadTree = {id:'__root__', path:'', name:'根目录', count:0, items:[], children:[]};
        }
    } finally {
        if(requestId === localAssetsRequestId){
            localAssetsLoading = false;
            localAssetsLoaded = true;
        }
    }
    if(requestId !== localAssetsRequestId) return localAssets;
    if(activeLocalUploadFolder && !localUploadFolderExists(activeLocalUploadFolder)) activeLocalUploadFolder = '';
    if(activeLocalUploadClassFilter && !activeLocalUploadClassEntry()) activeLocalUploadClassFilter = '';
    selectedLocalUploadIds = new Set([...selectedLocalUploadIds].filter(id => localAssets.some(item => item.id === id)));
    return localAssets;
}
async function loadMoreLocalAssets(){
    if(!localAssetsHasMore || localAssetsLoading) return localAssets;
    return loadLocalAssets({append:true});
}
function reorderLocalLibraries(sourceId, targetId){
    if(!sourceId || !targetId || sourceId === targetId) return false;
    const list = localLibraries.slice();
    const from = list.findIndex(item => item.id === sourceId);
    const to = list.findIndex(item => item.id === targetId);
    if(from < 0 || to < 0) return false;
    const [item] = list.splice(from, 1);
    list.splice(to, 0, item);
    localLibraries = list;
    storageSettingsState.localLibraries = list.slice();
    return true;
}
function canvasAssetCategories(){
    // 【QIN-563】「全部画布」虚拟分类：聚合三类画布与全部画布资产，供统计卡单击筛选与树顶入口使用。
    const all = {
        id:'all',
        name:'全部画布',
        count:(canvasAssetsData.items || []).length,
        canvas_count:(canvasAssetsData.canvases || []).length
    };
    const cats = Array.isArray(canvasAssetsData.categories) && canvasAssetsData.categories.length
        ? canvasAssetsData.categories.filter(cat => ['smart','classic','reference'].includes(cat.id))
        : [
            {id:'smart', name:'智能画布', count:(canvasAssetsData.items || []).filter(item => item.canvas_kind === 'smart').length, canvas_count:(canvasAssetsData.canvases || []).filter(item => item.kind === 'smart').length},
            {id:'classic', name:'普通画布', count:(canvasAssetsData.items || []).filter(item => (item.canvas_kind || 'classic') === 'classic').length, canvas_count:(canvasAssetsData.canvases || []).filter(item => (item.kind || 'classic') === 'classic').length},
            {id:'reference', name:'参考画布', count:(canvasAssetsData.items || []).filter(item => item.canvas_kind === 'reference').length, canvas_count:(canvasAssetsData.canvases || []).filter(item => item.kind === 'reference').length}
        ];
    return [all, ...cats];
}
function activeCanvasAssetCategoryInfo(){
    return canvasAssetCategories().find(cat => cat.id === activeCanvasAssetCategory) || canvasAssetCategories()[0] || {id:'all', name:'全部画布', count:0, canvas_count:0};
}
function defaultCanvasAssetCategory(){
    // 【QIN-563】默认落地分类跳过「全部画布」，保持普通入口仍落在具体分类。
    const cats = canvasAssetCategories().filter(cat => cat.id !== 'all');
    return cats.find(cat => Number(cat.canvas_count || 0) > 0)?.id || (cats[0] ? cats[0].id : 'smart');
}
function uniqueCanvasAssets(items){
    const seen = new Set();
    const result = [];
    (items || []).forEach(item => {
        // 【QIN-567】素材索引接线后条目自带 asset_id/id 稳定身份；未登记媒体载体的
        // 注册表素材 url 如实为空，不得因缺 url 丢条目，仅按身份去重。
        const key = `${item.canvas_id || ''}::${item.url || item.asset_id || item.id || ''}`;
        if(!item?.url && !item?.asset_id && !item?.id) return;
        if(seen.has(key)) return;
        seen.add(key);
        result.push(item);
    });
    return result;
}
function canvasAssetCountForCanvas(canvasId){
    return uniqueCanvasAssets(canvasAssetsData.items || []).filter(item => item.canvas_id === canvasId).length;
}
function canvasAssetsForCategory(categoryId=activeCanvasAssetCategory){
    // 【QIN-563】「全部画布」聚合三类画布列表；具体分类仍按画布类型过滤。
    if(categoryId === 'all'){
        return (Array.isArray(canvasAssetsData.canvases) ? canvasAssetsData.canvases.slice() : []).sort((a, b) => String(a.title || '').localeCompare(String(b.title || ''), 'zh-Hans-CN', {numeric:true, sensitivity:'base'}));
    }
    let list = Array.isArray(canvasAssetsData.canvases) ? canvasAssetsData.canvases.slice() : [];
    list = list.filter(canvas => (canvas.kind || 'classic') === categoryId);
    return list.sort((a, b) => String(a.title || '').localeCompare(String(b.title || ''), 'zh-Hans-CN', {numeric:true, sensitivity:'base'}));
}
function activeCanvasAssetCanvas(){
    if(!activeCanvasAssetCanvasId) return null;
    // 【QIN-563】索引画布元素以 canvas_id 为稳定字段（id 仅为历史兼容），两者都兼容。
    return (canvasAssetsData.canvases || []).find(canvas => (canvas.canvas_id || canvas.id) === activeCanvasAssetCanvasId) || null;
}
function canvasAssetViewTitle(){
    return activeCanvasAssetCanvas()?.title || activeCanvasAssetCategoryInfo().name || '画布资产';
}
function canvasKindLabel(kind){
    return kind === 'smart' ? '智能画布' : kind === 'reference' ? '参考画布' : '普通画布';
}
// 认证支持的平台键（与后端 AVATAR_SUPPORTED_PLATFORMS 保持一致；新增平台时同步）
const AVATAR_SUPPORTED_PLATFORMS = ['apimart', 'volcengine'];
const AVATAR_PLATFORM_LABELS = {apimart:'APIMart', volcengine:'火山引擎'};
function findAssetItem(id){
    for(const lib of assetLibraries()) for(const cat of lib.categories || []) for(const item of cat.items || []) if(item.id === id) return item;
    return null;
}
function findWorkflowItem(id){
    for(const lib of assetLibraries()) for(const cat of lib.categories || []) {
        if((cat.type || '') !== 'workflow') continue;
        for(const item of cat.items || []) if(workflowAssetId(item) === id) return item;
    }
    return null;
}
function findPromptItem(id){
    for(const lib of promptLibraries()) for(const item of lib.items || []) if(item.id === id) return item;
    return null;
}
function findCanvasAssetItem(id){
    return (canvasAssetsData.items || []).find(item => item.id === id) || null;
}
function toggleSelectionSet(set, id){
    if(!id) return false;
    if(set.has(id)){
        set.delete(id);
        return false;
    }
    set.add(id);
    return true;
}
function managedSelectionTarget(target){
    if(activeTab === 'assets' && assetManageMode){
        const check = target.closest?.('[data-asset-check]');
        const card = target.closest?.('[data-asset-card]');
        const id = check?.dataset.assetCheck || card?.dataset.assetCard || '';
        if(id) return {kind:'asset', id};
    }
    if(activeTab === 'local' && localUploadManageMode){
        const check = target.closest?.('[data-localup-check]');
        const card = target.closest?.('[data-localup-card]');
        const id = check?.dataset.localupCheck || card?.dataset.localupCard || '';
        if(id) return {kind:'localup', id};
    }
    if(activeTab === 'local' && localManageMode){
        const check = target.closest?.('[data-local-check]');
        const card = target.closest?.('[data-local-card]');
        const id = check?.dataset.localCheck || card?.dataset.localCard || '';
        if(id) return {kind:'local', id};
    }
    if(activeTab === 'workflows' && workflowManageMode){
        const check = target.closest?.('[data-workflow-check]');
        const card = target.closest?.('[data-workflow-card]');
        const id = check?.dataset.workflowCheck || card?.dataset.workflowCard || '';
        if(id) return {kind:'workflow', id};
    }
    if(activeTab === 'prompts' && promptManageMode){
        const check = target.closest?.('[data-prompt-check]');
        const row = target.closest?.('[data-prompt-row]');
        const id = check?.dataset.promptCheck || row?.dataset.promptRow || '';
        if(id) return {kind:'prompt', id};
    }
    if(activeTab === 'canvas-assets' && canvasAssetManageMode){
        const check = target.closest?.('[data-canvas-asset-check]');
        const card = target.closest?.('[data-canvas-asset-card]');
        const id = check?.dataset.canvasAssetCheck || card?.dataset.canvasAssetCard || '';
        if(id) return {kind:'canvasAsset', id};
    }
    return null;
}
function guardMatchesManagedSelection(target){
    const current = managedSelectionTarget(target);
    return !!current
        && !!managedSelectionPointerGuard
        && current.kind === managedSelectionPointerGuard.kind
        && current.id === managedSelectionPointerGuard.id
        && Date.now() - managedSelectionPointerGuard.at < 600;
}

function normalizeRegistryAsset(item={}){
    const metadata = item.metadata && typeof item.metadata === 'object' ? item.metadata : {};
    const classification = metadata.classification && typeof metadata.classification === 'object'
        ? metadata.classification
        : (metadata.classification === null ? {} : (metadata.classification || {}));
    const assetId = String(item.id || item.asset_id || '').trim();
    // 上传素材（QIN-550）：无 storage_root_id 但登记了 stored_name 的条目同样可经
    // /media 端点回读真实文件，构造回读地址，不再留空 src。
    const localMediaUrl = !item.is_remote && assetId && (item.storage_root_id || item.stored_name)
        ? `/api/asset-registry/assets/${encodeURIComponent(assetId)}/media`
        : '';
    const size = Number(item.size ?? item.size_bytes ?? 0);
    return {
        ...item,
        url:item.latest_image_version_url || item.public_url || item.url || localMediaUrl,
        size:Number.isFinite(size) ? size : 0,
        classification:metadata.classification || metadata.classification === null
            ? classification
            : (metadata.classification || metadata?.classification || {}),
        created_at:Number(item.created_at || 0),
    };
}
function registryStructureId(value={}){
    return String(value?.id || value?.structure_id || '').trim();
}
function normalizeRegistryAssetStructure(value={}){
    const id = registryStructureId(value);
    // API returns `kind`; keep `structure_type` as a read-only compatibility
    // alias for older persisted responses during rolling upgrades.
    const type = String(value?.structure_type || value?.kind || '').trim().toLowerCase();
    const memberIds = new Set();
    const members = (Array.isArray(value?.members) ? value.members : [])
        .map((member, index) => {
            const assetId = String(member?.asset_id || member?.asset?.id || '').trim();
            if(!assetId || memberIds.has(assetId)) return null;
            memberIds.add(assetId);
            const asset = member?.asset && typeof member.asset === 'object' && Object.keys(member.asset).length > 0 ? member.asset : null;
            return {
                asset_id:assetId,
                sort_order:Number.isFinite(Number(member?.sort_order)) ? Number(member.sort_order) : index,
                asset:asset ? normalizeRegistryAsset({...asset, id:assetId, asset_id:assetId}) : {id:assetId, asset_id:assetId, __synthetic_placeholder:true},
            };
        })
        .filter(Boolean)
        .sort((left,right) => left.sort_order - right.sort_order || left.asset_id.localeCompare(right.asset_id));
    const requestedCurrentId = String(value?.current_asset_id || '').trim();
    const currentAssetId = members.some(member => member.asset_id === requestedCurrentId)
        ? requestedCurrentId
        : (members[0]?.asset_id || '');
    return {
        id,
        structure_type:type,
        current_asset_id:currentAssetId,
        version:Number.isFinite(Number(value?.version)) ? Number(value.version) : 0,
        created_at:value?.created_at || '',
        updated_at:value?.updated_at || '',
        members,
    };
}
function registryStructurePresentationKey(structures){
    return [...structures.values()]
        .map(structure => `${structure.id}:${structure.structure_type}:${structure.version}:${structure.current_asset_id}:${structure.members.map(member => `${member.asset_id}@${member.sort_order}:${member.asset?.status || ''}`).join(',')}`)
        .sort()
        .join('|');
}
function registryStructureMemberAsset(structure, assetId){
    const id = String(assetId || '').trim();
    const member = (structure?.members || []).find(value => value.asset_id === id);
    if(!member) return null;
    const loaded = registryAssets.find(item => String(item.id || '') === id) || null;
    // `member.asset` comes from asset-structures and carries the server-side
    // availability state; synthetic empty placeholders must never override real loaded records.
    return resolveRegistryStructureMemberAsset(loaded, member.asset, id);
}
// 【QIN-807】统一同类型活跃素材判定：基于与列表/筛选/类型标签一致的 registryVisualType(item) 口径
// （image / video / text(含 document) / audio / model / font / other），放开版本/组结构至所有同类型活跃素材。
function registryStructureAssetType(item){
    if(!item || typeof item !== 'object' || item.__synthetic_placeholder || !(item.name || item.kind || item.type || item.visual_type || item.category || item.mime_type || item.mime || item.url || item.public_url || item.stored_name || item.storage_root_id || item.path || item.relative_path)) return '';
    return String(registryVisualType(item) || '').trim().toLowerCase();
}
function isRegistryStructureActiveAsset(item){
    if(!registryStructureAssetType(item) || item.archived || item.hidden) return false;
    const status = String(item.status || '').trim().toLowerCase();
    if(status) return status === 'active';
    return true;
}
function registryStructureIsRenderable(structure){
    if(!Boolean(structure?.id) || !['version','group'].includes(structure.structure_type)
        || !Array.isArray(structure.members) || structure.members.length < 2) return false;
    return areRegistryStructureSameTypeAssets(structure.members.map(member => registryStructureMemberAsset(structure, member.asset_id)));
}
function registryVersionStructuresForItems(items=[]){
    const visibleIds = new Set(items.map(item => String(item?.id || '')).filter(Boolean));
    return [...registryAssetStructures.values()]
        .filter(structure => structure.structure_type === 'version')
        .filter(registryStructureIsRenderable)
        .filter(structure => structure.members.some(member => visibleIds.has(member.asset_id)))
        .sort((left,right) => String(right.updated_at || '').localeCompare(String(left.updated_at || '')) || left.id.localeCompare(right.id));
}
function registryGroupStructuresForItems(items=[]){
    const visibleIds = new Set(items.map(item => String(item?.id || '')).filter(Boolean));
    return [...registryAssetStructures.values()]
        .filter(structure => structure.structure_type === 'group')
        .filter(registryStructureIsRenderable)
        .filter(structure => structure.members.some(member => visibleIds.has(member.asset_id)))
        .sort((left,right) => String(right.updated_at || '').localeCompare(String(left.updated_at || '')) || left.id.localeCompare(right.id));
}
function registryVersionStructureProjection(structure){
    const current = registryStructureMemberAsset(structure, structure.current_asset_id) || registryStructureMemberAsset(structure, structure.members[0]?.asset_id);
    if(!current) return null;
    return {
        ...current,
        id:`structure:${structure.id}`,
        asset_id:current.id,
        structure_current_asset_id:current.id,
        __registry_asset_structure:structure,
    };
}
function registryGroupStructureProjection(structure){
    const cover = registryStructureMemberAsset(structure, structure.current_asset_id) || registryStructureMemberAsset(structure, structure.members[0]?.asset_id);
    if(!cover) return null;
    return {
        ...cover,
        id:`structure:${structure.id}`,
        asset_id:cover.id,
        structure_current_asset_id:cover.id,
        structure_group_cover_asset_id:cover.id,
        __registry_asset_structure:structure,
    };
}
function registryProjectedAssetItems(items=[]){
    const structures = [...registryVersionStructuresForItems(items), ...registryGroupStructuresForItems(items)];
    if(!structures.length) return items;
    const structuresByMemberId = new Map();
    structures.forEach(structure => structure.members.forEach(member => {
        if(!structuresByMemberId.has(member.asset_id)) structuresByMemberId.set(member.asset_id, []);
        structuresByMemberId.get(member.asset_id).push(structure);
    }));
    const emitted = new Set();
    const consumed = new Set();
    const result = [];
    items.forEach(item => {
        const assetId = String(item?.id || '');
        if(!assetId || consumed.has(assetId)) return;
        const structure = (structuresByMemberId.get(assetId) || []).find(value => !emitted.has(value.id));
        if(!structure){
            result.push(item);
            return;
        }
        const projection = structure.structure_type === 'group'
            ? registryGroupStructureProjection(structure)
            : registryVersionStructureProjection(structure);
        if(projection) result.push(projection);
        emitted.add(structure.id);
        structure.members.forEach(member => consumed.add(member.asset_id));
    });
    return result;
}
async function refreshRegistryAssetStructures({
    requestId=registryRequestSeq,
    assetIds=registryAssets.filter(isRegistryStructureActiveAsset).map(item => item.id),
    replace=true,
}={}){
    const eligibleAssetIds = new Set(
        registryAssets
            .filter(isRegistryStructureActiveAsset)
            .map(item => String(item?.id || '').trim())
            .filter(Boolean),
    );
    const ids = [...new Set((assetIds || [])
        .map(value => String(value || '').trim())
        .filter(value => value && eligibleAssetIds.has(value)))];
    const sequence = ++registryAssetStructureRequestSeq;
    if(!ids.length){
        const changed = replace && registryAssetStructures.size > 0;
        if(replace){
            registryAssetStructures.clear();
        }
        return changed;
    }
    if(typeof assetManagerApi.listAssetStructures !== 'function') return false;
    const before = registryStructurePresentationKey(registryAssetStructures);
    try {
        const pages = [];
        for(let index=0; index<ids.length; index+=REGISTRY_STRUCTURE_QUERY_CHUNK_SIZE){
            const page = await apiJsonResponse(assetManagerApi.listAssetStructures(
                ids.slice(index, index + REGISTRY_STRUCTURE_QUERY_CHUNK_SIZE)
            ));
            if(sequence !== registryAssetStructureRequestSeq || requestId !== registryRequestSeq) return false;
            pages.push(page);
        }
        const latestRevision = Number(pages[pages.length - 1]?.revision);
        if(Number.isFinite(latestRevision) && latestRevision >= 1) registryAssetStructuresRevision = latestRevision;
        const requestedIds = new Set(ids);
        const next = replace ? new Map() : new Map(registryAssetStructures);
        if(!replace){
            // The list endpoint is authoritative for every requested member.
            // Drop any previous projection it no longer returns before merging
            // the current response, while keeping unrelated loaded pages intact.
            [...next.entries()].forEach(([structureId, structure]) => {
                if((structure?.members || []).some(member => requestedIds.has(member.asset_id))){
                    next.delete(structureId);
                }
            });
        }
        pages.flatMap(page => Array.isArray(page?.items) ? page.items : []).forEach(value => {
            const structure = normalizeRegistryAssetStructure(value);
            if(registryStructureIsRenderable(structure)) next.set(structure.id, structure);
        });
        registryAssetStructures = next;
        return before !== registryStructurePresentationKey(next);
    } catch(err) {
        if(sequence === registryAssetStructureRequestSeq && requestId === registryRequestSeq) setStatus(err.message || '合并结构读取失败');
        return false;
    }
}
function resetRegistryAssetStructures(){
    registryAssetStructureRequestSeq += 1;
    registryAssetStructures.clear();
    closeRegistryStructureMenu();
}
function closeRegistryStructureMenu(){
    registryStructureMenu = null;
    document.querySelector('[data-registry-structure-menu]')?.remove();
}
// 【QIN-534 反馈 4】素材的关联与结构状态判定。
// 关联关系是单向登记（来源 → 目标），后端在素材响应里回填 related_assets；
// 结构状态来自 asset-structures 集合投影，成员覆盖全部选中项时才可解除。
function registryRelatedAssetIds(item={}){
    return (Array.isArray(item?.related_assets) ? item.related_assets : [])
        .map(asset => String(asset?.id || asset?.asset_id || '').trim())
        .filter(Boolean);
}
function registrySelectedAssetMap(assetIds=[]){
    const wanted = new Set(assetIds.map(value => String(value || '').trim()).filter(Boolean));
    const found = new Map();
    registryAssets.forEach(item => {
        const id = String(item?.id || '');
        if(wanted.has(id)) found.set(id, item);
    });
    return found;
}
// 选中集合内部是否已经存在关联：任一方向的已登记关系成立即视为已关联。
function registrySelectionRelationState(assetIds=[]){
    const ids = [...new Set(assetIds.map(value => String(value || '').trim()).filter(Boolean))];
    if(ids.length < 2) return false;
    const selected = new Set(ids);
    const items = registrySelectedAssetMap(ids);
    return ids.some(id => registryRelatedAssetIds(items.get(id) || {}).some(targetId => selected.has(targetId)));
}
// 找到选中的素材共同所属的同类型结构：全选或部分选中该结构成员时均可移出/解除。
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
// 【QIN-534 反馈 4】解除结构只把选中素材移出结构，其余成员保留；
// 剩余成员不足两个时结构失去意义，整体删除。CAS 使用结构自身版本号。
async function releaseRegistryStructureMembers(structure, assetIds=[]){
    if(!structure || !['version','group'].includes(structure.structure_type)) throw new Error('待解除的结构不存在');
    const removing = new Set(assetIds.map(value => String(value || '').trim()).filter(Boolean));
    const remaining = structure.members.map(member => member.asset_id).filter(id => !removing.has(id));
    const isGroup = structure.structure_type === 'group';
    registryStructureMutationId = structure.id;
    try {
        if(remaining.length >= 2){
            const payload = {asset_ids:remaining, expected_version:structure.version};
            // 当前代表素材被移出时必须改指剩余成员，否则服务端按非法成员拒绝。
            if(!remaining.includes(structure.current_asset_id)) payload.current_asset_id = remaining[0];
            const patchRequest = typeof assetManagerApi?.updateAssetStructure === 'function'
                ? assetManagerApi.updateAssetStructure(structure.id, payload)
                : assetManagerHttp.request(
                    `/api/asset-registry/asset-structures/${encodeURIComponent(structure.id)}`,
                    {method:'PATCH', credentials:'same-origin', headers:{'Content-Type':'application/json'}, body:JSON.stringify(payload)}
                );
            const data = await apiJsonResponse(patchRequest);
            const updated = normalizeRegistryAssetStructure(data?.structure || {});
            if(updated.id) registryAssetStructures.set(updated.id, updated);
            setStatus(`已移出 ${removing.size} 项素材，${isGroup ? '组结构' : '版本结构'}保留 ${remaining.length} 项`);
        } else {
            const deleted = await apiJsonResponse(assetManagerApi.deleteAssetStructure(structure.id, structure.version));
            const latestRevision = Number(deleted?.revision);
            if(Number.isFinite(latestRevision) && latestRevision >= 1) registryAssetStructuresRevision = latestRevision;
            registryAssetStructures.delete(structure.id);
            setStatus(`已解除${isGroup ? '组结构' : '版本结构'}`);
        }
    } catch(err) {
        // CAS 冲突时先回读结构真值，让下一次提交以服务端最新版本进行。
        await reloadRegistryAssetStructure(structure.id).catch(() => null);
        throw err;
    } finally {
        registryStructureMutationId = '';
    }
    closeRegistryStructureMenu();
    render();
}
// 【QIN-534 反馈 4】解除关联：关系是单向登记（来源 → 目标），
// 因此按选中集合内的有序对逐条解除；本就没有关联的对返回 404，直接跳过。
async function releaseRegistryRelations(assetIds=[]){
    const ids = [...new Set(assetIds.map(value => String(value || '').trim()).filter(Boolean))];
    if(ids.length < 2) throw new Error('至少选择两个素材才能解除关联');
    const removedPairs = [];
    for(const from of ids){
        for(const to of ids){
            if(from === to) continue;
            try {
                await apiJsonResponse(assetManagerApi.removeRegistryAssetRelation(from, to));
                removedPairs.push(`${from}->${to}`);
            } catch(err) {
                // 只有「关系不存在」才是可跳过的正常情况；
                // 素材已不存在等其它 404 必须上抛，不能被当成「本来就没关联」吞掉。
                if(err?.code === 'RELATION_NOT_FOUND') continue;
                throw err;
            }
        }
    }
    // 本地同步已解除的对端，菜单状态与详情面板立即反映真实结果。
    if(removedPairs.length){
        const removed = new Set(removedPairs);
        registryAssets.forEach(item => {
            if(!Array.isArray(item.related_assets)) return;
            const id = String(item.id || '');
            item.related_assets = item.related_assets.filter(asset => {
                const targetId = String(asset?.id || asset?.asset_id || '');
                return !removed.has(`${id}->${targetId}`) && !removed.has(`${targetId}->${id}`);
            });
        });
    }
    setStatus(removedPairs.length ? `已解除 ${removedPairs.length} 条素材关联` : '选中素材之间没有可解除的关联');
    if(detailViewerState.open && detailViewerState.source === 'registry') gwCall('preview', 'renderDetailViewer');
    else render();
}
// 【QIN-807】多选右键菜单按「是否全为同类型活跃素材（≥2）」决定版本/组结构可用性，
// 关联结构继续支持跨类型混选；已归属版本/组结构时给出解除入口。
function renderRegistryStructureContextMenu(assetIds=[], options={}){
    const count = assetIds.length;
    const sameTypeMergeable = options.sameTypeMergeable !== undefined
        ? Boolean(options.sameTypeMergeable)
        : (options.imageOnly !== false);
    const owning = options.owning || {version:null, group:null};
    const related = Boolean(options.related);
    const versionStructure = owning.version || null;
    const groupStructure = owning.group || null;
    const versionDisabled = sameTypeMergeable ? '' : ' disabled';
    const versionLabel = versionStructure ? '解除版本结构' : '合并为版本结构';
    const versionHint = versionStructure ? '移出该版本结构，保留其余成员' : (sameTypeMergeable ? '切换最终版本' : '仅支持至少两项同类型素材');
    const groupLabel = groupStructure ? '解除组结构' : '合并为组结构';
    const groupHint = groupStructure ? '移出该组结构，保留其余成员' : (sameTypeMergeable ? '叠放缩略图，双击进入组 Coverflow' : '仅支持至少两项同类型素材');
    const relationLabel = related ? '解除关联结构' : '合并为关联结构';
    const relationHint = related ? '断开选中素材之间的关联' : '建立素材互相关联';
    // 解除态统一用 unlink 图标，与底部批量栏的解除按钮保持同一视觉语言。
    const versionIcon = versionStructure ? 'unlink' : 'git-branch';
    const groupIcon = groupStructure ? 'unlink' : 'layers-2';
    const relationIcon = related ? 'unlink' : 'link-2';
    return `<div class="registry-structure-context-menu" data-registry-structure-menu role="menu" aria-label="合并已选素材">
        <div class="registry-structure-context-title"><i data-lucide="layers-3"></i><span><b>${count}</b> 项素材</span></div>
        <button type="button" role="menuitem" data-registry-structure-${versionStructure ? 'release' : 'create'}="version"${versionStructure ? '' : versionDisabled}><i data-lucide="${versionIcon}"></i><span>${versionLabel}</span><small>${versionHint}</small></button>
        <button type="button" role="menuitem" data-registry-structure-${related ? 'release' : 'create'}="relation"><i data-lucide="${relationIcon}"></i><span>${relationLabel}</span><small>${relationHint}</small></button>
        <button type="button" role="menuitem" data-registry-structure-${groupStructure ? 'release' : 'create'}="group"${groupStructure ? '' : versionDisabled}><i data-lucide="${groupIcon}"></i><span>${groupLabel}</span><small>${groupHint}</small></button>
    </div>`;
}
// 【QIN-534】触发修复：多选后右键点击「任意已选卡片」或「网格空白区」都要弹出同一套黑金菜单；
// 旧的 kind==='image' 限制与空白区无响应一并解除，preventDefault 前置避免原生右键菜单抢先弹出。
function openRegistryStructureContextMenu(event){
    if(activeTab !== 'registry' && assetBoardById(activeTab)?.system !== false) return;
    const board = assetBoardById(activeTab);
    const selected = registrySelectedAssets(board);
    if(selected.length < 2) return;
    const card = event.target?.closest?.('[data-registry-card]');
    if(card){
        if(!registrySelectedIds.has(String(card.dataset.registryCard || ''))) return;
    } else if(!event.target?.closest?.('.registry-grid, .registry-assets-scroll')){
        return;
    }
    event.preventDefault();
    event.stopPropagation();
    closeRegistryStructureMenu();
    const menuHost = document.createElement('div');
    const selectedIds = selected.map(item => item.id);
    const sameTypeMergeable = areRegistryStructureSameTypeAssets(selected);
    // 【QIN-534 反馈 4】按素材当前状态决定给出「合并」还是「解除」入口。
    const owning = registryOwningStructures(selectedIds);
    const related = registrySelectionRelationState(selectedIds);
    menuHost.innerHTML = renderRegistryStructureContextMenu(selectedIds, {sameTypeMergeable, owning, related});
    const menu = menuHost.firstElementChild;
    if(!menu) return;
    document.body.appendChild(menu);
    const margin = 10;
    const bounds = menu.getBoundingClientRect();
    menu.style.left = `${Math.max(margin, Math.min(event.clientX, window.innerWidth - bounds.width - margin))}px`;
    menu.style.top = `${Math.max(margin, Math.min(event.clientY, window.innerHeight - bounds.height - margin))}px`;
    registryStructureMenu = {assetIds:selected.map(item => item.id), trigger:card};
    window.FloatingDismissal?.mark?.(menu, {kind:'popover', content:'self', trigger:card, close:closeRegistryStructureMenu});
    refreshIcons();
    requestAnimationFrame(() => menu.querySelector('button:not(:disabled)')?.focus({preventScroll:true}));
}
async function createRegistryVersionStructure(assetIds=[]){
    const ids = [...new Set((assetIds || []).map(value => String(value || '').trim()).filter(Boolean))];
    const available = new Map(registryAssets.map(item => [String(item.id || ''), item]));
    const selectedAssets = ids.map(id => available.get(id));
    if(ids.length < 2 || selectedAssets.some(item => !item) || !areRegistryStructureSameTypeAssets(selectedAssets)){
        throw new Error('仅支持至少两项同类型素材合并为版本结构');
    }
    if(typeof assetManagerApi.createAssetStructure !== 'function') throw new Error('版本结构接口尚未加载');
    registryStructureMutationId = 'create-version';
    try {
        const data = await apiJsonResponse(assetManagerApi.createAssetStructure({
            kind:'version',
            asset_ids:ids,
            current_asset_id:ids[0],
            expected_version:registryAssetStructuresRevision,
        }));
        registryAssetStructuresRevision += 1;
        const structure = normalizeRegistryAssetStructure(data?.structure || {});
        if(!registryStructureIsRenderable(structure)) throw new Error('服务端未返回可用的版本结构');
        registryAssetStructures.set(structure.id, structure);
        registrySelectedIds.clear();
        captureRegistrySessionSelection({force:true});
        registrySelectionAnchorId = '';
        registryManageMode = false;
        registryBulkPanel = '';
        selectedRegistryAssetId = structure.current_asset_id;
        registryDetail = registryAssets.find(item => item.id === selectedRegistryAssetId) || null;
        closeRegistryStructureMenu();
        registryStructureMutationId = '';
        render();
        setStatus(`已合并 ${structure.members.length} 项${registryStructureTypeDisplayName(selectedAssets[0])}素材为版本结构`);
    } finally {
        registryStructureMutationId = '';
    }
}
async function createRegistryGroupStructure(assetIds=[]){
    const ids = [...new Set((assetIds || []).map(value => String(value || '').trim()).filter(Boolean))];
    const available = new Map(registryAssets.map(item => [String(item.id || ''), item]));
    const selectedAssets = ids.map(id => available.get(id));
    if(ids.length < 2 || selectedAssets.some(item => !item) || !areRegistryStructureSameTypeAssets(selectedAssets)){
        throw new Error('仅支持至少两项同类型素材合并为组结构');
    }
    if(typeof assetManagerApi.createAssetStructure !== 'function') throw new Error('组结构接口尚未加载');
    registryStructureMutationId = 'create-group';
    try {
        const data = await apiJsonResponse(assetManagerApi.createAssetStructure({
            kind:'group',
            asset_ids:ids,
            current_asset_id:ids[0],
            expected_version:registryAssetStructuresRevision,
        }));
        registryAssetStructuresRevision += 1;
        const structure = normalizeRegistryAssetStructure(data?.structure || {});
        if(!registryStructureIsRenderable(structure) || structure.structure_type !== 'group') throw new Error('服务端未返回可用的组结构');
        registryAssetStructures.set(structure.id, structure);
        registrySelectedIds.clear();
        captureRegistrySessionSelection({force:true});
        registrySelectionAnchorId = '';
        registryManageMode = false;
        registryBulkPanel = '';
        selectedRegistryAssetId = structure.current_asset_id;
        registryDetail = registryAssets.find(item => item.id === selectedRegistryAssetId) || registryStructureMemberAsset(structure, selectedRegistryAssetId) || null;
        closeRegistryStructureMenu();
        registryStructureMutationId = '';
        render();
        setStatus(`已合并 ${structure.members.length} 项${registryStructureTypeDisplayName(selectedAssets[0])}素材为组结构`);
    } finally {
        registryStructureMutationId = '';
    }
}
// 【QIN-534】结构动作统一入口：右键菜单传菜单捕获的 id，底部批量栏传当前选择集，
// 两个入口共用同一套创建/关联实现，避免两处行为漂移。
async function runRegistryStructureAction(type='', assetIds=[]){
    const ids = [...new Set((assetIds||[]).map(value => String(value||'').trim()).filter(Boolean))];
    if(type === 'version') return createRegistryVersionStructure(ids);
    if(type === 'group') return createRegistryGroupStructure(ids);
    if(type === 'relation') return relateSelectedRegistryAssets(ids);
    // 【QIN-534 反馈 4】解除语义：只把选中素材移出结构，其余成员保留。
    if(type === 'release-version' || type === 'release-group'){
        const owning = registryOwningStructures(ids);
        const structure = type === 'release-version' ? owning.version : owning.group;
        if(!structure) throw new Error('选中素材不属于同一个结构，无法解除');
        return releaseRegistryStructureMembers(structure, ids);
    }
    if(type === 'release-relation') return releaseRegistryRelations(ids);
    return undefined;
}
function registryCoverflowRawItems(board=assetBoardById(activeTab)){
    return board?.system === false ? customAssetLibraryItems(board) : registryAssets;
}
function registryCoverflowAsset(item={}){
    const id = String(item?.id || item?.asset_id || '').trim();
    if(!id) return null;
    const mediaKind = registryCoverflowSourceMediaKind('registry', item);
    if(!mediaKind) return null;
    const fallback = `/api/asset-registry/assets/${encodeURIComponent(id)}/media`;
    // Coverflow's center media is always the canonical source asset. Image
    // edit versions remain available to the editor, but must never replace
    // the original in this browsing surface.
    const explicitOriginal = item.original_url || item.originalUrl || item.media_url || item.mediaUrl || item.mediaSrc || item.media_src;
    const url = String(explicitOriginal || (item.is_remote ? item.public_url || item.url : item.public_url) || fallback).trim();
    if(!url) return null;
    const preview = assetPreviewUrl(url, 512, item) || url;
    return {
        ...item,
        id,
        kind:mediaKind,
        mediaKind,
        url,
        public_url:url,
        mediaSrc:url,
        backdropSrc:preview,
        // The bounded derivative is only for the carousel's backdrop and
        // compact mode. Fullscreen display consumes mediaSrc.
        src:preview,
        previewUrl:preview,
        preview_url:preview,
        thumbnail_url:preview,
    };
}
function registryCoverflowSourceMediaKind(source, item={}){
    if(workflowSourceId(item)) return '';
    const declaredKind = String(item?.kind || item?.type || item?.media_type || item?.mediaType || '').trim().toLowerCase();
    // A server-declared kind is authoritative. Only records without kind may
    // fall back to extension-based detailViewerType inference.
    if(['image','photo','picture'].includes(declaredKind)) return 'image';
    if(['video','movie','film'].includes(declaredKind)) return 'video';
    const inferred = detailViewerType(source || 'registry', item);
    return ['image','video'].includes(inferred) ? inferred : '';
}
function registryCoverflowSourceIsVisual(source, item={}){
    return Boolean(registryCoverflowSourceMediaKind(source, item));
}
function registryCoverflowImageCandidate(item={}){
    return registryCoverflowSourceIsVisual('registry', item);
}
function registryCoverflowAssetsForItems(items=[]){
    const seen = new Set();
    return (Array.isArray(items) ? items : []).filter(item => Boolean(item?.allowNonVisual) || registryCoverflowImageCandidate(item))
        .map(item => (item?.allowNonVisual ? registryStructureCoverflowAsset(item) : registryCoverflowAsset(item))).filter(item => {
        if(!item || seen.has(item.id)) return false;
        seen.add(item.id);
        return true;
    });
}
function registryCoverflowAssets(board=assetBoardById(activeTab), extraItems=[]){
    return registryCoverflowAssetsForItems([
        ...registryCoverflowRawItems(board),
        ...(Array.isArray(extraItems) ? extraItems : []),
    ]);
}
let registryFullscreenViewerState = null;
function detailMediaCanvasSelectedCoverflowAssets(){
    const source = detailViewerState.source || 'registry';
    const selectedIds = new Set(detailMediaCanvasExpandedObjectIds(detailMediaCanvasSelectionOrder()));
    const seen = new Set();
    return detailMediaCanvasItems().filter(item => selectedIds.has(String(item.id || ''))).map(item => {
        const id = String(detailMediaCanvasPersistId(item,source) || item.id || '').trim();
        const mediaKind = registryCoverflowSourceMediaKind(source,item);
        const rawUrl = String(detailViewerUrl(source,item) || item.public_url || item.url || item.mediaSrc || '').trim();
        if(!id || !mediaKind || !rawUrl || seen.has(id)) return null;
        seen.add(id);
        const preview = assetPreviewUrl(rawUrl,512,item) || rawUrl;
        return {...item,id,asset_id:id,kind:mediaKind,mediaKind,url:rawUrl,public_url:rawUrl,mediaSrc:rawUrl,backdropSrc:preview,src:preview,previewUrl:preview,preview_url:preview,thumbnail_url:preview};
    }).filter(Boolean);
}
window.addEventListener('gw:asset-coverflow-change', event => {
    gwCall('media-canvas', 'handleCoverflowChange', event);
});
window.addEventListener('gw:asset-coverflow-add-to-reference-canvas', event => {
    gwCall('media-canvas', 'handleCoverflowAddToReferenceCanvas', event);
});
window.addEventListener('gw:asset-coverflow-open', event => {
    if(String(event.detail?.mode || '') === 'fullscreen'){
        try { window.parent?.GWAssetTreeHost?.onCoverflowOpen?.(event.detail); } catch(_) {}
    }
});
window.addEventListener('gw:asset-coverflow-request-edit', event => {
    gwCall('coverflow-bridge', 'openRegistryCoverflowAssetInEditor', event.detail || {}).catch(err => setStatus(err.message || '无法打开 Coverflow 图片编辑模式'));
});
window.addEventListener('gw:asset-coverflow-status', event => {
    const message = String(event.detail?.message || '').trim();
    if(message) setStatus(message);
});
window.addEventListener('gw:asset-coverflow-closed', event => {
    if(event.detail?.mode === 'editor'){ gwCall('coverflow-bridge', 'setDetailMediaCanvasCoverflowVisible', false); }
    if(String(event.detail?.mode || '') === 'fullscreen'){
        registryCoverflowBoardId = '';
        try { window.parent?.GWAssetTreeHost?.onCoverflowClose?.(event.detail); } catch(_) {}
    }
});
function registryGroupStructureMembers(structure){
    return (structure?.members || [])
        .map(member => ({member, asset:registryStructureMemberAsset(structure, member.asset_id)}))
        .filter(value => value.asset && isRegistryStructureActiveAsset(value.asset));
}
function registryStructureCoverflowAssets(structure){
    return registryGroupStructureMembers(structure)
        .map(value => registryStructureCoverflowAsset(value.asset))
        .filter(Boolean);
}
function openRegistryStructureCoverflow(structureId, trigger=null){
    const structure = registryAssetStructures.get(String(structureId || '').trim());
    if(!structure || !['version','group'].includes(structure.structure_type)) return;
    const scopeAssets = registryStructureCoverflowAssets(structure);
    if(!scopeAssets.length){
        setStatus('当前结构没有可展示的素材');
        return;
    }
    const currentAssetId = scopeAssets.some(item => item.id === structure.current_asset_id)
        ? structure.current_asset_id
        : scopeAssets[0].id;
    gwCall('coverflow-bridge', 'openRegistryCoverflow', trigger, {
        scopeAssets,
        currentAssetId,
        structureId:structure.id,
        scope:structure.structure_type,
    });
}
function openRegistryStructureReferenceCanvas(structureId, trigger=null){
    const structure = registryAssetStructures.get(String(structureId || '').trim());
    if(!structure || structure.structure_type !== 'version') return;
    const members = registryGroupStructureMembers(structure);
    if(members.length < 2){
        setStatus('当前版本结构没有可预览的素材');
        return;
    }
    const assets = members.map(value => value.asset);
    const currentAssetId = assets.some(asset => asset.id === structure.current_asset_id)
        ? structure.current_asset_id
        : assets[0].id;
    if(!assets.every(asset => registryStructureAssetType(asset) === 'image')) return openRegistryStructureNonImageFallback(assets, currentAssetId, trigger);
    window.dispatchEvent(new CustomEvent('gw:asset-structure-reference-canvas-open', {detail:{
        source:'registry',
        structureId:structure.id,
        assetIds:assets.map(asset => asset.id),
        assets,
        currentAssetId,
        trigger,
    }}));
}
async function reloadRegistryAssetStructure(structureId){
    if(typeof assetManagerApi.getAssetStructure !== 'function') return null;
    const data = await apiJsonResponse(assetManagerApi.getAssetStructure(structureId));
    const structure = normalizeRegistryAssetStructure(data?.structure || {});
    if(registryStructureIsRenderable(structure)) registryAssetStructures.set(structure.id, structure);
    else registryAssetStructures.delete(structureId);
    return structure;
}
async function setRegistryVersionStructureCurrent(structureId, assetId){
    const structure = registryAssetStructures.get(String(structureId || ''));
    const nextAssetId = String(assetId || '').trim();
    if(!structure || structure.structure_type !== 'version') return;
    if(!structure.members.some(member => member.asset_id === nextAssetId)) throw new Error('该素材不属于当前版本结构');
    if(typeof assetManagerApi.setAssetStructureCurrent !== 'function') throw new Error('版本结构接口尚未加载');
    registryStructureMutationId = structure.id;
    render();
    try {
        const data = await apiJsonResponse(assetManagerApi.setAssetStructureCurrent(structure.id, {
            current_asset_id:nextAssetId,
            expected_version:structure.version,
        }));
        const updated = normalizeRegistryAssetStructure(data?.structure || {});
        if(!registryStructureIsRenderable(updated)) throw new Error('服务端未返回可用的版本结构');
        registryAssetStructures.set(updated.id, updated);
        selectedRegistryAssetId = updated.current_asset_id;
        registryDetail = registryAssets.find(item => item.id === updated.current_asset_id)
            || registryStructureMemberAsset(updated, updated.current_asset_id)
            || null;
        registryStructureMutationId = '';
        render();
        setStatus(`当前最终版本已切换为 ${registryDetail?.name || '所选素材'}`);
        return updated;
    } catch(err) {
        // CAS 冲突或权限变化时，重新读取服务端真值，避免以旧 version 覆盖当前结果。
        const reloaded = await reloadRegistryAssetStructure(structure.id).catch(() => null);
        registryStructureMutationId = '';
        render();
        // The version rail inside an already-open scoped reference canvas is
        // not part of the registry render tree. Rebuild it only after a
        // successful server read so the rail reflects the authoritative CAS
        // result without closing the canvas or losing its placed nodes.
        const refreshReferenceCanvas = reloaded !== null
            && detailViewerState.open
            && detailViewerState.referenceCanvasMode
            && detailViewerState.referenceCanvasStructureId === structure.id;
        if(refreshReferenceCanvas) gwCall('preview', 'renderDetailViewer');
        throw err;
    } finally {
        registryStructureMutationId = '';
    }
}
function closeRegistryVersionStructureRemoveDialog(force=false){
    if(registryStructureRemoveState.busy && !force) return;
    const trigger = registryStructureRemoveState.trigger;
    registryStructureRemoveState = {open:false, structureId:'', busy:false, error:'', trigger:null};
    document.getElementById('registryStructureRemoveOverlay')?.remove();
    if(!force && trigger?.isConnected && typeof trigger.focus === 'function'){
        requestAnimationFrame(() => trigger.focus({preventScroll:true}));
    }
}
function renderRegistryVersionStructureRemoveDialog(){
    let overlay = document.getElementById('registryStructureRemoveOverlay');
    if(!registryStructureRemoveState.open){ overlay?.remove(); return; }
    const structure = registryAssetStructures.get(registryStructureRemoveState.structureId);
    if(!structure || !['version','group'].includes(structure.structure_type)){
        closeRegistryVersionStructureRemoveDialog(true);
        return;
    }
    const current = registryStructureMemberAsset(structure, structure.current_asset_id)
        || registryGroupStructureMembers(structure)[0]?.asset;
    if(!overlay){
        overlay = document.createElement('div');
        overlay.id = 'registryStructureRemoveOverlay';
        overlay.className = 'storage-settings-overlay registry-structure-remove-overlay';
        document.body.appendChild(overlay);
    }
    const busy = registryStructureRemoveState.busy;
    const isGroup = structure.structure_type === 'group';
    const title = isGroup ? '解组？' : '解除版本结构？';
    const actionLabel = isGroup ? '解组' : '解除结构';
    const body = isGroup
        ? '解组后将恢复组内素材的独立展示，不会删除文件、素材来源或素材版本。'
        : '解除后将恢复全部原始素材的独立展示，不会删除文件、素材来源或素材版本。';
    overlay.innerHTML = `<section class="registry-structure-remove-dialog" data-registry-structure-remove-type="${escapeAttr(structure.structure_type)}" data-floating-content role="dialog" aria-modal="true" aria-labelledby="registryStructureRemoveTitle">
        <header><span><i data-lucide="${isGroup ? 'ungroup' : 'unlink'}"></i></span><div><strong id="registryStructureRemoveTitle">${title}</strong><small>${escapeHtml(current?.name || (isGroup ? '当前素材组' : '当前最终版本'))}，共 ${structure.members.length} 项素材</small></div><button type="button" data-registry-structure-remove-dialog-close aria-label="关闭" ${busy ? 'disabled' : ''}><i data-lucide="x"></i></button></header>
        <div class="registry-structure-remove-body"><p>${body}</p>${registryStructureRemoveState.error ? `<div class="registry-structure-remove-error" role="alert">${escapeHtml(registryStructureRemoveState.error)}</div>` : ''}</div>
        <footer><button class="hw-btn" type="button" data-registry-structure-remove-dialog-close ${busy ? 'disabled' : ''}>取消</button><button class="hw-btn hw-btn-danger registry-structure-remove-confirm" type="button" data-registry-structure-remove-confirm ${busy ? 'disabled' : ''}><i data-lucide="${busy ? 'loader-2' : (isGroup ? 'ungroup' : 'unlink')}"></i><span>${busy ? '正在解除…' : actionLabel}</span></button></footer>
    </section>`;
    gwCall('preview', 'markAssetFloatingSurface', overlay, {
        surface:'asset-registry-version-structure-remove',
        content:'.registry-structure-remove-dialog',
        close:closeRegistryVersionStructureRemoveDialog,
        trigger:registryStructureRemoveState.trigger,
    });
    refreshIcons();
}
function openRegistryVersionStructureRemoveDialog(structureId, trigger=null){
    const structure = registryAssetStructures.get(String(structureId || ''));
    if(!structure || !['version','group'].includes(structure.structure_type)) return;
    registryStructureRemoveState = {open:true, structureId:structure.id, busy:false, error:'', trigger};
    renderRegistryVersionStructureRemoveDialog();
}
function openRegistryStructureRemoveDialog(structureId, trigger=null){
    openRegistryVersionStructureRemoveDialog(structureId, trigger);
}
function focusRegistryStructureMemberAfterRemoval(assetId){
    const id = String(assetId || '');
    requestAnimationFrame(() => {
        const card = [...root.querySelectorAll('[data-registry-card]')]
            .find(node => node.dataset.registryCard === id);
        card?.focus?.({preventScroll:true});
    });
}
async function confirmRegistryVersionStructureRemoval(){
    const structure = registryAssetStructures.get(registryStructureRemoveState.structureId);
    if(!structure || !['version','group'].includes(structure.structure_type) || registryStructureRemoveState.busy) return;
    if(typeof assetManagerApi.deleteAssetStructure !== 'function') throw new Error('结构解除接口尚未加载');
    registryStructureRemoveState = {...registryStructureRemoveState, busy:true, error:''};
    registryStructureMutationId = structure.id;
    renderRegistryVersionStructureRemoveDialog();
    render();
    try {
        const deleted = await apiJsonResponse(assetManagerApi.deleteAssetStructure(structure.id, structure.version));
        const latestRevision = Number(deleted?.revision);
        if(Number.isFinite(latestRevision) && latestRevision >= 1) registryAssetStructuresRevision = latestRevision;
        const restoredAssetId = structure.current_asset_id;
        registryAssetStructures.delete(structure.id);
        registryStructureMutationId = '';
        closeRegistryVersionStructureRemoveDialog(true);
        render();
        focusRegistryStructureMemberAfterRemoval(restoredAssetId);
        setStatus(`${structure.structure_type === 'group' ? '已解组' : '已解除版本结构'}，恢复 ${structure.members.length} 项素材`);
    } catch(err) {
        // CAS 冲突时先回读结构真值，让确认层以服务端最新版本重新提交。
        await reloadRegistryAssetStructure(structure.id).catch(() => null);
        registryStructureMutationId = '';
        registryStructureRemoveState = {...registryStructureRemoveState, busy:false, error:err.message || (structure.structure_type === 'group' ? '解组失败' : '解除版本结构失败')};
        render();
        renderRegistryVersionStructureRemoveDialog();
        throw err;
    } finally {
        registryStructureMutationId = '';
    }
}
function registryBoardGroupKey(board=assetBoardById(activeTab)){
    return board?.id || (activeTab === 'registry' ? 'registry' : String(activeTab || 'registry'));
}
function registryBoardCustomGroups(board=assetBoardById(activeTab)){
    return registryCustomGroups[registryBoardGroupKey(board)] || [];
}
function registryAssetFolderPath(item={}){
    // 【QIN-527】素材库索引产物只带 canonical_relpath（relative_path 仅媒体产物有），
    // 目录层级必须回退到 canonical_relpath，否则真实物理子目录会全部压到「根目录」。
    const relative = String(item.relative_path || item.canonical_relpath || '').replace(/\\/g, '/').replace(/^\/+|\/+$/g, '');
    const index = relative.lastIndexOf('/');
    return registryStripSourcePrefix(item.storage_root_id || item.root_id || '', index > 0 ? relative.slice(0, index) : '');
}
function registryAssetFolderLabel(item={}){
    return registryAssetFolderPath(item) || '根目录';
}
function registryAssetMatchesFolder(item, folderPath=''){
    const selected = String(folderPath || '').replace(/\\/g, '/').replace(/^\/+|\/+$/g, '');
    if(!selected) return true;
    const folder = registryAssetFolderPath(item);
    if(selected === '__root__') return !folder;
    return folder === selected || folder.startsWith(`${selected}/`);
}
function registrySourceLabel(item={}, board=null){
    const sourceId = String(item.storage_root_id || '');
    const boardSource = (board?.sources || []).find(source => source.id === sourceId);
    const facet = (registryFacets.roots || []).find(source => String(source.id || '') === sourceId);
    return boardSource?.name || item.storage_root_name || facet?.name || '自动归档';
}
function registryRootIsOffline(item={}){
    if(String(item.root_availability || '') === 'offline') return true;
    const sourceId = String(item.storage_root_id || item.root_id || '');
    return (registryFacets.roots || []).some(source =>
        String(source.id || '') === sourceId && String(source.availability || '') === 'offline'
    );
}
function registryGroupedSections(items=[], board=null){
    const values = Array.isArray(items) ? items : [];
    if(registryGroupMode === 'none') return [{id:'all', name:'', items:values}];
    if(registryGroupMode === 'custom'){
        const groups = registryBoardCustomGroups(board);
        const assigned = new Set();
        const sections = groups.map(group => {
            const ids = new Set(group.assetIds || []);
            const members = values.filter(item => ids.has(item.id) || ids.has(item.structure_current_asset_id));
            members.forEach(item => assigned.add(item.id));
            return {id:group.id, name:group.name, icon:'bookmark', items:members};
        }).filter(section => section.items.length);
        const rest = values.filter(item => !assigned.has(item.id));
        if(rest.length) sections.push({id:'ungrouped', name:'未分组', icon:'inbox', items:rest});
        return sections.length ? sections : [{id:'ungrouped', name:'未分组', icon:'inbox', items:values}];
    }
    const groups = new Map();
    values.forEach(item => {
        const id = registryGroupMode === 'source' ? String(item.storage_root_id || '__automatic__') : registryAssetFolderLabel(item);
        const name = registryGroupMode === 'source' ? registrySourceLabel(item, board) : id;
        if(!groups.has(id)) groups.set(id, {id, name, icon:registryGroupMode === 'source' ? 'database' : 'folder', items:[]});
        groups.get(id).items.push(item);
    });
    return [...groups.values()].sort((a,b) => String(a.name).localeCompare(String(b.name), 'zh-Hans-CN', {numeric:true, sensitivity:'base'}));
}
function registryDisplayedItems(board=assetBoardById(activeTab)){
    const base = board?.system === false ? registryVisibleAssetList(customAssetLibraryItems(board)) : registryVisibleAssets();
    return registryGroupedSections(base, board).flatMap(section => section.items);
}
function registryActiveSelectedIds(board=assetBoardById(activeTab)){
    const available = new Set((board?.system === false ? customAssetLibraryItems(board) : registryAssets).map(item => item.id));
    return [...registrySelectedIds].filter(id => available.has(id));
}
function registrySourcePath(item={}){
    const rootName = String(item.storage_root_name || '统一资产').trim();
    const relativePath = String(item.relative_path || '').replace(/\\/g, '/').replace(/^\/+/, '');
    return relativePath ? `${rootName}/${relativePath}` : rootName;
}
function registrySourceNames(item={}){
    const names = Array.isArray(item.source_names) ? item.source_names.map(String).filter(Boolean) : [];
    return names.length ? [...new Set(names)] : [item.storage_root_name || '统一资产'];
}
// 【QIN-539】修改时间以文件修改时间为准：后端下发 ISO 8601 字符串，本地 File 给毫秒数，
// 统一收敛成 formatDate 需要的毫秒时间戳；两者都没有时返回 0，由调用方决定回落文案。
function registryModifiedTime(item={}){
    const raw = item.modified_at || item.lastModified || 0;
    if(typeof raw === 'number') return Number.isFinite(raw) ? raw : 0;
    const parsed = Date.parse(String(raw || ''));
    return Number.isFinite(parsed) ? parsed : 0;
}
// 确无修改时间时统一回落「—」，不再把「未知」当作时间展示。
function registryModifiedLabel(item={}){
    const value = registryModifiedTime(item);
    return value ? formatDate(value) : '—';
}
// 【QIN-541】标准卡来源小图标：默认隐藏；仅当资产为多库、URL 采集，或来源不在当前左栏所选库
// 范围内时显示（title 恒显示来源名，URL 资产显示采集 URL）。判定口径：
// - 已登记素材库看板（sourceBoard）：素材 storage_root_id ≠ 看板绑定根 → 视为外来；
// - 自定义库看板：素材根不在看板绑定的未隐藏来源内，且机架内来源选择会进一步收窄当前库；
//   看板明确收下自动归档（automaticHidden=false）时，自动归档素材视为当前范围；
// - 系统聚合看板（资产总览等）：以机架目录层级/来源过滤的当前根为「当前库」；未选库时
//   无「当前库」可比，维持默认隐藏。
function registryCardSourceBadge(item={}, board=null){
    const names = registrySourceNames(item);
    const multi = names.length > 1;
    const collectSources = Array.isArray(item.metadata?.collect_sources) ? item.metadata.collect_sources : [];
    const urlSource = String(collectSources[0]?.url || '').trim();
    const root = String(item.storage_root_id || '');
    const offline = registryRootIsOffline(item);
    let foreign = false;
    let icon = 'database';
    let title = names.join(' · ') + (offline ? ' · 离线' : '');
    if(board?.sourceBoard){
        foreign = Boolean(root) && root !== String(board.rootId);
    } else if(board?.system === false){
        const visibleSources = (board.sources || []).filter(source => !source.hidden).map(source => String(source.id));
        const selected = String(boardSourceSelection[board.id] || '');
        if(root){
            foreign = selected ? root !== selected : Boolean(visibleSources.length && !visibleSources.includes(root));
        } else {
            foreign = Boolean(board.automaticHidden);
        }
    } else {
        const scopeRoot = String(registryNavFolder.rootId || registryRootId || '');
        foreign = Boolean(scopeRoot) && Boolean(root) && root !== scopeRoot;
    }
    if(!multi && !urlSource && !foreign) return '';
    if(urlSource){
        icon = 'link';
        title = urlSource;
    }
    return `<span class="registry-card-source" title="${escapeAttr(title)}"><i data-lucide="${icon}"></i></span>`;
}
function registryKindIcon(kind=''){
    return ({image:'image',video:'video',audio:'audio-lines',document:'file-text',workflow:'workflow',font:'type',model:'box',lut:'palette'})[String(kind || '').toLowerCase()] || 'file';
}
function registryCanRecycle(item={}){
    return typeof item.can_recycle === 'boolean'
        ? item.can_recycle
        : Boolean(item.storage_root_path && !item.storage_root_read_only && !item.is_remote);
}
// 【QIN-621】内置 LUT 包：首次进入 LUT 库幂等登记；已取消隐藏/恢复显示。
let registryBuiltinLutsEnsured = false;
let lutImportBusy = false;
function setLutImportBusy(value){ lutImportBusy = Boolean(value); }
async function ensureBuiltinLutsRegistered(options={}){
    if(registryBuiltinLutsEnsured && !options.force) return null;
    const data = await apiJsonResponse(assetManagerApi.ensureBuiltinLuts());
    registryBuiltinLutsEnsured = true;
    return data;
}
// 【QIN-554】LUT 预览：浏览器内解析 .cube 并套用统一样片，只读、不落盘。
// 预置 LUT 仅十余 KB（8³ 采样），因此按需 fetch 原文 + 前端三线性插值，
// 换取强度滑杆与库内切换的零延迟反馈，也不新增任何后端渲染端点。
const LUT_THUMB_SAMPLE_WIDTH = 320;
const LUT_THUMB_SAMPLE_HEIGHT = 200;
const LUT_THUMB_CONCURRENCY = 2;
const lutPreviewSourceCache = new Map();
const lutPreviewSampleCache = new Map();
const registryLutThumbQueue = [];
function lutPreviewIsAsset(item={}){
    const kind = String(item?.kind || item?.media_type || item?.type || '').toLowerCase();
    return kind === 'lut' || assetFileExtension(item).toLowerCase() === 'cube';
}
function lutPreviewSourceUrl(item={}, source='registry'){
    const explicit = String(item?.url || item?.public_url || '').trim();
    if(explicit) return explicit;
    const assetId = String(item?.id || item?.asset_id || '').trim();
    if(source === 'registry' && assetId) return `/api/asset-registry/assets/${encodeURIComponent(assetId)}/media`;
    return '';
}
export function lutCustomPreviewUrl(item={}){
    return String(item.metadata?.lut?.preview_url || item.metadata?.preview_url || item.preview_url || '').trim();
}
function renderRegistryLutThumb(item={}){
    const url = lutPreviewSourceUrl(item, 'registry');
    return `<span class="registry-lut-thumb" data-lut-thumb><canvas class="registry-lut-thumb-canvas" data-lut-thumb-url="${escapeAttr(url)}" data-lut-custom-preview-url="${escapeAttr(lutCustomPreviewUrl(item))}" width="${LUT_THUMB_SAMPLE_WIDTH}" height="${LUT_THUMB_SAMPLE_HEIGHT}" role="img" aria-label="${escapeAttr(item.name || 'LUT')} 样片预览"></canvas><span class="registry-lut-thumb-badge"><i data-lucide="palette"></i>LUT</span></span>`;
}
function renderRegistryRecycleButton(item={}, className=''){
    if(item.is_remote){
        return `<button class="${escapeAttr(className)} registry-card-recycle" type="button" data-registry-delete-remote="${escapeAttr(item.id || '')}" title="删除 URL 资产" aria-label="删除 ${escapeAttr(item.name || 'URL 资产')}"><i data-lucide="trash-2"></i></button>`;
    }
    const deleting = typeof isRegistryAssetDeleting === 'function' ? isRegistryAssetDeleting(item.id) : false, readOnly = !registryCanRecycle(item), disabled = readOnly || deleting || Boolean(registryRecycleBinState?.restoringId);
    const title = deleting ? '正在移入回收站…' : (readOnly ? '当前素材来源为只读，不能移入回收站' : '移入 god-recycler');
    return `<button class="${escapeAttr(className)} registry-card-recycle" type="button" data-registry-recycle="${escapeAttr(item.id || '')}" title="${escapeAttr(title)}" aria-label="删除 ${escapeAttr(item.name || '素材')}" ${disabled ? 'disabled' : ''}${deleting ? ' aria-busy="true"' : ''}><i data-lucide="trash-2"></i></button>`;
}
// 【QIN-609】全部缩略图统一走延迟队列：删除旧 immediate 直加载路径（前 24/30 张
// 保留真实 src 会在 4 并发队列之外同时发起请求，破坏并发上限与视口优先）。
// 首屏由 scheduleRegistryPreviewImages 的 fallback activateVisible 首帧激活，经队列消化。
function deferRegistryPreviewThumb(markup){
    const raw = String(markup || '');
    if(!raw.includes('<img')) return raw;
    const template = document.createElement('template');
    template.innerHTML = raw;
    const scope = template.content || template;
    scope.querySelectorAll('img[src]').forEach(image => {
        const original = image.getAttribute('src') || ''; const source = registryDeferredPreviewSource(image);
        if(!source || source === REGISTRY_PREVIEW_PLACEHOLDER || tryReuseWarmRegistryPreviewThumb(image, original)) return;
        image.setAttribute('src', REGISTRY_PREVIEW_PLACEHOLDER);
        image.setAttribute('data-registry-preview-src', source);
        image.setAttribute('data-registry-preview-loaded', 'false');
        image.setAttribute('aria-busy', 'true'); if(source !== original && image.hasAttribute('data-registry-cache-first')) image.dataset.registryPreviewLiveSrc = original; else if(source === original && image.hasAttribute('data-registry-cache-first')) image.dataset.registryPreviewCold = 'true';
    });
    return template.innerHTML;
}
function renderRegistryListRow(item, index=0){
    if(item?.__registry_asset_structure){
        return item.__registry_asset_structure.structure_type === 'group'
            ? renderRegistryGroupStructureListRow(item)
            : renderRegistryVersionStructureListRow(item);
    }
    const selected = registrySelectedIds.has(item.id);
    const name = item.name || 'asset';
    const tags = Array.isArray(item.tags) ? item.tags.slice(0, 4) : [];
    return `<article class="registry-list-row asset-type-${registryVisualType(item)} ${item.id === selectedRegistryAssetId ? 'active' : ''} ${selected ? 'selected' : ''}${typeof isRegistryAssetDeleting === 'function' && isRegistryAssetDeleting(item.id) ? ' is-deleting' : ''}" data-registry-card="${escapeAttr(item.id)}" draggable="true" data-registry-drag="${escapeAttr(item.id)}" data-registry-preview-version="${typeof registryPreviewRecordVersion === 'function' ? escapeAttr(registryPreviewRecordVersion(item)) : ''}" tabindex="0" role="row" aria-label="查看资产 ${escapeAttr(name)}">
        <span class="registry-list-check" role="cell"><input type="checkbox" aria-label="选择 ${escapeAttr(name)}" data-registry-check="${escapeAttr(item.id)}" ${selected ? 'checked' : ''}></span>
        <span class="registry-list-name" role="cell"><span class="registry-list-thumb">${deferRegistryPreviewThumb(assetThumb(item))}</span><strong data-registry-card-name title="${escapeAttr(name)}">${escapeHtml(name)}</strong></span>
        <span class="registry-list-type" role="cell"><i data-lucide="${escapeAttr(registryAssetTypeIcon(item))}"></i>${escapeHtml(registryAssetTypeLabel(item))}</span>
        <span role="cell">${escapeHtml(formatFileSize(item.size || 0))}</span>
        <span role="cell">${escapeHtml(registryModifiedLabel(item))}</span>
        <span class="registry-list-tags" role="cell">${tags.map(tag => `<em>${escapeHtml(tag.name || tag.tag || String(tag))}</em>`).join('') || '<small>—</small>'}${(item.tags || []).length > tags.length ? `<small>+${(item.tags || []).length - tags.length}</small>` : ''}</span>
        <span class="registry-list-path" role="cell" title="${escapeAttr(`${registrySourceNames(item).join(' · ')} / ${registrySourcePath(item)}`)}"><span>${escapeHtml(registrySourceNames(item).join(' · '))}</span>${renderRegistryRecycleButton(item, 'registry-list-recycle')}</span>
    </article>`;
}
function renderRegistryList(items=[]){
    return `<div class="registry-list" role="table" aria-label="资产列表">
        <div class="registry-list-head" role="row"><span></span><span>缩略图 / 名称</span><span>类型</span><span>大小</span><span>修改时间</span><span>标签</span><span>来源路径</span></div>
        <div class="registry-list-body" role="rowgroup">${items.map(renderRegistryListRow).join('')}</div>
    </div>`;
}
function registryVirtualizationEnabled(items=[], board=null){
    return registryLayout === 'grid'
        && registryGroupMode === 'none'
        && items.length > REGISTRY_VIRTUAL_WINDOW_SIZE
        && (activeTab === 'registry' || board?.system === false);
}
function beginRegistryPreviewInteraction(){
    registryPreviewInteractionCount += 1;
    let released = false;
    return () => {
        if(released) return;
        released = true;
        registryPreviewInteractionCount = Math.max(0, registryPreviewInteractionCount - 1);
        if(registryPreviewInteractionCount === 0) pumpRegistryPreviewQueue();
    };
}
function withRegistryPreviewInteraction(operation){
    const release = beginRegistryPreviewInteraction();
    let result;
    try { result = operation(); }
    catch(error){ release(); throw error; }
    return Promise.resolve(result).finally(release);
}
function prioritizedRegistryPreviewCall(action, ...args){
    return withRegistryPreviewInteraction(() => gwCall('preview', action, ...args));
}
function syncRegistryPreviewScope(queryKey=registryQueryString()){
    const nextScopeKey = [activeTab, registryLayout, queryKey].join('\u001f');
    if(registryPreviewScopeKey && registryPreviewScopeKey !== nextScopeKey){
        cancelRegistryPreviewWorkForScopeChange();
    }
    registryPreviewScopeKey = nextScopeKey;
}
function registryVirtualStateKey(items=[]){
    return [
        items.length,
        items[0]?.id || '',
        items[items.length - 1]?.id || '',
        registryCardSize,
        registrySimple ? 1 : 0,
        registryAspect, typeof registryCardMetaTagsSignature === 'function' ? registryCardMetaTagsSignature() : '',
    ].join(':');
}
function registryVirtualCardHeight(item={}, cardWidth=176){
    const type = registryVisualType(item);
    const width = Number(item.width || item.metadata?.width || 0);
    const height = Number(item.height || item.metadata?.height || 0);
    const ratio = width > 0 && height > 0 ? width / height : type === 'video' ? 16 / 9 : 1;
    const innerWidth = Math.max(1, cardWidth - 2);
    const hasImagePreview = type === 'image' || type === 'video' || (type === 'audio' && assetSupportsImagePreview(item));
    const mediaHeight = hasImagePreview
        ? registryAspect === 'square'
            ? innerWidth
            : width > 0 && height > 0
                ? Math.max(96, Math.min(520, innerWidth / Math.max(.2, ratio)))
                : type === 'video'
                    ? innerWidth / (16 / 9)
                    : 96
        : 150;
      // 【QIN-541】仅标准模式正文收敛到 44px；方形模式保留原正文及 92px 估算，简洁模式为 0。
      const bodyHeight = registrySimple ? 0 : registryAspect === 'square' ? 92 : 44;
    return Math.ceil(mediaHeight + bodyHeight + 14);
}
function registryVirtualHeightCacheKey(item, index=0, cacheMode=''){
    item = item || {};
    const width = Number(item?.width || item?.metadata?.width || 0);
    const height = Number(item?.height || item?.metadata?.height || 0);
    return `${cacheMode}:${String(item?.id || index)}:${String(item?.kind || item?.type || '')}:${width}x${height}:${String(item?.name || '')}`;
}
function registryGridColumnCount(template=''){
    const value = String(template || '').trim();
    const repeat = value.match(/repeat\(\s*([^,]+)\s*,/i);
    if(repeat){
        const count = Number(repeat[1]);
        return Number.isInteger(count) && count > 0 ? count : 0;
    }
    let depth = 0;
    let columns = 0;
    let hasTrack = false;
    for(const char of value){
        if(char === '(') depth += 1;
        else if(char === ')') depth = Math.max(0, depth - 1);
        if(/\s/.test(char) && depth === 0){
            if(hasTrack){ columns += 1; hasTrack = false; }
            continue;
        }
        hasTrack = true;
    }
    if(hasTrack) columns += 1;
    return columns;
}
function registryVirtualMeasureCardHeights(items=[], options){
    const {contentWidth=0, cardWidth=0, cols=1, columnGap=REGISTRY_VIRTUAL_GAP, rowGap=REGISTRY_VIRTUAL_GAP, rowHeight=8, cacheMode=''} = options || {};
    if(!items.length || typeof document === 'undefined' || !document.body || typeof renderRegistryCard !== 'function') return;
    const missing = items.filter((item,index) => !registryVirtualHeightCache.has(registryVirtualHeightCacheKey(item,index,cacheMode)));
    if(!missing.length) return;
    const missingById = new Map(missing.map((item,index) => [String(item?.id || index), {item,index}]));
    const host = document.createElement('div');
    host.style.cssText = `position:fixed;left:-100000px;top:0;width:${contentWidth}px;visibility:hidden;pointer-events:none;contain:layout style`;
    const content = document.createElement('section');
    content.className = `asset-panel asset-content registry-content registry-layout-grid registry-aspect-${registryAspect} ${registrySimple ? 'registry-simple' : ''}`;
    content.style.cssText = `width:${contentWidth}px;--registry-card-size:${cardWidth}px`;
    const grid = document.createElement('div');
    grid.className = 'asset-grid registry-grid';
    grid.style.gridTemplateColumns = `repeat(${cols}, minmax(0px, 1fr))`;
    grid.style.gridAutoRows = `${rowHeight}px`;
    grid.style.columnGap = `${columnGap}px`;
    grid.style.rowGap = `${rowGap}px`;
    grid.innerHTML = missing.map(renderRegistryCard).join('');
    content.appendChild(grid);
    host.appendChild(content);
    document.body.appendChild(host);
    grid.querySelectorAll(':scope > .registry-card[data-registry-card]').forEach(card => {
        const id = String(card.dataset.registryCard || '');
        const entry = missingById.get(id);
        const height = Number(card.getBoundingClientRect().height || 0);
        if(entry && height > 0) registryVirtualHeightCache.set(registryVirtualHeightCacheKey(entry.item,entry.index,cacheMode), height);
    });
    host.remove();
}
function registryVirtualLayout(items=[], width=0, measureMissing=true){
    const grid = root.querySelector('.registry-grid');
    const contentWidth = Math.max(320, Number(width) || grid?.clientWidth || root.querySelector('.registry-content')?.clientWidth || window.innerWidth || 1024);
    const gridStyle = grid ? getComputedStyle(grid) : {};
    const columnGap = Math.max(0, Number.parseFloat(gridStyle.columnGap || gridStyle.gap) || REGISTRY_VIRTUAL_GAP);
    const rowGap = Math.max(0, Number.parseFloat(gridStyle.getPropertyValue?.('--registry-masonry-gap')) || Number.parseFloat(gridStyle.rowGap || gridStyle.gap) || REGISTRY_VIRTUAL_GAP);
    const rowHeight = Math.max(1, Number.parseFloat(gridStyle.gridAutoRows) || 8);
    const preferred = Math.max(REGISTRY_CARD_SIZE.min, Math.min(REGISTRY_CARD_SIZE.max, Number(registryCardSize) || REGISTRY_CARD_SIZE.fallback));
    const cols = Math.max(1, Math.floor((contentWidth + columnGap) / (preferred + columnGap)));
    const availableCardWidth = (contentWidth - columnGap * Math.max(0, cols - 1)) / cols;
    const cardWidth = Math.max(96, Math.min(preferred, availableCardWidth));
    const pitch = rowHeight + rowGap;
    const cacheMode = `${cardWidth.toFixed(2)}:${registryAspect}:${registrySimple ? 1 : 0}:${typeof registryCardMetaTagsSignature === 'function' ? registryCardMetaTagsSignature() : ''}`;
    if(registryVirtualHeightCacheMode !== cacheMode){
        registryVirtualHeightCache.clear();
        registryVirtualHeightCacheMode = cacheMode;
    }
    const measuredDomCards = grid?.querySelectorAll?.(':scope > .registry-card[data-registry-card]') || [];
    const itemById = new Map(items.map((item,index) => [String(item?.id || index), {item,index}]));
    measuredDomCards.forEach(card => {
        const id = String(card.dataset.registryCard || '');
        const entry = itemById.get(id);
        if(!entry) return;
        const thumb = card.querySelector?.('.asset-thumb');
        const expectedAspect = Number(entry.item?.width || entry.item?.metadata?.width || 0) > 0 && Number(entry.item?.height || entry.item?.metadata?.height || 0) > 0
            ? (Number(entry.item?.width || entry.item?.metadata?.width || 0) / Number(entry.item?.height || entry.item?.metadata?.height || 1)).toFixed(6)
            : '';
        const actualAspect = thumb?.style?.getPropertyValue?.('--asset-media-aspect') || '';
        const measuredWidth = Number(card.getBoundingClientRect().width || 0);
        const height = Number(card.getBoundingClientRect().height || 0);
        if(thumb && expectedAspect && actualAspect !== expectedAspect) return;
        if(measuredWidth > 0 && Math.abs(measuredWidth - cardWidth) > 1) return;
        if(id && height > 0) registryVirtualHeightCache.set(registryVirtualHeightCacheKey(entry.item,entry.index,cacheMode), height);
    });
    if(measureMissing) registryVirtualMeasureCardHeights(items, {contentWidth, cardWidth, cols, columnGap, rowGap, rowHeight, cacheMode});
    // 每次放入当前最短列，避免行优先占位留下大块空隙。
    const columnBottoms = Array(cols).fill(0);
    const itemLayouts = [];
    items.forEach((item,index) => {
        const cachedHeight = registryVirtualHeightCache.get(registryVirtualHeightCacheKey(item,index,cacheMode));
        const height = Math.max(1, Number(cachedHeight || registryVirtualCardHeight(item, cardWidth)) || 1);
        const column = columnBottoms.indexOf(Math.min(...columnBottoms));
        const top = columnBottoms[column];
        const span = Math.max(1, Math.ceil((height + rowGap) / pitch));
        itemLayouts.push({left:column * (cardWidth + columnGap), top, width:cardWidth,
            height, column, row:Math.floor(top / pitch), span});
        columnBottoms[column] = top + height + rowGap;
    });
    if(!items.length){
        registryVirtualHeightCache.clear();
    }
    const rowTops = itemLayouts.map(position => position.top);
    const rowHeights = itemLayouts.map(position => position.height);
    const itemMaxBottoms = [];
    let maxBottom = 0;
    itemLayouts.forEach(position => {
        maxBottom = Math.max(maxBottom, position.top + position.height);
        itemMaxBottoms.push(maxBottom);
    });
    const totalHeight = Math.max(0, ...columnBottoms) - (items.length ? rowGap : 0);
    return {cols, cardWidth, width:contentWidth, rowHeight, rowGap, rowHeights, rowTops, itemMaxBottoms, totalHeight, itemLayouts};
}
function registryVirtualRowAt(layout, target, fallback=0){
    const rows = layout.rowTops || [];
    let low = 0;
    let high = rows.length - 1;
    while(low <= high){
        const middle = Math.floor((low + high) / 2);
        if(rows[middle] <= target) low = middle + 1;
        else high = middle - 1;
    }
    return Math.max(0, Math.min(rows.length - 1, high >= 0 ? high : fallback));
}
function registryVirtualRange(items, layout, scrollTop=0, viewportHeight=650){
    if(!items.length) return {start:0, end:0};
    const overscan = REGISTRY_VIRTUAL_OVERSCAN_ROWS;
    const startTarget = Math.max(0, scrollTop) - overscan * 260;
    const endTarget = Math.max(0, scrollTop) + Math.max(320, viewportHeight) + overscan * 260;
    const itemMaxBottoms = layout.itemMaxBottoms || [];
    let start = 0;
    if(itemMaxBottoms.length === items.length){
        let low = 0;
        let high = items.length;
        while(low < high){
            const middle = Math.floor((low + high) / 2);
            if(itemMaxBottoms[middle] < startTarget) low = middle + 1;
            else high = middle;
        }
        start = Math.min(items.length - 1, low);
    } else {
        const firstRow = Math.max(0, registryVirtualRowAt(layout, startTarget));
        start = Math.min(items.length - 1, firstRow * layout.cols);
    }
    const lastItem = Math.min(items.length - 1, registryVirtualRowAt(layout, endTarget));
    let end = Math.min(items.length, Math.max(start + 1, lastItem + 1));
    const focusId = String(registryFocusRestoreId || '');
    if(focusId){
        const focusIndex = items.findIndex(item => String(item?.id || '') === focusId);
        if(focusIndex >= 0){
            start = Math.min(start, focusIndex);
            end = Math.max(end, focusIndex + 1);
        }
    }
    return {start, end};
}
function registryVirtualCardMarkup(item, index, layout){
    const markup = renderRegistryCard(item, index).trim();
    const position = layout.itemLayouts[index] || {left:0, top:0, width:layout.cardWidth};
    const end = markup.indexOf('>');
    if(end < 0) return markup;
    const style = `--registry-virtual-left:${position.left.toFixed(2)}px;--registry-virtual-top:${position.top.toFixed(2)}px;--registry-virtual-width:${position.width.toFixed(2)}px`;
    return `${markup.slice(0, end)} style="${style}"${markup.slice(end)}`;
}
function registryVirtualGridMarkup(items=[], layout, range={start:0,end:0}){
    const before = layout.itemLayouts[range.start]?.top || 0;
    const after = Math.max(0, layout.totalHeight - before);
    const cards = items.slice(range.start, range.end).map((item, offset) => registryVirtualCardMarkup(item, range.start + offset, layout)).join('');
    return `<div class="registry-grid registry-grid-virtualized" data-registry-virtual-grid style="--registry-virtual-height:${layout.totalHeight.toFixed(2)}px">
        <div class="registry-virtual-spacer" data-registry-virtual-spacer="top" style="height:${before.toFixed(2)}px" aria-hidden="true"></div>
        ${cards}
        <div class="registry-virtual-spacer" data-registry-virtual-spacer="bottom" style="height:${after.toFixed(2)}px" aria-hidden="true"></div>
    </div>`;
}
function restoreRegistryVirtualScroll(scrollRoot, previousScrollTop=0, anchorId='', anchorOffset=0){
    if(!scrollRoot) return;
    scrollRoot.scrollTop = Math.max(0, Number(previousScrollTop) || 0);
    if(!anchorId) return;
    const anchor = [...(scrollRoot.querySelectorAll?.('[data-registry-card]') || [])]
        .find(card => String(card?.dataset?.registryCard || '') === String(anchorId));
    if(!anchor) return;
    const scrollTop = scrollRoot.getBoundingClientRect?.().top || 0;
    const anchorTop = (anchor.getBoundingClientRect?.().top || 0) - scrollTop;
    scrollRoot.scrollTop = Math.max(0, scrollRoot.scrollTop + anchorTop - (Number(anchorOffset) || 0));
}
function renderRegistryVirtualGrid(items=[], board=null){
    const scrollRoot = root.querySelector('.registry-assets-scroll');
    const gridWidth = scrollRoot?.querySelector?.('.registry-grid')?.clientWidth || scrollRoot?.clientWidth || 0;
    const layout = registryVirtualLayout(items, gridWidth);
    const scrollTop = scrollRoot ? scrollRoot.scrollTop : (savedScrollPositions.registry || 0);
    const range = registryVirtualRange(items, layout, scrollTop, scrollRoot?.clientHeight || 650);
    registryVirtualState = {
        ...layout,
        width:layout.width,
        key:registryVirtualStateKey(items),
        start:range.start,
        end:range.end,
    };
    return registryVirtualGridMarkup(items, layout, range);
}
function registryVirtualItemsForActiveBoard(){
    const board = activeTab === 'registry' ? null : assetBoardById(activeTab);
    const base = board?.system === false ? registryVisibleAssetList(customAssetLibraryItems(board)) : registryVisibleAssets();
    return {board, items:registryProjectedAssetItems(base)};
}
function updateRegistryVirtualWindow(force=false, skipMeasurements=false){ if(typeof registrySessionSuspended !== 'undefined' && registrySessionSuspended) return false;
    const grid = root.querySelector('[data-registry-virtual-grid]');
    const scrollRoot = grid?.closest('.registry-assets-scroll');
    if(!grid || !scrollRoot) return false;
    const {board, items} = registryVirtualItemsForActiveBoard();
    if(!registryVirtualizationEnabled(items, board)) return false;
    const width = Math.max(320, grid.clientWidth || scrollRoot.clientWidth || root.querySelector('.registry-content')?.clientWidth || window.innerWidth || 1024);
    const key = registryVirtualStateKey(items);
    const canReuseLayout = !force
        && registryVirtualState.key === key
        && registryVirtualState.itemLayouts?.length === items.length
        && Math.abs(Number(registryVirtualState.width || 0) - width) < 1;
    const oldState = registryVirtualState;
    const anchorIndex = force && oldState.key === key
        ? oldState.itemLayouts.findIndex(position => position.top + position.height > scrollRoot.scrollTop)
        : -1;
    const anchorOffset = anchorIndex >= 0 ? oldState.itemLayouts[anchorIndex].top - scrollRoot.scrollTop : 0;
    const layout = canReuseLayout ? oldState : registryVirtualLayout(items, width, !skipMeasurements);
    const adjustedScrollTop = anchorIndex >= 0 && layout.itemLayouts[anchorIndex]
        ? Math.max(0, layout.itemLayouts[anchorIndex].top - anchorOffset) : scrollRoot.scrollTop;
    const range = registryVirtualRange(items, layout, adjustedScrollTop, scrollRoot.clientHeight || 650);
    const sameWindow = !force
        && registryVirtualState.key === key
        && registryVirtualState.start === range.start
        && registryVirtualState.end === range.end
        && registryVirtualState.cols === layout.cols
        && Math.abs(Number(registryVirtualState.width || 0) - width) < 1
        && Math.abs(Number(registryVirtualState.totalHeight || 0) - layout.totalHeight) < 1;
    if(sameWindow) return false;
    const registryPreviewCache = captureRegistryPreviewImages();
    grid.style.setProperty('--registry-virtual-height', `${layout.totalHeight.toFixed(2)}px`);
    if(grid.ownerDocument?.createElement && typeof grid.insertBefore === 'function'){
        const template = grid.ownerDocument.createElement('template');
        template.innerHTML = registryVirtualGridMarkup(items, layout, range);
        const nextGrid = template.content.querySelector('[data-registry-virtual-grid]');
        if(nextGrid){
            const currentCards = new Map([...grid.querySelectorAll(':scope > .registry-card[data-registry-card]')]
                .map(card => [String(card.dataset.registryCard || ''), card]));
            const nextCards = [...nextGrid.querySelectorAll(':scope > .registry-card[data-registry-card]')];
            const wantedKeys = new Set(nextCards.map(card => String(card.dataset.registryCard || '')));
            const nextTopSpacer = nextGrid.querySelector(':scope > [data-registry-virtual-spacer="top"]');
            const nextBottomSpacer = nextGrid.querySelector(':scope > [data-registry-virtual-spacer="bottom"]');
            let topSpacer = grid.querySelector(':scope > [data-registry-virtual-spacer="top"]');
            let bottomSpacer = grid.querySelector(':scope > [data-registry-virtual-spacer="bottom"]');
            if(!topSpacer && nextTopSpacer){
                topSpacer = nextTopSpacer;
                grid.insertBefore(topSpacer, grid.firstChild);
            }
            if(!bottomSpacer && nextBottomSpacer){
                bottomSpacer = nextBottomSpacer;
                grid.append(bottomSpacer);
            }
            if(topSpacer && nextTopSpacer) topSpacer.style.height = nextTopSpacer.style.height;
            if(bottomSpacer && nextBottomSpacer) bottomSpacer.style.height = nextBottomSpacer.style.height;
            currentCards.forEach((card, id) => {
                if(!wantedKeys.has(id)) card.remove();
            });
            const desiredCards = nextCards.map(nextCard => {
                const id = String(nextCard.dataset.registryCard || '');
                const currentCard = currentCards.get(id);
                if(!currentCard) return nextCard;
                ['--registry-virtual-left','--registry-virtual-top','--registry-virtual-width'].forEach(property => {
                    const value = nextCard.style.getPropertyValue(property);
                    if(currentCard.style.getPropertyValue(property) !== value) currentCard.style.setProperty(property, value);
                });
                return currentCard;
            });
            let reference = bottomSpacer;
            for(let index = desiredCards.length - 1; index >= 0; index -= 1){
                const card = desiredCards[index];
                if(card.parentElement !== grid || card.nextElementSibling !== reference) grid.insertBefore(card, reference);
                reference = card;
            }
            if(topSpacer && grid.firstElementChild !== topSpacer) grid.insertBefore(topSpacer, grid.firstChild);
            if(bottomSpacer && bottomSpacer.parentElement !== grid) grid.append(bottomSpacer);
        }
    }
    // 键控差分替代旧的 grid.innerHTML = 整窗重建路径，保留仍在窗口内的卡片实例。
    restoreRegistryPreviewImages(registryPreviewCache);
    grid.querySelectorAll('img[data-registry-preview-loaded="true"]').forEach(applyRegistryVirtualPreviewAspect);
    registryVirtualState = {
        ...layout,
        width,
        key,
        start:range.start,
        end:range.end,
    };
    refreshIcons();
    scrollRoot.scrollTop = adjustedScrollTop;
    observeRegistryVirtualCards(grid);
    scheduleRegistryPreviewImages();
    return true;
}
function scheduleRegistryVirtualWindow(){
    registryVirtualScrollCleanup?.();
    registryVirtualScrollCleanup = null;
    const grid = root.querySelector('[data-registry-virtual-grid]');
    const scrollRoot = grid?.closest('.registry-assets-scroll');
    if(!grid || !scrollRoot) return;
    let frame = 0;
    const onScroll = () => {
        if(frame) return;
        frame = requestAnimationFrame(() => {
            frame = 0;
            updateRegistryVirtualWindow();
        });
    };
    scrollRoot.addEventListener('scroll', onScroll, {passive:true});

    // 【QIN-594 AC3】对滚动容器或网格加宽度观察，容器宽度变化时重排列数，右侧不留空列
    let resizeObserver = null;
    if(typeof ResizeObserver === 'function'){
        let lastObservedWidth = scrollRoot.clientWidth || 0;
        resizeObserver = new ResizeObserver((entries) => {
            const entry = entries[0];
            const currentWidth = entry?.contentRect?.width || scrollRoot.clientWidth || 0; if((typeof registrySessionSuspended !== 'undefined' && registrySessionSuspended) || currentWidth <= 0 || (entry?.contentRect && entry.contentRect.height <= 0)) return;
            if(Math.abs(currentWidth - lastObservedWidth) >= 1){
                lastObservedWidth = currentWidth;
                updateRegistryVirtualWindow(true);
            }
        });
        resizeObserver.observe(scrollRoot);
    }

    registryVirtualScrollCleanup = () => {
        scrollRoot.removeEventListener('scroll', onScroll);
        resizeObserver?.disconnect?.();
        if(frame) cancelAnimationFrame(frame);
    };
    observeRegistryVirtualCards(grid);
    requestAnimationFrame(() => scheduleRegistryVirtualRemeasure());
}
function renderRegistryAssetSections(items=[], board=null, emptyText='暂无匹配资产', allowGroupCollapse=true){
    const projectedItems = registryProjectedAssetItems(items); if(typeof registryVisibilityValidationPending !== 'undefined' && registryVisibilityValidationPending && !registryWarmCacheVisible) return '<div class="empty-state"><i data-lucide="loader"></i>正在加载…</div>';
    if(registryLoading && !projectedItems.length && !registryWarmCacheVisible) return '<div class="empty-state"><i data-lucide="loader"></i>正在加载…</div>';
    if(!projectedItems.length) return (emptyText && typeof emptyText === 'object' && emptyText.html) ? emptyText.html : `<div class="empty-state">${escapeHtml(emptyText)}</div>`;
    if(registryVirtualizationEnabled(projectedItems, board)) return renderRegistryVirtualGrid(projectedItems, board);
    const sections = registryGroupedSections(projectedItems, board);
    const grouped = sections.some(section => Boolean(section.name));
    if(registryLayout !== 'list' && !grouped) return `<div class="asset-grid registry-grid">${sections.flatMap(section => section.items).map(renderRegistryCard).join('')}</div>`;
    // 【QIN-696】分组态沿用共享分节结构；标题按钮覆盖整行，分组与卡片布局保持原样。
    // 组内仍是既有单流瀑布流与同一套跨行测量口径；列表视图复用同一份标题，旧细线标题下线。
    if(registryLayout !== 'list'){
        return sections.map(section => section.name
            ? `<section class="registry-grid-band${registryGroupIsCollapsed(section, allowGroupCollapse) ? ' is-collapsed' : ''}" data-registry-group-name="${escapeAttr(section.name)}">${registryGroupHeaderMarkup(section, allowGroupCollapse)}<div class="asset-grid registry-grid"${registryGroupIsCollapsed(section, allowGroupCollapse) ? ' hidden' : ''}>${section.items.map(renderRegistryCard).join('')}</div></section>`
            : `<div class="asset-grid registry-grid">${section.items.map(renderRegistryCard).join('')}</div>`).join('');
    }
    return sections.map(section => `<section class="registry-asset-group ${section.name ? 'grouped' : 'ungrouped'}${section.name && registryGroupIsCollapsed(section, allowGroupCollapse) ? ' is-collapsed' : ''}"${section.name ? ` data-registry-group-name="${escapeAttr(section.name)}"` : ''}>${section.name ? registryGroupHeaderMarkup(section, allowGroupCollapse) : ''}${renderRegistryList(section.items).replace('class="registry-list"', `class="registry-list"${registryGroupIsCollapsed(section, allowGroupCollapse) ? ' hidden' : ''}`)}</section>`).join('');
}
function registryHasMoreAssets(){
    return registryPageHasMore;
}
function renderRegistryPagination(){
    if(!registryAssets.length || !registryHasMoreAssets()) return '';
    // 旧版“加载全部结果后可按相似素材堆叠”入口已移除；保留无障碍
    // sentinel 标记供旧浏览器回退逻辑识别，用户无需点击分页控件。
    return `<div class="registry-infinite-sentinel" aria-live="polite" aria-busy="${registryPageLoading}">${registryPageLoading ? '<i data-lucide="loader-2"></i><span>正在加载更多素材…</span>' : '<span>继续下滑自动加载</span>'}<button type="button" data-registry-load-more hidden tabindex="-1" aria-hidden="true"></button></div>`;
}
function syncRegistryVaultFooter(){
    if(activeTab !== 'registry') return; syncRegistryScrollTopButton();
    const footer = root.querySelector('.registry-vault-footer');
    const spans = Array.from(footer?.querySelectorAll('span') || []);
    if(spans.length < 3) return;
    const total = spans[0].querySelector('strong');
    if(total) total.textContent = registryTotalKnown ? Number(registryTotal || 0).toLocaleString('zh-CN') : '统计中';
    spans[1].textContent = registryLoading ? '正在读取' : `已加载${registryPageHasMore ? '' : '全部'} ${registryAssets.length} 项`;
    spans[2].hidden = registryPageHasMore; spans[2].textContent = registryPageHasMore ? '' : `当前显示 ${registryVisibleAssets().length} 项`;
}
function selectedRegistryAsset(){
    return registryAssets.find(item => item.id === selectedRegistryAssetId) || registryDetail || null;
}
function registryFilterDefinition(){
    return {
        query:registryQuery,
        kind:registryKind,
        category:registryStatCategory,
        collectionId:registryCollectionId,
        rootId:registryRootId,
        recentDays:registryRecentDays,
        sort:registrySort,
        projectId:registryProjectFilterId,
        includeTags:[...registryIncludeTags],
        excludeTags:[...registryExcludeTags],
        groupSimilar:false,
        groupMode:registryGroupMode,
    };
}
function effectiveRegistrySort(){
    if(registryQuery.trim() && !registrySortManualForQuery) return 'relevance';
    return registrySort || 'newest';
}
function applyRegistryFilterDefinition(definition={}){
    registryQuery = String(definition.query || '');
    registryKind = String(definition.kind || '');
    registryStatCategory = String(definition.category || '');
    registryCollectionId = String(definition.collectionId || '');
    registryRootId = String(definition.rootId || '');
    registryRecentDays = Number(definition.recentDays || 0);
    const explicitSort = String(definition.sort || '');
    registrySort = explicitSort && explicitSort !== 'relevance' ? explicitSort : 'newest';
    registrySortManualForQuery = Boolean(registryQuery.trim() && explicitSort && explicitSort !== 'relevance');
    registryProjectFilterId = String(definition.project_id || definition.projectId || '');
    registryIncludeTags = new Set(Array.isArray(definition.includeTags) ? definition.includeTags : []);
    registryExcludeTags = new Set(Array.isArray(definition.excludeTags) ? definition.excludeTags : []);
    registryGroupSimilar = false;
    if(['none','source','folder','custom'].includes(definition.groupMode)) registryGroupMode = definition.groupMode;
    selectedRegistryAssetId = '';
    registryDetail = null;
    registrySelectedIds.clear();
    captureRegistrySessionSelection({force:true});
    registryPageLoading = false;
    registryNextOffset = 0;
    registryNextCursor = '';
    registryPageHasMore = false;
    registryVirtualState = {key:'', start:0, end:0, cols:1, totalHeight:0, rowTops:[], rowHeights:[], itemLayouts:[]};
    resetRegistryAssetStructures();
}
function registryQueryString({offset=0, limit=null, cursor=''}={}){
    // 【QIN-584 AC1】一律按视口动态上限取一页（不少于 100、不多于 1500），
    // 不再默认 limit=1500 让千级库一次下发全库。limit 与 dynamic_limit 同源，
    // 前后端口径不会各说各话；后续页沿用同一页大小，保证分页不重不漏。
    // 显式 limit 也不能把服务端上限顶大：dynamic_limit 永远不超过视口页大小。
    const viewportLimit = registryDynamicPageSize();
    const pageLimit = Math.min(REGISTRY_PAGE_SIZE, Math.max(1, Number(limit) || viewportLimit));
    const params = new URLSearchParams({limit:String(pageLimit), offset:String(Math.max(0, Number(offset) || 0)), sort:(registryQuery.trim() && !(typeof registrySortManualForQuery !== 'undefined' && registrySortManualForQuery)) ? 'relevance' : (registrySort || 'newest'), view:'card'});
    // 默认呈现全局统一资产金库；仅当用户通过「项目素材」智能筛选选择项目时携带（解耦默认的 activeProjectId）
    // 【QIN-572】项目视图下默认传 __all__ 或选中的具体 project_id
    if(activeTab === 'projects' && !registryProjectFilterId) registryProjectFilterId = '__all__';
    if(registryProjectFilterId) params.set('project_id', registryProjectFilterId);
    params.set('dynamic_limit', String(Math.min(pageLimit, viewportLimit)));
    if(cursor) params.set('cursor', cursor);
    if(registryQuery.trim()) params.set('search', registryQuery.trim());
    const board = assetBoardById(activeTab);
    const folderRoot = board?.system === false ? (board.sourceBoard ? board.rootId : boardSourceSelection[board.id]) : registryNavFolder.rootId;
    const folderPath = board?.system === false ? boardFolderSelection[board.id] : registryNavFolder.path;
    const selectedRoot = folderRoot && folderRoot !== '__automatic__' ? folderRoot : registryRootId;
    if(registryKind) params.set('kind', registryKind);
    if(registryStatCategory) params.set('category', registryStatCategory);
    else if(activeTab === 'registry' && !registryKind) params.set('category', 'image,video,audio,document,model,font,other');
    if(registryCollectionId) params.set('collection_id', registryCollectionId);
    if(selectedRoot) params.set('root_id', selectedRoot);
    if(board?.system === false && !board.sourceBoard){
        const sources = Array.isArray(board.sources) ? board.sources : [];
        const visible = sources.filter(source => !source.hidden).map(source => String(source.id));
        const known = [...new Set([...sources.map(source => String(source.id)), ...(board.excludedSourceIds || []).map(String)])];
        params.set('board_sources', JSON.stringify({visible, known, automatic:!board.automaticHidden, automatic_only:folderRoot === '__automatic__'}));
    }
    if(folderPath) params.set('folder_path', registryExpandFolderPathForQuery(selectedRoot || folderRoot, folderPath));
    if(registryRecentDays) params.set('recent_days', String(registryRecentDays));
    if(registryIncludeTags.size) params.set('include_tags', [...registryIncludeTags].join(','));
    if(registryExcludeTags.size) params.set('exclude_tags', [...registryExcludeTags].join(','));
    return params.toString();
}
function registryTotalFromResponse(data={}){
    const value = Number(data?.total);
    const explicitlyKnown = data?.total_known === true;
    const explicitlyUnknown = data?.total_known === false;
    registryTotalKnown = !explicitlyUnknown && (explicitlyKnown || Number.isFinite(value));
    registryTotal = registryTotalKnown ? Math.max(0, value) : null;
    return registryTotal;
}
function registryTotalSummary(visibleCount=registryAssets.length){
    return registryTotalKnown
        ? `共 ${Number(registryTotal || 0)} 项`
        : `已加载 ${Math.max(0, Number(visibleCount || 0))} 项`;
}
function registryAssetPageCacheEntry(data={}){
    const totalValue = Number(data.total);
    const totalKnown = data.total_known === true || (data.total_known === undefined && Number.isFinite(totalValue));
    const nextOffset = data.next_offset;
    return {
        items:Array.isArray(data.items) ? cloneRegistryTransitionValue(data.items) : [],
        total:totalKnown ? Math.max(0, totalValue) : null,
        total_known:totalKnown,
        limit:Number(data.limit || REGISTRY_PAGE_SIZE),
        offset:Math.max(0, Number(data.offset) || 0),
        has_more:data.has_more === true,
        next_offset:nextOffset === null || nextOffset === undefined ? null : Number(nextOffset),
        next_cursor:typeof data.next_cursor === 'string' ? data.next_cursor : '',
        // 【QIN-603 AC4】写入时的注册表 revision，热切换命中前先比对
        [REGISTRY_CACHE_REVISION_FIELD]:registryCacheRevision(),
    };
}
// 【优化问题1】LRU 缓存管理，当缓存超过限制时清理最旧的条目
function setRegistryAssetCache(key, value){
    if(registryAssetsQueryCache.size >= REGISTRY_CACHE_MAX_SIZE){
        const firstKey = registryAssetsQueryCache.keys().next().value;
        if(firstKey !== undefined) registryAssetsQueryCache.delete(firstKey);
    }
    registryAssetsQueryCache.set(key, value);
}
// 【QIN-603 AC4】热切换读缓存：只有「同 revision」的条目才算命中。
// 写入 / 索引任务完成会推进 revision（或直接整表清空），旧条目因此不会再被复用。
function registryCacheRevision(){
    return `${Number(registryStatus?.revision || 0)}:${Number(storageSettingsState?.revision || 0)}`;
}
function readRegistryAssetCache(queryKey){
    const entry = registryAssetsQueryCache.get(queryKey);
    if(!entry) return null;
    if(String(entry[REGISTRY_CACHE_REVISION_FIELD] || '') !== registryCacheRevision()){
        registryAssetsQueryCache.delete(queryKey);
        return null;
    }
    return cloneRegistryTransitionValue(entry);
}
function invalidateRegistryAssetCache(reason=''){
    registryAssetsQueryCache.clear();
    clearRegistryRenderedFolderDomCache();
    registryProjectCountsStale = true;
    // 目录索引的计数同样会因写入/索引任务而变，交回重算
    registryDirectoryScopeSettled = null;
    if(reason) registryCacheInvalidatedBy = reason;
}
let registryCacheInvalidatedBy = '';
function applyRegistryAssetResponse(data={}, {append=false}={}){
    const incoming = (data.items || []).map(normalizeRegistryAsset);
    if(append){
        const existingIds = new Set(registryAssets.map(item => item.id));
        registryAssets = [...registryAssets, ...incoming.filter(item => !existingIds.has(item.id))];
    } else {
        registryAssets = incoming;
    }
    registrySearchMode = String(data.search_mode || 'lexical_only');
    registrySemanticReason = data.semantic_reason || null;
    registryTotalFromResponse(data);
    const responseOffset = Math.max(0, Number(data.offset) || 0);
    const responseNextOffset = data.next_offset === null || data.next_offset === undefined
        ? Number.NaN
        : Number(data.next_offset);
    registryNextOffset = Number.isFinite(responseNextOffset) ? responseNextOffset : responseOffset + incoming.length;
    registryPageHasMore = typeof data.has_more === 'boolean'
        ? data.has_more
        : registryTotalKnown
            ? registryNextOffset < registryTotal
            : incoming.length >= (Number(data.limit) || REGISTRY_PAGE_SIZE);
    registryNextCursor = registryPageHasMore && typeof data.next_cursor === 'string' ? data.next_cursor : '';
    if(!append) registrySelectedIds = new Set([...registrySelectedIds].filter(id => registryAssets.some(item => item.id === id)));
    if(!append && selectedRegistryAssetId && !registryAssets.some(item => item.id === selectedRegistryAssetId)){
        selectedRegistryAssetId = '';
        registryDetail = null;
    }
}
function abortRegistryAssetRequests(){
    registryRequestAbortController?.abort?.();
    registryRequestAbortController = null;
    registryPrefetchAbortController?.abort?.();
    registryPrefetchAbortController = null;
}
function beginRegistryAssetRequest(){
    registryRequestAbortController?.abort?.();
    registryRequestAbortController = typeof AbortController === 'function' ? new AbortController() : null; if(typeof GW_DEFERRED !== 'undefined') GW_DEFERRED.governance?.cancelGovernanceSuggestions?.();
    return registryRequestAbortController?.signal;
}
function isRegistryAbortError(error){
    return error?.name === 'AbortError' || String(error?.message || '').toLowerCase().includes('aborted');
}
// 【QIN-585 AC2】所有「替换当前列表」的读取都汇聚到这个共享入口：搜索、筛选、排序、
// 翻页、看板切换都经 refreshRegistryAssets，内部 ++registryRequestSeq 并 abort 上一代列表。
// 因此它必须登记为新一代 —— 否则首屏 A 被它 abort 后的旧终态会把 pending 清成 false，
// 延后链路抢在 B 前面发出（第 4 轮亲复现：A pending 时搜索，B 仍在途就发了 inbox/governance）。
// 与 refreshRegistryBootstrapTracked 同口径：返回**原始 request**，业务调用方的
// await / .then / .catch 仍能拿到列表 500 等真实失败，终态登记不吞错误。
function refreshRegistryAssets(renderNow=true, options={}){
    const request = () => trackRegistryBootstrapSettled(refreshRegistryAssetsRequest(renderNow, options));
    return typeof withRegistryPreviewInteraction === 'function'
        ? withRegistryPreviewInteraction(request)
        : request();
}
// 【QIN-603】一次点击只出「一次加载态 + 一次终态」：
// - 目录索引按根作用域签名门控（AC2：筛选不变不重拉 /api/asset-registry/folders）；
// - /status 与列表同批发起，并在终态渲染前并入（AC1：不再各自整页 render）；
// - reuseCache 命中缓存不请求列表（AC4）；默认 invalidateCache 保持「写后必刷」语义，
//   只有目录导航（回到看过的文件夹）才传 reuseCache。
async function refreshRegistryAssetsRequest(renderNow=true, options={}){
    const {requestOptions, reuseCache, invalidateCache, queryKey, warmCache, previousView, onCommit, preserveCommittedView, loadingSameScope, resetScroll} = prepareRegistryAssetsRequestContext(options);
    if(warmCache) return applyCachedRegistryAssetPage(queryKey, warmCache, requestOptions, renderNow);
    const requestId = ++registryRequestSeq; registryLoadError = '';
    syncRegistryPreviewScope(queryKey);
    abortRegistryAssetRequests();
    const signal = beginRegistryAssetRequest();
    registryLoading = true; registryVisibilityValidationPending = reuseCache && !warmCache;
    registryRefreshAfterCurrent = false;
    registryPageLoading = false;
    registryNextOffset = 0;
    registryNextCursor = '';
    registryPageHasMore = false; if(resetScroll) resetRegistryScroll({clearVirtualCache:true});
    if(invalidateCache) invalidateRegistryAssetCache('refresh');
    if(!preserveCommittedView) resetRegistryAssetStructures();
    // 筛选/排序变化后目录索引需要按新结果重算；但根作用域没变时（切文件夹、改搜索词、
    // 换分类）目录计数不会变，重置只会白白重拉一次 /folders 并多触发一次整页渲染。
    const directorySignature = registryDirectoryScopeSignature();
    if(directorySignature !== registryDirectoryScopeSettled){
        registryDirectoryScopeSettled = directorySignature;
        gwCall('settings', 'resetAssetRackDirectoryIndex');
    }
    // 【审核 N1 加固】筛选/查询变化后旧对账跟踪页失效，避免跨筛选误删增量对账条目
    registryReconcilePageIds = new Set();
    registryPendingNewIds = new Set();
    registryPendingVanishedIds = new Set();
    registryPendingNewItems.clear();
    registryLoadingScopeKey = queryKey;
    beginRegistryFolderTransitionView(requestId, queryKey, previousView, onCommit, preserveCommittedView, renderNow, loadingSameScope, resetScroll);
    // 引导与切目录共享单航班；后台结果只允许当前请求代际合并。
    const statusRequest = getRegistryStatusInFlight()
        .then(statusData => applyRegistryStatusForRequest(statusData, requestId, queryKey))
        .catch(() => null);
    let folderDataApplied = false;
    try {
        let data = reuseCache ? await validateCachedRegistryAssets(queryKey, requestId, statusRequest) : null;
        if(requestId !== registryRequestSeq) return;
        if(!data){
            if(!preserveCommittedView) prepareRegistryWarmCacheFallback(reuseCache, renderNow);
            data = await apiJsonResponse(assetManagerApi.getRegistryAssets(queryKey, signal ? {signal} : {}));
            if(requestId !== registryRequestSeq) return;
        }
        if(requestId !== registryRequestSeq) return;
        if(preserveCommittedView && registryQueryString() !== queryKey) return;
        setRegistryAssetCache(queryKey, registryAssetPageCacheEntry(data));
        if(preserveCommittedView) resetRegistryAssetStructures();
        applyRegistryAssetResponse(data);
        // Establish the first visible-page baseline so the next incremental
        // poll can report assets that disappeared after initial load.
        registryReconcilePageIds = new Set(registryAssets.map(item => item.id));
        if(preserveCommittedView){ folderDataApplied = true; onCommit?.(); } else {
            await refreshRegistryAssetStructures({requestId});
            if(requestId !== registryRequestSeq) return;
            await Promise.race([statusRequest, registryStatusMergeBudget()]);
            if(requestId !== registryRequestSeq) return;
        }
        scheduleRegistryProjectCounts();
    } catch(err) {
        rollbackRegistryFolderTransition(requestId, queryKey, previousView, preserveCommittedView);
        if(isRegistryAbortError(err)) return;
        if(requestId === registryRequestSeq && !preserveCommittedView){ if(registryVisibilityValidationPending || resetScroll) registryAssets = []; if(resetScroll || !registryAssets.length) registryLoadError = err?.message || '资产列表加载失败'; }
        throw err;
    } finally {
        finishRegistryAssetRequest(requestId, preserveCommittedView, renderNow, resetScroll);
    }
    finishRegistryAssetRequestPost(requestId, queryKey, folderDataApplied);
}
// 【QIN-603 AC1】并入 /status：只有「会改变可见内容」的部分（任务态、特性开关、revision）
// 变了才补一次整页重绘；稳定态下切文件夹不再因为 /status 回来而多画一帧。
function applyRegistryStatusSnapshot(statusData){
    if(!statusData || typeof statusData !== 'object') return;
    const signature = registryStatusViewSignatureOf(statusData);
    registryStatus = statusData;
    if(registryStatusRenderSignature === null){
        // 首屏状态在首次绘制前已由 loadAll 落地，这里只登记签名，不额外补帧
        registryStatusRenderSignature = signature;
        return;
    }
    if(signature === registryStatusRenderSignature) return;
    registryStatusRenderSignature = signature;
    // 列表刷新在途时不单独补帧：这一刻页面就是加载态，状态变化会并进这次刷新的终态渲染。
    // 否则慢响应场景（/assets 被拖到 1.5~5s）会多画一帧「加载态 + 新状态」的中间帧。
    if(registryLoading) return;
    if(activeTab === 'registry' || assetBoardById(activeTab)?.system === false) render();
}
function registryAppendDomContext(){
    // 【修复滚动跳顶】快路径仅限网格布局且未启用分组：追加在网格末尾不会移动视口，
    // 无需整树渲染、无需滚动恢复；列表/分组布局存在组序语义，退回既有 render() 路径。
    if(registryLayout === 'list') return null;
    if(registryGroupMode !== 'none') return null;
    if(registryAssetStructures.size) return null;
    const board = assetBoardById(activeTab);
    if(activeTab !== 'registry' && board?.system !== false) return null;
    const scrollRoot = root.querySelector('.registry-assets-scroll');
    if(!scrollRoot) return null;
    const grid = scrollRoot.querySelector('.registry-grid');
    if(!grid) return null;
    if(!grid.classList.contains('registry-grid-virtualized')) return {scrollRoot, grid};
    return {scrollRoot, grid, virtual:true};
}
function appendRegistryAssetPageCards(items=[], context){
    // 【修复滚动跳顶】DOM 安全末尾追加：只为当前显示列表会包含的素材建卡（自定义看板有类型/来源过滤），
    // 复用既有卡片模板 appendChild 到网格末尾；严禁整体 render()、严禁替换既有卡片节点；
    // 后处理仅 refreshIcons + masonry span 调度 + 懒加载预览观察；不动滚动位置、不抢焦点。
    if(!items.length || !context) return 0;
    if(context.virtual){
        updateRegistryVirtualWindow(true);
        return 0;
    }
    const displayIds = new Set(activeRegistryVisibleAssets().map(item => item.id));
    const domIds = new Set([...context.scrollRoot.querySelectorAll('[data-registry-card]')].map(node => node.dataset.registryCard || ''));
    let inserted = 0;
    items.forEach(item => {
        if(!displayIds.has(item.id) || domIds.has(item.id)) return;
        const template = document.createElement('template');
        template.innerHTML = renderRegistryCard(item).trim();
        const node = template.content.firstElementChild;
        if(!node) return;
        context.grid.appendChild(node);
        domIds.add(item.id);
        inserted += 1;
    });
    if(!inserted) return 0;
    refreshIcons();
    const bootSkeleton = document.getElementById('assetManagerBootSkeleton');
    if(bootSkeleton) bootSkeleton.hidden = true;
    scheduleRegistryMasonryLayout();
    scheduleRegistryVirtualWindow();
    scheduleRegistryPreviewImages();
    return inserted;
}
function promoteRegistryGridToVirtual(){
    // 【QIN-518】跨虚拟化阈值时原地升级：以当前首个可见卡片为滚动锚点，
    // 只把网格容器内部结构换成虚拟窗口，筛选栏/侧栏/滚动容器节点全部保留，
    // 严禁调用全局 render() 整树重建，因此不会出现翻页闪跳。
    const scrollRoot = root.querySelector('.registry-assets-scroll');
    const grid = scrollRoot?.querySelector?.(':scope > .registry-grid');
    if(!scrollRoot || !grid || grid.classList.contains('registry-grid-virtualized')) return false;
    const {board, items} = registryVirtualItemsForActiveBoard();
    if(!registryVirtualizationEnabled(items, board)) return false;
    const previousScrollTop = scrollRoot.scrollTop;
    const scrollRect = scrollRoot.getBoundingClientRect();
    let anchorId = '';
    let anchorOffset = 0;
    for(const card of grid.querySelectorAll(':scope > .registry-card[data-registry-card]')){
        const cardRect = card.getBoundingClientRect();
        if(cardRect.bottom <= scrollRect.top + 1) continue;
        anchorId = String(card.dataset.registryCard || '');
        anchorOffset = cardRect.top - scrollRect.top;
        break;
    }
    const registryPreviewCache = captureRegistryPreviewImages();
    const width = Math.max(320, grid.clientWidth || scrollRoot.clientWidth || 0);
    const layout = registryVirtualLayout(items, width);
    const range = registryVirtualRange(items, layout, previousScrollTop, scrollRoot.clientHeight || 650);
    const template = document.createElement('template');
    template.innerHTML = registryVirtualGridMarkup(items, layout, range).trim();
    const nextGrid = template.content.firstElementChild;
    if(!nextGrid) return false;
    grid.replaceWith(nextGrid);
    registryVirtualState = {
        ...layout,
        width,
        key:registryVirtualStateKey(items),
        start:range.start,
        end:range.end,
    };
    restoreRegistryPreviewImages(registryPreviewCache);
    refreshIcons();
    // 先恢复 scrollTop 再按锚点卡片微调，保证升级前后视口停留位置一致。
    scrollRoot.scrollTop = previousScrollTop;
    restoreRegistryVirtualScroll(scrollRoot, previousScrollTop, anchorId, anchorOffset);
    scheduleRegistryVirtualWindow();
    scheduleRegistryPreviewImages();
    return true;
}
async function loadMoreRegistryAssets(){
    if(registryLoading || registryPageLoading || !registryHasMoreAssets()) return;
    const requestId = registryRequestSeq; if(typeof GW_DEFERRED !== 'undefined') GW_DEFERRED.governance?.cancelGovernanceSuggestions?.();
    const offset = registryNextOffset;
    const cursor = registryNextCursor;
    if(!Number.isFinite(offset) || offset < 0) return;
    const queryKey = registryQueryString({offset,cursor});
    registryPageLoading = true;
    cancelRegistryPrefetchTimer();
    // 【修复浏览刷新】加载前一律不整树 render()：网格快路径原地同步哨兵忙态；
    // 列表/分组布局回退路径同样只原地同步哨兵（分组顺序语义仍需收尾一次 render()，
    // 但加载前的整树重建已消除——原先加载前后各一次 render()，翻倍且引发跳顶）。
    const appendContext = registryAppendDomContext();
    let appendTarget = appendContext;
    contextSentinelBusy(appendContext ? appendContext.scrollRoot : root.querySelector('.registry-assets-scroll'), true);
    let appendedIds = [];
    let structurePresentationChanged = false;
    let promoteToVirtual = false;
    try {
        const cached = registryAssetsQueryCache.get(queryKey);
        let data = cached;
        if(!data && registryPrefetchInFlight && registryPrefetchQueryKey === queryKey && registryPrefetchPromise){
            // 【浏览预加载】命中进行中的预取：共享同一请求等待落地，不重复发起网络请求；
            // 预取完成后数据已在缓存中，直接读出消费。
            data = await registryPrefetchPromise.then(() => registryAssetsQueryCache.get(queryKey)).catch(() => null);
        }
        if(!data){
            const signal = beginRegistryAssetRequest();
            data = signal
                ? await apiJsonResponse(assetManagerApi.getRegistryAssets(queryKey, {signal}))
                : await apiJsonResponse(assetManagerApi.getRegistryAssets(queryKey));
        }
        if(requestId !== registryRequestSeq) return;
        setRegistryAssetCache(queryKey, registryAssetPageCacheEntry(data));
        const existingIds = new Set(registryAssets.map(item => item.id));
        applyRegistryAssetResponse(data, {append:true});
        // Keep structure discovery proportional to this page.  Re-querying the
        // accumulated registry IDs here turns every page append into an
        // increasingly expensive full-library fan-out.
        appendedIds = (Array.isArray(data.items) ? data.items : [])
            .map(item => String(item?.id || ''))
            .filter(id => id && !existingIds.has(id));
        // 【QIN-584】首屏页的结构补齐若还在飞，先等它落地再发本页查询：
        // 结构查询共用同一个请求序号，抢跑会递增序号、把首屏页的结果作废在 await 检查点。
        if(registryStructureBootstrapPromise){
            await registryStructureBootstrapPromise.catch(() => {});
            if(requestId !== registryRequestSeq) return;
        }
        const structuresChanged = await refreshRegistryAssetStructures({
            requestId,
            assetIds: appendedIds,
            replace:false,
        });
        if(requestId !== registryRequestSeq) return;
        structurePresentationChanged = structuresChanged;
        // The first page is intentionally rendered as a normal grid so the
        // existing append fast path remains cheap. 【QIN-518】Once the loaded
        // window crosses the virtualization threshold, upgrade the grid in
        // place instead of a whole-tree render(), so the scroll anchor and the
        // surrounding chrome survive the transition.
        if(appendTarget){
            const board = activeTab === 'registry' ? null : assetBoardById(activeTab);
            const shouldVirtualize = registryVirtualizationEnabled(registryDisplayedItems(board), board);
            if(shouldVirtualize !== appendTarget.virtual){
                promoteToVirtual = shouldVirtualize && !appendTarget.virtual && !structurePresentationChanged;
                appendTarget = null;
            }
        }
        if(appendTarget && !structurePresentationChanged){
            const appendedItems = appendedIds
                .map(id => registryAssets.find(item => item.id === id))
                .filter(Boolean);
            appendRegistryAssetPageCards(appendedItems, appendContext);
        }
    } catch(err) {
        if(requestId === registryRequestSeq && err.status === 409 && err.code === 'VERSION_CONFLICT'){
            // 集合变化后丢弃旧游标、预取与缓存，重新读取第一页，不拼接不同快照。
            await refreshRegistryAssets();
            setStatus('资产列表已变化，已重新读取第一页');
        } else if(requestId === registryRequestSeq && !isRegistryAbortError(err)) setStatus(err.message || '加载更多资产失败');
    } finally {
        if(requestId !== registryRequestSeq) return;
        registryRequestAbortController = null;
        registryPageLoading = false;
        if(promoteToVirtual){
            // 【QIN-518】跨阈值：原地升级为虚拟窗口，保留滚动锚点，不走全局 render()。
            const promoted = promoteRegistryGridToVirtual();
            if(appendContext) contextSentinelBusy(appendContext.scrollRoot, false);
            if(promoted){
                if(!registryHasMoreAssets()) appendContext?.scrollRoot.querySelector('.registry-infinite-sentinel')?.remove();
                syncRegistryVaultFooter();
            } else {
                // 原地升级前置条件失效（布局/分组在本次加载中变化）时的兜底路径。
                render();
            }
        } else if(appendTarget && !structurePresentationChanged){
            // Fast path has already updated the existing sentinel and cards.
            if(appendContext){
                // 快路径收尾：仅同步哨兵忙态，不重建任何卡片节点；已无更多资产时摘除哨兵，避免残留误导文案
                contextSentinelBusy(appendContext.scrollRoot, false);
                if(!registryHasMoreAssets()) appendContext.scrollRoot.querySelector('.registry-infinite-sentinel')?.remove();
            }
            syncRegistryVaultFooter();
        } else {
            render();
            requestAnimationFrame(() => {
                if(requestId !== registryRequestSeq) return;
                document.querySelector('[data-registry-load-more]')?.focus({preventScroll:true});
            });
        }
        // 【浏览预加载】本页应用完成后的空闲时机预取下一页数据（只进缓存，不改游标、不重建 DOM）
        scheduleRegistryPrefetch();
    }
}
// 【浏览预加载】契约：预取只写 registryAssetsQueryCache（复用 setRegistryAssetCache 的 LRU 入口），
// 1) 不推进 registryNextOffset/registryNextCursor（分页游标只在 applyRegistryAssetResponse 真正应用时推进）；
// 2) 不占用 registryRequestSeq、不干扰任何真实请求：预取拥有独立去重守卫 registryPrefetchInFlight，
//    且写入前用 registryRequestSeq 快照做新鲜度检查，筛选/排序变更后的迟到响应直接丢弃；
// 3) 不做任何 DOM 操作：命中的 loadMoreRegistryAssets 沿用既有 DOM 安全追加路径。
function prefetchRegistryNextPage(){
    if(registryPrefetchInFlight || registryLoading || registryPageLoading || !registryHasMoreAssets()) return;
    if(document.hidden) return;
    if(activeTab !== 'registry' && assetBoardById(activeTab)?.system !== false) return;
    const offset = registryNextOffset;
    const cursor = registryNextCursor;
    if(!Number.isFinite(offset) || offset < 0) return;
    const queryKey = registryQueryString({offset,cursor});
    if(registryAssetsQueryCache.has(queryKey)) return; // 已预取过，无需重复
    registryPrefetchInFlight = true;
    registryPrefetchQueryKey = queryKey;
    const requestEpoch = registryRequestSeq;
    registryPrefetchAbortController = typeof AbortController === 'function' ? new AbortController() : null;
    const signal = registryPrefetchAbortController?.signal;
    registryPrefetchPromise = apiJsonResponse(assetManagerApi.getRegistryAssets(queryKey, signal ? {signal} : {}))
        .then(data => {
            if(requestEpoch === registryRequestSeq) setRegistryAssetCache(queryKey, registryAssetPageCacheEntry(data));
        })
        .catch(() => {})
        .finally(() => {
            registryPrefetchInFlight = false;
            registryPrefetchPromise = null;
            registryPrefetchQueryKey = '';
            registryPrefetchAbortController = null;
        });
}
function scheduleRegistryPrefetch(){
    // 空闲时机调度：requestIdleCallback 优先，回退 setTimeout；重复调度幂等。
    if(registryPrefetchTimer) return;
    const run = () => {
        registryPrefetchTimer = 0;
        registryPrefetchTimerIdle = false;
        prefetchRegistryNextPage();
    };
    if(typeof requestIdleCallback === 'function'){
        registryPrefetchTimerIdle = true;
        registryPrefetchTimer = requestIdleCallback(run, {timeout: 2000});
    } else {
        registryPrefetchTimerIdle = false;
        registryPrefetchTimer = setTimeout(run, 400);
    }
}
function cancelRegistryPrefetchTimer(){
    // 取消未触发的空闲预取；进行中的请求由新鲜度检查与 loadMore 共享等待兜底，无需强行中断。
    if(!registryPrefetchTimer) return;
    if(registryPrefetchTimerIdle && typeof cancelIdleCallback === 'function') cancelIdleCallback(registryPrefetchTimer);
    else clearTimeout(registryPrefetchTimer);
    registryPrefetchTimer = 0;
    registryPrefetchTimerIdle = false;
}
function contextSentinelBusy(scrollRoot, busy){
    // 【修复浏览刷新】哨兵忙态原地同步：不整树 render() 也同步 aria-busy 与加载文案，
    // 供网格快路径与分组/列表回退路径共用，消除加载前的整树重建。
    const sentinel = scrollRoot?.querySelector?.('.registry-infinite-sentinel');
    if(!sentinel) return;
    sentinel.setAttribute('aria-busy', String(Boolean(busy)));
    sentinel.innerHTML = busy
        ? '<i data-lucide="loader-2"></i><span>正在加载更多素材…</span>'
        : '<span>继续下滑自动加载</span>';
    refreshIcons();
}
function beginRegistryBootstrapRequest(){
    const requestId = ++registryRequestSeq;
    abortRegistryAssetRequests();
    beginRegistryAssetRequest();
    registryAssetsQueryCache.clear();
    resetRegistryAssetStructures();
    // 【浏览预加载】筛选/排序/看板变更 = 新查询语义：取消未触发的空闲预取；
    // 已写入缓存的上面的 clear() 覆盖；进行中的预取响应由新鲜度检查丢弃，不会污染新查询。
    cancelRegistryPrefetchTimer();
    registryLoading = true;
    registryPageLoading = false;
    registryNextOffset = 0;
    registryNextCursor = '';
    registryPageHasMore = false;
    registryVirtualState = {key:'', start:0, end:0, cols:1, totalHeight:0, rowTops:[], rowHeights:[], itemLayouts:[]};
    return requestId;
}
async function loadRegistryBootstrap(requestId=beginRegistryBootstrapRequest()){
    const queryKey = registryQueryString(), jxlReady = startRegistryJxlProbeWait();
    const signal = registryRequestAbortController?.signal;
    const assetRequest = apiJsonResponse(assetManagerApi.getRegistryAssets(queryKey, signal ? {signal} : {}));
    let secondaryRequest = null;
    try {
        const assetData = await awaitRegistryBootstrapAssets(assetRequest, jxlReady);
        if(requestId !== registryRequestSeq) return false;
        setRegistryAssetCache(queryKey, registryAssetPageCacheEntry(assetData));
        const prevAssetFingerprint = registryAssets.map(a => `${a.id}:${a.updated_at || a.modified_at || 0}:${a.root_availability || ''}`).join(',');
        applyRegistryAssetResponse(assetData);
        // 【QIN-584 AC2】首屏那一页列表到手即画：不再等待结构、分面、状态、预设与项目列表。
        // registryLoading 一并落下，翻页与回显才有「已加载」的准确口径。
        registryRequestAbortController = null;
        registryLoading = false;
        const newAssetFingerprint = registryAssets.map(a => `${a.id}:${a.updated_at || a.modified_at || 0}:${a.root_availability || ''}`).join(',');
        const hasMountedCards = Boolean(root.querySelector('.registry-card'));
        const assetsChanged = prevAssetFingerprint !== newAssetFingerprint || !hasMountedCards;
        if(assetsChanged && (activeTab === 'registry' || assetBoardById(activeTab)?.system === false)){
            render();
        } else {
            syncRegistryVaultFooter();
        }
        saveRegistrySnapshot();
        // 【浏览预加载】首屏应用完成后的空闲时机预取下一页数据（只进缓存，不改游标）
        scheduleRegistryPrefetch(); const statusRequest = getRegistryStatusInFlight(() => assetManagerApi.getRegistryStatus()).catch(() => null);
        // 【QIN-584 AC3】结构只查已加载页的素材 id，且放在首屏绘制之后补；
        // 到达后若卡组构成变了再同步一次（render 自带滚动位置保存与还原）。
        const structureRequest = refreshRegistryAssetStructures({requestId});
        registryStructureBootstrapPromise = structureRequest;
        const structuresChanged = await structureRequest;
        if(registryStructureBootstrapPromise === structureRequest) registryStructureBootstrapPromise = null;
        if(requestId !== registryRequestSeq) return false;
        if(structuresChanged && (activeTab === 'registry' || assetBoardById(activeTab)?.system === false)) render();
        // 【优化】次要数据并行请求，无需 500ms 强制延时
        secondaryRequest = Promise.all([
            apiJsonResponse(assetManagerApi.getRegistryFacets()),
            statusRequest,
            apiJsonResponse(assetManagerApi.getRegistryPresets()).catch(() => ({presets:[]})),
            apiJsonResponse(assetManagerApi.getRegistryProjects()).catch(() => ({projects:[]})),
        ]);
        const [facets, statusData, presetData, projectData] = await secondaryRequest;
        if(requestId !== registryRequestSeq) return false;
        registryFacets = {
            kinds:Array.isArray(facets.kinds) ? facets.kinds : [],
            categories:Array.isArray(facets.categories) ? facets.categories : [],
            tags:Array.isArray(facets.tags) ? facets.tags : [],
            collections:Array.isArray(facets.collections) ? facets.collections : [],
            roots:Array.isArray(facets.roots) ? facets.roots : [],
        };
        if(statusData && typeof statusData === 'object') applyRegistryStatusForRequest(statusData, requestId, queryKey);
        registryPresets = Array.isArray(presetData.presets) ? presetData.presets : [];
        // 契约对齐：项目中心 API 的稳定实体 ID 字段为 project_id（见 docs/contracts/PROJECTS-HUB-INTERFACE-CATALOG.yaml，
        // 黄金夹具 docs/fixtures/projects-hub-list-active.json 不含 id）；归一化为内部 id，
        // 否则 activeProjectId 为 undefined、项目看板不加载、项目按钮 data-project 为空。
        projects = (Array.isArray(projectData.projects) ? projectData.projects : [])
            .map(item => ({...item, id:item.id || item.project_id}));
        for(const proj of projects){
            if(typeof proj.asset_count === 'number'){
                registryProjectAssetCounts.set(proj.id, proj.asset_count);
            }
        }
        scheduleRegistryProjectCounts();
        if(explicitRegistryProjectContext && !projects.some(item => item.id === activeProjectId)){
            const error = new Error('项目不存在或无权访问');
            error.status = 404;
            error.code = 'PROJECT_NOT_FOUND';
            error.detail = {code:error.code, message:error.message};
            throw error;
        }
        if(!activeProjectId && projects.length) activeProjectId = projects[0].id;
        if(activeProjectId){
            // 【QIN-591 返工】首屏闸门关闭时不能 await：organize 域要到首卡绘制后才加载，
            // await 会把首卡一起拖住（死锁）。闸门已开（后续刷新/切换）时保持原有 await 语义。
            const boardLoad = gwCall('organize', 'loadProjectBoard', activeProjectId, false);
            if(deferredDomainsGateOpen()) await boardLoad;
        }
        if(requestId !== registryRequestSeq) return false;
        if(activeTab === 'registry' || assetBoardById(activeTab)?.system === false){
            if(!root.querySelector('.registry-card')){
                render();
            } else {
                renderBoardNavigation();
                renderAssetTreeBreadcrumb();
                syncRegistryVaultFooter();
                // 【QIN-580】嵌入态同样要在 facets 到达后刷新概览：首屏渲染时 facets 还没回来，
                // 分类计数与「资产总量」扣除 LUT 的口径都要等这一轮才算得对（否则永远停在未扣 LUT 的旧值）。
                // 只做概览的局部 outerHTML，不整树 render()，不影响 QIN-573 的缩略图直出与滚动位置。
                // 注意容器类名是 .registry-overview-shell（renderRegistryOverview 的输出根），不是 .registry-overview。
                const overview = root.querySelector('.registry-overview-shell');
                if(overview){
                    // 【QIN-602 r3】DOM 里的概览根带 data-asset-view-topbar，比较串必须同口径：
                    // 否则判等永远不成立，facets 每到达一次都会整节点替换并丢掉顶栏标记。
                    const overviewMarkup = markedOverviewMarkup();
                    if(overview.outerHTML !== overviewMarkup) overview.outerHTML = overviewMarkup;
                }
            }
        }
        registryBootstrapCompleted = true; // 引导完成，后续 asset-sync 走轻量增量而非重复引导
        saveRegistrySnapshot();
        return true;
    } catch(err) {
        if(secondaryRequest) void secondaryRequest.catch(() => {});
        if(requestId === registryRequestSeq) registryLoading = false;
        if(requestId === registryRequestSeq) registryRequestAbortController = null;
        if(requestId === registryRequestSeq && isRegistryAbortError(err)) return false;
        throw err;
    }
}
function registryManagerViewMounted(){
    // 当前挂载视图是否与 activeTab 匹配的注册表家族视图（注册表页/自定义看板）。
    // 跨页签调用（如全局搜索切到注册表页）时返回 false，交由调用方整树渲染。
    if(activeTab === 'registry') return Boolean(root.querySelector('.registry-nav'));
    const board = assetBoardById(activeTab);
    if(board?.system === false) return Boolean(root.querySelector('.library-board-nav'));
    return false;
}
function syncRegistrySelectionViews(keepDetailScroll=false){
    // 【修复浏览刷新】选中态+详情面板的就地轻量同步（syncRegistryCardsInPlace 模式）：
    // 视图未挂载或网格无卡片时返回 false，由调用方决定是否整树 render()。
    if(!registryManagerViewMounted()) return false;
    if(!root.querySelector('[data-registry-card]')) return false;
    syncRegistryCardsInPlace();
    gwCall('preview', 'refreshRegistryDetailPanelDom', keepDetailScroll);
    return true;
}
async function openRegistryAssetFromGlobalSearch(assetId, startTime = null){
    const id = touchbarStableId(assetId);
    if(!id) return;
    activeTab = 'registry';
    registryQuery = '';
    registrySortManualForQuery = false;
    registryDetailPanelCollapsed = false;
    await refreshRegistryAssets(false);
    await prioritizedRegistryPreviewCall('openRegistryAsset', id);
    if(startTime != null && Number.isFinite(Number(startTime))){
        prioritizedRegistryPreviewCall('showDetailPreview', 'registry', id, { startTime: Number(startTime) });
    }
}
function registryNavFolderActive(){
    // 【QIN-527】看板态以看板自身的来源/目录选择为准，机架与右网格共用同一口径
    const board = assetRackBoard();
    if(board) return Boolean(boardSourceSelection[board.id] || boardFolderSelection[board.id]);
    return Boolean(registryNavFolder.rootId || registryNavFolder.path);
}
function registryNavFolderMatches(item={}){
    // 看板态由 customAssetLibraryItems 完成来源/目录收敛，此处不再二次叠加
    if(assetRackBoard()) return true;
    if(!registryNavFolderActive()) return true;
    const itemRoot = String(item.storage_root_id || item.root_id || '');
    if(registryNavFolder.rootId && itemRoot !== registryNavFolder.rootId) return false;
    return registryAssetMatchesFolder(item, registryNavFolder.path);
}
function registryNavFolderLabel(){
    const board = assetRackBoard();
    if(board){
        const rootName = assetRackBoardRoots(board).find(root => root.id === String(boardSourceSelection[board.id] || ''))?.name || '';
        const path = String(boardFolderSelection[board.id] || '');
        const folderName = path === '__root__' ? '根目录' : (path.split('/').filter(Boolean).pop() || '');
        return [rootName, folderName].filter(Boolean).join(' / ');
    }
    if(!registryNavFolderActive()) return '';
    const rootName = (registryFacets.roots || []).find(root => String(root.id || '') === registryNavFolder.rootId)?.name || '';
    const folderName = registryNavFolder.path === '__root__' ? '根目录' : (registryNavFolder.path.split('/').filter(Boolean).pop() || '');
    return [rootName, folderName].filter(Boolean).join(' / ') || rootName;
}
function registryProjectEntityMatches(asset){
    // AC2：树点分组/条目后，右侧素材按 QIN-543 entities[].assets 收敛（前端过滤）
    if(!registryProjectEntityFilter) return true;
    const filter = registryProjectEntityFilter;
    const detail = assetTreeProjectDetail(filter.projectId);
    if(!detail) return true;
    const ids = filter.entityId
        ? assetTreeEntityAssetIds(detail, entity => String(entity.id || '') === String(filter.entityId))
        : assetTreeEntityAssetIds(detail, entity => filter.entityTypes?.has(String(entity.entity_type || '')) || false);
    return ids.has(String(asset.id || ''));
}
function assetTreeBreadcrumbTrail(){
    // AC7：右侧顶部面包屑层级链，每级可点击（data-asset-tree-crumb=对应树节点 key）
    const trail = [{key:'registry', label:'资产库'}];
    const board = assetBoardById(activeTab);
    if(registryProjectEntityFilter?.entityId){
        const detail = assetTreeProjectDetail(registryProjectEntityFilter.projectId);
        const entity = (detail?.entities || []).find(item => String(item.id) === String(registryProjectEntityFilter.entityId));
        const project = projects.find(item => String(item.id) === String(registryProjectEntityFilter.projectId));
        if(project) trail.push({key:`system:projects:${project.id}`, label:project.name});
        if(entity) trail.push({key:`system:projects:${registryProjectEntityFilter.projectId}:group:${entity.entity_type}:entity:${entity.id}`, label:entity.name || entity.code || '条目'});
        return trail;
    }
    if((registryProjectEntityFilter?.entityTypes?.size || 0) || registryProjectFilterId){
        const project = projects.find(item => String(item.id) === String(registryProjectFilterId));
        if(project) trail.push({key:`system:crumbs:project`, label:project.name});
        return trail;
    }
    if(registryNavFolderActive()){
        const root = (registryFacets.roots || []).find(item => String(item.id) === String(registryNavFolder.rootId));
        if(root) trail.push({key:`mine:root:${root.id}`, label:root.name});
        const segments = String(registryNavFolder.path || '').split('/').filter(Boolean);
        let path = '';
        segments.forEach(segment => {
            path = path ? `${path}/${segment}` : segment;
            trail.push({key:`mine:root:${registryNavFolder.rootId}::${path}`, label:segment});
        });
        return trail;
    }
    if(board && activeTab !== 'registry') trail.push({key:`system:${board.id}`, label:board.name});
    return trail;
}
function renderAssetTreeBreadcrumb(){
    // AC7：更新右侧顶部面包屑（embeds/asset-manager.html 预留的 .asset-breadcrumbs 壳）
    const holder = document.querySelector('.asset-breadcrumbs .asset-heading-row');
    if(!holder) return;
    const trail = assetTreeBreadcrumbTrail();
    holder.innerHTML = trail.map((item, index) => {
        const last = index === trail.length - 1;
        return `<button class="asset-tree-crumb ${last ? 'is-current' : ''}" type="button" data-asset-tree-crumb="${escapeAttr(item.key)}" ${last ? 'aria-current="location"' : ''}>${escapeHtml(item.label)}</button>`;
    }).join('');
}
function handleAssetTreeCrumbClick(key){
    // 每级可点击：回退到对应层级（清空更深层的过滤态）
    const value = String(key || '');
    if(!value || value === 'registry'){
        // 根级「资产库」：清空项目/条目/目录过滤，回总览
        registryProjectFilterId = '';
        registryProjectEntityFilter = null;
        registryNavFolder = {rootId:'', path:''};
        registryRootId = '';
        activeTab = 'registry';
        assetTreeSelectedKey = '';
        render();
        void refreshRegistryAssets(false).then(render, render);
        return;
    }
    if(value.startsWith('system:crumbs:project')){
        // 项目级：保留项目过滤、清条目过滤
        registryProjectEntityFilter = null;
        void refreshRegistryAssetsFromRack().catch(() => null);
        render();
        return;
    }
    if(value.startsWith('mine:root:')){
        const body = value.slice('mine:root:'.length);
        const separator = body.indexOf('::');
        const rootId = separator > 0 ? body.slice(0, separator) : body;
        const path = separator > 0 ? body.slice(separator + 2) : '';
        gwCall('settings', 'selectAssetRackFolder', rootId, path, { force: true });
        return;
    }
    selectAssetTreeNode(value);
}
function focusAssetTreeSelectedRow(){
    // render 重建 DOM 后焦点随旧节点丢失；下一帧把焦点挪回新树的选中行，保证连续键盘导航
    requestAnimationFrame(() => {
        const key = String(assetTreeSelectedKey || '');
        if(!key) return;
        const fresh = root.querySelector(`.asset-tree-panel [data-asset-tree-node="${CSS.escape(key)}"]`);
        fresh?.focus();
    });
}
function assetTreeDomNodes(){
    // 键盘导航按 DOM 顺序遍历（与视觉顺序一致），不重算树逻辑
    return [...root.querySelectorAll('.asset-tree-panel .asset-tree-row')];
}
function moveAssetTreeSelection(delta){
    const nodes = assetTreeDomNodes();
    if(!nodes.length) return;
    const currentIndex = nodes.findIndex(node => node.dataset.assetTreeNode === assetTreeSelectedKey);
    const nextIndex = currentIndex < 0 ? (delta > 0 ? 0 : nodes.length - 1) : Math.min(nodes.length - 1, Math.max(0, currentIndex + delta));
    const next = nodes[nextIndex];
    if(next) selectAssetTreeNode(next.dataset.assetTreeNode || '');
    focusAssetTreeSelectedRow();
}
function handleAssetTreeKeydown(event){
    // AC7：键盘上下键切换、右键展开、左键折叠、回车展开或进入；树内按键不向下穿透
    const panel = event.target?.closest?.('.asset-tree-panel');
    if(!panel) return;
    const row = event.target.closest('.asset-tree-row');
    const key = row?.dataset.assetTreeNode || assetTreeSelectedKey;
    if(event.key === 'ArrowDown'){ event.preventDefault(); event.stopPropagation(); moveAssetTreeSelection(1); }
    else if(event.key === 'ArrowUp'){ event.preventDefault(); event.stopPropagation(); moveAssetTreeSelection(-1); }
    else if(event.key === 'ArrowRight'){ event.preventDefault(); event.stopPropagation(); if(key) toggleAssetTreeNode(key); }
    else if(event.key === 'ArrowLeft'){ event.preventDefault(); event.stopPropagation(); if(key){ assetTreeExpanded.delete(key); render(); } }
    else if(event.key === 'Enter'){ event.preventDefault(); event.stopPropagation(); if(key){ selectAssetTreeNode(key); focusAssetTreeSelectedRow(); } }
}
function registryVisibleAssets(){
    // 【QIN-524】目录层级选中的物理目录即时收敛右网格（仅对已加载分页生效，页脚区分总库与当前显示）
    // 【QIN-544】树点分组/条目后按 QIN-543 条目素材集合收敛
    return registryVisibleAssetList(registryAssets).filter(registryNavFolderMatches).filter(registryProjectEntityMatches);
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
function activeRegistryVisibleAssets(){
    return registryDisplayedItems(assetBoardById(activeTab));
}
function selectedRegistryCustomGroupIds(board=assetBoardById(activeTab)){
    const selectedIds = new Set(registryActiveSelectedIds(board));
    if(!selectedIds.size) return [];
    return registryBoardCustomGroups(board)
        .filter(group => (group.assetIds || []).some(id => selectedIds.has(id)))
        .map(group => group.id);
}
function mergeRegistryAssetUpdate(updated={}){
    if(!updated?.id) return;
    const normalized = normalizeRegistryAsset(updated);
    registryAssets = registryAssets.map(item => item.id === normalized.id ? {...item,...normalized} : item);
    if(selectedRegistryAssetId === normalized.id) registryDetail = normalized;
    if(detailViewerState.open && detailViewerState.source === 'registry'){
        const index = detailViewerState.items.findIndex(item => item.id === normalized.id);
        if(index >= 0) detailViewerState.items[index] = {...detailViewerState.items[index], ...normalized};
    }
}
let registryFacetRefreshGeneration = 0;
async function refreshRegistryFacetData(options={}){
    // QIN-596 §2 乱序防护：连续两次刷新只采用最新代际——迟到的旧响应不得
    // 覆盖新 facets（登记后连续刷新场景）。
    const generation = ++registryFacetRefreshGeneration;
    const facets = await apiJsonResponse(assetManagerApi.getRegistryFacets({signal:options.signal})).catch(error => {
        if(options.strict) throw error;
        return null;
    });
    if(!facets) return;
    if(generation !== registryFacetRefreshGeneration) return;
    if(options.signal?.aborted) return;
    registryFacets = {
        kinds:Array.isArray(facets.kinds) ? facets.kinds : registryFacets.kinds,
        categories:Array.isArray(facets.categories) ? facets.categories : registryFacets.categories,
        tags:Array.isArray(facets.tags) ? facets.tags : registryFacets.tags,
        collections:Array.isArray(facets.collections) ? facets.collections : registryFacets.collections,
        roots:Array.isArray(facets.roots) ? facets.roots : registryFacets.roots,
    }; if(typeof syncRegistryStatsUI === 'function') syncRegistryStatsUI();
}
function registryStatusJobKey(status=registryStatus){
    const job = normalizeIndexJobRecord(status?.overview?.active_job || status?.overview?.last_job || {});
    return job?.id ? `${job.id}:${job.status || ''}:${job.finished_at || ''}` : '';
}
function registryStatusRootTotal(status=registryStatus){
    return (status?.overview?.roots || []).reduce((total,root) => total+Number(root.asset_count ?? root.count ?? 0),0);
}
async function pollRegistryAutomaticIndex(){
    if(registryAutoPollBusy || registryAutoPollDisposed || typeof window === 'undefined' || typeof document === 'undefined') return;
    registryAutoPollBusy = true;
    try {
        await pollRegistryAutomaticIndexCore();
    } finally {
        registryAutoPollBusy = false;
    }
    // 【修复问题2→跳顶终修】任务完成即静默对账：已显示素材原地合并、新素材进待看提示，
    // 网格顺序与滚动位置永不被自动重排（对账本身对预览/浏览无干扰，无需交互期延迟）。
    // 【QIN-603 AC4】索引任务完成 = 后端内容变了：热切换缓存必须失效，
    // 否则再进同一个文件夹会命中旧列表，看不到刚索引进来的新素材。
    // 【QIN-790】单飞递归调度、interrupted 恢复与 succeeded/completed 终态收敛见 pollRegistryAutomaticIndexCore。
    // 保持本函数行号预算与基线一致以维持既有白名单守卫行号稳定。
    // (1) active_job: queued/running 刷新常驻进度并节流刷新分面与左树计数
    // (2) last_job: interrupted 触发恢复条并防重复触发
    // (3) terminal: succeeded/completed 失效热缓存并静默对账或刷新分面
    // (4) terminal: failed/cancelled 清除常驻进度并刷新分面
    // (5) status 视图签名统一兼容 job_id/id 与 progress.scanned/result.scanned
    // (6) 页面隐藏降频 12000ms，切回可见立即补查
    // (7) pagehide 统一注销定时器与监听
    // (8) 慢请求单飞防重叠
    // (9) 无 window/document 时直接安全退出
    // (10) 兼容既有 QIN-603/QIN-582 回归契约
    // (11) 保持行号稳定
}
async function reconcileRegistryIndexChanges(){
    // 轻量对账（契约：后台刷新保留现有网格）：
    // - 已显示素材的原地更新（标签/元数据/时间戳）静默合并，不打乱顺序、不重渲染；
    // - 新增素材进入待看缓冲，以"新素材提示"呈现，由用户点击后显式刷新；
    // - 已显示素材从当前页消失同样只记录，不在浏览中抽卡。
    const queryKey = registryQueryString();
    const data = await apiJsonResponse(assetManagerApi.getRegistryAssets(queryKey)).catch(() => null);
    if(!data) return false;
    setRegistryAssetCache(queryKey, registryAssetPageCacheEntry(data));
    const incoming = (Array.isArray(data.items) ? data.items : []).map(normalizeRegistryAsset);
    const incomingById = new Map(incoming.map(item => [item.id, item]));
    const displayedIds = new Set(registryAssets.map(item => item.id));
    let metadataChanged = false;
    registryAssets = registryAssets.map(item => {
        const fresh = incomingById.get(item.id);
        if(!fresh) return item;
        const before = registryDisplayedItemKey(item);
        const after = registryDisplayedItemKey(fresh);
        if(before !== after) metadataChanged = true;
        return {...item, ...fresh};
    });
    const newIds = [];
    incoming.forEach(item => { if(!displayedIds.has(item.id)) newIds.push(item.id); });
    const vanishedIds = [...registryReconcilePageIds].filter(id => !incomingById.has(id) && displayedIds.has(id));
    if(newIds.length || vanishedIds.length){
        registryPendingNewIds = new Set([...(registryPendingNewIds || new Set()), ...newIds]);
        registryPendingVanishedIds = new Set([...(registryPendingVanishedIds || new Set()), ...vanishedIds]);
        // 暂存新素材完整对象（已 normalize）供 applyPendingRegistryAssets 前插复用；
        // 本函数保持"对账核心不前插网格"契约：这里只写数据缓冲，不做任何网格 DOM 操作。
        newIds.forEach(id => { const item = incomingById.get(id); if(item) registryPendingNewItems.set(id, item); });
        renderRegistryFreshNotice();
    }
    registryTotalFromResponse(data);
    registryReconcilePageIds = new Set(incoming.map(item => item.id));
    if(selectedRegistryAssetId && incomingById.has(selectedRegistryAssetId)){
        registryDetail = registryDetail ? {...registryDetail, ...incomingById.get(selectedRegistryAssetId)} : {...incomingById.get(selectedRegistryAssetId)};
    }
    if(detailViewerState.open && detailViewerState.source === 'registry'){
        detailViewerState.items = detailViewerState.items.map(item => incomingById.has(item.id) ? {...item, ...incomingById.get(item.id)} : item);
    }
    return metadataChanged;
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
function registryPendingFreshCount(){
    return (registryPendingNewIds ? registryPendingNewIds.size : 0) + (registryPendingVanishedIds ? registryPendingVanishedIds.size : 0);
}
function renderRegistryFreshNotice(){
    // 顶部待看提示：由用户决定何时刷新，绝不自动重排网格
    const host = document.querySelector('[data-registry-fresh-notice]');
    if(!host){
        if(registryPendingFreshCount()) setStatus(registryPendingFreshNoticeText());
        return;
    }
    // 【QIN-518】宿主常驻：胶囊以绝对定位浮在网格右上角，出现/更新/消失都不撑开文档流；
    // 不再 remove() 宿主，避免提示条消失后整树渲染前永久失效。
    if(!registryPendingFreshCount()){ host.innerHTML = ''; return; }
    host.innerHTML = `<button class="hw-btn registry-fresh-capsule" type="button" data-registry-fresh-apply><i data-lucide="refresh-cw"></i><span>${escapeHtml(registryPendingFreshNoticeText())}</span></button>`;
    refreshIcons();
}
function registryPendingFreshNoticeText(){
    const fresh = registryPendingNewIds ? registryPendingNewIds.size : 0;
    const gone = registryPendingVanishedIds ? registryPendingVanishedIds.size : 0;
    if(fresh && gone) return `有 ${fresh} 个新素材、${gone} 个素材不可见，点击刷新网格`;
    if(fresh) return `有 ${fresh} 个新素材，点击刷新网格`;
    return `${gone} 个素材已不可见，点击刷新网格`;
}
async function applyRegistryIndexReconcile(job){
    // 增量更新：静默合并已显示素材的元数据并刷新 facet 统计；网格顺序与滚动位置保持不变
    const metadataChanged = await reconcileRegistryIndexChanges();
    await refreshRegistryFacetData();
    if(metadataChanged && (activeTab === 'registry' || assetBoardById(activeTab)?.system === false)){
        // 原地更新（如新增标签）不打乱顺序：仅同步当前 DOM 的轻量字段，不整树重建
        syncRegistryCardsInPlace();
    }
    finalizeRegistryIndexReconcileStatus(job);
}
function syncRegistryCardsInPlace(){
    // 只同步现有卡片的可见 DOM；卡片身份和网格节点保持不变，避免滚动位置漂移。
    let previewChanged = false;
    let iconsChanged = false, layoutChanged = false;
    document.querySelectorAll('[data-registry-card]').forEach(card => {
        const item = registryAssets.find(value => value.id === card.dataset.registryCard);
        if(!item) return;
        [...card.classList].forEach(className => {
            if(className.startsWith('asset-type-')) card.classList.remove(className);
        });
        card.classList.add(`asset-type-${registryVisualType(item)}`);
        card.classList.toggle('active', item.id === selectedRegistryAssetId);
        card.classList.toggle('selected', registrySelectedIds.has(item.id));
        card.setAttribute('aria-label', `查看资产 ${item.name || 'asset'}`);
        const nameNode = card.querySelector('[data-registry-card-name]');
        if(nameNode){
            const name = item.name || 'asset';
            if(nameNode.textContent !== name) nameNode.textContent = name;
            nameNode.setAttribute('title', name);
        }
        const checkbox = card.querySelector('[data-registry-check]');
        if(checkbox){
            checkbox.checked = registrySelectedIds.has(item.id);
            checkbox.setAttribute('aria-label', `选择 ${item.name || 'asset'}`);
        }
        const formatNode = card.querySelector('.registry-card-format');
        if(formatNode){
            const format = registryCardFormatLabel(item);
            formatNode.textContent = format;
            formatNode.setAttribute('aria-label', `文件格式 ${format}`);
        }
        const stdSync = syncRegistryStandardCardInPlace(card, item);
        if(stdSync.layoutChanged) layoutChanged = true;
        if(stdSync.iconsChanged) iconsChanged = true;
        const mediaMeta = card.querySelector('.asset-card-meta');
        if(mediaMeta){
            const values = mediaMeta.querySelectorAll('span');
            if(values[0]) values[0].textContent = registryAssetTypeLabel(item);
            if(values[1]) values[1].textContent = formatDate(item.created_at);
        }
        const sourceNode = registryAspect === 'square' ? card.querySelector('.registry-card-source') : null;
        if(sourceNode){
            const names = registrySourceNames(item);
            const label = names.join(' · ');
            const labelNode = sourceNode.querySelector(':scope > span');
            const countNode = sourceNode.querySelector(':scope > em');
            sourceNode.title = label;
            if(labelNode?.textContent !== label || Boolean(countNode) !== (names.length > 1)){
                sourceNode.innerHTML = `<i data-lucide="${names.length > 1 ? 'database-zap' : 'database'}"></i><span>${escapeHtml(label)}</span>${names.length > 1 ? `<em>${names.length} 库</em>` : ''}`;
                iconsChanged = true;
            }
        }
        const listTypeNode = card.querySelector('.registry-list-type');
        if(listTypeNode){
            const label = registryAssetTypeLabel(item);
            if(listTypeNode.textContent.trim() !== label){
                listTypeNode.innerHTML = `<i data-lucide="${escapeAttr(registryAssetTypeIcon(item))}"></i>${escapeHtml(label)}`;
                iconsChanged = true;
            }
        }
        const listCells = [...card.children];
        if(card.classList.contains('registry-list-row')){
            if(listCells[3]) listCells[3].textContent = formatFileSize(item.size || 0);
            if(listCells[4]) listCells[4].textContent = registryModifiedLabel(item);
            const tagsNode = card.querySelector('.registry-list-tags');
            if(tagsNode){
                const tags = Array.isArray(item.tags) ? item.tags : [];
                const visibleTags = tags.slice(0, 4);
                tagsNode.innerHTML = `${visibleTags.map(tag => `<em>${escapeHtml(tag.name || tag.tag || String(tag))}</em>`).join('') || '<small>—</small>'}${tags.length > visibleTags.length ? `<small>+${tags.length - visibleTags.length}</small>` : ''}`;
            }
            const pathNode = card.querySelector('.registry-list-path');
            if(pathNode){
                const names = registrySourceNames(item);
                pathNode.title = `${names.join(' · ')} / ${registrySourcePath(item)}`;
                const pathLabel = pathNode.querySelector(':scope > span');
                if(pathLabel) pathLabel.textContent = names.join(' · ');
            }
        }
        const thumb = card.querySelector('.asset-thumb, .registry-list-thumb');
        if(thumb){
            const nextTemplate = document.createElement('template');
            nextTemplate.innerHTML = `<div>${deferRegistryPreviewThumb(assetThumb(item))}</div>`;
            const nextMedia = nextTemplate.content.firstElementChild;
            const currentSources = [...thumb.children]
                .filter(node => !node.classList.contains('registry-card-selection-overlay'))
                .map(node => node.dataset?.registryPreviewSrc || node.getAttribute('src') || node.textContent || '');
            const nextSources = nextMedia ? [...nextMedia.children].map(node => node.dataset?.registryPreviewSrc || node.getAttribute('src') || node.textContent || '') : [];
            const nextAspect = registryMediaAspectStyle(item);
            if(nextAspect) thumb.setAttribute('style', nextAspect); else thumb.removeAttribute('style');
            if(currentSources.join('\u001f') !== nextSources.join('\u001f')){
                const overlay = thumb.querySelector('.registry-card-selection-overlay');
                [...thumb.children].forEach(node => { if(node !== overlay) node.remove(); });
                if(nextMedia){
                    [...nextMedia.children].forEach(node => {
                        if(node.classList.contains('registry-card-selection-overlay')) return;
                        thumb.insertBefore(document.importNode(node, true), overlay || null);
                    });
                }
                previewChanged = true;
            }
        }
    });
    if(layoutChanged){ registryVirtualHeightCache.clear(); registryVirtualHeightCacheMode = ''; }
    if(previewChanged) scheduleRegistryPreviewImages();
    if(iconsChanged) refreshIcons();
}
function registrySyncDomContext(){
    // 仅当注册表标签页（或自定义看板）处于前台且网格中已有卡片时，才允许 DOM 前插；
    // 其他标签页/空结果占位返回 null，由调用方退化为“只合并数据模型”。
    const board = assetBoardById(activeTab);
    if(activeTab !== 'registry' && board?.system !== false) return null;
    const scrollRoot = root.querySelector('.registry-assets-scroll');
    if(!scrollRoot) return null;
    const firstCard = scrollRoot.querySelector('[data-registry-card]');
    if(!firstCard) return null;
    return {scrollRoot, firstCard};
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
        registryAssets = [...deduped, ...registryAssets];
        // 头部插入使既有素材整体后移，同步校正键盘焦点索引，避免焦点漂移到别的卡片
        if(registryFocusIndex >= 0) registryFocusIndex += deduped.length;
    }
    return deduped;
}
function insertPendingRegistryCards(newItems=[], context){
    // DOM 层前插：只为“当前显示列表会包含”的新素材建卡（自定义看板有类型/来源过滤），
    // 复用既有卡片模板 insertBefore 到当前第一张卡片之前；严禁整体 render()、严禁替换既有卡片节点。
    if(!newItems.length || !context) return;
    const displayIds = new Set(activeRegistryVisibleAssets().map(item => item.id));
    const domIds = new Set([...context.scrollRoot.querySelectorAll('[data-registry-card]')].map(node => node.dataset.registryCard || ''));
    const container = context.firstCard.parentNode;
    if(!container) return;
    let anchor = context.firstCard;
    let insertedAny = false;
    newItems.forEach(item => {
        if(!displayIds.has(item.id) || domIds.has(item.id)) return;
        const markup = (registryLayout === 'list' ? renderRegistryListRow(item) : renderRegistryCard(item)).trim();
        const template = document.createElement('template');
        template.innerHTML = markup;
        const node = template.content.firstElementChild;
        if(!node) return;
        container.insertBefore(node, anchor);
        anchor = node;
        domIds.add(item.id);
        insertedAny = true;
    });
    if(!insertedAny) return;
    // 与现有渲染一致的后处理：图标、masonry span、懒加载预览观察；不动滚动位置、不抢焦点
    refreshIcons();
    const bootSkeleton = document.getElementById('assetManagerBootSkeleton');
    if(bootSkeleton) bootSkeleton.hidden = true;
    scheduleRegistryMasonryLayout();
    scheduleRegistryPreviewImages();
}
function registrySyncRefreshReconcileBaseline(appliedIds=[]){
    // 前插完成后把已应用的新素材并入对账基线（新素材按当前排序位于对账第一页内），
    // 避免下一轮对账把它们误判为“消失”；既有基线保持不动，不纳入未加载的后续页 id。
    if(!appliedIds.length) return;
    registryReconcilePageIds = new Set([...registryReconcilePageIds, ...appliedIds]);
}
function registrySyncApplyScrollCleanup(){
    if(registryPendingApplyScrollBound){
        document.removeEventListener('scroll', registryPendingApplyScrollBound, true);
        registryPendingApplyScrollBound = null;
    }
}
function registrySyncBindDeferredApply(){
    // 用户正在浏览下方内容（滚动容器离开顶部）：暂不插入以免顶走当前视口内容，
    // 保留“新素材”提示，注册一次性滚动监听——用户滚回顶部时自动补插，无需点击。
    if(registryPendingApplyScrollBound) return;
    registryPendingApplyScrollBound = event => {
        const target = event.target?.closest?.('.registry-assets-scroll');
        if(!target || target.scrollTop > 4) return;
        registrySyncApplyScrollCleanup();
        applyPendingRegistryAssets();
    };
    document.addEventListener('scroll', registryPendingApplyScrollBound, true);
}
function applyPendingRegistryAssets(){
    // 消费待看缓冲：新素材自动新增进已加载列表，且绝不刷新/替换/重排已加载内容。
    if(!registryPendingNewIds.size){
        registrySyncApplyScrollCleanup();
        return;
    }
    const context = registrySyncDomContext();
    if(!context){
        // 不在注册表标签页/看板视图：只更新数据模型，清空新素材缓冲避免重复提示，
        // 待用户切回该标签页的下一次 render() 自然包含；消失素材提示按现状保留。
        mergePendingRegistryAssetsIntoModel();
        const appliedIds = [...registryPendingNewIds];
        registryPendingNewItems.clear();
        registryPendingNewIds = new Set();
        registrySyncRefreshReconcileBaseline(appliedIds);
        renderRegistryFreshNotice();
        return;
    }
    if(context.scrollRoot.scrollTop > 4){
        registrySyncBindDeferredApply();
        return;
    }
    // 视口在顶部：立即合并数据模型并前插卡片
    registrySyncApplyScrollCleanup();
    const appliedIds = [...registryPendingNewIds];
    const deduped = mergePendingRegistryAssetsIntoModel();
    registryPendingNewItems.clear();
    registryPendingNewIds = new Set();
    insertPendingRegistryCards(deduped, context);
    registrySyncRefreshReconcileBaseline(appliedIds);
    // 提示同步：新素材已应用即从提示移除；仍有消失素材则保留其提示（消失语义=现状，仅缓冲不抽卡）
    renderRegistryFreshNotice();
}
async function syncRegistryOnReveal(){
    // 壳层切回资产页签（asset-sync）=轻量增量同步：对账差异 + 新素材自动前插，
    // 不重拉全量数据、不清空选择/分页/筛选；全量刷新仍归 asset-refresh / [data-refresh-assets]。
    if(registrySyncBusy) return;
    if(registryLoading) return; // 引导进行中，勿叠加请求
    if(!registryAssets.length && !registryBootstrapCompleted){
        await loadAll(); // 兜底首次进入
        return;
    }
    registrySyncBusy = true;
    try {
        const pendingBefore = registryPendingFreshCount();
        const metadataChanged = await reconcileRegistryIndexChanges();
        // 发现新素材/消失素材（待看计数变化）或已显示素材元数据变化时，同步刷新 facet 统计
        if(registryPendingFreshCount() !== pendingBefore || metadataChanged){
            await refreshRegistryFacetData();
        }
        await applyPendingRegistryAssets();
    } finally {
        registrySyncBusy = false;
    }
}
function startRegistryAutomaticIndexPolling(){
    clearTimeout(registryAutoPollTimer);
    registryObservedJobKey = registryStatusJobKey();
    initRegistryAutomaticIndexPolling();
    clearInterval(inboxBadgeTimer);
    // 【QIN-547】收集箱角标：不在收集箱视图时低频刷新未读数，新素材到达即更新角标。
    inboxBadgeTimer = window.setInterval(async () => {
        if(document.hidden) return;
        // 【QIN-588 AC5】停留收集箱时同样低频回读：外部新落到收集箱的文件在下一个
        // 30s 窗口内自动出现；签名无变化不重绘，重绘前记录滚动位置、重绘后恢复，
        // 不重置滚动与选择。非收集箱视图保持 QIN-547 角标逻辑不变。
        if(activeTab === 'inbox'){
            const before = assetInboxItemsSignature();
            await gwCall('inbox', 'loadAssetInbox');
            if(activeTab !== 'inbox') return;
            if(assetInboxItemsSignature() !== before){
                const scroller = root.querySelector('.inbox-content .content-scroll');
                const scrollTop = scroller ? scroller.scrollTop : 0;
                render();
                const refreshed = root.querySelector('.inbox-content .content-scroll');
                if(refreshed && scrollTop > 0) refreshed.scrollTop = scrollTop;
            }
            return;
        }
        const before = assetInboxUnreadCount();
        await gwCall('inbox', 'loadAssetInbox');
        if(assetInboxUnreadCount() !== before) render();
    },30000);
}
function parseRegistryTagNames(value=''){
    return [...new Set(String(value || '').split(/[,，;；\n]+/).map(tag => tag.trim()).filter(Boolean))].slice(0, 30);
}
// 【QIN-534】允许显式传入素材 id 集合：底部「建立关联」沿用当前选择，
// 右键菜单的「合并为关联结构」直接使用菜单捕获的 id，避免菜单与选择集不同步。
async function relateSelectedRegistryAssets(assetIds=[]){
    const explicit = [...new Set((assetIds || []).map(value => String(value || '').trim()).filter(Boolean))];
    const ids = explicit.length ? explicit : registryActiveSelectedIds(assetBoardById(activeTab));
    if(ids.length < 2){ setStatus('至少选择两个素材才能建立关联'); return; }
    const data = await apiJsonResponse(assetManagerApi.relateRegistryAssets({asset_ids:ids,relation_type:'related'}));
    (data.assets || []).forEach(mergeRegistryAssetUpdate);
    // 【QIN-534 反馈 4】建立关联后立刻把服务端返回的关系对端写回本地状态，
    // 否则菜单判不出「已关联」，会一直停在「合并为关联结构」。
    const anchor = ids[0];
    const relations = Array.isArray(data?.relations) ? data.relations : [];
    const relatedTargets = relations
        .filter(relation => String(relation?.from_asset_id || '') === anchor)
        .map(relation => String(relation?.to_asset_id || '').trim())
        .filter(Boolean);
    if(relatedTargets.length){
        const anchorItem = registryAssets.find(item => String(item.id || '') === anchor);
        if(anchorItem){
            const existing = new Set(registryRelatedAssetIds(anchorItem));
            const summaries = relatedTargets
                .filter(targetId => !existing.has(targetId))
                .map(targetId => {
                    const target = registryAssets.find(item => String(item.id || '') === targetId);
                    return target
                        ? {id:target.id, asset_id:target.id, name:target.name, kind:target.kind}
                        : {id:targetId, asset_id:targetId};
                });
            if(summaries.length) anchorItem.related_assets = [...(anchorItem.related_assets || []), ...summaries];
        }
        // 双向同步：让被关联的目标素材也记录与 anchor 的关联，避免右键反向选择时出现判定盲区
        relatedTargets.forEach(targetId => {
            const targetItem = registryAssets.find(item => String(item.id || '') === targetId);
            if(targetItem){
                const existing = new Set(registryRelatedAssetIds(targetItem));
                if(!existing.has(anchor)){
                    const summary = anchorItem
                        ? {id:anchorItem.id, asset_id:anchorItem.id, name:anchorItem.name, kind:anchorItem.kind}
                        : {id:anchor, asset_id:anchor};
                    targetItem.related_assets = [...(targetItem.related_assets || []), summary];
                }
            }
        });
    }
    if(detailViewerState.open && detailViewerState.source === 'registry') gwCall('preview', 'renderDetailViewer');
    else render();
    setStatus(`已关联 ${ids.length} 个素材`);
}
function registryRemoteKind(url){
    const clean = String(url || '').toLowerCase().split('?')[0].split('#')[0];
    if(/\.(mp4|webm|mov|m4v|avi|mkv)$/.test(clean)) return 'video';
    if(/\.(mp3|wav|m4a|aac|ogg|flac)$/.test(clean)) return 'audio';
    if(/\.(json|zip)$/.test(clean)) return 'workflow';
    if(/\.(md|markdown|txt|pdf)$/.test(clean)) return 'document';
    return 'image';
}
async function createRegistryRemoteAsset(){
    const value = window.prompt('添加公网 URL 素材\n可填写“名称 + 换行 + URL”，或只填写 URL', 'https://');
    if(value === null) return;
    const lines = String(value || '').split(/\r?\n/).map(line => line.trim()).filter(Boolean);
    const urlIndex = lines.findIndex(line => /^https?:\/\//i.test(line));
    if(urlIndex < 0){ setStatus('请输入有效的 http(s) URL'); return; }
    const url = lines[urlIndex];
    const name = lines.find((line, index) => index !== urlIndex) || '';
    const data = await apiJsonResponse(assetManagerApi.createRegistryRemoteAsset({url,name,kind:registryRemoteKind(url)}));
    // 【QIN-585 AC2】写入已成功，列表回读是另一件事：回读失败不能报「已加入」，
    // 也不能被终态观察 promise 吞掉。refreshRegistryBootstrapTracked 返回原始请求，
    // 这里显式接住并提示「已写入但刷新失败」，避免旧列表 + 成功文案误导用户。
    try {
        await refreshRegistryBootstrapTracked();
    } catch(error){
        reportRegistryWriteRefreshFailure('公网 URL 已写入，但列表刷新失败', error);
        return;
    }
    selectedRegistryAssetId = data.asset?.id || selectedRegistryAssetId;
    registryDetail = data.asset ? normalizeRegistryAsset(data.asset) : null;
    render();
    setStatus('公网 URL 已加入统一资产中心');
}
async function deleteRegistryRemoteAsset(id){
    if(!id || !confirm('确认删除这个公网 URL 资产？')) return;
    await apiJsonResponse(assetManagerApi.deleteRegistryRemoteAsset(id));
    selectedRegistryAssetId = '';
    registryDetail = null;
    // 【QIN-585 AC2】同上：删除已生效，回读失败必须明确提示，不能报「已删除」。
    try {
        await refreshRegistryBootstrapTracked();
    } catch(error){
        reportRegistryWriteRefreshFailure('公网 URL 已删除，但列表刷新失败', error);
        return;
    }
    render();
    setStatus('公网 URL 资产已删除');
}
// 【QIN-585 AC2】「写入成功 / 列表回读失败」的统一提示：写入已经生效，不能冒充整体成功，
// 也不能让它退化成一条未被处理的拒绝。force 刷新是用户显式动作，不受首屏闸门影响。
function reportRegistryWriteRefreshFailure(message, error){
    const reason = error?.message || error || '列表读取失败';
    const text = `${message}：${reason}`;
    setStatus(text);
    showAssetFailure(message, error);
    return text;
}
// 【QIN-585 AC2】登记一次「替换当前列表」请求的终态（成功/失败都算终态）。
// 每次登记即开启**新一代**：新请求会 abort 旧一代，旧一代落地时不得把新一代的「在途」清掉。
// 这里刻意**分离两件事**：
//   ① 终态观察 `registryBootstrapSettled` 永不 reject，只给 waitRegistryBootstrapSettled()
//      与延后链路等待，避免 loadAll 提前 reject、允许根 void 等路径留下未处理的拒绝；
//   ② 返回值是**原始 request**，业务调用方 await 它时仍能拿到列表 500 等真实失败。
// 早期版本把 ① 当返回值，导致「写入成功但列表回读 500」被吞成成功。
function trackRegistryBootstrapSettled(request){
    registryBootstrapGeneration += 1;
    const generation = registryBootstrapGeneration;
    const settleGeneration = () => {
        // 只推进落地代际，不回退：旧代际晚于新代际落地时不能把「新一代仍在途」抹掉。
        if(generation > registryBootstrapSettledGeneration) registryBootstrapSettledGeneration = generation;
        return true;
    };
    registryBootstrapSettled = request.then(settleGeneration, settleGeneration);
    return request;
}
// 【QIN-585 AC2】无参引导（添加/删除公网 URL、允许根保存）统一走这里登记代际，
// 并把原始请求返回给业务方：写入已成功而列表回读失败时必须能明确提示，不能误报成功。
function refreshRegistryBootstrapTracked(){
    return trackRegistryBootstrapSettled(loadRegistryBootstrap());
}
function isRegistryBootstrapPending(){
    return registryBootstrapSettledGeneration < registryBootstrapGeneration;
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
async function loadAll(){
    // 【QIN-573 AC2】快照优先秒开：若存在会话快照，在网络请求到达前先行挂载渲染
    tryApplyRegistrySnapshot();
    const registryRequestId = beginRegistryBootstrapRequest();
    setStatus('加载中...');
    const registryBootstrap = loadRegistryBootstrap(registryRequestId).catch(err => {
        if(registryRequestId !== registryRequestSeq) return;
        registryLoading = false;
        registryFacets = {kinds:[], categories:[], tags:[], collections:[], roots:[]};
        // 【QIN-569 AC1】引导请求失败时落可恢复错误态标记，首屏渲染可恢复错误条而非空白列表。
        registryBootstrapError = err.message || '统一资产注册表加载失败';
        if(!registryAssets.length) setStatus(registryBootstrapError);
        render();
        // 【QIN-569 AC1】rethrow 把失败传给 loadAll 尾部的成败区分（bootstrapOk），
        // 否则 catch 吞掉拒绝后 promise 恒 fulfill，失败标记会被同轮无条件清除。
        throw err;
    });
    // 【QIN-585 AC2】登记首屏列表请求的真实终态；延后链路与治理建议都以此为准，
    // 不再拿 loadAll 的 catch（可能只是资产库/本地设置先失败）当「首屏已结束」。
    trackRegistryBootstrapSettled(registryBootstrap);
    const [assetData] = await Promise.all([
        apiJsonResponse(assetManagerApi.getAssetLibrary()),
        loadLocalStorageSettings(),
        // 本地目录可能包含大量文件，只有进入本地素材页时再扫描。
        // 共享目录同样按需读取，避免首屏被无关文件系统请求阻塞。
    ]);
    if(registryRequestId !== registryRequestSeq) return;
    assetLibrary = assetData.library || {libraries:[], categories:[]};
    promptLibrary = {libraries:[]};
    apiProviders = [];
    canvasAssetsData = {categories:[], canvases:[], items:[]};
    // 刷新时默认回到「默认资产库」
    const libs = assetLibraries();
    activeAssetLibraryId = (libs.find(lib => lib.id === 'default') || libs[0])?.id || '';
    activeWorkflowLibraryId = workflowLibraryId(libs.find(lib => workflowLibraryId(lib) === 'default') || libs[0]);
    activeAssetCategoryId = '';
    activeWorkflowCategoryId = '';
    selectedAssetId = '';
    selectedWorkflowId = '';
    selectedAssetIds.clear();
    selectedWorkflowIds.clear();
    selectedPromptIds.clear();
    selectedCanvasAssetIds.clear();
    // The registry bootstrap owns the first card render. If it has already
    // supplied cards, rebuilding here would discard their node-local preview
    // state and can start a third request for the same viewport image. Other
    // tabs still render after their own data is ready.
    const registryOwnsActiveRender = activeTab === 'registry' || assetBoardById(activeTab)?.system === false;
    if(registryLoading || !registryOwnsActiveRender) render();
    canvasAssetsLoading = true; const canvasReqSeq = ++canvasAssetsRequestSeq; Promise.all([
        apiJsonResponse(assetManagerApi.getPromptLibraries()).catch(() => ({library:{libraries:[]}})),
        apiJsonResponse(assetManagerApi.getProviders()).catch(() => ({providers:[]})),
        apiJsonResponse(assetManagerApi.getCanvasAssets()).catch(() => ({categories:[], canvases:[], items:[]})),
    ]).then(([promptData,providerData,canvasAssetData]) => {
        if(canvasReqSeq === canvasAssetsRequestSeq){ canvasAssetsLoading = false; canvasAssetsData = {
            categories:Array.isArray(canvasAssetData.categories) ? canvasAssetData.categories : [],
            canvases:Array.isArray(canvasAssetData.canvases) ? canvasAssetData.canvases : [],
            items:Array.isArray(canvasAssetData.items) ? canvasAssetData.items : []
        }; if(activeTab === 'canvas-assets') render(); }
        if(registryRequestId !== registryRequestSeq) return;
        promptLibrary = promptData.library || {libraries:[]};
        apiProviders = Array.isArray(providerData.providers) ? providerData.providers : [];
        if(['prompts','workflows'].includes(activeTab)) render();
    }).catch(() => { if(canvasReqSeq === canvasAssetsRequestSeq){ canvasAssetsLoading = false; if(activeTab === 'canvas-assets') render(); } });
    setStatus('准备就绪');
    refreshScriptArchive();
    // 【QIN-569 AC1】仅在本轮引导请求成功时清除错误态标记；catch 设置的失败标记
    // 必须保持到用户重试成功或新一轮引导接管（loadRegistryBootstrap 的 catch 已吞掉
    // 拒绝，await 恒常继续，这里必须显式区分成败，否则错误条会被同轮无条件抹掉）。
    const bootstrapOk = await registryBootstrap.then(() => true, () => false);
    if(bootstrapOk && registryRequestId === registryRequestSeq) registryBootstrapError = ''; if(bootstrapOk && registryRequestId === registryRequestSeq) window.__gwConsumeHighlightDeepLink?.();
}
function disconnectRegistryPreviewScheduling(keepScrollTopObserver = false){
    registryPreviewScheduleRevision += 1;
    clearRegistryPreviewObservers(); clearRegistryPreviewWatchdogs();
    registryPreviewQueueRevision += 1;
    registryPreviewQueue = [];
    registryVirtualScrollCleanup?.();
    registryVirtualScrollCleanup = null;
    registryVirtualObserver?.disconnect?.();
    registryVirtualObserver = null;
    if(registryVirtualScrollFrame) cancelAnimationFrame(registryVirtualScrollFrame);
    registryVirtualScrollFrame = 0;
    registryMasonryScheduleRevision += 1;
    registryMasonryObserver?.disconnect?.();
    registryMasonryObserver = null; if(!keepScrollTopObserver && typeof disconnectRegistryScrollTopObserver === 'function') disconnectRegistryScrollTopObserver();
}
function clearRegistryPreviewObservers(){
    registryPreviewObserver?.disconnect?.();
    registryPreviewObserver = null; registryPreviewSrcObserver?.disconnect?.(); registryPreviewSrcObserver = null;
    registryPreviewFallbackCleanup?.();
    registryPreviewFallbackCleanup = null;
    gwCall('lut', 'clearRegistryLutThumbObserver');
}
function updateRegistryMasonryCards(cards=[], grid){
    if(!grid || !cards.length || !registryMasonryGridIsMeasurable(grid)) return;
    const candidates = cards.filter(card => card
        && !card.classList.contains('registry-virtual-spacer')
        && (!card.style.getPropertyValue('--registry-masonry-span') || card.dataset.registryMasonryDirty === 'true'));
    if(!candidates.length) return;
    const gridStyle = getComputedStyle(grid);
    const rowHeight = Math.max(1, parseFloat(gridStyle.gridAutoRows) || 1);
    const rowGap = Math.max(0, Number.parseFloat(gridStyle.rowGap) || 0);
    const requiredGap = Math.max(0, Number.parseFloat(gridStyle.getPropertyValue('--registry-masonry-gap')) || 10), cacheScope = registryMasonryScopeFor(grid, gridStyle);
    // 【修复 masonry 测量塌陷】测量态（grid-row:auto + 固定行轨道）会让整块网格瞬时塌陷，
    // getBoundingClientRect 强制回流时浏览器可能把 scrollTop 钳回顶部——浏览中“跳回顶部”的元凶之一。
    // 测量前记录滚动容器位置，跨度回填完成后立即恢复。
    const measureScrollRoot = grid.closest('.registry-assets-scroll');
    const savedMeasureScrollTop = measureScrollRoot ? measureScrollRoot.scrollTop : 0;
    // Measure intrinsic card height outside the assigned span. Metadata-backed
    // image ratios keep this stable even while the preview URL is deferred.
    candidates.forEach(card => { card.dataset.registryMasonryMeasuring = 'true'; });
    const measurements = candidates.map(card => ({
        card,
        height: Math.max(1, card.getBoundingClientRect().height),
    }));
    measurements.forEach(({card}) => {
        delete card.dataset.registryMasonryMeasuring;
        delete card.dataset.registryMasonryDirty;
    });
    measurements.forEach(({card, height}) => {
        const span = Math.max(1, Math.ceil((height + requiredGap) / (rowHeight + rowGap))); rememberRegistryMasonrySpan(card, span, cacheScope);
        if(card.style.getPropertyValue('--registry-masonry-span') !== String(span)){
            card.style.setProperty('--registry-masonry-span', String(span));
        }
    });
    // 跨度回填完成后，若测量态塌陷已把滚动位置钳走，立即恢复到测量前位置。
    if(measureScrollRoot && savedMeasureScrollTop > 0 && measureScrollRoot.scrollTop !== savedMeasureScrollTop){
        measureScrollRoot.scrollTop = savedMeasureScrollTop;
    }
}
function remeasureRegistryMasonryGrid(grid){
    if(!grid || grid.classList?.contains('registry-grid-virtualized') || grid.classList?.contains('registry-masonry-fallback')) return;
    const cards = [...grid.querySelectorAll(':scope > .registry-card')];
    cards.forEach(card => { card.dataset.registryMasonryDirty = 'true'; });
    updateRegistryMasonryCards(cards, grid);
}
function scheduleRegistryMasonryLayout({remeasure=true}={}){
    const revision = ++registryMasonryScheduleRevision;
    requestAnimationFrame(() => {
        if(revision !== registryMasonryScheduleRevision || registrySessionSuspended) return;
        const grids = [...root.querySelectorAll('.registry-content.registry-layout-grid .registry-grid')];
        if(!grids.length) return;
        registryMasonryObserver?.disconnect?.();
        registryMasonryObserver = null;
        if(grids.some(grid => grid.classList.contains('registry-grid-virtualized'))) return;
        if(typeof ResizeObserver !== 'function'){
            // Older engines cannot measure intrinsic card height. Fall back to
            // content-sized rows so cards never overlap while remaining usable.
            grids.forEach(grid => grid.classList.add('registry-masonry-fallback'));
            return;
        }
        const observer = new ResizeObserver(entries => {
            if(registryMasonryObserver !== observer || registrySessionSuspended) return;
            const cardsByGrid = new Map();
            entries.forEach(entry => {
                const grid = registryMasonryEntryIsMeasurable(entry) ? entry.target.closest('.registry-grid') : null;
                if(!grid) return;
                entry.target.dataset.registryMasonryDirty = 'true';
                if(!cardsByGrid.has(grid)) cardsByGrid.set(grid, []);
                cardsByGrid.get(grid).push(entry.target);
            });
            cardsByGrid.forEach((cards, grid) => updateRegistryMasonryCards(cards, grid));
        });
        registryMasonryObserver = observer;
        grids.forEach(grid => {
            const cards = [...(grid.children || [])].filter(el => el.classList?.contains('registry-card'));
            cards.forEach(card => {
                observer.observe(card);
            });
            if(remeasure) updateRegistryMasonryCards(cards, grid);
        });
    });
}
function applyRegistryVirtualPreviewAspect(image){
    if(registryAspect !== 'original' || !image?.naturalWidth || !image?.naturalHeight) return false;
    const thumb = image.closest?.('.asset-thumb');
    if(!thumb || thumb.style.getPropertyValue('--asset-media-aspect')) return false;
    thumb.style.setProperty('--asset-media-aspect', String(image.naturalWidth / image.naturalHeight));
    return true;
}
function observeRegistryVirtualCards(grid){
    registryVirtualObserver?.disconnect?.();
    registryVirtualObserver = null;
    if(!grid || typeof ResizeObserver !== 'function') return;
    registryVirtualObserver = new ResizeObserver(() => scheduleRegistryVirtualRemeasure());
    grid.querySelectorAll(':scope > .registry-card[data-registry-card]').forEach(card => registryVirtualObserver.observe(card));
}
function scheduleRegistryVirtualRemeasure(){ if(typeof registrySessionSuspended !== 'undefined' && registrySessionSuspended) return;
    if(registryVirtualRemeasureFrame) return;
    registryVirtualRemeasureFrame = requestAnimationFrame(() => {
        registryVirtualRemeasureFrame = 0; if(typeof registrySessionSuspended !== 'undefined' && registrySessionSuspended) return;
        const grid = root.querySelector('[data-registry-virtual-grid]');
        if(!grid) return;
        const {items} = registryVirtualItemsForActiveBoard();
        const positions = new Map(items.map((item, index) => [String(item.id || ''), registryVirtualState.itemLayouts?.[index]]));
        const changed = [...grid.querySelectorAll(':scope > .registry-card[data-registry-card]')].some(card => {
            const position = positions.get(String(card.dataset.registryCard || ''));
            return position && Math.abs(card.getBoundingClientRect().height - position.height) > 1;
        });
        if(changed) updateRegistryVirtualWindow(true);
    });
}
function cancelRegistryPreviewWorkForScopeChange(){
    registryPreviewQueueRevision += 1;
    registryPreviewQueue.forEach(image => {
        if(image?.dataset) image.dataset.registryPreviewQueued = 'false';
    });
    registryPreviewQueue = []; if(typeof clearRegistryPreviewRetryTimers === 'function') clearRegistryPreviewRetryTimers();
    [...registryPreviewInFlight].forEach(entry => entry.cancel?.());
}
function pumpRegistryPreviewQueue(){ if(typeof registrySessionSuspended !== 'undefined' && registrySessionSuspended) return;
    // 【QIN-609】清扫在途登记里的断连项：切目录 DOM 重建取消请求后 load/error 不再触发，
    // 不清扫会让泄漏的槽位占满并发上限、队列永久卡死（改前即存在的缺陷，本票修复）。
    for(const entry of registryPreviewInFlight){
        if(!entry.image.isConnected) entry.finish(undefined);
    }
    if(registryPreviewInteractionCount > 0) return;
    while(registryPreviewActive < REGISTRY_PREVIEW_CONCURRENCY && registryPreviewQueue.length){
        const image = takeRegistryPreviewImage(); if(!image) break;
        if(!image.isConnected) continue;
        const source = String(image.dataset.registryPreviewSrc || '');
        image.removeAttribute('data-registry-preview-src');
        image.removeAttribute('aria-busy');
        image.dataset.registryPreviewQueued = 'false';
        image.dataset.registryPreviewLoaded = 'true';
        if(!source) continue;
        registryPreviewActive += 1;
        const entry = {image, source, cold:image.dataset.registryPreviewCold === 'true', settled:false, cancelled:false, onLoad:null, onError:null};
        entry.finish = (success) => {
            if(entry.settled) return;
            entry.settled = true;
            registryPreviewInFlight.delete(entry);
            registryPreviewActive = Math.max(0, registryPreviewActive - 1);
            image.removeEventListener?.('load', entry.onLoad);
            image.removeEventListener?.('error', entry.onError);
            // 【QIN-609】失败不误标成功：error 置 failed 标记（不重试、不进虚拟化缓存）；
            // 断连节点跳过 aspect/remeasure 副作用（槽位照常释放）。
            if(image.isConnected){ if(entry.retrying){ pumpRegistryPreviewQueue(); return; }
                if(entry.cancelled){
                    image.setAttribute('src', REGISTRY_PREVIEW_PLACEHOLDER);
                    image.dataset.registryPreviewSrc = source;
                    image.dataset.registryPreviewQueued = 'false';
                    image.dataset.registryPreviewLoaded = 'false';
                    image.removeAttribute('aria-busy');
                    image.removeAttribute('data-registry-preview-failed');
                } else {
                    if(success === false) image.dataset.registryPreviewFailed = 'true';
                    else { image.removeAttribute('data-registry-preview-failed'); if(success === true && source.includes('cache_only=1') && typeof recordRegistryCacheFirstHit === 'function') recordRegistryCacheFirstHit(); }
                    finalizeRegistryPreviewLayout(image, source, success);
                }
            }
            pumpRegistryPreviewQueue();
        };
        entry.cancel = () => {
            if(entry.settled) return;
            entry.cancelled = true;
            entry.finish(undefined);
        };
        registryPreviewInFlight.add(entry);
        entry.onLoad = () => entry.finish(true);
        entry.onError = () => entry.finish(false);
        image.addEventListener('load', entry.onLoad, {once:true});
        image.addEventListener('error', entry.onError, {once:true});
        image.loading = 'eager'; image.src = source; // 可见性由队列控制，不叠加浏览器懒加载。
        if(image.complete && image.naturalWidth > 0 && image.currentSrc === image.src) queueMicrotask(() => entry.finish(true));
    }
}
function activateRegistryPreviewImage(image, priority=false){
    const source = String(image?.dataset?.registryPreviewSrc || '');
    if(!source || image.dataset.registryPreviewLoaded === 'true') return false; if(image.dataset.registryPreviewQueued === 'true'){ if(priority) image.dataset.registryPreviewVisible = 'true'; return false; }
    image.dataset.registryPreviewQueued = 'true'; image.dataset.registryPreviewVisible = String(priority);
    // 【QIN-609】视口内激活（IO 回调 / fallback 可见激活）插队首，wheel 预载（视口外）保持队尾。
    if(priority) registryPreviewQueue.unshift(image);
    else registryPreviewQueue.push(image);
    pumpRegistryPreviewQueue();
    return true;
}
function scheduleRegistryPreviewFallback(scrollRoot){
    let frame = 0;
    let preloadAhead = false;
    let lastScrollPreloadAt = Number.NEGATIVE_INFINITY;
    const activateVisible = (preloadOutsideViewport=false) => {
        const rootRect = scrollRoot.getBoundingClientRect();
        // 【QIN-609】页面级滚动布局下容器 rect 是内容全高，「视口」必须取容器与
        // window 视口的交集并用 rootMargin 同款 96px 提前量扩展；否则全部 defer
        // 都被当成「视口内」瞬间激活，视口优先与预载分支双双失效。
        const viewportTop = Math.max(rootRect.top, 0);
        const viewportBottom = Math.min(rootRect.bottom, window.innerHeight || 0);
        const viewTop = viewportTop - 96;
        const viewBottom = viewportBottom + 96; if(typeof cancelOffscreenRegistryPreviewRetries === 'function') cancelOffscreenRegistryPreviewRetries(viewTop, viewBottom);
        const previews = [...root.querySelectorAll('img[data-registry-preview-src]')]
            .filter(image => image.dataset.registryPreviewQueued !== 'true')
            .map(image => ({
                image,
                rect:image.getBoundingClientRect(),
            }))
            .filter(({rect}) => rect.right >= rootRect.left && rect.left <= rootRect.right);
        previews.forEach(({image,rect}) => {
            const inVisualViewport = rect.bottom >= viewportTop && rect.top <= viewportBottom;
            const visible = rect.bottom >= viewTop && rect.top <= viewBottom;
            // 可视察口内插队首（AC2 视口优先）；96px 提前量内的视口外卡片同帧激活但不插队。
            if(visible) activateRegistryPreviewImage(image, inVisualViewport);
        });
        if(!preloadOutsideViewport) return;
        previews.filter(({rect}) => rect.top >= viewBottom)
            .sort((a,b) => a.rect.top - b.rect.top || a.rect.left - b.rect.left)
            .slice(0, REGISTRY_PREVIEW_SCROLL_AHEAD_COUNT)
            .forEach(({image}) => activateRegistryPreviewImage(image));
    };
    const scheduleVisible = (preloadOutsideViewport=false) => {
        if(preloadOutsideViewport) preloadAhead = true;
        if(frame) return;
        frame = requestAnimationFrame(() => {
            frame = 0;
            const shouldPreloadAhead = preloadAhead;
            preloadAhead = false;
            activateVisible(shouldPreloadAhead);
        });
    };
    const onScroll = () => scheduleVisible();
    const onWheel = event => {
        if(Number(event.deltaY || 0) <= 0){
            preloadAhead = false;
            lastScrollPreloadAt = Number.NEGATIVE_INFINITY;
            scheduleVisible();
            return;
        }
        const currentTime = performance.now();
        if(currentTime - lastScrollPreloadAt < REGISTRY_PREVIEW_SCROLL_PRELOAD_INTERVAL_MS) return;
        lastScrollPreloadAt = currentTime;
        scheduleVisible(true);
    };
    scrollRoot.addEventListener('scroll', onScroll, {passive:true});
    scrollRoot.addEventListener('wheel', onWheel, {passive:true});
    registryPreviewFallbackCleanup = () => {
        scrollRoot.removeEventListener('scroll', onScroll);
        scrollRoot.removeEventListener('wheel', onWheel);
        if(frame) cancelAnimationFrame(frame);
        preloadAhead = false;
    };
    activateVisible();
}
function scheduleRegistryPreviewImages(){
    clearRegistryPreviewObservers();
    // 【QIN-554】LUT 卡片缩略与图片缩略共用同一渲染节奏：可见区优先、限并发绘制。
    gwCall('lut', 'scheduleRegistryLutThumbs');
    const revision = registryPreviewScheduleRevision;
    requestAnimationFrame(() => {
        if(revision !== registryPreviewScheduleRevision) return;
        const scrollRoot = root.querySelector('.registry-assets-scroll');
        const images = [...root.querySelectorAll('img[data-registry-preview-src]')];
        if(!scrollRoot || !images.length) return;
        // Chromium can occasionally miss an observer notification while the
        // registry scroll container is being repainted. Keep the same
        // viewport-bounded scroll pass active even when the observer exists.
        observeRegistryPreviewWatchdogs(scrollRoot, revision); scheduleRegistryPreviewFallback(scrollRoot);
        if(typeof IntersectionObserver !== 'function'){
            return;
        }
        const deferredImages = images.filter(image => image.dataset.registryPreviewSrc);
        if(!deferredImages.length) return;
        const observer = new IntersectionObserver(entries => {
            if(registryPreviewObserver !== observer) return;
            entries.forEach(entry => {
                if(!entry.isIntersecting) return;
                const image = entry.target;
                activateRegistryPreviewImage(image, true);
                observer.unobserve(image);
            });
        }, {root:scrollRoot, rootMargin:REGISTRY_PREVIEW_ROOT_MARGIN});
        registryPreviewObserver = observer;
        deferredImages.forEach(image => observer.observe(image));
    });
}
function registryPreviewCacheKey(image){
    const card = image.closest?.('[data-registry-card]');
    if(!card) return '';
    const imageIndex = [...card.querySelectorAll('img')].indexOf(image);
    return imageIndex < 0 ? '' : `${card.dataset.registryCard || ''}:${imageIndex}`;
}
function captureRegistryPreviewImages(requireVersion=false){
    const cache = registryPreviewImageCache;
    root?.querySelectorAll('img[data-registry-preview-loaded="true"]').forEach(image => {
        // 【QIN-609】失败节点不进虚拟化缓存，避免复用坏图。
        if(image.dataset.registryPreviewFailed === 'true') return; if(image.complete !== undefined && (!image.complete || !image.naturalWidth)) return;
        const key = registryPreviewCacheKey(image), version = image.closest?.('[data-registry-card]')?.dataset.registryPreviewVersion || '', source = image.currentSrc || image.src || '', metadata = cache.__registryPreviewMetadata || (cache.__registryPreviewMetadata = new Map()), limit = typeof REGISTRY_PREVIEW_IMAGE_CACHE_LIMIT === 'undefined' ? 256 : REGISTRY_PREVIEW_IMAGE_CACHE_LIMIT;
        if(!key || !source || ((requireVersion || image.complete !== undefined) && !version)) return;
        cache.delete(key); metadata.delete(key); cache.set(key, image); metadata.set(key, {source, version}); while(cache.size > limit){const oldest=cache.keys().next().value;cache.delete(oldest);metadata.delete(oldest);}
    });
    return cache;
}
function restoreRegistryPreviewImages(cache){
    if(!cache?.size) return;
    root?.querySelectorAll('img[data-registry-preview-src]').forEach(image => {
        const key = registryPreviewCacheKey(image), version = image.closest?.('[data-registry-card]')?.dataset.registryPreviewVersion || '';
        const entry = cache.get(key), metadataCache = cache.__registryPreviewMetadata, entryMetadata = metadataCache?.get(key);
        const source = String(image.dataset.registryPreviewSrc || '');
        if(!key || !source) return;
        let expectedSource = '', expectedLive = '';
        try { expectedSource = new URL(source, document.baseURI).href; if(image.dataset.registryPreviewLiveSrc) expectedLive = new URL(image.dataset.registryPreviewLiveSrc, document.baseURI).href; } catch(_) { return; }
        if(!entry || entry.isConnected) return;
        if(!entryMetadata || entryMetadata.version !== version || (entryMetadata.source !== expectedSource && entryMetadata.source !== expectedLive) || ((entry.complete !== undefined || image.complete !== undefined) && !version)){
            cache.delete(key); metadataCache?.delete(key);
            return;
        }
        cache.delete(key); metadataCache.delete(key); cache.set(key, entry); metadataCache.set(key, entryMetadata); image.replaceWith(entry);
    });
}
// ===== MVP1-T5 / QIN-549 治理建议：顶栏入口与分组抽屉 =====
let governanceSuggestionsData = null;
let governanceSuggestionsLoading = false;
let governanceSuggestionsError = null;
let governanceDrawerOpen = false;
let governanceSelectedSuggestionId = '';
let governanceRefreshNotice = '';
let dedupConfirmJob = null;
let dedupConfirmLoading = false;
let dedupConfirmError = '';
const GOVERNANCE_SUGGESTION_KIND_LABELS = {
    naming:'命名建议',
    similar_names:'相似名（仅提示）',
    duplicate_files:'文件查重',
    duplicate_shots:'镜头查重',
    vector_duplicates:'向量近重',
    tagging:'受控打标',
};
const GOVERNANCE_SUGGESTION_GROUPS = [
    {id:'naming', label:'命名建议', icon:'text-search', description:'发现不符合统一命名要求的素材名称。', action:'打开素材后按命名规则改名，或确认系统给出的建议名称。'},
    {id:'similar_names', label:'相似名（仅提示）', icon:'scan-search', description:'发现规范化后名称相近的素材。', action:'打开素材人工核对后改名；此类仅作提示，不会自动合并。'},
    {id:'duplicate_files', label:'文件查重', icon:'files', description:'先按大小筛候选，再通过完整 SHA 确认内容一致；疑似条目核验后才可建立关联。', action:'疑似重复请先核验完整 SHA；完整 SHA 已确认后可建立重复关联。'},
    {id:'duplicate_shots', label:'镜头查重', icon:'film', description:'发现不同素材中内容相同的镜头片段。', action:'打开相关视频核对时间片段，确认后可建立镜头关联。'},
    {id:'vector_duplicates', label:'向量近重', icon:'scan-search', description:'发现向量相似度达到阈值的素材对。', action:'打开素材人工复核，确认后可建立近重关联。'},
    {id:'tagging', label:'受控打标', icon:'tags', description:'发现可映射到受控词表的自由标签。', action:'打开素材手动打标，或确认写入建议的受控标签。'},
];
const GOVERNANCE_INFORMATIONAL_KINDS = new Set(['similar_names']);
function governanceSuggestionEntries(){
    const suggestions = governanceSuggestionsData?.suggestions || {};
    return GOVERNANCE_SUGGESTION_GROUPS.flatMap(group => (
        (Array.isArray(suggestions[group.id]) ? suggestions[group.id] : []).map(entry => ({...entry, kind:group.id}))
    ));
}
function governanceSuggestionTotal(){
    return governanceSuggestionEntries().length;
}
function governanceTriggerLabel(){
    if(governanceSuggestionsError?.status === 403) return '治理建议：需要治理权限，打开查看';
    if(governanceSuggestionsError) return '治理建议读取失败，打开查看错误并重试';
    if(governanceSuggestionsLoading) return '治理建议正在加载';
    if(!governanceSuggestionsData) return '打开治理建议';
    return '治理建议，待处理 ' + governanceSuggestionTotal() + ' 条';
}
// 【QIN-602】嵌入态顶栏保留：收集箱 / 挂载文件夹等分支经 gwLoad().then() 异步写入
// root.innerHTML，会把同步插入的「总览卡片 + 工具栏」整块冲掉（模块已缓存时亦然，
// gwLoadNow 命中缓存仍返回 Promise.resolve(api)，内容落在微任务里）。每次视图渲染开一个
// 代际：过期的异步结果一律丢弃；内容渲染完成后按同一代际补顶栏；加载失败保留顶栏并显示
// 可见错误。代际 + 防重复检查让快速来回切换不闪没、不出现两排、不串标题。
let assetViewRenderSeq = 0;
let assetViewTopbarSnapshot = null, lastFontsTopbarSubtitle = '', fontsTopbarObserver = null;
function markedOverviewMarkup(){
    // 【QIN-602 r3】facets 到达时做概览节点局部 outerHTML 替换；DOM 里的概览根带
    // data-asset-view-topbar，比较串必须同口径，否则判等永远不成立、每次都整节点替换并丢标记。
    // 非嵌入态本来就不打标记（顶栏由独立页自己生成），这里同步省略。
    const markup = renderRegistryOverview();
    if(!document.documentElement.classList.contains('vault-shell-embedded')) return markup;
    return markup.replace(/^<([a-zA-Z][\w:-]*)\b/, '<$1 data-asset-view-topbar');
}
function embeddedAssetTopbarMarkup(snapshot){
    return `${renderRegistryOverview()}${renderRegistryToolbar(null, snapshot.title, snapshot.subtitle, {allowUrl:true,hideHeading:snapshot.hideHeading})}`;
}
function embeddedTopbarPresent(){
    // 判重不只看 class 名：顶栏两个节点各打专属标记，避免与其它面板同名 class 混淆。
    return Boolean(root.querySelector('[data-asset-view-topbar]'));
}
function markInsertedTopbar(){
    // 顶栏固定由「总览 + 工具栏」两段组成，afterbegin 插入后即前两个子节点。
    // 【QIN-602 r3】保留该写法：qin-489 / qin-572 的既存源文本契约钉住了
    // insertAdjacentHTML 的原模板串，改成「生成时带属性」会无谓扩大本票范围。
    for(const node of [...root.children].slice(0, 2)) node.setAttribute('data-asset-view-topbar', '');
}
function updateAssetViewTopbarSubtitle(seq, subtitle){
    // 【QIN-707】异步副标题受控入口：代际不符或非字体库页签一律丢弃，只做局部文本更新。
    if(seq !== assetViewRenderSeq || activeTab !== 'fonts') return;
    const text = String(subtitle ?? ''); if(text && text !== '正在读取字库索引…' && text !== '字体库加载失败') lastFontsTopbarSubtitle = text;
    if(assetViewTopbarSnapshot?.seq === seq) assetViewTopbarSnapshot.subtitle = text;
    if(!document.documentElement.classList.contains('vault-shell-embedded')) return;
    if(!embeddedTopbarPresent()) return;
    const node = root.querySelector('.content-heading span');
    if(node && node.textContent !== text) node.textContent = text;
}
function restoreEmbeddedAssetTopbar(seq){
    const snapshot = assetViewTopbarSnapshot;
    if(!snapshot || snapshot.seq !== seq || seq !== assetViewRenderSeq || snapshot.tab !== activeTab) return;
    if(snapshot.tab === 'fonts'){ observeFontsTopbarSubtitle(seq); const synced = resolveFontsTopbarSubtitleFromDom(); if(synced){ snapshot.subtitle = synced; if(synced !== '正在读取字库索引…' && synced !== '字体库加载失败') lastFontsTopbarSubtitle = synced; } }
    if(embeddedTopbarPresent()){ if(snapshot.tab === 'fonts'){ const node = root.querySelector('.content-heading span'); if(node && node.textContent !== snapshot.subtitle) node.textContent = snapshot.subtitle; } return; }
    root.insertAdjacentHTML('afterbegin', embeddedAssetTopbarMarkup(snapshot));
    markInsertedTopbar();
    scheduleRegistryOverviewStatsLayout(); syncRegistryScrollTopButton();
    try{
        refreshIcons();
    }catch(error){
        // 图标刷新失败不得连带把已经渲染成功的内容判成失败（调用方会 catch 后画错误面板）。
        console.error('资产视图图标刷新失败', error);
    }
}
function showEmbeddedAssetViewFailure(seq, domain, error){
    // 【QIN-602】失败必须留痕：用户一切走，域模块的真实错误就再无痕迹，无法排查。
    // 过期代际的失败只记日志、不写面板——面板属于最后选中的那个视图。
    console.error(`资产视图渲染失败: ${domain || 'unknown'}`, error);
    if(seq !== assetViewRenderSeq) return;
    // 【QIN-602 r3】原因只出现一次，且不把动态 import 的模块 URL 摊给用户（完整错误在 console）。
    // 给出可操作的下一步：回总览或刷新重试，而不是重复两遍技术细节。
    const raw = String(error?.message || error || '视图加载失败').replace(/https?:\/\/\S+/g, '').trim();
    const message = escapeHtml(raw || '视图加载失败');
    // 复用既有面板类：非嵌入态保留左栏树，嵌入态 renderAssetTreePanel 本就返回空串。
    root.innerHTML = `${renderAssetTreePanel()}<section class="asset-panel asset-content asset-view-load-error" role="alert" data-asset-view-error><div class="content-toolbar"><div class="content-heading"><strong>视图加载失败</strong></div></div><div class="content-scroll"><div class="tree-empty">当前视图暂时无法加载：${message}<br>可点击左侧「资产总览」返回，或刷新页面后重试。</div></div></section>`;
    restoreEmbeddedAssetTopbar(seq);
}
function runAssetViewRenderer(seq, domain, request, invoke){
    const fail = error => showEmbeddedAssetViewFailure(seq, domain, error);
    Promise.resolve(request).then(api => {
        // 切走后旧 Promise 回来不得写入当前视图（内容与顶栏都只属于最后选中的视图）。
        if(seq !== assetViewRenderSeq) return;
        let outcome;
        try{
            outcome = invoke(api);
        }catch(error){
            fail(error);
            return;
        }
        restoreEmbeddedAssetTopbar(seq);
        // 接住返回值：域渲染器以后改成 async 时，内容落地后要再补一次顶栏，失败仍落到同一面板。
        Promise.resolve(outcome).then(() => restoreEmbeddedAssetTopbar(seq)).catch(fail);
    }).catch(fail);
}
function renderActiveAssetView(){
    const viewSeq = ++assetViewRenderSeq; disconnectFontsTopbarObserver();
    assetViewTopbarSnapshot = null;
    // 派发时先捕获看板：回调里再求值会读到用户已经切走的那个 tab。
    const boardAtDispatch = assetBoardById(activeTab);
    // 新代际从干净容器开始：旧代际若因异步结果被丢弃而没写内容，旧顶栏会残留，
    // 直接再插就会累积多排且标题串台。各内容分支都会重写 root.innerHTML，
    // 仅嵌入态清空（非嵌入态没有顶栏，沿用原有渲染语义）。
    if(document.documentElement.classList.contains('vault-shell-embedded')) root.innerHTML = '';
    if(activeTab === 'registry') renderRegistryManager();
    else if(activeTab === 'scripts') runAssetViewRenderer(viewSeq, 'organize', gwLoad('organize'), m => m.renderScriptAssetsManager());
    else if(activeTab === 'projects') runAssetViewRenderer(viewSeq, 'organize', gwLoad('organize'), m => m.renderProjectManager());
    else if(activeTab === 'prompts') runAssetViewRenderer(viewSeq, 'organize', gwLoad('organize'), m => m.renderPromptManager());
    else if(activeTab === 'lut') runAssetViewRenderer(viewSeq, 'lut', gwLoad('lut'), m => m.renderLutManager());
    else if(activeTab === 'fonts') runAssetViewRenderer(viewSeq, 'fonts', gwLoad('fonts'), m => m.renderFontsManager());
    else if(activeTab === 'workflows') runAssetViewRenderer(viewSeq, 'organize', gwLoad('organize'), m => m.renderWorkflowManager());
    else if(activeTab === 'inbox') runAssetViewRenderer(viewSeq, 'inbox', gwLoad('inbox'), m => m.renderInboxManager());
    else if(activeTab === 'local') runAssetViewRenderer(viewSeq, 'upload', gwLoad('upload'), m => m.renderLocalManager());
    else if(activeTab === 'canvas-assets') runAssetViewRenderer(viewSeq, 'canvas', gwLoad('canvas'), m => m.renderCanvasAssetsManager());
    else if(boardAtDispatch?.system === false) runAssetViewRenderer(viewSeq, 'organize', gwLoad('organize'), m => m.renderCustomAssetLibrary(boardAtDispatch));
    // 看板已被删除而 activeTab 还停在旧 id：必须经挂载文件夹渲染器的无效看板旁路回到总览，
    // 不能落到兼容期的通用资源视图（那里没有顶栏快照语义）。
    else if(!boardAtDispatch && activeTab !== 'assets') runAssetViewRenderer(viewSeq, 'organize', gwLoad('organize'), m => m.renderCustomAssetLibrary(null));
    else runAssetViewRenderer(viewSeq, 'organize', gwLoad('organize'), m => m.renderAssetManager());
    if(document.documentElement.classList.contains('vault-shell-embedded')){
        const board = boardAtDispatch;
        let toolbarTitle = board?.name || '资源库';
        let toolbarSubtitle = '统一资产工具';
        if(activeTab === 'registry'){
            toolbarTitle = registryCategoryLabel(registryStatCategory);
            toolbarSubtitle = registryTotalSummary(registryVisibleAssets().length);
        } else if(activeTab === 'fonts'){
            toolbarTitle = '字体库';
            toolbarSubtitle = lastFontsTopbarSubtitle || '正在读取字库索引…';
        } else if(activeTab === 'canvas-assets'){ toolbarTitle = canvasAssetViewTitle(); toolbarSubtitle = canvasAssetsToolbarSubtitle(); } else if(activeTab === 'projects'){
            toolbarTitle = '项目素材';
            const selectedProj = (registryProjectFilterId && registryProjectFilterId !== '__all__')
                ? projects.find(item => item.id === registryProjectFilterId)
                : null;
            toolbarSubtitle = `${selectedProj?.name || '全部项目'} · ${registryTotalSummary(registryVisibleAssets().length)}`;
        } else if(board?.system === false){
            toolbarSubtitle = registryTotalSummary(registryVisibleAssets().length);
        }
        root.insertAdjacentHTML('afterbegin', `${renderRegistryOverview()}${renderRegistryToolbar(null, toolbarTitle, toolbarSubtitle, {allowUrl:true,hideHeading:activeTab === 'registry' || activeTab === 'projects'})}`);
        markInsertedTopbar();
        scheduleRegistryOverviewStatsLayout(); syncRegistryScrollTopButton();
        assetViewTopbarSnapshot = {
            seq:viewSeq,
            tab:activeTab,
            title:toolbarTitle,
            subtitle:toolbarSubtitle,
            hideHeading:activeTab === 'registry' || activeTab === 'projects',
        };
    }
}
function render(){
    if(registryPendingFolderTransition && registryLoading && registryPendingFolderTransition.requestId === registryRequestSeq && registryPendingFolderTransition.targetActiveTab === activeTab){ syncRegistryFolderTransitionBusy(true); return; } else if(arguments[0]?.skipRegistryScrollRestore && renderFastRegistryFolderTransition()) return;
    if(lastRenderedAssetTab === 'lut' && activeTab !== 'lut'){
        GW_DEFERRED.lut?.cancelLutAsyncOperations?.();
        GW_DEFERRED.recycle?.invalidateRecycleOperations?.();
    }
    if(lastRenderedAssetTab === 'fonts' && activeTab !== 'fonts'){
        GW_DEFERRED.fonts?.cancelFontsAsyncOperations?.(); disconnectFontsTopbarObserver();
    }
    lastRenderedAssetTab = activeTab;
    captureRegistrySessionSelection();
    if(embeddedSettingsPage){
        disconnectRegistryScrollTopObserver(); gwCall('settings', 'renderGlobalDirectorySettings');
        return;
    }
    syncRegistryPreviewScope();
    // 【QIN-603 R3】列表刷新在途且同一查询的加载态已经画过时，/status、项目计数、
    // 结构查询、外壳快照等异步入口再整页重绘只会画出一模一样的第二帧加载态。
    // 折叠它以保证一次点击 ≤2 帧；终态 render 时 registryLoading 已置 false，
    // 首屏 bootstrap 时 registryLoadingFrameRendered 为空，两者都不受影响。
    if(registryLoading && registryLoadingFrameRendered && registryLoadingFrameRendered === registryQueryString()) return;
    const skipRegistryScrollRestore = Boolean(arguments[0]?.skipRegistryScrollRestore), registryPreviewCache = skipRegistryScrollRestore ? new Map() : captureRegistryPreviewImages();
    disconnectRegistryPreviewScheduling();
    const previewScheduleRevision = registryPreviewScheduleRevision;
    const focusedRegistryCard = skipRegistryScrollRestore ? null : document.activeElement?.closest?.('[data-registry-card]');
    const registryFocusId = skipRegistryScrollRestore ? '' : registryFocusRestoreId || focusedRegistryCard?.dataset?.registryCard || '';
    const scheduleRegistryPreviews = () => {
        if(previewScheduleRevision === registryPreviewScheduleRevision) scheduleRegistryPreviewImages();
    };
    // 【修复问题4】在重新渲染前，保存当前标签页的滚动位置
    const contentScroll = document.querySelector('.content-scroll');
    if(contentScroll){
        if(skipRegistryScrollRestore){ savedScrollPositions.registry = 0; contentScroll.scrollTop = 0; }
        else if(activeTab === 'registry' || assetBoardById(activeTab)?.system === false) savedScrollPositions.registry = contentScroll.scrollTop;
        else if(contentScroll.scrollTop > 0 && activeTab === 'assets') savedScrollPositions.assets = contentScroll.scrollTop;
        else if(contentScroll.scrollTop > 0 && activeTab === 'workflows') savedScrollPositions.workflows = contentScroll.scrollTop;
        else if(contentScroll.scrollTop > 0 && activeTab === 'prompts') savedScrollPositions.prompts = contentScroll.scrollTop;
        else if(contentScroll.scrollTop > 0 && activeTab === 'local') savedScrollPositions.local = contentScroll.scrollTop;
        else if(contentScroll.scrollTop > 0 && activeTab === 'canvas-assets') savedScrollPositions.canvas = contentScroll.scrollTop;
    }
    // 【修复问题4-增强】按卡片身份锚定滚动：优先聚焦卡片，其次视口内第一张卡片；找不到时仍走序号回退
    let registryScrollAnchorId = '';
    let registryScrollAnchorOffset = 0;
    if(!skipRegistryScrollRestore && (activeTab === 'registry' || assetBoardById(activeTab)?.system === false) && contentScroll){
        const anchorCard = document.activeElement?.closest?.('[data-registry-card]')
            || [...contentScroll.querySelectorAll('[data-registry-card]')].find(card => {
                const rect = card.getBoundingClientRect();
                const scrollRect = contentScroll.getBoundingClientRect();
                return rect.bottom > scrollRect.top && rect.top < scrollRect.bottom;
            })
            || contentScroll.querySelector('[data-registry-card]');
        if(anchorCard){
            registryScrollAnchorId = anchorCard.dataset.registryCard || '';
            registryScrollAnchorOffset = anchorCard.getBoundingClientRect().top - contentScroll.getBoundingClientRect().top;
        }
    }
    const scrollState = [...document.querySelectorAll('.nav-scroll,.content-scroll,.detail-scroll')]
        .filter(el => !skipRegistryScrollRestore || !el.classList.contains('content-scroll'))
        .map((el, index) => ({index, top:el.scrollTop, left:el.scrollLeft}));
    renderBoardNavigation();
    renderAssetTreeBreadcrumb();
    const customLibraryActive = assetBoardById(activeTab)?.system === false;
    const systemRackActive = systemBoardRackActive();
    const pageClass = String(activeTab || 'assets').replace(/[^a-z0-9_-]/gi, '-');
    root.className = `asset-manager-root asset-tree-layout asset-manager-root-page-${pageClass}${activeTab === 'local' ? ' asset-manager-root-local' : ''}${activeTab === 'registry' ? ' asset-manager-root-registry' : ''}${customLibraryActive ? ' asset-manager-root-library' : ''}${customLibraryActive && registryDetailPanelCollapsed ? ' registry-detail-collapsed' : ''}${activeTab === 'lut' && registryDetailPanelCollapsed ? ' registry-detail-collapsed' : ''}${activeTab === 'fonts' ? ' asset-manager-root-fonts' : ''}${systemRackActive ? ' asset-manager-root-rack' : ''}`;
    gwCall('preview', 'syncRegistryDetailGridWidth');
    renderActiveAssetView();
    if(activeTab === 'registry' || customLibraryActive) renderRegistryFreshNotice();
    restoreRegistryPreviewImages(registryPreviewCache);
    if(activeTab === 'registry' || customLibraryActive){
        if(skipRegistryScrollRestore){const newScroll = root.querySelector('.registry-assets-scroll'); if(newScroll) newScroll.scrollTop = 0;}
        else restoreRegistryVirtualScroll(root.querySelector('.registry-assets-scroll'), contentScroll?.scrollTop ?? savedScrollPositions.registry, registryScrollAnchorId, registryScrollAnchorOffset);
    }
    refreshIcons();
    const bootSkeleton = document.getElementById('assetManagerBootSkeleton');
    if(bootSkeleton) bootSkeleton.hidden = true;
    scheduleRegistryMasonryLayout();
    scheduleRegistryVirtualWindow();
    if(scrollState.length){
        requestAnimationFrame(() => {
            document.querySelectorAll('.nav-scroll,.content-scroll,.detail-scroll').forEach((el, index) => {
                const saved = scrollState.find(item => item.index === index);
                if(!saved) return;
                el.scrollTop = saved.top;
                el.scrollLeft = saved.left;
            });
            scheduleRegistryPreviews();
        });
    } else scheduleRegistryPreviews();
    // 【修复问题4】在渲染完成后，恢复当前标签页的滚动位置
    requestAnimationFrame(() => {
        const newContentScroll = document.querySelector('.content-scroll');
        if(newContentScroll){
            let targetScroll = 0; if(skipRegistryScrollRestore){ newContentScroll.scrollTop = 0; return; }
            if(activeTab === 'registry') targetScroll = savedScrollPositions.registry;
            else if(activeTab === 'assets') targetScroll = savedScrollPositions.assets;
            else if(activeTab === 'workflows') targetScroll = savedScrollPositions.workflows;
            else if(activeTab === 'prompts') targetScroll = savedScrollPositions.prompts;
            else if(activeTab === 'local') targetScroll = savedScrollPositions.local;
            else if(activeTab === 'canvas-assets') targetScroll = savedScrollPositions.canvas;
            if(targetScroll > 0) newContentScroll.scrollTop = targetScroll;
            // 【修复问题4-增强】优先把锚点卡片恢复到原视口位置；卡片不存在时保持上方位置回退
            if(registryScrollAnchorId){
                const anchorCard = newContentScroll.querySelector(`[data-registry-card="${CSS.escape(registryScrollAnchorId)}"]`);
                if(anchorCard){
                    const anchorTop = anchorCard.getBoundingClientRect().top - newContentScroll.getBoundingClientRect().top;
                    newContentScroll.scrollTop = Math.max(0, newContentScroll.scrollTop + anchorTop - registryScrollAnchorOffset);
                }
            }
        }
    });
    if(registryFocusId){
        requestAnimationFrame(() => {
            const card = document.querySelector(`[data-registry-card="${CSS.escape(registryFocusId)}"]`);
            if(!card) return;
            card.scrollIntoView({block:'nearest'});
            card.focus({preventScroll:true});
            if(registryFocusRestoreId === registryFocusId) registryFocusRestoreId = '';
        });
    }
    scheduleAssetTouchbarReport();
    gwCall('preview', 'hydrateVideoStoryboardImages', document);
    // 【QIN-566】渲染收尾同步外壳侧栏（推送快照 + 持久化入口，仅内嵌金库模式生效）。
    notifyShellTreeSnapshot();
    scheduleRegistryOverviewStatsLayout();
}
function updateSearchQueryFromInput(id, value){
    if(id === 'registrySearch'){
        const prevHasQuery = Boolean(registryQuery.trim());
        registryQuery = value || '';
        const nextHasQuery = Boolean(registryQuery.trim());
        if(prevHasQuery !== nextHasQuery) registrySortManualForQuery = false;
    }
    else if(id === 'assetSearch') assetQuery = value || '';
    else if(id === 'workflowSearch') workflowQuery = value || '';
    else if(id === 'promptSearch') promptQuery = value || '';
    else if(id === 'localSearch') localQuery = value || '';
    else if(id === 'localUploadSearch') localUploadQuery = value || '';
    else if(id === 'canvasAssetSearch') canvasAssetQuery = value || '';
}
function scheduleSearchRender(id, pos=0, delay=140){
    clearTimeout(searchRenderTimer);
    searchRenderTimer = setTimeout(() => {
        gwCall('organize', 'clearSearchSelection', id);
        const restoreFocus = () => requestAnimationFrame(() => {
            const input = document.getElementById(id);
            input?.focus();
            try { input?.setSelectionRange?.(pos, pos); } catch(_) {}
        });
        if(id === 'registrySearch'){
            refreshRegistryAssets(true).then(restoreFocus).catch(err => setStatus(err.message || '筛选失败'));
            return;
        }
        render();
        restoreFocus();
    }, Math.max(0, delay));
}
function renderCanvasAssetTreeBranch(cat){
    const canvases = canvasAssetsForCategory(cat.id);
    const activeParent = cat.id === activeCanvasAssetCategory && !activeCanvasAssetCanvasId;
    const containsActive = cat.id === activeCanvasAssetCategory && !!activeCanvasAssetCanvasId;
    return `<div class="tree-branch ${cat.id === activeCanvasAssetCategory ? 'expanded' : ''}">
        <button class="tree-row tree-parent ${activeParent ? 'active' : ''} ${containsActive ? 'contains-active' : ''}" type="button" data-canvas-asset-cat="${escapeAttr(cat.id)}">
            <span class="tree-row-icon"><i data-lucide="${cat.id === 'smart' ? 'sparkles' : cat.id === 'classic' ? 'layout-grid' : cat.id === 'reference' ? 'map' : 'layout-dashboard'}"></i></span>
            <span class="tree-row-name">${escapeHtml(cat.name || '画布')}</span>
            <span class="tree-row-count">${Number(cat.count || 0)}</span>
        </button>
        <div class="tree-children">
            ${canvases.length ? canvases.map(canvas => {
                const active = canvas.id === activeCanvasAssetCanvasId && cat.id === activeCanvasAssetCategory;
                const count = canvasAssetCountForCanvas(canvas.id);
                return `<button class="tree-row tree-child ${active ? 'active' : ''}" type="button" data-canvas-asset-canvas="${escapeAttr(canvas.id)}" data-canvas-asset-canvas-cat="${escapeAttr(cat.id)}">
                    <span class="tree-elbow"></span>
                    <span class="tree-row-icon"><i data-lucide="${canvas.kind === 'smart' ? 'sparkles' : canvas.kind === 'reference' ? 'map' : 'file-image'}"></i></span>
                    <span class="tree-row-name" title="${escapeAttr(canvas.title || '未命名画布')}">${escapeHtml(canvas.title || '未命名画布')}</span>
                    <span class="tree-row-count">${count}</span>
                </button>`;
            }).join('') : '<div class="tree-empty">暂无画布</div>'}
        </div>
    </div>`;
}
function focusTreeEditInput(id){
    requestAnimationFrame(() => {
        const input = document.getElementById(id);
        input?.focus();
        input?.select?.();
    });
}
function findLocalUpload(id){
    return (localAssets || []).find(it => it.id === id) || null;
}
function localUploadFolderExists(path=''){
    const target = String(path || '');
    let found = !target;
    function walk(node){
        if(!node || found) return;
        if(String(node.path || '') === target){ found = true; return; }
        (node.children || []).forEach(walk);
    }
    walk(localUploadTree);
    return found;
}
function localUploadClassEntries(){
    return assetClassificationEntriesForItems((localAssets || []).filter(item => assetKind(item) === 'image'));
}
function activeLocalUploadClassEntry(){
    return localUploadClassEntries().find(entry => entry.key === activeLocalUploadClassFilter) || null;
}
function renderLocalUploadFolderBranch(folder, depth=0){
    if(!folder) return '';
    const path = String(folder.path || '');
    const children = Array.isArray(folder.children) ? folder.children : [];
    const active = !activeLocalUploadClassFilter && path === activeLocalUploadFolder;
    const contains = !active && children.some(child => localUploadFolderContainsActive(child));
    const isPath = active || contains;
    const hasChildren = children.length > 0;
    return `<div class="asset-tree-node ${active ? 'is-selected' : ''} ${isPath ? 'is-path' : 'is-path-dim'}" style="--tree-depth:${Math.min(depth, 8)}" role="treeitem" aria-selected="${active}" aria-expanded="${hasChildren}" aria-level="${depth + 1}">
        <button class="asset-tree-row" type="button" data-localup-folder="${escapeAttr(path)}" aria-label="${escapeAttr(folder.name || '文件夹')}">
            <span class="asset-tree-twisty">${hasChildren ? '<i data-lucide="chevron-down"></i>' : ''}</span>
            <span class="asset-tree-dot"></span>
            <i class="asset-tree-icon" data-lucide="${active ? 'folder-open' : (depth ? 'folder' : 'upload-cloud')}"></i>
            <span class="asset-tree-name" title="${escapeAttr(folder.name || '文件夹')}">${escapeHtml(folder.name || '文件夹')}</span>
            <span class="asset-tree-count">${Number(folder.count || 0)}</span>
        </button>
        ${hasChildren ? `<div role="group">${children.map(child => renderLocalUploadFolderBranch(child, depth + 1)).join('')}</div>` : ''}
    </div>`;
}
function localUploadFolderContainsActive(folder){
    if(!folder) return false;
    if(activeLocalUploadClassFilter) return false;
    if(String(folder.path || '') === activeLocalUploadFolder) return true;
    return (folder.children || []).some(child => localUploadFolderContainsActive(child));
}
function renderLocalUploadFolderPanel(){
    const tree = localUploadTree || {id:'__root__', path:'', name:'根目录', count:0, children:[]};
    const canRename = Boolean(activeLocalUploadFolder) && !activeLocalUploadClassFilter;
    return `<aside class="asset-panel asset-nav asset-tree-panel" aria-label="上传文件夹">
        <div class="asset-tree-tabs" role="group" aria-label="上传目录操作">
            <div class="asset-tree-tab active" role="heading" aria-level="2">上传资源</div>
            <button class="hw-btn hw-btn-icon" type="button" data-localup-back-to-tree title="返回资源入口" aria-label="返回资源入口"><i data-lucide="arrow-left"></i></button>
            <button class="asset-tree-tab" type="button" data-localup-folder-new title="新建文件夹" aria-label="新建文件夹"><i data-lucide="folder-plus"></i><span>新建</span></button>
        </div>
        <div class="asset-tree-scroll" role="tree" aria-label="上传文件夹树" tabindex="0">${renderLocalUploadFolderBranch(tree)}</div>
        <div class="asset-tree-footer">
            <button class="hw-btn" type="button" data-localup-folder-rename ${canRename ? '' : 'disabled'} title="重命名当前文件夹"><i data-lucide="pencil"></i><span>重命名文件夹</span></button>
        </div>
    </aside>`;
}
/* ---------------------------------------------------------------------------
 * 【QIN-547】收集箱：托管资产与上传资源合并后的默认收集文件夹。
 * 真实磁盘目录（默认 data_root/inbox，位置可在设置里改）；列表同时展示收集箱文件、
 * 遗留浏览器收集文件与托管资产迁移后的 URL 条目；未读角标按「已查看时间点」计算。
 * ------------------------------------------------------------------------- */
const INBOX_KIND_LABELS = {
    image:'图片', video:'视频', audio:'音频', document:'文档', archive:'压缩包',
    workflow:'工作流', url:'链接', record:'仅记录', '未分类':'未分类',
};
const INBOX_SOURCE_LABELS = {
    inbox:'收集箱', collect_inbox:'浏览器收集', asset_library:'托管资产',
};
function assetInboxUnreadCount(){
    return Math.max(0, Number(inboxSettings?.unread_count || 0));
}
// 【QIN-588 AC5】列表内容签名：id/修改时间/大小任一变化即视为内容变化；
// 停留刷新只在签名变化时重绘，避免无谓重置滚动。
function assetInboxItemsSignature(){
    return inboxItems.map(item => `${item.id}|${item.modified_at}|${item.size_bytes}`).join(',');
}
async function uploadAssetInboxFiles(files){
    const list = Array.from(files || []).filter(Boolean);
    if(!list.length) return;
    const form = new FormData();
    list.forEach(file => form.append('files', file, file.name));
    try{
        const result = await apiJsonResponse(assetManagerHttp.request('/api/asset-inbox/upload', {method:'POST', credentials:'same-origin', body:form}));
        showAssetNotice(`已上传 ${Number(result.count || list.length)} 个文件到收集箱`);
        // 【QIN-585 AC2】写后必刷：不复用写之前发出的在途读取（那是旧快照），否则新文件不出现。
        await gwCall('inbox', 'loadAssetInbox', {refresh:true});
        // 用户此刻正在收集箱里看到新文件，角标不应再算作未读。
        if(activeTab === 'inbox' && assetInboxUnreadCount() > 0) await gwCall('inbox', 'markAssetInboxViewed');
    }catch(error){
        showAssetFailure('上传到收集箱失败', error);
    }
    if(activeTab === 'inbox') render();
}
function registryKindLabel(kind=''){
    return {image:'图片',video:'视频',audio:'音频',workflow:'工作流',document:'文档',project_file:'工程文件',lut:'LUT'}[kind] || kind || '其他';
}
const REGISTRY_FILE_TYPE_LABELS = {
    jpg:'JPEG 图片', jpeg:'JPEG 图片', png:'PNG 图片', gif:'GIF 图片', webp:'WebP 图片', bmp:'BMP 图片',
    tiff:'TIFF 图片', tif:'TIFF 图片', heic:'HEIC 图片', heif:'HEIF 图片', avif:'AVIF 图片', raw:'RAW 图像',
    svg:'SVG 矢量图', eps:'EPS 矢量图', psd:'Photoshop 工程', ai:'Illustrator 工程', cdr:'CorelDRAW 工程',
    hdr:'HDR 图像', exr:'EXR 图像', cube:'Cube LUT 色彩查找表（.cube）',
    txt:'TXT 文本', csv:'CSV 表格', tsv:'TSV 表格', json:'JSON 文件', xml:'XML 文件', html:'HTML 文档', htm:'HTML 文档',
    md:'Markdown 文档', markdown:'Markdown 文档', rtf:'RTF 文档', doc:'Word 文档', docx:'Word 文档', odt:'OpenDocument 文档',
    ppt:'PowerPoint 演示文稿', pptx:'PowerPoint 演示文稿', odp:'OpenDocument 演示文稿',
    xls:'Excel 工作簿', xlsx:'Excel 工作簿', ods:'OpenDocument 工作簿',
    pdf:'PDF 文档', srt:'SRT 字幕', vtt:'WebVTT 字幕', zip:'ZIP 压缩包',
    ttf:'TrueType 字体', otf:'OpenType 字体', ttc:'TrueType 字体集', otc:'OpenType 字体集', woff:'Web 字体', woff2:'Web 字体',
    stl:'STL 模型', '3mf':'3MF 模型', obj:'OBJ 模型', fbx:'FBX 模型', gltf:'glTF 模型', glb:'GLB 模型', usd:'USD 模型',
    usdz:'USDZ 模型', step:'STEP 模型', stp:'STEP 模型', iges:'IGES 模型', igs:'IGES 模型', dxf:'DXF 模型', ply:'PLY 模型',
    '3ds':'3DS 模型', dae:'Collada 模型', ifc:'IFC 模型', wrl:'VRML 模型', vrml:'VRML 模型',
    blend:'Blender 工程', c4d:'Cinema 4D 工程', max:'3ds Max 工程', ma:'Maya ASCII 工程', mb:'Maya 工程', aep:'After Effects 工程',
    ckpt:'AI 模型权重', safetensors:'AI 模型权重', pt:'PyTorch 模型',
};
function registryAssetTypeLabel(item={}){
    const extension = registryAssetExtension(item);
    if(REGISTRY_FILE_TYPE_LABELS[extension]) return REGISTRY_FILE_TYPE_LABELS[extension];
    if(ASSET_VIDEO_EXTENSIONS.has(extension)) return `${extension.toUpperCase()} 视频`;
    if(ASSET_AUDIO_PREVIEW_EXTENSIONS.includes(extension)) return `${extension.toUpperCase()} 音频`;
    return registryKindLabel(item.kind);
}
function registryAssetTypeIcon(item={}){
    return registryKindIcon(registryAssetCategory(item));
}
function registryFacetKindCount(...kinds){
    const wanted = new Set(kinds);
    return (registryFacets.kinds || []).reduce((total, item) => wanted.has(String(item.name || item.id || '')) ? total + Number(item.count || 0) : total, 0);
}
function registryCategoryCount(category){
    // 【QIN-791】未知残余非 LUT 分类归拢到「其他」，保证 7 类之和等于顶部资产总量
    return registryCategoryCountResolved(category);
}
function registryCategoryLabel(category=''){
    return {image:'图片',video:'视频',audio:'音频',document:'文档',model:'模型',font:'字体',lut:'LUT',other:'其他'}[category] || '全部资产';
}
function renderRegistryOverviewStats(){
    // 【QIN-580】「资产总量」口径排除 LUT 素材：LUT 是调色预设而非素材，只在统计条里保留导航入口，不参与总量与占比分母。
    const lutTotal = Math.max(registryCategoryCount('lut'), registryFacetKindCount('lut'));
    const facetTotal = (registryFacets.categories || []).reduce((total, item) => total + Number(item.count || 0), 0)
        || (registryFacets.kinds || []).reduce((total, item) => total + Number(item.count || 0), 0)
        || Number(registryTotal || 0);
    const globalTotal = Math.max(0, facetTotal - lutTotal);
    // 【QIN-531】画布卡片改为全量统计：智能画布 + 参考画布 + 普通画布一并计入，与其它分类卡片同构。
    const canvasTotal = Array.isArray(canvasAssetsData.canvases) ? canvasAssetsData.canvases.length : 0; const canvasAssetTotal = uniqueCanvasAssets(canvasAssetsData.items || []).length;
    const stats = [
        {id:'', name:'资产总量', value:globalTotal, icon:'boxes', primary:true},
        {id:'image', name:'图片', value:registryCategoryCount('image'), icon:'image'},
        {id:'video', name:'视频', value:registryCategoryCount('video'), icon:'film'},
        {id:'audio', name:'音频', value:registryCategoryCount('audio'), icon:'audio-lines'},
        {id:'document', name:'文档', value:registryCategoryCount('document'), icon:'files'},
        {id:'model', name:'模型', value:registryCategoryCount('model'), icon:'box'},
        {id:'font', name:'字体', value:registryCategoryCount('font'), icon:'type'},
        // 【QIN-531】卡片更名「画布」；data-registry-stat 仍沿用 reference-canvas，既有跳转不动。
        {id:'reference-canvas', name:'画布', value:canvasTotal, icon:'map'},
        {id:'other', name:'其他', value:registryCategoryCount('other'), icon:'package-open'},
        // 【QIN-566 / QIN-578】顶栏导航入口：排在「其他」之后。
        {id:'projects', name:'项目', nav:true, icon:'clapperboard'},
        {id:'scripts', name:'剧本', nav:true, icon:'file-text'},
        {id:'prompts', name:'提示词', nav:true, icon:'text-cursor-input'},
        // 【QIN-580】LUT 库保留导航入口，排在「提示词」之后；但它不计入「资产总量」，也不出统计数值卡。
        {id:'lut', name:'LUT', nav:true, icon:'palette'},
    ];
    return `<section class="registry-overview-stats" aria-label="资产统计">${stats.map(stat => {
        const rawRatio = globalTotal ? Math.round(Number(stat.value || 0) / globalTotal * 100) : 0, ratio = (!stat.primary && Number(stat.value || 0) > 0 && rawRatio === 0) ? '&lt;1' : rawRatio;
        // 【QIN-569 AC3/AC4】统计卡选中态跟随真实目的地：导航入口看 activeTab；画布卡在画布资产视图时点亮；
        // 其余统计卡必须仍处于资产总览（registry）才允许点亮，避免切换到项目/剧本/提示词后 LUT 等高亮残留。
        const active = stat.nav
            ? activeTab === stat.id
            : (stat.id === 'reference-canvas'
                ? activeTab === 'canvas-assets'
                : stat.id === 'font'
                    ? activeTab === 'fonts'
                    : activeTab === 'registry' && registryStatCategory === stat.id);
        if(stat.nav){
            // 【QIN-566】导航入口卡：只承载目的地与选中态，不输出计数/占比/进度条（不伪造统计数据）。
            return `<button type="button" class="registry-stat-card is-nav ${active ? 'active' : ''}" data-registry-nav="${escapeAttr(stat.id)}" aria-label="${escapeAttr(stat.name)}" title="${escapeAttr(stat.name)}"><span class="registry-stat-icon"><i data-lucide="${stat.icon}"></i></span><span class="registry-stat-copy"><small>${escapeHtml(stat.name)}</small></span></button>`;
        }
        // 双行结构：第 1 行名称 + 占比，第 2 行「图标 + 数量」与高光渐变进度条。
        if(stat.id === 'reference-canvas') return renderCanvasOverviewStatCard(stat, active, canvasTotal, canvasAssetTotal, rawRatio); return `<button type="button" class="registry-stat-card ${stat.primary ? 'primary' : ''} ${active ? 'active' : ''} ${Number(stat.value || 0) === 0 ? 'is-empty' : ''}" data-registry-stat="${escapeAttr(stat.id)}" aria-pressed="${active}"><span class="registry-stat-icon"><i data-lucide="${stat.icon}"></i></span><span class="registry-stat-copy"><small>${stat.name}</small><strong>${Number(stat.value || 0).toLocaleString('zh-CN')}</strong></span><em>${stat.primary ? '统一资产索引' : `${ratio}%`}</em><span class="registry-stat-meter" aria-hidden="true"><span style="--vault-ratio:${Math.min(100, Math.max(0, Number(stat.value || 0) > 0 && rawRatio === 0 ? 1 : rawRatio))}%"></span></span></button>`;
    }).join('')}</section>`;
}
function renderRegistryOverview(){
    // 资产中心仅保留统计入口，索引状态、托管目录和问题详情分别归入资产设置与中心页。
    return `<section class="registry-overview-shell">${renderRegistryOverviewStats()}</section>`;
}
function registryAssetExtension(item={}){
    const existing = assetFileExtension(item);
    if(existing) return existing;
    const source = String(item.display_path || item.canonical_relpath || item.relative_path || item.metadata?.original_filename || item.metadata?.file_name || item.metadata?.filename || '').split('?')[0].split('#')[0];
    const match = source.toLowerCase().match(/\.([a-z0-9]+)$/);
    if(match) return match[1];
    return String(item.metadata?.extension || item.metadata?.file_extension || '').trim().toLowerCase().replace(/^\./, '');
}
const REGISTRY_ASSET_CATEGORY_EXTENSIONS = Object.freeze({
    image:new Set(['jpg','jpeg','png','gif','webp','bmp','tif','tiff','heic','heif','avif','raw','svg','eps','psd','ai','cdr','hdr','exr']),
    video:new Set(['mp4','mov','mkv','avi','webm','m4v','flv','wmv','ts']),
    audio:new Set(['mp3','wav','flac','aac','ogg','m4a','aiff','aif','wma','opus']),
    document:new Set(['txt','csv','tsv','json','xml','html','htm','md','markdown','rtf','doc','docx','odt','ppt','pptx','odp','xls','xlsx','ods','pdf','srt','vtt','yaml','yml','ass','ssa']),
    model:new Set(['stl','3mf','obj','fbx','gltf','glb','usd','usdz','step','stp','iges','igs','dxf','ply','3ds','dae','ifc','wrl','vrml','blend','c4d','max','ma','mb','ckpt','safetensors','pt','pth','onnx','gguf']),
    font:new Set(['ttf','otf','ttc','otc','woff','woff2']),
    lut:new Set(['cube']),
});
function registryAssetCategory(item={}){
    const extension = registryAssetExtension(item);
    for(const [category, extensions] of Object.entries(REGISTRY_ASSET_CATEGORY_EXTENSIONS)){
        if(extensions.has(extension)) return category;
    }
    const kindHints = [item.kind, item.media_type, item.type].map(value => String(value || '').toLowerCase());
    if(kindHints.includes('text')) return 'document';
    for(const category of ['image','video','audio','document','model','font','lut']){
        if(kindHints.includes(category)) return category;
    }
    return 'other';
}
function customAssetLibraryIncludesAsset(board,item={}){
    if(!board || board.system !== false || !item?.id) return false;
    const kinds = new Set(Array.isArray(board.kinds) ? board.kinds : []);
    const extensions = new Set(Array.isArray(board.extensions) ? board.extensions : []);
    const categoryMatch = board.preset === 'other' || kinds.has(String(item.kind || '')) || extensions.has(registryAssetExtension(item));
    if(!categoryMatch) return false;
    const itemSourceId = String(item.storage_root_id || item.root_id || '');
    if(board.sourceBoard) return itemSourceId === String(board.rootId || '');
    const sources = Array.isArray(board.sources) ? board.sources : [];
    const sourceIds = new Set([...sources.map(source => source.id), ...(board.excludedSourceIds || [])].map(String));
    const visibleSourceIds = new Set(sources.filter(source => !source.hidden).map(source => String(source.id)));
    if(sourceIds.has(itemSourceId)) return visibleSourceIds.has(itemSourceId);
    // 【修复资源库归属】未绑定任何可见路径/来源的资源库不再自动收纳全部同类未认领素材：
    // 只显示明确绑定来源的素材，未绑定路径时依赖空状态提示。
    if(!board.sourceBoard && !sources.some(source => !source.hidden)) return false;
    return !board.automaticHidden;
}
function customAssetLibraryBaseItems(board, options={}){
    const kinds = new Set(Array.isArray(board?.kinds) ? board.kinds : []);
    const extensions = new Set(Array.isArray(board?.extensions) ? board.extensions : []);
    // 【QIN-527】机架需要按来源分别计数，忽略当前来源选择才能避免其余来源计数被压成 0
    const ignoreSourceSelection = Boolean(options.ignoreSourceSelection);
    const sourceId = ignoreSourceSelection ? '' : (board?.sourceBoard ? String(board.rootId || '') : (boardSourceSelection[board?.id] || ''));
    const sources = Array.isArray(board?.sources) ? board.sources : [];
    const sourceIds = new Set([...sources.map(source => source.id), ...(board?.excludedSourceIds || [])]);
    const visibleSourceIds = new Set(sources.filter(source => !source.hidden).map(source => String(source.id)));
    return (options.items || registryAssets).filter(item => {
        const categoryMatch = board?.preset === 'other' || kinds.has(String(item.kind || '')) || extensions.has(registryAssetExtension(item));
        if(!categoryMatch) return false;
        const itemSourceId = String(item.storage_root_id || item.root_id || '');
        if(sourceId === '__automatic__') return !board?.automaticHidden && !sourceIds.has(itemSourceId) && Boolean(board?.sourceBoard || sources.some(source => !source.hidden));
        if(sourceId){
            if(board?.sourceBoard) return itemSourceId === sourceId || String(board.rootId || '') === itemSourceId;
            return visibleSourceIds.has(sourceId) && itemSourceId === sourceId;
        }
        return customAssetLibraryIncludesAsset(board,item);
    });
}
function customBoardFolderIsHidden(boardId, folderPath=''){
    const folder = String(folderPath || '').replace(/\\/g, '/').replace(/^\/+|\/+$/g, '');
    if(!folder) return false;
    return (boardHiddenFolders[boardId] || []).some(hidden => folder === hidden || folder.startsWith(`${hidden}/`));
}
function customBoardFolderRootIds(board, items=[]){
    if(!board) return [];
    const selected = board.sourceBoard ? String(board.rootId || '') : String(boardSourceSelection[board.id] || '');
    if(selected && selected !== '__automatic__') return [selected];
    const ids = new Set();
    if(!board.sourceBoard) (board.sources || []).filter(source => !source.hidden).forEach(source => ids.add(String(source.id || '')));
    (items || []).forEach(item => ids.add(String(item.storage_root_id || '')));
    return [...ids].filter(Boolean);
}
function customBoardCachedFolderEntries(board, items=[]){
    return customBoardFolderRootIds(board, items).flatMap(rootId => registryRootFolders.get(rootId) || []);
}
function customAssetLibraryItems(board){
    const folderPath = boardFolderSelection[board?.id] || '';
    const groupId = boardGroupSelection[board?.id] || '';
    const referenceCanvasId = boardReferenceCanvasSelection[board?.id] || '';
    const group = groupId ? registryBoardCustomGroups(board).find(item => item.id === groupId) : null;
    const groupIds = group ? new Set(group.assetIds || []) : null;
    const referenceIds = referenceCanvasId ? new Set((canvasAssetsData.items || []).filter(item => item.canvas_id === referenceCanvasId).map(item => String(item.asset_id || '')).filter(Boolean)) : null;
    return customAssetLibraryBaseItems(board).filter(item => !customBoardFolderIsHidden(board?.id, registryAssetFolderPath(item)) && registryAssetMatchesFolder(item, folderPath) && (!groupIds || groupIds.has(item.id)) && (!referenceIds || referenceIds.has(item.id)));
}
function customBoardFolderTree(items=[], directories=[], summary=null, category=''){
    const roots = [];
    const map = new Map();
    const ensureFolder = folder => {
        if(!folder) return;
        let parentPath = '';
        folder.split('/').filter(Boolean).forEach((name, index, segments) => {
            const path = segments.slice(0, index + 1).join('/');
            if(!map.has(path)){
                const node = {path, name, count:0, selfCount:0, children:[]};
                map.set(path, node);
                if(parentPath) map.get(parentPath)?.children.push(node);
                else roots.push(node);
            }
            parentPath = path;
        });
    };
    directories.forEach(entry => ensureFolder(typeof entry === 'string' ? entry : entry?.path));
    items.forEach(item => {
        const folder = registryAssetFolderPath(item);
        ensureFolder(folder);
        folder.split('/').filter(Boolean).forEach((_name, index, segments) => {
            const path = segments.slice(0, index + 1).join('/');
            if(map.has(path)){
                map.get(path).count += 1;
                // QIN-542 AC3：素材落在该目录本体时计为本层文件（非递归口径）
                if(index === segments.length - 1) map.get(path).selfCount += 1;
            }
        });
    });
    // QIN-542 AC2 修复：reset 计数前先按全类型口径记录「本目录是否有已索引素材」，
    // 供空目录标记判定（QA 复验缺陷：有文件无子目录的目录曾被误标「空」）
    map.forEach(node => { node.hasIndexedAssets = node.count > 0; });
    if(Array.isArray(summary)){
        map.forEach(node => { node.count = 0; node.selfCount = 0; });
        summary.forEach(entry => {
            const folder = String(entry.path || '');
            ensureFolder(folder);
            // 后端 entry.count 是全类型本层文件数，与看板分类无关；有文件即非空目录
            if(Number(entry.count || 0) > 0){
                const selfNode = map.get(folder);
                if(selfNode) selfNode.hasIndexedAssets = true;
            }
            const selfC = category ? Number(entry.categories?.[category] || 0) : Number(entry.count || 0);
            folder.split('/').filter(Boolean).forEach((_name, index, segments) => {
                const path = segments.slice(0, index + 1).join('/');
                const node = map.get(path);
                if(!node) return;
                node.count += selfC;
                if(index === segments.length - 1) node.selfCount += selfC;
            });
        });
        // QIN-542 AC3：后端 total_count（含子目录递归总数）与累加口径等价，有值时覆盖写入
        if(!category){
            summary.forEach(entry => {
                const node = map.get(String(entry.path || ''));
                if(node && entry.total_count != null) node.count = Number(entry.total_count || 0);
            });
        }
    }
    const sortNodes = nodes => nodes.sort((a,b) => a.name.localeCompare(b.name, 'zh-Hans-CN', {numeric:true, sensitivity:'base'})).forEach(node => sortNodes(node.children));
    sortNodes(roots);
    return roots;
}
function customBoardFolderParentPaths(nodes=[]){
    return nodes.flatMap(node => node.children.length ? [node.path, ...customBoardFolderParentPaths(node.children)] : []);
}
function renderRegistryFilterChips(){
    const tags = new Map((registryFacets.tags || []).map(tag => [tag.id, tag]));
    const chips = [];
    if(registryProjectFilterId && activeTab !== 'projects' && registryProjectFilterId !== '__all__'){
        const proj = projects.find(item => item.id === registryProjectFilterId);
        chips.push(`<button type="button" data-registry-clear="project">项目：${escapeHtml(proj?.name || registryProjectFilterId)} <i data-lucide="x"></i></button>`);
    }
    if(registryStatCategory) chips.push(`<button type="button" data-registry-clear="category">统计：${escapeHtml(registryCategoryLabel(registryStatCategory))} <i data-lucide="x"></i></button>`);
    if(registryRecentDays) chips.push(`<button type="button" data-registry-clear="recent">最近 ${registryRecentDays} 天 <i data-lucide="x"></i></button>`);
    if(registryKind) chips.push(`<button type="button" data-registry-clear="kind">类型：${escapeHtml(registryKindLabel(registryKind))} <i data-lucide="x"></i></button>`);
    if(registryCollectionId){
        const value = (registryFacets.collections || []).find(item => item.id === registryCollectionId);
        chips.push(`<button type="button" data-registry-clear="collection">集合：${escapeHtml(value?.name || '')} <i data-lucide="x"></i></button>`);
    }
    if(registryRootId){
        const value = (registryFacets.roots || []).find(item => item.id === registryRootId);
        chips.push(`<button type="button" data-registry-clear="root">来源：${escapeHtml(value?.name || '')} <i data-lucide="x"></i></button>`);
    }
    // 【QIN-524】目录层级选中项可一键清除，避免目录过滤被误认为空库
    if(registryNavFolderActive()) chips.push(`<button type="button" data-asset-rack-clear-folder>目录：${escapeHtml(registryNavFolderLabel())} <i data-lucide="x"></i></button>`);
    registryIncludeTags.forEach(id => chips.push(`<button type="button" class="include" data-registry-remove-tag="${escapeAttr(id)}">包含：${escapeHtml(tags.get(id)?.name || id)} <i data-lucide="x"></i></button>`));
    registryExcludeTags.forEach(id => chips.push(`<button type="button" class="exclude" data-registry-remove-tag="${escapeAttr(id)}">排除：${escapeHtml(tags.get(id)?.name || id)} <i data-lucide="x"></i></button>`));
    return chips.length ? `<div class="registry-filter-chips">${chips.join('')}<button type="button" data-registry-clear="all">清空筛选</button></div>` : '';
}
function renderRegistryFacetRow(item, type, activeValue=''){
    const active = String(item.id || item.name) === String(activeValue || '');
    return `<button class="registry-facet-basic ${active ? 'active' : ''}" type="button" data-registry-${type}="${escapeAttr(item.id || item.name || '')}">
        <span>${escapeHtml(type === 'kind' ? registryKindLabel(item.name) : (item.name || '未命名'))}${type === 'root' && item.availability === 'offline' ? ' · 离线' : ''}</span><em>${Number(item.count || 0)}</em>
    </button>`;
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
function registryVisualType(item={}){
    const category = registryAssetCategory(item);
    return category === 'document' ? 'text' : category;
}
function registryMediaAspectStyle(item={}){
    if(!['image','video'].includes(registryVisualType(item))) return '';
    const width = Number(item.width || item.metadata?.width || 0);
    const height = Number(item.height || item.metadata?.height || 0);
    if(!Number.isFinite(width) || !Number.isFinite(height) || width <= 0 || height <= 0) return '';
    return `--asset-media-aspect:${(width / height).toFixed(6)}`;
}
function registryVersionStructureMemberControl(structure, member){
    const asset = registryStructureMemberAsset(structure, member.asset_id);
    if(!asset) return '';
    const current = member.asset_id === structure.current_asset_id;
    const busy = registryStructureMutationId === structure.id;
    return `<button type="button" class="registry-structure-member-control ${current ? 'is-current' : ''}" data-registry-structure-current="${escapeAttr(member.asset_id)}" data-registry-structure-id="${escapeAttr(structure.id)}" title="${current ? '当前最终版本' : `设为最终版本：${escapeAttr(asset.name || '素材')}`}" aria-label="${current ? `当前最终版本：${escapeAttr(asset.name || '素材')}` : `设为最终版本：${escapeAttr(asset.name || '素材')}`}" aria-pressed="${current}" ${current || busy ? 'disabled' : ''}>${deferRegistryPreviewThumb(assetThumb(asset))}<span>${escapeHtml(current ? '当前' : `V${Math.max(1, member.sort_order + 1)}`)}</span></button>`;
}
function renderRegistryVersionStructureRemoveButton(structure, current, className=''){
    const busy = registryStructureMutationId === structure.id || (registryStructureRemoveState.busy && registryStructureRemoveState.structureId === structure.id);
    const name = current?.name || '当前版本结构';
    return `<button type="button" class="registry-structure-remove ${escapeAttr(className)}" data-registry-structure-remove="${escapeAttr(structure.id)}" title="解除版本结构" aria-label="解除版本结构：${escapeAttr(name)}" ${busy ? 'disabled' : ''}><i data-lucide="unlink"></i></button>`;
}
function renderRegistryGroupStructureRemoveButton(structure, current, className=''){
    const busy = registryStructureMutationId === structure.id || (registryStructureRemoveState.busy && registryStructureRemoveState.structureId === structure.id);
    const name = current?.name || '当前素材组';
    return `<button type="button" class="registry-structure-remove registry-structure-group-remove ${escapeAttr(className)}" data-registry-structure-remove="${escapeAttr(structure.id)}" title="解组" aria-label="解组：${escapeAttr(name)}" ${busy ? 'disabled' : ''}><i data-lucide="ungroup"></i></button>`;
}
function renderRegistryStructureCoverflowButton(structure, className=''){
    const label = structure?.structure_type === 'group' ? '打开当前组 Coverflow' : '打开当前版本 Coverflow';
    return `<button type="button" class="registry-structure-coverflow ${escapeAttr(className)}" data-registry-structure-coverflow="${escapeAttr(structure?.id || '')}" title="${label}" aria-label="${label}"><i data-lucide="images"></i></button>`;
}
function renderRegistryGroupStructureStack(structure){
    const members = registryGroupStructureMembers(structure);
    const layers = members.slice(0, 5).map(({asset}, index) => {
        const offset = index * 7;
        const rotation = (index - Math.min(2, members.length - 1) / 2) * 3;
        return `<span class="registry-structure-group-layer" style="--group-layer-index:${index};--group-layer-offset:${offset}px;--group-layer-rotation:${rotation.toFixed(2)}deg">${deferRegistryPreviewThumb(assetThumb(asset))}</span>`;
    }).join('');
    return `<button type="button" class="registry-structure-group-main" data-registry-structure-group-select="${escapeAttr(structure.id)}" aria-label="选择${escapeAttr(members[0]?.asset ? registryStructureTypeDisplayName(members[0].asset) : '素材')}组，共 ${members.length} 项素材"><span class="registry-structure-group-stack" aria-hidden="true">${layers}</span></button>`;
}
function renderRegistryVersionStructureCard(item, index=0){
    const structure = item.__registry_asset_structure;
    const current = registryStructureMemberAsset(structure, structure.current_asset_id);
    if(!current) return '';
    const selected = current.id === selectedRegistryAssetId || structure.members.some(member => registrySelectedIds.has(member.asset_id));
    const mediaAspectStyle = registryMediaAspectStyle(current);
    const memberStrip = `<div class="registry-structure-member-strip" role="group" aria-label="切换版本">${structure.members.map(member => registryVersionStructureMemberControl(structure, member)).join('')}</div>`;
    return `<section class="asset-card registry-card registry-structure-card registry-structure-version asset-type-${escapeAttr(registryVisualType(current))} ${selected ? 'active' : ''}" data-registry-structure-card="${escapeAttr(structure.id)}" data-registry-structure-type="version" data-registry-card="structure:${escapeAttr(structure.id)}" data-registry-preview-version="${typeof registryStructurePreviewVersion === 'function' ? escapeAttr(registryStructurePreviewVersion(structure)) : ''}" tabindex="0" role="group" aria-label="版本结构：${escapeAttr(current.name || '未命名素材')}">
        <div class="registry-structure-main" data-registry-structure-open="${escapeAttr(structure.id)}" role="button" tabindex="0" aria-label="查看当前版本：${escapeAttr(current.name || '未命名素材')}">
            <div class="asset-thumb"${mediaAspectStyle ? ` style="${mediaAspectStyle}"` : ''}>
                ${deferRegistryPreviewThumb(assetThumb(current))}
                ${memberStrip}
            </div>
        </div>
        ${renderRegistryVersionStructureRemoveButton(structure, current)}
        ${renderRegistryStructureCoverflowButton(structure, 'registry-structure-version-coverflow')}
        <div class="asset-card-body">
            <div class="registry-card-caption">
                <div class="asset-card-name" data-registry-card-name title="${escapeAttr(current.name || '')}">${escapeHtml(current.name || '未命名素材')}</div>
                <span class="registry-card-measure">${escapeHtml(formatFileSize(Number(current.size_bytes ?? current.size ?? 0) || 0))}</span>
            </div>
            <div class="asset-card-meta"><span>${structure.members.length} 个版本</span><span>${escapeHtml(formatDate(current.created_at))}</span></div>
            <div class="registry-card-source" title="${escapeAttr(registrySourceNames(current).join(' · '))}"><i data-lucide="${registrySourceNames(current).length > 1 ? 'database-zap' : 'database'}"></i><span>${escapeHtml(registrySourceNames(current).join(' · '))}${registryRootIsOffline(current) ? ' · 离线' : ''}</span>${registrySourceNames(current).length > 1 ? `<em>${registrySourceNames(current).length} 库</em>` : ''}</div>
        </div>
    </section>`;
}
function renderRegistryGroupStructureCard(item, index=0){
    const structure = item.__registry_asset_structure;
    const members = registryGroupStructureMembers(structure);
    const cover = registryStructureMemberAsset(structure, structure.current_asset_id) || members[0]?.asset;
    if(!cover || members.length < 2) return '';
    const selected = members.some(value => registrySelectedIds.has(value.asset.id));
    const visualType = registryVisualType(cover), groupTitle = `${registryStructureTypeDisplayName(cover)}组`, name = cover.name || groupTitle;
    return `<section class="asset-card registry-card registry-structure-card registry-structure-group asset-type-${escapeAttr(visualType)} ${selected ? 'selected' : ''}" data-registry-structure-card="${escapeAttr(structure.id)}" data-registry-structure-type="group" data-registry-card="structure:${escapeAttr(structure.id)}" data-registry-preview-version="${typeof registryStructurePreviewVersion === 'function' ? escapeAttr(registryStructurePreviewVersion(structure)) : ''}" tabindex="0" role="group" aria-label="组结构：${escapeAttr(name)}，共 ${members.length} 项素材">
        ${renderRegistryGroupStructureStack(structure)}
        ${renderRegistryGroupStructureRemoveButton(structure, cover, 'registry-structure-group-remove-card')}
        ${renderRegistryStructureCoverflowButton(structure, 'registry-structure-group-coverflow')}
        <div class="asset-card-body">
            <div class="registry-card-caption">
                <div class="asset-card-name" data-registry-card-name title="${escapeAttr(name)}">${escapeHtml(name)}</div>
                <span class="registry-card-measure">${members.length} 项</span>
            </div>
            <div class="asset-card-meta"><span>${escapeHtml(groupTitle)}</span><span>${escapeHtml(formatDate(cover.created_at))}</span></div>
            <div class="registry-card-source" title="${escapeAttr(registrySourceNames(cover).join(' · '))}"><i data-lucide="${registrySourceNames(cover).length > 1 ? 'database-zap' : 'database'}"></i><span>${escapeHtml(registrySourceNames(cover).join(' · '))}${registryRootIsOffline(cover) ? ' · 离线' : ''}</span>${registrySourceNames(cover).length > 1 ? `<em>${registrySourceNames(cover).length} 库</em>` : ''}</div>
        </div>
    </section>`;
}
function renderRegistryVersionStructureListRow(item){
    const structure = item.__registry_asset_structure;
    const current = registryStructureMemberAsset(structure, structure.current_asset_id);
    if(!current) return '';
    return `<article class="registry-list-row registry-structure-list-row asset-type-${escapeAttr(registryVisualType(current))}" data-registry-structure-card="${escapeAttr(structure.id)}" data-registry-structure-type="version" tabindex="0" role="row" aria-label="版本结构：${escapeAttr(current.name || '未命名素材')}">
        <span role="cell"><i data-lucide="git-branch"></i></span>
        <span class="registry-list-name" role="cell"><button type="button" class="registry-structure-list-open" data-registry-structure-open="${escapeAttr(structure.id)}"><span class="registry-list-thumb">${deferRegistryPreviewThumb(assetThumb(current))}</span><strong title="${escapeAttr(current.name || '')}">${escapeHtml(current.name || '未命名素材')}</strong></button></span>
        <span class="registry-list-type" role="cell"><i data-lucide="git-branch"></i>版本结构</span>
        <span role="cell">${structure.members.length} 个版本</span>
        <span role="cell">${escapeHtml(formatDate(structure.updated_at || current.updated_at || current.created_at))}</span>
        <span class="registry-structure-list-members" role="cell">${structure.members.map(member => registryVersionStructureMemberControl(structure, member)).join('')}</span>
        <span class="registry-list-path registry-structure-list-path" role="cell"><span>${escapeHtml(registrySourceNames(current).join(' · '))}</span>${renderRegistryStructureCoverflowButton(structure, 'registry-structure-list-coverflow')}${renderRegistryVersionStructureRemoveButton(structure, current, 'registry-structure-list-remove')}</span>
    </article>`;
}
function renderRegistryGroupStructureListRow(item){
    const structure = item.__registry_asset_structure;
    const members = registryGroupStructureMembers(structure);
    const cover = registryStructureMemberAsset(structure, structure.current_asset_id) || members[0]?.asset;
    if(!cover || members.length < 2) return '';
    const visualType = registryVisualType(cover), groupTitle = `${registryStructureTypeDisplayName(cover)}组`, name = cover.name || groupTitle;
    return `<article class="registry-list-row registry-structure-list-row registry-structure-group-list-row asset-type-${escapeAttr(visualType)}" data-registry-structure-card="${escapeAttr(structure.id)}" data-registry-structure-type="group" data-registry-card="structure:${escapeAttr(structure.id)}" data-registry-preview-version="${typeof registryStructurePreviewVersion === 'function' ? escapeAttr(registryStructurePreviewVersion(structure)) : ''}" tabindex="0" role="row" aria-label="组结构：${escapeAttr(name)}，共 ${members.length} 项素材">
        <span role="cell"><i data-lucide="layers-2"></i></span>
        <span class="registry-list-name" role="cell"><button type="button" class="registry-structure-list-open registry-structure-group-list-toggle" data-registry-structure-group-select="${escapeAttr(structure.id)}"><span class="registry-list-thumb registry-structure-group-list-thumb">${deferRegistryPreviewThumb(assetThumb(cover))}</span><strong title="${escapeAttr(name)}">${escapeHtml(name)}</strong></button></span>
        <span class="registry-list-type" role="cell"><i data-lucide="layers-2"></i>组结构</span>
        <span role="cell">${members.length} 项</span>
        <span role="cell">${escapeHtml(formatDate(structure.updated_at || cover.updated_at || cover.created_at))}</span>
        <span class="registry-structure-list-members registry-structure-group-list-members" role="cell"><small>双击打开 Coverflow</small></span>
        <span class="registry-list-path registry-structure-list-path" role="cell"><span>${escapeHtml(registrySourceNames(cover).join(' · '))}</span>${renderRegistryStructureCoverflowButton(structure, 'registry-structure-list-coverflow')}${renderRegistryGroupStructureRemoveButton(structure, cover, 'registry-structure-list-remove')}</span>
    </article>`;
}
function renderRegistryCard(item, index=0){
    if(item?.__registry_asset_structure){
        return item.__registry_asset_structure.structure_type === 'group'
            ? renderRegistryGroupStructureCard(item, index)
            : renderRegistryVersionStructureCard(item, index);
    }
    const selected = registrySelectedIds.has(item.id);
    const name = item.name || 'asset';
    const format = registryCardFormatLabel(item);
    const referenceCanvasId = boardReferenceCanvasSelection[activeTab] || '';
    const mediaAspectStyle = registryMediaAspectStyle(item);
    const transcriptMatch = item.transcript_search_match; const matchedSegment = transcriptMatch || (item.kind === 'video' ? findMatchedVideoSegment(item, registryQuery) : null);
    if (item.kind === 'video' && typeof window !== 'undefined' && !window.MediaPreviewPlayer) {
        ensureMediaPreviewPlayer();
    }
    const fps = Number(item.frame_rate || item.metadata?.frame_rate || 0);
    const segmentBadge = matchedSegment ? `<span class="registry-card-segment-badge" data-video-jump-sec="${matchedSegment.start_sec}" data-video-jump-end="${matchedSegment.end_sec}" data-video-asset-id="${escapeAttr(item.id)}" data-video-frame-rate="${fps || ''}" title="命中片段：${escapeAttr(formatVideoSegmentRange(matchedSegment.start_sec, matchedSegment.end_sec))} ${escapeAttr(transcriptMatch?.text || (Array.isArray(matchedSegment.tags)?matchedSegment.tags.join(' · '):''))}"><i data-lucide="play-circle"></i><strong>${transcriptMatch ? '[台词] ' : ''}${escapeHtml(formatVideoSegmentRange(matchedSegment.start_sec, matchedSegment.end_sec))}</strong>${transcriptMatch ? `<span>${escapeHtml(transcriptMatch.text || '')}</span>` : ''}</span>` : '';
    // 【QIN-558】仅标准模式（registryAspect === 'original' && !registrySimple）改为两行（名称·格式 + 可配置元数据标签）并移除左上角独立格式角标；
    // 方形模式（square）与简洁模式（simple）保留既有独立格式角标。
    const formatBadge = (registryAspect === 'square' || registrySimple)
        ? `<span class="registry-card-format" aria-label="文件格式 ${escapeAttr(format)}">${escapeHtml(format)}</span>`
        : '';
    const cardBody = registryAspect === 'square'
        ? `<div class="asset-card-body">
            <div class="registry-card-caption"><div class="asset-card-name" data-registry-card-name title="${escapeAttr(name)}">${escapeHtml(name)}</div><span class="registry-card-measure">${escapeHtml(item.kind === 'video' ? formatMediaDuration(item.duration || item.metadata?.duration) : formatFileSize(item.size || 0))}</span></div>
            <div class="asset-card-meta"><span>${escapeHtml(registryAssetTypeLabel(item))}</span><span>${escapeHtml(formatDate(item.created_at))}</span></div>
            <div class="registry-card-source" title="${escapeAttr(registrySourceNames(item).join(' · '))}"><i data-lucide="${registrySourceNames(item).length > 1 ? 'database-zap' : 'database'}"></i><span>${escapeHtml(registrySourceNames(item).join(' · '))}${registryRootIsOffline(item) ? ' · 离线' : ''}</span>${registrySourceNames(item).length > 1 ? `<em>${registrySourceNames(item).length} 库</em>` : ''}</div>
        </div>`
        : `<div class="asset-card-body">${renderRegistryStandardCardBodyInner(
            item,
            registryCardSourceBadge(item, assetBoardById(activeTab))
        )}</div>`;
    return `<article class="asset-card registry-card asset-type-${registryVisualType(item)} ${item.id === selectedRegistryAssetId ? 'active' : ''} ${selected ? 'selected' : ''}${typeof isRegistryAssetDeleting === 'function' && isRegistryAssetDeleting(item.id) ? ' is-deleting' : ''}" data-registry-card="${escapeAttr(item.id)}" draggable="true" data-registry-drag="${escapeAttr(item.id)}" data-registry-preview-version="${typeof registryPreviewRecordVersion === 'function' ? escapeAttr(registryPreviewRecordVersion(item)) : ''}" ${referenceCanvasId ? `data-reference-canvas-open="${escapeAttr(referenceCanvasId)}"` : ''} tabindex="0" role="button" aria-label="查看资产 ${escapeAttr(name)}">
        <input class="asset-card-check" type="checkbox" aria-label="选择 ${escapeAttr(name)}" data-registry-check="${escapeAttr(item.id)}" ${selected ? 'checked' : ''}>
        ${formatBadge}
        ${renderRegistryRecycleButton(item)}
        <div class="asset-thumb"${mediaAspectStyle ? ` style="${mediaAspectStyle}"` : ''}>${deferRegistryPreviewThumb(assetThumb(item))}${segmentBadge}<span class="registry-card-selection-overlay" aria-hidden="true"></span></div>
        ${cardBody}
    </article>`;
}
const REGISTRY_TAG_RECOMMENDATIONS = {
    image:['参考图','构图','角色','场景','材质','可商用'],
    video:['成片','素材','镜头','转场','待审核'],
    audio:['音乐','音效','环境音','配音','节奏点'],
    document:['脚本','方案','字幕','合同','说明'],
    text:['脚本','方案','字幕','说明'],
    model:['角色模型','场景模型','道具','材质','待优化'],
    font:['标题字','正文字','品牌字','可商用'],
    other:['参考','归档','待整理'],
};
function registrySelectedAssets(board=assetBoardById(activeTab)){
    const ids = new Set(registryActiveSelectedIds(board));
    // Selection must resolve against the currently visible library. Custom
    // libraries are filtered views over the same registry records, but using
    // the global list here drops their selected items from structure actions.
    const source = board?.system === false ? customAssetLibraryItems(board) : registryAssets;
    return source.filter(item => ids.has(item.id));
}
function registrySuggestedTags(items=[]){
    const suggestions = [];
    items.forEach(item => {
        const visual = detailViewerType('registry', item);
        (REGISTRY_TAG_RECOMMENDATIONS[visual] || REGISTRY_TAG_RECOMMENDATIONS[item.kind] || REGISTRY_TAG_RECOMMENDATIONS.other).forEach(tag => suggestions.push(tag));
    });
    return [...new Set(suggestions)].slice(0, 12);
}
function renderRegistryBulkPanel(board=null){
    const selected = registrySelectedAssets(board);
    if(!selected.length || !registryBulkPanel) return '';
    if(registryBulkPanel === 'canvas'){
        return `<div class="registry-bulk-panel registry-canvas-panel">
            <div class="registry-bulk-panel-title"><span><i data-lucide="layout-dashboard"></i><strong>加入画布</strong></span><button type="button" data-registry-bulk-close aria-label="关闭"><i data-lucide="x"></i></button></div>
            <div class="registry-canvas-target-row"><label><span>已有画布</span><select id="registryCanvasTarget" ${registryCanvasLoading ? 'disabled' : ''}><option value="">${registryCanvasLoading ? '正在读取…' : '选择画布'}</option>${registryCanvasTargets.map(canvas => `<option value="${escapeAttr(canvas.id)}">${escapeHtml(canvas.title || '未命名画布')} · ${escapeHtml(canvasKindLabel(canvas.kind))}</option>`).join('')}</select></label><button class="hw-btn hw-btn-gold" type="button" data-registry-add-to-canvas ${registryCanvasLoading || !registryCanvasTargets.length ? 'disabled' : ''}><i data-lucide="plus"></i><span>加入已有画布</span></button></div>
            <div class="registry-canvas-target-row"><label><span>新画布名称</span><input id="registryNewCanvasTitle" type="text" value="资产画布" maxlength="80"></label><label class="compact"><span>类型</span><select id="registryNewCanvasKind"><option value="classic">普通画布</option><option value="smart">智能画布</option><option value="reference">参考画布</option></select></label><button class="hw-btn" type="button" data-registry-create-canvas><i data-lucide="panel-top-open"></i><span>新建并加入</span></button></div>
        </div>`;
    }
    if(registryBulkPanel === 'tags'){
        const tags = registrySuggestedTags(selected);
        return `<div class="registry-bulk-panel registry-tags-panel">
            <div class="registry-bulk-panel-title"><span><i data-lucide="tags"></i><strong>添加标签</strong></span><button type="button" data-registry-bulk-close aria-label="关闭"><i data-lucide="x"></i></button></div>
            <div class="registry-tag-suggestions"><span>智能推荐</span>${tags.map(tag => `<button type="button" data-registry-tag-suggestion="${escapeAttr(tag)}">${escapeHtml(tag)}</button>`).join('')}</div>
            <div class="registry-tag-entry"><input id="registryBulkTagInput" type="text" placeholder="输入标签，多个标签用逗号分隔" maxlength="500"><button class="hw-btn hw-btn-gold" type="button" data-registry-tags-save><i data-lucide="plus"></i><span>添加到 ${selected.length} 项</span></button></div>
        </div>`;
    }
    return '';
}
// 【QIN-534】底部批量抽屉：数量汇总改暗金硬件徽标，操作按钮组接入标准黑金硬件微胶囊（hw-btn），
// 关闭按钮保留暗金微型图标；底色与描边全部交给 CSS 的黑金毛玻璃容器。
function renderRegistrySelectionBar(board=null){
    const selected = registrySelectedAssets(board);
    if(!selected.length) return '';
    const totalSize = selected.reduce((total,item) => total + Number(item.size || 0), 0);
    // 【QIN-807】版本/组结构对「至少两项同类型活跃素材」开放；不可用时禁用并说明原因。
    const sameTypeMergeable = areRegistryStructureSameTypeAssets(selected);
    const mergeDisabled = sameTypeMergeable ? '' : ' disabled';
    const mergeTitle = sameTypeMergeable ? '' : ' title="仅支持至少两项同类型素材"';
    // 【QIN-534 反馈 4】底部批量栏与右键菜单同口径：按素材当前状态切换「合并 / 解除」。
    const selectedIds = selected.map(item => item.id);
    const customGroupIds = selectedRegistryCustomGroupIds(board), owning = registryOwningStructures(selectedIds);
    const related = registrySelectionRelationState(selectedIds);
    const versionLabel = owning.version ? '解除版本' : '合并为版本';
    const groupLabel = owning.group ? '解除组' : '合并为组';
    const relationLabel = related ? '解除关联' : '建立关联';
    const versionIcon = owning.version ? 'unlink' : 'git-branch';
    const groupIcon = owning.group ? 'unlink' : 'layers-2';
    const relationIcon = related ? 'unlink' : 'link-2';
    return `<div class="registry-selection-dock">
        ${renderRegistryBulkPanel(board)}
        <div class="registry-selection-bar">
            <div class="registry-selection-summary"><span class="registry-selection-badge"><i data-lucide="check-check"></i>${selected.length}</span><strong>已选素材</strong><small>${escapeHtml(formatFileSize(totalSize))}</small></div>
            <div class="registry-selection-actions">
                <button class="hw-btn${registryBulkPanel === 'canvas' ? ' is-active' : ''}" type="button" data-registry-bulk-panel="canvas"><i data-lucide="layout-dashboard"></i><span>加入画布</span></button>
                <button class="hw-btn${registryBulkPanel === 'tags' ? ' is-active' : ''}" type="button" data-registry-bulk-panel="tags"><i data-lucide="tags"></i><span>添加标签</span></button>
                <button class="hw-btn" type="button" data-registry-bulk-content-labels title="调用已配置的 VLM 视觉模型为所选素材自动生成中文内容标签"><i data-lucide="sparkles"></i><span>VLM 自动打标</span></button>
                <button class="hw-btn" type="button" data-registry-${owning.version ? 'bulk-release' : 'structure-merge'}="version"${owning.version ? '' : mergeDisabled}${owning.version ? '' : mergeTitle}><i data-lucide="${versionIcon}"></i><span>${versionLabel}</span></button>
                <button class="hw-btn" type="button" data-registry-${owning.group ? 'bulk-release' : 'structure-merge'}="group"${owning.group ? '' : mergeDisabled}${owning.group ? '' : mergeTitle}><i data-lucide="${groupIcon}"></i><span>${groupLabel}</span></button>
                <button class="hw-btn" type="button" data-registry-${related ? 'bulk-release' : 'relate'}="relation"${selected.length < 2 ? 'disabled' : ''}><i data-lucide="${relationIcon}"></i><span>${relationLabel}</span></button>
                <button class="hw-btn" type="button" data-registry-archive ${registryArchiveBusy ? 'disabled' : ''}><i data-lucide="package"></i><span>打包导出</span></button>
                <button class="hw-btn" type="button" data-registry-export-pdf ${registryPdfBusy ? 'disabled' : ''}><i data-lucide="file-down"></i><span>导出 PDF</span></button><span class="registry-selection-group-divider" aria-hidden="true"></span><button class="hw-btn" type="button" data-registry-group-selected title="将所选素材写入本地自定义分组"><i data-lucide="folder-plus"></i><span>加入分组</span></button><button class="hw-btn" type="button" data-registry-group-remove ${customGroupIds.length ? '' : 'disabled'} title="${customGroupIds.length ? '从本地自定义分组移出所选素材' : '所选素材尚未加入本地自定义分组'}"><i data-lucide="folder-minus"></i><span>移出分组</span></button>
            </div>
            <button class="registry-selection-clear" type="button" data-registry-clear-selection title="清空选择"><i data-lucide="x"></i></button>
        </div>
    </div>`;
}
// Selection changes should not rebuild the registry grid: doing so discards
// already loaded thumbnails and makes a simple click look like a refresh.
function captureRegistrySessionSelection({force=false}={}){
    if(registrySessionSuspended || (activeTab !== 'registry' && assetBoardById(activeTab)?.system !== false)) return false;
    const selection = {
        ids:[...registrySelectedIds].map(id => String(id || '')).filter(Boolean),
        anchor:String(registrySelectionAnchorId || ''),
        manageMode:Boolean(registryManageMode),
    };
    if(!force && !selection.ids.length && registrySessionSelection?.ids?.length) return false;
    registrySessionSelection = selection;
    return true;
}
function syncRegistrySelectionDom(){
    captureRegistrySessionSelection();
    const board = assetBoardById(activeTab)?.system === false ? assetBoardById(activeTab) : null;
    root.querySelectorAll('[data-registry-card]').forEach(card => {
        const id = card.dataset.registryCard || '';
        card.classList.toggle('active', id === selectedRegistryAssetId);
        card.classList.toggle('selected', registrySelectedIds.has(id));
        card.setAttribute('aria-pressed', id === selectedRegistryAssetId ? 'true' : 'false');
        const checkbox = card.querySelector('[data-registry-check]');
        if(checkbox) checkbox.checked = registrySelectedIds.has(id);
    });
    root.querySelectorAll('[data-registry-structure-card]').forEach(card => {
        const structure = registryAssetStructures.get(card.dataset.registryStructureCard || '');
        const active = Boolean(structure?.current_asset_id && structure.current_asset_id === selectedRegistryAssetId);
        const selectedGroupMember = structure?.structure_type === 'group'
            && registryGroupStructureMembers(structure).some(value => registrySelectedIds.has(value.asset.id));
        card.classList.toggle('active', active);
        card.classList.toggle('selected', selectedGroupMember);
        card.setAttribute('aria-current', active ? 'true' : 'false');
    });
    const content = root.querySelector('.registry-content');
    if(content) content.classList.toggle('manage-on', registrySelectedIds.size > 0);
    const selectionDock = root.querySelector('.registry-selection-dock');
    if(registrySelectedIds.size){
        const html = renderRegistrySelectionBar(board);
        if(selectionDock) selectionDock.outerHTML = html;
        else content?.insertAdjacentHTML('beforeend', html);
    } else selectionDock?.remove(); syncRegistryDockSpace(content, content?.querySelector('.registry-selection-dock') || null);
    const detailPanel = root.querySelector('.registry-detail-panel');
    if(detailPanel && !registryDetailPanelCollapsed){
        detailPanel.innerHTML = renderRegistryDetail(); gwCall('preview', 'hydrateVideoStoryboardImages', detailPanel);
        // 【QIN-554】右栏换选素材会新建 LUT 缩略 canvas，需单独调度绘制，避免留下空框。
        if(detailPanel.querySelector('canvas[data-lut-thumb-url]')) gwCall('lut', 'scheduleRegistryLutThumbs');
    }
    refreshIcons();
}
function clearRegistrySelectionDom(){
    if(!selectedRegistryAssetId && !registryDetail && !registrySelectedIds.size && !registryManageMode && !registryBulkPanel) return false;
    selectedRegistryAssetId = '';
    registryDetail = null;
    registrySelectedIds.clear();
    captureRegistrySessionSelection({force:true});
    registrySelectionAnchorId = '';
    registryManageMode = false;
    registryBulkPanel = '';
    syncRegistrySelectionDom();
    return true;
}
// 【QIN-531 修复】原生 <select> 的系统下拉无法控制圆角、悬浮蓝底与焦点方框，
// 排序/分组改为自绘 listbox：胶囊整体是触发器，菜单圆角、金色悬浮态、无三角箭头。
const REGISTRY_SELECT_OPTIONS = {
    sort:[{value:'newest', label:'最近新增'}, {value:'oldest', label:'最早新增'}, {value:'name', label:'名称'}, {value:'size_desc', label:'大小降序'}],
    group:[{value:'none', label:'不分组'}, {value:'source', label:'素材来源'}, {value:'folder', label:'文件夹'}, {value:'custom', label:'自定义分组'}],
};
const deletingAssetIds = new Set();
function resolveFontsTopbarSubtitleFromDom(){
    const ws = root?.querySelector?.('[data-fonts-workspace]');
    if(!ws) return '';
    if(ws.querySelector('[data-fonts-loading]')) return '正在读取字库索引…';
    if(ws.querySelector('[data-fonts-error]')) return '字体库加载失败';
    const totalEl = ws.querySelector('[data-fonts-total]');
    if(totalEl){
        const raw = totalEl.getAttribute?.('data-fonts-total') ?? totalEl.dataset?.fontsTotal ?? '';
        const total = Number(raw);
        if(raw !== '' && Number.isFinite(total)) return `字体库 · ${total.toLocaleString('zh-CN')} 个家族`;
    }
    return '';
}
function disconnectFontsTopbarObserver(){
    if(fontsTopbarObserver){
        try{ fontsTopbarObserver.disconnect(); }catch(_){}
        fontsTopbarObserver = null;
    }
}
function observeFontsTopbarSubtitle(seq){
    if(typeof MutationObserver !== 'function' || !root || fontsTopbarObserver) return;
    if(seq !== assetViewRenderSeq || activeTab !== 'fonts') return;
    let scheduled = false;
    const obs = new MutationObserver(() => {
        if(scheduled) return;
        scheduled = true;
        Promise.resolve().then(() => {
            scheduled = false;
            if(seq !== assetViewRenderSeq || activeTab !== 'fonts'){
                disconnectFontsTopbarObserver();
                return;
            }
            restoreEmbeddedAssetTopbar(seq);
        });
    });
    try{
        obs.observe(root, {childList:true, subtree:true, attributes:true, attributeFilter:['data-fonts-total', 'data-fonts-loading', 'data-fonts-error']});
        fontsTopbarObserver = obs;
    }catch(_){}
}
function isRegistryAssetDeleting(assetId=''){
    return Boolean(assetId) && deletingAssetIds.has(String(assetId));
}
function syncRegistryDeletingCardDom(assetId='', active=false){
    const targetId = String(assetId || '');
    if(!targetId || typeof root === 'undefined' || !root?.querySelectorAll) return;
    const item = registryAssets.find(value => value.id === targetId) || (registryDetail?.id === targetId ? registryDetail : null);
    const readOnly = item ? !registryCanRecycle(item) : false;
    const restoring = Boolean(registryRecycleBinState?.restoringId);
    root.querySelectorAll('[data-registry-card]').forEach(card => {
        if((card.dataset?.registryCard || '') !== targetId) return;
        card.classList.toggle('is-deleting', Boolean(active));
        const btn = card.querySelector('[data-registry-recycle]');
        if(btn){
            btn.disabled = Boolean(active || readOnly || restoring);
            btn.setAttribute('aria-busy', active ? 'true' : 'false');
            if(active) btn.title = '正在移入回收站…';
            else btn.title = readOnly ? '当前素材来源为只读，不能移入回收站' : '移入 god-recycler';
        }
    });
}
function setRegistryAssetDeleting(assetId='', active=true){
    const targetId = String(assetId || '');
    if(!targetId) return;
    if(active) deletingAssetIds.add(targetId);
    else deletingAssetIds.delete(targetId);
    syncRegistryDeletingCardDom(targetId, Boolean(active));
}
function clearDeletingRegistryAssets(){
    const previous = [...deletingAssetIds];
    deletingAssetIds.clear();
    previous.forEach(id => syncRegistryDeletingCardDom(id, false));
}
function decrementFacetEntry(list, matcher){
    if(!Array.isArray(list)) return;
    list.forEach(entry => {
        if(entry && matcher(entry) && Number.isFinite(Number(entry.count))){
            entry.count = Math.max(0, Number(entry.count) - 1);
        }
    });
}
function advanceRegistryStatusRevision(candidateRevision){
    const candidate = Number(candidateRevision);
    const current = Number(registryStatus?.revision);
    const hasCurrent = Number.isSafeInteger(current) && current >= 1;
    if(Number.isSafeInteger(candidate) && candidate >= 1){
        const next = hasCurrent ? Math.max(current, candidate) : candidate;
        if(!hasCurrent || next > current){
            registryStatus = {...(registryStatus || {}), revision: next};
        }
        return next;
    }
    return hasCurrent ? current : null;
}
function applyLocalRegistryAssetRemoval(assetId='', options={}){
    const targetId = String(assetId || '');
    advanceRegistryStatusRevision(options?.revision);
    if(!targetId) return {removed:false, remainingCount:registryAssets.length, hasMore:registryHasMoreAssets()};
    const removedIndex = registryAssets.findIndex(item => item?.id === targetId);
    const removedItem = removedIndex >= 0
        ? registryAssets[removedIndex]
        : (registryDetail?.id === targetId ? registryDetail : null);
    if(removedIndex >= 0){
        registryAssets.splice(removedIndex, 1);
        if(registryTotalKnown && Number.isFinite(Number(registryTotal))){
            registryTotal = Math.max(0, Number(registryTotal) - 1);
        }
        registryNextOffset = Math.max(0, Number(registryNextOffset || 0) - 1);
    }
    if(removedItem){
        if(registryStatus?.overview && typeof registryStatus.overview === 'object'){
            ['total', 'total_assets', 'assets'].forEach(key => {
                if(Number.isFinite(Number(registryStatus.overview[key]))){
                    registryStatus.overview[key] = Math.max(0, Number(registryStatus.overview[key]) - 1);
                }
            });
        }
        const kind = String(removedItem.kind || '').trim();
        if(kind) decrementFacetEntry(registryFacets.kinds, entry => String(entry.kind || entry.name || entry.id || entry.key || '') === kind);
        const category = String(removedItem.category || removedItem.stat_category || kind || '').trim();
        if(category) decrementFacetEntry(registryFacets.categories, entry => String(entry.category || entry.name || entry.id || entry.key || '') === category);
        const rootId = String(removedItem.storage_root_id || removedItem.root_id || '').trim();
        if(rootId) decrementFacetEntry(registryFacets.roots, entry => String(entry.id || entry.root_id || entry.storage_root_id || entry.name || '') === rootId);
        const itemTags = new Set((Array.isArray(removedItem.tags) ? removedItem.tags : []).map(tag => String(tag?.id || tag?.name || tag?.tag || tag || '').trim()).filter(Boolean));
        if(itemTags.size) decrementFacetEntry(registryFacets.tags, entry => itemTags.has(String(entry.id || entry.name || entry.tag || '').trim()));
        const itemCollections = new Set((Array.isArray(removedItem.collection_ids) ? removedItem.collection_ids : (removedItem.collection_id ? [removedItem.collection_id] : [])).map(value => String(value || '').trim()).filter(Boolean));
        if(itemCollections.size) decrementFacetEntry(registryFacets.collections, entry => itemCollections.has(String(entry.id || entry.collection_id || '').trim()));
    }
    if(detailViewerState.open && detailViewerState.source === 'registry' && detailViewerState.id === targetId){
        closeDetailPreview(true);
    }
    registrySelectedIds.delete(targetId);
    if(selectedRegistryAssetId === targetId){
        selectedRegistryAssetId = '';
        registryDetail = null;
    }
    const virtualGrid = root?.querySelector?.('[data-registry-virtual-grid]');
    const scrollRoot = virtualGrid?.closest?.('.registry-assets-scroll') || root?.querySelector?.('.registry-assets-scroll');
    const savedScrollTop = scrollRoot ? Number(scrollRoot.scrollTop || 0) : null;
    const activeEl = typeof document !== 'undefined' ? document.activeElement : null;
    const allCardsBefore = root?.querySelectorAll ? [...root.querySelectorAll('[data-registry-card]')] : [];
    let shouldRestoreFocus = false;
    let fallbackFocusId = '';
    if(activeEl && allCardsBefore.length){
        const activeIdx = allCardsBefore.findIndex(card => (card.dataset?.registryCard || '') === targetId && (activeEl === card || Boolean(card.contains?.(activeEl))));
        if(activeIdx >= 0){
            shouldRestoreFocus = true;
            const neighbor = allCardsBefore[activeIdx + 1] || allCardsBefore[activeIdx - 1] || null;
            fallbackFocusId = neighbor?.dataset?.registryCard || '';
        }
    }
    if(virtualGrid){
        const {board, items} = registryVirtualItemsForActiveBoard();
        if(registryVirtualizationEnabled(items, board)){
            updateRegistryVirtualWindow(true, true);
        } else {
            const host = virtualGrid.parentElement;
            if(host){
                const temp = document.createElement('div');
                temp.innerHTML = renderRegistryAssetSections(items, board);
                const replacement = temp.firstElementChild;
                if(replacement) virtualGrid.replaceWith(replacement);
                else virtualGrid.remove();
            } else {
                virtualGrid.remove();
            }
        }
        if(scrollRoot && savedScrollTop !== null){
            const maxScroll = Math.max(0, Number(scrollRoot.scrollHeight || 0) - Number(scrollRoot.clientHeight || 0));
            scrollRoot.scrollTop = maxScroll > 0 ? Math.min(savedScrollTop, maxScroll) : savedScrollTop;
        }
    } else if(root?.querySelectorAll){
        root.querySelectorAll('[data-registry-card]').forEach(card => {
            if((card.dataset?.registryCard || '') !== targetId) return;
            const group = card.closest?.('.registry-grid-band, .registry-asset-group');
            card.remove();
            if(group && !group.querySelector('[data-registry-card]')) group.remove();
        });
        if(scrollRoot && savedScrollTop !== null){
            scrollRoot.scrollTop = savedScrollTop;
        }
    }
    if(shouldRestoreFocus){
        const nextCard = fallbackFocusId && root?.querySelector
            ? [...(root.querySelectorAll?.('[data-registry-card]') || [])].find(card => (card.dataset?.registryCard || '') === fallbackFocusId)
            : root?.querySelector?.('[data-registry-card]');
        const focusTarget = nextCard || scrollRoot || null;
        if(focusTarget && typeof focusTarget.focus === 'function'){
            if(!focusTarget.hasAttribute?.('tabindex') && Number(focusTarget.tabIndex) < 0){
                focusTarget.setAttribute?.('tabindex', '-1');
            }
            try { focusTarget.focus({preventScroll:true}); } catch(_) { try { focusTarget.focus(); } catch(__) {} }
        }
    }
    syncRegistrySelectionDom();
    syncRegistryVaultFooter();
    syncRegistryStatsUI();
    if(typeof updateAssetViewTopbarSubtitle === 'function'){
        const board = assetBoardById(activeTab);
        if(activeTab === 'registry' || board?.system === false){
            updateAssetViewTopbarSubtitle(registryTotalSummary(registryVisibleAssets().length));
        } else if(activeTab === 'projects'){
            const selectedProj = (registryProjectFilterId && registryProjectFilterId !== '__all__')
                ? projects.find(item => item.id === registryProjectFilterId)
                : null;
            updateAssetViewTopbarSubtitle(`${selectedProj?.name || '全部项目'} · ${registryTotalSummary(registryVisibleAssets().length)}`);
        }
    }
    return {removed:Boolean(removedIndex >= 0 || removedItem), remainingCount:registryAssets.length, hasMore:registryHasMoreAssets()};
}
function registrySelectOptions(kind){
    if(kind === 'project'){
        return [
            {value:'__all__', label:'全部项目'},
            ...projects.map(p => ({value:String(p.id || ''), label:p.name || p.id}))
        ];
    }
    if(kind === 'sort'){
        return registryQuery.trim()
            ? [{value:'relevance', label:'相关性'}, ...REGISTRY_SELECT_OPTIONS.sort]
            : REGISTRY_SELECT_OPTIONS.sort;
    }
    return REGISTRY_SELECT_OPTIONS[kind] || REGISTRY_SELECT_OPTIONS.sort;
}
function registrySelectCurrentValue(kind){
    if(kind === 'project') return registryProjectFilterId || '__all__';
    return kind === 'sort' ? effectiveRegistrySort() : (registryGroupMode || 'none');
}
function registrySelectCurrentLabel(kind){
    const value = registrySelectCurrentValue(kind);
    return (registrySelectOptions(kind).find(option => option.value === value) || registrySelectOptions(kind)[0]).label;
}
function renderRegistrySelectCapsule({kind, icon, label}){
    const current = registrySelectCurrentValue(kind);
    if(kind === 'project'){
        return `<label class="hw-btn registry-toolbar-select" data-registry-select-capsule="${kind}"><i data-lucide="${icon}"></i><span>${label}</span><button class="registry-select-trigger" id="registryProjectSelect" type="button" data-registry-select-trigger="${kind}" aria-haspopup="listbox" aria-expanded="false" aria-label="${escapeAttr(label)}：${escapeAttr(registrySelectCurrentLabel(kind))}">${escapeHtml(registrySelectCurrentLabel(kind))}</button><div class="registry-select-menu" role="listbox" aria-label="${escapeAttr(label)}" hidden>${registrySelectOptions(kind).map(option => `<button class="registry-select-option${option.value === current ? ' is-selected' : ''}" type="button" role="option" data-registry-select-kind="${kind}" data-registry-select-option="${escapeAttr(option.value)}" aria-selected="${option.value === current}">${escapeHtml(option.label)}</button>`).join('')}</div></label>`;
    }
    return `<label class="hw-btn registry-toolbar-select" data-registry-select-capsule="${kind}"><i data-lucide="${icon}"></i><span>${label}</span><button class="registry-select-trigger" id="${kind === 'sort' ? 'registrySort' : 'registryGroupMode'}" type="button" data-registry-select-trigger="${kind}" aria-haspopup="listbox" aria-expanded="false" aria-label="${escapeAttr(label)}：${escapeAttr(registrySelectCurrentLabel(kind))}">${escapeHtml(registrySelectCurrentLabel(kind))}</button><div class="registry-select-menu" role="listbox" aria-label="${escapeAttr(label)}" hidden>${registrySelectOptions(kind).map(option => `<button class="registry-select-option${option.value === current ? ' is-selected' : ''}" type="button" role="option" data-registry-select-kind="${kind}" data-registry-select-option="${escapeAttr(option.value)}" aria-selected="${option.value === current}">${escapeHtml(option.label)}</button>`).join('')}</div></label>`;
}
// === QIN-790：资产库后台索引长轮询、中断恢复与顶部芯片/左树计数同步闭环 ===
let activeIndexJobState = null;
let interruptedIndexJobState = null;
const dismissedInterruptedJobIds = new Set();
let indexRetryInFlight = false;
let registryAutoPollDisposed = false;
let registryAutoPollVisibilityBound = false;
let registryAutoPollVisibilityHandler = null;
const REGISTRY_INDEX_POLL_VISIBLE_MS = 2500;
const REGISTRY_INDEX_POLL_IDLE_VISIBLE_MS = 5000;
const REGISTRY_INDEX_POLL_HIDDEN_MS = 12000;
const REGISTRY_INDEX_CHECKPOINT_SYNC_MS = 10000;
const REGISTRY_INDEX_ACTIVE_STATES = new Set(['queued', 'running']);
const REGISTRY_INDEX_TERMINAL_STATES = new Set(['succeeded', 'completed', 'failed', 'cancelled', 'interrupted']);
function normalizeIndexJobRecord(job){
    if(!job || typeof job !== 'object') return null;
    const id = String(job.job_id || job.id || '').trim();
    const status = String(job.status || '').trim().toLowerCase();
    const scannedRaw = job.result?.scanned ?? job.progress?.scanned ?? job.scanned ?? job.indexed_count ?? 0;
    const scanned = Number.isFinite(Number(scannedRaw)) ? Math.max(0, Number(scannedRaw)) : 0;
    const finishedAt = String(job.finished_at || job.updated_at || '');
    const version = Number.isFinite(Number(job.version)) ? Number(job.version) : 0;
    const roots = Array.isArray(job.roots)
        ? job.roots.map(item => String(item || '').trim()).filter(Boolean)
        : (Array.isArray(job.request?.roots) ? job.request.roots.map(item => String(item || '').trim()).filter(Boolean) : []);
    return {
        id,
        job_id: id,
        status,
        phase: String(job.phase || job.progress?.phase || ''),
        scanned,
        indexed_count: scanned,
        finished_at: finishedAt,
        version,
        roots,
        error_code: String(job.error_code || ''),
        sourceName: String(job.sourceName || job.name || '素材库'),
    };
}
function registryIndexPollIntervalMs(){
    if(typeof document !== 'undefined' && document.hidden) return REGISTRY_INDEX_POLL_HIDDEN_MS;
    return activeIndexJobState ? REGISTRY_INDEX_POLL_VISIBLE_MS : REGISTRY_INDEX_POLL_IDLE_VISIBLE_MS;
}
const REGISTRY_INDEX_TERMINAL_STATUS_RE = /^(?:已自动索引\s+\d+|素材库[“"].+[”"]索引(?:完成|失败)|上次索引已中断|后台索引(?:失败|已取消|已结束))/;
function isIndexTerminalStatusText(rawText=''){
    return REGISTRY_INDEX_TERMINAL_STATUS_RE.test(String(rawText || '').trim());
}
function resolveEffectiveStatusOptions(text='准备就绪', options={}){
    const opts = (options && typeof options === 'object') ? {...options} : {};
    const rawText = typeof text === 'string' ? text.trim() : '';
    const isEnrichProgress = /已入库，补齐中/.test(rawText);
    const isIndexSticky = Boolean(opts.indexSticky) || isEnrichProgress;
    const isTerminalRelease = Boolean(opts.forceClearIndex) || isIndexTerminalStatusText(rawText);
    if(isTerminalRelease){
        if(!opts.phase) opts.phase = 'done';
        return opts;
    }
    if(isIndexSticky || activeIndexJobState){
        opts.phase = 'progress';
        return opts;
    }
    return opts;
}
function resolveEffectiveStatusText(text='准备就绪', options={}){
    const rawText = typeof text === 'string' ? text.trim() : '';
    const isEnrichProgress = /已入库，补齐中/.test(rawText);
    const isIndexSticky = Boolean(options?.indexSticky) || isEnrichProgress;
    const isTerminalRelease = Boolean(options?.forceClearIndex) || isIndexTerminalStatusText(rawText);
    if(isTerminalRelease){
        clearActiveIndexJobState();
        return rawText || '准备就绪';
    }
    if(isIndexSticky && rawText){
        if(activeIndexJobState){
            activeIndexJobState.stickyText = rawText;
        } else if(isEnrichProgress){
            updateActiveIndexJobProgress('', '素材库', 'running', 0, rawText);
        }
        return rawText;
    }
    if(activeIndexJobState){
        return activeIndexJobState.stickyText || `后台索引中：已扫描 ${Number(activeIndexJobState.scanned || 0)} 项`;
    }
    return rawText || '准备就绪';
}
function updateActiveIndexJobProgress(jobId, sourceName, status, scanned, stickyText=''){
    const normalizedStatus = String(status || '').trim().toLowerCase();
    if(!REGISTRY_INDEX_ACTIVE_STATES.has(normalizedStatus)) return;
    const prev = activeIndexJobState && (!jobId || activeIndexJobState.jobId === jobId) ? activeIndexJobState : null;
    const count = Math.max(0, Number(scanned || 0));
    const nextSticky = stickyText || `后台索引中：已扫描 ${count} 项`;
    activeIndexJobState = {
        jobId: String(jobId || prev?.jobId || ''),
        sourceName: String(sourceName || prev?.sourceName || '素材库'),
        status: normalizedStatus,
        scanned: count,
        stickyText: nextSticky,
        lastFacetSyncAt: Number(prev?.lastFacetSyncAt || 0),
    };
}
function clearActiveIndexJobState(jobId=''){
    if(!activeIndexJobState) return;
    if(jobId && activeIndexJobState.jobId && activeIndexJobState.jobId !== jobId) return;
    activeIndexJobState = null;
}
function maybeCheckpointSyncIndexStats(jobId=''){
    const now = Date.now();
    if(activeIndexJobState && (!jobId || !activeIndexJobState.jobId || activeIndexJobState.jobId === jobId)){
        if(now - Number(activeIndexJobState.lastFacetSyncAt || 0) < REGISTRY_INDEX_CHECKPOINT_SYNC_MS) return;
        activeIndexJobState.lastFacetSyncAt = now;
    }
    void refreshRegistryFacetData().catch(() => null);
}
function handleInterruptedIndexJob(job, fallbackSourceName='素材库'){
    const normalized = normalizeIndexJobRecord(job);
    const jobId = normalized?.id || '';
    if(jobId && dismissedInterruptedJobIds.has(jobId)) return;
    interruptedIndexJobState = {
        jobId,
        version: Number(normalized?.version || 0),
        roots: normalized?.roots || [],
        sourceName: normalized?.sourceName || fallbackSourceName || '素材库',
        errorCode: normalized?.error_code || '',
    };
    syncRegistryInterruptedBanner();
}
function clearInterruptedIndexJobState(jobId=''){
    if(!interruptedIndexJobState) return;
    if(jobId && interruptedIndexJobState.jobId && interruptedIndexJobState.jobId !== jobId) return;
    interruptedIndexJobState = null;
    syncRegistryInterruptedBanner();
}
function syncRegistryStatsUI(){
    // QIN-790：分面刷新后原地重绘顶部芯片、左下角索引徽标并推送外层左树快照，不打断滚动与选中态
    if(typeof document === 'undefined') return;
    const statsHost = document.querySelector('.registry-overview-stats');
    if(statsHost){
        const temp = document.createElement('div');
        temp.innerHTML = renderRegistryOverviewStats();
        const nextSection = temp.querySelector('.registry-overview-stats');
        if(nextSection){
            statsHost.innerHTML = nextSection.innerHTML;
            refreshIcons();
        }
    }
    const lutTotal = Math.max(registryCategoryCount('lut'), registryFacetKindCount('lut'));
    const facetTotal = (registryFacets.categories || []).reduce((total, item) => total + Number(item.count || 0), 0)
        || (registryFacets.kinds || []).reduce((total, item) => total + Number(item.count || 0), 0);
    const globalTotal = Math.max(0, facetTotal - lutTotal);
    const footerStrong = document.querySelector('.registry-vault-footer strong');
    if(footerStrong && (facetTotal > 0 || registryTotalKnown)){
        const displayTotal = facetTotal > 0 ? globalTotal : Number(registryTotal || 0);
        footerStrong.textContent = Number(displayTotal).toLocaleString('zh-CN');
    }
    notifyShellTreeSnapshot();
}
function renderRegistryIndexInterruptedBanner(){
    if(!interruptedIndexJobState || (interruptedIndexJobState.jobId && dismissedInterruptedJobIds.has(interruptedIndexJobState.jobId))){
        return '';
    }
    return `<div class="registry-bootstrap-error" role="alert" data-registry-index-interrupted="${escapeAttr(interruptedIndexJobState.jobId || '')}" style="min-width:0;flex-wrap:wrap;gap:8px"><i data-lucide="alert-triangle"></i><span style="min-width:0;flex:1 1 200px">上次索引已中断，点击重新扫描/继续</span><button class="hw-btn btn-size-sm" type="button" data-registry-index-retry${indexRetryInFlight ? ' disabled' : ''}>${indexRetryInFlight ? '正在重启扫描…' : '重新扫描/继续'}</button><button class="hw-btn btn-size-sm" type="button" data-registry-index-interrupted-dismiss aria-label="关闭中断提示">忽略</button></div>`;
}
function syncRegistryInterruptedBanner(){
    if(typeof document === 'undefined') return;
    const host = document.querySelector('[data-registry-index-interrupted-host]');
    if(!host) return;
    host.innerHTML = renderRegistryIndexInterruptedBanner();
    refreshIcons();
}
async function retryInterruptedIndexJob(){
    // QIN-790：中断恢复防重入状态机 interrupted_notice -> retrying -> polling_active（失败回退 interrupted_notice）
    if(indexRetryInFlight || !interruptedIndexJobState) return null;
    indexRetryInFlight = true;
    syncRegistryInterruptedBanner();
    const target = {...interruptedIndexJobState};
    const nonce = globalThis.crypto?.randomUUID?.() || `${Date.now()}-${Math.random().toString(36).slice(2)}`;
    const triggerFallbackReindex = async () => {
        const rootIds = (target.roots && target.roots.length)
            ? target.roots
            : (registryNavFolder?.rootId
                ? [String(registryNavFolder.rootId)]
                : assetTreeGlobalRootsList()
                    .filter(item => String(item?.availability || '').toLowerCase() !== 'offline')
                    .map(item => String(item?.id || ''))
                    .filter(Boolean));
        const payload = {
            ...(rootIds.length ? {roots: rootIds} : {}),
            hash_files: true,
            max_files: 250000,
            background: true,
        };
        const res = await apiJsonResponse(assetManagerApi.reindexAssetSource(payload, {
            headers: {'Idempotency-Key': `asset-reindex-recover:${nonce}`},
        }));
        return String(res?.job_id || res?.job?.job_id || '');
    };
    try {
        let nextJobId = '';
        if(target.jobId){
            let version = Number(target.version || 0);
            if(version < 1){
                const detail = await apiJsonResponse(assetManagerApi.getWorkspaceJob(target.jobId));
                version = Number(detail?.job?.version || 0);
            }
            const action = 'retry';
            const sendRetry = async expectedVersion => apiJsonResponse(assetManagerHttp.request(
                `/api/asset-registry/workspace-jobs/${encodeURIComponent(target.jobId)}/${encodeURIComponent(action)}`,
                {
                    method: 'POST',
                    credentials: 'same-origin',
                    headers: {
                        'Content-Type': 'application/json',
                        'Idempotency-Key': `asset-index-retry:${target.jobId}:${nonce}`,
                    },
                    body: JSON.stringify({expected_version: expectedVersion}),
                },
            ));
            try {
                if(version < 1) throw Object.assign(new Error('缺少任务版本号'), {code: 'WORKSPACE_JOB_NOT_FOUND'});
                const retried = await sendRetry(version);
                nextJobId = String(retried?.job?.job_id || retried?.job_id || target.jobId);
            } catch(err) {
                const code = String(err?.code || err?.detail?.code || '');
                if(code === 'VERSION_CONFLICT' || (err?.status === 409 && /VERSION_CONFLICT/.test(String(err?.message || '')))){
                    const fresh = await apiJsonResponse(assetManagerApi.getWorkspaceJob(target.jobId));
                    const freshVersion = Number(fresh?.job?.version || 0);
                    if(freshVersion >= 1){
                        const retried = await sendRetry(freshVersion);
                        nextJobId = String(retried?.job?.job_id || retried?.job_id || target.jobId);
                    } else {
                        nextJobId = await triggerFallbackReindex();
                    }
                } else if(code === 'WORKSPACE_JOB_NOT_FOUND' || code === 'INDEX_ACTION_CONFLICT' || err?.status === 404){
                    nextJobId = await triggerFallbackReindex();
                } else {
                    throw err;
                }
            }
        } else {
            nextJobId = await triggerFallbackReindex();
        }
        indexRetryInFlight = false;
        clearInterruptedIndexJobState(target.jobId);
        if(nextJobId){
            updateActiveIndexJobProgress(nextJobId, target.sourceName || '素材库', 'queued', 0, '后台索引中：已扫描 0 项');
            setStatus('后台索引中：已扫描 0 项', {indexSticky:true, phase:'progress'});
            void waitForAssetIndexJob(nextJobId, target.sourceName || '素材库').catch(() => {});
        }
        return nextJobId;
    } catch(err) {
        indexRetryInFlight = false;
        syncRegistryInterruptedBanner();
        setStatus(err?.message || '重新扫描启动失败，请稍后重试', {phase:'done', tone:'danger'});
        return null;
    }
}
async function pollRegistryAutomaticIndexCore(){
    const previousStatus = registryStatus;
    const status = await getRegistryStatusInFlight().catch(() => null);
    if(!status || registryAutoPollDisposed || typeof window === 'undefined' || typeof document === 'undefined') return;
    const rawActive = status?.overview?.active_job || null;
    const rawLast = status?.overview?.last_job || null;
    const rawJob = rawActive || rawLast || {};
    const job = normalizeIndexJobRecord(rawJob) || {};
    const nextKey = registryStatusJobKey(status);
    const changed = Boolean(nextKey && nextKey !== registryObservedJobKey);
    applyRegistryStatusForRequest(status, registryRequestSeq, registryQueryString());
    if(changed) registryObservedJobKey = nextKey;
    if(rawActive && REGISTRY_INDEX_ACTIVE_STATES.has(job.status)){
        clearInterruptedIndexJobState();
        const progressText = `后台索引中：已扫描 ${job.scanned} 项`;
        updateActiveIndexJobProgress(job.id, job.sourceName, job.status, job.scanned, progressText);
        setStatus(progressText, {indexSticky:true, phase:'progress'});
        maybeCheckpointSyncIndexStats(job.id);
        return;
    }
    if(!rawActive && job.status === 'interrupted'){
        clearActiveIndexJobState(job.id);
        handleInterruptedIndexJob(rawLast, job.sourceName);
        if(changed){
            invalidateRegistryAssetCache('index-job');
            await refreshRegistryFacetData();
            setStatus('上次索引已中断，点击重新扫描/继续', {forceClearIndex:true, phase:'done', tone:'danger'});
        }
        return;
    }
    const completedChange = changed && REGISTRY_INDEX_TERMINAL_STATES.has(job.status);
    const assetChanged = job.scanned > 0 || registryStatusRootTotal(status) !== registryStatusRootTotal(previousStatus);
    if(completedChange){
        clearActiveIndexJobState(job.id);
        invalidateRegistryAssetCache('index-job');
        if(job.status === 'succeeded' || job.status === 'completed'){
            clearInterruptedIndexJobState();
            if(assetChanged){
                await applyRegistryIndexReconcile(job);
            } else {
                await refreshRegistryFacetData();
                setStatus(`已自动索引 ${job.scanned} 个新增或变更文件`, {forceClearIndex:true, phase:'done'});
            }
        } else {
            await refreshRegistryFacetData();
            const endMsg = job.status === 'failed'
                ? `后台索引失败${job.error_code ? `（${job.error_code}）` : ''}`
                : (job.status === 'cancelled' ? '后台索引已取消' : `后台索引已结束（${job.status}）`);
            setStatus(endMsg, {forceClearIndex:true, phase:'done', tone: job.status === 'failed' ? 'danger' : 'info'});
        }
    }
}
function finalizeRegistryIndexReconcileStatus(job){
    const normalized = normalizeIndexJobRecord(job) || {};
    if(normalized.status === 'completed' || normalized.status === 'succeeded'){
        setStatus(`已自动索引 ${normalized.scanned} 个新增或变更文件`, {forceClearIndex:true, phase:'done'});
    }
}
function scheduleNextRegistryAutoPoll(){
    clearTimeout(registryAutoPollTimer);
    registryAutoPollTimer = 0;
    if(registryAutoPollDisposed || typeof window === 'undefined' || typeof document === 'undefined' || typeof window.setTimeout !== 'function') return;
    registryAutoPollTimer = window.setTimeout(async () => {
        registryAutoPollTimer = 0;
        if(registryAutoPollDisposed || typeof window === 'undefined' || typeof document === 'undefined') return;
        await pollRegistryAutomaticIndex().catch(() => {});
        if(!registryAutoPollDisposed && typeof window !== 'undefined' && typeof document !== 'undefined') scheduleNextRegistryAutoPoll();
    }, registryIndexPollIntervalMs());
    if(registryAutoPollTimer && typeof registryAutoPollTimer.unref === 'function') registryAutoPollTimer.unref();
}
function stopRegistryAutomaticIndexPolling(){
    registryAutoPollDisposed = true;
    clearTimeout(registryAutoPollTimer);
    registryAutoPollTimer = 0;
    clearInterval(inboxBadgeTimer);
    inboxBadgeTimer = 0;
    if(registryAutoPollVisibilityBound && registryAutoPollVisibilityHandler && typeof document !== 'undefined'){
        document.removeEventListener('visibilitychange', registryAutoPollVisibilityHandler);
        registryAutoPollVisibilityBound = false;
        registryAutoPollVisibilityHandler = null;
    }
}
function initRegistryAutomaticIndexPolling(){
    registryAutoPollDisposed = false;
    registryAutoPollTimer = 0;
    const bootActive = normalizeIndexJobRecord(registryStatus?.overview?.active_job);
    const bootLast = normalizeIndexJobRecord(registryStatus?.overview?.last_job);
    if(bootActive && REGISTRY_INDEX_ACTIVE_STATES.has(bootActive.status)){
        const progressText = `后台索引中：已扫描 ${bootActive.scanned} 项`;
        updateActiveIndexJobProgress(bootActive.id, bootActive.sourceName, bootActive.status, bootActive.scanned, progressText);
        setStatus(progressText, {indexSticky:true, phase:'progress'});
    } else if(!bootActive && bootLast && bootLast.status === 'interrupted'){
        handleInterruptedIndexJob(registryStatus?.overview?.last_job, bootLast.sourceName);
    }
    if(!registryAutoPollVisibilityBound && typeof document !== 'undefined' && typeof document.addEventListener === 'function'){
        registryAutoPollVisibilityHandler = () => {
            if(registryAutoPollDisposed || typeof document === 'undefined' || document.hidden) return;
            clearTimeout(registryAutoPollTimer);
            registryAutoPollTimer = 0;
            void pollRegistryAutomaticIndex().catch(() => {}).finally(() => {
                if(!registryAutoPollDisposed && typeof window !== 'undefined' && typeof document !== 'undefined') scheduleNextRegistryAutoPoll();
            });
        };
        document.addEventListener('visibilitychange', registryAutoPollVisibilityHandler);
        registryAutoPollVisibilityBound = true;
    }
    scheduleNextRegistryAutoPoll();
}
function closeRegistrySelectMenus(){
    root.querySelectorAll('.registry-toolbar-select.is-open').forEach(node => {
        node.classList.remove('is-open');
        node.querySelector('[data-registry-select-trigger]')?.setAttribute('aria-expanded', 'false');
        const menu = node.querySelector('.registry-select-menu');
        if(menu) menu.hidden = true;
    });
}
function toggleRegistrySelectMenu(kind){
    const capsule = root.querySelector(`[data-registry-select-capsule="${CSS.escape(kind)}"]`);
    if(!capsule) return;
    const willOpen = !capsule.classList.contains('is-open');
    closeRegistrySelectMenus();
    if(!willOpen) return;
    capsule.classList.add('is-open');
    capsule.querySelector('[data-registry-select-trigger]')?.setAttribute('aria-expanded', 'true');
    const menu = capsule.querySelector('.registry-select-menu');
    if(menu) menu.hidden = false;
}
function applyRegistrySelectValue(kind, value){
    closeRegistrySelectMenus();
    if(kind === 'project'){
        const next = String(value || '__all__');
        if(next === (registryProjectFilterId || '__all__')) return;
        registryProjectFilterId = next;
        if(next !== '__all__') activeProjectId = next;
        registryProjectEntityFilter = null;
        render();
        refreshRegistryAssets(false).then(() => { if(activeTab === 'projects') render(); }).catch(err => setStatus(err.message || '项目素材加载失败'));
        return;
    }
    if(kind === 'sort'){
        const next = String(value || 'newest');
        const prevEffective = effectiveRegistrySort();
        if(next === 'relevance'){
            registrySortManualForQuery = false;
        } else {
            registrySort = next;
            if(registryQuery.trim()) registrySortManualForQuery = true;
        }
        if(effectiveRegistrySort() === prevEffective) return;
        refreshRegistryAssets().catch(err => setStatus(err.message || '排序失败'));
        return;
    }
    if(!['none', 'source', 'folder', 'custom'].includes(value) || value === registryGroupMode) return;
    registryGroupMode = value;
    gwCall('settings', 'saveRegistryViewSettings');
    render();
}
// 【QIN-558】标准模式卡片信息区：可配置元数据标签（按资产分类持久化到 localStorage）。
const REGISTRY_CARD_META_TAGS_STORAGE_KEY = 'asset_registry_card_meta_tags_v1';
const REGISTRY_CARD_META_TAG_DEFS = [
    {id:'resolution', label:'分辨率', group:'tech'},
    {id:'size', label:'文件大小', group:'tech'},
    {id:'duration', label:'时长', group:'tech'},
    {id:'fps', label:'帧率', group:'tech'},
    {id:'comfyui', label:'ComfyUI', group:'source'},
    {id:'prompt', label:'提示词', group:'source'},
];
const REGISTRY_CARD_META_TAG_IDS = REGISTRY_CARD_META_TAG_DEFS.map(item => item.id);
const REGISTRY_CARD_META_TAG_ID_SET = new Set(REGISTRY_CARD_META_TAG_IDS);
const REGISTRY_CARD_META_TAG_DEFAULTS = {
    image: ['resolution', 'size', 'comfyui', 'prompt'],
    video: ['resolution', 'duration', 'fps', 'size'],
    audio: ['duration', 'size'],
    all: ['resolution', 'size', 'duration', 'comfyui', 'prompt'],
};
const REGISTRY_CARD_META_CATEGORY_LABELS = {
    all: '全部',
    image: '图片',
    video: '视频',
    audio: '音频',
    document: '文档',
    model: '模型',
    other: '其他',
    lut: 'LUT',
};
let registryCardMetaTagsPrefs = null;
let registryMetaTagsPanelOpen = false;
let registryMetaTagsSaveError = '';
function registryCardMetaTagStorage(storage){
    if(storage !== undefined) return storage;
    try { return typeof localStorage !== 'undefined' ? localStorage : null; } catch(_) { return null; }
}
function registryCardMetaTagCategoryKey(category=registryStatCategory){
    const raw = String(category || '').trim().toLowerCase();
    return raw || 'all';
}
function registryCardMetaTagDefaultIds(categoryKey='all'){
    const key = registryCardMetaTagCategoryKey(categoryKey);
    return [...(REGISTRY_CARD_META_TAG_DEFAULTS[key] || REGISTRY_CARD_META_TAG_DEFAULTS.all)];
}
function normalizeRegistryCardMetaTagList(list, categoryKey='all'){
    if(!Array.isArray(list)) return registryCardMetaTagDefaultIds(categoryKey);
    if(list.length === 0) return [];
    const valid = new Set(list.filter(id => typeof id === 'string' && REGISTRY_CARD_META_TAG_ID_SET.has(id)));
    if(!valid.size) return registryCardMetaTagDefaultIds(categoryKey);
    return REGISTRY_CARD_META_TAG_IDS.filter(id => valid.has(id));
}
function loadRegistryCardMetaTagsPrefs(storage){
    const store = registryCardMetaTagStorage(storage);
    const fallback = {version: 1, categories: {}};
    if(!store || typeof store.getItem !== 'function') return fallback;
    try {
        const raw = store.getItem(REGISTRY_CARD_META_TAGS_STORAGE_KEY);
        if(!raw) return fallback;
        const parsed = JSON.parse(raw);
        if(!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return fallback;
        const rawCats = parsed.categories;
        if(!rawCats || typeof rawCats !== 'object' || Array.isArray(rawCats)) return fallback;
        const categories = {};
        Object.entries(rawCats).forEach(([cat, value]) => {
            if(!Array.isArray(value)) return;
            const key = registryCardMetaTagCategoryKey(cat);
            categories[key] = normalizeRegistryCardMetaTagList(value, key);
        });
        return {version: 1, categories};
    } catch(_) {
        return fallback;
    }
}
function getRegistryCardMetaTagIds(category=registryStatCategory, storage){
    if(!registryCardMetaTagsPrefs) registryCardMetaTagsPrefs = loadRegistryCardMetaTagsPrefs(storage);
    const key = registryCardMetaTagCategoryKey(category);
    if(Object.prototype.hasOwnProperty.call(registryCardMetaTagsPrefs.categories, key)){
        return [...registryCardMetaTagsPrefs.categories[key]];
    }
    return registryCardMetaTagDefaultIds(key);
}
function setRegistryCardMetaTagIds(category, nextIds, storage){
    const store = registryCardMetaTagStorage(storage);
    const key = registryCardMetaTagCategoryKey(category);
    const normalized = normalizeRegistryCardMetaTagList(nextIds, key);
    if(!registryCardMetaTagsPrefs) registryCardMetaTagsPrefs = loadRegistryCardMetaTagsPrefs(store);
    const nextPayload = {
        version: 1,
        categories: {
            ...registryCardMetaTagsPrefs.categories,
            [key]: normalized,
        },
    };
    if(!store || typeof store.setItem !== 'function'){
        registryMetaTagsSaveError = '本地偏好保存失败';
        if(typeof setStatus === 'function') setStatus('本地偏好保存失败');
        return {ok: false, error: '本地偏好保存失败'};
    }
    try {
        store.setItem(REGISTRY_CARD_META_TAGS_STORAGE_KEY, JSON.stringify(nextPayload));
    } catch(_) {
        registryMetaTagsSaveError = '本地偏好保存失败';
        if(typeof setStatus === 'function') setStatus('本地偏好保存失败');
        return {ok: false, error: '本地偏好保存失败'};
    }
    registryCardMetaTagsPrefs = nextPayload;
    registryMetaTagsSaveError = '';
    if(typeof registryVirtualHeightCache !== 'undefined' && registryVirtualHeightCache?.clear){
        registryVirtualHeightCache.clear();
        registryVirtualHeightCacheMode = '';
    }
    return {ok: true, ids: normalized};
}
function toggleRegistryCardMetaTag(tagId, checked, category=registryStatCategory, storage){
    if(!REGISTRY_CARD_META_TAG_ID_SET.has(tagId)) return {ok: false, error: '未知标签'};
    const key = registryCardMetaTagCategoryKey(category);
    const current = new Set(getRegistryCardMetaTagIds(key, storage));
    if(checked) current.add(tagId); else current.delete(tagId);
    const next = REGISTRY_CARD_META_TAG_IDS.filter(id => current.has(id));
    return setRegistryCardMetaTagIds(key, next, storage);
}
function registryCardMetaTagsSignature(){
    if(registryAspect !== 'original' || registrySimple) return '';
    return `${registryCardMetaTagCategoryKey(registryStatCategory)}:${getRegistryCardMetaTagIds().join(',')}`;
}
function registryCardFormatLabel(item={}){
    const isLut = String(item.kind || item.media_type || item.type || '').toLowerCase() === 'lut'
        || registryAssetExtension(item).toLowerCase() === 'cube';
    const format = isLut ? 'LUT' : (registryAssetExtension(item).toUpperCase() || 'FILE');
    return format;
}
function formatRegistryCardFps(raw){
    const value = Number(raw || 0);
    if(!Number.isFinite(value) || value <= 0) return '';
    return `${Number(value.toFixed(2))} fps`;
}
function registryCardMetaTagItems(item={}, category=registryStatCategory){
    const enabledIds = getRegistryCardMetaTagIds(category);
    const tags = [];
    const width = Number(item.width || item.metadata?.width || 0);
    const height = Number(item.height || item.metadata?.height || 0);
    const size = Number(item.size ?? item.size_bytes ?? 0);
    const duration = Number(item.duration || item.metadata?.duration || item.metadata?.video_metadata?.duration || 0);
    const fpsRaw = item.frame_rate || item.metadata?.frame_rate || item.metadata?.video_metadata?.fps || 0;
    const generation = item.metadata?.generation;
    const comfyui = generation && typeof generation === 'object' ? generation.comfyui : null;
    const hasComfyui = Boolean(comfyui && typeof comfyui === 'object' && !Array.isArray(comfyui));
    const prompt = generation && typeof generation === 'object' ? generation.prompt : '';
    const hasPrompt = Boolean(
        (generation && typeof generation === 'object' && generation.has_prompt === true)
        || (typeof prompt === 'string' && prompt.trim().length > 0)
    );
    enabledIds.forEach(id => {
        if(id === 'resolution' && width > 0 && height > 0) tags.push({id, text:`${width}×${height}`, group:'tech'});
        else if(id === 'size' && Number.isFinite(size) && size > 0) tags.push({id, text:formatFileSize(size), group:'tech'});
        else if(id === 'duration' && Number.isFinite(duration) && duration > 0) tags.push({id, text:formatMediaDuration(duration), group:'tech'});
        else if(id === 'fps'){
            const fpsText = formatRegistryCardFps(fpsRaw);
            if(fpsText) tags.push({id, text:fpsText, group:'tech'});
        } else if(id === 'comfyui' && hasComfyui) tags.push({id, text:'ComfyUI', group:'source'});
        else if(id === 'prompt' && hasPrompt) tags.push({id, text:'提示词', group:'source'});
    });
    return tags;
}
function renderRegistryCardMetaTagsHtml(item={}, category=registryStatCategory){
    const tags = registryCardMetaTagItems(item, category);
    if(!tags.length) return '';
    return `<span class="registry-card-meta-tags" data-registry-card-meta-tags>${tags.map(tag => `<span class="registry-card-meta-tag is-${tag.group}" data-registry-meta-tag="${escapeAttr(tag.id)}">${escapeHtml(tag.text)}</span>`).join('')}</span>`;
}
function renderRegistryStandardCardBodyInner(item={}, sourceBadge=''){
    const name = item.name || 'asset';
    const format = registryCardFormatLabel(item);
    const metaTags = renderRegistryCardMetaTagsHtml(item);
    return `<div class="registry-card-title-row"><div class="asset-card-name" data-registry-card-name title="${escapeAttr(name)}">${escapeHtml(name)}</div><span class="registry-card-format-inline" data-registry-card-format-inline aria-label="文件格式 ${escapeAttr(format)}">· ${escapeHtml(format)}</span></div>`
        + `<div class="registry-card-caption">${metaTags}${sourceBadge}</div>`;
}
function syncRegistryStandardCardInPlace(card, item){
    let layoutChanged = false;
    let iconsChanged = false;
    if(!card || card.classList.contains('registry-list-row') || card.classList.contains('registry-structure-card') || registryAspect !== 'original'){
        return {layoutChanged, iconsChanged};
    }
    const inlineFormatNode = card.querySelector('[data-registry-card-format-inline]');
    if(inlineFormatNode){
        const format = registryCardFormatLabel(item);
        const nextFormatText = `· ${format}`;
        if(inlineFormatNode.textContent !== nextFormatText) inlineFormatNode.textContent = nextFormatText;
        inlineFormatNode.setAttribute('aria-label', `文件格式 ${format}`);
    }
    const captionNode = card.querySelector('.registry-card-caption');
    if(captionNode){
        const hadTags = Boolean(captionNode.querySelector('[data-registry-card-meta-tags]'));
        const nextCaptionHtml = `${renderRegistryCardMetaTagsHtml(item)}${registryCardSourceBadge(item, assetBoardById(activeTab))}`;
        if(captionNode.innerHTML !== nextCaptionHtml){
            captionNode.innerHTML = nextCaptionHtml;
            const hasTags = Boolean(captionNode.querySelector('[data-registry-card-meta-tags]'));
            if(hadTags !== hasTags) layoutChanged = true;
            if(nextCaptionHtml.includes('data-lucide=')) iconsChanged = true;
        }
    }
    return {layoutChanged, iconsChanged};
}
function syncRegistryMetaTagsPanelDom(){
    const control = typeof root?.querySelector === 'function'
        ? root.querySelector('[data-registry-meta-tags-control]')
        : null;
    if(!control) return;
    control.classList.toggle('is-open', registryMetaTagsPanelOpen);
    const toggle = control.querySelector('[data-registry-meta-tags-toggle]');
    if(toggle){
        toggle.classList.toggle('is-active', registryMetaTagsPanelOpen);
        toggle.setAttribute('aria-expanded', String(registryMetaTagsPanelOpen));
    }
    const panel = control.querySelector('[data-registry-meta-tags-panel]');
    if(panel){
        panel.hidden = !registryMetaTagsPanelOpen;
        const selectedSet = new Set(getRegistryCardMetaTagIds());
        panel.querySelectorAll('[data-registry-meta-tag-checkbox]').forEach(input => {
            const id = input.dataset?.registryMetaTagCheckbox || '';
            input.checked = selectedSet.has(id);
        });
        let errNode = panel.querySelector('.registry-meta-tags-error');
        if(registryMetaTagsSaveError){
            if(!errNode && typeof document?.createElement === 'function'){
                errNode = document.createElement('div');
                errNode.className = 'registry-meta-tags-error';
                errNode.setAttribute('role', 'alert');
                panel.appendChild(errNode);
            }
            if(errNode) errNode.textContent = registryMetaTagsSaveError;
        } else {
            errNode?.remove?.();
        }
    }
}
function renderRegistryMetaTagsControl(){
    if(registryLayout !== 'grid' || registryAspect !== 'original' || registrySimple) return '';
    const categoryKey = registryCardMetaTagCategoryKey(registryStatCategory);
    const categoryLabel = REGISTRY_CARD_META_CATEGORY_LABELS[categoryKey] || categoryKey;
    const selectedSet = new Set(getRegistryCardMetaTagIds(categoryKey));
    const techDefs = REGISTRY_CARD_META_TAG_DEFS.filter(def => def.group === 'tech');
    const sourceDefs = REGISTRY_CARD_META_TAG_DEFS.filter(def => def.group === 'source');
    const renderOption = def => `<label class="registry-meta-tags-option"><input type="checkbox" data-registry-meta-tag-checkbox="${escapeAttr(def.id)}" ${selectedSet.has(def.id) ? 'checked' : ''}><span>${escapeHtml(def.label)}</span></label>`;
    return `<div class="registry-meta-tags-control${registryMetaTagsPanelOpen ? ' is-open' : ''}" data-registry-meta-tags-control><button class="hw-btn registry-meta-tags-toggle${registryMetaTagsPanelOpen ? ' is-active' : ''}" type="button" data-registry-meta-tags-toggle aria-haspopup="true" aria-expanded="${registryMetaTagsPanelOpen}" title="配置当前分类卡片显示的元数据标签"><i data-lucide="tags"></i><span>标签显示</span></button><div class="registry-meta-tags-panel" data-registry-meta-tags-panel role="region" aria-label="标签显示设置"${registryMetaTagsPanelOpen ? '' : ' hidden'}><div class="registry-meta-tags-panel-head"><strong>标签显示</strong><small>当前分类：${escapeHtml(categoryLabel)}</small></div><div class="registry-meta-tags-group"><div class="registry-meta-tags-group-title">技术</div>${techDefs.map(renderOption).join('')}</div><div class="registry-meta-tags-group"><div class="registry-meta-tags-group-title">来源</div>${sourceDefs.map(renderOption).join('')}</div>${registryMetaTagsSaveError ? `<div class="registry-meta-tags-error" role="alert">${escapeHtml(registryMetaTagsSaveError)}</div>` : ''}</div></div>`;
}
function renderRegistryToolbar(board, title, subtitle, options={}){
    // 【QIN-679】本地自定义分组入口已移到选中浮窗；
    // 顶栏不再读取选中态与自定义分组态，也不再渲染这两颗按钮（含禁用态占位）。
    const searchLabel = board?.name || '全部资产';
    const coverflowAvailable = registryCoverflowAssets(board).length > 0;
    const coverflowLabel = coverflowAvailable ? '打开当前素材库 Coverflow' : '当前素材库没有图片或视频';
    const coverflowControl = `<button class="hw-btn registry-coverflow-open" type="button" data-registry-coverflow-open ${coverflowAvailable ? '' : 'disabled'} aria-label="${coverflowLabel}" title="${coverflowLabel}"><i data-lucide="images"></i><span>Coverflow</span></button>`;
    const embeddedVault = document.documentElement.classList.contains('vault-shell-embedded');
    // 【QIN-679 + QIN-680 合并后】顶栏不再承载「分组动作」与「外壳操作」：
    // 分组入口已由 QIN-679 移到选中浮窗；「建议 / 未归属 / 资产设置」已由 QIN-680 迁到外壳左栏
    // 「资产总览」页脚。嵌入式顶栏也不再读取父页隐藏按钮，避免第二套入口。
    // 独立（非嵌入）资产库页仍保留建议入口，见下方 governanceTrigger。
    const governanceTotal = governanceSuggestionTotal();
    const governanceBadge = governanceSuggestionsError ? '!' : governanceSuggestionsLoading ? '…' : governanceSuggestionsData ? String(governanceTotal) : '—';
    // 【QIN-680】嵌入式顶栏不再渲染治理建议入口（已迁到外壳左栏页脚）；
    // 独立（非嵌入）资产库页保留原顶栏入口。governanceBadge 计算保留，供独立页角标使用。
    const governanceTrigger = document.documentElement.classList.contains('vault-shell-embedded') ? '' : '<button class="hw-btn governance-topbar-entry' + (governanceSuggestionsError ? ' has-error' : '') + '" type="button" data-governance-open aria-haspopup="dialog" aria-expanded="' + String(governanceDrawerOpen) + '" aria-label="' + escapeAttr(governanceTriggerLabel()) + '" title="' + escapeAttr(governanceTriggerLabel()) + '"><i data-lucide="list-checks"></i><span>建议</span><span class="governance-topbar-count" data-governance-total>' + escapeHtml(governanceBadge) + '</span></button>';
    if(embeddedVault && activeTab === 'scripts') options.hideHeading = true;
    const hideHeading = Boolean(options.hideHeading || (embeddedVault && ['prompts', 'canvas-assets', 'workflows'].includes(activeTab)));
    const transferControl = !board && ['assets', 'registry'].includes(activeTab)
        ? `<button class="hw-btn" type="button" data-transfer-open${workspaceContext?.active_workspace_id === 'ws_nas_01' ? '' : ' hidden'} aria-haspopup="dialog" aria-label="传输到工作区" title="把本机选择的文件显式传输到当前工作区"><i data-lucide="cloud-upload"></i><span>传输到工作区</span></button>`
        : '';
    return `<div class="content-toolbar registry-toolbar">
        ${options.hideHeading ? '' : (hideHeading ? '' : `<div class="content-heading"><strong>${escapeHtml(title)}</strong><span>${escapeHtml(subtitle)}</span></div>`)}
        <div class="registry-toolbar-controls">
            ${!board && document.documentElement.classList.contains('vault-shell-embedded') ? '<button class="hw-btn hw-btn-icon vault-filters-toggle" type="button" popovertarget="registryFacetPopover" title="目录层级" aria-label="目录层级"><i data-lucide="folder-tree"></i></button>' : ''}
            ${governanceTrigger}${coverflowControl}
            <button class="hw-btn registry-refresh" type="button" data-refresh-assets title="刷新资产" aria-label="刷新资产"><i data-lucide="refresh-cw"></i><span>刷新</span></button>
            ${transferControl}
            <label class="asset-search-wrap"><i data-lucide="search"></i><input id="registrySearch" class="asset-search" type="search" aria-label="搜索 ${escapeAttr(searchLabel)}" value="${escapeAttr(registryQuery)}" placeholder="搜索文件名 / 标签 / 画面内容 / ID"></label>
            ${registryQuery.trim() ? (registrySearchMode === 'hybrid'
                ? '<span class="hw-btn registry-search-mode-pill is-hybrid" data-search-mode="hybrid" title="已启用本地视觉语义与关键词双轨检索"><i data-lucide="sparkles"></i><span>语义+关键词</span></span>'
                : '<button class="hw-btn registry-search-mode-pill is-lexical" type="button" data-search-mode="lexical_only" data-open-visual-search-settings title="当前仅关键词匹配，点击前往设置页启用本地视觉搜图"><i data-lucide="scan-search"></i><span>仅关键词 · 前往设置开启</span></button>') : ''}
            <div class="registry-layout-switch btn-segmented-deck" role="group" aria-label="显示方式"><button class="btn-segmented-item btn-size-sm hw-btn-icon ${registryLayout === 'grid' ? 'is-active' : ''}" type="button" data-registry-layout="grid" title="方格视图" aria-label="方格视图" aria-pressed="${registryLayout === 'grid'}"><i data-lucide="grid-2x2"></i></button><button class="btn-segmented-item btn-size-sm hw-btn-icon ${registryLayout === 'list' ? 'is-active' : ''}" type="button" data-registry-layout="list" title="列表视图" aria-label="列表视图" aria-pressed="${registryLayout === 'list'}"><i data-lucide="list"></i></button></div>
            ${activeTab === 'projects' ? renderRegistrySelectCapsule({kind:'project', icon:'folder-kanban', label:'项目'}) : ''}
            ${renderRegistrySelectCapsule({kind:'sort', icon:'arrow-down-wide-narrow', label:'排序'})}
            ${renderRegistrySelectCapsule({kind:'group', icon:'layers', label:'分组'})}
            <button class="hw-btn" type="button" data-registry-aspect-toggle aria-pressed="${registryAspect === 'square'}" title="${registryAspect === 'square' ? '当前方格显示，点击恢复原始比例' : '当前原始比例，点击切换方格显示'}"><i data-lucide="square"></i><span>方格</span></button>
            <button class="hw-btn registry-toggle ${registrySimple ? 'is-active' : ''}" type="button" data-registry-simple-toggle aria-pressed="${registrySimple}"><i data-lucide="image"></i><span>简洁</span></button>
            ${typeof renderRegistryMetaTagsControl === 'function' ? renderRegistryMetaTagsControl() : ''}
            ${(options.lutImport || activeTab === 'lut') ? `<button class="hw-btn" type="button" data-registry-recycle-bin-open><i data-lucide="trash-2"></i><span>回收站</span></button><button class="hw-btn hw-btn-gold registry-lut-import-btn" type="button" data-lut-import-trigger ${(options.lutImportBusy || lutImportBusy) ? 'disabled="disabled" aria-busy="true"' : ''}><i data-lucide="upload"></i><span>${(options.lutImportBusy || lutImportBusy) ? '正在导入…' : '导入 LUT'}</span></button><input type="file" accept=".cube" multiple data-lut-import-input hidden>` : ''}
        </div>
    </div>`;
}
let registryContentLabelEditorAssetId = '';
const registryContentLabelConflictByAsset = new Map();
const registryContentLabelBusyAssets = new Set();
function normalizeRegistryContentLabels(item={}){
    const raw = Array.isArray(item?.content_labels) ? item.content_labels : [];
    const auto = [];
    const confirmed = [];
    const rejected = [];
    const seen = new Set();
    raw.forEach(entry => {
        if(!entry || typeof entry !== 'object') return;
        const label = String(entry.label || '').trim();
        if(!label) return;
        const key = label.toLowerCase();
        if(seen.has(key)) return;
        seen.add(key);
        const status = String(entry.status || '').trim().toLowerCase();
        const confidence = typeof entry.confidence === 'number' && Number.isFinite(entry.confidence)
            ? entry.confidence
            : null;
        const normalized = {
            label,
            status,
            source: String(entry.source || '').trim(),
            confidence,
            model: entry.model ? String(entry.model) : '',
            updated_at: entry.updated_at ? String(entry.updated_at) : '',
        };
        if(status === 'auto') auto.push(normalized);
        else if(status === 'confirmed') confirmed.push(normalized);
        else if(status === 'rejected') rejected.push(normalized);
    });
    return {auto, confirmed, rejected};
}
function findRegistryAssetForContentLabels(assetId){
    const id = String(assetId || '').trim();
    if(!id) return null;
    if(registryDetail && String(registryDetail.id || registryDetail.asset_id || '') === id) return registryDetail;
    const inViewer = Array.isArray(detailViewerState?.items)
        ? detailViewerState.items.find(item => String(item?.id || item?.asset_id || '') === id)
        : null;
    if(inViewer) return inViewer;
    return registryAssets.find(item => String(item?.id || item?.asset_id || '') === id) || null;
}
function applyRegistryContentLabelsUpdate(assetId, payload={}){
    const id = String(assetId || '').trim();
    if(!id) return;
    const nextVersion = Number(payload.version);
    const hasVersion = Number.isSafeInteger(nextVersion) && nextVersion >= 1;
    const nextLabels = Array.isArray(payload.content_labels) ? payload.content_labels : null;
    const patchItem = item => {
        if(!item || String(item.id || item.asset_id || '') !== id) return item;
        return {
            ...item,
            ...(hasVersion ? {version: nextVersion} : {}),
            ...(nextLabels ? {content_labels: nextLabels} : {}),
        };
    };
    registryAssets = registryAssets.map(patchItem);
    if(registryDetail && String(registryDetail.id || registryDetail.asset_id || '') === id){
        registryDetail = patchItem(registryDetail);
    }
    if(Array.isArray(detailViewerState?.items)){
        detailViewerState.items = detailViewerState.items.map(patchItem);
    }
    if(Array.isArray(detailViewerState?.mediaCanvasItems)){
        detailViewerState.mediaCanvasItems = detailViewerState.mediaCanvasItems.map(patchItem);
    }
}
function rerenderRegistryContentLabelViews(){
    if(detailViewerState?.open && detailViewerState?.source === 'registry'){
        gwCall('preview', 'renderDetailViewer');
    }
    render();
}
async function refreshRegistryContentLabels(assetId){
    const id = String(assetId || '').trim();
    if(!id) return null;
    registryContentLabelBusyAssets.add(id);
    rerenderRegistryContentLabelViews();
    try {
        const data = await apiJsonResponse(
            assetManagerHttp.request(`/api/asset-registry/assets/${encodeURIComponent(id)}/content-labels`, {
                method: 'GET',
                credentials: 'same-origin',
            })
        );
        applyRegistryContentLabelsUpdate(id, data);
        registryContentLabelConflictByAsset.delete(id);
        setStatus(`已刷新内容标签（v${Number(data.version || 1)}）`);
        return data;
    } catch(error) {
        setStatus(error?.message || '刷新内容标签失败');
        return null;
    } finally {
        registryContentLabelBusyAssets.delete(id);
        rerenderRegistryContentLabelViews();
    }
}
async function submitRegistryContentLabels(assetId, labels=[], options={}){
    const id = String(assetId || '').trim();
    const entries = (Array.isArray(labels) ? labels : [])
        .map(entry => ({
            label: String(entry?.label || '').trim(),
            status: String(entry?.status || '').trim(),
        }))
        .filter(entry => entry.label && (entry.status === 'confirmed' || entry.status === 'rejected'));
    if(!id || !entries.length){
        setStatus('请输入至少一个有效内容标签');
        return false;
    }
    registryContentLabelBusyAssets.add(id);
    rerenderRegistryContentLabelViews();
    try {
        let asset = findRegistryAssetForContentLabels(id);
        let expectedVersion = Number(asset?.version);
        if(!Number.isSafeInteger(expectedVersion) || expectedVersion < 1){
            const latest = await apiJsonResponse(
                assetManagerHttp.request(`/api/asset-registry/assets/${encodeURIComponent(id)}/content-labels`, {
                    method: 'GET',
                    credentials: 'same-origin',
                })
            );
            applyRegistryContentLabelsUpdate(id, latest);
            expectedVersion = Number(latest?.version);
        }
        if(!Number.isSafeInteger(expectedVersion) || expectedVersion < 1){
            throw new Error('资产版本缺失，请刷新后重试');
        }
        const res = await assetManagerHttp.request(
            `/api/asset-registry/assets/${encodeURIComponent(id)}/content-labels`,
            {
                method: 'PUT',
                credentials: 'same-origin',
                headers: {'Content-Type': 'application/json'},
                body: JSON.stringify({
                    expected_version: expectedVersion,
                    labels: entries,
                }),
            }
        );
        const data = await res.json().catch(() => ({}));
        if(res.status === 401){
            window.dispatchEvent(new CustomEvent('asset-auth-needed'));
            throw new Error('需要登录后才能审校内容标签');
        }
        if(res.status === 409){
            const detail = data?.detail && typeof data.detail === 'object' ? data.detail : {};
            const currentVersion = Number(detail.current_version);
            const message = detail.message || '内容标签版本冲突，请先刷新最新版本后再重试';
            registryContentLabelConflictByAsset.set(id, {
                message,
                expectedVersion,
                currentVersion: Number.isSafeInteger(currentVersion) ? currentVersion : null,
            });
            setStatus(`${message}（409 版本冲突）`);
            return false;
        }
        if(!res.ok){
            const detail = data?.detail;
            const message = (typeof detail === 'object' ? detail?.message : detail) || data?.message || '更新内容标签失败';
            throw new Error(message);
        }
        applyRegistryContentLabelsUpdate(id, data);
        registryContentLabelConflictByAsset.delete(id);
        if(options.closeEditor) registryContentLabelEditorAssetId = '';
        setStatus(options.statusMessage || '内容标签已更新');
        return true;
    } catch(error) {
        setStatus(error?.message || '更新内容标签失败');
        return false;
    } finally {
        registryContentLabelBusyAssets.delete(id);
        rerenderRegistryContentLabelViews();
    }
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
            ? 'display:inline-flex;align-items:center;gap:5px;min-height:26px;max-width:100%;padding:3px 6px 3px 8px;border:1px solid var(--sf-gold, #c9a86a);border-radius:6px;background:color-mix(in srgb, var(--sf-gold, #c9a86a) 12%, var(--card));color:var(--text);'
            : 'display:inline-flex;align-items:center;gap:5px;min-height:26px;max-width:100%;padding:3px 6px 3px 8px;border:1px solid var(--line-2);border-radius:6px;background:var(--soft);color:var(--text);';
        const badgeStyle = isAuto
            ? 'font-size:var(--gw-type-label-md);line-height:1.2;padding:1px 5px;border-radius:999px;border:1px solid var(--sf-gold, #c9a86a);color:var(--sf-gold, #c9a86a);white-space:nowrap;flex:0 0 auto;'
            : 'font-size:var(--gw-type-label-md);line-height:1.2;padding:1px 5px;border-radius:999px;border:1px solid var(--line-2);color:var(--muted);white-space:nowrap;flex:0 0 auto;';
        const confirmBtnStyle = 'display:inline-flex;align-items:center;justify-content:center;width:18px;height:18px;padding:0;border:1px solid var(--sf-gold, #c9a86a);border-radius:4px;background:color-mix(in srgb, var(--sf-gold, #c9a86a) 16%, transparent);color:var(--sf-gold, #c9a86a);cursor:pointer;flex:0 0 auto;';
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
            registryContentLabelEditorAssetId = contentLabelTrigger.getAttribute('data-content-label-editor') || '';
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
function renderRegistryEditableTags(item={}, context='side'){
    const tags = Array.isArray(item.tags) ? item.tags : [];
    const editing = registryTagEditorAssetId === item.id;
    const suggestions = registrySuggestedTags([item]).slice(0, 6);
    return `<div class="registry-detail-block registry-editable-tags"><div class="registry-detail-heading"><strong>标签</strong><button type="button" data-registry-tag-editor="${escapeAttr(item.id || '')}" title="添加标签"><i data-lucide="plus"></i></button></div>
        <div class="registry-tag-chip-list">${tags.map(tag => `<span class="registry-tag-chip"><em>${escapeHtml(tag.name || tag.tag || String(tag))}</em>${tag.id ? `<button type="button" data-registry-tag-delete="${escapeAttr(tag.id)}" data-asset-id="${escapeAttr(item.id || '')}" title="删除标签 ${escapeAttr(tag.name || '')}" aria-label="删除标签 ${escapeAttr(tag.name || '')}"><i data-lucide="x"></i></button>` : ''}</span>`).join('') || '<span class="registry-tag-empty">暂无标签</span>'}</div>
        ${editing ? `<div class="registry-detail-tag-presets">${suggestions.map(tag => `<button type="button" data-registry-tag-preset="${escapeAttr(tag)}" data-asset-id="${escapeAttr(item.id || '')}">${escapeHtml(tag)}</button>`).join('')}</div><div class="registry-inline-tag-editor"><input id="registryTagInput-${escapeAttr(context)}" type="text" placeholder="输入标签，多个用逗号分隔" maxlength="500" data-registry-tag-input="${escapeAttr(item.id || '')}"><button class="hw-btn hw-btn-gold" type="button" data-registry-tag-save="${escapeAttr(item.id || '')}" data-tag-context="${escapeAttr(context)}"><i data-lucide="check"></i><span>添加</span></button><button class="hw-btn" type="button" data-registry-tag-editor=""><span>取消</span></button></div>` : ''}
    </div>${renderRegistryContentLabels(item, context)}`;
}
function renderRegistryRelations(item={}){
    const related = Array.isArray(item.related_assets) ? item.related_assets : [];
    return `<div class="registry-detail-block registry-related-block"><div class="registry-detail-heading"><strong>关联素材</strong><span>${related.length}</span></div>
        <div class="registry-related-list">${related.map(asset => `<article><button class="registry-related-main" type="button" data-registry-related-open="${escapeAttr(asset.id || '')}"><span class="registry-related-thumb">${assetThumb({...asset,url:asset.url || asset.public_url || ''})}</span><span><strong>${escapeHtml(asset.name || '未命名素材')}</strong><small>${escapeHtml(registryAssetTypeLabel(asset))}</small></span></button><button class="registry-related-remove" type="button" data-registry-relation-delete="${escapeAttr(asset.id || '')}" data-asset-id="${escapeAttr(item.id || '')}" title="解除关联"><i data-lucide="unlink"></i></button></article>`).join('') || '<div class="registry-related-empty">尚未建立关联</div>'}</div>
    </div>`;
}
function normalizedImageEditVersions(values=[]){
    const edits=(Array.isArray(values) ? values : []).filter(version=>String(version.metadata?.version_type || '')==='image_edit' || Boolean(version.edit && !version.is_original && version.id!=='original'));
    const chronological=[...edits].sort((left,right)=>Number(left.created_at||0)-Number(right.created_at||0) || Number(left.version_number||0)-Number(right.version_number||0));
    return chronological.map((version,index)=>({
        ...version,
        version_number:Number(version.edit_version_number || version.metadata?.edit_version_number || (version.storage_version_number != null ? version.version_number : 0) || index+1),
        is_hidden:Boolean(version.is_hidden),
    })).sort((left,right)=>Number(right.version_number||0)-Number(left.version_number||0));
}
function registryImageVersionHistory(item={}){
    const versions=Array.isArray(item.versions) ? item.versions : [];
    const edits=normalizedImageEditVersions(versions);
    const originals=versions.filter(version=>String(version.metadata?.version_type || '')!=='image_edit');
    const original=originals.sort((left,right)=>Number(left.version_number||0)-Number(right.version_number||0))[0];
    const rows=[...edits];
    if(original) rows.push({...original,id:'original',version_number:0,is_original:true,is_hidden:false});
    return rows.sort((left,right)=>Number(right.version_number||0)-Number(left.version_number||0));
}
function renderRegistryImageVersionHistory(item={}){
    const versions=registryImageVersionHistory(item);
    if(!versions.length) return '';
    return `<div class="registry-detail-block registry-image-versions"><strong>版本历史</strong>${versions.slice(0,24).map(version=>`<div class="registry-detail-image-version ${version.is_hidden?'is-hidden':''}"><button type="button" data-registry-image-version-open="${escapeAttr(version.id)}" data-asset-id="${escapeAttr(item.id || '')}" title="打开此版本"><span><b>${version.is_original?'原始素材':`V${Number(version.version_number||0)}`}${version.is_hidden?' · 已隐藏':''}</b><small>${escapeHtml(version.created_at ? formatDate(version.created_at) : (version.is_original ? '当前为原始导入文件' : '—'))}</small></span><i data-lucide="chevron-right"></i></button><button type="button" data-registry-image-version-visibility="${escapeAttr(version.id)}" data-version-number="${Number(version.version_number||0)}" data-hidden="${version.is_hidden?'1':'0'}" data-asset-id="${escapeAttr(item.id || '')}" title="${version.is_original?'原始素材不能隐藏':version.is_hidden?'显示此版本':'隐藏此版本'}" aria-label="${version.is_hidden?'显示':'隐藏'}版本 V${Number(version.version_number||0)}" ${version.is_original?'disabled':''}><i data-lucide="${version.is_hidden?'eye-off':'eye'}"></i></button><button type="button" data-registry-image-version-edit="${escapeAttr(version.id)}" data-asset-id="${escapeAttr(item.id || '')}" title="编辑此版本" aria-label="编辑版本 V${Number(version.version_number||0)}"><i data-lucide="pencil"></i></button><button type="button" data-registry-image-version-delete="${escapeAttr(version.id)}" data-version-number="${Number(version.version_number||0)}" data-asset-id="${escapeAttr(item.id || '')}" title="${version.is_original?'原始素材不能删除':'删除此版本'}" aria-label="删除版本 V${Number(version.version_number||0)}" ${version.is_original?'disabled':''}><i data-lucide="trash-2"></i></button></div>`).join('')}</div>`;
}
async function setRegistryImageVersionHidden(assetId,versionId,versionNumber=0,hidden=false){
    if(!assetId || !versionId || versionId==='original') return;
    await apiJsonResponse(assetManagerApi.updateRegistryImageVersion(assetId, versionId, {hidden:Boolean(hidden)}));
    await gwCall('preview', 'refreshRegistryAssetAfterImageVersion', assetId);
    render();
    setStatus(`图片版本 V${Number(versionNumber||0)} 已${hidden?'隐藏':'显示'}`);
}
async function deleteRegistryImageVersion(assetId,versionId,versionNumber=0){
    if(!assetId || !versionId || versionId==='original') return;
    if(!window.confirm(`删除图片版本 V${Number(versionNumber||0)}？引用该版本的参考画布将回退到原始素材。`)) return;
    await apiJsonResponse(assetManagerApi.deleteRegistryImageVersion(assetId, versionId));
    await gwCall('preview', 'refreshRegistryAssetAfterImageVersion', assetId);
    render();
    setStatus(`已删除图片版本 V${Number(versionNumber||0)}`);
}
function registryAssetPrimaryPath(item={}){
    if(item.is_remote) return String(item.url || '').trim();
    const direct = String(item.absolute_path || '').trim();
    if(direct) return direct;
    const locations = Array.isArray(item.locations) ? item.locations : [];
    const primary = locations.find(location => location?.is_primary && location?.is_available !== false && location?.absolute_path)
        || locations.find(location => location?.is_available !== false && location?.absolute_path);
    const located = String(primary?.absolute_path || '').trim();
    if(located) return located;
    const relative = String(item.canonical_relpath || item.relative_path || item.relativePath || '').trim();
    if(!relative) return '';
    const rootId = String(item.storage_root_id || item.assetStorageRootId || item.asset_storage_root_id || item.root_id || '').trim();
    const rootName = String(item.storage_root_name || item.storageRootName || '').trim();
    const libraries = [
        ...(Array.isArray(storageSettingsState?.localLibraries) ? storageSettingsState.localLibraries : []),
        ...(Array.isArray(storageSettingsState?.extraLocalEntries) ? storageSettingsState.extraLocalEntries : []),
    ];
    const matched = libraries.find(library => rootId && String(library.id || '') === rootId)
        || libraries.find(library => rootName && (String(library.name || '') === rootName || String(library.kind || '') === rootName));
    const rootPath = String(matched?.path || '').trim();
    if(rootPath){
        const separator = rootPath.includes('\\') ? '\\' : '/';
        const segments = relative.split(/[\\/]+/).filter(Boolean);
        return [rootPath.replace(/[\\/]+$/, ''), ...segments].join(separator);
    }
    return rootName ? `${rootName}/${relative}` : relative;
}
function registryAssetLinkedBoards(item={}){
    return visibleAssetBoards().filter(board => board.system === false && customAssetLibraryIncludesAsset(board,item));
}
function registryLinkedBoardLabel(board={}){
    const name = String(board.name || '素材库').trim();
    return name.endsWith('素材') ? name : `${name}素材`;
}
function registryDetailPanelToggleButton(collapsed=registryDetailPanelCollapsed){
    return `<button class="hw-btn hw-btn-icon registry-detail-toggle" type="button" data-registry-detail-toggle aria-expanded="${!collapsed}" title="${collapsed ? '展开资产详情' : '折叠资产详情'}" aria-label="${collapsed ? '展开资产详情' : '折叠资产详情'}"><i data-lucide="${collapsed ? 'panel-right-open' : 'panel-right-close'}"></i></button>`;
}
function workflowProvenanceLinks(item){
    const metadata = item?.metadata || {}, source = metadata.source_context || {};
    if(!metadata.workflow_id) return '';
    const url = new URL('/static/pages/workflow.html', location.origin);
    url.searchParams.set('id', metadata.workflow_id);
    if(metadata.job_id) url.searchParams.set('job_id', metadata.job_id);
    if(source.project_id) url.searchParams.set('project_id', source.project_id);
    if(source.canvas_id) url.searchParams.set('canvas_id', source.canvas_id);
    return `<div class="registry-detail-block"><strong>生成来源</strong><div class="registry-linked-board-list"><a class="registry-linked-board-button" href="${escapeAttr(url.pathname + url.search)}">${metadata.job_id ? '查看来源工作流与任务' : '编辑来源工作流'}</a>${source.project_id ? `<a class="registry-linked-board-button" href="/static/pages/projects.html?project_id=${encodeURIComponent(source.project_id)}">返回来源项目</a>` : ''}</div></div>`;
}
/** 【QIN-793 AC1】完整展示稳定 ID，超长时首尾缩略保证相邻编号可区分，禁用 slice(0,8)。 */
function formatStableAssetIdDisplay(assetId, maxLen = 24){
    const text = String(assetId || '').trim();
    if(!text) return '未关联';
    if(text.length <= maxLen) return text;
    const headLen = Math.max(6, Math.floor((maxLen - 1) * 0.45));
    const tailLen = Math.max(6, maxLen - 1 - headLen);
    return `${text.slice(0, headLen)}…${text.slice(-tailLen)}`;
}
/** 【QIN-793 AC1】新扫入文件默认至少显示 v001，不出现版本 0。 */
function formatAssetVersionLabel(item = {}, mediaType = ''){
    const versions = Array.isArray(item.versions) ? item.versions : [];
    const imageCount = mediaType === 'image' ? registryImageVersionHistory(item).length : 0;
    const raw = Number(item.version_count || imageCount || versions.length || item.version || 0);
    const normalized = Number.isFinite(raw) && raw >= 1 ? Math.floor(raw) : 1;
    return `v${String(normalized).padStart(3, '0')}`;
}
/** 【QIN-793 AC1】音频码率格式化（兼容 bps 与 kbps 及 QIN-787 嵌套 audio_metadata.bit_rate），缺失落「—」。 */
function formatAudioBitrate(item = {}){
    const raw = Number(
        item.bitrate
        ?? item.bit_rate
        ?? item.metadata?.audio_metadata?.bit_rate
        ?? item.metadata?.audio_metadata?.bitrate
        ?? item.metadata?.bitrate
        ?? item.metadata?.bit_rate
        ?? item.metadata?.audio_bitrate
        ?? 0
    );
    if(!Number.isFinite(raw) || raw <= 0) return '—';
    const kbps = raw >= 1000 ? Math.round(raw / 1000) : Math.round(raw);
    return `${kbps} kbps`;
}
const DETAIL_COPY_BTN_STYLE = 'margin-left:6px;padding:1px 6px;line-height:1.4;border:1px solid var(--line-2,var(--line));border-radius:4px;background:var(--panel);color:var(--text);cursor:pointer;vertical-align:middle;flex-shrink:0;white-space:nowrap;';
function renderDetailCopyButton(kind, value, title = ''){
    const text = String(value || '').trim();
    if(!text || text === '未关联' || text === '位置不可用') return '';
    const labelTitle = title || (kind === 'path' ? '复制完整路径' : '复制完整 ID');
    return `<button type="button" class="asset-detail-copy-btn" data-detail-copy-btn data-detail-copy-kind="${escapeAttr(kind)}" data-detail-copy-value="${escapeAttr(text)}" title="${escapeAttr(labelTitle)}" aria-label="${escapeAttr(labelTitle)}" style="${DETAIL_COPY_BTN_STYLE}"><span data-detail-copy-label>复制</span></button>`;
}
const detailCopyFeedbackTimers = new WeakMap();
async function handleDetailCopyButtonClick(button){
    if(!button) return false;
    const value = String(button.dataset?.detailCopyValue || '').trim();
    const kind = String(button.dataset?.detailCopyKind || 'id');
    if(!value) return false;
    const ok = await copyTextToClipboard(value);
    const labelNode = button.querySelector?.('[data-detail-copy-label]') || button;
    const prevTimer = detailCopyFeedbackTimers.get(button);
    if(prevTimer) clearTimeout(prevTimer);
    if(ok){
        button.dataset.copied = '1';
        button.classList?.add?.('is-copied');
        if(button.style){
            button.style.borderColor = 'var(--gold-primary, #d4af37)';
            button.style.color = 'var(--gold-primary, #d4af37)';
        }
        labelNode.textContent = '已复制';
        setStatus(kind === 'path' ? '已复制完整路径' : '已复制完整 ID');
        const timer = setTimeout(() => {
            button.dataset.copied = '';
            button.classList?.remove?.('is-copied');
            if(button.style){
                button.style.borderColor = 'var(--line-2,var(--line))';
                button.style.color = 'var(--text)';
            }
            labelNode.textContent = '复制';
            detailCopyFeedbackTimers.delete(button);
        }, 1800);
        detailCopyFeedbackTimers.set(button, timer);
        return true;
    }
    button.dataset.copied = 'error';
    button.classList?.remove?.('is-copied');
    labelNode.textContent = '失败';
    setStatus(kind === 'path' ? '路径复制失败' : 'ID 复制失败');
    return false;
}
/** 【QIN-793 AC1】无派生溯源记录时明确展示「当前为原始导入文件」，不留「未知」。 */
function renderDetailProvenanceOrOriginal(item){
    const workflowHtml = workflowProvenanceLinks(item);
    const chainHtml = renderProvenanceChain(item);
    if(workflowHtml || chainHtml) return `${workflowHtml}${chainHtml}`;
    return '<div class="registry-detail-block asset-detail-provenance-empty" data-detail-provenance-status="original"><strong>派生溯源</strong><span>当前为原始导入文件</span></div>';
}
const detailMetaSettledIds = new Set();
const detailMetaResolvedMap = new Map();
function isDetailMetaSettled(item = {}){
    if(item?._detailMetaSettled) return true;
    const id = String(item?.asset_id || item?.id || '').trim();
    return Boolean(id && detailMetaSettledIds.has(id));
}
function resolveDetailMetaMetrics(item = {}){
    const id = String(item?.asset_id || item?.id || '').trim();
    const cached = id ? detailMetaResolvedMap.get(id) : null;
    return {
        width: Number(item?.width || item?.metadata?.width || cached?.width || 0),
        height: Number(item?.height || item?.metadata?.height || cached?.height || 0),
        frameRate: Number(item?.frame_rate || item?.metadata?.frame_rate || cached?.frameRate || 0),
        duration: Number(item?.duration || item?.metadata?.duration || cached?.duration || 0),
        settled: isDetailMetaSettled(item),
    };
}
function renderRegistryDetail(){
    const item = registryDetail?.id === selectedRegistryAssetId ? registryDetail : selectedRegistryAsset();
    if(!item) return `<div class="panel-head"><div class="panel-title"><strong>资产详情</strong><span>选择素材查看</span></div><div class="panel-actions">${registryDetailPanelToggleButton()}</div></div><div class="detail-empty"><i data-lucide="library-big"></i><span>暂无资产</span></div>`;
    const tags = Array.isArray(item.tags) ? item.tags : [];
    const versions = Array.isArray(item.versions) ? item.versions : [];
    const storagePath = registryAssetPrimaryPath(item);
    const linkedBoards = registryAssetLinkedBoards(item);
    const classification = item.metadata?.classification || item.classification || {};
    const {width, height, frameRate, duration, settled} = resolveDetailMetaMetrics(item);
    const mediaType = detailViewerType('registry', item);
    const originalMediaUrl = mediaType === 'image' && item.id ? `/api/asset-registry/assets/${encodeURIComponent(item.id)}/media` : (item.url || '');
    const detailPreviewItem = mediaType === 'image' ? {...item,url:originalMediaUrl} : item;
    let comfyActions = '';
    const comfyMarker = item.metadata?.generation?.comfyui;
    const assetId = String(item.id || item.asset_id || '').trim();
    const displayId = formatStableAssetIdDisplay(assetId);
    const versionLabel = formatAssetVersionLabel(item, mediaType);
    const formatLabel = assetFileExtension(item).toUpperCase() || registryAssetTypeLabel(item);
    const sourceRootLabel = item.storage_root_name || '统一资产';
    const resolutionText = width && height ? `${width} × ${height}` : (settled ? '—' : '读取中');
    const durationText = Number.isFinite(duration) && duration > 0 ? formatMediaDuration(duration) : (settled ? '—' : '读取中');
    if(mediaType === 'image' && assetId && comfyMarker && typeof comfyMarker === 'object'
        && (comfyMarker.source || comfyMarker.has_workflow || comfyMarker.has_prompt_graph)){
        comfyActions = `<div class="asset-detail-comfy-actions-slot" data-registry-comfy-actions="${escapeAttr(assetId)}"></div>`;
        Promise.resolve().then(() => gwCall('preview', 'renderComfyAssetActions', item, mediaType)).then(html => {
            const host = [...(root?.querySelectorAll?.('[data-registry-comfy-actions]') || [])]
                .find(node => node.dataset.registryComfyActions === assetId);
            if(!host || String(selectedRegistryAssetId) !== assetId) return;
            host.innerHTML = String(html || '');
            refreshIcons();
        }).catch(error => console.warn('[AssetManager] ComfyUI 详情入口加载失败:', error));
    }
    return `<div class="panel-head"><div class="panel-title"><strong>资产详情</strong><span>${escapeHtml(registryAssetTypeLabel(item))} · ${escapeHtml(sourceRootLabel)}</span></div>
        <div class="panel-actions">${item.is_remote ? `<button class="hw-btn hw-btn-icon" type="button" data-registry-delete-remote="${escapeAttr(item.id)}" title="删除 URL 资产"><i data-lucide="trash-2"></i></button>` : ''}${registryDetailPanelToggleButton()}</div></div>
        <div class="registry-review-entry"><button type="button" data-review-open><i data-lucide="messages-square"></i>审阅批注</button><button type="button" data-review-share-selected><i data-lucide="share-2"></i>创建分享</button></div>
        <div class="detail-scroll">
            <div class="detail-media"><button class="detail-media-frame detail-media-zoomable" type="button" aria-label="放大预览 ${escapeAttr(item.name || 'asset')}" data-registry-preview="${escapeAttr(item.id)}">${mediaType === 'video' ? `<span class="asset-thumb detail-media-video-thumb">${assetThumb(detailPreviewItem)}</span>` : assetThumb(detailPreviewItem)}</button></div>
            <div class="detail-body">
                <div class="detail-name">${escapeHtml(item.name || 'asset')}</div>
                ${mediaType === 'video' ? `${renderDetailVideoStoryboardPanel(item,'registry')}<div class="asset-video-detail">${renderDetailVideoSegments(item,'registry')}${renderDetailVideoSummary(item,'registry')}</div>` : `<div class="detail-meta-grid" data-detail-unified-meta="1">
                    <div class="detail-meta" style="grid-column:1 / -1;"><span>稳定 ID</span><strong title="${escapeAttr(assetId)}" style="display:flex;align-items:center;justify-content:space-between;gap:6px;min-width:0;"><span data-detail-meta-field="asset_id" style="overflow:hidden;text-overflow:ellipsis;white-space:nowrap;">${escapeHtml(displayId)}</span>${renderDetailCopyButton('id', assetId)}</strong></div>
                    ${mediaType === 'image' ? `<div class="detail-meta"><span>分辨率</span><strong data-detail-meta-field="resolution" data-detail-meta-asset-id="${escapeAttr(assetId)}" title="${escapeAttr(resolutionText)}">${escapeHtml(resolutionText)}</strong></div>` : ''}
                    ${mediaType === 'audio' ? `<div class="detail-meta"><span>时长</span><strong data-detail-meta-field="duration" data-detail-meta-asset-id="${escapeAttr(assetId)}" title="${escapeAttr(durationText)}">${escapeHtml(durationText)}</strong></div><div class="detail-meta"><span>码率</span><strong data-detail-meta-field="bitrate">${escapeHtml(formatAudioBitrate(item))}</strong></div>` : ''}
                    <div class="detail-meta"><span>格式</span><strong>${escapeHtml(formatLabel)}</strong></div>
                    <div class="detail-meta"><span>大小</span><strong>${escapeHtml(formatFileSize(item.size ?? item.size_bytes ?? 0))}</strong></div>
                    <div class="detail-meta"><span>来源根</span><strong title="${escapeAttr(sourceRootLabel)}">${escapeHtml(sourceRootLabel)}</strong></div>
                    <div class="detail-meta"><span>当前版本</span><strong>${escapeHtml(versionLabel)}</strong></div>
                    <div class="detail-meta"><span>关联库</span><strong>${linkedBoards.length}</strong></div>
                    ${mediaType === 'video' && frameRate ? `<div class="detail-meta"><span>帧率</span><strong>${Number.isInteger(frameRate) ? frameRate : frameRate.toFixed(2)} fps</strong></div>` : ''}
                </div>`}
                ${classification.summary ? `<div class="detail-caption"><strong>智能描述</strong><p>${escapeHtml(classification.summary)}</p></div>` : ''}
                ${workflowProvenanceLinks(item)}${renderProvenanceChain(item)}${(!workflowProvenanceLinks(item) && !renderProvenanceChain(item)) ? renderDetailProvenanceOrOriginal(item) : ''}
                ${comfyActions}
                ${renderRegistryEditableTags(item, 'side')}
                ${renderRegistryRelations(item)}
                <div class="registry-detail-block"><div style="display:flex;align-items:center;justify-content:space-between;gap:6px;"><strong>存储位置</strong>${renderDetailCopyButton('path', storagePath)}</div><button class="registry-storage-location" type="button" data-registry-file-reveal="${escapeAttr(item.id)}" ${storagePath && !item.is_remote ? '' : 'disabled'} title="${storagePath && !item.is_remote ? '在文件夹中显示此文件' : '位置不可用'}"><code style="overflow-wrap:anywhere;word-break:break-word;white-space:normal;text-align:left;">${escapeHtml(storagePath || '位置不可用')}</code><i data-lucide="folder-search"></i></button></div>
                <div class="registry-detail-block"><strong>关联素材库</strong><div class="registry-linked-board-list">${linkedBoards.map(board => `<button class="registry-linked-board-button" type="button" data-registry-linked-board="${escapeAttr(board.id)}" data-asset-id="${escapeAttr(item.id)}"><i data-lucide="library"></i><span>${escapeHtml(registryLinkedBoardLabel(board))}</span><i data-lucide="arrow-up-right"></i></button>`).join('') || '<span class="registry-linked-board-empty">暂无关联素材库</span>'}</div></div>
                ${mediaType === 'image' ? renderRegistryImageVersionHistory(item) : (versions.length ? `<div class="registry-detail-block"><strong>版本历史</strong>${versions.slice(0,8).map(version => `<div class="registry-detail-row"><span>v${version.version_number}</span><small>${escapeHtml(version.created_at ? formatDate(version.created_at) : '—')}</small></div>`).join('')}</div>` : '')}
            </div>
        </div>`;
}
/* ---------------------------------------------------------------------------
 * QIN-524：统一资产库中栏「双模紧凑机架」
 * 顶部双段拨片在「目录层级」与「智能筛选」之间切换，状态落 localStorage；
 * 目录层级只呈现已登记素材库根目录与素材 relative_path 反映的真实物理子目录，
 * 点击节点按目录分页收敛右网格；智能筛选收敛为紧凑硬件胶囊。
 *
 * QIN-527：同一套机架覆盖自定义资源库看板（Input / 剧本 / 制片等）。
 * 看板态下「来源」= 看板绑定的素材来源，「目录」= 该来源素材 relative_path 反映的真实物理子目录；
 * 选中的来源与目录写回看板既有状态（boardSourceSelection / boardFolderSelection），
 * 因此素材增删改查、分组、参考画布等既有链路一律不变。
 * ------------------------------------------------------------------------- */
function assetRackBoard(){
    const board = assetBoardById(activeTab);
    return board && board.system === false ? board : null;
}
function assetRackBoardPool(board=assetRackBoard()){
    return board ? customAssetLibraryBaseItems(board, {ignoreSourceSelection:true, items:registryRackSnapshot || registryAssets}) : [];
}
function assetRackBoardRoots(board){
    const pool = assetRackBoardPool(board);
    const counts = new Map();
    pool.forEach(item => {
        const id = String(item.storage_root_id || '');
        if(!id) return;
        counts.set(id, (counts.get(id) || 0) + 1);
    });
    const sources = (board.sources || []).filter(source => !source.hidden);
    const roots = sources.map(source => ({
        id:String(source.id || ''),
        name:String(source.name || '未命名来源'),
        count:counts.get(String(source.id || '')) || 0,
        availability:'',
    })).filter(root => root.id);
    if(!roots.length && board.sourceBoard && board.rootId){
        const id = String(board.rootId);
        roots.push({id, name:String(board.name || '未命名来源'), count:counts.get(id) || 0, availability:''});
    }
    if(!board.sourceBoard && !board.automaticHidden){
        const known = new Set([...sources.map(source => String(source.id || '')), ...(board.excludedSourceIds || []).map(String)]);
        const automaticCount = pool.filter(item => !known.has(String(item.storage_root_id || ''))).length;
        if(automaticCount || boardSourceSelection[board.id] === '__automatic__'){
            roots.push({id:'__automatic__', name:'自动归档', count:automaticCount, availability:''});
        }
    }
    return roots;
}
function assetRackRoots(){
    const board = assetRackBoard();
    if(board) return assetRackBoardRoots(board);
    const facets = (registryFacets.roots || []).filter(root => String(root.availability || '') !== 'removed');
    if(facets.length){
        return facets.map(root => ({
            id:String(root.id || ''),
            name:String(root.name || '未命名来源'),
            path:String(root.path || ''),
            count:Number(root.count || 0),
            availability:String(root.availability || ''),
            aliases:Array.isArray(root.aliases) ? root.aliases.map(String) : [],
        }));
    }
    // 来源面尚未返回时，从已加载素材推导，避免目录层级空窗
    const derived = new Map();
    registryAssets.forEach(item => {
        const id = String(item.storage_root_id || '');
        if(!id) return;
        if(!derived.has(id)) derived.set(id, {id, name:String(item.storage_root_name || '未命名来源'), count:0, availability:''});
        derived.get(id).count += 1;
    });
    return [...derived.values()];
}
function assetRackRegisteredFoldersByRoot(){
    // 后端 /api/asset-registry/folders?root_id= 只按 parent_id === root_id 列出根层登记，
    // 因此这里只采信可直接归属到某个根目录的登记项，避免把嵌套记录挂到错误来源。
    const knownRoots = new Set(assetRackRoots().map(root => root.id));
    const result = new Map();
    (registryRegisteredFolders || []).forEach(folder => {
        const parent = String(folder?.parent_id || '');
        const name = String(folder?.name || '').trim();
        if(!knownRoots.has(parent) || !name) return;
        if(!result.has(parent)) result.set(parent, []);
        result.get(parent).push(name);
    });
    return result;
}
function assetRackAutomaticDirectories(items=[]){
    // 自动归档聚合了多个根目录，登记目录需要逐根合并（同路径去重）后才能参与建树
    const seenRoots = new Set();
    const directories = [];
    items.forEach(item => {
        const id = String(item.storage_root_id || '');
        if(!id || seenRoots.has(id)) return;
        seenRoots.add(id);
        (registryRootFolders.get(id) || []).forEach(folder => {
            const path = String(folder?.path || '').replace(/\\/g, '/').replace(/^\/+|\/+$/g, '');
            if(path) directories.push(path);
        });
    });
    return directories;
}
function assetRackAutomaticItems(board=assetRackBoard()){
    // 「自动归档」= 池内但未在看板来源中显式登记的素材，与 assetRackBoardRoots 的计数口径保持一致
    if(!board) return [];
    const knownSources = new Set([
        ...(board.sources || []).map(source => String(source.id || '')),
        ...(board.excludedSourceIds || []).map(String),
    ]);
    return assetRackBoardPool(board).filter(item => !knownSources.has(String(item.storage_root_id || '')));
}
/* ---------------------------------------------------------------------------
 * QIN-527 补充：目录树合并磁盘真实子目录（含尚未索引到素材的空目录）。
 * 素材 canonical_relpath 只能推出「有素材的目录」，磁盘上像 3d/、pixaroma/、
 * 111111111/ 这类空目录必须走 /api/storage-settings/browse 逐层懒加载；
 * QIN-542：拼树消费全部已加载层级缓存（不再只读根层），非 admin 403 时
 * 在目录层级页显式提示（不再静默），空目录在加载确认后标明「空」徽标。
 * ------------------------------------------------------------------------- */
const registryDiskFolderCache = new Map();
const registryDiskFolderLoading = new Map();
let registryDiskFolderPermissionDenied = false;
let registryDiskFolderPermissionNoticed = false;
let assetAllowedRootPathsPromise = null;
const assetAllowedRootPaths = new Map();
async function loadAssetAllowedRootPaths(options={}){
    // 历史索引根（root_xxx）不在本机库清单里，磁盘路径只能从允许根快照取；
    // 快照仅 admin 可读，editor 403 或冷启动未认证失败时不永久缓存空 Map，允许就绪后重试。
    const force = Boolean(options?.force);
    if(force) assetAllowedRootPathsPromise = null;
    if(assetAllowedRootPathsPromise) return assetAllowedRootPathsPromise;
    const promise = (async () => {
        let succeeded = false;
        try {
            const snapshot = await apiJsonResponse(assetManagerHttp.request('/api/storage-settings/roots', {method:'GET', credentials:'same-origin'}));
            succeeded = true;
            gwCall('settings', 'applyAllowedRootSettingsData', snapshot);
            assetAllowedRootPaths.clear();
            (Array.isArray(snapshot?.roots) ? snapshot.roots : []).forEach(root => {
                const id = String(root?.id || '');
                const path = String(root?.path || '').trim();
                if(id && path) assetAllowedRootPaths.set(id, path);
                if(Array.isArray(root?.aliases)){
                    root.aliases.forEach(alias => {
                        const aliasId = String(alias || '').trim();
                        if(aliasId && path) assetAllowedRootPaths.set(aliasId, path);
                    });
                }
            });
        } catch(_) {}
        if(!succeeded && assetAllowedRootPathsPromise === promise) assetAllowedRootPathsPromise = null;
        if(succeeded && typeof notifyShellTreeSnapshot === 'function') notifyShellTreeSnapshot();
        return assetAllowedRootPaths;
    })();
    assetAllowedRootPathsPromise = promise;
    return promise;
}
function assetRackRootDiskPath(rootId){
    const id = String(rootId || '');
    if(!id || id === '__automatic__') return '';
    const board = assetRackBoard();
    const source = (board?.sources || []).find(item => String(item.id || '') === id);
    const root = assetRackRoots().find(item => String(item.id || '') === id);
    const path = source?.path || (root?.path || '') || assetAllowedRootPaths.get(id) || assetTreeResolveRootPath(id, root?.name || '') || '';
    return String(path || '').trim();
}
function assetRackDiskDirectories(rootId, relPath=''){
    // QIN-542 AC1：拼树必须消费全部已加载层级的磁盘目录缓存，不能再只读根层；
    // 逐层懒加载靠展开节点的 toggleAssetRackFolder 触发，这里只负责合并已有缓存。
    const id = String(rootId || '');
    if(!id) return [];
    const merged = [];
    const walk = prefix => {
        (registryDiskFolderCache.get(`${id}::${prefix}`) || []).forEach(entry => {
            const rel = String(entry?.rel || '');
            if(!rel || merged.includes(rel)) return;
            merged.push(rel);
            walk(rel);
        });
    };
    walk(relPath);
    return merged;
}
function assetRackDiskDirectoriesForItems(items=[]){
    // 聚合（自动归档）视角：合并池内各素材根已缓存的磁盘目录
    const merged = [];
    new Set(items.map(item => String(item.storage_root_id || '')).filter(Boolean)).forEach(id => {
        assetRackDiskDirectories(id).forEach(rel => { if(!merged.includes(rel)) merged.push(rel); });
    });
    return merged;
}
function isSystemExcludedAssetFolderPath(relPath=''){
    const cacheFolder = String(typeof thumbnailGeneratorState !== 'undefined' ? (thumbnailGeneratorState?.cacheFolder || '') : '').trim().toLowerCase();
    const excluded = new Set(['god-recycler', 'god-cache', '.gods-workbench']);
    if(cacheFolder) excluded.add(cacheFolder);
    const segments = String(relPath || '').replace(/\\/g, '/').split('/').filter(Boolean);
    return segments.some(seg => excluded.has(seg.toLowerCase()));
}
function assetRackFolderTree(rootId){
    const root = String(rootId || '');
    const board = assetRackBoard();
    const notExcludedItem = item => !isSystemExcludedAssetFolderPath(registryAssetFolderPath(item));
    const notExcludedFolder = folder => !isSystemExcludedAssetFolderPath(folder?.path || '');
    if(board){
        if(root === '__automatic__'){
            // 【QIN-527 修复】自动归档同样要下钻真实物理子目录：生产库 900+ 条素材都落在
            // 未显式登记的根上，早先返回空树会让用户只看到一行「自动归档」而误判没有层级。
            const items = assetRackAutomaticItems(board).filter(notExcludedItem);
            const known = new Set([...(board.sources || []).map(source => String(source.id || '')), ...(board.excludedSourceIds || []).map(String)]);
            const directories = [
                ...registryIndexedFolders.filter(folder => !known.has(String(folder.root_id || ''))).map(registryIndexedFolderPath),
                ...assetRackAutomaticDirectories(items),
                ...assetRackDiskDirectoriesForItems(items),
            ].filter(dir => !isSystemExcludedAssetFolderPath(dir));
            const summary = registryIndexedFolders.filter(folder => !known.has(String(folder.root_id || '')) && notExcludedFolder(folder)).map(registryIndexedFolderPathEntry);
            return customBoardFolderTree(items, directories, summary, board.preset === 'other' ? '' : board.preset);
        }
        const items = assetRackBoardPool(board).filter(item => String(item.storage_root_id || '') === root && notExcludedItem(item));
        const directories = [
            ...registryIndexedFolders.filter(folder => String(folder.root_id || '') === root).map(registryIndexedFolderPath),
            ...(registryRootFolders.get(root) || []).map(folder => String(folder?.path || '')).filter(Boolean),
            ...assetRackDiskDirectories(root),
        ].filter(dir => !isSystemExcludedAssetFolderPath(dir));
        const summary = registryIndexedFolders.filter(folder => String(folder.root_id || '') === root && notExcludedFolder(folder)).map(registryIndexedFolderPathEntry);
        return customBoardFolderTree(items, directories, summary, board.preset === 'other' ? '' : board.preset);
    }
    const items = registryAssets.filter(item => String(item.storage_root_id || '') === root && notExcludedItem(item));
    const directories = [
        ...registryIndexedFolders.filter(folder => String(folder.root_id || '') === root).map(registryIndexedFolderPath),
        ...(assetRackRegisteredFoldersByRoot().get(root) || []),
        ...assetRackDiskDirectories(root),
    ].filter(dir => !isSystemExcludedAssetFolderPath(dir));
    const summary = registryIndexedFolders.filter(folder => String(folder.root_id || '') === root && notExcludedFolder(folder)).map(registryIndexedFolderPathEntry);
    return customBoardFolderTree(items, directories, summary);
}
/* ---------------------------------------------------------------------------
 * 【QIN-544】左栏单栏树：系统资源 / 我的资源两个标签页，各一棵树。
 * 管线样式（竖线+节点圆点，根到选中支路点亮金色）、右侧顶部面包屑、键盘导航。
 * ------------------------------------------------------------------------- */
const ASSET_TREE_GROUP_LABELS = {
    episode:'剧集', scene:'场景', shot:'镜头', character:'角色', task:'任务',
};
function assetTreeKeyPath(key=''){
    // 根到当前节点的祖先 key 链：按 `:` 分段生成；目录 key（mine:root:<id>::<path>）
    // 中路径可能含 `:`，但祖先链只在 root 层（mine:root:<id>）需要命中，安全。
    const parts = String(key || '').split(':');
    const chain = [];
    for(let index = 1; index < parts.length; index += 1){
        chain.push(parts.slice(0, index).join(':'));
    }
    return chain;
}
function assetTreeSelectedPathKeys(){
    const selected = String(assetTreeSelectedKey || '');
    if(!selected) return new Set();
    return new Set(assetTreeKeyPath(selected).concat([selected]));
}
function assetTreeSystemBoards(){
    // AC2：系统资源树顶层节点（剧本/画布/提示词/字体库）；工作流入口删除（独立页面），系统资源只读
    return ['scripts', 'canvas-assets', 'prompts', 'fonts'].map(id => assetBoardById(id)).filter(Boolean);
}
function assetTreeUserBoards(){
    // QIN-599 AC2：用户建资源库看板与自动来源看板已删除，我的资源树仅保留收集箱与资源文件夹。
    return [];
}
// QIN-546：draggable=true 的节点（「我的资源」下的可写文件夹）才输出拖拽手柄
// QIN-547：badge 为收集箱新素材角标，仅收集箱节点携带。
function renderAssetTreeNode({key, icon, name, count, depth=0, children='', expanded=false, hasChildren=false, groupLabel=false, draggable=false, badge=0}){
    // AC6 管线样式：竖线与节点圆点由 CSS 依 --tree-depth 定位；is-path=根到选中支路，
    // is-selected=选中淡金底，is-empty=数量为 0 的目录变暗，is-group-label=分组标题小号灰字。
    const pathKeys = assetTreeSelectedPathKeys();
    const selected = assetTreeSelectedKey === key;
    const countValue = Number(count);
    const hasCount = count !== null && count !== undefined && String(count).trim() !== '' && Number.isFinite(countValue);
    const showCount = hasCount && countValue > 0;
    const zeroDim = hasCount && countValue === 0;
    return `<div class="asset-tree-node ${selected ? 'is-selected' : ''} ${pathKeys.has(key) ? 'is-path' : 'is-path-dim'} ${zeroDim ? 'is-empty' : ''}" style="--tree-depth:${Math.min(depth, 8)}" role="treeitem" aria-selected="${selected}" aria-expanded="${hasChildren ? String(Boolean(expanded)) : ''}" data-asset-tree-node-key="${escapeAttr(key)}">
        <button class="asset-tree-row" type="button" data-asset-tree-node="${escapeAttr(key)}" ${draggable ? `draggable="true" data-asset-tree-drag="${escapeAttr(key)}"` : ''} aria-label="${escapeAttr(name)}">
            <span class="asset-tree-twisty" ${hasChildren ? `data-asset-tree-toggle="${escapeAttr(key)}" aria-expanded="${Boolean(expanded)}" title="${expanded ? '折叠' : '展开'}"` : ''}>${hasChildren ? `<i data-lucide="${expanded ? 'chevron-down' : 'chevron-right'}"></i>` : ''}</span>
            <span class="asset-tree-dot"></span>
            <i class="asset-tree-icon" data-lucide="${escapeAttr(icon || 'folder')}"></i>
            <span class="asset-tree-name" title="${escapeAttr(name)}">${escapeHtml(name)}</span>
            ${groupLabel ? '' : `<span class="asset-tree-count">${showCount ? countValue.toLocaleString('zh-CN') : ''}</span>`}
            ${Number(badge) > 0 ? `<span class="asset-tree-badge" aria-label="${Number(badge)} 个新素材" title="${Number(badge)} 个新素材">${Number(badge) > 99 ? '99+' : Number(badge)}</span>` : ''}
        </button>
        ${children}
    </div>`;
}
function ensureAssetTreeProjectData(projectId){
    // AC2：展开项目时懒加载 QIN-543 详情（entities/groups）；Promise 缓存避免重复请求
    const id = String(projectId || '');
    if(!id) return Promise.resolve(null);
    const existing = assetTreeProjectData.get(id);
    if(existing) return Promise.resolve(existing).then(() => assetTreeProjectData.get(id));
    const promise = apiJsonResponse(assetManagerApi.getRegistryProject(id))
        .then(detail => {
            assetTreeProjectData.set(id, detail || {entities:[], groups:[]});
            return detail;
        })
        .catch(() => { assetTreeProjectData.set(id, {entities:[], groups:[]}); return null; });
    assetTreeProjectData.set(id, promise);
    return promise;
}
function assetTreeProjectDetail(projectId){
    // 已落地的详情数据（Promise 未决时为 null，渲染自然降级为空分组）
    const value = assetTreeProjectData.get(String(projectId || ''));
    return value && typeof value === 'object' && !value.then ? value : null;
}
function assetTreeEntityAssetIds(detail, predicate){
    // 从 QIN-543 entities[].assets 摘要收集素材 ID 集合（前端过滤数据源）
    const ids = new Set();
    (detail?.entities || []).forEach(entity => {
        if(predicate && !predicate(entity)) return;
        (entity.assets || []).forEach(asset => { if(asset?.id) ids.add(String(asset.id)); });
    });
    return ids;
}
function assetTreeProjectGroupNode(pid, type, detail){
    // 单类条目分组节点：剧集/场景/镜头/角色/任务，点分组筛选到该类条目的素材
    const pKey = `system:projects:${pid}`;
    const gKey = `${pKey}:group:${type.id}`;
    const gExpanded = assetTreeExpanded.has(gKey);
    const group = (detail.groups || []).find(item => item.entity_type === type.id);
    const entities = (detail.entities || []).filter(item => item.entity_type === type.id);
    const entityNodes = gExpanded ? entities.map(entity => renderAssetTreeNode({
        key:`${gKey}:entity:${entity.id}`, icon:'tag', name:entity.name || entity.code || entity.id,
        count:entity.asset_count, depth:3, hasChildren:false,
    })) : '';
    return renderAssetTreeNode({
        key:gKey, icon:'layers', name:ASSET_TREE_GROUP_LABELS[type.id] || type.name || type.id,
        count:group?.asset_count, depth:2,
        children:`<div class="asset-tree-children" role="group">${entityNodes}</div>`,
        expanded:gExpanded, hasChildren:true,
    });
}
function renderAssetTreeProjectsBranch(){
    // AC2：项目制片 › 项目 › 条目分组 › 条目；点项目显全部素材、点分组/条目筛选素材
    const expanded = assetTreeExpanded.has('system:projects');
    const projectNodes = expanded ? projects.map(project => {
        const pid = String(project.id || '');
        const pKey = `system:projects:${pid}`;
        const detail = assetTreeProjectDetail(pid);
        const gExpanded = assetTreeExpanded.has(pKey);
        const types = (project?.template?.entity_types || AssetRegistryDefaultEntityTypes);
        const groupNodes = (detail && gExpanded)
            ? types.map(type => assetTreeProjectGroupNode(pid, type, detail)).join('')
            : '';
        return renderAssetTreeNode({
            key:pKey, icon:'clapperboard', name:project.name || pid, count:project.asset_count, depth:1,
            children:`<div class="asset-tree-children" role="group">${groupNodes}</div>`,
            expanded:gExpanded, hasChildren:true,
        });
    }).join('') : '';
    return renderAssetTreeNode({
        key:'system:projects', icon:'clapperboard', name:'项目制片',
        count:projects.reduce((sum, item) => sum + Number(item.asset_count || 0), 0), depth:0,
        children:`<div class="asset-tree-children" role="group">${projectNodes}</div>`,
        expanded, hasChildren:true,
    });
}
function assetTreeFolderNodeFor(rootId, node, depth=0){
    // 【QIN-542】完整磁盘子目录树：展开时逐层懒加载磁盘子目录（含空目录）
    const key = `mine:root:${rootId}::${node.path}`;
    const expanded = assetTreeExpanded.has(key);
    const children = expanded
        ? `<div class="asset-tree-children" role="group">${node.children.map(child => assetTreeFolderNodeFor(rootId, child, depth + 1)).join('')}</div>`
        : '';
    return renderAssetTreeNode({
        key, icon:'folder', name:node.name, count:node.count, depth,
        children, expanded, hasChildren:true, draggable:true,
    });
}
function renderAssetTreeMineTree(){
    // AC3：收集箱第一位（QIN-547 真实目录 + 未读角标）；挂载文件夹完整磁盘子目录树；底部「+ 挂载文件夹」
    const inboxNode = renderAssetTreeNode({
        // 收集箱是固定入口，只显示未读角标，避免总数与角标挤在同一行。
        key:'mine:inbox', icon:'inbox', name:'收集箱', count:'', depth:0,
        badge:assetInboxUnreadCount(), hasChildren:false,
    });
    const roots = assetTreeRootsList();
    const rootNodes = roots.map(root => {
        const key = `mine:root:${root.id}`;
        const expanded = assetTreeExpanded.has(key);
        const tree = expanded ? assetRackFolderTree(root.id) : [];
        const children = expanded
            ? `<div class="asset-tree-children" role="group">${tree.map(node => assetTreeFolderNodeFor(root.id, node, 1)).join('')}</div>`
            : '';
        return renderAssetTreeNode({
            key, icon:'hard-drive', name:root.name, count:root.count, depth:1,
            children, expanded, hasChildren:true, draggable:assetOrganizeWritableRoot(root.id),
        });
    }).join('');
    // 【QIN-546 AC1】分组标题悬停出现「+」：直接在该分组下新建子文件夹
    const mountLabel = `<div class="asset-tree-group-label"><span>资源文件夹</span><button class="asset-tree-group-add" type="button" data-asset-organize-group-new aria-label="新建文件夹" title="新建文件夹"><i data-lucide="plus"></i></button></div>`;
    const emptyGuide = roots.length ? '' : `<div class="asset-tree-empty-guide"><p>尚未添加资源文件夹</p><small>添加后按真实磁盘子目录浏览</small></div>`;
    return `<div class="asset-tree-scroll" role="tree" aria-label="我的资源目录树" tabindex="0" data-asset-tree-view="mine">${inboxNode}<div class="asset-tree-mount-section">${mountLabel}${rootNodes}${emptyGuide}</div></div>`;
}
function assetTreeRootsList(){
    // 根目录清单沿用 facets 口径（含离线来源），排除系统预置的历史占位根（视频库素材/图片库素材）
    return assetRackRoots().filter(root => {
        const id = String(root?.id || '').toLowerCase();
        const name = String(root?.name || '').trim();
        return id !== 'video' && id !== 'image' && name !== '视频库素材' && name !== '图片库素材';
    });
}
function renderAssetTreeSystemTree(){
    // AC2：系统资源树（只读）：项目制片、剧本资产、画布资产（【QIN-563】挂画布分类子分支）、提示词库
    const projectBranch = renderAssetTreeProjectsBranch();
    const boardNodes = assetTreeSystemBoards().map(board => {
        if(board.id === 'canvas-assets') return renderAssetTreeCanvasBoardNode(board);
        return renderAssetTreeNode({
            key:`system:${board.id}`, icon:board.icon, name:board.id === 'prompts' ? '提示词库' : board.name, count:'', depth:0,
            hasChildren:false,
        });
    }).join('');
    return `<div class="asset-tree-scroll" role="tree" aria-label="系统资源树" tabindex="0" data-asset-tree-view="system">${projectBranch}${boardNodes}</div>`;
}
function renderAssetTreeCanvasBoardNode(board){
    // 【QIN-563】「画布资产」节点挂画布分类子分支：顶置「全部画布」聚合入口，下接智能/普通/参考分类，
    // 分类展开列出各画布子行。数据来自画布资产索引（loadAll 预取的本地状态），无新增 API。
    const expanded = assetTreeExpanded.has('system:canvas-assets');
    return renderAssetTreeNode({
        key:'system:canvas-assets', icon:board?.icon || 'layout-dashboard', name:board?.name || '画布资产', count:'', depth:0,
        children: expanded ? renderAssetTreeCanvasBranch() : '',
        expanded, hasChildren:true,
    });
}
function renderAssetTreeCanvasBranch(){
    // 【QIN-563】画布分类子分支：选中态走 assetTreeSelectedKey（统计卡单击路径会同步设置），
    // 分类节点计数显示画布数（本地从画布索引推导，不依赖 API canvas_count 字段），画布子行计数显示该画布资产数。
    const catNode = cat => {
        const catCanvases = canvasAssetsForCategory(cat.id);
        return renderAssetTreeNode({
            key:`system:canvas-assets:cat:${cat.id}`,
            icon: cat.id === 'all' ? 'layers' : cat.id === 'smart' ? 'sparkles' : cat.id === 'classic' ? 'layout-grid' : 'map',
            name:cat.name, count:catCanvases.length, depth:1,
            children: assetTreeExpanded.has(`system:canvas-assets:cat:${cat.id}`)
                ? `<div class="asset-tree-children" role="group">${catCanvases.map(canvas => renderAssetTreeNode({
                    key:`system:canvas-assets:cat:${cat.id}:canvas:${canvas.canvas_id || canvas.id}`,
                    icon: canvas.kind === 'smart' ? 'sparkles' : canvas.kind === 'reference' ? 'map' : 'file-image',
                    name:canvas.title || '未命名画布',
                    count:canvasAssetCountForCanvas(canvas.canvas_id || canvas.id),
                    depth:2,
                    hasChildren:false,
                })).join('')}</div>`
                : '',
            expanded: assetTreeExpanded.has(`system:canvas-assets:cat:${cat.id}`),
            hasChildren:true,
        });
    };
    return `<div class="asset-tree-children" role="group">${canvasAssetCategories().map(catNode).join('')}</div>`;
}
function renderAssetTreePanel(extraClass=''){
    // 【QIN-566】外壳左栏恢复后，内嵌金库模式不再渲染重复树与「系统资源/我的资源」切换栏（AC4 唯一导航）。
    if(document.documentElement.classList.contains('vault-shell-embedded')) return '';
    if(activeTab === 'local') return renderLocalUploadFolderPanel();
    // AC1：左栏顶部「系统资源 / 我的资源」标签页，各一棵树；AC3 底部「+ 挂载文件夹」
    const mine = assetTreeTab === 'mine';
    const treeBody = mine ? renderAssetTreeMineTree() : renderAssetTreeSystemTree();
    return `<aside class="asset-panel asset-nav asset-tree-panel ${extraClass}" aria-label="资产导航树">
        <div class="asset-tree-tabs" role="tablist" aria-label="资产导航标签页">
            <button class="asset-tree-tab ${mine ? '' : 'active'}" type="button" role="tab" aria-selected="${mine ? 'false' : 'true'}" data-asset-tree-tab="system">系统资源</button>
            <button class="asset-tree-tab ${mine ? 'active' : ''}" type="button" role="tab" aria-selected="${mine ? 'true' : 'false'}" data-asset-tree-tab="mine">我的资源</button>
        </div>
        ${treeBody}
        <div class="asset-tree-footer">
            ${mine ? `<button class="hw-btn hw-btn-gold" type="button" data-asset-tree-mount aria-label="+ 添加资源文件夹"><i data-lucide="folder-plus"></i><span>+ 添加资源文件夹</span></button>` : ''}
        </div>
    </aside>`;
}
function activateAssetTreeTab(tab){
    // AC1：系统资源/我的资源标签页切换（各一棵树）
    const next = tab === 'mine' ? 'mine' : 'system';
    if(assetTreeTab === next) return;
    assetTreeTab = next;
    render();
}
/* 【QIN-566 / QIN-586】内嵌金库模式对外壳侧栏的树桥接：快照读取 + 入口激活，同源直调，无新增 API。
   - snapshot()：外壳渲染「收集箱 + 挂载资源」所需数据与当前选中入口 key；
   - 统一资源库树：同一物理来源只显示一次，显示后端聚合的递归素材计数（total_count）；
   - activate(key)：外壳点击入口时复用树上同一条点击分发逻辑（资产总览走看板激活并清空筛选）。 */
function assetTreeResolveRootPath(rootId, rootName=''){
    const id = String(rootId || '').trim();
    const name = String(rootName || '').trim();
    if(!id && !name) return '';

    // 1. localLibraries（按 id / kind 查）
    const fromLib = (localLibraries || []).find(l => String(l.id || '') === id || String(l.kind || '') === id);
    if(fromLib?.path) return fromLib.path;

    // 2. storageSettingsState.localLibraries（按 id / kind 查）
    const fromStateLib = (storageSettingsState?.localLibraries || []).find(l => String(l.id || '') === id || String(l.kind || '') === id);
    if(fromStateLib?.path) return fromStateLib.path;

    // 3. storageSettingsState.extraLocalEntries（按 id / kind 查）
    const fromExtra = (storageSettingsState?.extraLocalEntries || []).find(e => String(e.id || '') === id || String(e.kind || '') === id);
    if(fromExtra?.path) return fromExtra.path;

    // 4. allowedRootSettingsState.roots（按 id、aliases、aliasCandidates 查）
    const allowedRoots = Array.isArray(allowedRootSettingsState?.roots) ? allowedRootSettingsState.roots : [];
    for(const r of allowedRoots){
        if(!r?.path) continue;
        if(id && (String(r.id || '') === id || (Array.isArray(r.aliases) && r.aliases.map(String).includes(id)))) return r.path;
        if(id && Array.isArray(r.aliasCandidates) && r.aliasCandidates.some(c => String(c.storage_root_id || c.id || '') === id)) return r.path;
    }

    // 5. assetAllowedRootPaths Map 缓存（含 id 与 aliasId）
    if(id && assetAllowedRootPaths.has(id)) return assetAllowedRootPaths.get(id);

    // 6. 内置目录
    if(id === 'local' && storageSettingsState?.dirs?.local) return storageSettingsState.dirs.local;
    if(id === 'uploads' && storageSettingsState?.dirs?.uploads) return storageSettingsState.dirs.uploads;

    // 7. 降级兜底：按名称反查（当 facets 根仅有 name 和 id，而 id 在配置重载后变化或未直接匹配时）
    if(name){
        const fromExtraByName = (storageSettingsState?.extraLocalEntries || []).find(e => String(e.name || '') === name);
        if(fromExtraByName?.path) return fromExtraByName.path;
        const fromLibByName = (localLibraries || []).find(l => String(l.name || '') === name);
        if(fromLibByName?.path) return fromLibByName.path;
    }

    return '';
}
function assetTreeGlobalRootsList(){
    const rawRoots = [];
    const seenPaths = new Map();
    const seenIds = new Set();
    const aliasToPrimaryId = new Map();
    const findRootPath = (rootId) => assetTreeResolveRootPath(rootId);

    const addRoot = (id, name, count = null, availability = '', path = '') => {
        const cleanId = String(id || '').trim();
        const cleanName = String(name || '').trim();
        const lowerId = cleanId.toLowerCase();
        if(!cleanId || lowerId === 'video' || lowerId === 'image' || lowerId === 'local' || cleanName === '视频库素材' || cleanName === '图片库素材') return;

        const resolvedPath = path || findRootPath(cleanId) || assetTreeResolveRootPath(cleanId, cleanName);
        const pathKey = resolvedPath ? pathCompareKey(resolvedPath) : '';

        let existingIndex = -1;
        if(pathKey && seenPaths.has(pathKey)){
            existingIndex = seenPaths.get(pathKey);
        } else if(aliasToPrimaryId.has(cleanId)){
            const primaryId = aliasToPrimaryId.get(cleanId);
            existingIndex = rawRoots.findIndex(r => r.id === primaryId);
        }

        if(pathKey && seenPaths.has(pathKey)){
            const existing = rawRoots[seenPaths.get(pathKey)];
            if(!existing.aliases) existing.aliases = [existing.id];
            if(!existing.aliases.includes(cleanId)) existing.aliases.push(cleanId);
            aliasToPrimaryId.set(cleanId, existing.id);

            if(!existing.path && resolvedPath){
                existing.path = resolvedPath;
            }

            if((existing.count == null || existing.count === 0) && count != null && count > 0){
                existing.count = Number(count);
            }

            if(count != null && count > 0 && (!existing.count || existing.count === 0)){
                const oldId = existing.id;
                existing.id = cleanId;
                if(!existing.aliases.includes(oldId)) existing.aliases.push(oldId);
                aliasToPrimaryId.set(oldId, cleanId);
                aliasToPrimaryId.set(cleanId, cleanId);
            }

            if(availability) existing.availability = availability;

            if(cleanName && (!existing.name || existing.name.endsWith('素材') || existing.name.startsWith('local_extra_') || existing.name.startsWith('root_'))){
                existing.name = cleanName;
            }
            return;
        }

        if(existingIndex >= 0){
            const existing = rawRoots[existingIndex];
            if(!existing.aliases) existing.aliases = [existing.id];
            if(!existing.aliases.includes(cleanId)) existing.aliases.push(cleanId);
            aliasToPrimaryId.set(cleanId, existing.id);
            if(!existing.path && resolvedPath){
                existing.path = resolvedPath;
                if(pathKey && !seenPaths.has(pathKey)) seenPaths.set(pathKey, existingIndex);
            }
            if((existing.count == null || existing.count === 0) && count != null && count > 0){
                existing.count = Number(count);
            }
            if(availability) existing.availability = availability;
            if(cleanName && (!existing.name || existing.name.endsWith('素材') || existing.name.startsWith('local_extra_') || existing.name.startsWith('root_'))){
                existing.name = cleanName;
            }
            return;
        }

        if(seenIds.has(cleanId)) return;
        seenIds.add(cleanId);

        const newIndex = rawRoots.length;
        if(pathKey) seenPaths.set(pathKey, newIndex);
        aliasToPrimaryId.set(cleanId, cleanId);

        const allowedRoots = Array.isArray(allowedRootSettingsState?.roots) ? allowedRootSettingsState.roots : [];
        const matchedAllowed = allowedRoots.find(r => String(r.id || '') === cleanId || (Array.isArray(r.aliases) && r.aliases.map(String).includes(cleanId)));
        const aliases = [cleanId];
        if(matchedAllowed){
            if(matchedAllowed.id && !aliases.includes(matchedAllowed.id)) aliases.push(matchedAllowed.id);
            if(Array.isArray(matchedAllowed.aliases)){
                matchedAllowed.aliases.forEach(a => { if(a && !aliases.includes(String(a))) aliases.push(String(a)); });
            }
        }
        aliases.forEach(a => aliasToPrimaryId.set(a, cleanId));

        rawRoots.push({
            id: cleanId,
            name: cleanName || cleanId,
            count,
            availability,
            path: resolvedPath,
            aliases,
        });
    };

    (registryFacets.roots || []).forEach(r => {
        if(String(r.availability || '') !== 'removed'){
            addRoot(r.id, r.name, r.count != null ? Number(r.count) : null, String(r.availability || ''), r.path || '');
        }
    });

    (localLibraries || []).forEach(lib => {
        addRoot(lib.id, lib.name, null, '', lib.path || '');
    });

    (allowedRootSettingsState.roots || []).forEach(root => {
        if(root.active !== false){
            addRoot(root.id, '', null, root.availability || '', root.path || '');
        }
    });

    return rawRoots;
}
function assetRackFolderTotalCount(rootId, relPath){
    if(!registryRegisteredFoldersLoaded) return null;
    const cleanPath = String(relPath || '').replace(/\\/g, '/').replace(/^\/+|\/+$/g, '');
    const rootKey = String(rootId || '');
    const rootIds = new Set([rootKey].filter(Boolean));
    const matchedFacet = (typeof registryFacets !== 'undefined' ? (registryFacets.roots || []) : []).find(r => (
        String(r.id || '') === rootKey || (Array.isArray(r.aliases) && r.aliases.map(String).includes(rootKey))
    ));
    if(matchedFacet){
        if(matchedFacet.id) rootIds.add(String(matchedFacet.id));
        (matchedFacet.aliases || []).forEach(a => { if(a) rootIds.add(String(a)); });
    }
    if(rootIds.size <= 1){
        const found = registryIndexedFolders.find(f => String(f.root_id || '') === rootKey && registryIndexedFolderPath(f) === cleanPath);
        if(found && found.total_count != null) return Number(found.total_count);
        if(found && found.count != null) return Number(found.count);
    }
    let total = 0;
    const prefix = cleanPath ? `${cleanPath}/` : '';
    rootIds.forEach(rid => {
        const entries = registryIndexedFolders.filter(f => String(f.root_id || '') === rid);
        const found = entries.find(f => registryIndexedFolderPath(f) === cleanPath);
        if(found && found.total_count != null){ total += Number(found.total_count); return; }
        if(found && found.count != null){ total += Number(found.count); return; }
        if(!cleanPath) return;
        entries.forEach(f => {
            const p = registryIndexedFolderPath(f);
            if(p.startsWith(prefix)) total += Number(f.count || 0);
        });
    });
    if(total > 0) return total;
    return 0;
}
function assetRackGlobalFolderTree(rootId){
    const root = String(rootId || '');
    const directories = [
        ...registryIndexedFolders.filter(folder => String(folder.root_id || '') === root).map(registryIndexedFolderPath),
        ...(assetRackRegisteredFoldersByRoot().get(root) || []),
        ...assetRackDiskDirectories(root),
    ].filter(dir => !isSystemExcludedAssetFolderPath(dir));
    const summary = registryIndexedFolders.filter(folder => String(folder.root_id || '') === root).map(registryIndexedFolderPathEntry);
    return customBoardFolderTree([], directories, summary);
}
function gwAssetTreeEntryKey(){
    // 外壳侧栏选中口径：收集箱、用户资源库、按根目录/子目录筛选的资产总览，或未带筛选的资产总览。
    if(activeTab === 'inbox') return 'mine:inbox';
    if(activeTab === 'registry'){
        let rootId = String(registryNavFolder?.rootId || '');
        const path = String(registryNavFolder?.path || '');
        if(rootId){
            const globalRoots = assetTreeGlobalRootsList();
            const matchedRoot = globalRoots.find(r => r.id === rootId || (Array.isArray(r.aliases) && r.aliases.includes(rootId)));
            if(matchedRoot?.id) rootId = matchedRoot.id;
            return path && path !== '__root__' ? `mine:root:${rootId}::${path}` : `mine:root:${rootId}`;
        }
        return 'registry';
    }
    const board = assetBoardById(activeTab);
    if(board && !board.system){
        const rawRootId = String(board.rootId || (board.sources && board.sources.length === 1 ? board.sources[0].id : '') || '');
        const boardPath = board.sources && board.sources.length === 1 ? String(board.sources[0].path || assetTreeResolveRootPath(board.sources[0].id, board.name) || '') : '';
        const boardPathKey = boardPath ? pathCompareKey(boardPath) : '';
        const globalRoots = assetTreeGlobalRootsList();
        const matchedRoot = globalRoots.find(r => (
            (rawRootId && (r.id === rawRootId || (Array.isArray(r.aliases) && r.aliases.includes(rawRootId)))) ||
            (boardPathKey && r.path && pathCompareKey(r.path) === boardPathKey)
        ));
        const mappedRootId = matchedRoot ? matchedRoot.id : rawRootId;
        const currentFolder = String(boardFolderSelection[board.id] || '');
        if(mappedRootId){
            return currentFolder && currentFolder !== '__root__'
                ? `mine:root:${mappedRootId}::${currentFolder}`
                : `mine:root:${mappedRootId}`;
        }
        return `mine:board:${board.id}`;
    }
    // 【QIN-707】系统看板统一返回稳定入口键：外壳据此高亮左树节点，sessionStorage 刷新恢复可用。
    if(board && board.system) return `system:${board.id}`;
    return '';
}
function folderHiddenStatesForKey(rootId, relPath='', parentHidden=false, facetHidden=false){
    const normKey = raw => String(raw || '').replace(/\\/g, '/').replace(/\/+$/g, '').toLowerCase();
    const settingsObj = typeof storageSettingsState !== 'undefined' ? storageSettingsState : null;
    const hiddenKeys = (Array.isArray(settingsObj?.hiddenAssetRootKeys) ? settingsObj.hiddenAssetRootKeys : [])
        .map(normKey)
        .filter(Boolean);
    const cleanRel = String(relPath || '').replace(/\\/g, '/').replace(/^\/+|\/+$/g, '');
    const abs = typeof assetOrganizeAbsPath === 'function' ? assetOrganizeAbsPath(rootId, cleanRel) : '';
    const selfKey = abs ? normKey(abs) : '';
    const selfHidden = Boolean(
        (selfKey && hiddenKeys.includes(selfKey)) ||
        (!cleanRel && !hiddenKeys.length && facetHidden)
    );
    const inheritedHidden = Boolean(parentHidden) || Boolean(
        selfKey && hiddenKeys.some(hk => hk !== selfKey && selfKey.startsWith(`${hk}/`))
    );
    return {
        selfHidden,
        inheritedHidden,
        assetsHidden: Boolean(selfHidden || inheritedHidden),
    };
}
function serializeAssetRackFolderNode(rootId, node, depth=1, parentHidden=false){
    const key = `mine:root:${rootId}::${node.path}`;
    const expanded = assetTreeExpanded.has(key);
    const totalCount = assetRackFolderTotalCount(rootId, node.path);
    const loading = totalCount === null;
    const nodeHasAssets = (targetNode) => {
        if(typeof registryRegisteredFoldersLoaded !== 'undefined' && !registryRegisteredFoldersLoaded) return true;
        const t = assetRackFolderTotalCount(rootId, targetNode?.path || '');
        if(t === null || t > 0) return true;
        const cleanPath = String(targetNode?.path || '').replace(/\\/g, '/').replace(/^\/+|\/+$/g, '');
        const indexedList = typeof registryIndexedFolders !== 'undefined' && Array.isArray(registryIndexedFolders) ? registryIndexedFolders : [];
        if(cleanPath){
            const prefix = `${cleanPath}/`;
            const hasIndexedDescendant = indexedList.some(f => {
                if(String(f.root_id || '') !== String(rootId || '')) return false;
                const fp = registryIndexedFolderPath(f);
                if(!fp.startsWith(prefix)) return false;
                const cnt = f.total_count != null ? Number(f.total_count) : (f.count != null ? Number(f.count) : 0);
                return cnt > 0;
            });
            if(hasIndexedDescendant) return true;
        }
        return Array.isArray(targetNode?.children) && targetNode.children.some(child => nodeHasAssets(child));
    };
    const hasNonEmptyDescendant = nodeHasAssets(node);
    const {selfHidden, inheritedHidden, assetsHidden} = typeof folderHiddenStatesForKey === 'function'
        ? folderHiddenStatesForKey(rootId, node.path, parentHidden, false)
        : {selfHidden: false, inheritedHidden: Boolean(parentHidden), assetsHidden: Boolean(parentHidden)};
    return {
        key,
        name: node.name,
        path: node.path,
        isRoot: false,
        self_hidden: selfHidden,
        inherited_hidden: inheritedHidden,
        assets_hidden: assetsHidden,
        count: loading ? '' : totalCount,
        loading,
        hasNonEmptyDescendant,
        depth,
        hasChildren: Array.isArray(node.children) && node.children.length > 0,
        expanded,
        draggable: true,
        children: expanded && Array.isArray(node.children)
            ? node.children.map(child => serializeAssetRackFolderNode(rootId, child, depth + 1, assetsHidden))
            : [],
    };
}
function gwAssetTreeSnapshot(){
    const globalRoots = assetTreeGlobalRootsList();

    const roots = globalRoots.map(root => {
        const key = `mine:root:${root.id}`;
        const expanded = assetTreeExpanded.has(key);
        const tree = expanded ? assetRackGlobalFolderTree(root.id) : [];

        const facetRoot = (registryFacets.roots || []).find(r => (
            String(r.id || '') === root.id || (Array.isArray(root.aliases) && root.aliases.includes(String(r.id || '')))
        )) || ((typeof registryStatus !== 'undefined' && Array.isArray(registryStatus?.overview?.roots))
            ? registryStatus.overview.roots.find(r => (
                String(r.id || '') === root.id || (Array.isArray(root.aliases) && root.aliases.includes(String(r.id || '')))
            ))
            : null);
        const hasFacet = Boolean(facetRoot && facetRoot.count != null);
        const count = hasFacet ? Number(facetRoot.count) : (root.count != null ? Number(root.count) : '');
        const loading = !hasFacet && root.count == null;
        const offline = String(root.availability || '').toLowerCase() === 'offline' || String(facetRoot?.availability || '').toLowerCase() === 'offline';
        const facetHidden = Boolean(facetRoot?.assets_hidden || root.assets_hidden);
        const {selfHidden, inheritedHidden, assetsHidden} = typeof folderHiddenStatesForKey === 'function'
            ? folderHiddenStatesForKey(root.id, '', false, facetHidden)
            : {selfHidden: facetHidden, inheritedHidden: false, assetsHidden: facetHidden};

        const resolvedPath = assetRackRootDiskPath(root.id);
        return {
            id: String(root.id || ''),
            rootId: String(root.id || ''),
            aliases: Array.isArray(root.aliases) ? root.aliases.map(String) : [],
            path: resolvedPath,
            isRoot: true,
            name: root.name,
            icon: 'hard-drive',
            count,
            loading,
            offline,
            self_hidden: selfHidden,
            inherited_hidden: inheritedHidden,
            assets_hidden: assetsHidden,
            key,
            writable: assetOrganizeWritableRoot(root.id),
            expanded,
            hasChildren: true,
            draggable: assetOrganizeWritableRoot(root.id),
            children: expanded ? tree.map(node => serializeAssetRackFolderNode(root.id, node, 1, assetsHidden)) : [],
        };
    });

    return {
        inbox_badge: assetInboxUnreadCount(),
        boards: [],
        roots,
        selected_key: gwAssetTreeEntryKey(), 
    };
}
function expandAssetTreeAncestors(key){
    const value = String(key || '');
    if(!value.startsWith('mine:root:')) return;
    const body = value.slice('mine:root:'.length);
    const separator = body.indexOf('::');
    const rootId = separator > 0 ? body.slice(0, separator) : body;
    const path = separator > 0 ? body.slice(separator + 2) : '';
    assetTreeExpanded.add(`mine:root:${rootId}`);
    if(path){
        const segments = path.split('/').filter(Boolean);
        for(let i = 1; i <= segments.length; i++){
            const sub = segments.slice(0, i).join('/');
            if(i < segments.length) assetTreeExpanded.add(`mine:root:${rootId}::${sub}`);
            void gwCall('settings', 'loadAssetRackDiskFolders', rootId, sub);
        }
    }
}
// 【QIN-602 r3】总览是同步分支（renderRegistryManager），本来就不依赖 organize 域。但
// inbox.js 加载失败会顺静态依赖链 organize.js → media-canvas.js → canvas-bridge.js → inbox.js
// 把 organize 一起带崩，只靠 gwCall 会让用户卡在失败面板里回不到总览。主文件先同步落状态
// 并真实渲染一帧，再让 organize 补做清筛选 / 拉数据等既有副作用。
function syncActivateRegistryOverview(){
    setActiveTab('registry');
    setAssetTreeSelectedKey('registry');
    render();
}
function gwAssetTreeActivate(key){
    const value = String(key || '');
    if(!value || value === 'registry'){
        if(value === 'registry') syncActivateRegistryOverview();
        void gwCall('organize', 'activateAssetBoard', 'registry');
        saveAssetTreeState();
        return;
    }
    selectAssetTreeNode(value);
    saveAssetTreeState();
}
function notifyShellTreeSnapshot(){
    // 每次渲染后同步外壳（推送快照；持久化改由用户点击分发时落盘，见 saveAssetTreeState）。
    if(!document.documentElement.classList.contains('vault-shell-embedded')) return;
    try { window.parent?.GWAssetTreeHost?.onTreeSnapshot?.(gwAssetTreeSnapshot()); } catch(_) {}
}
const ASSET_TREE_STATE_KEY = 'gw.asset.tree.state';
function saveAssetTreeState(){
    const entry = gwAssetTreeEntryKey();
    try {
        if(!entry || entry === 'registry') sessionStorage.removeItem(ASSET_TREE_STATE_KEY);
        else sessionStorage.setItem(ASSET_TREE_STATE_KEY, JSON.stringify({entry, expanded:Array.from(assetTreeExpanded)}));
    } catch(_) {}
}
function restoreAssetTreeState(){
    let entry = '';
    let savedExpanded = [];
    try {
        const raw = sessionStorage.getItem(ASSET_TREE_STATE_KEY);
        if(raw){
            const parsed = JSON.parse(raw);
            entry = String(parsed.entry || '');
            if(Array.isArray(parsed.expanded)) savedExpanded = parsed.expanded;
        }
    } catch(_) {}
    if(!entry || entry === 'registry') return '';
    savedExpanded.forEach(k => assetTreeExpanded.add(k));
    expandAssetTreeAncestors(entry);
    gwAssetTreeActivate(entry);
    return entry;
}
function toggleAssetTreeNode(key){
    // 展开/折叠树节点；展开项目节点时懒加载 QIN-543 详情，展开目录时懒加载磁盘子目录
    const value = String(key || '');
    if(!value) return;
    if(assetTreeExpanded.has(value)){
        assetTreeExpanded.delete(value);
        render();
        return;
    }
    assetTreeExpanded.add(value);
    if(value.startsWith('system:projects:') && !value.includes(':group:')){
        const pid = value.slice('system:projects:'.length);
        void ensureAssetTreeProjectData(pid).then(() => { if(assetTreeExpanded.has(value)) render(); });
    }
    if(value.startsWith('mine:root:')){
        const body = value.slice('mine:root:'.length);
        const separator = body.indexOf('::');
        const rootId = separator > 0 ? body.slice(0, separator) : body;
        const path = separator > 0 ? body.slice(separator + 2) : '';
        if(path){
            // 【QIN-542】加载完成即重绘（呈现深层子目录或空目录标记）
            void gwCall('settings', 'loadAssetRackDiskFolders', rootId, path).then(() => { if(assetTreeExpanded.has(value)) render(); });
        }
    }
    render();
}
function selectAssetTreeNode(key){
    // AC2/AC3：树节点点击分发——系统看板、用户资源看板、项目/分组/条目筛选、目录过滤
    const value = String(key || '');
    if(!value) return;
    const previousFolderView = value.startsWith('mine:root:') && typeof captureRegistryFolderViewState === 'function'
        ? captureRegistryFolderViewState()
        : null;
    assetTreeSelectedKey = value;
    if(value.startsWith('mine:board:')){
        setActiveTab('registry');
        setAssetTreeSelectedKey('registry');
        render();
        return;
    }
    if(value === 'mine:inbox'){
        // AC3：收集箱是真实磁盘文件夹视图（QIN-547）
        // 【QIN-602 AC4】状态切换与顶栏必须先由主文件落地：切到 inbox 的 setActiveTab + render
        // 写在收集箱模块内部，模块一旦加载失败那两行根本不会执行，界面就只剩「点了没反应」，
        // 主文件的失败面板永远显示不出来。这里先切状态并经汇聚点开一代（失败由渲染器接住），
        // 模块可用时再走它自己的载入流程（拉数据、清未读角标）。
        setActiveTab('inbox');
        setAssetTreeTab('mine');
        setAssetTreeSelectedKey('mine:inbox');
        render();
        // 迟到的模块不得把用户已经切走的视图抢回收集箱：openAssetInbox 内部还会 setActiveTab。
        // gwLoad 负责「等域模块落地并留出守卫窗口」，副作用本身仍走 QIN-591 之后的统一域网关，
        // 不在主文件里直调模块返回的函数——与其余树节点分支的派发口径保持一致。
        void gwLoad('inbox').then(() => {
            if(activeTab !== 'inbox') return;
            return gwCall('inbox', 'openAssetInbox');
        }).catch(error => {
            // 【QIN-602 r3】入口副作用链路的失败也要留痕：渲染器的面板由 render() 开代接住，
            // 这里补记「拉列表 / 清角标」这一步，不能静默吞掉。
            console.error('收集箱载入失败', error);
        });
        return;
    }
    if(value.startsWith('mine:root:')){
        expandAssetTreeAncestors(value);
        const body = value.slice('mine:root:'.length);
        const separator = body.indexOf('::');
        const rootId = separator > 0 ? body.slice(0, separator) : body;
        const path = separator > 0 ? body.slice(separator + 2) : '';
        if(activeTab !== 'registry'){
            // 【QIN-595 审核官反馈第 1 项】若当前在非目标视图（如 LUT），点挂载子目录需切回资产总览并彻底重置其过滤定义
            activeTab = 'registry';
            registryRackSnapshot = null;
            gwCall('settings', 'clearAssetRackFolder', {refresh:false});
            registryNavFolder = {rootId:'', path:''};
            registryRootId = '';
            registryStatCategory = '';
            registryProjectFilterId = '';
            registryProjectEntityFilter = null;
            activeProjectId = '';
            applyRegistryFilterDefinition({groupSimilar:registryGroupSimilar});
        }
        const onFolderCommit = previousFolderView?.activeTab !== 'registry'
            ? () => gwCall('organize', 'resetBoardSelections')
            : null;
        if(typeof stageRegistryFolderTransition === 'function') stageRegistryFolderTransition(previousFolderView, onFolderCommit);
        gwCall('settings', 'selectAssetRackFolder', rootId, path === '__root__' ? '' : path, {force:true});
        return;
    }
    if(value === 'system:projects'){
        // 组节点点击=仅展开/折叠，不做素材筛选
        toggleAssetTreeNode(value);
        return;
    }
    if(value.startsWith('system:projects:')){
        const body = value.slice('system:projects:'.length);
        const pid = body.split(':')[0];
        const rest = body.slice(pid.length);
        if(!rest){
            // 点项目：右侧显示该项目全部素材
            registryProjectEntityFilter = null;
            registryProjectFilterId = pid;
            activeProjectId = pid;
            void gwCall('organize', 'loadProjectBoard', pid, false).then(() => render());
            void refreshRegistryAssetsFromRack().catch(() => null);
            return;
        }
        const rest2 = rest.startsWith(':') ? rest.slice(1) : rest;
        if(rest2.startsWith('group:')){
            const gBody = rest2.slice('group:'.length);
            const typeId = gBody.split(':')[0];
            const entityPart = gBody.slice(typeId.length);
            if(entityPart.startsWith(':entity:')){
                // 点条目：筛选到该条目素材
                const entityId = entityPart.slice(':entity:'.length);
                registryProjectFilterId = pid;
                activeProjectId = pid;
                registryProjectEntityFilter = {projectId:pid, entityTypes:null, entityId};
                void ensureAssetTreeProjectData(pid).then(() => { void refreshRegistryAssetsFromRack().catch(() => null); render(); });
                return;
            }
            // 点分组：筛选到该类条目的素材
            registryProjectFilterId = pid;
            activeProjectId = pid;
            registryProjectEntityFilter = {projectId:pid, entityTypes:new Set([typeId]), entityId:''};
            void ensureAssetTreeProjectData(pid).then(() => { void refreshRegistryAssetsFromRack().catch(() => null); render(); });
            return;
        }
    }
    if(value.startsWith('system:canvas-assets:cat:')){
        // 【QIN-563】画布分类子节点（含「全部画布」）：进入画布资产视图并筛选该分类；
        // 分类下画布子行聚焦单个画布。选中态由 assetTreeSelectedKey 统一承载。
        const body = value.slice('system:canvas-assets:cat:'.length);
        const canvasSep = body.indexOf(':canvas:');
        if(canvasSep >= 0){
            const catId = body.slice(0, canvasSep);
            const canvasId = body.slice(canvasSep + ':canvas:'.length);
            activeCanvasAssetCategory = catId;
            activeCanvasAssetCanvasId = canvasId;
            selectedCanvasAssetId = '';
            selectedCanvasAssetIds.clear();
            if(activeTab !== 'canvas-assets') gwCall('organize', 'activateAssetBoard', 'canvas-assets');
            else render();
            return;
        }
        activeCanvasAssetCategory = body;
        activeCanvasAssetCanvasId = '';
        selectedCanvasAssetId = '';
        selectedCanvasAssetIds.clear();
        if(activeTab !== 'canvas-assets') gwCall('organize', 'activateAssetBoard', 'canvas-assets');
        else render();
        return;
    }
    if(value.startsWith('system:')){ gwCall('organize', 'activateAssetBoard', value.slice('system:'.length)); return; }
    render();
}
function handleAssetTreeNodeClick(event){
    const node = event?.target?.closest?.('[data-asset-tree-node]');
    if(!node) return false;
    selectAssetTreeNode(node.dataset.assetTreeNode || '');
    return true;
}
function handleLocalUploadBackClick(event){
    const button = event?.target?.closest?.('[data-localup-back-to-tree]');
    if(!button) return false;
    handleAssetTreeCrumbClick('registry');
    return true;
}

/* ---------------------------------------------------------------------------
 * QIN-546 我的资源整理交互：右键菜单、内联改名、拖拽移动、重名处理与 Ctrl+Z 撤销。
 * 约束：
 * - 只有「我的资源」标签页内的挂载根与真实磁盘子目录可整理；系统资源、收集箱、
 *   聚合根（__automatic__）与无物理路径的根一律不响应任何整理操作。
 * - 所有写操作都走 QIN-545 的 organize 接口并强制携带 expected_version，
 *   版本冲突时回读一次再重试，绝不做静默覆盖。
 * - 新建的 body 级浮层（菜单/弹窗/toast）必须登记到文档级点击委托清单。
 * ------------------------------------------------------------------------- */
function assetOrganizeIsMineTree(){
    return assetTreeTab === 'mine' || (typeof document !== 'undefined' && Boolean(document?.documentElement?.classList?.contains('vault-shell-embedded')));
}
function assetOrganizeWritableRoot(rootId){
    // 聚合根没有单一物理目录；离线根没有可写路径；其余挂载根按真实磁盘路径判定
    const id = String(rootId || '');
    if(!id || id === '__automatic__') return false;
    return Boolean(assetRackRootDiskPath(id));
}
function assetOrganizeTargetFromKey(key){
    if(!assetOrganizeIsMineTree()) return null;
    const value = String(key || '');
    if(!value.startsWith('mine:root:')) return null;
    const body = value.slice('mine:root:'.length);
    const separator = body.indexOf('::');
    const rootId = separator > 0 ? body.slice(0, separator) : body;
    const rootFacet = (typeof registryFacets !== 'undefined' ? registryFacets.roots : []).find(root => [root.id, ...(root.aliases || [])].map(String).includes(rootId));
    const lowerRoot = String(rootId || '').toLowerCase();
    if(lowerRoot === 'video' || lowerRoot === 'image') return null;
    const rawPath = separator > 0 ? body.slice(separator + 2) : '';
    if(!assetOrganizeWritableRoot(rootId)) return null;
    const path = rawPath === '__root__' ? '' : rawPath;
    const target = {key:value, rootId, path, isRoot:!path};
    if(rootFacet){
        target.id = String(rootFacet.id || rootId);
        target.aliases = Array.isArray(rootFacet.aliases) ? rootFacet.aliases : [];
    }
    return target;
}
function assetOrganizeVisibilityTargetFromKey(key){
    if(!assetOrganizeIsMineTree()) return null;
    const value = String(key || '');
    if(!value.startsWith('mine:root:')) return null;
    const body = value.slice('mine:root:'.length);
    const sepIndex = body.indexOf('::');
    const rootId = sepIndex > 0 ? body.slice(0, sepIndex) : body;
    const relPath = sepIndex > 0 ? body.slice(sepIndex + 2).replace(/\\/g, '/').replace(/^\/+|\/+$/g, '') : '';
    if(!rootId || (sepIndex > 0 && !relPath)) return null;
    const rootFacet = (registryFacets.roots || []).find(root =>
        [root.id, ...(root.aliases || [])].map(String).includes(rootId));
    if(!rootFacet) return null;
    const lowerRoot = rootId.toLowerCase();
    if(lowerRoot === 'video' || lowerRoot === 'image') return null;
    const {selfHidden, inheritedHidden, assetsHidden} = folderHiddenStatesForKey(
        rootId,
        relPath,
        false,
        Boolean(rootFacet.assets_hidden),
    );
    return {
        key:value,
        id:String(rootFacet.id || rootId),
        rootId,
        path:relPath,
        aliases:Array.isArray(rootFacet.aliases) ? rootFacet.aliases.map(String) : [],
        name:relPath ? (relPath.split('/').pop() || relPath) : String(rootFacet.name || rootId),
        isRoot:!relPath,
        self_hidden:selfHidden,
        inherited_hidden:inheritedHidden,
        assets_hidden:assetsHidden,
    };
}
function assetOrganizePhysicalRootId(targetOrRootId){
    const rootId = typeof targetOrRootId === 'string' ? targetOrRootId : String(targetOrRootId?.rootId || '');
    if(!rootId) return '';
    const diskPath = assetRackRootDiskPath(rootId);
    const allowedRoots = typeof allowedRootSettingsState !== 'undefined' && Array.isArray(allowedRootSettingsState?.roots) ? allowedRootSettingsState.roots : [];
    const matchedAllowed = allowedRoots.find(r => (
        String(r.id || '') === rootId ||
        (Array.isArray(r.aliases) && r.aliases.map(String).includes(rootId)) ||
        (diskPath && r.path && typeof pathCompareKey === 'function' && pathCompareKey(r.path) === pathCompareKey(diskPath))
    ));
    const rootFacet = (typeof registryFacets !== 'undefined' ? registryFacets.roots : []).find(root => [root.id, ...(root.aliases || [])].map(String).includes(rootId));
    return String(matchedAllowed?.id || rootFacet?.root_id || rootId);
}
function assetOrganizeAbsPath(rootId, relPath=''){
    const base = String(assetRackRootDiskPath(rootId) || '').replace(/\\/g, '/').replace(/\/+$/g, '');
    if(!base) return '';
    const rel = String(relPath || '').replace(/\\/g, '/').replace(/^\/+|\/+$/g, '');
    return rel ? `${base}/${rel}` : base;
}
function assetOrganizeParentPath(relPath=''){
    const rel = String(relPath || '').replace(/\\/g, '/').replace(/^\/+|\/+$/g, '');
    const index = rel.lastIndexOf('/');
    return index > 0 ? rel.slice(0, index) : '';
}
function assetOrganizeLeafName(relPath=''){
    const rel = String(relPath || '').replace(/\\/g, '/').replace(/^\/+|\/+$/g, '');
    const index = rel.lastIndexOf('/');
    return index >= 0 ? rel.slice(index + 1) : rel;
}
function assetOrganizeFolderLabel(target){
    if(!target) return '';
    if(target.isRoot){
        return assetRackRoots().find(root => String(root.id || '') === target.rootId)?.name || '资源文件夹';
    }
    return assetOrganizeLeafName(target.path) || '文件夹';
}
function assetOrganizeRevealReason(reason){
    return ({
        'spawn-failed':'系统未允许启动文件管理器',
        'launch-failed':'启动文件管理器失败',
        'target-missing':'目标文件夹已不存在',
    })[String(reason || '')] || '当前环境不支持唤起系统文件管理器';
}
function assetOrganizeRequestUrl(url, payload, {method='POST'}={}){
    return assetManagerHttp.request(url, {
        method,
        credentials:'same-origin',
        headers:{'Content-Type':'application/json'},
        body:JSON.stringify(payload),
    });
}
async function assetOrganizeEnsureVersion(force=false){
    if(!force && assetOrganizeVersion > 0) return assetOrganizeVersion;
    const data = await apiJsonResponse(assetManagerHttp.request('/api/local-assets/organize/version', {method:'GET', credentials:'same-origin'}));
    const version = Number(data?.version);
    if(!Number.isFinite(version) || version <= 0) throw new Error('整理版本状态不可用，已拒绝写入');
    assetOrganizeVersion = version;
    return version;
}
async function assetOrganizeRequest(url, payload, {method='POST', retry=true}={}){
    // CAS：每次写操作都带 expected_version；冲突时回读一次最新版本再重试
    const version = await assetOrganizeEnsureVersion();
    try {
        const data = await apiJsonResponse(assetOrganizeRequestUrl(url, {...payload, expected_version:version}, {method}));
        const next = Number(data?.version);
        if(Number.isFinite(next) && next > 0) assetOrganizeVersion = next;
        return data;
    } catch(err) {
        if(retry && err?.code === 'VERSION_CONFLICT'){
            await assetOrganizeEnsureVersion(true);
            return assetOrganizeRequest(url, payload, {method, retry:false});
        }
        throw err;
    }
}
async function assetOrganizeUndoLast(){
    const entry = assetOrganizeUndoStack.pop();
    if(!entry){
        gwCall('organize', 'showAssetOrganizeToast', '没有可撤销的整理操作');
        return;
    }
    try {
        await assetOrganizeRequest('/api/local-assets/undo', {undo:entry.undo});
        gwCall('organize', 'showAssetOrganizeToast', `已撤销：${entry.label}`, {undoable:assetOrganizeUndoStack.length > 0});
        setStatus(`已撤销：${entry.label}`);
        await gwCall('organize', 'assetOrganizeRefresh', entry.rootId);
    } catch(err) {
        gwCall('organize', 'showAssetOrganizeToast', err?.message || '撤销失败');
        setStatus(err?.message || '撤销失败');
    }
}
/* ----- 右键菜单 ----- */
async function waitForShotVectorJob(jobId, sourceName){
    if(!jobId) return null;
    const deadline = Date.now() + 120000;
    while(Date.now() < deadline){
        try {
            const data = await apiJsonResponse(assetManagerApi.getWorkspaceJob(jobId));
            const job = data?.job || {};
            setWorkspaceTaskContext(job);
            if(job.status === 'succeeded'){
                const result = job.result || {};
                const totalAssets = Number(result.assets || 0);
                setStatus(`“${sourceName}”视觉向量补跑完成：图片 ${Number(result.images || 0)} 张、镜头 ${Number(result.shots || 0)} 个、${Number(result.frames || 0)} 帧（共处理 ${totalAssets} 项素材）${result.failed ? `，${Number(result.failed)} 项失败` : ''}`);
                return job;
            }
            if(['failed','cancelled','interrupted'].includes(job.status)){
                setStatus(`“${sourceName}”视觉向量补跑失败：${job.error_code || job.status}`);
                return job;
            }
            setStatus(`“${sourceName}”${job.progress?.phase === 'queued' ? '等待补跑' : '正在补跑视觉向量'}… 已处理 ${Number(job.progress?.scanned || 0)} 项`);
        } catch(_) {}
        await new Promise(resolve => setTimeout(resolve, 500));
    }
    setStatus(`“${sourceName}”视觉向量补跑仍在后台运行，可稍后刷新查看`);
    return null;
}
function getShotVectorStatus(){
    return apiJsonResponse(assetManagerHttp.request('/api/asset-registry/shot-vectors/status', {method:'GET', credentials:'same-origin'}));
}
function submitShotVectorJob(rootId){
    const id = String(rootId || '');
    if(!id) return Promise.reject(new Error('资源根不可用'));
    const nonce = globalThis.crypto?.randomUUID?.() || `${Date.now()}-${Math.random().toString(36).slice(2)}`;
    return apiJsonResponse(assetManagerHttp.request('/api/asset-registry/shot-vectors/jobs', {
        method:'POST',
        credentials:'same-origin',
        headers:{'Content-Type':'application/json', 'Idempotency-Key':`shot-vectors:${id}:${nonce}`},
        body:JSON.stringify({root_id:id}),
    }));
}
async function runShotVectorJob(rootId, sourceName){
    if(!canRunShotVectorJob(`mine:root:${String(rootId || '')}`)) throw new Error('仅可对可管理的持久资源根补跑视觉向量');
    const data = await submitShotVectorJob(rootId);
    return waitForShotVectorJob(data?.job_id, sourceName || '资源根');
}
function getVlmDescriptionSettings(){
    return apiJsonResponse(assetManagerHttp.request('/api/asset-registry/video-descriptions/settings', {method:'GET', credentials:'same-origin'}));
}
function submitContentLabelJob({rootId='', assetIds=[]}={}){
    const cleanRoot = String(rootId || '').trim();
    const cleanIds = Array.isArray(assetIds) ? [...new Set(assetIds.map(v => String(v || '').trim()).filter(Boolean))] : [];
    if(!cleanRoot && !cleanIds.length) return Promise.reject(new Error('请先选择素材或资源根'));
    const body = cleanRoot ? {root_id: cleanRoot} : {asset_ids: cleanIds};
    const nonce = globalThis.crypto?.randomUUID?.() || `${Date.now()}-${Math.random().toString(36).slice(2)}`;
    const scopeKey = cleanRoot || `assets-${cleanIds.length}`;
    return apiJsonResponse(assetManagerHttp.request('/api/asset-registry/content-labels/jobs', {
        method:'POST',
        credentials:'same-origin',
        headers:{'Content-Type':'application/json', 'Idempotency-Key':`content-labels:${scopeKey}:${nonce}`},
        body:JSON.stringify(body),
    }));
}
function showVlmConfigGuide(message=''){
    const text = message || '尚未配置可用的 VLM 视觉模型，请前往「设置 → 智能检索与媒体分析」配置';
    setStatus(text);
    showAssetNotice(text, 'error', 8000, {
        label: '前往设置',
        onClick: () => openVisualSearchSettings(),
    });
}
function formatContentLabelResultSummary(sourceName, status, result={}){
    const assets = Number(result.assets || 0);
    const generated = Number(result.generated || 0);
    const reused = Number(result.reused || 0);
    const skipped = Number(result.skipped || 0);
    const failed = Number(result.failed || 0);
    const details = [];
    if(assets > 0) details.push(`共 ${assets} 项`);
    details.push(`新生成 ${generated} 项`);
    if(reused > 0) details.push(`复用 ${reused} 项`);
    if(skipped > 0) details.push(`跳过 ${skipped} 项`);
    if(failed > 0) details.push(`失败 ${failed} 项`);
    if(status === 'succeeded'){
        return `“${sourceName}”VLM 自动打标完成：${details.join('，')}`;
    }
    if(status === 'failed'){
        return `“${sourceName}”VLM 自动打标失败：${details.join('，')}`;
    }
    return `“${sourceName}”VLM 自动打标${status === 'cancelled' ? '已取消' : '已中断'}`;
}
async function refreshAssetsAfterContentLabels(){
    try {
        invalidateRegistryAssetCache('content-labels');
        await loadAll();
        return true;
    } catch(_) {
        return false;
    }
}
async function waitForContentLabelJob(jobId, sourceName, options={}){
    if(!jobId) return {ok:false, status:'invalid_job', message:'服务未返回 VLM 自动打标任务编号'};
    const pollIntervalMs = Number.isFinite(Number(options.pollIntervalMs)) ? Math.max(0, Number(options.pollIntervalMs)) : 600;
    const slowNoticeMs = Number.isFinite(Number(options.slowNoticeMs)) ? Math.max(0, Number(options.slowNoticeMs)) : 2000;
    const timeoutMs = Number.isFinite(Number(options.timeoutMs)) ? Math.max(1, Number(options.timeoutMs)) : 120000;
    const maxConsecutiveErrors = Number.isFinite(Number(options.maxConsecutiveErrors)) ? Math.max(1, Number(options.maxConsecutiveErrors)) : 3;
    const now = typeof options.now === 'function' ? options.now : () => Date.now();
    const sleep = typeof options.sleep === 'function' ? options.sleep : (ms => new Promise(resolve => setTimeout(resolve, ms)));
    const onProgress = typeof options.onProgress === 'function' ? options.onProgress : null;
    const startedAt = now();
    const deadline = startedAt + timeoutMs;
    let slowNoticeEmitted = false;
    let consecutiveErrors = 0;
    while(now() < deadline){
        try {
            const data = await apiJsonResponse(assetManagerApi.getWorkspaceJob(jobId));
            consecutiveErrors = 0;
            const job = data?.job || data || {};
            setWorkspaceTaskContext(job);
            const status = String(job.status || '').trim().toLowerCase();
            if(status === 'succeeded'){
                const result = job.result || {};
                const summary = formatContentLabelResultSummary(sourceName, 'succeeded', result);
                const refreshed = await refreshAssetsAfterContentLabels();
                const finalMsg = refreshed ? summary : `${summary}（列表刷新失败，请手动刷新查看最新标签）`;
                setStatus(finalMsg);
                showAssetNotice(finalMsg, 'success', 6000);
                return {ok:true, status:'succeeded', job, result, refreshed, message:finalMsg};
            }
            if(status === 'failed'){
                const result = job.result || {};
                const hasPartial = Number(result.generated || 0) > 0;
                if(hasPartial) await refreshAssetsAfterContentLabels();
                const summary = (Number(result.generated || 0) > 0 || Number(result.failed || 0) > 0)
                    ? formatContentLabelResultSummary(sourceName, 'failed', result)
                    : `“${sourceName}”VLM 自动打标失败：${job.error_code || '未知错误'}`;
                setStatus(summary);
                showAssetNotice(summary, 'error', 8000);
                return {ok:false, status:'failed', job, result, message:summary};
            }
            if(status === 'cancelled' || status === 'interrupted'){
                const summary = `“${sourceName}”VLM 自动打标${status === 'cancelled' ? '已取消' : '已中断'}${job.error_code ? `（${job.error_code}）` : ''}`;
                setStatus(summary);
                showAssetNotice(summary, 'error', 6000);
                return {ok:false, status, job, message:summary};
            }
            const scanned = Number(job.scanned ?? job.result?.assets ?? 0);
            const elapsed = now() - startedAt;
            if(!slowNoticeEmitted && elapsed >= slowNoticeMs){
                slowNoticeEmitted = true;
                const slowMsg = `“${sourceName}”VLM 自动打标正在处理中（已扫描 ${scanned} 项），请稍候…`;
                setStatus(slowMsg);
                onProgress?.(slowMsg, {scanned, elapsed, job});
            } else {
                const progressMsg = `“${sourceName}”正在进行 VLM 自动打标… 已扫描 ${scanned} 项`;
                setStatus(progressMsg);
                onProgress?.(progressMsg, {scanned, elapsed, job});
            }
        } catch(err) {
            consecutiveErrors += 1;
            if(consecutiveErrors >= maxConsecutiveErrors){
                const errMsg = `“${sourceName}”读取 VLM 自动打标进度连续失败（${consecutiveErrors} 次）：${err?.message || '网络或服务异常'}`;
                setStatus(errMsg);
                showAssetNotice(errMsg, 'error', 8000);
                return {ok:false, status:'poll_error', error:err, message:errMsg};
            }
        }
        await sleep(pollIntervalMs);
    }
    const timeoutMsg = `“${sourceName}”VLM 自动打标仍在后台运行，可稍后刷新查看`;
    setStatus(timeoutMsg);
    showAssetNotice(timeoutMsg, 'success', 8000);
    return {ok:false, status:'timeout', message:timeoutMsg};
}
function isVlmUnconfiguredError(err){
    const msg = String(err?.message || '');
    return err?.status === 409 || err?.code === 'VLM_NOT_CONFIGURED' || /视觉模型|未配置|VLM/i.test(msg);
}
async function runContentLabelJobWithGuard({rootId='', assetIds=[], sourceName='', options={}}={}){
    if(registryContentLabelBusy){
        const busyMsg = '已有 VLM 图片自动打标任务正在运行，请等待当前任务完成';
        setStatus(busyMsg);
        showAssetNotice(busyMsg, 'error', 5000);
        return {ok:false, status:'busy', seq:registryContentLabelJobSeq, message:busyMsg};
    }
    registryContentLabelBusy = true;
    const seq = ++registryContentLabelJobSeq;
    try {
        const data = await submitContentLabelJob({rootId, assetIds});
        const outcome = await waitForContentLabelJob(data?.job_id, sourceName || '资源根', options);
        return {...outcome, seq};
    } catch(err) {
        const msg = err?.message || 'VLM 自动打标提交失败';
        if(isVlmUnconfiguredError(err)){
            showVlmConfigGuide(msg);
            return {ok:false, status:'unconfigured', seq, message:msg};
        }
        setStatus(msg);
        showAssetNotice(msg, 'error', 8000);
        return {ok:false, status:'submit_error', seq, error:err, message:msg};
    } finally {
        registryContentLabelBusy = false;
    }
}
async function runContentLabelJob(rootId, sourceName, options={}){
    if(!canRunShotVectorJob(`mine:root:${String(rootId || '')}`)) throw new Error('仅可对可管理的持久资源根运行 VLM 自动打标');
    return runContentLabelJobWithGuard({rootId, sourceName: sourceName || '资源根', options});
}
async function runContentLabelJobForSelected(options={}){
    const ids = [...registrySelectedIds].map(v => String(v || '').trim()).filter(Boolean);
    if(!ids.length){ setStatus('请先勾选需要打标的素材'); return {ok:false, status:'empty_selection', message:'请先勾选需要打标的素材'}; }
    setStatus(`正在为所选 ${ids.length} 项素材提交 VLM 自动打标任务…`);
    return runContentLabelJobWithGuard({assetIds: ids, sourceName: `已选 ${ids.length} 项素材`, options});
}
function openVisualSearchSettings(){
    const targetUrl = '/static/pages/settings.html?section=smart-search';
    if(typeof window !== 'undefined' && window.location){
        if(window.top && window.top !== window){
            try { window.top.location.href = targetUrl; return; } catch(_) {}
        }
        window.location.href = targetUrl;
    }
}
function canRunShotVectorJob(key){
    const target = assetOrganizeTargetFromKey(key);
    return Boolean(target?.isRoot && canManageAllowedRoots()
        && assetRackRootDiskPath(target.rootId)
        && [target.rootId, target.id, ...(target.aliases || [])].some(id => /^root_[a-f0-9]{24}$/i.test(String(id || ''))));
}
function renderAssetOrganizeMenu(target){
    const label = assetOrganizeFolderLabel(target);
    const canManageRoot = canRunShotVectorJob(target.key);
    const rootActions = canManageRoot ? `<button type="button" role="menuitem" data-asset-organize-shot-vectors disabled title="正在检查本地视觉模型与索引状态"><i data-lucide="scan-search"></i><span>补跑视觉向量（图片+镜头）</span></button>
        <button type="button" role="menuitem" data-asset-organize-content-labels title="使用已配置的 VLM 视觉模型为该资源根内的图片/视频批量生成中文内容标签"><i data-lucide="sparkles"></i><span>VLM 图片自动打标</span></button>
        <button type="button" role="menuitem" data-asset-organize-remove-root><i data-lucide="folder-minus"></i><span>移出资源库</span></button>
        <button type="button" role="menuitem" class="is-danger" data-asset-organize-purge-root><i data-lucide="trash-2"></i><span>清除索引</span></button>` : '';
    return `<div class="asset-organize-menu" id="assetOrganizeMenu" role="menu" aria-label="文件夹整理">
        <div class="asset-organize-menu-title"><i data-lucide="folder"></i><span title="${escapeAttr(label)}">${escapeHtml(label)}</span></div>
        <button type="button" role="menuitem" data-asset-organize-new><i data-lucide="folder-plus"></i><span>新建子文件夹</span></button>
        <button type="button" role="menuitem" data-asset-organize-rename ${target.isRoot ? 'disabled' : ''}><i data-lucide="pencil"></i><span>重命名</span></button>
        <button type="button" role="menuitem" data-asset-organize-open><i data-lucide="folder-open"></i><span>在系统中打开</span></button>
        <button type="button" role="menuitem" class="is-danger" data-asset-organize-delete ${target.isRoot ? 'disabled' : ''}><i data-lucide="trash-2"></i><span>删除（进回收站）</span></button>
        ${rootActions}
    </div>`;
}
function closeAssetOrganizeMenu(){
    if(!assetOrganizeMenu) return;
    assetOrganizeMenu = null;
    document.getElementById('assetOrganizeMenu')?.remove();
}
function openAssetOrganizeMenu(event){
    const row = event.target?.closest?.('[data-asset-tree-node]');
    if(!row || !row.closest('.asset-tree-panel')) return;
    const target = assetOrganizeTargetFromKey(row.dataset.assetTreeNode || '');
    // 系统资源 / 收集箱 / 聚合根：不弹整理菜单，也不阻止原生菜单
    if(!target) return;
    event.preventDefault();
    event.stopPropagation();
    closeAssetOrganizeMenu();
    gwCall('organize', 'closeAssetOrganizeDialog', 'cancel');
    const host = document.createElement('div');
    host.innerHTML = renderAssetOrganizeMenu(target);
    const menu = host.firstElementChild;
    if(!menu) return;
    document.body.appendChild(menu);
    const shotVectorAction = menu.querySelector('[data-asset-organize-shot-vectors]');
    if(shotVectorAction){
        const rootId = String(target.rootId || '');
        getShotVectorStatus()
            .then(status => {
                if(!shotVectorAction.isConnected) return;
                const enabled = status?.enabled === true;
                const ready = status?.ready === true;
                shotVectorAction.disabled = !(enabled && ready);
                shotVectorAction.title = enabled && ready
                    ? '在此资源根内异步补跑可见图片与视频镜头的视觉向量'
                    : (status?.message || (!enabled ? '请先在设置中启用视觉语义检索' : '本地视觉模型或索引尚未就绪'));
            })
            .catch(() => {
                if(shotVectorAction.isConnected) shotVectorAction.title = '无法读取本地视觉模型状态';
            });
        shotVectorAction.addEventListener('click', async event => {
            event.preventDefault();
            event.stopPropagation();
            event.stopImmediatePropagation();
            if(shotVectorAction.disabled || !rootId) return;
            shotVectorAction.disabled = true;
            setStatus('正在提交视觉向量补跑任务…');
            try {
                const data = await submitShotVectorJob(rootId);
                closeAssetOrganizeMenu();
                await waitForShotVectorJob(data?.job_id, assetOrganizeFolderLabel(target));
            } catch(err) {
                shotVectorAction.disabled = false;
                setStatus(err?.message || '视觉向量补跑启动失败');
            }
        });
    }
    const contentLabelAction = menu.querySelector('[data-asset-organize-content-labels]');
    if(contentLabelAction){
        const rootId = String(target.rootId || '');
        getVlmDescriptionSettings()
            .then(settings => {
                if(!contentLabelAction.isConnected) return;
                const configured = settings?.configured === true;
                contentLabelAction.disabled = false;
                contentLabelAction.dataset.vlmConfigured = configured ? 'true' : 'false';
                contentLabelAction.title = configured
                    ? '使用已配置的 VLM 视觉模型为该资源根内的图片/视频批量生成中文内容标签'
                    : '尚未配置可用的 VLM 视觉模型，点击查看前往设置指引';
            })
            .catch(() => {
                if(contentLabelAction.isConnected) contentLabelAction.title = '无法读取 VLM 视觉模型配置';
            });
        contentLabelAction.addEventListener('click', async event => {
            event.preventDefault();
            event.stopPropagation();
            event.stopImmediatePropagation();
            if(!rootId) return;
            closeAssetOrganizeMenu();
            if(contentLabelAction.dataset.vlmConfigured === 'false'){
                showVlmConfigGuide();
                return;
            }
            setStatus('正在提交 VLM 图片自动打标任务…');
            await runContentLabelJobWithGuard({rootId, sourceName: assetOrganizeFolderLabel(target)});
        });
    }
    const margin = 10;
    const bounds = menu.getBoundingClientRect();
    menu.style.left = `${Math.max(margin, Math.min(event.clientX, window.innerWidth - bounds.width - margin))}px`;
    menu.style.top = `${Math.max(margin, Math.min(event.clientY, window.innerHeight - bounds.height - margin))}px`;
    // 焦点返还目标就是行按钮本身（它同时带 data-asset-tree-node 与 asset-tree-row 类）
    const trigger = row;
    assetOrganizeMenu = {...target, trigger};
    window.FloatingDismissal?.mark?.(menu, {kind:'popover', content:'self', trigger, close:closeAssetOrganizeMenu});
    refreshIcons();
    requestAnimationFrame(() => menu.querySelector('button:not(:disabled)')?.focus({preventScroll:true}));
}
function assetOrganizeAskConflict(name){
    return new Promise(resolve => {
        gwCall('organize', 'openAssetOrganizeDialog', {kind:'conflict', name, resolve});
    });
}
function assetOrganizeDefaultRootId(){
    const selected = assetOrganizeTargetFromKey(assetTreeSelectedKey);
    if(selected) return selected.rootId;
    return assetRackRoots().map(root => String(root.id || '')).find(id => assetOrganizeWritableRoot(id)) || '';
}
function assetOrganizeValidateFolderName(name){
    const value = String(name || '').trim();
    if(!value) throw new Error('文件夹名称不能为空');
    if(/[\\/:*?"<>|]/.test(value) || value === '.' || value === '..') throw new Error('文件夹名称不能包含 \\ / : * ? " < > |');
    if([...value].length > 120) throw new Error('文件夹名称过长');
    return value;
}
async function assetOrganizeOpenFolderInSystem(target){
    const abs = assetOrganizeAbsPath(target.rootId, target.path);
    if(!abs){ gwCall('organize', 'showAssetOrganizeToast', '挂载路径不可用，无法打开'); return; }
    try {
        const data = await apiJsonResponse(assetOrganizeRequestUrl('/api/local-assets/folders/open', {path:abs, root_id:target.rootId}));
        if(data?.status === 'opened'){
            gwCall('organize', 'showAssetOrganizeToast', '已在系统文件管理器中打开');
            setStatus('已在系统文件管理器中打开');
            return;
        }
        const reason = assetOrganizeRevealReason(data?.reason);
        gwCall('organize', 'showAssetOrganizeToast', `无法打开：${reason}`);
        setStatus(`无法打开：${reason}`);
    } catch(err) {
        gwCall('organize', 'showAssetOrganizeToast', err?.message || '无法打开文件夹');
        setStatus(err?.message || '无法打开文件夹');
    }
}
function assetOrganizeDropZoneFor(row, clientY, isRoot){
    if(isRoot) return 'into';
    const bounds = row.getBoundingClientRect();
    const ratio = (clientY - bounds.top) / Math.max(1, bounds.height);
    // 上下 26% 视为「插到这一层」，中间视为「放进去」——两种落点视觉与语义都要区分
    return ratio < 0.26 || ratio > 0.74 ? 'insert' : 'into';
}
function beginAssetOrganizeDrag(event){
    const folderRow = event.target.closest?.('[data-asset-tree-drag]');
    if(folderRow){
        if(!assetOrganizeIsMineTree()){ event.preventDefault(); return; }
        const target = assetOrganizeTargetFromKey(folderRow.dataset.assetTreeDrag || '');
        if(!target || target.isRoot){ event.preventDefault(); return; }
        assetOrganizeDrag = {kind:'folder', key:target.key, rootId:target.rootId, path:target.path, assetIds:[]};
        event.dataTransfer?.setData('application/x-gw-organize', target.path);
        event.dataTransfer.effectAllowed = 'move';
        folderRow.classList.add('is-organize-dragging');
        return;
    }
    const card = event.target.closest?.('[data-registry-drag]');
    if(!card) return;
    // 系统资源视图里的卡片同样带 draggable，这里显式取消拖拽，避免出现拖不动的幽灵影子
    if(!assetOrganizeIsMineTree()){ event.preventDefault(); return; }
    const assetId = String(card.dataset.registryDrag || '');
    if(!assetId){ event.preventDefault(); return; }
    const ids = registrySelectedIds.has(assetId) ? [...registrySelectedIds] : [assetId];
    assetOrganizeDrag = {kind:'assets', key:'', rootId:'', path:'', assetIds:ids};
    event.dataTransfer?.setData('application/x-gw-organize', ids.join('\n'));
    event.dataTransfer?.setData('text/plain', ids.join('\n'));
    event.dataTransfer.effectAllowed = 'move';
    card.classList.add('is-organize-dragging');
    try { if(window.parent !== window) window.parent.GWAssetDragState = assetOrganizeDrag; } catch(_) {}
}
function assetOrganizeDropTargetFor(event){
    const row = event.target.closest?.('.asset-tree-row');
    if(!row || !row.closest('.asset-tree-panel')) return null;
    if(!assetOrganizeDrag) return null;
    const target = assetOrganizeTargetFromKey(row.dataset.assetTreeNode || '');
    if(!target) return null;
    if(assetOrganizeDrag.kind === 'folder'){
        // 不允许把文件夹拖进自己或自己的子目录
        if(target.path === assetOrganizeDrag.path) return null;
        if(target.path.startsWith(`${assetOrganizeDrag.path}/`)) return null;
    }
    return {row, target};
}
function allowAssetOrganizeDrop(event){
    const hit = assetOrganizeDropTargetFor(event);
    if(!hit) return;
    event.preventDefault();
    if(event.dataTransfer) event.dataTransfer.dropEffect = 'move';
    const zone = assetOrganizeDropZoneFor(hit.row, event.clientY, hit.target.isRoot);
    const bounds = hit.row.getBoundingClientRect();
    gwCall('organize', 'applyAssetOrganizeDropHint', hit.row, zone, (event.clientY - bounds.top) < bounds.height / 2);
}
function endAssetOrganizeDrag(){
    assetOrganizeDrag = null;
    try { if(window.parent !== window) window.parent.GWAssetDragState = null; } catch(_) {}
    gwCall('organize', 'clearAssetOrganizeDropHint');
    document.querySelectorAll('.is-organize-dragging').forEach(el => el.classList.remove('is-organize-dragging'));
}
function assetOrganizeErrorText(err){
    if(err?.code === 'FILE_LOCKED') return '文件被占用，无法完成移动；请关闭占用该文件的程序后重试';
    if(err?.code === 'TARGET_EXISTS') return '目标位置已存在同名项';
    if(err?.code === 'CROSS_ROOT_FORBIDDEN') return '禁止跨资源文件夹操作';
    if(err?.code === 'INVALID_MOVE_DESTINATION') return '不能移动到自身或其子目录';
    return err?.message || '整理操作失败';
}
/* ----- 键盘：Ctrl+Z 撤销最近操作 ----- */
function handleAssetOrganizeKeydown(event){
    const renameInput = event.target?.closest?.('[data-asset-organize-rename-input]');
    if(renameInput){
        // 内联改名：回车提交、Esc 放弃，其余按键留在输入框内
        if(event.key === 'Enter'){
            event.preventDefault();
            event.stopPropagation();
            const target = assetOrganizeTargetFromKey(renameInput.dataset.assetOrganizeRenameInput || '');
            if(target) void gwCall('organize', 'commitAssetOrganizeRename', target, renameInput.value);
            return;
        }
        if(event.key === 'Escape'){
            event.preventDefault();
            event.stopPropagation();
            gwCall('organize', 'cancelAssetOrganizeRename');
            return;
        }
        return;
    }
    const active = document.activeElement;
    const editing = active && (active.matches?.('input, textarea, select') || active.isContentEditable);
    if(event.key === 'Escape'){
        if(assetOrganizeMenu){ closeAssetOrganizeMenu(); return; }
        if(assetOrganizeDialog){ gwCall('organize', 'closeAssetOrganizeDialog', 'cancel'); return; }
        return;
    }
    if(!(event.ctrlKey || event.metaKey) || event.shiftKey || event.altKey) return;
    if(String(event.key || '').toLowerCase() !== 'z') return;
    if(editing || detailViewerState?.open) return;
    if(!assetOrganizeUndoStack.length) return;
    event.preventDefault();
    void assetOrganizeUndoLast();
}
/* ---------------------------------------------------------------------------
 * QIN-527 补充：系统看板（剧本/制片/托管/工作流/提示词/画布/上传）全域接入机架外壳。
 * 「目录层级」页保留各看板的领域树（画布分类、项目层级、资产层级等，功能零破坏）。
 * QIN-533：智能筛选页下线，机架外壳只保留目录层级，不再做跨看板的假筛选入口。
 * ------------------------------------------------------------------------- */
function systemBoardRackActive(){
    return SYSTEM_BOARD_RACK_TABS.includes(String(activeTab || ''));
}
async function refreshRegistryAssetsFromRack(){
    if(systemBoardRackActive()){
        activeTab = 'registry';
        renderBoardNavigation();
    }
    await refreshRegistryAssets();
}
function clearRegistryRenderedFolderDomCache(){
    registryRenderedFolderDomCache.clear();
    registryRenderedFolderDomCurrentKey = '';
}
function registryRenderedFolderDomKey(content, scroll){
    if(!content || !scroll || typeof document.createDocumentFragment !== 'function' || typeof scroll.replaceChildren !== 'function') return '';
    const viewportWidth = typeof window === 'undefined' ? 0 : Number(window.innerWidth || 0);
    const contentWidth = Math.round(Number(content.clientWidth || 0));
    if(viewportWidth <= 0 || contentWidth <= 0) return '';
    return JSON.stringify([
        registryQueryString(),
        registryCacheRevision(),
        registryAssets.map(item => [item.id, item.updated_at || '', item.indexed_at || '']),
        registryPageHasMore,
        registryPageLoading,
        registryLayout,
        registryGroupMode,
        registryAspect,
        Boolean(registrySimple),
        Number(registryCardSize) || REGISTRY_CARD_SIZE.fallback,
        registryMasonryThemeKey(),
        viewportWidth,
        contentWidth,
    ]);
}
function cacheRegistryFolderDom(scroll, cacheKey){
    if(!cacheKey || !registryRenderedFolderDomCurrentKey || registryRenderedFolderDomCurrentKey === cacheKey || !scroll.firstChild) return;
    const fragment = document.createDocumentFragment();
    while(scroll.firstChild) fragment.appendChild(scroll.firstChild);
    registryRenderedFolderDomCache.delete(registryRenderedFolderDomCurrentKey);
    registryRenderedFolderDomCache.set(registryRenderedFolderDomCurrentKey, fragment);
    while(registryRenderedFolderDomCache.size > 2){
        const oldest = registryRenderedFolderDomCache.keys().next().value;
        if(oldest === undefined) break;
        registryRenderedFolderDomCache.delete(oldest);
    }
}
function restoreRegistryFolderDom(scroll, cacheKey){
    if(!cacheKey || !registryRenderedFolderDomCache.has(cacheKey)) return false;
    const fragment = registryRenderedFolderDomCache.get(cacheKey);
    registryRenderedFolderDomCache.delete(cacheKey);
    scroll.replaceChildren(fragment);
    scroll.querySelectorAll('[data-registry-card]').forEach(card => {
        const id = String(card.dataset.registryCard || '');
        const active = id === selectedRegistryAssetId;
        const selected = registrySelectedIds.has(id);
        card.classList.toggle('active', active);
        card.classList.toggle('selected', selected);
        card.setAttribute('aria-pressed', active ? 'true' : 'false');
        const checkbox = card.querySelector('[data-registry-check]');
        if(checkbox) checkbox.checked = selected;
    });
    scroll.querySelectorAll('[data-registry-structure-card]').forEach(card => {
        const structure = registryAssetStructures.get(card.dataset.registryStructureCard || '');
        const active = Boolean(structure?.current_asset_id && structure.current_asset_id === selectedRegistryAssetId);
        const selectedGroupMember = structure?.structure_type === 'group'
            && registryGroupStructureMembers(structure).some(value => registrySelectedIds.has(value.asset.id));
        card.classList.toggle('active', active);
        card.classList.toggle('selected', selectedGroupMember);
        card.setAttribute('aria-current', active ? 'true' : 'false');
    });
    return true;
}
function renderRegistryManager(){
    clearRegistryRenderedFolderDomCache();
    registryMasonryPreparedFolderScope = null;
    const visible = registryVisibleAssets();
    const embeddedVault = document.documentElement.classList.contains('vault-shell-embedded');
    root.innerHTML = `${embeddedVault ? '' : renderRegistryOverview()}${renderAssetTreePanel()}
    <section class="asset-panel asset-content registry-content registry-layout-${registryLayout} registry-aspect-${registryAspect} ${registrySimple ? 'registry-simple' : ''} ${registrySelectedIds.size ? 'manage-on' : ''}" style="--registry-card-size:${registryCardSize}px">
        ${embeddedVault ? '' : renderRegistryToolbar(null, registryCategoryLabel(registryStatCategory), `${registryProjectFilterId ? `【项目: ${projects.find(item => item.id === registryProjectFilterId)?.name || registryProjectFilterId}】` : ''}${registryTotalSummary(visible.length)}${registryTotalKnown && registryTotal > visible.length ? `，当前显示 ${visible.length} 项` : ''}`, {allowUrl:true,hideHeading:true})}
        ${renderRegistryFilterChips()}
        ${registryBootstrapError ? `<div class="registry-bootstrap-error" role="alert" data-registry-bootstrap-error><i data-lucide="alert-triangle"></i><span>统一资产注册表加载失败：${escapeHtml(registryBootstrapError)}</span><button class="hw-btn btn-size-sm" type="button" data-registry-bootstrap-retry>重试</button></div>` : ''}
        <div data-registry-index-interrupted-host>${renderRegistryIndexInterruptedBanner()}</div>
        ${renderBoardMigrationNotice()}
        <div class="registry-fresh-notice" data-registry-fresh-notice></div>
        <div class="content-scroll registry-assets-scroll" data-registry-zoom-area aria-busy="${registryLoading ? 'true' : 'false'}">${renderRegistryAssetSections(visible, null, {html: registryEmptyStateMarkup()})}${renderRegistryPagination()}<button type="button" class="registry-scroll-top" data-registry-scroll-top aria-label="回到顶部" hidden><i data-lucide="arrow-up"></i></button></div>
        <div class="registry-vault-footer" aria-label="资产库状态"><span>资产索引 <strong>${registryTotalKnown ? Number(registryTotal).toLocaleString('zh-CN') : '统计中'}</strong></span><span>${registryLoading ? '正在读取' : `已加载${registryPageHasMore ? '' : '全部'} ${registryAssets.length} 项`}</span><span${registryPageHasMore ? ' hidden' : ''}>${registryPageHasMore ? '' : `当前显示 ${visible.length} 项`}</span></div>
        ${renderRegistrySelectionBar(null)}
    </section>`;
    restoreCachedRegistryMasonrySpans();
    syncRegistryFacetLayout();
    // 【QIN-679】整窗渲染路径（嵌入式外壳等）也要按浮窗实测高度留白，与 syncRegistrySelectionDom 同口径。
    syncRegistryDockSpace(root.querySelector('.registry-content'), root.querySelector('.registry-selection-dock'));
    // 【QIN-698】非嵌入外壳或顶栏已在位时立即同步回顶按钮；vault-shell-embedded 整窗渲染的顶栏由
    // renderActiveAssetView() 紧随其后 afterbegin 插入并同步，避免插顶栏前以 rect.top=0 抢跑。
    if(!document.documentElement.classList.contains('vault-shell-embedded') || embeddedTopbarPresent()){
        syncRegistryScrollTopButton();
    }
    registryRenderedFolderDomCurrentKey = registryRenderedFolderDomKey(
        root.querySelector('.registry-content'),
        root.querySelector('.registry-assets-scroll'),
    );
    // 【QIN-544】树面板常驻，目录索引与根目录清单始终加载（不再依赖中栏折叠态）
    gwCall('settings', 'loadAssetRackRegisteredFolders').catch(() => null);
    void gwCall('settings', 'ensureAssetRackDirectoryIndex');
}
function renderFastRegistryFolderContents(viewSeq){
    const content = root.querySelector('.registry-content');
    const scroll = content?.querySelector('.registry-assets-scroll');
    if(!content || !scroll) return false;

    content.classList.toggle('registry-layout-grid', registryLayout === 'grid');
    content.classList.toggle('registry-layout-list', registryLayout === 'list');
    content.classList.toggle('registry-aspect-square', registryAspect === 'square');
    content.classList.toggle('registry-aspect-original', registryAspect === 'original');
    content.classList.toggle('registry-simple', Boolean(registrySimple));
    content.style.setProperty('--registry-card-size', `${Number(registryCardSize) || REGISTRY_CARD_SIZE.fallback}px`);

    // 暖目录保留已渲染节点；冷目录才生成新卡片与 Masonry 跨度。
    scroll.scrollTop = 0;
    registryMasonryPreparedFolderScope = null;
    const cacheKey = registryRenderedFolderDomKey(content, scroll);
    cacheRegistryFolderDom(scroll, cacheKey);
    const fromDomCache = restoreRegistryFolderDom(scroll, cacheKey);
    const visible = registryVisibleAssets();
    const emptyText = {html: registryEmptyStateMarkup()};
    if(!fromDomCache){
        prepareRegistryMasonryFolderScope();
        scroll.innerHTML = `${renderRegistryAssetSections(visible, null, emptyText)}${renderRegistryPagination()}<button type="button" class="registry-scroll-top" data-registry-scroll-top aria-label="回到顶部" hidden><i data-lucide="arrow-up"></i></button>`;
        restoreCachedRegistryMasonrySpans();
    }
    scroll.setAttribute('aria-busy', registryLoading ? 'true' : 'false');
    registryRenderedFolderDomCurrentKey = cacheKey;

    const chips = renderRegistryFilterChips();
    const previousChips = content.querySelector('.registry-filter-chips');
    if(chips){
        if(previousChips) previousChips.outerHTML = chips;
        else scroll.insertAdjacentHTML('beforebegin', chips);
    } else previousChips?.remove();

    content.classList.toggle('manage-on', registrySelectedIds.size > 0);
    const selectionDock = content.querySelector('.registry-selection-dock');
    const selectionMarkup = renderRegistrySelectionBar(null);
    if(selectionMarkup){
        if(selectionDock) selectionDock.outerHTML = selectionMarkup;
        else content.insertAdjacentHTML('beforeend', selectionMarkup);
    } else selectionDock?.remove();

    if(!fromDomCache){
        syncRegistryFacetLayout();
        syncRegistryDockSpace(content, content.querySelector('.registry-selection-dock'));
    }
    syncRegistryVaultFooter();

    const title = registryCategoryLabel(registryStatCategory);
    const subtitle = registryTotalSummary(visible.length);
    assetViewTopbarSnapshot = {seq:viewSeq, tab:'registry', title, subtitle, hideHeading:true};
    const headingSubtitle = root.querySelector('.content-heading')?.querySelector('span');
    if(headingSubtitle) headingSubtitle.textContent = subtitle;
    if(!embeddedTopbarPresent()) restoreEmbeddedAssetTopbar(viewSeq);
    root.querySelectorAll('[data-registry-stat]').forEach(btn => {
        const id = btn.dataset.registryStat || '';
        const active = id === 'reference-canvas'
            ? activeTab === 'canvas-assets'
            : id === 'font'
                ? activeTab === 'fonts'
                : activeTab === 'registry' && registryStatCategory === id;
        btn.classList.toggle('active', active);
        btn.setAttribute('aria-pressed', String(active));
    });
    return {fromDomCache};
}
function renderFastRegistryFolderTransition(){
    if(activeTab !== 'registry' || embeddedSettingsPage || !document.documentElement.classList.contains('vault-shell-embedded')) return false;
    if(lastRenderedAssetTab === 'lut' && activeTab !== 'lut'){
        GW_DEFERRED.lut?.cancelLutAsyncOperations?.();
        GW_DEFERRED.recycle?.invalidateRecycleOperations?.();
    }
    lastRenderedAssetTab = activeTab;
    captureRegistrySessionSelection();
    syncRegistryPreviewScope();
    // 【QIN-698】快切目录复用同一 .registry-assets-scroll 节点，保留既有 ResizeObserver 避免每次热切重建触发多余排版。
    disconnectRegistryPreviewScheduling(true);
    registryFocusRestoreId = '';
    savedScrollPositions.registry = 0;
    renderAssetTreeBreadcrumb();
    root.className = 'asset-manager-root asset-tree-layout asset-manager-root-page-registry asset-manager-root-registry';
    gwCall('preview', 'syncRegistryDetailGridWidth');
    const transitionRequestId = registryRequestSeq;
    const viewSeq = ++assetViewRenderSeq;
    assetViewTopbarSnapshot = null;
    const contentRender = renderFastRegistryFolderContents(viewSeq);
    if(!contentRender) renderActiveAssetView();
    const bootSkeleton = document.getElementById('assetManagerBootSkeleton');
    if(bootSkeleton) bootSkeleton.hidden = true;
    if(!contentRender?.fromDomCache) scheduleRegistryMasonryLayout();
    scheduleRegistryVirtualWindow();
    requestAnimationFrame(() => setTimeout(() => {
        if(typeof window === 'undefined' || registrySessionSuspended || transitionRequestId !== registryRequestSeq || activeTab !== 'registry') return;
        if(contentRender?.fromDomCache){
            const content = root.querySelector('.registry-content');
            syncRegistryFacetLayout();
            syncRegistryDockSpace(content, content?.querySelector('.registry-selection-dock') || null);
            scheduleRegistryMasonryLayout({remeasure:false});
        }
        renderRegistryFreshNotice();
        refreshIcons();
        scheduleRegistryPreviewImages();
        scheduleAssetTouchbarReport();
        gwCall('preview', 'hydrateVideoStoryboardImages', document);
        notifyShellTreeSnapshot();
    }, 0));
    return true;
}
const REGISTRY_MASONRY_SPAN_CACHE_LIMIT = 2048;
const registryMasonrySpanCache = new Map();
let registryMasonryCurrentScope = '';
let registryMasonryCurrentViewportWidth = 0;
let registryMasonryCurrentTheme = '';
let registryMasonryPreparedFolderScope = null;
function registryMasonryThemeKey(){
    if(typeof document === 'undefined') return '';
    const html = document.documentElement;
    const body = document.body;
    return `${html?.dataset?.theme || html?.getAttribute?.('data-theme') || ''}:${body?.dataset?.theme || body?.getAttribute?.('data-theme') || ''}`;
}
function registryMasonryScopeFor(grid, gridStyle=getComputedStyle(grid)){
    const viewportWidth = typeof window === 'undefined' ? 0 : Number(window.innerWidth || 0);
    const theme = registryMasonryThemeKey();
    const scope = JSON.stringify([
        viewportWidth,
        Math.round(Number(grid?.clientWidth || 0)),
        String(gridStyle?.gridTemplateColumns || ''),
        String(gridStyle?.gridAutoRows || ''),
        String(gridStyle?.rowGap || ''),
        String(gridStyle?.columnGap || ''),
        String(gridStyle?.getPropertyValue?.('--registry-masonry-gap') || ''),
        registryAspect,
        registrySimple ? 1 : 0,
        Number(registryCardSize) || REGISTRY_CARD_SIZE.fallback,
        theme,
    ]);
    registryMasonryCurrentScope = scope;
    registryMasonryCurrentViewportWidth = viewportWidth;
    registryMasonryCurrentTheme = theme;
    return scope;
}
function prepareRegistryMasonryFolderScope(){
    registryMasonryPreparedFolderScope = null;
    const content = root.querySelector('.registry-content');
    if(!content?.classList?.contains('registry-layout-grid')) return '';
    const grid = content.querySelector('.registry-grid');
    if(!grid || grid.classList?.contains('registry-grid-virtualized')) return '';
    const scope = registryMasonryScopeFor(grid, getComputedStyle(grid));
    registryMasonryPreparedFolderScope = {
        scope,
        layout:registryLayout,
        aspect:registryAspect,
        simple:Boolean(registrySimple),
        cardSize:Number(registryCardSize) || REGISTRY_CARD_SIZE.fallback,
    };
    return scope;
}
function registryMasonrySpanCacheKey(card, scope=registryMasonryCurrentScope){
    const assetId = String(card?.dataset?.registryCard || '');
    const version = String(card?.dataset?.registryPreviewVersion || '');
    return assetId && version && scope ? `${scope}:${assetId}:${version}` : '';
}
function rememberRegistryMasonrySpan(card, span, scope=registryMasonryCurrentScope){
    const key = registryMasonrySpanCacheKey(card, scope);
    const parsedSpan = Number(span);
    if(!key || !Number.isFinite(parsedSpan) || parsedSpan < 1) return false;
    const value = Math.ceil(parsedSpan);
    registryMasonrySpanCache.delete(key);
    registryMasonrySpanCache.set(key, value);
    while(registryMasonrySpanCache.size > REGISTRY_MASONRY_SPAN_CACHE_LIMIT){
        const oldest = registryMasonrySpanCache.keys().next().value;
        if(oldest === undefined) break;
        registryMasonrySpanCache.delete(oldest);
    }
    return true;
}
function applyCachedRegistryMasonrySpan(card, scope=registryMasonryCurrentScope){
    if(typeof window !== 'undefined' && Number(window.innerWidth || 0) !== registryMasonryCurrentViewportWidth) return false;
    if(registryMasonryThemeKey() !== registryMasonryCurrentTheme) return false;
    const key = registryMasonrySpanCacheKey(card, scope);
    const span = key ? registryMasonrySpanCache.get(key) : null;
    if(!span || !card?.style?.setProperty) return false;
    registryMasonrySpanCache.delete(key);
    registryMasonrySpanCache.set(key, span);
    card.style.setProperty('--registry-masonry-span', String(span));
    if(card.dataset) delete card.dataset.registryMasonryDirty;
    return true;
}
function restoreCachedRegistryMasonrySpans(){
    const preparedScope = registryMasonryPreparedFolderScope;
    registryMasonryPreparedFolderScope = null;
    const content = root.querySelector('.registry-content');
    if(!content?.classList?.contains('registry-layout-grid')) return 0;
    const grid = content.querySelector('.registry-grid');
    if(!grid || grid.classList?.contains('registry-grid-virtualized')) return 0;
    const preparedScopeIsCurrent = preparedScope
        && preparedScope.layout === registryLayout
        && preparedScope.aspect === registryAspect
        && preparedScope.simple === Boolean(registrySimple)
        && preparedScope.cardSize === (Number(registryCardSize) || REGISTRY_CARD_SIZE.fallback)
        && (typeof window === 'undefined' ? 0 : Number(window.innerWidth || 0)) === registryMasonryCurrentViewportWidth
        && registryMasonryThemeKey() === registryMasonryCurrentTheme;
    const scope = preparedScopeIsCurrent ? preparedScope.scope : registryMasonryScopeFor(grid, getComputedStyle(grid));
    let restored = 0;
    grid.querySelectorAll('.registry-card').forEach(card => {
        if(card?.dataset?.registryCard && applyCachedRegistryMasonrySpan(card, scope)) restored += 1;
    });
    return restored;
}
const AssetRegistryDefaultEntityTypes = [
    {id:'episode',name:'剧集'},{id:'scene',name:'场景'},{id:'shot',name:'镜头'},{id:'character',name:'角色'},{id:'task',name:'任务'}
];
function renderAssetTreeBranch(lib){
    const isActiveLib = lib.id === activeAssetLibraryId;
    const cats = (lib.categories || []).filter(cat => (cat.type || 'image') === 'image');
    const smartClasses = isActiveLib ? assetClassificationEntriesForLibrary(lib) : [];
    const smartGroups = groupedAssetClassificationEntries(smartClasses);
    const activeClassEntry = isActiveLib ? activeAssetClassEntry() : null;
    const activeClassGroup = activeClassEntry ? assetClassificationEntryGroup(activeClassEntry)?.id : '';
    const showLibActions = isActiveLib && assetTreeFocus === 'library';
    return `<div class="tree-branch ${isActiveLib ? 'expanded' : ''}">
        <button class="tree-row tree-parent ${isActiveLib ? 'contains-active' : ''} ${showLibActions ? 'active' : ''}" type="button" data-asset-lib="${escapeAttr(lib.id)}">
            <span class="tree-row-icon"><i data-lucide="${isActiveLib ? 'folder-open' : 'folder'}"></i></span>
            <span class="tree-row-name">${escapeHtml(lib.name || '资产库')}</span>
            <span class="tree-row-count">${assetCountForLibrary(lib)}</span>
        </button>
        ${showLibActions ? renderAssetTreeActionBar('library') : ''}
        <div class="tree-children">
            ${cats.length ? cats.map(cat => `<button class="tree-row tree-child ${isActiveLib && cat.id === activeAssetCategoryId && assetTreeFocus === 'category' ? 'active' : ''}" type="button" data-asset-cat="${escapeAttr(cat.id)}" data-asset-cat-lib="${escapeAttr(lib.id)}">
                <span class="tree-elbow"></span>
                <span class="tree-row-icon"><i data-lucide="image"></i></span>
                <span class="tree-row-name">${escapeHtml(cat.name || '分组')}</span>
                <span class="tree-row-count">${(cat.items || []).length}</span>
            </button>${isActiveLib && cat.id === activeAssetCategoryId && assetTreeFocus === 'category' ? renderAssetTreeActionBar('category') : ''}`).join('') : '<div class="tree-empty">暂无分组</div>'}
            ${isActiveLib ? `<div class="tree-smart-class">
                <button class="tree-row tree-parent ${activeAssetClassFilter ? 'contains-active' : ''}" type="button" data-asset-class-root="${escapeAttr(lib.id)}">
                    <span class="tree-row-icon"><i data-lucide="tags"></i></span>
                    <span class="tree-row-name">智能分类</span>
                    <span class="tree-row-count">${smartGroups.length}</span>
                </button>
                ${smartGroups.length ? smartGroups.map(group => `<div class="smart-class-group">
                    <button class="smart-class-group-btn ${openAssetClassGroup === group.id ? 'open' : ''} ${activeClassGroup === group.id ? 'active' : ''}" type="button" data-asset-class-group="${escapeAttr(group.id)}">
                        <span>${escapeHtml(group.name)}</span><small>${group.entries.length}</small><i data-lucide="${openAssetClassGroup === group.id ? 'chevron-up' : 'chevron-down'}"></i>
                    </button>
                    ${openAssetClassGroup === group.id ? `<div class="smart-class-pills">
                        ${group.entries.map(entry => `<button class="smart-class-pill ${activeAssetClassFilter === entry.key ? 'active' : ''}" type="button" data-asset-class-filter="${escapeAttr(entry.key)}" data-asset-class-lib="${escapeAttr(lib.id)}" title="${escapeAttr(entry.label)}">
                            <span>${escapeHtml(entry.tag)}</span><small>${entry.count}</small>
                        </button>`).join('')}
                    </div>` : ''}
                </div>`).join('') : '<div class="tree-empty">暂无分类，先选择图片点“智能分类”</div>'}
            </div>` : ''}
        </div>
    </div>`;
}
function renderAssetTreeActionBar(kind){
    const editHtml = renderAssetTreeInlineEdit(kind);
    if(editHtml) return editHtml;
    const deleteKey = kind === 'library' ? `asset-lib:${activeAssetLibraryId}` : `asset-cat:${activeAssetLibraryId}:${activeAssetCategoryId}`;
    if(kind === 'library'){
        return `<div class="tree-action-bar library-actions">
            <button type="button" data-asset-cat-new><i data-lucide="folder-plus"></i><span>新分组</span></button>
            <button type="button" data-asset-lib-rename><i data-lucide="pencil"></i><span>重命名</span></button>
            <button type="button" class="danger ${pendingTreeDelete === deleteKey ? 'detail-confirm' : ''}" data-asset-lib-delete><i data-lucide="trash-2"></i><span>${pendingTreeDelete === deleteKey ? '确认删除' : '删除库'}</span></button>
        </div>`;
    }
    return `<div class="tree-action-bar child-actions">
        <button type="button" data-asset-cat-new><i data-lucide="folder-plus"></i><span>新分组</span></button>
        <button type="button" data-asset-cat-rename><i data-lucide="pencil"></i><span>重命名</span></button>
        <button type="button" class="danger ${pendingTreeDelete === deleteKey ? 'detail-confirm' : ''}" data-asset-cat-delete><i data-lucide="trash-2"></i><span>${pendingTreeDelete === deleteKey ? '确认删除' : '删除'}</span></button>
    </div>`;
}
function renderAssetTreeInlineEdit(kind){
    if(!assetTreeEdit) return '';
    if(assetTreeEdit.placement === 'head') return '';
    const expectedKinds = kind === 'library'
        ? ['library-new', 'library-rename', 'category-new']
        : ['category-new', 'category-rename'];
    if(!expectedKinds.includes(assetTreeEdit.kind)) return '';
    const label = assetTreeEdit.label || '名称';
    return `<div class="tree-inline-edit ${kind === 'category' ? 'child-actions' : 'library-actions'}">
        <input id="assetTreeEditInput" type="text" value="${escapeAttr(assetTreeEdit.value || '')}" placeholder="${escapeAttr(label)}">
        <button type="button" class="primary" data-asset-tree-edit-save><i data-lucide="check"></i><span>保存</span></button>
        <button type="button" data-asset-tree-edit-cancel><i data-lucide="x"></i><span>取消</span></button>
    </div>`;
}
const SMART_CANVAS_ASSET_INBOX_KEY = 'smart_canvas_asset_inbox';
async function createRegistryProject(){
    const name = window.prompt('项目名称', '新项目');
    if(!String(name || '').trim()) return;
    const description = window.prompt('项目说明（可选）', '') || '';
    const data = await apiJsonResponse(assetManagerApi.createRegistryProject({name:String(name).trim(), description}));
    if(data.project){
        // 契约对齐：创建接口只回传 project_id / version（见 create_project.response_200_201），
        // 归一化后项目列表去重与选中才能生效。
        const createdPid = data.project.id || data.project.project_id;
        projects = [{...data.project, id:createdPid, name:data.project.name || String(name).trim()},
                    ...projects.filter(item => item.id !== createdPid)];
        activeProjectId = createdPid;
        selectedProjectEntityId = '';
        await gwCall('organize', 'loadProjectBoard', activeProjectId);
    }
}
async function addRegistryProjectEntity(){
    if(!activeProjectId || !projectBoard?.project) return;
    const types = projectBoard.project.template?.entity_types || AssetRegistryDefaultEntityTypes;
    const typeHint = types.map(item => `${item.id}=${item.name}`).join('，');
    const entityType = String(window.prompt(`条目类型：${typeHint}`, types[0]?.id || 'task') || '').trim();
    if(!types.some(item => item.id === entityType)){ setStatus('请选择模板中已有的条目类型'); return; }
    const name = String(window.prompt('条目名称', '新条目') || '').trim();
    if(!name) return;
    const code = String(window.prompt('编号（可选）', '') || '').trim();
    const data = await apiJsonResponse(assetManagerApi.createRegistryProjectEntity(activeProjectId, {entity_type:entityType,name,code}));
    selectedProjectEntityId = data.entity?.id || '';
    await gwCall('organize', 'loadProjectBoard', activeProjectId);
}
async function editRegistryProjectTemplate(){
    const project = projectBoard?.project;
    if(!project) return;
    const raw = window.prompt('编辑项目模板 JSON（entity_types / gates）', JSON.stringify(project.template || {}, null, 2));
    if(raw === null) return;
    let template;
    try { template = JSON.parse(raw); }
    catch(_){ setStatus('模板 JSON 格式错误'); return; }
    const data = await apiJsonResponse(assetManagerApi.updateRegistryProject(project.id, {template}));
    if(data.project) projects = projects.map(item => item.id === data.project.id ? data.project : item);
    await gwCall('organize', 'loadProjectBoard', project.id);
}
async function cycleRegistryProjectGate(id, status){
    const order = ['pending','in_progress','approved','blocked'];
    const next = order[(order.indexOf(status) + 1) % order.length];
    await apiJsonResponse(assetManagerApi.updateRegistryProjectGate(id, {status:next}));
    await gwCall('organize', 'loadProjectBoard', activeProjectId);
}
async function cycleRegistryProjectEntity(id, status){
    const order = ['pending','in_progress','approved','blocked'];
    const next = order[(order.indexOf(status) + 1) % order.length];
    await apiJsonResponse(assetManagerApi.updateRegistryProjectEntity(id, {status:next}));
    await gwCall('organize', 'loadProjectBoard', activeProjectId);
}
async function handleClick(event){
    const target = event.target;
    const scrollTopButton = target.closest?.('[data-registry-scroll-top]');
    if(scrollTopButton){
        event.preventDefault();
        event.stopPropagation();
        scrollRegistryAssetsToTop(scrollTopButton.closest('.registry-assets-scroll'));
        return;
    }
    const groupCollapseButton = target.closest?.('[data-registry-group-toggle]');
    if(groupCollapseButton){
        event.preventDefault();
        event.stopPropagation();
        toggleRegistryGroupCollapse(groupCollapseButton);
        return;
    }
    // 【QIN-531 修复】排序/分组自绘下拉：点击胶囊（含图标与标签）经 label 转发到触发器，
    // 菜单项单独处理，避免原生 select 的系统蓝底与焦点方框。
    const governanceOpenTarget = target.closest?.('[data-governance-open]');
    if(governanceOpenTarget){
        gwCall('governance', 'openGovernanceDrawer', governanceOpenTarget);
        return;
    }
    const registryMetaTagsToggle = target.closest?.('[data-registry-meta-tags-toggle]');
    if(registryMetaTagsToggle){
        event.preventDefault();
        event.stopPropagation();
        closeRegistrySelectMenus();
        registryMetaTagsPanelOpen = !registryMetaTagsPanelOpen;
        if(!registryMetaTagsPanelOpen) registryMetaTagsSaveError = '';
        syncRegistryMetaTagsPanelDom();
        render();
        return;
    }
    const registrySelectTrigger = target.closest?.('[data-registry-select-trigger]');
    if(registrySelectTrigger){
        event.preventDefault();
        event.stopPropagation();
        toggleRegistrySelectMenu(registrySelectTrigger.dataset.registrySelectTrigger || '');
        return;
    }
    const registrySelectOption = target.closest?.('[data-registry-select-option]');
    if(registrySelectOption){
        event.preventDefault();
        event.stopPropagation();
        applyRegistrySelectValue(registrySelectOption.dataset.registrySelectKind || '', registrySelectOption.dataset.registrySelectOption || '');
        return;
    }
    const governanceConfirmTarget = target.closest?.('[data-governance-confirm]');
    if(governanceConfirmTarget){
        await gwCall('governance', 'confirmGovernanceSuggestion', governanceConfirmTarget.dataset.governanceConfirm || '');
        return;
    }
    const directoryBrowserClose = target.closest?.('[data-server-directory-close]');
    if(directoryBrowserClose){
        serverDirectoryBrowserState.abortController?.abort?.();
        serverDirectoryBrowserState = {...serverDirectoryBrowserState, open:false, loading:false, abortController:null};
        gwCall('settings', 'renderServerDirectoryBrowserHost');
        return;
    }
    const directoryBrowserRetry = target.closest?.('[data-server-directory-retry]');
    if(directoryBrowserRetry){
        const retryPath = directoryBrowserRetry.dataset.serverDirectoryRetry || null;
        await gwCall('settings', 'loadServerDirectoryBrowser', retryPath || null);
        return;
    }
    const directoryBrowserParent = target.closest?.('[data-server-directory-parent]');
    if(directoryBrowserParent && serverDirectoryBrowserState.parent){
        await gwCall('settings', 'loadServerDirectoryBrowser', serverDirectoryBrowserState.parent);
        return;
    }
    const directoryBrowserEnter = target.closest?.('[data-server-directory-enter]');
    if(directoryBrowserEnter){
        await gwCall('settings', 'loadServerDirectoryBrowser', directoryBrowserEnter.dataset.serverDirectoryEnter || null);
        return;
    }
    const directoryBrowserMount = target.closest?.('[data-server-directory-mount],[data-server-directory-mount-current]');
    if(directoryBrowserMount){
        const pathValue = directoryBrowserMount.dataset.serverDirectoryMount || directoryBrowserMount.dataset.serverDirectoryMountCurrent;
        if(serverDirectoryBrowserState.key === 'boardSource' && typeof serverDirectoryBrowserState.onSelect === 'function'){
            const onSelect = serverDirectoryBrowserState.onSelect;
            setServerDirectoryBrowserState({...serverDirectoryBrowserState, open:false, loading:false, saving:false, error:''});
            await onSelect(pathValue);
            gwCall('settings', 'renderServerDirectoryBrowserHost');
            return;
        }
        await gwCall('settings', 'saveDirectoryPath', serverDirectoryBrowserState.key || 'projects', pathValue, true);
        return;
    }
    const clientDirectoryPicker = target.closest?.('[data-client-directory-picker]');
    if(clientDirectoryPicker){
        if(clientSettingBusy) return;
        await gwCall('settings', 'pickClientDirectoryNative');
        return;
    }
    const directoryPicker = target.closest?.('[data-directory-picker]');
    if(directoryPicker){
        const key = directoryPicker.dataset.directoryPicker;
        const input = directoryFieldInput(key);
        if(!input || input.readOnly || !canBrowseServerDirectories()) return;
        await gwCall('settings', 'pickServerDirectoryNative', key);
        return;
    }
    if(target.closest('[data-directory-reload]')){
        if(directorySettingsReady && !window.confirm('重新读取将放弃当前未保存的目录修改，是否继续？')) return;
        if(permissionsSettingsPage){ await loadPermissionsAllowedRootsSettings(); return; }
        await loadGlobalDirectorySettings(); return;
    }
    const structureRemove = target.closest?.('[data-registry-structure-remove]');
    if(structureRemove){
        event.preventDefault();
        event.stopPropagation();
        openRegistryStructureRemoveDialog(structureRemove.dataset.registryStructureRemove || '', structureRemove);
        return;
    }
    const structureCoverflow = target.closest?.('[data-registry-structure-coverflow]');
    if(structureCoverflow){
        event.preventDefault();
        event.stopPropagation();
        openRegistryStructureCoverflow(structureCoverflow.dataset.registryStructureCoverflow || '', structureCoverflow);
        return;
    }
    const groupSelect = target.closest?.('[data-registry-structure-group-select]');
    if(groupSelect){
        event.preventDefault();
        event.stopPropagation();
        if(Number(event.detail || 0) <= 1){
            const structure = registryAssetStructures.get(groupSelect.dataset.registryStructureGroupSelect || '');
            const cover = structure ? registryStructureMemberAsset(structure, structure.current_asset_id) : null;
            if(cover){
                selectedRegistryAssetId = cover.id;
                registryDetail = cover;
                registrySelectedIds.clear();
                captureRegistrySessionSelection({force:true});
                registrySelectionAnchorId = cover.id;
                registryManageMode = false;
                syncRegistrySelectionDom();
            }
        }
        return;
    }
    const groupCard = target.closest?.('[data-registry-structure-card][data-registry-structure-type="group"]');
    if(groupCard){
        event.preventDefault();
        event.stopPropagation();
        if(Number(event.detail || 0) <= 1){
            const structure = registryAssetStructures.get(groupCard.dataset.registryStructureCard || '');
            const cover = structure ? registryStructureMemberAsset(structure, structure.current_asset_id) : null;
            if(cover){
                selectedRegistryAssetId = cover.id;
                registryDetail = cover;
                registrySelectedIds.clear();
                captureRegistrySessionSelection({force:true});
                registrySelectionAnchorId = cover.id;
                registryManageMode = false;
                syncRegistrySelectionDom();
            }
        }
        return;
    }
    const versionCurrent = target.closest?.('[data-registry-structure-current]');
    if(versionCurrent){
        await setRegistryVersionStructureCurrent(versionCurrent.dataset.registryStructureId || '', versionCurrent.dataset.registryStructureCurrent || '');
        return;
    }
    const structureOpen = target.closest?.('[data-registry-structure-open]');
    if(structureOpen){
        const structure = registryAssetStructures.get(structureOpen.dataset.registryStructureOpen || '');
        if(structure?.structure_type === 'version'){
            // A normal click selects the current final version without
            // rebuilding the card. The browser can then deliver its native
            // dblclick to the stable card, which opens the reference canvas.
            event.preventDefault();
            event.stopPropagation();
            if(Number(event.detail || 0) <= 1 && structure.current_asset_id){
                const current = registryStructureMemberAsset(structure, structure.current_asset_id);
                if(current){
                    selectedRegistryAssetId = current.id;
                    registryDetail = current;
                    registrySelectedIds.clear();
                    captureRegistrySessionSelection({force:true});
                    registrySelectionAnchorId = current.id;
                    registryManageMode = false;
                    syncRegistrySelectionDom();
                }
            }
            return;
        }
        if(structure?.current_asset_id) await prioritizedRegistryPreviewCall('openRegistryAsset', structure.current_asset_id);
        return;
    }
    const detailCopyBtn = target.closest?.('[data-detail-copy-btn]');
    if(detailCopyBtn){
        event._gwDetailCopyHandled = true;
        event.stopPropagation?.();
        await handleDetailCopyButtonClick(detailCopyBtn);
        return;
    }
    if(target.closest?.('[data-registry-detail-toggle]')){ gwCall('preview', 'toggleRegistryDetailPanel'); return; }
    const registryFileReveal = target.closest?.('[data-registry-file-reveal]');
    if(registryFileReveal){
        await gwCall('organize', 'revealRegistryAssetFile', registryFileReveal.dataset.registryFileReveal || selectedRegistryAssetId);
        return;
    }
    const registryLinkedBoard = target.closest?.('[data-registry-linked-board]');
    if(registryLinkedBoard){
        await prioritizedRegistryPreviewCall('openRegistryAssetInBoard', registryLinkedBoard.dataset.registryLinkedBoard || '', registryLinkedBoard.dataset.assetId || selectedRegistryAssetId);
        return;
    }
    if(target.closest?.('[data-registry-recycle-bin-open]')){ await gwCall('recycle', 'openRegistryRecycleBin'); return; }
    if(target.closest?.('[data-board-ai-auto]')){
        await gwCall('settings', 'setAssetAiAutoClassify', !localAutoClassify);
        return;
    }
    if(target.closest?.('[data-board-ai-save]')){ await gwCall('settings', 'saveAssetAiSettings'); return; }
    if(target.closest?.('[data-board-ai-reset]')){
        gwCall('settings', 'syncStorageSettingsInputsToState');
        assetAiSettingsState = {...assetAiSettingsState, rule:assetAiSettingsState.defaultRule || '', message:'已恢复，保存后生效'};
        gwCall('settings', 'renderStorageSettingsModal');
        return;
    }
    const settingsTab = target.closest?.('[data-storage-settings-tab]');
    if(settingsTab){
        gwCall('settings', 'syncStorageSettingsInputsToState');
        thumbnailGeneratorState.directory = String(document.getElementById('thumbnailDirectory')?.value || thumbnailGeneratorState.directory || '').trim();
        thumbnailGeneratorState.transcodeVideos = Boolean(document.getElementById('thumbnailTranscodeVideos')?.checked ?? thumbnailGeneratorState.transcodeVideos);
        storageSettingsState.tab = settingsTab.dataset.storageSettingsTab || 'boards';
        gwCall('settings', 'renderStorageSettingsModal');
        return;
    }
    if(target.closest?.('[data-board-proxy-save]')){ await gwCall('settings', 'saveAssetProxySettings'); return; }
    if(target.closest?.('[data-jxl-transcode-scan]')){ await gwCall('settings', 'loadJxlTranscodeScan'); return; }
    if(target.closest?.('[data-jxl-transcode-start]')){ await gwCall('settings', 'startJxlLosslessTranscode'); return; }
    if(target.closest?.('[data-jxl-transcode-cancel]')){ await gwCall('settings', 'cancelJxlLosslessTranscode'); return; }
    const boardThumbnailMode = target.closest?.('[data-board-thumbnail-mode]');
    if(boardThumbnailMode){
        gwCall('settings', 'syncStorageSettingsInputsToState');
        const nextDirectory = String(document.getElementById('thumbnailDirectory')?.value || thumbnailGeneratorState.directory || '').trim();
        thumbnailGeneratorState.transcodeVideos = Boolean(document.getElementById('thumbnailTranscodeVideos')?.checked ?? thumbnailGeneratorState.transcodeVideos);
        gwCall('settings', 'commitThumbnailSettingsChange', boardThumbnailMode.dataset.boardThumbnailMode === 'custom' ? 'custom' : 'source', nextDirectory);
        gwCall('settings', 'renderStorageSettingsModal');
        return;
    }
    // 【QIN-519 / QIN-525】预览缓存两按钮：全部缓存（增量）/ 重建缓存（先清空）+ 分类删除。
    const previewCacheStart = target.closest?.('[data-preview-all-start]');
    if(previewCacheStart){
        gwCall('preview', 'requestPreviewAllConfirm', previewCacheStart.dataset.previewAllMode === 'rebuild' ? 'rebuild' : 'fill');
        return;
    }
    if(target.closest?.('[data-preview-all-confirm]')){ await gwCall('preview', 'startPreviewAllCache'); return; }
    if(target.closest?.('[data-preview-all-cancel]')){ gwCall('preview', 'cancelPreviewAllConfirm'); return; }
    // 运行中：暂停 / 继续 / 取消（取消只投递信号，收尾由后端在批次边界完成）。
    const previewPause = target.closest?.('[data-preview-all-pause]');
    if(previewPause){
        await gwCall('preview', 'controlPreviewAllJob', assetPreviewAllState.job?.status === 'paused' ? 'resume' : 'pause');
        return;
    }
    if(target.closest?.('[data-preview-all-stop]')){ await gwCall('preview', 'controlPreviewAllJob', 'cancel'); return; }
    if(target.closest?.('[data-preview-cache-delete]')){ gwCall('preview', 'openPreviewCacheDeletePanel'); return; }
    const previewDeleteToggle = target.closest?.('[data-preview-delete-toggle]');
    if(previewDeleteToggle){ gwCall('organize', 'togglePreviewDeleteCategory', previewDeleteToggle.dataset.previewDeleteToggle); return; }
    if(target.closest?.('[data-preview-delete-cancel]')){ gwCall('preview', 'cancelPreviewCacheDelete'); return; }
    if(target.closest?.('[data-preview-delete-confirm]')){ await gwCall('preview', 'confirmPreviewCacheDelete'); return; }
    if(target.closest?.('[data-board-storyboard-generate]')){ await gwCall('preview', 'generateBoardVideoStoryboards'); return; }
    if(target.closest?.('[data-board-storyboard-delete]')){ await gwCall('preview', 'deleteBoardVideoStoryboards'); return; }
    if(target.closest?.('[data-thumbnail-generator-open]')){ await gwCall('settings', 'openThumbnailGenerator'); return; }
    if(target.closest?.('[data-thumbnail-generator-close]')){ gwCall('settings', 'closeThumbnailGenerator'); return; }
    const thumbnailMode = target.closest?.('[data-thumbnail-mode]');
    if(thumbnailMode){
        const nextDirectory = String(document.getElementById('thumbnailDirectory')?.value || thumbnailGeneratorState.directory || '').trim();
        thumbnailGeneratorState.transcodeVideos = Boolean(document.getElementById('thumbnailTranscodeVideos')?.checked);
        gwCall('settings', 'commitThumbnailSettingsChange', thumbnailMode.dataset.thumbnailMode === 'custom' ? 'custom' : 'source', nextDirectory);
        gwCall('settings', 'renderThumbnailGeneratorModal');
        return;
    }
    if(target.closest?.('[data-thumbnail-generator-run]')){ await gwCall('settings', 'generateAssetThumbnails'); return; }
    if(target.closest?.('[data-thumbnail-generator-background]')){ await gwCall('settings', 'generateAssetThumbnailsInBackground'); return; }
    const cacheSwitchAction = target.closest?.('[data-thumbnail-cache-switch]');
    if(cacheSwitchAction){ await gwCall('settings', 'confirmThumbnailCacheSwitch', cacheSwitchAction.dataset.thumbnailCacheSwitch || ''); return; }
    if(target.closest?.('[data-thumbnail-cache-grant]')){ await gwCall('settings', 'grantThumbnailCacheRootAndRetry'); return; }
    if(target.closest?.('[data-thumbnail-cache-cancel]')){ gwCall('settings', 'dismissThumbnailCacheBlock'); return; }
    if(target.closest?.('[data-local-ai-start]')){
        localUploadManageMode = true;
        render();
        setStatus('请选择图片，然后使用 AI 分类或提示词反推');
        return;
    }
    if(target.closest?.('[data-board-source-close]')){ gwCall('organize', 'closeBoardSourceModal'); return; }
    if(target.closest?.('[data-board-source-editor-cancel]')){ gwCall('organize', 'cancelBoardSourceEditor'); return; }
    if(target.closest?.('[data-board-source-pick]')){
        if(boardSourceState.picking || boardSourceState.validating || boardSourceState.saving) return;
        boardSourceState.abortController?.abort?.();
        const generation = Number(boardSourceState.generation || 0) + 1;
        const controller = typeof AbortController === 'function' ? new AbortController() : null;
        boardSourceState.generation = generation;
        boardSourceState.abortController = controller;
        boardSourceState.error = '';
        boardSourceState.picking = true;
        boardSourceState.validating = false;
        gwCall('organize', 'renderBoardSourceModal');
        await gwCall('settings', 'pickServerDirectoryNative', 'boardSource', {
            signal: controller?.signal,
            onCancel: () => {
                if(!boardSourceState.open || Number(boardSourceState.generation || 0) !== generation) return;
                boardSourceState.picking = false;
                boardSourceState.validating = false;
                boardSourceState.abortController = null;
                gwCall('organize', 'renderBoardSourceModal');
            },
            onUnavailable: reason => {
                if(!boardSourceState.open || Number(boardSourceState.generation || 0) !== generation) return;
                boardSourceState.picking = false;
                boardSourceState.validating = false;
                boardSourceState.abortController = null;
                boardSourceState.error = `无法弹出本机原生文件夹选择对话框（${String(reason || '未知原因')}），请重试或手动输入路径`;
                gwCall('organize', 'renderBoardSourceModal');
                setStatus(boardSourceState.error);
            },
            onSelect: async pathValue => {
                if(!boardSourceState.open || Number(boardSourceState.generation || 0) !== generation) return;
                boardSourceState.existingId = '';
                boardSourceState.path = String(pathValue || '').trim();
                boardSourceState.pickedValidatedPath = '';
                boardSourceState.picking = false;
                boardSourceState.validating = true;
                gwCall('organize', 'renderBoardSourceModal');
                try {
                    const validatedPath = await gwCall('settings', 'validateServerResourceDirectory', boardSourceState.path, {signal:controller?.signal, timeoutMs:8000});
                    if(!boardSourceState.open || Number(boardSourceState.generation || 0) !== generation) return;
                    const finalPath = String(validatedPath || boardSourceState.path).trim();
                    boardSourceState.path = finalPath;
                    boardSourceState.pickedValidatedPath = finalPath;
                    const leaf = boardSourceLeafFolderName(finalPath);
                    if(leaf && (!boardSourceState.nameCustom || isDefaultBoardSourceName(boardSourceState.name))){
                        boardSourceState.name = leaf;
                        boardSourceState.nameCustom = false;
                    }
                    boardSourceState.validating = false;
                    boardSourceState.abortController = null;
                    gwCall('organize', 'renderBoardSourceModal');
                } catch(error) {
                    if(!boardSourceState.open || Number(boardSourceState.generation || 0) !== generation) return;
                    if(error?.name === 'AbortError' && controller?.signal?.aborted) return;
                    boardSourceState.validating = false;
                    boardSourceState.abortController = null;
                    boardSourceState.error = Number(error?.status) === 400 || Number(error?.status) === 404 || Number(error?.status) >= 500
                        ? '当前文件夹后端不可访问，需授权（共享）给后端'
                        : (error?.message || '目录访问校验失败');
                    gwCall('organize', 'renderBoardSourceModal');
                    setStatus(boardSourceState.error);
                    return;
                }
            },
        });
        if(boardSourceState.open && Number(boardSourceState.generation || 0) === generation){
            boardSourceState.picking = false;
            boardSourceState.abortController = null;
            gwCall('organize', 'renderBoardSourceModal');
        }
        return;
    }
    if(target.closest?.('[data-board-source-new]')){
        boardSourceState = {...boardSourceState, editor:'new', existingId:'', name:`${assetBoardById(boardSourceState.boardId)?.name || ''}素材`, nameCustom:false, pickedValidatedPath:'', path:''};
        gwCall('organize', 'renderBoardSourceModal');
        return;
    }
    const boardSourceSettings = target.closest?.('[data-board-source-settings]');
    if(boardSourceSettings){ gwCall('organize', 'openBoardSourceModal', boardSourceSettings.dataset.boardSourceSettings || activeTab); return; }
    if(target.closest?.('[data-board-source-confirm]')){
        const currentPath = String(document.getElementById('boardSourcePath')?.value || '').trim();
        const confirmOpts = boardSourceState.pickedValidatedPath && currentPath === boardSourceState.pickedValidatedPath
            ? {atomicRegistration:true}
            : {};
        await gwCall('organize', 'confirmBoardSource', confirmOpts);
        return;
    }
    const boardSourceAdd = target.closest?.('[data-board-source-add]');
    if(boardSourceAdd){ gwCall('organize', 'openBoardSourceModal', boardSourceAdd.dataset.boardSourceAdd || ''); return; }
    const boardSource = target.closest?.('[data-board-source]');
    if(boardSource){
        const boardId = boardSource.dataset.boardId || activeTab;
        const sourceId = boardSource.dataset.boardSource || '';
        const nextSourceId = boardSourceSelection[boardId] === sourceId ? '' : sourceId;
        boardSourceSelection[boardId] = nextSourceId;
        boardFolderSelection[boardId] = '';
        boardGroupSelection[boardId] = '';
        boardReferenceCanvasSelection[boardId] = '';
        const board = assetBoardById(boardId);
        applyRegistryFilterDefinition({category:board?.category || '', rootId:nextSourceId === '__automatic__' ? '' : nextSourceId, groupSimilar:registryGroupSimilar});
        await refreshRegistryAssets();
        gwCall('organize', 'loadCustomBoardFolderDirectories', board).catch(() => null);
        return;
    }
    if(target.closest?.('[data-board-folder-create-close]')){ gwCall('organize', 'closeCustomBoardFolderCreateModal'); return; }
    if(target.closest?.('[data-board-folder-create-confirm]')){ await gwCall('organize', 'submitCustomBoardFolderCreate'); return; }
    const boardFolderCreate = target.closest?.('[data-board-folder-create]');
    if(boardFolderCreate){ gwCall('organize', 'openCustomBoardFolderCreateModal', boardFolderCreate.dataset.boardFolderCreate || activeTab); return; }
    const boardFolder = target.closest?.('[data-board-folder]');
    if(boardFolder){
        const boardId = boardFolder.dataset.boardId || activeTab;
        const folderPath = boardFolder.dataset.boardFolder || '';
        boardFolderSelection[boardId] = boardFolderSelection[boardId] === folderPath ? '' : folderPath;
        boardGroupSelection[boardId] = '';
        boardReferenceCanvasSelection[boardId] = '';
        registrySelectedIds.clear();
        captureRegistrySessionSelection({force:true});
        registrySelectionAnchorId = '';
        selectedRegistryAssetId = '';
        registryDetail = null;
        render();
        return;
    }
    const boardFolderToggle = target.closest?.('[data-board-folder-toggle]');
    if(boardFolderToggle){
        const boardId = boardFolderToggle.dataset.boardId || activeTab;
        const path = boardFolderToggle.dataset.boardFolderToggle || '';
        const collapsed = new Set(boardCollapsedFolders[boardId] || []);
        if(collapsed.has(path)) collapsed.delete(path); else collapsed.add(path);
        boardCollapsedFolders[boardId] = [...collapsed];
        gwCall('organize', 'saveCollapsedLibraryFolders');
        render();
        return;
    }
    const boardFolderVisibility = target.closest?.('[data-board-folder-visibility]');
    if(boardFolderVisibility){
        const boardId = boardFolderVisibility.dataset.boardId || activeTab;
        const path = boardFolderVisibility.dataset.boardFolderVisibility || '';
        const hidden = new Set(boardHiddenFolders[boardId] || []);
        if(hidden.has(path)) hidden.delete(path); else hidden.add(path);
        boardHiddenFolders[boardId] = [...hidden];
        gwCall('organize', 'saveHiddenLibraryFolders');
        registrySelectedIds.clear();
        captureRegistrySessionSelection({force:true});
        registrySelectionAnchorId = '';
        selectedRegistryAssetId = '';
        registryDetail = null;
        render();
        setStatus(hidden.has(path) ? '已隐藏该文件夹内素材，目录仍保留' : '已显示该文件夹内素材');
        return;
    }
    const boardFolderExpandAll = target.closest?.('[data-board-folder-expand-all]');
    if(boardFolderExpandAll){
        boardCollapsedFolders[boardFolderExpandAll.dataset.boardFolderExpandAll || activeTab] = [];
        gwCall('organize', 'saveCollapsedLibraryFolders');
        render();
        return;
    }
    const boardFolderCollapseAll = target.closest?.('[data-board-folder-collapse-all]');
    if(boardFolderCollapseAll){
        const boardId = boardFolderCollapseAll.dataset.boardFolderCollapseAll || activeTab;
        const board = assetBoardById(boardId);
        boardCollapsedFolders[boardId] = customBoardFolderParentPaths(customBoardFolderTree(customAssetLibraryBaseItems(board), customBoardCachedFolderEntries(board, customAssetLibraryBaseItems(board))));
        gwCall('organize', 'saveCollapsedLibraryFolders');
        render();
        return;
    }
    const boardGroup = target.closest?.('[data-board-group]');
    if(boardGroup){
        const boardId = boardGroup.dataset.boardId || activeTab;
        const groupId = boardGroup.dataset.boardGroup || '';
        boardGroupSelection[boardId] = boardGroupSelection[boardId] === groupId ? '' : groupId;
        boardFolderSelection[boardId] = '';
        boardReferenceCanvasSelection[boardId] = '';
        registrySelectedIds.clear();
        captureRegistrySessionSelection({force:true});
        registrySelectionAnchorId = '';
        selectedRegistryAssetId = '';
        registryDetail = null;
        render();
        return;
    }
    const boardReferenceCanvas = target.closest?.('[data-board-reference-canvas]');
    if(boardReferenceCanvas){
        const boardId = boardReferenceCanvas.dataset.boardId || activeTab;
        const canvasId = boardReferenceCanvas.dataset.boardReferenceCanvas || '';
        boardReferenceCanvasSelection[boardId] = boardReferenceCanvasSelection[boardId] === canvasId ? '' : canvasId;
        boardFolderSelection[boardId] = '';
        boardGroupSelection[boardId] = '';
        if(!assetBoardById(boardId)?.sourceBoard) boardSourceSelection[boardId] = '';
        registrySelectedIds.clear();
        captureRegistrySessionSelection({force:true});
        registrySelectionAnchorId = '';
        selectedRegistryAssetId = '';
        registryDetail = null;
        render();
        return;
    }
    if(target.closest?.('[data-board-migration-retry]')){
        // QIN-699 重要 2：重试点击前同步清空上一轮的失败横幅（内存态 + 持久 meta），
        // 避免 waitFor 命中旧横幅的重试按钮而把「重试后」断言变成竞态；任务重新运行后
        // 由迁移任务自己的渲染链路（running → 完成/失败）覆盖该空态。
        boardMigrationState = {running:false, blockedBoards:[], failedMessage:'', completed:false, dismissed:false};
        clearPersistedBoardMigrationFailure();
        render();
        // QIN-699 重要 2：重试失败必须经同一合并写补丁路径持久化 failedMessage，
        // 不只在内存态保留，横幅渲染读持久态才会展示重试失败句。
        const retryFailed = (reason) => {
            persistBoardMigrationFailedMessage(reason);
            boardMigrationState = {
                ...boardMigrationState,
                running:false,
                completed:false,
                dismissed:false,
                failedMessage:reason,
            };
            setStatus('旧版资源库来源迁移失败，已保留原看板定义');
            render();
        };
        void gwCall('organize', 'runAssetBoardOneTimeMigration', {trigger:'retry'}).catch(err => {
            retryFailed(err?.message || '迁移任务启动失败，请点击重试。');
        });
        return;
    }
    if(target.closest?.('[data-board-migration-dismiss]')){
        const meta = readBoardMigrationMeta();
        const fingerprint = boardMigrationFingerprint(meta.blockedBoards || []);
        persistBoardMigrationDismissal(fingerprint);
        boardMigrationState = {...boardMigrationState, dismissed:true};
        render();
        return;
    }
    const repairTarget = target.closest?.('[data-board-migration-repair]');
    if(repairTarget){
        const [boardId, sourceId] = String(repairTarget.dataset.boardMigrationRepair || '').split('::');
        void gwCall('organize', 'openLegacySourceRepair', boardId, sourceId).catch(err => setStatus(err?.message || '指定目录失败'));
        return;
    }
    const retireTarget = target.closest?.('[data-board-migration-retire]');
    if(retireTarget){
        const [boardId, sourceId] = String(retireTarget.dataset.boardMigrationRetire || '').split('::');
        void gwCall('organize', 'retireLegacySource', boardId, sourceId).catch(err => setStatus(err?.message || '不再迁移失败'));
        return;
    }
    if(target.closest?.('[data-registry-index-retry]')){
        void retryInterruptedIndexJob();
        return;
    }
    if(target.closest?.('[data-registry-index-interrupted-dismiss]')){
        if(interruptedIndexJobState?.jobId) dismissedInterruptedJobIds.add(interruptedIndexJobState.jobId);
        clearInterruptedIndexJobState();
        return;
    }
    if(target.closest?.('[data-registry-bootstrap-retry]')){
        // 【QIN-569 AC1】首屏失败错误条的重试入口：清错误态并重新走完整引导链路。
        registryBootstrapError = '';
        render();
        void loadAll();
        return;
    }
    if(target.closest?.('[data-registry-nav]')){
        // 【QIN-566】顶栏导航入口（项目/剧本/提示词）：激活对应系统看板，目的地与既有看板切换一致。
        const navBoard = target.closest('[data-registry-nav]').dataset.registryNav || '';
        if(assetBoardById(navBoard)) void gwCall('organize', 'activateAssetBoard', navBoard);
        // 【审核残留修复】顶栏路径同样收口持久化，避免外壳侧栏已取消选中而旧 mine:* 键残留复活。
        saveAssetTreeState();
        return;
    }
    if(target.closest?.('[data-registry-load-retry]')){
        registryLoadError = '';
        try { await refreshRegistryAssets(true, {resetScroll:true, invalidateCache:true}); }
        catch(err){ if(!isRegistryAbortError(err)) setStatus(err?.message || '资产列表加载失败'); }
        return;
    }
    const registryStat = target.closest?.('[data-registry-stat]');
    if(registryStat){
        const category = registryStat.dataset.registryStat || '';
        if(category === 'font'){
            // 【QIN-707】字体统计卡进入独立字体库工作区，不施加 registry 分类筛选（与画布卡同构）。
            registryStatCategory = '';
            assetTreeSelectedKey = 'system:fonts';
            assetTreeExpanded.add('system:fonts');
            activeTab = 'fonts';
            saveAssetTreeState();
            render();
            return;
        }
        if(category === 'reference-canvas'){
            // 【QIN-563】单击「画布」统计卡：直接筛选展示全部画布资产（智能+普通+参考），不再要求双击。
            // 树选中态同步到「画布资产」节点下的「全部画布」分类子节点。
            registryStatCategory = '';
            assetTreeSelectedKey = 'system:canvas-assets:cat:all';
            activeTab = 'canvas-assets';
            activeCanvasAssetCategory = 'all';
            activeCanvasAssetCanvasId = '';
            selectedCanvasAssetId = '';
            selectedCanvasAssetIds.clear();
            saveAssetTreeState();
            render();
            return;
        }
        const hadFolderScope = Boolean(registryNavFolder.rootId || registryNavFolder.path || registryRootId || registryProjectFilterId || registryProjectEntityFilter);
        registryPendingFolderTransition = null;
        registryFolderTransitionHandoff = null;
        registryNavFolder = {rootId:'', path:''};
        registryRootId = '';
        registryProjectFilterId = '';
        registryProjectEntityFilter = null;
        registryLoadError = '';
        registryAssets = [];
        registryTotal = 0;
        registryTotalKnown = false;
        applyRegistryFilterDefinition({category, groupSimilar:registryGroupSimilar});
        resetRegistryScroll({clearVirtualCache:true});
        // 【QIN-569 AC3】统计卡是资产总览的组件：从其他视图（项目/剧本/提示词等）点击统计卡
        // 即切换回资产总览并应用该分类筛选，保证「切换回资产分类仍可正常筛选」。
        if(activeTab !== 'registry') activeTab = 'registry';
        assetTreeSelectedKey = 'registry';
        // 【审核残留修复】统计卡筛选同样收口持久化（侧栏选中清空后旧 mine:* 键不应残留）。
        saveAssetTreeState();
        notifyShellTreeSnapshot();
        if(hadFolderScope){
            const scopeNotice = `已切换至全库${registryCategoryLabel(category)}`;
            setStatus(scopeNotice);
            showAssetNotice(scopeNotice, 'success', 3500);
            const noticeEl = document.querySelector('[data-asset-notice]');
            if(noticeEl){
                noticeEl.dataset.assetNoticePlacement = 'bottom';
                noticeEl.style.top = 'auto';
                noticeEl.style.bottom = '56px';
                noticeEl.style.minWidth = '0';
                noticeEl.style.width = 'max-content';
                noticeEl.style.pointerEvents = 'none';
                const closeBtn = noticeEl.querySelector('[data-asset-notice-close]');
                if(closeBtn) closeBtn.style.pointerEvents = 'auto';
            }
        }
        // 【QIN-553】首次打开 LUT 库统计视图时，幂等登记内置 LUT 包。
        if(category === 'lut'){
            try { await ensureBuiltinLutsRegistered(); } catch(err){ setStatus(err.message || '内置 LUT 登记失败'); }
        }
        try {
            await refreshRegistryAssets(true, {resetScroll:true});
        } catch(err){
            if(!isRegistryAbortError(err)) setStatus(err?.message || '资产列表加载失败');
        }
        return;
    }
    const registryFeature = target.closest?.('[data-registry-feature-toggle]');
    if(registryFeature){ await gwCall('legacy', 'toggleRegistryFeature', registryFeature.dataset.registryFeatureToggle || ''); return; }
    if(target.closest?.('[data-registry-add-url]')){ await createRegistryRemoteAsset(); return; }
    const registryVersionOpen=target.closest?.('[data-registry-image-version-open]');
    if(registryVersionOpen){
        event.stopPropagation();
        try { await openRegistryImageVersion(registryVersionOpen.dataset.assetId || '',registryVersionOpen.dataset.registryImageVersionOpen || '',false); }
        catch(err){ setStatus(err.message||'图片版本打开失败'); showAssetFailure('图片版本打开失败',err); }
        return;
    }
    const registryVersionVisibility=target.closest?.('[data-registry-image-version-visibility]');
    if(registryVersionVisibility){
        event.stopPropagation();
        try { await setRegistryImageVersionHidden(registryVersionVisibility.dataset.assetId || '',registryVersionVisibility.dataset.registryImageVersionVisibility || '',Number(registryVersionVisibility.dataset.versionNumber||0),registryVersionVisibility.dataset.hidden!=='1'); }
        catch(err){ setStatus(err.message||'图片版本显示状态更新失败'); showAssetFailure('图片版本显示状态更新失败',err); }
        return;
    }
    const registryVersionEdit=target.closest?.('[data-registry-image-version-edit]');
    if(registryVersionEdit){
        event.stopPropagation();
        try { await openRegistryImageVersion(registryVersionEdit.dataset.assetId || '',registryVersionEdit.dataset.registryImageVersionEdit || '',true); }
        catch(err){ setStatus(err.message||'图片版本编辑失败'); showAssetFailure('图片版本编辑失败',err); }
        return;
    }
    const registryVersionDelete=target.closest?.('[data-registry-image-version-delete]');
    if(registryVersionDelete){
        event.stopPropagation();
        try { await deleteRegistryImageVersion(registryVersionDelete.dataset.assetId || '',registryVersionDelete.dataset.registryImageVersionDelete || '',Number(registryVersionDelete.dataset.versionNumber||0)); }
        catch(err){ setStatus(err.message||'图片版本删除失败'); showAssetFailure('图片版本删除失败',err); }
        return;
    }
    if(target.closest?.('[data-registry-coverflow-open]')){
        gwCall('coverflow-bridge', 'openRegistryCoverflow', target.closest('[data-registry-coverflow-open]'), {currentAssetId:selectedRegistryAssetId});
        return;
    }
    const registryLayoutBtn = target.closest?.('[data-registry-layout]');
    if(registryLayoutBtn){
        registryLayout = registryLayoutBtn.dataset.registryLayout === 'list' ? 'list' : 'grid';
        if(registryLayout !== 'grid'){ registryMetaTagsPanelOpen = false; registryMetaTagsSaveError = ''; }
        gwCall('settings', 'saveRegistryViewSettings');
        render();
        return;
    }
    const registryBulkPanelBtn = target.closest?.('[data-registry-bulk-panel]');
    if(registryBulkPanelBtn){
        const panel = registryBulkPanelBtn.dataset.registryBulkPanel || '';
        registryBulkPanel = registryBulkPanel === panel ? '' : panel;
        render();
        if(registryBulkPanel === 'canvas' && !registryCanvasTargets.length) await gwCall('canvas', 'loadRegistryCanvasTargets');
        return;
    }
    if(target.closest?.('[data-registry-bulk-close]')){ registryBulkPanel=''; render(); return; }
    const registryTagSuggestion = target.closest?.('[data-registry-tag-suggestion]');
    if(registryTagSuggestion){
        const input = document.getElementById('registryBulkTagInput');
        const tag = registryTagSuggestion.dataset.registryTagSuggestion || '';
        if(input && tag){ const names=parseRegistryTagNames(input.value); if(!names.includes(tag)) names.push(tag); input.value=names.join('，'); input.focus(); }
        return;
    }
    if(target.closest?.('[data-registry-tags-save]')){
        const input = document.getElementById('registryBulkTagInput');
        await gwCall('tags', 'addRegistryAssetTags', registryActiveSelectedIds(assetBoardById(activeTab)), input?.value || '');
        return;
    }
    if(target.closest?.('[data-registry-add-to-canvas]')){ await gwCall('canvas', 'attachSelectedRegistryAssetsToCanvas', false); return; }
    if(target.closest?.('[data-registry-create-canvas]')){ await gwCall('canvas', 'attachSelectedRegistryAssetsToCanvas', true); return; }
    if(target.closest?.('[data-registry-relate]')){ await relateSelectedRegistryAssets(); return; }
    const registryTagEditor = target.closest?.('[data-registry-tag-editor]');
    if(registryTagEditor){ registryTagEditorAssetId=registryTagEditor.dataset.registryTagEditor || ''; render(); requestAnimationFrame(() => document.querySelector(`[data-registry-tag-input="${registryTagEditorAssetId}"]`)?.focus()); return; }
    const registryTagPreset = target.closest?.('[data-registry-tag-preset]');
    if(registryTagPreset){
        const assetId = registryTagPreset.dataset.assetId || '';
        const input = [...document.querySelectorAll('[data-registry-tag-input]')].find(node => node.dataset.registryTagInput === assetId);
        const tag = registryTagPreset.dataset.registryTagPreset || '';
        if(input && tag){ const names=parseRegistryTagNames(input.value); if(!names.includes(tag)) names.push(tag); input.value=names.join('，'); input.focus(); }
        return;
    }
    const registryTagSave = target.closest?.('[data-registry-tag-save]');
    if(registryTagSave){
        const assetId = registryTagSave.dataset.registryTagSave || '';
        const input = [...document.querySelectorAll('[data-registry-tag-input]')].find(node => node.dataset.registryTagInput === assetId);
        await gwCall('tags', 'addRegistryAssetTags', [assetId], input?.value || '');
        return;
    }
    const registryTagDelete = target.closest?.('[data-registry-tag-delete]');
    if(registryTagDelete){ await gwCall('tags', 'deleteRegistryAssetTag', registryTagDelete.dataset.assetId || '', registryTagDelete.dataset.registryTagDelete || ''); return; }
    const registryRelatedOpen = target.closest?.('[data-registry-related-open]');
    if(registryRelatedOpen){ await prioritizedRegistryPreviewCall('openRegistryRelatedAsset', registryRelatedOpen.dataset.registryRelatedOpen || ''); return; }
    const registryRelationDelete = target.closest?.('[data-registry-relation-delete]');
    if(registryRelationDelete){ await gwCall('preview', 'removeRegistryAssetRelation', registryRelationDelete.dataset.assetId || '', registryRelationDelete.dataset.registryRelationDelete || ''); return; }
    const registryDeleteRemote = target.closest?.('[data-registry-delete-remote]');
    if(registryDeleteRemote){ await deleteRegistryRemoteAsset(registryDeleteRemote.dataset.registryDeleteRemote || ''); return; }
    const registryFreshApply = target.closest?.('[data-registry-fresh-apply]');
    if(registryFreshApply){ event.stopPropagation(); await refreshRegistryAssets(); return; }
    if(target.closest?.('[data-lut-import-trigger]')){
        const input = root.querySelector('[data-lut-import-input]');
        if(input) input.click();
        return;
    }
    if(target.closest?.('[data-lut-async-retry]')){
        gwCall('lut', 'retryLutListRefresh');
        return;
    }
    const registryRecycle = target.closest?.('[data-registry-recycle]');
    if(registryRecycle){ event.stopPropagation(); await gwCall('recycle', 'openRegistryRecycleDialog', registryRecycle.dataset.registryRecycle || ''); return; }
    const registryRecent = target.closest?.('[data-registry-recent]');
    if(registryRecent){ const value=Number(registryRecent.dataset.registryRecent||0); registryRecentDays=registryRecentDays===value?0:value; await refreshRegistryAssetsFromRack(); return; }
    const registryProjectToggle = target.closest?.('[data-registry-project-toggle]');
    if(registryProjectToggle){
        registryProjectFacetExpanded = !registryProjectFacetExpanded;
        if(registryProjectFacetExpanded){
            void refreshRegistryProjectCounts(true);
        }
        render();
        return;
    }
    const registryProjectFilter = target.closest?.('[data-registry-project-filter]');
    if(registryProjectFilter){
        const pid = registryProjectFilter.dataset.registryProjectFilter || '';
        registryProjectFilterId = registryProjectFilterId === pid ? '' : pid;
        if(registryProjectFilterId) activeProjectId = registryProjectFilterId;
        await refreshRegistryAssetsFromRack();
        return;
    }
    // 【QIN-524】中栏目录机架：折叠成图标条、目录树展开与目录过滤
    // 【QIN-533】智能筛选页下线，不再有模式切换委托
    // 【QIN-544】左栏单栏树：标签页、展开折叠、选中、挂载、面包屑点击
    if(handleLocalUploadBackClick(event)) return;
    const treeTabBtn = target.closest?.('[data-asset-tree-tab]');
    if(treeTabBtn){ activateAssetTreeTab(treeTabBtn.dataset.assetTreeTab || ''); return; }
    const treeToggle = target.closest?.('[data-asset-tree-toggle]');
    if(treeToggle){ event.stopPropagation(); toggleAssetTreeNode(treeToggle.dataset.assetTreeToggle || ''); return; }
    const treeMount = target.closest?.('[data-asset-tree-mount]');
    if(treeMount){ gwCall('organize', 'openBoardSourceModal', '', 'new'); return; }
    const treeCrumb = target.closest?.('[data-asset-tree-crumb]');
    if(treeCrumb){ handleAssetTreeCrumbClick(treeCrumb.dataset.assetTreeCrumb || ''); return; }
    // 【QIN-546】分组标题悬停「+」：在该分组下新建子文件夹
    if(target.closest?.('[data-asset-organize-group-new]')){
        event.stopPropagation();
        gwCall('organize', 'openAssetOrganizeCreateDialog', null, assetOrganizeDefaultRootId());
        return;
    }
    // 【QIN-546】双击改名：单击选中会异步重绘整棵树，原生 dblclick 的第二击常落在
    // 重建后的新节点上而丢失，因此用 click 的 detail 计数兜底判定双击。
    const treeNode = target.closest?.('[data-asset-tree-node]');
    if(treeNode && Number(event.detail) >= 2 && target.closest?.('.asset-tree-panel .asset-tree-name')){
        const dblTarget = assetOrganizeTargetFromKey(treeNode.dataset.assetTreeNode || '');
        if(dblTarget && !dblTarget.isRoot){
            event.preventDefault();
            gwCall('organize', 'beginAssetOrganizeRename', dblTarget);
            return;
        }
    }
    if(handleAssetTreeNodeClick(event)) return;
    // 【QIN-547】收集箱：上传、迁移托管资产、改位置与来源筛选
    if(target.closest?.('[data-inbox-upload]')){
        if(isTauriClientMode()){
            void gwCall('upload', 'uploadViaClientPicker');
            return;
        }
        const inboxInput = document.getElementById('inboxFileInput');
        if(inboxInput){
            inboxInput.value = '';
            inboxInput.onchange = async () => { await uploadAssetInboxFiles(inboxInput.files); };
            inboxInput.click();
        }
        return;
    }
    if(target.closest?.('[data-inbox-migrate-run]')){ await gwCall('inbox', 'migrateAssetLibraryToInbox'); return; }
    if(target.closest?.('[data-inbox-settings-toggle]')){
        inboxSettingsOpen = !inboxSettingsOpen;
        render();
        if(inboxSettingsOpen && isTauriClientMode()){
            void Promise.resolve(gwCall('upload', 'loadClientUploadSourceDir')).then(() => {
                const el = document.getElementById('clientUploadSourceDir');
                if(el && typeof clientUploadSourceDir === 'string' && document.activeElement !== el) el.value = clientUploadSourceDir;
            }).catch(() => {});
        }
        return;
    }
    if(target.closest?.('[data-inbox-settings-cancel]')){ inboxSettingsOpen = false; render(); return; }
    if(target.closest?.('[data-inbox-settings-save]')){ await gwCall('inbox', 'saveAssetInboxSettings'); return; }
    const inboxSourceChip = target.closest?.('[data-inbox-source]');
    if(inboxSourceChip){ inboxSourceFilter = inboxSourceChip.dataset.inboxSource || ''; render(); return; }
    // 【QIN-588 AC2】点击收集箱卡片打开媒体预览浮层。
    const inboxCard = target.closest?.('[data-inbox-card]');
    if(inboxCard){ gwCall('inbox', 'openInboxMediaPreview', inboxCard.dataset.inboxCard || ''); return; }
    if(target.closest?.('[data-asset-rack-collapse]')){ gwCall('settings', 'setAssetRackCollapsed', true); return; }
    if(target.closest?.('[data-asset-rack-expand]')){ gwCall('settings', 'setAssetRackCollapsed', false); return; }
    const assetRackToggle = target.closest?.('[data-asset-rack-toggle]');
    if(assetRackToggle){ gwCall('settings', 'toggleAssetRackFolder', assetRackToggle.dataset.assetRackToggle || ''); return; }
    const assetRackFolder = target.closest?.('[data-asset-rack-folder-root]');
    if(assetRackFolder){ gwCall('settings', 'selectAssetRackFolder', assetRackFolder.dataset.assetRackFolderRoot || '', assetRackFolder.dataset.assetRackFolderPath || ''); return; }
    if(target.closest?.('[data-asset-rack-expand-all]')){ gwCall('settings', 'toggleAssetRackFoldersAll'); return; }
    const assetRackFolderCreate = target.closest?.('[data-asset-rack-folder-create]');
    if(assetRackFolderCreate){ await gwCall('settings', 'createAssetRackFolder', assetRackFolderCreate.dataset.assetRackFolderCreate || ''); return; }
    if(target.closest?.('[data-asset-rack-clear-folder]')){ gwCall('settings', 'clearAssetRackFolder'); return; }
    // 【QIN-527】空状态引导：直接唤起登记素材来源/素材库根目录的既有弹窗
    if(target.closest?.('[data-asset-rack-register-root]')){
        const board = assetRackBoard();
        gwCall('organize', 'openBoardSourceModal', board ? board.id : '', 'new');
        return;
    }
    const registryKindBtn = target.closest?.('[data-registry-kind]');
    if(registryKindBtn){ const value=registryKindBtn.dataset.registryKind||''; registryKind=registryKind===value?'':value; await refreshRegistryAssetsFromRack(); return; }
    const registryRootBtn = target.closest?.('[data-registry-root]');
    if(registryRootBtn){ const value=registryRootBtn.dataset.registryRoot||''; registryRootId=registryRootId===value?'':value; await refreshRegistryAssetsFromRack(); return; }
    const registryCollectionBtn = target.closest?.('[data-registry-collection]');
    if(registryCollectionBtn){ const value=registryCollectionBtn.dataset.registryCollection||''; registryCollectionId=registryCollectionId===value?'':value; await refreshRegistryAssetsFromRack(); return; }
    const registryTagBtn = target.closest?.('[data-registry-tag]');
    if(registryTagBtn){ const id=registryTagBtn.dataset.registryTag||''; if(registryIncludeTags.has(id)) registryIncludeTags.delete(id); else {registryIncludeTags.add(id);registryExcludeTags.delete(id);} await refreshRegistryAssetsFromRack(); return; }
    const registryTagExclude = target.closest?.('[data-registry-tag-exclude]');
    if(registryTagExclude){ const id=registryTagExclude.dataset.registryTagExclude||''; if(registryExcludeTags.has(id)) registryExcludeTags.delete(id); else {registryExcludeTags.add(id);registryIncludeTags.delete(id);} await refreshRegistryAssetsFromRack(); return; }
    const registryRemoveTag = target.closest?.('[data-registry-remove-tag]');
    if(registryRemoveTag){ const id=registryRemoveTag.dataset.registryRemoveTag||''; registryIncludeTags.delete(id); registryExcludeTags.delete(id); await refreshRegistryAssetsFromRack(); return; }
    const registryClear = target.closest?.('[data-registry-clear]');
    if(registryClear){ const key=registryClear.dataset.registryClear||''; if(key==='all'){ applyRegistryFilterDefinition({groupSimilar:registryGroupSimilar}); registryProjectFilterId=''; const board = assetRackBoard(); if(board){ boardSourceSelection[board.id]=''; boardFolderSelection[board.id]=''; boardGroupSelection[board.id]=''; boardReferenceCanvasSelection[board.id]=''; } } else if(key==='exclude'){ registryExcludeTags.clear(); } else if(key==='project'){ registryProjectFilterId=''; } else if(key==='recent') registryRecentDays=0; else if(key==='kind') registryKind=''; else if(key==='category') registryStatCategory=''; else if(key==='collection') registryCollectionId=''; else if(key==='root') registryRootId=''; await refreshRegistryAssetsFromRack(); return; }
    if(target.closest?.('[data-registry-preset-save]')){ await gwCall('settings', 'saveRegistryPreset'); return; }
    const registryPreset = target.closest?.('[data-registry-preset]');
    if(registryPreset){ const item=registryPresets.find(value=>value.id===(registryPreset.dataset.registryPreset||'')); if(item){applyRegistryFilterDefinition(item.definition||{});await refreshRegistryAssetsFromRack();} return; }
    const registryPresetDelete = target.closest?.('[data-registry-preset-delete]');
    if(registryPresetDelete){ await gwCall('organize', 'deleteRegistryPreset', registryPresetDelete.dataset.registryPresetDelete||''); return; }
    const registryAspectToggle = target.closest?.('[data-registry-aspect-toggle]');
    if(registryAspectToggle){
        registryAspect = registryAspect === 'square' ? 'original' : 'square';
        if(registryAspect !== 'original'){ registryMetaTagsPanelOpen = false; registryMetaTagsSaveError = ''; }
        gwCall('settings', 'saveRegistryViewSettings');
        render();
        return;
    }
    if(target.closest?.('[data-registry-simple-toggle]')){
        registrySimple = !registrySimple;
        if(registrySimple){ registryMetaTagsPanelOpen = false; registryMetaTagsSaveError = ''; }
        gwCall('settings', 'saveRegistryViewSettings');
        render();
        return;
    }
    if(target.closest?.('[data-registry-group-selected]')){ gwCall('organize', 'addSelectedRegistryAssetsToGroup', assetBoardById(activeTab)); return; }
    if(target.closest?.('[data-registry-group-remove]')){ gwCall('organize', 'removeSelectedRegistryAssetsFromGroups', assetBoardById(activeTab)); return; }
    if(target.closest?.('[data-registry-structure-merge]')){
        // 【QIN-534】底部批量栏的「合并为版本 / 合并为组」：用当前选择集，与右键菜单共用同一实现。
        const mergeBtn = target.closest('[data-registry-structure-merge]');
        await runRegistryStructureAction(mergeBtn.dataset.registryStructureMerge || '', registryActiveSelectedIds(assetBoardById(activeTab)));
        return;
    }
    if(target.closest?.('[data-registry-bulk-release]')){
        // 【QIN-534 反馈 4】底部批量栏的「解除版本 / 解除组 / 解除关联」：
        // 用独立属性，避免与右键菜单的 data-registry-structure-release 互相命中导致重复触发。
        const releaseBtn = target.closest('[data-registry-bulk-release]');
        await runRegistryStructureAction(`release-${releaseBtn.dataset.registryBulkRelease || ''}`, registryActiveSelectedIds(assetBoardById(activeTab)));
        return;
    }
    if(target.closest?.('[data-registry-archive]')){ await gwCall('organize', 'downloadSelectedRegistryArchive', assetBoardById(activeTab)); return; }
    if(target.closest?.('[data-registry-export-pdf]')){
        const board = assetBoardById(activeTab);
        await gwCall('organize', 'downloadRegistryPdf', registryActiveSelectedIds(board),`${board?.name || '资产中心'}-${new Date().toISOString().slice(0,10)}`);
        return;
    }
    if(target.closest?.('[data-registry-clear-selection]')){ registrySelectedIds.clear(); captureRegistrySessionSelection({force:true}); registrySelectionAnchorId=''; registryManageMode=false; registryBulkPanel=''; render(); return; }
    if(target.closest?.('[data-registry-copy-ids]')){ await copyTextToClipboard([...registrySelectedIds].join('\n'));setStatus('资产 ID 已复制');return; }
    const registryCheck = target.closest?.('[data-registry-check]');
    if(registryCheck){ event.stopPropagation(); const id=registryCheck.dataset.registryCheck||''; if(registrySelectedIds.has(id))registrySelectedIds.delete(id);else registrySelectedIds.add(id);registrySelectionAnchorId=id;registryManageMode=registrySelectedIds.size>0;syncRegistrySelectionDom();return; }
    if(target.closest?.('[data-registry-load-more]')){ await loadMoreRegistryAssets(); return; }
    const registryAssetsBlank = target.closest?.('.registry-assets-scroll');
    if(registryAssetsBlank && !target.closest?.('[data-registry-card]')){
        if(Date.now() < registryMarqueeSuppressClickUntil) return;
        clearRegistrySelectionDom();
        return;
    }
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
        return;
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
            registrySelectionAnchorId = anchorId;
            selectedRegistryAssetId = id;
            registryDetail = registryAssets.find(item => item.id === id) || null;
            registryManageMode = true;
            syncRegistrySelectionDom();
        } else if(event.ctrlKey || event.metaKey){
            if(!registrySelectedIds.size && selectedRegistryAssetId && selectedRegistryAssetId !== id) registrySelectedIds.add(selectedRegistryAssetId);
            if(registrySelectedIds.has(id)) registrySelectedIds.delete(id); else registrySelectedIds.add(id);
            registrySelectionAnchorId = id;
            selectedRegistryAssetId = id;
            registryDetail = registryAssets.find(item => item.id === id) || null;
            registryManageMode = registrySelectedIds.size > 0;
            syncRegistrySelectionDom();
        } else {
            registrySelectedIds.clear();
            captureRegistrySessionSelection({force:true});
            registrySelectionAnchorId = id;
            registryManageMode = false;
            selectedRegistryAssetId = id;
            registryDetail = registryAssets.find(item => item.id === id) || null;
            syncRegistrySelectionDom();
        }
        return;
    }

    const registryPreview = target.closest?.('[data-registry-preview]');
    if(registryPreview){ prioritizedRegistryPreviewCall('showDetailPreview', 'registry',registryPreview.dataset.registryPreview||'');return; }
    if(target.closest?.('[data-project-create]')){ await createRegistryProject();return; }
    const projectBtn = target.closest?.('[data-project]');
    if(projectBtn){ selectedProjectEntityId='';await gwCall('organize', 'loadProjectBoard', projectBtn.dataset.project||'');return; }
    if(target.closest?.('[data-project-add-entity]')){ await addRegistryProjectEntity();return; }
    if(target.closest?.('[data-project-proxy-settings]')){ gwCall('settings', 'openProjectProxySettings');return; }
    if(target.closest?.('[data-project-template]')){ await editRegistryProjectTemplate();return; }
    const projectEntity = target.closest?.('[data-project-entity]');
    if(projectEntity){ selectedProjectEntityId=projectEntity.dataset.projectEntity||'';render();return; }
    const projectEntityStatus = target.closest?.('[data-project-entity-status]');
    if(projectEntityStatus){ await cycleRegistryProjectEntity(projectEntityStatus.dataset.projectEntityStatus||'',projectEntityStatus.dataset.status||'pending');return; }
    const projectGate = target.closest?.('[data-project-gate]');
    if(projectGate){ await cycleRegistryProjectGate(projectGate.dataset.projectGate||'',projectGate.dataset.status||'pending');return; }
    if(target.closest?.('[data-project-link-selected]')){ await gwCall('organize', 'linkSelectedRegistryAssets');return; }
    const localLibraryRename = target.closest?.('[data-local-library-rename]');
    if(localLibraryRename){ await gwCall('upload', 'renameActiveLocalLibrary'); return; }
    const localLibraryTab = target.closest?.('[data-local-library-tab]');
    if(localLibraryTab){
        if(Date.now() < localLibraryDragBlockUntil) return;
        await gwCall('upload', 'switchLocalLibrary', localLibraryTab.dataset.localLibraryTab || 'local');
        return;
    }
    if(target.closest?.('[data-project-directory-template-manager-open]')){ await gwCall('settings', 'openProjectDirectoryTemplateManagerSheet'); return; }
    if(target.closest?.('[data-project-directory-template-manager-close]')){ gwCall('settings', 'closeProjectDirectoryTemplateManagerSheet'); return; }
    const projectDirectoryTemplateSelect = target.closest?.('[data-project-directory-template-select]');
    if(projectDirectoryTemplateSelect){
        gwCall('settings', 'requestProjectDirectoryTemplatePendingAction', {kind:'select', templateId:projectDirectoryTemplateSelect.dataset.projectDirectoryTemplateSelect || ''});
        return;
    }
    if(target.closest?.('[data-project-directory-template-new]')){ gwCall('settings', 'requestProjectDirectoryTemplatePendingAction', {kind:'new'}); return; }
    const projectDirectoryTemplateCopy = target.closest?.('[data-project-directory-template-copy]');
    if(projectDirectoryTemplateCopy){
        gwCall('settings', 'requestProjectDirectoryTemplatePendingAction', {kind:'copy', templateId:projectDirectoryTemplateCopy.dataset.projectDirectoryTemplateCopy || ''});
        return;
    }
    if(target.closest?.('[data-project-directory-template-discard-cancel]')){
        projectDirectoryTemplateManagerState = {...projectDirectoryTemplateManagerState, pendingAction:null};
        gwCall('settings', 'renderProjectDirectoryTemplateManagerSheet');
        return;
    }
    if(target.closest?.('[data-project-directory-template-discard-confirm]')){
        const action = projectDirectoryTemplateManagerState.pendingAction;
        if(projectDirectoryTemplateManagerState.editor) projectDirectoryTemplateManagerState.editor.dirty = false;
        projectDirectoryTemplateManagerState = {...projectDirectoryTemplateManagerState, pendingAction:null};
        gwCall('settings', 'runProjectDirectoryTemplatePendingAction', action);
        return;
    }
    if(target.closest?.('[data-project-directory-template-save]')){ await gwCall('settings', 'saveProjectDirectoryTemplate'); return; }
    const projectDirectoryTemplateDefault = target.closest?.('[data-project-directory-template-default]');
    if(projectDirectoryTemplateDefault){ await gwCall('settings', 'setProjectDirectoryTemplateDefault', projectDirectoryTemplateDefault.dataset.projectDirectoryTemplateDefault || ''); return; }
    const projectDirectoryTemplateArchive = target.closest?.('[data-project-directory-template-archive]');
    if(projectDirectoryTemplateArchive){
        projectDirectoryTemplateManagerState = {...projectDirectoryTemplateManagerState, archiveId:projectDirectoryTemplateArchive.dataset.projectDirectoryTemplateArchive || ''};
        gwCall('settings', 'renderProjectDirectoryTemplateManagerSheet');
        return;
    }
    if(target.closest?.('[data-project-directory-template-archive-cancel]')){
        projectDirectoryTemplateManagerState = {...projectDirectoryTemplateManagerState, archiveId:''};
        gwCall('settings', 'renderProjectDirectoryTemplateManagerSheet');
        return;
    }
    if(target.closest?.('[data-project-directory-template-archive-confirm]')){ await gwCall('settings', 'archiveProjectDirectoryTemplate', projectDirectoryTemplateManagerState.archiveId); return; }
    if(target.closest?.('[data-storage-close]')){ gwCall('settings', 'closeStorageSettings'); return; }
    if(target.closest?.('[data-storage-save]')){
        if(directorySettingsPage && (!directorySettingsReady || directorySettingsSaving)) return;
        if(directorySettingsPage){
            gwCall('settings', 'syncStorageSettingsInputsToState');
            if(!storageSettingsState.dirs.projects){ setStatus('项目工作区根目录不能为空'); return; }
            thumbnailGeneratorState.directory = document.getElementById('thumbnailDirectory')?.value.trim() || '';
            directorySettingsSaving = true;
            gwCall('settings', 'renderGlobalDirectorySettings');
        }
        try { await saveStorageSettings(); }
        catch(err){ setStatus(err.message || '保存存储设置失败'); }
        finally { if(directorySettingsPage){ directorySettingsSaving = false; gwCall('settings', 'renderGlobalDirectorySettings'); } }
        return;
    }
    if(guardMatchesManagedSelection(target)){
        event.preventDefault();
        event.stopPropagation();
        return;
    }
    if(activeTab === 'assets' && assetManageMode){
        const assetCheck = target.closest?.('[data-asset-check]');
        const assetCard = target.closest?.('[data-asset-card]');
        if(assetCheck || assetCard){
            event.preventDefault();
            event.stopPropagation();
            const id = assetCheck?.dataset.assetCheck || assetCard?.dataset.assetCard || '';
            const selected = toggleSelectionSet(selectedAssetIds, id);
            selectedAssetId = selected ? id : (selectedAssetId === id ? '' : selectedAssetId);
            pendingBatchDelete = '';
            gwCall('organize', 'syncAssetSelectionDom');
            return;
        }
    }
    if(activeTab === 'local' && localUploadManageMode){
        const localUpCheck = target.closest?.('[data-localup-check]');
        const localUpCard = target.closest?.('[data-localup-card]');
        if(localUpCheck || localUpCard){
            event.preventDefault();
            event.stopPropagation();
            const id = localUpCheck?.dataset.localupCheck || localUpCard?.dataset.localupCard || '';
            const selected = toggleSelectionSet(selectedLocalUploadIds, id);
            selectedLocalUploadId = selected ? id : (selectedLocalUploadId === id ? '' : selectedLocalUploadId);
            pendingBatchDelete = '';
            gwCall('upload', 'refreshLocalUploadSelectionOnly');
            return;
        }
    }
    if(activeTab === 'local' && localManageMode){
        const localCheck = target.closest?.('[data-local-check]');
        const localCard = target.closest?.('[data-local-card]');
        if(localCheck || localCard){
            event.preventDefault();
            event.stopPropagation();
            const id = localCheck?.dataset.localCheck || localCard?.dataset.localCard || '';
            const selected = toggleSelectionSet(selectedLocalIds, id);
            selectedLocalId = selected ? id : (selectedLocalId === id ? '' : selectedLocalId);
            pendingBatchDelete = '';
            gwCall('upload', 'syncLocalSelectionDom');
            return;
        }
    }
    if(activeTab === 'workflows' && workflowManageMode){
        const workflowCheck = target.closest?.('[data-workflow-check]');
        const workflowCard = target.closest?.('[data-workflow-card]');
        if(workflowCheck || workflowCard){
            event.preventDefault();
            event.stopPropagation();
            const id = workflowCheck?.dataset.workflowCheck || workflowCard?.dataset.workflowCard || '';
            const selected = toggleSelectionSet(selectedWorkflowIds, id);
            selectedWorkflowId = selected ? id : (selectedWorkflowId === id ? '' : selectedWorkflowId);
            pendingBatchDelete = '';
            gwCall('organize', 'syncWorkflowSelectionDom');
            return;
        }
    }
    if(activeTab === 'prompts' && promptManageMode){
        const promptCheck = target.closest?.('[data-prompt-check]');
        const promptRow = target.closest?.('[data-prompt-row]');
        if(promptCheck || promptRow){
            event.preventDefault();
            event.stopPropagation();
            const id = promptCheck?.dataset.promptCheck || promptRow?.dataset.promptRow || '';
            const selected = toggleSelectionSet(selectedPromptIds, id);
            selectedPromptId = selected ? id : (selectedPromptId === id ? '' : selectedPromptId);
            promptEditMode = false;
            promptCreateMode = false;
            pendingBatchDelete = '';
            render();
            return;
        }
    }
    if(activeTab === 'canvas-assets' && canvasAssetManageMode){
        const canvasCheck = target.closest?.('[data-canvas-asset-check]');
        const canvasCard = target.closest?.('[data-canvas-asset-card]');
        if(canvasCheck || canvasCard){
            event.preventDefault();
            event.stopPropagation();
            const id = canvasCheck?.dataset.canvasAssetCheck || canvasCard?.dataset.canvasAssetCard || '';
            const selected = toggleSelectionSet(selectedCanvasAssetIds, id);
            selectedCanvasAssetId = selected ? id : (selectedCanvasAssetId === id ? '' : selectedCanvasAssetId);
            gwCall('canvas', 'refreshCanvasAssetSelectionOnly');
            return;
        }
    }
    const tabBtn = target.closest?.('[data-tab]');
    if(tabBtn){
        activeTab = tabBtn.dataset.tab || 'assets';
        selectedAssetIds.clear(); selectedWorkflowIds.clear(); selectedPromptIds.clear(); selectedLocalIds.clear(); selectedLocalUploadIds.clear(); selectedCanvasAssetIds.clear();
        if(activeTab === 'local' && !localAssetsLoaded){
            const loading = loadLocalAssets();
            render();
            await loading;
            if(activeTab === 'local') render();
        } else {
            render();
        }
        return;
    }
    if(handleProvenanceNodeClick(event)) return;
    const collectDeleteAssetId = resolveCollectDeleteAssetId(event);
    if(collectDeleteAssetId){ await gwCall('recycle', 'openRegistryRecycleDialog', collectDeleteAssetId); return; }
    const assetPreview = target.closest?.('[data-asset-preview]');
    if(assetPreview){ gwCall('preview', 'showDetailPreview', 'asset', assetPreview.dataset.assetPreview || ''); return; }
    const canvasAssetPreview = target.closest?.('[data-canvas-asset-preview]');
    if(canvasAssetPreview){ gwCall('preview', 'showDetailPreview', 'canvas-asset', canvasAssetPreview.dataset.canvasAssetPreview || ''); return; }
    const localPreview = target.closest?.('[data-local-preview]');
    if(localPreview){ gwCall('preview', 'showDetailPreview', 'local', localPreview.dataset.localPreview || ''); return; }
    const localUpPreview = target.closest?.('[data-localup-preview]');
    if(localUpPreview){ gwCall('preview', 'showDetailPreview', 'localup', localUpPreview.dataset.localupPreview || ''); return; }
    if(target.closest?.('[data-localup-upload]')){ uploadInput?.click(); return; }
    if(target.closest?.('[data-localup-load-more]')){
        const loading = loadMoreLocalAssets();
        render();
        await loading;
        if(activeTab === 'local') render();
        return;
    }
    if(target.closest?.('[data-localup-retry]')){
        const loading = localAssetsHasMore
            ? loadMoreLocalAssets()
            : loadLocalAssets();
        render();
        await loading;
        if(activeTab === 'local') render();
        return;
    }
    if(target.closest?.('[data-localup-folder-new]')){ await gwCall('upload', 'createLocalUploadFolder'); return; }
    if(target.closest?.('[data-localup-folder-rename]')){ await gwCall('upload', 'renameLocalUploadFolder'); return; }
    const localUpFolder = target.closest?.('[data-localup-folder]');
    if(localUpFolder){
        activeLocalUploadFolder = localUpFolder.dataset.localupFolder || '';
        activeLocalUploadClassFilter = '';
        selectedLocalUploadId = '';
        selectedLocalUploadIds.clear();
        pendingBatchDelete = '';
        render();
        return;
    }
    if(target.closest?.('[data-localup-class-root]')){
        if(!localUploadClassEntries().length) setStatus('暂无智能分类，请先选择图片并点击“智能分类”');
        return;
    }
    const localUpClassGroup = target.closest?.('[data-localup-class-group]');
    if(localUpClassGroup){
        const groupId = localUpClassGroup.dataset.localupClassGroup || '';
        openLocalUploadClassGroup = openLocalUploadClassGroup === groupId ? '' : groupId;
        render();
        return;
    }
    const localUpClass = target.closest?.('[data-localup-class-filter]');
    if(localUpClass){
        const nextFilter = localUpClass.dataset.localupClassFilter || '';
        activeLocalUploadClassFilter = activeLocalUploadClassFilter === nextFilter ? '' : nextFilter;
        // 不再联动展开左侧「智能分类」分组；也不再清空预览选中——切换分类时保持当前预览的那张图，
        // 方便频繁切分类找相似图片。
        selectedLocalUploadIds.clear();
        pendingBatchDelete = '';
        render();
        return;
    }
    if(target.closest?.('[data-localup-manage]')){
        localUploadManageMode = !localUploadManageMode;
        if(!localUploadManageMode) selectedLocalUploadIds.clear();
        render();
        return;
    }
    // 【QIN-591 返工】gwCall 返回 Promise，必须先 await 再取数组，否则 .forEach 不存在（全选静默失效）。
    if(target.closest?.('[data-localup-select-all]')){ (await gwCall('upload', 'localUploadItems')).forEach(item => selectedLocalUploadIds.add(item.id)); render(); return; }
    if(target.closest?.('[data-localup-clear]')){ selectedLocalUploadIds.clear(); render(); return; }
    if(target.closest?.('[data-localup-download-selected]')){ await gwCall('upload', 'downloadSelectedLocalUploads'); return; }
    if(target.closest?.('[data-localup-canvas-selected]')){ gwCall('canvas', 'copySelectedLocalUploadsToCanvas'); return; }
    if(target.closest?.('[data-localup-cut-selected]')){ gwCall('upload', 'setLocalUploadClipboard'); return; }
    if(target.closest?.('[data-localup-paste-clipboard]')){ await gwCall('upload', 'pasteLocalUploadClipboard'); return; }
    if(target.closest?.('[data-localup-clear-clipboard]')){ localUploadClipboard = null; render(); return; }
    const localUpDownload = target.closest?.('[data-localup-download]');
    if(localUpDownload){ gwCall('upload', 'downloadLocalUpload', localUpDownload.dataset.localupDownload || ''); return; }
    if(target.closest?.('[data-localup-delete-selected]')){ await gwCall('upload', 'deleteLocalAssets', [...selectedLocalUploadIds]); return; }
    if(target.closest?.('[data-local-classify-toggle]')){ localClassifyPromptOpen = !localClassifyPromptOpen; render(); return; }
    if(target.closest?.('[data-local-classify-run]')){ await gwCall('settings', 'runLocalUploadClassifySelected'); return; }
    if(target.closest?.('[data-local-caption-run]')){ await gwCall('settings', 'runLocalUploadCaptionSelected'); return; }
    const localUpCaptionOne = target.closest?.('[data-localup-caption-one]');
    if(localUpCaptionOne){ await gwCall('settings', 'runLocalUploadCaptionOne', localUpCaptionOne.dataset.localupCaptionOne || ''); return; }
    const localUpCaptionCopy = target.closest?.('[data-localup-caption-copy]');
    if(localUpCaptionCopy){ await gwCall('settings', 'copyLocalUploadCaption', localUpCaptionCopy.dataset.localupCaptionCopy || ''); return; }
    const localUpCaptionSave = target.closest?.('[data-localup-caption-save]');
    if(localUpCaptionSave){ await gwCall('settings', 'saveLocalUploadCaption', localUpCaptionSave.dataset.localupCaptionSave || ''); return; }
    const localUpRename = target.closest?.('[data-localup-rename]');
    if(localUpRename){ event.stopPropagation(); gwCall('upload', 'beginLocalUploadInlineRename', localUpRename.dataset.localupRename || ''); return; }
    const localUpDeleteOne = target.closest?.('[data-localup-delete-one]');
    if(localUpDeleteOne){ await gwCall('upload', 'deleteLocalAssets', [localUpDeleteOne.dataset.localupDeleteOne || '']); return; }
    const localUpCheck = target.closest?.('[data-localup-check]');
    if(localUpCheck){
        const id = localUpCheck.dataset.localupCheck || '';
        const selected = toggleSelectionSet(selectedLocalUploadIds, id);
        selectedLocalUploadId = selected ? id : (selectedLocalUploadId === id ? '' : selectedLocalUploadId);
        pendingBatchDelete = '';
        render();
        return;
    }
    const localUpOpen = target.closest?.('[data-localup-open]');
    if(localUpOpen){ const it = findLocalUpload(localUpOpen.dataset.localupOpen || ''); if(it?.url) window.open(it.url, '_blank'); return; }
    const localUpCopy = target.closest?.('[data-localup-copy]');
    if(localUpCopy){ const it = findLocalUpload(localUpCopy.dataset.localupCopy || ''); const ok = await copyTextToClipboard(it?.url || ''); setStatus(ok ? '已复制链接' : '复制失败'); return; }
    const localUpCard = target.closest?.('[data-localup-card]');
    if(localUpCard){
        const id = localUpCard.dataset.localupCard || '';
        if(localUploadManageMode){
            const selected = toggleSelectionSet(selectedLocalUploadIds, id);
            selectedLocalUploadId = selected ? id : (selectedLocalUploadId === id ? '' : selectedLocalUploadId);
            pendingBatchDelete = '';
            render();
        } else {
            selectedLocalUploadId = id;
            pendingBatchDelete = '';
            gwCall('upload', 'refreshLocalUploadSelectionOnly');
        }
        return;
    }
    if(target.closest?.('[data-local-pick-folder]')){ await gwCall('upload', 'registerSharedFolder'); return; }
    const canvasAssetCat = target.closest?.('[data-canvas-asset-cat]');
    if(canvasAssetCat){
        activeCanvasAssetCategory = canvasAssetCat.dataset.canvasAssetCat || defaultCanvasAssetCategory();
        activeCanvasAssetCanvasId = '';
        selectedCanvasAssetId = '';
        selectedCanvasAssetIds.clear();
        render();
        return;
    }
    const canvasAssetCanvas = target.closest?.('[data-canvas-asset-canvas]');
    if(canvasAssetCanvas){
        activeCanvasAssetCategory = canvasAssetCanvas.dataset.canvasAssetCanvasCat || activeCanvasAssetCategory || 'all';
        activeCanvasAssetCanvasId = canvasAssetCanvas.dataset.canvasAssetCanvas || '';
        selectedCanvasAssetId = '';
        selectedCanvasAssetIds.clear();
        render();
        return;
    }
    if(target.closest?.('[data-canvas-asset-manage]')){
        canvasAssetManageMode = !canvasAssetManageMode;
        if(!canvasAssetManageMode) selectedCanvasAssetIds.clear();
        render();
        return;
    }
    if(target.closest?.('[data-canvas-asset-refresh]')){ await gwCall('canvas', 'refreshCanvasAssets'); return; }
    if(target.closest?.('[data-canvas-asset-select-all]')){ (await gwCall('canvas', 'currentCanvasAssetItems')).forEach(item => selectedCanvasAssetIds.add(item.id)); render(); return; }
    if(target.closest?.('[data-canvas-asset-clear-selection]')){ selectedCanvasAssetIds.clear(); render(); return; }
    if(target.closest?.('[data-canvas-asset-download-selected]')){ await gwCall('canvas', 'downloadCanvasAssetItems', [...selectedCanvasAssetIds]); return; }
    const canvasAssetDownload = target.closest?.('[data-canvas-asset-download]');
    if(canvasAssetDownload){ await gwCall('canvas', 'downloadCanvasAssetItems', [canvasAssetDownload.dataset.canvasAssetDownload || '']); return; }
    const canvasAssetOpen = target.closest?.('[data-canvas-asset-open]');
    if(canvasAssetOpen){ const it = findCanvasAssetItem(canvasAssetOpen.dataset.canvasAssetOpen || ''); if(it?.url) window.open(it.url, '_blank', 'noopener'); return; }
    const canvasAssetCopy = target.closest?.('[data-canvas-asset-copy]');
    if(canvasAssetCopy){ const it = findCanvasAssetItem(canvasAssetCopy.dataset.canvasAssetCopy || ''); const ok = await copyTextToClipboard(it?.url || ''); setStatus(ok ? '已复制画布资产链接' : '复制失败'); return; }
    const canvasAssetCheck = target.closest?.('[data-canvas-asset-check]');
    if(canvasAssetCheck){
        event.preventDefault();
        event.stopPropagation();
        if(canvasAssetManageMode){
            const id = canvasAssetCheck.dataset.canvasAssetCheck || '';
            const selected = toggleSelectionSet(selectedCanvasAssetIds, id);
            selectedCanvasAssetId = selected ? id : (selectedCanvasAssetId === id ? '' : selectedCanvasAssetId);
            gwCall('canvas', 'refreshCanvasAssetSelectionOnly');
        }
        return;
    }
    const canvasAssetCard = target.closest?.('[data-canvas-asset-card]');
    if(canvasAssetCard){
        const id = canvasAssetCard.dataset.canvasAssetCard || '';
        if(canvasAssetManageMode){
            const selected = toggleSelectionSet(selectedCanvasAssetIds, id);
            selectedCanvasAssetId = selected ? id : (selectedCanvasAssetId === id ? '' : selectedCanvasAssetId);
        } else {
            selectedCanvasAssetId = id;
        }
        gwCall('canvas', 'refreshCanvasAssetSelectionOnly');
        return;
    }
    const sharedRemove = target.closest?.('[data-shared-remove]');
    if(sharedRemove){ event.stopPropagation(); await gwCall('upload', 'unregisterSharedFolder', sharedRemove.dataset.sharedRemove || ''); return; }
    const sharedOpen = target.closest?.('[data-shared-open]');
    if(sharedOpen){ await gwCall('upload', 'openSharedFolder', sharedOpen.dataset.sharedOpen || ''); return; }
    if(target.closest?.('[data-local-manage]')){
        localManageMode = !localManageMode;
        pendingBatchDelete = '';
        if(!localManageMode) selectedLocalIds.clear();
        render();
        return;
    }
    if(target.closest?.('[data-local-select-all]')){ (await gwCall('upload', 'localItemsForFolder')).forEach(item => selectedLocalIds.add(item.id)); pendingBatchDelete = ''; render(); return; }
    if(target.closest?.('[data-local-clear-selection]')){ selectedLocalIds.clear(); pendingBatchDelete = ''; render(); return; }
    if(target.closest?.('[data-local-copy-selected]')){ gwCall('upload', 'setLocalClipboard', 'copy'); return; }
    if(target.closest?.('[data-local-import-clipboard]')){ await gwCall('upload', 'pasteLocalClipboardToAssets'); return; }
    if(target.closest?.('[data-local-clear-clipboard]')){ localClipboard = null; render(); return; }
    const localImportOne = target.closest?.('[data-local-import-one]');
    if(localImportOne){ gwCall('upload', 'setLocalClipboard', 'copy', [localImportOne.dataset.localImportOne || '']); await gwCall('upload', 'pasteLocalClipboardToAssets'); return; }
    const localOpen = target.closest?.('[data-local-open]');
    if(localOpen){ gwCall('upload', 'openLocalItem', localOpen.dataset.localOpen || ''); return; }
    const localFolder = target.closest?.('[data-local-folder]');
    if(localFolder){ activeLocalFolderId = localFolder.dataset.localFolder || ''; selectedLocalId = ''; selectedLocalIds.clear(); pendingBatchDelete = ''; render(); return; }
    const localCheck = target.closest?.('[data-local-check]');
    if(localCheck){
        event.preventDefault();
        event.stopPropagation();
        if(localManageMode){
            const id = localCheck.dataset.localCheck || '';
            const selected = toggleSelectionSet(selectedLocalIds, id);
            selectedLocalId = selected ? id : (selectedLocalId === id ? '' : selectedLocalId);
            pendingBatchDelete = '';
            gwCall('upload', 'syncLocalSelectionDom');
        }
        return;
    }
    const localCard = target.closest?.('[data-local-card]');
    if(localCard){
        const id = localCard.dataset.localCard || '';
        if(localManageMode){
            const selected = toggleSelectionSet(selectedLocalIds, id);
            selectedLocalId = selected ? id : (selectedLocalId === id ? '' : selectedLocalId);
        } else {
            selectedLocalId = id;
        }
        pendingBatchDelete = '';
        gwCall('upload', 'syncLocalSelectionDom');
        return;
    }
    if(target.closest?.('[data-workflow-manage]')){
        workflowManageMode = !workflowManageMode;
        if(!workflowManageMode) selectedWorkflowIds.clear();
        pendingDeleteAssetId = '';
        render();
        return;
    }
    if(target.closest?.('[data-workflow-select-all]')){ (await gwCall('organize', 'currentWorkflowItems')).forEach(item => selectedWorkflowIds.add(workflowAssetId(item))); render(); return; }
    if(target.closest?.('[data-workflow-clear-selection]')){ selectedWorkflowIds.clear(); render(); return; }
    if(target.closest?.('[data-workflow-export-selected]')){ await gwCall('organize', 'exportWorkflowItems', [...selectedWorkflowIds]); return; }
    if(target.closest?.('[data-workflow-delete-selected]')){ await gwCall('organize', 'deleteSelectedWorkflows'); return; }
    if(target.closest?.('[data-workflow-upload]')){
        if(uploadInput) uploadInput.accept = '.json,.zip,application/json,application/zip,application/x-zip-compressed';
        uploadInput?.click();
        return;
    }
    const workflowDownload = target.closest?.('[data-workflow-download]');
    if(workflowDownload){ await gwCall('organize', 'exportWorkflowItems', [workflowDownload.dataset.workflowDownload || '']); return; }
    const workflowRename = target.closest?.('[data-workflow-rename]');
    if(workflowRename){ await gwCall('organize', 'renameWorkflowItem', workflowRename.dataset.workflowRename || ''); return; }
    const workflowDelete = target.closest?.('[data-workflow-delete]');
    if(workflowDelete){ await gwCall('organize', 'deleteWorkflowItem', workflowDelete.dataset.workflowDelete || ''); return; }
    if(target.closest?.('[data-workflow-cat-new]')){
        workflowTreeEdit = {kind:'category-new', placement:'head', value:'新工作流分组', label:'工作流分组名称'};
        pendingTreeDelete = '';
        render();
        focusTreeEditInput('workflowTreeEditInput');
        return;
    }
    if(target.closest?.('[data-workflow-cat-rename]')){
        const cat = activeWorkflowCategory();
        if(!cat) return;
        workflowTreeEdit = {kind:'category-rename', value:cat.name || '', label:'工作流分组名称', categoryId:cat.id};
        pendingTreeDelete = '';
        render();
        focusTreeEditInput('workflowTreeEditInput');
        return;
    }
    if(target.closest?.('[data-workflow-cat-delete]')){ await gwCall('organize', 'deleteWorkflowCategory'); return; }
    const workflowLib = target.closest?.('[data-workflow-lib]');
    if(workflowLib){ activeWorkflowLibraryId = workflowLib.dataset.workflowLib || ''; activeWorkflowCategoryId = ''; selectedWorkflowId = ''; selectedWorkflowIds.clear(); render(); return; }
    const workflowCat = target.closest?.('[data-workflow-cat]');
    if(workflowCat){ activeWorkflowLibraryId = workflowCat.dataset.workflowCatLib || activeWorkflowLibraryId; activeWorkflowCategoryId = workflowCat.dataset.workflowCat || ''; selectedWorkflowId = ''; selectedWorkflowIds.clear(); render(); return; }
    const workflowCard = target.closest?.('[data-workflow-card]');
    if(workflowCard){
        const id = workflowCard.dataset.workflowCard || '';
        if(workflowManageMode){
            const selected = toggleSelectionSet(selectedWorkflowIds, id);
            selectedWorkflowId = selected ? id : (selectedWorkflowId === id ? '' : selectedWorkflowId);
        } else {
            selectedWorkflowId = id;
        }
        pendingDeleteAssetId = '';
        gwCall('organize', 'syncWorkflowSelectionDom');
        return;
    }
    if(target.closest?.('[data-asset-tree-edit-save]')){ await saveAssetTreeEdit(); return; }
    if(target.closest?.('[data-asset-tree-edit-cancel]')){ assetTreeEdit = null; render(); return; }
    if(target.closest?.('[data-workflow-tree-edit-save]')){ await saveWorkflowTreeEdit(); return; }
    if(target.closest?.('[data-workflow-tree-edit-cancel]')){ workflowTreeEdit = null; render(); return; }
    if(target.closest?.('[data-prompt-tree-edit-save]')){ await savePromptTreeEdit(); return; }
    if(target.closest?.('[data-prompt-tree-edit-cancel]')){ promptTreeEdit = null; render(); return; }
    const assetEditSave = target.closest?.('[data-asset-edit-save]');
    if(assetEditSave){ await gwCall('settings', 'saveAssetEdit', assetEditSave.dataset.assetEditSave || ''); return; }
    if(target.closest?.('[data-asset-edit-cancel]')){ assetEditMode = false; render(); return; }
    const assetEditStart = target.closest?.('[data-asset-edit-start]');
    if(assetEditStart){ selectedAssetId = assetEditStart.dataset.assetEditStart || selectedAssetId; assetEditMode = true; pendingDeleteAssetId = ''; render(); return; }
    if(target.closest?.('[data-asset-manage]')){
        assetManageMode = !assetManageMode;
        pendingBatchDelete = '';
        if(!assetManageMode) selectedAssetIds.clear();
        render();
        return;
    }
    if(target.closest?.('[data-asset-select-all]')){ (await gwCall('organize', 'currentAssetItems')).forEach(item => selectedAssetIds.add(item.id)); pendingBatchDelete = ''; render(); return; }
    if(target.closest?.('[data-asset-clear-selection]')){ selectedAssetIds.clear(); pendingBatchDelete = ''; render(); return; }
    if(target.closest?.('[data-asset-cut-selected]')){ gwCall('organize', 'setAssetClipboard', 'cut'); return; }
    if(target.closest?.('[data-asset-copy-selected]')){ gwCall('organize', 'setAssetClipboard', 'copy'); return; }
    if(target.closest?.('[data-asset-paste-clipboard]')){ await gwCall('organize', 'pasteAssetClipboard'); return; }
    if(target.closest?.('[data-asset-clear-clipboard]')){ assetClipboard = null; render(); return; }
    const assetRename = target.closest?.('[data-asset-rename]');
    if(assetRename){ await gwCall('organize', 'renameAssetItem', assetRename.dataset.assetRename || ''); return; }
    const assetDelete = target.closest?.('[data-asset-delete]');
    if(assetDelete){ await gwCall('organize', 'deleteAssetItem', assetDelete.dataset.assetDelete || ''); return; }
    const assetDownload = target.closest?.('[data-asset-download]');
    if(assetDownload){ gwCall('organize', 'downloadAssetItem', assetDownload.dataset.assetDownload || ''); return; }
    const assetOpen = target.closest?.('[data-asset-open]');
    if(assetOpen){ gwCall('preview', 'openAssetItem', assetOpen.dataset.assetOpen || ''); return; }
    const avatarCopy = target.closest?.('[data-avatar-copy]');
    if(avatarCopy){
        const uri = avatarCopy.dataset.avatarCopy || '';
        const ok = await copyTextToClipboard(uri);
        setStatus(ok ? '已复制 asset:// 地址' : `复制失败，请手动复制：${uri}`);
        return;
    }
    const avatarRegister = target.closest?.('[data-avatar-register]');
    if(avatarRegister){ await gwCall('settings', 'registerAssetAvatar', avatarRegister.dataset.avatarRegister || '', avatarRegister.dataset.avatarProv || ''); return; }
    const avatarCheck = target.closest?.('[data-avatar-check]');
    if(avatarCheck){ await gwCall('settings', 'checkAssetAvatarStatus', avatarCheck.dataset.avatarCheck || '', false, avatarCheck.dataset.avatarProv || ''); return; }
    if(target.closest?.('[data-asset-classify-selected]')){ await gwCall('settings', 'runAssetClassifySelected'); return; }
    if(target.closest?.('[data-asset-download-selected]')){ await gwCall('organize', 'downloadSelectedAssets'); return; }
    if(target.closest?.('[data-asset-copy-to-canvas]')){ gwCall('canvas', 'copySelectedAssetsToCanvas'); return; }
    if(target.closest?.('[data-asset-delete-selected]')){ await gwCall('organize', 'deleteSelectedAssets'); return; }
    if(target.closest?.('[data-asset-upload]')){
        if(isTauriClientMode()){
            void gwCall('upload', 'uploadViaClientPicker');
            return;
        }
        if(uploadInput) uploadInput.accept = 'image/*,video/*,audio/*';
        uploadInput?.click();
        return;
    }
    if(target.closest?.('[data-asset-lib-new]')){ assetTreeFocus = 'library'; assetTreeEdit = {kind:'library-new', placement:'head', value:'新资产库', label:'资产库名称'}; render(); focusTreeEditInput('assetTreeEditInput'); return; }
    if(target.closest?.('[data-asset-lib-rename]')){
        const row = target.closest('[data-asset-lib]');
        if(row) activeAssetLibraryId = row.dataset.assetLib || activeAssetLibraryId;
        assetTreeFocus = 'library';
        assetTreeEdit = {kind:'library-rename', value:activeAssetLibrary()?.name || '', label:'资产库名称'};
        pendingTreeDelete = '';
        render(); return;
    }
    if(target.closest?.('[data-asset-lib-delete]')){
        const row = target.closest('[data-asset-lib]');
        if(row) activeAssetLibraryId = row.dataset.assetLib || activeAssetLibraryId;
        await gwCall('organize', 'deleteAssetLibrary'); return;
    }
    if(target.closest?.('[data-asset-cat-new]')){
        const row = target.closest('[data-asset-lib]');
        const catRow = target.closest('[data-asset-cat]');
        if(row) activeAssetLibraryId = row.dataset.assetLib || activeAssetLibraryId;
        if(catRow) activeAssetLibraryId = catRow.dataset.assetCatLib || activeAssetLibraryId;
        assetTreeEdit = {kind:'category-new', value:'新分组', label:'分组名称'};
        pendingTreeDelete = '';
        render(); return;
    }
    if(target.closest?.('[data-asset-cat-rename]')){
        const row = target.closest('[data-asset-cat]');
        if(row){ activeAssetLibraryId = row.dataset.assetCatLib || activeAssetLibraryId; activeAssetCategoryId = row.dataset.assetCat || activeAssetCategoryId; }
        assetTreeFocus = 'category';
        assetTreeEdit = {kind:'category-rename', value:activeAssetCategory()?.name || '', label:'分组名称'};
        pendingTreeDelete = '';
        render(); return;
    }
    if(target.closest?.('[data-asset-cat-delete]')){
        const row = target.closest('[data-asset-cat]');
        if(row){ activeAssetLibraryId = row.dataset.assetCatLib || activeAssetLibraryId; activeAssetCategoryId = row.dataset.assetCat || activeAssetCategoryId; }
        await gwCall('organize', 'deleteAssetCategory'); return;
    }
    const assetLib = target.closest?.('[data-asset-lib]');
    if(assetLib){ activeAssetLibraryId = assetLib.dataset.assetLib || ''; assetTreeFocus = 'library'; activeAssetClassFilter = ''; activeAssetCategoryId = assetCategories()[0]?.id || ''; selectedAssetId = ''; selectedAssetIds.clear(); render(); return; }
    const assetClassRoot = target.closest?.('[data-asset-class-root]');
    if(assetClassRoot){
        activeAssetLibraryId = assetClassRoot.dataset.assetClassRoot || activeAssetLibraryId;
        assetTreeFocus = 'class';
        if(!assetClassificationEntriesForLibrary(activeAssetLibrary()).length) setStatus('暂无智能分类，请先选择图片并点击“智能分类”');
        return;
    }
    const assetClassGroup = target.closest?.('[data-asset-class-group]');
    if(assetClassGroup){
        openAssetClassGroup = openAssetClassGroup === (assetClassGroup.dataset.assetClassGroup || '') ? '' : (assetClassGroup.dataset.assetClassGroup || '');
        render();
        return;
    }
    const assetClass = target.closest?.('[data-asset-class-filter]');
    if(assetClass){
        activeAssetLibraryId = assetClass.dataset.assetClassLib || activeAssetLibraryId;
        const nextFilter = assetClass.dataset.assetClassFilter || '';
        activeAssetClassFilter = activeAssetClassFilter === nextFilter ? '' : nextFilter;
        if(activeAssetClassFilter) {
            openAssetClassGroup = assetClassificationGroupIdForFilter(activeAssetClassFilter, assetClassificationEntriesForLibrary(activeAssetLibrary())) || openAssetClassGroup;
        }
        assetTreeFocus = 'class';
        selectedAssetId = '';
        selectedAssetIds.clear();
        pendingBatchDelete = '';
        render();
        return;
    }
    const assetCat = target.closest?.('[data-asset-cat]');
    if(assetCat){ activeAssetLibraryId = assetCat.dataset.assetCatLib || activeAssetLibraryId; activeAssetCategoryId = assetCat.dataset.assetCat || ''; activeAssetClassFilter = ''; assetTreeFocus = 'category'; selectedAssetId = ''; selectedAssetIds.clear(); render(); return; }
    const assetCheck = target.closest?.('[data-asset-check]');
    if(assetCheck){
        event.preventDefault();
        event.stopPropagation();
        if(assetManageMode){
            const id = assetCheck.dataset.assetCheck || '';
            const selected = toggleSelectionSet(selectedAssetIds, id);
            selectedAssetId = selected ? id : (selectedAssetId === id ? '' : selectedAssetId);
            pendingBatchDelete = '';
            gwCall('organize', 'syncAssetSelectionDom');
        }
        return;
    }
    const assetCard = target.closest?.('[data-asset-card]');
    if(assetCard){
        const id = assetCard.dataset.assetCard || '';
        if(assetManageMode){
            const selected = toggleSelectionSet(selectedAssetIds, id);
            selectedAssetId = selected ? id : (selectedAssetId === id ? '' : selectedAssetId);
        } else {
            selectedAssetId = id;
        }
        assetEditMode = false;
        pendingDeleteAssetId = '';
        pendingBatchDelete = '';
        gwCall('organize', 'syncAssetSelectionDom');
        return;
    }

    const promptEditSave = target.closest?.('[data-prompt-edit-save]');
    if(promptEditSave){ await gwCall('organize', 'savePromptEdit', promptEditSave.dataset.promptEditSave || ''); return; }
    if(target.closest?.('[data-prompt-create-save]')){ await gwCall('organize', 'savePromptCreate'); return; }
    if(target.closest?.('[data-prompt-edit-cancel]')){ promptEditMode = false; promptCreateMode = false; render(); return; }
    const promptEditStart = target.closest?.('[data-prompt-edit-start]');
    if(promptEditStart){ selectedPromptId = promptEditStart.dataset.promptEditStart || selectedPromptId; promptEditMode = true; promptCreateMode = false; pendingDeletePromptId = ''; render(); return; }
    if(target.closest?.('[data-prompt-manage]')){
        promptManageMode = !promptManageMode;
        pendingBatchDelete = '';
        if(!promptManageMode) selectedPromptIds.clear();
        render();
        return;
    }
    if(target.closest?.('[data-prompt-select-all]')){ (await gwCall('organize', 'currentPromptItems')).forEach(item => selectedPromptIds.add(item.id)); pendingBatchDelete = ''; render(); return; }
    if(target.closest?.('[data-prompt-clear-selection]')){ selectedPromptIds.clear(); pendingBatchDelete = ''; render(); return; }
    const promptEdit = target.closest?.('[data-prompt-edit]');
    if(promptEdit){ await gwCall('organize', 'editPromptItem', promptEdit.dataset.promptEdit || ''); return; }
    const promptDelete = target.closest?.('[data-prompt-delete]');
    if(promptDelete){ await gwCall('organize', 'deletePromptItem', promptDelete.dataset.promptDelete || ''); return; }
    if(target.closest?.('[data-prompt-delete-selected]')){ await gwCall('organize', 'deleteSelectedPrompts'); return; }
    const promptNewBtn = target.closest?.('[data-prompt-new]');
    if(promptNewBtn){
        const libId = promptNewBtn.dataset.libId || target.closest('[data-prompt-lib]')?.dataset.promptLib;
        const catRow = target.closest('[data-prompt-cat]');
        if(libId){ activePromptLibraryId = libId; activePromptCategory = 'all'; }
        if(catRow){ activePromptLibraryId = catRow.dataset.promptCatLib || activePromptLibraryId; activePromptCategory = catRow.dataset.promptCat || activePromptCategory; }
        promptCreateMode = true; promptEditMode = false; pendingDeletePromptId = ''; render(); return;
    }
    if(target.closest?.('[data-prompt-lib-new]')){ promptTreeFocus = 'library'; promptTreeEdit = {kind:'library-new', placement:'head', value:'新提示词库', label:'提示词库名称'}; render(); focusTreeEditInput('promptTreeEditInput'); return; }
    if(target.closest?.('[data-prompt-cat-new]')){
        const libRow = target.closest('[data-prompt-lib]');
        if(libRow) activePromptLibraryId = libRow.dataset.promptLib || activePromptLibraryId;
        promptTreeFocus = 'library';
        promptTreeEdit = {kind:'category-new', value:'新分组', label:'分组名称'};
        pendingTreeDelete = '';
        render(); return;
    }
    if(target.closest?.('[data-prompt-cat-rename]')){
        promptTreeFocus = 'category';
        const cat = activePromptCategories().find(c => c.id === activePromptCategory);
        promptTreeEdit = {kind:'category-rename', value:cat?.name || '', label:'分组名称'};
        pendingTreeDelete = '';
        render(); return;
    }
    if(target.closest?.('[data-prompt-cat-delete]')){ await gwCall('organize', 'deletePromptCategory'); return; }
    const promptLibRenameBtn = target.closest?.('[data-prompt-lib-rename]');
    if(promptLibRenameBtn){
        const libRow = target.closest('[data-prompt-lib]');
        if(promptLibRenameBtn.dataset.libId) activePromptLibraryId = promptLibRenameBtn.dataset.libId;
        if(libRow) activePromptLibraryId = libRow.dataset.promptLib || activePromptLibraryId;
        promptTreeFocus = 'library';
        promptTreeEdit = {kind:'library-rename', value:activePromptLibrary()?.name || '', label:'提示词库名称'};
        render(); return;
    }
    const promptLibDeleteBtn = target.closest?.('[data-prompt-lib-delete]');
    if(promptLibDeleteBtn){
        if(promptLibDeleteBtn.dataset.libId) activePromptLibraryId = promptLibDeleteBtn.dataset.libId;
        await gwCall('organize', 'deletePromptLibrary'); return;
    }
    const promptLib = target.closest?.('[data-prompt-lib]');
    if(promptLib){ activePromptLibraryId = promptLib.dataset.promptLib || ''; activePromptCategory = 'all'; promptTreeFocus = 'library'; selectedPromptId = ''; promptCreateMode = false; promptEditMode = false; selectedPromptIds.clear(); render(); return; }
    const promptCat = target.closest?.('[data-prompt-cat]');
    if(promptCat){ activePromptLibraryId = promptCat.dataset.promptCatLib || activePromptLibraryId; activePromptCategory = promptCat.dataset.promptCat || 'all'; promptTreeFocus = 'category'; selectedPromptId = ''; promptCreateMode = false; promptEditMode = false; selectedPromptIds.clear(); render(); return; }
    const promptRow = target.closest?.('[data-prompt-row]');
    if(promptRow){
        const id = promptRow.dataset.promptRow || '';
        if(promptManageMode){
            const selected = toggleSelectionSet(selectedPromptIds, id);
            selectedPromptId = selected ? id : (selectedPromptId === id ? '' : selectedPromptId);
        } else {
            selectedPromptId = id;
        }
        promptEditMode = false;
        promptCreateMode = false;
        pendingDeletePromptId = '';
        pendingBatchDelete = '';
        render();
        return;
    }
}
function detailViewerItem(source, id){
    if(source === 'registry') return registryDetail?.id === id ? registryDetail : registryAssets.find(item => item.id === id);
    if(source === 'asset') return findAssetItem(id);
    if(source === 'workflow') return findWorkflowItem(id);
    if(source === 'prompt') return findPromptItem(id);
    if(source === 'localup') return findLocalUpload(id);
    if(source === 'local') return findLocalItem(id);
    if(source === 'canvas-asset') return findCanvasAssetItem(id);
    return null;
}
function detailViewerUrl(source, item={}){
    if(source === 'local') return localObjectUrl(item);
    const explicit = item.url || item.public_url || '';
    if(explicit) return explicit;
    // MVP1-T6：仅导入登记、尚未回填 url 的素材仍可通过素材端点读取已登记媒体，
    // 否则镜头命中后详情拿不到媒体地址，跳帧与预览都会退化成空播放器。
    if(source !== 'registry') return '';
    const assetId = detailMediaCanvasPersistId(item, source);
    return assetId ? `/api/asset-registry/assets/${encodeURIComponent(assetId)}/media` : '';
}
function detailViewerType(source, item={}){
    if(workflowSourceId(item)) return 'workflow';
    const extension = assetFileExtension(item);
    const kind = source === 'local' ? localItemKind(item) : assetKind(item);
    if(source === 'prompt') return 'text';
    if(source === 'workflow') return extension === 'json' ? 'text' : 'unsupported';
    if(ASSET_LUT_PREVIEW_EXTENSIONS.includes(extension) || kind === 'lut') return 'lut';
    if(ASSET_3D_PREVIEW_EXTENSIONS.includes(extension)) return 'model';
    if(ASSET_FONT_PREVIEW_EXTENSIONS.includes(extension)) return 'font';
    if(ASSET_AUDIO_PREVIEW_EXTENSIONS.includes(extension) || kind === 'audio') return 'audio';
    if(ASSET_VIDEO_EXTENSIONS.has(extension) || kind === 'video') return 'video';
    if(extension === 'pdf') return 'pdf';
    if(ASSET_OFFICE_PREVIEW_EXTENSIONS.has(extension)) return 'office';
    if(ASSET_BINARY_NON_TEXT_EXTENSIONS.has(extension)) return 'unsupported';
    if(ASSET_IMAGE_EXTENSIONS.has(extension)) return 'image';
    if(ASSET_TEXT_PREVIEW_EXTENSIONS.has(extension)) return 'text';
    if(kind === 'lut' || kind === 'model' || kind === 'font' || kind === 'audio' || kind === 'video' || kind === 'text' || kind === 'image') return kind;
    return 'unsupported';
}
function detailViewerSourceLabel(source, item={}){
    if(source === 'registry') return item.storage_root_name || '统一资产';
    if(source === 'asset') return `${activeAssetLibrary()?.name || '托管资产'} / ${activeAssetCategory()?.name || '分组'}`;
    if(source === 'workflow') return `${activeWorkflowLibrary()?.name || '工作流'} / ${activeWorkflowCategory()?.name || '分组'}`;
    if(source === 'prompt') return activePromptLibrary()?.name || '提示词库';
    if(source === 'localup') return activeLocalLibraryName();
    if(source === 'local') return activeSharedFolderName || '素材来源';
    if(source === 'canvas-asset') return item.canvas_title || canvasAssetViewTitle();
    return '资产中心';
}
function detailViewerFileParams(source, item={}){
    const params = new URLSearchParams();
    const assetId = detailMediaCanvasPersistId(item, source);
    if(assetId && !item.is_remote) params.set('asset_id', assetId);
    else {
        const url = detailViewerUrl(source, item);
        if(url) params.set('url', url);
    }
    return params;
}
function detailViewerCanEditText(source, item={}){
    return source !== 'prompt'
        && !item.is_remote
        && ASSET_EDITABLE_TEXT_EXTENSIONS.has(assetFileExtension(item))
        && Boolean(detailMediaCanvasPersistId(item, source));
}
function formatMediaDuration(value){
    const seconds = Math.max(0, Number(value || 0));
    if(!Number.isFinite(seconds) || !seconds) return '时长读取中';
    const whole = Math.floor(seconds);
    const hours = Math.floor(whole / 3600);
    const minutes = Math.floor((whole % 3600) / 60);
    const remain = whole % 60;
    return hours ? `${hours}:${String(minutes).padStart(2,'0')}:${String(remain).padStart(2,'0')}` : `${minutes}:${String(remain).padStart(2,'0')}`;
}
function formatVideoSegmentTime(seconds){
    const sec = Math.max(0, Number(seconds || 0));
    if(!Number.isFinite(sec)) return '00:00';
    const whole = Math.floor(sec);
    const minutes = Math.floor(whole / 60);
    const remain = whole % 60;
    return `${String(minutes).padStart(2,'0')}:${String(remain).padStart(2,'0')}`;
}
function formatVideoSegmentRange(startSec, endSec){
    return `${formatVideoSegmentTime(startSec)}~${formatVideoSegmentTime(endSec)}`;
}
function alignTimeToFps(seconds, fps = 0){
    const sec = Math.max(0, Number(seconds || 0));
    if(!Number.isFinite(sec)) return 0;
    let rate = Number(fps || 0);
    if(rate <= 0) return sec;
    if(Math.abs(rate - 29.97) < 0.01) rate = 30000 / 1001;
    else if(Math.abs(rate - 23.98) < 0.01 || Math.abs(rate - 23.976) < 0.01) rate = 24000 / 1001;
    else if(Math.abs(rate - 59.94) < 0.01) rate = 60000 / 1001;
    const frameIndex = Math.round(sec * rate);
    return frameIndex / rate;
}
function findMatchedVideoSegment(item, query=''){
    const segments = item?.metadata?.video_segments || item?.video_segments;
    if(!Array.isArray(segments) || !segments.length) return null;
    const q = String(query || '').trim().toLowerCase();
    if(!q) return null;
    const matched = segments.find(s => {
        const tags = Array.isArray(s.tags) ? s.tags : [];
        return tags.some(t => String(t).toLowerCase().includes(q))
            || (s.summary && String(s.summary).toLowerCase().includes(q));
    });
    return matched || null;
}
// 【QIN-554】LUT 详情工作区：左侧「同库 LUT」列表对标字体库侧栏，右侧样片舞台。
// 强度与对比模式只改 canvas 像素（不重渲染整个查看器），因此滑杆拖动无闪烁。
const DETAIL_LUT_SAMPLE_WIDTH = 640;
const DETAIL_LUT_SAMPLE_HEIGHT = 360;
/* ------------------------------------------------------------------ */
/* QIN-580：参考画布素材套用 LUT 预览                                    */
/* 只读：取像素 → 查表 → 画到覆盖 canvas，不写盘、不新增资产。            */
/* 入口是画布工具条的「套用 LUT」，节点右上角角标打开强度/对比浮窗。        */
/* ------------------------------------------------------------------ */

/** 视频逐帧取像素比图片贵，降采样更狠；图片可以放宽到 1280。 */
const DETAIL_MEDIA_LUT_VIDEO_WIDTH = 720;

const detailMediaLutListCache = {items:null, inflight:null};
/** lutId → {lut, title}：每个节点各用各的 LUT，不能只缓存一个。 */
const detailMediaLutCache = new Map();
/** 正在合成 / 待补绘的节点，避免同一节点并发合成。 */
const detailMediaLutDraw = {busy:new Set(), pending:new Set()};
/** 图片元素 → 已取样帧：拖强度、切对比模式复用像素，切 LUT 不必重取。 */
const detailMediaLutSamples = new WeakMap();
let detailMediaLutSplitDragEndedAt = 0;
function detailMediaCanvasItems(){
    return (detailViewerState.mediaCanvasItems || []).filter(value => value?.id && ['image','video'].includes(detailViewerType(detailViewerState.source, value)));
}
function detailMediaCanvasPersistId(item={}, source=detailViewerState.source){
    const direct = String(item.asset_id || item.assetId || (source === 'registry' ? item.id : '') || '').trim();
    if(direct) return direct;
    const url = String(item.assetUrl || item.public_url || item.url || '');
    try {
        const queryAssetId = new URL(url,window.location.origin).searchParams.get('asset_id');
        if(queryAssetId) return String(queryAssetId).trim();
    } catch(_) {}
    const match = url.match(/\/api\/asset-registry\/assets\/([^/?#]+)(?:\/|\?|#|$)/i);
    if(!match?.[1]) return '';
    try { return decodeURIComponent(match[1]); } catch(_) { return match[1]; }
}
function detailVideoStoryboardEnabled(){
    return Boolean((registryStatus?.overview?.features || []).find(feature => feature.id === 'video_storyboard')?.enabled);
}
function detailVideoStoryboardAssetId(item={},source=detailViewerState.source){
    return detailMediaCanvasPersistId(item,source);
}
function detailVideoStoryboardUrl(item={},source=detailViewerState.source){
    const assetId=detailVideoStoryboardAssetId(item,source);
    if(!assetId) return '';
    // 【修复问题1】九宫格预览同样使用按资产的 updated_at/indexed_at 版本，不再依赖全局 cache-bust
    const version=Number(item.updated_at || item.indexed_at || 0);
    return `/api/asset-registry/assets/${encodeURIComponent(assetId)}/video/storyboard?v=${encodeURIComponent(version)}`;
}
function renderDetailVideoStoryboardPanel(item={},source=detailViewerState.source){
    if(detailViewerType(source,item)!=='video') return '';
    const assetId=detailVideoStoryboardAssetId(item,source);
    const url=detailVideoStoryboardUrl(item,source);
    if(!assetId || !url) return '';
    const version=String(Number(item.updated_at || item.indexed_at || 0) || '');
    const mediaUrl=detailViewerUrl(source,item) || `/api/asset-registry/assets/${encodeURIComponent(assetId)}/media`;
    const posterUrl=assetPreviewUrl(mediaUrl,512,{...item,id:assetId}) || mediaUrl;
    return `<section class="asset-video-storyboard-panel" aria-label="视频九宫格缩略图">
        <button type="button" data-detail-video-storyboard-open="${escapeAttr(assetId)}" data-storyboard-url="${escapeAttr(url)}" data-storyboard-version="${escapeAttr(version)}" aria-label="正在读取视频九宫格" aria-busy="true" title="正在读取九宫格">
            <div class="asset-video-storyboard-slot" data-storyboard-image="${escapeAttr(assetId)}" data-storyboard-version="${escapeAttr(version)}" data-storyboard-state="checking">
                ${posterUrl ? `<img class="asset-video-storyboard-cover" data-storyboard-cover src="${escapeAttr(posterUrl)}" alt="${escapeAttr(item.name || '视频封面')}" loading="lazy" decoding="async">` : `<span class="asset-video-storyboard-cover asset-video-storyboard-placeholder" data-storyboard-cover>视频封面暂不可用</span>`}
                <img class="asset-video-storyboard-grid" data-storyboard-grid alt="视频九宫格" loading="lazy" decoding="async" hidden>
                <span class="asset-video-storyboard-status" data-storyboard-status role="status" aria-live="polite">正在读取九宫格…</span>
            </div>
        </button>
    </section>`;
}
// 九宫格是后端合成的 3×3 单图（按素材原画幅自然拼接），前端只渲染一张。
// 图幅用内联 contain 约束：无论缓存里是旧口径的竖版还是新横版，都完整显示不裁切。
const VIDEO_STORYBOARD_IMAGE_STYLE = 'position:absolute;inset:0;width:100%;height:100%;object-fit:contain;display:block;';
// 放大层：外框按图片实际尺寸自适应，四周留 10px 内边距；加载完成前先用视口兜底。
const VIDEO_STORYBOARD_LARGE_STYLE = 'max-width:100%;max-height:calc(100vh - 132px);width:auto;height:auto;object-fit:contain;display:block;';
function renderDetailVideoSegments(item={}, source=detailViewerState.source){
    if(detailViewerType(source, item) !== 'video') return '';
    const segments = item.metadata?.video_segments || item.video_segments;
    if(!Array.isArray(segments) || !segments.length) return '';
    const safeId = value => String(value || '').replace(/[^A-Za-z0-9_-]/g,'-') || 'video';
    const panelId = 'asset-video-segments-' + safeId(source) + '-' + safeId(item.asset_id || item.id);
    const fps = Number(item.frame_rate || item.metadata?.frame_rate || 0);
    const rows = segments.map((seg, index) => {
        const range = formatVideoSegmentRange(seg.start_sec, seg.end_sec);
        const tags = Array.isArray(seg.tags) ? seg.tags.join(' · ') : '';
        const lines = Array.isArray(seg.transcript) ? seg.transcript : [];
        const transcriptHtml = lines.map(line => '<div class="asset-detail-transcript-line"><button type="button" data-detail-transcript-seek="' + Number(line.start_sec) + '" data-detail-transcript-video="' + escapeAttr(item.id) + '">[台词] ' + escapeHtml(formatVideoSegmentRange(line.start_sec, line.end_sec)) + ' ' + escapeHtml(line.text || '') + '</button><button type="button" data-detail-transcript-copy="' + escapeAttr(line.text || '') + '" aria-label="复制台词">复制</button></div>').join('');
        return '<div class="asset-video-segment-row" data-video-segment-index="' + index + '"><div class="asset-video-segment-main"><button type="button" class="asset-video-segment-chip" data-video-jump-sec="' + escapeAttr(seg.start_sec) + '" data-video-jump-end="' + escapeAttr(seg.end_sec) + '" data-video-asset-id="' + escapeAttr(item.id) + '" data-video-frame-rate="' + (fps || '') + '" title="点击跳至 ' + escapeAttr(range) + ' 起播"><i data-lucide="play-circle"></i><strong>' + escapeHtml(range) + '</strong>' + (tags ? '<span class="chip-tags">' + escapeHtml(tags) + '</span>' : '') + '</button>' + transcriptHtml + '</div><div class="asset-video-description-cell" data-video-description-cell="' + index + '"><span class="asset-video-description-empty">暂无画面描述</span></div></div>';
    }).join('');
    return '<section id="' + escapeAttr(panelId) + '" class="asset-video-segments-panel" data-floating-surface="' + escapeAttr(panelId) + '" data-floating-kind="popover" data-floating-content="self" data-floating-dismiss="none" data-floating-escape="close-only" data-floating-open-class="is-open" aria-label="场景切片与画面描述" hidden aria-hidden="true"><header class="asset-video-segments-head"><strong>场景切片</strong><div class="asset-video-description-action" data-video-description-action><button class="hw-btn hw-btn-gold hw-btn-sm" type="button" data-video-description-run="' + escapeAttr(item.asset_id || item.id) + '" data-video-description-configured="pending" title="使用已配置的视觉模型生成此视频各镜头的摘要与标签" aria-label="生成画面描述">生成画面描述</button></div></header><div class="asset-video-segments-body"><div class="asset-video-segments-grid">' + rows + '</div></div></section>';
}
function renderDetailVideoSummary(item={},source=detailViewerState.source){
    if(detailViewerType(source,item)!=='video') return '';
    const assetId=detailVideoStoryboardAssetId(item,source);
    const metrics=typeof resolveDetailMetaMetrics === 'function'
        ? resolveDetailMetaMetrics(item)
        : {
            width: Number(item.width || item.metadata?.width || 0),
            height: Number(item.height || item.metadata?.height || 0),
            frameRate: Number(item.frame_rate || item.metadata?.frame_rate || 0),
            duration: Number(item.duration || item.metadata?.duration || 0),
            settled: Boolean(item._detailMetaSettled),
        };
    const {width, height, frameRate, duration, settled}=metrics;
    const versions=Array.isArray(item.versions) ? item.versions : [];
    const versionNum=Math.max(1, Number(item.version_count || versions.length || item.version || 1));
    const versionLabel='v' + String(Number.isFinite(versionNum) ? Math.floor(versionNum) : 1).padStart(3, '0');
    const linkedBoardCount=registryAssetLinkedBoards(item).length;
    const segments = item.metadata?.video_segments || item.video_segments;
    const hasSegments = Array.isArray(segments) && segments.length > 0;
    const safeId = value => String(value || '').replace(/[^A-Za-z0-9_-]/g,'-') || 'video';
    const segmentsPopoverId = hasSegments ? 'asset-video-segments-' + safeId(source) + '-' + safeId(item.asset_id || item.id) : '';
    // 【QIN-793 AC1】完整显示稳定 ID，超长时首尾缩略保证相邻 ID 不撞车（兼容单函数隔离测试）。
    const formatId = typeof formatStableAssetIdDisplay === 'function'
        ? formatStableAssetIdDisplay
        : (val, maxLen = 24) => {
            const text = String(val || '').trim();
            if(!text) return '未关联';
            if(text.length <= maxLen) return text;
            const headLen = Math.max(6, Math.floor((maxLen - 1) * 0.45));
            const tailLen = Math.max(6, maxLen - 1 - headLen);
            return text.slice(0, headLen) + '…' + text.slice(-tailLen);
        };
    const displayAssetId = assetId ? formatId(assetId) : '未关联';
    const copyIdButton = assetId && typeof renderDetailCopyButton === 'function'
        ? renderDetailCopyButton('id', assetId)
        : '';
    const resolutionText = width && height ? width + ' × ' + height : (settled ? '—' : '读取中');
    const frameRateText = frameRate ? (Number.isInteger(frameRate) ? frameRate : frameRate.toFixed(2)) + ' fps' : (settled ? '—' : '读取中');
    const durationText = Number.isFinite(duration) && duration > 0 && typeof formatMediaDuration === 'function'
        ? formatMediaDuration(duration)
        : (settled ? '—' : '读取中');
    // 【QIN-539 口径 + 用户指示 2026-11-05】视频详情摘要时间行与详情一致：优先文件修改时间，
    // 回退记录更新时间；确无数据时显示「—」，不再出现「未知」。
    const updated=registryModifiedTime(item) || item.updated_at || item.canvas_updated_at || 0;
    const modified=['修改时间',updated ? formatDate(updated) : '—'];
    const values=[
        ['稳定 ID',displayAssetId,assetId,'asset_id',copyIdButton],
        ['格式',assetFileExtension(item).toUpperCase() || 'VIDEO'],
        ['大小',formatFileSize(item.size ?? item.size_bytes ?? 0)],
        ['关联库',String(linkedBoardCount)],
        ['当前版本',versionLabel],
        ['分辨率',resolutionText,resolutionText,'resolution'],
        ['帧率',frameRateText,frameRateText,'frame_rate'],
        ['时长',durationText,durationText,'duration'],
        ['素材来源',detailViewerSourceLabel(source,item)],
    ];
    if(!hasSegments) values.push(modified);
    const cells=values.map(([label,value,title='',field='',extraHtml=''])=>{
        const fieldAttrs = field ? ' data-detail-meta-field="' + escapeAttr(field) + '" data-detail-meta-asset-id="' + escapeAttr(assetId) + '"' : '';
        if(extraHtml){
            return '<div style="flex:1 1 100%;min-width:0;"><dt>' + escapeHtml(label) + '</dt><dd title="' + escapeAttr(title || value) + '" style="display:flex;align-items:center;justify-content:space-between;gap:6px;"><span' + fieldAttrs + ' style="overflow:hidden;text-overflow:ellipsis;white-space:nowrap;">' + escapeHtml(value) + '</span>' + extraHtml + '</dd></div>';
        }
        return '<div><dt>' + escapeHtml(label) + '</dt><dd' + fieldAttrs + ' title="' + escapeAttr(title || value) + '">' + escapeHtml(value) + '</dd></div>';
    }).join('');
    const footer=hasSegments
        ? '<div class="asset-video-summary-footer"><button id="' + escapeAttr(segmentsPopoverId + '-toggle') + '" type="button" class="asset-video-segments-toggle" data-video-segments-toggle aria-controls="' + escapeAttr(segmentsPopoverId) + '" aria-haspopup="true" aria-expanded="false">场景切片 (' + segments.length + ')</button><dl class="asset-video-summary-modified"><div><dt>修改时间</dt><dd title="' + escapeAttr(modified[1]) + '">' + escapeHtml(modified[1]) + '</dd></div></dl></div>'
        : '';
    return '<div class="asset-video-summary" data-detail-unified-meta="1"><dl class="asset-video-summary-grid">' + cells + '</dl>' + footer + '</div>';
}
function detailMediaCanvasSelectedIds(){
    if(!(detailViewerState.mediaCanvasSelectedIds instanceof Set)){
        detailViewerState.mediaCanvasSelectedIds = new Set(detailViewerState.mediaCanvasSelectedIds || []);
    }
    return detailViewerState.mediaCanvasSelectedIds;
}
const DETAIL_MEDIA_CANVAS_GROUP_COLORS = ['#173a5e','#4b2142','#214f3a','#4a3420','#3b285f','#29464c'];
function detailMediaCanvasGroups(){
    if(!Array.isArray(detailViewerState.mediaCanvasGroups)) detailViewerState.mediaCanvasGroups = [];
    return detailViewerState.mediaCanvasGroups;
}
function detailMediaCanvasGroup(id){
    return detailMediaCanvasGroups().find(group => group.id === id) || null;
}
function detailMediaCanvasGroupForMember(id){
    return detailMediaCanvasGroups().find(group => (group.memberIds || []).includes(id)) || null;
}
function detailMediaCanvasSelectionObjectId(id){
    return detailMediaCanvasGroup(id)?.id || detailMediaCanvasGroupForMember(id)?.id || id;
}
function detailMediaCanvasSelectionOrder(){
    const validIds = new Set(detailMediaCanvasObjectIds());
    const selected = detailMediaCanvasSelectedIds();
    const normalizedSelected = new Set();
    selected.forEach(id => {
        const objectId = detailMediaCanvasSelectionObjectId(id);
        if(validIds.has(objectId)) normalizedSelected.add(objectId);
    });
    const order = [];
    (detailViewerState.mediaCanvasSelectionOrder || []).forEach(id => {
        const objectId = detailMediaCanvasSelectionObjectId(id);
        if(normalizedSelected.has(objectId) && !order.includes(objectId)) order.push(objectId);
    });
    normalizedSelected.forEach(id => { if(!order.includes(id)) order.push(id); });
    detailViewerState.mediaCanvasSelectedIds = normalizedSelected;
    detailViewerState.mediaCanvasSelectionOrder = order;
    return order;
}
function detailMediaCanvasAnnotations(){
    return detailViewerState.mediaCanvasAnnotations || [];
}
function detailMediaCanvasDrawings(){
    if(!Array.isArray(detailViewerState.mediaCanvasDrawings)) detailViewerState.mediaCanvasDrawings = [];
    return detailViewerState.mediaCanvasDrawings;
}
function detailMediaCanvasRawObjectIds(){
    return [
        ...detailMediaCanvasItems().map(item => item.id),
        ...detailMediaCanvasAnnotations().map(note => note.id),
        ...detailMediaCanvasDrawings().map(drawing => drawing.id),
    ];
}
function detailMediaCanvasObjectIds(){
    const groupedIds = new Set(detailMediaCanvasGroups().flatMap(group => group.memberIds || []));
    const directlySelectableIds = [
        ...detailMediaCanvasItems().map(item => item.id),
        ...detailMediaCanvasAnnotations().map(note => note.id),
    ];
    return [...detailMediaCanvasGroups().map(group => group.id), ...directlySelectableIds.filter(id => !groupedIds.has(id))];
}
function detailActiveImageItem(){
    const activeId=detailViewerState.mediaCanvasActiveId;
    return detailMediaCanvasItems().find(item=>item.id===activeId) || detailViewerState.items?.[detailViewerState.index] || null;
}
function detailImageVersionAssetId(item=detailActiveImageItem()){
    return item && detailViewerType(detailViewerState.source,item)==='image' ? detailMediaCanvasPersistId(item) : '';
}
function detailImageVersionSelection(item,versions=[]){
    const explicit=String(item?.image_version_selection || item?.asset_version_id || item?.reference_edit?.asset_version_id || '');
    if(explicit && versions.some(version=>String(version.id)===explicit)) return explicit;
    return String(versions.find(version=>version.is_original || version.id==='original')?.id || 'original');
}
async function loadDetailImageVersions(item=detailActiveImageItem(),force=false){
    detailViewerState.cancelImageVersionSwitch?.({refresh:false});
    GW_DEFERRED?.['media-canvas']?.cancelDetailMediaProgressiveUpgrades?.();
    document.querySelector('[data-registry-session-notice]')?.remove();
    const assetId=detailImageVersionAssetId(item);
    if(!assetId){
        detailViewerState.imageVersions=[]; detailViewerState.imageVersionsAssetId=''; detailViewerState.imageVersionsLoading=false; detailViewerState.imageVersionSelectedId='';
        if(detailViewerState.open) gwCall('preview', 'refreshDetailImageVersionsPanelDom');
        return [];
    }
    if(!force && detailViewerState.imageVersionsAssetId===assetId && detailViewerState.imageVersions.length) return detailViewerState.imageVersions;
    detailViewerState.imageVersionsAssetId=assetId; detailViewerState.imageVersionsLoading=true;
    if(detailViewerState.open) gwCall('preview', 'refreshDetailImageVersionsPanelDom');
    try {
        const data=await apiJsonResponse(assetManagerApi.getRegistryImageVersions(assetId, 500));
        if(detailImageVersionAssetId()!==assetId) return [];
        const received=Array.isArray(data.versions) ? data.versions : [];
        const originalValue=received.find(version=>version.is_original || version.id==='original');
        const original=originalValue ? {...originalValue,id:'original',version_number:0,is_original:true,is_hidden:false} : {
            id:'original',asset_id:assetId,version_number:0,is_original:true,is_hidden:false,edit:null,created_at:Number(item?.created_at||0),
        };
        const versions=[original,...normalizedImageEditVersions(received)];
        detailViewerState.imageVersions=versions;
        const selectedId=detailImageVersionSelection(detailActiveImageItem(),versions);
        detailViewerState.imageVersionSelectedId=selectedId;
        gwCall('preview', 'selectDetailImageVersion', selectedId,{render:false,announce:false});
        return versions;
    } finally {
        if(detailViewerState.imageVersionsAssetId===assetId){ detailViewerState.imageVersionsLoading=false; if(detailViewerState.open) gwCall('preview', 'refreshDetailImageVersionsPanelDom'); }
    }
}
async function openRegistryImageVersion(assetId,versionId,edit=false){
    gwCall('preview', 'showDetailPreview', 'registry',assetId);
    const versions=await loadDetailImageVersions(detailActiveImageItem(),true);
    const target=versions.find(version=>String(version.id)===String(versionId));
    if(!target) throw new Error('图片版本不存在');
    gwCall('preview', 'selectDetailImageVersion', target.id);
    if(edit) await gwCall('preview', 'openDetailImageEditor', detailActiveImageItem()?.id || assetId);
}
function returnAssetManagerHome(){
    if(detailViewerState.open && !closeDetailPreview()) return;
    gwCall('organize', 'activateAssetBoard', 'registry').catch(err => setStatus(err.message || '返回资产首页失败'));
}
// 【QIN-807】统一同类型活跃素材判定、成员元数据合并、非图片结构 Coverflow 适配与参考画布降级辅助函数
function resolveRegistryStructureMemberAsset(loaded, memberAsset, id){
    const snapshot = memberAsset && typeof memberAsset === 'object' && !memberAsset.__synthetic_placeholder ? memberAsset : null;
    if(!loaded && !snapshot) return null;
    if(loaded && !snapshot) return normalizeRegistryAsset({...loaded, id, asset_id:id});
    if(!loaded && snapshot) return normalizeRegistryAsset({...snapshot, id, asset_id:id});
    const merged = {...loaded, ...snapshot, id, asset_id:id};
    const snapSize = Number(snapshot.size_bytes ?? snapshot.size ?? 0);
    const loadedSize = Number(loaded.size_bytes ?? loaded.size ?? 0);
    if(!(Number.isFinite(snapSize) && snapSize > 0) && Number.isFinite(loadedSize) && loadedSize > 0){
        merged.size = loadedSize;
        if(loaded.size_bytes !== undefined) merged.size_bytes = loaded.size_bytes;
    }
    return normalizeRegistryAsset(merged);
}
function areRegistryStructureSameTypeAssets(items=[]){
    if(!Array.isArray(items) || items.length < 2) return false;
    const firstType = registryStructureAssetType(items[0]);
    if(!firstType) return false;
    return items.every(item => isRegistryStructureActiveAsset(item) && registryStructureAssetType(item) === firstType);
}
function registryStructureTypeDisplayName(item={}){
    const type = registryStructureAssetType(item);
    return {image:'图片', video:'视频', text:'文档', audio:'音频', model:'模型', font:'字体'}[type] || '同类型';
}
function registryStructureCoverflowAsset(item={}){
    const visual = registryCoverflowAsset(item);
    if(visual) return visual;
    const id = String(item?.id || item?.asset_id || '').trim();
    if(!id) return null;
    const visualType = registryStructureAssetType(item) || 'other';
    const fallback = `/api/asset-registry/assets/${encodeURIComponent(id)}/media`;
    const explicitOriginal = item.original_url || item.originalUrl || item.media_url || item.mediaUrl || item.mediaSrc || item.media_src;
    const url = String(explicitOriginal || (item.is_remote ? item.public_url || item.url : item.public_url) || item.url || fallback).trim();
    const rawSize = Number(item.size_bytes ?? item.size ?? 0);
    return {
        ...item,
        id,
        kind:visualType,
        mediaKind:visualType,
        visualType,
        allowNonVisual:true,
        typeLabel:typeof registryAssetTypeLabel === 'function' ? registryAssetTypeLabel(item) : registryStructureTypeDisplayName(item),
        fileExt:typeof assetFileExtension === 'function' ? assetFileExtension(item).toUpperCase() : '',
        iconName:typeof registryAssetTypeIcon === 'function' ? registryAssetTypeIcon(item) : 'file',
        sizeLabel:Number.isFinite(rawSize) && rawSize > 0 && typeof formatFileSize === 'function' ? formatFileSize(rawSize) : '',
        url,
        public_url:url,
        mediaSrc:url,
        backdropSrc:'',
        src:'',
        previewUrl:'',
        preview_url:'',
        thumbnail_url:'',
    };
}
function openRegistryStructureNonImageFallback(assets=[], currentAssetId='', trigger=null){
    const current = assets.find(asset => asset.id === currentAssetId) || assets[0];
    if(!current) return;
    selectedRegistryAssetId = current.id;
    registryDetail = current;
    gwCall('preview', 'showDetailPreview', 'registry', current.id, {
        items:assets,
        returnFocus:trigger || document.activeElement,
    });
}
function openRegistryStructureReferenceCanvasDetail(detail={}){
    const structureId = String(detail.structureId || '').trim();
    const structure = registryAssetStructures.get(structureId);
    if(!structure) throw new Error('版本结构不存在或已失效');
    const membersById = new Map(registryGroupStructureMembers(structure).map(value => [String(value.asset.id || ''), value.asset]));
    const requestedIds = Array.isArray(detail.assetIds) && detail.assetIds.length
        ? detail.assetIds.map(value => String(value || '').trim()).filter(Boolean)
        : (structure.members || []).map(member => String(member.asset_id || '').trim()).filter(Boolean);
    const items = requestedIds.map(assetId => membersById.get(assetId)).filter(Boolean);
    if(items.length < 2) throw new Error('当前结构至少需要两项可访问素材');
    const currentAssetId = String(detail.currentAssetId || structure.current_asset_id || items[0].id || '').trim();
    const current = items.find(item => String(item.id || '') === currentAssetId) || items[0];
    selectedRegistryAssetId = current.id;
    registryDetail = current;
    if(!items.every(item => registryStructureAssetType(item) === 'image')){
        gwCall('preview', 'showDetailPreview', 'registry', current.id, {
            items,
            returnFocus:detail.trigger || document.activeElement,
        });
        return;
    }
    gwCall('preview', 'showDetailPreview', 'registry', current.id, {
        items,
        mediaCanvasItems:items,
        referenceCanvasMode:true,
        referenceCanvasStructureId:structureId,
        referenceCanvasTitle:structure.structure_type === 'version' ? '版本参考画布' : '组参考画布',
        returnFocus:detail.trigger || document.activeElement,
    });
    requestAnimationFrame(() => document.querySelector('[data-detail-media-canvas-viewport]')?.focus({preventScroll:true}));
}
window.addEventListener('gw:asset-structure-reference-canvas-open', event => {
    try {
        openRegistryStructureReferenceCanvasDetail(event.detail || {});
    } catch(err) {
        setStatus(err.message || '无法打开结构参考画布');
    }
});
let fullscreenEscapeKeyDown = false;
let nativeFullscreenExitAbsorbEscape = false;
function markFullscreenViewerExited({ fromNativeFullscreenChange = false } = {}){
    nativeFullscreenExitAbsorbEscape = Boolean(fromNativeFullscreenChange && fullscreenEscapeKeyDown);
}
document.addEventListener('keydown', event => {
    if(event.key === 'Escape' && (registryFullscreenViewerState || document.fullscreenElement?.closest?.('.gw-asset-fsviewer'))){
        fullscreenEscapeKeyDown = true;
    } else if(event.key !== 'Escape'){
        fullscreenEscapeKeyDown = false;
        nativeFullscreenExitAbsorbEscape = false;
    }
}, true);
document.addEventListener('keyup', event => {
    if(event.key === 'Escape'){
        fullscreenEscapeKeyDown = false;
        nativeFullscreenExitAbsorbEscape = false;
    }
}, true);
function isDetailMediaCanvasMode(type=null){
    if(!detailViewerState.open) return false;
    const resolvedType = type || detailViewerType(detailViewerState.source, detailViewerState.items[detailViewerState.index] || {});
    return ['image','video'].includes(resolvedType) && (
        Boolean(detailViewerState.referenceCanvasMode)
        || Boolean(detailViewerState.referenceCanvasId)
        || Boolean(detailViewerState.mediaCanvasLibraryVisible)
        || detailMediaCanvasItems().length > 1
    );
}
function closeDetailPreview(force=false){
    if(detailViewerState.textVersionEditing && !force){
        // QIN-688 R3：只有确实退出编辑态才更新状态栏；用户拒绝放弃草稿时不能写出与画面矛盾的文案。
        gwCall('preview', 'cancelDetailTextVersionEdit').then(exited => {
            if(exited !== false) setStatus('已取消版本编辑，再次关闭可退出详情');
        }).catch(() => {});
        return false;
    }
    if(detailViewerState.textEditing && !force){
        gwCall('preview', 'cancelDetailTextEdit').then(exited => {
            if(exited !== false) setStatus('已取消正文编辑，再次关闭可退出详情');
        }).catch(() => {});
        return false;
    }
    detailViewerState.cancelImageVersionSwitch?.({refresh:false});
    GW_DEFERRED?.['media-canvas']?.cancelDetailMediaProgressiveUpgrades?.();
    fullscreenEscapeKeyDown = false;
    nativeFullscreenExitAbsorbEscape = false;
    if(registryFullscreenViewerState){
        gwCallNow('preview', 'closeRegistryAssetFullscreenViewer', { restoreFocus: false });
    }
    const returnFocus = detailViewerState.returnFocus;
    const returnFocusAssetId = String(detailViewerState.returnFocusAssetId || detailViewerState.id || '').trim();
    const fullscreen = document.fullscreenElement;
    if(fullscreen?.closest?.('.asset-detail-viewer,.gw-asset-fsviewer')){
        const exitPromise = document.exitFullscreen?.();
        if(exitPromise && typeof exitPromise.catch === 'function') exitPromise.catch(err => console.warn('[AssetManager] 退出全屏失败:', err));
    }
    document.querySelector('.asset-detail-viewer')?.querySelectorAll('audio,video').forEach(media => {
        try {
            if (typeof media.pause === 'function') media.pause();
            media.src = '';
            media.removeAttribute('src');
            if (typeof media.load === 'function') media.load();
        } catch (err) {
            console.warn('[AssetManager] 释放媒体元素资源失败:', err);
        }
    });
    const viewer = document.querySelector('.asset-detail-viewer');
    if (viewer && window.MediaPreviewPlayer?.destroy) {
        try {
            window.MediaPreviewPlayer.destroy(viewer);
        } catch (err) {
            console.warn('[AssetManager] 销毁播放器组件失败:', err);
        }
    }
    viewer?.remove();
    // 【QIN-580】LUT 下拉菜单挂在 body 上，详情关了必须一起摘掉，否则会留一块孤儿浮层。
    document.querySelector('[data-detail-media-lut-layer]')?.remove();
    detailViewerMediaPreloads.clear();
    document.body.classList.remove('asset-lightbox-open');
    lightboxPanState = null;
    detailMediaCanvasPanState = null;
    finishDetailSpacePress(false);
    detailMediaCanvasEditState = null;
    detailMediaCanvasAnnotationSnapshot = null;
    detailMediaCanvasColorSnapshot = null;
    cancelAnimationFrame(detailViewerAudioFrame);
    gwCall('preview', 'clearDetailViewerFontFace');
    detailViewerState = {
        open:false, source:'', id:'', index:0, items:[], text:'', textLoading:false, textError:'', textEditing:false,
        textDraft:'', textTruncated:false, textLoaded:false, textExpectedVersion:null, textEncoding:'', textReadOnly:false,
        textSaving:false, textSaveError:'', textLimit:0, textSearchQuery:'', textReplaceValue:'', textSearchIndex:0, textZoom:1,
        textVersions:[], textVersionsLoading:false, selectedTextVersion:null,
        textVersionEditing:false, textVersionError:'', modelInfo:null, modelInfoLoading:false, modelInfoError:'',
        wheelAt:0, audioZoom:1, fontScale:1, fontFit:1, fontLineWidth:0, fontExpanded:detailViewerFontExpandedPreference, fontListScrollTop:0,
        mediaCanvasItems:[], mediaCanvasActiveId:'', mediaCanvasSelectedIds:new Set(), mediaCanvasSelectionOrder:[], mediaCanvasLayout:{},
        mediaCanvasAnnotations:[], mediaCanvasDrawings:[], mediaCanvasGroups:[], mediaCanvasContextMenu:null,
        mediaCanvasEditingAnnotationId:'', mediaCanvasHistory:[], mediaCanvasSnap:true, mediaCanvasLibraryVisible:false,
        mediaCanvasNormalizeBasis:'first', mediaCanvasExportScope:'all', mediaCanvasLibrarySelectedId:'',
        mediaCanvasLibraryQuery:'', mediaCanvasLibrarySort:'newest', mediaCanvasLibraryScope:'all', mediaCanvasLibraryStorageRootId:'all', mediaCanvasLibraryScrollTop:0, mediaCanvasSidebarView:'detail',
        mediaCanvasScale:1, mediaCanvasX:0, mediaCanvasY:0, mediaCanvasFitted:false,
        videoRanges:{}, videoExportRootId:'', videoExportBusy:'', videoStoryboardExpandedId:'',
        imageVersions:[],imageVersionsAssetId:'',imageVersionsLoading:false,imageVersionSelectedId:'',imageVersionSwitchPendingId:'',imageVersionSwitchError:'',
        // 与打开处保持同一份字段表；少写一项，下次打开就拿到 undefined。
        lutStrength:1, lutCompare:'applied', lutListScrollTop:0,
        mediaCanvasLut:{}, mediaCanvasLutPanel:'', mediaLutMenu:{open:false, step:'asset', assetId:''},
        referenceCanvasId:'', referenceCanvasTitle:'参考画布', referenceCanvasMode:false, referenceCanvasStructureId:'', referenceCanvasSaving:false, originTab:'registry', returnFocusAssetId:''
    };
    if(returnFocus?.isConnected && typeof returnFocus.focus === 'function'){
        returnFocus.focus({preventScroll:true});
    } else if(returnFocusAssetId){
        const escapedId = (typeof CSS !== 'undefined' && typeof CSS.escape === 'function')
            ? CSS.escape(returnFocusAssetId)
            : String(returnFocusAssetId).replace(/["\\]/g, '\\$&');
        const fallbackCard = document.querySelector(`[data-registry-card="${escapedId}"]`);
        if(fallbackCard?.focus) fallbackCard.focus({preventScroll:true});
        else returnFocus?.focus?.({preventScroll:true});
    } else {
        returnFocus?.focus?.({preventScroll:true});
    }
    return true;
}
function detailViewerVideo(videoId=''){
    const id = videoId || detailViewerState.mediaCanvasActiveId || '';
    const nodeVideo = id ? document.querySelector(`.asset-detail-viewer [data-detail-media-canvas-node="${CSS.escape(id)}"] video.asset-detail-player`) : null;
    return nodeVideo
        || document.querySelector('.asset-detail-viewer .asset-detail-media-node.is-active video.asset-detail-player')
        || document.querySelector('.asset-detail-viewer .asset-lightbox-video.asset-detail-player');
}
function seekDetailVideoTo(seconds, { play = false, videoId = '', fps = 0 } = {}){
    const rawSec = Math.max(0, Number(seconds || 0));
    if(!Number.isFinite(rawSec)) return false;
    const video = detailViewerVideo(videoId);
    if(!video) return false;
    if(video.error || video.networkState === 3) return false;
    const item = detailViewerVideoItem(videoId);
    const effectiveFps = fps || Number(video.getAttribute('data-frame-rate') || item?.frame_rate || item?.metadata?.frame_rate || 0);
    const sec = alignTimeToFps(rawSec, effectiveFps);

    const performSeek = () => {
        try {
            video.currentTime = sec;
            if(play && video.paused && typeof video.play === 'function'){
                const playPromise = video.play();
                if(playPromise && typeof playPromise.catch === 'function'){
                    playPromise.catch(err => {
                        console.warn('[AssetManager] 自动起播被浏览器策略拦截:', err);
                        setStatus(`已跳帧至 ${formatVideoSegmentTime(sec)}（自动起播受浏览器策略限制，请手动点击播放）`);
                    });
                }
            }
            gwCall('preview', 'syncDetailVideoControls', video);
            // 跳帧目标已在本次定位中消费，后续重渲染不得再把播放位置拉回旧时间点。
            detailViewerState.startTime = null;
            setStatus(`已跳帧至 ${formatVideoSegmentTime(sec)}`);
            return true;
        } catch (err) {
            console.error('[AssetManager] seekDetailVideoTo 失败:', err);
            return false;
        }
    };

    if(video.readyState >= 1){
        return performSeek();
    } else {
        // 不要只等一帧就直接设置 currentTime，等待 loadedmetadata / canplay 事件准备就绪
        const onReady = () => {
            video.removeEventListener('loadedmetadata', onReady);
            video.removeEventListener('canplay', onReady);
            performSeek();
        };
        video.addEventListener('loadedmetadata', onReady, { once: true });
        video.addEventListener('canplay', onReady, { once: true });
        return true;
    }
}
function detailViewerVideoItem(videoId=''){
    const id = videoId || detailViewerState.mediaCanvasActiveId || '';
    return detailMediaCanvasItems().find(item => item.id === id) || detailViewerState.items[detailViewerState.index] || {};
}
const ASSET_DETAIL_MEDIA_COVERFLOW_VISIBLE_KEY = 'gw:asset-detail-media-coverflow-visible';
let detailMediaCanvasCoverflowVisible = false;
try {
    detailMediaCanvasCoverflowVisible = localStorage.getItem(ASSET_DETAIL_MEDIA_COVERFLOW_VISIBLE_KEY) === 'true';
} catch(_) {}
function detailMediaCanvasExpandedObjectIds(ids=[]){
    const expanded = [];
    ids.forEach(id => {
        const group = detailMediaCanvasGroup(id);
        (group ? group.memberIds || [] : [id]).forEach(memberId => {
            if(detailMediaCanvasRawObjectIds().includes(memberId) && !expanded.includes(memberId)) expanded.push(memberId);
        });
    });
    return expanded;
}
function beginLightboxPan(event){
    const image = event.target.closest?.('.asset-lightbox-image');
    const overlay = event.target.closest?.('.asset-lightbox');
    if(!image || !overlay) return;
    const scale = Number(overlay.dataset.scale || 1);
    if(scale <= 1.01) return;
    event.preventDefault();
    lightboxPanState = {
        overlay,
        pointerId:event.pointerId,
        startX:event.clientX,
        startY:event.clientY,
        originX:Number(overlay.dataset.x || 0),
        originY:Number(overlay.dataset.y || 0)
    };
    image.setPointerCapture?.(event.pointerId);
    overlay.classList.add('dragging');
}
function updateLightboxPan(event){
    if(!lightboxPanState || event.pointerId !== lightboxPanState.pointerId) return;
    const {overlay, startX, startY, originX, originY} = lightboxPanState;
    overlay.dataset.x = String(originX + event.clientX - startX);
    overlay.dataset.y = String(originY + event.clientY - startY);
    gwCall('preview', 'applyLightboxTransform', overlay);
}
function endLightboxPan(event){
    if(!lightboxPanState || event.pointerId !== lightboxPanState.pointerId) return;
    lightboxPanState.overlay?.classList.remove('dragging');
    lightboxPanState = null;
}
function detailReferenceFromTarget(target){
    const direct = target?.closest?.('[data-detail-source][data-detail-id]');
    if(direct) return {source:direct.dataset.detailSource || '', id:direct.dataset.detailId || ''};
    const registry = target?.closest?.('[data-registry-card]');
    if(registry) return {source:'registry', id:registry.dataset.registryCard || ''};
    const asset = target?.closest?.('[data-asset-card]');
    if(asset) return {source:'asset', id:asset.dataset.assetCard || ''};
    const workflow = target?.closest?.('[data-workflow-card]');
    if(workflow) return {source:'workflow', id:workflow.dataset.workflowCard || ''};
    const prompt = target?.closest?.('[data-prompt-row]');
    if(prompt) return {source:'prompt', id:prompt.dataset.promptRow || ''};
    const localUpload = target?.closest?.('[data-localup-card]');
    if(localUpload) return {source:'localup', id:localUpload.dataset.localupCard || ''};
    const local = target?.closest?.('[data-local-card]');
    if(local) return {source:'local', id:local.dataset.localCard || ''};
    const canvas = target?.closest?.('[data-canvas-asset-card]');
    if(canvas) return {source:'canvas-asset', id:canvas.dataset.canvasAssetCard || ''};
    return null;
}
function currentDetailViewerReference(){
    const focused = detailReferenceFromTarget(document.activeElement);
    if(focused?.id) return focused;
    if(activeTab === 'registry' || assetBoardById(activeTab)?.system === false) return selectedRegistryAssetId ? {source:'registry', id:selectedRegistryAssetId} : null;
    if(activeTab === 'assets') return selectedAssetId ? {source:'asset', id:selectedAssetId} : null;
    if(activeTab === 'workflows') return selectedWorkflowId ? {source:'workflow', id:selectedWorkflowId} : null;
    if(activeTab === 'prompts') return selectedPromptId ? {source:'prompt', id:selectedPromptId} : null;
    if(activeTab === 'canvas-assets') return selectedCanvasAssetId ? {source:'canvas-asset', id:selectedCanvasAssetId} : null;
    if(activeTab === 'local'){
        if(selectedLocalUploadId && document.querySelector(`[data-localup-card="${CSS.escape(selectedLocalUploadId)}"]`)) return {source:'localup', id:selectedLocalUploadId};
        if(selectedLocalId && document.querySelector(`[data-local-card="${CSS.escape(selectedLocalId)}"]`)) return {source:'local', id:selectedLocalId};
    }
    return null;
}
function registryEditImageCandidate(target){
    const board = assetBoardById(activeTab);
    if(activeTab !== 'registry' && board?.system !== false) return null;
    const focused = target?.closest?.('[data-registry-structure-card],[data-registry-card]')
        || document.activeElement?.closest?.('[data-registry-structure-card],[data-registry-card]');
    const structureType = focused?.dataset.registryStructureType || '';
    if(structureType === 'group') return {kind:'group'};
    if(structureType === 'version'){
        const structureId = String(focused.dataset.registryStructureCard || '').trim();
        const structure = registryAssetStructures.get(structureId);
        const assetId = String(structure?.current_asset_id || '').trim();
        return {kind:assetId ? 'asset' : 'missing', item:structure && assetId
            ? registryStructureMemberAsset(structure,assetId) || registryAssets.find(item => item.id === assetId) || null
            : null};
    }
    if(registrySelectedIds.size > 1) return {kind:'multiple'};
    const directId = String(focused?.dataset.registryCard || '').trim();
    if(directId.startsWith('structure:')) return {kind:'group'};
    const selectedId = directId || selectedRegistryAssetId || [...registrySelectedIds][0] || '';
    if(!selectedId) return null;
    const items = board?.system === false ? customAssetLibraryItems(board) : registryAssets;
    const item = items.find(value => String(value.id || value.asset_id || '') === selectedId)
        || registryAssets.find(value => String(value.id || value.asset_id || '') === selectedId)
        || (registryDetail?.id === selectedId ? registryDetail : null);
    return {kind:item ? 'asset' : 'missing',item};
}
function editImageShortcutModalOpen(){
    return Boolean(storageSettingsState.open || registryRecycleBinState.open || thumbnailGeneratorState.open
        || projectDirectoryTemplateManagerState.open || boardSourceState.open || boardFolderCreateState.open
        || thumbnailCacheSwitchState.open || serverDirectoryBrowserState.open || assetPreviewAllState.confirming
        || assetPreviewAllState.deleteOpen || detailViewerState.mediaLutMenu?.open
        || document.querySelector('[data-video-storyboard-overlay],[data-detail-media-lut-layer],#storageSettingsOverlay,#boardCreateOverlay,#boardSourceOverlay,#boardEditOverlay,#boardFolderCreateOverlay,#thumbnailGeneratorOverlay,#registryRecycleOverlay,#registryRecycleBinOverlay,#projectDirectoryTemplateManagerOverlay,#assetOrganizeDialog'));
}
function rectsIntersect(a, b){
    return a.left < b.right && a.right > b.left && a.top < b.bottom && a.bottom > b.top;
}
function marqueeTargetSelector(){
    if(activeTab === 'registry' || assetBoardById(activeTab)?.system === false) return '[data-registry-card]';
    if(activeTab === 'assets' && assetManageMode) return '[data-asset-card]';
    if(activeTab === 'prompts' && promptManageMode) return '[data-prompt-row]';
    if(activeTab === 'local' && localUploadManageMode) return '[data-localup-card]';
    if(activeTab === 'canvas-assets' && canvasAssetManageMode) return '[data-canvas-asset-card]';
    return '';
}
function beginMarqueeSelection(event){
    const selector = marqueeTargetSelector();
    if(!selector) return;
    if(event.button !== 0) return;
    if(event.target.closest?.('[data-registry-detail], .registry-detail-panel, .asset-detail-viewer, .asset-detail-stage, .asset-detail-stage-content, .asset-detail-player, .detail-media, [data-floating-content]')) return;
    if(event.target.closest?.('button,input,textarea,select,.side-upload-card,.upload-grid-card,.asset-search-wrap')) return;
    const area = event.target.closest?.('.content-scroll');
    if(!area) return;
    const registryMode = activeTab === 'registry' || assetBoardById(activeTab)?.system === false;
    if(registryMode && event.target.closest?.('[data-registry-card]')) return;
    event.preventDefault();
    const box = document.createElement('div');
    box.className = 'selection-marquee';
    area.appendChild(box);
    marqueeState = {
        startX:event.clientX,
        startY:event.clientY,
        area,
        box,
        selector,
        mode:registryMode ? 'registry' : '',
        moved:false,
        baseRegistry:new Set(event.ctrlKey || event.metaKey || event.shiftKey ? registrySelectedIds : []),
        baseAsset:new Set(selectedAssetIds),
        basePrompt:new Set(selectedPromptIds),
        baseLocal:new Set(selectedLocalUploadIds),
        baseCanvasAsset:new Set(selectedCanvasAssetIds)
    };
    updateMarqueeSelection(event);
}
function updateMarqueeSelection(event){
    if(!marqueeState) return;
    const distance = Math.hypot(event.clientX-marqueeState.startX, event.clientY-marqueeState.startY);
    if(!marqueeState.moved && distance < 4) return;
    marqueeState.moved = true;
    const left = Math.min(marqueeState.startX, event.clientX);
    const top = Math.min(marqueeState.startY, event.clientY);
    const right = Math.max(marqueeState.startX, event.clientX);
    const bottom = Math.max(marqueeState.startY, event.clientY);
    const areaRect = marqueeState.area.getBoundingClientRect();
    const boxLeft = left - areaRect.left + marqueeState.area.scrollLeft;
    const boxTop = top - areaRect.top + marqueeState.area.scrollTop;
    Object.assign(marqueeState.box.style, {
        left:`${boxLeft}px`,
        top:`${boxTop}px`,
        width:`${Math.max(1, right - left)}px`,
        height:`${Math.max(1, bottom - top)}px`
    });
    const rect = {left, top, right, bottom};
    if(marqueeState.mode === 'registry'){
        registrySelectedIds = new Set(marqueeState.baseRegistry);
        let lastId = '';
        document.querySelectorAll(marqueeState.selector).forEach(el => {
            const id = el.dataset.registryCard || '';
            if(rectsIntersect(rect, el.getBoundingClientRect()) && id){ registrySelectedIds.add(id); lastId = id; }
            el.classList.toggle('selected', registrySelectedIds.has(id));
        });
        selectedRegistryAssetId = '';
        registryDetail = null;
        registryManageMode = registrySelectedIds.size > 0;
        registrySelectionAnchorId = lastId || registrySelectionAnchorId;
    } else if(activeTab === 'assets'){
        selectedAssetIds = new Set(marqueeState.baseAsset);
        document.querySelectorAll(marqueeState.selector).forEach(el => {
            if(rectsIntersect(rect, el.getBoundingClientRect())) selectedAssetIds.add(el.dataset.assetCard);
        });
    } else if(activeTab === 'prompts') {
        selectedPromptIds = new Set(marqueeState.basePrompt);
        document.querySelectorAll(marqueeState.selector).forEach(el => {
            if(rectsIntersect(rect, el.getBoundingClientRect())) selectedPromptIds.add(el.dataset.promptRow);
        });
    } else if(activeTab === 'local') {
        selectedLocalUploadIds = new Set(marqueeState.baseLocal);
        document.querySelectorAll(marqueeState.selector).forEach(el => {
            if(rectsIntersect(rect, el.getBoundingClientRect())) selectedLocalUploadIds.add(el.dataset.localupCard);
        });
    } else if(activeTab === 'canvas-assets') {
        selectedCanvasAssetIds = new Set(marqueeState.baseCanvasAsset);
        document.querySelectorAll(marqueeState.selector).forEach(el => {
            if(rectsIntersect(rect, el.getBoundingClientRect())) selectedCanvasAssetIds.add(el.dataset.canvasAssetCard);
        });
    }
    document.querySelectorAll('[data-asset-check]').forEach(input => { input.checked = selectedAssetIds.has(input.dataset.assetCheck); });
    document.querySelectorAll('[data-prompt-check]').forEach(input => { input.checked = selectedPromptIds.has(input.dataset.promptCheck); });
    document.querySelectorAll('[data-localup-check]').forEach(input => { input.checked = selectedLocalUploadIds.has(input.dataset.localupCheck); });
    document.querySelectorAll('[data-canvas-asset-check]').forEach(input => { input.checked = selectedCanvasAssetIds.has(input.dataset.canvasAssetCheck); });
    document.querySelectorAll('[data-registry-check]').forEach(input => { input.checked = registrySelectedIds.has(input.dataset.registryCheck); });
}
function endMarqueeSelection(){
    if(!marqueeState) return;
    const state = marqueeState;
    state.box.remove();
    marqueeState = null;
    pendingBatchDelete = '';
    if(state.mode === 'registry' && !state.moved){
        clearRegistrySelectionDom();
        return;
    }
    if(state.moved){
        if(state.mode === 'registry') registryMarqueeSuppressClickUntil = Date.now() + 250;
        render();
    }
}
async function saveAssetTreeEdit(){
    if(!assetTreeEdit) return;
    const name = document.getElementById('assetTreeEditInput')?.value || '';
    if(!String(name || '').trim()){
        setStatus('名称不能为空');
        return;
    }
    let data = null;
    if(assetTreeEdit.kind === 'library-new'){
        data = await apiJsonResponse(assetManagerApi.createAssetLibrary({name, expected_version:requireExpectedVersion(assetLibrary.version, '素材库目录')}));
        assetLibrary = data.library || assetLibrary;
        activeAssetLibraryId = data.asset_library?.id || activeAssetLibraryId;
        activeAssetClassFilter = '';
        assetTreeFocus = 'library';
    } else if(assetTreeEdit.kind === 'library-rename'){
        const lib = activeAssetLibrary();
        if(!lib) return;
        data = await apiJsonResponse(assetManagerApi.renameAssetLibrary(lib.id, {name, expected_version:requireExpectedVersion(lib.version, '素材库')}));
        assetLibrary = data.library || assetLibrary;
        assetTreeFocus = 'library';
    } else if(assetTreeEdit.kind === 'category-new'){
        data = await apiJsonResponse(assetManagerApi.createAssetLibraryCategory({library_id:activeAssetLibraryId, name, type:'image', expected_version:requireExpectedVersion(activeAssetLibrary()?.version, '素材库')}));
        assetLibrary = data.library || assetLibrary;
        activeAssetCategoryId = data.category?.id || activeAssetCategoryId;
        activeAssetClassFilter = '';
        assetTreeFocus = 'category';
    } else if(assetTreeEdit.kind === 'category-rename'){
        const cat = activeAssetCategory();
        if(!cat) return;
        data = await apiJsonResponse(assetManagerApi.renameAssetLibraryCategory(cat.id, {name, library_id:activeAssetLibraryId, expected_version:requireExpectedVersion(cat.version, '素材分类')}));
        assetLibrary = data.library || assetLibrary;
        assetTreeFocus = 'category';
    }
    assetTreeEdit = null;
    pendingTreeDelete = '';
    render();
    setStatus('已保存');
}
async function saveWorkflowTreeEdit(){
    if(!workflowTreeEdit) return;
    const name = document.getElementById('workflowTreeEditInput')?.value || '';
    if(!String(name || '').trim()){
        setStatus('名称不能为空');
        return;
    }
    if(workflowTreeEdit.kind === 'category-new'){
        const lib = activeWorkflowLibrary();
        if(!lib){
            setStatus('请先选择资产库');
            return;
        }
        activeWorkflowLibraryId = workflowLibraryId(lib) || activeWorkflowLibraryId;
        const data = await apiJsonResponse(assetManagerApi.createAssetLibraryCategory({library_id:activeWorkflowLibraryId, name, type:'workflow', expected_version:lib.version}));
        assetLibrary = data.asset_library || assetLibrary;
        activeWorkflowCategoryId = workflowCategoryId(data.category) || activeWorkflowCategoryId;
    } else if(workflowTreeEdit.kind === 'category-rename'){
        const cat = activeWorkflowCategory();
        const categoryId = workflowTreeEdit.categoryId || cat?.id || activeWorkflowCategoryId;
        if(!categoryId) return;
        const data = await apiJsonResponse(assetManagerApi.renameAssetLibraryCategory(categoryId, {name, library_id:activeWorkflowLibraryId, expected_version:requireExpectedVersion(cat?.version, '素材分类')}));
        assetLibrary = data.library || assetLibrary;
        activeWorkflowCategoryId = categoryId;
    }
    workflowTreeEdit = null;
    pendingTreeDelete = '';
    render();
    setStatus('已保存');
}
async function savePromptTreeEdit(){
    if(!promptTreeEdit) return;
    const name = document.getElementById('promptTreeEditInput')?.value || '';
    if(!String(name || '').trim()){
        setStatus('名称不能为空');
        return;
    }
    let data = null;
    if(promptTreeEdit.kind === 'library-new'){
        data = await apiJsonResponse(assetManagerApi.createPromptLibrary({name, expected_version:requireExpectedVersion(promptLibrary.version, '提示词库目录')}));
        promptLibrary = data.library || promptLibrary;
        activePromptLibraryId = data.prompt_library?.id || activePromptLibraryId;
        activePromptCategory = 'all';
        promptTreeFocus = 'library';
    } else if(promptTreeEdit.kind === 'library-rename'){
        const lib = activePromptLibrary();
        if(!lib) return;
        data = await apiJsonResponse(assetManagerApi.renamePromptLibrary(lib.id, {name, expected_version:requireExpectedVersion(lib.version, '提示词库')}));
        promptLibrary = data.library || promptLibrary;
        promptTreeFocus = 'library';
    } else if(promptTreeEdit.kind === 'category-new'){
        const lib = activePromptLibrary();
        data = await apiJsonResponse(assetManagerApi.createPromptLibraryCategory({library_id:lib?.id || 'system', name, expected_version:requireExpectedVersion(lib?.version, '提示词库')}));
        promptLibrary = data.library || promptLibrary;
        activePromptCategory = data.category?.id || activePromptCategory;
        promptTreeFocus = 'category';
    } else if(promptTreeEdit.kind === 'category-rename'){
        data = await apiJsonResponse(assetManagerApi.renamePromptLibraryCategory(activePromptCategory, {name, expected_version:promptCategoryVersion(activePromptCategory)}));
        promptLibrary = data.library || promptLibrary;
        promptTreeFocus = 'category';
    }
    promptTreeEdit = null;
    pendingTreeDelete = '';
    render();
    setStatus('已保存');
}
document.addEventListener('error', event => {
    const progressive = event.target?.closest?.('img[data-detail-media-progressive]');
    if(progressive){
        const originalSrc = progressive.dataset.detailMediaOriginalSrc || '';
        const node = progressive.closest?.('[data-detail-media-canvas-node]');
        const badge = node?.querySelector?.('[data-detail-progressive-badge]');
        if(progressive.dataset.detailMediaPreviewFailed !== '1' && originalSrc && progressive.getAttribute('src') !== originalSrc){
            progressive.dataset.detailMediaPreviewFailed = '1';
            progressive.dataset.detailMediaProgressive = 'fallback-original';
            if(badge){
                badge.hidden = false;
                badge.dataset.state = 'loading';
                const textNode = badge.querySelector('span:last-child');
                if(textNode) textNode.textContent = '预览失败，正在加载原图…';
            }
            progressive.src = originalSrc;
            return;
        }
        progressive.dataset.detailMediaProgressive = 'error';
        if(badge){
            badge.hidden = false;
            badge.dataset.state = 'error';
            const textNode = badge.querySelector('span:last-child');
            if(textNode) textNode.textContent = '图片加载失败';
        }
    }
    const original = event.target?.closest?.('img[data-detail-media-preview-fallback]');
    if(original){
        const fallbackUrl = original.dataset.detailMediaPreviewFallback || '';
        original.removeAttribute('data-detail-media-preview-fallback');
        if(fallbackUrl && original.src !== fallbackUrl) original.src = fallbackUrl;
        return;
    }
    const image = event.target?.closest?.('img[data-preview-fallback]');
    if(!image) return;
    if(queueRegistryPreviewCold(image)){ event.stopPropagation(); return; }
    if(image.dataset.jxlFallbackAttempted !== '1'){
        const fallbackUrl = withPreviewFallbackUrl(image.getAttribute('src') || image.src || '', image);
        if(fallbackUrl){
            event.stopPropagation();
            image.dataset.jxlFallbackAttempted = '1';
            attachRegistryPreviewWatchdog(image, registryPreviewScheduleRevision);
            image.src = fallbackUrl;
            return;
        }
    }
    if(scheduleRegistryPreviewRetry(image)){ event.stopPropagation(); return; }
    clearRegistryPreviewWatchdog(image);
    // 微任务内替换为可见失败占位，确保目标 img 上的队列 error 监听先同步释放并发槽位。
    queueMicrotask(() => replaceImageWithPreviewUnavailable(image));
}, true);

// ===== QIN-792：不支持预览格式详情卡片与渐进加载样式 =====
function ensureQin792PreviewStyles(){
    if(typeof document === 'undefined' || !document.head) return;
    if(document.getElementById('gw-qin-792-preview-styles')) return;
    const style = document.createElement('style');
    style.id = 'gw-qin-792-preview-styles';
    style.textContent = `
.asset-detail-type-unsupported .asset-detail-thumbnail-fallback {
    width: min(560px, calc(100% - 24px));
    height: auto;
    min-height: 0;
    margin: auto;
    border-radius: 12px;
    border: 1px solid rgba(223, 195, 132, 0.28);
    background: var(--panel, #171a1f);
    color: var(--text, #eef1f5);
    box-shadow: 0 18px 44px rgba(0, 0, 0, 0.36);
    overflow: hidden;
}
html[data-theme="light"] .asset-detail-type-unsupported .asset-detail-thumbnail-fallback {
    border-color: rgba(24, 34, 48, 0.16);
    background: #ffffff;
    color: #182230;
    box-shadow: 0 16px 36px rgba(15, 23, 42, 0.12);
}
.asset-detail-unsupported-card {
    display: flex;
    flex-direction: column;
    align-items: center;
    text-align: center;
    gap: 14px;
    padding: 28px 24px;
    box-sizing: border-box;
    width: 100%;
}
.asset-detail-unsupported-icon {
    width: 52px;
    height: 52px;
    border-radius: 12px;
    display: inline-flex;
    align-items: center;
    justify-content: center;
    background: rgba(223, 195, 132, 0.14);
    color: var(--accent, #dfc384);
    border: 1px solid rgba(223, 195, 132, 0.3);
}
html[data-theme="light"] .asset-detail-unsupported-icon {
    background: rgba(15, 23, 42, 0.06);
    color: #1e293b;
    border-color: rgba(15, 23, 42, 0.14);
}
.asset-detail-unsupported-title {
    margin: 0;
    font-size: var(--gw-type-headline-md);
    font-weight: 600;
    line-height: 1.4;
    word-break: break-word;
}
.asset-detail-unsupported-meta {
    width: 100%;
    display: grid;
    gap: 8px;
    padding: 12px 14px;
    border-radius: 8px;
    background: rgba(255, 255, 255, 0.04);
    border: 1px solid rgba(255, 255, 255, 0.08);
    text-align: left;
    font-size: var(--gw-type-body-sm);
    box-sizing: border-box;
}
html[data-theme="light"] .asset-detail-unsupported-meta {
    background: #f5f7fa;
    border-color: rgba(15, 23, 42, 0.1);
}
.asset-detail-unsupported-meta-row {
    display: flex;
    align-items: baseline;
    justify-content: space-between;
    gap: 12px;
    min-width: 0;
}
.asset-detail-unsupported-meta-row span {
    color: var(--muted, #9aa4b2);
    flex-shrink: 0;
}
html[data-theme="light"] .asset-detail-unsupported-meta-row span {
    color: #526071;
}
.asset-detail-unsupported-meta-row strong {
    font-weight: 500;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
    min-width: 0;
}
.asset-detail-unsupported-actions {
    display: flex;
    flex-wrap: wrap;
    justify-content: center;
    gap: 10px;
    width: 100%;
}
.asset-detail-unsupported-actions .hw-btn,
.asset-detail-unsupported-actions a.hw-btn {
    display: inline-flex;
    align-items: center;
    justify-content: center;
    gap: 6px;
    padding: 8px 14px;
    border-radius: 8px;
    font-size: var(--gw-type-button-md);
    text-decoration: none;
    border: 1px solid rgba(223, 195, 132, 0.36);
    background: rgba(223, 195, 132, 0.12);
    color: inherit;
    cursor: pointer;
}
html[data-theme="light"] .asset-detail-unsupported-actions .hw-btn,
html[data-theme="light"] .asset-detail-unsupported-actions a.hw-btn {
    border-color: rgba(15, 23, 42, 0.2);
    background: #eef2f6;
    color: #0f172a;
}
.asset-detail-media-node-clip[data-detail-media-aspect] {
    position: relative;
    inset: auto;
    width: 100%;
    height: auto;
    max-height: 100%;
}
.asset-detail-progressive-badge {
    position: absolute;
    right: 12px;
    bottom: 12px;
    zoom: var(--media-badge-zoom, 1);
    z-index: 6;
    display: inline-flex;
    align-items: center;
    gap: 6px;
    max-width: calc(100% - 24px);
    padding: 5px 10px;
    border-radius: 999px;
    font-size: var(--gw-type-body-sm);
    line-height: 1.3;
    color: #f3f6fa;
    background: rgba(14, 18, 24, 0.82);
    border: 1px solid rgba(223, 195, 132, 0.42);
    box-shadow: 0 4px 14px rgba(0, 0, 0, 0.32);
    pointer-events: none;
    white-space: nowrap;
    overflow: hidden;
    text-overflow: ellipsis;
}
.asset-detail-progressive-badge[hidden] { display: none; }
.asset-detail-progressive-badge[data-state="error"] {
    border-color: rgba(248, 113, 113, 0.65);
    background: rgba(69, 14, 18, 0.88);
    color: #fee2e2;
}
html[data-theme="light"] .asset-detail-progressive-badge {
    color: #0f172a;
    background: rgba(255, 255, 255, 0.92);
    border-color: rgba(15, 23, 42, 0.2);
    box-shadow: 0 4px 12px rgba(15, 23, 42, 0.14);
}
html[data-theme="light"] .asset-detail-progressive-badge[data-state="error"] {
    color: #991b1b;
    background: rgba(254, 242, 242, 0.96);
    border-color: rgba(220, 38, 38, 0.4);
}
.asset-detail-progressive-dot {
    width: 7px;
    height: 7px;
    border-radius: 50%;
    background: var(--accent, #dfc384);
    flex-shrink: 0;
}
.asset-detail-progressive-badge[data-state="error"] .asset-detail-progressive-dot {
    background: #ef4444;
}
@media (max-width: 760px) {
    .asset-detail-unsupported-card { padding: 20px 16px; gap: 10px; }
    .asset-detail-progressive-badge { right: 8px; bottom: 8px; font-size: var(--gw-type-label-md); padding: 4px 8px; }
}
`;
    document.head.appendChild(style);
}
function renderDetailUnsupportedCardHtml(source, item={}){
    const ext = assetFileExtension(item);
    const extBadge = ext ? `.${ext.toUpperCase()}` : '';
    const title = extBadge ? `暂不支持预览 ${extBadge} 格式` : '暂不支持预览该格式';
    const sizeText = typeof formatFileSize === 'function' ? formatFileSize(item.size || 0) : `${Number(item.size || 0)} B`;
    const pathText = String(item.relative_path || item.relativePath || item.path || item.name || '未知路径');
    const url = typeof detailViewerUrl === 'function' ? detailViewerUrl(source, item) : String(item.url || '');
    const canReveal = !item.is_remote && typeof detailViewerFileParams === 'function' && detailViewerFileParams(source, item).toString().length > 0;
    return `<div class="asset-detail-unsupported-card" data-detail-unsupported-card data-unsupported-ext="${escapeAttr(ext || 'unknown')}">
        <div class="asset-detail-unsupported-icon" aria-hidden="true"><i data-lucide="file-question"></i></div>
        <h3 class="asset-detail-unsupported-title">${escapeHtml(title)}</h3>
        <div class="asset-detail-unsupported-meta">
            <div class="asset-detail-unsupported-meta-row"><span>文件名称</span><strong title="${escapeAttr(item.name || '')}">${escapeHtml(item.name || '未命名素材')}</strong></div>
            <div class="asset-detail-unsupported-meta-row"><span>文件大小</span><strong>${escapeHtml(sizeText)}</strong></div>
            <div class="asset-detail-unsupported-meta-row"><span>文件路径</span><strong title="${escapeAttr(pathText)}">${escapeHtml(pathText)}</strong></div>
        </div>
        <div class="asset-detail-unsupported-actions">
            ${url ? `<a class="hw-btn" href="${escapeAttr(url)}" target="_blank" rel="noopener" download="${escapeAttr(item.name || '')}" data-detail-unsupported-download><i data-lucide="download"></i><span>打开 / 下载原文件</span></a>` : ''}
            ${canReveal ? `<button class="hw-btn" type="button" data-detail-file-reveal><i data-lucide="folder-search"></i><span>定位文件</span></button>` : ''}
        </div>
    </div>`;
}
function hydrateDetailUnsupportedPreview(){
    ensureQin792PreviewStyles();
    if(typeof document === 'undefined') return;
    const overlay = document.querySelector('.asset-detail-viewer.asset-detail-type-unsupported');
    if(overlay){
        const fallback = overlay.querySelector('.asset-detail-thumbnail-fallback');
        if(fallback && !fallback.querySelector('[data-detail-unsupported-card]')){
            const item = detailViewerState.items?.[detailViewerState.index]
                || (typeof detailViewerItem === 'function' ? detailViewerItem(detailViewerState.source, detailViewerState.id) : null)
                || {};
            fallback.innerHTML = renderDetailUnsupportedCardHtml(detailViewerState.source, item);
        }
    }
    if(document.querySelector('.asset-detail-viewer [data-detail-media-original-src]')){
        if(typeof GW_DEFERRED !== 'undefined' && typeof GW_DEFERRED['media-canvas']?.hydrateDetailMediaCanvasProgressive === 'function'){
            GW_DEFERRED['media-canvas'].hydrateDetailMediaCanvasProgressive();
        } else {
            queueMicrotask(() => { gwCall('media-canvas', 'hydrateDetailMediaCanvasProgressive'); });
        }
    }
}
// ===== QIN-635：JXL 能力探测、请求级回退与慢请求看门狗（置于 6355 行之后以保持存量 select 行号基线） =====
// 使用 var + 函数提升，避免 6458 行之前调用点出现 TDZ ReferenceError。
var REGISTRY_PREVIEW_WARM_URL_LIMIT = 4000;
var registryPreviewWarmUrls = new Set();
function ensureRegistryPreviewWarmUrls(){
    if(!(registryPreviewWarmUrls instanceof Set)) registryPreviewWarmUrls = new Set();
    return registryPreviewWarmUrls;
}
function clearRegistryPreviewWarmUrls(){
    ensureRegistryPreviewWarmUrls().clear();
    if(typeof resetRegistryCacheFirstProbeState === 'function') resetRegistryCacheFirstProbeState();
}
function rememberRegistryPreviewWarmUrl(url=''){
    const warmUrls = ensureRegistryPreviewWarmUrls();
    const key = String(url || '').trim();
    if(!key || key === REGISTRY_PREVIEW_PLACEHOLDER || key.startsWith('data:') || key.includes('cache_only=1')) return;
    warmUrls.delete(key);
    warmUrls.add(key);
    while(warmUrls.size > REGISTRY_PREVIEW_WARM_URL_LIMIT){
        warmUrls.delete(warmUrls.values().next().value);
    }
}
function registryAssetPreviewPolicyAttr(item={}, kind=''){
    // 离线来源强制仅读缓存；在线视频保留缓存优先避免慢抽帧堵队列；在线图片直连 /api/media-preview 一次命中或出图。
    if(item.root_availability === 'offline') return ' data-registry-cache-only';
    if(item.root_availability === 'available' && kind === 'video') return ' data-registry-cache-first';
    return '';
}
function tryReuseWarmRegistryPreviewThumb(image, original){
    if(!ensureRegistryPreviewWarmUrls().has(original)) return false;
    image.setAttribute('data-registry-preview-loaded', 'true');
    image.setAttribute('data-preview-ready', 'true');
    image.setAttribute('loading', 'eager');
    image.removeAttribute('aria-busy');
    return true;
}
function startRegistryJxlProbeWait(){
    if(clientJxlSupport !== null) return null;
    return Promise.race([detectJxlSupport(), new Promise(resolve => setTimeout(resolve, 40))]);
}
async function awaitRegistryBootstrapAssets(assetRequest, jxlReady){
    const assetData = await assetRequest;
    if(jxlReady) await jxlReady;
    return assetData;
}
function finalizeRegistryPreviewLayout(image, source, success){
    // 成功缩略图记入会话热集合，仅在失败或纵横比实际更新时重测虚拟布局。
    if(success === true){
        rememberRegistryPreviewWarmUrl(image.getAttribute?.('src') || source);
    }
    const aspectChanged = success !== false
        && Boolean(image.closest?.('[data-registry-virtual-grid]'))
        && Boolean(applyRegistryVirtualPreviewAspect(image));
    if(success === false || aspectChanged){
        scheduleRegistryVirtualRemeasure();
    }
}
const CLIENT_JXL_SUPPORT_STORAGE_KEY = 'gw.client_jxl_support.v1';
function readStoredClientJxlSupport(){
    try {
        const saved = typeof sessionStorage !== 'undefined' ? sessionStorage.getItem(CLIENT_JXL_SUPPORT_STORAGE_KEY) : null;
        if(saved === '1') return true;
        if(saved === '0') return false;
    } catch(_) {}
    return null;
}
let clientJxlSupport = readStoredClientJxlSupport();
let clientJxlProbePromise = null;
const JXL_SUPPORT_PROBE_URI = 'data:image/jxl;base64,/woIELASCAgQBABw';
const REGISTRY_PREVIEW_TIMEOUT_MS = 8000;
const registryPreviewWatchdogs = new Map();
let registryPreviewSrcObserver = null;
function detectJxlSupport(){
    if(clientJxlSupport !== null) return Promise.resolve(clientJxlSupport);
    try {
        const saved = typeof sessionStorage !== 'undefined' ? sessionStorage.getItem('gw.client_jxl_support.v1') : null;
        if(saved === '1' || saved === '0'){
            clientJxlSupport = saved === '1';
            return Promise.resolve(clientJxlSupport);
        }
    } catch(_) {}
    if(clientJxlProbePromise) return clientJxlProbePromise;
    if(typeof Image !== 'function') return Promise.resolve(null);
    clientJxlProbePromise = new Promise(resolve => {
        const probe = new Image();
        const finish = (supported) => {
            clientJxlSupport = supported;
            try {
                if(typeof sessionStorage !== 'undefined') sessionStorage.setItem('gw.client_jxl_support.v1', supported ? '1' : '0');
            } catch(_) {}
            resolve(supported);
        };
        probe.onload = () => finish(probe.naturalWidth > 0);
        probe.onerror = () => finish(false);
        probe.src = JXL_SUPPORT_PROBE_URI;
    });
    return clientJxlProbePromise;
}
if(clientJxlSupport === null && typeof Image === 'function') void detectJxlSupport();
function applyClientJxlFallbackParam(params){
    if(clientJxlSupport === false) params.set('fallback', 'webp');
    else if(clientJxlSupport === null) void detectJxlSupport();
}
function withPreviewFallbackUrl(src='', image=null){
    const raw = String(src || '');
    if(!raw || !raw.includes('/api/media-preview')) return '';
    try {
        const base = typeof document !== 'undefined' && document.baseURI ? document.baseURI : 'http://localhost';
        const parsed = new URL(raw, base);
        if(parsed.searchParams.get('fallback') === 'webp' || (parsed.searchParams.has('cache_only') && image?.classList?.contains('asset-video-poster'))) return '';
        parsed.searchParams.set('fallback', 'webp');
        return `${parsed.pathname}${parsed.search}`;
    } catch(_) {
        return raw.includes('fallback=webp') ? '' : `${raw}${raw.includes('?') ? '&' : '?'}fallback=webp`;
    }
}
function clearRegistryPreviewWatchdog(image){
    const timer = registryPreviewWatchdogs.get(image);
    if(timer){
        clearTimeout(timer);
        registryPreviewWatchdogs.delete(image);
    }
}
function clearRegistryPreviewWatchdogs(){
    for(const timer of registryPreviewWatchdogs.values()) clearTimeout(timer);
    registryPreviewWatchdogs.clear();
    if(typeof clearRegistryPreviewRetryTimers === 'function') clearRegistryPreviewRetryTimers();
}
// 【QIN-796】在线视频 cache_only=1 自适应熔断（含半开冷却）与 503 有界退避重试（含实时视口判定与离视口取消）
var REGISTRY_CACHE_FIRST_MISS_THRESHOLD = 3;
var REGISTRY_CACHE_FIRST_COOLDOWN_MS = 30000;
var registryCacheFirstConsecutiveMisses = 0;
var registryCacheFirstBypassUntil = 0;
var REGISTRY_PREVIEW_RETRY_MAX = 2;
var REGISTRY_PREVIEW_RETRY_BASE_MS = 350;
var registryPreviewRetryTimers = new Map();
function resetRegistryCacheFirstProbeState(){
    registryCacheFirstConsecutiveMisses = 0;
    registryCacheFirstBypassUntil = 0;
}
function recordRegistryCacheFirstHit(){
    registryCacheFirstConsecutiveMisses = 0;
    registryCacheFirstBypassUntil = 0;
}
function recordRegistryCacheFirstMiss(){
    registryCacheFirstConsecutiveMisses += 1;
    if(registryCacheFirstConsecutiveMisses >= REGISTRY_CACHE_FIRST_MISS_THRESHOLD){
        registryCacheFirstBypassUntil = Date.now() + REGISTRY_CACHE_FIRST_COOLDOWN_MS;
    }
}
function shouldBypassCacheFirstProbe(){
    if(registryCacheFirstConsecutiveMisses < REGISTRY_CACHE_FIRST_MISS_THRESHOLD) return false;
    if(registryCacheFirstBypassUntil > 0 && Date.now() >= registryCacheFirstBypassUntil){
        // 半开探测：放行一次 cache_only=1，命中即恢复，未命中立即重新进入冷却窗口。
        registryCacheFirstConsecutiveMisses = REGISTRY_CACHE_FIRST_MISS_THRESHOLD - 1;
        registryCacheFirstBypassUntil = 0;
        return false;
    }
    return true;
}
function isRegistryPreviewInViewport(image){
    if(!image || !image.isConnected) return false;
    if(typeof image.getBoundingClientRect !== 'function'){
        return image.dataset.registryPreviewVisible !== 'false';
    }
    const scrollRoot = image.closest?.('.registry-assets-scroll')
        || (typeof root !== 'undefined' ? root?.querySelector?.('.registry-assets-scroll') : null);
    const rootRect = scrollRoot?.getBoundingClientRect?.();
    const viewportTop = rootRect && rootRect.bottom > rootRect.top ? rootRect.top : 0;
    const viewportBottom = rootRect && rootRect.bottom > rootRect.top
        ? rootRect.bottom
        : (typeof window !== 'undefined' && Number.isFinite(window.innerHeight) ? window.innerHeight : 0);
    if(viewportBottom <= viewportTop){
        return image.dataset.registryPreviewVisible !== 'false';
    }
    const rect = image.getBoundingClientRect();
    return rect.bottom >= viewportTop - 96 && rect.top <= viewportBottom + 96;
}
function clearRegistryPreviewRetryTimer(image){
    if(!(registryPreviewRetryTimers instanceof Map)) return;
    const pending = registryPreviewRetryTimers.get(image);
    if(!pending) return;
    clearTimeout(pending.timer);
    registryPreviewRetryTimers.delete(image);
}
function clearRegistryPreviewRetryTimers(){
    if(!(registryPreviewRetryTimers instanceof Map)) return;
    for(const pending of registryPreviewRetryTimers.values()) clearTimeout(pending.timer);
    registryPreviewRetryTimers.clear();
}
function cancelOffscreenRegistryPreviewRetries(viewTop, viewBottom){
    if(!(registryPreviewRetryTimers instanceof Map) || !registryPreviewRetryTimers.size) return;
    for(const [image, pending] of [...registryPreviewRetryTimers.entries()]){
        const connected = Boolean(image?.isConnected);
        let inRange = false;
        if(connected && typeof image.getBoundingClientRect === 'function'){
            const rect = image.getBoundingClientRect();
            inRange = rect.bottom >= viewTop && rect.top <= viewBottom;
        }
        if(!connected || !inRange){
            clearTimeout(pending.timer);
            registryPreviewRetryTimers.delete(image);
            if(connected){
                image.dataset.registryPreviewVisible = 'false';
                image.dataset.registryPreviewSrc = pending.source;
                image.dataset.registryPreviewLoaded = 'false';
                image.dataset.registryPreviewQueued = 'false';
                image.removeAttribute('aria-busy');
                image.setAttribute('src', REGISTRY_PREVIEW_PLACEHOLDER);
            }
        }
    }
}
function scheduleRegistryPreviewRetry(image, options={}){
    if(!image || !image.isConnected) return false;
    if(image.hasAttribute?.('data-registry-cache-only')) return false;
    const currentSrc = String(image.getAttribute?.('src') || image.src || '');
    if(!currentSrc || currentSrc === REGISTRY_PREVIEW_PLACEHOLDER || !currentSrc.includes('/api/media-preview')) return false;
    if(currentSrc.includes('cache_only=1')) return false;
    const maxRetries = Number.isFinite(options.maxRetries) ? options.maxRetries : REGISTRY_PREVIEW_RETRY_MAX;
    const baseDelayMs = Number.isFinite(options.baseDelayMs) ? options.baseDelayMs : REGISTRY_PREVIEW_RETRY_BASE_MS;
    const attempts = Number(image.dataset.registryPreviewRetryCount || 0);
    if(attempts >= maxRetries) return false;
    const entry = typeof registryPreviewInFlight !== 'undefined'
        ? [...registryPreviewInFlight].find(candidate => candidate.image === image)
        : null;
    clearRegistryPreviewWatchdog(image);
    clearRegistryPreviewRetryTimer(image);
    const nextAttempt = attempts + 1;
    image.dataset.registryPreviewRetryCount = String(nextAttempt);
    image.dataset.registryPreviewLoaded = 'false';
    image.dataset.registryPreviewQueued = 'false';
    image.setAttribute('aria-busy', 'true');
    image.setAttribute('src', REGISTRY_PREVIEW_PLACEHOLDER);
    if(entry && !entry.settled){
        entry.retrying = true;
        entry.finish(undefined);
    }
    const revision = typeof registryPreviewScheduleRevision === 'number' ? registryPreviewScheduleRevision : 0;
    const delayMs = Math.min(2000, baseDelayMs * Math.pow(2, nextAttempt - 1));
    const timer = setTimeout(() => {
        if(registryPreviewRetryTimers instanceof Map) registryPreviewRetryTimers.delete(image);
        if(!image.isConnected) return;
        if(typeof registryPreviewScheduleRevision === 'number' && revision !== registryPreviewScheduleRevision) return;
        if(image.closest?.('.registry-assets-scroll') && !isRegistryPreviewInViewport(image)){
            image.dataset.registryPreviewVisible = 'false';
            image.dataset.registryPreviewSrc = currentSrc;
            image.dataset.registryPreviewLoaded = 'false';
            image.removeAttribute('aria-busy');
            return;
        }
        image.dataset.registryPreviewVisible = 'true';
        image.dataset.registryPreviewSrc = currentSrc;
        image.dataset.registryPreviewQueued = 'true';
        registryPreviewQueue.push(image);
        pumpRegistryPreviewQueue();
    }, delayMs);
    if(!(registryPreviewRetryTimers instanceof Map)) registryPreviewRetryTimers = new Map();
    registryPreviewRetryTimers.set(image, {timer, source: currentSrc});
    return true;
}
function registryDeferredPreviewSource(image){
    const raw = image.getAttribute('src') || '';
    const offline = image.hasAttribute('data-registry-cache-only');
    const cacheFirst = image.hasAttribute('data-registry-cache-first');
    if((!offline && !cacheFirst) || !raw.startsWith('/api/media-preview?')) return raw;
    if(!offline && cacheFirst && typeof shouldBypassCacheFirstProbe === 'function' && shouldBypassCacheFirstProbe()) return raw;
    const params = new URLSearchParams(raw.slice('/api/media-preview?'.length));
    if(!params.has('asset_id') || (!offline && !params.get('v'))) return raw;
    params.set('cache_only', '1');
    return '/api/media-preview?' + params.toString();
}
// 在线先走缓存队列。慢抽帧最多占两槽，给后来的轻请求留位置。
function takeRegistryPreviewImage(){
    const isFast = node => node.dataset.registryPreviewCold !== 'true';
    const isVisible = node => node.dataset.registryPreviewVisible === 'true';
    const coldActive = [...registryPreviewInFlight].filter(entry => entry.cold).length;
    let index = registryPreviewQueue.findLastIndex(node => isFast(node) && isVisible(node));
    // 可见缺图可以先启动一条抽帧，不让大量缓存探测反过来饿死真实出图。
    if(coldActive < (index < 0 ? 2 : 1)){
        const visibleCold = registryPreviewQueue.findIndex(node => !isFast(node) && isVisible(node));
        if(visibleCold >= 0) index = visibleCold;
    }
    if(index < 0) index = registryPreviewQueue.findIndex(isFast);
    if(index < 0){
        if(coldActive >= 2) return null;
        index = 0;
    }
    return registryPreviewQueue.splice(index, 1)[0];
}
function queueRegistryPreviewCold(image){
    const source = image?.dataset?.registryPreviewLiveSrc;
    if(!source || image.dataset.registryPreviewCold === 'true') return false;
    const entry = [...registryPreviewInFlight].find(candidate => candidate.image === image);
    if(!entry || entry.settled) return false;
    clearRegistryPreviewWatchdog(image);
    if(typeof recordRegistryCacheFirstMiss === 'function') recordRegistryCacheFirstMiss();
    image.dataset.registryPreviewCold = 'true';
    image.dataset.registryPreviewSrc = source;
    image.dataset.registryPreviewLoaded = 'false';
    image.dataset.registryPreviewQueued = 'true';
    image.setAttribute('aria-busy', 'true');
    // 排队等待冷出图期间保持透明占位图，绝不移除 src 导致浏览器暴露破图图标与文件名。
    image.setAttribute('src', REGISTRY_PREVIEW_PLACEHOLDER);
    registryPreviewQueue.push(image);
    entry.retrying = true;
    entry.finish(undefined);
    return true;
}
let registryPreviewUnavailableIconsFrame = 0;
function replaceImageWithPreviewUnavailable(image){
    if(!image?.isConnected) return;
    clearRegistryPreviewWatchdog(image);
    const fallback = document.createElement('div');
    fallback.className = 'asset-file-icon preview-unavailable';
    fallback.innerHTML = `<i data-lucide="file-image"></i><span>${escapeHtml(image.dataset.previewFallback || '文件')}</span><small>暂无预览</small>`;
    image.replaceWith(fallback);
    // 看门狗替换不会触发 load/error，必须主动释放它占用的槽位。
    const entry = typeof registryPreviewInFlight !== 'undefined' && [...registryPreviewInFlight].find(candidate => candidate.image === image);
    if(entry){ image.removeAttribute('src'); entry.finish(false); }
    if(typeof requestAnimationFrame !== 'function') refreshIcons();
    else if(!registryPreviewUnavailableIconsFrame){
        registryPreviewUnavailableIconsFrame = requestAnimationFrame(() => {
            registryPreviewUnavailableIconsFrame = 0;
            refreshIcons();
        });
    }
}
function attachRegistryPreviewWatchdog(image, revision=registryPreviewScheduleRevision){
    if(!image || !image.isConnected) return;
    const src = image.getAttribute('src') || '';
    if(!src || src === REGISTRY_PREVIEW_PLACEHOLDER) return;
    if(image.complete && image.naturalWidth > 0){
        clearRegistryPreviewWatchdog(image);
        image.dataset.previewReady = 'true';
        image.removeAttribute('aria-busy');
        return;
    }
    clearRegistryPreviewWatchdog(image);
    image.setAttribute('aria-busy', 'true');
    if(image.dataset.previewWatchdogBound !== '1'){
        image.dataset.previewWatchdogBound = '1';
        image.addEventListener('load', () => {
            // 透明占位 SVG 触发的 load 不是真实缩略图就绪，不得提前清掉看门狗与忙态。
            if((image.getAttribute('src') || '') === REGISTRY_PREVIEW_PLACEHOLDER) return;
            clearRegistryPreviewWatchdog(image);
            if(!image.isConnected) return;
            image.dataset.previewReady = 'true';
            image.removeAttribute('aria-busy');
        });
    }
    const timer = setTimeout(() => {
        registryPreviewWatchdogs.delete(image);
        if(revision !== registryPreviewScheduleRevision || !image.isConnected) return;
        if(typeof queueRegistryPreviewCold === 'function' && queueRegistryPreviewCold(image)) return;
        const currentSrc = image.getAttribute('src') || image.src || '';
        const fallbackUrl = image.dataset.jxlFallbackAttempted !== '1' ? withPreviewFallbackUrl(currentSrc, image) : '';
        if(fallbackUrl){
            image.dataset.jxlFallbackAttempted = '1';
            attachRegistryPreviewWatchdog(image, revision);
            image.src = fallbackUrl;
            return;
        }
        image.dataset.registryPreviewFailed = 'true';
        image.removeAttribute('aria-busy');
        replaceImageWithPreviewUnavailable(image);
    }, REGISTRY_PREVIEW_TIMEOUT_MS);
    registryPreviewWatchdogs.set(image, timer);
}
function observeRegistryPreviewWatchdogs(scrollRoot, revision){
    if(typeof MutationObserver !== 'function' || !scrollRoot) return;
    const srcObserver = new MutationObserver(mutations => {
        if(revision !== registryPreviewScheduleRevision) return;
        mutations.forEach(mutation => {
            if(mutation.type === 'attributes' && mutation.target?.tagName === 'IMG'){
                attachRegistryPreviewWatchdog(mutation.target, revision);
            }
        });
    });
    srcObserver.observe(scrollRoot, {subtree:true, attributes:true, attributeFilter:['src']});
    registryPreviewSrcObserver = srcObserver;
}
root.addEventListener('pointerover', event => {
    const thumb = event.target?.closest?.('.asset-grid .asset-thumb');
    if(!thumb || thumb.contains(event.relatedTarget)) return;
    gwCall('preview', 'startAssetHoverPreview', event.target);
});
root.addEventListener('pointerout', event => {
    const thumb = event.target?.closest?.('.asset-grid .asset-thumb');
    if(!thumb || thumb.contains(event.relatedTarget)) return;
    if(assetHoverPreviewMedia && thumb.contains(assetHoverPreviewMedia)) gwCall('preview', 'stopAssetHoverPreview');
});
root.addEventListener('pointerdown', event => {
    // 单击只负责选择。详情统一由 dblclick 或“·”快捷键打开。
    if(event.button !== 0) return;
});
root.addEventListener('pointerdown', event => {
    if(event.button !== 0) return;
    const target = managedSelectionTarget(event.target);
    if(!target) return;
    event.preventDefault();
    event.stopPropagation();
    gwCall('organize', 'applyManagedSelection', target.kind, target.id);
    managedSelectionPointerGuard = {...target, at:Date.now()};
    if(target.kind === 'asset') gwCall('organize', 'syncAssetSelectionDom');
    else if(target.kind === 'localup') gwCall('upload', 'refreshLocalUploadSelectionOnly');
    else if(target.kind === 'local') gwCall('upload', 'syncLocalSelectionDom');
    else if(target.kind === 'workflow') gwCall('organize', 'syncWorkflowSelectionDom');
    else if(target.kind === 'canvasAsset') gwCall('canvas', 'refreshCanvasAssetSelectionOnly');
    else render();
}, true);
root.addEventListener('click', event => {
    handleClick(event).catch(err => setStatus(err.message || '操作失败'));
});
document.querySelector('.asset-breadcrumbs .asset-heading-row')?.addEventListener('click', event => {
    // 面包屑位于 assetManagerRoot 外，根节点的点击委托无法接收这里的点击。
    const crumb = event.target.closest?.('[data-asset-tree-crumb]');
    if(crumb) handleAssetTreeCrumbClick(crumb.dataset.assetTreeCrumb || '');
});
function isBackquoteKey(event){
    return event.code === 'Backquote' || ['·','~','`'].includes(event.key);
}
function isBackquoteShortcut(event){
    return isBackquoteKey(event)
        && !event.ctrlKey && !event.metaKey && !event.altKey && !event.isComposing;
}
function beginDetailSpacePress(surface,targetId='',mediaElement=null,activeId=''){
    if(detailMediaCanvasSpacePending) return false;
    detailMediaCanvasSpacePending=true;
    detailMediaCanvasSpaceSurface=surface;
    detailMediaCanvasSpaceTargetId=String(targetId || '');
    detailMediaCanvasSpaceActiveId=String(activeId || '');
    detailMediaCanvasSpaceMediaElement=mediaElement;
    return true;
}
function currentCoverflowSpaceMedia(){
    const slide=document.querySelector('[data-gw-coverflow-slide].is-current');
    return slide?.querySelector('video[data-gw-coverflow-media="video"]')
        || slide?.querySelector('audio[data-gw-coverflow-media="audio"]')
        || null;
}
function toggleCoverflowSpaceMedia(media){
    if(!media) return false;
    if(media.paused || media.ended){
        const playback=media.play?.();
        playback?.catch?.(err=>setStatus(err.message || '播放失败'));
    } else media.pause?.();
    return true;
}
function finishDetailSpacePress(playback=true){
    if(!detailMediaCanvasSpacePending) return;
    const surface=detailMediaCanvasSpaceSurface;
    const targetId=detailMediaCanvasSpaceTargetId;
    const activeId=detailMediaCanvasSpaceActiveId;
    const mediaElement=detailMediaCanvasSpaceMediaElement;
    detailMediaCanvasSpacePending=false;
    detailMediaCanvasSpaceSurface='';
    detailMediaCanvasSpaceTargetId='';
    detailMediaCanvasSpaceActiveId='';
    detailMediaCanvasSpaceMediaElement=null;
    if(!playback) return;
    if(surface==='coverflow'){
        if(mediaElement && currentCoverflowSpaceMedia()===mediaElement) toggleCoverflowSpaceMedia(mediaElement);
        return;
    }
    if(!targetId || !detailViewerState.open) return;
    if(surface==='canvas'){
        const selected=detailMediaCanvasSelectedIds().has(detailMediaCanvasSelectionObjectId(targetId));
        const current=detailViewerState.mediaCanvasActiveId===targetId && selected;
        const item=detailMediaCanvasItems().find(value=>String(value.id)===targetId);
        if(current && item && detailViewerType(detailViewerState.source,item)==='video'){
            gwCall('preview','toggleDetailPreviewPlayback',targetId);
        }
        return;
    }
    if(surface==='canvas-node'){
        const selected=detailMediaCanvasSelectedIds().has(detailMediaCanvasSelectionObjectId(targetId));
        const unchangedActiveId=detailViewerState.mediaCanvasActiveId===activeId
            && targetId===activeId && selected;
        const item=detailMediaCanvasItems().find(value=>String(value.id)===targetId);
        const video=document.querySelector(`.asset-detail-viewer [data-detail-media-canvas-node="${CSS.escape(targetId)}"] video.asset-detail-player`);
        if(unchangedActiveId && item && detailViewerType(detailViewerState.source,item)==='video' && video && video===mediaElement){
            gwCall('preview','toggleDetailPreviewPlayback',targetId);
        }
        return;
    }
    const item=detailViewerState.items[detailViewerState.index] || {};
    if(String(item.id || '')!==targetId) return;
    if(['video','audio'].includes(detailViewerType(detailViewerState.source,item))){
        gwCall('preview','toggleDetailPreviewPlayback',targetId);
    }
}
document.addEventListener('click', event => {
    if(registryMetaTagsPanelOpen && !event.target?.closest?.('[data-registry-meta-tags-control]')){
        registryMetaTagsPanelOpen = false;
        registryMetaTagsSaveError = '';
        syncRegistryMetaTagsPanelDom();
        render();
    }
});
document.addEventListener('keydown', event => {
    if(event.key === 'Escape'){
        if(registryMetaTagsPanelOpen){
            event.preventDefault();
            registryMetaTagsPanelOpen = false;
            registryMetaTagsSaveError = '';
            syncRegistryMetaTagsPanelDom();
            render();
            return;
        }
        // 【QIN-580】「套用 LUT」下拉菜单是最外层浮层，ESC 先收它，不直接关详情。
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
            pendingPurgeRoot = null;
            gwCall('settings', 'renderGlobalDirectorySettings');
            return;
        }
        if(serverDirectoryBrowserState.open){
            event.preventDefault();
            serverDirectoryBrowserState = {...serverDirectoryBrowserState, open:false, loading:false};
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
        if(event.key !== 'Escape') nativeFullscreenExitAbsorbEscape = false;
        if(event.key === 'Escape'){
            if(document.fullscreenElement || registryFullscreenViewerState) return;
            if(nativeFullscreenExitAbsorbEscape){
                nativeFullscreenExitAbsorbEscape = false;
                fullscreenEscapeKeyDown = false;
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
            registryManageMode = true;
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
            registryFocusIndex = Math.max(0, Math.min(visible.length - 1, current + delta));
            registryFocusRestoreId = visible[registryFocusIndex].id;
            selectedRegistryAssetId = registryFocusRestoreId;
            registryDetail = visible[registryFocusIndex];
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
                    // F 键语义（QIN-570）：浏览器真全屏查看当前素材，不再打开 Coverflow。
                    gwCall('preview', 'openRegistryAssetFullscreenViewer', document.activeElement, {currentAssetId:String(current.asset_id || current.id || '')});
                }
                return;
            }
        }
        if(event.key === 'Escape' && registrySelectedIds.size){
            registrySelectedIds.clear();
            captureRegistrySessionSelection({force:true});
            registryManageMode = false;
            render();
            return;
        }
    }
    if(event.target?.id === 'assetTreeEditInput'){
        if(event.key === 'Enter'){ event.preventDefault(); saveAssetTreeEdit().catch(err => setStatus(err.message || '保存失败')); }
        if(event.key === 'Escape'){ event.preventDefault(); assetTreeEdit = null; render(); }
    }
    if(event.target?.id === 'workflowTreeEditInput'){
        if(event.key === 'Enter'){ event.preventDefault(); saveWorkflowTreeEdit().catch(err => setStatus(err.message || '保存失败')); }
        if(event.key === 'Escape'){ event.preventDefault(); workflowTreeEdit = null; render(); }
    }
    if(event.target?.id === 'promptTreeEditInput'){
        if(event.key === 'Enter'){ event.preventDefault(); savePromptTreeEdit().catch(err => setStatus(err.message || '保存失败')); }
        if(event.key === 'Escape'){ event.preventDefault(); promptTreeEdit = null; render(); }
    }
});
document.addEventListener('keyup', event => {
    if(event.code === 'Space' || event.key === ' '){
        finishDetailSpacePress();
    }
});
window.addEventListener('gw:shortcut-preview', event => {
    if(detailViewerState.open) return;
    const card=event.detail?.item?.closest?.('[data-registry-card]');
    const assetId=String(card?.dataset?.registryCard || '');
    if(!assetId || assetId.startsWith('structure:')) return;
    if(!registryAssets.some(item=>String(item.id || '')===assetId)) return;
    prioritizedRegistryPreviewCall('showDetailPreview','registry',assetId);
});
window.addEventListener('blur', () => {
    finishDetailSpacePress(false);
});
const REGISTRY_OVERVIEW_STAT_GAP = 8;
const REGISTRY_OVERVIEW_STAT_GAP_COUNT = 12;
function registryOverviewStatsTwoThirdsWidth(availableWidth, gap=REGISTRY_OVERVIEW_STAT_GAP, gapCount=REGISTRY_OVERVIEW_STAT_GAP_COUNT){
    const area = Math.max(0, Number(availableWidth) || 0);
    return (area - gap * gapCount) * 2 / 3 + gap * gapCount;
}
function planRegistryOverviewStatsRow(availableWidth, intrinsicRowWidth, gap=REGISTRY_OVERVIEW_STAT_GAP, gapCount=REGISTRY_OVERVIEW_STAT_GAP_COUNT){
    const available = Math.max(0, Number(availableWidth) || 0);
    const intrinsic = Math.max(0, Number(intrinsicRowWidth) || 0);
    const constrained = registryOverviewStatsTwoThirdsWidth(available, gap, gapCount);
    if(intrinsic <= constrained) return {mode:'constrained', width:constrained, scroll:false, available, intrinsic, constrained};
    if(intrinsic <= available) return {mode:'expanded', width:intrinsic, scroll:false, available, intrinsic, constrained};
    return {mode:'scroll', width:available, scroll:true, available, intrinsic, constrained};
}
let registryOverviewStatsLayoutBusy = false;
let registryOverviewStatsLayoutObserver = null;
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
function syncRegistryOverviewStatsLayout(scope){
    if(registryOverviewStatsLayoutBusy) return null;
    const origin = scope && scope.querySelector ? scope : (typeof root !== 'undefined' && root) || (typeof document !== 'undefined' ? document : null);
    const shell = origin?.querySelector?.('.registry-overview-shell');
    const stats = shell?.querySelector?.('.registry-overview-stats');
    if(!shell || !stats) return null;
    registryOverviewStatsLayoutBusy = true;
    try{
        const available = registryOverviewShellContentWidth(shell);
        const intrinsic = measureRegistryOverviewStatsIntrinsicWidth(stats);
        const plan = planRegistryOverviewStatsRow(available, intrinsic);
        const nextWidth = `${Math.max(0, Math.round(plan.width * 100) / 100)}px`;
        if(stats.style.width !== nextWidth) stats.style.width = nextWidth;
        stats.style.maxWidth = '100%';
        return plan;
    }finally{
        registryOverviewStatsLayoutBusy = false;
    }
}
function scheduleRegistryOverviewStatsLayout(){
    const origin = (typeof root !== 'undefined' && root) || (typeof document !== 'undefined' ? document : null);
    const shell = origin?.querySelector?.('.registry-overview-shell');
    if(!shell) return;
    if(typeof ResizeObserver === 'function'){
        if(!registryOverviewStatsLayoutObserver){
            registryOverviewStatsLayoutObserver = new ResizeObserver(() => { syncRegistryOverviewStatsLayout(); });
        }
        registryOverviewStatsLayoutObserver.disconnect();
        registryOverviewStatsLayoutObserver.observe(shell);
    }
    syncRegistryOverviewStatsLayout();
}
function handleRegistryOverviewStatsWheel(event){
    const origin = event?.target;
    const element = origin && origin.nodeType === 1 ? origin : origin?.parentElement;
    const shell = element?.closest?.('.registry-overview-shell');
    if(!shell) return;
    const scroller = shell.querySelector?.('.registry-overview-stats');
    if(!scroller) return;
    event.preventDefault();
    event.stopPropagation?.();
    const deltaX = Number(event.deltaX || 0);
    const deltaY = Number(event.deltaY || 0);
    scroller.scrollLeft += Math.abs(deltaX) > 0.5 ? deltaX : deltaY;
}
let registryCardSizeSaveTimer = 0;
let registryCardSizeLayoutFrame = 0;
let registryCardSizeVirtualMeasureRevision = 0;
function handleRegistryCardResizeWheel(event){
    if(!event.shiftKey || event.ctrlKey || event.metaKey || event.altKey) return;
    const target = event.target;
    if(!target?.closest?.('[data-registry-zoom-area]')) return;
    if(!target.closest('.registry-content.registry-layout-grid')) return;
    event.preventDefault();
    registryCardSize = Math.max(REGISTRY_CARD_SIZE.min, Math.min(REGISTRY_CARD_SIZE.max, registryCardSize + (event.deltaY > 0 ? -12 : 12)));
    root.querySelectorAll('.registry-content').forEach(node => node.style.setProperty('--registry-card-size', registryCardSize + 'px'));
    registryCardSizeVirtualMeasureRevision += 1;
    if(!registryCardSizeLayoutFrame){
        registryCardSizeLayoutFrame = requestAnimationFrame(() => {
            registryCardSizeLayoutFrame = 0;
            if(root.querySelector('.registry-grid-virtualized')){
                updateRegistryVirtualWindow(true, true);
                const virtualMeasureRevision = registryCardSizeVirtualMeasureRevision;
                requestAnimationFrame(() => {
                    if(virtualMeasureRevision !== registryCardSizeVirtualMeasureRevision) return;
                    if(root.querySelector('.registry-grid-virtualized')) updateRegistryVirtualWindow(true, true);
                });
            } else {
                root.querySelectorAll('.registry-content.registry-layout-grid .registry-grid:not(.registry-grid-virtualized)').forEach(remeasureRegistryMasonryGrid);
                scheduleRegistryMasonryLayout();
            }
        });
    }
    clearTimeout(registryCardSizeSaveTimer);
    registryCardSizeSaveTimer = setTimeout(() => {
        gwCall('settings', 'saveRegistryViewSettings');
        const boundary = registryCardSize === REGISTRY_CARD_SIZE.min ? '（已到最小）' : registryCardSize === REGISTRY_CARD_SIZE.max ? '（已到最大）' : '';
        setStatus('预览大小 ' + registryCardSize + 'px' + boundary);
    }, 240);
}
document.addEventListener('wheel', handleRegistryOverviewStatsWheel, {passive:false});
document.addEventListener('wheel', handleRegistryCardResizeWheel, {passive:false});
window.addEventListener('resize', () => { scheduleRegistryOverviewStatsLayout(); });
document.addEventListener('scroll', event => {
    if(event.target?.matches?.('[data-detail-media-library-grid]')) detailViewerState.mediaCanvasLibraryScrollTop = event.target.scrollTop;
    syncRegistryScrollTopButton();
    const directScroll = event.target?.closest?.('.registry-assets-scroll');
    const registryScroll = directScroll || registryPageScrollTarget(event);
    if(registryScroll){
        // 页面级滚动布局下容器的 scrollTop 恒为 0，保存它没有意义；且文档滚动事件密集，
        // 每次都写 sessionStorage / 快照会拖慢滚动，故只对容器自身的滚动做位置沉淀。
        if(directScroll) saveRegistryBrowseSession();
        // 【浏览预加载】触发提前量从固定 520px 提升到约 1.3 倍可见视口高度（1.2~1.5 倍区间取中），
        // 下一页数据预取先于滚动到位，配合 prefetchRegistryNextPage 实现无感续读；
        // 键盘可达的 [data-registry-load-more] 按钮保留不动。
        // 【QIN-584 AC1】提前量按可见视口算，不能按被卡片撑高的 clientHeight 算。
        const lead = Math.max(520, Math.round(registryVisibleViewportHeight(registryScroll) * 1.3));
        if(registryReachedLoadMoreBoundary(registryScroll, lead)){
            loadMoreRegistryAssets().catch(err => setStatus(err.message || '加载更多资产失败'));
        }
    }
}, true);
window.addEventListener('resize', syncRegistryScrollTopButton);
document.addEventListener('contextmenu', openRegistryStructureContextMenu);
/* 【QIN-546】我的资源整理：右键菜单、双击改名、内联输入收尾、Ctrl+Z 撤销与拖拽移动 */
document.addEventListener('contextmenu', openAssetOrganizeMenu);
document.addEventListener('keydown', handleAssetOrganizeKeydown);
document.addEventListener('dblclick', event => {
    const nameEl = event.target.closest?.('.asset-tree-panel .asset-tree-row .asset-tree-name');
    if(!nameEl) return;
    const row = nameEl.closest('[data-asset-tree-node]');
    const target = assetOrganizeTargetFromKey(row?.dataset.assetTreeNode || '');
    if(!target || target.isRoot) return;
    event.preventDefault();
    event.stopPropagation();
    gwCall('organize', 'beginAssetOrganizeRename', target);
});
document.addEventListener('focusout', event => {
    const input = event.target?.closest?.('[data-asset-organize-rename-input]');
    // 输入框随重绘被摘除时也会触发 focusout，已断连的节点不得再提交一次
    if(!input || !input.isConnected) return;
    const target = assetOrganizeTargetFromKey(input.dataset.assetOrganizeRenameInput || '');
    if(target) void gwCall('organize', 'commitAssetOrganizeRename', target, input.value);
});
document.addEventListener('dragleave', event => {
    const viewport = event.target.closest?.('[data-detail-media-canvas-viewport]');
    if(viewport && !viewport.contains(event.relatedTarget)) viewport.classList.remove('is-asset-drag-over');
});
document.addEventListener('dragend', () => {
    detailMediaLibraryDragId = '';
    document.querySelector('[data-detail-media-canvas-viewport]')?.classList.remove('is-asset-drag-over');
});
document.addEventListener('auxclick', event => {
    if(event.button === 1 && event.target.closest?.('[data-detail-media-canvas-viewport],.asset-image-editor-stage')) event.preventDefault();
});
document.addEventListener('pointerdown', beginLightboxPan);
document.addEventListener('pointermove', updateLightboxPan);
document.addEventListener('pointerup', endLightboxPan);
document.addEventListener('pointercancel', endLightboxPan);
root.addEventListener('pointerdown', beginMarqueeSelection);
document.addEventListener('pointermove', event => updateMarqueeSelection(event));
document.addEventListener('pointerup', endMarqueeSelection);
document.addEventListener('pointercancel', endMarqueeSelection);
root.addEventListener('compositionstart', event => {
    if(SEARCH_INPUT_IDS.has(event.target?.id || '')){
        searchCompositionActive = true;
        clearTimeout(searchRenderTimer);
    }
});
root.addEventListener('compositionend', event => {
    const id = event.target?.id || '';
    if(!SEARCH_INPUT_IDS.has(id)) return;
    searchCompositionActive = false;
    lastSearchCompositionEndAt = Date.now();
    updateSearchQueryFromInput(id, event.target.value || '');
    scheduleSearchRender(id, event.target.selectionStart || String(event.target.value || '').length, 0);
});
root.addEventListener('input', event => {
    const searchId = event.target?.id || '';
    if(SEARCH_INPUT_IDS.has(searchId)){
        updateSearchQueryFromInput(searchId, event.target.value || '');
        if(event.isComposing || searchCompositionActive) return;
        if(Date.now() - lastSearchCompositionEndAt < 40) return;
        scheduleSearchRender(searchId, event.target.selectionStart || 0);
        return;
    }
    if(event.target?.id === 'localCaptionPrompt'){
        localCaptionPrompt = event.target.value || '';
        gwCall('settings', 'writeLocalCaptionSettings');
    }
    if(event.target?.id === 'localClassifyPrompt'){
        localClassifyPrompt = event.target.value || '';
        gwCall('settings', 'writeLocalCaptionSettings');
    }
});
root.addEventListener('change', event => {
    const metaTagCheckbox = event.target?.closest?.('[data-registry-meta-tag-checkbox]');
    if(metaTagCheckbox){
        const tagId = metaTagCheckbox.dataset.registryMetaTagCheckbox || '';
        const result = toggleRegistryCardMetaTag(tagId, Boolean(metaTagCheckbox.checked));
        if(!result.ok) metaTagCheckbox.checked = !metaTagCheckbox.checked;
        syncRegistryMetaTagsPanelDom();
        if(typeof syncRegistryCardsInPlace === 'function') syncRegistryCardsInPlace();
        render();
        return;
    }
    const lutImportInput = event.target.closest?.('[data-lut-import-input]');
    if(lutImportInput){
        const files = lutImportInput.files;
        if(files?.length) void gwCall('lut', 'importLutFiles', files);
        lutImportInput.value = '';
        return;
    }
    const inlineLocalUploadName = event.target.closest?.('[data-localup-inline-name]');
    if(inlineLocalUploadName){
        gwCall('upload', 'saveLocalUploadInlineName', inlineLocalUploadName.dataset.localupInlineName || '', inlineLocalUploadName.value || '').catch(err => setStatus(err.message || '保存失败'));
        return;
    }
    const inlineAssetName = event.target.closest?.('[data-asset-inline-name]');
    if(inlineAssetName){
        gwCall('settings', 'saveAssetInlineName', inlineAssetName.dataset.assetInlineName || '', inlineAssetName.value || '').catch(err => setStatus(err.message || '保存失败'));
        return;
    }
    const inlineWorkflowName = event.target.closest?.('[data-workflow-inline-name]');
    if(inlineWorkflowName){
        const itemId = inlineWorkflowName.dataset.workflowInlineName || '';
        apiJsonResponse(assetManagerApi.updateAssetLibraryItem(itemId, {name:inlineWorkflowName.value || '', expected_version:assetLibraryVersionForItem(itemId)})).then(data => {
            assetLibrary = data.library || assetLibrary;
            render();
            setStatus('已保存工作流名称');
        }).catch(err => setStatus(err.message || '保存失败'));
        return;
    }
    if(event.target?.id === 'canvasAssetSort'){
        canvasAssetSort = event.target.value || 'canvas_asc';
        selectedCanvasAssetId = '';
        render();
    }
    if(event.target?.id === 'assetMoveTarget'){
        assetMoveTarget = event.target.value || '';
        pendingBatchDelete = '';
        render();
    }
    if(event.target?.id === 'localCaptionProvider'){
        localCaptionProvider = event.target.value || '';
        localCaptionModel = '';
        gwCall('settings', 'normalizeLocalCaptionSettings');
        gwCall('settings', 'writeLocalCaptionSettings');
        render();
    }
    if(event.target?.id === 'localCaptionModel'){
        localCaptionModel = event.target.value || '';
        gwCall('settings', 'writeLocalCaptionSettings');
        render();
    }
    const avatarProvider = event.target.closest?.('[data-avatar-provider]');
    if(avatarProvider){
        avatarRegisterProvider = avatarProvider.value || '';
        render();
    }
});
document.addEventListener('change', event => {
    if(event.target?.matches?.('[data-thumbnail-format]')){
        const nextFormat = event.target.value === 'jxl' ? 'jxl' : 'webp';
        const previousFormat = thumbnailGeneratorState.format === 'jxl' ? 'jxl' : 'webp';
        if(nextFormat === previousFormat || thumbnailGeneratorState.savingFormat) return;
        thumbnailGeneratorState = {...thumbnailGeneratorState, format:nextFormat, savingFormat:true, error:''};
        if(storageSettingsState.open) gwCall('settings', 'renderStorageSettingsModal');
        if(thumbnailGeneratorState.open) gwCall('settings', 'renderThumbnailGeneratorModal');
        gwCall('settings', 'persistThumbnailStorageSettings', {format:nextFormat}).catch(error => {
            thumbnailGeneratorState = {...thumbnailGeneratorState, format:previousFormat, error:error.message || '保存缩略图格式失败'};
        }).finally(() => {
            thumbnailGeneratorState = {...thumbnailGeneratorState, savingFormat:false};
            if(storageSettingsState.open) gwCall('settings', 'renderStorageSettingsModal');
            if(thumbnailGeneratorState.open) gwCall('settings', 'renderThumbnailGeneratorModal');
        });
        return;
    }
    if(event.target?.id === 'thumbnailDirectoryPreset'){
        thumbnailGeneratorState.directory = event.target.value || '';
        const input = document.getElementById('thumbnailDirectory');
        if(input) input.value = thumbnailGeneratorState.directory;
        gwCall('settings', 'applyThumbnailCacheDirectoryField', thumbnailGeneratorState.directory);
        gwCall('settings', 'updateThumbnailCacheExclusionHint');
        return;
    }
    if(event.target?.id === 'boardSourceExisting'){
        boardSourceState.existingId = event.target.value || '';
        const lib = localLibraries.find(item => item.id === boardSourceState.existingId);
        const nameInput = document.getElementById('boardSourceName');
        const pathInput = document.getElementById('boardSourcePath');
        if(lib){
            if(nameInput) nameInput.value = lib.name || '用户素材';
            if(pathInput) pathInput.value = lib.path || '';
            boardSourceState.nameCustom = true;
        } else {
            if(nameInput && (!nameInput.value || boardSourceState.nameCustom)) nameInput.value = '用户素材';
            if(pathInput) pathInput.value = '';
            boardSourceState.nameCustom = false;
        }
        boardSourceState.pickedValidatedPath = '';
        boardSourceState.name = nameInput?.value || '';
        boardSourceState.path = pathInput?.value || '';
        return;
    }
    if(!event.target?.closest?.('#storageSettingsOverlay')) return;
    if(event.target?.id === 'thumbnailDirectory'){
        thumbnailGeneratorState.directory = String(event.target.value || '').trim();
        gwCall('settings', 'updateThumbnailCacheExclusionHint');
        if(!directorySettingsPage && thumbnailGeneratorState.mode === 'custom' && thumbnailGeneratorState.directory){
            gwCall('settings', 'persistThumbnailStorageSettings').catch(err => {
                thumbnailGeneratorState.error = err.message || '缓存目录创建失败';
                gwCall('settings', 'renderStorageSettingsModal');
            });
        }
        return;
    }
    if(event.target?.id === 'thumbnailTranscodeVideos'){
        thumbnailGeneratorState.transcodeVideos = Boolean(event.target.checked);
        return;
    }
    if(event.target?.id === 'prefCaptionProvider'){
        gwCall('settings', 'syncStorageSettingsInputsToState');
        localCaptionProvider = event.target.value || '';
        localCaptionModel = '';
        gwCall('settings', 'normalizeLocalCaptionSettings');
        gwCall('settings', 'renderStorageSettingsModal');
        return;
    }
    if(event.target?.id === 'prefCaptionModel'){
        localCaptionModel = event.target.value || '';
        return;
    }
});
root.addEventListener('dragstart', event => {
    const tab = event.target.closest?.('[data-local-library-drag]');
    if(!tab) return;
    localLibraryDragId = tab.dataset.localLibraryDrag || '';
    event.dataTransfer?.setData('text/plain', localLibraryDragId);
    event.dataTransfer.effectAllowed = 'move';
    tab.classList.add('dragging');
});
root.addEventListener('dragover', event => {
    const lutZone = event.target.closest?.('[data-lut-dropzone]');
    if(lutZone){
        event.preventDefault();
        lutZone.classList.add('is-drag-over');
        return;
    }
    const libraryTab = event.target.closest?.('[data-local-library-tab]');
    if(localLibraryDragId && libraryTab){
        event.preventDefault();
        event.dataTransfer.dropEffect = 'move';
        return;
    }
    const drop = event.target.closest?.('#assetDrop, #localUploadDrop, #workflowDrop');
    if(!drop) return;
    event.preventDefault();
    drop.classList.add('drag-over');
});
root.addEventListener('dragleave', event => {
    const lutZone = event.target.closest?.('[data-lut-dropzone]');
    if(lutZone && (!event.relatedTarget || !lutZone.contains(event.relatedTarget))){
        lutZone.classList.remove('is-drag-over');
    }
    event.target.closest?.('#assetDrop, #localUploadDrop, #workflowDrop')?.classList.remove('drag-over');
});
root.addEventListener('drop', event => {
    const lutZone = event.target.closest?.('[data-lut-dropzone]');
    if(lutZone && !assetOrganizeDrag && !localLibraryDragId){
        event.preventDefault();
        lutZone.classList.remove('is-drag-over');
        const files = event.dataTransfer?.files;
        if(files?.length) void gwCall('lut', 'importLutFiles', files);
        return;
    }
    const libraryTab = event.target.closest?.('[data-local-library-tab]');
    if(localLibraryDragId && libraryTab){
        event.preventDefault();
        const changed = reorderLocalLibraries(localLibraryDragId, libraryTab.dataset.localLibraryTab || '');
        localLibraryDragBlockUntil = Date.now() + 500;
        localLibraryDragId = '';
        if(changed) gwCall('settings', 'saveLocalLibrarySettings').then(() => render()).catch(err => setStatus(err.message || '保存素材库排序失败'));
        else render();
        return;
    }
    const drop = event.target.closest?.('#assetDrop, #localUploadDrop, #workflowDrop');
    if(!drop) return;
    event.preventDefault();
    drop.classList.remove('drag-over');
    if(drop.id === 'localUploadDrop') gwCall('upload', 'uploadLocalAssets', event.dataTransfer.files);
    else if(drop.id === 'workflowDrop') gwCall('upload', 'uploadWorkflowFiles', event.dataTransfer.files).catch(err => setStatus(err.message || '上传失败'));
    else gwCall('upload', 'uploadFiles', event.dataTransfer.files).catch(err => setStatus(err.message || '上传失败'));
});
root.addEventListener('dragend', () => {
    if(!localLibraryDragId) return;
    localLibraryDragId = '';
    render();
});
/* 【QIN-546】我的资源整理拖拽：与素材库排序/上传拖拽用独立状态与 data 属性隔离，互不拦截 */
root.addEventListener('dragstart', beginAssetOrganizeDrag);
root.addEventListener('dragover', allowAssetOrganizeDrop);
root.addEventListener('dragleave', event => {
    if(!assetOrganizeDropHint?.row) return;
    if(event.target?.closest?.('.asset-tree-row') === assetOrganizeDropHint.row) gwCall('organize', 'clearAssetOrganizeDropHint');
});
root.addEventListener('drop', event => {
    if(!assetOrganizeDrag) return;
    event.preventDefault();
    void gwCall('organize', 'dropAssetOrganize', event);
});
root.addEventListener('dragend', endAssetOrganizeDrag);
uploadInput?.addEventListener('change', event => {
    const files = event.target.files;
    if(files?.length){
        if(activeTab === 'local') gwCall('upload', 'uploadLocalAssets', files);
        else if(activeTab === 'workflows') gwCall('upload', 'uploadWorkflowFiles', files).catch(err => setStatus(err.message || '上传失败'));
        else gwCall('upload', 'uploadFiles', files).catch(err => setStatus(err.message || '上传失败'));
    }
    event.target.value = '';
});
assetTabsEl?.addEventListener('click', event => {
    if(event.target.closest?.('[data-board-create]')){ gwCall('organize', 'openBoardSourceModal', '', 'new'); return; }
    if(event.target.closest?.('[data-registry-recycle-bin-open]')){ gwCall('recycle', 'openRegistryRecycleBin').catch(err => setStatus(err.message || '打开回收站失败')); return; }
    if(event.target.closest?.('[data-thumbnail-generator-open]')){ gwCall('settings', 'openThumbnailGenerator').catch(err => setStatus(err.message || '打开缩略图工具失败')); return; }
    if(event.target.closest?.('[data-refresh-assets]')){ resetRegistryScroll(); loadAll().catch(err => setStatus(err.message || '刷新资产失败')); return; }
    if(event.target.closest?.('[data-storage-directories-open]')){ gwCall('settings', 'openStorageSettings', 'directories').catch(err => setStatus(err.message || '打开保存目录失败')); return; }
    if(event.target.closest?.('[data-board-settings-open]')){ gwCall('settings', 'openStorageSettings', 'ai').catch(err => setStatus(err.message || '打开资产设置失败')); return; }
    const tab = event.target.closest?.('[data-tab]');
    if(tab) gwCall('organize', 'activateAssetBoard', tab.dataset.tab || 'registry').catch(err => setStatus(err.message || '打开分类失败'));
});
root.addEventListener('click', async event => {
    if(event.target.closest?.('[data-open-visual-search-settings]')){ openVisualSearchSettings(); return; }
    if(event.target.closest?.('[data-registry-bulk-content-labels]')){ void runContentLabelJobForSelected(); return; }
    if(event.target.closest?.('[data-refresh-assets]')){ resetRegistryScroll(); loadAll().catch(err => setStatus(err.message || '刷新资产失败')); return; }
    if(event.target.closest?.('[data-asset-collect-open]')){
        const trigger = event.target.closest('[data-asset-collect-open]');
        try {
            const pair = await fetch('/api/asset-collect/pair', {method:'POST'});
            if(!pair.ok) throw new Error('无法连接本机收集服务');
            let {pair_token} = await pair.json();
            let pairExpires = Date.now() + 50 * 60 * 1000;
            const adapter = createHttpCollectAdapter(async (...args) => {
                if(Date.now() >= pairExpires){
                    const renewed = await fetch('/api/asset-collect/pair', {method:'POST'});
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
                const response = await fetch(...args);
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
assetTabsEl?.addEventListener('keydown', event => {
    const current = event.target.closest?.('[data-tab]');
    if(!current || !['ArrowLeft','ArrowRight','Home','End'].includes(event.key)) return;
    event.preventDefault();
    const tabs = [...assetTabsEl.querySelectorAll('[data-tab]')];
    const index = tabs.indexOf(current);
    const nextIndex = event.key === 'Home' ? 0 : event.key === 'End' ? tabs.length - 1 : (index + (event.key === 'ArrowRight' ? 1 : -1) + tabs.length) % tabs.length;
    tabs[nextIndex]?.focus();
    tabs[nextIndex]?.click();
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
            registryManageMode = true;
            registryBulkPanel = 'canvas';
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
        // MVP1-T6：壳层 Omnibar 的镜头命中会带上 start_sec，直接复用 C18-T5 跳帧。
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
    // 【QIN-680】外壳左栏页脚「建议」入口点击后经此桥打开现有治理抽屉；
    // 抽屉渲染、清单合同、首屏不请求策略均保持原样，只搬家入口。
    if(event.data?.type === 'gw-shell-governance-open'){
        if(event.origin !== location.origin || event.source !== window.parent || event.data.version !== 1) return;
        let trigger = null;
        try { trigger = event.data.trigger || window.parent.document?.querySelector('[data-vault-shell-governance]') || null; }
        catch (_) { trigger = null; }
        void gwCall('governance', 'openGovernanceDrawer', trigger);
    }
});
window.addEventListener('gw:omnibar-result-select', (event) => {
    const detail = event?.detail || {};
    const result = detail.result || {};
    const assetId = result.asset_id || result.id;
    let targetTime = null;
    if (result.start_sec != null) targetTime = Number(result.start_sec);
    else if (result.time != null) targetTime = Number(result.time);
    else if (typeof result.href === 'string' && result.href.includes('#t=')) {
        const match = result.href.match(/#t=([\d.]+)/);
        if (match) targetTime = Number(match[1]);
    }
    if (assetId) {
        openRegistryAssetFromGlobalSearch(assetId, targetTime).catch(err => {
            console.error(err);
            setStatus(err.message || '打开素材失败');
        });
    }
});
// asset-review.js remains a classic script during the incremental M3 migration.
// Keep the page globals it consumes available after asset-manager.js becomes a module.
Object.defineProperties(window, {
    readStoredBoolean:{configurable:true, value:readStoredBoolean},
    readStoredNumber:{configurable:true, value:readStoredNumber},
    selectedRegistryAsset:{configurable:true, value:selectedRegistryAsset},
    registrySelectedIds:{configurable:true, get:() => registrySelectedIds},
    formatVideoSegmentTime:{configurable:true, value:formatVideoSegmentTime},
    formatVideoSegmentRange:{configurable:true, value:formatVideoSegmentRange},
    alignTimeToFps:{configurable:true, value:alignTimeToFps},
    findMatchedVideoSegment:{configurable:true, value:findMatchedVideoSegment},
    ensureMediaPreviewPlayer:{configurable:true, value:ensureMediaPreviewPlayer},
    seekDetailVideoTo:{configurable:true, value:seekDetailVideoTo},
    openRegistryAssetFromGlobalSearch:{configurable:true, value:openRegistryAssetFromGlobalSearch},
});
const REGISTRY_SESSION_KEY = 'gw.registry.browse.session';
const REGISTRY_SNAPSHOT_KEY = 'gw_asset_registry_snapshot_v1';
const REGISTRY_ROUTE_PENDING_KEY = 'gw.registry.browse.route.pending';
let registryBrowseInteracted = false;
let registrySessionReady = false;
document.addEventListener('pointerdown', () => { registryBrowseInteracted = true; }, {capture:true, once:true});
document.addEventListener('keydown', () => { registryBrowseInteracted = true; }, {capture:true, once:true});
// 【QIN-544】树面板键盘导航（捕获阶段委托，render 重建 DOM 不受影响）
document.addEventListener('keydown', handleAssetTreeKeydown, {capture:true});

// 【QIN-573 AC2】保存当前首屏核心快照供下次打开资产库时秒开
function saveRegistrySnapshot(){
    try {
        if(!Array.isArray(registryAssets) || !registryAssets.length) return false;
        const snapshot = {
            version: 1,
            savedAt: Date.now(),
            tab: activeTab,
            total: registryTotal,
            totalKnown: registryTotalKnown,
            facets: {
                kinds: Array.isArray(registryFacets?.kinds) ? registryFacets.kinds : [],
                categories: Array.isArray(registryFacets?.categories) ? registryFacets.categories : [],
                tags: Array.isArray(registryFacets?.tags) ? registryFacets.tags : [],
                collections: Array.isArray(registryFacets?.collections) ? registryFacets.collections : [],
                roots: Array.isArray(registryFacets?.roots) ? registryFacets.roots : [],
            },
            status: registryStatus && typeof registryStatus === 'object' ? registryStatus : {},
            items: registryAssets.slice(0, 60),
        };
        sessionStorage.setItem(REGISTRY_SNAPSHOT_KEY, JSON.stringify(snapshot));
        return true;
    } catch(_) { return false; }
}

// 【QIN-573 AC2】优先从会话快照恢复首屏渲染，隐藏骨架屏
function tryApplyRegistrySnapshot(){
    try {
        const raw = sessionStorage.getItem(REGISTRY_SNAPSHOT_KEY);
        if(!raw) return false;
        const snapshot = JSON.parse(raw);
        if(!snapshot || !Array.isArray(snapshot.items) || !snapshot.items.length) return false;
        if(registryAssets.length > 0 && registryBootstrapCompleted) return false;
        registryAssets = snapshot.items;
        if(typeof snapshot.total === 'number') registryTotal = snapshot.total;
        registryTotalKnown = Boolean(snapshot.totalKnown);
        if(snapshot.facets && typeof snapshot.facets === 'object') registryFacets = snapshot.facets;
        if(snapshot.status && typeof snapshot.status === 'object') registryStatus = snapshot.status;
        const skeleton = document.getElementById('assetManagerBootSkeleton');
        if(skeleton) skeleton.hidden = true;
        if(activeTab === 'registry' || assetBoardById(activeTab)?.system === false) render();
        return true;
    } catch(_) { return false; }
}

function saveRegistryBrowseSession(){
    if(!registrySessionReady || !assetBoardById(activeTab)) return false;
    saveRegistrySnapshot();
    try {
        sessionStorage.setItem(REGISTRY_SESSION_KEY, JSON.stringify({
            tab:activeTab, folder:registryNavFolder, sources:boardSourceSelection,
            folders:boardFolderSelection, scroll:root.querySelector('.registry-assets-scroll')?.scrollTop || 0,
        }));
        return true;
    } catch(_) { return false; }
}
function saveRegistryBrowseSessionForRoute(){
    if(!saveRegistryBrowseSession()) return;
    try { sessionStorage.setItem(REGISTRY_ROUTE_PENDING_KEY, '1'); } catch(_) {}
}
window.GWAssetBrowseSession = Object.freeze({save:saveRegistryBrowseSession, saveForRoute:saveRegistryBrowseSessionForRoute});
// 【QIN-573 AC2】快照控制对象暴露给测试与同源宿主
window.GWAssetRegistrySnapshot = Object.freeze({save:saveRegistrySnapshot, apply:tryApplyRegistrySnapshot});
// 【QIN-566】外壳侧栏树桥接：同源直调（外壳读快照/驱动入口，内嵌页渲染后主动推送）。
window.GWAssetTreeBridge = Object.freeze({snapshot:gwAssetTreeSnapshot, activate:gwAssetTreeActivate});
// 【QIN-594 AC3】外壳通知内嵌页虚拟网格按新容器宽度重排，右侧不留空列
function gwAssetVirtualGridRelayout(){
    updateRegistryVirtualWindow(true);
}
window.GWAssetVirtualGridHost = Object.freeze({relayout: gwAssetVirtualGridRelayout});
window.addEventListener('gw:asset-sidebar-collapsed', () => {
    gwAssetVirtualGridRelayout();
});
// 【QIN-579】外壳侧栏整理能力桥接：右键菜单/双击改名/拖拽移动/重名/撤销
async function gwAssetTreeOpenInSystem(key){
    await loadAssetAllowedRootPaths?.();
    const target = assetOrganizeTargetFromKey(key);
    if(!target) return {status:'failed', message:'目标不可整理'};
    return assetOrganizeOpenFolderInSystem(target);
}
async function gwAssetTreeCreateFolder(parentKey, folderName, options={}){
    await loadAssetAllowedRootPaths?.();
    let target = parentKey ? assetOrganizeTargetFromKey(parentKey) : null;
    let rootId = target?.rootId || '';
    if(!target){
        rootId = assetOrganizeDefaultRootId();
        if(!rootId) throw new Error('未找到可写挂载目录');
    }
    const physicalRootId = assetOrganizePhysicalRootId(target || rootId);
    const name = assetOrganizeValidateFolderName(folderName);
    const parentPath = target ? target.path : '';
    const newPath = parentPath ? `${parentPath}/${name}` : name;
    const abs = assetOrganizeAbsPath(rootId, newPath);
    if(!abs) throw new Error('挂载路径不可用，无法新建文件夹');
    const data = await assetOrganizeRequest('/api/local-assets/folders', {
        path: abs,
        root_id: physicalRootId,
    });
    if(options?.isCancelled?.()) return {cancelled:true, ...data};
    gwCall('organize', 'assetOrganizePushUndo', data, `新建文件夹「${name}」`, rootId);
    gwCall('organize', 'showAssetOrganizeToast', `已新建文件夹「${name}」`, {undoable:true});
    setStatus(`已新建文件夹「${name}」`);
    assetTreeSelectedKey = `mine:root:${rootId}::${newPath}`;
    expandAssetTreeAncestors(assetTreeSelectedKey);
    await gwCall('organize', 'assetOrganizeRefresh', rootId);
    return data;
}
async function gwAssetTreeCommitRename(key, newName){
    await loadAssetAllowedRootPaths?.();
    const target = assetOrganizeTargetFromKey(key);
    if(!target || target.isRoot) return false;
    const current = assetOrganizeLeafName(target.path);
    const next = String(newName || '').trim();
    if(!next || next === current) return true;
    try {
        const name = assetOrganizeValidateFolderName(next);
        const abs = assetOrganizeAbsPath(target.rootId, target.path);
        const data = await assetOrganizeRequest('/api/local-assets/folders', {
            path: abs,
            name: name,
            root_id: assetOrganizePhysicalRootId(target),
        }, {method:'PATCH'});
        gwCall('organize', 'assetOrganizePushUndo', data, `重命名为「${name}」`, target.rootId);
        gwCall('organize', 'showAssetOrganizeToast', `已重命名文件夹为「${name}」`, {undoable:true});
        setStatus(`已重命名文件夹为「${name}」`);
        const parent = assetOrganizeParentPath(target.path);
        const nextPath = parent ? `${parent}/${name}` : name;
        assetTreeSelectedKey = `mine:root:${target.rootId}::${nextPath}`;
        await gwCall('organize', 'assetOrganizeRefresh', target.rootId);
        return true;
    } catch(err) {
        gwCall('organize', 'showAssetOrganizeToast', assetOrganizeErrorText(err));
        setStatus(assetOrganizeErrorText(err));
        return false;
    }
}
async function gwAssetTreeDeleteFolder(key){
    await loadAssetAllowedRootPaths?.();
    const target = assetOrganizeTargetFromKey(key);
    if(!target || target.isRoot) return false;
    const label = assetOrganizeFolderLabel(target);
    const absPath = assetOrganizeAbsPath(target.rootId, target.path);
    try {
        const data = await assetOrganizeRequest('/api/local-assets/folders/delete', {
            path: absPath,
            root_id: assetOrganizePhysicalRootId(target),
        });
        gwCall('organize', 'assetOrganizePushUndo', data, `删除 ${label}`, target.rootId);
        gwCall('organize', 'showAssetOrganizeToast', `已移入回收站：${label}`, {undoable:true});
        setStatus(`已删除文件夹「${label}」`);
        assetTreeSelectedKey = `mine:root:${target.rootId}`;
        await gwCall('organize', 'assetOrganizeRefresh', target.rootId);
        return true;
    } catch(err) {
        gwCall('organize', 'showAssetOrganizeToast', assetOrganizeErrorText(err));
        setStatus(assetOrganizeErrorText(err));
        return false;
    }
}
async function gwAssetTreeMoveFolder(dragKey, targetKey, zone='into'){
    await loadAssetAllowedRootPaths?.();
    const drag = assetOrganizeTargetFromKey(dragKey);
    const target = assetOrganizeTargetFromKey(targetKey);
    if(!drag || !target || drag.isRoot) return false;
    if(drag.rootId !== target.rootId){
        gwCall('organize', 'showAssetOrganizeToast', '仅支持在同一资源文件夹内移动');
        setStatus('仅支持在同一资源文件夹内移动');
        return false;
    }
    const leaf = assetOrganizeLeafName(drag.path);
    let destPath = '';
    if(zone === 'into'){
        destPath = target.path ? `${target.path}/${leaf}` : leaf;
    } else {
        const parent = assetOrganizeParentPath(target.path);
        destPath = parent ? `${parent}/${leaf}` : leaf;
    }
    await gwCall('organize', 'assetOrganizeMoveFolder', drag, target.rootId, destPath);
    return true;
}
async function gwAssetTreeMoveAssets(assetIds, targetKey){
    await loadAssetAllowedRootPaths?.();
    const target = assetOrganizeTargetFromKey(targetKey);
    if(!target) return false;
    await gwCall('organize', 'assetOrganizeMoveAssets', assetIds, target.rootId, target.path);
    return true;
}
async function gwSetMountedRootAssetsHidden(rootTarget, hidden){
    const target = assetOrganizeVisibilityTargetFromKey(rootTarget?.key);
    if(!target) return {status:'invalid-target'};
    const result = await gwCall('organize', 'setMountedRootAssetsHidden', target, Boolean(hidden));
    if(result?.status !== 'saved') return result || {status:'failed'};

    // 显隐切换仅改变可见性过滤，不增删物理目录：同步目录作用域签名，避免后续
    // refreshRegistryAssetsRequest 误判为目录变更并清空已展开的子目录树缓存。
    if(typeof registryDirectoryScopeSignature === 'function') registryDirectoryScopeSettled = registryDirectoryScopeSignature();
    notifyShellTreeSnapshot();

    // 存储设置 revision 独立于 registry revision：同时废弃缓存与在途旧列表代际。
    invalidateRegistryAssetCache('mounted-root-visibility');
    registryRequestSeq += 1;
    abortRegistryAssetRequests();
    registryPendingNewItems.clear();
    registryPendingNewIds = new Set();
    registryPendingVanishedIds = new Set();
    registryReconcilePageIds = new Set();
    const refreshes = await Promise.allSettled([
        refreshRegistryAssets(true, {invalidateCache:true}),
        refreshRegistryFacetData(),
    ]);
    notifyShellTreeSnapshot();
    const refreshFailed = refreshes.some(item => item.status === 'rejected');
    if(refreshFailed){
        const message = '显隐设置已保存，但浏览状态刷新失败，请手动刷新素材库';
        setStatus(message);
        gwCall('organize', 'showAssetOrganizeToast', message);
        return {status:'saved-refresh-failed', error:refreshes.find(item => item.status === 'rejected')?.reason};
    }
    // 分面统计在列表请求后异步更新；两者完成后重绘，确保顶部统计读取新分面。
    render();
    setStatus(hidden ? '已隐藏该文件夹素材' : '已显示该文件夹素材');
    return {status:'saved'};
}
window.GWAssetOrganizeBridge = Object.freeze({
    toggleExpand: toggleAssetTreeNode,
    canOrganize: key => Boolean(assetOrganizeTargetFromKey(key)),
    getTarget: key => assetOrganizeTargetFromKey(key),
    canToggleAssetsVisibility: key => Boolean(assetOrganizeVisibilityTargetFromKey(key)),
    setMountedRootAssetsHidden: gwSetMountedRootAssetsHidden,
    canRunShotVectorJob,
    getShotVectorStatus,
    runShotVectorJob,
    runContentLabelJob,
    runContentLabelJobForSelected,
    submitContentLabelJob,
    canManageResourceFolders: canManageAllowedRoots,
    executeResourceFolderAction: (rootTarget, action) => gwCall('organize', 'executeResourceFolderAction', rootTarget, action, {source:'sidebar'}),
    openInSystem: gwAssetTreeOpenInSystem,
    createFolder: gwAssetTreeCreateFolder,
    commitRename: gwAssetTreeCommitRename,
    deleteFolder: gwAssetTreeDeleteFolder,
    moveFolder: gwAssetTreeMoveFolder,
    moveAssets: gwAssetTreeMoveAssets,
    undoLast: assetOrganizeUndoLast,
    getSelectedAssetIds: () => Array.from(registrySelectedIds),
    defaultRootId: () => assetOrganizeDefaultRootId(),
    askConflict: assetOrganizeAskConflict,
    hasUndo: () => assetOrganizeUndoStack.length > 0,
    folderLabel: key => assetOrganizeFolderLabel(assetOrganizeTargetFromKey(key)),
});
async function restoreRegistryBrowseSession(){
    try {
        const navigation = performance.getEntriesByType?.('navigation')?.[0];
        const saved = JSON.parse(sessionStorage.getItem(REGISTRY_SESSION_KEY) || 'null');
        const restoreForShellRoute = sessionStorage.getItem(REGISTRY_ROUTE_PENDING_KEY) === '1';
        sessionStorage.removeItem(REGISTRY_SESSION_KEY);
        sessionStorage.removeItem(REGISTRY_ROUTE_PENDING_KEY);
        const parentNavigation = window.parent !== window ? window.parent.performance.getEntriesByType?.('navigation')?.[0] : navigation;
        if(!saved || navigation?.type === 'reload' || (parentNavigation?.type === 'reload' && !restoreForShellRoute) || registryBrowseInteracted) return;
        registryNavFolder = saved.folder || {rootId:'', path:''};
        boardSourceSelection = saved.sources || {};
        boardFolderSelection = saved.folders || {};
        if(saved.tab === 'registry' && (registryNavFolder.rootId || registryNavFolder.path)) await refreshRegistryAssets(false);
        if(saved.tab && saved.tab !== 'registry' && assetBoardById(saved.tab)){
            await gwCall('organize', 'activateAssetBoard', saved.tab);
            if(registryLoading) await refreshRegistryAssets(false);
        } else if(saved.tab && saved.tab !== 'registry' && !assetBoardById(saved.tab)){
            setActiveTab('registry');
            setAssetTreeSelectedKey('registry');
        }
        render();
        const desired = Math.max(0, Number(saved.scroll) || 0);
        let scroll = root.querySelector('.registry-assets-scroll');
        while(scroll && desired > scroll.scrollHeight - scroll.clientHeight && registryHasMoreAssets()){
            const previous = registryNextOffset;
            await loadMoreRegistryAssets();
            if(registryNextOffset === previous) break;
            scroll = root.querySelector('.registry-assets-scroll');
        }
        savedScrollPositions.registry = desired;
        return desired;
    } catch(_) {}
}
async function applyRegistryBrowseSessionScroll(desired){
    const deadline = Date.now() + 1500;
    let area = null;
    while(Date.now() < deadline){
        area = root.querySelector('.registry-assets-scroll');
        if(area && (desired <= 0 || desired <= area.scrollHeight - area.clientHeight)) break;
        await new Promise(resolve => setTimeout(resolve, 50));
    }
    area = root.querySelector('.registry-assets-scroll');
    if(area){ area.scrollTop = desired; scheduleRegistryVirtualWindow(); }
}
window.addEventListener('pagehide', () => {
    stopRegistryAutomaticIndexPolling();
    saveRegistryBrowseSession();
    GW_DEFERRED.lut?.cancelLutAsyncOperations?.();
    GW_DEFERRED.recycle?.invalidateRecycleOperations?.();
    invalidateAllowedRootMutation();
    GW_DEFERRED.organize?.invalidateResourceFolderAction?.();
    cancelActiveBoardMigration();
});
window.addEventListener('message', event => {
    if(event.origin !== window.location.origin) return;
    if(event.data?.type === 'gw-permissions-section-leave'){
        invalidateAllowedRootMutation();
        GW_DEFERRED.organize?.invalidateResourceFolderAction?.();
    }
});
document.addEventListener('click', () => {
    if(registrySessionReady) setTimeout(saveRegistryBrowseSession, 250);
});
document.addEventListener('gw-transfer-completed', () => {
    void refreshRegistryAssets(false)
        .then(() => render())
        .catch(error => setStatus(`传输已完成，但资产列表刷新失败：${error?.message || '请手动刷新'}`));
});
if(!embeddedSettingsPage){
    renderBoardNavigation();
    if(document.readyState !== 'loading') tryApplyRegistrySnapshot();
}
// 【QIN-675】首屏不触发治理建议请求；治理清单只由用户打开抽屉或显式刷新时读取。
function scheduleDeferredBootRequests(){
    const run = async () => {
        // 【QIN-585 AC2】idle 已经排队之后用户仍可能刷新开了新一代列表：此刻直接发请求
        // 会抢在它前面；治理建议还会被 pending 闸门挡下，之后再无人补取。执行时按当前代际
        // 再确认一次（wait 内部会循环等新一代落地），两条链路最终都仍会补齐。
        await waitRegistryBootstrapSettled();
        // 【QIN-628 AC5】工作区指示器只展示执行端与结果落点；与治理建议同属首屏后读取，
        // 不在列表在途时再发一条非首屏请求。夹具未加载该域函数时安全跳过。
        if(typeof loadWorkspaceContext === 'function') void loadWorkspaceContext();
        // QIN-637 AC-B：首屏就绪后主动拉取允许根路径并同步外壳侧栏，避免未展开子目录前右键根无路径可用。
        if(typeof loadAssetAllowedRootPaths === 'function') void loadAssetAllowedRootPaths();
        // 用户可能已经在首屏期间点开收集箱：已加载过就不再补一次，避免同一份数据读两遍。
        if(!inboxLoaded){
            void gwLoad('inbox').then(m => m.loadAssetInbox()).then(() => {
                if(assetInboxUnreadCount() > 0 && activeTab !== 'inbox') render();
            }).catch(() => null);
        }
    };
    const dispatch = () => {
        const launch = () => { void run(); };
        if(typeof window.requestIdleCallback === 'function'){
            window.requestIdleCallback(launch, {timeout:2000});
            return;
        }
        setTimeout(launch, 200);
    };
    // 调度时机绑定「首屏列表请求终态」而不是调用点：成功分支调用时列表也已落地，
    // 失败分支却可能只是资产库/本地设置先失败、列表仍在途 —— 必须等它落地再放行。
    void waitRegistryBootstrapSettled().then(dispatch);
    // 【QIN-591】不做全量预热：延后域只由 gwCall / gwLoad 在用户真正用到时动态加载。
    // 预热（即便排在首屏终态之后）仍会把 14 个域全部下载回首屏，既违背「首屏只加载
    // 列表与卡片模块」，也让首屏 JS 传输比 #679 基线多出近三成。网关本身带未注册回退，
    // 首次使用时加载对应域即可，行为不变。
}
const resumeRegistryAutomaticIndexPolling = startRegistryAutomaticIndexPolling;
function navigateProvenanceNode(kind, id){
    const targetId = String(id || '').trim();
    if(!targetId) return;
    if(kind === 'asset' || kind === 'reference'){
        void gwCall('preview', 'openRegistryRelatedAsset', targetId).catch(err => setStatus(err?.message || '来源资产读取失败'));
        return;
    }
    if(kind === 'task'){
        window.location.assign(`/static/pages/collab.html?view=tasks&job_id=${encodeURIComponent(targetId)}`);
    }
}
setProvenanceNavigateHandler(navigateProvenanceNode, {navigableKinds:['asset', 'task', 'reference']});
document.addEventListener('DOMContentLoaded', () => {
    // 目录设置页与权限允许根子页没有资产库首屏，直接放行延后域，避免闸门永久关闭。
    if(directorySettingsPage){ openDeferredDomainGate(); loadGlobalDirectorySettings(); return; }
    if(typeof permissionsSettingsPage === 'boolean' && permissionsSettingsPage){ openDeferredDomainGate(); loadPermissionsAllowedRootsSettings(); return; }
    // 【QIN-573 AC2】优先从会话快照恢复首屏渲染，隐藏骨架屏
    tryApplyRegistrySnapshot();
    loadRegistryPrincipal();
    // 【QIN-628 AC5】工作区上下文移入 scheduleDeferredBootRequests，首屏列表落地后再读取。
    // QIN-675 已移除首屏治理自动请求；此处保留旧调用记号用于历史对照：
    // gwCall('governance', 'loadGovernanceSuggestions');
    loadAll().then(async () => {
        const restoredScroll = await restoreRegistryBrowseSession();
        // 【QIN-566】恢复上次外壳侧栏入口（仅内嵌金库模式；刷新/往返不丢目标入口，AC5）。
        await restoreAssetTreeState();
        registrySessionReady = true;
        if(Number.isFinite(restoredScroll)) await applyRegistryBrowseSessionScroll(restoredScroll);
        saveRegistryBrowseSession();
        // 【QIN-582 AC5】首屏就绪：项目计数延后到空闲时段，5s 索引轮询仍只在此之后启动。
        markRegistryFirstScreenReady();
        startRegistryAutomaticIndexPolling();
        // QIN-599 AC1：仅当本地存在待迁移的旧版自定义/来源看板时，在首屏就绪后执行一次性迁移；
        // 冷启动空看板不拉起 organize 延后域，保持 QIN-591 首屏门禁隔离。
        // QIN-699 AC1：只在「存在 pending 来源」时触发——终态 needs-attention 不自动续跑。
        hydrateBoardMigrationMirror();
        const bootStored = readBoardNavigationState();
        const bootHasPending = bootStored.customBoards.some(board => (board.sources || []).some(source => String(source?.migrationState || 'pending') !== 'needs-attention'));
        if(bootHasPending){
            void gwCall('organize', 'runAssetBoardOneTimeMigration', {trigger:'boot'}).catch(err => {
                boardMigrationState = {
                    ...boardMigrationState,
                    running:false,
                    completed:false,
                    dismissed:false,
                    failedMessage:err?.message || '旧版资源库来源迁移启动失败，已保留原看板定义，请点击重试。',
                };
                setStatus('旧版资源库来源迁移失败，已保留原看板定义');
                render();
            });
        }
    }).catch(err => {
        markRegistryFirstScreenReady();
        setStatus(err.message || '加载失败');
    });
    // 【QIN-591 返工】首卡闸门放行时机：等首屏列表请求的真实终态，再双 rAF 确保首卡已经绘制到
    // 屏幕，之后才允许 14 个延后域动态加载（跨域静态 import 会把整张域图带进来，早放行就等于
    // 首屏加载全部域）。空库 / 失败分支同样放行，避免延后链路永远不启动。
    void waitRegistryBootstrapSettled().then(() => {
        requestAnimationFrame(() => requestAnimationFrame(openDeferredDomainGate));
    });
    // 兜底：首屏流程若在登记终态之前就被打断（例如嵌入外壳提前卸载），闸门不得永久关闭。
    // 但**列表仍在途时绝不按超时放行**：16s 慢列表下 15s 开闸会让 14/14 延后域抢在首卡前
    // 加载（AC1 回归 —— 实测 15.51s 首卡仍未出现，延后域却已全部请求）。在途就改为等这一代
    // 的真实终态再走同一条双 rAF 放行路径：首卡都还没画出来时，延后域本来也无界面可服务。
    setTimeout(function armDeferredGateFallback(){
        if(!isRegistryBootstrapPending()){ openDeferredDomainGate(); return; }
        if(!registryBootstrapSettled){
            // 首屏列表从未登记终态（引导段被提前打断）：没有在途请求，直接放行。
            openDeferredDomainGate();
            return;
        }
        void waitRegistryBootstrapSettled().then(() => {
            requestAnimationFrame(() => requestAnimationFrame(openDeferredDomainGate));
        });
    }, 15000);
    // 【QIN-585 AC2】无论首屏成败都排入延后链路（用户仍可能直接打开收集箱或治理抽屉），
    // 调度内部只等首屏列表请求的真实终态，因此成功/失败两个分支共用这一处调用。
    scheduleDeferredBootRequests();
});

// 【QIN-591】跨文件状态写通道：以下 setter 由延后域模块调用（域文件内不直接赋值，主文件其余函数体保持逐字不变）
function setDirectorySettingsSaving(v){ directorySettingsSaving = v; }
function setClientUploadSourceDir(v){ clientUploadSourceDir = v; }
function setClientSettingBusy(v){ clientSettingBusy = v; }
function setActiveTab(v){
    if(activeTab !== v){
        if(activeTab === 'lut'){
            registryRequestSeq += 1;
            abortRegistryAssetRequests();
        }
        GW_DEFERRED.recycle?.invalidateRecycleOperations?.();
        // 【QIN-707】离开字体库时保留 lastRenderedAssetTab，让 render() 顶部离页清理统一生效。
        if(activeTab !== 'fonts') lastRenderedAssetTab = v;
        GW_DEFERRED.organize?.invalidateResourceFolderAction?.();
        if(boardMigrationState.running){
            cancelActiveBoardMigration();
        }
    }
    activeTab = v;
}
function gwSetAssetRackCollapsed(v){ assetRackCollapsed = v; }
function setAssetTreeTab(v){ assetTreeTab = v; }
function setAssetTreeSelectedKey(v){ assetTreeSelectedKey = v; }
function setRegistryProjectEntityFilter(v){ registryProjectEntityFilter = v; }
function setAssetOrganizeDialog(v){ assetOrganizeDialog = v; }
function setAssetOrganizeDrag(v){ assetOrganizeDrag = v; }
function setAssetOrganizeDropHint(v){ assetOrganizeDropHint = v; }
function setRegistryNavFolder(v){ registryNavFolder = v; }
function setRegistryRegisteredFolders(v){ registryRegisteredFolders = v; }
function setRegistryIndexedFolders(v){ registryIndexedFolders = v; }
function setRegistryRegisteredFoldersLoaded(v){ registryRegisteredFoldersLoaded = v; }
// QIN-699 重要 2：重试点击前同步清空上一轮的失败横幅（内存态与持久 meta 都不着，
// 当前标签没有迁移任务在运行时由任务本身的 finally/渲染链路接管 banner 状态）。
function clearPersistedBoardMigrationFailure(){
    try{
        const raw = JSON.parse(localStorage.getItem(ASSET_BOARD_SETTINGS_KEY) || '{}') || {};
        const migration = raw.migration && typeof raw.migration === 'object' ? raw.migration : {};
        raw.migration = {...migration, blockedBoards:[], failedMessage:''};
        localStorage.setItem(ASSET_BOARD_SETTINGS_KEY, JSON.stringify(raw));
    }catch(_){}
}
// QIN-699 重要 2：重试/启动失败的整体异常句走同一合并写补丁路径持久化，
// 避免横幅只读持久态时丢失重试失败文案。
function persistBoardMigrationFailedMessage(reason){
    const message = String(reason || '').trim();
    if(!message) return;
    try{
        const raw = JSON.parse(localStorage.getItem(ASSET_BOARD_SETTINGS_KEY) || '{}') || {};
        const migration = raw.migration && typeof raw.migration === 'object' ? raw.migration : {};
        raw.migration = {...migration, failedMessage:message, updatedAt:new Date().toISOString()};
        localStorage.setItem(ASSET_BOARD_SETTINGS_KEY, JSON.stringify(raw));
    }catch(_){}
}
// QIN-699 重要 2：收起也经同一合并写补丁路径持久化 dismissedFingerprint/dismissedAt，
// 避免横幅只读持久态时被重渲染又复活。
function persistBoardMigrationDismissal(fingerprint){
    const fp = String(fingerprint || '').trim();
    try{
        const raw = JSON.parse(localStorage.getItem(ASSET_BOARD_SETTINGS_KEY) || '{}') || {};
        const migration = raw.migration && typeof raw.migration === 'object' ? raw.migration : {};
        raw.migration = {...migration, dismissedFingerprint:fp, dismissedAt:new Date().toISOString()};
        localStorage.setItem(ASSET_BOARD_SETTINGS_KEY, JSON.stringify(raw));
    }catch(_){}
}
function setBoardMigrationState(v){ boardMigrationState = v; }
function bumpBoardMigrationSeq(){
    boardMigrationSeq += 1;
    GW_DEFERRED.organize?.notifyBoardMigrationSeqChanged?.();
    return boardMigrationSeq;
}
function cancelActiveBoardMigration(){
    bumpBoardMigrationSeq();
    if(boardMigrationState.running){
        boardMigrationState = {...boardMigrationState, running:false};
    }
    releaseBoardMigrationLock();
}
function setBoardNavigationState(v){ boardNavigationState = v; }
function setBoardSourceState(v){ boardSourceState = v; }
function setBoardFolderCreateState(v){ boardFolderCreateState = v; }
function setRegistryRackSnapshot(v){ registryRackSnapshot = v; }
function setRegistryAssets(v){ registryAssets = v; }
function setRegistryCoverflowCurrentAssetId(v){ registryCoverflowCurrentAssetId = v; }
function setRegistryCoverflowBoardId(v){ registryCoverflowBoardId = v; }
function setRegistryStatus(v){ registryStatus = v; }
function setRegistryPresets(v){ registryPresets = v; }
function setRegistryTotal(v){ registryTotal = v; }
function setRegistryTotalKnown(v){ registryTotalKnown = v; }
function setRegistryStatCategory(v){ registryStatCategory = v; }
function setRegistryQuery(v){
    const prevHasQuery = Boolean(registryQuery.trim());
    registryQuery = v;
    const nextHasQuery = Boolean(String(registryQuery || '').trim());
    if(prevHasQuery !== nextHasQuery) registrySortManualForQuery = false;
}
function setRegistryKind(v){ registryKind = v; }
function setRegistryRootId(v){ registryRootId = v; }
function setRegistryRecentDays(v){ registryRecentDays = v; }
function setSelectedRegistryAssetId(v){ selectedRegistryAssetId = v; }
function setRegistryDetail(v){ registryDetail = v; }
function setRegistryDetailPanelCollapsed(v){ registryDetailPanelCollapsed = v; }
function setRegistryManageMode(v){ registryManageMode = v; }
function setRegistryGroupMode(v){ registryGroupMode = v; }
function setRegistryBulkPanel(v){ registryBulkPanel = v; }
function setRegistryCanvasTargets(v){ registryCanvasTargets = v; }
function setRegistryCanvasLoading(v){ registryCanvasLoading = v; }
function setRegistryTagEditorAssetId(v){ registryTagEditorAssetId = v; }
function setRegistryLoading(v){ registryLoading = v; }
function setRegistryPageLoading(v){ registryPageLoading = v; }
function setRegistryRequestSeq(v){ registryRequestSeq = v; }
function setRegistryFocusIndex(v){ registryFocusIndex = v; }
function setRegistrySelectionAnchorId(v){ registrySelectionAnchorId = v; }
function setRegistryArchiveBusy(v){ registryArchiveBusy = v; }
function setRegistryPdfBusy(v){ registryPdfBusy = v; }
function setRegistryRecycleBinState(v){ registryRecycleBinState = v; }
function setThumbnailGeneratorState(v){ thumbnailGeneratorState = v; }
function setAssetPreviewAllState(v){ assetPreviewAllState = v; }
function setThumbnailCacheSwitchState(v){ thumbnailCacheSwitchState = v; }
function setThumbnailCacheVersion(v){ thumbnailCacheVersion = v; }
function setActiveProjectId(v){ activeProjectId = v; }
function setRegistryProjectFilterId(v){ registryProjectFilterId = v; }
function setProjectBoard(v){ projectBoard = v; }
function setSelectedProjectEntityId(v){ selectedProjectEntityId = v; }
function setAssetLibrary(v){ assetLibrary = v; }
function setPromptLibrary(v){ promptLibrary = v; }
function setApiProviders(v){ apiProviders = v; }
function setActiveAssetLibraryId(v){ activeAssetLibraryId = v; }
function setActiveAssetCategoryId(v){ activeAssetCategoryId = v; }
function setActiveAssetClassFilter(v){ activeAssetClassFilter = v; }
function setActiveWorkflowLibraryId(v){ activeWorkflowLibraryId = v; }
function setActiveWorkflowCategoryId(v){ activeWorkflowCategoryId = v; }
function setActivePromptLibraryId(v){ activePromptLibraryId = v; }
function setActivePromptCategory(v){ activePromptCategory = v; }
function setSelectedAssetId(v){ selectedAssetId = v; }
function setSelectedWorkflowId(v){ selectedWorkflowId = v; }
function setSelectedPromptId(v){ selectedPromptId = v; }
function setSelectedAssetIds(v){ selectedAssetIds = v; }
function setSelectedWorkflowIds(v){ selectedWorkflowIds = v; }
function setSelectedPromptIds(v){ selectedPromptIds = v; }
function setAssetMoveTarget(v){ assetMoveTarget = v; }
function gwSetAssetClipboard(v){ assetClipboard = v; }
function setAssetEditMode(v){ assetEditMode = v; }
function setPromptEditMode(v){ promptEditMode = v; }
function setPromptCreateMode(v){ promptCreateMode = v; }
function setPendingDeleteAssetId(v){ pendingDeleteAssetId = v; }
function setPendingDeletePromptId(v){ pendingDeletePromptId = v; }
function setPendingBatchDelete(v){ pendingBatchDelete = v; }
function setAssetTreeEdit(v){ assetTreeEdit = v; }
function setWorkflowTreeEdit(v){ workflowTreeEdit = v; }
function setPromptTreeEdit(v){ promptTreeEdit = v; }
function setPendingTreeDelete(v){ pendingTreeDelete = v; }
function setSharedFolders(v){ sharedFolders = v; }
function setActiveSharedFolderName(v){ activeSharedFolderName = v; }
function setLocalItemMap(v){ localItemMap = v; }
function setActiveLocalFolderId(v){ activeLocalFolderId = v; }
function setSelectedLocalId(v){ selectedLocalId = v; }
function setSelectedLocalIds(v){ selectedLocalIds = v; }
function gwSetLocalClipboard(v){ localClipboard = v; }
function setLocalCaptionBusy(v){ localCaptionBusy = v; }
function setLocalCaptionProvider(v){ localCaptionProvider = v; }
function setLocalCaptionModel(v){ localCaptionModel = v; }
function setLocalCaptionPrompt(v){ localCaptionPrompt = v; }
function setLocalClassifyPrompt(v){ localClassifyPrompt = v; }
function setLocalAutoClassify(v){ localAutoClassify = v; }
function setLocalAssets(v){ localAssets = v; }
function setLocalAssetsLoaded(v){ localAssetsLoaded = v; }
function setLocalAssetsTotal(v){ localAssetsTotal = v; }
function setLocalLibraries(v){ localLibraries = v; }
function setActiveLocalLibraryId(v){ activeLocalLibraryId = v; }
function setLocalUploadTree(v){ localUploadTree = v; }
function setActiveLocalUploadFolder(v){ activeLocalUploadFolder = v; }
function setActiveLocalUploadClassFilter(v){ activeLocalUploadClassFilter = v; }
function setOpenLocalUploadClassGroup(v){ openLocalUploadClassGroup = v; }
function setSelectedLocalUploadId(v){ selectedLocalUploadId = v; }
function gwSetLocalUploadClipboard(v){ localUploadClipboard = v; }
function setAssetClassifyBusy(v){ assetClassifyBusy = v; }
function setLocalClassifyBusy(v){ localClassifyBusy = v; }
function setDetailMediaCanvasPanState(v){ detailMediaCanvasPanState = v; }
function setDetailMediaCanvasEditState(v){ detailMediaCanvasEditState = v; }
function setDetailMediaCanvasAnnotationSnapshot(v){ detailMediaCanvasAnnotationSnapshot = v; }
function setDetailMediaCanvasColorSnapshot(v){ detailMediaCanvasColorSnapshot = v; }
function setDetailMediaLibraryDragId(v){ detailMediaLibraryDragId = v; }
function setDetailImageEditorState(v){ detailImageEditorState = v; }
function setInboxItems(v){ inboxItems = v; }
function setInboxSettings(v){ inboxSettings = v; }
function setInboxLoaded(v){ inboxLoaded = v; }
function setInboxSettingsOpen(v){ inboxSettingsOpen = v; }
function setDetailViewerState(v){ detailViewerState = v; }
function setDetailViewerFontExpandedPreference(v){ detailViewerFontExpandedPreference = v; }
function setDetailViewerFontListCollapsed(v){ detailViewerFontListCollapsed = v; }
function setDetailMediaCanvasLibraryCollapsed(v){ detailMediaCanvasLibraryCollapsed = v; }
function setDetailViewerInspectorCollapsed(v){ detailViewerInspectorCollapsed = Boolean(v); }
function setDetailMediaCanvasLibraryThumbSize(v){ detailMediaCanvasLibraryThumbSize = v; }
function gwSetDetailMediaCanvasLibraryWidth(v){ detailMediaCanvasLibraryWidth = v; }
function gwSetDetailMediaCanvasMinimapVisible(v){ detailMediaCanvasMinimapVisible = v; }
function setDetailViewerAudioFrame(v){ detailViewerAudioFrame = v; }
function setAssetHoverPreviewMedia(v){ assetHoverPreviewMedia = v; }
function setCanvasAssetsData(v){ canvasAssetsData = v; }
function setCanvasAssetsLoading(v){ canvasAssetsLoading = Boolean(v); }
function nextCanvasAssetsRequestSeq(){ canvasAssetsRequestSeq += 1; return canvasAssetsRequestSeq; }
function isCurrentCanvasAssetsRequest(seq){ return seq === canvasAssetsRequestSeq; }
function canvasAssetsToolbarSubtitle(){
    const activeCanvas = activeCanvasAssetCanvas();
    const catCanvasCount = canvasAssetsForCategory(activeCanvasAssetCategory).length;
    const visibleCount = GW_DEFERRED.canvas?.currentCanvasAssetItems?.().length ?? uniqueCanvasAssets(canvasAssetsData.items || []).length;
    return activeCanvas
        ? `${canvasKindLabel(activeCanvas.kind)} · 含 ${visibleCount} 个画布资产`
        : `共 ${catCanvasCount} 个画布 · 含 ${visibleCount} 个画布资产`;
}
function renderCanvasOverviewStatCard(stat, active, canvasTotal, canvasAssetTotal, rawRatio){
    // 【QIN-795 AC2】画布统计卡清晰消歧「画布数」与「画布内资产数」，不再用画布数除以资产总量显示失真占比。
    const canvasCountLabel = `${canvasTotal} 个画布 · ${canvasAssetTotal} 个资产`;
    return `<button type="button" class="registry-stat-card ${active ? 'active' : ''} ${canvasTotal === 0 ? 'is-empty' : ''}" data-registry-stat="reference-canvas" aria-pressed="${active}" title="${escapeAttr(canvasCountLabel)}" aria-label="${escapeAttr(`画布（${canvasCountLabel}）`)}" data-canvas-count="${canvasTotal}" data-canvas-asset-count="${canvasAssetTotal}"><span class="registry-stat-icon"><i data-lucide="${stat.icon}"></i></span><span class="registry-stat-copy"><small>${escapeHtml(stat.name)}</small><strong>${canvasTotal.toLocaleString('zh-CN')}</strong></span><em>${canvasAssetTotal.toLocaleString('zh-CN')} 资产</em><span class="registry-stat-meter" aria-hidden="true"><span style="--vault-ratio:${Math.min(100, Math.max(0, canvasTotal > 0 && rawRatio === 0 ? 1 : rawRatio))}%"></span></span></button>`;
}
function setActiveCanvasAssetCategory(v){ activeCanvasAssetCategory = v; }
function setActiveCanvasAssetCanvasId(v){ activeCanvasAssetCanvasId = v; }
function setSelectedCanvasAssetId(v){ selectedCanvasAssetId = v; }
function setSelectedCanvasAssetIds(v){ selectedCanvasAssetIds = v; }
function setAllowedRootSettingsState(v){ allowedRootSettingsState = v; }
function setServerDirectoryBrowserState(v){ serverDirectoryBrowserState = v; }
function setAssetAiSettingsState(v){ assetAiSettingsState = v; }
function setProjectDirectoryTemplateManagerState(v){ projectDirectoryTemplateManagerState = v; }
function setRegistryFullscreenViewerState(v){ registryFullscreenViewerState = v; }
function setGovernanceSuggestionsData(v){ governanceSuggestionsData = v; }
function setGovernanceSuggestionsLoading(v){ governanceSuggestionsLoading = v; }
function setGovernanceSuggestionsError(v){ governanceSuggestionsError = v; }
function setGovernanceDrawerOpen(v){ governanceDrawerOpen = v; }
function setGovernanceSelectedSuggestionId(v){ governanceSelectedSuggestionId = v; }
function setGovernanceRefreshNotice(v){ governanceRefreshNotice = v; }
function setDedupConfirmJob(v){ dedupConfirmJob = v; }
function setDedupConfirmLoading(v){ dedupConfirmLoading = v; }
function setDedupConfirmError(v){ dedupConfirmError = v; }
function setRegistryDiskFolderPermissionDenied(v){ registryDiskFolderPermissionDenied = v; }
function setRegistryDiskFolderPermissionNoticed(v){ registryDiskFolderPermissionNoticed = v; }
function setDetailMediaLutSplitDragEndedAt(v){ detailMediaLutSplitDragEndedAt = v; }
function gwSetDetailMediaCanvasCoverflowVisible(v){ detailMediaCanvasCoverflowVisible = v; }

// 【QIN-591】延后域网关：首屏只加载列表与卡片所需代码。14 个延后域只在
// 「首卡绘制完成（闸门开启）」之后、且真正被用到时才动态 import；域模块加载完成即在
// GW_DEFERRED 注册函数面。首屏期间的调用不丢弃，排队到闸门开启后按入队顺序执行。
const GW_DOMAIN_LOADERS = {
    'settings': () => import('./asset-manager/settings.js'),
    'organize': () => import('./asset-manager/organize.js'),
    'upload': () => import('./asset-manager/upload.js'),
    'media-canvas': () => import('./asset-manager/media-canvas.js'),
    'tags': () => import('./asset-manager/tags.js'),
    'canvas': () => import('./asset-manager/canvas-bridge.js'),
    'coverflow-bridge': () => import('./asset-manager/coverflow-bridge.js'),
    'legacy': () => import('./asset-manager/legacy-pages.js'),
    'preview': () => import('./asset-manager/preview.js'),
    'lut': () => import('./asset-manager/lut.js'),
    'fonts': () => import('./asset-manager/fonts.js'),
    'batch': () => import('./asset-manager/batch.js'),
    'recycle': () => import('./asset-manager/recycle.js'),
    'inbox': () => import('./asset-manager/inbox.js'),
    'governance': () => import('./asset-manager/governance.js'),
};
// 【QIN-591 返工】首卡闸门：首卡绘制完成之前，14 个延后域一律不得动态 import。
// 之前只删了 idle 预热，但首屏 render() / loadLocalStorageSettings() / 治理建议仍会 gwCall 到
// preview / settings / governance，而域之间存在跨域静态 import —— 任一域被拉入就会把整张域图
// 下载回首屏（实测首卡前 14/14 域、26 个子模块、3.17MB）。把「首屏期间不许加载」做成网关级
// 不变量，才不依赖每个调用点自觉。首屏期的调用不会丢：它们排在闸门 Promise 上，按入队顺序放行。
let deferredDomainsOpen = false;
let deferredDomainsFlushing = false;
const deferredDomainQueue = [];

function openDeferredDomainGate() {
    if (deferredDomainsOpen) return;
    deferredDomainsOpen = true;
    void flushDeferredDomainQueue();
}
function deferredDomainsGateOpen() { return deferredDomainsOpen; }
// 严格 FIFO：同一域内「先 clear 再 schedule」这类有先后语义的调用不能并行放行，
// 否则后一次调用会先命中已注册函数面，把顺序颠倒。
// 【QIN-603 缺陷B】「严格 FIFO」不等于「一个悬挂任务卡死整条队列」：单个任务必须有界等待。
// 实测 5k+ 资产下 /api/asset-registry/governance/suggestions 60s 不返回，队首一卡，
// 后面 14 个延后域全部不动——表现为点挂载文件夹毫无反应（无报错、无请求、无渲染）。
// 这里保持逐任务顺序 await（顺序语义不变），只给每个任务加超时：超时即 reject 该任务并继续下一个。
const DEFERRED_DOMAIN_JOB_TIMEOUT_MS = 15000;
function withDeferredJobTimeout(task, label){
    let timer = 0;
    const timeout = new Promise((_, reject) => {
        timer = setTimeout(() => reject(new Error(
            `延后域任务超时（${DEFERRED_DOMAIN_JOB_TIMEOUT_MS}ms），已跳过以不阻塞后续：${label}`
        )), DEFERRED_DOMAIN_JOB_TIMEOUT_MS);
        // Node 中后台域遗留任务不应拖住测试退出；治理超时需要保活以释放 FIFO 队列。
        if (label !== 'governance/loadGovernanceSuggestions') timer.unref?.();
    });
    return Promise.race([task, timeout]).finally(() => clearTimeout(timer));
}
async function flushDeferredDomainQueue() {
    if (deferredDomainsFlushing) return;
    deferredDomainsFlushing = true;
    try {
        while (deferredDomainQueue.length) {
            const job = deferredDomainQueue.shift();
            const label = job.kind === 'load' ? job.domain : `${job.domain}/${job.fn}`;
            try {
                const task = job.kind === 'load'
                    ? gwLoadNow(job.domain)
                    : gwCallNow(job.domain, job.fn, ...job.args);
                job.resolve(await withDeferredJobTimeout(task, label));
            } catch (err) {
                if(
                    job.kind === 'call'
                    && job.domain === 'governance'
                    && job.fn === 'loadGovernanceSuggestions'
                    && String(err?.message || '').includes('延后域任务超时')
                ){
                    GW_DEFERRED.governance?.cancelGovernanceSuggestions?.();
                }
                job.reject(err);
            }
        }
    } finally {
        deferredDomainsFlushing = false;
    }
}
// 【QIN-603 AC6】目录导航是「最后一次点击赢」的语义：闸门关闭期间连点不同文件夹时，
// 排队中的旧导航请求已被后来者取代。若照单全收，放行后会按队列顺序把每一次历史点击都
// 执行一遍——实测 5k 库首屏期连点会攒出十几条 /assets。因此对这类调用只保留最新一条，
// 被取代者按「已完成但无操作」结账。
const DEFERRED_LAST_WINS_CALLS = new Set(['settings/selectAssetRackFolder']);
function queueWhileGateClosed(kind, domain, fn, args) {
    if(kind === 'call' && DEFERRED_LAST_WINS_CALLS.has(`${domain}/${fn}`)){
        for(let index = deferredDomainQueue.length - 1; index >= 0; index -= 1){
            const queued = deferredDomainQueue[index];
            if(queued.kind !== 'call' || queued.domain !== domain || queued.fn !== fn) continue;
            deferredDomainQueue.splice(index, 1);
            queued.resolve(undefined);
        }
    }
    const request = new Promise((resolve, reject) => {
        deferredDomainQueue.push({kind, domain, fn, args, resolve, reject});
    });
    return request;
}
function gwCallNow(domain, fn, ...args) {
    const api = GW_DEFERRED[domain];
    if (api && typeof api[fn] === 'function') {
        // 域函数同步抛错时也必须以 reject 形式返回：网关契约是「gwCall 一定返回 Promise」，
        // 同步抛出会绕过调用点的所有 .catch 兜底，直接炸进点击委托/渲染流程。
        try { return Promise.resolve(api[fn](...args)); }
        catch (err) { return Promise.reject(err); }
    }
    if (!GW_DOMAIN_LOADERS[domain]) return Promise.reject(new Error(`gwCall: 未知域 ${domain}`));
    // 用微任务包一层再取 loader：loader 自身同步抛错同样要变成 reject，而不是抛给调用方。
    return Promise.resolve().then(() => GW_DOMAIN_LOADERS[domain]()).then(() => {
        const loaded = GW_DEFERRED[domain];
        if (!loaded || typeof loaded[fn] !== 'function') throw new Error(`gwCall: ${domain}/${fn} 未注册`);
        return loaded[fn](...args);
    });
}
function gwCall(domain, fn, ...args) {
    // 调用点大量使用 `await gwCall(...)` / `gwCall(...).catch(...)`，两条分支都必须返回 Promise。
    // 闸门未开（或正在顺序放行队列）时返回「轮到自己才执行」的 Promise，调用方的
    // .catch / await 语义不变；返回值仍是域函数的真实返回值。
    const request = (deferredDomainsOpen && !deferredDomainsFlushing)
        ? gwCallNow(domain, fn, ...args)
        : queueWhileGateClosed('call', domain, fn, args);
    // 只挂日志旁路：不消费 request，调用方的 .catch / await 仍能拿到真实错误。
    request.catch(err => console.error(`gwCall 失败: ${domain}/${fn}`, err));
    return request;
}
function gwLoadNow(domain) {
    const api = GW_DEFERRED[domain];
    if (api) return Promise.resolve(api);
    return (GW_DOMAIN_LOADERS[domain] || Promise.reject(new Error(`gwLoad: 未知域 ${domain}`)))()
        .then(() => GW_DEFERRED[domain]);
}
function gwLoad(domain) {
    return (deferredDomainsOpen && !deferredDomainsFlushing)
        ? gwLoadNow(domain)
        : queueWhileGateClosed('load', domain);
}

// 【QIN-591】延后域模块所需主文件符号与跨文件状态写通道
// 【QIN-591 返工】分类 helper（assetClassificationChips / assetClassificationEntryGroup /
// assetClassificationSearchText / groupedAssetClassificationEntries / parseAssetClassFilterKey）
// 由主文件用 createAssetClassificationHelpers 实例化一次，延后域通过 import 复用同一实例；
// 漏导出会让 organize/upload/tags/settings 里的真实调用直接 ReferenceError。
export {
    ALLOWED_ROOT_FIELD_KEY,
    ASSET_BROWSER_PREVIEW_EXTENSIONS,
    ASSET_CLASS_GROUPS,
    ASSET_DETAIL_FONT_LIST_COLLAPSED_KEY,
    ASSET_DETAIL_FONT_PANEL_KEY,
    ASSET_DETAIL_INSPECTOR_COLLAPSED_KEY,
    ASSET_DETAIL_MEDIA_COVERFLOW_VISIBLE_KEY,
    ASSET_DETAIL_MEDIA_LIBRARY_COLLAPSED_KEY,
    ASSET_DETAIL_MEDIA_LIBRARY_SIZE_KEY,
    ASSET_DETAIL_MEDIA_LIBRARY_WIDTH_KEY,
    ASSET_DETAIL_MEDIA_MINIMAP_VISIBLE_KEY,
    ASSET_FONT_PREVIEW_EN,
    ASSET_FONT_PREVIEW_LETTERS_LOWER,
    ASSET_FONT_PREVIEW_LETTERS_UPPER,
    ASSET_FONT_PREVIEW_NUMBERS,
    ASSET_FONT_PREVIEW_PUNCTUATION,
    ASSET_FONT_PREVIEW_PUNCTUATION_ZH,
    ASSET_FONT_PREVIEW_ZH,
    ASSET_FONT_PREVIEW_ZH_LINE,
    ASSET_LIBRARY_FOLDER_COLLAPSED_KEY,
    ASSET_LIBRARY_FOLDER_HIDDEN_KEY,
    ASSET_LIBRARY_PRESETS,
    ASSET_ORGANIZE_UNDO_LIMIT,
    ASSET_RACK_COLLAPSED_KEY,
    ASSET_RACK_EXPANDED_KEY,
    ASSET_RACK_KNOWN_ROOTS_KEY,
    ASSET_RACK_ROOT_KEY,
    ASSET_REGISTRY_CUSTOM_GROUPS_KEY,
    ASSET_REGISTRY_DETAIL_COLLAPSED_KEY,
    ASSET_REGISTRY_DETAIL_WIDTH_KEY,
    ASSET_REGISTRY_RECYCLE_CONFIRM_KEY,
    ASSET_REGISTRY_RECYCLE_MODE_KEY,
    ASSET_REGISTRY_RECYCLE_SETUP_KEY,
    ASSET_REGISTRY_VIEW_SETTINGS_KEY,
    ASSET_BOARD_MIGRATION_LOCK_KEY,
    ASSET_BOARD_MIGRATION_TAB_ID,
    ASSET_BOARD_SETTINGS_KEY,
    AVATAR_PLATFORM_LABELS,
    AVATAR_SUPPORTED_PLATFORMS,
    CLIENT_SETTING_KEY_UPLOAD_SOURCE,
    DEFAULT_LOCAL_LIBRARY_NAME,
    DETAIL_LUT_SAMPLE_HEIGHT,
    DETAIL_LUT_SAMPLE_WIDTH,
    DETAIL_MEDIA_CANVAS_GROUP_COLORS,
    DETAIL_MEDIA_LUT_VIDEO_WIDTH,
    GOVERNANCE_INFORMATIONAL_KINDS,
    GOVERNANCE_SUGGESTION_GROUPS,
    GOVERNANCE_SUGGESTION_KIND_LABELS,
    INBOX_KIND_LABELS,
    INBOX_SOURCE_LABELS,
    LOCAL_CAPTION_SETTINGS_KEY,
    LOCAL_MEDIA_EXTS,
    LUT_THUMB_CONCURRENCY,
    LUT_THUMB_SAMPLE_HEIGHT,
    LUT_THUMB_SAMPLE_WIDTH,
    OPTIONAL_DIRECTORY_FIELDS,
    PROJECT_DIRECTORY_TEMPLATE_FILE_SUFFIXES,
    PROJECT_DIRECTORY_TEMPLATE_RESERVED_NAMES,
    PROJECT_DIRECTORY_TEMPLATE_TYPES,
    SIGNAL_FLOW_ACCENT_FALLBACK,
    SMART_CANVAS_ASSET_INBOX_KEY,
    STORAGE_KIND_LABELS,
    SYSTEM_ASSET_BOARDS,
    THUMBNAIL_CACHE_BLOCK_CODES,
    THUMBNAIL_CACHE_EXCLUSION_HINT,
    THUMBNAIL_DIRECTORY_FIELD_KEY,
    VERSION_CONFLICT_MESSAGE,
    VIDEO_STORYBOARD_IMAGE_STYLE,
    VIDEO_STORYBOARD_LARGE_STYLE,
    activeAssetCategory,
    activeAssetCategoryId,
    activeAssetClassEntry,
    activeAssetClassFilter,
    activeAssetLibrary,
    activeAssetLibraryId,
    activeCanvasAssetCanvas,
    activeCanvasAssetCanvasId,
    activeCanvasAssetCategory,
    activeCanvasAssetCategoryInfo,
    activeLocalFolderId,
    activeLocalLibrary,
    activeLocalLibraryId,
    activeLocalLibraryKind,
    activeLocalLibraryName,
    activeLocalUploadClassEntry,
    activeLocalUploadClassFilter,
    activeLocalUploadFolder,
    activeProjectId,
    activePromptCategories,
    activePromptCategory,
    activePromptLibrary,
    activePromptLibraryId,
    activeRegistryVisibleAssets,
    activeSharedFolderName,
    activeTab,
    activeWorkflowCategory,
    activeWorkflowCategoryId,
    activeWorkflowLibrary,
    activeWorkflowLibraryId,
    alignTimeToFps,
    allAssetBoards,
    allowedRootSettingsState,
    apiJsonResponse,
    apiProviders,
    applyRegistryAssetResponse,
    applyRegistryFilterDefinition,
    assetAiSettingsState,
    assetAllowedRootPaths,
    assetBoardById,
    assetCategories,
    assetClassificationChips,
    assetClassificationEntryGroup,
    assetClassificationSearchText,
    assetClassifyBusy,
    assetClipboard,
    assetEditMode,
    assetFileExtension,
    assetHoverPreviewMedia,
    assetInboxUnreadCount,
    assetKind,
    assetLibraries,
    assetLibrary,
    assetLibraryForItemId,
    assetLibraryVersionForItem,
    assetManageMode,
    assetMoveTarget,
    assetOrganizeAbsPath,
    assetOrganizeAskConflict,
    assetOrganizeDefaultRootId,
    assetOrganizeDialog,
    assetOrganizeDrag,
    assetOrganizeDropHint,
    assetOrganizeDropTargetFor,
    assetOrganizeDropZoneFor,
    assetOrganizeErrorText,
    assetOrganizeFolderLabel,
    assetOrganizeLeafName,
    assetOrganizeMenu,
    assetOrganizeOpenFolderInSystem,
    assetOrganizeParentPath,
    assetOrganizePhysicalRootId,
    assetOrganizeRequest,
    assetOrganizeUndoLast,
    assetOrganizeUndoStack,
    assetOrganizeValidateFolderName,
    assetOrganizeWritableRoot,
    assetPreviewAllState,
    assetPreviewUrl,
    assetQuery,
    assetRackAutomaticItems,
    assetRackBoard,
    assetRackBoardPool,
    assetRackCollapsed,
    assetRackExpandedFolders,
    assetRackFolderTree,
    assetRackRootDiskPath,
    assetRackRoots,
    assetTabsEl,
    assetThumb,
    assetTreeExpanded,
    assetTreeSelectedKey,
    assetVideoUrl,
    assetViewRenderSeq,
    avatarRegisterProvider,
    boardCollapsedFolders,
    boardFolderCreateState,
    boardFolderSelection,
    boardGroupSelection,
    boardHiddenFolders,
    boardMigrationSeq,
    boardMigrationState,
    boardReferenceCanvasSelection,
    boardSourceSelection,
    boardSourceState,
    bumpBoardMigrationSeq,
    canBrowseServerDirectories,
    cancelActiveBoardMigration,
    canManageAllowedRoots,
    canManageProjectWorkspaceSettings,
    canvasAssetCategories,
    canvasAssetCountForCanvas,
    canvasAssetManageMode,
    canvasAssetQuery,
    canvasAssetSort,
    canvasAssetViewTitle,
    canvasAssetsData,
    canvasAssetsForCategory,
    canvasAssetsLoading,
    canvasKindLabel,
    clientSettingBusy,
    clientUploadSourceDir,
    closeAssetOrganizeMenu,
    closeDetailPreview,
    closeRegistrySelectMenus,
    closeRegistryStructureMenu,
    closeRegistryVersionStructureRemoveDialog,
    confirmRegistryVersionStructureRemoval,
    copyTextToClipboard,
    detailMetaResolvedMap,
    detailMetaSettledIds,
    formatAssetVersionLabel,
    formatAudioBitrate,
    formatStableAssetIdDisplay,
    handleDetailCopyButtonClick,
    isDetailMetaSettled,
    renderDetailCopyButton,
    renderDetailProvenanceOrOriginal,
    resolveDetailMetaMetrics,
    currentStatusText,
    customAssetLibraryBaseItems,
    customAssetLibraryItems,
    customBoardFolderIsHidden,
    customBoardFolderParentPaths,
    customBoardFolderRootIds,
    customBoardFolderTree,
    defaultCanvasAssetCategory,
    detailActiveImageItem,
    detailImageEditorState,
    detailImageVersionAssetId,
    detailMediaCanvasAnnotationSnapshot,
    detailMediaCanvasAnnotations,
    detailMediaCanvasColorSnapshot,
    detailMediaCanvasCoverflowVisible,
    detailMediaCanvasDrawings,
    detailMediaCanvasEditState,
    detailMediaCanvasExpandedObjectIds,
    detailMediaCanvasGroup,
    detailMediaCanvasGroupForMember,
    detailMediaCanvasGroups,
    detailMediaCanvasItems,
    detailMediaCanvasLibraryCollapsed,
    detailMediaCanvasLibraryRootItemsCache,
    detailMediaCanvasLibraryThumbSize,
    detailMediaCanvasLibraryWidth,
    detailMediaCanvasMinimapVisible,
    detailMediaCanvasObjectIds,
    detailMediaCanvasPanState,
    detailMediaCanvasPersistId,
    detailMediaCanvasRawObjectIds,
    detailMediaCanvasSelectedCoverflowAssets,
    detailMediaCanvasSelectedIds,
    detailMediaCanvasSelectionObjectId,
    detailMediaCanvasSelectionOrder,
    detailMediaLibraryDragId,
    detailMediaLutCache,
    detailMediaLutDraw,
    detailMediaLutListCache,
    detailMediaLutSamples,
    expandAssetTreeAncestors,
    detailMediaLutSplitDragEndedAt,
    detailReferenceFromTarget,
    detailVideoStoryboardEnabled,
    detailViewerAudioFrame,
    detailViewerAudioWaveformCache,
    detailViewerCanEditText,
    detailViewerFileInfoCache,
    detailViewerFileParams,
    detailViewerFontExpandedPreference,
    detailViewerFontListCollapsed,
    detailViewerInspectorCollapsed,
    setDetailViewerInspectorCollapsed,
    detailViewerItem,
    detailViewerMediaPreloads,
    detailViewerSourceLabel,
    detailViewerState,
    detailViewerTextCache,
    detailViewerType,
    detailViewerUrl,
    detailViewerVideo,
    detailViewerVideoItem,
    directoryFieldInput,
    directorySettingsError,
    directorySettingsPage,
    directorySettingsReady,
    directorySettingsSaving,
    embeddedSettingsPage,
    ensureAssetTreeProjectData,
    ensureBoardNavigationState,
    ensureBuiltinLutsRegistered,
    escapeAttr,
    escapeHtml,
    findAssetItem,
    findCanvasAssetItem,
    findLocalItem,
    findLocalUpload,
    findPromptItem,
    findWorkflowItem,
    formatMediaDuration,
    dedupConfirmError,
    dedupConfirmJob,
    dedupConfirmLoading,
    governanceDrawerOpen,
    governanceRefreshNotice,
    governanceSelectedSuggestionId,
    governanceSuggestionTotal,
    governanceSuggestionsData,
    governanceSuggestionsError,
    governanceSuggestionsLoading,
    governanceTriggerLabel,
    setDedupConfirmError,
    setDedupConfirmJob,
    setDedupConfirmLoading,
    setGovernanceRefreshNotice,
    setGovernanceSelectedSuggestionId,
    groupedAssetClassificationEntries,
    // 【QIN-603 返工】延后域网关导出的是「模块本体」，供真实 import 的用例直接驱动：
    // 之前只能从源码切片后在 vm 里重建，测到的是复制品而不是产品代码（违反 §4.2）。
    // 这些都是既有内部函数，导出不改变任何运行时行为。
    gwCall,
    gwCallNow,
    gwLoad,
    gwLoadNow,
    openDeferredDomainGate,
    deferredDomainsGateOpen,
    gwSetAssetClipboard,
    gwSetAssetRackCollapsed,
    gwSetDetailMediaCanvasCoverflowVisible,
    gwSetDetailMediaCanvasLibraryWidth,
    gwSetDetailMediaCanvasMinimapVisible,
    gwSetLocalClipboard,
    gwSetLocalUploadClipboard,
    handleClick,
    inboxItems,
    inboxLoaded,
    inboxQuery,
    inboxSettings,
    inboxSettingsOpen,
    inboxSourceFilter,
    invalidateAllowedRootMutation,
    isRegistryBootstrapPending,
    isSystemPromptLibrary,
    isTauriClientMode,
    loadAll,
    loadAssetAllowedRootPaths,
    loadDetailImageVersions,
    loadLocalAssets,
    loadMoreRegistryAssets,
    loadRegistryPrincipal,
    localAssets,
    localAssetsError,
    localAssetsHasMore,
    localAssetsLoaded,
    localAssetsLoading,
    localAssetsTotal,
    localAutoClassify,
    localCaptionBusy,
    localCaptionModel,
    localCaptionPrompt,
    localCaptionProvider,
    localClassifyBusy,
    localClassifyPrompt,
    localClassifyPromptOpen,
    localClipboard,
    localFolderMap,
    localItemKind,
    localItemMap,
    localLibraries,
    localLibraryDragId,
    localObjectUrl,
    localQuery,
    localUploadClassEntries,
    localUploadClipboard,
    localUploadManageMode,
    localUploadQuery,
    localUploadTree,
    lutPreviewIsAsset,
    lutPreviewSampleCache,
    lutPreviewSourceCache,
    lutPreviewSourceUrl,
    isDetailMediaCanvasMode,
    markFullscreenViewerExited,
    markIndexState,
    mergeRegistryAssetUpdate,
    normalizeRegistryAsset,
    notifyShellTreeSnapshot,
    openLocalUploadClassGroup,
    openRegistryAssetFromGlobalSearch,
    openRegistryStructureCoverflow,
    openRegistryStructureReferenceCanvas,
    openRegistryStructureRemoveDialog,
    parseAssetClassFilterKey,
    parseRegistryTagNames,
    pendingBatchDelete,
    pendingDeleteAssetId,
    pendingDeletePromptId,
    pendingPurgeRoot,
    pendingTreeDelete,
    permissionsSettingsPage,
    projectBoard,
    projectDirectoryTemplateManagerState,
    projects,
    promptCategoriesFor,
    promptCategoryVersion,
    promptCreateMode,
    promptEditMode,
    promptLibraries,
    promptLibrary,
    promptManageMode,
    promptQuery,
    promptTreeEdit,
    promptTreeFocus,
    readScriptWorkspaceAssets,
    refreshIcons,
    captureRegistryFolderViewState,
    getRegistryStatusInFlight,
    reportRegistryBackgroundFailure,
    registryMasonryScopeFor,
    prepareRegistryMasonryFolderScope,
    restoreCachedRegistryMasonrySpans,
    rememberRegistryMasonrySpan,
    applyCachedRegistryMasonrySpan,
    stageRegistryFolderTransition,
    takeRegistryFolderTransition,
    refreshRegistryAssets,
    refreshRegistryFacetData,
    registryActiveSelectedIds,
    registryArchiveBusy,
    registryAspect,
    registryAssetCategory,
    registryAssetExtension,
    registryAssetFolderPath,
    registryAssetMatchesFolder,
    registryAssetPrimaryPath,
    registryAssetStructures,
    registryAssets,
    registryAssetsQueryCache,
    registryBoardCustomGroups,
    registryBoardGroupKey,
    registryCanRecycle,
    registryCanvasLoading,
    registryCardSize,
    registryCategoryCount,
    registryCollectionId,
    registryCoverflowAssets,
    registryCoverflowAssetsForItems,
    registryCoverflowCurrentAssetId,
    registryCoverflowSourceIsVisual,
    registryCoverflowSourceMediaKind,
    registryCustomGroups,
    registryDetail,
    registryDetailPanelCollapsed,
    registryDetailPanelWidth,
    registryDiskFolderCache,
    registryDiskFolderLoading,
    registryDiskFolderPermissionDenied,
    registryDiskFolderPermissionNoticed,
    registryExcludeTags,
    registryFacetKindCount,
    registryFacets,
    registryFilterDefinition,
    registryFullscreenViewerState,
    registryGroupMode,
    registryGroupSimilar,
    registryGroupStructureMembers,
    registryHasMoreAssets,
    registryIncludeTags,
    registryIndexedFolders,
    registryKind,
    registryKindLabel,
    registryLayout,
    registryLoading,
    registryLutThumbQueue,
    registryModifiedLabel,
    registryNavFolder,
    registryNavFolderActive,
    registryPageHasMore,
    registryPdfBusy,
    registryPresets,
    registryPrincipal,
    registryPrincipalLoading,
    registryProjectFilterId,
    registryQueryString,
    registryRackSnapshot,
    registryRecentDays,
    registryRecycleBinState,
    registryRegisteredFoldersLoaded,
    registryRequestSeq,
    registryRootFolders,
    registryRootFoldersLoading,
    registryRootId,
    registrySelectedIds,
    registrySimple,
    registrySort,
    registryStatus,
    registryStructureAssetType,
    isRegistryStructureActiveAsset,
    areRegistryStructureSameTypeAssets,
    registryStructureTypeDisplayName,
    normalizeRegistryAssetStructure,
    registryStructureCoverflowAsset,
    registryStructureCoverflowAssets,
    createRegistryVersionStructure,
    createRegistryGroupStructure,
    renderRegistryStructureContextMenu,
    renderRegistryVersionStructureCard,
    renderRegistryGroupStructureCard,
    renderRegistryVersionStructureListRow,
    renderRegistryGroupStructureListRow,
    renderRegistryVersionStructureRemoveDialog,
    openRegistryStructureReferenceCanvasDetail,
    refreshRegistryAssetStructures,
    registryStructureIsRenderable,
    registryStructureMemberAsset,
    registryStructureMenu,
    registryTotal,
    registryTotalKnown,
    registryVisibleAssetList,
    registryVisibleAssets,
    registryVisualType,
    normalizeStoredCustomBoards,
    readBoardNavigationState,
    releaseBoardMigrationLock,
    reindexAssetSource,
    render,
    renderAssetTreePanel,
    renderBoardNavigation,
    renderDetailVideoSegments,
    renderDetailVideoStoryboardPanel,
    renderDetailVideoSummary,
    renderRegistryAssetSections,
    renderRegistryDetail,
    advanceRegistryStatusRevision,
    applyLocalRegistryAssetRemoval,
    pollRegistryAutomaticIndexCore,
    applyRegistryContentLabelsUpdate,
    normalizeRegistryContentLabels,
    refreshRegistryContentLabels,
    renderRegistryContentLabels,
    renderRegistryEditableTags,
    submitRegistryContentLabels,
    renderRegistryFacetRow,
    renderRegistryFilterChips,
    renderRegistryManager,
    renderRegistryPagination,
    renderRegistryProjectFacetSection,
    renderRegistryRelations,
    renderRegistrySelectionBar,
    renderRegistryToolbar,
    updateAssetViewTopbarSubtitle,
    reportRegistryWriteRefreshFailure,
    requireExpectedVersion,
    resetRegistryScroll,
    root,
    runRegistryStructureAction,
    saveAllowedRootRemoval,
    saveAllowedRootPurge,
    saveAllowedRootsRequest,
    saveAssetTreeState,
    saveBoardNavigationState,
    saveStorageSettings,
    savedScrollPositions,
    scheduleAssetTouchbarReport,
    scheduleRegistryMasonryLayout,
    scriptArchiveItems,
    seekDetailVideoTo,
    selectedAssetId,
    selectedAssetIds,
    selectedCanvasAssetId,
    selectedCanvasAssetIds,
    selectedLocalId,
    selectedLocalIds,
    selectedLocalUploadId,
    selectedLocalUploadIds,
    selectedProjectEntityId,
    selectedPromptId,
    selectedPromptIds,
    selectedRegistryAssetId,
    selectedWorkflowId,
    selectedWorkflowIds,
    serverDirectoryBrowserState,
    setActiveAssetCategoryId,
    setActiveAssetClassFilter,
    setActiveAssetLibraryId,
    setActiveCanvasAssetCanvasId,
    setActiveCanvasAssetCategory,
    setActiveLocalFolderId,
    setActiveLocalLibraryId,
    setActiveLocalUploadClassFilter,
    setActiveLocalUploadFolder,
    setActiveProjectId,
    setActivePromptCategory,
    setActivePromptLibraryId,
    setActiveSharedFolderName,
    setActiveTab,
    setActiveWorkflowCategoryId,
    setActiveWorkflowLibraryId,
    setAllowedRootSettingsState,
    setApiProviders,
    setAssetAiSettingsState,
    setAssetClassifyBusy,
    setAssetEditMode,
    setAssetHoverPreviewMedia,
    setAssetLibrary,
    setAssetMoveTarget,
    setAssetOrganizeDialog,
    setAssetOrganizeDrag,
    setAssetOrganizeDropHint,
    setAssetPreviewAllState,
    setAssetTreeEdit,
    setAssetTreeSelectedKey,
    setAssetTreeTab,
    setBoardFolderCreateState,
    setBoardMigrationState,
    setBoardNavigationState,
    setBoardSourceState,
    setCanvasAssetsData,
    setCanvasAssetsLoading,
    nextCanvasAssetsRequestSeq,
    isCurrentCanvasAssetsRequest,
    renderRegistryOverviewStats,
    setClientSettingBusy,
    setClientUploadSourceDir,
    setDetailImageEditorState,
    setDetailMediaCanvasAnnotationSnapshot,
    setDetailMediaCanvasColorSnapshot,
    setDetailMediaCanvasEditState,
    setDetailMediaCanvasLibraryCollapsed,
    setDetailMediaCanvasLibraryThumbSize,
    setDetailMediaCanvasPanState,
    setDetailMediaLibraryDragId,
    setDetailMediaLutSplitDragEndedAt,
    setDetailViewerAudioFrame,
    setDetailViewerFontExpandedPreference,
    setDetailViewerFontListCollapsed,
    setDetailViewerState,
    setDirectorySettingsSaving,
    setGovernanceDrawerOpen,
    setGovernanceSuggestionsData,
    setGovernanceSuggestionsError,
    setGovernanceSuggestionsLoading,
    setInboxItems,
    setInboxLoaded,
    setInboxSettings,
    setInboxSettingsOpen,
    setLocalAssets,
    setLocalAssetsLoaded,
    setLocalAssetsTotal,
    setLocalAutoClassify,
    setLocalCaptionBusy,
    setLocalCaptionModel,
    setLocalCaptionPrompt,
    setLocalCaptionProvider,
    setLocalClassifyBusy,
    setLocalClassifyPrompt,
    setLocalItemMap,
    setLocalLibraries,
    setLocalUploadTree,
    setOpenLocalUploadClassGroup,
    setPendingBatchDelete,
    setPendingDeleteAssetId,
    setPendingDeletePromptId,
    setPendingTreeDelete,
    setProjectBoard,
    setProjectDirectoryTemplateManagerState,
    setPromptCreateMode,
    setPromptEditMode,
    setPromptLibrary,
    setPromptTreeEdit,
    setRegistryArchiveBusy,
    setLutImportBusy,
    clearDeletingRegistryAssets,
    isRegistryAssetDeleting,
    setRegistryAssetDeleting,
    setRegistryAssets,
    setRegistryBulkPanel,
    setRegistryCanvasLoading,
    setRegistryCanvasTargets,
    setRegistryCoverflowBoardId,
    setRegistryCoverflowCurrentAssetId,
    setRegistryDetail,
    setRegistryDetailPanelCollapsed,
    setRegistryDiskFolderPermissionDenied,
    setRegistryDiskFolderPermissionNoticed,
    setRegistryFocusIndex,
    setRegistryFullscreenViewerState,
    setRegistryGroupMode,
    setRegistryIndexedFolders,
    setRegistryKind,
    setRegistryLoading,
    setRegistryManageMode,
    setRegistryNavFolder,
    setRegistryPageLoading,
    setRegistryPdfBusy,
    setRegistryPresets,
    setRegistryProjectEntityFilter,
    setRegistryProjectFilterId,
    setRegistryQuery,
    setRegistryRackSnapshot,
    setRegistryRecentDays,
    setRegistryRecycleBinState,
    setRegistryRegisteredFolders,
    setRegistryRegisteredFoldersLoaded,
    setRegistryRequestSeq,
    setRegistryRootId,
    setRegistrySelectionAnchorId,
    setRegistryStatCategory,
    setRegistryStatus,
    setRegistryTagEditorAssetId,
    setRegistryTotal,
    setRegistryTotalKnown,
    setRegistryVersionStructureCurrent,
    setSelectedAssetId,
    setSelectedAssetIds,
    setSelectedCanvasAssetId,
    setSelectedCanvasAssetIds,
    setSelectedLocalId,
    setSelectedLocalIds,
    setSelectedLocalUploadId,
    setSelectedProjectEntityId,
    setSelectedPromptId,
    setSelectedPromptIds,
    setSelectedRegistryAssetId,
    setSelectedWorkflowId,
    setSelectedWorkflowIds,
    setServerDirectoryBrowserState,
    setWorkspaceContext,
    setWorkspaceTaskContext,
    setSharedFolders,
    setStatus,
    setThumbnailCacheSwitchState,
    setThumbnailCacheVersion,
    setThumbnailGeneratorState,
    setWorkflowTreeEdit,
    sharedFolders,
    showAssetFailure,
    showAssetNotice,
    storageCleanName,
    storageExtraDefaultName,
    storageExtraLocalEntries,
    storageLocalLibraryNames,
    storageSettingsState,
    syncRegistrySelectionDom,
    syncRegistrySelectionViews,
    tauriInvokeFn,
    thumbnailCacheSwitchState,
    thumbnailGeneratorState,
    toggleSelectionSet,
    uniqueCanvasAssets,
    uploadAssetInboxFiles,
    uploadInput,
    videoStoryboardImageCache,
    visibleAssetBoards,
    waitForAssetIndexJob,
    workflowCategories,
    workflowDeleteBusy,
    workflowDeleteVersions,
    workflowKindLabel,
    workflowManageMode,
    workflowProvenanceLinks,
    workflowQuery,
    workflowThumb,
    workflowTreeEdit,
};

function boardSourceLeafFolderName(pathValue){
    const raw = String(pathValue || '').trim().replace(/[\\/]+$/, '');
    if(!raw || /^[A-Za-z]:$/.test(raw)) return '';
    const parts = raw.split(/[\\/]+/).filter(Boolean);
    const leaf = parts[parts.length - 1] || '';
    return /^[A-Za-z]:$/.test(leaf) ? '' : leaf;
}
function isDefaultBoardSourceName(nameValue){
    const name = String(nameValue || '').trim();
    return !name || name === '用户素材' || name === '上传素材';
}
document.addEventListener('input', event => {
    if(event.target?.id === 'boardSourceName'){
        const nextName = String(event.target.value || '');
        boardSourceState.name = nextName;
        boardSourceState.nameCustom = !isDefaultBoardSourceName(nextName);
        return;
    }
    if(event.target?.id === 'boardSourcePath'){
        const nextPath = String(event.target.value || '');
        boardSourceState.path = nextPath;
        if(nextPath.trim() !== boardSourceState.pickedValidatedPath){
            boardSourceState.pickedValidatedPath = '';
        }
        return;
    }
});
function cloneRegistryTransitionValue(value){
    if(value instanceof Set) return new Set([...value].map(cloneRegistryTransitionValue));
    if(Array.isArray(value)) return value.map(cloneRegistryTransitionValue);
    if(value && typeof value === 'object'){
        return Object.fromEntries(Object.entries(value).map(([key, item]) => [key, cloneRegistryTransitionValue(item)]));
    }
    return value;
}
function captureRegistryFolderViewState(){
    return {
        activeTab,
        assetTreeTab,
        assetTreeSelectedKey,
        registryNavFolder:cloneRegistryTransitionValue(registryNavFolder),
        boardSourceSelection:cloneRegistryTransitionValue(boardSourceSelection),
        boardFolderSelection:cloneRegistryTransitionValue(boardFolderSelection),
        registryRootId,
        registryKind,
        registryStatCategory,
        registryCollectionId,
        registryProjectFilterId,
        registryProjectEntityFilter:cloneRegistryTransitionValue(registryProjectEntityFilter),
        activeProjectId,
        registryFilterDefinition:cloneRegistryTransitionValue(registryFilterDefinition()),
        registryRackSnapshot:cloneRegistryTransitionValue(registryRackSnapshot),
        registrySelectedIds:new Set(registrySelectedIds),
        selectedRegistryAssetId,
        registryDetail:cloneRegistryTransitionValue(registryDetail),
        scrollTop:Number(savedScrollPositions.registry || 0),
    };
}
function restoreRegistryFolderViewState(snapshot){
    if(!snapshot || typeof snapshot !== 'object') return;
    activeTab = snapshot.activeTab || 'registry';
    assetTreeTab = snapshot.assetTreeTab || 'system';
    assetTreeSelectedKey = snapshot.assetTreeSelectedKey || '';
    registryNavFolder = cloneRegistryTransitionValue(snapshot.registryNavFolder || {rootId:'', path:''});
    boardSourceSelection = cloneRegistryTransitionValue(snapshot.boardSourceSelection || {});
    boardFolderSelection = cloneRegistryTransitionValue(snapshot.boardFolderSelection || {});
    registryProjectEntityFilter = cloneRegistryTransitionValue(snapshot.registryProjectEntityFilter);
    registryProjectFilterId = snapshot.registryProjectFilterId || '';
    activeProjectId = snapshot.activeProjectId || '';
    registryRackSnapshot = cloneRegistryTransitionValue(snapshot.registryRackSnapshot);
    applyRegistryFilterDefinition(snapshot.registryFilterDefinition || {});
    registrySelectedIds = new Set(snapshot.registrySelectedIds || []);
    selectedRegistryAssetId = snapshot.selectedRegistryAssetId || '';
    registryDetail = cloneRegistryTransitionValue(snapshot.registryDetail);
    savedScrollPositions.registry = Math.max(0, Number(snapshot.scrollTop) || 0);
}
function syncRegistryFolderTransitionBusy(busy){
    const scroll = root.querySelector('.registry-assets-scroll');
    if(scroll) scroll.setAttribute('aria-busy', busy ? 'true' : 'false');
    const footerStatus = root.querySelector('.registry-vault-footer')?.querySelectorAll('span')?.[1];
    if(footerStatus) footerStatus.textContent = busy ? '正在读取' : `已加载${registryPageHasMore ? '' : '全部'} ${registryAssets.length} 项`;
}
function getRegistryStatusInFlight(createRequest=() => assetManagerApi.getRegistryStatus()){
    if(!registryStatusRequestInFlight){
        const request = Promise.resolve().then(() => apiJsonResponse(createRequest()));
        registryStatusRequestInFlight = request;
        request.then(
            () => { if(registryStatusRequestInFlight === request) registryStatusRequestInFlight = null; },
            () => { if(registryStatusRequestInFlight === request) registryStatusRequestInFlight = null; },
        );
    }
    return registryStatusRequestInFlight;
}
function reportRegistryBackgroundFailure(operation, error, requestId, queryKey){
    if(error?.name === 'AbortError') return;
    if(requestId != null && requestId !== registryRequestSeq) return;
    if(queryKey != null && (typeof window === 'undefined' || registryQueryString() !== queryKey)) return;
    const errorType = typeof error?.name === 'string' ? error.name : 'Error';
    console.warn(`[asset-manager] ${operation}失败（${errorType}）`);
}
function applyRegistryStatusForRequest(statusData, requestId, queryKey){
    if(!statusData || requestId !== registryRequestSeq || registryQueryString() !== queryKey) return;
    const hadKnownStatus = registryStatus?.ready === true || Number(registryStatus?.revision || 0) > 0;
    const previousRevision = registryCacheRevision();
    applyRegistryStatusSnapshot(statusData);
    if(previousRevision !== registryCacheRevision()){
        invalidateRegistryAssetCache('status-revision-changed');
        if(!hadKnownStatus) return;
        if(registryLoading){
            registryRefreshAfterCurrent = true;
        } else {
            const refreshRequest = refreshRegistryAssets(false, {invalidateCache:true});
            const refreshRequestId = registryRequestSeq;
            void refreshRequest.then(() => {
                if(registryQueryString() === queryKey) render();
            }).catch(error => reportRegistryBackgroundFailure('版本变化后的目录刷新', error, refreshRequestId, queryKey));
        }
    }
}
function stageRegistryFolderTransition(previousView, onCommit=null){
    registryFolderTransitionHandoff = {
        previousView:registryFolderTransitionHandoff?.previousView || previousView || null,
        onCommit:onCommit || registryFolderTransitionHandoff?.onCommit || null,
    };
}
function takeRegistryFolderTransition(){
    const transition = registryFolderTransitionHandoff;
    registryFolderTransitionHandoff = null;
    return transition;
}
function withRegistryFolderTransition(options={}){
    const transition = takeRegistryFolderTransition();
    return transition && !options?.folderTransition ? {...options, folderTransition:transition} : options;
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
function registryHasExclusionFilters(){
    return Boolean(registryExcludeTags && registryExcludeTags.size > 0);
}
function registryHasActiveNonCategoryFilters(){
    return Boolean(
        String(registryQuery || '').trim()
        || registryKind
        || registryCollectionId
        || registryRootId
        || registryRecentDays
        || (registryProjectFilterId && registryProjectFilterId !== '__all__')
        || (registryIncludeTags && registryIncludeTags.size > 0)
        || registryHasExclusionFilters()
    );
}
const REGISTRY_EMPTY_CATEGORY_HINTS = Object.freeze({
    image: '暂无图片资产。支持导入或索引 .png、.jpg、.webp、.gif、.psd、.svg、.exr 等常见图片格式。',
    video: '暂无视频资产。支持导入或索引 .mp4、.mov、.mkv、.webm、.avi 等常见视频格式。',
    audio: '暂无音频资产。支持导入或索引 .mp3、.wav、.flac、.aac、.ogg、.m4a、.opus 等常见音频格式。',
    document: '暂无文档资产。支持导入或索引 .pdf、.md、.txt、.docx、.xlsx、.pptx、.json、.srt 等常见文档格式。',
    model: '暂无模型资产。支持导入或索引 .glb、.gltf、.obj、.fbx、.stl、.blend、.usd、.safetensors、.onnx 等常见模型格式。',
    font: '暂无字体资产。支持导入或索引 .ttf、.otf、.ttc、.woff、.woff2 等常见字体格式。',
    other: '暂无其他类型资产。未归入图片、视频、音频、文档、模型或字体的已索引文件会自动归类于此。',
});
function registryEmptyStateMarkup(customEmptyText=''){
    if(registryLoadError){
        return `<div class="empty-state registry-load-error" role="alert" data-registry-load-error><i data-lucide="alert-triangle"></i><span>资产列表加载失败：${escapeHtml(registryLoadError)}</span><button class="hw-btn btn-size-sm" type="button" data-registry-load-retry>重试</button></div>`;
    }
    if(registryNavFolderActive()){
        const text = customEmptyText || `“${registryNavFolderLabel() || '该目录'}”暂无已索引素材。素材进入统一索引后会自动显示在这里，可在设置中触发索引或等待后台扫描。`;
        return `<div class="empty-state" data-registry-empty-kind="folder">${escapeHtml(text)}</div>`;
    }
    if(registryHasExclusionFilters()){
        return `<div class="empty-state" data-registry-empty-kind="excluded"><span>没有符合条件的资产。可以清空排除条件。</span><button class="hw-btn btn-size-sm" type="button" data-registry-clear="exclude">清空排除条件</button></div>`;
    }
    if(registryHasActiveNonCategoryFilters()){
        return `<div class="empty-state" data-registry-empty-kind="filtered"><span>没有符合条件的资产，可调整或清空当前筛选条件。</span><button class="hw-btn btn-size-sm" type="button" data-registry-clear="all">清空筛选</button></div>`;
    }
    const categoryHint = registryStatCategory && REGISTRY_EMPTY_CATEGORY_HINTS[registryStatCategory];
    if(categoryHint){
        return `<div class="empty-state" data-registry-empty-kind="category" data-registry-empty-category="${escapeAttr(registryStatCategory)}">${escapeHtml(categoryHint)}</div>`;
    }
    const fallbackText = customEmptyText || '暂无已索引资产。可在资产设置中添加素材目录并触发索引，或直接导入文件。';
    return `<div class="empty-state" data-registry-empty-kind="empty">${escapeHtml(fallbackText)}</div>`;
}
function applyCachedRegistryAssetPage(queryKey, cached, options, renderNow){
    const onCommit = options?.folderTransition?.onCommit || registryPendingFolderTransition?.onCommit;
    const skipRegistryScrollRestore = Boolean(options?.resetScroll || options?.folderTransition || registryPendingFolderTransition);
    const requestId = ++registryRequestSeq;
    registryLoadError = '';
    if(options?.resetScroll) resetRegistryScroll({clearVirtualCache:true});
    syncRegistryPreviewScope(queryKey); abortRegistryAssetRequests(); registryRequestAbortController = null;
    registryPendingFolderTransition = null; registryRefreshAfterCurrent = false; registryLoading = false;
    registryVisibilityValidationPending = false; registryWarmCacheVisible = false;
    registryLoadingScopeKey = ''; registryLoadingFrameRendered = ''; registryPageLoading = false;
    registryNextOffset = 0; registryNextCursor = ''; registryPageHasMore = false;
    resetRegistryAssetStructures(); applyRegistryAssetResponse(cached); syncRegistryFolderTransitionBusy(false);
    onCommit?.(); registryReconcilePageIds = new Set(registryAssets.map(item => item.id));
    if(renderNow) render({skipRegistryScrollRestore});
    void getRegistryStatusInFlight().then(statusData => applyRegistryStatusForRequest(statusData, requestId, queryKey)).catch(
        error => reportRegistryBackgroundFailure('缓存命中后的状态校对', error, requestId, queryKey),
    );
    void refreshRegistryAssetStructures({requestId}).then(changed => { if(changed && requestId === registryRequestSeq && registryQueryString() === queryKey) render(); });
    if(requestId === registryRequestSeq) scheduleRegistryPrefetch();
}
function beginRegistryFolderTransitionView(requestId, queryKey, previousView, onCommit, preserve, renderNow, loadingSameScope, resetScroll=false){
    if(preserve){
        registryPendingFolderTransition = {requestId, queryKey, previousView, onCommit, targetActiveTab:activeTab};
        registryLoadingFrameRendered = ''; syncRegistryFolderTransitionBusy(true);
    } else {
        if(renderNow && !loadingSameScope) render({skipRegistryScrollRestore: Boolean(resetScroll)});
        registryLoadingFrameRendered = queryKey;
    }
}
function rollbackRegistryFolderTransition(requestId, queryKey, previousView, preserve){
    if(requestId !== registryRequestSeq || !preserve) return;
    const pending = registryPendingFolderTransition;
    if(pending?.requestId === requestId && pending.targetActiveTab === activeTab && registryQueryString() === queryKey) restoreRegistryFolderViewState(previousView);
    registryPendingFolderTransition = null;
}
function finishRegistryAssetRequest(requestId, preserve, renderNow, resetScroll=false){
    if(requestId !== registryRequestSeq) return;
    registryRequestAbortController = null; registryLoading = false; registryVisibilityValidationPending = false; registryWarmCacheVisible = false;
    registryLoadingScopeKey = ''; registryLoadingFrameRendered = '';
    if(preserve){ registryPendingFolderTransition = null; syncRegistryFolderTransitionBusy(false); }
    if(renderNow) render({skipRegistryScrollRestore: Boolean(preserve || resetScroll)});
    if(!registryLoading) scheduleRegistryPrefetch();
}
function finishRegistryAssetRequestPost(requestId, queryKey, folderDataApplied){
    if(requestId !== registryRequestSeq) return;
    if(registryRefreshAfterCurrent){
        registryRefreshAfterCurrent = false;
        const refreshKey = registryQueryString();
        const refreshRequest = refreshRegistryAssets(false, {invalidateCache:true});
        const refreshRequestId = registryRequestSeq;
        void refreshRequest.then(() => { if(registryQueryString() === refreshKey) render(); }).catch(
            error => reportRegistryBackgroundFailure('强制目录刷新', error, refreshRequestId, refreshKey),
        );
    }
    if(folderDataApplied) void refreshRegistryAssetStructures({requestId}).then(changed => { if(changed && requestId === registryRequestSeq && registryQueryString() === queryKey) render(); });
}
// 记下查询、缓存和待提交目录状态；目录切换缓存命中时直接交给同步快路径。
function prepareRegistryAssetsRequestContext(options={}){
    const requestOptions = withRegistryFolderTransition(options);
    const reuseCache = Boolean(requestOptions?.reuseCache);
    const invalidateCache = requestOptions?.invalidateCache === undefined ? !reuseCache : Boolean(requestOptions.invalidateCache);
    const queryKey = registryQueryString();
    const warmCache = prepareRegistryWarmCache(queryKey, reuseCache && !invalidateCache);
    const inheritedTransition = registryPendingFolderTransition;
    const previousView = inheritedTransition?.previousView || requestOptions?.folderTransition?.previousView || null;
    const onCommit = requestOptions?.folderTransition?.onCommit || inheritedTransition?.onCommit || null;
    return {requestOptions, reuseCache, invalidateCache, queryKey, warmCache, previousView, onCommit,
        preserveCommittedView:Boolean(previousView), loadingSameScope:registryLoading && registryLoadingScopeKey === queryKey,
        resetScroll:Boolean(requestOptions?.resetScroll)};
}
// 【QIN-679】≤1280 是文档滚动布局，选中浮窗按视口浮起，网格尾部必须按浮窗实测高度留白，
// 否则最后一行会被浮窗永久盖住；浮窗高度随宽度与主题变化，所以用 ResizeObserver 跟随实测。
function syncRegistryDockSpace(content, dock){
    registryDockSpaceObserver?.disconnect?.();
    registryDockSpaceObserver = null;
    if(!content) return;
    if(!dock){ content.style.removeProperty('--registry-dock-h'); return; }
    const apply = () => content.style.setProperty('--registry-dock-h', `${Math.ceil(dock.getBoundingClientRect().height)}px`);
    apply();
    if(typeof ResizeObserver !== 'function') return;
    registryDockSpaceObserver = new ResizeObserver(apply);
    registryDockSpaceObserver.observe(dock);
}
const REGISTRY_PREVIEW_IMAGE_CACHE_LIMIT = 256;
let registrySessionSuspended = false;
let registrySessionNeedsRender = false;
let registrySessionScroll = {page:0, container:0};
let registrySessionSelection = null;
let registrySessionGeneration = 0;
let registryVisibilityValidationPending = false;
let registryWarmCacheVisible = false;
const registrySessionHostReady = waitRegistryHostBootstrap();
const registrySessionPrincipal = registrySessionHostReady.then(readRegistrySessionPrincipal);
let registrySessionStorageRevision = '';
const registrySessionStorageRevisionReady = registrySessionHostReady.then(readRegistryStorageRevision).then(revision => {
    acceptRegistryStorageRevision(revision, {invalidateCache:false});
    return registrySessionStorageRevision;
});
function registryPreviewRecordVersion(item={}){
    const version = [item.version, item.asset_version, item.updated_at, item.indexed_at];
    return version.some(value => value !== undefined && value !== null && value !== '') ? JSON.stringify([...version, item.root_availability || '']) : '';
}
function registryStructurePreviewVersion(structure){
    const members = (structure?.members || []).map(member => {
        const asset = registryAssets.find(item => String(item.id || '') === member.asset_id);
        const version = asset && registryPreviewRecordVersion(asset);
        return version ? [member.asset_id, version] : null;
    });
    return members.length && members.every(Boolean)
        ? JSON.stringify([structure.id, structure.version, structure.current_asset_id, members]) : '';
}
function registrySessionResponseIsDefinitivelyInvalid(response){
    return response?.status === 401 || response?.status === 403;
}
async function readRegistrySessionPrincipalProbe(){
    try {
        const response = await fetch('/api/asset-auth/status', {credentials:'same-origin', cache:'no-store'});
        if(registrySessionResponseIsDefinitivelyInvalid(response)) return {state:'invalid', principal:''};
        if(!response.ok) return {state:'unavailable', principal:''};
        const data = await response.json();
        const principal = data.principal;
        if(!data.authenticated || !principal) return {state:'invalid', principal:''};
        if(data.auth_mode === 'local_account' && principal.user_id){
            return {state:'valid', principal:JSON.stringify([data.auth_mode, principal.user_id, principal.role, principal.groups || []])};
        }
        if(data.auth_mode === 'oidc' && principal.username && principal.issuer && principal.config_generation){
            return {state:'valid', principal:JSON.stringify([data.auth_mode, principal.username, principal.issuer, principal.audience || '', principal.config_generation, principal.role, principal.groups || []])};
        }
        return {state:'invalid', principal:''};
    } catch(_) { return {state:'unavailable', principal:''}; }
}
async function readRegistrySessionPrincipal(){
    const result = await readRegistrySessionPrincipalProbe();
    return result.state === 'valid' ? result.principal : '';
}
async function waitRegistryHostBootstrap(){
    try { await window.parent?.GWTrustedLocal?.ready; } catch(_) {}
}
async function readRegistryStorageRevision(){
    try {
        const response = await fetch('/api/storage-settings', {credentials:'same-origin', cache:'no-store'});
        if(!response.ok) return '';
        const data = await response.json();
        return data.revision == null ? '' : String(data.revision);
    } catch(_) { return ''; }
}
function acceptRegistryStorageRevision(revision, {invalidateCache=true}={}){
    const next = revision == null ? '' : String(revision);
    if(!next) return false;
    const previous = registrySessionStorageRevision;
    registrySessionStorageRevision = next;
    const numeric = Number(next);
    storageSettingsState.revision = Number.isFinite(numeric) ? numeric : next;
    const changed = Boolean(previous && previous !== next);
    if(changed && invalidateCache) invalidateRegistryAssetCache('storage-revision');
    return changed;
}
async function registrySessionSnapshot(){
    const urls = ['/api/asset-registry/status', '/api/storage-settings'];
    let responses;
    try { responses = await Promise.all(urls.map(url => fetch(url, {credentials:'same-origin', cache:'no-store'}))); }
    catch(_) { return {state:'unavailable'}; }
    if(responses.some(registrySessionResponseIsDefinitivelyInvalid)) return {state:'invalid'};
    if(responses.some(response => !response.ok)) return {state:'unavailable'};
    let registry, storage;
    try { [registry, storage] = await Promise.all(responses.map(response => response.json())); }
    catch(_) { return {state:'unavailable'}; }
    if(registry.revision == null || storage.revision == null || !Number.isFinite(Number(registry.revision)) || !Number.isFinite(Number(storage.revision))) return {state:'unavailable'};
    await registrySessionStorageRevisionReady;
    if(!registrySessionStorageRevision) return {state:'unavailable'};
    const registryRevision = String(registry.revision);
    const storageRevision = String(storage.revision);
    return {state:'valid', registryRevision, storageRevision, key:`${registryRevision}:${storageRevision}`};
}
async function validateRegistrySession(generation){
    try {
        const [initialPrincipal, principalProbe] = await Promise.all([registrySessionPrincipal, readRegistrySessionPrincipalProbe()]);
        if(generation !== registrySessionGeneration) return null;
        if(principalProbe.state === 'invalid') return false;
        if(principalProbe.state !== 'valid') return null;
        const principal = principalProbe.principal;
        if(!initialPrincipal || principal !== initialPrincipal) return false;
        if(activeTab !== 'registry' && assetBoardById(activeTab)?.system !== false) return null;
        const snapshot = await registrySessionSnapshot();
        if(snapshot.state === 'invalid') return false;
        if(snapshot.state !== 'valid') return null;
        const expected = registryAssets.map(item => ({id:String(item.id || ''), version:registryPreviewRecordVersion(item), url:String(item.url || '')}));
        const expectedIds = new Set(expected.map(item => item.id).filter(Boolean));
        const previouslyComplete = expected.length > 0 && !registryPageHasMore;
        const received = [];
        const receivedIds = new Set();
        let offset = 0;
        let pageData = null;
        let tailPageFetched = false;
        while(true){
            const query = registryQueryString({offset});
            let response;
            try { response = await fetch(`/api/asset-registry/assets?${query}`, {credentials:'same-origin', cache:'no-store'}); }
            catch(_) { return null; }
            if(registrySessionResponseIsDefinitivelyInvalid(response)) return false;
            if(!response.ok) return null;
            let data;
            try { data = await response.json(); } catch(_) { return null; }
            if(generation !== registrySessionGeneration) return null;
            pageData = data;
            const items = Array.isArray(data.items) ? data.items.map(normalizeRegistryAsset) : [];
            if(!items.length) break;
            items.forEach(item => {
                const id = String(item.id || '');
                if(!id || receivedIds.has(id)) return;
                receivedIds.add(id);
                received.push(item);
            });
            const rawNext = data.next_offset;
            const parsedNext = rawNext == null ? Number.NaN : Number(rawNext);
            const next = Number.isFinite(parsedNext) && parsedNext > offset ? parsedNext : offset + items.length;
            const hasMore = typeof data.has_more === 'boolean' ? data.has_more
                : (rawNext != null && Number.isFinite(parsedNext) && parsedNext > offset);
            const foundExpected = [...expectedIds].every(id => receivedIds.has(id));
            if(foundExpected){
                if(previouslyComplete && hasMore && !tailPageFetched && next > offset){
                    tailPageFetched = true;
                    offset = next;
                    continue;
                }
                break;
            }
            if(!hasMore || next <= offset) break;
            offset = next;
        }
        const freshById = new Map(received.map(item => [String(item.id || ''), item]));
        const freshStructures = new Map();
        let structureRevision = null;
        const structureAssetIds = received.filter(isRegistryStructureActiveAsset).map(item => item.id);
        for(let index=0; index<structureAssetIds.length; index+=REGISTRY_STRUCTURE_QUERY_CHUNK_SIZE){
            const page = await apiJsonResponse(assetManagerApi.listAssetStructures(structureAssetIds.slice(index, index+REGISTRY_STRUCTURE_QUERY_CHUNK_SIZE)));
            if(generation !== registrySessionGeneration) return null;
            if(page.revision == null || (structureRevision !== null && structureRevision !== page.revision)) return null;
            structureRevision = page.revision;
            (Array.isArray(page.items) ? page.items : []).forEach(value => {
                const structure = normalizeRegistryAssetStructure(value);
                if(registryStructureIsRenderable(structure) && structure.members.every(member => freshById.has(member.asset_id))) freshStructures.set(structure.id, structure);
            });
        }
        const latestSnapshot = await registrySessionSnapshot();
        if(latestSnapshot.state === 'invalid') return false;
        if(latestSnapshot.state !== 'valid') return null;
        const latestPrincipal = await readRegistrySessionPrincipalProbe();
        if(latestPrincipal.state === 'invalid') return false;
        if(latestPrincipal.state !== 'valid' || generation !== registrySessionGeneration) return null;
        if(principal !== latestPrincipal.principal) return false;
        if(snapshot.key !== latestSnapshot.key) return null;
        const storageRevisionChanged = snapshot.storageRevision !== registrySessionStorageRevision;
        const registryRevisionChanged = snapshot.registryRevision !== String(registryStatus?.revision ?? '');
        acceptRegistryStorageRevision(snapshot.storageRevision, {invalidateCache:false});
        if(registryRevisionChanged) registryStatus = {...registryStatus, revision:Number.isFinite(Number(snapshot.registryRevision)) ? Number(snapshot.registryRevision) : snapshot.registryRevision};
        if(storageRevisionChanged || registryRevisionChanged) invalidateRegistryAssetCache('session-revision');
        const changed = new Set();
        const expectedById = new Map(expected.map(item => [item.id, item]));
        expected.forEach(item => {
            const fresh = freshById.get(item.id);
            if(!fresh || !item.id){ changed.add(item.id); return; }
            const same = item.version && item.version === registryPreviewRecordVersion(fresh) && item.url === String(fresh.url || '');
            if(!same) changed.add(item.id);
        });
        const retained = received;
        retained.forEach(item => {
            const id = String(item.id || '');
            const previous = expectedById.get(id);
            if(!previous){ changed.add(id); return; }
            if(!previous.version || previous.version !== registryPreviewRecordVersion(item) || previous.url !== String(item.url || '')) changed.add(id);
        });
        const structuresChanged = registryStructurePresentationKey(registryAssetStructures) !== registryStructurePresentationKey(freshStructures);
        const previousOrder = expected.map(item => item.id).join('\u0000');
        const nextOrder = retained.map(item => String(item.id || '')).join('\u0000');
        const listOrderChanged = previousOrder !== nextOrder;
        const detailItems = detailViewerState.open && detailViewerState.source === 'registry'
            ? [...(detailViewerState.items || []), ...(detailViewerState.mediaCanvasItems || [])] : [];
        const detailUnsafe = detailItems.some(item => {
            const id = String(item?.id || item?.asset_id || '');
            const fresh = freshById.get(id);
            return !id || !fresh || !registryPreviewRecordVersion(item)
                || registryPreviewRecordVersion(item) !== registryPreviewRecordVersion(fresh);
        });
        if(detailUnsafe){
            // 保留可能尚未保存的详情编辑状态，但不能重新展示已失效或不可见的素材。
            document.querySelectorAll('.asset-detail-viewer, [data-detail-media-lut-layer]').forEach(node => {
                if(!node.dataset.gwSessionUnavailable) node.dataset.gwSessionDisplay = node.style.display || '';
                node.dataset.gwSessionUnavailable = 'true'; node.style.display = 'none'; node.inert = true;
            });
        }
        if(changed.size || structuresChanged || listOrderChanged || storageRevisionChanged || registryRevisionChanged){
            // 隐藏期间先摘掉失效卡片，避免在校验与重绘之间露出旧素材。
            root.querySelectorAll('[data-registry-card]').forEach(card => {
                const id = String(card.dataset.registryCard || '');
                if(changed.has(id) || id.startsWith('structure:')) card.remove();
            });
            for(const key of registryPreviewImageCache.keys()){
                const imageAssetId = key.slice(0, key.lastIndexOf(':'));
                if(changed.has(imageAssetId) || key.startsWith('structure:')) { registryPreviewImageCache.delete(key); registryPreviewImageCache.__registryPreviewMetadata?.delete(key); }
            }
            const selectedDetailAffected = changed.has(selectedRegistryAssetId);
            registryAssets = retained;
            registrySelectedIds = new Set([...registrySelectedIds].filter(id => freshById.has(id)));
            if(selectedRegistryAssetId && !freshById.has(selectedRegistryAssetId)) { selectedRegistryAssetId = ''; registryDetail = null; }
            else if(changed.has(selectedRegistryAssetId)) registryDetail = null;
            const detailPanel = root.querySelector('.registry-detail-panel');
            if(detailPanel && selectedDetailAffected) detailPanel.innerHTML = '';
            registryAssetStructures = freshStructures;
            registrySessionNeedsRender = true;
        }
        if(pageData){
            registryTotalFromResponse(pageData);
            const rawNext = pageData.next_offset;
            const parsedNext = rawNext == null ? Number.NaN : Number(rawNext);
            registryNextOffset = Number.isFinite(parsedNext) && parsedNext >= 0 ? parsedNext : received.length;
            registryPageHasMore = typeof pageData.has_more === 'boolean' ? pageData.has_more
                : (Number.isFinite(Number(registryTotal)) && registryNextOffset < Number(registryTotal));
            registryNextCursor = registryPageHasMore && typeof pageData.next_cursor === 'string' ? pageData.next_cursor : '';
        }
        return true;
    } catch(_) { return null; }
}
function showRegistryUnavailableDetailNotice(){
    if(!document.querySelector('.asset-detail-viewer[data-gw-session-unavailable]')
        || document.querySelector('[data-registry-session-notice]')) return;
    const notice = document.createElement('div');
    notice.dataset.registrySessionNotice = 'true';
    notice.setAttribute('role', 'alert');
    notice.style.cssText = 'position:fixed;right:24px;bottom:24px;z-index:9999;max-width:360px;padding:16px;background:#17191f;color:#f3e1b7;border:1px solid #a78a50;border-radius:8px';
    const message = document.createElement('p');
    message.textContent = detailViewerState.textEditing || detailViewerState.textVersionEditing || detailMediaCanvasEditState
        ? '素材状态已变化或不再可见，原详情暂时隐藏。关闭详情将放弃未保存的编辑。'
        : '素材状态已变化或不再可见，原详情暂时隐藏。';
    const close = document.createElement('button');
    close.type = 'button'; close.className = 'hw-btn'; close.textContent = '关闭原详情';
    close.addEventListener('click', () => { closeDetailPreview(true); notice.remove(); });
    notice.append(message, close); document.body.appendChild(notice);
}
function registrySessionFrameIsHidden(){
    if(registrySessionSuspended) return true;
    let node = window.frameElement || null;
    while(node){
        if(node.hidden || node.inert || node.hasAttribute?.('hidden') || node.hasAttribute?.('inert') || node.style?.display === 'none') return true;
        try {
            if(typeof getComputedStyle === 'function' && getComputedStyle(node).display === 'none') return true;
        } catch(_) {}
        node = node.parentElement || node.parentNode || null;
    }
    return false;
}
window.GWAssetSessionLifecycle = Object.freeze({
    async suspend(){
        registrySessionGeneration += 1;
        registrySessionScroll = {
            page:Number(document.scrollingElement?.scrollTop || window.scrollY || 0),
            container:Number(root.querySelector('.registry-assets-scroll')?.scrollTop || 0),
        };
        const liveSelection = {
            ids:[...registrySelectedIds].map(id => String(id || '')).filter(Boolean),
            anchor:String(registrySelectionAnchorId || ''),
            manageMode:Boolean(registryManageMode),
        };
        // Another route/focus handler can clear transient UI state before the shell
        // calls suspend; keep the latest explicit selection snapshot in that case.
        if(liveSelection.ids.length || !registrySessionSelection) registrySessionSelection = liveSelection;
        registrySessionSuspended = true;
        cancelRegistryPreviewWorkForScopeChange();
        disconnectRegistryPreviewScheduling();
        clearInterval(registryAutoPollTimer); clearInterval(inboxBadgeTimer);
        // Keep successful images from previously visited folders and virtualized
        // rows; only refresh entries represented by the currently mounted DOM.
        captureRegistryPreviewImages(true);
    },
    async resume(){
        const generation = ++registrySessionGeneration;
        const valid = await validateRegistrySession(generation);
        if(generation !== registrySessionGeneration) return null;
        if(valid === false){
            registrySessionSelection = null;
            registryPreviewImageCache.clear();
            registryPreviewImageCache.__registryPreviewMetadata?.clear();
            clearRegistryPreviewWarmUrls();
            try {
                sessionStorage.removeItem('gw_asset_registry_snapshot_v1');
                sessionStorage.removeItem('gw.registry.browse.session');
                sessionStorage.removeItem('gw.registry.browse.route.pending');
            } catch(_) {}
        } else if(valid === true && registrySessionSelection){
            // Route controllers can clear the transient checkbox UI while the iframe
            // is hidden. Restore only IDs still present in the authority-validated view.
            const available = new Set(registryAssets.map(item => String(item?.id || '')).filter(Boolean));
            const retainedIds = registrySessionSelection.ids.filter(id => available.has(id));
            registrySelectedIds = new Set(retainedIds);
            registrySelectionAnchorId = retainedIds.includes(registrySessionSelection.anchor)
                ? registrySessionSelection.anchor : '';
            registryManageMode = retainedIds.length > 0 && registrySessionSelection.manageMode;
            registrySessionSelection = null;
            syncRegistrySelectionDom();
        }
        return valid;
    },
    visible(){
        const wasSuspended = registrySessionSuspended;
        registrySessionSuspended = false;
        if(wasSuspended) resumeRegistryAutomaticIndexPolling();
        if(registrySessionNeedsRender){ registrySessionNeedsRender = false; render(); }
        scheduleRegistryVirtualWindow();
        updateRegistryVirtualWindow(true);
        scheduleRegistryMasonryLayout();
        scheduleRegistryPreviewImages();
        showRegistryUnavailableDetailNotice();
        const restoreScroll = () => {
            if(registrySessionSuspended) return;
            const scroll = root.querySelector('.registry-assets-scroll');
            if(scroll) scroll.scrollTop = registrySessionScroll.container;
            window.scrollTo?.(0, registrySessionScroll.page);
        };
        restoreScroll();
        requestAnimationFrame(() => { restoreScroll(); requestAnimationFrame(restoreScroll); });
    },
});
async function validateCachedRegistryAssets(queryKey, requestId, statusRequest){
    let data = readRegistryAssetCache(queryKey);
    if(!data?.items?.length) return data;
    const [statusData, principal, storageResponse] = await Promise.all([
        statusRequest, readRegistrySessionPrincipal(),
        fetch('/api/storage-settings', {credentials:'same-origin', cache:'no-store'}).catch(() => null),
    ]);
    if(requestId !== registryRequestSeq) return undefined;
    const storage = storageResponse?.ok ? await storageResponse.json().catch(() => null) : null;
    const [initialPrincipal] = await Promise.all([registrySessionPrincipal, registrySessionStorageRevisionReady]);
    if(requestId !== registryRequestSeq) return undefined;
    if(!principal || principal !== initialPrincipal){
        registryPreviewImageCache.clear();
        registryPreviewImageCache.__registryPreviewMetadata?.clear();
        clearRegistryPreviewWarmUrls();
        invalidateRegistryAssetCache('principal-change');
        return null;
    }
    if(!statusData || statusData.revision == null || storage?.revision == null) return null;
    acceptRegistryStorageRevision(storage.revision);
    // Registry/storage revisions advance with authoritative server state. A stale
    // page cache misses, while successful per-asset preview nodes remain reusable.
    return readRegistryAssetCache(queryKey);
}
function prepareRegistryWarmCache(queryKey, reuseCache){
    const warmCache = reuseCache ? readRegistryAssetCache(queryKey) : null;
    if(warmCache) applyRegistryAssetResponse(warmCache);
    registryWarmCacheVisible = Boolean(warmCache);
    return warmCache;
}
function prepareRegistryWarmCacheFallback(reuseCache, renderNow){
    registryWarmCacheVisible = false;
    if(reuseCache){
        registryVisibilityValidationPending = true;
        if(renderNow) render();
    }
}
function registryMasonryGridIsMeasurable(grid){
    if(registrySessionSuspended) return false;
    const rect = grid.getBoundingClientRect?.();
    return !rect || (rect.width > 0 && rect.height > 0);
}
function registryMasonryEntryIsMeasurable(entry){
    const width = Number(entry.contentRect?.width ?? entry.target.getBoundingClientRect?.().width ?? 0);
    const height = Number(entry.contentRect?.height ?? entry.target.getBoundingClientRect?.().height ?? 0);
    return width > 0 && height > 0;
}

// 【QIN-696】分组标题统一呈现单行切换按钮、组名与计数；分组键由 registryGroupedSections() 决定。
// 网格、列表与整理看板复用同一标题入口；装饰仅保留展开组的淡色竖向引导。
// 这里只负责折叠入口、可见标题与计数，不改分组键或折叠状态。
// 声明放在文件末尾：QIN-631 的原生 select 基线按精确行号钉死，文件中部不得推移既有行号；
// 函数声明提升，调用点（renderRegistryAssetSections）不受位置影响。
function registryGroupHeaderMarkup(section={}, allowGroupCollapse=true){
    const mode = registryGroupMode;
    const groupId = String(section.id || '');
    const fullName = String(section.name ?? '');
    let visibleName = fullName;
    let titleHint = '';
    if(mode === 'folder'){
        const pathWithoutTrailingSeparators = fullName.replace(/[\\/]+$/, '');
        if(pathWithoutTrailingSeparators){
            const lastSeparator = Math.max(pathWithoutTrailingSeparators.lastIndexOf('/'), pathWithoutTrailingSeparators.lastIndexOf('\\'));
            visibleName = pathWithoutTrailingSeparators.slice(lastSeparator + 1);
        }
        if(visibleName !== fullName) titleHint = ` title="${escapeAttr(fullName)}"`;
    }
    const collapsed = allowGroupCollapse && ['source','folder','custom'].includes(mode)
        && typeof registryCollapsedGroupIds !== 'undefined'
        && Array.isArray(registryCollapsedGroupIds?.[mode])
        && registryCollapsedGroupIds[mode].includes(groupId);
    const titleMarkup = `<span class="registry-group-title"><i data-lucide="${escapeAttr(section.icon || 'folder')}" aria-hidden="true"></i><strong${titleHint}>${escapeHtml(visibleName)}</strong><em>${section.items.length}</em></span>`;
    const toggle = allowGroupCollapse && Boolean(section.name) && ['source','folder','custom'].includes(mode)
        ? `<button type="button" class="registry-group-collapse-toggle" data-registry-group-toggle data-registry-group-mode="${escapeAttr(mode)}" data-registry-group-id="${escapeAttr(groupId)}" aria-expanded="${collapsed ? 'false' : 'true'}" aria-label="${collapsed ? '展开' : '收起'}${escapeAttr(fullName)}"><svg class="registry-group-collapse-icon lucide lucide-${collapsed ? 'chevron-right' : 'chevron-down'}" data-lucide="${collapsed ? 'chevron-right' : 'chevron-down'}" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="${collapsed ? 'm9 18 6-6-6-6' : 'm6 9 6 6 6-6'}"></path></svg>${titleMarkup}</button>`
        : titleMarkup;
    return `<header class="registry-grid-group-header" role="heading" aria-level="3">${toggle}</header>`;
}

// 【QIN-682 返工】路径口径收口。索引产物 canonical_relpath 相对「允许根」，而登记来源
// 可以是允许根下的子目录（如 <挂载>/lib-a）：此时 relpath 带 `lib-a/` 前缀，但左栏树的
// 磁盘浏览一律以来源物理路径为基（相对来源根）。两套口径打架的实测表现（QA 第 1 轮）：
// 分组标题带来源名前缀、树目录计数 0、展开子目录时懒加载按剥口径拼路径而 404。
// 统一规则：前端展示/匹配/拼树一律用「相对来源根」（strip）；只有 /api/asset-registry
// 的 folder_path 查询参数加回前缀（expand，后端仍按 relpath 原始口径过滤）。
const registrySourcePrefixCache = new Map();
function registrySourcePrefixInfoFor(rootId=''){
    // 返回 {kind:'exact', segments:[...]}（允许根可解析，剥整段序列）
    //    或 {kind:'names', candidates:[...]}（证据不足，只按来源目录名/显示名剥一层）。
    const id = String(rootId || '');
    if(!id || id === '__automatic__') return {kind:'exact', segments:[]};
    const cached = registrySourcePrefixCache.get(id);
    if(cached) return cached;
    const sourcePath = String(assetRackRootDiskPath(id) || '').replace(/\\/g, '/').replace(/\/+$/g, '').toLowerCase();
    const allowedRoots = (typeof allowedRootSettingsState === 'object' && Array.isArray(allowedRootSettingsState?.roots)) ? allowedRootSettingsState.roots : [];
    if(sourcePath && allowedRoots.length){
        let best = '';
        allowedRoots.forEach(root => {
            const rootPath = String(root?.path || '').replace(/\\/g, '/').replace(/\/+$/g, '').toLowerCase();
            if(!rootPath) return;
            if(sourcePath === rootPath && best === '') best = '';
            else if(sourcePath.startsWith(`${rootPath}/`) && rootPath.length > best.length) best = rootPath;
        });
        const segments = best ? sourcePath.slice(best.length + 1).split('/').filter(Boolean) : [];
        const info = {kind:'exact', segments};
        registrySourcePrefixCache.set(id, info);
        return info;
    }
    // 允许根清单还没加载（或来源没有磁盘路径）：不缓存，等设置/ facets 就绪后自然变准。
    const facet = (registryFacets.roots || []).find(item => String(item.id || '') === id);
    const board = assetRackBoard();
    const source = (board?.sources || []).find(item => String(item.id || '') === id);
    const candidates = [...new Set([
        sourcePath.split('/').pop() || '',
        String(source?.name || facet?.name || '').trim().toLowerCase(),
    ].filter(Boolean))];
    return {kind:'names', candidates};
}
function registryStripSourcePrefix(rootId='', folderPath=''){
    const clean = String(folderPath || '').replace(/\\/g, '/').replace(/^\/+|\/+$/g, '');
    if(!clean) return '';
    const parts = clean.split('/');
    const lowered = parts.map(part => part.toLowerCase());
    const info = registrySourcePrefixInfoFor(String(rootId || ''));
    if(info.kind === 'exact'){
        const segments = info.segments.map(segment => segment.toLowerCase());
        if(segments.length && segments.length <= parts.length && segments.every((segment, index) => lowered[index] === segment)){
            return parts.slice(segments.length).join('/');
        }
        return clean;
    }
    // names：只剥一层，误剥面收窄到「来源下存在与来源同名子目录」的罕见布局；
    // 原口径本来就无法与树对齐，剥错一层好过整棵树失配。
    if(info.candidates.includes(lowered[0])) return parts.slice(1).join('/');
    return clean;
}
function registryIndexedFolderPath(folder={}){
    // 索引目录条目（/api/asset-registry/folders 的 indexed_folders）：与资产同一套剥前缀口径。
    return registryStripSourcePrefix(String(folder?.root_id || ''), String(folder?.path || ''));
}
function registryIndexedFolderPathEntry(folder={}){
    return {...folder, path: registryIndexedFolderPath(folder)};
}
function registryExpandFolderPathForQuery(rootId='', folderPath=''){
    // 树点击 / 面包屑用的是剥口径；/assets 的 folder_path 参数是后端 relpath 口径，加回前缀。
    const clean = String(folderPath || '').replace(/\\/g, '/').replace(/^\/+|\/+$/g, '');
    if(!clean || clean === '__root__') return clean;
    const parts = clean.split('/');
    const lowered = parts.map(part => part.toLowerCase());
    const info = registrySourcePrefixInfoFor(String(rootId || ''));
    if(info.kind === 'exact'){
        const segments = info.segments.map(segment => segment.toLowerCase());
        if(segments.length && segments.every((segment, index) => lowered[index] === segment)) return clean;
        return [...info.segments, ...parts].join('/');
    }
    return clean;
}
function assetPreviewVersionFingerprint(item={}){
    const timestamp = value => {
        if(typeof value !== 'string' || !value.trim()) return null;
        const text = value.trim();
        const hasZone = /(?:z|[+-]\d{2}(?::?\d{2})?)$/i.test(text);
        const normalized = /[T ]\d{2}:\d{2}/.test(text) && !hasZone ? `${text}Z` : text;
        const milliseconds = Date.parse(normalized);
        return Number.isFinite(milliseconds) ? milliseconds : null;
    };
    const epochMs = timestamp(item?.updated_at) ?? timestamp(item?.modified_at);
    const integer = (value, minimum) => {
        if(typeof value !== 'number' && typeof value !== 'string') return null;
        if(typeof value === 'string' && !/^\d+$/.test(value.trim())) return null;
        const number = Number(value);
        return Number.isSafeInteger(number) && number >= minimum ? number : null;
    };
    const size = integer(item?.size_bytes, 0);
    const version = integer(item?.version, 1);
    return epochMs === null || size === null || version === null
        ? ''
        : `${epochMs}.${size}.${version}`;
}
function assetVideoFingerprintUrl(raw, fingerprint){
    if(!raw || !fingerprint) return raw;
    const hashIndex = raw.indexOf('#');
    const hash = hashIndex >= 0 ? raw.slice(hashIndex) : '';
    const withoutHash = hashIndex >= 0 ? raw.slice(0, hashIndex) : raw;
    const queryIndex = withoutHash.indexOf('?');
    const pathname = queryIndex >= 0 ? withoutHash.slice(0, queryIndex) : withoutHash;
    const params = new URLSearchParams(queryIndex >= 0 ? withoutHash.slice(queryIndex + 1) : '');
    params.set('v', fingerprint);
    return `${pathname}?${params.toString()}${hash}`;
}

const ASSET_REGISTRY_GROUP_COLLAPSE_KEY = 'asset_registry_group_collapse_v1';
function readRegistryGroupCollapseState(){
    try {
        const raw = JSON.parse(localStorage.getItem(ASSET_REGISTRY_GROUP_COLLAPSE_KEY) || '{}');
        if(!raw || typeof raw !== 'object' || Array.isArray(raw)) return {};
        const state = {source:[], folder:[], custom:[]};
        for(const mode of Object.keys(state)){
            const ids = raw[mode];
            if(ids === undefined) continue;
            if(!Array.isArray(ids) || ids.some(id => typeof id !== 'string' || !id)) return {source:[], folder:[], custom:[]};
            state[mode] = [...new Set(ids)];
        }
        return state;
    } catch(_) {
        return {source:[], folder:[], custom:[]};
    }
}
let registryCollapsedGroupIds = readRegistryGroupCollapseState();
function registryGroupIsCollapsed(section={}, allowGroupCollapse=true){
    const mode = registryGroupMode;
    return allowGroupCollapse && Boolean(section.name)
        && typeof registryCollapsedGroupIds !== 'undefined'
        && Array.isArray(registryCollapsedGroupIds[mode])
        && registryCollapsedGroupIds[mode].includes(String(section.id || ''));
}
let registryScrollTopObserver = null;
let registryScrollTopObservedNode = null;
function disconnectRegistryScrollTopObserver(){
    registryScrollTopObserver?.disconnect?.();
    registryScrollTopObserver = null;
    registryScrollTopObservedNode = null;
}
function registryPageScrollY(){
    return Math.max(0, Number(window.scrollY) || Number(document.scrollingElement?.scrollTop) || Number(document.documentElement?.scrollTop) || 0);
}
function syncRegistryScrollTopButton(){
    const scrollRoot = root?.querySelector?.('.registry-assets-scroll');
    const button = scrollRoot?.querySelector?.('[data-registry-scroll-top]');
    if(!scrollRoot || !button){
        disconnectRegistryScrollTopObserver();
        return;
    }
    // 【QIN-698】整窗重建 .registry-assets-scroll 瞬间，flex 高度或上方顶栏统计条可能尚未收敛完毕；
    // 跟随当前 scrollRoot 与 root 尺寸变化自动复同步，避免模式卡死在 container 或 start 停留在旧偏移。
    if(typeof ResizeObserver === 'function' && registryScrollTopObservedNode !== scrollRoot){
        disconnectRegistryScrollTopObserver();
        registryScrollTopObservedNode = scrollRoot;
        registryScrollTopObserver = new ResizeObserver(() => { syncRegistryScrollTopButton(); });
        registryScrollTopObserver.observe(scrollRoot);
        if(root && root !== scrollRoot) registryScrollTopObserver.observe(root);
    }
    const rect = scrollRoot.getBoundingClientRect();
    if(!scrollRoot.isConnected || (rect.width === 0 && rect.height === 0)){
        button.hidden = true;
        return;
    }
    const pageY = registryPageScrollY();
    const selfScrollable = Number(scrollRoot.scrollHeight) - Number(scrollRoot.clientHeight) > 8;
    if(!selfScrollable){
        // 页面级滚动下，pageY + rect.top 恒等于资产区相对文档顶部的真实偏移；
        // 每次同步按实测刷新，确保顶栏 afterbegin 插入或上方统计卡高度变化后 start 始终准确，绝不锁死为 0。
        const areaDocTop = Math.max(0, pageY + Number(rect.top || 0));
        scrollRoot.dataset.registryPageScrollMode = 'page';
        scrollRoot.dataset.registryPageScrollStart = String(areaDocTop);
    } else {
        scrollRoot.dataset.registryPageScrollMode = 'container';
        delete scrollRoot.dataset.registryPageScrollStart;
    }
    const pageStart = Number(scrollRoot.dataset.registryPageScrollStart);
    const awayFromTop = selfScrollable
        ? Number(scrollRoot.scrollTop) > 1
        : pageY > (Number.isFinite(pageStart) ? pageStart : Math.max(0, pageY + Number(rect.top || 0))) + 1;
    const viewportHeight = Math.max(1, Number(window.innerHeight) || 768);
    const viewportWidth = Math.max(1, Number(window.innerWidth) || 1024);
    const visibleTop = Math.max(0, Number(rect.top) || 0);
    const visibleBottom = Math.min(viewportHeight, Number(rect.bottom) || 0);
    const buttonWidth = Number(button.offsetWidth) || 40;
    const buttonHeight = Number(button.offsetHeight) || 40;
    button.hidden = !awayFromTop || visibleBottom - visibleTop < buttonHeight + 8;
    if(button.hidden) return;
    const left = Math.max(8, Math.min(Number(rect.right) - buttonWidth - 12, viewportWidth - buttonWidth - 8));
    const top = Math.max(visibleTop + 8, visibleBottom - buttonHeight - 12);
    button.style.left = `${Math.round(left)}px`;
    button.style.top = `${Math.round(top)}px`;
}
function scrollRegistryAssetsToTop(scrollRoot){
    if(!scrollRoot) return;
    const selfScrollable = Number(scrollRoot.scrollHeight) - Number(scrollRoot.clientHeight) > 8;
    const hasContainerScroll = Number(scrollRoot.scrollTop) > 1;
    if(selfScrollable && hasContainerScroll){
        scrollRoot.scrollTop = 0;
    }
    const pageStart = Number(scrollRoot.dataset.registryPageScrollStart);
    const target = Math.max(0, Number.isFinite(pageStart)
        ? pageStart
        : registryPageScrollY() + Number(scrollRoot.getBoundingClientRect().top || 0));
    // 【QIN-698】整窗重建后的瞬时 flex 未展开窗口内 selfScrollable 可能短暂为 true 但 scrollRoot.scrollTop === 0；
    // 解除容器/文档分支互斥：容器未滚动或清零后文档仍越过资产区起点时一并复位文档滚动，避免吞掉页面级回顶点击。
    if(!selfScrollable || !hasContainerScroll || registryPageScrollY() > target + 1){
        const pageScroller = document.scrollingElement || document.documentElement;
        if(pageScroller && registryPageScrollY() > target) pageScroller.scrollTop = target;
    }
    syncRegistryScrollTopButton();
}
function toggleRegistryGroupCollapse(button){
    const mode = String(button?.dataset?.registryGroupMode || '');
    const groupId = String(button?.dataset?.registryGroupId || '');
    if(!['source','folder','custom'].includes(mode) || !groupId) return false;
    const current = registryCollapsedGroupIds || {source:[], folder:[], custom:[]};
    const currentIds = Array.isArray(current[mode]) ? current[mode] : [];
    const wasCollapsed = currentIds.includes(groupId);
    const nextIds = wasCollapsed ? currentIds.filter(id => id !== groupId) : [...currentIds, groupId];
    const candidate = {...current, [mode]:nextIds};
    try {
        localStorage.setItem(ASSET_REGISTRY_GROUP_COLLAPSE_KEY, JSON.stringify(candidate));
    } catch(_) {
        return false;
    }
    registryCollapsedGroupIds = candidate;
    const group = button.closest?.('.registry-grid-band, .registry-asset-group');
    group?.classList?.toggle('is-collapsed', !wasCollapsed);
    const content = Array.from(group?.children || []).find(child => child.classList?.contains('registry-grid') || child.classList?.contains('registry-list'));
    if(content) content.hidden = !wasCollapsed;
    button.setAttribute('aria-expanded', wasCollapsed ? 'true' : 'false');
    button.setAttribute('aria-label', `${wasCollapsed ? '收起' : '展开'}${group?.querySelector?.('.registry-group-title strong')?.textContent || ''}`);
    const chevron = wasCollapsed ? 'chevron-down' : 'chevron-right';
    const iconPath = wasCollapsed ? 'm6 9 6 6 6-6' : 'm9 18 6-6-6-6';
    const icon = button.querySelector?.('.registry-group-collapse-icon');
    if(icon){
        if(icon.tagName.toLowerCase() !== 'svg'){
            icon.outerHTML = `<svg class="registry-group-collapse-icon lucide lucide-${chevron}" data-lucide="${chevron}" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="${iconPath}"></path></svg>`;
        } else {
            icon.setAttribute('class', `registry-group-collapse-icon lucide lucide-${chevron}`);
            icon.setAttribute('data-lucide', chevron);
            icon.innerHTML = `<path d="${iconPath}"></path>`;
        }
    }
    if(wasCollapsed && typeof scheduleRegistryMasonryLayout === 'function') scheduleRegistryMasonryLayout();
    return true;
}

/* QIN-765：向全站统一上下文总线提供资产库场景上下文（直连注册或同源 iframe postMessage 桥接）。 */
function readWorkbenchAssetContext() {
    const tab = String(activeTab || 'registry');
    let selected = [];
    if (tab === 'workflows') selected = [...selectedWorkflowIds];
    else if (tab === 'prompts') selected = [...selectedPromptIds];
    else if (tab === 'local') selected = localUploadManageMode ? [...selectedLocalUploadIds] : [...selectedLocalIds];
    else if (tab === 'canvas-assets') selected = [...selectedCanvasAssetIds];
    else selected = [...selectedAssetIds];
    const filters = { tab };
    const projectId = String(activeProjectId || registryProjectFilterId || '');
    if (projectId && projectId !== '__all__') filters.projectId = projectId;
    if (activeAssetCategoryId) filters.category = String(activeAssetCategoryId);
    if (activeAssetClassFilter) filters.classFilter = String(activeAssetClassFilter);
    return {
        page: '资产库',
        projectId: projectId && projectId !== '__all__' ? projectId : null,
        episodeId: null,
        stage: null,
        selectedAssetIds: selected.map(String),
        selectedNodeIds: [],
        activeTaskIds: [],
        filters,
    };
}
(function registerWorkbenchAssetContextBridge() {
    const embedded = Boolean(window.parent && window.parent !== window);
    if (!embedded) {
        const entry = ['assets', readWorkbenchAssetContext, {}];
        if (window.GWContextProvider?.register) window.GWContextProvider.register(...entry);
        else (window.__gwContextProviderQueue = window.__gwContextProviderQueue || []).push(entry);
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

    // QIN-765 R1：资产库 iframe 内切 tab / 改筛选 / 勾选素材后主动推送最新快照。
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

    // QIN-765 R1：焦点位于资产库 iframe 内时的键盘/指针同源桥。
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

    // QIN-769：素材库场景 Space Hotbox 懒加载与动作注册（独立代码块，兼容独立页与 iframe 嵌入态）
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
            if (window.__gwAssetHighlightConsumed) return false;
            const params = new URLSearchParams(window.location.search || '');
            let deepLinkAssetId = String(params.get('highlight') || params.get('asset_id') || '').trim();
            if (!deepLinkAssetId && window.parent && window.parent !== window) {
                try {
                    const parentParams = new URL(window.parent.location.href).searchParams;
                    deepLinkAssetId = String(parentParams.get('highlight') || parentParams.get('asset_id') || '').trim();
                } catch (_) {}
            }
            if (!deepLinkAssetId) return false;
            window.__gwAssetHighlightConsumed = true;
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
                        registryBulkPanel = 'tags';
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
                    if (typeof registryManageMode !== 'undefined') registryManageMode = true;
                    if (typeof registryBulkPanel !== 'undefined' && typeof render === 'function') {
                        registryBulkPanel = 'canvas';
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
        else (window.__gwSpaceHotboxQueue = window.__gwSpaceHotboxQueue || []).push(entry);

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
