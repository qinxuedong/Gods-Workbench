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

"""索引任务操作（暂停/恢复/取消/重试）、根取消与资源目录注册补偿。"""

from __future__ import annotations

import contextlib
from contextlib import suppress
from pathlib import Path
from typing import Any

from gw.asset_registry.index_roots import (
    _collect_cancel_matched_jobs,
    _restore_matching_removed_root,
)
from gw.asset_registry.index_state_store import (
    ACTIONS,
    MAX_ACTIVE,
    TERMINAL,
    _actor,
    _digest,
    _error,
)
from gw.asset_registry.root_facets import invalidate_root_facets_cache
from gw.core import storage
from gw.core.errors import CleanroomException


def _check_registration_usage(
    repo: Any,
    raw: dict[str, Any],
    operation_id: str,
    operation: dict[str, Any],
    source_id: str,
    root_id: str,
    root_path: str,
    settings_service: Any,
    allowed_roots_service: Any,
) -> tuple[bool, bool]:
    """判定未提交登记的新增来源与允许根是否仍被其他资产、任务或目录引用。"""
    registry = repo.state().read()
    assets = registry.get("assets", {})
    jobs = raw.get("jobs", {})
    source_used = any(
        str(asset.get("storage_root_id") or "") == source_id
        for asset in assets.values()
        if isinstance(asset, dict)
    )
    root_used = any(
        str(asset.get("root_id") or "") == root_id
        for asset in assets.values()
        if isinstance(asset, dict)
    )
    for other_id, job in jobs.items():
        if other_id == operation.get("job_id") or not isinstance(job, dict):
            continue
        request = job.get("_request") or {}
        ids = {str(item) for item in request.get("roots") or [] if item}
        for scope in request.get("scopes") or []:
            if isinstance(scope, dict):
                ids.update(
                    str(scope.get(key))
                    for key in ("root_id", "storage_root_id")
                    if scope.get(key)
                )
        source_used = source_used or source_id in ids
        root_used = root_used or root_id in ids
    settings = settings_service._state.read()
    root_key = storage.directory_path_key(root_path) if root_path else ""
    separator = "\\" if "\\" in root_key else "/"
    prefix = root_key.rstrip("\\/") + separator if root_key else ""
    for entry in settings.get("extra_local_entries") or []:
        if not isinstance(entry, dict) or str(entry.get("id") or "") == source_id:
            continue
        try:
            entry_key = storage.directory_path_key(str(entry.get("path") or ""))
        except CleanroomException:
            continue
        if root_key and (entry_key == root_key or entry_key.startswith(prefix)):
            root_used = True
    for other_id, other in (raw.get("registration_ops") or {}).items():
        if (
            other_id != operation_id
            and isinstance(other, dict)
            and other.get("path_key") == operation.get("path_key")
        ):
            source_used = root_used = True
    root_state = allowed_roots_service._state.read()
    if any(
        str(record.get("id") or "") == root_id
        and storage.directory_path_key(str(record.get("path") or ""))
        == storage.directory_path_key(root_path)
        and bool(record.get("aliases"))
        for record in root_state.get("roots", [])
    ):
        root_used = True
    if source_used:
        root_used = True
    return source_used, root_used


def _match_existing_source(settings_snapshot: Any, path_key: str) -> dict[str, Any] | None:
    return next(
        (
            item
            for item in settings_snapshot.local_libraries
            if item.get("path")
            and storage.directory_path_key(str(item["path"])) == path_key
        ),
        None,
    )


def _apply_existing_source_match(
    settings_snapshot: Any, path: str, path_key: str, source_id: str, source_name: str
) -> tuple[dict[str, Any] | None, str, str, str, str]:
    existing_source = _match_existing_source(settings_snapshot, path_key)
    if existing_source:
        source_id = str(existing_source["id"])
        source_name = str(existing_source.get("name") or source_name)
        path = str(existing_source.get("path") or path)
        path_key = storage.directory_path_key(path)
    elif any(
        str(item.get("id") or "") == source_id
        for item in settings_snapshot.local_libraries
    ):
        _error(409, "ASSET_ROOT_ID_CONFLICT", "素材来源标识已用于其他目录")
    return existing_source, path, path_key, source_id, source_name


