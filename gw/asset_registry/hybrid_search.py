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

"""SQLite-vec 与 FTS5 的轻量双轨召回与排序融合。

MVP1-T6 在资产级融合之上补镜头级下钻：先用同一套双轨召回选出候选资产，
再把候选资产下钻到已登记镜头（``metadata.video_segments``），用镜头标签与
摘要对查询词做词面加权，输出带起止时间戳的镜头命中，供播放器按需跳转。
"""

from __future__ import annotations

import math
import operator
import re
import time
from collections.abc import Callable, Mapping, Sequence
from dataclasses import dataclass
from typing import Any, overload

from gw.core.sqlite_vec_engine import (
    MAX_QUERY_LENGTH,
    MAX_SEARCH_LIMIT,
    SQLiteVecEngine,
)

#: 单次查询参与词面加权的最大词元数，避免超长查询拖慢下钻。
MAX_SHOT_QUERY_TOKENS = 64
#: 单镜头词面命中数达到该值即取得满额加权，防止长摘要无限拉分。
SHOT_LEXICAL_BONUS_CAP = 5
MAX_SHOT_CANDIDATES = 100
SHOT_MMR_LAMBDA = 0.75
#: 镜头向量轨有命中时的 RRF 权重，避免被无嵌入弱词面资产在排序与 MMR 中挤出。
SHOT_VECTOR_RRF_WEIGHT = 2.5
#: 精确子串词面命中（extra_asset_ids）的保护权重，确保文件名/精确关键词检索稳居前列。
EXACT_LEXICAL_MATCH_WEIGHT = 3.0
#: 镜头向量轨有效时，无镜头且非精确命中的资产级退化命中降权系数。
WEAK_ASSET_FALLBACK_WEIGHT = 0.35
#: 镜头向量轨有效时，无向量命中、零镜头词面命中且非精确匹配的弱词面镜头降权系数。
WEAK_SHOT_LEXICAL_WEIGHT = 0.5
#: QIN-823：单库向量规模超过该阈值时，可平滑切换至两阶段检索（粗排 Top-200 + float32 精确重排）。
TWO_STAGE_VECTOR_THRESHOLD = 200_000
TWO_STAGE_COARSE_TOP_K = 200
#: Chinese-CLIP 单位向量 L2 距离阈值（1.265 对应余弦相似度 >= 0.20），过滤无关图片噪声。
DEFAULT_VISUAL_SEMANTIC_MAX_DISTANCE = 1.265
VISUAL_SEMANTIC_MAX_DISTANCE_ENV = "GW_VISUAL_SEARCH_MAX_DISTANCE"
#: QIN-823 资产列表双轨 RRF 融合参数（与精确文件名/标签有界保底）。
ASSET_HYBRID_RRF_K = 60
ASSET_EXACT_LEXICAL_BOOST = 0.05
ASSET_STRONG_LEXICAL_WEIGHT = 1.0
ASSET_WEAK_LEXICAL_WEIGHT = 0.4
ASSET_VISUAL_RRF_WEIGHT = 1.0


