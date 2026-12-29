# Copyright 2026 qinxuedong (Gods-Workbench Authors)
# SPDX-License-Identifier: FSL-1.1-Apache-2.0

"""QIN-799 单持久化卷 GW_PROD_ROOT 运行态路径、缓存签名与部署契约测试。"""

from __future__ import annotations

import json
import os
from pathlib import Path

import pytest

from gw.asset_registry import dedup_confirm, governance, index_jobs, repository
from gw.core import runtime_paths, storage

ROOT = Path(__file__).resolve().parents[2]
RELEASE_COMPOSE = ROOT / "deploy" / "docker" / "compose.nas.release.yml"
LEGACY_COMPOSE = ROOT / "deploy" / "docker" / "docker-compose.nas.yml"
DOCKER_README = ROOT / "deploy" / "docker" / "README.md"
ENV_EXAMPLE = ROOT / "deploy" / "docker" / ".env.example"


def test_prod_root_maps_single_volume_subpaths_and_overrides_localappdata(
    tmp_path: Path,
) -> None:
    prod_root = tmp_path / "nas-data"
    fake_localappdata = tmp_path / "appdata"
    corrupt_pointer = (
        fake_localappdata
        / runtime_paths.PROD_BOOTSTRAP_DIR_NAME
        / runtime_paths.DATA_LOCATION_POINTER_NAME
    )
    corrupt_pointer.parent.mkdir(parents=True, exist_ok=True)
    corrupt_pointer.write_text("{corrupt-json", encoding="utf-8")

    resolved = runtime_paths.resolve_runtime_paths(
        mode="prod",
        env={
            "GW_RUNTIME_MODE": "prod",
            "GW_PROD_ROOT": str(prod_root),
            "LOCALAPPDATA": str(fake_localappdata),
        },
        repo_root=ROOT,
    )

    assert resolved.mode == "prod"
    assert resolved.runtime_root == prod_root.resolve()
    assert resolved.data_root == (prod_root / "data").resolve()
    assert resolved.auth_db == (prod_root / "auth" / "auth.sqlite3").resolve()
    assert resolved.video_root == (prod_root / "video").resolve()


def test_prod_root_rejects_relative_repo_inside_and_conflicting_overrides(
    tmp_path: Path,
) -> None:
    with pytest.raises(runtime_paths.RuntimePathError):
        runtime_paths.resolve_runtime_paths(
            mode="prod",
            env={"GW_RUNTIME_MODE": "prod", "GW_PROD_ROOT": "relative/data"},
            repo_root=ROOT,
        )

    with pytest.raises(runtime_paths.RuntimePathError):
        runtime_paths.resolve_runtime_paths(
            mode="prod",
            env={"GW_RUNTIME_MODE": "prod", "GW_PROD_ROOT": str(ROOT / "data")},
            repo_root=ROOT,
        )

    prod_root = tmp_path / "nas-data"
    outside = tmp_path / "outside"
    with pytest.raises(runtime_paths.RuntimePathError):
        runtime_paths.resolve_runtime_paths(
            mode="prod",
            env={
                "GW_RUNTIME_MODE": "prod",
                "GW_PROD_ROOT": str(prod_root),
                "GW_DATA_DIR": str(outside / "data"),
            },
            repo_root=ROOT,
        )


def test_prod_root_rejects_symlink(tmp_path: Path) -> None:
    target = tmp_path / "real-data"
    target.mkdir()
    link = tmp_path / "link-data"
    try:
        link.symlink_to(target, target_is_directory=True)
    except OSError:
        pytest.skip("当前环境无权创建目录符号链接")

    with pytest.raises(runtime_paths.RuntimePathError):
        runtime_paths.resolve_runtime_paths(
            mode="prod",
            env={"GW_RUNTIME_MODE": "prod", "GW_PROD_ROOT": str(link)},
            repo_root=ROOT,
        )


def test_legacy_three_volume_localappdata_still_resolves(tmp_path: Path) -> None:
    appdata = tmp_path / "var-lib"
    legacy_root = appdata / runtime_paths.LEGACY_PROD_DATA_DIR_NAME
    (legacy_root / "data").mkdir(parents=True)
    (legacy_root / "data" / "projects.json").write_text("[]", encoding="utf-8")

    resolved = runtime_paths.resolve_runtime_paths(
        mode="prod",
        env={"GW_RUNTIME_MODE": "prod", "LOCALAPPDATA": str(appdata)},
        repo_root=ROOT,
    )
    assert resolved.data_root == (legacy_root / "data").resolve()
    assert resolved.auth_db == (legacy_root / "auth" / "auth.sqlite3").resolve()
    assert resolved.video_root == (legacy_root / "video").resolve()


