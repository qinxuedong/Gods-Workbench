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

    def _boom(_workspace_dir: Path, *, created_dirs: list[Path] | None = None) -> Path:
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


def test_guardrail_rejects_custom_equal_projects_root_and_project_workspace_conflicts(
    monkeypatch: pytest.MonkeyPatch, tmp_path: Path
):
    client, data_dir = _isolated_client(monkeypatch, tmp_path)
    projects_root = tmp_path / "studio_root" / "projects"
    projects_root.mkdir(parents=True)
    storage.save("storage_settings", {"schema_version": 1, "revision": 2, "projects_root": str(projects_root)})

    # 1) 自定义目录等于 ProjectsRoot 本身或包含 ProjectsRoot -> 400 PROJECT_WORKSPACE_CONFLICT
    for bad_root_target in (projects_root, projects_root.parent):
        r = client.post(
            "/api/asset-registry/projects",
            headers=_auth_headers(),
            json={
                "name": "根冲突项目",
                "project_type": "film",
                "workspace_mode": "custom",
                "workspace_dir": str(bad_root_target),
            },
        )
        assert r.status_code == 400, (bad_root_target, r.status_code, r.text)
        assert r.json()["detail"]["code"] == "PROJECT_WORKSPACE_CONFLICT"

    # 2) 创建活跃 custom 项目 A、活跃 default 项目 D、归档项目 B、回收站项目 C
    dir_a = tmp_path / "custom_pool" / "proj_a"
    dir_b = tmp_path / "custom_pool" / "proj_b"
    dir_c = tmp_path / "custom_pool" / "proj_c"
    dir_a.mkdir(parents=True)
    dir_b.mkdir(parents=True)
    dir_c.mkdir(parents=True)

    r_a = client.post(
        "/api/asset-registry/projects",
        headers=_auth_headers(),
        json={"name": "活跃自定义A", "project_type": "film", "workspace_mode": "custom", "workspace_dir": str(dir_a)},
    )
    assert r_a.status_code == 201, r_a.text

    r_d = client.post(
        "/api/asset-registry/projects",
        headers=_auth_headers(),
        json={"name": "活跃默认D", "project_type": "film"},
    )
    assert r_d.status_code == 201, r_d.text
    dir_d = projects_root / r_d.json()["project"]["workspace_dir"]

    r_b = client.post(
        "/api/asset-registry/projects",
        headers=_auth_headers(),
        json={"name": "归档项目B", "project_type": "series", "workspace_mode": "custom", "workspace_dir": str(dir_b)},
    )
    assert r_b.status_code == 201, r_b.text
    b_id = r_b.json()["project"]["project_id"]
    arch_b = client.request(
        "DELETE",
        f"/api/asset-registry/projects/{b_id}",
        headers=_auth_headers(),
        json={"expected_version": 1},
    )
    assert arch_b.status_code == 200, arch_b.text

    r_c = client.post(
        "/api/asset-registry/projects",
        headers=_auth_headers(),
        json={"name": "回收站项目C", "project_type": "other", "workspace_mode": "custom", "workspace_dir": str(dir_c)},
    )
    assert r_c.status_code == 201, r_c.text
    c_id = r_c.json()["project"]["project_id"]
    arch_c = client.request(
        "DELETE",
        f"/api/asset-registry/projects/{c_id}",
        headers=_auth_headers(),
        json={"expected_version": 1},
    )
    assert arch_c.status_code == 200, arch_c.text
    trash_c = client.post(
        f"/api/asset-registry/projects/{c_id}/trash",
        headers=_auth_headers(),
        json={"expected_version": arch_c.json()["project"]["version"]},
    )
    assert trash_c.status_code == 200, trash_c.text

    before_json = _read_projects_json(data_dir)
    # 冲突矩阵：与活跃/归档/回收站/默认项目相等、子目录、父目录均必须 400 PROJECT_WORKSPACE_CONFLICT 且零磁盘副作用
    nonexistent_child_a = dir_a / "nested_child_should_not_create"
    nonexistent_child_c = dir_c / "nested_trash_child"
    conflict_targets = [
        dir_a,
        nonexistent_child_a,
        dir_a.parent,
        dir_b,
        dir_c,
        nonexistent_child_c,
        dir_d,
        dir_d / "nested_default_child",
    ]
    for target in conflict_targets:
        resp = client.post(
            "/api/asset-registry/projects",
            headers=_auth_headers(),
            json={
                "name": "冲突候选",
                "project_type": "film",
                "workspace_mode": "custom",
                "workspace_dir": str(target),
            },
        )
        assert resp.status_code == 400, (target, resp.status_code, resp.text)
        assert resp.json()["detail"]["code"] == "PROJECT_WORKSPACE_CONFLICT"

    assert not nonexistent_child_a.exists()
    assert not nonexistent_child_c.exists()
    assert _read_projects_json(data_dir) == before_json


