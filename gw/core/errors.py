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

"""核心错误模型与异常体系。

严格对齐 docs/contracts 及 docs/fixtures 中的 401、403、409 契约规范与黄金夹具。
"""

from typing import Any

from pydantic import BaseModel, Field


class BaseErrorDetail(BaseModel):
    """跨领域共享错误详情基类，统一 code 与 message 契约。"""

    code: str = Field(..., description="错误标识码")
    message: str = Field(..., description="错误可读提示")


class BaseErrorEnvelope(BaseModel):
    """跨领域共享外层错误信封基类。"""

    detail: BaseErrorDetail


class ErrorDetail(BaseErrorDetail):
    """通用错误详情载荷。"""

    expected_version: int | None = Field(None, description="期望的 CAS 版本")
    current_version: int | None = Field(None, description="当前实际的 CAS 版本")
    asset_id: str | None = Field(None, description="冲突的资产标识")
    canvas_id: str | None = Field(None, description="冲突的画布标识")
    endpoint: str | None = Field(None, description="产生错误的接口路径")
    unavailable: bool | None = Field(None, description="能力当前不可用或未准入")
    settings_path: str | None = Field(
        None, description="需要操作者补充配置的前端设置页路径"
    )
    data_status: str | None = Field(None, description="数据可用性状态")
    returncode: int | None = Field(None, description="已退出CLI的真实退出码")
    result_unknown: bool | None = Field(
        None, description="外部操作结果尚未确认，禁止自动重试"
    )
    provider_code: str | None = Field(
        None, description="外部供应商的数字错误码（不含其消息文本）"
    )
    installed_version: str | None = Field(
        None, description="宿主上已安装页面适配的版本标识"
    )
    required_version: str | None = Field(None, description="当前需要的页面适配版本")
    fix_hint: str | None = Field(None, description="面向用户的可执行修复建议")
    upgradable: bool | None = Field(
        None, description="已安装文件是否为可自动升级的官方旧版适配"
    )
    invalid_fields: list[str] | None = Field(
        None, description="来源链校验失败的字段名列表"
    )
    root_id: str | None = Field(None, description="非法或未配置的根标识")
    target_root_id: str | None = Field(None, description="目标产出根标识")
    sidecar_path: str | None = Field(
        None, description="产出根内的相对 sidecar 路径"
    )


class ErrorEnvelope(BaseErrorEnvelope):
    """统一外层错误包装体。"""

    detail: ErrorDetail


class CleanroomException(Exception):
    """洁净室顶层应用异常。"""

    def __init__(
        self,
        status_code: int,
        code: str,
        message: str,
        extra: dict[str, Any] | None = None,
        expose_extra_fields: set[str] | None = None,
    ):
        super().__init__(message)
        self.status_code = status_code
        self.code = code
        self.message = message
        self.extra = extra or {}
        # 允许某些新模块显式暴露受控错误元数据；默认保持既有夹具行为。
        self.expose_extra_fields = expose_extra_fields

    def to_envelope(self) -> ErrorEnvelope:
        # 默认只保留既有 CAS/画布冲突字段，维持冻结黄金夹具的错误形状；
        # 新模块必须显式声明允许外露的元数据，避免未知字段污染既有契约。
        allowed = {"expected_version", "current_version", "canvas_id"}
        if self.expose_extra_fields is not None:
            allowed = self.expose_extra_fields
        exposed = {key: value for key, value in self.extra.items() if key in allowed}
        payload = {
            "code": self.code,
            "message": self.message,
            **exposed,
        }
        return ErrorEnvelope(detail=ErrorDetail(**payload))


class UnauthorizedException(CleanroomException):
    """401 未认证异常。"""

    def __init__(self, message: str = "会话失效，请重新登录"):
        super().__init__(status_code=401, code="UNAUTHORIZED", message=message)


class ForbiddenException(CleanroomException):
    """403 权限不足异常。"""

    def __init__(self, message: str = "无当前项目写权限"):
        super().__init__(status_code=403, code="FORBIDDEN", message=message)


class VersionConflictException(CleanroomException):
    """409 项目版本冲突异常。"""

    def __init__(
        self,
        expected_version: int,
        current_version: int,
        message: str = "expected_version 与当前版本不一致",
    ):
        super().__init__(
            status_code=409,
            code="VERSION_CONFLICT",
            message=message,
            extra={
                "expected_version": expected_version,
                "current_version": current_version,
            },
        )


class CanvasVersionConflictException(CleanroomException):
    """409 画布版本冲突异常。"""

    def __init__(
        self,
        expected_version: int,
        current_version: int,
        canvas_id: str,
        message: str = "画布版本冲突，请刷新后重试",
    ):
        super().__init__(
            status_code=409,
            code="CANVAS_VERSION_CONFLICT",
            message=message,
            extra={
                "expected_version": expected_version,
                "current_version": current_version,
                "canvas_id": canvas_id,
            },
        )
