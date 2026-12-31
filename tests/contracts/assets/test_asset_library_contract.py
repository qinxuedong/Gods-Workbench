"""Phase 12 A1 素材库与本地素材真实接入契约回归。

覆盖 docs/contracts/ASSET-LIBRARY-B4-INTERFACE-CATALOG.yaml 与
LOCAL-ASSET-INTERFACE-CATALOG.yaml 声明的 40 个操作：

- 未认证一律 401（认证先于参数校验）；
- 只读角色写操作一律 403；
- 写→读回真实生效；删除后不再返回；
- 本机文件严格锚定 GW_ALLOWED_ROOTS，未配置 403，越界 403 且不回显原路径；
- 重启用例：同一 GW_DATA_DIR 下新实例可读回上一实例写入的数据。
"""

from __future__ import annotations

import base64
import hashlib
import json
import os
import re
import threading
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path

import pytest
from fastapi.testclient import TestClient

from gw.api.app import create_app

ROOT = Path(__file__).resolve().parents[3]
CATALOGS = (
    ROOT / "docs/contracts/ASSET-LIBRARY-B4-INTERFACE-CATALOG.yaml",
    ROOT / "docs/contracts/LOCAL-ASSET-INTERFACE-CATALOG.yaml",
)
FIXTURES = ROOT / "docs/fixtures"
EDITOR = {"Authorization": "Bearer cleanroom-test", "X-User-Role": "editor"}
READONLY = {"Authorization": "Bearer cleanroom-test", "X-User-Role": "readonly"}

#: 四条需要真实文件系统准入的操作（未配置 GW_ALLOWED_ROOTS 时必须 403）。
FILE_OPS = {
    ("GET", "/api/asset-file-info"),
    ("POST", "/api/asset-file-reveal"),
    ("POST", "/api/asset-library/workflows/upload"),
    ("POST", "/api/local-assets/upload"),
}


def _pairs() -> list[tuple[str, str]]:
    pairs: list[tuple[str, str]] = []
    for catalog in CATALOGS:
        text = catalog.read_text(encoding="utf-8-sig")
        pairs.extend(re.findall(r"\s+method: (\w+)\n\s+path: (\S+)", text))
    return pairs


def _path(path: str) -> str:
    """把归一化占位符替换为可用样例值。"""
    replacements = {
        "{p}": "sample-id",
        "asset_id={asset_id}": "asset_id=asset_0001",
    }
    for old, new in replacements.items():
        path = path.replace(old, new)
    return path


def _client() -> TestClient:
    return TestClient(create_app())


def _register_text_asset(client: TestClient, path: Path) -> str:
    imported = client.post(
        "/api/asset-registry/assets/import",
        headers=EDITOR,
        json={"items": [{"name": path.name, "kind": "document"}]},
    )
    assert imported.status_code == 200, imported.text
    asset_id = imported.json()["asset_ids"][0]
    revision = client.get("/api/asset-registry", headers=EDITOR).json()["revision"]
    updated = client.patch(
        f"/api/asset-registry/assets/{asset_id}",
        headers=EDITOR,
        json={"display_path": str(path), "expected_version": revision},
    )
    assert updated.status_code == 200, updated.text
    return asset_id


def _payload(method: str):
    return {} if method in {"PATCH", "POST", "DELETE", "PUT"} else None


def test_b4_contract_and_fixtures_are_complete():
    """契约必须覆盖 40 个方法+路径，且夹具齐备。"""
    fixture = json.loads((FIXTURES / "asset-library-route-matrix.json").read_text(encoding="utf-8"))
    assert fixture["block"] == "B4"
    assert fixture["path_count"] == 30
    assert fixture["method_path_count"] == 40
    pairs = _pairs()
    assert len(pairs) == 40
    assert len({path for _, path in pairs}) == 30
    for name in ("asset-library-route-matrix.json", "asset-library-empty-state.json"):
        assert (FIXTURES / name).is_file()


def test_b4_all_operations_require_authentication_first():
    """认证必须先于参数校验：未认证一律 401，不泄漏参数细节。"""
    with _client() as client:
        for method, normalized in _pairs():
            path = _path(normalized)
            payload = _payload(method)
            response = (client.request(method, path, json=payload) if payload is not None
                        else client.request(method, path))
            assert response.status_code == 401, (method, path, response.text)


def test_b4_write_operations_reject_readonly_role():
    """只读角色写操作一律 403。"""
    with _client() as client:
        for method, normalized in _pairs():
            if method not in {"POST", "PATCH", "DELETE", "PUT"}:
                continue
            path = _path(normalized)
            response = client.request(method, path, headers=READONLY, json={})
            assert response.status_code == 403, (method, path, response.text)


def test_b4_file_operations_fail_closed_without_allowed_roots():
    """未配置 GW_ALLOWED_ROOTS 时本机文件操作必须 403，且不回显原始路径。"""
    payload = {"path": "C:/outside/secret.txt", "avatar_path": "C:/outside/secret.txt",
               "content_base64": base64.b64encode(b"x").decode()}
    with _client() as client:
        for method, path in FILE_OPS:
            if method == "GET":
                response = client.get(path, headers=EDITOR, params={"path": payload["path"]})
            else:
                response = client.request(method, path, headers=EDITOR, json=payload)
            assert response.status_code == 403, (method, path, response.text)
            assert "secret.txt" not in response.text
            assert response.json()["detail"]["code"] in {
                "LOCAL_FILE_ACCESS_NOT_ADMITTED", "INVALID_PATH",
            }


def test_b4_file_operations_reject_path_traversal(tmp_path, monkeypatch):
    """即使配置了允许根目录，越界路径仍必须 403 且不回显原始路径。"""
    allowed = tmp_path / "allowed"
    allowed.mkdir()
    monkeypatch.setenv("GW_ALLOWED_ROOTS", str(allowed))
    with _client() as client:
        outside = tmp_path / "outside" / "secret.txt"
        response = client.get("/api/asset-file-info", headers=EDITOR, params={"path": str(outside)})
        assert response.status_code == 403, response.text
        assert "secret.txt" not in response.text
        traversal = client.post("/api/asset-file-reveal", headers=EDITOR,
                                json={"path": str(allowed / ".." / "outside" / "x.txt")})
        assert traversal.status_code == 403, traversal.text


def test_b4_file_info_returns_real_metadata(tmp_path, monkeypatch):
    """真实文件应返回真实体积与图片宽高。"""
    from PIL import Image

    allowed = tmp_path / "allowed"
    allowed.mkdir()
    monkeypatch.setenv("GW_ALLOWED_ROOTS", str(allowed))
    image_path = allowed / "shot.png"
    Image.new("RGB", (37, 19), (10, 10, 10)).save(image_path)
    with _client() as client:
        response = client.get("/api/asset-file-info", headers=EDITOR, params={"path": str(image_path)})
    assert response.status_code == 200, response.text
    body = response.json()
    assert body["width"] == 37 and body["height"] == 19
    assert body["size_bytes"] == image_path.stat().st_size
    assert body["display_path"] == "shot.png"


