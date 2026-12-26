"""QIN-797（GitHub #1148）：镜头级双轨检索融合排序、真实路由接线与性能回归测试。"""

from __future__ import annotations

import math
from pathlib import Path
from typing import Any

from fastapi.testclient import TestClient

from gw.api import routes_asset_registry
from gw.api.app import create_app
from gw.asset_registry import repository as repo
from gw.asset_registry.embedder import DEFAULT_MODEL_ID
from gw.asset_registry.hybrid_search import HybridAssetSearcher
from gw.core import storage
from gw.core.sqlite_vec_engine import (
    FTSMatch,
    ShotVectorMatch,
    SQLiteVecEngine,
)

AUTH = {"Authorization": "Bearer cleanroom-test", "X-User-Role": "editor"}
SHOT_API = "/api/asset-registry/search/shots"


def _unit_vec(axis: int, dim: int = 384) -> list[float]:
    vec = [0.0] * dim
    vec[axis % dim] = 1.0
    return vec


def _enable_stub_clip(monkeypatch: Any, query_vec: list[float]) -> None:
    """只替身外部 CLIP 文本编码与模型就绪检查，路由/仓储/SQLiteVecEngine 全走真实实现。"""
    monkeypatch.setattr(repo, "shot_vector_enabled", lambda: True)
    monkeypatch.setattr(
        routes_asset_registry,
        "_shot_vector_model_status",
        lambda: {"ready": True, "model_id": DEFAULT_MODEL_ID},
    )
    monkeypatch.setattr(
        routes_asset_registry,
        "_encode_shot_query",
        lambda _q, *, expected_model_version=None: list(query_vec),
    )


def _seed_shot_vectors(
    monkeypatch: Any,
    engine: SQLiteVecEngine,
    entries: list[tuple[str, int, float, float, str, list[float]]],
) -> None:
    """优先写入真实 sqlite-vec；CI 无 sqlite-vec 扩展时仅回退向量 KNN 读取，其余全走真实路由与 SQLite。"""
    if engine.vector_enabled:
        for asset_id, shot_index, _start_sec, _end_sec, chash, vec in entries:
            assert engine.replace_shot_embeddings(
                asset_id=asset_id,
                shot_index=shot_index,
                content_hash=chash,
                samples=[{"sample_index": 0, "sample_sec": 1.0, "embedding": vec}],
            )
        return

    def _l2_distance(left: list[float], right: list[float]) -> float:
        return math.sqrt(sum((a - b) ** 2 for a, b in zip(left, right, strict=True)))

    def _fallback_search(self, query_vector, *, limit: int = 20):  # noqa: ANN001
        q = [float(v) for v in query_vector]
        scored = [
            (
                _l2_distance(q, vec),
                ShotVectorMatch(
                    asset_id=aid,
                    shot_index=si,
                    start_sec=s_sec,
                    end_sec=e_sec,
                    distance=_l2_distance(q, vec),
                    embedding=tuple(vec),
                ),
            )
            for aid, si, s_sec, e_sec, _chash, vec in entries
        ]
        scored.sort(key=lambda pair: (pair[0], pair[1].asset_id, pair[1].shot_index))
        return [match for _, match in scored[:limit]]

    monkeypatch.setattr(SQLiteVecEngine, "shot_vector_count", lambda self: len(entries))
    monkeypatch.setattr(SQLiteVecEngine, "search_vectors", lambda self, _q, *, limit=20: [])
    monkeypatch.setattr(SQLiteVecEngine, "search_shot_vectors", _fallback_search)
    monkeypatch.setattr(
        routes_asset_registry,
        "_shot_vector_readiness",
        lambda **_kwargs: (True, None),
    )


def _import_asset(client: TestClient, payload: dict[str, Any]) -> str:
    resp = client.post(
        "/api/asset-registry/assets/import",
        headers=AUTH,
        json={"items": [payload]},
    )
    assert resp.status_code == 200, resp.text
    return resp.json()["asset_ids"][0]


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


# ---------------------------------------------------------------------------
# 真实 FastAPI 路由端到端测试（真实 TestClient + 真实仓储 + 真实 SQLiteVecEngine）
# ---------------------------------------------------------------------------


