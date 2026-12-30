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

"""项目根目录校验、目录名清洗、公共资产根防重叠与工作区分桶初始化。"""

from __future__ import annotations

import contextlib
import hashlib
import ntpath
import os
import re
import stat
import tempfile
import unicodedata
from collections.abc import Iterable
from pathlib import Path

from gw.core.errors import CleanroomException
from gw.core.json_state import data_root, load_with_status
from gw.core.path_security import (
    _check_no_reparse_in_chain,
    _checked_relative_dir,
    _is_reparse_point_info,
    _normalize_overlap_compare_path,
    _paths_overlap_or_nest,
    describe_resource_folder_rejection,
)
from gw.core.storage_paths import allowed_roots


#: 项目独立物理工作区 5 个标准阶段子目录（双层项目工作区架构）。
PROJECT_WORKSPACE_BUCKETS: tuple[str, ...] = (
    "01_script",
    "02_references",
    "03_animatic",
    "04_clips",
    "05_exports",
)

_PROJECT_WORKSPACE_BUCKET_SET = frozenset(PROJECT_WORKSPACE_BUCKETS)

#: 支持按分集子目录（EPxx）二级分桶的阶段目录。
EPISODE_SCOPED_BUCKETS: frozenset[str] = frozenset(
    {"01_script", "03_animatic", "04_clips", "05_exports"}
)

#: 项目分桶产物逻辑相对路径前缀（与旧 media_output / registry_uploads 解耦）。
PROJECT_MEDIA_PREFIX = "projects_root"

#: 项目工作区相对路径根类型标识。
PATH_ROOT_TYPE_PROJECT_WORKSPACE = "project_workspace"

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

def validate_projects_root(
    raw_path: str,
    *,
    allow_create: bool = True,
    check_writable: bool = True,
) -> Path:
    """校验项目媒体根路径（Projects Root）合法性与写权限。

    硬约束：
    - 必须是绝对路径且不含 `..` 穿越段；
    - 拒绝系统关键目录、盘符根、文件系统根与用户配置根（复用系统目录词法拒绝清单）；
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
            raise CleanroomException(400, "INVALID_PROJECTS_ROOT", "父目录不允许为符号链接或重解析点") from None
        if not stat.S_ISDIR(parent_info.st_mode):
            raise CleanroomException(400, "INVALID_PROJECTS_ROOT", "上级路径不是有效目录") from None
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
