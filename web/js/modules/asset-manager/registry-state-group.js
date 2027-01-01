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

import {readStoredBoolean, readStoredNumber} from './storage.js';
import {ASSET_DETAIL_FONT_LIST_COLLAPSED_KEY, ASSET_DETAIL_FONT_PANEL_KEY, ASSET_DETAIL_INSPECTOR_COLLAPSED_KEY, ASSET_DETAIL_MEDIA_LIBRARY_COLLAPSED_KEY, ASSET_DETAIL_MEDIA_LIBRARY_SIZE_KEY, ASSET_DETAIL_MEDIA_LIBRARY_WIDTH_KEY, ASSET_DETAIL_MEDIA_MINIMAP_VISIBLE_KEY, ASSET_LIBRARY_FOLDER_COLLAPSED_KEY, ASSET_LIBRARY_FOLDER_HIDDEN_KEY, ASSET_REGISTRY_CUSTOM_GROUPS_KEY, ASSET_REGISTRY_DETAIL_COLLAPSED_KEY, ASSET_REGISTRY_DETAIL_WIDTH_KEY, ASSET_REGISTRY_GROUP_COLLAPSE_KEY, ASSET_REGISTRY_VIEW_SETTINGS_KEY, CLIENT_JXL_SUPPORT_STORAGE_KEY} from './registry-constants.js';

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
function readDetailFontPanelPreference(){
    try {
        const value = localStorage.getItem(ASSET_DETAIL_FONT_PANEL_KEY) || '';
        return ['','zh','en','glyph'].includes(value) ? value : '';
    } catch(_) {
        return '';
    }
}
let assetTreeSelectedKey = '';
function setAssetTreeSelectedKey(v){ assetTreeSelectedKey = v; }
let registryProjectEntityFilter = null;
function setRegistryProjectEntityFilter(v){ registryProjectEntityFilter = v; }
let registryNavFolder = {rootId:'', path:''};
function setRegistryNavFolder(v){ registryNavFolder = v; }
let registryRegisteredFolders = [];
function setRegistryRegisteredFolders(v){ registryRegisteredFolders = v; }
let registryIndexedFolders = [];
function setRegistryIndexedFolders(v){ registryIndexedFolders = v; }
let registryRegisteredFoldersLoaded = false;
function setRegistryRegisteredFoldersLoaded(v){ registryRegisteredFoldersLoaded = v; }
let registryRackSnapshot = null;
function setRegistryRackSnapshot(v){ registryRackSnapshot = v; }
let registryAssets = [];
function setRegistryAssets(v){ registryAssets = v; }
let registryCoverflowCurrentAssetId = '';
function setRegistryCoverflowCurrentAssetId(v){ registryCoverflowCurrentAssetId = v; }
let registryCoverflowBoardId = '';
function setRegistryCoverflowBoardId(v){ registryCoverflowBoardId = v; }
let registryStatus = {ready:false, backend:'', jobs:[], overview:{}};
function setRegistryStatus(v){ registryStatus = v; }
let registryPresets = [];
function setRegistryPresets(v){ registryPresets = v; }
let registryTotal = null;
function setRegistryTotal(v){ registryTotal = v; }
let registryTotalKnown = false;
function setRegistryTotalKnown(v){ registryTotalKnown = v; }
let registryStatCategory = '';
function setRegistryStatCategory(v){ registryStatCategory = v; }
let registryKind = '';
function setRegistryKind(v){ registryKind = v; }
let registryRootId = '';
function setRegistryRootId(v){ registryRootId = v; }
let registryRecentDays = 0;
function setRegistryRecentDays(v){ registryRecentDays = v; }
let selectedRegistryAssetId = '';
function setSelectedRegistryAssetId(v){ selectedRegistryAssetId = v; }
let registryDetail = null;
function setRegistryDetail(v){ registryDetail = v; }
let registryDetailPanelCollapsed = readStoredBoolean(ASSET_REGISTRY_DETAIL_COLLAPSED_KEY, true);
function setRegistryDetailPanelCollapsed(v){ registryDetailPanelCollapsed = v; }
let registryDetailPanelWidth = Math.max(280,Math.min(720,readStoredNumber(ASSET_REGISTRY_DETAIL_WIDTH_KEY,360)));
export function setRegistryDetailPanelWidth(value) { registryDetailPanelWidth = value; return value; }
let registryManageMode = false;
function setRegistryManageMode(v){ registryManageMode = v; }
let registryBulkPanel = '';
function setRegistryBulkPanel(v){ registryBulkPanel = v; }
let registryCanvasTargets = [];
function setRegistryCanvasTargets(v){ registryCanvasTargets = v; }
let registryCanvasLoading = false;
function setRegistryCanvasLoading(v){ registryCanvasLoading = v; }
let registryTagEditorAssetId = '';
function setRegistryTagEditorAssetId(v){ registryTagEditorAssetId = v; }
let registryPageLoading = false;
function setRegistryPageLoading(v){ registryPageLoading = v; }
let registryRequestSeq = 0;
function setRegistryRequestSeq(v){ registryRequestSeq = v; }
let registryFocusIndex = -1;
function setRegistryFocusIndex(v){ registryFocusIndex = v; }
let registrySelectionAnchorId = '';
function setRegistrySelectionAnchorId(v){ registrySelectionAnchorId = v; }
let registryArchiveBusy = false;
function setRegistryArchiveBusy(v){ registryArchiveBusy = v; }
let registryPdfBusy = false;
function setRegistryPdfBusy(v){ registryPdfBusy = v; }
let registryRecycleBinState = {open:false, loading:false, restoringId:'', items:[], error:''};
function setRegistryRecycleBinState(v){ registryRecycleBinState = v; }
let registryProjectFilterId = '';
function setRegistryProjectFilterId(v){ registryProjectFilterId = v; }
let selectedProjectEntityId = '';
function setSelectedProjectEntityId(v){ selectedProjectEntityId = v; }
let activeAssetLibraryId = '';
function setActiveAssetLibraryId(v){ activeAssetLibraryId = v; }
let activeAssetCategoryId = '';
function setActiveAssetCategoryId(v){ activeAssetCategoryId = v; }
let activeAssetClassFilter = '';
function setActiveAssetClassFilter(v){ activeAssetClassFilter = v; }
let activeWorkflowLibraryId = '';
function setActiveWorkflowLibraryId(v){ activeWorkflowLibraryId = v; }
let activeWorkflowCategoryId = '';
function setActiveWorkflowCategoryId(v){ activeWorkflowCategoryId = v; }
let activePromptLibraryId = '';
function setActivePromptLibraryId(v){ activePromptLibraryId = v; }
let selectedAssetId = '';
function setSelectedAssetId(v){ selectedAssetId = v; }
let selectedWorkflowId = '';
function setSelectedWorkflowId(v){ selectedWorkflowId = v; }
let selectedPromptId = '';
function setSelectedPromptId(v){ selectedPromptId = v; }
let selectedAssetIds = new Set();
function setSelectedAssetIds(v){ selectedAssetIds = v; }
let selectedWorkflowIds = new Set();
function setSelectedWorkflowIds(v){ selectedWorkflowIds = v; }
let selectedPromptIds = new Set();
function setSelectedPromptIds(v){ selectedPromptIds = v; }
let pendingDeleteAssetId = '';
function setPendingDeleteAssetId(v){ pendingDeleteAssetId = v; }
let pendingDeletePromptId = '';
function setPendingDeletePromptId(v){ pendingDeletePromptId = v; }
let activeLocalFolderId = '';
function setActiveLocalFolderId(v){ activeLocalFolderId = v; }
let selectedLocalId = '';
function setSelectedLocalId(v){ selectedLocalId = v; }
let selectedLocalIds = new Set();
function setSelectedLocalIds(v){ selectedLocalIds = v; }
let activeLocalLibraryId = 'local';
function setActiveLocalLibraryId(v){ activeLocalLibraryId = v; }
let activeLocalUploadFolder = '';
function setActiveLocalUploadFolder(v){ activeLocalUploadFolder = v; }
let activeLocalUploadClassFilter = '';
function setActiveLocalUploadClassFilter(v){ activeLocalUploadClassFilter = v; }
let selectedLocalUploadId = '';
function setSelectedLocalUploadId(v){ selectedLocalUploadId = v; }
let detailMediaCanvasPanState = null;
function setDetailMediaCanvasPanState(v){ detailMediaCanvasPanState = v; }
let detailMediaCanvasSpacePending = false, detailMediaCanvasSpaceSurface = '', detailMediaCanvasSpaceTargetId = '', detailMediaCanvasSpaceActiveId = '', detailMediaCanvasSpaceMediaElement = null;
export function setDetailMediaCanvasSpacePending(value) { detailMediaCanvasSpacePending = value; return value; }
export function setDetailMediaCanvasSpaceSurface(value) { detailMediaCanvasSpaceSurface = value; return value; }
export function setDetailMediaCanvasSpaceTargetId(value) { detailMediaCanvasSpaceTargetId = value; return value; }
export function setDetailMediaCanvasSpaceActiveId(value) { detailMediaCanvasSpaceActiveId = value; return value; }
export function setDetailMediaCanvasSpaceMediaElement(value) { detailMediaCanvasSpaceMediaElement = value; return value; }
let detailMediaCanvasEditState = null;
function setDetailMediaCanvasEditState(v){ detailMediaCanvasEditState = v; }
let detailMediaCanvasAnnotationSnapshot = null;
function setDetailMediaCanvasAnnotationSnapshot(v){ detailMediaCanvasAnnotationSnapshot = v; }
let detailMediaCanvasColorSnapshot = null;
function setDetailMediaCanvasColorSnapshot(v){ detailMediaCanvasColorSnapshot = v; }
let detailMediaLibraryDragId = '';
function setDetailMediaLibraryDragId(v){ detailMediaLibraryDragId = v; }
let detailImageEditorState = null;
function setDetailImageEditorState(v){ detailImageEditorState = v; }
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
function setDetailViewerState(v){ detailViewerState = v; }
let detailViewerClickState = {source:'', id:'', at:0};
export function setDetailViewerClickState(value) { detailViewerClickState = value; return value; }
let detailViewerInspectorCollapsed = readStoredBoolean(ASSET_DETAIL_INSPECTOR_COLLAPSED_KEY, false);
function setDetailViewerInspectorCollapsed(v){ detailViewerInspectorCollapsed = Boolean(v); }
let detailViewerFontListCollapsed = readStoredBoolean(ASSET_DETAIL_FONT_LIST_COLLAPSED_KEY, false);
function setDetailViewerFontListCollapsed(v){ detailViewerFontListCollapsed = v; }
let detailMediaCanvasLibraryCollapsed = readStoredBoolean(ASSET_DETAIL_MEDIA_LIBRARY_COLLAPSED_KEY, false);
function setDetailMediaCanvasLibraryCollapsed(v){ detailMediaCanvasLibraryCollapsed = v; }
let detailMediaCanvasLibraryThumbSize = Math.max(96,Math.min(220,readStoredNumber(ASSET_DETAIL_MEDIA_LIBRARY_SIZE_KEY,156)));
function setDetailMediaCanvasLibraryThumbSize(v){ detailMediaCanvasLibraryThumbSize = v; }
let detailMediaCanvasLibraryWidth = Math.max(280,Math.min(720,readStoredNumber(ASSET_DETAIL_MEDIA_LIBRARY_WIDTH_KEY,420)));
export function setDetailMediaCanvasLibraryWidthValue(value) { detailMediaCanvasLibraryWidth = value; return value; }
let detailMediaCanvasMinimapVisible = readStoredBoolean(ASSET_DETAIL_MEDIA_MINIMAP_VISIBLE_KEY, true);
export function setDetailMediaCanvasMinimapVisible(value) { detailMediaCanvasMinimapVisible = value; return value; }
let detailViewerAudioFrame = 0;
function setDetailViewerAudioFrame(v){ detailViewerAudioFrame = v; }
let activeCanvasAssetCategory = 'smart';
function setActiveCanvasAssetCategory(v){ activeCanvasAssetCategory = v; }
let activeCanvasAssetCanvasId = '';
function setActiveCanvasAssetCanvasId(v){ activeCanvasAssetCanvasId = v; }
let selectedCanvasAssetId = '';
function setSelectedCanvasAssetId(v){ selectedCanvasAssetId = v; }
let selectedCanvasAssetIds = new Set();
function setSelectedCanvasAssetIds(v){ selectedCanvasAssetIds = v; }
let registryFullscreenViewerState = null;
function setRegistryFullscreenViewerState(v){ registryFullscreenViewerState = v; }
let governanceSelectedSuggestionId = '';
function setGovernanceSelectedSuggestionId(v){ governanceSelectedSuggestionId = v; }
let registryContentLabelEditorAssetId = '';
export function setRegistryContentLabelEditorAssetId(value) { registryContentLabelEditorAssetId = value; return value; }
let registryDiskFolderPermissionDenied = false;
function setRegistryDiskFolderPermissionDenied(v){ registryDiskFolderPermissionDenied = v; }
let registryDiskFolderPermissionNoticed = false;
function setRegistryDiskFolderPermissionNoticed(v){ registryDiskFolderPermissionNoticed = v; }
let detailMediaLutSplitDragEndedAt = 0;
function setDetailMediaLutSplitDragEndedAt(v){ detailMediaLutSplitDragEndedAt = v; }
let detailMediaCanvasCoverflowVisible = false;
export function setDetailMediaCanvasCoverflowVisibleValue(value) { detailMediaCanvasCoverflowVisible = value; return value; }
function readStoredClientJxlSupport(){
    try {
        const saved = typeof sessionStorage !== 'undefined' ? sessionStorage.getItem(CLIENT_JXL_SUPPORT_STORAGE_KEY) : null;
        if(saved === '1') return true;
        if(saved === '0') return false;
    } catch(_) {}
    return null;
}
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
let detailViewerFontExpandedPreference = readDetailFontPanelPreference();
function setDetailViewerFontExpandedPreference(v){ detailViewerFontExpandedPreference = v; }
let clientJxlSupport = readStoredClientJxlSupport();
export function setClientJxlSupport(value) { clientJxlSupport = value; return value; }

