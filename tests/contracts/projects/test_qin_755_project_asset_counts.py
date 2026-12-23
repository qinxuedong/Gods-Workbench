"""QIN-755 项目中心卡片「资产规模」按单项目真实聚合计数契约测试。

覆盖 AC1：
1. 新建空项目真实返回 asset_count == 0，不受全库未关联资产影响；
2. 仅绑定项目 A 的资产只计入项目 A，不计入项目 B；
3. 同时绑定项目 A 与 B 的资产分别计入 A 和 B；
4. 不可见/已归档/软删除资产不计入；
5. GET /api/asset-registry/projects 与 GET /api/projects 均单次批量聚合（避免 N+1）。
"""

from fastapi.testclient import TestClient

from gw.asset_registry import repository as asset_repo

AUTH_HEADERS = {
    "Authorization": "Bearer local-dev-token",
    "X-User-Role": "admin",
}


def _create_project(client: TestClient, name: str) -> str:
    resp = client.post(
        "/api/asset-registry/projects",
        headers=AUTH_HEADERS,
        json={"name": name, "project_type": "series", "description": "QIN-755 测试项目"},
    )
    assert resp.status_code == 201, resp.text
    return resp.json()["project"]["project_id"]


def _seed_assets(assets: dict[str, dict]) -> None:
    def mutate(raw: dict) -> None:
        raw["assets"].update(assets)

    asset_repo.state().mutate(mutate)


def test_project_list_returns_exact_per_project_asset_counts(client: TestClient):
    """AC1：空项目返回 0、单项目隔离、多项目绑定分别计入，且两套项目列表接口口径一致。"""
    proj_a = _create_project(client, "项目甲")
    proj_b = _create_project(client, "项目乙")
    proj_empty = _create_project(client, "玄胤测试空项目")

    _seed_assets(
        {
            "ast-qin755-a1": {
                "asset_id": "ast-qin755-a1",
                "name": "甲专属资产1.png",
                "kind": "image",
                "project_ids": [proj_a],
                "archived": False,
            },
            "ast-qin755-a2": {
                "asset_id": "ast-qin755-a2",
                "name": "甲专属资产2.png",
                "kind": "image",
                "project_id": proj_a,
                "project_ids": [proj_a],
                "archived": False,
            },
            "ast-qin755-b1": {
                "asset_id": "ast-qin755-b1",
                "name": "乙专属资产1.mp4",
                "kind": "video",
                "project_id": proj_b,
                "archived": False,
            },
            "ast-qin755-ab": {
                "asset_id": "ast-qin755-ab",
                "name": "甲乙共享资产.png",
                "kind": "image",
                "project_ids": [proj_a, proj_b],
                "archived": False,
            },
            "ast-qin755-global": {
                "asset_id": "ast-qin755-global",
                "name": "全库未绑定资产.png",
                "kind": "image",
                "archived": False,
            },
            "ast-qin755-a-archived": {
                "asset_id": "ast-qin755-a-archived",
                "name": "甲已归档资产.png",
                "kind": "image",
                "project_ids": [proj_a],
                "archived": True,
            },
            "ast-qin755-a-deleted": {
                "asset_id": "ast-qin755-a-deleted",
                "name": "甲已软删资产.png",
                "kind": "image",
                "project_ids": [proj_a],
                "archived": False,
                "deleted_at": "2026-12-23T00:00:00Z",
            },
        }
    )

    for endpoint in ("/api/asset-registry/projects", "/api/projects"):
        resp = client.get(endpoint, headers=AUTH_HEADERS)
        assert resp.status_code == 200, f"{endpoint} 返回异常: {resp.text}"
        by_id = {item["project_id"]: item["asset_count"] for item in resp.json()["projects"]}
        assert by_id[proj_empty] == 0, f"{endpoint}: 空项目应为 0，实得 {by_id[proj_empty]}"
        assert by_id[proj_a] == 3, f"{endpoint}: 项目甲应为 3，实得 {by_id[proj_a]}"
        assert by_id[proj_b] == 2, f"{endpoint}: 项目乙应为 2，实得 {by_id[proj_b]}"


def test_project_list_aggregates_in_single_batch_no_n_plus_one(
    client: TestClient, monkeypatch
):
    """AC1：多项目列表（20 个项目）仅调用 1 次批量计数，不产生 N+1 查询风暴。"""
    for idx in range(20):
        _create_project(client, f"批量项目-{idx:02d}")

    call_count = 0
    original = asset_repo.project_asset_counts

    def tracked_counts():
        nonlocal call_count
        call_count += 1
        return original()

    monkeypatch.setattr(asset_repo, "project_asset_counts", tracked_counts)

    resp = client.get("/api/asset-registry/projects", headers=AUTH_HEADERS)
    assert resp.status_code == 200
    assert len(resp.json()["projects"]) >= 20
    assert call_count == 1, f"期望单次批量统计，实际调用 {call_count} 次"

    call_count = 0
    resp_compat = client.get("/api/projects", headers=AUTH_HEADERS)
    assert resp_compat.status_code == 200
    assert len(resp_compat.json()["projects"]) >= 20
    assert call_count == 1, f"/api/projects 期望单次批量统计，实际调用 {call_count} 次"


def test_project_list_degrades_honestly_when_asset_counts_fail(
    client: TestClient, monkeypatch
):
    """B2 / 异步失败：资产注册表聚合异常时如实降级（asset_count=None + service_unavailable），绝不伪造 0。"""
    pid = _create_project(client, "统计故障验证项目")

    def boom():
        raise RuntimeError("sqlite registry unavailable")

    monkeypatch.setattr(asset_repo, "project_asset_counts", boom)

    for endpoint in ("/api/asset-registry/projects", "/api/projects"):
        resp = client.get(endpoint, headers=AUTH_HEADERS)
        assert resp.status_code == 200, f"{endpoint} 列表不应因计数异常 500: {resp.text}"
        matched = [p for p in resp.json()["projects"] if p["project_id"] == pid]
        assert len(matched) == 1
        assert matched[0]["asset_count"] is None, f"{endpoint}: 聚合异常不得伪造 0: {matched[0]}"
        assert matched[0]["asset_count_degradation"] == "service_unavailable", matched[0]

    detail_resp = client.get(f"/api/projects/{pid}", headers=AUTH_HEADERS)
    assert detail_resp.status_code == 200
    detail_proj = detail_resp.json()["project"]
    assert detail_proj["asset_count"] is None, detail_proj
    assert detail_proj["asset_count_degradation"] == "service_unavailable", detail_proj
