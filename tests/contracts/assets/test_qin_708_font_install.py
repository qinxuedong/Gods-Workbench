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
from gw.core import storage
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
    fail: set[str] = set()

    def do_GET(self) -> None:  # noqa: N802 - BaseHTTPRequestHandler 约定
        path = self.path.split("?", 1)[0].lstrip("/")
        _Handler.hits[path] = _Handler.hits.get(path, 0) + 1
        body = None if path in _Handler.fail else FACES.get(path)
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
    _Handler.fail = set()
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


VENDOR = (
    Path(__file__).resolve().parents[3]
    / "web"
    / "vendor"
    / "fonts"
    / "SourceHanSansCN-Normal.otf"
)
VENDOR_BODIES = {"ofl/Vendor/Vendor.otf": VENDOR.read_bytes(), "ofl/Vendor/LICENSE.txt": LICENSE}


class _VendorHandler(http.server.BaseHTTPRequestHandler):
    def do_GET(self) -> None:  # noqa: N802 - BaseHTTPRequestHandler 约定
        body = VENDOR_BODIES.get(self.path.split("?", 1)[0].lstrip("/"))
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
def vendor_client(tmp_path: Path, monkeypatch: pytest.MonkeyPatch):
    body = VENDOR_BODIES["ofl/Vendor/Vendor.otf"]
    httpd = http.server.ThreadingHTTPServer(("127.0.0.1", 0), _VendorHandler)
    thread = threading.Thread(target=httpd.serve_forever, daemon=True)
    thread.start()
    data = tmp_path / "data"
    data.mkdir()
    roots = tmp_path / "roots"
    roots.mkdir()
    os_fonts = tmp_path / "osfonts"
    os_fonts.mkdir()
    index_dir = tmp_path / "font-indexes"
    index_dir.mkdir(parents=True, exist_ok=True)
    family = {
        "family": "Vendor Han",
        "category": "SANS_SERIF",
        "categories": ["SANS_SERIF"],
        "languages": [0],
        "scripts": ["Latn"],
        "sample_script": "Latn",
        "license": "OFL",
        "license_path": "ofl/Vendor/LICENSE.txt",
        "license_file": {
            "path": "ofl/Vendor/LICENSE.txt",
            "size": len(LICENSE),
            "sha256": _sha(LICENSE),
        },
        "designer": "Vendor Fixture",
        "files": [
            {
                "path": "ofl/Vendor/Vendor.otf",
                "size": len(body),
                "sha256": _sha(body),
                "style": "normal",
                "weight": 400,
                "axes": [],
                "postscript": ["SourceHanSansCN-Normal"],
                "instances": [],
            }
        ],
    }
    payload = {
        "schema": 1,
        "repo": "google/fonts",
        "ref": "fixture",
        "commit": "fixture-commit",
        "base_url": "",
        "fallback_base_url": "",
        "languages": [{"id": "en_Latn", "name": "English"}],
        "scripts": ["Latn"],
        "families": [family],
    }
    raw = json.dumps(payload, ensure_ascii=False).encode("utf-8")
    (index_dir / "google-fonts.json").write_bytes(raw)
    (index_dir / "sources.json").write_text(
        json.dumps(
            {
                "schema": 1,
                "version": "fixture-vendor",
                "indexes": [
                    {
                        "source": "google/fonts",
                        "path": "indexes/google-fonts.json",
                        "size": len(raw),
                        "sha256": hashlib.sha256(raw).hexdigest(),
                    }
                ],
            }
        ),
        encoding="utf-8",
    )
    monkeypatch.setenv("GW_RUNTIME_MODE", "test")
    monkeypatch.setenv("GW_AUTH_MODE", "local")
    monkeypatch.setenv("GW_DATA_DIR", str(data))
    monkeypatch.setenv("GW_LOCAL_AUTH_DB", str(tmp_path / "auth" / "auth.sqlite3"))
    monkeypatch.setenv("GW_VIDEO_DATA_DIR", str(tmp_path / "video"))
    monkeypatch.setenv("GW_ALLOWED_ROOTS", str(roots))
    monkeypatch.setenv("GW_DISABLE_AGENT_INTEGRATION", "1")
    monkeypatch.setenv("GW_FONT_INDEX_DIR", str(index_dir))
    monkeypatch.setenv("GW_FONT_SOURCE_BASES", f"http://127.0.0.1:{httpd.server_port}")
    monkeypatch.setenv("GW_OS_FONT_DIR", str(os_fonts))
    font_catalog.reset_cache()
    font_downloader.reset_runtime_state()
    font_install.reset_reconcile_state()
    try:
        with TestClient(create_app()) as test_client:
            yield test_client, {"data": data, "osfonts": os_fonts}
    finally:
        httpd.shutdown()
        httpd.server_close()


