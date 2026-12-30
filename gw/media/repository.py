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

"""Phase 12 A4 媒体处理的真实落盘与外部进程封装。

命名空间：``media_settings``（设置）与 ``media_jobs``（后台任务），经
``core.storage.JsonState`` 原子落盘，重启可恢复。

真实数据源：
- 缩略图/预览：PIL 打开**允许根目录内**的真实素材文件后重采样；
- 波形/转码/抽帧：ffmpeg/ffprobe 真实子进程；
- 远端图片：httpx 真实抓取（带大小上限、超时与 SSRF 防护）。

失败关闭：未配置允许根目录 → 403；ffmpeg/PIL/网络缺失或失败 → 503；
**禁止**伪造 job_id、假 URL 或随机波形。

证据边界：单进程/单实例落盘；多 worker 并发写属部署方职责。
"""

from __future__ import annotations

import contextlib
import hashlib
import ipaddress
import logging
import ntpath
import os
import re
import shutil
import socket
import stat
import subprocess
import threading
import time
import traceback
from collections.abc import Iterable
from concurrent.futures import FIRST_COMPLETED, ThreadPoolExecutor, wait
from contextlib import contextmanager
from datetime import UTC, datetime
from pathlib import Path
from typing import Any, Literal
from urllib.parse import unquote, urlparse, urlsplit
from uuid import uuid4

from gw.core import storage
from gw.core.errors import CleanroomException
from gw.core.ffmpeg_resolver import resolve_ffmpeg_tool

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
#: 允许的内网测试主机（本地 Provider 联调）；其余内网/回环地址一律拒绝。
ALLOWED_INTERNAL_HOSTS = frozenset({"127.0.0.1", "localhost"})
#: 缩略图缓存默认子目录名；设置项 cache_folder 为空时回落到该值。
DEFAULT_CACHE_FOLDER = "god-cache"
#: 缩略图默认输出格式；桌面端 Chromium/WebView2 原生不支持 JXL，默认 WebP 兼容更广。
DEFAULT_THUMBNAIL_FORMAT = "webp"
#: 缓存子目录名必须是单段安全 ASCII，禁止路径分隔符、中文与保留设备名。
_CACHE_FOLDER_PATTERN = re.compile(r"^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$")
#: 视频后缀；预览走 ffmpeg 抽帧而不是 PIL。
_VIDEO_SUFFIXES = frozenset(
    {".mp4", ".mov", ".mkv", ".avi", ".webm", ".m4v", ".flv", ".wmv"}
)
#: 预览缓存命中统计（单进程只读探针，供规模回归与排障读取）。
_PREVIEW_CACHE_LOCK = threading.Lock()
_PREVIEW_CACHE_STATS = {"hit": 0, "miss": 0, "degraded": 0}
_PREVIEW_AUTO_CONDITION = threading.Condition(threading.RLock())
_PREVIEW_AUTO_THREAD: threading.Thread | None = None
_PREVIEW_AUTO_STOP = False
_PREVIEW_AUTO_PENDING = False
_PREVIEW_AUTO_INDEX_JOBS: Any = None
_PREVIEW_AUTO_LAST_ACTIVITY = time.monotonic()
_PREVIEW_AUTO_ACTIVE_REQUESTS = 0
_PREVIEW_AUTO_MANUAL_WORK = 0
_PREVIEW_AUTO_IDLE_SECONDS = 2.0
_PREVIEW_AUTO_LOG = logging.getLogger("gw.media.preview_auto")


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
    path = resolve_ffmpeg_tool(name).path
    if not path:
        _unavailable(
            "/api/media", "FFMPEG_NOT_AVAILABLE", f"未找到 {name}，媒体处理能力不可用"
        )
    return path


def _run(args: list[str], timeout: int = FFMPEG_TIMEOUT) -> subprocess.CompletedProcess:
    try:
        return subprocess.run(args, capture_output=True, timeout=timeout, check=False)  # noqa: S603  # 仅以参数列表调用受控本地工具，不启用 shell 解析
    except (OSError, subprocess.TimeoutExpired):
        _unavailable("/api/media", "MEDIA_PROCESS_FAILED", "媒体处理进程执行失败")


# ---------------------------------------------------------------------------
# 设置
# ---------------------------------------------------------------------------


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


# ---------------------------------------------------------------------------
# 素材定位（必须经允许根目录）
# ---------------------------------------------------------------------------


def _pil():
    """延迟导入 PIL；未安装返回 None（调用方据此失败关闭）。"""
    try:
        from PIL import Image  # type: ignore
    except Exception:
        return None
    return Image


def _registry_path(asset_id: str) -> Path:
    """从素材注册表取真实本地文件；不存在即失败关闭，绝不编造。"""
    from gw.asset_registry import repository as asset_repo

    path = asset_repo.media_file(asset_id)
    if path is None:
        _unavailable("/api/media", "MEDIA_NOT_AVAILABLE", "该素材没有可读取的本地文件")
    return path


_CONTROLLED_PREVIEW_ASSET_URL_RE = re.compile(
    r"^/api/asset-registry/assets/([^/]+)/media$"
)


def _extract_controlled_url_asset_id(raw_url: str) -> str:
    """从旧版受控站内相对媒体地址提取 asset_id；严禁外部/内网 URL 或越界路径。"""
    text = str(raw_url or "").strip()
    if not text:
        return ""
    if (
        not text.startswith("/")
        or text.startswith("//")
        or "\\" in text
        or "%5c" in text.lower()
        or any(ord(ch) < 32 for ch in text)
    ):
        raise CleanroomException(
            400, "INVALID_REQUEST", "url 仅接受受控站内相对路径，禁止外部或非法地址"
        )
    parsed = urlsplit(text)
    if parsed.scheme or parsed.netloc:
        raise CleanroomException(
            400, "INVALID_REQUEST", "url 仅接受受控站内相对路径，禁止外部或非法地址"
        )
    match = _CONTROLLED_PREVIEW_ASSET_URL_RE.fullmatch(parsed.path)
    if not match:
        raise CleanroomException(
            400, "INVALID_REQUEST", "url 不在受控媒体路径前缀内"
        )
    asset_id = unquote(match.group(1)).strip()
    if (
        not asset_id
        or asset_id in (".", "..")
        or "/" in asset_id
        or "\\" in asset_id
        or "\x00" in asset_id
    ):
        raise CleanroomException(400, "INVALID_REQUEST", "url 中的素材标识无效")
    return asset_id


def normalize_controlled_preview_url(payload: dict[str, Any]) -> dict[str, Any]:
    """将受控站内相对 url= 参数安全归一化为 asset_id，复用既有缓存键与白名单校验。"""
    if not payload or any(
        payload.get(key)
        for key in ("asset_id", "path", "inbox_file", "collect_inbox_file")
    ):
        return payload
    raw_url = str(payload.get("url") or "").strip()
    if not raw_url:
        return payload
    asset_id = _extract_controlled_url_asset_id(raw_url)
    normalized = dict(payload)
    normalized.pop("url", None)
    normalized["asset_id"] = asset_id
    return normalized


def _resolve_input(payload: dict[str, Any]) -> Path:
    """解析输入：优先收集箱受控身份，其次 asset_id（走注册表），再次受控相对 url=，最后显式 path（必须落在允许根目录内）。

    内部调用方可传 ``_resolved_path``（PATH 对象，HTTP JSON 无法构造）跳过注册表
    回查：全库预热每项都要出图，重复 load 整份 asset_registry.json 会成为主要
    串行开销。该快路径仍要求文件真实存在，语义与注册表解析一致。
    """
    prepared = (payload or {}).get("_resolved_path")
    if isinstance(prepared, Path) and prepared.is_file():
        return prepared
    # 【QIN-588】收集箱身份的受控解析：客户端只能携带服务端下发的相对路径参数，
    # 由收集箱模块按边界（根内、非软链接、主体分账）解析；显式携带受控参数时不
    # 回落 asset_id/path，避免组合绕过。
    if any(key in (payload or {}) for key in ("inbox_file", "collect_inbox_file")):
        from gw.asset_library import inbox

        resolved = inbox.resolve_preview_request(payload)
        if resolved is not None:
            return resolved
        raise CleanroomException(404, "FILE_NOT_FOUND", "收集箱文件不存在或不可访问")
    asset_id = str((payload or {}).get("asset_id") or "").strip()
    if asset_id:
        return _registry_path(asset_id)
    raw_url = str((payload or {}).get("url") or "").strip()
    if raw_url:
        return _registry_path(_extract_controlled_url_asset_id(raw_url))
    raw_path = str((payload or {}).get("path") or "").strip()
    if not raw_path:
        raise CleanroomException(400, "INVALID_REQUEST", "缺少 asset_id 或 path")
    if str((payload or {}).get("path_root_type") or "").strip() == storage.PATH_ROOT_TYPE_PROJECT_WORKSPACE:
        pid = str((payload or {}).get("project_id") or "").strip()
        if not pid:
            raise CleanroomException(400, "INVALID_REQUEST", "project_workspace 相对路径解析缺少 project_id")
        return storage.resolve_project_workspace_relative_path(
            pid,
            raw_path,
            must_exist=True,
        )
    path = storage.resolve_request_path(
        raw_path, root_id=str((payload or {}).get("root_id") or "").strip() or None
    )
    if not path.is_file():
        raise CleanroomException(404, "FILE_NOT_FOUND", "目标文件不存在或不可访问")
    return path


def _output_dir(kind: str) -> Path:
    relative = "media_output/" + kind
    out = storage.resolve_output_directory(relative, must_exist=False)
    out.mkdir(parents=True, exist_ok=True)
    return storage.resolve_output_directory(relative)


def _cache_folder_name(settings: dict[str, Any]) -> str:
    """解析设置里的缓存子目录名；非法即失败关闭，不静默回退。"""
    raw = str((settings or {}).get("cache_folder") or "").strip() or DEFAULT_CACHE_FOLDER
    if not _CACHE_FOLDER_PATTERN.fullmatch(raw):
        raise CleanroomException(
            400,
            "INVALID_CACHE_FOLDER",
            "缓存目录名只接受字母、数字、点、下划线与连字符，且不超过 64 个字符",
        )
    return raw


def _cache_directory_not_allowed(exc: CleanroomException) -> CleanroomException:
    """把通用路径准入错误翻译成缓存场景专用码（QIN-515 AC3）。

    不回显调用方原始路径；前端用自己手上的目录文案说清「写哪里失败、为什么」。
    """
    if exc.code == "LOCAL_FILE_ACCESS_NOT_ADMITTED":
        message = "尚未配置允许根目录，缓存无法写入所选目录；请管理员先在 设置 › 允许根 登记该目录"
    else:
        message = "所选缓存目录不在允许根目录内，缓存无法写入；请管理员把该目录加入允许根后重试"
    translated = CleanroomException(403, "CACHE_DIRECTORY_NOT_ALLOWED", message)
    translated.__cause__ = exc
    return translated


def _custom_cache_directory(settings: dict[str, Any], folder: str) -> tuple[str, Path]:
    """指定目录模式的真实落盘位置：``<所选目录>/<cache_folder>``（必须在允许根内）。"""
    directory = str((settings or {}).get("directory") or "").strip()
    if not directory:
        raise CleanroomException(
            400, "INVALID_CACHE_DIRECTORY", "指定缓存目录模式必须提供目录"
        )
    try:
        root = storage.resolve_within_roots(directory)
    except CleanroomException as exc:
        raise _cache_directory_not_allowed(exc) from exc
    if not root.is_dir():
        raise CleanroomException(
            404, "CACHE_DIRECTORY_NOT_FOUND", "指定缓存目录不存在或不是目录"
        )
    try:
        # cache_folder 已通过单段 ASCII 校验，拼接后仍是根内固定一层子目录。
        target = storage.resolve_cache_write_directory(str(root / folder))
    except CleanroomException as exc:
        if exc.code in ("PATH_OUTSIDE_ALLOWED_ROOTS", "LOCAL_FILE_ACCESS_NOT_ADMITTED"):
            raise _cache_directory_not_allowed(exc) from exc
        raise
    return storage.relative_display(target), target


# 缓存目录解析 + 建目录必须串行：Windows 上并发 mkdir 与 resolve 会撞出
# OSError（目录正在创建时 lstat/resolve 失败），预热线程池一并发就会丢项。
_CACHE_DIRECTORY_LOCK = threading.RLock()


def resolve_cache_directory(
    settings: dict[str, Any], source: Path
) -> tuple[str, Path]:
    """缓存目录唯一解析入口（生成 / 预览 / 删除共用，QIN-515 单一口径）。

    - ``mode=source``：受管数据目录 ``media_output/<cache_folder>/<源目录分桶>``；
    - ``mode=custom``：用户所选允许根内 ``<所选目录>/<cache_folder>``，真实写入。

    返回 ``(脱敏展示路径, 真实目录)``；越界一律失败关闭，磁盘零写入。
    解析与建目录在进程内串行，避免并发首次访问同一分桶时的目录创建竞态。
    """
    with _CACHE_DIRECTORY_LOCK:
        return _resolve_cache_directory_locked(settings, source)


def _resolve_cache_directory_locked(
    settings: dict[str, Any], source: Path
) -> tuple[str, Path]:
    folder = _cache_folder_name(settings)
    mode = str((settings or {}).get("mode") or "source")
    if mode == "custom":
        return _custom_cache_directory(settings, folder)
    relative = f"{cache_root_relative()}/{storage.root_identity_id(source.parent)}"
    directory = storage.resolve_output_directory(relative, must_exist=False)
    directory.mkdir(parents=True, exist_ok=True)
    return relative, storage.resolve_output_directory(relative)


def cache_root_relative() -> str:
    """受管缓存根相对路径（``media_output/<cache_folder>``）。

    缩略图、预览与视频分镜共用同一口径：换缓存目录名时全部产物一起换根，
    不允许各模块自行推导缓存位置。
    """
    return "media_output/" + _cache_folder_name(get_thumbnail_settings())


# ---------------------------------------------------------------------------
# 缓存目录切换：旧缓存迁移 / 删除（QIN-515 切换确认弹窗）
# ---------------------------------------------------------------------------

CACHE_SWITCH_ACTIONS = ("migrate", "delete", "keep")


def cache_root_path(settings: dict[str, Any]) -> Path:
    """缓存根目录（不按素材源分桶），用于整棵缓存树的迁移与清理。

    - ``mode=source`` → 受管 ``media_output/<cache_folder>``；
    - ``mode=custom`` → ``<所选目录>/<cache_folder>``（必须仍在允许根内）。
    """
    folder = _cache_folder_name(settings)
    if str((settings or {}).get("mode") or "source") == "custom":
        return _custom_cache_directory(settings, folder)[1]
    return storage.resolve_output_directory(
        "media_output/" + folder, must_exist=False
    )


def is_cache_artifact_name(name: str) -> bool:
    """缓存产物文件名判定：迁移与清理只碰这些，绝不动素材、代理与转码产物。"""
    from gw.asset_registry import media_probe

    if media_probe.is_storyboard_cache_name(name):
        return True
    # 扩展名随 QIN-513 的 format 设置变化：png(.jpg.png) / jxl / webp，视频预览为 .frame.jpg。
    return name.endswith((".jpg.png", ".jxl", ".webp", ".frame.jpg"))


#: 预览缓存分类（QIN-525：删除缓存弹窗按此勾选；``all`` 为并集，不落盘为类别）。
PREVIEW_CACHE_CATEGORIES = ("image", "video", "storyboard", "other")


def cache_artifact_category(name: str) -> str:
    """把缓存产物文件名归到删除弹窗的四个类别；未知产物归 ``other``。"""
    from gw.asset_registry import media_probe

    if media_probe.is_storyboard_cache_name(name):
        return "storyboard"
    if name.endswith(".frame.jpg"):
        return "video"
    if name.endswith((".jpg.png", ".jxl", ".webp")):
        return "image"
    return "other"


def _cache_artifact_key(name: str) -> str:
    """从缓存文件名还原素材标识，用于「已缓存素材数」去重。

    预览缓存为 ``<key>-w0256-<identity>.<ext>``，预生成缩略图为
    ``<asset_id>-w0256.<ext>``；两者都以 ``-w####`` 分界，取前缀即可。
    """
    match = re.match(r"^(?P<key>.+?)-w\d{4}", name)
    if match:
        return match.group("key")
    return name.split(".", 1)[0]


def _iter_cache_artifacts(root: Path) -> list[Path]:
    if not root.is_dir():
        return []
    return sorted(
        child
        for child in root.rglob("*")
        if child.is_file() and is_cache_artifact_name(child.name)
    )


def _prune_empty_dirs(root: Path) -> None:
    """自底向上清理空目录；非空或权限不足一律跳过，不误删内容。"""
    if not root.is_dir():
        return
    for child in sorted(
        (item for item in root.rglob("*") if item.is_dir()),
        key=lambda item: len(item.parts),
        reverse=True,
    ):
        try:
            child.rmdir()
        except OSError:
            continue
    try:
        root.rmdir()
    except OSError:
        return


def _move_cache_artifacts(old_root: Path, new_root: Path) -> tuple[int, int]:
    """把旧缓存树按相对路径搬到新根；目标已存在则保留目标，返回 (迁移, 跳过)。"""
    moved = skipped = 0
    for path in _iter_cache_artifacts(old_root):
        target = new_root / path.relative_to(old_root)
        if target.exists():
            skipped += 1
            continue
        try:
            target.parent.mkdir(parents=True, exist_ok=True)
            shutil.move(str(path), str(target))
            moved += 1
        except OSError:
            skipped += 1
    return moved, skipped


def _delete_cache_artifacts(old_root: Path) -> int:
    removed = 0
    for path in _iter_cache_artifacts(old_root):
        try:
            path.unlink()
            removed += 1
        except OSError:
            continue
    return removed


def _cache_roots_overlap(old_root: Path, new_root: Path) -> bool:
    try:
        old = old_root.resolve()
        new = new_root.resolve()
    except OSError:
        return False
    return old in new.parents or new in old.parents


def switch_thumbnail_cache(payload: dict[str, Any]) -> dict[str, Any]:
    """切换缩略图缓存目录，并按 ``cache_action`` 处理旧缓存。

    ``migrate`` 迁移、``delete`` 删除、``keep`` 保留；新目录越界或不存在时
    失败关闭且不改动设置（磁盘零写入）。旧目录已不可准入时只切换不清理，
    用 ``cache_retained`` 告知调用方旧缓存仍在原处。
    """
    action = str(payload.get("cache_action") or "keep")
    if action not in CACHE_SWITCH_ACTIONS:
        raise CleanroomException(
            400,
            "INVALID_CACHE_ACTION",
            "cache_action 只接受 migrate / delete / keep",
        )
    current = get_thumbnail_settings()
    target = dict(current)
    for key in ("mode", "directory", "cache_folder"):
        if payload.get(key) is not None:
            target[key] = str(payload.get(key))
    if str(target.get("mode")) not in ("source", "custom"):
        raise CleanroomException(400, "INVALID_REQUEST", "mode 只接受 source/custom")

    # 先解析新根：越界/不存在在这里失败关闭，设置与磁盘都不会被改动。
    new_root = cache_root_path(target)
    try:
        old_root: Path | None = cache_root_path(current)
    except CleanroomException:
        # 旧目录已移出允许根：不越界清理，只切换并如实回报。
        old_root = None

    moved = deleted = skipped = 0
    retained = False
    if action != "keep" and old_root is not None and old_root != new_root:
        if _cache_roots_overlap(old_root, new_root):
            raise CleanroomException(
                400,
                "CACHE_DIRECTORY_OVERLAP",
                "新旧缓存目录互相包含，无法迁移或清理；请选择互不包含的目录",
            )
        if action == "migrate":
            moved, skipped = _move_cache_artifacts(old_root, new_root)
        else:
            deleted = _delete_cache_artifacts(old_root)
        _prune_empty_dirs(old_root)
    elif action != "keep" and old_root is None:
        retained = True

    data = patch_thumbnail_settings(
        {
            "mode": target.get("mode"),
            "directory": target.get("directory") or "",
            "cache_folder": target.get("cache_folder"),
        }
    )
    return {
        **data,
        "cache_action": action,
        "cache_moved": moved,
        "cache_deleted": deleted,
        "cache_skipped": skipped,
        "cache_retained": retained,
    }


