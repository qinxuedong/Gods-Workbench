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

import {registryFullscreenViewerState} from './registry-state-group.js';
import {savedRegistryViewSettings} from './registry-state.js';

let mediaPreviewPlayerLoading = null, cachedMediaPreviewPlayer = null;
export function setMediaPreviewPlayerLoading(value) { mediaPreviewPlayerLoading = value; return value; }
export function setCachedMediaPreviewPlayer(value) { cachedMediaPreviewPlayer = value; return value; }
let directorySettingsReady = false;
export function setDirectorySettingsReady(value) { directorySettingsReady = value; return value; }
let directorySettingsError = '';
export function setDirectorySettingsError(value) { directorySettingsError = value; return value; }
let currentStatusText = '准备就绪';
export function setCurrentStatusText(value) { currentStatusText = value; return value; }
let currentIndexState = '';
export function setCurrentIndexState(value) { currentIndexState = value; return value; }
let activeTab = 'registry';
export function setActiveTabValue(value) { activeTab = value; return value; }
let assetOrganizeMenu = null;
export function setAssetOrganizeMenu(value) { assetOrganizeMenu = value; return value; }
let assetOrganizeVersion = 0;
export function setAssetOrganizeVersion(value) { assetOrganizeVersion = value; return value; }
let workspaceContext = null;
export function setWorkspaceContextValue(value) { workspaceContext = value; return value; }
let workspaceTaskContext = null;
export function setWorkspaceTaskContextValue(value) { workspaceTaskContext = value; return value; }
let boardMigrationSeq = 0;
export function setBoardMigrationSeq(value) { boardMigrationSeq = value; return value; }
let boardSourceSelection = {};
export function setBoardSourceSelection(value) { boardSourceSelection = value; return value; }
let boardFolderSelection = {};
export function setBoardFolderSelection(value) { boardFolderSelection = value; return value; }
let boardGroupSelection = {};
export function setBoardGroupSelection(value) { boardGroupSelection = value; return value; }
let boardReferenceCanvasSelection = {};
export function setBoardReferenceCanvasSelection(value) { boardReferenceCanvasSelection = value; return value; }
let registryAssetStructures = new Map();
export function setRegistryAssetStructures(value) { registryAssetStructures = value; return value; }
let registryStructureMenu = null;
export function setRegistryStructureMenu(value) { registryStructureMenu = value; return value; }
let registryStructureMutationId = '';
export function setRegistryStructureMutationId(value) { registryStructureMutationId = value; return value; }
let registryStructureRemoveState = {open:false, structureId:'', busy:false, error:'', trigger:null};
export function setRegistryStructureRemoveState(value) { registryStructureRemoveState = value; return value; }
let registryFacets = {kinds:[], categories:[], tags:[], collections:[], roots:[]};
export function setRegistryFacets(value) { registryFacets = value; return value; }
let registryAutoPollTimer = 0;
export function setRegistryAutoPollTimer(value) { registryAutoPollTimer = value; return value; }
let registryAutoPollBusy = false;
export function setRegistryAutoPollBusy(value) { registryAutoPollBusy = value; return value; }
let registryReconcilePageIds = new Set();
export function setRegistryReconcilePageIds(value) { registryReconcilePageIds = value; return value; }
let registryPendingNewIds = new Set();
export function setRegistryPendingNewIds(value) { registryPendingNewIds = value; return value; }
let registryPendingVanishedIds = new Set();
export function setRegistryPendingVanishedIds(value) { registryPendingVanishedIds = value; return value; }
let registryBootstrapCompleted = false;
export function setRegistryBootstrapCompleted(value) { registryBootstrapCompleted = value; return value; }
let registryBootstrapGeneration = 1;
export function setRegistryBootstrapGeneration(value) { registryBootstrapGeneration = value; return value; }
let registryBootstrapSettledGeneration = 0;
export function setRegistryBootstrapSettledGeneration(value) { registryBootstrapSettledGeneration = value; return value; }
let registryBootstrapSettled = null;
export function setRegistryBootstrapSettled(value) { registryBootstrapSettled = value; return value; }
let registrySyncBusy = false;
export function setRegistrySyncBusy(value) { registrySyncBusy = value; return value; }
let registryBootstrapError = '';
export function setRegistryBootstrapError(value) { registryBootstrapError = value; return value; }
let registryLoadError = '';
export function setRegistryLoadError(value) { registryLoadError = value; return value; }
let registryQuery = '';
export function setRegistryQueryValue(value) { registryQuery = value; return value; }
let registrySearchMode = 'lexical_only';
export function setRegistrySearchMode(value) { registrySearchMode = value; return value; }
let registrySemanticReason = null;
export function setRegistrySemanticReason(value) { registrySemanticReason = value; return value; }
let registryCollectionId = '';
export function setRegistryCollectionId(value) { registryCollectionId = value; return value; }
let registrySort = 'newest';
export function setRegistrySort(value) { registrySort = value; return value; }
let registrySortManualForQuery = false;
export function setRegistrySortManualForQuery(value) { registrySortManualForQuery = value; return value; }
let registryContentLabelBusy = false;
export function setRegistryContentLabelBusy(value) { registryContentLabelBusy = value; return value; }
let registrySelectedIds = new Set();
export function setRegistrySelectedIds(value) { registrySelectedIds = value; return value; }
let touchbarReportRevision = 0;
export function setTouchbarReportRevision(value) { touchbarReportRevision = value; return value; }
let touchbarReportTimer = 0;
export function setTouchbarReportTimer(value) { touchbarReportTimer = value; return value; }
let registryPrincipal = null;
export function setRegistryPrincipal(value) { registryPrincipal = value; return value; }
let registryGroupSimilar = false;
export function setRegistryGroupSimilar(value) { registryGroupSimilar = value; return value; }
let registryAspect = savedRegistryViewSettings.aspect === 'square' ? 'square' : 'original';
export function setRegistryAspect(value) { registryAspect = value; return value; }
let registrySimple = savedRegistryViewSettings.simple !== false;
export function setRegistrySimple(value) { registrySimple = value; return value; }
let registryExpandedStacks = new Set();
export function setRegistryExpandedStacks(value) { registryExpandedStacks = value; return value; }
let registryNextOffset = 0;
export function setRegistryNextOffset(value) { registryNextOffset = value; return value; }
let registryNextCursor = '';
export function setRegistryNextCursor(value) { registryNextCursor = value; return value; }
let registryPageHasMore = false;
export function setRegistryPageHasMore(value) { registryPageHasMore = value; return value; }
let registryRequestAbortController = null;
export function setRegistryRequestAbortController(value) { registryRequestAbortController = value; return value; }
let registryPrefetchAbortController = null;
export function setRegistryPrefetchAbortController(value) { registryPrefetchAbortController = value; return value; }
let registryPrefetchInFlight = false;
export function setRegistryPrefetchInFlight(value) { registryPrefetchInFlight = value; return value; }
let registryPrefetchPromise = null;
export function setRegistryPrefetchPromise(value) { registryPrefetchPromise = value; return value; }
let registryPrefetchTimer = 0;
export function setRegistryPrefetchTimer(value) { registryPrefetchTimer = value; return value; }
let registryPrefetchTimerIdle = false;
export function setRegistryPrefetchTimerIdle(value) { registryPrefetchTimerIdle = value; return value; }
let registryStructureBootstrapPromise = null;
export function setRegistryStructureBootstrapPromise(value) { registryStructureBootstrapPromise = value; return value; }
let registryFocusRestoreId = '';
export function setRegistryFocusRestoreId(value) { registryFocusRestoreId = value; return value; }
let registryStatusRenderSignature = null;
export function setRegistryStatusRenderSignature(value) { registryStatusRenderSignature = value; return value; }
let registryProjectCountsStale = true;
export function setRegistryProjectCountsStale(value) { registryProjectCountsStale = value; return value; }
let savedScrollPositions = {registry: 0, assets: 0, workflows: 0, prompts: 0, local: 0, canvas: 0};
export function setSavedScrollPositions(value) { savedScrollPositions = value; return value; }
let registryDockSpaceObserver = null;
export function setRegistryDockSpaceObserver(value) { registryDockSpaceObserver = value; return value; }
let projects = [];
export function setProjects(value) { projects = value; return value; }
function requestedRegistryProjectId(){
    try {
        return String(new URLSearchParams(window.location.search).get('project_id') || '').trim();
    } catch(e){ return ''; }
}
let registryProjectFacetExpanded = false;
export function setRegistryProjectFacetExpanded(value) { registryProjectFacetExpanded = value; return value; }
let registryFirstScreenReady = false;
export function setRegistryFirstScreenReady(value) { registryFirstScreenReady = value; return value; }
let registryProjectCountsDirty = false;
export function setRegistryProjectCountsDirty(value) { registryProjectCountsDirty = value; return value; }
let registryProjectCountsScheduled = false;
export function setRegistryProjectCountsScheduled(value) { registryProjectCountsScheduled = value; return value; }
let avatarRegisterProvider = '';
export function setAvatarRegisterProvider(value) { avatarRegisterProvider = value; return value; }
let openAssetClassGroup = 'environment';
export function setOpenAssetClassGroup(value) { openAssetClassGroup = value; return value; }
let assetTreeFocus = 'category';
export function setAssetTreeFocus(value) { assetTreeFocus = value; return value; }
let promptTreeFocus = 'category';
export function setPromptTreeFocus(value) { promptTreeFocus = value; return value; }
let assetQuery = '';
export function setAssetQuery(value) { assetQuery = value; return value; }
let workflowQuery = '';
export function setWorkflowQuery(value) { workflowQuery = value; return value; }
let promptQuery = '';
export function setPromptQuery(value) { promptQuery = value; return value; }
let assetManageMode = false;
export function setAssetManageMode(value) { assetManageMode = value; return value; }
let workflowManageMode = false;
export function setWorkflowManageMode(value) { workflowManageMode = value; return value; }
let promptManageMode = false;
export function setPromptManageMode(value) { promptManageMode = value; return value; }
let assetClipboard = null;
export function setAssetClipboardValue(value) { assetClipboard = value; return value; }
let managedSelectionPointerGuard = null;
export function setManagedSelectionPointerGuard(value) { managedSelectionPointerGuard = value; return value; }
let marqueeState = null;
export function setMarqueeState(value) { marqueeState = value; return value; }
let registryMarqueeSuppressClickUntil = 0;
export function setRegistryMarqueeSuppressClickUntil(value) { registryMarqueeSuppressClickUntil = value; return value; }
let localFolderMap = new Map();
export function setLocalFolderMap(value) { localFolderMap = value; return value; }
let localQuery = '';
export function setLocalQuery(value) { localQuery = value; return value; }
let localManageMode = false;
export function setLocalManageMode(value) { localManageMode = value; return value; }
let localClipboard = null;
export function setLocalClipboardValue(value) { localClipboard = value; return value; }
let localAssetsCursor = '';
export function setLocalAssetsCursor(value) { localAssetsCursor = value; return value; }
let localAssetsHasMore = false;
export function setLocalAssetsHasMore(value) { localAssetsHasMore = value; return value; }
let localAssetsLoading = false;
export function setLocalAssetsLoading(value) { localAssetsLoading = value; return value; }
let localAssetsError = '';
export function setLocalAssetsError(value) { localAssetsError = value; return value; }
let localAssetsRequestId = 0;
export function setLocalAssetsRequestId(value) { localAssetsRequestId = value; return value; }
let localLibraryDragId = '';
export function setLocalLibraryDragId(value) { localLibraryDragId = value; return value; }
let localLibraryDragBlockUntil = 0;
export function setLocalLibraryDragBlockUntil(value) { localLibraryDragBlockUntil = value; return value; }
let selectedLocalUploadIds = new Set();
export function setSelectedLocalUploadIds(value) { selectedLocalUploadIds = value; return value; }
let localUploadQuery = '';
export function setLocalUploadQuery(value) { localUploadQuery = value; return value; }
let localUploadManageMode = false;
export function setLocalUploadManageMode(value) { localUploadManageMode = value; return value; }
let localUploadClipboard = null;
export function setLocalUploadClipboardValue(value) { localUploadClipboard = value; return value; }
let lightboxPanState = null;
export function setLightboxPanState(value) { lightboxPanState = value; return value; }
let assetNoticeTimer = 0, assetNoticeRemoveTimer = 0;
export function setAssetNoticeTimer(value) { assetNoticeTimer = value; return value; }
export function setAssetNoticeRemoveTimer(value) { assetNoticeRemoveTimer = value; return value; }
let inboxQuery = '';
export function setInboxQuery(value) { inboxQuery = value; return value; }
let inboxSourceFilter = '';
export function setInboxSourceFilter(value) { inboxSourceFilter = value; return value; }
let inboxBadgeTimer = 0;
export function setInboxBadgeTimer(value) { inboxBadgeTimer = value; return value; }
let referenceCanvasClickState = {id:'', at:0};
export function setReferenceCanvasClickState(value) { referenceCanvasClickState = value; return value; }
let canvasAssetQuery = '';
export function setCanvasAssetQuery(value) { canvasAssetQuery = value; return value; }
let canvasAssetSort = 'canvas_asc';
export function setCanvasAssetSort(value) { canvasAssetSort = value; return value; }
let canvasAssetManageMode = false;
export function setCanvasAssetManageMode(value) { canvasAssetManageMode = value; return value; }
let searchCompositionActive = false;
export function setSearchCompositionActive(value) { searchCompositionActive = value; return value; }
let searchRenderTimer = null;
export function setSearchRenderTimer(value) { searchRenderTimer = value; return value; }
let lastSearchCompositionEndAt = 0;
export function setLastSearchCompositionEndAt(value) { lastSearchCompositionEndAt = value; return value; }
let storageSettingsState = {open:false, tab:'boards', focusSection:'', dirs:{}, defaults:{}, revision:null, extraLocalDirs:[], extraLocalEntries:[], localLibraryNames:{}, localLibraryReadOnly:{}, hiddenAssetRootKeys:[], localLibraries:[]};
export function setStorageSettingsState(value) { storageSettingsState = value; return value; }
const ASSET_DOCUMENT_PREVIEW_EXTENSIONS = ['txt','md','markdown','rtf','pdf','csv','tsv','doc','docx','odt','ppt','pptx','odp','xls','xlsx','ods','html','htm','json','xml','yaml','yml','srt','vtt','ass','ssa'];
const ASSET_3D_PREVIEW_EXTENSIONS = ['stl','3mf','obj','fbx','gltf','glb','usd','usdz','step','stp','iges','igs','dxf','ply','3ds','dae','ifc','wrl','vrml','blend','c4d','max','ma','mb'];
const ASSET_FONT_PREVIEW_EXTENSIONS = ['ttf','otf','ttc','otc','woff','woff2'];
const ASSET_AUDIO_PREVIEW_EXTENSIONS = ['mp3','wav','flac','ogg','m4a','aac'];
const ASSET_IMAGE_EXTENSIONS = new Set(['jpg','jpeg','png','gif','webp','bmp','tiff','tif','heic','heif','avif','jxl','raw','svg','eps','psd','ai','cdr']);
const ASSET_VIDEO_EXTENSIONS = new Set(['mp4','webm','mov','m4v','avi','mkv','flv','mts','m2ts','wmv','mpeg','mpg','ts','mxf','vob','ogv','3gp']);
let scriptArchiveItems = [];
export function setScriptArchiveItems(value) { scriptArchiveItems = value; return value; }
var directorySettingsLoadSeq = 0, directorySettingsAbortController = null, directorySettingsPagehideBound = false;
export function setDirectorySettingsLoadSeq(value) { directorySettingsLoadSeq = value; return value; }
export function setDirectorySettingsAbortController(value) { directorySettingsAbortController = value; return value; }
export function setDirectorySettingsPagehideBound(value) { directorySettingsPagehideBound = value; return value; }
let allowedRootMutationSeq = 0;
export function setAllowedRootMutationSeq(value) { allowedRootMutationSeq = value; return value; }
let pendingPurgeRoot = null;
export function setPendingPurgeRoot(value) { pendingPurgeRoot = value; return value; }
let registryBuiltinLutsEnsured = false;
export function setRegistryBuiltinLutsEnsured(value) { registryBuiltinLutsEnsured = value; return value; }
let registryCacheInvalidatedBy = '';
export function setRegistryCacheInvalidatedBy(value) { registryCacheInvalidatedBy = value; return value; }
let registryFacetRefreshGeneration = 0;
export function setRegistryFacetRefreshGeneration(value) { registryFacetRefreshGeneration = value; return value; }
let assetViewRenderSeq = 0;
export function setAssetViewRenderSeq(value) { assetViewRenderSeq = value; return value; }
let assetViewTopbarSnapshot = null, lastFontsTopbarSubtitle = '', fontsTopbarObserver = null;
export function setAssetViewTopbarSnapshot(value) { assetViewTopbarSnapshot = value; return value; }
export function setLastFontsTopbarSubtitle(value) { lastFontsTopbarSubtitle = value; return value; }
export function setFontsTopbarObserver(value) { fontsTopbarObserver = value; return value; }
let activeIndexJobState = null;
export function setActiveIndexJobState(value) { activeIndexJobState = value; return value; }
let interruptedIndexJobState = null;
export function setInterruptedIndexJobState(value) { interruptedIndexJobState = value; return value; }
let indexRetryInFlight = false;
export function setIndexRetryInFlight(value) { indexRetryInFlight = value; return value; }
let registryAutoPollDisposed = false;
export function setRegistryAutoPollDisposed(value) { registryAutoPollDisposed = value; return value; }
let registryAutoPollVisibilityBound = false;
export function setRegistryAutoPollVisibilityBound(value) { registryAutoPollVisibilityBound = value; return value; }
let registryAutoPollVisibilityHandler = null;
export function setRegistryAutoPollVisibilityHandler(value) { registryAutoPollVisibilityHandler = value; return value; }
let assetAllowedRootPathsPromise = null;
export function setAssetAllowedRootPathsPromise(value) { assetAllowedRootPathsPromise = value; return value; }
let nativeFullscreenExitAbsorbEscape = false;
export function setNativeFullscreenExitAbsorbEscape(value) { nativeFullscreenExitAbsorbEscape = value; return value; }
var REGISTRY_PREVIEW_WARM_URL_LIMIT = 4000;
export function setREGISTRY_PREVIEW_WARM_URL_LIMIT(value) { REGISTRY_PREVIEW_WARM_URL_LIMIT = value; return value; }
let clientJxlProbePromise = null;
export function setClientJxlProbePromise(value) { clientJxlProbePromise = value; return value; }
var REGISTRY_CACHE_FIRST_MISS_THRESHOLD = 3;
export function setREGISTRY_CACHE_FIRST_MISS_THRESHOLD(value) { REGISTRY_CACHE_FIRST_MISS_THRESHOLD = value; return value; }
var REGISTRY_CACHE_FIRST_COOLDOWN_MS = 30000;
export function setREGISTRY_CACHE_FIRST_COOLDOWN_MS(value) { REGISTRY_CACHE_FIRST_COOLDOWN_MS = value; return value; }
var registryCacheFirstConsecutiveMisses = 0;
export function setRegistryCacheFirstConsecutiveMisses(value) { registryCacheFirstConsecutiveMisses = value; return value; }
var registryCacheFirstBypassUntil = 0;
export function setRegistryCacheFirstBypassUntil(value) { registryCacheFirstBypassUntil = value; return value; }
var REGISTRY_PREVIEW_RETRY_MAX = 2;
export function setREGISTRY_PREVIEW_RETRY_MAX(value) { REGISTRY_PREVIEW_RETRY_MAX = value; return value; }
var REGISTRY_PREVIEW_RETRY_BASE_MS = 350;
export function setREGISTRY_PREVIEW_RETRY_BASE_MS(value) { REGISTRY_PREVIEW_RETRY_BASE_MS = value; return value; }
let registryBrowseInteracted = false;
export function setRegistryBrowseInteracted(value) { registryBrowseInteracted = value; return value; }
let registrySessionReady = false;
export function setRegistrySessionReady(value) { registrySessionReady = value; return value; }
let deferredDomainsOpen = false;
export function setDeferredDomainsOpen(value) { deferredDomainsOpen = value; return value; }
let deferredDomainsFlushing = false;
export function setDeferredDomainsFlushing(value) { deferredDomainsFlushing = value; return value; }
let registrySessionSuspended = false;
export function setRegistrySessionSuspended(value) { registrySessionSuspended = value; return value; }
let registrySessionNeedsRender = false;
export function setRegistrySessionNeedsRender(value) { registrySessionNeedsRender = value; return value; }
let registrySessionSelection = null;
export function setRegistrySessionSelection(value) { registrySessionSelection = value; return value; }
let registrySessionGeneration = 0;
export function setRegistrySessionGeneration(value) { registrySessionGeneration = value; return value; }
let registryVisibilityValidationPending = false;
export function setRegistryVisibilityValidationPending(value) { registryVisibilityValidationPending = value; return value; }
let registryWarmCacheVisible = false;
export function setRegistryWarmCacheVisible(value) { registryWarmCacheVisible = value; return value; }
let lastRenderedAssetTab = activeTab;
export function setLastRenderedAssetTab(value) { lastRenderedAssetTab = value; return value; }
const initialRegistryProjectId = requestedRegistryProjectId();
const ASSET_PREVIEW_EXTENSIONS = new Set(['jxl',...ASSET_IMAGE_EXTENSIONS,...ASSET_DOCUMENT_PREVIEW_EXTENSIONS,...ASSET_3D_PREVIEW_EXTENSIONS,...ASSET_FONT_PREVIEW_EXTENSIONS,...ASSET_AUDIO_PREVIEW_EXTENSIONS]);
let fullscreenEscapeKeyDown = false;
export function setFullscreenEscapeKeyDown(value) { fullscreenEscapeKeyDown = value; return value; }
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
let activeProjectId = initialRegistryProjectId;
function setActiveProjectId(v){ activeProjectId = v; }
const ASSET_LIBRARY_PRESETS = [
    {id:'music', name:'音乐库', description:'音乐、音效与配音文件', icon:'music-2', category:'audio', kinds:['audio'], extensions:['mp3','wav','flac','aac','ogg','m4a']},
    {id:'font', name:'字体库', description:'品牌与项目字体文件', icon:'type', category:'other', kinds:[], extensions:[...ASSET_FONT_PREVIEW_EXTENSIONS]},
    {id:'model', name:'模型库', description:'三维模型与生成模型', icon:'box', category:'model', kinds:[], extensions:[...ASSET_3D_PREVIEW_EXTENSIONS,'blend','c4d','max','ma','mb','ckpt','safetensors','pt']},
    {id:'image', name:'图片库', description:'图片、插画与视觉参考', icon:'images', category:'image', kinds:['image'], extensions:[...ASSET_PREVIEW_EXTENSIONS]},
    {id:'video', name:'视频库', description:'视频、样片与动态参考', icon:'clapperboard', category:'video', kinds:['video'], extensions:[...ASSET_VIDEO_EXTENSIONS]},
    {id:'lut', name:'LUT库', description:'色彩查找表（.cube）', icon:'palette', category:'other', kinds:['lut'], extensions:['cube']},
    {id:'other', name:'其他资源', description:'其他', icon:'package-open', category:'', kinds:[], extensions:[]},
];

