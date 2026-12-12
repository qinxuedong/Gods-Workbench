"""QIN-616b：GET /search/shots 分阶段计时 perf 与查询嵌入精确键缓存契约。

覆盖（票面 AC 与阶段0 派工口径）：
- perf 五阶段（embed_ms/fts_ms/docvec_ms/shotvec_ms/hydrate_ms）在向量轨
  正常态与开关未启用降级态各有形状断言（未执行阶段如实 null）；
- 查询嵌入精确键缓存：命中不再推理、键区分查询原文与数据根、
  model_version 变更整表失效、expected_model_version 不符返回 None 不毒化
  缓存、LRU 容量逐出、命中值与现算值逐位一致（list 固化 tuple）；
- 命中/未命中计数与运行时线程/CUDA 指纹经 GET /shot-vectors/status 的
  query_cache / runtime 暴露，供 bench 逐轮冷热分层取数；
- 接口目录 decisions.shot_search_perf_timing 与示例同步。

口径：perf 为纯观测字段，不参与检索行为与排序；缓存只改变「谁付推理成本」，
不改变任何排序结果（既有 qin_616c/mvp1_t6 契约用例回归兜底）。
"""

from __future__ import annotations

from pathlib import Path

import pytest
import yaml
from fastapi.testclient import TestClient

from gw.api import routes_asset_registry
from gw.api.app import create_app
from gw.asset_registry import embedder as embedder_module
from gw.asset_registry import repository as repo
from gw.asset_registry.embedder import DEFAULT_MODEL_ID
from gw.core import sqlite_vec_engine as sqlite_vec_engine_module
from gw.core import storage
from gw.core.sqlite_vec_engine import ShotVectorMatch, SQLiteVecEngine

AUTH = {"Authorization": "Bearer cleanroom-test", "X-User-Role": "editor"}
SHOT_API = "/api/asset-registry/search/shots"
STATUS_API = "/api/asset-registry/shot-vectors/settings"
STATUS_GET_API = "/api/asset-registry/shot-vectors/status"
PERF_KEYS = {"embed_ms", "fts_ms", "docvec_ms", "shotvec_ms", "hydrate_ms"}

VIDEO_SEGMENTS = [
    {"start_sec": 0.0, "end_sec": 6.24, "tags": ["日出"], "summary": "红日初升"},
    {"start_sec": 6.24, "end_sec": 21.05, "tags": ["大海"], "summary": "海浪拍岸"},
]


@pytest.fixture()
def client() -> TestClient:
    return TestClient(create_app())


@pytest.fixture(autouse=True)
def _reset_embed_singletons(monkeypatch):
    """清空路由模块的编码器单例与缓存统计，用例间互不污染。"""
    routes_asset_registry._QUERY_EMBED_CACHE.clear()
    routes_asset_registry._QUERY_EMBED_CACHE_STATS.update(
        {"hits": 0, "misses": 0, "model_version": None}
    )
    monkeypatch.setattr(routes_asset_registry, "_SHOT_VECTOR_EMBEDDER", None)
    monkeypatch.setattr(routes_asset_registry, "_SHOT_VECTOR_EMBEDDER_KEY", None)
    yield
    routes_asset_registry._QUERY_EMBED_CACHE.clear()
    routes_asset_registry._QUERY_EMBED_CACHE_STATS.update(
        {"hits": 0, "misses": 0, "model_version": None}
    )


class _StubEmbedder:
    """记录 encode_text 调用的最小编码器桩（现算返回 list，照 embedder 实况）。"""

    def __init__(self, model_id, data_root=None):  # noqa: ANN001
        self.model_id = model_id
        self.model_version = "stub-rev-1"
        self.calls: list[str] = []

    def encode_text(self, text):  # noqa: ANN001
        self.calls.append(text)
        return [float(len(text) % 7 + 1.0), 0.0]


def _install_stub_embedder(monkeypatch) -> list[_StubEmbedder]:
    created: list[_StubEmbedder] = []

    class _Recording(_StubEmbedder):
        def __init__(self, model_id, data_root=None):  # noqa: ANN001
            super().__init__(model_id, data_root)
            created.append(self)

    monkeypatch.setattr(embedder_module, "LocalMultimodalEmbedder", _Recording)
    return created


