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

"""QIN-785 (#1125): S5 动态样片轻量入口（CAS + 失败点零半写入 + 冷读）与 S6 母带导出/下载契约测试。"""

from __future__ import annotations

from pathlib import Path

from fastapi.testclient import TestClient

from gw.api import routes_export
from gw.asset_registry import repository as asset_repository
from gw.core import storage as gw_storage
from gw.media import ffmpeg_master


AUTH_HEADERS = {
    "Authorization": "Bearer local-dev-token",
    "X-User-Role": "admin",
}


def _make_client(tmp_path: Path, monkeypatch) -> TestClient:
    data_dir = tmp_path / "data"
    projects_root = tmp_path / "projects_root"
    data_dir.mkdir(parents=True, exist_ok=True)
    projects_root.mkdir(parents=True, exist_ok=True)
    monkeypatch.setenv("GW_RUNTIME_MODE", "test")
    monkeypatch.setenv("GW_DATA_DIR", str(data_dir))
    monkeypatch.setenv("GW_PROJECTS_ROOT", str(projects_root))
    monkeypatch.setenv("GW_AUTH_MODE", "local")
    from gw.api.app import create_app

    client = TestClient(create_app())
    client.headers.update(AUTH_HEADERS)
    return client


def _create_project_and_pipeline(client: TestClient) -> tuple[str, str]:
    proj_res = client.post(
        "/api/asset-registry/projects",
        headers=AUTH_HEADERS,
        json={"name": "QIN785测试项目", "project_type": "series", "description": "QIN-785"},
    )
    assert proj_res.status_code in (200, 201), proj_res.text
    proj_body = proj_res.json()
    project_id = proj_body.get("project_id") or proj_body.get("project", {}).get("project_id")
    assert project_id

    pipe_res = client.post(
        "/api/episode-pipelines",
        headers=AUTH_HEADERS,
        json={"project_id": project_id, "title": "第1集", "episode_code": "EP01"},
    )
    assert pipe_res.status_code in (200, 201), pipe_res.text
    pipe_body = pipe_res.json()
    pipeline_id = pipe_body.get("pipeline_id") or pipe_body.get("pipeline", {}).get("pipeline_id")
    assert pipeline_id
    return project_id, pipeline_id


