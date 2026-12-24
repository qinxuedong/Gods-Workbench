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

"""项目中心 API 路由实现。

严格对齐 docs/contracts/PROJECTS-HUB-INTERFACE-CATALOG.yaml 定义的 7 个端点，接驳 ProjectsService。
"""

from typing import Literal

from fastapi import APIRouter, Body, Header, Query, status
from pydantic import BaseModel, Field

from gw.core.auth import (
    require_authenticated,
    require_edit_access,
    require_governance_access,
)
from gw.core.errors import CleanroomException
from gw.projects_hub.models import (
    CasVersionRequest,
    ProjectCreateRequest,
    ProjectDetailResponse,
    ProjectListResponse,
    ProjectMutationResponse,
    ProjectTrashRequest,
    ProjectUpdateRequest,
)
from gw.projects_hub.service import (
    default_projects_service,
    owner_key_for_context,
    owner_key_for_identity,
    require_project_write_context,
)

router = APIRouter(prefix="/api/asset-registry", tags=["projects-hub"])


def _attach_project_asset_counts(projects: list) -> None:
    """单次批量聚合各项目真实关联资产数并回填，避免前端 N+1 查询。

    资产注册表聚合失败时如实标记降级（asset_count=None,
    asset_count_degradation='service_unavailable'），绝不静默吞错伪造 0。
    """
    if not projects:
        return
    try:
        from gw.asset_registry import repository as asset_repo

        asset_counts = asset_repo.project_asset_counts()
    except Exception:
        for proj in projects:
            proj.asset_count = None
            proj.asset_count_degradation = "service_unavailable"
        return
    for proj in projects:
        proj.asset_count = asset_counts.get(proj.project_id, 0)
        proj.asset_count_degradation = None


@router.get(
    "/projects",
    response_model=ProjectListResponse,
    summary="获取项目列表",
    status_code=status.HTTP_200_OK,
)
def list_projects(
    archived: bool | None = Query(False, description="是否包含归档项目"),
    deleted: bool | None = Query(None, description="是否包含回收站项目"),
    authorization: str | None = Header(None),
    x_user_role: str = Header("editor", alias="X-User-Role"),
):
    """根据查询条件返回项目集合；必须登录，只返回调用方可读的项目（C4-AC7）。"""
    # C4-AC7（用户裁定 2026-10-15）：必须登录，匿名 401；已认证按读授权过滤。
    owner_key, role = _viewer(require_authenticated(authorization, x_user_role))
    projects = default_projects_service.list_projects(
        archived=archived, deleted=deleted, viewer_owner_key=owner_key, viewer_role=role
    )
    _attach_project_asset_counts(projects)
    return ProjectListResponse(projects=projects)


@router.post(
    "/projects",
    response_model=ProjectMutationResponse,
    summary="创建项目",
    status_code=status.HTTP_201_CREATED,
)
def create_project(
    payload: ProjectCreateRequest,
    authorization: str | None = Header(None),
    x_user_role: str = Header(
        "editor", alias="X-User-Role", description="用户角色权限"
    ),
):
    """创建新项目。"""
    context = require_edit_access(authorization, x_user_role)
    # 认证主体由服务端上下文解析为 owner_key；项目 owner 注册在项目快照提交前完成。
    from gw.video_tasks.service import get_video_service

    video_service = get_video_service()

    def _register_owner(project_id: str) -> None:
        try:
            video_service.register_project_owner(project_id, context)
        except CleanroomException:
            raise
        except Exception as exc:
            raise CleanroomException(
                503,
                "PROJECT_WORKSPACE_INIT_FAILED",
                "项目归属登记失败，已中止创建并回滚目录",
            ) from exc

    result = default_projects_service.create_project(
        payload,
        owner_key=owner_key_for_context(context),
        before_publish=_register_owner,
    )
    return ProjectMutationResponse(project=result)


@router.patch(
    "/projects/{project_id}",
    response_model=ProjectMutationResponse,
    summary="编辑项目（CAS）",
    status_code=status.HTTP_200_OK,
)
def update_project(
    project_id: str,
    payload: ProjectUpdateRequest,
    authorization: str | None = Header(None),
    x_user_role: str = Header(
        "editor", alias="X-User-Role", description="用户角色权限"
    ),
):
    """更新项目元信息，要求 expected_version 匹配。"""
    context = require_authenticated(authorization, x_user_role)
    require_project_write_context(project_id, context)
    result = default_projects_service.update_project(project_id, payload)
    return ProjectMutationResponse(project=result)