def test_route_unrelated_sibling_shot_never_outranks_visual_vector_shot(monkeypatch):
    """B1 回归护栏：泛子串召回资产的零词面兄弟镜头不得搭便车提权压过纯视觉向量目标镜头。"""
    qvec = _unit_vec(0)
    _enable_stub_clip(monkeypatch, qvec)
    client = TestClient(create_app())

    # 资产 T：纯视觉目标镜头（空标签、空摘要、lexical_hits=0），向量 rank 1。
    target_id = _import_asset(
        client,
        {
            "name": "pure_visual_target.mp4",
            "kind": "video",
            "frame_rate": 25.0,
            "duration": 6.0,
            "tags": [],
            "metadata": {
                "frame_rate": 25.0,
                "duration": 6.0,
                "video_segments": [
                    {"start_sec": 0.0, "end_sec": 6.0, "tags": [], "summary": ""}
                ],
            },
        },
    )
    # 资产 C：shot 0 含 "laser"（触发 FTS 与 keyword_recalled_asset_ids 泛子串召回），
    # shot 1 为完全无关会议内容（lexical_hits=0、无向量）。
    sibling_id = _import_asset(
        client,
        {
            "name": "studio_archive.mp4",
            "kind": "video",
            "frame_rate": 25.0,
            "duration": 12.0,
            "tags": ["laser"],
            "metadata": {
                "frame_rate": 25.0,
                "duration": 12.0,
                "video_segments": [
                    {
                        "start_sec": 0.0,
                        "end_sec": 6.0,
                        "tags": ["laser"],
                        "summary": "laser beam test",
                    },
                    {
                        "start_sec": 6.0,
                        "end_sec": 12.0,
                        "tags": ["meeting"],
                        "summary": "office whiteboard discussion",
                    },
                ],
            },
        },
    )

    db_path = storage.data_root() / repo.ASSET_SEARCH_INDEX_FILENAME
    db_path.parent.mkdir(parents=True, exist_ok=True)
    with SQLiteVecEngine(db_path) as engine:
        engine.set_index_metadata(
            model_id=DEFAULT_MODEL_ID,
            model_version="v1",
            dimensions=engine.dimensions,
            quantization="float32",
        )
        engine.batch_upsert_documents(
            [
                {
                    "asset_id": target_id,
                    "title": "pure_visual_target.mp4",
                    "content": "",
                    "tags": [],
                },
                {
                    "asset_id": sibling_id,
                    "title": "studio_archive.mp4",
                    "content": "laser beam test",
                    "tags": ["laser"],
                },
            ]
        )
        engine.batch_upsert_shots(
            [
                {
                    "asset_id": target_id,
                    "root_id": "r1",
                    "shot_index": 0,
                    "start_sec": 0.0,
                    "end_sec": 6.0,
                    "content_hash": "1" * 64,
                },
                {
                    "asset_id": sibling_id,
                    "root_id": "r1",
                    "shot_index": 0,
                    "start_sec": 0.0,
                    "end_sec": 6.0,
                    "content_hash": "2" * 64,
                },
                {
                    "asset_id": sibling_id,
                    "root_id": "r1",
                    "shot_index": 1,
                    "start_sec": 6.0,
                    "end_sec": 12.0,
                    "content_hash": "3" * 64,
                },
            ]
        )
        _seed_shot_vectors(
            monkeypatch,
            engine,
            [(target_id, 0, 0.0, 6.0, "1" * 64, qvec)],
        )

    resp = client.get(SHOT_API, params={"q": "laser", "limit": 20}, headers=AUTH)
    assert resp.status_code == 200, resp.text
    payload = resp.json()
    assert payload["vector_track_degraded"] is False
    items = payload["items"]
    keys = [(it["asset_id"], it["shot_index"]) for it in items]
    assert (target_id, 0) in keys
    assert (sibling_id, 1) in keys
    # 纯视觉向量目标镜头必须排在资产 C 的无关兄弟镜头之前。
    assert keys.index((target_id, 0)) < keys.index((sibling_id, 1))
    sibling_unrelated = next(
        it for it in items if (it["asset_id"], it["shot_index"]) == (sibling_id, 1)
    )
    target_hit = next(
        it for it in items if (it["asset_id"], it["shot_index"]) == (target_id, 0)
    )
    # 独立数值边界：无关兄弟镜头必须承受弱词面降权（< 0.010），不得被免除降权（~0.016）或 3x 提权（~0.049）。
    assert sibling_unrelated["score"] < 0.010
    assert target_hit["score"] > 0.035


