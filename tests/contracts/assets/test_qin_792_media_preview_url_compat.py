"""QIN-792 (#1136) AC1：/api/media-preview 受控相对 url= 兼容与外部/内网 URL 防 SSRF 拒绝。"""

from __future__ import annotations

import io
import socket
from pathlib import Path
from typing import Any

import pytest
from fastapi.testclient import TestClient
from PIL import Image

from gw.api.app import create_app
from gw.asset_registry import repository as asset_repo
from gw.core import storage
from gw.core.errors import CleanroomException
from gw.media import repository as media_repo

AUTH = {"Authorization": "Bearer cleanroom-test", "X-User-Role": "editor"}


def _png(color: tuple[int, int, int], size: tuple[int, int] = (640, 360)) -> bytes:
    buffer = io.BytesIO()
    Image.new("RGB", size, color).save(buffer, format="PNG")
    return buffer.getvalue()


def _setup_runtime(tmp_path: Path, monkeypatch: Any) -> dict[str, Any]:
    data = tmp_path / "data"
    roots = tmp_path / "roots"
    data.mkdir()
    roots.mkdir()
    source = roots / "hero_4k.png"
    source.write_bytes(_png((30, 80, 140)))
    monkeypatch.setenv("GW_RUNTIME_MODE", "test")
    monkeypatch.setenv("GW_AUTH_MODE", "local")
    monkeypatch.setenv("GW_DATA_DIR", str(data))
    monkeypatch.setenv("GW_LOCAL_AUTH_DB", str(tmp_path / "auth" / "auth.sqlite3"))
    monkeypatch.setenv("GW_VIDEO_DATA_DIR", str(tmp_path / "video"))
    monkeypatch.setenv("GW_ALLOWED_ROOTS", str(roots))
    monkeypatch.setenv("GW_DISABLE_AGENT_INTEGRATION", "1")
    media_repo.patch_thumbnail_settings(
        {
            "mode": "source",
            "directory": "",
            "cache_folder": "god-cache",
            "width": 256,
            "format": "webp",
        }
    )
    media_repo.reset_preview_cache_stats()

    root_id, canonical = storage.location_identity(source)
    info = source.stat()
    asset = {
        "id": "qin792_asset",
        "asset_id": "qin792_asset",
        "name": "hero_4k.png",
        "kind": "image",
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
        "created_at": "2026-12-26T00:00:00Z",
        "updated_at": "2026-12-26T00:00:00Z",
        "hidden": False,
        "archived": False,
        "is_remote": False,
        "metadata": {},
        "tags": [],
        "relations": [],
    }
    raw = asset_repo._blank()
    raw["assets"] = {"qin792_asset": asset}
    storage.save(asset_repo.NS_REGISTRY, raw)
    asset_repo._REGISTRY_SNAPSHOT_CACHE = None
    asset_repo._SNAPSHOT_PATHS_CACHE = None
    return {"data": data, "roots": roots, "source": source, "asset": asset}


def test_controlled_relative_url_returns_200_and_supports_etag(
    tmp_path: Path, monkeypatch: Any
) -> None:
    runtime = _setup_runtime(tmp_path, monkeypatch)
    app = create_app()
    with TestClient(app) as client:
        controlled_url = "/api/asset-registry/assets/qin792_asset/media"
        resp = client.get(
            "/api/media-preview",
            headers=AUTH,
            params={"url": controlled_url, "w": "2048"},
        )
        assert resp.status_code == 200, resp.text
        assert resp.headers["content-type"].startswith("image/")
        assert len(resp.content) > 32
        etag = resp.headers.get("etag")
        assert etag

        # 同受控地址携带 If-None-Match 返回 304
        cached = client.get(
            "/api/media-preview",
            headers={**AUTH, "If-None-Match": etag},
            params={"url": controlled_url, "w": "2048"},
        )
        assert cached.status_code == 304

        # 直接调用 _resolve_input 也能解析到同一真实文件
        resolved = media_repo._resolve_input({"url": controlled_url})
        assert resolved.resolve() == runtime["source"].resolve()


@pytest.mark.parametrize(
    "bad_url",
    [
        "https://example.com/image.png",
        "http://127.0.0.1:2077/api/asset-registry/assets/qin792_asset/media",
        "http://169.254.169.254/latest/meta-data/",
        "http://[::1]:2077/api/asset-registry/assets/qin792_asset/media",
        "//evil.example/api/asset-registry/assets/qin792_asset/media",
        "file:///etc/passwd",
        "/etc/passwd",
        "/api/auth/session",
        "/api/asset-registry/assets/../../auth/auth.sqlite3/media",
        "/api/asset-registry/assets/..%2F..%2Fsecret/media",
        "\\api\\asset-registry\\assets\\qin792_asset\\media",
    ],
)
def test_external_or_uncontrolled_url_rejected_without_outbound_request(
    tmp_path: Path, monkeypatch: Any, bad_url: str
) -> None:
    _setup_runtime(tmp_path, monkeypatch)

    outbound_calls: list[Any] = []

    def _forbid_network(*args: Any, **kwargs: Any) -> Any:
        outbound_calls.append((args, kwargs))
        raise AssertionError("禁止发起任何服务端出网请求")

    monkeypatch.setattr(socket, "create_connection", _forbid_network)

    app = create_app()
    with TestClient(app) as client:
        resp = client.get(
            "/api/media-preview",
            headers=AUTH,
            params={"url": bad_url, "w": "256"},
        )
        assert resp.status_code in (400, 403), (bad_url, resp.status_code, resp.text)
        body = resp.json()
        assert body["detail"]["code"] == "INVALID_REQUEST"
        assert outbound_calls == []

    with pytest.raises(CleanroomException) as exc_info:
        media_repo._resolve_input({"url": bad_url})
    assert exc_info.value.status_code in (400, 403)
    assert outbound_calls == []


def test_controlled_url_missing_asset_fails_closed(
    tmp_path: Path, monkeypatch: Any
) -> None:
    _setup_runtime(tmp_path, monkeypatch)
    app = create_app()
    with TestClient(app) as client:
        resp = client.get(
            "/api/media-preview",
            headers=AUTH,
            params={"url": "/api/asset-registry/assets/nonexistent_id/media", "w": "256"},
        )
        assert resp.status_code in (404, 503)