@router.delete(
    "/projects/{project_id}",
    response_model=ProjectMutationResponse,
    summary="归档项目",
    status_code=status.HTTP_200_OK,
)
def archive_project(
    project_id: str,
    payload: CasVersionRequest,
    authorization: str | None = Header(None),
    x_user_role: str = Header(
        "editor", alias="X-User-Role", description="用户角色权限"
    ),
):
    """将项目移入只读归档状态。"""
    context = require_authenticated(authorization, x_user_role)
    require_project_write_context(project_id, context)
    result = default_projects_service.archive_project(
        project_id, payload.expected_version
    )
    return ProjectMutationResponse(project=result)


@router.post(
    "/governance/projects/{project_id}/restore",
    response_model=ProjectMutationResponse,
    summary="解归档项目",
    status_code=status.HTTP_200_OK,
)
def unarchive_project(
    project_id: str,
    payload: CasVersionRequest,
    authorization: str | None = Header(None),
    x_user_role: str = Header(
        "editor", alias="X-User-Role", description="用户角色权限"
    ),
):
    """将已归档项目恢复为活跃状态。"""
    require_governance_access(authorization, x_user_role)
    result = default_projects_service.unarchive_project(
        project_id, payload.expected_version
    )
    return ProjectMutationResponse(project=result)


@router.post(
    "/projects/{project_id}/trash",
    response_model=ProjectMutationResponse,
    summary="移入回收站",
    status_code=status.HTTP_200_OK,
)
def move_project_to_trash(
    project_id: str,
    payload: ProjectTrashRequest,
    authorization: str | None = Header(None),
    x_user_role: str = Header(
        "editor", alias="X-User-Role", description="用户角色权限"
    ),
):
    """仅允许已归档项目移入回收站；默认仅移记录保留磁盘文件，显式指定才清理本项目 5 桶专有媒体。"""
    require_governance_access(authorization, x_user_role)
    from gw.asset_registry import repository as asset_repo

    result = default_projects_service.move_to_trash(
        project_id,
        payload.expected_version,
        media_cleanup=payload.media_cleanup,
        media_record_cleanup_fn=asset_repo.cleanup_project_media_records,
    )
    return ProjectMutationResponse(project=result)


@router.post(
    "/projects/{project_id}/trash/restore",
    response_model=ProjectMutationResponse,
    summary="从回收站恢复",
    status_code=status.HTTP_200_OK,
)
def restore_project_from_trash(
    project_id: str,
    payload: CasVersionRequest,
    authorization: str | None = Header(None),
    x_user_role: str = Header(
        "editor", alias="X-User-Role", description="用户角色权限"
    ),
):
    """从回收站恢复项目至可用集合。"""
    require_governance_access(authorization, x_user_role)
    result = default_projects_service.restore_from_trash(
        project_id, payload.expected_version
    )
    return ProjectMutationResponse(project=result)


# ---------------------------------------------------------------------------
# B2 兼容项目路径
# ---------------------------------------------------------------------------

legacy_router = APIRouter(tags=["projects-compat"])


@legacy_router.get(
    "/api/projects",
    response_model=ProjectListResponse,
    summary="兼容读取项目列表",
    status_code=status.HTTP_200_OK,
)
def list_projects_compat(
    archived: bool | None = Query(False, description="是否包含归档项目"),
    deleted: bool | None = Query(None, description="是否包含回收站项目"),
    authorization: str | None = Header(None),
    x_user_role: str = Header("editor", alias="X-User-Role"),
):
    """兼容旧工作台路径，复用项目中心同一内存真值。"""
    context = require_authenticated(authorization, x_user_role)
    owner_key, role = _viewer(context)
    projects = default_projects_service.list_projects(
        archived=archived,
        deleted=deleted,
        viewer_owner_key=owner_key,
        viewer_role=role,
    )
    _attach_project_asset_counts(projects)
    return ProjectListResponse(projects=projects)


