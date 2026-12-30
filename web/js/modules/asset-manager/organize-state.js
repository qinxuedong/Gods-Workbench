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

export const organizeState = {
    assetOrganizeInline: null,
    activeBoardMigration: null,
    promptItemSnapshot: {revision:0, items:[]},
    casRefreshInFlight: false,
    boardMigrationActionBusy: false,
    resourceFolderActionSeq: 0,
    resourceFolderActionBusy: '',
    resourceFolderInternalViewSwitch: false,
    boardSourceFocusTarget: null,
    mountedRootVisibilitySeq: 0,
    activePhysicalRootReuseCloser: null,
};

export const boardMigrationCancelListeners = new Set();

//  M2/C2：失败分类（终态/可续跑）。migrationCode 优先；401 → 可续跑；其它 4xx/未知 → UNKNOWN 终态。
export const MIGRATION_AUTH_REASON = '该文件夹尚未授权，请联系管理员授权后重试';

export const MIGRATION_USER_CANCELLED_REASON = '你已取消了恢复该目录的授权操作，可重试或选择不再迁移';

export const MIGRATION_ROOT_REMOVED_REASON = '该文件夹曾被移出资源库，请在「设置 › 权限」恢复或手动添加';

export const MIGRATION_ALIAS_REASON = '发现映射盘/UNC 别名候选，请手动添加资源文件夹并确认';

export const MIGRATION_CONFIG_CHANGED_REASON = '资源文件夹授权配置已变化，请重新创建资源库';

export const MIGRATION_INDEX_FAILED_REASON = '资源文件夹已登记，但索引任务提交失败';

export const MIGRATION_UNRESOLVED_REASON = '未能解析该来源的物理路径，请检查设置后重试';