def compute_asset_hybrid_rrf_scores(
    lexical_tiers: Mapping[str, int],
    created_at_by_id: Mapping[str, str],
    semantic_hits: Mapping[str, Mapping[str, Any]],
) -> dict[str, float]:
    """计算素材库搜索框的字面轨 + 视觉语义轨双轨 RRF 融合分。

    - Tier 0（精确文件名/去扩展名/资产 ID/精确标签/精确内容标签）：``0.05 + 1/(60+lex_rank)``
    - Tier 1（文件名/资产 ID/标签/内容标签子串）：``1.0/(60+lex_rank)``
    - Tier 2（镜头标签/摘要/台词弱子串）：``0.4/(60+lex_rank)``
    - 视觉语义轨（去重并过阈值后按距离升序排名）：``1.0/(60+vec_rank)``
    """
    scores: dict[str, float] = {}
    if lexical_tiers:
        # 稳定排序：asset_id 升序 → created_at 降序 → tier 升序
        lex_ids = sorted(lexical_tiers.keys())
        lex_ids.sort(key=lambda aid: str(created_at_by_id.get(aid) or ""), reverse=True)
        lex_ids.sort(key=lambda aid: int(lexical_tiers[aid]))
        for lex_rank, aid in enumerate(lex_ids, start=1):
            tier = int(lexical_tiers[aid])
            if tier <= 0:
                lex_score = ASSET_EXACT_LEXICAL_BOOST + (
                    ASSET_STRONG_LEXICAL_WEIGHT / (ASSET_HYBRID_RRF_K + lex_rank)
                )
            elif tier == 1:
                lex_score = ASSET_STRONG_LEXICAL_WEIGHT / (ASSET_HYBRID_RRF_K + lex_rank)
            else:
                lex_score = ASSET_WEAK_LEXICAL_WEIGHT / (ASSET_HYBRID_RRF_K + lex_rank)
            scores[aid] = scores.get(aid, 0.0) + lex_score

    for aid, sem in semantic_hits.items():
        vec_rank = int(sem.get("rank") or 0)
        if vec_rank > 0:
            vec_score = ASSET_VISUAL_RRF_WEIGHT / (ASSET_HYBRID_RRF_K + vec_rank)
        else:
            vec_score = float(sem.get("rrf") or 0.0)
        scores[aid] = scores.get(aid, 0.0) + vec_score
    return scores


def resolve_visual_retrieval_strategy(vector_count: int) -> str:
    """根据当前单库向量规模选择检索策略。

    阶段 1（<= 20 万条）使用 float32 精确检索；超过 20 万条时返回两阶段粗排重排标识，
    供后续平滑接入 int8/二值粗排 Top-200 + float32 精确重排。
    """
    if int(vector_count or 0) > TWO_STAGE_VECTOR_THRESHOLD:
        return "two_stage_coarse_rerank"
    return "exact_float32"

_CJK_RANGES = "\u3400-\u4dbf\u4e00-\u9fff"
_TOKEN_SPLIT = re.compile(rf"[^0-9a-zA-Z{_CJK_RANGES}]+")
_CJK_CHAR = re.compile(rf"[{_CJK_RANGES}]")


def shot_query_tokens(query: str) -> tuple[str, ...]:
    """把查询切成镜头词面加权用的词元。

    中文没有空格分词，因此中文片段取二元组（单字片段保留单字）；拉丁片段
    取长度 ≥2 的整词。词元去重且保序，总数不超过 ``MAX_SHOT_QUERY_TOKENS``。
    """
    if not isinstance(query, str):
        raise ValueError("query 必须是字符串")
    tokens: list[str] = []
    seen: set[str] = set()

    def _push(token: str) -> None:
        if not token or token in seen or len(tokens) >= MAX_SHOT_QUERY_TOKENS:
            return
        seen.add(token)
        tokens.append(token)

    for chunk in _TOKEN_SPLIT.split(query.casefold()):
        if not chunk:
            continue
        if _CJK_CHAR.search(chunk):
            if len(chunk) == 1:
                _push(chunk)
            for index in range(len(chunk) - 1):
                _push(chunk[index : index + 2])
        elif len(chunk) >= 2:
            _push(chunk)
    return tuple(tokens)


def shot_lexical_hits(
    tokens: Sequence[str], *, tags: Sequence[str], summary: str
) -> int:
    """统计词元在镜头标签与摘要中的命中个数（大小写不敏感的子串命中）。"""
    haystack = " ".join(
        [str(tag) for tag in tags if isinstance(tag, str)] + [str(summary or "")]
    ).casefold()
    if not haystack:
        return 0
    return sum(1 for token in tokens if token and token in haystack)


def _finite_seconds(value: Any) -> float | None:
    if isinstance(value, bool) or not isinstance(value, (int, float)):
        return None
    try:
        seconds = float(value)
    except (TypeError, ValueError, OverflowError):
        return None
    return seconds if math.isfinite(seconds) else None


