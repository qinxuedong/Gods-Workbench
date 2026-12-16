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

"""QIN-718：超长视频续命上限与同进程 retry 误报 INDEX_ROOTS_CHANGED 回归测试。

票面 AC：
- AC1（长视频不连坐整批中断）：多 GB 长视频不再受 1200s 续命硬上限限制而误触发整批
  stalled；单视频切镜超时仅标记该视频失败并继续下一个；scene_detector 按时长动态
  放宽 ffmpeg 超时。
- AC2（修复 retry 与同进程缓存误报 INDEX_ROOTS_CHANGED）：允许根与来源配置未实际变更
  时，interrupted 任务调用 retry 及同进程后续 reindex 不得因脏缓存误报 403；真实改根
  时仍须拦截。
- AC3（回归测试与卫生登记）：覆盖上述场景并保持既有取消、Pass 2 幂等跳过与卫生全绿。
"""

import json
import subprocess
import time
from types import SimpleNamespace

import pytest
from fastapi.testclient import TestClient

from gw.api.app import create_app
from gw.asset_registry import index_jobs as jobs
from gw.asset_registry import repository as repo
from gw.media import scene_detector

BASE = "/api/asset-registry"
AUTH = {"Authorization": "Bearer qin718-owner", "X-User-Role": "editor"}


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


def _read_detail(client, job_id):
    return client.get(f"{BASE}/workspace-jobs/{job_id}", headers=AUTH).json()


def _wait_detail(client, job_id, deadline_seconds=25):
    deadline = time.monotonic() + deadline_seconds
    while time.monotonic() < deadline:
        detail = _read_detail(client, job_id)
        if detail["job"]["status"] in jobs.TERMINAL:
            return detail
        time.sleep(0.02)
    pytest.fail("后台索引任务未及时结束")


def _submit(client, key, **payload):
    return client.post(
        BASE + "/reindex",
        headers={**AUTH, "Idempotency-Key": key},
        json={"background": True, **payload},
    )


def test_ac1_large_video_lease_scales_beyond_2x_stall_window(index_runtime, monkeypatch):
    """AC1：多 GB 长视频按文件大小扩展续命窗口，超过 2x ENRICH_STALL_SECONDS 仍不断续命。"""
    monkeypatch.setattr(jobs, "ENRICH_STALL_SECONDS", 0.4)
    (index_runtime / "huge-movie.mp4").write_bytes(b"fake-huge-mp4")

    original_enrich_video = jobs.IndexJobs._enrich_video_value
    observed_sizes = []

    # 用假 stat 模拟 6 GiB 大视频，触发 _EnrichVideoLease 动态扩容。
    def fake_video(self, task):
        observed_sizes.append(task["stat"].st_size)
        time.sleep(1.3)  # > 0.4 * 2 (0.8s) + 0.4s，旧硬上限必定 stalled
        return (
            {
                "metadata": {
                    "video_segments": [{"start_sec": 0.0, "end_sec": 10.0}],
                    "video_metadata": {
                        "scene_detection_status": "complete",
                        "keyframe_status": "pending",
                        "duration_sec": 10.0,
                    },
                },
                "duration": 10.0,
            }
        )

    assert original_enrich_video is not None
    monkeypatch.setattr(jobs.IndexJobs, "_enrich_video_value", fake_video)

    # 在提交任务后把视频任务的 stat.st_size 伪装成 6 GiB。
    original_enrich = jobs.IndexJobs._enrich

    def patched_enrich(self, job, files, tasks, snapshot_result, summary, pre_commit_existing):
        for task in tasks:
            if str(task.get("canonical_relpath") or "") == "huge-movie.mp4":
                real_stat = task["stat"]
                task["stat"] = SimpleNamespace(
                    st_size=6 * 1024 * 1024 * 1024,
                    st_mtime_ns=real_stat.st_mtime_ns,
                    st_ino=real_stat.st_ino,
                    st_dev=real_stat.st_dev,
                )
        return original_enrich(self, job, files, tasks, snapshot_result, summary, pre_commit_existing)

    monkeypatch.setattr(jobs.IndexJobs, "_enrich", patched_enrich)

    with TestClient(create_app()) as client:
        created = _submit(client, "qin-718-large-video")
        assert created.status_code == 202, created.text
        detail = _wait_detail(client, created.json()["job_id"])

    job = detail["job"]
    assert observed_sizes == [6 * 1024 * 1024 * 1024]
    assert job["status"] == "succeeded", job
    assert job["enrich"].get("interrupted") is not True
    assert job["enrich"]["done"] == 1
    assert job["enrich"]["failed"] == 0


