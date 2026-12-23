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

"""QIN-754 (#1064): 项目生成与导出媒体按 ProjectsRoot 物理分桶落盘并兼容旧 media_output 读取。"""

from __future__ import annotations

from concurrent.futures import ThreadPoolExecutor
import hashlib
import os
from pathlib import Path
from types import SimpleNamespace

from fastapi.testclient import TestClient
import pytest

from gw.api import routes_export
from gw.api.app import create_app
from gw.asset_registry import repository as asset_repo
from gw.core import storage
from gw.core.errors import CleanroomException
from gw.episode_pipeline import repository as episode_repo
from gw.media import repository as media_repo
from gw.projects_hub.service import default_projects_service

ADMIN_HEADERS = {"Authorization": "Bearer qin754-admin", "X-User-Role": "admin"}
OWNER_A_HEADERS = {"Authorization": "Bearer qin754-owner-a", "X-User-Role": "editor"}
OWNER_B_HEADERS = {"Authorization": "Bearer qin754-owner-b", "X-User-Role": "editor"}


def _setup_env(monkeypatch: pytest.MonkeyPatch, tmp_path: Path) -> tuple[Path, Path, Path]:
    data_root = tmp_path / "data_root"
    projects_root = tmp_path / "projects_root"
    shared_pool = tmp_path / "shared_pool"
    data_root.mkdir(parents=True, exist_ok=True)
    projects_root.mkdir(parents=True, exist_ok=True)
    shared_pool.mkdir(parents=True, exist_ok=True)
    monkeypatch.setenv(storage.DATA_DIR_ENV, str(data_root))
    monkeypatch.setenv("GW_ALLOWED_ROOTS", str(shared_pool))
    monkeypatch.setenv("GW_RUNTIME_MODE", "test")
    storage.save("storage_settings", {"revision": 1, "projects_root": str(projects_root)})
    return data_root, projects_root, shared_pool


def _create_project(client: TestClient, name: str, headers: dict[str, str]) -> dict:
    resp = client.post(
        "/api/asset-registry/projects",
        json={"name": name, "project_type": "film"},
        headers=headers,
    )
    assert resp.status_code in (200, 201), resp.text
    payload = resp.json()
    project = dict(payload.get("project") or payload)
    project.setdefault("name", name)
    return project


def _stub_render_master(
    manifest: dict,
    asset_paths: dict[str, Path],
    output_path: Path,
    *,
    prefer_hardware: bool = True,
) -> dict:
    content = b"FAKE-MP4-" + output_path.name.encode("ascii")
    output_path.write_bytes(content)
    return {
        "sha256": hashlib.sha256(content).hexdigest(),
        "bytes": len(content),
        "duration_seconds": 2.5,
        "width": 1920,
        "height": 1080,
        "frame_count": 60,
        "video_codec": "h264",
        "audio_codec": "aac",
        "encoder": "libx264",
        "hardware_accelerated": False,
    }


def _create_pipeline_with_manifest(
    project_id: str,
    asset_id: str,
    *,
    episode_code: str | None = None,
) -> str:
    created = episode_repo.create_pipeline(
        {"project_id": project_id, "episode_title": "EP01 Pilot"}
    )
    pipeline_id = (created.get("pipeline") or created)["pipeline_id"]
    manifest = {
        "version": 1,
        "project_id": project_id,
        "tracks": [
            {
                "track_id": "v1",
                "kind": "video",
                "clips": [
                    {
                        "shot_id": "SC01_SH001",
                        "asset_id": asset_id,
                        "media_type": "video",
                        "at": 0.0,
                        "duration": 1.0,
                        "overrides": {},
                    }
                ],
            }
        ],
    }
    if episode_code:
        manifest["episode_code"] = episode_code
    episode_repo.create_timeline_manifest(pipeline_id, manifest)
    return pipeline_id


