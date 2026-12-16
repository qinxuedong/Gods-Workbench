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

"""QIN-716：全库入库吞吐优化（CLIP 镜头向量批量推理 + 视频切镜并发/硬解回退）。

票面 AC：
- AC1：embedder 图像/镜头帧批量推理（可配 batch_size、显存安全、与单帧余弦
  相似度 ≥ 0.9999），镜头向量调用点接入批量并保留单帧失败隔离；
- AC2：视频切镜/抽帧支持受控可配置并发（默认保守 1，环境变量可调 1..4）
  与可选硬件解码回退软解；
- AC3：不破坏 cancel/retry、Pass 2 幂等跳过与零静默丢弃，补齐单测与基准对比。
"""

from __future__ import annotations

import contextlib
import math
import subprocess
import threading
import time
from io import BytesIO
from pathlib import Path
from typing import Any

import pytest
from fastapi.testclient import TestClient
from PIL import Image

from gw.api.app import create_app
from gw.asset_registry import embedder as embedder_mod
from gw.asset_registry import index_jobs as jobs
from gw.asset_registry import repository as repo
from gw.asset_registry.embedder import (
    DEFAULT_MODEL_ID,
    LocalMultimodalEmbedder,
    _TransformersBackend,
)
from gw.core.errors import CleanroomException
from gw.media import scene_detector

BASE = "/api/asset-registry"
AUTH = {"Authorization": "Bearer qin716-owner", "X-User-Role": "editor"}
VIDEO_PAYLOAD = (
    {
        "video_segments": [{"start_sec": 0.0, "end_sec": 1.0}],
        "video_metadata": {
            "scene_detection_status": "complete",
            "keyframe_status": "pending",
            "duration_sec": 1.0,
        },
    },
    1.0,
)


# ----------------------------------------------------------------------
# 轻量后端替身（不依赖 torch / transformers 安装）
# ----------------------------------------------------------------------


class _FakeImage:
    def __init__(self, tag: int, size: tuple[int, int] = (4, 4)) -> None:
        self.tag = tag
        self.size = size


class _FakeRow:
    """单行特征：支持 ``features[0].detach().to(...).tolist()``。"""

    def __init__(self, row: list[float]) -> None:
        self._row = row

    def detach(self) -> _FakeRow:
        return self

    def to(self, **_kwargs: Any) -> _FakeRow:
        return self

    def tolist(self) -> list[float]:
        return list(self._row)


class _FakeVector:
    """同时支持 ``features[0]``（单帧）与 ``features.tolist()``（批量）。"""

    def __init__(self, rows: list[list[float]]) -> None:
        self._rows = rows

    def __getitem__(self, index: int) -> _FakeRow:
        return _FakeRow(self._rows[index])

    def detach(self) -> _FakeVector:
        return self

    def to(self, **_kwargs: Any) -> _FakeVector:
        return self

    def tolist(self) -> list[list[float]]:
        return [list(row) for row in self._rows]


def _fake_vector(tag: int) -> list[float]:
    return [float(tag + 1), float(tag + 2), 1.0] + [0.0] * 509


class _FakeTensor:
    def __init__(self, images: list[_FakeImage]) -> None:
        self.images = list(images)

    def to(self, _device: str) -> _FakeTensor:
        return self


class _FakeProcessor:
    def __init__(self) -> None:
        self.calls: list[int] = []

    def __call__(self, images: Any = None, return_tensors: Any = None, **_kwargs: Any):
        items = list(images) if isinstance(images, list) else [images]
        self.calls.append(len(items))
        return {"pixel_values": _FakeTensor(items)}


class _FakeClipModel:
    def __init__(self, record: list[int], fail_over: Any = None) -> None:
        self.config = object()
        self.record = record
        self.fail_over = fail_over

    def get_image_features(self, **batch: Any) -> _FakeVector:
        images = batch["pixel_values"].images
        self.record.append(len(images))
        if self.fail_over is not None and self.fail_over(len(images)):
            raise RuntimeError("CUDA out of memory. Tried to allocate 2.00 GiB")
        rows = [_fake_vector(image.tag) for image in images]
        return _FakeVector(rows)


class _FakeCuda:
    def __init__(self) -> None:
        self.empty_cache_calls = 0

    def is_available(self) -> bool:
        return True

    def empty_cache(self) -> None:
        self.empty_cache_calls += 1


class _FakeTorch:
    float32 = "float32"

    def __init__(self) -> None:
        self.cuda = _FakeCuda()

    def inference_mode(self):
        return contextlib.nullcontext()