def test_b4_local_asset_write_read_delete_roundtrip(tmp_path, monkeypatch):
    """移动/删除后磁盘、索引 GET 与新应用实例读回必须一致。"""
    allowed = tmp_path / "allowed"
    allowed.mkdir()
    monkeypatch.setenv("GW_ALLOWED_ROOTS", str(allowed))
    target = allowed / "clip.bin"
    payload = {"path": str(target), "content_base64": base64.b64encode(b"hello-asset").decode()}
    with _client() as client:
        uploaded = client.post("/api/local-assets/upload", headers=EDITOR, json=payload)
        assert uploaded.status_code == 201, uploaded.text
        assert target.read_bytes() == b"hello-asset"
        listed = client.get("/api/local-assets", headers=EDITOR).json()
        assert listed["count"] == 1
        asset_id = listed["items"][0]["asset_id"]

        target2 = allowed / "clip2.bin"
        moved = client.post("/api/local-assets/move", headers=EDITOR,
                            json={"source": str(target), "target": str(target2)})
        assert moved.status_code == 200, moved.text
        assert target2.read_bytes() == b"hello-asset" and not target.exists()
        assert moved.json()["asset_id"] == asset_id
        after_move = client.get("/api/local-assets", headers=EDITOR).json()
        assert after_move["count"] == 1
        assert after_move["items"][0]["asset_id"] == asset_id
        assert after_move["items"][0]["display_path"] == "clip2.bin"
        assert all(item["display_path"] != "clip.bin" for item in after_move["items"])

    # 新建应用实例读回证明不是仅依赖当前路由对象内存。
    with _client() as restarted:
        after_restart = restarted.get("/api/local-assets", headers=EDITOR).json()
        assert after_restart["count"] == 1
        assert after_restart["items"][0]["asset_id"] == asset_id
        assert after_restart["items"][0]["display_path"] == "clip2.bin"
        deleted = restarted.post("/api/local-assets/delete", headers=EDITOR,
                                 json={"paths": [str(allowed / "clip2.bin")]})
        assert deleted.status_code == 200, deleted.text
        assert deleted.json()["deleted"] == ["clip2.bin"]
        assert deleted.json()["partial_failures"] == []
        assert not target2.exists()
        assert restarted.get("/api/local-assets", headers=EDITOR).json()["count"] == 0

    with _client() as after_delete_restart:
        final_state = after_delete_restart.get("/api/local-assets", headers=EDITOR).json()
        assert final_state["count"] == 0
        assert final_state["items"] == []


def test_b4_local_asset_ids_are_unique_stable_and_update_targets_second(tmp_path, monkeypatch):
    """多文件索引、重复索引与按第二个 ID 更新均不得串项。"""
    from gw.asset_library import repository as repo

    allowed = tmp_path / "allowed"
    allowed.mkdir()
    monkeypatch.setenv("GW_ALLOWED_ROOTS", str(allowed))
    alpha = allowed / "alpha.png"
    beta = allowed / "beta.png"
    alpha.write_bytes(b"alpha")
    beta.write_bytes(b"beta")

    indexed = repo.index_local_files([str(alpha), str(beta)])
    assert indexed["count"] == 2
    alpha_id, beta_id = [item["asset_id"] for item in indexed["items"]]
    assert alpha_id != beta_id
    assert alpha_id == "local_0001" and beta_id == "local_0002"

    again = repo.index_local_files([str(alpha)])
    assert again["items"][0]["asset_id"] == alpha_id
    assert again["id_repairs"] == []

    updated = repo.update_local_entry(beta_id, {"name": "beta-renamed.png"})
    assert updated["asset_id"] == beta_id
    with _client() as client:
        listed = client.get("/api/local-assets", headers=EDITOR).json()
        by_id = {item["asset_id"]: item for item in listed["items"]}
        assert by_id[alpha_id]["name"] == "alpha.png"
        assert by_id[beta_id]["name"] == "beta-renamed.png"
        assert listed["data_gaps"] == []

    with _client() as restarted:
        persisted = restarted.get("/api/local-assets", headers=EDITOR).json()
        by_id = {item["asset_id"]: item for item in persisted["items"]}
        assert by_id[alpha_id]["name"] == "alpha.png"
        assert by_id[beta_id]["name"] == "beta-renamed.png"


def test_b4_legacy_duplicate_asset_ids_fail_closed_then_repair_deterministically(tmp_path, monkeypatch):
    """历史重复 ID 不默认选中对象；重索引显式返回稳定、唯一的新映射。"""
    from gw.asset_library import repository as repo
    from gw.core.errors import CleanroomException

    allowed = tmp_path / "allowed"
    allowed.mkdir()
    monkeypatch.setenv("GW_ALLOWED_ROOTS", str(allowed))
    alpha = allowed / "alpha.png"
    beta = allowed / "beta.png"
    alpha.write_bytes(b"alpha")
    beta.write_bytes(b"beta")
    repo._local_state().write({
        "sequence": 1,
        "entries": {
            "alpha.png": {"asset_id": "local_0001", "display_path": "alpha.png", "name": "alpha.png"},
            "beta.png": {"asset_id": "local_0001", "display_path": "beta.png", "name": "beta.png"},
        },
    })

    with pytest.raises(CleanroomException) as ambiguous:
        repo.update_local_entry("local_0001", {"name": "不可静默选择"})
    assert ambiguous.value.status_code == 409
    assert ambiguous.value.code == "LOCAL_ASSET_ID_AMBIGUOUS"

    repaired = repo.index_local_files([str(alpha), str(beta)])
    assert len(repaired["id_repairs"]) == 2
    assert {item["previous_asset_id"] for item in repaired["id_repairs"]} == {"local_0001"}
    ids = [item["asset_id"] for item in repaired["items"]]
    assert len(ids) == len(set(ids)) == 2
    stable = {item["display_path"]: item["asset_id"] for item in repaired["items"]}
    again = repo.index_local_files([str(alpha), str(beta)])
    assert {item["display_path"]: item["asset_id"] for item in again["items"]} == stable
    assert again["id_repairs"] == []


def test_b4_moving_a_legacy_duplicate_id_repairs_before_removing_source(tmp_path, monkeypatch):
    """移动旧重复 ID 记录时，移动项也参与确定性修复，最终无歧义。"""
    from gw.asset_library import repository as repo

    allowed = tmp_path / "allowed"
    allowed.mkdir()
    monkeypatch.setenv("GW_ALLOWED_ROOTS", str(allowed))
    alpha = allowed / "alpha.png"
    beta = allowed / "beta.png"
    moved = allowed / "moved.png"
    alpha.write_bytes(b"alpha")
    beta.write_bytes(b"beta")
    repo._local_state().write({
        "sequence": 1,
        "entries": {
            "alpha.png": {"asset_id": "local_0001", "display_path": "alpha.png", "name": "alpha.png"},
            "beta.png": {"asset_id": "local_0001", "display_path": "beta.png", "name": "beta.png"},
        },
    })

    result = repo.move_local_file(str(alpha), str(moved))
    listing = repo.list_local_assets()
    by_path = {item["display_path"]: item for item in listing["items"]}

    assert not alpha.exists() and moved.read_bytes() == b"alpha"
    assert result["asset_id"] == by_path["moved.png"]["asset_id"]
    assert len(result["id_repairs"]) == 2
    assert {repair["display_path"] for repair in result["id_repairs"]} == {"alpha.png", "beta.png"}
    assert len({item["asset_id"] for item in listing["items"]}) == 2
    assert listing["data_gaps"] == []


