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

"""服务器只读目录浏览与已移出素材来源条目的恢复/回滚/清理辅助模块。"""

from __future__ import annotations

import contextlib
import copy
import json
import os
import re
import stat
from collections.abc import Callable
from pathlib import Path
from typing import Any

from gw.core import storage
from gw.core.errors import CleanroomException
from gw.settings.root_cascade import (
    _entry_matches_targets,
    _normalized_target_keys,
    _path_matches_target_keys,
)

DIRECTORY_BROWSE_LIMIT = 100


def commit_extra_entries(
    state: dict[str, Any], entries: list[dict[str, Any]], **extra: Any
) -> None:
    dirs = copy.deepcopy(state.get("dirs") or {})
    dirs["extra_local_dirs"] = [str(item.get("path") or "") for item in entries if item.get("path")]
    state.update({"dirs": dirs, "extra_local_entries": entries, **extra})
    state["revision"] = int(state.get("revision", 1)) + 1


def _collect_exact_path_keys(primary_path: str, alias_path: str) -> set[str]:
    exact_keys: set[str] = set()
    for raw_p in (primary_path, alias_path):
        if raw_p:
            with contextlib.suppress(CleanroomException):
                exact_keys.add(storage.directory_path_key(raw_p))
    return exact_keys


def _entry_exact_match(
    entry: dict[str, Any], resolved_id: str, exact_path_keys: set[str]
) -> bool:
    eid = str(entry.get("id") or "").strip()
    if resolved_id and eid == resolved_id:
        return True
    epath = str(entry.get("path") or "").strip()
    if epath and exact_path_keys:
        with contextlib.suppress(CleanroomException):
            if storage.directory_path_key(epath) in exact_path_keys:
                return True
    return False


def _restore_outcome(
    action: str, entry: dict[str, Any], resolved_id: str, fallback_name: str, entry_path: str, **extra: Any
) -> dict[str, Any]:
    return {
        "action": action,
        "entries": [copy.deepcopy(entry)],
        "source_id": str(entry.get("id") or resolved_id).strip(),
        "name": str(entry.get("name") or fallback_name),
        "path": str(entry.get("path") or entry_path),
        **extra,
    }


def directory_browse_roots() -> list[dict[str, str]]:
    """返回服务器可浏览的文件系统根目录，不读取其文件内容。"""
    if os.name == "nt":
        try:
            import ctypes

            mask = ctypes.windll.kernel32.GetLogicalDrives()
        except (AttributeError, OSError):
            mask = 0
        roots = [f"{chr(ord('A') + index)}:\\" for index in range(26) if mask & (1 << index)]
    else:
        roots = [os.path.abspath(os.sep)]
    result = []
    for root in roots:
        with contextlib.suppress(OSError):
            if os.path.isdir(root):
                result.append({"name": root, "path": root})
    return result[:DIRECTORY_BROWSE_LIMIT]


def is_directory_link(path: Path, info: Any | None = None) -> bool:
    """识别符号链接及 Windows junction/reparse point。"""
    stat_result = info or path.lstat()
    if stat.S_ISLNK(stat_result.st_mode):
        return True
    if os.name == "nt":
        reparse_flag = getattr(stat, "FILE_ATTRIBUTE_REPARSE_POINT", 0x400)
        if getattr(stat_result, "st_file_attributes", 0) & reparse_flag:
            return True
    is_junction = getattr(path, "is_junction", None)
    return bool(callable(is_junction) and is_junction())


def reject_directory_symlinks(
    path: Path, *, link_checker: Callable[[Path, Any | None], bool] = is_directory_link
) -> None:
    """拒绝路径中的链接组件，避免浏览器沿链接跳出目录树。"""
    current = Path(path.anchor)
    for component in path.parts[1:]:
        current = current / component
        info = current.lstat()
        if link_checker(current, info):
            raise CleanroomException(400, "INVALID_PATH", "服务器目录浏览不允许经过符号链接")


