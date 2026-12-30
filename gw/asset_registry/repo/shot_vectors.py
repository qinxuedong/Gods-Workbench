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

"""视频镜头向量哈希复用与增量刷新。"""

from __future__ import annotations

import hashlib
import io
import sqlite3
import struct
from collections.abc import Iterable
from typing import Any

from gw.asset_registry.repo.shots_content import _asset_shot_rows
from gw.asset_registry.repo.store import (
    ASSET_SEARCH_INDEX_FILENAME,
    _visible,
)
from gw.asset_registry.repo.vector_settings import (
    EmbeddingModelChangedMidBatchError,
    _asset_local_video_path,
    _resolve_encoder_target,
    _shot_embedding_model_compatible,
    prepare_embedding_model,
    shot_vector_enabled,
    shot_vector_model_status,
)
from gw.core import storage


def _covered_shot_hashes(
    engine: Any,
    asset_id: str,
    *,
    model_id: str | None = None,
    model_version: str | None = None,
    dimensions: int | None = None,
) -> set[tuple[int, str]]:
    """返回指定资产在 SQLite 中已拥有匹配模型向量的 (shot_index, content_hash) 集合。"""
    db = getattr(engine, "_db", None)
    lock = getattr(engine, "_lock", None)
    if db is None or lock is None or not getattr(engine, "vector_enabled", False):
        return set()
    index_meta_fn = getattr(engine, "index_metadata", None)
    if callable(index_meta_fn):
        metadata = index_meta_fn()
        if not _shot_embedding_model_compatible(
            metadata,
            model_id=model_id,
            model_version=model_version,
            dimensions=dimensions,
        ):
            return set()
    try:
        with lock:
            rows = db.execute(
                """SELECT s.shot_index, s.content_hash
                   FROM mvp1_shots s
                   JOIN mvp1_shot_embedding_rows er
                     ON er.shot_row_id = s.row_id AND er.content_hash = s.content_hash
                   WHERE s.asset_id = ?
                   GROUP BY s.row_id, s.shot_index, s.content_hash
                   HAVING COUNT(er.embedding_id) > 0""",
                (asset_id,),
            ).fetchall()
    except sqlite3.Error:
        return set()
    return {(int(row[0]), str(row[1])) for row in rows}


def _fetch_reusable_shot_embeddings(
    db: Any,
    lock: Any,
    asset_id: str,
    hashes: list[str],
    dimensions: int,
) -> dict[str, list[dict[str, Any]]]:
    expected_bytes = dimensions * 4
    fmt = f"<{dimensions}f"
    reusable: dict[str, list[dict[str, Any]]] = {}
    for start in range(0, len(hashes), 400):
        chunk_hashes = hashes[start:start + 400]
        placeholders = ",".join("?" for _ in chunk_hashes)
        with lock:
            rows = db.execute(
                f"""SELECT s.asset_id, er.content_hash, er.sample_index,
                           er.sample_sec, v.embedding
                    FROM mvp1_shot_embedding_rows er
                    JOIN mvp1_shots s
                      ON s.row_id = er.shot_row_id
                     AND s.content_hash = er.content_hash
                    JOIN mvp1_shot_vectors v ON v.rowid = er.embedding_id
                    WHERE er.content_hash IN ({placeholders})
                      AND s.asset_id != ?
                    ORDER BY s.asset_id ASC, er.sample_index ASC""",  # noqa: S608 - 仅由参数化占位符拼接
                (*chunk_hashes, asset_id),
            ).fetchall()
        source_by_hash: dict[str, str] = {}
        for source_asset, content_hash, sample_index, sample_sec, blob in rows:
            content_hash = str(content_hash)
            source_asset = str(source_asset)
            if source_by_hash.setdefault(content_hash, source_asset) != source_asset:
                continue
            if not isinstance(blob, (bytes, bytearray, memoryview)) or len(blob) != expected_bytes:
                continue
            reusable.setdefault(content_hash, []).append(
                {
                    "sample_index": int(sample_index),
                    "sample_sec": float(sample_sec),
                    "embedding": list(struct.unpack(fmt, blob)),
                }
            )
    return reusable


