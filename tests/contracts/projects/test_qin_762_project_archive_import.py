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

"""QIN-762 (#1076) 契约与端到端行为测试：单项目一键归档打包与离线目录导入恢复。"""

from __future__ import annotations

import hashlib
import json
import os
import threading
import zipfile
from pathlib import Path
from typing import Any

import pytest
from fastapi.testclient import TestClient

from gw.api import routes_asset_registry, routes_projects
from gw.api.app import create_app
from gw.asset_registry import repository as asset_repo
from gw.core import storage
from gw.core.errors import CleanroomException
from gw.projects_hub import service as projects_service_module
from gw.projects_hub.models import ProjectCreateRequest
from gw.projects_hub.service import ProjectsService, owner_key_for_context
from gw.video_tasks import service as video_service_module


def _auth_headers(subject: str = "qin-762-owner", role: str = "admin") -> dict[str, str]:
    return {"Authorization": f"Bearer {subject}", "X-User-Role": role}


def _configure_isolated_env(
    monkeypatch: pytest.MonkeyPatch,
    data_dir: Path,
    projects_root: Path,
    allowed_root: Path,
) -> tuple[TestClient, ProjectsService]:
    data_dir.mkdir(parents=True, exist_ok=True)
    projects_root.mkdir(parents=True, exist_ok=True)
    allowed_root.mkdir(parents=True, exist_ok=True)
    video_dir = data_dir.parent / "video"
    auth_db = data_dir.parent / "auth" / "auth.sqlite3"
    monkeypatch.setenv("GW_RUNTIME_MODE", "test")
    monkeypatch.setenv("GW_DATA_DIR", str(data_dir))
    monkeypatch.setenv("GW_VIDEO_DATA_DIR", str(video_dir))
    monkeypatch.setenv("GW_LOCAL_AUTH_DB", str(auth_db))
    monkeypatch.setenv("GW_ALLOWED_ROOTS", str(allowed_root))
    monkeypatch.setenv("GW_AUTH_MODE", "local")
    storage.save(
        "storage_settings",
        {
            "schema_version": 1,
            "revision": 2,
            "projects_root": str(projects_root),
        },
    )
    service = ProjectsService(seed_golden_fixture=False, persistent=True)
    monkeypatch.setattr(projects_service_module, "default_projects_service", service)
    monkeypatch.setattr(routes_projects, "default_projects_service", service)
    monkeypatch.setattr(routes_asset_registry, "default_projects_service", service)
    monkeypatch.setattr(video_service_module, "default_projects_service", service)
    return TestClient(create_app()), service


def _valid_owner_key(subject: str = "qin-762-owner", role: str = "admin") -> str:
    from gw.core.auth import require_authenticated

    ctx = require_authenticated(f"Bearer {subject}", role)
    return owner_key_for_context(ctx)


