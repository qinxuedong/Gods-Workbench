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

"""富化期 SQLite 行级增量提交、检索写连接复用、文件哈希与复用索引构建。"""

from __future__ import annotations

import contextlib
import hashlib
import os
import struct
from pathlib import Path
from typing import Any

from gw.asset_registry.enrich_state import (
    _enrich_touch_watermark,
    _enrich_watermark_from,
    _enrich_watermark_issue,
    _log_enrich_interrupt,
    _log_enrich_persist_failure,
)
from gw.asset_registry.index_commit_items import _merge_reindexed_fields
from gw.asset_registry.index_concurrency import (
    _enrich_hash_concurrency,
    _enrich_video_concurrency,
)
from gw.asset_registry.index_media_reuse import (
    _content_fingerprint_layout,
    _reuse_entry_from_asset,
    _reuse_scope_ids,
    _same_file_version,
)
from gw.asset_registry.index_state_store import (
    _CONTENT_FINGERPRINT_DOMAIN,
    _HASH_SAMPLE_BYTES,
    _SAMPLED_HASH_DOMAIN,
    CONTENT_FINGERPRINT_FIELD,
    HASH_MODE_FULL,
    HASH_MODE_SAMPLED,
    TERMINAL,
    _error,
)
from gw.core import storage
from gw.core.errors import CleanroomException
from gw.workspaces import context as workspace_context


