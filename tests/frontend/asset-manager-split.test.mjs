import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import {fileURLToPath, pathToFileURL} from 'node:url';
import test from 'node:test';
import {openAssetModuleHost} from './asset-view-harness.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const SHELL_PATH = path.join(ROOT, 'web', 'js', 'modules', 'asset-manager.js');
const DEEP_DIR = path.join(ROOT, 'web', 'js', 'modules', 'asset-manager');
const TICKET_RE = /QIN-\d+/;
const PART_FN_RE = /initRegistryEventsPart|function\s+\w*Part\d+/;

const EXPECTED_DOMAINS = [
    'settings', 'organize', 'upload', 'media-canvas', 'tags', 'canvas', 'coverflow-bridge',
    'legacy', 'preview', 'lut', 'fonts', 'batch', 'recycle', 'inbox', 'governance',
];

const WINDOW_BRIDGES = [
    'readStoredBoolean', 'readStoredNumber', 'selectedRegistryAsset', 'registrySelectedIds',
    'formatVideoSegmentTime', 'formatVideoSegmentRange', 'alignTimeToFps',
    'findMatchedVideoSegment', 'ensureMediaPreviewPlayer', 'seekDetailVideoTo',
    'openRegistryAssetFromGlobalSearch',
];

const DEEP_MODULES = [
    'detail-drawer.js', 'domain-gate.js', 'image-codec-fallback.js',
    'registry-constants.js', 'registry-directory-settings.js', 'registry-events-board.js',
    'registry-events-click.js', 'registry-events-folder.js', 'registry-events-group.js',
    'registry-events-preview.js', 'registry-events-query.js', 'registry-events-selection.js',
    'registry-events-source.js', 'registry-events-structure.js', 'registry-events-tag.js',
    'registry-events-tree.js', 'registry-events.js', 'registry-filters-board.js',
    'registry-filters-detail.js', 'registry-filters-facet.js', 'registry-filters-filter.js',
    'registry-filters-folder.js', 'registry-filters-font.js', 'registry-filters-group.js',
    'registry-filters-list.js', 'registry-filters-preview.js', 'registry-filters-query.js',
    'registry-filters-rack.js', 'registry-filters-source.js', 'registry-filters-structure.js',
    'registry-filters-tree.js', 'registry-filters-version.js', 'registry-filters-virtual.js',
    'registry-filters.js', 'registry-grid-board.js', 'registry-grid-folder.js',
    'registry-grid-group.js', 'registry-grid-query.js', 'registry-grid-source.js',
    'registry-grid-structure.js', 'registry-grid-tree.js', 'registry-grid.js',
    'registry-helpers.js', 'registry-index-jobs.js', 'registry-remote-actions.js',
    'registry-render.js', 'registry-selection-board.js', 'registry-selection-group.js',
    'registry-selection.js', 'registry-session.js', 'registry-state-group.js',
    'registry-state-structure.js', 'registry-state.js', 'registry-structure-menu.js',
    'registry-tree-board.js', 'registry-tree-folder.js', 'registry-tree-group.js',
    'registry-tree-query.js', 'registry-tree-rack.js', 'registry-tree-structure.js',
    'registry-tree-tree.js', 'registry-tree.js'
];

