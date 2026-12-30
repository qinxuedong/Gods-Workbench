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

"""素材库与本地素材 API 路由实现。

真实数据源：`gw.asset_library.service`（单实例 JSON 落盘素材库树）
与 `gw.asset_library.repository`（本机文件、内容版本、分类、本地索引）。

安全口径：
- 认证必须先于参数校验，未认证一律 401，不泄漏参数细节；
- 本机文件访问仅限 `GW_ALLOWED_ROOTS`，未配置即 403 失败关闭，且不回显原始路径；
- 依赖缺失（未配置根目录、无真实文件）保持失败关闭，不伪造数据。
"""

from __future__ import annotations

from typing import Any

from fastapi import APIRouter, Depends, Header, Request, Response, status

from gw.asset_library import repository as repo
from gw.asset_library.models import (
    AssetLibraryCreateRequest,
    AssetLibraryResponse,
    CategoryCreateRequest,
    CategoryCreateResponse,
    LibraryCreateResponse,
)
from gw.asset_library.route_helpers import (
    content_asset_id as _content_asset_id,
)
from gw.asset_library.route_helpers import (
    extract_string_ids as _ids,
)
from gw.asset_library.route_helpers import (
    optional_expected_versions as _expected_versions,
)
from gw.asset_library.route_helpers import (
    optional_positive_int as _optional_int,
)
from gw.asset_library.route_helpers import (
    read_json_body as _body,
)
from gw.asset_library.route_helpers import (
    required_payload_version as _required_payload_version,
)
from gw.asset_library.route_helpers import (
    required_query_param as _required,
)
from gw.asset_library.route_helpers import (
    required_query_version as _required_query_version,
)
from gw.asset_library.service import default_asset_library_service
from gw.core.asset_visibility import asset_request_scope
from gw.core.auth import (
    require_authenticated as _read,
)
from gw.core.auth import (
    require_edit_access as _write,
)
from gw.core.errors import CleanroomException

router = APIRouter(tags=["asset-library"], dependencies=[Depends(asset_request_scope)])


def _content_asset(asset_id: str) -> tuple[dict[str, Any], Any]:
    """先按当前主体校验素材登记，再从服务端解析受允许根保护的原文件。"""
    from gw.asset_registry import repository as asset_registry_repo

    record = asset_registry_repo.get_asset_for_content(asset_id)
    return record, asset_registry_repo


def _content_path(asset_id: str) -> tuple[dict[str, Any], Any, Any]:
    from gw.asset_registry import repository as asset_registry_repo

    record, safe_path = asset_registry_repo.resolve_content_file(asset_id)
    return record, asset_registry_repo, safe_path


def _registry_linked_item(snapshot: dict[str, Any] | None) -> bool:
    """同进同出：桥接登记条目 = 带 workflow_owner 且注册表存在同名可见资产。

    注册表是资产存在性的唯一真源（见 gw.asset_registry.repository.delete_asset docstring）；
    本判断放在 API 层，避免 asset_library 与 asset_registry 两个领域包互相静态依赖。
    """
    if not (isinstance(snapshot, dict) and snapshot.get("workflow_owner")):
        return False
    from gw.asset_registry import repository as asset_repo
    from gw.core.asset_visibility import asset_visible

    record = asset_repo.state().read().get("assets", {}).get(str(snapshot.get("asset_id") or ""))
    return record is not None and asset_visible(record)


def _delete_item_via_registry(asset_id: str, context=None) -> dict[str, Any]:
    """把桥接条目的删除统一交给注册表：素材库条目随注册表删除移入回收站并可恢复。"""
    from gw.asset_registry import repository as asset_repo

    revision = int(asset_repo.state().read().get("revision", 1))
    result = asset_repo.delete_asset(str(asset_id), revision, context)
    return {
        "asset_id": str(asset_id),
        "deleted": True,
        "deleted_via": "asset_registry",
        "recycle_entry_id": result["recycle_entry_id"],
    }


@router.get("/api/asset-library", response_model=AssetLibraryResponse, summary="读取素材库树", status_code=status.HTTP_200_OK)
def get_asset_library(
    authorization: str | None = Header(None),
    x_user_role: str = Header("editor", alias="X-User-Role", description="用户角色权限"),
):
    """返回当前身份可见的素材库树；空库返回空数组，不伪造素材。"""
    _read(authorization, x_user_role)
    return AssetLibraryResponse(library=default_asset_library_service.get_snapshot())


