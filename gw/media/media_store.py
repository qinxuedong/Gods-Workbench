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

"""媒体子模块：media_store。"""

from __future__ import annotations

import re
import subprocess
import threading
import time
from pathlib import Path
from typing import Any

from gw.core import storage
from gw.core.errors import CleanroomException



def _repo() -> Any:
    from gw.media import repository as _r

    return _r


NS_SETTINGS = "media_settings"

NS_JOBS = "media_jobs"

MIME_BY_SUFFIX = {
    ".png": "image/png",
    ".jpg": "image/jpeg",
    ".jpeg": "image/jpeg",
    ".webp": "image/webp",
    ".jxl": "image/jxl",
    ".gif": "image/gif",
    ".bmp": "image/bmp",
    ".mp4": "video/mp4",
    ".mov": "video/quicktime",
    ".webm": "video/webm",
    ".wav": "audio/wav",
    ".mp3": "audio/mpeg",
    ".m4a": "audio/mp4",
}

MAX_REMOTE_BYTES = 16 * 1024 * 1024

FFMPEG_TIMEOUT = 120

WAVEFORM_BUCKETS = 240

ALLOWED_INTERNAL_HOSTS = frozenset({"127.0.0.1", "localhost"})

DEFAULT_CACHE_FOLDER = "god-cache"

DEFAULT_THUMBNAIL_FORMAT = "webp"

_CACHE_FOLDER_PATTERN = re.compile(r"^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$")

_VIDEO_SUFFIXES = frozenset(
    {".mp4", ".mov", ".mkv", ".avi", ".webm", ".m4v", ".flv", ".wmv"}
)

_PREVIEW_CACHE_LOCK = threading.Lock()

_PREVIEW_CACHE_STATS = {"hit": 0, "miss": 0, "degraded": 0}

def preview_cache_stats() -> dict[str, int]:
    """返回预览缓存命中/未命中/降级计数快照（不参与业务判定）。"""
    with _PREVIEW_CACHE_LOCK:
        return dict(_PREVIEW_CACHE_STATS)

def reset_preview_cache_stats() -> None:
    """清零预览缓存统计；仅供测试与排障探针使用。"""
    with _PREVIEW_CACHE_LOCK:
        for key in _PREVIEW_CACHE_STATS:
            _PREVIEW_CACHE_STATS[key] = 0

def _count_preview_cache(kind: str) -> None:
    with _PREVIEW_CACHE_LOCK:
        _PREVIEW_CACHE_STATS[kind] = _PREVIEW_CACHE_STATS.get(kind, 0) + 1

def record_preview_cache_hit() -> None:
    """记录实际发送的缓存响应；304 不增加解码/缓存统计。"""
    _count_preview_cache("hit")

def settings_state() -> storage.JsonState:
    def _default() -> dict[str, Any]:
        return {
            "revision": 1,
            "asset_proxy": {
                "enabled": False,
                "project_id": "",
                "notice": "尚未配置代理；关闭转发，不伪造远程地址",
            },
            "thumbnails": {
                "mode": "source",
                "directory": "",
                "cache_folder": "god-cache",
                "width": 256,
                "format": DEFAULT_THUMBNAIL_FORMAT,
            },
        }

    return storage.JsonState(NS_SETTINGS, _default)

def jobs_state() -> storage.JsonState:
    def _default() -> dict[str, Any]:
        return {"revision": 1, "jobs": {}}

    return storage.JsonState(NS_JOBS, _default)

def _unavailable(endpoint: str, code: str, message: str) -> None:
    raise CleanroomException(
        503,
        code,
        message,
        extra={
            "endpoint": endpoint,
            "unavailable": True,
            "data_status": "not_integrated",
        },
        expose_extra_fields={"endpoint", "unavailable", "data_status"},
    )

def _tool(name: str) -> str:
    path = _repo().resolve_ffmpeg_tool(name).path
    if not path:
        _unavailable(
            "/api/media", "FFMPEG_NOT_AVAILABLE", "未找到 %s，媒体处理能力不可用" % name
        )
    return path

