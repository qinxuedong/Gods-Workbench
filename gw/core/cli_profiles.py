# Copyright 2026 qinxuedong (Gods-Workbench Authors)
# SPDX-License-Identifier: FSL-1.1-Apache-2.0
"""provider 无关的 CLI 多账户档案底座与外部 OS 门控进程身份锁。

设计约束：
- 元数据落入 ``cli_profiles_<provider>`` 命名空间，写入经 ``namespace_lock`` +
  临时文件 fsync + ``os.replace`` 原子落盘，所有变更校验 ``expected_version``；
- ``default`` 档案始终内建、只读复用，不可改名/删除；
- 外部锁全部位于待删除档案目录之外，采用 ``.gate``（进程内互斥 + OS 非阻塞排他锁）
  保护 ``.lock`` JSON 的读写/心跳/释放，绝不使用 rename/link 回收陈旧锁；
- 进程身份判活覆盖 PID 复用、重启锚点、损坏 JSON；存活持有者即使超时也不接管；
- 孤儿/失效产物清理严格位于数据根内并逐级拒绝链接，不在错误与告警中暴露绝对路径。
"""

from __future__ import annotations

import contextlib
import hashlib
import json
import os
import re
import secrets
import shutil
import stat
import subprocess
import sys
import threading
import time
from datetime import UTC, datetime
from pathlib import Path
from typing import Any

from gw.core import storage
from gw.core.errors import CleanroomException

DEFAULT_PROFILE_ID = "default"
PROFILE_ID_PATTERN = re.compile(r"^[a-z0-9][a-z0-9_-]{1,47}$")
_PROVIDER_PATTERN = re.compile(r"^[a-z0-9][a-z0-9_-]{0,31}$")
_LOCK_SCOPE_PATTERN = re.compile(r"^[a-z0-9][a-z0-9_-]{0,31}$")
_KLING_VALID_REGIONS = frozenset({"cn", "global"})
_PROJECT_ID_PATTERN = re.compile(r"^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$")
_LABEL_MAX_LENGTH = 48
_HEARTBEAT_TTL_SEC = 30
_DEFAULT_HARD_TIMEOUT_SEC = 900
_GATE_SPIN_SECONDS = 0.05
_GATE_STEP_SECONDS = 0.005

_GATE_THREAD_LOCKS: dict[str, threading.Lock] = {}
_GATE_REGISTRY_LOCK = threading.Lock()
_WIN_KERNEL32: Any = None
_WIN_KERNEL32_LOCK = threading.Lock()


class _LockUnsupportedError(Exception):
    """当前文件系统不支持非阻塞排他文件锁。"""


def _require_non_null(value: Any, message: str) -> Any:
    if value is None:
        raise RuntimeError(message)
    return value


# ---------------------------------------------------------------------------
# 通用校验与路径
# ---------------------------------------------------------------------------


def _now_iso() -> str:
    return (
        datetime.now(UTC)
        .isoformat(timespec="milliseconds")
        .replace("+00:00", "Z")
    )


def _parse_timestamp(value: Any) -> float | None:
    if isinstance(value, (int, float)) and not isinstance(value, bool):
        return float(value)
    if not isinstance(value, str) or not value.strip():
        return None
    text = value.strip()
    if text.endswith("Z"):
        text = text[:-1] + "+00:00"
    try:
        parsed = datetime.fromisoformat(text)
    except ValueError:
        return None
    if parsed.tzinfo is None:
        parsed = parsed.replace(tzinfo=UTC)
    return parsed.timestamp()


def _is_link(path: Path) -> bool:
    try:
        info = path.lstat()
    except FileNotFoundError:
        return False
    except OSError:
        return True
    return stat.S_ISLNK(info.st_mode) or bool(
        getattr(info, "st_file_attributes", 0)
        & getattr(stat, "FILE_ATTRIBUTE_REPARSE_POINT", 0)
    )


def _validate_provider(provider: str) -> str:
    text = str(provider or "").strip()
    if not _PROVIDER_PATTERN.fullmatch(text):
        raise CleanroomException(400, "CLI_PROVIDER_INVALID", "CLI 供应商标识不合法")
    return text


def namespace_for(provider: str) -> str:
    """返回 provider 对应的档案元数据命名空间。"""
    return f"cli_profiles_{_validate_provider(provider)}"


def validate_profile_id(profile_id: str) -> str:
    """严格校验档案标识：仅 default 或 2-48 位安全标识，禁止 .locks/.. 与路径分隔符。"""
    value = str(profile_id or "").strip()
    if value == DEFAULT_PROFILE_ID:
        return value
    if not PROFILE_ID_PATTERN.fullmatch(value):
        raise CleanroomException(400, "CLI_PROFILE_ID_INVALID", "CLI 档案标识不合法")
    return value


def _validate_label(label: Any) -> str:
    text = str(label or "").strip()
    if (
        not text
        or len(text) > _LABEL_MAX_LENGTH
        or any(ord(char) < 0x20 or ord(char) == 0x7F for char in text)
    ):
        raise CleanroomException(
            400, "CLI_PROFILE_LABEL_INVALID", "CLI 档案名称不合法（1-64 个可打印字符）"
        )
    return text


def profiles_root(provider: str) -> Path:
    """返回 ``<data_root>/cli_profiles/<provider>`` 目录（不自动创建）。"""
    return storage.data_root() / "cli_profiles" / _validate_provider(provider)


def profile_dir(provider: str, profile_id: str) -> Path:
    """返回指定档案的受控目录（不自动创建，逐级防链接由调用方先校验）。"""
    validate_profile_id(profile_id)
    return profiles_root(provider) / profile_id


def _ensure_within_root(
    root: Path, parts: tuple[str, ...], *, mode: int = 0o700
) -> Path:
    """在 root 内逐级创建目录：任意一级为链接/重解析点或越界立即失败。"""
    if _is_link(root):
        raise OSError("受控目录包含链接")
    if not root.exists():
        root.mkdir(parents=True, exist_ok=True)
    if _is_link(root):
        raise OSError("受控目录包含链接")
    resolved_root = root.resolve()
    current = root
    for part in parts:
        if (
            not part
            or part in {".", ".."}
            or "/" in part
            or "\\" in part
            or ":" in part
        ):
            raise OSError("受控目录名不合法")
        current = current / part
        if _is_link(current):
            raise OSError("受控目录包含链接")
        if current.exists():
            if not current.is_dir():
                raise OSError("受控目录路径冲突")
        else:
            current.mkdir(mode=mode)
        if _is_link(current):
            raise OSError("受控目录包含链接")
        if not current.resolve().is_relative_to(resolved_root):
            raise OSError("受控目录越界")
    return current


def ensure_managed_profile_dirs(provider: str, profile_id: str) -> tuple[Path, Path]:
    """为托管档案创建并核验隔离的 home/workspace 目录。"""
    pid = validate_profile_id(profile_id)
    if pid == DEFAULT_PROFILE_ID:
        raise CleanroomException(400, "CLI_PROFILE_DEFAULT_PROTECTED", "默认档案不可修改")
    root = storage.data_root()
    provider_name = _validate_provider(provider)
    try:
        home = _ensure_within_root(
            root, ("cli_profiles", provider_name, pid, "home")
        )
        workspace = _ensure_within_root(
            root, ("cli_profiles", provider_name, pid, "workspace")
        )
    except OSError as exc:
        raise CleanroomException(
            409, "CLI_PROFILE_PATH_UNSAFE", "CLI 档案目录不安全，已拒绝操作"
        ) from exc
    return home, workspace