def _backend(
    record: list[int] | None = None,
    *,
    fail_over: Any = None,
    processor: _FakeProcessor | None = None,
    torch: _FakeTorch | None = None,
) -> _TransformersBackend:
    return _TransformersBackend(
        model_id=DEFAULT_MODEL_ID,
        model_version="qin716-test-commit",
        device="cpu",
        processor=processor or _FakeProcessor(),
        model=_FakeClipModel(record if record is not None else [], fail_over),
        torch=torch or _FakeTorch(),
    )


def _cosine(left: list[float], right: list[float]) -> float:
    dot = sum(a * b for a, b in zip(left, right, strict=True))
    return dot / (math.hypot(*left) * math.hypot(*right))


# ----------------------------------------------------------------------
# AC1：批量推理
# ----------------------------------------------------------------------


def test_ac1_transformers_batch_matches_single_and_groups_sizes():
    """同尺寸分组批量编码，输出与单帧逐元素一致（余弦相似度 ≥ 0.9999）。"""
    record: list[int] = []
    processor = _FakeProcessor()
    backend = _backend(record, processor=processor)
    images = [
        _FakeImage(1),
        _FakeImage(2),
        _FakeImage(3, (8, 8)),
        _FakeImage(4),
    ]

    batched = backend.encode_images(images, batch_size=2)
    # (4,4) 组 [1,2,4] 分 2+1 两次； (8,8) 组 [3] 单独一次，不混批避免 padding。
    assert record == [2, 1, 1]
    assert processor.calls == [2, 1, 1]

    singles = [backend.encode_image(image) for image in images]
    assert len(batched) == len(singles) == 4
    for left, right in zip(batched, singles, strict=True):
        assert _cosine(left, right) >= 0.9999
        assert left == right


def test_ac1_local_embedder_batch_normalizes_and_preserves_order():
    record: list[int] = []
    embedder = LocalMultimodalEmbedder(
        DEFAULT_MODEL_ID, backend=_backend(record), batch_size=2
    )
    images = [_FakeImage(index) for index in range(5)]

    vectors = embedder.encode_images(images)
    assert record == [2, 2, 1]
    singles = [embedder.encode_image(image) for image in images]
    assert vectors == singles
    assert all(math.isclose(sum(v * v for v in vec), 1.0, rel_tol=1e-9) for vec in vectors)


def test_ac1_batch_size_env_and_validation(monkeypatch):
    monkeypatch.setenv("GW_EMBEDDING_BATCH_SIZE", "3")
    assert embedder_mod.resolve_image_batch_size() == 3
    monkeypatch.setenv("GW_EMBEDDING_BATCH_SIZE", "999")
    assert (
        embedder_mod.resolve_image_batch_size()
        == embedder_mod.EMBEDDING_BATCH_SIZE_DEFAULT
    )
    monkeypatch.setenv("GW_EMBEDDING_BATCH_SIZE", "bad")
    assert (
        embedder_mod.resolve_image_batch_size()
        == embedder_mod.EMBEDDING_BATCH_SIZE_DEFAULT
    )
    monkeypatch.delenv("GW_EMBEDDING_BATCH_SIZE", raising=False)
    assert (
        embedder_mod.resolve_image_batch_size()
        == embedder_mod.EMBEDDING_BATCH_SIZE_DEFAULT
    )
    with pytest.raises(ValueError):
        embedder_mod.resolve_image_batch_size(0)
    with pytest.raises(ValueError):
        LocalMultimodalEmbedder(DEFAULT_MODEL_ID, backend=_backend(), batch_size=0)

    record: list[int] = []
    embedder = LocalMultimodalEmbedder(DEFAULT_MODEL_ID, backend=_backend(record))
    monkeypatch.setenv("GW_EMBEDDING_BATCH_SIZE", "4")
    embedder.encode_images([_FakeImage(index) for index in range(9)])
    assert record == [4, 4, 1]


def test_ac1_cuda_oom_splits_batch_and_raises_when_single_still_oom():
    torch = _FakeTorch()
    record: list[int] = []
    backend = _backend(record, fail_over=lambda size: size > 1, torch=torch)
    images = [_FakeImage(index) for index in range(4)]

    vectors = backend.encode_images(images, batch_size=4)

    assert torch.cuda.empty_cache_calls >= 1
    assert record[0] == 4 and max(record) == 4
    expected = [_fake_vector(index) for index in range(4)]
    assert vectors == expected
    single_fail = _backend([], fail_over=lambda _size: True, torch=_FakeTorch())
    with pytest.raises(RuntimeError, match="out of memory"):
        single_fail.encode_images([_FakeImage(0)], batch_size=2)