def _create_project_with_assets(
    service: ProjectsService,
    *,
    owner_key: str,
    name: str,
    allowed_root: Path,
) -> dict[str, Any]:
    created = service.create_project(
        ProjectCreateRequest(name=name, project_type="film", workspace_mode="default"),
        owner_key=owner_key,
    )
    project = service.get_project(created.project_id)
    ws_dir = storage.resolve_project_workspace_dir(
        project.project_id,
        project.name,
        bucket=None,
        create=False,
        workspace_dir=project.workspace_dir,
        workspace_mode=project.workspace_mode,
    )
    # 写入项目专有脚本与片段文件
    script_bytes = b"# Episode 01\nINT. STUDIO - DAY\n"
    clip_bytes = b"\x00\x00\x00\x18ftypmp42FAKECLIPDATA"
    script_path = ws_dir / "01_script" / "script_ep01.md"
    clip_path = ws_dir / "04_clips" / "EP01" / "clip_001.mp4"
    script_path.parent.mkdir(parents=True, exist_ok=True)
    clip_path.parent.mkdir(parents=True, exist_ok=True)
    script_path.write_bytes(script_bytes)
    clip_path.write_bytes(clip_bytes)

    script_display = storage.format_project_media_relative_path(
        project.project_id,
        project.name,
        "01_script",
        "script_ep01.md",
    )
    clip_display = storage.format_project_media_relative_path(
        project.project_id,
        project.name,
        "04_clips",
        "clip_001.mp4",
        episode_code="EP01",
    )
    script_asset = asset_repo.register_project_media_asset(
        project_id=project.project_id,
        bucket="01_script",
        display_path=script_display,
        name="script_ep01.md",
        kind="document",
        sha256=hashlib.sha256(script_bytes).hexdigest(),
    )
    clip_asset = asset_repo.register_project_media_asset(
        project_id=project.project_id,
        bucket="04_clips",
        display_path=clip_display,
        name="clip_001.mp4",
        kind="video",
        episode_code="EP01",
        sha256=hashlib.sha256(clip_bytes).hexdigest(),
    )

    # 写入全局公共库参考文件（shared_pool）并关联到项目
    shared_file = allowed_root / "hero_ref.png"
    shared_bytes = b"\x89PNG\r\n\x1a\nSHAREDREFDATA"
    shared_file.write_bytes(shared_bytes)
    shared_sha = hashlib.sha256(shared_bytes).hexdigest()

    def add_shared(raw: dict[str, Any]) -> dict[str, Any]:
        aid = "ast_shared_hero_01"
        rec = asset_repo._plain_asset(
            aid,
            "hero_ref.png",
            "image",
            size_bytes=len(shared_bytes),
            tags=["shared"],
            metadata={},
            project_id=None,
            project_ids=[project.project_id],
            display_path=str(shared_file),
            storage_domain=asset_repo.STORAGE_DOMAIN_SHARED_POOL,
            canonical_relpath="hero_ref.png",
            root_id=storage.root_identity_id(allowed_root),
            sha256=shared_sha,
            hash_mode="full",
        )
        raw["assets"][aid] = rec
        raw["sequences"][aid] = True
        asset_repo._bump(raw)
        return dict(rec)

    shared_asset = asset_repo.state().mutate(add_shared)
    asset_repo.sync_project_manifest(project.project_id, project_name=project.name)
    return {
        "project": project,
        "ws_dir": ws_dir,
        "script_bytes": script_bytes,
        "clip_bytes": clip_bytes,
        "shared_file": shared_file,
        "shared_bytes": shared_bytes,
        "shared_sha": shared_sha,
        "script_asset": script_asset,
        "clip_asset": clip_asset,
        "shared_asset": shared_asset,
    }


def _archive_to_zip_and_extract(
    tmp_path: Path,
    monkeypatch: pytest.MonkeyPatch,
) -> tuple[dict[str, Any], dict[str, Any], Path]:
    data_a = tmp_path / "env_a" / "data_root"
    projects_a = tmp_path / "env_a" / "projects_root"
    allowed_a = tmp_path / "env_a" / "shared_pool"
    client, service_a = _configure_isolated_env(monkeypatch, data_a, projects_a, allowed_a)

    resp_list = client.get("/api/projects", headers=_auth_headers())
    assert resp_list.status_code == 200
    from gw.core.auth import require_authenticated

    ctx = require_authenticated("Bearer qin-762-owner", "admin")
    owner_key = owner_key_for_context(ctx)
    fixture = _create_project_with_assets(
        service_a,
        owner_key=owner_key,
        name="ArchiveDemo",
        allowed_root=allowed_a,
    )
    project_id = fixture["project"].project_id

    archive_resp = client.post(
        f"/api/projects/{project_id}/archive",
        json={"include_external_references": True},
        headers=_auth_headers(),
    )
    assert archive_resp.status_code == 200, archive_resp.text
    archive_data = archive_resp.json()
    assert archive_data["collected_count"] == 1
    assert archive_data["archive_filename"].endswith(".zip")
    # 公共库源文件字节级未修改
    assert hashlib.sha256(fixture["shared_file"].read_bytes()).hexdigest() == fixture["shared_sha"]

    # 解压至离线目录
    zip_path = data_a / archive_data["archive_relpath"]
    assert zip_path.is_file()
    extracted_dir = tmp_path / "offline_extracted"
    extracted_dir.mkdir(parents=True, exist_ok=True)
    with zipfile.ZipFile(zip_path, "r") as zf:
        names = zf.namelist()
        assert "project.manifest.json" in names
        assert "01_script/script_ep01.md" in names
        assert "04_clips/EP01/clip_001.mp4" in names
        assert any(name.startswith("02_references/collected/") for name in names)
        zf.extractall(extracted_dir)
    return fixture, archive_data, extracted_dir