def test_ac1_master_export_and_project_media_buckets_with_episode_ascii_and_domain(
    monkeypatch: pytest.MonkeyPatch,
    tmp_path: Path,
) -> None:
    """AC1 + PM 护栏：母带导出/样片/I2V/上传按项目与分集物理分桶、纯 ASCII 文件名、标记 project_owned。"""
    data_root, projects_root, shared_pool = _setup_env(monkeypatch, tmp_path)
    monkeypatch.setattr(routes_export.ffmpeg_master, "render_master_mp4", _stub_render_master)

    client = TestClient(create_app())
    proj_a = _create_project(client, "星际迷航 第一季", OWNER_A_HEADERS)
    proj_b = _create_project(client, "荒野回声", OWNER_B_HEADERS)
    pid_a = proj_a["project_id"]
    pid_b = proj_b["project_id"]

    # 1. 项目专属 multipart 上传（中文文件名 -> 纯 ASCII 落盘至 02_references/）
    ref_bytes = b"\x89PNG\r\n\x1a\nQIN754-REF-A"
    up_resp = client.post(
        "/api/asset-registry/assets/import",
        data={"project_id": pid_a, "name": "主角概念图.png"},
        files={"file": ("主角概念图.png", ref_bytes, "image/png")},
        headers=OWNER_A_HEADERS,
    )
    assert up_resp.status_code == 200, up_resp.text
    up_asset = up_resp.json()["asset"]
    assert up_asset["project_id"] == pid_a
    assert up_asset["storage_domain"] == "project_owned"
    assert up_asset["display_path"].startswith("projects_root/")
    assert "/02_references/" in up_asset["display_path"]
    ref_filename = up_asset["display_path"].rsplit("/", 1)[-1]
    assert ref_filename.isascii()
    resolved_ref = storage.resolve_project_media_path(up_asset["display_path"])
    assert resolved_ref.is_file()
    assert resolved_ref.read_bytes() == ref_bytes
    assert resolved_ref.is_relative_to(projects_root)
    assert not (data_root / "registry_uploads" / ref_filename).exists()

    # 2. 动态样片（03_animatic/EP01/）与 I2V 镜头（04_clips/EP01/）物理分桶落盘
    animatic = media_repo.persist_project_media_output(
        pid_a,
        "animatic",
        data=b"ANIMATIC-EP01-BYTES",
        prefix="animatic",
        ext=".mp4",
        filename_hint="第一集样片.mp4",
        kind="video",
        episode_code="ep01",
    )
    assert animatic["bucket"] == "03_animatic"
    assert animatic["episode_code"] == "EP01"
    assert animatic["storage_domain"] == "project_owned"
    assert "/03_animatic/EP01/" in animatic["output"]
    assert animatic["output"].rsplit("/", 1)[-1].isascii()
    assert storage.resolve_project_media_path(animatic["output"]).read_bytes() == b"ANIMATIC-EP01-BYTES"

    clip_a = media_repo.persist_project_media_output(
        pid_a,
        "i2v",
        data=b"I2V-CLIP-A-BYTES",
        prefix="i2v",
        ext=".mp4",
        kind="video",
        episode_code="EP01",
    )
    assert clip_a["bucket"] == "04_clips"
    assert "/04_clips/EP01/" in clip_a["output"]
    assert clip_a["asset"]["project_id"] == pid_a

    # 3. 母带导出绑定 project_id + episode_code -> 写入 <ProjectsRoot>/<项目目录>/05_exports/EP01/
    pipeline_a = _create_pipeline_with_manifest(pid_a, clip_a["asset_id"], episode_code="EP01")
    exp_resp = client.post(
        f"/api/episode-pipelines/{pipeline_a}/export",
        json={"use_hardware_acceleration": False},
        headers=OWNER_A_HEADERS,
    )
    assert exp_resp.status_code == 200, exp_resp.text
    exp_data = exp_resp.json()
    assert exp_data["project_id"] == pid_a
    assert exp_data["bucket"] == "05_exports"
    assert exp_data["episode_code"] == "EP01"
    assert exp_data["storage_domain"] == "project_owned"
    assert exp_data["output"].startswith("projects_root/")
    assert "/05_exports/EP01/master_" in exp_data["output"]
    assert exp_data["output"].rsplit("/", 1)[-1].isascii()
    # 确认没有写进旧扁平 media_output/master
    assert not (data_root / "media_output" / "master").exists()
    resolved_master = storage.resolve_project_media_path(exp_data["output"])
    assert resolved_master.is_file()
    assert resolved_master.is_relative_to(projects_root)
    # 资产台账准确绑定 project_id 与 storage_domain
    master_asset = asset_repo.get_asset(exp_data["asset_id"])
    assert master_asset["project_id"] == pid_a
    assert master_asset["storage_domain"] == "project_owned"
    assert master_asset["display_path"] == exp_data["output"]

    # 4. 多项目物理隔离：项目 B 落盘到独立目录，不污染项目 A
    clip_b = media_repo.persist_project_media_output(
        pid_b,
        "i2v",
        data=b"I2V-CLIP-B-BYTES",
        prefix="i2v",
        ext=".mp4",
        kind="video",
    )
    dir_a = storage.resolve_project_workspace_dir(pid_a, proj_a["name"])
    dir_b = storage.resolve_project_workspace_dir(pid_b, proj_b["name"])
    assert dir_a != dir_b
    assert storage.resolve_project_media_path(clip_a["output"]).is_relative_to(dir_a)
    assert storage.resolve_project_media_path(clip_b["output"]).is_relative_to(dir_b)
    assert not storage.resolve_project_media_path(clip_b["output"]).is_relative_to(dir_a)