def ensure_default_workspace(provider: str) -> Path:
    """创建 default 档案隔离的 cwd（仅隔离工作目录，不隔离真实主目录）。"""
    root = storage.data_root()
    provider_name = _validate_provider(provider)
    try:
        return _ensure_within_root(
            root, ("cli_profiles", provider_name, DEFAULT_PROFILE_ID, "workspace")
        )
    except OSError as exc:
        raise CleanroomException(
            409, "CLI_PROFILE_PATH_UNSAFE", "CLI 档案目录不安全，已拒绝操作"
        ) from exc


def _validate_project_id(project_id: str) -> str:
    value = str(project_id or "").strip()
    if (
        not value
        or ".." in value
        or "/" in value
        or "\\" in value
        or not _PROJECT_ID_PATTERN.fullmatch(value)
    ):
        raise CleanroomException(400, "CLI_PROJECT_ID_INVALID", "项目标识不合法")
    return value


def ensure_project_workspace(provider: str, profile_id: str, project_id: str) -> Path:
    """为「档案 × 项目」创建隔离工作目录，嵌套在既有单数 workspace/ 下。"""
    provider_name = _validate_provider(provider)
    pid = validate_profile_id(profile_id)
    proj = _validate_project_id(project_id)
    root = storage.data_root()
    try:
        return _ensure_within_root(
            root, ("cli_profiles", provider_name, pid, "workspace", "projects", proj)
        )
    except OSError as exc:
        raise CleanroomException(
            409, "CLI_PROFILE_PATH_UNSAFE", "CLI 项目工作目录不安全，已拒绝操作"
        ) from exc


def canvas_map_path(provider: str, profile_id: str) -> Path:
    """返回档案级画布映射文件路径（落于单数 workspace/ 内，避免孤儿目录误报）。"""
    provider_name = _validate_provider(provider)
    pid = validate_profile_id(profile_id)
    root = storage.data_root()
    try:
        workspace = _ensure_within_root(
            root, ("cli_profiles", provider_name, pid, "workspace")
        )
    except OSError as exc:
        raise CleanroomException(
            409, "CLI_PROFILE_PATH_UNSAFE", "CLI 档案目录不安全，已拒绝操作"
        ) from exc
    target = workspace / "canvas_map.json"
    if _is_link(target):
        raise CleanroomException(
            409, "CLI_PROFILE_PATH_UNSAFE", "CLI 画布映射路径不安全，已拒绝操作"
        )
    return target


# ---------------------------------------------------------------------------
# 元数据读写与 CAS 变更
# ---------------------------------------------------------------------------


def _default_profile_record(now: str, provider: str | None = None) -> dict[str, Any]:
    record: dict[str, Any] = {
        "profile_id": DEFAULT_PROFILE_ID,
        "label": "默认账户",
        "kind": "default",
        "status": "active",
        "created_at": now,
        "updated_at": now,
        "last_status": None,
        "last_checked_at": None,
        "masked_account": None,
    }
    if provider == "kling":
        record["region"] = None
        record["region_mode"] = "inherit_installed"
    return record


def _default_metadata(provider: str) -> dict[str, Any]:
    now = _now_iso()
    return {
        "version": 0,
        "provider": provider,
        "default_profile_id": DEFAULT_PROFILE_ID,
        "profiles": [_default_profile_record(now, provider)],
    }


def _normalize_profile_record(
    item: dict[str, Any], provider: str, now: str
) -> dict[str, Any]:
    raw_id = item.get("profile_id")
    try:
        profile_id = validate_profile_id(raw_id)  # type: ignore[arg-type]
    except CleanroomException:
        raise CleanroomException(
            503, "CLI_PROFILE_CONFIG_INVALID", "CLI 档案配置损坏，请联系管理员处理"
        ) from None
    is_default = profile_id == DEFAULT_PROFILE_ID
    label = item.get("label")
    if not isinstance(label, str) or not label.strip():
        label = "默认账户" if is_default else profile_id
    label = label.strip()[: _LABEL_MAX_LENGTH * 2]
    kind = item.get("kind")
    if not isinstance(kind, str) or not kind:
        kind = "default" if is_default else "managed"
    status = item.get("status")
    if status not in {"active", "deleting"}:
        status = "active"
    created_at = item.get("created_at")
    if not isinstance(created_at, str) or not created_at:
        created_at = now
    updated_at = item.get("updated_at")
    if not isinstance(updated_at, str) or not updated_at:
        updated_at = created_at
    last_status = item.get("last_status")
    if not isinstance(last_status, str):
        last_status = None
    last_checked_at = item.get("last_checked_at")
    if not isinstance(last_checked_at, str):
        last_checked_at = None
    masked_account = item.get("masked_account")
    if not isinstance(masked_account, str):
        masked_account = None
    record: dict[str, Any] = {
        "profile_id": profile_id,
        "label": label,
        "kind": kind,
        "status": status,
        "created_at": created_at,
        "updated_at": updated_at,
        "last_status": last_status,
        "last_checked_at": last_checked_at,
        "masked_account": masked_account,
    }
    if provider == "kling":
        if is_default:
            record["region"] = None
            record["region_mode"] = "inherit_installed"
        else:
            raw_region = item.get("region")
            if not isinstance(raw_region, str) or raw_region not in _KLING_VALID_REGIONS:
                raise CleanroomException(
                    503,
                    "CLI_PROFILE_CONFIG_INVALID",
                    "CLI 档案配置区域不合法，请联系管理员处理",
                )
            record["region"] = raw_region
            record["region_mode"] = "bound"
    return record


def _load_metadata(provider: str) -> dict[str, Any]:
    provider_name = _validate_provider(provider)
    namespace = namespace_for(provider_name)
    value, readable = storage.load_with_status(namespace, None)
    if not readable:
        raise CleanroomException(
            503, "CLI_PROFILE_CONFIG_INVALID", "CLI 档案配置损坏，请联系管理员处理"
        )
    if value is None:
        return _default_metadata(provider_name)
    if not isinstance(value, dict):
        raise CleanroomException(
            503, "CLI_PROFILE_CONFIG_INVALID", "CLI 档案配置损坏，请联系管理员处理"
        )
    version = value.get("version")
    if type(version) is not int or version < 0:
        raise CleanroomException(
            503, "CLI_PROFILE_CONFIG_INVALID", "CLI 档案配置版本不合法"
        )
    raw_profiles = value.get("profiles")
    if not isinstance(raw_profiles, list):
        raise CleanroomException(
            503, "CLI_PROFILE_CONFIG_INVALID", "CLI 档案配置损坏，请联系管理员处理"
        )
    now = _now_iso()
    profiles: list[dict[str, Any]] = []
    seen: set[str] = set()
    for item in raw_profiles:
        if not isinstance(item, dict):
            raise CleanroomException(
                503, "CLI_PROFILE_CONFIG_INVALID", "CLI 档案配置损坏，请联系管理员处理"
            )
        record = _normalize_profile_record(item, provider_name, now)
        if record["profile_id"] in seen:
            raise CleanroomException(
                503, "CLI_PROFILE_CONFIG_INVALID", "CLI 档案配置包含重复标识"
            )
        seen.add(record["profile_id"])
        profiles.append(record)
    if DEFAULT_PROFILE_ID not in seen:
        profiles.insert(0, _default_profile_record(now, provider_name))
        seen.add(DEFAULT_PROFILE_ID)
    default_id = value.get("default_profile_id")
    if not isinstance(default_id, str) or default_id not in seen:
        default_id = DEFAULT_PROFILE_ID
    return {
        "version": version,
        "provider": provider_name,
        "default_profile_id": default_id,
        "profiles": profiles,
    }


