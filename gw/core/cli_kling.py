# Copyright 2026 qinxuedong (Gods-Workbench Authors)
# SPDX-License-Identifier: FSL-1.1-Apache-2.0
"""可灵（Kling）CLI 受控安装、区域管理、OAuth 登录、状态/模型目录/余额与多账户编排。

设计约束（对齐 QIN-826 设计表 v4）：
- 区域 `cn`（@klingai/cli-cn@0.5.13）与 `global`（@klingai/cli-global@0.5.13）严格显式选择；
- 三条确定性可执行文件解析规则：托管档案仅绑定区受控目录、`default` 优先宿主 PATH 后唯一完好受控区、
  无参 `resolve_executable()` 优先 `default_profile_id` 完好托管区否则回落 `default` 规则；
- L1 锁按区域隔离 `provider_<region>.{lock,gate}`，受控 Node 独立 `L1_node`，L2 复用
  `profile_lock_paths("kling", profile_id)`，严格单向锁序 `L1_kling -> L1_node -> L2 -> L3`；
- 按域落盘 `install_<region>_state.json` 与 `<profile_id>/login_state.json`，绝不落盘 `oauth_url` 或凭据；
- `login_status()` 绝不抢 L2 锁、绝不启动 `who_am_i`，`oauth_url` 300s 内存一次性 `pop` 仅对原发起者交付。
"""

from __future__ import annotations

import contextlib
import dataclasses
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
from datetime import UTC, datetime
from pathlib import Path
from typing import Any
from urllib.parse import urlparse

from gw.core import cli_install, cli_profiles, storage
from gw.core.cli_login import run_limited_process
from gw.core.errors import CleanroomException

PROVIDER = "kling"
KLING_REGIONS = ("cn", "global")
KLING_VERSION = "0.5.13"

NODE_MANAGED_VERSION = "22.24.0"
NODE_REQUIREMENT_TEXT = "^18.17.0 || >=20.3.0"
NODE_ALLOWED_HOSTS = frozenset({"nodejs.org"})
NPM_ALLOWED_HOSTS = frozenset({"registry.npmjs.org"})

VERSION_TIMEOUT_SECONDS = 10
STATUS_TIMEOUT_SECONDS = 30
LOGIN_HARD_TIMEOUT_SECONDS = 600
INSTALL_HARD_TIMEOUT_SECONDS = 300
INSTALL_SOCKET_TIMEOUT_SECONDS = 30.0
OAUTH_URL_TTL_SECONDS = 300.0

VERSION_MAX_BYTES = 8 * 1024
STATUS_MAX_BYTES = 128 * 1024
LOGIN_MAX_BYTES = 64 * 1024
MAX_TARBALL_BYTES = 64 * 1024 * 1024

KLING_MANIFESTS: dict[str, dict[str, Any]] = {
    "cn": {
        "region": "cn",
        "package": "@klingai/cli-cn",
        "version": KLING_VERSION,
        "domain": "klingai.com",
        "label": "中国区（klingai.com）",
        "url": "https://registry.npmjs.org/@klingai/cli-cn/-/cli-cn-0.5.13.tgz",
        "sri": "sha512-iwvXD+EN7Y/WLQBm0BdJXI+MRWx6B2UV8uu9DHnYH8h5APkciK4AeyqVzOJDkrmXezbIQeijuWg4TYe4M9ilUg==",
        "sha512": (
            "8b0bd70fe10ded8fd62d0066d017495c8f8c456c7a076515f2ebbd0c79d81fc87"
            "900f91c88ae007b2a95cce24392b9977b36c841e8a3b968384d87b833d8a552"
        ),
        "size": 419966,
    },
    "global": {
        "region": "global",
        "package": "@klingai/cli-global",
        "version": KLING_VERSION,
        "domain": "kling.ai",
        "label": "非中国区（kling.ai）",
        "url": "https://registry.npmjs.org/@klingai/cli-global/-/cli-global-0.5.13.tgz",
        "sri": "sha512-JL31krSGhAHUodqTwVLx6rw/7PvxXh1wgOJLfvQ4NHQNFvK8eoZ2IyWm/+n6o7kJEEeYW2FXZrkLdCJJAAzauw==",
        "sha512": (
            "24bdf592b4868401d4a1da93c152f1eabc3fecfbf15e1d7080e24b7ef4383474"
            "0d16f2bc7a86762325a6ffe9faa3b9091047985b615766b90b742249000cdabb"
        ),
        "size": 417165,
    },
}

_OAUTH_ALLOWED_ROOT_DOMAINS = ("klingai.com", "kling.ai")
_SEMVER_RE = re.compile(r"v?(\d+)\.(\d+)\.(\d+)(?:[-+][0-9A-Za-z.-]+)?")
_KLING_VERSION_RE = re.compile(
    r"(?:kling(?:-cli)?\s+)?v?(\d+\.\d+\.\d+(?:[-+][0-9A-Za-z.-]+)?)",
    re.IGNORECASE,
)
_URL_RE = re.compile(r"https://[^\s\"'<>)\]]+")
_NOT_LOGGED_IN_HINTS = (
    "尚无登录态",
    "未登录",
    "access_token",
    "not logged in",
    "unauthorized",
    "please run: kling login",
    "请运行: kling login",
    "missing token",
    "no credentials",
)
_EXPECTED_COMMANDS = (
    "text_to_video",
    "image_to_image",
    "image_to_video",
    "omni_ref_video",
)
_REMOTE_OAUTH_HINT = (
    "Windows 本机可直接打开授权链接完成浏览器 OAuth；"
    "远程/NAS 部署若无法访问服务器 127.0.0.1 回调，请管理员在服务器终端按官方指引执行 kling login 完成登录。"
)


@dataclasses.dataclass
class _ActiveInstall:
    job_id: str
    region: str
    action: str
    cancel_event: threading.Event
    process: subprocess.Popen[bytes] | None = None
    thread: threading.Thread | None = None


@dataclasses.dataclass
class _ActiveLogin:
    job_id: str
    profile_id: str
    region: str
    actor_hash: str
    cancel_event: threading.Event
    process: subprocess.Popen[bytes] | None = None
    thread: threading.Thread | None = None
    state_lock: threading.Lock = dataclasses.field(default_factory=threading.Lock)


_install_control = threading.Lock()
_active_installs: dict[str, _ActiveInstall] = {}

_login_control = threading.Lock()
_active_logins: dict[str, _ActiveLogin] = {}
# profile_id -> (actor_hash, job_id, url, expires_monotonic)
_oauth_links: dict[str, tuple[str, str, str, float]] = {}

_homedir_support_lock = threading.Lock()
_homedir_support_cache: bool | None = None


# ---------------------------------------------------------------------------
# 基础工具：时间、脱敏、原子写、路径与进程树清理
# ---------------------------------------------------------------------------


def _now_iso() -> str:
    return (
        datetime.now(UTC)
        .isoformat(timespec="milliseconds")
        .replace("+00:00", "Z")
    )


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


def validate_region(region: Any) -> str:
    text = str(region or "").strip().lower()
    if text not in KLING_MANIFESTS:
        raise CleanroomException(
            400, "CLI_REGION_INVALID", "可灵区域不合法，仅支持 cn 或 global"
        )
    return text


def _atomic_write_json(path: Path, payload: dict[str, Any]) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    if _is_link(path) or _is_link(path.parent):
        raise OSError("状态文件路径包含链接")
    fd, tmp_name = tempfile.mkstemp(
        prefix=f".{path.name}.", suffix=".tmp", dir=str(path.parent)
    )
    tmp_path = Path(tmp_name)
    try:
        raw = json.dumps(payload, ensure_ascii=False, indent=2).encode("utf-8")
        with os.fdopen(fd, "wb") as handle:
            handle.write(raw)
            handle.flush()
            os.fsync(handle.fileno())
        os.replace(tmp_path, path)
    except BaseException:
        with contextlib.suppress(OSError):
            tmp_path.unlink()
        raise


def _read_json_safe(path: Path) -> dict[str, Any] | None:
    try:
        if _is_link(path) or not path.is_file():
            return None
        data = json.loads(path.read_text(encoding="utf-8"))
        return data if isinstance(data, dict) else None
    except (OSError, ValueError):
        return None


def _terminate_process_tree(proc: subprocess.Popen[Any] | None) -> None:
    if proc is None:
        return
    if proc.poll() is not None:
        return
    pid = proc.pid
    if os.name == "nt":
        with contextlib.suppress(OSError, subprocess.SubprocessError):
            subprocess.run(  # noqa: S603  # 仅以参数列表调用受控本地工具，不启用 shell 解析
                ["taskkill", "/PID", str(pid), "/T", "/F"],  # noqa: S607  # 调用系统 PATH 中的受控本地工具，不启用 shell 解析
                stdin=subprocess.DEVNULL,
                stdout=subprocess.DEVNULL,
                stderr=subprocess.DEVNULL,
                shell=False,
                timeout=5,
                creationflags=getattr(subprocess, "CREATE_NO_WINDOW", 0),
            )
        with contextlib.suppress(OSError):
            proc.kill()
        with contextlib.suppress(OSError, subprocess.SubprocessError):
            proc.wait(timeout=2)
        return
    with contextlib.suppress(OSError):
        pgid = os.getpgid(pid)
        os.killpg(pgid, signal.SIGTERM)
    try:
        proc.wait(timeout=2)
        return
    except (OSError, subprocess.SubprocessError):
        pass
    with contextlib.suppress(OSError):
        pgid = os.getpgid(pid)
        os.killpg(pgid, signal.SIGKILL)
    with contextlib.suppress(OSError):
        proc.kill()
    with contextlib.suppress(OSError, subprocess.SubprocessError):
        proc.wait(timeout=2)


def _popen_kwargs(env: dict[str, str], cwd: Path | None = None) -> dict[str, Any]:
    options: dict[str, Any] = {
        "stdin": subprocess.DEVNULL,
        "stdout": subprocess.PIPE,
        "stderr": subprocess.PIPE,
        "shell": False,
        "env": env,
    }
    if cwd is not None:
        options["cwd"] = str(cwd)
    if os.name == "nt":
        options["creationflags"] = getattr(
            subprocess, "CREATE_NEW_PROCESS_GROUP", 0
        ) | getattr(subprocess, "CREATE_NO_WINDOW", 0)
    else:
        options["start_new_session"] = True
    return options


def _minimal_safe_env(
    *,
    home_dir: Path | None = None,
    noninteractive: bool = True,
) -> dict[str, str]:
    allow = (
        ("SystemRoot", "WINDIR", "TEMP", "TMP", "PATH", "PATHEXT", "ComSpec")
        if os.name == "nt"
        else ("PATH", "LANG", "LC_ALL", "TMPDIR")
    )
    env = {k: os.environ[k] for k in allow if k in os.environ}
    # 明确不继承宿主 KLING_* 敏感变量
    for key in list(env):
        if key.upper().startswith("KLING_"):
            env.pop(key, None)
    if home_dir is not None:
        home_text = str(home_dir)
        env["HOME"] = home_text
        env["USERPROFILE"] = home_text
        env["KLING_HOME"] = str(home_dir / ".kling")
        if os.name == "nt" and len(home_text) >= 2 and home_text[1] == ":":
            env["HOMEDRIVE"] = home_text[:2]
            env["HOMEPATH"] = home_text[2:]
    elif os.name == "nt":
        for key in ("USERPROFILE", "HOMEDRIVE", "HOMEPATH", "HOME"):
            if key in os.environ:
                env[key] = os.environ[key]
    else:
        if "HOME" in os.environ:
            env["HOME"] = os.environ["HOME"]
    if noninteractive:
        env["KLING_NONINTERACTIVE"] = "1"
    return env


def _is_official_oauth_url(url: str) -> bool:
    try:
        parsed = urlparse(url)
    except ValueError:
        return False
    if parsed.scheme != "https":
        return False
    if parsed.username is not None or parsed.password is not None:
        return False
    host = (parsed.hostname or "").strip().rstrip(".").lower()
    if not host:
        return False
    return any(
        host == root or host.endswith(f".{root}")
        for root in _OAUTH_ALLOWED_ROOT_DOMAINS
    )


def extract_oauth_url(text: str) -> str | None:
    """从官方 CLI 输出中提取并校验官方 HTTPS 授权地址。"""
    cleaned = re.sub(r"\x1b\[[0-9;]*m", "", text or "")
    for match in _URL_RE.finditer(cleaned):
        candidate = match.group(0).rstrip(".,;:")
        if not _is_official_oauth_url(candidate):
            continue
        parsed = urlparse(candidate)
        if parsed.path and parsed.path != "/":
            return candidate
    return None


# ---------------------------------------------------------------------------
# Node 运行时解析、版本校验与 win-x64 受控安装
# ---------------------------------------------------------------------------


def parse_semver(text: str) -> tuple[int, int, int] | None:
    match = _SEMVER_RE.search(text or "")
    if not match:
        return None
    return int(match.group(1)), int(match.group(2)), int(match.group(3))


def is_node_version_supported(version_text: str | None) -> bool:
    """校验是否满足 ^18.17.0 || >=20.3.0（显式拒绝 19.x）。"""
    parsed = parse_semver(version_text or "")
    if parsed is None:
        return False
    major, minor, _patch = parsed
    if major == 18:
        return minor >= 17
    if major == 19:
        return False
    if major == 20:
        return minor >= 3
    return major >= 21


def _kling_tools_root() -> Path:
    return storage.data_root() / "cli_tools" / PROVIDER


def _node_tools_root() -> Path:
    return storage.data_root() / "cli_tools" / "node"


def _managed_node_exe() -> Path | None:
    """检查独立受控 Node 目录 `<data_root>/cli_tools/node/22.24.0/`。"""
    if not cli_install._supported():
        return None
    try:
        root = _node_tools_root() / NODE_MANAGED_VERSION
        archive = root / "node.zip"
        exe = root / f"node-v{NODE_MANAGED_VERSION}-win-x64" / "node.exe"
        if _is_link(root) or _is_link(archive) or _is_link(exe):
            return None
        if not archive.is_file() or not exe.is_file():
            return None
        with archive.open("rb") as handle:
            if hashlib.file_digest(handle, "sha256").hexdigest() != cli_install._NODE_SHA256:
                return None
        if not exe.resolve().is_relative_to(root.resolve()):
            return None
        return exe
    except OSError:
        return None


