"""QIN-616g（#936）：首推理窗口缓存统计 model_version 不泄漏占位 main 的契约测试。"""

from __future__ import annotations

import threading

import pytest
from fastapi.testclient import TestClient

from gw.api import routes_asset_registry
from gw.api.app import create_app
from gw.asset_registry import embedder as embedder_module

HEADERS = {"Authorization": "Bearer cleanroom-test", "X-User-Role": "editor"}


@pytest.fixture(autouse=True)
def _isolated_embed_cache(tmp_path, monkeypatch):
    monkeypatch.setenv("GW_RUNTIME_MODE", "test")
    monkeypatch.setenv("GW_DATA_DIR", str(tmp_path / "gw-data"))
    monkeypatch.setenv("GW_LOCAL_AUTH_DB", str(tmp_path / "gw-auth" / "auth.sqlite3"))
    monkeypatch.setenv("GW_VIDEO_DATA_DIR", str(tmp_path / "gw-video"))
    monkeypatch.setenv("GW_AUTH_MODE", "local")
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


def test_first_inference_window_reports_resolving_instead_of_main(monkeypatch):
    """首推理完成前，/shot-vectors/status 的 query_cache.model_version 不得回报 main。"""
    entered = threading.Event()
    release = threading.Event()
    resolved_rev = "36e679e677a01234567890abcdef"

    class _BlockingLazyEmbedder:
        def __init__(self, model_id, data_root=None):  # noqa: ANN001
            self.model_id = model_id
            self.model_version = embedder_module.DEFAULT_REVISION  # "main"
            self.calls: list[str] = []

        def encode_text(self, text: str) -> list[float]:
            self.calls.append(text)
            entered.set()
            assert release.wait(timeout=5.0), "测试未及时放行首推理"
            self.model_version = resolved_rev
            return [0.25] * 512

    monkeypatch.setattr(embedder_module, "LocalMultimodalEmbedder", _BlockingLazyEmbedder)

    with TestClient(create_app()) as client:
        result: dict[str, object] = {}

        def _run_encode() -> None:
            result["vec"] = routes_asset_registry._encode_shot_query(
                "海边日出", expected_model_version=resolved_rev
            )

        worker = threading.Thread(target=_run_encode)
        worker.start()
        try:
            assert entered.wait(timeout=5.0), "编码器未进入首推理窗口"
            mid_status = client.get(
                "/api/asset-registry/shot-vectors/status", headers=HEADERS
            )
            assert mid_status.status_code == 200
            mid_cache = mid_status.json()["query_cache"]
            assert mid_cache["model_version"] == "resolving", mid_cache
            assert mid_cache["model_version"] != embedder_module.DEFAULT_REVISION
        finally:
            release.set()
            worker.join(timeout=5.0)

        assert result["vec"] == tuple([0.25] * 512)
        after_status = client.get(
            "/api/asset-registry/shot-vectors/status", headers=HEADERS
        )
        assert after_status.status_code == 200
        after_cache = after_status.json()["query_cache"]
        assert after_cache["model_version"] == resolved_rev
        assert (after_cache["size"], after_cache["hits"], after_cache["misses"]) == (
            1,
            0,
            1,
        )

        # 命中缓存不再回退为 resolving，且不重复调用推理
        hit_vec = routes_asset_registry._encode_shot_query(
            "海边日出", expected_model_version=resolved_rev
        )
        assert hit_vec == tuple([0.25] * 512)
        # 新查询未命中但版本已解析，统计保持已解析版本而非闪烁为 resolving
        entered.clear()
        release.set()
        miss_vec = routes_asset_registry._encode_shot_query(
            "夜景车流", expected_model_version=resolved_rev
        )
        assert miss_vec == tuple([0.25] * 512)
        final_cache = client.get(
            "/api/asset-registry/shot-vectors/status", headers=HEADERS
        ).json()["query_cache"]
        assert final_cache["model_version"] == resolved_rev
        assert (final_cache["size"], final_cache["hits"], final_cache["misses"]) == (
            2,
            1,
            2,
        )


def test_first_inference_error_restores_none_instead_of_sticking_resolving(monkeypatch):
    """首推理异常中断时，model_version 恢复为 None，不滞留在 resolving。"""

    class _FailingEmbedder:
        def __init__(self, model_id, data_root=None):  # noqa: ANN001
            self.model_id = model_id
            self.model_version = embedder_module.DEFAULT_REVISION

        def encode_text(self, text: str) -> list[float]:
            del text
            raise embedder_module.EmbeddingUnavailableError("模拟首推理失败")

    monkeypatch.setattr(embedder_module, "LocalMultimodalEmbedder", _FailingEmbedder)

    with pytest.raises(embedder_module.EmbeddingUnavailableError):
        routes_asset_registry._encode_shot_query(
            "失败查询", expected_model_version="rev-x"
        )
    snap = routes_asset_registry._query_embed_cache_snapshot()
    assert snap["model_version"] is None
    assert (snap["size"], snap["hits"], snap["misses"]) == (0, 0, 1)
