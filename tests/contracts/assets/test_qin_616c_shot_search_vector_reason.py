"""QIN-616c：GET /search/shots 响应 vector_track_reason 字段契约。

覆盖（AC1/AC2）：
- 三态原因可辨识：开关未启用（feature_disabled）／权重缺失（model_not_ready）／
  查询向量未计算（query_vector_unavailable），各有独立断言；
- 附加降级分支：引擎向量轨未启用、索引模型不一致、查询向量计算异常、
  引擎侧查询降级、索引元数据缺失；
- 向后兼容：既有响应字段（items/shot_count/vector_track_degraded 等）语义不变，
  未降级时 vector_track_reason 为 null。

口径：reason 为稳定英文枚举字符串，只增不改；降级判定语义（vector_track_degraded）
不因本字段变化（#926 范围外不改判定语义）。
"""

from __future__ import annotations

import json
import re
from pathlib import Path
from types import SimpleNamespace

import pytest
import yaml
from fastapi.testclient import TestClient

from gw.api import routes_asset_registry
from gw.api.app import create_app
from gw.asset_registry import repository as repo
from gw.asset_registry.embedder import DEFAULT_MODEL_ID
from gw.core import sqlite_vec_engine as sqlite_vec_engine_module
from gw.core import storage
from gw.core.sqlite_vec_engine import SQLiteVecEngine

AUTH = {"Authorization": "Bearer cleanroom-test", "X-User-Role": "editor"}
SHOT_API = "/api/asset-registry/search/shots"

VIDEO_SEGMENTS = [
    {
        "start_sec": 0.0,
        "end_sec": 6.24,
        "tags": ["日出", "晨光"],
        "summary": "红日初升",
    },
    {
        "start_sec": 6.24,
        "end_sec": 21.05,
        "tags": ["大海", "海浪"],
        "summary": "海浪拍打沙滩",
    },
]


@pytest.fixture()
def client() -> TestClient:
    return TestClient(create_app())


def _build_index_with_video(client: TestClient) -> str:
    """登记一条带镜头切分的视频并建立检索索引，返回 asset_id。"""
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
                    "content": "video 风景 海滨 日出 晨光 大海 海浪 沙滩 足迹",
                }
            ]
        )
    return asset_id


def _search(client: TestClient) -> dict:
    response = client.get(SHOT_API, params={"q": "大海", "limit": "10"}, headers=AUTH)
    assert response.status_code == 200, response.text
    return response.json()


def _enable_shot_vectors(client: TestClient) -> None:
    response = client.post(
        "/api/asset-registry/shot-vectors/settings",
        headers=AUTH,
        json={"enabled": True},
    )
    assert response.status_code == 200, response.text


def _stub_ready_model_status(monkeypatch) -> None:
    """把模型状态桩成「依赖齐备且权重已缓存」，隔离下游分支。"""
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


def _force_vector_enabled(monkeypatch, **overrides) -> None:
    """沙箱无 sqlite-vec 扩展；强制打开向量轨以隔离测试后续分支。"""

    class _VectorEnabled(SQLiteVecEngine):
        def __enter__(self):
            engine = super().__enter__()
            engine.vector_enabled = True
            for name, value in overrides.items():
                setattr(engine, name, value)
            return engine

    monkeypatch.setattr(sqlite_vec_engine_module, "SQLiteVecEngine", _VectorEnabled)


def _write_index_metadata(*, model_id, model_version):
    db_path = storage.data_root() / repo.ASSET_SEARCH_INDEX_FILENAME
    with SQLiteVecEngine(db_path) as engine:
        engine.set_index_metadata(
            model_id=model_id,
            model_version=model_version,
            dimensions=engine.dimensions,
            quantization=None,
        )


# ---------------------------------------------------------------------------
# AC1：三态降级原因各有断言
# ---------------------------------------------------------------------------


