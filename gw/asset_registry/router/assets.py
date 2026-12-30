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

"""素材注册表核心素材 CRUD、导入导出与媒体流路由。"""

from __future__ import annotations

import uuid
from datetime import UTC, datetime
from typing import Any

from fastapi import APIRouter, Body, Header, Query, Request, Response, status

from gw.asset_registry import media_probe
from gw.asset_registry import repository as repo
from gw.asset_registry.router.common import (
    MAX_IMPORT_BYTES,
    _annotate_has_provenance,
    _annotate_list_has_provenance,
    _ascii_filename,
    _asset_closure_projection,
    _content_disposition,
    _edit_auth,
    _header_safe,
    _ids,
    _json_body,
    _kind_from_name,
    _media_file_response,
    _media_type,
    _payload,
    _pdf_response,
    _read_auth,
    _require_asset_project_read_access,
    _version,
    get_cross_domain_hook,
)
from gw.asset_registry.service import (
    DATA_STATUS_OK,
    default_asset_registry_service,
)
from gw.core import storage
from gw.core.errors import CleanroomException
from gw.projects_hub.service import (
    default_projects_service,
    owner_key_for_context,
    require_project_write_context,
)
from gw.settings.service import (
    default_storage_settings_service,
)

router = APIRouter()


def _validate_list_assets_params(
    *,
    limit: str | None,
    structured: bool,
    legacy_filters: tuple[Any, ...],
    text: str | None,
    legacy_text: str | None,
    project_id: str | None,
    context: Any,
) -> tuple[int, str | None, str | None]:
    if structured and any(value is not None for value in legacy_filters):
        raise CleanroomException(400, "UNSUPPORTED_FILTER_VALUE", "结构化查询不能混用旧版过滤参数")
    if limit is None:
        effective_limit = 50 if structured else 100
    else:
        try:
            effective_limit = int(limit)
        except (TypeError, ValueError):
            raise CleanroomException(400, "INVALID_LIMIT", "limit 必须是整数") from None
    if type(effective_limit) is not int or effective_limit < 1 or effective_limit > (200 if structured else 1500):
        raise CleanroomException(400, "INVALID_LIMIT", "limit 超出当前查询允许范围")
    structured_text = text
    if structured and legacy_text:
        if structured_text and structured_text != legacy_text:
            raise CleanroomException(400, "UNSUPPORTED_FILTER_VALUE", "结构化查询不能混用 query/search")
        structured_text = legacy_text
    if project_id:
        if "?" in project_id:
            project_id = project_id.split("?")[0]
        if project_id != "__all__":
            owner_key = None
            role = str(getattr(context, "role", "") or "")
            try:
                owner_key = owner_key_for_context(context)
            except CleanroomException:
                owner_key = None
            from gw.projects_hub import service as projects_service_module
            if not projects_service_module.default_projects_service.can_read_project(
                project_id, owner_key=owner_key, role=role
            ):
                raise CleanroomException(404, "PROJECT_NOT_FOUND", "项目不存在")
    return effective_limit, structured_text, project_id


