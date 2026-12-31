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

"""QIN-721：跨根搬家与本地拷至 NAS 时的哈希/切镜/镜头向量成果复用契约。"""

import copy
import hashlib
import json
import struct
import threading
import time
from pathlib import Path

import pytest
from fastapi.testclient import TestClient

from gw.api.app import create_app
from gw.asset_registry import embedder as embedder_module
from gw.asset_registry import index_jobs as jobs
from gw.asset_registry import repository as repo
from gw.core import storage
from gw.core.sqlite_vec_engine import SQLiteVecEngine

BASE = "/api/asset-registry"
ADMIN = {"Authorization": "Bearer qin721-owner", "X-User-Role": "admin"}

SEGMENTS = [
    {
        "start_sec": 0.0,
        "end_sec": 1.5,
        "duration_sec": 1.5,
        "width": 1920,
        "height": 1080,
        "codec": "h264",
        "bit_rate": 1000,
        "container": "mp4",
        "source_url": None,
        "tags": [],
        "thumbnail": None,
    },
    {
        "start_sec": 1.5,
        "end_sec": 3.0,
        "duration_sec": 1.5,
        "width": 1920,
        "height": 1080,
        "codec": "h264",
        "bit_rate": 1000,
        "container": "mp4",
        "source_url": None,
        "tags": [],
        "thumbnail": None,
    },
]
VIDEO_METADATA = {
    "width": 1920,
    "height": 1080,
    "duration_sec": 3.0,
    "codec": "h264",
    "bit_rate": 1000,
    "container": "mp4",
    "source_url": None,
    "scene_detection_status": "complete",
    "keyframe_status": "pending",
    "frame_rate": 25.0,
}


@pytest.fixture(autouse=True)
def index_runtime(tmp_path, monkeypatch):
    admitted = tmp_path / "admitted"
    admitted.mkdir()
    (admitted / "seed.txt").write_text("allowed", encoding="utf-8")
    monkeypatch.setenv("GW_AUTH_MODE", "local")
    monkeypatch.setenv("GW_DATA_DIR", str(tmp_path / "gw-data"))
    monkeypatch.setenv("GW_ALLOWED_ROOTS", str(admitted))
    monkeypatch.delenv("GW_INDEX_ENRICH_CONCURRENCY", raising=False)
    if jobs._default:
        jobs._default.shutdown()
    jobs._default = None
    yield tmp_path
    if jobs._default:
        jobs._default.shutdown()
    jobs._default = None


def _register(client, folder, *, source_id, key):
    settings = client.get("/api/storage-settings", headers=ADMIN)
    assert settings.status_code == 200, settings.text
    response = client.post(
        BASE + "/reindex",
        headers={**ADMIN, "Idempotency-Key": key},
        json={
            "background": True,
            "hash_files": True,
            "max_files": 250000,
            "roots": [source_id],
            "register_root": {
                "id": source_id,
                "name": f"QIN-721 {source_id}",
                "path": str(folder),
                "expected_version": settings.json()["revision"],
                "authorize_root": True,
            },
        },
    )
    assert response.status_code == 202, response.text
    return response.json()["job_id"]


def _wait_job(client, job_id, timeout=15):
    deadline = time.monotonic() + timeout
    while time.monotonic() < deadline:
        response = client.get(BASE + "/workspace-jobs/" + job_id, headers=ADMIN)
        assert response.status_code == 200, response.text
        job = response.json()["job"]
        if job["status"] in jobs.TERMINAL:
            return job
        time.sleep(0.02)
    pytest.fail("QIN-721 索引任务未按时终结")


def _asset_by_storage_root(source_id, relpath=None):
    assets = repo.state().read()["assets"]
    matches = [
        dict(asset)
        for asset in assets.values()
        if asset.get("storage_root_id") == source_id
        and (relpath is None or asset.get("canonical_relpath") == relpath)
    ]
    assert len(matches) == 1, matches
    return matches[0]


def _patch_video(monkeypatch):
    calls = []

    def fake_video(path):
        calls.append(str(path))
        return (
            {
                "video_segments": copy.deepcopy(SEGMENTS),
                "video_metadata": copy.deepcopy(VIDEO_METADATA),
            },
            3.0,
        )

    monkeypatch.setattr(jobs, "_video_index_data", fake_video)
    return calls


