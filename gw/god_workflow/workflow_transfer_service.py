"""Workflow task input binding validation, transfer preflight, and input upload helpers."""

from __future__ import annotations

from pathlib import Path
from typing import Any

from gw.core.auth import AuthContext
from gw.core.errors import CleanroomException
from gw.god_workflow import comfy_executor, platforms, registry
from gw.god_workflow.clients import unavailable
from gw.god_workflow.workflow_definition_service import _comfy_call

_qin629_task_transfer_integration: Any = None


def _extract_document_input_bindings(document: dict[str, Any]) -> list[dict[str, str]]:
    bindings: list[dict[str, str]] = []
    for node in document.get("nodes", []):
        if not isinstance(node, dict) or node.get("id") is None:
            raise CleanroomException(
                422, "INVALID_WORKFLOW_INPUT_BINDINGS", "工作流节点素材绑定无效"
            )
        metadata = node.get("metadata") or {}
        if not isinstance(metadata, dict):
            raise CleanroomException(
                422, "INVALID_WORKFLOW_INPUT_BINDINGS", "工作流节点素材绑定无效"
            )
        input_assets = metadata.get("input_assets") or {}
        if not isinstance(input_assets, dict):
            raise CleanroomException(
                422, "INVALID_WORKFLOW_INPUT_BINDINGS", "工作流节点素材绑定无效"
            )
        for field, asset_id in input_assets.items():
            if (
                not isinstance(field, str)
                or not field
                or not isinstance(asset_id, str)
                or not asset_id
            ):
                raise CleanroomException(
                    422, "INVALID_WORKFLOW_INPUT_BINDINGS", "工作流节点素材绑定无效"
                )
            bindings.append(
                {"node_id": str(node["id"]), "field": field, "asset_id": asset_id}
            )
    bindings.sort(key=lambda item: (item["node_id"], item["field"], item["asset_id"]))
    return bindings


def _collect_and_validate_input_bindings(
    workflow_id: str | None,
    document: dict[str, Any],
    prompt: dict[str, Any],
    widget_fields: dict[str, Any],
) -> list[dict[str, str]]:
    task_input_bindings: list[dict[str, str]] = []
    if workflow_id:
        integration = globals().get("_qin629_task_transfer_integration")
        if isinstance(integration, dict) and callable(integration.get("task_bindings")):
            task_input_bindings = integration["task_bindings"](document)
        else:
            task_input_bindings = _extract_document_input_bindings(document)
    for binding in task_input_bindings:
        node_id = binding["node_id"]
        actual_field = widget_fields.get(node_id, {}).get(
            binding["field"], binding["field"]
        )
        compiled_node = prompt.get(node_id)
        if not isinstance(compiled_node, dict) or actual_field not in compiled_node.get(
            "inputs", {}
        ):
            raise CleanroomException(
                422,
                "INPUT_ASSET_FIELD_UNRESOLVED",
                "输入素材字段无法映射到实际执行图，请补齐节点定义",
            )
    return task_input_bindings


def _validate_transfer_preflight(
    context: AuthContext,
    body: dict[str, Any],
    integration: dict[str, Any],
    transfer_receipt_id: Any,
    *,
    workflow_id: str,
    document: dict[str, Any],
    target: str,
    task_input_bindings: list[dict[str, str]],
    task_input_assets: list[dict[str, Any]],
    execution_context: dict[str, Any],
    workspace_revision: Any,
    mapping_id: Any,
    mapping_root_id: Any,
) -> Any:
    from gw.core.asset_visibility import asset_owner_key

    if not isinstance(transfer_receipt_id, str) or not transfer_receipt_id:
        raise CleanroomException(
            409,
            "TASK_TRANSFER_CONFIRMATION_REQUIRED",
            "请先预检并确认任务素材与结果落点",
        )
    transfer_service = integration["service"]
    owner_id = asset_owner_key(context)
    preflight = transfer_service.get_task_preflight(
        transfer_receipt_id, owner_id=owner_id
    )
    transfer_service.validate_task_preflight(
        transfer_receipt_id,
        owner_id=owner_id,
        workflow_id=workflow_id,
        workflow_version=int(document["version"]),
        target=target,
        bindings=task_input_bindings,
        input_assets=task_input_assets,
        workspace_id=str(execution_context["workspace_id"]),
        workspace_revision=workspace_revision,
        mapping_id=mapping_id,
        mapping_root_id=mapping_root_id,
        directory_id=body.get("directory_id", str(preflight["directory_id"])),
    )
    return transfer_service