def _reuse_shot_embeddings_by_content_hash(
    engine: Any,
    asset_id: str,
    pending_rows: list[dict[str, Any]],
    *,
    model_id: str | None = None,
    model_version: str | None = None,
    dimensions: int | None = None,
) -> tuple[list[dict[str, Any]], int, int]:
    """按镜头内容哈希复刻其他资产既有向量，零抽帧零编码。"""
    if not pending_rows:
        return pending_rows, 0, 0
    db = getattr(engine, "_db", None)
    lock = getattr(engine, "_lock", None)
    index_meta_fn = getattr(engine, "index_metadata", None)
    if db is None or lock is None or not getattr(engine, "vector_enabled", False) or not callable(index_meta_fn):
        return pending_rows, 0, 0
    try:
        metadata = index_meta_fn()
    except Exception:
        return pending_rows, 0, 0
    if metadata is None or getattr(metadata, "model_id", None) is None:
        return pending_rows, 0, 0
    if not _shot_embedding_model_compatible(
        metadata, model_id=model_id, model_version=model_version, dimensions=dimensions
    ):
        return pending_rows, 0, 0
    resolved_dims = int(getattr(metadata, "dimensions", 0) or 0) or int(getattr(engine, "dimensions", 0) or 0)
    if resolved_dims <= 0:
        return pending_rows, 0, 0
    hashes = list(dict.fromkeys(str(r.get("content_hash") or "") for r in pending_rows if str(r.get("content_hash") or "")))
    if not hashes:
        return pending_rows, 0, 0
    try:
        reusable = _fetch_reusable_shot_embeddings(db, lock, asset_id, hashes, resolved_dims)
    except Exception:
        return pending_rows, 0, 0
    if not reusable:
        return pending_rows, 0, 0
    remaining: list[dict[str, Any]] = []
    copied_shots = 0
    copied_frames = 0
    for row in pending_rows:
        samples = reusable.get(str(row.get("content_hash") or ""))
        if samples:
            try:
                copied = engine.replace_shot_embeddings(
                    asset_id=asset_id,
                    shot_index=int(row["shot_index"]),
                    content_hash=str(row["content_hash"]),
                    samples=samples,
                )
            except Exception:
                copied = False
            if copied:
                copied_shots += 1
                copied_frames += len(samples)
                continue
        remaining.append(row)
    return remaining, copied_shots, copied_frames


def _decode_shot_frames(
    source: Any,
    row: dict[str, Any],
    frame_decoder: Any,
    result: dict[str, int],
) -> list[tuple[int, float, Any]] | None:
    from PIL import Image

    duration = row["end_sec"] - row["start_sec"]
    fractions = (0.2, 0.5, 0.8) if duration > 3.0 else (0.5,)
    seen_pixels: set[str] = set()
    frames: list[tuple[int, float, Any]] = []
    try:
        for sample_index, fraction in enumerate(fractions):
            sample_sec = row["start_sec"] + duration * fraction
            try:
                encoded = frame_decoder(source, sample_sec)
                with Image.open(io.BytesIO(encoded)) as decoded:
                    frame = decoded.convert("RGB")
                pixel_hash = hashlib.sha256(
                    f"{frame.width}x{frame.height}:".encode("ascii") + frame.tobytes()
                ).hexdigest()
                if pixel_hash in seen_pixels:
                    continue
                seen_pixels.add(pixel_hash)
                frames.append((sample_index, sample_sec, frame))
            except Exception:
                result["failed"] += 1
                continue
    except Exception:
        result["failed"] += 1
        return None
    return frames


