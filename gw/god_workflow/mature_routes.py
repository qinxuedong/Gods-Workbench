"""Mature workflow controller routes (list, item, params, parse, export, layout)."""

from __future__ import annotations

import json
import math
import uuid
from copy import deepcopy
from typing import Any

from fastapi import APIRouter, Header, Request, status

from gw.core.auth import AuthContext
from gw.core.errors import CleanroomException, VersionConflictException
from gw.god_workflow import asset_hub_bridge, platforms, registry
from gw.god_workflow.document_routes import (
    _update_document,
    get_document,
    list_documents,
    patch_document,
    rename_document,
)
from gw.god_workflow.exporter import export_to_comfy_litegraph
from gw.god_workflow.folder_routes import list_folders
from gw.god_workflow.layout import compute_layout
from gw.god_workflow.workflow_bundle_service import (
    _api_prompt_payload,
    _apply_widget_update,
    _document_from_bundle,
    _fetch_provider_bundle,
    _node_info_list,
    _promoted_params,
    _public_preview_from_bundle,
)
from gw.god_workflow.workflow_definition_service import (
    _native_schemas,
    _resolve_definitions_in_workbench,
)
from gw.god_workflow.workflow_storage_service import (
    _STORAGE_LOCK,
    _atomic_write,
    _auth,
    _expected_version,
    _json_body,
    _load,
    _load_folder,
    _parse_payload,
    _path,
    _reparse_flags,
    _resolve_workflow,
    _summary,
)
from gw.god_workflow.workspace_routes import upload

router = APIRouter()


@router.get("/list")
def mature_list(
    authorization: str | None = Header(None),
    x_user_role: str = Header("editor", alias="X-User-Role"),
):
    """Mature-controller list shape; uses the canonical document store."""
    body = list_documents(authorization, x_user_role)
    return {
        "items": body["document_summaries"],
        "folders": list_folders(authorization, x_user_role)["folders"],
        "data_status": body["data_status"],
        "data_gaps": body["data_gaps"],
    }


@router.get("/item/{workflow_id}")
def mature_item(
    workflow_id: str,
    authorization: str | None = Header(None),
    x_user_role: str = Header("editor", alias="X-User-Role"),
):
    document = get_document(workflow_id, authorization, x_user_role)["workflow"]
    return {
        **document,
        "revision": int(document.get("version", 1)),
        **_reparse_flags(document),
    }


@router.put("/item/{workflow_id}/name")
async def mature_rename(
    workflow_id: str,
    request: Request,
    authorization: str | None = Header(None),
    x_user_role: str = Header("editor", alias="X-User-Role"),
):
    return (await rename_document(workflow_id, request, authorization, x_user_role))[
        "workflow"
    ]


def _apply_mature_param_mutations(
    context: AuthContext,
    nodes: list[dict[str, Any]],
    updates: list[Any],
    positions: list[Any],
) -> None:
    for update in updates:
        if (
            update.get("asset_id")
            and registry.resolve_asset_file(context, str(update["asset_id"])) is None
        ):
            raise CleanroomException(404, "ASSET_NOT_FOUND", "输入素材不存在")
        node = next(
            (
                value
                for value in nodes
                if str(value.get("id")) == str(update.get("node_id"))
            ),
            None,
        )
        if (
            node is None
            or not isinstance(update["field_name"], str)
            or not update["field_name"]
        ):
            raise CleanroomException(400, "INVALID_REQUEST", "参数节点或字段无效")
        _apply_widget_update(node, update)
    for update in positions:
        if not isinstance(update, dict):
            raise CleanroomException(400, "INVALID_REQUEST", "节点位置必须为对象")
        node = next(
            (
                value
                for value in nodes
                if str(value.get("id")) == str(update.get("node_id"))
            ),
            None,
        )
        if node is None or any(
            type(update.get(axis)) not in (int, float)
            or not math.isfinite(update[axis])
            for axis in ("x", "y")
        ):
            raise CleanroomException(400, "INVALID_REQUEST", "节点或位置无效")
        node["position"] = {
            **node.get("position", {}),
            "x": update["x"],
            "y": update["y"],
        }


