"""QIN-555 (#620)：时间线片段套用已登记 LUT 契约测试。"""

from __future__ import annotations

from copy import deepcopy

import pytest
from fastapi.testclient import TestClient

from gw.api.app import create_app
from gw.asset_registry import repository as asset_repo
from gw.core.errors import CleanroomException, VersionConflictException
from gw.episode_pipeline import repository as pipeline_repo
from gw.episode_pipeline.service import (
    apply_timeline_clip_lut,
    migrate_legacy_lut_override,
    set_timeline_clip_lut,
)

AUTH = {"Authorization": "Bearer cleanroom-test", "X-User-Role": "editor"}


def _register_asset(
    asset_id: str,
    name: str,
    kind: str = "lut",
    *,
    trashed: bool = False,
    deleted: bool = False,
    title: str = "Warm Film",
) -> str:
    def mutate(raw: dict) -> str:
        item = asset_repo._plain_asset(
            asset_id,
            name,
            kind,
            metadata={"lut": {"title": title, "lut_3d_size": 2}} if kind == "lut" else {},
        )
        if trashed:
            item["trashed"] = True
        if deleted:
            item["deleted"] = True
            item["deleted_at"] = "2026-12-22T00:00:00Z"
        raw["assets"][asset_id] = item
        return asset_id

    return asset_repo.state().mutate(mutate)


def _create_pipeline(client: TestClient) -> str:
    res = client.post(
        "/api/episode-pipelines",
        headers=AUTH,
        json={"project_id": "proj-qin-555", "title": "QIN-555 LUT Timeline"},
    )
    assert res.status_code == 201, res.text
    return res.json()["pipeline_id"]


def _base_manifest(lut_override: object | None = None, *, include_lut: bool = False) -> dict:
    overrides: dict = {
        "src": "/assets/shot-001.png#t=0,2.5",
        "crop": {"x": 0.0, "y": 0.0, "width": 1.0, "height": 1.0},
    }
    if include_lut:
        overrides["lut"] = lut_override
    return {
        "tracks": [
            {
                "track_id": "video-01",
                "kind": "video",
                "clips": [
                    {
                        "shot_id": "SC01_SH001",
                        "asset_id": "asset-shot-0001",
                        "media_type": "image",
                        "at": 0.0,
                        "duration": 2.5,
                        "overrides": overrides,
                    },
                    {
                        "shot_id": "SC01_SH002",
                        "asset_id": "asset-shot-0002",
                        "media_type": "image",
                        "at": 2.5,
                        "duration": 3.0,
                        "overrides": {"src": "/assets/shot-002.png#t=0,3.0"},
                    },
                ],
            }
        ],
        "metadata": {"source": "qin-555"},
    }


