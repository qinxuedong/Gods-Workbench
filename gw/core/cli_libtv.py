# Copyright 2026 qinxuedong (Gods-Workbench Authors)
# SPDX-License-Identifier: FSL-1.1-Apache-2.0
"""LibTV CLI 受控清单、环境隔离、安装/状态/登录/模型目录与恢复退出。

安全边界：
- 受控官方发行物固定 1.2.2，主机白名单与字节数/SHA-256 双重校验；
- 所有子进程使用最小环境白名单、隔离 HOME/USERPROFILE 与 cwd，并显式剔除
  ``LIBTV_TOKEN``/``LIBTV_CLI_VERSION``；``default`` 档案仅只读复用真实主目录；
- 登录/登出/取消受外部 L2 锁与内存控制器保护；手机号、短信验证码、OAuth 链接、
  凭据 token 与真实本机绝对路径绝不落盘、不回显、不写日志；
- ``default`` 档案的登录/登录校验/浏览器登录/登出直接拒绝（CLI_PROFILE_DEFAULT_READONLY）。
"""

from __future__ import annotations

import contextlib
import hashlib
import json
import os
import platform
import re
import secrets
import shutil
import signal
import stat
import subprocess
import sys
import tempfile
import threading
import time
import zipfile
from pathlib import Path
from typing import Any

from gw.core import cli_install, cli_profiles, storage
from gw.core.errors import CleanroomException

PROVIDER = "libtv"
VERSION = "1.2.2"
DOWNLOAD_HOST = "liblibai-web-static.liblib.cloud"
_DOWNLOAD_HOSTS = frozenset({DOWNLOAD_HOST})
_MANIFEST: dict[tuple[str, str], dict[str, Any]] = {
    ("win32", "amd64"): {
        "url": "https://liblibai-web-static.liblib.cloud/cli/1.2.2/libtv-windows-amd64.zip",
        "size": 22729102,
        "sha256": "502d2f7d0c7ed37ae010d2e8e26175c371e70dc0b344a17fd277e2e3c79f8335",
        "exe": "libtv.exe",
    },
    ("linux", "x64"): {
        "url": "https://liblibai-web-static.liblib.cloud/cli/1.2.2/libtv-linux-x64.zip",
        "size": 28443649,
        "sha256": "ca7160261c1c1992e8d120f3f9d393b094a5161ddc2d9f0d91339d92b4c90881",
        "exe": "libtv",
    },
}
_EXECUTABLE_NAMES = frozenset({"libtv", "libtv.exe"})
_OAUTH_HOST_SUFFIXES = ("liblib.art", "liblibai.com")
_SMS_PHONE_PATTERN = re.compile(r"^1[3-9]\d{9}$")
_SMS_CODE_PATTERN = re.compile(r"^[0-9]{6}$")
_VERSION_PATTERN = re.compile(r"(?<![0-9])(\d+)\.(\d+)(?:\.(\d+))?(?![0-9])")
_URL_PATTERN = re.compile(r"https://[^\s\"'<>\\]{8,2048}")
_ANSI_PATTERN = re.compile(r"\x1b\[[0-9;]*m")

MAX_ARCHIVE_MEMBERS = 200
MAX_ARCHIVE_TOTAL_BYTES = 256 * 1024 * 1024
MAX_ARCHIVE_DEPTH = 8
MAX_ARCHIVE_RATIO = 100
MAX_ZIP_BYTES = 100 * 1024 * 1024
TIMEOUT_VERSION_SECONDS = 10
MAX_BYTES_VERSION = 8 * 1024
TIMEOUT_STATUS_SECONDS = 10
MAX_BYTES_STATUS = 64 * 1024
TIMEOUT_MODELS_SECONDS = 25
MAX_BYTES_MODELS = 256 * 1024
TIMEOUT_LOGIN_PHONE_SECONDS = 25
MAX_BYTES_LOGIN = 64 * 1024
TIMEOUT_LOGIN_WEB_SECONDS = 300
TIMEOUT_LOGOUT_SECONDS = 20
CODE_TTL_SECONDS = 300
INSTALL_HARD_TIMEOUT_SECONDS = 1200
LOGIN_HARD_TIMEOUT_SECONDS = 360
DOWNLOAD_TIMEOUT_SECONDS = 900

_STATE_ACTIVE = "active"
_STATE_DELETING = "deleting"
_NON_TERMINAL_LOGIN_STATES = frozenset(
    {"starting", "code_sent", "captcha_required", "verifying", "waiting_browser"}
)
_LOGIN_STATE_KEYS = (
    "profile_id",
    "mode",
    "state",
    "job_id",
    "actor_hash",
    "captcha_required",
    "code_sent",
    "code_expires_at",
    "logged_in",
    "result_unknown",
    "error_code",
    "message",
    "created_at",
    "updated_at",
    "last_checked_at",
)


# ---------------------------------------------------------------------------
# 通用小工具
# ---------------------------------------------------------------------------


def _now_iso() -> str:
    from datetime import UTC, datetime

    return (
        datetime.now(UTC)
        .isoformat(timespec="seconds")
        .replace("+00:00", "Z")
    )


def _iso_after(seconds: float) -> str:
    from datetime import UTC, datetime, timedelta

    moment = datetime.now(UTC) + timedelta(seconds=seconds)
    return moment.isoformat(timespec="seconds").replace("+00:00", "Z")


def _parse_iso_epoch(value: Any) -> float | None:
    if not isinstance(value, str) or not value.strip():
        return None
    from datetime import UTC, datetime

    text = value.strip()
    if text.endswith("Z"):
        text = text[:-1] + "+00:00"
    try:
        parsed = datetime.fromisoformat(text)
    except ValueError:
        return None
    if parsed.tzinfo is None:
        parsed = parsed.replace(tzinfo=UTC)
    return parsed.timestamp()


def _strip_ansi(text: str) -> str:
    return _ANSI_PATTERN.sub("", text or "")


def _is_link(path: Path) -> bool:
    try:
        info = path.lstat()
    except FileNotFoundError:
        return False
    except OSError:
        return True
    return stat.S_ISLNK(info.st_mode) or bool(
        getattr(info, "st_file_attributes", 0)
        & getattr(stat, "FILE_ATTRIBUTE_REPARSE_POINT", 0)
    )


def _terminate_owned(process: subprocess.Popen) -> None:
    """只终止本模块持有的 Popen 进程（Windows/POSIX 连同自有子进程树）并回收。"""
    if os.name == "nt" and process.poll() is None and process.pid:
        with contextlib.suppress(OSError, subprocess.SubprocessError):
            subprocess.run(  # noqa: S603  # 仅以参数列表调用受控本地工具，不启用 shell 解析
                ["taskkill", "/T", "/F", "/PID", str(process.pid)],  # noqa: S607  # 调用系统 PATH 中的受控本地工具，不启用 shell 解析
                stdin=subprocess.DEVNULL,
                stdout=subprocess.DEVNULL,
                stderr=subprocess.DEVNULL,
                timeout=3.0,
                shell=False,
                creationflags=getattr(subprocess, "CREATE_NO_WINDOW", 0),
                check=False,
            )
    elif os.name != "nt" and process.poll() is None and process.pid:
        killpg = getattr(os, "killpg", None)
        getpgid = getattr(os, "getpgid", None)
        if callable(killpg) and callable(getpgid):
            with contextlib.suppress(OSError, ProcessLookupError):
                pgid = getpgid(process.pid)
                if pgid == process.pid:
                    killpg(pgid, signal.SIGTERM)
    try:
        if process.poll() is None:
            process.terminate()
    except (OSError, ProcessLookupError):
        pass
    try:
        process.wait(timeout=1.0)
        return
    except (subprocess.TimeoutExpired, OSError):
        pass
    if os.name != "nt" and process.poll() is None and process.pid:
        killpg = getattr(os, "killpg", None)
        getpgid = getattr(os, "getpgid", None)
        sigkill = getattr(signal, "SIGKILL", None)
        if callable(killpg) and callable(getpgid) and sigkill is not None:
            with contextlib.suppress(OSError, ProcessLookupError):
                pgid = getpgid(process.pid)
                if pgid == process.pid:
                    killpg(pgid, sigkill)
    try:
        if process.poll() is None:
            process.kill()
    except (OSError, ProcessLookupError):
        pass
    with contextlib.suppress(subprocess.TimeoutExpired, OSError):
        process.wait(timeout=2.0)


def _data_root() -> Path:
    return storage.data_root()


def _path_chain_safe(root: Path, target: Path) -> bool:
    try:
        if _is_link(root) or not root.exists():
            return False
        resolved_root = root.resolve()
        if not target.resolve().is_relative_to(resolved_root):
            return False
        try:
            parts = target.relative_to(root).parts
        except ValueError:
            return False
        current = root
        for part in parts:
            current = current / part
            if _is_link(current):
                return False
        return True
    except OSError:
        return False


def _ensure_within_root(root: Path, parts: tuple[str, ...]) -> Path:
    if _is_link(root):
        raise OSError("受控目录包含链接")
    if not root.exists():
        root.mkdir(parents=True, exist_ok=True)
    if _is_link(root):
        raise OSError("受控目录包含链接")
    resolved_root = root.resolve()
    current = root
    for part in parts:
        if not part or part in {".", ".."} or "/" in part or "\\" in part or ":" in part:
            raise OSError("受控目录名不合法")
        current = current / part
        if _is_link(current):
            raise OSError("受控目录包含链接")
        if current.exists():
            if not current.is_dir():
                raise OSError("受控目录路径冲突")
        else:
            current.mkdir(mode=0o700)
        if _is_link(current):
            raise OSError("受控目录包含链接")
        if not current.resolve().is_relative_to(resolved_root):
            raise OSError("受控目录越界")
    return current


# ---------------------------------------------------------------------------
# 受控清单、平台与可执行文件解析
# ---------------------------------------------------------------------------


def _platform_descriptor() -> tuple[str, str] | None:
    machine = platform.machine().lower()
    if sys.platform == "win32":
        return ("win32", "amd64") if machine in {"amd64", "x86_64"} else None
    if sys.platform.startswith("linux"):
        return ("linux", "x64") if machine in {"x86_64", "amd64"} else None
    return None


def _manifest_entry() -> dict[str, Any] | None:
    key = _platform_descriptor()
    if key is None:
        return None
    entry = _MANIFEST.get(key)
    return dict(entry) if entry else None


def _platform_label() -> str:
    key = _platform_descriptor()
    return f"{key[0]}/{key[1]}" if key else "unsupported"


def _manual_install_message() -> str:
    return (
        "当前平台不支持 libtv 自动安装，请按 LibTV 官方指引手动安装 1.2.2，"
        "并确保 libtv 位于 PATH 或用户主目录 ~/.libtv 下"
    )


def _exe_name() -> str:
    return "libtv.exe" if os.name == "nt" else "libtv"


def _libtv_tools_root() -> Path:
    return _data_root() / "cli_tools" / PROVIDER


def _managed_root() -> Path:
    return _libtv_tools_root() / VERSION


def _ensure_libtv_tools_dir() -> Path:
    try:
        return _ensure_within_root(_data_root(), ("cli_tools", PROVIDER))
    except OSError as exc:
        raise CleanroomException(
            409, "CLI_PATH_UNSAFE", "libtv 安装目录不安全，已拒绝操作"
        ) from exc


def _checked_managed_path(root: Path, parts: list[str]) -> Path | None:
    current = root
    for part in parts:
        current = current / part
        if _is_link(current):
            return None
    try:
        if not current.resolve().is_relative_to(root.resolve()):
            return None
    except OSError:
        return None
    return current


def _verify_zip_parts(raw_name: str) -> list[str] | None:
    if (
        not raw_name
        or "\x00" in raw_name
        or "\\" in raw_name
        or raw_name.startswith("/")
        or ":" in raw_name
    ):
        return None
    trimmed = raw_name.rstrip("/")
    parts = trimmed.split("/")
    if (
        not trimmed
        or len(parts) > MAX_ARCHIVE_DEPTH
        or any(part in {"", ".", ".."} for part in parts)
    ):
        return None
    return parts


def _find_zip_exe(archive: zipfile.ZipFile) -> tuple[str, list[str]] | None:
    preferred = _exe_name()
    candidates: list[tuple[int, int, str, list[str]]] = []
    for info in archive.infolist():
        if info.is_dir():
            continue
        parts = _verify_zip_parts(info.filename)
        if parts is None:
            return None
        base = parts[-1].lower()
        if base not in _EXECUTABLE_NAMES:
            continue
        rank = 0 if base == preferred.lower() else 1
        candidates.append((len(parts), rank, info.filename, parts))
    if not candidates:
        return None
    candidates.sort(key=lambda item: (item[0], item[1], item[2]))
    chosen = candidates[0]
    return chosen[2], chosen[3]


def _verify_managed_root(root: Path, package: Path, entry: dict[str, Any]) -> str | None:
    """核验受控根目录：链接逐级拒绝、package.zip 字节数/SHA-256、逐文件 SHA-256。"""
    try:
        data_root = _data_root()
        if not _path_chain_safe(data_root, root):
            return None
        if not root.is_dir() or _is_link(root):
            return None
        if not root.resolve().is_relative_to(data_root.resolve()):
            return None
        if _is_link(package) or not package.is_file():
            return None
        if package.stat().st_size != int(entry["size"]):
            return None
        with package.open("rb") as handle:
            if hashlib.file_digest(handle, "sha256").hexdigest() != entry["sha256"]:
                return None
        with zipfile.ZipFile(package) as archive:
            chosen = _find_zip_exe(archive)
            if chosen is None:
                return None
            infos = archive.infolist()
            if len(infos) > MAX_ARCHIVE_MEMBERS:
                return None
            total_bytes = 0
            expected_files: set[str] = set()
            for info in infos:
                parts = _verify_zip_parts(info.filename)
                if parts is None:
                    return None
                if info.flag_bits & 0x1:
                    return None
                mode = info.external_attr >> 16
                if stat.S_ISLNK(mode):
                    return None
                file_type = stat.S_IFMT(mode)
                if file_type not in {0, stat.S_IFREG, stat.S_IFDIR}:
                    return None
                path = _checked_managed_path(root, parts)
                if path is None:
                    return None
                is_dir = info.is_dir() or stat.S_ISDIR(mode)
                if is_dir:
                    if info.file_size:
                        return None
                    continue
                expected_files.add("/".join(parts))
                total_bytes += info.file_size
                if total_bytes > MAX_ARCHIVE_TOTAL_BYTES:
                    return None
                if _is_link(path) or not path.is_file():
                    return None
                with archive.open(info) as source, path.open("rb") as installed:
                    if (
                        hashlib.file_digest(source, "sha256").digest()
                        != hashlib.file_digest(installed, "sha256").digest()
                    ):
                        return None
            # 拒绝受控目录中多出的未知文件或链接；仅允许根目录 package.zip
            for current, dirnames, filenames in os.walk(root, followlinks=False):
                current_path = Path(current)
                if _is_link(current_path):
                    return None
                for name in dirnames:
                    if _is_link(current_path / name):
                        return None
                for name in filenames:
                    candidate = current_path / name
                    if _is_link(candidate) or not candidate.is_file():
                        return None
                    relative = candidate.relative_to(root).as_posix()
                    if relative == "package.zip":
                        continue
                    if relative not in expected_files:
                        return None
            exe_parts = chosen[1]
            exe_path = root.joinpath(*exe_parts)
            if _is_link(exe_path) or not exe_path.is_file():
                return None
            if not exe_path.resolve().is_relative_to(data_root.resolve()):
                return None
            return str(exe_path)
    except (OSError, ValueError, KeyError, zipfile.BadZipFile):
        return None


def managed_installed_path() -> str | None:
    """仅返回通过完整清单复核的受控安装可执行文件路径；任一校验不符返回 None。"""
    entry = _manifest_entry()
    if entry is None:
        return None
    try:
        root = _managed_root()
        package = root / "package.zip"
        return _verify_managed_root(root, package, entry)
    except (OSError, CleanroomException, ValueError):
        return None


def _test_mode_active() -> bool:
    return bool(os.environ.get("PYTEST_CURRENT_TEST")) or os.environ.get("GW_TEST_MODE") == "1"


_ORIGINAL_PATH_HOME = Path.home
_ORIGINAL_HOME_VALUE = Path.home()


def _host_user_home() -> Path:
    return Path.home()


_ORIGINAL_HOST_USER_HOME = _host_user_home


def _host_home_overridden() -> bool:
    # 用例显式 patch Path.home / _host_user_home / 用户主目录环境变量时视为已隔离目录
    if _host_user_home is not _ORIGINAL_HOST_USER_HOME or Path.home is not _ORIGINAL_PATH_HOME:
        return True
    try:
        return _host_user_home() != _ORIGINAL_HOME_VALUE
    except OSError:
        return False


def _user_home_libtv_executable(user_home: Path | str | None = None) -> str | None:
    if user_home is None:
        if _test_mode_active() and not _host_home_overridden():
            return None
        home = _host_user_home()
    else:
        home = Path(user_home)
    try:
        libtv_dir = home / ".libtv"
        if _is_link(libtv_dir):
            return None
        candidate = libtv_dir / _exe_name()
        if _is_link(candidate) or not candidate.is_file():
            return None
        return str(candidate)
    except OSError:
        return None


def _resolve_executable_with_kind(
    user_home: Path | str | None = None,
) -> tuple[str | None, str]:
    """解析顺序：受控安装 -> PATH -> 用户主目录 ~/.libtv（测试态隔离宿主）。"""
    managed = managed_installed_path()
    if managed:
        return managed, "managed"
    which = shutil.which("libtv")
    if which:
        return which, "path"
    user_exe = _user_home_libtv_executable(user_home)
    if user_exe:
        return user_exe, "user_home"
    return None, "none"


def resolve_executable(user_home: Path | str | None = None) -> str | None:
    """解析顺序：受控安装 -> PATH -> 用户主目录 ~/.libtv（测试态隔离宿主）。"""
    executable, _kind = _resolve_executable_with_kind(user_home)
    return executable


def _require_executable() -> str:
    executable = resolve_executable()
    if not executable:
        raise CleanroomException(
            503, "CLI_NOT_INSTALLED", "未发现可用的 libtv，请先安装或检测现有安装"
        )
    return executable


# ---------------------------------------------------------------------------
# 环境隔离与档案解析
# ---------------------------------------------------------------------------