const EXPECTED_EXPORTS = [
    'ALLOWED_ROOT_FIELD_KEY', 'ASSET_BOARD_MIGRATION_LOCK_KEY', 'ASSET_BOARD_MIGRATION_TAB_ID', 'ASSET_BOARD_SETTINGS_KEY', 'ASSET_BROWSER_PREVIEW_EXTENSIONS', 'ASSET_CLASS_GROUPS', 'ASSET_DETAIL_FONT_LIST_COLLAPSED_KEY', 'ASSET_DETAIL_FONT_PANEL_KEY',
    'ASSET_DETAIL_INSPECTOR_COLLAPSED_KEY', 'ASSET_DETAIL_MEDIA_COVERFLOW_VISIBLE_KEY', 'ASSET_DETAIL_MEDIA_LIBRARY_COLLAPSED_KEY', 'ASSET_DETAIL_MEDIA_LIBRARY_SIZE_KEY', 'ASSET_DETAIL_MEDIA_LIBRARY_WIDTH_KEY', 'ASSET_DETAIL_MEDIA_MINIMAP_VISIBLE_KEY', 'ASSET_FONT_PREVIEW_EN', 'ASSET_FONT_PREVIEW_LETTERS_LOWER',
    'ASSET_FONT_PREVIEW_LETTERS_UPPER', 'ASSET_FONT_PREVIEW_NUMBERS', 'ASSET_FONT_PREVIEW_PUNCTUATION', 'ASSET_FONT_PREVIEW_PUNCTUATION_ZH', 'ASSET_FONT_PREVIEW_ZH', 'ASSET_FONT_PREVIEW_ZH_LINE', 'ASSET_LIBRARY_FOLDER_COLLAPSED_KEY', 'ASSET_LIBRARY_FOLDER_HIDDEN_KEY',
    'ASSET_LIBRARY_PRESETS', 'ASSET_ORGANIZE_UNDO_LIMIT', 'ASSET_RACK_COLLAPSED_KEY', 'ASSET_RACK_EXPANDED_KEY', 'ASSET_RACK_KNOWN_ROOTS_KEY', 'ASSET_RACK_ROOT_KEY', 'ASSET_REGISTRY_CUSTOM_GROUPS_KEY', 'ASSET_REGISTRY_DETAIL_COLLAPSED_KEY',
    'ASSET_REGISTRY_DETAIL_WIDTH_KEY', 'ASSET_REGISTRY_RECYCLE_CONFIRM_KEY', 'ASSET_REGISTRY_RECYCLE_MODE_KEY', 'ASSET_REGISTRY_RECYCLE_SETUP_KEY', 'ASSET_REGISTRY_VIEW_SETTINGS_KEY', 'AVATAR_PLATFORM_LABELS', 'AVATAR_SUPPORTED_PLATFORMS', 'CLIENT_SETTING_KEY_UPLOAD_SOURCE',
    'DEFAULT_LOCAL_LIBRARY_NAME', 'DETAIL_LUT_SAMPLE_HEIGHT', 'DETAIL_LUT_SAMPLE_WIDTH', 'DETAIL_MEDIA_CANVAS_GROUP_COLORS', 'DETAIL_MEDIA_LUT_VIDEO_WIDTH', 'GOVERNANCE_INFORMATIONAL_KINDS', 'GOVERNANCE_SUGGESTION_GROUPS', 'GOVERNANCE_SUGGESTION_KIND_LABELS',
    'INBOX_KIND_LABELS', 'INBOX_SOURCE_LABELS', 'LOCAL_CAPTION_SETTINGS_KEY', 'LOCAL_MEDIA_EXTS', 'LUT_THUMB_CONCURRENCY', 'LUT_THUMB_SAMPLE_HEIGHT', 'LUT_THUMB_SAMPLE_WIDTH', 'OPTIONAL_DIRECTORY_FIELDS',
    'PROJECT_DIRECTORY_TEMPLATE_FILE_SUFFIXES', 'PROJECT_DIRECTORY_TEMPLATE_RESERVED_NAMES', 'PROJECT_DIRECTORY_TEMPLATE_TYPES', 'SIGNAL_FLOW_ACCENT_FALLBACK', 'SMART_CANVAS_ASSET_INBOX_KEY', 'STORAGE_KIND_LABELS', 'SYSTEM_ASSET_BOARDS', 'THUMBNAIL_CACHE_BLOCK_CODES',
    'THUMBNAIL_CACHE_EXCLUSION_HINT', 'THUMBNAIL_DIRECTORY_FIELD_KEY', 'VERSION_CONFLICT_MESSAGE', 'VIDEO_STORYBOARD_IMAGE_STYLE', 'VIDEO_STORYBOARD_LARGE_STYLE', 'activeAssetCategory', 'activeAssetCategoryId', 'activeAssetClassEntry',
    'activeAssetClassFilter', 'activeAssetLibrary', 'activeAssetLibraryId', 'activeCanvasAssetCanvas', 'activeCanvasAssetCanvasId', 'activeCanvasAssetCategory', 'activeCanvasAssetCategoryInfo', 'activeLocalFolderId',
    'activeLocalLibrary', 'activeLocalLibraryId', 'activeLocalLibraryKind', 'activeLocalLibraryName', 'activeLocalUploadClassEntry', 'activeLocalUploadClassFilter', 'activeLocalUploadFolder', 'activeProjectId',
    'activePromptCategories', 'activePromptCategory', 'activePromptLibrary', 'activePromptLibraryId', 'activeRegistryVisibleAssets', 'activeSharedFolderName', 'activeTab', 'activeWorkflowCategory',
    'activeWorkflowCategoryId', 'activeWorkflowLibrary', 'activeWorkflowLibraryId', 'advanceRegistryStatusRevision', 'alignTimeToFps', 'allAssetBoards', 'allowedRootSettingsState', 'apiJsonResponse',
    'apiProviders', 'applyCachedRegistryMasonrySpan', 'applyLocalRegistryAssetRemoval', 'applyRegistryAssetResponse', 'applyRegistryContentLabelsUpdate', 'applyRegistryFilterDefinition', 'areRegistryStructureSameTypeAssets', 'assetAiSettingsState',
    'assetAllowedRootPaths', 'assetBoardById', 'assetCategories', 'assetClassificationChips', 'assetClassificationEntryGroup', 'assetClassificationSearchText', 'assetClassifyBusy', 'assetClipboard',
    'assetEditMode', 'assetFileExtension', 'assetHoverPreviewMedia', 'assetInboxUnreadCount', 'assetKind', 'assetLibraries', 'assetLibrary', 'assetLibraryForItemId',
    'assetLibraryVersionForItem', 'assetManageMode', 'assetMoveTarget', 'assetOrganizeAbsPath', 'assetOrganizeAskConflict', 'assetOrganizeDefaultRootId', 'assetOrganizeDialog', 'assetOrganizeDrag',
    'assetOrganizeDropHint', 'assetOrganizeDropTargetFor', 'assetOrganizeDropZoneFor', 'assetOrganizeErrorText', 'assetOrganizeFolderLabel', 'assetOrganizeLeafName', 'assetOrganizeMenu', 'assetOrganizeOpenFolderInSystem',
    'assetOrganizeParentPath', 'assetOrganizePhysicalRootId', 'assetOrganizeRequest', 'assetOrganizeUndoLast', 'assetOrganizeUndoStack', 'assetOrganizeValidateFolderName', 'assetOrganizeWritableRoot', 'assetPreviewAllState',
    'assetPreviewUrl', 'assetQuery', 'assetRackAutomaticItems', 'assetRackBoard', 'assetRackBoardPool', 'assetRackCollapsed', 'assetRackExpandedFolders', 'assetRackFolderTree',
    'assetRackRootDiskPath', 'assetRackRoots', 'assetTabsEl', 'assetThumb', 'assetTreeExpanded', 'assetTreeSelectedKey', 'assetVideoUrl', 'assetViewRenderSeq',
    'avatarRegisterProvider', 'boardCollapsedFolders', 'boardFolderCreateState', 'boardFolderSelection', 'boardGroupSelection', 'boardHiddenFolders', 'boardMigrationSeq', 'boardMigrationState',
    'boardReferenceCanvasSelection', 'boardSourceSelection', 'boardSourceState', 'bumpBoardMigrationSeq', 'canBrowseServerDirectories', 'canManageAllowedRoots', 'canManageProjectWorkspaceSettings', 'cancelActiveBoardMigration',
    'canvasAssetCategories', 'canvasAssetCountForCanvas', 'canvasAssetManageMode', 'canvasAssetQuery', 'canvasAssetSort', 'canvasAssetViewTitle', 'canvasAssetsData', 'canvasAssetsForCategory',
    'canvasAssetsLoading', 'canvasKindLabel', 'captureRegistryFolderViewState', 'clearDeletingRegistryAssets', 'clientSettingBusy', 'clientUploadSourceDir', 'closeAssetOrganizeMenu', 'closeDetailPreview',
    'closeRegistrySelectMenus', 'closeRegistryStructureMenu', 'closeRegistryVersionStructureRemoveDialog', 'confirmRegistryVersionStructureRemoval', 'copyTextToClipboard', 'createRegistryGroupStructure', 'createRegistryVersionStructure', 'currentStatusText',
    'customAssetLibraryBaseItems', 'customAssetLibraryItems', 'customBoardFolderIsHidden', 'customBoardFolderParentPaths', 'customBoardFolderRootIds', 'customBoardFolderTree', 'dedupConfirmError', 'dedupConfirmJob',
    'dedupConfirmLoading', 'defaultCanvasAssetCategory', 'deferredDomainsGateOpen', 'detailActiveImageItem', 'detailImageEditorState', 'detailImageVersionAssetId', 'detailMediaCanvasAnnotationSnapshot', 'detailMediaCanvasAnnotations',
    'detailMediaCanvasColorSnapshot', 'detailMediaCanvasCoverflowVisible', 'detailMediaCanvasDrawings', 'detailMediaCanvasEditState', 'detailMediaCanvasExpandedObjectIds', 'detailMediaCanvasGroup', 'detailMediaCanvasGroupForMember', 'detailMediaCanvasGroups',
    'detailMediaCanvasItems', 'detailMediaCanvasLibraryCollapsed', 'detailMediaCanvasLibraryRootItemsCache', 'detailMediaCanvasLibraryThumbSize', 'detailMediaCanvasLibraryWidth', 'detailMediaCanvasMinimapVisible', 'detailMediaCanvasObjectIds', 'detailMediaCanvasPanState',
    'detailMediaCanvasPersistId', 'detailMediaCanvasRawObjectIds', 'detailMediaCanvasSelectedCoverflowAssets', 'detailMediaCanvasSelectedIds', 'detailMediaCanvasSelectionObjectId', 'detailMediaCanvasSelectionOrder', 'detailMediaLibraryDragId', 'detailMediaLutCache',
    'detailMediaLutDraw', 'detailMediaLutListCache', 'detailMediaLutSamples', 'detailMediaLutSplitDragEndedAt', 'detailMetaResolvedMap', 'detailMetaSettledIds', 'detailReferenceFromTarget', 'detailVideoStoryboardEnabled',
    'detailViewerAudioFrame', 'detailViewerAudioWaveformCache', 'detailViewerCanEditText', 'detailViewerFileInfoCache', 'detailViewerFileParams', 'detailViewerFontExpandedPreference', 'detailViewerFontListCollapsed', 'detailViewerInspectorCollapsed',
    'detailViewerItem', 'detailViewerMediaPreloads', 'detailViewerSourceLabel', 'detailViewerState', 'detailViewerTextCache', 'detailViewerType', 'detailViewerUrl', 'detailViewerVideo',
    'detailViewerVideoItem', 'directoryFieldInput', 'directorySettingsError', 'directorySettingsPage', 'directorySettingsReady', 'directorySettingsSaving', 'embeddedSettingsPage', 'ensureAssetTreeProjectData',
    'ensureBoardNavigationState', 'ensureBuiltinLutsRegistered', 'ensureMediaPreviewPlayer', 'escapeAttr', 'escapeHtml', 'expandAssetTreeAncestors', 'findAssetItem', 'findCanvasAssetItem',
    'findLocalItem', 'findLocalUpload', 'findPromptItem', 'findWorkflowItem', 'formatAssetVersionLabel', 'formatAudioBitrate', 'formatMediaDuration', 'formatStableAssetIdDisplay',
    'getCachedMediaPreviewPlayer', 'getRegistryStatusInFlight', 'governanceDrawerOpen', 'governanceRefreshNotice', 'governanceSelectedSuggestionId', 'governanceSuggestionTotal', 'governanceSuggestionsData', 'governanceSuggestionsError',
    'governanceSuggestionsLoading', 'governanceTriggerLabel', 'groupedAssetClassificationEntries', 'gwCall', 'gwCallNow', 'gwLoad', 'gwLoadNow', 'gwSetAssetClipboard',
    'gwSetAssetRackCollapsed', 'gwSetDetailMediaCanvasCoverflowVisible', 'gwSetDetailMediaCanvasLibraryWidth', 'gwSetDetailMediaCanvasMinimapVisible', 'gwSetLocalClipboard', 'gwSetLocalUploadClipboard', 'handleClick', 'handleDetailCopyButtonClick',
    'inboxItems', 'inboxLoaded', 'inboxQuery', 'inboxSettings', 'inboxSettingsOpen', 'inboxSourceFilter', 'invalidateAllowedRootMutation', 'isCurrentCanvasAssetsRequest',
    'isDetailMediaCanvasMode', 'isDetailMetaSettled', 'isRegistryAssetDeleting', 'isRegistryBootstrapPending', 'isRegistryStructureActiveAsset', 'isSystemPromptLibrary', 'isTauriClientMode', 'loadAll',
    'loadAssetAllowedRootPaths', 'loadDetailImageVersions', 'loadLocalAssets', 'loadMoreRegistryAssets', 'loadRegistryPrincipal', 'localAssets', 'localAssetsError', 'localAssetsHasMore',
    'localAssetsLoaded', 'localAssetsLoading', 'localAssetsTotal', 'localAutoClassify', 'localCaptionBusy', 'localCaptionModel', 'localCaptionPrompt', 'localCaptionProvider',
    'localClassifyBusy', 'localClassifyPrompt', 'localClassifyPromptOpen', 'localClipboard', 'localFolderMap', 'localItemKind', 'localItemMap', 'localLibraries',
    'localLibraryDragId', 'localObjectUrl', 'localQuery', 'localUploadClassEntries', 'localUploadClipboard', 'localUploadManageMode', 'localUploadQuery', 'localUploadTree',
    'lutCustomPreviewUrl', 'lutPreviewIsAsset', 'lutPreviewSampleCache', 'lutPreviewSourceCache', 'lutPreviewSourceUrl', 'markFullscreenViewerExited', 'markIndexState', 'mergeRegistryAssetUpdate',
    'nextCanvasAssetsRequestSeq', 'normalizeRegistryAsset', 'normalizeRegistryAssetStructure', 'normalizeRegistryContentLabels', 'normalizeStoredCustomBoards', 'notifyShellTreeSnapshot', 'openDeferredDomainGate', 'openLocalUploadClassGroup',
    'openRegistryAssetFromGlobalSearch', 'openRegistryStructureCoverflow', 'openRegistryStructureReferenceCanvas', 'openRegistryStructureReferenceCanvasDetail', 'openRegistryStructureRemoveDialog', 'parseAssetClassFilterKey', 'parseRegistryTagNames', 'pendingBatchDelete',
    'pendingDeleteAssetId', 'pendingDeletePromptId', 'pendingPurgeRoot', 'pendingTreeDelete', 'permissionsSettingsPage', 'pollRegistryAutomaticIndexCore', 'prepareRegistryMasonryFolderScope', 'projectBoard',
    'projectDirectoryTemplateManagerState', 'projects', 'promptCategoriesFor', 'promptCategoryVersion', 'promptCreateMode', 'promptEditMode', 'promptLibraries', 'promptLibrary',
    'promptManageMode', 'promptQuery', 'promptTreeEdit', 'promptTreeFocus', 'readBoardNavigationState', 'readScriptWorkspaceAssets', 'refreshIcons', 'refreshRegistryAssetStructures',
    'refreshRegistryAssets', 'refreshRegistryContentLabels', 'refreshRegistryFacetData', 'registryActiveSelectedIds', 'registryArchiveBusy', 'registryAspect', 'registryAssetCategory', 'registryAssetExtension',
    'registryAssetFolderPath', 'registryAssetMatchesFolder', 'registryAssetPrimaryPath', 'registryAssetStructures', 'registryAssets', 'registryAssetsQueryCache', 'registryBoardCustomGroups', 'registryBoardGroupKey',
    'registryCanRecycle', 'registryCanvasLoading', 'registryCardSize', 'registryCategoryCount', 'registryCollectionId', 'registryCoverflowAssets', 'registryCoverflowAssetsForItems', 'registryCoverflowCurrentAssetId',
    'registryCoverflowSourceIsVisual', 'registryCoverflowSourceMediaKind', 'registryCustomGroups', 'registryDetail', 'registryDetailPanelCollapsed', 'registryDetailPanelWidth', 'registryDiskFolderCache', 'registryDiskFolderLoading',
    'registryDiskFolderPermissionDenied', 'registryDiskFolderPermissionNoticed', 'registryExcludeTags', 'registryFacetKindCount', 'registryFacets', 'registryFilterDefinition', 'registryFullscreenViewerState', 'registryGroupMode',
    'registryGroupSimilar', 'registryGroupStructureMembers', 'registryHasMoreAssets', 'registryIncludeTags', 'registryIndexedFolders', 'registryKind', 'registryKindLabel', 'registryLayout',
    'registryLoading', 'registryLutThumbQueue', 'registryMasonryScopeFor', 'registryModifiedLabel', 'registryNavFolder', 'registryNavFolderActive', 'registryPageHasMore', 'registryPdfBusy',
    'registryPresets', 'registryPrincipal', 'registryPrincipalLoading', 'registryProjectFilterId', 'registryQueryString', 'registryRackSnapshot', 'registryRecentDays', 'registryRecycleBinState',
    'registryRegisteredFoldersLoaded', 'registryRequestSeq', 'registryRootFolders', 'registryRootFoldersLoading', 'registryRootId', 'registrySelectedIds', 'registrySimple', 'registrySort',
    'registryStatus', 'registryStructureAssetType', 'registryStructureCoverflowAsset', 'registryStructureCoverflowAssets', 'registryStructureIsRenderable', 'registryStructureMemberAsset', 'registryStructureMenu', 'registryStructureTypeDisplayName',
    'registryTotal', 'registryTotalKnown', 'registryVisibleAssetList', 'registryVisibleAssets', 'registryVisualType', 'reindexAssetSource', 'releaseBoardMigrationLock', 'rememberRegistryMasonrySpan',
    'render', 'renderAssetTreePanel', 'renderBoardNavigation', 'renderDetailCopyButton', 'renderDetailProvenanceOrOriginal', 'renderDetailVideoSegments', 'renderDetailVideoStoryboardPanel', 'renderDetailVideoSummary',
    'renderRegistryAssetSections', 'renderRegistryContentLabels', 'renderRegistryDetail', 'renderRegistryEditableTags', 'renderRegistryFacetRow', 'renderRegistryFilterChips', 'renderRegistryGroupStructureCard', 'renderRegistryGroupStructureListRow',
    'renderRegistryManager', 'renderRegistryOverviewStats', 'renderRegistryPagination', 'renderRegistryProjectFacetSection', 'renderRegistryRelations', 'renderRegistrySelectionBar', 'renderRegistryStructureContextMenu', 'renderRegistryToolbar',
    'renderRegistryVersionStructureCard', 'renderRegistryVersionStructureListRow', 'renderRegistryVersionStructureRemoveDialog', 'reportRegistryBackgroundFailure', 'reportRegistryWriteRefreshFailure', 'requireExpectedVersion', 'resetRegistryScroll', 'resolveDetailMetaMetrics',
    'restoreCachedRegistryMasonrySpans', 'root', 'runRegistryStructureAction', 'saveAllowedRootPurge', 'saveAllowedRootRemoval', 'saveAllowedRootsRequest', 'saveAssetTreeState', 'saveBoardNavigationState',
    'saveStorageSettings', 'savedScrollPositions', 'scheduleAssetTouchbarReport', 'scheduleRegistryMasonryLayout', 'scriptArchiveItems', 'seekDetailVideoTo', 'selectedAssetId', 'selectedAssetIds',
    'selectedCanvasAssetId', 'selectedCanvasAssetIds', 'selectedLocalId', 'selectedLocalIds', 'selectedLocalUploadId', 'selectedLocalUploadIds', 'selectedProjectEntityId', 'selectedPromptId',
    'selectedPromptIds', 'selectedRegistryAssetId', 'selectedWorkflowId', 'selectedWorkflowIds', 'serverDirectoryBrowserState', 'setActiveAssetCategoryId', 'setActiveAssetClassFilter', 'setActiveAssetLibraryId',
    'setActiveCanvasAssetCanvasId', 'setActiveCanvasAssetCategory', 'setActiveLocalFolderId', 'setActiveLocalLibraryId', 'setActiveLocalUploadClassFilter', 'setActiveLocalUploadFolder', 'setActiveProjectId', 'setActivePromptCategory',
    'setActivePromptLibraryId', 'setActiveSharedFolderName', 'setActiveTab', 'setActiveWorkflowCategoryId', 'setActiveWorkflowLibraryId', 'setAllowedRootSettingsState', 'setApiProviders', 'setAssetAiSettingsState',
    'setAssetClassifyBusy', 'setAssetEditMode', 'setAssetHoverPreviewMedia', 'setAssetLibrary', 'setAssetMoveTarget', 'setAssetOrganizeDialog', 'setAssetOrganizeDrag', 'setAssetOrganizeDropHint',
    'setAssetPreviewAllState', 'setAssetTreeEdit', 'setAssetTreeSelectedKey', 'setAssetTreeTab', 'setBoardFolderCreateState', 'setBoardMigrationState', 'setBoardNavigationState', 'setBoardSourceState',
    'setCanvasAssetsData', 'setCanvasAssetsLoading', 'setClientSettingBusy', 'setClientUploadSourceDir', 'setDedupConfirmError', 'setDedupConfirmJob', 'setDedupConfirmLoading', 'setDetailImageEditorState',
    'setDetailMediaCanvasAnnotationSnapshot', 'setDetailMediaCanvasColorSnapshot', 'setDetailMediaCanvasEditState', 'setDetailMediaCanvasLibraryCollapsed', 'setDetailMediaCanvasLibraryThumbSize', 'setDetailMediaCanvasPanState', 'setDetailMediaLibraryDragId', 'setDetailMediaLutSplitDragEndedAt',
    'setDetailViewerAudioFrame', 'setDetailViewerFontExpandedPreference', 'setDetailViewerFontListCollapsed', 'setDetailViewerInspectorCollapsed', 'setDetailViewerState', 'setDirectorySettingsSaving', 'setGovernanceDrawerOpen', 'setGovernanceRefreshNotice',
    'setGovernanceSelectedSuggestionId', 'setGovernanceSuggestionsData', 'setGovernanceSuggestionsError', 'setGovernanceSuggestionsLoading', 'setInboxItems', 'setInboxLoaded', 'setInboxSettings', 'setInboxSettingsOpen',
    'setLocalAssets', 'setLocalAssetsLoaded', 'setLocalAssetsTotal', 'setLocalAutoClassify', 'setLocalCaptionBusy', 'setLocalCaptionModel', 'setLocalCaptionPrompt', 'setLocalCaptionProvider',
    'setLocalClassifyBusy', 'setLocalClassifyPrompt', 'setLocalItemMap', 'setLocalLibraries', 'setLocalUploadTree', 'setLutImportBusy', 'setOpenLocalUploadClassGroup', 'setPendingBatchDelete',
    'setPendingDeleteAssetId', 'setPendingDeletePromptId', 'setPendingTreeDelete', 'setProjectBoard', 'setProjectDirectoryTemplateManagerState', 'setPromptCreateMode', 'setPromptEditMode', 'setPromptLibrary',
    'setPromptTreeEdit', 'setRegistryArchiveBusy', 'setRegistryAssetDeleting', 'setRegistryAssets', 'setRegistryBulkPanel', 'setRegistryCanvasLoading', 'setRegistryCanvasTargets', 'setRegistryCoverflowBoardId',
    'setRegistryCoverflowCurrentAssetId', 'setRegistryDetail', 'setRegistryDetailPanelCollapsed', 'setRegistryDiskFolderPermissionDenied', 'setRegistryDiskFolderPermissionNoticed', 'setRegistryFocusIndex', 'setRegistryFullscreenViewerState', 'setRegistryGroupMode',
    'setRegistryIndexedFolders', 'setRegistryKind', 'setRegistryLoading', 'setRegistryManageMode', 'setRegistryNavFolder', 'setRegistryPageLoading', 'setRegistryPdfBusy', 'setRegistryPresets',
    'setRegistryProjectEntityFilter', 'setRegistryProjectFilterId', 'setRegistryQuery', 'setRegistryRackSnapshot', 'setRegistryRecentDays', 'setRegistryRecycleBinState', 'setRegistryRegisteredFolders', 'setRegistryRegisteredFoldersLoaded',
    'setRegistryRequestSeq', 'setRegistryRootId', 'setRegistrySelectionAnchorId', 'setRegistryStatCategory', 'setRegistryStatus', 'setRegistryTagEditorAssetId', 'setRegistryTotal', 'setRegistryTotalKnown',
    'setRegistryVersionStructureCurrent', 'setSelectedAssetId', 'setSelectedAssetIds', 'setSelectedCanvasAssetId', 'setSelectedCanvasAssetIds', 'setSelectedLocalId', 'setSelectedLocalIds', 'setSelectedLocalUploadId',
    'setSelectedProjectEntityId', 'setSelectedPromptId', 'setSelectedPromptIds', 'setSelectedRegistryAssetId', 'setSelectedWorkflowId', 'setSelectedWorkflowIds', 'setServerDirectoryBrowserState', 'setSharedFolders',
    'setStatus', 'setThumbnailCacheSwitchState', 'setThumbnailCacheVersion', 'setThumbnailGeneratorState', 'setWorkflowTreeEdit', 'setWorkspaceContext', 'setWorkspaceTaskContext', 'sharedFolders',
    'showAssetFailure', 'showAssetNotice', 'stageRegistryFolderTransition', 'storageCleanName', 'storageExtraDefaultName', 'storageExtraLocalEntries', 'storageLocalLibraryNames', 'storageSettingsState',
    'submitRegistryContentLabels', 'syncRegistrySelectionDom', 'syncRegistrySelectionViews', 'takeRegistryFolderTransition', 'tauriInvokeFn', 'thumbnailCacheSwitchState', 'thumbnailGeneratorState', 'toggleSelectionSet',
    'uniqueCanvasAssets', 'updateAssetViewTopbarSubtitle', 'uploadAssetInboxFiles', 'uploadInput', 'videoStoryboardImageCache', 'visibleAssetBoards', 'waitForAssetIndexJob', 'workflowCategories',
    'workflowDeleteBusy', 'workflowDeleteVersions', 'workflowKindLabel', 'workflowManageMode', 'workflowProvenanceLinks', 'workflowQuery', 'workflowThumb', 'workflowTreeEdit'
];

