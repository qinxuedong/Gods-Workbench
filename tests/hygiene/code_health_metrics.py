"""仓库代码健康度量与防反弹检查的单一真源函数库。

供 `tests/hygiene/test_code_health_ratchet.py`、`tests/hygiene/test_comment_policy.py`
以及 `tools/repo_health_audit.py` 共享调用，杜绝多处重复实现导致口径漂移。
"""

from __future__ import annotations

import ast
import collections
import io
import re
import subprocess
import tokenize
from collections.abc import Iterable
from pathlib import Path

FILE_LINE_LIMITS: dict[str, int] = {
    ".py": 600,
    ".js": 600,
    ".mjs": 600,
    ".css": 800,
}
PY_FUNCTION_LINE_LIMIT = 80

PROD_ROOT_PREFIXES: tuple[str, ...] = (
    "gw/",
    "web/",
    "clients/",
    "scripts/",
    "tools/",
)
PROD_ROOT_FILES: frozenset[str] = frozenset({"run.py"})
EXCLUDED_PROD_PREFIXES: tuple[str, ...] = (
    "web/vendor/",
    "tests/",
    "docs/",
    ".github/",
)

TICKET_DIARY_RE = re.compile(
    r"(?:\b(?:QIN-\d+|MVP\d+(?:-T\d+[a-z]?)?|Phase\s*\d+|C\d+-T\d+|PR\s*#\d+|AC\d+)\b"
    r"|返工项|原第\s*\d+\s*行)",
    re.IGNORECASE,
)

DOC_PATH_RE = re.compile(
    r"`((?:gw|web|docs|tests|scripts|tools|clients)/[A-Za-z0-9_./-]+)`"
)
DOC_ROOT_ALLOWLIST: frozenset[str] = frozenset(
    {"README.md", "README_EN.md", "JULES.md"}
)
DOC_EXCLUDED_PREFIXES: tuple[str, ...] = (
    "docs/governance/agent-reports-2026-09-21/",
    "web/vendor/",
)
EXTERNAL_REPO_HINTS: tuple[str, ...] = (
    "Gods-Workbench-Desktop",
    "独立桌面",
    "桌面发行版仓库",
)

SOURCE_READ_RE = re.compile(
    r"\b(?:read_text|readFileSync|readAssetManagerAggregate|readRepo|readText|open)\s*\("
)
PROD_FILE_HINT_RE = re.compile(
    r"(?:web/|gw/|clients/|asset-manager|workflow-controller|hardware-design-system|"
    r"hardware-tokens|asset-vault|episode-pipeline|routes_|api-settings|agent-tasks|"
    r"tailwind-utilities|canvas-overview|directory-settings|settings-workbench|readAssetManagerAggregate)"
)
_NON_PROD_ONLY_READ_RE = re.compile(
    r"(?:cleanroom_admission_metadata\.json|INTERFACE-CATALOG\.yaml|node-files\.txt|admissions/issue-\d+\.json)"
)
_BANNER_MARKER = r"(?:QIN-\d+|MVP\d+|Phase\s*\d+|LAYER_BANNER|=====|(?<!\*)/\*)"
_START_END_BANNER_MARKER = r"(?:QIN-\d+|MVP\d+|Phase\s*\d+|LAYER_BANNER|=====|(?<!\*)/\*\s*[^\s'\")])"
_JS_REGEX_BANNER_MARKER = r"(?:QIN-\d+|MVP\d+|Phase\s*\d+|LAYER_BANNER|=====|\\\/\\\*)"
BANNER_OR_LINENO_SLICE_RE = re.compile(
    rf"(?:indexOf|lastIndexOf|slice|includes|find|search|extractBlock)\s*\([^)\n]*{_BANNER_MARKER}"
    rf"|(?:startsWith|endsWith|startswith|endswith)\s*\([^)\n]*{_START_END_BANNER_MARKER}"
    rf"|\bnew\s+RegExp\s*\([^)\n]*{_BANNER_MARKER}"
    rf"|\bassert\.(?:match|doesNotMatch)\s*\([^,\n]+,\s*/(?:\\/|[^/\n])*{_JS_REGEX_BANNER_MARKER}(?:\\/|[^/\n])*/"
    rf"|\bassert\b[^\n]*{_BANNER_MARKER}"
    rf"|\b(?:const|let|var)\s+[A-Z0-9_]+\s*=\s*['\"][^'\"\n]*(?:(?<!\*)/\*|QIN-\d+|MVP\d+|Phase\s*\d+|=====)[^'\"\n]*['\"]"
    r"|splitlines\(\)\s*\[\s*\d+"
    r"|\.split\(\s*(?:/\\r\?\\n/|['\"]\\n['\"])\s*\)\s*(?:\[\s*\d+|\.slice\s*\(\s*\d+)"
)
_BANNER_VAR_ASSIGN_RE = re.compile(
    r"(?:^|[;\s])(?:(?:const|let|var)\s+)?([A-Za-z_]\w*)\s*=\s*(['\"])([^'\"\n]*)\2"
)
_BANNER_LITERAL_VALUE_RE = re.compile(
    r"(?:(?<!\*)/\*|<!--|=====|\b(?:QIN-\d+|MVP\d+|Phase\s*\d+)\b)"
)
_PATH_LIKE_VALUE_RE = re.compile(
    r"\.(?:mjs|js|py|json|yaml|yml|txt|html|css|md)\b"
)
_NON_PROD_VAR_ASSIGN_RE = re.compile(
    r"\b([A-Za-z_]\w*)\s*=\s*(?:\([\s\S]{0,260}?\n\s*\)|[^\n]{0,200})"
)
_JS_ASSERT_CALL_RE = re.compile(
    r"\bassert(?:\.(ok|equal|strictEqual|notEqual|notStrictEqual|deepEqual|deepStrictEqual|match|doesNotMatch))?\s*\("
)
_JS_ASSERT_TWO_ARG_METHODS = frozenset(
    {
        "equal",
        "strictEqual",
        "notEqual",
        "notStrictEqual",
        "deepEqual",
        "deepStrictEqual",
        "match",
        "doesNotMatch",
    }
)

