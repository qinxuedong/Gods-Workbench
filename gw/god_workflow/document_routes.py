"""Workflow document CRUD, reparse, and version history routes."""

from __future__ import annotations

import shutil
import uuid
from copy import deepcopy
from datetime import UTC, datetime
from typing import Any

from fastapi import APIRouter, Header, Request, status

from gw.core.auth import AuthContext
from gw.core.errors import CleanroomException, VersionConflictException
from gw.god_workflow import asset_hub_bridge
from gw.god_workflow.compiler import execution_fingerprint
from gw.god_workflow.legacy_reparse import legacy_reparse_state
from gw.god_workflow.parser import extract_source_graph
from gw.god_workflow.workflow_bundle_service import _promoted_params
from gw.god_workflow.workflow_definition_service import _preserve_native_bindings
from gw.god_workflow.workflow_storage_service import (
    _STORAGE_LOCK,
    _assign_layout_positions,
    _atomic_write,
    _auth,
    _expected_version,
    _json_body,
    _load,
    _load_folder,
    _merge_user_node_data,
    _parse_payload,
    _path,
    _positions_all_at_origin,
    _reparse_flags,
    _resolve_workflow,
    _source_context,
    _stored_document_items,
    _summary,
    _workflow_versions_root,
    _workflow_write_auth,
)

router = APIRouter()


@router.post("/documents", status_code=status.HTTP_201_CREATED)
async def save_document(
    request: Request,
    authorization: str | None = Header(None),
    x_user_role: str = Header("editor", alias="X-User-Role"),
):
    context = _auth(authorization, x_user_role, True)
    name = request.query_params.get("name", "workflow")
    payload = await _json_body(request)
    document = _parse_payload(
        payload, request.query_params.get("source", "comfyui"), name
    )
    workflow_id = str(uuid.uuid4())
    stored = document.as_dict()
    folder_id = payload.get("folder_id") if isinstance(payload, dict) else None
    if folder_id is not None:
        with _STORAGE_LOCK:
            _load_folder(context, str(folder_id))
    stored.update(
        {
            "workflow_id": workflow_id,
            "version": 1,
            "folder_id": str(folder_id) if folder_id is not None else None,
        }
    )
    stored["asset_id"] = asset_hub_bridge._workflow_asset_id(context, workflow_id)
    stored.setdefault("metadata", {})["source_context"] = _source_context(
        context, stored.get("metadata", {}).get("source_context", {})
    )
    with _STORAGE_LOCK:
        _atomic_write(_path(context, workflow_id), stored)
    registration = asset_hub_bridge.register_workflow_to_asset_hub(
        workflow_id, name, document=stored, context=context
    )
    return {
        "name": name,
        "workflow_id": workflow_id,
        "version": 1,
        "workflow": stored,
        "document": _summary(stored, workflow_id)["document"],
        **asset_hub_bridge.registration_health(registration),
    }


@router.get("/documents")
def list_documents(
    authorization: str | None = Header(None),
    x_user_role: str = Header("editor", alias="X-User-Role"),
):
    context = _auth(authorization, x_user_role, False)
    documents = []
    with _STORAGE_LOCK:
        for path, item in _stored_document_items(context):
            documents.append(_summary(item, path.stem))
    return {
        "documents": [item["name"] for item in documents],
        "document_summaries": documents,
        "data_status": "ok",
        "data_gaps": [],
    }


@router.get("/documents/{workflow_id}")
def get_document(
    workflow_id: str,
    authorization: str | None = Header(None),
    x_user_role: str = Header("editor", alias="X-User-Role"),
):
    context = _auth(authorization, x_user_role, False)
    with _STORAGE_LOCK:
        _path_for_read, item = _resolve_workflow(context, workflow_id, write=False)
    wf_data = dict(item)
    wf_data["actuator_params"] = _promoted_params(wf_data)
    return {
        "workflow_id": workflow_id,
        "workflow": wf_data,
        "document": _summary(item, workflow_id)["document"],
        **_reparse_flags(item),
        "data_status": "ok",
        "data_gaps": [],
    }


