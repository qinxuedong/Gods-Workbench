"""Workflow task execution service decomposed into focused helpers."""

from __future__ import annotations

import hashlib
import json
import logging
import os
import re
from pathlib import Path
from typing import Any

from fastapi import Request

from gw.core.auth import AuthContext
from gw.core.errors import CleanroomException, VersionConflictException
from gw.god_workflow import comfy_executor, platforms, registry
from gw.god_workflow.clients import unavailable
from gw.god_workflow.compiler import compile_prompt
from gw.god_workflow.workflow_bundle_service import _node_info_list
from gw.god_workflow.workflow_definition_service import _comfy_call, _comfy_endpoint
from gw.god_workflow.workflow_storage_service import (
    _json_body,
    _resolve_workflow,
    _source_context,
    _workflow_project_id,
    _workflow_write_auth,
)
from gw.god_workflow.workflow_transfer_service import (
    _collect_and_validate_input_bindings,
    _prepare_task_transfer,
    _upload_task_inputs,
)

logger = logging.getLogger(__name__)


async def _resolve_execution_document(
    context: AuthContext, body: dict[str, Any]
) -> tuple[str | None, dict[str, Any], dict[str, Any], dict[str, Any]]:
    workflow_id = body.get("workflow_id")
    document: dict[str, Any] = {}
    widget_fields: dict[str, Any] = {}
    if workflow_id is not None and (
        not isinstance(workflow_id, str) or not workflow_id
    ):
        raise CleanroomException(400, "INVALID_REQUEST", "workflow_id 必须为非空字符串")
    if isinstance(workflow_id, str) and workflow_id:
        if "source_context" in body:
            source_value = body.get("source_context")
            strict_source = (
                isinstance(source_value, dict) and "canvas_id" in source_value
            )
            _workflow_path, document = _resolve_workflow(
                context, workflow_id, write=strict_source
            )
        else:
            _workflow_path, document = _resolve_workflow(
                context, workflow_id, write=False
            )
            project_id = _workflow_project_id(document)
            if project_id is not None:
                from gw.projects_hub import service as projects

                projects.default_projects_service.get_owned_project(
                    project_id, projects.owner_key_for_context(context)
                )
        if (
            "expected_version" in body
            and body["expected_version"] != document["version"]
        ):
            raise VersionConflictException(
                body["expected_version"], document["version"]
            )
        schemas = document.get("metadata", {}).get("node_schemas")
        needs_schema = any(
            isinstance(node.get("widgets"), list)
            and any(not isinstance(value, dict) for value in node["widgets"])
            for node in document.get("nodes", [])
        )
        if (
            needs_schema
            and not schemas
            and str(body.get("target") or "local_comfy") in ("local_comfy", "comfyui")
        ):
            probe = await _comfy_call(context, comfy_executor.probe)
            if not probe.get("online"):
                raise unavailable(
                    "WORKFLOW_EXECUTOR_UNAVAILABLE",
                    "本地节点 Schema 不可读取；请检查 ComfyUI 配置或导入 API JSON",
                )
            schemas = probe.get("object_info")
        prompt = compile_prompt(document, schemas, field_maps=widget_fields)
    else:
        candidate = body.get("prompt", body.get("workflow"))
        prompt = candidate if isinstance(candidate, dict) else {}
    if not prompt:
        raise CleanroomException(400, "INVALID_WORKFLOW", "缺少可执行的 API prompt")
    return workflow_id, document, json.loads(json.dumps(prompt)), widget_fields


def _apply_local_overrides(
    context: AuthContext,
    prompt: dict[str, Any],
    node_info: list[Any],
    widget_fields: dict[str, Any],
    workflow_id: str | None,
):
    endpoint = _comfy_endpoint(context)
    with comfy_executor.using_endpoint(endpoint):
        comfy_executor.require_endpoint()
    for item in node_info:
        if not isinstance(item, dict):
            raise CleanroomException(400, "INVALID_REQUEST", "参数覆盖格式错误")
        node = prompt.get(str(item.get("nodeId")))
        field = (
            widget_fields.get(str(item.get("nodeId")), {}).get(
                item.get("fieldName"), item.get("fieldName")
            )
            if workflow_id
            else item.get("fieldName")
        )
        if (
            not isinstance(node, dict)
            or not isinstance(node.get("inputs"), dict)
            or field not in node["inputs"]
        ):
            raise CleanroomException(
                400, "INVALID_REQUEST", "参数覆盖节点或字段不存在"
            )
        node["inputs"][field] = item.get("fieldValue")
    return endpoint