def excluded_browse_directory_names() -> frozenset[str]:
    """返回目录浏览须自动隐藏的系统内部目录名集合（小写精确匹配）。"""
    excluded = {"god-recycler", "god-cache", ".gods-workbench"}
    with contextlib.suppress(Exception):  # 媒体设置不可读时保留默认排除目录
        media_path = storage.data_root() / "media_settings.json"
        if media_path.is_file():
            payload = json.loads(media_path.read_text(encoding="utf-8"))
            thumbnails = payload.get("thumbnails") if isinstance(payload, dict) else None
            cache_folder = str((thumbnails or {}).get("cache_folder") or "").strip()
            if cache_folder and re.fullmatch(r"[A-Za-z0-9][A-Za-z0-9._-]{0,63}", cache_folder):
                excluded.add(cache_folder.casefold())
    return frozenset(excluded)


def _scan_subdirectories(
    resolved: Path,
    excluded_names: frozenset[str],
    *,
    link_checker: Callable[[Path], bool] = is_directory_link,
) -> tuple[list[dict[str, str]], bool]:
    directories: list[dict[str, str]] = []
    truncated = False
    with os.scandir(resolved) as entries:
        for entry in entries:
            try:
                if not entry.is_dir(follow_symlinks=False):
                    continue
                if entry.name.casefold() in excluded_names:
                    continue
                child = Path(entry.path)
                if link_checker(child):
                    continue
                directories.append({"name": entry.name, "path": str(child)})
                if len(directories) > DIRECTORY_BROWSE_LIMIT:
                    truncated = True
                    directories.pop()
                    break
            except (OSError, PermissionError):
                continue
    directories.sort(key=lambda item: (item["name"].casefold(), item["name"]))
    return directories, truncated


def browse_directories(
    path: str | None = None,
    *,
    roots_provider: Callable[[], list[dict[str, str]]] = directory_browse_roots,
    excluded_names_provider: Callable[[], frozenset[str]] = excluded_browse_directory_names,
    symlink_rejector: Callable[[Path], None] = reject_directory_symlinks,
    link_checker: Callable[[Path], bool] = is_directory_link,
) -> dict[str, Any]:
    """只读列出服务器目录；限制单次结果数并跳过不可访问的子项。"""
    if path is None or not str(path).strip():
        roots = roots_provider()
        return {
            "path": None, "parent": None, "directories": roots,
            "limit": DIRECTORY_BROWSE_LIMIT, "truncated": len(roots) > DIRECTORY_BROWSE_LIMIT,
        }
    raw_path = str(path).strip()
    path_parts = raw_path.replace("\\", "/").split("/")
    if len(raw_path) > 4096 or "\x00" in raw_path or not os.path.isabs(raw_path) or ".." in path_parts:
        raise CleanroomException(400, "INVALID_PATH", "服务器目录必须是无路径穿越的绝对路径")
    target = Path(raw_path)
    excluded_names = excluded_names_provider()
    try:
        symlink_rejector(target)
        resolved = target.resolve(strict=True)
        if not resolved.is_dir():
            raise CleanroomException(400, "INVALID_PATH", "所选路径不是目录")
        directories, truncated = _scan_subdirectories(resolved, excluded_names, link_checker=link_checker)
    except CleanroomException:
        raise
    except FileNotFoundError as exc:
        raise CleanroomException(404, "DIRECTORY_NOT_FOUND", "服务器目录不存在") from exc
    except PermissionError as exc:
        raise CleanroomException(403, "DIRECTORY_INACCESSIBLE", "无权读取服务器目录") from exc
    except OSError as exc:
        raise CleanroomException(400, "INVALID_PATH", "服务器目录不可读取") from exc
    parent = resolved.parent
    return {
        "path": str(resolved), "parent": None if parent == resolved else str(parent),
        "directories": directories, "limit": DIRECTORY_BROWSE_LIMIT, "truncated": truncated,
    }


