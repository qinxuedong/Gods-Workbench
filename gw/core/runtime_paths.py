# Copyright 2026 qinxuedong (Gods-Workbench Authors)
# SPDX-License-Identifier: FSL-1.1-Apache-2.0
#
# Licensed under the Functional Source License, Version 1.1, Apache 2.0
# Future License (the "License"); you may not use this file except in
# compliance with the License. You may obtain a copy of the License at
#     https://fsl.software/
#
# Unless required by applicable law or agreed to in writing, software
# distributed under the License is distributed on an "AS IS" BASIS,
# WITHOUT WARRANTIES OR CONDITIONS OF ANY KIND, either express or implied.
# See the License for the specific language governing permissions and
# limitations under the License.

"""Gods-Workbench 三态运行路径解析与安全校验。

本模块只负责解析和校验路径，不创建目录、不打开数据库，也不导入 FastAPI。
调用方必须先一次性取得 :class:`RuntimePaths`，完成全部校验后才允许创建目录或
导入应用。这样不会出现“先创建一根目录，后来才发现另一根路径非法”的半初始化状态。
"""

from __future__ import annotations

import json
import os
import stat
from collections.abc import Mapping
from dataclasses import dataclass
from pathlib import Path, PureWindowsPath

RUNTIME_MODE_ENV = "GW_RUNTIME_MODE"
PROD_ROOT_ENV = "GW_PROD_ROOT"
DATA_DIR_ENV = "GW_DATA_DIR"
LOCAL_AUTH_DB_ENV = "GW_LOCAL_AUTH_DB"
VIDEO_DATA_DIR_ENV = "GW_VIDEO_DATA_DIR"
RUNTIME_PATH_ENV_NAMES = (
    RUNTIME_MODE_ENV,
    PROD_ROOT_ENV,
    DATA_DIR_ENV,
    LOCAL_AUTH_DB_ENV,
    VIDEO_DATA_DIR_ENV,
    "LOCALAPPDATA",
)

# QIN-648：统一引导目录为 %LOCALAPPDATA%\Gods Workbench，默认数据目录为
# %LOCALAPPDATA%\Gods Workbench\user data；保留旧版 GodsWorkbench /
# Gods Workbench data 只读回退识别以兼容存量升级。
PROD_BOOTSTRAP_DIR_NAME = "Gods Workbench"
DEFAULT_INSTALLER_DATA_DIR_NAME = "user data"
LEGACY_PROD_DATA_DIR_NAME = "GodsWorkbench"
LEGACY_INSTALLER_DATA_DIR_NAME = "Gods Workbench data"
DATA_LOCATION_POINTER_NAME = "runtime-root.json"
DATA_LOCATION_SCHEMA_VERSION = 1
PROD_DATA_LOCATION_INVALID = "PROD_DATA_LOCATION_INVALID"

MODE_TEST = "test"
MODE_DEV = "dev"
MODE_PROD = "prod"
_VALID_MODES = frozenset({MODE_TEST, MODE_DEV, MODE_PROD})

# Windows FILE_ATTRIBUTE_REPARSE_POINT。Linux/macOS 没有该字段，但保留判断可让
# 同一份代码在 Windows Junction 与 POSIX 符号链接上都失败关闭。
_REPARSE_POINT = 0x0400


class RuntimePathError(ValueError):
    """运行路径配置不合法；对象不携带调用方原始路径，避免错误回显敏感信息。"""

    def __init__(self, code: str, message: str) -> None:
        self.code = code
        super().__init__(message)


@dataclass(frozen=True)
class RuntimePaths:
    """已经完成三根路径校验的不可变运行时快照。"""

    mode: str
    repo_root: Path
    runtime_root: Path
    data_root: Path
    auth_db: Path
    video_root: Path
    data_location: Path | None = None

    # 兼容调用方常见的显式命名，但不引入短别名。
    @property
    def json_root(self) -> Path:
        return self.data_root

    @property
    def local_auth_db(self) -> Path:
        return self.auth_db

    @property
    def video_data_root(self) -> Path:
        return self.video_root

    @property
    def backup_root(self) -> Path:
        """测试态备份的默认根目录；不会在解析阶段创建目录。"""
        return self.runtime_root / "backups"


# ---------------------------------------------------------------------------
# 纯路径判定
# ---------------------------------------------------------------------------


def _fail(code: str, message: str) -> None:
    raise RuntimePathError(code, message)


