# Copyright 2026 qinxuedong (Gods-Workbench Authors)
# SPDX-License-Identifier: FSL-1.1-Apache-2.0
"""受控 CLI 安装：固定官方发行物、摘要和服务端目录。"""

from __future__ import annotations

import hashlib
import os
import platform
import shutil
import stat
import subprocess
import tarfile
import tempfile
import threading
import time
import zipfile
import urllib.parse
import urllib.request
from pathlib import Path
from typing import Any

from gw.core import storage
from gw.core.cli_login import run_limited_process
from gw.core.errors import CleanroomException

_AGY_URL = "https://storage.googleapis.com/antigravity-public/antigravity-cli/1.5.29-4984632496750592/windows-x64/cli_windows_x64.exe"
_AGY_SHA512 = "63eefc00e67f8ccde8a0d24abcb1af4a6ebb275f81391ffd2d6393f67048e5368b4bcfa3fcf8eeb73ab219a8ca4ac03fc56eae12ac1154f2507805cc9a0bd4ab"
_MAX_BYTES = 384 * 1024 * 1024
_CODEX_URL = "https://github.com/openai/codex/releases/download/rust-v0.175.0/codex-package-x86_64-pc-windows-msvc.tar.gz"
_CODEX_SHA256 = "d573b2f9ccf380d05a1628b2e17c991230e7efa7064c6899c98653c019a51886"
_CODEX_SIZE = 198048919
_NODE_URL = "https://nodejs.org/dist/v22.24.0/node-v22.24.0-win-x64.zip"
_NODE_SHA256 = "4263b6f719b291ceec663d4416100e745429f3981e76eb97d362409e635e3366"
_GEMINI_URL = "https://registry.npmjs.org/@google/gemini-cli/-/gemini-cli-0.73.0.tgz"
_GEMINI_SHA512 = "83984a094f08c4b952f0f4c37f277dd639043bdb7984ceb88e0687aa2b741082ef6f95cfa5a991dbbd434f017c235796b09d73d7cf4378cf647748620860ad09"
_lock = threading.Lock()
_state: dict[str, str] = {"state": "idle", "message": "尚未安装"}
_codex_lock = threading.Lock()
_codex_state: dict[str, str] = {"state": "idle", "message": "尚未安装"}
_gemini_lock = threading.Lock()
_gemini_state: dict[str, str] = {"state": "idle", "message": "尚未安装"}


class _SafeRedirect(urllib.request.HTTPRedirectHandler):
    def __init__(self, hosts: set[str] | None = None):
        super().__init__()
        self._hosts = hosts or {"storage.googleapis.com"}

    def redirect_request(self, req, fp, code, msg, headers, newurl):
        parsed = urllib.parse.urlsplit(newurl)
        if parsed.scheme != "https" or parsed.hostname not in self._hosts:
            raise OSError("下载重定向不受信任")
        return super().redirect_request(req, fp, code, msg, headers, newurl)


def _is_link(path: Path) -> bool:
    try:
        info = path.lstat()
    except FileNotFoundError:
        return False
    return stat.S_ISLNK(info.st_mode) or bool(getattr(info, "st_file_attributes", 0) & getattr(stat, "FILE_ATTRIBUTE_REPARSE_POINT", 0))


def _supported() -> bool:
    return os.name == "nt" and platform.machine().lower() in {"amd64", "x86_64"}


def _directory() -> Path:
    root = storage.data_root()
    result = root / "cli_tools" / "agy" / "1.5.29"
    for part in (root, root / "cli_tools", root / "cli_tools" / "agy", result):
        if _is_link(part):
            raise OSError("安装目录包含链接")
    return result


def _codex_directory() -> Path:
    root = storage.data_root()
    result = root / "cli_tools" / "codex"
    for part in (root, root / "cli_tools", result):
        if _is_link(part):
            raise OSError("安装目录包含链接")
    return result


def _gemini_directory() -> Path:
    root = storage.data_root()
    result = root / "cli_tools" / "gemini"
    for part in (root, root / "cli_tools", result):
        if _is_link(part):
            raise OSError("安装目录包含链接")
    return result