def test_timeline_lut_write_read_adjust_clear_and_cas():
    lut_a = _register_asset("asset-lut-0001", "warm-film.cube", "lut", title="Warm Film")
    lut_b = _register_asset("asset-lut-0002", "teal-night.cube", "lut", title="Teal Night")

    with TestClient(create_app()) as client:
        pipeline_id = _create_pipeline(client)

        # 1. 创建时套用已登记 LUT（缺省 intensity 归一化为 1.0）
        created = client.post(
            f"/api/episode-pipelines/{pipeline_id}/timeline-manifest",
            headers=AUTH,
            json=_base_manifest({"lut_asset_id": lut_a}, include_lut=True),
        )
        assert created.status_code == 201, created.text
        manifest = created.json()["timeline_manifest"]
        assert manifest["version"] == 1
        assert manifest["tracks"][0]["clips"][0]["overrides"]["lut"] == {
            "lut_asset_id": lut_a,
            "intensity": 1.0,
        }

        # 2. 通过服务层纯变换不修改入参，CAS 持久化切换 LUT 与强度
        snapshot = deepcopy(manifest)
        transformed = set_timeline_clip_lut(
            manifest, shot_id="SC01_SH001", lut_asset_id=lut_b, intensity=0.65
        )
        assert manifest == snapshot
        assert transformed["tracks"][0]["clips"][0]["overrides"]["lut"] == {
            "lut_asset_id": lut_b,
            "intensity": 0.65,
        }
        assert transformed["tracks"][0]["clips"][0]["overrides"]["crop"] == snapshot["tracks"][0]["clips"][0]["overrides"]["crop"]

        updated = apply_timeline_clip_lut(
            pipeline_id,
            shot_id="SC01_SH001",
            lut_asset_id=lut_b,
            intensity=0.65,
            expected_version=1,
        )
        assert updated["timeline_manifest"]["version"] == 2
        assert updated["timeline_manifest"]["tracks"][0]["clips"][0]["overrides"]["lut"] == {
            "lut_asset_id": lut_b,
            "intensity": 0.65,
        }

        # 3. 过期 expected_version 返回 409 VERSION_CONFLICT 且不静默覆盖
        with pytest.raises(VersionConflictException):
            apply_timeline_clip_lut(
                pipeline_id,
                shot_id="SC01_SH001",
                lut_asset_id=lut_a,
                intensity=0.3,
                expected_version=1,
            )

        # 4. 通过 PUT 传入 overrides.lut = None 清除 LUT，落盘后不保留 lut 键
        cleared_payload = deepcopy(updated["timeline_manifest"])
        cleared_payload["tracks"][0]["clips"][0]["overrides"]["lut"] = None
        cleared = client.put(
            f"/api/episode-pipelines/{pipeline_id}/timeline-manifest",
            headers=AUTH,
            json={"timeline_manifest": cleared_payload, "expected_version": 2},
        )
        assert cleared.status_code == 200, cleared.text
        cleared_manifest = cleared.json()["timeline_manifest"]
        assert cleared_manifest["version"] == 3
        assert "lut" not in cleared_manifest["tracks"][0]["clips"][0]["overrides"]

        # 5. GET 读取一致
        fetched = client.get(
            f"/api/episode-pipelines/{pipeline_id}/timeline-manifest",
            headers=AUTH,
        )
        assert fetched.status_code == 200
        assert fetched.json()["timeline_manifest"] == cleared_manifest


def test_timeline_lut_rejects_bare_string_invalid_intensity_non_lut_and_missing_asset():
    lut_ok = _register_asset("asset-lut-ok-0001", "valid.cube", "lut")
    img_asset = _register_asset("asset-img-0001", "frame.png", "image")
    trashed_lut = _register_asset("asset-lut-trashed-0001", "trashed.cube", "lut", trashed=True)

    with TestClient(create_app()) as client:
        pipeline_id = _create_pipeline(client)

        # POST 拒绝旧裸字符串
        bare = client.post(
            f"/api/episode-pipelines/{pipeline_id}/timeline-manifest",
            headers=AUTH,
            json=_base_manifest("golden-hour.cube", include_lut=True),
        )
        assert bare.status_code == 400
        assert bare.json()["detail"]["code"] == "INVALID_TIMELINE_LUT"

        # POST 拒绝非 lut 类型资产
        wrong_kind = client.post(
            f"/api/episode-pipelines/{pipeline_id}/timeline-manifest",
            headers=AUTH,
            json=_base_manifest({"lut_asset_id": img_asset, "intensity": 0.5}, include_lut=True),
        )
        assert wrong_kind.status_code == 400
        assert wrong_kind.json()["detail"]["code"] == "INVALID_TIMELINE_LUT"

        # POST 拒绝不存在或已入回收站的 LUT 资产（404 LUT_ASSET_NOT_FOUND）
        for missing_id in ("asset-lut-nonexistent", trashed_lut):
            missing = client.post(
                f"/api/episode-pipelines/{pipeline_id}/timeline-manifest",
                headers=AUTH,
                json=_base_manifest({"lut_asset_id": missing_id, "intensity": 0.5}, include_lut=True),
            )
            assert missing.status_code == 404
            assert missing.json()["detail"]["code"] == "LUT_ASSET_NOT_FOUND"

        # 先创建合法基线清单
        created = client.post(
            f"/api/episode-pipelines/{pipeline_id}/timeline-manifest",
            headers=AUTH,
            json=_base_manifest(),
        )
        assert created.status_code == 201
        manifest = created.json()["timeline_manifest"]

        # PUT 拒绝非法 intensity / 未知字段 / 裸字符串
        for bad_lut in (
            "legacy.cube",
            {"lut_asset_id": lut_ok, "intensity": -0.1},
            {"lut_asset_id": lut_ok, "intensity": 1.2},
            {"lut_asset_id": lut_ok, "intensity": True},
            {"lut_asset_id": lut_ok, "intensity": "0.5"},
            {"lut_asset_id": lut_ok, "intensity": 0.5, "extra": 1},
            {"lut_asset_id": "../escape.cube", "intensity": 0.5},
        ):
            payload = deepcopy(manifest)
            payload["tracks"][0]["clips"][0]["overrides"]["lut"] = bad_lut
            resp = client.put(
                f"/api/episode-pipelines/{pipeline_id}/timeline-manifest",
                headers=AUTH,
                json={"timeline_manifest": payload, "expected_version": 1},
            )
            assert resp.status_code == 400, f"expected 400 for {bad_lut!r}, got {resp.status_code}: {resp.text}"
            assert resp.json()["detail"]["code"] == "INVALID_TIMELINE_LUT"


