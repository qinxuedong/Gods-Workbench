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

import {ASSET_RACK_COLLAPSED_KEY, LOCAL_CAPTION_SETTINGS_KEY, REGISTRY_CARD_SIZE} from './registry-constants.js';
import {readCollapsedLibraryFolders, readHiddenLibraryFolders, readRegistryCustomGroups, readRegistryGroupCollapseState, readRegistryViewSettings} from './registry-state-group.js';

let directorySettingsSaving = false;
function setDirectorySettingsSaving(v){ directorySettingsSaving = v; }
let clientUploadSourceDir = '';
function setClientUploadSourceDir(v){ clientUploadSourceDir = v; }
let clientSettingBusy = false;
function setClientSettingBusy(v){ clientSettingBusy = v; }
function readLocalCaptionSettings(){
    try {
        const data = JSON.parse(localStorage.getItem(LOCAL_CAPTION_SETTINGS_KEY) || '{}');
        return data && typeof data === 'object' ? data : {};
    } catch(_) {
        return {};
    }
}
function readAssetRackCollapsed(){

    try {
        const stored = localStorage.getItem(ASSET_RACK_COLLAPSED_KEY);
        return stored === null ? true : stored === '1';
    } catch(_) { return true; }
}
const savedRegistryViewSettings = readRegistryViewSettings();
let boardNavigationState = null;
function setBoardNavigationState(v){ boardNavigationState = v; }
let assetTreeTab = 'system';
function setAssetTreeTab(v){ assetTreeTab = v; }
let assetOrganizeDialog = null;
function setAssetOrganizeDialog(v){ assetOrganizeDialog = v; }
let assetOrganizeDrag = null;
function setAssetOrganizeDrag(v){ assetOrganizeDrag = v; }
let assetOrganizeDropHint = null;
function setAssetOrganizeDropHint(v){ assetOrganizeDropHint = v; }
let boardSourceState = {open:false, boardId:'', editor:'', existingId:'', name:'用户素材', path:'', saving:false, generation:0};
function setBoardSourceState(v){ boardSourceState = v; }
let boardFolderCreateState = {open:false, boardId:'', rootId:'', parent:'', name:'新文件夹', saving:false, error:''};
function setBoardFolderCreateState(v){ boardFolderCreateState = v; }
let boardMigrationState = {running:false, blockedBoards:[], failedMessage:'', completed:false, dismissed:false};
function setBoardMigrationState(v){ boardMigrationState = v; }
let boardCollapsedFolders = readCollapsedLibraryFolders();
export function setBoardCollapsedFolders(value) { boardCollapsedFolders = value; return value; }
let boardHiddenFolders = readHiddenLibraryFolders();
export function setBoardHiddenFolders(value) { boardHiddenFolders = value; return value; }
let registryAssetStructuresRevision = 1;
export function setRegistryAssetStructuresRevision(value) { registryAssetStructuresRevision = value; return value; }
let registryAssetStructureRequestSeq = 0;
export function setRegistryAssetStructureRequestSeq(value) { registryAssetStructureRequestSeq = value; return value; }
let registryObservedJobKey = '';
export function setRegistryObservedJobKey(value) { registryObservedJobKey = value; return value; }
let registryPendingApplyScrollBound = null;
export function setRegistryPendingApplyScrollBound(value) { registryPendingApplyScrollBound = value; return value; }
let registryContentLabelJobSeq = 0;
export function setRegistryContentLabelJobSeq(value) { registryContentLabelJobSeq = value; return value; }
let registryIncludeTags = new Set();
export function setRegistryIncludeTags(value) { registryIncludeTags = value; return value; }
let registryExcludeTags = new Set();
export function setRegistryExcludeTags(value) { registryExcludeTags = value; return value; }
let registryPrincipalLoading = true;
export function setRegistryPrincipalLoading(value) { registryPrincipalLoading = value; return value; }
let registryCustomGroups = readRegistryCustomGroups();
export function setRegistryCustomGroups(value) { registryCustomGroups = value; return value; }
let registryLoading = false, registryStatusRequestInFlight = null, registryFolderTransitionHandoff = null, registryPendingFolderTransition = null, registryRefreshAfterCurrent = false;
export function setRegistryLoadingValue(value) { registryLoading = value; return value; }
export function setRegistryStatusRequestInFlight(value) { registryStatusRequestInFlight = value; return value; }
export function setRegistryFolderTransitionHandoff(value) { registryFolderTransitionHandoff = value; return value; }
export function setRegistryPendingFolderTransition(value) { registryPendingFolderTransition = value; return value; }
export function setRegistryRefreshAfterCurrent(value) { registryRefreshAfterCurrent = value; return value; }
let registryLoadingScopeKey = '';
export function setRegistryLoadingScopeKey(value) { registryLoadingScopeKey = value; return value; }
let registryLoadingFrameRendered = '';
export function setRegistryLoadingFrameRendered(value) { registryLoadingFrameRendered = value; return value; }
let registryPrefetchQueryKey = '';
export function setRegistryPrefetchQueryKey(value) { registryPrefetchQueryKey = value; return value; }
let registryRenderedFolderDomCurrentKey = '';
export function setRegistryRenderedFolderDomCurrentKey(value) { registryRenderedFolderDomCurrentKey = value; return value; }
let registryDirectoryScopeSettled = null;
export function setRegistryDirectoryScopeSettled(value) { registryDirectoryScopeSettled = value; return value; }
let registryDynamicPageSizeMemo = {signature:'', size:0};
export function setRegistryDynamicPageSizeMemo(value) { registryDynamicPageSizeMemo = value; return value; }
let registryPreviewQueue = [];
export function setRegistryPreviewQueue(value) { registryPreviewQueue = value; return value; }
let registryPreviewActive = 0;
export function setRegistryPreviewActive(value) { registryPreviewActive = value; return value; }
let registryPreviewInteractionCount = 0;
export function setRegistryPreviewInteractionCount(value) { registryPreviewInteractionCount = value; return value; }
let registryPreviewScopeKey = '';
export function setRegistryPreviewScopeKey(value) { registryPreviewScopeKey = value; return value; }
let registryPreviewQueueRevision = 0;
export function setRegistryPreviewQueueRevision(value) { registryPreviewQueueRevision = value; return value; }
let registryPreviewObserver = null;
export function setRegistryPreviewObserver(value) { registryPreviewObserver = value; return value; }
let registryPreviewFallbackCleanup = null;
export function setRegistryPreviewFallbackCleanup(value) { registryPreviewFallbackCleanup = value; return value; }
let registryVirtualScrollCleanup = null;
export function setRegistryVirtualScrollCleanup(value) { registryVirtualScrollCleanup = value; return value; }
let registryVirtualScrollFrame = 0;
export function setRegistryVirtualScrollFrame(value) { registryVirtualScrollFrame = value; return value; }
let registryVirtualRemeasureFrame = 0;
export function setRegistryVirtualRemeasureFrame(value) { registryVirtualRemeasureFrame = value; return value; }
let registryVirtualObserver = null;
export function setRegistryVirtualObserver(value) { registryVirtualObserver = value; return value; }
let registryVirtualState = {key:'', start:0, end:0, cols:1, totalHeight:0, rowTops:[], rowHeights:[], itemLayouts:[]};
export function setRegistryVirtualState(value) { registryVirtualState = value; return value; }
let registryVirtualHeightCacheMode = '';
export function setRegistryVirtualHeightCacheMode(value) { registryVirtualHeightCacheMode = value; return value; }
let registryPreviewScheduleRevision = 0;
export function setRegistryPreviewScheduleRevision(value) { registryPreviewScheduleRevision = value; return value; }
let registryMasonryObserver = null;
export function setRegistryMasonryObserver(value) { registryMasonryObserver = value; return value; }
let registryMasonryScheduleRevision = 0;
export function setRegistryMasonryScheduleRevision(value) { registryMasonryScheduleRevision = value; return value; }
let thumbnailGeneratorState = {open:false, loading:false, generating:false, deleting:false, deletingStoryboards:false, generatingStoryboards:false, submittingBackground:false, savingFormat:false, backgroundTaskId:'', mode:'source', directory:'', savedMode:'source', savedDirectory:'', cacheFolder:'god-cache', format:'webp', revision:1, transcodeVideos:true, cacheStats:null, error:'', cacheBlocked:null, grantingRoot:false};
function setThumbnailGeneratorState(v){ thumbnailGeneratorState = v; }
let assetPreviewAllState = {confirming:false, confirmMode:'fill', submitting:false, controlling:false, job:null, pollingJobId:'', error:'', notice:'', deleting:false, deleteOpen:false, deleteCategories:{image:true, video:true, storyboard:true, other:true}, deleteResult:null};
function setAssetPreviewAllState(v){ assetPreviewAllState = v; }
let thumbnailCacheSwitchState = {open:false, busy:false, action:'', error:'', fromMode:'source', fromDirectory:'', toMode:'source', toDirectory:''};
function setThumbnailCacheSwitchState(v){ thumbnailCacheSwitchState = v; }
let thumbnailCacheVersion = 0;
function setThumbnailCacheVersion(v){ thumbnailCacheVersion = v; }
let registryProjectCountsLoading = false;
export function setRegistryProjectCountsLoading(value) { registryProjectCountsLoading = value; return value; }
let projectBoard = null;
function setProjectBoard(v){ projectBoard = v; }
let assetLibrary = {libraries:[], categories:[]};
function setAssetLibrary(v){ assetLibrary = v; }
let promptLibrary = {libraries:[]};
function setPromptLibrary(v){ promptLibrary = v; }
let apiProviders = [];
function setApiProviders(v){ apiProviders = v; }
let activePromptCategory = 'all';
function setActivePromptCategory(v){ activePromptCategory = v; }
let assetMoveTarget = '';
function setAssetMoveTarget(v){ assetMoveTarget = v; }
let assetEditMode = false;
function setAssetEditMode(v){ assetEditMode = v; }
let promptEditMode = false;
function setPromptEditMode(v){ promptEditMode = v; }
let promptCreateMode = false;
function setPromptCreateMode(v){ promptCreateMode = v; }
let pendingBatchDelete = '';
function setPendingBatchDelete(v){ pendingBatchDelete = v; }
let assetTreeEdit = null;
function setAssetTreeEdit(v){ assetTreeEdit = v; }
let workflowTreeEdit = null;
function setWorkflowTreeEdit(v){ workflowTreeEdit = v; }
let promptTreeEdit = null;
function setPromptTreeEdit(v){ promptTreeEdit = v; }
let pendingTreeDelete = '';
function setPendingTreeDelete(v){ pendingTreeDelete = v; }
let sharedFolders = [];
function setSharedFolders(v){ sharedFolders = v; }
let activeSharedFolderName = '';
function setActiveSharedFolderName(v){ activeSharedFolderName = v; }
let localItemMap = new Map();
function setLocalItemMap(v){ localItemMap = v; }
let localCaptionBusy = false;
function setLocalCaptionBusy(v){ localCaptionBusy = v; }
let localClassifyPromptOpen = false;
export function setLocalClassifyPromptOpen(value) { localClassifyPromptOpen = value; return value; }
let localAssets = [];
function setLocalAssets(v){ localAssets = v; }
let localAssetsLoaded = false;
function setLocalAssetsLoaded(v){ localAssetsLoaded = v; }
let localAssetsTotal = 0;
function setLocalAssetsTotal(v){ localAssetsTotal = v; }
let localLibraries = [];
function setLocalLibraries(v){ localLibraries = v; }
let localUploadTree = null;
function setLocalUploadTree(v){ localUploadTree = v; }
let openLocalUploadClassGroup = '';
function setOpenLocalUploadClassGroup(v){ openLocalUploadClassGroup = v; }
let assetClassifyBusy = false;
function setAssetClassifyBusy(v){ assetClassifyBusy = v; }
let localClassifyBusy = false;
function setLocalClassifyBusy(v){ localClassifyBusy = v; }
let inboxItems = [];
function setInboxItems(v){ inboxItems = v; }
let inboxSettings = null;
function setInboxSettings(v){ inboxSettings = v; }
let inboxLoaded = false;
function setInboxLoaded(v){ inboxLoaded = v; }
let inboxSettingsOpen = false;
function setInboxSettingsOpen(v){ inboxSettingsOpen = v; }
let assetHoverPreviewMedia = null;
function setAssetHoverPreviewMedia(v){ assetHoverPreviewMedia = v; }
let canvasAssetsData = {categories:[], canvases:[], items:[]}, canvasAssetsLoading = false, canvasAssetsRequestSeq = 0;
export function setCanvasAssetsDataValue(value) { canvasAssetsData = value; return value; }
export function setCanvasAssetsLoadingValue(value) { canvasAssetsLoading = value; return value; }
export function setCanvasAssetsRequestSeq(value) { canvasAssetsRequestSeq = value; return value; }
let allowedRootSettingsState = {revision:null, roots:[], loading:false, saving:false, error:''};
function setAllowedRootSettingsState(v){ allowedRootSettingsState = v; }
let serverDirectoryBrowserState = {open:false, path:null, parent:null, directories:[], loading:false, saving:false, error:'', key:'projects'};
function setServerDirectoryBrowserState(v){ serverDirectoryBrowserState = v; }
let assetAiSettingsState = {rule:'', defaultRule:'', loading:false, saving:false, message:'', backgroundTaskId:''};
function setAssetAiSettingsState(v){ assetAiSettingsState = v; }
let projectDirectoryTemplateManagerState = {open:false, loading:false, saving:false, error:'', templates:[], revision:null, selectedId:'', editor:null, pendingAction:null, archiveId:'', returnFocus:null};
function setProjectDirectoryTemplateManagerState(v){ projectDirectoryTemplateManagerState = v; }
let lutImportBusy = false;
function setLutImportBusy(value){ lutImportBusy = Boolean(value); }
function setGovernanceSuggestionsData(v){ governanceSuggestionsData = v; }
let governanceSuggestionsLoading = false;
function setGovernanceSuggestionsLoading(v){ governanceSuggestionsLoading = v; }
let governanceSuggestionsError = null;
function setGovernanceSuggestionsError(v){ governanceSuggestionsError = v; }
let governanceDrawerOpen = false;
function setGovernanceDrawerOpen(v){ governanceDrawerOpen = v; }
let governanceRefreshNotice = '';
function setGovernanceRefreshNotice(v){ governanceRefreshNotice = v; }
let dedupConfirmJob = null;
function setDedupConfirmJob(v){ dedupConfirmJob = v; }
let dedupConfirmLoading = false;
function setDedupConfirmLoading(v){ dedupConfirmLoading = v; }
let dedupConfirmError = '';
function setDedupConfirmError(v){ dedupConfirmError = v; }
let registryCardMetaTagsPrefs = null;
export function setRegistryCardMetaTagsPrefs(value) { registryCardMetaTagsPrefs = value; return value; }
let registryMetaTagsPanelOpen = false;
export function setRegistryMetaTagsPanelOpen(value) { registryMetaTagsPanelOpen = value; return value; }
let registryMetaTagsSaveError = '';
export function setRegistryMetaTagsSaveError(value) { registryMetaTagsSaveError = value; return value; }
let registryMasonryCurrentScope = '';
export function setRegistryMasonryCurrentScope(value) { registryMasonryCurrentScope = value; return value; }
let registryMasonryCurrentViewportWidth = 0;
export function setRegistryMasonryCurrentViewportWidth(value) { registryMasonryCurrentViewportWidth = value; return value; }
let registryMasonryCurrentTheme = '';
export function setRegistryMasonryCurrentTheme(value) { registryMasonryCurrentTheme = value; return value; }
let registryMasonryPreparedFolderScope = null;
export function setRegistryMasonryPreparedFolderScope(value) { registryMasonryPreparedFolderScope = value; return value; }
var registryPreviewWarmUrls = new Set();
export function setRegistryPreviewWarmUrls(value) { registryPreviewWarmUrls = value; return value; }
let registryPreviewSrcObserver = null;
export function setRegistryPreviewSrcObserver(value) { registryPreviewSrcObserver = value; return value; }
var registryPreviewRetryTimers = new Map();
export function setRegistryPreviewRetryTimers(value) { registryPreviewRetryTimers = value; return value; }
let registryPreviewUnavailableIconsFrame = 0;
export function setRegistryPreviewUnavailableIconsFrame(value) { registryPreviewUnavailableIconsFrame = value; return value; }
let registryOverviewStatsLayoutBusy = false;
export function setRegistryOverviewStatsLayoutBusy(value) { registryOverviewStatsLayoutBusy = value; return value; }
let registryOverviewStatsLayoutObserver = null;
export function setRegistryOverviewStatsLayoutObserver(value) { registryOverviewStatsLayoutObserver = value; return value; }
let registryCardSizeSaveTimer = 0;
export function setRegistryCardSizeSaveTimer(value) { registryCardSizeSaveTimer = value; return value; }
let registryCardSizeLayoutFrame = 0;
export function setRegistryCardSizeLayoutFrame(value) { registryCardSizeLayoutFrame = value; return value; }
let registryCardSizeVirtualMeasureRevision = 0;
export function setRegistryCardSizeVirtualMeasureRevision(value) { registryCardSizeVirtualMeasureRevision = value; return value; }
let registrySessionScroll = {page:0, container:0};
export function setRegistrySessionScroll(value) { registrySessionScroll = value; return value; }
let registrySessionStorageRevision = '';
export function setRegistrySessionStorageRevision(value) { registrySessionStorageRevision = value; return value; }
let registryCollapsedGroupIds = readRegistryGroupCollapseState();
export function setRegistryCollapsedGroupIds(value) { registryCollapsedGroupIds = value; return value; }
let registryScrollTopObserver = null;
export function setRegistryScrollTopObserver(value) { registryScrollTopObserver = value; return value; }
let registryScrollTopObservedNode = null;
export function setRegistryScrollTopObservedNode(value) { registryScrollTopObservedNode = value; return value; }
const savedLocalCaptionSettings = readLocalCaptionSettings();
let assetRackCollapsed = readAssetRackCollapsed();
export function setAssetRackCollapsedValue(value) { assetRackCollapsed = value; return value; }
let registryCardSize = (() => {
    const stored = Number(savedRegistryViewSettings.cardSize);
    if(Number.isFinite(stored) && stored > 0) return Math.max(REGISTRY_CARD_SIZE.min, Math.min(REGISTRY_CARD_SIZE.max, Math.round(stored)));
    return REGISTRY_CARD_SIZE.presets[savedRegistryViewSettings.size] || REGISTRY_CARD_SIZE.fallback;
})();
export function setRegistryCardSize(value) { registryCardSize = value; return value; }
let registryLayout = savedRegistryViewSettings.layout === 'list' ? 'list' : 'grid';
export function setRegistryLayout(value) { registryLayout = value; return value; }
let registryGroupMode = ['none','source','folder','custom'].includes(savedRegistryViewSettings.groupMode) ? savedRegistryViewSettings.groupMode : 'none';
function setRegistryGroupMode(v){ registryGroupMode = v; }
let localCaptionProvider = savedLocalCaptionSettings.provider || '';
function setLocalCaptionProvider(v){ localCaptionProvider = v; }
let localCaptionModel = savedLocalCaptionSettings.model || '';
function setLocalCaptionModel(v){ localCaptionModel = v; }
let localCaptionPrompt = savedLocalCaptionSettings.captionPrompt || '描述图片';
function setLocalCaptionPrompt(v){ localCaptionPrompt = v; }
let localClassifyPrompt = savedLocalCaptionSettings.classifyPrompt || '';
function setLocalClassifyPrompt(v){ localClassifyPrompt = v; }
let localAutoClassify = savedLocalCaptionSettings.autoClassify === true;
function setLocalAutoClassify(v){ localAutoClassify = v; }
let governanceSuggestionsData = null;

