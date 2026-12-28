"""QIN-823（#1192）：素材库顶部搜索框双轨语义检索、距离阈值、筛选交集与诚实降级契约。"""

from __future__ import annotations

import hashlib

import pytest
from fastapi.testclient import TestClient
from PIL import Image

from gw.api.app import create_app
from gw.asset_registry import embedder as embedder_module
from gw.asset_registry import hybrid_search
from gw.asset_registry import repository as repo
from gw.asset_registry import store as registry_store
from gw.core import storage
from gw.core.sqlite_vec_engine import SQLiteVecEngine

AUTH = {"Authorization": "Bearer cleanroom-test", "X-User-Role": "editor"}


@pytest.fixture(autouse=True)
def _reset_state():
    repo._REGISTRY_SNAPSHOT_CACHE = None
    repo._SNAPSHOT_PATHS_CACHE = None
    repo._REMOVED_ROOTS_CACHE = None
    with repo._ASSET_SEMANTIC_EMBEDDER_LOCK:
        repo._ASSET_SEMANTIC_EMBEDDER_KEY = None
        repo._ASSET_SEMANTIC_EMBEDDER = None
        repo._ASSET_SEMANTIC_QUERY_CACHE.clear()
    registry_store.close_cached_writers()
    yield
    registry_store.close_cached_writers()
    with repo._ASSET_SEMANTIC_EMBEDDER_LOCK:
        repo._ASSET_SEMANTIC_EMBEDDER_KEY = None
        repo._ASSET_SEMANTIC_EMBEDDER = None
        repo._ASSET_SEMANTIC_QUERY_CACHE.clear()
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
    """确定性语义替身：兔子查询与白兔图余弦相似度 ~0.95，与猫图正交（cos=0，L2=1.414）。"""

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
        if "兔" in text or "bunny" in text.lower():
            return _basis_vec(0)
        if "猫" in text or "cat" in text.lower():
            return _basis_vec(1)
        return _basis_vec(9)

    def release_vision_session(self):
        return None


def test_ac1_hybrid_search_recalls_english_named_bunny_images_by_chinese_query(
    client, tmp_path, monkeypatch
):
    """AC1：搜中文「兔子」通过 c18_vectors 召回英文名 BunnySitting.jpg，并排除正交无关图，且尊重过滤条件与精确命中优先。"""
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
    p_exact_a = root_a / "兔子概念图.png"

    Image.new("RGB", (64, 64), (245, 240, 235)).save(p_bunny_a, format="JPEG")
    Image.new("RGB", (64, 64), (250, 245, 240)).save(p_bunny_b, format="PNG")
    Image.new("RGB", (64, 64), (20, 40, 220)).save(p_cat_a, format="JPEG")
    Image.new("RGB", (64, 64), (100, 100, 100)).save(p_exact_a, format="PNG")

    def _rec(aid, root_id, path):
        return {
            "asset_id": aid,
            "root_id": root_id,
            "storage_root_id": root_id,
            "canonical_relpath": path.name,
            "name": path.name,
            "kind": "image",
            "sha256": hashlib.sha256(path.read_bytes()).hexdigest(),
            "tags": [],
            "metadata": {},
            "version": 1,
            "created_at": "2026-01-01T00:00:00Z",
        }

    records = [
        _rec("ast_bunny_a", root_a_id, p_bunny_a),
        _rec("ast_bunny_b", root_b_id, p_bunny_b),
        _rec("ast_cat_a", root_a_id, p_cat_a),
        _rec("ast_exact_a", root_a_id, p_exact_a),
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
        assert res["images"] == 4

    # 1. 全局搜中文「兔子」：命中精确中文名 + 两张英文名兔子图，不包含正交的猫图
    resp = client.get("/api/asset-registry/assets", headers=AUTH, params={"search": "兔子"})
    assert resp.status_code == 200, resp.text
    body = resp.json()
    assert body["search_mode"] == "hybrid"
    assert body["semantic_reason"] is None
    assert body["retrieval_strategy"] == "exact_float32"
    ids = [item["asset_id"] for item in body["assets"]]
    assert ids[0] == "ast_exact_a"  # 精确词面命中保底排第一
    assert set(ids) == {"ast_exact_a", "ast_bunny_a", "ast_bunny_b"}
    assert "ast_cat_a" not in ids

    # 2. 与 root_id 筛选取交集：仅返回 root_b 下的 BallerinaBunny.png
    resp_b = client.get(
        "/api/asset-registry/assets",
        headers=AUTH,
        params={"search": "兔子", "root_id": root_b_id},
    )
    assert resp_b.status_code == 200
    assert [item["asset_id"] for item in resp_b.json()["assets"]] == ["ast_bunny_b"]


def test_ac2_honest_degradation_when_feature_disabled_or_model_missing(client, monkeypatch):
    """AC2：开关关闭或模型未就绪时诚实降级为 lexical_only 并返回 semantic_reason。"""
    client.post(
        "/api/asset-registry/assets/import",
        headers=AUTH,
        json={"items": [{"name": "BunnySitting.jpg", "kind": "image"}]},
    )

    monkeypatch.setattr(repo, "shot_vector_enabled", lambda: False)
    resp = client.get("/api/asset-registry/assets", headers=AUTH, params={"search": "兔子"})
    assert resp.status_code == 200
    body = resp.json()
    assert body["search_mode"] == "lexical_only"
    assert body["semantic_reason"] == "feature_disabled"
    assert body["assets"] == []

    monkeypatch.setattr(repo, "shot_vector_enabled", lambda: True)
    monkeypatch.setattr(repo, "shot_vector_model_status", lambda: {"ready": False})
    resp2 = client.get("/api/asset-registry/assets", headers=AUTH, params={"search": "Bunny"})
    assert resp2.status_code == 200
    body2 = resp2.json()
    assert body2["search_mode"] == "lexical_only"
    assert body2["semantic_reason"] == "model_not_ready"
    assert len(body2["assets"]) == 1


def test_two_stage_retrieval_strategy_hook_threshold():
    """阶段 1 <= 20 万条走 exact_float32，超过 20 万条平滑切换到两阶段粗排重排标识。"""
    assert hybrid_search.resolve_visual_retrieval_strategy(0) == "exact_float32"
    assert hybrid_search.resolve_visual_retrieval_strategy(200_000) == "exact_float32"
    assert hybrid_search.resolve_visual_retrieval_strategy(200_001) == "two_stage_coarse_rerank"
