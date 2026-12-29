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

"""Phase 11 B2 平台、AI 与 CLI 路由。

路由覆盖前端冻结调用面。Phase 12 A4 起：上传真实落盘、CLI 配置门禁下真实执行、
对话在配置了真实 base_url + 凭据时向真实 Provider 发起调用；
无配置/无依赖时仍 fail-closed，绝不伪造结果。
"""

from __future__ import annotations

import asyncio
import json
import uuid
from collections.abc import Mapping
from contextlib import asynccontextmanager
from typing import Any, Literal

import anyio
from fastapi import APIRouter, Body, Header, Query, Request, Response, status
from fastapi.responses import JSONResponse, StreamingResponse
from pydantic import BaseModel, ConfigDict, Field, StrictInt, field_validator

from gw.agent_episode.gates import GateRecord, GateState
from gw.agent_runtime.errors import DomainError
from gw.agent_runtime.models import (
    ApprovalDecision,
    ApprovalRecord,
    ClarificationAnswerRequest,
    ErrorCode,
    Identifier,
    ReviewDecisionRequest,
    StageId,
    TextExportFormat,
    Version,
    VersionedMutation,
)
from gw.agent_runtime.service import GateDecisionRequest
from gw.core import cli_adapters, cli_install, cli_kling, cli_libtv, cli_runtime
from gw.core.auth import (
    require_authenticated,
    require_edit_access,
    require_governance_access,
)
from gw.core.errors import CleanroomException
from gw.core.platform import (
    app_info,
    cli_status,
)
from gw.settings import chat as chat_runtime


@asynccontextmanager
async def _platform_ai_lifespan(app):
    """应用启动时恢复 LibTV/Kling CLI 状态，关闭时回收控制器明确持有的子进程。"""
    cli_libtv.recover_on_startup()
    cli_kling.recover_on_startup()
    try:
        yield
    finally:
        cli_runtime.login_controller.shutdown()
        cli_runtime.codex_login_controller.shutdown()
        cli_libtv.shutdown()
        cli_kling.shutdown()


router = APIRouter(tags=["platform-ai"], lifespan=_platform_ai_lifespan)


class ChatRequest(BaseModel):
    """兼容工作台与剧集流水线的最小对话请求。"""

    model_config = ConfigDict(extra="allow")

    message: str = Field(..., min_length=1, max_length=200_000)
    system_prompt: str | None = Field(None, max_length=100_000)
    max_output_tokens: int | None = Field(None, ge=64, le=32768)
    stream: bool = Field(False, description="可选 SSE 流式返回；默认 false 保持既有 JSON 契约")
    mode: str | None = Field(None, max_length=64)
    model: str | None = Field(None, max_length=256)
    provider_id: str | None = Field(None, max_length=128)
    provider: str | None = Field(None, max_length=128)


class CliHelpRequest(BaseModel):
    """CLI 帮助请求；命令文本只接受为数据，路由绝不执行。"""

    model_config = ConfigDict(extra="ignore")

    command: str = Field("", max_length=2_000)


class CliSetupRequest(BaseModel):
    """由治理角色修改 CLI 专用开关与 Google CLI 选择。"""

    model_config = ConfigDict(extra="forbid", strict=True)
    expected_version: StrictInt = Field(..., ge=0)
    enabled: bool
    google_cli: Literal["gemini", "agy"]


class CliInstallRequest(BaseModel):
    """安装前必须显式确认服务器修改。"""

    model_config = ConfigDict(extra="forbid", strict=True)
    confirmed: Literal[True]


class LibtvInstallRequest(BaseModel):
    """LibTV CLI 安装或升级前必须显式确认服务器修改。"""

    model_config = ConfigDict(extra="forbid", strict=True)
    confirmed: Literal[True]
    action: Literal["install", "upgrade"]


class LibtvPhoneStartRequest(BaseModel):
    """LibTV 手机验证码登录发起请求（手机号仅进入子进程，不落盘不回显）。"""

    model_config = ConfigDict(extra="forbid")
    profile_id: str = Field(..., min_length=1, max_length=64)
    phone: str = Field(..., min_length=1, max_length=32)
    captcha: str | None = Field(None, max_length=128)


class LibtvPhoneVerifyRequest(BaseModel):
    """LibTV 手机验证码校验请求。"""

    model_config = ConfigDict(extra="forbid")
    profile_id: str = Field(..., min_length=1, max_length=64)
    phone: str = Field(..., min_length=1, max_length=32)
    code: str = Field(..., min_length=1, max_length=16)


class LibtvWebStartRequest(BaseModel):
    """LibTV 浏览器 OAuth 登录发起请求（仅托管档案）。"""

    model_config = ConfigDict(extra="forbid")
    profile_id: str = Field(..., min_length=1, max_length=64)


class LibtvLoginCancelRequest(BaseModel):
    """LibTV 登录取消请求（不抢占活跃子进程 L2，防止互锁）。"""

    model_config = ConfigDict(extra="forbid")
    profile_id: str = Field(..., min_length=1, max_length=64)
    job_id: str | None = Field(None, min_length=1, max_length=128)


class LibtvLogoutRequest(BaseModel):
    """LibTV 退出登录请求（仅托管档案且需显式确认）。"""

    model_config = ConfigDict(extra="forbid", strict=True)
    profile_id: str = Field(..., min_length=1, max_length=64)
    confirmed: Literal[True]


class LibtvProfileCreateRequest(BaseModel):
    """创建托管 LibTV CLI 档案。"""

    model_config = ConfigDict(extra="forbid", strict=True)
    expected_version: StrictInt = Field(..., ge=0)
    label: str = Field(..., min_length=1, max_length=48)


class LibtvProfilePatchRequest(BaseModel):
    """更新托管 LibTV CLI 档案名称或默认指向（至少提供一项）。"""

    model_config = ConfigDict(extra="forbid", strict=True)
    expected_version: StrictInt = Field(..., ge=0)
    label: str | None = Field(None, min_length=1, max_length=48)
    set_default: bool | None = None


class LibtvProfileDeleteRequest(BaseModel):
    """删除托管 LibTV CLI 档案（JSON body 显式确认与 CAS 版本）。"""

    model_config = ConfigDict(extra="forbid", strict=True)
    expected_version: StrictInt = Field(..., ge=0)
    confirmed: Literal[True]


class KlingInstallRequest(BaseModel):
    """可灵 CLI 安装或升级前必须显式选择区域并确认服务器修改。"""

    model_config = ConfigDict(extra="forbid", strict=True)
    confirmed: Literal[True]
    action: Literal["install", "upgrade"]
    region: Literal["cn", "global"]


class KlingInstallCancelRequest(BaseModel):
    """取消指定区域进行中的可灵 CLI 安装或升级。"""

    model_config = ConfigDict(extra="forbid", strict=True)
    region: Literal["cn", "global"]
    job_id: str | None = Field(None, min_length=1, max_length=128)


class KlingLoginStartRequest(BaseModel):
    """可灵 CLI 浏览器 OAuth 登录发起请求（仅托管档案）。"""

    model_config = ConfigDict(extra="forbid", strict=True)
    profile_id: str = Field(..., min_length=1, max_length=64)


class KlingLoginCancelRequest(BaseModel):
    """可灵 CLI 登录取消请求（双分支取消，不与活跃登录互锁）。"""

    model_config = ConfigDict(extra="forbid", strict=True)
    profile_id: str = Field(..., min_length=1, max_length=64)
    job_id: str | None = Field(None, min_length=1, max_length=128)


class KlingLogoutRequest(BaseModel):
    """可灵 CLI 退出登录请求（仅托管档案且需显式确认）。"""

    model_config = ConfigDict(extra="forbid", strict=True)
    profile_id: str = Field(..., min_length=1, max_length=64)
    confirmed: Literal[True]


class KlingProfileCreateRequest(BaseModel):
    """创建托管可灵 CLI 档案（必须显式绑定区域，创建后不可改区）。"""

    model_config = ConfigDict(extra="forbid", strict=True)
    expected_version: StrictInt = Field(..., ge=0)
    label: str = Field(..., min_length=1, max_length=48)
    region: Literal["cn", "global"]


class KlingProfilePatchRequest(BaseModel):
    """更新托管可灵 CLI 档案名称或默认指向（禁止改区）。"""

    model_config = ConfigDict(extra="forbid", strict=True)
    expected_version: StrictInt = Field(..., ge=0)
    label: str | None = Field(None, min_length=1, max_length=48)
    set_default: bool | None = None


class KlingProfileDeleteRequest(BaseModel):
    """删除托管可灵 CLI 档案（JSON body 显式确认与 CAS 版本）。"""

    model_config = ConfigDict(extra="forbid", strict=True)
    expected_version: StrictInt = Field(..., ge=0)
    confirmed: Literal[True]


class AgentCreateRunRequest(BaseModel):
    """浏览器Cookie身份下创建一个持久Agent运行。"""

    model_config = ConfigDict(extra="forbid")
    project_id: str = Field(..., min_length=1, max_length=256, pattern=r"^\S(?:.*\S)?$")
    user_goal: str = Field(..., min_length=1, max_length=200_000)
    provider_id: str | None = Field(None, min_length=1, max_length=128)
    model: str | None = Field(None, min_length=1, max_length=256)
    mode: Literal["approval", "automatic"] = "approval"
    idempotency_key: str = Field(
        ..., min_length=8, max_length=128, pattern=r"^[A-Za-z0-9_.:-]+$"
    )
    request_id: str = Field(..., min_length=1, max_length=128, pattern=r"^\S(?:.*\S)?$")
    config_snapshot_id: str = Field(
        ..., min_length=1, max_length=256, pattern=r"^\S(?:.*\S)?$"
    )
    input_artifact_refs: list[str] = Field(..., max_length=128)

    @field_validator("user_goal")
    @classmethod
    def validate_user_goal(cls, value: str) -> str:
        value = value.strip()
        if not value:
            raise ValueError("创作目标不能为空")
        return value


class AgentMutationRequest(BaseModel):
    """运行状态CAS变更；客户端必须提交当前已读取的版本与幂等标识。"""

    model_config = ConfigDict(extra="forbid")
    expected_version: StrictInt = Field(..., ge=0)
    idempotency_key: str = Field(
        ..., min_length=8, max_length=128, pattern=r"^[A-Za-z0-9_.:-]+$"
    )
    request_id: str = Field(..., min_length=1, max_length=128, pattern=r"^\S(?:.*\S)?$")


class AgentConfigurationRequest(AgentMutationRequest):
    """选择一个服务端发布的不可变配置快照。"""

    config_snapshot_id: str = Field(
        ..., min_length=1, max_length=256, pattern=r"^\S(?:.*\S)?$"
    )


class AgentReviewRequest(BaseModel):
    """对精确待审版本作人工决策。"""

    model_config = ConfigDict(extra="forbid")
    decision: Literal["approve", "revise", "override"]
    reason: str = Field(..., min_length=1, max_length=20_000)
    expected_version: StrictInt = Field(..., ge=0)
    review_id: str = Field(..., min_length=1, max_length=256, pattern=r"^\S(?:.*\S)?$")
    artifact_version_id: str = Field(
        ..., min_length=1, max_length=256, pattern=r"^\S(?:.*\S)?$"
    )
    idempotency_key: str = Field(
        ..., min_length=8, max_length=128, pattern=r"^[A-Za-z0-9_.:-]+$"
    )
    request_id: str = Field(..., min_length=1, max_length=128, pattern=r"^\S(?:.*\S)?$")

    @field_validator("reason")
    @classmethod
    def validate_reason(cls, value: str) -> str:
        value = value.strip()
        if not value:
            raise ValueError("决定理由不能为空")
        return value


