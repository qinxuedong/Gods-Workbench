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

"""QIN-760 (#1074) 删除项目两档安全选项与后端强安全围栏契约测试。

真实文件系统 + 真实 FastAPI TestClient 闭环验证：
- AC1：keep_files 默认保文件 / delete_project_media 仅清 5 桶专有媒体并返回汇总；
- 符号链接逃逸拦截（公共库文件字节级完好，零半截删除）；
- 部分清理失败如实报错保留诊断且允许重试；
- 根目录 project.manifest.json 保护与无物理目录旧项目幂等；
- 并发重复删除不误删外部目录、不抛未捕获异常；
- 重建服务实例冷读项目列表与资产表一致。
"""

from __future__ import annotations

import os
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path

import pytest
from fastapi.testclient import TestClient

from gw.api.app import create_app
from gw.asset_registry import repository as asset_repo
from gw.core import storage
from gw.projects_hub.service import ProjectsService

ADMIN_HEADERS = {
    "Authorization": "Bearer test-admin-token",
    "X-User-Role": "admin",
}
EDITOR_HEADERS = {
    "Authorization": "Bearer test-editor-token",
    "X-User-Role": "editor",
}


def _configure_isolated_env(
    monkeypatch: pytest.MonkeyPatch,
    tmp_path: Path,
) -> tuple[Path, Path, Path]:
    """配置完全隔离的测试态数据根、项目媒体根与模拟公共资产库。"""
    data_dir = tmp_path / "gw_data"
    projects_root = tmp_path / "gw_projects"
    public_lib = tmp_path / "public_asset_library"
    data_dir.mkdir(parents=True, exist_ok=True)
    projects_root.mkdir(parents=True, exist_ok=True)
    public_lib.mkdir(parents=True, exist_ok=True)

    monkeypatch.setenv("GW_RUNTIME_MODE", "test")
    monkeypatch.setenv("GW_AUTH_MODE", "local")
    monkeypatch.setenv("GW_DATA_DIR", str(data_dir))
    monkeypatch.setenv("GW_VIDEO_DATA_DIR", str(tmp_path / "video"))
    monkeypatch.setenv("GW_LOCAL_AUTH_DB", str(tmp_path / "auth" / "auth.sqlite3"))
    monkeypatch.setenv("GW_ALLOWED_ROOTS", str(public_lib))
    storage.save("storage_settings", {"schema_version": 1, "revision": 2, "projects_root": str(projects_root)})

    from gw.api import routes_asset_registry, routes_projects
    from gw.projects_hub import service as projects_service_module
    from gw.video_tasks import service as video_service_module

    service = ProjectsService(seed_golden_fixture=False, persistent=True)
    monkeypatch.setattr(projects_service_module, "default_projects_service", service)
    monkeypatch.setattr(routes_projects, "default_projects_service", service)
    monkeypatch.setattr(routes_asset_registry, "default_projects_service", service)
    monkeypatch.setattr(video_service_module, "default_projects_service", service)
    return data_dir, projects_root, public_lib


def _create_and_archive(
    client: TestClient,
    name: str,
    *,
    workspace_mode: str = "default",
    workspace_dir: str | None = None,
) -> dict:
    payload: dict = {"name": name, "project_type": "film", "workspace_mode": workspace_mode}
    if workspace_dir is not None:
        payload["workspace_dir"] = workspace_dir
    created = client.post("/api/asset-registry/projects", headers=ADMIN_HEADERS, json=payload)
    assert created.status_code == 201, created.text
    proj = created.json()["project"]
    archived = client.request(
        "DELETE",
        f"/api/asset-registry/projects/{proj['project_id']}",
        headers=ADMIN_HEADERS,
        json={"expected_version": proj["version"]},
    )
    assert archived.status_code == 200, archived.text
    arch_proj = archived.json()["project"]
    return {
        "project_id": proj["project_id"],
        "version": arch_proj["version"],
        "workspace_mode": proj["workspace_mode"],
        "workspace_dir": proj["workspace_dir"],
    }


