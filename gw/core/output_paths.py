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

"""生成输出根解析与多命名空间输出路径遍历。"""

from __future__ import annotations

import os
from collections.abc import Iterator
from pathlib import Path

from gw.core.errors import CleanroomException
from gw.core.json_state import data_root
from gw.core.path_security import _checked_relative_dir, _validate_safe_segment
from gw.core.project_media_paths import resolve_project_media_path
from gw.core.project_workspace_paths import PROJECT_MEDIA_PREFIX


# 只有服务端明确产物目录可以经通用下载/清理接口访问；根目录状态、视频ACL与无项目generated目录不准入。
OUTPUT_NAMESPACES = frozenset(
    {"ai_uploads", "media_output", "registry_uploads", "local_assets"}
)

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