def test_b4_local_asset_disk_operations_compensate_index_failures(tmp_path, monkeypatch):
    """索引存储故障时，移动和删除均恢复原文件及原索引，不留悬空路径。"""
    from gw.asset_library import repository as repo
    from gw.core.errors import CleanroomException

    allowed = tmp_path / "allowed"
    allowed.mkdir()
    monkeypatch.setenv("GW_ALLOWED_ROOTS", str(allowed))
    source = allowed / "source.bin"
    source.write_bytes(b"payload")
    repo.index_local_files([str(source)])
    real_state = repo._local_state()

    class FailingState:
        def read(self):
            return real_state.read()

        def mutate(self, _mutator):
            raise OSError("测试索引写入失败")

        def write(self, value):
            return real_state.write(value)

    monkeypatch.setattr(repo, "_local_state", lambda: FailingState())
    target = allowed / "target.bin"
    with pytest.raises(CleanroomException) as move_error:
        repo.move_local_file(str(source), str(target))
    assert move_error.value.code == "LOCAL_ASSET_INDEX_UPDATE_FAILED"
    assert source.read_bytes() == b"payload" and not target.exists()
    before_delete = repo.list_local_assets()
    assert before_delete["count"] == 1 and before_delete["items"][0]["display_path"] == "source.bin"

    deleted = repo.delete_local_files([str(source)])
    assert deleted["deleted"] == [] and deleted["count"] == 0
    assert deleted["partial_failures"][0]["filesystem_state"] == "restored"
    assert source.read_bytes() == b"payload"
    after_delete = repo.list_local_assets()
    assert after_delete["count"] == 1 and after_delete["items"][0]["display_path"] == "source.bin"


def test_b4_library_item_lifecycle_and_cas():
    """创建库 → 分类 → 条目 → 重命名 → 删除，并校验稳定 ID 与 CAS 409。"""
    with _client() as client:
        created = client.post("/api/asset-library/libraries", headers=EDITOR,
                              json={"name": "角色参考库", "expected_version": 1})
        assert created.status_code == 201, created.text
        library_id = created.json()["library"]["library_id"]
        assert library_id == "library_0001"

        category = client.post("/api/asset-library/categories", headers=EDITOR,
                               json={"library_id": library_id, "name": "定妆", "type": "image",
                                     "expected_version": 1})
        assert category.status_code == 201, category.text
        category_id = category.json()["category"]["category_id"]

        batch = client.post("/api/asset-library/items/batch", headers=EDITOR,
                            json={"library_id": library_id, "category_id": category_id,
                                  "names": ["hero.png", "scene.mp4"], "expected_version": 2})
        assert batch.status_code == 201, batch.text
        assert batch.json()["asset_ids"] == ["asset_0001", "asset_0002"]

        classified = client.post("/api/asset-library/items/classify", headers=EDITOR,
                                 json={"asset_ids": ["asset_0001"]})
        assert classified.status_code == 200
        assert classified.json()["results"][0]["classification"] == "image"

        library_version = client.get("/api/asset-library", headers=EDITOR).json()["library"]["libraries"][0]["version"]
        renamed = client.patch("/api/asset-library/items/asset_0001", headers=EDITOR,
                               json={"name": "hero-final.png", "expected_version": library_version})
        assert renamed.status_code == 200 and renamed.json()["name"] == "hero-final.png"

        snapshot = client.get("/api/asset-library", headers=EDITOR).json()["library"]
        names = [item["name"] for lib in snapshot["libraries"]
                 for cat in lib["categories"] for item in cat["items"]]
        assert "hero-final.png" in names

        conflict = client.post("/api/asset-library/libraries", headers=EDITOR,
                               json={"name": "冲突库", "expected_version": 999})
        assert conflict.status_code == 409
        assert conflict.json()["detail"]["code"] == "VERSION_CONFLICT"

        library_version = client.get("/api/asset-library", headers=EDITOR).json()["library"]["libraries"][0]["version"]
        removed = client.delete(f"/api/asset-library/items/asset_0002?expected_version={library_version}", headers=EDITOR)
        assert removed.status_code == 200
        snapshot_after = client.get("/api/asset-library", headers=EDITOR).json()["library"]
        remaining = [item["asset_id"] for lib in snapshot_after["libraries"]
                     for cat in lib["categories"] for item in cat["items"]]
        assert "asset_0002" not in remaining


def test_b4_library_writes_require_parent_versions_and_batch_ids_are_explicit():
    """库/分类/条目写操作强制 CAS；批量删移拒绝缺版本和无声漏删。"""
    with _client() as client:
        missing_library = client.post("/api/asset-library/libraries", headers=EDITOR, json={"name": "缺版本"})
        assert missing_library.status_code == 400
        created = client.post("/api/asset-library/libraries", headers=EDITOR,
                              json={"name": "CAS库", "expected_version": 1})
        assert created.status_code == 201, created.text
        library_id = created.json()["library"]["library_id"]

        assert client.patch(f"/api/asset-library/libraries/{library_id}", headers=EDITOR,
                            json={"name": "缺版本改名"}).status_code == 400
        renamed = client.patch(f"/api/asset-library/libraries/{library_id}", headers=EDITOR,
                               json={"name": "CAS库改名", "expected_version": 1})
        assert renamed.status_code == 200

        snapshot = client.get("/api/asset-library", headers=EDITOR).json()["library"]
        library = next(item for item in snapshot["libraries"] if item["library_id"] == library_id)
        assert client.post("/api/asset-library/categories", headers=EDITOR, json={
            "library_id": library_id, "name": "缺版本分类", "type": "image",
        }).status_code == 400
        source = client.post("/api/asset-library/categories", headers=EDITOR, json={
            "library_id": library_id, "name": "源", "type": "image", "expected_version": library["version"],
        })
        assert source.status_code == 201, source.text
        source_id = source.json()["category"]["category_id"]
        snapshot = client.get("/api/asset-library", headers=EDITOR).json()["library"]
        library = next(item for item in snapshot["libraries"] if item["library_id"] == library_id)
        target = client.post("/api/asset-library/categories", headers=EDITOR, json={
            "library_id": library_id, "name": "目标", "type": "image", "expected_version": library["version"],
        })
        assert target.status_code == 201, target.text
        target_id = target.json()["category"]["category_id"]

        assert client.patch(f"/api/asset-library/categories/{source_id}", headers=EDITOR,
                            json={"name": "缺版本改名"}).status_code == 400
        assert client.delete(f"/api/asset-library/categories/{source_id}", headers=EDITOR).status_code == 400

        snapshot = client.get("/api/asset-library", headers=EDITOR).json()["library"]
        library = next(item for item in snapshot["libraries"] if item["library_id"] == library_id)
        batch = client.post("/api/asset-library/items/batch", headers=EDITOR, json={
            "library_id": library_id, "category_id": source_id, "names": ["one.png", "two.png"],
            "expected_version": library["version"],
        })
        assert batch.status_code == 201, batch.text
        first, second = batch.json()["asset_ids"]
        snapshot = client.get("/api/asset-library", headers=EDITOR).json()["library"]
        library = next(item for item in snapshot["libraries"] if item["library_id"] == library_id)

        assert client.patch(f"/api/asset-library/items/{first}", headers=EDITOR,
                            json={"name": "缺版本改名"}).status_code == 400
        assert client.patch(f"/api/asset-library/items/{first}", headers=EDITOR,
                            json={"name": "旧版本改名", "expected_version": library["version"] - 1}).status_code == 409
        assert client.patch(f"/api/asset-library/items/{first}", headers=EDITOR,
                            json={"name": "one-renamed.png", "expected_version": library["version"]}).status_code == 200

        snapshot = client.get("/api/asset-library", headers=EDITOR).json()["library"]
        library = next(item for item in snapshot["libraries"] if item["library_id"] == library_id)
        assert client.delete(f"/api/asset-library/items/{first}", headers=EDITOR).status_code == 400
        assert client.delete(f"/api/asset-library/items/{first}?expected_version={library['version'] - 1}",
                             headers=EDITOR).status_code == 409
        assert client.delete(f"/api/asset-library/items/{first}?expected_version={library['version']}",
                             headers=EDITOR).status_code == 200

        snapshot = client.get("/api/asset-library", headers=EDITOR).json()["library"]
        library = next(item for item in snapshot["libraries"] if item["library_id"] == library_id)
        assert client.post("/api/asset-library/items/move", headers=EDITOR, json={
            "asset_ids": [second], "category_id": target_id,
        }).status_code == 400
        assert client.post("/api/asset-library/items/move", headers=EDITOR, json={
            "asset_ids": [second], "category_id": target_id, "expected_version": library["version"] - 1,
        }).status_code == 409
        malformed_versions = client.post("/api/asset-library/items/move", headers=EDITOR, json={
            "asset_ids": [second], "category_id": target_id, "expected_version": library["version"],
            "expected_versions": [],
        })
        assert malformed_versions.status_code == 400
        moved = client.post("/api/asset-library/items/move", headers=EDITOR, json={
            "asset_ids": [second], "category_id": target_id, "expected_version": library["version"],
        })
        assert moved.status_code == 200, moved.text
        assert moved.json()["moved"] == [second]
        assert moved.json()["results"] == [{"asset_id": second, "moved": True, "category_id": target_id}]

        snapshot = client.get("/api/asset-library", headers=EDITOR).json()["library"]
        library = next(item for item in snapshot["libraries"] if item["library_id"] == library_id)
        missing_id = client.post("/api/asset-library/items/delete", headers=EDITOR, json={
            "asset_ids": [second, "asset_missing"], "expected_version": library["version"],
        })
        assert missing_id.status_code == 404
        assert second in {item["asset_id"] for lib in client.get("/api/asset-library", headers=EDITOR).json()["library"]["libraries"]
                          for category in lib["categories"] for item in category["items"]}
        deleted = client.post("/api/asset-library/items/delete", headers=EDITOR, json={
            "asset_ids": [second], "expected_version": library["version"],
        })
        assert deleted.status_code == 200 and deleted.json()["deleted"] == [second]
        assert deleted.json()["results"] == [{"asset_id": second, "deleted": True}]

        snapshot = client.get("/api/asset-library", headers=EDITOR).json()["library"]
        library = next(item for item in snapshot["libraries"] if item["library_id"] == library_id)
        assert client.delete(f"/api/asset-library/libraries/{library_id}", headers=EDITOR).status_code == 400
        assert client.delete(f"/api/asset-library/categories/{source_id}?expected_version=99",
                             headers=EDITOR).status_code == 409
        assert library["version"] > 1


