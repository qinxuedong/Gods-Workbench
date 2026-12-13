"""QIN-616f（Issue #935）④ 请求级提升契约：停用来源根每请求至多计算一次。

出处：这两个用例原插入于 tests/contracts/assets/test_mvp1_t6_shot_search.py
尾部，按兵部裁定（2026-12-13 裁定三条件二、裁定四更正一）迁至本独立文件；
t6 还原为与基线 7462766 逐字节一致。第二个用例按裁定更名，避免与封存的对
方版本同名用例混淆（归属候刑部审计）。本文件全部内容均为承办人自写；
辅助函数（client/_import_video/_build_index）与 t6 基线版同构，不依赖任何
封存件或对方产物。
"""

from __future__ import annotations

from pathlib import Path

import pytest
from fastapi.testclient import TestClient

from gw.api.app import create_app
from gw.asset_registry import repository as repo
from gw.core import storage
from gw.core.sqlite_vec_engine import SQLiteVecEngine

AUTH = {"Authorization": "Bearer cleanroom-test", "X-User-Role": "editor"}
SHOT_API = "/api/asset-registry/search/shots"


@pytest.fixture()
def client() -> TestClient:
    return TestClient(create_app())


def _import_video(client: TestClient, *, segments: list[dict]) -> str:
    payload = {
        "name": "海边日出.mp4",
        "kind": "video",
        "frame_rate": 25.0,
        "duration": 35.0,
        "tags": ["风景", "海滨"],
        "metadata": {"frame_rate": 25.0, "duration": 35.0, "video_segments": segments},
    }
    response = client.post(
        "/api/asset-registry/assets/import", headers=AUTH, json={"items": [payload]}
    )
    assert response.status_code == 200, response.text
    return response.json()["asset_ids"][0]


def _build_index(documents: list[dict]) -> Path:
    """在隔离数据根下建立真实检索索引文件（文档级，镜头行留空）。"""
    db_path = storage.data_root() / repo.ASSET_SEARCH_INDEX_FILENAME
    db_path.parent.mkdir(parents=True, exist_ok=True)
    with SQLiteVecEngine(db_path) as engine:
        engine.batch_upsert_documents(documents)
    return db_path


# ---------------------------------------------------------------------------
# ④ 请求级提升：停用来源根每请求至多一次
# ---------------------------------------------------------------------------


def test_visible_asset_from_snapshot_reuses_provided_removed_root_ids(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """④ 单元：显式传 removed_root_ids 时零重算；不传时回落缓存重算（保留基线行为）。"""
    calls: list[int] = []

    def fake_removed() -> set[str]:
        calls.append(1)
        return {"root-gone"}

    monkeypatch.setattr(repo, "_removed_root_ids_for_search", fake_removed)

    def no_hidden(_asset: dict) -> bool:
        return False

    snapshot = {
        "assets": {
            "a-alive": {"root_id": "root-alive", "root_availability": "active"},
            "a-gone": {"root_id": "root-gone", "root_availability": "active"},
        }
    }
    # 显式非空集合：命中移除规则 → None，且零重算
    assert (
        repo.visible_asset_from_snapshot(
            snapshot, "a-gone", hidden_filter=no_hidden, removed_root_ids={"root-gone"}
        )
        is None
    )
    assert calls == []
    # 显式空集合：未移除 → 返回记录，零重算
    alive = repo.visible_asset_from_snapshot(
        snapshot, "a-alive", hidden_filter=no_hidden, removed_root_ids=set()
    )
    assert alive is not None
    assert alive["root_id"] == "root-alive"
    assert calls == []
    # root_availability=removed 显式空集合下仍无条件移除
    flagged = {
        "assets": {"a-flag": {"root_id": "root-x", "root_availability": "removed"}}
    }
    assert (
        repo.visible_asset_from_snapshot(
            flagged, "a-flag", hidden_filter=no_hidden, removed_root_ids=set()
        )
        is None
    )
    assert calls == []
    # 不传：回落重算（保留基线行为），命中移除集合
    assert (
        repo.visible_asset_from_snapshot(snapshot, "a-gone", hidden_filter=no_hidden)
        is None
    )
    assert len(calls) == 1


def test_single_search_shots_request_hoists_removed_root_ids(
    client: TestClient, monkeypatch: pytest.MonkeyPatch
) -> None:
    """④ 集成：单次 GET /search/shots 不得逐命中重算停用来源根。

    提升后调用点预算：handler 一次＋关键词召回内部至多一次＝≤2。旧实现为
    1＋1＋命中数 次（逐命中 visible_asset_from_snapshot 重算三文件签名），
    命中 ≥1 时即 ≥3，必被本断言抓住。
    """
    segments = [
        {"start_sec": 0.0, "end_sec": 2.0, "tags": ["风景"], "summary": "海边日出"}
    ]
    asset_id = _import_video(client, segments=segments)
    _build_index(
        [{"asset_id": asset_id, "title": "海边日出.mp4", "content": "风景 海边 日出"}]
    )
    calls = 0
    real = repo._removed_root_ids_for_search

    def counting() -> set[str]:
        nonlocal calls
        calls += 1
        return real()

    monkeypatch.setattr(repo, "_removed_root_ids_for_search", counting)
    hits = client.get(SHOT_API, params={"q": "风景"}, headers=AUTH)
    assert hits.status_code == 200, hits.text
    body = hits.json()
    assert body["items"], "查询必须产生命中，否则逐条目循环未被覆盖"
    assert calls <= 2, f"单次请求重算停用来源根 {calls} 次，提升失效"