def test_default_mode_frozen_dir_fails_closed_after_projects_root_switch(
    monkeypatch: pytest.MonkeyPatch, tmp_path: Path
):
    client, _ = _isolated_client(monkeypatch, tmp_path)
    root_a = tmp_path / "root_a"
    root_b = tmp_path / "root_b"
    root_a.mkdir()
    root_b.mkdir()
    storage.save("storage_settings", {"schema_version": 1, "revision": 2, "projects_root": str(root_a)})

    resp = client.post(
        "/api/asset-registry/projects",
        headers=_auth_headers(),
        json={"name": "切换根回归项目", "project_type": "film"},
    )
    assert resp.status_code == 201, resp.text
    proj = resp.json()["project"]
    frozen_dir = proj["workspace_dir"]
    assert (root_a / frozen_dir / "01_script").is_dir()

    # 切换全局 ProjectsRoot 到新空根 root_b
    storage.save("storage_settings", {"schema_version": 1, "revision": 3, "projects_root": str(root_b)})

    # 无论是 create=False 还是 create=True，都必须 fail-closed 503，绝不在 root_b 下静默重建假空目录
    for create_flag in (False, True):
        with pytest.raises(CleanroomException) as exc_info:
            storage.resolve_project_workspace_dir(
                proj["project_id"],
                "切换根回归项目",
                bucket="04_clips",
                create=create_flag,
                workspace_dir=frozen_dir,
                workspace_mode="default",
            )
        assert exc_info.value.status_code == 503
        assert exc_info.value.code == "PROJECT_WORKSPACE_UNAVAILABLE"

    assert not (root_b / frozen_dir).exists()


def test_commit_state_and_before_publish_failure_rollback_preserves_preexisting_empty_buckets(
    monkeypatch: pytest.MonkeyPatch, tmp_path: Path
):
    client, data_dir = _isolated_client(monkeypatch, tmp_path)
    from gw.api import routes_projects

    # 场景 1：已有目录且用户预先建好一个空 01_script；_commit_state 失败时必须返回业务 503，
    # 精确回收本次新建的 02..05 桶，绝不误删用户原有的空 01_script 与根目录。
    preexisting_custom = tmp_path / "user_existing_custom"
    preexisting_script = preexisting_custom / "01_script"
    preexisting_script.mkdir(parents=True)

    service = routes_projects.default_projects_service

    def _fail_commit(_root: Path | None, _next_state: dict) -> None:
        raise OSError("simulated atomic commit failure")

    monkeypatch.setattr(service, "_commit_state", _fail_commit)
    resp1 = client.post(
        "/api/asset-registry/projects",
        headers=_auth_headers(),
        json={
            "name": "提交失败回滚测试",
            "project_type": "film",
            "workspace_mode": "custom",
            "workspace_dir": str(preexisting_custom),
        },
    )
    assert resp1.status_code == 503, resp1.text
    assert resp1.json()["detail"]["code"] == "PROJECT_WORKSPACE_INIT_FAILED"
    assert preexisting_custom.is_dir()
    assert preexisting_script.is_dir()
    for new_bucket in ("02_references", "03_animatic", "04_clips", "05_exports"):
        assert not (preexisting_custom / new_bucket).exists()
    if (data_dir / "projects.json").exists():
        assert _read_projects_json(data_dir)["projects"] == {}

    # 场景 2：before_publish（视频归属登记）抛异常时，default 模式新建目录与 5 桶必须整体回滚且返回 503。
    projects_root = tmp_path / "bp_root"
    projects_root.mkdir()
    storage.save("storage_settings", {"schema_version": 1, "revision": 2, "projects_root": str(projects_root)})

    from gw.video_tasks.service import get_video_service

    def _fail_register(_project_id: str, _context: object) -> None:
        raise RuntimeError("simulated owner register error")

    monkeypatch.setattr(get_video_service(), "register_project_owner", _fail_register)
    resp2 = client.post(
        "/api/asset-registry/projects",
        headers=_auth_headers(),
        json={"name": "发布前回调失败", "project_type": "film"},
    )
    assert resp2.status_code == 503, resp2.text
    assert resp2.json()["detail"]["code"] == "PROJECT_WORKSPACE_INIT_FAILED"
    assert list(projects_root.iterdir()) == []
    if (data_dir / "projects.json").exists():
        assert _read_projects_json(data_dir)["projects"] == {}