def normalize_shot_records(segments: Any) -> list[dict[str, Any]]:
    """把登记的镜头段落收敛成可检索镜头行（与 MVP1-T1 索引契约同序）。

    只保留起止时间戳合法的段落，序号按收敛后顺序从 0 连续编号；非法段落
    直接跳过，不伪造缺省时间戳，也不改变源数据。
    """
    if not isinstance(segments, (list, tuple)):
        return []
    records: list[dict[str, Any]] = []
    for segment in segments:
        if not isinstance(segment, Mapping):
            continue
        start_sec = _finite_seconds(segment.get("start_sec"))
        end_sec = _finite_seconds(segment.get("end_sec"))
        if start_sec is None or end_sec is None:
            continue
        if start_sec < 0 or end_sec <= start_sec:
            continue
        raw_tags = segment.get("tags")
        tags = [
            tag.strip() for tag in raw_tags if isinstance(tag, str) and tag.strip()
        ] if isinstance(raw_tags, (list, tuple)) else []
        records.append(
            {
                "shot_index": len(records),
                "start_sec": start_sec,
                "end_sec": end_sec,
                "tags": tuple(tags),
                "summary": str(segment.get("summary") or "").strip(),
                "content_hash": (
                    str(segment["content_hash"])
                    if isinstance(segment.get("content_hash"), str)
                    else None
                ),
            }
        )
    return records


@dataclass(frozen=True, slots=True)
class ShotSearchHit:
    """一条镜头级（或无可下钻镜头时的资产级）检索命中。

    ``granularity`` 为 ``shot`` 时 ``start_sec``/``end_sec`` 必有值，前端据此
    把播放器跳到命中时间戳；为 ``asset`` 时表示该资产没有登记镜头，只能整条打开。
    """

    asset_id: str
    granularity: str
    score: float
    asset_score: float
    shot_index: int | None
    start_sec: float | None
    end_sec: float | None
    lexical_hits: int
    tags: tuple[str, ...]
    summary: str
    content_hash: str | None
    vector_distance: float | None = None
    embedding: tuple[float, ...] = ()


@dataclass(frozen=True, slots=True)
class ShotSearchResults:
    """镜头级检索结果集与向量轨降级状态。"""

    hits: tuple[ShotSearchHit, ...]
    vector_track_degraded: bool


@dataclass(frozen=True, slots=True)
class HybridSearchResult:
    """一条去重后的混合检索结果及来源轨道排名。"""

    asset_id: str
    score: float
    lexical_score: float | None
    vector_distance: float | None
    lexical_rank: int | None
    vector_rank: int | None
    vector_track_degraded: bool


class HybridSearchResults(list[HybridSearchResult]):
    """兼容列表操作的结果集合，并保留空结果上的轨道降级状态。"""

    __slots__ = ("vector_track_degraded",)

    def __init__(
        self,
        results: Sequence[HybridSearchResult],
        *,
        vector_track_degraded: bool,
    ) -> None:
        super().__init__(results)
        self.vector_track_degraded = vector_track_degraded

    @overload
    def __getitem__(self, index: int) -> HybridSearchResult: ...

    @overload
    def __getitem__(self, index: slice) -> HybridSearchResults: ...

    def __getitem__(
        self, index: int | slice
    ) -> HybridSearchResult | HybridSearchResults:
        if isinstance(index, slice):
            sliced: list[HybridSearchResult] = super().__getitem__(index)
            return HybridSearchResults(
                sliced, vector_track_degraded=self.vector_track_degraded
            )
        return super().__getitem__(index)


@dataclass(slots=True)
class _Candidate:
    asset_id: str
    score: float = 0.0
    lexical_score: float | None = None
    vector_distance: float | None = None
    lexical_rank: int | None = None
    vector_rank: int | None = None


def _positive_int(value: int, name: str) -> int:
    if isinstance(value, bool) or not isinstance(value, int) or value < 1:
        raise ValueError(f"{name} 必须是正整数")
    return value


def _bounded_search_limit(value: int, name: str) -> int:
    if (
        isinstance(value, bool)
        or not isinstance(value, int)
        or not 1 <= value <= MAX_SEARCH_LIMIT
    ):
        raise ValueError(f"{name} 必须在 1 到 {MAX_SEARCH_LIMIT} 之间")
    return value


