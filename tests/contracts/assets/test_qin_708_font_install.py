# -*- coding: utf-8 -*-
# Copyright 2026 qinxuedong (Gods-Workbench Authors)
# SPDX-License-Identifier: FSL-1.1-Apache-2.0
#
# QIN-708：预览缓存、托管安装、许可证、系统字体开关、崩溃恢复对账契约。

from __future__ import annotations

import hashlib
import http.server
import json
import threading
from pathlib import Path
from typing import Any, Dict

import pytest
from fastapi.testclient import TestClient

from gw.api.app import create_app
from gw.fonts import catalog as font_catalog
from gw.fonts import downloader as font_downloader
from gw.fonts import install as font_install

AUTH = {"Authorization": "Bearer cleanroom-test", "X-User-Role": "editor"}

FAMILY_NAME = "Catalog Alpha"
REGULAR = b"OTTO" + b"1" * 200
BOLD = b"OTTO" + b"2" * 300
LICENSE = b"Apache License 2.0 fixture"
FACES = {
    "ofl/Alpha/Alpha-Regular.ttf": REGULAR,
    "ofl/Alpha/Alpha-Bold.ttf": BOLD,
    "ofl/Alpha/LICENSE.txt": LICENSE,
}


def _sha(body: bytes) -> str:
    return hashlib.sha256(body).hexdigest()


class _Handler(http.server.BaseHTTPRequestHandler):
    hits: Dict[str, int] = {}

    def do_GET(self) -> None:  # noqa: N802 - BaseHTTPRequestHandler 约定
        path = self.path.split("?", 1)[0].lstrip("/")
        _Handler.hits[path] = _Handler.hits.get(path, 0) + 1
        body = FACES.get(path)
        if body is None:
            self.send_response(404)
            self.end_headers()
            return
        self.send_response(200)
        self.send_header("Content-Length", str(len(body)))
        self.end_headers()
        self.wfile.write(body)

    def log_message(self, *args: Any) -> None:
        return


@pytest.fixture()
def server() -> str:
    _Handler.hits = {}
    httpd = http.server.ThreadingHTTPServer(("127.0.0.1", 0), _Handler)
    thread = threading.Thread(target=httpd.serve_forever, daemon=True)
    thread.start()
    try:
        yield f"http://127.0.0.1:{httpd.server_port}"
    finally:
        httpd.shutdown()
        httpd.server_close()


def _face_entry(path: str, weight: int, body: bytes) -> Dict[str, Any]:
    return {
        "path": path,
        "size": len(body),
        "sha256": _sha(body),
        "style": "normal",
        "weight": weight,
        "axes": [],
        "postscript": [f"Alpha-{weight}"],
        "instances": [],
    }


def _write_index(directory: Path) -> None:
    directory.mkdir(parents=True, exist_ok=True)
    families = [
        {
            "family": FAMILY_NAME,
            "category": "SANS_SERIF",
            "categories": ["SANS_SERIF"],
            "languages": [0],
            "scripts": ["Latn"],
            "sample_script": "Latn",
            "license": "APACHE2",
            "license_path": "ofl/Alpha/LICENSE.txt",
            "license_file": {
                "path": "ofl/Alpha/LICENSE.txt",
                "size": len(LICENSE),
                "sha256": _sha(LICENSE),
            },
            "designer": "Fixture Designer",
            "files": [
                _face_entry("ofl/Alpha/Alpha-Regular.ttf", 400, REGULAR),
                _face_entry("ofl/Alpha/Alpha-Bold.ttf", 700, BOLD),
            ],
        }
    ]
    payload = {
        "schema": 1,
        "repo": "google/fonts",
        "ref": "fixture",
        "commit": "fixture-commit",
        "base_url": "",
        "fallback_base_url": "",
        "languages": [{"id": "en_Latn", "name": "English"}],
        "scripts": ["Latn"],
        "families": families,
    }
    raw = json.dumps(payload, ensure_ascii=False).encode("utf-8")
    (directory / "google-fonts.json").write_bytes(raw)
    sources = {
        "schema": 1,
        "version": "fixture-1",
        "indexes": [
            {
                "source": "google/fonts",
                "path": "indexes/google-fonts.json",
                "size": len(raw),
                "sha256": hashlib.sha256(raw).hexdigest(),
            }
        ],
    }
    (directory / "sources.json").write_text(json.dumps(sources), encoding="utf-8")


