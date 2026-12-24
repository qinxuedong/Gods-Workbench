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

"""QIN-761 (#1075) 项目工作区全链路相对路径化与 project.manifest.json 自描述清单落盘契约测试。"""

from __future__ import annotations

import hashlib
import json
import os
import shutil
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path

import pytest
from fastapi.testclient import TestClient

from gw.asset_registry import repository as asset_repo
from gw.core import storage
from gw.core.errors import CleanroomException
from gw.media import repository as media_repo
from gw.projects_hub.models import ProjectCreateRequest, ProjectType
from gw.projects_hub.service import ProjectsService


def _isolated_client(monkeypatch: pytest.MonkeyPatch, tmp_path: Path) -> tuple[TestClient, Path]:
    data_dir = tmp_path / "data"
    video_dir = tmp_path / "video"
    auth_db = tmp_path / "auth" / "auth.sqlite3"
    monkeypatch.setenv("GW_RUNTIME_MODE", "test")
    monkeypatch.setenv("GW_DATA_DIR", str(data_dir))
    monkeypatch.setenv("GW_VIDEO_DATA_DIR", str(video_dir))
    monkeypatch.setenv("GW_LOCAL_AUTH_DB", str(auth_db))
    monkeypatch.delenv("GW_ALLOWED_ROOTS", raising=False)
    monkeypatch.setenv("GW_AUTH_MODE", "local")
    from gw.api import routes_asset_registry, routes_projects
    from gw.api.app import create_app
    from gw.projects_hub import service as projects_service_module
    from gw.video_tasks import service as video_service_module

    service = ProjectsService(seed_golden_fixture=False, persistent=True)
    monkeypatch.setattr(projects_service_module, "default_projects_service", service)
    monkeypatch.setattr(routes_projects, "default_projects_service", service)
    monkeypatch.setattr(routes_asset_registry, "default_projects_service", service)
    monkeypatch.setattr(video_service_module, "default_projects_service", service)
    return TestClient(create_app()), data_dir


def _auth_headers(subject: str = "qin-761-owner") -> dict[str, str]:
    return {
        "Authorization": f"Bearer {subject}",
        "X-User-Role": "admin",
    }


