"""QIN-823（#1192）：素材库顶部搜索框双轨语义检索、RRF 融合、统一缓存重载、视频多镜头去重与诚实降级契约。"""

from __future__ import annotations

import hashlib
import sqlite3

import pytest
from fastapi.testclient import TestClient
from PIL import Image

from gw.api import routes_asset_registry
from gw.api.app import create_app
from gw.asset_registry import embedder as embedder_module
from gw.asset_registry import hybrid_search
from gw.asset_registry import repository as repo
from gw.asset_registry import store as registry_store
from gw.core import storage
from gw.core.sqlite_vec_engine import SQLiteVecEngine

AUTH = {"Authorization": "Bearer cleanroom-test", "X-User-Role": "editor"}


def _reset_shared_embedder_and_cache() -> None:
    with routes_asset_registry._SHOT_VECTOR_EMBEDDER_LOCK:
        embedder = routes_asset_registry._SHOT_VECTOR_EMBEDDER
        if embedder is not None:
            close_fn = getattr(embedder, "close", None)
            if callable(close_fn):
                close_fn()
        routes_asset_registry._SHOT_VECTOR_EMBEDDER = None
        routes_asset_registry._SHOT_VECTOR_EMBEDDER_KEY = None
        with routes_asset_registry._QUERY_EMBED_CACHE_LOCK:
            routes_asset_registry._QUERY_EMBED_CACHE.clear()
            routes_asset_registry._QUERY_EMBED_CACHE_STATS["hits"] = 0
            routes_asset_registry._QUERY_EMBED_CACHE_STATS["misses"] = 0
            routes_asset_registry._QUERY_EMBED_CACHE_STATS["model_version"] = None


@pytest.fixture(autouse=True)
def _reset_state():
    repo._REGISTRY_SNAPSHOT_CACHE = None
    repo._SNAPSHOT_PATHS_CACHE = None
    repo._REMOVED_ROOTS_CACHE = None
    _reset_shared_embedder_and_cache()
    registry_store.close_cached_writers()
    yield
    registry_store.close_cached_writers()
    _reset_shared_embedder_and_cache()
    repo._REGISTRY_SNAPSHOT_CACHE = None
    repo._SNAPSHOT_PATHS_CACHE = None
    repo._REMOVED_ROOTS_CACHE = None


@pytest.fixture()
def client():
    with TestClient(create_app()) as test_client:
        yield test_client


def _basis_vec(index: int, dims: int = 512) -> tuple[float, ...]:
    vec = [0.0] * dims
    vec[index % dims] = 1.0
    return tuple(vec)


def _blend_vec(a: tuple[float, ...], b: tuple[float, ...], w_a: float) -> tuple[float, ...]:
    w_b = (1.0 - w_a * w_a) ** 0.5
    return tuple(x * w_a + y * w_b for x, y in zip(a, b, strict=True))


class _SemanticTestEmbedder:
    """确定性语义替身：兔子查询与白兔图余弦相似度 ~0.96，与猫图正交（cos=0，L2=1.414）。"""

    encode_text_calls = 0

    def __init__(self, *_args, **_kwargs):
        self.model_id = embedder_module.DEFAULT_MODEL_ID
        self.model_version = "onnx-fp16-qin823"
        self.dimensions = 512
        self.batch_size = 4

    def encode_images(self, images, *, batch_size=None):
        bunny_axis = _basis_vec(0)
        cat_axis = _basis_vec(1)
        noise_axis = _basis_vec(2)
        out = []
        for img in images:
            r, g, b = img.convert("RGB").getpixel((0, 0))
            if r > 200 and g > 200:  # 白兔测试图
                out.append(_blend_vec(bunny_axis, noise_axis, 0.96))
            elif b > 180:  # 蓝猫测试图
                out.append(cat_axis)
            else:
                out.append(_basis_vec(3))
        return out

    def encode_text(self, text: str):
        type(self).encode_text_calls += 1
        if "兔" in text or "bunny" in text.lower():
            return _basis_vec(0)
        if "猫" in text or "cat" in text.lower():
            return _basis_vec(1)
        return _basis_vec(9)

    def release_vision_session(self):
        return None