def test_route_partial_filename_match_with_zero_shot_lexical_never_gets_exact_boost(
    monkeypatch,
):
    """M1 回归护栏（T-1）：非精确部分文件名沾词且全部分镜零词面时，路由 exact_asset_ids 不含该资产且纯视觉镜头胜出。"""
    qvec = _unit_vec(4)
    _enable_stub_clip(monkeypatch, qvec)
    client = TestClient(create_app())

    target_id = _import_asset(
        client,
        {
            "name": "pure_visual_target.mp4",
            "kind": "video",
            "frame_rate": 25.0,
            "duration": 6.0,
            "tags": [],
            "metadata": {
                "frame_rate": 25.0,
                "duration": 6.0,
                "video_segments": [
                    {"start_sec": 0.0, "end_sec": 6.0, "tags": [], "summary": ""}
                ],
            },
        },
    )
    partial_id = _import_asset(
        client,
        {
            "name": "laser_showreel_2024.mp4",
            "kind": "video",
            "frame_rate": 25.0,
            "duration": 12.0,
            "tags": ["laser"],
            "metadata": {
                "frame_rate": 25.0,
                "duration": 12.0,
                "video_segments": [
                    {"start_sec": 0.0, "end_sec": 6.0, "tags": [], "summary": ""},
                    {"start_sec": 6.0, "end_sec": 12.0, "tags": [], "summary": ""},
                ],
            },
        },
    )

    db_path = storage.data_root() / repo.ASSET_SEARCH_INDEX_FILENAME
    db_path.parent.mkdir(parents=True, exist_ok=True)
    with SQLiteVecEngine(db_path) as engine:
        engine.set_index_metadata(
            model_id=DEFAULT_MODEL_ID,
            model_version="v1",
            dimensions=engine.dimensions,
            quantization="float32",
        )
        engine.batch_upsert_documents(
            [
                {
                    "asset_id": target_id,
                    "title": "pure_visual_target.mp4",
                    "content": "",
                    "tags": [],
                },
                {
                    "asset_id": partial_id,
                    "title": "laser_showreel_2024.mp4",
                    "content": "laser showreel",
                    "tags": ["laser"],
                },
            ]
        )
        engine.batch_upsert_shots(
            [
                {
                    "asset_id": target_id,
                    "root_id": "r1",
                    "shot_index": 0,
                    "start_sec": 0.0,
                    "end_sec": 6.0,
                    "content_hash": "a" * 64,
                },
                {
                    "asset_id": partial_id,
                    "root_id": "r1",
                    "shot_index": 0,
                    "start_sec": 0.0,
                    "end_sec": 6.0,
                    "content_hash": "b" * 64,
                },
                {
                    "asset_id": partial_id,
                    "root_id": "r1",
                    "shot_index": 1,
                    "start_sec": 6.0,
                    "end_sec": 12.0,
                    "content_hash": "c" * 64,
                },
            ]
        )
        _seed_shot_vectors(
            monkeypatch,
            engine,
            [(target_id, 0, 0.0, 6.0, "a" * 64, qvec)],
        )

    # 直接锁定 _exact_lexical_assets 精确等值边界：子串沾词必须为空，完整名/主名/ID 严格相等才命中。
    raw_snapshot = repo.readonly_registry_snapshot()
    assert (
        routes_asset_registry._exact_lexical_assets(
            "laser", [partial_id], raw=raw_snapshot
        )
        == []
    )
    assert routes_asset_registry._exact_lexical_assets(
        "laser_showreel_2024", [partial_id], raw=raw_snapshot
    ) == [partial_id]
    assert routes_asset_registry._exact_lexical_assets(
        "laser_showreel_2024.mp4", [partial_id], raw=raw_snapshot
    ) == [partial_id]
    assert routes_asset_registry._exact_lexical_assets(
        partial_id, [partial_id], raw=raw_snapshot
    ) == [partial_id]

    # Spy 锁定路由传入 HybridAssetSearcher.search_shots 的 exact_asset_ids 不含部分子串资产。
    captured_exact_args: list[tuple[str, ...]] = []
    orig_search_shots = HybridAssetSearcher.search_shots

    def _spy_search_shots(self, *args, **kwargs):  # noqa: ANN001
        captured_exact_args.append(tuple(kwargs.get("exact_asset_ids") or ()))
        return orig_search_shots(self, *args, **kwargs)

    monkeypatch.setattr(HybridAssetSearcher, "search_shots", _spy_search_shots)

    resp = client.get(SHOT_API, params={"q": "laser", "limit": 20}, headers=AUTH)
    assert resp.status_code == 200, resp.text
    payload = resp.json()
    assert payload["vector_track_degraded"] is False
    assert len(captured_exact_args) == 1
    assert partial_id not in captured_exact_args[0]

    items = payload["items"]
    keys = [(it["asset_id"], it["shot_index"]) for it in items]
    assert (target_id, 0) in keys
    assert (partial_id, 0) in keys
    assert (partial_id, 1) in keys
    assert keys.index((target_id, 0)) < keys.index((partial_id, 0))
    assert keys.index((target_id, 0)) < keys.index((partial_id, 1))
    target_hit = next(
        it for it in items if (it["asset_id"], it["shot_index"]) == (target_id, 0)
    )
    assert target_hit["score"] > 0.035
    for shot_idx in (0, 1):
        partial_shot = next(
            it
            for it in items
            if (it["asset_id"], it["shot_index"]) == (partial_id, shot_idx)
        )
        assert partial_shot["score"] < 0.010


