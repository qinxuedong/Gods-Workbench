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

"""素材注册表图片版本、衍生素材、LUT 渲染与文件操作路由。"""

from __future__ import annotations

from pathlib import Path
from typing import Any

from fastapi import APIRouter, Body, Header, Query, status

from gw.asset_registry import media_probe
from gw.asset_registry import repository as repo
from gw.asset_registry.router.common import (
    _edit_auth,
    _header_safe,
    _media_file_response,
    _media_type,
    _payload,
    _read_auth,
    _require_asset_project_read_access,
    _version,
    get_cross_domain_hook,
)
from gw.core.errors import CleanroomException
from gw.projects_hub.service import (
    require_project_write_context,
)

router = APIRouter()


@router.get("/assets/{asset_id}/image-versions", summary="读取素材图片版本", status_code=status.HTTP_200_OK)
def list_image_versions(
    asset_id: str,
    limit: int = Query(500, ge=1, le=500),
    authorization: str | None = Header(None),
    x_user_role: str = Header("editor", alias="X-User-Role"),
):
    _read_auth(authorization, x_user_role)
    return repo.list_image_versions(asset_id)


@router.get("/assets/{asset_id}/image-versions/{version_id}/media", summary="读取图片版本媒体", status_code=status.HTTP_200_OK)
def get_image_version_media(
    asset_id: str,
    version_id: str,
    project_id: str | None = Query(None),
    range_header: str | None = Header(None, alias="Range"),
    authorization: str | None = Header(None),
    x_user_role: str = Header("editor", alias="X-User-Role"),
):
    context = _read_auth(authorization, x_user_role)
    _require_asset_project_read_access(asset_id, context, project_id)
    path = repo.media_file(asset_id, version_id)
    if path is None:
        record = repo.get_asset(asset_id)
        if record.get("metadata", {}).get("workflow_owner"):
            resolved = get_cross_domain_hook("resolve_workflow_asset_file")(context, asset_id)
            if resolved:
                private_path, asset = resolved
                return _media_file_response(
                    private_path, asset["content_type"], range_header
                )
        repo._unavailable(
            "/api/asset-registry/assets/{asset_id}/image-versions/{version_id}/media",
            "MEDIA_NOT_AVAILABLE", "该版本没有可读取的媒体文件")
    return _media_file_response(
        path,
        _media_type(path),
        range_header,
        {"X-Media-Display": _header_safe(repo.storage.relative_display(path))},
    )


@router.post("/assets/{asset_id}/file-operations/rename", summary="物理重命名单文件",
             status_code=status.HTTP_200_OK)
def rename_asset_file(
    asset_id: str,
    payload: dict[str, Any] | None = Body(None),
    authorization: str | None = Header(None),
    x_user_role: str = Header("editor", alias="X-User-Role"),
):
    context = _edit_auth(authorization, x_user_role)
    raw_asset = repo.get_asset(asset_id)
    project_ids = [
        pid
        for pid in dict.fromkeys(
            [
                str(raw_asset.get("project_id") or "").strip(),
                *(str(p or "").strip() for p in (raw_asset.get("project_ids") or [])),
            ]
        )
        if pid
    ]
    for pid in project_ids:
        require_project_write_context(pid, context)
    from gw.asset_registry import lifecycle
    return lifecycle.rename_file(asset_id, _payload(payload), context)


@router.get("/file-operations/{op_id}", summary="读取单文件操作日志", status_code=status.HTTP_200_OK)
def get_asset_file_operation(
    op_id: str,
    authorization: str | None = Header(None),
    x_user_role: str = Header("editor", alias="X-User-Role"),
):
    _read_auth(authorization, x_user_role)
    from gw.asset_registry import lifecycle
    return {"operation": lifecycle.get_operation(op_id), "data_status": "ok"}


@router.post("/assets/{asset_id}/image-versions", summary="创建图片版本", status_code=status.HTTP_200_OK)
def create_image_version(
    asset_id: str,
    payload: dict[str, Any] | None = Body(None),
    authorization: str | None = Header(None),
    x_user_role: str = Header("editor", alias="X-User-Role"),
):
    _edit_auth(authorization, x_user_role)
    body = _payload(payload)
    return repo.create_image_version(
        asset_id, str(body.get("source_path") or ""), _version(body),
        edit=body.get("edit") if isinstance(body.get("edit"), dict) else None,
        canvas_id=str(body.get("canvas_id") or "") or None,
        root_id=str(body.get("root_id") or "") or None,
    )


@router.post("/assets/{asset_id}/derived-assets", summary="登记本地派生物", status_code=status.HTTP_200_OK)
def register_derived_asset(
    asset_id: str,
    payload: dict[str, Any] | None = Body(None),
    authorization: str | None = Header(None),
    x_user_role: str = Header("editor", alias="X-User-Role"),
):
    _edit_auth(authorization, x_user_role)
    body = _payload(payload)
    return repo.register_derived_asset(
        asset_id,
        str(body.get("name") or ""),
        str(body.get("path") or ""),
    )