def test_ac1_single_frame_backend_fallback_and_input_validation():
    class _LegacyBackend:
        model_version = "legacy-v1"

        def __init__(self) -> None:
            self.calls = 0

        def encode_text(self, _text: str) -> list[float]:
            return [1.0, 0.0]

        def encode_image(self, image: _FakeImage) -> list[float]:
            self.calls += 1
            return [float(image.tag + 1), 1.0] + [0.0] * 510

    legacy = _LegacyBackend()
    embedder = LocalMultimodalEmbedder(DEFAULT_MODEL_ID, backend=legacy)
    vectors = embedder.encode_images([_FakeImage(0), _FakeImage(1)])
    assert legacy.calls == 2
    assert len(vectors) == 2
    assert embedder.encode_images([]) == []
    with pytest.raises(ValueError):
        embedder.encode_images([None])
    with pytest.raises(ValueError):
        embedder.encode_images("not-a-sequence")

    class _ShortBatchBackend(_LegacyBackend):
        def encode_images(self, _images: Any, _batch_size: int) -> list[list[float]]:
            return [[1.0, 0.0] + [0.0] * 510]

    short = LocalMultimodalEmbedder(DEFAULT_MODEL_ID, backend=_ShortBatchBackend())
    with pytest.raises(RuntimeError, match="返回数量"):
        short.encode_images([_FakeImage(0), _FakeImage(1)])


def _png_bytes(color: tuple[int, int, int]) -> bytes:
    buffer = BytesIO()
    Image.new("RGB", (4, 4), color).save(buffer, format="PNG")
    return buffer.getvalue()


class _ShotEngine:
    vector_enabled = True

    def __init__(self) -> None:
        self.samples: dict[tuple[int, str], list[dict[str, Any]]] = {}
        self.model_switches: list[dict[str, Any]] = []

    def switch_embedding_model(self, **kwargs: Any) -> None:
        self.model_switches.append(kwargs)

    def replace_shot_embeddings(
        self, *, asset_id: str, shot_index: int, content_hash: str, samples: list[dict]
    ) -> bool:
        self.samples[(shot_index, content_hash)] = samples
        return True


class _BatchEmbedder:
    model_id = embedder_mod.DEFAULT_MODEL_ID
    model_version = "qin716-batch-v1"
    batch_size = 8

    def __init__(self) -> None:
        self.batch_calls: list[int] = []
        self.single_calls = 0

    def encode_images(
        self, frames: list[Any], batch_size: int | None = None
    ) -> list[list[float]]:
        self.batch_calls.append(len(frames))
        return [[float(index + 1), 1.0] for index in range(len(frames))]

    def encode_image(self, _frame: Any) -> list[float]:
        self.single_calls += 1
        raise AssertionError("批量可用时不应逐帧调用 encode_image")


def _video_asset() -> dict[str, Any]:
    return {
        "asset_id": "ast_qin716",
        "root_id": "root-qin716",
        "metadata": {
            "video_segments": [
                {"start_sec": 0.0, "end_sec": 4.0},
                {"start_sec": 4.0, "end_sec": 8.0},
            ]
        },
    }


def _shot_frame_map() -> dict[float, bytes]:
    colors = [
        (255, 0, 0),
        (0, 255, 0),
        (0, 0, 255),
        (255, 255, 0),
        (0, 255, 255),
        (255, 0, 255),
    ]
    seconds = [0.8, 2.0, 3.2, 4.8, 6.0, 7.2]
    return {second: _png_bytes(color) for second, color in zip(seconds, colors, strict=True)}


def test_ac1_shot_vectors_use_batch_encoder_across_shots(monkeypatch):
    """镜头帧批量编码：两镜头 6 帧合并为一次批量调用，样本顺序与单帧一致。"""
    frames = _shot_frame_map()
    monkeypatch.setattr(repo, "_asset_local_video_path", lambda _asset: Path("video.mp4"))
    engine = _ShotEngine()
    embedder = _BatchEmbedder()

    result = repo.refresh_asset_shot_vectors(
        engine,
        _video_asset(),
        embedder=embedder,
        frame_decoder=lambda _source, sample_sec: frames[round(sample_sec, 1)],
    )

    assert result == {"shots": 2, "frames": 6, "failed": 0}
    assert embedder.batch_calls == [6]
    assert embedder.single_calls == 0
    assert len(engine.model_switches) == 1
    first, second = list(engine.samples.values())
    assert [sample["sample_index"] for sample in first] == [0, 1, 2]
    assert [sample["sample_sec"] for sample in first] == [0.8, 2.0, 3.2]
    assert [sample["sample_index"] for sample in second] == [0, 1, 2]
    assert [sample["sample_sec"] for sample in second] == [4.8, 6.0, 7.2]