class _LazyVersionStubEmbedder(_StubEmbedder):
    """懒加载版本桩：加载前 ``model_version`` 为 revision 占位（``"main"``），
    首次 ``encode_text`` 后解析为 ``RESOLVED_VERSION``。对应
    ``LocalMultimodalEmbedder`` 的 ``__init__``（``model_version=revision``）
    与 ``_load_backend``（加载后解析为索引真实 commit）行为。"""

    RESOLVED_VERSION = "stub-rev-lazy-resolved"

    def __init__(self, model_id, data_root=None):  # noqa: ANN001
        super().__init__(model_id, data_root)
        self.model_version = "main"

    def encode_text(self, text):  # noqa: ANN001
        self.model_version = self.RESOLVED_VERSION
        return super().encode_text(text)


def _install_lazy_stub_embedder(monkeypatch) -> list[_LazyVersionStubEmbedder]:
    created: list[_LazyVersionStubEmbedder] = []

    class _Recording(_LazyVersionStubEmbedder):
        def __init__(self, model_id, data_root=None):  # noqa: ANN001
            super().__init__(model_id, data_root)
            created.append(self)

    monkeypatch.setattr(embedder_module, "LocalMultimodalEmbedder", _Recording)
    return created


def _stub_shot_vector_recall(monkeypatch, asset_id: str) -> None:
    """镜头向量召回桩：查询向量非空时返回该资产两个镜头命中，``None`` 时
    返回空。夹具文本与查询无词面重叠，降级丢查询向量时召回面整体消失，
    把「首请求丢命中」的行为差异钉在 items 级而非仅降级标志。"""

    def _no_docs(self, query_vector, *, limit=100):  # noqa: ANN001
        return []

    def _recall_shots(self, query_vector, *, limit=100):  # noqa: ANN001
        if not query_vector:
            return []
        return [
            ShotVectorMatch(
                asset_id=asset_id,
                shot_index=0,
                start_sec=0.0,
                end_sec=6.24,
                distance=0.1,
                embedding=(1.0, 0.0),
            ),
            ShotVectorMatch(
                asset_id=asset_id,
                shot_index=1,
                start_sec=6.24,
                end_sec=21.05,
                distance=0.2,
                embedding=(0.0, 1.0),
            ),
        ]

    monkeypatch.setattr(SQLiteVecEngine, "search_vectors", _no_docs)
    monkeypatch.setattr(SQLiteVecEngine, "search_shot_vectors", _recall_shots)


def _stub_vector_queries(monkeypatch) -> None:
    """向量召回阶段替换为空结果，令阶段计时照常执行而不依赖 sqlite-vec 扩展。"""

    def _no_docs(self, query_vector, *, limit=100):  # noqa: ANN001
        return []

    def _no_shots(self, query_vector, *, limit=100):  # noqa: ANN001
        return []

    monkeypatch.setattr(SQLiteVecEngine, "search_vectors", _no_docs)
    monkeypatch.setattr(SQLiteVecEngine, "search_shot_vectors", _no_shots)


def _build_index_with_video(client: TestClient) -> str:
    payload = {
        "name": "海边日出.mp4",
        "kind": "video",
        "frame_rate": 25.0,
        "duration": 21.05,
        "tags": ["风景", "海滨"],
        "metadata": {
            "frame_rate": 25.0,
            "duration": 21.05,
            "video_segments": VIDEO_SEGMENTS,
        },
    }
    response = client.post(
        "/api/asset-registry/assets/import", headers=AUTH, json={"items": [payload]}
    )
    assert response.status_code == 200, response.text
    asset_id = response.json()["asset_ids"][0]
    db_path = storage.data_root() / repo.ASSET_SEARCH_INDEX_FILENAME
    db_path.parent.mkdir(parents=True, exist_ok=True)
    with SQLiteVecEngine(db_path) as engine:
        engine.batch_upsert_documents(
            [
                {
                    "asset_id": asset_id,
                    "title": "海边日出.mp4",
                    "content": "video 风景 海滨 日出 大海 海浪 沙滩",
                }
            ]
        )
    return asset_id


def _enable_shot_vectors(client: TestClient) -> None:
    response = client.post(STATUS_API, headers=AUTH, json={"enabled": True})
    assert response.status_code == 200, response.text