def test_route_exact_filename_asset_demotes_zero_lexical_sibling_shot_when_another_shot_hits(
    monkeypatch,
):
    """M2 回归护栏（T-2）：精确文件名资产若已有词面命中分镜，同资产零词面旁系分镜不得享精确提权。"""
    qvec = _unit_vec(5)
    _enable_stub_clip(monkeypatch, qvec)
    client = TestClient(create_app())

    target_id = _import_asset(
        client,
        {
            "name": "pure_visual_target.mp4",
            "kind": "video",
            "frame_rate": 25.0,
            "duration": 6.0,
            "tags": [],
            "metadata": {
                "frame_rate": 25.0,
                "duration": 6.0,
                "video_segments": [
                    {"start_sec": 0.0, "end_sec": 6.0, "tags": [], "summary": ""}
                ],
            },
        },
    )
    exact_id = _import_asset(
        client,
        {
            "name": "studio_archive.mp4",
            "kind": "video",
            "frame_rate": 25.0,
            "duration": 12.0,
            "tags": ["studio_archive"],
            "metadata": {
                "frame_rate": 25.0,
                "duration": 12.0,
                "video_segments": [
                    {
                        "start_sec": 0.0,
                        "end_sec": 6.0,
                        "tags": ["studio_archive"],
                        "summary": "studio archive main clip",
                    },
                    {
                        "start_sec": 6.0,
                        "end_sec": 12.0,
                        "tags": ["meeting"],
                        "summary": "office whiteboard discussion",
                    },
                ],
            },
        },
    )

    db_path = storage.data_root() / repo.ASSET_SEARCH_INDEX_FILENAME
    db_path.parent.mkdir(parents=True, exist_ok=True)
    with SQLiteVecEngine(db_path) as engine:
        engine.set_index_metadata(
            model_id=DEFAULT_MODEL_ID,
            model_version="v1",
            dimensions=engine.dimensions,
            quantization="float32",
        )
        engine.batch_upsert_documents(
            [
                {
                    "asset_id": target_id,
                    "title": "pure_visual_target.mp4",
                    "content": "",
                    "tags": [],
                },
                {
                    "asset_id": exact_id,
                    "title": "studio_archive.mp4",
                    "content": "studio archive main clip",
                    "tags": ["studio_archive"],
                },
            ]
        )
        engine.batch_upsert_shots(
            [
                {
                    "asset_id": target_id,
                    "root_id": "r1",
                    "shot_index": 0,
                    "start_sec": 0.0,
                    "end_sec": 6.0,
                    "content_hash": "d" * 64,
                },
                {
                    "asset_id": exact_id,
                    "root_id": "r1",
                    "shot_index": 0,
                    "start_sec": 0.0,
                    "end_sec": 6.0,
                    "content_hash": "e" * 64,
                },
                {
                    "asset_id": exact_id,
                    "root_id": "r1",
                    "shot_index": 1,
                    "start_sec": 6.0,
                    "end_sec": 12.0,
                    "content_hash": "f" * 64,
                },
            ]
        )
        _seed_shot_vectors(
            monkeypatch,
            engine,
            [(target_id, 0, 0.0, 6.0, "d" * 64, qvec)],
        )

    resp = client.get(
        SHOT_API, params={"q": "studio_archive", "limit": 20}, headers=AUTH
    )
    assert resp.status_code == 200, resp.text
    payload = resp.json()
    assert payload["vector_track_degraded"] is False
    items = payload["items"]
    keys = [(it["asset_id"], it["shot_index"]) for it in items]
    assert keys[0] == (exact_id, 0)
    assert (target_id, 0) in keys
    assert (exact_id, 1) in keys
    assert keys.index((target_id, 0)) < keys.index((exact_id, 1))

    exact_hit_shot = items[0]
    target_hit = next(
        it for it in items if (it["asset_id"], it["shot_index"]) == (target_id, 0)
    )
    unrelated_sibling = next(
        it for it in items if (it["asset_id"], it["shot_index"]) == (exact_id, 1)
    )
    assert exact_hit_shot["score"] > 0.055
    assert target_hit["score"] > 0.035
    assert unrelated_sibling["score"] < 0.010


