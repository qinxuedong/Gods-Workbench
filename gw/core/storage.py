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

"""洁净室通用本地持久化与路径安全基础设施（Phase 12）。

设计取舍：
- 单实例落盘 JSON（原子替换），不引入数据库与多实例分布式一致性；重启可恢复。
- 所有对外可见的写入都必须经过本模块，便于统一审计与并发控制。
- 路径访问必须显式声明允许根目录，越界一律失败关闭，且不得回显调用方原始路径。

证据边界：本模块只保证**单进程/单实例**一致性；多 worker 并发写属部署方职责，
文档必须如实标注该限制。
"""

from __future__ import annotations

import contextlib
import copy
import hashlib
import json
import ntpath
import os
import re
import shutil
import stat
import tempfile
import threading
import time
import unicodedata
import zipfile
from collections.abc import Callable, Iterable, Iterator, Mapping
from pathlib import Path
from typing import Any

from gw.core.errors import CleanroomException
from gw.core.runtime_paths import (
    LOCAL_AUTH_DB_ENV,
    MODE_TEST,
    RUNTIME_MODE_ENV,
    RuntimePathError,
    RuntimePaths,
    VIDEO_DATA_DIR_ENV,
    resolve_runtime_paths,
)
from gw.core.write_window import guard_write

DATA_DIR_ENV = "GW_DATA_DIR"
ALLOWED_ROOTS_ENV = "GW_ALLOWED_ROOTS"
DEFAULT_FOLDER = "GodsWorkbench"
BACKUP_FORMAT = "gods-workbench-runtime-backup-v1"
_BACKUP_ROOTS = frozenset({"data", "auth", "video"})

_LOCK = threading.RLock()
_NAMESPACE_LOCKS: dict[str, threading.RLock] = {}
_MOUNT_PROBE_SLOTS = threading.BoundedSemaphore(4)
_ALLOWED_ROOTS_STATE_CACHE: tuple[tuple[str, int, int], dict[str, Any]] | None = None
_ALLOWED_ROOTS_STATE_CACHE_LOCK = threading.RLock()
_ALLOWED_ROOTS_STATE_PATH_CACHE: tuple[tuple[tuple[str, str | None], ...], Path] | None = None
MOUNT_PROBE_TIMEOUT_SECONDS = 0.75


class RuntimeBackupError(RuntimeError):
    """运行时备份、恢复或回滚失败；错误不携带原始路径。"""

    def __init__(self, code: str, message: str) -> None:
        self.code = code
        super().__init__(message)


def data_root() -> Path:
    """返回当前运行态已通过三根路径校验的 JSON 数据根。"""
    try:
        return resolve_runtime_paths().data_root
    except RuntimePathError as exc:
        raise CleanroomException(400, exc.code, str(exc)) from None


def _allowed_roots_state() -> dict[str, Any]:
    """读取允许根快照；损坏时失败关闭，避免在后续保存中覆盖坏文件。"""
    global _ALLOWED_ROOTS_STATE_CACHE, _ALLOWED_ROOTS_STATE_PATH_CACHE
    runtime_path_configuration = tuple(
        (name, os.environ.get(name))
        for name in (
            RUNTIME_MODE_ENV,
            DATA_DIR_ENV,
            LOCAL_AUTH_DB_ENV,
            VIDEO_DATA_DIR_ENV,
            "LOCALAPPDATA",
        )
    )
    with _ALLOWED_ROOTS_STATE_CACHE_LOCK:
        cached_path = _ALLOWED_ROOTS_STATE_PATH_CACHE
        if cached_path and cached_path[0] == runtime_path_configuration:
            path = cached_path[1]
        else:
            path = _file_for("allowed_roots")
            _ALLOWED_ROOTS_STATE_PATH_CACHE = (runtime_path_configuration, path)
    missing = False
    try:
        info = path.stat()
        signature = (os.path.normcase(os.path.abspath(path)), info.st_mtime_ns, info.st_size)
    except FileNotFoundError:
        missing = True
        signature = (os.path.normcase(os.path.abspath(path)), 0, 0)
    except OSError as exc:
        raise CleanroomException(503, "ALLOWED_ROOTS_STORAGE_UNAVAILABLE", "允许根配置暂时不可读取") from exc
    with _ALLOWED_ROOTS_STATE_CACHE_LOCK:
        if _ALLOWED_ROOTS_STATE_CACHE and _ALLOWED_ROOTS_STATE_CACHE[0] == signature:
            return copy.deepcopy(_ALLOWED_ROOTS_STATE_CACHE[1])
        if missing:
            state = {"schema_version": 1, "revision": 1, "roots": []}
        else:
            try:
                with path.open(encoding="utf-8") as handle:
                    state = json.load(handle)
            except (OSError, json.JSONDecodeError) as exc:
                raise CleanroomException(503, "ALLOWED_ROOTS_STORAGE_UNAVAILABLE", "允许根配置无法读取，未覆盖已有配置") from exc
            if (
                not isinstance(state, dict)
                or state.get("schema_version") != 1
                or type(state.get("revision")) is not int
                or state["revision"] < 1
                or not isinstance(state.get("roots"), list)
                or not isinstance(state.get("system_aliases", {}), dict)
                or any(
                    not isinstance(root_id, str)
                    or not isinstance(aliases, list)
                    or any(not isinstance(alias, str) for alias in aliases)
                    for root_id, aliases in state.get("system_aliases", {}).items()
                )
                or any(
                    not isinstance(root, dict)
                    or not isinstance(root.get("id"), str)
                    or not isinstance(root.get("path"), str)
                    or not isinstance(root.get("aliases", []), list)
                    or type(root.get("active")) is not bool
                    or (
                        "network_mount" in root
                        and type(root.get("network_mount")) is not bool
                    )
                    for root in state["roots"]
                )
            ):
                raise CleanroomException(503, "ALLOWED_ROOTS_STORAGE_UNAVAILABLE", "允许根配置格式无效，未覆盖已有配置")
        _ALLOWED_ROOTS_STATE_CACHE = (signature, copy.deepcopy(state))
        return state


def _persistent_root_for_path(path: Path) -> dict[str, Any] | None:
    try:
        key = directory_path_key(str(path))
    except CleanroomException:
        return None
    for record in _allowed_roots_state()["roots"]:
        if not record.get("active"):
            continue
        for candidate in [record["path"], *record.get("aliases", [])]:
            try:
                if directory_path_key(candidate) == key:
                    return record
            except CleanroomException:
                continue
    return None


def _persisted_network_drive(drive: str) -> bool:
    """Retain network-drive classification after a mapped drive is disconnected."""
    target = ntpath.normcase(drive).casefold()
    if not target:
        return False
    try:
        roots = _allowed_roots_state()["roots"]
    except CleanroomException:
        return False
    for record in roots:
        if not record.get("active") or not record.get("network_mount"):
            continue
        for raw_path in [record.get("path", ""), *record.get("aliases", [])]:
            candidate_drive, _tail = ntpath.splitdrive(str(raw_path))
            if candidate_drive and ntpath.normcase(candidate_drive).casefold() == target:
                return True
    return False


def environment_allowed_roots() -> list[Path]:
    """返回只读的 GW_ALLOWED_ROOTS 根目录。"""
    raw = os.environ.get(ALLOWED_ROOTS_ENV, "").strip()
    if not raw:
        return []
    roots: list[Path] = []
    for item in raw.split(os.pathsep):
        item = item.strip()
        if not item:
            continue
        candidate = Path(item).expanduser()
        if not candidate.is_absolute():
            raise CleanroomException(400, "INVALID_ALLOWED_ROOT", "GW_ALLOWED_ROOTS 只接受绝对路径")
        normalized = normalize_directory_path(str(candidate))
        normalized_candidate = Path(normalized)
        roots.append(
            normalized_candidate
            if _is_network_path(normalized)
            else normalized_candidate.resolve()
        )
    return roots


def allowed_roots() -> list[Path]:
    """返回环境变量根与 data/allowed_roots.json 中的持久根及已确认别名。"""
    environment_roots = environment_allowed_roots()
    raw_data_root = os.environ.get(DATA_DIR_ENV, "").strip()
    if raw_data_root and not _is_network_path(raw_data_root):
        try:
            (Path(normalize_directory_path(raw_data_root)) / "allowed_roots.json").stat()
        except FileNotFoundError:
            state = {"schema_version": 1, "revision": 1, "roots": []}
        except OSError:
            state = _allowed_roots_state()
        else:
            state = _allowed_roots_state()
    else:
        state = _allowed_roots_state()
    roots = list(environment_roots)
    seen = {directory_path_key(str(root)) for root in roots}
    for record in state["roots"]:
        if not record.get("active"):
            continue
        for raw_path in [record["path"], *record.get("aliases", [])]:
            candidate = Path(raw_path)
            key = directory_path_key(raw_path)
            if key not in seen:
                roots.append(candidate)
                seen.add(key)
    system_ids = {_root_identity_hash(root) for root in environment_roots}
    for root_id, aliases in state.get("system_aliases", {}).items():
        if root_id not in system_ids:
            continue
        for raw_path in aliases:
            candidate = Path(raw_path)
            key = directory_path_key(raw_path)
            if key not in seen:
                roots.append(candidate)
                seen.add(key)
    return roots


def storage_roots(*, allow_removed: bool = False) -> list[dict[str, Any]]:
    """返回存储物理根列表；allow_removed=True 时包含历史已移除（active=False）的物理根。"""
    environment_roots = environment_allowed_roots()
    raw_data_root = os.environ.get(DATA_DIR_ENV, "").strip()
    if raw_data_root and not _is_network_path(raw_data_root):
        try:
            (Path(normalize_directory_path(raw_data_root)) / "allowed_roots.json").stat()
        except FileNotFoundError:
            state = {"schema_version": 1, "revision": 1, "roots": [], "system_aliases": {}}
        except OSError:
            state = _allowed_roots_state()
        else:
            state = _allowed_roots_state()
    else:
        state = _allowed_roots_state()

    results: list[dict[str, Any]] = []
    seen_ids: dict[str, int] = {}
    system_aliases_map = state.get("system_aliases", {})

    for env_root in environment_roots:
        root_id = _root_identity_hash(env_root)
        aliases = [str(item) for item in system_aliases_map.get(root_id, []) if str(item).strip()]
        seen_ids[root_id] = len(results)
        results.append(
            {
                "root_id": root_id,
                "path": str(env_root),
                "aliases": aliases,
                "active": True,
                "root_status": "active",
                "source": "env",
                "network_mount": _is_network_path(str(env_root)),
            }
        )

    for record in state.get("roots", []):
        if not isinstance(record, dict):
            continue
        active = bool(record.get("active"))
        if not active and not allow_removed:
            continue
        root_id = str(record.get("id") or "").strip()
        raw_path = str(record.get("path") or "").strip()
        if not root_id or not raw_path:
            continue
        aliases = [str(item) for item in (record.get("aliases") or []) if str(item).strip()]
        item_dict = {
            "root_id": root_id,
            "path": raw_path,
            "aliases": aliases,
            "active": active,
            "root_status": "active" if active else "removed",
            "source": "persistent",
            "network_mount": bool(record.get("network_mount")) or _is_network_path(raw_path),
        }
        if root_id in seen_ids:
            existing = results[seen_ids[root_id]]
            if active and not existing["active"]:
                existing["active"] = True
                existing["root_status"] = "active"
                existing["path"] = raw_path
            for alias in aliases:
                if alias not in existing["aliases"]:
                    existing["aliases"].append(alias)
            if item_dict["network_mount"]:
                existing["network_mount"] = True
        else:
            seen_ids[root_id] = len(results)
            results.append(item_dict)

    return results


def _same_path_namespace(raw_path: str | Path, root: Path) -> bool:
    """避免把映射盘与 UNC 的不同拼写当成已确认的同一授权根。"""
    raw_drive = ntpath.splitdrive(str(raw_path))[0]
    root_drive = ntpath.splitdrive(str(root))[0]
    if raw_drive and root_drive:
        return ntpath.normcase(raw_drive) == ntpath.normcase(root_drive)
    if raw_drive or root_drive:
        return not ntpath.isabs(str(raw_path)) and not raw_drive
    return True


def _allowed_root_relative_path(
    raw_path: str | Path, resolved_path: Path, root: Path
) -> Path | None:
    """按已解析目录边界比较路径，稳定允许根的原始身份与展示值。"""
    if not _same_path_namespace(raw_path, root):
        return None
    try:
        return resolved_path.relative_to(root.resolve())
    except (OSError, RuntimeError, ValueError):
        return None


def canonical_relpath(raw_path: str, *, windows: bool | None = None) -> str:
    """生成根目录内相对路径的稳定身份键。"""
    if not isinstance(raw_path, str) or not raw_path:
        raise CleanroomException(400, "INVALID_PATH", "相对路径参数不合法")
    value = unicodedata.normalize("NFC", raw_path.replace("\\", "/"))
    if value.startswith("/") or ntpath.splitdrive(value)[0]:
        raise CleanroomException(400, "INVALID_PATH", "相对路径参数不合法")
    components = value.split("/")
    if any(component in {"", ".", ".."} for component in components):
        raise CleanroomException(400, "INVALID_PATH", "相对路径参数不合法")
    use_casefold = os.name == "nt" if windows is None else windows
    return value.casefold() if use_casefold else value


def root_identity_id(root: Path) -> str:
    """返回兼容既有注册表的允许根身份 ID。"""
    persistent = _persistent_root_for_path(Path(root))
    if persistent:
        return str(persistent["id"])
    target_key = directory_path_key(str(root))
    state = _allowed_roots_state()
    for env_root in environment_allowed_roots():
        env_id = _root_identity_hash(env_root)
        if any(
            directory_path_key(alias) == target_key
            for alias in state.get("system_aliases", {}).get(env_id, [])
        ):
            return env_id
    return _root_identity_hash(root)


def _root_identity_hash(root: Path) -> str:
    value = os.path.normcase(str(root))
    return "root_" + hashlib.sha256(value.encode()).hexdigest()[:24]


def _is_reparse_point_info(info: os.stat_result) -> bool:
    """识别普通符号链接与 Windows 重解析点。"""
    return stat.S_ISLNK(info.st_mode) or bool(
        getattr(info, "st_file_attributes", 0) & 0x0400
    )


def _iter_reparse_points(path: Path) -> Iterator[Path]:
    """逐组件产出路径中的重解析点，供各路径边界复用。"""
    current = Path(path.anchor) if path.anchor else Path()
    parts = path.parts[1:] if path.anchor else path.parts
    for part in parts:
        if not part:
            continue
        current = current / part
        try:
            info = current.lstat()
        except FileNotFoundError:
            continue
        if _is_reparse_point_info(info):
            yield current


def _reparse_target_within_root(path: Path, target: Path, root: Path) -> bool:
    """检查重解析点目标是否位于允许根内；同盘符命名空间下兼容映射盘 resolve 展开。"""
    if target == root or target.is_relative_to(root):
        return True
    if not _same_path_namespace(path, root):
        return False
    try:
        resolved_root = root.resolve()
    except (OSError, RuntimeError, ValueError):
        return False
    return target == resolved_root or target.is_relative_to(resolved_root)


def _ensure_reparse_targets_within_roots(path: Path, roots: list[Path]) -> None:
    """Windows 路径经重解析点时，逐个确认目标仍位于授权根内。"""
    if os.name != "nt":
        return
    try:
        for reparse_point in _iter_reparse_points(path):
            target = reparse_point.resolve()
            if not any(_reparse_target_within_root(path, target, root) for root in roots):
                raise CleanroomException(
                    403,
                    "PATH_OUTSIDE_ALLOWED_ROOTS",
                    "目标路径不在允许根目录内",
                )
    except CleanroomException:
        raise
    except (OSError, RuntimeError, ValueError):
        raise CleanroomException(
            403,
            "PATH_OUTSIDE_ALLOWED_ROOTS",
            "目标路径无法安全核验",
        ) from None


def location_identity(path: Path) -> tuple[str, str]:
    """返回路径所属最深允许根的稳定 root_id 与 canonical_relpath。"""
    roots = allowed_roots()
    _ensure_reparse_targets_within_roots(path, roots)
    resolved = Path(path).resolve()
    matches = []
    for root in roots:
        relative = _allowed_root_relative_path(path, resolved, root)
        if relative is not None:
            matches.append((root, relative))
    if not matches:
        raise CleanroomException(403, "PATH_OUTSIDE_ALLOWED_ROOTS", "目标路径不在允许根目录内")
    root, relative = max(matches, key=lambda item: len(item[0].parts))
    canonical = "" if str(relative) == "." else canonical_relpath(relative.as_posix())
    return root_identity_id(root), canonical


def normalize_directory_path(raw_path: str) -> str:
    """规范化一个用户配置的绝对目录路径，不推断相对路径根。"""
    if not isinstance(raw_path, str):
        raise CleanroomException(400, "INVALID_PATH", "目录必须是绝对路径")
    value = unicodedata.normalize("NFC", raw_path.strip())
    if not value or any(ord(char) < 32 for char in value):
        raise CleanroomException(400, "INVALID_PATH", "目录必须是绝对路径")

    windows_drive, windows_tail = ntpath.splitdrive(value)
    windows_absolute = bool(
        windows_drive
        and (
            windows_drive.startswith(("\\\\", "//"))
            and len(windows_drive.lstrip("\\/").split("\\" if "\\" in windows_drive else "/")) >= 2
            or windows_tail.startswith(("\\", "/"))
        )
    )
    if os.path.isabs(value):
        return os.path.normpath(value)
    if windows_absolute:
        return ntpath.normpath(value)
    raise CleanroomException(400, "INVALID_PATH", "目录必须是绝对路径")


def directory_path_key(raw_path: str) -> str:
    """生成路径比较键；Windows 盘符与 UNC 使用 Unicode casefold。"""
    normalized = normalize_directory_path(raw_path)
    if ntpath.splitdrive(normalized)[0]:
        return ntpath.normcase(normalized).casefold()
    return os.path.normcase(normalized).casefold()


def physical_path_key(raw_path: str) -> str:
    """生成跨命名空间一致的物理路径比较键（QIN-596）。

    Windows 盘符与 UNC 路径在大小写不敏感文件系统上比较，使用 normcase
    与 casefold；POSIX 路径在大小写敏感文件系统上保留大小写（仅 NFC
    归一与 normpath），避免把 `/Volumes/Assets` 与 `/Volumes/assets`
    这类大小写不同的不同目录误判为同一物理位置。
    """
    normalized = normalize_directory_path(raw_path)
    if ntpath.splitdrive(normalized)[0]:
        return ntpath.normcase(normalized).casefold()
    return normalized


# QIN-596 系统目录拒绝清单：不允许自动授权为资源文件夹的路径类别。
# 词法判定在 normalize 之前对原始输入生效，命中即 403
# RESOURCE_FOLDER_NOT_PERMITTED（见 describe_resource_folder_rejection）。
_RESOURCE_FOLDER_DRIVE_ROOT_RE = re.compile(r"^[a-zA-Z]:[\\/]{0,1}$")
_RESOURCE_FOLDER_UNC_MACHINE_ROOT_RE = re.compile(r"^\\\\[^\\/]+\\{0,1}$")
_RESOURCE_FOLDER_POSIX_ROOT_RE = re.compile(r"^[\\/]+$")

# 首段命中即整目录及后代拒绝的系统目录段名（Windows，任意盘符）。
RESOURCE_FOLDER_BLOCKED_WIN_SEGMENTS = frozenset(
    {"windows", "program files", "program files (x86)", "programdata"}
)
# POSIX 系统目录段名（首段命中即目录本身与后代拒绝）。
RESOURCE_FOLDER_BLOCKED_POSIX_SEGMENTS = frozenset(
    {"system", "library", "applications", "usr", "bin", "sbin", "etc", "var", "private"}
)
# 用户配置目录：Users 首段本身与深度 2（/Users/<name>）拒绝，深度 3+ 后代不拒。
_RESOURCE_FOLDER_USERS_SEGMENT = "users"


def _resource_folder_lexical_parts(raw_path: str) -> list[str] | None:
    """把原始输入切成词法段供拒绝清单匹配；非绝对路径形态返回 None。

    对未规范化输入宽容：strip、统一正反斜杠、去尾部分隔符；不调用
    normalize_directory_path（拒绝判定必须先于其 400 INVALID_PATH）。
    """
    if not isinstance(raw_path, str):
        return None
    value = unicodedata.normalize("NFC", raw_path.strip())
    if not value or any(ord(char) < 32 for char in value):
        return None
    unified = value.replace("/", "\\")
    if ntpath.splitdrive(unified)[0]:
        drive, tail = ntpath.splitdrive(unified)
        if drive.startswith("\\\\"):
            # UNC：\\host\share\... → 机器与共享名之后才是内容段。
            body = drive.lstrip("\\")
            segments = [seg for seg in body.split("\\") if seg]
            segments.extend(seg for seg in tail.split("\\") if seg)
            return segments
        # 盘符路径：段为盘符后的内容段。
        return [seg for seg in tail.split("\\") if seg]
    if unified.startswith("\\\\"):
        return [seg for seg in unified.lstrip("\\").split("\\") if seg]
    if value.startswith("/"):
        return [seg for seg in value.split("/") if seg]
    return None


def _resolve_resource_folder_dot_segments(segments: list[str]) -> list[str] | None:
    """消解词法段中的 ``.``/``..`` 点段（审核 FIX_REQUIRED：防点段绕过）。

    返回消解后的段；``..`` 越界（无法确定最终物理位置）时返回 None——
    调用方按歧义拒绝，不得静默放行。
    """
    resolved: list[str] = []
    for segment in segments:
        if segment == ".":
            continue
        if segment == "..":
            if not resolved:
                return None
            resolved.pop()
            continue
        resolved.append(segment)
    return resolved


