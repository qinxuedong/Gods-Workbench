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

"""允许根级联失效钩子、路径匹配与挂载状态校验辅助模块。"""

from __future__ import annotations

import contextlib
from collections.abc import Callable, Iterable
from typing import Any

from gw.core import storage
from gw.core.errors import CleanroomException


def _normalized_target_keys(paths: Iterable[str]) -> list[str]:
    keys: list[str] = []
    seen: set[str] = set()
    for raw_path in paths:
        text = str(raw_path or "").strip()
        if not text:
            continue
        try:
            key = storage.directory_path_key(text)
        except CleanroomException:
            key = text.replace("\\", "/").rstrip("/").casefold()
        if key and key not in seen:
            seen.add(key)
            keys.append(key)
    return keys


def _normalize_hidden_asset_root_keys(paths: Iterable[str]) -> list[str]:
    """显隐配置只存绝对目录比较键，并按平台路径规则去重。"""
    keys: list[str] = []
    seen: set[str] = set()
    for raw_path in paths:
        if not isinstance(raw_path, str) or not raw_path.strip():
            raise CleanroomException(400, "INVALID_PATH", "隐藏素材根必须是绝对目录路径")
        try:
            key = storage.directory_path_key(raw_path)
        except CleanroomException:
            raise CleanroomException(400, "INVALID_PATH", "隐藏素材根必须是绝对目录路径") from None
        if key not in seen:
            seen.add(key)
            keys.append(key)
    return keys


def _path_matches_target_keys(candidate_path: str, target_keys: list[str]) -> bool:
    text = str(candidate_path or "").strip()
    if not text or not target_keys:
        return False
    try:
        cand_key = storage.directory_path_key(text)
    except CleanroomException:
        cand_key = text.replace("\\", "/").rstrip("/").casefold()
    for tkey in target_keys:
        if cand_key == tkey:
            return True
        sep = "\\" if "\\" in tkey else "/"
        prefix = tkey.rstrip("\\/")
        if cand_key.startswith((prefix + sep) if prefix else sep):
            return True
    return False


def _entry_matches_targets(
    entry: dict[str, Any], target_ids: set[str], target_keys: list[str]
) -> bool:
    eid = str(entry.get("id") or "").strip()
    if eid and eid in target_ids:
        return True
    return _path_matches_target_keys(str(entry.get("path") or "").strip(), target_keys)


_DEFAULT_CASCADE_HOOKS: dict[str, Any] = {
    "cancel_roots": lambda target_ids, target_paths=None: None,
    "invalidate_caches": lambda: None,
    "readonly_registry_snapshot": lambda: {},
    "purging_root_markers": lambda: {},
    "root_facets": lambda: [],
    "mark_root_purging": lambda root_id, target_ids, target_paths, primary_path="": None,
    "clear_root_purging": lambda root_id: None,
    "find_purge_candidate_asset_ids": lambda root_id, alias_ids=None: [],
    "purge_root_records": lambda root_id, alias_ids=None, strict_search=True: {},
    "delete_media_outputs": lambda kind, payload: {"deleted": [], "failed": []},
}


def register_root_cascade_hooks(**hooks: Any) -> None:
    """由上层装配模块注入资产注册表与媒体缓存的级联操作，避免 settings 反向依赖上层领域包。"""
    for key, fn in hooks.items():
        if key in _DEFAULT_CASCADE_HOOKS and callable(fn):
            _DEFAULT_CASCADE_HOOKS[key] = fn


def _stop_index_jobs_and_invalidate_caches(
    target_ids: set[str], target_paths: list[str]
) -> None:
    _DEFAULT_CASCADE_HOOKS["cancel_roots"](target_ids, target_paths)
    _DEFAULT_CASCADE_HOOKS["invalidate_caches"]()


def _system_root_ids() -> set[str]:
    return {storage.root_identity_id(path) for path in storage.environment_allowed_roots()}


def _probing_status() -> dict[str, str]:
    return {
        "availability": "probing",
        "availability_reason": "",
        "availability_message": "正在检查目录连接…",
    }


def _path_status(path: str) -> dict[str, str | bool]:
    status = storage.probe_mount(path)
    return {
        "availability": "available" if status["available"] else "offline",
        "availability_reason": str(status["reason"] or ""),
        "availability_message": str(status["message"] or ""),
    }


def _alias_candidates(path_text: str, aliases: list[str]) -> list[dict[str, Any]]:
    alias_keys = {storage.directory_path_key(alias) for alias in aliases}
    return [
        item
        for item in storage.mount_alias_candidates(path_text)
        if storage.directory_path_key(item["path"]) not in alias_keys
    ]


def _reject_disallowed_resource_folder(raw_path: str, *, strict_normalize: bool) -> str:
    """对原始路径与消解点段后的规范路径先后执行资源文件夹拒绝清单策略。"""
    rejection = storage.describe_resource_folder_rejection(raw_path)
    if rejection:
        raise CleanroomException(403, "RESOURCE_FOLDER_NOT_PERMITTED", rejection)
    if strict_normalize:
        normalized = storage.normalize_directory_path(raw_path)
    else:
        try:
            normalized = storage.normalize_directory_path(raw_path)
        except CleanroomException:
            normalized = ""
    if normalized:
        normalized_rejection = storage.describe_resource_folder_rejection(normalized)
        if normalized_rejection:
            raise CleanroomException(403, "RESOURCE_FOLDER_NOT_PERMITTED", normalized_rejection)
    return normalized


def _require_available_mount(path: str) -> None:
    status = storage.probe_mount(path)
    if not status["available"]:
        code = str(status["reason"] or "MOUNT_OFFLINE")
        raise CleanroomException(503 if code == "MOUNT_OFFLINE" else 403, code, str(status["message"]))