_WINDOWS_ENV_WHITELIST = (
    "SystemRoot",
    "WINDIR",
    "COMSPEC",
    "PATHEXT",
    "TEMP",
    "TMP",
    "SystemDrive",
    "PATH",
    "NUMBER_OF_PROCESSORS",
    "PROCESSOR_ARCHITECTURE",
    "OS",
)
_POSIX_ENV_WHITELIST = ("PATH", "LANG", "LC_ALL", "LC_CTYPE", "TZ", "TMPDIR", "SHELL")
_FORBIDDEN_ENV_KEYS = frozenset({"LIBTV_TOKEN", "LIBTV_CLI_VERSION"})


def _base_env() -> dict[str, str]:
    keys = _WINDOWS_ENV_WHITELIST if os.name == "nt" else _POSIX_ENV_WHITELIST
    env = {key: os.environ[key] for key in keys if key in os.environ}
    for key in list(env):
        if key.upper() in _FORBIDDEN_ENV_KEYS:
            env.pop(key, None)
    return env


def _profile_record(profile_id: str) -> dict[str, Any]:
    pid = cli_profiles.validate_profile_id(profile_id)
    metadata = cli_profiles.read_metadata(PROVIDER)
    for item in metadata["profiles"]:
        if item["profile_id"] == pid:
            if item["status"] == _STATE_DELETING:
                raise CleanroomException(409, "CLI_PROFILE_DELETING", "CLI 档案正在删除中")
            return item
    if pid == cli_profiles.DEFAULT_PROFILE_ID:
        now = _now_iso()
        return {
            "profile_id": pid,
            "label": "默认账户",
            "kind": "default",
            "status": _STATE_ACTIVE,
            "created_at": now,
            "updated_at": now,
            "last_status": None,
            "last_checked_at": None,
            "masked_account": None,
        }
    raise CleanroomException(404, "CLI_PROFILE_NOT_FOUND", "CLI 档案不存在或已被删除")


def _resolve_profile(profile: str | dict[str, Any]) -> dict[str, Any]:
    if isinstance(profile, dict):
        raw_id = profile.get("profile_id")
        record = _profile_record(str(raw_id or ""))
    else:
        record = _profile_record(str(profile))
    pid = record["profile_id"]
    if pid == cli_profiles.DEFAULT_PROFILE_ID:
        return {
            "profile_id": pid,
            "home": _host_user_home(),
            "workspace": cli_profiles.ensure_default_workspace(PROVIDER),
            "read_only": True,
            "record": record,
        }
    home, workspace = cli_profiles.ensure_managed_profile_dirs(PROVIDER, pid)
    return {
        "profile_id": pid,
        "home": home,
        "workspace": workspace,
        "read_only": False,
        "record": record,
    }


def resolve_profile_paths(profile: str | dict[str, Any]) -> dict[str, Any]:
    """解析档案的隔离 home/workspace（default 复用真实主目录，仅隔离 cwd）。"""
    return _resolve_profile(profile)


def build_libtv_env(profile: str | dict[str, Any]) -> dict[str, str]:
    """最小白名单子进程环境：注入档案 HOME/USERPROFILE，显式剔除 LIBTV_* 敏感项。"""
    paths = _resolve_profile(profile)
    env = _base_env()
    home = str(paths["home"])
    env["HOME"] = home
    env["USERPROFILE"] = home
    for key in list(env):
        if key.upper() in _FORBIDDEN_ENV_KEYS:
            env.pop(key, None)
    return env


def build_libtv_cwd(
    profile: str | dict[str, Any], *, project_id: str | None = None
) -> Path:
    """返回目标档案（或「档案 × 项目」）隔离的 cwd。"""
    resolved = _resolve_profile(profile)
    if project_id is not None:
        return cli_profiles.ensure_project_workspace(
            PROVIDER, resolved["profile_id"], project_id
        )
    return Path(resolved["workspace"])


# ---------------------------------------------------------------------------
# 受控子进程执行与输出边界
# ---------------------------------------------------------------------------


def _popen_options(
    env: dict[str, str],
    cwd: Path,
    *,
    separate_stderr: bool = False,
    posix_process_group: bool = False,
) -> dict[str, Any]:
    options: dict[str, Any] = {
        "stdin": subprocess.DEVNULL,
        "stdout": subprocess.PIPE,
        "stderr": subprocess.PIPE if separate_stderr else subprocess.STDOUT,
        "shell": False,
        "bufsize": 0,
        "close_fds": True,
        "env": env,
        "cwd": str(cwd),
    }
    if os.name == "nt":
        options["creationflags"] = getattr(subprocess, "CREATE_NO_WINDOW", 0)
    elif posix_process_group:
        options["start_new_session"] = True
    return options


def _run_limited_process(
    process: subprocess.Popen,
    *,
    timeout_seconds: float,
    max_bytes: int,
    cancel_event: threading.Event | None = None,
    shutdown_event: threading.Event | None = None,
    lease: cli_profiles.LockLease | None = None,
    on_output: Any = None,
) -> tuple[int | None, bytes, str | None]:
    """有界读取子进程输出并支持取消/关停/心跳；超限或取消时主动回收进程。"""
    output = bytearray()
    output_lock = threading.Lock()
    stopped = threading.Event()
    overflow = threading.Event()
    read_failed = threading.Event()

    def drain() -> None:
        try:
            stream = process.stdout
            if stream is None:
                read_failed.set()
                return
            while not stopped.is_set():
                with output_lock:
                    remaining = max_bytes - len(output)
                chunk = stream.read(min(4096, max(1, remaining + 1)))
                if not chunk:
                    break
                with output_lock:
                    if len(output) + len(chunk) > max_bytes:
                        overflow.set()
                        break
                    output.extend(chunk)
                    snapshot = bytes(output)
                if on_output is not None:
                    with contextlib.suppress(Exception):
                        on_output(snapshot)
        except (OSError, ValueError):
            if not stopped.is_set():
                read_failed.set()

    reader = threading.Thread(target=drain, name="gw-libtv-output-reader", daemon=True)
    reader.start()
    deadline = time.monotonic() + max(0.0, float(timeout_seconds))
    last_beat = time.monotonic()
    reason: str | None = None
    returncode: int | None = None
    while True:
        if overflow.is_set():
            reason = "output_limit"
            break
        if read_failed.is_set():
            reason = "read_failed"
            break
        if cancel_event is not None and cancel_event.is_set():
            reason = "cancelled"
            break
        if shutdown_event is not None and shutdown_event.is_set():
            reason = "shutdown"
            break
        remaining = deadline - time.monotonic()
        if remaining <= 0:
            reason = "timeout"
            break
        if lease is not None and time.monotonic() - last_beat >= 5.0:
            last_beat = time.monotonic()
            with contextlib.suppress(Exception):
                lease.heartbeat()
        try:
            returncode = process.wait(timeout=min(0.05, remaining))
            break
        except subprocess.TimeoutExpired:
            continue
        except OSError:
            reason = "wait_failed"
            break

    if reason is None and cancel_event is not None and cancel_event.is_set():
        reason = "cancelled"
    elif reason is None and shutdown_event is not None and shutdown_event.is_set():
        reason = "shutdown"

    if reason is not None:
        _terminate_owned(process)
        stopped.set()
        reader.join(timeout=0.3)
        if reader.is_alive() and process.stdout is not None:
            with contextlib.suppress(OSError, ValueError):
                process.stdout.close()
        reader.join(timeout=0.2)
    else:
        # 正常退出先等读取线程排空到 EOF，避免丢失快速子进程的最后输出
        reader.join(timeout=1.0)
        if reader.is_alive():
            stopped.set()
            if process.stdout is not None:
                with contextlib.suppress(OSError, ValueError):
                    process.stdout.close()
        reader.join(timeout=0.2)
        try:
            returncode = process.wait(timeout=0)
        except (subprocess.TimeoutExpired, OSError):
            _terminate_owned(process)
            reason = "wait_failed"
    if reader.is_alive() and process.stdout is not None:
        stopped.set()
        with contextlib.suppress(OSError, ValueError):
            process.stdout.close()
        reader.join(timeout=0.2)
    if reason is None and overflow.is_set():
        reason = "output_limit"
    if reason is None and read_failed.is_set():
        reason = "read_failed"
    with output_lock:
        safe_output = bytes(output) if reason is None else b""
        output.clear()
    return returncode, safe_output, reason


def _run_limited_process_split(
    process: subprocess.Popen,
    *,
    timeout_seconds: float,
    max_bytes: int,
    max_stderr_bytes: int = 64 * 1024,
    cancel_event: threading.Event | None = None,
    shutdown_event: threading.Event | None = None,
    lease: cli_profiles.LockLease | None = None,
) -> tuple[int | None, bytes, bytes, str | None]:
    """双管分流有界读取：stderr 超限仅截断不丢弃有效 stdout JSON。"""
    stdout_buf = bytearray()
    stderr_buf = bytearray()
    stdout_lock = threading.Lock()
    stderr_lock = threading.Lock()
    stopped = threading.Event()
    stdout_overflow = threading.Event()
    read_failed = threading.Event()

    def drain_stdout() -> None:
        try:
            stream = process.stdout
            if stream is None:
                read_failed.set()
                return
            while not stopped.is_set():
                with stdout_lock:
                    remaining = max_bytes - len(stdout_buf)
                chunk = stream.read(min(4096, max(1, remaining + 1)))
                if not chunk:
                    break
                with stdout_lock:
                    if len(stdout_buf) + len(chunk) > max_bytes:
                        stdout_overflow.set()
                        break
                    stdout_buf.extend(chunk)
        except (OSError, ValueError):
            if not stopped.is_set():
                read_failed.set()

    def drain_stderr() -> None:
        try:
            stream = process.stderr
            if stream is None:
                return
            while not stopped.is_set():
                chunk = stream.read(4096)
                if not chunk:
                    break
                with stderr_lock:
                    room = max_stderr_bytes - len(stderr_buf)
                    if room > 0:
                        stderr_buf.extend(chunk[:room])
        except (OSError, ValueError):
            pass

    t_out = threading.Thread(target=drain_stdout, name="gw-libtv-stdout-reader", daemon=True)
    t_err = threading.Thread(target=drain_stderr, name="gw-libtv-stderr-reader", daemon=True)
    t_out.start()
    t_err.start()
    deadline = time.monotonic() + max(0.0, float(timeout_seconds))
    last_beat = time.monotonic()
    reason: str | None = None
    returncode: int | None = None
    while True:
        if stdout_overflow.is_set():
            reason = "output_limit"
            break
        if read_failed.is_set():
            reason = "read_failed"
            break
        if cancel_event is not None and cancel_event.is_set():
            reason = "cancelled"
            break
        if shutdown_event is not None and shutdown_event.is_set():
            reason = "shutdown"
            break
        remaining = deadline - time.monotonic()
        if remaining <= 0:
            reason = "timeout"
            break
        if lease is not None and time.monotonic() - last_beat >= 5.0:
            last_beat = time.monotonic()
            with contextlib.suppress(Exception):
                lease.heartbeat()
        try:
            returncode = process.wait(timeout=min(0.05, remaining))
            break
        except subprocess.TimeoutExpired:
            continue
        except OSError:
            reason = "wait_failed"
            break

    if reason is None and cancel_event is not None and cancel_event.is_set():
        reason = "cancelled"
    elif reason is None and shutdown_event is not None and shutdown_event.is_set():
        reason = "shutdown"

    if reason is not None:
        _terminate_owned(process)
        stopped.set()
        for t in (t_out, t_err):
            t.join(timeout=0.3)
        for stream in (process.stdout, process.stderr):
            if stream is not None:
                with contextlib.suppress(OSError, ValueError):
                    stream.close()
        for t in (t_out, t_err):
            t.join(timeout=0.2)
    else:
        for t in (t_out, t_err):
            t.join(timeout=1.0)
        if t_out.is_alive() or t_err.is_alive():
            stopped.set()
            for stream in (process.stdout, process.stderr):
                if stream is not None:
                    with contextlib.suppress(OSError, ValueError):
                        stream.close()
        for t in (t_out, t_err):
            t.join(timeout=0.2)
        try:
            returncode = process.wait(timeout=0)
        except (subprocess.TimeoutExpired, OSError):
            _terminate_owned(process)
            reason = "wait_failed"
    if reason is None and stdout_overflow.is_set():
        reason = "output_limit"
    if reason is None and read_failed.is_set():
        reason = "read_failed"
    with stdout_lock:
        safe_stdout = bytes(stdout_buf) if reason is None else b""
        stdout_buf.clear()
    with stderr_lock:
        safe_stderr = bytes(stderr_buf)
        stderr_buf.clear()
    return returncode, safe_stdout, safe_stderr, reason


def _run_profile_command(
    profile_id: str,
    argv: tuple[str, ...],
    *,
    timeout_seconds: float,
    max_bytes: int,
    executable: str | None = None,
    lease: cli_profiles.LockLease | None = None,
    cancel_event: threading.Event | None = None,
    shutdown_event: threading.Event | None = None,
    on_output: Any = None,
    cwd_override: Path | None = None,
    separate_stderr: bool = False,
    posix_process_group: bool = False,
    max_stderr_bytes: int = 64 * 1024,
    on_process_start: Any = None,
) -> dict[str, Any]:
    exe = executable or _require_executable()
    env = build_libtv_env(profile_id)
    cwd = cwd_override if cwd_override is not None else build_libtv_cwd(profile_id)
    try:
        process = subprocess.Popen(  # noqa: S603  # 仅以参数列表调用受控本地工具，不启用 shell 解析
            [exe, *argv],
            **_popen_options(
                env,
                cwd,
                separate_stderr=separate_stderr,
                posix_process_group=posix_process_group,
            ),
        )
    except OSError as exc:
        raise CleanroomException(
            503, "CLI_START_FAILED", "libtv 进程无法启动，未回显本机输出"
        ) from exc
    if on_process_start is not None:
        with contextlib.suppress(Exception):
            on_process_start(process)
    if separate_stderr:
        returncode, output, stderr_bytes, reason = _run_limited_process_split(
            process,
            timeout_seconds=timeout_seconds,
            max_bytes=max_bytes,
            max_stderr_bytes=max_stderr_bytes,
            cancel_event=cancel_event,
            shutdown_event=shutdown_event,
            lease=lease,
        )
        return {
            "returncode": returncode,
            "output": output,
            "stderr": stderr_bytes,
            "reason": reason,
        }
    returncode, output, reason = _run_limited_process(
        process,
        timeout_seconds=timeout_seconds,
        max_bytes=max_bytes,
        cancel_event=cancel_event,
        shutdown_event=shutdown_event,
        lease=lease,
        on_output=on_output,
    )
    return {"returncode": returncode, "output": output, "reason": reason}


def _probe_version_executable(
    executable: str,
    *,
    env: dict[str, str] | None = None,
    cwd: Path | None = None,
) -> str | None:
    try:
        process = subprocess.Popen(  # noqa: S603  # 仅以参数列表调用受控本地工具，不启用 shell 解析
            [executable, "--version"],
            **_popen_options(env if env is not None else _base_env(), cwd or Path(tempfile.gettempdir())),
        )
    except OSError:
        return None
    returncode, output, reason = _run_limited_process(
        process,
        timeout_seconds=TIMEOUT_VERSION_SECONDS,
        max_bytes=MAX_BYTES_VERSION,
    )
    if reason is not None or returncode != 0:
        return None
    return _parse_version_text(output.decode("utf-8", errors="replace"))


def _parse_version_text(text: str) -> str | None:
    match = _VERSION_PATTERN.search(_strip_ansi(text))
    if not match:
        return None
    major, minor, patch = match.group(1), match.group(2), match.group(3) or "0"
    return f"{int(major)}.{int(minor)}.{int(patch)}"


def _version_tuple(value: str) -> tuple[int, int, int] | None:
    match = re.fullmatch(r"(\d+)\.(\d+)\.(\d+)", str(value or "").strip())
    if not match:
        return None
    return int(match.group(1)), int(match.group(2)), int(match.group(3))


def probe_version(profile_id: str = cli_profiles.DEFAULT_PROFILE_ID) -> dict[str, Any]:
    """只读探测 libtv 版本；失败不伪造版本。"""
    executable = resolve_executable()
    if not executable:
        return {"provider": PROVIDER, "installed": False, "state": "not_installed", "version": None}
    try:
        result = _run_profile_command(
            profile_id,
            ("--version",),
            timeout_seconds=TIMEOUT_VERSION_SECONDS,
            max_bytes=MAX_BYTES_VERSION,
            executable=executable,
        )
    except CleanroomException:
        return {"provider": PROVIDER, "installed": True, "state": "failed", "version": None}
    if result["reason"] is not None or result["returncode"] != 0:
        return {"provider": PROVIDER, "installed": True, "state": "failed", "version": None}
    version = _parse_version_text(result["output"].decode("utf-8", errors="replace"))
    return {
        "provider": PROVIDER,
        "installed": True,
        "state": "ready" if version else "failed",
        "version": version,
    }


# ---------------------------------------------------------------------------
# 状态解析（libtv status）
# ---------------------------------------------------------------------------


def _load_json_payload(text: str) -> Any:
    cleaned = _strip_ansi(str(text or "")).strip()
    if not cleaned:
        return None
    try:
        return json.loads(cleaned)
    except (TypeError, ValueError):
        pass
    start = cleaned.find("{")
    end = cleaned.rfind("}")
    if start != -1 and end > start:
        try:
            return json.loads(cleaned[start : end + 1])
        except (TypeError, ValueError):
            return None
    start = cleaned.find("[")
    end = cleaned.rfind("]")
    if start != -1 and end > start:
        try:
            return json.loads(cleaned[start : end + 1])
        except (TypeError, ValueError):
            return None
    return None


def _coerce_bool(value: Any) -> bool | None:
    if isinstance(value, bool):
        return value
    if isinstance(value, str):
        lowered = value.strip().lower()
        if lowered in {"true", "1", "yes"}:
            return True
        if lowered in {"false", "0", "no"}:
            return False
        return None
    if isinstance(value, int) and value in {0, 1}:
        return bool(value)
    return None


def _find_key_recursive(payload: Any, keys: frozenset[str]) -> Any:
    if isinstance(payload, dict):
        for key, value in payload.items():
            if str(key).lower() in keys:
                return value
        for value in payload.values():
            found = _find_key_recursive(value, keys)
            if found is not None:
                return found
    elif isinstance(payload, list):
        for item in payload:
            found = _find_key_recursive(item, keys)
            if found is not None:
                return found
    return None