def _resolve_updated_source_context(
    context: AuthContext,
    body: dict[str, Any],
    stored: dict[str, Any],
    *,
    readonly_source_repair: bool,
) -> dict[str, Any]:
    explicit_source = "source_context" in body
    raw_source = (
        body.get("source_context")
        if explicit_source
        else stored.get("metadata", {}).get("source_context", {})
    )
    try:
        return (
            {}
            if readonly_source_repair and not explicit_source
            else _source_context(context, raw_source)
        )
    except CleanroomException as exc:
        if (
            explicit_source
            or exc.status_code != 404
            or exc.code not in ("PROJECT_NOT_FOUND", "CANVAS_NOT_FOUND")
        ):
            raise
        if exc.code == "CANVAS_NOT_FOUND":
            try:
                return _source_context(
                    context, {"project_id": raw_source["project_id"]}
                )
            except CleanroomException:
                return {}
        return {}


def _apply_native_sync_metadata(
    current: dict[str, Any],
    stored: dict[str, Any],
    schemas: dict | None,
    host_prompt: Any,
    host_fields: Any,
) -> None:
    stored.setdefault("metadata", {})["source_context"] = deepcopy(
        current.get("metadata", {}).get("source_context", {})
    )
    stored["metadata"]["node_schemas"] = deepcopy(schemas or {})
    _preserve_native_bindings(current, stored, schemas or {})
    if host_prompt is not None:
        stored["metadata"]["resolved_api"] = {
            "source": "comfyui_graph_to_prompt",
            "prompt": deepcopy(host_prompt),
            "field_maps": deepcopy(host_fields or {}),
            "fingerprint": execution_fingerprint(stored),
        }
        stored["metadata"]["needs_host_resolution"] = False


async def _update_document(
    workflow_id: str,
    request: Request,
    authorization: str | None,
    x_user_role: str,
    *,
    native_sync: bool = False,
    schemas: dict | None = None,
    host_prompt=None,
    host_fields=None,
    allow_stale_source_repair: bool = False,
):
    context = _workflow_write_auth(authorization, x_user_role)
    body = await _json_body(request)
    if not isinstance(body, dict):
        raise CleanroomException(400, "INVALID_REQUEST", "请求体必须是 JSON 对象")
    readonly_source_repair = False
    try:
        path, _ = _resolve_workflow(context, workflow_id, write=True)
    except CleanroomException as exc:
        if not (
            allow_stale_source_repair
            and exc.status_code == 403
            and exc.code == "PROJECT_READ_ONLY"
        ):
            raise
        path, _ = _resolve_workflow(context, workflow_id, write=False)
        readonly_source_repair = True
    with _STORAGE_LOCK:
        current = _load(path)
        expected = _expected_version(
            body.pop("expected_version", request.query_params.get("expected_version"))
        )
        current_version = int(current.get("version", 1))
        if expected != current_version:
            raise VersionConflictException(expected, current_version)
        payload = body.get("payload", body.get("workflow", current))
        name = body.get("name", current.get("name", "workflow"))
        document = _parse_payload(
            payload, body.get("source", current.get("source", "comfyui")), name
        )
        stored = {**current, **document.as_dict()}
        cached_prompt = current.get("metadata", {}).get("resolved_api")
        if isinstance(cached_prompt, dict) and cached_prompt.get(
            "fingerprint"
        ) == execution_fingerprint(stored):
            stored.setdefault("metadata", {})["resolved_api"] = deepcopy(cached_prompt)
        if native_sync:
            _apply_native_sync_metadata(
                current, stored, schemas, host_prompt, host_fields
            )
        stored.update(
            {
                "workflow_id": workflow_id,
                "version": current_version + 1,
                "folder_id": body.get("folder_id", current.get("folder_id")),
            }
        )
        stored["asset_id"] = current.get(
            "asset_id"
        ) or asset_hub_bridge._workflow_asset_id(context, workflow_id)
        stored.setdefault("metadata", {})["source_context"] = (
            _resolve_updated_source_context(
                context, body, stored, readonly_source_repair=readonly_source_repair
            )
        )
        if stored["folder_id"] not in (None, "parsed_default"):
            _load_folder(context, str(stored["folder_id"]))
        _atomic_write(path, stored)
    registration = asset_hub_bridge.register_workflow_to_asset_hub(
        workflow_id, name, document=stored, context=context
    )
    return {
        "workflow_id": workflow_id,
        "version": current_version + 1,
        "workflow": stored,
        "document": _summary(stored, workflow_id)["document"],
        **asset_hub_bridge.registration_health(registration),
    }


@router.put("/documents/{workflow_id}")
@router.put("/item/{workflow_id}")
async def update_document(
    workflow_id: str,
    request: Request,
    authorization: str | None = Header(None),
    x_user_role: str = Header("editor", alias="X-User-Role"),
):
    return await _update_document(workflow_id, request, authorization, x_user_role)