MODEL_BASE_NAMES = frozenset(
    {"BaseModel", "Enum", "StrEnum", "IntEnum", "Flag", "IntFlag"}
)

_CSS_COMMENT_RE = re.compile(r"/\*.*?\*/", re.S)
_CSS_IMPORTANT_RE = re.compile(r"!\s*important\b", re.IGNORECASE)
_CSS_HEX_COLOR_RE = re.compile(
    r"#(?:[0-9a-fA-F]{3}|[0-9a-fA-F]{4}|[0-9a-fA-F]{6}|[0-9a-fA-F]{8})\b"
)
_CSS_TOKEN_DECL_RE = re.compile(r"^\s*--[a-zA-Z0-9_-]+\s*:")
_BLOCK_COMMENT_RE = re.compile(r"/\*.*?\*/", re.S)
_HTML_COMMENT_RE = re.compile(r"<!--.*?-->", re.S)
_URL_SCHEME_RE = re.compile(r"[a-zA-Z][a-zA-Z0-9+.-]*://[^\s'\"`)]*")


def git_visible_paths(repo_root: Path) -> list[str]:
    """返回 Git 已跟踪及非忽略未跟踪的现存文件相对路径（正斜杠）。"""
    proc = subprocess.run(
        ["git", "ls-files", "-z", "--cached", "--others", "--exclude-standard"],
        cwd=str(repo_root),
        check=False,
        capture_output=True,
    )
    if proc.returncode != 0:
        err = proc.stderr.decode("utf-8", errors="replace").strip()
        raise RuntimeError(f"git ls-files 执行失败：{err}")
    paths: list[str] = []
    for raw in proc.stdout.split(b"\0"):
        if not raw:
            continue
        rel = raw.decode("utf-8", errors="replace").replace("\\", "/")
        if (repo_root / rel).is_file():
            paths.append(rel)
    return sorted(set(paths))


def is_prod_code_path(rel_path: str) -> bool:
    """判断路径是否属于受规模与注释红线约束的一等生产代码。"""
    norm = rel_path.replace("\\", "/")
    if norm in PROD_ROOT_FILES:
        return True
    if norm.startswith(EXCLUDED_PROD_PREFIXES):
        return False
    if not norm.startswith(PROD_ROOT_PREFIXES):
        return False
    return Path(norm).suffix.lower() in FILE_LINE_LIMITS