def test_shot_search_reason_feature_disabled_by_default(client: TestClient):
    """开关未启用（默认态）：degraded=true 且原因为 feature_disabled。"""
    _build_index_with_video(client)
    body = _search(client)
    assert body["vector_track_degraded"] is True
    assert body["vector_track_reason"] == "feature_disabled"


def test_shot_search_reason_model_weights_missing(client: TestClient, monkeypatch):
    """开关已启用但依赖/权重缺失：原因为 model_not_ready。"""
    _build_index_with_video(client)
    _enable_shot_vectors(client)
    monkeypatch.setattr(
        repo,
        "shot_vector_model_status",
        lambda: {
            "model_id": DEFAULT_MODEL_ID,
            "revision": "main",
            "dependencies_ready": False,
            "missing_dependencies": ["torch"],
            "weights_cached": False,
            "data_root": str(storage.data_root() / "models" / "embeddings"),
            "weights_present": False,
            "snapshot_present": False,
            "ready": False,
        },
    )
    body = _search(client)
    assert body["vector_track_degraded"] is True
    assert body["vector_track_reason"] == "model_not_ready"


def test_shot_search_reason_query_vector_unavailable(client: TestClient, monkeypatch):
    """前序齐备但查询向量未计算（版本不匹配返回 None）：query_vector_unavailable。"""
    _build_index_with_video(client)
    _enable_shot_vectors(client)
    _stub_ready_model_status(monkeypatch)
    _force_vector_enabled(monkeypatch)
    _write_index_metadata(model_id=DEFAULT_MODEL_ID, model_version="test-rev")
    monkeypatch.setattr(
        routes_asset_registry,
        "_encode_shot_query",
        lambda query, *, expected_model_version: None,
    )
    body = _search(client)
    assert body["vector_track_degraded"] is True
    assert body["vector_track_reason"] == "query_vector_unavailable"


# ---------------------------------------------------------------------------
# 附加降级分支
# ---------------------------------------------------------------------------


def test_shot_search_reason_engine_vector_disabled(client: TestClient, monkeypatch):
    """开关与模型齐备但引擎向量轨未启用：engine_vector_disabled。"""

    class _VectorDisabled(SQLiteVecEngine):
        def __enter__(self):
            engine = super().__enter__()
            engine.vector_enabled = False
            return engine

    _build_index_with_video(client)
    _enable_shot_vectors(client)
    _stub_ready_model_status(monkeypatch)
    monkeypatch.setattr(sqlite_vec_engine_module, "SQLiteVecEngine", _VectorDisabled)
    _write_index_metadata(model_id=DEFAULT_MODEL_ID, model_version="test-rev")
    body = _search(client)
    assert body["vector_track_degraded"] is True
    assert body["vector_track_reason"] == "engine_vector_disabled"


def test_shot_search_reason_index_metadata_missing(client: TestClient, monkeypatch):
    """索引尚未写入元数据行：index_metadata_missing。"""
    import sqlite3

    _build_index_with_video(client)
    # 建索引时引擎会写入 model_id=None 的元数据行；删除以构造「元数据缺失」态。
    db_path = storage.data_root() / repo.ASSET_SEARCH_INDEX_FILENAME
    connection = sqlite3.connect(db_path)
    try:
        connection.execute("DELETE FROM mvp1_index_metadata")
        connection.commit()
    finally:
        connection.close()
    _enable_shot_vectors(client)
    _stub_ready_model_status(monkeypatch)
    _force_vector_enabled(monkeypatch)
    body = _search(client)
    assert body["vector_track_degraded"] is True
    assert body["vector_track_reason"] == "index_metadata_missing"


def test_shot_search_reason_index_model_mismatch(client: TestClient, monkeypatch):
    """索引模型与默认模型不一致：index_model_mismatch。"""
    _build_index_with_video(client)
    _enable_shot_vectors(client)
    _stub_ready_model_status(monkeypatch)
    _force_vector_enabled(monkeypatch)
    _write_index_metadata(model_id="other/embed-model", model_version="v1")
    encode_calls = []
    monkeypatch.setattr(
        routes_asset_registry,
        "_encode_shot_query",
        lambda query, *, expected_model_version: encode_calls.append(query),
    )
    body = _search(client)
    assert body["vector_track_degraded"] is True
    assert body["vector_track_reason"] == "index_model_mismatch"
    assert encode_calls == [], "模型不一致时不得计算查询向量"


