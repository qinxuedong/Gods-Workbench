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

"""AI 批处理任务执行器（镜头/图片向量重建、ASR 语音转写、视频摘要与内容标签）。"""

from __future__ import annotations

import math
from pathlib import Path

from gw.asset_registry import generation_metadata
from gw.asset_registry.index_concurrency import _current_index_concurrency
from gw.asset_registry.index_media_reuse import _decode_shot_vector_frame
from gw.asset_registry.index_state_store import (
    CONTENT_FINGERPRINT_FIELD,
    CONTENT_LABEL_FAILED_CODE,
    CONTENT_LABEL_RATE_SLICE_SECONDS,
    HASH_MODE_FULL,
    VIDEO_SUFFIXES,
    _content_label_clock,
    _content_label_sleep,
    _Stopped,
)
from gw.core import storage
from gw.core.errors import CleanroomException


def _valid_auto_content_labels(asset, repo, video_descriptions) -> list[dict]:
    raw = asset.get("content_labels")
    if not isinstance(raw, list):
        return []
    labels = []
    seen = set()
    for entry in raw:
        if not isinstance(entry, dict):
            continue
        if entry.get("status") != repo.CONTENT_LABEL_STATUS_AUTO:
            continue
        label = entry.get("label")
        if not isinstance(label, str):
            continue
        clean = label.strip()
        if not clean or len(clean) > video_descriptions.MAX_TAG_LENGTH:
            continue
        confidence = entry.get("confidence")
        if (
            isinstance(confidence, bool)
            or not isinstance(confidence, (int, float))
            or not math.isfinite(float(confidence))
            or not 0.0 <= float(confidence) <= 1.0
        ):
            continue
        key = clean.casefold()
        if key in seen:
            continue
        seen.add(key)
        labels.append({"label": clean, "confidence": float(confidence)})
        if len(labels) >= video_descriptions.MAX_TAGS:
            break
    return labels


def _asset_projection_kind(asset) -> str:
    qualifier = str(asset.get("canonical_relpath") or asset.get("name") or "")
    suffix = Path(qualifier).suffix.lower()
    if suffix in VIDEO_SUFFIXES:
        return "video"
    if suffix in generation_metadata.IMAGE_SUFFIXES:
        return "image"
    return "unsupported"


def _index_content_labels(asset, labels, fingerprint_index, sha256_index) -> None:
    if not labels:
        return
    fingerprint = str(asset.get(CONTENT_FINGERPRINT_FIELD) or "").strip()
    if fingerprint:
        fingerprint_index.setdefault(fingerprint, labels)
    sha256 = str(asset.get("sha256") or "").strip()
    if sha256 and str(asset.get("hash_mode") or "") == HASH_MODE_FULL:
        sha256_index.setdefault(sha256, labels)


def _build_content_label_reuse_indexes(snapshot, repo, video_descriptions):
    fingerprint_index: dict[str, list[dict]] = {}
    sha256_index: dict[str, list[dict]] = {}
    for raw_id, record in (snapshot.get("assets") or {}).items():
        if not isinstance(record, dict):
            continue
        stable_id = str(record.get("asset_id") or raw_id)
        visible = repo.visible_asset_from_snapshot(snapshot, stable_id)
        if visible is None:
            continue
        labels = _valid_auto_content_labels(visible, repo, video_descriptions)
        if not labels and _asset_projection_kind(visible) == "video":
            projected = video_descriptions.project_video_asset_labels(visible)
            if not projected.get("error_code") and projected.get("labels"):
                labels = projected["labels"]
        _index_content_labels(visible, labels, fingerprint_index, sha256_index)
    return fingerprint_index, sha256_index


