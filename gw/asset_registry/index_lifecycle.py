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

"""索引任务服务生命周期、恢复、根快照校验与公开状态投影。"""

from __future__ import annotations

import logging
import os
import threading
from concurrent.futures import ThreadPoolExecutor
from contextlib import suppress
from pathlib import Path
from typing import Any

from gw.asset_registry.enrich_state import _recover_enrich_pending_job
from gw.asset_registry.index_roots import (
    _legacy_root_configuration_fingerprint,
    _normalize_root_snapshot,
    _root_configuration_fingerprint,
    _roots,
)
from gw.asset_registry.index_state_store import (
    ACTIONS,
    MAX_ACTIVE,
    ROOT_SNAPSHOT_WAIT_SECONDS,
    TERMINAL,
    _actor,
    _admission,
    _digest,
    _error,
    _job_visible_to,
    _JobState,
    _retry_failure_usage,
    _runtime_path_configuration,
    evaluate_retry_quota,
)
from gw.core import storage
from gw.core.auth import EDIT_ROLES
from gw.core.errors import CleanroomException
from gw.workspaces import context as workspace_context

_LIFECYCLE_LOG = logging.getLogger("gw.asset_registry.index_jobs")

_PHASE_BY_STATUS = {
    "queued": "queued",
    "running": "scanning",
    "succeeded": "completed",
    "failed": "failed",
    "cancelled": "cancelled",
    "interrupted": "interrupted",
}


def _public_status_projection(status: str, error_code: str) -> dict[str, Any]:
    if status == "succeeded":
        return {
            "data_status": "ok",
            "data_gaps": [],
            "next_action": "review_result",
            "result_unknown": False,
        }
    if status in {"queued", "running"}:
        return {
            "data_status": "degraded",
            "data_gaps": ["INDEX_PENDING"],
            "next_action": "poll_job",
            "result_unknown": False,
        }
    if status == "paused":
        return {
            "data_status": "degraded",
            "data_gaps": ["INDEX_PAUSED"],
            "next_action": "resume_index",
            "result_unknown": False,
        }
    if status == "failed":
        return {
            "data_status": "degraded",
            "data_gaps": [error_code or "INDEX_EXECUTION_FAILED"],
            "next_action": "retry_index",
            "result_unknown": False,
        }
    if status == "cancelled":
        return {
            "data_status": "degraded",
            "data_gaps": [error_code or "INDEX_CANCELLED"],
            "next_action": "retry_index",
            "result_unknown": False,
        }
    if status == "interrupted":
        return {
            "data_status": "degraded",
            "data_gaps": [error_code or "INDEX_PROCESS_INTERRUPTED"],
            "next_action": "reconcile_index_job",
            "result_unknown": True,
        }
    return {
        "data_status": "degraded",
        "data_gaps": ["INDEX_STATUS_UNKNOWN"],
        "next_action": "reconcile_index_job",
        "result_unknown": True,
    }