def _make_image_record(aid: str, root_id: str, path, *, name: str | None = None, created_at: str = "2026-01-01T00:00:00Z", tags=None):
    return {
        "asset_id": aid,
        "root_id": root_id,
        "storage_root_id": root_id,
        "canonical_relpath": path.name,
        "name": name or path.name,
        "kind": "image",
        "sha256": hashlib.sha256(path.read_bytes()).hexdigest(),
        "tags": list(tags or []),
        "metadata": {},
        "version": 1,
        "created_at": created_at,
    }


def test_ac1_hybrid_search_recalls_english_named_bunny_images_and_respects_explicit_sort(
    client, tmp_path, monkeypatch
):
    """AC1 + B3：搜中文「兔子」通过 c18_vectors 召回英文名图，RRF 融合且显式 sort 生效。"""
    root_a = tmp_path / "lib_a"
    root_b = tmp_path / "lib_b"
    root_a.mkdir(parents=True, exist_ok=True)
    root_b.mkdir(parents=True, exist_ok=True)
    monkeypatch.setattr(storage, "allowed_roots", lambda: [root_a, root_b])

    root_a_id = storage.root_identity_id(root_a)
    root_b_id = storage.root_identity_id(root_b)

    p_bunny_a = root_a / "BunnySitting.jpg"
    p_bunny_b = root_b / "BallerinaBunny.png"
    p_cat_a = root_a / "CatSitting.jpg"
    p_exact_a = root_a / "兔子.png"
    p_substr_a = root_a / "草地兔子远景.png"

    Image.new("RGB", (64, 64), (245, 240, 235)).save(p_bunny_a, format="JPEG")
    Image.new("RGB", (64, 64), (250, 245, 240)).save(p_bunny_b, format="PNG")
    Image.new("RGB", (64, 64), (20, 40, 220)).save(p_cat_a, format="JPEG")
    Image.new("RGB", (64, 64), (100, 100, 100)).save(p_exact_a, format="PNG")
    Image.new("RGB", (64, 64), (105, 105, 105)).save(p_substr_a, format="PNG")

    records = [
        _make_image_record("ast_bunny_a", root_a_id, p_bunny_a, created_at="2026-01-05T00:00:00Z"),
        _make_image_record("ast_bunny_b", root_b_id, p_bunny_b, created_at="2026-01-04T00:00:00Z"),
        _make_image_record("ast_cat_a", root_a_id, p_cat_a, created_at="2026-01-06T00:00:00Z"),
        _make_image_record("ast_exact_a", root_a_id, p_exact_a, created_at="2026-01-01T00:00:00Z"),
        _make_image_record("ast_substr_a", root_a_id, p_substr_a, created_at="2026-01-02T00:00:00Z"),
    ]
    repo.state().mutate(
        lambda raw: [raw["assets"].__setitem__(r["asset_id"], r) for r in records]
    )

    monkeypatch.setattr(repo, "shot_vector_enabled", lambda: True)
    monkeypatch.setattr(repo, "shot_vector_model_status", lambda: {"ready": True})
    monkeypatch.setattr(embedder_module, "LocalMultimodalEmbedder", _SemanticTestEmbedder)

    db_path = storage.data_root() / repo.ASSET_SEARCH_INDEX_FILENAME
    with SQLiteVecEngine(db_path, dimensions=512) as engine:
        res = repo.refresh_asset_image_vectors(engine, records, embedder=_SemanticTestEmbedder())
        assert res["images"] == 5

    # 1. 默认相关性排序：Tier 0 精确名（兔子.png）排第一，正交猫图被距离阈值排除
    resp = client.get("/api/asset-registry/assets", headers=AUTH, params={"search": "兔子"})
    assert resp.status_code == 200, resp.text
    body = resp.json()
    assert body["search_mode"] == "hybrid"
    assert body["semantic_reason"] is None
    assert body["retrieval_strategy"] == "exact_float32"
    ids = [item["asset_id"] for item in body["assets"]]
    assert ids[0] == "ast_exact_a"
    assert set(ids) == {"ast_exact_a", "ast_substr_a", "ast_bunny_a", "ast_bunny_b"}
    assert "ast_cat_a" not in ids

    # 2. 显式 sort=newest 必须按时间降序，不得被 RRF 覆盖
    resp_newest = client.get(
        "/api/asset-registry/assets",
        headers=AUTH,
        params={"search": "兔子", "sort": "newest"},
    )
    assert resp_newest.status_code == 200
    newest_ids = [item["asset_id"] for item in resp_newest.json()["assets"]]
    assert newest_ids == ["ast_bunny_a", "ast_bunny_b", "ast_substr_a", "ast_exact_a"]

    # 3. 与 root_id 筛选取交集：仅返回 root_b 下的 BallerinaBunny.png
    resp_b = client.get(
        "/api/asset-registry/assets",
        headers=AUTH,
        params={"search": "兔子", "root_id": root_b_id},
    )
    assert resp_b.status_code == 200
    assert [item["asset_id"] for item in resp_b.json()["assets"]] == ["ast_bunny_b"]