@router.get("/assets", summary="分页读取素材登记", status_code=status.HTTP_200_OK)
def list_registry_assets(
    limit: str | None = Query(None),
    offset: int = Query(0, ge=0),
    dynamic_limit: int | None = Query(None, ge=1, le=1500),
    cursor: str | None = Query(None),
    sort: str | None = Query(None),
    view: str | None = Query(None),
    query: str | None = Query(None),
    search: str | None = Query(None),
    project_id: str | None = Query(None),
    kind: str | None = Query(None),
    category: str | None = Query(None),
    tag: str | None = Query(None),
    include_tags: str | None = Query(None),
    exclude_tags: str | None = Query(None),
    root_id: str | None = Query(None),
    folder_path: str | None = Query(None),
    board_sources: str | None = Query(None),
    collection_id: str | None = Query(None),
    recent_days: int | None = Query(None),
    archived: bool | None = Query(None),
    scope: str | None = Query(None),
    text: str | None = Query(None),
    filters: str | None = Query(None),
    include: str | None = Query(None),
    entity_type: str | None = Query(None),
    entity_id: str | None = Query(None),
    shot_size: str | None = Query(None),
    camera_movement: str | None = Query(None),
    focal_length: str | None = Query(None),
    lighting_phase: str | None = Query(None),
    aspect_ratio: str | None = Query(None),
    include_removed: bool = Query(False),
    authorization: str | None = Header(None),
    x_user_role: str = Header("editor", alias="X-User-Role"),
):
    context = _read_auth(authorization, x_user_role)
    structured = any(value is not None for value in (scope, text, filters, include))
    effective_limit, structured_text, project_id = _validate_list_assets_params(
        limit=limit,
        structured=structured,
        legacy_filters=(entity_type, entity_id, shot_size, camera_movement, focal_length, lighting_phase, aspect_ratio),
        text=text,
        legacy_text=query or search,
        project_id=project_id,
        context=context,
    )
    return _annotate_list_has_provenance(
        repo.list_assets(effective_limit, offset, query or search, kind, archived, cursor=cursor, sort=sort,
                         view=view, category=category, tag=tag, project_id=project_id,
                         include_tags=include_tags, exclude_tags=exclude_tags, root_id=root_id,
                         collection_id=collection_id, recent_days=recent_days,
                         structured=structured, scope=scope, text=structured_text,
                         filters=filters, include=include,
                         entity_type=entity_type, entity_id=entity_id,
                         shot_size=shot_size, camera_movement=camera_movement,
                         focal_length=focal_length, lighting_phase=lighting_phase,
                         aspect_ratio=aspect_ratio,
                         include_removed=include_removed, dynamic_limit=dynamic_limit,
                         folder_path=folder_path, board_sources=board_sources)
    )


@router.post("/assets/produced", summary="回写生产链产物与来源链", status_code=status.HTTP_200_OK)
def register_produced_registry_asset(
    payload: dict[str, Any] | None = Body(default=None),
    authorization: str | None = Header(None),
    x_user_role: str = Header("editor", alias="X-User-Role"),
):
    _edit_auth(authorization, x_user_role)
    body = _payload(payload)
    return default_asset_registry_service.register_produced_asset(
        str(body.get("asset_id") or ""),
        provenance=body.get("provenance"),
        target_root_id=str(body.get("target_root_id") or ""),
        metadata=body.get("metadata") if isinstance(body.get("metadata"), dict) else None,
    )


@router.get("/assets/{asset_id}", summary="读取素材登记详情", status_code=status.HTTP_200_OK)
def get_registry_asset(
    asset_id: str,
    authorization: str | None = Header(None),
    x_user_role: str = Header("editor", alias="X-User-Role"),
):
    _read_auth(authorization, x_user_role)
    return {"asset": _annotate_has_provenance(repo.get_asset(asset_id)), "data_status": DATA_STATUS_OK}


@router.get("/assets/{asset_id}/provenance", summary="反查产物来源链", status_code=status.HTTP_200_OK)
def get_registry_asset_provenance(
    asset_id: str,
    authorization: str | None = Header(None),
    x_user_role: str = Header("editor", alias="X-User-Role"),
):
    _read_auth(authorization, x_user_role)
    return default_asset_registry_service.provenance_chain(asset_id)