def describe_resource_folder_rejection(raw_path: str) -> str:
    """按 QIN-596 拒绝清单对原始输入做纯词法判定。

    命中返回拒绝原因（供 403 RESOURCE_FOLDER_NOT_PERMITTED 的 message），
    未命中返回空串。无 IO、不调用 normalize_directory_path；对
    `C:`、`\\NAS` 这类会被 normalize 先拒的输入同样可判定。清单匹配前
    先消解 ``.``/``..`` 点段；越界点段按歧义拒绝——``C:/foo/../Windows``
    不得因词法首段绕过而写入允许根。
    """
    if not isinstance(raw_path, str):
        return "路径不合法"
    value = unicodedata.normalize("NFC", raw_path.strip())
    if not value:
        return "路径为空"
    unified = value.replace("/", "\\")
    # 形态拒绝一：盘符根（C: / C:\ / D:/）。
    if _RESOURCE_FOLDER_DRIVE_ROOT_RE.match(value) or _RESOURCE_FOLDER_DRIVE_ROOT_RE.match(unified):
        return "盘符根目录不可添加为资源文件夹"
    # 形态拒绝二：UNC 机器根（\\host，无共享名）。
    if _RESOURCE_FOLDER_UNC_MACHINE_ROOT_RE.match(unified):
        return "UNC 机器根不可添加为资源文件夹，请指定具体共享目录"
    # 形态拒绝三：POSIX 文件系统根（/ 或 //）。
    if _RESOURCE_FOLDER_POSIX_ROOT_RE.match(value):
        return "文件系统根目录不可添加为资源文件夹"
    segments = _resource_folder_lexical_parts(raw_path)
    if segments is None:
        # 非绝对路径形态交给后续 normalize 语义处理，此处不拒。
        return ""
    resolved = _resolve_resource_folder_dot_segments(segments)
    if resolved is None:
        return f"路径含越界点段，最终位置歧义，不可添加为资源文件夹：{value}"
    lowered = [seg.casefold() for seg in resolved]
    # 形态拒绝四：Windows 系统目录（首段命中即目录本身与后代拒绝）。
    if lowered and lowered[0] in RESOURCE_FOLDER_BLOCKED_WIN_SEGMENTS:
        return f"系统目录不可添加为资源文件夹：{value}"
    # 形态拒绝五：POSIX 系统目录。
    if lowered and lowered[0] in RESOURCE_FOLDER_BLOCKED_POSIX_SEGMENTS:
        return f"系统目录不可添加为资源文件夹：{value}"
    # 形态拒绝六：用户配置目录根（Users 本身与 Users/<name>）。
    if lowered and lowered[0] == _RESOURCE_FOLDER_USERS_SEGMENT:
        if len(lowered) == 1:
            return f"用户配置目录根不可添加为资源文件夹：{value}"
        if len(lowered) == 2:
            return f"用户配置目录根不可添加为资源文件夹：{value}"
    return ""


def validate_directory_path(raw_path: str) -> str:
    """校验目录在当前主机存在且可读、可写、可遍历，并返回规范路径。"""
    normalized = normalize_directory_path(raw_path)
    if ntpath.splitdrive(normalized)[0] and os.name != "nt" and not os.path.isabs(normalized):
        raise CleanroomException(503, "INVALID_PATH", "目录在当前主机不可访问")
    candidate = Path(normalized)
    try:
        if not candidate.is_dir():
            raise CleanroomException(400, "INVALID_PATH", "目录不存在或不可访问")
        if not os.access(candidate, os.R_OK | os.W_OK | os.X_OK):
            raise CleanroomException(400, "INVALID_PATH", "目录不存在或不可访问")
    except (OSError, RuntimeError, ValueError) as exc:
        raise CleanroomException(503, "INVALID_PATH", "目录暂时不可访问") from exc
    return normalized


def _mapped_drive_unc(raw_path: str) -> str | None:
    """返回 Windows 映射盘路径对应的 UNC 路径；非 Windows 返回 None。"""
    if os.name != "nt":
        return None
    try:
        import ctypes

        normalized = normalize_directory_path(raw_path)
        drive, tail = ntpath.splitdrive(normalized)
        if not drive or drive.startswith(("\\\\", "//")):
            return None
        drive_root = drive + "\\"
        if ctypes.windll.kernel32.GetDriveTypeW(drive_root) != 4:
            return None
        remote_name = ctypes.create_unicode_buffer(32768)
        size = ctypes.c_ulong(len(remote_name))
        result = ctypes.windll.mpr.WNetGetConnectionW(
            drive, remote_name, ctypes.byref(size)
        )
        if result != 0 or not remote_name.value:
            return None
        return ntpath.normpath(ntpath.join(remote_name.value, tail.lstrip("\\/")))
    except (AttributeError, OSError, RuntimeError, ValueError):
        return None


def _windows_path_contains(parent: str, child: str) -> bool:
    try:
        common = ntpath.commonpath([ntpath.normcase(parent), ntpath.normcase(child)])
    except (ValueError, OSError):
        return False
    return ntpath.normcase(common) == ntpath.normcase(parent)


def mount_alias_candidates(raw_path: str, roots: list[Path] | None = None) -> list[dict[str, str]]:
    """给出映射盘与 UNC 之间的未确认对应建议，不自动授权或合并身份。"""
    normalized = normalize_directory_path(raw_path)
    allowed = roots if roots is not None else allowed_roots()
    candidates: list[dict[str, str]] = []
    seen: set[tuple[str, str]] = set()
    mapped_result = _run_bounded_mount_call(
        lambda: _mapped_drive_unc(normalized), MOUNT_PROBE_TIMEOUT_SECONDS
    )
    mapped_path = mapped_result if isinstance(mapped_result, str) else None
    for root in allowed:
        root_text = str(root)
        root_id = root_identity_id(root)
        candidate_path = None
        if mapped_path and _windows_path_contains(root_text, normalized):
            candidate_path = mapped_path
        elif mapped_path and _windows_path_contains(root_text, mapped_path):
            candidate_path = normalized
        else:
            mapped_result = _run_bounded_mount_call(
                lambda path=root_text: _mapped_drive_unc(path),
                MOUNT_PROBE_TIMEOUT_SECONDS,
            )
            mapped_root = mapped_result if isinstance(mapped_result, str) else None
            if mapped_root and _windows_path_contains(mapped_root, normalized):
                candidate_path = normalized
        if not candidate_path:
            continue
        key = (root_id, directory_path_key(candidate_path))
        if key in seen:
            continue
        seen.add(key)
        candidates.append({"root_id": root_id, "path": candidate_path})
    return candidates


def mount_alias_matches(root_path: str, alias_path: str) -> bool:
    """确认两个目录是否为同一挂载点；映射盘对应关系也可由 WinAPI 证明。"""
    root = normalize_directory_path(root_path)
    alias = normalize_directory_path(alias_path)
    try:
        if os.path.samefile(root, alias):
            return True
    except (OSError, RuntimeError, ValueError):
        pass
    for candidate in mount_alias_candidates(alias, [Path(root)]):
        if candidate["root_id"] == root_identity_id(Path(root)):
            return True
    mapped_alias = _mapped_drive_unc(alias)
    return bool(mapped_alias and directory_path_key(mapped_alias) == directory_path_key(root))


def verify_mount_alias(root_path: str, alias_path: str) -> bool | None:
    """用有界等待核验根路径与别名，避免网络文件系统阻塞设置请求。"""
    result = _run_bounded_mount_call(
        lambda: mount_alias_matches(root_path, alias_path),
        MOUNT_PROBE_TIMEOUT_SECONDS,
    )
    return None if result is None else bool(result)


def paths_physically_equivalent(path_a: str | Path, path_b: str | Path) -> bool:
    """判定两个目录路径是否指向同一物理目录（支持规范化、resolve、samefile 与映射盘/UNC 对称核验）。"""
    try:
        norm_a = normalize_directory_path(str(path_a))
        norm_b = normalize_directory_path(str(path_b))
    except CleanroomException:
        return False
    try:
        if directory_path_key(norm_a) == directory_path_key(norm_b):
            return True
    except CleanroomException:
        pass
    try:
        resolved_a = Path(norm_a).resolve(strict=True)
        resolved_b = Path(norm_b).resolve(strict=True)
        if directory_path_key(str(resolved_a)) == directory_path_key(str(resolved_b)):
            return True
        if os.path.samefile(resolved_a, resolved_b):
            return True
    except (OSError, RuntimeError, ValueError, CleanroomException):
        pass
    if verify_mount_alias(norm_a, norm_b) is True:
        return True
    if verify_mount_alias(norm_b, norm_a) is True:
        return True
    return False


def _is_network_path(raw_path: str) -> bool:
    drive, _tail = ntpath.splitdrive(raw_path)
    if drive.startswith(("\\\\", "//")):
        return True
    if os.name == "nt" and drive:
        drive_type = None
        try:
            import ctypes

            drive_type = ctypes.windll.kernel32.GetDriveTypeW(drive + "\\")
            if drive_type == 4:
                return True
        except (AttributeError, OSError, ValueError):
            pass
        if _mapped_drive_unc(raw_path):
            return True
        if drive_type == 1 and _persisted_network_drive(drive):
            return True
        return False
    return bool(_mapped_drive_unc(raw_path))


def _network_root_path(raw_path: str) -> str | None:
    """返回 UNC 共享根或映射盘根，供区分缺失子目录与离线共享。"""
    drive, _tail = ntpath.splitdrive(raw_path)
    if drive.startswith(("\\\\", "//")):
        return drive
    if os.name == "nt" and drive:
        mapped_root = _mapped_drive_unc(raw_path)
        if mapped_root:
            return ntpath.splitdrive(mapped_root)[0]
        drive_type = None
        try:
            import ctypes

            drive_type = ctypes.windll.kernel32.GetDriveTypeW(drive + "\\")
            if drive_type == 4:
                return drive + "\\"
        except (AttributeError, OSError, ValueError):
            pass
        if drive_type == 1 and _persisted_network_drive(drive):
            return drive + "\\"
    return None


def _is_unmapped_windows_drive(raw_path: str) -> bool:
    """识别 Windows 当前会话下未挂载的盘符（如跨权限会话不可见的映射网络盘）。"""
    if os.name != "nt":
        return False
    drive, _tail = ntpath.splitdrive(raw_path)
    if not drive or drive.startswith(("\\\\", "//")):
        return False
    try:
        import ctypes

        return ctypes.windll.kernel32.GetDriveTypeW(drive + "\\") == 1
    except (AttributeError, OSError, ValueError):
        return False


def _probe_mount_sync(raw_path: str) -> dict[str, str | bool]:
    candidate = Path(raw_path)
    network_path = _is_network_path(raw_path)
    try:
        info = candidate.stat()
        if not stat.S_ISDIR(info.st_mode):
            return {"available": False, "reason": "MOUNT_NOT_FOUND", "message": "目录不存在或不是文件夹"}
        with os.scandir(candidate) as entries:
            next(entries, None)
    except FileNotFoundError:
        code = "MOUNT_NOT_FOUND"
        message = "目录不存在"
        if network_path:
            network_root = _network_root_path(raw_path)
            try:
                if not network_root:
                    raise FileNotFoundError
                Path(network_root).stat()
            except PermissionError:
                code = "MOUNT_ACCESS_DENIED"
                message = "当前服务账户无权读取该网络共享"
            except OSError:
                code = "MOUNT_OFFLINE"
                message = "网络目录不可达，或当前服务会话看不到映射盘；可改用 UNC 共享路径（如 \\\\服务器\\共享名\\...）"
        elif _is_unmapped_windows_drive(raw_path):
            code = "MOUNT_OFFLINE"
            message = "该盘符在当前服务会话不可见或未连接；若为映射网络盘，请在同用户会话运行或改用 UNC 共享路径（如 \\\\服务器\\共享名\\...）"
        return {"available": False, "reason": code, "message": message}
    except PermissionError:
        return {"available": False, "reason": "MOUNT_ACCESS_DENIED", "message": "当前服务账户无权读取该目录"}
    except OSError as exc:
        code = "MOUNT_OFFLINE" if network_path else "MOUNT_ACCESS_DENIED"
        message = "网络目录不可达，或服务账户看不到映射盘" if network_path else "当前服务账户无法读取该目录"
        if getattr(exc, "winerror", None) in {53, 64, 67, 121, 1231}:
            code = "MOUNT_OFFLINE"
            message = "网络目录不可达；Windows 服务账户可改用 UNC 路径"
        return {"available": False, "reason": code, "message": message}
    return {"available": True, "reason": "", "message": ""}


def _run_bounded_mount_call(call: Callable[[], Any], timeout: float) -> Any | None:
    """在受限 daemon 线程中探测，超时或已满载时立即返回，避免卡住 API。"""
    if not _MOUNT_PROBE_SLOTS.acquire(blocking=False):
        return None
    completed = threading.Event()
    outcome: dict[str, Any] = {}

    def run() -> None:
        try:
            outcome["value"] = call()
        except Exception as exc:
            outcome["error"] = exc
        finally:
            _MOUNT_PROBE_SLOTS.release()
            completed.set()

    threading.Thread(target=run, name="gw-mount-probe", daemon=True).start()
    if not completed.wait(timeout):
        return None
    error = outcome.get("error")
    if error is not None:
        raise error
    return outcome.get("value")


def probe_mount(raw_path: str, *, timeout: float = MOUNT_PROBE_TIMEOUT_SECONDS) -> dict[str, str | bool]:
    """以有界等待检查挂载可达性，避免网络盘拖住 API 事件循环。"""
    normalized = normalize_directory_path(raw_path)
    result = _run_bounded_mount_call(lambda: _probe_mount_sync(normalized), timeout)
    if result is None:
        return {
            "available": False,
            "reason": "MOUNT_OFFLINE",
            "message": "目录连接检查超时或探测资源已满，路径暂时离线；Windows 服务账户可改用 UNC 路径",
        }
    return result


def resolve_mount_path(raw_path: str, *, strict: bool = False) -> Path | None:
    """有界解析挂载路径；路径解析被网络文件系统阻塞时返回 None。"""
    normalized = normalize_directory_path(raw_path)
    result = _run_bounded_mount_call(
        lambda: Path(normalized).resolve(strict=strict), MOUNT_PROBE_TIMEOUT_SECONDS
    )
    return result if isinstance(result, Path) else None


def _validate_mount_sync(normalized: str) -> tuple[str, str]:
    status = _probe_mount_sync(normalized)
    if not status["available"]:
        return str(status["reason"]), str(status["message"])
    candidate = Path(normalized)
    roots = allowed_roots()
    try:
        _ensure_reparse_targets_within_roots(candidate, roots)
        if os.name == "nt" and _is_network_path(normalized) and any(
            _windows_path_contains(str(root), normalized) for root in roots
        ):
            # Path.resolve() may turn a mapped-drive spelling into its UNC target.
            # Keep the explicitly registered spelling valid without treating the
            # separate UNC spelling as an alias before the user confirms it.
            return "", ""
        resolved = candidate.resolve(strict=True)
        matches = [
            root
            for root in roots
            if _allowed_root_relative_path(normalized, resolved, root) is not None
        ]
    except CleanroomException as exc:
        if exc.code == "PATH_OUTSIDE_ALLOWED_ROOTS":
            return "MOUNT_OUTSIDE_ALLOWED_ROOTS", "该目录不在已授权的允许根内，请检查链接目标或重新登记根目录"
        return exc.code, exc.message
    except (OSError, RuntimeError, ValueError):
        matches = []
    if matches:
        return "", ""
    suggestions = mount_alias_candidates(normalized, roots)
    if suggestions:
        return (
            "MOUNT_ALIAS_UNCONFIRMED",
            "检测到可能对应的映射盘或 UNC 路径，请在允许根设置中明确确认别名后再保存",
        )
    return "MOUNT_OUTSIDE_ALLOWED_ROOTS", "该目录不在已授权的允许根内，请先由管理员登记允许根"


def validate_mount(raw_path: str) -> str:
    """校验目录存在、可读、未离线且位于允许根；不自动合并路径别名。"""
    normalized = normalize_directory_path(raw_path)
    result = _run_bounded_mount_call(
        lambda: _validate_mount_sync(normalized), MOUNT_PROBE_TIMEOUT_SECONDS
    )
    if result is None:
        code, message = "MOUNT_OFFLINE", "目录连接检查超时或探测资源已满，路径暂时离线"
    else:
        code, message = result
    if code:
        status_code = {
            "MOUNT_NOT_FOUND": 404,
            "MOUNT_ACCESS_DENIED": 403,
            "MOUNT_OUTSIDE_ALLOWED_ROOTS": 403,
            "MOUNT_ALIAS_UNCONFIRMED": 409,
            "MOUNT_OFFLINE": 503,
        }.get(code, 403)
        raise CleanroomException(status_code, code, message)
    return normalized


def resolve_within_roots(raw_path: str, *, root_id: str | None = None) -> Path:
    """把调用方给出的路径解析到允许根目录内；越界或未配置根目录一律失败关闭。

    安全约束：
    - 必须已配置 GW_ALLOWED_ROOTS，否则不提供任何本机文件能力；
    - 解析后（含符号链接）必须落在某个允许根目录内，否则 403；
    - 错误信息**不得**回显调用方原始路径。
    """
    roots = allowed_roots()
    if not roots:
        raise CleanroomException(
            403,
            "LOCAL_FILE_ACCESS_NOT_ADMITTED",
            "本机文件访问未获准入（未配置允许根目录）",
        )
    if not isinstance(raw_path, str) or not raw_path.strip():
        raise CleanroomException(400, "INVALID_PATH", "路径参数不合法")
    roots_by_id: dict[str, list[Path]] = {}
    for root in roots:
        roots_by_id.setdefault(root_identity_id(root), []).append(root)
    if root_id is not None:
        candidates = roots_by_id.get(str(root_id), [])
        if not candidates:
            raise CleanroomException(404, "ROOT_NOT_FOUND", "素材来源根不存在")
    else:
        candidates = roots
    try:
        candidate = Path(raw_path).expanduser()
        if not candidate.is_absolute():
            if root_id is None:
                if ".." in candidate.parts:
                    raise CleanroomException(
                        403, "PATH_OUTSIDE_ALLOWED_ROOTS", "目标路径不在允许根目录内"
                    )
                raise CleanroomException(
                    409, "ROOT_ID_REQUIRED", "解析相对路径必须指定 root_id"
                )
            possible = [root / candidate for root in candidates]
        else:
            possible = [candidate]
    except (OSError, RuntimeError, ValueError) as e:
        raise CleanroomException(400, "INVALID_PATH", "路径参数不合法") from e
    for possible_candidate in possible:
        try:
            _ensure_reparse_targets_within_roots(possible_candidate, candidates)
            resolved = possible_candidate.resolve()
        except (OSError, RuntimeError, ValueError):
            continue
        if any(
            _allowed_root_relative_path(possible_candidate, resolved, root)
            is not None
            for root in candidates
        ):
            return resolved
    raise CleanroomException(403, "PATH_OUTSIDE_ALLOWED_ROOTS", "目标路径不在允许根目录内")


def resolve_cache_write_directory(raw_path: str) -> Path:
    """解析并创建允许根内的受管缓存目录（仅缓存落盘使用）。

    安全边界与 ``resolve_within_roots`` 完全一致，不放宽任何 403 语义：
    - 未配置允许根、路径越界、重解析点指向根外，一律失败关闭；
    - 目录按需创建，创建后再复检一次，避免父级重解析点在创建期间被替换。

    返回真实（已解析）目录路径；调用方只能在返回值内写缓存文件。
    """
    resolved = resolve_within_roots(raw_path)
    if resolved.exists() and not resolved.is_dir():
        raise CleanroomException(
            400, "INVALID_CACHE_DIRECTORY", "缓存目录位置已被同名文件占用"
        )
    if not resolved.is_dir():
        try:
            resolved.mkdir(parents=True, exist_ok=True)
        except OSError as exc:
            raise CleanroomException(
                403, "CACHE_DIRECTORY_NOT_WRITABLE", "缓存目录无法创建或不可写"
            ) from exc
    roots = allowed_roots()
    _ensure_reparse_targets_within_roots(resolved, roots)
    final = resolved.resolve()
    if not any(
        _allowed_root_relative_path(raw_path, final, root) is not None
        for root in roots
    ):
        raise CleanroomException(403, "PATH_OUTSIDE_ALLOWED_ROOTS", "目标路径不在允许根目录内")
    return final


def coerce_root_id(root_id: str | None) -> str | None:
    """把请求或索引记录里的根身份归一为 ``root_identity_id`` 形态。

    既有本地素材索引使用完整 SHA-256 摘要作为 root_id；这里把它映射到当前
    允许根的 ``root_<24hex>`` 身份。空值返回 None；无法识别的值原样返回，
    由 ``resolve_within_roots`` 以 404 ROOT_NOT_FOUND 失败关闭。
    """
    if root_id is None:
        return None
    value = str(root_id).strip()
    if not value:
        return None
    for root in allowed_roots():
        if value == root_identity_id(root):
            return value
        digest = hashlib.sha256(os.path.normcase(str(root)).encode("utf-8")).hexdigest()
        if value == digest:
            return root_identity_id(root)
    return value


def resolve_request_path(raw_path: str, *, root_id: str | None = None) -> Path:
    """请求级路径解析：显式 root_id 优先；相对路径在单根部署下取唯一根。

    严格解析器 ``resolve_within_roots`` 仍然对无 root_id 的相对路径返回
    409 ROOT_ID_REQUIRED。本函数只在**恰好配置了一个允许根**时才为相对路径
    补上该唯一根，多根部署绝不猜测（不存在 ``roots[0]`` 回退），调用方必须
    从请求或索引记录透传 root_id。
    """
    selected = coerce_root_id(root_id)
    if selected is None and isinstance(raw_path, str) and raw_path.strip():
        roots = allowed_roots()
        unique_roots = {root_identity_id(root) for root in roots}
        if len(unique_roots) == 1:
            try:
                relative = not Path(raw_path).expanduser().is_absolute()
            except (OSError, RuntimeError, ValueError):
                relative = False
            if relative:
                selected = next(iter(unique_roots))
    return resolve_within_roots(raw_path, root_id=selected)


