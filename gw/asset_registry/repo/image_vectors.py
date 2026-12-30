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

"""图像视觉向量刷新与搜索文档批量写入。"""

from __future__ import annotations

from collections.abc import Iterable
from pathlib import Path
from typing import Any

from gw.asset_registry.repo.shot_vectors import refresh_asset_shot_vectors
from gw.asset_registry.repo.shots_content import (
    _asset_search_document,
    _asset_shot_rows,
    _configure_search_index_engine,
)
from gw.asset_registry.repo.snapshots import readonly_registry_snapshot
from gw.asset_registry.repo.store import (
    _LOGGER,
    ASSET_SEARCH_INDEX_FILENAME,
)
from gw.asset_registry.repo.vector_settings import (
    EmbeddingModelChangedMidBatchError,
    _asset_local_image_path,
    _image_content_hash,
    _load_image_for_embedding,
    _resolve_encoder_target,
    _shot_embedding_model_compatible,
    is_vectorizable_image_asset,
    prepare_embedding_model,
    shot_vector_enabled,
    shot_vector_model_status,
)
from gw.core import storage
from gw.core.errors import CleanroomException


def _sync_asset_shot_rows(
    engine: Any,
    asset: dict[str, Any],
    *,
    embedder: Any = None,
    frame_decoder: Any = None,
    vector_ready: bool | None = None,
) -> int:
    """按资产整组刷新镜头行；返回写入行数。

    只处理声明了 ``video_segments`` 的资产（图片等零额外写入）；先删后写保证
    重扫与重切分都不残留旧镜头行，写入内容与 ``rebuild_search_index`` 完全一致。
    """
    metadata = asset.get("metadata")
    if not isinstance(metadata, dict):
        return 0
    if not isinstance(metadata.get("video_segments"), list):
        return 0
    asset_id = str(asset.get("asset_id") or asset.get("id") or "").strip()
    if not asset_id:
        return 0
    rows, _skipped = _asset_shot_rows(asset)
    engine.replace_asset_shots(asset_id, rows)
    if vector_ready is None:
        vector_ready = shot_vector_enabled() and shot_vector_model_status()["ready"]
    if rows and vector_ready and frame_decoder is not None:
        try:
            refresh_asset_shot_vectors(
                engine, asset, embedder=embedder, frame_decoder=frame_decoder
            )
        except Exception as exc:
            _LOGGER.warning(
                "镜头向量生成降级，基础索引已保留：%s", type(exc).__name__
            )
    return len(rows)


def _sync_asset_shot_rows_batch(
    engine: Any,
    assets: Iterable[dict[str, Any]],
    *,
    embedder: Any = None,
    frame_decoder: Any = None,
    vector_ready: bool = False,
) -> int:
    """批量刷新多个资产的镜头行；无旧镜头残留时合并为单事务写入。

    富化批次逐资产调用 ``replace_asset_shots`` 会触发每资产一次
    独立提交；这里先探测各资产既有镜头序号，无残留时收集到
    ``batch_upsert_shots`` 一次提交，仅在确实需要删除旧镜头或超出探测上限
    时回退逐资产原子替换，语义与 ``_sync_asset_shot_rows`` 保持一致。
    """
    pending_rows: list[dict[str, Any]] = []
    vector_jobs: list[tuple[dict[str, Any], list[dict[str, Any]]]] = []
    total_rows = 0
    for asset in assets:
        metadata = asset.get("metadata")
        if not isinstance(metadata, dict):
            continue
        if not isinstance(metadata.get("video_segments"), list):
            continue
        asset_id = str(asset.get("asset_id") or asset.get("id") or "").strip()
        if not asset_id:
            continue
        rows, _skipped = _asset_shot_rows(asset)
        total_rows += len(rows)
        if not rows:
            engine.replace_asset_shots(asset_id, [])
            continue
        probe_limit = 1000
        existing = engine.list_shots(asset_id=asset_id, limit=probe_limit)
        existing_indexes = {int(record.shot_index) for record in existing}
        new_indexes = {int(row["shot_index"]) for row in rows}
        if existing_indexes - new_indexes or len(existing) >= probe_limit:
            engine.replace_asset_shots(asset_id, rows)
        else:
            pending_rows.extend(rows)
        if vector_ready and frame_decoder is not None:
            vector_jobs.append((asset, rows))
    if pending_rows:
        engine.batch_upsert_shots(pending_rows)
    for asset, _rows in vector_jobs:
        try:
            refresh_asset_shot_vectors(
                engine, asset, embedder=embedder, frame_decoder=frame_decoder
            )
        except Exception as exc:
            _LOGGER.warning(
                "镜头向量生成降级，基础索引已保留：%s", type(exc).__name__
            )
    return total_rows


