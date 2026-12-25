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

"""QIN-787（GitHub #1129）：图片与音频入库补充 width/height/duration/codec 等技术元数据提取。

覆盖票面全部验收标准：
- AC1：新入库图片资产正确写入 width/height（并与 ffprobe 实测一致）；
- AC2：新入库音频资产正确写入 duration/codec（并与 ffprobe 误差在合理范围内）；
- AC3：损坏/异常图片或音频不导致 enrich 任务失败或中断，优雅降级并保留明确原因；
- 增量跳过与版本变更重探：未变更文件二次 reindex 零重读，内容变更后自动刷新元数据。
"""

from __future__ import annotations

import json
import math
import subprocess
import time
import wave
from pathlib import Path
from types import SimpleNamespace

import pytest
from fastapi.testclient import TestClient
from PIL import Image

from gw.api.app import create_app
from gw.asset_registry import index_jobs as jobs
from gw.asset_registry import media_probe
from gw.asset_registry import repository as repo
from gw.core.ffmpeg_resolver import resolve_ffmpeg_tool

BASE = "/api/asset-registry"
AUTH = {"Authorization": "Bearer qin787-owner", "X-User-Role": "editor"}


@pytest.fixture(autouse=True)
def index_runtime(tmp_path, monkeypatch):
    root = tmp_path / "sources"
    root.mkdir()
    monkeypatch.setenv("GW_AUTH_MODE", "local")
    monkeypatch.setenv("GW_DATA_DIR", str(tmp_path / "gw-data"))
    monkeypatch.setenv("GW_ALLOWED_ROOTS", str(root))
    monkeypatch.delenv("GW_INDEX_ENRICH_CONCURRENCY", raising=False)
    if jobs._default:
        jobs._default.shutdown()
    jobs._default = None
    yield root
    if jobs._default:
        jobs._default.shutdown()
    jobs._default = None


def _wait_job(client: TestClient, job_id: str, deadline_seconds: float = 25.0) -> dict:
    deadline = time.monotonic() + deadline_seconds
    while time.monotonic() < deadline:
        resp = client.get(f"{BASE}/workspace-jobs/{job_id}", headers=AUTH)
        assert resp.status_code == 200, resp.text
        job = resp.json()["job"]
        if job["status"] in jobs.TERMINAL:
            return job
        time.sleep(0.02)
    pytest.fail("后台索引任务未在超时内结束")


def _submit(client: TestClient, key: str, **payload) -> dict:
    resp = client.post(
        f"{BASE}/reindex",
        headers={**AUTH, "Idempotency-Key": key},
        json={"background": True, **payload},
    )
    assert resp.status_code == 202, resp.text
    return _wait_job(client, resp.json()["job_id"])


def _assets_by_name() -> dict[str, dict]:
    return {asset["name"]: asset for asset in repo.state().read()["assets"].values()}


def _make_image(path: Path, size: tuple[int, int], fmt: str) -> Path:
    img = Image.new("RGB", size, color=(32, 64, 128))
    img.save(path, format=fmt)
    return path


def _make_wav(
    path: Path,
    *,
    duration_sec: float = 1.5,
    sample_rate: int = 44100,
    channels: int = 2,
    sample_width: int = 2,
) -> Path:
    frames = int(round(duration_sec * sample_rate))
    with wave.open(str(path), "wb") as wav_file:
        wav_file.setnchannels(channels)
        wav_file.setsampwidth(sample_width)
        wav_file.setframerate(sample_rate)
        wav_file.writeframes(b"\x00" * frames * channels * sample_width)
    return path


def _ffprobe_json(path: Path, select_stream: str) -> dict | None:
    ffprobe = resolve_ffmpeg_tool("ffprobe").path
    if not ffprobe:
        return None
    completed = subprocess.run(
        [
            ffprobe,
            "-v",
            "error",
            "-select_streams",
            select_stream,
            "-show_entries",
            "stream=width,height,codec_name,duration,sample_rate,channels:format=duration",
            "-of",
            "json",
            str(path),
        ],
        capture_output=True,
        timeout=15,
        check=False,
    )
    if completed.returncode != 0:
        return None
    return json.loads(completed.stdout.decode("utf-8", "replace"))