def test_qin703_document_read_reuses_registry_snapshot_and_invalidates(tmp_path, monkeypatch):
    """正文及版本读取复用登记快照，登记变化后仍按最新可见性检查。"""
    from gw.asset_registry import repository as registry
    from gw.asset_registry import store as registry_store

    allowed = tmp_path / "allowed"
    allowed.mkdir()
    monkeypatch.setenv("GW_ALLOWED_ROOTS", str(allowed))
    monkeypatch.setenv("GW_DATA_DIR", str(tmp_path / "data"))
    source = allowed / "note.txt"
    source.write_text("正文", encoding="utf-8")
    with _client() as client:
        asset_id = _register_text_asset(client, source)
        assert client.get("/api/asset-content", headers=EDITOR, params={"asset_id": asset_id}).status_code == 200
        original_load = registry_store.read_full_with_seq
        registry_loads = []

        def counted_load(db_path):
            registry_loads.append(db_path)
            return original_load(db_path)

        monkeypatch.setattr(registry_store, "read_full_with_seq", counted_load)
        for endpoint in ("/api/asset-content", "/api/asset-content/versions"):
            response = client.get(endpoint, headers=EDITOR, params={"asset_id": asset_id})
            assert response.status_code == 200
        assert registry_loads == []

        state = registry.state()
        raw = state.read()
        raw["assets"][asset_id]["workflow_owner"] = "another-owner"
        state.write(raw)
        response = client.get("/api/asset-content", headers=EDITOR, params={"asset_id": asset_id})
        assert response.status_code == 404
        assert response.json()["detail"]["code"] == "ASSET_NOT_FOUND"
        assert len(registry_loads) >= 1


def test_qin703_content_lookup_keeps_nas_workspace_scope(tmp_path):
    """NAS 工作区使用其独立登记表，不能回退到本地缓存。"""
    from gw.asset_registry import repository as registry
    from gw.workspaces import context as workspace_context

    workspace = tmp_path / "nas"
    workspace.mkdir()
    with workspace_context.bind_execution_context({"workspace_mode": "nas", "result_root": str(workspace)}):
        raw = registry._blank()
        raw["assets"]["nas_only"] = registry._plain_asset("nas_only", "note.txt", "document")
        registry.state().write(raw)
        assert registry.get_asset_for_content("nas_only")["asset_id"] == "nas_only"


def test_qin703_reads_survive_concurrent_registry_updates(tmp_path, monkeypatch):
    """登记表并发更新时，正文读取仍返回正确的原文件。"""
    from gw.asset_registry import repository as registry

    allowed = tmp_path / "allowed"
    allowed.mkdir()
    monkeypatch.setenv("GW_ALLOWED_ROOTS", str(allowed))
    monkeypatch.setenv("GW_DATA_DIR", str(tmp_path / "data"))
    source = allowed / "note.txt"
    source.write_text("并发正文", encoding="utf-8")
    with _client() as client:
        asset_id = _register_text_asset(client, source)
        barrier = threading.Barrier(2)

        def update_registry():
            barrier.wait()
            for index in range(12):
                registry.state().mutate(lambda raw, idx=index: raw.update({"qin703_probe": idx}))

        with ThreadPoolExecutor(max_workers=1) as executor:
            updates = executor.submit(update_registry)
            barrier.wait()
            for _ in range(12):
                response = client.get("/api/asset-content", headers=EDITOR, params={"asset_id": asset_id})
                assert response.status_code == 200
                assert response.json()["content"] == "并发正文"
            updates.result()


def test_b4_content_versions_and_real_pdf(tmp_path, monkeypatch):
    """正文读写真源原文件；CAS、历史恢复与 PDF 导出都按真实结果验证。"""
    allowed = tmp_path / "allowed"
    allowed.mkdir()
    monkeypatch.setenv("GW_ALLOWED_ROOTS", str(allowed))
    monkeypatch.setenv("GW_DATA_DIR", str(tmp_path / "data"))
    source = allowed / "note.txt"
    source.write_text("原始正文", encoding="utf-8")
    with _client() as client:
        asset_id = _register_text_asset(client, source)
        original = client.get("/api/asset-content", headers=EDITOR, params={"asset_id": asset_id})
        assert original.status_code == 200, original.text
        assert original.json()["content"] == "原始正文"
        assert original.json()["limit"] == 4 * 1024 * 1024
        assert original.json()["truncated"] is False

        first = client.patch("/api/asset-content", headers=EDITOR,
                             json={"asset_id": asset_id, "content": "第一版",
                                   "expected_version": original.json()["expected_version"]})
        assert first.status_code == 200, first.text
        assert source.read_text(encoding="utf-8") == "第一版"
        second = client.patch("/api/asset-content", headers=EDITOR,
                              json={"asset_id": asset_id, "content": "第二版",
                                    "expected_version": first.json()["expected_version"]})
        assert second.status_code == 200
        current = client.get("/api/asset-content", headers=EDITOR,
                             params={"asset_id": asset_id}).json()
        assert current["content"] == "第二版"
        assert source.read_text(encoding="utf-8") == "第二版"

        versions = client.get("/api/asset-content/versions", headers=EDITOR,
                              params={"asset_id": asset_id}).json()
        assert len(versions["versions"]) == 2
        history = next(v for v in versions["versions"] if v["content"] == "原始正文")
        history_id = history["version_id"]

        restored = client.post(f"/api/asset-content/versions/{history_id}/restore",
                               headers=EDITOR, json={"asset_id": asset_id,
                                                     "expected_version": current["expected_version"]})
        assert restored.status_code == 200, restored.text
        assert restored.json()["content"] == "原始正文"
        assert source.read_text(encoding="utf-8") == "原始正文"

        pdf = client.get("/api/asset-content/pdf", headers=EDITOR,
                         params={"asset_id": asset_id})
        assert pdf.status_code == 200
        assert pdf.content.startswith(b"%PDF-")
        assert pdf.content.rstrip().endswith(b"%%EOF")


