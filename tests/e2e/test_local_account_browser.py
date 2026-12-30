"""真实服务与 Chrome 验证本地账号登录；运行期数据库仅存于测试临时目录。"""

import json
import os
import socket
import subprocess
import sys
import time
from http.client import HTTPConnection, HTTPException
from pathlib import Path

import pytest
from playwright_support import open_playwright

ROOT = Path(__file__).resolve().parents[2]

#: 子进程绑定候选端口失败时 uvicorn/Python 可能给出的错误标记。
#: 全量并发跑 E2E 时「取端口→关闭→交给子进程绑定」之间存在竞争窗口，
#: 命中窗口会以这些 Errno 退出，属可换端口重试的情形。
PORT_COLLISION_MARKERS = (
    "[Errno 13]",
    "[Errno 98]",
    "[Errno 10013]",
    "[Errno 10048]",
    "[WinError 10013]",
    "[WinError 10048]",
    "Address already in use",
    "Only one usage of each socket address",
)
PORT_START_ATTEMPTS = 5


def local_health_ready(port):
    """先绑定不同源端口再连接，防止服务尚未监听时Windows TCP连接到自身。"""
    with socket.socket(socket.AF_INET, socket.SOCK_STREAM) as sock:
        sock.settimeout(1)
        sock.bind(("127.0.0.1", 0))
        if sock.getsockname()[1] == port:
            return False
        connection = HTTPConnection("127.0.0.1", port, timeout=1)
        try:
            sock.connect(("127.0.0.1", port))
            connection.sock = sock
            connection.request("GET", "/healthz")
            response = connection.getresponse()
            payload = json.loads(response.read(4096))
            return (
                response.status == 200
                and payload.get("status") == "ok"
                and payload.get("mode") == "cleanroom"
            )
        except (OSError, HTTPException, ValueError):
            return False
        finally:
            connection.close()


class ServerStartError(AssertionError):
    """子进程启动失败；区分「候选端口被抢」与其它启动故障，便于有限次换端口重试。"""

    def __init__(self, message, *, log_path, port_collision):
        super().__init__(message)
        self.log_path = log_path
        self.port_collision = port_collision


def log_tail(log_path, limit=8192):
    """读取日志尾部用于诊断；读不到时返回空串，不让诊断本身变成二次失败。"""
    try:
        with open(log_path, "rb") as handle:
            handle.seek(0, os.SEEK_END)
            size = handle.tell()
            handle.seek(max(0, size - limit))
            return handle.read().decode("utf-8", "replace")
    except OSError:
        return ""


def port_collision_in_log(text):
    """日志里出现端口占用/权限拒绝标记时才判定为可重试的端口碰撞。"""
    return any(marker in (text or "") for marker in PORT_COLLISION_MARKERS)


def free_loopback_port():
    """取一个空闲回环端口；返回后端口即释放，交给子进程绑定（存在窗口，靠重试兜底）。"""
    with socket.socket(socket.AF_INET, socket.SOCK_STREAM) as sock:
        sock.bind(("127.0.0.1", 0))
        return sock.getsockname()[1]


def start_owned_server(command, env, log, port):
    """启动失败时也回收本函数创建的子进程，避免句柄尚未返回就泄漏服务。"""
    # 只接受本次子进程绑定完成后的消息；先发TCP探针可能抢占尚未监听的目标端口。
    log.flush()
    log_path = Path(log.name)
    log_offset = log_path.stat().st_size
    listener_message = f"Uvicorn running on http://127.0.0.1:{port} ".encode()
    child = subprocess.Popen(  # noqa: S603  # 测试以参数列表调用本地隔离进程，不启用 shell
        command,
        env=env,
        cwd=ROOT,
        stdout=log,
        stderr=log,
        creationflags=getattr(subprocess, "CREATE_NO_WINDOW", 0),
    )
    try:
        deadline = time.monotonic() + 15
        while time.monotonic() < deadline:
            if child.poll() is not None:
                raise ServerStartError(
                    f"测试服务提前退出；日志：{log_path}",
                    log_path=log_path,
                    port_collision=port_collision_in_log(
                        log_path.read_bytes()[log_offset:].decode("utf-8", "replace")
                    ),
                )
            if listener_message in log_path.read_bytes()[
                log_offset:
            ] and local_health_ready(port):
                return child
            time.sleep(0.1)
        raise ServerStartError("测试服务未就绪", log_path=log_path, port_collision=False)
    except BaseException:
        if child.poll() is None:
            child.terminate()
            child.wait(timeout=5)
        raise