def _apply_rh_overrides(
    context: AuthContext,
    body: dict[str, Any],
    document: dict[str, Any],
    prompt: dict[str, Any],
    node_info: list[Any],
    widget_fields: dict[str, Any],
) -> tuple[str, str | None, list[dict[str, Any]]]:
    api_key = registry.credential_value("rh_api_key", context)
    if not api_key:
        raise unavailable(
            "WORKFLOW_EXECUTOR_UNAVAILABLE", "RunningHub API Key is not configured"
        )
    stored_rh_id = (
        document.get("external_workflow_id")
        if document.get("external_provider") == "runninghub"
        else None
    )
    if (
        stored_rh_id is None
        and document.get("external_provider") is None
        and document.get("source_type") == "rh_link"
    ):
        legacy_source = re.fullmatch(
            r"https?://(?:www\.)?runninghub\.(?:cn|ai)/workflow/(\d{10,25})(?:[/?#].*)?",
            str(document.get("source_url") or ""),
            re.IGNORECASE,
        )
        if legacy_source:
            stored_rh_id = legacy_source.group(1)
    candidate_rh_id = body.get("rh_workflow_id") or stored_rh_id
    transport_workflow_id = (
        str(candidate_rh_id)
        if type(candidate_rh_id) in (str, int)
        and re.fullmatch(r"\d{10,25}", str(candidate_rh_id))
        else None
    )
    cloud_values = {
        (node_id, field): value
        for node_id, node in prompt.items()
        for field, value in node.get("inputs", {}).items()
        if not isinstance(value, (dict, list))
    }
    for entry in node_info:
        if not isinstance(entry, dict):
            raise CleanroomException(400, "INVALID_REQUEST", "参数覆盖格式错误")
        node_id = str(entry.get("nodeId"))
        field = widget_fields.get(node_id, {}).get(
            entry.get("fieldName"), entry.get("fieldName")
        )
        if (node_id, field) not in cloud_values:
            raise CleanroomException(
                400, "INVALID_REQUEST", "参数覆盖节点或字段不存在"
            )
        cloud_values[node_id, field] = entry.get("fieldValue")
    for (node_id, field), value in cloud_values.items():
        prompt[node_id]["inputs"][field] = value
    normalized_info = [
        {"nodeId": node_id, "fieldName": field, "fieldValue": value}
        for (node_id, field), value in cloud_values.items()
    ]
    return api_key, transport_workflow_id, normalized_info


def _record_submission_failure(
    context: AuthContext,
    task: dict[str, Any],
    *,
    target: str,
    exc: Exception,
    submission_started: bool,
) -> dict[str, Any]:
    task = registry.load_task(context, task["job_id"])
    if isinstance(exc, (CleanroomException, OSError)):
        task["messages"] = [
            exc.code
            if isinstance(exc, CleanroomException)
            else "TASK_LEDGER_WRITE_FAILED"
        ]
        if (
            isinstance(exc, CleanroomException)
            and exc.code == "RH_TASK_CREATE_REJECTED"
        ):
            provider_code = exc.extra.get("provider_code")
            if isinstance(provider_code, str) and re.fullmatch(
                r"-?\d{1,10}|UNKNOWN", provider_code
            ):
                task["messages"].append("RunningHub 错误码: " + provider_code)
        should_fail = not submission_started or (
            isinstance(exc, CleanroomException)
            and exc.code == "RH_TASK_CREATE_REJECTED"
        )
    else:
        logger.warning(
            "工作流提交内部错误 target=%s exception=%s", target, type(exc).__name__
        )
        diagnostic = (
            "RH_SUBMIT_INTERNAL_ERROR"
            if target == "rh_cloud"
            else "COMFY_SUBMIT_INTERNAL_ERROR"
        )
        task["messages"] = [diagnostic, "exception: " + type(exc).__name__]
        should_fail = not submission_started
    if should_fail:
        return registry.update_task(
            context,
            task["job_id"],
            status="failed",
            execution_status="failed",
            remote_id_missing=False,
            messages=task["messages"],
        )
    return registry.update_task(context, task["job_id"], messages=task["messages"])


