"""QIN-720（#968）设备/存储链路自检、自动并发档位、手动覆盖与持久化契约。"""

from __future__ import annotations

import json
import threading
import time
from pathlib import Path
from types import SimpleNamespace

import pytest
from fastapi.testclient import TestClient

from gw.api.app import create_app
from gw.asset_registry import embedder
from gw.asset_registry import index_jobs as jobs
from gw.core import storage

OWNER = {"Authorization": "Bearer qin720-owner", "X-User-Role": "editor"}
SETTINGS = "/api/settings/index-concurrency"
BASE = "/api/asset-registry"
GIB = 1024 * 1024 * 1024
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


@pytest.fixture(autouse=True)
def index_runtime(tmp_path, monkeypatch):
    root = tmp_path / "sources"
    root.mkdir()
    monkeypatch.setenv("GW_AUTH_MODE", "local")
    monkeypatch.setenv("GW_DATA_DIR", str(tmp_path / "gw-data"))
    monkeypatch.setenv("GW_ALLOWED_ROOTS", str(root))
    for name in (
        "GW_INDEX_VIDEO_CONCURRENCY",
        "GW_INDEX_ENRICH_CONCURRENCY",
        "GW_EMBEDDING_BATCH_SIZE",
    ):
        monkeypatch.delenv(name, raising=False)
    jobs._shutdown_scan_schedule()
    jobs.clear_device_probe_cache()
    if jobs._default:
        jobs._default.shutdown()
    jobs._default = None
    yield root
    jobs._shutdown_scan_schedule()
    jobs.clear_device_probe_cache()
    if jobs._default:
        jobs._default.shutdown()
    jobs._default = None


def _patch_probe(monkeypatch, *, cpu=4, memory_gib=8, cuda=False, vram_gib=0):
    info = {
        "cpu_cores": cpu,
        "physical_cpu_cores": cpu,
        "total_memory_bytes": int(memory_gib * GIB),
        "available_memory_bytes": int(memory_gib * GIB),
        "cuda_available": cuda,
        "gpu_name": "NVIDIA GeForce RTX 5090" if cuda else None,
        "gpu_vram_bytes": int(vram_gib * GIB) if cuda else None,
        "gpu_vram_free_bytes": int(vram_gib * GIB) if cuda else None,
        "gpu_probe_source": "test",
    }
    local_profile = {
        "transport": "local",
        "has_network_mount": False,
        "mounts": [
            {
                "path": "D:/Sample/Film",
                "transport": "local",
                "network": False,
                "filesystem": "NTFS",
                "mountpoint": "D:/",
            }
        ],
    }
    monkeypatch.setattr(jobs, "_probe_local_device", lambda: dict(info))
    monkeypatch.setattr(storage, "probe_storage_links", lambda paths=None: local_profile)
    jobs.clear_device_probe_cache()


def _read_job(client, job_id):
    return client.get(f"{BASE}/workspace-jobs/{job_id}", headers=OWNER).json()["job"]


def _wait_job(client, job_id, timeout=20):
    deadline = time.monotonic() + timeout
    while time.monotonic() < deadline:
        job = _read_job(client, job_id)
        if job["status"] in jobs.TERMINAL:
            return job
        time.sleep(0.02)
    pytest.fail("QIN-720 索引任务未及时结束")


def _submit(client, key, **payload):
    return client.post(
        BASE + "/reindex",
        headers={**OWNER, "Idempotency-Key": key},
        json={"background": True, **payload},
    )