def _probe_node_version(node_exe: str | Path) -> str | None:
    try:
        proc = subprocess.Popen(  # noqa: S603  # 仅以参数列表调用受控本地工具，不启用 shell 解析
            [str(node_exe), "-v"],
            **_popen_kwargs(_minimal_safe_env(noninteractive=True)),
        )
        code, stdout_data, reason = run_limited_process(
            proc, VERSION_TIMEOUT_SECONDS, max_bytes=4096
        )
        if reason or code != 0:
            return None
        text = stdout_data.decode("utf-8", errors="replace").strip()
        parsed = parse_semver(text)
        if parsed is None:
            return None
        return f"{parsed[0]}.{parsed[1]}.{parsed[2]}"
    except OSError:
        return None


def resolve_node_runtime() -> dict[str, Any]:
    """按优先级解析 Node：Gemini 只读受控 Node -> 独立受控 Node -> 系统 PATH。"""
    # 1. 只读复用 QIN-706 Gemini 受控 Node（绝不写 Gemini 目录或触碰 _gemini_state）
    gemini_node = cli_install.managed_gemini_node_path()
    if gemini_node is not None:
        version = _probe_node_version(gemini_node)
        if version and is_node_version_supported(version):
            return {
                "available": True,
                "source": "managed_gemini",
                "version": version,
                "executable": str(gemini_node),
                "required": NODE_REQUIREMENT_TEXT,
                "can_auto_install_node": cli_install._supported(),
            }
    # 2. 独立受控 Node
    managed_node = _managed_node_exe()
    if managed_node is not None:
        version = _probe_node_version(managed_node)
        if version and is_node_version_supported(version):
            return {
                "available": True,
                "source": "managed_node",
                "version": version,
                "executable": str(managed_node),
                "required": NODE_REQUIREMENT_TEXT,
                "can_auto_install_node": cli_install._supported(),
            }
    # 3. 系统 PATH Node
    system_node = shutil.which("node")
    if system_node:
        version = _probe_node_version(system_node)
        if version and is_node_version_supported(version):
            return {
                "available": True,
                "source": "system",
                "version": version,
                "executable": system_node,
                "required": NODE_REQUIREMENT_TEXT,
                "can_auto_install_node": cli_install._supported(),
            }
        return {
            "available": False,
            "source": "system_incompatible",
            "version": version,
            "executable": None,
            "required": NODE_REQUIREMENT_TEXT,
            "can_auto_install_node": cli_install._supported(),
        }
    return {
        "available": False,
        "source": "none",
        "version": None,
        "executable": None,
        "required": NODE_REQUIREMENT_TEXT,
        "can_auto_install_node": cli_install._supported(),
    }


def _ensure_node_for_install(
    cancel_check: Any,
    on_stage: Any | None = None,
) -> str:
    """安装前确保合规 Node 可用；win-x64 缺失时持 L1_node 受控下载，支持取消传播。"""
    info = resolve_node_runtime()
    if info["available"] and info["executable"]:
        return str(info["executable"])
    if not cli_install._supported():
        raise CleanroomException(
            409,
            "CLI_NODE_MISSING",
            f"当前平台缺少合规 Node 运行时（需要 {NODE_REQUIREMENT_TEXT}），请按官方指引手动安装 Node 后重试",
        )
    lease = cli_profiles.acquire_provider_lock(
        "node",
        op="install_node",
        hard_timeout_sec=INSTALL_HARD_TIMEOUT_SECONDS,
    )
    stage: Path | None = None
    try:
        # 获锁后二次检查，避免重复下载
        recheck = resolve_node_runtime()
        if recheck["available"] and recheck["executable"]:
            return str(recheck["executable"])
        if cancel_check():
            raise OSError("安装已取消")
        if on_stage is not None:
            on_stage("正在受控下载并校验 Node 22.24.0")
        parent = _node_tools_root()
        parent.mkdir(parents=True, exist_ok=True)
        stage = Path(tempfile.mkdtemp(prefix=".stage-node-", dir=str(parent)))
        archive = stage / "node.zip"
        cli_install.download_fixed_verified(
            cli_install._NODE_URL,
            archive,
            algorithm="sha256",
            expected_digest=cli_install._NODE_SHA256,
            allowed_hosts=NODE_ALLOWED_HOSTS,
            max_bytes=cli_install._MAX_BYTES,
            timeout_seconds=INSTALL_HARD_TIMEOUT_SECONDS,
            socket_timeout_seconds=INSTALL_SOCKET_TIMEOUT_SECONDS,
            cancel_check=cancel_check,
        )
        if cancel_check():
            raise OSError("安装已取消")
        if on_stage is not None:
            on_stage("正在安全解压并校验 Node 运行时")
        cli_install._extract_node(archive, stage)
        node_exe = stage / f"node-v{NODE_MANAGED_VERSION}-win-x64" / "node.exe"
        version = _probe_node_version(node_exe)
        if not version or not is_node_version_supported(version):
            raise OSError("受控 Node 版本校验失败")
        target = parent / NODE_MANAGED_VERSION
        if target.exists() or _is_link(target):
            shutil.rmtree(target, ignore_errors=True)
        os.replace(stage, target)
        stage = None
        return str(target / f"node-v{NODE_MANAGED_VERSION}-win-x64" / "node.exe")
    finally:
        if stage is not None:
            shutil.rmtree(stage, ignore_errors=True)
        lease.release()


def managed_profiles_supported() -> bool:
    """实测当前平台 Node `os.homedir()` 是否尊重 HOME/USERPROFILE 覆盖。"""
    global _homedir_support_cache
    with _homedir_support_lock:
        if _homedir_support_cache is not None:
            return _homedir_support_cache
        node_info = resolve_node_runtime()
        node_exe = node_info.get("executable")
        if not node_exe:
            # 尚未安装 Node 时暂不永久缓存 False，等待安装/探测后重验
            return True
        try:
            with tempfile.TemporaryDirectory(prefix="gw-kling-hd-") as tmp_dir:
                env = _minimal_safe_env(home_dir=Path(tmp_dir), noninteractive=True)
                proc = subprocess.Popen(  # noqa: S603  # 仅以参数列表调用受控本地工具，不启用 shell 解析
                    [str(node_exe), "-e", "console.log(require('os').homedir())"],
                    **_popen_kwargs(env),
                )
                code, out, reason = run_limited_process(proc, 5, max_bytes=4096)
                if reason or code != 0:
                    _homedir_support_cache = False
                    return False
                got = out.decode("utf-8", errors="replace").strip()
                supported = os.path.normcase(os.path.abspath(got)) == os.path.normcase(
                    os.path.abspath(tmp_dir)
                )
                _homedir_support_cache = supported
                return supported
        except OSError:
            return False


def reset_homedir_support_cache() -> None:
    """仅供测试重置平台 homedir 实测缓存。"""
    global _homedir_support_cache
    with _homedir_support_lock:
        _homedir_support_cache = None


# ---------------------------------------------------------------------------
# 受控安装目录校验与三条确定性解析规则
# ---------------------------------------------------------------------------


def managed_region_root(region: str) -> Path:
    clean = validate_region(region)
    return _kling_tools_root() / clean / KLING_VERSION


def managed_installed_entry(region: str) -> tuple[str, Path] | None:
    """校验指定区域受控安装完整性；返回 (node_exe, cli_js_path) 或 None。"""
    clean = validate_region(region)
    manifest = KLING_MANIFESTS[clean]
    try:
        root = managed_region_root(clean)
        archive = root / "kling.tgz"
        cli_js = root / "package" / "dist" / "cli.js"
        pkg_json = root / "package" / "package.json"
        if (
            _is_link(root)
            or _is_link(archive)
            or _is_link(cli_js)
            or _is_link(pkg_json)
        ):
            return None
        if not archive.is_file() or not cli_js.is_file() or not pkg_json.is_file():
            return None
        if archive.stat().st_size > MAX_TARBALL_BYTES:
            return None
        with archive.open("rb") as handle:
            if hashlib.file_digest(handle, "sha512").hexdigest() != manifest["sha512"]:
                return None
        resolved_root = root.resolve()
        if not cli_js.resolve().is_relative_to(resolved_root):
            return None
        node_info = resolve_node_runtime()
        if not node_info["available"] or not node_info["executable"]:
            return None
        return str(node_info["executable"]), cli_js
    except OSError:
        return None


def installed_managed_regions() -> list[str]:
    return [r for r in KLING_REGIONS if managed_installed_entry(r) is not None]


def has_any_managed_install() -> bool:
    return bool(installed_managed_regions())


def _resolve_for_default_profile() -> dict[str, Any]:
    """规则 2：default 档案优先宿主 PATH -> 唯一完好受控区 -> 双区并存返 None + region_ambiguous=True。"""
    path_exe = shutil.which("kling")
    if path_exe:
        return {
            "source": "path",
            "region": None,
            "region_mode": "inherit_installed",
            "region_ambiguous": False,
            "executable": path_exe,
            "node_executable": None,
            "cli_script": None,
            "argv_prefix": [path_exe],
        }
    regions = installed_managed_regions()
    if len(regions) == 1:
        only = regions[0]
        entry = managed_installed_entry(only)
        if entry is not None:
            node_exe, cli_js = entry
            return {
                "source": "managed",
                "region": only,
                "region_mode": "inherit_installed",
                "region_ambiguous": False,
                "executable": str(cli_js),
                "node_executable": node_exe,
                "cli_script": str(cli_js),
                "argv_prefix": [node_exe, str(cli_js)],
            }
    if len(regions) >= 2:
        return {
            "source": "none",
            "region": None,
            "region_mode": "inherit_installed",
            "region_ambiguous": True,
            "executable": None,
            "node_executable": None,
            "cli_script": None,
            "argv_prefix": [],
        }
    return {
        "source": "none",
        "region": None,
        "region_mode": "inherit_installed",
        "region_ambiguous": False,
        "executable": None,
        "node_executable": None,
        "cli_script": None,
        "argv_prefix": [],
    }


def _resolve_for_managed_region(region: str) -> dict[str, Any]:
    """规则 1：托管档案仅解析绑定区受控目录，绝不借用另一区或系统 PATH。"""
    clean = validate_region(region)
    entry = managed_installed_entry(clean)
    if entry is not None:
        node_exe, cli_js = entry
        return {
            "source": "managed",
            "region": clean,
            "region_mode": "bound",
            "region_ambiguous": False,
            "executable": str(cli_js),
            "node_executable": node_exe,
            "cli_script": str(cli_js),
            "argv_prefix": [node_exe, str(cli_js)],
        }
    return {
        "source": "none",
        "region": clean,
        "region_mode": "bound",
        "region_ambiguous": False,
        "executable": None,
        "node_executable": None,
        "cli_script": None,
        "argv_prefix": [],
    }


def resolve_executable() -> str | None:
    """规则 3：无参 find_cli('kling') 优先 default_profile_id 完好托管区，否则回落 default 规则。"""
    try:
        metadata = cli_profiles.read_metadata(PROVIDER)
        default_id = metadata.get("default_profile_id")
        if default_id and default_id != cli_profiles.DEFAULT_PROFILE_ID:
            for item in metadata.get("profiles", []):
                if item.get("profile_id") == default_id and item.get("status") == "active":
                    region = item.get("region")
                    if region in KLING_MANIFESTS:
                        resolved = _resolve_for_managed_region(region)
                        if resolved["executable"]:
                            return str(resolved["executable"])
                    break
    except CleanroomException:
        pass
    fallback = _resolve_for_default_profile()
    return str(fallback["executable"]) if fallback["executable"] else None


def resolve_kling_profile_context(
    profile_id: str | None = None,
) -> dict[str, Any]:
    """供本票与 QIN-827 复用的跨票导出契约：解析目标档案完整执行上下文。"""
    metadata = cli_profiles.read_metadata(PROVIDER)
    pid = (
        cli_profiles.validate_profile_id(profile_id)
        if profile_id is not None
        else str(metadata.get("default_profile_id") or cli_profiles.DEFAULT_PROFILE_ID)
    )
    record: dict[str, Any] | None = None
    for item in metadata.get("profiles", []):
        if item.get("profile_id") == pid:
            record = item
            break
    if record is None:
        raise CleanroomException(404, "CLI_PROFILE_NOT_FOUND", "CLI 档案不存在或已被删除")
    if record.get("status") == "deleting":
        raise CleanroomException(409, "CLI_PROFILE_DELETING", "CLI 档案正在删除中")
    is_default = pid == cli_profiles.DEFAULT_PROFILE_ID
    if is_default:
        resolved = _resolve_for_default_profile()
        cwd = cli_profiles.ensure_default_workspace(PROVIDER)
        env = _minimal_safe_env(home_dir=None, noninteractive=True)
        return {
            "profile_id": pid,
            "kind": "default",
            "region": resolved["region"],
            "region_mode": "inherit_installed",
            "region_ambiguous": resolved["region_ambiguous"],
            "source": resolved["source"],
            "executable": resolved["executable"],
            "node_executable": resolved["node_executable"],
            "cli_script": resolved["cli_script"],
            "argv_prefix": list(resolved["argv_prefix"]),
            "env": env,
            "cwd": str(cwd),
            "managed_profiles_supported": managed_profiles_supported(),
        }
    region = validate_region(record.get("region"))
    resolved = _resolve_for_managed_region(region)
    home_dir, workspace_dir = cli_profiles.ensure_managed_profile_dirs(PROVIDER, pid)
    env = _minimal_safe_env(home_dir=home_dir, noninteractive=True)
    return {
        "profile_id": pid,
        "kind": "managed",
        "region": region,
        "region_mode": "bound",
        "region_ambiguous": False,
        "source": resolved["source"],
        "executable": resolved["executable"],
        "node_executable": resolved["node_executable"],
        "cli_script": resolved["cli_script"],
        "argv_prefix": list(resolved["argv_prefix"]),
        "env": env,
        "cwd": str(workspace_dir),
        "managed_profiles_supported": managed_profiles_supported(),
    }