@pytest.fixture()
def client(tmp_path: Path, monkeypatch: pytest.MonkeyPatch, server: str):
    data = tmp_path / "data"
    data.mkdir()
    roots = tmp_path / "roots"
    roots.mkdir()
    os_fonts = tmp_path / "osfonts"
    os_fonts.mkdir()
    index_dir = tmp_path / "font-indexes"
    _write_index(index_dir)
    monkeypatch.setenv("GW_RUNTIME_MODE", "test")
    monkeypatch.setenv("GW_AUTH_MODE", "local")
    monkeypatch.setenv("GW_DATA_DIR", str(data))
    monkeypatch.setenv("GW_LOCAL_AUTH_DB", str(tmp_path / "auth" / "auth.sqlite3"))
    monkeypatch.setenv("GW_VIDEO_DATA_DIR", str(tmp_path / "video"))
    monkeypatch.setenv("GW_ALLOWED_ROOTS", str(roots))
    monkeypatch.setenv("GW_DISABLE_AGENT_INTEGRATION", "1")
    monkeypatch.setenv("GW_FONT_INDEX_DIR", str(index_dir))
    monkeypatch.setenv("GW_FONT_SOURCE_BASES", server)
    monkeypatch.setenv("GW_OS_FONT_DIR", str(os_fonts))
    font_catalog.reset_cache()
    font_downloader.reset_runtime_state()
    font_install.reset_reconcile_state()
    with TestClient(create_app()) as test_client:
        yield test_client, {"data": data, "roots": roots, "osfonts": os_fonts, "indexes": index_dir}


def _family(test_client: TestClient) -> Dict[str, Any]:
    return test_client.get("/api/fonts/catalog", headers=AUTH).json()["families"][0]


def test_preview_cache_install_license_and_uninstall(client) -> None:
    test_client, runtime = client
    family = _family(test_client)
    face = family["faces"][0]
    assert face["cached"] is False

    preview = test_client.post(
        "/api/fonts/preview",
        json={"family_id": family["family_id"], "face_key": face["face_key"]},
        headers=AUTH,
    )
    assert preview.status_code == 200
    assert preview.json()["cached"] is True
    cache_response = test_client.get(preview.json()["url"], headers=AUTH)
    assert cache_response.status_code == 200
    assert cache_response.content == REGULAR
    assert "immutable" in cache_response.headers.get("cache-control", "")
    assert preview.json()["sha256"] in preview.json()["url"]

    install = test_client.post(
        "/api/fonts/install",
        json={"family_id": family["family_id"], "face_keys": [], "system": False},
        headers=AUTH,
    )
    assert install.status_code == 200
    entries = install.json()["entries"]
    assert len(entries) == 2
    installed_dir = runtime["data"] / "fonts" / "installed"
    assert sorted(path.name for path in installed_dir.iterdir()) == sorted(
        [f"{_sha(REGULAR)}.ttf", f"{_sha(BOLD)}.ttf"]
    )
    licenses = runtime["data"] / "fonts" / "licenses"
    assert (licenses / f"{_sha(LICENSE)}.txt").read_bytes() == LICENSE
    assert not any(runtime["roots"].rglob("*")), "安装不得写入用户素材目录"

    listed = test_client.get("/api/fonts/installed", headers=AUTH).json()
    assert listed["total"] == 2
    assert {entry["status"] for entry in listed["entries"]} == {"ok"}
    assert {entry["license_sha256"] for entry in listed["entries"]} == {_sha(LICENSE)}

    library = test_client.get("/api/fonts/library", headers=AUTH).json()
    assert library["total"] == 1
    assert library["families"][0]["family_name"] == FAMILY_NAME
    assert library["families"][0]["origin"] == "installed"
    assert len(library["families"][0]["faces"]) == 2
    catalog_installed = test_client.get("/api/fonts/catalog?show=installed", headers=AUTH).json()
    assert catalog_installed["total"] == 1
    assert catalog_installed["installed_total"] == 1

    entry_id = entries[0]["entry_id"]
    file_response = test_client.get(f"/api/fonts/installed/{entry_id}/file", headers=AUTH)
    assert file_response.status_code == 200
    assert file_response.content in (REGULAR, BOLD)

    again = test_client.post(
        "/api/fonts/install",
        json={"family_id": family["family_id"], "face_keys": [], "system": False},
        headers=AUTH,
    )
    assert again.status_code == 200
    assert test_client.get("/api/fonts/installed", headers=AUTH).json()["total"] == 2
    assert len(list(installed_dir.iterdir())) == 2

    removed = test_client.delete(f"/api/fonts/installed/{entry_id}", headers=AUTH)
    assert removed.status_code == 200
    assert not (installed_dir / f"{_sha(REGULAR)}.ttf").exists()
    assert test_client.get("/api/fonts/installed", headers=AUTH).json()["total"] == 1
    assert len(test_client.get("/api/fonts/library", headers=AUTH).json()["families"][0]["faces"]) == 1


