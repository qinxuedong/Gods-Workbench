"""Workflow folder management routes."""

from __future__ import annotations

import uuid

from fastapi import APIRouter, Header, Request, status

from gw.core.errors import CleanroomException
from gw.god_workflow.workflow_storage_service import (
    _STORAGE_LOCK,
    _atomic_write,
    _auth,
    _check_folder_revision,
    _folder_has_document,
    _folder_path,
    _folder_revision,
    _folder_root,
    _folder_tree,
    _json_body,
    _load,
    _load_folder,
)

router = APIRouter()


@router.get("/folders")
def list_folders(
    authorization: str | None = Header(None),
    x_user_role: str = Header("editor", alias="X-User-Role"),
):
    context = _auth(authorization, x_user_role, False)
    with _STORAGE_LOCK:
        items = [_load(path) for path in sorted(_folder_root(context).glob("*.json"))]
    return {"folders": items, "data_status": "ok", "data_gaps": []}


@router.post("/folders", status_code=status.HTTP_201_CREATED)
async def create_folder(
    request: Request,
    authorization: str | None = Header(None),
    x_user_role: str = Header("editor", alias="X-User-Role"),
):
    context = _auth(authorization, x_user_role, True)
    body = await _json_body(request)
    if not isinstance(body, dict):
        raise CleanroomException(400, "INVALID_REQUEST", "请求体必须是 JSON 对象")
    parent_id = body.get("parent_id")
    with _STORAGE_LOCK:
        if parent_id is not None:
            _load_folder(context, str(parent_id))
        folder_id = str(uuid.uuid4())
        folder = {
            "folder_id": folder_id,
            "name": str(body.get("name", "新目录")).strip() or "新目录",
            "parent_id": str(parent_id) if parent_id is not None else None,
            "revision": 1,
        }
        _atomic_write(_folder_path(context, folder_id), folder)
    return {"folder": folder, "data_status": "ok", "data_gaps": []}


@router.get("/folders/tree")
def folder_tree(
    authorization: str | None = Header(None),
    x_user_role: str = Header("editor", alias="X-User-Role"),
):
    context = _auth(authorization, x_user_role, False)
    with _STORAGE_LOCK:
        tree = _folder_tree(context)
    return {"tree": tree, "data_status": "ok", "data_gaps": []}


@router.get("/folders/{folder_id}")
def get_folder(
    folder_id: str,
    authorization: str | None = Header(None),
    x_user_role: str = Header("editor", alias="X-User-Role"),
):
    context = _auth(authorization, x_user_role, False)
    with _STORAGE_LOCK:
        folder = _load_folder(context, folder_id)
    return {"folder": folder, "data_status": "ok", "data_gaps": []}


async def _apply_folder_update(
    folder_id: str, request: Request, authorization: str | None, x_user_role: str
):
    """Rename/move a folder under revision CAS; shared by PATCH and PUT."""
    context = _auth(authorization, x_user_role, True)
    body = await _json_body(request)
    if not isinstance(body, dict):
        raise CleanroomException(400, "INVALID_REQUEST", "请求体必须是 JSON 对象")
    with _STORAGE_LOCK:
        folder = _load_folder(context, folder_id)
        _check_folder_revision(folder, _folder_revision(body, request))
        if "name" in body:
            folder["name"] = str(body["name"]).strip() or folder["name"]
        if "parent_id" in body:
            target = body.get("parent_id")
            if target is not None:
                target = str(target)
                if target == folder_id:
                    raise CleanroomException(409, "FOLDER_CYCLE", "目录不能移动到自身")
                _load_folder(context, target)
                cursor = target
                while cursor is not None:
                    if cursor == folder_id:
                        raise CleanroomException(
                            409, "FOLDER_CYCLE", "目录不能移动到其子目录"
                        )
                    cursor = _load_folder(context, cursor).get("parent_id")
            folder["parent_id"] = target
        folder["revision"] = int(folder.get("revision", 1)) + 1
        _atomic_write(_folder_path(context, folder_id), folder)
    return {"folder": folder, "data_status": "ok", "data_gaps": []}


@router.patch("/folders/{folder_id}")
async def patch_folder(
    folder_id: str,
    request: Request,
    authorization: str | None = Header(None),
    x_user_role: str = Header("editor", alias="X-User-Role"),
):
    return await _apply_folder_update(folder_id, request, authorization, x_user_role)


@router.put("/folders/{folder_id}")
async def put_folder(
    folder_id: str,
    request: Request,
    authorization: str | None = Header(None),
    x_user_role: str = Header("editor", alias="X-User-Role"),
):
    """PUT shares PATCH semantics, including the revision CAS."""
    return await _apply_folder_update(folder_id, request, authorization, x_user_role)


@router.delete("/folders/{folder_id}")
async def delete_folder(
    folder_id: str,
    request: Request,
    authorization: str | None = Header(None),
    x_user_role: str = Header("editor", alias="X-User-Role"),
):
    context = _auth(authorization, x_user_role, True)
    body = await _json_body(request)
    with _STORAGE_LOCK:
        folder = _load_folder(context, folder_id)
        _check_folder_revision(folder, _folder_revision(body, request))
        child_exists = any(
            item.get("parent_id") == folder_id
            for item in (_load(path) for path in _folder_root(context).glob("*.json"))
        )
        document_exists = _folder_has_document(context, folder_id)
        if child_exists or document_exists:
            raise CleanroomException(409, "FOLDER_NOT_EMPTY", "目录不为空")
        _folder_path(context, folder_id).unlink()
    return {
        "folder_id": folder_id,
        "deleted": True,
        "data_status": "ok",
        "data_gaps": [],
    }


@router.post("/folders/{folder_id}/move")
async def move_folder(
    folder_id: str,
    request: Request,
    authorization: str | None = Header(None),
    x_user_role: str = Header("editor", alias="X-User-Role"),
):
    context = _auth(authorization, x_user_role, True)
    body = await _json_body(request)
    if not isinstance(body, dict):
        raise CleanroomException(400, "INVALID_REQUEST", "请求体必须是 JSON 对象")
    target = body.get("parent_id")
    with _STORAGE_LOCK:
        folder = _load_folder(context, folder_id)
        _check_folder_revision(folder, _folder_revision(body, request))
        if target is not None:
            target = str(target)
            if target == folder_id:
                raise CleanroomException(409, "FOLDER_CYCLE", "目录不能移动到自身")
            _load_folder(context, target)
            cursor = target
            while cursor is not None:
                if cursor == folder_id:
                    raise CleanroomException(
                        409, "FOLDER_CYCLE", "目录不能移动到其子目录"
                    )
                cursor = _load_folder(context, cursor).get("parent_id")
        folder["parent_id"] = target
        folder["revision"] = int(folder.get("revision", 1)) + 1
        _atomic_write(_folder_path(context, folder_id), folder)
    return {"folder": folder, "data_status": "ok", "data_gaps": []}
