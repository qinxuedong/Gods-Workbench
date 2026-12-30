"""QIN-786 (#1128)：/search-index/rebuild 自动向量补录不被内置无效 local 别名阻断。

覆盖场景：
1. AC1：存在内置无效 `local` 占位别名（`root=None`、`availability="invalid"`、
   `availability_reason="MOUNT_NOT_FOUND"`）且至少存在一个有效允许根时，
   `POST /api/asset-registry/search-index/rebuild` 成功排队 `vector_backfill="queued"`
   并返回 `vector_job_id`，不出现 `MOUNT_NOT_FOUND` / `SHOT_VECTORS_BACKFILL_DEFERRED`。
2. AC2：当确实没有任何可用来源根时（仅有内置无效 `local` 或全无已登记来源），
   `/search-index/rebuild` 仍显式返回 `vector_backfill="deferred"` 与明确原因
   `INDEX_SOURCE_NOT_AVAILABLE` 及 `data_gaps=["SHOT_VECTORS_BACKFILL_DEFERRED"]`，不静默吞错。
3. 边界防回归：
   - 显式传入 `roots=["local"]` 时，内置无效 `local` 仍返回 `409 MOUNT_NOT_FOUND`；
   - 非内置无效来源（如允许根外路径 `MOUNT_OUTSIDE_ALLOWED_ROOTS`）默认选根时仍拦截并返回 `deferred`；
   - `_run_shot_vector_rebuild` 扫描可见视频资产时，将 `mounted_asset_hidden_filter` 与
     `removed_root_ids_for_search` 提升到循环外仅计算一次。
"""

from __future__ import annotations

from pathlib import Path

import pytest
from fastapi.testclient import TestClient

from gw.api import routes_asset_registry
from gw.api.app import create_app
from gw.asset_registry import index_jobs
from gw.asset_registry import repository as repo
from gw.core import storage
from gw.core.errors import CleanroomException
from gw.core.sqlite_vec_engine import SQLiteVecEngine
from gw.settings import service as settings_service_module
from gw.settings.models import StorageAllowedRootRequest
from gw.settings.service import StorageAllowedRootsService, StorageSettingsService

AUTH = {"Authorization": "Bearer cleanroom-test", "X-User-Role": "editor"}


def _test_actor():
    return routes_asset_registry._edit_auth("Bearer cleanroom-test", "editor")


def _seed_video_asset_with_missing_vectors(
    root: Path,
    *,
    asset_id: str = "ast_qin786_video_01",
    rel_name: str = "clip.mp4",
) -> str:
    video_file = root / rel_name
    video_file.write_bytes(b"fake-video-content-qin-786")
    root_id = storage.root_identity_id(root)
    asset = repo._plain_asset(
        asset_id,
        "QIN-786 镜头向量测试视频",
        "video",
        root_id=root_id,
        storage_root_id=root_id,
        canonical_relpath=rel_name,
        display_path=rel_name,
        is_remote=False,
    )
    asset["metadata"] = {
        "duration_seconds": 6.0,
        "video_segments": [
            {"index": 0, "start_sec": 0.0, "end_sec": 3.0, "description": "远景开场"},
            {"index": 1, "start_sec": 3.0, "end_sec": 6.0, "description": "特写收尾"},
        ],
    }
    repo.state().mutate(lambda state: state["assets"].update({asset_id: asset}))
    return root_id