def read_metadata(provider: str) -> dict[str, Any]:
    """读取档案元数据快照；文件缺失时返回带内建 default 的版本 0 快照。"""
    return _load_metadata(provider)


def _save_metadata(provider: str, metadata: dict[str, Any]) -> None:
    storage.save(namespace_for(provider), metadata)


def _version_conflict(expected_version: int, current_version: int) -> CleanroomException:
    return CleanroomException(
        409,
        "VERSION_CONFLICT",
        "CLI 档案配置已变更，请刷新后重试",
        extra={
            "expected_version": expected_version,
            "current_version": current_version,
        },
        expose_extra_fields={"expected_version", "current_version"},
    )


def _check_expected_version(metadata: dict[str, Any], expected_version: int) -> None:
    if type(expected_version) is not int or expected_version < 0:
        raise CleanroomException(
            400, "CLI_PROFILE_VERSION_INVALID", "expected_version 不合法"
        )
    current = metadata["version"]
    if expected_version != current:
        raise _version_conflict(expected_version, current)


def _find_profile(
    metadata: dict[str, Any], profile_id: str, *, allow_missing: bool = False
) -> dict[str, Any] | None:
    for item in metadata["profiles"]:
        if item["profile_id"] == profile_id:
            return item
    if allow_missing:
        return None
    raise CleanroomException(404, "CLI_PROFILE_NOT_FOUND", "CLI 档案不存在或已被删除")


def _require_not_default(profile_id: str) -> None:
    if profile_id == DEFAULT_PROFILE_ID:
        raise CleanroomException(
            400, "CLI_PROFILE_DEFAULT_PROTECTED", "默认档案受保护，不可修改或删除"
        )


def _rollback_profile_dir(provider: str, profile_id: str) -> None:
    if profile_id == DEFAULT_PROFILE_ID:
        return
    try:
        root = profiles_root(provider)
        if _is_link(root):
            return
        directory = root / profile_id
        if _is_link(directory) or not directory.exists():
            return
        resolved_root = root.resolve()
        resolved_dir = directory.resolve()
        if not resolved_dir.is_relative_to(resolved_root) or resolved_dir == resolved_root:
            return
        shutil.rmtree(resolved_dir, ignore_errors=True)
    except (OSError, CleanroomException):
        return


def create_profile(
    provider: str,
    label: str,
    expected_version: int,
    *,
    region: str | None = None,
    allowed_regions: tuple[str, ...] | None = None,
) -> dict[str, Any]:
    """在同一个 L3 命名空间锁内完成目录创建与 CAS 元数据写入，失败立即回滚。"""
    provider_name = _validate_provider(provider)
    clean_label = _validate_label(label)
    if allowed_regions is not None:
        if not isinstance(region, str) or region not in allowed_regions:
            raise CleanroomException(400, "CLI_REGION_INVALID", "CLI 档案区域不合法")
    elif provider_name == "kling" and (
        not isinstance(region, str) or region not in _KLING_VALID_REGIONS
    ):
        raise CleanroomException(400, "CLI_REGION_INVALID", "CLI 档案区域不合法")
    namespace = namespace_for(provider_name)
    with storage.namespace_lock(namespace):
        metadata = _load_metadata(provider_name)
        _check_expected_version(metadata, expected_version)
        existing = {item["profile_id"] for item in metadata["profiles"]}
        profile_id: str | None = None
        for _ in range(8):
            candidate = f"p_{secrets.token_hex(4)}"
            if candidate != DEFAULT_PROFILE_ID and candidate not in existing:
                profile_id = candidate
                break
        if profile_id is None:
            raise CleanroomException(
                503, "CLI_PROFILE_ID_EXHAUSTED", "无法生成唯一档案标识，请重试"
            )
        created = False
        try:
            created = True
            ensure_managed_profile_dirs(provider_name, profile_id)
            now = _now_iso()
            record: dict[str, Any] = {
                "profile_id": profile_id,
                "label": clean_label,
                "kind": "managed",
                "status": "active",
                "created_at": now,
                "updated_at": now,
                "last_status": None,
                "last_checked_at": None,
                "masked_account": None,
            }
            if provider_name == "kling" or region is not None:
                record["region"] = region
                record["region_mode"] = "bound"
            metadata["profiles"].append(record)
            metadata["version"] = metadata["version"] + 1
            _save_metadata(provider_name, metadata)
            return metadata
        except BaseException:
            if created:
                _rollback_profile_dir(provider_name, profile_id)
            raise


def rename_profile(
    provider: str, profile_id: str, label: str, expected_version: int
) -> dict[str, Any]:
    return update_profile(
        provider, profile_id, expected_version, label=label, set_default=False
    )


def update_profile(
    provider: str,
    profile_id: str,
    expected_version: int,
    *,
    label: str | None = None,
    set_default: bool = False,
    region: str | None = None,
) -> dict[str, Any]:
    """在单次 L3 CAS 临界段内更新档案名称与/或默认指向，版本精确递增 1。"""
    provider_name = _validate_provider(provider)
    pid = validate_profile_id(profile_id)
    if label is None and not set_default and region is None:
        raise CleanroomException(
            400, "CLI_PROFILE_UPDATE_EMPTY", "至少提供一项档案更新字段"
        )
    clean_label: str | None = None
    if label is not None:
        _require_not_default(pid)
        clean_label = _validate_label(label)
    namespace = namespace_for(provider_name)
    with storage.namespace_lock(namespace):
        metadata = _load_metadata(provider_name)
        _check_expected_version(metadata, expected_version)
        record = _require_non_null(_find_profile(metadata, pid), "profile record missing")
        if record["status"] == "deleting":
            raise CleanroomException(409, "CLI_PROFILE_DELETING", "CLI 档案正在删除中")
        if region is not None:
            if str(region).strip().lower() != str(record.get("region") or "").strip().lower():
                raise CleanroomException(
                    400, "CLI_PROFILE_REGION_IMMUTABLE", "CLI 档案区域创建后不可修改"
                )
            if clean_label is None and not set_default:
                raise CleanroomException(
                    400, "CLI_PROFILE_UPDATE_EMPTY", "至少提供一项档案更新字段"
                )
        if clean_label is not None:
            record["label"] = clean_label
        if set_default:
            metadata["default_profile_id"] = pid
        record["updated_at"] = _now_iso()
        metadata["version"] = metadata["version"] + 1
        _save_metadata(provider_name, metadata)
        return metadata


def set_default_profile(
    provider: str, profile_id: str, expected_version: int
) -> dict[str, Any]:
    provider_name = _validate_provider(provider)
    pid = validate_profile_id(profile_id)
    namespace = namespace_for(provider_name)
    with storage.namespace_lock(namespace):
        metadata = _load_metadata(provider_name)
        _check_expected_version(metadata, expected_version)
        record = _require_non_null(_find_profile(metadata, pid), "profile record missing")
        if record["status"] == "deleting":
            raise CleanroomException(409, "CLI_PROFILE_DELETING", "CLI 档案正在删除中")
        metadata["default_profile_id"] = pid
        record["updated_at"] = _now_iso()
        metadata["version"] = metadata["version"] + 1
        _save_metadata(provider_name, metadata)
        return metadata