class AgentClarificationRequest(BaseModel):
    """为持久问题提交一次明确回答。"""

    model_config = ConfigDict(extra="forbid")
    answer: str = Field(..., min_length=1, max_length=20_000)
    question_id: str = Field(
        ..., min_length=1, max_length=256, pattern=r"^\S(?:.*\S)?$"
    )
    expected_version: StrictInt = Field(..., ge=0)
    idempotency_key: str = Field(
        ..., min_length=8, max_length=128, pattern=r"^[A-Za-z0-9_.:-]+$"
    )
    request_id: str = Field(..., min_length=1, max_length=128, pattern=r"^\S(?:.*\S)?$")

    @field_validator("answer")
    @classmethod
    def validate_answer(cls, value: str) -> str:
        value = value.strip()
        if not value:
            raise ValueError("澄清答复不能为空")
        return value


class AgentRollbackRequest(BaseModel):
    """带CAS的运行时回退申请。"""

    model_config = ConfigDict(extra="forbid")
    target_stage: str = Field(..., min_length=1, max_length=64)
    expected_version: StrictInt = Field(..., ge=0)
    idempotency_key: str = Field(
        ..., min_length=8, max_length=128, pattern=r"^[A-Za-z0-9_.:-]+$"
    )
    request_id: str = Field(..., min_length=1, max_length=128, pattern=r"^\S(?:.*\S)?$")


class AgentGateDecisionRequest(BaseModel):
    """对持久门禁提交带 CAS 版本与幂等标识的用户决策。"""

    model_config = ConfigDict(extra="forbid")
    decision: Literal["approve", "changes_requested", "rolled_back"]
    reason: str = Field(..., min_length=1, max_length=512)
    expected_version: StrictInt = Field(..., ge=0)
    idempotency_key: str = Field(
        ..., min_length=8, max_length=128, pattern=r"^[A-Za-z0-9_.:-]+$"
    )
    request_id: str = Field(..., min_length=1, max_length=128, pattern=r"^\S(?:.*\S)?$")

    @field_validator("reason")
    @classmethod
    def validate_reason(cls, value: str) -> str:
        value = value.strip()
        if not value:
            raise ValueError("门禁决定理由不能为空")
        return value


_GATE_DECISIONS: dict[str, GateState] = {
    "approve": GateState.approved,
    "changes_requested": GateState.changes_requested,
    "rolled_back": GateState.rolled_back,
}


def _agent_gate_payload(record: GateRecord) -> dict[str, Any]:
    payload = record.model_dump(mode="json")
    payload["summary"] = record.history[-1].reason if record.history else ""
    return payload


def _agent_integration(request: Request):
    integration = getattr(request.app.state, "agent_integration", None)
    if integration is None:
        raise CleanroomException(503, "AGENT_NOT_INTEGRATED", "智能体运行服务尚未就绪")
    return integration


async def _agent_identity(
    request: Request, authorization: str | None, x_user_role: str
):
    """Require a live host Cookie session, never a development bearer identity."""
    auth = require_authenticated(authorization, x_user_role)
    integration = _agent_integration(request)
    _, fingerprint = await integration.authenticate_request(auth)
    return integration, auth, fingerprint


def _agent_run_payload(
    run: Any, integration: Any, *, accepted_response: bool = False
) -> dict[str, Any]:
    from gw.api.routes_god_canvas import agent_run_job_payload

    run_id = run.run_id.root
    job_id = integration.job_id_for_run(run_id)
    paused = (
        getattr(run.paused_reason, "root", None)
        if run.paused_reason is not None
        else None
    )
    stage = run.current_stage.value if run.current_stage is not None else None
    projected = agent_run_job_payload(job_id, run, accepted_response=accepted_response)
    return {
        **projected,
        "run_id": run_id,
        "project_id": run.project_id.root,
        "status": run.status.value,
        "stage": stage,
        "version": run.version.root,
        "paused_reason": paused,
        "cost_ledger": integration.cost_ledger(run_id),
    }


def _agent_context(
    integration: Any,
    auth: Any,
    fingerprint: str,
    run_id: str,
    request_id: str,
    *,
    edit_required: bool,
):
    return integration.context_for_run(
        auth,
        fingerprint,
        run_id,
        request_id,
        edit_required=edit_required,
    )


@router.get("/api/agent/config", summary="读取Agent服务端模型准入配置")
async def agent_configuration(
    request: Request,
    authorization: str | None = Header(None),
    x_user_role: str = Header("editor", alias="X-User-Role"),
):
    integration, _, _ = await _agent_identity(request, authorization, x_user_role)
    return integration.config_summary()


@router.post(
    "/api/agent/runs",
    status_code=status.HTTP_202_ACCEPTED,
    summary="创建持久Agent运行任务",
)
async def create_agent_run(
    payload: AgentCreateRunRequest,
    request: Request,
    authorization: str | None = Header(None),
    x_user_role: str = Header("editor", alias="X-User-Role"),
):
    integration, auth, fingerprint = await _agent_identity(
        request, authorization, x_user_role
    )
    run = await integration.create_run(
        auth,
        fingerprint,
        project_id=payload.project_id,
        user_goal=payload.user_goal,
        provider_id=payload.provider_id,
        model=payload.model,
        mode=payload.mode,
        config_snapshot_id=payload.config_snapshot_id,
        input_artifact_refs=payload.input_artifact_refs,
        idempotency_key=payload.idempotency_key,
        request_id=payload.request_id,
    )
    return JSONResponse(
        status_code=202,
        content=_agent_run_payload(run, integration, accepted_response=True),
    )


@router.get("/api/agent/runs/{run_id}", summary="读取Agent运行状态")
async def get_agent_run(
    run_id: str,
    request: Request,
    request_id: str = Query(
        default_factory=lambda: uuid.uuid4().hex,
        min_length=1,
        max_length=128,
        pattern=r"^\S(?:.*\S)?$",
    ),
    authorization: str | None = Header(None),
    x_user_role: str = Header("editor", alias="X-User-Role"),
):
    integration, auth, fingerprint = await _agent_identity(
        request, authorization, x_user_role
    )
    context = await _agent_context(
        integration, auth, fingerprint, run_id, request_id, edit_required=False
    )
    run = await integration.use_case.get_run(context, Identifier(run_id))
    if run is None:
        raise DomainError(
            ErrorCode.PROJECT_UNAVAILABLE,
            "任务不存在或当前主体不可访问",
            request_id=request_id,
        )
    return _agent_run_payload(run, integration)


@router.get("/api/agent/runs/{run_id}/events", summary="按版本读取Agent事件")
async def get_agent_events(
    run_id: str,
    request: Request,
    after_version: int = Query(default=0, ge=0),
    cursor: str | None = Query(
        None, min_length=1, max_length=256, pattern=r"^\S(?:.*\S)?$"
    ),
    limit: int = Query(default=100, ge=1, le=1000),
    request_id: str = Query(
        default_factory=lambda: uuid.uuid4().hex,
        min_length=1,
        max_length=128,
        pattern=r"^\S(?:.*\S)?$",
    ),
    authorization: str | None = Header(None),
    x_user_role: str = Header("editor", alias="X-User-Role"),
):
    integration, auth, fingerprint = await _agent_identity(
        request, authorization, x_user_role
    )
    context = await _agent_context(
        integration, auth, fingerprint, run_id, request_id, edit_required=False
    )
    run_ref = Identifier(run_id)
    if cursor:
        page = await integration.use_case.list_events(
            context, run_ref, Identifier(cursor), limit
        )
        events = page.events
    else:
        page = await integration.use_case.list_events(
            context, run_ref, None, min(limit, 1000)
        )
        events = []
        page_cursor = page.next_cursor
        while True:
            events.extend(
                item for item in page.events if item.version.root > after_version
            )
            if len(events) >= limit or page_cursor is None:
                break
            page = await integration.use_case.list_events(
                context, run_ref, page_cursor, min(limit, 1000)
            )
            page_cursor = page.next_cursor
        events = events[:limit]
    last_cursor = events[-1].event_id.root if events else cursor
    return {
        "events": [item.model_dump(mode="json") for item in events],
        "cursor": last_cursor,
        "next_cursor": page.next_cursor.root if page.next_cursor is not None else None,
        "snapshot_version": page.snapshot_version.root,
    }


@router.get("/api/agent/runs/{run_id}/candidate", summary="读取当前人工审核候选")
async def get_agent_candidate(
    run_id: str,
    request: Request,
    request_id: str = Query(
        default_factory=lambda: uuid.uuid4().hex,
        min_length=1,
        max_length=128,
        pattern=r"^\S(?:.*\S)?$",
    ),
    authorization: str | None = Header(None),
    x_user_role: str = Header("editor", alias="X-User-Role"),
):
    integration, auth, fingerprint = await _agent_identity(
        request, authorization, x_user_role
    )
    context = await _agent_context(
        integration, auth, fingerprint, run_id, request_id, edit_required=False
    )
    run = await integration.use_case.get_run(context, Identifier(run_id))
    if run is None:
        raise DomainError(
            ErrorCode.PROJECT_UNAVAILABLE,
            "任务不存在或当前主体不可访问",
            request_id=request_id,
        )
    state = await integration.service.repository.read_runtime_state(run.run_id) or {}
    pending = state.get("pending_review")
    if not isinstance(pending, Mapping):
        return {"candidate": None}
    review_id = pending.get("review_id")
    artifact_version_id = pending.get("artifact_version_id")
    if not isinstance(review_id, str) or not isinstance(artifact_version_id, str):
        return {"candidate": None}
    candidate = await integration.use_case.read_review_candidate(
        context,
        run.run_id,
        Identifier(review_id),
        Identifier(artifact_version_id),
    )
    return {"candidate": candidate.model_dump(mode="json")}


@router.get("/api/agent/runs/{run_id}/reviews", summary="读取Agent审核与人工决策记录")
async def get_agent_reviews(
    run_id: str,
    request: Request,
    request_id: str = Query(
        default_factory=lambda: uuid.uuid4().hex,
        min_length=1,
        max_length=128,
        pattern=r"^\S(?:.*\S)?$",
    ),
    authorization: str | None = Header(None),
    x_user_role: str = Header("editor", alias="X-User-Role"),
):
    integration, auth, fingerprint = await _agent_identity(
        request, authorization, x_user_role
    )
    context = await _agent_context(
        integration, auth, fingerprint, run_id, request_id, edit_required=False
    )
    run = await integration.use_case.get_run(context, Identifier(run_id))
    if run is None:
        raise DomainError(
            ErrorCode.PROJECT_UNAVAILABLE,
            "任务不存在或当前主体不可访问",
            request_id=request_id,
        )
    reviews = await integration.service.repository.get_reviews(run.run_id)
    items = []
    for review in reviews:
        approval = await integration.service.repository.get_approval_for_artifact(
            run.run_id,
            review.review_id,
            review.artifact.version_id,
        )
        export_formats = await integration.service.export_formats_for_review(
            run.run_id,
            review.review_id,
            review.artifact.version_id,
        )
        items.append(
            {
                "review": review.model_dump(mode="json"),
                "approval": approval.model_dump(mode="json")
                if approval is not None
                else None,
                "export_formats": [
                    "exact-json"
                    if export_format is TextExportFormat.json
                    else export_format.value
                    for export_format in export_formats
                ],
            }
        )
    return {"reviews": items}