def _run(args: list[str], timeout: int = FFMPEG_TIMEOUT) -> subprocess.CompletedProcess:
    try:
        return _repo().subprocess.run(args, capture_output=True, timeout=timeout, check=False)
    except (OSError, _repo().subprocess.TimeoutExpired):
        _unavailable("/api/media", "MEDIA_PROCESS_FAILED", "媒体处理进程执行失败")

def get_proxy_settings(project_id: str | None = None) -> dict[str, Any]:
    raw = settings_state().read()
    data = dict(raw["asset_proxy"])
    if project_id:
        data["project_id"] = str(project_id)
    return {**data, "revision": raw["revision"], "data_status": "ok", "data_gaps": []}

def patch_proxy_settings(payload: dict[str, Any]) -> dict[str, Any]:
    def mutate(raw: dict[str, Any]) -> dict[str, Any]:
        current = raw["asset_proxy"]
        for key, value in (payload or {}).items():
            if key in ("enabled",):
                current[key] = bool(value)
            elif key in ("project_id", "notice", "base_url"):
                current[key] = str(value)
        # 代理凭据一律剥离，绝不落库或回显。
        for credential in ("api_key", "token", "password", "secret", "authorization"):
            current.pop(credential, None)
        raw["revision"] = int(raw.get("revision") or 1) + 1
        return dict(current)

    data = settings_state().mutate(mutate)
    return {**data, "data_status": "ok", "data_gaps": []}

def get_thumbnail_settings() -> dict[str, Any]:
    raw = settings_state().read()
    thumbnails = dict(raw.get("thumbnails") or {})
    if thumbnails.get("format") not in ("jxl", "webp"):
        thumbnails["format"] = DEFAULT_THUMBNAIL_FORMAT
    return {
        **thumbnails,
        "revision": raw["revision"],
        "data_status": "ok",
        "data_gaps": [],
    }

def patch_thumbnail_settings(
    payload: dict[str, Any], *, require_expected_version: bool = False
) -> dict[str, Any]:
    payload = payload or {}
    expected_version = payload.get("expected_version")
    if require_expected_version and expected_version is None:
        raise CleanroomException(
            400, "INVALID_REQUEST", "更新缩略图设置必须携带 expected_version"
        )

    def mutate(raw: dict[str, Any]) -> dict[str, Any]:
        revision = int(raw.get("revision") or 1)
        if expected_version is not None:
            if (
                isinstance(expected_version, bool)
                or not isinstance(expected_version, int)
                or expected_version < 1
            ):
                raise CleanroomException(
                    400, "INVALID_REQUEST", "expected_version 必须是正整数"
                )
            if expected_version != revision:
                raise CleanroomException(
                    409,
                    "VERSION_CONFLICT",
                    "缩略图设置已变化，请重新读取后重试",
                )
        current = raw["thumbnails"]
        # 既有落盘值缺失或非法（含 None）时先归一为默认格式，避免无关字段 PATCH
        # 的响应与紧随冷读口径矛盾，也避免非法值继续留在设置文件里。
        if current.get("format") not in ("jxl", "webp"):
            current["format"] = DEFAULT_THUMBNAIL_FORMAT
        for key in ("mode", "directory", "cache_folder"):
            if payload.get(key) is not None:
                current[key] = str(payload.get(key))
        if payload.get("format") is not None:
            image_format = payload.get("format")
            if image_format not in ("jxl", "webp"):
                raise CleanroomException(
                    400, "INVALID_REQUEST", 'format 只接受 "jxl" 或 "webp"'
                )
            current["format"] = image_format
        if payload.get("width") is not None:
            width = int(payload.get("width"))
            current["width"] = max(64, min(2048, width))
        if current.get("mode") not in ("source", "custom"):
            raise CleanroomException(
                400, "INVALID_REQUEST", "mode 只接受 source/custom"
            )
        raw["revision"] = revision + 1
        return {**dict(current), "revision": raw["revision"]}

    data = settings_state().mutate(mutate)
    return {**data, "data_status": "ok", "data_gaps": []}