class OwnedTestServer:
    """按需取端口并启动真实子进程；候选端口被抢时换新端口有限次重试。

    原实现「bind(0) 取端口 → 立刻 close → 交给子进程绑定」存在 TOCTOU 窗口：
    全量并发跑 E2E 时其他用例也会大量取端口，子进程可能拿到已被占用的端口并以
    Errno 13/98/10013/10048 退出。这里在子进程退出且日志出现端口碰撞标记时换新
    端口重试；非端口原因（导入错误、配置错误等）立即失败，不掩盖真实故障。
    """

    def __init__(self, command, env, log, *, attempts=PORT_START_ATTEMPTS, port_factory=free_loopback_port):
        self.command = command
        self.env = dict(env)
        self.log = log
        self.attempts = attempts
        self.port_factory = port_factory
        self.port = None
        self.process = None
        self.attempts_used = 0

    @property
    def base(self):
        assert self.port is not None, "服务尚未启动，没有可用端口"
        return f"http://127.0.0.1:{self.port}"

    def start(self):
        last_error = None
        for attempt in range(1, self.attempts + 1):
            self.attempts_used = attempt
            port = self.port_factory()
            env = {**self.env, "GW_PORT": str(port)}
            try:
                self.process = start_owned_server(self.command, env, self.log, port)
            except ServerStartError as exc:
                self.process = None
                if not exc.port_collision:
                    raise
                last_error = exc
                continue
            self.port = port
            self.env = env
            return self.process
        raise AssertionError(
            f"候选端口连续 {self.attempts} 次被占用，最后一次：{last_error}"
        )

    def stop(self, timeout=5):
        if self.process is not None and self.process.poll() is None:
            self.process.terminate()
            self.process.wait(timeout=timeout)
        self.process = None


