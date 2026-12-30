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

"""索引全量/更新提交、生成元数据与重索引字段合并核心。"""

from __future__ import annotations

import stat
from pathlib import Path

from gw.asset_registry import generation_metadata
from gw.asset_registry.index_media_reuse import (
    _CACHE_BREAKING_FIELDS,
    _decode_shot_vector_frame,
    _empty_reuse_stats,
    _file_version,
    _invalidate_stale_version_fields,
    _merge_generation_metadata,
    _record_scene_detection_failure,
    _reuse_scope_ids,
    _same_file_version,
    audio_detail_fields,
    image_detail_fields,
    video_detail_fields,
)
from gw.asset_registry.index_state_store import (
    CONTENT_FINGERPRINT_FIELD,
    HASH_MODE_FULL,
    HASH_MODE_SAMPLED,
    VIDEO_SUFFIXES,
    _error,
)
from gw.core import storage
from gw.core.errors import CleanroomException
from gw.workspaces import context as workspace_context


def _merge_media_detail_projection(
    existing: dict,
    current_metadata: dict,
    scanned_metadata: dict,
    *,
    meta_key: str,
    detail_fn,
) -> bool:
    changed = False
    scanned_part = scanned_metadata.get(meta_key)
    current_part = current_metadata.get(meta_key)
    if isinstance(scanned_part, dict) and (
        scanned_part.get("status") == "complete" or not current_part
    ):
        if current_metadata.get(meta_key) != scanned_part:
            current_metadata[meta_key] = scanned_part
            changed = True
        for detail_field, detail_value in detail_fn(scanned_metadata).items():
            if existing.get(detail_field) != detail_value:
                existing[detail_field] = detail_value
                changed = True
    return changed


def _merge_reindexed_metadata(existing: dict, item: dict, *, was_lut: bool) -> bool:
    changed = False
    if "metadata" not in item:
        if was_lut:
            current_metadata = existing.get("metadata")
            if isinstance(current_metadata, dict) and "lut" in current_metadata:
                current_metadata.pop("lut")
                changed = True
        return changed
    current_metadata = existing.get("metadata")
    if not isinstance(current_metadata, dict):
        current_metadata = existing["metadata"] = {}
    scanned_metadata = item["metadata"]
    scanned_video = scanned_metadata.get("video_metadata", {})
    current_video = current_metadata.get("video_metadata", {})
    if (
        scanned_video.get("scene_detection_status") == "complete"
        or not current_video
    ):
        for field in ("video_segments", "video_metadata"):
            if current_metadata.get(field) != scanned_metadata.get(field):
                current_metadata[field] = scanned_metadata.get(field)
                changed = True
        for detail_field, detail_value in video_detail_fields(scanned_metadata).items():
            if existing.get(detail_field) != detail_value:
                existing[detail_field] = detail_value
                changed = True
    if "image_metadata" in scanned_metadata and _merge_media_detail_projection(
        existing,
        current_metadata,
        scanned_metadata,
        meta_key="image_metadata",
        detail_fn=image_detail_fields,
    ):
        changed = True
    if "audio_metadata" in scanned_metadata and _merge_media_detail_projection(
        existing,
        current_metadata,
        scanned_metadata,
        meta_key="audio_metadata",
        detail_fn=audio_detail_fields,
    ):
        changed = True
    if "lut" in scanned_metadata:
        if current_metadata.get("lut") != scanned_metadata["lut"]:
            current_metadata["lut"] = scanned_metadata["lut"]
            changed = True
    elif was_lut and "lut" in current_metadata:
        current_metadata.pop("lut")
        changed = True
    if "generation" in scanned_metadata:
        merged_generation = _merge_generation_metadata(
            current_metadata.get("generation"),
            scanned_metadata["generation"],
        )
        if current_metadata.get("generation") != merged_generation:
            current_metadata["generation"] = merged_generation
            changed = True
    return changed