@router.get("/api/agent/runs/{run_id}/clarifications", summary="读取待答澄清问题")
async def get_agent_clarifications(
    run_id: str,
    request: Request,
    request_id: str = Query(
        default_factory=lambda: uuid.uuid4().hex,
        min_length=1,
        max_length=128,
        pattern=r"^\S(?:.*\S)?$",
    ),
    authorization: str | None = Header(None),
    x_user_role: str = Header("editor", alias="X-User-Role"),
):
    integration, auth, fingerprint = await _agent_identity(
        request, authorization, x_user_role
    )
    context = await _agent_context(
        integration, auth, fingerprint, run_id, request_id, edit_required=False
    )
    value = await integration.use_case.read_clarifications(context, Identifier(run_id))
    return value.model_dump(mode="json")


@router.get("/api/agent/runs/{run_id}/artifacts", summary="读取Agent产物版本目录")
async def get_agent_artifacts(
    run_id: str,
    request: Request,
    limit: int = Query(default=100, ge=1, le=500),
    cursor: str | None = Query(
        None, min_length=1, max_length=256, pattern=r"^\S(?:.*\S)?$"
    ),
    request_id: str = Query(
        default_factory=lambda: uuid.uuid4().hex,
        min_length=1,
        max_length=128,
        pattern=r"^\S(?:.*\S)?$",
    ),
    authorization: str | None = Header(None),
    x_user_role: str = Header("editor", alias="X-User-Role"),
):
    integration, auth, fingerprint = await _agent_identity(
        request, authorization, x_user_role
    )
    context = await _agent_context(
        integration, auth, fingerprint, run_id, request_id, edit_required=False
    )
    artifacts, next_cursor = await integration.use_case.list_artifacts(
        context,
        Identifier(run_id),
        Identifier(cursor) if cursor else None,
        limit,
    )
    return {
        "artifacts": [item.model_dump(mode="json") for item in artifacts],
        "next_cursor": next_cursor.root if next_cursor else None,
    }


@router.get(
    "/api/agent/projects/{project_id}/artifacts",
    summary="按项目只读列出Agent产物精确版本",
)
async def get_project_agent_artifacts(
    project_id: str,
    request: Request,
    limit: int = Query(default=200, ge=1, le=500),
    authorization: str | None = Header(None),
    x_user_role: str = Header("editor", alias="X-User-Role"),
):
    """项目页“查看 vNNN”入口的数据源：只读，不写任何状态，不调用模型。

    只返回当前主体在该项目下的运行所产生的产物版本；每项带 run_id、精确 version_id、
    content_hash，有审核记录时给出可直接导出该精确版本的 export_uri。
    """
    from urllib.parse import urlencode

    integration, auth, fingerprint = await _agent_identity(
        request, authorization, x_user_role
    )
    run_ids = integration.project_run_ids(auth, fingerprint, project_id)
    items: list[dict[str, Any]] = []
    for run_id in run_ids:
        identifier = Identifier(run_id)
        for artifact in await integration.service.artifacts.list_run_artifacts(
            identifier
        ):
            review = await integration.service.repository.latest_review_for_artifact(
                identifier, artifact.version_id
            )
            review_id = review.review_id.root if review is not None else None
            public = artifact.model_dump(mode="json")
            formats: list[str] = []
            if review is not None:
                formats = [
                    "exact-json"
                    if export_format is TextExportFormat.json
                    else export_format.value
                    for export_format in await integration.service.export_formats_for_review(
                        identifier,
                        review.review_id,
                        artifact.version_id,
                    )
                ]
            items.append(
                {
                    "run_id": run_id,
                    "artifact_id": public["artifact_id"],
                    "version_id": public["version_id"],
                    "revision": public["revision"],
                    "version_label": f"v{int(public['revision']):03d}",
                    "content_hash": public["content_hash"],
                    "lifecycle": public["lifecycle"],
                    "created_at": public["created_at"],
                    "review_id": review_id,
                    "export_formats": formats,
                    "export_uri": (
                        f"/api/agent/runs/{run_id}/export?"
                        + urlencode(
                            {
                                "format": formats[0],
                                "review_id": review_id,
                                "artifact_version_id": public["version_id"],
                            }
                        )
                    )
                    if formats
                    else None,
                }
            )
    truncated = len(items) > limit
    return {
        "project_id": project_id,
        "items": items[:limit],
        "total": len(items),
        "truncated": truncated,
        "data_status": "partial" if truncated else "ok",
        "data_gaps": ["artifact_list_truncated"] if truncated else [],
    }


@router.get("/api/agent/runs/{run_id}/export", summary="按精确审核与产物版本导出")
async def export_agent_artifact(
    run_id: str,
    request: Request,
    format: Literal["exact-json", "markdown", "csv"],
    review_id: str = Query(..., min_length=1, max_length=256, pattern=r"^\S(?:.*\S)?$"),
    artifact_version_id: str = Query(
        ..., min_length=1, max_length=256, pattern=r"^\S(?:.*\S)?$"
    ),
    request_id: str = Query(
        default_factory=lambda: uuid.uuid4().hex,
        min_length=1,
        max_length=128,
        pattern=r"^\S(?:.*\S)?$",
    ),
    authorization: str | None = Header(None),
    x_user_role: str = Header("editor", alias="X-User-Role"),
):
    from urllib.parse import quote

    integration, auth, fingerprint = await _agent_identity(
        request, authorization, x_user_role
    )
    context = await _agent_context(
        integration, auth, fingerprint, run_id, request_id, edit_required=False
    )
    selected_format = (
        TextExportFormat.json if format == "exact-json" else TextExportFormat(format)
    )
    payload = await integration.use_case.export_episode(
        context,
        Identifier(run_id),
        Identifier(review_id),
        Identifier(artifact_version_id),
        selected_format,
    )
    safe_name = quote(payload.filename.replace("\\", "_").replace("/", "_"), safe="-_.")
    return Response(
        content=payload.content,
        media_type=payload.media_type,
        headers={
            "Content-Disposition": f"attachment; filename*=UTF-8''{safe_name}",
            "Cache-Control": "private, no-store",
            "X-Content-Type-Options": "nosniff",
        },
    )


async def _agent_mutation_context(
    request: Request,
    authorization: str | None,
    x_user_role: str,
    run_id: str,
    request_id: str,
):
    integration, auth, fingerprint = await _agent_identity(
        request, authorization, x_user_role
    )
    context = await _agent_context(
        integration, auth, fingerprint, run_id, request_id, edit_required=True
    )
    return integration, context


def _agent_versioned_mutation(payload: AgentMutationRequest) -> VersionedMutation:
    return VersionedMutation(
        expected_version=Version(payload.expected_version),
        idempotency_key=Identifier(payload.idempotency_key),
        request_id=Identifier(payload.request_id),
    )


@router.post(
    "/api/agent/runs/{run_id}/configuration", summary="为暂停运行应用服务端不可变配置"
)
async def apply_agent_configuration(
    run_id: str,
    payload: AgentConfigurationRequest,
    request: Request,
    authorization: str | None = Header(None),
    x_user_role: str = Header("editor", alias="X-User-Role"),
):
    integration, context = await _agent_mutation_context(
        request,
        authorization,
        x_user_role,
        run_id,
        payload.request_id,
    )
    profile = integration.persist_current_profile(payload.config_snapshot_id)
    if profile is None:
        replay = await integration.read_configuration_replay(
            run_id=run_id,
            expected_version=payload.expected_version,
            idempotency_key=payload.idempotency_key,
            config_snapshot_id=payload.config_snapshot_id,
        )
        if replay is not None:
            return _agent_run_payload(replay, integration)
        raise DomainError(
            ErrorCode.CAPABILITY_UNSUPPORTED,
            "配置快照未知或已过期，无法应用",
            request_id=payload.request_id,
        )
    run = await integration.use_case.apply_configuration(
        context,
        Identifier(run_id),
        _agent_versioned_mutation(payload),
        Identifier(payload.config_snapshot_id),
    )
    return _agent_run_payload(run, integration)


@router.post("/api/agent/runs/{run_id}/pause", summary="暂停Agent后续阶段")
async def pause_agent_run(
    run_id: str,
    payload: AgentMutationRequest,
    request: Request,
    authorization: str | None = Header(None),
    x_user_role: str = Header("editor", alias="X-User-Role"),
):
    integration, context = await _agent_mutation_context(
        request, authorization, x_user_role, run_id, payload.request_id
    )
    run = await integration.use_case.pause_run(
        context, Identifier(run_id), _agent_versioned_mutation(payload)
    )
    return _agent_run_payload(run, integration)


@router.post("/api/agent/runs/{run_id}/resume", summary="恢复Agent运行")
async def resume_agent_run(
    run_id: str,
    payload: AgentMutationRequest,
    request: Request,
    authorization: str | None = Header(None),
    x_user_role: str = Header("editor", alias="X-User-Role"),
):
    integration, context = await _agent_mutation_context(
        request, authorization, x_user_role, run_id, payload.request_id
    )
    run = await integration.use_case.resume_run(
        context, Identifier(run_id), _agent_versioned_mutation(payload)
    )
    return _agent_run_payload(run, integration)


@router.post("/api/agent/runs/{run_id}/cancel", summary="终止Agent后续阶段")
async def cancel_agent_run(
    run_id: str,
    payload: AgentMutationRequest,
    request: Request,
    authorization: str | None = Header(None),
    x_user_role: str = Header("editor", alias="X-User-Role"),
):
    integration, context = await _agent_mutation_context(
        request, authorization, x_user_role, run_id, payload.request_id
    )
    run = await integration.use_case.cancel_run(
        context, Identifier(run_id), _agent_versioned_mutation(payload)
    )
    return _agent_run_payload(run, integration)


@router.get("/api/agent/runs/{run_id}/gates", summary="读取Agent运行的持久门禁台账")
async def list_agent_gates(
    run_id: str,
    request: Request,
    request_id: str = Query(
        default_factory=lambda: uuid.uuid4().hex,
        min_length=1,
        max_length=128,
        pattern=r"^\S(?:.*\S)?$",
    ),
    authorization: str | None = Header(None),
    x_user_role: str = Header("editor", alias="X-User-Role"),
):
    integration, auth, fingerprint = await _agent_identity(
        request, authorization, x_user_role
    )
    context = await _agent_context(
        integration, auth, fingerprint, run_id, request_id, edit_required=False
    )
    records = await integration.use_case.list_gates(
        context, Identifier(run_id), request_id
    )
    return {"gates": [_agent_gate_payload(record) for record in records]}


