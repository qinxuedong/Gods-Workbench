"""QIN-616f（Issue #935）_mmr_rank_shots 等价性契约测试。

返工把 MMR 从「每轮对候选×已选全量重算余弦」（O(轮×候选×已选×维)）改为
「选中即增量归并惩罚」（O(轮×候选×维)）。本文件以基线提交 7462766 原样抄录
的参考实现为对照，验证三层契约：

1. 同一性等价：平手、重复/空/零/长度不齐向量、limit 与 weight 极值等边界下，
   新实现输出与基线为同一对象列表（同一性断言，非近似比较）；
2. 种子化随机模糊（50 组）逐位一致；
3. 复杂度契约：余弦调用次数 ≤ limit×E − limit(limit+1)/2（O(候选×轮)），
   且严格低于基线解析计数 Σ(E−k)·k。

``_baseline_mmr_reference`` 逐字抄自 7462766 的 hybrid_search.py
``_mmr_rank_shots``（仅改函数名与本 docstring），函数体一行勿动；任何人改动
``_mmr_rank_shots`` 后本文件必须仍然全绿，否则即语义回归。
"""

from __future__ import annotations

import random
from collections.abc import Sequence

import pytest

import gw.asset_registry.hybrid_search as hybrid
from gw.asset_registry.hybrid_search import (
    SHOT_MMR_LAMBDA,
    ShotSearchHit,
    _cosine_similarity,
    _mmr_rank_shots,
)


def _baseline_mmr_reference(
    hits: Sequence[ShotSearchHit], limit: int, *, weight: float = SHOT_MMR_LAMBDA
) -> list[ShotSearchHit]:
    """基线参考实现：逐字抄自 7462766，仅改函数名，函数体勿动。"""
    if not hits:
        return []
    maximum = max(hit.score for hit in hits) or 1.0
    remaining = list(hits)
    selected: list[ShotSearchHit] = []
    while remaining and len(selected) < limit:
        best = max(
            remaining,
            key=lambda hit: (
                weight * (hit.score / maximum)
                - (1.0 - weight)
                * max(
                    (
                        max(0.0, _cosine_similarity(hit.embedding, prior.embedding))
                        for prior in selected
                    ),
                    default=0.0,
                ),
                hit.score,
                -1 if hit.shot_index is None else -hit.shot_index,
            ),
        )
        selected.append(best)
        remaining.remove(best)
    return selected


def _hit(
    index: int, score: float, embedding: tuple[float, ...], shot_index: int | None
) -> ShotSearchHit:
    """构造测试命中；asset_id 含序号，可作同一性比较锚点。"""
    return ShotSearchHit(
        asset_id=f"asset-{index}",
        granularity="shot",
        score=score,
        asset_score=score,
        shot_index=shot_index,
        start_sec=0.0,
        end_sec=1.0,
        lexical_hits=index,
        tags=(f"tag-{index}",),
        summary=f"summary-{index}",
        content_hash=None,
        embedding=embedding,
    )


def _ids(hits: list[ShotSearchHit]) -> list[str]:
    return [hit.asset_id for hit in hits]


def test_mmr_empty_limit_and_single() -> None:
    """空命中、limit ≤ 0、单命中：与基线行为逐项一致。"""
    assert _mmr_rank_shots([], 5) == []
    assert _baseline_mmr_reference([], 5) == []
    single = [_hit(0, 2.0, (1.0, 0.0), 0)]
    assert _ids(_mmr_rank_shots(single, 5)) == ["asset-0"]
    assert _ids(_baseline_mmr_reference(single, 5)) == ["asset-0"]
    assert _mmr_rank_shots(single, 0) == []
    assert _mmr_rank_shots(single, -1) == []
    assert _baseline_mmr_reference(single, 0) == []
    assert _baseline_mmr_reference(single, -1) == []