def _patch_hash_counter(monkeypatch):
    calls = []
    original = jobs.IndexJobs._hash

    def counted(self, *args, **kwargs):
        calls.append(str(args[2] if len(args) > 2 else kwargs.get("path")))
        return original(self, *args, **kwargs)

    monkeypatch.setattr(jobs.IndexJobs, "_hash", counted)
    return calls


def _make_source_tree(root: Path):
    root.mkdir(parents=True, exist_ok=True)
    video_bytes = (b"qin-721-video-payload-" * 8192) + b"tail"
    (root / "clip.mp4").write_bytes(video_bytes)
    (root / "poster.png").write_bytes((b"qin-721-image-payload-" * 4096) + b"end")
    return video_bytes


def test_qin_721_cross_root_reuses_hash_and_scene_metadata(tmp_path, monkeypatch):
    video_calls = _patch_video(monkeypatch)
    hash_calls = _patch_hash_counter(monkeypatch)
    source_dir = tmp_path / "local-library"
    video_bytes = _make_source_tree(source_dir)
    copied_dir = tmp_path / "nas-copy"
    copied_dir.mkdir()
    for name in ("clip.mp4", "poster.png"):
        (copied_dir / name).write_bytes((source_dir / name).read_bytes())
    before_stats = {
        name: (source_dir / name).stat() for name in ("clip.mp4", "poster.png")
    }
    before_bytes = {
        name: (source_dir / name).read_bytes()
        for name in ("clip.mp4", "poster.png")
    }

    with TestClient(create_app()) as client:
        job_a = _wait_job(
            client, _register(client, source_dir, source_id="qin721_src", key="reg-src")
        )
        assert job_a["status"] == "succeeded", job_a
        asset_a = _asset_by_storage_root("qin721_src", "clip.mp4")
        assert asset_a["sha256"] == hashlib.sha256(video_bytes).hexdigest()
        assert asset_a["content_fingerprint"]
        assert asset_a["metadata"]["video_metadata"]["scene_detection_status"] == "complete"
        assert asset_a["metadata"]["video_segments"] == SEGMENTS
        assert len(video_calls) == 1
        hash_calls_after_a = len(hash_calls)
        assert hash_calls_after_a >= 2

        # 先确保旧根已登记允许根，再登记新挂载（拷贝到 NAS 的新路径）。
        job_b = _wait_job(
            client, _register(client, copied_dir, source_id="qin721_nas", key="reg-nas")
        )
        assert job_b["status"] == "succeeded", job_b
        reuse = job_b["result"]["reuse"]
        assert reuse["reused"] == 2, reuse
        assert reuse["pending_compute"] == 0, reuse
        assert reuse["hash_reused"] == 2, reuse
        assert reuse["video_reused"] == 1, reuse
        assert reuse["ambiguous"] == 0, reuse
        assert reuse["root_ids"] or reuse["storage_root_ids"]
        asset_b = _asset_by_storage_root("qin721_nas", "clip.mp4")
        assert asset_b["sha256"] == asset_a["sha256"]
        assert asset_b["hash_mode"] == "full"
        assert asset_b["content_fingerprint"] == asset_a["content_fingerprint"]
        assert asset_b["metadata"]["video_segments"] == SEGMENTS
        assert asset_b["metadata"]["video_metadata"]["scene_detection_status"] == "complete"
        assert asset_b["duration"] == asset_a["duration"] == 3.0
        assert asset_b["width"] == 1920 and asset_b["height"] == 1080
        assert asset_b["frame_rate"] == 25.0
        assert len(video_calls) == 1, "命中复用后不应重跑 ffmpeg 切镜"
        assert len(hash_calls) == hash_calls_after_a, "命中复用后不应重跑全量哈希"

    for name in ("clip.mp4", "poster.png"):
        after = (source_dir / name).stat()
        assert (source_dir / name).read_bytes() == before_bytes[name]
        assert after.st_size == before_stats[name].st_size
        assert after.st_mtime_ns == before_stats[name].st_mtime_ns