def kling_cli_ready(profile_id: str | None = None) -> tuple[bool, str | None]:
    """供 QIN-827 复用的无副作用快速就绪判定，返回 (ready, reason_code)。"""
    try:
        ctx = resolve_kling_profile_context(profile_id)
    except CleanroomException as exc:
        return False, exc.code
    if ctx["region_ambiguous"]:
        return False, "CLI_REGION_AMBIGUOUS"
    if not ctx["argv_prefix"]:
        node_info = resolve_node_runtime()
        if not node_info["available"]:
            return False, "CLI_NODE_MISSING"
        return False, "CLI_NOT_INSTALLED"
    return True, None


# ---------------------------------------------------------------------------
# 受控安装 / 升级 / 取消（按区 L1 锁 + 独立 install_<region>_state.json）
# ---------------------------------------------------------------------------


def _install_state_path(region: str) -> Path:
    return _kling_tools_root() / f"install_{validate_region(region)}_state.json"


def _read_install_state(region: str) -> dict[str, Any]:
    clean = validate_region(region)
    data = _read_json_safe(_install_state_path(clean))
    if data is not None:
        return data
    return {
        "job_id": None,
        "region": clean,
        "action": None,
        "state": "idle",
        "stage_message": "",
        "started_at": None,
        "updated_at": None,
        "error_code": None,
        "error_message": None,
    }


def _write_install_state(region: str, state: dict[str, Any]) -> None:
    _atomic_write_json(_install_state_path(region), state)


_EXACT_SEMVER_RE = re.compile(
    r"^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?(?:\+[0-9A-Za-z.-]+)?$"
)
_MANUAL_INSTALL_GUIDE = (
    "官方发行包存在未精确固定版本的第三方运行依赖，工作台已按安全策略降级为手动安装指引："
    "请在宿主机终端确认官方发行包依赖后手动安装 @klingai/cli-cn 或 @klingai/cli-global，再回到本页通过默认档案复用。"
)


def _find_unpinned_dependencies(pkg: dict[str, Any]) -> list[str]:
    unpinned: list[str] = []
    for field in ("dependencies", "optionalDependencies"):
        raw = pkg.get(field)
        if not isinstance(raw, dict):
            continue
        for dep_name, dep_spec in raw.items():
            spec_text = str(dep_spec).strip() if isinstance(dep_spec, str) else ""
            if not spec_text or not _EXACT_SEMVER_RE.fullmatch(spec_text):
                unpinned.append(f"{dep_name}@{spec_text or 'invalid'}")
    return sorted(unpinned)


def _install_preflight_path(region: str) -> Path:
    return _kling_tools_root() / f"install_{region}_preflight.json"


def _inspect_manifest_unpinned_dependencies(
    region: str, manifest: dict[str, Any]
) -> list[str]:
    """前置依赖固定性检查：结合清单元数据与本地同版本预检缓存，返回未精确固定依赖列表。"""
    unpinned = _find_unpinned_dependencies(manifest)
    if unpinned:
        return unpinned
    cached = _read_json_safe(_install_preflight_path(region))
    if (
        cached
        and cached.get("version") == manifest.get("version")
        and isinstance(cached.get("unpinned_dependencies"), list)
    ):
        return [
            str(item)
            for item in cached["unpinned_dependencies"]
            if isinstance(item, str) and item.strip()
        ]
    return []


def _record_unpinned_preflight(region: str, version: str, unpinned: list[str]) -> None:
    with contextlib.suppress(OSError):
        _atomic_write_json(
            _install_preflight_path(region),
            {
                "region": region,
                "version": version,
                "unpinned_dependencies": list(unpinned),
                "updated_at": _now_iso(),
            },
        )


def _check_tarball_dependencies(stage: Path, *, region: str | None = None) -> None:
    pkg_path = stage / "package" / "package.json"
    if not pkg_path.is_file() or _is_link(pkg_path):
        raise CleanroomException(
            409, "CLI_INSTALL_UNSUPPORTED", "发行包缺少 package.json，已降级为手动指引"
        )
    try:
        pkg = json.loads(pkg_path.read_text(encoding="utf-8"))
    except (OSError, ValueError) as exc:
        raise CleanroomException(
            409, "CLI_INSTALL_UNSUPPORTED", "发行包元数据损坏，已降级为手动指引"
        ) from exc
    unpinned = _find_unpinned_dependencies(pkg)
    if unpinned:
        if region in KLING_MANIFESTS:
            _record_unpinned_preflight(
                region, str(KLING_MANIFESTS[region]["version"]), unpinned
            )
        raise CleanroomException(
            409,
            "CLI_INSTALL_UNSUPPORTED",
            f"官方发行包包含未固定第三方运行依赖（{', '.join(unpinned[:5])}），已降级为手动安装指引",
        )


def install_plan() -> dict[str, Any]:
    """返回安装计划、两区状态、Node 运行时状态与可安装性。"""
    node_info = resolve_node_runtime()
    can_install_node = bool(node_info["can_auto_install_node"])
    node_ok = bool(node_info["available"] or can_install_node)
    regions_info: dict[str, Any] = {}
    any_unsupported = False
    missing_node_guide = (
        f"当前主机缺少满足要求的 Node.js（需要 {node_info['required']}）"
        "且不支持自动托管安装，请先按官方指引手动安装 Node.js 与可灵 CLI。"
    )
    for region in KLING_REGIONS:
        manifest = KLING_MANIFESTS[region]
        entry = managed_installed_entry(region)
        state = _read_install_state(region)
        unpinned = _inspect_manifest_unpinned_dependencies(region, manifest)
        if unpinned:
            region_installability = "unsupported"
            region_block_reason: str | None = "unpinned_dependencies"
            any_unsupported = True
        elif node_ok:
            region_installability = "available"
            region_block_reason = None
        else:
            region_installability = "missing_node"
            region_block_reason = "missing_node"
        with _install_control:
            running = region in _active_installs
        if unpinned:
            region_manual_guide: str | None = _MANUAL_INSTALL_GUIDE
        elif region_installability == "missing_node":
            region_manual_guide = missing_node_guide
        else:
            region_manual_guide = None
        regions_info[region] = {
            "region": region,
            "label": manifest["label"],
            "package": manifest["package"],
            "version": manifest["version"],
            "domain": manifest["domain"],
            "url": manifest["url"],
            "integrity": manifest["sri"],
            "size_bytes": manifest["size"],
            "target_hint": f"<data_root>/cli_tools/kling/{region}/{manifest['version']}/",
            "installed": entry is not None,
            "installed_version": manifest["version"] if entry is not None else None,
            "upgrade_available": False,
            "installability": region_installability,
            "block_reason": region_block_reason,
            "unpinned_dependencies": unpinned,
            "manual_guide": region_manual_guide,
            "running": running,
            "task": state,
        }
    if any_unsupported:
        installability = "unsupported"
        block_reason: str | None = "unpinned_dependencies"
        top_manual_guide: str | None = _MANUAL_INSTALL_GUIDE
    elif node_ok:
        installability = "available"
        block_reason = None
        top_manual_guide = None
    else:
        installability = "missing_node"
        block_reason = "missing_node"
        top_manual_guide = missing_node_guide
    return {
        "provider": PROVIDER,
        "platform": sys.platform,
        "arch": platform.machine().lower(),
        "installability": installability,
        "block_reason": block_reason,
        "manual_guide": top_manual_guide,
        "node": {
            "available": node_info["available"],
            "source": node_info["source"],
            "version": node_info["version"],
            "required": node_info["required"],
            "can_auto_install_node": can_install_node,
        },
        "installed_regions": installed_managed_regions(),
        "regions": regions_info,
        "impact": "仅下载固定版本 npm 官方 tarball 并解压至受控数据目录，不执行 npm 脚本、不安装全局命令、不修改系统 PATH。",
    }


def _install_worker(
    active: _ActiveInstall,
    lease: cli_profiles.LockLease,
) -> None:
    region = active.region
    manifest = KLING_MANIFESTS[region]
    state = _read_install_state(region)
    stage: Path | None = None

    def _update(
        new_state: str,
        message: str,
        *,
        error_code: str | None = None,
        error_message: str | None = None,
    ) -> None:
        state["state"] = new_state
        state["stage_message"] = message
        state["updated_at"] = _now_iso()
        state["error_code"] = error_code
        state["error_message"] = error_message
        with contextlib.suppress(OSError):
            _write_install_state(region, state)

    def _canceled() -> bool:
        return active.cancel_event.is_set()

    try:
        lease.heartbeat()
        node_exe = _ensure_node_for_install(
            _canceled,
            on_stage=lambda msg: _update("downloading_verifying", msg),
        )
        if _canceled():
            _update("canceled", "安装已取消")
            return
        _update(
            "downloading_verifying",
            f"正在下载并校验 {manifest['package']}@{manifest['version']}",
        )
        parent = _kling_tools_root() / region
        parent.mkdir(parents=True, exist_ok=True)
        stage = Path(tempfile.mkdtemp(prefix=f".stage-{region}-", dir=str(parent)))
        archive = stage / "kling.tgz"
        cli_install.download_fixed_verified(
            manifest["url"],
            archive,
            algorithm="sha512",
            expected_digest=manifest["sha512"],
            allowed_hosts=NPM_ALLOWED_HOSTS,
            max_bytes=MAX_TARBALL_BYTES,
            expected_size=manifest["size"],
            timeout_seconds=INSTALL_HARD_TIMEOUT_SECONDS,
            socket_timeout_seconds=INSTALL_SOCKET_TIMEOUT_SECONDS,
            cancel_check=_canceled,
        )
        lease.heartbeat()
        if _canceled():
            _update("canceled", "安装已取消")
            return
        _update("extracting_verifying", "正在安全解压并校验依赖树与版本")
        cli_install.extract_tgz_safe(
            archive,
            stage,
            max_members=10_000,
            max_total_bytes=256 * 1024 * 1024,
            max_depth=16,
            max_ratio=100.0,
            required_top_dir="package",
        )
        _check_tarball_dependencies(stage, region=region)
        if _canceled():
            _update("canceled", "安装已取消")
            return
        cli_js = stage / "package" / "dist" / "cli.js"
        if not cli_js.is_file() or _is_link(cli_js):
            raise OSError("发行包缺少 dist/cli.js 入口")
        proc = subprocess.Popen(  # noqa: S603  # 仅以参数列表调用受控本地工具，不启用 shell 解析
            [node_exe, str(cli_js), "--version"],
            **_popen_kwargs(_minimal_safe_env(noninteractive=True)),
        )
        active.process = proc
        try:
            code, out, reason = run_limited_process(
                proc, VERSION_TIMEOUT_SECONDS, max_bytes=VERSION_MAX_BYTES
            )
        finally:
            active.process = None
        if _canceled():
            _update("canceled", "安装已取消")
            return
        version_text = out.decode("utf-8", errors="replace").strip()
        if reason or code != 0 or manifest["version"] not in version_text:
            raise OSError("受控可灵 CLI 版本校验失败")
        target = managed_region_root(region)
        if target.exists() or _is_link(target):
            shutil.rmtree(target, ignore_errors=True)
        os.replace(stage, target)
        stage = None
        _update("done", f"已完成 {manifest['package']}@{manifest['version']} 受控安装")
    except CleanroomException as exc:
        if _canceled():
            _update("canceled", "安装已取消")
        else:
            _update("failed", exc.message, error_code=exc.code, error_message=exc.message)
    except Exception as exc:  # noqa: BLE001
        if _canceled():
            _update("canceled", "安装已取消")
        else:
            _update(
                "failed",
                f"安装失败：{exc}",
                error_code="CLI_INSTALL_FAILED",
                error_message=str(exc)[:200],
            )
    finally:
        if stage is not None:
            shutil.rmtree(stage, ignore_errors=True)
        with _install_control:
            if _active_installs.get(region) is active:
                _active_installs.pop(region, None)
        lease.release()


def start_install(region: str, action: str = "install") -> dict[str, Any]:
    """受控安装或升级指定区域可灵 CLI（按区域 L1 锁串行）。"""
    clean = validate_region(region)
    if action not in {"install", "upgrade"}:
        raise CleanroomException(400, "CLI_INSTALL_ACTION_INVALID", "不支持的安装操作")
    # 未固定第三方运行依赖前置同步拒装（降级手动指引）
    unpinned = _inspect_manifest_unpinned_dependencies(clean, KLING_MANIFESTS[clean])
    if unpinned:
        raise CleanroomException(
            409,
            "CLI_INSTALL_UNSUPPORTED",
            f"官方发行包包含未固定第三方运行依赖（{', '.join(unpinned[:5])}），已降级为手动安装指引",
        )
    # 非 win-x64 且缺少合规 Node 直接拒装
    node_info = resolve_node_runtime()
    if not node_info["available"] and not node_info["can_auto_install_node"]:
        raise CleanroomException(
            409,
            "CLI_NODE_MISSING",
            f"当前平台缺少合规 Node 运行时（需要 {NODE_REQUIREMENT_TEXT}），请按官方指引手动安装 Node 后重试",
        )
    # 若目标区已安装且完整
    if managed_installed_entry(clean) is not None:
        if action == "install":
            return {
                "region": clean,
                "action": action,
                "state": "skipped",
                "message": f"该区域已存在完好的受控版本 {KLING_VERSION}，已跳过重复安装",
                "version": KLING_VERSION,
                "job_id": None,
            }
        return {
            "region": clean,
            "action": action,
            "state": "already_latest",
            "message": f"该区域已是清单最新版本 {KLING_VERSION}",
            "version": KLING_VERSION,
            "job_id": None,
        }
    with _install_control:
        if clean in _active_installs:
            raise CleanroomException(
                409, "CLI_INSTALL_IN_PROGRESS", f"可灵 {clean} 区域正在安装中，请稍候"
            )
    lease = cli_profiles.try_acquire_provider_lock(
        PROVIDER,
        op=f"install_{clean}",
        scope=clean,
        hard_timeout_sec=INSTALL_HARD_TIMEOUT_SECONDS,
    )
    if lease is None:
        if cli_profiles.is_provider_lock_held(PROVIDER, scope=clean):
            raise CleanroomException(
                409, "CLI_INSTALL_IN_PROGRESS", f"可灵 {clean} 区域正在安装中，请稍候"
            )
        raise CleanroomException(409, "CLI_LOCK_BUSY", "安装锁繁忙，请稍后重试")
    # 缺 Node 且 win-x64 且另一区域正持 L1_node 时，提前返 409 CLI_LOCK_HOLDER_ALIVE
    if not node_info["available"] and cli_profiles.is_provider_lock_held("node"):
        lease.release()
        raise CleanroomException(
            409,
            "CLI_LOCK_HOLDER_ALIVE",
            "受控 Node 运行时正由另一安装任务持有，请稍后重试",
        )
    job_id = f"kling_inst_{clean}_{secrets.token_hex(6)}"
    now = _now_iso()
    state = {
        "job_id": job_id,
        "region": clean,
        "action": action,
        "state": "downloading_verifying",
        "stage_message": f"正在准备 {KLING_MANIFESTS[clean]['package']}@{KLING_VERSION}",
        "started_at": now,
        "updated_at": now,
        "error_code": None,
        "error_message": None,
    }
    active = _ActiveInstall(
        job_id=job_id,
        region=clean,
        action=action,
        cancel_event=threading.Event(),
    )
    handed_off = False
    try:
        _write_install_state(clean, state)
        with _install_control:
            _active_installs[clean] = active
        thread = threading.Thread(
            target=_install_worker,
            args=(active, lease),
            name=f"gw-kling-install-{clean}",
            daemon=True,
        )
        active.thread = thread
        thread.start()
        handed_off = True
    except BaseException as exc:
        if not handed_off:
            with _install_control:
                if _active_installs.get(clean) is active:
                    _active_installs.pop(clean, None)
            lease.release()
        if isinstance(exc, CleanroomException):
            raise
        if isinstance(exc, OSError):
            raise CleanroomException(
                503, "CLI_STATE_WRITE_FAILED", f"安装状态落盘失败：{exc}"
            ) from exc
        raise
    return {
        "region": clean,
        "action": action,
        "state": state["state"],
        "message": state["stage_message"],
        "version": KLING_VERSION,
        "job_id": job_id,
    }


