"""QIN-727（#982）：内容级标签 FTS5 检索投影、增量刷新与治理建议 tagging 契约。"""

from __future__ import annotations

import hashlib
from pathlib import Path
from types import SimpleNamespace

import pytest
from fastapi.testclient import TestClient

from gw.api.app import create_app
from gw.asset_registry import governance
from gw.asset_registry import repository as repo
from gw.asset_registry import store as registry_store
from gw.core import storage
from gw.core.errors import CleanroomException
from gw.core.sqlite_vec_engine import SQLiteVecEngine

EDITOR = {"Authorization": "Bearer cleanroom-test", "X-User-Role": "editor"}
SECRET = "[REDACTED_SECRET]"  # noqa: S105  # 测试用例固定占位凭据或常量，非真实密钥


def _clear_governance_cache() -> None:
    governance._GOVERNANCE_CACHE.clear()
    governance._GOVERNANCE_JSON_CACHE.clear()


@pytest.fixture(autouse=True)
def registry_runtime():
    repo._REGISTRY_SNAPSHOT_CACHE = None
    repo._SNAPSHOT_PATHS_CACHE = None
    repo._REMOVED_ROOTS_CACHE = None
    _clear_governance_cache()
    registry_store.close_cached_writers()
    yield
    registry_store.close_cached_writers()
    _clear_governance_cache()
    repo._REGISTRY_SNAPSHOT_CACHE = None
    repo._SNAPSHOT_PATHS_CACHE = None
    repo._REMOVED_ROOTS_CACHE = None


def _fake_provider_service():
    snapshot = SimpleNamespace(
        providers=[
            {
                "provider_id": "provider-local",
                "enabled": True,
                "chat_models": ["vision-model"],
                "api_key": SECRET,
            },
        ]
    )
    return SimpleNamespace(get_snapshot=lambda: snapshot)


@pytest.fixture()
def provider_whitelist(monkeypatch):
    monkeypatch.setattr("gw.settings.default_provider_service", _fake_provider_service())
    monkeypatch.setattr(
        "gw.settings.chat.complete_messages",
        lambda *_args, **_kwargs: pytest.fail("内容标签链路不得发起模型外呼"),
    )


@pytest.fixture()
def client(provider_whitelist):
    with TestClient(create_app()) as test_client:
        yield test_client


def _asset(asset_id: str, *, version: int = 1, content_labels=None, **extra):
    record = {
        "asset_id": asset_id,
        "root_id": "root_a",
        "storage_root_id": "root_a",
        "canonical_relpath": f"clips/{asset_id}.png",
        "display_path": f"clips/{asset_id}.png",
        "name": f"{asset_id}.png",
        "kind": "indexed",
        "size_bytes": 128,
        "modified_at": "2026-01-01T00:00:00Z",
        "metadata": {},
        "tags": [],
        "version": version,
        "created_at": "2026-01-01T00:00:00Z",
        "updated_at": "2026-01-01T00:00:00Z",
    }
    if content_labels is not None:
        record["content_labels"] = content_labels
    record.update(extra)
    return record


def _seed(assets: dict, *, revision: int = 5):
    raw = repo._blank()
    raw["revision"] = revision
    raw["assets"] = assets
    storage.save(repo.NS_REGISTRY, raw)
    repo._REGISTRY_SNAPSHOT_CACHE = None
    repo._SNAPSHOT_PATHS_CACHE = None
    repo._REMOVED_ROOTS_CACHE = None
    _clear_governance_cache()


def _fts_asset_ids(query: str) -> list[str]:
    db_path = storage.data_root() / repo.ASSET_SEARCH_INDEX_FILENAME
    with SQLiteVecEngine(db_path) as engine:
        return [match.asset_id for match in engine.search_fts(query, limit=20)]


# ---------------------------------------------------------------------------
# AC1：FTS5 检索投影（auto/confirmed 进入召回，rejected 屏蔽，增量刷新不重编码向量）
# ---------------------------------------------------------------------------


