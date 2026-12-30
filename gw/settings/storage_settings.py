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

"""存储/目录设置的原子 JSON 快照与 CAS 版本控制服务。"""

from __future__ import annotations

import contextlib
import copy
import shutil
from pathlib import Path
from typing import Any

from gw.core import storage
from gw.core.errors import CleanroomException
from gw.settings.directory_browser import (
    DIRECTORY_BROWSE_LIMIT,
    browse_directories as _browse_directories,
    commit_extra_entries as _commit_extra_entries,
    directory_browse_roots as _directory_browse_roots,
    excluded_browse_directory_names as _excluded_browse_directory_names,
    is_directory_link as _is_directory_link,
    list_removed_local_libraries as _list_removed_local_libraries,
    move_entries_to_removed as _move_entries_to_removed,
    purge_entries as _purge_entries,
    reject_directory_symlinks as _reject_directory_symlinks,
    restore_or_recreate_removed_entry as _restore_or_recreate_removed_entry,
    restore_removed_entries as _restore_removed_entries,
    revert_moved_entries as _revert_moved_entries,
    rollback_restored_entry as _rollback_restored_entry,
)
from gw.settings.models import (
    DATA_STATUS_NOT_CONFIGURED,
    DATA_STATUS_OK,
    GAP_STORAGE_SETTINGS_SOURCE,
    ProjectsRootSnapshot,
    ProjectsRootUpdateRequest,
    StorageSettingsPatchRequest,
    StorageSettingsSnapshot,
)
from gw.settings.providers import (
    _conflict,
    _require_positive_version,
    _resolve_expected_version,
)
from gw.settings.root_cascade import (
    _normalize_hidden_asset_root_keys,
    _stop_index_jobs_and_invalidate_caches,
    register_root_cascade_hooks,
)

__all__ = [
    "DIRECTORY_BROWSE_LIMIT",
    "StorageSettingsService",
    "default_storage_settings_service",
    "register_root_cascade_hooks",
]


def _collect_removed_extra_sources(
    old_entries: list[dict[str, Any]], entries: list[dict[str, Any]]
) -> list[tuple[str, str]]:
    new_ids = {str(entry.get("id") or "") for entry in entries if entry.get("id")}
    new_keys: set[str] = set()
    for entry in entries:
        if entry.get("path"):
            with contextlib.suppress(Exception):  # 忽略无法标准化的路径项
                new_keys.add(storage.directory_path_key(str(entry["path"])))
    removed: list[tuple[str, str]] = []
    for old in old_entries:
        old_id = str(old.get("id") or "")
        old_path = str(old.get("path") or "")
        old_key = ""
        if old_path:
            with contextlib.suppress(Exception):
                old_key = storage.directory_path_key(old_path)
        if old_id and old_id not in new_ids and (not old_key or old_key not in new_keys):
            removed.append((old_id, old_path))
    return removed


def _resolve_patch_projects_root(
    state: dict[str, Any], payload: StorageSettingsPatchRequest
) -> str | None:
    if payload.clear_projects_root and payload.projects_root is not None and payload.projects_root.strip():
        raise CleanroomException(400, "INVALID_REQUEST", "clear_projects_root 与 projects_root 不能同时提供")
    if payload.clear_projects_root:
        return None
    if payload.projects_root is not None:
        raw_pr = payload.projects_root.strip()
        if not raw_pr:
            return None
        return str(storage.validate_projects_root(raw_pr, allow_create=True, check_writable=True))
    return state.get("projects_root")


