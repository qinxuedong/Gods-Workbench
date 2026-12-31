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

import {configureSourceTagMeta} from './asset-manager/registry-constants.js';
import './asset-manager/registry-state-group.js';
import './asset-manager/registry-state.js';
import {registrySelectedIds} from './asset-manager/registry-state-structure.js';
import {configureDomainGate} from './asset-manager/domain-gate.js';
import './asset-manager/image-codec-fallback.js';
import './asset-manager/registry-index-jobs.js';
import './asset-manager/registry-session.js';
import {alignTimeToFps, formatVideoSegmentRange, formatVideoSegmentTime} from './asset-manager/registry-helpers.js';
import './asset-manager/registry-filters-group.js';
import {ensureMediaPreviewPlayer} from './asset-manager/registry-grid-structure.js';
import './asset-manager/registry-grid.js';
import './asset-manager/registry-tree-folder.js';
import './asset-manager/registry-filters-folder.js';
import './asset-manager/registry-tree.js';
import './asset-manager/registry-filters.js';
import './asset-manager/registry-filters-structure.js';
import './asset-manager/registry-grid-group.js';
import {selectedRegistryAsset} from './asset-manager/registry-selection.js';
import './asset-manager/registry-filters-board.js';
import {findMatchedVideoSegment} from './asset-manager/registry-filters-query.js';
import './asset-manager/registry-grid-folder.js';
import './asset-manager/detail-drawer.js';
import './asset-manager/registry-tree-group.js';
import './asset-manager/registry-filters-rack.js';
import './asset-manager/registry-filters-source.js';
import './asset-manager/registry-tree-structure.js';
import './asset-manager/registry-tree-board.js';
import './asset-manager/registry-filters-tree.js';
import './asset-manager/registry-filters-facet.js';
import {seekDetailVideoTo} from './asset-manager/registry-grid-board.js';
import './asset-manager/registry-grid-query.js';
import './asset-manager/registry-grid-source.js';
import './asset-manager/registry-selection-board.js';
import './asset-manager/registry-selection-group.js';
import './asset-manager/registry-structure-menu.js';
import './asset-manager/registry-filters-virtual.js';
import './asset-manager/registry-events-group.js';
import './asset-manager/registry-events-selection.js';
import './asset-manager/registry-events-tag.js';
import './asset-manager/registry-grid-tree.js';
import './asset-manager/registry-filters-filter.js';
import './asset-manager/registry-filters-preview.js';
import './asset-manager/registry-filters-font.js';
import {openRegistryAssetFromGlobalSearch} from './asset-manager/registry-tree-rack.js';
import './asset-manager/registry-directory-settings.js';
import './asset-manager/registry-events-folder.js';
import './asset-manager/registry-remote-actions.js';
import './asset-manager/registry-events-query.js';
import './asset-manager/registry-events-tree.js';
import './asset-manager/registry-filters-list.js';
import './asset-manager/registry-tree-tree.js';
import './asset-manager/registry-events-source.js';
import './asset-manager/registry-filters-version.js';
import './asset-manager/registry-tree-query.js';
import './asset-manager/registry-events-structure.js';
import './asset-manager/registry-filters-detail.js';
import './asset-manager/registry-events-board.js';
import './asset-manager/registry-events.js';
import './asset-manager/registry-render.js';
import './asset-manager/registry-events-click.js';
import './asset-manager/registry-events-preview.js';
import './asset-manager/transfer.js';
import { GW_DEFERRED } from './asset-manager/state.js';

import {readStoredBoolean, readStoredNumber} from './asset-manager/storage.js';

const REGISTRY_CARD_META_TAG_DEFS = [
    {id:'resolution', label:'分辨率', group:'tech'},
    {id:'size', label:'文件大小', group:'tech'},
    {id:'duration', label:'时长', group:'tech'},
    {id:'fps', label:'帧率', group:'tech'},
    {id:'comfyui', label:'ComfyUI', group:'source'},
    {id:'prompt', label:'提示词', group:'source'},
];

const REGISTRY_CARD_META_TAG_DEFAULTS = {
    image: ['resolution', 'size', 'comfyui', 'prompt'],
    video: ['resolution', 'duration', 'fps', 'size'],
    audio: ['duration', 'size'],
    all: ['resolution', 'size', 'duration', 'comfyui', 'prompt'],
};

configureSourceTagMeta({ defs: REGISTRY_CARD_META_TAG_DEFS, defaults: REGISTRY_CARD_META_TAG_DEFAULTS, tagId: 'comfyui', tagLabel: 'ComfyUI' });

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

configureDomainGate(GW_DOMAIN_LOADERS);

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

export {
    assetClassificationChips,
    assetClassificationEntryGroup,
    assetClassificationSearchText,
    groupedAssetClassificationEntries,
    parseAssetClassFilterKey,
} from './asset-manager/registry-helpers.js';

