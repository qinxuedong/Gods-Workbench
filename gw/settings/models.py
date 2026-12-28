# -*- coding: utf-8 -*-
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

"""设置页契约模型（Phase 10D，Pydantic v2）。

严格对齐 ``docs/contracts/SETTINGS-INTERFACE-CATALOG.yaml``（version: p10d-frozen-1）。

字段口径：

- 稳定 ID 一律使用 ``structure_id`` / ``provider_id`` / ``revision``，
  禁止 pid / cid / sid 等别名；
- 结构体成员仅登记 ``asset_id`` 与 ``sort_order``；素材注册表未接入时
  **不写** ``asset`` 元数据（宁缺毋滥，绝不编造成员状态）；
- 探测端点无真实出网能力，模型层不存在模型列表 / 延迟数字等可伪造字段。
"""

from __future__ import annotations

import re
from typing import Annotated, Any, Literal
from urllib.parse import urlsplit

from pydantic import (
    BaseModel,
    ConfigDict,
    Field,
    StringConstraints,
    field_validator,
    model_validator,
)

#: 数据可用性口径；无真实来源时必须如实标记，不得谎报 ok。
DATA_STATUS_OK = "ok"
DATA_STATUS_NOT_CONFIGURED = "not_configured"

#: 明确的缺口说明文案（data_gaps）。
GAP_STORAGE_SETTINGS_SOURCE = "storage_settings_source_not_integrated"
GAP_PROVIDER_REGISTRY_SOURCE = "provider_registry_source_not_integrated"
GAP_MEMBER_ASSET_METADATA = "member_asset_metadata_not_integrated"

#: 本阶段探测端点统一错误码（fail-closed）。
PROVIDER_PROBE_NOT_INTEGRATED = "PROVIDER_PROBE_NOT_INTEGRATED"


class StorageSettingsSnapshot(BaseModel):
    """``GET/PATCH /api/storage-settings`` 响应：存储设置真值快照。"""

    model_config = ConfigDict(extra="ignore")

    configured: bool = Field(..., description="是否已有真实配置来源")
    revision: int = Field(..., ge=1, description="存储设置 CAS 版本号")
    dirs: dict[str, Any] = Field(default_factory=dict, description="目录映射；未配置时为空对象")
    defaults: dict[str, Any] = Field(default_factory=dict, description="默认目录建议；无来源时为空对象")
    extra_local_dirs: list[str] = Field(default_factory=list, description="附加本地目录路径列表")
    extra_local_entries: list[dict[str, Any]] = Field(default_factory=list, description="附加本地来源条目")
    local_library_names: dict[str, str] = Field(default_factory=dict, description="本地素材库显示名")
    local_library_order: list[str] = Field(default_factory=list, description="本地素材库排序")
    local_library_read_only: dict[str, bool] = Field(
        default_factory=dict, exclude_if=lambda value: not value, description="来源内容只读策略"
    )
    hidden_asset_root_keys: list[str] = Field(
        default_factory=list,
        description="隐藏素材挂载根目录路径键",
    )
    projects_root: str | None = Field(
        None,
        description="自定义项目媒体根路径；未配置时省略",
    )
    local_libraries: list[dict[str, Any]] = Field(default_factory=list, description="本地素材库投影")
    data_status: str = Field(DATA_STATUS_NOT_CONFIGURED, description="ok 或 not_configured")
    data_gaps: list[str] = Field(default_factory=list, description="未接入 / 未配置原因")