def _reject_if_purging(root_id: str) -> None:
    if root_id in _DEFAULT_CASCADE_HOOKS["purging_root_markers"]():
        raise CleanroomException(
            409, "PURGE_IN_PROGRESS", "该资源文件夹上次清除索引未完成，请先完成清除索引"
        )


def _deduplicate_root_records(records: list[dict[str, Any]]) -> list[dict[str, Any]]:
    merged: dict[str, dict[str, Any]] = {}
    for item in records:
        path = str(item.get("path") or "").strip()
        key = storage.directory_path_key(path) if path else str(item.get("id") or "")
        if key not in merged:
            entry = dict(item)
            entry["aliases"] = list(item.get("aliases") or [])
            merged[key] = entry
        else:
            if item.get("active"):
                merged[key]["active"] = True
                if path:
                    merged[key]["path"] = path
            for alias in item.get("aliases") or []:
                if alias not in merged[key]["aliases"]:
                    merged[key]["aliases"].append(alias)
            if item.get("network_mount"):
                merged[key]["network_mount"] = True
    return list(merged.values())


def expand_cascade_from_settings_and_registry(
    target_ids: set[str],
    target_paths: list[str],
    add_path: Callable[[Any], None],
    read_settings_state: Callable[[], dict[str, Any]],
) -> None:
    target_keys = _normalized_target_keys(target_paths)
    with contextlib.suppress(Exception):  # 设置快照不可用时跳过扩展来源匹配
        settings_state = read_settings_state()
        for bucket in ("extra_local_entries", "removed_extra_local_entries"):
            for entry in settings_state.get(bucket) or []:
                if isinstance(entry, dict) and _entry_matches_targets(entry, target_ids, target_keys):
                    for key in ("id", "kind"):
                        val = str(entry.get(key) or "").strip()
                        if val:
                            target_ids.add(val)
                    add_path(entry.get("path"))
    with contextlib.suppress(Exception):  # 注册表只读快照不可用时跳过别名展开
        registry_snapshot = _DEFAULT_CASCADE_HOOKS["readonly_registry_snapshot"]()
        for source_id, bound in (registry_snapshot.get("root_aliases") or {}).items():
            if not isinstance(bound, dict):
                continue
            bound_root_id = str(bound.get("root_id") or "")
            if str(source_id) in target_ids or (bound_root_id and bound_root_id in target_ids):
                target_ids.add(str(source_id))
                for alias in bound.get("aliases") or []:
                    add_path(alias)
    with contextlib.suppress(Exception):  # 分面快照不可用时跳过别名合并
        for facet in _DEFAULT_CASCADE_HOOKS["root_facets"]():
            facet_ids = {str(item) for item in [facet.get("id"), *(facet.get("aliases") or [])] if item}
            if facet_ids & target_ids:
                target_ids.update(facet_ids)


def collect_root_cascade_targets(
    root_id: str,
    roots_state: dict[str, Any],
    read_settings_state: Callable[[], dict[str, Any]],
    purging_markers: dict[str, Any] | None = None,
) -> tuple[set[str], list[str], str]:
    """收集允许根关联的全部身份 ID（root_*、local_extra_*、facets aliases）与路径。"""
    target_ids: set[str] = {str(root_id).strip()}
    target_paths: list[str] = []
    primary_path = ""

    def add_path(raw: Any) -> None:
        text = str(raw or "").strip()
        if text and text not in target_paths:
            target_paths.append(text)

    records = _deduplicate_root_records(roots_state.get("roots", []))
    matched = next((item for item in records if item.get("id") == root_id), None)
    if matched is not None:
        primary_path = str(matched.get("path") or "")
        add_path(primary_path)
        for alias in matched.get("aliases") or []:
            add_path(alias)
    target_keys = _normalized_target_keys(target_paths)
    for item in records:
        ipath = str(item.get("path") or "")
        if ipath and _path_matches_target_keys(ipath, target_keys):
            if item.get("id"):
                target_ids.add(str(item["id"]))
            add_path(ipath)
            for alias in item.get("aliases") or []:
                add_path(alias)
    marker = (purging_markers or {}).get(root_id)
    if isinstance(marker, dict):
        if not primary_path and marker.get("primary_path"):
            primary_path = str(marker["primary_path"])
        target_ids.update(str(tid) for tid in (marker.get("target_ids") or []) if tid)
        for tpath in marker.get("target_paths") or []:
            add_path(tpath)
    expand_cascade_from_settings_and_registry(target_ids, target_paths, add_path, read_settings_state)
    return {item for item in target_ids if item}, target_paths, primary_path


def delete_purge_media_caches(root_id: str, target_ids: set[str]) -> None:
    candidate_ids = _DEFAULT_CASCADE_HOOKS["find_purge_candidate_asset_ids"](root_id, target_ids)
    if not candidate_ids:
        return
    try:
        thumb_res = _DEFAULT_CASCADE_HOOKS["delete_media_outputs"]("thumbnails", {"asset_ids": candidate_ids})
        sb_res = _DEFAULT_CASCADE_HOOKS["delete_media_outputs"]("storyboards", {"asset_ids": candidate_ids})
    except CleanroomException:
        raise
    except Exception as exc:
        raise CleanroomException(503, "CACHE_DELETE_FAILED", f"清除缩略图或分镜缓存失败：{exc}") from exc
    if (thumb_res or {}).get("failed") or (sb_res or {}).get("failed"):
        raise CleanroomException(503, "CACHE_DELETE_FAILED", "部分缩略图或分镜缓存清除失败，请重试清除索引")