def _configure_rebuild_env(
    monkeypatch: pytest.MonkeyPatch,
    tmp_path: Path,
    *,
    with_valid_root: bool,
    with_builtin_invalid_local: bool,
    extra_roots: list[Path] | None = None,
) -> tuple[TestClient, index_jobs.IndexJobs, str | None]:
    monkeypatch.setenv("GW_RUNTIME_MODE", "test")
    monkeypatch.setenv("GW_DATA_DIR", str(tmp_path / "data"))
    monkeypatch.setattr(repo, "shot_vector_enabled", lambda: True)
    monkeypatch.setattr(
        repo,
        "shot_vector_model_status",
        lambda: {"enabled": True, "ready": True, "model_id": "test-clip"},
    )
    monkeypatch.setattr(
        routes_asset_registry,
        "_decode_shot_vector_frame",
        lambda *_args: (_ for _ in ()).throw(
            AssertionError("HTTP rebuild 不得同步抽帧阻塞请求")
        ),
    )

    roots_service = StorageAllowedRootsService()
    valid_root_id: str | None = None
    valid_root: Path | None = None
    version = 1
    if with_valid_root:
        valid_root = tmp_path / "library_main"
        valid_root.mkdir(parents=True, exist_ok=True)
        roots_service.add_root(
            StorageAllowedRootRequest(path=str(valid_root), expected_version=version)
        )
        version += 1
        valid_root_id = _seed_video_asset_with_missing_vectors(valid_root)

    for idx, extra_path in enumerate(extra_roots or []):
        extra_path.mkdir(parents=True, exist_ok=True)
        roots_service.add_root(
            StorageAllowedRootRequest(path=str(extra_path), expected_version=version)
        )
        version += 1
        _seed_video_asset_with_missing_vectors(
            extra_path,
            asset_id=f"ast_qin786_extra_{idx}",
            rel_name=f"extra_{idx}.mp4",
        )

    settings = StorageSettingsService()
    monkeypatch.setattr(settings_service_module, "default_storage_settings_service", settings)
    if with_builtin_invalid_local:
        # 模拟隔离实例：configured=True 且 dirs.local 为空字符串，
        # _build_local_libraries 产出内置 local 占位（path="" -> _roots() 标 invalid/MOUNT_NOT_FOUND）。
        extra_entries = (
            [{"id": "src_main", "kind": "custom", "name": "主素材库", "path": str(valid_root)}]
            if valid_root is not None
            else []
        )
        settings._state.mutate(
            lambda state: state.update(
                {
                    "configured": True,
                    "dirs": {"local": ""},
                    "extra_local_entries": extra_entries,
                }
            )
        )

    jobs_service = index_jobs.IndexJobs()
    monkeypatch.setattr(index_jobs, "service", lambda: jobs_service)
    # 避免后台线程在测试结束后继续访问已清理的 tmp_path，仅验证真实入队请求载荷。
    monkeypatch.setattr(jobs_service, "_dispatch", lambda _job: None)

    app = create_app()
    client = TestClient(app)
    return client, jobs_service, valid_root_id


def test_rebuild_queues_shot_vectors_when_builtin_local_invalid_and_valid_root_exists(
    monkeypatch: pytest.MonkeyPatch, tmp_path: Path
):
    """AC1：存在内置无效 local 别名且存在有效挂载根时，/search-index/rebuild 成功排队向量补录。"""
    client, jobs_service, valid_root_id = _configure_rebuild_env(
        monkeypatch,
        tmp_path,
        with_valid_root=True,
        with_builtin_invalid_local=True,
    )
    # 确认复现前提：_roots() 确实包含内置无效 local 别名（MOUNT_NOT_FOUND）和有效挂载根。
    _canonical, aliases = index_jobs._roots()
    assert "local" in aliases
    assert aliases["local"]["root"] is None
    assert aliases["local"]["availability"] == "invalid"
    assert aliases["local"]["availability_reason"] == "MOUNT_NOT_FOUND"
    assert valid_root_id is not None and aliases[valid_root_id]["availability"] == "available"

    resp = client.post("/api/asset-registry/search-index/rebuild", headers=AUTH)
    assert resp.status_code == 200, resp.text
    body = resp.json()
    assert body["rebuilt"] is True
    assert body["documents"] == 1
    assert body["shots"] == 2
    assert body["vector_backfill"] == "queued"
    assert body.get("vector_job_id")
    assert body["data_gaps"] == []
    assert "vector_backfill_reason" not in body

    stored_job = jobs_service.store.read()["jobs"][body["vector_job_id"]]
    assert stored_job["job_type"] == "asset.shot_vectors"
    assert stored_job["_request"]["kind"] == "shot_vectors"
    assert stored_job["_request"]["roots"] == [valid_root_id]
    assert "local" not in stored_job["_request"]["roots"]