class StorageSettingsPatchRequest(BaseModel):
    """``PATCH /api/storage-settings`` 请求体；未给出的字段保持不变。"""

    model_config = ConfigDict(extra="ignore")

    dirs: dict[str, Any] | None = None
    extra_local_entries: list[dict[str, Any]] | None = None
    local_library_names: dict[str, str] | None = None
    local_library_order: list[str] | None = None
    local_library_read_only: dict[str, bool] | None = None
    hidden_asset_root_keys: list[str] | None = None
    hidden_asset_root_id: str | None = Field(
        None, max_length=128, description="显隐命令的挂载根身份；由服务端展开为路径键"
    )
    hidden_asset_folder_path: str | None = Field(
        None, max_length=1024, description="显隐命令的根内相对文件夹路径；缺省或空串表示挂载根"
    )
    hidden_asset_hidden: bool | None = Field(
        None, description="显隐命令目标状态；与 hidden_asset_root_id 成对提供"
    )
    projects_root: str | None = Field(
        None, max_length=4096, description="项目媒体根路径；传空串可配合 clear_projects_root 恢复默认"
    )
    clear_projects_root: bool | None = Field(
        None, description="为 true 时清除自定义项目媒体根路径并恢复默认回落"
    )
    expected_version: int | None = Field(None, ge=1, description="保存目录设置必须携带的 CAS 期望版本")


class ProjectsRootSnapshot(BaseModel):
    """``GET/PUT /api/settings/projects-root`` 响应：项目媒体根路径配置快照。"""

    model_config = ConfigDict(extra="ignore")

    configured: bool = Field(..., description="是否已配置自定义项目媒体根路径")
    projects_root: str | None = Field(None, description="已保存的自定义路径；默认回落时为 null")
    effective_projects_root: str = Field(..., description="当前生效的项目媒体根路径")
    default_projects_root: str = Field(..., description="未配置时的默认回落路径")
    source: Literal["custom", "default", "invalid"] = Field(..., description="路径来源")
    revision: int = Field(..., ge=1, description="共享 storage_settings.json 的 CAS 版本号")
    disk_free_bytes: int | None = Field(None, description="目标磁盘可用空间字节数；不可读取时为 null")
    disk_total_bytes: int | None = Field(None, description="目标磁盘总空间字节数；不可读取时为 null")
    status: Literal["ok", "invalid"] = Field("ok", description="配置健康状态")
    error_code: str | None = Field(None, description="配置异常时的错误码")
    error_message: str | None = Field(None, description="配置异常时的中文说明")


class ProjectsRootUpdateRequest(BaseModel):
    """``PUT /api/settings/projects-root`` 请求体。"""

    model_config = ConfigDict(extra="forbid")

    projects_root: str | None = Field(None, max_length=4096, description="目标项目媒体根路径；null 表示恢复默认")
    reset_default: bool = Field(False, description="为 true 时清除自定义路径并恢复默认")
    expected_version: int | None = Field(None, ge=1, description="CAS 期望版本号")
    expected_revision: int | None = Field(None, ge=1, description="CAS 期望版本号（兼容别名）")


class StorageAllowedRoot(BaseModel):
    """允许根管理界面的单个根目录投影。"""

    id: str
    path: str
    source: Literal["system", "persistent"]
    read_only: bool
    active: bool = True
    aliases: list[str] = Field(default_factory=list)
    alias_candidates: list[dict[str, str]] = Field(default_factory=list)
    availability: str = "available"
    availability_reason: str = ""
    availability_message: str = ""


class StorageAllowedRootsSnapshot(BaseModel):
    """环境变量根与持久允许根的 CAS 快照。"""

    revision: int = Field(..., ge=1)
    roots: list[StorageAllowedRoot] = Field(default_factory=list)


class StorageAllowedRootRequest(BaseModel):
    """新增允许根或确认挂载别名的 CAS 请求。"""

    path: str
    expected_version: int = Field(..., ge=1)


class StorageAllowedRootDeleteRequest(BaseModel):
    """移除持久允许根的 CAS 请求。"""

    expected_version: int = Field(..., ge=1)


class ProviderSnapshot(BaseModel):
    """``GET/PUT /api/providers`` 响应：模型平台集合快照。"""

    model_config = ConfigDict(extra="ignore")

    providers: list[dict[str, Any]] = Field(default_factory=list, description="provider 条目；默认必须为空数组")
    revision: int = Field(..., ge=1, description="provider 集合 CAS 版本号")
    configured: bool = Field(..., description="是否已有真实 provider 配置")
    data_status: str = Field(DATA_STATUS_NOT_CONFIGURED, description="ok 或 not_configured")
    data_gaps: list[str] = Field(default_factory=list, description="未接入 / 未配置原因")


