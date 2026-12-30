"""Workflow task listing, status polling, collection retry, abandon, and cancel helpers."""

from __future__ import annotations

import base64
import json
import os
import re
from typing import Any

from fastapi import Request

from gw.core import audit
from gw.core.auth import AuthContext
from gw.core.errors import CleanroomException
from gw.god_workflow import comfy_executor, platforms, registry
from gw.god_workflow.clients import unavailable
from gw.god_workflow.workflow_definition_service import _comfy_call
from gw.god_workflow.workflow_output_net_service import (
    _collection_messages,
    _execution_error_lines,
    _is_collection_line,
)
from gw.god_workflow.workflow_output_service import (
    _collect_rh_task_outputs,
    _collect_task_outputs,
)
from gw.god_workflow.workflow_storage_service import _auth, _json_body


def _encode_task_cursor(created_at: str, task_id: str) -> str:
    """游标不透明：base64url（无填充）的紧凑 JSON {"c": created_at, "t": task_id}。"""
    payload = json.dumps({"c": created_at, "t": task_id}, separators=(",", ":"))
    return base64.urlsafe_b64encode(payload.encode("utf-8")).decode("ascii").rstrip("=")


def _decode_task_cursor(cursor: str) -> tuple[str, str]:
    if not cursor or len(cursor) > 512:
        raise CleanroomException(400, "INVALID_CURSOR", "分页游标无效")
    try:
        padded = cursor.translate(str.maketrans("-_", "+/"))
        padded += "=" * (-len(padded) % 4)
        obj = json.loads(base64.b64decode(padded, validate=True).decode("utf-8"))
    except ValueError:
        raise CleanroomException(400, "INVALID_CURSOR", "分页游标无效") from None
    if (
        not isinstance(obj, dict)
        or not isinstance(obj.get("c"), str)
        or not isinstance(obj.get("t"), str)
    ):
        raise CleanroomException(400, "INVALID_CURSOR", "分页游标无效")
    return obj["c"], obj["t"]


def _authorize_task_scope(
    context: AuthContext, task: dict[str, Any], *, write: bool
) -> None:
    """对任务读写操作应用任务中保存的项目上下文。"""
    source_context = task.get("source_context")
    project_id = (
        source_context.get("project_id") if isinstance(source_context, dict) else None
    )
    if not isinstance(project_id, str) or not project_id:
        return
    from gw.projects_hub import service as projects

    if write:
        projects.require_project_write_context(project_id, context)
        return
    try:
        projects.default_projects_service.get_readable_project(project_id, context)
    except CleanroomException as exc:
        if exc.status_code in (403, 404):
            raise CleanroomException(404, "TASK_NOT_FOUND", "任务不存在") from None
        raise


def list_workflow_tasks_impl(
    authorization: str | None,
    x_user_role: str,
    workflow_id: str | None,
    limit: str | None,
    cursor: str | None,
) -> dict[str, Any]:
    context = _auth(authorization, x_user_role, False)
    if workflow_id is None and limit is None and cursor is None:
        return {
            "tasks": registry.list_tasks(context),
            "data_status": "ok",
            "data_gaps": [],
        }
    page_limit = 20
    if limit is not None:
        if not re.fullmatch(r"[0-9]+", limit) or int(limit) < 1:
            raise CleanroomException(400, "INVALID_LIMIT", "limit 必须为正整数")
        page_limit = min(int(limit), 100)
    after = _decode_task_cursor(cursor) if cursor is not None else None
    page, next_after = registry.list_tasks_page(
        context, workflow_id=workflow_id, limit=page_limit, after=after
    )
    return {
        "tasks": page,
        "workflow_id": workflow_id,
        "next_cursor": _encode_task_cursor(*next_after)
        if next_after is not None
        else None,
        "has_more": next_after is not None,
        "data_status": "ok",
        "data_gaps": [],
    }


