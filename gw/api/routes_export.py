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

"""本地 FFmpeg 母带导出 API。"""

from __future__ import annotations

from collections.abc import Mapping
from datetime import datetime, timezone
import os
from pathlib import Path
from typing import Any
from uuid import uuid4

from fastapi import APIRouter, Header, Request

from gw.asset_registry import repository as asset_repository
from gw.core import storage
from gw.core.auth import require_edit_access
from gw.core.errors import CleanroomException
from gw.episode_pipeline import repository as episode_repository
from gw.media import ffmpeg_master

router = APIRouter()


def _timeline_manifest(payload: Mapping[str, Any]) -> Mapping[str, Any]:
    manifest = payload.get("timeline_manifest")
    if not isinstance(manifest, Mapping):
        raise CleanroomException(400, "INVALID_TIMELINE_MANIFEST", "timeline_manifest 不存在或结构不合法")
    return manifest


def _resolve_lut_asset_path(lut_asset_id: str) -> Path:
    """校验已登记 LUT 资产存在、未入回收站且类型正确，并返回本地 .cube 文件路径。"""
    try:
        asset = asset_repository.get_asset(lut_asset_id)
    except CleanroomException as exc:
        if exc.status_code == 404:
            raise CleanroomException(
                404, "LUT_ASSET_NOT_FOUND", "时间线引用的 LUT 资产未登记或不可用"
            ) from exc
        raise
    if (
        not isinstance(asset, Mapping)
        or asset.get("deleted_at")
        or asset.get("trashed_at")
        or str(asset.get("status") or "").strip().lower() in {"trashed", "deleted"}
    ):
        raise CleanroomException(
            404, "LUT_ASSET_NOT_FOUND", "时间线引用的 LUT 资产已删除或不可用"
        )
    if str(asset.get("kind") or "").strip().lower() != "lut":
        raise CleanroomException(
            400, "INVALID_TIMELINE_LUT", "时间线引用的资产不是 LUT 类型"
        )
    media_path = asset_repository.media_file(lut_asset_id)
    if media_path is None or not Path(media_path).is_file():
        raise CleanroomException(
            404, "LUT_ASSET_NOT_FOUND", "时间线引用的 LUT 资产文件缺失或不可用"
        )
    return Path(media_path)


def _registered_media_paths(manifest: Mapping[str, Any]) -> dict[str, Path]:
    tracks = manifest.get("tracks")
    if not isinstance(tracks, list):
        raise CleanroomException(400, "INVALID_TIMELINE_MANIFEST", "timeline_manifest.tracks 必须是数组")
    paths: dict[str, Path] = {}
    for track in tracks:
        if not isinstance(track, Mapping):
            raise CleanroomException(400, "INVALID_TIMELINE_MANIFEST", "时间线轨道结构不合法")
        clips = track.get("clips", [])
        if not isinstance(clips, list):
            raise CleanroomException(400, "INVALID_TIMELINE_MANIFEST", "时间线 clips 必须是数组")
        for clip in clips:
            if not isinstance(clip, Mapping):
                raise CleanroomException(400, "INVALID_TIMELINE_MANIFEST", "时间线片段结构不合法")
            asset_id = str(clip.get("asset_id") or "").strip()
            if asset_id and asset_id not in paths:
                media_path = asset_repository.media_file(asset_id)
                if media_path is None or not Path(media_path).is_file():
                    raise CleanroomException(404, "MEDIA_NOT_AVAILABLE", "时间线素材未登记或不可用")
                paths[asset_id] = Path(media_path)
            overrides = clip.get("overrides")
            if isinstance(overrides, Mapping):
                raw_lut = overrides.get("lut")
                if isinstance(raw_lut, Mapping):
                    lut_asset_id = str(raw_lut.get("lut_asset_id") or "").strip()
                    if lut_asset_id and lut_asset_id not in paths:
                        paths[lut_asset_id] = _resolve_lut_asset_path(lut_asset_id)
    return paths


def _resolve_export_project_name(project_id: str) -> str:
    """按 project_id 查找可读项目名；若独立流水线场景未建项目中心记录则安全回落 project_id。"""
    from gw.projects_hub import service as projects_service_module

    try:
        project = projects_service_module.default_projects_service.get_project(project_id)
        if project and getattr(project, "name", None):
            return str(project.name)
    except CleanroomException:
        pass
    return project_id


