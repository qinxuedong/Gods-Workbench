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

"""项目归属媒体登记与项目媒体记录清理。"""

from __future__ import annotations

import contextlib
import hashlib
from collections.abc import Iterable
from typing import Any

from gw.asset_registry import audit_sink
from gw.asset_registry.repo.image_vectors import _upsert_asset_search_documents
from gw.asset_registry.repo.project_manifests import (
    STORAGE_DOMAIN_PROJECT_OWNED,
    _lookup_project_manifest_meta,
    sync_project_manifest,
)
from gw.asset_registry.repo.snapshots import (
    _is_removed_asset,
    _removed_root_ids,
)
from gw.asset_registry.repo.store import (
    _bump,
    _is_builtin_record,
    _plain_asset,
    _seq,
    state,
)
from gw.core import storage
from gw.core.errors import CleanroomException


def _resolve_project_media_registration(
    pid: str,
    bucket: str,
    display_path: str,
    episode_code: str | None,
) -> tuple[Any, str, str, str | None]:
    normalized_display = str(display_path or "").replace("\\", "/")
    workspace_relpath = storage.extract_project_workspace_relpath(normalized_display)
    if workspace_relpath.split("/")[0] != bucket:
        raise CleanroomException(
            403,
            "OUTPUT_PATH_NOT_ALLOWED",
            "项目产物相对路径与声明的阶段子目录不一致",
        )
    if normalized_display.startswith(f"{storage.PROJECT_MEDIA_PREFIX}/"):
        resolved = storage.resolve_project_media_path(
            normalized_display,
            must_exist=True,
            expected_project_id=pid,
        )
        stored_display_path = normalized_display
    else:
        resolved = storage.resolve_project_workspace_relative_path(
            pid,
            workspace_relpath,
            must_exist=True,
        )
        rel_parts = workspace_relpath.split("/")
        inferred_ep = rel_parts[1] if len(rel_parts) == 3 else episode_code
        project_meta = _lookup_project_manifest_meta(pid)
        project_name = str(project_meta.get("name") or pid)
        stored_display_path = storage.format_project_media_relative_path(
            pid,
            project_name,
            bucket,
            rel_parts[-1],
            episode_code=inferred_ep,
        )
    safe_ep = (
        storage.sanitize_episode_subdir(episode_code)
        if (episode_code and bucket in storage.EPISODE_SCOPED_BUCKETS)
        else (workspace_relpath.split("/")[1] if len(workspace_relpath.split("/")) == 3 else None)
    )
    return resolved, workspace_relpath, stored_display_path, safe_ep


def register_project_media_asset(
    *,
    project_id: str,
    bucket: str,
    display_path: str,
    name: str,
    kind: str,
    size_bytes: int | None = None,
    sha256: str | None = None,
    duration: float | None = None,
    episode_code: str | None = None,
    metadata: dict[str, Any] | None = None,
) -> dict[str, Any]:
    """在项目分桶产物真实落盘之后登记资产，强制校验文件存在且归属当前项目。

    失败关闭：文件尚未落盘或路径越出当前项目目录时拒绝写入资产注册表，不留悬空记录。
    同时持久化标准化 POSIX 相对路径 `workspace_relpath` 与
    `path_root_type="project_workspace"`，并原子同步 `project.manifest.json`。
    """
    pid = str(project_id or "").strip()
    if not pid:
        raise CleanroomException(400, "INVALID_REQUEST", "project_id 不能为空")
    if bucket not in storage.PROJECT_WORKSPACE_BUCKETS:
        raise CleanroomException(400, "INVALID_PROJECT_BUCKET", f"非法的项目阶段子目录：{bucket}")
    resolved, workspace_relpath, stored_display_path, safe_ep = _resolve_project_media_registration(
        pid, bucket, display_path, episode_code
    )
    actual_size = int(size_bytes) if size_bytes is not None else int(resolved.stat().st_size)
    meta = dict(metadata or {})
    meta["storage_domain"] = STORAGE_DOMAIN_PROJECT_OWNED
    meta["project_bucket"] = bucket
    meta["path_root_type"] = storage.PATH_ROOT_TYPE_PROJECT_WORKSPACE
    meta["workspace_relpath"] = workspace_relpath
    if safe_ep:
        meta["episode_code"] = safe_ep

    def mutate(raw: dict[str, Any]) -> dict[str, Any]:
        asset_id = _seq(raw, "ast_", raw["assets"].keys())
        extra: dict[str, Any] = {
            "size_bytes": actual_size,
            "tags": [],
            "metadata": meta,
            "project_id": pid,
            "project_ids": [pid],
            "display_path": stored_display_path,
            "path_root_type": storage.PATH_ROOT_TYPE_PROJECT_WORKSPACE,
            "workspace_relpath": workspace_relpath,
            "stored_name": None,
            "storage_domain": STORAGE_DOMAIN_PROJECT_OWNED,
        }
        if sha256:
            extra["sha256"] = str(sha256)
            extra["hash_mode"] = "full"
        if duration is not None:
            extra["duration"] = duration
        record = _plain_asset(asset_id, str(name or resolved.name).strip() or resolved.name, kind or "unknown", **extra)
        raw["assets"][asset_id] = record
        raw["sequences"][asset_id] = True
        _upsert_asset_search_documents([dict(record)])
        _bump(raw)
        return dict(record)

    created_record = state().mutate(mutate)
    sync_project_manifest(pid, strict_missing_workspace=False)
    return created_record


