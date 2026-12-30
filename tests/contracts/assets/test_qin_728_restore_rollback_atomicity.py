# Copyright 2026 qinxuedong (Gods-Workbench Authors)
# SPDX-License-Identifier: FSL-1.1-Apache-2.0
#
# Licensed under the Functional Source License, Version 1.1, Apache 2.0
# Future License (the "License"); you may not use this file except in
# compliance with the License. You may obtain a copy of the License at
#     https://fsl.software/
#
# Unless required by applicable law or agreed to in writing, software
# distributed under the License is distributed on an "AS IS" BASIS,
# WITHOUT WARRANTIES OR CONDITIONS OF ANY KIND, either express or implied.
# See the License for the specific language governing permissions and
# limitations under the License.

"""QIN-728 / #983：回收恢复失败时主文件与派生物原子回滚契约测试。

缺陷：restore_asset_files 恢复主文件后未纳入 moved_pairs，注册表写入失败时
主文件滞留目标路径，形成「文件已回原路径、条目仍在回收站、manifest 指向空回收目录」
的双写不一致。修复后主文件移动成功即入列，失败按 reversed(moved_pairs) 逆序回滚。
"""

from __future__ import annotations

import hashlib
import json
import os
import shutil
from copy import deepcopy
from pathlib import Path
from types import SimpleNamespace

import pytest
from fastapi.testclient import TestClient

from gw.api.app import create_app
from gw.asset_registry import lifecycle
from gw.asset_registry import repository as repo
from gw.core import storage
from gw.core.errors import CleanroomException

BASE = "/api/asset-registry"
AUTH = {"Authorization": "Bearer cleanroom-test", "X-User-Role": "editor"}
GOVERNOR = {"Authorization": "Bearer cleanroom-test", "X-User-Role": "governor"}
JOURNAL_RELATIVE = Path("data") / "journal" / "asset-file-operations.jsonl"