def _seed_asset_record(
    *,
    asset_id: str,
    project_ids: list[str],
    canonical_relpath: str,
    source_root_id: str = "",
) -> None:
    def mutate(raw: dict) -> None:
        raw["assets"][asset_id] = {
            "asset_id": asset_id,
            "name": f"{asset_id}.mp4",
            "kind": "video",
            "project_id": project_ids[0] if project_ids else None,
            "project_ids": list(project_ids),
            "canonical_relpath": canonical_relpath,
            "relative_path": canonical_relpath,
            "source_root_id": source_root_id,
            "archived": False,
            "deleted_at": None,
            "version": 1,
        }
        raw["revision"] = int(raw.get("revision", 1)) + 1

    asset_repo.state().mutate(mutate)


def test_default_keep_files_preserves_disk_media_and_cold_reads(
    monkeypatch: pytest.MonkeyPatch, tmp_path: Path
) -> None:
    """默认不传 media_cleanup 时严格走 keep_files，保留磁盘文件与外部引用并可冷读恢复。"""
    _, projects_root, public_lib = _configure_isolated_env(monkeypatch, tmp_path)
    client = TestClient(create_app())

    proj = _create_and_archive(client, "保留测试项目")
    proj_dir = projects_root / proj["workspace_dir"]
    clip_file = proj_dir / "04_clips" / "EP01" / "shot_001.mp4"
    clip_file.parent.mkdir(parents=True, exist_ok=True)
    clip_bytes = b"exclusive-video-content-12345"
    clip_file.write_bytes(clip_bytes)

    pub_file = public_lib / "shared_lut.cube"
    pub_file.write_bytes(b"PUBLIC-LUT-DATA")

    # 不传 media_cleanup，验证严格默认 keep_files
    res = client.post(
        f"/api/asset-registry/projects/{proj['project_id']}/trash",
        headers=ADMIN_HEADERS,
        json={"expected_version": proj["version"]},
    )
    assert res.status_code == 200, res.text
    body = res.json()["project"]
    assert body["deleted_at"] is not None
    summary = body["media_cleanup"]
    assert summary["mode"] == "keep_files"
    assert summary["deleted_files"] == 0
    assert summary["freed_bytes"] == 0
    assert summary["partial_failure"] is False

    # 磁盘文件与公共库文件完好保留
    assert clip_file.read_bytes() == clip_bytes
    assert pub_file.read_bytes() == b"PUBLIC-LUT-DATA"

    # 重建持久服务实例冷读核验
    cold_svc = ProjectsService(seed_golden_fixture=False, persistent=True)
    trashed = cold_svc.list_projects(archived=None, deleted=True, viewer_role="admin")
    assert any(p.project_id == proj["project_id"] and p.deleted_at is not None for p in trashed)


