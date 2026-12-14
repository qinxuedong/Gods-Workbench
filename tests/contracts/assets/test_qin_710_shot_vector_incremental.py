"""QIN-710（GitHub #944）：Pass 2 跳过未变更镜头向量、写锁边界解耦与 rebuild 向量复用回归测试。"""

from __future__ import annotations

from io import BytesIO
from pathlib import Path
from typing import Any, Dict, List

import pytest
from fastapi.testclient import TestClient
from PIL import Image

from gw.api.app import create_app
from gw.asset_registry import embedder as embedder_mod
from gw.asset_registry import index_jobs
from gw.asset_registry import repository as repo
from gw.core import storage
from gw.core.errors import CleanroomException
from gw.core.sqlite_vec_engine import SQLiteVecEngine

AUTH = {"Authorization": "Bearer cleanroom-test", "X-User-Role": "editor"}
SEGMENTS = [
    {"start_sec": 0.0, "end_sec": 2.0, "tags": ["海滨"], "summary": "镜头一"},
    {"start_sec": 2.0, "end_sec": 4.0, "tags": ["日出"], "summary": "镜头二"},
]


def _png_bytes(color: tuple[int, int, int]) -> bytes:
    buf = BytesIO()
    Image.new("RGB", (4, 4), color).save(buf, format="PNG")
    return buf.getvalue()


class _FakeEmbedder:
    """512 维确定性轻量伪嵌入器，记录 encode_image 调用时机。"""

    def __init__(
        self,
        model_id: str = embedder_mod.DEFAULT_MODEL_ID,
        *,
        data_root: str | Path | None = None,
        calls: List[bool] | None = None,
        in_lock_probe: Any = None,
        vec_value: float = 1.0,
    ) -> None:
        self.model_id = model_id
        self.model_version = "qin-710-test-v1"
        self.dimensions = embedder_mod.MODEL_SPECS[model_id]
        self._data_root = data_root
        self._calls = calls
        self._in_lock_probe = in_lock_probe
        self._vec_value = vec_value

    def encode_image(self, _frame: Any) -> List[float]:
        if self._calls is not None and callable(self._in_lock_probe):
            self._calls.append(bool(self._in_lock_probe()))
        return [self._vec_value] + [0.0] * (self.dimensions - 1)


class _TrackedState:
    """可追踪写锁作用域的内存注册表状态替身。"""

    def __init__(self, raw: Dict[str, Any]) -> None:
        self._raw = raw
        self.inside_mutate = False
        self.mutate_calls = 0

    def read(self) -> Dict[str, Any]:
        return self._raw

    def mutate(self, callback):
        self.mutate_calls += 1
        self.inside_mutate = True
        try:
            return callback(self._raw)
        finally:
            self.inside_mutate = False


def _prepare_video_env(
    monkeypatch,
    tmp_path: Path,
    raw: Dict[str, Any],
    *,
    decode_calls: List[bool],
    encode_calls: List[bool],
    state_holder: _TrackedState,
) -> Path:
    source_root = tmp_path / "source-root"
    source_root.mkdir(exist_ok=True)
    video_file = source_root / "sample.mp4"
    video_file.write_bytes(b"fake-video-bytes-for-qin-710")
    monkeypatch.setenv("GW_ALLOWED_ROOTS", str(source_root))

    with SQLiteVecEngine(":memory:") as probe:
        if not probe.vector_enabled:
            pytest.skip("sqlite-vec 当前不可用")

    monkeypatch.setattr(repo, "state", lambda: state_holder)
    monkeypatch.setattr(repo, "shot_vector_enabled", lambda: True)
    monkeypatch.setattr(repo, "shot_vector_model_status", lambda: {"ready": True})
    monkeypatch.setattr(
        embedder_mod,
        "LocalMultimodalEmbedder",
        lambda model_id=embedder_mod.DEFAULT_MODEL_ID, data_root=None, **_kw: _FakeEmbedder(
            model_id,
            data_root=data_root,
            calls=encode_calls,
            in_lock_probe=lambda: state_holder.inside_mutate,
        ),
    )

    frame_map = {
        1.0: _png_bytes((255, 0, 0)),
        3.0: _png_bytes((0, 0, 255)),
    }

    def _fake_decode(_source: Path, sample_sec: float) -> bytes:
        decode_calls.append(bool(state_holder.inside_mutate))
        return frame_map.get(round(sample_sec, 1), _png_bytes((0, 255, 0)))

    monkeypatch.setattr(index_jobs, "_decode_shot_vector_frame", _fake_decode)
    return source_root