def test_ac1_shot_vectors_fall_back_per_frame_when_batch_fails(monkeypatch):
    class _FlakyBatchEmbedder(_BatchEmbedder):
        def encode_images(
            self, frames: list[Any], batch_size: int | None = None
        ) -> list[list[float]]:
            self.batch_calls.append(len(frames))
            raise RuntimeError("batch boom")

        def encode_image(self, _frame: Any) -> list[float]:
            self.single_calls += 1
            return [float(self.single_calls), 1.0]

    frames = _shot_frame_map()
    monkeypatch.setattr(repo, "_asset_local_video_path", lambda _asset: Path("video.mp4"))
    engine = _ShotEngine()
    embedder = _FlakyBatchEmbedder()

    result = repo.refresh_asset_shot_vectors(
        engine,
        _video_asset(),
        embedder=embedder,
        frame_decoder=lambda _source, sample_sec: frames[round(sample_sec, 1)],
    )

    assert result == {"shots": 2, "frames": 6, "failed": 0}
    assert embedder.batch_calls == [6]
    assert embedder.single_calls == 6


# ----------------------------------------------------------------------
# AC2：视频切镜/抽帧并发与硬解回退
# ----------------------------------------------------------------------


@pytest.fixture()
def index_runtime(tmp_path, monkeypatch):
    root = tmp_path / "sources"
    root.mkdir()
    monkeypatch.setenv("GW_ALLOWED_ROOTS", str(root))
    monkeypatch.delenv("GW_INDEX_ENRICH_CONCURRENCY", raising=False)
    monkeypatch.delenv("GW_INDEX_VIDEO_CONCURRENCY", raising=False)
    monkeypatch.delenv("GW_FFMPEG_HWACCEL", raising=False)
    monkeypatch.delenv("GW_EMBEDDING_BATCH_SIZE", raising=False)
    if jobs._default:
        jobs._default.shutdown()
    jobs._default = None
    yield root
    if jobs._default:
        jobs._default.shutdown()
    jobs._default = None


def _read_job(client: TestClient, job_id: str) -> dict[str, Any]:
    return client.get(f"{BASE}/workspace-jobs/{job_id}", headers=AUTH).json()["job"]


def _wait_job(
    client: TestClient, job_id: str, deadline_seconds: float = 25.0
) -> dict[str, Any]:
    deadline = time.monotonic() + deadline_seconds
    while time.monotonic() < deadline:
        job = _read_job(client, job_id)
        if job["status"] in jobs.TERMINAL:
            return job
        time.sleep(0.02)
    pytest.fail("后台索引任务未及时结束")


def _submit(client: TestClient, key: str, **payload: Any):
    return client.post(
        BASE + "/reindex",
        headers={**AUTH, "Idempotency-Key": key},
        json={"background": True, **payload},
    )


def _assets() -> dict[str, Any]:
    return repo.state().read()["assets"]


def test_ac2_video_concurrency_parsing_bounds(monkeypatch):
    monkeypatch.delenv("GW_INDEX_VIDEO_CONCURRENCY", raising=False)
    assert jobs._enrich_video_concurrency() == 1
    monkeypatch.setenv("GW_INDEX_VIDEO_CONCURRENCY", "3")
    assert jobs._enrich_video_concurrency() == 3
    monkeypatch.setenv("GW_INDEX_VIDEO_CONCURRENCY", "99")
    assert jobs._enrich_video_concurrency() == jobs.ENRICH_VIDEO_CONCURRENCY_MAX
    monkeypatch.setenv("GW_INDEX_VIDEO_CONCURRENCY", "abc")
    assert jobs._enrich_video_concurrency() == 1


