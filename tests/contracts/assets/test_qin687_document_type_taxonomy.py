"""QIN-687：资产库文档与其他分类名单、筛选和计数一致。"""

from __future__ import annotations

import time
from pathlib import Path

import pytest
from fastapi.testclient import TestClient

from gw.api.app import create_app
from gw.asset_registry import index_jobs

BASE = "/api/asset-registry"
AUTH = {"Authorization": "Bearer cleanroom-test", "X-User-Role": "editor"}
SAMPLE_DOCUMENTS = ("txt", "md", "pdf", "csv", "srt", "yaml", "yml", "ass", "ssa")
SAMPLE_VIDEOS = ("ts",)
SAMPLE_ARCHIVES = ("zip", "7z", "rar", "tar", "gz")


@pytest.fixture
def taxonomy_runtime(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> Path:
    root = tmp_path / "source"
    sample_folder = root / "taxonomy-samples"
    sample_folder.mkdir(parents=True)
    for extension in (*SAMPLE_DOCUMENTS, *SAMPLE_VIDEOS, *SAMPLE_ARCHIVES):
        (sample_folder / f"sample.{extension}").write_bytes(b"")

    monkeypatch.setenv("GW_AUTH_MODE", "local")
    monkeypatch.setenv("GW_DATA_DIR", str(tmp_path / "gw-data"))
    monkeypatch.setenv("GW_ALLOWED_ROOTS", str(root))
    if index_jobs._default:
        index_jobs._default.shutdown()
    index_jobs._default = None
    yield root
    if index_jobs._default:
        index_jobs._default.shutdown()
    index_jobs._default = None


def _wait_job(client: TestClient, job_id: str) -> dict:
    deadline = time.monotonic() + 8
    while time.monotonic() < deadline:
        response = client.get(f"{BASE}/workspace-jobs/{job_id}", headers=AUTH)
        assert response.status_code == 200, response.text
        job = response.json()["job"]
        if job["status"] in index_jobs.TERMINAL:
            return job
        time.sleep(0.02)
    pytest.fail("QIN-687 分类样本索引任务未在期限内终结")


def test_document_taxonomy_matches_filters_facets_and_folder_counts(taxonomy_runtime: Path):
    with TestClient(create_app()) as client:
        submitted = client.post(
            f"{BASE}/reindex",
            headers={**AUTH, "Idempotency-Key": "qin-687-taxonomy"},
            json={"background": True, "hash_files": False, "max_files": 100},
        )
        assert submitted.status_code == 202, submitted.text
        job = _wait_job(client, submitted.json()["job_id"])
        assert job["status"] == "succeeded", job

        all_assets = client.get(f"{BASE}/assets", headers=AUTH)
        documents = client.get(f"{BASE}/assets", headers=AUTH, params={"category": "document"})
        videos = client.get(f"{BASE}/assets", headers=AUTH, params={"category": "video"})
        other = client.get(f"{BASE}/assets", headers=AUTH, params={"category": "other"})
        assert all_assets.status_code == documents.status_code == videos.status_code == other.status_code == 200
        assert all_assets.json()["total"] == len(SAMPLE_DOCUMENTS) + len(SAMPLE_VIDEOS) + len(SAMPLE_ARCHIVES)
        assert {asset["name"] for asset in documents.json()["assets"]} == {
            f"sample.{extension}" for extension in SAMPLE_DOCUMENTS
        }
        assert {asset["name"] for asset in videos.json()["assets"]} == {
            f"sample.{extension}" for extension in SAMPLE_VIDEOS
        }
        assert {asset["name"] for asset in other.json()["assets"]} == {
            f"sample.{extension}" for extension in SAMPLE_ARCHIVES
        }

        facet_response = client.get(f"{BASE}/facets", headers=AUTH)
        assert facet_response.status_code == 200, facet_response.text
        category_counts = {entry["name"]: entry["count"] for entry in facet_response.json()["categories"]}
        assert category_counts["document"] == len(SAMPLE_DOCUMENTS)
        assert category_counts["video"] == len(SAMPLE_VIDEOS)
        assert category_counts["other"] == len(SAMPLE_ARCHIVES)
        assert sum(category_counts.values()) == all_assets.json()["total"]

        folder_response = client.get(f"{BASE}/folders", headers=AUTH)
        assert folder_response.status_code == 200, folder_response.text
        sample_folder = next(
            folder for folder in folder_response.json()["indexed_folders"]
            if folder.get("path") == "taxonomy-samples"
        )
        assert sample_folder["count"] == all_assets.json()["total"]
        assert sample_folder["categories"] == {
            "document": len(SAMPLE_DOCUMENTS),
            "video": len(SAMPLE_VIDEOS),
            "other": len(SAMPLE_ARCHIVES),
        }
