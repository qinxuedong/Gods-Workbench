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

"""MVP2-T1a/T1b 参考策展读写 API（QIN-463 / #421，QIN-464 / #422）。

读端点：会话不存在一律 404 ``SESSION_NOT_FOUND``，并且不在服务端隐式创建
会话；写端点：``expected_version`` 不符返回 409 ``VERSION_CONFLICT``，项目上下文
缺失或与会话绑定不一致一律 fail closed。响应只含稳定 ID、策展语义与时间戳，
绝不回传本地绝对路径。
"""

from __future__ import annotations

from functools import lru_cache
from pathlib import Path

from fastapi import APIRouter, Depends, Header, Query, status

from gw.agent_episode.references import (
    ReferenceProjectContextError,
    ReferenceSet,
    ReferenceStore,
    ReferenceVersionConflict,
    ReferenceWriteRequest,
)
from gw.agent_runtime.errors import DomainError
from gw.agent_runtime.models import ErrorCode
from gw.agent_runtime.storage.sqlite import SQLiteDatabase
from gw.core.auth import AuthContext, require_authenticated, require_edit_access
from gw.core.errors import CleanroomException, VersionConflictException
from gw.core.runtime_paths import resolve_runtime_paths

router = APIRouter(tags=["agent-references"])

#: 参考集台账固定在运行态数据根的 ``agent/`` 子目录，随三态隔离落盘。
REFERENCE_DB_RELATIVE = Path("agent") / "references.sqlite3"


@lru_cache(maxsize=4)
def _store_for_data_root(data_root: str) -> ReferenceStore:
    """按数据根缓存台账实例；同一根下重复请求复用已建表结构。"""
    return ReferenceStore(
        SQLiteDatabase(REFERENCE_DB_RELATIVE, trusted_root=Path(data_root))
    )


def get_reference_store() -> ReferenceStore:
    """取当前运行态的参考集台账（测试可覆盖此依赖注入临时目录）。"""
    return _store_for_data_root(str(resolve_runtime_paths().data_root))


def _require_readable_project(project_id: str | None, auth: AuthContext) -> str:
    """校验显式 ``project_id`` 上下文及当前主体的项目读授权。"""
    resolved_project_id = (project_id or "").strip()
    if not resolved_project_id:
        raise CleanroomException(
            400, "PROJECT_CONTEXT_REQUIRED", "缺少 project_id，无法定位参考策展会话"
        )
    from gw.projects_hub import service as projects

    project = projects.default_projects_service.get_readable_project(
        resolved_project_id, auth
    )
    if project.deleted_at is not None:
        raise CleanroomException(404, "PROJECT_NOT_FOUND", "项目不存在")
    return resolved_project_id


def _require_writable_project(project_id: str | None, auth: AuthContext) -> str:
    """校验显式 ``project_id`` 上下文及当前主体的项目写授权。"""
    resolved_project_id = (project_id or "").strip()
    if not resolved_project_id:
        raise CleanroomException(
            400, "PROJECT_CONTEXT_REQUIRED", "缺少 project_id，无法定位参考策展会话"
        )
    from gw.projects_hub import service as projects

    projects.require_project_write_context(resolved_project_id, auth)
    return resolved_project_id


@router.get(
    "/api/agent/sessions/{session_id}/references",
    response_model=ReferenceSet,
    status_code=status.HTTP_200_OK,
)
def get_session_references(
    session_id: str,
    project_id: str | None = Query(None),
    store: ReferenceStore = Depends(get_reference_store),
    authorization: str | None = Header(None),
    x_user_role: str = Header("editor", alias="X-User-Role"),
) -> ReferenceSet:
    """读取会话的参考策展集合；要求显式 ``project_id`` 并核验项目读授权。"""
    auth = require_authenticated(authorization, x_user_role)
    resolved_project_id = _require_readable_project(project_id, auth)
    reference_set = store.get(session_id)
    if reference_set is None or reference_set.project_id != resolved_project_id:
        raise CleanroomException(404, "SESSION_NOT_FOUND", "参考策展会话不存在")
    return reference_set


@router.put(
    "/api/agent/sessions/{session_id}/references/{asset_id}",
    response_model=ReferenceSet,
    status_code=status.HTTP_200_OK,
)
def put_session_reference(
    session_id: str,
    asset_id: str,
    payload: ReferenceWriteRequest,
    store: ReferenceStore = Depends(get_reference_store),
    authorization: str | None = Header(None),
    x_user_role: str = Header("editor", alias="X-User-Role"),
) -> ReferenceSet:
    """写入/更新一条参考条目；校验编辑角色与项目写授权，CAS 冲突 409，项目上下文不符 fail closed。

    同值重复 PUT 幂等：``decision``/``note``/``order`` 与库内一致时不推进
    ``version``，响应与上一次写入完全一致，可安全重放。
    """
    auth = require_edit_access(authorization, x_user_role)
    resolved_project_id = _require_writable_project(payload.project_id, auth)
    try:
        return store.upsert_item(
            session_id=session_id,
            asset_id=asset_id,
            project_id=resolved_project_id,
            decision=payload.decision,
            note=payload.note,
            order=payload.order,
            expected_version=payload.expected_version,
        )
    except DomainError as exc:
        raise _as_cleanroom_exception(exc) from exc


def _as_cleanroom_exception(exc: DomainError) -> CleanroomException:
    """把参考集领域错误映射为契约规定的 HTTP 错误包。

    领域层保持框架中立（只给 ``ErrorCode``），HTTP 状态码与错误码由传输层统一映射：
    JSON 请求体缺少必填键 ``project_id`` 时会由全局 ``RequestValidationError`` 处理器
    （``gw/api/app.py``）返回 400 ``INVALID_REQUEST``；当空白 ``project_id`` 穿透到
    路由或领域层时，此处将 ``ReferenceProjectContextError`` 显式映射为 400
    ``PROJECT_CONTEXT_REQUIRED`` 或 409 ``PROJECT_CONTEXT_MISMATCH``，避免沿用
    ``VALIDATION_FAILED`` 默认 422 造成契约漂移。
    """
    if isinstance(exc, ReferenceVersionConflict):
        return VersionConflictException(
            expected_version=exc.expected_version,
            current_version=exc.current_version,
            message=exc.message,
        )
    if isinstance(exc, ReferenceProjectContextError):
        if exc.reason == ReferenceProjectContextError.REASON_MISSING:
            return CleanroomException(400, "PROJECT_CONTEXT_REQUIRED", exc.message)
        return CleanroomException(409, "PROJECT_CONTEXT_MISMATCH", exc.message)
    if exc.code is ErrorCode.PROJECT_UNAVAILABLE:
        return CleanroomException(404, "SESSION_NOT_FOUND", exc.message)
    return CleanroomException(exc.http_status, str(exc.code), exc.message)


__all__ = ["REFERENCE_DB_RELATIVE", "get_reference_store", "router"]