def mark_profile_deleting(
    provider: str, profile_id: str, expected_version: int
) -> dict[str, Any]:
    """写入 deleting tombstone；后续清理由 purge/恢复流程在外部 L2 锁下完成。"""
    provider_name = _validate_provider(provider)
    pid = validate_profile_id(profile_id)
    _require_not_default(pid)
    namespace = namespace_for(provider_name)
    with storage.namespace_lock(namespace):
        metadata = _load_metadata(provider_name)
        _check_expected_version(metadata, expected_version)
        record = _require_non_null(_find_profile(metadata, pid), "profile record missing")
        if record["status"] == "deleting":
            return metadata
        record["status"] = "deleting"
        record["updated_at"] = _now_iso()
        metadata["version"] = metadata["version"] + 1
        _save_metadata(provider_name, metadata)
        return metadata


def remove_profile_tombstone(
    provider: str, profile_id: str, expected_version: int
) -> dict[str, Any]:
    """按 expected_version 移除 deleting tombstone 记录（调用方须已完成目录清理）。"""
    provider_name = _validate_provider(provider)
    pid = validate_profile_id(profile_id)
    _require_not_default(pid)
    namespace = namespace_for(provider_name)
    with storage.namespace_lock(namespace):
        metadata = _load_metadata(provider_name)
        _check_expected_version(metadata, expected_version)
        record = _require_non_null(_find_profile(metadata, pid), "profile record missing")
        if record["status"] != "deleting":
            raise CleanroomException(409, "CLI_PROFILE_NOT_DELETING", "CLI 档案不在删除中")
        metadata["profiles"] = [
            item for item in metadata["profiles"] if item["profile_id"] != pid
        ]
        if metadata["default_profile_id"] == pid:
            metadata["default_profile_id"] = DEFAULT_PROFILE_ID
        metadata["version"] = metadata["version"] + 1
        _save_metadata(provider_name, metadata)
        return metadata


def mask_account(raw: str | None) -> str | None:
    """把账号标识转为不可逆推的展示掩码；不接受原生手机号/邮箱直接落盘。"""
    text = str(raw or "").strip()
    if not text:
        return None
    text = "".join(char for char in text if char.isprintable())[:128]
    if not text:
        return None
    if "@" in text:
        name, _, domain = text.partition("@")
        if not name or not domain:
            return "*" * min(len(text), 8)
        return (name[:1] + "***@" + domain)[:128]
    digits = re.sub(r"\D", "", text)
    if len(digits) >= 7:
        return f"{digits[:2]}****{digits[-2:]}"
    if len(text) <= 2:
        return "*" * len(text)
    return text[:1] + "*" * max(1, len(text) - 2) + text[-1]


def record_profile_status(
    provider: str,
    profile_id: str,
    *,
    last_status: str | None,
    masked_account: str | None = None,
    checked_at: str | None = None,
) -> dict[str, Any]:
    """内部可信状态回写（登录/登出/探测观察）；不接收任何原始凭据。"""
    provider_name = _validate_provider(provider)
    pid = validate_profile_id(profile_id)
    status_text = str(last_status or "").strip()[:64] or None
    masked = mask_account(masked_account)
    namespace = namespace_for(provider_name)
    with storage.namespace_lock(namespace):
        metadata = _load_metadata(provider_name)
        record = _find_profile(metadata, pid, allow_missing=True)
        if record is None:
            return metadata
        if record["status"] == "deleting":
            return metadata
        now = _now_iso()
        record["last_status"] = status_text
        record["last_checked_at"] = checked_at or now
        if masked is not None or masked_account is None:
            record["masked_account"] = masked
        record["updated_at"] = now
        # 状态探测/登录观察回写不递增结构性 CAS version，避免只读 status 顶掉前端后续写操作版本
        _save_metadata(provider_name, metadata)
        return metadata


# ---------------------------------------------------------------------------
# 外部 OS 门控进程身份锁（.gate + .lock JSON）
# ---------------------------------------------------------------------------


def _thread_gate_lock(gate_path: Path) -> threading.Lock:
    key = os.path.normcase(os.path.abspath(str(gate_path)))
    with _GATE_REGISTRY_LOCK:
        lock = _GATE_THREAD_LOCKS.get(key)
        if lock is None:
            lock = threading.Lock()
            _GATE_THREAD_LOCKS[key] = lock
        return lock


def _win_kernel32() -> Any:
    global _WIN_KERNEL32
    if _WIN_KERNEL32 is not None:
        return _WIN_KERNEL32
    with _WIN_KERNEL32_LOCK:
        if _WIN_KERNEL32 is None:
            import ctypes

            _WIN_KERNEL32 = ctypes.WinDLL("kernel32", use_last_error=True)
        return _WIN_KERNEL32


def _win_overlapped_type() -> Any:
    import ctypes
    from ctypes import wintypes

    class _Overlapped(ctypes.Structure):
        _fields_ = [
            ("Internal", ctypes.c_void_p),
            ("InternalHigh", ctypes.c_void_p),
            ("Offset", wintypes.DWORD),
            ("OffsetHigh", wintypes.DWORD),
            ("hEvent", wintypes.HANDLE),
        ]

    return _Overlapped


def _try_lock_fd(fd: int) -> bool:
    """尝试非阻塞获取整个文件上的排他 OS 锁；返回 False 表示被其他持有者占用。"""
    if os.name == "nt":
        import ctypes
        from ctypes import wintypes

        try:
            import msvcrt

            kernel32 = _win_kernel32()
            overlapped_type = _win_overlapped_type()
            kernel32.LockFileEx.argtypes = [
                wintypes.HANDLE,
                wintypes.DWORD,
                wintypes.DWORD,
                wintypes.DWORD,
                wintypes.DWORD,
                ctypes.c_void_p,
            ]
            kernel32.LockFileEx.restype = wintypes.BOOL
            handle = msvcrt.get_osfhandle(fd)
            overlapped = overlapped_type()
            ok = kernel32.LockFileEx(
                wintypes.HANDLE(handle),
                0x1 | 0x2,  # FAIL_IMMEDIATELY | EXCLUSIVE_LOCK
                0,
                1,
                0,
                ctypes.byref(overlapped),
            )
            if ok:
                return True
            error = ctypes.get_last_error()
            if error in (33, 32):  # ERROR_LOCK_VIOLATION / ERROR_SHARING_VIOLATION
                return False
            raise _LockUnsupportedError(f"LockFileEx failed: {error}")
        except _LockUnsupportedError:
            raise
        except OSError as exc:
            raise _LockUnsupportedError("LockFileEx 不可用") from exc

    import errno
    import fcntl

    try:
        fcntl.flock(fd, fcntl.LOCK_EX | fcntl.LOCK_NB)
        return True
    except BlockingIOError:
        return False
    except OSError as exc:
        if exc.errno in {errno.EACCES, errno.EAGAIN}:
            return False
        raise _LockUnsupportedError("flock 不可用") from exc


def _unlock_fd(fd: int) -> None:
    if os.name == "nt":
        import ctypes
        from ctypes import wintypes

        with contextlib.suppress(Exception):
            import msvcrt

            kernel32 = _win_kernel32()
            overlapped_type = _win_overlapped_type()
            kernel32.UnlockFileEx.argtypes = [
                wintypes.HANDLE,
                wintypes.DWORD,
                wintypes.DWORD,
                wintypes.DWORD,
                ctypes.c_void_p,
            ]
            kernel32.UnlockFileEx.restype = wintypes.BOOL
            handle = msvcrt.get_osfhandle(fd)
            overlapped = overlapped_type()
            kernel32.UnlockFileEx(
                wintypes.HANDLE(handle), 0, 1, 0, ctypes.byref(overlapped)
            )
        return
    with contextlib.suppress(Exception):
        import fcntl

        fcntl.flock(fd, fcntl.LOCK_UN)