def resolve_asset_registration_root(raw_path: str) -> tuple[Path, str]:
    """校验资产库登记目录，并返回其允许根与相对前缀。

    登记只接受规范化后的绝对目录；不会像通用路径解析器那样把相对路径
    拼接到任何一个允许根。路径通过 DIR-T2 的存在性与访问权限校验后，
    必须落在某个 ``GW_ALLOWED_ROOTS`` 根目录内。
    """
    # QIN-596：登记入口同样执行系统目录拒绝清单，词法判定先于 normalize，
    # 防止存量允许根（如 GW_ALLOWED_ROOTS 环境根）下静默登记盘符根/系统目录。
    rejection = describe_resource_folder_rejection(raw_path)
    if rejection:
        raise CleanroomException(403, "RESOURCE_FOLDER_NOT_PERMITTED", rejection)
    roots = allowed_roots()
    if not roots:
        raise CleanroomException(
            403,
            "LOCAL_FILE_ACCESS_NOT_ADMITTED",
            "请由管理员在服务端配置 GW_ALLOWED_ROOTS 后再登记素材库",
        )
    # QIN-596（审核 R2）：normalize 消解点段后立刻再执行一次清单策略，与
    # add_root/restore_root 口径一致。拒绝必须先于目录存在性与权限 IO：
    # 原位置在 validate_directory_path 之后，POSIX 主机上盘符路径会先抛
    # INVALID_PATH，令这道门禁不可达。词法层对消解后段为空的点段形态放行
    # （如 C:/Users/x/../..），此处兜住 normalize 后落回盘符根/文件系统根。
    normalized = normalize_directory_path(raw_path)
    normalized_rejection = describe_resource_folder_rejection(normalized)
    if normalized_rejection:
        raise CleanroomException(403, "RESOURCE_FOLDER_NOT_PERMITTED", normalized_rejection)
    normalized = validate_directory_path(normalized)
    try:
        candidate = Path(normalized).resolve(strict=True)
    except (OSError, RuntimeError, ValueError):
        raise CleanroomException(400, "INVALID_PATH", "目录不存在或不可访问") from None
    matches = []
    for root in roots:
        relative = _allowed_root_relative_path(raw_path, candidate, root)
        if relative is not None:
            matches.append((root, relative))
    if not matches:
        raise CleanroomException(
            403,
            "PATH_OUTSIDE_ALLOWED_ROOTS",
            "该素材目录不在服务器允许根目录内，请由管理员配置 GW_ALLOWED_ROOTS 后重试",
        )
    root, relative = max(matches, key=lambda item: len(item[0].parts))
    prefix = "" if str(relative) == "." else relative.as_posix()
    return root, prefix


def relative_display(path: Path) -> str:
    """把绝对路径降级为相对允许根的展示串；找不到允许根时返回文件名，不回显绝对路径。"""
    matches = []
    for root in allowed_roots():
        relative = _allowed_root_relative_path(path, path.resolve(), root)
        if relative is not None:
            matches.append((root, relative))
    if matches:
        _, relative = max(matches, key=lambda item: len(item[0].parts))
        return relative.as_posix()
    return path.name



# 只有服务端明确产物目录可以经通用下载/清理接口访问；根目录状态、视频ACL与无项目generated目录不准入。
OUTPUT_NAMESPACES = frozenset(
    {"ai_uploads", "media_output", "registry_uploads", "local_assets"}
)

_SAFE_SEGMENT_RE = re.compile(r"^[A-Za-z0-9_.\-]+$")


def _validate_safe_segment(segment: str, *, code: str, message: str) -> str:
    """校验单个路径段严格符合 ASCII 安全命名规范（^[A-Za-z0-9_.\\-]+$）且非保留名。"""
    from pathlib import PureWindowsPath

    clean = str(segment or "")
    if (
        not clean
        or len(clean) > 255
        or not _SAFE_SEGMENT_RE.fullmatch(clean)
        or clean in {".", ".."}
        or clean.endswith(".")
        or PureWindowsPath(clean).is_reserved()
    ):
        raise CleanroomException(400, code, message)
    return clean


def _checked_relative_dir(base_root: Path, segments: tuple[str, ...], *, create: bool) -> Path:
    """在指定根目录下逐级校验目录组件并拒绝符号链接或重解析点。"""
    base = base_root.expanduser().resolve(strict=False)
    current = base
    for part in segments:
        current = current / part
        try:
            try:
                info = current.lstat()
            except FileNotFoundError:
                if not create:
                    continue
                current.mkdir(parents=True, exist_ok=True)
                info = current.lstat()
        except OSError:
            raise CleanroomException(403, "OUTPUT_PATH_NOT_ALLOWED", "无法安全核实或创建生成产物目录") from None
        if stat.S_ISLNK(info.st_mode) or getattr(info, "st_file_attributes", 0) & 0x400:
            raise CleanroomException(403, "OUTPUT_PATH_NOT_ALLOWED", "生成产物目录不允许链接或重解析点")
        if not stat.S_ISDIR(info.st_mode):
            raise CleanroomException(403, "OUTPUT_PATH_NOT_ALLOWED", "生成产物目录路径类型非法")
    try:
        resolved = current.resolve(strict=create)
        resolved.relative_to(base)
    except (ValueError, OSError, RuntimeError):
        raise CleanroomException(403, "OUTPUT_PATH_NOT_ALLOWED", "生成产物目录不在允许根目录内") from None
    return resolved


def resolve_generated_output_root(
    project_id: str | None = None,
    *,
    workspace_root: Path | None = None,
    create: bool = True,
) -> Path:
    """解析生成素材默认落盘根目录。

    - 有归属项目（project_id 非空且非 default）：跟随项目工作区目录 `<workspace_root>/projects/<project_id>/generated/`。
    - 无归属项目（独立画布 / 临时生成）：落盘至用户数据目录 `<data_root>/generated/`。
    """
    pid = str(project_id or "").strip()
    if not pid or pid == "default":
        return _checked_relative_dir(data_root(), ("generated",), create=create)

    safe_pid = _validate_safe_segment(pid, code="INVALID_REQUEST", message="project_id 包含非法路径字符")
    if workspace_root is not None:
        base_root = Path(workspace_root).expanduser().resolve(strict=False)
    else:
        # 延迟导入以保持 gw.core.storage 无领域循环依赖。
        from gw.workspaces import context as workspace_context
        from gw.workspaces.service import default_workspace_service

        execution_root = workspace_context.execution_root()
        if execution_root is None:
            execution_root = Path(default_workspace_service.build_execution_context()["result_root"])
        base_root = execution_root.expanduser().resolve(strict=False)
    if not base_root.is_absolute():
        raise CleanroomException(503, "PROJECT_STATE_UNAVAILABLE", "项目工作区根目录不可用")
    return _checked_relative_dir(base_root, ("projects", safe_pid, "generated"), create=create)


#: 项目独立物理工作区 5 个标准阶段子目录（双层项目工作区架构 Phase 1 / QIN-753）。
PROJECT_WORKSPACE_BUCKETS: tuple[str, ...] = (
    "01_script",
    "02_references",
    "03_animatic",
    "04_clips",
    "05_exports",
)
_PROJECT_WORKSPACE_BUCKET_SET = frozenset(PROJECT_WORKSPACE_BUCKETS)
#: 支持按分集子目录（EPxx）二级分桶的阶段目录（QIN-754 PM 护栏）。
EPISODE_SCOPED_BUCKETS: frozenset[str] = frozenset(
    {"01_script", "03_animatic", "04_clips", "05_exports"}
)
#: 项目分桶产物逻辑相对路径前缀（与旧 media_output / registry_uploads 解耦）。
PROJECT_MEDIA_PREFIX = "projects_root"
#: 项目工作区相对路径根类型标识（QIN-761）。
PATH_ROOT_TYPE_PROJECT_WORKSPACE = "project_workspace"
#: 项目工作区自描述清单文件名与 Schema 版本（QIN-761）。
PROJECT_MANIFEST_FILENAME = "project.manifest.json"
PROJECT_MANIFEST_SCHEMA_VERSION = "1.0"
PROJECT_MANIFEST_BUCKETS: dict[str, str] = {
    "script": "01_script",
    "references": "02_references",
    "animatic": "03_animatic",
    "clips": "04_clips",
    "exports": "05_exports",
}
_PROJECT_MANIFEST_FORBIDDEN_KEY_TOKENS: tuple[str, ...] = (
    "api_key",
    "apikey",
    "access_key",
    "secret",
    "password",
    "passwd",
    "token",
    "authorization",
    "cookie",
    "credential",
    "private_key",
)
_PROJECT_MANIFEST_SECRET_VALUE_PREFIXES: tuple[str, ...] = (
    "sk-",
    "bearer ",
    "ghp_",
    "gho_",
    "glpat-",
    "xoxb-",
    "xoxp-",
    "aiza",
)
_EPISODE_SUBDIR_RE = re.compile(r"^[A-Za-z0-9_-]{1,32}$")
_CANONICAL_EPISODE_CODE_RE = re.compile(r"^(?:[Ss]\d{1,3})?[Ee][Pp]\d{1,4}$")
_PROJECT_DIR_ILLEGAL_CHARS_RE = re.compile(r'[<>:"/\\|?*\x00-\x1f\x7f]')
_PROJECT_DIR_WHITESPACE_RE = re.compile(r"\s+")
_PROJECT_DIR_RESERVED_WIN_NAMES = frozenset(
    {
        "CON",
        "PRN",
        "AUX",
        "NUL",
        *(f"COM{i}" for i in range(1, 10)),
        *(f"LPT{i}" for i in range(1, 10)),
    }
)
_PROJECTS_ROOT_WIN_ABS_RE = re.compile(r"^[A-Za-z]:[\\/]")
_PROJECTS_ROOT_UNC_ABS_RE = re.compile(r"^\\\\[^\\/\s]+[\\/][^\\/\s]+")


def _is_absolute_projects_root_path(raw: str) -> bool:
    """判定字符串是否为合法的绝对路径形态（兼容 Windows 盘符/UNC 与 POSIX）。"""
    if not raw or "\x00" in raw:
        return False
    if os.path.isabs(raw):
        return True
    unified = raw.replace("/", "\\")
    return bool(_PROJECTS_ROOT_WIN_ABS_RE.match(unified) or _PROJECTS_ROOT_UNC_ABS_RE.match(unified))


def _check_no_reparse_in_chain(path: Path, *, code: str = "INVALID_PROJECTS_ROOT") -> None:
    """沿路径向根检查所有已存在组件，拒绝任意符号链接或 Windows 重解析点。"""
    checked: set[str] = set()
    current = path
    while True:
        key = str(current)
        if key in checked:
            break
        checked.add(key)
        try:
            info = os.lstat(current)
        except FileNotFoundError:
            pass
        except OSError as exc:
            raise CleanroomException(400, code, "无法安全校验项目媒体根路径") from exc
        else:
            if stat.S_ISLNK(info.st_mode) or _is_reparse_point_info(info):
                raise CleanroomException(400, code, "项目媒体根路径不允许符号链接或重解析点")
        parent = current.parent
        if parent == current:
            break
        current = parent


def validate_projects_root(
    raw_path: str,
    *,
    allow_create: bool = True,
    check_writable: bool = True,
) -> Path:
    """校验项目媒体根路径（Projects Root）合法性与写权限。

    硬约束：
    - 必须是绝对路径且不含 `..` 穿越段；
    - 拒绝系统关键目录、盘符根、文件系统根与用户配置根（复用 QIN-596 词法拒绝清单）；
    - 拒绝符号链接与重解析点；
    - 目录不存在时仅允许在已存在的合法父目录下安全创建，并探测真实写权限。
    """
    if not isinstance(raw_path, str):
        raise CleanroomException(400, "INVALID_PROJECTS_ROOT", "项目媒体根路径必须为字符串")
    value = unicodedata.normalize("NFC", raw_path.strip())
    if not value:
        raise CleanroomException(400, "INVALID_PROJECTS_ROOT", "项目媒体根路径不能为空")
    if "\x00" in value or any(ord(ch) < 32 for ch in value):
        raise CleanroomException(400, "INVALID_PROJECTS_ROOT", "项目媒体根路径包含非法控制字符")
    if not _is_absolute_projects_root_path(value):
        raise CleanroomException(400, "INVALID_PROJECTS_ROOT", "项目媒体根路径必须为绝对路径")
    if ".." in Path(value).parts or ".." in re.split(r"[\\/]+", value):
        raise CleanroomException(400, "INVALID_PROJECTS_ROOT", "项目媒体根路径不允许包含上级目录穿越段")
    rejection = describe_resource_folder_rejection(value)
    if rejection:
        raise CleanroomException(400, "INVALID_PROJECTS_ROOT", f"项目媒体根路径不合法：{rejection}")
    if ntpath.splitdrive(value)[0] and os.name != "nt" and not os.path.isabs(value):
        raise CleanroomException(400, "INVALID_PROJECTS_ROOT", "项目媒体根路径在当前主机不可访问")

    candidate = Path(value)
    _check_no_reparse_in_chain(candidate)

    try:
        info = os.lstat(candidate)
    except FileNotFoundError:
        if not allow_create:
            raise CleanroomException(400, "INVALID_PROJECTS_ROOT", "项目媒体根路径不存在或不可访问") from None
        parent = candidate.parent
        if parent == candidate:
            raise CleanroomException(400, "INVALID_PROJECTS_ROOT", "项目媒体根路径不可为根目录") from None
        try:
            parent_info = os.lstat(parent)
        except OSError:
            raise CleanroomException(400, "INVALID_PROJECTS_ROOT", "父目录不存在或不可访问，请先确认上级目录") from None
        if stat.S_ISLNK(parent_info.st_mode) or _is_reparse_point_info(parent_info):
            raise CleanroomException(400, "INVALID_PROJECTS_ROOT", "父目录不允许为符号链接或重解析点")
        if not stat.S_ISDIR(parent_info.st_mode):
            raise CleanroomException(400, "INVALID_PROJECTS_ROOT", "上级路径不是有效目录")
        try:
            candidate.mkdir(exist_ok=True)
        except OSError as exc:
            raise CleanroomException(
                400, "PROJECTS_ROOT_NOT_WRITABLE", "无法在指定父目录下创建项目媒体根路径，请检查权限"
            ) from exc
        _check_no_reparse_in_chain(candidate)
    except OSError as exc:
        raise CleanroomException(400, "INVALID_PROJECTS_ROOT", "项目媒体根路径不可访问") from exc
    else:
        if stat.S_ISLNK(info.st_mode) or _is_reparse_point_info(info):
            raise CleanroomException(400, "INVALID_PROJECTS_ROOT", "项目媒体根路径不允许符号链接或重解析点")
        if not stat.S_ISDIR(info.st_mode):
            raise CleanroomException(400, "INVALID_PROJECTS_ROOT", "项目媒体根路径必须是目录而非文件")

    if check_writable:
        try:
            if not os.access(candidate, os.R_OK | os.W_OK | os.X_OK):
                raise PermissionError("directory not writable")
            with tempfile.NamedTemporaryFile(dir=candidate, prefix=".gw_probe_", delete=True):
                pass
        except OSError as exc:
            raise CleanroomException(
                400, "PROJECTS_ROOT_NOT_WRITABLE", "项目媒体根路径不可写，请检查目录读写权限"
            ) from exc

    try:
        return candidate.resolve(strict=True)
    except OSError as exc:
        raise CleanroomException(400, "INVALID_PROJECTS_ROOT", "无法解析项目媒体根路径") from exc


def default_projects_root() -> Path:
    """未配置自定义路径时的默认回落路径 `<data_root>/projects`。"""
    return (data_root() / "projects").expanduser().resolve(strict=False)


def get_effective_projects_root() -> Path:
    """读取当前生效的项目媒体根路径；配置损坏或路径失效时 fail-closed，绝不静默越权。"""
    state, ok = load_with_status("storage_settings", None)
    if not ok or (state is not None and not isinstance(state, dict)):
        raise CleanroomException(
            503,
            "STORAGE_SETTINGS_CORRUPT",
            "存储配置文件损坏或不可读取，已拒绝静默回落",
        )
    raw_root = (state or {}).get("projects_root")
    if raw_root is None or (isinstance(raw_root, str) and not raw_root.strip()):
        fallback = default_projects_root()
        _check_no_reparse_in_chain(fallback, code="PROJECTS_ROOT_UNAVAILABLE")
        return fallback
    if not isinstance(raw_root, str):
        raise CleanroomException(503, "PROJECTS_ROOT_UNAVAILABLE", "已保存的项目媒体根路径配置格式无效")
    try:
        return validate_projects_root(raw_root, allow_create=False, check_writable=False)
    except CleanroomException as exc:
        raise CleanroomException(
            503,
            "PROJECTS_ROOT_UNAVAILABLE",
            f"已配置的项目媒体根路径不可用：{exc.message}",
        ) from exc


def sanitize_project_dir_name(project_name: str, project_id: str) -> str:
    """生成安全清洗后的项目目录名 `<sanitized_name>__<short_id>`。

    - `short_id` 固定取完整 `project_id` 的 SHA-256 前 10 位十六进制，避免长公共前缀撞目录；
    - 清洗 Windows/POSIX 非法字符、控制字符、首尾空白与点号，规避保留设备名；
    - 清洗结果为空时回落 `project`（即 `project__<short_id>`）。
    """
    pid = str(project_id or "").strip()
    if not pid:
        raise CleanroomException(400, "INVALID_REQUEST", "project_id 不能为空")
    short_id = hashlib.sha256(pid.encode("utf-8")).hexdigest()[:10]

    normalized = unicodedata.normalize("NFC", str(project_name or ""))
    cleaned = _PROJECT_DIR_ILLEGAL_CHARS_RE.sub("_", normalized)
    cleaned = _PROJECT_DIR_WHITESPACE_RE.sub("_", cleaned)
    cleaned = re.sub(r"_+", "_", cleaned)
    cleaned = cleaned.strip(" ._-")
    if not cleaned:
        cleaned = "project"
    stem = cleaned.split(".")[0].upper()
    if cleaned.upper() in _PROJECT_DIR_RESERVED_WIN_NAMES or stem in _PROJECT_DIR_RESERVED_WIN_NAMES:
        cleaned = f"project_{cleaned}"
    if len(cleaned) > 48:
        cleaned = cleaned[:48].rstrip(" ._-")
    if not cleaned:
        cleaned = "project"
    return f"{cleaned}__{short_id}"


def _normalize_overlap_compare_path(path: Path) -> Path:
    """规范化路径用于父子嵌套/重叠比较（Windows 下大小写不敏感）。"""
    resolved = path.expanduser().resolve(strict=False)
    return Path(os.path.normcase(os.path.normpath(str(resolved))))


def _paths_overlap_or_nest(left: Path, right: Path) -> bool:
    """判断两个路径是否相等或互为父子目录。"""
    a = _normalize_overlap_compare_path(left)
    b = _normalize_overlap_compare_path(right)
    if a == b:
        return True
    try:
        if a.is_relative_to(b) or b.is_relative_to(a):
            return True
    except (OSError, ValueError):
        return False
    return False


def assert_no_public_asset_root_overlap(
    target_dir: Path,
    *,
    code: str = "PROJECT_WORKSPACE_OVERLAPS_ASSET_ROOT",
    status_code: int = 400,
) -> None:
    """校验项目目录不得与已挂载的外部公共资产源目录重叠或互为父子路径。"""
    for root in allowed_roots():
        if _paths_overlap_or_nest(target_dir, root):
            raise CleanroomException(
                status_code,
                code,
                "项目目录不得与已挂载的外部公共资产源目录重叠或互为父子路径",
            )


def validate_project_workspace_dir(
    raw_path: str,
    *,
    allow_create: bool = True,
    check_writable: bool = True,
) -> Path:
    """校验自定义项目文件夹路径：复用 Projects Root 安全边界并禁止与外部公共资产源父子嵌套。"""
    if isinstance(raw_path, str):
        stripped = unicodedata.normalize("NFC", raw_path.strip())
        if (
            stripped
            and "\x00" not in stripped
            and not any(ord(ch) < 32 for ch in stripped)
            and _is_absolute_projects_root_path(stripped)
            and ".." not in Path(stripped).parts
            and ".." not in re.split(r"[\\/]+", stripped)
        ):
            assert_no_public_asset_root_overlap(Path(stripped))
    resolved = validate_projects_root(
        raw_path,
        allow_create=allow_create,
        check_writable=check_writable,
    )
    assert_no_public_asset_root_overlap(resolved)
    return resolved


def assert_no_project_workspace_conflict(
    target_dir: Path,
    *,
    existing_workspace_dirs: Iterable[Path] = (),
    projects_root: Path | None = None,
    code: str = "PROJECT_WORKSPACE_CONFLICT",
    status_code: int = 400,
) -> None:
    """校验项目物理目录不得与全局项目媒体根路径相同/包含之，且不得与任意未物理清除项目目录重叠或互为父子。"""
    target_norm = _normalize_overlap_compare_path(target_dir)
    if projects_root is not None:
        root_norm = _normalize_overlap_compare_path(projects_root)
        if target_norm == root_norm:
            raise CleanroomException(
                status_code,
                code,
                "项目目录不得与全局项目媒体根路径相同",
            )
        try:
            if root_norm.is_relative_to(target_norm):
                raise CleanroomException(
                    status_code,
                    code,
                    "项目目录不得包含全局项目媒体根路径",
                )
        except (OSError, ValueError):
            pass

    for existing_dir in existing_workspace_dirs:
        if _paths_overlap_or_nest(target_dir, existing_dir):
            raise CleanroomException(
                status_code,
                code,
                "项目目录不得与已有项目的物理目录相同或互为父子路径",
            )


def cleanup_created_workspace_dirs(created_dirs: Iterable[Path]) -> None:
    """仅逆序回收本次调用新创建的空目录，绝不删除已存在的用户目录或非空目录。"""
    for path in reversed(list(created_dirs)):
        with contextlib.suppress(OSError):
            path.rmdir()


def create_default_project_workspace_dir(
    root: Path,
    dir_name: str,
    *,
    created_dirs: list[Path] | None = None,
) -> Path:
    """新建项目在 default 模式下创建冻结子目录，并精确记录本次新建的目录以便失败回滚。"""
    safe_name = _validate_frozen_project_dir_segment(dir_name)
    try:
        root.mkdir(parents=True, exist_ok=True)
    except OSError as exc:
        raise CleanroomException(
            503,
            "PROJECTS_ROOT_UNAVAILABLE",
            "无法创建项目媒体根路径，请检查目录权限",
        ) from exc
    _check_no_reparse_in_chain(root, code="OUTPUT_PATH_NOT_ALLOWED")

    candidate = root / safe_name
    pre_exists = False
    with contextlib.suppress(OSError):
        os.lstat(candidate)
        pre_exists = True

    resolved = _checked_relative_dir(root, (safe_name,), create=True)
    if not pre_exists and created_dirs is not None:
        created_dirs.append(resolved)
    return resolved