def test_b4_document_body_is_reloaded_from_original_file_after_app_restart(tmp_path, monkeypatch):
    """重建应用后仍从原文件读取最后成功写入的正文。"""
    allowed = tmp_path / "allowed"
    allowed.mkdir()
    monkeypatch.setenv("GW_ALLOWED_ROOTS", str(allowed))
    monkeypatch.setenv("GW_DATA_DIR", str(tmp_path / "data"))
    source = allowed / "cold-read.txt"
    source.write_text("首次正文", encoding="utf-8")

    with _client() as client:
        asset_id = _register_text_asset(client, source)
        before = client.get("/api/asset-content", headers=EDITOR, params={"asset_id": asset_id}).json()
        saved = client.patch("/api/asset-content", headers=EDITOR, json={
            "asset_id": asset_id,
            "content": "重启后正文",
            "expected_version": before["expected_version"],
        })
        assert saved.status_code == 200, saved.text

    with _client() as restarted:
        loaded = restarted.get("/api/asset-content", headers=EDITOR, params={"asset_id": asset_id})
        assert loaded.status_code == 200, loaded.text
        assert loaded.json()["content"] == "重启后正文"
        history = restarted.get("/api/asset-content/versions", headers=EDITOR,
                               params={"asset_id": asset_id}).json()["versions"]
        assert len(history) == 1
        assert history[0]["content"] == "首次正文"


@pytest.mark.parametrize(
    ("encoding", "bom"),
    [
        ("utf-8", b""),
        ("utf-8", b"\xef\xbb\xbf"),
        ("utf-16-le", b"\xff\xfe"),
        ("utf-16-be", b"\xfe\xff"),
        ("gb18030", b""),
    ],
)
def test_b4_document_save_preserves_source_encoding(tmp_path, monkeypatch, encoding, bom):
    """正文按 UTF BOM、UTF-8、GB18030 顺序识别，并沿用原编码和 BOM 写回。"""
    allowed = tmp_path / "allowed"
    allowed.mkdir()
    monkeypatch.setenv("GW_ALLOWED_ROOTS", str(allowed))
    monkeypatch.setenv("GW_DATA_DIR", str(tmp_path / "data"))
    original = "中文正文"
    source = allowed / "encoding.txt"
    source.write_bytes(bom + original.encode(encoding))

    with _client() as client:
        asset_id = _register_text_asset(client, source)
        read = client.get("/api/asset-content", headers=EDITOR, params={"asset_id": asset_id})
        assert read.status_code == 200, read.text
        assert read.json()["content"] == original
        assert read.json()["encoding"] == encoding

        updated_content = original + "已保存"
        saved = client.patch(
            "/api/asset-content",
            headers=EDITOR,
            json={
                "asset_id": asset_id,
                "content": updated_content,
                "expected_version": read.json()["expected_version"],
            },
        )
        assert saved.status_code == 200, saved.text
        assert source.read_bytes() == bom + updated_content.encode(encoding)


def test_b4_document_cas_truncation_decode_and_path_boundary(tmp_path, monkeypatch):
    """外部变更不被覆盖；超限、解码失败和客户端路径均失败关闭。"""
    allowed = tmp_path / "allowed"
    allowed.mkdir()
    outside = tmp_path / "outside.txt"
    outside.write_text("越界内容", encoding="utf-8")
    monkeypatch.setenv("GW_ALLOWED_ROOTS", str(allowed))
    monkeypatch.setenv("GW_DATA_DIR", str(tmp_path / "data"))
    source = allowed / "cas.txt"
    source.write_text("原始内容", encoding="utf-8")

    with _client() as client:
        asset_id = _register_text_asset(client, source)
        read = client.get("/api/asset-content", headers=EDITOR, params={
            "asset_id": asset_id,
            "url": str(outside),
            "path": str(outside),
        })
        assert read.status_code == 200, read.text
        assert read.json()["content"] == "原始内容"
        source.write_text("外部修改", encoding="utf-8")
        conflict = client.patch("/api/asset-content", headers=EDITOR, json={
            "asset_id": asset_id,
            "content": "不应覆盖",
            "expected_version": read.json()["expected_version"],
        })
        assert conflict.status_code == 409
        assert conflict.json()["detail"]["code"] == "VERSION_CONFLICT"
        assert source.read_text(encoding="utf-8") == "外部修改"

        large = allowed / "large.txt"
        large.write_bytes(b"a" * (4 * 1024 * 1024 + 1))
        large_id = _register_text_asset(client, large)
        truncated = client.get("/api/asset-content", headers=EDITOR, params={"asset_id": large_id})
        assert truncated.status_code == 200, truncated.text
        assert truncated.json()["truncated"] is True
        assert truncated.json()["read_only"] is True
        assert truncated.json()["expected_version"] is None

        invalid = allowed / "invalid.txt"
        invalid.write_bytes(b"\x81")
        invalid_id = _register_text_asset(client, invalid)
        decode_error = client.get("/api/asset-content", headers=EDITOR, params={"asset_id": invalid_id})
        assert decode_error.status_code == 422
        assert decode_error.json()["detail"]["code"] == "CONTENT_DECODE_FAILED"

        without_asset_id = client.get("/api/asset-content", headers=EDITOR, params={"url": str(outside)})
        assert without_asset_id.status_code == 400


@pytest.mark.parametrize("suffix", [".md", ".csv", ".json", ".srt"])
def test_b4_document_preview_and_writeback_for_locked_text_formats(tmp_path, monkeypatch, suffix):
    """票面锁定的 Markdown、表格、结构化文本和字幕可读写原文件。"""
    allowed = tmp_path / "allowed"
    allowed.mkdir()
    monkeypatch.setenv("GW_ALLOWED_ROOTS", str(allowed))
    monkeypatch.setenv("GW_DATA_DIR", str(tmp_path / "data"))
    source = allowed / ("document" + suffix)
    source.write_text("原始正文", encoding="utf-8")

    with _client() as client:
        asset_id = _register_text_asset(client, source)
        loaded = client.get("/api/asset-content", headers=EDITOR, params={"asset_id": asset_id})
        assert loaded.status_code == 200, loaded.text
        assert loaded.json()["content"] == "原始正文"
        saved = client.patch("/api/asset-content", headers=EDITOR, json={
            "asset_id": asset_id,
            "content": "已写回原文件",
            "expected_version": loaded.json()["expected_version"],
        })
        assert saved.status_code == 200, saved.text
        assert source.read_text(encoding="utf-8") == "已写回原文件"