def _absolute_path(raw: object, *, code: str) -> Path:
    """严格接受绝对路径；拒绝 ``C:foo``、``\\foo`` 和普通相对路径。"""
    if not isinstance(raw, (str, os.PathLike)):
        _fail(code, "运行路径必须是绝对路径")
    text = os.fspath(raw)
    if not isinstance(text, str) or not text.strip() or "\x00" in text:
        _fail(code, "运行路径必须是绝对路径")
    # Path 在当前平台负责实际解析；PureWindowsPath 补充识别 Windows 驱动器格式。
    candidate = Path(text)
    windows = PureWindowsPath(text)
    if not (candidate.is_absolute() or windows.is_absolute()):
        _fail(code, "运行路径必须是绝对路径")
    # 在非 Windows 上不把 C:\\... 当作本地 POSIX 路径继续拼接。
    if os.name != "nt" and windows.is_absolute() and not candidate.is_absolute():
        _fail(code, "当前平台不接受 Windows 专用运行路径")
    return candidate


def _is_reparse(info: os.stat_result) -> bool:
    return bool(getattr(info, "st_file_attributes", 0) & _REPARSE_POINT)


def _check_no_links(path: Path, *, code: str) -> None:
    """检查现有的每个路径段，避免 resolve 把越界链接伪装成正常目录。"""
    # Path.parts 的第一项在 Windows 可能是 ``C:\\`` 或 UNC 根；从根后逐段检查。
    current = Path(path.anchor) if path.anchor else Path()
    parts = path.parts[1:] if path.anchor else path.parts
    for part in parts:
        if not part:
            continue
        current = current / part
        try:
            info = current.lstat()
        except FileNotFoundError:
            # 后续尚不存在的段不能形成现有链接；最终 resolve(strict=False) 仍会校验。
            continue
        except (OSError, RuntimeError):
            _fail(code, "运行路径无法安全核验")
        if stat.S_ISLNK(info.st_mode) or _is_reparse(info):
            _fail(code, "运行路径不允许符号链接或 Junction")


def _canonical(raw: object, *, code: str) -> Path:
    candidate = _absolute_path(raw, code=code)
    _check_no_links(candidate, code=code)
    try:
        resolved = candidate.resolve(strict=False)
    except (OSError, RuntimeError, ValueError):
        _fail(code, "运行路径无法安全解析")
    # 再检查一次解析结果；若平台返回重解析点目标，不能越过原始安全边界。
    _check_no_links(resolved, code=code)
    return resolved


def _inside(path: Path, parent: Path) -> bool:
    try:
        path.relative_to(parent)
        return True
    except ValueError:
        return False


def _require_inside(path: Path, parent: Path, *, code: str, message: str) -> None:
    if not _inside(path, parent):
        _fail(code, message)


def _same_path(left: Path, right: Path) -> bool:
    return left == right


def normalize_compare_path(raw: str | os.PathLike[str]) -> Path:
    """规范化路径用于相等与包含判定（处理大小写与尾部分隔符，不跟随符号链接）。"""
    resolved = Path(raw).resolve(strict=False)
    text = os.path.normcase(str(resolved)).rstrip("\\/")
    if not text:
        return resolved
    # Windows 盘符根如 "c:" 需要保留反斜杠以维持 Path.relative_to 语义
    if os.name == "nt" and len(text) == 2 and text[1] == ":":
        text += "\\"
    return Path(text)


def paths_non_overlapping(left: str | os.PathLike[str], right: str | os.PathLike[str]) -> bool:
    """判断两个路径在规范化后是否不同且互不包含。"""
    left_norm = normalize_compare_path(left)
    right_norm = normalize_compare_path(right)
    if left_norm == right_norm:
        return False
    return not _inside(left_norm, right_norm) and not _inside(right_norm, left_norm)


def has_existing_production_data(runtime_root: Path) -> bool:
    """检测旧默认目录或引导目录下是否已存在真实生产数据。"""
    auth_db = runtime_root / "auth" / "auth.sqlite3"
    if auth_db.is_file():
        return True
    for sub in ("data", "video"):
        candidate = runtime_root / sub
        if candidate.is_dir():
            try:
                if any(candidate.iterdir()):
                    return True
            except OSError:
                return True
    return False


def _env_value(env: Mapping[str, str], name: str) -> str | None:
    value = env.get(name)
    if value is None:
        return None
    value = str(value).strip()
    return value or None


