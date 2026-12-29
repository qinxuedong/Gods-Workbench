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

"""提示词库与条目 API 路由实现（真实持久化）。

统一承载库/分类目录（``PromptLibraryService`` -> ``prompt_library_tree``）
与提示词条目 CRUD（``gw.prompt_library.items_repository`` -> ``prompt_library``）：

- ``GET    /api/prompt-libraries``                         读取提示词库树
- ``POST   /api/prompt-libraries``                         创建提示词库
- ``GET    /api/prompt-libraries/items``                   读取提示词条目集合
- ``POST   /api/prompt-libraries/items``                   创建提示词条目
- ``POST   /api/prompt-libraries/items/delete``            批量删除提示词条目
- ``PATCH  /api/prompt-libraries/items/{item_id}``         更新提示词条目
- ``DELETE /api/prompt-libraries/items/{item_id}``         删除提示词条目
- ``POST   /api/prompt-libraries/categories``              创建分类
- ``PATCH  /api/prompt-libraries/categories/{category_id}`` 重命名分类
- ``DELETE /api/prompt-libraries/categories/{category_id}`` 删除分类
- ``PATCH  /api/prompt-libraries/{library_id}``            重命名提示词库
- ``DELETE /api/prompt-libraries/{library_id}``            删除提示词库

认证：读端点需认证；写端点需 ``require_edit_access``（只读角色 403）。
所有目录写端点都要求正整数 ``expected_version``；删除端点经查询串传入。
静态段与子段路由均注册在 ``/{library_id}`` 之前，防止路径参数抢占。
"""

from typing import Any, TypeVar

from fastapi import APIRouter, Header, Query, Request, status
from pydantic import BaseModel, ValidationError

from gw.core.auth import require_authenticated, require_edit_access
from gw.core.errors import CleanroomException
from gw.prompt_library import items_repository as items_repo
from gw.prompt_library.models import (
    PromptCategoryCreateRequest,
    PromptCategoryCreateResponse,
    PromptCategoryRenameRequest,
    PromptCategoryRenameResponse,
    PromptLibraryCreateRequest,
    PromptLibraryCreateResponse,
    PromptLibraryDeleteResponse,
    PromptLibraryRenameRequest,
    PromptLibraryRenameResponse,
    PromptLibraryResponse,
)
from gw.prompt_library.service import default_prompt_library_service

router = APIRouter(prefix="/api/prompt-libraries", tags=["prompt-library"])
RequestModel = TypeVar("RequestModel", bound=BaseModel)


async def _validated_write_payload(request: Request, model: type[RequestModel]) -> RequestModel:
    """以 400 返回缺失版本，再验证提示词树写请求模型。"""
    try:
        payload = await request.json()
    except Exception:
        payload = {}
    if not isinstance(payload, dict):
        payload = {}
    expected = payload.get("expected_version")
    if type(expected) is not int or expected < 1:
        raise CleanroomException(400, "INVALID_REQUEST", "expected_version 必须为正整数")
    try:
        return model.model_validate(payload)
    except ValidationError as exc:
        raise CleanroomException(400, "INVALID_REQUEST", "提示词库请求字段无效") from exc


def _request_body_schema(model: type[BaseModel]) -> dict:
    """保留由 Request 手动验证时的 JSON 请求体模型文档。"""
    return {
        "requestBody": {
            "required": True,
            "content": {"application/json": {"schema": model.model_json_schema()}},
        }
    }


async def _json_body(request: Request) -> dict[str, Any]:
    """宽容读取 JSON 请求体；空体或非对象等价于空字典。"""
    try:
        payload = await request.json()
    except Exception:
        return {}
    return payload if isinstance(payload, dict) else {}


@router.get(
    "",
    response_model=PromptLibraryResponse,
    summary="读取提示词库树",
    status_code=status.HTTP_200_OK,
)
def get_prompt_libraries(
    authorization: str | None = Header(None),
    x_user_role: str = Header("editor", alias="X-User-Role", description="用户角色权限"),
):
    """返回当前身份可见的提示词库树；空目录返回空数组，不伪造提示词内容。"""
    require_authenticated(authorization, x_user_role)
    return PromptLibraryResponse(library=default_prompt_library_service.get_snapshot())


@router.post(
    "",
    response_model=PromptLibraryCreateResponse,
    summary="创建提示词库",
    status_code=status.HTTP_201_CREATED,
    openapi_extra=_request_body_schema(PromptLibraryCreateRequest),
)
async def create_prompt_library(
    request: Request,
    authorization: str | None = Header(None),
    x_user_role: str = Header("editor", alias="X-User-Role", description="用户角色权限"),
):
    """创建提示词库；要求写权限，重名或目录版本冲突失败关闭。"""
    require_edit_access(authorization, x_user_role)
    payload = await _validated_write_payload(request, PromptLibraryCreateRequest)
    library, snapshot = default_prompt_library_service.create_library(payload)
    return PromptLibraryCreateResponse(prompt_library=library, library=snapshot)


@router.get("/items", status_code=status.HTTP_200_OK)
def list_items(
    library_id: str | None = None,
    authorization: str | None = Header(None),
    x_user_role: str = Header("editor", alias="X-User-Role"),
):
    """读取提示词条目集合；空集合返回 items: []，不伪造任何文本。"""
    require_authenticated(authorization, x_user_role)
    return items_repo.list_items(library_id)


@router.post("/items", status_code=status.HTTP_201_CREATED)
async def create_item(
    request: Request,
    authorization: str | None = Header(None),
    x_user_role: str = Header("editor", alias="X-User-Role"),
):
    """创建条目；稳定 ID ``pitem_NNNN``（复用既有前缀），写后可 GET 读回。"""
    require_edit_access(authorization, x_user_role)
    return items_repo.create_item(await _json_body(request))