@contextlib.contextmanager
def _gate_guard(gate_path: Path):
    """Layer A .gate：进程内互斥锁 + OS 非阻塞排他锁，短自旋 ≤50ms 失败关闭。"""
    lock = _thread_gate_lock(gate_path)
    deadline = time.monotonic() + _GATE_SPIN_SECONDS
    acquired = lock.acquire(timeout=_GATE_STEP_SECONDS)
    while not acquired:
        if time.monotonic() >= deadline:
            raise CleanroomException(
                409, "CLI_LOCK_BUSY", "CLI 锁正在被占用，请稍后重试"
            )
        acquired = lock.acquire(timeout=_GATE_STEP_SECONDS)
    fd: int | None = None
    held = False
    try:
        if _is_link(gate_path):
            raise CleanroomException(
                409, "CLI_LOCK_UNSAFE", "CLI 锁路径不安全，已拒绝操作"
            )
        try:
            fd = os.open(str(gate_path), os.O_CREAT | os.O_RDWR, 0o600)
        except OSError as exc:
            raise CleanroomException(
                409, "CLI_LOCK_UNAVAILABLE", "CLI 锁暂时不可用，已拒绝操作"
            ) from exc
        if _is_link(gate_path):
            raise CleanroomException(
                409, "CLI_LOCK_UNSAFE", "CLI 锁路径不安全，已拒绝操作"
            )
        while True:
            try:
                if _try_lock_fd(fd):
                    held = True
                    break
            except _LockUnsupportedError as exc:
                raise CleanroomException(
                    409, "CLI_LOCK_UNSUPPORTED", "当前文件系统不支持 CLI 锁，已拒绝操作"
                ) from exc
            if time.monotonic() >= deadline:
                raise CleanroomException(
                    409, "CLI_LOCK_BUSY", "CLI 锁正在被占用，请稍后重试"
                )
            time.sleep(_GATE_STEP_SECONDS)
        yield
    finally:
        if fd is not None:
            if held:
                _unlock_fd(fd)
            with contextlib.suppress(OSError):
                os.close(fd)
        lock.release()


def _read_lock_record(lock_path: Path) -> tuple[bool, dict[str, Any] | None]:
    """仅在持 .gate 时读取 .lock；损坏 JSON 返回 (True, None) 交由接管流程识别。"""
    if _is_link(lock_path):
        raise CleanroomException(
            409, "CLI_LOCK_UNSAFE", "CLI 锁路径不安全，已拒绝操作"
        )
    try:
        raw = lock_path.read_text(encoding="utf-8")
    except FileNotFoundError:
        return False, None
    except OSError:
        return True, None
    try:
        payload = json.loads(raw)
    except (TypeError, ValueError):
        return True, None
    if not isinstance(payload, dict):
        return True, None
    token = payload.get("owner_token")
    if not isinstance(token, str) or not token:
        return True, None
    return True, payload


def _write_lock_record(lock_path: Path, record: dict[str, Any]) -> None:
    if _is_link(lock_path):
        raise CleanroomException(
            409, "CLI_LOCK_UNSAFE", "CLI 锁路径不安全，已拒绝操作"
        )
    temporary = lock_path.with_name(
        f"{lock_path.name}.{record['owner_token']}.tmp"
    )
    try:
        with temporary.open("x", encoding="utf-8", newline="\n") as handle:
            json.dump(record, handle, ensure_ascii=False, indent=1, sort_keys=True)
            handle.flush()
            os.fsync(handle.fileno())
        if _is_link(lock_path):
            raise CleanroomException(
                409, "CLI_LOCK_UNSAFE", "CLI 锁路径不安全，已拒绝操作"
            )
        os.replace(temporary, lock_path)
    except BaseException:
        with contextlib.suppress(OSError):
            temporary.unlink(missing_ok=True)
        raise


def _windows_process_identity(pid: int) -> tuple[bool, int | None]:
    try:
        import ctypes
        from ctypes import wintypes

        kernel32 = _win_kernel32()
        kernel32.CloseHandle.argtypes = [wintypes.HANDLE]
        kernel32.CloseHandle.restype = wintypes.BOOL
        kernel32.OpenProcess.argtypes = [
            wintypes.DWORD,
            wintypes.BOOL,
            wintypes.DWORD,
        ]
        kernel32.OpenProcess.restype = wintypes.HANDLE
        handle = kernel32.OpenProcess(0x1000, False, int(pid))
        if not handle:
            error = ctypes.get_last_error()
            if error == 87:  # ERROR_INVALID_PARAMETER：进程不存在
                return False, None
            if pid == os.getpid():
                return True, None
            # 权限不足或未知错误时无法证明进程已退出，保守判活
            return True, None
        try:

            class _FileTime(ctypes.Structure):
                _fields_ = [
                    ("dwLowDateTime", wintypes.DWORD),
                    ("dwHighDateTime", wintypes.DWORD),
                ]

            creation = _FileTime()
            exited = _FileTime()
            kernel = _FileTime()
            user = _FileTime()
            kernel32.GetProcessTimes.argtypes = [
                wintypes.HANDLE,
                ctypes.c_void_p,
                ctypes.c_void_p,
                ctypes.c_void_p,
                ctypes.c_void_p,
            ]
            kernel32.GetProcessTimes.restype = wintypes.BOOL
            ok = kernel32.GetProcessTimes(
                handle,
                ctypes.byref(creation),
                ctypes.byref(exited),
                ctypes.byref(kernel),
                ctypes.byref(user),
            )
            if not ok:
                return True, None
            ticks = (int(creation.dwHighDateTime) << 32) | int(
                creation.dwLowDateTime
            )
            return True, ticks * 100
        finally:
            kernel32.CloseHandle(handle)
    except Exception:
        return True, None


def _linux_process_identity(pid: int) -> tuple[bool, int | None]:
    try:
        text = Path(f"/proc/{pid}/stat").read_text(encoding="utf-8")
    except FileNotFoundError:
        return False, None
    except OSError:
        try:
            os.kill(pid, 0)
        except ProcessLookupError:
            return False, None
        except PermissionError:
            return True, None
        except OSError:
            return False, None
        return True, None
    try:
        rest = text.rsplit(")", 1)[1].split()
        state = rest[0]
        start_ticks = int(rest[19])
    except (IndexError, ValueError):
        return True, None
    if state in {"Z", "X", "x"}:
        return False, None
    try:
        clock_ticks = int(os.sysconf("SC_CLK_TCK"))
    except (ValueError, OSError, AttributeError):
        clock_ticks = 100
    if clock_ticks <= 0:
        clock_ticks = 100
    return True, (start_ticks * 1_000_000_000) // clock_ticks