def test_shot_search_reason_query_vector_encode_error(client: TestClient, monkeypatch):
    """查询向量计算抛异常：降级原因 query_vector_encode_error。"""

    def _boom(query, *, expected_model_version):
        raise RuntimeError("embedder broken")

    _build_index_with_video(client)
    _enable_shot_vectors(client)
    _stub_ready_model_status(monkeypatch)
    _force_vector_enabled(monkeypatch)
    _write_index_metadata(model_id=DEFAULT_MODEL_ID, model_version="test-rev")
    monkeypatch.setattr(routes_asset_registry, "_encode_shot_query", _boom)
    body = _search(client)
    assert body["vector_track_degraded"] is True
    assert body["vector_track_reason"] == "query_vector_encode_error"


def test_shot_search_reason_engine_search_degraded(client: TestClient, monkeypatch):
    """向量轨就绪、查询向量已计算，但引擎侧向量查询降级。"""
    _build_index_with_video(client)
    _enable_shot_vectors(client)
    _stub_ready_model_status(monkeypatch)

    class _VectorEnabledDegraded(SQLiteVecEngine):
        def __enter__(self):
            engine = super().__enter__()
            engine.vector_enabled = True
            return engine

        def search_vectors(self, query_vector, *, limit=20):
            self._vector_search_state.degraded = True
            return []

        def search_shot_vectors(self, query_vector, *, limit=100):
            self._vector_search_state.shot_degraded = True
            return []

    monkeypatch.setattr(
        sqlite_vec_engine_module, "SQLiteVecEngine", _VectorEnabledDegraded
    )
    _write_index_metadata(model_id=DEFAULT_MODEL_ID, model_version="test-rev")
    db_path = storage.data_root() / repo.ASSET_SEARCH_INDEX_FILENAME
    with SQLiteVecEngine(db_path) as engine:
        dimensions = engine.dimensions
    monkeypatch.setattr(
        routes_asset_registry,
        "_encode_shot_query",
        lambda query, *, expected_model_version: [0.5] * dimensions,
    )
    body = _search(client)
    assert body["vector_track_degraded"] is True
    assert body["vector_track_reason"] == "engine_vector_search_degraded"


# ---------------------------------------------------------------------------
# AC2：向后兼容 + 判定链单元测试
# ---------------------------------------------------------------------------


def test_shot_search_response_keeps_existing_fields(client: TestClient):
    """新增 vector_track_reason 不改变既有响应字段与语义。"""
    asset_id = _build_index_with_video(client)
    body = _search(client)
    for key in (
        "query",
        "granularity",
        "limit",
        "items",
        "shot_count",
        "transcript_count",
        "vector_track_degraded",
        "data_status",
        "data_gaps",
    ):
        assert key in body, f"既有字段缺失：{key}"
    assert body["vector_track_degraded"] is True
    assert body["granularity"] == "shot"
    assert body["shot_count"] >= 1
    assert body["items"][0]["asset_id"] == asset_id
    assert body["items"][0]["granularity"] == "shot"
    assert body["items"][0]["start_sec"] is not None


