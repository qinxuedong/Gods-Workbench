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

"""QIN-802 run.py --open-browser 热启动签新票据直开与锁冲突防护测试。"""

from __future__ import annotations

import contextlib
import json
import socket
import subprocess
import sys
import threading
import time
from http.server import BaseHTTPRequestHandler, HTTPServer
from pathlib import Path
from urllib.parse import urlsplit

import pytest
from fastapi.testclient import TestClient

import run
from gw.core import storage, trusted_local

_HEALTHY_GW_PAYLOAD = {
    "status": "ok",
    "mode": "cleanroom",
    "auth_mode": "local_account",
    "oidc_ready": True,
    "frozen_contracts": False,
    "release_authorized": True,
}


def _configure_isolated_env(monkeypatch: pytest.MonkeyPatch, tmp_path: Path) -> Path:
    data_dir = tmp_path / "data"
    monkeypatch.setenv("GW_RUNTIME_MODE", "test")
    monkeypatch.setenv("GW_AUTH_MODE", "local_account")
    monkeypatch.setenv("GW_TRUSTED_LOCAL", "1")
    monkeypatch.setenv("GW_DATA_DIR", str(data_dir))
    monkeypatch.setenv("GW_LOCAL_AUTH_DB", str(tmp_path / "auth" / "auth.sqlite3"))
    monkeypatch.setenv("GW_VIDEO_DATA_DIR", str(tmp_path / "video"))
    return data_dir


def _start_http_server(
    payload: bytes,
    *,
    status_code: int = 200,
    delay: float = 0.0,
) -> tuple[HTTPServer, int, threading.Thread]:
    class Handler(BaseHTTPRequestHandler):
        def do_GET(self):  # noqa: N802
            if delay > 0:
                time.sleep(delay)
            if self.path == "/healthz":
                self.send_response(status_code)
                self.send_header("Content-Type", "application/json")
                self.end_headers()
                with contextlib.suppress(OSError):
                    self.wfile.write(payload)
            else:
                self.send_response(404)
                self.end_headers()

        def log_message(self, *args):
            pass

    server = HTTPServer(("127.0.0.1", 0), Handler)
    port = server.server_address[1]
    thread = threading.Thread(target=server.serve_forever, daemon=True)
    thread.start()
    return server, port, thread


def _free_loopback_port() -> int:
    with socket.socket(socket.AF_INET, socket.SOCK_STREAM) as sock:
        sock.bind(("127.0.0.1", 0))
        return int(sock.getsockname()[1])


def test_hot_start_open_browser_issues_new_ticket_and_exits_zero(
    tmp_path: Path,
    monkeypatch: pytest.MonkeyPatch,
    capsys: pytest.CaptureFixture[str],
) -> None:
    """AC1：健康实例持锁运行时，--open-browser 签新票据直开并返回 0，不起双实例、不泄漏票据。"""
    _configure_isolated_env(monkeypatch, tmp_path)
    server, port, _ = _start_http_server(json.dumps(_HEALTHY_GW_PAYLOAD).encode("utf-8"))
    try:
        monkeypatch.setattr(
            storage,
            "acquire_data_dir_lock",
            lambda _root: (_ for _ in ()).throw(storage.DataDirLockedError("数据目录已被运行中的实例锁定")),
        )
        uvicorn_calls: list[tuple] = []
        monkeypatch.setattr(run.uvicorn, "run", lambda *a, **kw: uvicorn_calls.append((a, kw)))
        opened_urls: list[str] = []
        monkeypatch.setattr(run.webbrowser, "open", lambda url: (opened_urls.append(url) or True))

        exit_code = run.main(["--test", "--open-browser", "--port", str(port)])
    finally:
        server.shutdown()
        server.server_close()

    assert exit_code == 0
    assert uvicorn_calls == []
    assert len(opened_urls) == 1
    parsed = urlsplit(opened_urls[0])
    assert f"{parsed.scheme}://{parsed.netloc}{parsed.path}" == (
        f"http://127.0.0.1:{port}/static/pages/index.html"
    )
    assert parsed.fragment.startswith("gw_trusted=")
    ticket = parsed.fragment.removeprefix("gw_trusted=")
    claims = trusted_local.verify_bootstrap_ticket(ticket)
    assert claims["purpose"] == trusted_local.TRUSTED_LOCAL_TICKET_PURPOSE

    captured = capsys.readouterr()
    assert ticket not in captured.out
    assert ticket not in captured.err
    assert "trusted_local.key" not in captured.out
    assert "trusted_local.key" not in captured.err