@router.put("/item/{workflow_id}/params")
async def mature_params(
    workflow_id: str,
    request: Request,
    authorization: str | None = Header(None),
    x_user_role: str = Header("editor", alias="X-User-Role"),
):
    """Persist mature-controller widget updates **and** promotion marks.

    ``promoted`` is stored on the node widget itself so a later read through
    ``GET /item/{id}`` can round-trip the extraction list.
    """
    body = await _json_body(request)
    if not isinstance(body, dict):
        raise CleanroomException(400, "INVALID_REQUEST", "请求体必须是 JSON 对象")
    current = get_document(workflow_id, authorization, x_user_role)["workflow"]
    nodes = current.get("nodes", [])
    updates = body.get("widget_updates", [])
    if not isinstance(updates, list) or any(
        not isinstance(update, dict) or "field_name" not in update for update in updates
    ):
        raise CleanroomException(400, "INVALID_REQUEST", "参数更新必须为对象数组")
    context = _auth(authorization, x_user_role, True)
    positions = body.get("positions", [])
    if not isinstance(positions, list):
        raise CleanroomException(400, "INVALID_REQUEST", "节点位置必须为对象数组")
    _apply_mature_param_mutations(context, nodes, updates, positions)
    request._body = json.dumps(
        {
            "workflow": current,
            "expected_version": body.get("expected_version"),
            "source": current.get("source", "canvas"),
        }
    ).encode()
    res = await _update_document(
        workflow_id,
        request,
        authorization,
        x_user_role,
        allow_stale_source_repair=True,
    )
    wf_data = dict(res["workflow"])
    wf_data["actuator_params"] = _promoted_params(wf_data)
    return wf_data


@router.put("/item/{workflow_id}/folder")
async def mature_move(
    workflow_id: str,
    request: Request,
    authorization: str | None = Header(None),
    x_user_role: str = Header("editor", alias="X-User-Role"),
):
    body = await _json_body(request)
    if not isinstance(body, dict) or "folder_id" not in body:
        raise CleanroomException(400, "INVALID_REQUEST", "缺少目标文件夹")
    request._body = json.dumps(
        {
            "folder_id": body["folder_id"],
            "expected_version": body.get("expected_version"),
        }
    ).encode()
    return (await patch_document(workflow_id, request, authorization, x_user_role))[
        "workflow"
    ]


async def _parse_link_reference(
    context: AuthContext, reference: str, body: dict[str, Any]
) -> tuple[dict[str, Any] | None, Any, str, str]:
    is_json_text = reference.startswith(("{", "["))
    if not is_json_text and platforms.is_runninghub_reference(reference):
        bundle = await _fetch_provider_bundle("runninghub", reference, context)
        preview = _public_preview_from_bundle(bundle)
        if preview is not None:
            return preview, None, "", ""
        document = _document_from_bundle(bundle, body.get("name"))
        return None, document, bundle.get("workflow_id") or str(uuid.uuid4()), "rh_link"
    if not is_json_text and platforms.is_liblib_reference(reference):
        bundle = await _fetch_provider_bundle("liblib", reference, context)
        document = _document_from_bundle(bundle, body.get("name"))
        return (
            None,
            document,
            bundle.get("workflow_id") or str(uuid.uuid4()),
            "liblib_link",
        )
    if reference.startswith(("http://", "https://")):
        raise CleanroomException(
            400,
            "INVALID_PROVIDER_REFERENCE",
            "仅支持 RunningHub 与 LiblibAI 工作流链接",
        )
    try:
        payload = json.loads(reference)
    except (TypeError, json.JSONDecodeError):
        raise CleanroomException(
            400, "INVALID_WORKFLOW", "url_or_text must contain workflow JSON"
        ) from None
    document = _parse_payload(payload, "canvas", body.get("name", "粘贴的工作流"))
    return None, document, str(uuid.uuid4()), "local_file"


@router.post("/parse-link")
async def mature_parse_link(
    request: Request,
    authorization: str | None = Header(None),
    x_user_role: str = Header("editor", alias="X-User-Role"),
):
    """从公开链接解析工作流并原子落盘至当前用户的主存储目录。

    识别 RunningHub / LiblibAI 域名后走对应平台通道；纯 JSON 文本仍按画布解析。
    凭据读取当前主体的本地配置或环境变量回退，解析请求不携带密钥。
    """
    context = _auth(authorization, x_user_role, True)
    body = await _json_body(request)
    if not isinstance(body, dict) or not isinstance(body.get("url_or_text"), str):
        raise CleanroomException(
            400, "INVALID_PROVIDER_REFERENCE", "url_or_text is required"
        )
    reference = body["url_or_text"].strip()
    target_folder = body.get("folder_id") or None
    if target_folder not in (None, "parsed_default"):
        _load_folder(context, str(target_folder))
    if not reference:
        raise CleanroomException(
            400, "EMPTY_INPUT", "请输入工作流链接或原始工作流 JSON"
        )
    preview, document, wf_id, source_type = await _parse_link_reference(
        context, reference, body
    )
    if preview is not None:
        return preview
    stored = document.as_dict()
    stored["workflow_id"] = wf_id
    stored["asset_id"] = asset_hub_bridge._workflow_asset_id(context, wf_id)
    stored["folder_id"] = target_folder
    stored["version"] = 1
    stored["source_type"] = source_type
    stored["source_url"] = reference
    needs_resolution = await _resolve_definitions_in_workbench(context, stored)
    stored.setdefault("metadata", {})["needs_host_resolution"] = needs_resolution

    with _STORAGE_LOCK:
        path = _path(context, wf_id)
        if path.exists():
            current = _load(path)
            expected = body.get("expected_version")
            if not isinstance(expected, int) or isinstance(expected, bool):
                raise CleanroomException(
                    409,
                    "VERSION_CONFLICT",
                    "此工作流已存在；重新导入必须携带原文档版本",
                )
            if expected != int(current.get("version", 1)):
                raise VersionConflictException(expected, int(current.get("version", 1)))
            stored["version"] = expected + 1
            stored["folder_id"] = body.get("folder_id", current.get("folder_id"))
        _atomic_write(path, stored)

    registration = asset_hub_bridge.register_workflow_to_asset_hub(
        wf_id, stored.get("name", "workflow"), document=stored, context=context
    )
    return {
        **stored,
        "needs_definition_resolution": needs_resolution,
        **asset_hub_bridge.registration_health(registration),
    }