def test_custom_workspace_media_bucketing_episode_upload_export_readback_and_fail_closed(
    monkeypatch: pytest.MonkeyPatch, tmp_path: Path
):
    """M2 整合契约：custom 绑定项目经真实上传/媒体分桶/读回全链路支持 episode_code 且失联 fail-closed。"""
    client, _data_dir = _isolated_client(monkeypatch, tmp_path)
    from gw.asset_registry import repository as asset_repo
    from gw.media import repository as media_repo

    projects_root = tmp_path / "default_projects_root"
    projects_root.mkdir()
    storage.save("storage_settings", {"schema_version": 1, "revision": 2, "projects_root": str(projects_root)})

    custom_dir = tmp_path / "external_ssd_custom_project"
    custom_dir.mkdir()

    create_resp = client.post(
        "/api/asset-registry/projects",
        headers=_auth_headers(),
        json={
            "name": "外接盘分集剧",
            "project_type": "film",
            "workspace_mode": "custom",
            "workspace_dir": str(custom_dir),
        },
    )
    assert create_resp.status_code == 201, create_resp.text
    created = create_resp.json()["project"]
    pid = created["project_id"]
    expected_custom = custom_dir.resolve()
    assert created["workspace_mode"] == "custom"
    assert created["workspace_dir"] == str(expected_custom)

    # 1. 真实 multipart 上传（routes_asset_registry.py 不传 workspace_dir，仅传 project_id + bucket + episode_code）
    upload_resp = client.post(
        "/api/asset-registry/assets/import",
        headers=_auth_headers(),
        data={
            "name": "分镜图EP01",
            "kind": "image",
            "project_id": pid,
            "bucket": "03_animatic",
            "episode_code": "EP01",
        },
        files={"file": ("shot01.png", b"\x89PNG\r\n\x1a\nfake-png-bytes", "image/png")},
    )
    assert upload_resp.status_code == 200, upload_resp.text
    payload_json = upload_resp.json()
    asset = payload_json.get("asset") or (payload_json.get("items") or [{}])[0]
    display_path = asset["display_path"]
    assert display_path.startswith("projects_root/")
    assert "/03_animatic/EP01/" in display_path
    assert str(expected_custom) not in display_path

    # 物理文件必须落在 custom_dir/03_animatic/EP01，而不是 default_projects_root
    ep01_files = list((expected_custom / "03_animatic" / "EP01").glob("ref_*.png"))
    assert len(ep01_files) == 1
    assert list(projects_root.iterdir()) == []

    # 读回解析（含 expected_project_id 与不带 expected_project_id 两种入口）均精确命中 custom 物理文件
    resolved_with_pid = storage.resolve_project_media_path(
        display_path, must_exist=True, expected_project_id=pid
    )
    resolved_via_output = storage.resolve_output_path(display_path, must_exist=True)
    resolved_via_repo = asset_repo._resolve_display(display_path, expected_project_id=pid)
    assert resolved_with_pid == ep01_files[0].resolve()
    assert resolved_via_output == ep01_files[0].resolve()
    assert resolved_via_repo == ep01_files[0].resolve()

    # 2. 真实媒体落盘解析器（gw/media/repository.py:resolve_project_media_target，带 episode_code）
    export_rel, export_abs, export_bucket = media_repo.resolve_project_media_target(
        pid,
        "05_exports",
        prefix="master",
        ext=".mp4",
        episode_code="EP02",
        create=True,
    )
    assert export_bucket == "05_exports"
    assert "/05_exports/EP02/" in export_rel
    assert export_abs.parent == (expected_custom / "05_exports" / "EP02").resolve()
    storage.write_file_atomic(export_abs, b"fake-mp4-master")
    assert (
        storage.resolve_project_media_path(export_rel, must_exist=True, expected_project_id=pid)
        == export_abs.resolve()
    )

    # 3. 改名后 PATCH 响应体回填冻结 workspace 字段，且后续调用仍锚定原 custom 目录
    patch_resp = client.patch(
        f"/api/asset-registry/projects/{pid}",
        headers=_auth_headers(),
        json={"name": "改名后外接盘分集剧", "expected_version": 1},
    )
    assert patch_resp.status_code == 200, patch_resp.text
    patched = patch_resp.json()["project"]
    assert patched["workspace_mode"] == "custom"
    assert patched["workspace_dir"] == str(expected_custom)

    # 4. 模拟外接盘拔出/目录失联：写入与读回均 fail-closed 返回 503 PROJECT_WORKSPACE_UNAVAILABLE
    moved_dir = tmp_path / "external_ssd_unmounted"
    custom_dir.rename(moved_dir)
    try:
        with pytest.raises(CleanroomException) as exc_write:
            storage.resolve_project_workspace_dir(
                pid,
                "改名后外接盘分集剧",
                bucket="05_exports",
                episode_code="EP02",
                create=True,
            )
        assert exc_write.value.status_code == 503
        assert exc_write.value.code == "PROJECT_WORKSPACE_UNAVAILABLE"

        with pytest.raises(CleanroomException) as exc_read:
            storage.resolve_project_media_path(export_rel, must_exist=True, expected_project_id=pid)
        assert exc_read.value.status_code == 503
        assert exc_read.value.code == "PROJECT_WORKSPACE_UNAVAILABLE"
    finally:
        moved_dir.rename(custom_dir)