@router.post("/api/asset-library/libraries", response_model=LibraryCreateResponse, summary="创建素材库", status_code=status.HTTP_201_CREATED)
def create_asset_library(
    payload: AssetLibraryCreateRequest,
    authorization: str | None = Header(None),
    x_user_role: str = Header("editor", alias="X-User-Role", description="用户角色权限"),
):
    """创建素材库；要求写权限，重名或目录版本冲突失败关闭。"""
    _write(authorization, x_user_role)
    library, snapshot = default_asset_library_service.create_library(payload)
    return LibraryCreateResponse(library=library, asset_library=snapshot)


@router.post("/api/asset-library/categories", response_model=CategoryCreateResponse, summary="创建素材库分类", status_code=status.HTTP_201_CREATED)
def create_asset_library_category(
    payload: CategoryCreateRequest,
    authorization: str | None = Header(None),
    x_user_role: str = Header("editor", alias="X-User-Role", description="用户角色权限"),
):
    """在指定素材库下创建分类；要求写权限，父库不存在或版本冲突失败关闭。"""
    _write(authorization, x_user_role)
    category, library = default_asset_library_service.create_category(payload)
    return CategoryCreateResponse(category=category, library=library)


# ---------------------------------------------------------------------------
# 分类提示词与后台任务
# ---------------------------------------------------------------------------

@router.get("/api/asset-classification-prompt", status_code=status.HTTP_200_OK)
def get_asset_classification_prompt(
    authorization: str | None = Header(None),
    x_user_role: str = Header("editor", alias="X-User-Role"),
):
    """读取落盘的真实分类提示词。"""
    _read(authorization, x_user_role)
    return repo.get_classification_prompt()


@router.patch("/api/asset-classification-prompt", status_code=status.HTTP_200_OK)
async def update_asset_classification_prompt(
    request: Request,
    authorization: str | None = Header(None),
    x_user_role: str = Header("editor", alias="X-User-Role"),
):
    """更新分类提示词并落盘。"""
    _write(authorization, x_user_role)
    payload = await _body(request)
    return repo.set_classification_prompt(str(payload.get("prompt") or ""))


@router.post("/api/asset-classification/background", status_code=status.HTTP_200_OK)
async def start_asset_classification_background(
    request: Request,
    authorization: str | None = Header(None),
    x_user_role: str = Header("editor", alias="X-User-Role"),
):
    """启动真实分类任务，返回真实 job_id 与 poll_hint。"""
    _write(authorization, x_user_role)
    payload = await _body(request)
    ids = _ids(payload)
    result = default_asset_library_service.classify_items(ids)
    return repo.record_classification_job(result.get("results", []), len(ids))


@router.delete("/api/asset-classification/background", status_code=status.HTTP_200_OK)
def stop_asset_classification_background(
    authorization: str | None = Header(None),
    x_user_role: str = Header("editor", alias="X-User-Role"),
):
    """停止当前分类任务并置为 cancelled。"""
    _write(authorization, x_user_role)
    return repo.stop_classification_job()


@router.get("/api/asset-classification/jobs/{job_id}", status_code=status.HTTP_200_OK)
def get_asset_classification_job(
    job_id: str,
    authorization: str | None = Header(None),
    x_user_role: str = Header("editor", alias="X-User-Role"),
):
    """查询真实分类任务状态；不存在返回 404。"""
    _read(authorization, x_user_role)
    return repo.get_classification_job(job_id)


# ---------------------------------------------------------------------------
# 素材内容与版本
# ---------------------------------------------------------------------------

@router.get("/api/asset-content", status_code=status.HTTP_200_OK)
def get_asset_content(
    request: Request,
    authorization: str | None = Header(None),
    x_user_role: str = Header("editor", alias="X-User-Role"),
):
    """按已登记素材 ID 读取原文件正文；不接受客户端路径。"""
    _read(authorization, x_user_role)
    asset_id = _required(request, "asset_id")
    record, _, source_path = _content_path(asset_id)
    limit = _optional_int(request, "limit") or repo.MAX_DOCUMENT_TEXT_BYTES
    result = repo.get_content(asset_id, source_path, limit, verified_path=True)
    if record.get("is_remote"):
        result["read_only"] = True
    return result