async def _submit_to_executor(
    context: AuthContext,
    body: dict[str, Any],
    task: dict[str, Any],
    *,
    target: str,
    snapshot: dict[str, Any],
    api_key: str,
    transport_workflow_id: str | None,
    prompt: dict[str, Any],
    node_info: list[dict[str, Any]],
) -> tuple[dict[str, Any], Any]:
    if target == "local_comfy":
        result = await _comfy_call(
            context,
            comfy_executor.submit,
            prompt,
            client_id=body.get("client_id"),
            task=task,
        )
        return task, result.get("prompt_id")
    task = registry.update_task(
        context,
        task["job_id"],
        node_info_snapshot=node_info,
        prompt_snapshot=prompt,
        submission_mode="full_workflow",
    )
    result = await platforms.create_rh_cloud_task(
        transport_workflow_id,
        node_info,
        api_key,
        domain=snapshot["domain"],
        workflow=prompt,
    )
    return task, result.get("taskId") or result.get("task_id")


async def _dispatch_reserved_task(
    context: AuthContext,
    body: dict[str, Any],
    task: dict[str, Any],
    *,
    target: str,
    endpoint: Any,
    api_key: str,
    transport_workflow_id: str | None,
    source_context: dict[str, Any],
    document: dict[str, Any],
    workflow_id: str | None,
    prompt: dict[str, Any],
    node_info: list[dict[str, Any]],
    transfer_receipt_id: str | None,
    transfer_service: Any,
    task_input_assets: list[dict[str, Any]],
    resolved_input_assets: dict[str, tuple[Path, dict[str, Any]]],
    task_input_bindings: list[dict[str, str]],
    widget_fields: dict[str, Any],
) -> dict[str, Any]:
    submission_started = False
    try:
        snapshot = (
            {"base_url": endpoint.base_url, "timeout": endpoint.timeout}
            if target == "local_comfy"
            else {
                "domain": os.environ.get(
                    "GW_RUNNINGHUB_DOMAIN", platforms.RUNNINGHUB_DEFAULT_DOMAIN
                )
            }
        )
        task = registry.update_task(
            context, task["job_id"], executor_snapshot=snapshot,
            source_context=source_context, **source_context,
            workflow_version=document.get("version") if workflow_id else None,
            prompt_snapshot=prompt, node_info_snapshot=node_info,
            transfer_receipt_id=transfer_receipt_id,
        )
        if transfer_receipt_id and transfer_service is not None:
            from gw.core.asset_visibility import asset_owner_key

            transfer_service.bind_task_job(
                transfer_receipt_id,
                owner_id=asset_owner_key(context),
                job_id=str(task["job_id"]),
            )
        await _upload_task_inputs(
            context, task, target=target, snapshot=snapshot, api_key=api_key,
            task_input_assets=task_input_assets,
            resolved_input_assets=resolved_input_assets,
            task_input_bindings=task_input_bindings,
            widget_fields=widget_fields, prompt=prompt, node_info=node_info,
        )
        task = registry.update_task(
            context, task["job_id"], prompt_snapshot=prompt, node_info_snapshot=node_info
        )
        submission_started = True
        task, remote_id = await _submit_to_executor(
            context, body, task, target=target, snapshot=snapshot,
            api_key=api_key, transport_workflow_id=transport_workflow_id,
            prompt=prompt, node_info=node_info,
        )
        if remote_id:
            return registry.update_task(
                context, task["job_id"], remote_task_id=str(remote_id),
                prompt_id=str(remote_id), remote_id_missing=False,
                status="accepted", execution_status="accepted", source_status="queued",
            )
        missing_code = "RH_TASK_ID_MISSING" if target == "rh_cloud" else "COMFY_TASK_ID_MISSING"
        return registry.update_task(context, task["job_id"], messages=[missing_code])
    except Exception as exc:
        return _record_submission_failure(
            context, task, target=target, exc=exc, submission_started=submission_started
        )


