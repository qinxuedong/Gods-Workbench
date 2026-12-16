# -*- coding: utf-8 -*-
# Copyright 2026 qinxuedong (Gods-Workbench Authors)
# SPDX-License-Identifier: FSL-1.1-Apache-2.0
#
# QIN-709：GitHub Releases 资产的多源回退与 sha256 校验（Mock HTTP，零真实联网）。

from __future__ import annotations

import hashlib
import http.server
import json
import threading
from pathlib import Path
from typing import Any, Dict, List

import pytest
from fastapi.testclient import TestClient

from gw.api.app import create_app
from gw.fonts import catalog as font_catalog
from gw.fonts import downloader as font_downloader

AUTH = {"Authorization": "Bearer cleanroom-test", "X-User-Role": "editor"}

FACE_BODY = b"OTTO" + b"5" * 128
LANGUAGES = [{"id": "zh_Hans", "name": "Chinese, Simplified", "autonym": "简体中文", "script": "Hani"}]


class _ReleaseHandler(http.server.BaseHTTPRequestHandler):
    paths: List[str] = []

    def do_GET(self) -> None:  # noqa: N802 - BaseHTTPRequestHandler 约定
        path = self.path.split("?", 1)[0]
        _ReleaseHandler.paths.append(path)
        if path.startswith("/proxy/"):
            # 镜像先 404，验证会继续回退到 github 直连。
            self.send_response(404)
            self.end_headers()
            return
        if path.startswith("/rel/"):
            body = FACE_BODY
            if path.endswith("Tampered.ttf"):
                # 保持字节数一致、只改内容，专测摘要校验而不是大小校验。
                body = b"X" + FACE_BODY[1:]
            self.send_response(200)
            self.send_header("Content-Length", str(len(body)))
            self.end_headers()
            self.wfile.write(body)
            return
        self.send_response(404)
        self.end_headers()

    def log_message(self, *args: Any) -> None:
        return


@pytest.fixture()
def release_server() -> str:
    _ReleaseHandler.paths = []
    httpd = http.server.ThreadingHTTPServer(("127.0.0.1", 0), _ReleaseHandler)
    thread = threading.Thread(target=httpd.serve_forever, daemon=True)
    thread.start()
    try:
        yield f"http://127.0.0.1:{httpd.server_port}"
    finally:
        httpd.shutdown()
        httpd.server_close()


def _sha(data: bytes) -> str:
    return hashlib.sha256(data).hexdigest()


def _face(name: str, body: bytes) -> Dict[str, Any]:
    return {
        "path": name,
        "size": len(body),
        "sha256": _sha(body),
        "style": "normal",
        "weight": 400,
        "axes": [],
        "postscript": [name.rsplit(".", 1)[0]],
        "role": "font",
    }


def _write_index(directory: Path, base: str) -> None:
    directory.mkdir(parents=True, exist_ok=True)
    payload = {
        "schema": 1,
        "version": "fixture-release",
        "source": "cn-fonts",
        "commit": "commit-release",
        "source_info": {
            "id": "cn-fonts",
            "name": "国内开源中文字体",
            "url_templates": {
                "repo": [
                    f"{base}/jsd/{{repo}}@{{ref}}/{{path}}",
                    f"{base}/raw/{{repo}}/{{ref}}/{{path}}",
                ],
                "release": [f"{base}/rel/{{repo}}/{{ref}}/{{path}}"],
            },
        },
        "languages": LANGUAGES,
        "families": [
            {
                "family": "Release Fixture",
                "source": "cn-fonts",
                "categories": ["SERIF"],
                "languages": [0],
                "scripts": ["Hani"],
                "license": "OFL-1.1",
                "license_path": "OFL.txt",
                "license_file": {"path": "OFL.txt", "size": 9, "sha256": _sha(b"OFL text!"), "url_kind": "repo"},
                "distribution": "direct",
                "official_url": "https://example.invalid/release",
                "url_kind": "release",
                "repo": "fixture/release-fonts",
                "ref": "v9.9.9",
                "files": [
                    _face("Release-Regular.ttf", FACE_BODY),
                    _face("Tampered.ttf", FACE_BODY),
                ],
            }
        ],
    }
    raw = json.dumps(payload, ensure_ascii=False).encode("utf-8")
    (directory / "cn-fonts.json").write_bytes(raw)
    (directory / "sources.json").write_text(
        json.dumps(
            {
                "schema": 1,
                "version": "fixture-release",
                "indexes": [
                    {
                        "source": "cn-fonts",
                        "path": "indexes/cn-fonts.json",
                        "size": len(raw),
                        "sha256": _sha(raw),
                    }
                ],
            },
            ensure_ascii=False,
        ),
        encoding="utf-8",
    )