def _pil():
    """延迟导入 PIL；未安装返回 None（调用方据此失败关闭）。"""
    try:
        from PIL import Image  # type: ignore
    except Exception:
        return None
    return Image

_CACHE_DIRECTORY_LOCK = threading.RLock()

CACHE_SWITCH_ACTIONS = ("migrate", "delete", "keep")

PREVIEW_CACHE_CATEGORIES = ("image", "video", "storyboard", "other")

def _mime(path: Path) -> str:
    return MIME_BY_SUFFIX.get(path.suffix.lower(), "application/octet-stream")

PROJECT_STAGE_BUCKET_MAP: dict[str, str] = {
    "script": "01_script",
    "01_script": "01_script",
    "reference": "02_references",
    "references": "02_references",
    "upload": "02_references",
    "online": "02_references",
    "02_references": "02_references",
    "animatic": "03_animatic",
    "storyboard_animatic": "03_animatic",
    "03_animatic": "03_animatic",
    "i2v": "04_clips",
    "clip": "04_clips",
    "clips": "04_clips",
    "video_clip": "04_clips",
    "transcode": "04_clips",
    "04_clips": "04_clips",
    "export": "05_exports",
    "master": "05_exports",
    "05_exports": "05_exports",
}

def _job_state() -> storage.JsonState:
    return storage.JsonState(
        NS_JOBS, lambda: {"revision": 1, "sequence": 0, "jobs": {}}
    )

def _read_job_record(job_id: str) -> dict[str, Any] | None:
    """带瞬时冲突重试地读取单条任务记录；不存在返回 ``None``。"""
    for attempt in range(_repo()._PREVIEW_ALL_WRITE_ATTEMPTS):
        try:
            return (_job_state().read().get("jobs") or {}).get(job_id)
        except OSError:
            if attempt + 1 >= _repo()._PREVIEW_ALL_WRITE_ATTEMPTS:
                raise
            time.sleep(0.02 * (attempt + 1))
    return None

def get_job(job_id: str) -> dict[str, Any]:
    """读取后台缩略图任务；不存在一律 404，不返回伪造状态。"""
    job = _job_state().read().get("jobs", {}).get(str(job_id))
    if not job:
        raise CleanroomException(404, "THUMBNAIL_JOB_NOT_FOUND", "缩略图任务不存在")
    record = dict(job)
    return {
        "task": record,
        "job_id": record["job_id"],
        "status": record["status"],
        "progress": record["progress"],
        "result": record["result"],
        "data_status": "ok",
        "data_gaps": [],
    }

def _asset_ids(payload: dict[str, Any]) -> list[str]:
    raw = (payload or {}).get("asset_ids")
    if raw is None:
        single = (payload or {}).get("asset_id")
        raw = [single] if single else []
    if isinstance(raw, str):
        raw = [raw]
    if not isinstance(raw, (list, tuple)):
        raise CleanroomException(400, "INVALID_REQUEST", "asset_ids 必须是数组")
    return [str(item).strip() for item in raw if str(item).strip()]

def _atomic_write_bytes(target: Path, data: bytes, *, durable: bool = True) -> None:
    """派生物统一原子写：先写同目录 .part，再替换最终文件。

    ``durable=False`` 跳过 fsync：缓存类产物是可再生的派生数据，进程崩溃也不会
    留下半截文件（``replace`` 原子），断电丢失只会导致下次重新生成。全库预热时
    每项一次 fsync 会把 8 路并发压成单线程（实测 354 项从 3 秒退化到 15 秒）。
    """
    from gw.core.write_window import cache_writes_allowed

    if not cache_writes_allowed():
        # 数据位置切换待重启窗口：派生缓存是再生数据，直接放弃落盘，
        # 避免在旧根或新根之外产生额外写入。
        return
    partial = target.parent / (target.stem + ".part" + target.suffix)
    try:
        partial.parent.mkdir(parents=True, exist_ok=True)
        with partial.open("wb") as output:
            output.write(data)
            output.flush()
            if durable:
                _repo().os.fsync(output.fileno())
        partial.replace(target)
    finally:
        partial.unlink(missing_ok=True)

