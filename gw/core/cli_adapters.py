# Copyright 2026 qinxuedong (Gods-Workbench Authors)
# SPDX-License-Identifier: FSL-1.1-Apache-2.0
"""CLI 引导的独立受控配置和命令发现。"""

from __future__ import annotations

import os
import re
import shutil
import subprocess
from typing import Any

from gw.core import cli_install, storage
from gw.core.cli_login import run_limited_process
from gw.core.errors import CleanroomException

_NAMESPACE = "cli_setup"
_COMMANDS = {"jimeng": "dreamina", "codex": "codex", "gemini": "gemini", "agy": "agy", "libtv": "libtv", "kling": "kling"}


def parse_codex_material(output: bytes) -> tuple[str | None, str | None]:
    """只接受官方固定设备授权地址及其紧随提示的用户码。"""
    text = re.sub(r"\x1b\[[0-9;]*m", "", output.decode("utf-8", errors="replace"))
    if "https://auth.openai.com/codex/device" not in text:
        return None, None
    match = re.search(r"(?i)enter this one-time code[^\n]*\n\s*([A-Z0-9]{4}-[A-Z0-9]{4})\s*(?:\n|$)", text)
    if not match:
        return None, None
    return "https://auth.openai.com/codex/device", match.group(1)


def read_config() -> dict[str, Any]:
    """只暴露受控开关；损坏配置保持关闭。"""
    default = {"version": 0, "enabled": False, "google_cli": "gemini"}
    value, readable = storage.load_with_status(_NAMESPACE, None)
    if not readable:
        raise CleanroomException(503, "CLI_CONFIG_INVALID", "CLI 配置损坏，请联系管理员处理")
    if value is None:
        return default
    if not isinstance(value, dict):
        raise CleanroomException(503, "CLI_CONFIG_INVALID", "CLI 配置损坏，请联系管理员处理")
    version = value.get("version")
    if type(version) is not int or version < 0:
        raise CleanroomException(503, "CLI_CONFIG_INVALID", "CLI 配置版本不合法")
    return {
        "version": version,
        "enabled": value.get("enabled") is True,
        "google_cli": value.get("google_cli") if value.get("google_cli") in ("gemini", "agy") else "gemini",
    }


def update_config(expected_version: int, enabled: bool, google_cli: str) -> dict[str, Any]:
    """采用 CAS 更新 CLI 专用配置，避免覆盖并发修改。"""
    with storage.namespace_lock(_NAMESPACE):
        state = read_config()
        if state["version"] != expected_version:
            raise CleanroomException(409, "VERSION_CONFLICT", "CLI 配置已变更，请刷新后重试")
        state.update(version=state["version"] + 1, enabled=enabled, google_cli=google_cli)
        storage.save(_NAMESPACE, state)
        return state


def discovery(provider: str) -> dict[str, Any]:
    """分别观察固定命令，绝不把路径存在等同登录或可执行。"""
    command = _COMMANDS[provider]
    installed = bool(
        shutil.which(command)
        or (provider == "agy" and cli_install.installed_path())
        or (provider == "codex" and cli_install.codex_installed_path())
        or (provider == "gemini" and cli_install.gemini_installed())
    )
    if not installed and provider == "libtv":
        from gw.core import cli_libtv

        installed = bool(cli_libtv.managed_installed_path())
    elif not installed and provider == "kling":
        from gw.core import cli_kling

        installed = bool(cli_kling.has_any_managed_install())
    return {
        "provider": provider,
        "command": command,
        "installed": installed,
        "executable": None,
        "logged_in": None,
        "location": "server",
    }


def probe_version(provider: str) -> dict[str, Any]:
    """固定版本探测；仅返回语义版本，不暴露进程输出。"""
    if provider == "kling":
        from gw.core import cli_kling

        return cli_kling.probe_version()
    command = _COMMANDS[provider]
    executable = shutil.which(command)
    argv = [executable, "--version"] if executable else []
    if not argv and provider == "codex":
        executable = cli_install.codex_installed_path()
        argv = [executable, "--version"] if executable else []
    elif not argv and provider == "agy":
        executable = cli_install.installed_path()
        argv = [executable, "--version"] if executable else []
    elif not argv and provider == "gemini" and cli_install.gemini_installed():
        root = storage.data_root() / "cli_tools" / "gemini" / "0.73.0"
        argv = [str(root / "node-v22.24.0-win-x64" / "node.exe"), str(root / "package" / "bundle" / "gemini.js"), "--version"]
    if not argv:
        return {"provider": provider, "state": "not_installed", "version": None}
    try:
        options: dict[str, Any] = {"stdin": subprocess.DEVNULL, "stdout": subprocess.PIPE, "stderr": subprocess.STDOUT, "shell": False}
        if os.name == "nt":
            options["creationflags"] = getattr(subprocess, "CREATE_NO_WINDOW", 0)
        process = subprocess.Popen(argv, **options)  # noqa: S603  # 仅以参数列表调用受控本地工具，不启用 shell 解析
        code, output, reason = run_limited_process(process, 20, max_bytes=8192)
    except OSError:
        return {"provider": provider, "state": "failed", "version": None}
    if reason or code != 0:
        return {"provider": provider, "state": "failed", "version": None}
    text = output.decode("utf-8", errors="replace")
    match = re.search(r'(?im)^\s*(?:(?:codex-cli|agy|gemini)\s+|"version"\s*:\s*"|v)?([0-9]+\.[0-9]+\.[0-9]+)(?:"|\s|$)', text)
    return {"provider": provider, "state": "ready", "version": match.group(1) if match else None}


def codex_login_observation(controller, actor_key: str) -> dict[str, Any]:
    """只执行固定登录状态命令，不回显账号、凭据或原始输出。"""
    executable = shutil.which("codex") or cli_install.codex_installed_path()
    if not executable:
        return {"logged_in": None, "state": "not_installed"}
    if not read_config()["enabled"]:
        return {"logged_in": None, "state": "execution_disabled"}
    try:
        state, output = controller.execute_short(actor_key, executable, "login_status", ("login", "status"), "/api/cli/codex/login-status", timeout_seconds=15, accept_nonzero=True)
    except CleanroomException as exc:
        if exc.status_code == 409:
            raise
        return {"logged_in": None, "state": "failed"}
    text = output.decode("utf-8", errors="replace").strip().lower()
    if state["returncode"] == 0 and text.startswith("logged in"):
        return {"logged_in": True, "state": "observed"}
    if state["returncode"] == 1 and text == "not logged in":
        return {"logged_in": False, "state": "observed"}
    return {"logged_in": None, "state": "unknown"}


def google_login_guide(provider: str) -> dict[str, Any]:
    """返回治理用户可在服务端终端执行的固定启动参数，不携带凭据。"""
    if provider == "gemini":
        executable = shutil.which("gemini")
        if executable:
            argv = [executable]
        elif cli_install.gemini_installed():
            root = storage.data_root() / "cli_tools" / "gemini" / "0.73.0"
            argv = [str(root / "node-v22.24.0-win-x64" / "node.exe"), str(root / "package" / "bundle" / "gemini.js")]
        else:
            argv = []
    else:
        executable = shutil.which("agy") or cli_install.installed_path()
        argv = [executable] if executable else []
    return {"provider": provider, "argv": argv, "logged_in": None, "location": "server", "shell": "powershell" if os.name == "nt" else "posix"}