def test_rebuild_defers_with_explicit_reason_when_only_builtin_invalid_local_exists(
    monkeypatch: pytest.MonkeyPatch, tmp_path: Path
):
    """AC2：仅有内置无效 local 别名而没有任何可用来源根时，返回 deferred 与明确原因。"""
    client, _jobs_service, _valid_root_id = _configure_rebuild_env(
        monkeypatch,
        tmp_path,
        with_valid_root=False,
        with_builtin_invalid_local=True,
    )
    # 写入一条已登记但所属根不可用的缺向量视频，使 rebuild 后 count_shots_missing_vectors() > 0。
    orphan = repo._plain_asset(
        "ast_qin786_orphan",
        "孤立测试视频",
        "video",
        root_id="root_removed_or_missing",
        storage_root_id="root_removed_or_missing",
        canonical_relpath="orphan.mp4",
        display_path="orphan.mp4",
        is_remote=False,
    )
    orphan["metadata"] = {
        "duration_seconds": 4.0,
        "video_segments": [
            {"index": 0, "start_sec": 0.0, "end_sec": 4.0, "description": "无可用根镜头"},
        ],
    }
    repo.state().mutate(lambda state: state["assets"].update({orphan["asset_id"]: orphan}))

    resp = client.post("/api/asset-registry/search-index/rebuild", headers=AUTH)
    assert resp.status_code == 200, resp.text
    body = resp.json()
    assert body["rebuilt"] is True
    assert "vector_job_id" not in body
    assert body["vector_backfill"] == "deferred"
    assert body["vector_backfill_reason"] == "INDEX_SOURCE_NOT_AVAILABLE"
    assert body["data_gaps"] == ["SHOT_VECTORS_BACKFILL_DEFERRED"]


def test_rebuild_defers_when_no_roots_and_no_local_libraries_configured(
    monkeypatch: pytest.MonkeyPatch, tmp_path: Path
):
    """AC2：未配置任何允许根与本地素材库时，同样返回 deferred 与 INDEX_SOURCE_NOT_AVAILABLE。"""
    client, _jobs_service, _valid_root_id = _configure_rebuild_env(
        monkeypatch,
        tmp_path,
        with_valid_root=False,
        with_builtin_invalid_local=False,
    )
    orphan = repo._plain_asset(
        "ast_qin786_no_roots",
        "无来源根测试视频",
        "video",
        root_id="root_none",
        storage_root_id="root_none",
        canonical_relpath="none.mp4",
        display_path="none.mp4",
        is_remote=False,
    )
    orphan["metadata"] = {
        "duration_seconds": 3.0,
        "video_segments": [
            {"index": 0, "start_sec": 0.0, "end_sec": 3.0, "description": "单镜头"},
        ],
    }
    repo.state().mutate(lambda state: state["assets"].update({orphan["asset_id"]: orphan}))

    resp = client.post("/api/asset-registry/search-index/rebuild", headers=AUTH)
    assert resp.status_code == 200, resp.text
    body = resp.json()
    assert body["rebuilt"] is True
    assert "vector_job_id" not in body
    assert body["vector_backfill"] == "deferred"
    assert body["vector_backfill_reason"] == "INDEX_SOURCE_NOT_AVAILABLE"
    assert body["data_gaps"] == ["SHOT_VECTORS_BACKFILL_DEFERRED"]