_STORYBOARD_PATH_MARKER = "/storyboards/"


def _is_storyboard_thumbnail(value: Any) -> bool:
    text = str(value or "").replace("\\", "/")
    return _repo()._STORYBOARD_PATH_MARKER in text


def _clear_storyboard_metadata(
    asset_ids: list[str], owners: dict[str, str], failed: set[str]
) -> int:
    """删除分镜缓存后清空对应 ``video_segments[].thumbnail``，不留指向空文件的路径。"""
    from gw.asset_registry import repository as registry

    cleared = 0
    for asset_id in dict.fromkeys(asset_ids):
        try:
            record = registry.get_asset(asset_id)
        except CleanroomException:
            continue
        metadata = record.get("metadata")
        segments = metadata.get("video_segments") if isinstance(metadata, dict) else None
        if not isinstance(segments, list) or not segments:
            continue
        updated: list[Any] = []
        changed = False
        for segment in segments:
            if not isinstance(segment, dict) or not _is_storyboard_thumbnail(
                segment.get("thumbnail")
            ):
                updated.append(segment)
                continue
            thumb = str(segment["thumbnail"])
            if owners.get(thumb, asset_id) != asset_id or thumb in failed:
                # 该帧删除失败或不属于本素材时保留原值，避免元数据与磁盘不一致。
                updated.append(segment)
                continue
            updated.append({**segment, "thumbnail": None})
            changed = True
        if not changed:
            continue
        try:
            registry.update_asset_internal(asset_id, {"video_segments": updated})
        except CleanroomException:
            continue
        cleared += 1
    return cleared


def _sync_storyboard_feature() -> None:
    """分镜产物全部清空后把能力开关置假，保证开关状态与磁盘一致。"""
    from gw.asset_registry import repository as registry

    for relative, _path in storage.iter_output_paths("media_output"):
        normalized = relative.replace("\\", "/")
        if _repo()._STORYBOARD_PATH_MARKER not in normalized:
            continue
        # 帧文件（.png）与九宫格合成单图（.jpg）任一类还在，就说明产物未清空。
        if normalized.endswith(".png") or normalized.endswith(".jpg"):
            return
    try:
        registry.update_feature("video_storyboard", False)
    except CleanroomException:
        pass


def run_background_thumbnail(payload: dict[str, Any]) -> tuple[str, str]:
    """真实生成缩略图并登记为一个可回读的后台任务。"""
    with _repo().manual_preview_activity():
        result = _repo().generate_thumbnail(payload)
    file_name = Path(result["output"]).name if result.get("output") else ""
    total = max(1, len(result.get("items") or []))

    def mutate(raw: dict[str, Any]) -> tuple[str, dict[str, Any]]:
        raw["sequence"] = int(raw.get("sequence", 0)) + 1
        job_id = "tjob_%04d" % raw["sequence"]
        record = {
            "job_id": job_id,
            "status": "succeeded",
            "state": "succeeded",
            "progress": {"processed": total, "total": total},
            "result": result,
            "output": result["output"],
            "output_file": file_name,
            "error": None,
            "created_at": storage.now_iso(),
            "finished_at": storage.now_iso(),
        }
        raw.setdefault("jobs", {})[job_id] = record
        raw["revision"] = int(raw.get("revision") or 1) + 1
        return job_id, dict(record)

    job_id, _ = _repo()._job_state().mutate(mutate)
    return job_id, "/api/asset-thumbnails/jobs/%s" % job_id