class _IndexLifecycleMixin:
    """索引任务初始化、恢复、关停、根快照校验与公开状态投影混入。"""

    def __init__(self):
        self.root = storage.data_root().resolve()
        self.store = _JobState(
            "registry_index_jobs", lambda: {"sequence": 0, "jobs": {}, "keys": {}}
        )
        self.lock = threading.RLock()
        self.condition = threading.Condition(self.lock)
        self.executor = ThreadPoolExecutor(max_workers=2, thread_name_prefix="gw-index")
        self._root_snapshot_cache = {}
        self._root_snapshot_inflight: dict[str, threading.Event] = {}
        self._runtime_path_configuration = _runtime_path_configuration()
        self._lifecycle_hooks_lock = threading.Lock()
        self._lifecycle_hooks: dict[str, dict[str, Any]] = {}
        self._enrich_search_engine_lock = threading.Lock()
        self._enrich_search_engine: Any = None
        self._enrich_search_engine_key: str | None = None
        self._sqlite_seq_cache_lock = threading.Lock()
        self._sqlite_seq_cache: dict[str, tuple[Any, Any]] = {}
        self._sqlite_change_seq_cache_lock = threading.Lock()
        self._sqlite_change_seq_cache: dict[str, tuple[Any, Any]] = {}
        self._scan_check_verified_at: dict[tuple[str, int], float] = {}
        self._scan_seq_cache_lock = threading.Lock()
        self._scan_seq_cache: dict[str, Any] = {}
        self._inflight_batch_commits: dict[str, int] = {}
        self.closed = False
        self._recover()

    def register_lifecycle_hooks(
        self,
        key: str,
        *,
        after_commit=None,
        before_shutdown=None,
    ) -> None:
        """注册可替换的索引生命周期通知，避免领域模块反向导入。"""
        if not str(key or "").strip():
            return
        with self._lifecycle_hooks_lock:
            self._lifecycle_hooks[str(key)] = {
                "after_commit": after_commit,
                "before_shutdown": before_shutdown,
            }

    def _notify_lifecycle_hooks(self, event: str) -> None:
        lock = getattr(self, "_lifecycle_hooks_lock", None)
        hooks = getattr(self, "_lifecycle_hooks", None)
        if lock is None or not isinstance(hooks, dict):
            return
        with lock:
            callbacks = [
                hook.get(event)
                for hook in hooks.values()
                if callable(hook.get(event))
            ]
        for callback in callbacks:
            try:
                callback(self)
            except Exception:  # noqa: BLE001 - 通知失败不能影响索引提交/关闭
                _LIFECYCLE_LOG.exception("索引生命周期通知失败：%s", event)

    def _recover(self):
        from gw.asset_registry import repository as repo

        snapshot = repo.readonly_registry_snapshot()
        receipts = snapshot.get("index_job_receipts", {})

        def restore(raw):
            for job in raw["jobs"].values():
                receipt = receipts.get(f"{job['job_id']}:{job['attempt']}")
                if receipt:
                    if job["status"] == "cancelled":
                        continue
                    if isinstance(receipt, dict) and receipt.get("enrich_pending"):
                        _recover_enrich_pending_job(job, receipt)
                    else:
                        job.update(
                            status="succeeded",
                            phase="completed",
                            result=receipt,
                            error_code=None,
                        )
                elif job["status"] not in TERMINAL:
                    job.update(
                        status="interrupted",
                        phase="interrupted",
                        error_code="INDEX_PROCESS_INTERRUPTED",
                    )
                else:
                    continue
                job["version"] += 1
                job["updated_at"] = storage.now_iso()

        self.store.mutate(restore)
        for operation_id in list((self.store.read().get("registration_ops") or {}).keys()):
            try:
                self._settle_resource_folder_registration(operation_id)
            except Exception as exc:
                _LIFECYCLE_LOG.warning(
                    "资源目录注册补偿失败，将在下次重启继续恢复: %s (%s)",
                    operation_id,
                    exc,
                )
                continue

    def shutdown(self):
        self._notify_lifecycle_hooks("before_shutdown")
        with self.condition:
            self.closed = True
            self.condition.notify_all()
        self.executor.shutdown(wait=True, cancel_futures=True)
        self._close_enrich_search_engine()
        seq_lock = getattr(self, "_sqlite_seq_cache_lock", None)
        if seq_lock is not None:
            with seq_lock:
                getattr(self, "_sqlite_seq_cache", {}).clear()
        scan_seq_lock = getattr(self, "_scan_seq_cache_lock", None)
        if scan_seq_lock is not None:
            with scan_seq_lock:
                getattr(self, "_scan_seq_cache", {}).clear()
        verified_map = getattr(self, "_scan_check_verified_at", None)
        if isinstance(verified_map, dict):
            verified_map.clear()
        store_obj = getattr(self, "store", None)
        if store_obj is not None and hasattr(store_obj, "invalidate_cache"):
            store_obj.invalidate_cache()
        from gw.asset_registry import store as registry_store

        registry_store.close_cached_writers()

    def active_job_count(self):
        """活动索引任务数；供迁移前确认无后台复制/写入。"""
        raw = self.store.read()
        jobs = raw.get("jobs") or {}
        return sum(
            1
            for job in jobs.values()
            if str(job.get("status") or "") in {"queued", "running", "paused"}
        )

    def _root_snapshot_key(self):
        """廉价探测根配置快照是否改变，避免每个 NAS 文件都重新 resolve 全部根。"""
        try:
            state_files = []
            for namespace in ("storage_settings", "asset_registry", "allowed_roots"):
                path = self.root / f"{namespace}.json"
                try:
                    info = path.stat()
                except FileNotFoundError:
                    state_files.append(None)
                else:
                    state_files.append((info.st_mtime_ns, info.st_size))
            from gw.asset_registry import store as registry_store

            db_path = self.root / registry_store.REGISTRY_DB_FILENAME
            roots_revision = self._sqlite_roots_revision(registry_store, db_path)
            return _digest(
                {
                    "allowed_roots": os.environ.get(storage.ALLOWED_ROOTS_ENV, ""),
                    "state_files": state_files,
                    "registry_roots_revision": roots_revision,
                }
            )
        except (CleanroomException, OSError, ValueError):
            return None

    def _sqlite_roots_revision(self, registry_store, db_path):
        """按主库/WAL 的 stat 签名缓存根配置版本，避免热路径反复开关 SQLite。"""
        try:
            db_info = db_path.stat()
            db_stat = (db_info.st_mtime_ns, db_info.st_size)
        except OSError:
            return None
        wal_path = Path(f"{db_path}-wal")
        try:
            wal_info = wal_path.stat()
            wal_stat = (wal_info.st_mtime_ns, wal_info.st_size)
        except OSError:
            wal_stat = None
        db_key = os.path.normcase(os.path.abspath(db_path))
        stat_sig = (db_stat, wal_stat)
        seq_lock = getattr(self, "_sqlite_seq_cache_lock", None)
        seq_cache = getattr(self, "_sqlite_seq_cache", None)
        if seq_lock is not None and isinstance(seq_cache, dict):
            with seq_lock:
                cached = seq_cache.get(db_key)
            if cached is not None and cached[0] == stat_sig:
                return cached[1]
        revision = registry_store.read_roots_revision(db_path)
        if seq_lock is not None and isinstance(seq_cache, dict):
            with seq_lock:
                seq_cache[db_key] = (stat_sig, revision)
        return revision

    def _current_change_seq(self):
        """按主库/WAL 的 stat 签名缓存整库内容序列，仅供扫描期并发写判定。"""
        from gw.asset_registry import store as registry_store

        root = getattr(self, "root", None)
        if root is None:
            return None
        db_path = Path(root) / registry_store.REGISTRY_DB_FILENAME
        try:
            db_info = db_path.stat()
            db_stat = (db_info.st_mtime_ns, db_info.st_size)
        except OSError:
            return None
        wal_path = Path(f"{db_path}-wal")
        try:
            wal_info = wal_path.stat()
            wal_stat = (wal_info.st_mtime_ns, wal_info.st_size)
        except OSError:
            wal_stat = None
        stat_sig = (db_stat, wal_stat)
        db_key = os.path.normcase(os.path.abspath(db_path))
        lock = getattr(self, "_sqlite_change_seq_cache_lock", None)
        cache = getattr(self, "_sqlite_change_seq_cache", None)
        if lock is not None and isinstance(cache, dict):
            with lock:
                cached = cache.get(db_key)
            if cached is not None and cached[0] == stat_sig:
                return cached[1]
        seq = registry_store.read_change_seq(db_path)
        if lock is not None and isinstance(cache, dict):
            with lock:
                cache[db_key] = (stat_sig, seq)
        return seq

    def _begin_root_snapshot(self, key):
        """登记根快照构建的 single-flight，返回 ``(完成事件, 是否本线程构建)``。"""
        if not key:
            return None, True
        event = threading.Event()
        with self.condition:
            existing = self._root_snapshot_inflight.get(key)
            if existing is not None:
                return existing, False
            self._root_snapshot_inflight[key] = event
        return event, True

    def _end_root_snapshot(self, key, event, owner, snapshot):
        """在 ``finally`` 内收尾：写缓存、清理 in_flight、notify_all 并唤醒等待者。"""
        if snapshot is not None and key:
            with self.condition:
                self._root_snapshot_cache[key] = _normalize_root_snapshot(snapshot)
                if len(self._root_snapshot_cache) > MAX_ACTIVE:
                    self._root_snapshot_cache.pop(next(iter(self._root_snapshot_cache)))
        if not key or event is None:
            return
        with self.condition:
            if owner:
                self._root_snapshot_inflight.pop(key, None)
            self.condition.notify_all()
        event.set()

    def _build_root_snapshot(self, repo):
        """在全局锁外构建根快照，不触碰 ``self.condition``。"""
        data_root = getattr(self, "root", None) or repo._index_scan_runtime_data_root()
        purging_ids, _ = repo._purging_root_ids_and_keys(data_root=data_root)
        removed_ids = (
            repo._removed_root_ids(data_root=data_root) if data_root is not None else set()
        )
        blocked = purging_ids | removed_ids
        can, aliases = _roots()
        fp = _root_configuration_fingerprint(aliases)
        legacy_fp = _legacy_root_configuration_fingerprint(aliases)
        return fp, legacy_fp, can, blocked

    def _compute_root_snapshot(self, repo, cache_key):
        """single-flight 构建根快照：持锁登记后立即释放锁再构建。"""
        key = cache_key or self._root_snapshot_key()
        event, owner = self._begin_root_snapshot(key)
        snapshot = None
        try:
            if not owner:
                event.wait(ROOT_SNAPSHOT_WAIT_SECONDS)
                cached_value = self._root_snapshot_cache.get(key) if key else None
                if cached_value is not None:
                    return _normalize_root_snapshot(cached_value)
            key_before = self._root_snapshot_key()
            snapshot = self._build_root_snapshot(repo)
            if key_before != self._root_snapshot_key():
                snapshot = self._build_root_snapshot(repo)
            return snapshot
        finally:
            self._end_root_snapshot(key, event, owner, snapshot)

    def _check(self, job, *, refresh_roots: bool = False):
        if (
            self.closed
            or _runtime_path_configuration() != self._runtime_path_configuration
        ):
            _error(409, "INDEX_PROCESS_INTERRUPTED", "任务执行环境已停止")
        _admission(job["_actor"])
        from gw.asset_registry import repository as repo

        request_meta = job.get("_request") or {}
        job_ids = {str(rid) for rid in request_meta.get("roots") or [] if rid}
        for scope in request_meta.get("scopes") or []:
            if scope.get("root_id"):
                job_ids.add(str(scope["root_id"]))
            if scope.get("storage_root_id"):
                job_ids.add(str(scope["storage_root_id"]))

        cache_key = self._root_snapshot_key()
        if refresh_roots and cache_key:
            self._root_snapshot_cache.pop(cache_key, None)

        cached = self._root_snapshot_cache.get(cache_key) if cache_key else None
        if cached is None:
            fingerprint, legacy_fingerprint, canonical, blocked_ids = (
                self._compute_root_snapshot(repo, cache_key)
            )
        elif len(cached) == 4:
            fingerprint, legacy_fingerprint, canonical, blocked_ids = cached
        else:
            fingerprint, legacy_fingerprint, canonical = cached
            blocked_ids = set()

        if cached is not None and (
            (job_ids & blocked_ids)
            or job["_fingerprint"] not in {fingerprint, legacy_fingerprint}
        ):
            if cache_key:
                self._root_snapshot_cache.pop(cache_key, None)
            fingerprint, legacy_fingerprint, canonical, blocked_ids = (
                self._compute_root_snapshot(repo, cache_key)
            )

        if job_ids & blocked_ids:
            _error(403, "INDEX_ROOTS_CHANGED", "允许根或来源配置已移除或正在清除")
        if job["_fingerprint"] not in {fingerprint, legacy_fingerprint}:
            _error(403, "INDEX_ROOTS_CHANGED", "允许根或来源配置已改变")
        return canonical

    def _job(self, job_id, auth):
        job = self.store.read()["jobs"].get(job_id)
        if not job or not _job_visible_to(job, _actor(auth)):
            _error(404, "WORKSPACE_JOB_NOT_FOUND", "工作区任务不存在")
        return self._committed_truth(job)

    def _receipt_from_registry(self, job):
        """按任务记录的工作区落点读取业务收据；不重新核验，避免失败读被门禁误伤。"""
        from gw.asset_registry import repository as repo

        stored = workspace_context.context_from_job(job)
        token = (
            workspace_context.set_execution_context(stored) if stored is not None else None
        )
        try:
            receipts = repo.read_registry_section("index_job_receipts", {})
            if not isinstance(receipts, dict):
                return None
            return receipts.get(f"{job['job_id']}:{job['attempt']}")
        finally:
            if token is not None:
                workspace_context.reset_execution_context(token)

    def _committed_truth(self, job):
        """业务提交收据高于任务快照；写状态失败也绝不开放取消或重试。"""
        receipt = self._receipt_from_registry(job)
        if (
            receipt is not None
            and job["status"] not in ("succeeded", "cancelled")
            and not (isinstance(receipt, dict) and receipt.get("enrich_pending"))
        ):
            self._mark_job_succeeded(job, result=receipt)
            projected_enrich = receipt.get("enrich") if isinstance(receipt, dict) else None
            if isinstance(projected_enrich, dict):
                job["enrich"] = dict(projected_enrich)
            job["version"] += 1
            with suppress(OSError):
                self._save(job)
        return job

    def _save(self, job):
        job["updated_at"] = storage.now_iso()
        self.store.mutate(lambda raw: raw["jobs"].__setitem__(job["job_id"], job))

    def _save_progress(self, job):
        """过程进度落盘：原子替换但省略高频 os.fsync，减少扫描/富化阻塞。"""
        if "_save" in getattr(self, "__dict__", {}) or not hasattr(self, "store"):
            self._save(job)
            return
        job["updated_at"] = storage.now_iso()
        self.store.mutate(
            lambda raw: raw["jobs"].__setitem__(job["job_id"], job),
            durable=False,
        )

    @staticmethod
    def public(job):
        public = {k: v for k, v in job.items() if not k.startswith("_")}
        status = str(job.get("status") or "unknown")
        error_code = str(job.get("error_code") or "")
        public.update(_public_status_projection(status, error_code))
        public["has_error"] = bool(job.get("error_code"))
        public["progress"] = {
            "scanned": job["scanned"],
            "error_count": job["error_count"],
            "phase": job.get("phase") or _PHASE_BY_STATUS.get(status, status),
        }
        return public

    def _retry_eligibility(self, job) -> tuple[bool, str | None, str | None]:
        """状态由索引任务判定，额度统一走 ``evaluate_retry_quota``。"""
        status = str(job.get("status") or "")
        if status not in ACTIONS["retry"]:
            return False, "当前状态或权限不允许此操作", "INDEX_ACTION_CONFLICT"
        return evaluate_retry_quota(job, exhausted_code="INDEX_RETRY_EXHAUSTED")

    def _mark_job_failed(self, job, *, error_code: str, phase: str = "failed", **extra):
        """统一失败状态迁移助手，维护同因连续失败计数。"""
        code = str(error_code or "INDEX_EXECUTION_FAILED")
        prev_code = job.get("last_failure_code")
        prev_count = int(job.get("consecutive_failures") or 0)
        consecutive = prev_count + 1 if prev_code == code else 1
        job.update(
            status="failed",
            phase=phase,
            error_code=code,
            consecutive_failures=consecutive,
            last_failure_code=code,
            **extra,
        )

    def _mark_job_succeeded(self, job, *, phase: str = "completed", **extra):
        """统一成功状态迁移助手，清零连续失败计数与扫描断点。"""
        job.update(
            status="succeeded",
            phase=phase,
            error_code=None,
            consecutive_failures=0,
            last_failure_code=None,
            **extra,
        )
        job.pop("_scan_checkpoint", None)

    def detail(self, job_id, auth):
        with self.lock:
            job = self._job(job_id, auth)
            writable = auth.role in EDIT_ROLES
            retry_ok, retry_reason, _ = self._retry_eligibility(job)
            actions = {
                a: writable
                and job["status"] in states
                and (a != "retry" or retry_ok)
                for a, states in ACTIONS.items()
            }
            action_reasons = {}
            for a, ok in actions.items():
                if not ok:
                    if a == "retry" and writable and retry_reason:
                        action_reasons[a] = retry_reason
                    else:
                        action_reasons[a] = "当前状态或权限不允许此操作"
            view = self.public(job)
            used, limit = _retry_failure_usage(job)
            return {
                "job": view,
                "actions": actions,
                "action_reasons": action_reasons,
                "retry_eligible": bool(retry_ok),
                "attempts_remaining": max(0, limit - used),
                "data_status": view["data_status"],
                "data_gaps": view["data_gaps"],
                "next_action": view["next_action"],
                "result_unknown": view["result_unknown"],
            }

    def listing(self, auth):
        with self.lock:
            actor = _actor(auth)
            jobs = [
                self.public(self._committed_truth(j))
                for j in self.store.read()["jobs"].values()
                if _job_visible_to(j, actor)
            ]
            return sorted(jobs, key=lambda j: j["created_at"], reverse=True)[:100]
