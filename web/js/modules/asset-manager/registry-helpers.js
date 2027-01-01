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

import {createAssetClassificationHelpers} from './classification.js';
import {workflowSourceId} from './workflow-assets.js';
import {detectJxlSupport} from './image-codec-fallback.js';
import {ASSET_CLASSIFICATION_LABELS, ASSET_CLASS_GROUPS, ASSET_LUT_PREVIEW_EXTENSIONS, ASSET_RACK_EXPANDED_KEY, DEFAULT_LOCAL_LIBRARY_NAME, PROMPT_SOURCE_SETTINGS_KEY, REGISTRY_STATUS_MERGE_BUDGET_MS, SYSTEM_ASSET_BOARDS} from './registry-constants.js';
import {saveRegistryBrowseSession, saveRegistryBrowseSessionForRoute} from './registry-session.js';
import {activeAssetClassFilter, activeAssetLibraryId, activeCanvasAssetCanvasId, activeCanvasAssetCategory, activeLocalLibraryId, activePromptLibraryId, clientJxlSupport, setDetailMediaCanvasCoverflowVisibleValue, setDetailMediaCanvasLibraryWidthValue, setDetailMediaCanvasMinimapVisible} from './registry-state-group.js';
import {ASSET_3D_PREVIEW_EXTENSIONS, ASSET_AUDIO_PREVIEW_EXTENSIONS, ASSET_FONT_PREVIEW_EXTENSIONS, ASSET_IMAGE_EXTENSIONS, ASSET_PREVIEW_EXTENSIONS, ASSET_VIDEO_EXTENSIONS, allowedRootMutationSeq, cachedMediaPreviewPlayer, directorySettingsAbortController, directorySettingsLoadSeq, initialRegistryProjectId, registryPrincipal, setAllowedRootMutationSeq, setAssetClipboardValue, setDirectorySettingsAbortController, setDirectorySettingsLoadSeq, setLocalClipboardValue, setLocalUploadClipboardValue} from './registry-state-structure.js';
import {assetLibrary, canvasAssetsData, canvasAssetsRequestSeq, localItemMap, localLibraries, promptLibrary, registryPrincipalLoading, setAssetRackCollapsedValue, setCanvasAssetsDataValue, setCanvasAssetsLoadingValue, setCanvasAssetsRequestSeq, setRegistryLoadingValue} from './registry-state.js';