@router.post(
    "/api/agent/runs/{run_id}/gates/{gate_id}/decision",
    summary="提交门禁决策并推进或暂停运行",
)
async def decide_agent_gate(
    run_id: str,
    gate_id: str,
    payload: AgentGateDecisionRequest,
    request: Request,
    authorization: str | None = Header(None),
    x_user_role: str = Header("editor", alias="X-User-Role"),
):
    integration, context = await _agent_mutation_context(
        request, authorization, x_user_role, run_id, payload.request_id
    )
    try:
        gate_ref = Identifier(gate_id)
    except ValueError:
        raise CleanroomException(400, "INVALID_REQUEST", "门禁标识不合法") from None
    result = await integration.use_case.submit_gate_decision(
        context,
        GateDecisionRequest(
            request_id=payload.request_id,
            run_id=Identifier(run_id),
            gate_id=gate_ref,
            target=_GATE_DECISIONS[payload.decision],
            reason=payload.reason,
            expected_version=payload.expected_version,
            idempotency_key=Identifier(payload.idempotency_key),
        ),
    )
    return {"gate": _agent_gate_payload(result.record), "signal": result.signal.value}


@router.post(
    "/api/agent/runs/{run_id}/review", summary="提交绑定精确审核版本的人工作用"
)
async def decide_agent_review(
    run_id: str,
    payload: AgentReviewRequest,
    request: Request,
    authorization: str | None = Header(None),
    x_user_role: str = Header("editor", alias="X-User-Role"),
):
    integration, context = await _agent_mutation_context(
        request, authorization, x_user_role, run_id, payload.request_id
    )
    decision = (
        ApprovalDecision.reject
        if payload.decision == "revise"
        else ApprovalDecision(payload.decision)
    )
    await integration.use_case.submit_review_decision(
        context,
        ReviewDecisionRequest(
            request_id=Identifier(payload.request_id),
            idempotency_key=Identifier(payload.idempotency_key),
            run_id=Identifier(run_id),
            review_id=Identifier(payload.review_id),
            artifact_version_id=Identifier(payload.artifact_version_id),
            expected_version=Version(payload.expected_version),
            decision=decision,
            reason=payload.reason,
        ),
    )
    run_ref = Identifier(run_id)
    approval = await integration.service.repository.get_approval_for_artifact(
        run_ref,
        Identifier(payload.review_id),
        Identifier(payload.artifact_version_id),
    )
    run = await integration.use_case.get_run(context, run_ref)
    return {
        "approval": approval.model_dump(mode="json")
        if isinstance(approval, ApprovalRecord)
        else None,
        "run": _agent_run_payload(run, integration) if run is not None else None,
    }


@router.post(
    "/api/agent/runs/{run_id}/clarifications", summary="提交精确澄清问题的回答"
)
async def answer_agent_clarification(
    run_id: str,
    payload: AgentClarificationRequest,
    request: Request,
    authorization: str | None = Header(None),
    x_user_role: str = Header("editor", alias="X-User-Role"),
):
    integration, context = await _agent_mutation_context(
        request, authorization, x_user_role, run_id, payload.request_id
    )
    result = await integration.use_case.submit_clarification(
        context,
        Identifier(run_id),
        ClarificationAnswerRequest(
            expected_version=Version(payload.expected_version),
            idempotency_key=Identifier(payload.idempotency_key),
            request_id=Identifier(payload.request_id),
            answers={payload.question_id: payload.answer.strip()},
        ),
    )
    return _agent_run_payload(result, integration)


@router.post("/api/agent/runs/{run_id}/rollback", summary="申请绑定CAS版本的阶段回退")
async def rollback_agent_run(
    run_id: str,
    payload: AgentRollbackRequest,
    request: Request,
    authorization: str | None = Header(None),
    x_user_role: str = Header("editor", alias="X-User-Role"),
):
    integration, context = await _agent_mutation_context(
        request, authorization, x_user_role, run_id, payload.request_id
    )
    try:
        target_stage = StageId(payload.target_stage)
    except ValueError:
        raise CleanroomException(400, "INVALID_REQUEST", "回退阶段不合法") from None
    result = await integration.use_case.request_rollback(
        context,
        Identifier(run_id),
        target_stage=target_stage,
        mutation=VersionedMutation(
            expected_version=Version(payload.expected_version),
            idempotency_key=Identifier(payload.idempotency_key),
            request_id=Identifier(payload.request_id),
        ),
    )
    return _agent_run_payload(result, integration)


@router.post(
    "/api/ai/upload",
    summary="上传 AI 附件（真实落盘）",
    status_code=status.HTTP_200_OK,
)
async def upload_ai_files(
    request: Request,
    authorization: str | None = Header(None),
    x_user_role: str = Header("editor", alias="X-User-Role"),
):
    """真实接收 multipart 文件并落盘到 GW_DATA_DIR，返回真实 file_id 与下载 URL。"""
    require_edit_access(authorization, x_user_role)
    content_type = (request.headers.get("content-type") or "").lower()
    if "multipart/form-data" not in content_type:
        raise CleanroomException(
            400, "INVALID_REQUEST", "上传必须使用 multipart/form-data"
        )
    form = await request.form()
    payloads: list[tuple] = []
    for key in ("files", "file"):
        for item in form.getlist(key):
            if hasattr(item, "read"):
                payloads.append(
                    (getattr(item, "filename", "") or "file", await item.read())
                )
        if payloads:
            break
    return cli_runtime.save_uploads(payloads)


@router.get(
    "/api/app-info",
    summary="读取洁净室应用信息",
    status_code=status.HTTP_200_OK,
)
def get_app_info(
    authorization: str | None = Header(None),
    x_user_role: str = Header("editor", alias="X-User-Role"),
) -> dict[str, Any]:
    """返回源码和运行时可证明的信息，不宣称发布授权或外部服务就绪。"""
    require_authenticated(authorization, x_user_role)
    return app_info()


@router.get(
    "/api/chat/config",
    summary="读取服务端 Chat Provider 配置状态（不触发生成）",
    status_code=status.HTTP_200_OK,
)
def chat_configuration(
    authorization: str | None = Header(None),
    x_user_role: str = Header("editor", alias="X-User-Role"),
) -> dict[str, Any]:
    """只读服务端运行配置摘要；不探测网络，不触发可能计费的模型请求。"""
    require_authenticated(authorization, x_user_role)
    return chat_runtime.public_configuration()


def _complete_chat(payload: ChatRequest, *, agent: bool):
    """把 Chat 专属的空吞吐原因放进标准 detail，不透传异常或上游 raw。"""
    try:
        return chat_runtime.complete(payload.model_dump(), agent=agent)
    except CleanroomException as exc:
        return chat_runtime.error_response(exc)


def _sse_data(event: dict[str, Any]) -> str:
    return f"data: {json.dumps(event, ensure_ascii=False, separators=(',', ':'))}\n\n"


def _stream_chat(payload: ChatRequest, *, agent: bool):
    """可选 SSE 流式：同步阶段失败仍返回既有 JSON 错误，成功后逐事件输出。"""
    payload_data = payload.model_dump()
    payload_data.pop("stream", None)
    try:
        handle = chat_runtime.open_chat_stream(payload_data, agent=agent)
    except CleanroomException as exc:
        return chat_runtime.error_response(exc)

    def event_stream():
        try:
            for event in handle.events():
                yield _sse_data(event)
            yield "data: [DONE]\n\n"
        finally:
            handle.close()

    class _DisconnectStreamingResponse(StreamingResponse):
        """监听 ASGI 断连与取消，主动关闭上游句柄并释放槽位。"""

        async def __call__(self, scope, receive, send) -> None:
            disconnected = False

            async def stream_and_close() -> None:
                nonlocal disconnected
                try:
                    await self.stream_response(send)
                except asyncio.CancelledError:
                    raise
                except OSError:
                    disconnected = True
                except Exception:
                    if not disconnected:
                        raise
                finally:
                    handle.close()
                    task_group.cancel_scope.cancel()

            async def watch_disconnect() -> None:
                nonlocal disconnected
                try:
                    while True:
                        message = await receive()
                        if message.get("type") == "http.disconnect":
                            break
                finally:
                    # 断连或取消均先同步关闭上游句柄打断工作线程 recv，再取消任务组避免互相等待。
                    disconnected = True
                    handle.close()
                    task_group.cancel_scope.cancel()

            try:
                async with anyio.create_task_group() as task_group:
                    task_group.start_soon(stream_and_close)
                    await watch_disconnect()
            finally:
                handle.close()

    return _DisconnectStreamingResponse(
        event_stream(),
        media_type="text/event-stream; charset=utf-8",
        headers={"Cache-Control": "no-cache", "X-Accel-Buffering": "no"},
    )


def _chat_response(payload: ChatRequest, *, agent: bool):
    if payload.stream:
        return _stream_chat(payload, agent=agent)
    return _complete_chat(payload, agent=agent)


@router.post(
    "/api/chat",
    summary="对话请求（配置驱动真实调用；无配置失败关闭；支持可选 SSE 流式）",
    status_code=status.HTTP_200_OK,
)
def chat(
    payload: ChatRequest,
    authorization: str | None = Header(None),
    x_user_role: str = Header("editor", alias="X-User-Role"),
):
    """只按服务端运行配置路由；一次用户动作最多产生一次真实请求。"""
    require_edit_access(authorization, x_user_role)
    return _chat_response(payload, agent=False)


@router.post(
    "/api/chat/agent",
    summary="智能体对话请求（配置驱动真实调用；无配置失败关闭；支持可选 SSE 流式）",
    status_code=status.HTTP_200_OK,
)
def chat_agent(
    payload: ChatRequest,
    request: Request,
    authorization: str | None = Header(None),
    x_user_role: str = Header("editor", alias="X-User-Role"),
):
    """只按服务端运行配置路由；携带全局场景上下文时分流至分场景工具闭环。"""
    auth = require_edit_access(authorization, x_user_role)
    extra = payload.model_extra or {}
    scoped_context = extra.get("context")
    enable_tools = bool(extra.get("enable_tools", False))
    integration = getattr(request.app.state, "agent_integration", None)
    if (
        not payload.stream
        and integration is not None
        and hasattr(integration, "handle_global_agent_chat")
        and (isinstance(scoped_context, Mapping) or enable_tools)
    ):
        return integration.handle_global_agent_chat(
            message=payload.message,
            context=scoped_context if isinstance(scoped_context, Mapping) else {},
            session_id=str(extra.get("session_id") or "gw-global-default"),
            auth=auth,
            explicit_tool=(
                extra.get("tool_name")
                if isinstance(extra.get("tool_name"), str)
                else (
                    extra.get("explicit_tool")
                    if isinstance(extra.get("explicit_tool"), str)
                    else None
                )
            ),
            tool_arguments=extra.get("tool_arguments") if isinstance(extra.get("tool_arguments"), Mapping) else None,
            direct_execute=bool(extra.get("direct_execute", False)),
            ttl_seconds=extra.get("ttl_seconds") if isinstance(extra.get("ttl_seconds"), int) else None,
        )
    return _chat_response(payload, agent=True)


def _require_global_agent_integration(request: Request) -> Any:
    integration = getattr(request.app.state, "agent_integration", None)
    if integration is None or not hasattr(integration, "get_global_plan"):
        raise CleanroomException(
            503, "AGENT_RUNTIME_UNAVAILABLE", "全局智能体运行期尚未就绪"
        )
    return integration


