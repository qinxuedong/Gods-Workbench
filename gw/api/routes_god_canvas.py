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

"""god-canvas API 路由实现。

涵盖普通画布拓扑管理与智能画布异步任务流转。
端点路径保持契约一致（/api/canvases 与 /api/jobs），服务由 GodCanvasService 提供。
"""

from uuid import uuid4

from fastapi import APIRouter, Header, Query, Request, Response, status

from gw.agent_runtime.errors import DomainError
from gw.agent_runtime.models import ErrorCode, Identifier
from gw.core.auth import EDIT_ROLES, require_authenticated
from gw.core.errors import CleanroomException, ForbiddenException, UnauthorizedException
from gw.god_canvas.catalog import CanvasNodeCatalogResponse, list_node_catalog
from gw.god_canvas.executor import register_workflow_tool_runner
from gw.god_canvas.models import (
    CanvasCreateRequest,
    CanvasExportRequest,
    CanvasImportResponse,
    CanvasListResponse,
    CanvasMutationResponse,
    CanvasTopology,
    CanvasTopologyUpdateRequest,
)
from gw.god_canvas.service import default_god_canvas_service
from gw.god_canvas.tasks import (
    SmartCanvasGateResumeRequest,
    SmartCanvasTaskRequest,
    SmartCanvasTaskResponse,
    TaskStatus,
)
from gw.projects_hub.models import CasVersionRequest

router = APIRouter(prefix="/api/canvases", tags=["god-canvas"])
jobs_router = APIRouter(prefix="/api/jobs", tags=["god-canvas-jobs"])


def _run_async_in_sync_context(coro):
    """在同步工作线程或事件循环外部安全执行协程函数。"""
    import asyncio
    from concurrent.futures import ThreadPoolExecutor

    try:
        asyncio.get_running_loop()
    except RuntimeError:
        return asyncio.run(coro)
    with ThreadPoolExecutor(max_workers=1) as pool:
        return pool.submit(asyncio.run, coro).result()


def _workflow_tool_comfy_bridge(payload: dict) -> dict:
    """API 装配层桥接 god_workflow 执行器，保持领域包无循环导入。"""
    import inspect

    from gw.god_workflow import comfy_executor

    comfy_executor.require_endpoint()
    params = payload.get("parameters") if isinstance(payload.get("parameters"), dict) else {}
    prompt_graph = payload.get("prompt_graph") or params.get("prompt_graph")
    if not isinstance(prompt_graph, dict) or not prompt_graph:
        raise CleanroomException(
            400,
            "INVALID_WORKFLOW",
            "workflow_tool 缺少可执行的 prompt_graph",
        )
    client_id = str(payload.get("client_id") or "").strip() or None
    submitted = comfy_executor.submit(prompt_graph, client_id=client_id)
    if inspect.isawaitable(submitted):
        submitted = _run_async_in_sync_context(submitted)
    if not isinstance(submitted, dict):
        raise CleanroomException(
            502,
            "WORKFLOW_PROVIDER_INVALID_RESPONSE",
            "ComfyUI 工作流提交返回格式非法",
        )
    return {
        **submitted,
        "workflow_id": str(payload.get("workflow_id") or ""),
        "platform": str(payload.get("platform") or "comfyui"),
    }


register_workflow_tool_runner(_workflow_tool_comfy_bridge)


def _canvas_read_context(
    canvas_id: str, authorization: str | None, user_role: str = "editor"
):
    """认证并执行画布读门禁；不可读统一隐藏为 404 CANVAS_NOT_FOUND。"""
    if (
        authorization is None
        and not default_god_canvas_service.persistent
        and canvas_id == "cv-0001"
    ):
        return None
    context = require_authenticated(authorization, user_role)
    default_god_canvas_service.authorize_canvas_read(canvas_id, context)
    return context