def _parse_logged_in(text: str) -> bool | None:
    payload = _load_json_payload(text)
    if payload is not None:
        value = _find_key_recursive(payload, frozenset({"loggedin", "logged_in", "isloggedin"}))
        coerced = _coerce_bool(value)
        if coerced is not None:
            return coerced
    cleaned = _strip_ansi(str(text or ""))
    match = re.search(r'(?i)"?logged_?in"?\s*[:=]\s*"?\s*(true|false)', cleaned)
    if match:
        return match.group(1).lower() == "true"
    return None


def _masked_account_from_status(text: str) -> str | None:
    payload = _load_json_payload(text)
    if payload is None:
        return None
    value = _find_key_recursive(
        payload, frozenset({"account", "email", "phone", "mobile", "username"})
    )
    if isinstance(value, (str, int)):
        return cli_profiles.mask_account(str(value))
    return None


def _token_source_from_status(text: str) -> str | None:
    payload = _load_json_payload(text)
    if payload is None:
        return None
    value = _find_key_recursive(
        payload, frozenset({"tokensource", "token_source"})
    )
    if not isinstance(value, str):
        return None
    cleaned = value.strip()
    if not cleaned or len(cleaned) > 64 or not all(ch.isalnum() or ch in {"_", "-", "."} for ch in cleaned):
        return None
    return cleaned


def _probe_login_status(
    profile_id: str,
    *,
    executable: str | None = None,
    timeout_seconds: float | None = None,
) -> dict[str, Any]:
    effective_timeout = (
        TIMEOUT_STATUS_SECONDS
        if timeout_seconds is None
        else max(0.5, float(timeout_seconds))
    )
    try:
        result = _run_profile_command(
            profile_id,
            ("status",),
            timeout_seconds=effective_timeout,
            max_bytes=MAX_BYTES_STATUS,
            executable=executable,
        )
    except CleanroomException as exc:
        return {
            "logged_in": None,
            "state": "failed",
            "error_code": exc.code,
            "masked_account": None,
            "token_source": None,
        }
    if result["reason"] is not None:
        return {
            "logged_in": None,
            "state": "unknown",
            "error_code": "CLI_COMMAND_TIMEOUT"
            if result["reason"] == "timeout"
            else "CLI_OUTPUT_LIMIT_EXCEEDED",
            "masked_account": None,
            "token_source": None,
        }
    if result["returncode"] != 0:
        return {
            "logged_in": None,
            "state": "failed",
            "error_code": "CLI_COMMAND_FAILED",
            "masked_account": None,
            "token_source": None,
        }
    text = result["output"].decode("utf-8", errors="replace")
    logged_in = _parse_logged_in(text)
    if logged_in is None:
        return {
            "logged_in": None,
            "state": "unknown",
            "error_code": None,
            "masked_account": None,
            "token_source": _token_source_from_status(text),
        }
    return {
        "logged_in": logged_in,
        "state": "observed",
        "error_code": None,
        "masked_account": _masked_account_from_status(text),
        "token_source": _token_source_from_status(text),
    }


def probe_login_status(
    profile_id: str = cli_profiles.DEFAULT_PROFILE_ID,
    *,
    timeout_seconds: float | None = None,
) -> dict[str, Any]:
    """只读执行固定 `libtv status`，仅返回 loggedIn 观察结果与脱敏账号。"""
    pid = cli_profiles.validate_profile_id(profile_id)
    executable = resolve_executable()
    if not executable:
        return {
            "provider": PROVIDER,
            "logged_in": None,
            "state": "failed",
            "error_code": "CLI_NOT_INSTALLED",
            "masked_account": None,
        }
    observation = _probe_login_status(
        pid, executable=executable, timeout_seconds=timeout_seconds
    )
    result: dict[str, Any] = {
        "provider": PROVIDER,
        "logged_in": observation["logged_in"],
        "state": observation["state"],
        "error_code": observation["error_code"],
    }
    if observation.get("masked_account") is not None:
        result["masked_account"] = observation["masked_account"]
    return result


def probe_status(profile_id: str = cli_profiles.DEFAULT_PROFILE_ID) -> dict[str, Any]:
    """兼容别名：返回带 provider 的只读登录状态观察。"""
    return probe_login_status(profile_id)


# ---------------------------------------------------------------------------
# 安装/升级状态机（L1 锁 + install_state.json）
# ---------------------------------------------------------------------------


_install_control_lock = threading.Lock()
_install_thread: threading.Thread | None = None
_install_cancel_event: threading.Event | None = None
_install_done_event = threading.Event()
_install_done_event.set()


def _install_state_path() -> Path:
    return _libtv_tools_root() / "install_state.json"


def _default_install_state() -> dict[str, Any]:
    supported = _manifest_entry() is not None
    return {
        "provider": PROVIDER,
        "version": VERSION,
        "platform": _platform_label(),
        "supported": supported,
        "state": "idle",
        "message": "尚未安装" if supported else _manual_install_message(),
        "progress": None,
        "updated_at": None,
    }


def _read_install_state() -> dict[str, Any]:
    base = _default_install_state()
    try:
        path = _install_state_path()
        if _is_link(path) or not path.is_file():
            return base
        payload = json.loads(path.read_text(encoding="utf-8"))
    except (OSError, ValueError, CleanroomException):
        return base
    if not isinstance(payload, dict):
        return base
    state_name = payload.get("state")
    if state_name not in {"idle", "running", "done", "failed", "cancelled", "interrupted"}:
        state_name = "idle"
    message = payload.get("message")
    if not isinstance(message, str) or not message:
        message = base["message"]
    message = "".join(ch for ch in message if ch.isprintable())[:200]
    progress = payload.get("progress")
    if not isinstance(progress, dict):
        progress = None
    return {
        **base,
        "state": state_name,
        "message": message,
        "progress": progress,
        "updated_at": payload.get("updated_at") if isinstance(payload.get("updated_at"), str) else None,
    }


def _write_install_state(state: dict[str, Any]) -> None:
    root = _ensure_libtv_tools_dir()
    path = root / "install_state.json"
    if _is_link(path):
        raise CleanroomException(409, "CLI_PATH_UNSAFE", "libtv 安装状态路径不安全")
    cleaned = {
        **_default_install_state(),
        "state": state.get("state", "idle"),
        "message": str(state.get("message") or "")[:200],
        "progress": state.get("progress") if isinstance(state.get("progress"), dict) else None,
        "updated_at": state.get("updated_at") or _now_iso(),
    }
    temporary = path.with_name(f"install_state.{secrets.token_hex(4)}.tmp")
    try:
        with temporary.open("x", encoding="utf-8", newline="\n") as handle:
            json.dump(cleaned, handle, ensure_ascii=False, indent=1, sort_keys=True)
            handle.flush()
            os.fsync(handle.fileno())
        os.replace(temporary, path)
    except BaseException:
        with contextlib.suppress(OSError):
            temporary.unlink(missing_ok=True)
        raise


def install_status() -> dict[str, Any]:
    """返回持久化的安装/升级状态快照。"""
    return _read_install_state()


def _cleanup_stage(stage: Path, root: Path | None) -> None:
    try:
        base = root or _libtv_tools_root()
        if _is_link(base):
            return
        if _is_link(stage) or not stage.exists():
            return
        resolved_root = base.resolve()
        resolved_stage = stage.resolve()
        if not resolved_stage.is_relative_to(resolved_root):
            return
        if resolved_stage == resolved_root:
            return
        if resolved_stage.is_dir():
            shutil.rmtree(resolved_stage, ignore_errors=True)
    except (OSError, CleanroomException):
        return


def _cleanup_stale_stages(root: Path) -> None:
    try:
        if _is_link(root) or not root.is_dir():
            return
        resolved_root = root.resolve()
        for entry in root.iterdir():
            if not entry.name.startswith("libtv-stage-"):
                continue
            if _is_link(entry) or not entry.is_dir():
                continue
            resolved = entry.resolve()
            if not resolved.is_relative_to(resolved_root) or resolved == resolved_root:
                continue
            shutil.rmtree(resolved, ignore_errors=True)
    except OSError:
        return


def _start_install(entry: dict[str, Any], *, upgrade: bool) -> dict[str, Any]:
    global _install_thread, _install_cancel_event, _install_done_event
    if _shutdown_event.is_set():
        raise CleanroomException(503, "CLI_CONTROLLER_CLOSED", "libtv 控制器已关闭")
    current = _read_install_state()
    if current["state"] == "running":
        raise CleanroomException(409, "CLI_INSTALL_IN_PROGRESS", "libtv 正在安装或升级")
    try:
        lease = cli_profiles.acquire_provider_lock(
            PROVIDER,
            op="upgrade" if upgrade else "install",
            hard_timeout_sec=INSTALL_HARD_TIMEOUT_SECONDS,
        )
    except CleanroomException as exc:
        if exc.code in {"CLI_LOCK_HOLDER_ALIVE", "CLI_LOCK_BUSY"}:
            raise CleanroomException(
                409, "CLI_INSTALL_IN_PROGRESS", "libtv 正在安装或升级"
            ) from None
        raise
    _register_lease(lease)
    cancel_event = threading.Event()
    done_event = threading.Event()
    try:
        with _install_control_lock:
            if _install_thread is not None and _install_thread.is_alive():
                raise CleanroomException(
                    409, "CLI_INSTALL_IN_PROGRESS", "libtv 正在安装或升级"
                )
            _install_cancel_event = cancel_event
            _install_done_event = done_event
            running_state = {
                **_default_install_state(),
                "state": "running",
                "message": "正在下载并校验官方发行包",
                "progress": {"received_bytes": 0, "total_bytes": int(entry["size"])},
                "updated_at": _now_iso(),
            }
            _write_install_state(running_state)
            worker = threading.Thread(
                target=_install_worker,
                args=(entry, lease, cancel_event, done_event),
                name="gw-libtv-install",
                daemon=True,
            )
            _install_thread = worker
            worker.start()
    except BaseException:
        lease.release()
        _unregister_lease(lease)
        raise
    return install_status()


def _install_worker(
    entry: dict[str, Any],
    lease: cli_profiles.LockLease,
    cancel_event: threading.Event,
    done_event: threading.Event,
) -> None:
    global _install_thread
    stage: Path | None = None
    root_dir: Path | None = None
    label = "准备服务器目录"
    last_beat = time.monotonic()

    def publish(state_name: str, message: str, progress: dict[str, Any] | None = None) -> None:
        payload = {
            **_default_install_state(),
            "state": state_name,
            "message": message,
            "progress": progress,
            "updated_at": _now_iso(),
        }
        with contextlib.suppress(OSError, ValueError, CleanroomException):
            _write_install_state(payload)

    def on_progress(count: int) -> None:
        nonlocal last_beat
        now = time.monotonic()
        if now - last_beat >= 2.0:
            last_beat = now
            with contextlib.suppress(Exception):
                lease.heartbeat()
        publish(
            "running",
            f"正在下载官方发行包，已接收 {count // (1024 * 1024)} MB",
            {"received_bytes": count, "total_bytes": int(entry["size"])},
        )

    try:
        root_dir = _ensure_libtv_tools_dir()
        target = root_dir / VERSION
        if target.exists() or _is_link(target):
            if managed_installed_path():
                publish("done", "现有安装校验通过，已跳过安装")
                return
            raise OSError("现有安装未通过完整性校验")
        stage = Path(tempfile.mkdtemp(prefix="libtv-stage-", dir=root_dir))
        package = stage / "package.zip"
        label = "下载官方发行包"
        publish(
            "running",
            "正在下载并校验官方发行包",
            {"received_bytes": 0, "total_bytes": int(entry["size"])},
        )
        cli_install.download_fixed_verified(
            entry["url"],
            package,
            algorithm="sha256",
            expected_digest=entry["sha256"],
            allowed_hosts=_DOWNLOAD_HOSTS,
            max_bytes=MAX_ZIP_BYTES,
            expected_size=int(entry["size"]),
            timeout_seconds=DOWNLOAD_TIMEOUT_SECONDS,
            on_progress=on_progress,
            cancel_check=cancel_event.is_set,
        )
        if cancel_event.is_set():
            raise OSError("下载已取消")
        label = "解压官方发行包"
        publish("running", "正在解压并校验官方发行包")
        cli_install.extract_zip_safe(
            package,
            stage,
            max_members=MAX_ARCHIVE_MEMBERS,
            max_total_bytes=MAX_ARCHIVE_TOTAL_BYTES,
            max_depth=MAX_ARCHIVE_DEPTH,
            max_ratio=MAX_ARCHIVE_RATIO,
        )
        if cancel_event.is_set():
            raise OSError("下载已取消")
        label = "校验安装文件"
        staged_exe = _verify_managed_root(stage, package, entry)
        if not staged_exe:
            raise OSError("暂存安装校验失败")
        if os.name != "nt":
            with contextlib.suppress(OSError):
                staged_mode = os.stat(staged_exe).st_mode
                os.chmod(
                    staged_exe,
                    staged_mode | stat.S_IXUSR | stat.S_IXGRP | stat.S_IXOTH,  # noqa: S103 - 仅补齐可执行位
                )
        label = "检查 CLI 版本"
        version = _probe_version_executable(staged_exe, env=_base_env(), cwd=stage)
        if version != VERSION:
            raise OSError("CLI 版本校验失败")
        if cancel_event.is_set():
            raise OSError("下载已取消")
        label = "写入安装目录"
        if target.exists() or _is_link(target):
            raise OSError("目标位置已存在其他文件")
        os.replace(stage, target)
        stage = None
        if not managed_installed_path():
            raise OSError("发布后完整性校验失败")
        publish("done", "安装完成，已校验官方发行包和版本")
    except Exception:
        if cancel_event.is_set():
            publish("cancelled", "安装已取消")
        elif _shutdown_event.is_set():
            publish("interrupted", "安装已中断，请重新安装")
        else:
            publish("failed", f"{label}失败，请检查网络及服务器目录权限后重试")
    finally:
        if stage is not None:
            _cleanup_stage(stage, root_dir)
        with contextlib.suppress(Exception):
            lease.release()
        _unregister_lease(lease)
        with _install_control_lock:
            if _install_thread is threading.current_thread():
                _install_thread = None
        done_event.set()


def install() -> dict[str, Any]:
    """受控安装 libtv 1.2.2；已发现任何可用安装返回 409 CLI_ALREADY_FOUND。"""
    entry = _manifest_entry()
    if entry is None:
        raise CleanroomException(400, "CLI_PLATFORM_UNSUPPORTED", _manual_install_message())
    if resolve_executable() is not None:
        raise CleanroomException(409, "CLI_ALREADY_FOUND", "服务器已发现 libtv，请先检测现有安装")
    return _start_install(entry, upgrade=False)


def upgrade() -> dict[str, Any]:
    """仅允许受控平台且当前版本低于 1.2.2 时升级为受控安装。"""
    entry = _manifest_entry()
    if entry is None:
        raise CleanroomException(400, "CLI_PLATFORM_UNSUPPORTED", _manual_install_message())
    executable = resolve_executable()
    if not executable:
        raise CleanroomException(409, "CLI_NOT_INSTALLED", "未发现可升级的 libtv 安装")
    version = _probe_version_executable(executable)
    current = _version_tuple(version or "")
    target_version = _version_tuple(VERSION)
    if current is None:
        raise CleanroomException(409, "CLI_VERSION_UNKNOWN", "无法确认现有 libtv 版本，未自动升级")
    if target_version is None or current >= target_version:
        raise CleanroomException(409, "CLI_ALREADY_UP_TO_DATE", "libtv 已是最新受控版本")
    return _start_install(entry, upgrade=True)


def cancel_install() -> dict[str, Any]:
    """请求取消正在进行的安装/升级；下载循环在下一块检查取消标记。"""
    with _install_control_lock:
        cancel_event = _install_cancel_event
    if cancel_event is not None:
        cancel_event.set()
    return install_status()


def _is_install_running() -> bool:
    with _install_control_lock:
        if _install_thread is not None and _install_thread.is_alive():
            return True
    return cli_profiles.is_provider_lock_held(PROVIDER)


def _ensure_install_not_running() -> None:
    if _is_install_running():
        raise CleanroomException(
            409, "CLI_INSTALL_IN_PROGRESS", "libtv 正在安装或升级，请稍后重试"
        )


def _acquire_profile_busy_lock(
    profile_id: str,
    *,
    op: str,
    actor_hash: str | None = None,
    hard_timeout_sec: float = 60,
) -> cli_profiles.LockLease:
    try:
        lease = cli_profiles.acquire_profile_lock(
            PROVIDER,
            profile_id,
            op=op,
            actor_hash=actor_hash,
            hard_timeout_sec=int(hard_timeout_sec),
        )
    except CleanroomException as exc:
        if exc.code in {"CLI_LOCK_HOLDER_ALIVE", "CLI_LOCK_BUSY"}:
            raise CleanroomException(
                409, "CLI_PROFILE_BUSY", "该档案正在执行其他操作，请稍后重试"
            ) from None
        raise
    _register_lease(lease)
    return lease


def _acquire_login_lock(
    profile_id: str,
    *,
    op: str,
    actor_hash: str | None,
    hard_timeout_sec: float = 60,
) -> cli_profiles.LockLease:
    try:
        lease = cli_profiles.acquire_profile_lock(
            PROVIDER,
            profile_id,
            op=op,
            actor_hash=actor_hash,
            hard_timeout_sec=hard_timeout_sec,
        )
    except CleanroomException as exc:
        if exc.code in {"CLI_LOCK_HOLDER_ALIVE", "CLI_LOCK_BUSY"}:
            raise CleanroomException(
                409, "CLI_LOGIN_IN_PROGRESS", "该档案已有登录操作正在进行"
            ) from None
        raise
    _register_lease(lease)
    return lease


def _register_lease(lease: cli_profiles.LockLease) -> None:
    with _owned_leases_lock:
        _owned_leases.add(lease)


def _unregister_lease(lease: cli_profiles.LockLease) -> None:
    with _owned_leases_lock:
        _owned_leases.discard(lease)


# ---------------------------------------------------------------------------
# 登录状态文件（login_state.json）与内存控制器
# ---------------------------------------------------------------------------


_owned_leases: set[cli_profiles.LockLease] = set()
_owned_leases_lock = threading.Lock()
_login_control = threading.RLock()
_active_logins: dict[str, _ActiveLogin] = {}
_oauth_links: dict[str, tuple[str, str, str]] = {}
_video_jobs_lock = threading.RLock()
_active_video_jobs: dict[str, _ActiveVideoJob] = {}
_shutdown_event = threading.Event()
_shutdown_lock = threading.Lock()
_shutdown_completed = False