def test_local_account_browser_setup_login_restart_logout(tmp_path):
    browser_api = pytest.importorskip("playwright.sync_api")
    with open_playwright(browser_api) as pw:
        try:
            browser = pw.chromium.launch_persistent_context(
                user_data_dir=str(tmp_path / "browser-profile"),
                channel="chrome",
                headless=True,
            )
        except browser_api.Error as exc:
            pytest.skip(f"Chrome 不可启动：{exc}")
        env = os.environ.copy()
        env.update(
            GW_RUNTIME_MODE="test",
            GW_AUTH_MODE="local_account",
            GW_DATA_DIR=str(tmp_path / "data"),
            GW_LOCAL_AUTH_DB=str(tmp_path / "auth" / "auth.sqlite3"),
            GW_VIDEO_DATA_DIR=str(tmp_path / "video"),
            GW_HOST="127.0.0.1",
            GW_RELOAD="false",
            PYTHONPATH=str(ROOT),
        )
        command = [sys.executable, str(ROOT / "run.py"), "--test"]
        process = None
        log = (tmp_path / "server.log").open("wb")
        server = OwnedTestServer(command, env, log)
        base = ""

        def start_server():
            """启动（或换端口重启）真实子进程，并把 base 同步到实际端口。"""
            nonlocal base
            child = server.start()
            base = server.base
            return child

        try:
            process = start_server()
            browser.grant_permissions(
                ["clipboard-read", "clipboard-write"], origin=base
            )
            page = browser.new_page()
            page.route(
                "**/*",
                lambda route: (
                    route.continue_()
                    if route.request.url.startswith(base + "/")
                    else route.abort()
                ),
            )
            page.goto(base + "/static/pages/projects.html")
            page.wait_for_selector("#localUsername")
            page.screenshot(path=str(tmp_path / "local-account-setup.png"))
            password = "Test2026"  # noqa: S105  # 测试用例固定占位凭据或常量，非真实密钥
            page.fill("#localUsername", "browser_owner")
            page.fill("#localPassword", password)
            page.fill("#localPasswordConfirm", password)
            page.click("#localLoginSubmit")
            page.wait_for_selector("#localRecoveryCodes li")
            recovery_codes = page.locator("#localRecoveryCodes li").all_text_contents()
            assert len(recovery_codes) == 8
            popup_session = page.evaluate("""async () => {
                const response = await fetch('/api/asset-auth/status', {
                    credentials: 'same-origin', cache: 'no-store'
                });
                const body = await response.json();
                return {
                    status: response.status,
                    auth_mode: body.auth_mode,
                    authenticated: body.authenticated
                };
            }""")
            assert popup_session == {
                "status": 200,
                "auth_mode": "local_account",
                "authenticated": True,
            }
            page.get_by_role("button", name="复制全部", exact=True).click()
            page.wait_for_function(
                "document.querySelector('#localRecoveryCopyStatus').textContent === '已复制'"
            )
            assert page.evaluate("navigator.clipboard.readText()").splitlines() == recovery_codes
            page.screenshot(path=str(tmp_path / "local-account-recovery-codes.png"))

            regeneration_url = "/api/asset-auth/local/recovery-codes/regenerate"
            regeneration_requests = []
            page.on(
                "request",
                lambda request: regeneration_requests.append(request.url)
                if request.url.endswith(regeneration_url)
                else None,
            )
            page.once("dialog", lambda dialog: dialog.dismiss())
            page.get_by_role("button", name="重新生成", exact=True).click()
            assert regeneration_requests == []
            assert page.locator("#localRecoveryCurrentPassword").is_visible() is False

            page.check("#localRecoverySaved")
            assert page.locator("#localRecoveryContinue").is_enabled()
            page.once("dialog", lambda dialog: dialog.accept())
            page.get_by_role("button", name="重新生成", exact=True).click()
            page.fill("#localRecoveryCurrentPassword", "Wrong-password-2026!")
            with page.expect_response(
                lambda response: response.url.endswith(regeneration_url)
                and response.request.method == "POST"
            ) as failed_regeneration:
                page.get_by_role("button", name="确认重新生成", exact=True).click()
            assert failed_regeneration.value.status == 401
            assert page.locator("#localRecoveryRegenerationError").is_visible()
            assert page.locator("#localRecoveryCodes li").all_text_contents() == recovery_codes

            page.fill("#localRecoveryCurrentPassword", password)
            with page.expect_response(
                lambda response: response.url.endswith(regeneration_url)
                and response.request.method == "POST"
            ) as successful_regeneration:
                page.get_by_role("button", name="确认重新生成", exact=True).click()
            assert successful_regeneration.value.status == 200
            regenerated_codes = page.locator("#localRecoveryCodes li").all_text_contents()
            assert len(regenerated_codes) == 8
            assert set(regenerated_codes).isdisjoint(recovery_codes)
            assert page.locator("#localRecoverySaved").is_checked() is False
            assert page.locator("#localRecoveryContinue").is_disabled()
            recovery_codes = regenerated_codes
            page.get_by_role("button", name="复制全部", exact=True).click()
            page.wait_for_function(
                "document.querySelector('#localRecoveryCopyStatus').textContent === '已复制'"
            )
            assert page.evaluate("navigator.clipboard.readText()").splitlines() == recovery_codes

            page.check("#localRecoverySaved")
            with page.expect_navigation():
                page.click("#localRecoveryContinue")
            page.wait_for_function("HardwareDeck.authState.authenticated === true")
            assert page.evaluate("HardwareDeck.authState.principal.role") == "admin"
            assert "gw_session" not in page.evaluate("document.cookie")
            status = page.evaluate("""async () => (await fetch('/api/asset-registry/projects', {
                method: 'POST', headers: {'Content-Type': 'application/json'},
                body: JSON.stringify({name: '登录权限浏览器测试', project_type: 'film'})
            })).status""")
            assert status == 201

            # 完全重启浏览器和应用进程，同一配置文件与数据库恢复现有会话。
            browser.close()
            process.terminate()
            process.wait(timeout=5)
            process = start_server()
            browser = pw.chromium.launch_persistent_context(
                user_data_dir=str(tmp_path / "browser-profile"),
                channel="chrome",
                headless=True,
            )
            browser.grant_permissions(
                ["clipboard-read", "clipboard-write"], origin=base
            )
            page = browser.new_page()
            page.route(
                "**/*",
                lambda route: (
                    route.continue_()
                    if route.request.url.startswith(base + "/")
                    else route.abort()
                ),
            )
            page.goto(base + "/static/pages/projects.html")
            page.wait_for_function("HardwareDeck.authState.authenticated === true")
            page.locator(".hw-avatar-keycap").first.click()
            assert "本地账户数据库" in page.locator("#accountModalDialog").inner_text()
            page.get_by_role("button", name="退出登录", exact=True).click()
            page.wait_for_selector("#localPassword")
            assert page.locator("#localPasswordConfirm").count() == 0
            page.fill("#localUsername", "browser_owner")
            page.fill("#localPassword", "Wrong-password-2026!")
            page.click("#localLoginSubmit")
            page.wait_for_selector("#localLoginError:not(.hidden)")
            page.fill("#localPassword", password)
            with page.expect_navigation():
                page.click("#localLoginSubmit")
            page.wait_for_function("HardwareDeck.authState.authenticated === true")

            # 使用另一条恢复码重置密码，并验证旧码只可使用一次。
            page.locator(".hw-avatar-keycap").first.click()
            page.get_by_role("button", name="退出登录", exact=True).click()
            page.wait_for_selector("#localPassword")
            page.click("#showLocalRecoveryReset")
            page.fill("#localRecoveryUsername", "browser_owner")
            page.fill("#localRecoveryCode", recovery_codes[0])
            page.fill("#localRecoveryNewPassword", "Reset2026")
            page.fill("#localRecoveryConfirmPassword", "Reset2026")
            page.click("#localRecoverySubmit")
            page.get_by_role("heading", name="密码已重置").wait_for()
            page.get_by_role("button", name="返回登录").click()
            page.fill("#localUsername", "browser_owner")
            page.fill("#localPassword", "Reset2026")
            with page.expect_navigation():
                page.click("#localLoginSubmit")
            page.wait_for_function("HardwareDeck.authState.authenticated === true")

            # 设置页用当前密码重发，旧码作废；新码只显示在当前页面。
            page.goto(base + "/static/pages/settings.html?section=permissions")
            page.wait_for_selector("#localRecoverySettings:not(.hidden)")
            page.fill("#settingsRecoveryCurrentPassword", "Reset2026")
            page.get_by_role("button", name="重新生成恢复码").click()
            page.wait_for_selector("#settingsRecoveryCodeList li")
            new_codes = page.locator("#settingsRecoveryCodeList li").all_text_contents()
            assert len(new_codes) == 8
            assert recovery_codes[1] not in new_codes
            page.get_by_role("button", name="复制全部", exact=True).click()
            page.wait_for_function(
                "document.querySelector('#settingsRecoveryCopyStatus').textContent === '已复制'"
            )
            assert page.evaluate("navigator.clipboard.readText()").splitlines() == new_codes
            stale_code_status = page.evaluate(
                """async code => (await fetch('/api/asset-auth/local/reset-password', {
                    method: 'POST', headers: {'Content-Type': 'application/json'},
                    body: JSON.stringify({username: 'browser_owner', recovery_code: code,
                        new_password: 'Other2026'})
                })).status""",
                recovery_codes[1],
            )
            assert stale_code_status == 401

            # 退出后，业务接口必须立即恢复为未认证。
            assert (
                page.evaluate(
                    "async () => (await fetch('/api/asset-auth/logout', {method: 'POST'})).status"
                )
                == 204
            )
            assert (
                page.evaluate(
                    "async () => (await fetch('/api/asset-auth/users')).status"
                )
                == 401
            )
        finally:
            browser.close()
            if process and process.poll() is None:
                process.terminate()
                process.wait(timeout=5)
            log.close()


