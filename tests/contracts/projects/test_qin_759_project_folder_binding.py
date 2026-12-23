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

"""QIN-759 (#1073) 新建项目目录绑定持久化、5 桶初始化与三条架构护栏契约测试。"""

from __future__ import annotations

import hashlib
import json
import os
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path

import pytest
from fastapi.testclient import TestClient

from gw.core import storage
from gw.core.errors import CleanroomException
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


def _auth_headers(subject: str = "qin-759-owner") -> dict[str, str]:
    return {
        "Authorization": f"Bearer {subject}",
        "X-User-Role": "admin",
    }


def _read_projects_json(data_dir: Path) -> dict:
    return json.loads((data_dir / "projects.json").read_text(encoding="utf-8"))


def test_create_project_default_mode_initializes_five_buckets_and_freezes_dir(
    monkeypatch: pytest.MonkeyPatch, tmp_path: Path
):
    client, data_dir = _isolated_client(monkeypatch, tmp_path)
    custom_root = tmp_path / "projects_root"
    custom_root.mkdir()
    storage.save("storage_settings", {"schema_version": 1, "revision": 2, "projects_root": str(custom_root)})

    resp = client.post(
        "/api/asset-registry/projects",
        headers=_auth_headers(),
        json={"name": "深渊回响：先导片", "project_type": "film"},
    )
    assert resp.status_code == 201, resp.text
    proj = resp.json()["project"]
    project_id = proj["project_id"]
    short_id = hashlib.sha256(project_id.encode("utf-8")).hexdigest()[:10]
    assert proj["workspace_mode"] == "default"
    assert proj["workspace_dir"] == f"深渊回响：先导片__{short_id}" or proj["workspace_dir"].endswith(f"__{short_id}")

    expected_dir = custom_root / proj["workspace_dir"]
    assert expected_dir.is_dir()
    for bucket in storage.PROJECT_WORKSPACE_BUCKETS:
        assert (expected_dir / bucket).is_dir()

    # 护栏 1：修改项目显示名称严禁物理 rename 磁盘目录，workspace_dir 保持冻结。
    patch_resp = client.patch(
        f"/api/asset-registry/projects/{project_id}",
        headers=_auth_headers(),
        json={"name": "全新改名项目", "expected_version": 1},
    )
    assert patch_resp.status_code == 200, patch_resp.text
    assert expected_dir.is_dir()
    persisted = _read_projects_json(data_dir)["projects"][project_id]
    assert persisted["name"] == "全新改名项目"
    assert persisted["workspace_mode"] == "default"
    assert persisted["workspace_dir"] == proj["workspace_dir"]

    resolved_after_rename = storage.resolve_project_workspace_dir(
        project_id,
        persisted["name"],
        bucket="05_exports",
        workspace_dir=persisted["workspace_dir"],
        workspace_mode=persisted["workspace_mode"],
    )
    assert resolved_after_rename == (expected_dir / "05_exports").resolve()

    # 契约层禁止通过 PATCH 篡改 workspace_dir。
    forbid_resp = client.patch(
        f"/api/asset-registry/projects/{project_id}",
        headers=_auth_headers(),
        json={"workspace_dir": str(tmp_path / "hijack"), "expected_version": 2},
    )
    assert forbid_resp.status_code in (400, 422)


def test_create_project_custom_dir_validates_initializes_and_cold_reads(
    monkeypatch: pytest.MonkeyPatch, tmp_path: Path
):
    client, data_dir = _isolated_client(monkeypatch, tmp_path)
    custom_dir = tmp_path / "external_drive" / "commercial_job_01"
    custom_dir.parent.mkdir(parents=True)

    resp = client.post(
        "/api/asset-registry/projects",
        headers=_auth_headers(),
        json={
            "name": "商单项目 A",
            "project_type": "series",
            "workspace_mode": "custom",
            "workspace_dir": str(custom_dir),
        },
    )
    assert resp.status_code == 201, resp.text
    proj = resp.json()["project"]
    assert proj["workspace_mode"] == "custom"
    assert Path(proj["workspace_dir"]) == custom_dir.resolve()
    for bucket in storage.PROJECT_WORKSPACE_BUCKETS:
        assert (custom_dir / bucket).is_dir()

    # 持久化冷读：重建 ProjectsService 实例读盘，workspace_dir 与上次提交完全一致。
    cold_service = ProjectsService(seed_golden_fixture=False, persistent=True)
    cold_item = cold_service.get_project(proj["project_id"])
    assert cold_item.workspace_mode == "custom"
    assert cold_item.workspace_dir == str(custom_dir.resolve())


