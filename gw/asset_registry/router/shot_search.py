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

"""素材注册表镜头检索与索引重建路由。"""

from __future__ import annotations

import time
import uuid
from pathlib import Path
from typing import Any

from fastapi import APIRouter, Header, Query, status

from gw.asset_registry import index_jobs
from gw.asset_registry import repository as repo
from gw.asset_registry.router.common import _edit_auth, _read_auth
from gw.asset_registry.router.vector_runtime import (
    SHOT_VECTOR_REASON_ENGINE_SEARCH_DEGRADED,
    SHOT_VECTOR_REASON_INDEX_MODEL_MISMATCH,
    SHOT_VECTOR_REASON_QUERY_VECTOR_ENCODE_ERROR,
    SHOT_VECTOR_REASON_QUERY_VECTOR_UNAVAILABLE,
    _decode_shot_vector_frame,
    _encode_shot_query,
    _exact_lexical_assets,
    _keyword_recalled_assets,
    _round_ms,
    _shot_search_limit,
    _shot_vector_model_status,
    _shot_vector_readiness,
)
from gw.asset_registry.service import (
    DATA_STATUS_NOT_INTEGRATED,
    DATA_STATUS_OK,
)
from gw.core import storage
from gw.core.errors import CleanroomException

router = APIRouter()


_SHOT_SEARCH_RESPONSES = {
    200: {
        "description": """镜头与转写检索结果（示例均无匹配项）。

正常态：向量轨正常，`vector_track_reason` 为 `null`。

```json
{
  "query": "海边日出",
  "granularity": "shot",
  "limit": 20,
  "items": [],
  "shot_count": 0,
  "transcript_count": 0,
  "vector_track_degraded": false,
  "vector_track_reason": null,
  "perf": {
    "embed_ms": 12.345,
    "fts_ms": 8.102,
    "docvec_ms": 5.201,
    "shotvec_ms": 4.407,
    "hydrate_ms": 2.03
  },
  "data_status": "ok",
  "data_gaps": []
}
```

`perf` 为 QIN-616b 分阶段计时观测（毫秒，纯观测字段、不参与检索行为）：
`embed_ms`＝查询嵌入（含缓存查表）、`fts_ms`＝关键词召回、`docvec_ms`＝文档级
向量召回、`shotvec_ms`＝镜头级向量召回、`hydrate_ms`＝镜头下钻取数。向量轨
未执行时对应阶段为 `null`。

降级态：镜头向量开关未启用，原因枚举为 `feature_disabled`，关键词检索仍可用。

```json
{
  "query": "海边日出",
  "granularity": "shot",
  "limit": 20,
  "items": [],
  "shot_count": 0,
  "transcript_count": 0,
  "vector_track_degraded": true,
  "vector_track_reason": "feature_disabled",
  "perf": {
    "embed_ms": null,
    "fts_ms": 8.102,
    "docvec_ms": null,
    "shotvec_ms": null,
    "hydrate_ms": 2.03
  },
  "data_status": "ok",
  "data_gaps": []
}
```
""",
    },
}


def _encode_shot_search_query_vector(
    *,
    query: str,
    feature_enabled: bool,
    model_status: dict[str, Any],
    engine: Any,
    index_metadata: Any,
) -> tuple[Any, float | None, bool, str | None]:
    vector_track_ready, vector_track_reason = _shot_vector_readiness(
        feature_enabled=feature_enabled,
        model_status=model_status,
        engine=engine,
        index_metadata=index_metadata,
    )
    query_vector = None
    embed_ms = None
    if not vector_track_ready:
        return query_vector, embed_ms, vector_track_ready, vector_track_reason
    try:
        from gw.asset_registry.embedder import DEFAULT_MODEL_ID

        if index_metadata.model_id == DEFAULT_MODEL_ID:
            _embed_started = time.perf_counter()
            query_vector = _encode_shot_query(query, expected_model_version=index_metadata.model_version)
            embed_ms = (time.perf_counter() - _embed_started) * 1000.0
            if query_vector is None:
                vector_track_ready = False
                vector_track_reason = SHOT_VECTOR_REASON_QUERY_VECTOR_UNAVAILABLE
        else:
            vector_track_ready = False
            vector_track_reason = SHOT_VECTOR_REASON_INDEX_MODEL_MISMATCH
    except Exception:
        vector_track_ready = False
        vector_track_reason = SHOT_VECTOR_REASON_QUERY_VECTOR_ENCODE_ERROR
    return query_vector, embed_ms, vector_track_ready, vector_track_reason


