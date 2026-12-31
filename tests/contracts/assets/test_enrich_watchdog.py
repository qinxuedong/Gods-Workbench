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

"""QIN-717：富化阶段看门狗防误杀与「未完成不得假成功」回归。

票面 AC：
- AC1：大文件哈希按 chunk、长视频 ffmpeg 运行期间上报活跃心跳，单文件
  耗时超过 600s 不再误判 ``stalled``；仅真正无进展才中止；
- AC2：``stalled`` 或进程退出导致富化未完成时，``job.status`` 不得为
  ``succeeded``，须保持 ``interrupted`` 等可续跑终态，``retry`` 可用；
- AC3：新增单测覆盖慢 worker 心跳续命、stalled/未完成禁止假成功并跳过
  已完成资产；不破坏既有取消、Pass 2 幂等跳过与卫生门禁。
"""

import hashlib
import threading
import time
from pathlib import Path

import pytest
from fastapi.testclient import TestClient

from gw.api.app import create_app
from gw.asset_registry import index_jobs as jobs
from gw.asset_registry import repository as repo

BASE = "/api/asset-registry"
AUTH = {"Authorization": "Bearer qin717-owner", "X-User-Role": "editor"}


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


def _make_files(root, names):
    for index, name in enumerate(names):
        (root / name).write_bytes(f"qin-717 payload {index}".encode())


def _assets():
    return repo.state().read()["assets"]


def _hash_scanner(monkeypatch):
    """不落盘的最小扫描器，只验证哈希 chunk 心跳。"""
    scanner = object.__new__(jobs.IndexJobs)
    scanner.condition = threading.Condition(threading.RLock())
    monkeypatch.setattr(scanner, "_checkpoint", lambda *_args: {})
    return scanner


class _CountingHeartbeat(jobs._EnrichHeartbeat):
    def __init__(self):
        super().__init__()
        self.beats = 0

    def beat(self):
        self.beats += 1
        super().beat()


def test_ac1_full_hash_beats_per_chunk(tmp_path, monkeypatch):
    """AC1：完整哈希按 chunk 上报心跳，长文件期间不会静默无进展。"""
    payload = b"qin-717-chunk-" * 400
    path = tmp_path / "chunk-source.bin"
    path.write_bytes(payload)
    heartbeat = _CountingHeartbeat()
    scanner = _hash_scanner(monkeypatch)

    digest = scanner._hash(
        "qin-717-job",
        1,
        path,
        path.stat(),
        chunk_bytes=4096,
        heartbeat=heartbeat,
    )

    expected_chunks = (len(payload) + 4095) // 4096
    assert digest == hashlib.sha256(payload).hexdigest()
    assert heartbeat.beats == expected_chunks, heartbeat.beats


def test_ac1_slow_hash_worker_heartbeat_prevents_stall(index_runtime, monkeypatch):
    """AC1：单文件哈希耗时超过阈值，但 chunk 心跳持续时不得被 stalled 误杀。"""
    monkeypatch.setattr(jobs, "ENRICH_STALL_SECONDS", 0.8)
    monkeypatch.setattr(jobs, "ENRICH_HASH_CHUNK_BYTES", 1)
    _make_files(index_runtime, ["slow-heartbeat.bin"])
    original_beat = jobs._EnrichHeartbeat.beat

    def slow_beat(self):
        original_beat(self)
        time.sleep(0.02)

    monkeypatch.setattr(jobs._EnrichHeartbeat, "beat", slow_beat)

    with TestClient(create_app()) as client:
        created = _submit(client, "qin-717-slow-heartbeat", hash_files=True)
        assert created.status_code == 202, created.text
        detail = _wait_detail(client, created.json()["job_id"])

    job = detail["job"]
    assert job["status"] == "succeeded", job
    assert job["enrich"].get("interrupted") is not True
    assert job["enrich"]["done"] == 1
    assert job["enrich"]["failed"] == 0