def test_qin_721_reuses_shot_vectors_without_encoding(tmp_path, monkeypatch):
    video_calls = _patch_video(monkeypatch)
    hash_calls = _patch_hash_counter(monkeypatch)
    source_dir = tmp_path / "local-library"
    _make_source_tree(source_dir)
    copied_dir = tmp_path / "nas-copy"
    copied_dir.mkdir()
    (copied_dir / "clip.mp4").write_bytes((source_dir / "clip.mp4").read_bytes())

    with TestClient(create_app()) as client:
        job_a = _wait_job(
            client, _register(client, source_dir, source_id="qin721_src", key="reg-src")
        )
        assert job_a["status"] == "succeeded", job_a
        asset_a = _asset_by_storage_root("qin721_src", "clip.mp4")
        asset_a_id = asset_a["asset_id"]

        db_path = storage.data_root() / repo.ASSET_SEARCH_INDEX_FILENAME
        assert db_path.is_file()
        rows_a, _ = repo._asset_shot_rows(asset_a)
        assert len(rows_a) == 2
        seeded = [0.25] * embedder_module.MODEL_SPECS[embedder_module.DEFAULT_MODEL_ID]
        with SQLiteVecEngine(db_path) as engine:
            if not engine.vector_enabled:
                pytest.skip("sqlite-vec 当前不可用")
            engine.switch_embedding_model(
                model_id=embedder_module.DEFAULT_MODEL_ID,
                model_version="main",
                dimensions=embedder_module.MODEL_SPECS[
                    embedder_module.DEFAULT_MODEL_ID
                ],
            )
            for row in rows_a:
                assert engine.replace_shot_embeddings(
                    asset_id=asset_a_id,
                    shot_index=row["shot_index"],
                    content_hash=row["content_hash"],
                    samples=[
                        {
                            "sample_index": 0,
                            "sample_sec": row["start_sec"] + 0.1,
                            "embedding": seeded,
                        }
                    ],
                )

        monkeypatch.setattr(repo, "shot_vector_enabled", lambda: True)
        monkeypatch.setattr(
            repo,
            "shot_vector_model_status",
            lambda: {"ready": True, "model_id": embedder_module.DEFAULT_MODEL_ID},
        )
        encode_calls = []

        class FakeEmbedder:
            model_id = embedder_module.DEFAULT_MODEL_ID
            model_version = "main"
            dimensions = embedder_module.MODEL_SPECS[embedder_module.DEFAULT_MODEL_ID]
            batch_size = None

            def __init__(self, *args, **kwargs):
                pass

            def encode_images(self, frames):
                encode_calls.append(len(frames))
                return [seeded for _ in frames]

            def encode_image(self, frame):
                encode_calls.append(1)
                return seeded

        monkeypatch.setattr(
            embedder_module, "LocalMultimodalEmbedder", FakeEmbedder
        )
        before_hash_calls = len(hash_calls)
        job_b = _wait_job(
            client, _register(client, copied_dir, source_id="qin721_nas", key="reg-nas")
        )
        assert job_b["status"] == "succeeded", job_b
        reuse = job_b["result"]["reuse"]
        assert reuse["reused"] == 1, reuse
        assert reuse["pending_compute"] == 0, reuse
        assert reuse["hash_reused"] == 1, reuse
        assert reuse["video_reused"] == 1, reuse
        assert len(video_calls) == 1
        assert len(hash_calls) == before_hash_calls
        assert encode_calls == [], "命中镜头向量复用后不应触发向量编码"
        asset_b = _asset_by_storage_root("qin721_nas", "clip.mp4")
        assert asset_b["sha256"] == asset_a["sha256"]

        with SQLiteVecEngine(db_path) as engine, engine._lock:
            rows_b = engine._db.execute(
                """SELECT s.shot_index, er.content_hash, er.sample_index, v.embedding
                       FROM mvp1_shot_embedding_rows er
                       JOIN mvp1_shots s
                         ON s.row_id = er.shot_row_id
                        AND s.content_hash = er.content_hash
                       JOIN mvp1_shot_vectors v ON v.rowid = er.embedding_id
                       WHERE s.asset_id = ?
                       ORDER BY s.shot_index, er.sample_index""",
                (asset_b["asset_id"],),
            ).fetchall()
        expected_blob = struct.pack(f"<{len(seeded)}f", *seeded)
        assert len(rows_b) == 2
        assert {str(row[1]) for row in rows_b} == {
            str(row["content_hash"]) for row in rows_a
        }
        for row in rows_b:
            assert bytes(row[3]) == expected_blob


