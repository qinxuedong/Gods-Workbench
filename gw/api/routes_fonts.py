# -*- coding: utf-8 -*-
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

"""QIN-707：本地字库只读 API（字体家族目录与家族详情）。

安全口径：
- 路由级 ``Depends(asset_request_scope)`` 继承既有主体隔离；
- 未认证一律 401；家族不存在返回 404 ``FONT_FAMILY_NOT_FOUND``；
- 只读，不写盘、不联网、不改资产索引。
"""

from __future__ import annotations

from typing import Optional

from fastapi import APIRouter, Depends, Header, status

from gw.core.asset_visibility import asset_request_scope
from gw.core.auth import require_authenticated
from gw.core.errors import CleanroomException
from gw.fonts import service as fonts_service

router = APIRouter(
    prefix="/api/fonts",
    tags=["fonts"],
    dependencies=[Depends(asset_request_scope)],
)


def _read_auth(authorization: Optional[str], x_user_role: str):
    return require_authenticated(authorization, x_user_role)


@router.get("/library", summary="读取本地字体家族目录", status_code=status.HTTP_200_OK)
def get_font_library(
    authorization: Optional[str] = Header(None),
    x_user_role: str = Header("editor", alias="X-User-Role"),
):
    _read_auth(authorization, x_user_role)
    return fonts_service.build_library()


@router.get("/families/{family_id}", summary="读取单个字体家族详情", status_code=status.HTTP_200_OK)
def get_font_family(
    family_id: str,
    authorization: Optional[str] = Header(None),
    x_user_role: str = Header("editor", alias="X-User-Role"),
):
    _read_auth(authorization, x_user_role)
    family = fonts_service.get_family(family_id)
    if family is None:
        raise CleanroomException(404, "FONT_FAMILY_NOT_FOUND", "字体家族不存在")
    return {"family": family, "data_status": "ok"}
