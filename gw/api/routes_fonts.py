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

"""字体库独立 API 路由（/api/fonts）。

承接本地字库、托管安装字库、在线字库目录、预览缓存与下载设置接口，
业务逻辑全部归属 ``gw/fonts/``。
"""

from __future__ import annotations

import re
from pathlib import Path
from typing import Any

from fastapi import APIRouter, Depends, Header, Query, Request, status
from fastapi.responses import FileResponse

from gw.core.asset_visibility import asset_request_scope
from gw.core.auth import require_authenticated
from gw.core.errors import CleanroomException
from gw.fonts import cache as font_cache
from gw.fonts import catalog as font_catalog
from gw.fonts import downloader as font_downloader
from gw.fonts import install as font_install
from gw.fonts import service as fonts_service

_FONT_MEDIA_TYPES = {
    ".ttf": "font/ttf",
    ".otf": "font/otf",
    ".woff": "font/woff",
    ".woff2": "font/woff2",
    ".ttc": "font/collection",
    ".otc": "font/collection",
}

router = APIRouter(
    prefix="/api/fonts",
    tags=["fonts"],
    dependencies=[Depends(asset_request_scope)],
)


async def _json_body(request: Request) -> dict[str, Any]:
    """宽容读取 JSON 请求体；空体或非对象等价于空字典。"""
    try:
        payload = await request.json()
    except Exception:
        return {}
    return payload if isinstance(payload, dict) else {}


def _font_media_type(path: Path) -> str:
    """按字体扩展名返回标准字体 MIME 类型，供浏览器 FontFace 同源加载。"""
    return _FONT_MEDIA_TYPES.get(path.suffix.lower(), "application/octet-stream")


@router.get(
    "/library", summary="读取本地字体家族目录", status_code=status.HTTP_200_OK
)
def get_font_library(
    authorization: str | None = Header(None),
    x_user_role: str = Header("editor", alias="X-User-Role"),
):
    """本地字库家族目录（只读、需认证；未认证 401）。"""
    require_authenticated(authorization, x_user_role)
    return fonts_service.build_library()


@router.get(
    "/families/{family_id}",
    summary="读取单个字体家族详情",
    status_code=status.HTTP_200_OK,
)
def get_font_family(
    family_id: str,
    authorization: str | None = Header(None),
    x_user_role: str = Header("editor", alias="X-User-Role"),
):
    """三源同构详情：本地 → 已安装托管 → 在线索引；均不存在 404。"""
    require_authenticated(authorization, x_user_role)
    family = font_catalog.get_family_detail(family_id)
    if family is None:
        raise CleanroomException(404, "FONT_FAMILY_NOT_FOUND", "字体家族不存在")
    return {"family": family, "data_status": "ok"}


@router.get(
    "/catalog", summary="读取合并后的在线字库目录", status_code=status.HTTP_200_OK
)
def get_font_catalog(
    source: str = Query(""),
    q: str = Query(""),
    category: str = Query(""),
    language: str = Query(""),
    script: str = Query(""),
    show: str = Query("all"),
    offset: int = Query(0, ge=0),
    limit: int = Query(60, ge=1, le=120),
    authorization: str | None = Header(None),
    x_user_role: str = Header("editor", alias="X-User-Role"),
):
    """三源去重合并 + 稀疏分页；``total``/``facets`` 为单一真源。"""
    require_authenticated(authorization, x_user_role)
    return font_catalog.build_catalog(
        source=source,
        category=category,
        language=language,
        script=script,
        query=q,
        show=show,
        offset=offset,
        limit=limit,
    )


@router.post("/preview", summary="确保单个字面预览缓存", status_code=status.HTTP_200_OK)
async def post_font_preview(
    request: Request,
    authorization: str | None = Header(None),
    x_user_role: str = Header("editor", alias="X-User-Role"),
):
    """按需拉取最小字面并做 size/sha256 校验后落预览缓存。"""
    require_authenticated(authorization, x_user_role)
    body = await _json_body(request)
    family_id = str(body.get("family_id") or "")
    face_key = str(body.get("face_key") or "")
    return font_catalog.ensure_preview(family_id, face_key)


