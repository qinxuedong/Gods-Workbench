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

"""环境变量只读根与持久化允许根的 CAS 管理、级联移出与清除恢复服务。"""

from __future__ import annotations

import contextlib
import sys
from pathlib import Path
from typing import Any

from gw.core import storage
from gw.core.errors import CleanroomException
from gw.settings.models import (
    StorageAllowedRoot,
    StorageAllowedRootDeleteRequest,
    StorageAllowedRootRequest,
    StorageAllowedRootsSnapshot,
)
from gw.settings.providers import _conflict
from gw.settings.root_cascade import (
    _DEFAULT_CASCADE_HOOKS,
    _alias_candidates,
    _deduplicate_root_records,
    _entry_matches_targets,
    _normalized_target_keys,
    _path_matches_target_keys,
    _path_status,
    _probing_status,
    _reject_disallowed_resource_folder,
    _reject_if_purging,
    _require_available_mount,
    _stop_index_jobs_and_invalidate_caches,
    _system_root_ids,
    collect_root_cascade_targets,
    delete_purge_media_caches,
)
from gw.settings.storage_settings import (
    StorageSettingsService,
    default_storage_settings_service,
)


def _storage_settings_service() -> StorageSettingsService:
    """动态解析门面单例，保证对 gw.settings.service.default_storage_settings_service 的测试替换生效。"""
    facade = sys.modules.get("gw.settings.service")
    return getattr(facade, "default_storage_settings_service", default_storage_settings_service)


