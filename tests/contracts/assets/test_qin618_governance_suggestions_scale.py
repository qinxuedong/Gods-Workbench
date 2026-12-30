"""QIN-618：治理建议端点 5,000 / 10,000 资产规模的语义等价与延迟回归。

背景（#746）：相似名称分组的精确比对原先按注册表顺序逐对进行，同名或
相近名不总是相邻，跨组比对无法被连通分量快速吸收，冷算随资产数放大。
本票把候选按归一化名预排序，使相近名相邻命中邻接快速路径；分组结果
（连通分量）与顺序无关，因此语义必须逐字段不变。

AC 映射：
- AC3 语义不变 → 与 ``governance_rules.group_similar_names``（规范实现）
  逐字段比对，覆盖重名 display_path、缺 display_path 回退 name、空资产、
  已确认建议与重名路径取第一个匹配的 asset_id；
- AC2 达标 → 同一份 5,000 资产经由真实路由冷算，CPU 中位数按 AC2 阈值
  （1s）的 1.25 倍宿主容差判定（沿用 QIN-675 门禁口径）；wall 原始样本
  打印在用例输出里供 PR 取证，不做硬断言以免共享宿主争用造成抖动；
- 风险项「异步-慢」10,000 档 → 10,000 与 5,000 的冷算中位数之比须远低于
  平方级放大（4x）。
"""

from __future__ import annotations

import gc
import statistics
import time
from collections.abc import Callable

import pytest
from fastapi.testclient import TestClient

from gw.api.app import create_app
from gw.asset_registry import governance
from gw.asset_registry import repository as repo
from gw.asset_registry.governance_rules import group_similar_names
from gw.core import storage

HEADERS = {"Authorization": "Bearer cleanroom-admin", "X-User-Role": "admin"}
SUGGESTIONS_URL = "/api/asset-registry/governance/suggestions"

SCALE_5000 = 5000
SCALE_10000 = 10000
SAMPLE_ROUNDS = 5
# AC2 产品阈值 1s；CI 门禁沿用 QIN-675 的 1.25 倍宿主容差。
CPU_CI_LIMIT_MS = 1250.0
# QIN-616e（#932）：共享 CI 宿主噪声地板实测达 3.01x–3.24x（见 #932 归因与
# run 49003361733 / 49115664174）；上调至 3.5x 并配合单次重试（吸收单轮毛刺），
# 仍严格低于平方级放大（4.0x），确保真性能退化必判红。
NEAR_LINEAR_MAX_RATIO = 3.5
MAX_SCALE_GATE_ATTEMPTS = 2


def _p95(samples: list[float]) -> float:
    ordered = sorted(samples)
    if len(ordered) == 1:
        return ordered[0]
    rank = 0.95 * (len(ordered) - 1)
    low = int(rank)
    high = min(low + 1, len(ordered) - 1)
    return ordered[low] + (ordered[high] - ordered[low]) * (rank - low)


def _clear_suggestion_cache() -> None:
    with governance._GOVERNANCE_CACHE_LOCK:
        governance._GOVERNANCE_CACHE.clear()
        governance._GOVERNANCE_JSON_CACHE.clear()
        governance._GOVERNANCE_INFLIGHT.clear()
    repo._REGISTRY_SNAPSHOT_CACHE = None
    repo.invalidate_removed_roots_cache()


def _tricky_names() -> list[str]:
    return [
        # 重名：同名进入同一组，保留重复成员
        "nas/root/clip_a.mp4",
        "nas/root/clip_a.mp4",
        # 相似名：仅差编号
        "nas/root/clip_b_v001.mp4",
        "nas/root/clip_b_v002.mp4",
        "nas/root/clip_b_v003.mp4",
        # 长公共前缀的顺序编号
        "some_long_common_prefix_asset_0001.png",
        "some_long_common_prefix_asset_0002.png",
        "some_long_common_prefix_asset_0003.png",
        # 互不相似的干扰项与不同长度
        "unrelated_poster.jpg",
        "another/place/unrelated_poster.jpg",
        "x.png",
        "y.png",
        # 归一化后等价（大小写 / NFKC）
        "NAS/Root/CLIP_A.MP4",
    ]


