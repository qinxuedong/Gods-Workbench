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

"""QIN-556 (#621): 母带导出消费已登记 LUT 资产（lut3d + intensity + 错误码边界）。"""

from __future__ import annotations

import shutil
import subprocess
from pathlib import Path

import pytest
from fastapi.testclient import TestClient

from gw.api import routes_export
from gw.api.app import create_app
from gw.core.errors import CleanroomException
from gw.media import ffmpeg_master

AUTH = {"Authorization": "Bearer cleanroom-test", "X-User-Role": "editor"}

# 2x2x2 3D LUT：互换 R/B 通道，便于在短样片中稳定观测调色差异。
_SWAP_RB_CUBE = (
    'TITLE "SwapRB"\n'
    "LUT_3D_SIZE 2\n"
    "0.0 0.0 0.0\n"
    "0.0 0.0 1.0\n"
    "0.0 1.0 0.0\n"
    "0.0 1.0 1.0\n"
    "1.0 0.0 0.0\n"
    "1.0 0.0 1.0\n"
    "1.0 1.0 0.0\n"
    "1.0 1.0 1.0\n"
)


def _write_cube(path: Path, content: str = _SWAP_RB_CUBE) -> Path:
    path.write_text(content, encoding="utf-8")
    return path


def _single_clip_manifest(lut_override: object = None, *, include_key: bool = True) -> dict:
    overrides: dict = {}
    if include_key:
        overrides["lut"] = lut_override
    return {
        "version": 1,
        "tracks": [
            {
                "track_id": "video-01",
                "kind": "video",
                "clips": [
                    {
                        "shot_id": "SC01_SH001",
                        "asset_id": "asset-video-001",
                        "media_type": "video",
                        "at": 0.0,
                        "duration": 0.25,
                        "overrides": overrides,
                    }
                ],
            }
        ],
    }


def test_build_ffmpeg_command_injects_lut3d_and_intensity_mix(tmp_path: Path):
    cube = _write_cube(tmp_path / "swap_rb.cube")
    paths = {
        "asset-video-001": tmp_path / "clip.mp4",
        "asset-lut-001": cube,
    }

    # 默认 intensity=1.0：直接串联 lut3d，不引入 split/mix
    full_cmd = ffmpeg_master.build_ffmpeg_command(
        _single_clip_manifest({"lut_asset_id": "asset-lut-001", "intensity": 1.0}),
        paths,
        tmp_path / "full.mp4",
        ffmpeg_path="ffmpeg",
        encoder="libx264",
    )
    full_graph = full_cmd[full_cmd.index("-filter_complex") + 1]
    assert "format=rgb24,lut3d=file=" in full_graph
    assert "split=2" not in full_graph
    assert "mix=inputs=2" not in full_graph

    # 0 < intensity < 1：通过 split + lut3d + mix 按权重混合
    half_cmd = ffmpeg_master.build_ffmpeg_command(
        _single_clip_manifest({"lut_asset_id": "asset-lut-001", "intensity": 0.5}),
        paths,
        tmp_path / "half.mp4",
        ffmpeg_path="ffmpeg",
        encoder="libx264",
    )
    half_graph = half_cmd[half_cmd.index("-filter_complex") + 1]
    assert "split=2" in half_graph
    assert "lut3d=file=" in half_graph
    assert "mix=inputs=2:weights='0.5 0.5':duration=shortest" in half_graph

    # intensity=0.0：完成资产校验后跳过 lut3d
    zero_cmd = ffmpeg_master.build_ffmpeg_command(
        _single_clip_manifest({"lut_asset_id": "asset-lut-001", "intensity": 0.0}),
        paths,
        tmp_path / "zero.mp4",
        ffmpeg_path="ffmpeg",
        encoder="libx264",
    )
    zero_graph = zero_cmd[zero_cmd.index("-filter_complex") + 1]
    assert "lut3d=" not in zero_graph

    # 无 LUT：与历史无 LUT 导出路径一致
    plain_cmd = ffmpeg_master.build_ffmpeg_command(
        _single_clip_manifest(include_key=False),
        {"asset-video-001": tmp_path / "clip.mp4"},
        tmp_path / "plain.mp4",
        ffmpeg_path="ffmpeg",
        encoder="libx264",
    )
    plain_graph = plain_cmd[plain_cmd.index("-filter_complex") + 1]
    assert "lut3d=" not in plain_graph