def _format_shot_search_hits(
    *,
    hits: list[Any],
    located: dict[str, dict[str, Any]],
    registry_snapshot: dict[str, Any],
    hidden_filter: Any,
    removed_root_ids: set[str],
) -> list[dict[str, Any]]:
    items = []
    for hit in hits:
        if hit.asset_id not in located:
            continue
        if (
            repo.visible_asset_from_snapshot(
                registry_snapshot, hit.asset_id, hidden_filter=hidden_filter, removed_root_ids=removed_root_ids
            )
            is None
        ):
            continue
        record = located.get(hit.asset_id) or {}
        items.append({
            "asset_id": hit.asset_id,
            "granularity": hit.granularity,
            "name": str(record.get("name") or ""),
            "kind": str(record.get("kind") or ""),
            "display_path": record.get("display_path"),
            "shot_index": hit.shot_index,
            "start_sec": hit.start_sec,
            "end_sec": hit.end_sec,
            "score": round(hit.score, 6),
            "asset_score": round(hit.asset_score, 6),
            "lexical_hits": hit.lexical_hits,
            "tags": list(hit.tags),
            "summary": hit.summary,
            "content_hash": hit.content_hash,
        })
    return items


def _search_visible_transcript_items(
    *,
    query: str,
    bounded_limit: int,
    registry_snapshot: dict[str, Any],
    hidden_filter: Any,
    removed_root_ids: set[str],
) -> list[dict[str, Any]]:
    transcript_items: list[dict[str, Any]] = []
    try:
        from gw.asset_registry import asr_transcription
        from gw.asset_registry.transcript_index import search_transcripts

        if not asr_transcription.settings()["enabled"]:
            return transcript_items
        for match in search_transcripts(query, limit=bounded_limit):
            asset_id = str(match.get("asset_id") or "")
            record = repo.visible_asset_from_snapshot(
                registry_snapshot, asset_id, hidden_filter=hidden_filter, removed_root_ids=removed_root_ids
            )
            if record is None:
                continue
            transcript_items.append({
                "asset_id": asset_id,
                "granularity": "transcript",
                "name": str(record.get("name") or ""),
                "kind": str(record.get("kind") or ""),
                "display_path": record.get("display_path"),
                "segment_idx": int(match["segment_idx"]),
                "start_sec": float(match["start_sec"]),
                "end_sec": float(match["end_sec"]),
                "transcript_text": str(match.get("text") or ""),
                "score": 0.0,
                "source": "transcript",
            })
    except (OSError, RuntimeError, ValueError):
        return []
    return transcript_items


def _make_shot_search_callbacks(
    *,
    engine: Any,
    registry_snapshot: dict[str, Any],
    hidden_filter: Any,
    removed_root_ids: set[str],
    located: dict[str, dict[str, Any]],
    normalize_shot_records: Any,
) -> tuple[Any, Any, Any]:
    prefetched_hashes: dict[str, dict[int, str | None]] = {}

    def _asset_is_visible(asset_id: str) -> bool:
        return (
            repo.visible_asset_from_snapshot(
                registry_snapshot, asset_id, hidden_filter=hidden_filter, removed_root_ids=removed_root_ids
            )
            is not None
        )

    def _shot_prefetch(asset_ids: list[str]) -> None:
        if not hasattr(engine, "list_shot_hashes_by_assets"):
            return
        video_ids: list[str] = []
        for asset_id in asset_ids:
            record = repo.visible_asset_from_snapshot(
                registry_snapshot, asset_id, hidden_filter=hidden_filter, removed_root_ids=removed_root_ids
            )
            if record is None:
                continue
            located[asset_id] = record
            metadata = record.get("metadata")
            if isinstance(metadata, dict) and metadata.get("video_segments"):
                video_ids.append(asset_id)
        if video_ids:
            prefetched_hashes.update(engine.list_shot_hashes_by_assets(video_ids))

    def _shot_provider(asset_id: str) -> list[dict[str, Any]]:
        record = located.get(asset_id)
        if record is None:
            record = repo.visible_asset_from_snapshot(
                registry_snapshot, asset_id, hidden_filter=hidden_filter, removed_root_ids=removed_root_ids
            )
            if record is None:
                return []
            located[asset_id] = record
        metadata = record.get("metadata")
        records = normalize_shot_records(metadata.get("video_segments") if isinstance(metadata, dict) else None)
        if not records:
            return []
        hashes = (
            prefetched_hashes[asset_id]
            if asset_id in prefetched_hashes
            else {row.shot_index: row.content_hash for row in engine.list_shots(asset_id=asset_id)}
        )
        return [{**row, "content_hash": hashes.get(row["shot_index"])} for row in records]

    return _asset_is_visible, _shot_prefetch, _shot_provider


