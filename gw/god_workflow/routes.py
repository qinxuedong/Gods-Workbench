"""Workflow parsing, execution, and per-principal document storage master router."""

from __future__ import annotations

import sys
import types
from typing import Any

from fastapi import APIRouter, Header, Request, status

from gw.god_workflow import (
    comfy_routes,
    document_routes,
    folder_routes,
    mature_routes,
    workflow_bundle_service,
    workflow_comfy_service,
    workflow_definition_service,
    workflow_execution_service,
    workflow_output_net_service,
    workflow_output_service,
    workflow_storage_service,
    workflow_task_service,
    workflow_transfer_service,
    workspace_routes,
)
from gw.god_workflow.workflow_bundle_service import (
    PROVIDER_ADAPTERS,
    _document_from_bundle,
    _fetch_provider_bundle,
    _node_info_list,
    _promoted_params,
    _public_preview_from_bundle,
)
from gw.god_workflow.workflow_comfy_service import (
    _PENDING_COMFY_COMMAND,
    COMFY_SETTINGS_PATH,
    _comfy_operation,
    _compare_local_document,
    _probe_comfy_url,
)
from gw.god_workflow.workflow_definition_service import (
    _comfy_call,
    _comfy_endpoint,
)
from gw.god_workflow.workflow_output_net_service import (
    RH_DEFAULT_OUTPUT_HOSTS,
    _download_pinned_output,
    _getaddrinfo,
    _output_address_allowed,
    _output_allowed_hosts,
    _output_transport,
    _output_url_allowed,
    _pinned_target,
    _resolve_pinned,
)
from gw.god_workflow.workflow_output_service import (
    _collect_rh_task_outputs,
    _collect_task_outputs,
)
from gw.god_workflow.workflow_storage_service import (
    _STORAGE_LOCK,
    _auth,
    _resolve_workflow,
)

# The domain router is deliberately unprefixed so the application can expose the
# canonical ``god-workflow`` namespace and the HTTP compatibility namespace from
# the same implementation.
router = APIRouter(tags=["god-workflow"])


@router.get("")
def workflow_root(
    authorization: str | None = Header(None),
    x_user_role: str = Header("editor", alias="X-User-Role"),
):
    """返回统一工作流 API 的能力入口，供前端动态端点发现使用。"""
    return workspace_routes.capabilities(authorization, x_user_role)


@router.post("/tasks/execute", status_code=status.HTTP_202_ACCEPTED)
async def execute_task(
    request: Request,
    authorization: str | None = Header(None),
    x_user_role: str = Header("editor", alias="X-User-Role"),
    idempotency_key: str | None = Header(None, alias="Idempotency-Key"),
):
    """提交本地 ComfyUI 执行，返回真实 task_id。

    只走 ComfyUI 官方 ``POST /prompt``；未配置 ``GW_COMFYUI_URL`` 时返回标准
    503，不下发任何请求，也不伪造 task_id。
    """
    return await workflow_execution_service.execute_workflow_task(
        request, authorization, x_user_role, idempotency_key
    )


@router.get("/tasks")
def list_workflow_tasks(
    authorization: str | None = Header(None),
    x_user_role: str = Header("editor", alias="X-User-Role"),
    workflow_id: str | None = None,
    limit: str | None = None,
    cursor: str | None = None,
):
    return workflow_task_service.list_workflow_tasks_impl(
        authorization, x_user_role, workflow_id, limit, cursor
    )


@router.get("/tasks/{task_id}")
async def task_status(
    task_id: str,
    authorization: str | None = Header(None),
    x_user_role: str = Header("editor", alias="X-User-Role"),
):
    """轮询真实任务状态；终态结果同步登记为素材。"""
    return await workflow_task_service.get_task_status_impl(
        task_id, authorization, x_user_role
    )