@router.get(
    "/api/agent/global/plans/{plan_id}",
    summary="冷读全局智能体确认计划卡状态与审计回执",
    status_code=status.HTTP_200_OK,
)
def get_global_agent_plan(
    plan_id: str,
    request: Request,
    authorization: str | None = Header(None),
    x_user_role: str = Header("editor", alias="X-User-Role"),
) -> dict[str, Any]:
    auth = require_authenticated(authorization, x_user_role)
    return _require_global_agent_integration(request).get_global_plan(plan_id, auth=auth)


@router.post(
    "/api/agent/global/plans/{plan_id}/confirm",
    summary="确认并幂等执行全局智能体计划卡",
    status_code=status.HTTP_200_OK,
)
async def confirm_global_agent_plan(
    plan_id: str,
    request: Request,
    body: dict[str, Any] | None = Body(default=None),
    authorization: str | None = Header(None),
    x_user_role: str = Header("editor", alias="X-User-Role"),
) -> dict[str, Any]:
    auth = require_edit_access(authorization, x_user_role)
    payload = body if isinstance(body, dict) else {}
    raw_ver = payload.get("expected_version")
    expected_version = (
        int(raw_ver) if isinstance(raw_ver, int) and not isinstance(raw_ver, bool) else None
    )
    from gw.core.session import SESSION_COOKIE_NAME

    retry = bool(payload.get("retry", False))
    session_token = str(request.cookies.get(SESSION_COOKIE_NAME) or "")
    return await _require_global_agent_integration(request).confirm_global_plan(
        plan_id,
        auth=auth,
        session_token=session_token,
        expected_version=expected_version,
        retry=retry,
    )


@router.post(
    "/api/agent/global/plans/{plan_id}/cancel",
    summary="取消并作废全局智能体确认计划卡",
    status_code=status.HTTP_200_OK,
)
def cancel_global_agent_plan(
    plan_id: str,
    request: Request,
    body: dict[str, Any] | None = Body(default=None),
    authorization: str | None = Header(None),
    x_user_role: str = Header("editor", alias="X-User-Role"),
) -> dict[str, Any]:
    auth = require_edit_access(authorization, x_user_role)
    payload = body if isinstance(body, dict) else {}
    reason = str(payload.get("reason") or "")
    return _require_global_agent_integration(request).cancel_global_plan(
        plan_id, auth=auth, reason=reason
    )


@router.get("/api/cli/setup", summary="读取 CLI 引导配置")
def get_cli_setup(
    response: Response,
    authorization: str | None = Header(None),
    x_user_role: str = Header("editor", alias="X-User-Role"),
) -> dict[str, Any]:
    require_governance_access(authorization, x_user_role)
    _set_private_cli_headers(response)
    return {**cli_adapters.read_config(), "environment_override": cli_runtime.cli_execution_enabled()}


@router.put("/api/cli/setup", summary="修改 CLI 引导配置")
def put_cli_setup(
    payload: CliSetupRequest,
    response: Response,
    authorization: str | None = Header(None),
    x_user_role: str = Header("editor", alias="X-User-Role"),
) -> dict[str, Any]:
    require_governance_access(authorization, x_user_role)
    _set_private_cli_headers(response)
    return cli_adapters.update_config(payload.expected_version, payload.enabled, payload.google_cli)


@router.get("/api/cli/discovery/{provider}", summary="读取服务器 CLI 路径观察")
def cli_discovery(
    provider: Literal["codex", "gemini", "agy", "libtv", "kling"],
    response: Response,
    authorization: str | None = Header(None),
    x_user_role: str = Header("editor", alias="X-User-Role"),
) -> dict[str, Any]:
    require_authenticated(authorization, x_user_role)
    _set_private_cli_headers(response)
    return cli_adapters.discovery(provider)


@router.post("/api/cli/probe/{provider}", summary="检查服务器 CLI 是否可运行")
def cli_probe_version(
    provider: Literal["jimeng", "codex", "gemini", "agy", "kling"],
    response: Response,
    authorization: str | None = Header(None),
    x_user_role: str = Header("editor", alias="X-User-Role"),
) -> dict[str, Any]:
    if provider in {"jimeng", "kling"}:
        require_governance_access(authorization, x_user_role)
    else:
        require_authenticated(authorization, x_user_role)
    _set_private_cli_headers(response)
    return cli_adapters.probe_version(provider)


@router.get("/api/cli/codex/login-status", summary="观察 Codex 登录状态")
def codex_login_observation(
    response: Response,
    authorization: str | None = Header(None),
    x_user_role: str = Header("editor", alias="X-User-Role"),
) -> dict[str, Any]:
    context = require_governance_access(authorization, x_user_role)
    _set_private_cli_headers(response)
    return cli_adapters.codex_login_observation(cli_runtime.codex_login_controller, cli_runtime.stable_cli_actor_key(context))


@router.get("/api/cli/login-guide/{provider}", summary="读取 Google CLI 服务端登录指引")
def google_cli_login_guide(
    provider: Literal["gemini", "agy"],
    response: Response,
    authorization: str | None = Header(None),
    x_user_role: str = Header("editor", alias="X-User-Role"),
) -> dict[str, Any]:
    require_governance_access(authorization, x_user_role)
    _set_private_cli_headers(response)
    return cli_adapters.google_login_guide(provider)


@router.post("/api/cli/codex/login", summary="启动 Codex 设备授权")
def codex_login_start(
    response: Response,
    authorization: str | None = Header(None),
    x_user_role: str = Header("editor", alias="X-User-Role"),
) -> dict[str, Any]:
    context = require_governance_access(authorization, x_user_role)
    _set_private_cli_headers(response)
    if not cli_adapters.read_config()["enabled"]:
        raise CleanroomException(503, "CLI_EXECUTION_DISABLED", "请先启用 CLI 账户操作")
    executable = cli_runtime.find_cli("codex")
    if not executable:
        raise CleanroomException(503, "CLI_NOT_FOUND", "服务器未发现 Codex CLI")
    return cli_runtime.codex_login_controller.start_login(
        cli_runtime.stable_cli_actor_key(context), executable, "/api/cli/codex/login"
    )


@router.get("/api/cli/codex/login", summary="读取 Codex 授权进程状态")
def codex_login_progress(
    response: Response,
    authorization: str | None = Header(None),
    x_user_role: str = Header("editor", alias="X-User-Role"),
) -> dict[str, Any]:
    context = require_governance_access(authorization, x_user_role)
    _set_private_cli_headers(response)
    return cli_runtime.codex_login_controller.status(
        cli_runtime.stable_cli_actor_key(context), "/api/cli/codex/login"
    )


@router.get("/api/cli/install/agy", summary="读取 Antigravity CLI 安装状态")
def agy_install_status(
    response: Response,
    authorization: str | None = Header(None),
    x_user_role: str = Header("editor", alias="X-User-Role"),
) -> dict[str, Any]:
    require_governance_access(authorization, x_user_role)
    _set_private_cli_headers(response)
    return cli_install.status()


@router.post("/api/cli/install/agy", summary="安装固定版本 Antigravity CLI")
def agy_install_start(
    payload: CliInstallRequest,
    response: Response,
    authorization: str | None = Header(None),
    x_user_role: str = Header("editor", alias="X-User-Role"),
) -> dict[str, Any]:
    require_governance_access(authorization, x_user_role)
    _set_private_cli_headers(response)
    return cli_install.start()


@router.get("/api/cli/install/codex", summary="读取 Codex CLI 安装状态")
def codex_install_status(
    response: Response,
    authorization: str | None = Header(None),
    x_user_role: str = Header("editor", alias="X-User-Role"),
) -> dict[str, Any]:
    require_governance_access(authorization, x_user_role)
    _set_private_cli_headers(response)
    return cli_install.codex_status()


@router.post("/api/cli/install/codex", summary="安装固定版本 Codex CLI")
def codex_install_start(
    payload: CliInstallRequest,
    response: Response,
    authorization: str | None = Header(None),
    x_user_role: str = Header("editor", alias="X-User-Role"),
) -> dict[str, Any]:
    require_governance_access(authorization, x_user_role)
    _set_private_cli_headers(response)
    return cli_install.codex_start()


@router.get("/api/cli/install/gemini", summary="读取 Gemini CLI 安装状态")
def gemini_install_status(
    response: Response,
    authorization: str | None = Header(None),
    x_user_role: str = Header("editor", alias="X-User-Role"),
) -> dict[str, Any]:
    require_governance_access(authorization, x_user_role)
    _set_private_cli_headers(response)
    return cli_install.gemini_status()


@router.post("/api/cli/install/gemini", summary="安装固定版本 Gemini CLI")
def gemini_install_start(
    payload: CliInstallRequest,
    response: Response,
    authorization: str | None = Header(None),
    x_user_role: str = Header("editor", alias="X-User-Role"),
) -> dict[str, Any]:
    require_governance_access(authorization, x_user_role)
    _set_private_cli_headers(response)
    return cli_install.gemini_start()


@router.get("/api/cli/libtv/status", summary="探测 LibTV CLI 环境与登录状态")
def libtv_status(
    response: Response,
    profile_id: str = Query("default", min_length=1, max_length=64),
    authorization: str | None = Header(None),
    x_user_role: str = Header("editor", alias="X-User-Role"),
) -> dict[str, Any]:
    context = require_governance_access(authorization, x_user_role)
    _set_private_cli_headers(response)
    return cli_libtv.status_overview(
        profile_id, cli_runtime.stable_cli_actor_key(context)
    )


@router.get("/api/cli/libtv/install", summary="读取 LibTV CLI 安装计划与任务状态")
def libtv_install_status(
    response: Response,
    authorization: str | None = Header(None),
    x_user_role: str = Header("editor", alias="X-User-Role"),
) -> dict[str, Any]:
    require_governance_access(authorization, x_user_role)
    _set_private_cli_headers(response)
    return cli_libtv.install_plan()


@router.post("/api/cli/libtv/install", summary="受控安装或升级 LibTV CLI")
def libtv_install_start(
    payload: LibtvInstallRequest,
    response: Response,
    authorization: str | None = Header(None),
    x_user_role: str = Header("editor", alias="X-User-Role"),
) -> dict[str, Any]:
    require_governance_access(authorization, x_user_role)
    _set_private_cli_headers(response)
    if payload.action == "upgrade":
        return cli_libtv.upgrade()
    return cli_libtv.install()


@router.post("/api/cli/libtv/install/cancel", summary="取消进行中的 LibTV CLI 安装或升级")
def libtv_install_cancel(
    response: Response,
    authorization: str | None = Header(None),
    x_user_role: str = Header("editor", alias="X-User-Role"),
) -> dict[str, Any]:
    require_governance_access(authorization, x_user_role)
    _set_private_cli_headers(response)
    return cli_libtv.cancel_install()


@router.get("/api/cli/libtv/models", summary="读取 LibTV CLI 模型目录")
def libtv_models(
    response: Response,
    type: Literal["video", "image"] = Query(...),
    profile_id: str = Query("default", min_length=1, max_length=64),
    authorization: str | None = Header(None),
    x_user_role: str = Header("editor", alias="X-User-Role"),
) -> list[dict[str, str]]:
    require_governance_access(authorization, x_user_role)
    _set_private_cli_headers(response)
    return cli_libtv.list_models(profile_id, type)