@router.get("/assets/{asset_id}/media", summary="读取素材媒体", status_code=status.HTTP_200_OK)
def get_asset_media(
    asset_id: str,
    project_id: str | None = Query(None),
    range_header: str | None = Header(None, alias="Range"),
    authorization: str | None = Header(None),
    x_user_role: str = Header("editor", alias="X-User-Role"),
):
    context = _read_auth(authorization, x_user_role)
    _require_asset_project_read_access(asset_id, context, project_id)
    path = repo.media_file(asset_id)
    if path is None:
        record = repo.get_asset(asset_id)
        if record.get("metadata", {}).get("workflow_owner"):
            resolved = get_cross_domain_hook("resolve_workflow_asset_file")(context, asset_id)
            if resolved:
                private_path, asset = resolved
                return _media_file_response(
                    private_path, asset["content_type"], range_header
                )
        repo._unavailable("/api/asset-registry/assets/{asset_id}/media",
                          "MEDIA_NOT_AVAILABLE", "该素材没有可读取的媒体文件")
    return _media_file_response(
        path,
        _media_type(path),
        range_header,
        {"X-Media-Display": _header_safe(repo.storage.relative_display(path))},
    )


@router.get("/assets/{asset_id}/video/frame", summary="读取视频帧", status_code=status.HTTP_200_OK)
def get_video_frame(
    asset_id: str,
    at: float | None = Query(None, ge=0),
    authorization: str | None = Header(None),
    x_user_role: str = Header("editor", alias="X-User-Role"),
):
    _read_auth(authorization, x_user_role)
    return media_probe.extract_frame(asset_id, float(at or 0))


@router.get("/assets/{asset_id}/video/storyboard", summary="读取视频分镜", status_code=status.HTTP_200_OK)
def get_video_storyboard(
    asset_id: str,
    version: str | None = Query(None),
    cached_only: bool = Query(False),
    authorization: str | None = Header(None),
    x_user_role: str = Header("editor", alias="X-User-Role"),
):
    _read_auth(authorization, x_user_role)
    # 缓存根由媒体仓储统一解析（cache_folder 口径），本模块不反向依赖其内部路径规则。
    return media_probe.storyboard(
        asset_id,
        version,
        cache_root=get_cross_domain_hook("media_cache_root_relative")(),
        cached_only=cached_only,
    )


def _import_project_multipart_asset(
    *, form: Any, context: Any, data: bytes, raw_filename: str, name: str, requested_kind: str, project_id: str
) -> dict[str, Any]:
    require_project_write_context(project_id, context)
    bucket = str(form.get("bucket") or "02_references").strip() or "02_references"
    episode_code = str(form.get("episode_code") or "").strip() or None
    try:
        project = default_projects_service.get_project(project_id)
        project_name = str(getattr(project, "name", "") or project_id)
    except CleanroomException:
        project_name = project_id
    target_dir = storage.resolve_project_workspace_dir(
        project_id, project_name, bucket=bucket, episode_code=episode_code, create=True
    )
    stamp = datetime.now(UTC).strftime("%Y%m%dT%H%M%SZ")
    safe_base = storage.sanitize_ascii_media_filename(raw_filename or name, default_stem="upload", max_len=64)
    disk_name = f"ref_{stamp}_{uuid.uuid4().hex[:8]}_{safe_base}"
    storage.write_file_atomic(target_dir / disk_name, data)
    relative_path = storage.format_project_media_relative_path(
        project_id, project_name, bucket, disk_name, episode_code=episode_code
    )
    asset = repo.register_project_media_asset(
        project_id=project_id,
        bucket=bucket,
        display_path=relative_path,
        name=name,
        kind=requested_kind or _kind_from_name(raw_filename or name),
        size_bytes=len(data),
        episode_code=episode_code,
        metadata={"source": "upload", "original_filename": raw_filename},
    )
    return {
        "asset": asset,
        "assets": [asset],
        "asset_ids": [asset["asset_id"]],
        "revision": repo.state().read()["revision"],
        "data_status": DATA_STATUS_OK,
        "data_gaps": [],
    }