def test_ac1_concurrent_same_project_exports_do_not_overwrite_or_corrupt_registry(
    monkeypatch: pytest.MonkeyPatch,
    tmp_path: Path,
) -> None:
    """GW-DoD-v1 进程并发：同项目并发两次母带导出生成独立文件且注册表无损坏。"""
    _setup_env(monkeypatch, tmp_path)
    monkeypatch.setattr(routes_export.ffmpeg_master, "render_master_mp4", _stub_render_master)

    client = TestClient(create_app())
    proj = _create_project(client, "并发测试项目", OWNER_A_HEADERS)
    pid = proj["project_id"]
    clip = media_repo.persist_project_media_output(
        pid, "i2v", data=b"CLIP-DATA", prefix="clip", ext=".mp4", kind="video"
    )
    pipeline_id = _create_pipeline_with_manifest(pid, clip["asset_id"])

    def _run_export(_: int) -> dict:
        local_client = TestClient(create_app())
        resp = local_client.post(
            f"/api/episode-pipelines/{pipeline_id}/export",
            json={"use_hardware_acceleration": False},
            headers=OWNER_A_HEADERS,
        )
        assert resp.status_code == 200, resp.text
        return resp.json()

    with ThreadPoolExecutor(max_workers=2) as pool:
        results = list(pool.map(_run_export, range(2)))

    assert len(results) == 2
    assert results[0]["output"] != results[1]["output"]
    assert results[0]["asset_id"] != results[1]["asset_id"]
    for item in results:
        path = storage.resolve_project_media_path(item["output"])
        assert path.is_file()
        assert asset_repo.get_asset(item["asset_id"])["display_path"] == item["output"]