def initialize_project_workspace_buckets(
    workspace_dir: Path,
    *,
    created_dirs: list[Path] | None = None,
) -> Path:
    """在已校验的项目物理目录下初始化标准 5 阶段子目录（01_script..05_exports），并可记录本次新建的空桶目录。"""
    _check_no_reparse_in_chain(workspace_dir, code="PROJECT_WORKSPACE_UNAVAILABLE")
    for bucket in PROJECT_WORKSPACE_BUCKETS:
        candidate = workspace_dir / bucket
        pre_exists = False
        with contextlib.suppress(OSError):
            os.lstat(candidate)
            pre_exists = True
        resolved_bucket = _checked_relative_dir(workspace_dir, (bucket,), create=True)
        if not pre_exists and created_dirs is not None:
            created_dirs.append(resolved_bucket)
    return workspace_dir


def _validate_frozen_project_dir_segment(raw_dir: str) -> str:
    """校验 default 模式下冻结的相对项目目录名（单段、无路径穿越或非法字符）。"""
    from pathlib import PureWindowsPath

    value = unicodedata.normalize("NFC", str(raw_dir or "").strip())
    if (
        not value
        or len(value) > 128
        or "/" in value
        or "\\" in value
        or ":" in value
        or value in {".", ".."}
        or value.endswith((" ", "."))
        or _PROJECT_DIR_ILLEGAL_CHARS_RE.search(value)
        or PureWindowsPath(value).is_reserved()
    ):
        raise CleanroomException(
            503,
            "PROJECT_WORKSPACE_UNAVAILABLE",
            "项目绑定的目录锚点不合法，已拒绝回落",
        )
    return value


def sanitize_episode_subdir(episode_code: str | None) -> str | None:
    """校验并归一化分集二级子目录名（100% 纯 ASCII，如 EP01 / S01EP02）。"""
    from pathlib import PureWindowsPath

    if episode_code is None:
        return None
    raw = str(episode_code).strip()
    if not raw:
        return None
    if _CANONICAL_EPISODE_CODE_RE.fullmatch(raw):
        raw = raw.upper()
    if (
        not _EPISODE_SUBDIR_RE.fullmatch(raw)
        or raw in {".", ".."}
        or PureWindowsPath(raw).is_reserved()
    ):
        raise CleanroomException(
            400,
            "INVALID_EPISODE_CODE",
            "分集子目录名必须为纯 ASCII 标识（例如 EP01 或 S01EP01）",
        )
    return raw


def sanitize_ascii_media_filename(
    raw_name: str,
    *,
    default_stem: str = "media",
    default_ext: str = "",
    max_len: int = 96,
) -> str:
    """将任意原始文件名清洗为 100% 纯 ASCII 安全单段文件名（遵循 GLOBAL-NAMING-SPEC）。"""
    from pathlib import PureWindowsPath

    raw = str(raw_name or "").replace("\\", "/").rsplit("/", 1)[-1].strip()
    stem, dot, ext = raw.rpartition(".")
    if not dot:
        stem, ext = raw, ""
    clean_stem = "".join(ch for ch in stem if ch.isascii() and (ch.isalnum() or ch in "-_")).strip("-_")
    if not clean_stem:
        clean_stem = default_stem
    if clean_stem.upper() in _PROJECT_DIR_RESERVED_WIN_NAMES or PureWindowsPath(clean_stem).is_reserved():
        clean_stem = f"f_{clean_stem}"
    raw_ext = ext or default_ext.lstrip(".")
    clean_ext = "".join(ch for ch in raw_ext if ch.isascii() and ch.isalnum()).lower()[:16]
    budget = max(8, max_len - (len(clean_ext) + 1 if clean_ext else 0))
    clean_stem = clean_stem[:budget].rstrip("-_") or default_stem
    return f"{clean_stem}.{clean_ext}" if clean_ext else clean_stem


def write_file_atomic(target: Path, data: bytes) -> int:
    """使用同目录唯一 .part 临时文件 + fsync + os.replace 原子落盘，失败时清理半文件。"""
    import uuid

    partial = target.parent / f".{target.name}.{uuid.uuid4().hex[:8]}.part"
    try:
        with partial.open("wb") as handle:
            handle.write(data)
            handle.flush()
            os.fsync(handle.fileno())
        os.replace(partial, target)
    except Exception:
        try:
            partial.unlink(missing_ok=True)
        except OSError:
            pass
        raise
    return len(data)


def _projects_state_file_candidates() -> list[Path]:
    """返回当前上下文可能存放 projects.json 的候选路径（零循环依赖）。"""
    candidates: list[Path] = []
    try:
        from gw.workspaces import context as workspace_context

        exec_root = workspace_context.execution_root()
        if exec_root is not None:
            candidates.append(Path(exec_root).expanduser().resolve(strict=False) / "projects.json")
    except Exception:
        pass
    try:
        d_root = data_root().expanduser().resolve(strict=False) / "projects.json"
        if d_root not in candidates:
            candidates.append(d_root)
    except Exception:
        pass
    return candidates


def _lookup_persisted_project_workspace_binding(
    project_id: str | None = None,
    *,
    project_dir_hint: str | None = None,
) -> tuple[str | None, str | None]:
    """从持久化 projects.json 查询项目的 (workspace_dir, workspace_mode) 绑定。

    - 不导入 gw.projects_hub，避免循环依赖；
    - 仅做只读查找：文件不存在、结构缺失或老项目未登记绑定时返回 (None, None)。
    """
    pid = str(project_id or "").strip()
    dir_hint = str(project_dir_hint or "").strip()
    if not pid and not dir_hint:
        return None, None
    hint_short: str | None = None
    if dir_hint and "__" in dir_hint:
        tail = dir_hint.rsplit("__", 1)[-1]
        if len(tail) == 10 and all(ch in "0123456789abcdef" for ch in tail.lower()):
            hint_short = tail.lower()

    for projects_path in _projects_state_file_candidates():
        try:
            if not projects_path.is_file():
                continue
            raw_data = json.loads(projects_path.read_text(encoding="utf-8"))
        except (OSError, ValueError):
            continue
        if not isinstance(raw_data, dict):
            continue
        projects = raw_data.get("projects")
        if not isinstance(projects, dict):
            continue

        record: dict[str, Any] | None = None
        if pid:
            candidate = projects.get(pid)
            if isinstance(candidate, dict):
                record = candidate
        elif dir_hint:
            for item_id, candidate in projects.items():
                if not isinstance(candidate, dict):
                    continue
                cand_dir = str(candidate.get("workspace_dir") or "").strip()
                if cand_dir and cand_dir == dir_hint:
                    record = candidate
                    break
            if record is None and hint_short is not None:
                for item_id, candidate in projects.items():
                    if not isinstance(candidate, dict):
                        continue
                    if hashlib.sha256(str(item_id).encode("utf-8")).hexdigest()[:10] == hint_short:
                        record = candidate
                        break

        if record is not None:
            raw_dir = str(record.get("workspace_dir") or "").strip()
            raw_mode = str(record.get("workspace_mode") or "").strip() or None
            if raw_dir:
                return raw_dir, raw_mode
            return None, None
    return None, None


def resolve_project_workspace_dir(
    project_id: str,
    project_name: str,
    bucket: str | None = None,
    *,
    episode_code: str | None = None,
    create: bool = False,
    workspace_dir: str | None = None,
    workspace_mode: str | None = None,
) -> Path:
    """统一项目物理目录解析器（支持冻结目录锚点、custom/default 失联 fail-closed、标准 5 桶、EPxx 分集子目录与老项目回落）。

    当调用方未显式传入 `workspace_dir` / `workspace_mode` 时，自动按 `project_id` 从持久化
    `projects.json` 查询绑定锚点，确保下游媒体上传/生成/导出无需修改调用签名即可尊重项目目录绑定。
    """
    if bucket is not None:
        if not isinstance(bucket, str) or bucket not in _PROJECT_WORKSPACE_BUCKET_SET:
            raise CleanroomException(
                400,
                "INVALID_PROJECT_BUCKET",
                f"非法的项目阶段子目录：{bucket}",
            )

    ep_dir = sanitize_episode_subdir(episode_code) if (bucket in EPISODE_SCOPED_BUCKETS) else None
    sub_segments: tuple[str, ...]
    if bucket is None:
        sub_segments = ()
    elif ep_dir is not None:
        sub_segments = (bucket, ep_dir)
    else:
        sub_segments = (bucket,)

    if workspace_dir is None and workspace_mode is None and project_id:
        workspace_dir, workspace_mode = _lookup_persisted_project_workspace_binding(project_id)

    raw_bound = workspace_dir.strip() if isinstance(workspace_dir, str) else ""
    is_custom = workspace_mode == "custom" or (
        workspace_mode is None and bool(raw_bound) and _is_absolute_projects_root_path(raw_bound)
    )
    if is_custom:
        if not raw_bound:
            raise CleanroomException(
                503,
                "PROJECT_WORKSPACE_UNAVAILABLE",
                "项目自定义目录绑定缺失，已拒绝静默回落",
            )
        try:
            resolved_custom = validate_project_workspace_dir(
                raw_bound,
                allow_create=False,
                check_writable=create,
            )
        except CleanroomException as exc:
            raise CleanroomException(
                503,
                "PROJECT_WORKSPACE_UNAVAILABLE",
                f"项目绑定的自定义目录不可用：{exc.message}",
            ) from exc
        if sub_segments:
            return _checked_relative_dir(resolved_custom, sub_segments, create=create)
        return resolved_custom

    root = get_effective_projects_root()
    if raw_bound:
        dir_name = _validate_frozen_project_dir_segment(raw_bound)
        _check_no_reparse_in_chain(root, code="PROJECT_WORKSPACE_UNAVAILABLE")
        project_root = root / dir_name
        try:
            info = os.lstat(project_root)
        except FileNotFoundError:
            raise CleanroomException(
                503,
                "PROJECT_WORKSPACE_UNAVAILABLE",
                "项目绑定的默认子目录在当前项目媒体根路径下不存在，已拒绝静默重建",
            ) from None
        except OSError as exc:
            raise CleanroomException(
                503,
                "PROJECT_WORKSPACE_UNAVAILABLE",
                "项目绑定的默认子目录不可访问，已拒绝静默回落",
            ) from exc
        if stat.S_ISLNK(info.st_mode) or _is_reparse_point_info(info):
            raise CleanroomException(
                503,
                "PROJECT_WORKSPACE_UNAVAILABLE",
                "项目绑定的默认子目录不允许符号链接或重解析点",
            )
        if not stat.S_ISDIR(info.st_mode):
            raise CleanroomException(
                503,
                "PROJECT_WORKSPACE_UNAVAILABLE",
                "项目绑定的默认子目录不是有效目录",
            )
        try:
            resolved_root = root.resolve(strict=True)
            resolved_project = project_root.resolve(strict=True)
            resolved_project.relative_to(resolved_root)
        except (ValueError, OSError, RuntimeError) as exc:
            raise CleanroomException(
                503,
                "PROJECT_WORKSPACE_UNAVAILABLE",
                "项目绑定的默认子目录不在允许的项目媒体根路径内",
            ) from exc
        if sub_segments:
            return _checked_relative_dir(resolved_project, sub_segments, create=create)
        return resolved_project

    if create:
        try:
            root.mkdir(parents=True, exist_ok=True)
        except OSError as exc:
            raise CleanroomException(
                503,
                "PROJECTS_ROOT_UNAVAILABLE",
                "无法创建项目媒体根路径，请检查目录权限",
            ) from exc
        _check_no_reparse_in_chain(root, code="OUTPUT_PATH_NOT_ALLOWED")

    dir_name = sanitize_project_dir_name(project_name, project_id)
    segments: tuple[str, ...] = (dir_name, *sub_segments)
    return _checked_relative_dir(root, segments, create=create)


def format_project_media_relative_path(
    project_id: str,
    project_name: str,
    bucket: str,
    filename: str,
    *,
    episode_code: str | None = None,
) -> str:
    """构造项目分桶产物的受管逻辑相对路径 `projects_root/<项目目录>/<桶>/[EPxx/]<纯ASCII文件名>`。

    - default 冻结目录项目优先使用持久化冻结子目录名（改名后仍保持一致）；
    - custom 目录项目使用 `<清洗名>__<short_id>` 作为不含宿主机绝对路径的逻辑锚点，
      读回时由 `resolve_project_media_path` 自动映射到受管 custom 物理目录。
    """
    if not isinstance(bucket, str) or bucket not in _PROJECT_WORKSPACE_BUCKET_SET:
        raise CleanroomException(400, "INVALID_PROJECT_BUCKET", f"非法的项目阶段子目录：{bucket}")
    safe_name = _validate_safe_segment(
        filename,
        code="INVALID_FILENAME",
        message="项目媒体文件名必须为纯 ASCII 安全单段名",
    )
    bound_dir, bound_mode = _lookup_persisted_project_workspace_binding(project_id)
    if (
        bound_dir
        and bound_mode != "custom"
        and not _is_absolute_projects_root_path(bound_dir)
    ):
        dir_name = _validate_frozen_project_dir_segment(bound_dir)
    else:
        dir_name = sanitize_project_dir_name(project_name, project_id)
    ep_dir = sanitize_episode_subdir(episode_code) if (bucket in EPISODE_SCOPED_BUCKETS) else None
    if ep_dir is not None:
        return f"{PROJECT_MEDIA_PREFIX}/{dir_name}/{bucket}/{ep_dir}/{safe_name}"
    return f"{PROJECT_MEDIA_PREFIX}/{dir_name}/{bucket}/{safe_name}"


def resolve_project_media_path(
    raw_path: str,
    *,
    must_exist: bool = True,
    expected_project_dir: str | None = None,
    expected_project_id: str | None = None,
) -> Path:
    """将逻辑相对路径 `projects_root/<项目目录>/<桶>/[EPxx/]<文件名>` 解析为真实文件并严控安全边界。

    兼容三类项目：
    1. custom 自定义目录项目：通过项目持久化绑定映射到已校验的 custom 物理根目录（失联/软链 fail-closed 返回 503）；
    2. default 冻结目录项目：在受管 ProjectsRoot 下按冻结目录解析；
    3. 老项目回落：在受管 ProjectsRoot 下按 `<项目目录>` 解析。
    """
    from pathlib import PureWindowsPath

    raw = str(raw_path or "")
    pieces = raw.replace("\\", "/").split("/")
    if (
        not raw
        or len(raw) > 2048
        or ":" in raw
        or any(ord(ch) < 32 for ch in raw)
        or len(pieces) not in (4, 5)
        or pieces[0] != PROJECT_MEDIA_PREFIX
        or any(
            part in {"", ".", ".."}
            or part.endswith((" ", "."))
            or PureWindowsPath(part).is_reserved()
            for part in pieces
        )
    ):
        raise CleanroomException(403, "OUTPUT_PATH_NOT_ALLOWED", "目标不是已准入的项目工作区产物")

    project_dir = pieces[1]
    bucket = pieces[2]
    if bucket not in _PROJECT_WORKSPACE_BUCKET_SET:
        raise CleanroomException(403, "OUTPUT_PATH_NOT_ALLOWED", "目标不在合法的项目阶段子目录内")
    if len(pieces) == 5:
        episode_dir = pieces[3]
        filename = pieces[4]
        if bucket not in EPISODE_SCOPED_BUCKETS or not _EPISODE_SUBDIR_RE.fullmatch(episode_dir):
            raise CleanroomException(403, "OUTPUT_PATH_NOT_ALLOWED", "目标分集子目录不合法")
    else:
        filename = pieces[3]
    if not _SAFE_SEGMENT_RE.fullmatch(filename):
        raise CleanroomException(403, "OUTPUT_PATH_NOT_ALLOWED", "项目产物文件名必须为纯 ASCII 安全名")

    if expected_project_dir is not None and project_dir != expected_project_dir:
        raise CleanroomException(403, "OUTPUT_PATH_NOT_ALLOWED", "目标文件不属于当前项目工作区")
    if expected_project_id is not None:
        pid = str(expected_project_id or "").strip()
        if pid:
            expected_short = hashlib.sha256(pid.encode("utf-8")).hexdigest()[:10]
            if not project_dir.endswith(f"__{expected_short}"):
                raise CleanroomException(403, "OUTPUT_PATH_NOT_ALLOWED", "目标文件与资产所属项目不匹配")

    bound_dir, bound_mode = _lookup_persisted_project_workspace_binding(
        expected_project_id,
        project_dir_hint=project_dir,
    )
    is_custom_binding = bool(bound_dir) and (
        bound_mode == "custom" or _is_absolute_projects_root_path(bound_dir or "")
    )
    if is_custom_binding:
        try:
            base = validate_project_workspace_dir(
                bound_dir or "",
                allow_create=False,
                check_writable=False,
            )
        except CleanroomException as exc:
            raise CleanroomException(
                503,
                "PROJECT_WORKSPACE_UNAVAILABLE",
                f"项目绑定的自定义目录不可用：{exc.message}",
            ) from exc
        rel_parts = pieces[2:]
    else:
        root = get_effective_projects_root()
        base = root.expanduser().resolve(strict=False)
        _check_no_reparse_in_chain(base, code="OUTPUT_PATH_NOT_ALLOWED")
        rel_parts = pieces[1:]

    current = base
    exists = True
    for index, part in enumerate(rel_parts):
        current = current / part
        try:
            info = current.lstat()
        except FileNotFoundError:
            exists = False
            continue
        except OSError:
            raise CleanroomException(403, "OUTPUT_PATH_NOT_ALLOWED", "无法安全核实项目产物路径") from None
        if stat.S_ISLNK(info.st_mode) or _is_reparse_point_info(info):
            raise CleanroomException(403, "OUTPUT_PATH_NOT_ALLOWED", "项目产物路径不允许链接或重解析点")
        require_directory = index < len(rel_parts) - 1
        if not (stat.S_ISDIR(info.st_mode) if require_directory else stat.S_ISREG(info.st_mode)):
            raise CleanroomException(403, "OUTPUT_PATH_NOT_ALLOWED", "项目产物路径类型不符合准入要求")
    try:
        resolved = current.resolve(strict=must_exist)
        resolved.relative_to(base)
    except FileNotFoundError:
        raise CleanroomException(404, "FILE_NOT_FOUND", "项目产物不存在") from None
    except (ValueError, OSError, RuntimeError):
        raise CleanroomException(403, "OUTPUT_PATH_NOT_ALLOWED", "目标不在受管项目媒体根路径内") from None
    if must_exist and not exists:
        raise CleanroomException(404, "FILE_NOT_FOUND", "项目产物不存在")
    return resolved


# ---------------------------------------------------------------------------
# QIN-760：删除项目专有媒体安全清理围栏（仅限 5 标准桶，严禁触碰公共资产库与根目录清单）
# ---------------------------------------------------------------------------


def _path_overlaps_any(target: Path, protected_roots: Iterable[Path]) -> bool:
    """检查目标路径是否与任意受保护目录相等或互为父子路径。"""
    return any(_paths_overlap_or_nest(target, root) for root in protected_roots)


def _resolve_project_root_for_cleanup(
    project_id: str,
    project_name: str,
    *,
    workspace_dir: str | None = None,
    workspace_mode: str | None = None,
) -> tuple[Path | None, Path | None, str]:
    """解析待清理项目的受管物理根目录；无物理目录的旧项目幂等返回 (None, ...)。

    返回 ``(resolved_project_root, effective_projects_root, logical_dir_name)``。
    若路径包含符号链接/重解析点、越界或非法根目录，立即 fail-closed 抛出 CleanroomException。
    """
    raw_bound = workspace_dir.strip() if isinstance(workspace_dir, str) else ""
    is_custom = workspace_mode == "custom" or (
        workspace_mode is None and bool(raw_bound) and _is_absolute_projects_root_path(raw_bound)
    )
    logical_dir_name = sanitize_project_dir_name(project_name, project_id)
    effective_root: Path | None = None
    with contextlib.suppress(CleanroomException):
        effective_root = get_effective_projects_root()

    if is_custom:
        if not raw_bound:
            raise CleanroomException(
                400, "PROJECT_CLEANUP_PATH_UNSAFE", "项目自定义目录绑定缺失，已拒绝清理"
            )
        if "\x00" in raw_bound or any(ord(ch) < 32 for ch in raw_bound):
            raise CleanroomException(
                400, "PROJECT_CLEANUP_PATH_UNSAFE", "项目物理目录包含非法控制字符，已拒绝清理"
            )
        if ".." in Path(raw_bound).parts or ".." in re.split(r"[\\/]+", raw_bound):
            raise CleanroomException(
                400, "PROJECT_CLEANUP_PATH_UNSAFE", "项目物理目录不允许包含上级目录穿越段，已拒绝清理"
            )
        candidate = Path(raw_bound)
        _check_no_reparse_in_chain(candidate, code="PROJECT_CLEANUP_SYMLINK_BLOCKED")
        try:
            info = os.lstat(candidate)
        except FileNotFoundError:
            return None, effective_root, logical_dir_name
        except OSError as exc:
            raise CleanroomException(
                400, "PROJECT_CLEANUP_PATH_UNSAFE", "无法安全访问项目物理目录，已拒绝清理"
            ) from exc
        if stat.S_ISLNK(info.st_mode) or _is_reparse_point_info(info):
            raise CleanroomException(
                400, "PROJECT_CLEANUP_SYMLINK_BLOCKED", "项目物理目录不允许符号链接或重解析点，已拒绝清理"
            )
        if not stat.S_ISDIR(info.st_mode):
            raise CleanroomException(
                400, "PROJECT_CLEANUP_PATH_UNSAFE", "项目物理目录不是有效目录，已拒绝清理"
            )
        try:
            resolved_custom = validate_projects_root(
                str(candidate), allow_create=False, check_writable=False
            )
        except CleanroomException as exc:
            raise CleanroomException(
                400, "PROJECT_CLEANUP_PATH_UNSAFE", f"项目物理目录未通过安全围栏校验：{exc.message}"
            ) from exc
        return resolved_custom, effective_root, logical_dir_name

    if effective_root is None:
        effective_root = get_effective_projects_root()
    _check_no_reparse_in_chain(effective_root, code="PROJECT_CLEANUP_SYMLINK_BLOCKED")
    dir_name = (
        _validate_frozen_project_dir_segment(raw_bound)
        if raw_bound
        else logical_dir_name
    )
    candidate = effective_root / dir_name
    try:
        info = os.lstat(candidate)
    except FileNotFoundError:
        return None, effective_root, dir_name
    except OSError as exc:
        raise CleanroomException(
            400, "PROJECT_CLEANUP_PATH_UNSAFE", "无法安全访问项目物理目录，已拒绝清理"
        ) from exc
    if stat.S_ISLNK(info.st_mode) or _is_reparse_point_info(info):
        raise CleanroomException(
            400, "PROJECT_CLEANUP_SYMLINK_BLOCKED", "项目物理目录不允许符号链接或重解析点，已拒绝清理"
        )
    if not stat.S_ISDIR(info.st_mode):
        raise CleanroomException(
            400, "PROJECT_CLEANUP_PATH_UNSAFE", "项目物理目录不是有效目录，已拒绝清理"
        )
    try:
        resolved_root = effective_root.resolve(strict=True)
        resolved_project = candidate.resolve(strict=True)
        resolved_project.relative_to(resolved_root)
    except (ValueError, OSError, RuntimeError) as exc:
        raise CleanroomException(
            400, "PROJECT_CLEANUP_PATH_UNSAFE", "项目物理目录不在受管项目媒体根路径内，已拒绝清理"
        ) from exc
    return resolved_project, effective_root, dir_name