def test_ac1_fts_projection_includes_auto_and_confirmed_excludes_rejected():
    asset = _asset(
        "ast_fts_1",
        content_labels=[
            {
                "label": "霓虹雨夜",
                "source": "vlm",
                "confidence": 0.91,
                "status": "auto",
                "model": "vision-model",
                "updated_at": "2026-01-01T00:00:00Z",
            },
            {
                "label": "赛博天桥",
                "source": "manual",
                "confidence": None,
                "status": "confirmed",
                "model": None,
                "updated_at": "2026-01-01T00:00:00Z",
            },
            {
                "label": "错误误检标签",
                "source": "vlm",
                "confidence": 0.42,
                "status": "rejected",
                "model": "vision-model",
                "updated_at": "2026-01-01T00:00:00Z",
            },
        ],
    )
    _seed({"ast_fts_1": asset})
    repo._upsert_asset_search_documents([asset])

    assert "ast_fts_1" in _fts_asset_ids("霓虹雨夜")
    assert "ast_fts_1" in _fts_asset_ids("赛博天桥")
    assert "ast_fts_1" not in _fts_asset_ids("错误误检标签")


def test_ac1_label_mutation_incrementally_updates_fts_without_vector_reencode(
    client: TestClient, monkeypatch
):
    asset = _asset(
        "ast_fts_inc",
        version=2,
        content_labels=[
            {
                "label": "古风灯笼",
                "source": "vlm",
                "confidence": 0.88,
                "status": "auto",
                "model": "vision-model",
                "updated_at": "2026-01-01T00:00:00Z",
            }
        ],
    )
    _seed({"ast_fts_inc": asset})
    repo._upsert_asset_search_documents([asset])

    # 预先写入哨兵 vector_hash，并禁止任何向量编码调用，确保标签变更绝不触发全库向量重编码。
    db_path = storage.data_root() / repo.ASSET_SEARCH_INDEX_FILENAME
    with SQLiteVecEngine(db_path) as engine:
        assert engine._DOCUMENTS == "c18_documents"
        engine._db.execute(
            f"UPDATE {engine._DOCUMENTS} SET vector_hash=? WHERE asset_id=?",  # noqa: S608 - 固定内部表名常量已断言
            ("sentinel-vector-hash-001", "ast_fts_inc"),
        )
        engine._db.commit()

    monkeypatch.setattr(
        repo,
        "refresh_asset_shot_vectors",
        lambda *_a, **_kw: pytest.fail("content_labels 变更不得触发镜头向量重编码"),
    )
    monkeypatch.setattr(
        "gw.asset_registry.embedder.LocalMultimodalEmbedder",
        lambda *_a, **_kw: pytest.fail("content_labels 变更不得初始化多模态向量编码器"),
    )

    assert "ast_fts_inc" in _fts_asset_ids("古风灯笼")

    # 人工拒标「古风灯笼」并手动补充「青瓦飞檐」
    resp = client.put(
        "/api/asset-registry/assets/ast_fts_inc/content-labels",
        headers=EDITOR,
        json={
            "expected_version": 2,
            "labels": [
                {"label": "古风灯笼", "status": "rejected"},
                {"label": "青瓦飞檐", "status": "confirmed"},
            ],
        },
    )
    assert resp.status_code == 200
    assert resp.json()["version"] == 3

    # 增量 FTS5 刷新生效：rejected 立即从召回移除，confirmed 立即进入召回
    assert "ast_fts_inc" not in _fts_asset_ids("古风灯笼")
    assert "ast_fts_inc" in _fts_asset_ids("青瓦飞檐")

    # 自动写入新标签同样增量刷新 FTS5
    merged = repo.merge_auto_content_labels(
        "ast_fts_inc",
        expected_version=3,
        provider_id="provider-local",
        model="vision-model",
        labels=[{"label": "细雨石阶", "confidence": 0.93}],
    )
    assert merged["version"] == 4
    assert "ast_fts_inc" in _fts_asset_ids("细雨石阶")
    assert "ast_fts_inc" not in _fts_asset_ids("古风灯笼")

    # 既有 vector_hash 原封不动
    with SQLiteVecEngine(db_path) as engine:
        assert engine._DOCUMENTS == "c18_documents"
        row = engine._db.execute(
            f"SELECT vector_hash FROM {engine._DOCUMENTS} WHERE asset_id=?",  # noqa: S608 - 固定内部表名常量已断言
            ("ast_fts_inc",),
        ).fetchone()
        assert row is not None
        assert row["vector_hash"] == "sentinel-vector-hash-001"


