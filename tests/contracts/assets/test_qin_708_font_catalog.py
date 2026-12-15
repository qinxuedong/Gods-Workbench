# -*- coding: utf-8 -*-
# Copyright 2026 qinxuedong (Gods-Workbench Authors)
# SPDX-License-Identifier: FSL-1.1-Apache-2.0
#
# QIN-708：/api/fonts/catalog 三源合并、索引完整性、筛选与分页契约。

from __future__ import annotations

import hashlib
import json
from pathlib import Path
from typing import Any, Dict, Iterable, List

import pytest
from fastapi.testclient import TestClient

from gw.api.app import create_app
from gw.core.errors import CleanroomException
from gw.fonts import catalog as font_catalog

AUTH = {"Authorization": "Bearer cleanroom-test", "X-User-Role": "editor"}

LANGUAGES = [
    {"id": "en_Latn", "name": "English"},
    {"id": "ru_Cyrl", "name": "Russian"},
    {"id": "ko_Kore", "name": "Korean"},
]


def _sha(text: str) -> str:
    return hashlib.sha256(text.encode("utf-8")).hexdigest()


def _face(name: str, weight: int = 400) -> Dict[str, Any]:
    path = f"ofl/{name.replace(' ', '')}/{name.replace(' ', '')}-{weight}.ttf"
    return {
        "path": path,
        "size": 2048,
        "sha256": _sha(f"{name}:{weight}"),
        "style": "normal",
        "weight": weight,
        "axes": [],
        "postscript": [f"{name.replace(' ', '')}-{weight}"],
        "instances": [],
    }


def _family(name: str, category: str, language_ids: Iterable[int], scripts: Iterable[str]) -> Dict[str, Any]:
    return {
        "family": name,
        "category": category,
        "categories": [category],
        "languages": list(language_ids),
        "scripts": list(scripts),
        "sample_script": list(scripts)[0] if scripts else "",
        "license": "APACHE2",
        "license_path": f"ofl/{name.replace(' ', '')}/LICENSE.txt",
        "license_file": {
            "path": f"ofl/{name.replace(' ', '')}/LICENSE.txt",
            "size": 21,
            "sha256": _sha(f"license:{name}"),
        },
        "designer": f"{name} Designer",
        "files": [_face(name, 400), _face(name, 700)],
    }


def _write_index(directory: Path, sources: Dict[str, List[Dict[str, Any]]]) -> Path:
    directory.mkdir(parents=True, exist_ok=True)
    upstream = {"google-fonts": ("google/fonts", "google-fonts.json"), "noto": ("notofonts", "noto.json")}
    entries = []
    for source_key, families in sources.items():
        source_id, file_name = upstream[source_key]
        payload = {
            "schema": 1,
            "repo": source_id,
            "ref": f"ref-{source_key}",
            "commit": f"commit-{source_key}",
            "base_url": "https://example.invalid",
            "fallback_base_url": "https://example.invalid",
            "languages": LANGUAGES,
            "scripts": ["Latn"],
            "families": families,
        }
        raw = json.dumps(payload, ensure_ascii=False).encode("utf-8")
        (directory / file_name).write_bytes(raw)
        entries.append(
            {
                "source": source_id,
                "path": f"indexes/{file_name}",
                "size": len(raw),
                "sha256": hashlib.sha256(raw).hexdigest(),
            }
        )
    sources_path = directory / "sources.json"
    sources_path.write_text(
        json.dumps({"schema": 1, "version": "fixture-1", "indexes": entries}, ensure_ascii=False),
        encoding="utf-8",
    )
    return sources_path