class _IndexEnrichCommitMixin:
    """文件防篡改哈希、富化行级增量提交、收据更新与复用索引。"""

    def _open_verified_file(self, path, expected, *, path_msg: str, file_msg: str):
        with self.condition:
            if (
                path.resolve() != path.absolute()
                and not storage._is_network_path(str(path))
            ):
                _error(403, "INDEX_PATH_CHANGED", path_msg)
            handle = path.open("rb")
            actual = os.fstat(handle.fileno())
            if (actual.st_ino, actual.st_dev, actual.st_size) != (
                expected.st_ino,
                expected.st_dev,
                expected.st_size,
            ):
                handle.close()
                _error(409, "INDEX_FILE_CHANGED", file_msg)
            return handle

    def _hash(
        self,
        job_id,
        attempt,
        path,
        expected,
        chunk_bytes=1024 * 1024,
        heartbeat=None,
    ):
        """完整 sha256；沿用防篡改三件套，网络路径仅豁免 resolve()/absolute() 形态差。"""
        self._checkpoint(job_id, attempt)
        handle = self._open_verified_file(
            path, expected, path_msg="摘要源路径已改变", file_msg="摘要源文件已改变"
        )
        digest = hashlib.sha256()
        try:
            while True:
                self._checkpoint(job_id, attempt)
                with self.condition:
                    chunk = handle.read(chunk_bytes)
                if not chunk:
                    break
                if heartbeat is not None:
                    heartbeat.beat()
                digest.update(chunk)
            final = os.fstat(handle.fileno())
            if (final.st_size, final.st_mtime_ns) != (
                expected.st_size,
                expected.st_mtime_ns,
            ):
                _error(409, "INDEX_FILE_CHANGED", "摘要计算期间文件已改变")
        finally:
            handle.close()
        return digest.hexdigest()

    def _sampled_hash(self, job_id, attempt, path, expected, heartbeat=None):
        """超限文件采样哈希：域分离前缀防与完整 sha256 碰撞，含首尾 4MiB+长度（已知边界：仅改中间段不感知）。"""
        self._checkpoint(job_id, attempt)
        handle = self._open_verified_file(
            path, expected, path_msg="摘要源路径已改变", file_msg="摘要源文件已改变"
        )
        digest = hashlib.sha256()
        digest.update(_SAMPLED_HASH_DOMAIN)
        digest.update(struct.pack("<Q", expected.st_size))
        size = expected.st_size
        try:
            for offset in (0, max(0, size - _HASH_SAMPLE_BYTES)):
                handle.seek(offset)
                self._checkpoint(job_id, attempt)
                sample = handle.read(_HASH_SAMPLE_BYTES)
                if heartbeat is not None:
                    heartbeat.beat()
                digest.update(sample)
            final = os.fstat(handle.fileno())
            if (final.st_size, final.st_mtime_ns) != (
                expected.st_size,
                expected.st_mtime_ns,
            ):
                _error(409, "INDEX_FILE_CHANGED", "摘要计算期间文件已改变")
        finally:
            handle.close()
        return digest.hexdigest()

    def _content_fingerprint(self, job_id, attempt, path, expected):
        """轻量内容采样指纹：域分离前缀+大小+头/中/尾小块，避免与完整 sha256 共摘要空间误配。"""
        size = int(expected.st_size)
        self._hot_checkpoint(job_id, attempt)
        handle = self._open_verified_file(
            path, expected, path_msg="指纹源路径已改变", file_msg="指纹源文件已改变"
        )
        digest = hashlib.sha256()
        digest.update(_CONTENT_FINGERPRINT_DOMAIN)
        digest.update(struct.pack("<Q", size))
        try:
            for offset, length in _content_fingerprint_layout(size):
                digest.update(struct.pack("<Q", offset))
                digest.update(struct.pack("<Q", length))
                if length <= 0:
                    continue
                handle.seek(offset)
                sample = handle.read(length)
                if len(sample) != length:
                    _error(409, "INDEX_FILE_CHANGED", "指纹采样读取长度不一致")
                digest.update(sample)
            final = os.fstat(handle.fileno())
            if (final.st_size, final.st_mtime_ns) != (
                expected.st_size,
                expected.st_mtime_ns,
            ):
                _error(409, "INDEX_FILE_CHANGED", "指纹计算期间文件已改变")
        finally:
            handle.close()
        return digest.hexdigest()

    def _write_receipt_result(self, job, result):
        """富化结束后把收据从「快照态」更新为终态（幂等键不变）。"""
        from gw.asset_registry import repository as repo

        receipt_id = f"{job['job_id']}:{job['attempt']}"

        def update(receipts):
            if not isinstance(receipts, dict):
                receipts = {}
            receipts[receipt_id] = result
            return receipts

        execution_context = self._reverify_workspace_context(job)
        token = (
            workspace_context.set_execution_context(execution_context)
            if execution_context
            else None
        )
        try:
            return repo.update_registry_section("index_job_receipts", update)
        finally:
            if token is not None:
                workspace_context.reset_execution_context(token)

    def _finalize_enrich_result(self, job, files, snapshot_result, summary):
        """终态 result：沿用快照计数，哈希统计按补齐后的真实值覆盖。"""
        result = dict(snapshot_result)
        result.pop("enrich_pending", None)
        if job["_request"].get("hash_files"):
            result["hashed"] = sum(1 for x in files if x.get("hash_mode") == HASH_MODE_FULL)
            result["hash_sampled_oversize"] = sum(
                1 for x in files if x.get("hash_mode") == HASH_MODE_SAMPLED
            )
        else:
            result.pop("hashed", None)
            result.pop("hash_sampled_oversize", None)
        result["enrich"] = dict(summary)
        reuse_stats = getattr(files, "reuse_stats", None)
        if isinstance(reuse_stats, dict):
            result["reuse"] = {**reuse_stats, **_reuse_scope_ids(job)}
        self._write_receipt_result(job, result)
        return result

    def _enrich_abort_reason(self, job_id, attempt):
        """富化中断归因：只读任务当前状态，供取消/接管/停机分支如实收尾。"""
        if self.closed:
            return "closed"
        try:
            with self.condition:
                current = self.store.read()["jobs"].get(job_id)
        except Exception:
            return "closed"
        if current is None or current["attempt"] != attempt:
            return "superseded"
        status = str(current.get("status") or "")
        if status == "cancelled":
            return "cancelled"
        if status in ("failed", "interrupted"):
            return "failed"
        return None

    def _pending_enrich_result(self, snapshot_result, summary, *, files=None, job=None):
        """取消/接管/停机：收据保持快照态（含 enrich_pending），不写终态收据。"""
        result = dict(snapshot_result)
        result["enrich"] = dict(summary)
        reuse_stats = getattr(files, "reuse_stats", None) if files is not None else None
        if isinstance(reuse_stats, dict) and isinstance(job, dict):
            result["reuse"] = {**reuse_stats, **_reuse_scope_ids(job)}
        return result

    def _persist_enrich_interrupt(self, job, summary):
        """把中断现场落盘进 job.enrich 并输出生命周期日志。"""
        job_id = job.get("job_id")
        attempt = job.get("attempt")
        detail = summary.get("interrupt_detail")
        try:
            with self.condition:
                current = self.store.read()["jobs"].get(job_id)
                if current is not None and current["attempt"] == attempt:
                    status = str(current.get("status") or "")
                    if status not in TERMINAL or status == "cancelled":
                        current["enrich"] = dict(summary)
                        self._save_progress(current)
        except Exception as exc:
            _log_enrich_persist_failure("中断现场", job_id, attempt, exc)
        _log_enrich_interrupt(str(job_id or ""), detail)
        return detail

    def _build_reuse_index(self, files, tasks):
        """为本次富化任务按采样指纹构建既有富化资产索引一次。"""
        if not any(
            str(files[task["index"]].get(CONTENT_FINGERPRINT_FIELD) or "").strip()
            for task in tasks
        ):
            return {}
        from gw.asset_registry import repository as repo

        try:
            snapshot = repo.readonly_registry_snapshot()
        except Exception:
            return {}
        index: dict[str, list[dict]] = {}
        for asset in (snapshot.get("assets") or {}).values():
            if not isinstance(asset, dict) or not repo._visible(asset):
                continue
            entry = _reuse_entry_from_asset(asset)
            if entry is None:
                continue
            index.setdefault(entry["fingerprint"], []).append(entry)
        return index

    def _build_enrich_summary(self, job_id: str, total_units: int, attempt: int) -> dict:
        """新建本趟 enrich 摘要；同一任务续跑时带入上一趟水位。"""
        with self.condition:
            current = self.store.read()["jobs"].get(job_id) or {}
        previous = current.get("enrich")
        fingerprint = str(current.get("_fingerprint") or "")
        summary = {
            "total": total_units, "done": 0, "failed": 0, "skipped": 0,
            "reused": 0, "computed": 0, "reuse_ratio": 0.0, "pending": total_units,
            "video_concurrency": _enrich_video_concurrency(),
            "hash_concurrency": _enrich_hash_concurrency(),
            "attempt": attempt, "roots_fingerprint": fingerprint,
            "last_progress_at": None, "watermark": None, "restart_reason": None,
            "resume": {
                "mode": "fresh", "from_attempt": None,
                "carried_done": 0, "carried_failed": 0, "reason": "first_pass",
            },
        }
        issue = _enrich_watermark_issue(previous)
        prior_restart = (
            str(previous.get("restart_reason") or "").strip()
            if isinstance(previous, dict)
            else ""
        )
        watermark = None if issue is not None else _enrich_watermark_from(previous)
        if prior_restart and watermark is None:
            issue = prior_restart
        if watermark is not None:
            from_attempt = watermark["attempt"] or max(0, attempt - 1)
            previous_fingerprint = (
                str(previous.get("roots_fingerprint") or "")
                if isinstance(previous, dict)
                else ""
            )
            if previous_fingerprint and fingerprint and previous_fingerprint != fingerprint:
                summary["resume"] = {
                    "mode": "reset", "from_attempt": from_attempt,
                    "carried_done": 0, "carried_failed": 0, "reason": "roots_changed",
                }
            elif watermark["total"] and watermark["total"] != total_units:
                summary["resume"] = {
                    "mode": "reset", "from_attempt": from_attempt,
                    "carried_done": 0, "carried_failed": 0, "reason": "total_changed",
                }
            else:
                carried_done = min(watermark["done"], total_units)
                carried_failed = min(watermark["failed"], max(0, total_units - carried_done))
                summary.update({
                    "done": carried_done,
                    "failed": carried_failed,
                    "pending": max(0, total_units - carried_done - carried_failed),
                })
                summary["resume"] = {
                    "mode": "resumed", "from_attempt": from_attempt,
                    "carried_done": carried_done, "carried_failed": carried_failed,
                    "reason": "retry_resume",
                }
        elif issue is not None:
            summary["resume"] = {
                "mode": "reset", "from_attempt": None,
                "carried_done": 0, "carried_failed": 0, "reason": issue,
            }
            summary["restart_reason"] = issue
        _enrich_touch_watermark(summary, attempt)
        return summary

    def _get_enrich_search_engine(self, data_root):
        """为连续富化批次复用检索索引写连接，避免每批重复关闭检查点。"""
        from gw.asset_registry import repository as repo
        from gw.core.sqlite_vec_engine import SQLiteVecEngine

        base_root = Path(data_root) if data_root is not None else self.root
        db_path = base_root / repo.ASSET_SEARCH_INDEX_FILENAME
        key = str(db_path.resolve())
        with self._enrich_search_engine_lock:
            if (
                self._enrich_search_engine is not None
                and self._enrich_search_engine_key == key
            ):
                return self._enrich_search_engine
            old_engine = self._enrich_search_engine
            self._enrich_search_engine = None
            self._enrich_search_engine_key = None
        if old_engine is not None:
            with contextlib.suppress(Exception):
                old_engine.close()
        db_path.parent.mkdir(parents=True, exist_ok=True)
        engine = SQLiteVecEngine(db_path)
        with self._enrich_search_engine_lock:
            if (
                self._enrich_search_engine is not None
                and self._enrich_search_engine_key == key
            ):
                existing = self._enrich_search_engine
                engine.close()
                return existing
            if self._enrich_search_engine is None and not self.closed:
                self._enrich_search_engine = engine
                self._enrich_search_engine_key = key
                return engine
        engine.close()
        raise CleanroomException(409, "INDEX_JOBS_CLOSED", "索引任务服务已关闭")

    def _close_enrich_search_engine(self) -> None:
        with self._enrich_search_engine_lock:
            engine = self._enrich_search_engine
            self._enrich_search_engine = None
            self._enrich_search_engine_key = None
        if engine is not None:
            with contextlib.suppress(Exception):
                engine.close()

    @staticmethod
    def _apply_enrich_batch_item_in_tx(
        tx,
        job,
        item,
        by_relpath,
        *,
        indexed_docs,
        indexed_shot_pairs,
        indexed_vector_pairs,
        vector_active: bool,
        search_documents: dict[str, dict],
        vector_candidates: dict[str, Any],
        repo,
    ) -> tuple[int, bool]:
        root_id = item["root_id"]
        canonical_relpath = item["canonical_relpath"]
        found = tx.find_asset_by_identity(root_id, canonical_relpath)
        if found is None:
            matches = by_relpath.get(canonical_relpath) or []
            if job["_request"].get("legacy_identity_scan_complete") and len(matches) == 1:
                found = tx.find_unidentified_asset_by_relpath(canonical_relpath)
        if found is None:
            return 0, False
        asset_id, existing = found
        if not asset_id:
            asset_id = str(existing.get("asset_id") or existing.get("id") or "")
        backfilled = False
        if not existing.get("root_id"):
            existing["root_id"] = root_id
            existing["storage_root_id"] = item.get("storage_root_id")
            backfilled = True
        if not existing.get("canonical_relpath"):
            existing["canonical_relpath"] = canonical_relpath
            backfilled = True
        item_version = item.get("scan_version")
        if not _same_file_version(existing.get("scan_version"), item_version):
            if backfilled and asset_id:
                tx.upsert_asset(asset_id, existing)
                return 0, True
            return 0, False
        changed = _merge_reindexed_fields(
            existing,
            item,
            update_only=True,
            was_lut=(existing.get("kind") == "lut"),
            version_changed=False,
            item_version=item_version,
        )
        updated_delta = 0
        if changed:
            existing["updated_at"] = storage.now_iso()
            updated_delta = 1
        mutated = False
        if (changed or backfilled) and asset_id:
            tx.upsert_asset(asset_id, existing)
            mutated = True
        if asset_id:
            expected_pairs = {
                (int(r["shot_index"]), str(r["content_hash"]))
                for r in repo._asset_shot_rows(existing)[0]
            }
            missing_sql = asset_id not in indexed_docs or (
                bool(expected_pairs) and indexed_shot_pairs.get(asset_id, set()) != expected_pairs
            )
            if changed or missing_sql:
                search_documents[asset_id] = existing
            if vector_active and (
                expected_pairs
                and (changed or not (expected_pairs <= indexed_vector_pairs.get(asset_id, set())))
                or repo.is_vectorizable_image_asset(existing)
            ):
                vector_candidates[asset_id] = dict(existing)
        return updated_delta, mutated

    def _commit_enrich_batch_in_tx(
        self,
        tx,
        job,
        files,
        indexed_docs,
        indexed_shot_pairs,
        indexed_vector_pairs,
        *,
        vector_active: bool,
        data_root,
        repo,
    ):
        vector_candidates: dict[str, Any] = {}
        valid_files = self._validate_tx_roots_and_filter(tx, job, files)
        by_relpath: dict[str, list[dict]] = {}
        for item in valid_files:
            by_relpath.setdefault(item["canonical_relpath"], []).append(item)
        updated = 0
        mutated_db = False
        search_documents: dict[str, dict] = {}
        for item in valid_files:
            d_upd, d_mut = self._apply_enrich_batch_item_in_tx(
                tx, job, item, by_relpath,
                indexed_docs=indexed_docs,
                indexed_shot_pairs=indexed_shot_pairs,
                indexed_vector_pairs=indexed_vector_pairs,
                vector_active=vector_active,
                search_documents=search_documents,
                vector_candidates=vector_candidates,
                repo=repo,
            )
            updated += d_upd
            mutated_db = mutated_db or d_mut
        try:
            revision = int(tx.get_section("revision", 1))
        except (TypeError, ValueError):
            revision = 1
        if updated > 0:
            revision += 1
            tx.set_section("revision", revision)
            try:
                enrich_only = int(tx.get_section("enrich_only_revisions", 0) or 0)
            except (TypeError, ValueError):
                enrich_only = 0
            tx.set_section("enrich_only_revisions", enrich_only + 1)
        if mutated_db:
            tx.bump_change_seq()
        if search_documents:
            search_engine = self._get_enrich_search_engine(data_root)
            try:
                repo._upsert_asset_search_documents(
                    search_documents.values(), data_root=data_root, engine=search_engine
                )
            except BaseException:
                self._close_enrich_search_engine()
                raise
        result = {"indexed": 0, "updated": updated, "scanned": len(valid_files), "revision": revision}
        if job["_request"].get("hash_files"):
            result["hashed"] = sum(1 for x in valid_files if x.get("hash_mode") == HASH_MODE_FULL)
            result["hash_sampled_oversize"] = sum(
                1 for x in valid_files if x.get("hash_mode") == HASH_MODE_SAMPLED
            )
        return result, vector_candidates

    def _commit_enrich_batch_incremental(
        self,
        job,
        files,
        indexed_docs,
        indexed_shot_pairs,
        indexed_vector_pairs,
        *,
        state_obj=None,
        vector_active: bool = True,
        data_root=None,
    ):
        """富化批次在 SQLite 注册表上的行级增量合并。"""
        from gw.asset_registry import repository as repo
        from gw.asset_registry import store as registry_store

        if state_obj is None:
            state_obj = repo.state()
        check_root = (
            data_root
            or getattr(self, "root", None)
            or repo._index_scan_runtime_data_root()
        )
        for tx_attempt in range(2):
            with state_obj.asset_batch_transaction() as tx:
                if tx is None:
                    sqlite_active = (
                        check_root is not None
                        and registry_store.read_change_seq(
                            Path(check_root) / registry_store.REGISTRY_DB_FILENAME
                        )
                        is not None
                    )
                    if not sqlite_active:
                        return None
                    if tx_attempt == 0:
                        registry_store.close_cached_writers()
                        continue
                    _error(503, "INDEX_REGISTRY_BUSY", "资产注册表写连接暂时不可用，请重试")
                self._check(job)
                return self._commit_enrich_batch_in_tx(
                    tx, job, files, indexed_docs, indexed_shot_pairs, indexed_vector_pairs,
                    vector_active=vector_active, data_root=data_root, repo=repo,
                )
        raise RuntimeError("unreachable")


def _index_content_labels(asset, labels, fingerprint_index, sha256_index) -> None:
    if not labels:
        return
    fingerprint = str(asset.get(CONTENT_FINGERPRINT_FIELD) or "").strip()
    if fingerprint:
        fingerprint_index.setdefault(fingerprint, labels)
    sha256 = str(asset.get("sha256") or "").strip()
    if sha256 and str(asset.get("hash_mode") or "") == HASH_MODE_FULL:
        sha256_index.setdefault(sha256, labels)