function readSource(filePath) {
    return fs.readFileSync(filePath, 'utf8');
}

function lineCount(text) {
    return text.split('\n').length;
}

function staticImportSpecifiers(source) {
    const specifiers = [];
    const re = /^import\s+(?:[\s\S]*?\s+from\s+)?['"]([^'"]+)['"]/gm;
    let match;
    while ((match = re.exec(source))) specifiers.push(match[1]);
    return specifiers;
}

function resolveDeepSpecifier(specifier) {
    if (!specifier.startsWith('./')) return null;
    return specifier.slice(2);
}

function topologicalOrderCount(nodes, depsByNode) {
    const pending = new Set(nodes);
    const done = new Set();
    let progressed = true;
    while (progressed && pending.size > 0) {
        progressed = false;
        for (const name of [...pending]) {
            const deps = depsByNode.get(name) || new Set();
            if (![...deps].every(dep => done.has(dep))) continue;
            done.add(name);
            pending.delete(name);
            progressed = true;
        }
    }
    return done.size;
}

function assertDeepModulesCompliant() {
    const nodeSet = new Set(DEEP_MODULES);
    const edgesByNode = new Map();
    for (const file of DEEP_MODULES) {
        const text = readSource(path.join(DEEP_DIR, file));
        assert.ok(lineCount(text) <= 600, `深模块行数应 <= 600: ${file}`);
        assert.ok(!file.includes('-part'), `禁止 -part 分片文件: ${file}`);
        assert.ok(!TICKET_RE.test(text), `禁止工单日记注释: ${file}`);
        assert.ok(!text.includes('REGISTRY_HOOKS'), `禁止测试钩子字典: ${file}`);
        assert.ok(!text.includes('__set_'), `禁止批量 __set_ 测试注入导出: ${file}`);
        assert.ok(!PART_FN_RE.test(text), `禁止分段拼接函数: ${file}`);
        const internalDeps = new Set();
        for (const spec of staticImportSpecifiers(text)) {
            const resolved = resolveDeepSpecifier(spec);
            assert.ok(resolved !== 'asset-manager.js', `深模块禁止反向静态导入主壳: ${file}`);
            if (resolved && nodeSet.has(resolved)) internalDeps.add(resolved);
        }
        edgesByNode.set(file, internalDeps);
    }
    assert.equal(topologicalOrderCount(DEEP_MODULES, edgesByNode), DEEP_MODULES.length, '62 个深模块静态依赖图必须严格无环');
}