def _register_retry_folder_and_root(
    target: dict[str, Any],
    operation_id: str,
    settings_service: Any,
    allowed_roots_service: Any,
    allowed_root_req_cls: Any,
) -> tuple[Path, str]:
    """为重试登记写入允许根与资源目录来源记录，返回 (root, registered_path)。"""
    root = target["root"]
    prefix = target["prefix"]
    if target["created_root"]:
        root_snapshot = allowed_roots_service.get_snapshot()
        allowed_roots_service.add_root(
            allowed_root_req_cls(
                path=target["path"], expected_version=root_snapshot.revision
            ),
            registration_operation_id=operation_id,
        )
        root, prefix = storage.resolve_asset_registration_root(target["path"])
    registered_path = str(root.joinpath(*prefix.split("/"))) if prefix else str(root)
    if target["existing_source"] is None:
        source_id = target["source_id"]
        source_name = target["source_name"]
        updated = settings_service.register_resource_folder_entry(
            {
                "id": source_id,
                "kind": source_id,
                "name": source_name,
                "path": registered_path,
            },
            source_name,
            target["settings_snapshot"].revision,
            operation_id,
        )
        registered_path = str(
            next(
                (
                    item.get("path")
                    for item in updated.local_libraries
                    if str(item.get("id")) == source_id
                ),
                registered_path,
            )
        )
    return root, registered_path