class _ActiveVideoJob:
    """运行中 LibTV 视频任务句柄：用于取消/关停回收进程树及与删档 L3 原子互斥。"""

    def __init__(self, job_id: str, profile_id: str) -> None:
        self.job_id = job_id
        self.profile_id = profile_id
        self.cancel_event = threading.Event()
        self.done_event = threading.Event()
        self._proc_lock = threading.Lock()
        self._process: subprocess.Popen | None = None

    def attach(self, process: subprocess.Popen) -> None:
        with self._proc_lock:
            self._process = process
            if self.cancel_event.is_set() or _shutdown_event.is_set():
                _terminate_owned(process)

    def detach(self) -> None:
        with self._proc_lock:
            self._process = None

    def request_cancel(self) -> None:
        self.cancel_event.set()
        with self._proc_lock:
            proc = self._process
        if proc is not None:
            _terminate_owned(proc)

    def request_shutdown(self) -> None:
        with self._proc_lock:
            proc = self._process
        if proc is not None:
            _terminate_owned(proc)


class _CancelledError(Exception):
    """进程附加前已收到取消信号。"""


class _ActiveLogin:
    def __init__(
        self,
        profile_id: str,
        actor_hash: str,
        job_id: str,
        mode: str,
        op: str,
        lease: cli_profiles.LockLease,
    ) -> None:
        self.profile_id = profile_id
        self.actor_hash = actor_hash
        self.job_id = job_id
        self.mode = mode
        self.op = op
        self.lease = lease
        self.process: subprocess.Popen | None = None
        self.cancel_event = threading.Event()
        self._cancel_event = self.cancel_event
        self.done_event = threading.Event()
        self.worker: threading.Thread | None = None
        self._lock = threading.Lock()
        self.cancel_requested = False

    def attach_process(self, process: subprocess.Popen) -> None:
        with self._lock:
            if self.cancel_requested:
                _terminate_owned(process)
                raise _CancelledError
            self.process = process

    def clear_process(self) -> None:
        with self._lock:
            self.process = None

    def owned_process(self) -> subprocess.Popen | None:
        with self._lock:
            return self.process

    def request_cancel(self) -> None:
        with self._lock:
            self.cancel_requested = True
            self.cancel_event.set()
            process = self.process
        if process is not None:
            _terminate_owned(process)


def _idle_login_state(profile_id: str) -> dict[str, Any]:
    return {
        "profile_id": profile_id,
        "mode": None,
        "state": "idle",
        "job_id": None,
        "actor_hash": None,
        "captcha_required": False,
        "code_sent": False,
        "code_expires_at": None,
        "logged_in": None,
        "result_unknown": False,
        "error_code": None,
        "message": "",
        "created_at": None,
        "updated_at": None,
        "last_checked_at": None,
    }


def _public_login_state(state: dict[str, Any]) -> dict[str, Any]:
    base = _idle_login_state(str(state.get("profile_id") or ""))
    for key in _LOGIN_STATE_KEYS:
        if key in state:
            base[key] = state[key]
    return base


def _login_state_path(profile_id: str) -> Path | None:
    pid = cli_profiles.validate_profile_id(profile_id)
    if pid == cli_profiles.DEFAULT_PROFILE_ID:
        return None
    root = storage.data_root()
    if _is_link(root):
        raise CleanroomException(409, "CLI_PROFILE_PATH_UNSAFE", "CLI 档案目录不安全，已拒绝操作")
    current = root
    for part in ("cli_profiles", PROVIDER, pid):
        current = current / part
        if _is_link(current):
            raise CleanroomException(409, "CLI_PROFILE_PATH_UNSAFE", "CLI 档案目录不安全，已拒绝操作")
    return current / "login_state.json"


def _login_state_exists(profile_id: str) -> bool:
    try:
        path = _login_state_path(profile_id)
    except CleanroomException:
        return False
    if path is None:
        return False
    try:
        return path.exists() or _is_link(path)
    except OSError:
        return False


def _read_login_state(profile_id: str) -> dict[str, Any]:
    idle = _idle_login_state(profile_id)
    try:
        path = _login_state_path(profile_id)
    except CleanroomException:
        return {**idle, "state": "unknown", "result_unknown": True, "message": "档案目录不可用"}
    if path is None:
        return idle
    try:
        if _is_link(path):
            raise OSError("登录状态路径为链接")
        if not path.is_file():
            return idle
        payload = json.loads(path.read_text(encoding="utf-8"))
    except (OSError, ValueError):
        return {**idle, "state": "unknown", "result_unknown": True, "message": "登录状态不可读取"}
    if not isinstance(payload, dict):
        return {**idle, "state": "unknown", "result_unknown": True, "message": "登录状态不可读取"}
    state = _idle_login_state(profile_id)
    for key in _LOGIN_STATE_KEYS:
        if key in payload and key != "profile_id":
            state[key] = payload[key]
    state["profile_id"] = profile_id
    return state


def _write_login_state_locked(profile_id: str, state: dict[str, Any]) -> None:
    """仅允许白名单字段落盘：phone/code/oauth_url/token 等敏感键永不写入。"""
    path = _login_state_path(profile_id)
    if path is None:
        raise CleanroomException(
            400, "CLI_PROFILE_DEFAULT_READONLY", "默认档案只读，禁止登录或改写凭据"
        )
    # 确保托管档案 home/workspace 与档案目录存在且不含链接
    cli_profiles.ensure_managed_profile_dirs(PROVIDER, profile_id)
    if _is_link(path):
        raise CleanroomException(409, "CLI_PROFILE_PATH_UNSAFE", "CLI 档案目录不安全，已拒绝操作")
    cleaned = _public_login_state(state)
    cleaned["profile_id"] = profile_id
    now = _now_iso()
    if not isinstance(cleaned.get("created_at"), str) or not cleaned.get("created_at"):
        cleaned["created_at"] = now
    cleaned["updated_at"] = now
    temporary = path.with_name(f"login_state.{secrets.token_hex(4)}.tmp")
    try:
        with temporary.open("x", encoding="utf-8", newline="\n") as handle:
            json.dump(cleaned, handle, ensure_ascii=False, indent=1, sort_keys=True)
            handle.flush()
            os.fsync(handle.fileno())
        if _is_link(path):
            raise OSError("登录状态路径为链接")
        os.replace(temporary, path)
    except OSError as exc:
        with contextlib.suppress(OSError):
            temporary.unlink(missing_ok=True)
        raise CleanroomException(
            503, "CLI_STATE_UNAVAILABLE", "libtv 登录状态暂时不可持久化"
        ) from exc
    except BaseException:
        with contextlib.suppress(OSError):
            temporary.unlink(missing_ok=True)
        raise


def _apply_login_state(
    entry: _ActiveLogin, fields: dict[str, Any]
) -> dict[str, Any]:
    current = _read_login_state(entry.profile_id)
    if current.get("job_id") and current.get("job_id") != entry.job_id:
        return current
    state = _idle_login_state(entry.profile_id)
    state.update(current)
    state.update(fields)
    state["profile_id"] = entry.profile_id
    state["job_id"] = entry.job_id
    state["actor_hash"] = entry.actor_hash
    state["mode"] = entry.mode
    state["updated_at"] = _now_iso()
    if not state.get("created_at"):
        state["created_at"] = state["updated_at"]
    _write_login_state_locked(entry.profile_id, state)
    return state


def _sync_profile_status(
    profile_id: str,
    *,
    last_status: str,
    masked_account: str | None = None,
) -> None:
    if profile_id == cli_profiles.DEFAULT_PROFILE_ID:
        return
    with contextlib.suppress(CleanroomException, OSError):
        cli_profiles.record_profile_status(
            PROVIDER,
            profile_id,
            last_status=last_status,
            masked_account=masked_account,
        )


def _ensure_not_shutdown() -> None:
    if _shutdown_event.is_set():
        raise CleanroomException(503, "CLI_CONTROLLER_CLOSED", "libtv 控制器已关闭")


def _require_not_default_readonly(profile_id: str) -> None:
    if profile_id == cli_profiles.DEFAULT_PROFILE_ID:
        raise CleanroomException(
            400, "CLI_PROFILE_DEFAULT_READONLY", "默认档案只读，禁止登录或改写凭据"
        )


def _validate_phone(phone: Any) -> str:
    text = str(phone or "").strip()
    if not _SMS_PHONE_PATTERN.fullmatch(text):
        raise CleanroomException(400, "CLI_PHONE_INVALID", "请输入合法的 11 位大陆手机号")
    return text


def _validate_sms_code(code: Any) -> str:
    text = str(code or "").strip()
    if not _SMS_CODE_PATTERN.fullmatch(text):
        raise CleanroomException(400, "CLI_LOGIN_CODE_INVALID", "验证码格式不合法")
    return text


def _validate_captcha(captcha: Any) -> str | None:
    if captcha is None:
        return None
    text = str(captcha).strip()
    if (
        not text
        or len(text) > 128
        or any(ord(char) < 0x20 or ord(char) == 0x7F for char in text)
    ):
        raise CleanroomException(400, "CLI_CAPTCHA_INVALID", "图形验证码参数不合法")
    return text


def _looks_captcha_required(text: str) -> bool:
    lowered = _strip_ansi(text).lower()
    return any(token in lowered for token in ("captcha", "图形验证", "人机验证"))


def _validate_oauth_url(candidate: str) -> str | None:
    text = str(candidate or "").strip().rstrip(".,;)]}'\"")
    if (
        not text
        or len(text) > 2048
        or any(ord(char) < 0x21 or ord(char) > 0x7E for char in text)
        or "\\" in text
    ):
        return None
    try:
        from urllib.parse import urlsplit

        parsed = urlsplit(text)
        port = parsed.port
    except ValueError:
        return None
    host = (parsed.hostname or "").rstrip(".").lower()
    if (
        parsed.scheme != "https"
        or not host
        or parsed.username is not None
        or parsed.password is not None
        or port not in {None, 443}
        or not parsed.path.startswith("/")
    ):
        return None
    if not any(
        host == suffix or host.endswith("." + suffix) for suffix in _OAUTH_HOST_SUFFIXES
    ):
        return None
    return text


def _extract_oauth_url(text: str) -> str | None:
    cleaned = _strip_ansi(str(text or ""))
    for match in _URL_PATTERN.finditer(cleaned):
        validated = _validate_oauth_url(match.group(0))
        if validated:
            return validated
    return None


def _finish_active(entry: _ActiveLogin) -> None:
    with contextlib.suppress(Exception):
        entry.lease.release()
    _unregister_lease(entry.lease)
    with _login_control:
        if _active_logins.get(entry.profile_id) is entry:
            _active_logins.pop(entry.profile_id, None)
        link = _oauth_links.get(entry.profile_id)
        if link is not None and link[1] == entry.job_id:
            _oauth_links.pop(entry.profile_id, None)
    entry.clear_process()
    entry.done_event.set()


def _execute_active_command(
    entry: _ActiveLogin,
    executable: str,
    argv: tuple[str, ...],
    *,
    timeout_seconds: float,
    max_bytes: int,
    on_output: Any = None,
) -> dict[str, Any]:
    try:
        env = build_libtv_env(entry.profile_id)
        cwd = build_libtv_cwd(entry.profile_id)
        process = subprocess.Popen([executable, *argv], **_popen_options(env, cwd))  # noqa: S603  # 仅以参数列表调用受控本地工具，不启用 shell 解析
    except CleanroomException as exc:
        return {
            "returncode": None,
            "output": b"",
            "reason": "start_failed",
            "error_code": exc.code,
        }
    except OSError:
        return {
            "returncode": None,
            "output": b"",
            "reason": "start_failed",
            "error_code": "CLI_START_FAILED",
        }
    try:
        entry.attach_process(process)
    except _CancelledError:
        return {"returncode": None, "output": b"", "reason": "cancelled", "error_code": None}
    try:
        returncode, output, reason = _run_limited_process(
            process,
            timeout_seconds=timeout_seconds,
            max_bytes=max_bytes,
            cancel_event=entry.cancel_event,
            shutdown_event=_shutdown_event,
            lease=entry.lease,
            on_output=on_output,
        )
    finally:
        entry.clear_process()
    return {
        "returncode": returncode,
        "output": output,
        "reason": reason,
        "error_code": None,
    }


def _login_status_snapshot(
    profile_id: str,
    actor_hash: str | None = None,
    *,
    include_oauth_url: bool = False,
) -> dict[str, Any]:
    state = _read_login_state(profile_id)
    if (
        actor_hash is not None
        and state.get("actor_hash")
        and state.get("actor_hash") != actor_hash
    ):
        raise CleanroomException(403, "CLI_LOGIN_FORBIDDEN", "该登录操作仅对发起主体可见")
    oauth_url: str | None = None
    with _login_control:
        active = profile_id in _active_logins
        if include_oauth_url:
            link = _oauth_links.get(profile_id)
            if (
                link is not None
                and actor_hash is not None
                and link[0] == actor_hash
                and (not state.get("job_id") or link[1] == state.get("job_id"))
            ):
                oauth_url = link[2]
                _oauth_links.pop(profile_id, None)
    public = _public_login_state(state)
    public["profile_id"] = profile_id
    public["running"] = active
    if active and public.get("state") in {"idle", "cancelled", "failed"}:
        public["state"] = "starting"
    if include_oauth_url and oauth_url:
        public["oauth_url"] = oauth_url
    public["read_only"] = profile_id == cli_profiles.DEFAULT_PROFILE_ID
    return public


def login_status(profile_id: str, actor_hash: str | None = None) -> dict[str, Any]:
    """读取登录状态机快照；若慢启动 OAuth 链接尚未送达，仅向原发起主体一次性内存交付。"""
    pid = cli_profiles.validate_profile_id(profile_id)
    return _login_status_snapshot(pid, actor_hash, include_oauth_url=bool(actor_hash))


def _send_code_worker(entry: _ActiveLogin, executable: str, phone: str, captcha: str | None) -> None:
    try:
        argv: list[str] = ["login", "phone", "-p", phone]
        if captcha:
            argv.extend(["--captcha", captcha])
        outcome = _execute_active_command(
            entry,
            executable,
            tuple(argv),
            timeout_seconds=TIMEOUT_LOGIN_PHONE_SECONDS,
            max_bytes=MAX_BYTES_LOGIN,
        )
        reason = outcome["reason"]
        text = _strip_ansi(outcome["output"].decode("utf-8", errors="replace"))
        if entry.cancel_event.is_set() or reason == "cancelled":
            fields = {
                "state": "cancelled",
                "captcha_required": False,
                "code_sent": False,
                "code_expires_at": None,
                "error_code": None,
                "message": "登录已取消",
                "result_unknown": False,
            }
        elif reason == "shutdown" or _shutdown_event.is_set():
            fields = {
                "state": "interrupted",
                "captcha_required": False,
                "code_sent": False,
                "code_expires_at": None,
                "error_code": None,
                "message": "服务关闭，登录操作已中断",
                "result_unknown": True,
            }
        elif reason in {"timeout", "output_limit", "read_failed", "wait_failed"}:
            fields = {
                "state": "unknown" if reason == "timeout" else "failed",
                "captcha_required": False,
                "code_sent": False,
                "code_expires_at": None,
                "error_code": "CLI_COMMAND_TIMEOUT"
                if reason == "timeout"
                else "CLI_OUTPUT_LIMIT_EXCEEDED"
                if reason == "output_limit"
                else "CLI_COMMAND_FAILED",
                "message": "发送验证码结果未知，请稍后重试",
                "result_unknown": reason == "timeout",
            }
        elif reason == "start_failed":
            fields = {
                "state": "failed",
                "captcha_required": False,
                "code_sent": False,
                "code_expires_at": None,
                "error_code": outcome["error_code"] or "CLI_START_FAILED",
                "message": "libtv 进程无法启动",
                "result_unknown": False,
            }
        elif _looks_captcha_required(text):
            fields = {
                "state": "captcha_required",
                "captcha_required": True,
                "code_sent": False,
                "code_expires_at": None,
                "error_code": "CLI_LOGIN_CAPTCHA_REQUIRED",
                "message": "需要图形验证码后重试",
                "result_unknown": False,
            }
        elif outcome["returncode"] == 0:
            fields = {
                "state": "code_sent",
                "captcha_required": False,
                "code_sent": True,
                "code_expires_at": _iso_after(CODE_TTL_SECONDS),
                "error_code": None,
                "message": "验证码已发送，请查收短信",
                "result_unknown": False,
                "logged_in": None,
            }
        else:
            fields = {
                "state": "failed",
                "captcha_required": False,
                "code_sent": False,
                "code_expires_at": None,
                "error_code": "CLI_LOGIN_FAILED",
                "message": "发送验证码失败",
                "result_unknown": False,
            }
        with contextlib.suppress(CleanroomException, OSError):
            _apply_login_state(entry, fields)
    finally:
        _finish_active(entry)