def test_ac1_single_video_timeout_isolates_failure_without_stalling_batch(
    index_runtime, monkeypatch
):
    """AC1：单视频 ffmpeg 真实 TimeoutExpired 仅标记该视频失败并跳过，整批继续完成。"""
    (index_runtime / "a-timeout.mp4").write_bytes(b"timeout-video")
    (index_runtime / "b-ok.mp4").write_bytes(b"ok-video")

    def fake_run(args, **kwargs):
        cmd_text = " ".join(str(part) for part in args)
        if "ffprobe" in str(args[0]):
            return subprocess.CompletedProcess(
                args,
                0,
                stdout=json.dumps(
                    {
                        "streams": [{"codec_name": "h264", "width": 1920, "height": 1080}],
                        "format": {"duration": "12.0", "bit_rate": "5000000"},
                    }
                ),
                stderr="",
            )
        if "a-timeout.mp4" in cmd_text:
            raise subprocess.TimeoutExpired(cmd=args, timeout=kwargs.get("timeout", 120))
        return subprocess.CompletedProcess(args, 0, stdout="", stderr="pts_time:1.5\n")

    monkeypatch.setattr(scene_detector, "_tool", lambda name: name)
    monkeypatch.setattr(scene_detector.subprocess, "run", fake_run)
    monkeypatch.setattr(jobs, "_video_frame_rate", lambda _p: 24.0)

    with TestClient(create_app()) as client:
        created = _submit(client, "qin-718-isolate-timeout")
        assert created.status_code == 202, created.text
        detail = _wait_detail(client, created.json()["job_id"])

    job = detail["job"]
    assert job["status"] == "succeeded", job
    assert job["enrich"].get("interrupted") is not True
    assert job["enrich"]["done"] == 1
    assert job["enrich"]["failed"] == 1
    assert job["enrich"]["scene_detection_failure_reasons"] == {
        "MEDIA_PROCESS_FAILED": 1
    }
    assets = {a["name"]: a for a in repo.state().read()["assets"].values()}
    assert (
        assets["a-timeout.mp4"]["metadata"]["video_metadata"]["scene_detection_status"]
        == "unavailable"
    )
    assert (
        assets["a-timeout.mp4"]["metadata"]["video_metadata"]["reason_code"]
        == "MEDIA_PROCESS_FAILED"
    )
    assert (
        assets["b-ok.mp4"]["metadata"]["video_metadata"]["scene_detection_status"]
        == "complete"
    )


def test_ac1_2gb_video_lease_covers_full_scene_timeout_window(
    index_runtime, monkeypatch
):
    """AC1(B1)：2 GiB 中等体积视频耗时超过旧 6x 阶梯窗口，仍不得误判 stalled。"""
    monkeypatch.setattr(jobs, "ENRICH_STALL_SECONDS", 0.25)
    (index_runtime / "medium-2gb.mp4").write_bytes(b"fake-2gb-mp4")

    def fake_video(self, task):
        # 1.95s 超过旧 6x 阶梯容忍窗口（1.5s + 0.25s = 1.75s），但在 12x（3.0s）内。
        time.sleep(1.95)
        return {
            "metadata": {
                "video_segments": [{"start_sec": 0.0, "end_sec": 10.0}],
                "video_metadata": {
                    "scene_detection_status": "complete",
                    "keyframe_status": "pending",
                    "duration_sec": 10.0,
                },
            },
            "duration": 10.0,
        }

    monkeypatch.setattr(jobs.IndexJobs, "_enrich_video_value", fake_video)
    original_enrich = jobs.IndexJobs._enrich

    def patched_enrich(self, job, files, tasks, snapshot_result, summary, pre_commit_existing):
        for task in tasks:
            if str(task.get("canonical_relpath") or "") == "medium-2gb.mp4":
                real_stat = task["stat"]
                task["stat"] = SimpleNamespace(
                    st_size=2 * 1024 * 1024 * 1024,
                    st_mtime_ns=real_stat.st_mtime_ns,
                    st_ino=real_stat.st_ino,
                    st_dev=real_stat.st_dev,
                )
        return original_enrich(
            self, job, files, tasks, snapshot_result, summary, pre_commit_existing
        )

    monkeypatch.setattr(jobs.IndexJobs, "_enrich", patched_enrich)

    with TestClient(create_app()) as client:
        created = _submit(client, "qin-718-2gb-window")
        assert created.status_code == 202, created.text
        detail = _wait_detail(client, created.json()["job_id"])

    job = detail["job"]
    assert job["status"] == "succeeded", job
    assert job["enrich"].get("interrupted") is not True
    assert job["enrich"]["done"] == 1
    assert job["enrich"]["failed"] == 0


