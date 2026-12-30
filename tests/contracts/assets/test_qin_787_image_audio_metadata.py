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
import struct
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
    completed = subprocess.run(  # noqa: S603  # 测试以参数列表调用本地隔离进程，不启用 shell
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
        encoded = subprocess.run(  # noqa: S603  # 测试以参数列表调用本地隔离进程，不启用 shell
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


def test_r1_b1_malformed_jpeg_sof_never_persists_garbage_dimensions(
    index_runtime: Path,
):
    """R1-B1：伪造/截断/非法精度 JPEG SOF 段绝不写入乱码假尺寸，交由回退链路或降级为 null。"""
    base_jpg = index_runtime / "_base_valid.jpg"
    _make_image(base_jpg, (640, 360), "JPEG")
    valid_bytes = base_jpg.read_bytes()
    base_jpg.unlink()

    # 1) 在 SOI 后注入长度不足 11 的伪 SOF1 段（FF C9 00 08 ABCDEF）+ 真实 640x360 主图
    bad_c9_path = index_runtime / "bad_c9.jpg"
    bad_c9_path.write_bytes(
        valid_bytes[:2] + b"\xff\xc9\x00\x08ABCDEF" + valid_bytes[2:]
    )
    # 2) seg_len=5 的截断 SOF0，紧跟 FF E0，绝不可跨段误读相邻 marker 字节
    (index_runtime / "short_sof.jpg").write_bytes(
        b"\xff\xd8\xff\xc0\x00\x05\x08\x01\x02\xff\xe0\x00\x10JFIF\x00\x01\x01"
    )
    # 3) 合法长度但非法采样精度（0x41=65）的伪 SOF0
    (index_runtime / "bad_precision.jpg").write_bytes(
        b"\xff\xd8\xff\xc0\x00\x0b\x41\x02\x80\x01\x68\x01\x01\x11\x00\xff\xd9"
    )
    # 4) seg_len=17（满足 >=11 且 (seg_len-8)%3==0）但载荷 Nf=1（与 seg_len!=8+3*Nf 矛盾）
    nf_mismatch_path = index_runtime / "nf_mismatch.jpg"
    nf_mismatch_path.write_bytes(
        valid_bytes[:2]
        + b"\xff\xc0\x00\x11\x08\x03\xe7\x03\x78\x01\x01\x11\x00\x02\x11\x00\x03\x11\x00"
        + valid_bytes[2:]
    )

    assert media_probe._parse_jpeg_dimensions(bad_c9_path) is None
    assert media_probe._parse_jpeg_dimensions(index_runtime / "short_sof.jpg") is None
    assert (
        media_probe._parse_jpeg_dimensions(index_runtime / "bad_precision.jpg") is None
    )
    assert media_probe._parse_jpeg_dimensions(nf_mismatch_path) is None

    with TestClient(create_app()) as client:
        final = _submit(client, "qin-787-r1-b1-jpeg-sof", hash_files=False)
        assert final["status"] == "succeeded", final
        assert final["result"]["enrich"]["failed"] == 0

    assets = _assets_by_name()
    ffprobe_available = media_probe.resolve_ffmpeg_tool("ffprobe").path is not None
    bad_c9_asset = assets["bad_c9.jpg"]
    if ffprobe_available:
        assert bad_c9_asset["width"] == 640
        assert bad_c9_asset["height"] == 360
        assert bad_c9_asset["metadata"]["image_metadata"]["status"] == "complete"
    else:
        assert bad_c9_asset.get("width") is None
        assert bad_c9_asset.get("height") is None
        assert bad_c9_asset["metadata"]["image_metadata"]["status"] == "unavailable"

    for broken_name in ("short_sof.jpg", "bad_precision.jpg"):
        broken_asset = assets[broken_name]
        assert broken_asset.get("width") is None
        assert broken_asset.get("height") is None
        assert broken_asset["metadata"]["image_metadata"]["status"] == "unavailable"

    nf_asset = assets["nf_mismatch.jpg"]
    assert (nf_asset.get("width"), nf_asset.get("height")) != (888, 999)
    if nf_asset["metadata"]["image_metadata"]["status"] == "complete":
        assert (nf_asset["width"], nf_asset["height"]) == (640, 360)


def test_r1_b2_incomplete_audio_probe_never_complete_and_heals_on_reindex(
    index_runtime: Path, monkeypatch
):
    """R1-B2：ffprobe 缺 duration 或缺 codec 时不标 complete，且后续常规增量 reindex 自动补齐。"""
    mp3_path = index_runtime / "heal.mp3"
    mp3_path.write_bytes(b"ID3" + b"\x00" * 64)

    probe_mode = {"state": "no_duration"}
    audio_calls = []
    orig_probe_audio = media_probe.probe_audio_metadata

    def fake_ffprobe_run(cmd, **_kwargs):
        if probe_mode["state"] == "empty":
            payload = {"streams": [{"codec_type": "audio"}], "format": {}}
        elif probe_mode["state"] == "no_duration":
            payload = {
                "streams": [
                    {
                        "codec_type": "audio",
                        "codec_name": "mp3",
                        "sample_rate": "44100",
                        "channels": 2,
                    }
                ],
                "format": {"format_name": "mp3"},
            }
        else:
            payload = {
                "streams": [
                    {
                        "codec_type": "audio",
                        "codec_name": "mp3",
                        "duration": "1.500000",
                        "sample_rate": "44100",
                        "channels": 2,
                        "bit_rate": "128000",
                    }
                ],
                "format": {"duration": "1.500000", "format_name": "mp3"},
            }
        return SimpleNamespace(
            returncode=0,
            stdout=json.dumps(payload).encode("utf-8"),
            stderr=b"",
        )

    def tracked_probe_audio(path: Path):
        audio_calls.append(path.name)
        return orig_probe_audio(path)

    monkeypatch.setattr(
        media_probe,
        "resolve_ffmpeg_tool",
        lambda _name: SimpleNamespace(path="ffprobe"),
    )
    monkeypatch.setattr(media_probe.subprocess, "run", fake_ffprobe_run)
    monkeypatch.setattr(media_probe, "probe_audio_metadata", tracked_probe_audio)

    # 1) 缺 duration 或全缺时，probe_audio_metadata 绝不返回 complete
    probe_mode["state"] = "empty"
    assert media_probe.probe_audio_metadata(mp3_path)["status"] == "unavailable"
    probe_mode["state"] = "no_duration"
    assert media_probe.probe_audio_metadata(mp3_path)["status"] == "unavailable"
    audio_calls.clear()

    with TestClient(create_app()) as client:
        # 2) 首轮 reindex 遇到缺 duration 响应 -> 优雅降级为 unavailable，顶层 duration 为 null
        first = _submit(client, "qin-787-r1-b2-1", hash_files=False)
        assert first["status"] == "succeeded", first
        assert audio_calls == ["heal.mp3"]
        asset_1 = _assets_by_name()["heal.mp3"]
        assert asset_1.get("duration") is None
        assert asset_1["metadata"]["audio_metadata"]["status"] == "unavailable"

        # 3) 恢复完整 ffprobe 后，未改文件发起常规增量 reindex -> 自动重探并补齐 duration
        audio_calls.clear()
        probe_mode["state"] = "healthy"
        second = _submit(client, "qin-787-r1-b2-2", hash_files=False)
        assert second["status"] == "succeeded", second
        assert audio_calls == ["heal.mp3"]
        asset_2 = _assets_by_name()["heal.mp3"]
        assert math.isclose(asset_2["duration"], 1.5, abs_tol=0.01)
        assert asset_2["codec"] == "mp3"
        assert asset_2["metadata"]["audio_metadata"]["status"] == "complete"

        # 4) 即使历史记录存在 status="complete" 但缺 duration 的残缺态，增量也不跳过并自愈
        def _corrupt_legacy_complete(data):
            for rec in data["assets"].values():
                if rec.get("name") == "heal.mp3":
                    rec.pop("duration", None)
                    rec["metadata"]["audio_metadata"].pop("duration_sec", None)

        repo.state().mutate(_corrupt_legacy_complete)
        audio_calls.clear()
        third = _submit(client, "qin-787-r1-b2-3", hash_files=False)
        assert third["status"] == "succeeded", third
        assert audio_calls == ["heal.mp3"]
        asset_3 = _assets_by_name()["heal.mp3"]
        assert math.isclose(asset_3["duration"], 1.5, abs_tol=0.01)
        assert asset_3["metadata"]["audio_metadata"]["status"] == "complete"


def test_r1_b3_corrupt_large_jpeg_respects_max_scan_bytes_budget(
    tmp_path: Path, monkeypatch
):
    """R1-B3：超大损坏 JPEG 的头扫描必须严格受 _JPEG_MAX_SCAN_BYTES 约束，禁止全文件读取。"""
    limit = media_probe._JPEG_MAX_SCAN_BYTES
    zero_pad_jpg = tmp_path / "huge_zero_pad.jpg"
    zero_pad_jpg.write_bytes(b"\xff\xd8" + b"\x00" * (limit + 2 * 1024 * 1024))
    ff_pad_jpg = tmp_path / "huge_ff_pad.jpg"
    ff_pad_jpg.write_bytes(b"\xff\xd8" + b"\xff" * (limit + 1024 * 1024))

    orig_open = Path.open

    def _measure_reads(target: Path) -> tuple[tuple[int, int] | None, int]:
        counter = {"bytes": 0}

        class _CountingFile:
            def __init__(self, inner):
                self._inner = inner

            def read(self, size=-1):
                data = self._inner.read(size)
                counter["bytes"] += len(data)
                return data

            def seek(self, *args, **kwargs):
                return self._inner.seek(*args, **kwargs)

            def tell(self):
                return self._inner.tell()

            def __enter__(self):
                self._inner.__enter__()
                return self

            def __exit__(self, *args):
                return self._inner.__exit__(*args)

        def counting_open(self, *args, **kwargs):
            handle = orig_open(self, *args, **kwargs)
            if self == target:
                return _CountingFile(handle)
            return handle

        monkeypatch.setattr(Path, "open", counting_open)
        try:
            dims = media_probe._parse_jpeg_dimensions(target)
        finally:
            monkeypatch.setattr(Path, "open", orig_open)
        return dims, counter["bytes"]

    dims_zero, read_zero = _measure_reads(zero_pad_jpg)
    assert dims_zero is None
    assert read_zero <= limit, f"读取字节数 {read_zero} 超过上限 {limit}"

    dims_ff, read_ff = _measure_reads(ff_pad_jpg)
    assert dims_ff is None
    assert read_ff <= limit, f"读取字节数 {read_ff} 超过上限 {limit}"


def test_r2_n1_wav_header_consistency_and_zero_payload_truncation(
    index_runtime: Path, monkeypatch
):
    """R2-N1：WAV fmt 头部 byte_rate/block_align 自相矛盾或 0 字节载荷截断绝不伪标 complete。"""
    base_wav = index_runtime / "_base_2s.wav"
    _make_wav(base_wav, duration_sec=2.0, sample_rate=44100, channels=2)
    valid_wav = bytearray(base_wav.read_bytes())
    base_wav.unlink()

    # 1) byte_rate 被篡改为 100（与 sample_rate*channels*bits/8=176400 矛盾），但载荷完整 2.0s
    br_tiny_bytes = bytearray(valid_wav)
    br_tiny_bytes[28:32] = struct.pack("<I", 100)
    br_tiny_path = index_runtime / "br_tiny.wav"
    br_tiny_path.write_bytes(bytes(br_tiny_bytes))

    # 2) 标准 44 字节头在 data 块头末尾截断（0 字节实际音频载荷，头声明 2.0s）
    zero_payload_path = index_runtime / "zero_payload.wav"
    zero_payload_path.write_bytes(bytes(valid_wav[:44]))

    # 3) fmt 后插入 12 字节 LIST chunk 再在 data 块头末尾截断（56 字节，非固定偏移）
    list_chunk = b"LIST" + struct.pack("<I", 4) + b"INFO"
    list_zero_bytes = bytearray(valid_wav[:36]) + list_chunk + bytearray(valid_wav[36:44])
    list_zero_bytes[4:8] = struct.pack("<I", len(list_zero_bytes) - 8)
    list_zero_path = index_runtime / "list_zero_payload.wav"
    list_zero_path.write_bytes(bytes(list_zero_bytes))

    assert media_probe._parse_wav_header(br_tiny_path) is None
    assert media_probe._parse_wav_header(zero_payload_path) is None
    assert media_probe._parse_wav_header(list_zero_path) is None

    audio_calls = []
    orig_probe_audio = media_probe.probe_audio_metadata

    def tracked_probe_audio(path: Path):
        audio_calls.append(path.name)
        return orig_probe_audio(path)

    monkeypatch.setattr(media_probe, "probe_audio_metadata", tracked_probe_audio)

    with TestClient(create_app()) as client:
        first = _submit(client, "qin-787-r2-n1-1", hash_files=False)
        assert first["status"] == "succeeded", first
        assert first["result"]["enrich"]["failed"] == 0

        assets = _assets_by_name()
        ffprobe_available = media_probe.resolve_ffmpeg_tool("ffprobe").path is not None
        br_asset = assets["br_tiny.wav"]
        if ffprobe_available:
            assert math.isclose(br_asset["duration"], 2.0, abs_tol=0.05)
            assert br_asset["codec"] == "pcm_s16le"
            assert br_asset["metadata"]["audio_metadata"]["status"] == "complete"
        else:
            assert br_asset.get("duration") is None
            assert br_asset["metadata"]["audio_metadata"]["status"] == "unavailable"

        for zero_name in ("zero_payload.wav", "list_zero_payload.wav"):
            zero_asset = assets[zero_name]
            assert zero_asset.get("duration") is None
            assert zero_asset["metadata"]["audio_metadata"]["status"] == "unavailable"
            assert zero_asset["metadata"]["audio_metadata"].get("reason_code")

        # 降级为 unavailable 的 0 载荷样本后续常规增量不会以假 complete 永久跳过；
        # 修复文件内容后常规 reindex 能正常重探并写入真实 2.0s 时长。
        audio_calls.clear()
        zero_payload_path.write_bytes(bytes(valid_wav))
        second = _submit(client, "qin-787-r2-n1-2", hash_files=False)
        assert second["status"] == "succeeded", second
        assert "zero_payload.wav" in audio_calls
        healed = _assets_by_name()["zero_payload.wav"]
        assert math.isclose(healed["duration"], 2.0, abs_tol=0.01)
        assert healed["codec"] == "pcm_s16le"
        assert healed["metadata"]["audio_metadata"]["status"] == "complete"
