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

"""QIN-616d：镜头登记覆盖率统计工具契约（只读，不入库、不触源目录）。"""

import json

from gw.asset_registry import repository as repo

from tools.scene_detection_coverage import collect_coverage, main


def _asset(name, *, status=None, reason=None, shots=0, suffix=".mp4"):
    metadata = {}
    if shots:
        metadata["video_segments"] = [
            {"start_sec": float(index), "end_sec": float(index) + 1}
            for index in range(shots)
        ]
    if status is not None:
        video_meta = {
            "scene_detection_status": status,
            "keyframe_status": "unavailable",
            "source_url": None,
        }
        if reason is not None:
            video_meta["reason_code"] = reason
        metadata["video_metadata"] = video_meta
    return {
        "name": name,
        "canonical_relpath": f"sources/{name}{suffix}",
        "metadata": metadata,
        "modified_at": "2026-12-12T00:00:00Z",
    }


def test_collect_coverage_counts_statuses_reasons_and_rerun_candidates():
    assets = {
        "ast_a": _asset("good.mp4", status="complete", shots=3),
        "ast_b": _asset(
            "broken.mp4", status="unavailable", reason="SCENE_DETECTION_FAILED"
        ),
        "ast_c": _asset(
            "noperobe.mov", status="unavailable", reason="MEDIA_PROBE_FAILED"
        ),
        "ast_d": _asset("unprobed.mp4"),
        "ast_e": _asset("note.txt", suffix=".txt"),
        "ast_f": _asset("noshots.mp4", status="complete"),
        "ast_g": {"name": "junk.mp4", "metadata": "junk"},
    }

    report = collect_coverage(assets)

    assert report["totals"] == {
        "assets": 7,
        "video_assets": 6,
        "assets_with_shots": 1,
        "total_shots": 3,
        "max_shots_per_asset": 3,
    }
    assert report["scene_detection_status_counts"] == {
        "complete": 2,
        "missing": 2,
        "unavailable": 2,
    }
    assert report["failure_reason_counts"] == {
        "MEDIA_PROBE_FAILED": 1,
        "SCENE_DETECTION_FAILED": 1,
    }
    assert report["shot_count_histogram"] == {
        "0": 5,
        "1-5": 1,
        "6-20": 0,
        "21+": 0,
    }
    assert [item["asset_id"] for item in report["rerun_candidates"]] == [
        "ast_b",
        "ast_c",
        "ast_d",
        "ast_g",
    ]
    assert report["rerun_candidates"][0] == {
        "asset_id": "ast_b",
        "name": "broken.mp4",
        "canonical_relpath": "sources/broken.mp4.mp4",
        "scene_detection_status": "unavailable",
        "reason_code": "SCENE_DETECTION_FAILED",
        "modified_at": "2026-12-12T00:00:00Z",
    }
    assert report["rerun_candidates"][2]["reason_code"] is None
    assert report["rerun_candidates"][3] == {
        "asset_id": "ast_g",
        "name": "junk.mp4",
        "canonical_relpath": "",
        "scene_detection_status": "missing",
        "reason_code": None,
        "modified_at": None,
    }


def test_collect_coverage_histogram_buckets_for_large_shot_counts():
    report = collect_coverage(
        {
            "ast_x": _asset("wide.mp4", status="complete", shots=20),
            "ast_y": _asset("huge.mp4", status="complete", shots=21),
        }
    )

    assert report["shot_count_histogram"] == {
        "0": 0,
        "1-5": 0,
        "6-20": 1,
        "21+": 1,
    }
    assert report["totals"]["total_shots"] == 41


def test_main_reports_empty_registry_and_writes_output(tmp_path, monkeypatch):
    monkeypatch.setenv("GW_DATA_DIR", str(tmp_path / "gw-data"))
    output = tmp_path / "coverage-report.json"

    assert main(["--output", str(output)]) == 0

    report = json.loads(output.read_text(encoding="utf-8"))
    assert report["totals"]["assets"] == 0, repo.state().read()["assets"]
    assert report["rerun_candidates"] == []


def test_main_writes_report_to_stdout(tmp_path, monkeypatch, capsys):
    monkeypatch.setenv("GW_DATA_DIR", str(tmp_path / "gw-data"))

    assert main([]) == 0

    report = json.loads(capsys.readouterr().out)
    assert report["totals"]["video_assets"] == 0