def _scan_items(source_root: Path, segments: list[dict]) -> List[dict]:
    root_id = storage.root_identity_id(source_root)
    return [
        {
            "root_id": root_id,
            "storage_root_id": root_id,
            "display_path": "sample.mp4",
            "canonical_relpath": "sample.mp4",
            "name": "sample.mp4",
            "kind": "video",
            "size_bytes": 28,
            "sha256": "f" * 64,
            "hash_mode": "full",
            "scan_version": {"size_bytes": 28, "mtime_ns": 1000, "ino": 1, "dev": 1},
            "metadata": {"video_segments": segments},
        }
    ]


def test_pass2_skips_unchanged_assets_and_decouples_mutate_lock(monkeypatch, tmp_path: Path):
    """AC1/AC2/AC4.1：首轮建库不在 mutate 锁内编码；Pass 2 未变更资产 0 次抽帧与编码。"""
    raw: Dict[str, Any] = {"assets": {}, "revision": 0}
    state_holder = _TrackedState(raw)
    decode_calls: List[bool] = []
    encode_calls: List[bool] = []
    source_root = _prepare_video_env(
        monkeypatch,
        tmp_path,
        raw,
        decode_calls=decode_calls,
        encode_calls=encode_calls,
        state_holder=state_holder,
    )

    scanner = object.__new__(index_jobs.IndexJobs)
    monkeypatch.setattr(scanner, "_check", lambda *_args: None)

    presence_in_lock: List[bool] = []
    orig_presence = repo.search_index_presence

    def _tracked_presence(*, expected_model_id=None):
        presence_in_lock.append(bool(state_holder.inside_mutate))
        return orig_presence(expected_model_id=expected_model_id)

    monkeypatch.setattr(repo, "search_index_presence", _tracked_presence)

    pass1 = scanner._commit(
        {"job_id": "qin-710-p1", "attempt": 1, "_request": {"kind": "reindex"}},
        _scan_items(source_root, SEGMENTS),
    )
    assert pass1["indexed"] == 1
    assert len(decode_calls) == 2
    assert len(encode_calls) == 2
    # AC2：帧解码、向量编码与索引存在性预检均不得发生在 state().mutate() 持锁期间。
    assert presence_in_lock == [False]
    assert all(in_lock is False for in_lock in decode_calls)
    assert all(in_lock is False for in_lock in encode_calls)

    db_path = storage.data_root() / repo.ASSET_SEARCH_INDEX_FILENAME
    with SQLiteVecEngine(db_path) as engine:
        assert engine.shot_vector_count() == 2

    # Pass 2：源文件与元数据完全未变，重扫必须跳过编码并保持 0 新增/0 更新。
    decode_calls.clear()
    encode_calls.clear()
    pass2 = scanner._commit(
        {"job_id": "qin-710-p2", "attempt": 1, "_request": {"kind": "reindex"}},
        _scan_items(source_root, SEGMENTS),
    )
    assert pass2["indexed"] == 0
    assert pass2["updated"] == 0
    assert decode_calls == []
    assert encode_calls == []

    with SQLiteVecEngine(db_path) as engine:
        assert engine.shot_vector_count() == 2

    # Pass 3：仅当视频分段发生真实变化时才重新抽帧/编码，且仍必须在写锁外完成。
    updated_segments = [
        {"start_sec": 0.0, "end_sec": 2.0, "tags": ["海滨"], "summary": "镜头一"},
        {"start_sec": 2.0, "end_sec": 5.0, "tags": ["夜晚"], "summary": "镜头二变更"},
    ]
    pass3 = scanner._commit(
        {"job_id": "qin-710-p3", "attempt": 1, "_request": {"kind": "reindex"}},
        _scan_items(source_root, updated_segments),
    )
    assert pass3["updated"] == 1
    # 只有发生变化的第 2 个镜头被重新抽帧编码（未变更的第 1 个镜头直接复用）。
    assert decode_calls == [False]
    assert encode_calls == [False]