def move_entries_to_removed(
    state_store: storage.JsonState, target_ids: set[str], target_paths: list[str]
) -> list[dict[str, Any]]:
    """移出资源库时同步把匹配来源从活跃清单移入 removed_extra_local_entries。"""
    target_keys = _normalized_target_keys(target_paths)
    moved: list[dict[str, Any]] = []

    def update(state: dict[str, Any]) -> None:
        entries = copy.deepcopy(state.get("extra_local_entries") or [])
        removed = copy.deepcopy(state.get("removed_extra_local_entries") or [])
        remaining: list[dict[str, Any]] = []
        existing_removed_ids = {str(item.get("id") or "") for item in removed if item.get("id")}
        for entry in entries:
            if _entry_matches_targets(entry, target_ids, target_keys):
                moved.append(copy.deepcopy(entry))
                eid = str(entry.get("id") or "")
                if not eid or eid not in existing_removed_ids:
                    removed.append(copy.deepcopy(entry))
                    if eid:
                        existing_removed_ids.add(eid)
            else:
                remaining.append(entry)
        if moved:
            commit_extra_entries(state, remaining, removed_extra_local_entries=removed)

    state_store.mutate(update)
    return moved


def revert_moved_entries(
    state_store: storage.JsonState, moved_entries: list[dict[str, Any]]
) -> None:
    """移出级联失败时的补偿回滚：将刚移出的来源条目放回活跃列表。"""
    if not moved_entries:
        return
    moved_ids = {str(item.get("id") or "") for item in moved_entries if item.get("id")}

    def update(state: dict[str, Any]) -> None:
        entries = copy.deepcopy(state.get("extra_local_entries") or [])
        removed = copy.deepcopy(state.get("removed_extra_local_entries") or [])
        existing_ids = {str(item.get("id") or "") for item in entries if item.get("id")}
        restored_any = False
        for item in moved_entries:
            eid = str(item.get("id") or "")
            if not eid or eid not in existing_ids:
                entries.append(copy.deepcopy(item))
                if eid:
                    existing_ids.add(eid)
                restored_any = True
        next_removed = [item for item in removed if str(item.get("id") or "") not in moved_ids]
        if restored_any or len(next_removed) != len(removed):
            commit_extra_entries(state, entries, removed_extra_local_entries=next_removed)

    state_store.mutate(update)


def restore_removed_entries(
    state_store: storage.JsonState, target_ids: set[str], target_paths: list[str]
) -> list[dict[str, Any]]:
    """恢复资源文件夹时把匹配条目从 removed_extra_local_entries 迁回活跃列表。"""
    target_keys = _normalized_target_keys(target_paths)
    restored: list[dict[str, Any]] = []

    def update(state: dict[str, Any]) -> None:
        entries = copy.deepcopy(state.get("extra_local_entries") or [])
        removed = copy.deepcopy(state.get("removed_extra_local_entries") or [])
        existing_ids = {str(item.get("id") or "") for item in entries if item.get("id")}
        existing_keys = _normalized_target_keys([str(item.get("path") or "") for item in entries if item.get("path")])
        remaining_removed: list[dict[str, Any]] = []
        changed = False
        for entry in removed:
            if _entry_matches_targets(entry, target_ids, target_keys):
                eid = str(entry.get("id") or "")
                epath = str(entry.get("path") or "")
                ekeys = _normalized_target_keys([epath]) if epath else []
                changed = True
                if (eid and eid in existing_ids) or any(k in existing_keys for k in ekeys):
                    continue
                entries.append(copy.deepcopy(entry))
                restored.append(copy.deepcopy(entry))
                if eid:
                    existing_ids.add(eid)
                existing_keys.extend(ekeys)
            else:
                remaining_removed.append(entry)
        if changed:
            commit_extra_entries(state, entries, removed_extra_local_entries=remaining_removed)

    state_store.mutate(update)
    return restored


def list_removed_local_libraries(state_store: storage.JsonState) -> list[dict[str, Any]]:
    """返回历史已移出（removed_extra_local_entries）的逻辑库条目列表。"""
    state = state_store.read()
    result: list[dict[str, Any]] = []
    for entry in state.get("removed_extra_local_entries") or []:
        if not isinstance(entry, dict):
            continue
        eid = str(entry.get("id") or entry.get("kind") or "").strip()
        epath = str(entry.get("path") or "").strip()
        if not eid and not epath:
            continue
        result.append({
            "id": eid,
            "kind": str(entry.get("kind") or eid),
            "name": str(entry.get("name") or eid or Path(epath).name or "用户素材"),
            "path": epath,
        })
    return result


