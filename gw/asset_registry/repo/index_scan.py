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

"""允许根目录排除规则扫描、重建索引与增量同步。"""

from __future__ import annotations

import contextlib
import os
import re
from pathlib import Path
from typing import Any

from gw.asset_registry import store as registry_store
from gw.asset_registry.repo.image_vectors import _upsert_asset_search_documents
from gw.asset_registry.repo.snapshots import (
    _read_json_snapshot_no_lock,
    _removed_root_ids,
)
from gw.asset_registry.repo.store import (
    DATA_STATUS_OK,
    _asset_sequence_start,
    _bump,
    _cas,
    _index_scan_directory_name_is_excluded,
    _index_scan_file_name_is_excluded,
    _index_scan_path_is_within,
    _index_scan_path_key,
    _index_scan_read_state,
    _index_scan_runtime_data_root,
    _plain_asset,
    _unavailable,
    state,
)
from gw.core import storage
from gw.core.errors import CleanroomException


def _index_scan_exclusion_configuration() -> tuple[list[Path], Path | None]:
    """每次扫描读取当前缓存与回收根，避免配置变更后仍沿用旧排除表。"""
    from gw.asset_registry import lifecycle

    data_root = _index_scan_runtime_data_root()
    if data_root is None:
        return [], None
    thumbnail_state = _index_scan_read_state(data_root, "media_settings", {})
    thumbnail_settings = dict(thumbnail_state.get("thumbnails") or {})
    cache_folder = str(thumbnail_settings.get("cache_folder") or "god-cache").strip()
    if not cache_folder or not re.fullmatch(
        r"[A-Za-z0-9][A-Za-z0-9._-]{0,63}", cache_folder
    ):
        cache_folder = "god-cache"
    custom_cache_base = None
    if str(thumbnail_settings.get("mode") or "source") == "custom":
        raw_cache_base = str(thumbnail_settings.get("directory") or "").strip()
        if raw_cache_base:
            normalized_cache_base = storage.normalize_directory_path(raw_cache_base)
            custom_cache_base = Path(normalized_cache_base)
        cache_root = (
            custom_cache_base / cache_folder
            if custom_cache_base is not None
            else data_root / "media_output" / cache_folder
        )
    else:
        cache_root = data_root / "media_output" / cache_folder

    exclusion_roots = [Path(cache_root)]
    storage_state = _index_scan_read_state(data_root, "storage_settings", {})
    dirs = dict(storage_state.get("dirs") or {})
    raw_trash_root = str(dirs.get("trash") or "").strip()
    if raw_trash_root:
        trash_root = Path(storage.normalize_directory_path(raw_trash_root))
        exclusion_roots.append(trash_root / "god-recycler")

    # 当前回收实现仍把文件写入受管 registry_uploads 根；同时读取可配置根，
    # 让目录设置更新后立即影响下一轮扫描。
    exclusion_roots.append(
        data_root / Path(lifecycle._RECYCLER_RELATIVE)
    )

    unique_roots: list[Path] = []
    seen: set[str] = set()
    for root in exclusion_roots:
        resolved = Path(storage.normalize_directory_path(str(root)))
        key = _index_scan_path_key(resolved)
        if key and key not in seen:
            seen.add(key)
            unique_roots.append(resolved)
    return unique_roots, custom_cache_base


def _index_scan_exclusions_for_scope(
    scope_root: Path,
    configured_roots: list[Path],
    custom_cache_base: Path | None,
) -> list[Path]:
    exclusions = list(configured_roots)
    if custom_cache_base is not None:
        cache_base = Path(custom_cache_base)
        resolved_scope = Path(scope_root)
        if (
            _index_scan_path_is_within(cache_base, resolved_scope)
            and not _index_scan_path_is_within(resolved_scope, cache_base)
        ):
            exclusions.append(cache_base)
    return exclusions


def _index_scan_directory_is_excluded(
    directory: Path, exclusion_roots: list[Path]
) -> bool:
    if _index_scan_directory_name_is_excluded(directory.name):
        return True
    return any(
        _index_scan_path_is_within(directory, root) for root in exclusion_roots
    )


def _index_scan_scope_is_excluded(
    scan_root: Path, prefix: str, exclusion_roots: list[Path]
) -> bool:
    if _index_scan_directory_name_is_excluded(scan_root.name):
        return True
    if any(
        _index_scan_directory_name_is_excluded(part)
        for part in Path(prefix or ".").parts
        if part not in {"", "."}
    ):
        return True
    return any(
        _index_scan_path_is_within(scan_root, root) for root in exclusion_roots
    )


