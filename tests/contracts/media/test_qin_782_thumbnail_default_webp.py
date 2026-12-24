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

"""QIN-782 缩略图格式默认项改为 WebP：缺省/非法回落与显式 JXL 保留契约。"""

from __future__ import annotations

import io
from pathlib import Path

import pytest
from fastapi.testclient import TestClient
from PIL import Image

from gw.api.app import create_app
from gw.asset_registry import repository as asset_repo
from gw.core.errors import CleanroomException
from gw.media import repository as media_repo

AUTH = {"Authorization": "Bearer cleanroom-test", "X-User-Role": "editor"}


@pytest.fixture(autouse=True)
def media_runtime(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> dict[str, Path]:
    data_root = tmp_path / "gw-data"
    allowed_root = tmp_path / "roots"
    data_root.mkdir()
    allowed_root.mkdir()
    monkeypatch.setenv("GW_DATA_DIR", str(data_root))
    monkeypatch.setenv("GW_ALLOWED_ROOTS", str(allowed_root))
    monkeypatch.setenv("GW_RUNTIME_MODE", "test")
    monkeypatch.setenv("GW_LOCAL_AUTH_DB", str(tmp_path / "gw-auth" / "auth.sqlite3"))
    monkeypatch.setenv("GW_VIDEO_DATA_DIR", str(tmp_path / "gw-video"))
    return {"data": data_root, "roots": allowed_root}


def _register_png(runtime: dict[str, Path], name: str = "qin782-source.png") -> str:
    source = runtime["roots"] / name
    image = Image.new("RGB", (320, 180), (30, 90, 150))
    buffer = io.BytesIO()
    image.save(buffer, format="PNG")
    source.write_bytes(buffer.getvalue())
    created = asset_repo.import_assets(
        [{"name": source.name, "kind": "image"}], "image", None
    )
    asset_id = created["asset_ids"][0]
    asset_repo.update_asset(
        asset_id,
        {"display_path": str(source), "expected_version": created["revision"]},
    )
    return asset_id


def _stub_jxl_encoder(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setattr(
        media_repo, "_encode_jxl_thumbnail", lambda _png: b"\xff\x0aQIN-782-JXL"
    )


def test_fresh_settings_default_to_webp_and_generate_webp(
    media_runtime: dict[str, Path],
) -> None:
    client = TestClient(create_app())
    snapshot = client.get("/api/asset-thumbnails/settings", headers=AUTH)
    assert snapshot.status_code == 200, snapshot.text
    assert snapshot.json()["format"] == "webp"

    asset_id = _register_png(media_runtime)
    generated = media_repo.generate_thumbnail({"asset_id": asset_id, "width": 256})
    assert generated["format"] == "webp"
    output = media_runtime["data"] / generated["output"]
    assert output.suffix == ".webp"
    raw = output.read_bytes()
    assert len(raw) <= 15 * 1024
    with Image.open(io.BytesIO(raw)) as image:
        assert image.format == "WEBP"

    preview = media_repo.preview_bytes({"asset_id": asset_id, "w": 256})
    assert preview["media_type"] == "image/webp"
    assert preview["bytes"].startswith(b"RIFF")


def test_missing_or_invalid_format_falls_back_to_webp(
    media_runtime: dict[str, Path],
) -> None:
    media_repo.settings_state().write(
        {
            "revision": 3,
            "asset_proxy": {"enabled": False},
            "thumbnails": {"mode": "source", "cache_folder": "god-cache", "width": 256},
        }
    )
    assert media_repo.get_thumbnail_settings()["format"] == "webp"

    patched = media_repo.patch_thumbnail_settings({"width": 128, "expected_version": 3})
    assert patched["format"] == "webp"
    assert patched["revision"] == 4

    media_repo.settings_state().write(
        {
            "revision": 5,
            "asset_proxy": {"enabled": False},
            "thumbnails": {"mode": "source", "format": "png"},
        }
    )
    assert media_repo.get_thumbnail_settings()["format"] == "webp"
    assert media_repo._thumbnail_format({}) == "webp"
    assert media_repo._thumbnail_format({"format": "unknown"}) == "webp"
    assert media_repo._resolve_effective_preview_format({}, {}) == ("webp", False)

    with pytest.raises(CleanroomException) as exc:
        media_repo.patch_thumbnail_settings({"format": "png", "expected_version": 5})
    assert exc.value.status_code == 400
    assert exc.value.code == "INVALID_REQUEST"


def test_explicit_jxl_setting_is_preserved_and_generates_jxl(
    media_runtime: dict[str, Path], monkeypatch: pytest.MonkeyPatch
) -> None:
    client = TestClient(create_app())
    snapshot = client.get("/api/asset-thumbnails/settings", headers=AUTH).json()
    updated = client.patch(
        "/api/asset-thumbnails/settings",
        headers=AUTH,
        json={"format": "jxl", "expected_version": snapshot["revision"]},
    )
    assert updated.status_code == 200, updated.text
    assert updated.json()["format"] == "jxl"

    # 冷读：新请求直接读盘仍是 jxl，不被新默认值改写。
    cold = client.get("/api/asset-thumbnails/settings", headers=AUTH).json()
    assert cold["format"] == "jxl"

    _stub_jxl_encoder(monkeypatch)
    asset_id = _register_png(media_runtime, "qin782-jxl-source.png")
    generated = media_repo.generate_thumbnail({"asset_id": asset_id, "width": 256})
    assert generated["format"] == "jxl"
    assert (media_runtime["data"] / generated["output"]).suffix == ".jxl"
    assert media_repo.get_thumbnail_settings()["format"] == "jxl"

    # 显式 JXL 的请求级回退仍返回 webp，且不改写设置。
    fallback = media_repo.preview_bytes(
        {"asset_id": asset_id, "w": 256, "fallback": "webp"}
    )
    assert fallback["media_type"] == "image/webp"
    assert media_repo.get_thumbnail_settings()["format"] == "jxl"


def test_write_preview_fast_cache_defaults_missing_effective_format_to_webp(
    media_runtime: dict[str, Path], monkeypatch: pytest.MonkeyPatch
) -> None:
    source = media_runtime["roots"] / "qin782-fast.png"
    source.write_bytes(b"\x89PNG\r\n\x1a\n" + b"\0" * 32)
    stat = source.stat()
    scan_version = (
        int(stat.st_size),
        int(stat.st_mtime_ns),
        int(getattr(stat, "st_ino", 0) or 0),
        int(getattr(stat, "st_dev", 0) or 0),
    )
    asset = {"canonical_relpath": "shots/qin782-fast.png", "root_id": "root_qin782"}
    context = {"asset": asset, "scan_version": scan_version, "fingerprint": "fp-qin782"}
    monkeypatch.setattr(media_repo, "_registry_asset_identity", lambda _asset_id: context)
    cache_dir = media_runtime["data"] / "media_output" / "god-cache"
    cache_dir.mkdir(parents=True, exist_ok=True)
    descriptor = {
        "path": source,
        "cache_dir": cache_dir,
        "identity": media_repo._preview_source_identity_from_stat(stat, source),
    }
    body = b"RIFF\x04\x00\x00\x00WEBP"
    written = media_repo.write_preview_fast_cache(
        {"asset_id": "qin782_asset", "w": 256},
        descriptor,
        {"bytes": body, "media_type": "image/jxl"},
    )
    assert written is not None
    expected = media_repo._preview_cache_name(
        "qin782_asset",
        256,
        media_repo._preview_cache_digest(asset, scan_version),
        video=False,
        image_format="webp",
    )
    assert sorted(path.name for path in cache_dir.iterdir()) == [expected]
    assert (cache_dir / expected).read_bytes() == body