@router.post("/api/cli/libtv/login/phone/start", summary="发起 LibTV 手机验证码登录")
def libtv_login_phone_start(
    payload: LibtvPhoneStartRequest,
    response: Response,
    authorization: str | None = Header(None),
    x_user_role: str = Header("editor", alias="X-User-Role"),
) -> dict[str, Any]:
    context = require_governance_access(authorization, x_user_role)
    _set_private_cli_headers(response)
    return cli_libtv.start_phone_login(
        payload.profile_id,
        cli_runtime.stable_cli_actor_key(context),
        payload.phone,
        captcha=payload.captcha,
    )


@router.post("/api/cli/libtv/login/phone/verify", summary="校验 LibTV 手机验证码并复检状态")
def libtv_login_phone_verify(
    payload: LibtvPhoneVerifyRequest,
    response: Response,
    authorization: str | None = Header(None),
    x_user_role: str = Header("editor", alias="X-User-Role"),
) -> dict[str, Any]:
    context = require_governance_access(authorization, x_user_role)
    _set_private_cli_headers(response)
    return cli_libtv.verify_phone_login(
        payload.profile_id,
        cli_runtime.stable_cli_actor_key(context),
        payload.code,
        phone=payload.phone,
    )


@router.post("/api/cli/libtv/login/web/start", summary="发起 LibTV 浏览器 OAuth 登录")
def libtv_login_web_start(
    payload: LibtvWebStartRequest,
    response: Response,
    authorization: str | None = Header(None),
    x_user_role: str = Header("editor", alias="X-User-Role"),
) -> dict[str, Any]:
    context = require_governance_access(authorization, x_user_role)
    _set_private_cli_headers(response)
    return cli_libtv.start_web_login(
        payload.profile_id, cli_runtime.stable_cli_actor_key(context)
    )


@router.get("/api/cli/libtv/login/web/status", summary="读取 LibTV 登录任务状态（慢链仅向原发起者一次性内存交付）")
def libtv_login_web_status(
    response: Response,
    profile_id: str = Query(..., min_length=1, max_length=64),
    authorization: str | None = Header(None),
    x_user_role: str = Header("editor", alias="X-User-Role"),
) -> dict[str, Any]:
    context = require_governance_access(authorization, x_user_role)
    _set_private_cli_headers(response)
    return cli_libtv.login_status(
        profile_id, cli_runtime.stable_cli_actor_key(context)
    )


@router.post("/api/cli/libtv/login/cancel", summary="取消 LibTV 登录任务")
def libtv_login_cancel(
    payload: LibtvLoginCancelRequest,
    response: Response,
    authorization: str | None = Header(None),
    x_user_role: str = Header("editor", alias="X-User-Role"),
) -> dict[str, Any]:
    context = require_governance_access(authorization, x_user_role)
    _set_private_cli_headers(response)
    return cli_libtv.cancel_login(
        payload.profile_id,
        cli_runtime.stable_cli_actor_key(context),
        job_id=payload.job_id,
    )


@router.post("/api/cli/libtv/logout", summary="退出托管 LibTV CLI 档案登录")
def libtv_logout(
    payload: LibtvLogoutRequest,
    response: Response,
    authorization: str | None = Header(None),
    x_user_role: str = Header("editor", alias="X-User-Role"),
) -> dict[str, Any]:
    context = require_governance_access(authorization, x_user_role)
    _set_private_cli_headers(response)
    result = cli_libtv.logout(
        payload.profile_id, cli_runtime.stable_cli_actor_key(context)
    )
    if result.get("state") in {"failed", "unknown"}:
        response.status_code = 503
    return result


@router.get("/api/cli/libtv/profiles", summary="读取 LibTV CLI 多账户档案列表")
def libtv_profiles_list(
    response: Response,
    authorization: str | None = Header(None),
    x_user_role: str = Header("editor", alias="X-User-Role"),
) -> dict[str, Any]:
    require_governance_access(authorization, x_user_role)
    _set_private_cli_headers(response)
    return cli_libtv.list_profiles_payload()


@router.post(
    "/api/cli/libtv/profiles",
    status_code=status.HTTP_201_CREATED,
    summary="创建托管 LibTV CLI 档案",
)
def libtv_profiles_create(
    payload: LibtvProfileCreateRequest,
    response: Response,
    authorization: str | None = Header(None),
    x_user_role: str = Header("editor", alias="X-User-Role"),
) -> dict[str, Any]:
    require_governance_access(authorization, x_user_role)
    _set_private_cli_headers(response)
    return cli_libtv.create_profile_payload(payload.label, payload.expected_version)


@router.patch(
    "/api/cli/libtv/profiles/{profile_id}",
    summary="更新 LibTV CLI 档案名称或默认指向",
)
def libtv_profiles_patch(
    profile_id: str,
    payload: LibtvProfilePatchRequest,
    response: Response,
    authorization: str | None = Header(None),
    x_user_role: str = Header("editor", alias="X-User-Role"),
) -> dict[str, Any]:
    require_governance_access(authorization, x_user_role)
    _set_private_cli_headers(response)
    return cli_libtv.update_profile_payload(
        profile_id,
        payload.expected_version,
        label=payload.label,
        set_default=payload.set_default is True,
    )


@router.delete(
    "/api/cli/libtv/profiles/{profile_id}",
    summary="删除托管 LibTV CLI 档案",
)
def libtv_profiles_delete(
    profile_id: str,
    payload: LibtvProfileDeleteRequest,
    response: Response,
    authorization: str | None = Header(None),
    x_user_role: str = Header("editor", alias="X-User-Role"),
) -> dict[str, Any]:
    require_governance_access(authorization, x_user_role)
    _set_private_cli_headers(response)
    return cli_libtv.delete_profile_payload(profile_id, payload.expected_version)


@router.get("/api/cli/kling/status", summary="探测可灵 CLI 环境、区域与登录状态")
def kling_status(
    response: Response,
    profile_id: str = Query("default", min_length=1, max_length=64),
    authorization: str | None = Header(None),
    x_user_role: str = Header("editor", alias="X-User-Role"),
) -> dict[str, Any]:
    require_governance_access(authorization, x_user_role)
    _set_private_cli_headers(response)
    return cli_kling.status_overview(profile_id)


@router.get("/api/cli/kling/install", summary="读取可灵 CLI 双区安装计划与任务状态")
def kling_install_status(
    response: Response,
    authorization: str | None = Header(None),
    x_user_role: str = Header("editor", alias="X-User-Role"),
) -> dict[str, Any]:
    require_governance_access(authorization, x_user_role)
    _set_private_cli_headers(response)
    return cli_kling.install_plan()


@router.post("/api/cli/kling/install", summary="受控安装或升级指定区域可灵 CLI")
def kling_install_start(
    payload: KlingInstallRequest,
    response: Response,
    authorization: str | None = Header(None),
    x_user_role: str = Header("editor", alias="X-User-Role"),
) -> dict[str, Any]:
    require_governance_access(authorization, x_user_role)
    _set_private_cli_headers(response)
    return cli_kling.start_install(payload.region, payload.action)


@router.post("/api/cli/kling/install/cancel", summary="取消指定区域进行中的可灵 CLI 安装或升级")
def kling_install_cancel(
    payload: KlingInstallCancelRequest,
    response: Response,
    authorization: str | None = Header(None),
    x_user_role: str = Header("editor", alias="X-User-Role"),
) -> dict[str, Any]:
    require_governance_access(authorization, x_user_role)
    _set_private_cli_headers(response)
    return cli_kling.cancel_install(payload.region, job_id=payload.job_id)


@router.get("/api/cli/kling/models", summary="读取可灵 CLI 模型目录与参数规格")
def kling_models(
    response: Response,
    profile_id: str = Query("default", min_length=1, max_length=64),
    authorization: str | None = Header(None),
    x_user_role: str = Header("editor", alias="X-User-Role"),
) -> dict[str, Any]:
    require_governance_access(authorization, x_user_role)
    _set_private_cli_headers(response)
    return cli_kling.kling_get_model_schema(profile_id)


@router.get("/api/cli/kling/account", summary="读取可灵 CLI 会员类型与灵感值余额")
def kling_account(
    response: Response,
    profile_id: str = Query("default", min_length=1, max_length=64),
    authorization: str | None = Header(None),
    x_user_role: str = Header("editor", alias="X-User-Role"),
) -> dict[str, Any]:
    require_governance_access(authorization, x_user_role)
    _set_private_cli_headers(response)
    return cli_kling.account_overview(profile_id)


@router.post("/api/cli/kling/login/start", summary="发起托管可灵 CLI 浏览器 OAuth 登录")
def kling_login_start(
    payload: KlingLoginStartRequest,
    response: Response,
    authorization: str | None = Header(None),
    x_user_role: str = Header("editor", alias="X-User-Role"),
) -> dict[str, Any]:
    context = require_governance_access(authorization, x_user_role)
    _set_private_cli_headers(response)
    return cli_kling.start_login(
        payload.profile_id, cli_runtime.stable_cli_actor_key(context)
    )


@router.get("/api/cli/kling/login/status", summary="只读查询可灵 CLI 登录状态与一次性 OAuth 链接")
def kling_login_status(
    response: Response,
    profile_id: str = Query(..., min_length=1, max_length=64),
    authorization: str | None = Header(None),
    x_user_role: str = Header("editor", alias="X-User-Role"),
) -> dict[str, Any]:
    context = require_governance_access(authorization, x_user_role)
    _set_private_cli_headers(response)
    return cli_kling.login_status(
        profile_id, cli_runtime.stable_cli_actor_key(context)
    )


@router.post("/api/cli/kling/login/cancel", summary="取消可灵 CLI 登录任务")
def kling_login_cancel(
    payload: KlingLoginCancelRequest,
    response: Response,
    authorization: str | None = Header(None),
    x_user_role: str = Header("editor", alias="X-User-Role"),
) -> dict[str, Any]:
    context = require_governance_access(authorization, x_user_role)
    _set_private_cli_headers(response)
    return cli_kling.cancel_login(
        payload.profile_id,
        cli_runtime.stable_cli_actor_key(context),
        job_id=payload.job_id,
    )


@router.post("/api/cli/kling/logout", summary="退出托管可灵 CLI 档案登录")
def kling_logout(
    payload: KlingLogoutRequest,
    response: Response,
    authorization: str | None = Header(None),
    x_user_role: str = Header("editor", alias="X-User-Role"),
) -> dict[str, Any]:
    require_governance_access(authorization, x_user_role)
    _set_private_cli_headers(response)
    return cli_kling.logout(payload.profile_id)


@router.get("/api/cli/kling/profiles", summary="读取可灵 CLI 多账户档案列表")
def kling_profiles_list(
    response: Response,
    authorization: str | None = Header(None),
    x_user_role: str = Header("editor", alias="X-User-Role"),
) -> dict[str, Any]:
    require_governance_access(authorization, x_user_role)
    _set_private_cli_headers(response)
    return cli_kling.list_profiles()


@router.post(
    "/api/cli/kling/profiles",
    status_code=status.HTTP_201_CREATED,
    summary="创建托管可灵 CLI 档案",
)
def kling_profiles_create(
    payload: KlingProfileCreateRequest,
    response: Response,
    authorization: str | None = Header(None),
    x_user_role: str = Header("editor", alias="X-User-Role"),
) -> dict[str, Any]:
    require_governance_access(authorization, x_user_role)
    _set_private_cli_headers(response)
    return cli_kling.create_profile(
        payload.label, payload.region, payload.expected_version
    )