@router.patch("/documents/{workflow_id}")
async def patch_document(
    workflow_id: str,
    request: Request,
    authorization: str | None = Header(None),
    x_user_role: str = Header("editor", alias="X-User-Role"),
):
    return await _update_document(workflow_id, request, authorization, x_user_role)


@router.delete("/documents/{workflow_id}")
@router.delete("/item/{workflow_id}")
async def delete_document(
    workflow_id: str,
    request: Request,
    authorization: str | None = Header(None),
    x_user_role: str = Header("editor", alias="X-User-Role"),
):
    context = _workflow_write_auth(authorization, x_user_role)
    body = await _json_body(request)
    if not isinstance(body, dict):
        raise CleanroomException(400, "INVALID_REQUEST", "请求体必须是 JSON 对象")
    path, _ = _resolve_workflow(context, workflow_id, write=True)
    with _STORAGE_LOCK:
        current = _load(path)
        expected = _expected_version(
            body.get("expected_version", request.query_params.get("expected_version"))
        )
        current_version = int(current.get("version", 1))
        if expected != current_version:
            raise VersionConflictException(expected, current_version)
        removed = asset_hub_bridge.remove_workflow_from_asset_hub(context, workflow_id)
        if removed.get("error"):
            raise CleanroomException(
                503, removed["error"], "资产投影清理未完成，文档保留，可重试删除"
            )
        path.unlink()
        shutil.rmtree(
            _workflow_versions_root(context, workflow_id, document_path=path),
            ignore_errors=True,
        )
    return {
        "workflow_id": workflow_id,
        "deleted": True,
        "data_status": "ok",
        "data_gaps": [],
    }


@router.post("/documents/{workflow_id}/rename")
async def rename_document(
    workflow_id: str,
    request: Request,
    authorization: str | None = Header(None),
    x_user_role: str = Header("editor", alias="X-User-Role"),
):
    context = _workflow_write_auth(authorization, x_user_role)
    body = await _json_body(request)
    if not isinstance(body, dict):
        raise CleanroomException(400, "INVALID_REQUEST", "请求体必须是 JSON 对象")
    path, _ = _resolve_workflow(context, workflow_id, write=True)
    with _STORAGE_LOCK:
        current = _load(path)
        expected = _expected_version(
            body.get("expected_version", request.query_params.get("expected_version"))
        )
        current_version = int(current.get("version", 1))
        if expected != current_version:
            raise VersionConflictException(expected, current_version)
        current["name"] = str(body.get("name", "")).strip() or current.get(
            "name", "workflow"
        )
        current["version"] = current_version + 1
        _atomic_write(path, current)
    registration = asset_hub_bridge.register_workflow_to_asset_hub(
        workflow_id, current["name"], document=current, context=context
    )
    return {
        "workflow_id": workflow_id,
        "version": current["version"],
        "workflow": current,
        "document": _summary(current, workflow_id)["document"],
        **asset_hub_bridge.registration_health(registration),
    }


def _build_reparsed_document(
    context: AuthContext,
    workflow_id: str,
    current: dict[str, Any],
    current_version: int,
) -> dict[str, Any]:
    graph = extract_source_graph(current.get("raw_payload"))
    if graph is None:
        raise CleanroomException(
            422,
            "REPARSE_SOURCE_UNAVAILABLE",
            "保存的原始来源缺少可重新解析的源图，未做任何修改",
        ) from None
    try:
        parsed = _parse_payload(
            deepcopy(graph),
            current.get("source") or "comfyui",
            current.get("name") or "workflow",
        )
    except CleanroomException as exc:
        raise CleanroomException(
            422,
            "REPARSE_SOURCE_UNAVAILABLE",
            f"原始来源无法重新解析（{exc.code}），未做任何修改",
        ) from None
    parsed_dict = parsed.as_dict()
    stored = {**current, **parsed_dict}
    stored["metadata"] = {
        **(current.get("metadata") or {}),
        **(parsed_dict.get("metadata") or {}),
    }
    stored["metadata"].pop("resolved_api", None)
    _merge_user_node_data(stored.get("nodes"), current.get("nodes"))
    if _positions_all_at_origin(stored.get("nodes")):
        _assign_layout_positions(stored["nodes"], stored.get("connections"))
    stored.update(
        {
            "workflow_id": workflow_id,
            "version": current_version + 1,
            "asset_id": current.get("asset_id")
            or asset_hub_bridge._workflow_asset_id(context, workflow_id),
        }
    )
    return stored