function assertShellStaticContract() {
    const shell = readSource(SHELL_PATH);
    assert.ok(lineCount(shell) <= 550, '主壳壳入口行数应 <= 550');
    assert.ok(!TICKET_RE.test(shell), '主壳不得残留工单日记注释');
    assert.ok(!shell.includes('export *'), '主壳禁止通配再导出');
    assert.ok(!shell.includes('REGISTRY_HOOKS') && !shell.includes('__set_'), '主壳不得暴露测试注入符号');
    const gateMatch = shell.match(/const GW_DOMAIN_LOADERS = \{[\s\S]*?\n\};/);
    assert.ok(gateMatch, '主壳必须定义首卡闸门加载表');
    const domains = [...gateMatch[0].matchAll(/'([^']+)'\s*:/g)].map(m => m[1]);
    assert.deepEqual([...domains].sort(), [...EXPECTED_DOMAINS].sort(), '首卡闸门应保留 15 个延后域');
    for (const match of gateMatch[0].matchAll(/=>\s*import\('(\.\/asset-manager\/[^']+)'\)/g)) {
        assert.ok(fs.existsSync(path.join(ROOT, 'web', 'js', 'modules', match[1].slice(2))), '延后域目标模块必须存在');
    }
    const bridgeMatch = shell.match(/Object\.defineProperties\(window, \{[\s\S]*?\n\}\);/);
    assert.ok(bridgeMatch, '主壳必须保留 window 只读桥');
    const bridgeKeys = [...bridgeMatch[0].matchAll(/^\s*(\w+):\s*\{/gm)].map(m => m[1]);
    assert.deepEqual(bridgeKeys, WINDOW_BRIDGES, 'window 桥必须精确保持 11 项且顺序稳定');
}

function assertWindowBridgeDescriptors() {
    for (const key of WINDOW_BRIDGES) {
        const desc = Object.getOwnPropertyDescriptor(window, key);
        assert.ok(desc, `window 桥缺失: ${key}`);
        assert.equal(desc.configurable, true);
        assert.equal(desc.set, undefined, 'window 桥不得暴露 setter');
        if (key === 'registrySelectedIds') {
            assert.equal(typeof desc.get, 'function', '选中集合桥必须是实时 getter');
        } else {
            assert.equal(desc.writable, false, '其余 10 项值桥必须只读');
        }
    }
}

function findShareLayers(doc) {
    return doc.body.childNodes.filter(node => String(node.id || (node.getAttribute && node.getAttribute('id')) || '') === 'assetReviewLayer');
}

async function dispatchShareClick(doc, trigger) {
    doc.dispatchEvent({type: 'click', target: trigger});
    for (let i = 0; i < 4; i += 1) await Promise.resolve();
}

function readShareAssetIds(layers) {
    const active = layers.filter(node => String(node.className || '').includes('share-open'));
    const last = active[active.length - 1];
    if (!last) return null;
    const match = String(last.innerHTML || '').match(/name="asset_ids"[^>]*value="([^"]*)"/);
    return {ids: match ? match[1] : null, html: last.innerHTML};
}