def cleanup_project_workspace_media(
    project_id: str,
    project_name: str,
    *,
    workspace_dir: str | None = None,
    workspace_mode: str | None = None,
    other_project_dirs: Iterable[Path] = (),
    public_asset_roots: Iterable[Path] | None = None,
) -> dict[str, Any]:
    """安全清理指定项目受管 5 桶（01_script..05_exports）内的专有媒体文件。

    安全不变量：
    1. 严禁触碰任何全局公共资产目录（allowed_roots + public_asset_roots）及其他项目目录；
    2. 严禁对项目根目录执行 rmtree，绝不删除根目录下的 project.manifest.json 或用户非受管文件；
    3. 两阶段执行：先全量 lstat 预扫描 5 桶，发现任意符号链接/重解析点或越界路径即立即中止（零文件删除），
       确保外部公共库文件字节级完好；
    4. 删除阶段若个别文件失败（如权限/占用），不吞错，收集脱敏相对路径明细返回调用方。
    """
    project_root, effective_root, logical_dir_name = _resolve_project_root_for_cleanup(
        project_id,
        project_name,
        workspace_dir=workspace_dir,
        workspace_mode=workspace_mode,
    )
    if project_root is None:
        return {
            "project_root": None,
            "deleted_files": 0,
            "freed_bytes": 0,
            "cleaned_relpaths": [],
            "cleaned_project_relpaths": [],
            "failed_files": [],
        }

    protected_public_roots: list[Path] = list(allowed_roots())
    if public_asset_roots is not None:
        protected_public_roots.extend(Path(r) for r in public_asset_roots)
    sibling_dirs: list[Path] = [Path(d) for d in other_project_dirs]

    if _path_overlaps_any(project_root, protected_public_roots):
        raise CleanroomException(
            400,
            "PROJECT_CLEANUP_PATH_UNSAFE",
            "目标清理目录与已挂载的公共资产库目录重叠或嵌套，已拒绝清理",
        )
    assert_no_project_workspace_conflict(
        project_root,
        existing_workspace_dirs=sibling_dirs,
        projects_root=effective_root,
        code="PROJECT_CLEANUP_PATH_UNSAFE",
        status_code=400,
    )

    # 阶段 A：Fail-Fast 全量预检（绝不跟随符号链接，发现即中止，零删除副作用）
    files_to_delete: list[tuple[Path, str, str, int]] = []
    subdirs_to_prune: list[Path] = []

    def _scan_dir(current_dir: Path, resolved_bucket: Path, bucket: str) -> None:
        try:
            with os.scandir(current_dir) as entries:
                entry_list = list(entries)
        except OSError as exc:
            raise CleanroomException(
                400, "PROJECT_CLEANUP_PATH_UNSAFE", f"无法安全扫描项目桶目录 {bucket}"
            ) from exc

        for entry in entry_list:
            entry_path = Path(entry.path)
            try:
                st = os.lstat(entry_path)
            except OSError as exc:
                raise CleanroomException(
                    400, "PROJECT_CLEANUP_PATH_UNSAFE", f"无法安全校验项目桶条目：{bucket}"
                ) from exc
            if stat.S_ISLNK(st.st_mode) or _is_reparse_point_info(st):
                raise CleanroomException(
                    400,
                    "PROJECT_CLEANUP_SYMLINK_BLOCKED",
                    f"检测到项目桶 {bucket} 内存在符号链接或重解析点，已拦截拒绝以保护公共资产库",
                )
            try:
                resolved_entry = entry_path.resolve(strict=True)
                resolved_entry.relative_to(resolved_bucket)
            except (ValueError, OSError, RuntimeError) as exc:
                raise CleanroomException(
                    400,
                    "PROJECT_CLEANUP_PATH_UNSAFE",
                    f"检测到项目桶 {bucket} 内条目越界，已拒绝清理",
                ) from exc
            if _path_overlaps_any(resolved_entry, protected_public_roots) or _path_overlaps_any(
                resolved_entry, sibling_dirs
            ):
                raise CleanroomException(
                    400,
                    "PROJECT_CLEANUP_PATH_UNSAFE",
                    f"检测到项目桶 {bucket} 内条目与公共资产库或其他项目重叠，已拒绝清理",
                )

            if stat.S_ISDIR(st.st_mode):
                _scan_dir(entry_path, resolved_bucket, bucket)
                subdirs_to_prune.append(entry_path)
            elif stat.S_ISREG(st.st_mode):
                rel_in_project = resolved_entry.relative_to(project_root).as_posix()
                logical_relpath = f"{PROJECT_MEDIA_PREFIX}/{logical_dir_name}/{rel_in_project}"
                files_to_delete.append((entry_path, rel_in_project, logical_relpath, int(st.st_size)))
            else:
                raise CleanroomException(
                    400,
                    "PROJECT_CLEANUP_PATH_UNSAFE",
                    f"项目桶 {bucket} 内包含非常规文件类型，已拒绝清理",
                )

    for bucket in PROJECT_WORKSPACE_BUCKETS:
        bucket_path = project_root / bucket
        try:
            b_stat = os.lstat(bucket_path)
        except FileNotFoundError:
            continue
        except OSError as exc:
            raise CleanroomException(
                400, "PROJECT_CLEANUP_PATH_UNSAFE", f"无法安全访问项目桶目录 {bucket}"
            ) from exc
        if stat.S_ISLNK(b_stat.st_mode) or _is_reparse_point_info(b_stat):
            raise CleanroomException(
                400,
                "PROJECT_CLEANUP_SYMLINK_BLOCKED",
                f"项目桶目录 {bucket} 不允许符号链接或重解析点，已拦截拒绝",
            )
        if not stat.S_ISDIR(b_stat.st_mode):
            raise CleanroomException(
                400, "PROJECT_CLEANUP_PATH_UNSAFE", f"项目桶路径 {bucket} 不是有效目录，已拒绝清理"
            )
        try:
            resolved_bucket = bucket_path.resolve(strict=True)
            resolved_bucket.relative_to(project_root)
        except (ValueError, OSError, RuntimeError) as exc:
            raise CleanroomException(
                400, "PROJECT_CLEANUP_PATH_UNSAFE", f"项目桶目录 {bucket} 超出项目工作区边界，已拒绝清理"
            ) from exc
        _scan_dir(bucket_path, resolved_bucket, bucket)

    # 阶段 B：执行受控删除并汇总统计（不吞错，脱敏记录失败条目）
    deleted_files = 0
    freed_bytes = 0
    cleaned_relpaths: list[str] = []
    cleaned_project_relpaths: list[str] = []
    failed_files: list[dict[str, str]] = []

    for file_path, rel_in_project, logical_relpath, file_size in files_to_delete:
        try:
            recheck = os.lstat(file_path)
            if stat.S_ISLNK(recheck.st_mode) or _is_reparse_point_info(recheck):
                raise CleanroomException(
                    400,
                    "PROJECT_CLEANUP_SYMLINK_BLOCKED",
                    "删除前复检发现符号链接或重解析点，已中止清理",
                )
            os.unlink(file_path)
        except CleanroomException:
            raise
        except OSError as exc:
            failed_files.append(
                {
                    "path": rel_in_project,
                    "reason": str(exc.strerror or type(exc).__name__),
                }
            )
        else:
            deleted_files += 1
            freed_bytes += file_size
            cleaned_relpaths.append(logical_relpath)
            cleaned_project_relpaths.append(rel_in_project)

    for subdir in subdirs_to_prune:
        with contextlib.suppress(OSError):
            subdir.rmdir()

    return {
        "project_root": str(project_root),
        "deleted_files": deleted_files,
        "freed_bytes": freed_bytes,
        "cleaned_relpaths": cleaned_relpaths,
        "cleaned_project_relpaths": cleaned_project_relpaths,
        "failed_files": failed_files,
    }


def normalize_project_workspace_relpath(raw_path: str) -> str:
    """将项目内专有产物路径标准化为 POSIX 相对路径 `<bucket>/[EPxx/]<ascii_filename>`（QIN-761）。

    严拒绝对路径、盘符、UNC、反斜杠、`.`/`..` 穿越、控制字符、保留名与非法阶段桶。
    """
    from pathlib import PureWindowsPath

    raw = str(raw_path or "")
    if (
        not raw
        or len(raw) > 2048
        or "\\" in raw
        or ":" in raw
        or raw.startswith("/")
        or any(ord(ch) < 32 for ch in raw)
        or _is_absolute_projects_root_path(raw)
    ):
        raise CleanroomException(
            403,
            "OUTPUT_PATH_NOT_ALLOWED",
            "项目相对路径不合法，仅允许受管 POSIX 相对路径",
        )
    pieces = raw.split("/")
    if len(pieces) not in (2, 3) or any(
        part in {"", ".", ".."}
        or part.endswith((" ", "."))
        or PureWindowsPath(part).is_reserved()
        for part in pieces
    ):
        raise CleanroomException(
            403,
            "OUTPUT_PATH_NOT_ALLOWED",
            "项目相对路径包含非法段或越界引用",
        )
    bucket = pieces[0]
    if bucket not in _PROJECT_WORKSPACE_BUCKET_SET:
        raise CleanroomException(
            403,
            "OUTPUT_PATH_NOT_ALLOWED",
            "目标不在合法的项目阶段子目录内",
        )
    if len(pieces) == 3:
        sub_dir, filename = pieces[1], pieces[2]
        is_collected_ref = bucket == "02_references" and sub_dir == "collected"
        if not is_collected_ref and (
            bucket not in EPISODE_SCOPED_BUCKETS or not _EPISODE_SUBDIR_RE.fullmatch(sub_dir)
        ):
            raise CleanroomException(
                403,
                "OUTPUT_PATH_NOT_ALLOWED",
                "目标分集子目录不合法",
            )
    else:
        filename = pieces[1]
    if not _SAFE_SEGMENT_RE.fullmatch(filename):
        raise CleanroomException(
            403,
            "OUTPUT_PATH_NOT_ALLOWED",
            "项目产物文件名必须为纯 ASCII 安全名",
        )
    return "/".join(pieces)


def extract_project_workspace_relpath(display_path: str) -> str:
    """从 `projects_root/<project_dir>/<bucket>/...` 或 `<bucket>/...` 提取标准项目内相对路径。"""
    raw = str(display_path or "").replace("\\", "/")
    prefix = f"{PROJECT_MEDIA_PREFIX}/"
    if raw.startswith(prefix):
        pieces = raw.split("/")
        if len(pieces) not in (4, 5) or not pieces[1] or pieces[1] in {".", ".."}:
            raise CleanroomException(
                403,
                "OUTPUT_PATH_NOT_ALLOWED",
                "目标不是已准入的项目工作区产物",
            )
        return normalize_project_workspace_relpath("/".join(pieces[2:]))
    return normalize_project_workspace_relpath(raw)


def resolve_project_workspace_relative_path(
    project_id: str,
    workspace_relpath: str,
    *,
    project_name: str = "",
    must_exist: bool = True,
    workspace_dir: str | None = None,
    workspace_mode: str | None = None,
) -> Path:
    """结合当前 Projects Root / 项目 workspace_dir 动态拼接项目内 POSIX 相对路径并严格防穿越（QIN-761）。"""
    pid = str(project_id or "").strip()
    if not pid:
        raise CleanroomException(400, "INVALID_REQUEST", "project_id 不能为空")
    normalized_rel = normalize_project_workspace_relpath(workspace_relpath)
    bound_dir = workspace_dir
    bound_mode = workspace_mode
    if bound_dir is None and bound_mode is None:
        bound_dir, bound_mode = _lookup_persisted_project_workspace_binding(pid)
    if bound_dir is None and bound_mode is None:
        short_hash = hashlib.sha256(pid.encode("utf-8")).hexdigest()[:10]
        root = get_effective_projects_root()
        try:
            if root.is_dir():
                matches = [
                    entry.name
                    for entry in root.iterdir()
                    if entry.name.endswith(f"__{short_hash}")
                ]
                if len(matches) == 1:
                    bound_dir = matches[0]
                    bound_mode = "default"
        except OSError:
            pass
    project_root = resolve_project_workspace_dir(
        pid,
        project_name or pid,
        bucket=None,
        create=False,
        workspace_dir=bound_dir,
        workspace_mode=bound_mode,
    )
    base = project_root.expanduser().resolve(strict=False)
    _check_no_reparse_in_chain(base, code="OUTPUT_PATH_NOT_ALLOWED")

    rel_parts = normalized_rel.split("/")
    current = base
    exists = True
    for index, part in enumerate(rel_parts):
        current = current / part
        try:
            info = current.lstat()
        except FileNotFoundError:
            exists = False
            continue
        except OSError:
            raise CleanroomException(403, "OUTPUT_PATH_NOT_ALLOWED", "无法安全核实项目产物路径") from None
        if stat.S_ISLNK(info.st_mode) or _is_reparse_point_info(info):
            raise CleanroomException(403, "OUTPUT_PATH_NOT_ALLOWED", "项目产物路径不允许链接或重解析点")
        require_directory = index < len(rel_parts) - 1
        if not (stat.S_ISDIR(info.st_mode) if require_directory else stat.S_ISREG(info.st_mode)):
            raise CleanroomException(403, "OUTPUT_PATH_NOT_ALLOWED", "项目产物路径类型不符合准入要求")
    try:
        resolved = current.resolve(strict=must_exist)
        resolved.relative_to(base)
    except FileNotFoundError:
        raise CleanroomException(404, "FILE_NOT_FOUND", "项目产物不存在") from None
    except (ValueError, OSError, RuntimeError):
        raise CleanroomException(403, "OUTPUT_PATH_NOT_ALLOWED", "目标不在受管项目工作区内") from None
    if must_exist and not exists:
        raise CleanroomException(404, "FILE_NOT_FOUND", "项目产物不存在")
    return resolved


def _assert_manifest_sanitized(node: Any, *, key_path: str = "") -> None:
    """递归校验清单载荷不含敏感凭据键、明文凭据前缀或宿主机绝对路径（QIN-761）。

    PM 裁决：凭据关键词仅针对 JSON 键名及明确凭据前缀（如 sk-/Bearer ），避免误杀
    正常业务文件名（如 secret_garden.png）。
    """
    if isinstance(node, Mapping):
        for raw_key, value in node.items():
            key = str(raw_key)
            key_lower = key.lower()
            child_path = f"{key_path}.{key}" if key_path else key
            if any(token in key_lower for token in _PROJECT_MANIFEST_FORBIDDEN_KEY_TOKENS):
                raise CleanroomException(
                    422,
                    "INVALID_PROJECT_MANIFEST",
                    f"项目清单禁止包含敏感凭据字段：{child_path}",
                )
            _assert_manifest_sanitized(value, key_path=child_path)
        return
    if isinstance(node, list):
        for index, item in enumerate(node):
            _assert_manifest_sanitized(item, key_path=f"{key_path}[{index}]")
        return
    if isinstance(node, str):
        stripped = node.strip()
        lowered = stripped.lower()
        if any(lowered.startswith(prefix) for prefix in _PROJECT_MANIFEST_SECRET_VALUE_PREFIXES):
            raise CleanroomException(
                422,
                "INVALID_PROJECT_MANIFEST",
                f"项目清单禁止包含明文凭据值：{key_path}",
            )
        if _is_absolute_projects_root_path(stripped) or (
            stripped.startswith("/") and len(stripped) > 1
        ):
            raise CleanroomException(
                422,
                "INVALID_PROJECT_MANIFEST",
                f"项目清单禁止包含宿主机绝对路径：{key_path}",
            )


def _validate_manifest_shared_relpath(raw_path: str) -> str:
    """校验清单中公共资产只读引用的相对路径不含越界、绝对路径或控制字符。"""
    raw = str(raw_path or "")
    if (
        len(raw) > 2048
        or "\\" in raw
        or ":" in raw
        or raw.startswith("/")
        or any(ord(ch) < 32 for ch in raw)
        or _is_absolute_projects_root_path(raw)
    ):
        raise CleanroomException(
            422,
            "INVALID_PROJECT_MANIFEST",
            "项目清单中公共资产相对路径不合法",
        )
    parts = raw.split("/")
    if any(part in {"", ".", ".."} for part in parts):
        raise CleanroomException(
            422,
            "INVALID_PROJECT_MANIFEST",
            "项目清单中公共资产相对路径包含越界段",
        )
    return raw


def validate_project_manifest(payload: Mapping[str, Any]) -> dict[str, Any]:
    """校验 `project.manifest.json` 结构、相对路径安全边界与脱敏不变量（fail-closed）。"""
    if not isinstance(payload, Mapping):
        raise CleanroomException(422, "INVALID_PROJECT_MANIFEST", "项目清单必须是 JSON 对象")
    schema_version = payload.get("schema_version")
    if schema_version != PROJECT_MANIFEST_SCHEMA_VERSION:
        raise CleanroomException(
            422,
            "INVALID_PROJECT_MANIFEST",
            f"不支持的项目清单 schema_version：{schema_version}",
        )
    project_id = payload.get("project_id")
    if (
        not isinstance(project_id, str)
        or not project_id
        or project_id != project_id.strip()
        or ".." in project_id
        or not re.fullmatch(r"[A-Za-z0-9][A-Za-z0-9._-]{0,127}", project_id)
    ):
        raise CleanroomException(
            422,
            "INVALID_PROJECT_MANIFEST",
            "项目清单 project_id 仅允许 1-128 位 ASCII 字母、数字及 ._-，且不得包含空白或路径穿越",
        )
    name = payload.get("name")
    if not isinstance(name, str) or not name.strip():
        raise CleanroomException(422, "INVALID_PROJECT_MANIFEST", "项目清单缺少合法 name")
    updated_at = payload.get("updated_at")
    if not isinstance(updated_at, str) or not updated_at.strip():
        raise CleanroomException(422, "INVALID_PROJECT_MANIFEST", "项目清单缺少合法 updated_at")

    buckets = payload.get("buckets")
    if not isinstance(buckets, Mapping) or not buckets:
        raise CleanroomException(422, "INVALID_PROJECT_MANIFEST", "项目清单缺少合法 buckets 映射")
    for bucket_key, bucket_dir in buckets.items():
        if not isinstance(bucket_key, str) or not isinstance(bucket_dir, str):
            raise CleanroomException(422, "INVALID_PROJECT_MANIFEST", "项目清单 buckets 映射类型不合法")
        if bucket_dir not in _PROJECT_WORKSPACE_BUCKET_SET:
            raise CleanroomException(
                422,
                "INVALID_PROJECT_MANIFEST",
                f"项目清单包含非法阶段目录：{bucket_dir}",
            )

    owned_assets = payload.get("owned_assets")
    if not isinstance(owned_assets, list):
        raise CleanroomException(422, "INVALID_PROJECT_MANIFEST", "项目清单 owned_assets 必须是数组")
    for entry in owned_assets:
        if not isinstance(entry, Mapping):
            raise CleanroomException(422, "INVALID_PROJECT_MANIFEST", "项目清单 owned_assets 条目必须是对象")
        aid = entry.get("asset_id")
        if not isinstance(aid, str) or not aid.strip():
            raise CleanroomException(422, "INVALID_PROJECT_MANIFEST", "项目清单专有资产缺少 asset_id")
        if entry.get("path_root_type") != PATH_ROOT_TYPE_PROJECT_WORKSPACE:
            raise CleanroomException(
                422,
                "INVALID_PROJECT_MANIFEST",
                "项目清单专有资产 path_root_type 必须为 project_workspace",
            )
        raw_rel = entry.get("relative_path")
        if not isinstance(raw_rel, str):
            raise CleanroomException(422, "INVALID_PROJECT_MANIFEST", "项目清单专有资产缺少 relative_path")
        try:
            normalized_rel = normalize_project_workspace_relpath(raw_rel)
        except CleanroomException as exc:
            raise CleanroomException(
                422,
                "INVALID_PROJECT_MANIFEST",
                f"项目清单包含非法或越界相对路径：{exc.message}",
            ) from exc
        if normalized_rel != raw_rel:
            raise CleanroomException(
                422,
                "INVALID_PROJECT_MANIFEST",
                "项目清单专有资产相对路径未标准化",
            )
        bucket = entry.get("bucket")
        if bucket is not None and bucket != normalized_rel.split("/")[0]:
            raise CleanroomException(
                422,
                "INVALID_PROJECT_MANIFEST",
                "项目清单专有资产 bucket 与 relative_path 不一致",
            )

    shared_refs = payload.get("shared_references")
    if not isinstance(shared_refs, list):
        raise CleanroomException(
            422,
            "INVALID_PROJECT_MANIFEST",
            "项目清单 shared_references 必须是数组",
        )
    for ref in shared_refs:
        if not isinstance(ref, Mapping):
            raise CleanroomException(
                422,
                "INVALID_PROJECT_MANIFEST",
                "项目清单 shared_references 条目必须是对象",
            )
        aid = ref.get("asset_id")
        if not isinstance(aid, str) or not aid.strip():
            raise CleanroomException(422, "INVALID_PROJECT_MANIFEST", "项目清单公共资产引用缺少 asset_id")
        if ref.get("read_only") is not True:
            raise CleanroomException(
                422,
                "INVALID_PROJECT_MANIFEST",
                "项目清单公共资产引用必须标记 read_only=true",
            )
        rel_ref = ref.get("canonical_relpath")
        if rel_ref is not None and rel_ref != "":
            if not isinstance(rel_ref, str):
                raise CleanroomException(
                    422,
                    "INVALID_PROJECT_MANIFEST",
                    "项目清单公共资产 canonical_relpath 类型不合法",
                )
            _validate_manifest_shared_relpath(rel_ref)

    _assert_manifest_sanitized(payload)
    return dict(payload)