def _merge_reindexed_fields(
    existing: dict,
    item: dict,
    *,
    update_only: bool,
    was_lut: bool,
    version_changed: bool,
    item_version: object,
) -> bool:
    """把单条扫描/富化结果合并进既有资产，不处理 updated_at 与索引副作用。"""
    changed = False
    cache_invalidated = False
    if version_changed and item_version is not None:
        _invalidate_stale_version_fields(existing, item_version)
        changed = True
    scan_fields = (
        ("sha256", "hash_mode")
        if update_only
        else (
            "storage_root_id", "canonical_relpath", "name", "size_bytes",
            "sha256", "hash_mode", "modified_at", "kind", CONTENT_FINGERPRINT_FIELD,
        )
    )
    for field in scan_fields:
        if field in item and existing.get(field) != item[field]:
            existing[field] = item.get(field)
            changed = True
            if field in _CACHE_BREAKING_FIELDS:
                cache_invalidated = True
    if cache_invalidated and "full_sha256_cache" in existing:
        existing.pop("full_sha256_cache", None)
    if "full_sha256_cache" in item and item.get("hash_mode") == HASH_MODE_FULL:
        prev_cache = existing.get("full_sha256_cache")
        next_cache = item["full_sha256_cache"]
        same_version = (
            isinstance(prev_cache, dict)
            and isinstance(next_cache, dict)
            and all(
                prev_cache.get(k) == next_cache.get(k)
                for k in ("sha256", "size_bytes", "mtime_ns", "ino", "dev", "verified")
            )
        )
        if not same_version:
            existing["full_sha256_cache"] = next_cache
            changed = True
    elif (
        item.get("hash_mode") == HASH_MODE_SAMPLED
        and "full_sha256_cache" in existing
        and cache_invalidated
    ):
        existing.pop("full_sha256_cache", None)
    if was_lut and "kind" not in item:
        existing["kind"] = "indexed"
        changed = True
    if _merge_reindexed_metadata(existing, item, was_lut=was_lut):
        changed = True
    if "duration" in item and existing.get("duration") != item["duration"]:
        existing["duration"] = item["duration"]
        changed = True
    return changed