async function verifyReviewConsumerBridge(h) {
    assert.ok(typeof window.AssetReview === 'undefined');
    await import(pathToFileURL(path.join(h.tree, 'web/js/modules/asset-review.js')).href);
    assert.ok(window.AssetReview && typeof window.AssetReview.open === 'function');
    const stStruct = await h.importRel('registry-state-structure.js');
    try {
        stStruct.setRegistrySelectedIds(new Set(['asset-sel-2', 'asset-sel-1']));
        assert.deepEqual([...window.registrySelectedIds].sort(), ['asset-sel-1', 'asset-sel-2']);
        assert.equal(window.registrySelectedIds, h.main.registrySelectedIds);
        const trigger = h.document.createElement('button');
        trigger.setAttribute('data-review-share-selected', '');
        h.document.body.appendChild(trigger);
        await dispatchShareClick(h.document, trigger);
        const first = readShareAssetIds(findShareLayers(h.document));
        assert.ok(first, '选中集合非空时真实审阅模块应打开分享弹窗');
        assert.equal(first.ids, 'asset-sel-2,asset-sel-1', 'asset-review.js 必须经 window 桥拿到当前选中集合');
        assert.ok(first.html.includes('2 个资产'), '分享弹窗计数标签应反映桥中的 2 个资产');

        stStruct.setRegistrySelectedIds(new Set(['asset-sel-9']));
        assert.deepEqual([...window.registrySelectedIds].sort(), ['asset-sel-9'], '桥 getter 必须实时同步新选中集合');
        await dispatchShareClick(h.document, trigger);
        const second = readShareAssetIds(findShareLayers(h.document));
        assert.ok(second);
        assert.equal(second.ids, 'asset-sel-9', '变更选择后桥必须向消费者返回新集合而非初始快照');
        assert.ok(second.html.includes('1 个资产'));
    } finally {
        stStruct.setRegistrySelectedIds(new Set());
    }
}

