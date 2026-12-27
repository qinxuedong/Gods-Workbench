"""QIN-796（GitHub Issue #1140）：并发预览 503 护栏、cache_only 防枚举与 provenance 降噪契约。"""

from __future__ import annotations

import io
import threading
from pathlib import Path
from typing import Any

from fastapi.testclient import TestClient
from PIL import Image

from gw.api.app import create_app
from gw.asset_registry import repository as asset_repo
from gw.asset_registry.service import default_asset_registry_service
from gw.core import storage
from gw.media import repository as media_repo

AUTH = {"Authorization": "Bearer cleanroom-test", "X-User-Role": "editor"}


def _png(color: tuple[int, int, int]) -> bytes:
    buf = io.BytesIO()
    Image.new("RGB", (320, 180), color).save(buf, format="PNG")
    return buf.getvalue()


def _setup_runtime(tmp_path: Path, monkeypatch: Any) -> dict[str, Path]:
    data = tmp_path / "data"
    roots = tmp_path / "roots"
    data.mkdir()
    roots.mkdir()
    img = roots / "sample.png"
    img.write_bytes(_png((30, 80, 140)))
    vid = roots / "clip.mp4"
    vid.write_bytes(b"not-a-real-mp4-stream")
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
    return {"data": data, "roots": roots, "img": img, "vid": vid}