def test_route_exact_filename_with_all_shots_zero_lexical_keeps_exact_boost(
    monkeypatch,
):
    """M4 回归护栏（T-3）：精确文件名资产全部分镜零词面命中时（not any_shot_lexical_hit）仍保留精确提权。"""
    qvec = _unit_vec(9)
    _enable_stub_clip(monkeypatch, qvec)
    client = TestClient(create_app())

    exact_id = _import_asset(
        client,
        {
            "name": "QLZPineScript0042.mp4",
            "kind": "video",
            "frame_rate": 25.0,
            "duration": 10.0,
            "tags": [],
            "metadata": {
                "frame_rate": 25.0,
                "duration": 10.0,
                "video_segments": [
                    {
                        "start_sec": 0.0,
                        "end_sec": 5.0,
                        "tags": ["weekly", "meeting"],
                        "summary": "office whiteboard notes",
                    },
                    {
                        "start_sec": 5.0,
                        "end_sec": 10.0,
                        "tags": ["planning"],
                        "summary": "budget review discussion",
                    },
                ],
            },
        },
    )
    target_id = _import_asset(
        client,
        {
            "name": "visual_zzz_sample.mov",
            "kind": "video",
            "frame_rate": 25.0,
            "duration": 6.0,
            "tags": [],
            "metadata": {
                "frame_rate": 25.0,
                "duration": 6.0,
                "video_segments": [
                    {"start_sec": 0.0, "end_sec": 3.0, "tags": [], "summary": ""},
                    {"start_sec": 3.0, "end_sec": 6.0, "tags": [], "summary": ""},
                ],
            },
        },
    )

    db_path = storage.data_root() / repo.ASSET_SEARCH_INDEX_FILENAME
    db_path.parent.mkdir(parents=True, exist_ok=True)
    with SQLiteVecEngine(db_path) as engine:
        engine.set_index_metadata(
            model_id=DEFAULT_MODEL_ID,
            model_version="v1",
            dimensions=engine.dimensions,
            quantization="float32",
        )
        engine.batch_upsert_documents(
            [
                {
                    "asset_id": exact_id,
                    "title": "QLZPineScript0042.mp4",
                    "content": "",
                    "tags": [],
                },
                {
                    "asset_id": target_id,
                    "title": "visual_zzz_sample.mov",
                    "content": "",
                    "tags": [],
                },
            ]
        )
        engine.batch_upsert_shots(
            [
                {
                    "asset_id": exact_id,
                    "root_id": "r1",
                    "shot_index": 0,
                    "start_sec": 0.0,
                    "end_sec": 5.0,
                    "content_hash": "e" * 63 + "0",
                },
                {
                    "asset_id": exact_id,
                    "root_id": "r1",
                    "shot_index": 1,
                    "start_sec": 5.0,
                    "end_sec": 10.0,
                    "content_hash": "e" * 63 + "1",
                },
                {
                    "asset_id": target_id,
                    "root_id": "r1",
                    "shot_index": 0,
                    "start_sec": 0.0,
                    "end_sec": 3.0,
                    "content_hash": "t" * 63 + "0",
                },
                {
                    "asset_id": target_id,
                    "root_id": "r1",
                    "shot_index": 1,
                    "start_sec": 3.0,
                    "end_sec": 6.0,
                    "content_hash": "t" * 63 + "1",
                },
            ]
        )
        _seed_shot_vectors(
            monkeypatch,
            engine,
            [(target_id, 0, 0.0, 3.0, "t" * 63 + "0", qvec)],
        )

    resp = client.get(
        SHOT_API, params={"q": "QLZPineScript0042.mp4", "limit": 20}, headers=AUTH
    )
    assert resp.status_code == 200, resp.text
    payload = resp.json()
    assert payload["vector_track_degraded"] is False
    items = payload["items"]
    keys = [(it["asset_id"], it["shot_index"]) for it in items]
    assert keys[0] == (exact_id, 0)
    assert (exact_id, 1) in keys
    assert (target_id, 0) in keys
    assert keys.index((target_id, 0)) > keys.index((exact_id, 1))

    for shot_idx in (0, 1):
        hit = next(
            it for it in items if (it["asset_id"], it["shot_index"]) == (exact_id, shot_idx)
        )
        assert hit["score"] > 0.045

    t_shot0 = next(
        it for it in items if (it["asset_id"], it["shot_index"]) == (target_id, 0)
    )
    assert t_shot0["score"] > 0.035


