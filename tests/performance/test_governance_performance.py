"""QIN-675 5K 治理性能门禁，独立于契约分片。"""

from __future__ import annotations

import pytest
from fastapi.testclient import TestClient

from gw.api.app import create_app
from gw.asset_registry import governance
from gw.asset_registry import repository as repo
from gw.core import storage
from tests.contracts.assets.governance_performance_support import (
    COLD_CI_LIMIT_MS,
    HOT_CI_LIMIT_MS,
    _empty_index_snapshot,
    _synthetic_snapshot,
    assert_median_within_budget,
    clear_governance_cache,
    measure_median_ms,
)


def _patch_snapshot_sources(monkeypatch, snapshot: dict, tmp_path) -> None:
    monkeypatch.setattr(repo, "readonly_registry_snapshot", lambda: snapshot)
    monkeypatch.setattr(repo, "_removed_root_ids", lambda: set())
    monkeypatch.setattr(repo, "_removed_root_ids_for_search", lambda: set())
    monkeypatch.setattr(
        repo,
        "_snapshot_paths",
        lambda: (tmp_path / "asset_registry.json", tmp_path / "allowed_roots.json"),
    )
    monkeypatch.setattr(governance.storage, "data_root", lambda: tmp_path)
    monkeypatch.setattr(governance, "_load_index_snapshot", _empty_index_snapshot)


def test_qin675_five_thousand_snapshot_cold_ci_gate(monkeypatch, tmp_path):
    snapshot = _synthetic_snapshot(5000, 675501)
    _patch_snapshot_sources(monkeypatch, snapshot, tmp_path)

    _, median_ms = measure_median_ms(
        "snapshot cold 5K",
        lambda: governance.build_suggestions(visibility_key="qin675-benchmark-admin"),
        before_each_sample=clear_governance_cache,
    )
    assert_median_within_budget("5K snapshot cold", median_ms, COLD_CI_LIMIT_MS)


def test_qin675_five_thousand_snapshot_hot_ci_gate(monkeypatch, tmp_path):
    snapshot = _synthetic_snapshot(5000, 675501)
    _patch_snapshot_sources(monkeypatch, snapshot, tmp_path)
    clear_governance_cache()
    governance.build_suggestions(visibility_key="qin675-benchmark-admin")

    _, median_ms = measure_median_ms(
        "snapshot hot 5K",
        lambda: governance.build_suggestions(visibility_key="qin675-benchmark-admin"),
    )
    assert_median_within_budget("5K snapshot hot", median_ms, HOT_CI_LIMIT_MS)


@pytest.mark.parametrize("prefix", ["asset_", "some_long_common_prefix_asset_"])
def test_qin675_sequential_names_cold_ci_gate(monkeypatch, prefix):
    snapshot = _synthetic_snapshot(5000, 675504)
    for index, asset in enumerate(snapshot["assets"].values()):
        asset["name"] = f"{prefix}{index:04d}.png"
        asset["display_path"] = f"nas/root/{asset['name']}"
    monkeypatch.setattr(repo, "readonly_registry_snapshot", lambda: snapshot)
    monkeypatch.setattr(repo, "_removed_root_ids", lambda: set())
    monkeypatch.setattr(governance, "_load_index_snapshot", _empty_index_snapshot)

    _, median_ms = measure_median_ms(
        f"sequential names cold 5K prefix={prefix}",
        lambda: governance.build_suggestions(visibility_key="qin675-sequential"),
        before_each_sample=clear_governance_cache,
    )
    assert_median_within_budget(
        f"5K sequential names cold prefix={prefix}", median_ms, COLD_CI_LIMIT_MS
    )


def _prepare_http_registry() -> None:
    raw = repo._blank()
    raw["assets"] = _synthetic_snapshot(5000, 1)["assets"]
    for index, asset in enumerate(raw["assets"].values()):
        asset["name"] = f"asset_{index:04d}.png"
        asset["display_path"] = asset["name"]
    storage.save(repo.NS_REGISTRY, raw)
    repo.invalidate_removed_roots_cache()


def _request_suggestions(client: TestClient):
    response = client.get(
        "/api/asset-registry/governance/suggestions",
        headers={"Authorization": "Bearer cleanroom-admin", "X-User-Role": "admin"},
    )
    response.raise_for_status()


def test_qin675_http_five_thousand_cold_ci_gate():
    _prepare_http_registry()
    with TestClient(create_app()) as client:
        client.get(
            "/api/asset-registry/status",
            headers={"Authorization": "Bearer cleanroom-admin", "X-User-Role": "admin"},
        ).raise_for_status()
        _, cold_median_ms = measure_median_ms(
            "HTTP cold 5K",
            lambda: _request_suggestions(client),
            before_each_sample=lambda: clear_governance_cache(include_json=True),
        )
    assert_median_within_budget("5K HTTP cold", cold_median_ms, COLD_CI_LIMIT_MS)


def test_qin675_http_five_thousand_hot_ci_gate():
    _prepare_http_registry()
    with TestClient(create_app()) as client:
        client.get(
            "/api/asset-registry/status",
            headers={"Authorization": "Bearer cleanroom-admin", "X-User-Role": "admin"},
        ).raise_for_status()
        clear_governance_cache(include_json=True)
        _request_suggestions(client)
        _, hot_median_ms = measure_median_ms(
            "HTTP hot 5K",
            lambda: _request_suggestions(client),
        )
    assert_median_within_budget("5K HTTP hot", hot_median_ms, HOT_CI_LIMIT_MS)
