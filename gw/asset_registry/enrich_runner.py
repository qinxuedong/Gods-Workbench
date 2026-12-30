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

"""快扫入库后的后台并发富化执行器（视频探测、媒体元信息、文件哈希与中断收尾）。"""

from __future__ import annotations

import copy
import importlib
import threading
import time
from concurrent.futures import ThreadPoolExecutor
from contextlib import suppress
from pathlib import Path
from queue import Empty, Queue

from gw.asset_registry.enrich_state import (
    _ENRICH_ACTIVITY,
    ENRICH_BATCH_INTERVAL_SECONDS,
    ENRICH_BATCH_SIZE,
    ENRICH_HASH_CHUNK_BYTES,
    ENRICH_STALL_SECONDS,
    _current_enrich_heartbeat,
    _enrich_gate,
    _enrich_interrupt_reason_label,
    _enrich_note_failure,
    _enrich_record_computed,
    _enrich_record_reused,
    _enrich_stamp_interrupt,
    _enrich_sync_pending,
    _enrich_touch_watermark,
    _EnrichHeartbeat,
    _EnrichVideoLease,
    _log_enrich_persist_failure,
)
from gw.asset_registry.index_concurrency import (
    _enrich_hash_concurrency,
    _enrich_video_concurrency,
)
from gw.asset_registry.index_media_reuse import (
    _audio_index_data,
    _empty_reuse_stats,
    _image_index_data,
    _media_meta_complete,
    _record_media_metadata_warning,
    _record_scene_detection_failure,
    _resolve_reuse_match,
    _same_file_version,
    _video_index_data,
    audio_detail_fields,
    image_detail_fields,
    video_detail_fields,
)
from gw.asset_registry.index_state_store import (
    _HASH_LIMIT_BYTES,
    CONTENT_FINGERPRINT_FIELD,
    HASH_MODE_FULL,
    HASH_MODE_SAMPLED,
    PROGRESS_MIN_INTERVAL_SECONDS,
    TERMINAL,
    _Stopped,
)