def test_qin_785_animatic_endpoint_persists_cas_and_cold_reads(tmp_path: Path, monkeypatch):
    """POST /animatic 首次落盘 v1、无 expected_version 二次调用 409、错版本 409、正确版本升级 v2 且冷读一致。"""
    client = _make_client(tmp_path, monkeypatch)
    project_id, pipeline_id = _create_project_and_pipeline(client)

    vtt = "WEBVTT\n\n00:00:00.000 --> 00:00:03.200\n第一镜对白"
    shots_v1 = [
        {
            "shot_id": "SC01_SH001",
            "visual_asset_id": "asset-vis-001",
            "audio_asset_id": "asset-aud-001",
            "audio_duration": 3.2,
            "subtitle_vtt": vtt,
        }
    ]
    res1 = client.post(
        f"/api/episode-pipelines/{pipeline_id}/animatic",
        json={"shots": shots_v1, "audio_fallback_policy": "fail_closed"},
    )
    assert res1.status_code == 200, res1.text
    body1 = res1.json()
    assert body1["artifact_kind"] == "animatic"
    assert body1["is_final_video"] is False
    assert body1["persisted"] is True
    assert body1["manifest_version"] == 1
    assert body1["locked_durations"]["SC01_SH001"] >= 3.2

    # 独立冷读 GET /timeline-manifest 验证持久化一致
    cold1 = client.get(f"/api/episode-pipelines/{pipeline_id}/timeline-manifest")
    assert cold1.status_code == 200, cold1.text
    manifest1 = cold1.json()["timeline_manifest"]
    assert manifest1["version"] == 1
    assert manifest1["metadata"]["animatic"]["artifact_kind"] == "animatic"
    assert manifest1["metadata"]["animatic"]["is_final_video"] is False
    assert manifest1["tracks"][0]["clips"][0]["subtitle_vtt"] == vtt

    # 已存在时间线但未携带 expected_version → 409 TIMELINE_MANIFEST_EXISTS（禁静默覆盖）
    dup_res = client.post(
        f"/api/episode-pipelines/{pipeline_id}/animatic",
        json={"shots": shots_v1, "audio_fallback_policy": "fail_closed"},
    )
    assert dup_res.status_code == 409, dup_res.text
    assert dup_res.json()["detail"]["code"] == "TIMELINE_MANIFEST_EXISTS"

    # 错误 expected_version → 409 VERSION_CONFLICT（零半写入）
    conflict_res = client.post(
        f"/api/episode-pipelines/{pipeline_id}/animatic",
        json={
            "shots": shots_v1,
            "audio_fallback_policy": "fail_closed",
            "expected_version": 99,
        },
    )
    assert conflict_res.status_code == 409, conflict_res.text
    assert conflict_res.json()["detail"]["code"] == "VERSION_CONFLICT"

    # 正确 expected_version=1 → 原子升级至 v2
    shots_v2 = [
        {
            "shot_id": "SC01_SH001",
            "visual_asset_id": "asset-vis-001",
            "audio_asset_id": "asset-aud-001",
            "audio_duration": 4.0,
            "subtitle_vtt": vtt,
        },
        {
            "shot_id": "SC01_SH002",
            "visual_asset_id": "asset-vis-002",
            "fallback_duration": 2.5,
        },
    ]
    res2 = client.post(
        f"/api/episode-pipelines/{pipeline_id}/animatic",
        json={
            "shots": shots_v2,
            "audio_fallback_policy": "degrade_silent",
            "expected_version": 1,
        },
    )
    assert res2.status_code == 200, res2.text
    body2 = res2.json()
    assert body2["manifest_version"] == 2
    assert len(body2["degraded_shots"]) == 1
    assert body2["degraded_shots"][0]["shot_id"] == "SC01_SH002"

    cold2 = client.get(f"/api/episode-pipelines/{pipeline_id}/timeline-manifest")
    assert cold2.status_code == 200
    assert cold2.json()["timeline_manifest"]["version"] == 2


def test_qin_785_animatic_fail_closed_leaves_zero_dirty_state(tmp_path: Path, monkeypatch):
    """缺音频且 fail_closed 时返回 400，且 GET /timeline-manifest 保持 404 零半写入脏态。"""
    client = _make_client(tmp_path, monkeypatch)
    _project_id, pipeline_id = _create_project_and_pipeline(client)

    fail_res = client.post(
        f"/api/episode-pipelines/{pipeline_id}/animatic",
        json={
            "shots": [{"shot_id": "SC01_SH001", "visual_asset_id": "asset-vis-001"}],
            "audio_fallback_policy": "fail_closed",
        },
    )
    assert fail_res.status_code == 400, fail_res.text

    cold = client.get(f"/api/episode-pipelines/{pipeline_id}/timeline-manifest")
    assert cold.status_code == 404