def test_system_install_detects_existing_same_family_font(vendor_client) -> None:
    """系统目录已有同家族/同 PostScript 的非本账本字体时，安装必须冲突拒绝。"""
    test_client, runtime = vendor_client
    os_dir = runtime["osfonts"]
    existing = os_dir / "SourceHanSansCN-Old.otf"
    existing.write_bytes(VENDOR_BODIES["ofl/Vendor/Vendor.otf"])
    family = _family(test_client)
    conflict = test_client.post(
        "/api/fonts/install",
        json={"family_id": family["family_id"], "face_keys": [], "system": True},
        headers=AUTH,
    )
    assert conflict.status_code == 409
    assert conflict.json()["detail"]["code"] == "OS_FONT_CONFLICT"
    assert not list(os_dir.glob("gw-*.otf")), "冲突时不得写入任何系统副本"

    existing.unlink()
    installed = test_client.post(
        "/api/fonts/install",
        json={"family_id": family["family_id"], "face_keys": [], "system": True},
        headers=AUTH,
    )
    assert installed.status_code == 200
    assert len(list(os_dir.glob("gw-*.otf"))) == 1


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


def test_partial_install_keeps_remaining_faces_visible_and_installable(client) -> None:
    """只装一个字面后，同族其余字面必须仍在目录/详情可见并可补装。"""
    test_client, _ = client
    family = _family(test_client)
    keys = [face["face_key"] for face in family["faces"]]
    assert len(keys) == 2
    first = test_client.post(
        "/api/fonts/install",
        json={"family_id": family["family_id"], "face_keys": [keys[0]], "system": False},
        headers=AUTH,
    )
    assert first.status_code == 200

    merged = next(
        item
        for item in test_client.get("/api/fonts/catalog", headers=AUTH).json()["families"]
        if item["family_id"] == family["family_id"]
    )
    assert len(merged["faces"]) == 2, "已安装叠加不得吞掉未安装字面"
    flags = {face["face_key"]: face["installed"] for face in merged["faces"]}
    assert flags[keys[0]] is True and flags[keys[1]] is False

    detail = test_client.get(f"/api/fonts/families/{family['family_id']}", headers=AUTH).json()
    assert len(detail["family"]["faces"]) == 2
    assert detail["family"]["installed"] is True

    second = test_client.post(
        "/api/fonts/install",
        json={"family_id": family["family_id"], "face_keys": [keys[1]], "system": False},
        headers=AUTH,
    )
    assert second.status_code == 200, second.text
    assert test_client.get("/api/fonts/installed", headers=AUTH).json()["total"] == 2


def test_rollback_keeps_previously_installed_system_copies(client) -> None:
    """整族补装失败时，先前已写入的系统副本与 OS 账本必须原样保留。"""
    test_client, runtime = client
    family = _family(test_client)
    keys = [face["face_key"] for face in family["faces"]]
    first = test_client.post(
        "/api/fonts/install",
        json={"family_id": family["family_id"], "face_keys": [keys[0]], "system": True},
        headers=AUTH,
    )
    assert first.status_code == 200
    os_dir = runtime["osfonts"]
    assert len(list(os_dir.glob("gw-*.ttf"))) == 1

    _Handler.fail.add("ofl/Alpha/Alpha-Bold.ttf")
    failed = test_client.post(
        "/api/fonts/install",
        json={"family_id": family["family_id"], "face_keys": [], "system": True},
        headers=AUTH,
    )
    assert failed.status_code == 503
    assert len(list(os_dir.glob("gw-*.ttf"))) == 1, "回滚不得删除此前已存在的系统副本"
    os_ledger = storage.JsonState(
        font_install.OS_LEDGER_NAMESPACE, lambda: {"revision": 1, "entries": []}
    ).read()
    assert len(os_ledger["entries"]) == 1
    installed = test_client.get("/api/fonts/installed", headers=AUTH).json()
    assert installed["total"] == 1
    assert installed["entries"][0]["system"] is True


def test_conflict_scan_has_no_file_count_cap(vendor_client) -> None:
    """系统目录塞满占位字体也不能让冲突字体逃过扫描。"""
    test_client, runtime = vendor_client
    os_dir = runtime["osfonts"]
    for index in range(130):
        (os_dir / f"placeholder-{index:03d}.ttf").write_bytes(b"OTTO" + b"0" * 32)
    conflict = os_dir / "zzz-user-conflict.otf"
    conflict.write_bytes(VENDOR_BODIES["ofl/Vendor/Vendor.otf"])
    family = _family(test_client)
    response = test_client.post(
        "/api/fonts/install",
        json={"family_id": family["family_id"], "face_keys": [], "system": True},
        headers=AUTH,
    )
    assert response.status_code == 409
    assert response.json()["detail"]["code"] == "OS_FONT_CONFLICT"
    assert not list(os_dir.glob("gw-*.otf")), "冲突时不得写入系统副本"


