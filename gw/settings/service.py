# Copyright 2026 qinxuedong (Gods-Workbench Authors)
# SPDX-License-Identifier: FSL-1.1-Apache-2.0
#
# Licensed under the Functional Source License, Version 1.1, Apache 2.0
# Future License (the "License"); you may not use this file except in
# compliance with the License. You may obtain a copy of the License at
#     https://fsl.software/
#
# Unless required by applicable law or agreed to in writing, software
# distributed under the License is distributed on an "AS IS" BASIS,
# WITHOUT WARRANTIES OR CONDITIONS OF ANY KIND, either express or implied.
# See the License for the specific language governing permissions and
# limitations under the License.

"""设置页服务层向后兼容门面。

按职责拆分为独立高内聚子模块并在此统一重导出，保持既有调用方导入路径与单例引用零破坏：

- ``storage_settings`` / ``directory_browser``：存储/目录设置快照、项目媒体根路径、目录浏览与已移出条目生命周期；
- ``allowed_roots`` / ``root_cascade``：环境变量只读根与持久化允许根的 CAS 管理、级联失效与清除恢复；
- ``providers``：模型平台与加密凭据原子快照及共享 CAS 校验工具；
- ``asset_structure``：素材版本/组结构内存存储与 CAS 服务；
- ``agent_execution``：智能体单任务模型调用上限配置；
- ``chat_generation``：剧集生成输出预算档位配置；
- ``hotbox``：Space Hotbox 空格热盒配置。
"""

from __future__ import annotations

import os as os

from gw.settings.agent_execution import (
    AgentExecutionSettingsService,
    default_agent_execution_settings_service,
    read_persisted_agent_call_limit,
)
from gw.settings.allowed_roots import (
    StorageAllowedRootsService,
    default_storage_allowed_roots_service,
)
from gw.settings.asset_structure import (
    ALLOWED_STRUCTURE_KINDS,
    AssetStructureService,
    default_asset_structure_service,
)
from gw.settings.chat_generation import (
    ChatGenerationSettingsService,
    default_chat_generation_settings_service,
    read_persisted_chat_generation_tokens,
)
from gw.settings.hotbox import (
    SPACE_HOTBOX_DEFAULT_ENABLED,
    SPACE_HOTBOX_DEFAULT_SCENES,
    SPACE_HOTBOX_DEFAULT_THRESHOLD_MS,
    SPACE_HOTBOX_MAX_THRESHOLD_MS,
    SPACE_HOTBOX_MIN_THRESHOLD_MS,
    SPACE_HOTBOX_SETTINGS_FILE_NAME,
    SPACE_HOTBOX_SETTINGS_NAMESPACE,
    SpaceHotboxSettingsService,
    default_space_hotbox_settings_service,
)
from gw.settings.models import StorageSettingsPatchRequest
from gw.settings.providers import (
    ProviderService,
    default_provider_service,
    raise_probe_not_integrated,
    strip_credential_fields,
)
from gw.settings.storage_settings import (
    DIRECTORY_BROWSE_LIMIT,
    StorageSettingsService,
    default_storage_settings_service,
    register_root_cascade_hooks,
)

__all__ = [
    "ALLOWED_STRUCTURE_KINDS",
    "AgentExecutionSettingsService",
    "AssetStructureService",
    "ChatGenerationSettingsService",
    "DIRECTORY_BROWSE_LIMIT",
    "ProviderService",
    "SPACE_HOTBOX_DEFAULT_ENABLED",
    "SPACE_HOTBOX_DEFAULT_SCENES",
    "SPACE_HOTBOX_DEFAULT_THRESHOLD_MS",
    "SPACE_HOTBOX_MAX_THRESHOLD_MS",
    "SPACE_HOTBOX_MIN_THRESHOLD_MS",
    "SPACE_HOTBOX_SETTINGS_FILE_NAME",
    "SPACE_HOTBOX_SETTINGS_NAMESPACE",
    "SpaceHotboxSettingsService",
    "StorageAllowedRootsService",
    "StorageSettingsPatchRequest",
    "StorageSettingsService",
    "default_agent_execution_settings_service",
    "default_asset_structure_service",
    "default_chat_generation_settings_service",
    "default_provider_service",
    "default_space_hotbox_settings_service",
    "default_storage_allowed_roots_service",
    "default_storage_settings_service",
    "raise_probe_not_integrated",
    "read_persisted_agent_call_limit",
    "read_persisted_chat_generation_tokens",
    "register_root_cascade_hooks",
    "strip_credential_fields",
]