def test_create_project_rejects_invalid_custom_paths_without_creating_record(
    monkeypatch: pytest.MonkeyPatch, tmp_path: Path
):
    client, data_dir = _isolated_client(monkeypatch, tmp_path)
    regular_file = tmp_path / "not_a_dir.txt"
    regular_file.write_text("x", encoding="utf-8")

    invalid_cases = [
        {"name": "P1", "project_type": "film", "workspace_mode": "custom", "workspace_dir": "relative/path"},
        {"name": "P2", "project_type": "film", "workspace_mode": "custom", "workspace_dir": str(tmp_path / ".." / "escape")},
        {"name": "P3", "project_type": "film", "workspace_mode": "custom", "workspace_dir": str(regular_file)},
        {"name": "P4", "project_type": "film", "workspace_mode": "custom", "workspace_dir": ""},
        {"name": "P5", "project_type": "film", "workspace_mode": "default", "workspace_dir": str(tmp_path / "should_reject")},
    ]
    for body in invalid_cases:
        resp = client.post("/api/asset-registry/projects", headers=_auth_headers(), json=body)
        assert resp.status_code in (400, 422), (body, resp.status_code, resp.text)

    if (data_dir / "projects.json").exists():
        assert _read_projects_json(data_dir)["projects"] == {}


def test_guardrail_rejects_overlap_and_parent_child_with_public_asset_roots(
    monkeypatch: pytest.MonkeyPatch, tmp_path: Path
):
    client, data_dir = _isolated_client(monkeypatch, tmp_path)
    asset_pool = tmp_path / "public_pool" / "library"
    asset_pool.mkdir(parents=True)
    monkeypatch.setenv("GW_ALLOWED_ROOTS", str(asset_pool))

    # 1) 相等、2) 子目录、3) 父目录均必须被拒绝
    for candidate in (asset_pool, asset_pool / "sub_proj", asset_pool.parent):
        resp = client.post(
            "/api/asset-registry/projects",
            headers=_auth_headers(),
            json={
                "name": "冲突项目",
                "project_type": "film",
                "workspace_mode": "custom",
                "workspace_dir": str(candidate),
            },
        )
        assert resp.status_code == 400, (candidate, resp.status_code, resp.text)
        assert resp.json()["detail"]["code"] == "PROJECT_WORKSPACE_OVERLAPS_ASSET_ROOT"

    # 4) 默认 ProjectsRoot 落入公共资产池内部时也必须被拒绝
    nested_projects_root = asset_pool / "nested_projects"
    nested_projects_root.mkdir()
    storage.save(
        "storage_settings",
        {"schema_version": 1, "revision": 2, "projects_root": str(nested_projects_root)},
    )
    resp_default = client.post(
        "/api/asset-registry/projects",
        headers=_auth_headers(),
        json={"name": "默认嵌套冲突", "project_type": "film"},
    )
    assert resp_default.status_code == 400, resp_default.text
    assert resp_default.json()["detail"]["code"] == "PROJECT_WORKSPACE_OVERLAPS_ASSET_ROOT"

    if (data_dir / "projects.json").exists():
        assert _read_projects_json(data_dir)["projects"] == {}


def test_concurrent_same_name_projects_do_not_collide(
    monkeypatch: pytest.MonkeyPatch, tmp_path: Path
):
    client, _ = _isolated_client(monkeypatch, tmp_path)
    projects_root = tmp_path / "concurrent_projects_root"
    projects_root.mkdir()
    storage.save("storage_settings", {"schema_version": 1, "revision": 2, "projects_root": str(projects_root)})

    def _create_once(_idx: int):
        return client.post(
            "/api/asset-registry/projects",
            headers=_auth_headers(),
            json={"name": "同名并发项目", "project_type": "film"},
        )

    with ThreadPoolExecutor(max_workers=2) as pool:
        responses = list(pool.map(_create_once, range(2)))

    assert all(r.status_code == 201 for r in responses), [r.text for r in responses]
    dirs = [r.json()["project"]["workspace_dir"] for r in responses]
    assert len(set(dirs)) == 2
    for d in dirs:
        assert (projects_root / d / "05_exports").is_dir()


