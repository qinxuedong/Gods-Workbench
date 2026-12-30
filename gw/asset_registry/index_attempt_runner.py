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

"""索引任务执行循环、检查点、AI 任务分发、扫描提交与异常收敛。"""

from __future__ import annotations

import logging
import time
from contextlib import suppress
from typing import Any

from gw.asset_registry.enrich_state import (
    _enrich_age_seconds_since,
    _enrich_interrupt_detail,
    _enrich_interrupt_reason_label,
    _enrich_stamp_interrupt,
    _log_enrich_interrupt,
)
from gw.asset_registry.index_concurrency import (
    ENRICH_HASH_CONCURRENCY_DEFAULT,
    ENRICH_VIDEO_CONCURRENCY,
    _restore_index_concurrency_context,
    _set_index_concurrency_context,
    resolve_effective_index_concurrency,
)
from gw.asset_registry.index_media_reuse import _same_file_version
from gw.asset_registry.index_state_store import (
    CONTENT_LABEL_FAILED_CODE,
    SCAN_CHECK_CACHE_TTL_SECONDS,
    TERMINAL,
    _digest,
    _error,
    _runtime_path_configuration,
    _Stopped,
)
from gw.core import storage
from gw.core.errors import CleanroomException
from gw.workspaces import context as workspace_context
from gw.workspaces.service import default_workspace_service

_LIFECYCLE_LOG = logging.getLogger("gw.asset_registry.index_jobs")

_PRE_COMMIT_META_FIELDS = (
    "video_segments",
    "video_metadata",
    "image_metadata",
    "audio_metadata",
)


def _extract_pre_commit_entry(asset: dict[str, Any]) -> dict[str, Any]:
    source_metadata = asset.get("metadata")
    if not isinstance(source_metadata, dict):
        source_metadata = {}
    return {
        "size_bytes": asset.get("size_bytes"),
        "modified_at": asset.get("modified_at"),
        "scan_version": asset.get("scan_version"),
        "sha256": asset.get("sha256"),
        "hash_mode": asset.get("hash_mode"),
        "full_sha256_cache": asset.get("full_sha256_cache"),
        "duration": asset.get("duration"),
        "width": asset.get("width"),
        "height": asset.get("height"),
        "codec": asset.get("codec"),
        "metadata": {
            field: source_metadata[field]
            for field in _PRE_COMMIT_META_FIELDS
            if field in source_metadata
        },
    }


def _build_pre_commit_existing(files: Any, enrich_tasks: list[dict[str, Any]]) -> dict[Any, Any]:
    """复用 _scan 读取的轻量基线构造提交前资产映射，避免重复全库快照。"""
    if not enrich_tasks:
        return {}
    pre_commit_existing: dict[Any, Any] = {}
    scan_baseline = getattr(files, "baseline", None)
    if isinstance(scan_baseline, dict):
        for identity, asset in scan_baseline.items():
            pre_commit_existing[identity] = _extract_pre_commit_entry(asset)
        return pre_commit_existing
    from gw.asset_registry import repository as repo

    try:
        for asset in repo.readonly_registry_snapshot().get("assets", {}).values():
            if not isinstance(asset, dict):
                continue
            identity = (
                str(asset.get("root_id") or ""),
                str(asset.get("canonical_relpath") or ""),
            )
            pre_commit_existing[identity] = _extract_pre_commit_entry(asset)
    except Exception:
        return {}
    return pre_commit_existing


