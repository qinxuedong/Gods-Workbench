from __future__ import annotations

import io
import os
import threading
from pathlib import Path
from types import SimpleNamespace
from typing import Any

from fastapi.testclient import TestClient
from PIL import Image

from gw.api.app import create_app
from gw.asset_registry import repository as asset_repo
from gw.core import storage
from gw.media import repository as media_repo

AUTH = {"Authorization": "Bearer cleanroom-test", "X-User-Role": "editor"}


def _png(color: tuple[int, int, int]) -> bytes:
    buffer = io.BytesIO()
    Image.new("RGB", (320, 180), color).save(buffer, format="PNG")
    return buffer.getvalue()


def _runtime(tmp_path: Path, monkeypatch: Any) -> dict[str, Path]:
    data = tmp_path / "data"
    roots = tmp_path / "roots"
    data.mkdir()
    roots.mkdir()
    source = roots / "preview.png"
    source.write_bytes(_png((20, 40, 60)))
    monkeypatch.setenv("GW_RUNTIME_MODE", "test")
    monkeypatch.setenv("GW_AUTH_MODE", "local")
    monkeypatch.setenv("GW_DATA_DIR", str(data))
    monkeypatch.setenv("GW_LOCAL_AUTH_DB", str(tmp_path / "auth" / "auth.sqlite3"))
    monkeypatch.setenv("GW_VIDEO_DATA_DIR", str(tmp_path / "video"))
    monkeypatch.setenv("GW_ALLOWED_ROOTS", str(roots))
    monkeypatch.setenv("GW_DISABLE_AGENT_INTEGRATION", "1")
    media_repo.patch_thumbnail_settings(
        {"mode": "source", "directory": "", "cache_folder": "god-cache", "width": 256, "format": "webp"}
    )
    media_repo.reset_preview_cache_stats()
    return {"data": data, "roots": roots, "source": source}


def _save_registry(runtime: dict[str, Path], *, extra: dict[str, Any] | None = None) -> dict[str, Any]:
    root_id, canonical = storage.location_identity(runtime["source"])
    info = runtime["source"].stat()
    asset = {
        "id": "qin689_asset",
        "asset_id": "qin689_asset",
        "name": "preview.png",
        "kind": "image",
        "display_path": str(runtime["source"]),
        "root_id": root_id,
        "storage_root_id": root_id,
        "canonical_relpath": canonical,
        "size_bytes": int(info.st_size),
        "scan_version": {
            "size_bytes": int(info.st_size),
            "mtime_ns": int(info.st_mtime_ns),
            "ino": int(getattr(info, "st_ino", 0) or 0),
            "dev": int(getattr(info, "st_dev", 0) or 0),
        },
        "version": 3,
        "created_at": "2026-11-29T00:00:00Z",
        "updated_at": "2026-11-30T01:02:03.456Z",
        "hidden": False,
        "archived": False,
        "is_remote": False,
        "metadata": {},
        "tags": [],
        "relations": [],
    }
    if extra:
        asset.update(extra)
    raw = asset_repo._blank()
    raw["assets"] = {"qin689_asset": asset}
    storage.save(asset_repo.NS_REGISTRY, raw)
    asset_repo._REGISTRY_SNAPSHOT_CACHE = None
    asset_repo._SNAPSHOT_PATHS_CACHE = None
    return asset


def _refresh_scan_version(runtime: dict[str, Path], *, updated_at: str) -> dict[str, Any]:
    raw = asset_repo.state().read()
    asset = raw["assets"]["qin689_asset"]
    info = runtime["source"].stat()
    asset["size_bytes"] = int(info.st_size)
    asset["scan_version"] = {
        "size_bytes": int(info.st_size),
        "mtime_ns": int(info.st_mtime_ns),
        "ino": int(getattr(info, "st_ino", 0) or 0),
        "dev": int(getattr(info, "st_dev", 0) or 0),
    }
    asset["updated_at"] = updated_at
    storage.save(asset_repo.NS_REGISTRY, raw)
    asset_repo._REGISTRY_SNAPSHOT_CACHE = None
    return asset