def installed_path() -> str | None:
    """只信任完整摘要匹配的本应用管理安装。"""
    try:
        path = _directory() / "agy.exe"
        if _is_link(path) or not path.is_file() or path.stat().st_size > _MAX_BYTES:
            return None
        with path.open("rb") as handle:
            digest = hashlib.file_digest(handle, "sha512").hexdigest()
        return str(path) if digest == _AGY_SHA512 else None
    except OSError:
        return None


def status() -> dict[str, Any]:
    with _lock:
        return {**_state, "provider": "agy", "version": "1.5.29", "supported": _supported()}


def start() -> dict[str, Any]:
    """调用方必须已完成治理权限和明确安装确认。"""
    if not _supported():
        raise CleanroomException(400, "CLI_PLATFORM_UNSUPPORTED", "此安装器目前仅支持 Windows x64")
    if shutil.which("agy"):
        raise CleanroomException(409, "CLI_ALREADY_FOUND", "服务器已发现 agy，请先检测现有安装")
    with _lock:
        if _state["state"] == "running":
            raise CleanroomException(409, "CLI_INSTALL_IN_PROGRESS", "该 CLI 正在安装")
        _state.update(state="running", message="正在下载并校验官方发行包")
        worker = threading.Thread(target=_install, name="gw-agy-install", daemon=True)
        worker.start()
        return {**_state, "provider": "agy", "version": "1.5.29", "supported": True}


def _install() -> None:
    temporary: str | None = None
    stage = "准备服务器目录"
    try:
        directory = _directory()
        directory.mkdir(parents=True, exist_ok=True)
        if _directory() != directory:
            raise OSError("安装目录发生变化")
        target = directory / "agy.exe"
        if target.exists():
            if installed_path():
                with _lock:
                    _state.update(state="done", message="已安装，校验通过")
                return
            raise OSError("目标位置已存在其他文件")
        fd, temporary = tempfile.mkstemp(prefix="agy-", suffix=".exe", dir=directory)
        stage = "下载官方发行包"
        digest = hashlib.sha512()
        count = 0
        deadline = time.monotonic() + 900
        with os.fdopen(fd, "wb") as output:
            request = urllib.request.Request(_AGY_URL, headers={"User-Agent": "Gods-Workbench"})
            opener = urllib.request.build_opener(_SafeRedirect())
            with opener.open(request, timeout=20) as response:
                parsed = urllib.parse.urlsplit(response.geturl())
                if parsed.scheme != "https" or parsed.hostname != "storage.googleapis.com":
                    raise OSError("下载来源不受信任")
                while chunk := response.read(1024 * 1024):
                    if time.monotonic() >= deadline:
                        raise OSError("下载超时")
                    count += len(chunk)
                    if count > _MAX_BYTES:
                        raise OSError("下载文件超过大小限制")
                    with _lock:
                        _state["message"] = f"正在下载官方发行包，已接收 {count // (1024 * 1024)} MB"
                    digest.update(chunk)
                    output.write(chunk)
        stage = "校验发行包摘要"
        if digest.hexdigest() != _AGY_SHA512:
            raise OSError("发行包校验失败")
        stage = "检查 CLI 版本"
        safe_env = {key: os.environ[key] for key in ("SystemRoot", "WINDIR", "TEMP", "TMP", "PATH", "PATHEXT") if key in os.environ}
        options: dict[str, Any] = {"stdin": subprocess.DEVNULL, "stdout": subprocess.PIPE, "stderr": subprocess.STDOUT, "shell": False, "env": safe_env}
        if os.name == "nt":
            options["creationflags"] = getattr(subprocess, "CREATE_NO_WINDOW", 0)
        process = subprocess.Popen([temporary, "--version"], **options)
        returncode, output, reason = run_limited_process(process, 20, max_bytes=8192)
        if reason or returncode != 0 or b"1.5.29" not in output:
            raise OSError("CLI 启动或版本校验失败")
        stage = "写入安装目录"
        # 硬链接以排他方式发布，不覆盖现有目标；源文件始终位于同一目录。
        os.link(temporary, target)
        with _lock:
            _state.update(state="done", message="安装完成，已校验发行包；请继续检测")
    except (OSError, ValueError):
        with _lock:
            _state.update(state="failed", message=f"{stage}失败；请检查网络、服务器权限及官方发行版本后重试")
    finally:
        if temporary:
            try:
                os.unlink(temporary)
            except OSError:
                pass