@router.post("/parse-upload")
async def mature_parse_upload(
    request: Request,
    authorization: str | None = Header(None),
    x_user_role: str = Header("editor", alias="X-User-Role"),
):
    context = _auth(authorization, x_user_role, True)
    res = await upload(request, authorization, x_user_role)
    wf_data = res.get("workflow", {})
    wf_id = wf_data.get("workflow_id") or str(uuid.uuid4())
    wf_data["workflow_id"] = wf_id
    wf_data["asset_id"] = asset_hub_bridge._workflow_asset_id(context, wf_id)
    wf_data.setdefault("folder_id", "parsed_default")
    wf_data["version"] = 1
    wf_data["source_type"] = "local_file"
    wf_data.setdefault("metadata", {}).pop("resolved_api", None)
    needs_resolution = await _resolve_definitions_in_workbench(context, wf_data)
    wf_data.setdefault("metadata", {})["needs_host_resolution"] = needs_resolution
    with _STORAGE_LOCK:
        path = _path(context, wf_id)
        if path.exists():
            raise CleanroomException(
                409,
                "VERSION_CONFLICT",
                "此工作流已存在；请通过编辑接口携带原文档版本更新",
            )
        _atomic_write(path, wf_data)
    registration = asset_hub_bridge.register_workflow_to_asset_hub(
        wf_id, wf_data.get("name", "workflow"), document=wf_data, context=context
    )
    return {
        **wf_data,
        "needs_definition_resolution": needs_resolution,
        **asset_hub_bridge.registration_health(registration),
    }


@router.post("/item/{workflow_id}/resolve-definitions")
async def resolve_workflow_definitions(
    workflow_id: str,
    request: Request,
    authorization: str | None = Header(None),
    x_user_role: str = Header("editor", alias="X-User-Role"),
):
    """启动后先重试内部真实定义适配；只有仍不足时才需要宿主页面。"""
    context = _auth(authorization, x_user_role, True)
    body = await _json_body(request)
    expected = _expected_version(
        body.get("expected_version") if isinstance(body, dict) else None
    )
    path, _ = _resolve_workflow(context, workflow_id, write=True)
    with _STORAGE_LOCK:
        current = deepcopy(_load(path))
        if current.get("version") != expected:
            raise VersionConflictException(expected, current.get("version"))
    updated = deepcopy(current)
    needs_resolution = await _resolve_definitions_in_workbench(context, updated)
    updated.setdefault("metadata", {})["needs_host_resolution"] = needs_resolution
    with _STORAGE_LOCK:
        latest = _load(path)
        if latest.get("version") != expected:
            raise VersionConflictException(expected, latest.get("version"))
        if updated != current:
            updated["version"] = expected + 1
            _atomic_write(path, updated)
    registration = asset_hub_bridge.register_workflow_to_asset_hub(
        workflow_id, updated.get("name", "workflow"), document=updated, context=context
    )
    return {
        "workflow": updated,
        "needs_definition_resolution": needs_resolution,
        **asset_hub_bridge.registration_health(registration),
    }


@router.post("/execute", status_code=status.HTTP_202_ACCEPTED)
async def mature_execute(
    request: Request,
    authorization: str | None = Header(None),
    x_user_role: str = Header("editor", alias="X-User-Role"),
    idempotency_key: str | None = Header(None, alias="Idempotency-Key"),
):
    from gw.god_workflow import routes as _routes

    return await _routes.execute_task(
        request, authorization, x_user_role, idempotency_key
    )