@router.patch(
    "/api/cli/kling/profiles/{profile_id}",
    summary="更新可灵 CLI 档案名称或默认指向",
)
def kling_profiles_patch(
    profile_id: str,
    payload: KlingProfilePatchRequest,
    response: Response,
    authorization: str | None = Header(None),
    x_user_role: str = Header("editor", alias="X-User-Role"),
) -> dict[str, Any]:
    require_governance_access(authorization, x_user_role)
    _set_private_cli_headers(response)
    return cli_kling.update_profile(
        profile_id,
        payload.expected_version,
        label=payload.label,
        set_default=payload.set_default is True,
    )


@router.delete(
    "/api/cli/kling/profiles/{profile_id}",
    summary="删除托管可灵 CLI 档案",
)
def kling_profiles_delete(
    profile_id: str,
    payload: KlingProfileDeleteRequest,
    response: Response,
    authorization: str | None = Header(None),
    x_user_role: str = Header("editor", alias="X-User-Role"),
) -> dict[str, Any]:
    require_governance_access(authorization, x_user_role)
    _set_private_cli_headers(response)
    return cli_kling.delete_profile(profile_id, payload.expected_version)


@router.get(
    "/api/codex/status",
    summary="读取 GPT CLI 本机路径观察状态",
    status_code=status.HTTP_200_OK,
)
def codex_status(
    authorization: str | None = Header(None),
    x_user_role: str = Header("editor", alias="X-User-Role"),
) -> dict[str, Any]:
    """只观察 PATH，不执行 codex 命令。"""
    require_authenticated(authorization, x_user_role)
    return cli_status("codex")


@router.post(
    "/api/codex/help",
    summary="读取 GPT CLI 帮助（配置驱动真实执行）",
    status_code=status.HTTP_200_OK,
)
def codex_help(
    payload: CliHelpRequest = Body(default_factory=CliHelpRequest),
    authorization: str | None = Header(None),
    x_user_role: str = Header("editor", alias="X-User-Role"),
):
    """仅当 GW_CLI_EXECUTION=1 且命令存在时执行固定 `--help`；不执行调用方命令文本。"""
    require_edit_access(authorization, x_user_role)
    return cli_runtime.cli_help("codex", "/api/codex/help")


@router.get(
    "/api/gemini-cli/status",
    summary="读取 Antigravity CLI 本机路径观察状态",
    status_code=status.HTTP_200_OK,
)
def gemini_cli_status(
    authorization: str | None = Header(None),
    x_user_role: str = Header("editor", alias="X-User-Role"),
) -> dict[str, Any]:
    """只观察 PATH，不执行 gemini/antigravity 命令。"""
    require_authenticated(authorization, x_user_role)
    return cli_status("gemini-cli")


@router.post(
    "/api/gemini-cli/help",
    summary="读取 Antigravity CLI 帮助（配置驱动真实执行）",
    status_code=status.HTTP_200_OK,
)
def gemini_cli_help(
    payload: CliHelpRequest = Body(default_factory=CliHelpRequest),
    authorization: str | None = Header(None),
    x_user_role: str = Header("editor", alias="X-User-Role"),
):
    """仅当 GW_CLI_EXECUTION=1 且命令存在时执行固定 `--help`；不执行调用方命令文本。"""
    require_edit_access(authorization, x_user_role)
    return cli_runtime.cli_help("gemini-cli", "/api/gemini-cli/help")


@router.get(
    "/api/jimeng/credit",
    summary="读取 Dreamina CLI 余额（治理权限、固定 user_credit）",
    status_code=status.HTTP_200_OK,
)
def jimeng_credit(
    response: Response,
    authorization: str | None = Header(None),
    x_user_role: str = Header("editor", alias="X-User-Role"),
):
    """仅治理角色可查询服务器本机共享账户；余额查询只由显式按钮触发。"""
    context = require_governance_access(authorization, x_user_role)
    _set_private_cli_headers(response)
    return cli_runtime.jimeng_credit(context)


@router.post(
    "/api/jimeng/help",
    summary="读取即梦 CLI 帮助（配置驱动真实执行）",
    status_code=status.HTTP_200_OK,
)
def jimeng_help(
    payload: CliHelpRequest = Body(default_factory=CliHelpRequest),
    authorization: str | None = Header(None),
    x_user_role: str = Header("editor", alias="X-User-Role"),
):
    """仅当 GW_CLI_EXECUTION=1 且命令存在时执行固定 `--help`；不执行调用方命令文本。"""
    require_edit_access(authorization, x_user_role)
    return cli_runtime.cli_help("jimeng", "/api/jimeng/help")


@router.post(
    "/api/jimeng/login/start",
    summary="启动 Dreamina CLI Device Flow 登录（治理权限）",
    status_code=status.HTTP_200_OK,
)
def jimeng_login_start(
    response: Response,
    authorization: str | None = Header(None),
    x_user_role: str = Header("editor", alias="X-User-Role"),
):
    """200仅表示接管/观察单实例登录进程，不代表账户已登录。"""
    context = require_governance_access(authorization, x_user_role)
    _set_private_cli_headers(response)
    return cli_runtime.jimeng_login_start(context)


@router.get(
    "/api/jimeng/login/status",
    summary="读取 Dreamina CLI 最近一次登录操作观察",
    status_code=status.HTTP_200_OK,
)
def jimeng_login_status(
    response: Response,
    authorization: str | None = Header(None),
    x_user_role: str = Header("editor", alias="X-User-Role"),
) -> dict[str, Any]:
    """只返回本进程最后一次操作观测；重启/失败均不伪称未登录。"""
    context = require_governance_access(authorization, x_user_role)
    _set_private_cli_headers(response)
    return cli_runtime.jimeng_login_status(context)


@router.post(
    "/api/jimeng/logout",
    summary="退出 Dreamina CLI 登录（治理权限）",
    status_code=status.HTTP_200_OK,
)
def jimeng_logout(
    response: Response,
    authorization: str | None = Header(None),
    x_user_role: str = Header("editor", alias="X-User-Role"),
):
    """只运行固定 logout；若登录仍运行则409拒绝，不隐式取消。"""
    context = require_governance_access(authorization, x_user_role)
    _set_private_cli_headers(response)
    return cli_runtime.jimeng_logout(context)


@router.get(
    "/api/jimeng/status",
    summary="读取 Dreamina CLI 最近一次操作观察（兼容路径）",
    status_code=status.HTTP_200_OK,
)
def jimeng_status(
    response: Response,
    authorization: str | None = Header(None),
    x_user_role: str = Header("editor", alias="X-User-Role"),
) -> dict[str, Any]:
    """兼容状态路径与登录状态共用单一控制器与主体隔离。"""
    context = require_governance_access(authorization, x_user_role)
    _set_private_cli_headers(response)
    path_observation = cli_status("jimeng")
    account_observation = cli_runtime.jimeng_login_status(context, "/api/jimeng/status")
    result = {**path_observation, **account_observation}
    result["execution_enabled"] = bool(
        path_observation["execution_enabled"] or cli_adapters.read_config()["enabled"]
    )
    result["data_gaps"] = list(
        dict.fromkeys(
            path_observation["data_gaps"] + account_observation.get("data_gaps", [])
        )
    )
    if result["execution_enabled"]:
        result["data_gaps"] = [gap for gap in result["data_gaps"] if gap != "cli_execution_disabled"]
    return result


class JimengImageGenerateRequest(BaseModel):
    """即梦 CLI 生图请求体（支持文生图与图生图）。"""

    model_config = ConfigDict(extra="forbid")
    prompt: str = Field(..., min_length=1, max_length=20_000)
    model: str = Field(..., min_length=1, max_length=128)
    provider_id: str = Field("jimeng", min_length=1, max_length=128)
    aspect_ratio: str = Field("1:1", min_length=1, max_length=16)
    resolution_type: str | None = Field(None, max_length=16)
    images: list[str] = Field(default_factory=list, max_length=10)
    poll_seconds: int = Field(0, ge=0, le=60)


@router.post(
    "/api/jimeng/images/generate",
    summary="通过 Dreamina CLI 提交生图任务（text2image / image2image）",
    status_code=status.HTTP_200_OK,
)
def jimeng_generate_image(
    payload: JimengImageGenerateRequest,
    response: Response,
    authorization: str | None = Header(None),
    x_user_role: str = Header("editor", alias="X-User-Role"),
) -> dict[str, Any]:
    """校验已配置的即梦平台与生图模型后，调用受控 Dreamina CLI 生图。"""
    require_edit_access(authorization, x_user_role)
    _set_private_cli_headers(response)
    from gw.settings import execution_config

    try:
        provider = execution_config.resolve_provider(
            payload.provider_id, capability="image"
        )
    except execution_config.RuntimeConfigError:
        raise CleanroomException(
            503, "IMAGE_PROVIDER_MISCONFIGURED", "即梦生图 Provider 配置无效"
        ) from None
    if not provider or provider.protocol != "jimeng":
        raise CleanroomException(
            503, "IMAGE_PROVIDER_NOT_CONFIGURED", "未启用即梦 CLI 生图平台配置"
        )
    if payload.model not in provider.models:
        raise CleanroomException(
            422, "IMAGE_MODEL_UNSUPPORTED", "所选即梦生图模型未在平台配置中启用"
        )
    return cli_runtime.jimeng_submit_image(
        prompt=payload.prompt,
        model_version=payload.model,
        aspect_ratio=payload.aspect_ratio,
        resolution_type=payload.resolution_type,
        images=payload.images or None,
        poll_seconds=payload.poll_seconds,
        endpoint="/api/jimeng/images/generate",
    )


@router.get(
    "/api/jimeng/tasks/{submit_id}",
    summary="查询 Dreamina CLI 异步生成任务结果",
    status_code=status.HTTP_200_OK,
)
def jimeng_task_result(
    submit_id: str,
    response: Response,
    authorization: str | None = Header(None),
    x_user_role: str = Header("editor", alias="X-User-Role"),
) -> dict[str, Any]:
    """通过固定 query_result 子命令查询即梦 CLI 任务状态与产物链接。"""
    import re

    require_edit_access(authorization, x_user_role)
    _set_private_cli_headers(response)
    if (
        not re.fullmatch(r"[A-Za-z0-9_.:-]{1,256}", submit_id or "")
        or ".." in (submit_id or "")
    ):
        raise CleanroomException(400, "INVALID_REQUEST", "submit_id 格式不合法")
    return cli_runtime.jimeng_query_result(
        submit_id, endpoint=f"/api/jimeng/tasks/{submit_id}"
    )


IMAGE_GEN_UPSTREAM_TIMEOUT_SECONDS = 60.0
_SUPPORTED_HTTP_IMAGE_PROTOCOLS = frozenset({"openai", "apimart", "grok"})
_SUPPORTED_HTTP_IMAGE_REQUEST_MODES = frozenset(
    {"", "openai", "openai-json", "newapi-sync-image"}
)
_ASPECT_RATIO_TO_SIZE = {
    "1:1": "1024x1024",
    "16:9": "1344x768",
    "9:16": "768x1344",
    "4:3": "1152x896",
    "3:4": "896x1152",
    "3:2": "1248x832",
    "2:3": "832x1248",
}