def test_route_exact_filename_match_stays_top_for_both_shot_video_and_static_image(
    monkeypatch,
):
    """A4 真实路由护栏：精确文件名命中在镜头向量轨开启时，带镜头视频与无镜头静态图均稳居首位。"""
    qvec = _unit_vec(1)
    _enable_stub_clip(monkeypatch, qvec)
    client = TestClient(create_app())

    video_exact_id = _import_asset(
        client,
        {
            "name": "TDM_LightLeak_007.mov",
            "kind": "video",
            "frame_rate": 25.0,
            "duration": 4.0,
            "tags": ["TDM_LightLeak_007"],
            "metadata": {
                "frame_rate": 25.0,
                "duration": 4.0,
                "video_segments": [
                    {
                        "start_sec": 0.0,
                        "end_sec": 4.0,
                        "tags": ["TDM_LightLeak_007"],
                        "summary": "warm light leak",
                    }
                ],
            },
        },
    )
    image_exact_id = _import_asset(
        client,
        {
            "name": "白色.jpg",
            "kind": "image",
            "tags": ["白色"],
            "metadata": {},
        },
    )
    distractor_id = _import_asset(
        client,
        {
            "name": "unrelated_clip.mp4",
            "kind": "video",
            "frame_rate": 25.0,
            "duration": 4.0,
            "tags": [],
            "metadata": {
                "frame_rate": 25.0,
                "duration": 4.0,
                "video_segments": [
                    {"start_sec": 0.0, "end_sec": 4.0, "tags": [], "summary": ""}
                ],
            },
        },
    )

    db_path = storage.data_root() / repo.ASSET_SEARCH_INDEX_FILENAME
    db_path.parent.mkdir(parents=True, exist_ok=True)
    with SQLiteVecEngine(db_path) as engine:
        engine.set_index_metadata(
            model_id=DEFAULT_MODEL_ID,
            model_version="v1",
            dimensions=engine.dimensions,
            quantization="float32",
        )
        engine.batch_upsert_documents(
            [
                {
                    "asset_id": video_exact_id,
                    "title": "TDM_LightLeak_007.mov",
                    "content": "TDM_LightLeak_007",
                    "tags": ["TDM_LightLeak_007"],
                },
                {
                    "asset_id": image_exact_id,
                    "title": "白色.jpg",
                    "content": "白色.jpg",
                    "tags": ["白色"],
                },
                {
                    "asset_id": distractor_id,
                    "title": "unrelated_clip.mp4",
                    "content": "",
                    "tags": [],
                },
            ]
        )
        engine.batch_upsert_shots(
            [
                {
                    "asset_id": video_exact_id,
                    "root_id": "r1",
                    "shot_index": 0,
                    "start_sec": 0.0,
                    "end_sec": 4.0,
                    "content_hash": "a" * 64,
                },
                {
                    "asset_id": distractor_id,
                    "root_id": "r1",
                    "shot_index": 0,
                    "start_sec": 0.0,
                    "end_sec": 4.0,
                    "content_hash": "b" * 64,
                },
            ]
        )
        _seed_shot_vectors(
            monkeypatch,
            engine,
            [(distractor_id, 0, 0.0, 4.0, "b" * 64, qvec)],
        )

    # 1) 精确视频主名（带镜头段落分支）
    resp_vid = client.get(
        SHOT_API, params={"q": "TDM_LightLeak_007", "limit": 5}, headers=AUTH
    )
    assert resp_vid.status_code == 200, resp_vid.text
    vid_items = resp_vid.json()["items"]
    assert vid_items[0]["asset_id"] == video_exact_id
    assert vid_items[0]["granularity"] == "shot"
    assert vid_items[0]["score"] > 0.045

    # 2) 精确静态图文件名（无镜头退化资产分支）
    resp_img = client.get(SHOT_API, params={"q": "白色.jpg", "limit": 5}, headers=AUTH)
    assert resp_img.status_code == 200, resp_img.text
    img_items = resp_img.json()["items"]
    assert img_items[0]["asset_id"] == image_exact_id
    assert img_items[0]["granularity"] == "asset"
    assert img_items[0]["score"] > 0.045