def _stub_ready_model_status(monkeypatch) -> None:
    monkeypatch.setattr(
        repo,
        "shot_vector_model_status",
        lambda: {
            "model_id": DEFAULT_MODEL_ID,
            "revision": "main",
            "dependencies_ready": True,
            "missing_dependencies": [],
            "weights_cached": True,
            "data_root": str(storage.data_root() / "models" / "embeddings"),
            "weights_present": True,
            "snapshot_present": True,
            "ready": True,
        },
    )


def _force_vector_enabled(monkeypatch) -> None:
    class _VectorEnabled(SQLiteVecEngine):
        def __enter__(self):
            engine = super().__enter__()
            engine.vector_enabled = True
            return engine

    monkeypatch.setattr(sqlite_vec_engine_module, "SQLiteVecEngine", _VectorEnabled)


def _write_index_metadata(*, model_id, model_version):  # noqa: ANN001
    db_path = storage.data_root() / repo.ASSET_SEARCH_INDEX_FILENAME
    with SQLiteVecEngine(db_path) as engine:
        engine.set_index_metadata(
            model_id=model_id,
            model_version=model_version,
            dimensions=engine.dimensions,
            quantization=None,
        )


# ---------------------------------------------------------------------------
# 查询嵌入精确键缓存（直接驱动 _encode_shot_query）
# ---------------------------------------------------------------------------


def test_exact_key_hit_skips_second_inference(monkeypatch):
    created = _install_stub_embedder(monkeypatch)
    first = routes_asset_registry._encode_shot_query(
        "大海", expected_model_version="stub-rev-1"
    )
    second = routes_asset_registry._encode_shot_query(
        "大海", expected_model_version="stub-rev-1"
    )
    assert created[0].calls == ["大海"], "命中路径不得再次进入推理"
    assert isinstance(first, tuple) and isinstance(second, tuple)
    assert first == second, "命中值须与现算值逐位一致"
    snapshot = routes_asset_registry._query_embed_cache_snapshot()
    assert snapshot["hits"] == 1 and snapshot["misses"] == 1 and snapshot["size"] == 1
    assert snapshot["model_version"] == "stub-rev-1"


def test_cache_key_distinguishes_queries_and_data_roots(monkeypatch, tmp_path):
    created = _install_stub_embedder(monkeypatch)
    routes_asset_registry._encode_shot_query("大海", expected_model_version="stub-rev-1")
    routes_asset_registry._encode_shot_query("日落", expected_model_version="stub-rev-1")
    assert created[0].calls == ["大海", "日落"]
    assert routes_asset_registry._query_embed_cache_snapshot()["misses"] == 2

    other_root = tmp_path / "other-root"
    other_root.mkdir()
    monkeypatch.setattr(
        routes_asset_registry.storage, "data_root", lambda: other_root
    )
    routes_asset_registry._encode_shot_query("大海", expected_model_version="stub-rev-1")
    assert len(created) == 2, "数据根变化须重建编码器单例"
    assert created[1].calls == ["大海"], "不同数据根不得命中旧根条目"
    assert routes_asset_registry._query_embed_cache_snapshot()["size"] == 3, (
        "键含数据根：同查询跨根各占一条（大海@根A／日落@根A／大海@根B）"
    )


def test_model_version_change_invalidates_whole_table(monkeypatch):
    created = _install_stub_embedder(monkeypatch)
    routes_asset_registry._encode_shot_query("大海", expected_model_version="stub-rev-1")
    routes_asset_registry._encode_shot_query("日落", expected_model_version="stub-rev-1")
    created[0].model_version = "stub-rev-2"
    routes_asset_registry._encode_shot_query("大海", expected_model_version="stub-rev-2")
    snapshot = routes_asset_registry._query_embed_cache_snapshot()
    assert created[0].calls == ["大海", "日落", "大海"], "版本变更后同查询须重算"
    assert snapshot["size"] == 1, "版本变更须整表失效而非只逐出新键"
    assert snapshot["model_version"] == "stub-rev-2"


def test_expected_version_mismatch_returns_none_without_poison(monkeypatch):
    created = _install_stub_embedder(monkeypatch)
    assert (
        routes_asset_registry._encode_shot_query(
            "大海", expected_model_version="other-rev"
        )
        is None
    ), "版本不符须返回 None（路由侧映射 query_vector_unavailable）"
    vector = routes_asset_registry._encode_shot_query(
        "大海", expected_model_version="stub-rev-1"
    )
    assert vector == (3.0, 0.0)  # len("大海")=2 → 2%7+1
    assert created[0].calls == ["大海"], "None 结果不得写入缓存"