def write_project_manifest_atomic(
    project_workspace_dir: Path,
    payload: Mapping[str, Any],
    *,
    project_id: str,
) -> Path:
    """在同项目命名空间锁内原子写入 `project.manifest.json`（tmp + fsync + os.replace）。"""
    pid = str(project_id or "").strip()
    if not pid:
        raise CleanroomException(400, "INVALID_REQUEST", "project_id 不能为空")
    validated = validate_project_manifest(payload)
    if validated["project_id"] != pid:
        raise CleanroomException(422, "INVALID_PROJECT_MANIFEST", "项目清单 project_id 与目标项目不匹配")

    with namespace_lock(f"project_manifest:{pid}"):
        base = Path(project_workspace_dir).expanduser().resolve(strict=False)
        _check_no_reparse_in_chain(base, code="INVALID_PROJECT_MANIFEST")
        try:
            dir_info = os.lstat(base)
        except OSError as exc:
            raise CleanroomException(
                503,
                "PROJECT_MANIFEST_WRITE_FAILED",
                "项目工作区目录不可访问，无法写入项目清单",
            ) from exc
        if stat.S_ISLNK(dir_info.st_mode) or _is_reparse_point_info(dir_info) or not stat.S_ISDIR(dir_info.st_mode):
            raise CleanroomException(
                422,
                "INVALID_PROJECT_MANIFEST",
                "项目工作区目录不合法，拒绝写入项目清单",
            )

        manifest_path = base / PROJECT_MANIFEST_FILENAME
        try:
            existing_info = os.lstat(manifest_path)
        except FileNotFoundError:
            existing_info = None
        except OSError as exc:
            raise CleanroomException(
                503,
                "PROJECT_MANIFEST_WRITE_FAILED",
                "无法核实项目清单状态",
            ) from exc
        if existing_info is not None and (
            stat.S_ISLNK(existing_info.st_mode)
            or _is_reparse_point_info(existing_info)
            or not stat.S_ISREG(existing_info.st_mode)
        ):
            raise CleanroomException(
                422,
                "INVALID_PROJECT_MANIFEST",
                "项目清单目标为符号链接或非普通文件，拒绝覆盖",
            )

        encoded = (json.dumps(validated, ensure_ascii=False, indent=2) + "\n").encode("utf-8")
        try:
            write_file_atomic(manifest_path, encoded)
        except CleanroomException:
            raise
        except Exception as exc:
            raise CleanroomException(
                503,
                "PROJECT_MANIFEST_WRITE_FAILED",
                f"原子写入 {PROJECT_MANIFEST_FILENAME} 失败",
            ) from exc
        return manifest_path


def read_project_manifest(project_workspace_dir: Path) -> dict[str, Any]:
    """从项目工作区根目录冷读并强校验 `project.manifest.json`（损坏/越界/软链一律 fail-closed）。"""
    base = Path(project_workspace_dir).expanduser().resolve(strict=False)
    _check_no_reparse_in_chain(base, code="INVALID_PROJECT_MANIFEST")
    manifest_path = base / PROJECT_MANIFEST_FILENAME
    try:
        info = os.lstat(manifest_path)
    except FileNotFoundError:
        raise CleanroomException(
            404,
            "PROJECT_MANIFEST_NOT_FOUND",
            f"项目目录缺少 {PROJECT_MANIFEST_FILENAME}",
        ) from None
    except OSError as exc:
        raise CleanroomException(
            422,
            "INVALID_PROJECT_MANIFEST",
            "无法读取项目清单文件",
        ) from exc
    if (
        stat.S_ISLNK(info.st_mode)
        or _is_reparse_point_info(info)
        or not stat.S_ISREG(info.st_mode)
    ):
        raise CleanroomException(
            422,
            "INVALID_PROJECT_MANIFEST",
            "项目清单不允许符号链接、重解析点或非普通文件",
        )
    try:
        resolved_base = base.resolve(strict=True)
        resolved_manifest = manifest_path.resolve(strict=True)
        resolved_manifest.relative_to(resolved_base)
    except (ValueError, OSError, RuntimeError) as exc:
        raise CleanroomException(
            422,
            "INVALID_PROJECT_MANIFEST",
            "项目清单路径越出项目目录边界",
        ) from exc
    try:
        raw_text = resolved_manifest.read_text(encoding="utf-8")
        parsed = json.loads(raw_text)
    except (OSError, UnicodeDecodeError, ValueError) as exc:
        raise CleanroomException(
            422,
            "INVALID_PROJECT_MANIFEST",
            f"{PROJECT_MANIFEST_FILENAME} 已损坏或不是有效 UTF-8 JSON",
        ) from exc
    return validate_project_manifest(parsed)


def update_project_manifest_metadata(
    project_workspace_dir: Path,
    *,
    project_id: str,
    name: str,
    updated_at: str | None = None,
) -> Path | None:
    """在同项目命名空间锁内仅更新已有 `project.manifest.json` 元数据，保留既有资产条目（避免领域循环导入）。

    对于尚无清单文件的老项目，安全跳过并返回 `None`（保持缺清单读取 fail-closed 404，不伪造空清单）。
    """
    pid = str(project_id or "").strip()
    if not pid:
        raise CleanroomException(400, "INVALID_REQUEST", "project_id 不能为空")
    with namespace_lock(f"project_manifest:{pid}"):
        try:
            current = read_project_manifest(project_workspace_dir)
        except CleanroomException as exc:
            if exc.code == "PROJECT_MANIFEST_NOT_FOUND":
                return None
            raise
        current["name"] = name
        current["updated_at"] = updated_at or now_iso()
        return write_project_manifest_atomic(
            project_workspace_dir,
            current,
            project_id=pid,
        )


def project_archives_root() -> Path:
    """返回受管项目归档包根目录 `<data_root>/archives/`（QIN-762）。"""
    root = data_root().expanduser().resolve(strict=False)
    archives_dir = root / "archives"
    _check_no_reparse_in_chain(archives_dir, code="OUTPUT_PATH_NOT_ALLOWED")
    archives_dir.mkdir(parents=True, exist_ok=True)
    return archives_dir.resolve(strict=True)


def resolve_project_archive_destination(destination_dir: str | None = None) -> Path:
    """校验并返回项目归档输出目录，严禁写入受管 `archives/` 之外的任意宿主机路径（QIN-762）。"""
    base = project_archives_root()
    if destination_dir is None or not str(destination_dir).strip():
        return base
    raw = str(destination_dir).strip()
    if "\x00" in raw or any(ord(ch) < 32 for ch in raw):
        raise CleanroomException(403, "OUTPUT_PATH_NOT_ALLOWED", "归档输出目录包含非法控制字符")
    raw_posix = raw.replace("\\", "/")
    candidate_path = Path(raw)
    if _is_absolute_projects_root_path(raw) or candidate_path.is_absolute():
        resolved = candidate_path.expanduser().resolve(strict=False)
        _check_no_reparse_in_chain(resolved, code="OUTPUT_PATH_NOT_ALLOWED")
        try:
            resolved.relative_to(base)
        except ValueError as exc:
            raise CleanroomException(
                403,
                "OUTPUT_PATH_NOT_ALLOWED",
                "归档输出目录必须位于受管 archives/ 目录范围内",
            ) from exc
        resolved.mkdir(parents=True, exist_ok=True)
        return resolved.resolve(strict=True)

    parts = [p for p in raw_posix.split("/") if p != ""]
    if not parts or any(p in {".", ".."} for p in parts):
        raise CleanroomException(403, "OUTPUT_PATH_NOT_ALLOWED", "归档输出目录包含非法越界路径")
    for part in parts:
        _validate_safe_segment(
            part,
            code="OUTPUT_PATH_NOT_ALLOWED",
            message="归档输出目录包含非法路径段",
        )
    target = base.joinpath(*parts)
    _check_no_reparse_in_chain(target, code="OUTPUT_PATH_NOT_ALLOWED")
    target.mkdir(parents=True, exist_ok=True)
    resolved_target = target.resolve(strict=True)
    try:
        resolved_target.relative_to(base)
    except ValueError as exc:
        raise CleanroomException(
            403,
            "OUTPUT_PATH_NOT_ALLOWED",
            "归档输出目录越出受管 archives/ 边界",
        ) from exc
    return resolved_target


def _archive_member_relpath(raw_rel: str) -> str:
    """校验归档 ZIP 成员路径为安全的 POSIX 相对路径，防 Zip Slip（QIN-762）。"""
    from pathlib import PureWindowsPath

    rel = str(raw_rel or "")
    if (
        not rel
        or len(rel) > 1024
        or "\\" in rel
        or ":" in rel
        or rel.startswith("/")
        or any(ord(ch) < 32 for ch in rel)
    ):
        raise CleanroomException(403, "OUTPUT_PATH_NOT_ALLOWED", "归档成员路径不合法")
    parts = rel.split("/")
    if any(
        part in {"", ".", ".."}
        or part.endswith((" ", "."))
        or PureWindowsPath(part).is_reserved()
        for part in parts
    ):
        raise CleanroomException(403, "OUTPUT_PATH_NOT_ALLOWED", "归档成员路径包含越界或保留段")
    return "/".join(parts)


def _assert_not_symlink_or_reparse(
    path: Path,
    *,
    code: str,
    message: str,
) -> os.stat_result:
    """通过 `lstat` 拒绝符号链接与 Windows 重解析点（QIN-762）。"""
    try:
        info = os.lstat(path)
    except OSError as exc:
        raise CleanroomException(404, "ASSET_FILE_MISSING", message) from exc
    if stat.S_ISLNK(info.st_mode) or _is_reparse_point_info(info):
        raise CleanroomException(403, code, message)
    return info


def _assert_no_self_ref_or_overlap(
    source_dir: Path,
    target_dir: Path | None = None,
    *,
    existing_workspace_dirs: Iterable[Path] = (),
) -> None:
    """拒绝从受管数据根、受管项目根、既有项目工作区或与目标目录重叠的位置导入（QIN-762 PM 补强）。"""
    resolved_source = Path(source_dir).expanduser().resolve(strict=False)
    managed_root = data_root().expanduser().resolve(strict=False)
    if _paths_overlap_or_nest(resolved_source, managed_root):
        raise CleanroomException(
            403,
            "INVALID_IMPORT_SOURCE",
            "禁止从受管数据根目录及其内部目录（含 projects/archives/data 等）导入项目",
        )
    effective_projects_root: Path | None = None
    with contextlib.suppress(CleanroomException):
        effective_projects_root = get_effective_projects_root().expanduser().resolve(strict=False)
    if effective_projects_root is not None and _paths_overlap_or_nest(
        resolved_source, effective_projects_root
    ):
        raise CleanroomException(
            403,
            "INVALID_IMPORT_SOURCE",
            "禁止从受管项目根目录及其下活跃项目工作区直接导入",
        )
    for ws_dir in existing_workspace_dirs:
        resolved_existing = Path(ws_dir).expanduser().resolve(strict=False)
        if _paths_overlap_or_nest(resolved_source, resolved_existing):
            raise CleanroomException(
                403,
                "INVALID_IMPORT_SOURCE",
                "导入源目录不能与既有项目工作区重叠或互为父子目录",
            )
    if target_dir is not None:
        resolved_target = Path(target_dir).expanduser().resolve(strict=False)
        if _paths_overlap_or_nest(resolved_source, resolved_target):
            raise CleanroomException(
                403,
                "INVALID_IMPORT_SOURCE",
                "导入源目录不能与目标项目工作区重叠或互为父子目录",
            )


def archive_project_workspace_to_zip(
    project_workspace_dir: Path,
    *,
    project_id: str,
    manifest_payload: Mapping[str, Any],
    archive_filename: str,
    destination_dir: str | None = None,
    collected_files: Iterable[tuple[str, Path]] = (),
) -> dict[str, Any]:
    """安全打包项目工作区与可选只读收集副本为 `.zip` 归档包（临时 `.part` 原子落位，QIN-762）。"""
    pid = str(project_id or "").strip()
    if not pid:
        raise CleanroomException(400, "INVALID_REQUEST", "project_id 不能为空")
    safe_name = _validate_safe_segment(
        str(archive_filename or "").strip(),
        code="INVALID_REQUEST",
        message="归档文件名不合法",
    )
    if not safe_name.lower().endswith(".zip"):
        raise CleanroomException(400, "INVALID_REQUEST", "归档文件名必须以 .zip 结尾")

    validated_manifest = validate_project_manifest(manifest_payload)
    if validated_manifest["project_id"] != pid:
        raise CleanroomException(422, "INVALID_PROJECT_MANIFEST", "项目清单 project_id 与目标项目不匹配")

    with namespace_lock(f"project_archive:{pid}"):
        ws_base = Path(project_workspace_dir).expanduser().resolve(strict=False)
        _check_no_reparse_in_chain(ws_base, code="OUTPUT_PATH_NOT_ALLOWED")
        ws_info = _assert_not_symlink_or_reparse(
            ws_base,
            code="OUTPUT_PATH_NOT_ALLOWED",
            message="项目工作区目录不允许符号链接或重解析点",
        )
        if not stat.S_ISDIR(ws_info.st_mode):
            raise CleanroomException(404, "PROJECT_WORKSPACE_UNAVAILABLE", "项目工作区目录不存在")
        ws_resolved = ws_base.resolve(strict=True)

        dest_dir = resolve_project_archive_destination(destination_dir)
        final_path = dest_dir / safe_name
        tmp_path = dest_dir / f".{safe_name}.{os.getpid()}.{threading.get_ident()}.part"

        written_members: set[str] = set()
        file_count = 0
        collected_count = 0
        try:
            with zipfile.ZipFile(tmp_path, mode="w", compression=zipfile.ZIP_DEFLATED) as zf:
                manifest_bytes = json.dumps(
                    validated_manifest, ensure_ascii=False, indent=2
                ).encode("utf-8")
                zf.writestr(PROJECT_MANIFEST_FILENAME, manifest_bytes)
                written_members.add(PROJECT_MANIFEST_FILENAME)
                file_count += 1

                for bucket in PROJECT_WORKSPACE_BUCKETS:
                    bucket_dir = ws_resolved / bucket
                    if not bucket_dir.exists() and not os.path.lexists(bucket_dir):
                        continue
                    b_info = _assert_not_symlink_or_reparse(
                        bucket_dir,
                        code="OUTPUT_PATH_NOT_ALLOWED",
                        message=f"项目阶段目录 {bucket} 不允许符号链接或重解析点",
                    )
                    if not stat.S_ISDIR(b_info.st_mode):
                        continue
                    for current_root, dir_names, file_names in os.walk(bucket_dir, followlinks=False):
                        cur_path = Path(current_root)
                        dir_names.sort()
                        file_names.sort()
                        for dname in dir_names:
                            dpath = cur_path / dname
                            _assert_not_symlink_or_reparse(
                                dpath,
                                code="OUTPUT_PATH_NOT_ALLOWED",
                                message="项目工作区子目录包含符号链接或重解析点，已中止打包",
                            )
                        for fname in file_names:
                            fpath = cur_path / fname
                            f_info = _assert_not_symlink_or_reparse(
                                fpath,
                                code="OUTPUT_PATH_NOT_ALLOWED",
                                message="项目工作区文件包含符号链接或重解析点，已中止打包",
                            )
                            if not stat.S_ISREG(f_info.st_mode):
                                continue
                            resolved_file = fpath.resolve(strict=True)
                            try:
                                rel_posix = resolved_file.relative_to(ws_resolved).as_posix()
                            except ValueError as exc:
                                raise CleanroomException(
                                    403,
                                    "OUTPUT_PATH_NOT_ALLOWED",
                                    "项目文件越出工作区边界，已中止打包",
                                ) from exc
                            arc_name = _archive_member_relpath(rel_posix)
                            if arc_name in written_members:
                                continue
                            with open(resolved_file, "rb") as src_fh:
                                zf.writestr(arc_name, src_fh.read())
                            written_members.add(arc_name)
                            file_count += 1

                for raw_arc_rel, src_file in collected_files:
                    arc_name = _archive_member_relpath(raw_arc_rel)
                    if not arc_name.startswith("02_references/collected/"):
                        raise CleanroomException(
                            403,
                            "OUTPUT_PATH_NOT_ALLOWED",
                            "外部收集引用必须写入 02_references/collected/ 子目录",
                        )
                    src_path = Path(src_file)
                    s_info = _assert_not_symlink_or_reparse(
                        src_path,
                        code="OUTPUT_PATH_NOT_ALLOWED",
                        message="外部引用源文件不允许符号链接或重解析点",
                    )
                    if not stat.S_ISREG(s_info.st_mode):
                        raise CleanroomException(
                            404,
                            "EXTERNAL_REFERENCE_MISSING",
                            "外部引用源文件不存在或不是普通文件",
                        )
                    if arc_name in written_members:
                        continue
                    with open(src_path, "rb") as ref_fh:
                        zf.writestr(arc_name, ref_fh.read())
                    written_members.add(arc_name)
                    file_count += 1
                    collected_count += 1

            with open(tmp_path, "r+b") as sync_fh:
                sync_fh.flush()
                os.fsync(sync_fh.fileno())
            os.replace(tmp_path, final_path)
        except CleanroomException:
            with contextlib.suppress(OSError):
                if tmp_path.exists():
                    tmp_path.unlink()
            raise
        except OSError as exc:
            with contextlib.suppress(OSError):
                if tmp_path.exists():
                    tmp_path.unlink()
            raise CleanroomException(
                503,
                "PROJECT_ARCHIVE_FAILED",
                "打包项目归档失败，已清理临时文件",
            ) from exc

        rel_to_data = final_path.relative_to(data_root().expanduser().resolve(strict=False)).as_posix()
        return {
            "archive_filename": final_path.name,
            "archive_relpath": rel_to_data,
            "size_bytes": int(final_path.stat().st_size),
            "sha256": _sha256(final_path),
            "file_count": file_count,
            "collected_count": collected_count,
        }


def validate_import_workspace_dir(
    source_dir: str | Path,
) -> tuple[Path, dict[str, Any], list[tuple[str, Path]]]:
    """强校验离线项目导入目录（防软链/重解析点、`../` 越界、自引用重叠及损坏清单，QIN-762）。"""
    raw = str(source_dir or "").strip()
    if not raw or "\x00" in raw or any(ord(ch) < 32 for ch in raw):
        raise CleanroomException(400, "INVALID_REQUEST", "导入目录路径不能为空或包含非法字符")
    candidate = Path(raw).expanduser()
    _check_no_reparse_in_chain(candidate, code="INVALID_PROJECT_MANIFEST")
    try:
        info = os.lstat(candidate)
    except FileNotFoundError as exc:
        raise CleanroomException(404, "IMPORT_SOURCE_NOT_FOUND", "导入项目目录不存在") from exc
    except OSError as exc:
        raise CleanroomException(422, "INVALID_IMPORT_SOURCE", "导入项目目录不可访问") from exc
    if stat.S_ISLNK(info.st_mode) or _is_reparse_point_info(info) or not stat.S_ISDIR(info.st_mode):
        raise CleanroomException(
            403,
            "INVALID_IMPORT_SOURCE",
            "导入项目目录不允许符号链接、重解析点或非目录",
        )
    resolved = candidate.resolve(strict=True)
    _assert_no_self_ref_or_overlap(resolved)

    manifest = read_project_manifest(resolved)
    files_by_rel: dict[str, Path] = {}

    for entry in manifest.get("owned_assets") or []:
        rel = normalize_project_workspace_relpath(str(entry.get("relative_path") or ""))
        target = resolved.joinpath(*rel.split("/"))
        _check_no_reparse_in_chain(target, code="INVALID_PROJECT_MANIFEST")
        t_info = _assert_not_symlink_or_reparse(
            target,
            code="INVALID_PROJECT_MANIFEST",
            message=f"导入目录中的资产文件缺失或包含符号链接：{rel}",
        )
        if not stat.S_ISREG(t_info.st_mode):
            raise CleanroomException(422, "INVALID_PROJECT_MANIFEST", f"导入资产不是普通文件：{rel}")
        resolved_target = target.resolve(strict=True)
        try:
            resolved_target.relative_to(resolved)
        except ValueError as exc:
            raise CleanroomException(
                422,
                "INVALID_PROJECT_MANIFEST",
                f"导入资产越出源目录边界：{rel}",
            ) from exc
        files_by_rel[rel] = resolved_target

    for bucket in PROJECT_WORKSPACE_BUCKETS:
        bucket_dir = resolved / bucket
        if not os.path.lexists(bucket_dir):
            continue
        b_info = _assert_not_symlink_or_reparse(
            bucket_dir,
            code="INVALID_PROJECT_MANIFEST",
            message=f"导入阶段目录 {bucket} 不允许符号链接或重解析点",
        )
        if not stat.S_ISDIR(b_info.st_mode):
            continue
        for current_root, dir_names, file_names in os.walk(bucket_dir, followlinks=False):
            cur_path = Path(current_root)
            dir_names.sort()
            file_names.sort()
            for dname in dir_names:
                _assert_not_symlink_or_reparse(
                    cur_path / dname,
                    code="INVALID_PROJECT_MANIFEST",
                    message="导入目录包含符号链接子目录，已拒绝导入",
                )
            for fname in file_names:
                fpath = cur_path / fname
                f_info = _assert_not_symlink_or_reparse(
                    fpath,
                    code="INVALID_PROJECT_MANIFEST",
                    message="导入目录包含符号链接文件，已拒绝导入",
                )
                if not stat.S_ISREG(f_info.st_mode):
                    continue
                resolved_file = fpath.resolve(strict=True)
                try:
                    rel_posix = resolved_file.relative_to(resolved).as_posix()
                except ValueError as exc:
                    raise CleanroomException(
                        422,
                        "INVALID_PROJECT_MANIFEST",
                        "导入目录包含越界文件，已拒绝导入",
                    ) from exc
                safe_rel = _archive_member_relpath(rel_posix)
                if safe_rel not in files_by_rel:
                    files_by_rel[safe_rel] = resolved_file

    ordered_files = sorted(files_by_rel.items(), key=lambda pair: pair[0])
    return resolved, manifest, ordered_files