def _resolve_enrich_exception_state(
    job: dict[str, Any],
    receipt: dict[str, Any],
    attempt: int,
    run_summary: Any,
) -> tuple[dict[str, Any], dict[str, Any], dict[str, Any]]:
    """构造富化阶段异常时的收据、enrich 摘要与中断现场。"""
    receipt = dict(receipt)
    receipt.pop("enrich_pending", None)
    job_enrich = job.get("enrich") if isinstance(job.get("enrich"), dict) else {}
    job_enrich_current = (
        isinstance(job_enrich.get("interrupt_detail"), dict)
        and int(job_enrich["interrupt_detail"].get("attempt") or 0) == int(attempt or 0)
    )
    run_summary_current = (
        isinstance(run_summary, dict)
        and isinstance(run_summary.get("interrupt_detail"), dict)
        and int(run_summary["interrupt_detail"].get("attempt") or 0) == int(attempt or 0)
    )
    enrich = dict(
        (job_enrich if job_enrich_current else None)
        or (run_summary if run_summary_current else None)
        or receipt.get("enrich")
        or (run_summary if isinstance(run_summary, dict) else None)
        or job_enrich
        or {}
    )
    detail = None
    for candidate in (job_enrich.get("interrupt_detail"), enrich.get("interrupt_detail")):
        if isinstance(candidate, dict) and int(candidate.get("attempt") or 0) == int(attempt):
            detail = candidate
            break
    if detail is None:
        detail = _enrich_interrupt_detail(
            enrich,
            reason="exception",
            attempt=int(attempt or 0),
            heartbeat_age_seconds=_enrich_age_seconds_since(
                (job_enrich or enrich).get("last_progress_at")
            ),
        )
    enrich["interrupted"] = True
    enrich["interrupt_reason"] = "exception"
    enrich["interrupt_detail"] = detail
    receipt["enrich"] = enrich
    return receipt, enrich, detail


