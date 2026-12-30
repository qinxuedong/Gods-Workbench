"""ComfyUI host control, bridge sync, and local comparison routes."""

from __future__ import annotations

import asyncio
import hashlib
import json
import os
import time
from copy import deepcopy
from pathlib import Path
from typing import Any
from urllib.parse import quote, urlsplit

from fastapi import APIRouter, Header, Request

from gw.core.auth import AuthContext
from gw.core.errors import CleanroomException, VersionConflictException
from gw.god_workflow import browser_bridge, comfy_executor, registry
from gw.god_workflow.clients import unavailable
from gw.god_workflow.document_routes import (
    _update_document,
    get_document,
    list_documents,
)
from gw.god_workflow.exporter import export_to_comfy_litegraph
from gw.god_workflow.workflow_bundle_service import _api_prompt_payload
from gw.god_workflow.workflow_comfy_service import (
    _PENDING_COMFY_COMMAND,
    COMFY_SETTINGS_PATH,
    _comfy_operation,
    _compare_local_document,
    _node_class_ids,
    _require_comfy_admin,
)
from gw.god_workflow.workflow_definition_service import (
    _comfy_call,
    _comfy_endpoint,
    _native_definition_gaps,
    _native_schemas,
)
from gw.god_workflow.workflow_storage_service import (
    _STORAGE_LOCK,
    _auth,
    _expected_version,
    _json_body,
    _parse_payload,
    _resolve_workflow,
)

router = APIRouter()


@router.post("/comfy-control")
async def comfy_control(
    request: Request,
    authorization: str | None = Header(None),
    x_user_role: str = Header("editor", alias="X-User-Role"),
):
    from starlette.concurrency import run_in_threadpool

    context = _auth(authorization, x_user_role, False)
    body = await _json_body(request)
    if not isinstance(body, dict):
        raise CleanroomException(400, "INVALID_REQUEST", "请求体必须是对象")
    action = str(body.get("action") or "status").lower()
    if action != "status":
        _require_comfy_admin(context)
    return await run_in_threadpool(
        _comfy_operation, context, action, body.get("confirmation_token")
    )


@router.get("/comfy-control")
async def comfy_control_status(
    authorization: str | None = Header(None),
    x_user_role: str = Header("editor", alias="X-User-Role"),
):
    from starlette.concurrency import run_in_threadpool

    context = _auth(authorization, x_user_role, False)
    return await run_in_threadpool(_comfy_operation, context, "status")


def _export_open_workflow_graph(document: dict[str, Any]) -> tuple[Any, str]:
    original_nodes = (document.get("raw_payload") or {}).get("nodes")
    if isinstance(original_nodes, list) and all(
        isinstance(node, dict)
        and node.get("type")
        and isinstance(node.get("inputs", []), list)
        for node in original_nodes
    ):
        return export_to_comfy_litegraph(document), "native"
    return _api_prompt_payload(document), "api"


def _write_comfy_workflow_file(
    effective_root: str, safe_filename: str, graph_text: str
) -> tuple[str, str | None]:
    base_p = Path(effective_root)
    if not base_p.exists():
        return "", None
    candidates = [
        base_p / "ComfyUI" / "user" / "default" / "workflows",
        base_p / "user" / "default" / "workflows",
        base_p / "ComfyUI" / "my_workflows",
        base_p / "my_workflows",
    ]
    wf_dir = next(
        (p for p in candidates if p.exists()),
        candidates[1] if not (base_p / "ComfyUI").exists() else candidates[0],
    )
    try:
        target = (wf_dir / safe_filename).resolve()
        if not target.is_relative_to(base_p.resolve()) or not base_p.is_absolute():
            raise OSError("外部工作流路径越界")
        target.parent.mkdir(parents=True, exist_ok=True)
        try:
            with target.open("x", encoding="utf-8") as stream:
                stream.write(graph_text)
        except FileExistsError:
            if target.read_text(encoding="utf-8") != graph_text:
                raise OSError("同名宿主文件已被修改，禁止覆盖") from None
        return str(target), None
    except OSError:
        return "", "COMFY_WORKFLOW_WRITE_FAILED"