def test_ac2_legacy_media_output_and_shared_pool_backward_compatibility(
    monkeypatch: pytest.MonkeyPatch,
    tmp_path: Path,
) -> None:
    """AC2：旧 media_output/ 历史资产可预览/下载/删除；全局公共库原地不动零复制。"""
    data_root, projects_root, shared_pool = _setup_env(monkeypatch, tmp_path)
    client = TestClient(create_app())

    # 1. 构造旧 media_output/master 历史文件并登记到资产注册表
    legacy_dir = data_root / "media_output" / "master"
    legacy_dir.mkdir(parents=True, exist_ok=True)
    legacy_file = legacy_dir / "legacy_master_001.mp4"
    legacy_bytes = b"LEGACY-MEDIA-OUTPUT-MP4-BYTES"
    legacy_file.write_bytes(legacy_bytes)

    imported = asset_repo.import_assets(
        [{"name": "legacy_master_001.mp4", "kind": "video", "size_bytes": len(legacy_bytes)}],
        "manual",
        None,
    )
    legacy_asset_id = imported["asset_ids"][0]
    asset_repo.update_asset(
        legacy_asset_id,
        {
            "display_path": "media_output/master/legacy_master_001.mp4",
            "expected_version": imported["revision"],
        },
    )

    # 预览（流式媒体端点）与 Range 206 均正常
    media_resp = client.get(f"/api/asset-registry/assets/{legacy_asset_id}/media", headers=OWNER_A_HEADERS)
    assert media_resp.status_code == 200, media_resp.text
    assert media_resp.content == legacy_bytes

    range_resp = client.get(
        f"/api/asset-registry/assets/{legacy_asset_id}/media",
        headers={**OWNER_A_HEADERS, "Range": "bytes=0-5"},
    )
    assert range_resp.status_code == 206
    assert range_resp.content == legacy_bytes[:6]

    # 下载端点兼容旧 media_output/ 相对路径
    dl_resp = client.get(
        "/api/download-output",
        params={"path": "media_output/master/legacy_master_001.mp4"},
        headers=OWNER_A_HEADERS,
    )
    assert dl_resp.status_code == 200
    assert dl_resp.content == legacy_bytes

    # 历史 registry_uploads 上传资产可正常预览与删除（移入回收站）
    legacy_up_resp = client.post(
        "/api/asset-registry/assets/import",
        data={"name": "legacy_upload.png"},
        files={"file": ("legacy_upload.png", b"\x89PNG\r\n\x1a\nLEGACY-UPLOAD", "image/png")},
        headers=OWNER_A_HEADERS,
    )
    assert legacy_up_resp.status_code == 200, legacy_up_resp.text
    legacy_up_id = legacy_up_resp.json()["asset"]["asset_id"]
    assert client.get(f"/api/asset-registry/assets/{legacy_up_id}/media", headers=OWNER_A_HEADERS).status_code == 200
    rev = asset_repo.state().read()["revision"]
    del_resp = client.request(
        "DELETE",
        f"/api/asset-registry/assets/{legacy_up_id}",
        json={"expected_version": rev},
        headers=OWNER_A_HEADERS,
    )
    assert del_resp.status_code == 200, del_resp.text
    assert del_resp.json()["deleted"] is True

    # 历史 media_output 缩略图缓存可正常删除
    thumb_dir = data_root / "media_output" / ".thumbnails" / "legacy_bucket"
    thumb_dir.mkdir(parents=True, exist_ok=True)
    thumb_file = thumb_dir / f"{legacy_asset_id}.webp"
    thumb_file.write_bytes(b"LEGACY-THUMB")
    del_thumb = media_repo.delete_outputs("thumbnails", {"asset_ids": [legacy_asset_id]})
    assert del_thumb["removed"] >= 1
    assert not thumb_file.exists()

    # 2. 全局公共素材库（如 ComfyUI output / NAS 共享库）原地读取，不复制到 projects_root
    shared_file = shared_pool / "comfy_shared_001.png"
    shared_bytes = b"\x89PNG\r\n\x1a\nSHARED-POOL-ASSET"
    shared_file.write_bytes(shared_bytes)
    shared_imp = asset_repo.import_assets(
        [{"name": "comfy_shared_001.png", "kind": "image", "size_bytes": len(shared_bytes)}],
        "scan",
        None,
    )
    shared_id = shared_imp["asset_ids"][0]
    asset_repo.update_asset(
        shared_id,
        {
            "display_path": "comfy_shared_001.png",
            "expected_version": shared_imp["revision"],
        },
    )
    shared_resp = client.get(f"/api/asset-registry/assets/{shared_id}/media", headers=OWNER_A_HEADERS)
    assert shared_resp.status_code == 200
    assert shared_resp.content == shared_bytes
    assert shared_file.is_file()
    assert list(projects_root.iterdir()) == []