def test_b4_rtf_is_readonly_text_extraction_and_large_document_is_not_writable(tmp_path, monkeypatch):
    """RTF 只抽取文本；截断的 4 MB 正文可见只读且不能提交。"""
    allowed = tmp_path / "allowed"
    allowed.mkdir()
    monkeypatch.setenv("GW_ALLOWED_ROOTS", str(allowed))
    monkeypatch.setenv("GW_DATA_DIR", str(tmp_path / "data"))
    rtf = allowed / "note.rtf"
    rtf.write_bytes(br"{\rtf1\ansi\ansicpg1252 Hello\par \u25991?}")
    large = allowed / "large.txt"
    large.write_bytes(b"a" * (4 * 1024 * 1024 + 1))

    with _client() as client:
        rtf_id = _register_text_asset(client, rtf)
        preview = client.get("/api/asset-content", headers=EDITOR, params={"asset_id": rtf_id})
        assert preview.status_code == 200, preview.text
        assert preview.json()["content"] == "Hello\n文"
        assert preview.json()["read_only"] is True
        blocked = client.patch("/api/asset-content", headers=EDITOR, json={
            "asset_id": rtf_id,
            "content": "不应写入",
            "expected_version": preview.json()["expected_version"],
        })
        assert blocked.status_code == 403

        large_id = _register_text_asset(client, large)
        truncated = client.get("/api/asset-content", headers=EDITOR, params={"asset_id": large_id})
        assert truncated.status_code == 200, truncated.text
        assert truncated.json()["truncated"] is True
        assert truncated.json()["read_only"] is True
        rejected = client.patch("/api/asset-content", headers=EDITOR, json={
            "asset_id": large_id,
            "content": "不应写入",
            "expected_version": "sha256:stale",
        })
        assert rejected.status_code == 413
        assert large.stat().st_size == 4 * 1024 * 1024 + 1


def test_b4_document_write_failures_recover_without_false_history(tmp_path, monkeypatch):
    """提交失败不伪报成功；部分完成后再次读取可恢复正文与历史一致性。"""
    from gw.asset_library import repository as content_repo

    allowed = tmp_path / "allowed"
    allowed.mkdir()
    monkeypatch.setenv("GW_ALLOWED_ROOTS", str(allowed))
    monkeypatch.setenv("GW_DATA_DIR", str(tmp_path / "data"))
    failed_source = allowed / "replace-failed.txt"
    failed_source.write_text("保留原文", encoding="utf-8")
    recovery_source = allowed / "history-pending.txt"
    recovery_source.write_text("历史前态", encoding="utf-8")

    with _client() as client:
        failed_id = _register_text_asset(client, failed_source)
        failed_read = client.get("/api/asset-content", headers=EDITOR, params={"asset_id": failed_id}).json()
        original_replace = content_repo._atomic_replace_document

        def fail_replace(*_args, **_kwargs):
            raise OSError("simulated replace failure")

        monkeypatch.setattr(content_repo, "_atomic_replace_document", fail_replace)
        failed = client.patch("/api/asset-content", headers=EDITOR, json={
            "asset_id": failed_id,
            "content": "不能成功",
            "expected_version": failed_read["expected_version"],
        })
        assert failed.status_code == 503
        assert failed.json()["detail"]["code"] == "FILE_WRITE_FAILED"
        assert failed_source.read_text(encoding="utf-8") == "保留原文"
        monkeypatch.setattr(content_repo, "_atomic_replace_document", original_replace)
        still_original = client.get("/api/asset-content", headers=EDITOR, params={"asset_id": failed_id})
        assert still_original.status_code == 200
        no_history = client.get("/api/asset-content/versions", headers=EDITOR,
                                params={"asset_id": failed_id}).json()
        assert no_history["versions"] == []

        recovery_id = _register_text_asset(client, recovery_source)
        recovery_read = client.get("/api/asset-content", headers=EDITOR,
                                   params={"asset_id": recovery_id}).json()
        original_finalize = content_repo._finalize_pending_document_write

        def fail_finalize(*_args, **_kwargs):
            raise OSError("simulated history commit failure")

        monkeypatch.setattr(content_repo, "_finalize_pending_document_write", fail_finalize)
        pending = client.patch("/api/asset-content", headers=EDITOR, json={
            "asset_id": recovery_id,
            "content": "已落盘待恢复",
            "expected_version": recovery_read["expected_version"],
        })
        assert pending.status_code == 503
        assert pending.json()["detail"]["code"] == "CONTENT_WRITE_RECOVERY_PENDING"
        assert recovery_source.read_text(encoding="utf-8") == "已落盘待恢复"
        monkeypatch.setattr(content_repo, "_finalize_pending_document_write", original_finalize)
        recovered = client.get("/api/asset-content", headers=EDITOR, params={"asset_id": recovery_id})
        assert recovered.status_code == 200, recovered.text
        assert recovered.json()["content"] == "已落盘待恢复"
        history = client.get("/api/asset-content/versions", headers=EDITOR,
                             params={"asset_id": recovery_id}).json()["versions"]
        assert len(history) == 1
        assert history[0]["content"] == "历史前态"


def test_b4_document_external_change_before_replace_discards_only_own_pending(tmp_path, monkeypatch):
    """二次 CAS 发现外部写入时清理本次 pending，并返回可恢复的版本冲突。"""
    from gw.asset_library import repository as content_repo

    allowed = tmp_path / "allowed"
    allowed.mkdir()
    monkeypatch.setenv("GW_ALLOWED_ROOTS", str(allowed))
    monkeypatch.setenv("GW_DATA_DIR", str(tmp_path / "data"))
    source = allowed / "external-race.txt"
    source.write_text("原始正文", encoding="utf-8")

    with _client() as client:
        asset_id = _register_text_asset(client, source)
        loaded = client.get("/api/asset-content", headers=EDITOR, params={"asset_id": asset_id}).json()
        original_read = content_repo._read_current_file
        read_count = 0

        def change_before_recheck(path):
            nonlocal read_count
            read_count += 1
            if read_count == 2:
                source.write_text("外部新正文", encoding="utf-8")
            return original_read(path)

        monkeypatch.setattr(content_repo, "_read_current_file", change_before_recheck)
        conflict = client.patch("/api/asset-content", headers=EDITOR, json={
            "asset_id": asset_id,
            "content": "不能覆盖外部正文",
            "expected_version": loaded["expected_version"],
        })
        assert conflict.status_code == 409
        assert conflict.json()["detail"]["code"] == "VERSION_CONFLICT"
        pending = content_repo._content_state().read()["documents"][asset_id].get("pending_write")
        assert pending is None

        reread = client.get("/api/asset-content", headers=EDITOR, params={"asset_id": asset_id})
        assert reread.status_code == 200, reread.text
        assert reread.json()["content"] == "外部新正文"