async def _import_multipart_upload(request: Request, context: Any) -> dict[str, Any]:
    form = await request.form()
    upload = form.get("file")
    if upload is None or not hasattr(upload, "read"):
        raise CleanroomException(400, "INVALID_REQUEST", "缺少 file 上传字段")
    data = await upload.read()
    if not data:
        raise CleanroomException(400, "INVALID_REQUEST", "上传文件为空")
    if len(data) > MAX_IMPORT_BYTES:
        raise CleanroomException(413, "PAYLOAD_TOO_LARGE", "上传文件超过 64MB 上限")
    raw_filename = str(getattr(upload, "filename", "") or form.get("name") or "").strip()
    target_scope = str(form.get("target") or "").strip().lower()
    requested_kind = str(form.get("kind") or "").strip().lower()
    if target_scope == "user-lut" or requested_kind == "lut":
        return repo.import_user_lut_bytes(
            raw_filename or str(form.get("name") or ""),
            data,
            conflict_resolution=str(form.get("conflict_resolution") or "ask"),
            client_request_id=str(form.get("client_request_id") or "") or None,
        )
    name = str(form.get("name") or getattr(upload, "filename", "") or "未命名素材").strip()
    project_id = str(form.get("project_id") or "").strip()
    if project_id:
        return _import_project_multipart_asset(
            form=form, context=context, data=data, raw_filename=raw_filename,
            name=name, requested_kind=requested_kind, project_id=project_id,
        )
    result = repo.import_assets([{"name": name, "kind": _kind_from_name(name), "size_bytes": len(data)}], "upload", None)
    asset_id = result["asset_ids"][0]
    # 落盘命名优先取真实上传文件名：展示名可能不带扩展名，丢失扩展名会让预览代理按无后缀文件处理。
    target = repo.stored_upload_path(asset_id, str(getattr(upload, "filename", "") or name))

    def mutate(raw: dict[str, Any]) -> Any:
        item = raw["assets"][asset_id]
        item["display_path"] = None
        item["stored_name"] = target.name
        item["size_bytes"] = len(data)
        return raw

    repo.state().mutate(mutate)
    target.write_bytes(data)
    asset = repo.get_asset(asset_id)
    return {
        "asset": asset,
        "assets": [asset],
        "asset_ids": [asset_id],
        "revision": repo.state().read()["revision"],
        "data_status": DATA_STATUS_OK,
        "data_gaps": [],
    }


@router.post("/assets/import", summary="导入素材登记", status_code=status.HTTP_200_OK)
async def import_registry_assets(
    request: Request,
    authorization: str | None = Header(None),
    x_user_role: str = Header("editor", alias="X-User-Role"),
):
    """导入素材：JSON 批量登记，或 multipart 单文件真实落盘到数据目录。

    真实文件写入数据目录（不是素材目录），文件名由服务端生成，不信任调用方路径。
    """
    context = _edit_auth(authorization, x_user_role)
    content_type = (request.headers.get("content-type") or "").lower()
    if "multipart/form-data" in content_type:
        return await _import_multipart_upload(request, context)
    payload = await _json_body(request)
    items = payload.get("items")
    if not isinstance(items, list) or not items:
        if payload.get("name"):
            items = [payload]
        else:
            raise CleanroomException(400, "INVALID_REQUEST", "缺少 items 或 name")
    return repo.import_assets(items, str(payload.get("source_kind") or "manual"), _version(payload))


@router.post("/assets/archive", summary="打包下载所选素材", status_code=status.HTTP_200_OK)
def archive_registry_assets(
    payload: dict[str, Any] | None = Body(None),
    authorization: str | None = Header(None),
    x_user_role: str = Header("editor", alias="X-User-Role"),
):
    """前端「打包下载」入口：把所选素材的真实本地文件打包为 zip。

    无任何可打包文件时 503（不返回空假包）；越界/未配置根目录同样失败关闭。
    """
    _read_auth(authorization, x_user_role)
    body = _payload(payload)
    asset_ids = _ids(body)
    if not asset_ids:
        raise CleanroomException(400, "INVALID_REQUEST", "缺少 asset_ids")
    content = repo.export_archive(asset_ids)
    name = str(body.get("name") or "assets")
    return Response(content=content, media_type="application/zip",
                    headers={"Content-Disposition": _content_disposition(name, "assets", ".zip"),
                             "X-Archive-Filename": _ascii_filename(name, "assets") + ".zip"})