def test_ac3_path_security_symlink_traversal_and_cross_project_isolation(
    monkeypatch: pytest.MonkeyPatch,
    tmp_path: Path,
) -> None:
    """AC3：受管项目产物可流式预览/下载，严防目录穿越、符号链接逃逸与跨项目越权读取。"""
    _, projects_root, _ = _setup_env(monkeypatch, tmp_path)
    client = TestClient(create_app())

    proj_a = _create_project(client, "Alpha Secret", OWNER_A_HEADERS)
    proj_b = _create_project(client, "Beta Other", OWNER_B_HEADERS)
    pid_a = proj_a["project_id"]
    pid_b = proj_b["project_id"]

    persisted = media_repo.persist_project_media_output(
        pid_a,
        "04_clips",
        data=b"ALPHA-PRIVATE-CLIP-DATA",
        prefix="clip",
        ext=".mp4",
        kind="video",
        episode_code="EP01",
    )
    asset_id = persisted["asset_id"]
    rel_output = persisted["output"]

    # 1. 项目 A 所有者可正常流式读取（含 Range）与下载
    ok_resp = client.get(
        f"/api/asset-registry/assets/{asset_id}/media",
        params={"project_id": pid_a},
        headers=OWNER_A_HEADERS,
    )
    assert ok_resp.status_code == 200
    assert ok_resp.content == b"ALPHA-PRIVATE-CLIP-DATA"

    dl_resp = client.get(
        "/api/download-output",
        params={"path": rel_output},
        headers=OWNER_A_HEADERS,
    )
    assert dl_resp.status_code == 200
    assert dl_resp.content == b"ALPHA-PRIVATE-CLIP-DATA"

    # 2. 跨项目参数越权（传 project_id=pid_b 读 pid_a 资产）-> 403
    cross_param = client.get(
        f"/api/asset-registry/assets/{asset_id}/media",
        params={"project_id": pid_b},
        headers=OWNER_A_HEADERS,
    )
    assert cross_param.status_code == 403

    # 3. 跨项目用户越权（OWNER_B 无权读 OWNER_A 的私有项目资产）-> 404 隔离拦截
    cross_user = client.get(
        f"/api/asset-registry/assets/{asset_id}/media",
        headers=OWNER_B_HEADERS,
    )
    assert cross_user.status_code == 404, cross_user.text

    # 3b. B1：/api/download-output 对 projects_root/...（path 与 asset_id 两分支）严格执行项目读权限收口
    ok_dl_by_id = client.get(
        "/api/download-output",
        params={"asset_id": asset_id},
        headers=OWNER_A_HEADERS,
    )
    assert ok_dl_by_id.status_code == 200
    assert ok_dl_by_id.content == b"ALPHA-PRIVATE-CLIP-DATA"

    cross_dl_path = client.get(
        "/api/download-output",
        params={"path": rel_output},
        headers=OWNER_B_HEADERS,
    )
    assert cross_dl_path.status_code == 403, cross_dl_path.text

    cross_dl_id = client.get(
        "/api/download-output",
        params={"asset_id": asset_id},
        headers=OWNER_B_HEADERS,
    )
    assert cross_dl_id.status_code == 403, cross_dl_id.text

    # 4. 目录穿越与非法桶/非 ASCII 文件名一律 403
    for bad_path in (
        "projects_root/../storage_settings.json",
        "projects_root/a__1234567890/04_clips/../../escape.mp4",
        "projects_root/a__1234567890/99_evil/clip.mp4",
        "projects_root/a__1234567890/04_clips/中文非法名.mp4",
        "projects_root/a__1234567890/02_references/EP01/sub.png",
    ):
        with pytest.raises(CleanroomException) as exc_info:
            storage.resolve_project_media_path(bad_path)
        assert exc_info.value.status_code == 403
        bad_dl = client.get("/api/download-output", params={"path": bad_path}, headers=OWNER_A_HEADERS)
        assert bad_dl.status_code == 403

    # 5. 篡改资产台账 display_path 指向另一项目目录 -> 解析拒绝
    dir_b = storage.resolve_project_workspace_dir(pid_b, proj_b["name"], bucket="04_clips", create=True)
    b_file = dir_b / "other.mp4"
    b_file.write_bytes(b"BETA-BYTES")
    b_rel = storage.format_project_media_relative_path(pid_b, proj_b["name"], "04_clips", "other.mp4")
    with pytest.raises(CleanroomException) as cross_dir_exc:
        storage.resolve_project_media_path(b_rel, expected_project_id=pid_a)
    assert cross_dir_exc.value.status_code == 403

    # 6. 符号链接 / Windows 重解析点逃逸拦截（真实 symlink 若权限允许 + lstat 重解析点位模拟）
    outside_file = tmp_path / "outside_secret.mp4"
    outside_file.write_bytes(b"OUTSIDE-SECRET")
    real_target = storage.resolve_project_media_path(rel_output)
    orig_lstat = Path.lstat

    def _fake_reparse_lstat(self: Path):
        info = orig_lstat(self)
        if self == real_target:
            return SimpleNamespace(st_mode=info.st_mode, st_file_attributes=0x400)
        return info

    monkeypatch.setattr(Path, "lstat", _fake_reparse_lstat)
    with pytest.raises(CleanroomException) as sym_exc:
        storage.resolve_project_media_path(rel_output)
    assert sym_exc.value.status_code == 403