def test_device_and_storage_probe_detects_cpu_memory_cuda_and_network(tmp_path, monkeypatch):
    import psutil

    monkeypatch.setattr(jobs.os, "cpu_count", lambda: 24)
    monkeypatch.setattr(
        psutil,
        "cpu_count",
        lambda logical=True: 24 if logical else 12,
    )
    monkeypatch.setattr(
        psutil,
        "virtual_memory",
        lambda: SimpleNamespace(total=32 * GIB, available=20 * GIB),
    )
    cpu_memory = jobs._probe_cpu_memory()
    assert cpu_memory["cpu_cores"] == 24
    assert cpu_memory["physical_cpu_cores"] == 12
    assert cpu_memory["available_memory_bytes"] == 20 * GIB

    monkeypatch.delitem(jobs.sys.modules, "torch", raising=False)
    monkeypatch.setattr(jobs.shutil, "which", lambda name: "/usr/bin/nvidia-smi")

    def fake_run(args, **_kwargs):
        assert "nvidia-smi" in str(args[0])
        return SimpleNamespace(
            returncode=0,
            stdout="NVIDIA GeForce RTX 5090, 32768, 28672\n",
            stderr="",
        )

    monkeypatch.setattr(jobs.subprocess, "run", fake_run)
    gpu = jobs._probe_cuda_gpu()
    assert gpu["cuda_available"] is True
    assert gpu["gpu_name"] == "NVIDIA GeForce RTX 5090"
    assert gpu["gpu_vram_bytes"] == 32768 * 1024 * 1024
    assert gpu["gpu_vram_free_bytes"] == 28672 * 1024 * 1024
    assert gpu["gpu_probe_source"] == "nvidia-smi"

    monkeypatch.setattr(jobs.shutil, "which", lambda name: None)
    assert jobs._probe_cuda_gpu()["cuda_available"] is False

    local_path = str(tmp_path / "local")
    network_path = "/mnt/share/film"

    def fake_partition(path):
        if "share" in str(path):
            return ("cifs", "//nas/share", "/mnt/share")
        return ("NTFS", "C:", "C:\\")

    monkeypatch.setattr(storage, "_disk_partition_info", fake_partition)
    monkeypatch.setattr(storage, "_is_network_path", lambda path: False)
    local = storage.describe_storage_link(local_path)
    assert local["transport"] == "local"
    remote = storage.describe_storage_link(network_path)
    assert remote["transport"] == "network"
    assert remote["network"] is True
    profile = storage.probe_storage_links([local_path, network_path])
    assert profile["has_network_mount"] is True
    assert profile["transport"] == "network"
    assert len(profile["mounts"]) == 2
    # Windows 卷设备标识（\\?\Volume{...}）不得被误判为 UNC 网络共享。
    assert storage._is_network_filesystem("NTFS", "\\\\?\\Volume{abc}\\") is False
    assert storage._is_network_filesystem("", "//nas/share") is True


def test_recommendation_tiers_caps_network_and_respects_env_override(monkeypatch):
    high_device = {
        "cpu_cores": 24,
        "available_memory_bytes": 64 * GIB,
        "cuda_available": True,
        "gpu_vram_bytes": 24 * GIB,
    }
    local = {"transport": "local", "has_network_mount": False}
    network = {"transport": "network", "has_network_mount": True}
    assert jobs.recommend_index_concurrency(high_device, local) == {
        "video_concurrency": 4,
        "hash_concurrency": 4,
        "embedding_batch_size": 32,
    }
    assert jobs.recommend_index_concurrency(
        {
            "cpu_cores": 8,
            "available_memory_bytes": 16 * GIB,
            "cuda_available": True,
            "gpu_vram_bytes": 8 * GIB,
        },
        local,
    ) == {
        "video_concurrency": 2,
        "hash_concurrency": 3,
        "embedding_batch_size": 12,
    }
    assert jobs.recommend_index_concurrency(
        {
            "cpu_cores": 4,
            "available_memory_bytes": 8 * GIB,
            "cuda_available": False,
        },
        local,
    ) == {
        "video_concurrency": 1,
        "hash_concurrency": 2,
        "embedding_batch_size": 8,
    }
    assert jobs.recommend_index_concurrency(high_device, network) == {
        "video_concurrency": 1,
        "hash_concurrency": 1,
        "embedding_batch_size": 8,
    }
    assert jobs.recommend_index_concurrency(
        {
            "cpu_cores": 4,
            "available_memory_bytes": 2 * GIB,
            "cuda_available": False,
        },
        local,
    ) == {
        "video_concurrency": 1,
        "hash_concurrency": 1,
        "embedding_batch_size": 4,
    }

    _patch_probe(monkeypatch, cpu=24, memory_gib=64, cuda=True, vram_gib=24)
    monkeypatch.setenv("GW_INDEX_VIDEO_CONCURRENCY", "2")
    monkeypatch.setenv("GW_INDEX_ENRICH_CONCURRENCY", "3")
    monkeypatch.setenv("GW_EMBEDDING_BATCH_SIZE", "12")
    auto_state = jobs._default_index_concurrency_state()
    assert jobs.resolve_effective_index_concurrency(state=auto_state) == {
        "video_concurrency": 2,
        "hash_concurrency": 3,
        "embedding_batch_size": 12,
    }
    manual_state = {
        **auto_state,
        "mode": "manual",
        "video_concurrency": 1,
        "hash_concurrency": 1,
        "embedding_batch_size": 8,
    }
    assert jobs.resolve_effective_index_concurrency(state=manual_state) == {
        "video_concurrency": 1,
        "hash_concurrency": 1,
        "embedding_batch_size": 8,
    }

    monkeypatch.setenv("GW_EMBEDDING_BATCH_SIZE", "6")
    jobs._set_index_concurrency_context(
        {"video_concurrency": 2, "hash_concurrency": 3, "embedding_batch_size": 12}
    )
    try:
        assert jobs._enrich_video_concurrency() == 2
        assert jobs._enrich_hash_concurrency() == 3
        assert embedder.resolve_image_batch_size() == 12
    finally:
        jobs._restore_index_concurrency_context(None)
    assert embedder.resolve_image_batch_size() == 6


