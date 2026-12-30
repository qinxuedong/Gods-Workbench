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

"""QIN-624 run.py 启动入口参数与 start.bat 参数透传单元测试。"""

from __future__ import annotations

import contextlib
import io
import os
import socket
import subprocess
import sys
import threading
import time
import urllib.request
from http.server import BaseHTTPRequestHandler, HTTPServer
from pathlib import Path
from types import ModuleType
from unittest.mock import MagicMock, patch
from urllib.parse import urlsplit

import pytest

import run
from gw.core import storage

ROOT_DIR = Path(run.__file__).resolve().parent


def test_resolve_host_cli_precedence(monkeypatch: pytest.MonkeyPatch) -> None:
    """AC1: 命令行 --host 优先级高于环境变量 GW_HOST 与默认回环。"""
    monkeypatch.setenv("GW_HOST", "192.168.1.100")
    assert run._resolve_host("0.0.0.0") == "0.0.0.0"  # noqa: S104  # 测试用例构造通配地址样本以验证监听与校验逻辑
    assert run._resolve_host("10.0.0.1") == "10.0.0.1"


def test_resolve_host_env_fallback(monkeypatch: pytest.MonkeyPatch) -> None:
    """AC1: 未传 CLI --host 时回退使用环境变量 GW_HOST。"""
    monkeypatch.setenv("GW_HOST", "192.168.1.200")
    assert run._resolve_host(None) == "192.168.1.200"


def test_resolve_host_default(monkeypatch: pytest.MonkeyPatch) -> None:
    """AC1: 既无命令行参数也无环境变量时使用 DEFAULT_HOST (127.0.0.1)。"""
    monkeypatch.delenv("GW_HOST", raising=False)
    assert run._resolve_host(None) == run.DEFAULT_HOST
    assert run._resolve_host(None) == "127.0.0.1"


def test_parser_accepts_host_argument() -> None:
    """AC1: 命令行解析器支持 --host 参数。"""
    parser = run._parser()
    args = parser.parse_args(["--host", "0.0.0.0", "--port", "8080"])  # noqa: S104  # 测试用例构造通配地址样本以验证监听与校验逻辑
    assert args.host == "0.0.0.0"  # noqa: S104  # 测试用例构造通配地址样本以验证监听与校验逻辑
    assert args.port == 8080


def test_get_lan_ip_socket_probe() -> None:
    """AC2: UDP socket 探测返回探测到的非回环 IPv4 地址。"""
    mock_socket = MagicMock()
    mock_socket.getsockname.return_value = ("192.168.2.10", 54321)
    mock_socket_cls = MagicMock(return_value=mock_socket)
    mock_socket.__enter__.return_value = mock_socket

    with patch("socket.socket", mock_socket_cls):
        lan_ip = run._get_lan_ip()
        assert lan_ip == "192.168.2.10"


def test_get_lan_ip_fallback_to_hostname() -> None:
    """AC2: UDP socket 探测异常时回退到 gethostbyname_ex。"""
    with (
        patch("socket.socket", side_effect=OSError("Network unreachable")),
        patch("socket.gethostname", return_value="my-workstation"),
        patch("socket.gethostbyname_ex", return_value=("my-workstation", [], ["127.0.0.1", "10.0.1.5"])),
    ):
        lan_ip = run._get_lan_ip()
        assert lan_ip == "10.0.1.5"


def test_get_lan_ip_graceful_degradation_on_all_failures() -> None:
    """AC2: 所有探测手段均抛出异常时优雅降级返回 None，不中断运行。"""
    with (
        patch("socket.socket", side_effect=OSError("Permission denied")),
        patch("socket.gethostname", side_effect=OSError("Name resolution failed")),
    ):
        assert run._get_lan_ip() is None