def _run_shot_search_pipeline(query: str, bounded_limit: int, db_path: Path) -> dict[str, Any]:
    from gw.asset_registry.hybrid_search import (
        HybridAssetSearcher,
        normalize_shot_records,
    )
    from gw.core.sqlite_vec_engine import SQLiteVecEngine

    registry_snapshot = repo.readonly_registry_snapshot()
    hidden_filter = repo.mounted_asset_hidden_filter()
    removed_root_ids = repo.removed_root_ids_for_search()
    located: dict[str, dict[str, Any]] = {}
    feature_enabled = repo.shot_vector_enabled()
    model_status = _shot_vector_model_status() if feature_enabled else {"ready": False}
    with SQLiteVecEngine(db_path) as engine:
        asset_is_visible, shot_prefetch, shot_provider = _make_shot_search_callbacks(
            engine=engine, registry_snapshot=registry_snapshot, hidden_filter=hidden_filter,
            removed_root_ids=removed_root_ids, located=located, normalize_shot_records=normalize_shot_records,
        )
        query_vector, embed_ms, vector_track_ready, vector_track_reason = _encode_shot_search_query_vector(
            query=query, feature_enabled=feature_enabled, model_status=model_status,
            engine=engine, index_metadata=engine.index_metadata(),
        )
        searcher = HybridAssetSearcher(engine)
        extra_asset_ids = _keyword_recalled_assets(query, bounded_limit, raw=registry_snapshot)
        exact_asset_ids = _exact_lexical_assets(query, extra_asset_ids, raw=registry_snapshot)
        results = searcher.search_shots(
            query, query_vector=query_vector, limit=bounded_limit, candidate_limit=100,
            asset_limit=None, shot_provider=shot_provider, shot_prefetch=shot_prefetch,
            asset_filter=asset_is_visible, extra_asset_ids=extra_asset_ids, exact_asset_ids=exact_asset_ids,
        )
        stage_timings = dict(searcher.last_stage_timings)
    shot_items = _format_shot_search_hits(
        hits=results.hits, located=located, registry_snapshot=registry_snapshot,
        hidden_filter=hidden_filter, removed_root_ids=removed_root_ids,
    )
    transcript_items = _search_visible_transcript_items(
        query=query, bounded_limit=bounded_limit, registry_snapshot=registry_snapshot,
        hidden_filter=hidden_filter, removed_root_ids=removed_root_ids,
    )
    items = (transcript_items + shot_items)[:bounded_limit]
    vector_track_degraded = bool(results.vector_track_degraded or not vector_track_ready)
    response_reason = vector_track_reason
    if response_reason is None and results.vector_track_degraded:
        response_reason = SHOT_VECTOR_REASON_ENGINE_SEARCH_DEGRADED
    return {
        "query": query,
        "granularity": "shot",
        "limit": bounded_limit,
        "items": items,
        "shot_count": sum(1 for item in items if item["granularity"] == "shot"),
        "transcript_count": sum(1 for item in items if item["granularity"] == "transcript"),
        "vector_track_degraded": vector_track_degraded,
        "vector_track_reason": response_reason,
        "perf": {
            "embed_ms": _round_ms(embed_ms),
            "fts_ms": _round_ms(stage_timings.get("fts_ms")),
            "docvec_ms": _round_ms(stage_timings.get("docvec_ms")),
            "shotvec_ms": _round_ms(stage_timings.get("shotvec_ms")),
            "hydrate_ms": _round_ms(stage_timings.get("hydrate_ms")),
        },
        "data_status": DATA_STATUS_OK,
        "data_gaps": [],
    }


