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

"""索引目录扫描遍历、文件哈希/轻量采样指纹提取与增量批触发。"""

from __future__ import annotations

import os
import stat
import time
from contextlib import suppress
from pathlib import Path
from typing import Any

from gw.asset_registry import generation_metadata
from gw.asset_registry.index_media_reuse import (
    _audio_index_data,
    _file_version,
    _image_index_data,
    _same_file_version,
    _video_index_data,
    audio_detail_fields,
    image_detail_fields,
    video_detail_fields,
)
from gw.asset_registry.index_state_store import (
    _HASH_LIMIT_BYTES,
    AUDIO_PROBE_SUFFIXES,
    CONTENT_FINGERPRINT_FIELD,
    HASH_MODE_FULL,
    HASH_MODE_SAMPLED,
    IMAGE_PROBE_SUFFIXES,
    MAX_ENTRIES,
    PROGRESS_BATCH_SIZE,
    PROGRESS_MIN_INTERVAL_SECONDS,
    VIDEO_SUFFIXES,
    _configured_scan_batch_size,
    _error,
    _ScanFiles,
)
from gw.core import storage
from gw.core.errors import CleanroomException

SCAN_THROTTLE_EVERY = 50
SCAN_THROTTLE_SECONDS = 0.005


class _IndexScanWalkMixin:
    """目录遍历、文件防篡改哈希与快速扫描编排。"""

    def _children(self, job_id, attempt, folder, root, *, hash_files=False, resolved_root=None):
        # 目录项枚举与元数据读取共享一次检查点，paused 后不继续读取新条目。
        self._checkpoint(job_id, attempt)
        with self.condition:
            resolved_folder = folder.resolve()
            if resolved_root is None:
                resolved_root = root.resolve()
            mapped_drive_path = storage._is_network_path(str(folder))
            inside_resolved_root = (
                resolved_folder == resolved_root
                or resolved_folder.is_relative_to(resolved_root)
            )
            if (
                (resolved_folder != folder.absolute() and not mapped_drive_path)
                or not inside_resolved_root
            ):
                _error(403, "INDEX_PATH_CHANGED", "扫描目录已改变")
            iterator = os.scandir(folder)
        try:
            while True:
                self._hot_checkpoint(job_id, attempt)
                with self.condition:
                    try:
                        child = next(iterator)
                    except StopIteration:
                        break
                    try:
                        info = (
                            Path(child.path).lstat()
                            if hash_files
                            else child.stat(follow_symlinks=False)
                        )
                        is_symlink = child.is_symlink()
                        stat_error = None
                    except OSError as exc:
                        info = None
                        is_symlink = False
                        stat_error = exc
                yield child, info, is_symlink, stat_error
        finally:
            iterator.close()

    def _validate_scan_scope_root(self, job_id, attempt, root, scan_root, scan_path):
        self._checkpoint(job_id, attempt)
        with self.condition:
            try:
                scan_root_resolved = scan_root.resolve(strict=True)
                root_resolved = root.resolve(strict=True) if scan_path is None else None
            except (OSError, RuntimeError, ValueError):
                scan_root_resolved = None
                root_resolved = None
            mapped_drive_path = storage._is_network_path(str(scan_root))
            if (
                not scan_root.is_dir()
                or scan_root_resolved is None
                or (
                    scan_path is not None
                    and scan_root_resolved != scan_root.absolute()
                )
                or (
                    scan_path is None
                    and (
                        root_resolved is None
                        or not (
                            scan_root_resolved == root_resolved
                            or scan_root_resolved.is_relative_to(root_resolved)
                        )
                        or (
                            scan_root_resolved != scan_root.absolute()
                            and not mapped_drive_path
                        )
                    )
                )
            ):
                _error(
                    503,
                    "INDEX_ROOT_UNAVAILABLE",
                    "索引来源目录不可用",
                    data_status="not_integrated",
                    unavailable=True,
                )
        return scan_root_resolved, root_resolved

    def _populate_scan_item_media(
        self,
        item: dict[str, Any],
        path: Path,
        *,
        fast_scan: bool,
        want_generation: bool,
        unchanged_in_baseline: bool,
        base_meta: dict[str, Any],
        generation_stats: dict[str, int],
        baseline_root_key,
        baseline_change_seq,
    ) -> bool:
        backfill_needed = False
        suffix = path.suffix.lower()
        if suffix == ".cube":
            if unchanged_in_baseline and "lut" in base_meta:
                item["kind"] = "lut"
                item["metadata"] = {"lut": base_meta["lut"]}
            else:
                from gw.asset_registry.lut_cube import LutCubeError, parse_lut_cube_file

                try:
                    item["kind"] = "lut"
                    item["metadata"] = {"lut": parse_lut_cube_file(path)}
                    if unchanged_in_baseline:
                        backfill_needed = True
                except LutCubeError as exc:
                    _error(422, exc.code, str(exc))
        if suffix in VIDEO_SUFFIXES and not fast_scan:
            video_metadata, duration = _video_index_data(path)
            item["metadata"] = video_metadata
            if duration is not None:
                item["duration"] = duration
            item.update(video_detail_fields(video_metadata))
        elif not fast_scan and suffix in IMAGE_PROBE_SUFFIXES:
            image_data = _image_index_data(path)
            item.setdefault("metadata", {}).update(image_data["metadata"])
            item.update(image_detail_fields(item["metadata"]))
        elif not fast_scan and suffix in AUDIO_PROBE_SUFFIXES:
            audio_data = _audio_index_data(path)
            item.setdefault("metadata", {}).update(audio_data["metadata"])
            if audio_data.get("duration") is not None:
                item["duration"] = audio_data["duration"]
            item.update(audio_detail_fields(item["metadata"]))
        if want_generation and generation_metadata.is_supported_image(path):
            generation, warnings = generation_metadata.extract_generation(path)
            generation_stats["scanned_images"] += 1
            generation_stats["warnings"] += warnings
            if generation is not None:
                item.setdefault("metadata", {})["generation"] = generation
                generation_stats["with_metadata"] += 1
                if generation.get("comfyui"):
                    generation_stats["comfyui_tagged"] += 1
                if generation.get("truncated"):
                    generation_stats["truncated"] += 1
                if unchanged_in_baseline and (
                    base_meta.get("generation") != generation
                    or (
                        baseline_root_key is not None
                        and self._root_snapshot_key() != baseline_root_key
                    )
                    or (
                        baseline_change_seq is not None
                        and self._current_change_seq() != baseline_change_seq
                    )
                ):
                    backfill_needed = True
        return backfill_needed

    def _populate_scan_item_hashes(
        self,
        job_id,
        attempt,
        item: dict[str, Any],
        path: Path,
        info,
        *,
        request: dict[str, Any],
        fast_scan: bool,
        want_generation: bool,
        unchanged_in_baseline: bool,
        base_record: dict[str, Any] | None,
    ) -> tuple[bool, int]:
        backfill_needed = False
        fp_unavailable_delta = 0
        if want_generation:
            reused_fp = (
                base_record.get(CONTENT_FINGERPRINT_FIELD)
                if unchanged_in_baseline and isinstance(base_record, dict)
                else None
            )
            if isinstance(reused_fp, str) and reused_fp:
                item[CONTENT_FINGERPRINT_FIELD] = reused_fp
            else:
                try:
                    computed_fp = self._content_fingerprint(job_id, attempt, path, info)
                    item[CONTENT_FINGERPRINT_FIELD] = computed_fp
                    if unchanged_in_baseline and computed_fp:
                        backfill_needed = True
                except OSError:
                    fp_unavailable_delta = 1
                except CleanroomException as exc:
                    if exc.code != "INDEX_FILE_CHANGED":
                        raise
                    fp_unavailable_delta = 1
        if request["hash_files"] and not fast_scan:
            if info.st_size > _HASH_LIMIT_BYTES:
                item["sha256"] = self._sampled_hash(job_id, attempt, path, info)
                item["hash_mode"] = HASH_MODE_SAMPLED
            else:
                item["sha256"] = self._hash(job_id, attempt, path, info)
                item["hash_mode"] = HASH_MODE_FULL
                from gw.asset_registry.dedup_confirm import build_full_sha256_cache

                item["full_sha256_cache"] = build_full_sha256_cache(
                    item["sha256"],
                    info,
                    source="index_full",
                )
        return backfill_needed, fp_unavailable_delta

    def _maybe_flush_scan_dirty_batch(self, ctx: dict[str, Any], scan_data_root) -> None:
        if len(ctx["dirty_batch"]) < ctx["scan_batch_size"]:
            return
        job_id = ctx["job_id"]
        attempt = ctx["attempt"]
        live_job = self._checkpoint(job_id, attempt)
        if int(live_job.get("error_count") or 0) != 0:
            return
        target_scanned = max(ctx["resume_scanned_floor"], len(ctx["files"]))
        batch_res = self._commit_scan_batch_incremental(
            live_job,
            ctx["dirty_batch"],
            scan_paths=ctx["scan_paths"],
            data_root=scan_data_root,
            scanned_count=target_scanned,
            roots_fingerprint=ctx["job_fingerprint"],
        )
        if batch_res is not None:
            flushed_count = len(ctx["dirty_batch"])
            for flushed_item in ctx["dirty_batch"]:
                flushed_id = (
                    flushed_item["root_id"],
                    flushed_item["canonical_relpath"],
                )
                ctx["committed_in_scan"].add(flushed_id)
                ctx["baseline"][flushed_id] = dict(flushed_item)
            ctx["dirty_batch"] = []
            if ctx["baseline_root_key"] is not None:
                ctx["baseline_root_key"] = self._root_snapshot_key()
            if ctx["baseline_change_seq"] is not None:
                ctx["baseline_change_seq"] = self._current_change_seq()
            if not batch_res.get("_checkpoint_recorded"):
                self._record_incremental_batch_checkpoint(
                    job_id,
                    attempt,
                    batch_res,
                    batch_item_count=flushed_count,
                    scanned_count=target_scanned,
                    roots_fingerprint=ctx["job_fingerprint"],
                )
            self._checkpoint(job_id, attempt)
        else:
            ctx["dirty_batch"] = []
            ctx["allow_incremental_batches"] = False

    def _record_scan_item_progress(
        self,
        ctx: dict[str, Any],
        item: dict[str, Any],
        path: Path,
        info,
        display_path: str,
        root_id: str,
        identity: tuple[str, str],
        unchanged_in_baseline: bool,
        backfill_needed: bool,
        scan_data_root,
    ) -> None:
        files = ctx["files"]
        files.append(item)
        if ctx["fast_scan"]:
            ctx["scan_paths"][identity] = path
        if ctx["allow_incremental_batches"] and (not unchanged_in_baseline or backfill_needed):
            ctx["dirty_batch"].append(item)
            self._maybe_flush_scan_dirty_batch(ctx, scan_data_root)
        suffix_lower = path.suffix.lower()
        want_video = suffix_lower in VIDEO_SUFFIXES
        media_meta_kind = (
            "image"
            if suffix_lower in IMAGE_PROBE_SUFFIXES
            else ("audio" if suffix_lower in AUDIO_PROBE_SUFFIXES else None)
        )
        want_media_meta = media_meta_kind is not None
        want_hash = bool(ctx["request"]["hash_files"])
        if ctx["fast_scan"] and (want_video or want_hash or want_media_meta):
            ctx["enrich_tasks"].append({
                "index": len(files) - 1, "path": str(path), "stat": info,
                "root_id": root_id, "storage_root_id": item["storage_root_id"],
                "canonical_relpath": item["canonical_relpath"], "display_path": display_path,
                "name": item["name"], "size_bytes": info.st_size,
                "modified_at": item["modified_at"], "want_video": want_video,
                "want_hash": want_hash, "want_media_meta": want_media_meta,
                "media_meta_kind": media_meta_kind,
            })
        now = time.monotonic()
        if (
            len(files) % PROGRESS_BATCH_SIZE == 0
            or now - ctx["progress_saved_at"] >= PROGRESS_MIN_INTERVAL_SECONDS
        ):
            with suppress(OSError):
                job = self._hot_checkpoint(ctx["job_id"], ctx["attempt"])
                with self.condition:
                    job["scanned"] = max(ctx["resume_scanned_floor"], len(files))
                    self._save_progress(job)
            ctx["progress_saved_at"] = now
        if SCAN_THROTTLE_SECONDS > 0 and len(files) % SCAN_THROTTLE_EVERY == 0:
            time.sleep(SCAN_THROTTLE_SECONDS)

    def _scan_scope(self, ctx: dict[str, Any], scope: dict[str, Any], roots, repo) -> None:
        root_id = scope["root_id"]
        root = roots[root_id]
        prefix = scope.get("prefix") or ""
        scan_path = scope.get("scan_path")
        scan_root = (
            Path(scan_path)
            if scan_path is not None
            else root.joinpath(*Path(prefix or ".").parts)
        )
        boundary = scan_root if scan_path is not None else root
        scan_root_resolved, root_resolved = self._validate_scan_scope_root(
            ctx["job_id"], ctx["attempt"], root, scan_root, scan_path
        )
        scan_data_root = getattr(self, "root", None) or repo._index_scan_runtime_data_root()
        purging_ids, purging_keys = repo._purging_root_ids_and_keys(data_root=scan_data_root)
        removed_ids = repo._removed_root_ids(data_root=scan_data_root) if scan_data_root is not None else set()
        if (
            root_id in purging_ids
            or root_id in removed_ids
            or str(scope.get("storage_root_id") or "") in (purging_ids | removed_ids)
            or repo._path_within_any_key(scan_root_resolved, purging_keys)
        ):
            return
        exclusion_roots = repo._index_scan_exclusions_for_scope(
            scan_root_resolved, ctx["configured_exclusion_roots"], ctx["custom_cache_base"]
        )
        if repo._index_scan_scope_is_excluded(scan_root_resolved, prefix, exclusion_roots):
            return
        pending = [scan_root]
        while pending:
            self._scan_folder_entries(
                ctx, scope, root_id, prefix, scan_path, boundary,
                scan_root_resolved, root_resolved, pending,
                exclusion_roots, purging_keys, scan_data_root, repo,
            )

    def _scan_folder_entries(
        self, ctx, scope, root_id, prefix, scan_path, boundary,
        scan_root_resolved, root_resolved, pending,
        exclusion_roots, purging_keys, scan_data_root, repo,
    ) -> None:
        folder = pending.pop()
        for child, info, is_symlink, stat_error in self._children(
            ctx["job_id"],
            ctx["attempt"],
            folder,
            boundary,
            hash_files=ctx["request"]["hash_files"],
            resolved_root=(scan_root_resolved if scan_path is not None else root_resolved),
        ):
            ctx["entries"] += 1
            if ctx["entries"] > MAX_ENTRIES:
                _error(413, "INDEX_SCAN_LIMIT", "扫描目录项数量超过上限")
            try:
                if stat_error is not None:
                    raise stat_error
                if info is None or is_symlink or getattr(info, "st_file_attributes", 0) & 0x400:
                    continue
                path = Path(child.path)
                if stat.S_ISDIR(info.st_mode):
                    if repo._index_scan_directory_is_excluded(
                        path, exclusion_roots
                    ) or repo._path_within_any_key(path, purging_keys):
                        continue
                    pending.append(path)
                    continue
                if repo._index_scan_file_name_is_excluded(path.name) or not stat.S_ISREG(info.st_mode):
                    continue
                if len(ctx["files"]) >= ctx["request"]["max_files"]:
                    _error(413, "INDEX_SCAN_LIMIT", "扫描文件数量超过上限")
                relative_path = path.relative_to(boundary).as_posix()
                display_path = (
                    "/".join(part for part in (prefix, relative_path) if part and part != ".")
                    if scan_path is not None
                    else relative_path
                )
                item, identity, unchanged_in_baseline, backfill_needed = self._build_scan_item(
                    ctx, scope, root_id, path, info, display_path
                )
            except OSError:
                job = self._checkpoint(ctx["job_id"], ctx["attempt"])
                with self.condition:
                    job["error_count"] += 1
                    self._save(job)
                    if job["error_count"] >= 100:
                        _error(503, "INDEX_FILE_ERRORS", "不可读取文件数量超过上限")
            else:
                self._record_scan_item_progress(
                    ctx, item, path, info, display_path, root_id,
                    identity, unchanged_in_baseline, backfill_needed, scan_data_root,
                )

    def _build_scan_item(self, ctx, scope, root_id, path, info, display_path):
        item = {
            "root_id": root_id,
            "storage_root_id": scope.get("storage_root_id") or root_id,
            "display_path": display_path,
            "canonical_relpath": storage.canonical_relpath(display_path),
            "name": path.name,
            "size_bytes": info.st_size,
            "modified_at": time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime(info.st_mtime)),
            "scan_version": _file_version(info),
        }
        identity = (root_id, item["canonical_relpath"])
        want_generation = ctx["want_generation"]
        base_record = ctx["baseline"].get(identity) if want_generation else None
        unchanged_in_baseline = base_record is not None and _same_file_version(
            base_record.get("scan_version"), item["scan_version"]
        )
        base_meta = (
            base_record.get("metadata")
            if isinstance(base_record, dict) and isinstance(base_record.get("metadata"), dict)
            else {}
        )
        backfill_media = self._populate_scan_item_media(
            item,
            path,
            fast_scan=ctx["fast_scan"],
            want_generation=want_generation,
            unchanged_in_baseline=unchanged_in_baseline,
            base_meta=base_meta,
            generation_stats=ctx["generation_stats"],
            baseline_root_key=ctx["baseline_root_key"],
            baseline_change_seq=ctx["baseline_change_seq"],
        )
        backfill_hash, fp_delta = self._populate_scan_item_hashes(
            ctx["job_id"],
            ctx["attempt"],
            item,
            path,
            info,
            request=ctx["request"],
            fast_scan=ctx["fast_scan"],
            want_generation=want_generation,
            unchanged_in_baseline=unchanged_in_baseline,
            base_record=base_record,
        )
        ctx["fingerprint_unavailable"] += fp_delta
        return item, identity, unchanged_in_baseline, backfill_media or backfill_hash

    def _init_scan_context(self, job_id, attempt, request, scopes, repo):
        from gw.asset_registry import store as registry_store

        fast_scan = bool(request.get("_fast_scan"))
        want_generation = request.get("kind") == "reindex"
        configured_exclusion_roots, custom_cache_base = (
            repo._index_scan_exclusion_configuration()
        )
        scan_data_root_init = getattr(self, "root", None) or repo._index_scan_runtime_data_root()
        scoped_root_ids_all = [str(s["root_id"]) for s in scopes if s.get("root_id")]
        baseline: dict[tuple[str, str], dict[str, Any]] = {}
        if want_generation:
            try:
                baseline = repo.read_scan_baseline(
                    scoped_root_ids_all, data_root=scan_data_root_init
                )
            except Exception:
                baseline = {}
        store_obj = getattr(self, "store", None)
        with self.condition:
            initial_job = store_obj.read()["jobs"].get(job_id) if store_obj is not None else None
            resume_scanned_floor = int((initial_job or {}).get("scanned") or 0)
            has_registration = bool((initial_job or {}).get("_resource_folder_registration"))
            job_fingerprint = str((initial_job or {}).get("_fingerprint") or "")
        sqlite_active = (
            store_obj is not None
            and scan_data_root_init is not None
            and registry_store.read_change_seq(
                Path(scan_data_root_init) / registry_store.REGISTRY_DB_FILENAME
            )
            is not None
        )
        return {
            "job_id": job_id,
            "attempt": attempt,
            "request": request,
            "files": [],
            "entries": 0,
            "fast_scan": fast_scan,
            "enrich_tasks": [],
            "scan_paths": {},
            "want_generation": want_generation,
            "fingerprint_unavailable": 0,
            "generation_stats": {
                "scanned_images": 0,
                "with_metadata": 0,
                "warnings": 0,
                "truncated": 0,
                "comfyui_tagged": 0,
            },
            "progress_saved_at": time.monotonic(),
            "configured_exclusion_roots": configured_exclusion_roots,
            "custom_cache_base": custom_cache_base,
            "baseline_root_key": (
                self._root_snapshot_key() if getattr(self, "root", None) is not None else None
            ),
            "baseline_change_seq": (
                self._current_change_seq() if getattr(self, "root", None) is not None else None
            ),
            "baseline": baseline,
            "resume_scanned_floor": resume_scanned_floor,
            "job_fingerprint": job_fingerprint,
            "allow_incremental_batches": (
                fast_scan and want_generation and not has_registration and sqlite_active
            ),
            "scan_batch_size": _configured_scan_batch_size(),
            "dirty_batch": [],
            "committed_in_scan": set(),
        }

    def _scan(self, job_id, attempt, roots, request):
        from gw.asset_registry import repository as repo

        scopes = request.get("scopes") or [
            {"root_id": root_id, "prefix": "", "storage_root_id": root_id}
            for root_id in request["roots"]
        ]
        ctx = self._init_scan_context(job_id, attempt, request, scopes, repo)
        for scope in scopes:
            self._scan_scope(ctx, scope, roots, repo)
        allow_inc = ctx["allow_incremental_batches"]
        scanned = _ScanFiles(ctx["files"])
        scanned.generation_stats = ctx["generation_stats"]
        scanned.enrich_tasks = ctx["enrich_tasks"]
        scanned.scan_paths = ctx["scan_paths"] if ctx["fast_scan"] else None
        scanned.fingerprint_unavailable = ctx["fingerprint_unavailable"]
        scanned.baseline = ctx["baseline"] if ctx["want_generation"] else None
        scanned.dirty_tail = ctx["dirty_batch"] if allow_inc else None
        scanned.committed_in_scan = ctx["committed_in_scan"] if allow_inc else None
        scanned.allow_final_tx = allow_inc
        return scanned