def _darwin_process_identity(pid: int) -> tuple[bool, int | None]:
    try:
        os.kill(pid, 0)
    except ProcessLookupError:
        return False, None
    except PermissionError:
        pass
    except OSError:
        return False, None
    try:
        env = dict(os.environ)
        env["LC_ALL"] = "C"
        proc = subprocess.run(  # noqa: S603  # 仅以参数列表调用受控本地工具，不启用 shell 解析
            ["ps", "-p", str(pid), "-o", "state=,lstart="],  # noqa: S607  # 调用系统 PATH 中的受控本地工具，不启用 shell 解析
            capture_output=True,
            text=True,
            encoding="utf-8",
            errors="replace",
            timeout=2.0,
            env=env,
            check=False,
        )
    except (OSError, subprocess.SubprocessError):
        return True, None
    line = (proc.stdout or "").strip()
    if proc.returncode != 0 or not line:
        try:
            os.kill(pid, 0)
        except ProcessLookupError:
            return False, None
        except OSError:
            return False, None
        return True, None
    parts = line.split(None, 1)
    state = parts[0] if parts else ""
    if state.startswith("Z"):
        return False, None
    if len(parts) < 2:
        return True, None
    try:
        dt = datetime.strptime(parts[1].strip(), "%a %b %d %H:%M:%S %Y")
    except ValueError:
        return True, None
    return True, int(dt.timestamp() * 1_000_000_000)


def _darwin_boot_id() -> str:
    try:
        proc = subprocess.run(
            ["sysctl", "-n", "kern.boottime"],  # noqa: S607  # 调用系统 PATH 中的受控本地工具，不启用 shell 解析
            capture_output=True,
            text=True,
            encoding="utf-8",
            errors="replace",
            timeout=2.0,
            check=False,
        )
    except (OSError, subprocess.SubprocessError):
        return ""
    if proc.returncode != 0:
        return ""
    text = (proc.stdout or "").strip()
    sec_match = re.search(r"sec\s*=\s*(\d+)", text)
    if not sec_match:
        return ""
    usec_match = re.search(r"usec\s*=\s*(\d+)", text)
    usec = usec_match.group(1) if usec_match else "0"
    return f"darwin:{sec_match.group(1)}:{usec}"


def _process_identity(pid: int) -> tuple[bool, int | None]:
    """返回 (进程是否存活, 创建时间纳秒)；无法确认身份时保守视为存活。"""
    if pid <= 0:
        return False, None
    if os.name == "nt":
        return _windows_process_identity(pid)
    if sys.platform.startswith("linux"):
        return _linux_process_identity(pid)
    if sys.platform == "darwin":
        return _darwin_process_identity(pid)
    try:
        os.kill(pid, 0)
    except ProcessLookupError:
        return False, None
    except PermissionError:
        return True, None
    except OSError:
        return False, None
    return True, None


def _self_process_create_time_ns() -> int | None:
    try:
        _exists, created = _process_identity(os.getpid())
        return created
    except Exception:
        return None


def _boot_id() -> str:
    if os.name == "nt":
        try:
            import ctypes

            kernel32 = _win_kernel32()
            kernel32.GetTickCount64.argtypes = []
            kernel32.GetTickCount64.restype = ctypes.c_ulonglong
            uptime_ms = int(kernel32.GetTickCount64())
            boot_ms = int(time.time() * 1000) - uptime_ms
            return f"win:{boot_ms}"
        except Exception:
            return ""
    if sys.platform == "darwin":
        return _darwin_boot_id()
    try:
        return Path("/proc/sys/kernel/random/boot_id").read_text(
            encoding="utf-8"
        ).strip()
    except OSError:
        return ""


def _same_boot(recorded: Any, current: str) -> bool:
    if not isinstance(recorded, str) or not recorded or not current:
        return True
    if recorded == current:
        return True
    if recorded.startswith("win:") and current.startswith("win:"):
        try:
            return abs(int(recorded[4:]) - int(current[4:])) <= 120_000
        except ValueError:
            return False
    return False


def _held_record_alive(record: dict[str, Any] | None) -> bool:
    """判断 .lock 中登记的进程身份是否仍存活（含 PID 复用与启动锚点校验）。"""
    if not isinstance(record, dict):
        return False
    try:
        pid = int(record.get("pid") or 0)
    except (TypeError, ValueError):
        return False
    if pid <= 0:
        return False
    exists, current_created = _process_identity(pid)
    if not exists:
        return False
    if not _same_boot(record.get("boot_id"), _boot_id()):
        return False
    recorded_created = record.get("process_create_time_ns")
    if recorded_created is not None:
        try:
            recorded_int = int(recorded_created)
        except (TypeError, ValueError):
            return False
        if current_created is not None:
            return recorded_int == current_created
        # 进程存在但当前无法读取创建时间：无法证明 PID 复用，保守判活
        return True
    return True


def _ensure_lock_dir(provider: str, *, provider_level: bool) -> Path:
    root = storage.data_root()
    provider_name = _validate_provider(provider)
    parts = (
        ("cli_tools", provider_name, ".locks")
        if provider_level
        else ("cli_profiles", provider_name, ".locks")
    )
    try:
        return _ensure_within_root(root, parts)
    except OSError as exc:
        raise CleanroomException(
            409, "CLI_LOCK_UNSAFE", "CLI 锁路径不安全，已拒绝操作"
        ) from exc


def _validate_lock_scope(scope: str | None) -> str | None:
    if scope is None:
        return None
    text = str(scope).strip()
    if not _LOCK_SCOPE_PATTERN.fullmatch(text):
        raise CleanroomException(400, "CLI_LOCK_SCOPE_INVALID", "CLI 锁作用域标识不合法")
    return text


def provider_lock_paths(
    provider: str, *, scope: str | None = None
) -> tuple[Path, Path]:
    """L1 锁路径：``<data_root>/cli_tools/<provider>/.locks/provider[_<scope>].{lock,gate}``。"""
    directory = _ensure_lock_dir(provider, provider_level=True)
    clean_scope = _validate_lock_scope(scope)
    stem = f"provider_{clean_scope}" if clean_scope else "provider"
    return directory / f"{stem}.lock", directory / f"{stem}.gate"


def profile_lock_paths(provider: str, profile_id: str) -> tuple[Path, Path]:
    """L2 锁路径：``<data_root>/cli_profiles/<provider>/.locks/<id>.{lock,gate}``。"""
    pid = validate_profile_id(profile_id)
    directory = _ensure_lock_dir(provider, provider_level=False)
    return directory / f"{pid}.lock", directory / f"{pid}.gate"


def canvas_lock_paths(
    provider: str, profile_id: str, project_id: str
) -> tuple[Path, Path]:
    """短时画布映射锁路径：按「档案 × 项目」粒度隔离。"""
    pid = validate_profile_id(profile_id)
    proj = _validate_project_id(project_id)
    digest = hashlib.sha256(proj.encode("utf-8")).hexdigest()[:8]
    directory = _ensure_lock_dir(provider, provider_level=False)
    stem = f"canvas_{pid}_{digest}"
    return directory / f"{stem}.lock", directory / f"{stem}.gate"