@pytest.fixture()
def local_runtime(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> Path:
    root = tmp_path / "sources"
    root.mkdir()
    monkeypatch.setenv("GW_AUTH_MODE", "local")
    monkeypatch.setenv("GW_DATA_DIR", str(tmp_path / "gw-data"))
    monkeypatch.setenv("GW_LOCAL_AUTH_DB", str(tmp_path / "gw-auth" / "auth.sqlite3"))
    monkeypatch.setenv("GW_VIDEO_DATA_DIR", str(tmp_path / "gw-video"))
    monkeypatch.setenv("GW_ALLOWED_ROOTS", str(root))
    return root


@pytest.fixture()
def operation_client(local_runtime: Path, monkeypatch: pytest.MonkeyPatch):
    monkeypatch.setenv("GW_RUNTIME_MODE", "test")
    with TestClient(create_app()) as client:
        yield client


def _revision(client: TestClient) -> int:
    response = client.get(f"{BASE}/status", headers=AUTH)
    assert response.status_code == 200, response.text
    return response.json()["revision"]


def _recycler_path(manifest: dict, relative: str) -> Path:
    root_id = str(manifest.get("recycler_root_id") or "")
    if root_id:
        return storage.resolve_request_path(relative, root_id=root_id)
    return storage.resolve_output_path(relative)


def _journal_records() -> list[dict]:
    path = Path(os.environ["GW_DATA_DIR"]) / JOURNAL_RELATIVE
    if not path.exists():
        return []
    return [json.loads(line) for line in path.read_text(encoding="utf-8").splitlines()]


def _register_and_recycle(
    client: TestClient,
    root: Path,
    *,
    derived_files: dict[str, tuple[str, str]] | None = None,
) -> tuple[str, str, dict, Path]:
    """登记素材与派生物并删除入回收站，返回 (asset_id, entry_id, manifest, manifest_path)。"""
    main = root / "原文件.txt"
    main.write_text("main-content", encoding="utf-8")
    if derived_files is None:
        derived_files = {"thumb.txt": ("thumb.txt", "derived-content")}
    root_id = storage.root_identity_id(root.resolve())
    derived_assets = {}
    for name, (relative, content) in derived_files.items():
        derived_path = root / relative
        derived_path.parent.mkdir(parents=True, exist_ok=True)
        derived_path.write_text(content, encoding="utf-8")
        derived_assets[name] = {"path": relative, "root_id": root_id}
    imported = client.post(
        f"{BASE}/assets/import",
        headers=AUTH,
        json={
            "items": [
                {
                    "name": "原文件.txt",
                    "kind": "document",
                    "display_path": "原文件.txt",
                    "metadata": {"derived_assets": derived_assets},
                }
            ]
        },
    )
    assert imported.status_code == 200, imported.text
    asset_id = imported.json()["asset_ids"][0]
    patched = client.patch(
        f"{BASE}/assets/{asset_id}",
        headers=AUTH,
        json={
            "display_path": "原文件.txt",
            "root_id": root_id,
            "expected_version": _revision(client),
        },
    )
    assert patched.status_code == 200, patched.text
    deleted = client.request(
        "DELETE",
        f"{BASE}/assets/{asset_id}",
        headers=AUTH,
        json={"expected_version": _revision(client)},
    )
    assert deleted.status_code == 200, deleted.text
    entry_id = deleted.json()["recycle_entry_id"]
    entry = repo.state().read()["recycle_bin"][entry_id]
    manifest = deepcopy(entry["manifest"])
    assert manifest["derived"], "场景必须包含至少一个派生物"
    original_source = _recycler_path(manifest, manifest["original"]["recycler_path"])
    manifest_path = original_source.parent / "manifest.json"
    assert manifest_path.exists()
    return asset_id, entry_id, manifest, manifest_path


def _entry(entry_id: str) -> dict | None:
    return repo.state().read()["recycle_bin"].get(entry_id)


def _latest_restore_operation() -> dict:
    records = [r for r in _journal_records() if r.get("type") == "restore"]
    assert records, "必须存在 restore 操作日志"
    return records[-1]


def _sha256(path: Path) -> str:
    return hashlib.sha256(path.read_bytes()).hexdigest()


def test_stale_context_version_restores_all_files_and_retries(
    local_runtime: Path, operation_client: TestClient
):
    """AC4/AC1：过期 context_version 触发 409，主文件与派生物回滚且可重试。"""
    root = local_runtime
    client = operation_client
    asset_id, entry_id, manifest, manifest_path = _register_and_recycle(client, root)
    original_source = _recycler_path(manifest, manifest["original"]["recycler_path"])
    derived_sources = [
        _recycler_path(manifest, item["recycler_path"]) for item in manifest["derived"]
    ]
    assert original_source.read_text(encoding="utf-8") == "main-content"
    assert derived_sources[0].read_text(encoding="utf-8") == "derived-content"
    assert not (root / "原文件.txt").exists()
    assert not (root / "thumb.txt").exists()

    stale_version = _revision(client) - 1
    assert stale_version >= 1
    failed = client.post(
        f"{BASE}/recycle-bin/{entry_id}/restore",
        headers=GOVERNOR,
        json={"expected_version": stale_version, "resolution": "reject"},
    )
    assert failed.status_code == 409, failed.text
    assert failed.json()["detail"]["code"] == "VERSION_CONFLICT"

    # 主文件与派生物全部回到回收目录，目标原路径无文件残留。
    assert original_source.exists()
    assert original_source.read_text(encoding="utf-8") == "main-content"
    assert all(path.exists() for path in derived_sources)
    assert derived_sources[0].read_text(encoding="utf-8") == "derived-content"
    assert not (root / "原文件.txt").exists()
    assert not (root / "thumb.txt").exists()

    # 回收站条目与 manifest 完整保留。
    entry = _entry(entry_id)
    assert entry is not None
    assert entry["manifest"] == manifest
    assert manifest_path.exists()

    operation = _latest_restore_operation()
    assert operation["state"] == "failed"
    assert operation["error_code"] == "VERSION_CONFLICT"
    assert operation["asset_id"] == asset_id

    # 使用最新版本重试成功。
    retried = client.post(
        f"{BASE}/recycle-bin/{entry_id}/restore",
        headers=GOVERNOR,
        json={"expected_version": _revision(client), "resolution": "reject"},
    )
    assert retried.status_code == 200, retried.text
    assert retried.json()["operation"]["state"] == "done"
    assert (root / "原文件.txt").read_text(encoding="utf-8") == "main-content"
    assert (root / "thumb.txt").read_text(encoding="utf-8") == "derived-content"
    assert _entry(entry_id) is None


def test_rollback_order_main_first_then_derived_reversed(
    local_runtime: Path,
    operation_client: TestClient,
    monkeypatch: pytest.MonkeyPatch,
):
    """AC1：注册表冲突时主文件先回滚、派生物按移动逆序回滚。"""
    root = local_runtime
    client = operation_client
    _, entry_id, manifest, _ = _register_and_recycle(
        client,
        root,
        derived_files={
            "a.txt": ("a.txt", "derived-a"),
            "b.txt": ("b.txt", "derived-b"),
        },
    )
    main_source = _recycler_path(manifest, manifest["original"]["recycler_path"])
    main_target = root / "原文件.txt"
    derived_pairs = [
        (_recycler_path(manifest, item["recycler_path"]), root / item["name"])
        for item in manifest["derived"]
    ]
    assert [item["name"] for item in manifest["derived"]] == ["a.txt", "b.txt"]

    seen_in_registry_failure: dict[str, bool] = {}
    original_restore = repo.restore_from_recycle

    def conflict_restore(entry_id_arg, *args, **kwargs):
        seen_in_registry_failure["main_at_target"] = main_target.exists()
        seen_in_registry_failure["main_missing_from_recycler"] = not main_source.exists()
        raise CleanroomException(409, "ASSET_RESTORE_CONFLICT", "恢复目标资产已经存在")

    monkeypatch.setattr(repo, "restore_from_recycle", conflict_restore)
    calls: list[tuple[Path, Path]] = []
    original_move = shutil.move

    def recording_move(src, dst, *args, **kwargs):
        calls.append((Path(src), Path(dst)))
        return original_move(src, dst, *args, **kwargs)

    monkeypatch.setattr(shutil, "move", recording_move)
    try:
        failed = client.post(
            f"{BASE}/recycle-bin/{entry_id}/restore",
            headers=GOVERNOR,
            json={"expected_version": _revision(client), "resolution": "reject"},
        )
    finally:
        monkeypatch.setattr(repo, "restore_from_recycle", original_restore)

    assert failed.status_code == 409, failed.text
    assert failed.json()["detail"]["code"] == "ASSET_RESTORE_CONFLICT"
    assert seen_in_registry_failure == {
        "main_at_target": True,
        "main_missing_from_recycler": True,
    }

    expected_sequence = [
        *[(src, dst) for src, dst in derived_pairs],
        (main_source, main_target),
        (main_target, main_source),
        *[(dst, src) for src, dst in reversed(derived_pairs)],
    ]
    assert len(calls) == len(expected_sequence)
    for actual, expected in zip(calls, expected_sequence, strict=True):
        assert actual[0].resolve() == expected[0].resolve()
        assert actual[1].resolve() == expected[1].resolve()

    assert not main_target.exists()
    for _, target in derived_pairs:
        assert not target.exists()
    assert main_source.read_text(encoding="utf-8") == "main-content"
    assert [src.read_text(encoding="utf-8") for src, _ in derived_pairs] == [
        "derived-a",
        "derived-b",
    ]
    assert _entry(entry_id) is not None
    operation = _latest_restore_operation()
    assert operation["state"] == "failed"
    assert operation["error_code"] == "ASSET_RESTORE_CONFLICT"


def test_suffix_conflict_rollback_returns_to_recycler_source(
    local_runtime: Path, operation_client: TestClient
):
    """AC2：resolution=suffix 冲突重命名失败时后缀目标回滚到原回收源路径。"""
    root = local_runtime
    client = operation_client
    _, entry_id, manifest, _ = _register_and_recycle(client, root)
    main_source = _recycler_path(manifest, manifest["original"]["recycler_path"])
    derived_source = _recycler_path(manifest, manifest["derived"][0]["recycler_path"])

    # 原位置预放同名替换文件，构成主文件与派生物的冲突。
    (root / "原文件.txt").write_text("replacement-main", encoding="utf-8")
    (root / "thumb.txt").write_text("replacement-derived", encoding="utf-8")

    stale_version = _revision(client) - 1
    failed = client.post(
        f"{BASE}/recycle-bin/{entry_id}/restore",
        headers=GOVERNOR,
        json={"expected_version": stale_version, "resolution": "suffix"},
    )
    assert failed.status_code == 409, failed.text
    assert failed.json()["detail"]["code"] == "VERSION_CONFLICT"

    assert not (root / "原文件 (1).txt").exists()
    assert not (root / "thumb (1).txt").exists()
    assert (root / "原文件.txt").read_text(encoding="utf-8") == "replacement-main"
    assert (root / "thumb.txt").read_text(encoding="utf-8") == "replacement-derived"
    assert main_source.read_text(encoding="utf-8") == "main-content"
    assert derived_source.read_text(encoding="utf-8") == "derived-content"
    assert _entry(entry_id) is not None

    retried = client.post(
        f"{BASE}/recycle-bin/{entry_id}/restore",
        headers=GOVERNOR,
        json={"expected_version": _revision(client), "resolution": "suffix"},
    )
    assert retried.status_code == 200, retried.text
    body = retried.json()
    assert body["suffix_applied"] is True
    assert body["display_path"] == "原文件 (1).txt"
    assert (root / "原文件 (1).txt").read_text(encoding="utf-8") == "main-content"
    assert (root / "thumb (1).txt").read_text(encoding="utf-8") == "derived-content"
    assert (root / "原文件.txt").read_text(encoding="utf-8") == "replacement-main"
    assert (root / "thumb.txt").read_text(encoding="utf-8") == "replacement-derived"
    assert _entry(entry_id) is None


def test_manifest_and_recycle_entry_remain_intact_after_failure(
    local_runtime: Path, operation_client: TestClient
):
    """AC3：失败后 manifest 文件、回收站条目与文件指纹保持一致可重试。"""
    root = local_runtime
    client = operation_client
    _, entry_id, manifest, manifest_path = _register_and_recycle(client, root)
    original_source = _recycler_path(manifest, manifest["original"]["recycler_path"])
    entry_before = deepcopy(_entry(entry_id))
    manifest_digest_before = _sha256(manifest_path)
    fingerprint_before = manifest["original"]["fingerprint"]

    stale_version = _revision(client) - 1
    failed = client.post(
        f"{BASE}/recycle-bin/{entry_id}/restore",
        headers=GOVERNOR,
        json={"expected_version": stale_version, "resolution": "reject"},
    )
    assert failed.status_code == 409, failed.text

    assert _sha256(manifest_path) == manifest_digest_before
    entry_after = _entry(entry_id)
    assert entry_after == entry_before
    assert lifecycle._fingerprint(original_source) == fingerprint_before
    recycler = entry_after["recycler"]
    assert _recycler_path(manifest, recycler["original_file"]) == original_source
    assert all(
        _recycler_path(manifest, item).exists() for item in recycler["derived"]
    )
    persisted_manifest = json.loads(manifest_path.read_text(encoding="utf-8"))
    assert persisted_manifest == entry_after["manifest"]

    retried = client.post(
        f"{BASE}/recycle-bin/{entry_id}/restore",
        headers=GOVERNOR,
        json={"expected_version": _revision(client), "resolution": "reject"},
    )
    assert retried.status_code == 200, retried.text
    assert _entry(entry_id) is None


def test_entry_without_manifest_still_delegates_to_repository(
    local_runtime: Path, operation_client: TestClient
):
    """TC5 回归：无 manifest 条目仍直接委托 repo.restore_from_recycle。"""
    client = operation_client
    entry_id = "rc_qin728_no_manifest"

    def add_entry(raw: dict) -> None:
        raw.setdefault("recycle_bin", {})[entry_id] = {
            "kind": "canvas",
            "asset_id": "",
            "payload": {},
            "created_at": storage.now_iso(),
        }
        repo._bump(raw)

    repo.state().mutate(add_entry)
    actor = SimpleNamespace(role="governor", subject="test")
    result = lifecycle.restore_asset_files(
        entry_id, "reject", actor, _revision(client)
    )
    assert result["restored"] is True
    assert _entry(entry_id) is None