function getCachedMediaPreviewPlayer() { return cachedMediaPreviewPlayer || (typeof window !== 'undefined' ? (window.GW?.bridges?.MediaPreviewPlayer || window.MediaPreviewPlayer || null) : null); }
const settingsPageMode = new URLSearchParams(location.search).get('settings') || '';
function tauriInvokeFn(){
    // 目录设置可能运行在 iframe 内；Tauri 注入与宿主同源，top 上同样可用。
    return window.__TAURI__?.core?.invoke || window.top?.__TAURI__?.core?.invoke || null;
}
const uploadInput = document.getElementById('assetUploadInput');
const assetTabsEl = document.getElementById('assetBoardTabs');
const registryFacetCompact = window.matchMedia('(max-width: 900px)');
function readPromptSourceSettings(){
    try {
        const value = JSON.parse(localStorage.getItem(PROMPT_SOURCE_SETTINGS_KEY) || '{}');
        return value && typeof value === 'object' ? value : {};
    } catch(_) {
        return {};
    }
}
function readAssetRackExpandedFolders(){
    try {
        const raw = JSON.parse(localStorage.getItem(ASSET_RACK_EXPANDED_KEY) || '[]');
        return (Array.isArray(raw) ? raw : []).map(String).filter(Boolean);
    } catch(_) { return []; }
}
const assetTreeExpanded = new Set();
const assetTreeProjectData = new Map();
const registryRootFolders = new Map();
const assetReindexRequests = new Map();
const registryRootFoldersLoading = new Set();
const registryPendingNewItems = new Map();
function registryStatusMergeBudget(){
    return new Promise(resolve => setTimeout(resolve, REGISTRY_STATUS_MERGE_BUDGET_MS));
}
const registryPreviewImageCache = new Map();
const registryPreviewInFlight = new Set();
const registryVirtualHeightCache = new Map();
const videoStoryboardImageCache = new Map();
const explicitRegistryProjectContext = Boolean(initialRegistryProjectId);
const registryProjectAssetCounts = new Map();
const workflowDeleteVersions = new Map();
const workflowDeleteBusy = new Set();
const detailMediaCanvasLibraryRootItemsCache = new Map();
const detailViewerTextCache = new Map();
const detailViewerFileInfoCache = new Map();
const detailViewerAudioWaveformCache = new Map();
const detailViewerMediaPreloads = new Map();
const ASSET_TEXT_PREVIEW_EXTENSIONS = new Set(['txt','md','markdown','csv','tsv','json','xml','yaml','yml','html','htm','srt','vtt','ass','ssa','rtf']);
const ASSET_OFFICE_PREVIEW_EXTENSIONS = new Set(['doc','docx','odt','ppt','pptx','odp','xls','xlsx','ods']);
const ASSET_FONT_PREVIEW_PUNCTUATION = `.,:;!?'"()[]{}-_/@#&%+=<>\\`;
const ASSET_EDITABLE_TEXT_EXTENSIONS = new Set(['txt','md','markdown','csv','tsv','json','xml','yaml','yml','html','htm','srt','vtt','ass','ssa']);
const ASSET_IMAGE_PREVIEW_EXTENSIONS = new Set(['jpg','jpeg','png','gif','webp','bmp','tiff','tif','heic','heif','avif','jxl','raw','svg','eps','psd','ai','cdr']);
const ASSET_BINARY_NON_TEXT_EXTENSIONS = new Set(['zip','aep']);
const ASSET_BROWSER_PREVIEW_EXTENSIONS = new Set(['jpg','jpeg','png','gif','webp','bmp','svg','avif']);
const ASSET_BROWSER_VIDEO_EXTENSIONS = new Set(['mp4','webm','mov','m4v']);
const LOCAL_MEDIA_EXTS = /\.(jpe?g|png|gif|webp|bmp|tiff?|heic|heif|avif|jxl|raw|svg|eps|psd|ai|cdr|pdf|txt|csv|tsv|json|xml|html?|md|rtf|docx?|odt|pptx?|odp|xlsx?|ods|stl|3mf|obj|fbx|gltf|glb|usd|usdz|step|stp|iges|igs|dxf|ply|3ds|dae|ifc|wrl|vrml|blend|c4d|max|ma|mb|ttf|otf|ttc|otc|woff2?|mp4|webm|mov|m4v|avi|mkv|flv|mts|m2ts|wmv|mpeg|mpg|ts|mxf|vob|ogv|3gp|mp3|wav|flac|ogg|m4a|aac)(\?|#|$)/i;
const SEARCH_INPUT_IDS = new Set(['registrySearch','assetSearch','workflowSearch','promptSearch','localSearch','localUploadSearch','canvasAssetSearch']);
function topbarToneForStatus(value){
    return /删除|移出|回收站|清除索引|清空|解除|已删|失败|错误|冲突|无权|权限不足|只读|暂不可用|未通过/.test(String(value ?? '')) ? 'danger' : 'info';
}
function escapeHtml(value=''){
    return String(value ?? '').replace(/[&<>"']/g, ch => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[ch]));
}
const ASSET_BOARD_MIGRATION_TAB_ID = globalThis.crypto?.randomUUID?.() || `tab_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 8)}`;
function defaultBoardNavigationState(){
    return {order:SYSTEM_ASSET_BOARDS.map(item => item.id), hidden:[], customBoards:[], migration:{status:'idle', blockedBoards:[], updatedAt:'', dismissedFingerprint:'', dismissedAt:'', lastRun:null, failedMessage:''}};
}
function allAssetBoards(){
    return [...SYSTEM_ASSET_BOARDS];
}
const OPTIONAL_DIRECTORY_FIELDS = new Set(['trash']);
function storageCleanName(value, fallback=DEFAULT_LOCAL_LIBRARY_NAME){
    const text = String(value || '').trim().replace(new RegExp('\\s+', 'g'), ' ');
    return text || fallback;
}
function canBrowseServerDirectories(){
    if(registryPrincipalLoading) return false;
    return String(registryPrincipal?.role || '').trim().toLowerCase() === 'admin';
}
function activeLocalLibrary(){ return localLibraries.find(lib => lib.id === activeLocalLibraryId) || localLibraries[0] || {id:'local', kind:'local', name:DEFAULT_LOCAL_LIBRARY_NAME, path:''}; }
function cancelGlobalDirectorySettingsLoad(){ setDirectorySettingsLoadSeq(directorySettingsLoadSeq + (1)); try { directorySettingsAbortController?.abort?.(); } catch(_) {} setDirectorySettingsAbortController(null); }
function withDirectorySettingsTimeout(task, ms, message, controller){ let timer = 0; const timeout = new Promise((_, reject) => { timer = setTimeout(() => { try { controller?.abort?.(); } catch(_) {} reject(new Error(message)); }, ms); }); return Promise.race([Promise.resolve(task), timeout]).finally(() => clearTimeout(timer)); }
function invalidateAllowedRootMutation(){
    setAllowedRootMutationSeq(allowedRootMutationSeq + (1));
}
function assetLibraries(){
    return Array.isArray(assetLibrary.libraries) && assetLibrary.libraries.length
        ? assetLibrary.libraries
        : [{id:'default', name:'默认资产库', categories:assetLibrary.categories || []}];
}
function isSystemPromptLibrary(lib){
    return !lib || lib.id === 'system';
}
const PROMPT_BUILTIN_CATEGORY_IDS = new Set(['view','storyboard','character','product','lighting','custom']);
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
function findLocalItem(id){
    return localItemMap.get(id) || null;
}
function canvasAssetCategories(){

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
function uniqueCanvasAssets(items){
    const seen = new Set();
    const result = [];
    (items || []).forEach(item => {

        // 注册表素材 url 如实为空，不得因缺 url 丢条目，仅按身份去重。
        const key = `${item.canvas_id || ''}::${item.url || item.asset_id || item.id || ''}`;
        if(!item?.url && !item?.asset_id && !item?.id) return;
        if(seen.has(key)) return;
        seen.add(key);
        result.push(item);
    });
    return result;
}
function activeCanvasAssetCanvas(){
    if(!activeCanvasAssetCanvasId) return null;

    return (canvasAssetsData.canvases || []).find(canvas => (canvas.canvas_id || canvas.id) === activeCanvasAssetCanvasId) || null;
}
function canvasKindLabel(kind){
    return kind === 'smart' ? '智能画布' : kind === 'reference' ? '参考画布' : '普通画布';
}
function findCanvasAssetItem(id){
    return (canvasAssetsData.items || []).find(item => item.id === id) || null;
}
function registryStructureId(value={}){
    return String(value?.id || value?.structure_id || '').trim();
}
const lutPreviewSourceCache = new Map();
const lutPreviewSampleCache = new Map();
function parseRegistryTagNames(value=''){
    return [...new Set(String(value || '').split(/[,，;；\n]+/).map(tag => tag.trim()).filter(Boolean))].slice(0, 30);
}
const GOVERNANCE_INFORMATIONAL_KINDS = new Set(['similar_names']);
const deletingAssetIds = new Set();
const dismissedInterruptedJobIds = new Set();
const REGISTRY_INDEX_TERMINAL_STATES = new Set(['succeeded', 'completed', 'failed', 'cancelled', 'interrupted']);
const REGISTRY_INDEX_TERMINAL_STATUS_RE = /^(?:已自动索引\s+\d+|素材库[“"].+[”"]索引(?:完成|失败)|上次索引已中断|后台索引(?:失败|已取消|已结束))/;
const registryContentLabelConflictByAsset = new Map();
const registryContentLabelBusyAssets = new Set();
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
const detailCopyFeedbackTimers = new WeakMap();
const detailMetaSettledIds = new Set();
const detailMetaResolvedMap = new Map();
const registryDiskFolderCache = new Map();
const registryDiskFolderLoading = new Map();
const assetAllowedRootPaths = new Map();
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
const VLM_UNCONFIGURED_ERROR_CODES = new Set(['VLM_MODEL_UNAVAILABLE', 'VLM_PROVIDER_UNAVAILABLE']);
const registryMasonrySpanCache = new Map();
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
const detailMediaLutCache = new Map();
const detailMediaLutSamples = new WeakMap();
const registryPreviewWatchdogs = new Map();
if(clientJxlSupport === null && typeof Image === 'function') void detectJxlSupport();
window.GWAssetBrowseSession = Object.freeze({save:saveRegistryBrowseSession, saveForRoute:saveRegistryBrowseSessionForRoute});
function gwSetAssetRackCollapsed(v){ setAssetRackCollapsedValue(v); }
function setRegistryLoading(v){ setRegistryLoadingValue(v); }
function gwSetAssetClipboard(v){ setAssetClipboardValue(v); }
function gwSetLocalClipboard(v){ setLocalClipboardValue(v); }
function gwSetLocalUploadClipboard(v){ setLocalUploadClipboardValue(v); }
function gwSetDetailMediaCanvasLibraryWidth(v){ setDetailMediaCanvasLibraryWidthValue(v); }
function gwSetDetailMediaCanvasMinimapVisible(v){ setDetailMediaCanvasMinimapVisible(v); }
function setCanvasAssetsData(v){ setCanvasAssetsDataValue(v); }
function setCanvasAssetsLoading(v){ setCanvasAssetsLoadingValue(Boolean(v)); }
function nextCanvasAssetsRequestSeq(){ setCanvasAssetsRequestSeq(canvasAssetsRequestSeq + (1)); return canvasAssetsRequestSeq; }
function isCurrentCanvasAssetsRequest(seq){ return seq === canvasAssetsRequestSeq; }
function gwSetDetailMediaCanvasCoverflowVisible(v){ setDetailMediaCanvasCoverflowVisibleValue(v); }
const registrySourcePrefixCache = new Map();
const directorySettingsPage = settingsPageMode === 'directories';
const permissionsSettingsPage = settingsPageMode === 'permissions';
function isTauriClientMode(){ return Boolean(tauriInvokeFn()); }
function promptSourceEnabled(sourceId, settings=readPromptSourceSettings()){
    return settings.enabled?.[sourceId] !== false;
}
const assetRackExpandedFolders = new Set(readAssetRackExpandedFolders());
function escapeAttr(value=''){ return escapeHtml(value); }
function canManageAllowedRoots(){ return canBrowseServerDirectories(); }
function activeLocalLibraryKind(){ return activeLocalLibrary().kind || activeLocalLibrary().id || 'local'; }
function activeLocalLibraryName(){ return storageCleanName(activeLocalLibrary().name, DEFAULT_LOCAL_LIBRARY_NAME); }
function activeAssetLibrary(){
    const libs = assetLibraries();
    return libs.find(lib => lib.id === activeAssetLibraryId) || libs[0] || null;
}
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
function workflowThumb(item){
    return `<div class="asset-file-icon workflow-file-icon"><i data-lucide="workflow"></i><span>${escapeHtml(workflowKindLabel(item))}</span></div>`;
}
function activeCanvasAssetCategoryInfo(){
    return canvasAssetCategories().find(cat => cat.id === activeCanvasAssetCategory) || canvasAssetCategories()[0] || {id:'all', name:'全部画布', count:0, canvas_count:0};
}
function canvasAssetCountForCanvas(canvasId){
    return uniqueCanvasAssets(canvasAssetsData.items || []).filter(item => item.canvas_id === canvasId).length;
}
function formatVideoSegmentRange(startSec, endSec){
    return `${formatVideoSegmentTime(startSec)}~${formatVideoSegmentTime(endSec)}`;
}
const embeddedSettingsPage = directorySettingsPage || permissionsSettingsPage;
if(permissionsSettingsPage && typeof document !== 'undefined'){
    document.documentElement?.classList?.add('directory-settings-page', 'permissions-settings-page');
}
function filteredPromptRegistryLibrary(lib){
    if(lib?.id !== 'image_prompt_registry') return lib;
    const settings = readPromptSourceSettings();
    const items = (lib.items || []).filter(item => promptSourceEnabled(item?.metadata?.source_id, settings));
    const sourceIds = new Set(items.map(item => item?.metadata?.source_id).filter(Boolean));
    return {...lib, items, categories:(lib.categories || []).filter(category => sourceIds.has(String(category.id || '').replace(/^registry_/, '')))};
}
function assetCategories(){
    return (activeAssetLibrary()?.categories || []).filter(cat => (cat.type || 'image') === 'image');
}
function assetClassificationEntriesForLibrary(lib=activeAssetLibrary()){
    const items = [];
    (lib?.categories || []).filter(cat => (cat.type || 'image') === 'image').forEach(cat => items.push(...(cat.items || [])));
    return assetClassificationEntriesForItems(items);
}
function assetSupportsImagePreview(item={}){
    const ext = assetFileExtension(item); return ext ? ASSET_PREVIEW_EXTENSIONS.has(ext) : (typeof assetKind === 'function' ? assetKind(item) : String(item?.kind || item?.type || '').trim().toLowerCase()) === 'image';
}
function canvasAssetViewTitle(){
    return activeCanvasAssetCanvas()?.title || activeCanvasAssetCategoryInfo().name || '画布资产';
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
function activeAssetClassEntry(){
    return assetClassificationEntriesForLibrary().find(entry => entry.key === activeAssetClassFilter) || null;
}
function activePromptLibrary(){
    const libs = promptLibraries();
    return libs.find(lib => lib.id === activePromptLibraryId) || libs[0] || null;
}
function activePromptCategories(){
    return promptCategoriesFor(activePromptLibrary());
}

export { ASSET_BINARY_NON_TEXT_EXTENSIONS, ASSET_BOARD_MIGRATION_TAB_ID, ASSET_BROWSER_PREVIEW_EXTENSIONS };
export { ASSET_BROWSER_VIDEO_EXTENSIONS, ASSET_EDITABLE_TEXT_EXTENSIONS, ASSET_FONT_PREVIEW_PUNCTUATION };
export { ASSET_OFFICE_PREVIEW_EXTENSIONS, ASSET_TEXT_PREVIEW_EXTENSIONS, GOVERNANCE_INFORMATIONAL_KINDS };
export { LOCAL_MEDIA_EXTS, OPTIONAL_DIRECTORY_FIELDS, REGISTRY_INDEX_TERMINAL_STATES };
export { REGISTRY_INDEX_TERMINAL_STATUS_RE, SEARCH_INPUT_IDS, VLM_UNCONFIGURED_ERROR_CODES, activeAssetClassEntry };
export { activeAssetLibrary, activeCanvasAssetCanvas, activeCanvasAssetCategoryInfo, activeLocalLibrary };
export { activeLocalLibraryKind, activeLocalLibraryName, activePromptCategories, activePromptLibrary };
export { alignTimeToFps, allAssetBoards, assetAllowedRootPaths, assetCategories, assetClassificationChips };
export { assetClassificationEntriesForItems, assetClassificationEntriesForLibrary, assetClassificationEntryGroup };
export { assetClassificationGroupIdForFilter, assetClassificationSearchText, assetFileExtension, assetKind };
export { assetLibraries, assetRackExpandedFolders, assetReindexRequests, assetSupportsImagePreview, assetTabsEl };
export { assetTreeExpanded, assetTreeProjectData, canBrowseServerDirectories, canManageAllowedRoots };
export { cancelGlobalDirectorySettingsLoad, canvasAssetCategories, canvasAssetCountForCanvas, canvasAssetViewTitle };
export { canvasKindLabel, defaultBoardNavigationState, deletingAssetIds, detailCopyFeedbackTimers };
export { detailMediaCanvasLibraryRootItemsCache, detailMediaLutCache, detailMediaLutSamples, detailMetaResolvedMap };
export { detailMetaSettledIds, detailViewerAudioWaveformCache, detailViewerFileInfoCache, detailViewerMediaPreloads };
export { detailViewerTextCache, directorySettingsPage, dismissedInterruptedJobIds, embeddedSettingsPage, escapeAttr };
export { escapeHtml, explicitRegistryProjectContext, findCanvasAssetItem, findLocalItem, formatAudioBitrate };
export { formatContentLabelResultSummary, formatMediaDuration, formatVideoSegmentRange, formatVideoSegmentTime };
export { getCachedMediaPreviewPlayer, groupedAssetClassificationEntries, gwSetAssetClipboard };
export { gwSetAssetRackCollapsed, gwSetDetailMediaCanvasCoverflowVisible, gwSetDetailMediaCanvasLibraryWidth };
export { gwSetDetailMediaCanvasMinimapVisible, gwSetLocalClipboard, gwSetLocalUploadClipboard };
export { invalidateAllowedRootMutation, isCurrentCanvasAssetsRequest, isSystemPromptLibrary, isTauriClientMode };
export { lutPreviewSampleCache, lutPreviewSourceCache, nextCanvasAssetsRequestSeq, parseAssetClassFilterKey };
export { parseRegistryTagNames, permissionsSettingsPage, promptCategoriesFor, promptLibraries };
export { registryContentLabelBusyAssets, registryContentLabelConflictByAsset, registryDiskFolderCache };
export { registryDiskFolderLoading, registryFacetCompact, registryMasonrySpanCache, registryPendingNewItems };
export { registryPreviewImageCache, registryPreviewInFlight, registryPreviewWatchdogs, registryProjectAssetCounts };
export { registryRootFolders, registryRootFoldersLoading, registrySourcePrefixCache, registryStatusMergeBudget };
export { registryStructureId, registryVirtualHeightCache, setCanvasAssetsData, setCanvasAssetsLoading };
export { setRegistryLoading, storageCleanName, tauriInvokeFn, topbarToneForStatus, uniqueCanvasAssets, uploadInput };
export { videoStoryboardImageCache, withDirectorySettingsTimeout, workflowDeleteBusy, workflowDeleteVersions };
export { workflowKindLabel, workflowThumb };