def cancel_install(region: str, job_id: str | None = None) -> dict[str, Any]:
    """取消指定区域进行中的安装任务（不抢 L1 锁，同步传播至 L1_node）。"""
    clean = validate_region(region)
    with _install_control:
        active = _active_installs.get(clean)
    if active is None:
        current = _read_install_state(clean)
        return {
            "region": clean,
            "canceled": False,
            "job_id": current.get("job_id"),
            "state": current.get("state", "idle"),
        }
    if job_id is not None and active.job_id != job_id:
        raise CleanroomException(
            409, "CLI_INSTALL_JOB_MISMATCH", "安装任务标识与当前进行中任务不匹配"
        )
    active.cancel_event.set()
    _terminate_process_tree(active.process)
    return {
        "region": clean,
        "canceled": True,
        "job_id": active.job_id,
        "state": "canceled",
    }


# ---------------------------------------------------------------------------
# 受控命令执行、版本探测、状态、模型目录与账户余额
# ---------------------------------------------------------------------------


def _read_stream_bounded(stream: Any, limit: int, out_buf: bytearray, flag: list[bool]) -> None:
    if stream is None:
        return
    try:
        while True:
            chunk = stream.read(8192)
            if not chunk:
                break
            remaining = limit - len(out_buf)
            if remaining > 0:
                out_buf.extend(chunk[:remaining])
                if len(chunk) > remaining:
                    flag[0] = True
            else:
                flag[0] = True
    except OSError:
        pass
    finally:
        with contextlib.suppress(OSError):
            stream.close()


def _run_kling_command(
    argv_prefix: list[str],
    args: list[str],
    *,
    env: dict[str, str],
    cwd: Path | None,
    timeout_seconds: int,
    max_bytes: int,
) -> tuple[int, str, str, str | None]:
    """执行固定参数可灵命令（有界流式读取），返回 (returncode, stdout, stderr, limit_reason)。"""
    proc = subprocess.Popen(  # noqa: S603  # 仅以参数列表调用受控本地工具，不启用 shell 解析
        [*argv_prefix, *args],
        **_popen_kwargs(env, cwd=cwd),
    )
    out_buf = bytearray()
    err_buf = bytearray()
    out_trunc = [False]
    err_trunc = [False]
    t_out = threading.Thread(
        target=_read_stream_bounded,
        args=(proc.stdout, max_bytes, out_buf, out_trunc),
        daemon=True,
    )
    t_err = threading.Thread(
        target=_read_stream_bounded,
        args=(proc.stderr, max_bytes, err_buf, err_trunc),
        daemon=True,
    )
    t_out.start()
    t_err.start()
    try:
        proc.wait(timeout=timeout_seconds)
        t_out.join(timeout=2)
        t_err.join(timeout=2)
        rc = proc.returncode if proc.returncode is not None else 1
        truncated = out_trunc[0] or err_trunc[0]
        out_text = out_buf.decode("utf-8", errors="replace")
        err_text = err_buf.decode("utf-8", errors="replace")
        return rc, out_text, err_text, ("output_truncated" if truncated else None)
    except subprocess.TimeoutExpired:
        _terminate_process_tree(proc)
        t_out.join(timeout=1)
        t_err.join(timeout=1)
        return -1, "", "", "timeout"


def probe_version() -> dict[str, Any]:
    """供 POST /api/cli/probe/kling 与 cli_adapters.probe_version('kling') 复用。"""
    ctx = resolve_kling_profile_context(None)
    if ctx["region_ambiguous"]:
        return {
            "provider": PROVIDER,
            "state": "ambiguous",
            "version": None,
            "message": "已同时安装中国区与非中国区受控包，请指定档案或区域后再检测",
        }
    if not ctx["argv_prefix"]:
        return {
            "provider": PROVIDER,
            "state": "missing",
            "version": None,
            "message": "未发现可用的可灵 CLI",
        }
    rc, stdout_text, stderr_text, reason = _run_kling_command(
        ctx["argv_prefix"],
        ["--version"],
        env=ctx["env"],
        cwd=Path(ctx["cwd"]),
        timeout_seconds=VERSION_TIMEOUT_SECONDS,
        max_bytes=VERSION_MAX_BYTES,
    )
    if reason == "timeout":
        return {
            "provider": PROVIDER,
            "state": "failed",
            "version": None,
            "message": "可灵 CLI 版本检测超时",
        }
    combined = f"{stdout_text}\n{stderr_text}".strip()
    match = _KLING_VERSION_RE.search(combined)
    if rc == 0 and match:
        return {
            "provider": PROVIDER,
            "state": "ready",
            "version": match.group(1),
            "message": None,
        }
    return {
        "provider": PROVIDER,
        "state": "failed",
        "version": None,
        "message": "可灵 CLI 版本检测失败",
    }


def _extract_json_payload(text: str) -> dict[str, Any] | None:
    stripped = (text or "").strip()
    if not stripped:
        return None
    try:
        parsed = json.loads(stripped)
        return parsed if isinstance(parsed, dict) else None
    except ValueError:
        pass
    start = stripped.find("{")
    end = stripped.rfind("}")
    if start != -1 and end > start:
        try:
            parsed = json.loads(stripped[start : end + 1])
            return parsed if isinstance(parsed, dict) else None
        except ValueError:
            return None
    return None


def _looks_not_logged_in(stdout_text: str, stderr_text: str) -> bool:
    combined = f"{stdout_text}\n{stderr_text}".lower()
    return any(hint in combined for hint in _NOT_LOGGED_IN_HINTS)


def _unwrap_cli_envelope(payload: dict[str, Any]) -> dict[str, Any]:
    """解包官方 @klingai/cli-cn {ok, status, body} 响应信封，同时兼容平铺旧格式。"""
    body = payload.get("body")
    return body if isinstance(body, dict) else payload


def _sanitize_who_am_i_identity(payload: dict[str, Any]) -> str | None:
    """仅提取白名单展示字段并经 cli_profiles.mask_account() 不可逆脱敏。"""
    body = _unwrap_cli_envelope(payload)
    containers = [body] if body is payload else [body, payload]
    candidates: list[Any] = []
    for container in containers:
        for key in ("display_name", "nickname", "account_label", "username", "user_name"):
            if key in container:
                candidates.append(container.get(key))
        user_obj = (
            container.get("user")
            or container.get("account")
            or container.get("profile")
        )
        if isinstance(user_obj, dict):
            for key in ("display_name", "nickname", "account_label", "username", "name"):
                if key in user_obj:
                    candidates.append(user_obj.get(key))
    for raw in candidates:
        if isinstance(raw, str) and raw.strip():
            return cli_profiles.mask_account(raw.strip())
    return None


def _normalize_command_spec(spec: Any) -> dict[str, Any] | None:
    """将单条命令规格统一为含 models 与 params（并保留常见顶层参数键）的结构化字典。"""
    if isinstance(spec, list):
        return {"models": list(spec), "params": {}}
    if not isinstance(spec, dict):
        return None
    models = spec.get("models")
    params: dict[str, Any] = {}
    nested = spec.get("params") or spec.get("parameters")
    if isinstance(nested, dict):
        for k, v in nested.items():
            if isinstance(k, str):
                params[k] = v
    for k, v in spec.items():
        if k in {"models", "params", "parameters"} or not isinstance(k, str):
            continue
        if k not in params:
            params[k] = v
    if not isinstance(models, list) and not params:
        return None
    entry: dict[str, Any] = {
        "models": list(models) if isinstance(models, list) else [],
        "params": params,
    }
    for common_key in ("modes", "aspect_ratios", "durations"):
        if common_key in params:
            entry[common_key] = params[common_key]
    return entry


def _extract_model_catalog(payload: dict[str, Any]) -> dict[str, Any]:
    """从 who_am_i 结构化提取各生成命令的模型与参数规格（兼容官方 body.availableModels 与既有平铺结构）。"""
    commands_out: dict[str, Any] = {}
    body = _unwrap_cli_envelope(payload)
    containers = [body] if body is payload else [body, payload]
    sources: list[Any] = []
    for container in containers:
        for key in (
            "availableModels",
            "available_models",
            "commands",
            "capabilities",
            "models",
            "tools",
            "catalog",
        ):
            val = container.get(key)
            if isinstance(val, dict):
                sources.append(val)
    for src in sources:
        for cmd_name, spec in src.items():
            if not isinstance(cmd_name, str) or cmd_name in commands_out:
                continue
            normalized = _normalize_command_spec(spec)
            if normalized is not None:
                commands_out[cmd_name] = normalized
    # 也检查顶层（含 body 顶层）直接以命令名作为键的结构
    for container in containers:
        for cmd_name in _EXPECTED_COMMANDS:
            if cmd_name not in commands_out and isinstance(
                container.get(cmd_name), (dict, list)
            ):
                normalized = _normalize_command_spec(container[cmd_name])
                if normalized is not None:
                    commands_out[cmd_name] = normalized
    return commands_out


def _run_who_am_i_unlocked(ctx: dict[str, Any]) -> dict[str, Any]:
    """调用 who_am_i 并判定 logged_in: True | False | None（调用方须已持 L2 锁）。"""
    if not ctx["argv_prefix"]:
        return {
            "logged_in": None,
            "login_reason": "cli_not_installed",
            "masked_account": None,
            "payload": None,
            "commands": {},
        }
    rc, out, err, reason = _run_kling_command(
        ctx["argv_prefix"],
        ["who_am_i"],
        env=ctx["env"],
        cwd=Path(ctx["cwd"]),
        timeout_seconds=STATUS_TIMEOUT_SECONDS,
        max_bytes=STATUS_MAX_BYTES,
    )
    if reason == "timeout":
        return {
            "logged_in": None,
            "login_reason": "timeout",
            "masked_account": None,
            "payload": None,
            "commands": {},
        }
    if rc == 0:
        payload = _extract_json_payload(out)
        if payload is None:
            return {
                "logged_in": None,
                "login_reason": "invalid_output",
                "masked_account": None,
                "payload": None,
                "commands": {},
            }
        body = _unwrap_cli_envelope(payload)
        if payload.get("ok") is False:
            if _looks_not_logged_in(out, err) or payload.get("status") in (401, 403):
                return {
                    "logged_in": False,
                    "login_reason": "not_logged_in",
                    "masked_account": None,
                    "payload": payload,
                    "commands": {},
                }
            return {
                "logged_in": None,
                "login_reason": "probe_failed",
                "masked_account": None,
                "payload": payload,
                "commands": {},
            }
        if (
            payload.get("logged_in") is False
            or payload.get("authenticated") is False
            or body.get("logged_in") is False
            or body.get("authenticated") is False
        ):
            return {
                "logged_in": False,
                "login_reason": "not_logged_in",
                "masked_account": None,
                "payload": payload,
                "commands": {},
            }
        return {
            "logged_in": True,
            "login_reason": "ok",
            "masked_account": _sanitize_who_am_i_identity(payload),
            "payload": payload,
            "commands": _extract_model_catalog(payload),
        }
    if _looks_not_logged_in(out, err):
        return {
            "logged_in": False,
            "login_reason": "not_logged_in",
            "masked_account": None,
            "payload": None,
            "commands": {},
        }
    return {
        "logged_in": None,
        "login_reason": "probe_failed",
        "masked_account": None,
        "payload": None,
        "commands": {},
    }


