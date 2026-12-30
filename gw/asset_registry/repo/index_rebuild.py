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

"""检索索引全量重建、历史向量复用与状态查询。"""

from __future__ import annotations

import contextlib
import os
import struct
from pathlib import Path
from typing import Any

from gw.asset_registry.repo.image_vectors import refresh_asset_image_vectors
from gw.asset_registry.repo.shot_vectors import refresh_asset_shot_vectors
from gw.asset_registry.repo.shots_content import (
    _asset_search_document,
    _asset_shot_rows,
)
from gw.asset_registry.repo.store import (
    _LOGGER,
    ASSET_SEARCH_INDEX_FILENAME,
    DATA_STATUS_OK,
    _visible,
    state,
)
from gw.asset_registry.repo.vector_settings import (
    _resolve_encoder_target,
    _shot_embedding_model_compatible,
    shot_vector_enabled,
    shot_vector_model_status,
)
from gw.core import storage


def _load_reusable_shot_embeddings(
    db_path: Path,
    *,
    expected_model_id: str | None = None,
    expected_model_version: str | None = None,
    expected_dimensions: int | None = None,
) -> tuple[Any, dict[tuple[str, int, str], list[dict[str, Any]]]]:
    """从现有 SQLite 索引只读提取与当前模型兼容的镜头帧向量（rebuild 前安全复刻）。"""
    if not db_path.is_file():
        return None, {}
    from gw.core.sqlite_vec_engine import SQLiteVecEngine

    try:
        with SQLiteVecEngine(db_path) as old_engine:
            if not old_engine.vector_enabled:
                return None, {}
            old_meta = old_engine.index_metadata()
            if old_meta is None or not _shot_embedding_model_compatible(
                old_meta,
                model_id=expected_model_id,
                model_version=expected_model_version,
                dimensions=expected_dimensions,
            ):
                return None, {}
            dims = int(old_engine.dimensions)
            with old_engine._lock:
                rows = old_engine._db.execute(
                    """SELECT s.asset_id, s.shot_index, er.content_hash,
                              er.sample_index, er.sample_sec, v.embedding
                       FROM mvp1_shot_embedding_rows er
                       JOIN mvp1_shots s
                         ON s.row_id = er.shot_row_id AND s.content_hash = er.content_hash
                       JOIN mvp1_shot_vectors v ON v.rowid = er.embedding_id
                       ORDER BY s.asset_id, s.shot_index, er.sample_index"""
                ).fetchall()
    except Exception:
        return None, {}

    grouped: dict[tuple[str, int, str], list[dict[str, Any]]] = {}
    expected_bytes = dims * 4
    fmt = f"<{dims}f"
    for row in rows:
        raw_blob = row[5]
        if not isinstance(raw_blob, (bytes, bytearray, memoryview)) or len(raw_blob) != expected_bytes:
            continue
        key = (str(row[0]), int(row[1]), str(row[2]))
        grouped.setdefault(key, []).append(
            {
                "sample_index": int(row[3]),
                "sample_sec": float(row[4]),
                "embedding": list(struct.unpack(fmt, raw_blob)),
            }
        )
    if not grouped:
        return None, {}
    return old_meta, grouped


def _load_reusable_image_embeddings(
    db_path: Path,
    *,
    expected_model_id: str | None = None,
    expected_model_version: str | None = None,
    expected_dimensions: int | None = None,
) -> tuple[Any, dict[str, dict[str, Any]]]:
    """从现有 SQLite 索引只读提取与当前模型兼容的静态图片视觉向量（rebuild 前安全复刻）。"""
    if not db_path.is_file():
        return None, {}
    from gw.core.sqlite_vec_engine import SQLiteVecEngine

    try:
        with SQLiteVecEngine(db_path) as old_engine:
            if not old_engine.vector_enabled:
                return None, {}
            old_meta = old_engine.index_metadata()
            if old_meta is None or not _shot_embedding_model_compatible(
                old_meta,
                model_id=expected_model_id,
                model_version=expected_model_version,
                dimensions=expected_dimensions,
            ):
                return None, {}
            exported = old_engine.export_image_embeddings(
                expected_model_id=expected_model_id,
                expected_model_version=expected_model_version,
                expected_dimensions=expected_dimensions,
            )
    except Exception:
        return None, {}
    by_asset = {entry["asset_id"]: entry for entry in exported}
    if not by_asset:
        return None, {}
    return old_meta, by_asset