class _IndexAttemptRunnerMixin:
    """索引任务检查点、执行循环、AI 任务分支与异常收敛混入。"""

    def _checkpoint(self, job_id, attempt, *, scan_hot_path: bool = False):
        """任务检查点：`_check` 一律在全局锁外执行，锁内只做状态校验与暂停等待。"""
        while True:
            run_check = False
            verify_key = None
            verify_since = None
            with self.condition:
                job = self.store.read()["jobs"][job_id]
                if job["attempt"] != attempt or job["status"] in TERMINAL:
                    raise _Stopped()
                if scan_hot_path:
                    if (
                        self.closed
                        or _runtime_path_configuration() != self._runtime_path_configuration
                    ):
                        _error(409, "INDEX_PROCESS_INTERRUPTED", "任务执行环境已停止")
                    verify_key = (job_id, attempt)
                    verify_since = time.monotonic()
                    last_verified = self._scan_check_verified_at.get(verify_key)
                    if (
                        last_verified is None
                        or verify_since - last_verified >= SCAN_CHECK_CACHE_TTL_SECONDS
                    ):
                        run_check = True
                    else:
                        verify_key = None
                else:
                    run_check = True
                paused = job["status"] == "paused"
            if run_check:
                self._check(job)
                if verify_key is not None:
                    with self.condition:
                        self._scan_check_verified_at[verify_key] = verify_since
            if not paused:
                return job
            with self.condition:
                latest = self.store.read()["jobs"].get(job_id) or {}
                if latest.get("attempt") == attempt and latest.get("status") == "paused":
                    self.condition.wait(0.2)

    def _hot_checkpoint(self, job_id, attempt):
        """扫描热路径检查点：若测试覆写了实例级 _checkpoint，则只传 2 个位置参数。"""
        if "_checkpoint" in getattr(self, "__dict__", {}):
            return self._checkpoint(job_id, attempt)
        return self._checkpoint(job_id, attempt, scan_hot_path=True)

    def _reverify_workspace_context(self, job):
        """执行时刻重新核验映射，历史 verified 标记不作为放行依据。"""
        stored = workspace_context.context_from_job(job)
        if not stored:
            return None
        return default_workspace_service.build_execution_context(
            client_instance_id=stored.get("client_instance_id"),
            execution_machine_id=stored.get("execution_machine_id"),
            logical_source_id=stored.get("logical_source_id"),
        )

    def _enqueue_auto_video_descriptions(self, job, files, tasks, pre_commit_existing):
        """只为本次新建/改变视频镜头排队；不枚举历史资产做补跑。"""
        from gw.asset_registry import repository as repo
        from gw.asset_registry import video_descriptions

        settings = video_descriptions.get_settings()
        if not settings["auto_enabled"] or not settings["provider_id"] or not settings["model"]:
            return {"queued": 0, "skipped": True}
        snapshot = repo.readonly_registry_snapshot()
        assets_by_identity = {}
        for asset_id, record in (snapshot.get("assets") or {}).items():
            if not isinstance(record, dict):
                continue
            identity = (
                str(record.get("root_id") or ""),
                str(record.get("canonical_relpath") or ""),
            )
            assets_by_identity.setdefault(identity, str(record.get("asset_id") or asset_id))
        root_assets: dict[str, set[str]] = {}
        for task in tasks:
            if not task.get("want_video"):
                continue
            item = files[task["index"]]
            identity = (str(task["root_id"]), str(task["canonical_relpath"]))
            previous = pre_commit_existing.get(identity) or {}
            previous_video = (previous.get("metadata") or {}).get("video_metadata") or {}
            unchanged_complete = _same_file_version(
                previous.get("scan_version"), item.get("scan_version")
            ) and previous_video.get("scene_detection_status") == "complete"
            if unchanged_complete:
                continue
            asset_id = assets_by_identity.get(identity)
            if not asset_id:
                continue
            visible = repo.visible_asset_from_snapshot(snapshot, asset_id)
            if visible is None:
                continue
            metadata = visible.get("metadata")
            segments = metadata.get("video_segments") if isinstance(metadata, dict) else None
            if isinstance(segments, list) and segments:
                root_assets.setdefault(identity[0], set()).add(
                    str(visible.get("asset_id") or asset_id)
                )
        queued = []
        for root_id, asset_ids in root_assets.items():
            try:
                self.submit(
                    "video_descriptions",
                    {
                        "roots": [root_id],
                        "asset_ids": sorted(asset_ids),
                        "provider_id": settings["provider_id"],
                        "model": settings["model"],
                        "prompt": settings["prompt"],
                        "trigger": "auto",
                    },
                    job.get("_actor"),
                    f"video-auto:{job['job_id']}:{_digest(sorted(asset_ids))}",
                )
                queued.append({"root_id": root_id, "assets": len(asset_ids)})
            except CleanroomException as exc:
                queued.append(
                    {"root_id": root_id, "assets": len(asset_ids), "error_code": exc.code}
                )
        return {
            "queued": sum(item["assets"] for item in queued if not item.get("error_code")),
            "roots": queued,
        }

    def _run(self, job_id, attempt):
        try:
            concurrency = resolve_effective_index_concurrency()
        except Exception:
            _LIFECYCLE_LOG.exception("索引并发自检失败，回退保守默认档位")
            concurrency = {
                "video_concurrency": int(ENRICH_VIDEO_CONCURRENCY),
                "hash_concurrency": int(ENRICH_HASH_CONCURRENCY_DEFAULT),
                "embedding_batch_size": 8,
            }
        previous = _set_index_concurrency_context(concurrency)
        try:
            return self._run_attempt(job_id, attempt)
        finally:
            _restore_index_concurrency_context(previous)

    def _finish_ai_job_result(
        self,
        job_id: str,
        attempt: int,
        result: dict[str, Any],
        *,
        error_code: str | None = None,
        fail_phase: str = "failed",
        clear_content_label_cp: bool = False,
    ) -> None:
        """统一落盘 AI 离线任务结果并唤醒等待者。"""
        self._checkpoint(job_id, attempt)
        with self.condition:
            job = self.store.read()["jobs"][job_id]
            failed = int(result.get("failed") or 0) if error_code else 0
            scanned = int(result.get("assets") or 0)
            if failed and error_code:
                self._mark_job_failed(
                    job,
                    error_code=error_code,
                    phase=fail_phase,
                    scanned=scanned,
                    error_count=failed,
                    result=result,
                )
            else:
                kwargs: dict[str, Any] = {"scanned": scanned, "result": result}
                if error_code is not None:
                    kwargs["error_count"] = 0
                self._mark_job_succeeded(job, **kwargs)
                if clear_content_label_cp:
                    job.pop("_content_label_checkpoint", None)
            job["version"] += 1
            self._save(job)
            self.condition.notify_all()

    def _run_ai_job_kind(self, job_id, attempt, roots, request) -> bool:
        """若为 AI 离线任务类型则执行并落盘，返回 True；否则返回 False。"""
        kind = request.get("kind")
        if kind == "video_descriptions":
            result = self._run_video_descriptions(job_id, attempt, roots)
            self._finish_ai_job_result(
                job_id, attempt, result, error_code="VIDEO_DESCRIPTION_FAILED"
            )
            return True
        if kind == "content_labels":
            result = self._run_content_labels(job_id, attempt, roots)
            self._finish_ai_job_result(
                job_id,
                attempt,
                result,
                error_code=CONTENT_LABEL_FAILED_CODE,
                fail_phase="tagging_failed",
                clear_content_label_cp=True,
            )
            return True
        if kind == "shot_vectors":
            result = self._run_shot_vector_rebuild(job_id, attempt, roots)
            self._finish_ai_job_result(job_id, attempt, result)
            return True
        if kind == "asr_transcription":
            result = self._run_asr_transcription(job_id, attempt, request)
            self._finish_ai_job_result(
                job_id, attempt, result, error_code="ASR_TRANSCRIPTION_FAILED"
            )
            return True
        return False

    def _commit_and_settle_scan(
        self, job_id, attempt, files, generation_stats, enrich_tasks, summary
    ):
        """在线性化锁内提交扫描快照、更新断点状态并结算首次资源目录登记。"""
        self._checkpoint(job_id, attempt)
        with self.condition:
            job = self.store.read()["jobs"][job_id]
            job.update(phase="indexing", scanned=len(files))
            self._save(job)
            if job["error_count"]:
                cp_err = job.get("_scan_checkpoint") or {}
                committed_batches = int(cp_err.get("committed_batches") or 0)
                if committed_batches > 0:
                    _error(
                        503,
                        "INDEX_FILE_ERRORS",
                        f"扫描存在不可读取文件，已停止后续提交（此前已安全落盘 {committed_batches} 个健康批次，修复后重试可复用）",
                    )
                _error(
                    503,
                    "INDEX_FILE_ERRORS",
                    "扫描存在不可读取文件，未提交不完整索引",
                )
            pre_commit_existing = _build_pre_commit_existing(files, enrich_tasks)
            job["_enrich_commit_options"] = {"enrich_pending": bool(enrich_tasks)}
            try:
                result = self._commit(job, files, generation_stats)
            finally:
                job.pop("_enrich_commit_options", None)
            if enrich_tasks:
                cp_committed = dict(job.get("_scan_checkpoint") or {})
                prev_indexed = int(cp_committed.get("committed_indexed") or 0)
                prev_updated = int(cp_committed.get("committed_updated") or 0)
                merged_indexed = max(prev_indexed, int(result.get("indexed") or 0))
                merged_updated = max(prev_updated, int(result.get("updated") or 0))
                cp_committed["roots_fingerprint"] = str(job.get("_fingerprint") or "")
                cp_committed["snapshot_committed"] = True
                cp_committed["committed_indexed"] = merged_indexed
                cp_committed["committed_updated"] = merged_updated
                result["indexed"] = merged_indexed
                result["updated"] = merged_updated
                job["_scan_checkpoint"] = cp_committed
                job.update(phase="indexed", result=result, enrich=dict(summary))
            else:
                self._mark_job_succeeded(job, result=result, scanned=len(files))
            job["version"] += 1
            self._save(job)
            registration = job.get("_resource_folder_registration") or {}
            if registration.get("operation_id"):
                self._settle_resource_folder_registration(
                    str(registration["operation_id"]), committed=True
                )
            self.condition.notify_all()
        return result, pre_commit_existing

    def _finalize_enrich_attempt(
        self, job_id, attempt, files, enrich_tasks, result, summary, pre_commit_existing
    ):
        """执行后台富化并根据完成/中断态落盘终态结果。"""
        self._checkpoint(job_id, attempt)
        with self.condition:
            job = self.store.read()["jobs"][job_id]
            job.update(phase="enriching")
            self._save(job)
            self.condition.notify_all()
        result = self._enrich(
            job, files, enrich_tasks, result, summary, pre_commit_existing
        )
        enrich_summary = (
            result.get("enrich") if isinstance(result.get("enrich"), dict) else {}
        )
        try:
            enrich_pending_count = int(enrich_summary.get("pending") or 0)
        except (TypeError, ValueError):
            enrich_pending_count = 0
        interrupted = (
            enrich_summary.get("interrupted") is True or enrich_pending_count > 0
        )
        interrupt_logged = isinstance(summary.get("interrupt_detail"), dict)
        if interrupted and not interrupt_logged:
            _enrich_stamp_interrupt(
                summary,
                reason=_enrich_interrupt_reason_label(
                    summary.get("interrupt_reason") or "stalled"
                ),
                attempt=attempt,
            )
        if not interrupted:
            result["auto_video_descriptions"] = self._enqueue_auto_video_descriptions(
                job, files, enrich_tasks, pre_commit_existing
            )
        self._checkpoint(job_id, attempt)
        with self.condition:
            job = self.store.read()["jobs"][job_id]
            if interrupted:
                job.update(
                    status="interrupted",
                    phase="interrupted",
                    result=result,
                    scanned=len(files),
                    error_code="INDEX_ENRICH_INTERRUPTED",
                    enrich=dict(summary),
                )
            else:
                self._mark_job_succeeded(
                    job,
                    result=result,
                    scanned=len(files),
                    enrich=dict(summary),
                )
            job["version"] += 1
            self._save(job)
            self.condition.notify_all()
        if interrupted and not interrupt_logged:
            _log_enrich_interrupt(job_id, summary.get("interrupt_detail"))

    def _handle_attempt_exception(self, job_id, attempt, exc, run_summary):
        """将未捕获异常收敛为 interrupted/failed 或已提交收据的 succeeded。"""
        _LIFECYCLE_LOG.exception("索引任务执行异常：job=%s attempt=%s", job_id, attempt)
        with self.condition:
            if storage.data_root().resolve() != self.root:
                return
            job = self.store.read()["jobs"].get(job_id)
            if not job or job["attempt"] != attempt or job["status"] in TERMINAL:
                return
            receipt = self._receipt_from_registry(job)
            enrich_interrupted = False
            exception_detail = None
            enrich: dict[str, Any] = {}
            if isinstance(receipt, dict) and receipt.get("enrich_pending"):
                receipt, enrich, exception_detail = _resolve_enrich_exception_state(
                    job, receipt, attempt, run_summary
                )
                enrich_interrupted = True
            if enrich_interrupted:
                job.update(
                    status="interrupted",
                    phase="interrupted",
                    result=receipt,
                    error_code="INDEX_ENRICH_INTERRUPTED",
                    enrich=enrich,
                )
            elif receipt:
                self._mark_job_succeeded(job, result=receipt)
            elif self.closed:
                job.update(
                    status="interrupted",
                    phase="interrupted",
                    result=receipt,
                    error_code=(
                        exc.code
                        if isinstance(exc, CleanroomException)
                        else "INDEX_PROCESS_INTERRUPTED"
                    ),
                )
            else:
                error_code = (
                    exc.code
                    if isinstance(exc, CleanroomException)
                    else "INDEX_EXECUTION_FAILED"
                )
                self._mark_job_failed(job, error_code=error_code, result=receipt)
            job["version"] += 1
            with suppress(Exception):
                self._save(job)
            if exception_detail is not None:
                _log_enrich_interrupt(job_id, exception_detail)
            registration = job.get("_resource_folder_registration") or {}
            if registration.get("operation_id"):
                with suppress(Exception):
                    self._settle_resource_folder_registration(
                        str(registration["operation_id"]), committed=bool(receipt)
                    )

    def _run_attempt(self, job_id, attempt):
        summary = None
        try:
            with self.condition:
                job = self.store.read()["jobs"][job_id]
                if job["attempt"] != attempt or job["status"] in TERMINAL:
                    return
                if job["status"] == "queued":
                    job["status"] = "running"
                    job["phase"] = (
                        "tagging"
                        if (job.get("_request") or {}).get("kind") == "content_labels"
                        else "scanning"
                    )
                    job["version"] += 1
                    self._save(job)
            job = self._checkpoint(job_id, attempt)
            self._reverify_workspace_context(job)
            roots = self._check(job)
            request = dict(job["_request"])
            if self._run_ai_job_kind(job_id, attempt, roots, request):
                return
            fast_scan = request.get("kind") == "reindex"
            if fast_scan:
                request["_fast_scan"] = True
            files = self._scan(job_id, attempt, roots, request)
            generation_stats = getattr(files, "generation_stats", None)
            enrich_tasks = (
                list(getattr(files, "enrich_tasks", None) or []) if fast_scan else []
            )
            if enrich_tasks:
                total_units = sum(
                    int(bool(task.get("want_video")))
                    + int(bool(task.get("want_hash")))
                    + int(bool(task.get("want_media_meta")))
                    for task in enrich_tasks
                )
                summary = self._build_enrich_summary(job_id, total_units, attempt)
            result, pre_commit_existing = self._commit_and_settle_scan(
                job_id, attempt, files, generation_stats, enrich_tasks, summary
            )
            if not enrich_tasks:
                return
            self._finalize_enrich_attempt(
                job_id, attempt, files, enrich_tasks, result, summary, pre_commit_existing
            )
        except _Stopped:
            return
        except Exception as exc:
            self._handle_attempt_exception(job_id, attempt, exc, summary)