def _encode_and_flush_shot_batch(
    engine: Any,
    asset_id: str,
    encoder: Any,
    batch_encoder: Any,
    pending: list[dict[str, Any]],
    result: dict[str, int],
    ensure_model_metadata: Any,
) -> None:
    if not pending:
        return
    frames = [frame for entry in pending for _idx, _sec, frame in entry["frames"]]
    embeddings: list[Any] | None = None
    if frames and callable(batch_encoder):
        try:
            embeddings = list(batch_encoder(frames))
        except Exception:  # noqa: BLE001 - 批量失败降级逐帧，不丢整窗结果
            embeddings = None
        if embeddings is not None and len(embeddings) != len(frames):
            embeddings = None
    if frames and embeddings is None:
        embeddings = []
        for frame in frames:
            try:
                embeddings.append(encoder.encode_image(frame))
            except Exception:  # noqa: BLE001 - 单帧失败只记该帧
                embeddings.append(None)
    cursor = 0
    for entry in pending:
        row = entry["row"]
        entry_embeddings: list[tuple[int, float, Any]] = []
        for sample_index, sample_sec, _frame in entry["frames"]:
            emb = embeddings[cursor] if embeddings is not None and cursor < len(embeddings) else None
            cursor += 1
            entry_embeddings.append((sample_index, sample_sec, emb))
        try:
            samples = []
            for sample_index, sample_sec, emb in entry_embeddings:
                if emb is None:
                    result["failed"] += 1
                    continue
                ensure_model_metadata()
                samples.append({"sample_index": sample_index, "sample_sec": sample_sec, "embedding": emb})
            if samples and engine.replace_shot_embeddings(
                asset_id=asset_id,
                shot_index=row["shot_index"],
                content_hash=row["content_hash"],
                samples=samples,
            ):
                result["shots"] += 1
                result["frames"] += len(samples)
        except EmbeddingModelChangedMidBatchError:
            raise
        except Exception:  # noqa: BLE001 - 单镜头写失败只记一次
            result["failed"] += 1
    pending.clear()


def _make_shot_model_metadata_guard(
    engine: Any,
    encoder: Any,
    target_model_id: str,
    target_model_version: str | None,
    target_dimensions: int,
) -> Any:
    model_prepared = False

    def ensure_model_metadata() -> None:
        nonlocal model_prepared
        metadata_reader = getattr(engine, "index_metadata", None)
        current_meta = metadata_reader() if callable(metadata_reader) else None
        if model_prepared:
            if (
                current_meta is not None
                and target_model_version is not None
                and str(current_meta.model_version or "") != str(target_model_version)
            ):
                raise EmbeddingModelChangedMidBatchError("模型版本在批次中途发生变化")
            return
        switch_version = target_model_version or getattr(encoder, "model_version", None)
        prepare_embedding_model(
            engine,
            model_id=target_model_id,
            model_version=str(switch_version),
            dimensions=target_dimensions,
            quantization="float32",
        )
        model_prepared = True

    return ensure_model_metadata