def codex_installed_path() -> str | None:
    """从固定摘要包复核所有发行文件，不信任可修改的标记文件。"""
    try:
        root = _codex_directory() / "0.175.0"
        archive, executable = root / "package.tar.gz", root / "bin" / "codex.exe"
        if _is_link(root) or _is_link(archive) or _is_link(executable):
            return None
        if not archive.is_file() or not executable.is_file() or archive.stat().st_size > _MAX_BYTES:
            return None
        with archive.open("rb") as handle:
            if hashlib.file_digest(handle, "sha256").hexdigest() != _CODEX_SHA256:
                return None
        with tarfile.open(archive, "r:gz") as package:
            found_executable = False
            for member in package:
                name = member.name.removeprefix("./").rstrip("/")
                if name in {"", "."} and member.isdir():
                    continue
                parts = _safe_parts(name)
                path = _checked_managed_path(root, parts)
                if member.isdir():
                    continue
                if not member.isfile() or member.size > _MAX_BYTES or not path.is_file():
                    return None
                source = package.extractfile(member)
                if source is None:
                    return None
                with source, path.open("rb") as installed:
                    if hashlib.file_digest(source, "sha256").digest() != hashlib.file_digest(installed, "sha256").digest():
                        return None
                if name == "bin/codex.exe":
                    found_executable = True
            return str(executable) if found_executable else None
    except (OSError, ValueError, KeyError, tarfile.TarError):
        return None


def codex_status() -> dict[str, Any]:
    with _codex_lock:
        return {**_codex_state, "provider": "codex", "version": "0.175.0", "supported": _supported()}


def codex_start() -> dict[str, Any]:
    if not _supported():
        raise CleanroomException(400, "CLI_PLATFORM_UNSUPPORTED", "此安装器目前仅支持 Windows x64")
    if shutil.which("codex"):
        raise CleanroomException(409, "CLI_ALREADY_FOUND", "服务器已发现 Codex，请先检测现有安装")
    with _codex_lock:
        if _codex_state["state"] == "running":
            raise CleanroomException(409, "CLI_INSTALL_IN_PROGRESS", "Codex 正在安装")
        _codex_state.update(state="running", message="正在下载并校验官方发行包")
        threading.Thread(target=_install_codex, name="gw-codex-install", daemon=True).start()
        return {**_codex_state, "provider": "codex", "version": "0.175.0", "supported": True}


def _check_codex_version(root: Path) -> None:
    executable = root / "bin" / "codex.exe"
    safe_env = {key: os.environ[key] for key in ("SystemRoot", "WINDIR", "TEMP", "TMP", "PATH", "PATHEXT") if key in os.environ}
    options: dict[str, Any] = {"stdin": subprocess.DEVNULL, "stdout": subprocess.PIPE, "stderr": subprocess.STDOUT, "shell": False, "env": safe_env}
    if os.name == "nt":
        options["creationflags"] = getattr(subprocess, "CREATE_NO_WINDOW", 0)
    process = subprocess.Popen([str(executable), "--version"], **options)
    code, output, reason = run_limited_process(process, 20, max_bytes=8192)
    if reason or code != 0 or b"0.175.0" not in output:
        raise OSError("CLI 启动或版本校验失败")


