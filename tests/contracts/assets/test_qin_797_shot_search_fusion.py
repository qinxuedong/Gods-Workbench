"""QIN-797（GitHub #1148）：镜头级双轨检索融合排序、asset_limit 解耦与批量预取/分块词面回归测试。"""

from __future__ import annotations

from pathlib import Path

import pytest

from gw.asset_registry import repository as repo
from gw.asset_registry.hybrid_search import (
    EXACT_LEXICAL_MATCH_WEIGHT,
    MAX_SHOT_CANDIDATES,
    SHOT_VECTOR_RRF_WEIGHT,
    WEAK_ASSET_FALLBACK_WEIGHT,
    HybridAssetSearcher,
)
from gw.core.sqlite_vec_engine import FTSMatch, ShotVectorMatch, SQLiteVecEngine


class _DualTrackStubEngine:
    """可控双轨引擎替身：分别提供 FTS 资产命中与镜头向量命中。"""

    def __init__(
        self,
        fts_matches: list[FTSMatch],
        shot_vectors: list[ShotVectorMatch] | None = None,
    ) -> None:
        self._fts_matches = fts_matches
        self._shot_vectors = shot_vectors or []
        self.last_vector_search_degraded = False
        self.last_shot_vector_search_degraded = False
        self.fts_limits: list[int] = []
        self.shot_vector_limits: list[int] = []

    def search_fts(self, query: str, *, limit: int) -> list[FTSMatch]:
        self.fts_limits.append(limit)
        return list(self._fts_matches)[:limit]

    def search_vectors(self, query_vector, *, limit: int):  # noqa: ANN001
        return []

    def search_shot_vectors(self, query_vector, *, limit: int) -> list[ShotVectorMatch]:  # noqa: ANN001
        self.shot_vector_limits.append(limit)
        return list(self._shot_vectors)[:limit]


def test_visual_vector_shots_beat_weak_lexical_static_assets_under_mmr():
    """纯视觉描述下，仅文件名沾边的无镜头静态图不得压死高相似纯视觉镜头（含 MMR）。"""
    # 20 张文件名含「绿色」的静态图占据 FTS 前 20；5 个纯视觉镜头无 FTS 命中，
    # 且彼此向量余弦相似度较高（会触发 MMR 惩罚），模拟 B4 典型坏例。
    fts = [FTSMatch(asset_id=f"img_green_{i:02d}", score=10.0 - i * 0.1) for i in range(20)]
    shot_vectors = [
        ShotVectorMatch("vid_magic_1", 0, 0.0, 4.0, 0.96, (1.0, 0.0, 0.0)),
        ShotVectorMatch("vid_magic_2", 0, 0.0, 4.0, 0.97, (0.95, 0.31, 0.0)),
        ShotVectorMatch("vid_magic_3", 0, 0.0, 4.0, 0.98, (0.90, 0.43, 0.0)),
        ShotVectorMatch("vid_magic_target", 0, 0.0, 4.0, 0.99, (0.85, 0.52, 0.0)),
        ShotVectorMatch("vid_magic_5", 0, 0.0, 4.0, 1.00, (0.80, 0.60, 0.0)),
    ]
    segments = {
        m.asset_id: [{"start_sec": 0.0, "end_sec": 4.0, "tags": [], "summary": ""}]
        for m in shot_vectors
    }
    searcher = HybridAssetSearcher(_DualTrackStubEngine(fts, shot_vectors))
    results = searcher.search_shots(
        "暗背景中一道翠绿色电光横向迸发并扩散",
        query_vector=[1.0, 0.0, 0.0],
        limit=10,
        shot_provider=lambda aid: segments.get(aid, []),
    )

    top5_ids = [hit.asset_id for hit in results.hits[:5]]
    assert set(top5_ids) == {m.asset_id for m in shot_vectors}
    assert all(hit.granularity == "shot" for hit in results.hits[:5])
    # 静态图仍可作为补位保留在后面，但不能挤进纯视觉高分镜头前列。
    asset_hits = [hit for hit in results.hits if hit.granularity == "asset"]
    assert asset_hits
    assert asset_hits[0].score == pytest.approx(
        asset_hits[0].asset_score * WEAK_ASSET_FALLBACK_WEIGHT
    )
    assert results.hits[0].score == pytest.approx(SHOT_VECTOR_RRF_WEIGHT / 61.0)