class _IndexOperationsMixin:
    """索引任务操作、根取消与资源目录注册补偿混入。"""

    def cancel_roots(self, root_ids, paths=()):
        """移出、注销来源或清除索引时立即取消相关在途索引任务。"""
        target_ids = {str(item).strip() for item in (root_ids or []) if str(item).strip()}
        target_keys = set()
        for raw_path in paths or ():
            if not raw_path:
                continue
            with contextlib.suppress(Exception):
                target_keys.add(storage.directory_path_key(str(raw_path)))
        if not target_ids and not target_keys:
            return []

        cancelled_ids = []
        with self.condition:
            raw = self.store.read()
            matched_ids = _collect_cancel_matched_jobs(raw, target_ids, target_keys)
            if matched_ids:
                self._wait_inflight_batch_commits_locked(matched_ids)
                raw = self.store.read()
                matched_ids = _collect_cancel_matched_jobs(raw, target_ids, target_keys)
            for job_id in matched_ids:
                job = raw.get("jobs", {}).get(job_id)
                if not isinstance(job, dict) or job.get("status") in TERMINAL:
                    continue
                job["status"] = "cancelled"
                job["phase"] = "cancelled"
                job["error_code"] = "INDEX_ROOT_REMOVED"
                job["version"] = int(job.get("version", 1)) + 1
                job["updated_at"] = storage.now_iso()
                cancelled_ids.append(job_id)
            if cancelled_ids:
                self.store.write(raw)
            self._root_snapshot_cache.clear()
            self.condition.notify_all()
        invalidate_root_facets_cache()
        return cancelled_ids

    def _settle_resource_folder_registration(
        self, operation_id: str, *, committed: bool = False
    ):
        """按登记归属收尾；无收据时只撤回仍未被其他任务使用的新增。"""
        from gw.asset_registry import repository as repo
        from gw.settings.service import (
            default_storage_allowed_roots_service,
            default_storage_settings_service,
        )

        with self.condition:
            raw = self.store.read()
            operation = (raw.get("registration_ops") or {}).get(operation_id)
            if not isinstance(operation, dict):
                return
            receipt_id = f"{operation.get('job_id')}:{operation.get('attempt', 1)}"
            receipt = repo.resource_folder_registration_receipt(
                repo.readonly_registry_snapshot(), receipt_id
            )
            committed = committed or bool(
                receipt and receipt.get("operation_id") == operation_id
            )
            source_id = str(operation.get("source_id") or "")
            root_id = str(operation.get("root_id") or "")
            path = str(operation.get("path") or "")
            root_path = str(operation.get("root_path") or path)
            source_used = False
            root_used = False
            if committed:
                if source_id:
                    default_storage_settings_service.finish_resource_folder_registration(
                        source_id, path, operation_id, rollback=False
                    )
                if root_id:
                    default_storage_allowed_roots_service.finish_resource_folder_registration(
                        root_id, root_path, operation_id, rollback=False
                    )
            else:
                source_used, root_used = _check_registration_usage(
                    repo,
                    raw,
                    operation_id,
                    operation,
                    source_id,
                    root_id,
                    root_path,
                    default_storage_settings_service,
                    default_storage_allowed_roots_service,
                )
                if operation.get("created_source") and source_id:
                    default_storage_settings_service.finish_resource_folder_registration(
                        source_id, path, operation_id, rollback=not source_used
                    )
                if operation.get("created_root") and root_id:
                    default_storage_allowed_roots_service.finish_resource_folder_registration(
                        root_id, root_path, operation_id, rollback=not root_used
                    )

            def finish(raw_state):
                registrations = raw_state.setdefault("registration_ops", {})
                registrations.pop(operation_id, None)
                job = raw_state.get("jobs", {}).get(str(operation.get("job_id") or ""))
                if isinstance(job, dict) and isinstance(
                    job.get("_resource_folder_registration"), dict
                ):
                    rolled_back_any = (
                        (bool(operation.get("created_source")) and not source_used)
                        or (bool(operation.get("created_root")) and not root_used)
                    )
                    job["_resource_folder_registration"]["settled"] = (
                        "committed"
                        if committed
                        else "rolled_back"
                        if rolled_back_any
                        else "preserved"
                    )

            self.store.mutate(finish)

    def _resolve_retry_registration_target(
        self, registration: dict[str, Any], auth: Any, settings_service: Any
    ) -> dict[str, Any]:
        """核验重试资源目录路径、来源配置与允许根归属。"""
        raw_path = str(registration.get("path") or "")
        rejection = storage.describe_resource_folder_rejection(raw_path)
        if rejection:
            _error(403, "RESOURCE_FOLDER_NOT_PERMITTED", rejection)
        try:
            path = str(Path(storage.normalize_directory_path(raw_path)).resolve(strict=True))
        except (OSError, RuntimeError, ValueError):
            _error(
                503,
                "RESOURCE_FOLDER_BACKEND_UNAVAILABLE",
                "当前文件夹后端不可访问，需授权（共享）给后端",
            )
        if not storage.probe_mount(path)["available"]:
            _error(
                503,
                "RESOURCE_FOLDER_BACKEND_UNAVAILABLE",
                "当前文件夹后端不可访问，需授权（共享）给后端",
            )
        source_id = str(registration.get("source_id") or "")
        source_name = str(registration.get("source_name") or "")
        path_key = storage.directory_path_key(path)
        settings_snapshot = settings_service.get_snapshot()
        existing_source, path, path_key, source_id, source_name = (
            _apply_existing_source_match(
                settings_snapshot, path, path_key, source_id, source_name
            )
        )
        try:
            root, prefix = storage.resolve_asset_registration_root(path)
            created_root = False
        except CleanroomException as exc:
            if (
                exc.code not in {"PATH_OUTSIDE_ALLOWED_ROOTS", "LOCAL_FILE_ACCESS_NOT_ADMITTED"}
                or not registration.get("authorize_root")
            ):
                raise
            if str(_actor(auth).get("role") or "").lower() != "admin":
                _error(403, "FORBIDDEN", "仅管理员可授权新的资源文件夹根")
            if _restore_matching_removed_root(path):
                root, prefix = storage.resolve_asset_registration_root(path)
                created_root = False
                settings_snapshot = settings_service.get_snapshot()
                existing_source, path, path_key, source_id, source_name = (
                    _apply_existing_source_match(
                        settings_snapshot, path, path_key, source_id, source_name
                    )
                )
            else:
                root, prefix, created_root = Path(path), "", True
        return {
            "path": path,
            "path_key": path_key,
            "source_id": source_id,
            "source_name": source_name,
            "root": root,
            "prefix": prefix,
            "created_root": created_root,
            "existing_source": existing_source,
            "settings_snapshot": settings_snapshot,
        }

    def _prepare_resource_folder_registration_retry(self, job, auth):
        """为已回滚的首次登记创建独立 attempt 所有权。"""
        from gw.settings.models import StorageAllowedRootRequest
        from gw.settings.service import (
            default_storage_allowed_roots_service,
            default_storage_settings_service,
        )

        registration = job.get("_resource_folder_registration") or {}
        target = self._resolve_retry_registration_target(
            registration, auth, default_storage_settings_service
        )
        owner = str(job.get("_owner") or "")
        attempt = int(job.get("attempt") or 0) + 1
        operation_id = _digest([str(registration.get("operation_id") or ""), "retry", attempt])
        operation = {
            "operation_id": operation_id,
            "job_id": str(job["job_id"]),
            "attempt": attempt,
            "owner": owner,
            "source_id": target["source_id"],
            "source_name": target["source_name"],
            "path": target["path"],
            "root_path": str(target["root"]),
            "path_key": target["path_key"],
            "root_id": storage.root_identity_id(target["root"]),
            "created_root": target["created_root"],
            "created_source": target["existing_source"] is None,
            "phase": "prepared",
        }
        self.store.mutate(
            lambda state: state.setdefault("registration_ops", {}).__setitem__(
                operation_id, operation
            )
        )
        try:
            root, registered_path = _register_retry_folder_and_root(
                target,
                operation_id,
                default_storage_settings_service,
                default_storage_allowed_roots_service,
                StorageAllowedRootRequest,
            )
            operation.update(
                path=registered_path,
                root_path=str(root),
                path_key=storage.directory_path_key(registered_path),
                root_id=storage.root_identity_id(root),
                phase="registered",
            )
            self.store.mutate(
                lambda state: state.setdefault("registration_ops", {}).__setitem__(
                    operation_id, operation
                )
            )
            return {
                "operation_id": operation_id,
                "owner": owner,
                "source_id": target["source_id"],
                "source_name": target["source_name"],
                "path": registered_path,
                "root_path": str(root),
                "path_key": storage.directory_path_key(registered_path),
                "root_id": storage.root_identity_id(root),
                "created_source": target["existing_source"] is None,
                "created_root": target["created_root"],
                "authorize_root": bool(registration.get("authorize_root")),
            }
        except Exception:
            self._settle_resource_folder_registration(operation_id)
            raise

    def _prepare_retry_operation(self, job_id, job, registration, auth):
        """准备 retry 操作：校验容量、重置或继承断点并递增 attempt。"""
        if (
            sum(
                j["status"] not in TERMINAL
                for j in self.store.read()["jobs"].values()
            )
            >= MAX_ACTIVE
        ):
            _error(429, "INDEX_QUEUE_FULL", "索引任务容量已满")
        retry_registration = None
        if registration.get("settled") == "rolled_back":
            retry_registration = self._prepare_resource_folder_registration_retry(job, auth)
            job["_resource_folder_registration"] = retry_registration
            job["_request"]["roots"] = [retry_registration["root_id"]]
            for scope in job["_request"].get("scopes") or []:
                if scope.get("storage_root_id") == registration.get("source_id"):
                    scope["storage_root_id"] = retry_registration["source_id"]
                if scope.get("root_id") == registration.get("root_id"):
                    scope["root_id"] = retry_registration["root_id"]
        self._check(job, refresh_roots=True)
        prev_status = str(job.get("status") or "")
        prev_scanned = int(job.get("scanned") or 0)
        if (job.get("_request") or {}).get("kind") == "content_labels":
            label_cp = dict(job.get("_content_label_checkpoint") or {})
            completed_ids = [
                str(value) for value in (label_cp.get("completed_ids") or [])
            ]
            label_cp["completed_ids"] = completed_ids
            label_cp["failed_ids"] = {}
            label_cp["cursor"] = 0
            job["_content_label_checkpoint"] = label_cp
            next_scanned = len(completed_ids)
        else:
            prev_result = job.get("result") if isinstance(job.get("result"), dict) else None
            cp = job.get("_scan_checkpoint")
            cp = dict(cp) if isinstance(cp, dict) else {}
            if prev_status == "failed":
                cp["snapshot_committed"] = False
                next_scanned = (
                    prev_scanned if int(cp.get("committed_batches") or 0) > 0 else 0
                )
            else:
                if (
                    prev_result is not None
                    and int(cp.get("committed_indexed") or 0) == 0
                    and int(cp.get("committed_updated") or 0) == 0
                    and (
                        int(prev_result.get("indexed") or 0) > 0
                        or int(prev_result.get("updated") or 0) > 0
                    )
                ):
                    cp["committed_indexed"] = int(prev_result.get("indexed") or 0)
                    cp["committed_updated"] = int(prev_result.get("updated") or 0)
                next_scanned = prev_scanned
            if cp:
                job["_scan_checkpoint"] = cp
        new_attempt = job["attempt"] + 1
        self._scan_check_verified_at.pop((job_id, job["attempt"]), None)
        job.update(
            status="queued",
            phase="queued",
            attempt=new_attempt,
            scanned=next_scanned,
            error_count=0,
            result=None,
            error_code=None,
        )
        return retry_registration

    def operate(self, job_id, action, payload, auth):
        if action not in ACTIONS:
            _error(400, "INVALID_ACTION", "不支持的任务操作")
        with self.condition:
            job = self._job(job_id, auth)
            expected = payload.get("expected_version")
            if type(expected) is not int or expected < 1:
                _error(
                    400, "EXPECTED_VERSION_REQUIRED", "任务操作必须携带expected_version"
                )
            if expected != job["version"]:
                _error(409, "VERSION_CONFLICT", "任务版本已改变，请重新读取")
            retry_registration = None
            registration = {}
            if action == "retry":
                registration = job.get("_resource_folder_registration") or {}
                operation_id = str(registration.get("operation_id") or "")
                if operation_id and operation_id in (
                    self.store.read().get("registration_ops") or {}
                ):
                    self._settle_resource_folder_registration(operation_id)
                    job = self._job(job_id, auth)
                    registration = job.get("_resource_folder_registration") or {}
                retry_ok, retry_reason, retry_code = self._retry_eligibility(job)
                if not retry_ok:
                    _error(
                        409,
                        retry_code or "INDEX_ACTION_CONFLICT",
                        retry_reason or "当前任务状态不允许此操作",
                    )
                retry_registration = self._prepare_retry_operation(
                    job_id, job, registration, auth
                )
            else:
                if job["status"] not in ACTIONS[action]:
                    _error(409, "INDEX_ACTION_CONFLICT", "当前任务状态不允许此操作")
                if action == "cancel":
                    self._wait_inflight_batch_commits_locked([job_id])
                    job = self._job(job_id, auth)
                    if expected != job["version"]:
                        _error(409, "VERSION_CONFLICT", "任务版本已改变，请重新读取")
                    if job["status"] not in ACTIONS[action]:
                        _error(409, "INDEX_ACTION_CONFLICT", "当前任务状态不允许此操作")
                self._check(job)
                job["status"] = {
                    "pause": "paused",
                    "resume": "running",
                    "cancel": "cancelled",
                }[action]
                if action == "cancel":
                    job["phase"] = "cancelled"
            job["version"] += 1
            try:
                self._save(job)
            except Exception:
                if retry_registration and retry_registration.get("operation_id"):
                    with suppress(Exception):
                        self._settle_resource_folder_registration(
                            str(retry_registration["operation_id"])
                        )
                raise
            if action == "cancel":
                registration = job.get("_resource_folder_registration") or {}
                if registration.get("operation_id"):
                    self._settle_resource_folder_registration(
                        str(registration["operation_id"])
                    )
            self.condition.notify_all()
            if action == "retry":
                self._dispatch(job)
            return self.detail(job_id, auth)
