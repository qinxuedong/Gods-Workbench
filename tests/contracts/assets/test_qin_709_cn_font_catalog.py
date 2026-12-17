# -*- coding: utf-8 -*-
# Copyright 2026 qinxuedong (Gods-Workbench Authors)
# SPDX-License-Identifier: FSL-1.1-Apache-2.0
#
# QIN-709：国内开源中文字体索引、guide 分级与中文语言维度契约。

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

AUTH = {"Authorization": "Bearer cleanroom-test", "X-User-Role": "editor"}

FACE_BODY = b"OTTO" + b"9" * 96
LANGUAGES = [
    {"id": "zh_Hans", "name": "Chinese, Simplified", "autonym": "简体中文", "script": "Hani"},
    {"id": "zh_Hant", "name": "Chinese, Traditional", "autonym": "繁體中文", "script": "Hani"},
    {"id": "en", "name": "English", "autonym": "English", "script": "Latn"},
]


class _MockHandler(http.server.BaseHTTPRequestHandler):
    paths: List[str] = []

    def do_GET(self) -> None:  # noqa: N802 - BaseHTTPRequestHandler 约定
        path = self.path.split("?", 1)[0]
        _MockHandler.paths.append(path)
        if path.endswith(".ttf"):
            self.send_response(200)
            self.send_header("Content-Length", str(len(FACE_BODY)))
            self.end_headers()
            self.wfile.write(FACE_BODY)
            return
        self.send_response(404)
        self.end_headers()

    def log_message(self, *args: Any) -> None:
        return


@pytest.fixture()
def mock_server() -> str:
    _MockHandler.paths = []
    httpd = http.server.ThreadingHTTPServer(("127.0.0.1", 0), _MockHandler)
    thread = threading.Thread(target=httpd.serve_forever, daemon=True)
    thread.start()
    try:
        yield f"http://127.0.0.1:{httpd.server_port}"
    finally:
        httpd.shutdown()
        httpd.server_close()


def _sha(data: bytes) -> str:
    return hashlib.sha256(data).hexdigest()


def _direct_family(name: str, *language_ids: int) -> Dict[str, Any]:
    return {
        "family": name,
        "source": "cn-fonts",
        "designer": "Fixture Designer",
        "designer_zh": "示例设计师",
        "categories": ["SERIF"],
        "languages": list(language_ids),
        "scripts": ["Hani", "Latn"],
        "license": "OFL-1.1",
        "license_path": "OFL.txt",
        "license_file": {
            "path": "OFL.txt",
            "size": 12,
            "sha256": _sha(b"OFL fixture"),
            "url_kind": "repo",
        },
        "distribution": "direct",
        "distribution_note": "SIL OFL 1.1：允许程序化下载。",
        "official_url": "https://example.invalid/fonts",
        "sample_text_zh": "天地玄黄，宇宙洪荒。",
        "url_kind": "release",
        "repo": "fixture/cn-fonts",
        "ref": "v1.0.0",
        "files": [
            {
                "path": f"{name.replace(' ', '')}-Regular.ttf",
                "size": len(FACE_BODY),
                "sha256": _sha(FACE_BODY),
                "style": "normal",
                "weight": 400,
                "axes": [],
                "postscript": [f"{name.replace(' ', '')}-Regular"],
                "role": "font",
            }
        ],
    }


def _guide_family(name: str, *language_ids: int) -> Dict[str, Any]:
    return {
        "family": name,
        "source": "cn-fonts",
        "designer": "Vendor",
        "designer_zh": "厂商",
        "categories": ["SANS_SERIF"],
        "languages": list(language_ids),
        "scripts": ["Hani", "Latn"],
        "license": "Vendor License",
        "license_path": None,
        "license_file": None,
        "distribution": "guide",
        "distribution_note": "授权不允许第三方内置，请从官方渠道下载后本地导入。",
        "official_url": "https://example.invalid/vendor",
        "sample_text_zh": "天地玄黄。",
        "url_kind": "repo",
        "repo": "",
        "ref": "",
        "files": [],
    }