async def _prepare_open_workflow_payload(
    context: AuthContext,
    workflow_id: str,
    document: dict[str, Any],
    *,
    comfy_url: str,
    comfy_root: str,
    adapter_upgrade: bool,
) -> tuple[Any, str, Any, str, str, str | None, str]:
    native_graph, workflow_format = _export_open_workflow_graph(document)
    if urlsplit(comfy_url).hostname not in {"127.0.0.1", "localhost", "::1"}:
        raise CleanroomException(
            422,
            "COMFY_ADAPTER_LOCAL_REQUIRED",
            "自动页面适配仅支持本机 ComfyUI，不向远端安装目录写入",
        )
    with _STORAGE_LOCK:
        browser_adapter = browser_bridge.prepare(comfy_root, upgrade=adapter_upgrade)
    principal = registry.principal_digest(context.identity_domain, context.subject)
    graph_text = json.dumps(native_graph, ensure_ascii=False, indent=2)
    graph_hash = hashlib.sha256(graph_text.encode()).hexdigest()[:16]
    safe_filename = f"GW_{principal}_{workflow_id}_{graph_hash}.json"
    saved_path_str, write_error = "", None
    if comfy_root:
        saved_path_str, write_error = await asyncio.to_thread(
            _write_comfy_workflow_file, comfy_root, safe_filename, graph_text
        )
    comfy_uuid = str(document.get("metadata", {}).get("comfy_uuid") or workflow_id)
    _PENDING_COMFY_COMMAND[principal] = {
        "command": "open_workflow",
        "workflow_id": workflow_id,
        "workflow_file": safe_filename,
        "comfy_uuid": comfy_uuid,
        "timestamp": time.time(),
    }
    open_url = f"{comfy_url.rstrip('/')}/?gw_workflow={quote(workflow_id)}"
    return (
        native_graph,
        workflow_format,
        browser_adapter,
        safe_filename,
        saved_path_str,
        write_error,
        open_url,
    )


def _ensure_comfy_online(context: AuthContext) -> tuple[str, str, bool, bool]:
    settings = registry.read_settings(context)
    comfy_url = _comfy_endpoint(context).base_url
    if not comfy_url:
        raise CleanroomException(
            409,
            "COMFY_HOST_NOT_CONFIGURED",
            "请先在设置中配置本地 ComfyUI 服务地址",
            {"settings_path": COMFY_SETTINGS_PATH},
            {"settings_path"},
        )
    comfy_root = (
        settings.get("comfy_root_dir") or os.environ.get("GW_COMFYUI_ROOT_DIR") or ""
    )
    control = _comfy_operation(context, "status")
    if not control.get("highlight"):
        if control.get("status") == "starting":
            raise unavailable(
                "COMFY_START_PENDING",
                "ComfyUI 正在启动，请等待右上角 CF 确认运行后再导入",
            )
        raise unavailable(
            "COMFY_HOST_UNREACHABLE",
            "ComfyUI 未在线，请先使用全站 CF 控件启动或连接服务",
        )
    return comfy_url, comfy_root, bool(control.get("highlight")), bool(control.get("launched"))