def test_ac1_image_metadata_extraction_and_enrich_persistence(index_runtime: Path):
    """AC1：常见格式图片入库后正确落盘 width/height/codec，且与实际/ffprobe 一致。"""
    specs = [
        ("shot.png", (640, 360), "PNG", "png"),
        ("frame.jpg", (800, 600), "JPEG", "jpeg"),
        ("still.webp", (320, 240), "WEBP", "webp"),
        ("anim.gif", (120, 90), "GIF", "gif"),
        ("bitmap.bmp", (200, 100), "BMP", "bmp"),
    ]
    for filename, size, pil_fmt, _ in specs:
        _make_image(index_runtime / filename, size, pil_fmt)

    with TestClient(create_app()) as client:
        final = _submit(client, "qin-787-ac1-images", hash_files=False)
        assert final["status"] == "succeeded", final
        assert final["result"]["enrich"]["failed"] == 0

        listed = client.get(f"{BASE}/assets?view=card&limit=50", headers=AUTH)
        assert listed.status_code == 200, listed.text
        listed_by_name = {item["name"]: item for item in listed.json()["assets"]}

    assets = _assets_by_name()
    for filename, (expected_w, expected_h), _, expected_fmt in specs:
        asset = assets[filename]
        assert asset["width"] == expected_w
        assert asset["height"] == expected_h
        assert asset["codec"] == expected_fmt
        image_meta = asset["metadata"]["image_metadata"]
        assert image_meta["status"] == "complete"
        assert image_meta["width"] == expected_w
        assert image_meta["height"] == expected_h
        assert image_meta["format"] == expected_fmt
        assert image_meta["metadata_source"] == "header"
        # 列表卡片接口也可直接读取顶层 width/height/codec
        assert listed_by_name[filename]["width"] == expected_w
        assert listed_by_name[filename]["height"] == expected_h
        assert listed_by_name[filename]["codec"] == expected_fmt

        # 若本机装有 ffprobe，交叉核验与 ffprobe 实测完全一致
        probed = _ffprobe_json(index_runtime / filename, "v:0")
        if probed and probed.get("streams"):
            stream = probed["streams"][0]
            assert asset["width"] == int(stream["width"])
            assert asset["height"] == int(stream["height"])


def test_ac2_audio_metadata_extraction_wav_and_ffprobe(
    index_runtime: Path, monkeypatch
):
    """AC2：WAV 轻量头解析与 ffprobe 音频路径均正确写入 duration/codec 等字段。"""
    wav_path = _make_wav(
        index_runtime / "voice.wav",
        duration_sec=1.5,
        sample_rate=44100,
        channels=2,
        sample_width=2,
    )
    mp3_path = index_runtime / "bgm.mp3"
    ffmpeg = resolve_ffmpeg_tool("ffmpeg").path
    real_mp3 = False
    if ffmpeg:
        encoded = subprocess.run(
            [
                ffmpeg,
                "-y",
                "-v",
                "error",
                "-i",
                str(wav_path),
                "-c:a",
                "libmp3lame",
                "-b:a",
                "128k",
                str(mp3_path),
            ],
            capture_output=True,
            timeout=20,
            check=False,
        )
        real_mp3 = encoded.returncode == 0 and mp3_path.is_file()

    if not real_mp3:
        mp3_path.write_bytes(b"ID3-mock-mp3-payload")
        fake_ffprobe_output = json.dumps(
            {
                "streams": [
                    {
                        "codec_name": "mp3",
                        "duration": "2.345000",
                        "sample_rate": "48000",
                        "channels": 2,
                        "bit_rate": "192000",
                    }
                ],
                "format": {"duration": "2.345000", "format_name": "mp3"},
            }
        ).encode("utf-8")
        monkeypatch.setattr(
            media_probe,
            "resolve_ffmpeg_tool",
            lambda _name: SimpleNamespace(path="ffprobe"),
        )
        monkeypatch.setattr(
            media_probe.subprocess,
            "run",
            lambda *_a, **_kw: SimpleNamespace(
                returncode=0, stdout=fake_ffprobe_output, stderr=b""
            ),
        )

    with TestClient(create_app()) as client:
        final = _submit(client, "qin-787-ac2-audio", hash_files=False)
        assert final["status"] == "succeeded", final
        assert final["result"]["enrich"]["failed"] == 0

    assets = _assets_by_name()
    wav_asset = assets["voice.wav"]
    assert math.isclose(wav_asset["duration"], 1.5, abs_tol=0.01)
    assert wav_asset["codec"] == "pcm_s16le"
    wav_meta = wav_asset["metadata"]["audio_metadata"]
    assert wav_meta["status"] == "complete"
    assert wav_meta["sample_rate"] == 44100
    assert wav_meta["channels"] == 2
    assert wav_meta["metadata_source"] == "wav_header"

    mp3_asset = assets["bgm.mp3"]
    assert mp3_asset["codec"] == "mp3"
    assert mp3_asset["duration"] > 0
    mp3_meta = mp3_asset["metadata"]["audio_metadata"]
    assert mp3_meta["status"] == "complete"
    assert mp3_meta["metadata_source"] == "ffprobe"

    if real_mp3:
        for audio_name, path in (("voice.wav", wav_path), ("bgm.mp3", mp3_path)):
            probed = _ffprobe_json(path, "a:0")
            if probed and probed.get("streams"):
                stream = probed["streams"][0]
                expected_duration = float(
                    stream.get("duration") or probed["format"]["duration"]
                )
                assert math.isclose(
                    assets[audio_name]["duration"], expected_duration, abs_tol=0.05
                )
                assert assets[audio_name]["codec"] == stream["codec_name"].lower()