class StorageAllowedRootsService:
    """环境变量只读根与持久化允许根的 CAS 管理服务。"""

    def __init__(self) -> None:
        self._state = storage.JsonState("allowed_roots", self._empty_state)

    @staticmethod
    def _empty_state() -> dict[str, Any]:
        if (storage.data_root() / "allowed_roots.json").exists():
            raise CleanroomException(
                503,
                "ALLOWED_ROOTS_STORAGE_UNAVAILABLE",
                "允许根配置无法读取，未覆盖已有配置",
            )
        return {"schema_version": 1, "revision": 1, "roots": [], "system_aliases": {}}

    @staticmethod
    def _expected_version(state: dict[str, Any], expected: int) -> int:
        current = int(state.get("revision", 1))
        if expected != current:
            raise _conflict(
                "VERSION_CONFLICT",
                expected,
                current,
                f"允许根版本冲突（期望 {expected}，当前 {current}），请重新读取后重试",
            )
        return current

    @staticmethod
    def _path_status(path: str) -> dict[str, str | bool]:
        return _path_status(path)

    def _collect_root_cascade_targets(
        self,
        root_id: str,
        roots_state: dict[str, Any],
        purging_markers: dict[str, Any] | None = None,
    ) -> tuple[set[str], list[str], str]:
        return collect_root_cascade_targets(
            root_id,
            roots_state,
            lambda: _storage_settings_service()._state.read(),
            purging_markers=purging_markers,
        )

    def active_identities_for_root(self, root_id: str) -> list[str]:
        """返回恢复/重扫时归属该允许根的活跃身份 ID 列表（含 local_extra_*）。"""
        roots_state = self._state.read()
        target_ids, target_paths, _ = self._collect_root_cascade_targets(root_id, roots_state)
        target_keys = _normalized_target_keys(target_paths)
        identities = [root_id]
        with contextlib.suppress(Exception):  # 设置快照不可用时保留已收集身份
            snapshot = _storage_settings_service().get_snapshot()
            for entry in snapshot.extra_local_entries:
                if _entry_matches_targets(entry, target_ids, target_keys):
                    eid = str(entry.get("id") or "").strip()
                    if eid and eid not in identities:
                        identities.append(eid)
        return identities

    def _build_persistent_root_item(
        self, record: dict[str, Any], purging_markers: dict[str, Any], *, probe: bool
    ) -> StorageAllowedRoot:
        rid = str(record.get("id") or "")
        active = bool(record.get("active"))
        path_text = str(record.get("path") or "")
        aliases = [str(item) for item in record.get("aliases", [])]
        if rid in purging_markers:
            active = False
            status: dict[str, Any] = {
                "availability": "removed",
                "availability_reason": "PURGE_INCOMPLETE",
                "availability_message": "上次清除索引未完成，请重试清除索引",
            }
            candidates: list[dict[str, Any]] = []
        elif active:
            status = self._path_status(path_text) if probe else _probing_status()
            candidates = _alias_candidates(path_text, aliases) if probe else []
        else:
            status = {
                "availability": "removed",
                "availability_reason": "MOUNT_ROOT_REMOVED",
                "availability_message": "允许根已移除；已有索引与源文件保留",
            }
            candidates = []
        return StorageAllowedRoot(
            id=rid, path=path_text, source="persistent", read_only=False,
            active=active, aliases=aliases, alias_candidates=candidates, **status,
        )

    def get_snapshot(self, *, probe: bool = True) -> StorageAllowedRootsSnapshot:
        state = self._state.read()
        try:
            purging_markers = _DEFAULT_CASCADE_HOOKS["purging_root_markers"]()
        except Exception:
            purging_markers = {}
        if not isinstance(purging_markers, dict):
            purging_markers = {}

        roots: list[StorageAllowedRoot] = []
        for path in storage.environment_allowed_roots():
            path_text = str(path)
            root_id = storage.root_identity_id(path)
            aliases = [str(item) for item in state.get("system_aliases", {}).get(root_id, [])]
            roots.append(
                StorageAllowedRoot(
                    id=root_id, path=path_text, source="system", read_only=True, aliases=aliases,
                    alias_candidates=_alias_candidates(path_text, aliases) if probe else [],
                    **(self._path_status(path_text) if probe else _probing_status()),
                )
            )
        clean_records = _deduplicate_root_records(state.get("roots", []))
        seen_persistent_ids = {str(record.get("id") or "") for record in clean_records}
        for record in clean_records:
            roots.append(self._build_persistent_root_item(record, purging_markers, probe=probe))
        # 崩溃重启恢复投影：删完 allowed_roots 后、清墓碑前退出时，重启后仍暴露 PURGE_INCOMPLETE 以支持幂等重放。
        for pid, pmeta in sorted(purging_markers.items()):
            if pid in seen_persistent_ids or not isinstance(pmeta, dict):
                continue
            roots.append(
                StorageAllowedRoot(
                    id=str(pid), path=str(pmeta.get("primary_path") or ""), source="persistent",
                    read_only=False, active=False, aliases=[], alias_candidates=[],
                    availability="removed", availability_reason="PURGE_INCOMPLETE",
                    availability_message="上次清除索引未完成，请重试清除索引",
                )
            )
        return StorageAllowedRootsSnapshot(revision=int(state.get("revision", 1)), roots=roots)

    def add_root(
        self, payload: StorageAllowedRootRequest, *, registration_operation_id: str | None = None
    ) -> StorageAllowedRootsSnapshot:
        normalized = _reject_disallowed_resource_folder(payload.path, strict_normalize=True)
        _require_available_mount(normalized)
        target_key = storage.directory_path_key(normalized)
        system_keys = {storage.directory_path_key(str(root)) for root in storage.environment_allowed_roots()}
        if target_key in system_keys:
            raise CleanroomException(409, "ALLOWED_ROOT_ALREADY_REGISTERED", "该目录已登记为允许根")
        candidate_id = storage.root_identity_id(Path(normalized))
        purging_markers = _DEFAULT_CASCADE_HOOKS["purging_root_markers"]()
        if candidate_id in purging_markers or any(
            _path_matches_target_keys(normalized, _normalized_target_keys(meta.get("target_paths") or []))
            for meta in purging_markers.values()
            if isinstance(meta, dict)
        ):
            raise CleanroomException(
                409, "PURGE_IN_PROGRESS", "该资源文件夹上次清除索引未完成，请先完成清除索引"
            )
        reactivated_id: str | None = None

        def update(state: dict[str, Any]) -> None:
            nonlocal reactivated_id
            current = self._expected_version(state, payload.expected_version)
            state["roots"] = _deduplicate_root_records(state.get("roots", []))
            existing_active, existing_inactive = None, None
            for record in state.get("roots", []):
                rec_keys = {storage.directory_path_key(str(record.get("path") or ""))}
                rec_keys.update(storage.directory_path_key(str(alias)) for alias in record.get("aliases", []))
                if target_key in rec_keys:
                    if record.get("active"):
                        existing_active = record
                        break
                    existing_inactive = record
            if existing_active is not None:
                raise CleanroomException(409, "ALLOWED_ROOT_ALREADY_REGISTERED", "该目录已登记为允许根")
            if existing_inactive is not None:
                if registration_operation_id:
                    raise CleanroomException(409, "MOUNT_ROOT_REMOVED", "已移除的允许根须先单独确认恢复")
                existing_inactive["active"] = True
                existing_inactive["path"] = normalized
                existing_inactive["network_mount"] = storage._is_network_path(normalized)
                reactivated_id = str(existing_inactive.get("id") or "")
            else:
                record = {
                    "id": storage.root_identity_id(Path(normalized)),
                    "path": normalized,
                    "aliases": [],
                    "active": True,
                    "network_mount": storage._is_network_path(normalized),
                }
                if registration_operation_id:
                    record["_resource_folder_registration_id"] = registration_operation_id
                state.setdefault("roots", []).append(record)
            state["revision"] = current + 1

        self._state.mutate(update)
        if reactivated_id:
            _storage_settings_service().restore_removed_entries({reactivated_id}, [normalized])
        _DEFAULT_CASCADE_HOOKS["invalidate_caches"]()
        return self.get_snapshot()

    def finish_resource_folder_registration(
        self, root_id: str, path: str, operation_id: str, *, rollback: bool
    ) -> bool:
        """仅处理登记操作标记的允许根；不会移出来源或触碰素材文件。"""
        changed = False
        target_key = storage.directory_path_key(path)

        def update(state: dict[str, Any]) -> None:
            nonlocal changed
            records = _deduplicate_root_records(state.get("roots", []))
            for record in records:
                if (
                    str(record.get("id") or "") == root_id
                    and storage.directory_path_key(str(record.get("path") or "")) == target_key
                    and record.get("_resource_folder_registration_id") == operation_id
                ):
                    if rollback and record.get("active") and not record.get("aliases"):
                        records.remove(record)
                    else:
                        record.pop("_resource_folder_registration_id", None)
                    state["roots"] = records
                    state["revision"] = int(state.get("revision", 1)) + 1
                    changed = True
                    return

        self._state.mutate(update)
        if changed:
            _DEFAULT_CASCADE_HOOKS["invalidate_caches"]()
        return changed

    def _rollback_active_flag(
        self, root_id: str, mutated_revision: int | None, *, active: bool, aliases: list[str] | None = None
    ) -> None:
        def rollback(state: dict[str, Any]) -> None:
            if mutated_revision is not None and int(state.get("revision", 1)) != mutated_revision:
                return
            rec = next((item for item in state.get("roots", []) if item.get("id") == root_id), None)
            if rec is not None:
                rec["active"] = active
                if aliases is not None:
                    rec["aliases"] = aliases
                state["revision"] = int(state.get("revision", 1)) + 1

        with contextlib.suppress(Exception):  # 回滚失败不掩盖原始异常
            self._state.mutate(rollback)

    def remove_root(
        self, root_id: str, payload: StorageAllowedRootDeleteRequest
    ) -> StorageAllowedRootsSnapshot:
        if root_id in _system_root_ids():
            raise CleanroomException(403, "SYSTEM_ROOT_READ_ONLY", "环境变量系统根为只读，不能移除")
        _reject_if_purging(root_id)
        initial_state = self._state.read()
        target_ids, target_paths, _ = self._collect_root_cascade_targets(root_id, initial_state)
        prev_aliases: list[str] = []
        mutated_revision: int | None = None

        def update(state: dict[str, Any]) -> None:
            nonlocal prev_aliases, mutated_revision
            current = self._expected_version(state, payload.expected_version)
            state["roots"] = _deduplicate_root_records(state.get("roots", []))
            record = next(
                (item for item in state.get("roots", []) if item.get("id") == root_id and item.get("active")),
                None,
            )
            if record is None:
                raise CleanroomException(404, "ROOT_NOT_FOUND", "允许根不存在或已移除")
            prev_aliases = [str(item) for item in record.get("aliases") or []]
            record["active"] = False
            record["aliases"] = []
            mutated_revision = current + 1
            state["revision"] = mutated_revision

        self._state.mutate(update)
        try:
            _storage_settings_service().move_entries_to_removed(target_ids, target_paths)
        except Exception:
            # 补偿回滚：Step 2 写 storage_settings.json 失败时恢复允许根活跃态，不留半写入。
            self._rollback_active_flag(root_id, mutated_revision, active=True, aliases=prev_aliases)
            raise
        _stop_index_jobs_and_invalidate_caches(target_ids, target_paths)
        return self.get_snapshot()

    def restore_root(
        self, root_id: str, payload: StorageAllowedRootDeleteRequest
    ) -> StorageAllowedRootsSnapshot:
        if root_id in _system_root_ids():
            raise CleanroomException(403, "SYSTEM_ROOT_READ_ONLY", "环境变量系统根为只读")
        _reject_if_purging(root_id)
        initial_state = self._state.read()
        target_ids, target_paths, _ = self._collect_root_cascade_targets(root_id, initial_state)
        mutated_revision: int | None = None

        def update(state: dict[str, Any]) -> None:
            nonlocal mutated_revision
            current = self._expected_version(state, payload.expected_version)
            state["roots"] = _deduplicate_root_records(state.get("roots", []))
            record = next((item for item in state.get("roots", []) if item.get("id") == root_id), None)
            if record is None:
                raise CleanroomException(404, "ROOT_NOT_FOUND", "允许根不存在")
            if record.get("active"):
                raise CleanroomException(409, "ALLOWED_ROOT_ALREADY_ACTIVE", "该允许根已处于活跃状态")
            restored_path = str(record.get("path") or "")
            # 恢复入口同样执行拒绝清单，防止盘符根或系统目录经恢复路径静默回归。
            _reject_disallowed_resource_folder(restored_path, strict_normalize=False)
            _require_available_mount(restored_path)
            record["active"] = True
            mutated_revision = current + 1
            state["revision"] = mutated_revision

        self._state.mutate(update)
        try:
            _storage_settings_service().restore_removed_entries(target_ids, target_paths)
        except Exception:
            self._rollback_active_flag(root_id, mutated_revision, active=False)
            raise
        _DEFAULT_CASCADE_HOOKS["invalidate_caches"]()
        return self.get_snapshot()

    def purge_root(
        self, root_id: str, payload: StorageAllowedRootDeleteRequest
    ) -> StorageAllowedRootsSnapshot:
        if root_id in _system_root_ids():
            raise CleanroomException(403, "SYSTEM_ROOT_READ_ONLY", "环境变量系统根为只读，不能彻底删除")
        roots_state = self._state.read()
        self._expected_version(roots_state, payload.expected_version)
        deduped_roots = _deduplicate_root_records(roots_state.get("roots", []))
        record = next((item for item in deduped_roots if item.get("id") == root_id), None)
        purging_markers = _DEFAULT_CASCADE_HOOKS["purging_root_markers"]()
        if record is None and root_id not in purging_markers:
            raise CleanroomException(404, "ROOT_NOT_FOUND", "允许根不存在")
        target_ids, target_paths, primary_path = self._collect_root_cascade_targets(
            root_id, roots_state, purging_markers
        )
        # Step 1：持久化清除墓碑并立即取消相关在途索引任务
        _DEFAULT_CASCADE_HOOKS["mark_root_purging"](root_id, target_ids, target_paths, primary_path=primary_path)
        _stop_index_jobs_and_invalidate_caches(target_ids, target_paths)
        # Step 2：先清理缩略图与分镜缓存（失败不删 assets，保留重放时的资产 ID 线索）
        delete_purge_media_caches(root_id, target_ids)
        # Step 3：双键清理注册表与 SQLite 检索文档（strict_search=True，失败不吞错）
        _DEFAULT_CASCADE_HOOKS["purge_root_records"](root_id, alias_ids=target_ids, strict_search=True)
        # Step 4：清理来源登记与允许根配置，全部成功后清理墓碑
        _storage_settings_service().purge_entries(target_ids, target_paths)
        target_keys = set(_normalized_target_keys(target_paths))

        def update(state: dict[str, Any]) -> None:
            current = self._expected_version(state, payload.expected_version)
            state["roots"] = _deduplicate_root_records(state.get("roots", []))
            remaining, removed_any = [], False
            for item in state.get("roots", []):
                ipath = str(item.get("path") or "")
                ikey = ""
                if ipath:
                    with contextlib.suppress(CleanroomException):
                        ikey = storage.directory_path_key(ipath)
                if item.get("id") == root_id or (ikey and ikey in target_keys):
                    removed_any = True
                else:
                    remaining.append(item)
            if removed_any:
                state["roots"] = remaining
                state["revision"] = current + 1

        self._state.mutate(update)
        _DEFAULT_CASCADE_HOOKS["clear_root_purging"](root_id)
        _DEFAULT_CASCADE_HOOKS["invalidate_caches"]()
        return self.get_snapshot()

    def confirm_alias(
        self, root_id: str, payload: StorageAllowedRootRequest
    ) -> StorageAllowedRootsSnapshot:
        normalized = storage.normalize_directory_path(payload.path)
        roots_state = self._state.read()
        self._expected_version(roots_state, payload.expected_version)
        record = next(
            (item for item in roots_state.get("roots", []) if item.get("id") == root_id and item.get("active")),
            None,
        )
        system_root = next(
            (path for path in storage.environment_allowed_roots() if storage.root_identity_id(path) == root_id),
            None,
        )
        if record is None and system_root is None:
            raise CleanroomException(404, "ROOT_NOT_FOUND", "允许根不存在或已移除")
        root_path = str(record.get("path") or "") if record else str(system_root)
        for path in (root_path, normalized):
            _require_available_mount(path)
        same_mount = storage.verify_mount_alias(root_path, normalized)
        if same_mount is None:
            raise CleanroomException(503, "MOUNT_OFFLINE", "挂载别名核验超时，路径暂时离线")
        if not same_mount:
            raise CleanroomException(409, "MOUNT_ALIAS_MISMATCH", "该路径未被系统证明为同一挂载点")

        def update(state: dict[str, Any]) -> None:
            current = self._expected_version(state, payload.expected_version)
            current_record = next(
                (item for item in state.get("roots", []) if item.get("id") == root_id and item.get("active")),
                None,
            )
            if current_record is None and root_id not in _system_root_ids():
                raise CleanroomException(404, "ROOT_NOT_FOUND", "允许根不存在或已移除")
            if current_record is None:
                aliases = state.setdefault("system_aliases", {}).setdefault(root_id, [])
            else:
                aliases = current_record.setdefault("aliases", [])
                if storage._is_network_path(normalized):
                    current_record["network_mount"] = True
            if not any(storage.directory_path_key(item) == storage.directory_path_key(normalized) for item in aliases):
                aliases.append(normalized)
                state["revision"] = current + 1

        self._state.mutate(update)
        return self.get_snapshot()

    def restore_and_bind_alias(
        self, root_id: str, alias_path: str, *, bind_alias: bool = True
    ) -> dict[str, Any]:
        """恢复历史 removed 允许根并绑定新路径别名（或为活跃持久根追加别名），返回补偿回滚令牌。"""
        normalized = _reject_disallowed_resource_folder(alias_path, strict_normalize=True)
        _reject_if_purging(root_id)
        _require_available_mount(normalized)
        token: dict[str, Any] = {
            "changed": False, "root_id": root_id, "prev_active": None, "added_alias": None,
            "had_network_mount": False, "prev_network_mount": None,
            "network_mount_changed": False, "mutated_revision": None,
        }
        system_ids = _system_root_ids()

        def update(state: dict[str, Any]) -> None:
            state["roots"] = _deduplicate_root_records(state.get("roots", []))
            record = next((item for item in state.get("roots", []) if item.get("id") == root_id), None)
            if record is None:
                if root_id in system_ids:
                    return
                raise CleanroomException(404, "ROOT_NOT_FOUND", "允许根不存在")
            prev_active = bool(record.get("active"))
            if not prev_active:
                _reject_disallowed_resource_folder(str(record.get("path") or ""), strict_normalize=False)
            token["had_network_mount"] = "network_mount" in record
            token["prev_network_mount"] = record.get("network_mount")
            changed = False
            if not prev_active:
                record["active"] = True
                token["prev_active"] = False
                changed = True
            if bind_alias:
                aliases = record.setdefault("aliases", [])
                known_keys = {storage.directory_path_key(str(record.get("path") or ""))}
                known_keys.update(storage.directory_path_key(str(item)) for item in aliases if str(item).strip())
                if storage.directory_path_key(normalized) not in known_keys:
                    aliases.append(normalized)
                    token["added_alias"] = normalized
                    changed = True
                if storage._is_network_path(normalized) and record.get("network_mount") is not True:
                    record["network_mount"] = True
                    token["network_mount_changed"] = True
                    changed = True
            if changed:
                next_rev = int(state.get("revision", 1)) + 1
                state["revision"] = next_rev
                token["changed"] = True
                token["mutated_revision"] = next_rev

        self._state.mutate(update)
        if token["changed"]:
            _DEFAULT_CASCADE_HOOKS["invalidate_caches"]()
        return token

    def rollback_restore_and_bind_alias(self, token: dict[str, Any] | None) -> None:
        """restore_and_bind_alias 后续步骤失败时的精确补偿回滚（完整恢复字段，revision 失配显式报错不静默放弃）。"""
        if not token or not token.get("changed"):
            return
        root_id = str(token.get("root_id") or "")
        mutated_revision = token.get("mutated_revision")
        prev_active = token.get("prev_active")
        added_alias = token.get("added_alias")
        had_network_mount = bool(token.get("had_network_mount"))
        prev_network_mount = token.get("prev_network_mount")
        network_mount_changed = bool(token.get("network_mount_changed"))

        def rollback(state: dict[str, Any]) -> None:
            if mutated_revision is not None and int(state.get("revision", 1)) != int(mutated_revision):
                raise CleanroomException(
                    500,
                    "ROLLBACK_REVISION_MISMATCH",
                    f"允许根回滚版本不一致（期望 {mutated_revision}，当前 {state.get('revision', 1)}）",
                )
            record = next((item for item in state.get("roots", []) if item.get("id") == root_id), None)
            if record is None:
                raise CleanroomException(500, "ROLLBACK_ROOT_NOT_FOUND", "回滚时未找到目标允许根记录")
            if prev_active is not None:
                record["active"] = bool(prev_active)
            if added_alias:
                aliases = record.get("aliases") or []
                alias_key = storage.directory_path_key(str(added_alias))
                record["aliases"] = [
                    item for item in aliases if storage.directory_path_key(str(item)) != alias_key
                ]
            if network_mount_changed:
                if had_network_mount:
                    record["network_mount"] = prev_network_mount
                else:
                    record.pop("network_mount", None)
            state["revision"] = int(state.get("revision", 1)) + 1

        self._state.mutate(rollback)
        _DEFAULT_CASCADE_HOOKS["invalidate_caches"]()


default_storage_allowed_roots_service = StorageAllowedRootsService()