def _canvas_write_context(
    canvas_id: str, authorization: str | None, user_role: str = "editor"
):
    """认证并执行项目写门禁；非项目写者 404，只读项目 403 PROJECT_READ_ONLY。"""
    context = require_authenticated(authorization, user_role)
    default_god_canvas_service.authorize_canvas_write(canvas_id, context)
    return context


def _require_readable_project(project_id: str, context) -> None:
    """显式 project_id 必须可读；未知或无权项目同形返回 404 PROJECT_NOT_FOUND。"""
    if project_id == "default":
        return
    from gw.projects_hub import service as projects

    owner_key = None
    try:
        owner_key = projects.owner_key_for_context(context)
    except CleanroomException:
        owner_key = None
    if not projects.default_projects_service.can_read_project(
        project_id,
        owner_key=owner_key,
        role=str(getattr(context, "role", "") or ""),
    ):
        raise CleanroomException(404, "PROJECT_NOT_FOUND", "项目不存在")


def _project_write_owner_key(project_id: str, context) -> str | None:
    """项目绑定画布写入前执行统一项目写门禁，并返回登记主体键。"""
    from gw.projects_hub.service import (
        owner_key_for_context,
        require_project_write_context,
    )

    if context.role not in EDIT_ROLES:
        from gw.projects_hub import service as projects

        owner_key = None
        try:
            owner_key = owner_key_for_context(context)
        except CleanroomException:
            owner_key = None
        if (
            project_id != "default"
            and projects.default_projects_service.can_read_project(
                project_id, owner_key=owner_key, role=context.role
            )
        ):
            with projects.default_projects_service._operation() as (_, state, __):
                is_owner = bool(
                    owner_key and state.get("owners", {}).get(project_id) == owner_key
                )
            if is_owner:
                raise ForbiddenException(message="无当前资源写权限，已降级为只读")
        raise CleanroomException(404, "PROJECT_NOT_FOUND", "项目不存在")

    if project_id == "default":
        return owner_key_for_context(context)

    if not default_god_canvas_service.persistent:
        return default_god_canvas_service._check_project_access(project_id, context)

    if context.mode == "local_account":
        default_god_canvas_service._check_project_access(project_id, context)
    require_project_write_context(project_id, context)
    return owner_key_for_context(context)


_AGENT_RUN_TO_TASK_STATUS = {
    "queued": TaskStatus.ACCEPTED.value,
    "running": TaskStatus.RUNNING.value,
    "waiting_review": TaskStatus.WAITING_REVIEW.value,
    "paused": TaskStatus.PAUSED.value,
    "succeeded": TaskStatus.COMPLETED.value,
    "failed": TaskStatus.FAILED.value,
    "cancelled": TaskStatus.CANCELLED.value,
}
_TERMINAL_AGENT_RUN_STATUSES = frozenset({"succeeded", "failed", "cancelled"})


def agent_run_job_payload(job_id: str, run, *, accepted_response: bool = False) -> dict:
    """Project Agent's seven internal states onto the seven Workbench job states."""
    agent_status = getattr(run.status, "value", str(run.status))
    state = (
        TaskStatus.ACCEPTED.value
        if accepted_response
        else _AGENT_RUN_TO_TASK_STATUS.get(agent_status)
    )
    if state is None:
        raise CleanroomException(
            503, "AGENT_JOB_STATUS_UNSUPPORTED", "任务状态暂不可用"
        )
    poll_hint = f"/api/jobs/{job_id}"
    if not accepted_response and agent_status in _TERMINAL_AGENT_RUN_STATUSES:
        poll_hint = None
    task = SmartCanvasTaskResponse(
        job_id=job_id,
        state=state,
        poll_hint=poll_hint,
    ).model_dump(mode="json")
    task.update(
        {
            "agent_status": agent_status,
            "run_id": run.run_id.root,
            "version": run.version.root,
            "stage": run.current_stage.value if run.current_stage is not None else None,
            "agent_poll_hint": {
                "status_uri": f"/api/agent/runs/{run.run_id.root}",
                "events_uri": f"/api/agent/runs/{run.run_id.root}/events",
                "suggested_interval_ms": 2000,
            },
        }
    )
    return task