def test_qin_785_animatic_derives_shots_from_saved_s4_stage_without_explicit_shots(
    tmp_path: Path, monkeypatch
):
    """B1 回归：正常保存 PUT /stages/S4 后，不显式传 shots 调用 POST /animatic 必须从 S4 自动派生并落盘 v1，带 expected_version=1 可升 v2。"""
    client = _make_client(tmp_path, monkeypatch)
    _project_id, pipeline_id = _create_project_and_pipeline(client)

    # 先读取流水线获取 S4 当前版本号
    pipe_get = client.get(f"/api/episode-pipelines/{pipeline_id}")
    assert pipe_get.status_code == 200, pipe_get.text
    raw_stages = pipe_get.json()["pipeline"]["backbone_stages"]
    if isinstance(raw_stages, list):
        s4_stage = next(s for s in raw_stages if str(s.get("stage_code") or "").upper() == "S4")
    else:
        s4_stage = raw_stages["S4"]
    s4_version = s4_stage["version"]

    # 正常走 PUT /stages/S4 保存分镜镜头列表（无独立 timeline_manifest、无顶层 shots）
    put_s4 = client.put(
        f"/api/episode-pipelines/{pipeline_id}/stages/S4",
        json={
            "expected_version": s4_version,
            "summary": "保存 S4 分镜",
            "content": {
                "shots": [
                    {
                        "shot_id": "SC01_SH001",
                        "prompt": "海边夕阳慢推",
                        "duration": 3.5,
                    },
                    {
                        "shot_id": "SC01_SH002",
                        "prompt": "人物转身特写",
                        "visual_asset_id": "ast-s4-002",
                        "duration": 2.5,
                    },
                ]
            },
        },
    )
    assert put_s4.status_code == 200, put_s4.text

    # 不显式传 shots，按 degrade_silent 直接调用 POST /animatic
    res1 = client.post(
        f"/api/episode-pipelines/{pipeline_id}/animatic",
        json={"audio_fallback_policy": "degrade_silent"},
    )
    assert res1.status_code == 200, res1.text
    body1 = res1.json()
    assert body1["persisted"] is True
    assert body1["manifest_version"] == 1
    assert body1["artifact_kind"] == "animatic"
    assert body1["is_final_video"] is False
    assert set(body1["locked_durations"].keys()) == {"SC01_SH001", "SC01_SH002"}
    assert len(body1["degraded_shots"]) == 2

    # 携带 expected_version=1 再次不传 shots 调用 → 从已落盘 timeline_manifest 派生并升至 v2
    res2 = client.post(
        f"/api/episode-pipelines/{pipeline_id}/animatic",
        json={"audio_fallback_policy": "degrade_silent", "expected_version": 1},
    )
    assert res2.status_code == 200, res2.text
    assert res2.json()["manifest_version"] == 2

    # 冷读验证
    cold = client.get(f"/api/episode-pipelines/{pipeline_id}/timeline-manifest")
    assert cold.status_code == 200
    assert cold.json()["timeline_manifest"]["version"] == 2