class LockLease:
    """外部锁的已持有句柄；心跳/释放均先持 .gate 并按 owner_token 校验归属。"""

    def __init__(
        self,
        lock_path: Path,
        gate_path: Path,
        owner_token: str,
        record: dict[str, Any],
    ) -> None:
        self.lock_path = lock_path
        self.gate_path = gate_path
        self.owner_token = owner_token
        self.op = record.get("op")
        self.profile_id = record.get("profile_id")
        self.actor_hash = record.get("actor_hash")
        self.started_at = record.get("started_at")
        self.heartbeat_ttl_sec = record.get("heartbeat_ttl_sec")
        self.hard_timeout_sec = record.get("hard_timeout_sec")
        self._released = False
        self._state_lock = threading.Lock()

    @property
    def released(self) -> bool:
        return self._released

    def heartbeat(self) -> bool:
        """在持 .gate 且 owner_token 匹配时刷新心跳；绝不覆盖他人记录。"""
        with self._state_lock:
            if self._released:
                return False
        for attempt in range(3):
            try:
                with _gate_guard(self.gate_path):
                    exists, record = _read_lock_record(self.lock_path)
                    if not exists:
                        return False
                    if record is None or record.get("owner_token") != self.owner_token:
                        return False
                    record["heartbeat_at"] = _now_iso()
                    _write_lock_record(self.lock_path, record)
                    return True
            except CleanroomException as exc:
                if exc.code == "CLI_LOCK_BUSY" and attempt < 2:
                    time.sleep(0.01)
                    continue
                return False
            except OSError:
                return False
        return False

    def release(self) -> bool:
        """仅当 .lock 的 owner_token 为自有令牌时删除记录；否则绝不误删。"""
        with self._state_lock:
            if self._released:
                return True
        try:
            with _gate_guard(self.gate_path):
                exists, record = _read_lock_record(self.lock_path)
                if not exists:
                    with self._state_lock:
                        self._released = True
                    return True
                if record is None or record.get("owner_token") != self.owner_token:
                    return False
                if _is_link(self.lock_path):
                    return False
                try:
                    self.lock_path.unlink()
                except FileNotFoundError:
                    pass
                except OSError:
                    return False
        except (OSError, CleanroomException):
            return False
        with self._state_lock:
            self._released = True
        return True


def acquire_lock(
    lock_path: Path,
    gate_path: Path,
    *,
    op: str,
    profile_id: str | None = None,
    actor_hash: str | None = None,
    heartbeat_ttl_sec: int = _HEARTBEAT_TTL_SEC,
    hard_timeout_sec: int = _DEFAULT_HARD_TIMEOUT_SEC,
    non_blocking: bool = False,
) -> LockLease | None:
    """获取外部 OS 门控锁；alive 持有者绝不接管，陈旧/损坏记录在 .gate 内原子接管。"""
    operation = str(op or "").strip()[:64] or "operation"
    if profile_id is not None:
        profile_id = validate_profile_id(profile_id)
    token = secrets.token_hex(16)
    now = _now_iso()
    record = {
        "owner_token": token,
        "pid": os.getpid(),
        "process_create_time_ns": _self_process_create_time_ns(),
        "boot_id": _boot_id(),
        "op": operation,
        "profile_id": profile_id,
        "actor_hash": actor_hash,
        "started_at": now,
        "heartbeat_at": now,
        "heartbeat_ttl_sec": int(heartbeat_ttl_sec),
        "hard_timeout_sec": int(hard_timeout_sec),
    }
    try:
        with _gate_guard(gate_path):
            exists, existing = _read_lock_record(lock_path)
            if exists and _held_record_alive(existing):
                if non_blocking:
                    return None
                raise CleanroomException(
                    409,
                    "CLI_LOCK_HOLDER_ALIVE",
                    "CLI 操作仍由存活的进程持有，未接管锁",
                )
            _write_lock_record(lock_path, record)
            exists_after, written = _read_lock_record(lock_path)
            if (
                not exists_after
                or written is None
                or written.get("owner_token") != token
            ):
                if non_blocking:
                    return None
                raise CleanroomException(
                    409, "CLI_LOCK_BUSY", "CLI 锁写入校验未通过，请稍后重试"
                )
    except CleanroomException as exc:
        if non_blocking and exc.code in {
            "CLI_LOCK_BUSY",
            "CLI_LOCK_UNSUPPORTED",
            "CLI_LOCK_UNAVAILABLE",
        }:
            return None
        raise
    return LockLease(lock_path, gate_path, token, record)


def is_lock_held_alive(lock_path: Path, gate_path: Path) -> bool:
    """只读检查锁是否由存活进程持有；绝不写入或删除 .lock，避免并发探活假冲突。"""
    if not lock_path.exists() and not _is_link(lock_path):
        return False
    try:
        with _gate_guard(gate_path):
            exists, existing = _read_lock_record(lock_path)
            return exists and _held_record_alive(existing)
    except CleanroomException as exc:
        return exc.code in {"CLI_LOCK_BUSY", "CLI_LOCK_UNAVAILABLE", "CLI_LOCK_UNSUPPORTED", "CLI_LOCK_UNSAFE"}


def is_provider_lock_held(provider: str, *, scope: str | None = None) -> bool:
    """只读判断指定 provider（及可选作用域）的 L1 安装/升级锁是否被存活进程持有。"""
    lock_path, gate_path = provider_lock_paths(provider, scope=scope)
    if not lock_path.exists() and not _is_link(lock_path):
        return False
    return is_lock_held_alive(lock_path, gate_path)


def acquire_provider_lock(
    provider: str,
    *,
    op: str,
    scope: str | None = None,
    actor_hash: str | None = None,
    heartbeat_ttl_sec: int = _HEARTBEAT_TTL_SEC,
    hard_timeout_sec: int = _DEFAULT_HARD_TIMEOUT_SEC,
) -> LockLease:
    lock_path, gate_path = provider_lock_paths(provider, scope=scope)
    lease = acquire_lock(
        lock_path,
        gate_path,
        op=op,
        actor_hash=actor_hash,
        heartbeat_ttl_sec=heartbeat_ttl_sec,
        hard_timeout_sec=hard_timeout_sec,
    )
    return _require_non_null(lease, "cli lease missing")


def try_acquire_provider_lock(
    provider: str,
    *,
    op: str,
    scope: str | None = None,
    hard_timeout_sec: int = _DEFAULT_HARD_TIMEOUT_SEC,
) -> LockLease | None:
    lock_path, gate_path = provider_lock_paths(provider, scope=scope)
    return acquire_lock(
        lock_path,
        gate_path,
        op=op,
        hard_timeout_sec=hard_timeout_sec,
        non_blocking=True,
    )


def acquire_profile_lock(
    provider: str,
    profile_id: str,
    *,
    op: str,
    actor_hash: str | None = None,
    heartbeat_ttl_sec: int = _HEARTBEAT_TTL_SEC,
    hard_timeout_sec: int = _DEFAULT_HARD_TIMEOUT_SEC,
) -> LockLease:
    lock_path, gate_path = profile_lock_paths(provider, profile_id)
    lease = acquire_lock(
        lock_path,
        gate_path,
        op=op,
        profile_id=profile_id,
        actor_hash=actor_hash,
        heartbeat_ttl_sec=heartbeat_ttl_sec,
        hard_timeout_sec=hard_timeout_sec,
    )
    return _require_non_null(lease, "cli lease missing")


def try_acquire_profile_lock(
    provider: str,
    profile_id: str,
    *,
    op: str,
    hard_timeout_sec: int = _DEFAULT_HARD_TIMEOUT_SEC,
) -> LockLease | None:
    lock_path, gate_path = profile_lock_paths(provider, profile_id)
    return acquire_lock(
        lock_path,
        gate_path,
        op=op,
        profile_id=profile_id,
        hard_timeout_sec=hard_timeout_sec,
        non_blocking=True,
    )


# ---------------------------------------------------------------------------
# tombstone 清理与启动恢复
# ---------------------------------------------------------------------------