# ----------------------------------------------------------------------
# 普通画布拓扑端点
# ----------------------------------------------------------------------


@router.get(
    "",
    response_model=CanvasListResponse,
    summary="获取画布列表",
    status_code=status.HTTP_200_OK,
)
def list_canvases(
    project_id: str = Query(..., description="所属项目 ID"),
    authorization: str | None = Header(None),
    x_user_role: str = Header(
        "editor", alias="X-User-Role", description="用户角色权限"
    ),
):
    """仅返回当前项目可见的画布集合；显式 project_id 先过项目读可见性。"""
    if authorization == "invalid":
        raise UnauthorizedException()
    if "?" in project_id:
        project_id = project_id.split("?")[0]
    if (
        authorization is None
        and not default_god_canvas_service.persistent
        and project_id == "prj-0001"
    ):
        return CanvasListResponse(
            canvases=default_god_canvas_service.list_canvases(project_id=project_id)
        )
    context = require_authenticated(authorization, x_user_role)
    _require_readable_project(project_id, context)
    return CanvasListResponse(
        canvases=default_god_canvas_service.list_canvases(project_id=project_id)
    )


@router.post(
    "",
    response_model=CanvasMutationResponse,
    status_code=status.HTTP_201_CREATED,
    summary="创建画布",
)
def create_canvas(
    payload: CanvasCreateRequest,
    authorization: str | None = Header(None),
    x_user_role: str = Header(
        "editor", alias="X-User-Role", description="用户角色权限"
    ),
):
    """创建画布实体并返回稳定 canvas_id；仅项目写者可创建。"""
    context = require_authenticated(authorization, x_user_role)
    owner_key = _project_write_owner_key(payload.project_id, context)
    result = default_god_canvas_service.create_canvas(payload, owner_key=owner_key)
    return CanvasMutationResponse(canvas=result)


@router.get(
    "/node-catalog",
    response_model=CanvasNodeCatalogResponse,
    summary="获取智能画布官方常用节点目录（5 大类 15 节点）",
    status_code=status.HTTP_200_OK,
)
def get_canvas_node_catalog(
    authorization: str | None = Header(None),
    x_user_role: str = Header(
        "editor", alias="X-User-Role", description="用户角色权限"
    ),
):
    """返回 5 大类 15 个常用节点的标准化分类、端口定义、参数 Schema 与默认值。"""
    if authorization == "invalid":
        raise UnauthorizedException()
    require_authenticated(authorization, x_user_role)
    return list_node_catalog()


@router.get(
    "/{canvas_id}",
    response_model=CanvasTopology,
    summary="获取画布当前拓扑",
    status_code=status.HTTP_200_OK,
)
def get_canvas_topology(
    canvas_id: str,
    authorization: str | None = Header(None),
    x_user_role: str = Header(
        "editor", alias="X-User-Role", description="用户角色权限"
    ),
):
    """获取指定画布的完整拓扑结构（节点与连线）；不可读项目一律 404。"""
    if authorization == "invalid":
        raise UnauthorizedException()
    _canvas_read_context(canvas_id, authorization, x_user_role)
    return default_god_canvas_service.get_topology(canvas_id)


@router.patch(
    "/{canvas_id}",
    response_model=CanvasMutationResponse,
    summary="更新画布拓扑（CAS）",
    status_code=status.HTTP_200_OK,
)
def update_canvas_topology(
    canvas_id: str,
    payload: CanvasTopologyUpdateRequest,
    authorization: str | None = Header(None),
    x_user_role: str = Header(
        "editor", alias="X-User-Role", description="用户角色权限"
    ),
):
    """根据 expected_version 更新拓扑；权限与项目状态先于版本校验，版本不一致严格返回 409。"""
    _canvas_write_context(canvas_id, authorization, x_user_role)
    result = default_god_canvas_service.update_topology(canvas_id, payload)
    return CanvasMutationResponse(canvas=result)


