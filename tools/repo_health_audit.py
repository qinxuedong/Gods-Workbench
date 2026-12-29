#!/usr/bin/env python3
"""仓库代码健康只读巡检工具。

用于每合入 20~30 张业务票或里程碑收口前的例行清债核查，复用
`tests/hygiene/code_health_metrics.py` 唯一真源输出结构健康指标。
"""

from __future__ import annotations

import argparse
import json
import re
import subprocess
import sys
from datetime import datetime, timezone
from pathlib import Path
from typing import Any

_REPO_ROOT = Path(__file__).resolve().parents[1]
_HYGIENE_DIR = _REPO_ROOT / "tests" / "hygiene"
if str(_HYGIENE_DIR) not in sys.path:
    sys.path.insert(0, str(_HYGIENE_DIR))

from code_health_metrics import (  # noqa: E402
    FILE_LINE_LIMITS,
    PY_FUNCTION_LINE_LIMIT,
    collect_cross_package_duplicate_models,
    collect_css_important_counts,
    collect_doc_dead_links,
    collect_file_line_counts,
    collect_noqa_count,
    collect_prod_ticket_comments,
    collect_py_function_lengths,
    collect_source_slice_fake_tests,
    git_visible_paths,
    read_text_utf8,
)


def _load_json_if_exists(path: Path) -> dict[str, Any]:
    if not path.is_file():
        return {}
    return json.loads(path.read_text(encoding="utf-8"))


def _last_commit_age_days(rel_path: str) -> tuple[str, int | None]:
    proc = subprocess.run(
        ["git", "log", "-n", "1", "--format=%cs", "--", rel_path],
        cwd=str(_REPO_ROOT),
        capture_output=True,
        text=True,
        encoding="utf-8",
        errors="replace",
        check=False,
    )
    date_str = proc.stdout.strip()
    if not date_str:
        return "", None
    try:
        dt = datetime.strptime(date_str, "%Y-%m-%d").replace(tzinfo=timezone.utc)
    except ValueError:
        return date_str, None
    return date_str, max(0, (datetime.now(timezone.utc) - dt).days)


def _find_unreferenced_gw_modules(paths: list[str]) -> list[dict[str, Any]]:
    """扫描在非测试生产代码中无引用记录的 `gw/` 模块及其最近活跃天数。"""
    non_test_texts: dict[str, str] = {}
    for rel in paths:
        if rel.startswith(("tests/", "docs/", "web/vendor/")):
            continue
        if Path(rel).suffix.lower() in {".py", ".js", ".html", ".json", ".yml", ".yaml", ".md"}:
            non_test_texts[rel] = read_text_utf8(_REPO_ROOT / rel)

    orphans: list[dict[str, Any]] = []
    for rel in paths:
        if not rel.startswith("gw/") or not rel.endswith(".py"):
            continue
        stem = Path(rel).stem
        if stem in {"__init__", "__main__", "app"}:
            continue
        pat = re.compile(rf"\b{re.escape(stem)}\b")
        if not any(pat.search(txt) for k, txt in non_test_texts.items() if k != rel):
            last_date, age_days = _last_commit_age_days(rel)
            orphans.append(
                {
                    "path": rel,
                    "last_commit": last_date,
                    "age_days": age_days,
                    "stale_over_30d": bool(age_days is not None and age_days >= 30),
                }
            )
    return orphans