def test_b2_unified_query_cache_and_reload_invalidation(client, tmp_path, monkeypatch):
    """B2：repository 与 routes_asset_registry 复用同一查询编码缓存，模型重载后清空缓存并保留累计统计。"""
    root_a = tmp_path / "lib_cache"
    root_a.mkdir(parents=True, exist_ok=True)
    monkeypatch.setattr(storage, "allowed_roots", lambda: [root_a])
    root_a_id = storage.root_identity_id(root_a)

    p_bunny = root_a / "BunnyCache.jpg"
    Image.new("RGB", (64, 64), (245, 240, 235)).save(p_bunny, format="JPEG")
    rec = _make_image_record("ast_cache_1", root_a_id, p_bunny)
    repo.state().mutate(lambda raw: raw["assets"].__setitem__(rec["asset_id"], rec))

    _SemanticTestEmbedder.encode_text_calls = 0
    monkeypatch.setattr(repo, "shot_vector_enabled", lambda: True)
    monkeypatch.setattr(repo, "shot_vector_model_status", lambda: {"ready": True})
    monkeypatch.setattr(embedder_module, "LocalMultimodalEmbedder", _SemanticTestEmbedder)

    db_path = storage.data_root() / repo.ASSET_SEARCH_INDEX_FILENAME
    with SQLiteVecEngine(db_path, dimensions=512) as engine:
        repo.refresh_asset_image_vectors(engine, [rec], embedder=_SemanticTestEmbedder())

    # 连续两次相同查询应命中共享 _QUERY_EMBED_CACHE，encode_text 仅调用 1 次
    r1 = client.get("/api/asset-registry/assets", headers=AUTH, params={"search": "白兔"})
    r2 = client.get("/api/asset-registry/assets", headers=AUTH, params={"search": "白兔"})
    assert r1.status_code == 200 and r2.status_code == 200
    assert _SemanticTestEmbedder.encode_text_calls == 1
    assert len(routes_asset_registry._QUERY_EMBED_CACHE) >= 1
    assert routes_asset_registry._QUERY_EMBED_CACHE_STATS["misses"] >= 1
    assert routes_asset_registry._QUERY_EMBED_CACHE_STATS["hits"] >= 1
    prev_hits = routes_asset_registry._QUERY_EMBED_CACHE_STATS["hits"]
    prev_misses = routes_asset_registry._QUERY_EMBED_CACHE_STATS["misses"]

    # B18：走真实 POST /api/asset-registry/shot-vectors/download 与后台 _worker 完成钩子，
    # 仅 mock 网络下载与 ONNX 探测外部边界，严禁在测试内手工代清缓存。
    def _fake_download_weights(*, data_root, mirror, progress_callback=None, cancel_check=None):
        if callable(cancel_check):
            cancel_check()
        if callable(progress_callback):
            progress_callback({"file": "vision_model_fp16.onnx", "downloaded_bytes": 100, "total_bytes": 100})
        return {
            "downloaded_bytes": 100,
            "total_bytes": 100,
            "version": "v2-onnx-test",
            "mirror": mirror,
        }

    monkeypatch.setattr(
        routes_asset_registry,
        "_shot_vector_model_status",
        lambda: {"ready": True, "onnx_dependencies_ready": True, "onnx_missing_dependencies": []},
    )
    monkeypatch.setattr(embedder_module, "download_onnx_model_weights", _fake_download_weights)
    monkeypatch.setattr(embedder_module, "reset_onnx_probe_cache", lambda *_a, **_kw: None)
    monkeypatch.setattr(embedder_module, "probe_onnx_runtime", lambda *_a, **_kw: {"ok": True, "provider": "CPUExecutionProvider"})

    post_dl = client.post(
        "/api/asset-registry/shot-vectors/download",
        headers=AUTH,
        json={"mirror": "hf-mirror"},
    )
    assert post_dl.status_code in (200, 202), post_dl.text

    import time as _time
    dl_status = None
    deadline = _time.monotonic() + 5.0
    while _time.monotonic() < deadline:
        poll = client.get("/api/asset-registry/shot-vectors/status", headers=AUTH)
        assert poll.status_code == 200
        dl_status = ((poll.json() or {}).get("download_job") or {}).get("status")
        if dl_status in ("completed", "failed", "cancelled", "interrupted"):
            break
        _time.sleep(0.02)
    assert dl_status == "completed", f"下载任务未进入 completed 终态: {dl_status}"

    # 真实 _worker 完成钩子必须已立即清空 _QUERY_EMBED_CACHE、重置 model_version 并保留累计 hits/misses
    assert len(routes_asset_registry._QUERY_EMBED_CACHE) == 0
    assert routes_asset_registry._QUERY_EMBED_CACHE_STATS["model_version"] is None
    assert routes_asset_registry._QUERY_EMBED_CACHE_STATS["hits"] == prev_hits
    assert routes_asset_registry._QUERY_EMBED_CACHE_STATS["misses"] == prev_misses

    # 失效后不重启进程再次查询必须重新编码，且与 /search/shots 共享该缓存
    r3 = client.get("/api/asset-registry/assets", headers=AUTH, params={"search": "白兔"})
    assert r3.status_code == 200
    assert r3.json().get("search_mode") == "hybrid"
    assert _SemanticTestEmbedder.encode_text_calls == 2
    hits_before_shots = routes_asset_registry._QUERY_EMBED_CACHE_STATS["hits"]
    r_shots = client.get("/api/asset-registry/search/shots", headers=AUTH, params={"q": "白兔"})
    assert r_shots.status_code == 200
    assert _SemanticTestEmbedder.encode_text_calls == 2
    assert routes_asset_registry._QUERY_EMBED_CACHE_STATS["hits"] == hits_before_shots + 1