def status_overview(profile_id: str = cli_profiles.DEFAULT_PROFILE_ID) -> dict[str, Any]:
    """探测指定档案的运行环境、版本、区域与登录状态（持 L2 锁）。"""
    ctx = resolve_kling_profile_context(profile_id)
    pid = ctx["profile_id"]
    node_info = resolve_node_runtime()
    lease = cli_profiles.try_acquire_profile_lock(
        PROVIDER, pid, op="status", hard_timeout_sec=STATUS_TIMEOUT_SECONDS * 2
    )
    if lease is None:
        raise CleanroomException(409, "CLI_PROFILE_BUSY", "该档案正在执行其他操作，请稍候")
    try:
        version: str | None = None
        if ctx["argv_prefix"]:
            rc_v, out_v, err_v, reason_v = _run_kling_command(
                ctx["argv_prefix"],
                ["--version"],
                env=ctx["env"],
                cwd=Path(ctx["cwd"]),
                timeout_seconds=VERSION_TIMEOUT_SECONDS,
                max_bytes=VERSION_MAX_BYTES,
            )
            if not reason_v and rc_v == 0:
                m = _KLING_VERSION_RE.search(f"{out_v}\n{err_v}")
                if m:
                    version = m.group(1)
        who = _run_who_am_i_unlocked(ctx)
        logged_in = who["logged_in"]
        status_label = (
            "logged_in"
            if logged_in is True
            else ("logged_out" if logged_in is False else "unknown")
        )
        with contextlib.suppress(CleanroomException, OSError):
            cli_profiles.record_profile_status(
                PROVIDER,
                pid,
                last_status=status_label,
                masked_account=who["masked_account"],
            )
        if ctx["region_ambiguous"]:
            env_state = "ambiguous"
        elif ctx["source"] == "managed":
            env_state = "ready_managed"
        elif ctx["source"] == "path":
            env_state = "ready_path"
        elif not node_info["available"] and not node_info["can_auto_install_node"]:
            env_state = "missing_node"
        else:
            env_state = "not_installed"
        upgrade_available = bool(
            ctx["source"] == "managed" and version and version != KLING_VERSION
        )
        return {
            "provider": PROVIDER,
            "profile_id": pid,
            "kind": ctx["kind"],
            "read_only": pid == cli_profiles.DEFAULT_PROFILE_ID,
            "platform": sys.platform,
            "arch": platform.machine().lower(),
            "env_state": env_state,
            "cli_source": ctx["source"],
            "version": version,
            "region": ctx["region"],
            "region_mode": ctx["region_mode"],
            "region_ambiguous": ctx["region_ambiguous"],
            "upgrade_available": upgrade_available,
            "managed_profiles_supported": ctx["managed_profiles_supported"],
            "node": {
                "available": node_info["available"],
                "source": node_info["source"],
                "version": node_info["version"],
                "required": node_info["required"],
            },
            "logged_in": logged_in,
            "login_reason": who["login_reason"],
            "masked_account": who["masked_account"],
            "remote_hint": _REMOTE_OAUTH_HINT,
        }
    finally:
        lease.release()


def kling_get_model_schema(
    profile_id: str | None = None,
) -> dict[str, Any]:
    """供本票与 QIN-827 复用的模型目录查询（持 L2 锁实时调用 who_am_i）。"""
    ctx = resolve_kling_profile_context(profile_id)
    pid = ctx["profile_id"]
    if ctx["region_ambiguous"]:
        raise CleanroomException(
            409, "CLI_REGION_AMBIGUOUS", "已同时安装双区受控包，请指定档案或区域"
        )
    if not ctx["argv_prefix"]:
        raise CleanroomException(409, "CLI_NOT_INSTALLED", "可灵 CLI 尚未安装")
    lease = cli_profiles.try_acquire_profile_lock(
        PROVIDER, pid, op="models", hard_timeout_sec=STATUS_TIMEOUT_SECONDS * 2
    )
    if lease is None:
        raise CleanroomException(409, "CLI_PROFILE_BUSY", "该档案正在执行其他操作，请稍候")
    try:
        who = _run_who_am_i_unlocked(ctx)
        if who["logged_in"] is False:
            raise CleanroomException(
                401, "CLI_NOT_LOGGED_IN", "可灵 CLI 当前未登录，请先完成 OAuth 登录"
            )
        if who["logged_in"] is not True:
            raise CleanroomException(
                503,
                "CLI_MODELS_PROBE_FAILED",
                f"读取可灵模型目录失败（{who['login_reason']}）",
            )
        commands = who["commands"]
        if not commands:
            raise CleanroomException(
                503,
                "CLI_MODELS_PARSE_FAILED",
                "who_am_i 返回中未解析到可用模型与参数规格",
            )
        return {
            "provider": PROVIDER,
            "profile_id": pid,
            "region": ctx["region"],
            "region_mode": ctx["region_mode"],
            "commands": commands,
        }
    finally:
        lease.release()


def account_overview(profile_id: str = cli_profiles.DEFAULT_PROFILE_ID) -> dict[str, Any]:
    """读取会员类型与灵感值余额（持 L2 锁，严格白名单脱敏）。"""
    ctx = resolve_kling_profile_context(profile_id)
    pid = ctx["profile_id"]
    if ctx["region_ambiguous"]:
        raise CleanroomException(
            409, "CLI_REGION_AMBIGUOUS", "已同时安装双区受控包，请指定档案或区域"
        )
    if not ctx["argv_prefix"]:
        raise CleanroomException(409, "CLI_NOT_INSTALLED", "可灵 CLI 尚未安装")
    lease = cli_profiles.try_acquire_profile_lock(
        PROVIDER, pid, op="account", hard_timeout_sec=STATUS_TIMEOUT_SECONDS * 2
    )
    if lease is None:
        raise CleanroomException(409, "CLI_PROFILE_BUSY", "该档案正在执行其他操作，请稍候")
    try:
        rc, out, err, reason = _run_kling_command(
            ctx["argv_prefix"],
            ["account"],
            env=ctx["env"],
            cwd=Path(ctx["cwd"]),
            timeout_seconds=STATUS_TIMEOUT_SECONDS,
            max_bytes=STATUS_MAX_BYTES,
        )
        if reason == "timeout":
            raise CleanroomException(504, "CLI_ACCOUNT_TIMEOUT", "读取可灵账户余额超时")
        if rc != 0:
            if _looks_not_logged_in(out, err):
                raise CleanroomException(
                    401, "CLI_NOT_LOGGED_IN", "可灵 CLI 当前未登录，无法读取账户余额"
                )
            raise CleanroomException(503, "CLI_ACCOUNT_FAILED", "读取可灵账户余额失败")
        payload = _extract_json_payload(out)
        if payload is None:
            raise CleanroomException(
                503, "CLI_ACCOUNT_PARSE_FAILED", "可灵账户输出格式无法解析"
            )
        nested = payload.get("account") if isinstance(payload.get("account"), dict) else {}
        merged = {**nested, **payload}
        allowed = (
            "membership_type",
            "plan_name",
            "credits_balance",
            "inspiration_balance",
            "currency",
            "expires_at",
        )
        sanitized: dict[str, Any] = {}
        for key in allowed:
            if key in merged and merged[key] is not None:
                val = merged[key]
                if isinstance(val, (str, int, float, bool)):
                    sanitized[key] = val
        return {
            "provider": PROVIDER,
            "profile_id": pid,
            "region": ctx["region"],
            "region_mode": ctx["region_mode"],
            "account": sanitized,
        }
    finally:
        lease.release()


# ---------------------------------------------------------------------------
# OAuth 登录 / 状态查询（不抢 L2、不跑 who_am_i）/ 取消 / 退出
# ---------------------------------------------------------------------------


def _login_state_path(profile_id: str) -> Path:
    pid = cli_profiles.validate_profile_id(profile_id)
    return cli_profiles.profile_dir(PROVIDER, pid) / "login_state.json"


def _read_login_state(profile_id: str) -> dict[str, Any]:
    pid = cli_profiles.validate_profile_id(profile_id)
    data = _read_json_safe(_login_state_path(pid))
    if data is not None:
        return data
    return {
        "job_id": None,
        "profile_id": pid,
        "region": None,
        "state": "idle",
        "actor_hash": None,
        "started_at": None,
        "updated_at": None,
        "logged_in": None,
        "login_reason": None,
        "masked_account": None,
        "remote_hint": _REMOTE_OAUTH_HINT,
    }


def _write_login_state(profile_id: str, state: dict[str, Any]) -> None:
    safe_state = {k: v for k, v in state.items() if k != "oauth_url"}
    _atomic_write_json(_login_state_path(profile_id), safe_state)


def _public_login_state(state: dict[str, Any]) -> dict[str, Any]:
    return {
        "job_id": state.get("job_id"),
        "profile_id": state.get("profile_id"),
        "region": state.get("region"),
        "state": state.get("state", "idle"),
        "started_at": state.get("started_at"),
        "updated_at": state.get("updated_at"),
        "logged_in": state.get("logged_in"),
        "login_reason": state.get("login_reason"),
        "masked_account": state.get("masked_account"),
        "remote_hint": state.get("remote_hint") or _REMOTE_OAUTH_HINT,
    }


def _login_worker(
    active: _ActiveLogin,
    ctx: dict[str, Any],
    lease: cli_profiles.LockLease,
) -> None:
    pid = active.profile_id
    state = _read_login_state(pid)

    def _save() -> None:
        with active.state_lock:
            state["updated_at"] = _now_iso()
            with contextlib.suppress(OSError):
                _write_login_state(pid, state)

    env = dict(ctx["env"])
    # 登录过程需允许官方 CLI 打印 OAuth 授权链接并等待回调
    env.pop("KLING_NONINTERACTIVE", None)
    buf_lines: list[str] = []
    captured_bytes = 0
    url_found = False

    try:
        proc = subprocess.Popen(  # noqa: S603  # 仅以参数列表调用受控本地工具，不启用 shell 解析
            [*ctx["argv_prefix"], "login"],
            stdin=subprocess.DEVNULL,
            stdout=subprocess.PIPE,
            stderr=subprocess.STDOUT,
            shell=False,
            env=env,
            cwd=ctx["cwd"],
            **(
                {
                    "creationflags": getattr(subprocess, "CREATE_NEW_PROCESS_GROUP", 0)
                    | getattr(subprocess, "CREATE_NO_WINDOW", 0)
                }
                if os.name == "nt"
                else {"start_new_session": True}
            ),
        )
        active.process = proc

        def _reader() -> None:
            nonlocal captured_bytes, url_found
            if proc.stdout is None:
                raise RuntimeError("login subprocess stdout unavailable")
            for raw_line in iter(proc.stdout.readline, b""):
                if captured_bytes < LOGIN_MAX_BYTES:
                    chunk = raw_line[: LOGIN_MAX_BYTES - captured_bytes]
                    captured_bytes += len(chunk)
                    text = chunk.decode("utf-8", errors="replace")
                    buf_lines.append(text)
                    if not url_found:
                        found = extract_oauth_url(text)
                        if found:
                            url_found = True
                            if active.cancel_event.is_set():
                                continue
                            with _login_control:
                                _oauth_links[pid] = (
                                    active.actor_hash,
                                    active.job_id,
                                    found,
                                    time.monotonic() + OAUTH_URL_TTL_SECONDS,
                                )
                            with active.state_lock:
                                if not active.cancel_event.is_set():
                                    state["state"] = "awaiting_auth"
                                    state["updated_at"] = _now_iso()
                                    with contextlib.suppress(OSError):
                                        _write_login_state(pid, state)

        reader = threading.Thread(target=_reader, daemon=True)
        reader.start()

        deadline = time.monotonic() + LOGIN_HARD_TIMEOUT_SECONDS
        last_hb = time.monotonic()
        timed_out = False
        while proc.poll() is None:
            if active.cancel_event.is_set():
                _terminate_process_tree(proc)
                break
            now_m = time.monotonic()
            if now_m >= deadline:
                timed_out = True
                _terminate_process_tree(proc)
                break
            if now_m - last_hb >= 10.0:
                lease.heartbeat()
                last_hb = now_m
            time.sleep(0.1)
        reader.join(timeout=2)
        active.process = None

        # 登录结束立即清内存 OAuth 链接
        with _login_control:
            _oauth_links.pop(pid, None)

        if active.cancel_event.is_set():
            with active.state_lock:
                state["state"] = "canceled"
                state["logged_in"] = False
                state["login_reason"] = "canceled"
                state["updated_at"] = _now_iso()
                with contextlib.suppress(OSError):
                    _write_login_state(pid, state)
            return
        if timed_out:
            with active.state_lock:
                state["state"] = "timeout"
                state["logged_in"] = None
                state["login_reason"] = "timeout"
                state["updated_at"] = _now_iso()
                with contextlib.suppress(OSError):
                    _write_login_state(pid, state)
            return

        # 退出后、释放 L2 锁之前串行执行 who_am_i 复检（绝不仅凭退出码判成功）
        lease.heartbeat()
        who = _run_who_am_i_unlocked(ctx)
        # 复检期间若已收到取消信号，取消态严格优先于 logged_in 落盘
        with active.state_lock:
            if active.cancel_event.is_set():
                state["state"] = "canceled"
                state["logged_in"] = False
                state["login_reason"] = "canceled"
                state["updated_at"] = _now_iso()
                with contextlib.suppress(OSError):
                    _write_login_state(pid, state)
                return
            state["logged_in"] = who["logged_in"]
            state["login_reason"] = who["login_reason"]
            state["masked_account"] = who["masked_account"]
            if who["logged_in"] is True:
                state["state"] = "logged_in"
            elif who["logged_in"] is False:
                state["state"] = "failed"
            else:
                state["state"] = "unknown"
            state["updated_at"] = _now_iso()
            with contextlib.suppress(OSError):
                _write_login_state(pid, state)
        status_label = (
            "logged_in"
            if who["logged_in"] is True
            else ("logged_out" if who["logged_in"] is False else "unknown")
        )
        with contextlib.suppress(CleanroomException, OSError):
            cli_profiles.record_profile_status(
                PROVIDER,
                pid,
                last_status=status_label,
                masked_account=who["masked_account"],
            )
    except Exception:  # noqa: BLE001
        with _login_control:
            _oauth_links.pop(pid, None)
        with active.state_lock:
            if active.cancel_event.is_set():
                state["state"] = "canceled"
                state["logged_in"] = False
                state["login_reason"] = "canceled"
            else:
                state["state"] = "failed"
                state["logged_in"] = None
                state["login_reason"] = "login_error"
            state["updated_at"] = _now_iso()
            with contextlib.suppress(OSError):
                _write_login_state(pid, state)
    finally:
        with _login_control:
            if _active_logins.get(pid) is active:
                _active_logins.pop(pid, None)
            _oauth_links.pop(pid, None)
        lease.release()