def test_delete_project_media_cleans_only_five_buckets_and_protects_public_and_sibling(
    monkeypatch: pytest.MonkeyPatch, tmp_path: Path
) -> None:
    """delete_project_media 仅清理目标项目 5 桶内文件，严守公共库、兄弟项目与根目录 manifest 边界。"""
    _, projects_root, public_lib = _configure_isolated_env(monkeypatch, tmp_path)
    client = TestClient(create_app())

    proj_a = _create_and_archive(client, "待清理项目A")
    proj_b = _create_and_archive(client, "兄弟项目B")

    dir_a = projects_root / proj_a["workspace_dir"]
    dir_b = projects_root / proj_b["workspace_dir"]

    # 项目 A 5 桶内专有生成媒体
    file_a1 = dir_a / "01_script" / "ep01.md"
    file_a2 = dir_a / "04_clips" / "EP01" / "clip_v001.mp4"
    file_a3 = dir_a / "05_exports" / "master_v001.mov"
    file_a2.parent.mkdir(parents=True, exist_ok=True)
    file_a1.write_bytes(b"script-bytes")
    file_a2.write_bytes(b"0" * 1024)
    file_a3.write_bytes(b"1" * 2048)

    # 项目 A 根目录清单（PM 裁决 #3：绝不误删）
    manifest_a = dir_a / "project.manifest.json"
    manifest_a.write_text('{"schema":"v1"}', encoding="utf-8")

    # 兄弟项目 B 媒体文件（严禁触碰）
    file_b = dir_b / "04_clips" / "sibling_clip.mp4"
    file_b.write_bytes(b"SIBLING-DATA-INTACT")

    # 全局公共资产库文件（严禁触碰）
    pub_file = public_lib / "comfy_output_hero.png"
    pub_file.write_bytes(b"PUBLIC-COMFY-HERO-BYTES")

    # 在资产注册表登记：1 条项目 A 专有媒体 + 1 条公共库外部引用 + 1 条跨项目共享引用
    rel_a2 = f"projects_root/{proj_a['workspace_dir']}/04_clips/EP01/clip_v001.mp4"
    _seed_asset_record(asset_id="ast_excl_a2", project_ids=[proj_a["project_id"]], canonical_relpath=rel_a2)
    _seed_asset_record(
        asset_id="ast_public_ref",
        project_ids=[proj_a["project_id"]],
        canonical_relpath="comfy_output_hero.png",
        source_root_id="root_public_01",
    )
    _seed_asset_record(
        asset_id="ast_shared_ab",
        project_ids=[proj_a["project_id"], proj_b["project_id"]],
        canonical_relpath=f"projects_root/{proj_b['workspace_dir']}/04_clips/sibling_clip.mp4",
    )

    res = client.post(
        f"/api/asset-registry/projects/{proj_a['project_id']}/trash",
        headers=ADMIN_HEADERS,
        json={
            "expected_version": proj_a["version"],
            "media_cleanup": "delete_project_media",
        },
    )
    assert res.status_code == 200, res.text
    summary = res.json()["project"]["media_cleanup"]
    expected_freed = len(b"script-bytes") + 1024 + 2048
    assert summary["mode"] == "delete_project_media"
    assert summary["deleted_files"] == 3
    assert summary["freed_bytes"] == expected_freed
    assert summary["skipped_external_refs"] == 2
    assert summary["partial_failure"] is False
    assert summary["failed_files"] == []

    # 项目 A 5 桶内文件已清理，但根目录 project.manifest.json 完好保留
    assert not file_a1.exists()
    assert not file_a2.exists()
    assert not file_a3.exists()
    assert manifest_a.exists() and manifest_a.read_text(encoding="utf-8") == '{"schema":"v1"}'

    # 公共库与兄弟项目文件字节级完好
    assert pub_file.read_bytes() == b"PUBLIC-COMFY-HERO-BYTES"
    assert file_b.read_bytes() == b"SIBLING-DATA-INTACT"

    # 冷读资产注册表：专有媒体记录已清除，公共引用与跨项目共享记录完好
    cold_assets = asset_repo.state().read()["assets"]
    assert "ast_excl_a2" not in cold_assets
    assert "ast_public_ref" in cold_assets
    assert "ast_shared_ab" in cold_assets


def test_symlink_escape_to_public_library_is_blocked_without_deleting_anything(
    monkeypatch: pytest.MonkeyPatch, tmp_path: Path
) -> None:
    """持久化失败点：桶内含指向公共库文件的符号链接时必须拦截拒绝，公共库文件字节级完好且零删除。"""
    _, projects_root, public_lib = _configure_isolated_env(monkeypatch, tmp_path)
    client = TestClient(create_app())

    proj = _create_and_archive(client, "软链逃逸测试")
    proj_dir = projects_root / proj["workspace_dir"]

    regular_file = proj_dir / "01_script" / "draft.txt"
    regular_file.write_bytes(b"keep-intact-when-blocked")

    pub_secret = public_lib / "vault_master.mov"
    pub_secret.write_bytes(b"PUBLIC-MASTER-DO-NOT-TOUCH")

    escape_link = proj_dir / "04_clips" / "evil_link.mov"
    try:
        os.symlink(pub_secret, escape_link)
    except OSError:
        # Windows 非提权环境使用 NTFS 目录联接（junction / 重解析点）构造真实文件系统逃逸
        import subprocess

        escape_dir_link = proj_dir / "04_clips" / "evil_junction"
        proc = subprocess.run(  # noqa: S603  # 测试以参数列表调用本地隔离进程，不启用 shell
            ["cmd", "/c", "mklink", "/J", str(escape_dir_link), str(public_lib)],  # noqa: S607  # 测试调用系统 PATH 中的受控命令行工具
            capture_output=True,
            check=False,
        )
        if proc.returncode != 0:
            pytest.skip("当前运行环境无创建符号链接或目录联接权限")

    res = client.post(
        f"/api/asset-registry/projects/{proj['project_id']}/trash",
        headers=ADMIN_HEADERS,
        json={
            "expected_version": proj["version"],
            "media_cleanup": "delete_project_media",
        },
    )
    assert res.status_code == 400, res.text
    detail = res.json()["detail"]
    assert detail["code"] == "PROJECT_CLEANUP_SYMLINK_BLOCKED"

    # 公共库文件与桶内常规文件均字节级完好，且项目未被移入回收站
    assert pub_secret.read_bytes() == b"PUBLIC-MASTER-DO-NOT-TOUCH"
    assert regular_file.read_bytes() == b"keep-intact-when-blocked"
    cold_svc = ProjectsService(seed_golden_fixture=False, persistent=True)
    trashed = cold_svc.list_projects(archived=None, deleted=True, viewer_role="admin")
    assert not any(p.project_id == proj["project_id"] for p in trashed)


