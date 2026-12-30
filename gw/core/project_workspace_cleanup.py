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

"""项目专有媒体安全清理围栏与工作区根回查。"""

from __future__ import annotations

import contextlib
import os
import re
import stat
from collections.abc import Iterable
from pathlib import Path
from typing import Any

from gw.core.errors import CleanroomException
from gw.core.path_security import (
    _check_no_reparse_in_chain,
    _is_reparse_point_info,
    _path_overlaps_any,
)
from gw.core.project_workspace_paths import (
    PROJECT_MEDIA_PREFIX,
    PROJECT_WORKSPACE_BUCKETS,
    _is_absolute_projects_root_path,
    _validate_frozen_project_dir_segment,
    assert_no_project_workspace_conflict,
    get_effective_projects_root,
    sanitize_project_dir_name,
    validate_projects_root,
)
from gw.core.storage_paths import allowed_roots


def _resolve_custom_cleanup_root(raw_bound: str) -> Path | None:
    """校验并解析自定义项目目录用于安全清理，不存在时返回 None。"""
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
        return None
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
        return validate_projects_root(str(candidate), allow_create=False, check_writable=False)
    except CleanroomException as exc:
        raise CleanroomException(
            400, "PROJECT_CLEANUP_PATH_UNSAFE", f"项目物理目录未通过安全围栏校验：{exc.message}"
        ) from exc


def _resolve_default_cleanup_root(effective_root: Path, dir_name: str) -> Path | None:
    """校验并解析默认项目媒体根下的项目子目录用于安全清理。"""
    _check_no_reparse_in_chain(effective_root, code="PROJECT_CLEANUP_SYMLINK_BLOCKED")
    candidate = effective_root / dir_name
    try:
        info = os.lstat(candidate)
    except FileNotFoundError:
        return None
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
    return resolved_project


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
        resolved_custom = _resolve_custom_cleanup_root(raw_bound)
        return resolved_custom, effective_root, logical_dir_name

    if effective_root is None:
        effective_root = get_effective_projects_root()
    dir_name = (
        _validate_frozen_project_dir_segment(raw_bound)
        if raw_bound
        else logical_dir_name
    )
    resolved_project = _resolve_default_cleanup_root(effective_root, dir_name)
    return resolved_project, effective_root, dir_name


def _scan_cleanup_bucket_dir(
    current_dir: Path,
    resolved_bucket: Path,
    bucket: str,
    *,
    project_root: Path,
    logical_dir_name: str,
    protected_public_roots: list[Path],
    sibling_dirs: list[Path],
    files_to_delete: list[tuple[Path, str, str, int]],
    subdirs_to_prune: list[Path],
) -> None:
    """递归预检项目桶目录，发现符号链接、重解析点或重叠路径立即中止。"""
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
                400, "PROJECT_CLEANUP_PATH_UNSAFE", f"检测到项目桶 {bucket} 内条目越界，已拒绝清理"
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
            _scan_cleanup_bucket_dir(
                entry_path,
                resolved_bucket,
                bucket,
                project_root=project_root,
                logical_dir_name=logical_dir_name,
                protected_public_roots=protected_public_roots,
                sibling_dirs=sibling_dirs,
                files_to_delete=files_to_delete,
                subdirs_to_prune=subdirs_to_prune,
            )
            subdirs_to_prune.append(entry_path)
        elif stat.S_ISREG(st.st_mode):
            rel_in_project = resolved_entry.relative_to(project_root).as_posix()
            logical_relpath = f"{PROJECT_MEDIA_PREFIX}/{logical_dir_name}/{rel_in_project}"
            files_to_delete.append((entry_path, rel_in_project, logical_relpath, int(st.st_size)))
        else:
            raise CleanroomException(
                400, "PROJECT_CLEANUP_PATH_UNSAFE", f"项目桶 {bucket} 内包含非常规文件类型，已拒绝清理"
            )


def _collect_cleanup_targets(
    project_root: Path,
    logical_dir_name: str,
    protected_public_roots: list[Path],
    sibling_dirs: list[Path],
) -> tuple[list[tuple[Path, str, str, int]], list[Path]]:
    """Fail-Fast 预检 5 标准桶并收集待删文件与待裁剪子目录。"""
    files_to_delete: list[tuple[Path, str, str, int]] = []
    subdirs_to_prune: list[Path] = []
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
        _scan_cleanup_bucket_dir(
            bucket_path,
            resolved_bucket,
            bucket,
            project_root=project_root,
            logical_dir_name=logical_dir_name,
            protected_public_roots=protected_public_roots,
            sibling_dirs=sibling_dirs,
            files_to_delete=files_to_delete,
            subdirs_to_prune=subdirs_to_prune,
        )
    return files_to_delete, subdirs_to_prune


def _execute_cleanup_deletions(
    project_root: Path,
    files_to_delete: list[tuple[Path, str, str, int]],
    subdirs_to_prune: list[Path],
) -> dict[str, Any]:
    """执行受控删除并汇总统计，不吞错且脱敏记录失败条目。"""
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

    files_to_delete, subdirs_to_prune = _collect_cleanup_targets(
        project_root, logical_dir_name, protected_public_roots, sibling_dirs
    )
    return _execute_cleanup_deletions(project_root, files_to_delete, subdirs_to_prune)