def test_rebuild_search_index_reuses_vectors_without_lock_or_redecoding(
    monkeypatch, tmp_path: Path
):
    """AC3/AC4.2：rebuild_search_index 不持 mutate 写锁且直接复刻既有向量，零抽帧重算。"""
    raw: Dict[str, Any] = {"assets": {}, "revision": 0}
    state_holder = _TrackedState(raw)
    decode_calls: List[bool] = []
    encode_calls: List[bool] = []
    source_root = _prepare_video_env(
        monkeypatch,
        tmp_path,
        raw,
        decode_calls=decode_calls,
        encode_calls=encode_calls,
        state_holder=state_holder,
    )

    scanner = object.__new__(index_jobs.IndexJobs)
    monkeypatch.setattr(scanner, "_check", lambda *_args: None)
    scanner._commit(
        {"job_id": "qin-710-seed", "attempt": 1, "_request": {"kind": "reindex"}},
        _scan_items(source_root, SEGMENTS),
    )

    # 重建期间绝不允许调用 state().mutate()，也不得重复调用帧解码或 CLIP 编码。
    mutate_before = state_holder.mutate_calls
    decode_calls.clear()
    encode_calls.clear()

    def _forbidden_decoder(_source: Path, _sample_sec: float) -> bytes:
        raise AssertionError("已有未变更镜头向量时 rebuild 不得重新抽帧")

    res = repo.rebuild_search_index(frame_decoder=_forbidden_decoder)
    assert state_holder.mutate_calls == mutate_before
    assert res["documents"] == 1
    assert res["shots"] == 2
    assert decode_calls == []
    assert encode_calls == []

    db_path = storage.data_root() / repo.ASSET_SEARCH_INDEX_FILENAME
    with SQLiteVecEngine(db_path) as engine:
        assert engine.shot_vector_count() == 2
        meta = engine.index_metadata()
        assert meta is not None
        assert meta.model_id == embedder_mod.DEFAULT_MODEL_ID


def test_partial_shot_vector_coverage_self_heals_on_pass2_and_receipt_reentry(
    monkeypatch, tmp_path: Path
):
    """P1：同一资产仅部分镜头有向量时，Pass 2 及同 receipt 重入均自愈补齐缺失镜头。"""
    raw: Dict[str, Any] = {"assets": {}, "revision": 0}
    state_holder = _TrackedState(raw)
    decode_calls: List[bool] = []
    encode_calls: List[bool] = []
    source_root = _prepare_video_env(
        monkeypatch,
        tmp_path,
        raw,
        decode_calls=decode_calls,
        encode_calls=encode_calls,
        state_holder=state_holder,
    )

    scanner = object.__new__(index_jobs.IndexJobs)
    monkeypatch.setattr(scanner, "_check", lambda *_args: None)
    seed_job = {"job_id": "qin-710-partial", "attempt": 1, "_request": {"kind": "reindex"}}
    scanner._commit(seed_job, _scan_items(source_root, SEGMENTS))

    db_path = storage.data_root() / repo.ASSET_SEARCH_INDEX_FILENAME
    asset_id = next(iter(raw["assets"]))
    with SQLiteVecEngine(db_path) as engine:
        shots = engine.list_shots(asset_id=asset_id)
        assert len(shots) == 2
        assert engine.shot_vector_count() == 2
        # 模拟中断仅写入第 0 个镜头、第 1 个镜头缺少向量（部分覆盖）。
        engine.replace_shot_embeddings(
            asset_id=asset_id,
            shot_index=1,
            content_hash=shots[1].content_hash,
            samples=[],
        )
        assert engine.shot_vector_count() == 1

    # 新 reindex Pass 2：源文件与元数据均未变，仅缺向量的第 1 个镜头应被锁外补齐，第 0 个镜头跳过。
    decode_calls.clear()
    encode_calls.clear()
    pass2 = scanner._commit(
        {"job_id": "qin-710-partial-heal", "attempt": 1, "_request": {"kind": "reindex"}},
        _scan_items(source_root, SEGMENTS),
    )
    assert pass2["indexed"] == 0
    assert pass2["updated"] == 0
    assert decode_calls == [False]
    assert encode_calls == [False]
    with SQLiteVecEngine(db_path) as engine:
        assert engine.shot_vector_count() == 2

    # 再次模拟同 (job_id, attempt) 命中既有 receipt 后的中断恢复重入，仍须锁外补齐缺口。
    with SQLiteVecEngine(db_path) as engine:
        shots = engine.list_shots(asset_id=asset_id)
        engine.replace_shot_embeddings(
            asset_id=asset_id,
            shot_index=1,
            content_hash=shots[1].content_hash,
            samples=[],
        )
        assert engine.shot_vector_count() == 1
    decode_calls.clear()
    encode_calls.clear()
    scanner._commit(seed_job, _scan_items(source_root, SEGMENTS))
    assert decode_calls == [False]
    assert encode_calls == [False]
    with SQLiteVecEngine(db_path) as engine:
        assert engine.shot_vector_count() == 2