def _expand_image_batch_rows(
    entry: dict[str, Any],
    vec: Any,
    pending_by_hash: dict[str, list[dict[str, Any]]],
    batch_hash_cache: dict[str, Any],
) -> tuple[list[dict[str, Any]], int]:
    chash = entry["content_hash"]
    batch_hash_cache[chash] = vec
    rows = [{"asset_id": entry["asset_id"], "title": entry["doc"]["title"], "content": entry["doc"]["content"], "content_hash": chash, "embedding": vec}]
    dups = pending_by_hash.pop(chash, [])
    for dup in dups:
        rows.append({"asset_id": dup["asset_id"], "title": dup["doc"]["title"], "content": dup["doc"]["content"], "content_hash": chash, "embedding": vec})
    return rows, len(dups)


def _flush_image_vector_batch(
    engine: Any,
    encoder: Any,
    batch_size: int,
    pending_batch: list[dict[str, Any]],
    pending_by_hash: dict[str, list[dict[str, Any]]],
    batch_hash_cache: dict[str, Any],
    result: dict[str, int],
    checkpoint: Any,
    ensure_model_metadata: Any,
) -> None:
    if not pending_batch:
        return
    if checkpoint is not None:
        checkpoint()
    pil_images = [entry["image"] for entry in pending_batch]
    try:
        vectors: list[Any] | None = list(encoder.encode_images(pil_images, batch_size=batch_size))
    except Exception:
        vectors = None
    if vectors is not None and len(vectors) == len(pending_batch):
        ensure_model_metadata()
        rows_to_write: list[dict[str, Any]] = []
        reused_in_batch = 0
        for entry, vec in zip(pending_batch, vectors, strict=True):
            expanded, dup_cnt = _expand_image_batch_rows(entry, vec, pending_by_hash, batch_hash_cache)
            rows_to_write.extend(expanded)
            reused_in_batch += dup_cnt
        written = engine.upsert_image_embeddings(rows_to_write)
        result["images"] += written
        result["reused"] += min(reused_in_batch, written)
        result["failed"] += max(0, len(rows_to_write) - written)
    else:
        for entry in pending_batch:
            if checkpoint is not None:
                checkpoint()
            try:
                vec = encoder.encode_image(entry["image"])
                ensure_model_metadata()
                expanded, dup_cnt = _expand_image_batch_rows(entry, vec, pending_by_hash, batch_hash_cache)
                written = engine.upsert_image_embeddings(expanded)
                result["images"] += written
                result["reused"] += min(dup_cnt, written)
                result["failed"] += max(0, len(expanded) - written)
            except EmbeddingModelChangedMidBatchError:
                raise
            except Exception:
                dups = pending_by_hash.pop(entry["content_hash"], [])
                result["failed"] += 1 + len(dups)
    pending_batch.clear()
    pending_by_hash.clear()


def _try_reuse_image_embedding(
    engine: Any,
    asset_id: str,
    doc: dict[str, Any],
    content_hash: str,
    batch_hash_cache: dict[str, Any],
    model_compatible: bool,
    meta: Any,
    target_model_id: str,
    target_model_version: str | None,
    target_dimensions: int,
    result: dict[str, int],
) -> bool:
    reused_vec = batch_hash_cache.get(content_hash)
    if reused_vec is None and model_compatible and meta is not None and hasattr(engine, "find_reusable_image_embedding"):
        try:
            reused_vec = engine.find_reusable_image_embedding(
                content_hash, expected_model_id=target_model_id, expected_model_version=target_model_version, expected_dimensions=target_dimensions
            )
        except TypeError:
            reused_vec = engine.find_reusable_image_embedding(content_hash)
    if reused_vec is None:
        return False
    batch_hash_cache[content_hash] = reused_vec
    written = engine.upsert_image_embeddings([{"asset_id": asset_id, "title": doc["title"], "content": doc["content"], "content_hash": content_hash, "embedding": reused_vec}])
    if written:
        result["images"] += 1
        result["reused"] += 1
    else:
        result["failed"] += 1
    return True


def _make_image_model_metadata_guard(
    engine: Any, target_model_id: str, target_model_version: str | None, target_dimensions: int
) -> Any:
    model_prepared = False

    def ensure_model_metadata() -> None:
        nonlocal model_prepared
        reader = getattr(engine, "index_metadata", None)
        current_meta = reader() if callable(reader) else None
        if model_prepared:
            if current_meta is not None and target_model_version is not None and str(current_meta.model_version or "") != str(target_model_version):
                raise EmbeddingModelChangedMidBatchError("模型版本在批次中途发生变化")
            return
        prepare_embedding_model(engine, model_id=target_model_id, model_version=str(target_model_version or "main"), dimensions=target_dimensions, quantization="float32")
        model_prepared = True

    return ensure_model_metadata