def test_partial_cleanup_failure_reports_diagnostics_and_allows_retry(
    monkeypatch: pytest.MonkeyPatch, tmp_path: Path
) -> None:
    """部分清理失败时如实返回 500 与诊断摘要、不吞错；解除阻塞后可直接重试成功。"""
    _, projects_root, _ = _configure_isolated_env(monkeypatch, tmp_path)
    client = TestClient(create_app())

    proj = _create_and_archive(client, "部分失败测试")
    proj_dir = projects_root / proj["workspace_dir"]
    ok_file = proj_dir / "04_clips" / "ok_clip.mp4"
    locked_file = proj_dir / "05_exports" / "locked_master.mov"
    ok_file.write_bytes(b"ok-1234")
    locked_file.write_bytes(b"locked-5678")

    real_unlink = os.unlink

    def _flaky_unlink(path: os.PathLike | str) -> None:
        if Path(path).name == "locked_master.mov":
            raise PermissionError(13, "文件被占用", str(path))
        real_unlink(path)

    monkeypatch.setattr(os, "unlink", _flaky_unlink)
    fail_res = client.post(
        f"/api/asset-registry/projects/{proj['project_id']}/trash",
        headers=ADMIN_HEADERS,
        json={
            "expected_version": proj["version"],
            "media_cleanup": "delete_project_media",
        },
    )
    assert fail_res.status_code == 500, fail_res.text
    detail = fail_res.json()["detail"]
    assert detail["code"] == "PROJECT_MEDIA_CLEANUP_PARTIAL_FAILURE"
    assert "locked_master.mov" in detail["message"]
    assert "已清理 1 个文件" in detail["message"]
    assert not ok_file.exists()
    assert locked_file.exists()

    # 解除文件占用后，用同一版本直接重试可成功移入回收站
    monkeypatch.setattr(os, "unlink", real_unlink)
    retry_res = client.post(
        f"/api/asset-registry/projects/{proj['project_id']}/trash",
        headers=ADMIN_HEADERS,
        json={
            "expected_version": proj["version"],
            "media_cleanup": "delete_project_media",
        },
    )
    assert retry_res.status_code == 200, retry_res.text
    assert not locked_file.exists()
    assert retry_res.json()["project"]["media_cleanup"]["deleted_files"] == 1


def test_legacy_project_without_physical_dir_is_idempotent(
    monkeypatch: pytest.MonkeyPatch, tmp_path: Path
) -> None:
    """PM 裁决 #2：无物理目录的旧项目在 delete_project_media 下幂等返回 0 清理并正常移入回收站。"""
    _, projects_root, _ = _configure_isolated_env(monkeypatch, tmp_path)
    client = TestClient(create_app())

    proj = _create_and_archive(client, "无物理目录旧项目")
    # 模拟旧项目物理目录尚未创建（兼容 QIN-761 创建时写入的 project.manifest.json）
    proj_dir = projects_root / proj["workspace_dir"]
    if proj_dir.exists():
        import shutil

        shutil.rmtree(proj_dir)

    res = client.post(
        f"/api/asset-registry/projects/{proj['project_id']}/trash",
        headers=ADMIN_HEADERS,
        json={
            "expected_version": proj["version"],
            "media_cleanup": "delete_project_media",
        },
    )
    assert res.status_code == 200, res.text
    summary = res.json()["project"]["media_cleanup"]
    assert summary["mode"] == "delete_project_media"
    assert summary["deleted_files"] == 0
    assert summary["freed_bytes"] == 0
    assert summary["partial_failure"] is False