def test_ac2_video_channel_parallelism_and_pass2_skip(index_runtime, monkeypatch):
    """环境变量调优后视频通道并发生效，且重复 reindex 仍幂等跳过。"""
    monkeypatch.setenv("GW_INDEX_VIDEO_CONCURRENCY", "2")
    for index in range(4):
        (index_runtime / f"clip-{index}.mp4").write_bytes(b"fake-mp4")

    lock = threading.Lock()
    counter = {"active": 0, "max": 0, "calls": 0}

    def fake_video(_path: Path):
        with lock:
            counter["active"] += 1
            counter["calls"] += 1
            counter["max"] = max(counter["max"], counter["active"])
        try:
            time.sleep(0.1)
            return VIDEO_PAYLOAD
        finally:
            with lock:
                counter["active"] -= 1

    monkeypatch.setattr(jobs, "_video_index_data", fake_video)
    with TestClient(create_app()) as client:
        created = _submit(client, "qin-716-video-concurrency", hash_files=False)
        assert created.status_code == 202, created.text
        final = _wait_job(client, created.json()["job_id"])
        assert final["status"] == "succeeded", final
        assert counter["calls"] == 4
        assert counter["max"] == 2
        assert final["result"]["enrich"]["video_concurrency"] == 2

        repeated = _submit(client, "qin-716-video-pass2", hash_files=False)
        assert repeated.status_code == 202, repeated.text
        final_repeat = _wait_job(client, repeated.json()["job_id"])
    assert final_repeat["status"] == "succeeded", final_repeat
    assert final_repeat["result"]["enrich"]["skipped"] == 4
    assert final_repeat["result"]["enrich"]["video_concurrency"] == 2
    assert counter["calls"] == 4, "Pass 2 不得重复切镜"
    videos = [
        asset for asset in _assets().values() if asset["name"].endswith(".mp4")
    ]
    assert len(videos) == 4
    assert all(
        (asset.get("metadata") or {})
        .get("video_metadata", {})
        .get("scene_detection_status")
        == "complete"
        for asset in videos
    )


def test_ac3_cancel_and_retry_resume_with_concurrent_video_channel(
    index_runtime, monkeypatch
):
    monkeypatch.setenv("GW_INDEX_VIDEO_CONCURRENCY", "2")
    for index in range(2):
        (index_runtime / f"clip-{index}.mp4").write_bytes(b"fake-mp4")
    gate = threading.Event()
    entered = threading.Event()

    def gated_video(_path: Path):
        entered.set()
        assert gate.wait(8), "视频通道未被放行"
        return VIDEO_PAYLOAD

    monkeypatch.setattr(jobs, "_video_index_data", gated_video)
    with TestClient(create_app()) as client:
        created = _submit(client, "qin-716-cancel-retry", hash_files=False)
        assert created.status_code == 202, created.text
        job_id = created.json()["job_id"]
        assert entered.wait(8), "富化未启动"
        running = None
        deadline = time.monotonic() + 8
        while time.monotonic() < deadline:
            job = _read_job(client, job_id)
            if job["status"] == "running" and job.get("enrich"):
                running = job
                break
            time.sleep(0.01)
        assert running is not None, "未采到富化运行态"
        cancelled = client.post(
            f"{BASE}/workspace-jobs/{job_id}/cancel",
            headers=AUTH,
            json={"expected_version": running["version"]},
        )
        assert cancelled.status_code == 200, cancelled.text
        gate.set()
        final = _wait_job(client, job_id)
        assert final["status"] == "cancelled", final
        time.sleep(0.5)
        cancelled_job = _read_job(client, job_id)
        assert cancelled_job["status"] == "cancelled"
        assert len(_assets()) == 2, "取消不得回滚已入库快照条目"
        retried = client.post(
            f"{BASE}/workspace-jobs/{job_id}/retry",
            headers=AUTH,
            json={"expected_version": cancelled_job["version"]},
        )
        assert retried.status_code == 200, retried.text
        resumed = _wait_job(client, job_id)
    assert resumed["status"] == "succeeded", resumed
    assert resumed["result"]["enrich"]["video_concurrency"] == 2
    videos = [
        asset for asset in _assets().values() if asset["name"].endswith(".mp4")
    ]
    assert len(videos) == 2
    assert all(
        (asset.get("metadata") or {})
        .get("video_metadata", {})
        .get("scene_detection_status")
        == "complete"
        for asset in videos
    )