def _runtime(tmp_path: Path, monkeypatch: pytest.MonkeyPatch, base: str) -> Path:
    data = tmp_path / "data"
    data.mkdir()
    roots = tmp_path / "roots"
    roots.mkdir()
    index_dir = tmp_path / "font-indexes"
    _write_index(index_dir, base)
    monkeypatch.setenv("GW_RUNTIME_MODE", "test")
    monkeypatch.setenv("GW_AUTH_MODE", "local")
    monkeypatch.setenv("GW_DATA_DIR", str(data))
    monkeypatch.setenv("GW_LOCAL_AUTH_DB", str(tmp_path / "auth" / "auth.sqlite3"))
    monkeypatch.setenv("GW_VIDEO_DATA_DIR", str(tmp_path / "video"))
    monkeypatch.setenv("GW_ALLOWED_ROOTS", str(roots))
    monkeypatch.setenv("GW_DISABLE_AGENT_INTEGRATION", "1")
    monkeypatch.setenv("GW_FONT_INDEX_DIR", str(index_dir))
    monkeypatch.delenv("GW_FONT_SOURCE_BASES", raising=False)
    font_catalog.reset_cache()
    font_downloader.reset_runtime_state()
    return data


def test_release_source_order_uses_mirror_then_direct(release_server: str) -> None:
    """release 家族：镜像以「代理完整 URL」形态出现，jsDelivr 段自动跳过。"""
    font_downloader.update_settings({"mirror_base_url": f"{release_server}/proxy", "proxy_url": ""})
    bases = {
        "release": f"{release_server}/rel/fixture/release-fonts/v9.9.9",
    }
    urls = font_downloader.source_urls("Release-Regular.ttf", bases)
    assert urls == [
        f"{release_server}/proxy/{release_server}/rel/fixture/release-fonts/v9.9.9/Release-Regular.ttf",
        f"{release_server}/rel/fixture/release-fonts/v9.9.9/Release-Regular.ttf",
    ], "镜像必须排在最前，且不产生 jsDelivr 候选"
    font_downloader.update_settings({"mirror_base_url": ""})


def test_preview_falls_back_from_mirror_to_github_direct(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch, release_server: str
) -> None:
    """镜像 404 → 回退 Releases 直连；命中后写预览缓存且不触达 jsDelivr。"""
    _runtime(tmp_path, monkeypatch, release_server)
    with TestClient(create_app()) as client:
        settings = client.put(
            "/api/fonts/settings",
            json={"mirror_base_url": f"{release_server}/proxy"},
            headers=AUTH,
        )
        assert settings.status_code == 200
        family = client.get("/api/fonts/families/none", headers=AUTH)
        assert family.status_code == 404

        catalog = client.get("/api/fonts/catalog", headers=AUTH).json()
        item = catalog["families"][0]
        face = item["faces"][0]
        _ReleaseHandler.paths = []
        preview = client.post(
            "/api/fonts/preview",
            json={"family_id": item["family_id"], "face_key": face["face_key"]},
            headers=AUTH,
        )
        assert preview.status_code == 200, preview.text
        payload = preview.json()
        assert payload["cached"] is True
        assert payload["preview_kind"] == "full"
        assert any(path.startswith("/proxy/") for path in _ReleaseHandler.paths)
        assert any(path.startswith("/rel/") for path in _ReleaseHandler.paths)
        assert not any(path.startswith("/jsd/") for path in _ReleaseHandler.paths)


def test_tampered_release_asset_is_rejected(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch, release_server: str
) -> None:
    """sha256 不一致必须拒绝落盘，且不留下半成品缓存。"""
    data = _runtime(tmp_path, monkeypatch, release_server)
    with TestClient(create_app()) as client:
        catalog = client.get("/api/fonts/catalog", headers=AUTH).json()
        item = catalog["families"][0]
        tampered = next(face for face in item["faces"] if face["source_path"] == "Tampered.ttf")
        response = client.post(
            "/api/fonts/preview",
            json={"family_id": item["family_id"], "face_key": tampered["face_key"]},
            headers=AUTH,
        )
        assert response.status_code in (502, 503)
        assert response.json()["detail"]["code"] == "FONT_INTEGRITY_MISMATCH"
        preview_dir = data / "fonts" / "preview"
        leftovers = [path for path in preview_dir.glob("*") if path.is_file()] if preview_dir.is_dir() else []
        assert leftovers == [], "校验失败不得留下缓存或 .part 半成品"