def test_bucket_init_failure_aborts_projects_json_commit(
    monkeypatch: pytest.MonkeyPatch, tmp_path: Path
):
    client, data_dir = _isolated_client(monkeypatch, tmp_path)
    custom_dir = tmp_path / "fail_point_project"

    def _boom(_workspace_dir: Path) -> Path:
        raise OSError("simulated disk full")

    monkeypatch.setattr(storage, "initialize_project_workspace_buckets", _boom)

    resp = client.post(
        "/api/asset-registry/projects",
        headers=_auth_headers(),
        json={
            "name": "失败点项目",
            "project_type": "film",
            "workspace_mode": "custom",
            "workspace_dir": str(custom_dir),
        },
    )
    assert resp.status_code == 503, resp.text
    assert resp.json()["detail"]["code"] == "PROJECT_WORKSPACE_INIT_FAILED"
    assert _read_projects_json(data_dir)["projects"] == {}
    assert not custom_dir.exists()


def test_legacy_project_without_workspace_dir_falls_back_compatibly(
    monkeypatch: pytest.MonkeyPatch, tmp_path: Path
):
    client, data_dir = _isolated_client(monkeypatch, tmp_path)
    # 先创建一个正常项目拿到合法命名空间与记录结构，再剥离其 workspace_dir 模拟存量老项目。
    resp = client.post(
        "/api/asset-registry/projects",
        headers=_auth_headers(),
        json={"name": "老项目A", "project_type": "other"},
    )
    assert resp.status_code == 201
    project_id = resp.json()["project"]["project_id"]

    raw = _read_projects_json(data_dir)
    raw["projects"][project_id].pop("workspace_dir", None)
    raw["projects"][project_id].pop("workspace_mode", None)
    (data_dir / "projects.json").write_text(json.dumps(raw, ensure_ascii=False), encoding="utf-8")

    list_resp = client.get("/api/asset-registry/projects", headers=_auth_headers())
    assert list_resp.status_code == 200
    found = [p for p in list_resp.json()["projects"] if p["project_id"] == project_id]
    assert len(found) == 1
    assert found[0]["workspace_dir"] is None

    resolved = storage.resolve_project_workspace_dir(project_id, "老项目A", bucket="01_script")
    expected_name = storage.sanitize_project_dir_name("老项目A", project_id)
    assert resolved == (storage.default_projects_root() / expected_name / "01_script").resolve()


def test_recovery_bound_custom_dir_deleted_or_symlink_fails_closed(
    monkeypatch: pytest.MonkeyPatch, tmp_path: Path
):
    client, _ = _isolated_client(monkeypatch, tmp_path)
    custom_dir = tmp_path / "bound_custom"
    custom_dir.mkdir()
    resp = client.post(
        "/api/asset-registry/projects",
        headers=_auth_headers(),
        json={
            "name": "恢复测试项目",
            "project_type": "film",
            "workspace_mode": "custom",
            "workspace_dir": str(custom_dir),
        },
    )
    assert resp.status_code == 201
    proj = resp.json()["project"]

    # 删除已绑定目录 -> fail-closed 503，绝不回写默认盘
    import shutil
    shutil.rmtree(custom_dir)
    with pytest.raises(CleanroomException) as exc_info:
        storage.resolve_project_workspace_dir(
            proj["project_id"],
            "恢复测试项目",
            bucket="04_clips",
            create=True,
            workspace_dir=proj["workspace_dir"],
            workspace_mode=proj["workspace_mode"],
        )
    assert exc_info.value.status_code == 503
    assert exc_info.value.code == "PROJECT_WORKSPACE_UNAVAILABLE"
    assert not (storage.default_projects_root() / storage.sanitize_project_dir_name("恢复测试项目", proj["project_id"])).exists()

    # 若原路径变为符号链接 -> 同样 fail-closed 503
    target_dir = tmp_path / "symlink_target"
    target_dir.mkdir()
    try:
        os.symlink(target_dir, custom_dir, target_is_directory=True)
    except OSError:
        pytest.skip("当前系统无创建目录符号链接权限")
    with pytest.raises(CleanroomException) as sym_exc:
        storage.resolve_project_workspace_dir(
            proj["project_id"],
            "恢复测试项目",
            bucket="04_clips",
            create=False,
            workspace_dir=proj["workspace_dir"],
            workspace_mode=proj["workspace_mode"],
        )
    assert sym_exc.value.status_code == 503
    assert sym_exc.value.code == "PROJECT_WORKSPACE_UNAVAILABLE"


def test_memory_service_still_validates_model_and_freezes_default_dir():
    svc = ProjectsService(seed_golden_fixture=False, persistent=False)
    res = svc.create_project(ProjectCreateRequest(name="内存测试", project_type=ProjectType.FILM))
    assert res.workspace_mode == "default"
    assert res.workspace_dir is not None and "__" in res.workspace_dir