def _output_parts(raw_path: str) -> list[str]:
    from pathlib import PureWindowsPath
    raw = str(raw_path or "")
    pieces = raw.replace("\\", "/").split("/")
    if (not raw or len(raw) > 2048 or ":" in raw or any(ord(ch) < 32 for ch in raw)
            or not pieces or pieces[0] not in OUTPUT_NAMESPACES
            or any(part in {"", ".", ".."} or part.endswith((" ", "."))
                   or PureWindowsPath(part).is_reserved() for part in pieces)):
        raise CleanroomException(403, "OUTPUT_PATH_NOT_ALLOWED", "目标不是已准入的存储产物")
    return pieces


def _checked_output_path(raw_path: str, *, must_exist: bool, directory: bool = False) -> Path:
    """同时检查原始组件与解析结果，不把链接目标重新解释为白名单目录。"""
    import stat
    parts = _output_parts(raw_path)
    if not directory and len(parts) < 2:
        raise CleanroomException(403, "OUTPUT_PATH_NOT_ALLOWED", "目标不是普通产物文件")
    base = data_root().resolve()
    current = base
    exists = True
    for index, part in enumerate(parts):
        current = current / part
        try:
            info = current.lstat()
        except FileNotFoundError:
            exists = False
            continue
        except OSError:
            raise CleanroomException(403, "OUTPUT_PATH_NOT_ALLOWED", "无法安全核实产物路径") from None
        if stat.S_ISLNK(info.st_mode) or getattr(info, "st_file_attributes", 0) & 0x400:
            raise CleanroomException(403, "OUTPUT_PATH_NOT_ALLOWED", "产物路径不允许链接或重解析点")
        require_directory = index < len(parts) - 1 or directory
        if not (stat.S_ISDIR(info.st_mode) if require_directory else stat.S_ISREG(info.st_mode)):
            raise CleanroomException(403, "OUTPUT_PATH_NOT_ALLOWED", "产物路径类型不符合准入要求")
    try:
        resolved = current.resolve()
        resolved.relative_to(base / parts[0])
    except (ValueError, OSError, RuntimeError):
        raise CleanroomException(403, "OUTPUT_PATH_NOT_ALLOWED", "目标不在原始准入产物目录内") from None
    if must_exist and not exists:
        raise CleanroomException(404, "FILE_NOT_FOUND", "产物不存在")
    return resolved


def resolve_output_path(raw_path: str, *, must_exist: bool = True) -> Path:
    """通用产物只接收受管相对路径（旧 data_root 产物或新 projects_root 项目分桶产物），内部状态不得被访问。"""
    normalized = str(raw_path or "").replace("\\", "/")
    if normalized.startswith(f"{PROJECT_MEDIA_PREFIX}/"):
        return resolve_project_media_path(raw_path, must_exist=must_exist)
    return _checked_output_path(raw_path, must_exist=must_exist)


def resolve_output_directory(raw_path: str, *, must_exist: bool = True) -> Path:
    """产物生成和定向缓存操作使用同一组件/重解析点边界。"""
    return _checked_output_path(raw_path, must_exist=must_exist, directory=True)


def iter_output_paths(namespace: str | None = None) -> Iterator[tuple[str, Path]]:
    """先检查目录组件再遍历，绝不先递归进入Junction后才过滤结果。"""
    roots = [namespace] if namespace in OUTPUT_NAMESPACES else sorted(OUTPUT_NAMESPACES)
    if namespace is not None and namespace not in OUTPUT_NAMESPACES:
        return
    pending = list(roots)
    while pending:
        relative = pending.pop()
        try:
            directory = _checked_output_path(relative, must_exist=True, directory=True)
            with os.scandir(directory) as entries:
                children = sorted(entries, key=lambda entry: entry.name)
            for entry in children:
                child = relative + "/" + entry.name
                try:
                    # is_dir只用来选择校验分支；任何链接/重解析点都由共同准入函数拒绝。
                    if entry.is_dir(follow_symlinks=False):
                        _checked_output_path(child, must_exist=True, directory=True)
                        pending.append(child)
                    else:
                        yield child, resolve_output_path(child)
                except (CleanroomException, OSError):
                    continue
        except (CleanroomException, OSError):
            continue


def namespace_lock(namespace: str) -> threading.RLock:
    """返回指定存储命名空间的进程内重入锁。"""
    with _LOCK:
        lock = _NAMESPACE_LOCKS.get(namespace)
        if lock is None:
            lock = threading.RLock()
            _NAMESPACE_LOCKS[namespace] = lock
        return lock


def file_for(namespace: str) -> Path:
    """返回指定命名空间快照落盘的绝对 JSON 路径。"""
    safe = "".join(ch for ch in namespace if ch.isalnum() or ch in "-_.")
    if not safe:
        raise CleanroomException(400, "INVALID_NAMESPACE", "存储命名空间不合法")
    return data_root() / (safe + ".json")


_file_for = file_for


def load(namespace: str, default: Any = None) -> Any:
    """读取命名空间快照；文件不存在或损坏时返回默认值，不抛出。"""
    path = _file_for(namespace)
    with namespace_lock(namespace):
        if not path.exists():
            return default
        try:
            with open(path, encoding="utf-8") as handle:
                return json.load(handle)
        except (OSError, json.JSONDecodeError):
            return default


def load_with_status(namespace: str, default: Any = None) -> tuple[Any, bool]:
    """只读辅助：返回 ``(数据, 是否成功)``，供只读快照区分「空态」与「读失败」。

    ``load`` 在文件不存在或文件损坏时都返回同一个 ``default``，调用方无法区分；
    若把损坏时的空默认按稳定文件签名钉进缓存，注册表修复前会一直返回空库
    （QIN-604 风险项「读失败不缓存」）。本函数只委托 ``load`` 一次，额外用
    「读之前文件是否存在」判定：

    - 文件不存在 → ``(default, True)``：合法空态；
    - 文件存在且解析出非 ``None`` → ``(数据, True)``；
    - 文件存在但返回 ``None``（解析失败 / 内容就是 null）→ ``(default, False)``。

    ``load`` / ``save`` 的语义与签名均不变；``save`` 仍是唯一落盘入口，
    ``load`` 仍是唯一读盘点，便于 AC1 用 monkeypatch 精确统计解析次数。
    """
    path = _file_for(namespace)
    existed = path.exists()
    with namespace_lock(namespace):
        value = load(namespace, None)
    if value is None:
        return default, not existed
    return value, True


def save(namespace: str, payload: Any) -> None:
    """原子写入命名空间快照：先写临时文件再替换，避免半截文件。

    QIN-627 L2：写窗口关闭（迁移/只读）时抛 ``WriteWindowClosed``，由路由层映射 503。
    """
    guard_write()
    path = _file_for(namespace)
    with namespace_lock(namespace):
        path.parent.mkdir(parents=True, exist_ok=True)
        tmp = path.with_name(path.name + ".tmp")
        try:
            with open(tmp, "w", encoding="utf-8", newline="\n") as handle:
                json.dump(payload, handle, ensure_ascii=False, indent=1, sort_keys=True)
                handle.flush()
                os.fsync(handle.fileno())
            os.replace(tmp, path)
        except Exception:
            with contextlib.suppress(OSError):
                tmp.unlink(missing_ok=True)
            raise


def save_ephemeral(namespace: str, payload: Any) -> None:
    """原子写入可重建的进度快照：保留 tmp+os.replace，省略高频 os.fsync。

    仅用于扫描/富化过程进度上报；入队、批提交、终态与收据仍必须走 ``save()``。
    """
    guard_write()
    path = _file_for(namespace)
    with namespace_lock(namespace):
        path.parent.mkdir(parents=True, exist_ok=True)
        tmp = path.with_name(path.name + ".tmp")
        with open(tmp, "w", encoding="utf-8", newline="\n") as handle:
            json.dump(payload, handle, ensure_ascii=False, separators=(",", ":"))
            handle.flush()
        os.replace(tmp, path)


class JsonState:
    """命名空间内的 JSON 状态容器：读改写全程持锁，写入原子落盘。"""

    def __init__(self, namespace: str, default_factory: Callable[[], Any]) -> None:
        self._namespace = namespace
        self._default_factory = default_factory

    @property
    def namespace(self) -> str:
        return self._namespace

    def read(self) -> Any:
        value = load(self._namespace, None)
        if value is None:
            return self._default_factory()
        return value

    def write(self, payload: Any) -> None:
        save(self._namespace, payload)

    def mutate(self, mutator: Callable[[Any], Any]) -> Any:
        """在命名空间锁内完成读-改-写，返回 mutator 结果。"""
        with namespace_lock(self._namespace):
            state = self.read()
            result = mutator(state)
            self.write(state)
            return result


def now_iso() -> str:
    """统一 ISO 8601 UTC 时间戳（秒精度），供审计与排序使用。"""
    return time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime())


def _backup_fail(code: str, message: str) -> None:
    raise RuntimeBackupError(code, message)


def _lexists(path: Path) -> bool:
    try:
        path.lstat()
    except FileNotFoundError:
        return False
    except (OSError, RuntimeError):
        _backup_fail("BACKUP_PATH_UNSAFE", "运行时备份路径无法安全核验")
    return True


def _reject_links(path: Path) -> None:
    """拒绝备份边界上的符号链接和 Windows 重解析点。"""
    current = Path(path.anchor) if path.anchor else Path()
    parts = path.parts[1:] if path.anchor else path.parts
    for part in parts:
        if not part:
            continue
        current = current / part
        try:
            info = current.lstat()
        except FileNotFoundError:
            continue
        except (OSError, RuntimeError):
            _backup_fail("BACKUP_PATH_UNSAFE", "运行时备份路径无法安全核验")
        if _is_reparse_point_info(info):
            _backup_fail("BACKUP_PATH_LINK", "运行时备份不允许符号链接或重解析点")


def _canonical_backup_path(raw: object) -> Path:
    if not isinstance(raw, (str, os.PathLike)):
        _backup_fail("BACKUP_PATH_INVALID", "运行时备份路径必须是绝对路径")
    candidate = Path(os.fspath(raw))
    if not candidate.is_absolute():
        _backup_fail("BACKUP_PATH_INVALID", "运行时备份路径必须是绝对路径")
    _reject_links(candidate)
    try:
        resolved = candidate.resolve(strict=False)
    except (OSError, RuntimeError, ValueError):
        _backup_fail("BACKUP_PATH_INVALID", "运行时备份路径无法安全解析")
    _reject_links(resolved)
    return resolved


def _is_inside(path: Path, parent: Path) -> bool:
    try:
        path.relative_to(parent)
        return True
    except ValueError:
        return False


def _ensure_test_runtime(paths: RuntimePaths) -> None:
    if not isinstance(paths, RuntimePaths) or paths.mode != MODE_TEST:
        _backup_fail("BACKUP_TEST_ONLY", "备份与回滚只允许在隔离测试态执行")


def _runtime_sources(paths: RuntimePaths) -> tuple[tuple[str, Path, bool], ...]:
    sources = (
        ("data", _canonical_backup_path(paths.data_root), True),
        ("auth", _canonical_backup_path(paths.auth_db), False),
        ("video", _canonical_backup_path(paths.video_root), True),
    )
    for index, (_left_name, left, _left_directory) in enumerate(sources):
        for _right_name, right, _right_directory in sources[index + 1:]:
            if _is_inside(left, right) or _is_inside(right, left):
                _backup_fail("BACKUP_PATH_OVERLAP", "运行时来源目录不得相互重叠")
    return sources


def _ensure_source_shape(name: str, source: Path, directory: bool) -> None:
    if not _lexists(source):
        return
    info = source.lstat()
    if stat.S_ISLNK(info.st_mode) or getattr(info, "st_file_attributes", 0) & 0x0400:
        _backup_fail("BACKUP_SOURCE_LINK", "运行时来源不允许符号链接或重解析点")
    if directory and not stat.S_ISDIR(info.st_mode):
        _backup_fail("BACKUP_SOURCE_SHAPE", "运行时目录来源类型不正确")
    if not directory and not stat.S_ISREG(info.st_mode):
        _backup_fail("BACKUP_SOURCE_SHAPE", "运行时账户库来源类型不正确")


def _source_files(name: str, source: Path, directory: bool) -> list[tuple[str, Path]]:
    """返回来源文件和备份内相对路径，并在遍历时拒绝链接。"""
    _ensure_source_shape(name, source, directory)
    if not _lexists(source):
        return []
    if not directory:
        return [(f"{name}/{source.name}", source)]
    files: list[tuple[str, Path]] = []
    pending = [source]
    while pending:
        current = pending.pop()
        try:
            children = sorted(current.iterdir(), key=lambda item: item.name)
        except (OSError, RuntimeError):
            _backup_fail("BACKUP_SOURCE_UNREADABLE", "运行时来源无法读取")
        for child in children:
            try:
                info = child.lstat()
            except (OSError, RuntimeError):
                _backup_fail("BACKUP_SOURCE_UNREADABLE", "运行时来源无法读取")
            if stat.S_ISLNK(info.st_mode) or getattr(info, "st_file_attributes", 0) & 0x0400:
                _backup_fail("BACKUP_SOURCE_LINK", "运行时来源不允许符号链接或重解析点")
            if stat.S_ISDIR(info.st_mode):
                pending.append(child)
            elif stat.S_ISREG(info.st_mode):
                try:
                    relative = child.relative_to(source).as_posix()
                except ValueError:
                    _backup_fail("BACKUP_SOURCE_SHAPE", "运行时来源路径不在准入根内")
                files.append((f"{name}/{relative}", child))
            else:
                _backup_fail("BACKUP_SOURCE_SHAPE", "运行时来源包含不支持的文件类型")
    return sorted(files)


def _sha256(path: Path) -> str:
    digest = hashlib.sha256()
    try:
        with path.open("rb") as handle:
            for chunk in iter(lambda: handle.read(1024 * 1024), b""):
                digest.update(chunk)
    except (OSError, RuntimeError):
        _backup_fail("BACKUP_SOURCE_UNREADABLE", "运行时来源无法读取")
    return digest.hexdigest()


def _backup_destination(paths: RuntimePaths, destination: object | None) -> Path:
    target = _canonical_backup_path(destination if destination is not None else paths.backup_root)
    for _name, source, _directory in _runtime_sources(paths):
        if _is_inside(target, source) or _is_inside(source, target):
            _backup_fail("BACKUP_PATH_OVERLAP", "备份目录不得与运行时来源重叠")
    try:
        target.mkdir(parents=True, exist_ok=True)
    except OSError:
        _backup_fail("BACKUP_PATH_UNAVAILABLE", "备份目录不可用")
    if not target.is_dir():
        _backup_fail("BACKUP_PATH_SHAPE", "备份目录必须是目录")
    return target


def _remove_path(path: Path) -> None:
    if not _lexists(path):
        return
    info = path.lstat()
    if stat.S_ISLNK(info.st_mode) or getattr(info, "st_file_attributes", 0) & 0x0400:
        _backup_fail("BACKUP_PATH_LINK", "运行时备份不允许符号链接或重解析点")
    try:
        if stat.S_ISDIR(info.st_mode):
            shutil.rmtree(path)
        else:
            path.unlink()
    except OSError:
        _backup_fail("BACKUP_PATH_UNAVAILABLE", "运行时备份路径无法清理")


def _atomic_json(path: Path, payload: Mapping[str, Any]) -> None:
    temporary = path.with_name(path.name + ".tmp")
    try:
        with temporary.open("w", encoding="utf-8", newline="\n") as handle:
            json.dump(dict(payload), handle, ensure_ascii=False, indent=2, sort_keys=True)
            handle.flush()
            os.fsync(handle.fileno())
        os.replace(temporary, path)
    except OSError:
        _remove_path(temporary)
        _backup_fail("BACKUP_WRITE_FAILED", "运行时备份清单写入失败")


def create_runtime_backup(
    paths: RuntimePaths,
    destination: object | None = None,
    *,
    source_state_version: int | str | None = None,
    target_state_version: int | str | None = None,
    metadata: Mapping[str, Any] | None = None,
) -> dict[str, Any]:
    """在隔离测试态复制 data/auth/video 并生成带哈希清单的备份。"""
    _ensure_test_runtime(paths)
    target = _backup_destination(paths, destination)
    started = time.perf_counter()
    created_at = now_iso()
    seed = f"{created_at}:{time.time_ns()}:{paths.data_root}:{paths.auth_db}:{paths.video_root}".encode()
    backup_id = "backup_" + hashlib.sha256(seed).hexdigest()[:20]
    final = target / backup_id
    staging = target / f".{backup_id}.staging"
    if _lexists(final) or _lexists(staging):
        _backup_fail("BACKUP_ALREADY_EXISTS", "运行时备份编号已存在")
    files: list[dict[str, Any]] = []
    try:
        staging.mkdir(parents=True)
        for root_name, source, is_directory in _runtime_sources(paths):
            for relative, original in _source_files(root_name, source, is_directory):
                target_file = staging / relative
                target_file.parent.mkdir(parents=True, exist_ok=True)
                try:
                    shutil.copy2(original, target_file)
                except OSError:
                    _backup_fail("BACKUP_COPY_FAILED", "运行时来源复制失败")
                files.append({
                    "path": relative,
                    "size": target_file.stat().st_size,
                    "sha256": _sha256(target_file),
                })
        manifest: dict[str, Any] = {
            "format": BACKUP_FORMAT,
            "schema_version": 1,
            "backup_id": backup_id,
            "created_at": created_at,
            "runtime_mode": paths.mode,
            "source_state_version": source_state_version,
            "target_state_version": target_state_version,
            "roots": {"data": "data", "auth": "auth", "video": "video"},
            "files": sorted(files, key=lambda item: item["path"]),
            "metadata": dict(metadata or {}),
        }
        _atomic_json(staging / "manifest.json", manifest)
        os.replace(staging, final)
    except RuntimeBackupError:
        _remove_path(staging)
        raise
    except OSError:
        _remove_path(staging)
        _backup_fail("BACKUP_WRITE_FAILED", "运行时备份写入失败")
    elapsed = round((time.perf_counter() - started) * 1000, 4)
    return {
        "status": "created",
        "backup_id": backup_id,
        "path": str(final),
        "manifest": manifest,
        "source_state_version": source_state_version,
        "target_state_version": target_state_version,
        "files": len(files),
        "backup_duration_ms": elapsed,
        "rpo_ms": 0.0,
    }


def _backup_path(backup: object) -> Path:
    if isinstance(backup, Mapping):
        backup = backup.get("path")
    return _canonical_backup_path(backup)


def _load_backup_manifest(backup: object) -> tuple[Path, dict[str, Any]]:
    directory = _backup_path(backup)
    manifest_path = directory / "manifest.json"
    _reject_links(manifest_path)
    try:
        payload = json.loads(manifest_path.read_text(encoding="utf-8"))
    except (OSError, UnicodeError, json.JSONDecodeError):
        _backup_fail("BACKUP_MANIFEST_INVALID", "运行时备份清单无效")
    if (not isinstance(payload, dict) or payload.get("format") != BACKUP_FORMAT
            or payload.get("schema_version") != 1):
        _backup_fail("BACKUP_MANIFEST_INVALID", "运行时备份清单版本不受支持")
    backup_id = str(payload.get("backup_id") or "")
    if not backup_id.startswith("backup_") or directory.name != backup_id:
        _backup_fail("BACKUP_MANIFEST_INVALID", "运行时备份编号无效")
    if payload.get("runtime_mode") != MODE_TEST:
        _backup_fail("BACKUP_TEST_ONLY", "备份清单不是隔离测试态产物")
    entries = payload.get("files")
    if not isinstance(entries, list):
        _backup_fail("BACKUP_MANIFEST_INVALID", "运行时备份文件清单无效")
    seen: set[str] = set()
    expected: set[str] = set()
    for entry in entries:
        if not isinstance(entry, dict):
            _backup_fail("BACKUP_MANIFEST_INVALID", "运行时备份文件清单无效")
        relative = str(entry.get("path") or "")
        pieces = relative.replace("\\", "/").split("/")
        if len(pieces) < 2 or pieces[0] not in _BACKUP_ROOTS or any(part in {"", ".", ".."} for part in pieces):
            _backup_fail("BACKUP_MANIFEST_INVALID", "运行时备份文件路径无效")
        if relative in seen or not isinstance(entry.get("size"), int) or not isinstance(entry.get("sha256"), str):
            _backup_fail("BACKUP_MANIFEST_INVALID", "运行时备份文件清单无效")
        seen.add(relative)
        expected.add(relative)
        source = directory / Path(*pieces)
        _reject_links(source)
        try:
            info = source.stat()
        except (OSError, RuntimeError):
            _backup_fail("BACKUP_INTEGRITY_FAILED", "运行时备份文件缺失")
        if not stat.S_ISREG(info.st_mode) or info.st_size != entry["size"] or _sha256(source) != entry["sha256"]:
            _backup_fail("BACKUP_INTEGRITY_FAILED", "运行时备份文件校验失败")
    for root_name in _BACKUP_ROOTS:
        root = directory / root_name
        if not _lexists(root):
            continue
        _reject_links(root)
        for candidate in root.rglob("*"):
            if candidate.is_file():
                relative = candidate.relative_to(directory).as_posix()
                if relative not in expected:
                    _backup_fail("BACKUP_INTEGRITY_FAILED", "运行时备份包含未登记文件")
    return directory, payload


def _copy_manifest_to_stage(directory: Path, manifest: Mapping[str, Any], stage: Path) -> int:
    count = 0
    for entry in manifest["files"]:
        pieces = str(entry["path"]).split("/")
        source = directory.joinpath(*pieces)
        target = stage.joinpath(*pieces)
        target.parent.mkdir(parents=True, exist_ok=True)
        try:
            shutil.copy2(source, target)
        except OSError:
            _backup_fail("BACKUP_COPY_FAILED", "运行时备份恢复暂存失败")
        if target.stat().st_size != entry["size"] or _sha256(target) != entry["sha256"]:
            _backup_fail("BACKUP_INTEGRITY_FAILED", "运行时备份恢复暂存校验失败")
        count += 1
    return count