def read_text_utf8(path: Path) -> str:
    return path.read_text(encoding="utf-8", errors="replace")


def strip_css_comments(text: str) -> str:
    """移除 CSS 块级注释，避免注释内的说明文字触发样式统计误报。"""
    return _CSS_COMMENT_RE.sub("", text)


def collect_file_line_counts(
    repo_root: Path, paths: Iterable[str]
) -> dict[str, int]:
    """统计所有受控一等生产代码文件的行数。"""
    result: dict[str, int] = {}
    for rel in paths:
        if not is_prod_code_path(rel):
            continue
        text = read_text_utf8(repo_root / rel)
        result[rel] = len(text.splitlines())
    return result


def collect_py_function_lengths_in_source(
    source: str, rel_path: str
) -> dict[str, int]:
    """提取单个 Python 文件中顶层函数与类方法的最大行数跨度。"""
    try:
        tree = ast.parse(source)
    except SyntaxError:
        return {}
    spans: dict[str, int] = {}

    def _record(node: ast.FunctionDef | ast.AsyncFunctionDef, qual: str) -> None:
        end = node.end_lineno or node.lineno
        key = f"{rel_path}::{qual}"
        # 同名 @property / @setter / @overload 保留最大跨度，防止短实现覆写长实现
        spans[key] = max(spans.get(key, 0), end - node.lineno + 1)

    for node in tree.body:
        if isinstance(node, (ast.FunctionDef, ast.AsyncFunctionDef)):
            _record(node, node.name)
        elif isinstance(node, ast.ClassDef):
            for child in node.body:
                if isinstance(child, (ast.FunctionDef, ast.AsyncFunctionDef)):
                    _record(child, f"{node.name}.{child.name}")
    return spans


def collect_py_function_lengths(
    repo_root: Path, paths: Iterable[str]
) -> dict[str, int]:
    """统计一等生产 Python 文件中全部顶层函数与类方法的行数。"""
    spans: dict[str, int] = {}
    for rel in paths:
        if not is_prod_code_path(rel) or not rel.endswith(".py"):
            continue
        spans.update(
            collect_py_function_lengths_in_source(
                read_text_utf8(repo_root / rel), rel
            )
        )
    return spans


def count_css_important_in_source(source: str) -> int:
    """统计剥离注释后的 CSS 源码中 `!important`（含 `! important`）次数。"""
    return len(_CSS_IMPORTANT_RE.findall(strip_css_comments(source)))


def collect_css_important_counts(
    repo_root: Path, paths: Iterable[str]
) -> dict[str, int]:
    """统计 `web/css/` 下每个 CSS 文件剥离注释后的 `!important` 出现次数。"""
    counts: dict[str, int] = {}
    for rel in paths:
        if not rel.startswith("web/css/") or not rel.endswith(".css"):
            continue
        counts[rel] = count_css_important_in_source(
            read_text_utf8(repo_root / rel)
        )
    return counts


def collect_css_raw_hex_counts(
    repo_root: Path, paths: Iterable[str]
) -> dict[str, int]:
    """统计 `web/css/` 中非注释、非 `--*` 令牌声明行里的裸十六进制色值次数。"""
    counts: dict[str, int] = {}
    for rel in paths:
        if not rel.startswith("web/css/") or not rel.endswith(".css"):
            continue
        text = strip_css_comments(read_text_utf8(repo_root / rel))
        hits = 0
        for line in text.splitlines():
            if _CSS_TOKEN_DECL_RE.match(line):
                continue
            hits += len(_CSS_HEX_COLOR_RE.findall(line))
        if hits > 0:
            counts[rel] = hits
    return counts


def _base_name(expr: ast.expr) -> str:
    if isinstance(expr, ast.Name):
        return expr.id
    if isinstance(expr, ast.Attribute):
        return expr.attr
    return ""