ProviderId = Annotated[str, StringConstraints(strict=True, pattern=r"^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$")]
ModelId = Annotated[str, StringConstraints(strict=True, pattern=r"^[^\s\x00-\x1f]{1,256}$")]
Label = Annotated[str, StringConstraints(strict=True, max_length=256)]
ModelList = Annotated[list[ModelId], Field(max_length=256)]
Protocol = Literal["openai", "apimart", "gemini", "grok", "volcengine", "jimeng", "kling", "codex", "gemini-cli", "libtv"]
SecretInput = Annotated[str, StringConstraints(strict=True, max_length=8192)]
_CLI_PROFILE_ID_RE = re.compile(r"^(?:default|[a-z0-9][a-z0-9_-]{1,47})$")
_CLI_PROFILE_PROTOCOLS = frozenset({"kling", "libtv"})


class ProviderLora(BaseModel):
    """有界LoRA配置；不允许嵌入任意字典或凭据字段。"""

    model_config = ConfigDict(extra="forbid", strict=True)
    id: ModelId
    name: Label = ""
    target_model: ModelId
    strength: float = Field(0.8, ge=0, le=2)
    enabled: bool = True
    note: str = Field("", max_length=2048)


class ProviderEntryRequest(BaseModel):
    """平台元数据与显式凭据更新意图；响应不使用该输入模型。"""

    model_config = ConfigDict(extra="forbid", strict=True)
    id: ProviderId | None = None
    provider_id: ProviderId | None = None
    name: Label = ""
    base_url: str = Field("", max_length=2048)
    protocol: Protocol = "openai"
    enabled: bool = True
    primary: bool = False
    image_models: ModelList = Field(default_factory=list)
    chat_models: ModelList = Field(default_factory=list)
    video_models: ModelList = Field(default_factory=list)
    audio_models: ModelList = Field(default_factory=list)
    model_names: dict[ModelId, Label] = Field(default_factory=dict)
    model_protocols: dict[ModelId, Literal["openai", "gemini"]] = Field(default_factory=dict)
    image_request_mode: Literal["openai", "openai-json", "openai-video-proxy", "openai-responses", "openai-async-image", "tudou-async", "newapi-sync-image"] = "openai"
    image_edit_route: Literal["general", "auto", "chat"] = "general"
    video_protocol: Literal["newapi_video", "jimeng_cli", "kling_cli", "libtv_cli"] | None = None
    cli_profile_id: str = "default"
    image_generation_endpoint: str = Field("", max_length=256, pattern=r"^(/[^?#:\s\x00-\x1f]{0,255})?$")
    image_edit_endpoint: str = Field("", max_length=256, pattern=r"^(/[^?#:\s\x00-\x1f]{0,255})?$")
    ms_loras: list[ProviderLora] = Field(default_factory=list, max_length=256)
    ms_defaults_version: int = Field(0, ge=0)
    volcengine_project_name: Label = ""
    volcengine_region: Label = ""
    api_key: SecretInput | None = Field(None, repr=False)
    wallet_api_key: SecretInput | None = Field(None, repr=False)
    volcengine_access_key_id: SecretInput | None = Field(None, repr=False)
    volcengine_secret_access_key: SecretInput | None = Field(None, repr=False)
    liblib_access_key: SecretInput | None = Field(None, repr=False)
    liblib_secret_key: SecretInput | None = Field(None, repr=False)
    clear_key: bool = False
    clear_wallet_key: bool = False
    clear_volcengine_access_key_id: bool = False
    clear_volcengine_secret_access_key: bool = False
    clear_liblib_access_key: bool = False
    clear_liblib_secret_key: bool = False

    @field_validator("cli_profile_id", mode="before")
    @classmethod
    def validate_cli_profile_id(cls, value):
        if value is None or value == "":
            return "default"
        if not isinstance(value, str):
            raise ValueError("CLI 档案 ID 必须为字符串")
        if not _CLI_PROFILE_ID_RE.fullmatch(value):
            raise ValueError("CLI 档案 ID 仅支持 default 或 2-48 位小写字母、数字、连字符和下划线")
        return value

    @field_validator("base_url")
    @classmethod
    def validate_base_url(cls, value):
        if not value:
            return value
        try:
            parts = urlsplit(value)
            valid = (parts.scheme in {"http", "https"} and parts.hostname
                     and not parts.username and not parts.password and not parts.query and not parts.fragment
                     and not any(ord(ch) < 33 for ch in value))
            _ = parts.port
        except ValueError:
            valid = False
        if not valid:
            raise ValueError("平台地址必须为不含凭据、查询串或片段的HTTP地址")
        return value.rstrip("/")

    @model_validator(mode="after")
    def validate_entry(self):
        from gw.settings.execution_config import normalize_provider_base_url
        self.base_url = normalize_provider_base_url(self.base_url, self.protocol)
        if len(self.base_url) > 2048:
            raise ValueError("规范化后的平台地址过长")
        if not (self.provider_id or self.id) or (self.id and self.provider_id and self.id != self.provider_id):
            raise ValueError("平台ID缺失或相互冲突")
        if (self.provider_id or self.id) == "legacy_environment":
            raise ValueError("旧环境兼容ID不能由页面创建")
        is_liblib = (self.provider_id or self.id) == "liblibai"
        if not is_liblib and (self.liblib_access_key or self.liblib_secret_key or
                              self.clear_liblib_access_key or self.clear_liblib_secret_key):
            raise ValueError("LiblibAI 凭据仅限对应平台")
        if is_liblib and (self.enabled or self.base_url or self.image_models or self.chat_models or self.video_models or self.audio_models):
            raise ValueError("LiblibAI 仅支持凭据配置，不接入生成")
        if self.protocol not in _CLI_PROFILE_PROTOCOLS and self.cli_profile_id != "default":
            raise ValueError("仅支持多账号 CLI 协议配置非 default 档案")
        if is_liblib and (self.api_key or self.wallet_api_key or self.volcengine_access_key_id or
                          self.volcengine_secret_access_key or self.clear_key or self.clear_wallet_key or
                          self.clear_volcengine_access_key_id or self.clear_volcengine_secret_access_key):
            raise ValueError("LiblibAI 不使用其他平台的凭据字段")
        for models in (self.image_models, self.chat_models, self.video_models, self.audio_models):
            if len(set(models)) != len(models):
                raise ValueError("模型ID不能重复")
        for secret, clear in ((self.api_key, self.clear_key), (self.wallet_api_key, self.clear_wallet_key),
                              (self.volcengine_access_key_id, self.clear_volcengine_access_key_id),
                              (self.volcengine_secret_access_key, self.clear_volcengine_secret_access_key),
                              (self.liblib_access_key, self.clear_liblib_access_key),
                              (self.liblib_secret_key, self.clear_liblib_secret_key)):
            if secret and (clear or any(ord(ch) < 32 for ch in secret)):
                raise ValueError("凭据更新意图或格式不合法")
        if len(self.model_names) > 768 or len(self.model_protocols) > 512:
            raise ValueError("模型映射超过上限")
        models = set(self.image_models) | set(self.chat_models) | set(self.video_models) | set(self.audio_models)
        if set(self.model_names) - models or set(self.model_protocols) - (set(self.image_models) | set(self.chat_models)):
            raise ValueError("模型映射必须引用该平台已登记的对应模型")
        return self