@legacy_router.get(
    "/api/projects/{project_id}",
    response_model=ProjectDetailResponse,
    summary="兼容读取单个项目",
    status_code=status.HTTP_200_OK,
)
def get_project_compat(
    project_id: str,
    authorization: str | None = Header(None),
    x_user_role: str = Header("editor", alias="X-User-Role"),
):
    """读取项目详情；不存在返回标准 PROJECT_NOT_FOUND。

    QIN-543：同步下发制片条目（含已关联素材摘要）、分组汇总与阶段门，
    资产库「项目制片」看板一次读取即可渲染，不再恒为 0 个条目。
    """
    context = require_authenticated(authorization, x_user_role)
    proj = default_projects_service.get_readable_project(project_id, context)
    try:
        from gw.asset_registry import repository as asset_repo
        asset_counts = asset_repo.project_asset_counts()
        proj.asset_count = asset_counts.get(proj.project_id, 0)
        board = asset_repo.project_entities_view(project_id)
        owner_key, role = _viewer(context)
        gates = asset_repo.project_gates(project_id, owner_key=owner_key, role=role)["gates"]
        return ProjectDetailResponse(
            project=proj,
            entities=board["entities"],
            groups=board["groups"],
            gates=gates,
            data_status=board["data_status"],
        )
    except CleanroomException:
        raise
    except Exception:
        # 注册表读失败不阻断项目详情主读取；但资产计数必须如实标记降级，绝不伪造 0。
        proj.asset_count = None
        proj.asset_count_degradation = "service_unavailable"
        return ProjectDetailResponse(project=proj)


@legacy_router.get(
    "/api/projects/{project_id}/entities",
    summary="读取项目制片条目",
    status_code=status.HTTP_200_OK,
)
def list_project_entities_compat(
    project_id: str,
    authorization: str | None = Header(None),
    x_user_role: str = Header("editor", alias="X-User-Role"),
):
    """读取项目制片条目与分组汇总（QIN-543 AC1）；项目不可读按 404/403 失败关闭。"""
    context = require_authenticated(authorization, x_user_role)
    default_projects_service.get_readable_project(project_id, context)
    from gw.asset_registry import repository as asset_repo
    return asset_repo.project_entities_view(project_id)


@legacy_router.get(
    "/api/projects/{project_id}/assets",
    summary="读取项目已关联素材列表",
    status_code=status.HTTP_200_OK,
)
def list_project_assets_compat(
    project_id: str,
    entity_id: str | None = Query(None, description="按制片条目筛选"),
    limit: int = Query(50, ge=1, le=200),
    offset: int = Query(0, ge=0),
    authorization: str | None = Header(None),
    x_user_role: str = Header("editor", alias="X-User-Role"),
):
    """项目已关联素材列表，支持按条目筛选（QIN-543 AC2）；项目不可读按 404/403 失败关闭。"""
    context = require_authenticated(authorization, x_user_role)
    default_projects_service.get_readable_project(project_id, context)
    from gw.asset_registry import repository as asset_repo
    return asset_repo.project_assets(project_id, entity_id=entity_id, limit=limit, offset=offset)


class ProjectArchiveRequest(BaseModel):
    """单项目归档打包请求体（QIN-762）。"""

    include_external_references: bool = Field(
        False,
        description="是否只读收集本项目引用的全局公共库素材至包内 02_references/collected/",
    )
    destination_dir: str | None = Field(
        None,
        description="可选受管 archives/ 内子目录（严禁受管目录外的任意宿主机路径）",
    )


class ProjectImportWorkspaceRequest(BaseModel):
    """从包含 project.manifest.json 的目录离线导入项目请求体（QIN-762）。"""

    source_dir: str = Field(..., min_length=1, description="待导入的项目工作区目录")
    on_conflict: Literal["error", "new_id"] = Field(
        "error",
        description="已存在同 project_id 时的冲突策略：error 返回 409，new_id 生成新 ID 导入",
    )


@legacy_router.post(
    "/api/projects/{project_id}/archive",
    summary="单项目一键归档打包",
    status_code=status.HTTP_200_OK,
)
def export_project_archive(
    project_id: str,
    payload: ProjectArchiveRequest = Body(default_factory=ProjectArchiveRequest),
    authorization: str | None = Header(None),
    x_user_role: str = Header("editor", alias="X-User-Role"),
):
    """将项目工作区（及可选外部引用只读副本）打包为安全 ZIP 归档包（QIN-762）。"""
    from gw.asset_registry import repository as asset_repo

    context = require_authenticated(authorization, x_user_role)
    require_project_write_context(project_id, context)
    return default_projects_service.export_project_archive(
        project_id,
        include_external_references=payload.include_external_references,
        destination_dir=payload.destination_dir,
        sync_manifest_fn=asset_repo.sync_project_manifest,
        collect_shared_refs_fn=asset_repo.collect_project_shared_reference_files,
    )