def test_concurrent_duplicate_delete_and_auth_validation(
    monkeypatch: pytest.MonkeyPatch, tmp_path: Path
) -> None:
    """并发重复删除同一项目不会误删外部目录或抛未捕获异常；非法参数返回 422、无权角色返回 403。"""
    _, projects_root, public_lib = _configure_isolated_env(monkeypatch, tmp_path)
    client = TestClient(create_app())

    proj = _create_and_archive(client, "并发删除测试")
    proj_dir = projects_root / proj["workspace_dir"]
    (proj_dir / "04_clips" / "c1.mp4").write_bytes(b"clip-bytes")
    pub_file = public_lib / "safe.png"
    pub_file.write_bytes(b"SAFE")

    # 非法枚举值 -> 400/422
    bad_enum = client.post(
        f"/api/asset-registry/projects/{proj['project_id']}/trash",
        headers=ADMIN_HEADERS,
        json={"expected_version": proj["version"], "media_cleanup": "nuke_everything"},
    )
    assert bad_enum.status_code in (400, 422)

    # 非治理角色 -> 403
    forbidden = client.post(
        f"/api/asset-registry/projects/{proj['project_id']}/trash",
        headers=EDITOR_HEADERS,
        json={"expected_version": proj["version"], "media_cleanup": "delete_project_media"},
    )
    assert forbidden.status_code == 403

    # 并发重复提交：恰好一个成功，另一个命中 409
    from gw.projects_hub import service as projects_service_module

    def _call_delete() -> int:
        try:
            projects_service_module.default_projects_service.move_to_trash(
                proj["project_id"],
                proj["version"],
                media_cleanup="delete_project_media",
            )
            return 200
        except Exception as exc:
            return getattr(exc, "status_code", 500)

    with ThreadPoolExecutor(max_workers=2) as pool:
        codes = sorted(pool.map(lambda _: _call_delete(), range(2)))
    assert codes == [200, 409]
    assert pub_file.read_bytes() == b"SAFE"