def _purging_root_ids_and_keys(
    raw: dict[str, Any] | None = None,
    *,
    data_root: Path | None = None,
) -> tuple[set[str], set[str]]:
    """收集当前所有处于清除墓碑 `purging_roots` 中的根 ID 与目录路径键。"""
    if raw is not None:
        snapshot = raw
    else:
        resolved_data_root = (
            data_root if data_root is not None else _index_scan_runtime_data_root()
        )
        if resolved_data_root is not None:
            # SQLite 激活时只读 purging_roots section，不加载旧 JSON 全量。
            db_path = registry_store.db_path_for_registry(
                Path(resolved_data_root) / "asset_registry.json"
            )
            if registry_store.read_change_seq(db_path) is not None:
                sections = registry_store.read_sections(db_path, ("purging_roots",))
                snapshot = {"purging_roots": sections.get("purging_roots") or {}}
            else:
                snapshot = _read_json_snapshot_no_lock(
                    resolved_data_root / "asset_registry.json"
                )
        else:
            snapshot = {}
    purging = snapshot.get("purging_roots") or {}
    ids: set[str] = set()
    keys: set[str] = set()
    if not isinstance(purging, dict):
        return ids, keys
    for pid, meta in purging.items():
        if pid:
            ids.add(str(pid))
        if not isinstance(meta, dict):
            continue
        for tid in meta.get("target_ids") or []:
            if tid:
                ids.add(str(tid))
        for raw_path in meta.get("target_paths") or []:
            if not raw_path:
                continue
            with contextlib.suppress(Exception):  # 忽略无法标准化的目标路径
                keys.add(_index_scan_path_key(Path(str(raw_path))))
    return ids, keys


def _path_within_any_key(path: Path, parent_keys: set[str]) -> bool:
    if not parent_keys:
        return False
    path_key = _index_scan_path_key(path)
    for parent_key in parent_keys:
        if path_key == parent_key:
            return True
        separator = os.sep
        prefix = parent_key.rstrip("\\/")
        prefix = (prefix + separator) if prefix else separator
        if path_key.startswith(prefix):
            return True
    return False


def _scan_relative_display_path(path: Path, active_roots: list[Path]) -> str:
    """计算文件相对最深匹配允许根的展示路径。"""
    matches = []
    for allowed_root in active_roots:
        try:
            matches.append((allowed_root, path.relative_to(allowed_root)))
        except ValueError:
            continue
    if not matches:
        return path.name
    _, relative = max(matches, key=lambda item: len(item[0].parts))
    return relative.as_posix()


def _scan_single_root(
    root: Path,
    active_roots: list[Path],
    exclusion_roots: tuple[str, ...],
    purging_keys: set[str],
) -> list[dict[str, Any]]:
    """遍历单个允许根并收集未被排除与清理的文件条目。"""
    found: list[dict[str, Any]] = []
    pending = [root]
    while pending:
        directory = pending.pop()
        try:
            with os.scandir(directory) as entries:
                for entry in entries:
                    try:
                        if entry.is_dir(follow_symlinks=False):
                            child_path = Path(entry.path)
                            if _index_scan_directory_is_excluded(
                                child_path, exclusion_roots
                            ) or _path_within_any_key(child_path, purging_keys):
                                continue
                            if os.name == "nt" and storage._is_reparse_point_info(
                                entry.stat(follow_symlinks=False)
                            ):
                                try:
                                    storage.resolve_within_roots(str(child_path))
                                except CleanroomException:
                                    continue
                            pending.append(child_path)
                            continue
                        if _index_scan_file_name_is_excluded(entry.name) or not entry.is_file():
                            continue
                        info = entry.stat()
                        path = Path(entry.path)
                        found.append({
                            "_root_path": str(root),
                            "display_path": (
                                storage.relative_display(path)
                                if entry.is_symlink()
                                else _scan_relative_display_path(path, active_roots)
                            ),
                            "name": entry.name,
                            "size_bytes": info.st_size,
                        })
                    except OSError:
                        continue
        except OSError:
            continue
    return found


