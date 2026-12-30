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

"""未归属素材收件箱与 JPEG XL 无损转码路由。"""

from __future__ import annotations

import threading
from pathlib import Path
from typing import Any

from fastapi import APIRouter, Header, Query, Request, status

from gw.asset_registry import repository as repo
from gw.asset_registry.router.common import (
    _edit_auth,
    _ids,
    _json_body,
    _read_auth,
)
from gw.core import jxl_tool, storage
from gw.core.asset_visibility import asset_owner_key
from gw.core.errors import CleanroomException
from gw.projects_hub.service import (
    default_projects_service,
    owner_key_for_context,
)

router = APIRouter()


_jxl_transcode_service_lock = threading.Lock()


_jxl_transcode_service_root: str | None = None


_jxl_transcode_service: jxl_tool.JxlLosslessTranscodeService | None = None


def _jxl_transcode_jobs() -> jxl_tool.JxlLosslessTranscodeService:
    """为当前数据根目录惰性创建单实例转码任务服务。"""
    global _jxl_transcode_service_root, _jxl_transcode_service
    root = str(storage.data_root().resolve())
    with _jxl_transcode_service_lock:
        if _jxl_transcode_service is None or _jxl_transcode_service_root != root:
            _jxl_transcode_service = jxl_tool.JxlLosslessTranscodeService(
                repo.media_file, repo.record_jxl_lossless_transcodes
            )
            _jxl_transcode_service_root = root
        return _jxl_transcode_service


def _scan_jxl_transcode_assets() -> tuple[dict[str, Any], list[dict[str, Any]]]:
    """只扫描可见、登记且可读取的本机 JPEG 素材，不返回物理路径。"""
    raw = repo.state().read()
    registered_count = 0
    available_count = 0
    pending: list[dict[str, Any]] = []
    pending_bytes = 0
    for asset_id, record in raw.get("assets", {}).items():
        if not isinstance(record, dict) or record.get("archived") or not repo._visible(record):
            continue
        display_path = str(record.get("display_path") or "")
        if not display_path:
            versions = raw.get("image_versions", {}).get(asset_id, {})
            ordered_versions = sorted(
                (value for value in versions.values() if isinstance(value, dict)),
                key=lambda value: str(value.get("version_id") or ""),
                reverse=True,
            )
            display_path = next(
                (str(value.get("display_path") or "") for value in ordered_versions if value.get("display_path")),
                "",
            )
        if Path(display_path).suffix.lower() not in {".jpg", ".jpeg"}:
            continue
        registered_count += 1
        try:
            source = repo.media_file(str(asset_id))
            if source is None or not source.is_file():
                continue
            source_stat = source.stat()
        except (CleanroomException, OSError):
            continue
        available_count += 1
        metadata = record.get("metadata") if isinstance(record.get("metadata"), dict) else {}
        previous = metadata.get("jxl_lossless_transcode")
        completed = False
        if isinstance(previous, dict) and previous.get("verified") is True:
            output_relative = str(previous.get("output") or "")
            if output_relative.startswith("media_output/jxl-lossless/") and output_relative.lower().endswith(".jxl"):
                try:
                    output = storage.resolve_output_path(output_relative, must_exist=True)
                    output_stat = output.stat()
                    completed = (
                        int(previous.get("source_size_bytes", -1)) == source_stat.st_size
                        and int(previous.get("source_mtime_ns", -1)) == source_stat.st_mtime_ns
                        and int(previous.get("output_size_bytes", -1)) == output_stat.st_size
                        and output_stat.st_size > 0
                    )
                except (CleanroomException, OSError, TypeError, ValueError):
                    completed = False
        if completed:
            continue
        size_bytes = int(source_stat.st_size)
        pending_bytes += size_bytes
        pending.append(
            {
                "asset_id": str(asset_id),
                "expected_version": int(record.get("version", 1)),
                "source_size_bytes": size_bytes,
                "source_mtime_ns": int(source_stat.st_mtime_ns),
            }
        )
    return (
        {
            "jpeg_assets": registered_count,
            "available_count": available_count,
            "unavailable_count": registered_count - available_count,
            "pending_count": len(pending),
            "pending_bytes": pending_bytes,
            "estimated_savings_min_bytes": pending_bytes // 5,
            "estimated_savings_max_bytes": pending_bytes // 4,
            "originals_retained": True,
            "data_status": "ok",
            "data_gaps": [],
        },
        pending,
    )


@router.get(
    "/transcode-jpeg-lossless/scan",
    summary="扫描待无损转码 JPEG 素材",
    status_code=status.HTTP_200_OK,
)
def scan_jxl_lossless_transcodes(
    authorization: str | None = Header(None),
    x_user_role: str = Header("editor", alias="X-User-Role"),
):
    context = _read_auth(authorization, x_user_role)
    scan, _ = _scan_jxl_transcode_assets()
    jobs = _jxl_transcode_jobs()
    return {
        **scan,
        "tool_status": jxl_tool.detect_tools(),
        "active_job": jobs.active_for_owner(asset_owner_key(context)),
    }