async def _poll_rh_task_status(
    context: AuthContext, task_id: str, task: dict[str, Any], target: str
) -> dict[str, Any]:
    api_key = registry.credential_value("rh_api_key", context)
    if not api_key:
        raise unavailable(
            "WORKFLOW_EXECUTOR_UNAVAILABLE", "RunningHub API Key is not configured"
        )
    domain = task.get("executor_snapshot", {}).get("domain") or os.environ.get(
        "GW_RUNNINGHUB_DOMAIN", platforms.RUNNINGHUB_DEFAULT_DOMAIN
    )
    query_res = await platforms.query_rh_task_outputs(
        str(task.get("prompt_id") or ""), api_key, domain=domain
    )
    st = query_res.get("status")
    if st == "SUCCESS":
        assets = await _collect_rh_task_outputs(
            context,
            task_id,
            query_res.get("outputs", []),
            platform=target,
            task=task,
        )
        complete = bool(assets) and all(item.get("registered") for item in assets)
        task = registry.update_task(
            context,
            task_id,
            status="completed" if complete else "failed",
            only_if_active=True,
            source_status="SUCCESS",
            execution_status="completed",
            collection_status="completed" if complete else "partial_failed",
            outputs=assets,
            messages=[] if complete else _collection_messages(assets),
        )
        return {
            **task,
            "data_status": "ok",
            "data_gaps": ([] if complete else ["output_collection_incomplete"]),
        }
    if st == "RUNNING":
        task = registry.update_task(
            context,
            task_id,
            only_if_active=True,
            status="running",
            source_status="RUNNING",
            execution_status="running",
        )
        return {
            **task,
            "progress": {"known": False, "value": None},
            "data_status": "ok",
            "data_gaps": [],
        }
    if st == "FAILED":
        msg = query_res.get("message") or "RunningHub 任务执行失败"
        task = registry.update_task(
            context,
            task_id,
            only_if_active=True,
            status="failed",
            source_status="FAILED",
            execution_status="failed",
            messages=[msg],
        )
        return {**task, "data_status": "ok", "data_gaps": []}
    raise CleanroomException(
        502,
        "RH_TASK_STATUS_UNKNOWN",
        "RunningHub 未返回可确认的任务状态，请稍后续查",
    )


async def _poll_local_task_status(
    context: AuthContext, task_id: str, task: dict[str, Any]
) -> dict[str, Any]:
    history = await _comfy_call(
        context, comfy_executor.history, str(task.get("prompt_id") or ""), task=task
    )
    if not history["found"]:
        task = registry.update_task(
            context, task_id, only_if_active=True, status="running"
        )
        return {
            **task,
            "progress": {"known": False, "value": None},
            "data_status": "ok",
            "data_gaps": [],
        }
    summary = comfy_executor.summarize(history["entry"])
    summary_messages = (
        summary["messages"] if isinstance(summary.get("messages"), list) else []
    )
    if summary["status"] != "succeeded":
        task = registry.update_task(
            context,
            task_id,
            only_if_active=True,
            status="failed",
            source_status=summary["status"],
            execution_status="failed",
            outputs=[],
            messages=[
                "COMFY_REMOTE_EXECUTION_FAILED",
                *_execution_error_lines(summary_messages),
            ],
        )
        return {**task, "data_status": "ok", "data_gaps": []}
    assets = await _collect_task_outputs(
        context, task_id, summary["outputs"], task=task
    )
    complete = bool(assets) and all(item.get("registered") for item in assets)
    messages = (
        list(summary_messages)
        if complete
        else [*summary_messages, *_collection_messages(assets)]
    )
    task = registry.update_task(
        context,
        task_id,
        only_if_active=True,
        status="completed"
        if summary["status"] == "succeeded" and complete
        else "failed",
        source_status=summary["status"],
        execution_status="completed",
        collection_status="completed" if complete else "partial_failed",
        outputs=assets,
        messages=messages,
    )
    return {**task, "data_status": "ok", "data_gaps": []}


async def get_task_status_impl(
    task_id: str, authorization: str | None, x_user_role: str
) -> dict[str, Any]:
    """轮询真实任务状态；终态结果同步登记为素材。"""
    context = _auth(authorization, x_user_role, False)
    task = registry.load_task(context, task_id)
    _authorize_task_scope(context, task, write=False)
    if task.get("status") in {
        "completed",
        "failed",
        "cancelled",
        "outcome_unknown",
        "abandoned",
    }:
        return {**task, "data_status": "ok", "data_gaps": []}
    if task.get("remote_id_missing"):
        return {**task, "data_status": "ok", "data_gaps": ["remote_task_id_missing"]}
    target = str(task.get("target") or "local_comfy")
    if target in ("rh_cloud", "runninghub"):
        return await _poll_rh_task_status(context, task_id, task, target)
    return await _poll_local_task_status(context, task_id, task)