def _verify_code_worker(entry: _ActiveLogin, executable: str, code: str) -> None:
    try:
        outcome = _execute_active_command(
            entry,
            executable,
            ("login", "phone", "-c", code),
            timeout_seconds=TIMEOUT_LOGIN_PHONE_SECONDS,
            max_bytes=MAX_BYTES_LOGIN,
        )
        reason = outcome["reason"]
        if entry.cancel_event.is_set() or reason == "cancelled":
            fields = {
                "state": "cancelled",
                "captcha_required": False,
                "code_sent": False,
                "code_expires_at": None,
                "logged_in": None,
                "result_unknown": True,
                "error_code": None,
                "message": "登录已取消",
            }
        elif reason == "shutdown" or _shutdown_event.is_set():
            fields = {
                "state": "interrupted",
                "captcha_required": False,
                "code_sent": False,
                "code_expires_at": None,
                "logged_in": None,
                "result_unknown": True,
                "error_code": None,
                "message": "服务关闭，登录操作已中断",
            }
        else:
            observation = (
                _probe_login_status(entry.profile_id, executable=executable)
                if reason not in {"timeout", "output_limit", "read_failed", "start_failed"}
                else {
                    "logged_in": None,
                    "state": "unknown",
                    "error_code": "CLI_COMMAND_TIMEOUT"
                    if reason == "timeout"
                    else "CLI_OUTPUT_LIMIT_EXCEEDED",
                    "masked_account": None,
                }
            )
            observed = observation["logged_in"]
            now = _now_iso()
            verified = (
                reason is None
                and outcome["returncode"] == 0
                and observed is True
            )
            if verified:
                fields = {
                    "state": "done",
                    "captcha_required": False,
                    "code_sent": False,
                    "code_expires_at": None,
                    "logged_in": True,
                    "result_unknown": False,
                    "error_code": None,
                    "message": "登录成功，已通过状态复检",
                    "last_checked_at": now,
                }
                _sync_profile_status(
                    entry.profile_id,
                    last_status="logged_in",
                    masked_account=observation["masked_account"],
                )
            elif observed is False:
                fields = {
                    "state": "failed",
                    "captcha_required": False,
                    "code_sent": False,
                    "code_expires_at": None,
                    "logged_in": False,
                    "result_unknown": False,
                    "error_code": "CLI_LOGIN_FAILED"
                    if reason is None and outcome["returncode"] != 0
                    else "CLI_LOGIN_NOT_CONFIRMED",
                    "message": "登录未成功，状态复检未通过",
                    "last_checked_at": now,
                }
                _sync_profile_status(
                    entry.profile_id,
                    last_status="failed",
                    masked_account=observation["masked_account"],
                )
            elif reason in {"timeout", "output_limit", "read_failed", "start_failed"}:
                fields = {
                    "state": "unknown" if reason == "timeout" else "failed",
                    "captcha_required": False,
                    "code_sent": False,
                    "code_expires_at": None,
                    "logged_in": None,
                    "result_unknown": reason == "timeout",
                    "error_code": observation["error_code"]
                    or ("CLI_COMMAND_TIMEOUT" if reason == "timeout" else "CLI_COMMAND_FAILED"),
                    "message": "验证码校验结果未知，请稍后检查登录状态",
                    "last_checked_at": now,
                }
            else:
                fields = {
                    "state": "unknown",
                    "captcha_required": False,
                    "code_sent": False,
                    "code_expires_at": None,
                    "logged_in": None,
                    "result_unknown": True,
                    "error_code": "CLI_LOGIN_STATUS_UNKNOWN",
                    "message": "登录状态复检结果未知，请稍后检查登录状态",
                    "last_checked_at": now,
                }
        with contextlib.suppress(CleanroomException, OSError):
            _apply_login_state(entry, fields)
    finally:
        _finish_active(entry)


def start_phone_login(
    profile_id: str,
    actor_hash: str,
    phone: str,
    *,
    captcha: str | None = None,
) -> dict[str, Any]:
    """发起手机短信登录（发码）；手机号仅进入子进程 argv，不落盘不回显。"""
    pid = cli_profiles.validate_profile_id(profile_id)
    _require_not_default_readonly(pid)
    _ensure_not_shutdown()
    _ensure_install_not_running()
    _profile_record(pid)
    clean_phone = _validate_phone(phone)
    clean_captcha = _validate_captcha(captcha)
    executable = _require_executable()
    lease = _acquire_login_lock(
        pid, op="login_phone_start", actor_hash=actor_hash, hard_timeout_sec=60
    )
    job_id = f"job_{secrets.token_hex(8)}"
    entry: _ActiveLogin | None = None
    try:
        with _login_control:
            if pid in _active_logins:
                raise CleanroomException(409, "CLI_LOGIN_IN_PROGRESS", "该档案已有登录操作正在进行")
            state = _idle_login_state(pid)
            state.update(
                mode="phone",
                state="starting",
                job_id=job_id,
                actor_hash=actor_hash,
                message="正在发送登录验证码",
                result_unknown=False,
            )
            _write_login_state_locked(pid, state)
            entry = _ActiveLogin(pid, actor_hash, job_id, "phone", "login_phone_start", lease)
            _active_logins[pid] = entry
            worker = threading.Thread(
                target=_send_code_worker,
                args=(entry, executable, clean_phone, clean_captcha),
                name="gw-libtv-send-code",
                daemon=True,
            )
            entry.worker = worker
            worker.start()
    except BaseException:
        if entry is not None and _active_logins.get(pid) is entry:
            _active_logins.pop(pid, None)
        with contextlib.suppress(Exception):
            lease.release()
        _unregister_lease(lease)
        raise
    if entry is None:
        raise RuntimeError("login session entry missing")
    entry.done_event.wait(timeout=TIMEOUT_LOGIN_PHONE_SECONDS + 5.0)
    return _login_status_snapshot(pid, actor_hash)


def verify_phone_login(
    profile_id: str,
    actor_hash: str,
    code: str,
    *,
    phone: str | None = None,
    job_id: str | None = None,
) -> dict[str, Any]:
    """在外部 L2 锁内校验未过期 code_sent 并执行 `-c <code>`，随后 `libtv status` 复检。"""
    pid = cli_profiles.validate_profile_id(profile_id)
    _require_not_default_readonly(pid)
    _ensure_not_shutdown()
    _ensure_install_not_running()
    _profile_record(pid)
    if phone is not None:
        _validate_phone(phone)
    clean_code = _validate_sms_code(code)
    executable = _require_executable()
    lease = _acquire_login_lock(
        pid, op="login_phone_verify", actor_hash=actor_hash, hard_timeout_sec=60
    )
    entry: _ActiveLogin | None = None
    try:
        with _login_control:
            if pid in _active_logins:
                raise CleanroomException(409, "CLI_LOGIN_IN_PROGRESS", "该档案已有登录操作正在进行")
            state = _read_login_state(pid)
            if state.get("actor_hash") and state["actor_hash"] != actor_hash:
                raise CleanroomException(403, "CLI_LOGIN_FORBIDDEN", "该登录操作仅对发起主体可见")
            if job_id is not None and state.get("job_id") and state["job_id"] != str(job_id):
                raise CleanroomException(409, "CLI_LOGIN_JOB_MISMATCH", "登录任务标识不匹配")
            if state.get("state") != "code_sent" or state.get("code_sent") is not True:
                raise CleanroomException(409, "CLI_LOGIN_STATE_INVALID", "当前没有待验证的短信登录")
            expires = _parse_iso_epoch(state.get("code_expires_at"))
            if expires is None or expires <= time.time():
                state.update(
                    state="timeout",
                    code_sent=False,
                    captcha_required=False,
                    code_expires_at=None,
                    error_code="CLI_LOGIN_CODE_EXPIRED",
                    message="验证码已过期，请重新获取",
                    result_unknown=False,
                )
                _write_login_state_locked(pid, state)
                raise CleanroomException(400, "CLI_LOGIN_CODE_EXPIRED", "验证码已过期，请重新获取")
            entry_job_id = str(state.get("job_id") or job_id or f"job_{secrets.token_hex(8)}")
            state.update(
                state="verifying",
                job_id=entry_job_id,
                actor_hash=actor_hash,
                message="正在校验验证码",
                result_unknown=True,
            )
            _write_login_state_locked(pid, state)
            entry = _ActiveLogin(
                pid, actor_hash, entry_job_id, "phone", "login_phone_verify", lease
            )
            _active_logins[pid] = entry
            worker = threading.Thread(
                target=_verify_code_worker,
                args=(entry, executable, clean_code),
                name="gw-libtv-verify-code",
                daemon=True,
            )
            entry.worker = worker
            worker.start()
    except BaseException:
        if entry is not None and _active_logins.get(pid) is entry:
            _active_logins.pop(pid, None)
        with contextlib.suppress(Exception):
            lease.release()
        _unregister_lease(lease)
        raise
    if entry is None:
        raise RuntimeError("login session entry missing")
    entry.done_event.wait(timeout=TIMEOUT_LOGIN_PHONE_SECONDS + 5.0)
    return _login_status_snapshot(pid, actor_hash)


def _web_login_worker(entry: _ActiveLogin, executable: str) -> None:
    captured = threading.Event()

    def on_output(snapshot: bytes) -> None:
        if captured.is_set():
            return
        url = _extract_oauth_url(snapshot.decode("utf-8", errors="replace"))
        if not url:
            return
        with contextlib.suppress(CleanroomException, OSError):
            _apply_login_state(
                entry,
                {
                    "state": "waiting_browser",
                    "captcha_required": False,
                    "code_sent": False,
                    "code_expires_at": None,
                    "message": "等待浏览器完成授权",
                    "result_unknown": True,
                },
            )
        with _login_control:
            _oauth_links[entry.profile_id] = (entry.actor_hash, entry.job_id, url)
        captured.set()

    try:
        outcome = _execute_active_command(
            entry,
            executable,
            ("login", "web"),
            timeout_seconds=TIMEOUT_LOGIN_WEB_SECONDS,
            max_bytes=MAX_BYTES_LOGIN,
            on_output=on_output,
        )
        reason = outcome["reason"]
        if entry.cancel_event.is_set() or reason == "cancelled":
            fields = {
                "state": "cancelled",
                "captcha_required": False,
                "code_sent": False,
                "code_expires_at": None,
                "logged_in": None,
                "result_unknown": True,
                "error_code": None,
                "message": "登录已取消",
            }
        elif reason == "shutdown" or _shutdown_event.is_set():
            fields = {
                "state": "interrupted",
                "captcha_required": False,
                "code_sent": False,
                "code_expires_at": None,
                "logged_in": None,
                "result_unknown": True,
                "error_code": None,
                "message": "服务关闭，登录操作已中断",
            }
        else:
            observation = (
                _probe_login_status(entry.profile_id, executable=executable)
                if reason not in {"timeout", "output_limit", "read_failed", "start_failed"}
                else {
                    "logged_in": None,
                    "state": "unknown",
                    "error_code": "CLI_COMMAND_TIMEOUT"
                    if reason == "timeout"
                    else "CLI_OUTPUT_LIMIT_EXCEEDED",
                    "masked_account": None,
                }
            )
            observed = observation["logged_in"]
            now = _now_iso()
            verified = reason is None and outcome["returncode"] == 0 and observed is True
            if verified:
                fields = {
                    "state": "done",
                    "captcha_required": False,
                    "code_sent": False,
                    "code_expires_at": None,
                    "logged_in": True,
                    "result_unknown": False,
                    "error_code": None,
                    "message": "登录成功，已通过状态复检",
                    "last_checked_at": now,
                }
                _sync_profile_status(
                    entry.profile_id,
                    last_status="logged_in",
                    masked_account=observation["masked_account"],
                )
            elif observed is False:
                fields = {
                    "state": "failed",
                    "captcha_required": False,
                    "code_sent": False,
                    "code_expires_at": None,
                    "logged_in": False,
                    "result_unknown": False,
                    "error_code": "CLI_LOGIN_FAILED"
                    if reason is None and outcome["returncode"] != 0
                    else "CLI_LOGIN_NOT_CONFIRMED",
                    "message": "登录未成功，状态复检未通过",
                    "last_checked_at": now,
                }
                _sync_profile_status(
                    entry.profile_id,
                    last_status="failed",
                    masked_account=observation["masked_account"],
                )
            elif reason in {"timeout", "output_limit", "read_failed", "start_failed"}:
                fields = {
                    "state": "unknown" if reason == "timeout" else "failed",
                    "captcha_required": False,
                    "code_sent": False,
                    "code_expires_at": None,
                    "logged_in": None,
                    "result_unknown": reason == "timeout",
                    "error_code": observation["error_code"]
                    or ("CLI_COMMAND_TIMEOUT" if reason == "timeout" else "CLI_COMMAND_FAILED"),
                    "message": "浏览器登录结果未知，请稍后检查登录状态",
                    "last_checked_at": now,
                }
            else:
                fields = {
                    "state": "unknown",
                    "captcha_required": False,
                    "code_sent": False,
                    "code_expires_at": None,
                    "logged_in": None,
                    "result_unknown": True,
                    "error_code": "CLI_LOGIN_STATUS_UNKNOWN",
                    "message": "登录状态复检结果未知，请稍后检查登录状态",
                    "last_checked_at": now,
                }
        with contextlib.suppress(CleanroomException, OSError):
            _apply_login_state(entry, fields)
    finally:
        _finish_active(entry)


def start_web_login(profile_id: str, actor_hash: str) -> dict[str, Any]:
    """启动 `libtv login web`（不带 --open）；官方 HTTPS 链接仅内存返回发起者一次。"""
    pid = cli_profiles.validate_profile_id(profile_id)
    _require_not_default_readonly(pid)
    _ensure_not_shutdown()
    _ensure_install_not_running()
    _profile_record(pid)
    executable = _require_executable()
    lease = _acquire_login_lock(
        pid,
        op="login_web",
        actor_hash=actor_hash,
        hard_timeout_sec=LOGIN_HARD_TIMEOUT_SECONDS,
    )
    job_id = f"job_{secrets.token_hex(8)}"
    entry: _ActiveLogin | None = None
    try:
        with _login_control:
            if pid in _active_logins:
                raise CleanroomException(409, "CLI_LOGIN_IN_PROGRESS", "该档案已有登录操作正在进行")
            state = _idle_login_state(pid)
            state.update(
                mode="web",
                state="starting",
                job_id=job_id,
                actor_hash=actor_hash,
                message="正在启动浏览器登录",
                result_unknown=True,
            )
            _write_login_state_locked(pid, state)
            entry = _ActiveLogin(pid, actor_hash, job_id, "web", "login_web", lease)
            _active_logins[pid] = entry
            worker = threading.Thread(
                target=_web_login_worker,
                args=(entry, executable),
                name="gw-libtv-login-web",
                daemon=True,
            )
            entry.worker = worker
            worker.start()
    except BaseException:
        if entry is not None and _active_logins.get(pid) is entry:
            _active_logins.pop(pid, None)
        with contextlib.suppress(Exception):
            lease.release()
        _unregister_lease(lease)
        raise
    if entry is None:
        raise RuntimeError("login session entry missing")
    deadline = time.monotonic() + 2.0
    while time.monotonic() < deadline:
        with _login_control:
            link_ready = pid in _oauth_links and _oauth_links[pid][1] == job_id
        if link_ready:
            break
        if entry.done_event.wait(timeout=0.03):
            break
    return _login_status_snapshot(pid, actor_hash, include_oauth_url=True)


def _credentials_present(profile_id: str) -> bool:
    """检查隔离 home 下 `<home>/.libtv/credentials.json` 是否仍残留。"""
    try:
        paths = _resolve_profile(profile_id)
        home = Path(paths["home"])
        base = home / ".libtv"
        if _is_link(base):
            return True
        candidate = base / "credentials.json"
        if _is_link(candidate):
            return True
        return candidate.exists()
    except (OSError, CleanroomException):
        # 无法确认时保守认为可能有残留，绝不伪造退出成功
        return True


def logout(profile_id: str, actor_hash: str | None = None) -> dict[str, Any]:
    """在外部 L2 锁内执行 `libtv logout`，并以状态与凭据文件双复检确认。"""
    pid = cli_profiles.validate_profile_id(profile_id)
    _require_not_default_readonly(pid)
    _ensure_not_shutdown()
    _ensure_install_not_running()
    _profile_record(pid)
    executable = _require_executable()
    lease = _acquire_login_lock(
        pid, op="logout", actor_hash=actor_hash, hard_timeout_sec=60
    )
    try:
        with _login_control:
            if pid in _active_logins:
                raise CleanroomException(409, "CLI_LOGIN_IN_PROGRESS", "该档案已有登录操作正在进行")
            current = _read_login_state(pid)
            state = _idle_login_state(pid)
            state.update(current)
            state.update(
                profile_id=pid,
                mode=current.get("mode"),
                actor_hash=actor_hash or current.get("actor_hash"),
                state="logging_out",
                message="正在退出登录",
                result_unknown=True,
            )
            _write_login_state_locked(pid, state)
        try:
            outcome = _run_profile_command(
                pid,
                ("logout",),
                timeout_seconds=TIMEOUT_LOGOUT_SECONDS,
                max_bytes=MAX_BYTES_STATUS,
                executable=executable,
                lease=lease,
                shutdown_event=_shutdown_event,
            )
        except CleanroomException as exc:
            outcome = {
                "returncode": None,
                "output": b"",
                "reason": "start_failed",
                "error_code": exc.code,
            }
        reason = outcome["reason"]
        status_observation: dict[str, Any] = {
            "logged_in": None,
            "state": "unknown",
            "error_code": None,
            "masked_account": None,
        }
        credentials_left = True
        if reason is None:
            status_observation = _probe_login_status(pid, executable=executable)
            credentials_left = _credentials_present(pid)
        observed = status_observation["logged_in"]
        now = _now_iso()
        succeeded = (
            reason is None
            and outcome["returncode"] == 0
            and observed is False
            and not credentials_left
        )
        if succeeded:
            fields = {
                "state": "logged_out",
                "captcha_required": False,
                "code_sent": False,
                "code_expires_at": None,
                "logged_in": False,
                "result_unknown": False,
                "error_code": None,
                "message": "已退出登录，状态与凭据文件双复检通过",
                "last_checked_at": now,
            }
            _sync_profile_status(
                pid,
                last_status="logged_out",
                masked_account=status_observation["masked_account"],
            )
        elif reason in {"timeout", "output_limit", "read_failed", "wait_failed", "start_failed"}:
            fields = {
                "state": "unknown" if reason == "timeout" else "failed",
                "captcha_required": False,
                "code_sent": False,
                "code_expires_at": None,
                "logged_in": None,
                "result_unknown": reason == "timeout",
                "error_code": status_observation.get("error_code")
                or (
                    "CLI_COMMAND_TIMEOUT"
                    if reason == "timeout"
                    else "CLI_OUTPUT_LIMIT_EXCEEDED"
                    if reason == "output_limit"
                    else "CLI_LOGIN_FAILED"
                ),
                "message": "退出登录结果未知，请稍后检查登录状态",
                "last_checked_at": now,
            }
            _sync_profile_status(pid, last_status="unknown")
        elif observed is False and credentials_left:
            fields = {
                "state": "failed",
                "captcha_required": False,
                "code_sent": False,
                "code_expires_at": None,
                "logged_in": False,
                "result_unknown": False,
                "error_code": "CLI_LOGOUT_INCOMPLETE",
                "message": "退出登录未完成，凭据文件仍有残留",
                "last_checked_at": now,
            }
            _sync_profile_status(pid, last_status="failed")
        elif observed is True:
            fields = {
                "state": "failed",
                "captcha_required": False,
                "code_sent": False,
                "code_expires_at": None,
                "logged_in": True,
                "result_unknown": False,
                "error_code": "CLI_LOGOUT_INCOMPLETE",
                "message": "退出登录未生效，账户仍处于登录状态",
                "last_checked_at": now,
            }
            _sync_profile_status(
                pid,
                last_status="logged_in",
                masked_account=status_observation["masked_account"],
            )
        elif observed is False:
            fields = {
                "state": "failed",
                "captcha_required": False,
                "code_sent": False,
                "code_expires_at": None,
                "logged_in": False,
                "result_unknown": False,
                "error_code": "CLI_LOGOUT_FAILED",
                "message": "退出登录命令未成功",
                "last_checked_at": now,
            }
            _sync_profile_status(pid, last_status="failed")
        else:
            fields = {
                "state": "unknown",
                "captcha_required": False,
                "code_sent": False,
                "code_expires_at": None,
                "logged_in": None,
                "result_unknown": True,
                "error_code": "CLI_LOGIN_STATUS_UNKNOWN",
                "message": "退出登录状态复检结果未知，请稍后检查登录状态",
                "last_checked_at": now,
            }
            _sync_profile_status(pid, last_status="unknown")
        final_state = _idle_login_state(pid)
        final_state.update(state if isinstance(state, dict) else {})
        final_state.update(fields)
        final_state["profile_id"] = pid
        final_state["updated_at"] = _now_iso()
        _write_login_state_locked(pid, final_state)
        public = _public_login_state(final_state)
        public["profile_id"] = pid
        public["running"] = False
        return public
    finally:
        with contextlib.suppress(Exception):
            lease.release()
        _unregister_lease(lease)