@router.post(
    "/transcode-jpeg-lossless",
    summary="提交 JPEG XL 无损转码任务",
    status_code=status.HTTP_202_ACCEPTED,
)
async def submit_jxl_lossless_transcodes(
    request: Request,
    authorization: str | None = Header(None),
    x_user_role: str = Header("editor", alias="X-User-Role"),
):
    context = _edit_auth(authorization, x_user_role)
    jxl_tool._require_tools()
    body = await _json_body(request)
    _, candidates = _scan_jxl_transcode_assets()
    requested_ids = set(_ids(body))
    if requested_ids:
        candidate_ids = {item["asset_id"] for item in candidates}
        if requested_ids - candidate_ids:
            raise CleanroomException(409, "NO_PENDING_JPEG", "所选素材不存在或已无需转码")
        candidates = [item for item in candidates if item["asset_id"] in requested_ids]
    if not candidates:
        raise CleanroomException(409, "NO_PENDING_JPEG", "没有待转码的 JPEG 素材")
    return _jxl_transcode_jobs().submit(candidates, asset_owner_key(context))


@router.get(
    "/transcode-jpeg-lossless/jobs/{job_id}",
    summary="读取 JPEG XL 无损转码任务",
    status_code=status.HTTP_200_OK,
)
def get_jxl_lossless_transcode_job(
    job_id: str,
    authorization: str | None = Header(None),
    x_user_role: str = Header("editor", alias="X-User-Role"),
):
    context = _read_auth(authorization, x_user_role)
    return _jxl_transcode_jobs().get(job_id, asset_owner_key(context))


@router.post(
    "/transcode-jpeg-lossless/jobs/{job_id}/cancel",
    summary="安全取消 JPEG XL 无损转码任务",
    status_code=status.HTTP_200_OK,
)
def cancel_jxl_lossless_transcode_job(
    job_id: str,
    authorization: str | None = Header(None),
    x_user_role: str = Header("editor", alias="X-User-Role"),
):
    context = _edit_auth(authorization, x_user_role)
    return _jxl_transcode_jobs().cancel(job_id, asset_owner_key(context))


@router.get("/unassigned", summary="未归属收件箱", status_code=status.HTTP_200_OK)
def list_unassigned_inbox(
    limit: int = Query(100, ge=1, le=500),
    offset: int = Query(0, ge=0),
    authorization: str | None = Header(None),
    x_user_role: str = Header("editor", alias="X-User-Role"),
):
    """返回当前认证账户自己拥有、且没有 project_id 的资产；匿名一律 401。

    无 workflow_owner 的资产只进入本地实例管理员（role == 'admin'）的收件箱，
    标记 source_unknown=true / origin_label='来源未知'；有主资产
    source_unknown=false / origin_label=null，且只在所有者收件箱出现。
    本接口只读取，绝不自动归属或猜测项目。
    """
    context = _read_auth(authorization, x_user_role)
    return repo.list_unassigned_assets(asset_owner_key(context), limit, offset, role=context.role)


@router.post("/{asset_id}/move-to-project", summary="未归属资产移入项目",
                        status_code=status.HTTP_200_OK)
async def move_unassigned_asset_to_project(
    asset_id: str,
    request: Request,
    authorization: str | None = Header(None),
    x_user_role: str = Header("editor", alias="X-User-Role"),
):
    """只有资产所有者且对目标项目有写权限才能移动；按资产 CAS，冲突 409；已归属资产 409 拒绝。

    CAS 基准是资产自身版本（收件箱每项的 asset_version），而非库级 revision：
    请求体必须提供正整数 expected_asset_version；仅当其缺省时兼容旧字段
    expected_version（同为资产级版本语义），两者同传以 expected_asset_version 为准。
    无主资产仅本地实例管理员可移动：非管理员与不存在同形 404；管理员移动时在
    同一次 CAS 写入内回填 metadata.workflow_owner，冲突 409 即不回填。
    """
    context = _edit_auth(authorization, x_user_role)
    body = await _json_body(request)
    project_id = str(body.get("project_id") or "").strip()
    expected_version = body.get("expected_asset_version")
    if expected_version is None:
        # 旧字段兼容：仅当新字段缺省时按同一资产级语义读取 expected_version。
        expected_version = body.get("expected_version")
    if not project_id or type(expected_version) is not int or expected_version < 1:
        raise CleanroomException(400, "INVALID_REQUEST",
                                 "必须提供 project_id 与正整数 expected_asset_version")
    # 目标项目写权限：项目owner或治理角色；项目不存在/无权同形 404，归档或回收站 403 只读。
    default_projects_service.require_project_write_access(
        project_id, owner_key=owner_key_for_context(context), role=context.role)
    return repo.move_asset_to_project(asset_id, project_id, expected_version,
                                      asset_owner_key(context), role=context.role)