def refresh_asset_image_vectors(
    engine: Any,
    assets: Iterable[dict[str, Any]],
    *,
    embedder: Any = None,
    checkpoint: Any = None,
    tags_map: dict[str, Any] | None = None,
) -> dict[str, int]:
    """批量补跑静态图片视觉向量并原子写入 c18_vectors（float32 存储）。"""
    asset_list = list(assets)
    result = {"images": 0, "reused": 0, "skipped": 0, "failed": 0}
    if not asset_list or not getattr(engine, "vector_enabled", False):
        return result
    if embedder is None and not shot_vector_model_status()["ready"]:
        return {"images": 0, "reused": 0, "skipped": 0, "failed": len(asset_list)}

    from gw.asset_registry.embedder import (
        DEFAULT_MODEL_ID,
        LocalMultimodalEmbedder,
        resolve_image_batch_size,
    )

    candidates = [a for a in asset_list if is_vectorizable_image_asset(a)]
    if not candidates:
        return result
    encoder = embedder or LocalMultimodalEmbedder(DEFAULT_MODEL_ID, data_root=storage.data_root())
    target_model_id, target_model_version, target_dimensions = _resolve_encoder_target(encoder)
    metadata_reader = getattr(engine, "index_metadata", None)
    meta = metadata_reader() if callable(metadata_reader) else None
    model_compatible = _shot_embedding_model_compatible(meta, model_id=target_model_id, model_version=target_model_version, dimensions=target_dimensions)
    asset_ids = [str(a.get("asset_id") or a.get("id") or "") for a in candidates]
    covered: dict[str, str] = {}
    if model_compatible and meta is not None and hasattr(engine, "covered_image_hashes"):
        try:
            covered = engine.covered_image_hashes(asset_ids, expected_model_id=target_model_id, expected_model_version=target_model_version, expected_dimensions=target_dimensions)
        except TypeError:
            covered = engine.covered_image_hashes(asset_ids)
    batch_size = resolve_image_batch_size(getattr(encoder, "batch_size", None))
    pending_batch: list[dict[str, Any]] = []
    pending_by_hash: dict[str, list[dict[str, Any]]] = {}
    batch_hash_cache: dict[str, Any] = {}
    ensure_model_metadata = _make_image_model_metadata_guard(engine, target_model_id, target_model_version, target_dimensions)

    try:
        for asset in candidates:
            if checkpoint is not None:
                checkpoint()
            asset_id = str(asset.get("asset_id") or asset.get("id") or "").strip()
            doc = _asset_search_document(asset, tags_map)
            if not asset_id or doc is None:
                continue
            source = _asset_local_image_path(asset)
            if source is None:
                result["failed"] += 1
                continue
            content_hash = _image_content_hash(asset, source)
            if covered.get(asset_id) == content_hash:
                result["skipped"] += 1
                continue
            if _try_reuse_image_embedding(engine, asset_id, doc, content_hash, batch_hash_cache, model_compatible, meta, target_model_id, target_model_version, target_dimensions, result):
                continue
            if any(item["content_hash"] == content_hash for item in pending_batch):
                pending_by_hash.setdefault(content_hash, []).append({"asset_id": asset_id, "doc": doc, "content_hash": content_hash})
                continue
            try:
                pil_img = _load_image_for_embedding(source)
            except Exception:
                result["failed"] += 1
                continue
            pending_batch.append({"asset_id": asset_id, "doc": doc, "content_hash": content_hash, "image": pil_img})
            if len(pending_batch) >= batch_size:
                _flush_image_vector_batch(engine, encoder, batch_size, pending_batch, pending_by_hash, batch_hash_cache, result, checkpoint, ensure_model_metadata)
        _flush_image_vector_batch(engine, encoder, batch_size, pending_batch, pending_by_hash, batch_hash_cache, result, checkpoint, ensure_model_metadata)
    finally:
        cleanup = getattr(encoder, "close" if embedder is None else "release_vision_session", None)
        if callable(cleanup):
            cleanup()
    return result


