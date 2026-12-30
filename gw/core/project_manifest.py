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

"""项目自描述清单脱敏校验、结构验证与原子读写。"""

from __future__ import annotations

import json
import os
import re
import stat
from collections.abc import Mapping
from pathlib import Path
from typing import Any

from gw.core.errors import CleanroomException
from gw.core.json_state import (
    namespace_lock,
    now_iso,
    write_file_atomic,
)
from gw.core.path_security import _check_no_reparse_in_chain, _is_reparse_point_info
from gw.core.project_media_paths import normalize_project_workspace_relpath
from gw.core.project_workspace_paths import (
    PATH_ROOT_TYPE_PROJECT_WORKSPACE,
    _PROJECT_WORKSPACE_BUCKET_SET,
    _is_absolute_projects_root_path,
)


#: 项目工作区自描述清单文件名与 Schema 版本。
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

def _assert_manifest_sanitized(node: Any, *, key_path: str = "") -> None:
    """递归校验清单载荷不含敏感凭据键、明文凭据前缀或宿主机绝对路径。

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

def _validate_manifest_owned_assets(owned_assets: Any) -> None:
    """校验清单中专有资产条目的必填字段与标准化相对路径。"""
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


def _validate_manifest_shared_references(shared_refs: Any) -> None:
    """校验清单中公共资产只读引用的结构与相对路径安全性。"""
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

    _validate_manifest_owned_assets(payload.get("owned_assets"))
    _validate_manifest_shared_references(payload.get("shared_references"))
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