def test_weak_lexical_video_without_vector_or_shot_tags_does_not_crush_visual_shots():
    """无镜头词面命中、无向量命中的弱词面视频同样不得压死高相似纯视觉镜头。"""
    fts = [FTSMatch(asset_id="vid_noise_splash", score=12.0)]
    shot_vectors = [
        ShotVectorMatch("vid_sparks_1", 0, 0.0, 3.0, 0.95, (1.0, 0.0)),
        ShotVectorMatch("vid_sparks_target", 0, 0.0, 3.0, 0.97, (0.92, 0.39)),
    ]
    segments = {
        "vid_noise_splash": [{"start_sec": 0.0, "end_sec": 5.0, "tags": [], "summary": ""}],
        "vid_sparks_1": [{"start_sec": 0.0, "end_sec": 3.0, "tags": [], "summary": ""}],
        "vid_sparks_target": [{"start_sec": 0.0, "end_sec": 3.0, "tags": [], "summary": ""}],
    }
    results = HybridAssetSearcher(_DualTrackStubEngine(fts, shot_vectors)).search_shots(
        "黑暗中迸发的橙黄色火花与碎屑四散飞溅",
        query_vector=[1.0, 0.0],
        limit=5,
        shot_provider=lambda aid: segments.get(aid, []),
    )
    assert [hit.asset_id for hit in results.hits[:2]] == ["vid_sparks_1", "vid_sparks_target"]
    assert results.hits[2].asset_id == "vid_noise_splash"


def test_exact_keyword_and_filename_match_stays_top_when_shot_vectors_active():
    """精确文件名/关键词命中（extra_asset_ids）在镜头向量轨开启时仍稳居首位（A4 不回归）。"""
    fts = [
        FTSMatch(asset_id="img_other", score=15.0),
        FTSMatch(asset_id="img_exact", score=14.0),
    ]
    shot_vectors = [
        ShotVectorMatch("vid_random_1", 0, 0.0, 3.0, 1.10, (1.0, 0.0)),
    ]
    segments = {
        "vid_random_1": [{"start_sec": 0.0, "end_sec": 3.0, "tags": [], "summary": ""}],
    }
    results = HybridAssetSearcher(_DualTrackStubEngine(fts, shot_vectors)).search_shots(
        "角色参考.png",
        query_vector=[1.0, 0.0],
        limit=5,
        extra_asset_ids=("img_exact",),
        shot_provider=lambda aid: segments.get(aid, []),
    )
    assert results.hits[0].asset_id == "img_exact"
    assert results.hits[0].granularity == "asset"
    assert results.hits[0].score == pytest.approx(
        results.hits[0].asset_score * EXACT_LEXICAL_MATCH_WEIGHT
    )