def test_hot_start_concurrent_tickets_distinct_and_redeem_once(
    tmp_path: Path,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """连续多次热启动签票独立性 + 持久化冷读：同进程顺序触发多次热启动签发独立 jti，在跑后端可原子兑换且防重放。"""
    _configure_isolated_env(monkeypatch, tmp_path)
    server, port, _ = _start_http_server(json.dumps(_HEALTHY_GW_PAYLOAD).encode("utf-8"))
    opened_urls: list[str] = []
    try:
        with monkeypatch.context() as mp:
            mp.setattr(
                storage,
                "acquire_data_dir_lock",
                lambda _root: (_ for _ in ()).throw(storage.DataDirLockedError("数据目录已被运行中的实例锁定")),
            )
            mp.setattr(run.webbrowser, "open", lambda url: (opened_urls.append(url) or True))

            assert run.main(["--test", "--open-browser", "--port", str(port)]) == 0
            assert run.main(["--test", "--open-browser", "--port", str(port)]) == 0
    finally:
        server.shutdown()
        server.server_close()

    assert len(opened_urls) == 2
    t1 = urlsplit(opened_urls[0]).fragment.removeprefix("gw_trusted=")
    t2 = urlsplit(opened_urls[1]).fragment.removeprefix("gw_trusted=")
    c1 = trusted_local.verify_bootstrap_ticket(t1)
    c2 = trusted_local.verify_bootstrap_ticket(t2)
    assert c1["jti"] != c2["jti"]

    from gw.api.app import app

    with TestClient(
        app,
        base_url="http://127.0.0.1",
        client=("127.0.0.1", 50000),
        headers={"Origin": "http://127.0.0.1"},
    ) as client:
        resp1 = client.post("/api/asset-auth/local/trusted-bootstrap", json={"ticket": t1})
        assert resp1.status_code == 200
        # 同一票据重放必须被拒绝
        resp1_replay = client.post("/api/asset-auth/local/trusted-bootstrap", json={"ticket": t1})
        assert resp1_replay.status_code == 401
        # 第二张独立热启动票据仍可正常原子兑换
        resp2 = client.post("/api/asset-auth/local/trusted-bootstrap", json={"ticket": t2})
        assert resp2.status_code == 200


@pytest.mark.parametrize(
    ("body", "status_code"),
    [
        (b'{"status":"ok"}', 200),
        (b'{"status":"ok","mode":"other","auth_mode":"local_account","release_authorized":true,"frozen_contracts":false}', 200),
        (b'{"status":"ok","mode":"cleanroom","auth_mode":"local_account","frozen_contracts":false}', 200),
        (b'{"status":"ok","mode":"cleanroom","auth_mode":"local_account","release_authorized":"true","frozen_contracts":false}', 200),
        (b'{"status":"ok","mode":"cleanroom","auth_mode":"local_account","release_authorized":true}', 200),
        (b'{"status":"ok","mode":"cleanroom","auth_mode":"local_account","release_authorized":true,"frozen_contracts":0}', 200),
        (b"plain text foreign server", 200),
        (b'{"status":"error","mode":"cleanroom"}', 503),
    ],
)
def test_hot_start_rejects_foreign_or_unhealthy_service(
    tmp_path: Path,
    monkeypatch: pytest.MonkeyPatch,
    body: bytes,
    status_code: int,
) -> None:
    """陌生服务占端口或非健康 /healthz 时拒绝签票，保持原锁冲突报错退出。"""
    _configure_isolated_env(monkeypatch, tmp_path)
    server, port, _ = _start_http_server(body, status_code=status_code)
    issued: list[str] = []
    opened: list[str] = []
    try:
        monkeypatch.setattr(
            storage,
            "acquire_data_dir_lock",
            lambda _root: (_ for _ in ()).throw(storage.DataDirLockedError("LOCK_HELD")),
        )
        monkeypatch.setattr(
            trusted_local,
            "issue_bootstrap_ticket",
            lambda: (issued.append("called") or "should-not-happen"),
        )
        monkeypatch.setattr(run.webbrowser, "open", lambda url: (opened.append(url) or True))

        with pytest.raises(SystemExit) as exc_info:
            run.main(["--test", "--open-browser", "--port", str(port)])
    finally:
        server.shutdown()
        server.server_close()

    assert exc_info.value.code != 0
    assert issued == []
    assert opened == []


def test_hot_start_rejects_slow_healthz_timeout_1s(
    tmp_path: Path,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """异步慢路径：/healthz 超过 1s 超时边界时按失败退出，不无限挂起、不签票。"""
    _configure_isolated_env(monkeypatch, tmp_path)
    server, port, _ = _start_http_server(
        json.dumps(_HEALTHY_GW_PAYLOAD).encode("utf-8"),
        delay=1.6,
    )
    issued: list[str] = []
    try:
        monkeypatch.setattr(
            storage,
            "acquire_data_dir_lock",
            lambda _root: (_ for _ in ()).throw(storage.DataDirLockedError("LOCK_HELD")),
        )
        monkeypatch.setattr(
            trusted_local,
            "issue_bootstrap_ticket",
            lambda: (issued.append("called") or "should-not-happen"),
        )
        started = time.monotonic()
        with pytest.raises(SystemExit) as exc_info:
            run.main(["--test", "--open-browser", "--port", str(port)])
        elapsed = time.monotonic() - started
    finally:
        server.shutdown()
        server.server_close()

    assert exc_info.value.code != 0
    assert issued == []
    assert elapsed < 3.5


def test_hot_start_unresponsive_port_preserves_lock_file(
    tmp_path: Path,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """陈旧锁（持有者存活但无响应）：独立子进程真实持有 .gw-data.lock 且不监听端口时，绝不删锁、绝不接管、绝不签票、不唤起浏览器。"""
    data_dir = _configure_isolated_env(monkeypatch, tmp_path)
    data_dir.mkdir(parents=True, exist_ok=True)
    lock_file = data_dir / ".gw-data.lock"
    dead_port = _free_loopback_port()

    holder_code = (
        "import sys; "
        "from pathlib import Path; "
        "from gw.core.storage import acquire_data_dir_lock; "
        "lock = acquire_data_dir_lock(Path(sys.argv[1])); "
        "print('LOCKED', flush=True); "
        "sys.stdin.readline(); "
        "lock.release()"
    )
    holder = subprocess.Popen(  # noqa: S603  # 测试以参数列表调用本地隔离进程，不启用 shell
        [sys.executable, "-c", holder_code, str(data_dir)],
        stdin=subprocess.PIPE,
        stdout=subprocess.PIPE,
        stderr=subprocess.PIPE,
        text=True,
    )
    try:
        ready = holder.stdout.readline().strip() if holder.stdout else ""
        assert ready == "LOCKED", f"lock holder failed: {holder.stderr.read() if holder.stderr else ''}"
        assert lock_file.exists()

        issued: list[str] = []
        opened: list[str] = []
        monkeypatch.setattr(
            trusted_local,
            "issue_bootstrap_ticket",
            lambda: (issued.append("called") or "should-not-happen"),
        )
        monkeypatch.setattr(run.webbrowser, "open", lambda url: (opened.append(url) or True))

        with pytest.raises(SystemExit) as exc_info:
            run.main(["--test", "--open-browser", "--port", str(dead_port)])

        assert exc_info.value.code != 0
        assert lock_file.exists()
        with pytest.raises(storage.DataDirLockedError):
            storage.acquire_data_dir_lock(data_dir)
        assert issued == []
        assert opened == []
        assert not (tmp_path / "auth" / "trusted_local.pending").exists()
    finally:
        if holder.stdin:
            try:
                holder.stdin.write("stop\n")
                holder.stdin.flush()
            except OSError:
                pass
        try:
            holder.wait(timeout=5)
        except subprocess.TimeoutExpired:
            holder.kill()
            holder.wait(timeout=5)


def test_lock_conflict_without_open_browser_still_errors(
    tmp_path: Path,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """不带 --open-browser 时，即使 /healthz 健康也保持原报错退出语义。"""
    _configure_isolated_env(monkeypatch, tmp_path)
    server, port, _ = _start_http_server(json.dumps(_HEALTHY_GW_PAYLOAD).encode("utf-8"))
    opened: list[str] = []
    try:
        monkeypatch.setattr(
            storage,
            "acquire_data_dir_lock",
            lambda _root: (_ for _ in ()).throw(storage.DataDirLockedError("LOCK_HELD")),
        )
        monkeypatch.setattr(run.webbrowser, "open", lambda url: (opened.append(url) or True))

        with pytest.raises(SystemExit) as exc_info:
            run.main(["--test", "--port", str(port)])
    finally:
        server.shutdown()
        server.server_close()

    assert exc_info.value.code != 0
    assert opened == []


def test_lock_conflict_non_loopback_host_does_not_hot_start(
    tmp_path: Path,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """非回环 host（如 0.0.0.0）遇锁冲突时禁止进入热启动签票分支。"""
    _configure_isolated_env(monkeypatch, tmp_path)
    monkeypatch.setattr(
        storage,
        "acquire_data_dir_lock",
        lambda _root: (_ for _ in ()).throw(storage.DataDirLockedError("LOCK_HELD")),
    )
    probed: list[str] = []
    monkeypatch.setattr(
        run,
        "_probe_healthy_gw_instance",
        lambda url, **_kw: (probed.append(url) or True),
    )

    with pytest.raises(SystemExit) as exc_info:
        run.main(["--test", "--open-browser", "--host", "0.0.0.0", "--port", "2077"])  # noqa: S104  # 测试用例构造通配地址样本以验证监听与校验逻辑

    assert exc_info.value.code != 0
    assert probed == []


def test_hot_start_ticket_issue_failure_errors_without_opening_browser(
    tmp_path: Path,
    monkeypatch: pytest.MonkeyPatch,
    capsys: pytest.CaptureFixture[str],
) -> None:
    """签票失败（如 GW_TRUSTED_LOCAL=0）时明确报错退出，不唤起浏览器。"""
    _configure_isolated_env(monkeypatch, tmp_path)
    monkeypatch.setenv("GW_TRUSTED_LOCAL", "0")
    server, port, _ = _start_http_server(json.dumps(_HEALTHY_GW_PAYLOAD).encode("utf-8"))
    opened: list[str] = []
    try:
        monkeypatch.setattr(
            storage,
            "acquire_data_dir_lock",
            lambda _root: (_ for _ in ()).throw(storage.DataDirLockedError("LOCK_HELD")),
        )
        monkeypatch.setattr(run.webbrowser, "open", lambda url: (opened.append(url) or True))

        with pytest.raises(SystemExit) as exc_info:
            run.main(["--test", "--open-browser", "--port", str(port)])
    finally:
        server.shutdown()
        server.server_close()

    assert exc_info.value.code != 0
    assert opened == []
    captured = capsys.readouterr()
    assert "热启动签票失败" in captured.err


@pytest.mark.parametrize("mode", ["returns_false", "raises_with_ticket"])
def test_hot_start_browser_open_failure_errors_without_ticket_leak(
    tmp_path: Path,
    monkeypatch: pytest.MonkeyPatch,
    capsys: pytest.CaptureFixture[str],
    mode: str,
) -> None:
    """webbrowser.open 返回 False 或抛异常时按失败路径报错退出，且绝不泄漏票据。"""
    _configure_isolated_env(monkeypatch, tmp_path)
    server, port, _ = _start_http_server(json.dumps(_HEALTHY_GW_PAYLOAD).encode("utf-8"))
    seen_ticket: list[str] = []

    def fake_open(url: str) -> bool:
        ticket = urlsplit(url).fragment.removeprefix("gw_trusted=")
        seen_ticket.append(ticket)
        if mode == "returns_false":
            return False
        raise RuntimeError(f"cannot launch {url}")

    try:
        monkeypatch.setattr(
            storage,
            "acquire_data_dir_lock",
            lambda _root: (_ for _ in ()).throw(storage.DataDirLockedError("LOCK_HELD")),
        )
        monkeypatch.setattr(run.webbrowser, "open", fake_open)

        with pytest.raises(SystemExit) as exc_info:
            run.main(["--test", "--open-browser", "--port", str(port)])
    finally:
        server.shutdown()
        server.server_close()

    assert exc_info.value.code != 0
    assert len(seen_ticket) == 1 and seen_ticket[0]
    captured = capsys.readouterr()
    assert seen_ticket[0] not in captured.out
    assert seen_ticket[0] not in captured.err


def test_hot_start_ipv6_loopback_uses_bracketed_host(
    tmp_path: Path,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """IPv6 回环地址 ::1 在 /healthz 与浏览器唤起 URL 中统一归一化为 [::1]。"""
    _configure_isolated_env(monkeypatch, tmp_path)
    monkeypatch.setattr(
        storage,
        "acquire_data_dir_lock",
        lambda _root: (_ for _ in ()).throw(storage.DataDirLockedError("LOCK_HELD")),
    )
    probed_urls: list[str] = []
    opened_urls: list[str] = []
    monkeypatch.setattr(
        run,
        "_probe_healthy_gw_instance",
        lambda url, **_kw: (probed_urls.append(url) or True),
    )
    monkeypatch.setattr(run.webbrowser, "open", lambda url: (opened_urls.append(url) or True))

    exit_code = run.main(["--test", "--open-browser", "--host", "::1", "--port", "2077"])

    assert exit_code == 0
    assert probed_urls == ["http://[::1]:2077/healthz"]
    assert len(opened_urls) == 1
    assert opened_urls[0].startswith("http://[::1]:2077/static/pages/index.html#gw_trusted=")