@router.post("/api/episode-pipelines/{pipeline_id}/export")
async def export_master_mp4(
    pipeline_id: str,
    request: Request,
    authorization: str | None = Header(None),
    x_user_role: str = Header("editor", alias="X-User-Role"),
):
    """从已保存时间线压制本地 1080p H.264 Master MP4。"""
    context = require_edit_access(authorization, x_user_role)
    try:
        payload = await request.json()
    except Exception:
        payload = {}
    if not isinstance(payload, Mapping):
        payload = {}
    use_hardware = payload.get("use_hardware_acceleration", True)
    if not isinstance(use_hardware, bool):
        raise CleanroomException(400, "INVALID_EXPORT_OPTIONS", "use_hardware_acceleration 必须为布尔值")

    stored = episode_repository.get_timeline_manifest(pipeline_id)
    manifest = _timeline_manifest(stored)
    asset_paths = _registered_media_paths(manifest)

    stored_project_id = str(
        manifest.get("project_id")
        or stored.get("project_id")
        or ""
    ).strip()
    payload_project_id = str(payload.get("project_id") or "").strip()
    if stored_project_id and payload_project_id and payload_project_id != stored_project_id:
        raise CleanroomException(
            403,
            "CROSS_PROJECT_ACCESS_DENIED",
            "禁止通过 payload.project_id 覆盖流水线所属项目",
        )
    project_id = stored_project_id or payload_project_id
    if project_id:
        from gw.projects_hub.service import require_project_write_context

        require_project_write_context(project_id, context)
    episode_code = (
        str(
            payload.get("episode_code")
            or manifest.get("episode_code")
            or stored.get("episode_code")
            or ""
        ).strip()
        or None
    )

    stamp = datetime.now(timezone.utc).strftime("%Y%m%dT%H%M%SZ")
    unique_suffix = uuid4().hex[:8]
    filename = f"master_{stamp}_{unique_suffix}.mp4"
    registered_asset_id: str | None = None
    bucket_name: str | None = None
    storage_domain: str | None = None

    if project_id:
        project_name = _resolve_export_project_name(project_id)
        bucket_name = "05_exports"
        output_directory = storage.resolve_project_workspace_dir(
            project_id,
            project_name,
            bucket=bucket_name,
            episode_code=episode_code,
            create=True,
        )
        relative_output = storage.format_project_media_relative_path(
            project_id,
            project_name,
            bucket_name,
            filename,
            episode_code=episode_code,
        )
        output_path = output_directory / filename
        partial_path = output_directory / f".master_{stamp}_{unique_suffix}.part.mp4"
        try:
            result = ffmpeg_master.render_master_mp4(
                manifest,
                asset_paths,
                partial_path,
                prefer_hardware=use_hardware,
            )
            if not partial_path.is_file():
                raise CleanroomException(500, "EXPORT_OUTPUT_MISSING", "母带导出未生成有效产物文件")
            os.replace(partial_path, output_path)
        except Exception:
            try:
                partial_path.unlink(missing_ok=True)
            except OSError:
                pass
            raise

        try:
            registered = asset_repository.register_project_media_asset(
                project_id=project_id,
                bucket=bucket_name,
                display_path=relative_output,
                name=filename,
                kind="video",
                size_bytes=result["bytes"],
                sha256=result.get("sha256") or None,
                duration=result.get("duration_seconds"),
                episode_code=episode_code,
                metadata={
                    "pipeline_id": pipeline_id,
                    "source": "master_export",
                    "video_codec": result["video_codec"],
                    "audio_codec": result["audio_codec"],
                    "encoder": result["encoder"],
                },
            )
        except Exception:
            try:
                output_path.unlink(missing_ok=True)
            except OSError:
                pass
            raise
        registered_asset_id = registered["asset_id"]
        storage_domain = registered.get("storage_domain", "project_owned")
    else:
        relative_directory = "media_output/master"
        output_directory = storage.resolve_output_directory(relative_directory, must_exist=False)
        output_directory.mkdir(parents=True, exist_ok=True)
        output_directory = storage.resolve_output_directory(relative_directory, must_exist=True)
        output_path = output_directory / filename
        result = ffmpeg_master.render_master_mp4(
            manifest,
            asset_paths,
            output_path,
            prefer_hardware=use_hardware,
        )
        relative_output = f"{relative_directory}/{filename}"

    response: dict[str, Any] = {
        "pipeline_id": pipeline_id,
        "output": relative_output,
        "sha256": result.get("sha256", ""),
        "bytes": result["bytes"],
        "duration_seconds": result["duration_seconds"],
        "width": result["width"],
        "height": result["height"],
        "frame_count": result.get("frame_count", 0),
        "video_codec": result["video_codec"],
        "audio_codec": result["audio_codec"],
        "encoder": result["encoder"],
        "hardware_accelerated": result["hardware_accelerated"],
    }
    if project_id:
        response["project_id"] = project_id
        response["bucket"] = bucket_name
        response["asset_id"] = registered_asset_id
        response["storage_domain"] = storage_domain
        if episode_code:
            response["episode_code"] = storage.sanitize_episode_subdir(episode_code)
    return response