@legacy_router.post(
    "/api/projects/import-workspace",
    summary="从项目目录离线导入恢复",
    status_code=status.HTTP_201_CREATED,
)
def import_project_workspace(
    payload: ProjectImportWorkspaceRequest,
    authorization: str | None = Header(None),
    x_user_role: str = Header("editor", alias="X-User-Role"),
):
    """校验离线目录中的 project.manifest.json 并恢复项目与专有资产（QIN-762）。"""
    from gw.asset_registry import repository as asset_repo

    context = require_authenticated(authorization, x_user_role)
    require_edit_access(authorization, x_user_role)
    owner_key = owner_key_for_context(context)
    result = default_projects_service.import_project_workspace(
        payload.source_dir,
        on_conflict=payload.on_conflict,
        owner_key=owner_key,
        import_assets_fn=asset_repo.import_project_manifest_assets,
    )
    proj = result["project"]
    return {
        "project": proj.model_dump(mode="json") if hasattr(proj, "model_dump") else proj,
        "imported_from_project_id": result["imported_from_project_id"],
        "id_rewritten": result["id_rewritten"],
        "imported_asset_count": result["imported_asset_count"],
        "id_remapped": result["id_remapped"],
    }


# ---------------------------------------------------------------------------
# C4-AC7/AC8 项目显式读授权
# ---------------------------------------------------------------------------


def _viewer(context):
    try:
        owner_key = owner_key_for_context(context)
    except CleanroomException:
        owner_key = None
    return owner_key, str(getattr(context, "role", "") or "")


def _target_key(context, payload) -> str:
    if (
        not isinstance(payload, dict)
        or not isinstance(payload.get("subject"), str)
        or not payload["subject"].strip()
    ):
        raise CleanroomException(400, "INVALID_REQUEST", "subject 必须为非空字符串")
    domain = payload.get("identity_domain") or getattr(context, "identity_domain", None)
    if not isinstance(domain, str):
        raise CleanroomException(400, "INVALID_REQUEST", "identity_domain 不合法")
    return owner_key_for_identity(domain, payload["subject"])


@router.get(
    "/projects/{project_id}/read-grants",
    summary="项目读授权视图",
    status_code=status.HTTP_200_OK,
)
def get_read_grants(
    project_id: str,
    authorization: str | None = Header(None),
    x_user_role: str = Header("editor", alias="X-User-Role"),
):
    owner_key, role = _viewer(require_authenticated(authorization, x_user_role))
    return default_projects_service.list_read_grants(
        project_id, owner_key=owner_key, role=role
    )


@router.post(
    "/projects/{project_id}/read-grants",
    summary="授予项目读权限",
    status_code=status.HTTP_200_OK,
)
def grant_read(
    project_id: str,
    payload: dict = Body(default=None),
    authorization: str | None = Header(None),
    x_user_role: str = Header("editor", alias="X-User-Role"),
):
    context = require_authenticated(authorization, x_user_role)
    owner_key, role = _viewer(context)
    return default_projects_service.grant_read(
        project_id,
        _target_key(context, payload),
        actor_owner_key=owner_key,
        actor_role=role,
    )


@router.post(
    "/projects/{project_id}/read-grants/revoke",
    summary="撤销项目读权限",
    status_code=status.HTTP_200_OK,
)
def revoke_read(
    project_id: str,
    payload: dict = Body(default=None),
    authorization: str | None = Header(None),
    x_user_role: str = Header("editor", alias="X-User-Role"),
):
    context = require_authenticated(authorization, x_user_role)
    owner_key, role = _viewer(context)
    return default_projects_service.revoke_read(
        project_id,
        _target_key(context, payload),
        actor_owner_key=owner_key,
        actor_role=role,
    )


@router.post(
    "/projects/{project_id}/read-grants/explicit",
    summary="切换为显式读授权",
    status_code=status.HTTP_200_OK,
)
def set_read_explicit(
    project_id: str,
    authorization: str | None = Header(None),
    x_user_role: str = Header("editor", alias="X-User-Role"),
):
    owner_key, role = _viewer(require_authenticated(authorization, x_user_role))
    return default_projects_service.set_read_mode_explicit(
        project_id, actor_owner_key=owner_key, actor_role=role
    )