def _install_codex() -> None:
    stage: Path | None = None
    label = "准备服务器目录"
    try:
        parent = _codex_directory()
        parent.mkdir(parents=True, exist_ok=True)
        target = parent / "0.175.0"
        if target.exists() or _is_link(target):
            with _codex_lock:
                _codex_state.update(message="正在校验现有安装")
            if not codex_installed_path():
                with _codex_lock:
                    _codex_state.update(state="failed", message="现有安装未通过完整性校验，未覆盖。请检查安装目录后重试")
                return
            label = "现有 CLI 运行检查（未覆盖）"
            _check_codex_version(target)
            with _codex_lock:
                _codex_state.update(state="done", message="现有安装校验通过，已跳过安装")
            return
        stage = Path(tempfile.mkdtemp(prefix="codex-", dir=parent))
        archive = stage / "package.tar.gz"
        label = "下载官方发行包"
        digest = hashlib.sha256()
        deadline = time.monotonic() + 900
        count = 0
        opener = urllib.request.build_opener(_SafeRedirect({"github.com", "release-assets.githubusercontent.com"}))
        with opener.open(urllib.request.Request(_CODEX_URL, headers={"User-Agent": "Gods-Workbench"}), timeout=20) as response, archive.open("xb") as output:
            parsed = urllib.parse.urlsplit(response.geturl())
            if parsed.scheme != "https" or parsed.hostname not in {"github.com", "release-assets.githubusercontent.com"}:
                raise OSError("下载来源不受信任")
            while chunk := response.read(1024 * 1024):
                count += len(chunk)
                if count > _MAX_BYTES or time.monotonic() >= deadline:
                    raise OSError("下载超限")
                digest.update(chunk)
                output.write(chunk)
                with _codex_lock:
                    _codex_state["message"] = f"正在下载官方发行包，已接收 {count // (1024 * 1024)} MB"
        label = f"校验发行包摘要（已接收 {count} 字节）"
        if count != _CODEX_SIZE or digest.hexdigest() != _CODEX_SHA256:
            raise OSError("发行包摘要不匹配")
        label = "解包发行文件"
        total = 0
        with tarfile.open(archive, "r:gz") as package:
            members = package.getmembers()
            if len(members) > 1000:
                raise OSError("发行包含过多文件")
            for member in members:
                name = member.name.removeprefix("./").rstrip("/")
                if name in {"", "."} and member.isdir():
                    continue
                parts = name.split("/")
                if not name or any(part in {"", ".", ".."} for part in parts) or "\\" in name or ":" in name:
                    raise OSError("发行包含非法路径")
                destination = stage.joinpath(*parts)
                if member.isdir():
                    destination.mkdir(parents=True, exist_ok=True)
                elif member.isfile():
                    total += member.size
                    if total > 1024 * 1024 * 1024:
                        raise OSError("发行包解压超限")
                    destination.parent.mkdir(parents=True, exist_ok=True)
                    source = package.extractfile(member)
                    if source is None:
                        raise OSError("发行包文件缺失")
                    with source, destination.open("xb") as output:
                        shutil.copyfileobj(source, output, length=1024 * 1024)
                else:
                    raise OSError("发行包含不受支持的链接")
        label = "检查 CLI 版本"
        _check_codex_version(stage)
        label = "写入安装目录"
        os.rename(stage, target)
        stage = None
        with _codex_lock:
            _codex_state.update(state="done", message="安装完成，已校验发行包和版本")
    except (OSError, ValueError, tarfile.TarError):
        with _codex_lock:
            _codex_state.update(state="failed", message=f"{label}失败，请检查网络及服务器目录权限后重试")
    finally:
        if stage is not None and stage.exists():
            resolved_parent = parent.resolve()
            resolved_stage = stage.resolve()
            if resolved_stage.is_relative_to(resolved_parent) and resolved_stage != resolved_parent:
                shutil.rmtree(resolved_stage, ignore_errors=True)


def _safe_parts(name: str) -> list[str]:
    name = name.removeprefix("./").rstrip("/")
    parts = name.split("/")
    if not name or any(part in {"", ".", ".."} for part in parts) or "\\" in name or ":" in name:
        raise OSError("发行包含非法路径")
    return parts


def _checked_managed_path(root: Path, parts: list[str]) -> Path:
    """拒绝受控目录内任一链接或 Windows 目录联接。"""
    current = root
    for part in parts:
        current = current / part
        if _is_link(current):
            raise OSError("受控安装包含链接")
    return current