def test_custom_workspace_rename_then_delete_project_media_cleans_records_and_bridge(
    monkeypatch: pytest.MonkeyPatch, tmp_path: Path
) -> None:
    """P1-1 回归：custom 工作区项目改名后执行 delete_project_media，彻底清除磁盘、资产记录与素材库桥接项。"""
    from gw.asset_library.service import default_asset_library_service

    _, _, public_lib = _configure_isolated_env(monkeypatch, tmp_path)
    client = TestClient(create_app())

    custom_dir = tmp_path / "custom_project_vault"
    custom_dir.mkdir(parents=True, exist_ok=True)

    # 1. 创建 custom 工作区项目（初始名称：旧名自定义）
    created = client.post(
        "/api/asset-registry/projects",
        headers=ADMIN_HEADERS,
        json={
            "name": "旧名自定义",
            "project_type": "film",
            "workspace_mode": "custom",
            "workspace_dir": str(custom_dir),
        },
    )
    assert created.status_code == 201, created.text
    proj = created.json()["project"]
    project_id = proj["project_id"]
    old_anchor = storage.sanitize_project_dir_name("旧名自定义", project_id)

    # 2. 在 5 桶写入专有媒体并登记改名前锚点的资产记录与素材库同 ID 桥接项
    clip_file = custom_dir / "04_clips" / "clip_v001.mp4"
    clip_file.parent.mkdir(parents=True, exist_ok=True)
    clip_file.write_bytes(b"custom-exclusive-clip-bytes")

    manifest = custom_dir / "project.manifest.json"
    if not manifest.exists():
        manifest.write_text('{"schema":"v1"}', encoding="utf-8")
    manifest_before = manifest.read_text(encoding="utf-8")

    pub_file = public_lib / "vault_lut.cube"
    pub_file.write_bytes(b"PUBLIC-LUT-SAFE")

    _seed_asset_record(
        asset_id="ast_custom_renamed_01",
        project_ids=[project_id],
        canonical_relpath=f"projects_root/{old_anchor}/04_clips/clip_v001.mp4",
    )

    # 在素材库写入同 ID 桥接项
    from gw.asset_library.models import AssetLibraryCreateRequest, CategoryCreateRequest

    snap = default_asset_library_service.get_snapshot()
    if snap.libraries:
        first_lib = snap.libraries[0]
    else:
        first_lib, _ = default_asset_library_service.create_library(
            AssetLibraryCreateRequest(name="测试项目库", expected_version=snap.version)
        )
    if first_lib.categories:
        first_cat = first_lib.categories[0]
    else:
        first_cat, _ = default_asset_library_service.create_category(
            CategoryCreateRequest(
                library_id=first_lib.library_id,
                name="视频片段",
                type="video",
                expected_version=first_lib.version,
            )
        )
    inserted = default_asset_library_service.insert_item_snapshot(
        {
            "asset_id": "ast_custom_renamed_01",
            "library_id": first_lib.library_id,
            "category_id": first_cat.category_id,
            "name": "clip_v001.mp4",
            "kind": "video",
        }
    )
    assert inserted is True

    # 3. 改名（旧名自定义 -> 新名自定义）
    renamed = client.patch(
        f"/api/asset-registry/projects/{project_id}",
        headers=ADMIN_HEADERS,
        json={"name": "新名自定义", "expected_version": proj["version"]},
    )
    assert renamed.status_code == 200, renamed.text
    renamed_ver = renamed.json()["project"]["version"]

    # 4. 归档后执行 delete_project_media
    archived = client.request(
        "DELETE",
        f"/api/asset-registry/projects/{project_id}",
        headers=ADMIN_HEADERS,
        json={"expected_version": renamed_ver},
    )
    assert archived.status_code == 200, archived.text
    arch_ver = archived.json()["project"]["version"]

    trashed = client.post(
        f"/api/asset-registry/projects/{project_id}/trash",
        headers=ADMIN_HEADERS,
        json={"expected_version": arch_ver, "media_cleanup": "delete_project_media"},
    )
    assert trashed.status_code == 200, trashed.text
    summary = trashed.json()["project"]["media_cleanup"]
    assert summary["mode"] == "delete_project_media"
    assert summary["deleted_files"] == 1
    assert summary["freed_bytes"] == len(b"custom-exclusive-clip-bytes")
    assert summary["skipped_external_refs"] == 0
    assert summary["partial_failure"] is False

    # 磁盘专有媒体已删，根目录 manifest 与公共库完好
    assert not clip_file.exists()
    assert manifest.exists()
    assert manifest.read_text(encoding="utf-8") == manifest_before.replace('"旧名自定义"', '"新名自定义"') or "新名自定义" in manifest.read_text(encoding="utf-8")
    assert pub_file.read_bytes() == b"PUBLIC-LUT-SAFE"

    # 冷读资产注册表与素材库：无幽灵记录残留，桥接项已同步移除
    cold_assets = asset_repo.state().read()["assets"]
    assert "ast_custom_renamed_01" not in cold_assets
    assert default_asset_library_service.remove_item_snapshot("ast_custom_renamed_01") is None