def test_ac1_long_video_activity_lease_prevents_stall(index_runtime, monkeypatch):
    """AC1：长视频 ffmpeg 运行期间按活跃租约续命，不因单条超过阈值被误杀。"""
    monkeypatch.setattr(jobs, "ENRICH_STALL_SECONDS", 0.5)
    (index_runtime / "long-clip.mp4").write_bytes(b"fake-mp4")

    def slow_video(path):
        time.sleep(1.2)
        return (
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

    monkeypatch.setattr(jobs, "_video_index_data", slow_video)

    with TestClient(create_app()) as client:
        created = _submit(client, "qin-717-video-lease")
        assert created.status_code == 202, created.text
        detail = _wait_detail(client, created.json()["job_id"])

    job = detail["job"]
    assert job["status"] == "succeeded", job
    assert job["enrich"].get("interrupted") is not True
    assert job["enrich"]["done"] == 1
    assert job["enrich"]["failed"] == 0


def test_ac1_truly_hung_video_still_stalls(index_runtime, monkeypatch):
    """AC1：续命有上限，单条视频真正卡死超过两条看门狗周期仍应 stalled。"""
    monkeypatch.setattr(jobs, "ENRICH_STALL_SECONDS", 0.5)
    (index_runtime / "hung-clip.mp4").write_bytes(b"fake-mp4")

    def hung_video(path):
        time.sleep(2.0)
        return (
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

    monkeypatch.setattr(jobs, "_video_index_data", hung_video)

    with TestClient(create_app()) as client:
        created = _submit(client, "qin-717-hung-video")
        assert created.status_code == 202, created.text
        detail = _wait_detail(client, created.json()["job_id"])

    job = detail["job"]
    assert job["status"] == "interrupted", job
    assert job["enrich"]["interrupt_reason"] == "stalled"
    assert detail["actions"]["retry"] is True


def test_ac2_stalled_enrich_interrupted_then_retry_skips_done(
    index_runtime, monkeypatch
):
    """AC2/AC3：stalled 后保持 interrupted 且可 retry；续跑跳过已完成资产。"""
    monkeypatch.setattr(jobs, "ENRICH_STALL_SECONDS", 0.5)
    _make_files(index_runtime, ["fast.bin", "slow.bin"])
    state = {"slow": True}
    original = jobs.IndexJobs._enrich_hash_value

    def gated(self, task, job_id, attempt):
        if state["slow"] and Path(task["path"]).name == "slow.bin":
            # 真卡死：单条目超过看门狗阈值且完全不上报心跳。
            time.sleep(1.2)
        return original(self, task, job_id, attempt)

    monkeypatch.setattr(jobs.IndexJobs, "_enrich_hash_value", gated)

    with TestClient(create_app()) as client:
        created = _submit(client, "qin-717-stalled", hash_files=True)
        assert created.status_code == 202, created.text
        job_id = created.json()["job_id"]
        detail = _wait_detail(client, job_id)

        job = detail["job"]
        assert job["status"] == "interrupted", job
        assert job["progress"]["phase"] == "interrupted"
        assert job["error_code"] == "INDEX_ENRICH_INTERRUPTED"
        assert job["enrich"]["interrupted"] is True
        assert job["enrich"]["interrupt_reason"] == "stalled"
        assert job["enrich"]["pending"] >= 1
        assert detail["actions"]["retry"] is True
        receipt = repo.state().read()["index_job_receipts"][
            f"{job_id}:{job['attempt']}"
        ]
        assert receipt.get("enrich_pending") is True, "stalled 后收据必须保持快照态"

        assets = _assets()
        assert len(assets) == 2
        fast = next(asset for asset in assets.values() if asset["name"] == "fast.bin")
        slow = next(asset for asset in assets.values() if asset["name"] == "slow.bin")
        assert fast.get("sha256"), "先完成的资产应已补齐"
        assert not slow.get("sha256"), "被中止的资产保持未补齐"

        state["slow"] = False
        retried = client.post(
            f"{BASE}/workspace-jobs/{job_id}/retry",
            headers=AUTH,
            json={"expected_version": job["version"]},
        )
        assert retried.status_code == 200, retried.text
        resumed = _wait_detail(client, job_id)["job"]

    assert resumed["status"] == "succeeded", resumed
    assert resumed["enrich"]["skipped"] >= 1, resumed["enrich"]
    assert resumed["enrich"]["done"] == 2, resumed["enrich"]
    assert resumed["enrich"]["pending"] == 0, resumed["enrich"]
    assert all(asset.get("sha256") for asset in _assets().values())


def test_ac2_recover_pending_enrichment_marks_interrupted(index_runtime):
    """AC2：进程退出后恢复，未完成富化不得被「有收据即成功」投影成 succeeded。"""
    job_id = "job_qin717_recover"
    svc = jobs.IndexJobs()
    job = {
        "job_id": job_id,
        "attempt": 1,
        "status": "running",
        "phase": "enriching",
        "version": 3,
        "created_at": "2026-12-15T00:00:00Z",
        "updated_at": "2026-12-15T00:00:00Z",
        "_owner": "qin717-owner",
        "scanned": 1,
        "error_count": 0,
        "result": None,
        "error_code": None,
        "enrich": {"total": 3, "done": 1, "failed": 0, "skipped": 0, "pending": 2},
    }
    receipt = {
        "indexed": 1,
        "updated": 0,
        "scanned": 1,
        "revision": 1,
        "enrich_pending": True,
        "enrich": {"total": 3, "done": 1, "failed": 0, "skipped": 0, "pending": 2},
    }
    try:
        svc.store.mutate(lambda raw: raw["jobs"].__setitem__(job_id, job))
        repo.state().mutate(
            lambda raw: raw.setdefault("index_job_receipts", {}).__setitem__(
                f"{job_id}:1", receipt
            )
        )

        svc._recover()

        restored = svc.store.read()["jobs"][job_id]
        assert restored["status"] == "interrupted", restored
        assert restored["phase"] == "interrupted"
        assert restored["error_code"] == "INDEX_ENRICH_INTERRUPTED"
        assert restored["status"] in jobs.ACTIONS["retry"]
        assert restored["result"]["enrich"]["interrupted"] is True
        assert restored["result"]["enrich"]["interrupt_reason"] == "process_exit"
        assert "enrich_pending" not in restored["result"]
        assert restored["version"] > 3
    finally:
        svc.shutdown()


def test_ac2_enrich_exception_marks_interrupted_not_succeeded(
    index_runtime, monkeypatch
):
    """AC2：富化阶段异常同样收敛为 interrupted，不写成 succeeded。"""
    _make_files(index_runtime, ["boom.bin"])

    def boom(self, *_args, **_kwargs):
        raise RuntimeError("qin-717 enrich boom")

    monkeypatch.setattr(jobs.IndexJobs, "_enrich", boom)

    with TestClient(create_app()) as client:
        created = _submit(client, "qin-717-exception", hash_files=True)
        assert created.status_code == 202, created.text
        job_id = created.json()["job_id"]
        detail = _wait_detail(client, job_id)

    job = detail["job"]
    assert job["status"] == "interrupted", job
    assert job["error_code"] == "INDEX_ENRICH_INTERRUPTED"
    assert detail["actions"]["retry"] is True
    receipt = repo.state().read()["index_job_receipts"][
        f"{job_id}:{job['attempt']}"
    ]
    assert receipt.get("enrich_pending") is True