def test_b4_document_cleanroom_write_failure_reconciles_external_content(tmp_path, monkeypatch):
    """真实 API CleanroomException 分支对账并清除本次未知指纹 pending。"""
    from gw.asset_library import repository as content_repo
    from gw.core.errors import CleanroomException

    allowed = tmp_path / "allowed"
    allowed.mkdir()
    monkeypatch.setenv("GW_ALLOWED_ROOTS", str(allowed))
    monkeypatch.setenv("GW_DATA_DIR", str(tmp_path / "data"))
    source = allowed / "cleanroom-write-failure.txt"
    source.write_text("原始正文", encoding="utf-8")

    with _client() as client:
        asset_id = _register_text_asset(client, source)
        loaded = client.get("/api/asset-content", headers=EDITOR, params={"asset_id": asset_id}).json()

        def fail_after_external_change(path, _raw):
            source.write_text("外部新正文", encoding="utf-8")
            raise CleanroomException(403, "FILE_NOT_WRITABLE", "素材文件不可写")

        monkeypatch.setattr(content_repo, "_atomic_replace_document", fail_after_external_change)
        rejected = client.patch("/api/asset-content", headers=EDITOR, json={
            "asset_id": asset_id,
            "content": "不能覆盖外部正文",
            "expected_version": loaded["expected_version"],
        })
        assert rejected.status_code == 403
        assert rejected.json()["detail"]["code"] == "FILE_NOT_WRITABLE"
        pending = content_repo._content_state().read()["documents"][asset_id].get("pending_write")
        assert pending is None

        reread = client.get("/api/asset-content", headers=EDITOR, params={"asset_id": asset_id})
        assert reread.status_code == 200, reread.text
        assert reread.json()["content"] == "外部新正文"


def test_b4_concurrent_batch_moves_allow_only_one_current_version():
    """两个并发移动使用同一素材库版本时，只有一个操作可提交。"""
    with _client() as client:
        library = client.post("/api/asset-library/libraries", headers=EDITOR,
                              json={"name": "并发库", "expected_version": 1}).json()["library"]
        library_id = library["library_id"]
        source = client.post("/api/asset-library/categories", headers=EDITOR, json={
            "library_id": library_id, "name": "源", "type": "image", "expected_version": library["version"],
        }).json()["category"]["category_id"]
        snapshot = client.get("/api/asset-library", headers=EDITOR).json()["library"]
        library = snapshot["libraries"][0]
        targets = []
        for name in ("目标一", "目标二"):
            category = client.post("/api/asset-library/categories", headers=EDITOR, json={
                "library_id": library_id, "name": name, "type": "image", "expected_version": library["version"],
            })
            assert category.status_code == 201, category.text
            targets.append(category.json()["category"]["category_id"])
            snapshot = client.get("/api/asset-library", headers=EDITOR).json()["library"]
            library = snapshot["libraries"][0]
        item = client.post("/api/asset-library/items/batch", headers=EDITOR, json={
            "library_id": library_id, "category_id": source, "names": ["move.png"],
            "expected_version": library["version"],
        }).json()["asset_ids"][0]
        library = client.get("/api/asset-library", headers=EDITOR).json()["library"]["libraries"][0]
        expected = library["version"]
        barrier = threading.Barrier(2)

        def move(category_id):
            barrier.wait(timeout=5)
            return client.post("/api/asset-library/items/move", headers=EDITOR, json={
                "asset_ids": [item], "category_id": category_id, "expected_version": expected,
            })

        with ThreadPoolExecutor(max_workers=2) as pool:
            responses = list(pool.map(move, targets))
        assert sorted(response.status_code for response in responses) == [200, 409]
        conflict = next(response for response in responses if response.status_code == 409)
        assert conflict.json()["detail"]["code"] == "VERSION_CONFLICT"


def test_b4_classification_job_is_real_and_queryable():
    """后台分类返回真实 job_id，并可通过 jobs 端点查回。"""
    with _client() as client:
        started = client.post("/api/asset-classification/background", headers=EDITOR,
                              json={"asset_ids": []})
        assert started.status_code == 200, started.text
        job_id = started.json()["job_id"]
        assert started.json()["poll_hint"] == f"/api/asset-classification/jobs/{job_id}"
        queried = client.get(f"/api/asset-classification/jobs/{job_id}", headers=EDITOR)
        assert queried.status_code == 200
        assert queried.json()["state"] == "completed"


def test_b4_state_survives_restart_within_same_data_dir():
    """同一 GW_DATA_DIR 下新建实例必须能读回上一实例写入的数据。"""
    with _client() as client:
        assert client.patch("/api/asset-classification-prompt", headers=EDITOR,
                            json={"prompt": "落盘的提示词"}).status_code == 200
    with _client() as client:
        prompt = client.get("/api/asset-classification-prompt", headers=EDITOR).json()
        assert prompt["prompt"] == "落盘的提示词"


def test_b4_local_assets_with_same_relative_path_remain_isolated_across_roots(tmp_path, monkeypatch):
    """多允许根出现同名相对路径时，索引/移动/删除按根身份隔离。"""
    from gw.asset_library import repository as repo

    root_a = tmp_path / "allowed-a"
    root_b = tmp_path / "allowed-b"
    root_a.mkdir()
    root_b.mkdir()
    monkeypatch.setenv("GW_ALLOWED_ROOTS", os.pathsep.join((str(root_a), str(root_b))))
    file_a = root_a / "same.png"
    file_b = root_b / "same.png"
    file_a.write_bytes(b"A" * 10)
    file_b.write_bytes(b"B" * 22)

    first = repo.index_local_files([str(file_a)])
    asset_a_id = first["items"][0]["asset_id"]
    assert first["items"][0]["size_bytes"] == 10
    updated_a = repo.update_local_entry(asset_a_id, {"name": "root-a-only.png"})
    assert updated_a["name"] == "root-a-only.png"
    assert repo.list_local_assets()["items"][0]["asset_id"] == asset_a_id

    second = repo.index_local_files([str(file_b)])
    asset_b_id = second["items"][0]["asset_id"]
    assert asset_b_id != asset_a_id
    assert second["items"][0]["size_bytes"] == 22

    moved_b = root_b / "moved-b.png"
    move_b = repo.move_local_file(str(file_b), str(moved_b))
    assert move_b["asset_id"] == asset_b_id
    assert file_a.read_bytes() == b"A" * 10
    assert moved_b.read_bytes() == b"B" * 22

    moved = root_a / "moved.png"
    move_a = repo.move_local_file(str(file_a), str(moved))
    assert move_a["asset_id"] == asset_a_id
    assert moved.read_bytes() == b"A" * 10
    assert moved_b.read_bytes() == b"B" * 22

    # API/新状态读取仅暴露稳定展示信息，不暴露内部允许根摘要或原始绝对根路径。
    with _client() as client:
        response = client.get("/api/local-assets", headers=EDITOR)
    assert response.status_code == 200, response.text
    body = response.json()
    assert body["count"] == 2
    assert {item["asset_id"] for item in body["items"]} == {asset_a_id, asset_b_id}
    assert {item["display_path"] for item in body["items"]} == {"moved.png", "moved-b.png"}
    assert len({item["root_id"] for item in body["items"]}) == 2
    serialized = json.dumps(body, ensure_ascii=False)
    assert "_root_identity" not in serialized
    assert str(root_a) not in serialized and str(root_b) not in serialized
    assert body["data_gaps"] == []

    removed_b = repo.delete_local_files([str(moved_b)])
    assert removed_b["deleted"] == ["moved-b.png"]
    assert not moved_b.exists()
    assert moved.read_bytes() == b"A" * 10
    after_delete = repo.list_local_assets()
    assert after_delete["count"] == 1
    assert after_delete["items"][0]["asset_id"] == asset_a_id
    assert after_delete["items"][0]["display_path"] == "moved.png"
    assert after_delete["data_gaps"] == []


