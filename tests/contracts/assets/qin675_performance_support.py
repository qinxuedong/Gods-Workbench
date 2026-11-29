"""QIN-675 性能门禁共用辅助函数。"""

from __future__ import annotations

from collections.abc import Callable
import gc
import hashlib
import statistics
import time

from gw.asset_registry import governance

SAMPLE_COUNT = 5
# 产品目标仍为冷算 300ms、热缓存 20ms；本票 CI 门限按 1.25 倍留出宿主余量。
COLD_CI_LIMIT_MS = 375.0
HOT_CI_LIMIT_MS = 25.0


def _synthetic_snapshot(count: int, revision: int) -> dict:
    assets = {}
    for index in range(count):
        token = hashlib.sha256(index.to_bytes(4, "little")).hexdigest()[:24]
        name = f"asset_{token}.mp4"
        asset_id = f"ast_qin675_{index:05d}"
        assets[asset_id] = {
            "asset_id": asset_id,
            "name": name,
            "display_path": f"nas/root/{name}",
            "size_bytes": index + 1,
            "archived": False,
            "metadata": {},
        }
    return {"revision": revision, "assets": assets, "relations": [], "tags": {}}


def _empty_index_snapshot() -> dict:
    return {
        "shot_duplicate_groups": [],
        "vector_duplicate_pairs": [],
        "index_available": False,
        "vector_available": False,
    }


def clear_governance_cache(*, include_json: bool = False) -> None:
    with governance._GOVERNANCE_CACHE_LOCK:
        governance._GOVERNANCE_CACHE.clear()
        if include_json:
            governance._GOVERNANCE_JSON_CACHE.clear()


def measure_median_ms(
    label: str,
    operation: Callable[[], object],
    *,
    before_each_sample: Callable[[], None] | None = None,
) -> tuple[list[float], float]:
    samples = []
    for index in range(1, SAMPLE_COUNT + 1):
        if before_each_sample is not None:
            before_each_sample()
        gc.collect()
        started = time.perf_counter()
        operation()
        elapsed_ms = (time.perf_counter() - started) * 1000
        samples.append(elapsed_ms)
        print(f"[QIN-675 perf] {label} sample {index}/{SAMPLE_COUNT}: {elapsed_ms:.1f}ms")

    median_ms = statistics.median(samples)
    readings = ", ".join(f"{value:.1f}" for value in samples)
    print(f"[QIN-675 perf] {label} samples_ms=[{readings}] median={median_ms:.1f}ms")
    return samples, median_ms


def assert_median_within_budget(label: str, median_ms: float, limit_ms: float) -> None:
    assert median_ms <= limit_ms, (
        f"{label} 5 次中位数超限：{median_ms:.1f}ms > {limit_ms:.1f}ms"
    )