def test_relocate_projects_root_cold_read_zero_broken_links(
    monkeypatch: pytest.MonkeyPatch, tmp_path: Path
):
    """AC1 + 持久化·冷读：项目专有产物相对路径持久化，整体迁盘并冷读零断链。"""
    client, _data_dir = _isolated_client(monkeypatch, tmp_path)
    root_a = tmp_path / "disk_a" / "projects_root"
    root_a.mkdir(parents=True)
    storage.save(
        "storage_settings",
        {"schema_version": 1, "revision": 2, "projects_root": str(root_a)},
    )

    resp = client.post(
        "/api/asset-registry/projects",
        headers=_auth_headers(),
        json={"name": "迁盘零断链测试", "project_type": "film"},
    )
    assert resp.status_code == 201, resp.text
    proj = resp.json()["project"]
    project_id = proj["project_id"]
    workspace_dir_name = proj["workspace_dir"]
    project_dir_a = root_a / workspace_dir_name
    assert (project_dir_a / storage.PROJECT_MANIFEST_FILENAME).is_file()

    # 1) 经 persist_project_media_output 落盘到 04_clips/EP01 与 05_exports/EP01
    clip_bytes = b"QIN-761-CLIP-BYTES-001"
    clip_res = media_repo.persist_project_media_output(
        project_id,
        "clips",
        data=clip_bytes,
        prefix="shot",
        ext=".mp4",
        kind="video",
        name="shot_001.mp4",
        episode_code="EP01",
    )
    export_bytes = b"QIN-761-MASTER-BYTES-002"
    export_res = media_repo.persist_project_media_output(
        project_id,
        "05_exports",
        data=export_bytes,
        prefix="master",
        ext=".mp4",
        kind="video",
        name="master_ep01.mp4",
        episode_code="EP01",
    )

    # 2) 直接用纯项目相对路径（如 02_references/ref_001.png）登记资产
    ref_bytes = b"\x89PNG\r\n\x1a\nQIN761REF"
    ref_disk = project_dir_a / "02_references" / "ref_001.png"
    storage.write_file_atomic(ref_disk, ref_bytes)
    ref_asset = asset_repo.register_project_media_asset(
        project_id=project_id,
        bucket="02_references",
        display_path="02_references/ref_001.png",
        name="ref_001.png",
        kind="image",
        size_bytes=len(ref_bytes),
        sha256=hashlib.sha256(ref_bytes).hexdigest(),
    )

    for aid, expected_prefix in (
        (clip_res["asset_id"], "04_clips/EP01/"),
        (export_res["asset_id"], "05_exports/EP01/"),
        (ref_asset["asset_id"], "02_references/ref_001.png"),
    ):
        rec = asset_repo.get_asset(aid)
        assert rec["path_root_type"] == storage.PATH_ROOT_TYPE_PROJECT_WORKSPACE
        assert rec["workspace_relpath"].startswith(expected_prefix)
        assert ":" not in rec["workspace_relpath"]
        assert "\\" not in rec["workspace_relpath"]
        assert rec["metadata"]["path_root_type"] == storage.PATH_ROOT_TYPE_PROJECT_WORKSPACE
        assert rec["metadata"]["workspace_relpath"] == rec["workspace_relpath"]

    # 3) 物理整体搬迁 Projects Root 到新目录并更新 projects_root（零改数据库记录）
    root_b = tmp_path / "disk_b" / "nas_mount" / "projects_root"
    root_b.parent.mkdir(parents=True)
    shutil.move(str(root_a), str(root_b))
    assert not root_a.exists()
    storage.save(
        "storage_settings",
        {"schema_version": 1, "revision": 3, "projects_root": str(root_b)},
    )

    # 重建全新服务实例与 FastAPI TestClient（冷读验证）
    cold_client, _ = _isolated_client(monkeypatch, tmp_path)
    new_project_dir = root_b / workspace_dir_name

    # 验证冷读 manifest 与全链路文件回读/下载零断链
    manifest = storage.read_project_manifest(new_project_dir)
    assert manifest["schema_version"] == storage.PROJECT_MANIFEST_SCHEMA_VERSION
    assert manifest["project_id"] == project_id
    assert len(manifest["owned_assets"]) == 3

    for aid, expected_bytes in (
        (clip_res["asset_id"], clip_bytes),
        (export_res["asset_id"], export_bytes),
        (ref_asset["asset_id"], ref_bytes),
    ):
        resolved = asset_repo.media_file(aid)
        assert resolved is not None and resolved.is_file()
        assert resolved.is_relative_to(new_project_dir.resolve())
        assert resolved.read_bytes() == expected_bytes

        dl = media_repo.download_path({"asset_id": aid})
        assert dl["path"] == resolved
        assert dl["path"].read_bytes() == expected_bytes

        http_dl = cold_client.get(
            f"/api/download-output?asset_id={aid}",
            headers=_auth_headers(),
        )
        assert http_dl.status_code == 200, http_dl.text
        assert http_dl.content == expected_bytes


def test_backward_compatibility_for_legacy_media_output_and_display_path(
    monkeypatch: pytest.MonkeyPatch, tmp_path: Path
):
    """AC1：旧 media_output/ 记录与无新字段的既有 projects_root/... 记录保持完全向后兼容。"""
    client, data_dir = _isolated_client(monkeypatch, tmp_path)
    root_dir = tmp_path / "projects_root"
    root_dir.mkdir()
    storage.save(
        "storage_settings",
        {"schema_version": 1, "revision": 2, "projects_root": str(root_dir)},
    )

    # 1) 旧 media_output/ 产物记录
    legacy_dir = data_dir / "media_output" / "master"
    legacy_dir.mkdir(parents=True)
    legacy_file = legacy_dir / "legacy_master.mp4"
    legacy_file.write_bytes(b"LEGACY-MEDIA-OUTPUT")
    imported = asset_repo.import_assets(
        [{"name": "legacy_master.mp4", "kind": "video"}],
        "local",
        None,
    )
    legacy_aid = imported["asset_ids"][0]

    def _inject_legacy(raw):
        raw["assets"][legacy_aid]["display_path"] = "media_output/master/legacy_master.mp4"
        return raw

    asset_repo.state().mutate(_inject_legacy)
    assert asset_repo.media_file(legacy_aid) == legacy_file.resolve()
    assert media_repo.download_path({"path": "media_output/master/legacy_master.mp4"})["path"] == legacy_file.resolve()

    # 2) 无 path_root_type/workspace_relpath 的旧 projects_root/... 记录
    resp = client.post(
        "/api/asset-registry/projects",
        headers=_auth_headers(),
        json={"name": "旧项目记录兼容", "project_type": "film"},
    )
    assert resp.status_code == 201
    proj = resp.json()["project"]
    pid = proj["project_id"]
    old_style_file = root_dir / proj["workspace_dir"] / "04_clips" / "old_clip.mp4"
    old_style_file.write_bytes(b"OLD-PROJECTS-ROOT-RECORD")
    old_display = storage.format_project_media_relative_path(
        pid, "旧项目记录兼容", "04_clips", "old_clip.mp4"
    )
    imp2 = asset_repo.import_assets(
        [{"name": "old_clip.mp4", "kind": "video", "project_id": pid}],
        "local",
        None,
    )
    old_aid = imp2["asset_ids"][0]

    def _inject_old_project_record(raw):
        raw["assets"][old_aid]["display_path"] = old_display
        raw["assets"][old_aid]["storage_domain"] = asset_repo.STORAGE_DOMAIN_PROJECT_OWNED
        return raw

    asset_repo.state().mutate(_inject_old_project_record)
    assert asset_repo.media_file(old_aid) == old_style_file.resolve()
    assert media_repo.download_path({"asset_id": old_aid})["path"] == old_style_file.resolve()