def test_qin_762_archive_without_and_with_external_refs(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    """AC1：默认打包不含外部收集；include_external_references=True 只读收集且不改原项目/公共库。"""
    data_dir = tmp_path / "data"
    projects_root = tmp_path / "projects"
    allowed_root = tmp_path / "shared"
    _client, service = _configure_isolated_env(monkeypatch, data_dir, projects_root, allowed_root)

    fixture = _create_project_with_assets(
        service,
        owner_key=_valid_owner_key(),
        name="TwoModeProject",
        allowed_root=allowed_root,
    )
    pid = fixture["project"].project_id
    ws_dir: Path = fixture["ws_dir"]
    orig_manifest_before = (ws_dir / "project.manifest.json").read_bytes()

    # 模式 A：不收集外部引用
    res_plain = service.export_project_archive(
        pid,
        include_external_references=False,
        sync_manifest_fn=asset_repo.sync_project_manifest,
        collect_shared_refs_fn=asset_repo.collect_project_shared_reference_files,
    )
    assert res_plain["collected_count"] == 0
    zip_plain = data_dir / res_plain["archive_relpath"]
    with zipfile.ZipFile(zip_plain, "r") as zf:
        assert not any(n.startswith("02_references/collected/") for n in zf.namelist())
        manifest_plain = json.loads(zf.read("project.manifest.json").decode("utf-8"))
        assert len(manifest_plain["shared_references"]) == 1

    # 模式 B：只读收集外部引用
    res_collect = service.export_project_archive(
        pid,
        include_external_references=True,
        sync_manifest_fn=asset_repo.sync_project_manifest,
        collect_shared_refs_fn=asset_repo.collect_project_shared_reference_files,
    )
    assert res_collect["collected_count"] == 1
    zip_collect = data_dir / res_collect["archive_relpath"]
    with zipfile.ZipFile(zip_collect, "r") as zf:
        collected_members = [n for n in zf.namelist() if n.startswith("02_references/collected/")]
        assert len(collected_members) == 1
        assert zf.read(collected_members[0]) == fixture["shared_bytes"]
        manifest_collect = json.loads(zf.read("project.manifest.json").decode("utf-8"))
        assert manifest_collect["shared_references"] == []
        assert any(
            item["relative_path"] == collected_members[0]
            for item in manifest_collect["owned_assets"]
        )

    # 原公共库与原项目 manifest 未被修改
    assert fixture["shared_file"].read_bytes() == fixture["shared_bytes"]
    assert (ws_dir / "project.manifest.json").read_bytes() == orig_manifest_before


def test_qin_762_archive_destination_rejects_escape(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    """PM 安全红线：destination_dir 严禁指向受管 archives/ 之外的任意宿主机绝对路径。"""
    data_dir = tmp_path / "data"
    projects_root = tmp_path / "projects"
    allowed_root = tmp_path / "shared"
    _client, service = _configure_isolated_env(monkeypatch, data_dir, projects_root, allowed_root)

    fixture = _create_project_with_assets(
        service,
        owner_key=_valid_owner_key(),
        name="SafeDestProject",
        allowed_root=allowed_root,
    )
    outside_dir = tmp_path / "outside_escape"
    outside_dir.mkdir()
    with pytest.raises(CleanroomException) as exc_info:
        service.export_project_archive(
            fixture["project"].project_id,
            destination_dir=str(outside_dir),
        )
    assert exc_info.value.status_code == 403
    assert exc_info.value.code == "OUTPUT_PATH_NOT_ALLOWED"


def test_qin_762_roundtrip_archive_switch_root_import_cold_read(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    """AC2 / 持久化·冷读：打包 -> 解压 -> 切换全新空数据根 -> 离线导入 -> 冷读校验全部资产字节一致。"""
    fixture, _archive_data, extracted_dir = _archive_to_zip_and_extract(tmp_path, monkeypatch)
    orig_pid = fixture["project"].project_id

    # 切换至全新空数据根与全新 projects_root
    data_b = tmp_path / "env_b" / "data_root"
    projects_b = tmp_path / "env_b" / "projects_root"
    allowed_b = tmp_path / "env_b" / "shared_pool"
    client, _service_b = _configure_isolated_env(monkeypatch, data_b, projects_b, allowed_b)
    imp_resp = client.post(
        "/api/projects/import-workspace",
        json={"source_dir": str(extracted_dir), "on_conflict": "error"},
        headers=_auth_headers(),
    )
    assert imp_resp.status_code == 201, imp_resp.text
    imp_data = imp_resp.json()
    assert imp_data["project"]["project_id"] == orig_pid
    assert imp_data["id_rewritten"] is False
    assert imp_data["imported_asset_count"] >= 3

    # 冷读所有导入资产：包含原专有资产及 02_references/collected/ 独立副本（storage_domain=project_owned）
    snap = asset_repo.readonly_registry_snapshot()
    project_assets = [
        a for a in snap["assets"].values() if a.get("project_id") == orig_pid
    ]
    assert len(project_assets) >= 3
    by_name = {a["name"]: a for a in project_assets}
    assert by_name["script_ep01.md"]["storage_domain"] == asset_repo.STORAGE_DOMAIN_PROJECT_OWNED
    assert by_name["clip_001.mp4"]["storage_domain"] == asset_repo.STORAGE_DOMAIN_PROJECT_OWNED
    assert by_name["hero_ref.png"]["storage_domain"] == asset_repo.STORAGE_DOMAIN_PROJECT_OWNED

    assert asset_repo.media_file(by_name["script_ep01.md"]["asset_id"]).read_bytes() == fixture["script_bytes"]
    assert asset_repo.media_file(by_name["clip_001.mp4"]["asset_id"]).read_bytes() == fixture["clip_bytes"]
    assert asset_repo.media_file(by_name["hero_ref.png"]["asset_id"]).read_bytes() == fixture["shared_bytes"]

    # 冲突测试：再次以 error 导入返回 409；以 new_id 导入改绑全部资产到新项目 ID
    conflict_resp = client.post(
        "/api/projects/import-workspace",
        json={"source_dir": str(extracted_dir), "on_conflict": "error"},
        headers=_auth_headers(),
    )
    assert conflict_resp.status_code == 409, conflict_resp.text
    assert conflict_resp.json()["detail"]["code"] == "PROJECT_ID_CONFLICT"

    new_id_resp = client.post(
        "/api/projects/import-workspace",
        json={"source_dir": str(extracted_dir), "on_conflict": "new_id"},
        headers=_auth_headers(),
    )
    assert new_id_resp.status_code == 201, new_id_resp.text
    new_data = new_id_resp.json()
    new_pid = new_data["project"]["project_id"]
    assert new_pid != orig_pid
    assert new_data["id_rewritten"] is True

    snap2 = asset_repo.readonly_registry_snapshot()
    new_assets = [a for a in snap2["assets"].values() if a.get("project_id") == new_pid]
    assert len(new_assets) >= 3
    for a in new_assets:
        assert a["project_ids"] == [new_pid]
        assert a["storage_domain"] == asset_repo.STORAGE_DOMAIN_PROJECT_OWNED
        assert a["display_path"].startswith(f"projects_root/{new_data['project']['workspace_dir']}/")


def test_qin_762_import_rejects_malicious_manifest_and_self_ref(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    """持久化·恢复 / 安全：恶意 ../ 穿越、损坏 JSON、受管数据根内部目录必须 fail-closed 拒绝。"""
    data_dir = tmp_path / "data"
    projects_root = tmp_path / "projects"
    allowed_root = tmp_path / "shared"
    _client, service = _configure_isolated_env(monkeypatch, data_dir, projects_root, allowed_root)

    # 1. 含 ../ 的恶意 manifest
    bad_dir = tmp_path / "bad_traversal"
    bad_dir.mkdir()
    (bad_dir / "project.manifest.json").write_text(
        json.dumps(
            {
                "schema_version": "1.0",
                "project_id": "prj-evil",
                "name": "Evil",
                "updated_at": "2026-12-24T08:00:00Z",
                "buckets": {"script": "01_script"},
                "owned_assets": [
                    {
                        "asset_id": "ast_1",
                        "name": "evil.txt",
                        "kind": "document",
                        "bucket": "01_script",
                        "path_root_type": "project_workspace",
                        "relative_path": "../secret.txt",
                    }
                ],
                "shared_references": [],
            }
        ),
        encoding="utf-8",
    )
    with pytest.raises(CleanroomException) as exc1:
        service.import_project_workspace(str(bad_dir), owner_key=_valid_owner_key())
    assert exc1.value.status_code == 422

    # 2. 指向受管 data_root() 内部目录的导入必须拒绝
    internal_dir = data_dir / "data"
    internal_dir.mkdir(parents=True, exist_ok=True)
    with pytest.raises(CleanroomException) as exc2:
        service.import_project_workspace(str(internal_dir), owner_key=_valid_owner_key())
    assert exc2.value.status_code == 403
    assert exc2.value.code == "INVALID_IMPORT_SOURCE"


def test_qin_762_concurrent_import_allows_only_one(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    """进程·并发：并发导入同一目录仅一个成功、另一个返回 409 不产生双份脏数据。"""
    fixture, _archive_data, extracted_dir = _archive_to_zip_and_extract(tmp_path, monkeypatch)
    data_c = tmp_path / "env_c" / "data_root"
    projects_c = tmp_path / "env_c" / "projects_root"
    allowed_c = tmp_path / "env_c" / "shared_pool"
    _client_c, service_c = _configure_isolated_env(monkeypatch, data_c, projects_c, allowed_c)

    results: list[tuple[str, int | str]] = []
    barrier = threading.Barrier(2)

    def worker() -> None:
        barrier.wait()
        try:
            res = service_c.import_project_workspace(
                str(extracted_dir),
                on_conflict="error",
                owner_key=_valid_owner_key(),
                import_assets_fn=asset_repo.import_project_manifest_assets,
            )
            results.append(("ok", res["project"].project_id))
        except CleanroomException as exc:
            results.append(("err", exc.status_code))

    t1 = threading.Thread(target=worker)
    t2 = threading.Thread(target=worker)
    t1.start()
    t2.start()
    t1.join()
    t2.join()

    ok_count = sum(1 for k, _ in results if k == "ok")
    conflict_count = sum(1 for k, v in results if k == "err" and v == 409)
    assert ok_count == 1
    assert conflict_count == 1, results
    assert len(service_c.list_projects(archived=None, deleted=None, viewer_role="admin")) == 1
    assert os.path.isdir(projects_c)


def test_qin_762_archive_fails_when_external_ref_missing(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    """PM 裁决：include_external_references=True 且外部公共库文件缺失时 fail-closed 中止打包。"""
    data_dir = tmp_path / "data"
    projects_root = tmp_path / "projects"
    allowed_root = tmp_path / "shared"
    _client, service = _configure_isolated_env(monkeypatch, data_dir, projects_root, allowed_root)

    fixture = _create_project_with_assets(
        service,
        owner_key=_valid_owner_key(),
        name="MissingRefProject",
        allowed_root=allowed_root,
    )
    fixture["shared_file"].unlink()
    with pytest.raises(CleanroomException) as exc:
        service.export_project_archive(
            fixture["project"].project_id,
            include_external_references=True,
            sync_manifest_fn=asset_repo.sync_project_manifest,
            collect_shared_refs_fn=asset_repo.collect_project_shared_reference_files,
        )
    assert exc.value.status_code == 404
    assert exc.value.code == "EXTERNAL_REFERENCE_MISSING"


def test_qin_762_import_rejects_illegal_project_id_without_corrupting_state(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    """R1 P1-1 回归：非法/非 ASCII/超长 project_id 导入必须 fail-closed 拒绝，绝不污染持久状态导致 503。"""
    data_dir = tmp_path / "data"
    projects_root = tmp_path / "projects"
    allowed_root = tmp_path / "shared"
    _client, service = _configure_isolated_env(monkeypatch, data_dir, projects_root, allowed_root)

    illegal_ids = [
        "prj-坏/../id",
        "prj/slash",
        "prj with space",
        "p" * 129,
        "-starts-with-dash",
    ]
    for idx, bad_id in enumerate(illegal_ids):
        bad_dir = tmp_path / f"illegal_id_{idx}"
        bad_dir.mkdir(parents=True, exist_ok=True)
        (bad_dir / "project.manifest.json").write_text(
            json.dumps(
                {
                    "schema_version": 1,
                    "project_id": bad_id,
                    "name": f"BadProj{idx}",
                    "updated_at": "2026-12-24T00:00:00Z",
                    "buckets": {b: b for b in storage.PROJECT_WORKSPACE_BUCKETS},
                    "owned_assets": [],
                    "shared_references": [],
                }
            ),
            encoding="utf-8",
        )
        with pytest.raises(CleanroomException) as exc_info:
            service.import_project_workspace(
                str(bad_dir),
                on_conflict="error",
                owner_key=_valid_owner_key(),
                import_assets_fn=asset_repo.import_project_manifest_assets,
            )
        assert exc_info.value.status_code == 422
        assert exc_info.value.code == "INVALID_PROJECT_MANIFEST"

    # 校验持久项目域仍然完好，不出现 503 PROJECT_STATE_CORRUPT
    assert service.list_projects(archived=None, deleted=None, viewer_role="admin") == []
    reloaded = ProjectsService(seed_golden_fixture=False, persistent=True)
    assert reloaded.list_projects(archived=None, deleted=None, viewer_role="admin") == []


def test_qin_762_import_rejects_managed_data_root_and_active_project_dirs(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    """R1 P1-2 回归：严禁以受管 data_root() 内任意子目录（含默认 projects/ 活跃项目目录）作导入源。"""
    data_dir = tmp_path / "data"
    default_projects_root = data_dir / "projects"
    allowed_root = tmp_path / "shared"
    _client, service = _configure_isolated_env(
        monkeypatch, data_dir, default_projects_root, allowed_root
    )

    fixture = _create_project_with_assets(
        service,
        owner_key=_valid_owner_key(),
        name="ActiveSource",
        allowed_root=allowed_root,
    )
    active_ws: Path = fixture["ws_dir"]
    assert active_ws.is_dir()

    # 1. 以默认 projects/ 下的活跃项目目录作为导入源（即使 on_conflict=new_id）也必须 403 拒绝
    with pytest.raises(CleanroomException) as exc_active:
        service.import_project_workspace(
            str(active_ws),
            on_conflict="new_id",
            owner_key=_valid_owner_key(),
            import_assets_fn=asset_repo.import_project_manifest_assets,
        )
    assert exc_active.value.status_code == 403
    assert exc_active.value.code == "INVALID_IMPORT_SOURCE"

    # 2. 以 data_root() 下其他状态子目录（即便放入合法 manifest）作导入源也必须 403 拒绝
    other_state = data_dir / "some_other_state"
    other_state.mkdir(parents=True, exist_ok=True)
    (other_state / "project.manifest.json").write_text(
        json.dumps(
            {
                "schema_version": 1,
                "project_id": "prj-foreign-001",
                "name": "ForeignState",
                "updated_at": "2026-12-24T00:00:00Z",
                "buckets": {b: b for b in storage.PROJECT_WORKSPACE_BUCKETS},
                "owned_assets": [],
                "shared_references": [],
            }
        ),
        encoding="utf-8",
    )
    with pytest.raises(CleanroomException) as exc_state:
        service.import_project_workspace(
            str(other_state),
            on_conflict="error",
            owner_key=_valid_owner_key(),
            import_assets_fn=asset_repo.import_project_manifest_assets,
        )
    assert exc_state.value.status_code == 403
    assert exc_state.value.code == "INVALID_IMPORT_SOURCE"


def test_qin_762_collected_reference_episode_code_stays_none_and_rollback_cleans_assets(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    """R1 P2-1/P2-2 回归：02_references/collected/ 同步清单不误写 episode_code='collected'，且同步失败时资产回滚。"""
    fixture, _archive_data, extracted_dir = _archive_to_zip_and_extract(tmp_path, monkeypatch)
    data_d = tmp_path / "env_d" / "data_root"
    projects_d = tmp_path / "env_d" / "projects_root"
    allowed_d = tmp_path / "env_d" / "shared_pool"
    _client_d, service_d = _configure_isolated_env(monkeypatch, data_d, projects_d, allowed_d)

    # 先验证清单同步异常时资产注册表与项目记录一起回滚
    orig_sync = asset_repo.sync_project_manifest

    def _boom_sync(*_args, **_kwargs):
        raise CleanroomException(500, "SIMULATED_SYNC_FAILURE", "模拟清单同步失败")

    monkeypatch.setattr(asset_repo, "sync_project_manifest", _boom_sync)
    with pytest.raises(CleanroomException) as exc_boom:
        service_d.import_project_workspace(
            str(extracted_dir),
            on_conflict="error",
            owner_key=_valid_owner_key(),
            import_assets_fn=asset_repo.import_project_manifest_assets,
        )
    assert exc_boom.value.code == "SIMULATED_SYNC_FAILURE"
    assert service_d.list_projects(archived=None, deleted=None, viewer_role="admin") == []
    assert asset_repo.readonly_registry_snapshot()["assets"] == {}

    # 恢复正常同步并验证 02_references/collected/ 的 episode_code 为 None
    monkeypatch.setattr(asset_repo, "sync_project_manifest", orig_sync)
    res = service_d.import_project_workspace(
        str(extracted_dir),
        on_conflict="error",
        owner_key=_valid_owner_key(),
        import_assets_fn=asset_repo.import_project_manifest_assets,
    )
    imported_pid = res["project"].project_id
    ws_dir = projects_d / res["project"].workspace_dir
    synced_manifest = storage.read_project_manifest(ws_dir)
    collected_items = [
        item
        for item in synced_manifest["owned_assets"]
        if str(item.get("relative_path") or "").startswith("02_references/collected/")
    ]
    assert len(collected_items) == 1
    assert collected_items[0]["episode_code"] is None
    assert imported_pid == fixture["project"].project_id


def test_qin_762_chinese_project_name_archive_and_import_roundtrip(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    """QA D1 回归：含中文项目名执行一键归档打包返回 200，zip 文件名纯 ASCII 安全，包内保留中文名且可离线导入恢复。"""
    data_a = tmp_path / "cn_env_a" / "data"
    projects_a = tmp_path / "cn_env_a" / "projects"
    allowed_a = tmp_path / "cn_env_a" / "shared"
    client_a, service_a = _configure_isolated_env(monkeypatch, data_a, projects_a, allowed_a)

    cn_name = "UI收集源项目-玄胤测试-109819"
    fixture = _create_project_with_assets(
        service_a,
        owner_key=_valid_owner_key(),
        name=cn_name,
        allowed_root=allowed_a,
    )
    pid = fixture["project"].project_id

    resp = client_a.post(
        f"/api/projects/{pid}/archive",
        json={"include_external_references": True},
        headers=_auth_headers(),
    )
    assert resp.status_code == 200, resp.text
    archive_data = resp.json()
    assert archive_data["project_name"] == cn_name
    assert archive_data["archive_filename"].isascii()
    assert archive_data["archive_filename"].endswith(".zip")
    assert archive_data["collected_count"] == 1

    zip_path = data_a / archive_data["archive_relpath"]
    assert zip_path.is_file()
    extracted_dir = tmp_path / "cn_extracted"
    with zipfile.ZipFile(zip_path, "r") as zf:
        zf.extractall(extracted_dir)
        manifest_in_zip = json.loads(zf.read("project.manifest.json").decode("utf-8"))
        assert manifest_in_zip["name"] == cn_name

    # 切空数据根导入并验证中文项目名与资产字节完好恢复
    data_b = tmp_path / "cn_env_b" / "data"
    projects_b = tmp_path / "cn_env_b" / "projects"
    allowed_b = tmp_path / "cn_env_b" / "shared"
    client_b, _service_b = _configure_isolated_env(monkeypatch, data_b, projects_b, allowed_b)
    imp_resp = client_b.post(
        "/api/projects/import-workspace",
        json={"source_dir": str(extracted_dir), "on_conflict": "error"},
        headers=_auth_headers(),
    )
    assert imp_resp.status_code == 201, imp_resp.text
    assert imp_resp.json()["project"]["name"] == cn_name
    assert imp_resp.json()["imported_asset_count"] >= 3