test('AC1/AC2 壳入口行数、62 个深模块规模与无环静态导入图契约', () => {
    assertDeepModulesCompliant();
    assertShellStaticContract();
});

test('AC1 真实 ESM 主壳保持 752 项原导出且无内部测试钩子导出', async () => {
    const host = await openAssetModuleHost();
    try {
        const names = Object.keys(host.main).sort();
        assert.equal(names.length, 752);
        assert.deepEqual(names, EXPECTED_EXPORTS);
        for (const key of names) assert.ok(host.main[key] !== undefined, `导出不得为 undefined: ${key}`);
        assert.ok(names.every(key => !key.startsWith('__set_') && key !== 'REGISTRY_HOOKS'));
    } finally {
        host.dispose();
    }
});

test('AC1 15 域首卡闸门与 11 项 window 桥在真实 ESM 宿主中可运行且与 asset-review 兼容', async () => {
    const host = await openAssetModuleHost();
    try {
        assertWindowBridgeDescriptors();
        assert.equal(host.main.deferredDomainsGateOpen(), false, '初始延后域闸门应关闭');
        let settled = false;
        const queuedLoad = host.main.gwLoad('inbox').then(api => {
            settled = true;
            return api;
        });
        await Promise.resolve();
        assert.equal(settled, false, '闸门关闭期间 gwLoad 必须排队而非抢跑');
        host.main.openDeferredDomainGate();
        const loadedApi = await queuedLoad;
        const stMod = await host.importRel('state.js');
        assert.equal(host.main.deferredDomainsGateOpen(), true, 'openDeferredDomainGate 应打开放行闸门');
        assert.ok(loadedApi && stMod.GW_DEFERRED.inbox === loadedApi, '加载表必须经真实动态 import 装载延后域模块');

        await verifyReviewConsumerBridge(host);
    } finally {
        host.dispose();
    }
});