def _download_fixed(url: str, path: Path, algorithm: str, expected: str) -> None:
    host = urllib.parse.urlsplit(url).hostname
    if not host:
        raise OSError("来源不合法")
    opener = urllib.request.build_opener(_SafeRedirect({host}))
    digest = hashlib.new(algorithm)
    count = 0
    deadline = time.monotonic() + 900
    with opener.open(urllib.request.Request(url, headers={"User-Agent": "Gods-Workbench"}), timeout=20) as response, path.open("xb") as output:
        parsed = urllib.parse.urlsplit(response.geturl())
        if parsed.scheme != "https" or parsed.hostname != host:
            raise OSError("来源不合法")
        while chunk := response.read(1024 * 1024):
            count += len(chunk)
            if count > _MAX_BYTES or time.monotonic() >= deadline:
                raise OSError("下载超限")
            digest.update(chunk)
            output.write(chunk)
            with _gemini_lock:
                _gemini_state["message"] = f"正在下载官方发行包，已接收 {count // (1024 * 1024)} MB"
    if digest.hexdigest() != expected:
        raise OSError("发行包摘要不匹配")


def _extract_node(archive: Path, stage: Path) -> None:
    with zipfile.ZipFile(archive) as package:
        entries = package.infolist()
        if len(entries) > 10000 or sum(item.file_size for item in entries) > 1024 * 1024 * 1024:
            raise OSError("Node 包解压超限")
        for entry in entries:
            parts = _safe_parts(entry.filename)
            if parts[0] != "node-v22.24.0-win-x64" or stat.S_ISLNK(entry.external_attr >> 16):
                raise OSError("Node 包包含不受支持的路径")
            destination = stage.joinpath(*parts)
            if entry.is_dir():
                destination.mkdir(parents=True, exist_ok=True)
            else:
                destination.parent.mkdir(parents=True, exist_ok=True)
                with package.open(entry) as source, destination.open("xb") as output:
                    shutil.copyfileobj(source, output, length=1024 * 1024)


def _extract_gemini(archive: Path, stage: Path) -> None:
    with tarfile.open(archive, "r:gz") as package:
        entries = package.getmembers()
        if len(entries) > 10000 or sum(item.size for item in entries) > 1024 * 1024 * 1024:
            raise OSError("Gemini 包解压超限")
        for entry in entries:
            parts = _safe_parts(entry.name)
            if parts[0] != "package":
                raise OSError("Gemini 包包含不受支持的路径")
            destination = stage.joinpath(*parts)
            if entry.isdir():
                destination.mkdir(parents=True, exist_ok=True)
            elif entry.isfile():
                destination.parent.mkdir(parents=True, exist_ok=True)
                source = package.extractfile(entry)
                if source is None:
                    raise OSError("发行包文件缺失")
                with source, destination.open("xb") as output:
                    shutil.copyfileobj(source, output, length=1024 * 1024)
            else:
                raise OSError("发行包含不受支持的链接")


def gemini_installed() -> bool:
    """校验固定原包及其释放的全部文件，不把残缺安装当成可用。"""
    try:
        root = _gemini_directory() / "0.73.0"
        node_archive, gemini_archive = root / "node.zip", root / "gemini.tgz"
        if _is_link(root) or _is_link(node_archive) or _is_link(gemini_archive):
            return False
        for path, algorithm, expected in ((node_archive, "sha256", _NODE_SHA256), (gemini_archive, "sha512", _GEMINI_SHA512)):
            if not path.is_file() or path.stat().st_size > _MAX_BYTES:
                return False
            with path.open("rb") as handle:
                if hashlib.file_digest(handle, algorithm).hexdigest() != expected:
                    return False
        with zipfile.ZipFile(node_archive) as package:
            for entry in package.infolist():
                parts = _safe_parts(entry.filename)
                if entry.is_dir():
                    continue
                path = _checked_managed_path(root, parts)
                if path.is_symlink() or not path.is_file():
                    return False
                with package.open(entry) as source, path.open("rb") as installed:
                    if hashlib.file_digest(source, "sha256").digest() != hashlib.file_digest(installed, "sha256").digest():
                        return False
        with tarfile.open(gemini_archive, "r:gz") as package:
            for entry in package:
                parts = _safe_parts(entry.name)
                if entry.isdir():
                    continue
                if not entry.isfile():
                    return False
                path = _checked_managed_path(root, parts)
                if path.is_symlink() or not path.is_file():
                    return False
                source = package.extractfile(entry)
                if source is None:
                    return False
                with source, path.open("rb") as installed:
                    if hashlib.file_digest(source, "sha256").digest() != hashlib.file_digest(installed, "sha256").digest():
                        return False
        return True
    except (OSError, ValueError, tarfile.TarError, zipfile.BadZipFile):
        return False