def test_ac2_scene_detector_hwaccel_falls_back_to_software(tmp_path, monkeypatch):
    video = tmp_path / "fixture.mp4"
    video.write_bytes(b"test input")
    calls: list[list[str]] = []

    def fake_run(args, **_kwargs):
        calls.append(list(args))
        if "ffprobe" in args[0]:
            return subprocess.CompletedProcess(
                args,
                0,
                stdout=(
                    '{"streams":[{"codec_name":"h264","width":160,"height":90}],'
                    '"format":{"duration":"2.000000","bit_rate":"1000000"}}'
                ),
                stderr="",
            )
        if "-hwaccel" in args:
            return subprocess.CompletedProcess(args, 1, stdout="", stderr="Unknown decoder")
        return subprocess.CompletedProcess(
            args,
            0,
            stdout="",
            stderr=(
                "[Parsed_showinfo_1] n: 10 pts: 1000 pts_time:1.000000 "
                "fmt:yuv420p s:160x90\n"
            ),
        )

    monkeypatch.setenv("GW_FFMPEG_HWACCEL", "cuda")
    monkeypatch.setattr("shutil.which", lambda name: name)
    monkeypatch.setattr("gw.media.scene_detector.subprocess.run", fake_run)

    scenes = scene_detector.detect_scenes(video)

    assert [scene["end_sec"] for scene in scenes] == [1.0, 2.0]
    ffmpeg_calls = [call for call in calls if "ffmpeg" in call[0]]
    assert len(ffmpeg_calls) == 2
    assert "-hwaccel" in ffmpeg_calls[0]
    assert ffmpeg_calls[0][ffmpeg_calls[0].index("-hwaccel") + 1] == "cuda"
    assert ffmpeg_calls[0].index("-hwaccel") < ffmpeg_calls[0].index("-i")
    assert "-hwaccel" not in ffmpeg_calls[1]


def test_ac2_scene_detector_software_by_default_and_invalid_env(tmp_path, monkeypatch):
    video = tmp_path / "fixture.mp4"
    video.write_bytes(b"test input")
    calls: list[list[str]] = []

    def fake_run(args, **_kwargs):
        calls.append(list(args))
        if "ffprobe" in args[0]:
            return subprocess.CompletedProcess(
                args,
                0,
                stdout=(
                    '{"streams":[{"codec_name":"h264","width":160,"height":90}],'
                    '"format":{"duration":"1.000000","bit_rate":"1000000"}}'
                ),
                stderr="",
            )
        return subprocess.CompletedProcess(args, 0, stdout="", stderr="")

    monkeypatch.setenv("GW_FFMPEG_HWACCEL", "not-a-mode")
    monkeypatch.setattr("shutil.which", lambda name: name)
    monkeypatch.setattr("gw.media.scene_detector.subprocess.run", fake_run)

    scene_detector.detect_scenes(video)

    assert scene_detector.ffmpeg_hwaccel_mode() is None
    ffmpeg_calls = [call for call in calls if "ffmpeg" in call[0]]
    assert len(ffmpeg_calls) == 1
    assert "-hwaccel" not in ffmpeg_calls[0]
    assert scene_detector.ffmpeg_hwaccel_args(["-i", "x"], None) == ["-i", "x"]
    assert scene_detector.ffmpeg_hwaccel_args(["-i", "x"], "cuda") == [
        "-hwaccel",
        "cuda",
        "-i",
        "x",
    ]


def test_ac2_keyframe_decode_hwaccel_falls_back_to_software(tmp_path, monkeypatch):
    from gw.media import keyframe_extractor

    video = tmp_path / "clip.mp4"
    video.write_bytes(b"video")
    png = _png_bytes((10, 20, 30))
    calls: list[list[str]] = []

    def fake_run(args, **_kwargs):
        calls.append(list(args))
        if "-hwaccel" in args:
            return subprocess.CompletedProcess(args, 1, stdout=b"", stderr=b"hw fail")
        return subprocess.CompletedProcess(args, 0, stdout=png, stderr=b"")

    monkeypatch.setenv("GW_FFMPEG_HWACCEL", "d3d11va")
    monkeypatch.setattr("shutil.which", lambda name: name)
    monkeypatch.setattr("gw.media.keyframe_extractor.subprocess.run", fake_run)

    data = keyframe_extractor.decode_keyframe_to_memory(video, 1.5)

    assert data == png
    assert len(calls) == 2
    assert calls[0][calls[0].index("-hwaccel") + 1] == "d3d11va"
    assert calls[0].index("-hwaccel") < calls[0].index("-i")
    assert "-hwaccel" not in calls[1]

    calls.clear()
    monkeypatch.delenv("GW_FFMPEG_HWACCEL", raising=False)
    assert keyframe_extractor.decode_keyframe_to_memory(video, 1.5) == png
    assert len(calls) == 1
    assert "-hwaccel" not in calls[0]