def test_manifest_atomic_write_failure_preserves_original_bytes(
    monkeypatch: pytest.MonkeyPatch, tmp_path: Path
):
    """AC2 + 异步·失败 + 持久化·失败点：模拟 os.replace 失败时原 manifest 字节级完好，不留半截 .part。"""
    client, _ = _isolated_client(monkeypatch, tmp_path)
    root_dir = tmp_path / "projects_root"
    root_dir.mkdir()
    storage.save(
        "storage_settings",
        {"schema_version": 1, "revision": 2, "projects_root": str(root_dir)},
    )

    resp = client.post(
        "/api/asset-registry/projects",
        headers=_auth_headers(),
        json={"name": "原子失败点测试", "project_type": "film"},
    )
    assert resp.status_code == 201
    proj = resp.json()["project"]
    pid = proj["project_id"]
    pdir = root_dir / proj["workspace_dir"]
    manifest_path = pdir / storage.PROJECT_MANIFEST_FILENAME
    before_bytes = manifest_path.read_bytes()
    before_sha = hashlib.sha256(before_bytes).hexdigest()

    def _boom_replace(_src, _dst):
        raise OSError("simulated os.replace failure")

    monkeypatch.setattr(storage.os, "replace", _boom_replace)
    new_payload = {
        "schema_version": storage.PROJECT_MANIFEST_SCHEMA_VERSION,
        "project_id": pid,
        "name": "改名失败回滚",
        "updated_at": storage.now_iso(),
        "buckets": dict(storage.PROJECT_MANIFEST_BUCKETS),
        "owned_assets": [],
        "shared_references": [],
    }
    with pytest.raises(CleanroomException) as exc_info:
        storage.write_project_manifest_atomic(pdir, new_payload, project_id=pid)
    assert exc_info.value.code == "PROJECT_MANIFEST_WRITE_FAILED"

    # 原文件字节级完好，且无残留 .part 文件
    after_bytes = manifest_path.read_bytes()
    assert hashlib.sha256(after_bytes).hexdigest() == before_sha
    assert after_bytes == before_bytes
    leftover_parts = [p for p in pdir.iterdir() if p.name.endswith(".part")]
    assert leftover_parts == []


def test_manifest_concurrent_writes_no_lost_entries(
    monkeypatch: pytest.MonkeyPatch, tmp_path: Path
):
    """AC2 + 异步·乱序 + 进程·并发：同项目多线程并发写产物，manifest 原子更新不丢条目、不损坏 JSON。"""
    client, _ = _isolated_client(monkeypatch, tmp_path)
    root_dir = tmp_path / "projects_root"
    root_dir.mkdir()
    storage.save(
        "storage_settings",
        {"schema_version": 1, "revision": 2, "projects_root": str(root_dir)},
    )

    resp = client.post(
        "/api/asset-registry/projects",
        headers=_auth_headers(),
        json={"name": "并发清单测试", "project_type": "film"},
    )
    assert resp.status_code == 201
    proj = resp.json()["project"]
    pid = proj["project_id"]
    pdir = root_dir / proj["workspace_dir"]

    def _write_one(idx: int) -> str:
        res = media_repo.persist_project_media_output(
            pid,
            "clips",
            data=f"CONCURRENT-CLIP-{idx}".encode(),
            prefix=f"c{idx}",
            ext=".mp4",
            kind="video",
            name=f"clip_{idx:02d}.mp4",
            episode_code="EP01",
        )
        return res["asset_id"]

    with ThreadPoolExecutor(max_workers=6) as pool:
        created_ids = set(pool.map(_write_one, range(8)))

    assert len(created_ids) == 8
    manifest = storage.read_project_manifest(pdir)
    manifest_ids = {entry["asset_id"] for entry in manifest["owned_assets"]}
    assert manifest_ids == created_ids