class HybridAssetSearcher:
    """按 reciprocal rank fusion 合并关键词与向量召回。"""

    def __init__(self, engine: SQLiteVecEngine, *, rrf_k: int = 60) -> None:
        self.engine = engine
        self.rrf_k = _positive_int(rrf_k, "rrf_k")
        #: 最近一次检索的分阶段耗时（毫秒；QIN-616b 阶段0，纯观测字段）。
        #: 键：fts_ms / docvec_ms（``search``）与 shotvec_ms / hydrate_ms
        #: （``search_shots``）。未执行的阶段不写键；不参与任何检索行为。
        self.last_stage_timings: dict[str, float] = {}

    def search(
        self,
        query: str,
        *,
        query_vector: Sequence[float] | None = None,
        limit: int = 20,
        candidate_limit: int | None = None,
        asset_filter: Callable[[str], bool] | None = None,
    ) -> HybridSearchResults:
        """合并两轨排名。

        limit/candidate_limit 不在 1~1000 时抛 ValueError；
        query 最长 4096 字符。任一轨暂时不可用时返回另一轨结果并标记向量降级。
        """
        limit = _bounded_search_limit(limit, "limit")
        if not isinstance(query, str):
            raise ValueError("query 必须是字符串")
        if len(query) > MAX_QUERY_LENGTH:
            raise ValueError(f"query 长度不得超过 {MAX_QUERY_LENGTH} 个字符")
        candidate_limit = _bounded_search_limit(
            candidate_limit
            if candidate_limit is not None
            else min(limit * 3, MAX_SEARCH_LIMIT),
            "candidate_limit",
        )

        self.last_stage_timings = {}
        candidates: dict[str, _Candidate] = {}
        lexical_rank = 0
        _stage_started = time.perf_counter()
        for match in self.engine.search_fts(query, limit=candidate_limit):
            if asset_filter is not None and not asset_filter(match.asset_id):
                continue
            lexical_rank += 1
            rank = lexical_rank
            candidate = candidates.setdefault(match.asset_id, _Candidate(match.asset_id))
            candidate.score += 1.0 / (self.rrf_k + rank)
            candidate.lexical_score = match.score
            candidate.lexical_rank = rank
        self.last_stage_timings["fts_ms"] = (
            time.perf_counter() - _stage_started
        ) * 1000.0

        vector_track_degraded = False
        if query_vector is not None:
            vector_rank = 0
            _stage_started = time.perf_counter()
            for match in self.engine.search_vectors(query_vector, limit=candidate_limit):
                if asset_filter is not None and not asset_filter(match.asset_id):
                    continue
                vector_rank += 1
                rank = vector_rank
                candidate = candidates.setdefault(match.asset_id, _Candidate(match.asset_id))
                candidate.score += 1.0 / (self.rrf_k + rank)
                candidate.vector_distance = match.distance
                candidate.vector_rank = rank
            self.last_stage_timings["docvec_ms"] = (
                time.perf_counter() - _stage_started
            ) * 1000.0
            vector_track_degraded = self.engine.last_vector_search_degraded

        ordered = sorted(candidates.values(), key=lambda item: (-item.score, item.asset_id))
        return HybridSearchResults(
            [
                HybridSearchResult(
                    asset_id=item.asset_id,
                    score=item.score,
                    lexical_score=item.lexical_score,
                    vector_distance=item.vector_distance,
                    lexical_rank=item.lexical_rank,
                    vector_rank=item.vector_rank,
                    vector_track_degraded=vector_track_degraded,
                )
                for item in ordered[:limit]
            ],
            vector_track_degraded=vector_track_degraded,
        )

    def search_shots(
        self,
        query: str,
        *,
        query_vector: Sequence[float] | None = None,
        limit: int = 20,
        candidate_limit: int | None = None,
        asset_limit: int | None = None,
        shot_provider: Callable[[str], Sequence[Mapping[str, Any]]] | None = None,
        shot_prefetch: Callable[[Sequence[str]], None] | None = None,
        extra_asset_ids: Sequence[str] = (),
        exact_asset_ids: Sequence[str] = (),
        asset_filter: Callable[[str], bool] | None = None,
    ) -> ShotSearchResults:
        """把资产级双轨召回下钻为镜头级命中。

        候选资产仍由 ``search`` 决定（因此关键词/向量轨、降级与限流口径完全
        一致），随后按 ``shot_provider`` 提供的登记镜头逐个计算词面命中数：
        命中越多加权越高（满额 ``SHOT_LEXICAL_BONUS_CAP`` 个）；未登记镜头的
        资产退化为一条 ``granularity=asset`` 命中，不伪造时间戳。

        ``asset_limit`` 未显式传入时默认与 ``candidate_limit`` 解耦独立于最终
        ``limit``，避免 ``limit=20`` 与 ``limit=50`` 前 20 条结果大幅漂移。
        当镜头向量轨有命中时，提升镜头向量 RRF 权重并对非精确匹配的弱词面
        资产/镜头降权，防止单个高频词撞车的静态图压死高相似纯视觉镜头；
        精确子串命中（``extra_asset_ids``）与带镜头词面命中的候选保持优先，
        确保精确文件名与关键词检索不回归。

        ``extra_asset_ids`` 用于补齐「镜头文本命中但资产文档未命中」的资产
        （检索文档只收资产级标签，镜头标签由注册表另行匹配）：向量轨未命中时
        这些候选仍以零分并入、靠镜头词面命中数在零分档内排序。
        """
        limit = _bounded_search_limit(limit, "limit")
        candidate_limit = min(
            MAX_SHOT_CANDIDATES,
            _bounded_search_limit(
                candidate_limit if candidate_limit is not None else MAX_SHOT_CANDIDATES,
                "candidate_limit",
            ),
        )
        asset_limit = _bounded_search_limit(
            asset_limit if asset_limit is not None else candidate_limit, "asset_limit"
        )
        self.last_stage_timings = {}
        asset_results = self.search(
            query,
            query_vector=query_vector,
            limit=asset_limit,
            candidate_limit=(
                candidate_limit
                if candidate_limit is not None
                else MAX_SEARCH_LIMIT if asset_filter is not None else None
            ),
            asset_filter=asset_filter,
        )
        shot_vector_matches = []
        if query_vector is not None and hasattr(self.engine, "search_shot_vectors"):
            _stage_started = time.perf_counter()
            shot_vector_matches = self.engine.search_shot_vectors(
                query_vector, limit=candidate_limit
            )
            self.last_stage_timings["shotvec_ms"] = (
                time.perf_counter() - _stage_started
            ) * 1000.0
        shot_vector_by_key = {
            (match.asset_id, match.shot_index): (rank, match)
            for rank, match in enumerate(shot_vector_matches, start=1)
        }
        has_shot_vectors = bool(shot_vector_matches)
        asset_result_by_id = {result.asset_id: result for result in asset_results}
        exact_lexical_ids: set[str] = {
            asset_id
            for asset_id in exact_asset_ids
            if isinstance(asset_id, str)
            and asset_id
            and (asset_filter is None or asset_filter(asset_id))
        }
        recalled: list[tuple[str, HybridSearchResult | None]] = []
        seen_ids: set[str] = set()

        def _append_recalled(asset_id: str) -> None:
            if (
                len(recalled) >= candidate_limit
                or not isinstance(asset_id, str)
                or not asset_id
                or asset_id in seen_ids
            ):
                return
            if asset_filter is not None and not asset_filter(asset_id):
                return
            seen_ids.add(asset_id)
            recalled.append((asset_id, asset_result_by_id.get(asset_id)))

        for asset_id in exact_asset_ids:
            _append_recalled(asset_id)
        if has_shot_vectors:
            for match in shot_vector_matches:
                _append_recalled(match.asset_id)
            for result in asset_results:
                _append_recalled(result.asset_id)
            for asset_id in extra_asset_ids:
                _append_recalled(asset_id)
        else:
            for result in asset_results:
                _append_recalled(result.asset_id)
            for asset_id in extra_asset_ids:
                _append_recalled(asset_id)
        tokens = shot_query_tokens(query)
        hits: list[ShotSearchHit] = []
        _hydrate_total = 0.0
        if shot_prefetch is not None and recalled:
            _prefetch_started = time.perf_counter()
            shot_prefetch([asset_id for asset_id, _ in recalled])
            _hydrate_total += time.perf_counter() - _prefetch_started
        for asset_id, asset_result in recalled:
            asset_score = asset_result.score if asset_result is not None else 0.0
            is_exact_lexical = asset_id in exact_lexical_ids
            if shot_provider is not None:
                _hydrate_started = time.perf_counter()
                records = normalize_shot_records(shot_provider(asset_id))
                _hydrate_total += time.perf_counter() - _hydrate_started
            else:
                records = []
            if not records:
                effective_score = asset_score
                if has_shot_vectors:
                    effective_score = (
                        asset_score * EXACT_LEXICAL_MATCH_WEIGHT
                        if is_exact_lexical
                        else asset_score * WEAK_ASSET_FALLBACK_WEIGHT
                    )
                hits.append(
                    ShotSearchHit(
                        asset_id=asset_id,
                        granularity="asset",
                        score=effective_score,
                        asset_score=asset_score,
                        shot_index=None,
                        start_sec=None,
                        end_sec=None,
                        lexical_hits=0,
                        tags=(),
                        summary="",
                        content_hash=None,
                    )
                )
                continue
            shot_hits_per_record = [
                shot_lexical_hits(
                    tokens, tags=record["tags"], summary=record["summary"]
                )
                for record in records
            ]
            any_shot_lexical_hit = any(count > 0 for count in shot_hits_per_record)
            for record, lexical_hits in zip(
                records, shot_hits_per_record, strict=True
            ):
                bonus = 1.0 + min(lexical_hits, SHOT_LEXICAL_BONUS_CAP) / (
                    SHOT_LEXICAL_BONUS_CAP
                )
                vector_match = shot_vector_by_key.get(
                    (asset_id, record["shot_index"])
                )
                vector_rank, vector = vector_match if vector_match else (None, None)
                base_asset_score = asset_score
                if has_shot_vectors:
                    if is_exact_lexical and (
                        lexical_hits > 0 or not any_shot_lexical_hit
                    ):
                        base_asset_score = asset_score * EXACT_LEXICAL_MATCH_WEIGHT
                    elif vector_rank is None and lexical_hits == 0:
                        base_asset_score = asset_score * WEAK_SHOT_LEXICAL_WEIGHT
                score = base_asset_score
                if vector_rank is not None:
                    score += SHOT_VECTOR_RRF_WEIGHT / (self.rrf_k + vector_rank)
                hits.append(
                    ShotSearchHit(
                        asset_id=asset_id,
                        granularity="shot",
                        score=score * bonus,
                        asset_score=asset_score,
                        shot_index=record["shot_index"],
                        start_sec=record["start_sec"],
                        end_sec=record["end_sec"],
                        lexical_hits=lexical_hits,
                        tags=record["tags"],
                        summary=record["summary"],
                        content_hash=record["content_hash"],
                        vector_distance=vector.distance if vector is not None else None,
                        embedding=vector.embedding if vector is not None else (),
                    )
                )
        hits.sort(
            key=lambda hit: (
                -hit.score,
                # 零分档（镜头文本命中但资产文档未命中）内按镜头词面命中数排序，
                # 保证命中的镜头仍排在同资产其他镜头之前。
                -hit.lexical_hits,
                hit.asset_id,
                -1 if hit.shot_index is None else hit.shot_index,
            )
        )
        hits = _fold_adjacent_visual_duplicates(hits[:candidate_limit])
        hits = _mmr_rank_shots(hits, limit)
        shot_vector_degraded = bool(
            getattr(self.engine, "last_shot_vector_search_degraded", False)
        )
        self.last_stage_timings["hydrate_ms"] = _hydrate_total * 1000.0
        return ShotSearchResults(
            hits=tuple(hits),
            vector_track_degraded=(
                asset_results.vector_track_degraded or shot_vector_degraded
            ),
        )