def _canvas_contract(
    workflow_id: str, authorization: str | None, x_user_role: str
) -> dict[str, Any]:
    """Lightweight contract: promoted params only, no node/connection topology."""
    document = get_document(workflow_id, authorization, x_user_role)["workflow"]
    params = _promoted_params(document)
    return {
        "contract": {
            "version": 1,
            "workflow": "normalized WorkflowDocument",
            "export_formats": ["json"],
        },
        "workflow_id": workflow_id,
        "name": document.get("name"),
        "version": document.get("version", 1),
        "actuator_params": params,
        "node_info_list": _node_info_list(document, params),
        "data_status": "ok",
        "data_gaps": [],
    }


@router.get("/canvas-contract/{workflow_id}")
def mature_canvas_contract(
    workflow_id: str,
    authorization: str | None = Header(None),
    x_user_role: str = Header("editor", alias="X-User-Role"),
):
    return _canvas_contract(workflow_id, authorization, x_user_role)


@router.get("/export/{workflow_id}")
async def mature_export(
    workflow_id: str,
    request: Request,
    format: str = "json",
    authorization: str | None = Header(None),
    x_user_role: str = Header("editor", alias="X-User-Role"),
):
    """Format-branching export.

    ``json`` returns the complete stored document (back-compat).  ``api`` returns
    the ComfyUI API prompt map, ``node_info_list`` the RunningHub-style parameter
    list, and ``canvas_contract`` the lightweight promoted-params-only contract.
    """
    document = get_document(workflow_id, authorization, x_user_role)["workflow"]
    selected = (format or "json").lower()
    if selected == "json":
        return document
    if selected in ("litegraph", "comfyui"):
        context = _auth(authorization, x_user_role, False)
        return export_to_comfy_litegraph(
            document, await _native_schemas(context, document)
        )
    if selected == "api":
        return _api_prompt_payload(document)
    if selected == "node_info_list":
        return _node_info_list(document)
    if selected == "canvas_contract":
        return _canvas_contract(workflow_id, authorization, x_user_role)
    raise CleanroomException(400, "INVALID_EXPORT_FORMAT", "不支持的导出格式")


@router.post("/auto-layout/{workflow_id}", status_code=status.HTTP_200_OK)
async def mature_auto_layout(
    workflow_id: str,
    request: Request,
    authorization: str | None = Header(None),
    x_user_role: str = Header("editor", alias="X-User-Role"),
):
    """Real Sugiyama-style layered layout, persisted under version CAS.

    Layering is forward longest-path, terminal nodes are pulled back to their
    inputs, rows are ordered by bidirectional barycenter, and unconnected notes
    are packed into their own block.  Positions are written back to the stored
    document, so this is a mutating operation, not a read-only echo.
    """
    context = _auth(authorization, x_user_role, True)
    body = await _json_body(request, allow_empty=True)
    expected = (
        body.get("expected_version", request.query_params.get("expected_version"))
        if isinstance(body, dict)
        else None
    )
    path, _ = _resolve_workflow(context, workflow_id, write=True)
    with _STORAGE_LOCK:
        current = _load(path)
        current_version = int(current.get("version", 1))
        expected = _expected_version(expected)
        if expected != current_version:
            raise VersionConflictException(expected, current_version)
        dimensions = body.get("node_dimensions", {}) if isinstance(body, dict) else {}
        if not isinstance(dimensions, dict):
            raise CleanroomException(400, "INVALID_REQUEST", "节点尺寸必须为对象")
        for node in current.get("nodes", []):
            measured = dimensions.get(str(node.get("id")))
            if measured is not None:
                if not isinstance(measured, dict) or any(
                    type(measured.get(axis)) not in (int, float)
                    or not math.isfinite(measured[axis])
                    or not 0 < measured[axis] <= 100000
                    for axis in ("width", "height")
                ):
                    raise CleanroomException(400, "INVALID_REQUEST", "节点尺寸无效")
                node["position"] = {**node.get("position", {}), **measured}
        positions = compute_layout(
            current.get("nodes", []), current.get("connections", [])
        )
        for node in current.get("nodes", []):
            coordinates = positions.get(str(node.get("id")))
            if coordinates is None:
                continue
            position = node.get("position")
            if not isinstance(position, dict):
                position = {}
            position["x"] = coordinates[0]
            position["y"] = coordinates[1]
            node["position"] = position
        current["version"] = current_version + 1
        current["asset_id"] = current.get(
            "asset_id"
        ) or asset_hub_bridge._workflow_asset_id(context, workflow_id)
        _atomic_write(path, current)
    registration = asset_hub_bridge.register_workflow_to_asset_hub(
        workflow_id, current.get("name"), document=current, context=context
    )
    return {
        "workflow_id": workflow_id,
        "version": current["version"],
        "workflow": current,
        "document": _summary(current, workflow_id)["document"],
        **asset_hub_bridge.registration_health(registration),
    }
