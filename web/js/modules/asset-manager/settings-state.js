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

export const settingsState = {
    registryRegisteredFoldersLoading: false,
    assetJxlTranscodeState: {loading:false, starting:false, cancelling:false, scan:null, job:null, pollingJobId:'', error:''},
    avatarBusyId: '',
    storageSettingsReturnFocus: null,
    workspaceSettingsState: {
    snapshot: null,
    loading: false,
    saving: false,
    target: 'ws_nas_01',
    machine: 'machine_local_01',
    path: '',
    error: '',
    generation: 0,
},
    assetProxySettingsState: {projectId:'', enabled:false, autoQueue:false, maxWidth:960, maxHeight:540, loading:false, saving:false, message:''},
    lastAllowedRootRestoreCancelled: false,
    assetRackDirectoryIndexPromise: null,
    directoryScanBindingsReady: false,
    directoryConcurrencyBindingsReady: false,
};

//  系统目录拒绝清单（前端体验层；服务端为最终门禁，与
// gw/core/storage.py 的 describe_resource_folder_rejection 双端常量逐条一致）。
export const RESOURCE_FOLDER_BLOCKED_WIN_SEGMENTS = ['windows', 'program files', 'program files (x86)', 'programdata'];

export const RESOURCE_FOLDER_BLOCKED_POSIX_SEGMENTS = ['system', 'library', 'applications', 'usr', 'bin', 'sbin', 'etc', 'var', 'private'];

export const RESOURCE_FOLDER_USERS_SEGMENT = 'users';

export const RESOURCE_FOLDER_DRIVE_ROOT_RE = /^[a-zA-Z]:[\\/]{0,1}$/;

export const RESOURCE_FOLDER_UNC_MACHINE_ROOT_RE = /^\\\\[^\\/]+\\{0,1}$/;

export const RESOURCE_FOLDER_POSIX_ROOT_RE = /^[\\/]+$/;

// 域函数面注册：主文件 gwCall('settings', fn) 经由此对象分派。
export const directoryScanState = {submitting:'', message:'', error:''};

export const directoryScheduleState = {loading:false, saving:false, loaded:false, error:'', message:'', snapshot:null};

export const directoryConcurrencyState = {
    loading: false,
    saving: false,
    loaded: false,
    error: '',
    message: '',
    snapshot: null,
    draftMode: 'auto'
};

// 数据位置卡片（当前根、四类分离、预检、迁移、只读横幅）

export const DATA_LOCATION_LOAD_TIMEOUT_MS = 8000;

export const DATA_LOCATION_TIMEOUT_MS = DATA_LOCATION_LOAD_TIMEOUT_MS;

export const dataLocationState = {
    loading: false,
    ready: false,
    error: "",
    snapshot: null,
    check: null,
    target: "",
    busy: false,
    poll: null,
    seq: 0,
    controller: null,
    loadGeneration: 0,
    checkGeneration: 0,
    loadController: null,
    checkController: null,
    timeoutMs: DATA_LOCATION_TIMEOUT_MS,
};