def _read_override(
    env: Mapping[str, str],
    name: str,
    *,
    default: Path,
    mode: str,
) -> Path:
    raw = _env_value(env, name)
    if raw is None:
        return default
    return _canonical(raw, code="INVALID_RUNTIME_PATH")


def _validate_target_shape(paths: tuple[Path, Path, Path]) -> None:
    data_root, auth_db, video_root = paths
    for directory in (data_root, video_root):
        try:
            if directory.exists() and not directory.is_dir():
                _fail("INVALID_RUNTIME_PATH", "数据根必须是目录")
        except OSError:
            _fail("INVALID_RUNTIME_PATH", "数据根无法安全核验")
    try:
        if auth_db.exists() and not auth_db.is_file():
            _fail("INVALID_RUNTIME_PATH", "账户库路径必须是文件")
    except OSError:
        _fail("INVALID_RUNTIME_PATH", "账户库路径无法安全核验")


def _repo_root(raw: Path | None) -> Path:
    value = raw if raw is not None else Path(__file__).resolve().parents[2]
    return _canonical(value, code="INVALID_REPO_ROOT")


def _localappdata(raw: Path | None, env: Mapping[str, str]) -> Path:
    value: object = raw if raw is not None else _env_value(env, "LOCALAPPDATA")
    if value is None:
        # 非 Windows 不存在 LOCALAPPDATA；安全策略是显式拒绝，而不是偷偷写入
        # HOME、TEMP 或仓库，调用方可在测试中显式传入模拟父目录。
        _fail("PRODUCTION_ROOT_UNAVAILABLE", "生产态必须显式提供 LOCALAPPDATA")
    return _canonical(value, code="INVALID_LOCALAPPDATA")


# ---------------------------------------------------------------------------
# 数据位置指针（QIN-627）
# ---------------------------------------------------------------------------


def data_location_pointer_path(runtime_root: Path) -> Path:
    """引导目录下的数据位置指针固定路径。"""
    return Path(runtime_root) / DATA_LOCATION_POINTER_NAME


def read_data_location_pointer(runtime_root: Path) -> dict[str, object] | None:
    """读取数据位置指针。

    - 指针缺失 → 返回 ``None``，行为与历史版本完全一致；
    - 指针损坏／schema 不符／数据位置非法 → 失败关闭
      （``PROD_DATA_LOCATION_INVALID``），绝不静默回落默认目录，避免双写。
    """
    path = data_location_pointer_path(runtime_root)
    try:
        info = path.lstat()
    except FileNotFoundError:
        return None
    except OSError:
        _fail(PROD_DATA_LOCATION_INVALID, "数据位置指针无法安全核验")
    if stat.S_ISLNK(info.st_mode) or (
        getattr(info, "st_file_attributes", 0) & _REPARSE_POINT
    ):
        _fail(PROD_DATA_LOCATION_INVALID, "数据位置指针不允许符号链接或 Junction")
    try:
        with open(path, encoding="utf-8") as handle:
            payload = json.load(handle)
    except (OSError, json.JSONDecodeError):
        _fail(
            PROD_DATA_LOCATION_INVALID,
            "数据位置指针无法读取或内容不是合法 JSON；已失败关闭，不回落默认目录",
        )
    if not isinstance(payload, dict):
        _fail(PROD_DATA_LOCATION_INVALID, "数据位置指针结构不合法")
    if payload.get("schema_version") != DATA_LOCATION_SCHEMA_VERSION:
        _fail(PROD_DATA_LOCATION_INVALID, "数据位置指针 schema_version 不受支持")
    location = payload.get("data_location")
    if not isinstance(location, str) or not location.strip():
        _fail(PROD_DATA_LOCATION_INVALID, "数据位置指针缺少 data_location")
    if "\x00" in location:
        _fail(PROD_DATA_LOCATION_INVALID, "数据位置指针内容不合法")
    _canonical(location, code=PROD_DATA_LOCATION_INVALID)
    revision = payload.get("revision", 1)
    if not isinstance(revision, int) or revision < 1:
        _fail(PROD_DATA_LOCATION_INVALID, "数据位置指针 revision 不合法")
    return payload


def _pointer_data_location(runtime_root: Path) -> Path | None:
    payload = read_data_location_pointer(runtime_root)
    if payload is None:
        return None
    return _canonical(payload["data_location"], code=PROD_DATA_LOCATION_INVALID)