def test_default_frozen_workspace_rename_media_bucketing_and_no_circular_import(
    monkeypatch: pytest.MonkeyPatch, tmp_path: Path
):
    """M2 整合契约：default 冻结项目改名后仍写入原冻结目录（含 EPxx）且 storage.py 对 projects_hub 零循环依赖。"""
    client, _data_dir = _isolated_client(monkeypatch, tmp_path)
    from gw.media import repository as media_repo

    projects_root = tmp_path / "frozen_default_root"
    projects_root.mkdir()
    storage.save("storage_settings", {"schema_version": 1, "revision": 2, "projects_root": str(projects_root)})

    create_resp = client.post(
        "/api/asset-registry/projects",
        headers=_auth_headers(),
        json={"name": "原名默认项目", "project_type": "film"},
    )
    assert create_resp.status_code == 201, create_resp.text
    created = create_resp.json()["project"]
    pid = created["project_id"]
    frozen_dir = created["workspace_dir"]
    assert created["workspace_mode"] == "default"
    assert frozen_dir.startswith("原名默认项目__")

    patch_resp = client.patch(
        f"/api/asset-registry/projects/{pid}",
        headers=_auth_headers(),
        json={"name": "改名后默认项目", "expected_version": 1},
    )
    assert patch_resp.status_code == 200, patch_resp.text
    assert patch_resp.json()["project"]["workspace_dir"] == frozen_dir

    # 下游媒体分桶调用（不传 workspace_dir）必须命中冻结的 原名默认项目__<short_id>/05_exports/EP01
    rel_path, abs_path, bucket = media_repo.resolve_project_media_target(
        pid,
        "05_exports",
        prefix="master",
        ext=".mp4",
        episode_code="EP01",
        create=True,
    )
    assert bucket == "05_exports"
    assert rel_path.startswith(f"projects_root/{frozen_dir}/05_exports/EP01/")
    assert abs_path.parent == (projects_root / frozen_dir / "05_exports" / "EP01").resolve()
    storage.write_file_atomic(abs_path, b"default-frozen-mp4")
    assert (
        storage.resolve_project_media_path(rel_path, must_exist=True, expected_project_id=pid)
        == abs_path.resolve()
    )

    # 断言 gw/core/storage.py AST 零导入 gw.projects_hub（无循环依赖）
    import ast

    storage_tree = ast.parse(Path(storage.__file__).read_text(encoding="utf-8"))
    imported_modules: set[str] = set()
    for node in ast.walk(storage_tree):
        if isinstance(node, ast.Import):
            imported_modules.update(alias.name for alias in node.names)
        elif isinstance(node, ast.ImportFrom) and node.module:
            imported_modules.add(node.module)
    assert not any("projects_hub" in mod for mod in imported_modules)