@router.patch("/api/asset-content", status_code=status.HTTP_200_OK)
async def update_asset_content(
    request: Request,
    authorization: str | None = Header(None),
    x_user_role: str = Header("editor", alias="X-User-Role"),
):
    """写入真实素材内容并生成新版本。"""
    _write(authorization, x_user_role)
    payload = await _body(request)
    asset_id = _content_asset_id(request, payload)
    if not isinstance(payload.get("content"), str):
        raise CleanroomException(400, "INVALID_REQUEST", "content 必须是文本")
    if not isinstance(payload.get("expected_version"), str):
        raise CleanroomException(400, "INVALID_REQUEST", "缺少必填参数：expected_version")
    record, _, source_path = _content_path(asset_id)
    if record.get("is_remote"):
        raise CleanroomException(403, "DOCUMENT_READ_ONLY", "远程素材只支持预览")
    return repo.set_content(
        asset_id,
        payload["content"],
        source_path,
        payload["expected_version"],
        verified_path=True,
    )


@router.get("/api/asset-content/pdf", status_code=status.HTTP_200_OK)
def get_asset_content_pdf(
    request: Request,
    authorization: str | None = Header(None),
    x_user_role: str = Header("editor", alias="X-User-Role"),
):
    """用纯标准库生成真实合法 PDF 字节流。"""
    _read(authorization, x_user_role)
    asset_id = _required(request, "asset_id")
    _content_asset(asset_id)
    from urllib.parse import quote
    return Response(content=repo.content_pdf(asset_id), media_type="application/pdf",
                    headers={"Content-Disposition": "inline; filename=content.pdf; filename*=UTF-8''" + quote(asset_id, safe="") + ".pdf"})


@router.get("/api/asset-content/versions", status_code=status.HTTP_200_OK)
def get_asset_content_versions(
    request: Request,
    authorization: str | None = Header(None),
    x_user_role: str = Header("editor", alias="X-User-Role"),
):
    """列出真实版本历史（当前版 + 历史版）。"""
    _read(authorization, x_user_role)
    asset_id = _required(request, "asset_id")
    _content_asset(asset_id)
    return repo.list_versions(asset_id)


@router.get("/api/asset-content/versions/{version_id}", status_code=status.HTTP_200_OK)
def get_asset_content_version(
    version_id: str,
    request: Request,
    authorization: str | None = Header(None),
    x_user_role: str = Header("editor", alias="X-User-Role"),
):
    """读取指定版本；不存在返回 404。"""
    _read(authorization, x_user_role)
    asset_id = _required(request, "asset_id")
    _content_asset(asset_id)
    return {"version": repo.get_version(asset_id, version_id)}


@router.patch("/api/asset-content/versions/{version_id}", status_code=status.HTTP_200_OK)
async def update_asset_content_version(
    version_id: str,
    request: Request,
    authorization: str | None = Header(None),
    x_user_role: str = Header("editor", alias="X-User-Role"),
):
    """修改指定版本内容。"""
    _write(authorization, x_user_role)
    payload = await _body(request)
    asset_id = _content_asset_id(request, payload)
    if not isinstance(payload.get("content"), str):
        raise CleanroomException(400, "INVALID_REQUEST", "content 必须是文本")
    _content_asset(asset_id)
    return {"version": repo.update_version(asset_id, version_id, payload["content"])}


@router.delete("/api/asset-content/versions/{version_id}", status_code=status.HTTP_200_OK)
def delete_asset_content_version(
    version_id: str,
    request: Request,
    authorization: str | None = Header(None),
    x_user_role: str = Header("editor", alias="X-User-Role"),
):
    """删除历史版本；当前版本不可删除。"""
    _write(authorization, x_user_role)
    asset_id = _required(request, "asset_id")
    _content_asset(asset_id)
    return repo.delete_version(asset_id, version_id)


@router.post("/api/asset-content/versions/{version_id}/restore", status_code=status.HTTP_200_OK)
async def restore_asset_content_version(
    version_id: str,
    request: Request,
    authorization: str | None = Header(None),
    x_user_role: str = Header("editor", alias="X-User-Role"),
):
    """把历史版本恢复为当前版（新增版本号，不改写历史）。"""
    _write(authorization, x_user_role)
    payload = await _body(request)
    asset_id = _content_asset_id(request, payload)
    if not isinstance(payload.get("expected_version"), str):
        raise CleanroomException(400, "INVALID_REQUEST", "缺少必填参数：expected_version")
    record, _, source_path = _content_path(asset_id)
    if record.get("is_remote"):
        raise CleanroomException(403, "DOCUMENT_READ_ONLY", "远程素材只支持预览")
    return repo.restore_version(
        asset_id,
        version_id,
        source_path,
        payload["expected_version"],
        verified_path=True,
    )


# ---------------------------------------------------------------------------
# 本机文件（严格锚定允许根目录）
# ---------------------------------------------------------------------------