def test_runtime_cache_signatures_and_index_scan_root_follow_prod_root(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    root_a = tmp_path / "vol-a"
    root_b = tmp_path / "vol-b"
    (root_a / "data").mkdir(parents=True)
    (root_a / "data" / repository.ASSET_SEARCH_INDEX_FILENAME).write_bytes(b"a")
    (root_b / "data").mkdir(parents=True)
    (root_b / "data" / repository.ASSET_SEARCH_INDEX_FILENAME).write_bytes(b"bb")
    appdata = tmp_path / "appdata"
    monkeypatch.setenv("GW_RUNTIME_MODE", "prod")
    monkeypatch.setenv("LOCALAPPDATA", str(appdata))
    monkeypatch.delenv("GW_DATA_DIR", raising=False)
    monkeypatch.delenv("GW_LOCAL_AUTH_DB", raising=False)
    monkeypatch.delenv("GW_VIDEO_DATA_DIR", raising=False)

    monkeypatch.setenv("GW_PROD_ROOT", str(root_a))
    storage._allowed_roots_state()
    path_a = storage._ALLOWED_ROOTS_STATE_PATH_CACHE[1]
    sig_a = (
        repository._snapshot_paths(),
        dedup_confirm._runtime_path_configuration(),
        governance._index_cache_signature(),
        index_jobs._runtime_path_configuration(),
    )
    assert path_a.parent == (root_a / "data").resolve()
    assert repository._index_scan_runtime_data_root() == (root_a / "data").resolve()

    monkeypatch.setenv("GW_PROD_ROOT", str(root_b))
    storage._allowed_roots_state()
    path_b = storage._ALLOWED_ROOTS_STATE_PATH_CACHE[1]
    sig_b = (
        repository._snapshot_paths(),
        dedup_confirm._runtime_path_configuration(),
        governance._index_cache_signature(),
        index_jobs._runtime_path_configuration(),
    )
    assert path_b.parent == (root_b / "data").resolve()
    assert path_a != path_b
    assert repository._index_scan_runtime_data_root() == (root_b / "data").resolve()

    for left, right in zip(sig_a, sig_b, strict=True):
        assert left != right


def test_single_volume_storage_cold_read_persistence(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    prod_root = tmp_path / "vol-persist"
    monkeypatch.setenv("GW_RUNTIME_MODE", "prod")
    monkeypatch.setenv("GW_PROD_ROOT", str(prod_root))
    monkeypatch.delenv("GW_DATA_DIR", raising=False)
    monkeypatch.delenv("GW_LOCAL_AUTH_DB", raising=False)
    monkeypatch.delenv("GW_VIDEO_DATA_DIR", raising=False)

    data_root = storage.data_root()
    data_root.mkdir(parents=True, exist_ok=True)
    assert data_root == (prod_root / "data").resolve()
    marker = data_root / "projects.json"
    marker.write_text(json.dumps([{"id": "p-single-vol"}]), encoding="utf-8")

    # 模拟冷重启：重置路径环境再读取，验证原卷落盘持久可读。
    other_root = tmp_path / "vol-other"
    monkeypatch.setenv("GW_PROD_ROOT", str(other_root))
    assert storage.data_root() == (other_root / "data").resolve()

    monkeypatch.setenv("GW_PROD_ROOT", str(prod_root))
    assert json.loads((storage.data_root() / "projects.json").read_text("utf-8")) == [
        {"id": "p-single-vol"}
    ]


def test_release_compose_and_docs_contract() -> None:
    compose = RELEASE_COMPOSE.read_text(encoding="utf-8")
    assert "ghcr.io/qinxuedong/gods-workbench:${GW_IMAGE_TAG:-latest}" in compose
    assert "GW_PROD_ROOT: /data" in compose
    assert 'GW_AUTH_MODE: "${GW_AUTH_MODE:-local_account}"' in compose
    assert 'GW_TRUSTED_LOCAL: "0"' in compose
    assert ":/data" in compose
    assert ":/media" in compose
    assert ":/projects" in compose
    assert "read_only: true" in compose
    assert "- /tmp" in compose
    assert "no-new-privileges:true" in compose
    assert "privileged: true" not in compose
    assert "/var/run/docker.sock" not in compose
    assert "--workers" not in compose
    assert LEGACY_COMPOSE.exists()

    readme = DOCKER_README.read_text(encoding="utf-8")
    for token in (
        "compose.nas.release.yml",
        "GW_PROD_ROOT",
        "GW_ALLOWED_HOSTS",
        "fnOS",
        "Container Manager",
        "绿联",
        "Unraid",
        "1Panel",
        ".tar.gz",
        "docker-compose.nas.yml",
        "GWS-",
    ):
        assert token in readme, f"README 缺少关键内容: {token}"

    env_example = ENV_EXAMPLE.read_text(encoding="utf-8")
    for var in ("GW_IMAGE_TAG", "GW_DATA_ROOT", "GW_ALLOWED_HOSTS", "GW_AUTH_MODE", "GW_DATA_DIR"):
        assert var in env_example
    assert os.linesep in env_example or "\n" in env_example