class ProviderPutRequest(BaseModel):
    """``PUT /api/providers`` 请求体包装。

    前端既有的调用面是「外层直接发送数组」，因此路由层接受裸数组；
    本模型仅用于内部规范化与单测，不要求前端改变调用方式。
    """

    model_config = ConfigDict(extra="forbid")

    providers: list[ProviderEntryRequest] = Field(..., max_length=128)


class AssetStructureMember(BaseModel):
    """结构成员；仅登记稳定 asset_id 与顺序，不编造资源元数据。"""

    model_config = ConfigDict(extra="ignore")

    asset_id: str = Field(..., description="成员素材稳定标识")
    sort_order: int = Field(..., ge=0, description="成员展示顺序")


class AssetStructureItem(BaseModel):
    """版本/组结构实体；``structure_id`` 为确定性前缀序号。"""

    model_config = ConfigDict(extra="ignore")

    structure_id: str = Field(..., description="稳定结构标识（strc_NNNN）")
    kind: str = Field(..., description="结构类型：version 或 group")
    current_asset_id: str = Field(..., description="当前代表素材标识")
    version: int = Field(..., ge=1, description="结构级 CAS 版本号")
    created_at: str = Field(..., description="创建时间（ISO 8601 UTC）")
    updated_at: str = Field(..., description="最近更新时间（ISO 8601 UTC）")
    members: list[AssetStructureMember] = Field(default_factory=list, description="成员集合")