def test_dod_failure_atomicity_cold_read_and_fail_closed_recovery(
    monkeypatch: pytest.MonkeyPatch,
    tmp_path: Path,
) -> None:
    """GW-DoD-v1：写盘失败无半文件无脏资产；冷读兼容新旧产物；projects_root 不可用时 fail-closed。"""
    data_root, projects_root, _ = _setup_env(monkeypatch, tmp_path)
    client = TestClient(create_app())
    proj = _create_project(client, "稳定性项目", OWNER_A_HEADERS)
    pid = proj["project_id"]

    # 1. 异步失败 / 持久化失败点：模拟写盘失败 -> 抛错、无 .part 残留、无新增脏资产
    before_count = len(asset_repo.state().read()["assets"])

    def _boom_replace(src, dst):
        raise OSError("simulated disk full")

    with monkeypatch.context() as scoped:
        scoped.setattr(os, "replace", _boom_replace)
        with pytest.raises(OSError, match="simulated disk full"):
            media_repo.persist_project_media_output(
                pid, "04_clips", data=b"BROKEN-WRITE", prefix="clip", ext=".mp4", kind="video"
            )
    after_count = len(asset_repo.state().read()["assets"])
    assert after_count == before_count
    clips_dir = storage.resolve_project_workspace_dir(pid, proj["name"], bucket="04_clips", create=False)
    if clips_dir.exists():
        assert [p.name for p in clips_dir.iterdir() if p.name.endswith(".part")] == []

    # 2. 写入一条新分桶产物与一条旧 media_output 产物，然后重建 app 实例做冷读
    new_item = media_repo.persist_project_media_output(
        pid, "03_animatic", data=b"COLD-READ-NEW", prefix="anim", ext=".mp4", kind="video"
    )
    legacy_file = data_root / "media_output" / "master" / "cold_legacy.mp4"
    legacy_file.parent.mkdir(parents=True, exist_ok=True)
    legacy_file.write_bytes(b"COLD-READ-LEGACY")

    cold_client = TestClient(create_app())
    r_new = cold_client.get(
        f"/api/asset-registry/assets/{new_item['asset_id']}/media",
        headers=OWNER_A_HEADERS,
    )
    assert r_new.status_code == 200
    assert r_new.content == b"COLD-READ-NEW"

    r_old = cold_client.get(
        "/api/download-output",
        params={"path": "media_output/master/cold_legacy.mp4"},
        headers=OWNER_A_HEADERS,
    )
    assert r_old.status_code == 200
    assert r_old.content == b"COLD-READ-LEGACY"

    # 3. 持久化恢复（fail-closed）：projects_root 指向不存在目录或配置损坏 -> 503，绝不静默回落写回 data_root
    missing_root = tmp_path / "vanished_projects_root"
    storage.save("storage_settings", {"revision": 2, "projects_root": str(missing_root)})
    with pytest.raises(CleanroomException) as unavail_exc:
        media_repo.persist_project_media_output(
            pid, "04_clips", data=b"MUST-NOT-FALLBACK", prefix="clip", ext=".mp4", kind="video"
        )
    assert unavail_exc.value.status_code == 503
    assert unavail_exc.value.code == "PROJECTS_ROOT_UNAVAILABLE"
    assert not (data_root / "projects").exists()
    assert not (data_root / "media_output" / "clips").exists()

    # 配置文件损坏同样 fail-closed
    storage.file_for("storage_settings").write_text("{corrupt-json", encoding="utf-8")
    with pytest.raises(CleanroomException) as corrupt_exc:
        media_repo.persist_project_media_output(
            pid, "04_clips", data=b"MUST-NOT-FALLBACK", prefix="clip", ext=".mp4", kind="video"
        )
    assert corrupt_exc.value.status_code == 503
    assert corrupt_exc.value.code == "STORAGE_SETTINGS_CORRUPT"