@router.post("/workflows/{workflow_id}/reparse", status_code=status.HTTP_200_OK)
@router.post("/documents/{workflow_id}/reparse", status_code=status.HTTP_200_OK)
async def reparse_document(
    workflow_id: str,
    request: Request,
    authorization: str | None = Header(None),
    x_user_role: str = Header("editor", alias="X-User-Role"),
):
    """从已保存的原始来源（raw_payload）离线重解析并写入新版本。

    只读本地已保存数据，绝不访问网络；``expected_version`` 过期返回 409，
    无法重新解析时返回明确错误码且不修改任何数据。原版本先落入历史目录
    再写新版本，因此中断后原数据仍完整可读回。
    """
    context = _workflow_write_auth(authorization, x_user_role)
    body = await _json_body(request, allow_empty=True)
    body = body if isinstance(body, dict) else {}
    expected = _expected_version(
        body.get("expected_version", request.query_params.get("expected_version"))
    )
    path, _ = _resolve_workflow(context, workflow_id, write=True)
    with _STORAGE_LOCK:
        current = _load(path)
        current_version = int(current.get("version", 1))
        if expected != current_version:
            raise VersionConflictException(expected, current_version)
        needs, _reason = legacy_reparse_state(current)
        if not needs:
            return {
                "workflow_id": workflow_id,
                "version": current_version,
                "workflow": current,
                "document": _summary(current, workflow_id)["document"],
                "reparse_performed": False,
                "actuator_params": _promoted_params(current),
                **_reparse_flags(current),
                "data_status": "ok",
                "data_gaps": [],
            }
        stored = _build_reparsed_document(
            context, workflow_id, current, current_version
        )
        _atomic_write(
            _workflow_versions_root(context, workflow_id, document_path=path)
            / f"{current_version}.json",
            deepcopy(current),
        )
        _atomic_write(path, stored)
    registration = asset_hub_bridge.register_workflow_to_asset_hub(
        workflow_id, stored.get("name", "workflow"), document=stored, context=context
    )
    return {
        "workflow_id": workflow_id,
        "version": stored["version"],
        "workflow": stored,
        "document": _summary(stored, workflow_id)["document"],
        "reparse_performed": True,
        "actuator_params": _promoted_params(stored),
        **_reparse_flags(stored),
        **asset_hub_bridge.registration_health(registration),
    }


@router.get("/workflows/{workflow_id}/versions")
def list_workflow_versions(
    workflow_id: str,
    authorization: str | None = Header(None),
    x_user_role: str = Header("editor", alias="X-User-Role"),
):
    """列出经 reparse 保留的历史版本（新版本在前）。"""
    context = _auth(authorization, x_user_role, False)
    document_path, _ = _resolve_workflow(context, workflow_id, write=False)
    versions_root = _workflow_versions_root(
        context, workflow_id, document_path=document_path
    )
    if not document_path.is_file() and not any(versions_root.glob("*.json")):
        raise CleanroomException(404, "WORKFLOW_NOT_FOUND", "工作流不存在")
    versions = []
    for path in versions_root.glob("*.json"):
        if path.stem.isascii() and path.stem.isdecimal():
            archived_at = datetime.fromtimestamp(path.stat().st_mtime, UTC).isoformat()
            versions.append({"version": int(path.stem), "archived_at": archived_at})
    versions.sort(key=lambda item: item["version"], reverse=True)
    return {
        "workflow_id": workflow_id,
        "versions": versions,
        "data_status": "ok",
        "data_gaps": [],
    }


@router.get("/workflows/{workflow_id}/versions/{version}")
def get_workflow_version(
    workflow_id: str,
    version: str,
    authorization: str | None = Header(None),
    x_user_role: str = Header("editor", alias="X-User-Role"),
):
    """读回指定历史版本的完整原文档。"""
    context = _auth(authorization, x_user_role, False)
    parsed_version = _expected_version(version)
    document_path, _ = _resolve_workflow(context, workflow_id, write=False)
    path = (
        _workflow_versions_root(context, workflow_id, document_path=document_path)
        / f"{parsed_version}.json"
    )
    if not path.is_file():
        raise CleanroomException(
            404, "WORKFLOW_VERSION_NOT_FOUND", "该历史版本不存在"
        ) from None
    document = _load(path)
    return {
        "workflow_id": workflow_id,
        "version": parsed_version,
        "workflow": document,
        **_reparse_flags(document),
        "data_status": "ok",
        "data_gaps": [],
    }
