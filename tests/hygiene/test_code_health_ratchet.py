"""代码健康规模棘轮、跨包同名模型与文档防死链门禁。

硬红线：
- 新建一等生产代码文件上限：.py/.js/.mjs <= 600 行，.css <= 800 行；
- 新建 Python 生产函数/方法上限：<= 80 行；
- 存量超标项登记在 `fixtures/code_health_baseline.json`，实行只减不增棘轮；
- 禁止 `gw/` 新增跨领域包同名 Pydantic/Enum 模型，或向已冻结类名追加新包副本；
- 禁止公开文档出现失效的仓内路径引用。
"""

from __future__ import annotations

import json
from pathlib import Path

from code_health_metrics import (
    FILE_LINE_LIMITS,
    PY_FUNCTION_LINE_LIMIT,
    collect_cross_package_duplicate_models,
    collect_css_important_counts,
    collect_doc_dead_links,
    collect_file_line_counts,
    collect_py_function_lengths,
    collect_py_function_lengths_in_source,
    count_css_important_in_source,
    git_visible_paths,
)

_REPO_ROOT = Path(__file__).resolve().parents[2]
_BASELINE_PATH = (
    Path(__file__).resolve().parent / "fixtures" / "code_health_baseline.json"
)


def _load_baseline() -> dict:
    return json.loads(_BASELINE_PATH.read_text(encoding="utf-8"))


def _check_file_line_ratchet(
    actual: dict[str, int], baseline_files: dict[str, int]
) -> list[str]:
    violations: list[str] = []
    for rel, lines in sorted(actual.items()):
        limit = FILE_LINE_LIMITS[Path(rel).suffix.lower()]
        allowed = baseline_files.get(rel, limit)
        if lines > allowed:
            kind = "存量超标文件禁止继续膨胀" if rel in baseline_files else "新建/达标文件超出规模红线"
            violations.append(
                f"{rel}: 当前 {lines} 行 > 允许上限 {allowed} 行（{kind}；请将新逻辑拆出至同域独立深模块）"
            )
    return violations


def _check_function_line_ratchet(
    actual: dict[str, int], baseline_funcs: dict[str, int]
) -> list[str]:
    violations: list[str] = []
    for key, lines in sorted(actual.items()):
        allowed = baseline_funcs.get(key, PY_FUNCTION_LINE_LIMIT)
        if lines > allowed:
            kind = "存量超长函数禁止继续膨胀" if key in baseline_funcs else "函数超出 80 行红线"
            violations.append(
                f"{key}: 当前 {lines} 行 > 允许上限 {allowed} 行（{kind}；请拆分为高内聚子函数或协作类）"
            )
    return violations


def _check_css_important_ratchet(
    actual: dict[str, int], baseline_css: dict[str, int], total_cap: int
) -> list[str]:
    violations: list[str] = []
    total = sum(actual.values())
    if total > total_cap:
        violations.append(
            f"web/css/ 总 !important 数量 {total} > 基线上限 {total_cap}（请通过语义选择器或 @layer 解决优先级）"
        )
    for rel, count in sorted(actual.items()):
        allowed = baseline_css.get(rel, 0)
        if count > allowed:
            violations.append(
                f"{rel}: !important 数量 {count} > 允许上限 {allowed}"
            )
    return violations


def _check_duplicate_models_ratchet(
    actual: dict[str, list[str]], baseline_dups: dict[str, list[str]]
) -> list[str]:
    violations: list[str] = []
    for cls_name, files in sorted(actual.items()):
        if cls_name not in baseline_dups:
            violations.append(f"{cls_name}: 新增跨包同名模型副本 {files}")
            continue
        extra = sorted(set(files) - set(baseline_dups[cls_name]))
        if extra:
            violations.append(
                f"{cls_name}: 禁止向已冻结同名模型追加新文件副本 {extra}"
            )
    return violations


def test_prod_file_line_limits_and_ratchet() -> None:
    """一等生产代码文件不得突破规模红线，存量超标文件行数只减不增。"""
    baseline = _load_baseline()
    paths = git_visible_paths(_REPO_ROOT)
    actual = collect_file_line_counts(_REPO_ROOT, paths)
    violations = _check_file_line_ratchet(actual, baseline["file_lines"])
    assert not violations, "代码文件规模门禁未通过：\n" + "\n".join(violations)


def test_prod_python_function_line_limits_and_ratchet() -> None:
    """一等生产 Python 函数/方法不得突破 80 行红线，存量超长函数只减不增。"""
    baseline = _load_baseline()
    paths = git_visible_paths(_REPO_ROOT)
    actual = collect_py_function_lengths(_REPO_ROOT, paths)
    violations = _check_function_line_ratchet(actual, baseline["py_function_lines"])
    assert not violations, "Python 函数规模门禁未通过：\n" + "\n".join(violations)