def test_ac2_scene_detector_hwaccel_timeout_falls_back_to_software(
    tmp_path, monkeypatch
):
    video = tmp_path / "fixture.mp4"
    video.write_bytes(b"test input")
    calls: list[list[str]] = []

    def fake_run(args, **_kwargs):
        calls.append(list(args))
        if "ffprobe" in args[0]:
            return subprocess.CompletedProcess(
                args,
                0,
                stdout=(
                    '{"streams":[{"codec_name":"h264","width":160,"height":90}],'
                    '"format":{"duration":"2.000000","bit_rate":"1000000"}}'
                ),
                stderr="",
            )
        if "-hwaccel" in args:
            raise subprocess.TimeoutExpired(args, 1)
        return subprocess.CompletedProcess(
            args,
            0,
            stdout="",
            stderr=(
                "[Parsed_showinfo_1] n: 10 pts: 1000 pts_time:1.000000 "
                "fmt:yuv420p s:160x90\n"
            ),
        )

    monkeypatch.setenv("GW_FFMPEG_HWACCEL", "cuda")
    monkeypatch.setattr("shutil.which", lambda name: name)
    monkeypatch.setattr("gw.media.scene_detector.subprocess.run", fake_run)

    scenes = scene_detector.detect_scenes(video)

    assert [scene["end_sec"] for scene in scenes] == [1.0, 2.0]
    ffmpeg_calls = [call for call in calls if "ffmpeg" in call[0]]
    assert len(ffmpeg_calls) == 2
    assert "-hwaccel" in ffmpeg_calls[0]
    assert "-hwaccel" not in ffmpeg_calls[1]


def test_ac2_keyframe_decode_hwaccel_timeout_falls_back_to_software(
    tmp_path, monkeypatch
):
    from gw.media import keyframe_extractor

    video = tmp_path / "clip.mp4"
    video.write_bytes(b"video")
    png = _png_bytes((10, 20, 30))
    calls: list[list[str]] = []

    def fake_run(args, **_kwargs):
        calls.append(list(args))
        if "-hwaccel" in args:
            raise subprocess.TimeoutExpired(args, 1)
        return subprocess.CompletedProcess(args, 0, stdout=png, stderr=b"")

    monkeypatch.setenv("GW_FFMPEG_HWACCEL", "cuda")
    monkeypatch.setattr("shutil.which", lambda name: name)
    monkeypatch.setattr("gw.media.keyframe_extractor.subprocess.run", fake_run)

    data = keyframe_extractor.decode_keyframe_to_memory(video, 1.5)

    assert data == png
    assert len(calls) == 2
    assert "-hwaccel" in calls[0]
    assert "-hwaccel" not in calls[1]

    calls.clear()

    def always_timeout(args, **_kwargs):
        calls.append(list(args))
        raise subprocess.TimeoutExpired(args, 1)

    monkeypatch.setattr("gw.media.keyframe_extractor.subprocess.run", always_timeout)
    with pytest.raises(CleanroomException) as failed:
        keyframe_extractor.decode_keyframe_to_memory(video, 1.5)
    assert failed.value.code == "MEDIA_PROCESS_FAILED"
    assert len(calls) == 2


def test_ac2_extract_keyframes_hwaccel_partial_failure_retries_clean_stage(
    tmp_path, monkeypatch
):
    from gw.media import keyframe_extractor

    video = tmp_path / "scene.mp4"
    video.write_bytes(b"fixture-not-a-real-mp4")
    output_dir = tmp_path / "keyframes"
    calls: list[list[str]] = []

    def fake_run(args):
        calls.append(list(args))
        pattern = Path(args[-1])
        frames_dir = pattern.parent
        if "-hwaccel" in args:
            frames_dir.mkdir(parents=True, exist_ok=True)
            Image.new("RGB", (64, 64), (200, 0, 0)).save(
                pattern.with_name("scene_001.webp"), format="WEBP"
            )
            return subprocess.CompletedProcess(args, 1, stderr="hw crash")
        existing = sorted(frames_dir.glob("scene_*.webp"))
        assert existing == [], existing
        frames_dir.mkdir(parents=True, exist_ok=True)
        for index in (1, 2):
            Image.new("RGB", (64, 64), (0, 40 * index, 0)).save(
                pattern.with_name(f"scene_{index:03d}.webp"), format="WEBP"
            )
        return subprocess.CompletedProcess(args, 0, stderr="")

    monkeypatch.setenv("GW_FFMPEG_HWACCEL", "cuda")
    monkeypatch.setattr(keyframe_extractor, "_tool", lambda _name: "ffmpeg-test-double")
    monkeypatch.setattr(keyframe_extractor, "_run", fake_run)

    result = keyframe_extractor.extract_keyframes(
        video,
        [
            {"start_sec": 0.0, "end_sec": 1.0, "tags": []},
            {"start_sec": 1.0, "end_sec": 2.0, "tags": []},
        ],
        output_dir,
    )

    assert result["sprite"] == "scene_sprite.webp"
    assert len(calls) == 2
    assert "-hwaccel" in calls[0]
    assert "-hwaccel" not in calls[1]
    assert (output_dir / "scene_001.webp").is_file()
    assert (output_dir / "scene_002.webp").is_file()
    assert (output_dir / "metadata.json").is_file()
    assert not list(output_dir.glob("frames_*"))