def _purge_profile_locked(provider: str, profile_id: str) -> bool:
    """在已持外部 L2 锁时清目录并以 L3 CAS 移除 tombstone；任何失败保留 tombstone。"""
    root = storage.data_root()
    provider_name = _validate_provider(provider)
    pid = validate_profile_id(profile_id)
    if pid == DEFAULT_PROFILE_ID:
        return False
    try:
        # 逐级检查已存在路径不含链接/重解析点
        current = root
        for part in ("cli_profiles", provider_name, pid):
            current = current / part
            if _is_link(current):
                return False
        if current.exists() and not current.is_dir():
            return False
        if current.exists():
            profiles_path = (root / "cli_profiles" / provider_name).resolve()
            resolved = current.resolve()
            if not resolved.is_relative_to(profiles_path) or resolved == profiles_path:
                return False
            shutil.rmtree(resolved)
    except OSError:
        return False
    namespace = namespace_for(provider_name)
    with storage.namespace_lock(namespace):
        metadata = _load_metadata(provider_name)
        record = _find_profile(metadata, pid, allow_missing=True)
        if record is None:
            return True
        if record["status"] != "deleting":
            return False
        metadata["profiles"] = [
            item for item in metadata["profiles"] if item["profile_id"] != pid
        ]
        if metadata["default_profile_id"] == pid:
            metadata["default_profile_id"] = DEFAULT_PROFILE_ID
        metadata["version"] = metadata["version"] + 1
        _save_metadata(provider_name, metadata)
    return True


def _attempt_purge_profile(provider: str, profile_id: str) -> bool:
    """非阻塞获取外部 L2 锁后清理 tombstone；锁被存活持有者占用时返回 False。"""
    try:
        lease = try_acquire_profile_lock(provider, profile_id, op="profile_delete")
    except CleanroomException:
        return False
    if lease is None:
        return False
    try:
        return _purge_profile_locked(provider, profile_id)
    finally:
        lease.release()


def delete_profile(
    provider: str, profile_id: str, expected_version: int
) -> dict[str, Any]:
    """严守锁序：先占外部 L2 锁 → L3 标记 deleting → rmtree → L3 移除 tombstone → 释 L2。"""
    provider_name = _validate_provider(provider)
    pid = validate_profile_id(profile_id)
    _require_not_default(pid)
    try:
        lease = acquire_profile_lock(provider_name, pid, op="profile_delete")
    except CleanroomException as exc:
        if exc.code in {"CLI_LOCK_HOLDER_ALIVE", "CLI_LOCK_BUSY"}:
            raise CleanroomException(
                409, "CLI_PROFILE_BUSY", "CLI 档案正有操作进行中，无法删除"
            ) from None
        raise
    try:
        namespace = namespace_for(provider_name)
        with storage.namespace_lock(namespace):
            metadata = _load_metadata(provider_name)
            _check_expected_version(metadata, expected_version)
            record = _require_non_null(_find_profile(metadata, pid), "profile record missing")
            if record["status"] != "deleting":
                record["status"] = "deleting"
                record["updated_at"] = _now_iso()
                metadata["version"] = metadata["version"] + 1
                _save_metadata(provider_name, metadata)
        if not _purge_profile_locked(provider_name, pid):
            raise CleanroomException(
                503,
                "CLI_PROFILE_DELETE_INCOMPLETE",
                "CLI 档案目录清理未完成，已保留删除状态供重试",
            )
        return read_metadata(provider_name)
    finally:
        lease.release()


def _tree_has_entries(path: Path) -> bool:
    """判断目录树内是否含任何文件/链接/特殊条目；不可读时保守视为非空。"""
    stack = [path]
    while stack:
        current = stack.pop()
        try:
            entries = list(os.scandir(current))
        except OSError:
            return True
        for entry in entries:
            try:
                if entry.is_symlink():
                    return True
                if entry.is_dir(follow_symlinks=False):
                    stack.append(Path(entry.path))
                else:
                    return True
            except OSError:
                return True
    return False


def _clean_orphan_dirs_locked(provider: str, warnings: list[dict[str, Any]]) -> None:
    """在 L3 锁内清理未知零文件空目录；非空未知目录保留并仅返回告警码。"""
    provider_name = _validate_provider(provider)
    metadata = _load_metadata(provider_name)
    known = {item["profile_id"] for item in metadata["profiles"]}
    root = profiles_root(provider_name)
    if not root.exists():
        return
    if _is_link(root):
        warnings.append({"code": "CLI_PROFILE_PATH_UNSAFE"})
        return
    resolved_root = root.resolve()
    try:
        entries = sorted(root.iterdir(), key=lambda item: item.name)
    except OSError:
        warnings.append({"code": "CLI_PROFILE_RECOVERY_FAILED"})
        return
    for entry in entries:
        name = entry.name
        if name in {".locks", DEFAULT_PROFILE_ID} or name in known:
            continue
        if _is_link(entry):
            warnings.append({"code": "CLI_PROFILE_PATH_UNSAFE", "profile_id": name})
            continue
        try:
            if not entry.is_dir():
                continue
            resolved = entry.resolve()
            if not resolved.is_relative_to(resolved_root) or resolved == resolved_root:
                warnings.append(
                    {"code": "CLI_PROFILE_PATH_UNSAFE", "profile_id": name}
                )
                continue
            if _tree_has_entries(entry):
                warnings.append(
                    {"code": "CLI_PROFILE_ORPHAN_DIR", "profile_id": name}
                )
                continue
            shutil.rmtree(resolved)
        except OSError:
            warnings.append(
                {"code": "CLI_PROFILE_DELETE_FAILED", "profile_id": name}
            )


def recover_profiles_on_startup(provider: str) -> dict[str, Any]:
    """启动恢复：清理 deleting tombstone 与未知空孤儿目录，返回不含绝对路径的告警。"""
    provider_name = _validate_provider(provider)
    warnings: list[dict[str, Any]] = []
    namespace = namespace_for(provider_name)
    try:
        with storage.namespace_lock(namespace):
            metadata = _load_metadata(provider_name)
            deleting = [
                item["profile_id"]
                for item in metadata["profiles"]
                if item["status"] == "deleting"
            ]
    except CleanroomException:
        return {
            "provider": provider_name,
            "warnings": [{"code": "CLI_PROFILE_CONFIG_INVALID"}],
            "ok": True,
        }
    for pid in deleting:
        try:
            lease = try_acquire_profile_lock(
                provider_name, pid, op="profile_recover", hard_timeout_sec=60
            )
        except CleanroomException:
            lease = None
        if lease is None:
            warnings.append({"code": "CLI_PROFILE_DELETE_DEFERRED", "profile_id": pid})
            continue
        try:
            if not _purge_profile_locked(provider_name, pid):
                warnings.append(
                    {"code": "CLI_PROFILE_DELETE_FAILED", "profile_id": pid}
                )
        except (OSError, CleanroomException):
            warnings.append(
                {"code": "CLI_PROFILE_DELETE_FAILED", "profile_id": pid}
            )
        finally:
            lease.release()
    try:
        with storage.namespace_lock(namespace):
            _clean_orphan_dirs_locked(provider_name, warnings)
    except (OSError, CleanroomException):
        warnings.append({"code": "CLI_PROFILE_RECOVERY_FAILED"})
    return {"provider": provider_name, "warnings": warnings, "ok": True}


# 兼容更短的操作别名，供路由层/测试按设计表直接引用。
rename = rename_profile
set_default = set_default_profile
mark_deleting = mark_profile_deleting
remove_tombstone = remove_profile_tombstone