def _lut_render_http_status(code: str) -> int:
    """渲染错误码到 HTTP 状态：损坏的 Cube 是输入错误，能力缺失才是 503。"""
    if code == "LUT_SOURCE_TOO_LARGE":
        return 413
    if code in {"LUT_CUBE_INVALID", "LUT_CUBE_TOO_LARGE"}:
        return 422
    if code in {"PIL_NOT_AVAILABLE", "FFMPEG_NOT_AVAILABLE", "LUT_RENDER_FAILED"}:
        return 503
    return 400


def _render_lut_asset(
    kind: str, source_path: Path, lut_path: Path, strength: float, target: Path
) -> dict[str, Any]:
    """LUT 渲染桥：把 media 层的稳定错误码翻成统一错误包。

    放在 API 层是刻意的：``gw.media`` 已依赖 ``gw.asset_registry``，若在
    repository 里反向 import 会形成领域环（结构守卫会直接判红）。
    """
    lut_render = get_cross_domain_hook("lut_render_module")()
    try:
        table = lut_render.load_cube_bytes(lut_path.read_bytes())
        if kind == "image":
            info = lut_render.render_image_to_png(source_path, table, strength, target)
        else:
            info = lut_render.render_video_to_mp4(source_path, lut_path, strength, target)
    except lut_render.LutRenderError as exc:
        raise CleanroomException(
            _lut_render_http_status(exc.code), exc.code, str(exc)
        ) from exc
    return {
        **info,
        "lut": {
            "title": table.get("title") or "",
            "dimension": table["dimension"],
            "size": table["size"],
        },
    }


@router.post("/assets/{asset_id}/lut-renders", summary="保存套用 LUT 后的资产版本", status_code=status.HTTP_200_OK)
def create_lut_render_asset(
    asset_id: str,
    payload: dict[str, Any] | None = Body(None),
    authorization: str | None = Header(None),
    x_user_role: str = Header("editor", alias="X-User-Role"),
):
    """把当前素材按指定 LUT 与强度渲染为新资产，原素材保持不变。"""
    _edit_auth(authorization, x_user_role)
    body = _payload(payload)
    strength = body.get("strength", 1.0)
    return repo.create_lut_render(
        asset_id,
        str(body.get("lut_asset_id") or ""),
        1.0 if strength is None else strength,
        _version(body),
        render=_render_lut_asset,
    )


@router.patch("/assets/{asset_id}/image-versions/{version_id}", summary="更新图片版本", status_code=status.HTTP_200_OK)
def update_image_version(
    asset_id: str,
    version_id: str,
    payload: dict[str, Any] | None = Body(None),
    authorization: str | None = Header(None),
    x_user_role: str = Header("editor", alias="X-User-Role"),
):
    _edit_auth(authorization, x_user_role)
    body = _payload(payload)
    hidden = body.get("hidden")
    return repo.update_image_version(asset_id, version_id, body.get("label"),
                                     _version(body), None if hidden is None else bool(hidden))


@router.delete("/assets/{asset_id}/image-versions/{version_id}", summary="删除图片版本", status_code=status.HTTP_200_OK)
def delete_image_version(
    asset_id: str,
    version_id: str,
    authorization: str | None = Header(None),
    x_user_role: str = Header("editor", alias="X-User-Role"),
):
    _edit_auth(authorization, x_user_role)
    return repo.delete_image_version(asset_id, version_id)


@router.post("/assets/{asset_id}/open-local", summary="本机打开前路径准入校验", status_code=status.HTTP_200_OK)
def open_asset_local(
    asset_id: str,
    authorization: str | None = Header(None),
    x_user_role: str = Header("editor", alias="X-User-Role"),
):
    """只做路径准入校验，不启动任何外部程序（不调用 explorer/start/subprocess）。"""
    _edit_auth(authorization, x_user_role)
    return repo.open_local(asset_id)


@router.delete("/assets/{asset_id}/relations/{related_asset_id}", summary="删除素材关系", status_code=status.HTTP_200_OK)
def delete_asset_relation(
    asset_id: str,
    related_asset_id: str,
    authorization: str | None = Header(None),
    x_user_role: str = Header("editor", alias="X-User-Role"),
):
    _edit_auth(authorization, x_user_role)
    return repo.delete_relation(asset_id, related_asset_id)


@router.delete("/assets/{asset_id}/tags/{tag_id}", summary="删除素材标签", status_code=status.HTTP_200_OK)
def delete_asset_tag(
    asset_id: str,
    tag_id: str,
    authorization: str | None = Header(None),
    x_user_role: str = Header("editor", alias="X-User-Role"),
):
    _edit_auth(authorization, x_user_role)
    result = repo.delete_tag(asset_id, tag_id)
    asset = repo.get_asset(asset_id)
    return {**result, "asset": asset, "assets": [asset]}


@router.post("/assets/{asset_id}/video/clip", summary="真实剪辑视频片段", status_code=status.HTTP_200_OK)
def create_video_clip(
    asset_id: str,
    payload: dict[str, Any] | None = Body(None),
    authorization: str | None = Header(None),
    x_user_role: str = Header("editor", alias="X-User-Role"),
):
    _edit_auth(authorization, x_user_role)
    body = _payload(payload)
    start = body.get("start_seconds", body.get("start", 0)) or 0
    end = body.get("end_seconds", body.get("end"))
    if end is None:
        raise CleanroomException(400, "INVALID_REQUEST", "缺少 end_seconds")
    return media_probe.clip(asset_id, float(start), float(end), _version(body))