def _scan_allowed_roots() -> tuple[list[dict[str, Any]], list[str]]:
    roots = storage.allowed_roots()
    if not roots:
        return [], ["allowed_roots_not_configured"]
    purging_ids, purging_keys = _purging_root_ids_and_keys()
    if purging_ids or purging_keys:
        active_roots = [
            root
            for root in roots
            if not _path_within_any_key(root, purging_keys)
            and not (purging_ids and storage.root_identity_id(root) in purging_ids)
        ]
    else:
        active_roots = roots
    if not active_roots:
        return [], ["allowed_roots_not_configured"]
    found: list[dict[str, Any]] = []
    configured_exclusion_roots, custom_cache_base = _index_scan_exclusion_configuration()
    for root in active_roots:
        exclusion_roots = _index_scan_exclusions_for_scope(
            root, configured_exclusion_roots, custom_cache_base
        )
        if _index_scan_scope_is_excluded(root, "", exclusion_roots):
            continue
        found.extend(_scan_single_root(root, active_roots, exclusion_roots, purging_keys))
    return found, []


def reindex(expected_version: int | None) -> dict[str, Any]:
    """真实遍历允许根目录并登记新发现的资产；未配置根目录返回 503。"""
    files, gaps = _scan_allowed_roots()
    if gaps:
        _unavailable("/api/asset-registry/reindex", "INDEX_SOURCE_NOT_AVAILABLE",
                     "未配置允许根目录，无法建立索引")
    root_path_to_id = {
        path_str: storage.root_identity_id(Path(path_str))
        for path_str in {item.get("_root_path") for item in files if item.get("_root_path")}
    }
    scanned_root_ids = set(root_path_to_id.values())

    def mutate(raw: dict[str, Any]) -> Any:
        _cas(raw, expected_version)
        # 事务锁内二次校验允许根与清除墓碑，防止同步扫描期间发生
        # remove/purge 后迟到写回把已清除或已移出根的记录复活。
        live_root_ids = {storage.root_identity_id(root) for root in storage.allowed_roots()}
        removed_ids = _removed_root_ids()
        purging_ids, purging_keys = _purging_root_ids_and_keys(raw)
        blocked_ids = removed_ids | purging_ids
        if scanned_root_ids and all(
            (rid not in live_root_ids) or (rid in blocked_ids)
            for rid in scanned_root_ids
        ):
            raise CleanroomException(
                403, "INDEX_ROOTS_CHANGED", "允许根或来源配置已移除或正在清除"
            )
        valid_files = []
        for item in files:
            item_root_path = item.get("_root_path")
            item_root_id = root_path_to_id.get(item_root_path) if item_root_path else None
            if item_root_id and (item_root_id not in live_root_ids or item_root_id in blocked_ids):
                continue
            if item_root_path and _path_within_any_key(Path(item_root_path), purging_keys):
                continue
            valid_files.append(item)
        known = {
            a.get("display_path"): a
            for a in raw["assets"].values()
            if a.get("display_path")
        }
        added = []
        search_documents: dict[str, dict[str, Any]] = {}
        next_asset_number = _asset_sequence_start(raw)
        for item in valid_files:
            existing = known.get(item["display_path"])
            if existing is not None:
                asset_id = str(existing.get("asset_id") or existing.get("id") or "")
                if asset_id:
                    search_documents[asset_id] = existing
                continue
            asset_id = f"ast_{next_asset_number:04d}"
            next_asset_number += 1
            record = _plain_asset(asset_id, item["name"], "indexed",
                                  size_bytes=item["size_bytes"], display_path=item["display_path"])
            raw["assets"][asset_id] = record
            known[item["display_path"]] = record
            search_documents[asset_id] = record
            added.append(dict(record))
        _upsert_asset_search_documents(search_documents.values())
        revision = _bump(raw)
        return {"indexed": len(added), "assets": added, "scanned": len(valid_files),
                "revision": revision, "data_status": DATA_STATUS_OK}
    return state().mutate(mutate)


def index_sync() -> dict[str, Any]:
    """真实统计索引与磁盘差集，不删除任何文件。"""
    files, gaps = _scan_allowed_roots()
    if gaps:
        _unavailable("/api/asset-registry/index/sync", "INDEX_SOURCE_NOT_AVAILABLE",
                     "未配置允许根目录，无法同步索引")
    raw = state().read()
    known = {a.get("display_path") for a in raw["assets"].values() if a.get("display_path")}
    on_disk = {item["display_path"] for item in files}
    return {"on_disk": len(on_disk), "registered": len(known),
            "missing_from_registry": sorted(on_disk - known),
            "missing_from_disk": sorted(known - on_disk),
            "revision": raw["revision"], "data_status": DATA_STATUS_OK}