export { ASSET_3D_PREVIEW_EXTENSIONS, ASSET_AUDIO_PREVIEW_EXTENSIONS, ASSET_FONT_PREVIEW_EXTENSIONS };
export { ASSET_IMAGE_EXTENSIONS, ASSET_LIBRARY_PRESETS, ASSET_PREVIEW_EXTENSIONS, ASSET_VIDEO_EXTENSIONS };
export { REGISTRY_CACHE_FIRST_COOLDOWN_MS, REGISTRY_CACHE_FIRST_MISS_THRESHOLD, REGISTRY_PREVIEW_RETRY_BASE_MS };
export { REGISTRY_PREVIEW_RETRY_MAX, REGISTRY_PREVIEW_WARM_URL_LIMIT, activeIndexJobState, activeProjectId };
export { activeTab, allowedRootMutationSeq, assetAllowedRootPathsPromise, assetClipboard, assetManageMode };
export { assetNoticeRemoveTimer, assetNoticeTimer, assetOrganizeMenu, assetOrganizeVersion, assetQuery };
export { assetTreeFocus, assetViewRenderSeq, assetViewTopbarSnapshot, avatarRegisterProvider, boardFolderSelection };
export { boardGroupSelection, boardMigrationSeq, boardReferenceCanvasSelection, boardSourceSelection };
export { cachedMediaPreviewPlayer, canvasAssetManageMode, canvasAssetQuery, canvasAssetSort, clientJxlProbePromise };
export { currentIndexState, currentStatusText, deferredDomainsFlushing, deferredDomainsOpen };
export { directorySettingsAbortController, directorySettingsError, directorySettingsLoadSeq };
export { directorySettingsPagehideBound, directorySettingsReady, fontsTopbarObserver, fullscreenEscapeKeyDown };
export { inboxBadgeTimer, inboxQuery, inboxSourceFilter, indexRetryInFlight, initialRegistryProjectId };
export { interruptedIndexJobState, lastFontsTopbarSubtitle, lastRenderedAssetTab, lastSearchCompositionEndAt };
export { lightboxPanState, localAssetsCursor, localAssetsError, localAssetsHasMore, localAssetsLoading };
export { localAssetsRequestId, localClipboard, localFolderMap, localLibraryDragBlockUntil, localLibraryDragId };
export { localManageMode, localQuery, localUploadClipboard, localUploadManageMode, localUploadQuery };
export { managedSelectionPointerGuard, marqueeState, mediaPreviewPlayerLoading, nativeFullscreenExitAbsorbEscape };
export { openAssetClassGroup, pendingPurgeRoot, projects, promptManageMode, promptQuery, promptTreeFocus };
export { registryAspect, registryAssetStructures, registryAutoPollBusy, registryAutoPollDisposed };
export { registryAutoPollTimer, registryAutoPollVisibilityBound, registryAutoPollVisibilityHandler };
export { registryBootstrapCompleted, registryBootstrapError, registryBootstrapGeneration, registryBootstrapSettled };
export { registryBootstrapSettledGeneration, registryBrowseInteracted, registryBuiltinLutsEnsured };
export { registryCacheFirstBypassUntil, registryCacheFirstConsecutiveMisses, registryCollectionId };
export { registryContentLabelBusy, registryDockSpaceObserver, registryExpandedStacks };
export { registryFacetRefreshGeneration, registryFacets, registryFirstScreenReady, registryFocusRestoreId };
export { registryGroupSimilar, registryLoadError, registryMarqueeSuppressClickUntil, registryNextCursor };
export { registryNextOffset, registryPageHasMore, registryPendingNewIds, registryPendingVanishedIds };
export { registryPrefetchAbortController, registryPrefetchInFlight, registryPrefetchPromise, registryPrefetchTimer };
export { registryPrefetchTimerIdle, registryPrincipal, registryProjectCountsDirty, registryProjectCountsScheduled };
export { registryProjectCountsStale, registryProjectFacetExpanded, registryQuery, registryReconcilePageIds };
export { registryRequestAbortController, registrySearchMode, registrySelectedIds, registrySessionGeneration };
export { registrySessionNeedsRender, registrySessionReady, registrySessionSelection, registrySessionSuspended };
export { registrySimple, registrySort, registrySortManualForQuery, registryStatusRenderSignature };
export { registryStructureBootstrapPromise, registryStructureMenu, registryStructureMutationId };
export { registryStructureRemoveState, registrySyncBusy, registryVisibilityValidationPending };
export { registryWarmCacheVisible, savedScrollPositions, scriptArchiveItems, searchCompositionActive };
export { searchRenderTimer, selectedLocalUploadIds, setActiveProjectId, storageSettingsState };
export { touchbarReportRevision, touchbarReportTimer, workflowManageMode, workflowQuery, workspaceContext };
export { workspaceTaskContext };