@router.post("/open-in-comfy")
@router.post("/open-in-comfy/{workflow_id}")
async def open_in_comfy(
    request: Request,
    workflow_id: str | None = None,
    authorization: str | None = Header(None),
    x_user_role: str = Header("editor", alias="X-User-Role"),
):
    """将工作流导入已在线的本地 ComfyUI；服务启停仅由全站 CF 控件负责。"""
    context = _auth(authorization, x_user_role, True)
    try:
        body = await _json_body(request, allow_empty=True)
    except CleanroomException:
        body = None
    adapter_upgrade = (
        isinstance(body, dict) and body.get("adapter_upgrade") is True
    ) or request.query_params.get("adapter_upgrade", "").lower() == "true"

    document = None
    if workflow_id:
        _workflow_path, document = _resolve_workflow(context, workflow_id, write=True)

    comfy_url, comfy_root, online, launched = _ensure_comfy_online(context)
    safe_filename, saved_path_str, write_error = "", "", None
    native_graph, workflow_format, browser_adapter = None, "native", None
    open_url = comfy_url.rstrip("/")
    if document and workflow_id:
        (
            native_graph,
            workflow_format,
            browser_adapter,
            safe_filename,
            saved_path_str,
            write_error,
            open_url,
        ) = await _prepare_open_workflow_payload(
            context,
            workflow_id,
            document,
            comfy_url=comfy_url,
            comfy_root=comfy_root,
            adapter_upgrade=adapter_upgrade,
        )
    return {
        "ok": True,
        "online": online,
        "launched": launched,
        "workflow_id": workflow_id,
        "workflow_name": document.get("name") if document else None,
        "workflow_file": safe_filename or None,
        "saved_path": saved_path_str,
        "workflow_graph": native_graph,
        "workflow_format": workflow_format,
        "browser_adapter": browser_adapter,
        "resolve_definitions": (
            workflow_format == "api"
            or bool(_native_definition_gaps(document))
            or bool(document.get("metadata", {}).get("needs_host_resolution"))
        )
        if document
        else False,
        "expected_version": document.get("version") if document else None,
        "bridge_connected": False,
        "open_url": open_url,
        "data_status": "partial" if workflow_id or not online else "ok",
        "data_gaps": ([write_error] if write_error else [])
        + (["native_load_not_confirmed"] if workflow_id else [])
        + ([] if online else ["ComfyUI service is offline"]),
    }


@router.get("/comfy-bridge/poll")
def comfy_bridge_poll(
    authorization: str | None = Header(None),
    x_user_role: str = Header("editor", alias="X-User-Role"),
):
    """ComfyUI 前端扩展轮询待执行指令；必须通过当前主体认证。"""
    context = _auth(authorization, x_user_role, False)
    principal = registry.principal_digest(context.identity_domain, context.subject)
    cmd = _PENDING_COMFY_COMMAND.pop(principal, None)
    if cmd is not None and time.time() - float(cmd.get("timestamp", 0)) < 60:
        get_document(cmd["workflow_id"], authorization, x_user_role)
        return cmd
    return {"command": "idle"}


async def _resolve_bridge_sync_definitions(
    context: AuthContext,
    body: dict[str, Any],
    current: dict[str, Any],
    updated_dict: dict[str, Any],
    schemas: dict[str, Any],
) -> tuple[dict[str, Any], Any, Any]:
    probe = await _comfy_call(context, comfy_executor.probe)
    actual = probe.get("object_info") or {}
    supplied_prompt = body.get("api_prompt")
    if supplied_prompt is not None:
        if not isinstance(supplied_prompt, dict) or not supplied_prompt:
            raise CleanroomException(
                422, "INVALID_WORKFLOW", "宿主未返回可执行图，原 JSON 已保留"
            )
        _parse_payload(supplied_prompt, "comfyui", current.get("name", "workflow"))
    virtual_ids = body.get("virtual_node_ids") or []
    if not isinstance(virtual_ids, list) or any(
        not isinstance(node_id, str) for node_id in virtual_ids
    ):
        raise CleanroomException(422, "INVALID_WORKFLOW", "宿主虚拟节点标识无效")
    required_classes = (
        [node.get("class_type") for node in supplied_prompt.values()]
        if supplied_prompt
        else []
    )
    required_classes += [
        node.get("kind")
        for node in updated_dict.get("nodes", [])
        if str(node.get("id")) not in virtual_ids
        and (node.get("raw_payload") or {}).get("mode", 0) not in (2, 4)
    ]
    missing = [
        kind
        for kind in required_classes
        if kind not in {"Note", "MarkdownNote", "Reroute"}
        and not isinstance(actual.get(kind), dict)
    ]
    if not probe.get("online") or missing:
        raise CleanroomException(
            422,
            "NODE_SCHEMA_REQUIRED",
            "ComfyUI 缺少该图的真实节点定义，原 JSON 已保留，请补齐缺失节点后重试",
        )
    merged_schemas = {
        **schemas,
        **{
            kind: deepcopy(actual[kind])
            for kind in _node_class_ids(updated_dict)
            if isinstance(actual.get(kind), dict)
        },
    }
    host_prompt, host_fields = None, None
    if supplied_prompt:
        host_prompt = supplied_prompt
        host_fields = body.get("field_maps") or {}
        if not isinstance(host_fields, dict) or any(
            not isinstance(fields, dict)
            or node_id not in host_prompt
            or any(
                not isinstance(field, str)
                or field not in host_prompt[node_id]["inputs"]
                for field in fields.values()
            )
            for node_id, fields in host_fields.items()
        ):
            raise CleanroomException(
                422, "INVALID_WORKFLOW", "宿主参数映射不匹配，原 JSON 已保留"
            )
    return merged_schemas, host_prompt, host_fields