def test_build_ffmpeg_command_rejects_legacy_missing_and_corrupt_lut(tmp_path: Path):
    base_paths = {"asset-video-001": tmp_path / "clip.mp4"}

    # 旧版裸字符串：收窄保留 UNSUPPORTED_TIMELINE_LUT
    with pytest.raises(CleanroomException) as legacy:
        ffmpeg_master.build_ffmpeg_command(
            _single_clip_manifest("golden-hour.cube"),
            base_paths,
            tmp_path / "out.mp4",
        )
    assert legacy.value.status_code == 400
    assert legacy.value.code == "UNSUPPORTED_TIMELINE_LUT"

    # 结构/强度非法：INVALID_TIMELINE_LUT
    for bad_lut in (
        123,
        {"lut_asset_id": "asset-lut-001", "extra": 1},
        {"lut_asset_id": "bad/id"},
        {"lut_asset_id": "asset-lut-001", "intensity": 1.5},
        {"lut_asset_id": "asset-lut-001", "intensity": True},
    ):
        with pytest.raises(CleanroomException) as invalid:
            ffmpeg_master.build_ffmpeg_command(
                _single_clip_manifest(bad_lut),
                base_paths,
                tmp_path / "out.mp4",
            )
        assert invalid.value.status_code == 400
        assert invalid.value.code == "INVALID_TIMELINE_LUT"

    # LUT 资产未在 asset_paths 登记或磁盘文件缺失：404 LUT_ASSET_NOT_FOUND
    with pytest.raises(CleanroomException) as missing_entry:
        ffmpeg_master.build_ffmpeg_command(
            _single_clip_manifest({"lut_asset_id": "asset-lut-missing", "intensity": 0.8}),
            base_paths,
            tmp_path / "out.mp4",
        )
    assert missing_entry.value.status_code == 404
    assert missing_entry.value.code == "LUT_ASSET_NOT_FOUND"

    with pytest.raises(CleanroomException) as missing_file:
        ffmpeg_master.build_ffmpeg_command(
            _single_clip_manifest({"lut_asset_id": "asset-lut-missing", "intensity": 0.8}),
            {**base_paths, "asset-lut-missing": tmp_path / "nonexistent.cube"},
            tmp_path / "out.mp4",
        )
    assert missing_file.value.status_code == 404
    assert missing_file.value.code == "LUT_ASSET_NOT_FOUND"

    # 非 .cube 后缀：400 LUT_ASSET_INVALID
    bad_ext = tmp_path / "not_a_cube.txt"
    bad_ext.write_text(_SWAP_RB_CUBE, encoding="utf-8")
    with pytest.raises(CleanroomException) as wrong_ext:
        ffmpeg_master.build_ffmpeg_command(
            _single_clip_manifest({"lut_asset_id": "asset-lut-ext", "intensity": 1.0}),
            {**base_paths, "asset-lut-ext": bad_ext},
            tmp_path / "out.mp4",
        )
    assert wrong_ext.value.status_code == 400
    assert wrong_ext.value.code == "LUT_ASSET_INVALID"

    # 损坏 .cube：400 LUT_CUBE_INVALID（不静默跳过）
    corrupt = _write_cube(tmp_path / "corrupt.cube", "LUT_3D_SIZE 2\n0.0 0.0 0.0\n")
    with pytest.raises(CleanroomException) as corrupt_err:
        ffmpeg_master.build_ffmpeg_command(
            _single_clip_manifest({"lut_asset_id": "asset-lut-corrupt", "intensity": 1.0}),
            {**base_paths, "asset-lut-corrupt": corrupt},
            tmp_path / "out.mp4",
        )
    assert corrupt_err.value.status_code == 400
    assert corrupt_err.value.code == "LUT_CUBE_INVALID"


def _sample_center_rgb(ffmpeg: str, video_path: Path) -> tuple[int, int, int]:
    """抽取导出成片首帧中心 1x1 像素的 RGB 值用于校验调色差异。"""
    result = subprocess.run(  # noqa: S603  # 测试以参数列表调用本地隔离进程，不启用 shell
        [
            ffmpeg,
            "-v",
            "error",
            "-i",
            str(video_path),
            "-vf",
            "format=rgb24,crop=1:1:iw/2:ih/2",
            "-frames:v",
            "1",
            "-f",
            "rawvideo",
            "-pix_fmt",
            "rgb24",
            "-",
        ],
        capture_output=True,
        timeout=30,
        check=True,
    )
    assert len(result.stdout) == 3
    return result.stdout[0], result.stdout[1], result.stdout[2]