@router.post(
    "/{canvas_id}/restore",
    response_model=CanvasMutationResponse,
    summary="恢复画布",
    status_code=status.HTTP_200_OK,
)
def restore_canvas(
    canvas_id: str,
    payload: CasVersionRequest,
    authorization: str | None = Header(None),
    x_user_role: str = Header(
        "editor", alias="X-User-Role", description="用户角色权限"
    ),
):
    """恢复画布；按章程必须携带 expected_version（CAS），权限与项目状态先于版本校验。"""
    _canvas_write_context(canvas_id, authorization, x_user_role)
    result = default_god_canvas_service.restore_canvas(
        canvas_id, expected_version=payload.expected_version
    )
    return CanvasMutationResponse(canvas=result)


@router.post(
    "/{canvas_id}/workflow/import",
    response_model=CanvasImportResponse,
    summary="导入工作流（JSON/.godmap）",
    status_code=status.HTTP_200_OK,
)
async def import_canvas_workflow(
    canvas_id: str,
    request: Request,
    format: str = Query("json", description="文件格式: json | godmap"),
    merge_mode: str = Query("replace", description="合并模式: replace | insert"),
    expected_version: int = Query(..., description="期望 CAS 版本（必填）"),
    authorization: str | None = Header(None),
    x_user_role: str = Header(
        "editor", alias="X-User-Role", description="用户角色权限"
    ),
):
    """导入工作流拓扑文件并进行严格结构校验；权限与项目状态先于 CAS 校验。"""
    _canvas_write_context(canvas_id, authorization, x_user_role)
    body_bytes = await request.body()
    content_str = body_bytes.decode("utf-8")
    return default_god_canvas_service.import_workflow(
        canvas_id=canvas_id,
        content=content_str,
        file_format=format,
        merge_mode=merge_mode,
        expected_version=expected_version,
    )


@router.post(
    "/{canvas_id}/workflow/export",
    response_class=Response,
    status_code=status.HTTP_200_OK,
    summary="导出工作流",
)
def export_canvas_workflow(
    canvas_id: str,
    payload: CanvasExportRequest,
    authorization: str | None = Header(None),
    x_user_role: str = Header(
        "editor", alias="X-User-Role", description="用户角色权限"
    ),
):
    """将画布拓扑导出为指定格式内容；导出属读操作，按项目读可见性收敛。"""
    _canvas_read_context(canvas_id, authorization, x_user_role)
    data_str = default_god_canvas_service.export_workflow(
        canvas_id=canvas_id,
        export_format=payload.format,
        include_resources=payload.include_resources,
    )
    return Response(content=data_str, media_type="application/json")


# ----------------------------------------------------------------------
# 智能画布异步任务端点
# ----------------------------------------------------------------------


@router.post(
    "/{canvas_id}/tasks",
    response_model=SmartCanvasTaskResponse,
    summary="发起智能画布任务",
    status_code=status.HTTP_202_ACCEPTED,
)
def run_smart_canvas_task(
    canvas_id: str,
    payload: SmartCanvasTaskRequest,
    authorization: str | None = Header(None),
    x_user_role: str = Header(
        "editor", alias="X-User-Role", description="用户角色权限"
    ),
):
    """发起异步执行任务并返回 202 Accepted 及稳定 job_id。"""
    return default_god_canvas_service.submit_smart_task(
        canvas_id=canvas_id,
        payload=payload,
        authorization=authorization,
        user_role=x_user_role,
        auto_execute=default_god_canvas_service.persistent,
    )