def refresh_asset_shot_vectors(
    engine: Any,
    asset: dict[str, Any],
    *,
    embedder: Any = None,
    frame_decoder: Any = None,
    checkpoint: Any = None,
) -> dict[str, int]:
    """内存抽帧、像素去重并逐镜头原子写入向量；已存在匹配向量的镜头直接跳过，支持镜头级取消检查。"""
    if not _visible(asset):
        return {"shots": 0, "frames": 0, "failed": 0}
    if not getattr(engine, "vector_enabled", False):
        return {"shots": 0, "frames": 0, "failed": 1}
    metadata = asset.get("metadata")
    segments = metadata.get("video_segments") if isinstance(metadata, dict) else None
    if not isinstance(segments, list):
        return {"shots": 0, "frames": 0, "failed": 0}
    if (embedder is None and not shot_vector_model_status()["ready"]) or frame_decoder is None:
        return {"shots": 0, "frames": 0, "failed": len(segments)}

    from gw.asset_registry.embedder import (
        DEFAULT_MODEL_ID,
        LocalMultimodalEmbedder,
        resolve_image_batch_size,
    )

    asset_id = str(asset.get("asset_id") or asset.get("id") or "")
    rows, _skipped = _asset_shot_rows(asset)
    resolver = embedder or LocalMultimodalEmbedder(DEFAULT_MODEL_ID, data_root=storage.data_root())
    target_model_id, target_model_version, target_dimensions = _resolve_encoder_target(resolver)
    covered = _covered_shot_hashes(
        engine, asset_id, model_id=target_model_id, model_version=target_model_version, dimensions=target_dimensions
    )
    pending_rows = [row for row in rows if (row["shot_index"], row["content_hash"]) not in covered]
    if not pending_rows:
        return {"shots": 0, "frames": 0, "failed": 0}

    pending_rows, reused_shots, reused_frames = _reuse_shot_embeddings_by_content_hash(
        engine, asset_id, pending_rows, model_id=target_model_id, model_version=target_model_version, dimensions=target_dimensions
    )
    if not pending_rows:
        return {"shots": reused_shots, "frames": reused_frames, "failed": 0}

    source = _asset_local_video_path(asset)
    if source is None:
        return {"shots": reused_shots, "frames": reused_frames, "failed": len(pending_rows)}

    encoder = embedder or resolver
    result = {"shots": reused_shots, "frames": reused_frames, "failed": 0}
    batch_encoder = getattr(encoder, "encode_images", None)
    window_limit = resolve_image_batch_size(getattr(encoder, "batch_size", None))
    pending: list[dict[str, Any]] = []
    buffered_frames = 0
    ensure_model_metadata = _make_shot_model_metadata_guard(
        engine, encoder, target_model_id, target_model_version, target_dimensions
    )

    for row in pending_rows:
        if checkpoint is not None:
            checkpoint()
        frames = _decode_shot_frames(source, row, frame_decoder, result)
        if frames is None:
            continue
        pending.append({"row": row, "frames": frames})
        buffered_frames += len(frames)
        if buffered_frames >= window_limit:
            _encode_and_flush_shot_batch(engine, asset_id, encoder, batch_encoder, pending, result, ensure_model_metadata)
            buffered_frames = 0
    _encode_and_flush_shot_batch(engine, asset_id, encoder, batch_encoder, pending, result, ensure_model_metadata)
    if embedder is None:
        closer = getattr(encoder, "close", None)
        if callable(closer):
            closer()
    return result


def refresh_missing_shot_vectors(
    assets: Iterable[dict[str, Any]],
    *,
    frame_decoder: Any = None,
    checkpoint: Any = None,
) -> dict[str, int]:
    """锁外批量补齐缺失或已变更的镜头帧向量；全部命中已有内容哈希则零推理直接返回。"""
    summary = {"assets": 0, "shots": 0, "frames": 0, "failed": 0}
    if frame_decoder is None or not shot_vector_enabled():
        return summary
    if not shot_vector_model_status()["ready"]:
        return summary
    candidates: list[dict[str, Any]] = []
    for asset in assets:
        if not isinstance(asset, dict) or not _visible(asset):
            continue
        metadata = asset.get("metadata")
        segments = metadata.get("video_segments") if isinstance(metadata, dict) else None
        if isinstance(segments, list) and segments:
            candidates.append(asset)
    if not candidates:
        return summary

    from gw.asset_registry.embedder import DEFAULT_MODEL_ID, LocalMultimodalEmbedder
    from gw.core.sqlite_vec_engine import SQLiteVecEngine

    db_path = storage.data_root() / ASSET_SEARCH_INDEX_FILENAME
    if not db_path.is_file():
        return summary

    with SQLiteVecEngine(db_path) as engine:
        if not engine.vector_enabled:
            return summary
        encoder = LocalMultimodalEmbedder(
            DEFAULT_MODEL_ID, data_root=storage.data_root()
        )
        try:
            for asset in candidates:
                if checkpoint is not None:
                    checkpoint()
                res = refresh_asset_shot_vectors(
                    engine,
                    asset,
                    embedder=encoder,
                    frame_decoder=frame_decoder,
                    checkpoint=checkpoint,
                )
                summary["assets"] += 1
                summary["shots"] += int(res.get("shots") or 0)
                summary["frames"] += int(res.get("frames") or 0)
                summary["failed"] += int(res.get("failed") or 0)
        finally:
            closer = getattr(encoder, "close", None)
            if callable(closer):
                closer()
    return summary