class _IndexCommitItemsMixin:
    """全量快照与更新提交编排。"""

    def _try_incremental_enrich_commit(self, job, files, repo):
        execution_context = self._reverify_workspace_context(job)
        context_token = (
            workspace_context.set_execution_context(execution_context)
            if execution_context
            else None
        )
        try:
            state_obj = repo.state()
            data_root = storage.data_root()
            vector_active = repo.shot_vector_enabled()
            expected_model_id = None
            if vector_active:
                from gw.asset_registry.embedder import DEFAULT_MODEL_ID

                expected_model_id = DEFAULT_MODEL_ID
            indexed_docs, indexed_shot_pairs, indexed_vector_pairs = (
                repo.search_index_presence(expected_model_id=expected_model_id, data_root=data_root)
            )
            incremental = self._commit_enrich_batch_incremental(
                job, files, indexed_docs, indexed_shot_pairs, indexed_vector_pairs,
                state_obj=state_obj, vector_active=vector_active, data_root=data_root,
            )
        finally:
            if context_token is not None:
                workspace_context.reset_execution_context(context_token)
        if incremental is not None:
            batch_result, batch_vector_candidates = incremental
            if vector_active and batch_vector_candidates:
                candidate_list = list(batch_vector_candidates.values())
                repo.refresh_missing_shot_vectors(
                    candidate_list, frame_decoder=_decode_shot_vector_frame, checkpoint=lambda: self._check(job),
                )
                repo.refresh_missing_image_vectors(candidate_list, checkpoint=lambda: self._check(job))
            return batch_result, (vector_active, indexed_docs, indexed_shot_pairs, indexed_vector_pairs)
        return None, (vector_active, indexed_docs, indexed_shot_pairs, indexed_vector_pairs)

    def _commit_filter_valid_files(self, raw, job, files, repo):
        commit_data_root = getattr(self, "root", None) or repo._index_scan_runtime_data_root()
        purging_ids, _ = repo._purging_root_ids_and_keys(raw, data_root=commit_data_root)
        removed_ids = (
            repo._removed_root_ids(data_root=commit_data_root)
            if commit_data_root is not None
            else set()
        )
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
            scoped_root_ids and any(rid not in live_root_ids for rid in scoped_root_ids)
        ):
            _error(403, "INDEX_ROOTS_CHANGED", "允许根或来源配置已移除或正在清除")
        return [
            item
            for item in files
            if str(item.get("root_id") or "") not in blocked_ids
            and str(item.get("storage_root_id") or "") not in blocked_ids
            and (not scoped_root_ids or str(item.get("root_id") or "") in live_root_ids)
        ]

    @staticmethod
    def _commit_resolve_known_assets(raw, job, valid_files):
        by_relpath = {}
        for item in valid_files:
            by_relpath.setdefault(item["canonical_relpath"], []).append(item)
        repair_queue = raw.setdefault("identity_repair_queue", [])
        if not isinstance(repair_queue, list):
            repair_queue = raw["identity_repair_queue"] = []
        known = {}
        for asset in raw["assets"].values():
            display_path = asset.get("display_path")
            asset_root_id = asset.get("root_id")
            canonical_relpath = asset.get("canonical_relpath")
            if display_path and not canonical_relpath:
                try:
                    canonical_relpath = storage.canonical_relpath(str(display_path))
                except CleanroomException:
                    canonical_relpath = None
            if not asset_root_id:
                matches = by_relpath.get(canonical_relpath or "", [])
                if (
                    job["_request"].get("legacy_identity_scan_complete")
                    and len(matches) == 1
                ):
                    asset_root_id = matches[0]["root_id"]
                    asset["root_id"] = asset_root_id
                    asset["storage_root_id"] = matches[0]["storage_root_id"]
                else:
                    asset["identity_status"] = "ambiguous"
                    asset_id = str(asset.get("asset_id") or asset.get("id") or "")
                    if asset_id and asset_id not in repair_queue:
                        repair_queue.append(asset_id)
                    continue
            if canonical_relpath:
                asset["canonical_relpath"] = canonical_relpath
                known[(asset_root_id, canonical_relpath)] = asset
        return known

    @staticmethod
    def _disk_version_matches_item(scan_paths, identity, item_version) -> bool:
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

    def _commit_update_existing_item(
        self, existing, item, identity, state, search_documents, repo
    ) -> int:
        update_only = state["update_only"]
        item_version = item.get("scan_version")
        version_changed = not _same_file_version(existing.get("scan_version"), item_version)
        if update_only and version_changed:
            return 0
        if (
            not update_only
            and version_changed
            and state["scan_paths"] is not None
            and not self._disk_version_matches_item(state["scan_paths"], identity, item_version)
        ):
            return 0
        changed = _merge_reindexed_fields(
            existing, item, update_only=update_only, was_lut=(existing.get("kind") == "lut"),
            version_changed=version_changed, item_version=item_version,
        )
        if changed:
            existing["updated_at"] = storage.now_iso()
        asset_id = str(existing.get("asset_id") or existing.get("id") or "")
        if asset_id:
            expected_pairs = state["expected_shot_pairs"](existing)
            missing_sql = asset_id not in state["indexed_docs"] or (
                bool(expected_pairs) and state["indexed_shot_pairs"].get(asset_id, set()) != expected_pairs
            )
            if changed or missing_sql:
                search_documents[asset_id] = existing
            if expected_pairs and (
                changed or not (expected_pairs <= state["indexed_vector_pairs"].get(asset_id, set()))
            ) or repo.is_vectorizable_image_asset(existing):
                state["vector_candidates"][asset_id] = dict(existing)
        return 1 if changed else 0

    def _commit_apply_reindex(
        self, raw, job, files, valid_files, known, generation_stats, state, repo
    ):
        added = 0
        updated = 0
        search_documents = {}
        update_only = state["update_only"]
        next_asset_number = repo._asset_sequence_start(raw)
        for item in valid_files:
            identity = (item["root_id"], item["canonical_relpath"])
            existing = known.get(identity)
            if existing is not None:
                updated += self._commit_update_existing_item(
                    existing, item, identity, state, search_documents, repo
                )
                continue
            if update_only:
                continue
            asset_id = f"ast_{next_asset_number:04d}"
            next_asset_number += 1
            record = repo._plain_asset(
                asset_id, item["name"], item.get("kind", "indexed"),
                **{k: v for k, v in item.items() if k not in {"name", "kind"}},
            )
            raw["assets"][asset_id] = record
            known[identity] = record
            search_documents[asset_id] = record
            record_meta = record.get("metadata")
            record_segments = record_meta.get("video_segments") if isinstance(record_meta, dict) else None
            if isinstance(record_segments, list) and record_segments or repo.is_vectorizable_image_asset(record):
                state["vector_candidates"][asset_id] = dict(record)
            added += 1
        if added or updated:
            repo._bump(raw)
            if update_only and added == 0:
                raw["enrich_only_revisions"] = int(raw.get("enrich_only_revisions", 0) or 0) + 1
        if search_documents:
            repo._upsert_asset_search_documents(search_documents.values())
        return self._build_reindex_commit_result(
            raw, job, files, valid_files, added, updated, generation_stats, state["enrich_pending"]
        )

    @staticmethod
    def _build_reindex_commit_result(
        raw, job, files, valid_files, added, updated, generation_stats, enrich_pending
    ):
        result = {
            "indexed": added,
            "updated": updated,
            "scanned": len(valid_files),
            "revision": raw["revision"],
        }
        if generation_stats is not None:
            result["generation"] = dict(generation_stats)
        if enrich_pending:
            result["enrich_pending"] = True
        if job["_request"].get("hash_files"):
            result["hashed"] = sum(1 for x in valid_files if x.get("hash_mode") == HASH_MODE_FULL)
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
        return result

    def _commit_items_in_tx(
        self, raw, job, files, generation_stats, state, repo
    ):
        self._check(job)
        state["vector_candidates"].clear()
        valid_files = self._commit_filter_valid_files(raw, job, files, repo)
        receipts = raw.setdefault("index_job_receipts", {})
        receipt_id = state["receipt_id"]
        receipt_mode = state["receipt_mode"]
        if receipt_id in receipts and receipt_mode == "write":
            if state["vector_active"] and job["_request"]["kind"] == "reindex":
                self._collect_reentry_vector_candidates(
                    raw, valid_files, state["indexed_vector_pairs"],
                    state["vector_candidates"], state["expected_shot_pairs"], repo,
                )
            return receipts[receipt_id]
        known = self._commit_resolve_known_assets(raw, job, valid_files)
        disk = {(x["root_id"], x["canonical_relpath"]) for x in valid_files}
        if job["_request"]["kind"] == "reindex":
            result = self._commit_apply_reindex(
                raw, job, files, valid_files, known, generation_stats, state, repo
            )
        else:
            scoped = {x for x in known if x[0] in job["_request"]["roots"]}
            result = {
                "on_disk": len(disk),
                "registered": len(scoped),
                "missing_from_registry": len(disk - scoped),
                "missing_from_disk": len(scoped - disk),
                "revision": raw["revision"],
            }
        if receipt_mode == "skip":
            return result
        if state["scan_paths"] is None and not state["enrich_pending"]:
            scene_summary = {}
            for item in valid_files:
                _record_scene_detection_failure(scene_summary, item.get("metadata"))
            if scene_summary:
                result["enrich"] = scene_summary
        receipts[receipt_id] = result
        if receipt_mode == "write":
            repo.write_resource_folder_registration_receipt(raw, job)
        return result

    def _commit_items(self, job, files, generation_stats, options):
        """提交实现；options 仅由后台编排传入。"""
        from gw.asset_registry import repository as repo

        self._check(job)
        enrich_pending = bool(options.get("enrich_pending"))
        receipt_mode = options.get("receipt_mode", "write")
        update_only = bool(options.get("update_only"))
        vector_candidates = {}
        indexed_docs: set[str] = set()
        indexed_shot_pairs: dict[str, set[tuple[int, str]]] = {}
        indexed_vector_pairs: dict[str, set[tuple[int, str]]] = {}
        vector_active = False
        presence_precomputed = False
        if (
            update_only
            and receipt_mode == "skip"
            and job["_request"]["kind"] == "reindex"
            and generation_stats is None
        ):
            batch_result, presence = self._try_incremental_enrich_commit(job, files, repo)
            vector_active, indexed_docs, indexed_shot_pairs, indexed_vector_pairs = presence
            presence_precomputed = True
            if batch_result is not None:
                return batch_result
        if job["_request"]["kind"] == "reindex" and not presence_precomputed:
            vector_active = repo.shot_vector_enabled()
            expected_model_id = None
            if vector_active:
                from gw.asset_registry.embedder import DEFAULT_MODEL_ID

                expected_model_id = DEFAULT_MODEL_ID
            indexed_docs, indexed_shot_pairs, indexed_vector_pairs = (
                repo.search_index_presence(expected_model_id=expected_model_id)
            )

        def _expected_shot_pairs(asset: dict) -> set[tuple[int, str]]:
            rows, _skipped = repo._asset_shot_rows(asset)
            return {(int(r["shot_index"]), str(r["content_hash"])) for r in rows}

        state = {
            "receipt_id": f"{job['job_id']}:{job['attempt']}",
            "receipt_mode": receipt_mode,
            "update_only": update_only,
            "enrich_pending": enrich_pending,
            "scan_paths": getattr(files, "scan_paths", None),
            "vector_active": vector_active,
            "vector_candidates": vector_candidates,
            "indexed_docs": indexed_docs,
            "indexed_shot_pairs": indexed_shot_pairs,
            "indexed_vector_pairs": indexed_vector_pairs,
            "expected_shot_pairs": _expected_shot_pairs,
        }
        execution_context = self._reverify_workspace_context(job)
        context_token = (
            workspace_context.set_execution_context(execution_context)
            if execution_context
            else None
        )
        try:
            commit_result = repo.state().mutate(
                lambda raw: self._commit_items_in_tx(
                    raw, job, files, generation_stats, state, repo
                )
            )
        finally:
            if context_token is not None:
                workspace_context.reset_execution_context(context_token)
        if vector_candidates:
            candidate_list = list(vector_candidates.values())
            repo.refresh_missing_shot_vectors(
                candidate_list,
                frame_decoder=_decode_shot_vector_frame,
                checkpoint=lambda: self._check(job),
            )
            repo.refresh_missing_image_vectors(
                candidate_list,
                checkpoint=lambda: self._check(job),
            )
        return commit_result

    @staticmethod
    def _collect_reentry_vector_candidates(
        raw, valid_files, indexed_vector_pairs, vector_candidates, expected_shot_pairs_fn, repo
    ):
        valid_identities = {(x["root_id"], x["canonical_relpath"]) for x in valid_files}
        for asset in raw["assets"].values():
            if not isinstance(asset, dict):
                continue
            asset_id = str(asset.get("asset_id") or asset.get("id") or "")
            if not asset_id:
                continue
            if (asset.get("root_id"), asset.get("canonical_relpath")) not in valid_identities:
                continue
            expected_pairs = expected_shot_pairs_fn(asset)
            if expected_pairs and not (
                expected_pairs <= indexed_vector_pairs.get(asset_id, set())
            ) or repo.is_vectorizable_image_asset(asset):
                vector_candidates[asset_id] = dict(asset)


def _asset_projection_kind(asset) -> str:
    qualifier = str(asset.get("canonical_relpath") or asset.get("name") or "")
    suffix = Path(qualifier).suffix.lower()
    if suffix in VIDEO_SUFFIXES:
        return "video"
    if suffix in generation_metadata.IMAGE_SUFFIXES:
        return "image"
    return "unsupported"