def cancel_login(
    profile_id: str, actor_hash: str, job_id: str | None = None
) -> dict[str, Any]:
    """取消登录：活跃子进程不抢 L2，仅控制器校验后置位事件并终止自有进程。"""
    pid = cli_profiles.validate_profile_id(profile_id)
    active: _ActiveLogin | None = None
    with _login_control:
        active = _active_logins.get(pid)
        if active is not None:
            if active.actor_hash != actor_hash:
                raise CleanroomException(403, "CLI_LOGIN_CANCEL_FORBIDDEN", "仅登录发起者可取消该操作")
            if job_id is not None and str(job_id) != active.job_id:
                raise CleanroomException(409, "CLI_LOGIN_JOB_MISMATCH", "登录任务标识不匹配")
    if active is not None:
        active.request_cancel()
        active.done_event.wait(timeout=2.5)
        return _login_status_snapshot(pid, actor_hash)
    lease = _acquire_login_lock(
        pid, op="login_cancel", actor_hash=actor_hash, hard_timeout_sec=30
    )
    try:
        state = _read_login_state(pid)
        if state.get("actor_hash") and state["actor_hash"] != actor_hash:
            raise CleanroomException(403, "CLI_LOGIN_CANCEL_FORBIDDEN", "仅登录发起者可取消该操作")
        if job_id is not None and state.get("job_id") and state["job_id"] != str(job_id):
            raise CleanroomException(409, "CLI_LOGIN_JOB_MISMATCH", "登录任务标识不匹配")
        if state.get("state") in {"code_sent", "captcha_required"}:
            state.update(
                state="cancelled",
                captcha_required=False,
                code_sent=False,
                code_expires_at=None,
                error_code=None,
                message="登录已取消",
                result_unknown=False,
                updated_at=_now_iso(),
            )
            _write_login_state_locked(pid, state)
        return _login_status_snapshot(pid, actor_hash)
    finally:
        with contextlib.suppress(Exception):
            lease.release()
        _unregister_lease(lease)


def list_models(profile_id: str, model_type: str) -> list[dict[str, str]]:
    """固定参数读取 `libtv model search -t video|image`，失败不缓存。"""
    pid = cli_profiles.validate_profile_id(profile_id)
    kind = str(model_type or "").strip().lower()
    if kind not in {"video", "image"}:
        raise CleanroomException(400, "CLI_MODEL_TYPE_INVALID", "模型类型仅支持 video 或 image")
    _ensure_not_shutdown()
    _ensure_install_not_running()
    _profile_record(pid)
    executable = _require_executable()
    lease = _acquire_profile_busy_lock(pid, op="list_models", hard_timeout_sec=60)
    try:
        result = _run_profile_command(
            pid,
            ("model", "search", "-t", kind),
            timeout_seconds=TIMEOUT_MODELS_SECONDS,
            max_bytes=MAX_BYTES_MODELS,
            executable=executable,
            lease=lease,
            shutdown_event=_shutdown_event,
        )
    finally:
        with contextlib.suppress(Exception):
            lease.release()
        _unregister_lease(lease)
    if result["reason"] is not None:
        code = (
            "CLI_COMMAND_TIMEOUT"
            if result["reason"] == "timeout"
            else "CLI_MODEL_LIST_FAILED"
        )
        raise CleanroomException(503, code, "libtv 模型目录获取失败，未返回结果")
    if result["returncode"] != 0:
        raise CleanroomException(503, "CLI_MODEL_LIST_FAILED", "libtv 模型目录获取失败，未返回结果")
    text = result["output"].decode("utf-8", errors="replace")
    try:
        return _parse_model_list(text, kind)
    except (TypeError, ValueError):
        raise CleanroomException(
            503, "CLI_MODEL_LIST_FAILED", "libtv 模型目录输出无法解析"
        ) from None


def _parse_model_list(text: str, model_type: str) -> list[dict[str, str]]:
    payload = _load_json_payload(text)
    if payload is None:
        raise ValueError("模型目录不是 JSON")
    items: Any = None
    if isinstance(payload, list):
        items = payload
    elif isinstance(payload, dict):
        for key in ("models", "items", "list", "data", "result"):
            value = payload.get(key)
            if isinstance(value, list):
                items = value
                break
            if isinstance(value, dict):
                for nested in ("models", "items", "list"):
                    if isinstance(value.get(nested), list):
                        items = value[nested]
                        break
            if items is not None:
                break
    if not isinstance(items, list):
        raise ValueError("模型目录缺少列表")

    def first_text(mapping: dict[str, Any], keys: tuple[str, ...]) -> str:
        for key in keys:
            value = mapping.get(key)
            if isinstance(value, (str, int)) and str(value).strip():
                return str(value).strip()
        return ""

    result: list[dict[str, str]] = []
    seen: set[str] = set()
    for item in items:
        if isinstance(item, str):
            key = name = item.strip()
            kind = model_type
        elif isinstance(item, dict):
            key = first_text(
                item, ("key", "id", "model", "model_key", "modelId", "model_id", "value")
            )
            name = first_text(
                item, ("name", "displayName", "display_name", "title", "label")
            ) or key
            kind = first_text(item, ("type", "modelType", "model_type")).lower()
            if kind not in {"video", "image"}:
                kind = model_type
        else:
            continue
        clean_key = key[:128]
        clean_name = (name or clean_key)[:200]
        if (
            not clean_key
            or any(char.isspace() for char in clean_key)
            or any(ord(char) < 0x20 or ord(char) == 0x7F for char in clean_key + clean_name)
            or clean_key in seen
        ):
            continue
        seen.add(clean_key)
        result.append({"key": clean_key, "name": clean_name, "type": kind})
    return result


def _format_warning_strings(warnings: list[Any]) -> list[str]:
    formatted: list[str] = []
    for item in warnings:
        if isinstance(item, str):
            text = item.strip()
            if text:
                formatted.append(text[:160])
        elif isinstance(item, dict):
            code = str(item.get("code") or "").strip()
            pid = str(item.get("profile_id") or "").strip()
            if code and pid:
                formatted.append(f"{code}:{pid}"[:160])
            elif code:
                formatted.append(code[:160])
    return formatted


def _profile_item_payload(record: dict[str, Any], default_profile_id: str) -> dict[str, Any]:
    return {
        "profile_id": record["profile_id"],
        "label": record["label"],
        "kind": record["kind"],
        "status": record["status"],
        "is_default": record["profile_id"] == default_profile_id,
        "created_at": record["created_at"],
        "updated_at": record["updated_at"],
        "last_status": record.get("last_status"),
        "last_checked_at": record.get("last_checked_at"),
        "masked_account": record.get("masked_account"),
    }


def list_profiles_payload() -> dict[str, Any]:
    """在 L3 互斥恢复与外部 L2 tombstone 清理后返回档案列表与告警字符串。"""
    recovery = cli_profiles.recover_profiles_on_startup(PROVIDER)
    metadata = cli_profiles.read_metadata(PROVIDER)
    default_id = metadata["default_profile_id"]
    return {
        "version": metadata["version"],
        "default_profile_id": default_id,
        "profiles": [_profile_item_payload(item, default_id) for item in metadata["profiles"]],
        "warnings": _format_warning_strings(recovery.get("warnings", [])),
    }


def create_profile_payload(label: str, expected_version: int) -> dict[str, Any]:
    metadata = cli_profiles.create_profile(PROVIDER, label, expected_version)
    default_id = metadata["default_profile_id"]
    items = [_profile_item_payload(item, default_id) for item in metadata["profiles"]]
    created = items[-1]
    return {
        "version": metadata["version"],
        "default_profile_id": default_id,
        "profile": created,
        "profiles": items,
    }


def update_profile_payload(
    profile_id: str,
    expected_version: int,
    *,
    label: str | None = None,
    set_default: bool = False,
) -> dict[str, Any]:
    metadata = cli_profiles.update_profile(
        PROVIDER,
        profile_id,
        expected_version,
        label=label,
        set_default=set_default,
    )
    default_id = metadata["default_profile_id"]
    items = [_profile_item_payload(item, default_id) for item in metadata["profiles"]]
    updated = next(item for item in items if item["profile_id"] == profile_id)
    return {
        "version": metadata["version"],
        "default_profile_id": default_id,
        "profile": updated,
        "profiles": items,
    }


def delete_profile_payload(profile_id: str, expected_version: int) -> dict[str, Any]:
    """按 v5 锁序删除托管档案：拒 default → 查 L1 → 占外部 L2 → tombstone → 作废等待态 → rmtree → 移 tombstone。"""
    pid = cli_profiles.validate_profile_id(profile_id)
    if pid == cli_profiles.DEFAULT_PROFILE_ID:
        raise CleanroomException(
            400, "CLI_PROFILE_DEFAULT_PROTECTED", "默认档案受保护，不可修改或删除"
        )
    _ensure_install_not_running()
    lease = _acquire_profile_busy_lock(pid, op="profile_delete", hard_timeout_sec=120)
    try:
        with _login_control:
            if pid in _active_logins:
                raise CleanroomException(
                    409, "CLI_PROFILE_BUSY", "该档案正有登录操作进行中，无法删除"
                )
        namespace = cli_profiles.namespace_for(PROVIDER)
        with storage.namespace_lock(namespace):
            with _video_jobs_lock:
                if any(job.profile_id == pid for job in _active_video_jobs.values()):
                    raise CleanroomException(
                        409, "CLI_PROFILE_BUSY", "该档案正有视频生成任务运行中，无法删除"
                    )
            metadata = cli_profiles._load_metadata(PROVIDER)
            cli_profiles._check_expected_version(metadata, expected_version)
            record = cli_profiles._find_profile(metadata, pid)
            if record is None:
                raise RuntimeError("profile record missing")
            if record["status"] != _STATE_DELETING:
                record["status"] = _STATE_DELETING
                record["updated_at"] = _now_iso()
                metadata["version"] = metadata["version"] + 1
                cli_profiles._save_metadata(PROVIDER, metadata)
        if _login_state_exists(pid):
            state = _read_login_state(pid)
            if state.get("state") in {"code_sent", "captcha_required"}:
                with contextlib.suppress(OSError, CleanroomException):
                    updated = _idle_login_state(pid)
                    updated.update(state)
                    updated.update(
                        state="cancelled",
                        captcha_required=False,
                        code_sent=False,
                        code_expires_at=None,
                        error_code=None,
                        message="档案删除，已取消待验证登录",
                        result_unknown=False,
                        updated_at=_now_iso(),
                    )
                    _write_login_state_locked(pid, updated)
        if not cli_profiles._purge_profile_locked(PROVIDER, pid):
            raise CleanroomException(
                503,
                "CLI_PROFILE_DELETE_INCOMPLETE",
                "CLI 档案目录清理未完成，已保留删除状态供重试",
            )
        final_meta = cli_profiles.read_metadata(PROVIDER)
        default_id = final_meta["default_profile_id"]
        return {
            "version": final_meta["version"],
            "default_profile_id": default_id,
            "deleted_profile_id": pid,
            "profiles": [_profile_item_payload(item, default_id) for item in final_meta["profiles"]],
        }
    finally:
        with contextlib.suppress(Exception):
            lease.release()
        _unregister_lease(lease)


def install_plan() -> dict[str, Any]:
    """返回当前平台安装/升级计划与持久化安装态（无本机绝对路径）。"""
    entry = _manifest_entry()
    executable, kind = _resolve_executable_with_kind()
    version: str | None = None
    upgrade_available = False
    if executable and not _is_install_running():
        version = _probe_version_executable(executable)
        current_tuple = _version_tuple(version or "")
        target_tuple = _version_tuple(VERSION)
        upgrade_available = bool(
            entry is not None
            and current_tuple is not None
            and target_tuple is not None
            and current_tuple < target_tuple
        )
    state = _read_install_state()
    return {
        **state,
        "target_version": VERSION,
        "installed": executable is not None,
        "executable_kind": kind,
        "current_version": version,
        "upgrade_available": upgrade_available,
        "download_url": entry["url"] if entry else None,
        "expected_size": int(entry["size"]) if entry else None,
        "expected_sha256": entry["sha256"] if entry else None,
        "install_dir_label": f"cli_tools/{PROVIDER}/{VERSION}",
        "manual_install_message": _manual_install_message() if entry is None else None,
    }


def status_overview(
    profile_id: str = cli_profiles.DEFAULT_PROFILE_ID,
    actor_hash: str | None = None,
) -> dict[str, Any]:
    """返回环境探测总览：L1 安装中降级只读，已安装则在外部 L2 内复检。"""
    pid = cli_profiles.validate_profile_id(profile_id)
    metadata = cli_profiles.read_metadata(PROVIDER)
    default_id = metadata["default_profile_id"]
    record = _profile_record(pid)
    entry = _manifest_entry()
    install_state = _read_install_state()
    login_snapshot = _login_status_snapshot(pid, actor_hash, include_oauth_url=False)
    base: dict[str, Any] = {
        "provider": PROVIDER,
        "profile_id": pid,
        "profile": _profile_item_payload(record, default_id),
        "default_profile_id": default_id,
        "platform": _platform_label(),
        "supported": entry is not None,
        "target_version": VERSION,
        "read_only": pid == cli_profiles.DEFAULT_PROFILE_ID,
        "executable_kind": "none",
        "installed": False,
        "version": None,
        "upgrade_available": False,
        "logged_in": None,
        "token_source": None,
        "masked_account": record.get("masked_account"),
        "state": "not_installed",
        "install": install_state,
        "login": login_snapshot,
    }
    if _is_install_running():
        base["state"] = "installing"
        return base
    executable, kind = _resolve_executable_with_kind()
    base["executable_kind"] = kind
    base["installed"] = executable is not None
    if not executable:
        base["state"] = "not_installed" if entry is not None else "platform_unsupported"
        return base
    lease = _acquire_profile_busy_lock(pid, op="status_probe", hard_timeout_sec=30)
    try:
        version_result = _run_profile_command(
            pid,
            ("--version",),
            timeout_seconds=TIMEOUT_VERSION_SECONDS,
            max_bytes=MAX_BYTES_VERSION,
            executable=executable,
            lease=lease,
            shutdown_event=_shutdown_event,
        )
        if version_result["reason"] is not None:
            code = (
                "CLI_COMMAND_TIMEOUT"
                if version_result["reason"] == "timeout"
                else "CLI_PROBE_FAILED"
            )
            raise CleanroomException(503, code, "libtv 版本探测失败，未返回结果")
        if version_result["returncode"] != 0:
            raise CleanroomException(503, "CLI_PROBE_FAILED", "libtv 版本探测失败，未返回结果")
        version = _parse_version_text(version_result["output"].decode("utf-8", errors="replace"))
        status_result = _run_profile_command(
            pid,
            ("status",),
            timeout_seconds=TIMEOUT_STATUS_SECONDS,
            max_bytes=MAX_BYTES_STATUS,
            executable=executable,
            lease=lease,
            shutdown_event=_shutdown_event,
        )
        if status_result["reason"] is not None:
            code = (
                "CLI_COMMAND_TIMEOUT"
                if status_result["reason"] == "timeout"
                else "CLI_PROBE_FAILED"
            )
            raise CleanroomException(503, code, "libtv 状态探测失败，未返回结果")
        if status_result["returncode"] != 0:
            raise CleanroomException(503, "CLI_PROBE_FAILED", "libtv 状态探测失败，未返回结果")
        status_text = status_result["output"].decode("utf-8", errors="replace")
        if _load_json_payload(status_text) is None and _parse_logged_in(status_text) is None:
            raise CleanroomException(503, "CLI_PROBE_FAILED", "libtv 状态输出无法解析")
        logged_in = _parse_logged_in(status_text)
        masked_account = _masked_account_from_status(status_text)
        token_source = _token_source_from_status(status_text)
    finally:
        with contextlib.suppress(Exception):
            lease.release()
        _unregister_lease(lease)
    current_tuple = _version_tuple(version or "")
    target_tuple = _version_tuple(VERSION)
    upgrade_available = bool(
        entry is not None
        and current_tuple is not None
        and target_tuple is not None
        and current_tuple < target_tuple
    )
    if upgrade_available:
        state_name = "upgrade_available"
    elif logged_in is True:
        state_name = "ready_logged_in"
    elif logged_in is False:
        state_name = "ready_logged_out"
    else:
        state_name = "unknown"
    base.update(
        version=version,
        upgrade_available=upgrade_available,
        logged_in=logged_in,
        token_source=token_source,
        masked_account=masked_account,
        state=state_name,
    )
    if pid != cli_profiles.DEFAULT_PROFILE_ID:
        observed_status = (
            "logged_in" if logged_in is True else "logged_out" if logged_in is False else "unknown"
        )
        _sync_profile_status(pid, last_status=observed_status, masked_account=masked_account)
    return base


# ---------------------------------------------------------------------------
# 启动恢复与幂等退出
# ---------------------------------------------------------------------------


