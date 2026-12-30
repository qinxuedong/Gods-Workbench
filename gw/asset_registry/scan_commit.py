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

"""扫描期 SQLite 行级增量批提交、终态尾批收据落盘与在途批同步。"""

from __future__ import annotations

import stat
import time
from pathlib import Path
from typing import Any

from gw.asset_registry.index_commit_items import _merge_reindexed_fields
from gw.asset_registry.index_media_reuse import (
    _empty_reuse_stats,
    _file_version,
    _record_scene_detection_failure,
    _reuse_scope_ids,
    _same_file_version,
)
from gw.asset_registry.index_state_store import (
    HASH_MODE_FULL,
    HASH_MODE_SAMPLED,
    _error,
)
from gw.core import storage
from gw.workspaces import context as workspace_context


class _IndexScanCommitMixin:
    """扫描期增量批提交与终态尾批提交编排。"""

    def _commit(self, job, files, generation_stats=None):
        """原子提交扫描结果（既有入口，签名与语义保持三参数不变）。"""
        options = job.get("_enrich_commit_options") or {}
        result = None
        if (
            job.get("_request", {}).get("kind") == "reindex"
            and not job.get("_resource_folder_registration")
            and getattr(files, "allow_final_tx", False)
        ):
            result = self._commit_scan_final_tx(job, files, generation_stats, options)
        if result is None:
            result = self._commit_items(job, files, generation_stats, options)
        self._notify_lifecycle_hooks("after_commit")
        return result

    def _validate_tx_roots_and_filter(self, tx, job, items):
        """锁内二次校验允许根、已移出来源与清除墓碑，返回合法条目列表。"""
        from gw.asset_registry import repository as repo

        purging_section = tx.get_section("purging_roots", {})
        purging_raw = purging_section if isinstance(purging_section, dict) else {}
        purging_ids, _ = repo._purging_root_ids_and_keys(
            {"purging_roots": purging_raw}
        )
        commit_data_root = getattr(self, "root", None) or repo._index_scan_runtime_data_root()
        if commit_data_root is not None:
            data_path = Path(commit_data_root)
            removed_ids = repo._extract_removed_root_ids(
                repo._read_json_snapshot_no_lock(data_path / "allowed_roots.json"),
                repo._read_json_snapshot_no_lock(data_path / "storage_settings.json"),
                {"purging_roots": purging_raw},
            )
        else:
            removed_ids = repo._removed_root_ids()
        blocked_ids = purging_ids | removed_ids
        scoped_root_ids = {
            str(s.get("root_id") or "")
            for s in (job.get("_request", {}).get("scopes") or [])
            if s.get("root_id")
        }
        scoped_source_ids = {
            str(s.get("storage_root_id") or "")
            for s in (job.get("_request", {}).get("scopes") or [])
            if s.get("storage_root_id")
        }
        live_root_ids = (
            {storage.root_identity_id(r) for r in storage.allowed_roots()}
            if scoped_root_ids
            else set()
        )
        if (scoped_root_ids | scoped_source_ids) & blocked_ids or (
            scoped_root_ids
            and any(rid not in live_root_ids for rid in scoped_root_ids)
        ):
            _error(403, "INDEX_ROOTS_CHANGED", "允许根或来源配置已移除或正在清除")
        return [
            item
            for item in items
            if str(item.get("root_id") or "") not in blocked_ids
            and str(item.get("storage_root_id") or "") not in blocked_ids
            and (
                not scoped_root_ids
                or str(item.get("root_id") or "") in live_root_ids
            )
        ]

    @staticmethod
    def _resolve_scan_batch_identities(tx, job, valid_items):
        by_relpath: dict[str, list[dict]] = {}
        for item in valid_items:
            by_relpath.setdefault(item["canonical_relpath"], []).append(item)
        repair_queue = tx.get_section("identity_repair_queue", [])
        if not isinstance(repair_queue, list):
            repair_queue = []
        repair_queue_dirty = False
        legacy_complete = bool(job.get("_request", {}).get("legacy_identity_scan_complete"))
        resolved_entries: list[tuple[dict, tuple[str, dict] | None]] = []
        new_count = 0
        handled_legacy_relpaths: set[str] = set()
        for item in valid_items:
            root_id = item["root_id"]
            canonical_relpath = item["canonical_relpath"]
            found = tx.find_asset_by_identity(root_id, canonical_relpath)
            if found is None and canonical_relpath not in handled_legacy_relpaths:
                handled_legacy_relpaths.add(canonical_relpath)
                unidentified = [
                    (aid, rec)
                    for aid, rec in tx.find_assets_by_relpath(canonical_relpath)
                    if isinstance(rec, dict) and not rec.get("root_id")
                ]
                if unidentified:
                    matches = by_relpath.get(canonical_relpath) or []
                    if legacy_complete and len(matches) == 1:
                        last_bound = None
                        for aid, rec in unidentified:
                            rec["root_id"] = root_id
                            rec["storage_root_id"] = item.get("storage_root_id")
                            rec["canonical_relpath"] = canonical_relpath
                            tx.upsert_asset(aid, rec)
                            last_bound = (aid, rec)
                        found = last_bound
                    else:
                        for aid, rec in unidentified:
                            rec["identity_status"] = "ambiguous"
                            tx.upsert_asset(aid, rec)
                            if aid and aid not in repair_queue:
                                repair_queue.append(aid)
                                repair_queue_dirty = True
            if found is None:
                new_count += 1
            resolved_entries.append((item, found))
        if repair_queue_dirty:
            tx.set_section("identity_repair_queue", repair_queue)
        return resolved_entries, new_count, repair_queue_dirty

    @staticmethod
    def _scan_batch_disk_version_matches(scan_paths, identity, item_version) -> bool:
        path = scan_paths.get(identity)
        try:
            current_stat = path.lstat() if path is not None else None
        except OSError:
            current_stat = None
        current_version = _file_version(current_stat) if current_stat else {}
        if isinstance(item_version, dict):
            for field in ("ino", "dev"):
                if item_version.get(field) == 0:
                    current_version[field] = 0
        return not (
            current_stat is None
            or not stat.S_ISREG(current_stat.st_mode)
            or getattr(current_stat, "st_file_attributes", 0) & 0x400
            or not _same_file_version(current_version, item_version)
        )

    def _apply_scan_batch_entry(
        self, tx, item, found, *, scan_paths, next_asset_number, search_documents, repo
    ) -> tuple[int, int, bool, int]:
        identity = (item["root_id"], item["canonical_relpath"])
        if found is not None:
            asset_id, existing = found
            item_version = item.get("scan_version")
            version_changed = not _same_file_version(
                existing.get("scan_version"), item_version
            )
            if (
                version_changed
                and scan_paths is not None
                and not self._scan_batch_disk_version_matches(
                    scan_paths, identity, item_version
                )
            ):
                return 0, 0, False, next_asset_number
            changed = _merge_reindexed_fields(
                existing,
                item,
                update_only=False,
                was_lut=(existing.get("kind") == "lut"),
                version_changed=version_changed,
                item_version=item_version,
            )
            if changed:
                existing["updated_at"] = storage.now_iso()
                if asset_id:
                    tx.upsert_asset(asset_id, existing)
                    search_documents[asset_id] = existing
                    return 0, 1, True, next_asset_number
                return 0, 1, False, next_asset_number
            return 0, 0, False, next_asset_number
        asset_id = f"ast_{next_asset_number:04d}"
        record = repo._plain_asset(
            asset_id,
            item["name"],
            item.get("kind", "indexed"),
            **{k: v for k, v in item.items() if k not in {"name", "kind"}},
        )
        tx.upsert_asset(asset_id, record)
        search_documents[asset_id] = record
        return 1, 0, True, next_asset_number + 1

    def _apply_scan_batch_in_tx(
        self,
        tx,
        job,
        batch_items,
        *,
        scan_paths=None,
        data_root=None,
        seq_cache=None,
    ):
        """扫描期增量批与终态尾批共享的 SQLite 行级写入核心。"""
        from gw.asset_registry import repository as repo

        valid_items = self._validate_tx_roots_and_filter(tx, job, batch_items)
        if not valid_items:
            return {"indexed": 0, "updated": 0, "mutated": False}
        resolved_entries, new_count, repair_queue_dirty = (
            self._resolve_scan_batch_identities(tx, job, valid_items)
        )
        next_asset_number = (
            repo.allocate_asset_sequence_in_tx(tx, new_count, cache=seq_cache)
            if new_count > 0
            else 0
        )
        added = 0
        updated = 0
        mutated_db = repair_queue_dirty
        search_documents: dict[str, dict] = {}
        for item, found in resolved_entries:
            d_add, d_upd, d_mut, next_asset_number = self._apply_scan_batch_entry(
                tx,
                item,
                found,
                scan_paths=scan_paths,
                next_asset_number=next_asset_number,
                search_documents=search_documents,
                repo=repo,
            )
            added += d_add
            updated += d_upd
            mutated_db = mutated_db or d_mut
        if added > 0 or updated > 0:
            revision_raw = tx.get_section("revision", 1)
            try:
                revision = int(revision_raw)
            except (TypeError, ValueError):
                revision = 1
            tx.set_section("revision", revision + 1)
        if search_documents:
            search_engine = self._get_enrich_search_engine(data_root)
            try:
                repo._upsert_asset_search_documents(
                    search_documents.values(),
                    data_root=data_root,
                    engine=search_engine,
                )
            except BaseException:
                self._close_enrich_search_engine()
                raise
        return {"indexed": added, "updated": updated, "mutated": mutated_db}

    def _wait_inflight_batch_commits_locked(
        self,
        job_ids,
        *,
        timeout: float = 10.0,
    ) -> bool:
        """持 self.condition 有限等待在途增量批提交及其检查点落盘完成。"""
        inflight = getattr(self, "_inflight_batch_commits", None)
        if not inflight:
            return True
        targets = [str(jid) for jid in job_ids if jid]
        if not targets:
            return True
        deadline = time.monotonic() + max(0.0, float(timeout))
        while any(int(inflight.get(jid, 0)) > 0 for jid in targets):
            remaining = deadline - time.monotonic()
            if remaining <= 0:
                return False
            self.condition.wait(min(remaining, 0.2))
        return True

    def _record_incremental_batch_checkpoint(
        self,
        job_id: str,
        attempt: int,
        batch_res: dict[str, Any],
        *,
        batch_item_count: int = 0,
        scanned_count: int | None = None,
        roots_fingerprint: str | None = None,
    ) -> bool:
        """在 self.condition 内原子单调推进增量批检查点与 scanned 并落盘。"""
        if batch_res.get("_checkpoint_recorded"):
            return False
        store_obj = getattr(self, "store", None)
        if store_obj is None:
            return False
        retry_delays = (0.01, 0.02, 0.05)
        with self.condition:
            live_job = store_obj.read()["jobs"].get(job_id)
            if not live_job or live_job.get("attempt") != attempt:
                return False
            cp = dict(live_job.get("_scan_checkpoint") or {})
            if roots_fingerprint is not None:
                cp["roots_fingerprint"] = roots_fingerprint
            elif "roots_fingerprint" not in cp:
                cp["roots_fingerprint"] = str(live_job.get("_fingerprint") or "")
            cp["snapshot_committed"] = bool(cp.get("snapshot_committed"))
            cp["committed_batches"] = int(cp.get("committed_batches") or 0) + 1
            cp["committed_indexed"] = int(cp.get("committed_indexed") or 0) + int(
                batch_res.get("indexed") or 0
            )
            cp["committed_updated"] = int(cp.get("committed_updated") or 0) + int(
                batch_res.get("updated") or 0
            )
            prev_scanned = int(live_job.get("scanned") or 0)
            if scanned_count is not None:
                next_scanned = max(prev_scanned, int(scanned_count))
            else:
                next_scanned = max(prev_scanned, prev_scanned + max(0, int(batch_item_count)))
            live_job["_scan_checkpoint"] = cp
            live_job["scanned"] = next_scanned
            last_err: OSError | None = None
            for retry_idx in range(len(retry_delays) + 1):
                try:
                    self._save(live_job)
                    last_err = None
                    break
                except OSError as exc:
                    last_err = exc
                    if retry_idx < len(retry_delays):
                        time.sleep(retry_delays[retry_idx])
            if last_err is not None:
                _error(
                    503,
                    "INDEX_CHECKPOINT_SAVE_FAILED",
                    f"索引增量批检查点落盘失败：{last_err}",
                )
            batch_res["_checkpoint_recorded"] = True
            return True

    def _run_scan_tx_with_retry(self, state_obj, check_root, job, fn):
        from gw.asset_registry import store as registry_store

        execution_context = self._reverify_workspace_context(job)
        context_token = (
            workspace_context.set_execution_context(execution_context)
            if execution_context
            else None
        )
        new_seq = None
        try:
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
                        _error(
                            503,
                            "INDEX_REGISTRY_BUSY",
                            "资产注册表写连接暂时不可用，请重试",
                        )
                    self._check(job)
                    outcome, new_seq = fn(tx)
                    break
        except BaseException:
            with self._scan_seq_cache_lock:
                self._scan_seq_cache.clear()
            raise
        finally:
            if context_token is not None:
                workspace_context.reset_execution_context(context_token)
        if new_seq is not None:
            with self._scan_seq_cache_lock:
                pending = self._scan_seq_cache.pop("pending_next_seq", None)
                if pending is not None:
                    self._scan_seq_cache["next_seq"] = pending
                self._scan_seq_cache["expected_change_seq"] = new_seq
        return outcome

    def _commit_scan_batch_incremental(
        self,
        job,
        batch_items,
        *,
        scan_paths=None,
        data_root=None,
        scanned_count=None,
        roots_fingerprint=None,
    ):
        """扫描期行级增量批落盘（不写终态收据），返回前同步落盘检查点。"""
        from gw.asset_registry import repository as repo

        state_obj = repo.state()
        with self._scan_seq_cache_lock:
            seq_cache = self._scan_seq_cache
        check_root = data_root or getattr(self, "root", None) or repo._index_scan_runtime_data_root()
        job_id = str(job.get("job_id") or "") if isinstance(job, dict) else ""
        attempt = job.get("attempt") if isinstance(job, dict) else None
        inflight = getattr(self, "_inflight_batch_commits", None)
        inflight_registered = False
        if job_id and inflight is not None:
            with self.condition:
                inflight[job_id] = int(inflight.get(job_id, 0)) + 1
                inflight_registered = True
        try:
            def apply_in_tx(tx):
                res = self._apply_scan_batch_in_tx(
                    tx,
                    job,
                    batch_items,
                    scan_paths=scan_paths,
                    data_root=data_root,
                    seq_cache=seq_cache,
                )
                return res, (tx.bump_change_seq() if res["mutated"] else None)

            res = self._run_scan_tx_with_retry(state_obj, check_root, job, apply_in_tx)
            if res is not None and job_id and attempt is not None:
                self._record_incremental_batch_checkpoint(
                    job_id,
                    attempt,
                    res,
                    batch_item_count=len(batch_items),
                    scanned_count=scanned_count,
                    roots_fingerprint=roots_fingerprint,
                )
            return res
        finally:
            if inflight_registered:
                with self.condition:
                    remaining = int(inflight.get(job_id, 0)) - 1
                    if remaining > 0:
                        inflight[job_id] = remaining
                    else:
                        inflight.pop(job_id, None)
                    self.condition.notify_all()

    @staticmethod
    def _build_scan_final_result(
        job, files, valid_files, tail_res, revision, generation_stats, enrich_pending, scan_paths
    ):
        cp = job.get("_scan_checkpoint") if isinstance(job.get("_scan_checkpoint"), dict) else {}
        result = {
            "indexed": int(cp.get("committed_indexed") or 0) + int(tail_res["indexed"]),
            "updated": int(cp.get("committed_updated") or 0) + int(tail_res["updated"]),
            "scanned": len(valid_files),
            "revision": revision,
        }
        if generation_stats is not None:
            result["generation"] = dict(generation_stats)
        if enrich_pending:
            result["enrich_pending"] = True
        if job["_request"].get("hash_files"):
            result["hashed"] = sum(
                1 for x in valid_files if x.get("hash_mode") == HASH_MODE_FULL
            )
            result["hash_sampled_oversize"] = sum(
                1 for x in valid_files if x.get("hash_mode") == HASH_MODE_SAMPLED
            )
        if (
            job["_request"].get("kind") == "reindex"
            and not enrich_pending
            and "reuse" not in result
        ):
            result["reuse"] = {
                **_empty_reuse_stats(getattr(files, "fingerprint_unavailable", 0)),
                **_reuse_scope_ids(job),
            }
        if scan_paths is None and not enrich_pending:
            scene_summary = {}
            for item in valid_files:
                _record_scene_detection_failure(scene_summary, item.get("metadata"))
            if scene_summary:
                result["enrich"] = scene_summary
        return result

    def _commit_scan_final_tx(self, job, files, generation_stats, options):
        """SQLite 激活的 reindex 终态尾批 + 汇总收据行级提交。"""
        from gw.asset_registry import repository as repo

        receipt_id = f"{job['job_id']}:{job['attempt']}"
        enrich_pending = bool(options.get("enrich_pending"))
        scan_paths = getattr(files, "scan_paths", None)
        dirty_tail = getattr(files, "dirty_tail", None)
        tail_items = list(dirty_tail) if isinstance(dirty_tail, list) else list(files)
        data_root = getattr(self, "root", None) or repo._index_scan_runtime_data_root()
        state_obj = repo.state()
        with self._scan_seq_cache_lock:
            seq_cache = self._scan_seq_cache

        def finalize_in_tx(tx):
            receipts = tx.get_section("index_job_receipts", {})
            if not isinstance(receipts, dict):
                receipts = {}
            if receipt_id in receipts:
                return receipts[receipt_id], None
            valid_files = self._validate_tx_roots_and_filter(tx, job, files)
            tail_res = self._apply_scan_batch_in_tx(
                tx,
                job,
                tail_items,
                scan_paths=scan_paths,
                data_root=data_root,
                seq_cache=seq_cache,
            )
            revision_raw = tx.get_section("revision", 1)
            try:
                revision = int(revision_raw)
            except (TypeError, ValueError):
                revision = 1
            result = self._build_scan_final_result(
                job, files, valid_files, tail_res, revision, generation_stats, enrich_pending, scan_paths
            )
            receipts[receipt_id] = result
            tx.set_section("index_job_receipts", receipts)
            return result, tx.bump_change_seq()

        return self._run_scan_tx_with_retry(state_obj, data_root, job, finalize_in_tx)
