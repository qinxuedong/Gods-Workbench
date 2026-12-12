"""QIN-616d：资产注册表镜头登记覆盖率统计（只读）.

从资产注册表状态聚合全库视频资产的镜头登记覆盖情况：
scene_detection_status 分布、失败 reason_code 分布、镜头数分布，以及
检测失败/未探测资产的可重跑候选清单，供修复后重跑与覆盖率回归对照。
只读取注册表内容；除用户显式指定的 --output 报告文件外不写任何数据，
不触源目录、不发网络请求。
"""

from __future__ import annotations

import argparse
import json
import sys
from pathlib import Path
from typing import Any

from gw.asset_registry.media_probe import VIDEO_SUFFIXES

SHOT_HISTOGRAM_BUCKETS = ("0", "1-5", "6-20", "21+")


def _bucket(shots: int) -> str:
    if shots <= 0:
        return "0"
    if shots <= 5:
        return "1-5"
    if shots <= 20:
        return "6-20"
    return "21+"


def _is_video_asset(asset: dict[str, Any]) -> bool:
    """已探测出 video_metadata 的条目按视频计；其余按扩展名兜底。"""
    raw_metadata = asset.get("metadata")
    if isinstance(raw_metadata, dict) and isinstance(
        raw_metadata.get("video_metadata"), dict
    ):
        return True
    location = str(asset.get("canonical_relpath") or asset.get("name") or "")
    return Path(location).suffix.lower() in VIDEO_SUFFIXES


def collect_coverage(assets: dict[str, Any]) -> dict[str, Any]:
    """聚合视频资产镜头登记覆盖情况；输入为注册表 assets 字典。"""
    totals = {
        "assets": 0,
        "video_assets": 0,
        "assets_with_shots": 0,
        "total_shots": 0,
        "max_shots_per_asset": 0,
    }
    status_counts: dict[str, int] = {}
    reason_counts: dict[str, int] = {}
    histogram = {bucket: 0 for bucket in SHOT_HISTOGRAM_BUCKETS}
    rerun_candidates: list[dict[str, Any]] = []

    for asset_id in sorted(assets):
        asset = assets[asset_id]
        if not isinstance(asset, dict):
            continue
        totals["assets"] += 1
        if not _is_video_asset(asset):
            continue
        totals["video_assets"] += 1

        raw_metadata = asset.get("metadata")
        metadata = raw_metadata if isinstance(raw_metadata, dict) else {}
        segments = metadata.get("video_segments")
        shots = len(segments) if isinstance(segments, list) else 0
        histogram[_bucket(shots)] += 1
        if shots:
            totals["assets_with_shots"] += 1
            totals["total_shots"] += shots
            totals["max_shots_per_asset"] = max(
                totals["max_shots_per_asset"], shots
            )

        video_meta = metadata.get("video_metadata")
        if isinstance(video_meta, dict):
            status = str(video_meta.get("scene_detection_status") or "missing")
            reason = video_meta.get("reason_code")
        else:
            status = "missing"
            reason = None
        status_counts[status] = status_counts.get(status, 0) + 1

        if status not in ("unavailable", "missing"):
            continue
        if status == "unavailable":
            key = str(reason or "UNKNOWN_REASON")
            reason_counts[key] = reason_counts.get(key, 0) + 1
        rerun_candidates.append(
            {
                "asset_id": str(asset_id),
                "name": str(asset.get("name") or ""),
                "canonical_relpath": str(asset.get("canonical_relpath") or ""),
                "scene_detection_status": status,
                "reason_code": str(reason) if status == "unavailable" else None,
                "modified_at": asset.get("modified_at"),
            }
        )

    return {
        "totals": totals,
        "scene_detection_status_counts": dict(sorted(status_counts.items())),
        "failure_reason_counts": dict(sorted(reason_counts.items())),
        "shot_count_histogram": histogram,
        "rerun_candidates": rerun_candidates,
    }


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(
        description="统计资产注册表镜头登记覆盖率（只读）",
    )
    parser.add_argument(
        "--output",
        help="报告 JSON 输出路径；省略时写 stdout",
    )
    args = parser.parse_args(argv)

    from gw.asset_registry import repository as repo

    snapshot = repo.state().read()
    report = collect_coverage(snapshot.get("assets") or {})
    text = json.dumps(report, ensure_ascii=False, indent=2) + "\n"
    if args.output:
        Path(args.output).write_text(text, encoding="utf-8")
    else:
        sys.stdout.write(text)
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