def _write_index(directory: Path, base: str) -> Path:
    """写一份含 cn-fonts 的索引夹具；direct 家族走 Releases，guide 家族只登记引导。"""
    directory.mkdir(parents=True, exist_ok=True)
    payload = {
        "schema": 1,
        "version": "fixture-cn",
        "source": "cn-fonts",
        "commit": "commit-cn",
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
            _direct_family("Fixture WenKai", 0, 2),
            _direct_family("Fixture WenKai TC", 1),
            _guide_family("Fixture Vendor Sans", 0),
        ],
    }
    raw = json.dumps(payload, ensure_ascii=False).encode("utf-8")
    (directory / "cn-fonts.json").write_bytes(raw)
    sources_path = directory / "sources.json"
    sources_path.write_text(
        json.dumps(
            {
                "schema": 1,
                "version": "fixture-cn",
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
    return sources_path


def _runtime(tmp_path: Path, monkeypatch: pytest.MonkeyPatch, base: str) -> Dict[str, Path]:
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
    return {"data": data, "roots": roots, "indexes": index_dir}


def test_guide_family_listed_and_blocked_before_face_lookup(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch, mock_server: str
) -> None:
    """guide 家族必须进入目录，且预览/安装在查 face 之前被 409 拦截。"""
    _runtime(tmp_path, monkeypatch, mock_server)
    with TestClient(create_app()) as client:
        catalog = client.get("/api/fonts/catalog", headers=AUTH).json()
        guide = next(item for item in catalog["families"] if item["family_name"] == "Fixture Vendor Sans")
        assert guide["distribution"] == "guide"
        assert guide["faces"] == []
        assert guide["preview"] == {"available": False, "cached": False}
        assert guide["official_url"] == "https://example.invalid/vendor"
        assert guide["designer_zh"] == "厂商"
        assert guide["sample_text_zh"] == "天地玄黄。"

        before = len(_MockHandler.paths)
        preview = client.post(
            "/api/fonts/preview",
            json={"family_id": guide["family_id"], "face_key": "catalog:cn-fonts:sha256:none#0"},
            headers=AUTH,
        )
        assert preview.status_code == 409
        assert preview.json()["detail"]["code"] == "FONT_NOT_DISTRIBUTABLE"

        install = client.post(
            "/api/fonts/install",
            json={"family_id": guide["family_id"], "face_keys": [], "system": False},
            headers=AUTH,
        )
        assert install.status_code == 409
        assert install.json()["detail"]["code"] == "FONT_NOT_DISTRIBUTABLE"
        assert _MockHandler.paths[before:] == [], "guide 家族不得产生任何出向请求"


def test_language_facets_split_simplified_traditional_and_undetermined(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch, mock_server: str
) -> None:
    """中文语言维度必须区分简/繁，未细分条目单独计数且不并入简繁。"""
    _runtime(tmp_path, monkeypatch, mock_server)
    with TestClient(create_app()) as client:
        payload = client.get("/api/fonts/catalog", headers=AUTH).json()
        facets = {item["id"]: item for item in payload["facets"]["languages"]}
        assert facets["zh_Hans"]["count"] == 2, "Fixture WenKai 与 guide 家族都含简体中文"
        assert facets["zh_Hant"]["count"] == 1
        assert facets["zh_Hans"]["label_zh"] == "简体中文"
        assert facets["zh_Hant"]["label_zh"] == "繁体中文"
        order = [item["id"] for item in payload["facets"]["languages"]]
        assert order[:2] == ["zh_Hans", "zh_Hant"], "中文简/繁必须置顶"

        simplified = client.get("/api/fonts/catalog?language=zh_Hans", headers=AUTH).json()
        assert {item["family_name"] for item in simplified["families"]} == {
            "Fixture WenKai",
            "Fixture Vendor Sans",
        }
        # 连字符入参归一化后与下划线等价。
        hyphen = client.get("/api/fonts/catalog?language=zh-hant", headers=AUTH).json()
        assert [item["family_name"] for item in hyphen["families"]] == ["Fixture WenKai TC"]
        # 「中文（未细分）」不属于简/繁任一分支。
        undetermined = client.get("/api/fonts/catalog?language=zh", headers=AUTH).json()
        assert undetermined["total"] == 0


def test_default_cn_index_is_frozen_and_well_formed(monkeypatch: pytest.MonkeyPatch) -> None:
    """真实内置索引：家族数、直接接入与引导条目的字段完整性。"""
    monkeypatch.delenv("GW_FONT_INDEX_DIR", raising=False)
    monkeypatch.setenv("GW_RUNTIME_MODE", "test")
    font_catalog.reset_cache()
    bundle = font_catalog.load_indexes()

    assert bundle["version"] == "1.3"
    assert bundle["family_count"] == 2088, "2070（google+noto） + 18（cn-fonts）"
    assert bundle["commits"]["cn-fonts"] == "qin-709-index-20261216"
    families = [item for item in bundle["families"] if item["source"] == "cn-fonts"]
    assert len(families) == 18
    direct = [item for item in families if item["distribution"] == "direct"]
    guide = [item for item in families if item["distribution"] == "guide"]
    assert len(direct) == 10
    assert len(guide) == 8

    for family in direct:
        assert family["license"] in {"OFL-1.1", "Apache-2.0", "UFL-1.0"}, family["family_name"]
        assert family["faces"], family["family_name"]
        assert family["url_kind"] == "release"
        for face in family["faces"]:
            assert len(str(face["sha256"])) == 64, family["family_name"]
            assert int(face["size"]) > 0
            assert face["source_path"]
    for family in guide:
        assert family["official_url"], family["family_name"]
        assert family["faces"] == []
        assert family["preview"]["available"] is False


def test_preview_face_prefers_lightweight_woff2_role() -> None:
    """同字重同风格存在 role=preview 的 woff2 时必须优先选面。"""
    regular = {"face_key": "a", "role": "font", "weight_class": 400, "style": "normal", "format": "ttf"}
    regular_preview = {"face_key": "b", "role": "preview", "weight_class": 400, "style": "normal", "format": "woff2"}
    bold_preview = {"face_key": "c", "role": "preview", "weight_class": 700, "style": "normal", "format": "woff2"}
    assert font_catalog._select_preview_face({"faces": [regular, bold_preview, regular_preview]}, regular)["format"] == "woff2"
    bold = {"face_key": "d", "role": "font", "weight_class": 700, "style": "normal", "format": "ttf"}
    assert font_catalog._select_preview_face({"faces": [regular, bold_preview, bold]}, bold)["format"] == "woff2"
    # 没有预览专用字面时回退完整字体。
    assert font_catalog._select_preview_face({"faces": [regular]}, regular)["face_key"] == "a"


def test_release_bases_do_not_pretend_to_be_jsdelivr(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch, mock_server: str
) -> None:
    """Releases 家族只渲染 direct，绝不伪装成 jsDelivr 源。"""
    _runtime(tmp_path, monkeypatch, mock_server)
    bundle = font_catalog.load_indexes()
    family = next(item for item in bundle["families"] if item["family_name"] == "Fixture WenKai")
    bases = font_catalog.download_bases("cn-fonts", family)
    assert list(bases) == ["release"], "Releases 家族只产出 release 基址，不含 jsdelivr/direct"
    assert bases["release"] == f"{mock_server}/rel/fixture/cn-fonts/v1.0.0"
    repo_bases = font_catalog.download_bases(
        "cn-fonts", {"url_kind": "repo", "repo": "fixture/cn-fonts", "ref": "v1.0.0"}
    )
    assert "release" not in repo_bases
    assert repo_bases["jsdelivr"] == f"{mock_server}/jsd/fixture/cn-fonts@v1.0.0"