def _prepare_task_transfer(
    context: AuthContext,
    body: dict[str, Any],
    workflow_id: str | None,
    document: dict[str, Any],
    target: str,
    task_input_bindings: list[dict[str, str]],
) -> tuple[
    str | None,
    Any,
    list[dict[str, str]],
    list[dict[str, Any]],
    dict[str, tuple[Path, dict[str, Any]]],
]:
    explicit_transfer_intent = any(
        key in body
        for key in ("transfer_receipt_id", "target_workspace_id", "directory_id")
    )
    transfer_receipt_id = body.get("transfer_receipt_id")
    transfer_service = None
    task_input_assets: list[dict[str, Any]] = []
    resolved_input_assets: dict[str, tuple[Path, dict[str, Any]]] = {}
    if explicit_transfer_intent and (
        not workflow_id
        or not isinstance(transfer_receipt_id, str)
        or not transfer_receipt_id
    ):
        raise CleanroomException(
            409,
            "TASK_TRANSFER_CONFIRMATION_REQUIRED",
            "请先预检并确认任务素材与结果落点",
        )
    if not (workflow_id and (task_input_bindings or explicit_transfer_intent)):
        return (
            transfer_receipt_id, transfer_service, task_input_bindings,
            task_input_assets, resolved_input_assets,
        )
    from gw.workspaces import context as workspace_context
    from gw.workspaces.model import MODE_LOCAL

    integration = globals().get("_qin629_task_transfer_integration")
    if not isinstance(integration, dict):
        raise unavailable("TASK_TRANSFER_UNAVAILABLE", "任务传输服务未就绪，请稍后重试")
    with workspace_context.bind_execution_context(None):
        workspace_snapshot, execution_context = integration["current_context"](
            body.get("target_workspace_id")
        )
    workspace_revision, mapping_id, mapping_root_id = integration[
        "task_context_fields"
    ](workspace_snapshot, execution_context)
    with workspace_context.bind_execution_context(execution_context):
        task_input_bindings, task_input_assets, resolved_input_assets = integration[
            "prepare_task_input_assets"
        ](context, document, target, execution_context)
    requires_transfer_confirmation = explicit_transfer_intent or (
        bool(task_input_bindings)
        and execution_context.get("workspace_mode") != MODE_LOCAL
    )
    if requires_transfer_confirmation:
        transfer_service = _validate_transfer_preflight(
            context, body, integration, transfer_receipt_id,
            workflow_id=str(workflow_id), document=document, target=target,
            task_input_bindings=task_input_bindings,
            task_input_assets=task_input_assets,
            execution_context=execution_context,
            workspace_revision=workspace_revision,
            mapping_id=mapping_id, mapping_root_id=mapping_root_id,
        )
    return (
        transfer_receipt_id, transfer_service, task_input_bindings,
        task_input_assets, resolved_input_assets,
    )


async def _upload_task_inputs(
    context: AuthContext,
    task: dict[str, Any],
    *,
    target: str,
    snapshot: dict[str, Any],
    api_key: str,
    task_input_assets: list[dict[str, Any]],
    resolved_input_assets: dict[str, tuple[Path, dict[str, Any]]],
    task_input_bindings: list[dict[str, str]],
    widget_fields: dict[str, Any],
    prompt: dict[str, Any],
    node_info: list[dict[str, Any]],
) -> None:
    remote_input_names: dict[str, str] = {}
    for item in task_input_assets:
        asset_id = str(item["asset_id"])
        if item.get("transfer_mode") == "mapped":
            remote_input_names[asset_id] = str(item["executor_name"])
            continue
        path, asset = resolved_input_assets[asset_id]
        filename = asset_id + str(asset.get("extension") or "")
        if target == "local_comfy":
            remote_name = await _comfy_call(
                context,
                comfy_executor.upload_input,
                path.read_bytes(),
                filename,
                str(asset.get("content_type") or "application/octet-stream"),
                subfolder=registry.principal_digest(
                    context.identity_domain, context.subject
                ),
                task=task,
            )
        else:
            remote_name = await platforms.upload_rh_input(
                path.read_bytes(),
                filename,
                str(asset.get("content_type") or "application/octet-stream"),
                api_key,
                domain=snapshot["domain"],
            )
        remote_input_names[asset_id] = remote_name
    for binding in task_input_bindings:
        node_id = binding["node_id"]
        field = binding["field"]
        actual_field = widget_fields.get(node_id, {}).get(field, field)
        remote_name = remote_input_names[binding["asset_id"]]
        prompt[node_id]["inputs"][actual_field] = remote_name
        entry = next(
            (
                value
                for value in node_info
                if str(value.get("nodeId")) == node_id
                and value.get("fieldName") == actual_field
            ),
            None,
        )
        if entry is None:
            node_info.append(
                {
                    "nodeId": node_id,
                    "fieldName": actual_field,
                    "fieldValue": remote_name,
                }
            )
        else:
            entry["fieldValue"] = remote_name