def _mark_passive_login_states_interrupted() -> None:
    try:
        metadata = cli_profiles.read_metadata(PROVIDER)
    except CleanroomException:
        return
    for record in metadata["profiles"]:
        pid = record["profile_id"]
        if pid == cli_profiles.DEFAULT_PROFILE_ID:
            continue
        if not _login_state_exists(pid):
            continue
        lease: cli_profiles.LockLease | None = None
        try:
            lease = cli_profiles.try_acquire_profile_lock(
                PROVIDER, pid, op="shutdown_interrupt", hard_timeout_sec=30
            )
        except CleanroomException:
            lease = None
        if lease is None:
            continue
        _register_lease(lease)
        try:
            state = _read_login_state(pid)
            if state.get("state") in _NON_TERMINAL_LOGIN_STATES:
                updated = _idle_login_state(pid)
                updated.update(state)
                updated.update(
                    state="interrupted",
                    captcha_required=False,
                    code_sent=False,
                    code_expires_at=None,
                    error_code=None,
                    message="服务关闭，登录操作已中断",
                    result_unknown=True,
                    updated_at=_now_iso(),
                )
                _write_login_state_locked(pid, updated)
        except (OSError, CleanroomException):
            pass
        finally:
            with contextlib.suppress(Exception):
                lease.release()
            _unregister_lease(lease)


def prepare_startup() -> None:
    """在应用 lifespan 启动时重置退出标志，兼容单进程多生命周期重启与测试复用。"""
    global _shutdown_completed
    with _shutdown_lock:
        _shutdown_completed = False
        _shutdown_event.clear()


def recover_on_startup() -> dict[str, Any]:
    """启动恢复：档案 tombstone/孤儿目录、安装中断状态、登录非终态与 staging 清理。"""
    prepare_startup()
    warnings: list[dict[str, Any]] = []
    try:
        profile_result = cli_profiles.recover_profiles_on_startup(PROVIDER)
        warnings.extend(profile_result.get("warnings", []))
    except CleanroomException:
        warnings.append({"code": "CLI_PROFILE_CONFIG_INVALID"})
    lease: cli_profiles.LockLease | None = None
    try:
        lease = cli_profiles.try_acquire_provider_lock(
            PROVIDER, op="startup_recover", hard_timeout_sec=60
        )
    except CleanroomException:
        lease = None
    if lease is None:
        warnings.append({"code": "CLI_INSTALL_LOCK_HELD"})
    else:
        _register_lease(lease)
        try:
            root = _ensure_libtv_tools_dir()
            state = _read_install_state()
            if state.get("state") == "running":
                _write_install_state(
                    {
                        **state,
                        "state": "interrupted",
                        "message": "上次安装被中断，请重新安装",
                        "updated_at": _now_iso(),
                    }
                )
            _cleanup_stale_stages(root)
        except (OSError, CleanroomException):
            warnings.append({"code": "CLI_INSTALL_RECOVERY_FAILED"})
        finally:
            with contextlib.suppress(Exception):
                lease.release()
            _unregister_lease(lease)
    try:
        metadata = cli_profiles.read_metadata(PROVIDER)
    except CleanroomException:
        metadata = {"profiles": []}
    for record in metadata["profiles"]:
        pid = record["profile_id"]
        if pid == cli_profiles.DEFAULT_PROFILE_ID:
            continue
        if not _login_state_exists(pid):
            continue
        login_lease: cli_profiles.LockLease | None = None
        try:
            login_lease = cli_profiles.try_acquire_profile_lock(
                PROVIDER, pid, op="startup_recover", hard_timeout_sec=60
            )
        except CleanroomException:
            login_lease = None
        if login_lease is None:
            warnings.append({"code": "CLI_LOGIN_LOCK_HELD", "profile_id": pid})
            continue
        _register_lease(login_lease)
        try:
            state = _read_login_state(pid)
            if state.get("state") in _NON_TERMINAL_LOGIN_STATES:
                updated = _idle_login_state(pid)
                updated.update(state)
                updated.update(
                    state="interrupted",
                    captcha_required=False,
                    code_sent=False,
                    code_expires_at=None,
                    error_code=None,
                    message="服务重启，登录操作已中断",
                    result_unknown=True,
                    updated_at=_now_iso(),
                )
                _write_login_state_locked(pid, updated)
        except (OSError, CleanroomException):
            warnings.append({"code": "CLI_LOGIN_RECOVERY_FAILED", "profile_id": pid})
        finally:
            with contextlib.suppress(Exception):
                login_lease.release()
            _unregister_lease(login_lease)
    return {"provider": PROVIDER, "warnings": warnings, "ok": True}


def shutdown() -> None:
    """幂等退出：终止自有进程、清 staging、落中断状态、仅释放自有 owner_token 锁。"""
    global _shutdown_completed
    with _shutdown_lock:
        if _shutdown_completed:
            return
        _shutdown_completed = True
    _shutdown_event.set()
    with _login_control:
        entries = list(_active_logins.values())
    for entry in entries:
        entry.cancel_event.set()
        entry.request_cancel()
    deadline = time.monotonic() + 3.0
    for entry in entries:
        entry.done_event.wait(timeout=max(0.0, deadline - time.monotonic()))
    with _video_jobs_lock:
        video_entries = list(_active_video_jobs.values())
    for ventry in video_entries:
        ventry.request_shutdown()
    video_deadline = time.monotonic() + 3.0
    for ventry in video_entries:
        ventry.done_event.wait(timeout=max(0.0, video_deadline - time.monotonic()))
    with _install_control_lock:
        install_thread = _install_thread
        install_cancel = _install_cancel_event
    if install_cancel is not None:
        install_cancel.set()
    if install_thread is not None and install_thread.is_alive():
        install_thread.join(timeout=3.0)
    with contextlib.suppress(Exception):
        _mark_passive_login_states_interrupted()
    with _login_control:
        _oauth_links.clear()
    try:
        root = _libtv_tools_root()
        if root.exists() and not _is_link(root):
            _cleanup_stale_stages(root)
    except (OSError, CleanroomException):
        pass
    with _owned_leases_lock:
        leases = list(_owned_leases)
    for lease in leases:
        with contextlib.suppress(Exception):
            lease.release()
        _unregister_lease(lease)


# ---------------------------------------------------------------------------
# QIN-828: LibTV CLI 视频生成（档案 L3 活跃互斥、Schema 校验、画布四象限、--run 执行）
# ---------------------------------------------------------------------------

MAX_BYTES_VIDEO_STDOUT = 512 * 1024
MAX_BYTES_VIDEO_STDERR = 64 * 1024
MAX_BYTES_PROJECT_LIST = 256 * 1024
TIMEOUT_MODEL_SCHEMA_SECONDS = 12.0
TIMEOUT_PROJECT_CMD_SECONDS = 25.0
MAX_PROJECT_LIST_PAGES = 50
PROJECT_LIST_PAGE_SIZE = 20
_CANVAS_SAFE_RE = re.compile(r"[^A-Za-z0-9_-]+")
_SENSITIVE_TOKEN_RE = re.compile(
    r"(?i)(bearer\s+[A-Za-z0-9._\-]+|token[\"'\s:=]+[A-Za-z0-9._\-]{8,}|1[3-9]\d{9})"
)


def _sanitize_cli_error(text: str, *, max_len: int = 240) -> str:
    cleaned = _strip_ansi(str(text or "")).strip()
    cleaned = _SENSITIVE_TOKEN_RE.sub("[REDACTED]", cleaned)
    cleaned = re.sub(r"[A-Za-z]:\\[^\s\"']+|/(?:Users|home|root|var|tmp)/[^\s\"']+", "<path>", cleaned)
    cleaned = " ".join(cleaned.split())
    return cleaned[:max_len]


def _ensure_profile_readable(profile_id: str) -> str:
    """只读预检档案存在且未进入删除态（不占档案写锁，防并发预检自锁）。"""
    pid = cli_profiles.validate_profile_id(profile_id)
    if pid == cli_profiles.DEFAULT_PROFILE_ID:
        return pid
    metadata = cli_profiles.read_metadata(PROVIDER)
    record = cli_profiles._find_profile(metadata, pid)
    if record is None or record.get("status") == _STATE_DELETING:
        raise CleanroomException(
            400,
            "VIDEO_PROVIDER_CREDENTIALS_MISSING",
            f"LibTV CLI 档案 {pid} 不存在或已删除，请在设置页重新选择档案",
        )
    return pid


def is_shutdown() -> bool:
    """返回服务是否已进入关停态。"""
    return _shutdown_event.is_set()


def register_active_video_job(job_id: str, profile_id: str) -> _ActiveVideoJob:
    """在同一把 L3 namespace_lock 内校验非 deleting 并登记活跃视频任务（消除 TOCTOU）。"""
    _ensure_not_shutdown()
    pid = cli_profiles.validate_profile_id(profile_id)
    namespace = cli_profiles.namespace_for(PROVIDER)
    with storage.namespace_lock(namespace):
        if pid != cli_profiles.DEFAULT_PROFILE_ID:
            metadata = cli_profiles._load_metadata(PROVIDER)
            record = cli_profiles._find_profile(metadata, pid)
            if record is None or record.get("status") == _STATE_DELETING:
                raise CleanroomException(
                    400,
                    "VIDEO_PROVIDER_CREDENTIALS_MISSING",
                    f"LibTV CLI 档案 {pid} 不存在或正在删除",
                )
        with _video_jobs_lock:
            existing = _active_video_jobs.get(job_id)
            if existing is not None:
                return existing
            entry = _ActiveVideoJob(job_id, pid)
            _active_video_jobs[job_id] = entry
            return entry


def unregister_active_video_job(job_id: str) -> None:
    """移除活跃视频任务句柄并通知等待方回收完成。"""
    with _video_jobs_lock:
        entry = _active_video_jobs.pop(job_id, None)
    if entry is not None:
        entry.detach()
        entry.done_event.set()


def cancel_video_generation(job_id: str) -> bool:
    """取消指定运行中的 LibTV 视频任务并立即终止进程树。"""
    with _video_jobs_lock:
        entry = _active_video_jobs.get(job_id)
    if entry is None:
        return False
    entry.request_cancel()
    return True


def canvas_name_for_project(project_id: str) -> str:
    """生成符合 GNS-2026 纯 ASCII 命名规范与确定性截断的画布名。"""
    raw = str(project_id or "").strip()
    safe = _CANVAS_SAFE_RE.sub("_", raw).strip("_") or "project"
    candidate = f"GW-{safe}"
    if len(candidate) <= 48:
        return candidate
    digest = hashlib.sha256(raw.encode("utf-8")).hexdigest()[:8]
    return f"GW-{safe[:36]}_{digest}"


def _extract_schema_properties(payload: Any) -> tuple[str | None, dict[str, Any]]:
    """从 `libtv model <key>` 输出的 JSON 提取展示名与参数属性字典。"""
    if not isinstance(payload, dict):
        return None, {}
    spec = payload.get("tool_spec") if isinstance(payload.get("tool_spec"), dict) else payload
    if isinstance(spec.get("data"), dict):
        inner = spec["data"]
        if isinstance(inner.get("tool_spec"), dict):
            spec = inner["tool_spec"]
        elif any(k in inner for k in ("metadata", "input_schema", "parameters", "params", "modelName")):
            spec = inner
    metadata = spec.get("metadata") if isinstance(spec.get("metadata"), dict) else {}
    model_name = None
    for source in (metadata, spec, payload):
        if not isinstance(source, dict):
            continue
        for key in ("modelName", "model_name", "name", "displayName"):
            val = source.get(key)
            if isinstance(val, str) and val.strip():
                model_name = val.strip()
                break
        if model_name:
            break
    props: dict[str, Any] = {}
    for container in (
        spec.get("input_schema"),
        spec.get("inputSchema"),
        spec.get("parameters"),
        spec.get("schema"),
        spec,
    ):
        if not isinstance(container, dict):
            continue
        cand = container.get("properties")
        if isinstance(cand, dict) and cand:
            props = cand
            break
        cand_params = container.get("params")
        if isinstance(cand_params, dict) and cand_params:
            props = cand_params
            break
    # 展平常见 settings.* 嵌套属性（如 settings.properties.duration）
    settings_node = props.get("settings")
    if isinstance(settings_node, dict) and isinstance(settings_node.get("properties"), dict):
        flattened = dict(props)
        for sub_k, sub_v in settings_node["properties"].items():
            flattened.setdefault(f"settings.{sub_k}", sub_v)
        props = flattened
    return model_name, props


def _match_schema_param(
    props: dict[str, Any],
    candidates: tuple[str, ...],
    value: Any,
    *,
    is_numeric: bool = False,
) -> tuple[str, str] | None:
    """按候选键名匹配 schema 声明参数，并校验 enum/数值范围。"""
    lower_map = {str(k).lower(): str(k) for k in props}
    chosen_key: str | None = None
    for cand in candidates:
        if cand in props:
            chosen_key = cand
            break
        matched = lower_map.get(cand.lower())
        if matched is not None:
            chosen_key = matched
            break
    if chosen_key is None:
        return None
    meta = props.get(chosen_key)
    if not isinstance(meta, dict):
        meta = {}
    enum_vals = meta.get("enum") or meta.get("options") or meta.get("values")
    if is_numeric:
        num = float(value)
        formatted = str(int(num)) if num.is_integer() else str(num)
        minimum = meta.get("minimum")
        maximum = meta.get("maximum")
        if isinstance(minimum, (int, float)) and num < float(minimum):
            return None
        if isinstance(maximum, (int, float)) and num > float(maximum):
            return None
        if isinstance(enum_vals, list) and enum_vals:
            matched_enum = None
            for ev in enum_vals:
                if isinstance(ev, (int, float)) and not isinstance(ev, bool) and float(ev) == num:
                    matched_enum = str(int(ev)) if float(ev).is_integer() else str(ev)
                    break
                if isinstance(ev, str):
                    stripped = ev.strip().lower().removesuffix("s")
                    try:
                        if float(stripped) == num:
                            matched_enum = ev.strip()
                            break
                    except ValueError:
                        pass
            if matched_enum is None:
                return None
            return chosen_key, matched_enum
        return chosen_key, formatted
    text_val = str(value).strip()
    if isinstance(enum_vals, list) and enum_vals:
        allowed = [str(ev).strip() for ev in enum_vals]
        if text_val not in allowed:
            return None
    return chosen_key, text_val


def inspect_video_model_schema(
    profile_id: str,
    model_key: str,
    *,
    duration: float,
    aspect_ratio: str,
    timeout_seconds: float = TIMEOUT_MODEL_SCHEMA_SECONDS,
) -> dict[str, Any]:
    """只读执行 `libtv model <model_key>`，解析展示名并严格校验 duration/aspect_ratio 映射。"""
    _ensure_not_shutdown()
    pid = _ensure_profile_readable(profile_id)
    key = str(model_key or "").strip()
    if not key or any(ch.isspace() or ord(ch) < 0x20 for ch in key):
        raise CleanroomException(422, "VIDEO_MODEL_UNSUPPORTED", "所选 LibTV 模型标识不合法")
    executable = _require_executable()
    result = _run_profile_command(
        pid,
        ("model", key),
        timeout_seconds=max(1.0, float(timeout_seconds)),
        max_bytes=MAX_BYTES_MODELS,
        executable=executable,
        shutdown_event=_shutdown_event,
        separate_stderr=True,
        posix_process_group=True,
    )
    if result["reason"] == "timeout":
        raise CleanroomException(503, "CLI_COMMAND_TIMEOUT", "读取 LibTV 模型参数规范超时")
    if result["reason"] is not None or result["returncode"] != 0:
        raise CleanroomException(
            422,
            "VIDEO_MODEL_UNSUPPORTED",
            f"LibTV 模型 {key} 不可用或未在目录中精确命中",
        )
    text = result["output"].decode("utf-8", errors="replace")
    payload = _load_json_payload(text)
    model_name, props = _extract_schema_properties(payload)
    if not model_name or not props:
        raise CleanroomException(
            422,
            "VIDEO_MODEL_UNSUPPORTED",
            f"LibTV 模型 {key} 缺少有效的 tool_spec 参数声明",
        )
    dur_match = _match_schema_param(
        props,
        ("duration", "seconds", "video_duration", "settings.duration", "settings.seconds"),
        duration,
        is_numeric=True,
    )
    if dur_match is None:
        raise CleanroomException(
            422,
            "VIDEO_MODEL_UNSUPPORTED",
            f"LibTV 模型 {model_name} 不支持时长参数（duration={duration}）",
        )
    ratio_match = _match_schema_param(
        props,
        ("ratio", "aspect_ratio", "aspectRatio", "aspect", "settings.ratio", "settings.aspect_ratio"),
        aspect_ratio,
        is_numeric=False,
    )
    if ratio_match is None:
        raise CleanroomException(
            422,
            "VIDEO_MODEL_UNSUPPORTED",
            f"LibTV 模型 {model_name} 不支持宽高比参数（aspect_ratio={aspect_ratio}）",
        )
    param_args = (
        "-s",
        f"{dur_match[0]}={dur_match[1]}",
        "-s",
        f"{ratio_match[0]}={ratio_match[1]}",
    )
    return {
        "model_key": key,
        "model_name": model_name,
        "param_args": list(param_args),
    }


def _read_canvas_map(profile_id: str) -> dict[str, dict[str, Any]]:
    path = cli_profiles.canvas_map_path(PROVIDER, profile_id)
    if not path.exists():
        return {}
    try:
        raw = json.loads(path.read_text(encoding="utf-8"))
    except (OSError, json.JSONDecodeError) as exc:
        raise CleanroomException(
            502, "VIDEO_PROVIDER_FAILED", "LibTV 画布映射文件损坏，已停止以防覆盖"
        ) from exc
    if not isinstance(raw, dict):
        raise CleanroomException(
            502, "VIDEO_PROVIDER_FAILED", "LibTV 画布映射格式无效，已停止以防覆盖"
        )
    projects = raw.get("projects")
    return dict(projects) if isinstance(projects, dict) else {}


def _write_canvas_map_atomic(profile_id: str, projects: dict[str, dict[str, Any]]) -> None:
    path = cli_profiles.canvas_map_path(PROVIDER, profile_id)
    payload = json.dumps(
        {"version": 1, "updated_at": _now_iso(), "projects": projects},
        ensure_ascii=False,
        indent=2,
    )
    fd, tmp_name = tempfile.mkstemp(prefix=".canvas_map_", suffix=".tmp", dir=str(path.parent))
    tmp_path = Path(tmp_name)
    try:
        with os.fdopen(fd, "w", encoding="utf-8") as handle:
            handle.write(payload)
            handle.flush()
            os.fsync(handle.fileno())
        os.replace(tmp_path, path)
    except Exception:
        with contextlib.suppress(OSError):
            tmp_path.unlink(missing_ok=True)
        raise