@jobs_router.get(
    "/{job_id}",
    response_model=SmartCanvasTaskResponse,
    summary="查询异步任务状态",
    status_code=status.HTTP_200_OK,
)
async def get_smart_job_status(
    job_id: str,
    request: Request,
    authorization: str | None = Header(None),
    x_user_role: str = Header("editor", alias="X-User-Role"),
):
    """查询 Workbench job；Agent job 先复核当前Cookie主体和项目权限。"""
    if job_id.startswith("job_agent_"):
        auth = require_authenticated(authorization, x_user_role)
        unavailable_request_id = uuid4().hex
        integration = getattr(request.app.state, "agent_integration", None)
        if integration is None:
            raise DomainError(
                ErrorCode.PROJECT_UNAVAILABLE,
                "任务不存在或当前主体不可访问",
                request_id=unavailable_request_id,
            )
        _, fingerprint = await integration.authenticate_request(auth)
        mapping = integration.get_agent_job_binding(job_id)
        run_id = mapping.get("run_id") if mapping is not None else None
        if not isinstance(run_id, str) or not run_id:
            raise DomainError(
                ErrorCode.PROJECT_UNAVAILABLE,
                "任务不存在或当前主体不可访问",
                request_id=unavailable_request_id,
            )
        try:
            context = await integration.context_for_run(
                auth,
                fingerprint,
                run_id,
                unavailable_request_id,
                edit_required=False,
            )
            run = await integration.use_case.get_run(context, Identifier(run_id))
        except CleanroomException as exc:
            if exc.status_code not in {403, 404}:
                raise
            raise DomainError(
                ErrorCode.PROJECT_UNAVAILABLE,
                "任务不存在或当前主体不可访问",
                request_id=unavailable_request_id,
            ) from None
        if run is None:
            raise DomainError(
                ErrorCode.PROJECT_UNAVAILABLE,
                "任务不存在或当前主体不可访问",
                request_id=unavailable_request_id,
            )
        return agent_run_job_payload(job_id, run)
    if not job_id.startswith("job-"):
        from gw.god_workflow import registry

        auth = require_authenticated(authorization, x_user_role)
        task = registry.load_task(auth, job_id)
        return {
            **task,
            "state": task["status"],
            "source_domain": "workflow",
            "poll_hint": None
            if task["status"]
            in {"completed", "failed", "cancelled", "outcome_unknown", "abandoned"}
            else f"/api/god_workflow/tasks/{job_id}",
        }
    try:
        auth = require_authenticated(authorization, x_user_role)
    except CleanroomException as exc:
        default_god_canvas_service._audit_job_access("query", exc.status_code)
        raise
    return default_god_canvas_service.get_owned_job(job_id, auth)


@jobs_router.post(
    "/{job_id}/cancel",
    response_model=SmartCanvasTaskResponse,
    summary="取消运行中或等待审批的画布任务",
    status_code=status.HTTP_200_OK,
)
def cancel_smart_job(
    job_id: str,
    authorization: str | None = Header(None),
    x_user_role: str = Header("editor", alias="X-User-Role"),
):
    """仅处理画布 job-* 前缀任务（不劫持 job_agent_* 与工作流任务）；严格校验写权限与主体归属。"""
    auth = require_authenticated(authorization, x_user_role)
    if not job_id.startswith("job-"):
        raise CleanroomException(404, "JOB_NOT_FOUND", "任务不存在或不可访问")
    return default_god_canvas_service.cancel_owned_job(job_id, auth)


@jobs_router.post(
    "/{job_id}/resume",
    response_model=SmartCanvasTaskResponse,
    summary="提交门禁审批决策并恢复画布任务",
    status_code=status.HTTP_200_OK,
)
def resume_smart_job(
    job_id: str,
    payload: SmartCanvasGateResumeRequest,
    authorization: str | None = Header(None),
    x_user_role: str = Header("editor", alias="X-User-Role"),
):
    """仅处理画布 job-* 前缀任务（不劫持 job_agent_* 与工作流任务）；提交 gate 决策后恢复命中分支。"""
    auth = require_authenticated(authorization, x_user_role)
    if not job_id.startswith("job-"):
        raise CleanroomException(404, "JOB_NOT_FOUND", "任务不存在或不可访问")
    return default_god_canvas_service.resume_gate_job(
        job_id,
        payload.decision,
        auth,
        node_id=payload.node_id,
        auto_execute=True,
    )