def test_manifest_corruption_traversal_and_sanitization_fail_closed(
    monkeypatch: pytest.MonkeyPatch, tmp_path: Path
):
    """AC2 + 持久化·恢复 + PM 补强 2：损坏/越界/绝对路径/凭据键 fail-closed，但不误杀 secret_garden.png。"""
    client, _ = _isolated_client(monkeypatch, tmp_path)
    root_dir = tmp_path / "projects_root"
    root_dir.mkdir()
    storage.save(
        "storage_settings",
        {"schema_version": 1, "revision": 2, "projects_root": str(root_dir)},
    )

    resp = client.post(
        "/api/asset-registry/projects",
        headers=_auth_headers(),
        json={"name": "脱敏与恢复测试", "project_type": "film"},
    )
    assert resp.status_code == 201
    proj = resp.json()["project"]
    pid = proj["project_id"]
    pdir = root_dir / proj["workspace_dir"]

    # PM 补强 2：正常业务文件名 secret_garden.png / token_coin.mp4 不被误杀
    res_ok = media_repo.persist_project_media_output(
        pid,
        "references",
        data=b"SAFE-PNG",
        prefix="ref",
        ext=".png",
        kind="image",
        filename_hint="secret_garden.png",
        name="secret_garden.png",
    )
    assert res_ok["asset_id"]
    manifest_text = (pdir / storage.PROJECT_MANIFEST_FILENAME).read_text(encoding="utf-8")
    assert "secret_garden.png" in manifest_text
    assert str(root_dir) not in manifest_text
    assert ":\\" not in manifest_text

    # 相对路径防穿越直测
    for bad_rel in (
        "../outside.mp4",
        "04_clips/../../secret.txt",
        "C:\\Windows\\System32\\cmd.exe",
        "C:/evil/shot.mp4",
        "\\\\nas\\share\\a.mp4",
        "/etc/passwd",
        "04_clips\\win_sep.mp4",
        "99_unknown/a.mp4",
    ):
        with pytest.raises(CleanroomException) as exc_rel:
            storage.resolve_project_workspace_relative_path(pid, bad_rel, must_exist=False)
        assert exc_rel.value.code == "OUTPUT_PATH_NOT_ALLOWED"

    # 非法 manifest 载荷：越界相对路径、绝对路径、敏感键名、明文凭据前缀
    base_manifest = storage.read_project_manifest(pdir)

    bad_cases = [
        {**base_manifest, "owned_assets": [{"asset_id": "a1", "path_root_type": "project_workspace", "relative_path": "../escape.mp4"}]},
        {**base_manifest, "owned_assets": [{"asset_id": "a1", "path_root_type": "project_workspace", "relative_path": "C:/evil/a.mp4"}]},
        {**base_manifest, "api_key": "dummy"},
        {**base_manifest, "name": "sk-live-1234567890"},
        {**base_manifest, "name": "Bearer some-jwt-token"},
        {**base_manifest, "name": "C:\\Users\\demo\\projects"},
        {**base_manifest, "schema_version": "9.9"},
    ]
    for bad_payload in bad_cases:
        with pytest.raises(CleanroomException) as exc_val:
            storage.validate_project_manifest(bad_payload)
        assert exc_val.value.code == "INVALID_PROJECT_MANIFEST"

    # 磁盘 manifest 损坏 JSON -> 冷读 fail-closed
    manifest_file = pdir / storage.PROJECT_MANIFEST_FILENAME
    manifest_file.write_text("{broken json...", encoding="utf-8")
    with pytest.raises(CleanroomException) as exc_corrupt:
        storage.read_project_manifest(pdir)
    assert exc_corrupt.value.code == "INVALID_PROJECT_MANIFEST"

    # 磁盘 manifest 含越界相对路径 -> 冷读 fail-closed
    tampered = dict(base_manifest)
    tampered["owned_assets"] = [
        {
            "asset_id": "ast_evil",
            "path_root_type": "project_workspace",
            "relative_path": "04_clips/../../escape.mp4",
        }
    ]
    manifest_file.write_text(json.dumps(tampered), encoding="utf-8")
    with pytest.raises(CleanroomException) as exc_escape:
        storage.read_project_manifest(pdir)
    assert exc_escape.value.code == "INVALID_PROJECT_MANIFEST"


