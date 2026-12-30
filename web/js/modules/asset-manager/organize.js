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

import { activateAssetBoard, executeResourceFolderAction, invalidateResourceFolderAction, refreshCASReadState, renderScriptAssetsManager, resetBoardSelections } from './organize-folders.js';
import { addSelectedRegistryAssetsToGroup, copyDetailVideoFrameToClipboard, deleteSelectedAssets, downloadAssetItem, downloadRegistryPdf, downloadSelectedAssets, downloadSelectedRegistryArchive, linkSelectedRegistryAssets, pasteAssetClipboard, removeSelectedRegistryAssetsFromGroups, setAssetClipboard } from './organize-batch-ops.js';
import { applyAssetOrganizeDropHint, clearAssetOrganizeDropHint, closeAssetOrganizeDialog, closeCustomBoardFolderCreateModal, openAssetOrganizeCreateDialog, openAssetOrganizeDialog, openCustomBoardFolderCreateModal } from './organize-dialogs.js';
import { applyManagedSelection, assetOrganizeMoveFolder, assetOrganizePushUndo, assetOrganizeRefresh, beginAssetOrganizeRename, cancelAssetOrganizeRename, clearSearchSelection, commitAssetOrganizeRename, currentAssetItems, deleteRegistryPreset, dropAssetOrganize, loadCustomBoardFolderDirectories, revealRegistryAssetFile, showAssetOrganizeToast, submitCustomBoardFolderCreate, syncAssetSelectionDom } from './organize-folders-render.js';
import { assetOrganizeMoveAssets, deleteAssetItem, renameAssetItem, renderAssetManager, setMountedRootAssetsHidden } from './organize-folders-actions.js';
import { cancelAssetBoardMigration, notifyBoardMigrationSeqChanged, openLegacySourceRepair, retireLegacySource } from './organize-boards.js';
import { cancelBoardSourceEditor, closeBoardSourceModal, confirmBoardSource, openBoardSourceModal, renderBoardSourceModal, runAssetBoardOneTimeMigration } from './organize-boards-render.js';
import { currentPromptItems, deletePromptCategory, deletePromptItem, deletePromptLibrary, deleteSelectedPrompts, editPromptItem, renderPromptManager, savePromptCreate, savePromptEdit } from './organize-prompts.js';
import { currentWorkflowItems, deleteSelectedWorkflows, deleteWorkflowCategory, deleteWorkflowItem, exportWorkflowItems, renameWorkflowItem, renderCustomAssetLibrary, renderWorkflowManager, saveCollapsedLibraryFolders, saveHiddenLibraryFolders, syncWorkflowSelectionDom, togglePreviewDeleteCategory } from './organize-libraries.js';
import { deleteAssetCategory, deleteAssetLibrary } from './organize-libraries-render.js';
import { loadProjectBoard, renderProjectManager } from './organize-projects.js';
import { GW_DEFERRED } from './state.js';

// 域函数面注册：主文件 gwCall('organize', fn) 经由此对象分派。
GW_DEFERRED['organize'] = {
    activateAssetBoard,
    addSelectedRegistryAssetsToGroup,
    applyAssetOrganizeDropHint,
    applyManagedSelection,
    assetOrganizeMoveAssets,
    assetOrganizeMoveFolder,
    assetOrganizePushUndo,
    cancelAssetBoardMigration,
    executeResourceFolderAction,
    invalidateResourceFolderAction,
    setMountedRootAssetsHidden,
    assetOrganizeRefresh,
    beginAssetOrganizeRename,
    cancelAssetOrganizeRename,
    cancelBoardSourceEditor,
    clearAssetOrganizeDropHint,
    clearSearchSelection,
    closeAssetOrganizeDialog,
    closeBoardSourceModal,
    closeCustomBoardFolderCreateModal,
    commitAssetOrganizeRename,
    confirmBoardSource,
    copyDetailVideoFrameToClipboard,
    currentAssetItems,
    currentPromptItems,
    currentWorkflowItems,
    deleteAssetCategory,
    deleteAssetItem,
    deleteAssetLibrary,
    deletePromptCategory,
    deletePromptItem,
    deletePromptLibrary,
    deleteRegistryPreset,
    deleteSelectedAssets,
    deleteSelectedPrompts,
    deleteSelectedWorkflows,
    deleteWorkflowCategory,
    deleteWorkflowItem,
    downloadAssetItem,
    downloadRegistryPdf,
    downloadSelectedAssets,
    downloadSelectedRegistryArchive,
    dropAssetOrganize,
    editPromptItem,
    exportWorkflowItems,
    linkSelectedRegistryAssets,
    loadCustomBoardFolderDirectories,
    loadProjectBoard,
    notifyBoardMigrationSeqChanged,
    openAssetOrganizeCreateDialog,
    openAssetOrganizeDialog,
    openBoardSourceModal,
    openCustomBoardFolderCreateModal,
    openLegacySourceRepair,
    pasteAssetClipboard,
    refreshCASReadState,
    removeSelectedRegistryAssetsFromGroups,
    renameAssetItem,
    renameWorkflowItem,
    renderAssetManager,
    renderBoardSourceModal,
    renderCustomAssetLibrary,
    renderProjectManager,
    renderPromptManager,
    renderScriptAssetsManager,
    renderWorkflowManager,
    revealRegistryAssetFile,
    // 主文件 selectAssetTreeNode 在切看板 / 切回资产总览时要清空选中集。
    // 这个函数只在本域定义、此前既未导出也未登记域函数面，主文件裸调必 ReferenceError
    // （从剧本/LUT 等看板点挂载目录即触发）。登记后主文件按统一域网关派发。
    resetBoardSelections,
    retireLegacySource,
    runAssetBoardOneTimeMigration,
    saveCollapsedLibraryFolders,
    saveHiddenLibraryFolders,
    savePromptCreate,
    savePromptEdit,
    setAssetClipboard,
    showAssetOrganizeToast,
    submitCustomBoardFolderCreate,
    syncAssetSelectionDom,
    syncWorkflowSelectionDom,
    togglePreviewDeleteCategory,
};

export { assetDownloadName, copyDetailVideoFrameToClipboard, downloadRegistryPdf, downloadUrl, registryDownloadName, selectedAssetImageItems } from './organize-batch-ops.js';
export { closeBoardSourceModal, runAssetBoardOneTimeMigration } from './organize-boards-render.js';
export { cancelAssetBoardMigration } from './organize-boards.js';
export { closeBoardEditModal, closeCustomBoardFolderCreateModal, confirmPhysicalRootReuseModal, handleAssetOrganizeOverlayClick } from './organize-dialogs.js';
export { closeBoardCreatePathBrowser, formatModelCount, syncBoardCreateDraftFromDom, textVersionActionLabel } from './organize-folders-actions.js';
export { currentAssetItems } from './organize-folders-render.js';
export { activateAssetBoard, assetKindLabel, attachPathToAssetBoard } from './organize-folders.js';
export { closeCreateLibraryModal } from './organize-libraries-render.js';
export { beginDetailMediaLibraryDrag, currentWorkflowItems, customAssetLibraryAllItems, importDetailVideoBlobToLibrary, renderDetailFontLibrary, saveDetailImageEditorToLibrary, toggleDetailFontLibrary } from './organize-libraries.js';
export { currentPromptItems, detailViewerPromptText } from './organize-prompts.js';