def test_ac3_corrupt_image_and_audio_degrade_gracefully(index_runtime: Path):
    """AC3：损坏图片与损坏音频优雅降级，不阻断 enrich 任务，也不污染健康资产。"""
    _make_image(index_runtime / "healthy.png", (320, 180), "PNG")
    _make_wav(index_runtime / "healthy.wav", duration_sec=1.0)
    (index_runtime / "corrupt.png").write_bytes(b"not-a-valid-png-header")
    (index_runtime / "truncated.jpg").write_bytes(b"\xff\xd8\xff\xe0\x00\x04")
    (index_runtime / "empty.webp").write_bytes(b"")
    (index_runtime / "corrupt.wav").write_bytes(b"NOT_RIFF_DATA")
    (index_runtime / "corrupt.mp3").write_bytes(b"corrupt-audio-bytes")

    with TestClient(create_app()) as client:
        final = _submit(client, "qin-787-ac3-corrupt", hash_files=False)
        assert final["status"] == "succeeded", final
        assert final["result"]["enrich"]["failed"] == 0

    assets = _assets_by_name()
    assert assets["healthy.png"]["width"] == 320
    assert assets["healthy.png"]["height"] == 180
    assert math.isclose(assets["healthy.wav"]["duration"], 1.0, abs_tol=0.01)
    assert assets["healthy.wav"]["codec"] == "pcm_s16le"

    for bad_img in ("corrupt.png", "truncated.jpg", "empty.webp"):
        asset = assets[bad_img]
        assert asset.get("width") is None
        assert asset.get("height") is None
        meta = asset["metadata"]["image_metadata"]
        assert meta["status"] == "unavailable"
        assert meta.get("reason_code")

    for bad_audio in ("corrupt.wav", "corrupt.mp3"):
        asset = assets[bad_audio]
        assert asset.get("duration") is None
        assert asset.get("codec") is None
        meta = asset["metadata"]["audio_metadata"]
        assert meta["status"] == "unavailable"
        assert meta.get("reason_code")


def test_ac3_missing_ffprobe_degrades_with_explicit_reason_code(
    tmp_path: Path, monkeypatch
):
    """缺失 ffprobe 时，依赖 ffprobe 的音频/图片格式返回明确降级原因而非抛错。"""
    mp3_path = tmp_path / "track.mp3"
    mp3_path.write_bytes(b"fake-mp3")
    heic_path = tmp_path / "photo.heic"
    heic_path.write_bytes(b"fake-heic")

    monkeypatch.setattr(
        media_probe,
        "resolve_ffmpeg_tool",
        lambda _name: SimpleNamespace(path=None),
    )

    audio_result = media_probe.probe_audio_metadata(mp3_path)
    assert audio_result == {
        "status": "unavailable",
        "reason_code": "FFPROBE_NOT_AVAILABLE",
    }
    image_result = media_probe.probe_image_metadata(heic_path)
    assert image_result == {
        "status": "unavailable",
        "reason_code": "FFPROBE_NOT_AVAILABLE",
    }


def test_incremental_skip_and_version_change_reprobe(index_runtime: Path, monkeypatch):
    """未变图片/音频二次 reindex 直接跳过（零磁盘重探）；文件变更后自动失效重探。"""
    img_path = _make_image(index_runtime / "cover.png", (640, 360), "PNG")
    wav_path = _make_wav(index_runtime / "cue.wav", duration_sec=1.0)

    calls = {"image": 0, "audio": 0}
    orig_img = media_probe.probe_image_metadata
    orig_audio = media_probe.probe_audio_metadata

    def tracked_img(path: Path):
        calls["image"] += 1
        return orig_img(path)

    def tracked_audio(path: Path):
        calls["audio"] += 1
        return orig_audio(path)

    monkeypatch.setattr(media_probe, "probe_image_metadata", tracked_img)
    monkeypatch.setattr(media_probe, "probe_audio_metadata", tracked_audio)

    with TestClient(create_app()) as client:
        first = _submit(client, "qin-787-inc-1", hash_files=False)
        assert first["status"] == "succeeded", first
        assert calls == {"image": 1, "audio": 1}

        second = _submit(client, "qin-787-inc-2", hash_files=False)
        assert second["status"] == "succeeded", second
        assert calls == {"image": 1, "audio": 1}, "未变更文件二次入库不应重读探测"
        assets = _assets_by_name()
        assert assets["cover.png"]["width"] == 640
        assert math.isclose(assets["cue.wav"]["duration"], 1.0, abs_tol=0.01)

        # 改写文件内容（尺寸与时长均变化）
        _make_image(img_path, (1024, 768), "PNG")
        _make_wav(wav_path, duration_sec=2.0)

        third = _submit(client, "qin-787-inc-3", hash_files=False)
        assert third["status"] == "succeeded", third
        assert calls == {"image": 2, "audio": 2}
        refreshed = _assets_by_name()
        assert refreshed["cover.png"]["width"] == 1024
        assert refreshed["cover.png"]["height"] == 768
        assert math.isclose(refreshed["cue.wav"]["duration"], 2.0, abs_tol=0.01)
