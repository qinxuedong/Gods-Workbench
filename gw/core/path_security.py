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

"""跨平台路径规范化、系统目录拒绝清单、重解析点校验与路径重叠检测。"""

from __future__ import annotations

import hashlib
import ntpath
import os
import re
import stat
import unicodedata
from collections.abc import Iterable, Iterator
from pathlib import Path

from gw.core.errors import CleanroomException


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
    """生成跨命名空间一致的物理路径比较键。

    Windows 盘符与 UNC 路径在大小写不敏感文件系统上比较，使用 normcase
    与 casefold；POSIX 路径在大小写敏感文件系统上保留大小写（仅 NFC
    归一与 normpath），避免把 `/Volumes/Assets` 与 `/Volumes/assets`
    这类大小写不同的不同目录误判为同一物理位置。
    """
    normalized = normalize_directory_path(raw_path)
    if ntpath.splitdrive(normalized)[0]:
        return ntpath.normcase(normalized).casefold()
    return normalized

# 系统目录拒绝清单：不允许自动授权为资源文件夹的路径类别。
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
    """按系统目录拒绝清单对原始输入做纯词法判定。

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

def _path_overlaps_any(target: Path, protected_roots: Iterable[Path]) -> bool:
    """检查目标路径是否与任意受保护目录相等或互为父子路径。"""
    return any(_paths_overlap_or_nest(target, root) for root in protected_roots)

def _assert_not_symlink_or_reparse(
    path: Path,
    *,
    code: str,
    message: str,
) -> os.stat_result:
    """通过 `lstat` 拒绝符号链接与 Windows 重解析点。"""
    try:
        info = os.lstat(path)
    except OSError as exc:
        raise CleanroomException(404, "ASSET_FILE_MISSING", message) from exc
    if stat.S_ISLNK(info.st_mode) or _is_reparse_point_info(info):
        raise CleanroomException(403, code, message)
    return info
