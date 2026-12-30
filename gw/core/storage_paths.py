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

"""允许根目录状态缓存、根身份标识、网络路径识别与受限路径解析。"""

from __future__ import annotations

import copy
import hashlib
import json
import ntpath
import os
import threading
from pathlib import Path
from typing import Any

from gw.core.errors import CleanroomException
from gw.core.runtime_paths import RUNTIME_PATH_ENV_NAMES
from gw.core.json_state import DATA_DIR_ENV, _file_for
from gw.core.path_security import (
    _allowed_root_relative_path,
    _ensure_reparse_targets_within_roots,
    _mapped_drive_unc,
    _root_identity_hash,
    canonical_relpath,
    describe_resource_folder_rejection,
    directory_path_key,
    normalize_directory_path,
    validate_directory_path,
)


ALLOWED_ROOTS_ENV = "GW_ALLOWED_ROOTS"

_ALLOWED_ROOTS_STATE_CACHE: tuple[tuple[str, int, int], dict[str, Any]] | None = None

_ALLOWED_ROOTS_STATE_CACHE_LOCK = threading.RLock()

_ALLOWED_ROOTS_STATE_PATH_CACHE: tuple[tuple[tuple[str, str | None], ...], Path] | None = None

def _allowed_roots_state() -> dict[str, Any]:
    """读取允许根快照；损坏时失败关闭，避免在后续保存中覆盖坏文件。"""
    global _ALLOWED_ROOTS_STATE_CACHE, _ALLOWED_ROOTS_STATE_PATH_CACHE
    runtime_path_configuration = tuple(
        (name, os.environ.get(name)) for name in RUNTIME_PATH_ENV_NAMES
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
    # 登记入口同样执行系统目录拒绝清单，词法判定先于 normalize，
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
    # normalize 消解点段后立刻再执行一次清单策略，与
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