def _classify_project_media_asset(
    asset: dict[str, Any],
    *,
    project_id: str,
    prefix: str,
    managed_bucket_prefixes: tuple[str, ...],
    short_id_suffix: str,
    bound_dir_name: str,
    cleaned_norm: set[str],
    cleaned_proj_norm: set[str],
) -> tuple[bool, bool, bool]:
    """返回 (is_member, is_project_exclusive_cleaned, is_external_or_shared)。"""
    pids = {str(pid) for pid in (asset.get("project_ids") or []) if pid}
    if asset.get("project_id"):
        pids.add(str(asset["project_id"]))
    if project_id not in pids:
        return False, False, False
    if (pids - {project_id}) or _is_builtin_record(asset) or str(asset.get("source_root_id") or "").strip():
        return True, False, True
    candidates = {
        str(asset.get(field) or "").replace("\\", "/").strip("/")
        for field in ("canonical_relpath", "relative_path", "display_path", "storage_relpath")
        if asset.get(field)
    }
    is_owned_project_media = False
    matched = False
    for c in candidates:
        if c.startswith(prefix):
            if c in cleaned_norm:
                is_owned_project_media = True
                matched = True
                break
            parts = c[len(prefix):].split("/", 1)
            if len(parts) == 2:
                anchor, bucket_rel = parts
                is_anchor = bool(anchor) and (
                    anchor.endswith(short_id_suffix) or bool(bound_dir_name and anchor == bound_dir_name)
                )
                if is_anchor and bucket_rel.startswith(managed_bucket_prefixes):
                    is_owned_project_media = True
                    if bucket_rel in cleaned_proj_norm:
                        matched = True
                        break
        elif c.startswith(managed_bucket_prefixes):
            is_owned_project_media = True
            if c in cleaned_proj_norm:
                matched = True
                break
    return True, matched, not is_owned_project_media


def _delete_project_media_records_tx(project_id: str, to_remove_ids: list[str], context: Any) -> int:
    from gw.asset_library.service import default_asset_library_service

    stashed_library_items: list[dict[str, Any]] = []
    try:
        for asset_id in to_remove_ids:
            removed_lib = default_asset_library_service.remove_item_snapshot(asset_id)
            if removed_lib is not None:
                stashed_library_items.append(removed_lib)

        def mutate(raw: dict[str, Any]) -> int:
            removed_ids_in_tx: list[str] = []
            remove_set = set(to_remove_ids)
            for aid in list(remove_set):
                if aid in raw.get("assets", {}):
                    del raw["assets"][aid]
                    removed_ids_in_tx.append(aid)
            for entity in (raw.get("project_entities") or {}).values():
                if isinstance(entity, dict) and entity.get("project_id") == project_id:
                    e_assets = entity.get("asset_ids")
                    if isinstance(e_assets, list):
                        entity["asset_ids"] = [a for a in e_assets if str(a) not in remove_set]
            if removed_ids_in_tx:
                for aid in removed_ids_in_tx:
                    audit_sink.append_event(raw, "asset.deleted", aid, context)
                _bump(raw)
            return len(removed_ids_in_tx)

        return state().mutate(mutate)
    except Exception:
        for stashed in stashed_library_items:
            with contextlib.suppress(Exception):  # 回滚恢复失败不掩盖原始异常
                default_asset_library_service.insert_item_snapshot(stashed)
        raise