def test_license_failure_rejects_install(client) -> None:
    """许可证声明存在但拉取失败：必须拒绝安装且不落任何字体副本。"""
    test_client, runtime = client
    family = _family(test_client)
    _Handler.fail.add("ofl/Alpha/LICENSE.txt")
    failed = test_client.post(
        "/api/fonts/install",
        json={"family_id": family["family_id"], "face_keys": [], "system": False},
        headers=AUTH,
    )
    assert failed.status_code == 503
    assert failed.json()["detail"]["code"] == "FONT_LICENSE_UNAVAILABLE"
    installed_dir = runtime["data"] / "fonts" / "installed"
    licenses = runtime["data"] / "fonts" / "licenses"
    assert not list(installed_dir.glob("*.ttf")), "许可证失败不得落字体副本"
    assert not list(licenses.glob("*")), "许可证失败不得留下半成品"
    assert test_client.get("/api/fonts/installed", headers=AUTH).json()["total"] == 0

    _Handler.fail.discard("ofl/Alpha/LICENSE.txt")
    retried = test_client.post(
        "/api/fonts/install",
        json={"family_id": family["family_id"], "face_keys": [], "system": False},
        headers=AUTH,
    )
    assert retried.status_code == 200
    assert (licenses / f"{_sha(LICENSE)}.txt").read_bytes() == LICENSE


def test_multi_face_system_install_rolls_back_on_partial_failure(client) -> None:
    """多字面系统安装中途失败必须整体回滚：托管副本、系统副本、OS 账本、许可证全部撤销。"""
    test_client, runtime = client
    family = _family(test_client)
    _Handler.fail.add("ofl/Alpha/Alpha-Bold.ttf")
    failed = test_client.post(
        "/api/fonts/install",
        json={"family_id": family["family_id"], "face_keys": [], "system": True},
        headers=AUTH,
    )
    assert failed.status_code == 503
    installed_dir = runtime["data"] / "fonts" / "installed"
    licenses = runtime["data"] / "fonts" / "licenses"
    os_dir = runtime["osfonts"]
    assert not list(installed_dir.glob("*.ttf")), "回滚必须删除本轮新建托管副本"
    assert not list(os_dir.glob("gw-*")), "回滚必须删除本轮写入的系统字体副本"
    assert not list(licenses.glob("*")), "回滚必须删除本轮新下载的许可证"
    assert test_client.get("/api/fonts/installed", headers=AUTH).json()["total"] == 0
    os_ledger = storage.JsonState(
        font_install.OS_LEDGER_NAMESPACE, lambda: {"revision": 1, "entries": []}
    ).read()
    assert os_ledger["entries"] == [], "回滚必须清空本轮 OS 账本条目"

    _Handler.fail.discard("ofl/Alpha/Alpha-Bold.ttf")
    retried = test_client.post(
        "/api/fonts/install",
        json={"family_id": family["family_id"], "face_keys": [], "system": True},
        headers=AUTH,
    )
    assert retried.status_code == 200
    assert len(retried.json()["entries"]) == 2
    assert len(list(os_dir.glob("gw-*.ttf"))) == 2


def test_reconcile_cleans_orphan_os_entries(client) -> None:
    """崩溃恢复：OS 账本有、托管账本无的孤儿系统副本必须被对账清理。"""
    test_client, runtime = client
    family = _family(test_client)
    installed = test_client.post(
        "/api/fonts/install",
        json={"family_id": family["family_id"], "face_keys": [family["faces"][0]["face_key"]], "system": True},
        headers=AUTH,
    ).json()
    os_dir = runtime["osfonts"]
    os_name = f"gw-{installed['entries'][0]['sha256'][:16]}.ttf"
    assert (os_dir / os_name).is_file()

    # 模拟崩溃：托管账本丢失，只剩 OS 账本与系统副本。
    def _clear(state: Dict[str, Any]) -> Dict[str, Any]:
        state["entries"] = []
        state["revision"] = int(state.get("revision") or 1) + 1
        return state

    storage.JsonState(
        font_install.INSTALLED_NAMESPACE, lambda: {"revision": 1, "entries": []}
    ).mutate(_clear)
    font_install.reset_reconcile_state()
    assert test_client.get("/api/fonts/installed", headers=AUTH).json()["total"] == 0
    assert not list(os_dir.glob("gw-*.ttf")), "对账必须删除孤儿系统字体副本"
    os_ledger = storage.JsonState(
        font_install.OS_LEDGER_NAMESPACE, lambda: {"revision": 1, "entries": []}
    ).read()
    assert os_ledger["entries"] == [], "对账必须清掉孤儿 OS 账本条目"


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
