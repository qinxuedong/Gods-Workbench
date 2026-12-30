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

"""项目工作区 ZIP 归档打包与离线导入目录强校验。"""

from __future__ import annotations

import contextlib
import json
import os
import stat
import threading
import zipfile
from collections.abc import Iterable, Mapping
from pathlib import Path
from typing import Any

from gw.core.errors import CleanroomException
from gw.core.json_state import data_root, namespace_lock
from gw.core.path_security import (
    _assert_not_symlink_or_reparse,
    _check_no_reparse_in_chain,
    _is_reparse_point_info,
    _paths_overlap_or_nest,
    _validate_safe_segment,
)
from gw.core.project_manifest import (
    PROJECT_MANIFEST_FILENAME,
    read_project_manifest,
    validate_project_manifest,
)
from gw.core.project_media_paths import normalize_project_workspace_relpath
from gw.core.project_workspace_paths import (
    PROJECT_WORKSPACE_BUCKETS,
    _is_absolute_projects_root_path,
    get_effective_projects_root,
)
from gw.core.runtime_backup import _sha256


def project_archives_root() -> Path:
    """返回受管项目归档包根目录 `<data_root>/archives/`。"""
    root = data_root().expanduser().resolve(strict=False)
    archives_dir = root / "archives"
    _check_no_reparse_in_chain(archives_dir, code="OUTPUT_PATH_NOT_ALLOWED")
    archives_dir.mkdir(parents=True, exist_ok=True)
    return archives_dir.resolve(strict=True)

def resolve_project_archive_destination(destination_dir: str | None = None) -> Path:
    """校验并返回项目归档输出目录，严禁写入受管 `archives/` 之外的任意宿主机路径。"""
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
    """校验归档 ZIP 成员路径为安全的 POSIX 相对路径，防 Zip Slip。"""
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

def _assert_no_self_ref_or_overlap(
    source_dir: Path,
    target_dir: Path | None = None,
    *,
    existing_workspace_dirs: Iterable[Path] = (),
) -> None:
    """拒绝从受管数据根、受管项目根、既有项目工作区或与目标目录重叠的位置导入。"""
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

def _write_workspace_buckets_to_zip(
    zf: zipfile.ZipFile,
    ws_resolved: Path,
    written_members: set[str],
) -> int:
    """遍历项目受管 5 桶并将普通文件安全写入归档包，返回写入文件数。"""
    added = 0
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
                _assert_not_symlink_or_reparse(
                    cur_path / dname,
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
                        403, "OUTPUT_PATH_NOT_ALLOWED", "项目文件越出工作区边界，已中止打包"
                    ) from exc
                arc_name = _archive_member_relpath(rel_posix)
                if arc_name in written_members:
                    continue
                with open(resolved_file, "rb") as src_fh:
                    zf.writestr(arc_name, src_fh.read())
                written_members.add(arc_name)
                added += 1
    return added


def _write_collected_files_to_zip(
    zf: zipfile.ZipFile,
    collected_files: Iterable[tuple[str, Path]],
    written_members: set[str],
) -> int:
    """将外部只读收集引用安全写入 02_references/collected/ 子目录，返回写入数。"""
    collected_count = 0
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
        collected_count += 1
    return collected_count


def _resolve_archive_workspace(project_workspace_dir: Path) -> Path:
    """核验待打包项目工作区非链接且为有效目录，返回其解析路径。"""
    ws_base = Path(project_workspace_dir).expanduser().resolve(strict=False)
    _check_no_reparse_in_chain(ws_base, code="OUTPUT_PATH_NOT_ALLOWED")
    ws_info = _assert_not_symlink_or_reparse(
        ws_base,
        code="OUTPUT_PATH_NOT_ALLOWED",
        message="项目工作区目录不允许符号链接或重解析点",
    )
    if not stat.S_ISDIR(ws_info.st_mode):
        raise CleanroomException(404, "PROJECT_WORKSPACE_UNAVAILABLE", "项目工作区目录不存在")
    return ws_base.resolve(strict=True)


def archive_project_workspace_to_zip(
    project_workspace_dir: Path,
    *,
    project_id: str,
    manifest_payload: Mapping[str, Any],
    archive_filename: str,
    destination_dir: str | None = None,
    collected_files: Iterable[tuple[str, Path]] = (),
) -> dict[str, Any]:
    """安全打包项目工作区与可选只读收集副本为 `.zip` 归档包（临时 `.part` 原子落位）。"""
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
        ws_resolved = _resolve_archive_workspace(project_workspace_dir)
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
                file_count += _write_workspace_buckets_to_zip(zf, ws_resolved, written_members)
                collected_count = _write_collected_files_to_zip(zf, collected_files, written_members)
                file_count += collected_count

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


def _collect_import_manifest_assets(
    resolved: Path, manifest: Mapping[str, Any]
) -> dict[str, Path]:
    """核验导入清单中声明的所有专有资产文件并返回相对路径映射。"""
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
                422, "INVALID_PROJECT_MANIFEST", f"导入资产越出源目录边界：{rel}"
            ) from exc
        files_by_rel[rel] = resolved_target
    return files_by_rel


def _collect_import_bucket_files(resolved: Path, files_by_rel: dict[str, Path]) -> None:
    """扫描导入目录的 5 个标准桶并校验所有子目录与普通文件不越界、无链接。"""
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
                        422, "INVALID_PROJECT_MANIFEST", "导入目录包含越界文件，已拒绝导入"
                    ) from exc
                safe_rel = _archive_member_relpath(rel_posix)
                if safe_rel not in files_by_rel:
                    files_by_rel[safe_rel] = resolved_file


def validate_import_workspace_dir(
    source_dir: str | Path,
) -> tuple[Path, dict[str, Any], list[tuple[str, Path]]]:
    """强校验离线项目导入目录（防软链/重解析点、`../` 越界、自引用重叠及损坏清单）。"""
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
    files_by_rel = _collect_import_manifest_assets(resolved, manifest)
    _collect_import_bucket_files(resolved, files_by_rel)
    ordered_files = sorted(files_by_rel.items(), key=lambda pair: pair[0])
    return resolved, manifest, ordered_files