def test_custom_workspace_rollback_preserves_existing_manifest_and_asset_delete_syncs(
    monkeypatch: pytest.MonkeyPatch, tmp_path: Path
):
    """PM 补强 1 & 3：custom 目录失败回滚不误删原有清单；资产删除/恢复与项目改名同步刷新清单。"""
    client, _ = _isolated_client(monkeypatch, tmp_path)
    root_dir = tmp_path / "projects_root"
    root_dir.mkdir()
    storage.save(
        "storage_settings",
        {"schema_version": 1, "revision": 2, "projects_root": str(root_dir)},
    )

    # PM 补强 1：已存在的 custom 目录中原有 project.manifest.json 在建项失败回滚后字节级保留
    existing_custom = tmp_path / "existing_custom_workspace"
    existing_custom.mkdir()
    existing_manifest_file = existing_custom / storage.PROJECT_MANIFEST_FILENAME
    original_manifest_bytes = b'{"schema_version":"1.0","project_id":"legacy","name":"keep-me","updated_at":"2026-01-01T00:00:00Z","buckets":{"exports":"05_exports"},"owned_assets":[],"shared_references":[]}\n'
    existing_manifest_file.write_bytes(original_manifest_bytes)

    svc = ProjectsService(seed_golden_fixture=False, persistent=True)

    def _fail_publish(_pid: str) -> None:
        raise RuntimeError("injected publish failure")

    with pytest.raises(RuntimeError, match="injected publish failure"):
        svc.create_project(
            ProjectCreateRequest(
                name="失败回滚自定义项目",
                project_type=ProjectType.FILM,
                workspace_mode="custom",
                workspace_dir=str(existing_custom),
            ),
            owner_key=hashlib.sha256(b"owner-custom").hexdigest(),
            before_publish=_fail_publish,
        )
    assert existing_manifest_file.is_file()
    assert existing_manifest_file.read_bytes() == original_manifest_bytes

    # PM 补强 3：资产删除/恢复与公共池引用同步刷新清单
    resp = client.post(
        "/api/asset-registry/projects",
        headers=_auth_headers(),
        json={"name": "同步刷新项目", "project_type": "film"},
    )
    assert resp.status_code == 201
    proj = resp.json()["project"]
    pid = proj["project_id"]
    pdir = root_dir / proj["workspace_dir"]

    # 改名后 manifest.name 同步刷新
    patch_resp = client.patch(
        f"/api/asset-registry/projects/{pid}",
        headers=_auth_headers(),
        json={"name": "同步刷新项目-已改名", "expected_version": 1},
    )
    assert patch_resp.status_code == 200
    assert storage.read_project_manifest(pdir)["name"] == "同步刷新项目-已改名"

    # 写入 1 个专有产物 + 1 个公共资产引用
    owned = media_repo.persist_project_media_output(
        pid,
        "clips",
        data=b"CLIP-DATA",
        prefix="shot",
        ext=".mp4",
        kind="video",
        name="shot_sync.mp4",
    )
    shared = asset_repo.import_assets(
        [
            {
                "name": "public_bg.png",
                "kind": "image",
                "project_id": pid,
                "sha256": "a" * 64,
                "size_bytes": 4096,
            }
        ],
        "local",
        None,
    )
    shared_aid = shared["asset_ids"][0]
    m1 = storage.read_project_manifest(pdir)
    assert [a["asset_id"] for a in m1["owned_assets"]] == [owned["asset_id"]]
    assert [r["asset_id"] for r in m1["shared_references"]] == [shared_aid]
    assert m1["shared_references"][0]["read_only"] is True
    assert m1["shared_references"][0]["sha256"] == "a" * 64

    # 删除专有产物与公共引用 -> 清单立即移除幽灵条目
    rev = asset_repo.state().read()["revision"]
    del_owned = asset_repo.delete_asset(owned["asset_id"], expected_version=rev)
    m2 = storage.read_project_manifest(pdir)
    assert m2["owned_assets"] == []
    assert [r["asset_id"] for r in m2["shared_references"]] == [shared_aid]

    rev2 = asset_repo.state().read()["revision"]
    asset_repo.delete_asset(shared_aid, expected_version=rev2)
    m3 = storage.read_project_manifest(pdir)
    assert m3["owned_assets"] == []
    assert m3["shared_references"] == []

    # 从回收站恢复专有产物 -> 清单重新包含该条目
    rev3 = asset_repo.state().read()["revision"]
    asset_repo.restore_from_recycle(del_owned["recycle_entry_id"], expected_version=rev3)
    m4 = storage.read_project_manifest(pdir)
    assert [a["asset_id"] for a in m4["owned_assets"]] == [owned["asset_id"]]