def gemini_status() -> dict[str, Any]:
    with _gemini_lock:
        return {**_gemini_state, "provider": "gemini", "version": "0.73.0", "supported": _supported()}


def gemini_start() -> dict[str, Any]:
    if not _supported():
        raise CleanroomException(400, "CLI_PLATFORM_UNSUPPORTED", "此安装器目前仅支持 Windows x64")
    if shutil.which("gemini"):
        raise CleanroomException(409, "CLI_ALREADY_FOUND", "服务器已发现 Gemini，请先检测现有安装")
    with _gemini_lock:
        if _gemini_state["state"] == "running":
            raise CleanroomException(409, "CLI_INSTALL_IN_PROGRESS", "Gemini 正在安装")
        _gemini_state.update(state="running", message="正在准备 Node 和 Gemini 官方发行包")
        threading.Thread(target=_install_gemini, name="gw-gemini-install", daemon=True).start()
        return {**_gemini_state, "provider": "gemini", "version": "0.73.0", "supported": True}


def _check_gemini_version(root: Path) -> None:
    node = root / "node-v22.24.0-win-x64" / "node.exe"
    main = root / "package" / "bundle" / "gemini.js"
    safe_env = {key: os.environ[key] for key in ("SystemRoot", "WINDIR", "TEMP", "TMP", "PATH", "PATHEXT") if key in os.environ}
    options: dict[str, Any] = {"stdin": subprocess.DEVNULL, "stdout": subprocess.PIPE, "stderr": subprocess.STDOUT, "shell": False, "env": safe_env}
    if os.name == "nt":
        options["creationflags"] = getattr(subprocess, "CREATE_NO_WINDOW", 0)
    process = subprocess.Popen([str(node), str(main), "--version"], **options)
    code, output, reason = run_limited_process(process, 30, max_bytes=8192)
    if reason or code != 0 or b"0.73.0" not in output:
        raise OSError("CLI 启动或版本校验失败")


def _install_gemini() -> None:
    stage: Path | None = None
    label = "准备服务器目录"
    try:
        parent = _gemini_directory()
        parent.mkdir(parents=True, exist_ok=True)
        target = parent / "0.73.0"
        if target.exists() or _is_link(target):
            with _gemini_lock:
                _gemini_state.update(message="正在校验现有安装")
            if not gemini_installed():
                with _gemini_lock:
                    _gemini_state.update(state="failed", message="现有安装未通过完整性校验，未覆盖。请检查安装目录后重试")
                return
            label = "现有 CLI 运行检查（未覆盖）"
            _check_gemini_version(target)
            with _gemini_lock:
                _gemini_state.update(state="done", message="现有安装校验通过，已跳过安装")
            return
        stage = Path(tempfile.mkdtemp(prefix="gemini-", dir=parent))
        label = "下载并校验 Node"
        _download_fixed(_NODE_URL, stage / "node.zip", "sha256", _NODE_SHA256)
        label = "下载并校验 Gemini"
        _download_fixed(_GEMINI_URL, stage / "gemini.tgz", "sha512", _GEMINI_SHA512)
        label = "解包官方发行文件"
        _extract_node(stage / "node.zip", stage)
        _extract_gemini(stage / "gemini.tgz", stage)
        label = "检查 CLI 版本"
        _check_gemini_version(stage)
        label = "写入安装目录"
        os.rename(stage, target)
        stage = None
        with _gemini_lock:
            _gemini_state.update(state="done", message="安装完成，已校验官方发行包和版本")
    except (OSError, ValueError, tarfile.TarError, zipfile.BadZipFile):
        with _gemini_lock:
            _gemini_state.update(state="failed", message=f"{label}失败，请检查网络及服务器目录权限后重试")
    finally:
        if stage is not None and stage.exists():
            resolved_parent = parent.resolve()
            resolved_stage = stage.resolve()
            if resolved_stage.is_relative_to(resolved_parent) and resolved_stage != resolved_parent:
                shutil.rmtree(resolved_stage, ignore_errors=True)