def test_b2_b3_b4_b5_http_permissions_transcode_storage_delete_and_lifecycle(
    monkeypatch: pytest.MonkeyPatch,
    tmp_path: Path,
) -> None:
    """B2–B5：项目写权限校验、/api/media-transcode 落盘与回读、禁裸删 projects_root、重命名与回收站闭环。"""
    _, projects_root, shared_pool = _setup_env(monkeypatch, tmp_path)
    monkeypatch.setattr(routes_export.ffmpeg_master, "render_master_mp4", _stub_render_master)

    # 准备允许根内的输入视频并 stub ffmpeg 转码落盘步骤
    src_video = shared_pool / "input_source.mp4"
    src_video.write_bytes(b"RAW-INPUT-VIDEO")

    def _stub_transcode_file(_src: Path, output_path: Path, **_kwargs) -> int:
        payload = b"TRANSCODED-PROJECT-CLIP"
        output_path.parent.mkdir(parents=True, exist_ok=True)
        output_path.write_bytes(payload)
        return len(payload)

    monkeypatch.setattr(media_repo, "_tool", lambda name: f"/stub/{name}")
    monkeypatch.setattr(media_repo, "_transcode_video_file", _stub_transcode_file)

    client = TestClient(create_app())
    proj_a = _create_project(client, "Alpha Studio", OWNER_A_HEADERS)
    proj_b = _create_project(client, "Beta Studio", OWNER_B_HEADERS)
    pid_a = proj_a["project_id"]
    pid_b = proj_b["project_id"]

    # 1. B2/B3：非项目所有者调用 /api/media-transcode 与 /api/online-image 均被 require_project_write_context 拒绝（私有项目防枚举返回 404），且零写盘、零登记
    assets_before = len(asset_repo.state().read()["assets"])
    bad_tc = client.get(
        "/api/media-transcode",
        params={"path": str(src_video), "project_id": pid_a, "stage": "04_clips"},
        headers=OWNER_B_HEADERS,
    )
    assert bad_tc.status_code == 404, bad_tc.text
    assert len(asset_repo.state().read()["assets"]) == assets_before

    bad_online = client.post(
        "/api/online-image",
        json={"url": "https://example.com/ref.png", "project_id": pid_a},
        headers=OWNER_B_HEADERS,
    )
    assert bad_online.status_code == 404, bad_online.text
    assert len(asset_repo.state().read()["assets"]) == assets_before

    # 2. B2：项目所有者调用 /api/media-transcode 带 project_id -> 200 返回真实字节并落盘 04_clips/
    ok_tc = client.get(
        "/api/media-transcode",
        params={"path": str(src_video), "project_id": pid_a, "stage": "04_clips", "episode_code": "EP02"},
        headers=OWNER_A_HEADERS,
    )
    assert ok_tc.status_code == 200, ok_tc.text
    assert ok_tc.content == b"TRANSCODED-PROJECT-CLIP"
    assets_after = asset_repo.state().read()["assets"]
    assert len(assets_after) == assets_before + 1
    tc_asset = next(iter(assets_after.values()))
    tc_asset_id = tc_asset["asset_id"]
    tc_rel = tc_asset["display_path"]
    assert tc_rel.startswith("projects_root/")
    assert "/04_clips/EP02/" in tc_rel
    assert tc_asset["storage_domain"] == "project_owned"

    # 3. B2 前半：导出路由写权限校验 & 禁止 payload.project_id 越权覆盖流水线所属项目
    pipe_auth_id = _create_pipeline_with_manifest(pid_a, tc_asset_id, episode_code="EP01")
    cross_export = client.post(
        f"/api/episode-pipelines/{pipe_auth_id}/export",
        json={"use_hardware_acceleration": False},
        headers=OWNER_B_HEADERS,
    )
    assert cross_export.status_code == 404, cross_export.text

    override_export = client.post(
        f"/api/episode-pipelines/{pipe_auth_id}/export",
        json={"use_hardware_acceleration": False, "project_id": pid_b},
        headers=OWNER_A_HEADERS,
    )
    assert override_export.status_code == 403, override_export.text

    # 4. B4：/api/storage-files/delete 严格拒绝 projects_root/...（403），原文件完好
    del_storage = client.post(
        "/api/storage-files/delete",
        json={"names": [tc_rel]},
        headers=OWNER_B_HEADERS,
    )
    assert del_storage.status_code == 403, del_storage.text
    assert storage.resolve_project_media_path(tc_rel).is_file()

    # 5. B5：严禁将 projects_root 混入 allowed_roots()，同时项目所有者可重命名与移入回收站
    assert all(root.resolve() != projects_root.resolve() for root in storage.allowed_roots())

    rev1 = tc_asset["version"]
    rename_resp = client.post(
        f"/api/asset-registry/assets/{tc_asset_id}/file-operations/rename",
        json={"new_name": "renamed_ep02_clip.mp4", "expected_version": rev1},
        headers=OWNER_A_HEADERS,
    )
    assert rename_resp.status_code == 200, rename_resp.text
    renamed_display = rename_resp.json()["asset"]["display_path"]
    assert renamed_display.endswith("/04_clips/EP02/renamed_ep02_clip.mp4")
    assert storage.resolve_project_media_path(renamed_display).read_bytes() == b"TRANSCODED-PROJECT-CLIP"

    media_after_rename = client.get(
        f"/api/asset-registry/assets/{tc_asset_id}/media",
        headers=OWNER_A_HEADERS,
    )
    assert media_after_rename.status_code == 200
    assert media_after_rename.content == b"TRANSCODED-PROJECT-CLIP"

    rev2 = asset_repo.state().read()["revision"]
    recycle_resp = client.request(
        "DELETE",
        f"/api/asset-registry/assets/{tc_asset_id}",
        json={"expected_version": rev2},
        headers=OWNER_A_HEADERS,
    )
    assert recycle_resp.status_code == 200, recycle_resp.text
    assert recycle_resp.json()["deleted"] is True
    assert not storage.resolve_project_media_path(renamed_display, must_exist=False).exists()