def test_index_concurrency_api_defaults_validates_persists_and_enforces_cas(
    tmp_path, monkeypatch
):
    _patch_probe(monkeypatch, cpu=24, memory_gib=64, cuda=True, vram_gib=24)
    with TestClient(create_app()) as client:
        assert client.get(SETTINGS).status_code == 401
        assert client.put(SETTINGS, json={}).status_code == 401

        initial = client.get(SETTINGS, headers=OWNER)
        assert initial.status_code == 200, initial.text
        snapshot = initial.json()
        assert snapshot["revision"] == 1
        assert snapshot["mode"] == "auto"
        assert snapshot["manual"] == {
            "video_concurrency": 1,
            "hash_concurrency": 2,
            "embedding_batch_size": 8,
        }
        assert snapshot["recommended"] == {
            "video_concurrency": 4,
            "hash_concurrency": 4,
            "embedding_batch_size": 32,
        }
        assert snapshot["effective"] == snapshot["recommended"]
        assert snapshot["detection"]["cpu_cores"] == 24
        assert snapshot["detection"]["cuda_available"] is True
        assert snapshot["detection"]["storage_transport"] == "local"
        assert snapshot["detection"]["has_network_mount"] is False
        assert snapshot["limits"]["video_concurrency"]["max"] == 4
        assert snapshot["limits"]["hash_concurrency"]["max"] == 4
        assert snapshot["limits"]["embedding_batch_size"]["max"] == 64

        missing_version = client.put(
            SETTINGS,
            headers=OWNER,
            json={"mode": "manual", "video_concurrency": 2},
        )
        assert missing_version.status_code == 400
        assert missing_version.json()["detail"]["code"] == "EXPECTED_VERSION_REQUIRED"

        invalid_mode = client.put(
            SETTINGS,
            headers=OWNER,
            json={"expected_version": 1, "mode": "turbo"},
        )
        assert invalid_mode.status_code == 400
        assert invalid_mode.json()["detail"]["code"] == "INVALID_INDEX_CONCURRENCY"

        invalid_cases = (
            {"video_concurrency": 0},
            {"video_concurrency": 5},
            {"hash_concurrency": 5},
            {"embedding_batch_size": 0},
            {"embedding_batch_size": 65},
            {"embedding_batch_size": "8"},
            {"video_concurrency": True},
        )
        for invalid_fields in invalid_cases:
            bad = client.put(
                SETTINGS,
                headers=OWNER,
                json={"expected_version": 1, "mode": "manual", **invalid_fields},
            )
            assert bad.status_code == 400, (invalid_fields, bad.text)
            assert bad.json()["detail"]["code"] == "INVALID_INDEX_CONCURRENCY"

        saved = client.put(
            SETTINGS,
            headers=OWNER,
            json={
                "expected_version": 1,
                "mode": "manual",
                "video_concurrency": 2,
                "hash_concurrency": 3,
                "embedding_batch_size": 12,
            },
        )
        assert saved.status_code == 200, saved.text
        manual = saved.json()
        assert manual["revision"] == 2
        assert manual["mode"] == "manual"
        assert manual["manual"] == {
            "video_concurrency": 2,
            "hash_concurrency": 3,
            "embedding_batch_size": 12,
        }
        assert manual["effective"] == manual["manual"]
        persisted_path = tmp_path / "gw-data" / "index_concurrency.json"
        assert persisted_path.is_file(), "并发配置必须落盘持久化"
        persisted = json.loads(persisted_path.read_text(encoding="utf-8"))
        assert persisted["revision"] == 2
        assert persisted["mode"] == "manual"
        assert persisted["video_concurrency"] == 2
        assert persisted["hash_concurrency"] == 3
        assert persisted["embedding_batch_size"] == 12

        stale = client.put(
            SETTINGS,
            headers=OWNER,
            json={"expected_version": 1, "mode": "auto"},
        )
        assert stale.status_code == 409
        assert stale.json()["detail"]["code"] == "VERSION_CONFLICT"

        auto = client.put(
            SETTINGS,
            headers=OWNER,
            json={"expected_version": 2, "mode": "auto"},
        )
        assert auto.status_code == 200, auto.text
        auto_snapshot = auto.json()
        assert auto_snapshot["revision"] == 3
        assert auto_snapshot["mode"] == "auto"
        assert auto_snapshot["manual"] == {
            "video_concurrency": 2,
            "hash_concurrency": 3,
            "embedding_batch_size": 12,
        }
        assert auto_snapshot["effective"] == auto_snapshot["recommended"]

        # 持久化文件被改写越界时，读取与运行时生效值必须钳制到安全上限。
        persisted_path.write_text(
            json.dumps(
                {
                    "schema_version": 1,
                    "revision": 3,
                    "mode": "manual",
                    "video_concurrency": 99,
                    "hash_concurrency": 0,
                    "embedding_batch_size": 999,
                }
            ),
            encoding="utf-8",
        )
        clamped = client.get(SETTINGS, headers=OWNER).json()
        assert clamped["manual"] == {
            "video_concurrency": 4,
            "hash_concurrency": 1,
            "embedding_batch_size": 64,
        }
        assert clamped["effective"] == clamped["manual"]
        assert jobs.resolve_effective_index_concurrency() == clamped["manual"]