def test_b4_multi_shot_video_does_not_crowd_out_second_video(client, tmp_path, monkeypatch):
    """B4：单个 100 镜头视频 V1 不得挤出第二个匹配视频 V2（先按 asset_id 去重再截断）。"""
    root_a = tmp_path / "lib_video"
    root_a.mkdir(parents=True, exist_ok=True)
    monkeypatch.setattr(storage, "allowed_roots", lambda: [root_a])
    root_a_id = storage.root_identity_id(root_a)

    v1 = root_a / "LongVideo.mp4"
    v2 = root_a / "SecondVideo.mp4"
    v1.write_bytes(b"video-1")
    v2.write_bytes(b"video-2")

    def _vid_rec(aid, path):
        return {
            "asset_id": aid,
            "root_id": root_a_id,
            "storage_root_id": root_a_id,
            "canonical_relpath": path.name,
            "name": path.name,
            "kind": "video",
            "sha256": hashlib.sha256(path.read_bytes()).hexdigest(),
            "tags": [],
            "metadata": {},
            "version": 1,
            "created_at": "2026-01-01T00:00:00Z",
        }

    records = [_vid_rec("ast_vid_1", v1), _vid_rec("ast_vid_2", v2)]
    repo.state().mutate(lambda raw: [raw["assets"].__setitem__(r["asset_id"], r) for r in records])

    monkeypatch.setattr(repo, "shot_vector_enabled", lambda: True)
    monkeypatch.setattr(repo, "shot_vector_model_status", lambda: {"ready": True})
    monkeypatch.setattr(embedder_module, "LocalMultimodalEmbedder", _SemanticTestEmbedder)

    bunny_axis = _basis_vec(0)
    noise_axis = _basis_vec(2)
    db_path = storage.data_root() / repo.ASSET_SEARCH_INDEX_FILENAME
    hash_v1 = records[0]["sha256"]
    hash_v2 = records[1]["sha256"]
    with SQLiteVecEngine(db_path, dimensions=512) as engine:
        engine.set_index_metadata(
            model_id=embedder_module.DEFAULT_MODEL_ID,
            model_version="onnx-fp16-qin823",
            dimensions=512,
            quantization="float32",
        )
        # 给 V1 写入 100 个极近镜头，给 V2 写入 1 个略远但仍在阈值内的镜头
        v1_shots = [
            {
                "asset_id": "ast_vid_1",
                "shot_index": idx,
                "start_sec": float(idx),
                "end_sec": float(idx + 1),
                "content_hash": hash_v1,
            }
            for idx in range(100)
        ]
        v2_shots = [
            {
                "asset_id": "ast_vid_2",
                "shot_index": 0,
                "start_sec": 0.0,
                "end_sec": 1.0,
                "content_hash": hash_v2,
            }
        ]
        engine.batch_upsert_shots(v1_shots + v2_shots)
        v1_vec = _blend_vec(bunny_axis, noise_axis, 0.99)
        for idx in range(100):
            assert engine.replace_shot_embeddings(
                asset_id="ast_vid_1",
                shot_index=idx,
                content_hash=hash_v1,
                samples=[{"sample_index": 0, "sample_sec": float(idx) + 0.5, "embedding": v1_vec}],
            )
        assert engine.replace_shot_embeddings(
            asset_id="ast_vid_2",
            shot_index=0,
            content_hash=hash_v2,
            samples=[
                {
                    "sample_index": 0,
                    "sample_sec": 0.5,
                    "embedding": _blend_vec(bunny_axis, noise_axis, 0.97),
                }
            ],
        )

    resp = client.get(
        "/api/asset-registry/assets",
        headers=AUTH,
        params={"search": "兔子", "limit": 20},
    )
    assert resp.status_code == 200, resp.text
    body = resp.json()
    assert body["search_mode"] == "hybrid"
    ids = [item["asset_id"] for item in body["assets"]]
    assert "ast_vid_1" in ids
    assert "ast_vid_2" in ids