_MUL = operator.mul


def _cosine_similarity(left: Sequence[float], right: Sequence[float]) -> float:
    if not left or len(left) != len(right):
        return 0.0
    dot = sum(map(_MUL, left, right))
    left_norm = math.sqrt(sum(map(_MUL, left, left)))
    right_norm = math.sqrt(sum(map(_MUL, right, right)))
    if left_norm <= 0 or right_norm <= 0:
        return 0.0
    return max(-1.0, min(1.0, dot / (left_norm * right_norm)))


def _fold_adjacent_visual_duplicates(
    hits: Sequence[ShotSearchHit],
) -> list[ShotSearchHit]:
    """同资产相邻镜头视觉余弦相似度达到 0.90 时保留融合分更高者。"""
    kept: list[ShotSearchHit] = []
    for hit in hits:
        duplicate_index = next(
            (
                index
                for index, prior in enumerate(kept)
                if hit.granularity == prior.granularity == "shot"
                and hit.asset_id == prior.asset_id
                and hit.shot_index is not None
                and prior.shot_index is not None
                and abs(hit.shot_index - prior.shot_index) == 1
                and _cosine_similarity(hit.embedding, prior.embedding) >= 0.90
            ),
            None,
        )
        if duplicate_index is None:
            kept.append(hit)
    return kept