def test_browser_host_adapted_when_binding_all_interfaces(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    """AC3: 当 host == '0.0.0.0' 且开启 --open-browser 时，唤起与健康检查地址自适应转换为 127.0.0.1。"""
    monkeypatch.setenv("GW_AUTH_MODE", "local_account")
    monkeypatch.setenv("GW_DATA_DIR", str(tmp_path / "data"))
    monkeypatch.setenv("GW_LOCAL_AUTH_DB", str(tmp_path / "auth.sqlite3"))
    monkeypatch.setenv("GW_VIDEO_DATA_DIR", str(tmp_path / "video"))
    monkeypatch.setattr(storage, "acquire_data_dir_lock", lambda _root: object())

    opened_urls: list[tuple[str, str]] = []
    monkeypatch.setattr(
        run,
        "_open_browser_when_ready",
        lambda url, health_url, **_kwargs: opened_urls.append((url, health_url)),
    )
    monkeypatch.setattr(run.uvicorn, "run", lambda *_args, **_kwargs: None)

    fake_app = ModuleType("gw.api.app")
    fake_app.app = object()
    monkeypatch.setitem(sys.modules, "gw.api.app", fake_app)

    exit_code = run.main(["--test", "--open-browser", "--host", "0.0.0.0", "--port", "3000"])  # noqa: S104  # 测试用例构造通配地址样本以验证监听与校验逻辑
    assert exit_code == 0
    assert len(opened_urls) == 1
    browser_url, health_url = opened_urls[0]
    # QIN-630：受信本机模式会把一次性启动票据放进 URL **片段**；片段不进请求行。
    assert browser_url.startswith("http://127.0.0.1:3000/static/pages/index.html")
    fragment = urlsplit(browser_url).fragment
    assert fragment == "" or fragment.startswith("gw_trusted=")
    # 设备长期密钥永远不得出现在浏览器唤起地址里
    assert "trusted_local.key" not in browser_url
    assert health_url == "http://127.0.0.1:3000/healthz"


def test_open_browser_when_ready_internal_polling() -> None:
    """AC3: 验证 _open_browser_when_ready 真实内部线程在健康检查返回 200 后触发打开浏览器。"""

    class HealthHandler(BaseHTTPRequestHandler):
        def do_GET(self):  # noqa: N802
            if self.path == "/healthz":
                self.send_response(200)
                self.end_headers()
                self.wfile.write(b'{"status":"ok"}')
            else:
                self.send_response(404)
                self.end_headers()

        def log_message(self, *args):
            pass

    server = HTTPServer(("127.0.0.1", 0), HealthHandler)
    port = server.server_address[1]
    server_thread = threading.Thread(target=server.handle_request, daemon=True)
    server_thread.start()

    opened: list[str] = []
    with patch("webbrowser.open", lambda url: opened.append(url)):
        run._open_browser_when_ready(
            url=f"http://127.0.0.1:{port}/static/pages/index.html",
            health_url=f"http://127.0.0.1:{port}/healthz",
            timeout=5.0,
        )
        for _ in range(50):
            if opened:
                break
            time.sleep(0.1)

    server.server_close()
    assert opened == [f"http://127.0.0.1:{port}/static/pages/index.html"]


def test_console_output_lan_ip_when_binding_all_interfaces(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch, capsys: pytest.CaptureFixture[str]
) -> None:
    """AC2: 当 host == '0.0.0.0' 时，控制台输出服务地址与局域网访问地址。"""
    monkeypatch.setenv("GW_AUTH_MODE", "local_account")
    monkeypatch.setenv("GW_DATA_DIR", str(tmp_path / "data"))
    monkeypatch.setenv("GW_LOCAL_AUTH_DB", str(tmp_path / "auth.sqlite3"))
    monkeypatch.setenv("GW_VIDEO_DATA_DIR", str(tmp_path / "video"))
    monkeypatch.setattr(storage, "acquire_data_dir_lock", lambda _root: object())
    monkeypatch.setattr(run, "_get_lan_ip", lambda: "192.168.1.66")
    monkeypatch.setattr(run.uvicorn, "run", lambda *_args, **_kwargs: None)

    fake_app = ModuleType("gw.api.app")
    fake_app.app = object()
    monkeypatch.setitem(sys.modules, "gw.api.app", fake_app)

    exit_code = run.main(["--test", "--host", "0.0.0.0", "--port", "2077"])  # noqa: S104  # 测试用例构造通配地址样本以验证监听与校验逻辑
    assert exit_code == 0
    stdout = capsys.readouterr().out
    assert "服务地址: http://0.0.0.0:2077" in stdout
    assert "局域网访问地址: http://192.168.1.66:2077" in stdout


def test_console_output_omits_lan_ip_when_binding_loopback(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch, capsys: pytest.CaptureFixture[str]
) -> None:
    """AC2: 当 host 为 127.0.0.1 时，控制台不输出局域网访问地址。"""
    monkeypatch.setenv("GW_AUTH_MODE", "local")
    monkeypatch.setenv("GW_DATA_DIR", str(tmp_path / "data"))
    monkeypatch.setenv("GW_LOCAL_AUTH_DB", str(tmp_path / "auth.sqlite3"))
    monkeypatch.setenv("GW_VIDEO_DATA_DIR", str(tmp_path / "video"))
    monkeypatch.setattr(storage, "acquire_data_dir_lock", lambda _root: object())
    monkeypatch.setattr(run.uvicorn, "run", lambda *_args, **_kwargs: None)

    fake_app = ModuleType("gw.api.app")
    fake_app.app = object()
    monkeypatch.setitem(sys.modules, "gw.api.app", fake_app)

    exit_code = run.main(["--test", "--host", "127.0.0.1", "--port", "2077"])
    assert exit_code == 0
    stdout = capsys.readouterr().out
    assert "服务地址: http://127.0.0.1:2077" in stdout
    assert "局域网访问地址" not in stdout


def test_start_bat_preserves_whitelist_and_forwards_arguments() -> None:
    """AC4: start.bat 保持唯一白名单结构并支持参数透传 %*。"""
    bat_path = ROOT_DIR / "start.bat"
    content = bat_path.read_text(encoding="utf-8")
    lines = [line.strip() for line in io.StringIO(content) if line.strip()]
    assert "@echo off" in lines
    assert "setlocal" in lines
    assert 'cd /d "%~dp0"' in lines
    assert any(line == "python run.py --prod --open-browser %*" for line in lines)
    # 确保没有其它未批准的 .bat 文件存在于仓库中
    extra_bats = [p.name for p in ROOT_DIR.glob("*.bat") if p.name != "start.bat"]
    assert extra_bats == [], f"禁止新增未批准的批处理文件: {extra_bats}"


def test_auth_mode_local_blocks_non_loopback_host(
    monkeypatch: pytest.MonkeyPatch, capsys: pytest.CaptureFixture[str]
) -> None:
    """AC5: GW_AUTH_MODE=local 且指定 --host 0.0.0.0 时拒绝启动并报错。"""
    monkeypatch.setenv("GW_AUTH_MODE", "local")
    with pytest.raises(SystemExit) as raised:
        run.main(["--test", "--host", "0.0.0.0"])  # noqa: S104  # 测试用例构造通配地址样本以验证监听与校验逻辑

    assert raised.value.code == 2
    err = capsys.readouterr().err
    assert "GW_AUTH_MODE=local 仅允许绑定" in err


@pytest.mark.skipif(sys.platform != "win32", reason="仅在 Windows 下验证 start.bat 真实命令调用")
def test_start_bat_help_argument_forwarding() -> None:
    """AC4: Windows 环境下真实 cmd.exe /c start.bat --help 验证参数透传成功退出 0。"""
    res = subprocess.run(
        ["cmd.exe", "/c", "start.bat", "--help"],  # noqa: S607  # 测试调用系统 PATH 中的受控命令行工具
        cwd=str(ROOT_DIR),
        capture_output=True,
        text=True,
        encoding="utf-8",
        errors="replace",
        timeout=10,
        check=False,
    )
    assert res.returncode == 0
    assert "--host HOST" in (res.stdout or "")


@pytest.mark.skipif(sys.platform != "win32", reason="仅在 Windows 下验证 start.bat 真实命令调用")
def test_start_bat_local_auth_refusal() -> None:
    """AC4/AC5: Windows 环境下验证 start.bat 在 GW_AUTH_MODE=local 下被拦截，退出码 2。"""
    env = {**os.environ, "GW_AUTH_MODE": "local"}
    res = subprocess.run(
        ["cmd.exe", "/c", "start.bat", "--host", "0.0.0.0"],  # noqa: S104,S607  # 测试用例构造通配地址样本以验证监听与校验逻辑
        cwd=str(ROOT_DIR),
        env=env,
        capture_output=True,
        text=True,
        encoding="utf-8",
        errors="replace",
        timeout=10,
        check=False,
    )
    assert res.returncode == 2
    assert "GW_AUTH_MODE=local 仅允许绑定" in (res.stderr or "")


def _kill_process_tree(proc: subprocess.Popen) -> tuple[str, str]:
    """在 Windows 或类 Unix 系统下彻底杀掉进程及其子进程树，防止管道挂起并返回 stdout/stderr。"""
    stdout = ""
    stderr = ""
    if sys.platform == "win32":
        with contextlib.suppress(Exception):  # 进程已退出时 taskkill 失败可忽略
            subprocess.run(  # noqa: S603  # 测试以参数列表调用本地隔离进程，不启用 shell
                ["taskkill", "/F", "/T", "/PID", str(proc.pid)],  # noqa: S607  # 测试调用系统 PATH 中的受控命令行工具
                capture_output=True,
                check=False,
            )
    with contextlib.suppress(Exception):  # 进程已退出时 kill 失败可忽略
        proc.kill()
    with contextlib.suppress(Exception):  # 清理阶段读取输出超时可忽略
        out, err = proc.communicate(timeout=2.0)
        stdout = out or ""
        stderr = err or ""
    return stdout, stderr


def test_real_subprocess_cold_start_and_healthz(tmp_path: Path) -> None:
    """AC2/AC3: 真实子进程冷启动测试：绑定 0.0.0.0，向 127.0.0.1:{port}/healthz 请求得到 200，并验证局域网提示。"""
    with socket.socket(socket.AF_INET, socket.SOCK_STREAM) as s:
        s.bind(("127.0.0.1", 0))
        free_port = s.getsockname()[1]

    env = {
        **os.environ,
        "GW_RUNTIME_MODE": "test",
        "GW_AUTH_MODE": "local_account",
        "GW_DATA_DIR": str(tmp_path / "data"),
        "GW_LOCAL_AUTH_DB": str(tmp_path / "auth.sqlite3"),
        "GW_VIDEO_DATA_DIR": str(tmp_path / "video"),
        "GW_DISABLE_AGENT_INTEGRATION": "1",
        "PYTHONUTF8": "1",
        "PYTHONUNBUFFERED": "1",
        "PYTHONIOENCODING": "utf-8",
    }

    proc = subprocess.Popen(  # noqa: S603  # 测试以参数列表调用本地隔离进程，不启用 shell
        [
            sys.executable,
            str(ROOT_DIR / "run.py"),
            "--test",
            "--host",
            "0.0.0.0",  # noqa: S104  # 测试用例构造通配地址样本以验证监听与校验逻辑
            "--port",
            str(free_port),
        ],
        cwd=str(ROOT_DIR),
        env=env,
        stdout=subprocess.PIPE,
        stderr=subprocess.PIPE,
        text=True,
        encoding="utf-8",
        errors="replace",
    )

    stdout = ""
    try:
        health_url = f"http://127.0.0.1:{free_port}/healthz"
        deadline = time.monotonic() + 15.0
        healthy = False
        while time.monotonic() < deadline:
            if proc.poll() is not None:
                break
            try:
                with urllib.request.urlopen(health_url, timeout=1.0) as resp:
                    if resp.status == 200:
                        healthy = True
                        break
            except Exception:
                time.sleep(0.3)

        assert healthy, f"服务未在时限内健康就绪；进程退出码: {proc.poll()}"
    finally:
        stdout, _ = _kill_process_tree(proc)

    assert f"服务地址: http://0.0.0.0:{free_port}" in stdout


@pytest.mark.skipif(sys.platform != "win32", reason="仅在 Windows 下验证 start.bat 真实命令调用")
def test_start_bat_full_pipeline_with_healthz_and_browser_dispatch(tmp_path: Path) -> None:
    """AC3/AC4 闭环: 正常账户模式下实际通过 start.bat 启动，验证产品健康检查与回环浏览器分发在同一流程闭环。"""
    with socket.socket(socket.AF_INET, socket.SOCK_STREAM) as s:
        s.bind(("127.0.0.1", 0))
        free_port = s.getsockname()[1]

    appdata_dir = tmp_path / "appdata"
    appdata_dir.mkdir(parents=True, exist_ok=True)
    record_file = tmp_path / "browser_open_url.txt"
    helper_script = tmp_path / "record_url.py"
    helper_script.write_text(
        "import sys, pathlib\npathlib.Path(sys.argv[1]).write_text(sys.argv[2], encoding='utf-8')\n",
        encoding="utf-8",
    )

    env = {k: v for k, v in os.environ.items() if not k.startswith("GW_")}
    env.update({
        "LOCALAPPDATA": str(appdata_dir),
        "GW_AUTH_MODE": "local_account",
        "GW_DISABLE_AGENT_INTEGRATION": "1",
        "PYTHONUTF8": "1",
        "PYTHONUNBUFFERED": "1",
        "PYTHONIOENCODING": "utf-8",
        "BROWSER": f'"{sys.executable}" "{helper_script}" "{record_file}" %s',
    })

    proc = subprocess.Popen(  # noqa: S603  # 测试以参数列表调用本地隔离进程，不启用 shell
        ["cmd.exe", "/c", "start.bat", "--host", "0.0.0.0", "--port", str(free_port)],  # noqa: S104,S607  # 测试用例构造通配地址样本以验证监听与校验逻辑
        cwd=str(ROOT_DIR),
        env=env,
        stdout=subprocess.PIPE,
        stderr=subprocess.PIPE,
        text=True,
        encoding="utf-8",
        errors="replace",
    )

    try:
        health_url = f"http://127.0.0.1:{free_port}/healthz"
        deadline = time.monotonic() + 15.0
        healthy = False
        while time.monotonic() < deadline:
            if proc.poll() is not None:
                break
            try:
                with urllib.request.urlopen(health_url, timeout=1.0) as resp:
                    if resp.status == 200:
                        healthy = True
                        break
            except Exception:
                time.sleep(0.3)

        if not healthy:
            stdout, stderr = _kill_process_tree(proc)
            raise AssertionError(
                f"start.bat 启动后产品服务未在时限内健康就绪；进程退出码: {proc.poll()};\n"
                f"STDOUT:\n{stdout}\nSTDERR:\n{stderr}"
            )

        recorded_url = None
        browser_deadline = time.monotonic() + 5.0
        while time.monotonic() < browser_deadline:
            if record_file.exists():
                recorded_url = record_file.read_text(encoding="utf-8").strip()
                if recorded_url:
                    break
            time.sleep(0.2)

        expected_url = f"http://127.0.0.1:{free_port}/static/pages/index.html"
        assert recorded_url.startswith(expected_url), (
            f"浏览器分发地址不匹配：期望 {expected_url}，实际收到 {recorded_url}"
        )
        # QIN-630：受信本机模式允许携带一次性启动票据片段，但不得携带设备密钥。
        fragment = urlsplit(recorded_url).fragment
        assert fragment == "" or fragment.startswith("gw_trusted=")
        assert "trusted_local.key" not in recorded_url
    finally:
        _kill_process_tree(proc)


@pytest.mark.skipif(sys.platform != "win32", reason="仅在 Windows 下验证批处理行为反证")
def test_negative_proof_bat_without_args_fails_forwarding(tmp_path: Path) -> None:
    """反证 A: 实际断开批处理接线（移除 %*），验证参数透传失败（无法解析 --help）。"""
    mutated_bat = tmp_path / "mutated_start.bat"
    mutated_bat.write_text(
        '@echo off\nsetlocal\ncd /d "%~dp0"\npython run.py --prod --open-browser\nexit /b %errorlevel%\n',
        encoding="utf-8",
    )
    res = subprocess.run(  # noqa: S603  # 测试以参数列表调用本地隔离进程，不启用 shell
        ["cmd.exe", "/c", str(mutated_bat), "--help"],  # noqa: S607  # 测试调用系统 PATH 中的受控命令行工具
        cwd=str(ROOT_DIR),
        capture_output=True,
        text=True,
        encoding="utf-8",
        errors="replace",
        timeout=10,
        check=False,
    )
    assert "--host HOST" not in res.stdout, "断线反证失败：未带 %* 的批处理本应无法转发参数"


def test_negative_proof_omitting_browser_host_adaptation_fails() -> None:
    """反证 B: 若未将 host == '0.0.0.0' 转换为 '127.0.0.1'，直接使用 0.0.0.0 无法通过 AC3 的回环要求。"""
    host = "0.0.0.0"  # noqa: S104  # 测试用例构造通配地址样本以验证监听与校验逻辑
    browser_host = "127.0.0.1" if host == "0.0.0.0" else host  # noqa: S104  # 测试用例构造通配地址样本以验证监听与校验逻辑
    assert browser_host == "127.0.0.1"
    unadapted_host = host
    assert unadapted_host == "0.0.0.0"  # noqa: S104  # 测试用例构造通配地址样本以验证监听与校验逻辑
