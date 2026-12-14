from __future__ import annotations

import io
import os
import threading
from pathlib import Path
from types import SimpleNamespace
from typing import Any
from urllib.parse import parse_qs, urlsplit

import pytest
from fastapi.testclient import TestClient
from PIL import Image

from gw.api.app import create_app
from gw.asset_registry import repository as asset_repo
from gw.core import storage
from gw.media import repository as media_repo
from playwright_support import launch_chromium, open_playwright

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


def _save_video_registry(runtime: dict[str, Path]) -> dict[str, Any]:
    source = runtime["roots"] / "clip.mp4"
    source.write_bytes(b"test video source")
    root_id, canonical = storage.location_identity(source)
    info = source.stat()
    asset = {
        "id": "qin689_video",
        "asset_id": "qin689_video",
        "name": "clip.mp4",
        "kind": "video",
        "display_path": str(source),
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
        "version": 1,
        "created_at": "2026-11-29T00:00:00Z",
        "updated_at": "2026-11-30T01:02:03.456Z",
        "hidden": False,
        "archived": False,
        "is_remote": False,
        "metadata": {},
        "tags": [],
        "relations": [],
    }
    raw = asset_repo.state().read()
    raw["assets"][asset["id"]] = asset
    storage.save(asset_repo.NS_REGISTRY, raw)
    asset_repo._REGISTRY_SNAPSHOT_CACHE = None
    asset_repo._SNAPSHOT_PATHS_CACHE = None
    return asset


def _serve_frontend_entry(client: TestClient, route: Any) -> None:
    parsed = urlsplit(route.request.url)
    if parsed.hostname != "testserver":
        route.abort()
        return
    params = parse_qs(parsed.query)
    if parsed.path == "/api/media-preview" and params.get("asset_id") == ["qin689_video"]:
        # 视频夹具只检查产品生成的 URL；封面响应固定为图片，避免依赖真实编码器。
        route.fulfill(status=200, body=_png((70, 90, 110)), headers={"content-type": "image/png"})
        return
    headers = {
        "authorization": AUTH["Authorization"],
        "x-user-role": AUTH["X-User-Role"],
    }
    for name in ("accept", "content-type", "if-none-match", "cookie"):
        value = route.request.headers.get(name)
        if value:
            headers[name] = value
    request_path = parsed.path + ("?" + parsed.query if parsed.query else "")
    response = client.request(
        route.request.method,
        request_path,
        headers=headers,
        content=route.request.post_data,
    )
    response_headers = {"content-type": response.headers.get("content-type", "text/plain")}
    for name in ("cache-control", "etag", "vary", "location"):
        value = response.headers.get(name)
        if value:
            response_headers[name] = value
    route.fulfill(status=response.status_code, body=response.content, headers=response_headers)