def test_b4_local_asset_upload_same_relative_path_keeps_other_root_record(tmp_path, monkeypatch):
    """向同相对路径的另一允许根上传时，仅更新目标根记录。"""
    root_a = tmp_path / "allowed-a"
    root_b = tmp_path / "allowed-b"
    root_a.mkdir()
    root_b.mkdir()
    monkeypatch.setenv("GW_ALLOWED_ROOTS", os.pathsep.join((str(root_a), str(root_b))))
    file_a = root_a / "same.png"
    file_b = root_b / "same.png"
    file_a.write_bytes(b"root-A-indexed")
    file_b.write_bytes(b"root-B-original-payload")

    from gw.asset_library import repository as repo
    indexed = repo.index_local_files([str(file_a)])
    content = b"root-B-uploaded-content"

    with _client() as client:
        response = client.post("/api/local-assets/upload", headers=EDITOR, json={
            "path": str(file_b),
            "content_base64": base64.b64encode(content).decode("ascii"),
        })
        listing = client.get("/api/local-assets", headers=EDITOR).json()

    assert response.status_code == 201, response.text
    assert file_a.read_bytes() == b"root-A-indexed"
    assert file_b.read_bytes() == content
    assert listing["count"] == 2
    assert indexed["items"][0]["asset_id"] in {item["asset_id"] for item in listing["items"]}
    assert {item["display_path"] for item in listing["items"]} == {"same.png"}
    assert len({item["root_id"] for item in listing["items"]}) == 2
    assert listing["data_gaps"] == []


def test_b4_local_asset_upload_index_failure_restores_existing_and_removes_new_target(
    tmp_path, monkeypatch,
):
    """真实 HTTP 上传在索引提交故障后恢复旧字节，并移除仅新建的未索引文件。"""
    allowed = tmp_path / "allowed"
    allowed.mkdir()
    monkeypatch.setenv("GW_ALLOWED_ROOTS", str(allowed))
    existing = allowed / "existing.png"
    existing.write_bytes(b"original-indexed-content")

    from gw.asset_library import repository as repo
    repo.index_local_files([str(existing)])
    real_state = repo._local_state()

    class FailingState:
        def read(self):
            return real_state.read()

        def mutate(self, _mutator):
            raise OSError("注入索引提交失败")

    monkeypatch.setattr(repo, "_local_state", lambda: FailingState())
    original_hash = hashlib.sha256(existing.read_bytes()).hexdigest()
    new_target = allowed / "new.png"

    with TestClient(create_app(), raise_server_exceptions=False) as client:
        existing_response = client.post("/api/local-assets/upload", headers=EDITOR, json={
            "path": str(existing),
            "content_base64": base64.b64encode(b"new-content-not-committed").decode("ascii"),
        })
        new_response = client.post("/api/local-assets/upload", headers=EDITOR, json={
            "path": str(new_target),
            "content_base64": base64.b64encode(b"new-unindexed-content").decode("ascii"),
        })
        listing = client.get("/api/local-assets", headers=EDITOR).json()

    assert existing_response.status_code == 500, existing_response.text
    assert existing_response.json()["detail"]["code"] == "LOCAL_ASSET_INDEX_UPDATE_FAILED"
    assert hashlib.sha256(existing.read_bytes()).hexdigest() == original_hash
    assert existing.read_bytes() == b"original-indexed-content"

    assert new_response.status_code == 500, new_response.text
    assert new_response.json()["detail"]["code"] == "LOCAL_ASSET_INDEX_UPDATE_FAILED"
    assert not new_target.exists()
    assert sorted(path.name for path in allowed.iterdir()) == ["existing.png"]
    assert listing["count"] == 1
    assert listing["items"][0]["display_path"] == "existing.png"
    assert listing["items"][0]["size_bytes"] == len(b"original-indexed-content")
    assert listing["data_gaps"] == []


def test_b4_local_asset_upload_serializes_independent_cross_root_registration(tmp_path, monkeypatch):
    """上传提交时跨根同相对路径索引等待锁后保留两条身份记录。"""
    allowed_a = tmp_path / "allowed-a"
    allowed_b = tmp_path / "allowed-b"
    allowed_a.mkdir()
    allowed_b.mkdir()
    monkeypatch.setenv("GW_ALLOWED_ROOTS", os.pathsep.join((str(allowed_a), str(allowed_b))))
    source = allowed_a / "same.png"
    target = allowed_b / "same.png"
    source.write_bytes(b"root-A-source")

    from gw.asset_library import repository as repo
    stage_ready = threading.Event()
    release_upload = threading.Event()
    index_attempted = threading.Event()

    class ObservedRLock:
        def __init__(self):
            self._lock = threading.RLock()
            self._metadata_lock = threading.Lock()
            self._owner_ident = None
            self._owner_name = None
            self._depth = 0

        @property
        def owner_name(self):
            with self._metadata_lock:
                return self._owner_name

        def __enter__(self):
            name = threading.current_thread().name
            if name == "same-path-indexer":
                index_attempted.set()
            self._lock.acquire()
            ident = threading.get_ident()
            with self._metadata_lock:
                if self._owner_ident == ident:
                    self._depth += 1
                else:
                    self._owner_ident = ident
                    self._owner_name = name
                    self._depth = 1
            return self

        def __exit__(self, exc_type, exc_value, traceback):
            with self._metadata_lock:
                self._depth -= 1
                if self._depth == 0:
                    self._owner_ident = None
                    self._owner_name = None
            self._lock.release()

    monkeypatch.setattr(repo, "_LOCAL_ASSET_DOMAIN_LOCK", ObservedRLock())
    original_stage = repo._write_upload_stage

    def pause_after_stage(path, payload=None, source=None):
        stage = original_stage(path, payload, source)
        if threading.current_thread().name == "asset-uploader":
            stage_ready.set()
            if not release_upload.wait(5):
                stage.unlink(missing_ok=True)
                raise TimeoutError("等待索引竞争测试释放上传超时")
        return stage

    monkeypatch.setattr(repo, "_write_upload_stage", pause_after_stage)
    results = {}

    def capture(key, operation):
        try:
            results[key] = operation()
        except BaseException as exc:
            results[key] = exc

    payload = base64.b64encode(b"root-B-uploaded").decode("ascii")
    uploader = threading.Thread(
        target=capture,
        args=("upload", lambda: repo.upload_and_index_local_asset(str(target), payload)),
        name="asset-uploader",
    )
    indexer = threading.Thread(
        target=capture,
        args=("index", lambda: repo.index_local_files([str(source)])),
        name="same-path-indexer",
    )
    uploader.start()
    try:
        assert stage_ready.wait(3), "上传未到达文件提交前的屏障"
        assert repo._LOCAL_ASSET_DOMAIN_LOCK.owner_name == "asset-uploader"
        indexer.start()
        assert index_attempted.wait(3), "竞争索引未尝试进入本机素材域锁"
    finally:
        release_upload.set()
        uploader.join(5)
        if indexer.ident is not None:
            indexer.join(5)

    assert not uploader.is_alive(), "上传线程发生死锁"
    assert not indexer.is_alive(), "竞争索引线程发生死锁"
    assert isinstance(results.get("upload"), dict), repr(results.get("upload"))
    assert isinstance(results.get("index"), dict), repr(results.get("index"))
    assert results["index"]["count"] == 1
    assert source.read_bytes() == b"root-A-source"
    assert target.read_bytes() == b"root-B-uploaded"
    listing = repo.list_local_assets()
    assert listing["count"] == 2
    assert len({item["root_id"] for item in listing["items"]}) == 2
    assert listing["data_gaps"] == []
    assert not list(allowed_b.glob(".gw-upload-pending-*"))