def _restore_reusable_index_embeddings(
    engine: Any,
    shot_rows: list[dict[str, Any]],
    docs_by_id: dict[str, dict[str, str]],
    reused_embeddings: dict[tuple[str, int, str], list[dict[str, Any]]],
    reused_image_embeddings: dict[str, dict[str, Any]],
    effective_old_meta: Any,
) -> None:
    copied_shots = 0
    if reused_embeddings and engine.vector_enabled:
        for row in shot_rows:
            key = (str(row["asset_id"]), int(row["shot_index"]), str(row["content_hash"]))
            samples = reused_embeddings.get(key)
            if samples and engine.replace_shot_embeddings(
                asset_id=key[0], shot_index=key[1], content_hash=key[2], samples=samples
            ):
                copied_shots += 1
    copied_images = 0
    if reused_image_embeddings and engine.vector_enabled:
        rows_to_restore = [
            {
                "asset_id": asset_id,
                "title": docs_by_id[asset_id]["title"],
                "content": docs_by_id[asset_id]["content"],
                "content_hash": entry["content_hash"],
                "embedding": entry["embedding"],
            }
            for asset_id, entry in reused_image_embeddings.items()
            if asset_id in docs_by_id
        ]
        if rows_to_restore:
            copied_images = engine.upsert_image_embeddings(rows_to_restore)
    if (copied_shots or copied_images) and effective_old_meta is not None:
        engine.set_index_metadata(
            model_id=effective_old_meta.model_id,
            model_version=effective_old_meta.model_version,
            dimensions=engine.dimensions,
            quantization="float32" if engine.vector_enabled else None,
        )
    else:
        engine.set_index_metadata(
            model_id=None,
            model_version=None,
            dimensions=engine.dimensions,
            quantization="float32" if engine.vector_enabled else None,
        )


def _sync_rebuild_vectors(
    engine: Any,
    assets: list[dict[str, Any]],
    tags_map: dict[str, Any] | None,
    frame_decoder: Any,
) -> None:
    from gw.asset_registry.embedder import DEFAULT_MODEL_ID, LocalMultimodalEmbedder

    shot_embedder = LocalMultimodalEmbedder(DEFAULT_MODEL_ID, data_root=storage.data_root())
    try:
        if frame_decoder is not None:
            for asset in assets:
                try:
                    refresh_asset_shot_vectors(engine, asset, embedder=shot_embedder, frame_decoder=frame_decoder)
                except Exception as exc:
                    _LOGGER.warning("重建镜头向量降级，基础索引已保留：%s", type(exc).__name__)
        try:
            refresh_asset_image_vectors(engine, assets, embedder=shot_embedder, tags_map=tags_map)
        except Exception as exc:
            _LOGGER.warning("重建图片视觉向量降级，基础索引已保留：%s", type(exc).__name__)
    finally:
        closer = getattr(shot_embedder, "close", None)
        if callable(closer):
            closer()