@router.get("/api/asset-file-info", status_code=status.HTTP_200_OK)
def get_asset_file_info(
    request: Request,
    authorization: str | None = Header(None),
    x_user_role: str = Header("editor", alias="X-User-Role"),
):
    """返回允许根目录内真实文件元数据；越界 403。"""
    _read(authorization, x_user_role)
    root_id = str(request.query_params.get("root_id") or "").strip() or None
    return repo.file_info(_required(request, "path"), root_id=root_id)


@router.post("/api/asset-file-reveal", status_code=status.HTTP_200_OK)
async def reveal_asset_file(
    request: Request,
    authorization: str | None = Header(None),
    x_user_role: str = Header("editor", alias="X-User-Role"),
):
    """只做路径准入校验，不启动外部文件管理器。"""
    _write(authorization, x_user_role)
    payload = await _body(request)
    return repo.reveal_file(
        str(payload.get("path") or ""),
        root_id=str(payload.get("root_id") or "").strip() or None,
    )


# ---------------------------------------------------------------------------
# 素材库写操作
# ---------------------------------------------------------------------------

@router.patch("/api/asset-library/categories/{category_id}", status_code=status.HTTP_200_OK)
async def rename_asset_library_category(
    category_id: str,
    request: Request,
    authorization: str | None = Header(None),
    x_user_role: str = Header("editor", alias="X-User-Role"),
):
    """重命名分类（CAS）。"""
    _write(authorization, x_user_role)
    payload = await _body(request)
    return default_asset_library_service.rename_category(category_id, str(payload.get("name") or ""), payload.get("expected_version"))


@router.delete("/api/asset-library/categories/{category_id}", status_code=status.HTTP_200_OK)
def delete_asset_library_category(
    category_id: str,
    request: Request,
    authorization: str | None = Header(None),
    x_user_role: str = Header("editor", alias="X-User-Role"),
):
    """删除分类（CAS）。"""
    _write(authorization, x_user_role)
    return default_asset_library_service.delete_category(category_id, _optional_int(request, "expected_version"))


@router.post("/api/asset-library/items/batch", status_code=status.HTTP_201_CREATED)
async def create_asset_library_items_batch(
    request: Request,
    authorization: str | None = Header(None),
    x_user_role: str = Header("editor", alias="X-User-Role"),
):
    """批量创建素材条目，返回真实 asset_id。"""
    _write(authorization, x_user_role)
    return default_asset_library_service.create_items(await _body(request))


@router.post("/api/asset-library/items/classify", status_code=status.HTTP_200_OK)
async def classify_asset_library_items(
    request: Request,
    authorization: str | None = Header(None),
    x_user_role: str = Header("editor", alias="X-User-Role"),
):
    """对真实条目做确定性扩展名归类并写回。"""
    _write(authorization, x_user_role)
    return default_asset_library_service.classify_items(_ids(await _body(request)))


@router.post("/api/asset-library/items/delete", status_code=status.HTTP_200_OK)
async def delete_asset_library_items(
    request: Request,
    authorization: str | None = Header(None),
    x_user_role: str = Header("editor", alias="X-User-Role"),
):
    """批量删除素材条目；桥接登记条目改走注册表删除（同进同出，可恢复）。"""
    context = _write(authorization, x_user_role)
    payload = await _body(request)
    expected_version = _required_payload_version(payload)
    expected_versions = _expected_versions(payload)
    linked, plain = [], []
    ids = _ids(payload)
    snapshots = {str(asset_id): default_asset_library_service.find_item_snapshot(str(asset_id)) for asset_id in ids}
    missing = [asset_id for asset_id, snapshot in snapshots.items() if snapshot is None]
    if missing:
        raise CleanroomException(404, "ASSET_NOT_FOUND", "素材不存在",
                                 extra={"missing_asset_ids": missing},
                                 expose_extra_fields={"missing_asset_ids"})
    for asset_id in ids:
        snapshot = snapshots[str(asset_id)]
        if _registry_linked_item(snapshot):
            linked.append(str(asset_id))
        else:
            plain.append(asset_id)
    for asset_id in linked:
        snapshot = snapshots[asset_id] or {}
        version = (expected_versions or {}).get(str(snapshot.get("library_id") or ""), expected_version)
        default_asset_library_service.ensure_item_version(asset_id, version)
    deleted: list[str] = []
    results: list[dict[str, Any]] = []
    if plain:
        plain_result = default_asset_library_service.delete_items(plain, expected_version, expected_versions)
        deleted.extend(plain_result["deleted"])
        results.extend(plain_result["results"])
    for asset_id in linked:
        result = _delete_item_via_registry(asset_id, context)
        deleted.append(asset_id)
        results.append({"asset_id": asset_id, "deleted": True,
                        "recycle_entry_id": result.get("recycle_entry_id")})
    return {"deleted": deleted, "results": results, "count": len(deleted)}