def test_route_limit_20_and_50_top20_consistent_and_prefetch_batches(monkeypatch):
    """真实路由端到端验证 asset_limit=None 解耦（limit=20/50 前 20 一致）与批量预取消 N+1。"""
    qvec = _unit_vec(2)
    _enable_stub_clip(monkeypatch, qvec)
    client = TestClient(create_app())

    asset_ids: list[str] = []
    docs: list[dict[str, Any]] = []
    shots: list[dict[str, Any]] = []

    # 25 张仅词面命中的弱词面静态图 + 1 个排在 FTS 25 之后的视频 + 10 个纯视觉向量视频
    for i in range(25):
        aid = _import_asset(
            client,
            {
                "name": f"绿色素材_{i:02d}.jpg",
                "kind": "image",
                "tags": ["绿色"],
                "metadata": {},
            },
        )
        asset_ids.append(aid)
        docs.append(
            {
                "asset_id": aid,
                "title": f"绿色素材_{i:02d}.jpg",
                "content": "绿色 " * (30 - i),
                "tags": ["绿色"],
            }
        )

    shot_embeddings: list[tuple[str, str, list[float]]] = []
    for i in range(10):
        aid = _import_asset(
            client,
            {
                "name": f"visual_shot_{i:02d}.mp4",
                "kind": "video",
                "frame_rate": 25.0,
                "duration": 4.0,
                "tags": [],
                "metadata": {
                    "frame_rate": 25.0,
                    "duration": 4.0,
                    "video_segments": [
                        {"start_sec": 0.0, "end_sec": 4.0, "tags": [], "summary": ""}
                    ],
                },
            },
        )
        vec = [0.0] * 384
        vec[2] = 1.0 - i * 0.01
        vec[3 + i] = 0.05 + i * 0.02
        chash = f"{i:064x}"
        docs.append({"asset_id": aid, "title": f"visual_shot_{i:02d}.mp4", "content": "", "tags": []})
        shots.append(
            {
                "asset_id": aid,
                "root_id": "r1",
                "shot_index": 0,
                "start_sec": 0.0,
                "end_sec": 4.0,
                "content_hash": chash,
            }
        )
        shot_embeddings.append((aid, chash, vec))

    db_path = storage.data_root() / repo.ASSET_SEARCH_INDEX_FILENAME
    db_path.parent.mkdir(parents=True, exist_ok=True)
    with SQLiteVecEngine(db_path) as engine:
        engine.set_index_metadata(
            model_id=DEFAULT_MODEL_ID,
            model_version="v1",
            dimensions=engine.dimensions,
            quantization="float32",
        )
        engine.batch_upsert_documents(docs)
        engine.batch_upsert_shots(shots)
        _seed_shot_vectors(
            monkeypatch,
            engine,
            [
                (aid, 0, 0.0, 4.0, chash, vec)
                for aid, chash, vec in shot_embeddings
            ],
        )

    batch_calls = 0
    single_calls = 0
    orig_batch = SQLiteVecEngine.list_shot_hashes_by_assets
    orig_single = SQLiteVecEngine.list_shots

    def _spy_batch(self, ids):  # noqa: ANN001
        nonlocal batch_calls
        batch_calls += 1
        return orig_batch(self, ids)

    def _spy_single(self, *args, **kwargs):  # noqa: ANN002, ANN003
        nonlocal single_calls
        single_calls += 1
        return orig_single(self, *args, **kwargs)

    monkeypatch.setattr(SQLiteVecEngine, "list_shot_hashes_by_assets", _spy_batch)
    monkeypatch.setattr(SQLiteVecEngine, "list_shots", _spy_single)

    resp_20 = client.get(SHOT_API, params={"q": "绿色浓烟", "limit": 20}, headers=AUTH)
    resp_50 = client.get(SHOT_API, params={"q": "绿色浓烟", "limit": 50}, headers=AUTH)
    assert resp_20.status_code == 200, resp_20.text
    assert resp_50.status_code == 200, resp_50.text
    items_20 = resp_20.json()["items"]
    items_50 = resp_50.json()["items"]

    assert len(items_20) == 20
    assert [(it["asset_id"], it["shot_index"], it["score"]) for it in items_20] == [
        (it["asset_id"], it["shot_index"], it["score"]) for it in items_50[:20]
    ]
    # 前 10 名全部为纯视觉向量镜头，批量预取生效且无逐资产 list_shots N+1 调用。
    assert all(it["granularity"] == "shot" for it in items_20[:10])
    assert batch_calls == 2
    assert single_calls == 0


