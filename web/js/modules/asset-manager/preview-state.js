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

export const previewState = {
    registryDetailPanelResizeState: null,
    detailImageEditorOpeningPromise: null,
    detailImageEditorOpeningItemId: '',
    detailImageEditorPointer: null,
    detailImageEditorOpenGeneration: 0,
    detailMediaCanvasPositionRaf: 0,
    detailViewerFontFace: null,
    detailViewerFontLoadToken: 0,
    detailVideoStoryboardFitHandler: null,
    detailVideoAudioContext: null,
    detailTextWheelAt: 0,
    detailImageVersionSwitchGeneration: 0,
    detailImageVersionSwitchRequest: null,
    detailAsrStatusPromise: null,
    videoStoryboardGenerationSequence: 0,
};

export const DETAIL_VIDEO_SCENE_SLICE_AXIS_KEY = 'gw.assetManager.detailVideoSceneSliceAxisVisible';

export const detailVideoAudioGraphs = new WeakMap();

export const DETAIL_TEXT_ZOOM_STORAGE_KEY = 'gw:asset-detail-text:zoom:v1';

export const comfyImageGenerationByAssetId = new Map();

export const ASSET_WORKFLOW_IMPORT_STORAGE_KEY = 'gw.workflow.assetImport.pending.v1';

export const ASSET_WORKFLOW_IMPORT_TTL_MS = 5 * 60 * 1000;

export const comfyDialogDocuments = new WeakSet();

export const comfyDialogTriggers = new WeakMap();

export const VIDEO_STORYBOARD_GENERATION_TIMEOUT_MS = 121000;

export const videoStoryboardReadRequests = new Map();

export const videoStoryboardGenerationRequests = new Map();

export const videoStoryboardNodeGenerations = new WeakMap();