def _runtime(tmp_path: Path, monkeypatch: pytest.MonkeyPatch, *, index_dir: Path | None = None) -> Dict[str, Path]:
    data = tmp_path / "data"
    data.mkdir()
    roots = tmp_path / "roots"
    roots.mkdir()
    if index_dir is None:
        index_dir = tmp_path / "font-indexes"
        _write_index(
            index_dir,
            {
                "google-fonts": [
                    _family("Catalog Alpha", "SANS_SERIF", [0], ["Latn"]),
                    _family("Catalog Beta", "SERIF", [1], ["Cyrl"]),
                ],
                "noto": [
                    _family("Noto Gamma", "SANS_SERIF", [2], ["Kore"]),
                    _family("Catalog Alpha", "SANS_SERIF", [0], ["Latn"]),
                ],
            },
        )
    monkeypatch.setenv("GW_RUNTIME_MODE", "test")
    monkeypatch.setenv("GW_AUTH_MODE", "local")
    monkeypatch.setenv("GW_DATA_DIR", str(data))
    monkeypatch.setenv("GW_LOCAL_AUTH_DB", str(tmp_path / "auth" / "auth.sqlite3"))
    monkeypatch.setenv("GW_VIDEO_DATA_DIR", str(tmp_path / "video"))
    monkeypatch.setenv("GW_ALLOWED_ROOTS", str(roots))
    monkeypatch.setenv("GW_DISABLE_AGENT_INTEGRATION", "1")
    monkeypatch.setenv("GW_FONT_INDEX_DIR", str(index_dir))
    font_catalog.reset_cache()
    return {"data": data, "roots": roots, "indexes": index_dir}


@pytest.fixture()
def client(tmp_path: Path, monkeypatch: pytest.MonkeyPatch):
    runtime = _runtime(tmp_path, monkeypatch)
    with TestClient(create_app()) as test_client:
        yield test_client, runtime


def test_catalog_merges_dedupes_filters_and_paginates(client) -> None:
    test_client, _ = client
    response = test_client.get("/api/fonts/catalog", headers=AUTH)
    assert response.status_code == 200
    payload = response.json()
    assert payload["total"] == 3, "同名家族必须按 family_id 去重（google 优先于 noto）"
    assert payload["installed_total"] == 0
    assert payload["index_version"] == "fixture-1"
    assert payload["index_commit"] == "commit-google-fonts"
    assert payload["index_commits"] == {"google-fonts": "commit-google-fonts", "noto": "commit-noto"}
    assert [family["family_name"] for family in payload["families"]] == [
        "Catalog Alpha",
        "Catalog Beta",
        "Noto Gamma",
    ]
    assert payload["families"][0]["source"] == "google-fonts"
    facets = payload["facets"]
    sources = {item["id"]: item["count"] for item in facets["sources"]}
    assert sources == {"local": 0, "google-fonts": 2, "noto": 1}
    assert {item["id"]: item["count"] for item in facets["languages"]}["ru"] == 1
    assert {item["id"]: item["count"] for item in facets["scripts"]}["korean"] == 1
    assert {item["id"]: item["count"] for item in facets["categories"]}["serif"] == 1

    assert test_client.get("/api/fonts/catalog?source=noto", headers=AUTH).json()["total"] == 1
    assert test_client.get("/api/fonts/catalog?language=ru", headers=AUTH).json()["total"] == 1
    assert test_client.get("/api/fonts/catalog?script=korean", headers=AUTH).json()["total"] == 1
    assert test_client.get("/api/fonts/catalog?category=serif", headers=AUTH).json()["total"] == 1
    assert test_client.get("/api/fonts/catalog?q=gamma", headers=AUTH).json()["total"] == 1
    assert test_client.get("/api/fonts/catalog?q=English", headers=AUTH).json()["total"] == 1
    assert test_client.get("/api/fonts/catalog?q=Russian", headers=AUTH).json()["total"] == 1
    assert test_client.get("/api/fonts/catalog?show=not-installed", headers=AUTH).json()["total"] == 3
    assert test_client.get("/api/fonts/catalog?show=installed", headers=AUTH).json()["total"] == 0

    first_page = test_client.get("/api/fonts/catalog?offset=0&limit=2", headers=AUTH).json()
    second_page = test_client.get("/api/fonts/catalog?offset=2&limit=2", headers=AUTH).json()
    assert len(first_page["families"]) == 2 and first_page["total"] == 3
    assert len(second_page["families"]) == 1
    assert second_page["families"][0]["family_name"] == "Noto Gamma"
    assert first_page["face_total"] == 6


