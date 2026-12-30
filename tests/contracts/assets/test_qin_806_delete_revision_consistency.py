"""QIN-806 后端删除响应 revision 一致性与防并发串号契约测试。"""

from __future__ import annotations

import json
import os
import subprocess
import sys
from pathlib import Path
from typing import Any

import pytest
from fastapi.testclient import TestClient

from gw.api.app import create_app
from gw.asset_registry import lifecycle
from gw.asset_registry import repository as asset_repo
from gw.core import storage

AUTH_HEADERS = {
    "Authorization": "Bearer cleanroom-test",
    "X-User-Role": "editor",
    "Origin": "http://localhost",
}


def _configure_isolated_env(monkeypatch: pytest.MonkeyPatch, tmp_path: Path) -> tuple[dict[str, str], Path]:
    data_dir = tmp_path / "data"
    allowed_dir = tmp_path / "allowed"
    data_dir.mkdir(parents=True, exist_ok=True)
    allowed_dir.mkdir(parents=True, exist_ok=True)

    env_patch = {
        "GW_RUNTIME_MODE": "test",
        "GW_AUTH_MODE": "local",
        "GW_DATA_DIR": str(data_dir),
        "GW_LOCAL_AUTH_DB": str(tmp_path / "auth" / "auth.sqlite3"),
        "GW_VIDEO_DATA_DIR": str(tmp_path / "video"),
        "GW_ALLOWED_ROOTS": str(allowed_dir),
        "GW_DISABLE_AGENT_INTEGRATION": "1",
    }
    for key, value in env_patch.items():
        monkeypatch.setenv(key, value)
    asset_repo._REGISTRY_SNAPSHOT_CACHE = None
    asset_repo._SNAPSHOT_PATHS_CACHE = None
    return env_patch, allowed_dir


def _seed_local_asset(asset_id: str, file_path: Path) -> dict[str, Any]:
    root_id, canonical = storage.location_identity(file_path)
    st = file_path.stat()
    return {
        "id": asset_id,
        "asset_id": asset_id,
        "name": file_path.name,
        "kind": "document",
        "display_path": str(file_path),
        "root_id": root_id,
        "storage_root_id": root_id,
        "canonical_relpath": canonical,
        "relative_path": canonical,
        "size_bytes": int(st.st_size),
        "version": 1,
        "created_at": "2026-12-27T00:00:00Z",
        "updated_at": "2026-12-27T00:00:00Z",
        "hidden": False,
        "archived": False,
        "is_remote": False,
        "metadata": {},
        "tags": [],
        "relations": [],
    }


def _seed_virtual_asset(asset_id: str, name: str) -> dict[str, Any]:
    return {
        "id": asset_id,
        "asset_id": asset_id,
        "name": name,
        "kind": "document",
        "display_path": "",
        "public_url": f"https://example.invalid/{name}",
        "size_bytes": 16,
        "version": 1,
        "created_at": "2026-12-27T00:00:00Z",
        "updated_at": "2026-12-27T00:00:00Z",
        "hidden": False,
        "archived": False,
        "is_remote": True,
        "metadata": {},
        "tags": [],
        "relations": [],
    }


def _save_assets(assets: dict[str, dict[str, Any]]) -> None:
    raw = asset_repo._blank()
    raw["assets"] = assets
    storage.save(asset_repo.NS_REGISTRY, raw)
    asset_repo._REGISTRY_SNAPSHOT_CACHE = None
    asset_repo._SNAPSHOT_PATHS_CACHE = None


def test_physical_delete_revision_matches_status_and_cross_process_cold_read(
    monkeypatch: pytest.MonkeyPatch, tmp_path: Path
) -> None:
    """有物理文件素材 DELETE 返回的 revision 必须与 /status 及跨进程冷读严格一致。"""
    env_patch, allowed_dir = _configure_isolated_env(monkeypatch, tmp_path)
    f1 = allowed_dir / "shot_01.txt"
    f2 = allowed_dir / "shot_02.txt"
    f1.write_text("shot one", encoding="utf-8")
    f2.write_text("shot two", encoding="utf-8")
    _save_assets(
        {
            "ast_phys_1": _seed_local_asset("ast_phys_1", f1),
            "ast_phys_2": _seed_local_asset("ast_phys_2", f2),
        }
    )

    with TestClient(create_app()) as client:
        st0 = client.get("/api/asset-registry/status", headers=AUTH_HEADERS)
        assert st0.status_code == 200, st0.text
        rev0 = int(st0.json()["revision"])

        rdel = client.request(
            "DELETE",
            "/api/asset-registry/assets/ast_phys_1",
            headers=AUTH_HEADERS,
            json={"expected_version": rev0},
        )
        assert rdel.status_code == 200, rdel.text
        body = rdel.json()
        assert body["deleted"] is True
        assert isinstance(body.get("operation"), dict)
        assert "revision" not in body["operation"]
        del_rev = int(body["revision"])

        st1 = client.get("/api/asset-registry/status", headers=AUTH_HEADERS)
        assert st1.status_code == 200, st1.text
        status_rev = int(st1.json()["revision"])
        assert del_rev == status_rev, f"DELETE revision={del_rev} != /status revision={status_rev}"

    # 独立全新子进程冷读 SQLite / 磁盘状态，验证 revision 严格一致
    repo_root = str(Path(__file__).resolve().parents[3])
    child_env = os.environ.copy()
    child_env.update(env_patch)
    child_env["PYTHONPATH"] = repo_root
    reader_code = (
        "import json\n"
        "from fastapi.testclient import TestClient\n"
        "from gw.api.app import create_app\n"
        "AUTH = {'Authorization': 'Bearer cleanroom-test', 'X-User-Role': 'editor', 'Origin': 'http://localhost'}\n"
        "with TestClient(create_app()) as c:\n"
        "    st = c.get('/api/asset-registry/status', headers=AUTH)\n"
        "    lst = c.get('/api/asset-registry/assets', headers=AUTH)\n"
        "    gone = c.get('/api/asset-registry/assets/ast_phys_1', headers=AUTH)\n"
        "    print(json.dumps({\n"
        "        'revision': int(st.json()['revision']),\n"
        "        'remaining_ids': [i['id'] for i in lst.json().get('items', [])],\n"
        "        'gone_status': gone.status_code,\n"
        "    }))\n"
    )
    proc = subprocess.run(  # noqa: S603  # 测试以参数列表调用本地隔离进程，不启用 shell
        [sys.executable, "-c", reader_code],
        env=child_env,
        capture_output=True,
        text=True,
        encoding="utf-8",
        check=False,
    )
    assert proc.returncode == 0, proc.stdout + proc.stderr
    cold = json.loads([line for line in proc.stdout.splitlines() if line.strip().startswith("{")][-1])
    assert cold["revision"] == del_rev, f"cold revision={cold['revision']} != DELETE revision={del_rev}"
    assert cold["remaining_ids"] == ["ast_phys_2"]
    assert cold["gone_status"] == 404