def test_lru_eviction_respects_capacity(monkeypatch):
    created = _install_stub_embedder(monkeypatch)
    monkeypatch.setattr(routes_asset_registry, "_QUERY_EMBED_CACHE_MAX_ENTRIES", 2)
    for query in ("q1", "q2", "q3"):
        routes_asset_registry._encode_shot_query(query, expected_model_version="stub-rev-1")
    assert routes_asset_registry._query_embed_cache_snapshot()["size"] == 2
    routes_asset_registry._encode_shot_query("q1", expected_model_version="stub-rev-1")
    assert created[0].calls.count("q1") == 2, "被逐出键须重算"
    assert routes_asset_registry._query_embed_cache_snapshot()["size"] == 2


def test_status_exposes_query_cache_and_runtime(client, monkeypatch):
    _install_stub_embedder(monkeypatch)
    routes_asset_registry._encode_shot_query("大海", expected_model_version="stub-rev-1")
    response = client.get(STATUS_GET_API, headers=AUTH)
    assert response.status_code == 200, response.text
    body = response.json()
    assert body["query_cache"] == {
        "size": 1,
        "max_entries": 512,
        "hits": 0,
        "misses": 1,
        "model_version": "stub-rev-1",
    }
    runtime = body["runtime"]
    assert set(runtime) == {
        "torch_loaded",
        "torch_version",
        "torch_num_threads",
        "torch_num_interop_threads",
        "cuda_available",
        "cuda_device_count",
        "cuda_device_name",
    }
    assert isinstance(runtime["torch_loaded"], bool)
    if runtime["torch_loaded"]:
        assert isinstance(runtime["torch_num_threads"], int)


# ---------------------------------------------------------------------------
# 路由 perf 分阶段计时
# ---------------------------------------------------------------------------


def _prepare_vector_track(client, monkeypatch) -> list[_StubEmbedder]:
    _build_index_with_video(client)
    _enable_shot_vectors(client)
    _stub_ready_model_status(monkeypatch)
    _force_vector_enabled(monkeypatch)
    _write_index_metadata(model_id=DEFAULT_MODEL_ID, model_version="stub-rev-1")
    _stub_vector_queries(monkeypatch)
    return _install_stub_embedder(monkeypatch)


def _search(client: TestClient) -> dict:
    response = client.get(SHOT_API, params={"q": "大海", "limit": "10"}, headers=AUTH)
    assert response.status_code == 200, response.text
    return response.json()


def test_perf_present_on_vector_track_and_cache_hit_counts(client, monkeypatch):
    _prepare_vector_track(client, monkeypatch)
    body = _search(client)
    assert body["vector_track_degraded"] is False
    perf = body["perf"]
    assert set(perf) == PERF_KEYS
    for name in PERF_KEYS:
        assert isinstance(perf[name], float), f"{name} 应为毫秒浮点"
        assert perf[name] >= 0.0

    _search(client)
    snapshot = routes_asset_registry._query_embed_cache_snapshot()
    assert snapshot["hits"] == 1 and snapshot["misses"] == 1


def test_perf_shape_feature_disabled(client):
    _build_index_with_video(client)
    body = _search(client)
    assert body["vector_track_degraded"] is True
    assert body["vector_track_reason"] == "feature_disabled"
    perf = body["perf"]
    assert set(perf) == PERF_KEYS
    assert perf["embed_ms"] is None
    assert perf["docvec_ms"] is None
    assert perf["shotvec_ms"] is None
    assert isinstance(perf["fts_ms"], float)
    assert isinstance(perf["hydrate_ms"], float)


# ---------------------------------------------------------------------------
# 接口目录契约
# ---------------------------------------------------------------------------


def test_catalog_declares_perf_decision_and_examples():
    repo_root = Path(__file__).resolve().parents[3]
    catalog_path = repo_root / "docs" / "contracts" / "ASSET-REGISTRY-INTERFACE-CATALOG.yaml"
    catalog = yaml.safe_load(catalog_path.read_text(encoding="utf-8"))
    decision = catalog["decisions"]["shot_search_perf_timing"]
    assert "QIN-616b" in decision and "#930" in decision
    for key in PERF_KEYS:
        assert key in decision
    examples = catalog["shot_search_response_200"]["examples"]
    normal = examples["normal"]["perf"]
    degraded = examples["degraded"]["perf"]
    assert set(normal) == PERF_KEYS and set(degraded) == PERF_KEYS
    assert all(normal[key] is not None for key in PERF_KEYS)
    assert degraded["embed_ms"] is None
    assert degraded["docvec_ms"] is None
    assert degraded["shotvec_ms"] is None