def test_exact_registered_cache_hit_is_source_probe_free_and_version_gated(
    tmp_path: Path, monkeypatch: Any
) -> None:
    runtime = _runtime(tmp_path, monkeypatch)
    asset = _save_registry(runtime)
    version = media_repo._asset_url_fingerprint(asset)
    assert version
    params = {"asset_id": "qin689_asset", "w": 256, "v": version}
    with TestClient(create_app()) as client:
        first = client.get("/api/media-preview", headers=AUTH, params=params)
        assert first.status_code == 200
        assert first.headers["cache-control"] == "private, no-cache, must-revalidate"
        assert "Accept" in first.headers["vary"]
        context = media_repo._registry_preview_context("qin689_asset")
        assert context is not None
        settings = media_repo.get_thumbnail_settings()
        bucket_id = media_repo._preview_bucket_id(
            str(Path(context["source_path"]).parent), context["allowed_state"]
        )
        digest = media_repo._preview_cache_digest(context["asset"], context["scan_version"])
        exact_key = media_repo._preview_cache_name(
            "qin689_asset", 256, digest, video=False, image_format="webp"
        )
        assert bucket_id
        exact_cache = media_repo.cache_root_path(settings) / bucket_id / exact_key
        assert exact_cache.is_file(), "回退生成仅追加批准的完整 scan-version 精确键"

        original = media_repo._registry_path
        source_lookups: list[str] = []

        def count_source_lookup(asset_id: str) -> Path:
            source_lookups.append(asset_id)
            return original(asset_id)

        monkeypatch.setattr(media_repo, "_registry_path", count_source_lookup)
        for method_name in ("resolve", "is_file", "stat"):
            original_method = getattr(Path, method_name)

            def reject_source_probe(
                path: Path,
                *args: Any,
                _method=original_method,
                _method_name=method_name,
                **kwargs: Any,
            ):
                if path == runtime["source"]:
                    raise AssertionError(f"fast hit must not call Path.{_method_name} on source")
                return _method(path, *args, **kwargs)

            monkeypatch.setattr(Path, method_name, reject_source_probe)
        from gw.asset_registry import index_jobs

        def reject_resolver(*_args: Any, **_kwargs: Any):
            raise AssertionError("fast hit must not enter the mount resolver")

        monkeypatch.setattr(storage, "allowed_roots", reject_resolver)
        monkeypatch.setattr(storage, "resolve_within_roots", reject_resolver)
        monkeypatch.setattr(storage, "resolve_request_path", reject_resolver)
        monkeypatch.setattr(storage, "probe_mount", reject_resolver)
        monkeypatch.setattr(storage, "resolve_mount_path", reject_resolver)
        monkeypatch.setattr(index_jobs, "_roots", reject_resolver)
        warm = client.get("/api/media-preview", headers=AUTH, params=params)
        assert warm.status_code == 200 and warm.content == first.content
        assert warm.headers["cache-control"] == "private, max-age=86400"
        assert set(warm.headers["vary"].split(", ")) == {"Accept", "Cookie", "Authorization"}
        assert source_lookups == []

        before = media_repo.preview_cache_stats()
        not_modified = client.get(
            "/api/media-preview",
            headers={**AUTH, "If-None-Match": warm.headers["etag"]},
            params=params,
        )
        assert not_modified.status_code == 304 and not_modified.content == b""
        assert media_repo.preview_cache_stats() == before

        unversioned = client.get(
            "/api/media-preview", headers=AUTH, params={"asset_id": "qin689_asset", "w": 256}
        )
        assert unversioned.status_code == 200
        assert unversioned.headers["cache-control"] == "private, no-cache, must-revalidate"
        assert source_lookups == []


def test_fast_path_stays_behind_authentication(
    tmp_path: Path, monkeypatch: Any
) -> None:
    runtime = _runtime(tmp_path, monkeypatch)
    _save_registry(runtime)
    calls: list[dict[str, Any]] = []
    monkeypatch.setattr(
        media_repo,
        "preview_fast_cache",
        lambda payload: calls.append(payload) or None,
    )
    with TestClient(create_app()) as client:
        response = client.get(
            "/api/media-preview",
            params={"asset_id": "qin689_asset", "w": 256},
        )
    assert response.status_code == 401
    assert calls == []