class _IndexEnrichRunnerMixin:
    """后台并发富化 worker、批量落盘与中断/看门狗收尾编排。"""

    def _enrich_video_value(self, task):
        """复用既有探测入口，产物形状与单阶段实现逐字段一致。"""
        metadata, duration = _video_index_data(Path(task["path"]))
        return {"metadata": metadata, "duration": duration}

    def _enrich_media_meta_value(self, task):
        """提取图片/音频基础技术元数据，异常在探针内优雅降级。"""
        media_kind = str(task.get("media_meta_kind") or "")
        path = Path(task["path"])
        if media_kind == "image":
            return _image_index_data(path)
        if media_kind == "audio":
            return _audio_index_data(path)
        return {"metadata": {}, "duration": None}

    def _enrich_hash_value(self, task, job_id, attempt):
        """复用既有哈希口径（含防篡改三件套），仅把分块放宽到 8 MiB。"""
        from gw.asset_registry.dedup_confirm import build_full_sha256_cache

        path = Path(task["path"])
        stat_info = task["stat"]
        heartbeat = _current_enrich_heartbeat()
        if stat_info.st_size > _HASH_LIMIT_BYTES:
            return {
                "sha256": self._sampled_hash(job_id, attempt, path, stat_info, heartbeat),
                "hash_mode": HASH_MODE_SAMPLED,
            }
        digest = self._hash(
            job_id, attempt, path, stat_info, ENRICH_HASH_CHUNK_BYTES, heartbeat
        )
        return {
            "sha256": digest, "hash_mode": HASH_MODE_FULL,
            "full_sha256_cache": build_full_sha256_cache(digest, stat_info, source="index_full"),
        }

    def _enrich_acquire(self, gate, stop, job_id, attempt):
        """拿通道闸门；等不到就短暂让出，暂停阻塞、取消抛 ``_Stopped``。"""
        while not stop.is_set():
            if gate.acquire(0.2):
                return True
            self._checkpoint(job_id, attempt)
        return False

    def _enrich_worker(
        self, kind, pending, completed, stop, job_id, attempt, tasks, heartbeat
    ):
        """通道 worker：在条目边界检查暂停/取消，失败只上报不整单失败。"""
        gate = _enrich_gate(kind)
        _ENRICH_ACTIVITY.heartbeat = heartbeat
        while not stop.is_set():
            try:
                index = pending.get(timeout=0.2)
            except Empty:
                continue
            try:
                if index is None:
                    return
                try:
                    self._checkpoint(job_id, attempt)
                    acquired = self._enrich_acquire(gate, stop, job_id, attempt)
                except _Stopped:
                    stop.set()
                    return
                if not acquired:
                    return
                try:
                    if kind == "video":
                        observe_scene_timeout = importlib.import_module("gw.media.scene_detector").observe_scene_timeout
                        size_bytes = int(getattr(task.get("stat"), "st_size", 0) or 0) if (task := tasks[index]) else 0
                        with _EnrichVideoLease(heartbeat, size_bytes=size_bytes) as lease, observe_scene_timeout(lease.extend_to):
                            value = self._enrich_video_value(task)
                    elif kind == "media_meta":
                        value = self._enrich_media_meta_value(tasks[index])
                    else:
                        value = self._enrich_hash_value(tasks[index], job_id, attempt)
                    heartbeat.beat()
                    completed.put((index, kind, value, None))
                except _Stopped:
                    stop.set()
                    return
                except Exception as exc:
                    completed.put((index, kind, None, str(exc)))
                finally:
                    gate.release()
            finally:
                pending.task_done()

    def _save_enrich_progress(self, job, summary):
        """job 顶层 enrich 进度落盘，落盘失败仅记日志不阻断富化。"""
        _enrich_touch_watermark(summary, int(job.get("attempt") or 0))
        job_id = job.get("job_id")
        attempt = job.get("attempt")
        try:
            with self.condition:
                current = self.store.read()["jobs"].get(job_id)
                if current is None or current["attempt"] != attempt or current["status"] in TERMINAL:
                    return False
                current["enrich"] = dict(summary)
                self._save_progress(current)
            return True
        except Exception as exc:
            _log_enrich_persist_failure("进度", job_id, attempt, exc)
            return False

    def _flush_enrich_batch(self, job, files, tasks, ready, results, summary):
        """把已补齐的条目合并进已存在资产；复用 _commit_items 的字段合并与检索索引。"""
        indexes = sorted(ready)
        ready.clear()
        batch = []
        for index in indexes:
            task = tasks[index]
            item = files[task["index"]]
            video = results[index].get("video")
            media_meta = results[index].get("media_meta")
            hashed = results[index].get("hash")
            if video is not None:
                metadata = dict(item.get("metadata") or {})
                metadata.update(video["metadata"])
                item["metadata"] = metadata
                if video["duration"] is not None:
                    item["duration"] = video["duration"]
                item.update(video_detail_fields(metadata))
            if media_meta is not None:
                metadata = dict(item.get("metadata") or {})
                metadata.update(media_meta["metadata"])
                item["metadata"] = metadata
                if media_meta.get("duration") is not None:
                    item["duration"] = media_meta["duration"]
                item.update(image_detail_fields(metadata))
                item.update(audio_detail_fields(metadata))
            if hashed is not None:
                item.update(hashed)
            batch.append(item)
        if batch:
            self._commit_items(
                job, batch, None, {"receipt_mode": "skip", "update_only": True}
            )
        self._save_enrich_progress(job, summary)

    @staticmethod
    def _enrich_apply_hash_plan(
        index, task, item, current, *, hash_skipped, reuse_match,
        needed, summary, carry, reuse_applied, reuse_stats, hash_pending,
    ) -> int:
        if not task["want_hash"]:
            return 0
        if hash_skipped:
            for field in ("sha256", "hash_mode", "full_sha256_cache"):
                if field in current:
                    item[field] = current[field]
            needed[index] -= 1
            _enrich_record_reused(summary, carry, skipped=True)
            return 1
        if reuse_match and reuse_match.get("full_sha256"):
            digest = str(reuse_match["full_sha256"])
            item["sha256"] = digest
            item["hash_mode"] = HASH_MODE_FULL
            try:
                from gw.asset_registry.dedup_confirm import build_full_sha256_cache

                item["full_sha256_cache"] = build_full_sha256_cache(
                    digest, task["stat"], source="index_reuse"
                )
            except Exception:
                item.pop("full_sha256_cache", None)
            needed[index] -= 1
            _enrich_record_reused(summary, carry, skipped=False)
            reuse_applied[index] = True
            reuse_stats["hash_reused"] += 1
            return 1
        hash_pending.put(index)
        return 0

    @staticmethod
    def _enrich_apply_video_plan(
        index, task, item, current, current_metadata, *, video_skipped, reuse_match,
        needed, summary, carry, reuse_applied, reuse_stats, video_pending,
    ) -> int:
        if not task["want_video"]:
            return 0
        if video_skipped:
            metadata = dict(item.get("metadata") or {})
            for field in ("video_segments", "video_metadata"):
                if field in current_metadata:
                    metadata[field] = current_metadata[field]
            item["metadata"] = metadata
            if "duration" in current:
                item["duration"] = current["duration"]
            needed[index] -= 1
            _enrich_record_reused(summary, carry, skipped=True)
            return 1
        if reuse_match and reuse_match.get("video"):
            video_payload = reuse_match["video"]
            metadata = dict(item.get("metadata") or {})
            metadata["video_segments"] = copy.deepcopy(video_payload.get("video_segments") or [])
            metadata["video_metadata"] = copy.deepcopy(video_payload.get("video_metadata") or {})
            item["metadata"] = metadata
            if video_payload.get("duration") is not None:
                item["duration"] = video_payload["duration"]
            item.update(video_detail_fields(metadata))
            needed[index] -= 1
            _enrich_record_reused(summary, carry, skipped=False)
            reuse_applied[index] = True
            reuse_stats["video_reused"] += 1
            return 1
        video_pending.put(index)
        return 0

    @staticmethod
    def _enrich_apply_media_meta_plan(
        index, task, item, current, current_media_meta, media_kind, media_meta_key,
        *, media_meta_skipped, reuse_match, needed, summary, carry,
        reuse_applied, media_meta_pending,
    ) -> int:
        if not task.get("want_media_meta"):
            return 0
        reused_media_payload = reuse_match.get("media_meta") if isinstance(reuse_match, dict) else None
        if media_meta_skipped:
            metadata = dict(item.get("metadata") or {})
            metadata[media_meta_key] = current_media_meta
            item["metadata"] = metadata
            if media_kind == "image":
                item.update(image_detail_fields(metadata))
            else:
                if "duration" in current:
                    item["duration"] = current["duration"]
                item.update(audio_detail_fields(metadata))
            needed[index] -= 1
            _enrich_record_reused(summary, carry, skipped=True)
            return 1
        if (
            isinstance(reused_media_payload, dict)
            and reused_media_payload.get("kind") == media_kind
            and isinstance(reused_media_payload.get("metadata"), dict)
        ):
            metadata = dict(item.get("metadata") or {})
            metadata[media_meta_key] = copy.deepcopy(reused_media_payload["metadata"])
            item["metadata"] = metadata
            if media_kind == "image":
                item.update(image_detail_fields(metadata))
            else:
                if reused_media_payload.get("duration") is not None:
                    item["duration"] = reused_media_payload["duration"]
                item.update(audio_detail_fields(metadata))
            _record_media_metadata_warning(summary, metadata)
            needed[index] -= 1
            _enrich_record_reused(summary, carry, skipped=False)
            reuse_applied[index] = True
            return 1
        media_meta_pending.put(index)
        return 0

    @staticmethod
    def _lookup_reuse_match(item, task, reuse_index, ambiguous_indexes, index):
        fingerprint = str(item.get(CONTENT_FINGERPRINT_FIELD) or "").strip().lower()
        candidates = reuse_index.get(fingerprint) if fingerprint else None
        if not candidates:
            return None
        try:
            reuse_match = _resolve_reuse_match(
                candidates,
                size_bytes=int(item.get("size_bytes") or 0),
                identity=(str(task["root_id"]), str(task["canonical_relpath"])),
            )
        except Exception:
            return None
        if reuse_match and (
            reuse_match.get("ambiguous")
            or reuse_match.get("video_ambiguous")
            or reuse_match.get("media_meta_ambiguous")
        ):
            ambiguous_indexes.add(index)
        return reuse_match

    def _enrich_plan_tasks(
        self, files, tasks, existing, summary, carry, needed, ready,
        video_pending, hash_pending, media_meta_pending,
    ) -> tuple[int, dict]:
        reuse_index = self._build_reuse_index(files, tasks)
        reuse_stats = _empty_reuse_stats(getattr(files, "fingerprint_unavailable", 0))
        reuse_applied: dict[int, bool] = {}
        ambiguous_indexes: set[int] = set()
        received = 0
        for index, task in enumerate(tasks):
            item = files[task["index"]]
            current = existing.get((str(task["root_id"]), str(task["canonical_relpath"])))
            if not isinstance(current, dict):
                current = {}
            unchanged = _same_file_version(current.get("scan_version"), item.get("scan_version"))
            current_metadata = current.get("metadata") if isinstance(current.get("metadata"), dict) else {}
            current_video_meta = (
                current_metadata.get("video_metadata")
                if isinstance(current_metadata.get("video_metadata"), dict)
                else {}
            )
            hash_skipped = bool(task["want_hash"] and current.get("sha256") and unchanged)
            video_skipped = bool(
                task["want_video"]
                and current_video_meta.get("scene_detection_status") == "complete"
                and unchanged
            )
            media_kind = str(task.get("media_meta_kind") or "")
            media_meta_key = "image_metadata" if media_kind == "image" else "audio_metadata"
            current_media_meta = current_metadata.get(media_meta_key) if task.get("want_media_meta") else None
            media_meta_skipped = bool(
                task.get("want_media_meta")
                and _media_meta_complete(media_kind, current, current_media_meta)
                and unchanged
            )
            reuse_match = None
            if (
                (task["want_hash"] and not hash_skipped)
                or (task["want_video"] and not video_skipped)
                or (task.get("want_media_meta") and not media_meta_skipped)
            ):
                reuse_match = self._lookup_reuse_match(item, task, reuse_index, ambiguous_indexes, index)
            received += self._enrich_apply_hash_plan(
                index, task, item, current, hash_skipped=hash_skipped, reuse_match=reuse_match,
                needed=needed, summary=summary, carry=carry, reuse_applied=reuse_applied,
                reuse_stats=reuse_stats, hash_pending=hash_pending,
            )
            received += self._enrich_apply_video_plan(
                index, task, item, current, current_metadata, video_skipped=video_skipped,
                reuse_match=reuse_match, needed=needed, summary=summary, carry=carry,
                reuse_applied=reuse_applied, reuse_stats=reuse_stats, video_pending=video_pending,
            )
            received += self._enrich_apply_media_meta_plan(
                index, task, item, current, current_media_meta, media_kind, media_meta_key,
                media_meta_skipped=media_meta_skipped, reuse_match=reuse_match, needed=needed,
                summary=summary, carry=carry, reuse_applied=reuse_applied,
                media_meta_pending=media_meta_pending,
            )
            if reuse_applied.get(index):
                if needed[index] == 0:
                    ready.add(index)
                else:
                    reuse_stats["partial_reused"] += 1
            elif needed[index] == 0:
                reuse_stats["skipped"] += 1
        reuse_stats["reused"] = sum(1 for i in reuse_applied if needed.get(i, 0) == 0)
        reuse_stats["pending_compute"] = sum(1 for v in needed.values() if v > 0)
        reuse_stats["ambiguous"] = len(ambiguous_indexes)
        return received, reuse_stats

    def _enrich_consume_results(
        self, job, files, tasks, completed, stop, needed, ready, results, summary, carry,
        heartbeat, *, received: int, total: int,
    ):
        job_id, attempt = job["job_id"], job["attempt"]
        last_flush = time.monotonic()
        heartbeat.beat()
        last_progress_save = last_flush
        abort_reason = None
        abort_heartbeat_age = None
        while received < total and not stop.is_set():
            try:
                index, kind, value, error = completed.get(timeout=0.2)
            except Empty:
                with self.condition:
                    current_job = self.store.read()["jobs"].get(job_id)
                    if self.closed or current_job is None or current_job["attempt"] != attempt or current_job["status"] in TERMINAL:
                        stop.set()
                        abort_reason = self._enrich_abort_reason(job_id, attempt)
                        break
                    if current_job["status"] == "paused":
                        heartbeat.beat()
                now = time.monotonic()
                if now - heartbeat.last() > ENRICH_STALL_SECONDS:
                    stop.set()
                    abort_reason = "stalled"
                    abort_heartbeat_age = heartbeat.age()
                    break
                if ready and now - last_flush >= ENRICH_BATCH_INTERVAL_SECONDS:
                    self._flush_enrich_batch(job, files, tasks, ready, results, summary)
                    last_flush = now
                continue
            received += 1
            heartbeat.beat()
            if error is not None:
                _enrich_note_failure(summary)
            else:
                results[index][kind] = value
                if kind == "media_meta":
                    _record_media_metadata_warning(summary, value.get("metadata"))
                    _enrich_record_computed(summary, carry)
                else:
                    scene_failed = kind == "video" and _record_scene_detection_failure(
                        summary, value["metadata"]
                    )
                    if not scene_failed:
                        _enrich_record_computed(summary, carry)
                    else:
                        _enrich_sync_pending(summary)
            needed[index] -= 1
            if needed[index] == 0:
                ready.add(index)
            now = time.monotonic()
            if now - last_progress_save >= PROGRESS_MIN_INTERVAL_SECONDS:
                self._save_enrich_progress(job, summary)
                last_progress_save = now
            if len(ready) >= ENRICH_BATCH_SIZE or (ready and now - last_flush >= ENRICH_BATCH_INTERVAL_SECONDS):
                self._flush_enrich_batch(job, files, tasks, ready, results, summary)
                last_flush = now
        if ready:
            self._flush_enrich_batch(job, files, tasks, ready, results, summary)
        return received, abort_reason, abort_heartbeat_age

    def _enrich_finalize_outcome(
        self, job, files, snapshot_result, summary, heartbeat,
        *, received: int, total: int, abort_reason, abort_heartbeat_age,
    ):
        job_id, attempt = job["job_id"], job["attempt"]
        _enrich_sync_pending(summary)
        if received < total:
            external_reason = self._enrich_abort_reason(job_id, attempt)
            reason = external_reason or abort_reason
            summary["interrupted"] = True
            summary["interrupt_reason"] = reason or "stalled"
            age = heartbeat.age() if external_reason is not None else (
                abort_heartbeat_age if abort_heartbeat_age is not None else heartbeat.age()
            )
            _enrich_stamp_interrupt(
                summary, reason=_enrich_interrupt_reason_label(reason or "stalled"),
                attempt=attempt, heartbeat_age_seconds=age,
            )
            self._persist_enrich_interrupt(job, summary)
            return self._pending_enrich_result(snapshot_result, summary, files=files, job=job)
        reason = self._enrich_abort_reason(job_id, attempt)
        if reason is not None:
            summary["interrupted"] = True
            summary["interrupt_reason"] = reason
            _enrich_stamp_interrupt(
                summary, reason=_enrich_interrupt_reason_label(reason),
                attempt=attempt, heartbeat_age_seconds=heartbeat.age(),
            )
            self._persist_enrich_interrupt(job, summary)
            return self._pending_enrich_result(snapshot_result, summary, files=files, job=job)
        _enrich_touch_watermark(summary, attempt)
        return self._finalize_enrich_result(job, files, snapshot_result, summary)

    def _enrich(self, job, files, tasks, snapshot_result, summary, pre_commit_existing):
        """双通道并发补齐视频元数据与哈希，按批次增量落盘。"""
        job_id, attempt = job["job_id"], job["attempt"]
        video_workers, hash_workers = _enrich_video_concurrency(), _enrich_hash_concurrency()
        summary["video_concurrency"], summary["hash_concurrency"] = video_workers, hash_workers
        video_pending, hash_pending, media_meta_pending, completed = Queue(), Queue(), Queue(), Queue()
        stop = threading.Event()
        results = {index: {} for index in range(len(tasks))}
        needed = {
            i: int(bool(t.get("want_video"))) + int(bool(t.get("want_hash"))) + int(bool(t.get("want_media_meta")))
            for i, t in enumerate(tasks)
        }
        ready, total = set(), int(summary["total"])
        resume_info = summary.get("resume") if isinstance(summary.get("resume"), dict) else {}
        carry = {
            "done": max(0, int(resume_info.get("carried_done") or 0)),
            "failed": max(0, int(resume_info.get("carried_failed") or 0)),
        }
        received, reuse_stats = self._enrich_plan_tasks(
            files, tasks, pre_commit_existing or {}, summary, carry, needed, ready,
            video_pending, hash_pending, media_meta_pending,
        )
        files.reuse_stats = reuse_stats
        if received >= total:
            self._save_enrich_progress(job, summary)
            if ready:
                self._flush_enrich_batch(job, files, tasks, ready, results, summary)
            return self._finalize_enrich_result(job, files, snapshot_result, summary)
        heartbeat = _EnrichHeartbeat()
        video_pool = ThreadPoolExecutor(max_workers=video_workers, thread_name_prefix="gw-enrich-video")
        hash_pool = ThreadPoolExecutor(max_workers=hash_workers, thread_name_prefix="gw-enrich-hash")
        media_meta_pool = (
            ThreadPoolExecutor(max_workers=hash_workers, thread_name_prefix="gw-enrich-media-meta")
            if not media_meta_pending.empty()
            else None
        )
        futures = [
            video_pool.submit(self._enrich_worker, "video", video_pending, completed, stop, job_id, attempt, tasks, heartbeat)
            for _ in range(video_workers)
        ] + [
            hash_pool.submit(self._enrich_worker, "hash", hash_pending, completed, stop, job_id, attempt, tasks, heartbeat)
            for _ in range(hash_workers)
        ]
        if media_meta_pool is not None:
            futures.extend(
                media_meta_pool.submit(self._enrich_worker, "media_meta", media_meta_pending, completed, stop, job_id, attempt, tasks, heartbeat)
                for _ in range(hash_workers)
            )
        try:
            received, abort_reason, abort_heartbeat_age = self._enrich_consume_results(
                job, files, tasks, completed, stop, needed, ready, results, summary, carry,
                heartbeat, received=received, total=total,
            )
        except Exception:
            _enrich_stamp_interrupt(summary, reason="exception", attempt=attempt, heartbeat_age_seconds=heartbeat.age())
            self._save_enrich_progress(job, summary)
            raise
        finally:
            stop.set()
            for _ in range(video_workers):
                video_pending.put(None)
            for _ in range(hash_workers):
                hash_pending.put(None)
            for _ in range(hash_workers if media_meta_pool is not None else 0):
                media_meta_pending.put(None)
            video_pool.shutdown(wait=True)
            hash_pool.shutdown(wait=True)
            if media_meta_pool is not None:
                media_meta_pool.shutdown(wait=True)
            for future in futures:
                with suppress(Exception):
                    future.exception()
        return self._enrich_finalize_outcome(
            job, files, snapshot_result, summary, heartbeat,
            received=received, total=total, abort_reason=abort_reason,
            abort_heartbeat_age=abort_heartbeat_age,
        )