def _tricky_registry() -> dict:
    """覆盖 AC3 的四类边界：重名路径、缺 display_path、空资产、已确认建议。"""
    raw = repo._blank()
    assets = {
        # 重名 display_path：两条资产共用同一路径，建议取第一个匹配的 asset_id
        "ast_qin618_a01": {
            "asset_id": "ast_qin618_a01",
            "name": "shared_take_001.png",
            "display_path": "nas/root/shared_take.png",
            "size_bytes": 2048,
            "metadata": {},
            "tags": [],
        },
        "ast_qin618_a02": {
            "asset_id": "ast_qin618_a02",
            "name": "shared_take_001.png",
            "display_path": "nas/root/shared_take.png",
            "size_bytes": 2048,
            "metadata": {},
            "tags": [],
        },
        # 缺 display_path：回退 name 参与相似名与查重
        "ast_qin618_a03": {
            "asset_id": "ast_qin618_a03",
            "name": "fallback name.png",
            "display_path": "",
            "size_bytes": 4096,
            "metadata": {},
            "tags": [],
        },
        "ast_qin618_a04": {
            "asset_id": "ast_qin618_a04",
            "name": "fallback name.png",
            "size_bytes": 4096,
            "metadata": {},
            "tags": [],
        },
        # 已确认建议：逻辑名已合规，不再重复提出命名建议
        "ast_qin618_a05": {
            "asset_id": "ast_qin618_a05",
            "name": "shot_v001",
            "display_path": "nas/root/Bad Name 05.png",
            "size_bytes": 8192,
            "metadata": {},
            "tags": [],
        },
        # 空资产：无字段与空名
        "ast_qin618_empty": {},
        "ast_qin618_empty_name": {"name": "", "display_path": ""},
        # 跨长度干扰项
        "ast_qin618_z01": {
            "asset_id": "ast_qin618_z01",
            "name": "x.png",
            "display_path": "other/x.png",
            "size_bytes": 1,
            "metadata": {},
            "tags": [],
        },
        "ast_qin618_z02": {
            "asset_id": "ast_qin618_z02",
            "name": "y.png",
            "display_path": "other/y.png",
            "size_bytes": 2,
            "metadata": {},
            "tags": [],
        },
    }
    raw["revision"] = 618
    raw["assets"] = assets
    # 已确认的重复关系：不应再作为查重建议出现
    raw["relations"] = [
        {
            "kind": "duplicate",
            "from_asset_id": "ast_qin618_z01",
            "to_asset_id": "ast_qin618_z02",
        }
    ]
    return raw


def _scale_registry(count: int, revision: int) -> dict:
    """5,000+ 资产合成注册表：含重名路径、缺 display_path 与顺序编号相近名。"""
    raw = repo._blank()
    assets = {}
    for index in range(count):
        asset_id = f"ast_qin618_{index:06d}"
        if index % 4 in (0, 1):
            display_path = f"nas/root/dup_clip_{index // 4:05d}.png"
        elif index % 40 == 7:
            display_path = ""
        elif index % 3:
            display_path = f"nas/root/asset_{index:05d}.png"
        else:
            display_path = f"nas/root/shot_take_{index // 2:04d}.png"
        name = display_path.rsplit("/", 1)[-1] or f"placeholder_{index:05d}.png"
        assets[asset_id] = {
            "asset_id": asset_id,
            "name": name,
            "display_path": display_path,
            "size_bytes": 1024 + index,
            "metadata": {},
            "tags": [],
        }
    raw["revision"] = revision
    raw["assets"] = assets
    return raw