def _synthesize_removed_entry(
    state: dict[str, Any], entries: list[dict[str, Any]],
    resolved_id: str, fallback_name: str, entry_path: str,
) -> dict[str, Any]:
    new_entry = {"id": resolved_id, "kind": resolved_id, "name": fallback_name, "path": entry_path}
    entries.append(new_entry)
    names = dict(state.get("local_library_names") or {})
    prev_had_name, prev_name_val = resolved_id in names, names.get(resolved_id)
    names[resolved_id] = fallback_name
    prev_order = list(state.get("local_library_order") or [])
    order = [str(item) for item in prev_order if str(item) != resolved_id]
    order.append(resolved_id)
    commit_extra_entries(state, entries, local_library_names=names, local_library_order=order)
    return _restore_outcome(
        "synthesized", new_entry, resolved_id, fallback_name, entry_path,
        prev_had_name=prev_had_name, prev_name_val=prev_name_val, prev_order=prev_order,
    )


def restore_or_recreate_removed_entry(
    state_store: storage.JsonState,
    *, source_id: str, root_id: str, name: str, primary_path: str, alias_path: str,
) -> dict[str, Any]:
    """精确恢复单个历史 removed 来源（按 source_id 或精确路径相等，禁用前缀匹配）；缺失记录时按原 root_id 安全重建。"""
    resolved_id = str(source_id or root_id).strip()
    fallback_name = str(name or Path(primary_path or alias_path).name or resolved_id or "用户素材").strip()[:32]
    entry_path = str(primary_path or alias_path)
    exact_path_keys = _collect_exact_path_keys(primary_path, alias_path)
    outcome: dict[str, Any] = {}

    def update(state: dict[str, Any]) -> None:
        nonlocal outcome
        entries = copy.deepcopy(state.get("extra_local_entries") or [])
        removed = copy.deepcopy(state.get("removed_extra_local_entries") or [])
        existing_ids = {str(item.get("id") or "").strip() for item in entries if item.get("id")}
        matched_idx = next(
            (i for i, item in enumerate(removed) if resolved_id and str(item.get("id") or "").strip() == resolved_id),
            None,
        )
        if matched_idx is None:
            matched_idx = next(
                (i for i, item in enumerate(removed) if _entry_exact_match(item, resolved_id, exact_path_keys)),
                None,
            )
        if matched_idx is not None:
            target_entry = copy.deepcopy(removed.pop(matched_idx))
            tid = str(target_entry.get("id") or resolved_id).strip()
            if tid not in existing_ids:
                entries.append(copy.deepcopy(target_entry))
                commit_extra_entries(state, entries, removed_extra_local_entries=removed)
                outcome = _restore_outcome("restored", target_entry, tid, fallback_name, entry_path)
                return
            state["removed_extra_local_entries"] = removed
            state["revision"] = int(state.get("revision", 1)) + 1
            existing = next((item for item in entries if str(item.get("id") or "").strip() == tid), target_entry)
            outcome = _restore_outcome("existing", existing, tid, fallback_name, entry_path)
            return
        for existing in entries:
            if _entry_exact_match(existing, resolved_id, exact_path_keys):
                outcome = _restore_outcome("existing", existing, resolved_id, fallback_name, entry_path)
                return
        outcome = _synthesize_removed_entry(state, entries, resolved_id, fallback_name, entry_path)

    state_store.mutate(update)
    return outcome


def _rollback_restored_entries(state_store: storage.JsonState, exact_ids: set[str]) -> None:
    def move_back_exact(state: dict[str, Any]) -> None:
        cur_entries = copy.deepcopy(state.get("extra_local_entries") or [])
        cur_removed = copy.deepcopy(state.get("removed_extra_local_entries") or [])
        removed_ids = {str(item.get("id") or "").strip() for item in cur_removed if item.get("id")}
        next_entries: list[dict[str, Any]] = []
        moved = False
        for item in cur_entries:
            eid = str(item.get("id") or "").strip()
            if eid in exact_ids:
                if eid not in removed_ids:
                    cur_removed.append(copy.deepcopy(item))
                    removed_ids.add(eid)
                moved = True
            else:
                next_entries.append(item)
        if moved:
            commit_extra_entries(state, next_entries, removed_extra_local_entries=cur_removed)

    state_store.mutate(move_back_exact)