def start_login(profile_id: str, actor_hash: str) -> dict[str, Any]:
    """发起托管档案 OAuth 登录（拒绝 default，热启动返 409 CLI_LOGIN_IN_PROGRESS）。"""
    pid = cli_profiles.validate_profile_id(profile_id)
    if pid == cli_profiles.DEFAULT_PROFILE_ID:
        raise CleanroomException(
            400,
            "CLI_PROFILE_DEFAULT_READONLY",
            "默认档案仅用于只读复用服务器既有登录态，请新建或切换托管档案后再登录",
        )
    ctx = resolve_kling_profile_context(pid)
    if not ctx["argv_prefix"]:
        raise CleanroomException(
            409,
            "CLI_NOT_INSTALLED",
            f"请先完成 {ctx['region']} 区域可灵 CLI 受控安装后再登录",
        )
    with _login_control:
        existing = _active_logins.get(pid)
        if existing is not None:
            raise CleanroomException(
                409,
                "CLI_LOGIN_IN_PROGRESS",
                f"该档案已有进行中的登录任务（{existing.job_id}）",
            )
    lease = cli_profiles.try_acquire_profile_lock(
        PROVIDER,
        pid,
        op="login",
        hard_timeout_sec=LOGIN_HARD_TIMEOUT_SECONDS + 60,
    )
    if lease is None:
        raise CleanroomException(409, "CLI_PROFILE_BUSY", "该档案正在执行其他操作，请稍候")
    job_id = f"kling_login_{secrets.token_hex(6)}"
    now = _now_iso()
    state = {
        "job_id": job_id,
        "profile_id": pid,
        "region": ctx["region"],
        "state": "starting",
        "actor_hash": actor_hash,
        "started_at": now,
        "updated_at": now,
        "logged_in": None,
        "login_reason": None,
        "masked_account": None,
        "remote_hint": _REMOTE_OAUTH_HINT,
    }
    active = _ActiveLogin(
        job_id=job_id,
        profile_id=pid,
        region=str(ctx["region"]),
        actor_hash=actor_hash,
        cancel_event=threading.Event(),
    )
    handed_off = False
    try:
        _write_login_state(pid, state)
        with _login_control:
            _active_logins[pid] = active
        thread = threading.Thread(
            target=_login_worker,
            args=(active, ctx, lease),
            name=f"gw-kling-login-{pid}",
            daemon=True,
        )
        active.thread = thread
        thread.start()
        handed_off = True
    except BaseException as exc:
        if not handed_off:
            with _login_control:
                if _active_logins.get(pid) is active:
                    _active_logins.pop(pid, None)
                _oauth_links.pop(pid, None)
            lease.release()
        if isinstance(exc, CleanroomException):
            raise
        if isinstance(exc, OSError):
            raise CleanroomException(
                503, "CLI_STATE_WRITE_FAILED", f"登录状态落盘失败：{exc}"
            ) from exc
        raise
    return {
        **_public_login_state(state),
        "running": True,
        "oauth_url": None,
        "read_only": False,
    }


def login_status(profile_id: str, actor_hash: str) -> dict[str, Any]:
    """只读登录态快照：绝不抢 L2 锁、绝不启 who_am_i；非发起者 403 且不消费链接。"""
    pid = cli_profiles.validate_profile_id(profile_id)
    state = _read_login_state(pid)
    recorded_actor = state.get("actor_hash")
    if recorded_actor and recorded_actor != actor_hash:
        raise CleanroomException(
            403, "CLI_LOGIN_FORBIDDEN", "该登录操作仅对发起主体可见"
        )
    oauth_url: str | None = None
    with _login_control:
        active = pid in _active_logins
        link = _oauth_links.get(pid)
        if link is not None:
            link_actor, link_job, link_url, expires_at = link
            if time.monotonic() > expires_at:
                _oauth_links.pop(pid, None)
            elif (
                link_actor == actor_hash
                and (not state.get("job_id") or link_job == state.get("job_id"))
            ):
                oauth_url = link_url
                _oauth_links.pop(pid, None)
    public = _public_login_state(state)
    public["profile_id"] = pid
    public["running"] = active
    public["oauth_url"] = oauth_url
    public["read_only"] = pid == cli_profiles.DEFAULT_PROFILE_ID
    return public


def cancel_login(
    profile_id: str, actor_hash: str, job_id: str | None = None
) -> dict[str, Any]:
    """双分支取消登录：有内存句柄不抢 L2 直接中止；无句柄核验 L2 锁与落盘态。"""
    pid = cli_profiles.validate_profile_id(profile_id)
    with _login_control:
        active = _active_logins.get(pid)
    # 分支 A：内存有活跃句柄
    if active is not None:
        if active.actor_hash != actor_hash:
            raise CleanroomException(
                403, "CLI_LOGIN_FORBIDDEN", "仅允许发起该登录的治理用户取消任务"
            )
        if job_id is not None and active.job_id != job_id:
            raise CleanroomException(
                409, "CLI_LOGIN_JOB_MISMATCH", "登录任务标识与当前进行中任务不匹配"
            )
        active.cancel_event.set()
        with _login_control:
            _oauth_links.pop(pid, None)
        _terminate_process_tree(active.process)
        with active.state_lock:
            cur = _read_login_state(pid)
            if cur.get("job_id") in (None, active.job_id):
                cur["job_id"] = active.job_id
                cur["profile_id"] = pid
                cur["region"] = active.region
                cur["actor_hash"] = active.actor_hash
                cur["state"] = "canceled"
                cur["logged_in"] = False
                cur["login_reason"] = "canceled"
                cur["updated_at"] = _now_iso()
                with contextlib.suppress(OSError):
                    _write_login_state(pid, cur)
        return {
            "profile_id": pid,
            "job_id": active.job_id,
            "canceled": True,
            "state": "canceled",
        }
    # 分支 B：内存无活跃句柄，须在持 L2 锁内重读并复核状态/归属/job_id
    lock_path, gate_path = cli_profiles.profile_lock_paths(PROVIDER, pid)
    if cli_profiles.is_lock_held_alive(lock_path, gate_path):
        raise CleanroomException(
            409, "CLI_LOCK_HOLDER_ALIVE", "该档案登录锁仍由存活进程持有"
        )
    lease = cli_profiles.acquire_profile_lock(PROVIDER, pid, op="cancel_login")
    try:
        state = _read_login_state(pid)
        recorded_actor = state.get("actor_hash")
        if recorded_actor and recorded_actor != actor_hash:
            raise CleanroomException(
                403, "CLI_LOGIN_FORBIDDEN", "仅允许发起该登录的治理用户取消任务"
            )
        if state.get("state") not in {"starting", "awaiting_auth"}:
            return {
                "profile_id": pid,
                "job_id": state.get("job_id"),
                "canceled": False,
                "state": state.get("state", "idle"),
            }
        if job_id is not None and state.get("job_id") != job_id:
            raise CleanroomException(
                409, "CLI_LOGIN_JOB_MISMATCH", "登录任务标识与当前任务不匹配"
            )
        state["state"] = "canceled"
        state["logged_in"] = False
        state["login_reason"] = "canceled"
        state["updated_at"] = _now_iso()
        _write_login_state(pid, state)
        return {
            "profile_id": pid,
            "job_id": state.get("job_id"),
            "canceled": True,
            "state": "canceled",
        }
    finally:
        lease.release()


def logout(profile_id: str) -> dict[str, Any]:
    """退出托管档案登录并执行 who_am_i + .credentials 双复检（拒绝 default）。"""
    pid = cli_profiles.validate_profile_id(profile_id)
    if pid == cli_profiles.DEFAULT_PROFILE_ID:
        raise CleanroomException(
            400,
            "CLI_PROFILE_DEFAULT_READONLY",
            "默认档案仅用于只读复用服务器既有登录态，禁止通过工作台退出",
        )
    ctx = resolve_kling_profile_context(pid)
    if not ctx["argv_prefix"]:
        raise CleanroomException(409, "CLI_NOT_INSTALLED", "可灵 CLI 尚未安装")
    lease = cli_profiles.try_acquire_profile_lock(
        PROVIDER, pid, op="logout", hard_timeout_sec=STATUS_TIMEOUT_SECONDS * 2
    )
    if lease is None:
        raise CleanroomException(409, "CLI_PROFILE_BUSY", "该档案正在执行其他操作，请稍候")
    try:
        rc, _out, _err, reason = _run_kling_command(
            ctx["argv_prefix"],
            ["logout"],
            env=ctx["env"],
            cwd=Path(ctx["cwd"]),
            timeout_seconds=STATUS_TIMEOUT_SECONDS,
            max_bytes=STATUS_MAX_BYTES,
        )
        if reason == "timeout":
            raise CleanroomException(504, "CLI_LOGOUT_TIMEOUT", "退出可灵登录超时，状态未知")
        if rc != 0:
            raise CleanroomException(503, "CLI_LOGOUT_FAILED", "退出可灵登录失败，状态未知")
        # 双复检：who_am_i 未登录 且 托管 .credentials 已清理
        who = _run_who_am_i_unlocked(ctx)
        home_dir, _ = cli_profiles.ensure_managed_profile_dirs(PROVIDER, pid)
        cred_file = home_dir / ".kling" / ".credentials"
        cred_exists = cred_file.exists() or _is_link(cred_file)
        if who["logged_in"] is False and cred_exists:
            # 凭据由 CLI 负责清理；若首次 logout 后仍残留，再重试一次 logout 复检
            _run_kling_command(
                ctx["argv_prefix"],
                ["logout"],
                env=ctx["env"],
                cwd=Path(ctx["cwd"]),
                timeout_seconds=STATUS_TIMEOUT_SECONDS,
                max_bytes=STATUS_MAX_BYTES,
            )
            who = _run_who_am_i_unlocked(ctx)
            cred_exists = cred_file.exists() or _is_link(cred_file)
        if who["logged_in"] is True:
            raise CleanroomException(
                503, "CLI_LOGOUT_INCOMPLETE", "退出后复检仍显示已登录，请检查本机凭据"
            )
        if who["logged_in"] is None:
            raise CleanroomException(
                503, "CLI_LOGOUT_UNKNOWN", "退出后复检失败，登录状态未知"
            )
        if cred_exists:
            raise CleanroomException(
                503,
                "CLI_LOGOUT_INCOMPLETE",
                "退出后复检发现托管凭据文件仍残留，退出未完成，请重试",
            )
        with _login_control:
            _oauth_links.pop(pid, None)
        prev_state = _read_login_state(pid)
        _write_login_state(
            pid,
            {
                "job_id": None,
                "profile_id": pid,
                "region": ctx["region"],
                "state": "logged_out",
                "actor_hash": prev_state.get("actor_hash"),
                "started_at": prev_state.get("started_at"),
                "updated_at": _now_iso(),
                "logged_in": False,
                "login_reason": "logged_out",
                "masked_account": None,
                "remote_hint": _REMOTE_OAUTH_HINT,
            },
        )
        with contextlib.suppress(CleanroomException, OSError):
            cli_profiles.record_profile_status(
                PROVIDER, pid, last_status="logged_out", masked_account=None
            )
        return {
            "provider": PROVIDER,
            "profile_id": pid,
            "logged_in": False,
            "credentials_present": False,
            "verified": True,
        }
    finally:
        lease.release()


# ---------------------------------------------------------------------------
# 多账户档案封装
# ---------------------------------------------------------------------------


def _format_profiles_payload(
    metadata: dict[str, Any], *, managed_supported: bool
) -> dict[str, Any]:
    default_id = metadata.get("default_profile_id") or cli_profiles.DEFAULT_PROFILE_ID
    profiles = [
        {
            **item,
            "is_default": item.get("profile_id") == default_id,
        }
        for item in metadata.get("profiles", [])
    ]
    return {
        **metadata,
        "profiles": profiles,
        "managed_profiles_supported": managed_supported,
    }


def list_profiles() -> dict[str, Any]:
    metadata = cli_profiles.read_metadata(PROVIDER)
    return _format_profiles_payload(
        metadata, managed_supported=managed_profiles_supported()
    )


def create_profile(label: str, region: str, expected_version: int) -> dict[str, Any]:
    if not managed_profiles_supported():
        raise CleanroomException(
            409,
            "CLI_MANAGED_PROFILES_UNSUPPORTED",
            "当前平台 Node os.homedir() 不支持主目录隔离，已禁用托管多账户档案",
        )
    clean_region = validate_region(region)
    metadata = cli_profiles.create_profile(
        PROVIDER,
        label,
        expected_version,
        region=clean_region,
        allowed_regions=KLING_REGIONS,
    )
    return _format_profiles_payload(metadata, managed_supported=True)