def _cache_is_fresh(target: Path, source: Path) -> bool:
    """缓存是否可直接复用：存在且不早于源文件修改时间。

    asset_id 命名不含源身份（既有契约按 id 唯一），因此用 mtime 判定过期，
    源文件被替换后自动重算，不返回过期图。
    """
    try:
        return target.is_file() and target.stat().st_mtime_ns >= source.stat().st_mtime_ns
    except OSError:
        return False


def _mime(path: Path) -> str:
    return MIME_BY_SUFFIX.get(path.suffix.lower(), "application/octet-stream")


# ---------------------------------------------------------------------------
# 缩略图与预览（PIL 真实重采样）
# ---------------------------------------------------------------------------


ThumbnailFormat = Literal["jxl", "webp"]
MAX_THUMBNAIL_BYTES = 15 * 1024


def _decode_jxl_source(path: Path) -> bytes:
    ffmpeg = resolve_ffmpeg_tool("ffmpeg").path
    if ffmpeg:
        try:
            result = subprocess.run(  # noqa: S603  # 仅以参数列表调用受控本地工具，不启用 shell 解析
                [
                    ffmpeg,
                    "-hide_banner",
                    "-loglevel",
                    "error",
                    "-threads",
                    "1",
                    "-i",
                    str(path),
                    "-frames:v",
                    "1",
                    "-f",
                    "image2pipe",
                    "-vcodec",
                    "png",
                    "pipe:1",
                ],
                capture_output=True,
                timeout=FFMPEG_TIMEOUT,
                check=False,
            )
            if result.returncode == 0 and result.stdout:
                return result.stdout
        except (OSError, subprocess.TimeoutExpired):
            pass

    # 若安装环境无 ffmpeg 或其未编入 libjxl，复用官方 libjxl 工具链 djxl 解码。
    import tempfile

    from gw.core import jxl_tool

    djxl, _ = jxl_tool._find_tool("djxl")
    if djxl:
        try:
            with tempfile.TemporaryDirectory() as tmp:
                out_png = Path(tmp) / "decoded.png"
                result = subprocess.run(  # noqa: S603  # 仅以参数列表调用受控本地工具，不启用 shell 解析
                    [djxl, str(path), str(out_png)],
                    capture_output=True,
                    timeout=FFMPEG_TIMEOUT,
                    check=False,
                )
                if result.returncode == 0 and out_png.is_file():
                    decoded = out_png.read_bytes()
                    if decoded:
                        return decoded
        except (OSError, subprocess.TimeoutExpired):
            pass

    _unavailable("/api/media", "JXL_DECODE_FAILED", "JXL 素材解码失败")
    raise RuntimeError("unreachable")


def _encode_jxl_thumbnail(png_bytes: bytes) -> bytes:
    ffmpeg = _tool("ffmpeg")
    result_bytes = b""
    for distance in (2.0, 3.0, 4.0, 5.0, 7.0, 10.0, 13.0, 15.0):
        try:
            result = subprocess.run(  # noqa: S603  # 仅以参数列表调用受控本地工具，不启用 shell 解析
                [
                    ffmpeg,
                    "-hide_banner",
                    "-loglevel",
                    "error",
                    "-threads",
                    "1",
                    "-f",
                    "image2pipe",
                    "-vcodec",
                    "png",
                    "-i",
                    "pipe:0",
                    "-frames:v",
                    "1",
                    "-c:v",
                    "libjxl",
                    "-distance",
                    str(distance),
                    "-effort",
                    "4",
                    "-f",
                    "image2pipe",
                    "pipe:1",
                ],
                input=png_bytes,
                capture_output=True,
                timeout=FFMPEG_TIMEOUT,
                check=False,
            )
        except (OSError, subprocess.TimeoutExpired):
            _unavailable(
                "/api/media", "JXL_ENCODING_FAILED", "JXL 缩略图编码失败"
            )
        if result.returncode != 0 or not result.stdout:
            _unavailable("/api/media", "JXL_ENCODING_FAILED", "JXL 缩略图编码失败")
        result_bytes = result.stdout
        if len(result_bytes) <= MAX_THUMBNAIL_BYTES:
            return result_bytes
    return result_bytes


#: QIN-525：缩略图渲染分派。位图走 PIL 重采样，视频抽帧，音频画真实包络，
#: 字体渲染样张，文档 / Office / 3D / 未知后缀统一绘制类型占位图。
_AUDIO_SUFFIXES = frozenset({".mp3", ".wav", ".flac", ".aac", ".ogg", ".m4a"})
_FONT_SUFFIXES = frozenset({".ttf", ".otf", ".ttc", ".otc", ".woff", ".woff2"})
_DOCUMENT_SUFFIXES = frozenset(
    {
        ".pdf", ".doc", ".docx", ".xls", ".xlsx", ".ppt", ".pptx",
        ".txt", ".md", ".json", ".csv", ".rtf", ".epub", ".srt", ".ass",
    }
)
_MODEL_SUFFIXES = frozenset(
    {".obj", ".fbx", ".glb", ".gltf", ".stl", ".blend", ".usd", ".usdz"}
)
_RENDER_KIND_LABELS = {
    "audio": "音频",
    "font": "字体",
    "model": "3D",
    "document": "文档",
    "other": "文件",
}
_PLACEHOLDER_BG = (20, 16, 12)
_PLACEHOLDER_FG = (232, 226, 214)
_PLACEHOLDER_ACCENT = (201, 162, 39)
_PLACEHOLDER_MUTED = (138, 130, 118)


def _preview_render_kind(path: Path) -> str:
    """判定缩略图渲染路径；未知后缀仍按位图尝试，失败时由调用方降级占位图。"""
    suffix = path.suffix.lower()
    if suffix in _VIDEO_SUFFIXES:
        return "video"
    if suffix in _AUDIO_SUFFIXES:
        return "audio"
    if suffix in _FONT_SUFFIXES:
        return "font"
    if suffix in _MODEL_SUFFIXES:
        return "model"
    if suffix in _DOCUMENT_SUFFIXES:
        return "document"
    return "image"


def _vendor_font(size: int):
    """加载仓库白名单中文字体；缺失或加载失败返回 None，由调用方回落默认字体。"""
    try:
        from PIL import ImageFont  # type: ignore
    except Exception:
        return None

    root = Path(__file__).resolve().parents[2]
    for name in ("SourceHanSansCN-Medium.otf", "SourceHanSansCN-Normal.otf"):
        candidate = root / "web" / "vendor" / "fonts" / name
        if not candidate.is_file():
            continue
        with contextlib.suppress(Exception):  # 字体加载失败则尝试下一候选字体
            return ImageFont.truetype(str(candidate), size)
    return None


def _image_font(size: int):
    """优先白名单中文字体，缺失时用 Pillow 默认字体，保证占位图永远能画出来。"""
    from PIL import ImageFont  # type: ignore

    font = _vendor_font(size)
    if font is not None:
        return font
    try:
        return ImageFont.load_default(size)
    except TypeError:
        return ImageFont.load_default()


def _encode_derived_image(image, image_format: str) -> bytes:
    """把派生预览图编码为目标缓存格式，沿用位图缩略图的体积上限策略。"""
    import io as _io

    if image_format == "webp":
        buffer = _io.BytesIO()
        for quality in (72, 60, 48, 36, 28, 24):
            buffer = _io.BytesIO()
            image.save(buffer, format="WEBP", quality=quality, method=6)
            if buffer.tell() <= MAX_THUMBNAIL_BYTES or quality == 24:
                break
        return buffer.getvalue()
    buffer = _io.BytesIO()
    image.save(buffer, format="PNG")
    if image_format == "jxl":
        return _encode_jxl_thumbnail(buffer.getvalue())
    return buffer.getvalue()


def _draw_centered_text(draw, text: str, font, fill, center_x: float, top: float) -> float:
    """按中心线绘制一行文本，返回该行底部坐标；不依赖字体的固定行高。"""
    try:
        left, top_box, right, bottom_box = draw.textbbox((0, 0), text, font=font)
    except Exception:
        return top
    draw.text(
        (center_x - (right - left) / 2 - left, top - top_box),
        text,
        font=font,
        fill=fill,
    )
    return top + (bottom_box - top_box)