def test_legacy_bare_string_read_compatibility_and_explicit_migration():
    lut_unique = _register_asset("asset-lut-unique-0001", "golden-hour.cube", "lut")
    _register_asset("asset-lut-dup-0001", "dup-look.cube", "lut")
    _register_asset("asset-lut-dup-0002", "dup-look.cube", "lut")

    with TestClient(create_app()) as client:
        pipeline_id = _create_pipeline(client)
        created = client.post(
            f"/api/episode-pipelines/{pipeline_id}/timeline-manifest",
            headers=AUTH,
            json=_base_manifest(),
        )
        assert created.status_code == 201
        manifest_id = created.json()["timeline_manifest"]["manifest_id"]

        # 模拟历史已落盘的旧裸字符串快照
        def inject_legacy(raw: dict) -> None:
            raw["timeline_manifests"][manifest_id]["tracks"][0]["clips"][0]["overrides"]["lut"] = "golden-hour.cube"

        pipeline_repo.state().mutate(inject_legacy)

        # GET 读取历史快照不报错
        fetched = client.get(
            f"/api/episode-pipelines/{pipeline_id}/timeline-manifest",
            headers=AUTH,
        )
        assert fetched.status_code == 200
        legacy_value = fetched.json()["timeline_manifest"]["tracks"][0]["clips"][0]["overrides"]["lut"]
        assert legacy_value == "golden-hour.cube"

        # 显式迁移：唯一匹配转为已登记资产引用
        migrated = migrate_legacy_lut_override(legacy_value)
        assert migrated == {"lut_asset_id": lut_unique, "intensity": 1.0}

        # 显式迁移：缺失返回 404 LUT_ASSET_NOT_FOUND
        with pytest.raises(CleanroomException) as not_found:
            migrate_legacy_lut_override("unknown-look.cube")
        assert not_found.value.status_code == 404
        assert not_found.value.code == "LUT_ASSET_NOT_FOUND"

        # 显式迁移：同名冲突返回 409 LEGACY_LUT_AMBIGUOUS
        with pytest.raises(CleanroomException) as ambiguous:
            migrate_legacy_lut_override("dup-look.cube")
        assert ambiguous.value.status_code == 409
        assert ambiguous.value.code == "LEGACY_LUT_AMBIGUOUS"