def update_profile(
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
    return _format_profiles_payload(
        metadata, managed_supported=managed_profiles_supported()
    )


def delete_profile(profile_id: str, expected_version: int) -> dict[str, Any]:
    pid = cli_profiles.validate_profile_id(profile_id)
    with _login_control:
        if pid in _active_logins:
            raise CleanroomException(
                409, "CLI_PROFILE_BUSY", "该档案正在执行登录任务，请先取消后再删除"
            )
    metadata = cli_profiles.delete_profile(PROVIDER, pid, expected_version)
    return _format_profiles_payload(
        metadata, managed_supported=managed_profiles_supported()
    )


# ---------------------------------------------------------------------------
# 启动恢复与退出收尾
# ---------------------------------------------------------------------------


def _cleanup_stage_dirs(base: Path) -> int:
    removed = 0
    if not base.is_dir() or _is_link(base):
        return 0
    for child in list(base.iterdir()):
        if child.name.startswith(".stage-") and not _is_link(child):
            shutil.rmtree(child, ignore_errors=True)
            removed += 1
    return removed


def recover_on_startup() -> dict[str, Any]:
    """应用启动恢复：清理 tombstone/空孤儿、清理 .stage-*、非终态任务标 interrupted。"""
    profile_recovery = cli_profiles.recover_profiles_on_startup(PROVIDER)
    cleaned_stages = 0
    for region in KLING_REGIONS:
        cleaned_stages += _cleanup_stage_dirs(_kling_tools_root() / region)
    cleaned_stages += _cleanup_stage_dirs(_node_tools_root())

    interrupted_installs = 0
    for region in KLING_REGIONS:
        if cli_profiles.is_provider_lock_held(PROVIDER, scope=region):
            continue
        state = _read_install_state(region)
        if state.get("state") in {"downloading_verifying", "extracting_verifying"}:
            state["state"] = "interrupted"
            state["stage_message"] = "上次安装因服务重启中断，可重新发起"
            state["updated_at"] = _now_iso()
            with contextlib.suppress(OSError):
                _write_install_state(region, state)
            interrupted_installs += 1

    interrupted_logins = 0
    profiles_dir = cli_profiles.profiles_root(PROVIDER)
    if profiles_dir.is_dir() and not _is_link(profiles_dir):
        for entry in list(profiles_dir.iterdir()):
            if entry.name.startswith(".") or _is_link(entry) or not entry.is_dir():
                continue
            login_file = entry / "login_state.json"
            data = _read_json_safe(login_file)
            if data and data.get("state") in {"starting", "awaiting_auth"}:
                data["state"] = "interrupted"
                data["login_reason"] = "interrupted"
                data["updated_at"] = _now_iso()
                with contextlib.suppress(OSError):
                    _atomic_write_json(login_file, data)
                interrupted_logins += 1

    return {
        "profiles": profile_recovery,
        "cleaned_stages": cleaned_stages,
        "interrupted_installs": interrupted_installs,
        "interrupted_logins": interrupted_logins,
    }


def shutdown() -> None:
    """应用退出幂等回收：终止全部活跃安装/登录进程树、清内存 OAuth 链接。"""
    with _install_control:
        installs = list(_active_installs.values())
    for item in installs:
        item.cancel_event.set()
        _terminate_process_tree(item.process)
    for item in installs:
        if item.thread is not None and item.thread.is_alive():
            item.thread.join(timeout=3)

    with _login_control:
        logins = list(_active_logins.values())
        _oauth_links.clear()
    for item in logins:
        item.cancel_event.set()
        _terminate_process_tree(item.process)
    for item in logins:
        if item.thread is not None and item.thread.is_alive():
            item.thread.join(timeout=3)


# ---------------------------------------------------------------------------
# QIN-827: 可灵 CLI 真实视频生成（kling_cli 协议）
# ---------------------------------------------------------------------------

KLING_SUBMIT_TIMEOUT_SECONDS = 60
KLING_QUERY_TIMEOUT_SECONDS = 30
KLING_OUTPUT_MAX_BYTES = 512 * 1024
_KLING_UPSTREAM_ID_RE = re.compile(r"^[A-Za-z0-9._:/-]{1,512}$")
_KLING_SECRET_RE = re.compile(
    r"(?i)("
    r"\bauthorization[\"']?\s*[:=]\s*[\"']?(?:(?:bearer|basic|token)\s+)?[^\s,;\"']+"
    r"|\bbearer\s+[A-Za-z0-9._~+/=-]+"
    r"|\b(?:access_?token|refresh_?token|id_?token|auth_?token|token|api_?key|secret(?:_?key)?)[\"']?\s*[:=]\s*[\"']?[^\s,;\"']+"
    r")"
)
_KLING_PHONE_RE = re.compile(r"(?<!\d)(?:\+?86[- ]?)?1[3-9]\d{9}(?!\d)")
_KLING_ABS_PATH_RE = re.compile(
    r"(?:[A-Za-z]:\\[^\s\"']+|/(?:Users|home|var|tmp|opt|etc|root)/[^\s\"']+)"
)
_KLING_INSUFFICIENT_HINTS = (
    "余额不足",
    "灵感值不足",
    "insufficient",
    "balance",
    "credit",
    "quota",
    "not enough",
)


def _kling_execution_enabled() -> bool:
    from gw.core import cli_adapters, cli_runtime

    return bool(
        cli_runtime.cli_execution_enabled()
        or cli_adapters.read_config().get("enabled")
    )


def _sanitize_kling_error(raw: str) -> str:
    text = str(raw or "").strip()
    if not text:
        return ""
    lower = text.lower()
    if any(hint in lower for hint in _KLING_INSUFFICIENT_HINTS):
        return "可灵灵感值或账户余额不足，请在 API 设置页可灵 CLI 面板查看余额"
    cleaned = _KLING_SECRET_RE.sub("[已脱敏]", text)
    cleaned = _KLING_PHONE_RE.sub("[已脱敏手机号]", cleaned)
    cleaned = _KLING_ABS_PATH_RE.sub("<本地路径>", cleaned)
    cleaned = re.sub(r"[\x00-\x1f\x7f]+", " ", cleaned).strip()
    if len(cleaned) > 220:
        cleaned = cleaned[:220] + "..."
    return cleaned


def resolve_kling_generation_context(
    profile_id: str | None = None,
    *,
    expected_region: str | None = None,
    expected_region_mode: str | None = None,
) -> dict[str, Any]:
    """委托复用 QIN-826 档案解析，追加双区歧义、安装就绪与区域快照一致性校验。"""
    ctx = resolve_kling_profile_context(profile_id)
    if ctx["region_ambiguous"]:
        raise CleanroomException(
            409,
            "CLI_REGION_AMBIGUOUS",
            "本机同时存在中国区与国际区可灵 CLI 且未绑定区域，请在 API 设置页可灵 CLI 面板切换至已绑定区域的托管档案",
        )
    if not ctx["argv_prefix"]:
        node_info = resolve_node_runtime()
        if not node_info["available"]:
            raise CleanroomException(409, "CLI_NODE_MISSING", "Node.js 运行时不可用")
        raise CleanroomException(409, "CLI_NOT_INSTALLED", "可灵 CLI 尚未安装")
    if expected_region_mode is not None and ctx["region_mode"] != expected_region_mode:
        raise CleanroomException(
            409, "CLI_PROFILE_REGION_DRIFT", "可灵 CLI 档案区域模式已发生变化"
        )
    if expected_region is not None and ctx["region"] != expected_region:
        raise CleanroomException(
            409, "CLI_PROFILE_REGION_DRIFT", "可灵 CLI 档案区域已发生变化"
        )
    return ctx


def kling_generation_ready(profile_id: str | None = None) -> tuple[bool, str]:
    """POST /api/video-tasks 提交前完整门禁：执行开关 → 快速就绪 → 上下文 → who_am_i 登录态。"""
    if not _kling_execution_enabled():
        return False, "CLI_EXECUTION_DISABLED"
    ready, reason = kling_cli_ready(profile_id)
    if not ready:
        return False, reason or "CLI_NOT_INSTALLED"
    try:
        resolve_kling_generation_context(profile_id)
        kling_get_model_schema(profile_id)
    except CleanroomException as exc:
        return False, exc.code
    return True, "ok"


def kling_get_text_to_video_schema(
    profile_id: str | None = None,
    model: str = "",
    *,
    catalog: dict[str, Any] | None = None,
) -> dict[str, Any]:
    """委托复用 kling_get_model_schema，提取 text_to_video 目标模型的参数规格。"""
    schema = catalog if catalog is not None else kling_get_model_schema(profile_id)
    commands = schema.get("commands") or {}
    t2v = commands.get("text_to_video") or commands.get("text-to-video") or {}
    if isinstance(t2v, dict):
        models_raw = t2v.get("models") if isinstance(t2v.get("models"), list) else []
        top_params = t2v.get("params") if isinstance(t2v.get("params"), dict) else {}
    elif isinstance(t2v, list):
        models_raw = t2v
        top_params = {}
    else:
        models_raw = []
        top_params = {}

    matched_entry: Any = None
    for entry in models_raw:
        if isinstance(entry, str) and entry == model:
            matched_entry = entry
            break
        if isinstance(entry, dict):
            eid = entry.get("id") or entry.get("model") or entry.get("name")
            if isinstance(eid, str) and eid == model:
                matched_entry = entry
                break
    if matched_entry is None:
        raise CleanroomException(
            422,
            "VIDEO_MODEL_UNSUPPORTED",
            "所选视频模型未在当前可灵 CLI 账户的 text_to_video 目录中声明",
        )
    merged_params = dict(top_params)
    declared_flags: dict[str, str] = {}

    def _record_declared_flag(raw_name: str) -> None:
        norm = raw_name.strip().lower().replace("_", "").replace("-", "")
        if norm == "duration":
            declared_flags.setdefault("duration", raw_name.strip())
        elif norm == "aspectratio":
            declared_flags.setdefault("aspect_ratio", raw_name.strip())
        elif norm == "prompt":
            declared_flags.setdefault("prompt", raw_name.strip())
        elif norm == "model":
            declared_flags.setdefault("model", raw_name.strip())

    for k in top_params:
        if isinstance(k, str) and k.strip():
            _record_declared_flag(k)

    if isinstance(matched_entry, dict):
        # 官方 @klingai/cli-cn 条目使用 arguments: [{name, required, default, allowedValues}]
        raw_arguments = matched_entry.get("arguments")
        if isinstance(raw_arguments, list):
            for arg in raw_arguments:
                if not isinstance(arg, dict):
                    continue
                arg_name = arg.get("name")
                if isinstance(arg_name, str) and arg_name.strip():
                    clean_name = arg_name.strip()
                    merged_params[clean_name] = arg
                    _record_declared_flag(clean_name)
        entry_params = (
            matched_entry.get("params") or matched_entry.get("parameters") or {}
        )
        if isinstance(entry_params, dict):
            for k, v in entry_params.items():
                if isinstance(k, str) and k.strip():
                    merged_params[k] = v
                    _record_declared_flag(k)
        for key in (
            "durations",
            "duration",
            "aspect_ratios",
            "aspect_ratio",
            "aspectRatio",
        ):
            if key in matched_entry and key not in merged_params:
                merged_params[key] = matched_entry[key]
                _record_declared_flag(key)
    return {
        "model": model,
        "params": merged_params,
        "declared_flags": declared_flags,
        "raw": matched_entry if isinstance(matched_entry, dict) else {},
        "profile_id": schema["profile_id"],
        "region": schema["region"],
        "region_mode": schema["region_mode"],
    }


def _extract_choice_list(spec: Any) -> list[Any] | None:
    if isinstance(spec, (list, tuple)):
        return list(spec)
    if isinstance(spec, dict):
        for key in (
            "allowedValues",
            "allowed_values",
            "enum",
            "choices",
            "values",
            "allowed",
        ):
            val = spec.get(key)
            if isinstance(val, (list, tuple)):
                return list(val)
    return None


def validate_and_build_submit_args(
    *,
    model: str,
    prompt: str,
    duration: float,
    aspect_ratio: str,
    model_schema: dict[str, Any] | None = None,
) -> list[str]:
    """依据模型参数规格校验时长与宽高比，并构造固定白名单子命令与防前导 `-` 注入的安全 argv。"""
    params = (model_schema or {}).get("params") or {}
    raw = (model_schema or {}).get("raw") or {}
    declared_flags = (model_schema or {}).get("declared_flags") or {}

    dur_spec = (
        params.get("duration")
        if "duration" in params
        else params.get("durations", raw.get("durations", raw.get("duration")))
    )
    allowed_durs = _extract_choice_list(dur_spec)
    dur_float = float(duration)
    if allowed_durs:
        parsed_ints: list[int] = []
        all_int = True
        for item in allowed_durs:
            if isinstance(item, bool):
                all_int = False
                break
            if isinstance(item, int):
                parsed_ints.append(item)
            elif isinstance(item, float) and item.is_integer():
                parsed_ints.append(int(item))
            elif isinstance(item, str) and item.strip().isdigit():
                parsed_ints.append(int(item.strip()))
            else:
                all_int = False
                break
        if all_int:
            if not dur_float.is_integer() or int(dur_float) not in parsed_ints:
                raise CleanroomException(
                    422,
                    "VIDEO_MODEL_UNSUPPORTED",
                    "当前可灵模型不支持所选视频时长（禁止静默取整）",
                )
        else:
            allowed_floats = []
            for item in allowed_durs:
                try:
                    allowed_floats.append(float(item))
                except (TypeError, ValueError):
                    continue
            if dur_float not in allowed_floats:
                raise CleanroomException(
                    422,
                    "VIDEO_MODEL_UNSUPPORTED",
                    "当前可灵模型不支持所选视频时长",
                )

    ratio_spec = None
    for ratio_key in ("aspectRatio", "aspect_ratio", "aspect_ratios"):
        if ratio_key in params:
            ratio_spec = params[ratio_key]
            break
    if ratio_spec is None:
        for ratio_key in ("aspectRatio", "aspect_ratio", "aspect_ratios"):
            if ratio_key in raw:
                ratio_spec = raw[ratio_key]
                break
    allowed_ratios = _extract_choice_list(ratio_spec)
    if allowed_ratios and aspect_ratio not in {str(r) for r in allowed_ratios}:
        raise CleanroomException(
            422,
            "VIDEO_ASPECT_RATIO_UNSUPPORTED",
            "当前可灵模型不支持所选视频宽高比",
        )

    # 严格固定命令白名单，禁止动态接受任意子命令；flag 名按官方声明解析（默认 aspectRatio）
    model_flag = str(declared_flags.get("model") or "model")
    duration_flag = str(declared_flags.get("duration") or "duration")
    aspect_flag = str(
        declared_flags.get("aspect_ratio")
        or ("aspect_ratio" if "aspect_ratio" in params else "aspectRatio")
    )
    prompt_flag = str(declared_flags.get("prompt") or "prompt")
    dur_arg = str(int(dur_float)) if dur_float.is_integer() else str(dur_float)
    return [
        "text_to_video",
        f"--{model_flag}={model}",
        f"--{duration_flag}={dur_arg}",
        f"--{aspect_flag}={aspect_ratio}",
        f"--{prompt_flag}={prompt}",
    ]


def _run_cancellable_kling_command(
    argv_prefix: list[str],
    sub_args: list[str],
    *,
    env: dict[str, str],
    cwd: Path,
    timeout_seconds: float,
    max_bytes: int = KLING_OUTPUT_MAX_BYTES,
    cancel_event: threading.Event | None = None,
    on_process: Any = None,
) -> tuple[int, str, str, str | None]:
    """可取消、整树可终止的有界输出命令执行器（绝不使用 shell=True）。"""
    if cancel_event is not None and cancel_event.is_set():
        return -1, "", "", "cancelled"
    proc = subprocess.Popen(  # noqa: S603  # 仅以参数列表调用受控本地工具，不启用 shell 解析
        [*argv_prefix, *sub_args],
        **_popen_kwargs(env, cwd),
    )
    if on_process is not None:
        with contextlib.suppress(Exception):
            on_process(proc)
    out_chunks: list[bytes] = []
    err_chunks: list[bytes] = []

    def _drain(stream: Any, target: list[bytes]) -> None:
        total = 0
        if stream is None:
            return
        try:
            while True:
                chunk = stream.read(4096)
                if not chunk:
                    break
                if total < max_bytes:
                    keep = chunk[: max_bytes - total]
                    target.append(keep)
                    total += len(keep)
        except OSError:
            pass

    t_out = threading.Thread(target=_drain, args=(proc.stdout, out_chunks), daemon=True)
    t_err = threading.Thread(target=_drain, args=(proc.stderr, err_chunks), daemon=True)
    t_out.start()
    t_err.start()
    deadline = time.monotonic() + timeout_seconds
    reason: str | None = None
    try:
        while proc.poll() is None:
            if cancel_event is not None and cancel_event.is_set():
                reason = "cancelled"
                _terminate_process_tree(proc)
                break
            if time.monotonic() >= deadline:
                reason = "timeout"
                _terminate_process_tree(proc)
                break
            time.sleep(0.05)
    finally:
        if on_process is not None:
            with contextlib.suppress(Exception):
                on_process(None)
        t_out.join(timeout=2)
        t_err.join(timeout=2)
        with contextlib.suppress(OSError):
            if proc.stdout is not None:
                proc.stdout.close()
        with contextlib.suppress(OSError):
            if proc.stderr is not None:
                proc.stderr.close()
    rc = proc.returncode if proc.returncode is not None else -1
    out_text = b"".join(out_chunks).decode("utf-8", errors="replace")
    err_text = b"".join(err_chunks).decode("utf-8", errors="replace")
    return rc, out_text, err_text, reason


_DO_NOT_RESUBMIT_EXIT_CODE = 3
_CLI_CONTRACT_ERROR_HINTS = (
    "unknown command",
    "unknown option",
    "unknown flag",
    "unknown argument",
    "未知选项",
    "位置参数过多",
    "必须作为位置参数",
    "未知参数",
    "未知命令",
    "missing required argument",
    "unexpected argument",
    "invalid option",
    "invalid argument",
    "invalid value",
    "invalid enum",
    "invalid integer",
    "invalid number",
    "must be one of",
)


def _extract_generation_id(payload: dict[str, Any] | None) -> str | None:
    if not isinstance(payload, dict):
        return None
    body = payload.get("body") if isinstance(payload.get("body"), dict) else {}
    body_data = body.get("data") if isinstance(body.get("data"), dict) else {}
    data_obj = payload.get("data") if isinstance(payload.get("data"), dict) else {}
    for candidate in (
        body.get("generationId"),
        body.get("generation_id"),
        body_data.get("generationId"),
        body_data.get("generation_id"),
        payload.get("generationId"),
        payload.get("generation_id"),
        data_obj.get("generationId"),
        data_obj.get("generation_id"),
        body.get("task_id"),
        payload.get("task_id"),
    ):
        if isinstance(candidate, str) and _KLING_UPSTREAM_ID_RE.fullmatch(
            candidate.strip()
        ):
            return candidate.strip()
    return None


def _extract_submission_status(payload: dict[str, Any] | None) -> str:
    if not isinstance(payload, dict):
        return ""
    body = payload.get("body") if isinstance(payload.get("body"), dict) else {}
    for candidate in (
        payload.get("submissionStatus"),
        payload.get("submission_status"),
        body.get("submissionStatus"),
        body.get("submission_status"),
    ):
        if isinstance(candidate, str) and candidate.strip():
            return candidate.strip().lower()
    return ""


def _looks_cli_contract_error(stdout_text: str, stderr_text: str) -> bool:
    combined = f"{stdout_text}\n{stderr_text}".lower()
    return any(hint in combined for hint in _CLI_CONTRACT_ERROR_HINTS)


def kling_submit_video(
    ctx: dict[str, Any],
    *,
    model: str,
    prompt: str,
    duration: float,
    aspect_ratio: str,
    model_schema: dict[str, Any] | None = None,
    cancel_event: threading.Event | None = None,
    on_process: Any = None,
) -> dict[str, Any]:
    """持 L2 锁提交可灵文生视频任务，释放锁后返回 generation_id。"""
    sub_args = validate_and_build_submit_args(
        model=model,
        prompt=prompt,
        duration=duration,
        aspect_ratio=aspect_ratio,
        model_schema=model_schema,
    )
    if cancel_event is not None and cancel_event.is_set():
        return {"cancelled": True}
    pid = str(ctx["profile_id"])
    lease = cli_profiles.try_acquire_profile_lock(
        PROVIDER,
        pid,
        op="video_submit",
        hard_timeout_sec=KLING_SUBMIT_TIMEOUT_SECONDS * 2,
    )
    if lease is None:
        raise CleanroomException(
            409, "CLI_PROFILE_BUSY", "该可灵档案正在执行其他操作，请稍候重试"
        )
    try:
        rc, out, err, reason = _run_cancellable_kling_command(
            list(ctx["argv_prefix"]),
            sub_args,
            env=dict(ctx["env"]),
            cwd=Path(ctx["cwd"]),
            timeout_seconds=KLING_SUBMIT_TIMEOUT_SECONDS,
            max_bytes=KLING_OUTPUT_MAX_BYTES,
            cancel_event=cancel_event,
            on_process=on_process,
        )
    finally:
        lease.release()

    if reason == "cancelled":
        return {"cancelled": True}
    payload = _extract_json_payload(out)
    sub_status = _extract_submission_status(payload)
    gen_id = _extract_generation_id(payload)

    # 官方 DO_NOT_RESUBMIT_EXIT_CODE = 3：已提交带 generationId 则承接轮询防孤儿扣费，否则标结果未知禁重提
    if rc == _DO_NOT_RESUBMIT_EXIT_CODE:
        if sub_status == "submitted" and gen_id:
            return {"generation_id": gen_id}
        raise CleanroomException(
            503,
            "VIDEO_CREATE_RESULT_UNKNOWN",
            "可灵 CLI 提交结果未知（退出码 3）；已停止自动重提以避免重复扣费",
        )
    if reason == "timeout" or rc == 130:
        raise CleanroomException(
            503,
            "VIDEO_CREATE_RESULT_UNKNOWN",
            "可灵 CLI 提交超时或被中断，结果未知；已停止自动重提以避免重复扣费",
        )
    if rc != 0:
        if _looks_not_logged_in(out, err):
            raise CleanroomException(
                401,
                "VIDEO_PROVIDER_CREDENTIALS_MISSING",
                "可灵 CLI 当前未登录，请先完成 OAuth 登录",
            )
        raise CleanroomException(
            502,
            "VIDEO_PROVIDER_FAILED",
            _sanitize_kling_error(err or out) or "可灵 CLI 提交视频生成失败",
        )
    if not isinstance(payload, dict):
        raise CleanroomException(
            503,
            "VIDEO_CREATE_RESULT_UNKNOWN",
            "可灵 CLI 提交返回格式无效，结果未知；已停止自动重提",
        )
    if payload.get("ok") is False:
        if sub_status == "submitted" and gen_id:
            return {"generation_id": gen_id}
        if sub_status == "unknown":
            raise CleanroomException(
                503,
                "VIDEO_CREATE_RESULT_UNKNOWN",
                "可灵 CLI 提交结果未知；已停止自动重提以避免重复扣费",
            )
        raise CleanroomException(
            502,
            "VIDEO_PROVIDER_FAILED",
            _sanitize_kling_error(err or out) or "可灵 CLI 提交视频生成失败",
        )
    if not gen_id:
        raise CleanroomException(
            503,
            "VIDEO_CREATE_RESULT_UNKNOWN",
            "可灵 CLI 未返回合法 generationId，已停止自动重提以避免重复扣费",
        )
    return {"generation_id": gen_id}


def kling_query_task(
    ctx: dict[str, Any],
    upstream_task_id: str,
    *,
    cancel_event: threading.Event | None = None,
    on_process: Any = None,
) -> dict[str, Any]:
    """单次短命令持/释 L2 锁只读查询可灵任务状态（绝不在轮询等待期间持锁）。"""
    if not isinstance(upstream_task_id, str) or not _KLING_UPSTREAM_ID_RE.fullmatch(
        upstream_task_id.strip()
    ):
        raise CleanroomException(
            400, "VIDEO_PROVIDER_RESPONSE_INVALID", "无效的可灵上游任务 ID"
        )
    clean_id = upstream_task_id.strip()
    if clean_id.startswith("-"):
        raise CleanroomException(
            400, "VIDEO_PROVIDER_RESPONSE_INVALID", "无效的可灵上游任务 ID"
        )
    if cancel_event is not None and cancel_event.is_set():
        return {"cancelled": True}
    pid = str(ctx["profile_id"])
    lease = cli_profiles.try_acquire_profile_lock(
        PROVIDER,
        pid,
        op="video_query",
        hard_timeout_sec=KLING_QUERY_TIMEOUT_SECONDS * 2,
    )
    if lease is None:
        raise CleanroomException(
            409, "CLI_PROFILE_BUSY", "该可灵档案正在执行其他操作，稍后继续轮询"
        )
    try:
        rc, out, err, reason = _run_cancellable_kling_command(
            list(ctx["argv_prefix"]),
            ["query_tasks", clean_id],
            env=dict(ctx["env"]),
            cwd=Path(ctx["cwd"]),
            timeout_seconds=KLING_QUERY_TIMEOUT_SECONDS,
            max_bytes=KLING_OUTPUT_MAX_BYTES,
            cancel_event=cancel_event,
            on_process=on_process,
        )
    finally:
        lease.release()

    if reason == "cancelled":
        return {"cancelled": True}
    if reason == "timeout":
        raise CleanroomException(503, "CLI_COMMAND_TIMEOUT", "可灵 CLI 查询任务超时")
    if rc != 0:
        err_payload = _extract_json_payload(out)
        if isinstance(err_payload, dict) and err_payload.get("ok") is False:
            status_code = err_payload.get("status")
            err_body = (
                err_payload.get("body")
                if isinstance(err_payload.get("body"), dict)
                else {}
            )
            err_data = (
                err_body.get("data")
                if isinstance(err_body.get("data"), dict)
                else {}
            )
            detail_raw = (
                err_body.get("message")
                or err_body.get("error")
                or err_data.get("message")
                or err_data.get("error")
                or err_payload.get("message")
                or err_payload.get("error")
                or err_body.get("code")
                or ""
            )
            detail_text = str(detail_raw or "")
            if status_code in (401, 403) or _looks_not_logged_in(
                detail_text or out, err
            ):
                raise CleanroomException(
                    401,
                    "VIDEO_PROVIDER_CREDENTIALS_MISSING",
                    "可灵 CLI 登录态已失效，请重新登录",
                )
            if status_code == 429 or (
                isinstance(status_code, int) and status_code >= 500
            ):
                raise CleanroomException(
                    503,
                    "KLING_QUERY_UNAVAILABLE",
                    _sanitize_kling_error(detail_text or err or out)
                    or "可灵 CLI 查询任务状态暂时不可用",
                )
            if (isinstance(status_code, int) and 400 <= status_code < 500) or (
                _looks_cli_contract_error(detail_text or out, err)
            ):
                raise CleanroomException(
                    502,
                    "VIDEO_PROVIDER_FAILED",
                    _sanitize_kling_error(detail_text or err or out)
                    or "可灵 CLI 查询任务被上游拒绝",
                )
        if _looks_not_logged_in(out, err):
            raise CleanroomException(
                401,
                "VIDEO_PROVIDER_CREDENTIALS_MISSING",
                "可灵 CLI 登录态已失效，请重新登录",
            )
        if _looks_cli_contract_error(out, err):
            raise CleanroomException(
                502,
                "VIDEO_PROVIDER_FAILED",
                _sanitize_kling_error(err or out) or "可灵 CLI 查询命令参数契约错误",
            )
        raise CleanroomException(
            503,
            "KLING_QUERY_UNAVAILABLE",
            _sanitize_kling_error(err or out) or "可灵 CLI 查询任务状态失败",
        )
    payload = _extract_json_payload(out)
    if not isinstance(payload, dict):
        raise CleanroomException(
            502,
            "VIDEO_PROVIDER_RESPONSE_INVALID",
            "可灵 CLI 查询返回了无法解析的 JSON",
        )
    body = payload.get("body") if isinstance(payload.get("body"), dict) else None
    if body is not None:
        inner = body.get("data") if isinstance(body.get("data"), dict) else body
        raw_status = inner.get("status")
        if raw_status is None and inner is not body:
            raw_status = body.get("status")
        works_val = (
            inner.get("works")
            if isinstance(inner.get("works"), list)
            else (body.get("works") if isinstance(body.get("works"), list) else [])
        )
        err_raw = (
            inner.get("error")
            or inner.get("message")
            or body.get("error")
            or body.get("message")
            or payload.get("error")
            or payload.get("message")
            or ""
        )
    else:
        inner = payload.get("data") if isinstance(payload.get("data"), dict) else payload
        raw_status = inner.get("status")
        if raw_status is None and inner is not payload:
            raw_status = payload.get("status")
        works_val = (
            inner.get("works")
            if isinstance(inner.get("works"), list)
            else (payload.get("works") if isinstance(payload.get("works"), list) else [])
        )
        err_raw = (
            inner.get("error")
            or inner.get("message")
            or payload.get("error")
            or payload.get("message")
            or ""
        )
    # 绝不将外层 HTTP 状态码（如 int 200）误读为任务状态
    status_val = raw_status.strip().lower() if isinstance(raw_status, str) else ""
    return {
        "status": status_val,
        "works": works_val,
        "error_message": _sanitize_kling_error(str(err_raw)),
    }