def _cold_route_samples(count: int, revision: int) -> tuple[list[float], list[float], dict]:
    storage.save(repo.NS_REGISTRY, _scale_registry(count, revision))
    _clear_suggestion_cache()
    wall_samples: list[float] = []
    cpu_samples: list[float] = []
    body: dict = {}
    with TestClient(create_app()) as client:
        client.get("/api/asset-registry/status", headers=HEADERS).raise_for_status()
        # QIN-616e：先跑一次不计时的热身请求并做垃圾回收，避免首轮懒加载或上一规模
        # 遗留对象在后一规模计时窗内触发 Gen2 GC，放大 10,000/5,000 比值。
        client.get(SUGGESTIONS_URL, headers=HEADERS).raise_for_status()
        for round_index in range(SAMPLE_ROUNDS):
            _clear_suggestion_cache()
            gc.collect()
            cpu_started = time.process_time()
            wall_started = time.perf_counter()
            response = client.get(SUGGESTIONS_URL, headers=HEADERS)
            wall_samples.append((time.perf_counter() - wall_started) * 1000)
            cpu_samples.append((time.process_time() - cpu_started) * 1000)
            response.raise_for_status()
            body = response.json()
            print(
                f"[QIN-618] n={count} cold round {round_index + 1}/{SAMPLE_ROUNDS}: "
                f"wall={wall_samples[-1]:.1f}ms cpu={cpu_samples[-1]:.1f}ms"
            )
    print(
        f"[QIN-618] n={count} wall_ms={[round(v, 1) for v in wall_samples]} "
        f"p50={statistics.median(wall_samples):.1f} p95={_p95(wall_samples):.1f} "
        f"max={max(wall_samples):.1f}"
    )
    print(
        f"[QIN-618] n={count} cpu_ms={[round(v, 1) for v in cpu_samples]} "
        f"p50={statistics.median(cpu_samples):.1f} p95={_p95(cpu_samples):.1f} "
        f"max={max(cpu_samples):.1f}"
    )
    return wall_samples, cpu_samples, body


@pytest.mark.parametrize("similarity_threshold", [0.9, 0.85])
def test_qin618_similar_grouping_matches_reference_rule(similarity_threshold: float) -> None:
    """预排序后的分组结果与规范实现（逐对精确比对）逐字段一致。"""
    names = _tricky_names()
    expected = group_similar_names(names, similarity_threshold=similarity_threshold)
    actual = governance._group_similar_display_paths(
        names, similarity_threshold=similarity_threshold
    )
    assert actual == expected


def test_qin618_registry_suggestions_fieldwise_equal_to_reference(monkeypatch) -> None:
    """同一份注册表：建议清单与规范分组实现逐字段差异为 0（AC3）。"""
    raw = _tricky_registry()
    storage.save(repo.NS_REGISTRY, raw)
    storage.save(governance.NS_GOVERNANCE, {"revision": 1, "confirmations": []})
    _clear_suggestion_cache()
    registry_path, _ = repo._snapshot_paths()
    registry_bytes = registry_path.read_bytes()
    optimized = governance.build_suggestions(visibility_key="qin618-optimized")

    reference = lambda names, similarity_threshold=0.9: group_similar_names(  # noqa: E731
        names, similarity_threshold=similarity_threshold
    )
    with monkeypatch.context() as patch:
        patch.setattr(governance, "_group_similar_display_paths", reference)
        _clear_suggestion_cache()
        canonical = governance.build_suggestions(visibility_key="qin618-reference")

    assert optimized == canonical
    # 重名路径返回的 asset_id 与旧实现一致：每个成员都取第一个命中的资产
    same_path = [
        entry
        for entry in optimized["suggestions"]["similar_names"]
        if "nas/root/shared_take.png" in entry["members"]
    ]
    assert same_path, optimized["suggestions"]["similar_names"]
    assert set(same_path[0]["asset_ids"]) == {"ast_qin618_a01"}
    # 缺 display_path 的资产按 name 回退，同样取第一个命中
    fallback = [
        entry
        for entry in optimized["suggestions"]["similar_names"]
        if "fallback name.png" in entry["members"]
    ]
    assert fallback, optimized["suggestions"]["similar_names"]
    assert set(fallback[0]["asset_ids"]) == {"ast_qin618_a03"}
    # 端点保持只读：注册表文件字节不变（AC4）
    assert registry_path.read_bytes() == registry_bytes
    # 已确认建议不再重复提出，已确认查重关系不再出现在建议里
    assert "shared_take" not in {
        entry.get("suggested_name") for entry in optimized["suggestions"]["naming"]
    }
    assert not optimized["suggestions"]["duplicate_files"]