def test_css_important_ratchet() -> None:
    """新建 CSS 文件禁止使用 `!important`，存量文件与总量只减不增。"""
    baseline = _load_baseline()
    paths = git_visible_paths(_REPO_ROOT)
    actual = collect_css_important_counts(_REPO_ROOT, paths)
    violations = _check_css_important_ratchet(
        actual,
        baseline["css_important_files"],
        int(baseline["css_important_total"]),
    )
    assert not violations, "CSS !important 棘轮门禁未通过：\n" + "\n".join(violations)


def test_no_new_cross_package_duplicate_models() -> None:
    """禁止在 `gw/` 跨领域包新增同名 Pydantic / Enum 模型副本。"""
    baseline = _load_baseline()
    paths = git_visible_paths(_REPO_ROOT)
    actual = collect_cross_package_duplicate_models(_REPO_ROOT, paths)
    violations = _check_duplicate_models_ratchet(actual, baseline["duplicate_models"])
    assert not violations, (
        "发现跨包重复模型违规（请复用唯一真源，禁止复制同名模型）：\n"
        + "\n".join(violations)
    )


def test_public_markdown_docs_have_no_dead_repo_links() -> None:
    """公开跟踪文档中反引号引用的仓内路径必须真实存在，杜绝过期死链。"""
    paths = git_visible_paths(_REPO_ROOT)
    dead = collect_doc_dead_links(_REPO_ROOT, paths)
    assert not dead, "发现文档失效路径引用：\n" + "\n".join(dead)


def test_ratchet_detectors_reject_synthetic_violations(tmp_path: Path) -> None:
    """反假护栏自测：确认规模、函数、CSS、跨包同名模型与文档死链检测器能稳定拦截违规样本。"""
    assert _check_file_line_ratchet({"gw/new_mod.py": 601}, {})
    assert _check_file_line_ratchet({"gw/big.py": 1201}, {"gw/big.py": 1200})
    assert not _check_file_line_ratchet({"gw/big.py": 1190}, {"gw/big.py": 1200})

    # 超长函数及 @property/@setter 同名覆盖防护
    prop_src = (
        "class Box:\n"
        "    @property\n"
        "    def value(self):\n"
        + "        x = 1\n" * 85
        + "        return x\n"
        "    @value.setter\n"
        "    def value(self, v):\n"
        "        self._v = v\n"
    )
    spans = collect_py_function_lengths_in_source(prop_src, "gw/sample.py")
    assert _check_function_line_ratchet(spans, {})

    # CSS 分文件超标、总量超标、注释豁免与空格变体拦截
    assert _check_css_important_ratchet({"web/css/pages/new.css": 1}, {}, 10)
    assert _check_css_important_ratchet({"web/css/base/a.css": 6}, {"web/css/base/a.css": 5}, 10)
    assert _check_css_important_ratchet(
        {"web/css/base/a.css": 5, "web/css/base/b.css": 5},
        {"web/css/base/a.css": 5, "web/css/base/b.css": 5},
        9,
    )
    assert count_css_important_in_source("/* 勿用 !important */\n.a { color: red ! important; }") == 1

    # 合成跨包同名模型反例：新增类名与向已冻结类名追加第 3 包副本均必被拦截
    (tmp_path / "gw" / "pkg_a").mkdir(parents=True)
    (tmp_path / "gw" / "pkg_b").mkdir(parents=True)
    (tmp_path / "gw" / "pkg_a" / "models.py").write_text(
        "class SampleModel(BaseModel):\n    pass\n", encoding="utf-8"
    )
    (tmp_path / "gw" / "pkg_b" / "models.py").write_text(
        "class SampleModel(BaseModel):\n    pass\n", encoding="utf-8"
    )
    dups = collect_cross_package_duplicate_models(
        tmp_path, ["gw/pkg_a/models.py", "gw/pkg_b/models.py"]
    )
    assert _check_duplicate_models_ratchet(dups, {})
    assert _check_duplicate_models_ratchet(
        {"SampleModel": ["gw/pkg_a/models.py", "gw/pkg_b/models.py", "gw/pkg_c/models.py"]},
        {"SampleModel": ["gw/pkg_a/models.py", "gw/pkg_b/models.py"]},
    )

    # 合成文档死链反例：引用不存在的仓内路径必被检出
    (tmp_path / "README.md").write_text(
        "参见 `gw/pkg_a/models.py` 与缺失路径 `gw/pkg_z/missing.py`。\n",
        encoding="utf-8",
    )
    dead = collect_doc_dead_links(tmp_path, ["README.md", "gw/pkg_a/models.py"])
    assert any("gw/pkg_z/missing.py" in item for item in dead)
    assert not any("gw/pkg_a/models.py" in item for item in dead)