def rebuild_search_index(
    *, frame_decoder: Any = None, sync_vectors: bool = True
) -> dict[str, Any]:
    """从 JSON 注册表真源完整重建本地检索索引。"""
    raw = state().read()
    tags_map = raw.get("tags") if isinstance(raw.get("tags"), dict) else None
    assets = [a for a in raw["assets"].values() if isinstance(a, dict) and _visible(a)]
    documents: list[dict[str, str]] = []
    docs_by_id: dict[str, dict[str, str]] = {}
    for asset in assets:
        document = _asset_search_document(asset, tags_map)
        if document is not None:
            documents.append(document)
            docs_by_id[document["asset_id"]] = document
    shot_rows: list[dict[str, Any]] = []
    skipped_segments = 0
    for asset in assets:
        rows, skipped = _asset_shot_rows(asset)
        shot_rows.extend(rows)
        skipped_segments += skipped

    from gw.asset_registry.embedder import DEFAULT_MODEL_ID, LocalMultimodalEmbedder
    from gw.core.sqlite_vec_engine import SQLiteVecEngine

    db_path = storage.data_root() / ASSET_SEARCH_INDEX_FILENAME
    db_path.parent.mkdir(parents=True, exist_ok=True)
    part_path = db_path.with_name(db_path.stem + ".part" + db_path.suffix)
    if part_path.exists():
        part_path.unlink()

    vector_track_active = shot_vector_enabled() and shot_vector_model_status()["ready"]
    expected_model_id = DEFAULT_MODEL_ID if vector_track_active else None
    expected_model_version = None
    expected_dimensions = None
    if vector_track_active:
        resolver = LocalMultimodalEmbedder(DEFAULT_MODEL_ID, data_root=storage.data_root())
        _, expected_model_version, expected_dimensions = _resolve_encoder_target(resolver)
    old_meta, reused_embeddings = _load_reusable_shot_embeddings(
        db_path, expected_model_id=expected_model_id, expected_model_version=expected_model_version, expected_dimensions=expected_dimensions
    )
    old_img_meta, reused_image_embeddings = _load_reusable_image_embeddings(
        db_path, expected_model_id=expected_model_id, expected_model_version=expected_model_version, expected_dimensions=expected_dimensions
    )
    effective_old_meta = old_meta or old_img_meta
    engine_kwargs: dict[str, Any] = {}
    if effective_old_meta is not None and (reused_embeddings or reused_image_embeddings) and int(effective_old_meta.dimensions) > 0:
        engine_kwargs["dimensions"] = int(effective_old_meta.dimensions)

    try:
        with SQLiteVecEngine(part_path, **engine_kwargs) as engine:
            engine.batch_upsert_documents(documents)
            if shot_rows:
                engine.batch_upsert_shots(shot_rows)
            _restore_reusable_index_embeddings(engine, shot_rows, docs_by_id, reused_embeddings, reused_image_embeddings, effective_old_meta)
            if sync_vectors and vector_track_active:
                _sync_rebuild_vectors(engine, assets, tags_map, frame_decoder)
        os.replace(part_path, db_path)
    except Exception:
        with contextlib.suppress(OSError):
            part_path.unlink()
        raise
    return {
        "documents": len(documents),
        "shots": len(shot_rows),
        "skipped_segments": skipped_segments,
        "path": str(db_path),
        "data_status": DATA_STATUS_OK,
    }


def search_index_status() -> dict[str, Any]:
    """只读检索索引状态：文件位置、文档/镜头行数与索引元数据。"""
    from gw.core.sqlite_vec_engine import SQLiteVecEngine

    db_path = storage.data_root() / ASSET_SEARCH_INDEX_FILENAME
    if not db_path.is_file():
        return {"path": str(db_path), "exists": False, "documents": 0, "shots": 0,
                "metadata": None, "data_status": DATA_STATUS_OK}
    with SQLiteVecEngine(db_path) as engine:
        metadata = engine.index_metadata()
        return {
            "path": str(db_path),
            "exists": True,
            "documents": engine.document_count(),
            "shots": engine.shot_count(),
            "metadata": None if metadata is None else {
                "model_id": metadata.model_id,
                "model_version": metadata.model_version,
                "dimensions": metadata.dimensions,
                "quantization": metadata.quantization,
            },
            "data_status": DATA_STATUS_OK,
        }