def _rollback_synthesized_entry(
    state_store: storage.JsonState, synth_id: str, token: dict[str, Any]
) -> None:
    prev_had_name = bool(token.get("prev_had_name"))
    prev_name_val = token.get("prev_name_val")
    prev_order = token.get("prev_order")

    def remove_synth(state: dict[str, Any]) -> None:
        cur_entries = copy.deepcopy(state.get("extra_local_entries") or [])
        next_entries = [item for item in cur_entries if str(item.get("id") or "").strip() != synth_id]
        if len(next_entries) == len(cur_entries):
            return
        names = dict(state.get("local_library_names") or {})
        if prev_had_name:
            names[synth_id] = prev_name_val
        else:
            names.pop(synth_id, None)
        order = (
            list(prev_order)
            if isinstance(prev_order, list)
            else [str(item) for item in (state.get("local_library_order") or []) if str(item) != synth_id]
        )
        commit_extra_entries(state, next_entries, local_library_names=names, local_library_order=order)

    state_store.mutate(remove_synth)


def rollback_restored_entry(state_store: storage.JsonState, token: dict[str, Any] | None) -> None:
    """恢复历史来源后续写盘失败时的精确补偿回滚（仅按精确 ID 逆向迁移，绝不用路径前缀扫动兄弟/子来源）。"""
    if not token:
        return
    action = token.get("action")
    entries = token.get("entries") or []
    if action == "restored" and entries:
        exact_ids = {str(item.get("id") or "").strip() for item in entries if str(item.get("id") or "").strip()}
        if exact_ids:
            _rollback_restored_entries(state_store, exact_ids)
    elif action == "synthesized" and entries:
        synth_id = str(entries[0].get("id") or "").strip()
        if synth_id:
            _rollback_synthesized_entry(state_store, synth_id, token)


def purge_entries(
    state_store: storage.JsonState, target_ids: set[str], target_paths: list[str]
) -> None:
    """清除索引时同步清理活跃与已移出列表中的全部关联来源与元数据。"""
    target_keys = _normalized_target_keys(target_paths)

    def update(state: dict[str, Any]) -> None:
        entries = copy.deepcopy(state.get("extra_local_entries") or [])
        removed = copy.deepcopy(state.get("removed_extra_local_entries") or [])
        purged_ids = set(target_ids)
        next_entries = [e for e in entries if not _entry_matches_targets(e, target_ids, target_keys)]
        next_removed = [e for e in removed if not _entry_matches_targets(e, target_ids, target_keys)]
        for e in entries + removed:
            if _entry_matches_targets(e, target_ids, target_keys) and e.get("id"):
                purged_ids.add(str(e["id"]))
        names = {k: v for k, v in (state.get("local_library_names") or {}).items() if str(k) not in purged_ids}
        order = [str(item) for item in (state.get("local_library_order") or []) if str(item) not in purged_ids]
        read_only = {k: v for k, v in (state.get("local_library_read_only") or {}).items() if str(k) not in purged_ids}
        hidden_root_keys = [
            key for key in (state.get("hidden_asset_root_keys") or [])
            if not _path_matches_target_keys(str(key), target_keys)
        ]
        if (
            len(next_entries) == len(entries)
            and len(next_removed) == len(removed)
            and names == (state.get("local_library_names") or {})
            and order == (state.get("local_library_order") or [])
            and read_only == (state.get("local_library_read_only") or {})
            and hidden_root_keys == (state.get("hidden_asset_root_keys") or [])
        ):
            return
        commit_extra_entries(
            state, next_entries, removed_extra_local_entries=next_removed,
            local_library_names=names, local_library_order=order,
            local_library_read_only=read_only, hidden_asset_root_keys=hidden_root_keys,
        )

    state_store.mutate(update)