async def retry_task_collection_impl(
    task_id: str, authorization: str | None, x_user_role: str
) -> dict[str, Any]:
    """只重试回收已完成的远端结果，绝不再次提交生成。"""
    context = _auth(authorization, x_user_role, True)
    task = registry.load_task(context, task_id)
    _authorize_task_scope(context, task, write=True)
    if task.get("execution_status") != "completed":
        raise CleanroomException(
            409, "EXECUTION_NOT_COMPLETED", "执行尚未确认完成，不能回收"
        )
    if task.get("collection_status") == "completed":
        return task
    if task.get("target") in ("rh_cloud", "runninghub"):
        api_key = registry.credential_value("rh_api_key", context)
        if not api_key:
            raise unavailable(
                "WORKFLOW_EXECUTOR_UNAVAILABLE", "RunningHub API Key is not configured"
            )
        result = await platforms.query_rh_task_outputs(
            task["remote_task_id"],
            api_key,
            domain=task.get("executor_snapshot", {}).get("domain")
            or os.environ.get(
                "GW_RUNNINGHUB_DOMAIN", platforms.RUNNINGHUB_DEFAULT_DOMAIN
            ),
        )
        if result.get("status") != "SUCCESS":
            raise CleanroomException(409, "OUTPUTS_NOT_AVAILABLE", "远端结果尚不可回收")
        outputs = await _collect_rh_task_outputs(
            context,
            task_id,
            result.get("outputs", []),
            platform=str(task.get("target") or "rh_cloud"),
            task=task,
        )
    else:
        history = await _comfy_call(
            context, comfy_executor.history, task["remote_task_id"], task=task
        )
        if not history["found"]:
            raise CleanroomException(409, "OUTPUTS_NOT_AVAILABLE", "远端结果尚不可回收")
        outputs = await _collect_task_outputs(
            context,
            task_id,
            comfy_executor.summarize(history["entry"])["outputs"],
            task=task,
        )
    complete = bool(outputs) and all(item.get("registered") for item in outputs)
    if task.get("target") in ("rh_cloud", "runninghub"):
        messages = [] if complete else _collection_messages(outputs)
    else:
        existing = (
            task.get("messages") if isinstance(task.get("messages"), list) else []
        )
        kept = [item for item in existing if not _is_collection_line(item)]
        messages = kept if complete else [*kept, *_collection_messages(outputs)]
    return registry.update_task(
        context,
        task_id,
        status="completed" if complete else "failed",
        collection_status="completed" if complete else "partial_failed",
        outputs=outputs,
        messages=messages,
    )


async def abandon_task_impl(
    task_id: str, request: Request, authorization: str | None, x_user_role: str
) -> dict[str, Any]:
    """把结果未知且无远端 ID 的任务标记为放弃；本地标记，绝不重发或新建远端任务。"""
    context = _auth(authorization, x_user_role, True)
    body = await _json_body(request, allow_empty=True)
    if not isinstance(body, dict):
        raise CleanroomException(400, "INVALID_REQUEST", "请求体必须是 JSON 对象")
    task = registry.load_task(context, task_id)
    _authorize_task_scope(context, task, write=True)
    reason = body.get("reason", "")
    if not isinstance(reason, str):
        raise CleanroomException(400, "INVALID_REQUEST", "reason 必须为字符串")
    reason = reason[:200]
    try:
        task, changed = registry.abandon_task(context, task_id, reason=reason)
    except CleanroomException as exc:
        if exc.status_code == 409:
            audit.record_management_event(
                audit.EVENT_WORKFLOW_TASK_ABANDONED,
                outcome=audit.OUTCOME_REJECTED,
                reason=exc.code,
                subject=context.subject,
                role=context.role,
                resource_id=task_id,
            )
        raise
    if changed:
        audit.record_management_event(
            audit.EVENT_WORKFLOW_TASK_ABANDONED,
            outcome=audit.OUTCOME_SUCCEEDED,
            reason=reason or "outcome_unknown_no_remote_id",
            subject=context.subject,
            role=context.role,
            resource_id=task_id,
        )
    return {
        **task,
        "abandoned": True,
        "already_abandoned": not changed,
        "resubmitted": False,
        "data_status": "ok",
        "data_gaps": [],
    }


async def cancel_task_impl(
    task_id: str, authorization: str | None, x_user_role: str
) -> dict[str, Any]:
    """本地标记取消并尽力中断远端；不谎称远端已取消。"""
    context = _auth(authorization, x_user_role, True)
    task = registry.load_task(context, task_id)
    _authorize_task_scope(context, task, write=True)
    if (
        task.get("status")
        in {"completed", "failed", "cancelled", "abandoned"}
        | comfy_executor.TERMINAL_STATES
    ):
        raise CleanroomException(409, "JOB_ALREADY_TERMINAL", "任务已处于终态")
    target = str(task.get("target") or "local_comfy")
    if target in ("rh_cloud", "runninghub"):
        task = registry.update_task(
            context,
            task_id,
            remote_cancelled=False,
            messages=[
                "RunningHub remote cancellation is not supported; remote work may continue or bill"
            ],
        )
        return {
            **task,
            "remote_cancelled": False,
            "remote_may_continue_or_bill": True,
            "cancel_supported": False,
            "data_status": "ok",
            "data_gaps": ["remote_cancel_unsupported"],
        }
    return {
        **task,
        "remote_cancelled": False,
        "cancel_supported": False,
        "remote_may_continue_or_bill": True,
        "data_status": "ok",
        "data_gaps": ["task_scoped_cancel_unsupported"],
    }
