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

import assert from 'node:assert/strict';
import {
  cpSync,
  existsSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { after, test } from 'node:test';
import { fileURLToPath, pathToFileURL } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(HERE, '../..');
const AM_DIR = path.join(ROOT, 'web/js/modules/asset-manager');
const MAIN_PATH = path.join(ROOT, 'web/js/modules/asset-manager.js');

const EXPECTED_EXPORTS = {
  'preview':
  [
    'applyDetailImageEditorZoom', 'detailCurrentImageVersion', 'detailFileInfoParams', 'detailImageEditorBlob',
    'detailImageEditorGroup', 'detailImageEditorSerialized', 'detailImageEditorTextBounds', 'detailImageEditorWorldPixels',
    'detailImageVersionActions', 'detailImageVersionLabel', 'detailImageVersionPreviewUrl', 'detailImageVersionSwitchStatus',
    'detailItemStorageLocation', 'detailJoinStoragePath', 'detailTextVersionParams', 'detailViewerFileKey',
    'detailViewerFontItems', 'detailViewerItems', 'detailViewerMetaRows', 'detailViewerSyncSelection',
    'detailViewerTextKey', 'detailViewerTypeLabel', 'fitDetailFontLineWidth', 'formatDetailVideoTime',
    'hydrateDetailRegistryAsset', 'hydrateVideoDescriptions', 'hydrateVideoStoryboardImages', 'isDetailImageVersionSwitchable',
    'loadDetailTextVersions', 'loadDetailViewerFileInfo', 'markAssetFloatingSurface', 'mergeDetailExportedRegistryAsset',
    'navigateDetailPreview', 'openDetailImageEditor', 'positionDetailImageEditorEraserCursor', 'positionDetailMediaVideoDock',
    'previewCacheStats', 'renderAssetDetail', 'renderDetailImageEditor', 'renderDetailMediaVideoControls',
    'renderDetailModelInspector', 'renderDetailViewer', 'renderDetailViewerInspectorContent', 'renderMediaNodeParametricSvg',
    'renderPreviewCacheDeletePanel', 'renderRegistryDetailPanel', 'renderRegistryDetailResizer', 'scheduleDetailMediaVideoDockPosition',
    'showDetailPreview', 'switchDetailImageEditorAsset', 'syncDetailMediaMetadataToInspector', 'toggleDetailInspector',
    'toggleRegistryDetailPanel', 'updateDetailViewerPath',
  ],
  'settings':
  [
    'addWorkspaceMapping', 'applyAllowedRootSettingsData', 'applyStorageSettingsData', 'applyWorkspaceSnapshot',
    'assetPathWithinAllowedRoot', 'clearAssetRackFolder', 'closeStorageSettings', 'closeThumbnailGenerator',
    'confirmRootAliasSuggestion', 'consumeAllowedRootRestoreCancelled', 'describeResourceFolderPathRejection', 'detailWritableStorageRoots',
    'ensureAssetRackDirectoryIndex', 'ensureCreateLibraryPathAllowedRoot', 'isAbsoluteDirectoryPath', 'loadAssetRackDiskFolders',
    'loadAssetRackRegisteredFolders', 'loadDirectoryConcurrencySettings', 'loadWorkspaceSnapshot', 'normalizeLocalCaptionSettings',
    'refreshThumbnailCacheStats', 'renderAvatarSection', 'renderClassificationChips', 'renderIndexConcurrencySettings',
    'renderLocalCaptionTools', 'renderServerDirectoryBrowser', 'renderStorageSettingsModal', 'renderWorkspaceSettingsBody',
    'resetAssetRackDirectoryIndex', 'saveAssetRackExpandedFolders', 'saveDetailImageEditorAs', 'saveDetailImageEditorVersion',
    'saveDetailTextEdit', 'saveDetailTextVersionEdit', 'saveDetailVideoBlobToPath', 'saveDetailViewerName',
    'saveIndexConcurrencySettings', 'saveLocalLibrarySettings', 'saveRegistryCustomGroups', 'saveRegistryViewSettings',
    'selectIndexConcurrencyMode', 'selectWorkspaceTarget', 'signalFlowAccentColor', 'storageNewExtraId',
    'switchWorkspace', 'syncProjectDirectoryTemplateDraft', 'thumbnailGeneratorAssetIds', 'updateThumbnailCacheExclusionHint',
    'validateServerResourceDirectory', 'verifyWorkspaceMapping',
  ],
  'organize':
  [
    'activateAssetBoard', 'assetDownloadName', 'assetKindLabel', 'attachPathToAssetBoard',
    'beginDetailMediaLibraryDrag', 'cancelAssetBoardMigration', 'closeBoardCreatePathBrowser', 'closeBoardEditModal',
    'closeBoardSourceModal', 'closeCreateLibraryModal', 'closeCustomBoardFolderCreateModal', 'confirmPhysicalRootReuseModal',
    'copyDetailVideoFrameToClipboard', 'currentAssetItems', 'currentPromptItems', 'currentWorkflowItems',
    'customAssetLibraryAllItems', 'detailViewerPromptText', 'downloadRegistryPdf', 'downloadUrl',
    'formatModelCount', 'handleAssetOrganizeOverlayClick', 'importDetailVideoBlobToLibrary', 'registryDownloadName',
    'renderDetailFontLibrary', 'runAssetBoardOneTimeMigration', 'saveDetailImageEditorToLibrary', 'selectedAssetImageItems',
    'syncBoardCreateDraftFromDom', 'textVersionActionLabel', 'toggleDetailFontLibrary',
  ],
  'media-canvas':
  [
    'activateDetailMediaCanvasItem', 'addDetailMediaCanvasLibraryItem', 'addSelectedAssetsToDetailMediaCanvas', 'adjustDetailMediaCanvasZoom',
    'applyDetailMediaCanvasAnnotationColor', 'applyDetailMediaCanvasTransform', 'applyDetailMediaSelectValue', 'beginDetailMediaCanvasAnnotationEdit',
    'beginDetailReferenceTitleEdit', 'cancelDetailMediaProgressiveUpgrades', 'cancelDetailReferenceTitleEdit', 'captureDetailMediaCanvasNaturalSize',
    'closeDetailMediaCanvasContextMenu', 'closeDetailMediaSelectMenus', 'commitDetailReferenceTitleEdit', 'customBoardReferenceCanvases',
    'deleteDetailMediaCanvasSelection', 'detailMediaCanvasInitialLibraryScope', 'detailMediaCanvasLibraryItems', 'detailMediaCanvasSingleSelectedImageItem',
    'detailReferenceCurrentRootId', 'ensureDetailReferenceAssetIds', 'finishDetailMediaCanvasAnnotationEdit', 'fitDetailMediaCanvas',
    'fitDetailMediaCanvasAnnotationToText', 'handleCoverflowAddToReferenceCanvas', 'handleCoverflowChange', 'handleDetailMediaCanvasContextAction',
    'hydrateDetailMediaCanvasProgressive', 'initialDetailMediaCanvasDrawings', 'initialDetailMediaCanvasGroups', 'initialDetailMediaCanvasItems',
    'initialDetailMediaCanvasLayout', 'loadDetailMediaCanvasLibraryRoot', 'mergeResolvedReferenceAsset', 'observeDetailMediaCanvasViewport',
    'openReferenceCanvasDetail', 'pushDetailMediaCanvasHistory', 'refreshDetailMediaCanvasLibraryGrid', 'refreshDetailMediaCanvasSidebarDetail',
    'renderDetailMediaCanvas', 'renderDetailMediaCanvasLibrary', 'renderDetailMediaCanvasNode', 'renderDetailMediaCanvasToolbar',
    'saveDetailReferenceCanvas', 'selectDetailMediaCanvasItem', 'selectDetailMediaCanvasLibraryItem', 'setDetailMediaCanvasMinimapVisible',
    'setDetailMediaCanvasSidebarView', 'syncDetailMediaCanvasActiveDom', 'toggleDetailMediaCanvasLibrary', 'toggleDetailMediaSelectMenu',
  ],
};

const EXPECTED_DEFERRED = {
  'preview':
  [
    'addDetailImageEditorText', 'applyDetailImageEditorCrop', 'applyLightboxTransform', 'cancelDetailImageVersionSwitch',
    'cancelDetailTextEdit', 'cancelDetailTextVersionEdit', 'cancelPreviewAllConfirm', 'cancelPreviewCacheDelete',
    'clearDetailViewerFontFace', 'closeDetailVideoStoryboard', 'closeRegistryAssetFullscreenViewer', 'confirmPreviewCacheDelete',
    'controlPreviewAllJob', 'deleteBoardVideoStoryboards', 'deleteDetailImageEditorLayers', 'enterCurrentDetailEditableContent',
    'enterDetailVideoFullscreen', 'exitDetailTextEditFromBackquote', 'exportDetailVideoFrame', 'generateBoardVideoStoryboards',
    'groupDetailImageEditorLayers', 'handleDetailVideoControl', 'hydrateVideoStoryboardImages', 'markAssetFloatingSurface',
    'navigateDetailPreview', 'newDetailImageEditorBrushLayer', 'openAssetItem', 'openDetailImageEditor',
    'openEpisodePipelineFromAsset', 'openPreviewCacheDeletePanel', 'openRegistryAsset', 'openRegistryAssetFullscreenViewer',
    'openRegistryAssetInBoard', 'openRegistryRelatedAsset', 'positionDetailMediaVideoDock', 'refreshDetailImageVersionsPanelDom',
    'refreshRegistryAssetAfterImageVersion', 'refreshRegistryDetailPanelDom', 'removeRegistryAssetRelation', 'renderComfyAssetActions',
    'renderDetailImageEditor', 'renderDetailViewer', 'requestCloseDetailImageEditor', 'requestPreviewAllConfirm',
    'selectDetailImageVersion', 'selectDetailImageVersionFromSwitcher', 'setDetailImageEditorTool', 'setDetailVideoRate',
    'showDetailPreview', 'startAssetHoverPreview', 'startPreviewAllCache', 'stepDetailVideoFrame',
    'stopAssetHoverPreview', 'syncDetailVideoControls', 'syncRegistryDetailGridWidth', 'toggleDetailPreviewPlayback',
    'toggleDetailVideoFullscreen', 'toggleRegistryDetailPanel', 'ungroupDetailImageEditorLayers',
  ],
  'settings':
  [
    'addWorkspaceMapping', 'applyAllowedRootSettingsData', 'applyStorageSettingsData', 'applyThumbnailCacheDirectoryField',
    'applyThumbnailSettingsSnapshot', 'applyWorkspaceSnapshot', 'archiveProjectDirectoryTemplate', 'cancelJxlLosslessTranscode',
    'cancelThumbnailCacheSwitch', 'checkAssetAvatarStatus', 'clearAssetRackFolder', 'closeProjectDirectoryTemplateManagerSheet',
    'closeStorageSettings', 'closeThumbnailGenerator', 'commitThumbnailSettingsChange', 'confirmThumbnailCacheSwitch',
    'copyLocalUploadCaption', 'createAssetRackFolder', 'dismissThumbnailCacheBlock', 'ensureAssetRackDirectoryIndex',
    'generateAssetThumbnails', 'generateAssetThumbnailsInBackground', 'grantThumbnailCacheRootAndRetry', 'loadAssetRackDiskFolders',
    'loadAssetRackRegisteredFolders', 'loadDirectoryConcurrencySettings', 'loadDirectoryScheduleSettings', 'loadJxlTranscodeScan',
    'loadServerDirectoryBrowser', 'loadWorkspaceSnapshot', 'normalizeLocalCaptionSettings', 'openProjectDirectoryTemplateManagerSheet',
    'openProjectProxySettings', 'openStorageSettings', 'openThumbnailGenerator', 'persistThumbnailStorageSettings',
    'pickClientDirectoryNative', 'pickServerDirectoryNative', 'registerAllowedRootPath', 'registerAssetAvatar',
    'renderDirectoryScanSettings', 'renderDirectoryScheduleSettings', 'renderGlobalDirectorySettings', 'renderIndexConcurrencySettings',
    'renderProjectDirectoryTemplateManagerSheet', 'renderServerDirectoryBrowserHost', 'renderStorageSettingsModal', 'renderThumbnailGeneratorModal',
    'renderWorkspaceSettingsBody', 'requestProjectDirectoryTemplatePendingAction', 'resetAssetRackDirectoryIndex', 'runAssetClassifySelected',
    'runLocalUploadCaptionOne', 'runLocalUploadCaptionSelected', 'runLocalUploadClassifySelected', 'runProjectDirectoryTemplatePendingAction',
    'saveAssetAiSettings', 'saveAssetEdit', 'saveAssetInlineName', 'saveAssetProxySettings',
    'saveDetailTextEdit', 'saveDetailTextVersionEdit', 'saveDetailViewerName', 'saveDirectoryPath',
    'saveDirectoryScheduleSettings', 'saveIndexConcurrencySettings', 'saveLocalLibrarySettings', 'saveLocalUploadCaption',
    'saveProjectDirectoryTemplate', 'saveRegistryPreset', 'saveRegistryViewSettings', 'selectAssetRackFolder',
    'selectIndexConcurrencyMode', 'selectWorkspaceTarget', 'setAssetAiAutoClassify', 'setAssetRackCollapsed',
    'setProjectDirectoryTemplateDefault', 'startJxlLosslessTranscode', 'submitDirectoryScan', 'switchWorkspace',
    'syncStorageSettingsInputsToState', 'toggleAssetRackFolder', 'toggleAssetRackFoldersAll', 'updateThumbnailCacheExclusionHint',
    'validateServerResourceDirectory', 'verifyWorkspaceMapping', 'writeLocalCaptionSettings',
  ],
  'organize':
  [
    'activateAssetBoard', 'addSelectedRegistryAssetsToGroup', 'applyAssetOrganizeDropHint', 'applyManagedSelection',
    'assetOrganizeMoveAssets', 'assetOrganizeMoveFolder', 'assetOrganizePushUndo', 'assetOrganizeRefresh',
    'beginAssetOrganizeRename', 'cancelAssetBoardMigration', 'cancelAssetOrganizeRename', 'cancelBoardSourceEditor',
    'clearAssetOrganizeDropHint', 'clearSearchSelection', 'closeAssetOrganizeDialog', 'closeBoardSourceModal',
    'closeCustomBoardFolderCreateModal', 'commitAssetOrganizeRename', 'confirmBoardSource', 'copyDetailVideoFrameToClipboard',
    'currentAssetItems', 'currentPromptItems', 'currentWorkflowItems', 'deleteAssetCategory',
    'deleteAssetItem', 'deleteAssetLibrary', 'deletePromptCategory', 'deletePromptItem',
    'deletePromptLibrary', 'deleteRegistryPreset', 'deleteSelectedAssets', 'deleteSelectedPrompts',
    'deleteSelectedWorkflows', 'deleteWorkflowCategory', 'deleteWorkflowItem', 'downloadAssetItem',
    'downloadRegistryPdf', 'downloadSelectedAssets', 'downloadSelectedRegistryArchive', 'dropAssetOrganize',
    'editPromptItem', 'executeResourceFolderAction', 'exportWorkflowItems', 'invalidateResourceFolderAction',
    'linkSelectedRegistryAssets', 'loadCustomBoardFolderDirectories', 'loadProjectBoard', 'notifyBoardMigrationSeqChanged',
    'openAssetOrganizeCreateDialog', 'openAssetOrganizeDialog', 'openBoardSourceModal', 'openCustomBoardFolderCreateModal',
    'openLegacySourceRepair', 'pasteAssetClipboard', 'refreshCASReadState', 'removeSelectedRegistryAssetsFromGroups',
    'renameAssetItem', 'renameWorkflowItem', 'renderAssetManager', 'renderBoardSourceModal',
    'renderCustomAssetLibrary', 'renderProjectManager', 'renderPromptManager', 'renderScriptAssetsManager',
    'renderWorkflowManager', 'resetBoardSelections', 'retireLegacySource', 'revealRegistryAssetFile',
    'runAssetBoardOneTimeMigration', 'saveCollapsedLibraryFolders', 'saveHiddenLibraryFolders', 'savePromptCreate',
    'savePromptEdit', 'setAssetClipboard', 'setMountedRootAssetsHidden', 'showAssetOrganizeToast',
    'submitCustomBoardFolderCreate', 'syncAssetSelectionDom', 'syncWorkflowSelectionDom', 'togglePreviewDeleteCategory',
  ],
  'media-canvas':
  [
    'activateDetailMediaCanvasItem', 'buildDetailMediaProgressiveMarkup', 'cancelDetailMediaProgressiveUpgrades', 'captureDetailMediaCanvasNaturalSize',
    'closeDetailMediaCanvasContextMenu', 'copyDetailMediaCanvasSelectionToClipboard', 'cycleDetailMediaCanvasItem', 'deleteDetailMediaCanvasSelection',
    'groupDetailMediaCanvasSelection', 'handleCoverflowAddToReferenceCanvas', 'handleCoverflowChange', 'hydrateDetailMediaCanvasProgressive',
    'refreshDetailMediaCanvasSidebarDetail', 'selectDetailMediaCanvasLibraryItem', 'setDetailMediaCanvasLibraryWidth', 'setDetailMediaCanvasSelection',
    'syncDetailMediaCanvasSelectionDom', 'undoDetailMediaCanvas', 'ungroupDetailMediaCanvasSelection',
  ],
};

const SPLIT_DOMAINS = [
  {
    domain: 'preview',
    facade: 'preview.js',
    requiredSubmodules: [
      'preview-image.js',
      'preview-video.js',
      'preview-inspector.js',
      'preview-document.js',
      'preview-lightbox.js',
    ],
  },
  {
    domain: 'settings',
    facade: 'settings.js',
    requiredSubmodules: [
      'settings-roots.js',
      'settings-index-jobs.js',
      'settings-thumbnails.js',
      'settings-preferences.js',
    ],
  },
  {
    domain: 'organize',
    facade: 'organize.js',
    requiredSubmodules: [
      'organize-folders.js',
      'organize-batch-ops.js',
      'organize-dialogs.js',
    ],
  },
  {
    domain: 'media-canvas',
    facade: 'media-canvas.js',
    requiredSubmodules: [
      'media-canvas-viewport.js',
      'media-canvas-annotations.js',
      'media-canvas-timeline.js',
    ],
  },
];

const TEMP_TREES = [];
let uninstallDom = null;

function stubEl() {
  return {
    nodeType: 1,
    tagName: 'DIV',
    style: { setProperty() {}, removeProperty() {}, getPropertyValue() { return ''; } },
    dataset: {},
    children: [],
    childNodes: [],
    attributes: new Map(),
    innerHTML: '',
    textContent: '',
    value: '',
    checked: false,
    hidden: false,
    disabled: false,
    scrollTop: 0,
    scrollLeft: 0,
    clientWidth: 1200,
    clientHeight: 800,
    offsetWidth: 1200,
    offsetHeight: 800,
    classList: { add() {}, remove() {}, toggle() {}, contains() { return false; } },
    addEventListener() {},
    removeEventListener() {},
    appendChild(child) { this.children.push(child); return child; },
    insertBefore(child) { this.children.push(child); return child; },
    removeChild() {},
    remove() {},
    append() {},
    prepend() {},
    replaceWith() {},
    querySelector() { return stubEl(); },
    querySelectorAll() { return []; },
    getAttribute(k) { return this.attributes.has(k) ? this.attributes.get(k) : null; },
    setAttribute(k, v) { this.attributes.set(k, String(v)); },
    removeAttribute(k) { this.attributes.delete(k); },
    hasAttribute(k) { return this.attributes.has(k); },
    closest() { return null; },
    contains() { return false; },
    matches() { return false; },
    focus() {},
    blur() {},
    click() {},
    select() {},
    insertAdjacentHTML() {},
    scrollIntoView() {},
    getBoundingClientRect() {
      return { top: 0, left: 0, right: 1200, bottom: 800, width: 1200, height: 800, x: 0, y: 0 };
    },
    animate() { return { finished: Promise.resolve(), cancel() {} }; },
    cloneNode() { return stubEl(); },
    getContext() { return null; },
    toDataURL() { return 'data:,'; },
  };
}

function installMinimalDom() {
  const saved = new Map();
  const put = (key, value) => {
    saved.set(key, Object.getOwnPropertyDescriptor(globalThis, key));
    Object.defineProperty(globalThis, key, { configurable: true, writable: true, value });
  };
  const storage = {
    getItem() { return null; },
    setItem() {},
    removeItem() {},
    clear() {},
    key() { return null; },
    length: 0,
  };
  const doc = {
    readyState: 'complete',
    documentElement: stubEl(),
    head: stubEl(),
    body: stubEl(),
    getElementById() { return stubEl(); },
    querySelector() { return stubEl(); },
    querySelectorAll() { return []; },
    createElement() { return stubEl(); },
    createDocumentFragment() { return stubEl(); },
    createTextNode() { return stubEl(); },
    addEventListener() {},
    removeEventListener() {},
    dispatchEvent() { return true; },
    contains() { return false; },
    cookie: '',
    visibilityState: 'visible',
    hidden: false,
    activeElement: null,
    fonts: { ready: Promise.resolve(), addEventListener() {} },
    adoptedStyleSheets: [],
  };
  put('document', doc);
  put('localStorage', storage);
  put('sessionStorage', storage);
  put('location', {
    search: '',
    href: 'http://127.0.0.1:2097/static/embeds/asset-manager.html',
    pathname: '/static/embeds/asset-manager.html',
    origin: 'http://127.0.0.1:2097',
    hash: '',
    host: '127.0.0.1:2097',
    protocol: 'http:',
    assign() {},
    replace() {},
    reload() {},
  });
  put('matchMedia', () => ({ matches: false, addEventListener() {}, removeEventListener() {} }));
  put('requestAnimationFrame', (cb) => setTimeout(() => cb(Date.now()), 0));
  put('cancelAnimationFrame', (id) => clearTimeout(id));
  put('requestIdleCallback', (cb) => setTimeout(() => cb({ didTimeout: false, timeRemaining: () => 0 }), 0));
  put('cancelIdleCallback', (id) => clearTimeout(id));
  put('navigator', { userAgent: 'node', clipboard: { writeText: async () => {}, readText: async () => '' } });
  put('window', globalThis);
  put('parent', globalThis);
  put('top', globalThis);
  put('self', globalThis);
  put('addEventListener', () => {});
  put('removeEventListener', () => {});
  put('dispatchEvent', () => true);
  put('isSecureContext', false);
  put('getComputedStyle', () => ({ getPropertyValue() { return ''; } }));
  put('IntersectionObserver', class { observe() {} unobserve() {} disconnect() {} });
  put('ResizeObserver', class { observe() {} unobserve() {} disconnect() {} });
  put('MutationObserver', class { observe() {} disconnect() {} takeRecords() { return []; } });
  put('Event', class { constructor(type, init) { this.type = type; Object.assign(this, init); } });
  put('CustomEvent', class { constructor(type, init) { this.type = type; Object.assign(this, init); } });
  put('DOMParser', class { parseFromString() { return doc; } });
  return () => {
    for (const [key, desc] of saved) {
      if (desc) Object.defineProperty(globalThis, key, desc);
      else delete globalThis[key];
    }
  };
}

function makeTempEsmTree() {
  const root = realpathSync(mkdtempSync(path.join(os.tmpdir(), 'gw-am-split-')));
  cpSync(path.join(ROOT, 'web', 'js'), path.join(root, 'web', 'js'), { recursive: true });
  writeFileSync(path.join(root, 'package.json'), '{"type": "module"}\n', 'utf8');
  TEMP_TREES.push(root);
  return root;
}

after(() => {
  for (const dir of TEMP_TREES.splice(0)) {
    try { rmSync(dir, { recursive: true, force: true }); } catch (_) {}
  }
  if (uninstallDom) {
    uninstallDom();
    uninstallDom = null;
  }
});

test('四大延后域门面与子模块行数达标且零工单日记注释', () => {
  const allFiles = readdirSync(AM_DIR).filter((name) => name.endsWith('.js')).sort();
  const ticketCommentRe = /\/\/[^\n]*\b(?:QIN|ISSUE|PR)-\d+\b/i;

  for (const spec of SPLIT_DOMAINS) {
    const facadePath = path.join(AM_DIR, spec.facade);
    assert.ok(existsSync(facadePath), `缺少域门面: ${spec.facade}`);
    const facadeText = readFileSync(facadePath, 'utf8');
    const facadeLines = facadeText.split(/\r?\n/).length;
    assert.ok(facadeLines <= 200, `${spec.facade} 行数超限: ${facadeLines} > 200`);
    assert.doesNotMatch(facadeText, ticketCommentRe, `${spec.facade} 不得残留工单日记注释`);
    assert.doesNotMatch(facadeText, /^export\s+\*\s+from\s+/m, `${spec.facade} 不得使用通配符 export *`);

    const prefix = `${spec.domain}-`;
    const submodules = allFiles.filter((name) => name.startsWith(prefix));
    assert.ok(submodules.length >= spec.requiredSubmodules.length, `${spec.domain} 拆分子模块数量不足`);

    for (const reqSub of spec.requiredSubmodules) {
      assert.ok(submodules.includes(reqSub), `${spec.domain} 缺少必需子模块: ${reqSub}`);
    }

    for (const sub of submodules) {
      const subText = readFileSync(path.join(AM_DIR, sub), 'utf8');
      const subLines = subText.split(/\r?\n/).length;
      assert.ok(subLines <= 600, `${sub} 行数超限: ${subLines} > 600`);
      assert.doesNotMatch(subText, ticketCommentRe, `${sub} 不得残留工单日记注释`);
    }
  }
});

test('真实 ESM 加载四大拆分域：完整导出面、全量 GW_DEFERRED 键集与真实行为断言', async () => {
  if (!uninstallDom) uninstallDom = installMinimalDom();
  const root = makeTempEsmTree();
  const amRoot = path.join(root, 'web', 'js', 'modules', 'asset-manager');
  const stateMod = await import(pathToFileURL(path.join(amRoot, 'state.js')).href);
  const mainMod = await import(pathToFileURL(path.join(root, 'web', 'js', 'modules', 'asset-manager.js')).href);
  const { GW_DEFERRED } = stateMod;
  const { registrySelectedIds } = mainMod;

  const loadedNamespaces = new Map();
  for (const spec of SPLIT_DOMAINS) {
    const ns = await import(pathToFileURL(path.join(amRoot, spec.facade)).href);
    loadedNamespaces.set(spec.domain, ns);

    assert.deepEqual(
      Object.keys(ns).sort(),
      EXPECTED_EXPORTS[spec.domain],
      `${spec.facade} 命名导出集合与拆分前基线不一致`,
    );

    const registered = GW_DEFERRED[spec.domain];
    assert.ok(registered && typeof registered === 'object', `GW_DEFERRED['${spec.domain}'] 未在真实加载后注册`);
    assert.deepEqual(
      Object.keys(registered).sort(),
      EXPECTED_DEFERRED[spec.domain],
      `GW_DEFERRED['${spec.domain}'] 注册键集与拆分前基线不一致`,
    );
    for (const key of EXPECTED_DEFERRED[spec.domain]) {
      assert.equal(typeof registered[key], 'function', `GW_DEFERRED['${spec.domain}'].${key} 不是可执行函数`);
    }

    for (const reqSub of spec.requiredSubmodules) {
      const subNs = await import(pathToFileURL(path.join(amRoot, reqSub)).href);
      const wired = Object.entries(subNs).some(
        ([name, val]) => ns[name] === val || registered[name] === val,
      );
      assert.ok(wired, `${spec.facade} 未真实接入子模块 ${reqSub} 的任何导出或注册函数`);
    }
  }

  const mainSource = readFileSync(MAIN_PATH, 'utf8');
  const domainNames = new Set(SPLIT_DOMAINS.map((item) => item.domain));
  const missingCalls = [];
  for (const match of mainSource.matchAll(/gwCall\(\s*['"]([^'"]+)['"]\s*,\s*['"]([^'"]+)['"]/g)) {
    const [, domain, fnName] = match;
    if (!domainNames.has(domain)) continue;
    if (typeof GW_DEFERRED[domain]?.[fnName] !== 'function') {
      missingCalls.push(`${domain}.${fnName}`);
    }
  }
  assert.deepEqual(missingCalls, [], `主文件调用了未注册的延后域函数: ${missingCalls.join(', ')}`);

  // 真实行为断言：四域核心入口（返回契约 + DOM 属性 / 状态变更 + 取消副作用清理）。
  const settingsNs = loadedNamespaces.get('settings');
  assert.equal(settingsNs.isAbsoluteDirectoryPath('D:/Media/Library'), true);
  assert.equal(settingsNs.isAbsoluteDirectoryPath('relative/path'), false);
  assert.equal(
    settingsNs.describeResourceFolderPathRejection('C:\\'),
    '盘符根目录不可添加为资源文件夹',
  );
  assert.equal(settingsNs.describeResourceFolderPathRejection('D:/Projects/Film'), '');
  mainMod.storageSettingsState.dirs = {};
  settingsNs.applyStorageSettingsData({ dirs: { cache: '/tmp/cache-r3-probe' }, revision: 77 });
  assert.equal(mainMod.storageSettingsState.dirs.cache, '/tmp/cache-r3-probe', 'applyStorageSettingsData 应写入存储目录状态');
  assert.equal(mainMod.storageSettingsState.revision, 77);

  const organizeNs = loadedNamespaces.get('organize');
  assert.equal(organizeNs.assetKindLabel({ media_kind: 'video', name: 'clip.mp4' }), '视频');
  assert.equal(organizeNs.assetDownloadName({ name: 'hero shot.png' }), 'hero shot.png');
  registrySelectedIds.add('a1');
  registrySelectedIds.add('a2');
  GW_DEFERRED.organize.resetBoardSelections();
  assert.equal(registrySelectedIds.size, 0, 'resetBoardSelections 应清空选中集合');

  const previewNs = loadedNamespaces.get('preview');
  assert.equal(previewNs.detailJoinStoragePath('D:/Media', 'shots/hero.png'), 'D:/Media/shots/hero.png');
  assert.equal(previewNs.detailViewerFileKey('registry', { id: 'ast_1', name: 'a.png' }), 'registry:ast_1');
  const floatEl = stubEl();
  GW_DEFERRED.preview.markAssetFloatingSurface(floatEl, { surface: 'test-popover' });
  assert.equal(floatEl.getAttribute('data-floating-surface'), 'test-popover', 'markAssetFloatingSurface 应写入 data-floating-surface');

  const markup = GW_DEFERRED['media-canvas'].buildDetailMediaProgressiveMarkup(
    'image',
    null,
    '/full.png',
    '/thumb.jpg',
    'img_1',
    { id: 'img_1', name: 'frame.png' },
    { width: 320, height: 180 },
  );
  assert.equal(markup.initialImgSrc, '/thumb.jpg');
  assert.ok(markup.progressiveAttrs.includes('data-detail-media-original-src="/full.png"'));
  assert.ok(markup.progressiveBadge.includes('高清原图加载中'));
  assert.equal(markup.clipAspectStyle, ' style="aspect-ratio:320 / 180"');
  const mcStateMod = await import(pathToFileURL(path.join(amRoot, 'media-canvas-state.js')).href);
  const { mediaCanvasState } = mcStateMod;
  const fakeLoader = { onload: () => {}, onerror: () => {}, src: '/full.png' };
  const fakeEntry = { aborted: false, loader: fakeLoader };
  const prevGen = mediaCanvasState.detailProgressiveGeneration;
  mediaCanvasState.detailProgressivePreloads.set('probe::1::/full.png', fakeEntry);
  GW_DEFERRED['media-canvas'].cancelDetailMediaProgressiveUpgrades();
  assert.equal(fakeEntry.aborted, true, 'cancelDetailMediaProgressiveUpgrades 应标记 aborted');
  assert.equal(fakeLoader.src, '', 'cancelDetailMediaProgressiveUpgrades 应清空 loader.src');
  assert.equal(fakeLoader.onload, null, 'cancelDetailMediaProgressiveUpgrades 应解绑 loader.onload');
  assert.equal(mediaCanvasState.detailProgressivePreloads.size, 0, 'cancelDetailMediaProgressiveUpgrades 应清空预加载表');
  assert.equal(mediaCanvasState.detailProgressiveCancelGen, prevGen + 1, 'cancelDetailMediaProgressiveUpgrades 应递增取消代际');
});