def test_health_probe_rejects_self_connect_before_connecting(monkeypatch):
    class BoundSocket:
        connected = False
        closed = False

        def __enter__(self):
            return self

        def __exit__(self, *args):
            self.closed = True

        def settimeout(self, value):
            pass

        def bind(self, address):
            pass

        def getsockname(self):
            return ("127.0.0.1", 12345)

        def connect(self, address):
            self.connected = True
            raise AssertionError("不能向自身端口发起连接")

    bound = BoundSocket()
    monkeypatch.setattr(socket, "socket", lambda *args, **kwargs: bound)
    assert local_health_ready(12345) is False
    assert not bound.connected and bound.closed


def test_startup_exception_reaps_only_the_owned_child(monkeypatch, tmp_path):
    class Child:
        stopped = False
        waited = False

        def poll(self):
            return None

        def terminate(self):
            self.stopped = True

        def wait(self, timeout):
            self.waited = True

    child = Child()

    def started_child(*args, **kwargs):
        kwargs["stdout"].write(
            b"Uvicorn running on http://127.0.0.1:12345 (Press CTRL+C to quit)\n"
        )
        kwargs["stdout"].flush()
        return child

    monkeypatch.setattr(subprocess, "Popen", started_child)

    def broken_probe(port):
        raise RuntimeError("fixture-startup-exception")

    monkeypatch.setitem(
        start_owned_server.__globals__, "local_health_ready", broken_probe
    )
    with (tmp_path / "server.log").open("wb") as log, pytest.raises(RuntimeError, match="fixture-startup-exception"):
        start_owned_server([], {}, log, 12345)
    assert child.stopped and child.waited