def test_shot_search_documents_normal_and_degraded_responses(client: TestClient):
    """AC3：机器可读的两处文档展示相同的完整 HTTP 200 响应。"""
    openapi = client.get("/openapi.json")
    assert openapi.status_code == 200
    response = openapi.json()["paths"][SHOT_API]["get"]["responses"]["200"]
    normal, degraded = (
        json.loads(example)
        for example in re.findall(r"```json\n(.*?)\n```", response["description"], re.S)
    )
    openapi_examples = {"normal": normal, "degraded": degraded}

    catalog_path = (
        Path(__file__).resolve().parents[3]
        / "docs/contracts/ASSET-REGISTRY-INTERFACE-CATALOG.yaml"
    )
    catalog = yaml.safe_load(catalog_path.read_text(encoding="utf-8"))
    documented_response = catalog["shot_search_response_200"]
    assert documented_response["endpoint"] == f"GET {SHOT_API}"
    assert documented_response["examples"] == openapi_examples
    # QIN-616b/#930 起响应含 perf 分阶段计时观测块（decisions.shot_search_perf_timing）。
    perf_normal = {
        "embed_ms": 12.345,
        "fts_ms": 8.102,
        "docvec_ms": 5.201,
        "shotvec_ms": 4.407,
        "hydrate_ms": 2.03,
    }
    perf_degraded = {
        "embed_ms": None,
        "fts_ms": 8.102,
        "docvec_ms": None,
        "shotvec_ms": None,
        "hydrate_ms": 2.03,
    }
    for name, is_degraded, reason in (
        ("normal", False, None),
        ("degraded", True, "feature_disabled"),
    ):
        expected = {
            "query": "海边日出",
            "granularity": "shot",
            "limit": 20,
            "items": [],
            "shot_count": 0,
            "transcript_count": 0,
            "vector_track_degraded": is_degraded,
            "vector_track_reason": reason,
            "perf": perf_normal if not is_degraded else perf_degraded,
            "data_status": "ok",
            "data_gaps": [],
        }
        assert openapi_examples[name] == expected


def test_shot_vector_readiness_unit_branches():
    """判定链单元测试：覆盖 HTTP 难以构造的分支（维数不一致等）。"""
    readiness = routes_asset_registry._shot_vector_readiness
    ready_model = {"ready": True}

    # 开关未启用
    ready, reason = readiness(
        feature_enabled=False,
        model_status={"ready": False},
        engine=SimpleNamespace(vector_enabled=True, dimensions=384),
        index_metadata=None,
    )
    assert (ready, reason) == (False, "feature_disabled")

    # 模型未就绪优先于引擎状态
    ready, reason = readiness(
        feature_enabled=True,
        model_status={"ready": False},
        engine=SimpleNamespace(vector_enabled=False, dimensions=384),
        index_metadata=None,
    )
    assert (ready, reason) == (False, "model_not_ready")

    # 引擎向量轨未启用
    ready, reason = readiness(
        feature_enabled=True,
        model_status=ready_model,
        engine=SimpleNamespace(vector_enabled=False, dimensions=384),
        index_metadata=SimpleNamespace(model_id=DEFAULT_MODEL_ID, dimensions=384),
    )
    assert (ready, reason) == (False, "engine_vector_disabled")

    # 索引元数据缺失 / model_id 缺失
    ready, reason = readiness(
        feature_enabled=True,
        model_status=ready_model,
        engine=SimpleNamespace(vector_enabled=True, dimensions=384),
        index_metadata=None,
    )
    assert (ready, reason) == (False, "index_metadata_missing")
    ready, reason = readiness(
        feature_enabled=True,
        model_status=ready_model,
        engine=SimpleNamespace(vector_enabled=True, dimensions=384),
        index_metadata=SimpleNamespace(model_id=None, dimensions=384),
    )
    assert (ready, reason) == (False, "index_model_id_missing")

    # 维数不一致
    ready, reason = readiness(
        feature_enabled=True,
        model_status=ready_model,
        engine=SimpleNamespace(vector_enabled=True, dimensions=256),
        index_metadata=SimpleNamespace(model_id=DEFAULT_MODEL_ID, dimensions=384),
    )
    assert (ready, reason) == (False, "index_dimension_mismatch")

    # 全部齐备
    ready, reason = readiness(
        feature_enabled=True,
        model_status=ready_model,
        engine=SimpleNamespace(vector_enabled=True, dimensions=384),
        index_metadata=SimpleNamespace(model_id=DEFAULT_MODEL_ID, dimensions=384),
    )
    assert (ready, reason) == (True, None)