def test_ac1_low_bitrate_long_duration_extends_lease_to_scene_timeout(
    index_runtime, monkeypatch
):
    """AC1(B1)：小体积/低码率长时长视频通过 observe_scene_timeout 联动抬升租约上限。"""
    monkeypatch.setattr(jobs, "ENRICH_STALL_SECONDS", 0.25)
    (index_runtime / "low-bitrate-long.mp4").write_bytes(b"small-file")

    def fake_run(args, **kwargs):
        if "ffprobe" in str(args[0]):
            return subprocess.CompletedProcess(
                args,
                0,
                stdout=json.dumps(
                    {
                        "streams": [{"codec_name": "h264", "width": 1280, "height": 720}],
                        "format": {"duration": "3600.0", "bit_rate": "500000"},
                    }
                ),
                stderr="",
            )
        # 1.2s 远超小文件 2x 容忍窗口（0.5s + 0.25s = 0.75s），但已由 duration=3600s 抬升租约。
        time.sleep(1.2)
        return subprocess.CompletedProcess(args, 0, stdout="", stderr="pts_time:5.0\n")

    monkeypatch.setattr(scene_detector, "_tool", lambda name: name)
    monkeypatch.setattr(scene_detector.subprocess, "run", fake_run)
    monkeypatch.setattr(jobs, "_video_frame_rate", lambda _p: 24.0)

    with TestClient(create_app()) as client:
        created = _submit(client, "qin-718-low-bitrate-long")
        assert created.status_code == 202, created.text
        detail = _wait_detail(client, created.json()["job_id"])

    job = detail["job"]
    assert job["status"] == "succeeded", job
    assert job["enrich"].get("interrupted") is not True
    assert job["enrich"]["done"] == 1
    assert job["enrich"]["failed"] == 0


def test_ac1_scene_detector_scales_ffmpeg_timeout_by_duration(tmp_path, monkeypatch):
    """AC1：detect_scenes 依据视频时长动态放宽 ffmpeg 超时，突破 120s 限制。"""
    clip = tmp_path / "long.mp4"
    clip.write_bytes(b"mp4")
    recorded_timeouts = []

    def fake_run(args, **kwargs):
        recorded_timeouts.append(kwargs.get("timeout"))
        if "ffprobe" in str(args[0]):
            return subprocess.CompletedProcess(
                args,
                0,
                stdout=json.dumps(
                    {
                        "streams": [{"codec_name": "h264", "width": 1920, "height": 1080}],
                        "format": {"duration": "3000.0", "bit_rate": "5000000"},
                    }
                ),
                stderr="",
            )
        return subprocess.CompletedProcess(args, 0, stdout="", stderr="pts_time:12.5\n")

    monkeypatch.setattr(scene_detector, "_tool", lambda name: name)
    monkeypatch.setattr(scene_detector.subprocess, "run", fake_run)

    scenes = scene_detector.detect_scenes(clip)
    assert len(scenes) >= 1
    assert recorded_timeouts[0] == scene_detector._PROCESS_TIMEOUT_SECONDS
    assert recorded_timeouts[1] > 1200