export { activePromptCategory, activeSharedFolderName, allowedRootSettingsState, apiProviders, assetAiSettingsState };
export { assetClassifyBusy, assetEditMode, assetHoverPreviewMedia, assetLibrary, assetMoveTarget };
export { assetOrganizeDialog, assetOrganizeDrag, assetOrganizeDropHint, assetPreviewAllState, assetRackCollapsed };
export { assetTreeEdit, assetTreeTab, boardCollapsedFolders, boardFolderCreateState, boardHiddenFolders };
export { boardMigrationState, boardNavigationState, boardSourceState, canvasAssetsData, canvasAssetsLoading };
export { canvasAssetsRequestSeq, clientSettingBusy, clientUploadSourceDir, dedupConfirmError, dedupConfirmJob };
export { dedupConfirmLoading, directorySettingsSaving, governanceDrawerOpen, governanceRefreshNotice };
export { governanceSuggestionsData, governanceSuggestionsError, governanceSuggestionsLoading, inboxItems };
export { inboxLoaded, inboxSettings, inboxSettingsOpen, localAssets, localAssetsLoaded, localAssetsTotal };
export { localAutoClassify, localCaptionBusy, localCaptionModel, localCaptionPrompt, localCaptionProvider };
export { localClassifyBusy, localClassifyPrompt, localClassifyPromptOpen, localItemMap, localLibraries };
export { localUploadTree, lutImportBusy, openLocalUploadClassGroup, pendingBatchDelete, pendingTreeDelete };
export { projectBoard, projectDirectoryTemplateManagerState, promptCreateMode, promptEditMode, promptLibrary };
export { promptTreeEdit, registryAssetStructureRequestSeq, registryAssetStructuresRevision };
export { registryCardMetaTagsPrefs, registryCardSize, registryCardSizeLayoutFrame, registryCardSizeSaveTimer };
export { registryCardSizeVirtualMeasureRevision, registryCollapsedGroupIds, registryContentLabelJobSeq };
export { registryCustomGroups, registryDirectoryScopeSettled, registryDynamicPageSizeMemo, registryExcludeTags };
export { registryFolderTransitionHandoff, registryGroupMode, registryIncludeTags, registryLayout, registryLoading };
export { registryLoadingFrameRendered, registryLoadingScopeKey, registryMasonryCurrentScope };
export { registryMasonryCurrentTheme, registryMasonryCurrentViewportWidth, registryMasonryObserver };
export { registryMasonryPreparedFolderScope, registryMasonryScheduleRevision, registryMetaTagsPanelOpen };
export { registryMetaTagsSaveError, registryObservedJobKey, registryOverviewStatsLayoutBusy };
export { registryOverviewStatsLayoutObserver, registryPendingApplyScrollBound, registryPendingFolderTransition };
export { registryPrefetchQueryKey, registryPreviewActive, registryPreviewFallbackCleanup };
export { registryPreviewInteractionCount, registryPreviewObserver, registryPreviewQueue };
export { registryPreviewQueueRevision, registryPreviewRetryTimers, registryPreviewScheduleRevision };
export { registryPreviewScopeKey, registryPreviewSrcObserver, registryPreviewUnavailableIconsFrame };
export { registryPreviewWarmUrls, registryPrincipalLoading, registryProjectCountsLoading };
export { registryRefreshAfterCurrent, registryRenderedFolderDomCurrentKey, registryScrollTopObservedNode };
export { registryScrollTopObserver, registrySessionScroll, registrySessionStorageRevision };
export { registryStatusRequestInFlight, registryVirtualHeightCacheMode, registryVirtualObserver };
export { registryVirtualRemeasureFrame, registryVirtualScrollCleanup, registryVirtualScrollFrame };
export { registryVirtualState, savedRegistryViewSettings, serverDirectoryBrowserState, setActivePromptCategory };
export { setActiveSharedFolderName, setAllowedRootSettingsState, setApiProviders, setAssetAiSettingsState };
export { setAssetClassifyBusy, setAssetEditMode, setAssetHoverPreviewMedia, setAssetLibrary, setAssetMoveTarget };
export { setAssetOrganizeDialog, setAssetOrganizeDrag, setAssetOrganizeDropHint, setAssetPreviewAllState };
export { setAssetTreeEdit, setAssetTreeTab, setBoardFolderCreateState, setBoardMigrationState };
export { setBoardNavigationState, setBoardSourceState, setClientSettingBusy, setClientUploadSourceDir };
export { setDedupConfirmError, setDedupConfirmJob, setDedupConfirmLoading, setDirectorySettingsSaving };
export { setGovernanceDrawerOpen, setGovernanceRefreshNotice, setGovernanceSuggestionsData };
export { setGovernanceSuggestionsError, setGovernanceSuggestionsLoading, setInboxItems, setInboxLoaded };
export { setInboxSettings, setInboxSettingsOpen, setLocalAssets, setLocalAssetsLoaded, setLocalAssetsTotal };
export { setLocalAutoClassify, setLocalCaptionBusy, setLocalCaptionModel, setLocalCaptionPrompt };
export { setLocalCaptionProvider, setLocalClassifyBusy, setLocalClassifyPrompt, setLocalItemMap, setLocalLibraries };
export { setLocalUploadTree, setLutImportBusy, setOpenLocalUploadClassGroup, setPendingBatchDelete };
export { setPendingTreeDelete, setProjectBoard, setProjectDirectoryTemplateManagerState, setPromptCreateMode };
export { setPromptEditMode, setPromptLibrary, setPromptTreeEdit, setRegistryGroupMode };
export { setServerDirectoryBrowserState, setSharedFolders, setThumbnailCacheSwitchState, setThumbnailCacheVersion };
export { setThumbnailGeneratorState, setWorkflowTreeEdit, sharedFolders, thumbnailCacheSwitchState };
export { thumbnailCacheVersion, thumbnailGeneratorState, workflowTreeEdit };