def _restore_commit(paths: RuntimePaths, stage: Path, backup_id: str) -> None:
    targets = (
        (paths.data_root, stage / "data", True),
        (paths.auth_db, stage / "auth" / paths.auth_db.name, False),
        (paths.video_root, stage / "video", True),
    )
    old_paths: list[tuple[Path, Path]] = []
    new_paths: list[Path] = []
    try:
        for target, staged, is_directory in targets:
            target = _canonical_backup_path(target)
            staged = _canonical_backup_path(staged)
            _ensure_source_shape("target", target, is_directory)
            target.parent.mkdir(parents=True, exist_ok=True)
            old = target.with_name(f".{target.name}.gw-old-{backup_id}")
            if _lexists(old):
                _remove_path(old)
            if _lexists(target):
                os.replace(target, old)
                old_paths.append((target, old))
            if _lexists(staged):
                os.replace(staged, target)
                new_paths.append(target)
            elif is_directory:
                target.mkdir(parents=True, exist_ok=True)
                new_paths.append(target)
        for _target, old in old_paths:
            _remove_path(old)
    except Exception:
        for target in reversed(new_paths):
            with contextlib.suppress(RuntimeBackupError):
                _remove_path(target)
        for target, old in reversed(old_paths):
            if _lexists(old) and not _lexists(target):
                os.replace(old, target)
        raise


def restore_runtime_backup(paths: RuntimePaths, backup: object) -> dict[str, Any]:
    """校验并恢复隔离测试态备份，恢复前后不触碰开发或生产根。"""
    _ensure_test_runtime(paths)
    directory, manifest = _load_backup_manifest(backup)
    started = time.perf_counter()
    stage = Path(tempfile.mkdtemp(prefix=".gw-restore-"))
    try:
        for root_name in _BACKUP_ROOTS:
            (stage / root_name).mkdir(parents=True, exist_ok=True)
        files_restored = _copy_manifest_to_stage(directory, manifest, stage)
        _restore_commit(paths, stage, str(manifest["backup_id"]))
    except RuntimeBackupError:
        raise
    except (OSError, RuntimeError):
        _backup_fail("BACKUP_RESTORE_FAILED", "运行时备份恢复失败")
    finally:
        _remove_path(stage)
    elapsed = round((time.perf_counter() - started) * 1000, 4)
    return {
        "status": "restored",
        "backup_id": manifest["backup_id"],
        "path": str(directory),
        "source_state_version": manifest.get("source_state_version"),
        "target_state_version": manifest.get("target_state_version"),
        "files_restored": files_restored,
        "restore_duration_ms": elapsed,
        "rpo_ms": 0.0,
        "rto_ms": elapsed,
    }


def upgrade_runtime(
    paths: RuntimePaths,
    upgrader: Callable[[RuntimePaths], Any],
    *,
    destination: object | None = None,
    source_state_version: int | str | None = None,
    target_state_version: int | str | None = None,
    metadata: Mapping[str, Any] | None = None,
) -> dict[str, Any]:
    """先备份再执行隔离升级；升级异常时自动恢复同一备份。"""
    if not callable(upgrader):
        _backup_fail("UPGRADE_CALLBACK_INVALID", "升级操作必须是可调用对象")
    backup = create_runtime_backup(
        paths,
        destination,
        source_state_version=source_state_version,
        target_state_version=target_state_version,
        metadata=metadata,
    )
    started = time.perf_counter()
    try:
        result = upgrader(paths)
    except Exception:
        try:
            restore_runtime_backup(paths, backup)
        except Exception as rollback_error:
            raise RuntimeBackupError("UPGRADE_ROLLBACK_FAILED", "升级失败且自动回滚未完成") from rollback_error
        raise
    elapsed = round((time.perf_counter() - started) * 1000, 4)
    return {
        "status": "upgraded",
        "backup": backup,
        "upgrade_result": result,
        "backup_duration_ms": backup["backup_duration_ms"],
        "upgrade_duration_ms": elapsed,
        "rpo_ms": 0.0,
    }


def rollback_runtime(paths: RuntimePaths, backup: object) -> dict[str, Any]:
    """把隔离测试态恢复到指定备份，并保留可审计的回滚耗时。"""
    result = restore_runtime_backup(paths, backup)
    result["status"] = "rolled_back"
    return result


# 兼容任务描述中的简短动作名；实现仍集中在带 runtime 前缀的函数。
backup_runtime = create_runtime_backup
restore_runtime = restore_runtime_backup


def next_sequence(prefix: str, existing: Iterator[str]) -> str:
    """按既有稳定 ID 推导下一个确定性序号 ID，禁止随机数/uuid。"""
    max_seen = 0
    for item in existing:
        if not isinstance(item, str) or not item.startswith(prefix):
            continue
        tail = item[len(prefix):]
        if tail.isdigit():
            max_seen = max(max_seen, int(tail))
    return f"{prefix}{max_seen + 1:04d}"




class DataDirLockedError(RuntimeError):
    """同一数据目录或本机实例已被另一个神工坊进程独占。

    ``code`` 区分失败原因（QIN-627 双层锁）：
    ``LOCK_HELD`` / ``LOCK_STALE_UNRECOVERABLE`` / ``LOCK_UNSUPPORTED``。
    """

    def __init__(self, message: str, *, code: str = "LOCK_HELD") -> None:
        self.code = code
        self.message = message
        super().__init__(message)


class DataDirLock:
    """数据目录独占文件锁句柄；进程退出时由操作系统自动释放。"""

    def __init__(self, path: Path, handle: Any) -> None:
        self.path = path
        self._handle = handle

    def release(self) -> None:
        if self._handle is None:
            return
        try:
            if os.name == "nt":
                import msvcrt
                self._handle.seek(_LOCK_OFFSET)
                msvcrt.locking(self._handle.fileno(), msvcrt.LK_UNLCK, 1)
            else:
                import fcntl
                fcntl.flock(self._handle.fileno(), fcntl.LOCK_UN)
        finally:
            self._handle.close()
            self._handle = None


_HELD_DATA_LOCKS: dict[str, DataDirLock] = {}
_HELD_INSTANCE_LOCKS: dict[str, DataDirLock] = {}
_LOCK_OFFSET = 1023


def _host_name() -> str:
    import socket

    try:
        return socket.gethostname()
    except OSError:  # pragma: no cover - 极端环境下主机名不可得
        return ""


def _boot_id() -> str:
    try:
        return Path("/proc/sys/kernel/random/boot_id").read_text(
            encoding="utf-8"
        ).strip()
    except (OSError, ValueError):
        return ""


def _process_start_time(pid: int) -> int | None:
    """返回进程创建时间（Windows 为 FILETIME，POSIX 为 clock ticks 计数）。

    用来识别 pid 复用：pid 相同但起始时间不同即视为陈旧锁。
    """
    if pid <= 0:
        return None
    if os.name == "nt":
        try:
            import ctypes
            from ctypes import wintypes

            class _FileTime(ctypes.Structure):
                _fields_ = [
                    ("dwLowDateTime", wintypes.DWORD),
                    ("dwHighDateTime", wintypes.DWORD),
                ]

            kernel32 = ctypes.windll.kernel32  # type: ignore[attr-defined]
            handle = kernel32.OpenProcess(0x1000, False, int(pid))  # QUERY_LIMITED
            if not handle:
                return None
            try:
                creation = _FileTime()
                exit_time = _FileTime()
                kernel_time = _FileTime()
                user_time = _FileTime()
                ok = kernel32.GetProcessTimes(
                    handle,
                    ctypes.byref(creation),
                    ctypes.byref(exit_time),
                    ctypes.byref(kernel_time),
                    ctypes.byref(user_time),
                )
                if not ok:
                    return None
                return (creation.dwHighDateTime << 32) | creation.dwLowDateTime
            finally:
                kernel32.CloseHandle(handle)
        except Exception:  # pragma: no cover - 平台能力缺失时降级为不可判定
            return None
    try:
        text = Path(f"/proc/{pid}/stat").read_text(encoding="utf-8")
    except (OSError, ValueError):
        return None
    try:
        fields = text.rsplit(")", 1)[1].split()
        return int(fields[19])
    except (IndexError, ValueError):
        return None


def _lock_identity() -> dict[str, Any]:
    from gw import __version__

    pid = os.getpid()
    return {
        "host": _host_name(),
        "pid": pid,
        "pid_start_time": _process_start_time(pid),
        "boot_id": _boot_id(),
        "started_at": now_iso(),
        "app_version": os.getenv("GW_APP_VERSION", __version__),
    }


def read_lock_identity(path: Path) -> dict[str, Any] | None:
    """读取锁身份；优先读旁路 owner 文件，兼容旧格式锁文件内的 JSON。

    Windows 进程持有锁文件句柄时，其他进程连打开都不被允许，因此身份必须落在
    ``<lock>.owner.json`` 旁路文件里，锁文件只保留加锁哨兵。
    """
    owner = Path(str(path) + ".owner.json")
    for candidate in (owner, Path(path)):
        try:
            with candidate.open("r", encoding="utf-8") as handle:
                text = handle.read(512).strip()
        except (OSError, ValueError):
            continue
        if not text:
            continue
        try:
            payload = json.loads(text)
        except (json.JSONDecodeError, TypeError):
            continue
        if isinstance(payload, dict):
            return payload
    return None


def _identity_holder_alive(identity: Mapping[str, Any] | None) -> bool:
    if not identity:
        return False
    if str(identity.get("host") or "") != _host_name():
        # 跨机同根（NAS）无法用本机进程表判定；交给操作系统锁结论。
        return True
    try:
        pid = int(identity.get("pid") or 0)
    except (TypeError, ValueError):
        return False
    if pid <= 0:
        return False
    recorded = identity.get("pid_start_time")
    current = _process_start_time(pid)
    if current is None:
        try:
            os.kill(pid, 0)
        except OSError:
            return False
        return True
    if recorded is None:
        return True
    return int(recorded) == int(current)


def _lock_handle(handle: Any) -> None:
    if os.name == "nt":
        import msvcrt

        # 锁文件尾部哨兵字节（offset 1023），让 host/pid 身份区可被其他进程读取。
        # msvcrt 的字节区间锁会实际阻断被锁字节的读取，锁首字节会让诊断读取失败。
        _pad_lock_file(handle)
        handle.seek(_LOCK_OFFSET)
        msvcrt.locking(handle.fileno(), msvcrt.LK_NBLCK, 1)
    else:
        import fcntl

        fcntl.flock(handle.fileno(), fcntl.LOCK_EX | fcntl.LOCK_NB)


def _unlock_handle(handle: Any) -> None:
    if os.name == "nt":
        import msvcrt

        handle.seek(_LOCK_OFFSET)
        msvcrt.locking(handle.fileno(), msvcrt.LK_UNLCK, 1)
    else:
        import fcntl

        fcntl.flock(handle.fileno(), fcntl.LOCK_UN)


def _pad_lock_file(handle: Any) -> None:
    """把锁文件补到哨兵字节之后，保证区间锁落在真实文件范围内。"""
    size = os.fstat(handle.fileno()).st_size
    if size <= _LOCK_OFFSET:
        handle.write(" " * (_LOCK_OFFSET + 1 - size))
        handle.flush()


def _lock_error_code(error: OSError) -> str:
    import errno

    codes = {
        getattr(errno, "ENOLCK", None),
        getattr(errno, "EOPNOTSUPP", None),
        getattr(errno, "ENOTSUP", None),
    }
    win_codes = {33, 50, 1}  # ERROR_LOCK_VIOLATION / ERROR_NOT_SUPPORTED / ERROR_INVALID_FUNCTION
    if error.errno in codes:
        return "LOCK_UNSUPPORTED"
    if getattr(error, "winerror", None) in win_codes and error.errno is None:
        return "LOCK_UNSUPPORTED"
    return "LOCK_HELD"


def _write_lock_identity(handle: Any, path: Path) -> None:
    identity = _lock_identity()
    handle.seek(0)
    handle.truncate()
    handle.write(json.dumps(identity, ensure_ascii=True))
    handle.flush()
    _pad_lock_file(handle)
    try:
        os.fsync(handle.fileno())
    except OSError:  # pragma: no cover - 部分网络盘不支持 fsync
        pass
    owner = Path(str(path) + ".owner.json")
    temporary = owner.with_name(owner.name + ".tmp")
    temporary.write_text(json.dumps(identity, ensure_ascii=True), encoding="utf-8")
    os.replace(temporary, owner)


def _acquire_lock_file(path: Path, *, label: str) -> DataDirLock:
    path.parent.mkdir(parents=True, exist_ok=True)
    handle = open(path, "a+", encoding="utf-8")
    try:
        _lock_handle(handle)
    except OSError as error:
        identity = read_lock_identity(path)
        code = _lock_error_code(error)
        if code == "LOCK_UNSUPPORTED":
            handle.close()
            raise DataDirLockedError(
                f"{label}所在文件系统不支持文件锁，已拒绝共享写入", code="LOCK_UNSUPPORTED"
            ) from None
        if code == "LOCK_HELD" and _identity_holder_alive(identity):
            handle.close()
            raise DataDirLockedError(
                f"{label}已被另一个神工坊进程占用（{path.parent}）", code="LOCK_HELD"
            )
        marker = path.with_name(path.name + ".recover")
        try:
            fd = os.open(marker, os.O_CREAT | os.O_EXCL | os.O_WRONLY)
        except FileExistsError:
            handle.close()
            raise DataDirLockedError(
                f"{label}处于陈旧锁恢复中且未能取得唯一赢家资格",
                code="LOCK_STALE_UNRECOVERABLE",
            ) from None
        except OSError:
            handle.close()
            raise DataDirLockedError(
                f"{label}无法安全判定陈旧锁", code="LOCK_STALE_UNRECOVERABLE"
            ) from None
        os.close(fd)
        recovered = False
        try:
            for _ in range(5):
                time.sleep(1.0)
                try:
                    _lock_handle(handle)
                    recovered = True
                    break
                except OSError:
                    continue
        finally:
            with contextlib.suppress(OSError):
                marker.unlink()
        if not recovered:
            handle.close()
            raise DataDirLockedError(
                f"{label}陈旧锁恢复失败", code="LOCK_STALE_UNRECOVERABLE"
            )
    try:
        _write_lock_identity(handle, path)
    except OSError:
        with contextlib.suppress(Exception):
            _unlock_handle(handle)
        handle.close()
        raise
    return DataDirLock(path, handle)


def is_data_dir_lock_held(root: Path) -> bool:
    """本进程是否已持有该数据目录的锁。"""
    key = str(Path(root).resolve())
    with _LOCK:
        held = _HELD_DATA_LOCKS.get(key)
        return held is not None and held._handle is not None


def acquire_instance_lock(runtime_root: Path) -> DataDirLock:
    """引导目录级本机实例锁（跨数据位置有效）。

    同一进程重复获取返回已持有句柄，供 app lifespan 与测试内的重复挂载幂等。
    """
    root = Path(runtime_root)
    root.mkdir(parents=True, exist_ok=True)
    key = str(root.resolve())
    with _LOCK:
        held = _HELD_INSTANCE_LOCKS.get(key)
        if held is not None and held._handle is not None:
            return held
    lock = _acquire_lock_file(root / ".gw-instance.lock", label="本机实例锁")
    with _LOCK:
        _HELD_INSTANCE_LOCKS[key] = lock
    return lock


def is_instance_lock_held(runtime_root: Path) -> bool:
    key = str(Path(runtime_root).resolve())
    with _LOCK:
        held = _HELD_INSTANCE_LOCKS.get(key)
        return held is not None and held._handle is not None


def acquire_data_dir_lock(root: Path) -> DataDirLock:
    """对数据目录加跨进程独占锁；已被别的进程占用时立即失败，不等待、不共享。

    同一进程重复获取（run.py 预检 + 应用 lifespan）返回已持有的句柄。
    锁文件写 JSON 身份（host/pid/pid_start_time/boot_id），用于区分 pid 复用。
    """
    root = Path(root)
    root.mkdir(parents=True, exist_ok=True)
    key = str(root.resolve())
    with _LOCK:
        held = _HELD_DATA_LOCKS.get(key)
        if held is not None and held._handle is not None:
            return held
    lock = _acquire_lock_file(root / ".gw-data.lock", label="数据目录")
    with _LOCK:
        _HELD_DATA_LOCKS[key] = lock
    return lock


def release_data_dir_lock(root: Path) -> None:
    """释放本进程登记的某个数据根锁，供启动恢复切换根时安全交棒。

    只释放本进程持有的句柄；未持有或已释放时为空操作。调用方必须先取得
    最终根的锁，再调用本函数，避免出现两个根都无人持有的窗口。
    """
    key = str(Path(root).resolve())
    with _LOCK:
        lock = _HELD_DATA_LOCKS.pop(key, None)
    if lock is not None:
        lock.release()


def _lock_file_actively_held(path: Path) -> bool:
    """用操作系统锁实测文件是否被持有；身份元数据不可信时也返回真实结论。

    只做非阻塞探测：能取得锁就立即释放，不写身份、不做陈旧锁恢复。打不开
    文件或文件系统不支持锁时按「可能被持有」处理，调用方据此 fail-closed。
    """
    if not path.parent.exists():
        return False
    try:
        handle = open(path, "a+", encoding="utf-8")
    except OSError:
        return True
    try:
        try:
            _lock_handle(handle)
        except OSError:
            return True
        with contextlib.suppress(OSError):
            _unlock_handle(handle)
        return False
    finally:
        with contextlib.suppress(OSError):
            handle.close()


def data_dir_lock_held_by_foreign_process(root: Path) -> bool:
    """判断某个数据根是否被本进程之外的存活宿主持有。

    本机写入口（如本机账户 CLI）在服务运行或迁移静默期间不能绕过跨进程
    数据锁直接写库；同进程的 API/迁移自身仍可通过。锁身份旁文件与锁内
    JSON 都可能被伪造或损坏，因此只有本进程实际登记持有该根锁时才放行；
    其余情况一律探测操作系统的真实锁状态，仍被占用、打不开或文件系统不
    支持锁均按外部持有处理（fail-closed）。
    """
    root = Path(root)
    if is_data_dir_lock_held(root):
        return False
    return _lock_file_actively_held(root / ".gw-data.lock")


# ---------------------------------------------------------------------------
# QIN-720 存储链路探测：判定目标挂载路径为本地磁盘还是远端网络共享
# ---------------------------------------------------------------------------
_NETWORK_FILESYSTEM_MARKERS = (
    "cifs",
    "smb",
    "nfs",
    "sshfs",
    "davfs",
    "afpfs",
    "webdav",
    "rclone",
    "9p",
    "ceph",
    "gluster",
)


def _disk_partition_info(raw_path: str) -> tuple[str, str, str]:
    """返回路径所在分区的 (fstype, device, mountpoint)；无法判定时返回空串。"""
    normalized = normalize_directory_path(raw_path)
    key = physical_path_key(normalized)
    try:
        import psutil

        partitions = psutil.disk_partitions(all=True)
    except Exception:
        partitions = []
    best: tuple[int, str, str, str] | None = None
    for partition in partitions:
        mountpoint = str(getattr(partition, "mountpoint", "") or "")
        if not mountpoint:
            continue
        try:
            mp_key = physical_path_key(mountpoint)
        except CleanroomException:
            continue
        root = mp_key.rstrip("/\\")
        separator = "\\" if ntpath.splitdrive(mp_key)[0] else "/"
        prefix = root + separator
        if key == mp_key or key.startswith(prefix):
            if best is None or len(mp_key) > best[0]:
                best = (
                    len(mp_key),
                    str(getattr(partition, "fstype", "") or ""),
                    str(getattr(partition, "device", "") or ""),
                    mountpoint,
                )
    if best is None and os.name != "nt":
        try:
            with open("/proc/self/mounts", encoding="utf-8", errors="ignore") as handle:
                for line in handle:
                    parts = line.split()
                    if len(parts) < 3:
                        continue
                    device, mountpoint, fstype = parts[0], parts[1], parts[2]
                    try:
                        mp_key = physical_path_key(mountpoint)
                    except CleanroomException:
                        continue
                    if key == mp_key or key.startswith(mp_key.rstrip("/") + "/"):
                        if best is None or len(mp_key) > best[0]:
                            best = (len(mp_key), fstype, device, mountpoint)
        except OSError:
            pass
    if best is None:
        return "", "", ""
    return best[1], best[2], best[3]


def _is_network_filesystem(fstype: str, device: str) -> bool:
    """按文件系统类型与设备标识识别 SMB/UNC/NFS 等远端网络共享。"""
    normalized_fstype = str(fstype or "").strip().lower()
    if any(marker in normalized_fstype for marker in _NETWORK_FILESYSTEM_MARKERS):
        return True
    normalized_device = str(device or "").strip().replace("\\", "/")
    if normalized_device.startswith("//") and not normalized_device.startswith(
        ("//?/", "//./")
    ):
        return True
    if re.match(r"^[^/\s]+:/", normalized_device):
        return True
    return False


def describe_storage_link(raw_path: str) -> dict[str, Any]:
    """判定单个挂载路径为本地磁盘还是远端网络共享。"""
    normalized = normalize_directory_path(raw_path)
    fstype, device, mountpoint = _disk_partition_info(normalized)
    network = _is_network_path(normalized) or _is_network_filesystem(fstype, device)
    return {
        "path": normalized,
        "transport": "network" if network else "local",
        "network": network,
        "filesystem": fstype or ("smb" if network else "unknown"),
        "mountpoint": mountpoint,
    }


def probe_storage_links(paths: Iterable[str] | None = None) -> dict[str, Any]:
    """汇总目标挂载路径的存储链路判定（本地磁盘 / 远端网络共享）。"""
    if paths is None:
        try:
            raw_paths = [str(root) for root in allowed_roots()]
        except Exception:
            raw_paths = []
    else:
        raw_paths = [str(item) for item in paths if str(item or "").strip()]
    mounts: list[dict[str, Any]] = []
    for raw_path in raw_paths:
        if not raw_path.strip():
            continue
        try:
            mounts.append(describe_storage_link(raw_path))
        except (CleanroomException, OSError, RuntimeError, ValueError):
            mounts.append(
                {
                    "path": str(raw_path),
                    "transport": "unknown",
                    "network": False,
                    "filesystem": "unknown",
                    "mountpoint": "",
                }
            )
    has_network = any(bool(mount.get("network")) for mount in mounts)
    known = [mount for mount in mounts if mount.get("transport") in {"local", "network"}]
    transport = "network" if has_network else ("local" if known else "unknown")
    return {
        "transport": transport,
        "has_network_mount": has_network,
        "mounts": mounts,
    }