export { detailActiveImageItem, detailImageVersionAssetId } from './asset-manager/detail-drawer.js';
export { detailMediaCanvasAnnotations, detailMediaCanvasDrawings } from './asset-manager/detail-drawer.js';
export { detailMediaCanvasExpandedObjectIds, detailMediaCanvasGroup } from './asset-manager/detail-drawer.js';
export { detailMediaCanvasGroupForMember, detailMediaCanvasGroups } from './asset-manager/detail-drawer.js';
export { detailMediaCanvasItems, detailMediaCanvasObjectIds } from './asset-manager/detail-drawer.js';
export { detailMediaCanvasRawObjectIds, detailMediaCanvasSelectedIds } from './asset-manager/detail-drawer.js';
export { detailMediaCanvasSelectionObjectId } from './asset-manager/detail-drawer.js';
export { detailMediaCanvasSelectionOrder, detailVideoStoryboardEnabled } from './asset-manager/detail-drawer.js';
export { detailViewerCanEditText, detailViewerFileParams, detailViewerVideo } from './asset-manager/detail-drawer.js';
export { detailViewerVideoItem, isDetailMediaCanvasMode } from './asset-manager/detail-drawer.js';
export { isDetailMetaSettled, registryCoverflowSourceMediaKind } from './asset-manager/detail-drawer.js';
export { renderDetailVideoSegments, renderDetailVideoStoryboardPanel } from './asset-manager/detail-drawer.js';
export { renderDetailVideoSummary, renderRegistryEditableTags } from './asset-manager/detail-drawer.js';
export { resolveDetailMetaMetrics } from './asset-manager/detail-drawer.js';
export { deferredDomainsGateOpen, gwCall, gwCallNow, gwLoad, gwLoadNow } from './asset-manager/domain-gate.js';
export { openDeferredDomainGate } from './asset-manager/domain-gate.js';
export { ALLOWED_ROOT_FIELD_KEY, ASSET_BOARD_MIGRATION_LOCK_KEY } from './asset-manager/registry-constants.js';
export { ASSET_BOARD_SETTINGS_KEY, ASSET_CLASS_GROUPS } from './asset-manager/registry-constants.js';
export { ASSET_DETAIL_FONT_LIST_COLLAPSED_KEY } from './asset-manager/registry-constants.js';
export { ASSET_DETAIL_FONT_PANEL_KEY } from './asset-manager/registry-constants.js';
export { ASSET_DETAIL_INSPECTOR_COLLAPSED_KEY } from './asset-manager/registry-constants.js';
export { ASSET_DETAIL_MEDIA_COVERFLOW_VISIBLE_KEY } from './asset-manager/registry-constants.js';
export { ASSET_DETAIL_MEDIA_LIBRARY_COLLAPSED_KEY } from './asset-manager/registry-constants.js';
export { ASSET_DETAIL_MEDIA_LIBRARY_SIZE_KEY } from './asset-manager/registry-constants.js';
export { ASSET_DETAIL_MEDIA_LIBRARY_WIDTH_KEY } from './asset-manager/registry-constants.js';
export { ASSET_DETAIL_MEDIA_MINIMAP_VISIBLE_KEY } from './asset-manager/registry-constants.js';
export { ASSET_FONT_PREVIEW_LETTERS_LOWER } from './asset-manager/registry-constants.js';
export { ASSET_FONT_PREVIEW_LETTERS_UPPER, ASSET_FONT_PREVIEW_NUMBERS } from './asset-manager/registry-constants.js';
export { ASSET_FONT_PREVIEW_PUNCTUATION_ZH, ASSET_FONT_PREVIEW_ZH_LINE } from './asset-manager/registry-constants.js';
export { ASSET_LIBRARY_FOLDER_COLLAPSED_KEY } from './asset-manager/registry-constants.js';
export { ASSET_LIBRARY_FOLDER_HIDDEN_KEY, ASSET_ORGANIZE_UNDO_LIMIT } from './asset-manager/registry-constants.js';
export { ASSET_RACK_COLLAPSED_KEY, ASSET_RACK_EXPANDED_KEY } from './asset-manager/registry-constants.js';
export { ASSET_RACK_KNOWN_ROOTS_KEY, ASSET_RACK_ROOT_KEY } from './asset-manager/registry-constants.js';
export { ASSET_REGISTRY_CUSTOM_GROUPS_KEY } from './asset-manager/registry-constants.js';
export { ASSET_REGISTRY_DETAIL_COLLAPSED_KEY } from './asset-manager/registry-constants.js';
export { ASSET_REGISTRY_DETAIL_WIDTH_KEY } from './asset-manager/registry-constants.js';
export { ASSET_REGISTRY_RECYCLE_CONFIRM_KEY } from './asset-manager/registry-constants.js';
export { ASSET_REGISTRY_RECYCLE_MODE_KEY } from './asset-manager/registry-constants.js';
export { ASSET_REGISTRY_RECYCLE_SETUP_KEY } from './asset-manager/registry-constants.js';
export { ASSET_REGISTRY_VIEW_SETTINGS_KEY, AVATAR_PLATFORM_LABELS } from './asset-manager/registry-constants.js';
export { AVATAR_SUPPORTED_PLATFORMS, CLIENT_SETTING_KEY_UPLOAD_SOURCE } from './asset-manager/registry-constants.js';
export { DEFAULT_LOCAL_LIBRARY_NAME, DETAIL_LUT_SAMPLE_HEIGHT } from './asset-manager/registry-constants.js';
export { DETAIL_LUT_SAMPLE_WIDTH, DETAIL_MEDIA_CANVAS_GROUP_COLORS } from './asset-manager/registry-constants.js';
export { DETAIL_MEDIA_LUT_VIDEO_WIDTH, GOVERNANCE_SUGGESTION_GROUPS } from './asset-manager/registry-constants.js';
export { GOVERNANCE_SUGGESTION_KIND_LABELS, INBOX_KIND_LABELS } from './asset-manager/registry-constants.js';
export { INBOX_SOURCE_LABELS, LOCAL_CAPTION_SETTINGS_KEY } from './asset-manager/registry-constants.js';
export { LUT_THUMB_CONCURRENCY, LUT_THUMB_SAMPLE_HEIGHT } from './asset-manager/registry-constants.js';
export { LUT_THUMB_SAMPLE_WIDTH, PROJECT_DIRECTORY_TEMPLATE_TYPES } from './asset-manager/registry-constants.js';
export { SIGNAL_FLOW_ACCENT_FALLBACK, SMART_CANVAS_ASSET_INBOX_KEY } from './asset-manager/registry-constants.js';
export { STORAGE_KIND_LABELS, SYSTEM_ASSET_BOARDS } from './asset-manager/registry-constants.js';
export { THUMBNAIL_CACHE_BLOCK_CODES, THUMBNAIL_CACHE_EXCLUSION_HINT } from './asset-manager/registry-constants.js';
export { THUMBNAIL_DIRECTORY_FIELD_KEY, VERSION_CONFLICT_MESSAGE } from './asset-manager/registry-constants.js';
export { VIDEO_STORYBOARD_IMAGE_STYLE, VIDEO_STORYBOARD_LARGE_STYLE } from './asset-manager/registry-constants.js';
export { assetOrganizeUndoStack, detailMediaLutDraw } from './asset-manager/registry-constants.js';
export { detailMediaLutListCache, registryLutThumbQueue } from './asset-manager/registry-constants.js';
export { loadAssetAllowedRootPaths, saveAllowedRootPurge } from './asset-manager/registry-directory-settings.js';
export { saveAllowedRootRemoval, saveAllowedRootsRequest } from './asset-manager/registry-directory-settings.js';
export { saveStorageSettings } from './asset-manager/registry-directory-settings.js';
export { handleClick } from './asset-manager/registry-events-click.js';
export { handleDetailCopyButtonClick } from './asset-manager/registry-events.js';
export { assetVideoUrl, bumpBoardMigrationSeq } from './asset-manager/registry-filters-board.js';
export { cancelActiveBoardMigration, ensureBoardNavigationState } from './asset-manager/registry-filters-board.js';
export { formatStableAssetIdDisplay, markIndexState } from './asset-manager/registry-filters-board.js';
export { normalizeStoredCustomBoards, readBoardNavigationState } from './asset-manager/registry-filters-board.js';
export { readScriptWorkspaceAssets, releaseBoardMigrationLock } from './asset-manager/registry-filters-board.js';
export { reportRegistryBackgroundFailure, saveBoardNavigationState } from './asset-manager/registry-filters-board.js';
export { setActiveTab, visibleAssetBoards } from './asset-manager/registry-filters-board.js';
export { applyLocalRegistryAssetRemoval } from './asset-manager/registry-filters-detail.js';
export { getRegistryStatusInFlight, loadRegistryPrincipal } from './asset-manager/registry-filters-facet.js';
export { refreshRegistryAssetStructures, refreshRegistryFacetData } from './asset-manager/registry-filters-facet.js';
export { applyRegistryFilterDefinition } from './asset-manager/registry-filters-filter.js';
export { refreshRegistryContentLabels } from './asset-manager/registry-filters-filter.js';
export { submitRegistryContentLabels } from './asset-manager/registry-filters-filter.js';
export { isRegistryBootstrapPending, registryCategoryCount } from './asset-manager/registry-filters-folder.js';
export { registryHasMoreAssets, registryModifiedLabel } from './asset-manager/registry-filters-folder.js';
export { registryVisibleAssetList, renderRegistryContentLabels } from './asset-manager/registry-filters-folder.js';
export { renderRegistryPagination } from './asset-manager/registry-filters-folder.js';
export { renderRegistryProjectFacetSection } from './asset-manager/registry-filters-folder.js';
export { loadMoreRegistryAssets, pollRegistryAutomaticIndexCore } from './asset-manager/registry-filters-font.js';
export { applyRegistryContentLabelsUpdate } from './asset-manager/registry-filters-group.js';
export { customAssetLibraryBaseItems, isRegistryAssetDeleting } from './asset-manager/registry-filters-group.js';
export { mergeRegistryAssetUpdate, normalizeRegistryAsset } from './asset-manager/registry-filters-group.js';
export { normalizeRegistryContentLabels, registryAssetExtension } from './asset-manager/registry-filters-group.js';
export { renderDetailCopyButton, workflowProvenanceLinks } from './asset-manager/registry-filters-group.js';
export { loadAll, loadLocalAssets, waitForAssetIndexJob } from './asset-manager/registry-filters-list.js';
export { refreshRegistryAssets } from './asset-manager/registry-filters-preview.js';
export { ASSET_FONT_PREVIEW_EN, ASSET_FONT_PREVIEW_ZH } from './asset-manager/registry-filters-query.js';
export { PROJECT_DIRECTORY_TEMPLATE_FILE_SUFFIXES } from './asset-manager/registry-filters-query.js';
export { PROJECT_DIRECTORY_TEMPLATE_RESERVED_NAMES } from './asset-manager/registry-filters-query.js';
export { activeLocalUploadClassEntry, activeWorkflowCategory } from './asset-manager/registry-filters-query.js';
export { canManageProjectWorkspaceSettings, findLocalUpload } from './asset-manager/registry-filters-query.js';
export { findPromptItem, governanceSuggestionTotal } from './asset-manager/registry-filters-query.js';
export { governanceTriggerLabel, localObjectUrl } from './asset-manager/registry-filters-query.js';
export { registryAssetCategory, registryVisualType } from './asset-manager/registry-filters-query.js';
export { renderDetailProvenanceOrOriginal } from './asset-manager/registry-filters-query.js';
export { scheduleAssetTouchbarReport, storageExtraDefaultName } from './asset-manager/registry-filters-query.js';
export { storageExtraLocalEntries, storageLocalLibraryNames } from './asset-manager/registry-filters-query.js';
export { updateAssetViewTopbarSubtitle } from './asset-manager/registry-filters-query.js';
export { areRegistryStructureSameTypeAssets } from './asset-manager/registry-filters-rack.js';
export { assetOrganizeFolderLabel } from './asset-manager/registry-filters-rack.js';
export { detailMediaCanvasSelectedCoverflowAssets, refreshIcons } from './asset-manager/registry-filters-rack.js';
export { registryCoverflowAssetsForItems } from './asset-manager/registry-filters-rack.js';
export { registryCoverflowSourceIsVisual } from './asset-manager/registry-filters-rack.js';
export { registryStructureCoverflowAsset } from './asset-manager/registry-filters-rack.js';
export { registryStructureCoverflowAssets } from './asset-manager/registry-filters-rack.js';
export { registryStructureIsRenderable, registryVisibleAssets } from './asset-manager/registry-filters-rack.js';
export { renderRegistryVersionStructureRemoveDialog } from './asset-manager/registry-filters-rack.js';
export { showAssetFailure } from './asset-manager/registry-filters-rack.js';
export { assetLibraryVersionForItem, assetThumb } from './asset-manager/registry-filters-source.js';
export { lutCustomPreviewUrl, openRegistryStructureRemoveDialog } from './asset-manager/registry-filters-source.js';
export { promptCategoryVersion, renderBoardNavigation } from './asset-manager/registry-filters-source.js';
export { renderRegistryGroupStructureListRow } from './asset-manager/registry-filters-source.js';
export { renderRegistryRelations } from './asset-manager/registry-filters-source.js';
export { renderRegistryVersionStructureListRow } from './asset-manager/registry-filters-source.js';
export { requireExpectedVersion, setWorkspaceContext } from './asset-manager/registry-filters-source.js';
export { setWorkspaceTaskContext, showAssetNotice } from './asset-manager/registry-filters-source.js';
export { activeWorkflowLibrary, assetInboxUnreadCount } from './asset-manager/registry-filters-structure.js';
export { assetLibraryForItemId, assetOrganizeAbsPath } from './asset-manager/registry-filters-structure.js';
export { assetRackAutomaticItems, findAssetItem } from './asset-manager/registry-filters-structure.js';
export { findWorkflowItem, lutPreviewIsAsset } from './asset-manager/registry-filters-structure.js';
export { normalizeRegistryAssetStructure } from './asset-manager/registry-filters-structure.js';
export { registryStructureMemberAsset } from './asset-manager/registry-filters-structure.js';
export { renderRegistryFilterChips, workflowCategories } from './asset-manager/registry-filters-structure.js';
export { activeRegistryVisibleAssets, apiJsonResponse } from './asset-manager/registry-filters-tree.js';
export { assetOrganizeDefaultRootId, customAssetLibraryItems } from './asset-manager/registry-filters-tree.js';
export { directoryFieldInput, registryCoverflowAssets } from './asset-manager/registry-filters-tree.js';
export { renderRegistryToolbar, reportRegistryWriteRefreshFailure } from './asset-manager/registry-filters-tree.js';
export { setStatus } from './asset-manager/registry-filters-tree.js';
export { runRegistryStructureAction } from './asset-manager/registry-filters-version.js';
export { createRegistryGroupStructure } from './asset-manager/registry-filters-virtual.js';
export { createRegistryVersionStructure, render } from './asset-manager/registry-filters-virtual.js';
export { activeAssetCategory, advanceRegistryStatusRevision } from './asset-manager/registry-filters.js';
export { applyRegistryAssetResponse, localItemKind, registryCanRecycle } from './asset-manager/registry-filters.js';
export { registryFacetKindCount, registryFilterDefinition } from './asset-manager/registry-filters.js';
export { registryKindLabel, renderRegistryFacetRow } from './asset-manager/registry-filters.js';
export { renderRegistryOverviewStats, resetRegistryScroll } from './asset-manager/registry-filters.js';
export { setRegistryQuery } from './asset-manager/registry-filters.js';
export { assetOrganizeOpenFolderInSystem, assetOrganizeRequest } from './asset-manager/registry-grid-board.js';
export { assetOrganizeUndoLast, ensureAssetTreeProjectData } from './asset-manager/registry-grid-board.js';
export { ensureBuiltinLutsRegistered, loadDetailImageVersions } from './asset-manager/registry-grid-board.js';
export { openRegistryStructureCoverflow } from './asset-manager/registry-grid-board.js';
export { openRegistryStructureReferenceCanvas, reindexAssetSource } from './asset-manager/registry-grid-board.js';
export { seekDetailVideoTo } from './asset-manager/registry-grid-board.js';
export { detailMediaCanvasPersistId, detailReferenceFromTarget } from './asset-manager/registry-grid-folder.js';
export { detailViewerItem, detailViewerSourceLabel, detailViewerType } from './asset-manager/registry-grid-folder.js';
export { detailViewerUrl, formatAssetVersionLabel } from './asset-manager/registry-grid-folder.js';
export { isRegistryStructureActiveAsset, markFullscreenViewerExited } from './asset-manager/registry-grid-folder.js';
export { openRegistryStructureReferenceCanvasDetail } from './asset-manager/registry-grid-folder.js';
export { registryGroupStructureMembers, registryStructureAssetType } from './asset-manager/registry-grid-folder.js';
export { registryStructureTypeDisplayName } from './asset-manager/registry-grid-folder.js';
export { applyCachedRegistryMasonrySpan, assetOrganizeAskConflict } from './asset-manager/registry-grid-group.js';
export { assetOrganizeErrorText, assetOrganizeLeafName } from './asset-manager/registry-grid-group.js';
export { assetPreviewUrl, closeAssetOrganizeMenu } from './asset-manager/registry-grid-group.js';
export { registryBoardGroupKey, registryMasonryScopeFor } from './asset-manager/registry-grid-group.js';
export { restoreCachedRegistryMasonrySpans } from './asset-manager/registry-grid-group.js';
export { closeRegistryVersionStructureRemoveDialog } from './asset-manager/registry-grid-structure.js';
export { ensureMediaPreviewPlayer } from './asset-manager/registry-grid-structure.js';
export { confirmRegistryVersionStructureRemoval } from './asset-manager/registry-grid-tree.js';
export { setRegistryVersionStructureCurrent, uploadAssetInboxFiles } from './asset-manager/registry-grid-tree.js';
export { lutPreviewSourceUrl, rememberRegistryMasonrySpan } from './asset-manager/registry-grid.js';
export { ASSET_BOARD_MIGRATION_TAB_ID, ASSET_BROWSER_PREVIEW_EXTENSIONS } from './asset-manager/registry-helpers.js';
export { ASSET_FONT_PREVIEW_PUNCTUATION, GOVERNANCE_INFORMATIONAL_KINDS } from './asset-manager/registry-helpers.js';
export { LOCAL_MEDIA_EXTS, OPTIONAL_DIRECTORY_FIELDS } from './asset-manager/registry-helpers.js';
export { activeAssetClassEntry, activeAssetLibrary } from './asset-manager/registry-helpers.js';
export { activeCanvasAssetCanvas, activeCanvasAssetCategoryInfo } from './asset-manager/registry-helpers.js';
export { activeLocalLibrary, activeLocalLibraryKind } from './asset-manager/registry-helpers.js';
export { activeLocalLibraryName, activePromptCategories } from './asset-manager/registry-helpers.js';
export { activePromptLibrary, alignTimeToFps, allAssetBoards } from './asset-manager/registry-helpers.js';
export { assetAllowedRootPaths, assetCategories, assetFileExtension } from './asset-manager/registry-helpers.js';
export { assetKind, assetLibraries, assetRackExpandedFolders } from './asset-manager/registry-helpers.js';
export { assetTabsEl, assetTreeExpanded, canBrowseServerDirectories } from './asset-manager/registry-helpers.js';
export { canManageAllowedRoots, canvasAssetCategories } from './asset-manager/registry-helpers.js';
export { canvasAssetCountForCanvas, canvasAssetViewTitle } from './asset-manager/registry-helpers.js';
export { canvasKindLabel, detailMediaCanvasLibraryRootItemsCache } from './asset-manager/registry-helpers.js';
export { detailMediaLutCache, detailMediaLutSamples } from './asset-manager/registry-helpers.js';
export { detailMetaResolvedMap, detailMetaSettledIds } from './asset-manager/registry-helpers.js';
export { detailViewerAudioWaveformCache, detailViewerFileInfoCache } from './asset-manager/registry-helpers.js';
export { detailViewerMediaPreloads, detailViewerTextCache } from './asset-manager/registry-helpers.js';
export { directorySettingsPage, embeddedSettingsPage, escapeAttr } from './asset-manager/registry-helpers.js';
export { escapeHtml, findCanvasAssetItem, findLocalItem } from './asset-manager/registry-helpers.js';
export { formatAudioBitrate, formatMediaDuration } from './asset-manager/registry-helpers.js';
export { getCachedMediaPreviewPlayer, gwSetAssetClipboard } from './asset-manager/registry-helpers.js';
export { gwSetAssetRackCollapsed, gwSetDetailMediaCanvasCoverflowVisible } from './asset-manager/registry-helpers.js';
export { gwSetDetailMediaCanvasLibraryWidth } from './asset-manager/registry-helpers.js';
export { gwSetDetailMediaCanvasMinimapVisible, gwSetLocalClipboard } from './asset-manager/registry-helpers.js';
export { gwSetLocalUploadClipboard, invalidateAllowedRootMutation } from './asset-manager/registry-helpers.js';
export { isCurrentCanvasAssetsRequest, isSystemPromptLibrary } from './asset-manager/registry-helpers.js';
export { isTauriClientMode, lutPreviewSampleCache, lutPreviewSourceCache } from './asset-manager/registry-helpers.js';
export { nextCanvasAssetsRequestSeq, parseRegistryTagNames } from './asset-manager/registry-helpers.js';
export { permissionsSettingsPage, promptCategoriesFor, promptLibraries } from './asset-manager/registry-helpers.js';
export { registryDiskFolderCache, registryDiskFolderLoading } from './asset-manager/registry-helpers.js';
export { registryRootFolders, registryRootFoldersLoading } from './asset-manager/registry-helpers.js';
export { setCanvasAssetsData, setCanvasAssetsLoading, setRegistryLoading } from './asset-manager/registry-helpers.js';
export { storageCleanName, tauriInvokeFn, uniqueCanvasAssets } from './asset-manager/registry-helpers.js';
export { uploadInput, videoStoryboardImageCache, workflowDeleteBusy } from './asset-manager/registry-helpers.js';
export { workflowDeleteVersions, workflowKindLabel, workflowThumb } from './asset-manager/registry-helpers.js';
export { assetOrganizeDropTargetFor, assetOrganizeDropZoneFor } from './asset-manager/registry-render.js';
export { registryActiveSelectedIds, syncRegistrySelectionViews } from './asset-manager/registry-selection-board.js';
export { renderRegistryManager, renderRegistrySelectionBar } from './asset-manager/registry-selection-group.js';
export { syncRegistrySelectionDom } from './asset-manager/registry-selection-group.js';
export { clearDeletingRegistryAssets, closeRegistrySelectMenus } from './asset-manager/registry-selection.js';
export { copyTextToClipboard, prepareRegistryMasonryFolderScope } from './asset-manager/registry-selection.js';
export { registryBoardCustomGroups, registryQueryString } from './asset-manager/registry-selection.js';
export { scheduleRegistryMasonryLayout, setRegistryAssetDeleting } from './asset-manager/registry-selection.js';
export { toggleSelectionSet } from './asset-manager/registry-selection.js';
export { assetBoardById, registryAssetsQueryCache, root } from './asset-manager/registry-session.js';
export { activeAssetCategoryId, activeAssetClassFilter } from './asset-manager/registry-state-group.js';
export { activeAssetLibraryId, activeCanvasAssetCanvasId } from './asset-manager/registry-state-group.js';
export { activeCanvasAssetCategory, activeLocalFolderId } from './asset-manager/registry-state-group.js';
export { activeLocalLibraryId, activeLocalUploadClassFilter } from './asset-manager/registry-state-group.js';
export { activeLocalUploadFolder, activePromptLibraryId } from './asset-manager/registry-state-group.js';
export { activeWorkflowCategoryId, activeWorkflowLibraryId } from './asset-manager/registry-state-group.js';
export { assetTreeSelectedKey, detailImageEditorState } from './asset-manager/registry-state-group.js';
export { detailMediaCanvasAnnotationSnapshot } from './asset-manager/registry-state-group.js';
export { detailMediaCanvasColorSnapshot } from './asset-manager/registry-state-group.js';
export { detailMediaCanvasCoverflowVisible } from './asset-manager/registry-state-group.js';
export { detailMediaCanvasEditState } from './asset-manager/registry-state-group.js';
export { detailMediaCanvasLibraryCollapsed } from './asset-manager/registry-state-group.js';
export { detailMediaCanvasLibraryThumbSize } from './asset-manager/registry-state-group.js';
export { detailMediaCanvasLibraryWidth } from './asset-manager/registry-state-group.js';
export { detailMediaCanvasMinimapVisible, detailMediaCanvasPanState } from './asset-manager/registry-state-group.js';
export { detailMediaLibraryDragId, detailMediaLutSplitDragEndedAt } from './asset-manager/registry-state-group.js';
export { detailViewerAudioFrame, detailViewerFontExpandedPreference } from './asset-manager/registry-state-group.js';
export { detailViewerFontListCollapsed } from './asset-manager/registry-state-group.js';
export { detailViewerInspectorCollapsed, detailViewerState } from './asset-manager/registry-state-group.js';
export { governanceSelectedSuggestionId, pendingDeleteAssetId } from './asset-manager/registry-state-group.js';
export { pendingDeletePromptId, registryArchiveBusy, registryAssets } from './asset-manager/registry-state-group.js';
export { registryCanvasLoading, registryCoverflowCurrentAssetId } from './asset-manager/registry-state-group.js';
export { registryDetail, registryDetailPanelCollapsed } from './asset-manager/registry-state-group.js';
export { registryDetailPanelWidth } from './asset-manager/registry-state-group.js';
export { registryDiskFolderPermissionDenied } from './asset-manager/registry-state-group.js';
export { registryDiskFolderPermissionNoticed } from './asset-manager/registry-state-group.js';
export { registryFullscreenViewerState, registryIndexedFolders } from './asset-manager/registry-state-group.js';
export { registryKind, registryNavFolder, registryPdfBusy } from './asset-manager/registry-state-group.js';
export { registryPresets, registryProjectFilterId } from './asset-manager/registry-state-group.js';
export { registryRackSnapshot, registryRecentDays } from './asset-manager/registry-state-group.js';
export { registryRecycleBinState, registryRegisteredFoldersLoaded } from './asset-manager/registry-state-group.js';
export { registryRequestSeq, registryRootId, registryStatus } from './asset-manager/registry-state-group.js';
export { registryTotal, registryTotalKnown, selectedAssetId } from './asset-manager/registry-state-group.js';
export { selectedAssetIds, selectedCanvasAssetId } from './asset-manager/registry-state-group.js';
export { selectedCanvasAssetIds, selectedLocalId, selectedLocalIds } from './asset-manager/registry-state-group.js';
export { selectedLocalUploadId, selectedProjectEntityId } from './asset-manager/registry-state-group.js';
export { selectedPromptId, selectedPromptIds } from './asset-manager/registry-state-group.js';
export { selectedRegistryAssetId, selectedWorkflowId } from './asset-manager/registry-state-group.js';
export { selectedWorkflowIds, setActiveAssetCategoryId } from './asset-manager/registry-state-group.js';
export { setActiveAssetClassFilter, setActiveAssetLibraryId } from './asset-manager/registry-state-group.js';
export { setActiveCanvasAssetCanvasId, setActiveCanvasAssetCategory } from './asset-manager/registry-state-group.js';
export { setActiveLocalFolderId, setActiveLocalLibraryId } from './asset-manager/registry-state-group.js';
export { setActiveLocalUploadClassFilter, setActiveLocalUploadFolder } from './asset-manager/registry-state-group.js';
export { setActivePromptLibraryId, setActiveWorkflowCategoryId } from './asset-manager/registry-state-group.js';
export { setActiveWorkflowLibraryId, setAssetTreeSelectedKey } from './asset-manager/registry-state-group.js';
export { setDetailImageEditorState } from './asset-manager/registry-state-group.js';
export { setDetailMediaCanvasAnnotationSnapshot } from './asset-manager/registry-state-group.js';
export { setDetailMediaCanvasColorSnapshot } from './asset-manager/registry-state-group.js';
export { setDetailMediaCanvasEditState } from './asset-manager/registry-state-group.js';
export { setDetailMediaCanvasLibraryCollapsed } from './asset-manager/registry-state-group.js';
export { setDetailMediaCanvasLibraryThumbSize } from './asset-manager/registry-state-group.js';
export { setDetailMediaCanvasPanState, setDetailMediaLibraryDragId } from './asset-manager/registry-state-group.js';
export { setDetailMediaLutSplitDragEndedAt } from './asset-manager/registry-state-group.js';
export { setDetailViewerAudioFrame } from './asset-manager/registry-state-group.js';
export { setDetailViewerFontExpandedPreference } from './asset-manager/registry-state-group.js';
export { setDetailViewerFontListCollapsed } from './asset-manager/registry-state-group.js';
export { setDetailViewerInspectorCollapsed, setDetailViewerState } from './asset-manager/registry-state-group.js';
export { setGovernanceSelectedSuggestionId, setPendingDeleteAssetId } from './asset-manager/registry-state-group.js';
export { setPendingDeletePromptId, setRegistryArchiveBusy } from './asset-manager/registry-state-group.js';
export { setRegistryAssets, setRegistryBulkPanel } from './asset-manager/registry-state-group.js';
export { setRegistryCanvasLoading, setRegistryCanvasTargets } from './asset-manager/registry-state-group.js';
export { setRegistryCoverflowBoardId } from './asset-manager/registry-state-group.js';
export { setRegistryCoverflowCurrentAssetId, setRegistryDetail } from './asset-manager/registry-state-group.js';
export { setRegistryDetailPanelCollapsed } from './asset-manager/registry-state-group.js';
export { setRegistryDiskFolderPermissionDenied } from './asset-manager/registry-state-group.js';
export { setRegistryDiskFolderPermissionNoticed } from './asset-manager/registry-state-group.js';
export { setRegistryFocusIndex, setRegistryFullscreenViewerState } from './asset-manager/registry-state-group.js';
export { setRegistryIndexedFolders, setRegistryKind } from './asset-manager/registry-state-group.js';
export { setRegistryManageMode, setRegistryNavFolder } from './asset-manager/registry-state-group.js';
export { setRegistryPageLoading, setRegistryPdfBusy } from './asset-manager/registry-state-group.js';
export { setRegistryPresets, setRegistryProjectEntityFilter } from './asset-manager/registry-state-group.js';
export { setRegistryProjectFilterId, setRegistryRackSnapshot } from './asset-manager/registry-state-group.js';
export { setRegistryRecentDays, setRegistryRecycleBinState } from './asset-manager/registry-state-group.js';
export { setRegistryRegisteredFolders } from './asset-manager/registry-state-group.js';
export { setRegistryRegisteredFoldersLoaded, setRegistryRequestSeq } from './asset-manager/registry-state-group.js';
export { setRegistryRootId, setRegistrySelectionAnchorId } from './asset-manager/registry-state-group.js';
export { setRegistryStatCategory, setRegistryStatus } from './asset-manager/registry-state-group.js';
export { setRegistryTagEditorAssetId, setRegistryTotal } from './asset-manager/registry-state-group.js';
export { setRegistryTotalKnown, setSelectedAssetId } from './asset-manager/registry-state-group.js';
export { setSelectedAssetIds, setSelectedCanvasAssetId } from './asset-manager/registry-state-group.js';
export { setSelectedCanvasAssetIds, setSelectedLocalId } from './asset-manager/registry-state-group.js';
export { setSelectedLocalIds, setSelectedLocalUploadId } from './asset-manager/registry-state-group.js';
export { setSelectedProjectEntityId, setSelectedPromptId } from './asset-manager/registry-state-group.js';
export { setSelectedPromptIds, setSelectedRegistryAssetId } from './asset-manager/registry-state-group.js';
export { setSelectedWorkflowId, setSelectedWorkflowIds } from './asset-manager/registry-state-group.js';
export { ASSET_LIBRARY_PRESETS, activeProjectId, activeTab } from './asset-manager/registry-state-structure.js';
export { assetClipboard, assetManageMode, assetOrganizeMenu } from './asset-manager/registry-state-structure.js';
export { assetQuery, assetViewRenderSeq, avatarRegisterProvider } from './asset-manager/registry-state-structure.js';
export { boardFolderSelection, boardGroupSelection } from './asset-manager/registry-state-structure.js';
export { boardMigrationSeq, boardReferenceCanvasSelection } from './asset-manager/registry-state-structure.js';
export { boardSourceSelection, canvasAssetManageMode } from './asset-manager/registry-state-structure.js';
export { canvasAssetQuery, canvasAssetSort, currentStatusText } from './asset-manager/registry-state-structure.js';
export { directorySettingsError, directorySettingsReady } from './asset-manager/registry-state-structure.js';
export { inboxQuery, inboxSourceFilter, localAssetsError } from './asset-manager/registry-state-structure.js';
export { localAssetsHasMore, localAssetsLoading, localClipboard } from './asset-manager/registry-state-structure.js';
export { localFolderMap, localLibraryDragId, localQuery } from './asset-manager/registry-state-structure.js';
export { localUploadClipboard, localUploadManageMode } from './asset-manager/registry-state-structure.js';
export { localUploadQuery, pendingPurgeRoot, projects } from './asset-manager/registry-state-structure.js';
export { promptManageMode, promptQuery, promptTreeFocus } from './asset-manager/registry-state-structure.js';
export { registryAspect, registryAssetStructures } from './asset-manager/registry-state-structure.js';
export { registryCollectionId, registryFacets } from './asset-manager/registry-state-structure.js';
export { registryGroupSimilar, registryPageHasMore } from './asset-manager/registry-state-structure.js';
export { registryPrincipal, registrySelectedIds, registrySimple } from './asset-manager/registry-state-structure.js';
export { registrySort, registryStructureMenu } from './asset-manager/registry-state-structure.js';
export { savedScrollPositions, scriptArchiveItems } from './asset-manager/registry-state-structure.js';
export { selectedLocalUploadIds, setActiveProjectId } from './asset-manager/registry-state-structure.js';
export { storageSettingsState, workflowManageMode, workflowQuery } from './asset-manager/registry-state-structure.js';
export { activePromptCategory, activeSharedFolderName } from './asset-manager/registry-state.js';
export { allowedRootSettingsState, apiProviders, assetAiSettingsState } from './asset-manager/registry-state.js';
export { assetClassifyBusy, assetEditMode, assetHoverPreviewMedia } from './asset-manager/registry-state.js';
export { assetLibrary, assetMoveTarget, assetOrganizeDialog } from './asset-manager/registry-state.js';
export { assetOrganizeDrag, assetOrganizeDropHint, assetPreviewAllState } from './asset-manager/registry-state.js';
export { assetRackCollapsed, boardCollapsedFolders, boardFolderCreateState } from './asset-manager/registry-state.js';
export { boardHiddenFolders, boardMigrationState, boardSourceState } from './asset-manager/registry-state.js';
export { canvasAssetsData, canvasAssetsLoading, clientSettingBusy } from './asset-manager/registry-state.js';
export { clientUploadSourceDir, dedupConfirmError, dedupConfirmJob } from './asset-manager/registry-state.js';
export { dedupConfirmLoading, directorySettingsSaving } from './asset-manager/registry-state.js';
export { governanceDrawerOpen, governanceRefreshNotice } from './asset-manager/registry-state.js';
export { governanceSuggestionsData, governanceSuggestionsError } from './asset-manager/registry-state.js';
export { governanceSuggestionsLoading, inboxItems, inboxLoaded } from './asset-manager/registry-state.js';
export { inboxSettings, inboxSettingsOpen, localAssets, localAssetsLoaded } from './asset-manager/registry-state.js';
export { localAssetsTotal, localAutoClassify, localCaptionBusy } from './asset-manager/registry-state.js';
export { localCaptionModel, localCaptionPrompt, localCaptionProvider } from './asset-manager/registry-state.js';
export { localClassifyBusy, localClassifyPrompt, localClassifyPromptOpen } from './asset-manager/registry-state.js';
export { localItemMap, localLibraries, localUploadTree } from './asset-manager/registry-state.js';
export { openLocalUploadClassGroup, pendingBatchDelete, pendingTreeDelete } from './asset-manager/registry-state.js';
export { projectBoard, projectDirectoryTemplateManagerState } from './asset-manager/registry-state.js';
export { promptCreateMode, promptEditMode, promptLibrary, promptTreeEdit } from './asset-manager/registry-state.js';
export { registryCardSize, registryCustomGroups, registryExcludeTags } from './asset-manager/registry-state.js';
export { registryGroupMode, registryIncludeTags, registryLayout } from './asset-manager/registry-state.js';
export { registryLoading, registryPrincipalLoading } from './asset-manager/registry-state.js';
export { serverDirectoryBrowserState, setActivePromptCategory } from './asset-manager/registry-state.js';
export { setActiveSharedFolderName, setAllowedRootSettingsState } from './asset-manager/registry-state.js';
export { setApiProviders, setAssetAiSettingsState, setAssetClassifyBusy } from './asset-manager/registry-state.js';
export { setAssetEditMode, setAssetHoverPreviewMedia, setAssetLibrary } from './asset-manager/registry-state.js';
export { setAssetMoveTarget, setAssetOrganizeDialog, setAssetOrganizeDrag } from './asset-manager/registry-state.js';
export { setAssetOrganizeDropHint, setAssetPreviewAllState } from './asset-manager/registry-state.js';
export { setAssetTreeEdit, setAssetTreeTab, setBoardFolderCreateState } from './asset-manager/registry-state.js';
export { setBoardMigrationState, setBoardNavigationState } from './asset-manager/registry-state.js';
export { setBoardSourceState, setClientSettingBusy } from './asset-manager/registry-state.js';
export { setClientUploadSourceDir, setDedupConfirmError } from './asset-manager/registry-state.js';
export { setDedupConfirmJob, setDedupConfirmLoading } from './asset-manager/registry-state.js';
export { setDirectorySettingsSaving, setGovernanceDrawerOpen } from './asset-manager/registry-state.js';
export { setGovernanceRefreshNotice, setGovernanceSuggestionsData } from './asset-manager/registry-state.js';
export { setGovernanceSuggestionsError, setGovernanceSuggestionsLoading } from './asset-manager/registry-state.js';
export { setInboxItems, setInboxLoaded, setInboxSettings } from './asset-manager/registry-state.js';
export { setInboxSettingsOpen, setLocalAssets, setLocalAssetsLoaded } from './asset-manager/registry-state.js';
export { setLocalAssetsTotal, setLocalAutoClassify, setLocalCaptionBusy } from './asset-manager/registry-state.js';
export { setLocalCaptionModel, setLocalCaptionPrompt } from './asset-manager/registry-state.js';
export { setLocalCaptionProvider, setLocalClassifyBusy } from './asset-manager/registry-state.js';
export { setLocalClassifyPrompt, setLocalItemMap, setLocalLibraries } from './asset-manager/registry-state.js';
export { setLocalUploadTree, setLutImportBusy } from './asset-manager/registry-state.js';
export { setOpenLocalUploadClassGroup, setPendingBatchDelete } from './asset-manager/registry-state.js';
export { setPendingTreeDelete, setProjectBoard } from './asset-manager/registry-state.js';
export { setProjectDirectoryTemplateManagerState, setPromptCreateMode } from './asset-manager/registry-state.js';
export { setPromptEditMode, setPromptLibrary, setPromptTreeEdit } from './asset-manager/registry-state.js';
export { setRegistryGroupMode, setServerDirectoryBrowserState } from './asset-manager/registry-state.js';
export { setSharedFolders, setThumbnailCacheSwitchState } from './asset-manager/registry-state.js';
export { setThumbnailCacheVersion, setThumbnailGeneratorState } from './asset-manager/registry-state.js';
export { setWorkflowTreeEdit, sharedFolders, thumbnailCacheSwitchState } from './asset-manager/registry-state.js';
export { thumbnailGeneratorState, workflowTreeEdit } from './asset-manager/registry-state.js';
export { closeRegistryStructureMenu } from './asset-manager/registry-structure-menu.js';
export { renderRegistryStructureContextMenu } from './asset-manager/registry-structure-menu.js';
export { customBoardFolderIsHidden, customBoardFolderParentPaths } from './asset-manager/registry-tree-board.js';
export { customBoardFolderRootIds, notifyShellTreeSnapshot } from './asset-manager/registry-tree-board.js';
export { renderAssetTreePanel, renderRegistryAssetSections } from './asset-manager/registry-tree-board.js';
export { canvasAssetsForCategory, defaultCanvasAssetCategory } from './asset-manager/registry-tree-folder.js';
export { localUploadClassEntries } from './asset-manager/registry-tree-folder.js';
export { assetRackFolderTree, customBoardFolderTree } from './asset-manager/registry-tree-group.js';
export { registryAssetFolderPath, registryAssetMatchesFolder } from './asset-manager/registry-tree-group.js';
export { closeDetailPreview } from './asset-manager/registry-tree-query.js';
export { openRegistryAssetFromGlobalSearch } from './asset-manager/registry-tree-rack.js';
export { captureRegistryFolderViewState, renderRegistryDetail } from './asset-manager/registry-tree-structure.js';
export { renderRegistryGroupStructureCard } from './asset-manager/registry-tree-structure.js';
export { renderRegistryVersionStructureCard } from './asset-manager/registry-tree-structure.js';
export { stageRegistryFolderTransition } from './asset-manager/registry-tree-structure.js';
export { takeRegistryFolderTransition } from './asset-manager/registry-tree-structure.js';
export { assetOrganizeParentPath, assetOrganizePhysicalRootId } from './asset-manager/registry-tree.js';
export { assetOrganizeValidateFolderName, assetOrganizeWritableRoot } from './asset-manager/registry-tree.js';
export { assetRackBoard, assetRackBoardPool, assetRackRootDiskPath } from './asset-manager/registry-tree.js';
export { assetRackRoots, expandAssetTreeAncestors, registryAssetPrimaryPath } from './asset-manager/registry-tree.js';
export { registryNavFolderActive, saveAssetTreeState } from './asset-manager/registry-tree.js';