def test_system_install_conflict_and_toggle(client) -> None:
    test_client, runtime = client
    family = _family(test_client)
    os_dir = runtime["osfonts"]
    os_name = f"gw-{_sha(REGULAR)[:16]}.ttf"
    (os_dir / os_name).write_bytes(b"foreign font")
    conflict = test_client.post(
        "/api/fonts/install",
        json={"family_id": family["family_id"], "face_keys": [family["faces"][0]["face_key"]], "system": True},
        headers=AUTH,
    )
    assert conflict.status_code == 409
    assert conflict.json()["detail"]["code"] == "OS_FONT_CONFLICT"
    assert (os_dir / os_name).read_bytes() == b"foreign font"
    (os_dir / os_name).unlink()

    installed = test_client.post(
        "/api/fonts/install",
        json={"family_id": family["family_id"], "face_keys": [family["faces"][0]["face_key"]], "system": True},
        headers=AUTH,
    )
    assert installed.status_code == 200
    entry = installed.json()["entries"][0]
    assert entry["system"] is True
    assert (os_dir / os_name).read_bytes() == REGULAR
    assert test_client.get("/api/fonts/installed", headers=AUTH).json()["entries"][0]["system_state"] == "ok"

    turned_off = test_client.patch(
        f"/api/fonts/installed/{entry['entry_id']}", json={"system": False}, headers=AUTH
    )
    assert turned_off.status_code == 200
    assert not (os_dir / os_name).exists()

    turned_on = test_client.patch(
        f"/api/fonts/installed/{entry['entry_id']}", json={"system": True}, headers=AUTH
    )
    assert turned_on.status_code == 200
    assert (os_dir / os_name).is_file()

    removed = test_client.delete(f"/api/fonts/installed/{entry['entry_id']}", headers=AUTH)
    assert removed.status_code == 200
    assert not (os_dir / os_name).exists()


def test_reconcile_missing_and_partial_cleanup(client) -> None:
    test_client, runtime = client
    family = _family(test_client)
    installed = test_client.post(
        "/api/fonts/install",
        json={"family_id": family["family_id"], "face_keys": [family["faces"][0]["face_key"]], "system": False},
        headers=AUTH,
    ).json()
    entry = installed["entries"][0]
    managed = runtime["data"] / "fonts" / "installed" / f"{entry['sha256']}.ttf"
    managed.unlink()
    font_install.reset_reconcile_state()
    listed = test_client.get("/api/fonts/installed", headers=AUTH).json()
    assert listed["entries"][0]["status"] == "missing"
    assert test_client.get("/api/fonts/library", headers=AUTH).json()["total"] == 0

    part = runtime["data"] / "fonts" / "installed" / "orphan.part"
    part.write_bytes(b"partial")
    font_install.reset_reconcile_state()
    test_client.get("/api/fonts/installed", headers=AUTH)
    assert not part.exists(), "对账必须清理崩溃残留 .part"


def test_install_errors_and_settings(client) -> None:
    test_client, _ = client
    missing = test_client.post(
        "/api/fonts/install", json={"family_id": "unknown000000", "face_keys": []}, headers=AUTH
    )
    assert missing.status_code == 404
    assert missing.json()["detail"]["code"] == "FONT_FAMILY_NOT_FOUND"

    family = _family(test_client)
    bad_face = test_client.post(
        "/api/fonts/install",
        json={"family_id": family["family_id"], "face_keys": ["catalog:missing#0"]},
        headers=AUTH,
    )
    assert bad_face.status_code == 400
    assert bad_face.json()["detail"]["code"] == "FONT_FACE_NOT_FOUND"

    preview_missing = test_client.post(
        "/api/fonts/preview", json={"family_id": family["family_id"], "face_key": "nope#0"}, headers=AUTH
    )
    assert preview_missing.status_code == 400
    assert preview_missing.json()["detail"]["code"] == "FONT_FACE_NOT_FOUND"

    settings = test_client.get("/api/fonts/settings", headers=AUTH).json()["settings"]
    assert settings["source_order"] == ["jsdelivr", "mirror", "direct"]
    assert settings["system_install_default"] is False
    updated = test_client.put(
        "/api/fonts/settings",
        json={"system_install_default": True, "preview_cache_limit_bytes": 32 * 1024 * 1024},
        headers=AUTH,
    )
    assert updated.status_code == 200
    assert updated.json()["settings"]["system_install_default"] is True
    invalid = test_client.put(
        "/api/fonts/settings", json={"mirror_base_url": "ftp://example.com"}, headers=AUTH
    )
    assert invalid.status_code == 400
    assert invalid.json()["detail"]["code"] == "FONT_SETTINGS_INVALID"
    unknown_entry = test_client.patch(
        f"/api/fonts/installed/{'sha256:' + '0' * 64}", json={"system": True}, headers=AUTH
    )
    assert unknown_entry.status_code == 404
    assert unknown_entry.json()["detail"]["code"] == "FONT_ENTRY_NOT_FOUND"
