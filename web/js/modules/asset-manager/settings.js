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

import { addWorkspaceMapping, applyWorkspaceSnapshot, loadWorkspaceSnapshot, renderWorkspaceSettingsBody, selectWorkspaceTarget, switchWorkspace, validateServerResourceDirectory, verifyWorkspaceMapping } from './settings-roots.js';
import { applyAllowedRootSettingsData, pickClientDirectoryNative, pickServerDirectoryNative, registerAllowedRootPath, saveAssetAiSettings, saveAssetEdit, saveAssetInlineName, saveDetailTextVersionEdit, saveDirectoryPath, saveLocalLibrarySettings, saveRegistryViewSettings } from './settings-roots-render.js';
import { saveDetailTextEdit } from './preview-document.js';
import { applyStorageSettingsData, closeStorageSettings, loadServerDirectoryBrowser, openStorageSettings, renderGlobalDirectorySettings, renderServerDirectoryBrowserHost, renderStorageSettingsModal, syncStorageSettingsInputsToState } from './settings-directory-browser.js';
import { applyThumbnailCacheDirectoryField, applyThumbnailSettingsSnapshot, cancelJxlLosslessTranscode, cancelThumbnailCacheSwitch, commitThumbnailSettingsChange, confirmThumbnailCacheSwitch, loadJxlTranscodeScan, persistThumbnailStorageSettings, startJxlLosslessTranscode, updateThumbnailCacheExclusionHint } from './settings-thumbnails.js';
import { archiveProjectDirectoryTemplate, closeProjectDirectoryTemplateManagerSheet, openProjectDirectoryTemplateManagerSheet, renderProjectDirectoryTemplateManagerSheet, requestProjectDirectoryTemplatePendingAction, runProjectDirectoryTemplatePendingAction, saveProjectDirectoryTemplate, setProjectDirectoryTemplateDefault } from './settings-templates.js';
import { checkAssetAvatarStatus, ensureAssetRackDirectoryIndex, loadDirectoryScheduleSettings, registerAssetAvatar, renderDirectoryScanSettings, resetAssetRackDirectoryIndex, runAssetClassifySelected, runLocalUploadClassifySelected, setAssetAiAutoClassify, submitDirectoryScan } from './settings-index-jobs.js';
import { clearAssetRackFolder, createAssetRackFolder, loadAssetRackDiskFolders, loadAssetRackRegisteredFolders, selectAssetRackFolder, setAssetRackCollapsed, toggleAssetRackFolder, toggleAssetRackFoldersAll } from './settings-storage.js';
import { closeThumbnailGenerator, dismissThumbnailCacheBlock, generateAssetThumbnails, generateAssetThumbnailsInBackground, grantThumbnailCacheRootAndRetry, openThumbnailGenerator, renderThumbnailGeneratorModal } from './settings-thumbnails-render.js';
import { copyLocalUploadCaption, normalizeLocalCaptionSettings, openProjectProxySettings, runLocalUploadCaptionOne, runLocalUploadCaptionSelected, saveAssetProxySettings, saveDetailViewerName, saveLocalUploadCaption, saveRegistryPreset, writeLocalCaptionSettings } from './settings-preferences.js';
import { loadDirectoryConcurrencySettings, renderDirectoryScheduleSettings, renderIndexConcurrencySettings, saveDirectoryScheduleSettings, saveIndexConcurrencySettings, selectIndexConcurrencyMode } from './settings-index-jobs-render.js';
import { GW_DEFERRED } from './state.js';