def test_custom_workspace_rename_partial_failure_and_external_shared_refs(
    monkeypatch: pytest.MonkeyPatch, tmp_path: Path
) -> None:
    """P1-1 扩展：custom 项目改名后存在部分删除失败、公共库引用、跨项目共享引用时的记录保留与重试。"""
    _, _, public_lib = _configure_isolated_env(monkeypatch, tmp_path)
    client = TestClient(create_app())

    custom_dir = tmp_path / "custom_partial_vault"
    custom_dir.mkdir(parents=True, exist_ok=True)
    sibling = _create_and_archive(client, "兄弟项目S")

    created = client.post(
        "/api/asset-registry/projects",
        headers=ADMIN_HEADERS,
        json={
            "name": "改名前工程",
            "project_type": "film",
            "workspace_mode": "custom",
            "workspace_dir": str(custom_dir),
        },
    )
    assert created.status_code == 201, created.text
    proj = created.json()["project"]
    project_id = proj["project_id"]
    old_anchor = storage.sanitize_project_dir_name("改名前工程", project_id)

    ok_clip = custom_dir / "04_clips" / "ok_clip.mp4"
    locked_export = custom_dir / "05_exports" / "locked_master.mov"
    ok_clip.write_bytes(b"ok-bytes-111")
    locked_export.write_bytes(b"locked-bytes-222")

    pub_file = public_lib / "shared_bg.png"
    pub_file.write_bytes(b"PUBLIC-BG")

    _seed_asset_record(
        asset_id="ast_custom_ok",
        project_ids=[project_id],
        canonical_relpath=f"projects_root/{old_anchor}/04_clips/ok_clip.mp4",
    )
    _seed_asset_record(
        asset_id="ast_custom_locked",
        project_ids=[project_id],
        canonical_relpath=f"projects_root/{old_anchor}/05_exports/locked_master.mov",
    )
    _seed_asset_record(
        asset_id="ast_custom_public",
        project_ids=[project_id],
        canonical_relpath="shared_bg.png",
        source_root_id="root_public_01",
    )
    _seed_asset_record(
        asset_id="ast_custom_shared",
        project_ids=[project_id, sibling["project_id"]],
        canonical_relpath=f"projects_root/{sibling['workspace_dir']}/04_clips/sib.mp4",
    )

    # 改名后归档
    renamed = client.patch(
        f"/api/asset-registry/projects/{project_id}",
        headers=ADMIN_HEADERS,
        json={"name": "改名后工程", "expected_version": proj["version"]},
    )
    assert renamed.status_code == 200, renamed.text
    archived = client.request(
        "DELETE",
        f"/api/asset-registry/projects/{project_id}",
        headers=ADMIN_HEADERS,
        json={"expected_version": renamed.json()["project"]["version"]},
    )
    assert archived.status_code == 200, archived.text
    arch_ver = archived.json()["project"]["version"]

    # 模拟 locked_master.mov 删除失败
    real_unlink = os.unlink

    def _flaky_unlink(path: os.PathLike | str) -> None:
        if Path(path).name == "locked_master.mov":
            raise PermissionError(13, "文件被占用", str(path))
        real_unlink(path)

    monkeypatch.setattr(os, "unlink", _flaky_unlink)
    fail_res = client.post(
        f"/api/asset-registry/projects/{project_id}/trash",
        headers=ADMIN_HEADERS,
        json={"expected_version": arch_ver, "media_cleanup": "delete_project_media"},
    )
    assert fail_res.status_code == 500, fail_res.text
    detail = fail_res.json()["detail"]
    assert detail["code"] == "PROJECT_MEDIA_CLEANUP_PARTIAL_FAILURE"
    assert "locked_master.mov" in detail["message"]
    assert "保护 2 项外部引用" in detail["message"]

    # 已删文件对应记录已清除，失败文件记录、公共引用、共享引用均保留
    mid_assets = asset_repo.state().read()["assets"]
    assert "ast_custom_ok" not in mid_assets
    assert "ast_custom_locked" in mid_assets
    assert "ast_custom_public" in mid_assets
    assert "ast_custom_shared" in mid_assets
    assert pub_file.read_bytes() == b"PUBLIC-BG"

    # 解除占用后直接重试：剩余专有记录清除，公共与共享引用仍完好
    monkeypatch.setattr(os, "unlink", real_unlink)
    retry_res = client.post(
        f"/api/asset-registry/projects/{project_id}/trash",
        headers=ADMIN_HEADERS,
        json={"expected_version": arch_ver, "media_cleanup": "delete_project_media"},
    )
    assert retry_res.status_code == 200, retry_res.text
    summary = retry_res.json()["project"]["media_cleanup"]
    assert summary["deleted_files"] == 1
    assert summary["skipped_external_refs"] == 2
    assert summary["partial_failure"] is False

    final_assets = asset_repo.state().read()["assets"]
    assert "ast_custom_locked" not in final_assets
    assert "ast_custom_public" in final_assets
    assert "ast_custom_shared" in final_assets
    assert pub_file.read_bytes() == b"PUBLIC-BG"