def test_qin_721_ambiguous_fingerprint_falls_back_to_normal_enrichment(
    tmp_path, monkeypatch
):
    video_calls = _patch_video(monkeypatch)
    hash_calls = _patch_hash_counter(monkeypatch)
    source_dir = tmp_path / "local-library"
    video_bytes = _make_source_tree(source_dir)
    copied_dir = tmp_path / "nas-copy"
    copied_dir.mkdir()
    (copied_dir / "clip.mp4").write_bytes(video_bytes)

    with TestClient(create_app()) as client:
        job_a = _wait_job(
            client, _register(client, source_dir, source_id="qin721_src", key="reg-src")
        )
        assert job_a["status"] == "succeeded", job_a
        asset_a = _asset_by_storage_root("qin721_src", "clip.mp4")
        fingerprint = asset_a["content_fingerprint"]
        size_bytes = asset_a["size_bytes"]

        # 注入同指纹但全量 sha256 冲突的第二个候选：必须判定歧义并回退。
        conflicting_sha = "b" * 64
        synthetic = repo._plain_asset(
            "ast_9999",
            "conflict.mp4",
            "indexed",
            root_id="qin721_conflict_root",
            storage_root_id="qin721_conflict_source",
            display_path="conflict.mp4",
            canonical_relpath="conflict.mp4",
            size_bytes=size_bytes,
            content_fingerprint=fingerprint,
            sha256=conflicting_sha,
            hash_mode=jobs.HASH_MODE_FULL,
            metadata=copy.deepcopy(asset_a["metadata"]),
            duration=asset_a.get("duration"),
        )
        repo.state().mutate(lambda raw: raw["assets"].__setitem__("ast_9999", synthetic))
        before_video_calls = len(video_calls)
        before_hash_calls = len(hash_calls)

        job_b = _wait_job(
            client, _register(client, copied_dir, source_id="qin721_nas", key="reg-nas")
        )
        assert job_b["status"] == "succeeded", job_b
        reuse = job_b["result"]["reuse"]
        assert reuse["ambiguous"] == 1, reuse
        assert reuse["reused"] == 0, reuse
        assert reuse["pending_compute"] >= 1, reuse
        assert reuse["hash_reused"] == 0, reuse
        assert reuse["video_reused"] == 0, reuse
        assert len(video_calls) == before_video_calls + 1
        assert len(hash_calls) > before_hash_calls
        asset_b = _asset_by_storage_root("qin721_nas", "clip.mp4")
        assert asset_b["sha256"] == hashlib.sha256(video_bytes).hexdigest()
        assert asset_b["sha256"] != conflicting_sha
        assert asset_b["metadata"]["video_segments"] == SEGMENTS


def test_qin_721_unreadable_fingerprint_falls_back_to_normal_enrichment(
    tmp_path, monkeypatch
):
    video_calls = _patch_video(monkeypatch)
    hash_calls = _patch_hash_counter(monkeypatch)
    source_dir = tmp_path / "local-library"
    video_bytes = _make_source_tree(source_dir)
    copied_dir = tmp_path / "nas-copy"
    copied_dir.mkdir()
    for name in ("clip.mp4", "poster.png"):
        (copied_dir / name).write_bytes((source_dir / name).read_bytes())

    with TestClient(create_app()) as client:
        job_a = _wait_job(
            client, _register(client, source_dir, source_id="qin721_src", key="reg-src")
        )
        assert job_a["status"] == "succeeded", job_a
        before_video_calls = len(video_calls)
        before_hash_calls = len(hash_calls)
        original_fingerprint = jobs.IndexJobs._content_fingerprint

        def failing_fingerprint(self, job_id, attempt, path, expected):
            if str(path).startswith(str(copied_dir)):
                raise OSError("模拟源盘采样不可读")
            return original_fingerprint(self, job_id, attempt, path, expected)

        monkeypatch.setattr(
            jobs.IndexJobs, "_content_fingerprint", failing_fingerprint
        )
        job_b = _wait_job(
            client, _register(client, copied_dir, source_id="qin721_nas", key="reg-nas")
        )
        assert job_b["status"] == "succeeded", job_b
        reuse = job_b["result"]["reuse"]
        assert reuse["fingerprint_unavailable"] == 2, reuse
        assert reuse["reused"] == 0, reuse
        assert reuse["pending_compute"] == 2, reuse
        assert len(video_calls) == before_video_calls + 1
        assert len(hash_calls) >= before_hash_calls + 2
        asset_b = _asset_by_storage_root("qin721_nas", "clip.mp4")
        assert asset_b["sha256"] == hashlib.sha256(video_bytes).hexdigest()
        assert "content_fingerprint" not in asset_b
        assert asset_b["metadata"]["video_segments"] == SEGMENTS