@router.get(
    "/search/shots",
    summary="镜头级素材检索",
    description=(
        "把候选资产下钻到镜头，返回可直接跳转的起止时间戳（MVP1-AC4）。\n\n"
        "候选资产复用 ``HybridAssetSearcher`` 的双轨召回（关键词/向量、限流与降级\n"
        "口径与资产检索完全一致），再按登记镜头做标签与摘要的词面加权。索引文件\n"
        "不存在时如实返回 503，不伪造空结果或假成功。"
    ),
    status_code=status.HTTP_200_OK,
    responses=_SHOT_SEARCH_RESPONSES,
)
def search_registry_shots(
    q: str | None = Query(None),
    limit: str | None = Query(None),
    authorization: str | None = Header(None),
    x_user_role: str = Header("editor", alias="X-User-Role"),
):
    """把候选资产下钻到镜头，返回可直接跳转的起止时间戳。

    候选资产复用 ``HybridAssetSearcher`` 的双轨召回（关键词/向量、限流与降级
    口径与资产检索完全一致），再按登记镜头做标签与摘要的词面加权。索引文件
    不存在时如实返回 503，不伪造空结果或假成功。
    """
    _read_auth(authorization, x_user_role)
    query = (q or "").strip()
    if not query:
        raise CleanroomException(400, "INVALID_QUERY", "检索词不能为空")
    bounded_limit = _shot_search_limit(limit)

    from gw.core.sqlite_vec_engine import MAX_QUERY_LENGTH

    if len(query) > MAX_QUERY_LENGTH:
        raise CleanroomException(400, "INVALID_QUERY", f"检索词长度不得超过 {MAX_QUERY_LENGTH} 个字符")
    db_path = storage.data_root() / repo.ASSET_SEARCH_INDEX_FILENAME
    if not db_path.is_file():
        raise CleanroomException(
            503,
            "SEARCH_INDEX_NOT_READY",
            "本地检索索引尚未建立，请先重建素材索引",
            extra={"data_status": DATA_STATUS_NOT_INTEGRATED},
            expose_extra_fields={"data_status"},
        )
    return _run_shot_search_pipeline(query, bounded_limit, db_path)


@router.post(
    "/search-index/rebuild",
    summary="从注册表重建本地检索索引（文档 + 镜头 + 元数据）",
    description=(
        "产品化的索引重建入口（MVP1-AC10 / T7-F2）。\n\n"
        "入库本身已带索引写入（``repository._upsert_asset_search_documents``），本端点\n"
        "用于索引文件丢失、schema 调整或人工要求全量重建：只读 JSON 注册表真源，\n"
        "先写临时文件再原子替换，失败保留旧索引并如实返回 500\n"
        "``SEARCH_INDEX_REBUILD_FAILED``。响应只给统计与索引文件名，不回显绝对路径。"
    ),
    status_code=status.HTTP_200_OK,
)
def rebuild_asset_search_index(
    authorization: str | None = Header(None),
    x_user_role: str = Header("editor", alias="X-User-Role"),
):
    """产品化的索引重建入口。

    入库本身已带索引写入（``repository._upsert_asset_search_documents``），本端点
    用于索引文件丢失、schema 调整或人工要求全量重建：只读 JSON 注册表真源，
    先写临时文件再原子替换，失败保留旧索引并如实返回 500
    ``SEARCH_INDEX_REBUILD_FAILED``。响应只给统计与索引文件名，不回显绝对路径。
    """
    actor = _edit_auth(authorization, x_user_role)
    try:
        result = repo.rebuild_search_index(
            frame_decoder=_decode_shot_vector_frame,
            sync_vectors=False,
        )
    except CleanroomException:
        raise
    except Exception as exc:
        raise CleanroomException(
            500,
            "SEARCH_INDEX_REBUILD_FAILED",
            "本地检索索引重建失败，已保留原有索引",
        ) from exc
    response = {
        "rebuilt": True,
        "documents": result["documents"],
        "shots": result["shots"],
        "skipped_segments": result["skipped_segments"],
        "index_file": repo.ASSET_SEARCH_INDEX_FILENAME,
        "data_status": DATA_STATUS_OK,
        "data_gaps": [],
    }
    if (
        repo.shot_vector_enabled()
        and repo.shot_vector_model_status()["ready"]
        and repo.count_shots_missing_vectors() > 0
    ):
        try:
            accepted = index_jobs.service().submit(
                "shot_vectors",
                {},
                actor,
                f"rebuild-shot-vectors:{uuid.uuid4().hex}",
            )
            response["vector_job_id"] = accepted["job_id"]
            response["vector_backfill"] = "queued"
        except CleanroomException as exc:
            response["vector_backfill"] = "deferred"
            response["vector_backfill_reason"] = exc.code
            response["data_gaps"] = ["SHOT_VECTORS_BACKFILL_DEFERRED"]
        except RuntimeError:
            response["vector_backfill"] = "deferred"
            response["vector_backfill_reason"] = "INDEX_EXECUTOR_UNAVAILABLE"
            response["data_gaps"] = ["SHOT_VECTORS_BACKFILL_DEFERRED"]
        except Exception:
            response["vector_backfill"] = "deferred"
            response["vector_backfill_reason"] = "SHOT_VECTOR_BACKFILL_SUBMIT_FAILED"
            response["data_gaps"] = ["SHOT_VECTORS_BACKFILL_DEFERRED"]
    return response