def test_qin_785_s6_export_and_download_output_contract(tmp_path: Path, monkeypatch):
    """S6 导出走真实 POST /export（不传外部付费调用，stub FFmpeg 写盘），再走 GET /api/download-output 下载母带。"""
    client = _make_client(tmp_path, monkeypatch)
    project_id, pipeline_id = _create_project_and_pipeline(client)

    animatic_dir = gw_storage.resolve_project_workspace_dir(
        project_id,
        "QIN785测试项目",
        bucket="03_animatic",
        create=True,
    ) / "EP01"
    animatic_dir.mkdir(parents=True, exist_ok=True)
    dummy_img = animatic_dir / "frame.png"
    dummy_img.write_bytes(b"\x89PNG\r\n\x1a\n" + b"\x00" * 32)
    registered_frame = asset_repository.register_project_media_asset(
        project_id=project_id,
        bucket="03_animatic",
        display_path="03_animatic/EP01/frame.png",
        name="frame.png",
        kind="image",
        size_bytes=dummy_img.stat().st_size,
        episode_code="EP01",
    )
    frame_asset_id = registered_frame["asset_id"]
    monkeypatch.setattr(
        asset_repository,
        "media_file",
        lambda aid: dummy_img if aid == frame_asset_id else None,
    )

    # 先通过新 /animatic 入口落盘 timeline_manifest
    anim_res = client.post(
        f"/api/episode-pipelines/{pipeline_id}/animatic",
        json={
            "shots": [
                {
                    "shot_id": "SC01_SH001",
                    "visual_asset_id": frame_asset_id,
                    "fallback_duration": 2.0,
                }
            ],
            "audio_fallback_policy": "degrade_silent",
        },
    )
    assert anim_res.status_code == 200, anim_res.text

    # Stub 本地 FFmpeg 压制（避免测试态依赖真实 ffmpeg 二进制）
    def _fake_render_master_mp4(manifest, asset_paths, output_path: Path, prefer_hardware: bool = True):
        mp4_bytes = b"\x00\x00\x00\x18ftypmp42" + b"\x00" * 64
        output_path.write_bytes(mp4_bytes)
        return {
            "bytes": len(mp4_bytes),
            "sha256": "a" * 64,
            "duration_seconds": 2.0,
            "width": 1920,
            "height": 1080,
            "frame_count": 48,
            "video_codec": "h264",
            "audio_codec": "aac",
            "encoder": "libx264-stub",
            "hardware_accelerated": bool(prefer_hardware),
        }

    monkeypatch.setattr(ffmpeg_master, "render_master_mp4", _fake_render_master_mp4)
    assert routes_export.router is not None

    exp_res = client.post(
        f"/api/episode-pipelines/{pipeline_id}/export",
        json={"use_hardware_acceleration": True, "episode_code": "EP01"},
    )
    assert exp_res.status_code == 200, exp_res.text
    exp_body = exp_res.json()
    assert exp_body["pipeline_id"] == pipeline_id
    assert exp_body["project_id"] == project_id
    assert exp_body["bucket"] == "05_exports"
    assert "05_exports/EP01/" in exp_body["output"]
    assert exp_body["asset_id"]

    # 通过真实路由 GET /api/download-output?asset_id=...&project_id=... 下载母带
    dl_res = client.get(
        f"/api/download-output?asset_id={exp_body['asset_id']}&project_id={project_id}"
    )
    assert dl_res.status_code == 200, dl_res.text
    assert "attachment" in dl_res.headers.get("content-disposition", "")
    assert dl_res.content.startswith(b"\x00\x00\x00\x18ftypmp42")


def test_qin_785_qa_b1_animatic_frame_gets_loop_1_in_ffmpeg_command(tmp_path):
    """QA 阻断缺陷 1 回归：animatic_frame 静帧片段必须生成 -loop 1，避免仅产出 1 帧/图。"""
    from gw.media import ffmpeg_master

    frame_a = tmp_path / "shot_001.png"
    frame_b = tmp_path / "shot_002.png"
    frame_a.write_bytes(b"\x89PNG\r\n\x1a\n")
    frame_b.write_bytes(b"\x89PNG\r\n\x1a\n")
    out_mp4 = tmp_path / "master.mp4"

    manifest = {
        "version": 1,
        "tracks": [
            {
                "kind": "video",
                "clips": [
                    {
                        "shot_id": "SC01_SH001",
                        "asset_id": "ast_0001",
                        "media_type": "animatic_frame",
                        "at": 0.0,
                        "duration": 3.0,
                    },
                    {
                        "shot_id": "SC01_SH002",
                        "asset_id": "ast_0002",
                        "media_type": "animatic_frame",
                        "at": 3.0,
                        "duration": 2.5,
                    },
                ],
            }
        ],
    }
    cmd = ffmpeg_master.build_ffmpeg_command(
        manifest,
        {"ast_0001": frame_a, "ast_0002": frame_b},
        out_mp4,
    )
    loop_pairs = [
        cmd[i : i + 4]
        for i in range(len(cmd) - 3)
        if cmd[i] == "-loop" and cmd[i + 1] == "1" and cmd[i + 2] == "-i"
    ]
    assert len(loop_pairs) == 2, f"期望 2 个 animatic_frame 均带 -loop 1，实际 cmd={cmd}"
    assert str(frame_a) in loop_pairs[0][3]
    assert str(frame_b) in loop_pairs[1][3]