def _setup_endpoint_rebuild_env(monkeypatch, tmp_path: Path) -> TestClient:
    source_root = tmp_path / "source-root"
    source_root.mkdir()
    (source_root / "sample.mp4").write_bytes(b"fake-video-bytes-for-endpoint")
    monkeypatch.setenv("GW_ALLOWED_ROOTS", str(source_root))

    client = TestClient(create_app())
    with SQLiteVecEngine(":memory:") as probe:
        if not probe.vector_enabled:
            pytest.skip("sqlite-vec 当前不可用")

    root_id = storage.root_identity_id(source_root)
    raw = repo.state().read()
    raw["assets"]["ast_0001"] = {
        "asset_id": "ast_0001",
        "id": "ast_0001",
        "root_id": root_id,
        "storage_root_id": root_id,
        "name": "sample.mp4",
        "kind": "video",
        "archived": False,
        "hidden": False,
        "version": 1,
        "created_at": "2026-12-14T00:00:00+00:00",
        "updated_at": "2026-12-14T00:00:00+00:00",
        "tags": [],
        "relations": [],
        "canonical_relpath": "sample.mp4",
        "metadata": {"video_segments": SEGMENTS},
    }
    repo.state().write(raw)

    db_path = storage.data_root() / repo.ASSET_SEARCH_INDEX_FILENAME
    if db_path.exists():
        db_path.unlink()

    monkeypatch.setattr(repo, "shot_vector_enabled", lambda: True)
    monkeypatch.setattr(repo, "shot_vector_model_status", lambda: {"ready": True})
    monkeypatch.setattr(
        index_jobs,
        "_decode_shot_vector_frame",
        lambda *_args: (_ for _ in ()).throw(
            AssertionError("HTTP rebuild 不得同步抽帧阻塞请求")
        ),
    )
    return client


def test_rebuild_endpoint_offloads_missing_vectors_to_background_job(
    monkeypatch, tmp_path: Path
):
    """AC3：SQLite 丢失后 HTTP /search-index/rebuild 秒级恢复文本/镜头并将向量补齐转入后台任务。"""
    client = _setup_endpoint_rebuild_env(monkeypatch, tmp_path)
    submitted: List[tuple[str, dict]] = []

    class _FakeJobs:
        def submit(self, kind, payload, _actor, _key):
            submitted.append((kind, dict(payload)))
            return {"job_id": "job_index_99990001"}

    monkeypatch.setattr(index_jobs, "service", lambda: _FakeJobs())

    resp = client.post("/api/asset-registry/search-index/rebuild", headers=AUTH)
    assert resp.status_code == 200, resp.text
    body = resp.json()
    assert body["rebuilt"] is True
    assert body["documents"] == 1
    assert body["shots"] == 2
    assert body["vector_job_id"] == "job_index_99990001"
    assert body["vector_backfill"] == "queued"
    assert submitted == [("shot_vectors", {})]


@pytest.mark.parametrize(
    ("exc", "expected_reason"),
    [
        (CleanroomException(429, "INDEX_QUEUE_FULL", "索引任务容量已满"), "INDEX_QUEUE_FULL"),
        (RuntimeError("executor down"), "INDEX_EXECUTOR_UNAVAILABLE"),
        (ValueError("unexpected bug"), "SHOT_VECTOR_BACKFILL_SUBMIT_FAILED"),
    ],
)
def test_rebuild_endpoint_surfaces_deferred_vector_backfill_on_submit_failure(
    monkeypatch, tmp_path: Path, exc: Exception, expected_reason: str
):
    """P2：后台补齐提交失败时，不得静默吞错或把已重建的库错报 500，须显式返回 deferred 与 data_gaps。"""
    client = _setup_endpoint_rebuild_env(monkeypatch, tmp_path)

    class _FailingJobs:
        def submit(self, *_args, **_kwargs):
            raise exc

    monkeypatch.setattr(index_jobs, "service", lambda: _FailingJobs())

    resp = client.post("/api/asset-registry/search-index/rebuild", headers=AUTH)
    assert resp.status_code == 200, resp.text
    body = resp.json()
    assert body["rebuilt"] is True
    assert body["documents"] == 1
    assert body["shots"] == 2
    assert "vector_job_id" not in body
    assert body["vector_backfill"] == "deferred"
    assert body["vector_backfill_reason"] == expected_reason
    assert body["data_gaps"] == ["SHOT_VECTORS_BACKFILL_DEFERRED"]