@router.post("/api/asset-library/items/move", status_code=status.HTTP_200_OK)
async def move_asset_library_items(
    request: Request,
    authorization: str | None = Header(None),
    x_user_role: str = Header("editor", alias="X-User-Role"),
):
    """批量移动素材条目到目标分类。"""
    _write(authorization, x_user_role)
    payload = await _body(request)
    expected_version = _required_payload_version(payload)
    expected_versions = _expected_versions(payload)
    return default_asset_library_service.move_items(_ids(payload), str(payload.get("category_id") or ""),
                                      expected_version, expected_versions)


@router.patch("/api/asset-library/items/{item_id}", status_code=status.HTTP_200_OK)
async def update_asset_library_item(
    item_id: str,
    request: Request,
    authorization: str | None = Header(None),
    x_user_role: str = Header("editor", alias="X-User-Role"),
):
    """修改素材条目（名称/所属分类，CAS）。"""
    _write(authorization, x_user_role)
    return default_asset_library_service.update_item(item_id, await _body(request))


@router.delete("/api/asset-library/items/{item_id}", status_code=status.HTTP_200_OK)
def delete_asset_library_item(
    item_id: str,
    request: Request,
    authorization: str | None = Header(None),
    x_user_role: str = Header("editor", alias="X-User-Role"),
):
    """删除单个素材条目；桥接登记条目改走注册表删除（同进同出，可恢复）。"""
    context = _write(authorization, x_user_role)
    expected_version = _required_query_version(request)
    snapshot = default_asset_library_service.find_item_snapshot(item_id)
    if _registry_linked_item(snapshot):
        default_asset_library_service.ensure_item_version(item_id, expected_version)
        return _delete_item_via_registry(item_id, context)
    return default_asset_library_service.delete_item(item_id, expected_version)


@router.post("/api/asset-library/items/{item_id}/avatar-status", status_code=status.HTTP_200_OK)
def check_asset_avatar_status(
    item_id: str,
    authorization: str | None = Header(None),
    x_user_role: str = Header("editor", alias="X-User-Role"),
):
    """查询素材头像登记状态（依据真实落盘登记，不做外部平台调用）。"""
    _write(authorization, x_user_role)
    return repo.avatar_status(item_id)


@router.post("/api/asset-library/items/{item_id}/register-avatar", status_code=status.HTTP_200_OK)
async def register_asset_avatar(
    item_id: str,
    request: Request,
    authorization: str | None = Header(None),
    x_user_role: str = Header("editor", alias="X-User-Role"),
):
    """登记素材头像（本地登记，不调用外部平台）。"""
    _write(authorization, x_user_role)
    payload = await _body(request)
    return repo.register_avatar(
        item_id,
        str(payload.get("avatar_path") or ""),
        root_id=str(payload.get("root_id") or "").strip() or None,
    )


@router.patch("/api/asset-library/libraries/{library_id}", status_code=status.HTTP_200_OK)
async def rename_asset_library(
    library_id: str,
    request: Request,
    authorization: str | None = Header(None),
    x_user_role: str = Header("editor", alias="X-User-Role"),
):
    """重命名素材库（CAS）。"""
    _write(authorization, x_user_role)
    payload = await _body(request)
    return default_asset_library_service.rename_library(library_id, str(payload.get("name") or ""), payload.get("expected_version"))


@router.delete("/api/asset-library/libraries/{library_id}", status_code=status.HTTP_200_OK)
def delete_asset_library(
    library_id: str,
    request: Request,
    authorization: str | None = Header(None),
    x_user_role: str = Header("editor", alias="X-User-Role"),
):
    """删除素材库（CAS）。"""
    _write(authorization, x_user_role)
    return default_asset_library_service.delete_library(library_id, _optional_int(request, "expected_version"))


@router.post("/api/asset-library/workflows/upload", status_code=status.HTTP_200_OK)
async def upload_asset_library_workflows(
    request: Request,
    authorization: str | None = Header(None),
    x_user_role: str = Header("editor", alias="X-User-Role"),
):
    """导入工作流文件（真实解码 + 落盘到允许根目录）。"""
    _write(authorization, x_user_role)
    payload = await _body(request)
    return repo.save_upload(
        str(payload.get("path") or ""),
        str(payload.get("content_base64") or ""),
        root_id=str(payload.get("root_id") or "").strip() or None,
    )