def collect_cross_package_duplicate_models(
    repo_root: Path, paths: Iterable[str]
) -> dict[str, list[str]]:
    """AST 扫描 `gw/` 跨领域包重复定义的 Pydantic / Enum 模型类名与所在文件集。"""
    defs: dict[str, list[str]] = collections.defaultdict(list)
    for rel in paths:
        if not rel.startswith("gw/") or not rel.endswith(".py"):
            continue
        try:
            tree = ast.parse(read_text_utf8(repo_root / rel))
        except SyntaxError:
            continue
        for node in tree.body:
            if not isinstance(node, ast.ClassDef):
                continue
            bases = {_base_name(b) for b in node.bases}
            if bases & MODEL_BASE_NAMES:
                defs[node.name].append(rel)

    duplicates: dict[str, list[str]] = {}
    for cls_name, files in sorted(defs.items()):
        pkgs = {f.split("/")[1] for f in files if len(f.split("/")) >= 3}
        if len(pkgs) >= 2:
            duplicates[cls_name] = sorted(files)
    return duplicates


def collect_doc_dead_links(
    repo_root: Path, paths: Iterable[str]
) -> list[str]:
    """检查公开跟踪 Markdown 文档中反引号引用的仓内路径是否真实存在。"""
    path_list = list(paths)
    tracked_files = set(path_list)
    tracked_dirs: set[str] = set()
    for rel in path_list:
        parts = rel.split("/")
        for idx in range(1, len(parts)):
            d = "/".join(parts[:idx])
            tracked_dirs.add(d)
            tracked_dirs.add(d + "/")

    dead: list[str] = []
    for rel in path_list:
        if not rel.endswith(".md"):
            continue
        if rel.startswith(DOC_EXCLUDED_PREFIXES):
            continue
        if rel not in DOC_ROOT_ALLOWLIST and not rel.startswith("docs/"):
            continue
        text = read_text_utf8(repo_root / rel)
        for line_no, line in enumerate(text.splitlines(), 1):
            if any(hint in line for hint in EXTERNAL_REPO_HINTS):
                continue
            for match in DOC_PATH_RE.finditer(line):
                ref = match.group(1).rstrip(".,;:")
                if "..." in ref:
                    continue
                if (
                    ref not in tracked_files
                    and ref not in tracked_dirs
                    and ref.rstrip("/") not in tracked_dirs
                ):
                    dead.append(f"{rel}:{line_no} -> {ref}")
    return dead


def _iter_comment_lines_non_py(source: str, ext: str) -> Iterable[str]:
    if ext == ".html":
        for match in _HTML_COMMENT_RE.finditer(source):
            yield from match.group(0).splitlines()
        return

    for match in _BLOCK_COMMENT_RE.finditer(source):
        yield from match.group(0).splitlines()

    if ext == ".css":
        return

    stripped = _BLOCK_COMMENT_RE.sub("", source)
    for raw in stripped.splitlines():
        cleaned = _URL_SCHEME_RE.sub("", raw)
        idx = cleaned.find("//")
        if idx >= 0:
            yield cleaned[idx:]


def _iter_comment_lines_py(source: str) -> Iterable[str]:
    try:
        tokens = tokenize.generate_tokens(io.StringIO(source).readline)
        for tok in tokens:
            if tok.type == tokenize.COMMENT:
                yield tok.string
    except (tokenize.TokenError, IndentationError):
        for raw in source.splitlines():
            s = raw.strip()
            if s.startswith("#"):
                yield s
    try:
        tree = ast.parse(source)
    except SyntaxError:
        return
    for node in ast.walk(tree):
        if isinstance(
            node, (ast.Module, ast.ClassDef, ast.FunctionDef, ast.AsyncFunctionDef)
        ):
            doc = ast.get_docstring(node, clean=False)
            if doc:
                yield from doc.splitlines()


def count_ticket_diary_comments_in_source(source: str, ext: str) -> int:
    """统计源码注释与文档字符串中工单/阶段日记标记的命中行数。"""
    iterator = (
        _iter_comment_lines_py(source)
        if ext == ".py"
        else _iter_comment_lines_non_py(source, ext)
    )
    return sum(1 for line in iterator if TICKET_DIARY_RE.search(line))