def test_catalog_detail_and_auth_and_unknown_family(client) -> None:
    test_client, _ = client
    assert test_client.get("/api/fonts/catalog").status_code == 401
    assert test_client.get("/api/fonts/families/unknown000000000").status_code == 401

    listing = test_client.get("/api/fonts/catalog", headers=AUTH).json()
    family = listing["families"][1]
    detail = test_client.get(f"/api/fonts/families/{family['family_id']}", headers=AUTH)
    assert detail.status_code == 200
    assert detail.json()["family"]["family_name"] == "Catalog Beta"
    assert detail.json()["family"]["origin"] == "catalog"
    assert detail.json()["family"]["faces"][0]["face_key"].startswith("catalog:google-fonts:sha256:")
    assert detail.json()["family"]["faces"][0]["url"].startswith("/api/fonts/cache/")
    assert detail.json()["family"]["license_file"]["path"].endswith("LICENSE.txt")

    missing = test_client.get("/api/fonts/families/does-not-exist", headers=AUTH)
    assert missing.status_code == 404
    assert missing.json()["detail"]["code"] == "FONT_FAMILY_NOT_FOUND"


def test_catalog_index_integrity_and_unavailable(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    index_dir = tmp_path / "font-indexes"
    sources_path = _write_index(
        index_dir, {"google-fonts": [_family("Catalog Alpha", "SANS_SERIF", [0], ["Latn"])]}
    )
    _runtime(tmp_path, monkeypatch, index_dir=index_dir)
    google = index_dir / "google-fonts.json"
    google.write_bytes(google.read_bytes()[:-1] + b" ")
    with pytest.raises(CleanroomException) as corrupted:
        font_catalog.load_indexes()
    assert corrupted.value.code == "FONT_INDEX_INTEGRITY"

    monkeypatch.setenv("GW_FONT_INDEX_DIR", "relative/path")
    font_catalog.reset_cache()
    with pytest.raises(CleanroomException) as invalid:
        font_catalog.load_indexes()
    assert invalid.value.code == "FONT_INDEX_UNAVAILABLE"

    empty_dir = tmp_path / "empty-indexes"
    empty_dir.mkdir()
    (empty_dir / "sources.json").write_text("{}", encoding="utf-8")
    monkeypatch.setenv("GW_FONT_INDEX_DIR", str(empty_dir))
    font_catalog.reset_cache()
    assert font_catalog.load_indexes()["family_count"] == 0
    assert sources_path.is_file()


def test_catalog_endpoint_reports_integrity_error(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    index_dir = tmp_path / "font-indexes"
    _write_index(index_dir, {"google-fonts": [_family("Catalog Alpha", "SANS_SERIF", [0], ["Latn"])]})
    _runtime(tmp_path, monkeypatch, index_dir=index_dir)
    google = index_dir / "google-fonts.json"
    google.write_bytes(google.read_bytes()[:-1] + b" ")
    font_catalog.reset_cache()
    with TestClient(create_app()) as test_client:
        corrupted = test_client.get("/api/fonts/catalog", headers=AUTH)
        assert corrupted.status_code == 503
        assert corrupted.json()["detail"]["code"] == "FONT_INDEX_INTEGRITY"


def test_default_index_matches_frozen_contract(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.delenv("GW_FONT_INDEX_DIR", raising=False)
    monkeypatch.setenv("GW_RUNTIME_MODE", "test")
    font_catalog.reset_cache()
    bundle = font_catalog.load_indexes()
    assert bundle["family_count"] == 2070
    assert bundle["version"] == "1.2"
    assert bundle["commits"]["google-fonts"] == "45e3d5269e4a17d823f6d84470bc084dc5ae46f6"
    assert bundle["commits"]["noto"] == "93fac8abebe6c7fed0c5b7d2456d8fa484fa146c"
    assert font_catalog.SOURCES_JSON_SHA256 == (
        "743cfb4c57176befe8190108efcba43f315de33e747b15ec8694c0625a14c24f"
    )
    assert font_catalog.EXPECTED_INDEXES["google-fonts"]["size"] == 5_672_345
    assert font_catalog.EXPECTED_INDEXES["noto"]["size"] == 123_691