@router.post("/items/delete", status_code=status.HTTP_200_OK)
async def bulk_delete_items(
    request: Request,
    authorization: str | None = Header(None),
    x_user_role: str = Header("editor", alias="X-User-Role"),
):
    """批量删除条目；只删除真实存在的 ID，禁止静默伪造成删除成功。"""
    require_edit_access(authorization, x_user_role)
    payload = await _json_body(request)
    ids: list[str] = payload.get("ids") or []
    if not isinstance(ids, list):
        ids = []
    return items_repo.bulk_delete(ids, payload.get("expected_version"))


@router.patch("/items/{item_id}", status_code=status.HTTP_200_OK)
async def update_item(
    item_id: str,
    request: Request,
    authorization: str | None = Header(None),
    x_user_role: str = Header("editor", alias="X-User-Role"),
):
    """更新条目；不存在 404，条目级 CAS 冲突 409。"""
    require_edit_access(authorization, x_user_role)
    return items_repo.update_item(item_id, await _json_body(request))


@router.delete("/items/{item_id}", status_code=status.HTTP_200_OK)
def delete_item(
    item_id: str,
    expected_version: int | None = Query(None, ge=1),
    authorization: str | None = Header(None),
    x_user_role: str = Header("editor", alias="X-User-Role"),
):
    """删除条目；删除后 GET 不再返回该条目。"""
    require_edit_access(authorization, x_user_role)
    return items_repo.delete_item(item_id, expected_version)


@router.post(
    "/categories",
    response_model=PromptCategoryCreateResponse,
    summary="创建提示词分类",
    status_code=status.HTTP_201_CREATED,
    openapi_extra=_request_body_schema(PromptCategoryCreateRequest),
)
async def create_prompt_library_category(
    request: Request,
    authorization: str | None = Header(None),
    x_user_role: str = Header("editor", alias="X-User-Role", description="用户角色权限"),
):
    """在指定提示词库下创建分类；要求写权限，父库不存在或版本冲突失败关闭。"""
    require_edit_access(authorization, x_user_role)
    payload = await _validated_write_payload(request, PromptCategoryCreateRequest)
    category, snapshot = default_prompt_library_service.create_category(payload)
    return PromptCategoryCreateResponse(category=category, library=snapshot)


@router.patch(
    "/categories/{category_id}",
    response_model=PromptCategoryRenameResponse,
    summary="重命名提示词分类",
    status_code=status.HTTP_200_OK,
    openapi_extra=_request_body_schema(PromptCategoryRenameRequest),
)
async def rename_prompt_library_category(
    category_id: str,
    request: Request,
    authorization: str | None = Header(None),
    x_user_role: str = Header("editor", alias="X-User-Role", description="用户角色权限"),
):
    """重命名分类；要求写权限，目标不存在、同库重名或 CAS 冲突失败关闭。"""
    require_edit_access(authorization, x_user_role)
    payload = await _validated_write_payload(request, PromptCategoryRenameRequest)
    category, snapshot = default_prompt_library_service.rename_category(category_id, payload)
    return PromptCategoryRenameResponse(category=category, library=snapshot)


@router.delete(
    "/categories/{category_id}",
    response_model=PromptLibraryDeleteResponse,
    summary="删除提示词分类",
    status_code=status.HTTP_200_OK,
)
def delete_prompt_library_category(
    category_id: str,
    expected_version: int | None = Query(None, ge=1, description="必填正整数；缺失返回 400，过期返回 409"),
    authorization: str | None = Header(None),
    x_user_role: str = Header("editor", alias="X-User-Role", description="用户角色权限"),
):
    """删除分类；要求写权限，目标不存在或 CAS 冲突失败关闭。"""
    require_edit_access(authorization, x_user_role)
    snapshot = default_prompt_library_service.delete_category(category_id, expected_version)
    return PromptLibraryDeleteResponse(library=snapshot)


@router.patch(
    "/{library_id}",
    response_model=PromptLibraryRenameResponse,
    summary="重命名提示词库",
    status_code=status.HTTP_200_OK,
    openapi_extra=_request_body_schema(PromptLibraryRenameRequest),
)
async def rename_prompt_library(
    library_id: str,
    request: Request,
    authorization: str | None = Header(None),
    x_user_role: str = Header("editor", alias="X-User-Role", description="用户角色权限"),
):
    """重命名提示词库；要求写权限，目标不存在、重名或 CAS 冲突失败关闭。"""
    require_edit_access(authorization, x_user_role)
    payload = await _validated_write_payload(request, PromptLibraryRenameRequest)
    library, snapshot = default_prompt_library_service.rename_library(library_id, payload)
    return PromptLibraryRenameResponse(prompt_library=library, library=snapshot)


@router.delete(
    "/{library_id}",
    response_model=PromptLibraryDeleteResponse,
    summary="删除提示词库",
    status_code=status.HTTP_200_OK,
)
def delete_prompt_library(
    library_id: str,
    expected_version: int | None = Query(None, ge=1, description="必填正整数；缺失返回 400，过期返回 409"),
    authorization: str | None = Header(None),
    x_user_role: str = Header("editor", alias="X-User-Role", description="用户角色权限"),
):
    """删除提示词库；要求写权限，非空库返回 409 LIBRARY_NOT_EMPTY，禁止静默级联删除。"""
    require_edit_access(authorization, x_user_role)
    snapshot = default_prompt_library_service.delete_library(library_id, expected_version)
    return PromptLibraryDeleteResponse(library=snapshot)