def collect_prod_ticket_comments(
    repo_root: Path, paths: Iterable[str]
) -> dict[str, int]:
    """统计一等生产代码中含工单/阶段日记注释的文件及其命中行数。"""
    counts: dict[str, int] = {}
    for rel in paths:
        norm = rel.replace("\\", "/")
        in_root = norm in PROD_ROOT_FILES
        if not in_root and (
            norm.startswith(EXCLUDED_PROD_PREFIXES)
            or not norm.startswith(PROD_ROOT_PREFIXES)
        ):
            continue
        ext = Path(norm).suffix.lower()
        if ext not in {".py", ".js", ".mjs", ".css", ".html"}:
            continue
        hits = count_ticket_diary_comments_in_source(
            read_text_utf8(repo_root / norm), ext
        )
        if hits > 0:
            counts[norm] = hits
    return counts


def _strip_trailing_line_comment(line: str, is_python: bool = False) -> str:
    """剥离引号与正则字面量外的行尾注释（Python 剥 `#`，JS 剥 `//`），防止注释文本误触发匹配。"""
    in_quote: str | None = None
    in_regex = False
    in_regex_class = False
    escaped = False
    i = 0
    n = len(line)
    while i < n:
        ch = line[i]
        if in_regex:
            if escaped:
                escaped = False
            elif ch == "\\":
                escaped = True
            elif ch == "[":
                in_regex_class = True
            elif ch == "]" and in_regex_class:
                in_regex_class = False
            elif ch == "/" and not in_regex_class:
                in_regex = False
            i += 1
            continue
        if in_quote is not None:
            if escaped:
                escaped = False
            elif ch == "\\":
                escaped = True
            elif ch == in_quote:
                in_quote = None
            i += 1
            continue
        if ch in ("'", '"', "`"):
            in_quote = ch
            i += 1
            continue
        if is_python and ch == "#":
            return line[:i]
        if not is_python and ch == "/":
            if i + 1 < n and line[i + 1] == "/":
                prev = line[:i].rstrip()
                if not prev.endswith(":") and not prev.endswith("\\"):
                    return line[:i]
            elif i + 1 < n and line[i + 1] != "*":
                prev = line[:i].rstrip()
                if not prev or prev[-1] in "(,=:[!&|?{;":
                    in_regex = True
        i += 1
    return line


def _split_top_level_commas(text: str) -> list[str]:
    """按顶层逗号拆分单行表达式参数，跳过引号与嵌套括号内的逗号。"""
    parts: list[str] = []
    start = 0
    depth = 0
    in_quote: str | None = None
    escaped = False
    for idx, ch in enumerate(text):
        if in_quote is not None:
            if escaped:
                escaped = False
            elif ch == "\\":
                escaped = True
            elif ch == in_quote:
                in_quote = None
            continue
        if ch in ("'", '"', "`"):
            in_quote = ch
        elif ch in "([{":
            depth += 1
        elif ch in ")]}" and depth > 0:
            depth -= 1
        elif ch == "," and depth == 0:
            parts.append(text[start:idx])
            start = idx + 1
    parts.append(text[start:])
    return parts


def _strip_assert_message_arg(line: str, is_python: bool = False) -> str:
    """仅剥离断言末尾的人类可读失败提示参数，保留全部条件与期望值参数。"""
    if is_python:
        m = re.match(r"^(\s*assert\s+)(.+)$", line)
        if not m:
            return line
        parts = _split_top_level_commas(m.group(2))
        return f"{m.group(1)}{parts[0]}" if len(parts) >= 2 else line

    m = _JS_ASSERT_CALL_RE.search(line)
    if not m:
        return line
    method = m.group(1) or ""
    open_idx = m.end() - 1
    depth = 0
    in_quote: str | None = None
    escaped = False
    close_idx = -1
    for idx in range(open_idx, len(line)):
        ch = line[idx]
        if in_quote is not None:
            if escaped:
                escaped = False
            elif ch == "\\":
                escaped = True
            elif ch == in_quote:
                in_quote = None
            continue
        if ch in ("'", '"', "`"):
            in_quote = ch
        elif ch == "(":
            depth += 1
        elif ch == ")":
            depth -= 1
            if depth == 0:
                close_idx = idx
                break
    if close_idx < 0:
        return line
    args = _split_top_level_commas(line[open_idx + 1 : close_idx])
    keep = 2 if method in _JS_ASSERT_TWO_ARG_METHODS else 1
    if len(args) <= keep:
        return line
    return f"{line[: open_idx + 1]}{','.join(args[:keep])}{line[close_idx:]}"