def test_qin_721_fingerprint_sampling_is_readonly_and_content_sensitive(
    tmp_path, monkeypatch
):
    scanner = object.__new__(jobs.IndexJobs)
    scanner.condition = threading.Condition(threading.RLock())
    monkeypatch.setattr(scanner, "_checkpoint", lambda *_args, **_kwargs: None)

    path = tmp_path / "payload.bin"
    payload = bytearray(b"A" * (256 * 1024))
    path.write_bytes(bytes(payload))
    before = path.stat()
    digest = scanner._content_fingerprint("job", "1", path, before)
    after = path.stat()
    assert path.read_bytes() == bytes(payload)
    assert after.st_size == before.st_size
    assert after.st_mtime_ns == before.st_mtime_ns

    copy_path = tmp_path / "copy.bin"
    copy_path.write_bytes(bytes(payload))
    assert scanner._content_fingerprint(
        "job", "1", copy_path, copy_path.lstat()
    ) == digest

    for offset in (0, len(payload) // 2, len(payload) - 1):
        mutated = bytearray(payload)
        mutated[offset] ^= 0xFF
        changed_path = tmp_path / f"changed-{offset}.bin"
        changed_path.write_bytes(bytes(mutated))
        changed_digest = scanner._content_fingerprint(
            "job", "1", changed_path, changed_path.lstat()
        )
        assert changed_digest != digest, f"采样偏移 {offset} 应影响指纹"


def test_qin_721_resolve_reuse_match_rules():
    identity = ("root-target", "clip.mp4")
    base = {
        "fingerprint": "f" * 64,
        "asset_id": "ast_0001",
        "root_id": "root-src",
        "canonical_relpath": "clip.mp4",
        "size_bytes": 100,
        "full_sha256": "a" * 64,
        "video_signature": "sig-a",
        "video_payload_json": json.dumps(
            {
                "video_segments": SEGMENTS,
                "video_metadata": VIDEO_METADATA,
                "duration": 3.0,
            }
        ),
    }
    same = {**base, "asset_id": "ast_0002"}
    conflict = {**base, "asset_id": "ast_0003", "full_sha256": "b" * 64}
    other_size = {**base, "asset_id": "ast_0004", "size_bytes": 101}

    matched = jobs._resolve_reuse_match(
        [base, same, other_size], size_bytes=100, identity=identity
    )
    assert matched["full_sha256"] == "a" * 64
    assert matched["video"]["video_segments"] == SEGMENTS
    assert matched["ambiguous"] is False

    ambiguous = jobs._resolve_reuse_match(
        [base, conflict], size_bytes=100, identity=identity
    )
    assert ambiguous == {
        "full_sha256": None,
        "video": None,
        "ambiguous": True,
        "video_ambiguous": False,
    }
    assert (
        jobs._resolve_reuse_match([base], size_bytes=100, identity=("root-src", "clip.mp4"))
        is None
    )
    video_conflict = jobs._resolve_reuse_match(
        [base, {**same, "asset_id": "ast_0005", "video_signature": "sig-b"}],
        size_bytes=100,
        identity=identity,
    )
    assert video_conflict["full_sha256"] == "a" * 64
    assert video_conflict["video"] is None
    assert video_conflict["video_ambiguous"] is True


def test_qin_721_directory_settings_shows_reuse_stats_contract():
    settings_dir = (
        Path(__file__).resolve().parents[3]
        / "web"
        / "js"
        / "modules"
        / "asset-manager"
    )
    source = "\n".join(
        p.read_text(encoding="utf-8")
        for p in sorted(settings_dir.glob("settings*.js"))
    )
    for marker in (
        "rootReuseStatsFromRegistry",
        "formatRootReuseStatsText",
        "result?.reuse",
        "命中复用",
        "新增待算",
        "data-root-reuse-stats",
        "data-root-reuse-summary",
        "data-directory-reuse-summary",
    ):
        assert marker in source, f"settings.js 缺少目录设置复用统计标记: {marker}"