def test_ac2_b5_honest_degradation_all_reasons(client, monkeypatch):
    """AC2 + B5：覆盖全部降级原因（feature_disabled / model_not_ready / index_missing / no_visual_vectors / index_storage_error / query_vector_encode_error / engine_vector_search_degraded）。"""
    client.post(
        "/api/asset-registry/assets/import",
        headers=AUTH,
        json={"items": [{"name": "BunnySitting.jpg", "kind": "image"}]},
    )

    # 1. feature_disabled
    monkeypatch.setattr(repo, "shot_vector_enabled", lambda: False)
    r = client.get("/api/asset-registry/assets", headers=AUTH, params={"search": "兔子"})
    assert r.status_code == 200
    assert r.json()["search_mode"] == "lexical_only"
    assert r.json()["semantic_reason"] == "feature_disabled"

    # 2. model_not_ready
    monkeypatch.setattr(repo, "shot_vector_enabled", lambda: True)
    monkeypatch.setattr(repo, "shot_vector_model_status", lambda: {"ready": False})
    r = client.get("/api/asset-registry/assets", headers=AUTH, params={"search": "Bunny"})
    assert r.status_code == 200
    assert r.json()["search_mode"] == "lexical_only"
    assert r.json()["semantic_reason"] == "model_not_ready"
    assert len(r.json()["assets"]) == 1

    # 3. index_missing（向量数据库文件不存在）
    monkeypatch.setattr(repo, "shot_vector_model_status", lambda: {"ready": True})
    db_path = storage.data_root() / repo.ASSET_SEARCH_INDEX_FILENAME
    if db_path.exists():
        db_path.unlink()
    r = client.get("/api/asset-registry/assets", headers=AUTH, params={"search": "Bunny"})
    assert r.status_code == 200
    assert r.json()["search_mode"] == "lexical_only"
    assert r.json()["semantic_reason"] == "index_missing"

    # 4. no_visual_vectors（数据库与元数据已初始化，但向量总数为 0）
    with SQLiteVecEngine(db_path, dimensions=512) as engine:
        engine.set_index_metadata(
            model_id=embedder_module.DEFAULT_MODEL_ID,
            model_version="onnx-fp16-qin823",
            dimensions=512,
            quantization="float32",
        )
    r = client.get("/api/asset-registry/assets", headers=AUTH, params={"search": "Bunny"})
    assert r.status_code == 200
    assert r.json()["search_mode"] == "lexical_only"
    assert r.json()["semantic_reason"] == "no_visual_vectors"

    # 5. index_storage_error（数据库损坏触发 sqlite3.DatabaseError）
    db_path.write_bytes(b"not-a-valid-sqlite-database")
    r = client.get("/api/asset-registry/assets", headers=AUTH, params={"search": "Bunny"})
    assert r.status_code == 200
    assert r.json()["search_mode"] == "lexical_only"
    assert r.json()["semantic_reason"] == "index_storage_error"

    # 6. query_vector_encode_error（写入 1 条有效向量，但查询编码抛异常）
    db_path.unlink()
    with SQLiteVecEngine(db_path, dimensions=512) as engine:
        engine.set_index_metadata(
            model_id=embedder_module.DEFAULT_MODEL_ID,
            model_version="onnx-fp16-qin823",
            dimensions=512,
            quantization="float32",
        )
        engine.upsert_image_embeddings(
            [
                {
                    "asset_id": "ast_dummy",
                    "title": "dummy",
                    "content": "dummy",
                    "content_hash": "h" * 64,
                    "embedding": _basis_vec(0),
                }
            ]
        )

    def _boom_encode(*_args, **_kwargs):
        raise RuntimeError("encoder_unavailable")

    monkeypatch.setattr(repo, "_encode_visual_search_query", _boom_encode)
    r = client.get("/api/asset-registry/assets", headers=AUTH, params={"search": "Bunny"})
    assert r.status_code == 200
    assert r.json()["search_mode"] == "lexical_only"
    assert r.json()["semantic_reason"] == "query_vector_encode_error"

    # 7. engine_vector_search_degraded（查询编码正常，但 engine.search_vectors 抛 sqlite3.OperationalError）
    monkeypatch.setattr(repo, "_encode_visual_search_query", lambda *_a, **_kw: _basis_vec(0))

    def _boom_search(self, *_args, **_kwargs):
        raise sqlite3.OperationalError("vec0 failed")

    monkeypatch.setattr(SQLiteVecEngine, "search_vectors", _boom_search)
    r = client.get("/api/asset-registry/assets", headers=AUTH, params={"search": "Bunny"})
    assert r.status_code == 200
    assert r.json()["search_mode"] == "lexical_only"
    assert r.json()["semantic_reason"] == "engine_vector_search_degraded"


def test_rrf_score_formula_and_two_stage_strategy_hook():
    """B3 + 阶段策略钩子：RRF 精确词面保底、Tier 权重大于弱词面，以及 20 万条策略切换阈值。"""
    scores = hybrid_search.compute_asset_hybrid_rrf_scores(
        lexical_tiers={"a_exact": 0, "a_strong": 1, "a_weak": 2},
        created_at_by_id={
            "a_exact": "2026-01-01T00:00:00Z",
            "a_strong": "2026-01-01T00:00:00Z",
            "a_weak": "2026-01-01T00:00:00Z",
        },
        semantic_hits={"a_visual": {"rank": 1}, "a_strong": {"rank": 2}},
    )
    assert scores["a_exact"] > scores["a_strong"] > scores["a_visual"] > scores["a_weak"]
    assert hybrid_search.resolve_visual_retrieval_strategy(0) == "exact_float32"
    assert hybrid_search.resolve_visual_retrieval_strategy(200_000) == "exact_float32"
    assert hybrid_search.resolve_visual_retrieval_strategy(200_001) == "two_stage_coarse_rerank"