def _evaluate_qin618_scale_gate(
    cpu_5000: list[float],
    cpu_10000: list[float],
) -> tuple[float, float, float]:
    """校验 5,000 冷算绝对阈值与 10,000/5,000 线性增长比。"""
    median_5000 = statistics.median(cpu_5000)
    assert median_5000 <= CPU_CI_LIMIT_MS, (
        f"5,000 资产冷算 CPU 中位数 {median_5000:.1f}ms 超过门限 {CPU_CI_LIMIT_MS:.0f}ms"
    )
    median_10000 = statistics.median(cpu_10000)
    ratio = median_10000 / median_5000
    print(f"[QIN-618] growth 10000/5000 = {ratio:.2f}x (median cpu)")
    assert ratio <= NEAR_LINEAR_MAX_RATIO, (
        f"10,000 / 5,000 冷算中位数比 {ratio:.2f}x，接近平方级放大"
    )
    return median_5000, median_10000, ratio


def _run_qin618_scale_with_retry(
    sampler: Callable[[int], tuple[list[float], list[float], dict]],
    *,
    max_attempts: int = MAX_SCALE_GATE_ATTEMPTS,
) -> tuple[float, float, float]:
    """执行规模门禁采样；仅在首轮命中瞬时毛刺时自动重试一次，连续超限仍判红。"""
    last_error: AssertionError | None = None
    for attempt in range(1, max_attempts + 1):
        cpu_5000, cpu_10000, body_5000 = sampler(attempt)
        assert set(body_5000["suggestions"]) == {
            "naming",
            "similar_names",
            "duplicate_files",
            "duplicate_shots",
            "vector_duplicates",
            "tagging",
        }
        assert body_5000["data_gaps"] == ["search_index_unavailable"]
        try:
            return _evaluate_qin618_scale_gate(cpu_5000, cpu_10000)
        except AssertionError as exc:
            last_error = exc
            print(f"[QIN-618] attempt {attempt}/{max_attempts} failed: {exc}")
    assert last_error is not None
    raise last_error


def test_qin618_five_thousand_latency_and_ten_thousand_growth() -> None:
    """AC2 / 风险项「异步-慢」：5,000 冷算达标，10,000 档不呈平方级放大。"""

    def _sample(attempt: int) -> tuple[list[float], list[float], dict]:
        _, cpu_5000, body_5000 = _cold_route_samples(
            SCALE_5000, revision=618500 + attempt
        )
        _, cpu_10000, _ = _cold_route_samples(
            SCALE_10000, revision=6181000 + attempt
        )
        return cpu_5000, cpu_10000, body_5000

    _run_qin618_scale_with_retry(_sample)


def test_qin618_scale_gate_still_rejects_true_regression() -> None:
    """QIN-616e AC2：单轮抖动重试可吸收，但真实延迟/平方级退化仍必判红。"""
    valid_body = {
        "suggestions": {
            "naming": [],
            "similar_names": [],
            "duplicate_files": [],
            "duplicate_shots": [],
            "vector_duplicates": [],
            "tagging": [],
        },
        "data_gaps": ["search_index_unavailable"],
    }

    # 1. 首轮毛刺、次轮正常 -> 重试吸收假红
    calls = 0

    def _transient_spike(_attempt: int) -> tuple[list[float], list[float], dict]:
        nonlocal calls
        calls += 1
        if calls == 1:
            return [300.0] * 5, [1100.0] * 5, valid_body  # 3.67x > 3.5x
        return [300.0] * 5, [680.0] * 5, valid_body  # 2.27x <= 3.5x

    _run_qin618_scale_with_retry(_transient_spike)
    assert calls == 2

    # 2. 持续平方级退化 (4.0x) -> 两次均判红
    def _quadratic_regression(_attempt: int) -> tuple[list[float], list[float], dict]:
        return [400.0] * 5, [1600.0] * 5, valid_body

    with pytest.raises(AssertionError, match="接近平方级放大"):
        _run_qin618_scale_with_retry(_quadratic_regression)

    # 3. 持续 5,000 冷算超限 (1400ms > 1250ms) -> 两次均判红
    def _latency_regression(_attempt: int) -> tuple[list[float], list[float], dict]:
        return [1400.0] * 5, [2800.0] * 5, valid_body

    with pytest.raises(AssertionError, match="超过门限"):
        _run_qin618_scale_with_retry(_latency_regression)