def test_legacy_project_without_manifest_rename_skips_safely_and_corrupt_manifest_rolls_back(
    monkeypatch: pytest.MonkeyPatch,
    tmp_path: Path,
) -> None:
    """P1-1 回归：老项目（已有资产但无 manifest）改名安全跳过不伪造空清单；清单损坏时改名回滚状态。"""
    client, _ = _isolated_client(monkeypatch, tmp_path)
    root_dir = tmp_path / "projects_root_legacy_rename"
    root_dir.mkdir(parents=True, exist_ok=True)
    storage.save("storage_settings", {"revision": 1, "projects_root": str(root_dir)})

    resp = client.post(
        "/api/asset-registry/projects",
        headers=_auth_headers(),
        json={"name": "旧项目有资产", "project_type": "film"},
    )
    assert resp.status_code == 201
    proj = resp.json()["project"]
    pid = proj["project_id"]
    pdir = root_dir / proj["workspace_dir"]

    owned = media_repo.persist_project_media_output(
        pid,
        "clips",
        data=b"LEGACY-CLIP-DATA",
        prefix="shot",
        ext=".mp4",
        kind="video",
        name="legacy_shot.mp4",
    )
    asset_id = owned["asset_id"]
    assert [a["asset_id"] for a in storage.read_project_manifest(pdir)["owned_assets"]] == [asset_id]

    # 移除 project.manifest.json 模拟 QIN-761 之前的存量老项目（物理目录与注册表资产均在，无清单）
    manifest_path = pdir / storage.PROJECT_MANIFEST_FILENAME
    manifest_path.unlink()
    assert not manifest_path.exists()

    # 改名应成功，且安全跳过清单写入（绝不伪造 owned_assets=[] 空清单）
    patch_resp = client.patch(
        f"/api/asset-registry/projects/{pid}",
        headers=_auth_headers(),
        json={"name": "旧项目改名后", "expected_version": 1},
    )
    assert patch_resp.status_code == 200, patch_resp.text
    assert not manifest_path.exists()
    with pytest.raises(CleanroomException) as exc_info:
        storage.read_project_manifest(pdir)
    assert exc_info.value.status_code == 404
    assert exc_info.value.code == "PROJECT_MANIFEST_NOT_FOUND"

    # 既有资产在注册表与流式媒体读取均保持完好
    assert asset_repo.get_asset(asset_id)["project_id"] == pid
    media_resp = client.get(
        f"/api/asset-registry/assets/{asset_id}/media",
        headers=_auth_headers(),
    )
    assert media_resp.status_code == 200
    assert media_resp.content == b"LEGACY-CLIP-DATA"

    # 非阻断观察 #1 回归：清单损坏时改名 fail-closed 且回滚项目状态（不递增版本导致重试 409）
    manifest_path.write_text("{broken json", encoding="utf-8")
    bad_patch = client.patch(
        f"/api/asset-registry/projects/{pid}",
        headers=_auth_headers(),
        json={"name": "损坏清单不应提交", "expected_version": 2},
    )
    assert bad_patch.status_code == 422
    get_resp = client.get(f"/api/projects/{pid}", headers=_auth_headers())
    assert get_resp.status_code == 200, get_resp.text
    current_proj = get_resp.json()["project"]
    assert current_proj["name"] == "旧项目改名后"
    assert current_proj["version"] == 2
    # 移除损坏清单后用原 expected_version=2 重试改名应成功（不会 409 冲突）
    manifest_path.unlink()
    retry_patch = client.patch(
        f"/api/asset-registry/projects/{pid}",
        headers=_auth_headers(),
        json={"name": "旧项目重试改名成功", "expected_version": 2},
    )
    assert retry_patch.status_code == 200, retry_patch.text
    assert not manifest_path.exists()