def _reads_prod_source(source: str) -> bool:
    """按单条读取语句作用域判断测试是否读取生产源码（绝不用跨语句窗口豁免）。"""
    if not SOURCE_READ_RE.search(source) or not PROD_FILE_HINT_RE.search(source):
        return False
    if "readAssetManagerAggregate(" in source:
        return True

    non_prod_vars: set[str] = set()
    prod_vars: set[str] = set()
    for m in _NON_PROD_VAR_ASSIGN_RE.finditer(source):
        var_name = m.group(1)
        expr = m.group(0)
        has_non_prod = bool(_NON_PROD_ONLY_READ_RE.search(expr))
        has_prod = bool(PROD_FILE_HINT_RE.search(expr))
        if has_non_prod and not has_prod:
            non_prod_vars.add(var_name)
        elif has_prod and not has_non_prod:
            prod_vars.add(var_name)
    non_prod_vars -= prod_vars

    saw_read = False
    for line in source.splitlines():
        if not SOURCE_READ_RE.search(line):
            continue
        saw_read = True
        if PROD_FILE_HINT_RE.search(line) and not _NON_PROD_ONLY_READ_RE.search(line):
            return True
        if _NON_PROD_ONLY_READ_RE.search(line):
            continue
        if non_prod_vars and any(
            re.search(
                rf"(?:\b{re.escape(var)}\.read_text\s*\(|\b(?:readFileSync|open|readText|readRepo)\s*\(\s*{re.escape(var)}\b)",
                line,
            )
            for var in non_prod_vars
        ):
            continue
        return True
    return not saw_read


def is_source_slice_fake_test_source(source: str, ext: str = "") -> bool:
    """判断测试源码是否同时读取生产源码并按注释横幅/行号切片断言。"""
    if not _reads_prod_source(source):
        return False
    is_python = ext == ".py" or (
        not ext and bool(re.search(r"^\s*(?:def |import |from .+ import )", source, re.M))
    )
    banner_vars: set[str] = set()
    code_lines: list[str] = []
    for raw_line in source.splitlines():
        code_line = _strip_trailing_line_comment(raw_line, is_python=is_python)
        check_line = _strip_assert_message_arg(code_line, is_python=is_python)
        if BANNER_OR_LINENO_SLICE_RE.search(check_line):
            return True
        code_lines.append(check_line)
        for m in _BANNER_VAR_ASSIGN_RE.finditer(code_line):
            var_name, val = m.group(1), m.group(3)
            if _BANNER_LITERAL_VALUE_RE.search(val) and not _PATH_LIKE_VALUE_RE.search(val):
                banner_vars.add(var_name)
    if banner_vars:
        var_pat = "|".join(re.escape(v) for v in sorted(banner_vars))
        use_re = re.compile(
            rf"(?:indexOf|lastIndexOf|slice|includes|find|search|startsWith|endsWith|startswith|endswith|extractBlock|RegExp)\s*\([^)\n]*\b(?:{var_pat})\b"
        )
        for check_line in code_lines:
            if use_re.search(check_line):
                return True
    return False


def collect_source_slice_fake_tests(
    repo_root: Path, paths: Iterable[str]
) -> list[str]:
    """识别非卫生目录中依赖注释横幅或行号切片的脆性源码测试文件。"""
    offenders: list[str] = []
    for rel in paths:
        if not rel.startswith("tests/") or rel.startswith("tests/hygiene/"):
            continue
        ext = Path(rel).suffix.lower()
        if ext not in {".py", ".mjs", ".js"}:
            continue
        if is_source_slice_fake_test_source(read_text_utf8(repo_root / rel), ext=ext):
            offenders.append(rel)
    return sorted(offenders)


def collect_noqa_count(repo_root: Path, paths: Iterable[str]) -> int:
    """统计仓库 Python 代码中 `# noqa` 压制注释的总出现次数。"""
    total = 0
    for rel in paths:
        if not rel.endswith(".py") or rel.startswith("web/vendor/"):
            continue
        text = read_text_utf8(repo_root / rel)
        total += len(re.findall(r"#\s*noqa\b", text, re.IGNORECASE))
    return total