export { activeAssetCategoryId, activeAssetClassFilter, activeAssetLibraryId, activeCanvasAssetCanvasId };
export { activeCanvasAssetCategory, activeLocalFolderId, activeLocalLibraryId, activeLocalUploadClassFilter };
export { activeLocalUploadFolder, activePromptLibraryId, activeWorkflowCategoryId, activeWorkflowLibraryId };
export { assetTreeSelectedKey, clientJxlSupport, detailImageEditorState, detailMediaCanvasAnnotationSnapshot };
export { detailMediaCanvasColorSnapshot, detailMediaCanvasCoverflowVisible, detailMediaCanvasEditState };
export { detailMediaCanvasLibraryCollapsed, detailMediaCanvasLibraryThumbSize, detailMediaCanvasLibraryWidth };
export { detailMediaCanvasMinimapVisible, detailMediaCanvasPanState, detailMediaCanvasSpaceActiveId };
export { detailMediaCanvasSpaceMediaElement, detailMediaCanvasSpacePending, detailMediaCanvasSpaceSurface };
export { detailMediaCanvasSpaceTargetId, detailMediaLibraryDragId, detailMediaLutSplitDragEndedAt };
export { detailViewerAudioFrame, detailViewerFontExpandedPreference, detailViewerFontListCollapsed };
export { detailViewerInspectorCollapsed, detailViewerState, governanceSelectedSuggestionId, pendingDeleteAssetId };
export { pendingDeletePromptId, readCollapsedLibraryFolders, readHiddenLibraryFolders, readRegistryCustomGroups };
export { readRegistryGroupCollapseState, readRegistryViewSettings, registryArchiveBusy, registryAssets };
export { registryBulkPanel, registryCanvasLoading, registryCanvasTargets, registryContentLabelEditorAssetId };
export { registryCoverflowCurrentAssetId, registryDetail, registryDetailPanelCollapsed, registryDetailPanelWidth };
export { registryDiskFolderPermissionDenied, registryDiskFolderPermissionNoticed, registryFocusIndex };
export { registryFullscreenViewerState, registryIndexedFolders, registryKind, registryManageMode, registryNavFolder };
export { registryPageLoading, registryPdfBusy, registryPresets, registryProjectEntityFilter };
export { registryProjectFilterId, registryRackSnapshot, registryRecentDays, registryRecycleBinState };
export { registryRegisteredFolders, registryRegisteredFoldersLoaded, registryRequestSeq, registryRootId };
export { registrySelectionAnchorId, registryStatCategory, registryStatus, registryTagEditorAssetId, registryTotal };
export { registryTotalKnown, selectedAssetId, selectedAssetIds, selectedCanvasAssetId, selectedCanvasAssetIds };
export { selectedLocalId, selectedLocalIds, selectedLocalUploadId, selectedProjectEntityId, selectedPromptId };
export { selectedPromptIds, selectedRegistryAssetId, selectedWorkflowId, selectedWorkflowIds };
export { setActiveAssetCategoryId, setActiveAssetClassFilter, setActiveAssetLibraryId, setActiveCanvasAssetCanvasId };
export { setActiveCanvasAssetCategory, setActiveLocalFolderId, setActiveLocalLibraryId };
export { setActiveLocalUploadClassFilter, setActiveLocalUploadFolder, setActivePromptLibraryId };
export { setActiveWorkflowCategoryId, setActiveWorkflowLibraryId, setAssetTreeSelectedKey };
export { setDetailImageEditorState, setDetailMediaCanvasAnnotationSnapshot, setDetailMediaCanvasColorSnapshot };
export { setDetailMediaCanvasEditState, setDetailMediaCanvasLibraryCollapsed, setDetailMediaCanvasLibraryThumbSize };
export { setDetailMediaCanvasPanState, setDetailMediaLibraryDragId, setDetailMediaLutSplitDragEndedAt };
export { setDetailViewerAudioFrame, setDetailViewerFontExpandedPreference, setDetailViewerFontListCollapsed };
export { setDetailViewerInspectorCollapsed, setDetailViewerState, setGovernanceSelectedSuggestionId };
export { setPendingDeleteAssetId, setPendingDeletePromptId, setRegistryArchiveBusy, setRegistryAssets };
export { setRegistryBulkPanel, setRegistryCanvasLoading, setRegistryCanvasTargets, setRegistryCoverflowBoardId };
export { setRegistryCoverflowCurrentAssetId, setRegistryDetail, setRegistryDetailPanelCollapsed };
export { setRegistryDiskFolderPermissionDenied, setRegistryDiskFolderPermissionNoticed, setRegistryFocusIndex };
export { setRegistryFullscreenViewerState, setRegistryIndexedFolders, setRegistryKind, setRegistryManageMode };
export { setRegistryNavFolder, setRegistryPageLoading, setRegistryPdfBusy, setRegistryPresets };
export { setRegistryProjectEntityFilter, setRegistryProjectFilterId, setRegistryRackSnapshot, setRegistryRecentDays };
export { setRegistryRecycleBinState, setRegistryRegisteredFolders, setRegistryRegisteredFoldersLoaded };
export { setRegistryRequestSeq, setRegistryRootId, setRegistrySelectionAnchorId, setRegistryStatCategory };
export { setRegistryStatus, setRegistryTagEditorAssetId, setRegistryTotal, setRegistryTotalKnown };
export { setSelectedAssetId, setSelectedAssetIds, setSelectedCanvasAssetId, setSelectedCanvasAssetIds };
export { setSelectedLocalId, setSelectedLocalIds, setSelectedLocalUploadId, setSelectedProjectEntityId };
export { setSelectedPromptId, setSelectedPromptIds, setSelectedRegistryAssetId, setSelectedWorkflowId };
export { setSelectedWorkflowIds };