def test_ac2_retry_and_subsequent_reindex_ignore_stale_root_cache(
    index_runtime, monkeypatch
):
    """AC2：同进程缓存被脏指纹污染后，retry 与后续 reindex 不得误报 INDEX_ROOTS_CHANGED。"""
    (index_runtime / "sample.txt").write_text("hello", encoding="utf-8")
    monkeypatch.setattr(jobs, "ENRICH_STALL_SECONDS", 0.4)
    state = {"stall": True}
    original_hash = jobs.IndexJobs._enrich_hash_value

    def gated_hash(self, task, job_id, attempt):
        if state["stall"]:
            time.sleep(1.1)
        return original_hash(self, task, job_id, attempt)

    monkeypatch.setattr(jobs.IndexJobs, "_enrich_hash_value", gated_hash)

    with TestClient(create_app()) as client:
        created = _submit(client, "qin-718-dirty-cache", hash_files=True)
        assert created.status_code == 202, created.text
        job_id = created.json()["job_id"]
        detail = _wait_detail(client, job_id)
        assert detail["job"]["status"] == "interrupted"

        # 人为向 _root_snapshot_cache 注入脏指纹，模拟运行期间瞬时抖动写入的缓存污染。
        manager = jobs._default
        cache_key = manager._root_snapshot_key()
        assert cache_key is not None
        manager._root_snapshot_cache[cache_key] = (
            "stale-dirty-fingerprint",
            "stale-legacy-fingerprint",
            {},
            set(),
        )

        # 未修改任何根配置时调用 retry，必须刷新缓存并成功恢复，不得报 403 INDEX_ROOTS_CHANGED。
        state["stall"] = False
        retried = client.post(
            f"{BASE}/workspace-jobs/{job_id}/retry",
            headers=AUTH,
            json={"expected_version": detail["job"]["version"]},
        )
        assert retried.status_code == 200, retried.text
        final_detail = _wait_detail(client, job_id)
        assert final_detail["job"]["status"] == "succeeded", final_detail

        # 再次注入脏指纹后发起同进程后续 reindex，同样不得误报 INDEX_ROOTS_CHANGED。
        cache_key = manager._root_snapshot_key()
        manager._root_snapshot_cache[cache_key] = (
            "stale-dirty-fingerprint",
            "stale-legacy-fingerprint",
            {},
            set(),
        )
        second = _submit(client, "qin-718-subsequent-reindex", hash_files=True)
        assert second.status_code == 202, second.text
        second_detail = _wait_detail(client, second.json()["job_id"])
        assert second_detail["job"]["status"] == "succeeded", second_detail


def test_ac2_retry_still_rejects_when_roots_actually_changed(
    index_runtime, tmp_path, monkeypatch
):
    """AC2：允许根真实变更时，retry 仍必须返回 403 INDEX_ROOTS_CHANGED。"""
    (index_runtime / "sample.txt").write_text("hello", encoding="utf-8")
    monkeypatch.setattr(jobs, "ENRICH_STALL_SECONDS", 0.4)
    original_hash = jobs.IndexJobs._enrich_hash_value

    def slow_hash(self, task, job_id, attempt):
        time.sleep(1.1)
        return original_hash(self, task, job_id, attempt)

    monkeypatch.setattr(jobs.IndexJobs, "_enrich_hash_value", slow_hash)

    with TestClient(create_app()) as client:
        created = _submit(client, "qin-718-real-root-change", hash_files=True)
        assert created.status_code == 202, created.text
        job_id = created.json()["job_id"]
        detail = _wait_detail(client, job_id)
        assert detail["job"]["status"] == "interrupted"

        other_root = tmp_path / "other-sources"
        other_root.mkdir()
        monkeypatch.setenv("GW_ALLOWED_ROOTS", str(other_root))

        retried = client.post(
            f"{BASE}/workspace-jobs/{job_id}/retry",
            headers=AUTH,
            json={"expected_version": detail["job"]["version"]},
        )
        assert retried.status_code == 403, retried.text
        assert retried.json()["detail"]["code"] == "INDEX_ROOTS_CHANGED"