class StorageSettingsService:
    """存储/目录设置的原子JSON快照与 CAS 版本服务。"""

    def __init__(self) -> None:
        self._state = storage.JsonState("storage_settings", self._empty_state)

    @staticmethod
    def _empty_state() -> dict[str, Any]:
        return {
            "revision": 1,
            "configured": False,
            "dirs": {},
            "defaults": {},
            "extra_local_entries": [],
            "removed_extra_local_entries": [],
            "local_library_names": {},
            "local_library_order": [],
            "local_library_read_only": {},
            "hidden_asset_root_keys": [],
            "projects_root": None,
        }

    def get_snapshot(self) -> StorageSettingsSnapshot:
        """返回存储设置真值快照；无真实来源时如实标记未配置。"""
        return self._build_snapshot(self._state.read())

    @staticmethod
    def _directory_browse_roots() -> list[dict[str, str]]:
        return _directory_browse_roots()

    @staticmethod
    def _is_directory_link(path: Path, info: Any | None = None) -> bool:
        return _is_directory_link(path, info)

    @staticmethod
    def _reject_directory_symlinks(path: Path) -> None:
        _reject_directory_symlinks(path)

    @staticmethod
    def _excluded_browse_directory_names() -> frozenset[str]:
        return _excluded_browse_directory_names()

    def browse_directories(self, path: str | None = None) -> dict[str, Any]:
        """只读列出服务器目录；限制单次结果数并跳过不可访问的子项。"""
        return _browse_directories(path)

    @staticmethod
    def _build_snapshot(state: dict[str, Any]) -> StorageSettingsSnapshot:
        dirs = copy.deepcopy(state.get("dirs") or {})
        entries = copy.deepcopy(state.get("extra_local_entries") or [])
        configured = bool(state.get("configured", False))
        revision = int(state.get("revision", 1))
        names = dict(state.get("local_library_names") or {})
        snapshot_data: dict[str, Any] = dict(
            configured=configured,
            revision=revision,
            dirs=dirs,
            defaults=copy.deepcopy(state.get("defaults") or {}),
            extra_local_dirs=[entry.get("path", "") for entry in entries],
            extra_local_entries=entries,
            local_library_names=names,
            local_library_order=list(state.get("local_library_order") or []),
            local_library_read_only=dict(state.get("local_library_read_only") or {}),
            local_libraries=StorageSettingsService._build_local_libraries(dirs, entries, names, configured),
            data_status=DATA_STATUS_OK if configured else DATA_STATUS_NOT_CONFIGURED,
            data_gaps=[] if configured else [GAP_STORAGE_SETTINGS_SOURCE],
        )
        if configured:
            snapshot_data["hidden_asset_root_keys"] = list(state.get("hidden_asset_root_keys") or [])
        if state.get("projects_root"):
            snapshot_data["projects_root"] = str(state["projects_root"])
        return StorageSettingsSnapshot(**snapshot_data)

    @staticmethod
    def _probe_disk_usage(path: Path) -> tuple[int | None, int | None]:
        """探测目标目录所在磁盘的可用空间与总空间；不可读时诚实返回 (None, None)。"""
        target = path
        if not target.exists():
            if not target.parent.exists():
                return None, None
            target = target.parent
        try:
            usage = shutil.disk_usage(target)
        except OSError:
            return None, None
        return int(usage.free), int(usage.total)

    @classmethod
    def _build_projects_root_snapshot(cls, state: dict[str, Any]) -> ProjectsRootSnapshot:
        """基于 storage_settings 状态构建项目媒体根路径快照（fail-closed 校验已保存路径）。"""
        revision = int(state.get("revision", 1))
        default_dir = storage.default_projects_root()
        raw_root = state.get("projects_root")
        base = dict(default_projects_root=str(default_dir), revision=revision)
        if raw_root is None or (isinstance(raw_root, str) and not raw_root.strip()):
            free_b, total_b = cls._probe_disk_usage(default_dir)
            return ProjectsRootSnapshot(
                configured=False, projects_root=None, effective_projects_root=str(default_dir),
                source="default", disk_free_bytes=free_b, disk_total_bytes=total_b,
                status="ok", error_code=None, error_message=None, **base,
            )
        if not isinstance(raw_root, str):
            return ProjectsRootSnapshot(
                configured=True, projects_root=None, effective_projects_root="",
                source="invalid", disk_free_bytes=None, disk_total_bytes=None,
                status="invalid", error_code="PROJECTS_ROOT_UNAVAILABLE",
                error_message="已保存的项目媒体根路径配置格式无效", **base,
            )
        try:
            validated = storage.validate_projects_root(raw_root, allow_create=False, check_writable=False)
        except CleanroomException as exc:
            return ProjectsRootSnapshot(
                configured=True, projects_root=raw_root, effective_projects_root=raw_root,
                source="invalid", disk_free_bytes=None, disk_total_bytes=None,
                status="invalid", error_code=exc.code, error_message=exc.message, **base,
            )
        free_b, total_b = cls._probe_disk_usage(validated)
        return ProjectsRootSnapshot(
            configured=True, projects_root=str(validated), effective_projects_root=str(validated),
            source="custom", disk_free_bytes=free_b, disk_total_bytes=total_b,
            status="ok", error_code=None, error_message=None, **base,
        )

    def _read_checked_state_locked(self) -> dict[str, Any]:
        """在锁内严格读取 storage_settings.json；损坏时 fail-closed 抛 503，绝不静默重置。"""
        state, ok = storage.load_with_status("storage_settings", None)
        if not ok or (state is not None and not isinstance(state, dict)):
            raise CleanroomException(
                503, "STORAGE_SETTINGS_CORRUPT", "存储配置文件损坏或不可读取，已拒绝覆盖原文件"
            )
        return copy.deepcopy(state) if state is not None else self._empty_state()

    def get_projects_root(self) -> ProjectsRootSnapshot:
        """读取项目媒体根路径配置快照；配置文件损坏时 fail-closed 返回 503。"""
        with storage.namespace_lock("storage_settings"):
            state = self._read_checked_state_locked()
        return self._build_projects_root_snapshot(state)

    def update_projects_root(self, payload: ProjectsRootUpdateRequest) -> ProjectsRootSnapshot:
        """更新或恢复默认项目媒体根路径；严格校验路径安全性与 CAS revision。"""
        expected = payload.expected_version if payload.expected_version is not None else payload.expected_revision
        _require_positive_version(expected, "项目媒体根路径设置")
        if payload.reset_default and payload.projects_root is not None and payload.projects_root.strip():
            raise CleanroomException(400, "INVALID_REQUEST", "reset_default 与自定义 projects_root 不能同时提供")
        if payload.reset_default or payload.projects_root is None:
            new_root: str | None = None
        else:
            raw = payload.projects_root.strip()
            if not raw:
                raise CleanroomException(
                    400, "INVALID_PROJECTS_ROOT", "项目媒体根路径不能为空；如需恢复默认请点击恢复默认"
                )
            new_root = str(storage.validate_projects_root(raw, allow_create=True, check_writable=True))
        with storage.namespace_lock("storage_settings"):
            state = self._read_checked_state_locked()
            revision = int(state.get("revision", 1))
            if expected != revision:
                raise _conflict(
                    "VERSION_CONFLICT", expected, revision,
                    f"项目媒体根路径设置版本冲突（期望 {expected}，当前 {revision}），请重新读取后重试",
                )
            state["projects_root"] = new_root
            state["revision"] = revision + 1
            try:
                storage.save("storage_settings", state)
            except OSError as exc:
                raise CleanroomException(503, "STORAGE_WRITE_FAILED", "保存项目媒体根路径失败，原配置未变更") from exc
            return self._build_projects_root_snapshot(state)

    @staticmethod
    def _build_local_libraries(
        dirs: dict[str, Any], entries: list[dict[str, Any]], names: dict[str, str], configured: bool
    ) -> list[dict[str, Any]]:
        """把本地目录与附加来源投影为前端直接可用的本地素材库列表。"""
        libraries: list[dict[str, Any]] = []
        local_path = str(dirs.get("local") or "").strip()
        if local_path or configured:
            libraries.append({"id": "local", "kind": "local", "name": names.get("local") or "本地上传", "path": local_path})
        for index, entry in enumerate(entries):
            entry_id = str(entry.get("id") or entry.get("kind") or f"local_extra_{index}")
            libraries.append({
                "id": entry_id,
                "kind": str(entry.get("kind") or entry_id),
                "name": names.get(entry_id) or entry.get("name") or f"素材来源 {index + 1}",
                "path": str(entry.get("path") or ""),
            })
        return libraries

    def patch(self, payload: StorageSettingsPatchRequest) -> StorageSettingsSnapshot:
        """更新存储设置；CAS 冲突失败关闭，成功则 revision 递增。"""
        if payload.hidden_asset_root_id is not None or payload.hidden_asset_hidden is not None:
            raise CleanroomException(400, "INVALID_REQUEST", "挂载根显隐命令必须经由存储设置 API 解析")
        expected = _resolve_expected_version(payload)
        _require_positive_version(expected, "存储设置")
        removed_sources: list[tuple[str, str]] = []

        def update(state: dict[str, Any]) -> StorageSettingsSnapshot:
            nonlocal removed_sources
            revision = int(state.get("revision", 1))
            if expected != revision:
                raise _conflict(
                    "VERSION_CONFLICT", expected, revision,
                    f"存储设置版本冲突（期望 {expected}，当前 {revision}），请重新读取后重试",
                )
            dirs = copy.deepcopy(state.get("dirs") or {})
            old_entries = copy.deepcopy(state.get("extra_local_entries") or [])
            entries = copy.deepcopy(old_entries)
            names = dict(state.get("local_library_names") or {})
            order = list(state.get("local_library_order") or [])
            read_only = dict(state.get("local_library_read_only") or {})
            hidden_root_keys = list(state.get("hidden_asset_root_keys") or [])
            if payload.dirs is not None:
                dirs = self._normalize_directory_mapping(payload.dirs)
            if payload.extra_local_entries is not None:
                entries = self._normalize_extra_local_entries(payload.extra_local_entries)
                dirs["extra_local_dirs"] = [entry["path"] for entry in entries]
                removed_sources = _collect_removed_extra_sources(old_entries, entries)
            if payload.local_library_names is not None:
                names = {str(k): str(v) for k, v in payload.local_library_names.items()}
            if payload.local_library_order is not None:
                order = [str(item) for item in payload.local_library_order]
            if payload.local_library_read_only is not None:
                read_only = dict(payload.local_library_read_only)
            if payload.hidden_asset_root_keys is not None:
                hidden_root_keys = _normalize_hidden_asset_root_keys(payload.hidden_asset_root_keys)
            projects_root = _resolve_patch_projects_root(state, payload)
            state.update({
                "dirs": dirs, "extra_local_entries": entries, "local_library_names": names,
                "local_library_order": order, "local_library_read_only": read_only,
                "hidden_asset_root_keys": hidden_root_keys, "projects_root": projects_root,
                "configured": True, "revision": revision + 1,
            })
            return self._build_snapshot(state)

        snapshot = self._state.mutate(update)
        if removed_sources:
            _stop_index_jobs_and_invalidate_caches(
                {sid for sid, _ in removed_sources if sid},
                [path for _, path in removed_sources if path],
            )
        return snapshot

    def register_resource_folder_entry(
        self, entry: dict[str, Any], name: str, expected_version: int, operation_id: str
    ) -> StorageSettingsSnapshot:
        """为单次资源文件夹登记写入可精确补偿的来源归属。"""
        source_id = str(entry.get("id") or "").strip()
        path = storage.validate_mount(storage.normalize_directory_path(str(entry.get("path") or "")))

        def update(state: dict[str, Any]) -> StorageSettingsSnapshot:
            revision = int(state.get("revision", 1))
            if expected_version != revision:
                raise _conflict(
                    "VERSION_CONFLICT", expected_version, revision,
                    f"存储设置版本冲突（期望 {expected_version}，当前 {revision}），请重新读取后重试",
                )
            entries = copy.deepcopy(state.get("extra_local_entries") or [])
            if any(
                str(item.get("id") or "") == source_id
                or (item.get("path") and storage.directory_path_key(str(item["path"])) == storage.directory_path_key(path))
                for item in entries
            ):
                raise CleanroomException(409, "ASSET_ROOT_ALREADY_REGISTERED", "该目录已登记为素材来源")
            normalized_entry = copy.deepcopy(entry)
            normalized_entry["path"] = path
            entries.append(normalized_entry)
            names = dict(state.get("local_library_names") or {})
            names[source_id] = name
            order = [str(item) for item in state.get("local_library_order") or [] if str(item) != source_id]
            order.append(source_id)
            owners = dict(state.get("resource_folder_registration_owners") or {})
            owners[source_id] = operation_id
            registration_meta = dict(state.get("resource_folder_registration_meta") or {})
            registration_meta[operation_id] = {
                "configured_before": bool(state.get("configured", False)),
                "registered_revision": revision + 1,
            }
            _commit_extra_entries(
                state, entries, local_library_names=names, local_library_order=order,
                resource_folder_registration_owners=owners,
                resource_folder_registration_meta=registration_meta, configured=True,
            )
            return self._build_snapshot(state)

        return self._state.mutate(update)

    def finish_resource_folder_registration(
        self, source_id: str, path: str, operation_id: str, *, rollback: bool
    ) -> bool:
        """清理登记标记；仅回滚仍由同一操作创建且身份未变的来源。"""
        changed = False
        target_key = storage.directory_path_key(path)

        def update(state: dict[str, Any]) -> None:
            nonlocal changed
            owners = dict(state.get("resource_folder_registration_owners") or {})
            if owners.get(source_id) != operation_id:
                return
            registration_meta = dict(state.get("resource_folder_registration_meta") or {})
            meta = registration_meta.pop(operation_id, {})
            entries = copy.deepcopy(state.get("extra_local_entries") or [])
            exact = next((item for item in entries if str(item.get("id") or "") == source_id), None)
            if exact is None or storage.directory_path_key(str(exact.get("path") or "")) != target_key:
                owners.pop(source_id, None)
                state["resource_folder_registration_owners"] = owners
                state["resource_folder_registration_meta"] = registration_meta
                changed = True
                return
            extra: dict[str, Any] = {}
            if rollback:
                revision = int(state.get("revision", 1))
                entries = [item for item in entries if str(item.get("id") or "") != source_id]
                names = dict(state.get("local_library_names") or {})
                names.pop(source_id, None)
                order = [str(item) for item in state.get("local_library_order") or [] if str(item) != source_id]
                read_only = dict(state.get("local_library_read_only") or {})
                read_only.pop(source_id, None)
                extra.update(local_library_names=names, local_library_order=order, local_library_read_only=read_only)
                if revision == meta.get("registered_revision"):
                    extra["configured"] = bool(meta.get("configured_before", False))
            owners.pop(source_id, None)
            extra.update(resource_folder_registration_owners=owners, resource_folder_registration_meta=registration_meta)
            if rollback:
                _commit_extra_entries(state, entries, **extra)
            else:
                state.update(extra)
                state["revision"] = int(state.get("revision", 1)) + 1
            changed = True

        self._state.mutate(update)
        return changed

    def move_entries_to_removed(self, target_ids: set[str], target_paths: list[str]) -> list[dict[str, Any]]:
        return _move_entries_to_removed(self._state, target_ids, target_paths)

    def revert_moved_entries(self, moved_entries: list[dict[str, Any]]) -> None:
        _revert_moved_entries(self._state, moved_entries)

    def restore_removed_entries(self, target_ids: set[str], target_paths: list[str]) -> list[dict[str, Any]]:
        return _restore_removed_entries(self._state, target_ids, target_paths)

    def list_removed_local_libraries(self) -> list[dict[str, Any]]:
        return _list_removed_local_libraries(self._state)

    def restore_or_recreate_removed_entry(
        self, *, source_id: str, root_id: str, name: str, primary_path: str, alias_path: str,
    ) -> dict[str, Any]:
        return _restore_or_recreate_removed_entry(
            self._state,
            source_id=source_id,
            root_id=root_id,
            name=name,
            primary_path=primary_path,
            alias_path=alias_path,
        )

    def rollback_restored_entry(self, token: dict[str, Any] | None) -> None:
        _rollback_restored_entry(self._state, token)

    def purge_entries(self, target_ids: set[str], target_paths: list[str]) -> None:
        _purge_entries(self._state, target_ids, target_paths)

    @staticmethod
    def _normalize_directory_mapping(dirs: dict[str, Any]) -> dict[str, Any]:
        def normalize(value: Any, *, mount: bool = False) -> Any:
            if isinstance(value, str):
                if not value.strip():
                    return ""
                normalized = storage.normalize_directory_path(value)
                return storage.validate_mount(normalized) if mount else storage.validate_directory_path(normalized)
            if isinstance(value, list):
                return [normalize(item, mount=mount) for item in value]
            if value is None:
                return None
            raise CleanroomException(400, "INVALID_PATH", "目录必须是绝对路径")

        return {
            str(key): normalize(value, mount=str(key) in {"local", "extra_local_dirs"})
            for key, value in dirs.items()
        }

    @staticmethod
    def _normalize_extra_local_entries(entries: list[dict[str, Any]]) -> list[dict[str, Any]]:
        normalized: list[dict[str, Any]] = []
        for entry in entries:
            if not isinstance(entry, dict) or not isinstance(entry.get("path"), str):
                raise CleanroomException(400, "INVALID_PATH", "素材目录必须是绝对路径")
            path = storage.normalize_directory_path(entry["path"])
            normalized_entry = copy.deepcopy(entry)
            normalized_entry["path"] = storage.validate_mount(path)
            normalized.append(normalized_entry)
        return normalized


default_storage_settings_service = StorageSettingsService()