def test_explicit_local_root_and_outside_local_path_still_rejected(
    monkeypatch: pytest.MonkeyPatch, tmp_path: Path
):
    """边界防回归：显式指定无效 local 或用户配置允许根外路径时仍严格报错，不静默放行。"""
    client, jobs_service, _valid_root_id = _configure_rebuild_env(
        monkeypatch,
        tmp_path,
        with_valid_root=True,
        with_builtin_invalid_local=True,
    )

    # 1) 显式传入 roots=["local"] 仍必须报 409 MOUNT_NOT_FOUND
    with pytest.raises(CleanroomException) as exc_info:
        jobs_service.submit(
            "shot_vectors",
            {"roots": ["local"]},
            _test_actor(),
            "explicit-invalid-local",
        )
    assert exc_info.value.status_code == 409
    assert exc_info.value.code == "MOUNT_NOT_FOUND"

    # 2) 用户把 dirs.local 显式指向允许根之外的绝对目录 -> availability_reason=MOUNT_OUTSIDE_ALLOWED_ROOTS
    outside = tmp_path / "outside_dir"
    outside.mkdir(parents=True, exist_ok=True)
    settings_service_module.default_storage_settings_service._state.mutate(
        lambda state: state["dirs"].update({"local": str(outside)})
    )
    resp = client.post("/api/asset-registry/search-index/rebuild", headers=AUTH)
    assert resp.status_code == 200, resp.text
    body = resp.json()
    assert body["rebuilt"] is True
    assert "vector_job_id" not in body
    assert body["vector_backfill"] == "deferred"
    assert body["vector_backfill_reason"] == "MOUNT_OUTSIDE_ALLOWED_ROOTS"
    assert body["data_gaps"] == ["SHOT_VECTORS_BACKFILL_DEFERRED"]


def test_run_shot_vector_rebuild_hoists_visibility_filters_outside_asset_loop(
    monkeypatch: pytest.MonkeyPatch, tmp_path: Path
):
    """顺带评估优化：_run_shot_vector_rebuild 遍历多资产时只计算一次 hidden_filter 与 removed_root_ids。"""
    _client, jobs_service, valid_root_id = _configure_rebuild_env(
        monkeypatch,
        tmp_path,
        with_valid_root=True,
        with_builtin_invalid_local=True,
    )
    assert valid_root_id is not None
    valid_root = tmp_path / "library_main"
    for idx in range(2, 6):
        _seed_video_asset_with_missing_vectors(
            valid_root,
            asset_id=f"ast_qin786_video_{idx:02d}",
            rel_name=f"clip_{idx:02d}.mp4",
        )

    hidden_calls = 0
    removed_calls = 0
    orig_hidden = repo.mounted_asset_hidden_filter
    orig_removed = repo.removed_root_ids_for_search

    def _counting_hidden():
        nonlocal hidden_calls
        hidden_calls += 1
        return orig_hidden()

    def _counting_removed():
        nonlocal removed_calls
        removed_calls += 1
        return orig_removed()

    monkeypatch.setattr(repo, "mounted_asset_hidden_filter", _counting_hidden)
    monkeypatch.setattr(repo, "removed_root_ids_for_search", _counting_removed)
    monkeypatch.setattr(
        repo,
        "refresh_asset_shot_vectors",
        lambda *_args, **_kwargs: {"shots": 0, "frames": 0, "failed": 0},
    )

    accepted = jobs_service.submit(
        "shot_vectors",
        {},
        _test_actor(),
        "hoist-visibility-filter-check",
    )
    job_id = accepted["job_id"]
    with jobs_service.condition:
        job = jobs_service.store.read()["jobs"][job_id]
        job["status"] = "running"
        job["attempt"] = 1
        jobs_service._save(job)

    class _DummyEmbedder:
        def __init__(self, *_args, **_kwargs):
            pass

    monkeypatch.setattr(
        "gw.asset_registry.embedder.LocalMultimodalEmbedder",
        _DummyEmbedder,
    )
    db_path = storage.data_root() / repo.ASSET_SEARCH_INDEX_FILENAME
    with SQLiteVecEngine(db_path):
        pass

    result = jobs_service._run_shot_vector_rebuild(job_id, 1, {valid_root_id})
    assert result["assets"] == 5
    assert hidden_calls == 1
    assert removed_calls == 1