@router.post("/tasks/{task_id}/collect")
async def retry_task_collection(
    task_id: str,
    authorization: str | None = Header(None),
    x_user_role: str = Header("editor", alias="X-User-Role"),
):
    """只重试回收已完成的远端结果，绝不再次提交生成。"""
    return await workflow_task_service.retry_task_collection_impl(
        task_id, authorization, x_user_role
    )


@router.post("/tasks/{task_id}/abandon")
async def abandon_task(
    task_id: str,
    request: Request,
    authorization: str | None = Header(None),
    x_user_role: str = Header("editor", alias="X-User-Role"),
):
    """把结果未知且无远端 ID 的任务标记为放弃；本地标记，绝不重发或新建远端任务。"""
    return await workflow_task_service.abandon_task_impl(
        task_id, request, authorization, x_user_role
    )


@router.post("/tasks/{task_id}/cancel")
async def task_cancel(
    task_id: str,
    authorization: str | None = Header(None),
    x_user_role: str = Header("editor", alias="X-User-Role"),
):
    """本地标记取消并尽力中断远端；不谎称远端已取消。"""
    return await workflow_task_service.cancel_task_impl(
        task_id, authorization, x_user_role
    )


router.include_router(workspace_routes.router)
router.include_router(folder_routes.router)
router.include_router(document_routes.router)
router.include_router(comfy_routes.router)
router.include_router(mature_routes.router)

_SUBMODULES = (
    workflow_storage_service,
    workflow_bundle_service,
    workflow_comfy_service,
    workflow_definition_service,
    workflow_output_net_service,
    workflow_output_service,
    workflow_execution_service,
    workflow_task_service,
    workflow_transfer_service,
    workspace_routes,
    folder_routes,
    document_routes,
    comfy_routes,
    mature_routes,
)


class _GodWorkflowRoutesFacadeModule(types.ModuleType):
    """Broadcast monkeypatch/runtime attribute updates across god_workflow submodules."""

    def __getattr__(self, name: str) -> Any:
        for mod in _SUBMODULES:
            if name in mod.__dict__:
                return mod.__dict__[name]
        raise AttributeError(f"module {__name__!r} has no attribute {name!r}")

    def __setattr__(self, name: str, value: Any) -> None:
        super().__setattr__(name, value)
        if name.startswith("__") and name.endswith("__"):
            return
        for mod in _SUBMODULES:
            if name in mod.__dict__:
                setattr(mod, name, value)

    def __delattr__(self, name: str) -> None:
        was_in_facade = name in self.__dict__
        if was_in_facade:
            super().__delattr__(name)
        if name in _FACADE_INITIAL_ATTRS:
            for mod in _SUBMODULES:
                if name in mod.__dict__:
                    delattr(mod, name)
        elif not was_in_facade:
            raise AttributeError(f"module {__name__!r} has no attribute {name!r}")


_FACADE_INITIAL_ATTRS: frozenset[str] = frozenset(sys.modules[__name__].__dict__.keys())
sys.modules[__name__].__class__ = _GodWorkflowRoutesFacadeModule

__all__ = [
    "router",
    "PROVIDER_ADAPTERS",
    "_document_from_bundle",
    "_fetch_provider_bundle",
    "_node_info_list",
    "_promoted_params",
    "_public_preview_from_bundle",
    "_PENDING_COMFY_COMMAND",
    "COMFY_SETTINGS_PATH",
    "_comfy_operation",
    "_compare_local_document",
    "_probe_comfy_url",
    "_comfy_call",
    "_comfy_endpoint",
    "RH_DEFAULT_OUTPUT_HOSTS",
    "_download_pinned_output",
    "_getaddrinfo",
    "_output_address_allowed",
    "_output_allowed_hosts",
    "_output_transport",
    "_output_url_allowed",
    "_pinned_target",
    "_resolve_pinned",
    "_collect_rh_task_outputs",
    "_collect_task_outputs",
    "_STORAGE_LOCK",
    "_auth",
    "_resolve_workflow",
]