def _storyboard_error_item(asset_id: str, exc: CleanroomException) -> dict[str, Any]:
    return {
        "asset_id": asset_id,
        "status": "failed",
        "error": {"code": exc.code, "message": exc.message},
    }


def generate_storyboards(payload: dict[str, Any]) -> dict[str, Any]:
    """批量预生成视频九宫格与片段缩略图，并把真实路径回写注册表。"""
    from gw.asset_registry import media_probe

    asset_ids = _repo()._asset_ids(payload)
    if not asset_ids:
        raise CleanroomException(400, "INVALID_REQUEST", "缺少 asset_ids")
    force = bool((payload or {}).get("force"))
    items: list[dict[str, Any]] = []
    first_error: CleanroomException | None = None
    for asset_id in dict.fromkeys(asset_ids):
        try:
            result = media_probe.storyboard_thumbnails(
                asset_id, cache_root=_repo().cache_root_relative(), force=force
            )
        except CleanroomException as exc:
            if first_error is None:
                first_error = exc
            items.append(_storyboard_error_item(asset_id, exc))
            continue
        produced = int(result.get("generated") or 0)
        grid = result.get("storyboard") or {}
        items.append(
            {
                "asset_id": asset_id,
                "status": "generated" if produced else "cached",
                "output": grid.get("image", ""),
                "frames": int(result.get("frames") or 0),
                "frames_generated": int(grid.get("generated") or 0),
                "segment_total": int(result.get("segment_total") or 0),
                "segments_updated": int(result.get("segments_updated") or 0),
            }
        )
    if len(items) == 1 and items[0].get("status") == "failed" and first_error is not None:
        raise first_error
    generated = sum(1 for item in items if item.get("status") == "generated")
    cached = sum(1 for item in items if item.get("status") == "cached")
    failed = sum(1 for item in items if item.get("status") == "failed")
    outputs = [item["output"] for item in items if item.get("output")]
    successful = [item for item in items if item.get("status") != "failed"]
    head = successful[0] if successful else {}
    if successful:
        from gw.asset_registry import repository as registry

        try:
            registry.update_feature("video_storyboard", True)
        except CleanroomException:
            pass
    return {
        "asset_id": head.get("asset_id", ""),
        "output": head.get("output", ""),
        "outputs": outputs,
        "items": items,
        "generated": generated,
        "cached": cached,
        "failed": failed,
        "frames": sum(int(item.get("frames") or 0) for item in items),
        "segments_updated": sum(int(item.get("segments_updated") or 0) for item in items),
        "data_status": "partial" if failed else "ok",
        "data_gaps": ["storyboard_failures_present"] if failed else [],
    }


def run_background_storyboards(payload: dict[str, Any]) -> tuple[str, str]:
    """真实生成分镜并登记为可回读的后台任务（返回稳定 job_id + poll_hint）。"""
    result = generate_storyboards(payload)
    outputs = result.get("outputs") or []
    file_name = Path(outputs[0]).name if outputs else ""
    total = max(1, len(result.get("items") or []))

    def mutate(raw: dict[str, Any]) -> tuple[str, dict[str, Any]]:
        raw["sequence"] = int(raw.get("sequence", 0)) + 1
        job_id = "sjob_%04d" % raw["sequence"]
        record = {
            "job_id": job_id,
            "kind": "storyboards",
            "status": "succeeded",
            "state": "succeeded",
            "progress": {"processed": total, "total": total},
            "result": result,
            "output": result.get("output", ""),
            "output_file": file_name,
            "error": None,
            "created_at": storage.now_iso(),
            "finished_at": storage.now_iso(),
        }
        raw.setdefault("jobs", {})[job_id] = record
        raw["revision"] = int(raw.get("revision") or 1) + 1
        return job_id, dict(record)

    job_id, _ = _repo()._job_state().mutate(mutate)
    return job_id, "/api/asset-thumbnails/jobs/%s" % job_id