@router.post("/comfy-bridge/sync-saved")
async def comfy_bridge_sync_saved(
    request: Request,
    authorization: str | None = Header(None),
    x_user_role: str = Header("editor", alias="X-User-Role"),
):
    """接收来自 ComfyUI 拦截保存的最新工作流回传，原子更新工作台文档。"""
    context = _auth(authorization, x_user_role, True)
    body = await _json_body(request)
    if not isinstance(body, dict):
        raise CleanroomException(400, "INVALID_REQUEST", "请求体必须是 JSON 对象")
    workflow_id = body.get("workflow_id")
    raw_workflow = body.get("workflow")
    if not isinstance(workflow_id, str) or not isinstance(raw_workflow, dict):
        raise CleanroomException(
            400, "INVALID_REQUEST", "缺少 workflow_id 或 workflow 数据"
        )
    _workflow_path, current = _resolve_workflow(context, workflow_id, write=True)
    expected = _expected_version(body.get("expected_version"))
    if expected != int(current.get("version", 1)):
        raise VersionConflictException(expected, int(current.get("version", 1)))
    parsed_doc = _parse_payload(raw_workflow, "canvas", current.get("name", "workflow"))
    updated_dict = parsed_doc.as_dict()
    schemas = current.get("metadata", {}).get("node_schemas") or {}
    host_prompt, host_fields = None, None
    if body.get("resolve_definitions") is True:
        schemas, host_prompt, host_fields = await _resolve_bridge_sync_definitions(
            context, body, current, updated_dict, schemas
        )
    new_nodes = {str(node["id"]): node for node in updated_dict.get("nodes", [])}
    binding_nodes = [
        node
        for node in current.get("nodes", [])
        if node.get("metadata", {}).get("input_assets")
        and str(node["id"]) in new_nodes
        and node.get("kind") == new_nodes[str(node["id"])].get("kind")
    ]
    if binding_nodes:
        schemas = await _native_schemas(
            context, {**current, "nodes": binding_nodes}, for_bindings=True
        )
    updated_dict["workflow_id"] = workflow_id
    updated_dict["folder_id"] = current.get("folder_id")
    request._body = json.dumps(
        {
            "workflow": updated_dict,
            "expected_version": body.get("expected_version"),
            "source": current.get("source", "canvas"),
        }
    ).encode()
    res = await _update_document(
        workflow_id,
        request,
        authorization,
        x_user_role,
        native_sync=True,
        schemas=schemas,
        host_prompt=host_prompt,
        host_fields=host_fields,
    )
    return {
        "synced": True,
        "workflow_id": workflow_id,
        "version": res["version"],
        "data_status": "ok",
        "data_gaps": [],
    }


@router.get("/comfy-bridge/sync-status")
def comfy_sync_status(
    authorization: str | None = Header(None),
    x_user_role: str = Header("editor", alias="X-User-Role"),
):
    documents = list_documents(authorization, x_user_role)["document_summaries"]
    revisions = {item["workflow_id"]: item["version"] for item in documents}
    return {
        "revisions": revisions,
        "synced_now": [],
        "data_status": "ok",
        "bridge_active": False,
        "data_gaps": ["native_bridge_not_connected"],
    }


@router.post("/compare-local/{workflow_id}")
def compare_local(
    workflow_id: str,
    authorization: str | None = Header(None),
    x_user_role: str = Header("editor", alias="X-User-Role"),
):
    """Truthful local ComfyUI comparison; never fabricates node/model inventory."""
    document = get_document(workflow_id, authorization, x_user_role)["workflow"]
    context = _auth(authorization, x_user_role, False)
    configured = registry.read_settings(context).get("comfy_url") or os.getenv(
        "GW_COMFYUI_URL", ""
    )
    return _compare_local_document(document, configured)