// 域函数面注册：主文件 gwCall('settings', fn) 经由此对象分派。
GW_DEFERRED['settings'] = {
    addWorkspaceMapping,
    applyAllowedRootSettingsData,
    applyStorageSettingsData,
    applyWorkspaceSnapshot,
    applyThumbnailCacheDirectoryField,
    applyThumbnailSettingsSnapshot,
    archiveProjectDirectoryTemplate,
    cancelJxlLosslessTranscode,
    cancelThumbnailCacheSwitch,
    checkAssetAvatarStatus,
    clearAssetRackFolder,
    closeProjectDirectoryTemplateManagerSheet,
    closeStorageSettings,
    closeThumbnailGenerator,
    commitThumbnailSettingsChange,
    confirmThumbnailCacheSwitch,
    copyLocalUploadCaption,
    createAssetRackFolder,
    dismissThumbnailCacheBlock,
    ensureAssetRackDirectoryIndex,
    generateAssetThumbnails,
    generateAssetThumbnailsInBackground,
    grantThumbnailCacheRootAndRetry,
    loadAssetRackDiskFolders,
    loadAssetRackRegisteredFolders,
    loadDirectoryConcurrencySettings,
    loadDirectoryScheduleSettings,
    loadJxlTranscodeScan,
    loadServerDirectoryBrowser,
    loadWorkspaceSnapshot,
    normalizeLocalCaptionSettings,
    openProjectDirectoryTemplateManagerSheet,
    openProjectProxySettings,
    openStorageSettings,
    openThumbnailGenerator,
    persistThumbnailStorageSettings,
    pickClientDirectoryNative,
    pickServerDirectoryNative,
    validateServerResourceDirectory,
    registerAllowedRootPath,
    registerAssetAvatar,
    renderIndexConcurrencySettings,
    renderDirectoryScheduleSettings,
    renderDirectoryScanSettings,
    renderGlobalDirectorySettings,
    renderProjectDirectoryTemplateManagerSheet,
    renderServerDirectoryBrowserHost,
    renderWorkspaceSettingsBody,
    selectIndexConcurrencyMode,
    selectWorkspaceTarget,
    renderStorageSettingsModal,
    renderThumbnailGeneratorModal,
    requestProjectDirectoryTemplatePendingAction,
    resetAssetRackDirectoryIndex,
    runAssetClassifySelected,
    runLocalUploadCaptionOne,
    runLocalUploadCaptionSelected,
    runLocalUploadClassifySelected,
    runProjectDirectoryTemplatePendingAction,
    saveAssetAiSettings,
    saveAssetEdit,
    saveAssetInlineName,
    saveAssetProxySettings,
    saveDetailTextEdit,
    saveDetailTextVersionEdit,
    saveDetailViewerName,
    saveDirectoryPath,
    saveIndexConcurrencySettings,
    saveDirectoryScheduleSettings,
    saveLocalLibrarySettings,
    saveLocalUploadCaption,
    saveProjectDirectoryTemplate,
    saveRegistryPreset,
    saveRegistryViewSettings,
    selectAssetRackFolder,
    setAssetAiAutoClassify,
    setAssetRackCollapsed,
    setProjectDirectoryTemplateDefault,
    startJxlLosslessTranscode,
    submitDirectoryScan,
    switchWorkspace,
    syncStorageSettingsInputsToState,
    verifyWorkspaceMapping,
    toggleAssetRackFolder,
    toggleAssetRackFoldersAll,
    updateThumbnailCacheExclusionHint,
    writeLocalCaptionSettings,
};

export { applyStorageSettingsData, closeStorageSettings, renderServerDirectoryBrowser, renderStorageSettingsModal } from './settings-directory-browser.js';
export { loadDirectoryConcurrencySettings, renderIndexConcurrencySettings, saveIndexConcurrencySettings, selectIndexConcurrencyMode } from './settings-index-jobs-render.js';
export { ensureAssetRackDirectoryIndex, renderAvatarSection, renderClassificationChips, resetAssetRackDirectoryIndex } from './settings-index-jobs.js';
export { normalizeLocalCaptionSettings, renderLocalCaptionTools, saveDetailVideoBlobToPath, saveDetailViewerName, signalFlowAccentColor } from './settings-preferences.js';
export { applyAllowedRootSettingsData, detailWritableStorageRoots, saveDetailImageEditorAs, saveDetailImageEditorVersion, saveDetailTextVersionEdit, saveLocalLibrarySettings, saveRegistryCustomGroups, saveRegistryViewSettings } from './settings-roots-render.js';
export { saveDetailTextEdit } from './preview-document.js';
export { addWorkspaceMapping, applyWorkspaceSnapshot, assetPathWithinAllowedRoot, confirmRootAliasSuggestion, consumeAllowedRootRestoreCancelled, describeResourceFolderPathRejection, ensureCreateLibraryPathAllowedRoot, isAbsoluteDirectoryPath, loadWorkspaceSnapshot, renderWorkspaceSettingsBody, selectWorkspaceTarget, storageNewExtraId, switchWorkspace, validateServerResourceDirectory, verifyWorkspaceMapping } from './settings-roots.js';
export { clearAssetRackFolder, loadAssetRackDiskFolders, loadAssetRackRegisteredFolders, saveAssetRackExpandedFolders } from './settings-storage.js';
export { syncProjectDirectoryTemplateDraft } from './settings-templates.js';
export { closeThumbnailGenerator } from './settings-thumbnails-render.js';
export { refreshThumbnailCacheStats, thumbnailGeneratorAssetIds, updateThumbnailCacheExclusionHint } from './settings-thumbnails.js';