def test_new_index_job_uses_auto_recommendation(tmp_path, monkeypatch):
    _patch_probe(monkeypatch, cpu=24, memory_gib=64, cuda=True, vram_gib=24)
    root = tmp_path / "sources"
    (root / "note-a.txt").write_bytes(b"qin-720 auto")
    observed_batches = []
    original_enrich = jobs.IndexJobs._enrich

    def tracked_enrich(self, job, files, tasks, snapshot_result, summary, pre_commit_existing):
        observed_batches.append(embedder.resolve_image_batch_size())
        return original_enrich(
            self, job, files, tasks, snapshot_result, summary, pre_commit_existing
        )

    monkeypatch.setattr(jobs.IndexJobs, "_enrich", tracked_enrich)
    with TestClient(create_app()) as client:
        created = _submit(client, "qin-720-auto-new", hash_files=True)
        assert created.status_code == 202, created.text
        final = _wait_job(client, created.json()["job_id"])
    assert final["status"] == "succeeded", final
    assert final["result"]["enrich"]["video_concurrency"] == 4
    assert final["result"]["enrich"]["hash_concurrency"] == 4
    assert observed_batches and observed_batches[-1] == 32


def test_resumed_index_job_picks_up_updated_manual_concurrency(tmp_path, monkeypatch):
    _patch_probe(monkeypatch, cpu=24, memory_gib=64, cuda=True, vram_gib=24)
    root = tmp_path / "sources"
    for index in range(2):
        (root / f"clip-{index}.mp4").write_bytes(b"fake-mp4")
    gate = threading.Event()
    entered = threading.Event()

    def gated_video(_path):
        entered.set()
        assert gate.wait(8), "视频通道未被放行"
        return VIDEO_PAYLOAD

    observed_batches = []
    original_enrich = jobs.IndexJobs._enrich

    def tracked_enrich(self, job, files, tasks, snapshot_result, summary, pre_commit_existing):
        observed_batches.append(embedder.resolve_image_batch_size())
        return original_enrich(
            self, job, files, tasks, snapshot_result, summary, pre_commit_existing
        )

    monkeypatch.setattr(jobs, "_video_index_data", gated_video)
    monkeypatch.setattr(jobs.IndexJobs, "_enrich", tracked_enrich)
    with TestClient(create_app()) as client:
        first = client.put(
            SETTINGS,
            headers=OWNER,
            json={
                "expected_version": 1,
                "mode": "manual",
                "video_concurrency": 1,
                "hash_concurrency": 1,
                "embedding_batch_size": 8,
            },
        )
        assert first.status_code == 200, first.text
        created = _submit(client, "qin-720-manual-resume", hash_files=False)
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
            headers=OWNER,
            json={"expected_version": running["version"]},
        )
        assert cancelled.status_code == 200, cancelled.text
        gate.set()
        cancelled_job = _wait_job(client, job_id)
        assert cancelled_job["status"] == "cancelled", cancelled_job
        assert observed_batches and observed_batches[-1] == 8

        second = client.put(
            SETTINGS,
            headers=OWNER,
            json={
                "expected_version": 2,
                "mode": "manual",
                "video_concurrency": 2,
                "hash_concurrency": 2,
                "embedding_batch_size": 16,
            },
        )
        assert second.status_code == 200, second.text
        retried = client.post(
            f"{BASE}/workspace-jobs/{job_id}/retry",
            headers=OWNER,
            json={"expected_version": cancelled_job["version"]},
        )
        assert retried.status_code == 200, retried.text
        resumed = _wait_job(client, job_id)
    assert resumed["status"] == "succeeded", resumed
    assert resumed["result"]["enrich"]["video_concurrency"] == 2
    assert resumed["result"]["enrich"]["hash_concurrency"] == 2
    assert observed_batches[-1] == 16