def build_health_report() -> dict[str, Any]:
    """采集当前工作树全维度代码健康指标与可摘牌基线项。"""
    paths = git_visible_paths(_REPO_ROOT)
    file_lines = collect_file_line_counts(_REPO_ROOT, paths)
    fn_lines = collect_py_function_lengths(_REPO_ROOT, paths)
    css_imp = collect_css_important_counts(_REPO_ROOT, paths)
    dup_models = collect_cross_package_duplicate_models(_REPO_ROOT, paths)
    dead_links = collect_doc_dead_links(_REPO_ROOT, paths)
    ticket_cmts = collect_prod_ticket_comments(_REPO_ROOT, paths)
    fake_tests = collect_source_slice_fake_tests(_REPO_ROOT, paths)
    noqa_total = collect_noqa_count(_REPO_ROOT, paths)
    unwired_gw = _find_unreferenced_gw_modules(paths)

    total_prod_lines = sum(file_lines.values()) or 1
    ge_1000 = {k: v for k, v in file_lines.items() if v >= 1000}
    ge_2000 = {k: v for k, v in file_lines.items() if v >= 2000}

    health_base = _load_json_if_exists(_HYGIENE_DIR / "fixtures" / "code_health_baseline.json")
    comment_base = _load_json_if_exists(_HYGIENE_DIR / "fixtures" / "comment_debt_baseline.json")

    retirable_files = sorted(
        rel
        for rel in health_base.get("file_lines", {})
        if rel not in file_lines
        or file_lines[rel] <= FILE_LINE_LIMITS[Path(rel).suffix.lower()]
    )
    retirable_funcs = sorted(
        key
        for key in health_base.get("py_function_lines", {})
        if key not in fn_lines or fn_lines[key] <= PY_FUNCTION_LINE_LIMIT
    )
    retirable_comment_files = sorted(
        rel
        for rel in comment_base.get("prod_ticket_comments", {})
        if ticket_cmts.get(rel, 0) == 0
    )

    return {
        "summary": {
            "prod_files": len(file_lines),
            "prod_lines": total_prod_lines,
            "files_ge_1000": len(ge_1000),
            "files_ge_1000_pct": round(sum(ge_1000.values()) / total_prod_lines * 100, 1),
            "files_ge_2000": len(ge_2000),
            "py_functions_gt_80": sum(1 for v in fn_lines.values() if v > PY_FUNCTION_LINE_LIMIT),
            "css_important_total": sum(css_imp.values()),
            "duplicate_model_classes": len(dup_models),
            "doc_dead_links": len(dead_links),
            "ticket_diary_comments": sum(ticket_cmts.values()),
            "source_slice_fake_tests": len(fake_tests),
            "ruff_noqa_total": noqa_total,
            "unreferenced_gw_modules": len(unwired_gw),
        },
        "retirable_baselines": {
            "file_lines": retirable_files,
            "py_function_lines": retirable_funcs,
            "prod_ticket_comments": retirable_comment_files,
        },
        "top_giant_files": sorted(file_lines.items(), key=lambda kv: -kv[1])[:15],
        "duplicate_models": dup_models,
        "doc_dead_links": dead_links,
        "unreferenced_gw_modules": unwired_gw,
    }


def _print_text_report(report: dict[str, Any]) -> None:
    s = report["summary"]
    print("=== Gods-Workbench 代码健康巡检报告 ===")
    print(f"一等生产代码：{s['prod_files']} 文件 / {s['prod_lines']} 行")
    print(f"巨型文件 >=1000 行：{s['files_ge_1000']} 个（占 {s['files_ge_1000_pct']}%）| >=2000 行：{s['files_ge_2000']} 个")
    print(f"Python 超长函数 (>80 行)：{s['py_functions_gt_80']} 个 | Ruff # noqa 总数：{s['ruff_noqa_total']}")
    print(f"CSS !important 总数：{s['css_important_total']} | 跨包同名模型：{s['duplicate_model_classes']} 组")
    print(f"工单日记注释：{s['ticket_diary_comments']} 处 | 脆性源码切片测试：{s['source_slice_fake_tests']} 个")
    print(f"公开文档死链：{s['doc_dead_links']} 处 | 零生产引用 gw/ 模块：{s['unreferenced_gw_modules']} 个")

    ret = report["retirable_baselines"]
    if any(ret.values()):
        print("\n--- 可摘牌已达标基线项 ---")
        for k, items in ret.items():
            if items:
                print(f"  {k}: {len(items)} 项 -> {items[:5]}")

    stale = [m for m in report["unreferenced_gw_modules"] if m["stale_over_30d"]]
    if stale:
        print("\n--- 超过 30 天零生产引用的 gw/ 孤岛模块 ---")
        for m in stale:
            print(f"  {m['path']} (last={m['last_commit']}, {m['age_days']}d)")


def main() -> int:
    parser = argparse.ArgumentParser(description="Gods-Workbench 代码健康只读巡检工具")
    parser.add_argument("--json", action="store_true", help="输出结构化 JSON 报告")
    args = parser.parse_args()
    report = build_health_report()
    if args.json:
        print(json.dumps(report, ensure_ascii=False, indent=2))
    else:
        _print_text_report(report)
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