def cleanup_project_media_records(
    project_id: str,
    *,
    cleaned_relpaths: Iterable[str] = (),
    cleaned_project_relpaths: Iterable[str] = (),
    workspace_dir_name: str | None = None,
    cleanup_mode: str = "keep_files",
    context: Any = None,
) -> dict[str, int]:
    """统计并按需清理仅归属该项目的已删除专有媒体资产记录，公共资产库零触碰。

    - ``cleanup_mode == "keep_files"``：仅只读统计项目关联的外部/公共/跨项目共享引用数，不改写任何记录；
    - ``cleanup_mode == "delete_project_media"``：仅移除唯一归属本项目、非内置、无外部源根、
      且本次确实删除其物理文件的专有媒体资产记录（同步移除素材库同 ID 桥接项）；
      兼容 ``custom`` 工作区项目改名场景：除精确匹配 ``cleaned_relpaths`` 外，还按
      ``project_id`` 稳定短哈希后缀（``__<short_id>``）或绑定目录名校验桶内相对路径
      ``cleaned_project_relpaths``，绝不误匹配兄弟项目或其他锚点。
      所有公共资产库资产、外部挂载目录资产及多项目共享资产均严格保留并计入 ``skipped_external_refs``。
    """
    from gw.core.asset_visibility import asset_visible

    cleaned_norm = {
        str(p).replace("\\", "/").strip("/")
        for p in cleaned_relpaths
        if isinstance(p, str) and p.strip()
    }
    cleaned_proj_norm = {
        str(p).replace("\\", "/").strip("/")
        for p in cleaned_project_relpaths
        if isinstance(p, str) and p.strip()
    }
    prefix = f"{storage.PROJECT_MEDIA_PREFIX}/"
    managed_bucket_prefixes = tuple(f"{b}/" for b in storage.PROJECT_WORKSPACE_BUCKETS)
    short_id_suffix = f"__{hashlib.sha256(str(project_id).encode('utf-8')).hexdigest()[:10]}"
    bound_dir_name = str(workspace_dir_name or "").strip()

    snapshot = state().read()
    removed_ids = _removed_root_ids()
    to_remove_ids: list[str] = []
    skipped_external_refs = 0

    for asset_id, asset in (snapshot.get("assets") or {}).items():
        if not asset_visible(asset) or _is_removed_asset(asset, removed_ids):
            continue
        is_member, is_exclusive_cleaned, is_external_or_shared = _classify_project_media_asset(
            asset,
            project_id=project_id,
            prefix=prefix,
            managed_bucket_prefixes=managed_bucket_prefixes,
            short_id_suffix=short_id_suffix,
            bound_dir_name=bound_dir_name,
            cleaned_norm=cleaned_norm,
            cleaned_proj_norm=cleaned_proj_norm,
        )
        if not is_member:
            continue
        if cleanup_mode == "delete_project_media" and is_exclusive_cleaned:
            to_remove_ids.append(str(asset_id))
        elif is_external_or_shared:
            skipped_external_refs += 1

    if cleanup_mode != "delete_project_media" or not to_remove_ids:
        return {"removed_asset_records": 0, "skipped_external_refs": skipped_external_refs}

    removed_count = _delete_project_media_records_tx(project_id, to_remove_ids, context)
    return {"removed_asset_records": removed_count, "skipped_external_refs": skipped_external_refs}