def _read_local_project_json(cwd: Path) -> str | None:
    proj_file = cwd / ".libtv" / "project.json"
    if _is_link(cwd / ".libtv") or _is_link(proj_file):
        raise CleanroomException(409, "CLI_PROFILE_PATH_UNSAFE", "工作目录画布绑定路径不安全")
    if not proj_file.exists():
        return None
    try:
        data = json.loads(proj_file.read_text(encoding="utf-8"))
    except (OSError, json.JSONDecodeError) as exc:
        raise CleanroomException(
            502, "VIDEO_PROVIDER_FAILED", "工作目录 .libtv/project.json 损坏，已停止"
        ) from exc
    if not isinstance(data, dict):
        return None
    for key in ("projectUuid", "project_uuid", "uuid", "id"):
        val = data.get(key)
        if isinstance(val, str) and val.strip():
            return val.strip()
    return None


def _extract_project_list_page(payload: Any) -> tuple[list[dict[str, Any]], int | None]:
    items: list[dict[str, Any]] = []
    total_pages: int | None = None
    if isinstance(payload, list):
        items = [x for x in payload if isinstance(x, dict)]
        return items, None
    if not isinstance(payload, dict):
        return [], None
    containers = [payload]
    if isinstance(payload.get("data"), dict):
        containers.append(payload["data"])
    if isinstance(payload.get("result"), dict):
        containers.append(payload["result"])
    for box in containers:
        for tp_key in ("totalPages", "total_pages", "pages"):
            tp = box.get(tp_key)
            if isinstance(tp, int) and tp >= 1:
                total_pages = tp
                break
        if total_pages is None:
            total = box.get("total")
            if isinstance(total, int) and total >= 0:
                total_pages = max(1, (total + PROJECT_LIST_PAGE_SIZE - 1) // PROJECT_LIST_PAGE_SIZE)
        for list_key in ("list", "items", "projects", "records", "data"):
            cand = box.get(list_key)
            if isinstance(cand, list):
                items = [x for x in cand if isinstance(x, dict)]
                return items, total_pages
    return items, total_pages


def _extract_project_entry(item: dict[str, Any]) -> tuple[str, str]:
    uuid_val = ""
    for k in ("projectUuid", "project_uuid", "uuid", "id"):
        v = item.get(k)
        if isinstance(v, str) and v.strip():
            uuid_val = v.strip()
            break
    name_val = ""
    for k in ("name", "projectName", "project_name", "title"):
        v = item.get(k)
        if isinstance(v, str) and v.strip():
            name_val = v.strip()
            break
    return uuid_val, name_val


def _list_projects_exact(
    profile_id: str,
    cwd: Path,
    canvas_name: str,
    *,
    executable: str,
    lease: cli_profiles.LockLease,
    cancel_event: threading.Event | None,
    on_process_start: Any,
) -> list[str]:
    """分页遍历 `libtv project list --name <canvas_name>` 至末页，返回精确同名 UUID 列表。"""
    matched_uuids: list[str] = []
    seen_uuids: set[str] = set()
    for page in range(1, MAX_PROJECT_LIST_PAGES + 1):
        if cancel_event is not None and cancel_event.is_set():
            raise _CancelledError()
        res = _run_profile_command(
            profile_id,
            (
                "project",
                "list",
                "--name",
                canvas_name,
                "-p",
                str(page),
                "-s",
                str(PROJECT_LIST_PAGE_SIZE),
            ),
            timeout_seconds=TIMEOUT_PROJECT_CMD_SECONDS,
            max_bytes=MAX_BYTES_PROJECT_LIST,
            executable=executable,
            lease=lease,
            cancel_event=cancel_event,
            shutdown_event=_shutdown_event,
            cwd_override=cwd,
            separate_stderr=True,
            posix_process_group=True,
            on_process_start=on_process_start,
        )
        if res["reason"] in {"cancelled", "shutdown"}:
            raise _CancelledError()
        if res["reason"] is not None or res["returncode"] != 0:
            raise CleanroomException(
                502, "VIDEO_PROVIDER_FAILED", "查询 LibTV 画布列表失败，未提交生成"
            )
        payload = _load_json_payload(res["output"].decode("utf-8", errors="replace"))
        if payload is None:
            raise CleanroomException(
                502, "VIDEO_PROVIDER_FAILED", "LibTV 画布列表响应非有效 JSON"
            )
        items, total_pages = _extract_project_list_page(payload)
        for item in items:
            uid, name = _extract_project_entry(item)
            if uid and name == canvas_name and uid not in seen_uuids:
                seen_uuids.add(uid)
                matched_uuids.append(uid)
        if total_pages is not None and page >= total_pages:
            return matched_uuids
        if len(items) < PROJECT_LIST_PAGE_SIZE:
            return matched_uuids
    raise CleanroomException(
        502, "VIDEO_PROVIDER_FAILED", "LibTV 画布列表分页超过上限，已停止以防重名创建"
    )


def _bind_and_verify_canvas(
    profile_id: str,
    cwd: Path,
    canvas_uuid: str,
    *,
    executable: str,
    lease: cli_profiles.LockLease,
    cancel_event: threading.Event | None,
    on_process_start: Any,
    had_local_before: bool,
) -> None:
    if cancel_event is not None and cancel_event.is_set():
        raise _CancelledError()
    res = _run_profile_command(
        profile_id,
        ("project", "use", canvas_uuid),
        timeout_seconds=TIMEOUT_PROJECT_CMD_SECONDS,
        max_bytes=MAX_BYTES_STATUS,
        executable=executable,
        lease=lease,
        cancel_event=cancel_event,
        shutdown_event=_shutdown_event,
        cwd_override=cwd,
        separate_stderr=True,
        posix_process_group=True,
        on_process_start=on_process_start,
    )
    if res["reason"] in {"cancelled", "shutdown"}:
        if not had_local_before:
            with contextlib.suppress(OSError):
                (cwd / ".libtv" / "project.json").unlink(missing_ok=True)
        raise _CancelledError()
    if res["reason"] is not None or res["returncode"] != 0:
        if not had_local_before:
            with contextlib.suppress(OSError):
                (cwd / ".libtv" / "project.json").unlink(missing_ok=True)
        raise CleanroomException(
            502, "VIDEO_PROVIDER_FAILED", "绑定 LibTV 画布失败，未提交生成"
        )
    verified = _read_local_project_json(cwd)
    if verified != canvas_uuid:
        if not had_local_before:
            with contextlib.suppress(OSError):
                (cwd / ".libtv" / "project.json").unlink(missing_ok=True)
        raise CleanroomException(
            502, "VIDEO_PROVIDER_FAILED", "绑定后核验 .libtv/project.json 不一致，已中止"
        )


def ensure_project_canvas(
    profile_id: str,
    project_id: str,
    *,
    job_id: str | None = None,
    cancel_event: threading.Event | None = None,
) -> str:
    """在短时 (profile_id, project_id) 外部锁内执行画布懒创建四象限状态机。"""
    _ensure_not_shutdown()
    pid = cli_profiles.validate_profile_id(profile_id)
    cwd = build_libtv_cwd(pid, project_id=project_id)
    canvas_name = canvas_name_for_project(project_id)
    executable = _require_executable()
    entry: _ActiveVideoJob | None = None
    if job_id is not None:
        with _video_jobs_lock:
            entry = _active_video_jobs.get(job_id)
    effective_cancel = cancel_event or (entry.cancel_event if entry is not None else None)
    on_proc = entry.attach if entry is not None else None

    lock_path, gate_path = cli_profiles.canvas_lock_paths(PROVIDER, pid, project_id)
    lock_deadline = time.monotonic() + 15.0
    lease: cli_profiles.LockLease | None = None
    while True:
        if effective_cancel is not None and effective_cancel.is_set():
            raise _CancelledError()
        _ensure_not_shutdown()
        try:
            lease = cli_profiles.acquire_lock(
                lock_path, gate_path, op="canvas_bind", hard_timeout_sec=120
            )
            break
        except CleanroomException as exc:
            if exc.code not in {"CLI_LOCK_HOLDER_ALIVE", "CLI_LOCK_BUSY"}:
                raise
            if time.monotonic() >= lock_deadline:
                raise
            time.sleep(0.05)
    if lease is None:
        raise RuntimeError("cli lease missing")
    _register_lease(lease)
    try:
        if effective_cancel is not None and effective_cancel.is_set():
            raise _CancelledError()
        projects_map = _read_canvas_map(pid)
        mapped_entry = projects_map.get(project_id)
        mapped_uuid = str(mapped_entry.get("project_uuid") or "").strip() if isinstance(mapped_entry, dict) else ""
        local_uuid = _read_local_project_json(cwd)

        # Q1: 双有且一致 → 直接复用
        if mapped_uuid and local_uuid:
            if mapped_uuid == local_uuid:
                return mapped_uuid
            # Q2: 双有但冲突 → Fail-closed
            raise CleanroomException(
                502,
                "VIDEO_PROVIDER_FAILED",
                "LibTV 画布映射与工作目录 .libtv/project.json 冲突，已停止以防误覆盖",
            )

        # Q4: 映射无 / 本地有 → Fail-closed（不接管未受管绑定）
        if not mapped_uuid and local_uuid:
            raise CleanroomException(
                502,
                "VIDEO_PROVIDER_FAILED",
                "检测到未受管的本地 .libtv/project.json 绑定，已停止以防串画布",
            )

        # Q3: 映射有 / 本地无 → 分页核验远端存在后重新 use
        if mapped_uuid and not local_uuid:
            matches = _list_projects_exact(
                pid,
                cwd,
                canvas_name,
                executable=executable,
                lease=lease,
                cancel_event=effective_cancel,
                on_process_start=on_proc,
            )
            if mapped_uuid not in matches:
                raise CleanroomException(
                    502,
                    "VIDEO_PROVIDER_FAILED",
                    "已记录的 LibTV 画布在远端未找到，已停止且不自动新建重复画布",
                )
            _bind_and_verify_canvas(
                pid,
                cwd,
                mapped_uuid,
                executable=executable,
                lease=lease,
                cancel_event=effective_cancel,
                on_process_start=on_proc,
                had_local_before=False,
            )
            return mapped_uuid

        # Q5: 双无 → 分页精确查重 → 0 创建 / 1 复用 / >=2 拒绝
        matches = _list_projects_exact(
            pid,
            cwd,
            canvas_name,
            executable=executable,
            lease=lease,
            cancel_event=effective_cancel,
            on_process_start=on_proc,
        )
        if len(matches) >= 2:
            raise CleanroomException(
                502,
                "VIDEO_PROVIDER_FAILED",
                f"LibTV 存在多个同名画布（{canvas_name}），请人工确认后重试",
            )
        if len(matches) == 1:
            target_uuid = matches[0]
        else:
            if effective_cancel is not None and effective_cancel.is_set():
                raise _CancelledError()
            create_res = _run_profile_command(
                pid,
                ("project", "create", canvas_name),
                timeout_seconds=TIMEOUT_PROJECT_CMD_SECONDS,
                max_bytes=MAX_BYTES_STATUS,
                executable=executable,
                lease=lease,
                cancel_event=effective_cancel,
                shutdown_event=_shutdown_event,
                cwd_override=cwd,
                separate_stderr=True,
                posix_process_group=True,
                on_process_start=on_proc,
            )
            if create_res["reason"] in {"cancelled", "shutdown"}:
                raise _CancelledError()
            target_uuid = ""
            if create_res["reason"] is None and create_res["returncode"] == 0:
                created_payload = _load_json_payload(
                    create_res["output"].decode("utf-8", errors="replace")
                )
                if isinstance(created_payload, dict):
                    uid, _ = _extract_project_entry(created_payload)
                    if not uid and isinstance(created_payload.get("data"), dict):
                        uid, _ = _extract_project_entry(created_payload["data"])
                    target_uuid = uid
            if not target_uuid:
                # 响应丢失或超时：仅做一次分页查重核实，绝不二次调用 project create
                recheck = _list_projects_exact(
                    pid,
                    cwd,
                    canvas_name,
                    executable=executable,
                    lease=lease,
                    cancel_event=effective_cancel,
                    on_process_start=on_proc,
                )
                if len(recheck) == 1:
                    target_uuid = recheck[0]
                else:
                    raise CleanroomException(
                        502,
                        "VIDEO_PROVIDER_FAILED",
                        "创建 LibTV 画布失败或响应丢失，已停止且未重复创建",
                    )

        _bind_and_verify_canvas(
            pid,
            cwd,
            target_uuid,
            executable=executable,
            lease=lease,
            cancel_event=effective_cancel,
            on_process_start=on_proc,
            had_local_before=False,
        )
        projects_map[project_id] = {
            "project_uuid": target_uuid,
            "canvas_name": canvas_name,
            "bound_at": _now_iso(),
        }
        _write_canvas_map_atomic(pid, projects_map)
        return target_uuid
    finally:
        if entry is not None:
            entry.detach()
        with contextlib.suppress(Exception):
            lease.release()
        _unregister_lease(lease)


def _extract_first_valid_video_url(urls: Any) -> str | None:
    """从终态 JSON url[] 提取首个格式合法的 https:// 视频地址。"""
    if isinstance(urls, str):
        candidates = [urls]
    elif isinstance(urls, list):
        candidates = urls
    else:
        return None
    for item in candidates:
        if not isinstance(item, str):
            continue
        cleaned = item.strip()
        if (
            not cleaned
            or len(cleaned) > 4096
            or not cleaned.lower().startswith("https://")
            or any(ord(ch) < 0x20 or ch.isspace() for ch in cleaned)
        ):
            continue
        return cleaned
    return None


def run_video_node_generation(
    *,
    job_id: str,
    profile_id: str,
    project_id: str,
    canvas_uuid: str,
    node_key: str,
    prompt: str,
    model_name: str,
    param_args: list[str] | tuple[str, ...],
    timeout_seconds: float,
    cancel_event: threading.Event | None = None,
) -> dict[str, Any]:
    """执行 `libtv node create <node_key> -t video --prompt=<prompt> ... -p <canvas_uuid> --run`。"""
    _ensure_not_shutdown()
    pid = cli_profiles.validate_profile_id(profile_id)
    cwd = build_libtv_cwd(pid, project_id=project_id)
    executable = _require_executable()
    with _video_jobs_lock:
        entry = _active_video_jobs.get(job_id)
    effective_cancel = cancel_event or (entry.cancel_event if entry is not None else None)
    on_proc = entry.attach if entry is not None else None

    argv: tuple[str, ...] = (
        "node",
        "create",
        node_key,
        "-t",
        "video",
        f"--prompt={prompt}",
        "-s",
        f"model={model_name}",
        *[str(a) for a in param_args],
        "-p",
        canvas_uuid,
        "--run",
    )
    try:
        res = _run_profile_command(
            pid,
            argv,
            timeout_seconds=max(1.0, float(timeout_seconds)),
            max_bytes=MAX_BYTES_VIDEO_STDOUT,
            max_stderr_bytes=MAX_BYTES_VIDEO_STDERR,
            executable=executable,
            cancel_event=effective_cancel,
            shutdown_event=_shutdown_event,
            cwd_override=cwd,
            separate_stderr=True,
            posix_process_group=True,
            on_process_start=on_proc,
        )
    finally:
        if entry is not None:
            entry.detach()

    reason = res["reason"]
    if reason == "cancelled":
        return {
            "status": "canceled",
            "error_code": None,
            "error_message": "任务已取消；远端画布节点可能仍在运行，不自动重试",
            "video_url": None,
        }
    if reason == "shutdown":
        return {
            "status": "interrupted",
            "error_code": "VIDEO_CREATE_RESULT_UNKNOWN",
            "error_message": f"服务关闭时 LibTV 生成状态未知；已保留远端节点引用 {canvas_uuid}:{node_key} 且不自动重提",
            "video_url": None,
        }
    if reason in {"timeout", "output_limit", "read_failed", "wait_failed"}:
        return {
            "status": "interrupted",
            "error_code": "VIDEO_CREATE_RESULT_UNKNOWN",
            "error_message": f"LibTV 生成等待中断（{reason}）；已保留远端节点引用 {canvas_uuid}:{node_key} 且不自动重提",
            "video_url": None,
        }

    stdout_text = res["output"].decode("utf-8", errors="replace")
    stderr_text = res.get("stderr", b"").decode("utf-8", errors="replace")
    payload = _load_json_payload(stdout_text)
    if res["returncode"] != 0:
        failed_reason = ""
        if isinstance(payload, dict):
            failed_reason = str(
                payload.get("failedReason")
                or payload.get("error")
                or payload.get("message")
                or ""
            )
        summary = _sanitize_cli_error(failed_reason or stderr_text or f"退出码 {res['returncode']}")
        return {
            "status": "failed",
            "error_code": "VIDEO_PROVIDER_FAILED",
            "error_message": f"LibTV 视频生成失败：{summary or '执行返回非零退出码'}",
            "video_url": None,
        }
    if not isinstance(payload, dict):
        return {
            "status": "interrupted",
            "error_code": "VIDEO_CREATE_RESULT_UNKNOWN",
            "error_message": f"LibTV 未返回有效终态 JSON；已保留远端节点引用 {canvas_uuid}:{node_key} 且不自动重提",
            "video_url": None,
        }
    ok_flag = _coerce_bool(payload.get("ok"))
    status_str = str(payload.get("status") or "").strip().lower()
    if ok_flag is False or status_str in {"failed", "error", "canceled", "cancelled"}:
        summary = _sanitize_cli_error(
            str(payload.get("failedReason") or payload.get("error") or payload.get("message") or status_str)
        )
        return {
            "status": "failed",
            "error_code": "VIDEO_PROVIDER_FAILED",
            "error_message": f"LibTV 视频生成失败：{summary or '远端任务失败'}",
            "video_url": None,
        }
    video_url = _extract_first_valid_video_url(payload.get("url") or payload.get("urls"))
    if not video_url:
        return {
            "status": "failed",
            "error_code": "VIDEO_PROVIDER_RESPONSE_INVALID",
            "error_message": "LibTV 成功终态缺少合法 HTTPS 视频地址，未发布产物",
            "video_url": None,
        }
    return {
        "status": "succeeded",
        "error_code": None,
        "error_message": None,
        "video_url": video_url,
        "node_key": str(payload.get("nodeKey") or node_key),
    }