class AssetStructureListResponse(BaseModel):
    """``GET /api/asset-registry/asset-structures`` 响应。"""

    model_config = ConfigDict(extra="ignore")

    items: list[AssetStructureItem] = Field(default_factory=list, description="结构集合")
    total: int = Field(0, ge=0, description="结构总数")
    revision: int = Field(..., ge=1, description="结构集合 CAS 版本号")
    data_status: str = Field(DATA_STATUS_OK, description="ok 或 not_configured")
    data_gaps: list[str] = Field(default_factory=list, description="未接入原因")


class AssetStructureCreateRequest(BaseModel):
    """``POST /api/asset-registry/asset-structures`` 请求体。"""

    model_config = ConfigDict(extra="forbid")

    kind: str = Field(..., min_length=1, description="version 或 group")
    asset_ids: list[str] = Field(..., description="成员素材标识；至少 2 个且不重复")
    current_asset_id: str | None = Field(None, description="当前代表素材；必须是成员之一")
    expected_version: int | None = Field(None, ge=1, description="创建结构必须携带的集合 CAS 期望版本")


class AssetStructureUpdateRequest(BaseModel):
    """``PATCH /api/asset-registry/asset-structures/{structure_id}`` 请求体。"""

    model_config = ConfigDict(extra="forbid")

    asset_ids: list[str] | None = None
    current_asset_id: str | None = None
    expected_version: int | None = Field(None, ge=1, description="更新结构必须携带的结构 CAS 期望版本")


class AssetStructureCurrentRequest(BaseModel):
    """``PATCH .../{structure_id}/current`` 请求体。"""

    model_config = ConfigDict(extra="forbid")

    current_asset_id: str = Field(..., min_length=1, description="新的当前代表素材；必须是成员之一")
    expected_version: int | None = Field(None, ge=1, description="切换当前素材必须携带的结构 CAS 期望版本")


class AssetStructureResponse(BaseModel):
    """单结构响应包装（创建 / 读取 / 更新 / 切换当前）。"""

    model_config = ConfigDict(extra="ignore")

    structure: AssetStructureItem


class AssetStructureDeleteResponse(BaseModel):
    """``DELETE .../{structure_id}`` 响应：删除结果与集合最新版本。"""

    model_config = ConfigDict(extra="ignore")

    deleted_structure_id: str
    revision: int = Field(..., ge=1)


class AgentCallLimitEffective(BaseModel):
    """当前实际生效的单任务模型调用上限与来源。"""

    model_config = ConfigDict(extra="forbid")

    value: int | None = Field(None, description="实际生效上限；None 表示 fail-closed 未就绪")
    source: str = Field(..., description="env / settings / default / env_invalid / settings_invalid")


