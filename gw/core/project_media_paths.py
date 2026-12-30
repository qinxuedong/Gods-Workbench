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

"""持久化项目绑定查找、项目工作区与专有媒体相对路径解析。"""

from __future__ import annotations

import contextlib
import hashlib
import json
import os
import stat
from pathlib import Path
from typing import Any

from gw.core.errors import CleanroomException
from gw.core.json_state import data_root
from gw.core.path_security import (
    _SAFE_SEGMENT_RE,
    _check_no_reparse_in_chain,
    _checked_relative_dir,
    _is_reparse_point_info,
    _validate_safe_segment,
)
from gw.core.project_workspace_paths import (
    _EPISODE_SUBDIR_RE,
    _PROJECT_WORKSPACE_BUCKET_SET,
    EPISODE_SCOPED_BUCKETS,
    PROJECT_MEDIA_PREFIX,
    _is_absolute_projects_root_path,
    _validate_frozen_project_dir_segment,
    get_effective_projects_root,
    sanitize_episode_subdir,
    sanitize_project_dir_name,
    validate_project_workspace_dir,
)


def _projects_state_file_candidates() -> list[Path]:
    """返回当前上下文可能存放 projects.json 的候选路径（零循环依赖）。"""
    candidates: list[Path] = []
    with contextlib.suppress(Exception):  # 工作区上下文未就绪时跳过执行根探测
        from gw.workspaces import context as workspace_context

        exec_root = workspace_context.execution_root()
        if exec_root is not None:
            candidates.append(Path(exec_root).expanduser().resolve(strict=False) / "projects.json")
    with contextlib.suppress(Exception):  # 数据根未就绪时跳过
        d_root = data_root().expanduser().resolve(strict=False) / "projects.json"
        if d_root not in candidates:
            candidates.append(d_root)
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
            for _item_id, candidate in projects.items():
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

def _resolve_custom_workspace_dir(
    raw_bound: str, sub_segments: tuple[str, ...], *, create: bool
) -> Path:
    """解析并校验自定义物理目录绑定。"""
    if not raw_bound:
        raise CleanroomException(
            503,
            "PROJECT_WORKSPACE_UNAVAILABLE",
            "项目自定义目录绑定缺失，已拒绝静默回落",
        )
    try:
        resolved_custom = validate_project_workspace_dir(
            raw_bound, allow_create=False, check_writable=create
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


def _resolve_bound_default_workspace_dir(
    root: Path, raw_bound: str, sub_segments: tuple[str, ...], *, create: bool
) -> Path:
    """解析并校验默认项目媒体根下的冻结目录绑定。"""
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
    if bucket is not None and (
        not isinstance(bucket, str) or bucket not in _PROJECT_WORKSPACE_BUCKET_SET
    ):
        raise CleanroomException(
            400, "INVALID_PROJECT_BUCKET", f"非法的项目阶段子目录：{bucket}"
        )

    ep_dir = sanitize_episode_subdir(episode_code) if (bucket in EPISODE_SCOPED_BUCKETS) else None
    if bucket is None:
        sub_segments: tuple[str, ...] = ()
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
        return _resolve_custom_workspace_dir(raw_bound, sub_segments, create=create)

    root = get_effective_projects_root()
    if raw_bound:
        return _resolve_bound_default_workspace_dir(root, raw_bound, sub_segments, create=create)

    if create:
        try:
            root.mkdir(parents=True, exist_ok=True)
        except OSError as exc:
            raise CleanroomException(
                503, "PROJECTS_ROOT_UNAVAILABLE", "无法创建项目媒体根路径，请检查目录权限"
            ) from exc
        _check_no_reparse_in_chain(root, code="OUTPUT_PATH_NOT_ALLOWED")

    dir_name = sanitize_project_dir_name(project_name, project_id)
    return _checked_relative_dir(root, (dir_name, *sub_segments), create=create)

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

def _parse_project_media_pieces(
    raw_path: str,
    *,
    expected_project_dir: str | None = None,
    expected_project_id: str | None = None,
) -> list[str]:
    """校验逻辑相对路径格式、阶段桶、分集段、文件名及所属项目归属。"""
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
        episode_dir, filename = pieces[3], pieces[4]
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
    return pieces


def _walk_and_verify_media_path(base: Path, rel_parts: list[str], *, must_exist: bool) -> Path:
    """逐段核验项目产物路径无符号链接/重解析点且不越出基准目录。"""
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
    pieces = _parse_project_media_pieces(
        raw_path,
        expected_project_dir=expected_project_dir,
        expected_project_id=expected_project_id,
    )
    bound_dir, bound_mode = _lookup_persisted_project_workspace_binding(
        expected_project_id,
        project_dir_hint=pieces[1],
    )
    is_custom_binding = bool(bound_dir) and (
        bound_mode == "custom" or _is_absolute_projects_root_path(bound_dir or "")
    )
    if is_custom_binding:
        try:
            base = validate_project_workspace_dir(
                bound_dir or "", allow_create=False, check_writable=False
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

    return _walk_and_verify_media_path(base, rel_parts, must_exist=must_exist)

def normalize_project_workspace_relpath(raw_path: str) -> str:
    """将项目内专有产物路径标准化为 POSIX 相对路径 `<bucket>/[EPxx/]<ascii_filename>`。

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
    """结合当前 Projects Root / 项目 workspace_dir 动态拼接项目内 POSIX 相对路径并严格防穿越。"""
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