@router.post("/assets/export-pdf", summary="导出素材 PDF", status_code=status.HTTP_200_OK)
def export_registry_pdf(
    payload: dict[str, Any] | None = Body(None),
    authorization: str | None = Header(None),
    x_user_role: str = Header("editor", alias="X-User-Role"),
):
    _read_auth(authorization, x_user_role)
    body = _payload(payload)
    return _pdf_response(_ids(body), str(body.get("name") or "资产导出"))


@router.post("/assets/archive-bundle", include_in_schema=False)
def export_registry_archive(
    payload: dict[str, Any] | None = Body(None),
    authorization: str | None = Header(None),
    x_user_role: str = Header("editor", alias="X-User-Role"),
):
    """把所选素材的本地文件真实打包为 zip（无可用文件即 503）。"""
    _read_auth(authorization, x_user_role)
    body = _payload(payload)
    content = repo.export_archive(_ids(body))
    return Response(content=content, media_type="application/zip",
                    headers={"Content-Disposition": 'attachment; filename="assets.zip"'})


@router.post("/assets/relations", summary="建立素材关系", status_code=status.HTTP_200_OK)
def create_asset_relation(
    payload: dict[str, Any] | None = Body(None),
    authorization: str | None = Header(None),
    x_user_role: str = Header("editor", alias="X-User-Role"),
):
    _edit_auth(authorization, x_user_role)
    body = _payload(payload)
    asset_ids = _ids(body)
    if len(asset_ids) >= 2:
        return repo.related_assets(asset_ids, str(body.get("relation_type") or body.get("kind") or "related"),
                                   _version(body))
    from_asset_id = str(body.get("from_asset_id") or "")
    to_asset_id = str(body.get("to_asset_id") or "")
    if not from_asset_id or not to_asset_id:
        raise CleanroomException(400, "INVALID_REQUEST", "缺少 asset_ids 或 from_asset_id/to_asset_id")
    return repo.create_relation(from_asset_id, to_asset_id,
                                str(body.get("relation_type") or body.get("kind") or "related"),
                                _version(body))


@router.post("/assets/resolve-reference", summary="解析素材引用", status_code=status.HTTP_200_OK)
def resolve_asset_reference(
    payload: dict[str, Any] | None = Body(None),
    authorization: str | None = Header(None),
    x_user_role: str = Header("editor", alias="X-User-Role"),
):
    _read_auth(authorization, x_user_role)
    body = _payload(payload)
    reference = str(body.get("asset_id") or "")
    if not reference:
        raise CleanroomException(400, "INVALID_REQUEST", "缺少 asset_id")
    return repo.resolve_reference(reference)


@router.post("/assets/tags", summary="批量添加标签", status_code=status.HTTP_200_OK)
def add_asset_tags(
    payload: dict[str, Any] | None = Body(None),
    authorization: str | None = Header(None),
    x_user_role: str = Header("editor", alias="X-User-Role"),
):
    _edit_auth(authorization, x_user_role)
    body = _payload(payload)
    names = body.get("names") or body.get("tags") or []
    names = [str(n) for n in names] if isinstance(names, list) else []
    result = repo.add_tags(_ids(body), names, _version(body))
    return {**result, "assets": repo.assets_snapshot(_ids(body))}


