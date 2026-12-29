"""注释信噪比与反源码切片假测试门禁。

硬红线：
- 生产代码遵循“只留 Why 与契约”，禁止新增工单/阶段日记注释；存量文件只减不增；
- 非卫生测试目录禁止新增读取生产源码并按注释横幅或行号切片的脆性测试。
"""

from __future__ import annotations

import json
from pathlib import Path

from code_health_metrics import (
    collect_prod_ticket_comments,
    collect_source_slice_fake_tests,
    count_ticket_diary_comments_in_source,
    git_visible_paths,
    is_source_slice_fake_test_source,
)

_REPO_ROOT = Path(__file__).resolve().parents[2]
_BASELINE_PATH = (
    Path(__file__).resolve().parent / "fixtures" / "comment_debt_baseline.json"
)


def _load_baseline() -> dict:
    return json.loads(_BASELINE_PATH.read_text(encoding="utf-8"))


def _check_ticket_comment_ratchet(
    actual: dict[str, int], baseline_counts: dict[str, int]
) -> list[str]:
    violations: list[str] = []
    for rel, count in sorted(actual.items()):
        allowed = baseline_counts.get(rel, 0)
        if count > allowed:
            violations.append(
                f"{rel}: 工单/阶段日记注释 {count} 处 > 允许上限 {allowed} 处"
                "（请改为陈述当前不变量或原因，历史追踪留在 Git commit / Issue）"
            )
    return violations


def test_prod_code_ticket_diary_comment_ratchet() -> None:
    """新建生产文件工单日记注释必须为 0，存量文件计数只减不增。"""
    baseline = _load_baseline()
    paths = git_visible_paths(_REPO_ROOT)
    actual = collect_prod_ticket_comments(_REPO_ROOT, paths)
    violations = _check_ticket_comment_ratchet(
        actual, baseline["prod_ticket_comments"]
    )
    assert not violations, "注释信噪比门禁未通过：\n" + "\n".join(violations)


def test_no_new_source_slice_fake_tests() -> None:
    """禁止新增依赖注释横幅或行号切片的源码文本假行为测试。"""
    baseline = _load_baseline()
    frozen = set(baseline["legacy_source_slice_tests"])
    paths = git_visible_paths(_REPO_ROOT)
    actual = set(collect_source_slice_fake_tests(_REPO_ROOT, paths))
    additions = sorted(actual - frozen)
    assert not additions, (
        "禁止新增注释横幅/行号切片类脆性源码测试（请改测真实模块导出、HTTP 契约或真实 DOM 行为）：\n"
        + "\n".join(additions)
    )


def test_comment_and_fake_test_detectors_reject_synthetic_violations() -> None:
    """反假护栏自测：确认工单日记注释（含行尾与词法隔离）及假测试检测器有效拦截违规输入。"""
    py_bad = (
        "# QIN-999 返工项：修复排序\n"
        "def ok():\n"
        '    """Phase 12 接口。"""\n'
        "    val = 1  # AC1 临时补丁\n"
        '    text = """\n# QIN-888 普通多行字符串字面量不算注释\n"""\n'
        "    return val, text\n"
    )
    assert count_ticket_diary_comments_in_source(py_bad, ".py") == 3

    js_bad = (
        "const url = 'https://example.com/QIN-100';\n"
        "const a = 1; // QIN-999 行尾工单注释\n"
    )
    assert count_ticket_diary_comments_in_source(js_bad, ".js") == 1

    py_good = "# 必须在路由挂载前注册，防止通配路由抢占静态路径。\ndef ok():\n    return 1\n"
    assert count_ticket_diary_comments_in_source(py_good, ".py") == 0

    assert _check_ticket_comment_ratchet({"gw/new.py": 1}, {})
    assert not _check_ticket_comment_ratchet({"gw/old.py": 3}, {"gw/old.py": 4})

    fake_js_test = (
        "const css = readFileSync('web/css/base/hardware-design-system.css', 'utf8');\n"
        "const part = css.slice(css.indexOf('QIN-645 公共层'));\n"
    )
    assert is_source_slice_fake_test_source(fake_js_test)

    fake_py_test = (
        "src = Path('gw/api/routes_settings.py').read_text(encoding='utf-8')\n"
        "assert 'QIN-777' in src\n"
    )
    assert is_source_slice_fake_test_source(fake_py_test)

    real_test = "import { parseWorkflow } from '../../web/js/modules/workflow.js';\n"
    assert not is_source_slice_fake_test_source(real_test)