def refresh_missing_image_vectors(
    assets: Iterable[dict[str, Any]],
    *,
    checkpoint: Any = None,
    tags_map: dict[str, Any] | None = None,
) -> dict[str, int]:
    """锁外批量补齐缺失或已变更的静态图片视觉向量。"""
    summary = {"images": 0, "reused": 0, "skipped": 0, "failed": 0}
    if not shot_vector_enabled() or not shot_vector_model_status()["ready"]:
        return summary
    candidates = [a for a in assets if is_vectorizable_image_asset(a)]
    if not candidates:
        return summary
    if tags_map is None:
        try:
            snapshot = readonly_registry_snapshot()
            if isinstance(snapshot, dict) and isinstance(snapshot.get("tags"), dict):
                tags_map = snapshot["tags"]
        except Exception:
            tags_map = None

    from gw.core.sqlite_vec_engine import SQLiteVecEngine

    db_path = storage.data_root() / ASSET_SEARCH_INDEX_FILENAME
    if not db_path.is_file():
        return summary
    with SQLiteVecEngine(db_path) as engine:
        if not engine.vector_enabled:
            return summary
        return refresh_asset_image_vectors(
            engine,
            candidates,
            checkpoint=checkpoint,
            tags_map=tags_map,
        )


def _write_asset_search_documents_with_engine(
    engine: Any,
    documents: dict[str, dict[str, str]],
    records: list[dict[str, Any]],
    *,
    frame_decoder: Any = None,
    base_root: Path,
) -> list[bool]:
    """用已打开的检索索引连接写入文档、镜头行与索引元数据。"""
    _configure_search_index_engine(engine)
    image_hashes: dict[str, str] = {}
    for asset in records:
        if not is_vectorizable_image_asset(asset):
            continue
        aid = str(asset.get("asset_id") or asset.get("id") or "").strip()
        if not aid:
            continue
        try:
            source = _asset_local_image_path(asset)
            image_hashes[aid] = _image_content_hash(asset, source)
        except Exception as exc:
            _LOGGER.debug("跳过无法计算图片哈希的资产 %s: %s", aid, exc)
            continue
    results = engine.batch_upsert_documents(
        list(documents.values()), image_hashes=image_hashes or None
    )
    vector_ready = (
        frame_decoder is not None
        and shot_vector_enabled()
        and shot_vector_model_status()["ready"]
    )
    shot_embedder = None
    if vector_ready:
        from gw.asset_registry.embedder import (
            DEFAULT_MODEL_ID,
            LocalMultimodalEmbedder,
        )

        shot_embedder = LocalMultimodalEmbedder(
            DEFAULT_MODEL_ID, data_root=base_root
        )
    _sync_asset_shot_rows_batch(
        engine,
        records,
        embedder=shot_embedder,
        frame_decoder=frame_decoder,
        vector_ready=vector_ready,
    )
    if engine.index_metadata() is None:
        engine.set_index_metadata(
            model_id=None,
            model_version=None,
            dimensions=engine.dimensions,
            quantization="float32" if engine.vector_enabled else None,
        )
    return results


def _upsert_asset_search_documents(
    assets: Any,
    *,
    frame_decoder: Any = None,
    data_root: Path | None = None,
    engine: Any = None,
) -> list[bool]:
    """把资产文档、镜头行与索引元数据写入本地检索索引。

    这是入库（JSON 批量登记、后台索引任务提交）的产品化写入入口：
    此前只写资产文档，镜头行与索引元数据永远为空，导致 `/search/shots` 对已入库
    素材 0 命中、查重候选无数据。镜头行只写入声明了 ``video_segments`` 的资产，
    并按资产整组替换；索引元数据仅在缺失时补写诚实值（无嵌入模型则模型字段为
    空），不覆盖已登记嵌入模型的既有元数据。

    ``engine`` 可由长生命周期批处理调用方复用；不传时按单次写入打开并关闭连接。
    写入失败一律抛 ``CleanroomException``：调用方的 ``state().mutate()`` 随之放弃
    提交，不产生「注册表已入库、检索索引缺失」的半成功状态。
    """
    documents: dict[str, dict[str, str]] = {}
    records: list[dict[str, Any]] = []
    for asset in assets:
        document = _asset_search_document(asset)
        if document is None:
            continue
        documents[document["asset_id"]] = document
        records.append(asset)
    if not documents:
        return []

    from gw.core.sqlite_vec_engine import SQLiteVecEngine

    base_root = Path(data_root) if data_root is not None else storage.data_root()
    db_path = base_root / ASSET_SEARCH_INDEX_FILENAME
    try:
        db_path.parent.mkdir(parents=True, exist_ok=True)
        if engine is not None:
            return _write_asset_search_documents_with_engine(
                engine,
                documents,
                records,
                frame_decoder=frame_decoder,
                base_root=base_root,
            )
        with SQLiteVecEngine(db_path) as owned_engine:
            return _write_asset_search_documents_with_engine(
                owned_engine,
                documents,
                records,
                frame_decoder=frame_decoder,
                base_root=base_root,
            )
    except CleanroomException:
        raise
    except Exception as exc:
        raise CleanroomException(
            500, "SEARCH_INDEX_WRITE_FAILED", "本地检索索引写入失败，入库已中止"
        ) from exc