def test_real_ffmpeg_master_export_applies_cube_lut_and_intensity(tmp_path: Path):
    ffmpeg = shutil.which("ffmpeg")
    ffprobe = shutil.which("ffprobe")
    if not ffmpeg or not ffprobe:
        pytest.skip("ffmpeg/ffprobe 未安装")

    source = tmp_path / "blue_source.mp4"
    gen = subprocess.run(  # noqa: S603  # 测试以参数列表调用本地隔离进程，不启用 shell
        [
            ffmpeg,
            "-v",
            "error",
            "-y",
            "-f",
            "lavfi",
            "-i",
            "color=c=#1e46e6:s=64x36:r=24:d=0.25",
            "-c:v",
            "libx264",
            "-pix_fmt",
            "yuv420p",
            str(source),
        ],
        capture_output=True,
        timeout=30,
        check=False,
    )
    if gen.returncode != 0:
        pytest.skip("当前 FFmpeg 构建不支持本地 lavfi 测试源")

    cube = _write_cube(tmp_path / "swap_rb.cube")
    paths = {"asset-video-001": source, "asset-lut-001": cube}

    plain_out = tmp_path / "master_plain.mp4"
    full_out = tmp_path / "master_lut_full.mp4"
    half_out = tmp_path / "master_lut_half.mp4"

    plain_res = ffmpeg_master.render_master_mp4(
        _single_clip_manifest(include_key=False),
        {"asset-video-001": source},
        plain_out,
        ffmpeg_path=ffmpeg,
        ffprobe_path=ffprobe,
        prefer_hardware=False,
    )
    full_res = ffmpeg_master.render_master_mp4(
        _single_clip_manifest({"lut_asset_id": "asset-lut-001", "intensity": 1.0}),
        paths,
        full_out,
        ffmpeg_path=ffmpeg,
        ffprobe_path=ffprobe,
        prefer_hardware=False,
    )
    half_res = ffmpeg_master.render_master_mp4(
        _single_clip_manifest({"lut_asset_id": "asset-lut-001", "intensity": 0.5}),
        paths,
        half_out,
        ffmpeg_path=ffmpeg,
        ffprobe_path=ffprobe,
        prefer_hardware=False,
    )

    assert plain_res["frame_count"] == full_res["frame_count"] == half_res["frame_count"] == 6
    assert plain_res["sha256"] != full_res["sha256"]

    r_plain, _g_plain, b_plain = _sample_center_rgb(ffmpeg, plain_out)
    r_full, _g_full, b_full = _sample_center_rgb(ffmpeg, full_out)
    r_half, _g_half, b_half = _sample_center_rgb(ffmpeg, half_out)

    # 原片偏蓝（B >> R）；套用 R/B 互换 LUT 后偏红（R >> B）；0.5 强度处于二者之间
    assert b_plain - r_plain > 100
    assert r_full - b_full > 100
    assert r_plain < r_half < r_full
    assert b_full < b_half < b_plain


def test_export_route_resolves_lut_asset_and_rejects_missing_or_wrong_kind(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
):
    source = tmp_path / "source.mp4"
    source.write_bytes(b"video-bytes")
    cube = _write_cube(tmp_path / "grade.cube")
    captured: dict = {}

    manifest = _single_clip_manifest({"lut_asset_id": "asset-lut-001", "intensity": 0.75})
    monkeypatch.setattr(
        routes_export.episode_repository,
        "get_timeline_manifest",
        lambda _pipeline_id: {"timeline_manifest": manifest},
    )
    monkeypatch.setattr(
        routes_export.asset_repository,
        "get_asset",
        lambda asset_id: {"asset_id": asset_id, "kind": "lut", "status": "active"},
    )
    monkeypatch.setattr(
        routes_export.asset_repository,
        "media_file",
        lambda asset_id: cube if asset_id == "asset-lut-001" else source,
    )

    def fake_render(_manifest, asset_paths, output_path, **_kwargs):
        captured["asset_paths"] = dict(asset_paths)
        Path(output_path).write_bytes(b"mp4")
        return {
            "bytes": 3,
            "duration_seconds": 0.25,
            "width": 1920,
            "height": 1080,
            "frame_count": 6,
            "video_codec": "h264",
            "audio_codec": None,
            "encoder": "libx264",
            "hardware_accelerated": False,
        }

    monkeypatch.setattr(routes_export.ffmpeg_master, "render_master_mp4", fake_render)
    client = TestClient(create_app())

    ok = client.post(
        "/api/episode-pipelines/pipeline-lut/export",
        headers=AUTH,
        json={"use_hardware_acceleration": False},
    )
    assert ok.status_code == 200
    assert captured["asset_paths"]["asset-lut-001"] == cube

    # 资产类型非 lut -> 400 INVALID_TIMELINE_LUT
    monkeypatch.setattr(
        routes_export.asset_repository,
        "get_asset",
        lambda asset_id: {"asset_id": asset_id, "kind": "image", "status": "active"},
    )
    wrong_kind = client.post(
        "/api/episode-pipelines/pipeline-lut/export",
        headers=AUTH,
        json={"use_hardware_acceleration": False},
    )
    assert wrong_kind.status_code == 400
    assert wrong_kind.json()["detail"]["code"] == "INVALID_TIMELINE_LUT"

    # LUT 资产已入回收站 -> 404 LUT_ASSET_NOT_FOUND
    monkeypatch.setattr(
        routes_export.asset_repository,
        "get_asset",
        lambda asset_id: {"asset_id": asset_id, "kind": "lut", "status": "trashed"},
    )
    trashed = client.post(
        "/api/episode-pipelines/pipeline-lut/export",
        headers=AUTH,
        json={"use_hardware_acceleration": False},
    )
    assert trashed.status_code == 404
    assert trashed.json()["detail"]["code"] == "LUT_ASSET_NOT_FOUND"
