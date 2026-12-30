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

export const mediaCanvasState = {
    detailMediaCanvasLibraryResizeState: null,
    detailMediaCanvasLibraryRootLoading: '',
    detailMediaCanvasResizeObserver: null,
    detailMediaCanvasObservedViewport: null,
    detailMediaCanvasObservedVideoDock: null,
    detailProgressiveGeneration: 0,
    detailProgressiveCancelGen: 0,
    detailProgressivePreloads: new Map(),
};

export const ASSET_NON_BROWSER_NATIVE_IMAGE_EXTENSIONS = new Set(['psd','ai','eps','cdr','tiff','tif','heic','heif','raw']);

export const DETAIL_MEDIA_SELECT_META = {
    basis: {
        label: '基准',
        title: '规格化尺寸基准',
        options: [
            { value: 'first', label: '第一个' },
            { value: 'average', label: '平均' },
            { value: 'last', label: '最后一个' },
        ],
    },
    scope: {
        label: '范围',
        title: 'PNG 输出范围',
        options: [
            { value: 'all', label: '全部画布' },
            { value: 'selection', label: '当前选中' },
        ],
    },
};