def _resolve_prod_roots(
    source: Mapping[str, str], localappdata: Path | None
) -> tuple[Path, Path | None, Path]:
    """解析生产态引导根、指针位置与数据基目录。

    当显式提供 ``GW_PROD_ROOT``（如容器单卷 ``/data``）时严格优先于
    ``LOCALAPPDATA``，不读取 ``LOCALAPPDATA`` 及其旧指针。
    """
    raw_prod_root = _env_value(source, PROD_ROOT_ENV)
    if raw_prod_root is not None:
        prod_root = _canonical(raw_prod_root, code="INVALID_PRODUCTION_ROOT")
        pointer = _pointer_data_location(prod_root)
        return prod_root, pointer, (pointer if pointer is not None else prod_root)

    local_root = _localappdata(localappdata, source)
    new_bootstrap = _canonical(
        local_root / PROD_BOOTSTRAP_DIR_NAME, code="INVALID_PRODUCTION_ROOT"
    )
    legacy_bootstrap = _canonical(
        local_root / LEGACY_PROD_DATA_DIR_NAME, code="INVALID_PRODUCTION_ROOT"
    )
    legacy_installer_data = _canonical(
        local_root / LEGACY_INSTALLER_DATA_DIR_NAME, code="INVALID_PRODUCTION_ROOT"
    )
    # 先校验新、旧两处指针（任一存在但损坏必失败关闭）；合法指针优先于目录探测。
    new_pointer = _pointer_data_location(new_bootstrap)
    legacy_pointer = _pointer_data_location(legacy_bootstrap)
    if new_pointer is not None:
        return new_bootstrap, new_pointer, new_pointer
    if legacy_pointer is not None:
        return legacy_bootstrap, legacy_pointer, legacy_pointer
    if has_existing_production_data(new_bootstrap / DEFAULT_INSTALLER_DATA_DIR_NAME):
        return new_bootstrap, None, new_bootstrap / DEFAULT_INSTALLER_DATA_DIR_NAME
    if has_existing_production_data(new_bootstrap):
        return new_bootstrap, None, new_bootstrap
    if has_existing_production_data(legacy_bootstrap):
        return legacy_bootstrap, None, legacy_bootstrap
    if has_existing_production_data(legacy_installer_data):
        return new_bootstrap, None, legacy_installer_data
    return new_bootstrap, None, new_bootstrap / DEFAULT_INSTALLER_DATA_DIR_NAME


# ---------------------------------------------------------------------------
# 公开解析入口
# ---------------------------------------------------------------------------