# ---------------------------------------------------------------------------
# QA 复测回归钉（QIN-616b / #930）：进程重启后首请求不降级、命中恢复
# ---------------------------------------------------------------------------


def test_first_request_after_restart_not_degraded_and_hits_recover(
    client: TestClient, monkeypatch
):
    """QA 复测（c2bdecf）FAIL 钉死：服务进程重启后首个 ``/search/shots``
    不得降级丢命中，其后序列与基线逐项一致。

    编码器懒加载时 ``model_version`` 在推理前是 revision 占位（``"main"``），
    推理完成后才解析为索引真实 commit。缓存键、版本统计与
    ``expected_model_version`` 比较必须取**推理后**的编码器版本；取推理前
    快照会让首请求误判版本不符 → ``query_vector_unavailable`` 降级，且夹具
    与查询无词面重叠时命中整体丢失（第二次请求才恢复、并伴随冗余重推理
    ——QA A/B 对照抓到的正是该现象）。序列＝QA 复测四请求：首题→重复首题
    →新题→再查首题。
    """
    asset_id = _build_index_with_video(client)
    _enable_shot_vectors(client)
    _stub_ready_model_status(monkeypatch)
    _force_vector_enabled(monkeypatch)
    _write_index_metadata(
        model_id=DEFAULT_MODEL_ID,
        model_version=_LazyVersionStubEmbedder.RESOLVED_VERSION,
    )
    _stub_shot_vector_recall(monkeypatch, asset_id)
    created = _install_lazy_stub_embedder(monkeypatch)

    first_query = "沙漠落日 星辰"
    fresh_query = "雨夜 街灯 行人"

    def search(query: str) -> dict:
        response = client.get(SHOT_API, params={"q": query, "limit": 20}, headers=AUTH)
        assert response.status_code == 200, response.text
        return response.json()

    def cache() -> dict:
        return routes_asset_registry._query_embed_cache_snapshot()

    # 1) 首请求：触发懒加载推理，不得降级、命中必须恢复
    body = search(first_query)
    assert body["vector_track_degraded"] is False, "进程重启后首请求不得降级"
    assert body["vector_track_reason"] is None
    assert body["items"], "首请求命中不得丢失（向量召回面整体消失即回归）"
    assert {item["asset_id"] for item in body["items"]} == {asset_id}
    assert created[0].calls == [first_query]
    snapshot = cache()
    assert snapshot["model_version"] == _LazyVersionStubEmbedder.RESOLVED_VERSION, (
        "缓存版本必须取推理后的编码器版本（懒加载解析值），而非推理前占位"
    )
    assert (snapshot["size"], snapshot["hits"], snapshot["misses"]) == (1, 0, 1)

    # 2) 重复首题：精确键命中，不重推理，命中一致
    before = cache()
    body = search(first_query)
    after = cache()
    assert body["vector_track_degraded"] is False
    assert body["items"]
    assert created[0].calls == [first_query], "缓存命中不得再推理"
    assert (after["hits"] - before["hits"], after["misses"] - before["misses"]) == (1, 0)

    # 3) 新题：独立精确键，miss 推理一次，互不串扰
    before = cache()
    body = search(fresh_query)
    after = cache()
    assert body["vector_track_degraded"] is False
    assert created[0].calls == [first_query, fresh_query]
    assert (after["hits"] - before["hits"], after["misses"] - before["misses"]) == (0, 1)
    assert after["size"] == 2

    # 4) 再查首题：仍命中，序列中途无版本漂移
    before = cache()
    body = search(first_query)
    after = cache()
    assert body["vector_track_degraded"] is False
    assert body["items"]
    assert created[0].calls == [first_query, fresh_query]
    assert (after["hits"] - before["hits"], after["misses"] - before["misses"]) == (1, 0)

    final = cache()
    assert (final["size"], final["hits"], final["misses"]) == (2, 2, 2)
    assert final["model_version"] == _LazyVersionStubEmbedder.RESOLVED_VERSION