@router.patch("/assets/{asset_id}", summary="更新素材登记", status_code=status.HTTP_200_OK)
def update_registry_asset(
    asset_id: str,
    payload: dict[str, Any] | None = Body(None),
    authorization: str | None = Header(None),
    x_user_role: str = Header("editor", alias="X-User-Role"),
):
    context = _read_auth(authorization, x_user_role)
    raw_asset = repo.get_asset(asset_id)
    if str(getattr(context, "role", "") or "").lower() not in {"editor", "admin", "governor"}:
        raise CleanroomException(404, "ASSET_NOT_FOUND", f"素材 {asset_id} 不存在")
    project_ids = list(raw_asset.get("project_ids") or [])
    if raw_asset.get("project_id") and raw_asset["project_id"] not in project_ids:
        project_ids.append(raw_asset["project_id"])
    for pid in project_ids:
        try:
            require_project_write_context(pid, context)
        except CleanroomException as exc:
            if exc.status_code == 404:
                raise CleanroomException(404, "ASSET_NOT_FOUND", f"素材 {asset_id} 不存在") from exc
            raise
    body = _payload(payload)
    _version(body, required=True)
    return repo.update_asset(asset_id, body)


@router.delete("/assets/{asset_id}", summary="删除素材（移入回收站）", status_code=status.HTTP_200_OK)
def delete_registry_asset(
    asset_id: str,
    payload: dict[str, Any] | None = Body(None),
    authorization: str | None = Header(None),
    x_user_role: str = Header("editor", alias="X-User-Role"),
    x_gw_recycler_mode: str | None = Header(None, alias="X-GW-Recycle-Mode"),
):
    context = _read_auth(authorization, x_user_role)
    raw_asset = repo.get_asset(asset_id)
    if str(getattr(context, "role", "") or "").lower() not in {"editor", "admin", "governor"}:
        raise CleanroomException(404, "ASSET_NOT_FOUND", f"素材 {asset_id} 不存在")
    project_ids = list(raw_asset.get("project_ids") or [])
    if raw_asset.get("project_id") and raw_asset["project_id"] not in project_ids:
        project_ids.append(raw_asset["project_id"])
    for pid in project_ids:
        try:
            require_project_write_context(pid, context)
        except CleanroomException as exc:
            if exc.status_code == 404:
                raise CleanroomException(404, "ASSET_NOT_FOUND", f"素材 {asset_id} 不存在") from exc
            raise
    source_id = str(raw_asset.get("storage_root_id") or raw_asset.get("root_id") or "")
    source_policy = default_storage_settings_service.get_snapshot().local_library_read_only
    if source_id and source_policy.get(source_id, False):
        raise CleanroomException(403, "SOURCE_READ_ONLY", "素材来源为只读，不能移入回收站")
    request_payload = _payload(payload)
    recycler_mode = str(request_payload.get("recycler_mode") or x_gw_recycler_mode or "managed")
    if recycler_mode not in {"source", "managed"}:
        raise CleanroomException(400, "INVALID_REQUEST", "回收目录模式不合法")
    result = repo.delete_asset(asset_id, _version(request_payload, required=True), context)
    from gw.asset_registry import lifecycle
    try:
        recycled_revision: list[int] = []
        operation = lifecycle.recycle_asset(
            asset_id,
            result,
            context,
            recycler_mode=recycler_mode,
            on_revision=recycled_revision.append,
        )
        if operation is not None:
            result = {
                **result,
                "operation": operation,
                **({"revision": recycled_revision[-1]} if recycled_revision else {}),
            }
    except Exception:
        from gw.asset_library.service import default_asset_library_service
        stashed = dict((repo.state().read().get("recycle_bin", {}).get(result.get("recycle_entry_id"), {}) or {}).get("payload") or {}).get("library_item")
        if stashed is not None:
            default_asset_library_service.insert_item_snapshot(stashed)
        def undo(raw_state):
            entry = raw_state["recycle_bin"].pop(result.get("recycle_entry_id"), None)
            if entry is not None:
                raw_state["assets"][asset_id] = entry.get("payload") or {}
                repo._bump(raw_state)
        repo.state().mutate(undo)
        raise
    return _asset_closure_projection(
        result,
        asset_id=asset_id,
        version_id=raw_asset.get("version_id"),
        operation="recycle",
        closure_status="recovery_required",
        next_action="restore_reference",
    )