def test_virtual_asset_delete_without_display_path_does_not_double_bump(
    monkeypatch: pytest.MonkeyPatch, tmp_path: Path
) -> None:
    """无物理文件/无 display_path 素材删除不触发二次 _bump，响应 revision 与 /status 一致。"""
    _configure_isolated_env(monkeypatch, tmp_path)
    _save_assets(
        {
            "ast_remote_1": _seed_virtual_asset("ast_remote_1", "remote_01.txt"),
            "ast_remote_2": _seed_virtual_asset("ast_remote_2", "remote_02.txt"),
        }
    )

    with TestClient(create_app()) as client:
        st0 = client.get("/api/asset-registry/status", headers=AUTH_HEADERS)
        assert st0.status_code == 200, st0.text
        rev0 = int(st0.json()["revision"])

        rdel = client.request(
            "DELETE",
            "/api/asset-registry/assets/ast_remote_1",
            headers=AUTH_HEADERS,
            json={"expected_version": rev0},
        )
        assert rdel.status_code == 200, rdel.text
        body = rdel.json()
        assert body["deleted"] is True
        assert body.get("operation") is None
        assert int(body["revision"]) == rev0 + 1

        st1 = client.get("/api/asset-registry/status", headers=AUTH_HEADERS)
        assert st1.status_code == 200, st1.text
        assert int(st1.json()["revision"]) == int(body["revision"]) == rev0 + 1


def test_physical_delete_returns_exact_recycle_bump_revision_not_concurrent_external_bump(
    monkeypatch: pytest.MonkeyPatch, tmp_path: Path
) -> None:
    """recycle_asset 落盘后若有并发写推高全局 revision，DELETE 响应仍必须精确返回本次 _bump 版本号。"""
    _configure_isolated_env(monkeypatch, tmp_path)
    f1 = tmp_path / "allowed" / "race_01.txt"
    f2 = tmp_path / "allowed" / "race_02.txt"
    f1.write_text("race one", encoding="utf-8")
    f2.write_text("race two", encoding="utf-8")
    _save_assets(
        {
            "ast_race_1": _seed_local_asset("ast_race_1", f1),
            "ast_race_2": _seed_local_asset("ast_race_2", f2),
        }
    )

    orig_update_journal = lifecycle._update_journal
    concurrent_revs: list[int] = []

    def _inject_concurrent_bump(*args: Any, **kwargs: Any) -> Any:
        # 此时 recycle_asset 内的 repo.state().mutate(mutate) 已完成二次 _bump；
        # 模拟并发写（如后台索引/其他标签页）立刻将全局 revision 再推高 1。
        def _external_write(raw_state: dict[str, Any]) -> bool:
            concurrent_revs.append(asset_repo._bump(raw_state))
            return True

        asset_repo.state().mutate(_external_write)
        return orig_update_journal(*args, **kwargs)

    monkeypatch.setattr(lifecycle, "_update_journal", _inject_concurrent_bump)

    with TestClient(create_app()) as client:
        st0 = client.get("/api/asset-registry/status", headers=AUTH_HEADERS)
        assert st0.status_code == 200, st0.text
        rev0 = int(st0.json()["revision"])

        rdel = client.request(
            "DELETE",
            "/api/asset-registry/assets/ast_race_1",
            headers=AUTH_HEADERS,
            json={"expected_version": rev0},
        )
        assert rdel.status_code == 200, rdel.text
        del_rev = int(rdel.json()["revision"])

        assert len(concurrent_revs) == 1
        external_rev = concurrent_revs[0]
        # 首次 delete_asset 推进到 rev0 + 1，recycle_asset 二次 _bump 推进到 rev0 + 2，
        # 外部并发写再推进到 rev0 + 3；DELETE 响应必须精确返回 rev0 + 2，绝不串号返回 rev0 + 3。
        assert del_rev == rev0 + 2, f"期望返回本次 recycle _bump 版本 {rev0 + 2}，实得 {del_rev}"
        assert external_rev == rev0 + 3
        assert del_rev < external_rev

        st1 = client.get("/api/asset-registry/status", headers=AUTH_HEADERS)
        assert st1.status_code == 200, st1.text
        assert int(st1.json()["revision"]) == external_rev