def resolve_runtime_paths(
    mode: str | None = None,
    *,
    repo_root: Path | None = None,
    env: Mapping[str, str] | None = None,
    localappdata: Path | None = None,
) -> RuntimePaths:
    """一次性解析并校验测试、开发或生产三态的 data/auth/video 三根路径。

    该函数不会创建目录。测试态要求调用方显式传入三根环境变量；开发态和生产态
    只接受各自固定沙盒下的路径，生产态必须提供 ``LOCALAPPDATA``（可通过参数传入
    临时父目录）。所有校验完成后才返回快照。
    """
    source = env if env is not None else os.environ
    selected = (
        (mode or _env_value(source, RUNTIME_MODE_ENV) or MODE_DEV).strip().lower()
    )
    if selected not in _VALID_MODES:
        _fail("INVALID_RUNTIME_MODE", "运行态必须是 test、dev 或 prod")
    root = _repo_root(repo_root)
    data_location: Path | None = None

    if selected == MODE_DEV:
        runtime_root = _canonical(
            root / ".local" / "runtime-dev", code="INVALID_RUNTIME_PATH"
        )
        defaults = (
            runtime_root / "data",
            runtime_root / "auth" / "auth.sqlite3",
            runtime_root / "video",
        )
        paths = (
            _read_override(source, DATA_DIR_ENV, default=defaults[0], mode=selected),
            _read_override(
                source, LOCAL_AUTH_DB_ENV, default=defaults[1], mode=selected
            ),
            _read_override(
                source, VIDEO_DATA_DIR_ENV, default=defaults[2], mode=selected
            ),
        )
        for path in paths:
            _require_inside(
                path,
                runtime_root,
                code="DEV_PATH_OUTSIDE_SANDBOX",
                message="开发态路径必须位于 .local/runtime-dev 内",
            )
        if not (
            _same_path(paths[0], defaults[0])
            and _same_path(paths[1], defaults[1])
            and _same_path(paths[2], defaults[2])
        ):
            _fail("DEV_PATH_NOT_ALLOWED", "开发态只允许固定三根运行路径")
    elif selected == MODE_PROD:
        runtime_root, pointer_location, base_root = _resolve_prod_roots(
            source, localappdata
        )
        defaults = (
            base_root / "data",
            base_root / "auth" / "auth.sqlite3",
            base_root / "video",
        )
        paths = (
            _read_override(source, DATA_DIR_ENV, default=defaults[0], mode=selected),
            _read_override(
                source, LOCAL_AUTH_DB_ENV, default=defaults[1], mode=selected
            ),
            _read_override(
                source, VIDEO_DATA_DIR_ENV, default=defaults[2], mode=selected
            ),
        )
        # 生产环境固定落到用户数据树，不允许通过变量把数据写回仓库或其它目录。
        for path in paths:
            _require_inside(
                path,
                base_root,
                code="PROD_PATH_OUTSIDE_SANDBOX",
                message=(
                    "数据位置内的三根路径不得越界"
                    if pointer_location is not None
                    else "生产态路径必须位于当前数据目录内"
                ),
            )
        if not (
            _same_path(paths[0], defaults[0])
            and _same_path(paths[1], defaults[1])
            and _same_path(paths[2], defaults[2])
        ):
            if pointer_location is not None:
                _fail(
                    "PROD_PATH_NOT_ALLOWED",
                    "数据位置已由 runtime-root.json 决定，不接受环境变量覆盖",
                )
            _fail("PROD_PATH_NOT_ALLOWED", "生产态只允许固定三根运行路径")
        for path in (runtime_root, *paths, *([base_root] if pointer_location else [])):
            if _inside(path, root):
                _fail("PROD_PATH_IN_REPOSITORY", "生产态路径不得位于源码仓库内")
        if pointer_location is not None:
            if _inside(root, pointer_location):
                _fail("PROD_PATH_IN_REPOSITORY", "数据位置不得与源码仓库重叠")
            if not _inside(paths[0], pointer_location):
                _fail("PROD_DATA_LOCATION_INVALID", "数据位置指针与数据根不一致")
            data_location = pointer_location
    else:
        worker_id = (source.get("PYTEST_XDIST_WORKER") or "").strip()
        runtime_root = (
            root / ".local" / f"runtime-test-{worker_id}"
            if worker_id
            else root / ".local" / "runtime-test"
        )
        raw_values = (
            _env_value(source, DATA_DIR_ENV),
            _env_value(source, LOCAL_AUTH_DB_ENV),
            _env_value(source, VIDEO_DATA_DIR_ENV),
        )
        if any(value is None for value in raw_values):
            _fail(
                "TEST_PATHS_REQUIRED", "测试态必须显式提供 data、auth、video 三根路径"
            )
        paths = tuple(
            _canonical(value, code="INVALID_RUNTIME_PATH") for value in raw_values
        )  # type: ignore[arg-type]
    _validate_target_shape(paths)
    return RuntimePaths(
        mode=selected,
        repo_root=root,
        runtime_root=runtime_root,
        data_root=paths[0],
        auth_db=paths[1],
        video_root=paths[2],
        data_location=data_location,
    )


# 易读别名；实现保持单一入口，避免三态校验口径漂移。
parse_runtime_paths = resolve_runtime_paths
runtime_paths = resolve_runtime_paths


__all__ = [
    "DATA_DIR_ENV",
    "DATA_LOCATION_POINTER_NAME",
    "DATA_LOCATION_SCHEMA_VERSION",
    "DEFAULT_INSTALLER_DATA_DIR_NAME",
    "LEGACY_INSTALLER_DATA_DIR_NAME",
    "LEGACY_PROD_DATA_DIR_NAME",
    "LOCAL_AUTH_DB_ENV",
    "MODE_DEV",
    "MODE_PROD",
    "MODE_TEST",
    "PROD_BOOTSTRAP_DIR_NAME",
    "PROD_DATA_LOCATION_INVALID",
    "PROD_ROOT_ENV",
    "RUNTIME_MODE_ENV",
    "RUNTIME_PATH_ENV_NAMES",
    "RuntimePathError",
    "RuntimePaths",
    "VIDEO_DATA_DIR_ENV",
    "data_location_pointer_path",
    "has_existing_production_data",
    "normalize_compare_path",
    "parse_runtime_paths",
    "paths_non_overlapping",
    "read_data_location_pointer",
    "resolve_runtime_paths",
    "runtime_paths",
]