def test_exact_registered_cache_hit_is_source_probe_free_and_version_gated(
    tmp_path: Path, monkeypatch: Any
) -> None:
    runtime = _runtime(tmp_path, monkeypatch)
    asset = _save_registry(runtime)
    version = media_repo._asset_url_fingerprint(asset)
    assert version
    params = {"asset_id": "qin689_asset", "w": 256, "v": version}
    request_headers = {**AUTH, "Accept": "image/*"}
    media_repo.patch_thumbnail_settings({"format": "jxl"})
    with TestClient(create_app()) as client:
        first = client.get("/api/media-preview", headers=request_headers, params=params)
        assert first.status_code == 200
        assert first.headers["cache-control"] == "private, max-age=86400"
        assert set(first.headers["vary"].split(", ")) == {"Accept", "Cookie", "Authorization"}
        context = media_repo._registry_preview_context("qin689_asset")
        assert context is not None
        settings = media_repo.get_thumbnail_settings()
        bucket_id = media_repo._preview_bucket_id(
            str(Path(context["source_path"]).parent), context["allowed_state"]
        )
        digest = media_repo._preview_cache_digest(context["asset"], context["scan_version"])
        exact_key = media_repo._preview_cache_name(
            "qin689_asset",
            256,
            digest,
            video=False,
            image_format=first.headers["content-type"].split("/")[-1],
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
        warm = client.get("/api/media-preview", headers=request_headers, params=params)
        assert warm.status_code == 200 and warm.content == first.content
        assert warm.headers["cache-control"] == "private, max-age=86400"
        assert set(warm.headers["vary"].split(", ")) == {"Accept", "Cookie", "Authorization"}
        assert source_lookups == []

        before = media_repo.preview_cache_stats()
        not_modified = client.get(
            "/api/media-preview",
            headers={**request_headers, "If-None-Match": first.headers["etag"]},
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


@pytest.mark.parametrize("accept", ["image/*", "image/jxl", "*/*"])
def test_fast_path_reads_webp_fallback_cache_for_supported_accepts(
    tmp_path: Path, monkeypatch: Any, accept: str
) -> None:
    runtime = _runtime(tmp_path, monkeypatch)
    asset = _save_registry(runtime)
    version = media_repo._asset_url_fingerprint(asset)
    assert version
    media_repo.patch_thumbnail_settings({"format": "jxl"})
    payload = {
        "asset_id": "qin689_asset",
        "w": 256,
        "v": version,
        "_accept": accept,
    }
    descriptor = media_repo.preview_etag(payload)
    assert descriptor is not None and descriptor["effective_format"] == "jxl"
    buffer = io.BytesIO()
    Image.new("RGB", (256, 144), (30, 60, 90)).save(buffer, format="WEBP")
    generated = {"bytes": buffer.getvalue(), "media_type": "image/webp", "fallback": "webp"}

    written = media_repo.write_preview_fast_cache(payload, descriptor, generated)
    assert written is not None and written[1] is True
    hit = media_repo.preview_fast_cache(payload)

    assert hit is not None
    assert hit["bytes"] == generated["bytes"]
    assert hit["media_type"] == "image/webp"
    assert hit["etag"] == written[0]
    assert hit["cacheable"] is True
    headers = {**AUTH, "Accept": accept}
    params = {key: value for key, value in payload.items() if not key.startswith("_")}
    with TestClient(create_app()) as client:
        response = client.get("/api/media-preview", headers=headers, params=params)
        assert response.status_code == 200
        assert response.content == generated["bytes"]
        assert response.headers["cache-control"] == "private, max-age=86400"
        assert set(response.headers["vary"].split(", ")) == {"Accept", "Cookie", "Authorization"}
        not_modified = client.get(
            "/api/media-preview",
            headers={**headers, "If-None-Match": response.headers["etag"]},
            params=params,
        )
        assert not_modified.status_code == 304 and not_modified.content == b""


@pytest.mark.parametrize("accept", ["image/*", "image/jxl", "*/*"])
def test_matching_fast_etag_returns_304_when_fast_lookup_misses(
    tmp_path: Path, monkeypatch: Any, accept: str
) -> None:
    runtime = _runtime(tmp_path, monkeypatch)
    asset = _save_registry(runtime)
    version = media_repo._asset_url_fingerprint(asset)
    assert version
    media_repo.patch_thumbnail_settings({"format": "jxl"})
    monkeypatch.setattr(media_repo, "preview_fast_cache", lambda _payload: None)
    headers = {**AUTH, "Accept": accept}
    params = {"asset_id": "qin689_asset", "w": 256, "v": version}

    with TestClient(create_app()) as client:
        first = client.get("/api/media-preview", headers=headers, params=params)
        assert first.status_code == 200
        assert first.headers["cache-control"] == "private, max-age=86400"
        assert first.headers["etag"]
        not_modified = client.get(
            "/api/media-preview",
            headers={**headers, "If-None-Match": first.headers["etag"]},
            params=params,
        )

    assert not_modified.status_code == 304
    assert not_modified.content == b""
    assert not_modified.headers["etag"] == first.headers["etag"]


@pytest.mark.browser
def test_registry_entry_keeps_preview_urls_stable_and_uses_strong_cache_headers(
    tmp_path: Path, monkeypatch: Any
) -> None:
    """走真实资产库页面与登记 API，校验浏览器实际请求的卡片 URL 和缓存响应。"""
    runtime = _runtime(tmp_path, monkeypatch)
    image_asset = _save_registry(runtime)
    video_asset = _save_video_registry(runtime)
    media_repo.patch_thumbnail_settings({"format": "jxl"})
    media_repo._run_auto_preview_item("qin689_asset")
    browser_api = pytest.importorskip("playwright.sync_api")
    with TestClient(create_app()) as client, open_playwright(browser_api) as playwright:
        try:
            browser = launch_chromium(playwright)
        except browser_api.Error as exc:
            pytest.skip(f"系统 Chrome 与自带内核均不可启动，真实入口行为未取得：{exc}")
        try:
            preview_accept = "image/*"
            page = browser.new_page()
            page.set_extra_http_headers({"Accept": preview_accept})
            preview_responses: list[tuple[str, int, dict[str, str], dict[str, str]]] = []
            page.on(
                "response",
                lambda response: preview_responses.append(
                    (response.url, response.status, response.headers, response.request.headers)
                )
                if urlsplit(response.url).path == "/api/media-preview"
                else None,
            )
            page.route("**/*", lambda route: _serve_frontend_entry(client, route))
            page.goto("http://testserver/static/asset-manager.html?embedded=1&vault=1")
            image_card = page.locator('[data-registry-card="qin689_asset"]')
            video_card = page.locator('[data-registry-card="qin689_video"]')
            image_card.wait_for(state="visible", timeout=20_000)
            video_card.wait_for(state="visible", timeout=20_000)

            def entry_urls() -> tuple[str, str, str]:
                page.wait_for_function(
                    """() => {
                        const image = document.querySelector('[data-registry-card="qin689_asset"] img');
                        const poster = document.querySelector('[data-registry-card="qin689_video"] img');
                        return image?.getAttribute('src')?.includes('/api/media-preview?')
                            && poster?.getAttribute('src')?.includes('/api/media-preview?');
                    }""",
                    timeout=20_000,
                )
                image_preview = image_card.locator("img").get_attribute("src")
                video_poster = video_card.locator("img").get_attribute("src")
                video_playback = video_card.locator("video.asset-video-hover").get_attribute("src")
                assert image_preview and video_poster and video_playback
                return image_preview, video_poster, video_playback

            image_preview, video_poster, video_playback = entry_urls()
            image_query = parse_qs(urlsplit(image_preview).query)
            video_poster_query = parse_qs(urlsplit(video_poster).query)
            video_playback_query = parse_qs(urlsplit(video_playback).query)
            image_fingerprint = media_repo._asset_url_fingerprint(image_asset)
            video_fingerprint = media_repo._asset_url_fingerprint(video_asset)
            assert image_query.get("asset_id") == ["qin689_asset"]
            assert image_query.get("v") == [image_fingerprint]
            assert video_poster_query.get("asset_id") == ["qin689_video"]
            assert video_poster_query.get("v") == [video_fingerprint]
            assert video_playback_query.get("v") == [video_fingerprint]

            page.wait_for_function(
                """() => {
                    const image = document.querySelector('[data-registry-card="qin689_asset"] img');
                    return image?.complete && image.naturalWidth > 0;
                }""",
                timeout=20_000,
            )
            image_response = next(
                (
                    (url, status, headers, request_headers)
                    for url, status, headers, request_headers in preview_responses
                    if parse_qs(urlsplit(url).query).get("asset_id") == ["qin689_asset"]
                ),
                None,
            )
            assert image_response is not None, "资产卡片预览必须真实请求产品生成的 URL"
            _, status, first_headers, _ = image_response
            assert status == 200
            assert first_headers.get("cache-control") == "private, max-age=86400"
            assert set(first_headers["vary"].split(", ")) == {"Accept", "Cookie", "Authorization"}

            # 使用真实页面的 image/* 请求覆盖 JXL 预热与 WebP 回退；新页面重复同一
            # Accept，验证浏览器 URL 可命中实际生成的格式并支持 304。
            cache_page = browser.new_page()
            cache_page.set_extra_http_headers({"Accept": preview_accept})
            cache_page.on(
                "response",
                lambda response: preview_responses.append(
                    (response.url, response.status, response.headers, response.request.headers)
                )
                if urlsplit(response.url).path == "/api/media-preview"
                else None,
            )
            cache_page.route("**/*", lambda route: _serve_frontend_entry(client, route))
            cache_page.goto("http://testserver/static/asset-manager.html?embedded=1&vault=1")
            cache_image = cache_page.locator('[data-registry-card="qin689_asset"] img')
            cache_image.wait_for(state="visible", timeout=20_000)
            cache_page.wait_for_function(
                """() => {
                    const image = document.querySelector('[data-registry-card="qin689_asset"] img');
                    return image?.complete && image.naturalWidth > 0;
                }""",
                timeout=20_000,
            )
            assert cache_image.get_attribute("src") == image_preview
            cached_response = next(
                (
                    (url, status, headers, request_headers)
                    for url, status, headers, request_headers in reversed(preview_responses)
                    if parse_qs(urlsplit(url).query).get("asset_id") == ["qin689_asset"]
                ),
                None,
            )
            assert cached_response is not None, "新页面必须再次请求相同的产品预览 URL"
            _, cached_status, headers, _ = cached_response
            assert cached_status == 200
            assert headers.get("cache-control") == "private, max-age=86400"
            assert set(headers["vary"].split(", ")) == {"Accept", "Cookie", "Authorization"}
            not_modified = client.get(
                image_preview,
                headers={
                    **AUTH,
                    "Accept": preview_accept,
                    "If-None-Match": headers["etag"],
                },
            )
            assert not_modified.status_code == 304 and not_modified.content == b""

            page.evaluate("sessionStorage.clear()")
            page.reload(wait_until="domcontentloaded")
            image_card.wait_for(state="visible", timeout=20_000)
            video_card.wait_for(state="visible", timeout=20_000)
            image_preview_after_refresh, video_poster_after_refresh, video_playback_after_refresh = entry_urls()
            assert image_preview_after_refresh == image_preview
            assert video_poster_after_refresh == video_poster
            assert video_playback_after_refresh == video_playback

            runtime["source"].write_bytes(_png((200, 10, 10)))
            updated = _refresh_scan_version(runtime, updated_at="2026-11-30T02:00:00Z")
            page.evaluate("sessionStorage.clear()")
            page.reload(wait_until="domcontentloaded")
            image_card.wait_for(state="visible", timeout=20_000)
            video_card.wait_for(state="visible", timeout=20_000)
            updated_preview, _, _ = entry_urls()
            updated_query = parse_qs(urlsplit(updated_preview).query)
            assert updated_query.get("v") == [media_repo._asset_url_fingerprint(updated)]
            assert updated_preview != image_preview
        finally:
            browser.close()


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


def test_font_preview_samples_only_supported_glyphs(tmp_path, monkeypatch):
    from PIL import ImageFont

    class Mask:
        def __init__(self, found):
            self.size = (1, 1)
            self.found = found

        def __bytes__(self):
            return b"1" if self.found else b"0"

    class LatinFont:
        def getlength(self, text):
            return len(text)

        def getmask(self, char):
            return Mask(char in "Aa")

    monkeypatch.setattr(ImageFont, "truetype", lambda *_args, **_kwargs: LatinFont())
    monkeypatch.setattr(media_repo, "_image_font", lambda _size: object())
    lines = []
    monkeypatch.setattr(media_repo, "_draw_centered_text", lambda _draw, text, *_args: lines.append(text) or 100)
    media_repo._font_sample_thumbnail_bytes(tmp_path / "example.ttf", 256, "png")
    assert lines[0] == "Aa"
    assert "永字八法" not in lines


def test_font_preview_cache_revision_is_font_only(tmp_path):
    font = tmp_path / "sample.ttf"
    font.write_bytes(b"font")
    image = tmp_path / "sample.png"
    image.write_bytes(b"image")
    assert media_repo._preview_source_identity(font) != media_repo._preview_source_identity_from_stat(font.stat())
    assert media_repo._preview_source_identity(image) == media_repo._preview_source_identity_from_stat(image.stat())
    version = (1, 2, 3, 4)
    font_asset = {"root_id": "r", "canonical_relpath": "sample.ttf"}
    image_asset = {"root_id": "r", "canonical_relpath": "sample.png"}
    assert media_repo._preview_cache_digest(font_asset, version) != media_repo._preview_cache_digest(image_asset, version)


def test_font_thumbnail_cjk_line_fits_card(monkeypatch):
    font = Path(__file__).resolve().parents[3] / "web/vendor/fonts/SourceHanSansCN-Normal.otf"
    original = media_repo._draw_centered_text
    measured = {}

    def draw(drawer, text, sample_font, *args):
        measured[text] = sample_font.getlength(text)
        return original(drawer, text, sample_font, *args)

    monkeypatch.setattr(media_repo, "_draw_centered_text", draw)
    media_repo._font_sample_thumbnail_bytes(font, 256, "png")
    assert measured["永字八法"] <= 256 * 0.82


def test_qin701_offline_cache_only_serves_scoped_hit_without_resolving_source(
    tmp_path: Path, monkeypatch: Any
) -> None:
    runtime = _runtime(tmp_path, monkeypatch)
    asset = _save_registry(runtime)
    params = {"asset_id": asset["id"], "w": 256, "v": media_repo._asset_url_fingerprint(asset)}
    with TestClient(create_app()) as client:
        generated = client.get("/api/media-preview", headers=AUTH, params=params)
        assert generated.status_code == 200

        def deny_slow_path(*_args: Any, **_kwargs: Any) -> None:
            pytest.fail("仅缓存模式不得描述、探测或读取离线源文件")

        monkeypatch.setattr(media_repo, "preview_etag", deny_slow_path)
        monkeypatch.setattr(media_repo, "preview_bytes", deny_slow_path)
        from gw.media import proxy

        monkeypatch.setattr(proxy, "descriptor", deny_slow_path)
        cached = client.get("/api/media-preview", headers=AUTH, params={**params, "cache_only": "1"})
        assert cached.status_code == 200 and cached.content == generated.content
        miss = client.get(
            "/api/media-preview", headers=AUTH,
            params={**params, "w": 416, "cache_only": "1", "metadata": "true"},
        )
        unknown = client.get(
            "/api/media-preview", headers=AUTH,
            params={**params, "asset_id": "unknown", "cache_only": "1"},
        )
        assert miss.status_code == unknown.status_code == 404
        assert miss.json() == unknown.json()
        assert miss.headers["cache-control"] == "private, no-store"


def test_qin711_auto_prewarm_writes_browser_ready_webp_and_rejects_truncated_riff(
    tmp_path: Path, monkeypatch: Any
) -> None:
    """默认 JXL 配置下自动预热直出通用 .webp 快缓存且不拉起 ffmpeg，读缓存拦截截断 RIFF。"""
    runtime = _runtime(tmp_path, monkeypatch)
    asset = _save_registry(runtime)
    media_repo.patch_thumbnail_settings({"format": "jxl"})

    def fail_jxl_encode(*_args: Any, **_kwargs: Any) -> bytes:
        raise AssertionError("自动预热默认应直接产出 .webp 快缓存，不得拉起 JXL 编码")

    monkeypatch.setattr(media_repo, "_encode_jxl_thumbnail", fail_jxl_encode)
    media_repo._run_auto_preview_item(asset["id"])

    version = media_repo._asset_url_fingerprint(asset)
    assert version
    hit = media_repo.preview_fast_cache(
        {"asset_id": asset["id"], "w": 256, "v": version, "fallback": "webp"}
    )
    assert hit is not None
    assert hit["media_type"] == "image/webp"
    assert hit["cacheable"] is True

    with TestClient(create_app()) as client:
        response = client.get(
            "/api/media-preview",
            headers=AUTH,
            params={
                "asset_id": asset["id"],
                "w": 256,
                "v": version,
                "fallback": "webp",
                "cache_only": "1",
            },
        )
        assert response.status_code == 200
        assert response.headers["cache-control"] == "private, max-age=86400"

    truncated = tmp_path / "truncated.webp"
    # 声明 RIFF 载荷长度 200 字节但实际只有 20 字节，必须被快速头校验拦截。
    truncated.write_bytes(b"RIFF" + (200).to_bytes(4, "little") + b"WEBP" + b"\x00" * 12)
    assert media_repo._cached_preview_bytes(truncated) is None

    bad_header = tmp_path / "bad-header.webp"
    bad_header.write_bytes(b"FAKE" + (12).to_bytes(4, "little") + b"WEBP" + b"\x00" * 12)
    assert media_repo._cached_preview_bytes(bad_header) is None