# ---------------------------------------------------------------------------
# 核心融合排序、候选上限与仓储/引擎单测（独立硬编码边界，零循环常量断言）
# ---------------------------------------------------------------------------


def test_visual_vector_shots_beat_weak_lexical_static_assets_under_mmr():
    """纯视觉描述下，弱词面静态图必须承受独立降权（< 0.010），不得压死高相似纯视觉镜头。"""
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
    asset_hits = [hit for hit in results.hits if hit.granularity == "asset"]
    assert asset_hits
    # 独立硬编码边界：若弱词面静态图降权失效（权重退化为 1.0），其 RRF 分会升至 ~0.0164 从而触发红灯。
    assert asset_hits[0].score < 0.010
    assert results.hits[0].score > 0.035


def test_weak_lexical_video_without_vector_or_shot_tags_does_not_crush_visual_shots():
    """无镜头词面命中且无向量命中的弱词面视频必须被降权（< 0.010）。"""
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
    # 独立硬编码边界：若弱词面镜头降权失效（权重退化为 1.0），其分数会升至 ~0.0164 从而触发红灯。
    assert results.hits[2].score < 0.010


def test_candidate_pool_bounded_by_candidate_limit():
    """候选资产总池（exact + shot_vectors + asset_results + extra）严格受 candidate_limit 约束。"""
    fts = [FTSMatch(asset_id=f"fts_{i:03d}", score=100.0 - i) for i in range(80)]
    shot_vectors = [
        ShotVectorMatch(f"vec_{i:03d}", 0, 0.0, 2.0, 0.9 + i * 0.001, (1.0, 0.0))
        for i in range(40)
    ]
    extra = [f"ext_{i:03d}" for i in range(50)]
    prefetched_batches: list[list[str]] = []

    HybridAssetSearcher(_DualTrackStubEngine(fts, shot_vectors)).search_shots(
        "城市俯拍",
        query_vector=[1.0, 0.0],
        limit=20,
        candidate_limit=50,
        extra_asset_ids=extra,
        exact_asset_ids=("exact_001",),
        shot_prefetch=lambda ids: prefetched_batches.append(list(ids)),
        shot_provider=lambda _aid: [],
    )
    assert len(prefetched_batches) == 1
    assert len(prefetched_batches[0]) == 50
    assert prefetched_batches[0][0] == "exact_001"
    # 全部 40 个镜头向量资产均优先保留在候选池内。
    assert all(f"vec_{i:03d}" in prefetched_batches[0] for i in range(40))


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