class AiImageGenerateRequest(BaseModel):
    """通用 HTTP API 图片生成服务端代理请求体（Zero-Credentials）。"""

    model_config = ConfigDict(extra="forbid")
    provider_id: str = Field(..., min_length=1, max_length=128)
    model: str = Field(..., min_length=1, max_length=256)
    prompt: str = Field(..., min_length=1, max_length=20_000)
    project_id: str = Field(..., min_length=1, max_length=128)
    size: str | None = Field(None, pattern=r"^\d{2,4}x\d{2,4}$")
    aspect_ratio: str | None = Field(None, max_length=16)
    bucket: Literal["02_references", "03_animatic", "reference", "references"] = (
        "02_references"
    )
    name: str | None = Field(None, max_length=256)
    episode_code: str | None = Field(None, max_length=64)

    @field_validator("provider_id", "model", "prompt", "project_id")
    @classmethod
    def _strip_required_text(cls, value: str) -> str:
        clean = value.strip()
        if not clean:
            raise ValueError("字段不能为空")
        return clean


def _resolve_image_size(size: str | None, aspect_ratio: str | None) -> str:
    if size:
        return size
    ratio = str(aspect_ratio or "").strip()
    return _ASPECT_RATIO_TO_SIZE.get(ratio, "1024x1024")


def _validate_custom_image_endpoint(raw_endpoint: str) -> str:
    endpoint = str(raw_endpoint or "").strip()
    if not endpoint:
        return "/v1/images/generations"
    if (
        not endpoint.startswith("/")
        or ".." in endpoint
        or any(ch in endpoint for ch in ("?", "#", "\\"))
        or any(ord(ch) <= 32 for ch in endpoint)
    ):
        raise CleanroomException(
            503, "IMAGE_PROVIDER_MISCONFIGURED", "图片生成端点配置不合法"
        )
    return endpoint


def _extract_upstream_image_bytes(
    body: Any, *, timeout: float
) -> tuple[bytes, str, str]:
    import base64
    import binascii

    from gw.media import repository as media_repo

    entry: dict[str, Any] | None = None
    if isinstance(body, dict):
        data_field = body.get("data")
        if isinstance(data_field, list) and data_field and isinstance(data_field[0], dict):
            entry = data_field[0]
        elif "b64_json" in body or "url" in body:
            entry = body
    if not entry:
        raise CleanroomException(
            502, "UPSTREAM_INVALID_IMAGE", "上游生图响应缺少图像数据"
        )

    raw_b64 = entry.get("b64_json")
    raw_url = entry.get("url")
    if isinstance(raw_b64, str) and raw_b64.strip():
        encoded = raw_b64.strip()
        if encoded.startswith("data:") and "," in encoded:
            encoded = encoded.split(",", 1)[1].strip()
        if len(encoded) > (media_repo.MAX_REMOTE_BYTES * 4 // 3) + 64:
            raise CleanroomException(
                413, "PAYLOAD_TOO_LARGE", "上游返回图片超过16MB上限"
            )
        try:
            image_bytes = base64.b64decode(encoded, validate=True)
        except (binascii.Error, ValueError):
            raise CleanroomException(
                502, "UPSTREAM_INVALID_IMAGE", "上游返回了非法的 Base64 图像数据"
            ) from None
        if len(image_bytes) > media_repo.MAX_REMOTE_BYTES:
            raise CleanroomException(
                413, "PAYLOAD_TOO_LARGE", "上游返回图片超过16MB上限"
            )
    elif isinstance(raw_url, str) and raw_url.strip():
        image_bytes, _ = media_repo.download_remote_image_bytes(
            raw_url.strip(), timeout=timeout
        )
    else:
        raise CleanroomException(
            502, "UPSTREAM_INVALID_IMAGE", "上游生图响应未包含 b64_json 或 url"
        )

    detected = media_repo.detect_image_format(image_bytes)
    if detected is None:
        raise CleanroomException(
            502, "UPSTREAM_INVALID_IMAGE", "上游返回内容不是有效的图片格式"
        )
    ext, content_type = detected
    return image_bytes, ext, content_type


@router.post(
    "/api/ai/images/generate",
    summary="通过通用 HTTP API 服务端代理生成图片并落盘至项目",
    status_code=status.HTTP_200_OK,
)
def ai_generate_image(
    payload: AiImageGenerateRequest,
    response: Response,
    authorization: str | None = Header(None),
    x_user_role: str = Header("editor", alias="X-User-Role"),
) -> dict[str, Any]:
    """服务端安全保管库解密代发通用 HTTP 生图请求，并按项目分桶原子落盘登记资产。"""
    context = require_edit_access(authorization, x_user_role)
    _set_private_cli_headers(response)
    from gw.media import repository as media_repo
    from gw.projects_hub.service import require_project_write_context
    from gw.settings import execution_config
    from gw.settings.probes import guard_provider_url
    from gw.settings.service import ProviderService

    require_project_write_context(payload.project_id, context)

    try:
        provider = execution_config.resolve_provider(
            payload.provider_id, capability="image"
        )
    except execution_config.RuntimeConfigError:
        raise CleanroomException(
            503, "IMAGE_PROVIDER_MISCONFIGURED", "生图 Provider 配置无效"
        ) from None

    if not provider:
        try:
            snapshot = ProviderService().get_snapshot()
            matched = next(
                (
                    item
                    for item in snapshot.providers
                    if item.get("provider_id") == payload.provider_id
                    and item.get("enabled")
                ),
                None,
            )
        except CleanroomException:
            matched = None
        if matched is not None:
            matched_proto = str(matched.get("protocol") or "").strip().lower()
            if matched_proto and matched_proto not in _SUPPORTED_HTTP_IMAGE_PROTOCOLS:
                raise CleanroomException(
                    422,
                    "IMAGE_PROTOCOL_UNSUPPORTED",
                    "当前图片模型协议暂未接入通用 HTTP 服务端生图代理",
                )
        raise CleanroomException(
            503, "IMAGE_PROVIDER_NOT_CONFIGURED", "未启用对应的生图平台配置"
        )

    if provider.protocol not in _SUPPORTED_HTTP_IMAGE_PROTOCOLS:
        raise CleanroomException(
            422,
            "IMAGE_PROTOCOL_UNSUPPORTED",
            "当前图片模型协议暂未接入通用 HTTP 服务端生图代理",
        )
    image_mode = str(
        getattr(provider, "image_request_mode", "openai") or "openai"
    ).strip().lower()
    if image_mode not in _SUPPORTED_HTTP_IMAGE_REQUEST_MODES:
        raise CleanroomException(
            422,
            "IMAGE_PROTOCOL_UNSUPPORTED",
            "当前图片请求模式暂未接入服务端生图",
        )
    if payload.model not in provider.models:
        raise CleanroomException(
            422, "IMAGE_MODEL_UNSUPPORTED", "所选生图模型未在平台配置中启用"
        )

    api_key = execution_config.provider_api_key(provider)
    if not api_key:
        raise CleanroomException(
            503, "IMAGE_PROVIDER_NOT_CONFIGURED", "所选生图平台未配置可用凭据"
        )

    base_url = guard_provider_url(provider.base_url, allow_lan=True)
    endpoint_path = _validate_custom_image_endpoint(
        getattr(provider, "image_generation_endpoint", "")
    )
    target_url = execution_config.api_endpoint_url(base_url, endpoint_path)
    resolved_size = _resolve_image_size(payload.size, payload.aspect_ratio)

    try:
        import httpx
    except Exception:
        raise CleanroomException(
            503, "HTTPX_NOT_AVAILABLE", "未安装 httpx，无法发起上游生图请求"
        ) from None

    request_body = {
        "model": payload.model,
        "prompt": payload.prompt,
        "n": 1,
        "size": resolved_size,
    }
    headers = {
        "Authorization": f"Bearer {api_key}",
        "Content-Type": "application/json",
        "Accept": "application/json",
        "User-Agent": "Gods-Workbench/cleanroom",
    }
    timeout_sec = float(IMAGE_GEN_UPSTREAM_TIMEOUT_SECONDS)
    try:
        with httpx.Client(
            timeout=httpx.Timeout(timeout_sec, connect=min(10.0, timeout_sec)),
            follow_redirects=False,
            trust_env=False,
        ) as client:
            upstream_resp = client.post(target_url, json=request_body, headers=headers)
    except httpx.TimeoutException:
        raise CleanroomException(
            504, "UPSTREAM_TIMEOUT", "上游图片生成请求超时，请稍后重试"
        ) from None
    except httpx.RequestError:
        raise CleanroomException(
            502, "UPSTREAM_CONNECTION_FAILED", "连接上游图片生成服务失败"
        ) from None

    if upstream_resp.status_code in (401, 403):
        raise CleanroomException(
            502, "UPSTREAM_AUTH_FAILED", "上游图片生成服务鉴权失败，请检查平台凭据配置"
        )
    if upstream_resp.status_code == 429:
        raise CleanroomException(
            502, "UPSTREAM_RATE_LIMITED", "上游图片生成服务触发限流，请稍后重试"
        )
    if 300 <= upstream_resp.status_code < 400:
        raise CleanroomException(
            502, "UPSTREAM_INVALID_IMAGE", "上游图片生成接口返回未授权重定向"
        )
    if not 200 <= upstream_resp.status_code < 300:
        raise CleanroomException(
            502,
            "UPSTREAM_IMAGE_GENERATION_FAILED",
            f"上游图片生成失败（HTTP {upstream_resp.status_code}）",
        )

    try:
        upstream_body = upstream_resp.json()
    except Exception:
        raise CleanroomException(
            502, "UPSTREAM_INVALID_IMAGE", "上游图片生成响应不是有效 JSON"
        ) from None

    image_bytes, ext, content_type = _extract_upstream_image_bytes(
        upstream_body, timeout=timeout_sec
    )
    persisted = media_repo.persist_project_media_output(
        payload.project_id,
        payload.bucket,
        data=image_bytes,
        prefix="ai-img",
        ext=ext,
        filename_hint=f"gen_{uuid.uuid4().hex[:12]}{ext}",
        kind="image",
        name=(payload.name or "").strip() or None,
        episode_code=(payload.episode_code or "").strip() or None,
        metadata={
            "source": "ai_image_proxy",
            "provider_id": provider.provider_id,
            "protocol": provider.protocol,
            "model": payload.model,
            "content_type": content_type,
        },
    )
    asset_id = persisted["asset_id"]
    return {
        "asset_id": asset_id,
        "preview_url": f"/api/asset-registry/assets/{asset_id}/media",
        "output": persisted["output"],
        "project_id": payload.project_id,
        "bucket": persisted["bucket"],
        "bytes": persisted["bytes"],
        "content_type": content_type,
        "sha256": persisted["sha256"],
        "provider_id": provider.provider_id,
        "model": payload.model,
        "storage_domain": persisted["storage_domain"],
        "data_status": "ok",
        "data_gaps": [],
    }


def _set_private_cli_headers(response: Response) -> None:
    """避免浏览器、中间缓存和共享代理保存账户操作响应。"""
    response.headers["Cache-Control"] = "no-store, no-cache, must-revalidate, private"
    response.headers["Pragma"] = "no-cache"
    response.headers["Expires"] = "0"