class AgentCallLimitEnvOverride(BaseModel):
    """环境变量覆盖状态：active 时设置页输入与保存只读提示，避免误导。"""

    model_config = ConfigDict(extra="forbid")

    active: bool = Field(..., description="环境变量是否非空并锁定生效上限")
    valid: bool = Field(..., description="环境变量值是否为合法正整数")
    value: int | None = Field(None, description="合法环境变量时的上限值")


class AgentCallLimitSnapshot(BaseModel):
    """``GET/PUT /api/settings/agent-call-limit`` 响应：持久化设置与生效值快照。"""

    model_config = ConfigDict(extra="forbid")

    revision: int = Field(..., ge=1, description="智能体设置 CAS 版本号")
    max_model_calls_per_run: int = Field(..., ge=1, description="当前保存值；未保存过时为默认安全初值")
    saved: bool = Field(..., description="是否显式保存过持久化值")
    default_max_model_calls_per_run: int = Field(..., ge=1)
    min: int = Field(..., ge=1)
    max: int = Field(..., ge=1)
    updated_at: str | None = Field(None)
    effective: AgentCallLimitEffective
    env_override: AgentCallLimitEnvOverride


class ChatGenerationSnapshot(BaseModel):
    """``GET/PUT /api/settings/chat-generation`` 响应：输出预算档位与派生超时快照。"""

    model_config = ConfigDict(extra="forbid")

    revision: int = Field(..., ge=1, description="剧集生成设置 CAS 版本号")
    max_output_tokens: int = Field(..., description="当前生效输出预算档位（8192 / 16384 / 32768）")
    saved_max_output_tokens: int | None = Field(
        None, description="显式保存的档位；未保存过时为 null"
    )
    allowed_max_output_tokens: list[int] = Field(..., description="允许档位列表")
    source: Literal["default", "settings"] = Field(
        ..., description="生效来源：默认档位 / 设置页保存值"
    )
    timeout_seconds: int = Field(..., ge=1, description="按生效档位派生的调用总超时（秒）")
    updated_at: str | None = Field(None)


class SpaceHotboxActionItem(BaseModel):
    """Space Hotbox 单条场景动作配置（启停与顺序）。"""

    model_config = ConfigDict(extra="forbid")

    id: str = Field(..., min_length=1, description="动作稳定标识")
    label: str = Field(..., min_length=1, description="动作展示文案")
    enabled: bool = Field(True, description="是否在热盒中显示该动作")
    order: int = Field(..., ge=0, description="动作排序序号（从 0 递增）")


class SpaceHotboxScenes(BaseModel):
    """Space Hotbox 多场景动作配置集合（画布卡片 + 素材库）。"""

    model_config = ConfigDict(extra="forbid")

    canvas: list[SpaceHotboxActionItem] = Field(
        default_factory=list, description="画布选中卡片场景动作列表"
    )
    asset: list[SpaceHotboxActionItem] = Field(
        default_factory=list, description="素材库选中项场景动作列表"
    )


class SpaceHotboxSettingsSnapshot(BaseModel):
    """``GET/PUT /api/settings/space-hotbox`` 响应：空格热盒持久化配置快照。"""

    model_config = ConfigDict(extra="forbid")

    revision: int = Field(..., ge=1, description="空格热盒设置 CAS 版本号")
    enabled: bool = Field(..., description="空格热盒总开关")
    hold_threshold_ms: int = Field(..., ge=100, le=1000, description="长按触发阈值（毫秒）")
    min_hold_threshold_ms: int = Field(100, ge=1, description="允许的最小阈值（毫秒）")
    max_hold_threshold_ms: int = Field(1000, ge=1, description="允许的最大阈值（毫秒）")
    default_hold_threshold_ms: int = Field(220, ge=1, description="默认阈值（毫秒）")
    scenes: SpaceHotboxScenes = Field(..., description="各场景动作启停与排序配置")
    source: Literal["default", "settings", "recovered"] = Field(
        ..., description="生效来源：default / settings / recovered（非法字段已回落默认）"
    )
    updated_at: str | None = Field(None, description="最近保存时间（ISO 8601 UTC）")