def test_stale_scan_version_keeps_exact_bytes_until_reindex_then_uses_new_key(
    tmp_path: Path, monkeypatch: Any
) -> None:
    runtime = _runtime(tmp_path, monkeypatch)
    asset = _save_registry(runtime)
    old_version = media_repo._asset_url_fingerprint(asset)
    assert old_version
    params = {"asset_id": "qin689_asset", "w": 256, "v": old_version}
    with TestClient(create_app()) as client:
        initial = client.get("/api/media-preview", headers=AUTH, params=params)
        assert initial.status_code == 200

        runtime["source"].write_bytes(_png((200, 10, 10)))
        stale = client.get("/api/media-preview", headers=AUTH, params=params)
        assert stale.status_code == 200
        assert stale.content == initial.content
        assert stale.headers["etag"] == initial.headers["etag"]
        assert stale.headers["cache-control"] == "private, max-age=86400"

        updated = _refresh_scan_version(runtime, updated_at="2026-11-30T02:00:00Z")
        new_version = media_repo._asset_url_fingerprint(updated)
        assert new_version and new_version != old_version
        stale_url = client.get("/api/media-preview", headers=AUTH, params=params)
        assert stale_url.status_code == 200
        assert stale_url.headers["cache-control"] == "private, no-cache, must-revalidate"
        assert stale_url.content != initial.content

        current = client.get(
            "/api/media-preview",
            headers=AUTH,
            params={"asset_id": "qin689_asset", "w": 256, "v": new_version},
        )
        assert current.status_code == 200
        assert current.headers["cache-control"] == "private, max-age=86400"
        assert current.content == stale_url.content


def test_auto_sweep_uses_registry_projection_and_is_disabled_in_tests(
    tmp_path: Path, monkeypatch: Any
) -> None:
    runtime = _runtime(tmp_path, monkeypatch)
    _save_registry(runtime)
    from gw.asset_registry import repository as asset_repo

    assert media_repo._auto_preview_candidate_ids() == ["qin689_asset"]
    monkeypatch.setattr(
        asset_repo,
        "preview_asset_paths",
        lambda: (_ for _ in ()).throw(AssertionError("automatic sweep must not resolve source paths")),
    )
    assert media_repo._auto_preview_candidate_ids() == ["qin689_asset"]
    from gw.settings.service import default_storage_settings_service

    monkeypatch.setattr(
        default_storage_settings_service,
        "get_snapshot",
        lambda: SimpleNamespace(
            local_libraries=[], hidden_asset_root_keys=[str(runtime["roots"])]
        ),
    )
    assert media_repo._auto_preview_candidate_ids() == [], "隐藏根不能进入自动预热队列"
    assert media_repo.start_preview_auto_prewarmer(object()) is False
    assert media_repo._PREVIEW_AUTO_THREAD is None


def test_auto_prewarmer_uses_one_worker_yields_between_items_and_joins(
    monkeypatch: Any,
) -> None:
    monkeypatch.delenv("PYTEST_CURRENT_TEST", raising=False)
    events: list[str] = []
    complete = threading.Event()
    service = SimpleNamespace(active_job_count=lambda: 0)

    monkeypatch.setattr(media_repo, "_auto_preview_candidate_ids", lambda: ["first", "second"])
    monkeypatch.setattr(media_repo, "_preview_auto_wait_until_idle", lambda _service: True)

    def run_item(asset_id: str) -> None:
        events.append(f"item:{asset_id}")
        if asset_id == "second":
            complete.set()

    def yield_item() -> None:
        events.append("yield")

    monkeypatch.setattr(media_repo, "_run_auto_preview_item", run_item)
    monkeypatch.setattr(media_repo, "_preview_auto_yield_between_items", yield_item)
    assert media_repo.start_preview_auto_prewarmer(service)
    worker = media_repo._PREVIEW_AUTO_THREAD
    assert worker is not None
    try:
        assert media_repo.start_preview_auto_prewarmer(service)
        assert media_repo._PREVIEW_AUTO_THREAD is worker
        assert complete.wait(timeout=2)
    finally:
        media_repo.stop_preview_auto_prewarmer(service)
    assert not worker.is_alive()
    assert events.index("yield") < events.index("item:second")


def test_confirmed_network_aliases_normalize_drive_paths_without_mount_probes() -> None:
    allowed = {
        "roots": [
            {
                "id": "network-root",
                "path": r"Z:\media",
                "aliases": [r"\\server\share\media"],
                "active": True,
                "network_mount": True,
            }
        ],
        "system_aliases": {},
    }
    normalized = media_repo._normalize_confirmed_network_path(
        r"Z:\media\library\preview.png", allowed
    )
    assert normalized == r"\\server\share\media\library\preview.png"
    hidden = [storage.directory_path_key(r"Z:\media\hidden")]
    assert media_repo._path_is_hidden(
        r"\\server\share\media\hidden\preview.png", hidden, allowed
    )
    assert not media_repo._path_is_hidden(
        r"\\server\share\media\visible\preview.png", hidden, allowed
    )