def test_ac2_extract_keyframes_hwaccel_timeout_falls_back_to_software(
    tmp_path, monkeypatch
):
    from gw.media import keyframe_extractor

    video = tmp_path / "scene.mp4"
    video.write_bytes(b"fixture-not-a-real-mp4")
    output_dir = tmp_path / "keyframes"
    calls: list[list[str]] = []

    def fake_run(args):
        calls.append(list(args))
        if "-hwaccel" in args:
            raise CleanroomException(503, "MEDIA_PROCESS_FAILED", "本地媒体处理进程失败")
        pattern = Path(args[-1])
        pattern.parent.mkdir(parents=True, exist_ok=True)
        Image.new("RGB", (64, 64), (10, 20, 30)).save(
            pattern.with_name("scene_001.webp"), format="WEBP"
        )
        return subprocess.CompletedProcess(args, 0, stderr="")

    monkeypatch.setenv("GW_FFMPEG_HWACCEL", "cuda")
    monkeypatch.setattr(keyframe_extractor, "_tool", lambda _name: "ffmpeg-test-double")
    monkeypatch.setattr(keyframe_extractor, "_run", fake_run)

    result = keyframe_extractor.extract_keyframes(
        video, [{"start_sec": 0.0, "end_sec": 1.0, "tags": []}], output_dir
    )

    assert result["sprite"] == "scene_sprite.webp"
    assert len(calls) == 2
    assert "-hwaccel" in calls[0]
    assert "-hwaccel" not in calls[1]
    assert (output_dir / "scene_001.webp").is_file()


# ----------------------------------------------------------------------
# AC3：性能基准对比（批量 vs 单帧）
# ----------------------------------------------------------------------


def test_ac3_batch_reduces_forward_calls_and_wall_time():
    """基准对比：24 张图，batch=8 仅 3 次前向（逐帧 24 次），固定前向耗时下显著更快。"""
    class _SlowModel(_FakeClipModel):
        def __init__(self, record: list[int], per_call_seconds: float) -> None:
            super().__init__(record)
            self.per_call_seconds = per_call_seconds

        def get_image_features(self, **batch: Any) -> _FakeVector:
            time.sleep(self.per_call_seconds)
            return super().get_image_features(**batch)

    images = [_FakeImage(index) for index in range(24)]
    single_record: list[int] = []
    single_backend = _backend(single_record)
    single_backend.model = _SlowModel(single_record, 0.004)
    single_embedder = LocalMultimodalEmbedder(DEFAULT_MODEL_ID, backend=single_backend)
    started = time.perf_counter()
    for image in images:
        single_embedder.encode_image(image)
    single_elapsed = time.perf_counter() - started

    batch_record: list[int] = []
    batch_backend = _backend(batch_record)
    batch_backend.model = _SlowModel(batch_record, 0.004)
    batch_embedder = LocalMultimodalEmbedder(
        DEFAULT_MODEL_ID, backend=batch_backend, batch_size=8
    )
    started = time.perf_counter()
    vectors = batch_embedder.encode_images(images)
    batch_elapsed = time.perf_counter() - started

    assert len(vectors) == 24
    assert len(single_record) == 24
    assert batch_record == [8, 8, 8]
    assert batch_elapsed < single_elapsed * 0.5, (
        f"批量耗时 {batch_elapsed:.4f}s 未显著低于逐帧 {single_elapsed:.4f}s"
    )