def test_asset_limit_decoupled_from_limit_prevents_top20_drift():
    """未传 asset_limit 时解耦于最终 limit，limit=20 与 limit=50 的前 20 条完全一致。"""
    fts = [FTSMatch(asset_id=f"ast_{i:03d}", score=50.0 - i * 0.5) for i in range(60)]
    shot_vectors = [
        ShotVectorMatch(f"vid_{i:03d}", 0, 0.0, 2.0, 0.95 + i * 0.001, (1.0, 0.0))
        for i in range(25)
    ]
    segments = {
        f"ast_{i:03d}": (
            [{"start_sec": 0.0, "end_sec": 2.0, "tags": ["城市"], "summary": "航拍"}]
            if i == 35
            else []
        )
        for i in range(60)
    }
    for i in range(25):
        segments[f"vid_{i:03d}"] = [{"start_sec": 0.0, "end_sec": 2.0, "tags": [], "summary": ""}]

    engine_20 = _DualTrackStubEngine(fts, shot_vectors)
    res_20 = HybridAssetSearcher(engine_20).search_shots(
        "城市航拍",
        query_vector=[1.0, 0.0],
        limit=20,
        shot_provider=lambda aid: segments.get(aid, []),
    )
    engine_50 = _DualTrackStubEngine(fts, shot_vectors)
    res_50 = HybridAssetSearcher(engine_50).search_shots(
        "城市航拍",
        query_vector=[1.0, 0.0],
        limit=50,
        shot_provider=lambda aid: segments.get(aid, []),
    )

    assert engine_20.fts_limits == [MAX_SHOT_CANDIDATES]
    assert [(h.asset_id, h.shot_index, h.score) for h in res_20.hits] == [
        (h.asset_id, h.shot_index, h.score) for h in res_50.hits[:20]
    ]


def test_list_shot_hashes_by_assets_batches_queries_accurately(tmp_path: Path):
    """SQLiteVecEngine.list_shot_hashes_by_assets 批量返回与 list_shots 一致的哈希映射。"""
    db_path = tmp_path / "search.sqlite3"
    with SQLiteVecEngine(db_path, dimensions=4) as engine:
        engine.batch_upsert_shots(
            [
                {
                    "asset_id": "ast_a",
                    "root_id": "r1",
                    "shot_index": 0,
                    "start_sec": 0.0,
                    "end_sec": 2.0,
                    "content_hash": "a" * 64,
                },
                {
                    "asset_id": "ast_a",
                    "root_id": "r1",
                    "shot_index": 1,
                    "start_sec": 2.0,
                    "end_sec": 4.0,
                    "content_hash": "b" * 64,
                },
                {
                    "asset_id": "ast_b",
                    "root_id": "r1",
                    "shot_index": 0,
                    "start_sec": 0.0,
                    "end_sec": 5.0,
                    "content_hash": "c" * 64,
                },
            ]
        )
        batched = engine.list_shot_hashes_by_assets(["ast_a", "ast_b", "ast_missing", "ast_a"])
        assert batched == {
            "ast_a": {0: "a" * 64, 1: "b" * 64},
            "ast_b": {0: "c" * 64},
            "ast_missing": {},
        }
        assert engine.list_shot_hashes_by_assets([]) == {}


def test_keyword_recalled_asset_ids_chunked_block_skip_preserves_boundaries(monkeypatch):
    """分块词面跳过在多块规模下零假阳性（不跨字段拼出命中）且零假阴性。"""
    monkeypatch.setattr(repo, "_removed_root_ids_for_search", lambda: set())
    monkeypatch.setattr(repo, "mounted_asset_hidden_filter", lambda: (lambda _a: False))

    assets = {}
    # 构造超过单个 512 块的资产集，并验证跨字段边界（name="alpha" + tag="beta" 不得命中 "alphabeta"）。
    for idx in range(600):
        aid = f"ast_{idx:04d}"
        assets[aid] = {
            "asset_id": aid,
            "name": "alpha" if idx == 550 else f"clip_{idx:04d}.mp4",
            "tags": ["beta"] if idx == 550 else ["普通"],
            "archived": False,
            "hidden": False,
            "metadata": {
                "video_segments": (
                    [{"start_sec": 0.0, "end_sec": 2.0, "tags": ["电光"], "summary": "翠绿光束"}]
                    if idx == 580
                    else []
                )
            },
        }
    raw = {"assets": assets}

    assert repo.keyword_recalled_asset_ids(raw, "alphabeta", 20) == []
    assert repo.keyword_recalled_asset_ids(raw, "翠绿光束", 20) == ["ast_0580"]
    assert repo.keyword_recalled_asset_ids(raw, "完全不存在的画面描述句子", 20) == []