@router.get("/cache/{name}", summary="读取字体预览缓存", status_code=status.HTTP_200_OK)
def get_font_cache(
    name: str,
    authorization: str | None = Header(None),
    x_user_role: str = Header("editor", alias="X-User-Role"),
):
    """内容寻址缓存字节，强缓存；不存在 404 FONT_CACHE_MISS。"""
    require_authenticated(authorization, x_user_role)
    if not re.fullmatch(r"[0-9a-f]{64}\.[a-z0-9]{1,8}", name):
        raise CleanroomException(404, "FONT_CACHE_MISS", "预览缓存不存在")
    path = font_cache.preview_dir() / name
    if not path.is_file():
        raise CleanroomException(404, "FONT_CACHE_MISS", "预览缓存不存在")
    return FileResponse(
        path,
        media_type=_font_media_type(path),
        headers={"Cache-Control": "public, max-age=31536000, immutable"},
    )


@router.post("/install", summary="安装字体家族到托管目录", status_code=status.HTTP_200_OK)
async def post_font_install(
    request: Request,
    authorization: str | None = Header(None),
    x_user_role: str = Header("editor", alias="X-User-Role"),
):
    """逐面下载/复制 + 校验后原子落盘；同 sha256 幂等。"""
    require_authenticated(authorization, x_user_role)
    body = await _json_body(request)
    family_id = str(body.get("family_id") or "")
    face_keys = body.get("face_keys")
    selected = [str(item) for item in face_keys] if isinstance(face_keys, list) else []
    system = bool(body.get("system"))
    return font_catalog.install_family(family_id, selected, system=system)


@router.get("/installed", summary="读取已安装托管字体", status_code=status.HTTP_200_OK)
def get_font_installed(
    authorization: str | None = Header(None),
    x_user_role: str = Header("editor", alias="X-User-Role"),
):
    require_authenticated(authorization, x_user_role)
    return font_install.list_installed()


@router.get(
    "/installed/{entry_id}/file", summary="读取已安装字体字节", status_code=status.HTTP_200_OK
)
def get_font_installed_file(
    entry_id: str,
    authorization: str | None = Header(None),
    x_user_role: str = Header("editor", alias="X-User-Role"),
):
    require_authenticated(authorization, x_user_role)
    path = font_install.file_for_entry(entry_id)
    return FileResponse(path, media_type=_font_media_type(path))


@router.patch(
    "/installed/{entry_id}", summary="切换系统字体副本", status_code=status.HTTP_200_OK
)
async def patch_font_installed(
    entry_id: str,
    request: Request,
    authorization: str | None = Header(None),
    x_user_role: str = Header("editor", alias="X-User-Role"),
):
    require_authenticated(authorization, x_user_role)
    body = await _json_body(request)
    if not isinstance(body.get("system"), bool):
        raise CleanroomException(400, "INVALID_REQUEST", "必须提供布尔 system")
    return font_install.set_system(entry_id, bool(body.get("system")))


@router.delete(
    "/installed/{entry_id}", summary="卸载托管字体", status_code=status.HTTP_200_OK
)
def delete_font_installed(
    entry_id: str,
    authorization: str | None = Header(None),
    x_user_role: str = Header("editor", alias="X-User-Role"),
):
    require_authenticated(authorization, x_user_role)
    return font_install.uninstall(entry_id)


@router.get("/settings", summary="读取字体下载设置", status_code=status.HTTP_200_OK)
def get_font_settings(
    authorization: str | None = Header(None),
    x_user_role: str = Header("editor", alias="X-User-Role"),
):
    require_authenticated(authorization, x_user_role)
    return {"data_status": "ok", "settings": font_downloader.get_settings()}


@router.put("/settings", summary="更新字体下载设置", status_code=status.HTTP_200_OK)
async def put_font_settings(
    request: Request,
    authorization: str | None = Header(None),
    x_user_role: str = Header("editor", alias="X-User-Role"),
):
    require_authenticated(authorization, x_user_role)
    body = await _json_body(request)
    settings = font_downloader.update_settings(body)
    return {"data_status": "ok", "settings": settings}


__all__ = ["router"]