class _IndexAiTasksMixin:
    """AI 衍生批处理任务（视觉向量、ASR、视频摘要、内容标签）。"""

    def _save_embedding_progress(self, job_id, attempt, *, processed, total_assets, shots, frames, images, failed):
        self._checkpoint(job_id, attempt)
        with self.condition:
            job = self.store.read()["jobs"][job_id]
            job.update(
                phase="embedding",
                scanned=processed,
                progress={"phase": "embedding", "scanned": processed, "total": total_assets},
                result={"assets": processed, "shots": shots, "frames": frames, "images": images, "failed": failed},
            )
            job["version"] += 1
            self._save(job)
            self.condition.notify_all()

    @staticmethod
    def _collect_shot_vector_assets(snapshot, root_ids, repo):
        hidden_filter = repo.mounted_asset_hidden_filter()
        removed_root_ids = repo.removed_root_ids_for_search()
        video_assets = []
        image_assets = []
        for asset_id, asset in (snapshot.get("assets") or {}).items():
            if not isinstance(asset, dict) or str(asset.get("root_id") or "") not in root_ids:
                continue
            visible = repo.visible_asset_from_snapshot(
                snapshot, str(asset_id), hidden_filter=hidden_filter, removed_root_ids=removed_root_ids
            )
            if visible is None:
                continue
            metadata = visible.get("metadata")
            segments = metadata.get("video_segments") if isinstance(metadata, dict) else None
            if isinstance(segments, list) and segments:
                video_assets.append(visible)
            elif repo.is_vectorizable_image_asset(visible):
                image_assets.append(visible)
        return video_assets, image_assets

    def _run_shot_vector_rebuild(self, job_id, attempt, roots):
        """补跑指定允许根内可见视频镜头与静态图片的视觉向量，不扫描或重写资产注册表。"""
        from gw.asset_registry import repository as repo
        from gw.core.sqlite_vec_engine import SQLiteVecEngine

        requested_roots = {
            str(value)
            for value in (self._checkpoint(job_id, attempt).get("_request") or {}).get("roots") or []
        }
        allowed_roots = {str(root_id) for root_id in roots}
        root_ids = (requested_roots & allowed_roots) if requested_roots else allowed_roots
        snapshot = repo.readonly_registry_snapshot()
        tags_map = snapshot.get("tags") if isinstance(snapshot, dict) and isinstance(snapshot.get("tags"), dict) else None
        video_assets, image_assets = self._collect_shot_vector_assets(snapshot, root_ids, repo)
        total_assets = len(video_assets) + len(image_assets)
        db_path = storage.data_root() / repo.ASSET_SEARCH_INDEX_FILENAME
        processed = shots = frames = images = failed = 0
        with SQLiteVecEngine(db_path) as engine:
            encoder = None
            if total_assets:
                from gw.asset_registry.embedder import (
                    DEFAULT_MODEL_ID,
                    LocalMultimodalEmbedder,
                )

                encoder = LocalMultimodalEmbedder(
                    DEFAULT_MODEL_ID,
                    data_root=storage.data_root(),
                    batch_size=(_current_index_concurrency() or {}).get("embedding_batch_size"),
                )
            try:
                for asset in video_assets:
                    self._checkpoint(job_id, attempt)
                    asset_id = str(asset.get("asset_id") or asset.get("id") or "")
                    try:
                        rows, _skipped = repo._asset_shot_rows(asset)
                        engine.replace_asset_shots(asset_id, rows)
                        res = repo.refresh_asset_shot_vectors(
                            engine, asset, embedder=encoder,
                            frame_decoder=_decode_shot_vector_frame,
                            checkpoint=lambda: self._checkpoint(job_id, attempt),
                        )
                        shots += res["shots"]
                        frames += res["frames"]
                        failed += res["failed"]
                    except Exception:
                        failed += 1
                    processed += 1
                    self._save_embedding_progress(
                        job_id, attempt, processed=processed, total_assets=total_assets,
                        shots=shots, frames=frames, images=images, failed=failed,
                    )
                for start in range(0, len(image_assets), 32):
                    self._checkpoint(job_id, attempt)
                    chunk = image_assets[start : start + 32]
                    try:
                        img_res = repo.refresh_asset_image_vectors(
                            engine, chunk, embedder=encoder,
                            checkpoint=lambda: self._checkpoint(job_id, attempt),
                            tags_map=tags_map,
                        )
                        images += int(img_res.get("images") or 0)
                        failed += int(img_res.get("failed") or 0)
                    except Exception:
                        failed += len(chunk)
                    processed += len(chunk)
                    self._save_embedding_progress(
                        job_id, attempt, processed=processed, total_assets=total_assets,
                        shots=shots, frames=frames, images=images, failed=failed,
                    )
            finally:
                if encoder is not None and callable(getattr(encoder, "close", None)):
                    encoder.close()
        return {"assets": processed, "shots": shots, "frames": frames, "images": images, "failed": failed}

    @staticmethod
    def _collect_asr_video_assets(snapshot, request, repo):
        hidden_filter = repo.mounted_asset_hidden_filter()
        requested_roots = {str(item) for item in request.get("roots") or []}
        scopes = request.get("scopes") or []
        allowed_roots = {
            str(scope.get(key))
            for scope in scopes
            if isinstance(scope, dict)
            for key in ("root_id", "storage_root_id")
            if scope.get(key)
        }
        requested_assets = {str(item) for item in request.get("asset_ids") or []}
        assets = []
        for asset_id, raw_asset in (snapshot.get("assets") or {}).items():
            if not isinstance(raw_asset, dict):
                continue
            stable_id = str(raw_asset.get("asset_id") or asset_id)
            asset_roots = {
                str(raw_asset.get("root_id") or ""),
                str(raw_asset.get("storage_root_id") or ""),
            }
            if requested_assets and stable_id not in requested_assets:
                continue
            if not (asset_roots & (requested_roots | allowed_roots)):
                continue
            visible = repo.visible_asset_from_snapshot(
                snapshot, stable_id, hidden_filter=hidden_filter
            )
            if visible is None or repo._asset_category(visible) != "video":
                continue
            assets.append(visible)
        return assets

    @staticmethod
    def _transcribe_single_asr_asset(asset, *, engine, model, result, repo, asr_transcription, transcript_index):
        asset_id = str(asset.get("asset_id") or "")
        source = storage.resolve_request_path(
            str(asset.get("display_path") or ""),
            root_id=str(asset.get("root_id") or asset.get("storage_root_id") or "") or None,
        )
        recognized = asr_transcription.transcribe_video(source, engine=engine, model=model)
        if recognized is None:
            result["skipped_no_audio"] += 1
            recognized = []
        updated = None
        old_segments = []
        new_segments = []
        skipped_no_segments = False
        update_result = None
        for retry in range(2):
            registry = repo.state().read()
            latest = (registry.get("assets") or {}).get(asset_id) or {}
            metadata = latest.get("metadata") if isinstance(latest.get("metadata"), dict) else {}
            latest_segments = metadata.get("video_segments")
            if not isinstance(latest_segments, list) or not latest_segments:
                result["skipped_no_segments"] += 1
                skipped_no_segments = True
                transcript_index.replace_asset_transcripts(asset_id, [])
                break
            old_segments = latest_segments
            new_segments = asr_transcription.map_transcripts_to_video_segments(
                latest_segments, recognized
            )
            try:
                update_result = repo.update_asset(asset_id, {
                    "expected_version": int(registry.get("revision") or 0),
                    "video_segments": new_segments,
                })
                updated = update_result["asset"]
                break
            except CleanroomException as exc:
                if exc.code != "VERSION_CONFLICT" or retry:
                    raise
        if updated is None and not skipped_no_segments:
            raise RuntimeError("ASR_ASSET_UPDATE_FAILED")
        if updated is not None:
            try:
                result["indexed_segments"] += transcript_index.replace_asset_transcripts(
                    asset_id, new_segments
                )
            except Exception:
                repo.update_asset(asset_id, {
                    "expected_version": int(update_result["revision"]),
                    "video_segments": old_segments,
                })
                raise
            if recognized:
                result["transcribed"] += 1

    def _run_asr_transcription(self, job_id, attempt, request):
        """沿用资产任务队列，对授权范围中的可见视频生成台词和 FTS 文档。"""
        from gw.asset_registry import asr_transcription, transcript_index
        from gw.asset_registry import repository as repo

        engine = str(request.get("engine") or "funasr")
        model = str(request.get("model") or "paraformer-zh")
        if not asr_transcription.model_status(engine, model).get("ready"):
            raise RuntimeError("ASR_MODEL_UNAVAILABLE")
        snapshot = repo.readonly_registry_snapshot()
        assets = _IndexAiTasksMixin._collect_asr_video_assets(snapshot, request, repo)
        result = {
            "assets": len(assets), "transcribed": 0, "skipped_no_audio": 0,
            "skipped_no_segments": 0, "failed": 0, "indexed_segments": 0,
        }
        for asset in assets:
            self._checkpoint(job_id, attempt)
            asset_id = str(asset.get("asset_id") or "")
            try:
                _IndexAiTasksMixin._transcribe_single_asr_asset(
                    asset, engine=engine, model=model, result=result, repo=repo,
                    asr_transcription=asr_transcription, transcript_index=transcript_index,
                )
            except _Stopped:
                raise
            except Exception as exc:
                result["failed"] += 1
                self.store.mutate(lambda raw, aid=asset_id, error=type(exc).__name__: raw["jobs"][job_id].update(
                    error_count=raw["jobs"][job_id].get("error_count", 0) + 1,
                    last_asset_error=error,
                    last_asset_id=aid,
                ))
            self.store.mutate(lambda raw: raw["jobs"][job_id].update(scanned=raw["jobs"][job_id].get("scanned", 0) + 1, phase="transcribing"))
        return result

    def _run_video_descriptions(self, job_id, attempt, roots):
        """为显式范围内可见视频逐个镜头生成摘要；自动任务按最新开关执行。"""
        from gw.asset_registry import repository as repo
        from gw.asset_registry import video_descriptions

        job = self._checkpoint(job_id, attempt)
        request = job.get("_request") or {}
        root_ids = {str(value) for value in request.get("roots") or []}
        root_ids.intersection_update(str(value) for value in roots)
        selected_ids = {str(value) for value in request.get("asset_ids") or []}
        snapshot = repo.readonly_registry_snapshot()
        assets = []
        for asset_id, asset in (snapshot.get("assets") or {}).items():
            stable_id = str(asset.get("asset_id") or asset_id) if isinstance(asset, dict) else ""
            if selected_ids and stable_id not in selected_ids:
                continue
            if not isinstance(asset, dict) or str(asset.get("root_id") or "") not in root_ids:
                continue
            visible = repo.visible_asset_from_snapshot(snapshot, stable_id)
            if visible is None:
                continue
            name = str(visible.get("canonical_relpath") or visible.get("name") or "")
            if Path(name).suffix.lower() not in VIDEO_SUFFIXES:
                continue
            metadata = visible.get("metadata")
            segments = metadata.get("video_segments") if isinstance(metadata, dict) else None
            if isinstance(segments, list) and segments:
                assets.append(visible)
        result = {"assets": 0, "generated": 0, "failed": 0, "errors": []}
        for asset in assets:
            self._checkpoint(job_id, attempt)
            if request.get("trigger") == "auto" and not video_descriptions.get_settings()["auto_enabled"]:
                continue
            item_result = video_descriptions.process_asset(
                asset, provider_id=request["provider_id"], model=request["model"],
                prompt=request["prompt"], frame_decoder=_decode_shot_vector_frame,
                checkpoint=lambda: self._checkpoint(job_id, attempt),
                is_auto=request.get("trigger") == "auto",
            )
            result["assets"] += 1
            result["generated"] += int(item_result.get("generated") or 0)
            result["failed"] += int(item_result.get("failed") or 0)
            if len(result["errors"]) < 100:
                result["errors"].extend(item_result.get("errors") or [])
                result["errors"] = result["errors"][:100]
            self._checkpoint(job_id, attempt)
            with self.condition:
                current = self.store.read()["jobs"][job_id]
                current.update(
                    phase="generating_descriptions",
                    scanned=result["assets"],
                    error_count=result["failed"],
                    result={**result, "total": len(assets)},
                )
                current["version"] += 1
                self._save(current)
                self.condition.notify_all()
        result["total"] = len(assets)
        return result

    def _wait_content_label_rate_limit(
        self, job_id, attempt, last_call_at, interval_seconds
    ):
        """按 ≤0.2s 切片等待限速间隔，每片先 checkpoint 以即时响应暂停/取消。"""
        if last_call_at is None or interval_seconds <= 0:
            return
        while True:
            remaining = interval_seconds - (_content_label_clock() - last_call_at)
            if remaining <= 1e-9:
                return
            self._checkpoint(job_id, attempt)
            _content_label_sleep(min(CONTENT_LABEL_RATE_SLICE_SECONDS, remaining))

    @staticmethod
    def _content_label_result(total, cp):
        completed = list(cp.get("completed_ids") or [])
        failed_ids = cp.get("failed_ids") if isinstance(cp.get("failed_ids"), dict) else {}
        reused = cp.get("reused") if isinstance(cp.get("reused"), dict) else {}
        skipped = cp.get("skipped_ids") if isinstance(cp.get("skipped_ids"), dict) else {}
        generated = cp.get("generated_ids") if isinstance(cp.get("generated_ids"), list) else []
        errors = [
            {"asset_id": str(asset_id), "error_code": str(code)}
            for asset_id, code in list(failed_ids.items()) + list(skipped.items())
        ][:100]
        return {
            "assets": len(completed) + len(failed_ids), "generated": len(generated),
            "reused": len(reused), "skipped": len(skipped), "failed": len(failed_ids),
            "total": int(total), "errors": errors, "completed_ids": completed,
        }

    def _process_single_content_label(
        self, job_id, attempt, asset_id, asset, kind, *,
        provider_id, model, prompt, is_auto, min_interval_seconds,
        last_call_at, fingerprint_index, sha256_index, repo, video_descriptions,
    ):
        self._checkpoint(job_id, attempt)
        if is_auto and not video_descriptions.get_settings()["auto_enabled"]:
            return "skipped", "VLM_AUTO_DISABLED", None, None, last_call_at
        if kind == "unsupported":
            return "skipped", "CONTENT_LABEL_TYPE_UNSUPPORTED", None, None, last_call_at
        if kind == "video":
            projected = video_descriptions.project_video_asset_labels(asset)
            if projected.get("error_code") or not projected.get("labels"):
                return "skipped", projected.get("error_code") or "VIDEO_DESCRIPTIONS_UNAVAILABLE", None, None, last_call_at
            final_labels = projected["labels"]
            repo.merge_auto_content_labels(
                asset_id, expected_version=asset.get("version"),
                provider_id=provider_id, model=model, labels=final_labels,
            )
            return "reused", None, "video_descriptions", final_labels, last_call_at
        existing_auto = any(
            isinstance(entry, dict)
            and entry.get("status") == repo.CONTENT_LABEL_STATUS_AUTO
            and entry.get("model") == model
            for entry in (asset.get("content_labels") or [])
        )
        if existing_auto:
            return "reused", None, "existing", _valid_auto_content_labels(asset, repo, video_descriptions), last_call_at
        fingerprint = str(asset.get(CONTENT_FINGERPRINT_FIELD) or "").strip()
        sha256 = str(asset.get("sha256") or "").strip()
        reuse_labels, reuse_mode = None, None
        if fingerprint and fingerprint in fingerprint_index:
            reuse_labels, reuse_mode = fingerprint_index[fingerprint], "fingerprint"
        elif sha256 and str(asset.get("hash_mode") or "") == HASH_MODE_FULL and sha256 in sha256_index:
            reuse_labels, reuse_mode = sha256_index[sha256], "sha256"
        if reuse_labels:
            final_labels = list(reuse_labels)
            repo.merge_auto_content_labels(
                asset_id, expected_version=asset.get("version"),
                provider_id=provider_id, model=model, labels=final_labels,
            )
            return "reused", None, reuse_mode, final_labels, last_call_at
        self._wait_content_label_rate_limit(job_id, attempt, last_call_at, min_interval_seconds)
        last_call_at = _content_label_clock()
        item_result = video_descriptions.process_image_asset(
            asset, provider_id=provider_id, model=model, prompt=prompt,
            checkpoint=lambda: self._checkpoint(job_id, attempt), is_auto=is_auto,
        )
        item_error = item_result.get("error_code")
        item_labels = item_result.get("labels") or []
        if item_error == "VLM_AUTO_DISABLED":
            return "skipped", item_error, None, None, last_call_at
        if item_error:
            return "failed", item_error, None, None, last_call_at
        if not item_labels:
            return "skipped", "VLM_OUTPUT_EMPTY", None, None, last_call_at
        final_labels = list(item_labels)
        repo.merge_auto_content_labels(
            asset_id, expected_version=asset.get("version"),
            provider_id=provider_id, model=model, labels=final_labels,
        )
        return "generated", None, None, final_labels, last_call_at

    @staticmethod
    def _collect_content_label_candidates(snapshot, root_ids, selected_ids, repo):
        candidates = []
        for raw_id, asset in (snapshot.get("assets") or {}).items():
            if not isinstance(asset, dict):
                continue
            stable_id = str(asset.get("asset_id") or raw_id)
            if (selected_ids and stable_id not in selected_ids) or str(asset.get("root_id") or "") not in root_ids:
                continue
            visible = repo.visible_asset_from_snapshot(snapshot, stable_id)
            if visible is not None:
                candidates.append((stable_id, visible, _asset_projection_kind(visible)))
        candidates.sort(key=lambda item: item[0])
        return candidates

    def _run_content_labels(self, job_id, attempt, roots):
        """串行内容级标签批处理（图片受控 VLM 打标 + 视频投影 + 指纹复用）。"""
        from gw.asset_registry import repository as repo
        from gw.asset_registry import video_descriptions

        job = self._checkpoint(job_id, attempt)
        request = job.get("_request") or {}
        root_ids = {str(v) for v in request.get("roots") or []} & {str(v) for v in roots}
        selected_ids = {str(v) for v in request.get("asset_ids") or []}
        snapshot = repo.readonly_registry_snapshot()
        candidates = self._collect_content_label_candidates(snapshot, root_ids, selected_ids, repo)
        total = len(candidates)
        cp = dict(job.get("_content_label_checkpoint")) if isinstance(job.get("_content_label_checkpoint"), dict) else {}
        completed = [str(v) for v in (cp.get("completed_ids") or [])]
        completed_set = set(completed)
        failed_ids = dict(cp.get("failed_ids") or {}) if isinstance(cp.get("failed_ids"), dict) else {}
        reused = dict(cp.get("reused") or {}) if isinstance(cp.get("reused"), dict) else {}
        skipped_ids = dict(cp.get("skipped_ids") or {}) if isinstance(cp.get("skipped_ids"), dict) else {}
        generated_ids = [str(v) for v in (cp.get("generated_ids") or [])]
        try:
            cursor = max(0, int(cp.get("cursor") or 0))
        except (TypeError, ValueError):
            cursor = 0
        fingerprint_index, sha256_index = _build_content_label_reuse_indexes(snapshot, repo, video_descriptions)
        last_call_at = None
        for position in range(cursor, total):
            asset_id, asset, kind = candidates[position]
            if asset_id in completed_set:
                cp["cursor"] = position + 1
                continue
            status_kind, error_code, reuse_mode, final_labels = "skipped", None, None, None
            try:
                status_kind, error_code, reuse_mode, final_labels, last_call_at = self._process_single_content_label(
                    job_id, attempt, asset_id, asset, kind,
                    provider_id=str(request.get("provider_id") or ""), model=str(request.get("model") or ""),
                    prompt=str(request.get("prompt") or ""), is_auto=(str(request.get("trigger") or "manual") == "auto"),
                    min_interval_seconds=int(request.get("min_interval_ms") or 0) / 1000.0,
                    last_call_at=last_call_at, fingerprint_index=fingerprint_index,
                    sha256_index=sha256_index, repo=repo, video_descriptions=video_descriptions,
                )
            except _Stopped:
                raise
            except (video_descriptions.VideoDescriptionError, CleanroomException) as exc:
                status_kind, error_code = "failed", str(exc.code or CONTENT_LABEL_FAILED_CODE)
            except OSError:
                status_kind, error_code = "failed", "ASSET_SOURCE_UNAVAILABLE"
            except Exception:
                status_kind, error_code = "failed", CONTENT_LABEL_FAILED_CODE
            if status_kind == "failed":
                failed_ids[asset_id] = error_code or CONTENT_LABEL_FAILED_CODE
            else:
                failed_ids.pop(asset_id, None)
                if asset_id not in completed_set:
                    completed_set.add(asset_id)
                    completed.append(asset_id)
                if status_kind == "reused":
                    reused[asset_id] = reuse_mode or "existing"
                    _index_content_labels(asset, final_labels or [], fingerprint_index, sha256_index)
                elif status_kind == "generated":
                    if asset_id not in generated_ids:
                        generated_ids.append(asset_id)
                    _index_content_labels(asset, final_labels or [], fingerprint_index, sha256_index)
                else:
                    skipped_ids[asset_id] = error_code or "CONTENT_LABEL_SKIPPED"
            cp.update(completed_ids=completed, failed_ids=failed_ids, reused=reused, skipped_ids=skipped_ids, generated_ids=generated_ids, cursor=position + 1)
            progress = self._content_label_result(total, cp)
            self._checkpoint(job_id, attempt)
            with self.condition:
                current = self.store.read()["jobs"][job_id]
                current["_content_label_checkpoint"] = cp
                current.update(phase="tagging", scanned=progress["assets"], error_count=progress["failed"], result=progress)
                current["version"] += 1
                self._save(current)
                self.condition.notify_all()
        return self._content_label_result(total, cp)