@pytest.mark.parametrize("prior_listener_log", [False, True])
def test_startup_probe_waits_for_current_child_listener(
    tmp_path, monkeypatch, prior_listener_log
):
    """真实子进程中强制早探针占用候选端口；旧启动日志不能充当本次监听证明。"""
    with socket.socket() as reservation:
        reservation.bind(("127.0.0.1", 0))
        port = reservation.getsockname()[1]
    env = os.environ.copy()
    env.update(
        GW_RUNTIME_MODE="test",
        GW_AUTH_MODE="local_account",
        GW_DATA_DIR=str(tmp_path / "data"),
        GW_LOCAL_AUTH_DB=str(tmp_path / "auth" / "auth.sqlite3"),
        GW_VIDEO_DATA_DIR=str(tmp_path / "video"),
        GW_PORT=str(port),
        GW_HOST="127.0.0.1",
        GW_RELOAD="false",
        PYTHONPATH=str(ROOT),
    )
    # 延迟的仍是真实 run.py；只让绑定前窗口可复现，不替代应用或健康端点。
    command = [
        sys.executable,
        "-c",
        "import runpy,time; time.sleep(0.3); runpy.run_path('run.py', run_name='__main__')",
        "--test",
    ]
    log_path = tmp_path / "server.log"
    ready = f"Uvicorn running on http://127.0.0.1:{port} ".encode()
    log_path.write_bytes(ready + b"(prior child)\n" if prior_listener_log else b"")
    offset = log_path.stat().st_size
    real_probe = local_health_ready
    early_probe_claims = []

    def probe_with_forced_unbound_port_collision(target):
        if ready not in log_path.read_bytes()[offset:]:
            # 模拟 bind(..., 0) 在监听前恰好选中目标端口的合法调度；不改系统端口配置。
            with socket.socket() as contender:
                contender.bind(("127.0.0.1", target))
                early_probe_claims.append(target)
                deadline = time.monotonic() + 10
                while (
                    b"[Errno" not in log_path.read_bytes()[offset:]
                    and time.monotonic() < deadline
                ):
                    time.sleep(0.02)
            return False
        return real_probe(target)

    monkeypatch.setitem(
        start_owned_server.__globals__,
        "local_health_ready",
        probe_with_forced_unbound_port_collision,
    )
    child = None
    with log_path.open("ab") as log:
        try:
            child = start_owned_server(command, env, log, port)
            assert not early_probe_claims, (
                "不得在当前子进程绑定前运行会分配源端口的健康探针"
            )
            assert real_probe(port), "监听消息不能代替真实应用健康检查"
        finally:
            if child is not None and child.poll() is None:
                child.terminate()
                child.wait(timeout=5)