def _prepare_target_overrides(
    context: AuthContext,
    body: dict[str, Any],
    document: dict[str, Any],
    prompt: dict[str, Any],
    widget_fields: dict[str, Any],
    workflow_id: str | None,
) -> tuple[str, Any, str, str | None, list[dict[str, Any]]]:
    node_info = body.get("node_info_list", body.get("nodeInfoList"))
    if node_info is None:
        node_info = (
            _node_info_list(document)
            if isinstance(workflow_id, str) and workflow_id
            else []
        )
    if not isinstance(node_info, list):
        raise CleanroomException(400, "INVALID_REQUEST", "参数覆盖必须为数组")
    target = str(body.get("target") or "local_comfy").lower()
    if target in ("local_comfy", "comfyui"):
        endpoint = _apply_local_overrides(
            context, prompt, node_info, widget_fields, workflow_id
        )
        return "local_comfy", endpoint, "", None, node_info
    if target in ("rh_cloud", "runninghub"):
        api_key, transport_wf_id, norm_info = _apply_rh_overrides(
            context, body, document, prompt, node_info, widget_fields
        )
        return "rh_cloud", None, api_key, transport_wf_id, norm_info
    raise unavailable("WORKFLOW_EXECUTOR_UNAVAILABLE", "不支持的执行目标")


async def execute_workflow_task(
    request: Request,
    authorization: str | None,
    x_user_role: str,
    idempotency_key: str | None,
) -> dict[str, Any]:
    """提交本地 ComfyUI 或 RunningHub 云端执行，返回真实 task_id。"""
    context = _workflow_write_auth(authorization, x_user_role)
    body = await _json_body(request, allow_empty=True)
    if not isinstance(body, dict):
        raise CleanroomException(400, "INVALID_REQUEST", "请求体必须是 JSON 对象")
    request_fingerprint = hashlib.sha256(
        json.dumps(
            body, ensure_ascii=False, sort_keys=True, separators=(",", ":")
        ).encode("utf-8")
    ).hexdigest()
    existing = registry.find_idempotent_task(
        context, idempotency_key or "", request_fingerprint
    )
    if existing is not None:
        return {
            **existing,
            "poll_hint": f"/api/god_workflow/tasks/{existing['job_id']}",
            "idempotent_replay": True,
            "data_status": "ok",
            "data_gaps": [],
        }
    workflow_id, document, prompt, widget_fields = await _resolve_execution_document(
        context, body
    )
    target, endpoint, api_key, transport_workflow_id, node_info = (
        _prepare_target_overrides(
            context, body, document, prompt, widget_fields, workflow_id
        )
    )
    task_input_bindings = _collect_and_validate_input_bindings(
        workflow_id, document, prompt, widget_fields
    )
    (
        transfer_receipt_id,
        transfer_service,
        task_input_bindings,
        task_input_assets,
        resolved_input_assets,
    ) = _prepare_task_transfer(
        context, body, workflow_id, document, target, task_input_bindings
    )
    source_context = _source_context(context, body.get("source_context") or {})
    task, replay = registry.reserve_task(
        context,
        workflow_id=workflow_id,
        target=target,
        node_count=len(prompt),
        idempotency_key=idempotency_key,
        request_fingerprint=request_fingerprint,
    )
    if not replay:
        task = await _dispatch_reserved_task(
            context, body, task, target=target, endpoint=endpoint, api_key=api_key,
            transport_workflow_id=transport_workflow_id, source_context=source_context,
            document=document, workflow_id=workflow_id, prompt=prompt,
            node_info=node_info, transfer_receipt_id=transfer_receipt_id,
            transfer_service=transfer_service, task_input_assets=task_input_assets,
            resolved_input_assets=resolved_input_assets,
            task_input_bindings=task_input_bindings, widget_fields=widget_fields,
        )
    return {
        **task,
        "poll_hint": f"/api/god_workflow/tasks/{task['job_id']}",
        "idempotent_replay": replay,
        "data_status": "ok",
        "data_gaps": ["remote_task_id_missing"] if task.get("remote_id_missing") else [],
    }