def test_mmr_all_ties_follow_input_order() -> None:
    """全平手场景（同分、同嵌入）：两版都按候选输入顺序输出。"""
    emb = (0.6, 0.8)
    hits = [_hit(i, 3.0, emb, i % 3) for i in range(8)]
    expected = _baseline_mmr_reference(hits, 4)
    actual = _mmr_rank_shots(hits, 4)
    assert _ids(actual) == _ids(expected)
    assert all(a is b for a, b in zip(actual, expected, strict=True))


def test_mmr_weight_extremes_match_baseline() -> None:
    """weight=0（纯多样性）与 weight=1（纯相关性）极值下与基线一致。"""
    rng = random.Random(7)  # noqa: S311 - 固定种子保证模糊样本可复现。
    hits = [
        _hit(i, float(i % 4), tuple(rng.uniform(-1.0, 1.0) for _ in range(4)), i)
        for i in range(12)
    ]
    for weight in (0.0, 1.0):
        expected = _baseline_mmr_reference(hits, 5, weight=weight)
        actual = _mmr_rank_shots(hits, 5, weight=weight)
        assert _ids(actual) == _ids(expected)
        assert all(a is b for a, b in zip(actual, expected, strict=True))


@pytest.mark.parametrize("seed", range(50))
def test_mmr_matches_baseline_under_fuzz(seed: int) -> None:
    """种子化模糊：随机分数（高频平手）、向量（含空/零/重复/长度不齐）、limit、weight。"""
    rng = random.Random(seed)  # noqa: S311 - 种子化参数模糊，逐种子可复现。
    n = rng.randint(1, 30)
    dim = rng.randint(1, 6)
    hits: list[ShotSearchHit] = []
    for i in range(n):
        style = rng.random()
        if style < 0.15:
            embedding: tuple[float, ...] = ()
        elif style < 0.30:
            embedding = tuple(0.0 for _ in range(dim))
        elif style < 0.45 and hits:
            embedding = rng.choice(hits).embedding
        else:
            embedding = tuple(rng.uniform(-1.0, 1.0) for _ in range(dim))
        if style > 0.90:
            embedding = embedding + (0.5,)
        if rng.random() < 0.4:
            score = 3.0
        else:
            score = round(rng.uniform(-2.0, 5.0), 3)
        shot_index = rng.choice([None, i % 5, -i, i])
        hits.append(_hit(i, score, embedding, shot_index))
    limit = rng.choice([0, 1, 2, 5, n, n + 3, -1])
    weight = rng.choice([0.0, 0.3, SHOT_MMR_LAMBDA, 1.0])
    expected = _baseline_mmr_reference(hits, limit, weight=weight)
    actual = _mmr_rank_shots(hits, limit, weight=weight)
    assert len(actual) == len(expected)
    assert all(a is b for a, b in zip(actual, expected, strict=True))


def test_mmr_cosine_call_count_meets_complexity_contract(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """复杂度契约：E=60、limit=20 时新实现余弦调用 ≤ 990 = limit×E − limit(limit+1)/2。

    基线解析计数为 Σ_{k=0}^{limit−1}(E−k)·k = 8,930（每轮对候选×已选重算）；
    新版增量归并每轮至多一遍剩余候选，且跳过不再产生选择的末轮更新。
    """
    candidates, limit = 60, 20
    rng = random.Random(20261213)  # noqa: S311 - 固定种子保证调用计数可复现。
    hits = [
        _hit(i, float(i % 7), tuple(rng.uniform(-1.0, 1.0) for _ in range(8)), i % 13)
        for i in range(candidates)
    ]
    baseline_count = sum((candidates - k) * k for k in range(limit))
    assert baseline_count == 8930  # 解析计数自证
    calls = 0
    real = hybrid._cosine_similarity

    def counting(left: Sequence[float], right: Sequence[float]) -> float:
        nonlocal calls
        calls += 1
        return real(left, right)

    monkeypatch.setattr(hybrid, "_cosine_similarity", counting)
    _mmr_rank_shots(hits, limit)
    assert calls <= limit * candidates - limit * (limit + 1) // 2  # 990
    assert calls < baseline_count