def _mmr_key(
    hit: ShotSearchHit, penalty: float, maximum: float, weight: float
) -> tuple[float, float, int]:
    """MMR 选择键：与旧版 lambda 逐项同构——(加权相关 − 惩罚项, 原分数, 镜头序平手)。"""
    return (
        weight * (hit.score / maximum) - (1.0 - weight) * penalty,
        hit.score,
        -1 if hit.shot_index is None else -hit.shot_index,
    )


def _mmr_rank_shots(
    hits: Sequence[ShotSearchHit], limit: int, *, weight: float = SHOT_MMR_LAMBDA
) -> list[ShotSearchHit]:
    """以融合相关性为主、与已选镜头的最大余弦相似度为惩罚执行 MMR。

    QIN-616f（Issue #935）性能返工：旧版每轮为每个候选重建生成器、对全部已选
    镜头重算 ``_cosine_similarity``，总代价 O(轮数×候选数×已选数×维度)。本版
    改为「选中即增量归并惩罚」：每选中一个镜头，只对剩余候选各算一次余弦并取
    大者并入该候选惩罚值；选择决策仍逐项计算与旧版完全相同的键（``_mmr_key``
    与旧 lambda 同构，含相同平手规则）。``_cosine_similarity`` 是纯函数，同一
    参数对增量归并与全量重算得到的浮点值逐位相同，``max`` 对浮点集合精确取
    大，因此惩罚值、键值与最终顺序和旧版逐位一致——等价性契约见
    tests/contracts/assets/test_qin_616f_mmr_equivalence.py。
    """
    if not hits:
        return []
    maximum = max(hit.score for hit in hits) or 1.0
    remaining = list(hits)
    penalties: list[float] = [0.0] * len(remaining)
    selected: list[ShotSearchHit] = []
    while remaining and len(selected) < limit:
        best_index = 0
        best_key = _mmr_key(remaining[0], penalties[0], maximum, weight)
        for index in range(1, len(remaining)):
            key = _mmr_key(remaining[index], penalties[index], maximum, weight)
            if key > best_key:
                best_index = index
                best_key = key
        selected.append(remaining[best_index])
        best_embedding = remaining[best_index].embedding
        del remaining[best_index]
        del penalties[best_index]
        if remaining and len(selected) < limit:
            for index, hit in enumerate(remaining):
                cosine = max(0.0, _cosine_similarity(hit.embedding, best_embedding))
                if cosine > penalties[index]:
                    penalties[index] = cosine
    return selected