class _AliveChild:
    """只用于启动流程单测的子进程替身：poll() 表示仍在运行。"""

    def poll(self):
        return None


def test_port_collision_detection_recognizes_bind_errno_messages(tmp_path):
    """真实 uvicorn/系统给出的绑定失败文案都要被识别为可换端口重试的碰撞。"""
    for marker in (
        "[Errno 13] Permission denied",
        "[Errno 98] Address already in use",
        "[Errno 10013] error while attempting to bind on address",
        "[Errno 10048] Only one usage of each socket address is normally permitted",
        "[WinError 10048] Only one usage of each socket address is normally permitted",
    ):
        assert port_collision_in_log(f"Traceback ...\nOSError: {marker}\n"), marker
    # 非端口原因的启动失败不得被当成碰撞，否则会掩盖真实故障。
    assert not port_collision_in_log("ModuleNotFoundError: No module named 'gw'")
    assert not port_collision_in_log("")


def test_owned_server_retries_with_fresh_port_when_candidate_is_taken(monkeypatch):
    """候选端口被子进程抢占（Errno 13/98）时换新端口重试，而不是直接判失败。"""
    attempts = []
    sentinel = _AliveChild()

    def flaky_start(command, env, log, port):
        attempts.append(port)
        if len(attempts) < 3:
            raise ServerStartError(
                "测试服务提前退出", log_path=tmp_path_log, port_collision=True
            )
        assert env["GW_PORT"] == str(port)
        return sentinel

    tmp_path_log = "server.log"  # 诊断字段不做文件访问，只作为错误上下文
    monkeypatch.setattr(sys.modules[__name__], "start_owned_server", flaky_start)
    ports = iter([50101, 50102, 50103, 50104])
    with open(os.devnull, "wb") as log:
        server = OwnedTestServer(
            ["noop"], {"GW_PORT": "0"}, log, port_factory=lambda: next(ports)
        )
        assert server.start() is sentinel
    assert attempts == [50101, 50102, 50103]
    assert server.attempts_used == 3
    assert server.base == "http://127.0.0.1:50103"
    assert server.env["GW_PORT"] == "50103"


def test_owned_server_does_not_retry_non_port_startup_failure(monkeypatch):
    """导入/配置类启动失败必须立刻冒泡，不能靠重试掩盖。"""
    attempts = []

    def failing_start(command, env, log, port):
        attempts.append(port)
        raise ServerStartError("测试服务提前退出", log_path="server.log", port_collision=False)

    monkeypatch.setattr(sys.modules[__name__], "start_owned_server", failing_start)
    with open(os.devnull, "wb") as log:
        server = OwnedTestServer(
            ["noop"], {}, log, port_factory=lambda: 50201, attempts=4
        )
        with pytest.raises(ServerStartError):
            server.start()
    assert attempts == [50201]
    assert server.attempts_used == 1


def test_owned_server_reports_exhausted_candidate_ports(monkeypatch):
    """连续取到被占端口时给出可诊断的失败，而不是无声挂起。"""

    def always_collides(command, env, log, port):
        raise ServerStartError("测试服务提前退出", log_path="server.log", port_collision=True)

    monkeypatch.setattr(sys.modules[__name__], "start_owned_server", always_collides)
    ports = iter([50301, 50302, 50303])
    with open(os.devnull, "wb") as log:
        server = OwnedTestServer(["noop"], {}, log, port_factory=lambda: next(ports), attempts=3)
        with pytest.raises(AssertionError, match="候选端口连续 3 次被占用"):
            server.start()
    assert server.attempts_used == 3