# ---------------------------------------------------------------------------
# AC2：治理建议 tagging 真实消费待审校/推荐 content_labels（只建议，不自动改写或删源文件）
# ---------------------------------------------------------------------------


def test_ac2_governance_tagging_consumes_pending_auto_content_labels_safely(tmp_path: Path):
    source_file = tmp_path / "shot_01.png"
    original_bytes = b"gw-qin-727-original-source-bytes"
    source_file.write_bytes(original_bytes)
    original_sha = hashlib.sha256(original_bytes).hexdigest()

    asset_pending = _asset(
        "ast_gov_auto",
        version=3,
        absolute_path=str(source_file),
        content_labels=[
            {
                "label": "逆光剪影",
                "source": "vlm",
                "confidence": 0.87,
                "status": "auto",
                "model": "vision-model",
                "updated_at": "2026-01-01T00:00:00Z",
            },
            {
                "label": "已确认标签",
                "source": "manual",
                "confidence": None,
                "status": "confirmed",
                "model": None,
                "updated_at": "2026-01-01T00:00:00Z",
            },
            {
                "label": "已屏蔽标签",
                "source": "vlm",
                "confidence": 0.25,
                "status": "rejected",
                "model": "vision-model",
                "updated_at": "2026-01-01T00:00:00Z",
            },
        ],
    )
    asset_done = _asset(
        "ast_gov_done",
        version=1,
        content_labels=[
            {
                "label": "无需重复建议",
                "source": "manual",
                "confidence": None,
                "status": "confirmed",
                "model": None,
                "updated_at": "2026-01-01T00:00:00Z",
            }
        ],
    )
    _seed({"ast_gov_auto": asset_pending, "ast_gov_done": asset_done})

    listing = governance.build_suggestions()
    tagging_items = listing["suggestions"]["tagging"]
    cl_items = [
        item for item in tagging_items if item.get("source") == "content_labels"
    ]
    assert len(cl_items) == 1
    entry = cl_items[0]
    assert entry["asset_id"] == "ast_gov_auto"
    assert entry["asset_version"] == 3
    assert entry["suggested_tags"] == ["逆光剪影"]
    assert entry["content_labels"][0]["label"] == "逆光剪影"
    assert entry["content_labels"][0]["status"] == "auto"

    # 仅生成建议，绝不自动写入注册表，也绝不修改或删除磁盘源文件
    before_confirm = repo.get_content_labels("ast_gov_auto")
    assert before_confirm["version"] == 3
    assert {
        item["label"]: item["status"] for item in before_confirm["content_labels"]
    } == {
        "逆光剪影": "auto",
        "已确认标签": "confirmed",
        "已屏蔽标签": "rejected",
    }
    assert source_file.is_file()
    assert hashlib.sha256(source_file.read_bytes()).hexdigest() == original_sha

    # 确认时版本冲突返回 409 VERSION_CONFLICT
    with pytest.raises(CleanroomException) as exc_info:
        governance.confirm_suggestion(entry["suggestion_id"], expected_version=2)
    assert exc_info.value.status_code == 409
    assert exc_info.value.code == "VERSION_CONFLICT"

    # 人工显式确认后升级为 confirmed，再次列出建议时该待审校建议消失
    confirmed = governance.confirm_suggestion(
        entry["suggestion_id"], expected_version=3, operator="tester"
    )
    assert confirmed["confirmation"]["kind"] == "tagging"
    after_confirm = repo.get_content_labels("ast_gov_auto")
    assert after_confirm["version"] == 4
    assert {
        item["label"]: item["status"] for item in after_confirm["content_labels"]
    }["逆光剪影"] == "confirmed"
    assert source_file.is_file()
    assert hashlib.sha256(source_file.read_bytes()).hexdigest() == original_sha

    _clear_governance_cache()
    after_listing = governance.build_suggestions()
    assert not [
        item
        for item in after_listing["suggestions"]["tagging"]
        if item.get("source") == "content_labels"
        and item.get("asset_id") == "ast_gov_auto"
    ]
