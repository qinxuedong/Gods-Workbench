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

"""挂载别名校验、有界超时挂载探测与存储链路类型识别。"""

from __future__ import annotations

import ntpath
import os
import re
import stat
import threading
from collections.abc import Callable, Iterable
from pathlib import Path
from typing import Any

from gw.core.errors import CleanroomException
from gw.core.path_security import (
    _allowed_root_relative_path,
    _ensure_reparse_targets_within_roots,
    _mapped_drive_unc,
    _windows_path_contains,
    directory_path_key,
    normalize_directory_path,
    physical_path_key,
)
from gw.core.storage_paths import (
    _is_network_path,
    _is_unmapped_windows_drive,
    _network_root_path,
    allowed_roots,
    root_identity_id,
)


_MOUNT_PROBE_SLOTS = threading.BoundedSemaphore(4)

MOUNT_PROBE_TIMEOUT_SECONDS = 0.75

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

# ---------------------------------------------------------------------------
# 存储链路探测：判定目标挂载路径为本地磁盘还是远端网络共享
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