def _register_assets(runtime: dict[str, Path]) -> tuple[dict[str, Any], dict[str, Any]]:
    raw = asset_repo._blank()
    assets: dict[str, Any] = {}
    for asset_id, key, kind in (
        ("qin796_img", "img", "image"),
        ("qin796_vid", "vid", "video"),
    ):
        src = runtime[key]
        root_id, canonical = storage.location_identity(src)
        st = src.stat()
        assets[asset_id] = {
            "id": asset_id,
            "asset_id": asset_id,
            "name": src.name,
            "kind": kind,
            "display_path": str(src),
            "root_id": root_id,
            "storage_root_id": root_id,
            "canonical_relpath": canonical,
            "size_bytes": int(st.st_size),
            "scan_version": {
                "size_bytes": int(st.st_size),
                "mtime_ns": int(st.st_mtime_ns),
                "ino": int(getattr(st, "st_ino", 0) or 0),
                "dev": int(getattr(st, "st_dev", 0) or 0),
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
    raw["assets"] = assets
    storage.save(asset_repo.NS_REGISTRY, raw)
    asset_repo._REGISTRY_SNAPSHOT_CACHE = None
    asset_repo._SNAPSHOT_PATHS_CACHE = None
    return assets["qin796_img"], assets["qin796_vid"]


def test_ac1_preview_decode_busy_returns_503_with_retry_after_and_recovers(
    tmp_path: Path, monkeypatch: Any
) -> None:
    """并发解码槽位饱和时返回结构化 503 PREVIEW_DECODE_BUSY + Retry-After，释放后重试成功。"""
    runtime = _setup_runtime(tmp_path, monkeypatch)
    img_asset, _ = _register_assets(runtime)
    version = media_repo._asset_url_fingerprint(img_asset)

    # 构造 1 槽信号量并预先占满，验证无死等且返回结构化 503 + Retry-After。
    busy_sem = threading.BoundedSemaphore(1)
    assert busy_sem.acquire(blocking=False)
    monkeypatch.setattr(media_repo, "_PREVIEW_DECODE_SEMAPHORE", busy_sem)
    monkeypatch.setattr(media_repo, "_PREVIEW_DECODE_ACQUIRE_TIMEOUT", 0.05)
    monkeypatch.setattr(media_repo, "_PREVIEW_BUSY_RETRY_AFTER", 1)

    with TestClient(create_app()) as client:
        busy = client.get(
            "/api/media-preview",
            headers=AUTH,
            params={"asset_id": "qin796_img", "w": 256, "v": version},
        )
        assert busy.status_code == 503
        assert busy.headers.get("retry-after") == "1"
        assert busy.headers.get("cache-control") == "private, no-store"
        detail = busy.json()["detail"]
        assert detail["code"] == "PREVIEW_DECODE_BUSY"
        assert detail["retryable"] is True
        assert detail["retry_after"] == 1

        # 释放解码槽位后，同一请求退避重试应恢复 200 并产出真实图片字节。
        busy_sem.release()
        recovered = client.get(
            "/api/media-preview",
            headers=AUTH,
            params={"asset_id": "qin796_img", "w": 256, "v": version},
        )
        assert recovered.status_code == 200
        assert recovered.content
        assert recovered.headers["content-type"].startswith("image/")


def test_ac1_media_process_failed_carries_retry_after_and_no_store(
    tmp_path: Path, monkeypatch: Any
) -> None:
    """瞬时视频抽帧失败（MEDIA_PROCESS_FAILED）亦返回 Retry-After 与 private, no-store。"""
    runtime = _setup_runtime(tmp_path, monkeypatch)
    _, vid_asset = _register_assets(runtime)
    version = media_repo._asset_url_fingerprint(vid_asset)

    def fake_fail_video(_path: Path, _width: int) -> bytes:
        media_repo._unavailable("/api/media", "MEDIA_PROCESS_FAILED", "视频抽帧失败")
        return b""

    monkeypatch.setattr(media_repo, "_video_frame_bytes", fake_fail_video)

    with TestClient(create_app()) as client:
        resp = client.get(
            "/api/media-preview",
            headers=AUTH,
            params={"asset_id": "qin796_vid", "w": 256, "v": version},
        )
        assert resp.status_code == 503
        assert resp.headers.get("retry-after") == "1"
        assert resp.headers.get("cache-control") == "private, no-store"
        assert resp.json()["detail"]["code"] == "MEDIA_PROCESS_FAILED"


def test_ac2_cache_only_preserves_404_anti_enumeration_security_semantics(
    tmp_path: Path, monkeypatch: Any
) -> None:
    """严格保持 cache_only=1 未命中与未知资产同返回 404 PREVIEW_CACHE_MISS，未鉴权仍 401。"""
    runtime = _setup_runtime(tmp_path, monkeypatch)
    img_asset, _ = _register_assets(runtime)
    version = media_repo._asset_url_fingerprint(img_asset)

    with TestClient(create_app()) as client:
        unauth = client.get(
            "/api/media-preview",
            params={"asset_id": "qin796_img", "w": 256, "v": version, "cache_only": "1"},
        )
        assert unauth.status_code == 401

        miss_known = client.get(
            "/api/media-preview",
            headers=AUTH,
            params={"asset_id": "qin796_img", "w": 256, "v": version, "cache_only": "1"},
        )
        miss_unknown = client.get(
            "/api/media-preview",
            headers=AUTH,
            params={"asset_id": "not_registered_asset", "w": 256, "v": version, "cache_only": "1"},
        )
        assert miss_known.status_code == 404
        assert miss_unknown.status_code == 404
        assert miss_known.json() == miss_unknown.json()
        assert miss_known.json()["detail"]["code"] == "PREVIEW_CACHE_MISS"
        assert miss_known.headers.get("cache-control") == "private, no-store"


def test_ac2_registry_annotates_has_provenance_without_breaking_provenance_404_contract(
    tmp_path: Path, monkeypatch: Any
) -> None:
    """普通扫描素材下发 has_provenance=False，产物素材下发 True；既有 /provenance 404 契约不退化。"""
    runtime = _setup_runtime(tmp_path, monkeypatch)
    _register_assets(runtime)
    output_root = tmp_path / "produced"
    output_root.mkdir()
    default_asset_registry_service.configure_produced_roots(
        {"out_main": output_root}, source_roots={"src_main": runtime["roots"]}
    )
    try:
        default_asset_registry_service.register_produced_asset(
            "qin796_produced",
            provenance={
                "project_id": "proj-1",
                "task_id": "task-1",
                "artifact_version_id": "ver-1",
                "reference_asset_ids": ["qin796_img"],
                "shot_ids": ["shot-1"],
                "produced_by": "agent_pipeline",
            },
            target_root_id="out_main",
        )
        with TestClient(create_app()) as client:
            plain_detail = client.get("/api/asset-registry/assets/qin796_img", headers=AUTH)
            assert plain_detail.status_code == 200
            assert plain_detail.json()["asset"]["has_provenance"] is False

            listing = client.get("/api/asset-registry/assets", headers=AUTH, params={"limit": 50})
            assert listing.status_code == 200
            by_id = {item["id"]: item for item in listing.json().get("items", [])}
            assert by_id["qin796_img"]["has_provenance"] is False

            # 既有 /provenance 404 契约维持不变
            plain_prov = client.get("/api/asset-registry/assets/qin796_img/provenance", headers=AUTH)
            assert plain_prov.status_code == 404
            assert plain_prov.json()["detail"]["code"] == "PROVENANCE_NOT_FOUND"

            # 产物素材通过 /provenance 正常返回 200，且总览快照标注 has_provenance=True
            prod_prov = client.get("/api/asset-registry/assets/qin796_produced/provenance", headers=AUTH)
            assert prod_prov.status_code == 200
            assert prod_prov.json()["provenance"]["task_id"] == "task-1"
            overview = client.get("/api/asset-registry", headers=AUTH)
            assert overview.status_code == 200
            ov_by_id = {a.get("asset_id") or a.get("id"): a for a in overview.json()["assets"]}
            assert ov_by_id["qin796_img"]["has_provenance"] is False
            assert ov_by_id["qin796_produced"]["has_provenance"] is True
    finally:
        default_asset_registry_service.configure_produced_roots({}, source_roots={})
        default_asset_registry_service._assets.clear()