def _placeholder_thumbnail_bytes(
    path: Path, width: int, image_format: str, render_kind: str
) -> bytes:
    """绘制类型占位图：扩展名徽标 + 文件名 + 类型标签，离线也能辨认素材。"""
    Image = _pil()
    if Image is None:
        _unavailable("/api/media", "PIL_NOT_AVAILABLE", "未安装 PIL，缩略图能力不可用")
    from PIL import ImageDraw  # type: ignore

    side = max(64, min(2048, int(width)))
    image = Image.new("RGB", (side, side), _PLACEHOLDER_BG)
    draw = ImageDraw.Draw(image)
    inset = max(3, side // 28)
    draw.rectangle(
        (inset, inset, side - inset, side - inset),
        outline=_PLACEHOLDER_ACCENT,
        width=max(1, side // 160),
    )

    extension = path.suffix.lower().lstrip(".").upper()
    badge = extension if extension and len(extension) <= 6 else _RENDER_KIND_LABELS.get(
        render_kind, "文件"
    )
    badge_font = _image_font(max(16, int(side * 0.24)))
    label_font = _image_font(max(9, side // 22))
    caption_font = _image_font(max(8, side // 26))

    center_x = side / 2
    badge_bottom = _draw_centered_text(
        draw, badge, badge_font, _PLACEHOLDER_ACCENT, center_x, side * 0.32
    )
    kind_label = _RENDER_KIND_LABELS.get(render_kind, "文件")
    label_bottom = _draw_centered_text(
        draw, kind_label, label_font, _PLACEHOLDER_FG, center_x, badge_bottom + side * 0.04
    )

    name = path.name or path.stem
    if len(name) > 24:
        name = name[:23] + "…"
    _draw_centered_text(
        draw, name, caption_font, _PLACEHOLDER_MUTED, center_x, label_bottom + side * 0.05
    )
    return _encode_derived_image(image.convert("RGBA"), image_format)


def _font_sample_thumbnail_bytes(path: Path, width: int, image_format: str) -> bytes:
    """渲染字体样张：用被预览字体本身绘制字形，加载失败时降级占位图。"""
    Image = _pil()
    if Image is None:
        _unavailable("/api/media", "PIL_NOT_AVAILABLE", "未安装 PIL，缩略图能力不可用")
    from PIL import ImageDraw, ImageFont  # type: ignore

    side = max(64, min(2048, int(width)))
    try:
        sample_font = ImageFont.truetype(str(path), int(side * 0.3))
    except Exception:
        return _placeholder_thumbnail_bytes(path, width, image_format, "font")

    image = Image.new("RGB", (side, side), _PLACEHOLDER_BG)
    draw = ImageDraw.Draw(image)
    inset = max(3, side // 28)
    draw.rectangle(
        (inset, inset, side - inset, side - inset),
        outline=_PLACEHOLDER_ACCENT,
        width=max(1, side // 160),
    )
    caption_font = _image_font(max(8, side // 26))
    center_x = side / 2
    # Pillow 缺字时绘制 .notdef；只展示字体真实支持的样例。
    try:
        missing = sample_font.getmask("\U0010ffff")
        missing_signature = (missing.size, bytes(missing))
    except (OSError, ValueError):
        return _placeholder_thumbnail_bytes(path, width, image_format, "font")

    def supported(text: str) -> bool:
        return all(
            (lambda mask: (mask.size, bytes(mask)) != missing_signature)(sample_font.getmask(char))
            for char in text
        )

    lines = [text for text in ("Aa", "永字八法") if supported(text)]
    if not lines:
        lines = [char for char in "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789" if supported(char)][:4]
        lines = ["".join(lines)] if lines else []
    if not lines:
        return _placeholder_thumbnail_bytes(path, width, image_format, "font")
    sample_bottom = side * 0.2
    for line in lines:
        # 横向字样按卡片宽度缩小，避免四个中文字被两边裁切。
        line_width = sample_font.getlength(line)
        line_font = sample_font
        if line_width > side * 0.82:
            size = max(1, int(sample_font.size * side * 0.82 / line_width))
            line_font = sample_font.font_variant(size=size)
        sample_bottom = _draw_centered_text(
            draw, line, line_font, _PLACEHOLDER_FG, center_x, sample_bottom
        ) + side * 0.02
    name = path.stem
    if len(name) > 22:
        name = name[:21] + "…"
    _draw_centered_text(
        draw, name, caption_font, _PLACEHOLDER_MUTED, center_x, sample_bottom + side * 0.05
    )
    return _encode_derived_image(image.convert("RGBA"), image_format)


def _audio_waveform_thumbnail_bytes(path: Path, width: int, image_format: str) -> bytes:
    """把真实 PCM 包络画成波形缩略图；解码失败时由调用方降级占位图。"""
    Image = _pil()
    if Image is None:
        _unavailable("/api/media", "PIL_NOT_AVAILABLE", "未安装 PIL，缩略图能力不可用")
    from PIL import ImageDraw  # type: ignore

    buckets, _duration = _pcm_envelope(path)
    side = max(64, min(2048, int(width)))
    image = Image.new("RGB", (side, side), _PLACEHOLDER_BG)
    draw = ImageDraw.Draw(image)
    center_y = side / 2
    draw.line((0, center_y, side, center_y), fill=_PLACEHOLDER_MUTED, width=1)

    count = len(buckets)
    if count:
        step = side / float(count)
        half = side * 0.36
        for index, (minimum, maximum) in enumerate(buckets):
            x = int(index * step)
            draw.line(
                (x, center_y - maximum * half, x, center_y - minimum * half),
                fill=_PLACEHOLDER_ACCENT,
                width=max(1, int(step)),
            )

    caption_font = _image_font(max(8, side // 26))
    name = path.name
    if len(name) > 24:
        name = name[:23] + "…"
    _draw_centered_text(
        draw, name, caption_font, _PLACEHOLDER_MUTED, side / 2, side * 0.88
    )
    return _encode_derived_image(image.convert("RGBA"), image_format)


def _derived_thumbnail_bytes(
    path: Path, width: int, image_format: str, render_kind: str
) -> bytes:
    """非位图素材的派生预览：音频波形 / 字体样张 / 其余类型占位图。"""
    if render_kind == "audio":
        with contextlib.suppress(Exception):  # 音频波形生成失败时回退通用占位图
            return _audio_waveform_thumbnail_bytes(path, width, image_format)
    if render_kind == "font":
        return _font_sample_thumbnail_bytes(path, width, image_format)
    return _placeholder_thumbnail_bytes(path, width, image_format, render_kind)


def _thumbnail_bytes(
    path: Path, width: int, image_format: Literal["png", "jxl", "webp"] = "png"
) -> bytes:
    render_kind = _preview_render_kind(path)
    if render_kind != "image":
        return _derived_thumbnail_bytes(path, width, image_format, render_kind)
    Image = _pil()
    if Image is None:
        _unavailable("/api/media", "PIL_NOT_AVAILABLE", "未安装 PIL，缩略图能力不可用")
    import io as _io

    try:
        try:
            image_source = Image.open(path)
        except Exception:
            if path.suffix.lower() != ".jxl":
                raise
            image_source = Image.open(_io.BytesIO(_decode_jxl_source(path)))
        with image_source as image:
            # 缩略图只要 256px：让 JPEG 解码器直接以 1/2、1/4、1/8 尺度出图，
            # 大图可省一个数量级的解码时间（PNG 不支持 draft，按原样解码）。
            with contextlib.suppress(Exception):  # draft 只是加速，失败就按原尺寸解码
                image.draft("RGB", (max(1, int(width)), max(1, int(width))))
            # 只有源本身带透明通道才保留 alpha；把不透明大图转 RGBA 会白白放大
            # 内存带宽，实测占单张耗时的三成以上。
            keep_alpha = image.mode in ("RGBA", "LA", "PA") or (
                image.mode == "P" and "transparency" in image.info
            )
            # 已经是目标通道数就别再复制一份：convert("RGB") 对 RGB 源也是一次
            # 全图拷贝（3MB 图约 3ms），全库预热里乘 300 多项就是一整秒核时。
            target_mode = "RGBA" if keep_alpha else "RGB"
            if image.mode != target_mode:
                image = image.convert(target_mode)
            ratio = max(1, int(width)) / float(image.width or 1)
            height = max(1, int(round(image.height * ratio)))
            resized = image.resize((max(1, int(width)), height))
            buffer = _io.BytesIO()
            if image_format == "webp":
                # 缩略图场景采用 method=2 与精简档位，避免大图 7 轮反复编码拖慢冷出图。
                for quality in (68, 48, 32, 24):
                    buffer = _io.BytesIO()
                    resized.save(buffer, format="WEBP", quality=quality, method=2)
                    if buffer.tell() <= MAX_THUMBNAIL_BYTES or quality == 24:
                        result_bytes = buffer.getvalue()
                        break
            elif image_format == "jxl":
                resized.save(buffer, format="PNG")
                result_bytes = _encode_jxl_thumbnail(buffer.getvalue())
            else:
                resized.save(buffer, format="PNG")
                return buffer.getvalue()

            while len(result_bytes) > MAX_THUMBNAIL_BYTES:
                scale = min(
                    0.9,
                    (MAX_THUMBNAIL_BYTES / len(result_bytes)) ** 0.5 * 0.9,
                )
                reduced_width = max(1, int(resized.width * scale))
                reduced_height = max(1, int(resized.height * scale))
                if (reduced_width, reduced_height) == resized.size:
                    if resized.width >= resized.height and resized.width > 1:
                        reduced_width -= 1
                    elif resized.height > 1:
                        reduced_height -= 1
                    else:
                        _unavailable(
                            "/api/media",
                            "THUMBNAIL_SIZE_LIMIT",
                            "缩略图无法压缩至 15 KiB 以内",
                        )
                resized = resized.resize((reduced_width, reduced_height))
                if image_format == "webp":
                    buffer = _io.BytesIO()
                    resized.save(buffer, format="WEBP", quality=24, method=2)
                    result_bytes = buffer.getvalue()
                else:
                    buffer = _io.BytesIO()
                    resized.save(buffer, format="PNG")
                    result_bytes = _encode_jxl_thumbnail(buffer.getvalue())
            return result_bytes
    except CleanroomException:
        raise
    except Exception:
        # 后缀像图片但实际解码失败（损坏文件、伪装扩展名）：降级类型占位图，
        # 不让全库预热因为单个坏文件记一条失败。
        try:
            return _placeholder_thumbnail_bytes(path, width, image_format, "other")
        except CleanroomException:
            raise
        except Exception:
            _unavailable("/api/media", "THUMBNAIL_FAILED", "无法把该文件解码为图片")


def _thumbnail_key(asset_id: str, path: Path) -> str:
    """派生文件名 key：有 asset_id 用其身份，否则退化为源文件身份摘要。"""
    key = str(asset_id or "").strip()
    if key:
        return key
    stat = path.stat()
    identity = "|".join(
        (storage.relative_display(path), str(stat.st_size), str(stat.st_mtime_ns))
    )
    return "media-" + hashlib.sha256(identity.encode("utf-8")).hexdigest()[:16]


def _generate_one_thumbnail(
    asset_id: str,
    payload: dict[str, Any],
    settings: dict[str, Any],
    *,
    width: int,
    replace_existing: bool,
) -> dict[str, Any]:
    """生成或复用单个缩略图，返回真实状态项（不抛批量级异常）。"""
    path = _registry_path(asset_id) if asset_id else _resolve_input(payload)
    key = _thumbnail_key(asset_id, path)
    cache_label, directory = resolve_cache_directory(settings, path)
    image_format = _thumbnail_format(settings)
    name = _thumbnail_filename(
        key,
        width=width if key.startswith("media-") else None,
        image_format=image_format,
    )
    relative = cache_label + "/" + name
    # 目录已由唯一解析入口校验（source 走受管产物根，custom 走允许根内真实目录）。
    target = directory / name
    item: dict[str, Any] = {
        "asset_id": asset_id,
        "source": storage.relative_display(path),
        "output": relative,
        "width": width,
        "format": image_format,
    }
    if not replace_existing and _cache_is_fresh(target, path):
        item.update({"status": "cached", "bytes": target.stat().st_size})
        return item
    data = _thumbnail_bytes(path, width, image_format=image_format)
    _atomic_write_bytes(target, data, durable=False)
    item.update({"status": "generated", "bytes": len(data)})
    return item


def _resolved_thumbnail_width(payload: dict[str, Any]) -> int:
    width = int((payload or {}).get("width") or 256)
    return max(64, min(2048, width))


def _thumbnail_error_item(asset_id: str, exc: CleanroomException) -> dict[str, Any]:
    return {
        "asset_id": asset_id,
        "status": "failed",
        "error": {"code": exc.code, "message": exc.message},
    }


def generate_thumbnail(payload: dict[str, Any]) -> dict[str, Any]:
    """真实生成缩略图并落盘，支持单条与批量（asset_ids）。

    批量时逐项处理并返回真实计数；单项失败不中断整批，也不伪装成功。
    单条调用保持既有失败关闭语义：失败直接抛出原异常。
    """
    settings = get_thumbnail_settings()
    width = _resolved_thumbnail_width(payload)
    replace_existing = bool((payload or {}).get("replace_existing"))
    transcode_videos = bool((payload or {}).get("transcode_videos"))
    asset_ids = _asset_ids(payload)
    items: list[dict[str, Any]] = []
    first_error: CleanroomException | None = None
    for asset_id in asset_ids:
        try:
            items.append(
                _generate_one_thumbnail(
                    asset_id,
                    payload,
                    settings,
                    width=width,
                    replace_existing=replace_existing,
                )
            )
        except CleanroomException as exc:
            if first_error is None:
                first_error = exc
            items.append(_thumbnail_error_item(asset_id, exc))
    if not asset_ids:
        # 无 asset_id 时沿用显式 path 入参（旧调用方与无注册表场景）。
        try:
            items.append(
                _generate_one_thumbnail(
                    "",
                    payload,
                    settings,
                    width=width,
                    replace_existing=replace_existing,
                )
            )
        except CleanroomException as exc:
            first_error = exc
            items.append(_thumbnail_error_item("", exc))

    transcoded = 0
    transcode_cached = 0
    transcode_failed = 0
    transcode_outputs: list[str] = []
    transcode_errors: list[dict[str, str]] = []
    video_candidates = 0
    if transcode_videos:
        for asset_id, item in zip(asset_ids or [""], items, strict=True):
            try:
                path = _registry_path(asset_id) if asset_id else _resolve_input(payload)
            except CleanroomException:
                # 无法解析素材类型时不猜测为视频，也不虚报转码失败。
                continue
            if path.suffix.lower() not in _VIDEO_SUFFIXES:
                continue
            video_candidates += 1
            try:
                converted = _transcode_thumbnail_video(
                    path,
                    settings,
                    replace_existing=replace_existing,
                )
            except CleanroomException as exc:
                code, message = exc.code, exc.message
            except Exception:
                code, message = "MEDIA_PROCESS_FAILED", "媒体转码失败"
            else:
                item["transcode_status"] = converted["status"]
                item["transcode_output"] = converted["output"]
                item["transcode_bytes"] = converted["bytes"]
                transcode_outputs.append(converted["output"])
                if converted["status"] == "generated":
                    transcoded += 1
                else:
                    transcode_cached += 1
                continue

            transcode_failed += 1
            error = {"code": code, "message": message}
            item["transcode_status"] = "failed"
            item["transcode_error"] = error
            transcode_errors.append({"asset_id": asset_id, **error})

    if (
        len(items) == 1
        and items[0].get("status") == "failed"
        and first_error is not None
        and video_candidates == 0
    ):
        raise first_error
    generated = sum(1 for item in items if item.get("status") == "generated")
    cached = sum(1 for item in items if item.get("status") == "cached")
    failed = sum(1 for item in items if item.get("status") == "failed")
    outputs = [item["output"] for item in items if item.get("output")]
    successful = [item for item in items if item.get("status") != "failed"]
    head = successful[0] if successful else (items[0] if items else {})
    data_gaps = []
    if failed:
        data_gaps.append("thumbnail_failures_present")
    if transcode_failed:
        data_gaps.append("video_transcode_failures_present")
    return {
        "asset_id": str((payload or {}).get("asset_id") or "") or head.get("asset_id", ""),
        "source": head.get("source", ""),
        "output": head.get("output", ""),
        "outputs": outputs,
        "items": items,
        "width": width,
        "format": _thumbnail_format(settings),
        "generated": generated,
        "cached": cached,
        "failed": failed,
        "skipped": 0,
        "transcoded": transcoded,
        "transcode_cached": transcode_cached,
        "transcode_failed": transcode_failed,
        "transcode_outputs": transcode_outputs,
        "transcode_errors": transcode_errors,
        "data_status": "partial" if data_gaps else "ok",
        "data_gaps": data_gaps,
    }


def _preview_source_identity_from_stat(stat: os.stat_result, path: Path | None = None) -> str:
    """从已取的 stat 结果算源身份摘要，保证 ETag 键与缓存键看到同一份源状态。"""
    raw = f"{stat.st_size}:{stat.st_mtime_ns}"
    if path is not None and path.suffix.lower() in _FONT_SUFFIXES:
        raw += ":font-sample-v2"
    return hashlib.sha256(raw.encode("utf-8")).hexdigest()[:12]


def _preview_source_identity(path: Path) -> str:
    """预览缓存键的源身份摘要：源文件 size + mtime_ns。

    源文件被替换（哪怕时间戳回拨）都会产生不同摘要，旧缓存不再命中，
    避免把过期图当成本次结果返回。
    """
    return _preview_source_identity_from_stat(path.stat(), path)


def _preview_cache_stem(key: str, width: int) -> str:
    """预览缓存文件名主干：``<key>-w<宽度>``，顺带复用安全字符校验。"""
    return _thumbnail_filename(key, width=width)[: -len(".jpg.png")]


def _preview_cache_name(
    key: str,
    width: int,
    identity: str,
    *,
    video: bool,
    image_format: Literal["png", "jxl", "webp"] = "png",
) -> str:
    """预览缓存文件名包含格式；视频帧预览继续使用 ``.frame.jpg``。

    宽度进入文件名，保证 256 / 512 各自独立命中互不覆盖（AC5）。
    """
    stem = _preview_cache_stem(key, width)
    if video:
        return f"{stem}-{identity}.frame.jpg"
    extension = {"png": ".jpg.png", "jxl": ".jxl", "webp": ".webp"}.get(
        image_format
    )
    if extension is None:
        raise CleanroomException(400, "INVALID_REQUEST", "缩略图格式不受支持")
    return f"{stem}-{identity}{extension}"


def _cached_preview_bytes(target: Path) -> bytes | None:
    """读取并校验缓存文件可解码；截断 / 非图片返回 None，由调用方清理重算。"""
    try:
        data = target.read_bytes()
    except OSError:
        return None
    if not data:
        return None
    suffix = target.suffix.lower()
    if suffix == ".jxl":
        if data.startswith(b"\x00\x00\x00\x0cJXL \r\n\x87\n") or data.startswith(
            b"\xff\x0a"
        ):
            return data
        return None
    if suffix == ".webp":
        # 原子写落盘已保证写入完整，按 RIFF 容器声明长度与头标记快速验真，免去整图 PIL 解码。
        if len(data) < 12 or data[:4] != b"RIFF" or data[8:12] != b"WEBP":
            return None
        declared_size = int.from_bytes(data[4:8], "little") + 8
        return data if len(data) >= declared_size else None
    if suffix == ".png":
        if len(data) >= 24 and data[:8] == b"\x89PNG\r\n\x1a\n" and b"IEND" in data[-12:]:
            return data
        return None
    if suffix in (".jpg", ".jpeg"):
        if len(data) >= 4 and data[:2] == b"\xff\xd8" and data[-2:] == b"\xff\xd9":
            return data
        return None
    Image = _pil()
    if Image is None:
        return None
    import io as _io

    try:
        with Image.open(_io.BytesIO(data)) as image:
            image.verify()
    except Exception:
        return None
    return data


def _image_pixel_width(target: Path) -> int | None:
    """只读图片头取像素宽度；解不出图片返回 None（不整图解码）。"""
    Image = _pil()
    if Image is None:
        return None
    try:
        with Image.open(target) as image:
            return int(image.size[0])
    except Exception:
        if target.suffix.lower() == ".jxl":
            import io as _io

            try:
                with Image.open(_io.BytesIO(_decode_jxl_source(target))) as image:
                    return int(image.size[0])
            except Exception:
                return None
        return None


def _resolve_effective_preview_format(
    settings: dict[str, Any], payload: dict[str, Any] | None = None
) -> tuple[ThumbnailFormat, bool]:
    """按请求显式回退参数与 Accept 协商当次响应格式，绝不改写用户设置。"""
    configured = _thumbnail_format(settings)
    if configured != "jxl":
        return configured, False
    fallback = str((payload or {}).get("fallback") or "").strip().lower()
    if fallback == "webp":
        return "webp", True
    accept = str((payload or {}).get("_accept") or "").strip().lower()
    if "image/webp" in accept and "image/jxl" not in accept:
        return "webp", True
    return configured, False


def _canonical_generated_hit(
    settings: dict[str, Any],
    source: Path,
    key: str,
    width: int,
    *,
    directory: Path | None = None,
    image_format: ThumbnailFormat | None = None,
) -> Path | None:
    """预生成缩略图（QIN-508 命名）是否可直接供预览复用。

    ``asset_id`` 命名的产物不含宽度，必须核对真实像素宽度，避免把其它宽度的图
    当成本次请求的宽度返回；``media-`` 命名的产物已带宽度，直接以新鲜度判定。
    """
    if directory is None:
        _, directory = resolve_cache_directory(settings, source)
    target_format = image_format or _thumbnail_format(settings)
    name = _thumbnail_filename(
        key,
        width=width if key.startswith("media-") else None,
        image_format=target_format,
    )
    target = directory / name
    if not _cache_is_fresh(target, source):
        return None
    if not key.startswith("media-") and _image_pixel_width(target) != width:
        return None
    return target


def _prune_stale_preview_cache(
    directory: Path,
    name_prefix: str,
    keep: Path,
    *,
    same_suffix_only: bool = False,
) -> None:
    """清理同素材同宽度的旧预览缓存（源身份变化后残留的孤儿文件）。"""
    try:
        entries = list(directory.glob(name_prefix + "*"))
    except OSError:
        return
    keep_suffix = keep.suffix.lower()
    for entry in entries:
        if entry == keep:
            continue
        if same_suffix_only and entry.suffix.lower() != keep_suffix:
            continue
        try:
            if entry.is_file():
                entry.unlink()
        except OSError:
            continue


_PREVIEW_DECODE_CONCURRENCY = max(4, min(8, (os.cpu_count() or 4) // 2 or 2))
_PREVIEW_DECODE_SEMAPHORE = threading.BoundedSemaphore(_PREVIEW_DECODE_CONCURRENCY)
_PREVIEW_DECODE_ACQUIRE_TIMEOUT = 1.5
_PREVIEW_BUSY_RETRY_AFTER = 1


def _live_preview_bytes(
    path: Path,
    width: int,
    *,
    video: bool,
    image_format: Literal["png", "jxl", "webp"] = "png",
) -> tuple[bytes, str]:
    """实时生成预览（缓存不可用时唯一出路），不写盘。

    仅在缓存未命中、需要实际解码/抽帧时获取全局并发信号量，防止冷加载
    瞬间并发拉起过多解码线程或 ffmpeg 子进程打满 CPU。
    【QIN-796】槽位有界等待：并发饱和时快速返回结构化 503 PREVIEW_DECODE_BUSY
    与 Retry-After，避免请求线程无限堆积引发滚动雪崩。
    """
    acquired = _PREVIEW_DECODE_SEMAPHORE.acquire(timeout=_PREVIEW_DECODE_ACQUIRE_TIMEOUT)
    if not acquired:
        raise CleanroomException(
            503,
            "PREVIEW_DECODE_BUSY",
            "预览解码并发已饱和，请稍后重试",
            extra={
                "endpoint": "/api/media-preview",
                "unavailable": True,
                "retryable": True,
                "retry_after": _PREVIEW_BUSY_RETRY_AFTER,
            },
            expose_extra_fields={"endpoint", "unavailable", "retryable", "retry_after"},
        )
    try:
        if video:
            return _video_frame_bytes(path, width), "image/jpeg"
        extension = {"png": ".png", "jxl": ".jxl", "webp": ".webp"}[image_format]
        return (
            _thumbnail_bytes(path, width, image_format=image_format),
            MIME_BY_SUFFIX[extension],
        )
    finally:
        _PREVIEW_DECODE_SEMAPHORE.release()


#: 预览读路径只记忆「缓存目录解析结果」，不缓存缩略图字节，也不新增第二套
#: 缩略图缓存键口径。键含运行态配置、设置的 mode / directory / cache_folder
#: 与源目录；任一变化都重新走唯一解析入口，不绕过任何准入校验。
_PREVIEW_CACHE_DIR_MEMO: dict[tuple[Any, ...], tuple[str, Path]] = {}
_PREVIEW_CACHE_DIR_MEMO_LOCK = threading.Lock()
_PREVIEW_ENV_KEYS = (
    "GW_RUNTIME_MODE",
    "GW_DATA_DIR",
    "GW_LOCAL_AUTH_DB",
    "GW_VIDEO_DATA_DIR",
    "GW_ALLOWED_ROOTS",
    "LOCALAPPDATA",
)


def _preview_runtime_configuration() -> tuple[Any, ...]:
    """缓存目录记忆化键里的运行态三根 / 允许根配置。"""
    return tuple((name, os.environ.get(name)) for name in _PREVIEW_ENV_KEYS)


def _preview_cache_dir(settings: dict[str, Any], path: Path) -> tuple[str, Path]:
    """复用同源同设置下的缓存目录解析结果，避免每次预览都抢全局目录锁。

    ``resolve_cache_directory`` 持进程内全局锁、重跑三态路径校验并再读一次
    ``media_settings``；24 并发预览时该锁把请求压成串行（QIN-604 AC5）。这里
    只记忆**目录解析结果**：键含运行态三根 / 允许根配置、设置的 mode /
    directory / cache_folder 与源目录，任一变化都重新走唯一解析入口；命中时
    仍校验目录存在，目录被删或配置变化都会重算，不绕过任何准入校验。
    """
    key = (
        _preview_runtime_configuration(),
        str(settings.get("mode") or "source"),
        str(settings.get("directory") or ""),
        _cache_folder_name(settings),
        str(path.parent),
    )
    with _PREVIEW_CACHE_DIR_MEMO_LOCK:
        cached = _PREVIEW_CACHE_DIR_MEMO.get(key)
    if cached is not None and cached[1].is_dir():
        return cached
    resolved = resolve_cache_directory(settings, path)
    with _PREVIEW_CACHE_DIR_MEMO_LOCK:
        _PREVIEW_CACHE_DIR_MEMO[key] = resolved
    return resolved


def _scan_version_tuple(asset: dict[str, Any]) -> tuple[int, int, int, int] | None:
    """只接受注册表完整且自洽的扫描版本；零 inode/device 是有效值。"""
    scan = asset.get("scan_version")
    if not isinstance(scan, dict):
        return None
    values = []
    for field in ("size_bytes", "mtime_ns", "ino", "dev"):
        value = scan.get(field)
        if type(value) is not int or value < 0:
            return None
        values.append(value)
    size = asset.get("size_bytes")
    if type(size) is not int or size < 0 or size != values[0]:
        return None
    return tuple(values)  # type: ignore[return-value]


def _asset_version_timestamp(asset: dict[str, Any]) -> int | None:
    """返回 updated_at 或 modified_at 的 UTC epoch 毫秒。"""
    for field in ("updated_at", "modified_at"):
        raw = str(asset.get(field) or "").strip()
        if not raw:
            continue
        try:
            value = datetime.fromisoformat(raw.replace("Z", "+00:00"))
            if value.tzinfo is None:
                value = value.replace(tzinfo=UTC)
            milliseconds = int(value.timestamp() * 1000)
        except (TypeError, ValueError, OverflowError, OSError):
            continue
        return milliseconds
    return None


def _asset_url_fingerprint(asset: dict[str, Any]) -> str | None:
    timestamp = _asset_version_timestamp(asset)
    size = asset.get("size_bytes")
    version = asset.get("version")
    if (
        timestamp is None
        or type(size) is not int
        or size < 0
        or size > 9_007_199_254_740_991
        or type(version) is not int
        or version < 1
        or version > 9_007_199_254_740_991
    ):
        return None
    return f"{timestamp}.{size}.{version}"


def _absolute_path_text(raw: Any) -> str | None:
    value = str(raw or "").strip()
    if not value:
        return None
    try:
        normalized = storage.normalize_directory_path(value)
    except CleanroomException:
        return None
    if not (Path(normalized).is_absolute() or ntpath.isabs(normalized)):
        return None
    return normalized


def _path_relative_text(parent: str, child: str) -> str | None:
    """词法目录边界关系，不解析或探测路径。"""
    parent_text = _absolute_path_text(parent)
    child_text = _absolute_path_text(child)
    if not parent_text or not child_text:
        return None
    if ntpath.splitdrive(parent_text)[0] or ntpath.splitdrive(child_text)[0]:
        parent_win = ntpath.normpath(parent_text)
        child_win = ntpath.normpath(child_text)
        try:
            if ntpath.normcase(ntpath.commonpath([parent_win, child_win])) != ntpath.normcase(parent_win):
                return None
            relative = ntpath.relpath(child_win, parent_win)
        except (OSError, ValueError):
            return None
        return "" if relative == "." else relative.replace("\\", "/")
    try:
        relative_path = Path(child_text).relative_to(Path(parent_text))
    except ValueError:
        return None
    return relative_path.as_posix() if str(relative_path) != "." else ""


def _network_alias_groups(allowed_state: dict[str, Any]) -> list[list[str]]:
    groups = []
    for record in allowed_state.get("roots") or []:
        if not isinstance(record, dict) or not record.get("active") or record.get("network_mount") is not True:
            continue
        paths = []
        for raw in [record.get("path"), *(record.get("aliases") or [])]:
            path = _absolute_path_text(raw)
            if path and path not in paths:
                paths.append(path)
        if len(paths) > 1:
            groups.append(paths)
    return groups


def _normalize_confirmed_network_path(raw_path: str, allowed_state: dict[str, Any]) -> str | None:
    """把已确认映射盘形态纯字符串归一到唯一 UNC 形态。"""
    path = _absolute_path_text(raw_path)
    if not path:
        return None
    mappings = []
    for group in _network_alias_groups(allowed_state):
        unc_paths = [item for item in group if ntpath.splitdrive(item)[0].startswith(("\\\\", "//"))]
        drive_paths = [item for item in group if ntpath.splitdrive(item)[0] and item not in unc_paths]
        if len({storage.directory_path_key(item) for item in unc_paths}) > 1:
            continue
        if not unc_paths:
            continue
        target_root = unc_paths[0]
        for drive_root in drive_paths:
            relative = _path_relative_text(drive_root, path)
            if relative is not None:
                mappings.append(ntpath.normpath(ntpath.join(target_root, relative.replace("/", "\\"))))
    if not mappings:
        return path
    keys = {storage.directory_path_key(item): item for item in mappings}
    if len(keys) != 1:
        return None
    return next(iter(keys.values()))


def _registry_root_anchors(root_id: str, allowed_state: dict[str, Any]) -> list[str]:
    anchors = []
    for record in allowed_state.get("roots") or []:
        if not isinstance(record, dict) or not record.get("active") or str(record.get("id") or "") != root_id:
            continue
        anchors.extend([record.get("path"), *(record.get("aliases") or [])])
    env_roots = []
    for item in os.environ.get(storage.ALLOWED_ROOTS_ENV, "").split(os.pathsep):
        normalized = _absolute_path_text(item)
        if normalized:
            env_roots.append(normalized)
    system_aliases = allowed_state.get("system_aliases") or {}
    env_matches = []
    for env_root in env_roots:
        try:
            env_id = storage._root_identity_hash(Path(env_root))
        except (OSError, ValueError):
            continue
        if env_id == root_id:
            env_matches.append(env_root)
    if env_matches:
        anchors.extend(env_matches)
        aliases = system_aliases.get(root_id) or []
        anchors.extend(aliases if isinstance(aliases, list) else [])
    # A system alias may be the only lexical spelling left after a mapped-drive
    # reconnect. It is usable only when the configured environment root identifies it.
    unique = {}
    for raw in anchors:
        normalized = _absolute_path_text(raw)
        if normalized:
            unique.setdefault(storage.directory_path_key(normalized), normalized)
    return list(unique.values())


def _registered_source_path(asset: dict[str, Any], raw: dict[str, Any], allowed_state: dict[str, Any], settings_snapshot: Any) -> str | None:
    root_id = str(asset.get("root_id") or "").strip()
    source_id = str(asset.get("storage_root_id") or "").strip()
    canonical_raw = str(asset.get("canonical_relpath") or "")
    if not root_id or not source_id or not canonical_raw:
        return None
    try:
        canonical = storage.canonical_relpath(canonical_raw)
    except CleanroomException:
        return None
    anchors = _registry_root_anchors(root_id, allowed_state)
    path_candidates = []
    for anchor in anchors:
        normalized_anchor = _normalize_confirmed_network_path(anchor, allowed_state)
        if normalized_anchor:
            path_candidates.append(ntpath.join(normalized_anchor, canonical.replace("/", "\\")) if ntpath.splitdrive(normalized_anchor)[0] else str(Path(normalized_anchor).joinpath(*canonical.split("/"))))

    # A local library path is already prefixed by its registered source root.
    # Only use it when the persisted binding proves the same root and prefix.
    bound = (raw.get("root_aliases") or {}).get(source_id)
    bound_prefix = ""
    if isinstance(bound, dict) and str(bound.get("root_id") or "") == root_id:
        raw_prefix = bound.get("canonical_relpath")
        if raw_prefix:
            try:
                bound_prefix = storage.canonical_relpath(str(raw_prefix))
            except CleanroomException:
                return None
    if bound_prefix:
        if canonical == bound_prefix or not canonical.startswith(bound_prefix + "/"):
            return None
        suffix = canonical[len(bound_prefix) + 1 :]
    else:
        suffix = ""

    local_libraries = [
        str(item.get("path") or "")
        for item in getattr(settings_snapshot, "local_libraries", ())
        if isinstance(item, dict) and str(item.get("id") or "") == source_id and item.get("path")
    ]
    confirmed_alias_paths = []
    if bound_prefix:
        alias_paths = (bound.get("aliases") or []) if isinstance(bound, dict) else []
        confirmed_alias_paths = [str(item) for item in alias_paths if item]
    elif local_libraries:
        prefixes = set()
        for anchor in anchors:
            normalized_anchor = _normalize_confirmed_network_path(anchor, allowed_state)
            if not normalized_anchor:
                continue
            for library in local_libraries:
                normalized_library = _normalize_confirmed_network_path(library, allowed_state)
                if not normalized_library:
                    continue
                relative = _path_relative_text(normalized_anchor, normalized_library)
                if relative:
                    try:
                        prefixes.add(storage.canonical_relpath(relative))
                    except CleanroomException:
                        continue
        if len(prefixes) == 1:
            bound_prefix = next(iter(prefixes))
            if canonical.startswith(bound_prefix + "/"):
                suffix = canonical[len(bound_prefix) + 1 :]
                if not suffix:
                    return None
            else:
                return None
        elif local_libraries:
            return None
    if bound_prefix and suffix:
        for library in local_libraries:
            normalized_library = _normalize_confirmed_network_path(library, allowed_state)
            if not normalized_library:
                continue
            # A current local-library path is usable only when its lexical prefix
            # agrees with the persisted root/source binding.
            verified_prefixes = set()
            for anchor in anchors:
                normalized_anchor = _normalize_confirmed_network_path(anchor, allowed_state)
                if not normalized_anchor:
                    continue
                relative = _path_relative_text(normalized_anchor, normalized_library)
                if relative:
                    try:
                        verified_prefixes.add(storage.canonical_relpath(relative))
                    except CleanroomException:
                        continue
            if bound_prefix not in verified_prefixes:
                continue
            path_candidates.append(ntpath.join(normalized_library, suffix.replace("/", "\\")) if ntpath.splitdrive(normalized_library)[0] else str(Path(normalized_library).joinpath(*suffix.split("/"))))
        for alias_path in confirmed_alias_paths:
            normalized_alias = _normalize_confirmed_network_path(alias_path, allowed_state)
            if not normalized_alias:
                continue
            path_candidates.append(ntpath.join(normalized_alias, suffix.replace("/", "\\")) if ntpath.splitdrive(normalized_alias)[0] else str(Path(normalized_alias).joinpath(*suffix.split("/"))))

    normalized_candidates = {}
    for candidate in path_candidates:
        normalized = _normalize_confirmed_network_path(candidate, allowed_state)
        if not normalized:
            return None
        normalized_candidates.setdefault(storage.directory_path_key(normalized), normalized)
    if len(normalized_candidates) != 1:
        return None
    return next(iter(normalized_candidates.values()))


def _registry_asset_identity(asset_id: str) -> dict[str, Any] | None:
    """返回本地只读身份和完整 scan-version，不构造或触碰源路径。"""
    try:
        from gw.asset_registry import repository as asset_repo
        raw = asset_repo.readonly_registry_snapshot()
        asset = raw.get("assets", {}).get(str(asset_id))
        if not isinstance(asset, dict) or not asset_repo._visible(asset):
            return None
        if asset.get("archived") or asset.get("is_remote"):
            return None
        if asset_repo._is_removed_asset(asset, asset_repo._removed_root_ids()):
            return None
        version = _scan_version_tuple(asset)
        root_id = str(asset.get("root_id") or "").strip()
        source_id = str(asset.get("storage_root_id") or "").strip()
        canonical_raw = str(asset.get("canonical_relpath") or "")
        if version is None or not root_id or not source_id or not canonical_raw:
            return None
        canonical = storage.canonical_relpath(canonical_raw)
        allowed_state = storage._allowed_roots_state()
        return {
            "asset": asset,
            "raw": raw,
            "allowed_state": allowed_state,
            "scan_version": version,
            "canonical_relpath": canonical,
            "fingerprint": _asset_url_fingerprint(asset),
        }
    except Exception:  # noqa: BLE001 - 元数据不完整时交回原有安全路径
        return None


def _registry_preview_context(asset_id: str) -> dict[str, Any] | None:
    """从只读本地元数据构建单素材预览身份；不解析、探测或 stat 源路径。"""
    try:
        from gw.settings.service import default_storage_settings_service

        context = _registry_asset_identity(asset_id)
        if context is None:
            return None
        settings_snapshot = default_storage_settings_service.get_snapshot()
        source_path = _registered_source_path(
            context["asset"],
            context["raw"],
            context["allowed_state"],
            settings_snapshot,
        )
        if source_path is None:
            return None
        hidden_keys = tuple(getattr(settings_snapshot, "hidden_asset_root_keys", ()) or ())
        if hidden_keys and _path_is_hidden(source_path, hidden_keys, context["allowed_state"]):
            return None
        context["source_path"] = source_path
        return context
    except Exception:  # noqa: BLE001 - 路形态或设置不确定时交回原有安全路径
        return None


def _path_is_hidden(source_path: str, hidden_keys: Iterable[str], allowed_state: dict[str, Any]) -> bool:
    normalized_source = _normalize_confirmed_network_path(source_path, allowed_state)
    if not normalized_source:
        return True
    try:
        source_key = storage.directory_path_key(normalized_source)
        hidden = []
        for item in hidden_keys:
            normalized_hidden = _normalize_confirmed_network_path(str(item), allowed_state)
            if not normalized_hidden:
                return True
            hidden.append(storage.directory_path_key(normalized_hidden))
    except CleanroomException:
        return True
    for parent in hidden:
        separator = "\\" if "\\" in parent else "/"
        prefix = parent.rstrip("\\/")
        if source_key == prefix or source_key.startswith(prefix + separator):
            return True
    return False


def _preview_bucket_id(parent: str, allowed_state: dict[str, Any]) -> str | None:
    parent_key = storage.directory_path_key(parent)
    for record in allowed_state.get("roots") or []:
        if not isinstance(record, dict) or not record.get("active"):
            continue
        for candidate in [record.get("path"), *(record.get("aliases") or [])]:
            try:
                if candidate and storage.directory_path_key(str(candidate)) == parent_key:
                    return str(record.get("id") or "") or None
            except CleanroomException:
                continue
    env_ids = set()
    for item in os.environ.get(storage.ALLOWED_ROOTS_ENV, "").split(os.pathsep):
        normalized = _absolute_path_text(item)
        if normalized:
            try:
                env_ids.add(storage._root_identity_hash(Path(normalized)))
            except (OSError, ValueError):
                continue
    aliases = allowed_state.get("system_aliases") or {}
    for env_id in env_ids:
        for candidate in aliases.get(env_id, []) if isinstance(aliases, dict) else []:
            try:
                if storage.directory_path_key(str(candidate)) == parent_key:
                    return env_id
            except CleanroomException:
                continue
    try:
        return storage._root_identity_hash(Path(os.path.normcase(parent)))
    except (OSError, ValueError):
        return None


def _preview_cache_digest(asset: dict[str, Any], version: tuple[int, int, int, int]) -> str:
    canonical = storage.canonical_relpath(str(asset.get("canonical_relpath") or ""))
    identity = "|".join(
        (
            "qin-689-preview-v1-font-v2" if Path(canonical).suffix.lower() in _FONT_SUFFIXES else "qin-689-preview-v1",
            str(asset.get("root_id") or ""),
            canonical,
            *(str(value) for value in version),
        )
    )
    return hashlib.sha256(identity.encode("utf-8")).hexdigest()[:12]


def _preview_fast_etag(
    asset_id: str,
    asset: dict[str, Any],
    width: int,
    image_format: str,
    media_type: str,
    video: bool,
    digest: str,
) -> str:
    canonical = storage.canonical_relpath(str(asset.get("canonical_relpath") or ""))
    seed = "|".join(
        (
            "qin-689-etag-v1",
            asset_id,
            str(asset.get("root_id") or ""),
            canonical,
            str(width),
            image_format,
            media_type,
            "video" if video else "image",
            digest,
        )
    )
    return '"{}"'.format(hashlib.sha256(seed.encode("utf-8")).hexdigest()[:32])


def _cache_target_is_safe(root: Path, bucket: Path, target: Path) -> bool:
    try:
        root_info = root.lstat()
        bucket_info = bucket.lstat()
        target_info = target.lstat()
    except OSError:
        return False
    return (
        stat.S_ISDIR(root_info.st_mode)
        and not storage._is_reparse_point_info(root_info)
        and stat.S_ISDIR(bucket_info.st_mode)
        and not storage._is_reparse_point_info(bucket_info)
        and stat.S_ISREG(target_info.st_mode)
        and not storage._is_reparse_point_info(target_info)
    )


def preview_fast_cache(payload: dict[str, Any]) -> dict[str, Any] | None:
    """普通 asset_id 请求的只读新键快命中；不触碰源/NAS 路径。"""
    asset_id = str((payload or {}).get("asset_id") or "").strip()
    if not asset_id or any((payload or {}).get(key) for key in ("url", "path", "version_id", "image_version")):
        return None
    context = _registry_preview_context(asset_id)
    if context is None or context["scan_version"] is None:
        return None
    settings = get_thumbnail_settings()
    if str(settings.get("mode") or "source") != "source" or _cache_folder_name(settings) != DEFAULT_CACHE_FOLDER:
        return None
    try:
        width = max(64, min(2048, int((payload or {}).get("w") or 256)))
        image_format, format_overridden = _resolve_effective_preview_format(settings, payload)
        source = context["source_path"]
        parent = str(Path(source).parent)
        bucket_id = _preview_bucket_id(parent, context["allowed_state"])
        if not bucket_id or not re.fullmatch(r"[A-Za-z0-9_-]{1,128}", bucket_id):
            return None
        cache_root = cache_root_path(settings)
        bucket = cache_root / bucket_id
        video = Path(source).suffix.lower() in _VIDEO_SUFFIXES
        digest = _preview_cache_digest(context["asset"], context["scan_version"])
        formats = [image_format]
        # JXL 编码失败时既有路径会回退为 WebP；按实际已生成格式命中，
        # 即使 Accept 显式为 image/jxl，也要与该回退响应的 ETag 保持一致。
        if not video and image_format == "jxl":
            formats.append("webp")
        data = None
        cached_format = image_format
        for candidate_format in formats:
            target = bucket / _preview_cache_name(
                asset_id,
                width,
                digest,
                video=video,
                image_format=candidate_format,
            )
            if target.parent != bucket or not _cache_target_is_safe(cache_root, bucket, target):
                continue
            data = _cached_preview_bytes(target)
            if data is not None:
                cached_format = candidate_format
                break
        if data is None:
            return None
        media_type = "image/jpeg" if video else MIME_BY_SUFFIX["." + cached_format]
        etag = _preview_fast_etag(
            asset_id,
            context["asset"],
            width,
            cached_format,
            media_type,
            video,
            digest,
        )
        cacheable = bool(context["fingerprint"] and str((payload or {}).get("v") or "") == context["fingerprint"])
        result = {
            "bytes": data,
            "media_type": media_type,
            "etag": etag,
            "cacheable": cacheable,
        }
        if format_overridden or cached_format != image_format:
            result["fallback"] = "webp"
        return result
    except (CleanroomException, OSError, ValueError, TypeError, KeyError):
        return None


def write_preview_fast_cache(
    payload: dict[str, Any], descriptor: dict[str, Any], result: dict[str, Any]
) -> tuple[str, bool] | None:
    """Fallback 后把当前已校验字节写入 descriptor 的现网缓存目录。"""
    asset_id = str((payload or {}).get("asset_id") or "").strip()
    if not asset_id or any((payload or {}).get(key) for key in ("url", "path", "version_id", "image_version")):
        return None
    path = descriptor.get("path")
    directory = descriptor.get("cache_dir")
    if not isinstance(path, Path) or not isinstance(directory, Path):
        return None
    try:
        settings = get_thumbnail_settings()
        if (
            str(settings.get("mode") or "source") != "source"
            or _cache_folder_name(settings) != DEFAULT_CACHE_FOLDER
        ):
            return None
    except CleanroomException:
        return None
    context = _registry_asset_identity(asset_id)
    if context is None:
        return None
    try:
        source_version = path.stat()
    except OSError:
        return None
    observed = (
        int(source_version.st_size),
        int(source_version.st_mtime_ns),
        int(getattr(source_version, "st_ino", 0) or 0),
        int(getattr(source_version, "st_dev", 0) or 0),
    )
    if observed != context["scan_version"]:
        return None
    if descriptor.get("identity") != _preview_source_identity_from_stat(source_version, path):
        return None
    try:
        width = max(64, min(2048, int((payload or {}).get("w") or 256)))
        video = path.suffix.lower() in _VIDEO_SUFFIXES
        image_format = str(
            descriptor.get("effective_format") or DEFAULT_THUMBNAIL_FORMAT
        )
        if result.get("fallback") == "webp" or result.get("media_type") == "image/webp":
            image_format = "webp"
        if image_format not in {"png", "jxl", "webp"}:
            return None
        media_type = str(result.get("media_type") or "")
        if video:
            media_type = "image/jpeg"
        elif media_type not in {"image/png", "image/jxl", "image/webp"}:
            return None
        elif MIME_BY_SUFFIX["." + image_format] != media_type:
            # descriptor 缺省/声明格式与回传 MIME 矛盾时拒绝写缓存，避免扩展名与内容不一致。
            return None
        target = directory / _preview_cache_name(
            asset_id,
            width,
            _preview_cache_digest(context["asset"], context["scan_version"]),
            video=video,
            image_format=image_format,
        )
        if target.parent != directory or not isinstance(result.get("bytes"), bytes):
            return None
        _atomic_write_bytes(target, result["bytes"], durable=False)
        info = target.lstat()
        if not stat.S_ISREG(info.st_mode) or storage._is_reparse_point_info(info):
            return None
        etag = _preview_fast_etag(
            asset_id,
            context["asset"],
            width,
            image_format,
            media_type,
            video,
            _preview_cache_digest(context["asset"], context["scan_version"]),
        )
        cacheable = bool(
            context["fingerprint"]
            and str((payload or {}).get("v") or "") == context["fingerprint"]
        )
        return etag, cacheable
    except (CleanroomException, OSError, ValueError, TypeError):
        return None


@contextmanager
def preview_request_activity():
    """让自动预热在媒体预览请求结束两秒后再领取下一个素材。"""
    global _PREVIEW_AUTO_ACTIVE_REQUESTS, _PREVIEW_AUTO_LAST_ACTIVITY
    with _PREVIEW_AUTO_CONDITION:
        _PREVIEW_AUTO_ACTIVE_REQUESTS += 1
        _PREVIEW_AUTO_LAST_ACTIVITY = time.monotonic()
        _PREVIEW_AUTO_CONDITION.notify_all()
    try:
        yield
    finally:
        with _PREVIEW_AUTO_CONDITION:
            _PREVIEW_AUTO_ACTIVE_REQUESTS = max(0, _PREVIEW_AUTO_ACTIVE_REQUESTS - 1)
            _PREVIEW_AUTO_LAST_ACTIVITY = time.monotonic()
            _PREVIEW_AUTO_CONDITION.notify_all()


@contextmanager
def manual_preview_activity():
    """手动出图期间自动预热停止领取新素材。"""
    global _PREVIEW_AUTO_MANUAL_WORK, _PREVIEW_AUTO_LAST_ACTIVITY
    with _PREVIEW_AUTO_CONDITION:
        _PREVIEW_AUTO_MANUAL_WORK += 1
        _PREVIEW_AUTO_LAST_ACTIVITY = time.monotonic()
        _PREVIEW_AUTO_CONDITION.notify_all()
    try:
        yield
    finally:
        with _PREVIEW_AUTO_CONDITION:
            _PREVIEW_AUTO_MANUAL_WORK = max(0, _PREVIEW_AUTO_MANUAL_WORK - 1)
            _PREVIEW_AUTO_LAST_ACTIVITY = time.monotonic()
            _PREVIEW_AUTO_CONDITION.notify_all()


def _begin_manual_preview_activity() -> None:
    global _PREVIEW_AUTO_MANUAL_WORK, _PREVIEW_AUTO_LAST_ACTIVITY
    with _PREVIEW_AUTO_CONDITION:
        _PREVIEW_AUTO_MANUAL_WORK += 1
        _PREVIEW_AUTO_LAST_ACTIVITY = time.monotonic()
        _PREVIEW_AUTO_CONDITION.notify_all()


def _end_manual_preview_activity() -> None:
    global _PREVIEW_AUTO_MANUAL_WORK, _PREVIEW_AUTO_LAST_ACTIVITY
    with _PREVIEW_AUTO_CONDITION:
        _PREVIEW_AUTO_MANUAL_WORK = max(0, _PREVIEW_AUTO_MANUAL_WORK - 1)
        _PREVIEW_AUTO_LAST_ACTIVITY = time.monotonic()
        _PREVIEW_AUTO_CONDITION.notify_all()


def _auto_preview_candidate_ids() -> list[str]:
    """仅从本地注册表与设置快照选出可见图片/视频，不解析媒体文件路径。"""
    from gw.asset_registry import repository as asset_repo

    settings = get_thumbnail_settings()
    if str(settings.get("mode") or "source") != "source" or _cache_folder_name(settings) != DEFAULT_CACHE_FOLDER:
        return []
    try:
        raw = asset_repo.readonly_registry_snapshot()
        removed = asset_repo._removed_root_ids()
        from gw.settings.service import default_storage_settings_service

        settings_snapshot = default_storage_settings_service.get_snapshot()
        hidden_keys = tuple(getattr(settings_snapshot, "hidden_asset_root_keys", ()) or ())
        allowed_state = storage._allowed_roots_state()
    except Exception:  # noqa: BLE001 - 配置不完整时不启动自动访问来源
        return []
    selected = []
    for asset_id, asset in sorted((raw.get("assets") or {}).items()):
        if not isinstance(asset, dict) or asset.get("archived") or asset.get("is_remote") is True:
            continue
        if not asset_repo._visible(asset) or asset_repo._is_removed_asset(asset, removed):
            continue
        try:
            category = asset_repo._asset_category(asset)
        except Exception as exc:  # noqa: BLE001 - malformed legacy projection is not previewable
            _PREVIEW_AUTO_LOG.debug("跳过不可预览的异常资产投影: %s", exc)
            continue
        if category not in {"image", "video"}:
            continue
        if hidden_keys:
            source_path = _registered_source_path(asset, raw, allowed_state, settings_snapshot)
            if source_path is None or _path_is_hidden(source_path, hidden_keys, allowed_state):
                continue
        selected.append(str(asset_id))
    return selected


def _preview_index_is_active(index_jobs_service: Any) -> bool:
    try:
        return bool(index_jobs_service and index_jobs_service.active_job_count() > 0)
    except Exception:  # noqa: BLE001 - fail closed while index state is uncertain
        return True


def _preview_auto_wait_until_idle(index_jobs_service: Any) -> bool:
    global _PREVIEW_AUTO_LAST_ACTIVITY
    while True:
        with _PREVIEW_AUTO_CONDITION:
            if _PREVIEW_AUTO_STOP:
                return False
            now = time.monotonic()
            busy = _PREVIEW_AUTO_ACTIVE_REQUESTS > 0 or _PREVIEW_AUTO_MANUAL_WORK > 0
            index_active = _preview_index_is_active(index_jobs_service)
            if index_active:
                _PREVIEW_AUTO_LAST_ACTIVITY = now
            idle_for = now - _PREVIEW_AUTO_LAST_ACTIVITY
            if not busy and not index_active and idle_for >= _PREVIEW_AUTO_IDLE_SECONDS:
                return True
            _PREVIEW_AUTO_CONDITION.wait(timeout=min(0.25, max(0.02, _PREVIEW_AUTO_IDLE_SECONDS - idle_for)))


def _preview_auto_yield_between_items() -> None:
    """逐项释放调度机会；新来的交互/索引信号可立即唤醒并暂停后续项。"""
    with _PREVIEW_AUTO_CONDITION:
        if not _PREVIEW_AUTO_STOP:
            _PREVIEW_AUTO_CONDITION.wait(timeout=0.01)


def _run_auto_preview_item(asset_id: str) -> None:
    # 桌面端 Chromium/WebView2 原生不支持 JXL；配置为 jxl 时预热产出通用 .webp 快缓存，
    # 避免耗费大量 ffmpeg 进程后仍导致浏览器首次访问全量未命中。
    payload: dict[str, Any] = {"asset_id": asset_id, "w": PREVIEW_ALL_WIDTH}
    with contextlib.suppress(Exception):  # 设置不可读时沿用默认预热口径
        if _thumbnail_format(get_thumbnail_settings()) == "jxl":
            payload["fallback"] = "webp"
    try:
        hit = preview_fast_cache(payload)
        if hit is not None:
            return
        descriptor = preview_etag(payload)
        if descriptor is None:
            _PREVIEW_AUTO_LOG.info("自动预热跳过素材 %s：安全路径未解析", asset_id)
            return
        enriched = dict(payload)
        enriched.update(
            {
                "_resolved_path": descriptor["path"],
                "_settings": descriptor["settings"],
                "_cache_dir": descriptor["cache_dir"],
                "_source": descriptor["source"],
                "_identity": descriptor["identity"],
            }
        )
        result = preview_bytes(enriched)
        write_preview_fast_cache(payload, descriptor, result)
    except Exception as exc:  # noqa: BLE001 - one failed source never stops the sweep
        code = str(getattr(exc, "code", "") or type(exc).__name__)
        _PREVIEW_AUTO_LOG.warning("自动预热素材 %s 失败：%s", asset_id, code)


def _preview_auto_worker(index_jobs_service: Any) -> None:
    global _PREVIEW_AUTO_PENDING
    queue: list[str] = []
    while True:
        with _PREVIEW_AUTO_CONDITION:
            if _PREVIEW_AUTO_STOP:
                return
            refresh = _PREVIEW_AUTO_PENDING
            if refresh:
                _PREVIEW_AUTO_PENDING = False
                queue = []
        if refresh:
            queue = _auto_preview_candidate_ids()
        if not queue:
            with _PREVIEW_AUTO_CONDITION:
                if _PREVIEW_AUTO_STOP:
                    return
                _PREVIEW_AUTO_CONDITION.wait(timeout=0.5)
            continue
        if not _preview_auto_wait_until_idle(index_jobs_service):
            return
        with _PREVIEW_AUTO_CONDITION:
            if _PREVIEW_AUTO_STOP:
                return
            if (
                _PREVIEW_AUTO_PENDING
                or _PREVIEW_AUTO_ACTIVE_REQUESTS > 0
                or _PREVIEW_AUTO_MANUAL_WORK > 0
                or _preview_index_is_active(index_jobs_service)
            ):
                continue
            asset_id = queue.pop(0)
        _run_auto_preview_item(asset_id)
        _preview_auto_yield_between_items()


def start_preview_auto_prewarmer(index_jobs_service: Any) -> bool:
    """恢复索引状态后启动单 worker 冷扫；pytest 中严格不启线程。"""
    global _PREVIEW_AUTO_THREAD, _PREVIEW_AUTO_STOP, _PREVIEW_AUTO_PENDING
    global _PREVIEW_AUTO_INDEX_JOBS, _PREVIEW_AUTO_LAST_ACTIVITY
    if "PYTEST_CURRENT_TEST" in os.environ:
        return False
    register_hooks = getattr(index_jobs_service, "register_lifecycle_hooks", None)
    if callable(register_hooks):
        register_hooks(
            "media_preview_auto",
            after_commit=lambda _service: notify_preview_index_complete(),
            before_shutdown=stop_preview_auto_prewarmer,
        )
    with _PREVIEW_AUTO_CONDITION:
        _PREVIEW_AUTO_INDEX_JOBS = index_jobs_service
        if _PREVIEW_AUTO_THREAD is not None and _PREVIEW_AUTO_THREAD.is_alive():
            return True
        _PREVIEW_AUTO_STOP = False
        _PREVIEW_AUTO_PENDING = True
        _PREVIEW_AUTO_LAST_ACTIVITY = time.monotonic()
        worker = threading.Thread(
            target=_preview_auto_worker,
            args=(index_jobs_service,),
            name="preview-auto-warm",
            daemon=True,
        )
        _PREVIEW_AUTO_THREAD = worker
        try:
            worker.start()
        except (OSError, RuntimeError):
            _PREVIEW_AUTO_THREAD = None
            _PREVIEW_AUTO_INDEX_JOBS = None
            _PREVIEW_AUTO_PENDING = False
            return False
        return True


def notify_preview_index_complete() -> None:
    """合并成功索引信号，在当前单项结束后重新读取候选快照。"""
    global _PREVIEW_AUTO_PENDING
    if "PYTEST_CURRENT_TEST" in os.environ:
        return
    with _PREVIEW_AUTO_CONDITION:
        if _PREVIEW_AUTO_THREAD is None or not _PREVIEW_AUTO_THREAD.is_alive():
            return
        _PREVIEW_AUTO_PENDING = True
        _PREVIEW_AUTO_CONDITION.notify_all()


def stop_preview_auto_prewarmer(index_jobs_service: Any = None) -> None:
    """先停止并 join 自动源访问，再由 IndexJobs 关闭索引 executor。"""
    global _PREVIEW_AUTO_THREAD, _PREVIEW_AUTO_STOP, _PREVIEW_AUTO_PENDING
    global _PREVIEW_AUTO_INDEX_JOBS
    with _PREVIEW_AUTO_CONDITION:
        worker = _PREVIEW_AUTO_THREAD
        if worker is None or (index_jobs_service is not None and _PREVIEW_AUTO_INDEX_JOBS is not index_jobs_service):
            return
        _PREVIEW_AUTO_STOP = True
        _PREVIEW_AUTO_CONDITION.notify_all()
    if worker is not threading.current_thread():
        worker.join()
    with _PREVIEW_AUTO_CONDITION:
        if _PREVIEW_AUTO_THREAD is worker:
            _PREVIEW_AUTO_THREAD = None
            _PREVIEW_AUTO_INDEX_JOBS = None
            _PREVIEW_AUTO_STOP = False
            _PREVIEW_AUTO_PENDING = False


def preview_etag(payload: dict[str, Any]) -> dict[str, Any] | None:
    """算 ``/api/media-preview`` 的强 ETag 及本次解析出的只读派生参数。

    QIN-604 AC6：键含素材身份、版本、源文件相对展示路径、源文件 size / mtime_ns、
    宽度、输出格式、MIME 与视频标记。源文件被替换、缩略图格式切换、宽度变化、
    切换素材版本都会得到不同 ETag，不会用 304 把旧图返回给调用方。

    该函数在 ``preview_bytes`` 之前调用：命中 If-None-Match 时直接 304，不触发
    PIL / ffmpeg，也不写缩略图磁盘缓存。输入无法解析时返回 ``None``，由
    ``preview_bytes`` 原样抛出既有的 403 / 404 / 503，不改变错误语义。
    """
    try:
        path = _resolve_input(payload)
        width = int((payload or {}).get("w") or 256)
        width = max(64, min(2048, width))
        video = path.suffix.lower() in _VIDEO_SUFFIXES
        settings = get_thumbnail_settings()
        image_format, format_overridden = _resolve_effective_preview_format(
            settings, payload
        )
        media_type = "image/jpeg" if video else MIME_BY_SUFFIX["." + image_format]
        _, cache_dir = _preview_cache_dir(settings, path)
        # 一次 stat 同时喂给 ETag 键与缩略图缓存键：两次 stat 之间源文件若被替换，
        # ETag 与缓存名会来自不同状态；同请求内复用也省掉一次 Windows 文件状态查询。
        stat = path.stat()
        identity = _preview_source_identity_from_stat(stat, path)
        source = storage.relative_display(path)
        key = "|".join(
            (
                str((payload or {}).get("asset_id") or "").strip(),
                str((payload or {}).get("version_id") or "").strip(),
                source,
                str(width),
                str(stat.st_size),
                str(stat.st_mtime_ns),
                identity,
                media_type,
                image_format,
                "video" if video else "image",
            )
        )
        return {
            "etag": '"{}"'.format(hashlib.sha256(key.encode("utf-8")).hexdigest()[:32]),
            "path": path,
            "settings": settings,
            "cache_dir": cache_dir,
            "source": source,
            "identity": identity,
            "effective_format": image_format,
            "fallback": "webp" if format_overridden else None,
        }
    except (CleanroomException, OSError, ValueError, TypeError, KeyError):
        return None


def preview_bytes(payload: dict[str, Any]) -> dict[str, Any]:
    """给图片/BMP 等返回真实重采样缩略字节；视频走 ffmpeg 抽帧。

    查找顺序：预览缓存（按素材 + 宽度 + 源身份）→ 预生成缩略图产物 → 实时生成。
    命中路径不重新解码源文件；缓存配置越界、磁盘错误、坏文件一律降级为实时
    生成，不把预览整体打成 5xx。
    """
    path = _resolve_input(payload)
    width = int((payload or {}).get("w") or 256)
    width = max(64, min(2048, width))
    video = path.suffix.lower() in _VIDEO_SUFFIXES
    image_format: Literal["png", "jxl", "webp"] = DEFAULT_THUMBNAIL_FORMAT
    media_type = "image/jpeg" if video else MIME_BY_SUFFIX["." + DEFAULT_THUMBNAIL_FORMAT]
    asset_id = str((payload or {}).get("asset_id") or "").strip()
    key = _thumbnail_key(asset_id, path)
    # 路由在同一次请求里先算 ETag，已解析出源文件路径 / 展示路径 / 源身份。
    # 复用这些派生值，避免 Windows 上再跑一遍允许根 realpath 链；非 HTTP 调用
    # 没带这些内部键时仍走原路径，逐项重新解析，语义不变。
    prepared_source = (payload or {}).get("_source")
    source = (
        prepared_source
        if isinstance(prepared_source, str)
        else storage.relative_display(path)
    )

    fallback_reason: str | None = None
    same_suffix_prune = False
    directory: Path | None = None

    try:
        prepared_identity = (payload or {}).get("_identity")
        identity = (
            prepared_identity
            if isinstance(prepared_identity, str)
            else _preview_source_identity(path)
        )
        # 预热线程已取过快照时直接复用，避免每项都重读 media_settings.json。
        prepared_settings = (payload or {}).get("_settings")
        settings = (
            prepared_settings
            if isinstance(prepared_settings, dict)
            else get_thumbnail_settings()
        )
        image_format, format_overridden = _resolve_effective_preview_format(
            settings, payload
        )
        if format_overridden and not video:
            fallback_reason = "webp"
            same_suffix_prune = True
        media_type = "image/jpeg" if video else MIME_BY_SUFFIX["." + image_format]
        # 批量预热会把同一分桶的目录解析结果传进来：目录解析带进程内锁（Windows
        # 并发建目录会撞车），逐项解析等于把整批并发压成串行。
        prepared_dir = (payload or {}).get("_cache_dir")
        if isinstance(prepared_dir, Path):
            directory = prepared_dir
        else:
            _, directory = resolve_cache_directory(settings, path)
        target = directory / _preview_cache_name(
            key, width, identity, video=video, image_format=image_format
        )
    except (CleanroomException, OSError) as exc:
        # 缓存目录不可解析（未登记允许根、目录被移除、磁盘不可用）：降级实时生成。
        # 降级必须留痕：否则「生成了但没落盘」只能靠事后数文件才发现。
        traceback.print_exception(type(exc), exc, exc.__traceback__)
        _count_preview_cache("degraded")
        try:
            data, media_type = _live_preview_bytes(
                path, width, video=video, image_format=image_format
            )
        except CleanroomException as live_exc:
            if (
                not video
                and image_format == "jxl"
                and path.suffix.lower() != ".jxl"
                and live_exc.code in ("FFMPEG_NOT_AVAILABLE", "JXL_ENCODING_FAILED")
            ):
                data, media_type = _live_preview_bytes(
                    path, width, video=False, image_format="webp"
                )
                fallback_reason = "webp"
            else:
                raise
        res: dict[str, Any] = {"bytes": data, "media_type": media_type, "source": source}
        if fallback_reason:
            res["fallback"] = fallback_reason
        return res

    if _cache_is_fresh(target, path):
        cached = _cached_preview_bytes(target)
        if cached is not None:
            _count_preview_cache("hit")
            _prune_stale_preview_cache(
                directory,
                _preview_cache_stem(key, width) + "-",
                target,
                same_suffix_only=same_suffix_prune,
            )
            res = {"bytes": cached, "media_type": media_type, "source": source}
            if fallback_reason:
                res["fallback"] = fallback_reason
            return res
        # 坏缓存（截断 / 非图片）：清掉后按未命中重算。
        with contextlib.suppress(OSError):
            target.unlink()

    if not video and path.suffix.lower() not in _FONT_SUFFIXES:
        try:
            canonical = _canonical_generated_hit(
                settings,
                path,
                key,
                width,
                directory=directory,
                image_format=image_format,
            )
        except (CleanroomException, OSError):
            canonical = None
        if canonical is not None:
            cached = _cached_preview_bytes(canonical)
            if cached is not None:
                _count_preview_cache("hit")
                _prune_stale_preview_cache(
                    directory,
                    _preview_cache_stem(key, width) + "-",
                    canonical,
                    same_suffix_only=same_suffix_prune,
                )
                media_type = MIME_BY_SUFFIX.get(canonical.suffix.lower(), media_type)
                res = {"bytes": cached, "media_type": media_type, "source": source}
                if fallback_reason:
                    res["fallback"] = fallback_reason
                return res

    _count_preview_cache("miss")
    try:
        data, media_type = _live_preview_bytes(
            path, width, video=video, image_format=image_format
        )
    except CleanroomException as live_exc:
        if (
            not video
            and image_format == "jxl"
            and path.suffix.lower() != ".jxl"
            and live_exc.code in ("FFMPEG_NOT_AVAILABLE", "JXL_ENCODING_FAILED")
        ):
            image_format = "webp"
            fallback_reason = "webp"
            same_suffix_prune = True
            target = directory / _preview_cache_name(
                key, width, identity, video=False, image_format="webp"
            )
            data, media_type = _live_preview_bytes(
                path, width, video=False, image_format="webp"
            )
        else:
            raise
    try:
        _atomic_write_bytes(target, data, durable=False)
        # 预热是批量场景：每写一项就扫一遍目录找旧源身份残留是 O(n²)，几百项就会
        # 把并发吃掉。旧文件不会被命中（identity 已变），留给「重建缓存 / 删除缓存」
        # 统一清理，浏览器侧单次预览仍照常清理。
        if not (payload or {}).get("_skip_prune"):
            _prune_stale_preview_cache(
                directory,
                _preview_cache_stem(key, width) + "-",
                target,
                same_suffix_only=same_suffix_prune,
            )
    except (CleanroomException, OSError):
        # 写盘失败不影响本次预览可用性，但如实记为降级，下次仍会重试落盘。
        _count_preview_cache("degraded")
    res = {"bytes": data, "media_type": media_type, "source": source}
    if fallback_reason:
        res["fallback"] = fallback_reason
    return res


def _video_frame_bytes(path: Path, width: int) -> bytes:
    ffmpeg = _tool("ffmpeg")
    import tempfile

    with tempfile.TemporaryDirectory() as tmp:
        target = Path(tmp) / "frame.jpg"
        completed = _run(
            [
                ffmpeg,
                "-y",
                "-threads",
                "1",
                "-i",
                str(path),
                "-frames:v",
                "1",
                "-vf",
                f"scale={width}:-1",
                str(target),
            ]
        )
        if completed.returncode != 0 or not target.is_file():
            _unavailable("/api/media", "MEDIA_PROCESS_FAILED", "视频抽帧失败")
        return target.read_bytes()


# ---------------------------------------------------------------------------
# 波形（ffmpeg 解码 → 固定桶 RMS 包络）
# ---------------------------------------------------------------------------


def _pcm_envelope(path: Path) -> tuple[list[tuple[float, float]], float]:
    """把音频解码为 16-bit PCM 并按固定桶算真实包络，返回 (桶, 时长秒)。

    波形接口与音频缩略图共用这一条实现，禁止出现第二套采样口径。
    """
    ffmpeg = _tool("ffmpeg")
    import array
    import tempfile

    with tempfile.TemporaryDirectory() as tmp:
        target = Path(tmp) / "audio.pcm"
        completed = _run(
            [
                ffmpeg,
                "-y",
                "-threads",
                "1",
                "-i",
                str(path),
                "-vn",
                "-f",
                "s16le",
                "-acodec",
                "pcm_s16le",
                "-ac",
                "1",
                "-ar",
                "16000",
                str(target),
            ]
        )
        if completed.returncode != 0 or not target.is_file():
            # 有视频但无音频流属请求错误；其它失败按 503 失败关闭。
            raise CleanroomException(400, "NO_AUDIO_STREAM", "该文件没有可解码的音频流")
        pcm = target.read_bytes()
    if len(pcm) < 2:
        raise CleanroomException(400, "NO_AUDIO_STREAM", "该文件没有可解码的音频流")
    samples = array.array("h")
    samples.frombytes(pcm[: len(pcm) - (len(pcm) % 2)])
    if not samples:
        raise CleanroomException(400, "NO_AUDIO_STREAM", "该文件没有可解码的音频流")
    sample_rate = 16000
    duration = len(samples) / float(sample_rate)
    bucket_count = min(WAVEFORM_BUCKETS, max(1, len(samples)))
    buckets: list[tuple[float, float]] = []
    size = len(samples) / float(bucket_count)
    for index in range(bucket_count):
        start = int(index * size)
        end = max(start + 1, int((index + 1) * size))
        chunk = samples[start:end]
        if not chunk:
            buckets.append((0.0, 0.0))
            continue
        minimum = min(chunk) / 32768.0
        maximum = max(chunk) / 32768.0
        buckets.append((round(minimum, 6), round(maximum, 6)))
    return buckets, duration


def waveform(payload: dict[str, Any]) -> dict[str, Any]:
    """用 ffmpeg 把音频解码为 16-bit PCM，再按固定桶算真实 RMS 包络。

    无音频流 → 400；ffmpeg 缺失或失败 → 503；**禁止**随机/常量假曲线。
    """
    path = _resolve_input(payload)
    buckets, duration = _pcm_envelope(path)
    return {
        "duration": round(duration, 4),
        "minimum": [b[0] for b in buckets],
        "maximum": [b[1] for b in buckets],
        "bucket_count": len(buckets),
        "sample_rate": 16000,
        "data_status": "ok",
        "data_gaps": [],
    }


# ---------------------------------------------------------------------------
# 转码
# ---------------------------------------------------------------------------


#: 项目级媒体阶段到标准工作区子目录的映射（QIN-754）。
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


def _resolve_project_name(project_id: str, project_name: str | None = None) -> str:
    """获取项目可读名用于生成目录前缀；未传入时从项目中心查询，缺失则安全回落 project_id。"""
    explicit = str(project_name or "").strip()
    if explicit:
        return explicit
    from gw.projects_hub import service as projects_service_module

    try:
        project = projects_service_module.default_projects_service.get_project(project_id)
        if project and getattr(project, "name", None):
            return str(project.name)
    except CleanroomException:
        pass
    return project_id


def resolve_project_media_target(
    project_id: str,
    stage_or_bucket: str,
    *,
    prefix: str = "media",
    ext: str = ".bin",
    filename_hint: str = "",
    project_name: str | None = None,
    episode_code: str | None = None,
    create: bool = True,
) -> tuple[str, Path, str]:
    """解析项目级媒体的分桶落盘目标 `(逻辑相对路径, 绝对文件路径, 标准桶名)`。

    桶内文件名严格纯 ASCII 且携带 UTC 时间戳 + 短随机 ID，确保并发写入零覆盖。
    """
    pid = str(project_id or "").strip()
    if not pid:
        raise CleanroomException(400, "INVALID_REQUEST", "project_id 不能为空")
    stage_key = str(stage_or_bucket or "").strip().lower()
    bucket = PROJECT_STAGE_BUCKET_MAP.get(stage_key)
    if bucket is None:
        raise CleanroomException(400, "INVALID_PROJECT_BUCKET", f"非法的项目阶段子目录：{stage_or_bucket}")
    resolved_name = _resolve_project_name(pid, project_name)
    target_dir = storage.resolve_project_workspace_dir(
        pid,
        resolved_name,
        bucket=bucket,
        episode_code=episode_code,
        create=create,
    )
    stamp = datetime.now(UTC).strftime("%Y%m%dT%H%M%SZ")
    short_token = uuid4().hex[:8]
    safe_prefix = storage.sanitize_ascii_media_filename(
        prefix,
        default_stem="media",
        max_len=24,
    ).split(".")[0]
    if filename_hint:
        safe_hint = storage.sanitize_ascii_media_filename(
            filename_hint,
            default_stem=safe_prefix,
            default_ext=ext,
            max_len=56,
        )
        filename = f"{safe_prefix}_{stamp}_{short_token}_{safe_hint}"
    else:
        clean_ext = "".join(ch for ch in str(ext or "").lstrip(".") if ch.isascii() and ch.isalnum()).lower()[:16]
        filename = f"{safe_prefix}_{stamp}_{short_token}.{clean_ext}" if clean_ext else f"{safe_prefix}_{stamp}_{short_token}"
    relative_path = storage.format_project_media_relative_path(
        pid,
        resolved_name,
        bucket,
        filename,
        episode_code=episode_code,
    )
    return relative_path, target_dir / filename, bucket


def persist_project_media_output(
    project_id: str,
    stage_or_bucket: str,
    *,
    data: bytes | None = None,
    source_path: Path | None = None,
    filename_hint: str = "",
    prefix: str = "media",
    ext: str = ".bin",
    kind: str = "video",
    name: str | None = None,
    project_name: str | None = None,
    episode_code: str | None = None,
    metadata: dict[str, Any] | None = None,
) -> dict[str, Any]:
    """统一项目媒体分桶落盘并登记资产：先原子写盘、成功后再写注册表。"""
    from gw.asset_registry import repository as asset_repo

    if data is None:
        if source_path is None or not Path(source_path).is_file():
            raise CleanroomException(400, "INVALID_REQUEST", "缺少可落盘的媒体字节或源文件")
        raw_bytes = Path(source_path).read_bytes()
    else:
        raw_bytes = bytes(data)

    relative_path, target_path, bucket = resolve_project_media_target(
        project_id,
        stage_or_bucket,
        prefix=prefix,
        ext=ext,
        filename_hint=filename_hint,
        project_name=project_name,
        episode_code=episode_code,
        create=True,
    )
    existed = target_path.exists()
    size = storage.write_file_atomic(target_path, raw_bytes)
    digest = hashlib.sha256(raw_bytes).hexdigest()
    try:
        asset = asset_repo.register_project_media_asset(
            project_id=project_id,
            bucket=bucket,
            display_path=relative_path,
            name=name or target_path.name,
            kind=kind,
            size_bytes=size,
            sha256=digest,
            episode_code=episode_code,
            metadata=metadata,
        )
    except Exception:
        if not existed:
            with contextlib.suppress(OSError):
                target_path.unlink(missing_ok=True)
        raise
    return {
        "asset_id": asset["asset_id"],
        "project_id": project_id,
        "bucket": bucket,
        "episode_code": storage.sanitize_episode_subdir(episode_code) if (episode_code and bucket in storage.EPISODE_SCOPED_BUCKETS) else None,
        "output": relative_path,
        "bytes": size,
        "sha256": digest,
        "storage_domain": asset.get("storage_domain", "project_owned"),
        "asset": asset,
    }


def transcode(payload: dict[str, Any]) -> dict[str, Any]:
    """用 ffmpeg 真实转码（默认 H.264 MP4）；绑定 project_id 时按项目分桶落盘并登记资产。"""
    path = _resolve_input(payload)
    ffmpeg = _tool("ffmpeg")
    project_id = str((payload or {}).get("project_id") or "").strip()
    if project_id:
        from gw.asset_registry import repository as asset_repo

        stage = str((payload or {}).get("bucket") or (payload or {}).get("stage") or "04_clips").strip()
        episode_code = str((payload or {}).get("episode_code") or "").strip() or None
        relative_output, target, bucket = resolve_project_media_target(
            project_id,
            stage,
            prefix="clip",
            ext=".mp4",
            project_name=(payload or {}).get("project_name"),
            episode_code=episode_code,
            create=True,
        )
        size = _transcode_video_file(path, target, ffmpeg=ffmpeg)
        asset = asset_repo.register_project_media_asset(
            project_id=project_id,
            bucket=bucket,
            display_path=relative_output,
            name=target.name,
            kind="video",
            size_bytes=size,
            episode_code=episode_code,
            metadata={"source": "transcode"},
        )
        return {
            "source": storage.relative_display(path),
            "output": relative_output,
            "bytes": size,
            "project_id": project_id,
            "bucket": bucket,
            "episode_code": storage.sanitize_episode_subdir(episode_code) if (episode_code and bucket in storage.EPISODE_SCOPED_BUCKETS) else None,
            "asset_id": asset["asset_id"],
            "storage_domain": asset.get("storage_domain", "project_owned"),
            "data_status": "ok",
            "data_gaps": [],
        }
    out_dir = _output_dir("transcode")
    target = out_dir / _transcode_output_name(path)
    size = _transcode_video_file(path, target, ffmpeg=ffmpeg)
    return {
        "source": storage.relative_display(path),
        "output": target.resolve()
        .relative_to(storage.data_root().resolve())
        .as_posix(),
        "bytes": size,
        "data_status": "ok",
        "data_gaps": [],
    }


def _transcode_output_name(path: Path) -> str:
    stat = path.stat()
    identity = "|".join(
        (storage.relative_display(path), str(stat.st_size), str(stat.st_mtime_ns))
    )
    digest = hashlib.sha256(identity.encode("utf-8")).hexdigest()[:32]
    return f"{digest}.mp4"


def _transcode_video_file(path: Path, target: Path, *, ffmpeg: str | None = None) -> int:
    ffmpeg = ffmpeg or _tool("ffmpeg")
    partial = target.parent / f".{target.stem}.{uuid4().hex[:8]}.part{target.suffix}"
    try:
        completed = _run(
            [
                ffmpeg,
                "-y",
                "-i",
                str(path),
                "-c:v",
                "libx264",
                "-preset",
                "veryfast",
                "-crf",
                "23",
                "-c:a",
                "aac",
                "-movflags",
                "+faststart",
                str(partial),
            ]
        )
        if completed.returncode != 0 or not partial.is_file():
            _unavailable("/api/media", "MEDIA_PROCESS_FAILED", "媒体转码失败")
        os.replace(partial, target)
    except Exception:
        with contextlib.suppress(OSError):
            partial.unlink(missing_ok=True)
        raise
    return int(target.stat().st_size)


def _transcode_thumbnail_video(
    path: Path,
    settings: dict[str, Any],
    *,
    replace_existing: bool,
) -> dict[str, Any]:
    cache_label, directory = resolve_cache_directory(settings, path)
    name = _transcode_output_name(path)
    target = directory / name
    output = "{}/{}".format(cache_label.rstrip("/\\"), name)
    if not replace_existing and _transcode_cache_is_fresh(target, path):
        return {"status": "cached", "output": output, "bytes": int(target.stat().st_size)}
    size = _transcode_video_file(path, target)
    return {"status": "generated", "output": output, "bytes": size}


def _transcode_cache_is_fresh(target: Path, source: Path) -> bool:
    try:
        target_stat = target.stat()
        return (
            target.is_file()
            and target_stat.st_size > 0
            and target_stat.st_mtime_ns >= source.stat().st_mtime_ns
        )
    except OSError:
        return False


# ---------------------------------------------------------------------------
# 下载输出（只允许数据目录内）
# ---------------------------------------------------------------------------


def download_path(payload: dict[str, Any]) -> dict[str, Any]:
    """所有显式路径和ID推导候选均只准入受管产物目录（旧 media_output 与新 projects_root），不能触达内部状态。"""
    raw_target = str((payload or {}).get("path") or "").strip()
    if not raw_target:
        asset_id = str((payload or {}).get("asset_id") or "").strip()
        if not asset_id:
            raise CleanroomException(400, "INVALID_REQUEST", "缺少 path 或 asset_id")
        from gw.asset_registry import repository as asset_repo

        try:
            record = asset_repo.get_asset(asset_id)
        except CleanroomException:
            record = None
        if isinstance(record, dict):
            display = str(record.get("display_path") or "").replace("\\", "/")
            meta_obj = record.get("metadata") if isinstance(record.get("metadata"), dict) else {}
            path_root_type = str(
                record.get("path_root_type") or meta_obj.get("path_root_type") or ""
            ).strip()
            workspace_relpath = str(
                record.get("workspace_relpath") or meta_obj.get("workspace_relpath") or ""
            ).strip()
            expected_pid = str(record.get("project_id") or "").strip() or None
            if (
                path_root_type == storage.PATH_ROOT_TYPE_PROJECT_WORKSPACE
                and workspace_relpath
                and expected_pid
            ):
                candidate = storage.resolve_project_workspace_relative_path(
                    expected_pid,
                    workspace_relpath,
                    must_exist=True,
                )
                return {
                    "path": candidate,
                    "relative_path": display or workspace_relpath,
                    "filename": str((payload or {}).get("name") or candidate.name),
                }
            if display.startswith(f"{storage.PROJECT_MEDIA_PREFIX}/"):
                candidate = storage.resolve_project_media_path(
                    display,
                    must_exist=True,
                    expected_project_id=expected_pid,
                )
                return {
                    "path": candidate,
                    "relative_path": display,
                    "filename": str((payload or {}).get("name") or candidate.name),
                }
        for relative, candidate in storage.iter_output_paths("media_output"):
            if (
                candidate.name.startswith(asset_id + ".")
                or candidate.name.startswith(asset_id + "-")
                or candidate.stem == asset_id
                or candidate.stem.startswith(asset_id + "_")
            ):
                return {
                    "path": candidate,
                    "relative_path": relative,
                    "filename": candidate.name,
                }
        raise CleanroomException(404, "FILE_NOT_FOUND", "没有可下载的输出文件")
    resolved = storage.resolve_output_path(raw_target)
    normalized_target = raw_target.replace("\\", "/")
    if normalized_target.startswith(f"{storage.PROJECT_MEDIA_PREFIX}/"):
        relative = normalized_target
    else:
        relative = resolved.relative_to(storage.data_root().resolve()).as_posix()
    return {
        "path": resolved,
        "relative_path": relative,
        "filename": str((payload or {}).get("name") or resolved.name),
    }


# ---------------------------------------------------------------------------
# 远端图片（httpx 真实抓取 + SSRF 防护 + 大小上限）
# ---------------------------------------------------------------------------


def _guard_url(url: str) -> None:
    """SSRF 防护：只允许 http/https，且拒绝内网/回环/链路本地地址。

    例外：显式允许的本地联调主机（127.0.0.1 / localhost），便于本机 Provider 联调。
    """
    try:
        parsed = urlparse(url)
    except ValueError as e:
        raise CleanroomException(400, "INVALID_URL", "URL 不合法") from e
    if parsed.scheme not in ("http", "https"):
        raise CleanroomException(400, "INVALID_URL", "只接受 http/https URL")
    if parsed.username is not None or parsed.password is not None:
        raise CleanroomException(400, "INVALID_URL", "URL不允许包含凭据")
    host = (parsed.hostname or "").strip().lower()
    if not host:
        raise CleanroomException(400, "INVALID_URL", "URL 缺少主机名")
    if host in ALLOWED_INTERNAL_HOSTS:
        return
    # 解析全部地址：任一解析结果落在受限网段即拒绝（防止 DNS 重绑定）。
    try:
        infos = socket.getaddrinfo(
            host, parsed.port or (443 if parsed.scheme == "https" else 80)
        )
    except socket.gaierror as e:
        raise CleanroomException(400, "INVALID_URL", "主机名无法解析") from e
    for info in infos:
        address = info[4][0]
        try:
            ip = ipaddress.ip_address(address)
        except ValueError as e:
            raise CleanroomException(400, "INVALID_URL", "解析出的地址不合法") from e
        if (
            ip.is_private
            or ip.is_loopback
            or ip.is_link_local
            or ip.is_reserved
            or ip.is_multicast
        ):
            raise CleanroomException(
                403, "SSRF_BLOCKED", "该地址属于受限网段，已拒绝请求"
            )


def detect_image_format(data: bytes) -> tuple[str, str] | None:
    """按文件魔数识别合法图片格式，返回 (扩展名, MIME)；非法返回 None。"""
    if not data:
        return None
    if data.startswith(b"\x89PNG\r\n\x1a\n"):
        return ".png", "image/png"
    if data.startswith(b"\xff\xd8\xff"):
        return ".jpg", "image/jpeg"
    if data.startswith((b"GIF87a", b"GIF89a")):
        return ".gif", "image/gif"
    if len(data) >= 12 and data[:4] == b"RIFF" and data[8:12] == b"WEBP":
        return ".webp", "image/webp"
    return None


def download_remote_image_bytes(
    url: str, *, timeout: float = 20.0
) -> tuple[bytes, str]:
    """在 SSRF 守卫与 16MB 上限下抓回远端图片字节，禁止重定向。"""
    clean_url = str(url or "").strip()
    if not clean_url:
        raise CleanroomException(502, "UPSTREAM_INVALID_IMAGE", "上游未返回有效图片地址")
    _guard_url(clean_url)
    try:
        import httpx
    except Exception:
        raise CleanroomException(
            503, "HTTPX_NOT_AVAILABLE", "未安装 httpx，无法抓取远端图片"
        ) from None
    try:
        with (
            httpx.Client(
                timeout=httpx.Timeout(float(timeout), connect=10.0),
                follow_redirects=False,
                trust_env=False,
            ) as client,
            client.stream(
                "GET", clean_url, headers={"User-Agent": "Gods-Workbench/cleanroom"}
            ) as response,
        ):
            if 300 <= response.status_code < 400:
                raise CleanroomException(
                    502, "UPSTREAM_INVALID_IMAGE", "远端图片返回未授权重定向，已拒绝抓取"
                )
            if not 200 <= response.status_code < 300:
                raise CleanroomException(
                    502, "UPSTREAM_INVALID_IMAGE", "远端图片下载失败"
                )
            content_type = response.headers.get("content-type") or ""
            content = bytearray()
            for chunk in response.iter_bytes(chunk_size=65536):
                if len(content) + len(chunk) > MAX_REMOTE_BYTES:
                    raise CleanroomException(
                        413, "PAYLOAD_TOO_LARGE", "远端图片超过16MB上限"
                    )
                content.extend(chunk)
    except CleanroomException:
        raise
    except httpx.TimeoutException:
        raise CleanroomException(
            504, "UPSTREAM_TIMEOUT", "抓取上游生成图片超时"
        ) from None
    except Exception:
        raise CleanroomException(
            502, "UPSTREAM_CONNECTION_FAILED", "抓取上游生成图片失败"
        ) from None
    if not content:
        raise CleanroomException(502, "UPSTREAM_INVALID_IMAGE", "远端图片内容为空")
    return bytes(content), content_type


def fetch_remote_image(payload: dict[str, Any]) -> dict[str, Any]:
    """真实抓取远端图片并落盘到数据目录；失败 503，越界 400/403。"""
    url = str((payload or {}).get("url") or "").strip()
    if not url:
        raise CleanroomException(400, "INVALID_REQUEST", "缺少 url")
    _guard_url(url)
    try:
        import httpx
    except Exception:
        _unavailable(
            "/api/online-image", "HTTPX_NOT_AVAILABLE", "未安装 httpx，无法抓取远端图片"
        )
    try:
        with httpx.Client(
            timeout=20.0, follow_redirects=False, trust_env=False
        ) as client, client.stream(
            "GET", url, headers={"User-Agent": "Gods-Workbench/cleanroom"}
        ) as response:
            if not 200 <= response.status_code < 300:
                _unavailable(
                    "/api/online-image",
                    "REMOTE_FETCH_FAILED",
                    "远端图片未返回成功状态",
                )
            content_type = response.headers.get("content-type") or ""
            content = bytearray()
            for chunk in response.iter_bytes(chunk_size=65536):
                if len(content) + len(chunk) > MAX_REMOTE_BYTES:
                    raise CleanroomException(
                        413, "PAYLOAD_TOO_LARGE", "远端图片超过16MB上限"
                    )
                content.extend(chunk)
    except CleanroomException:
        raise
    except Exception:
        _unavailable("/api/online-image", "REMOTE_FETCH_FAILED", "远端图片抓取失败")
    if not content:
        _unavailable("/api/online-image", "REMOTE_FETCH_FAILED", "远端图片内容为空")
    import hashlib

    project_id = str((payload or {}).get("project_id") or "").strip()
    if project_id:
        url_digest = hashlib.sha256(url.encode("utf-8")).hexdigest()[:12]
        persisted = persist_project_media_output(
            project_id,
            "02_references",
            data=bytes(content),
            prefix="online",
            ext=".img",
            filename_hint=f"{url_digest}.img",
            kind="image",
            project_name=(payload or {}).get("project_name"),
            metadata={"source": "online_image", "url": url, "content_type": content_type},
        )
        return {
            "url": url,
            "output": persisted["output"],
            "bytes": persisted["bytes"],
            "content_type": content_type,
            "project_id": project_id,
            "bucket": persisted["bucket"],
            "asset_id": persisted["asset_id"],
            "storage_domain": persisted["storage_domain"],
            "data_status": "ok",
            "data_gaps": [],
        }

    out_dir = _output_dir("online")
    # 确定性文件名：用 URL 的 SHA-256 摘要前缀，避免跨进程非确定（不依赖 hash()）。
    name = "online-{}.img".format(hashlib.sha256(url.encode("utf-8")).hexdigest()[:16])
    target = out_dir / name
    target.write_bytes(content)
    return {
        "url": url,
        "output": target.relative_to(storage.data_root().resolve()).as_posix(),
        "bytes": len(content),
        "content_type": content_type,
        "data_status": "ok",
        "data_gaps": [],
    }


# ---------------------------------------------------------------------------
# 后台缩略图任务（真实执行 + JsonState 落盘，可回读）
# ---------------------------------------------------------------------------


def _job_state() -> storage.JsonState:
    return storage.JsonState(
        NS_JOBS, lambda: {"revision": 1, "sequence": 0, "jobs": {}}
    )


def run_background_thumbnail(payload: dict[str, Any]) -> tuple[str, str]:
    """真实生成缩略图并登记为一个可回读的后台任务。

    与 ``generate_thumbnail`` 使用同一真实实现，不做假进度：
    任务在返回前已完成，状态为 ``succeeded``，``progress`` 与结果均为真实计数。
    """
    with manual_preview_activity():
        result = generate_thumbnail(payload)
    file_name = Path(result["output"]).name if result.get("output") else ""
    total = max(1, len(result.get("items") or []))

    def mutate(raw: dict[str, Any]) -> tuple[str, dict[str, Any]]:
        raw["sequence"] = int(raw.get("sequence", 0)) + 1
        job_id = f"tjob_{raw['sequence']:04d}"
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

    job_id, _ = _job_state().mutate(mutate)
    return job_id, f"/api/asset-thumbnails/jobs/{job_id}"


# ---------------------------------------------------------------------------
# 全库预览缓存预热（QIN-519：创作者显式触发，真异步守护线程）
# ---------------------------------------------------------------------------

PREVIEW_ALL_SCOPE = "library"
PREVIEW_ALL_WIDTH = 256
#: fill：增量补齐（已有新鲜缓存跳过）；rebuild：先清空整棵缓存树再全量重生成。
PREVIEW_ALL_MODES = ("fill", "rebuild")
# 限速：每批之间让出 20ms，避免全库预热打满创作者 PC 或 NAS 的 CPU。
PREVIEW_ALL_THROTTLE_SECONDS = 0.02
# 并发度：桌面工作台需同时服务 WebView2 与主 API 响应，基于 CPU 核数采取保守
# 并发上限，避免无节制拉起过多 PIL/ffmpeg 解码线程或子进程打满 CPU。
PREVIEW_ALL_DEFAULT_WORKERS = 4
PREVIEW_ALL_MAX_WORKERS = 8
_PREVIEW_ALL_FLUSH_EVERY = 10
# 状态写入的瞬时冲突重试次数（Windows 上并发读 + os.replace 会短暂 PermissionError）。
_PREVIEW_ALL_WRITE_ATTEMPTS = 5
# 本进程内真正存活的预热任务；进程重启后该集合为空，据此识别遗留 running 记录。
_PREVIEW_ALL_LIVE: set[str] = set()
_PREVIEW_ALL_LIVE_LOCK = threading.Lock()


def _preview_all_asset_ids() -> list[str]:
    """全库可预热素材 id（预热范围，不生成任何东西）。

    QIN-525：枚举口径统一收敛到注册表的 ``preview_asset_ids()``，与资产面板
    facets 同源；不再按顶层 ``kind`` 白名单过滤，否则 ``kind="indexed"`` 的
    索引素材会被整体漏掉，任务空跑却报「已完成」。
    """
    from gw.asset_registry import repository as asset_repo

    try:
        return asset_repo.preview_asset_ids()
    except Exception:  # noqa: BLE001 - 注册表不可读时按空范围失败关闭，不越权预热
        return []


def _preview_cache_hit(
    asset_id: str,
    path: Path,
    width: int,
    settings: dict[str, Any],
    *,
    directory: Path | None = None,
) -> bool:
    """与 ``preview_bytes`` 同一口径探测缓存是否新鲜（只 stat，不解码不读字节）。

    探测本身失败（目录不可解析、源文件 stat 失败等）一律按「未命中」处理：
    命中判定只是省一次生成，不能因为它把可生成的项记成失败。

    ``directory`` 由批量预热传入：缓存目录按源目录分桶，同一分桶在一次预热里
    解析一次即可，逐项解析会把进程内的目录锁压成串行瓶颈。
    """
    try:
        image_format = _thumbnail_format(settings)
        identity = _preview_source_identity(path)
        if directory is None:
            _, directory = resolve_cache_directory(settings, path)
        key = _thumbnail_key(asset_id, path)
        video = path.suffix.lower() in _VIDEO_SUFFIXES
        target = directory / _preview_cache_name(
            key, width, identity, video=video, image_format=image_format
        )
        return _cache_is_fresh(target, path)
    except (CleanroomException, OSError):
        return False


def _update_preview_all_job(job_id: str, **changes: Any) -> None:
    """按稳定 job_id 局部更新任务记录；任务已被清理时静默跳过。

    Windows 上 ``os.replace`` 与并发读取存在共享冲突（``PermissionError``），
    瞬时冲突重试即可；写入彻底失败也不允许把异常抛回预热线程——否则线程静默
    死亡，任务永久停在 ``running``，把后续所有预热请求一起顶死。
    """

    def mutate(raw: dict[str, Any]) -> Any:
        job = (raw.get("jobs") or {}).get(job_id)
        if job is None:
            return None
        job.update(changes)
        raw["revision"] = int(raw.get("revision") or 1) + 1
        return job

    for attempt in range(_PREVIEW_ALL_WRITE_ATTEMPTS):
        try:
            _job_state().mutate(mutate)
            return
        except OSError:
            if attempt + 1 >= _PREVIEW_ALL_WRITE_ATTEMPTS:
                raise
            time.sleep(0.02 * (attempt + 1))


def _mark_preview_all_live(job_id: str, live: bool) -> None:
    """登记本进程内真正存活的预热任务；用于识别重启后遗留的 ``running`` 记录。"""
    with _PREVIEW_ALL_LIVE_LOCK:
        if live:
            _PREVIEW_ALL_LIVE.add(job_id)
        else:
            _PREVIEW_ALL_LIVE.discard(job_id)


def _preview_all_live(job_id: str) -> bool:
    with _PREVIEW_ALL_LIVE_LOCK:
        return job_id in _PREVIEW_ALL_LIVE


class _PreviewAllControl:
    """运行中任务的暂停 / 继续 / 取消信号（进程内，不落盘）。

    只做信号，不改任务状态：状态由驱动线程在安全点写入，避免 API 线程与
    预热线程互相覆盖 ``status``。
    """

    def __init__(self) -> None:
        self._cancel = threading.Event()
        # 置位 = 允许继续；清除 = 暂停中。
        self._running = threading.Event()
        self._running.set()

    def pause(self) -> None:
        self._running.clear()

    def resume(self) -> None:
        self._running.set()

    def cancel(self) -> None:
        self._cancel.set()
        # 唤醒正在等待「继续」的驱动线程，否则取消在暂停态下永远不生效。
        self._running.set()

    @property
    def cancelled(self) -> bool:
        return self._cancel.is_set()

    @property
    def paused(self) -> bool:
        return not self._running.is_set()

    def wait_until_runnable(self, *, tick: float = 0.15) -> bool:
        """阻塞到可继续；返回 ``True`` 表示已被取消、应立即终止。"""
        while not self._running.wait(timeout=tick):
            if self._cancel.is_set():
                return True
        return self._cancel.is_set()


_PREVIEW_ALL_CONTROLS: dict[str, _PreviewAllControl] = {}
_PREVIEW_ALL_CONTROL_LOCK = threading.Lock()


def _preview_all_control(job_id: str) -> _PreviewAllControl:
    with _PREVIEW_ALL_CONTROL_LOCK:
        control = _PREVIEW_ALL_CONTROLS.get(job_id)
        if control is None:
            control = _PreviewAllControl()
            _PREVIEW_ALL_CONTROLS[job_id] = control
        return control


def _drop_preview_all_control(job_id: str, control: _PreviewAllControl | None = None) -> None:
    """移除任务的信号对象；只删自己那一份，避免误删同 id 的新任务。"""
    with _PREVIEW_ALL_CONTROL_LOCK:
        if control is None or _PREVIEW_ALL_CONTROLS.get(job_id) is control:
            _PREVIEW_ALL_CONTROLS.pop(job_id, None)


def _preview_all_workers(payload: dict[str, Any] | None) -> int:
    """并发度：显式 ``workers`` 优先，否则按 CPU 数收敛到默认值。"""
    raw = (payload or {}).get("workers")
    if raw is not None:
        try:
            requested = int(raw)
        except (TypeError, ValueError):
            raise CleanroomException(
                400,
                "INVALID_PREVIEW_WORKERS",
                f"workers 必须是 1 到 {PREVIEW_ALL_MAX_WORKERS} 的整数",
            ) from None
        return max(1, min(PREVIEW_ALL_MAX_WORKERS, requested))
    cpu = os.cpu_count() or 4
    return max(1, min(PREVIEW_ALL_DEFAULT_WORKERS, max(1, cpu // 4)))


def _run_preview_all(
    job_id: str,
    asset_ids: list[str],
    width: int,
    throttle: float,
    *,
    mode: str = "fill",
    workers: int = 1,
    resolved_paths: dict[str, Path] | None = None,
    manual_work_started: bool = False,
) -> None:
    """预热线程入口：兜住任何逃逸异常，保证任务不会永久停在 ``running``。"""
    try:
        _drive_preview_all(
            job_id,
            asset_ids,
            width,
            throttle,
            mode=mode,
            workers=workers,
            resolved_paths=resolved_paths,
        )
    except BaseException as exc:  # noqa: BLE001 - 线程死亡必须收敛为可见失败
        _fail_preview_all_job(job_id, "PREVIEW_ALL_CRASHED", exc)
    finally:
        _mark_preview_all_live(job_id, False)
        if manual_work_started:
            _end_manual_preview_activity()


def _fail_preview_all_job(job_id: str, code: str, exc: BaseException) -> None:
    """把任务收敛为 ``failed`` 并留下栈证据；连状态都写不进时只能吞掉。"""
    traceback.print_exception(type(exc), exc, exc.__traceback__)
    try:
        _update_preview_all_job(
            job_id,
            status="failed",
            state="failed",
            error=code,
            finished_at=storage.now_iso(),
        )
    except Exception as exc:  # noqa: BLE001 - 状态文件不可写时已无补救余地
        _PREVIEW_AUTO_LOG.warning("写入预览全量任务失败状态异常 %s: %s", job_id, exc)


def _drive_preview_all(
    job_id: str,
    asset_ids: list[str],
    width: int,
    throttle: float,
    *,
    mode: str = "fill",
    workers: int = 1,
    resolved_paths: dict[str, Path] | None = None,
) -> None:
    """守护线程主体：按批并发预热，已有新鲜缓存直接跳过（幂等），单项失败不中断整批。

    ``mode="rebuild"`` 时先清空整棵预览缓存树再全量重生成；清空失败按失败关闭，
    绝不在「没清掉旧缓存」的情况下继续冒充重建。

    并发按批提交（每批 ``workers`` 的两倍），批边界检查暂停/取消信号：既不把
    完成度写成猜值，也让取消/暂停在百毫秒级生效；已在飞行中的项会跑完再退。
    """
    started = time.monotonic()
    total = len(asset_ids)
    generated = skipped = failed = cleared = 0
    processed = 0
    last_flush = 0.0
    control = _preview_all_control(job_id)
    try:
        settings: dict[str, Any] | None = get_thumbnail_settings()
    except CleanroomException:
        settings = None
    if mode == "rebuild":
        if settings is None:
            _update_preview_all_job(
                job_id,
                status="failed",
                state="failed",
                error="PREVIEW_CACHE_UNAVAILABLE",
                finished_at=storage.now_iso(),
            )
            return
        try:
            root = cache_root_path(settings)
            cleared = _delete_cache_artifacts(root)
            _prune_empty_dirs(root)
        except (CleanroomException, OSError):
            _update_preview_all_job(
                job_id,
                status="failed",
                state="failed",
                error="PREVIEW_CACHE_CLEAR_FAILED",
                finished_at=storage.now_iso(),
            )
            return

    # 源文件路径由启动方一次读完（枚举 + 解析合并成一次注册表读取）；为空时按
    # 既有口径回落：逐项解析会慢，但只在注册表合并读取不可用时发生。
    resolved: dict[str, Path] = {
        str(k): v for k, v in (resolved_paths or {}).items() if isinstance(v, Path)
    }
    if not resolved and asset_ids:
        try:
            from gw.asset_registry import repository as asset_repo

            resolved = asset_repo.media_files(asset_ids)
        except Exception:  # noqa: BLE001 - 批量预解析失败不改变逐项失败语义
            resolved = {}
    # 缓存目录按「源目录分桶」，一次预热里同一分桶只解析一次：解析入口带进程内
    # 锁（Windows 并发建目录会撞车），逐项解析会把整批并发压回串行（实测每项
    # 4.5ms × 每项两次 × 354 项 ≈ 3.2 秒纯排队）。
    cache_dirs: dict[Path, Path] = {}
    cache_dir_lock = threading.Lock()
    # 先串行把这一批涉及的分桶解析好：让 12/16 路线程开局同时抢同一把目录锁会
    # 在开头排出一段纯等待（实测每项 4.5ms、并发下中位排队到 50ms）。
    bucket_samples: dict[Path, Path] = {}
    for _path in resolved.values():
        bucket_samples.setdefault(_path.parent, _path)
    for _sample in bucket_samples.values():
        try:
            _, _directory = resolve_cache_directory(settings, _sample)
        except (CleanroomException, OSError):
            # 该分桶解析不了：留给 worker 现场解析并按既有降级语义处理。
            continue
        cache_dirs[_sample.parent] = _directory

    def cache_directory_for(path: Path) -> Path:
        bucket = path.parent
        with cache_dir_lock:
            cached = cache_dirs.get(bucket)
        if cached is not None:
            return cached
        _, directory = resolve_cache_directory(settings, path)
        with cache_dir_lock:
            cache_dirs[bucket] = directory
        return directory

    def warm_one(asset_id: str) -> str:
        """单项预热结果；任何异常都折算成该项失败，绝不冒泡打断整批。"""
        try:
            path = resolved.get(asset_id)
            if path is None:
                path = _registry_path(asset_id)
            # 目录只解析一次：命中判定和落盘用同一份，避免每项两次抢同一把锁。
            directory = cache_directory_for(path)
            if (
                mode != "rebuild"
                and settings is not None
                and _preview_cache_hit(
                    asset_id,
                    path,
                    width,
                    settings,
                    directory=directory,
                )
            ):
                return "skipped"
            # 生成与落盘完全复用浏览器预览同一条路径，不做第二套实现；把已解析
            # 的 path / 设置快照传进去只是省掉重复读取，不改落盘口径。
            preview_bytes(
                {
                    "asset_id": asset_id,
                    "w": width,
                    "_resolved_path": path,
                    "_settings": settings,
                    "_cache_dir": directory,
                    "_skip_prune": True,
                }
            )
            return "generated"
        except Exception as exc:  # noqa: BLE001 - 坏文件/解码异常只影响该项
            # 单项失败必须在日志里留痕：否则全库预热只会给一个失败计数，无从定位。
            traceback.print_exception(type(exc), exc, exc.__traceback__)
            return "failed"

    def flush(force: bool = False) -> None:
        nonlocal last_flush
        now = time.monotonic()
        if not force and now - last_flush < 0.5:
            return
        last_flush = now
        _update_preview_all_job(
            job_id,
            progress={
                "processed": processed,
                "total": total,
                "generated": generated,
                "skipped": skipped,
                "failed": failed,
            },
        )

    cancelled = False
    pool = ThreadPoolExecutor(
        max_workers=max(1, workers), thread_name_prefix="preview-warm"
    )
    try:
        # 滑动窗口而不是「整批提交再等整批返回」：批内只要有一个大文件（本库
        # 28MB PNG、mp4 抽帧）就会拖着其余线程空转，批越大尾部浪费越多。窗口
        # 里始终保持在飞的项，谁先完成就补谁，把 straggler 的影响压到最小。
        window = max(1, workers * 2)
        pending: set[Any] = set()
        iterator = iter(asset_ids)

        def submit_next() -> bool:
            for asset_id in iterator:
                pending.add(pool.submit(warm_one, asset_id))
                return True
            return False

        while len(pending) < window:
            if not submit_next():
                break
        since_throttle = 0
        while pending:
            if control.cancelled:
                cancelled = True
                break
            if control.paused:
                _update_preview_all_job(job_id, status="paused", state="paused")
                if control.wait_until_runnable():
                    cancelled = True
                    break
                if control.cancelled:
                    cancelled = True
                    break
                _update_preview_all_job(job_id, status="running", state="running")
            done, pending = wait(pending, return_when=FIRST_COMPLETED)
            for future in done:
                outcome = future.result()
                if outcome == "generated":
                    generated += 1
                elif outcome == "skipped":
                    skipped += 1
                else:
                    failed += 1
                processed = min(total, processed + 1)
                since_throttle += 1
            while len(pending) < window:
                if not submit_next():
                    break
            flush()
            # 限速按窗口触发：最后一批也要让出一次，否则小任务（项数不足一个窗口）
            # 会完全跳过限速，把「真异步」的节奏打乱。
            if throttle > 0 and (since_throttle >= window or not pending):
                since_throttle = 0
                time.sleep(throttle)
        if cancelled and pending:
            # 取消后不再派发，但已提交的项必须收尾并如实计入：否则磁盘上有文件、
            # 结果里没有，取消一次就丢一次统计（幂等缓存不会错，但结果会撒谎）。
            done, pending = wait(pending)
            for future in done:
                try:
                    outcome = future.result()
                except Exception:  # noqa: BLE001 - 收尾阶段同样不冒泡
                    outcome = "failed"
                if outcome == "generated":
                    generated += 1
                elif outcome == "skipped":
                    skipped += 1
                else:
                    failed += 1
                processed = min(total, processed + 1)
            flush(force=True)
        # 收尾强制落一次进度：进度写盘有 0.5 秒节流，直接写 result 会让「已完成」
        # 的任务带着落后的 progress（末尾几项看起来没做完）。
        flush(force=True)
    finally:
        # 取消后不再派发新批次；飞行中的项跑完即返回，不在这里无限等待。
        pool.shutdown(wait=True, cancel_futures=True)
        _drop_preview_all_control(job_id, control)

    elapsed = round(time.monotonic() - started, 1)
    result = {
        "total": total,
        "processed": processed,
        "generated": generated,
        "skipped": skipped,
        "failed": failed,
        "cleared": cleared,
        "mode": mode,
        "width": width,
        "workers": workers,
        "elapsed_seconds": elapsed,
    }
    if cancelled:
        _update_preview_all_job(
            job_id,
            status="cancelled",
            state="cancelled",
            result={**result, "cancelled": True},
            error=None,
            finished_at=storage.now_iso(),
        )
        return
    status = "failed" if total and failed == total else "succeeded"
    _update_preview_all_job(
        job_id,
        status=status,
        state=status,
        result=result,
        error="PREVIEW_ALL_FAILED" if status == "failed" else None,
        finished_at=storage.now_iso(),
    )


def start_preview_all_job(payload: dict[str, Any]) -> tuple[str, str, int]:
    """手动提交期间先让自动 worker 停止领取下一项。"""
    with manual_preview_activity():
        return _start_preview_all_job(payload)


def _start_preview_all_job(payload: dict[str, Any]) -> tuple[str, str, int]:
    """启动全库预览缓存预热：立即返回稳定 job_id，由守护线程真实推进。

    ``mode="fill"`` 增量补齐（已有新鲜缓存跳过），``mode="rebuild"`` 先清空整棵
    预览缓存树再全量重生成。同一时刻只保留一个运行中的预热任务（重复提交复用
    既有 job_id，避免重复遍历）；不做任何静默预热，必须由创作者显式触发。
    """
    mode = str((payload or {}).get("mode") or "fill").strip().lower()
    if mode not in PREVIEW_ALL_MODES:
        raise CleanroomException(
            400,
            "INVALID_PREVIEW_MODE",
            "mode 只接受 fill / rebuild",
        )
    state = _job_state().read()
    for record in (state.get("jobs") or {}).values():
        if record.get("kind") != "preview_all":
            continue
        if record.get("status") not in ("queued", "running", "paused"):
            continue
        existing_id = str(record.get("job_id") or "")
        if _preview_all_live(existing_id):
            return (
                existing_id,
                f"/api/asset-thumbnails/jobs/{existing_id}",
                int((record.get("progress") or {}).get("total") or 0),
            )
        # 进程重启、崩溃或线程异常退出都会留下永远 ``running`` 的记录；不复原就
        # 会顶死后续每一次预热请求（按钮点了没反应）。收敛为可见失败后继续建新任务。
        _update_preview_all_job(
            existing_id,
            status="failed",
            state="failed",
            error="PREVIEW_ALL_INTERRUPTED",
            finished_at=storage.now_iso(),
        )

    # 枚举与路径一次读完：分两次读 800KB 注册表是预热启动的固定开销（各约
    # 0.25s / 0.32s），合并后只剩一次；解析不到的项在 worker 内回落单条查询。
    resolved_paths: dict[str, Path] = {}
    try:
        from gw.asset_registry import repository as asset_repo

        resolved_paths = asset_repo.preview_asset_paths()
    except Exception:  # noqa: BLE001 - 注册表不可读时按空范围失败关闭，不越权预热
        resolved_paths = {}
    asset_ids = sorted(resolved_paths)
    try:
        width = int((payload or {}).get("width") or PREVIEW_ALL_WIDTH)
    except (TypeError, ValueError):
        width = PREVIEW_ALL_WIDTH
    width = max(64, min(2048, width))
    workers = _preview_all_workers(payload)
    throttle = PREVIEW_ALL_THROTTLE_SECONDS
    raw_throttle = (payload or {}).get("throttle_ms")
    if raw_throttle is not None:
        try:
            throttle = max(0.0, min(1.0, float(raw_throttle) / 1000.0))
        except (TypeError, ValueError):
            throttle = PREVIEW_ALL_THROTTLE_SECONDS

    def mutate(raw: dict[str, Any]) -> str:
        raw["sequence"] = int(raw.get("sequence", 0)) + 1
        job_id = f"pjob_{raw['sequence']:04d}"
        raw.setdefault("jobs", {})[job_id] = {
            "job_id": job_id,
            "status": "running",
            "state": "running",
            "kind": "preview_all",
            "mode": mode,
            "workers": workers,
            "progress": {
                "processed": 0,
                "total": len(asset_ids),
                "generated": 0,
                "skipped": 0,
                "failed": 0,
            },
            "result": None,
            "error": None,
            "created_at": storage.now_iso(),
            "finished_at": None,
        }
        raw["revision"] = int(raw.get("revision") or 1) + 1
        return job_id

    job_id = _job_state().mutate(mutate)
    if asset_ids or mode == "rebuild":
        # 新建任务前清掉同 id 的旧信号（极端情况下序号复用），保证新线程拿到干净的
        # 暂停/取消状态，不被上一个任务的遗留信号带着跑。
        _drop_preview_all_control(job_id)
        # 重建即使范围为空也要跑：清空动作本身是用户请求的一部分。
        # 先登记存活再起线程：避免并发提交把「还没来得及登记的活任务」误判为遗留。
        _mark_preview_all_live(job_id, True)
        _begin_manual_preview_activity()
        try:
            threading.Thread(
                target=_run_preview_all,
                args=(job_id, asset_ids, width, throttle),
                kwargs={
                    "mode": mode,
                    "workers": workers,
                    "resolved_paths": resolved_paths,
                    "manual_work_started": True,
                },
                name=f"preview-all-{job_id}",
                daemon=True,
            ).start()
        except (OSError, RuntimeError):
            _mark_preview_all_live(job_id, False)
            _end_manual_preview_activity()
            _update_preview_all_job(
                job_id,
                status="failed",
                state="failed",
                error="PREVIEW_ALL_START_FAILED",
                finished_at=storage.now_iso(),
            )
    else:
        _update_preview_all_job(
            job_id,
            status="succeeded",
            state="succeeded",
            result={
                "total": 0,
                "generated": 0,
                "skipped": 0,
                "failed": 0,
                "cleared": 0,
                "mode": mode,
                "width": width,
                "elapsed_seconds": 0.0,
            },
            finished_at=storage.now_iso(),
        )
    return job_id, f"/api/asset-thumbnails/jobs/{job_id}", len(asset_ids)


PREVIEW_ALL_CONTROL_ACTIONS = ("pause", "resume", "cancel")


def _read_job_record(job_id: str) -> dict[str, Any] | None:
    """带瞬时冲突重试地读取单条任务记录；不存在返回 ``None``。"""
    for attempt in range(_PREVIEW_ALL_WRITE_ATTEMPTS):
        try:
            return (_job_state().read().get("jobs") or {}).get(job_id)
        except OSError:
            if attempt + 1 >= _PREVIEW_ALL_WRITE_ATTEMPTS:
                raise
            time.sleep(0.02 * (attempt + 1))
    return None


def control_preview_all_job(
    job_id: str, payload: dict[str, Any]
) -> dict[str, Any]:
    """暂停 / 继续 / 取消运行中的预览预热任务，返回控制后的任务快照。

    只投递信号，不在这里等待线程收敛：取消后飞行中的项仍会跑完，``status``
    由驱动线程在下一个安全点写成 ``cancelled``，前端轮询即可看到终态。
    """
    action = str((payload or {}).get("action") or "").strip().lower()
    if action not in PREVIEW_ALL_CONTROL_ACTIONS:
        raise CleanroomException(
            400, "INVALID_PREVIEW_ACTION", "action 只接受 pause / resume / cancel"
        )
    record = _read_job_record(job_id)
    if not record or record.get("kind") != "preview_all":
        raise CleanroomException(404, "PREVIEW_JOB_NOT_FOUND", "预览缓存任务不存在")
    if record.get("status") not in ("queued", "running", "paused"):
        raise CleanroomException(
            409, "PREVIEW_JOB_FINISHED", "任务已结束，不能再暂停或取消"
        )
    with _PREVIEW_ALL_CONTROL_LOCK:
        control = _PREVIEW_ALL_CONTROLS.get(job_id)
    if control is None:
        # 进程重启后遗留的 running 记录没有任何存活信号，按中断收敛而不是假装能控制。
        _update_preview_all_job(
            job_id,
            status="failed",
            state="failed",
            error="PREVIEW_ALL_INTERRUPTED",
            finished_at=storage.now_iso(),
        )
        raise CleanroomException(
            409, "PREVIEW_JOB_NOT_RUNNING", "任务已随服务重启中断"
        )
    if action == "pause":
        control.pause()
        _update_preview_all_job(job_id, status="paused", state="paused")
    elif action == "resume":
        control.resume()
        _update_preview_all_job(job_id, status="running", state="running")
    else:
        # 取消：保持 running 直到驱动线程在安全点写出 cancelled，避免前端提前
        # 认为任务已终止却仍在写盘。
        control.cancel()
    return get_job(job_id)



def cache_statistics() -> dict[str, Any]:
    """预览缓存统计：分类文件数、占用字节与已缓存素材数（供设置面板展示）。

    只枚举并 stat 缓存树，不解码、不写盘；缓存根不可解析时返回
    ``available=False``，前端据此显示「缓存目录不可用」而不是复述旧数字。
    """
    try:
        settings = get_thumbnail_settings()
        root = cache_root_path(settings)
    except (CleanroomException, OSError):
        return {
            "available": False,
            "total_assets": 0,
            "cached_assets": 0,
            "bytes": 0,
            "categories": [
                {"id": key, "files": 0, "bytes": 0}
                for key in PREVIEW_CACHE_CATEGORIES
            ],
        }

    counts: dict[str, int] = {key: 0 for key in PREVIEW_CACHE_CATEGORIES}
    sizes: dict[str, int] = {key: 0 for key in PREVIEW_CACHE_CATEGORIES}
    keys: set[str] = set()
    total_bytes = 0
    for path in _iter_cache_artifacts(root):
        category = cache_artifact_category(path.name)
        counts[category] += 1
        try:
            size = path.stat().st_size
        except OSError:
            size = 0
        sizes[category] += size
        total_bytes += size
        if category in ("image", "video"):
            keys.add(_cache_artifact_key(path.name))
    return {
        "available": True,
        "total_assets": len(_preview_all_asset_ids()),
        "cached_assets": len(keys),
        "bytes": total_bytes,
        "categories": [
            {"id": key, "files": counts[key], "bytes": sizes[key]}
            for key in PREVIEW_CACHE_CATEGORIES
        ],
    }


def _storyboard_error_item(asset_id: str, exc: CleanroomException) -> dict[str, Any]:
    return {
        "asset_id": asset_id,
        "status": "failed",
        "error": {"code": exc.code, "message": exc.message},
    }


def generate_storyboards(payload: dict[str, Any]) -> dict[str, Any]:
    """批量预生成视频九宫格与片段缩略图，并把真实路径回写注册表。

    逐项处理并返回真实 ``generated / cached / failed`` 计数：单项失败不中断整批，
    失败项的 ``video_segments[].thumbnail`` 保持原值（由 media_probe 失败关闭保证）。
    """
    from gw.asset_registry import media_probe

    asset_ids = _asset_ids(payload)
    if not asset_ids:
        raise CleanroomException(400, "INVALID_REQUEST", "缺少 asset_ids")
    force = bool((payload or {}).get("force"))
    items: list[dict[str, Any]] = []
    first_error: CleanroomException | None = None
    for asset_id in dict.fromkeys(asset_ids):
        try:
            result = media_probe.storyboard_thumbnails(
                asset_id, cache_root=cache_root_relative(), force=force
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
                # 中间帧合成后即删除，对外产物是那张固定横板的 3×3 单图。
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
        # 真有分镜产物才把能力开关置真：前端据此显示九宫格入口。
        from gw.asset_registry import repository as registry

        # 能力开关写失败不影响已落盘产物，但不得虚报开关已生效。
        with contextlib.suppress(CleanroomException):
            registry.update_feature("video_storyboard", True)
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
        job_id = f"sjob_{raw['sequence']:04d}"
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

    job_id, _ = _job_state().mutate(mutate)
    return job_id, f"/api/asset-thumbnails/jobs/{job_id}"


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


# ---------------------------------------------------------------------------
# 生成的缓存输出删除（真实删除后不可再读到）
# ---------------------------------------------------------------------------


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


def _thumbnail_format(settings: dict[str, Any]) -> ThumbnailFormat:
    image_format = (settings or {}).get("format")
    return image_format if image_format in ("jxl", "webp") else DEFAULT_THUMBNAIL_FORMAT


def _thumbnail_filename(
    asset_id: str,
    *,
    width: int | None = None,
    image_format: Literal["png", "jxl", "webp"] = "png",
) -> str:
    if (
        not asset_id
        or len(asset_id) > 128
        or not all(ch.isalnum() or ch in "_-" for ch in asset_id)
    ):
        raise CleanroomException(400, "INVALID_ASSET_ID", "素材标识不是安全单段")
    suffix = f"-w{width:04d}" if width else ""
    extension = {"png": ".jpg.png", "jxl": ".jxl", "webp": ".webp"}.get(
        image_format
    )
    if extension is None:
        raise CleanroomException(400, "INVALID_REQUEST", "缩略图格式不受支持")
    return f"{asset_id}{suffix}{extension}"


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
                os.fsync(output.fileno())
        partial.replace(target)
    finally:
        partial.unlink(missing_ok=True)


def _thumbnail_cache_names(asset_id: str, names: Iterable[str]) -> list[str]:
    """按资产匹配缩略图产物名（精确名 + 预览派生前缀；不误命中其他素材）。"""
    extensions = (".jpg.png", ".jxl", ".webp")
    hits = [asset_id + extension for extension in extensions if asset_id + extension in names]
    # 预览派生缓存（QIN-509 命名）：<asset_id>-w<宽度>-<源身份>.<格式> / .frame.jpg。
    # 素材 id 不含 "-w"，因此该前缀只会命中同一素材的预览产物。
    hits.extend(
        name
        for name in names
        if name.startswith(asset_id + "-w")
        and name.endswith((".jpg.png", ".jxl", ".webp", ".frame.jpg"))
    )
    return hits


def _thumbnail_cache_index() -> dict[str, list[tuple[str, str | None, Path | None]]]:
    """按当前缓存模式建立「文件名 → 候选位置」索引。

    自定义根模式只覆盖所选目录本身，切换模式后不会误删受管根下的同名产物；
    受管根模式沿用全量扫描，历史 cache_folder 遗留产物也能清理。
    """
    settings = get_thumbnail_settings()
    mode = str((settings or {}).get("mode") or "source")
    index: dict[str, list[tuple[str, str | None, Path | None]]] = {}
    if mode == "custom":
        label, directory = _custom_cache_directory(settings, _cache_folder_name(settings))
        try:
            entries = sorted(entry for entry in directory.iterdir() if entry.is_file())
        except OSError:
            entries = []
        for entry in entries:
            index.setdefault(entry.name, []).append(
                (label + "/" + entry.name, None, entry)
            )
        return index
    for relative, path in storage.iter_output_paths("media_output"):
        index.setdefault(path.name, []).append((relative, relative, None))
    return index


def _verified_cache_file(path: Path) -> Path:
    """自定义根内文件删除前的再校验：仍必须落在允许根内，链接逃逸即拒绝。"""
    return storage.resolve_within_roots(str(path))


def _resolve_cache_delete_target(path: Path) -> Path:
    """删除缓存前的再校验入口。

    受管缓存根位于数据根内，走产物路径准入（``resolve_output_path``）；
    自定义缓存根位于允许根内，走 ``resolve_within_roots``。链接逃逸一律拒绝。
    """
    try:
        relative = path.resolve().relative_to(storage.data_root().resolve()).as_posix()
    except (ValueError, OSError):
        return storage.resolve_within_roots(str(path))
    return storage.resolve_output_path(relative)


def _delete_cache_categories(payload: dict[str, Any]) -> set[str]:
    """解析删除弹窗勾选的缓存分类；``all`` 展开为四类并集。"""
    raw = (payload or {}).get("categories")
    if raw is None:
        return set(PREVIEW_CACHE_CATEGORIES)
    if isinstance(raw, str):
        raw = [raw]
    if not isinstance(raw, (list, tuple, set)):
        raise CleanroomException(400, "INVALID_REQUEST", "categories 必须是数组")
    requested = {str(item).strip().lower() for item in raw if str(item).strip()}
    if "all" in requested:
        return set(PREVIEW_CACHE_CATEGORIES)
    unknown = requested - set(PREVIEW_CACHE_CATEGORIES)
    if unknown:
        raise CleanroomException(
            400,
            "INVALID_CACHE_CATEGORY",
            "categories 只接受 image / video / storyboard / other / all",
        )
    if not requested:
        raise CleanroomException(400, "INVALID_REQUEST", "categories 不能为空")
    return requested


def _delete_cache_scope(payload: dict[str, Any]) -> dict[str, Any]:
    """按分类清空预览缓存树（QIN-525「删除缓存」）。

    只处理 ``is_cache_artifact_name()`` 命中的缓存产物；每个文件删除前重新做
    允许根与链接逃逸校验，失败逐条记录，绝不虚报整批成功。
    """
    categories = _delete_cache_categories(payload)
    settings = get_thumbnail_settings()
    root = cache_root_path(settings)
    removed: list[str] = []
    failed: list[dict[str, str]] = []
    for path in _iter_cache_artifacts(root):
        if cache_artifact_category(path.name) not in categories:
            continue
        display = storage.relative_display(path)
        try:
            _resolve_cache_delete_target(path).unlink()
            removed.append(display)
        except CleanroomException:
            failed.append({"name": display, "code": "CACHE_PATH_CHANGED"})
        except OSError:
            failed.append({"name": display, "code": "CACHE_DELETE_FAILED"})
    _prune_empty_dirs(root)
    return {
        "kind": "cache",
        "scope": "all",
        "categories": sorted(categories),
        "removed": len(removed),
        # 全库可能上千项：只回传前 100 条明细，避免响应体撑爆。
        "removed_files": removed[:100],
        "failed": failed[:100],
        "metadata_cleared": 0,
        "data_status": "partial" if failed else "ok",
        "data_gaps": [],
    }


def delete_outputs(kind: str, payload: dict[str, Any]) -> dict[str, Any]:
    """仅删除本模块精确生成的缓存；所有候选先预检，失败不虚报整批完成。"""
    if kind not in ("thumbnails", "storyboards"):
        raise CleanroomException(
            400, "INVALID_REQUEST", "kind只接受thumbnails/storyboards"
        )
    if str((payload or {}).get("scope") or "").strip() == "all":
        return _delete_cache_scope(payload)
    ids = _asset_ids(payload)
    if not ids:
        raise CleanroomException(400, "INVALID_REQUEST", "缺少asset_ids")
    from gw.asset_registry import media_probe

    candidates: list[tuple[str, str | None, Path | None]] = []
    owners: dict[str, str] = {}
    # 缓存按 cache_folder/分桶分层存储，位置随设置变化；删除按精确文件名索引，
    # 不假设固定目录层级，也不触碰代理与分镜产物。
    thumbnail_index: dict[str, list[tuple[str, str | None, Path | None]]] | None = None
    for asset_id in dict.fromkeys(ids):
        if kind == "thumbnails":
            if thumbnail_index is None:
                thumbnail_index = _thumbnail_cache_index()
            for name in _thumbnail_cache_names(asset_id, thumbnail_index.keys()):
                candidates.extend(thumbnail_index.get(name, []))
        else:
            # 新缓存根（cache_folder 口径）与旧固定根一并扫描：历史产物不留孤儿，
            # 同时保留「先解析目录准入、再匹配精确文件名」的链接拒绝语义。
            for directory in (
                media_probe.storyboard_directory(
                    asset_id, cache_root=cache_root_relative()
                ),
                media_probe.legacy_storyboard_directory(asset_id),
            ):
                if not directory.exists():
                    continue
                # 版本桶与默认桶一并清理；逐文件准入校验，不跟随链接。
                for child in sorted(directory.rglob("*")):
                    if not child.is_file():
                        continue
                    relative = child.relative_to(
                        storage.data_root().resolve()
                    ).as_posix()
                    storage.resolve_output_path(relative)
                    if media_probe.is_storyboard_cache_name(child.name):
                        candidates.append((relative, relative, None))
                        owners.setdefault(relative, asset_id)
    removed, failed = [], []
    for display, relative, absolute in candidates:
        try:
            target = (
                storage.resolve_output_path(relative)
                if relative is not None
                else _verified_cache_file(absolute)
            )
            target.unlink()
            removed.append(display)
        except CleanroomException:
            failed.append({"name": display, "code": "CACHE_PATH_CHANGED"})
        except OSError:
            failed.append({"name": display, "code": "CACHE_DELETE_FAILED"})
    metadata_cleared = 0
    if kind == "storyboards":
        metadata_cleared = _clear_storyboard_metadata(
            ids, owners, {item["name"] for item in failed}
        )
        _sync_storyboard_feature()
    return {
        "kind": kind,
        "asset_ids": ids,
        "removed": len(removed),
        "removed_files": removed,
        "failed": failed,
        "metadata_cleared": metadata_cleared,
        "data_status": "partial" if failed else "ok",
        "data_gaps": ["legacy_shared_frames_preserved"]
        if kind == "storyboards"
        else [],
    }


#: 分镜产物路径特征；只清理本模块写出的缩略图字段，不误清其他来源的登记值。
_STORYBOARD_PATH_MARKER = "/storyboards/"


def _is_storyboard_thumbnail(value: Any) -> bool:
    text = str(value or "").replace("\\", "/")
    return _STORYBOARD_PATH_MARKER in text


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
        if _STORYBOARD_PATH_MARKER not in normalized:
            continue
        # 帧文件（.png）与九宫格合成单图（.jpg）任一类还在，就说明产物未清空。
        if normalized.endswith(".png") or normalized.endswith(".jpg"):
            return
    with contextlib.suppress(CleanroomException):
        registry.update_feature("video_storyboard", False)
