"""API设置页浏览器回归：隔离本地账户，不访问真实Provider或个人浏览器。"""

import json
import hashlib
import io
import socket
import sys
import tarfile
import threading
import time
from contextlib import contextmanager
from pathlib import Path

import pytest
import uvicorn
from playwright_support import open_playwright

from gw.api import routes_settings
from gw.api.app import create_app
from gw.core import cli_adapters, cli_install, cli_runtime
from gw.core.cli_login import LoginController
from gw.settings import native_picker as gw_settings_native_picker
from gw.settings.service import ProviderService, StorageSettingsService


@contextmanager
def settings_browser(monkeypatch, tmp_path, *, populated=False, directory_root=None):
    browser_api = pytest.importorskip("playwright.sync_api")
    monkeypatch.setenv("GW_AUTH_MODE", "local_account")
    monkeypatch.delenv("GW_PROVIDER_RUNTIME_JSON", raising=False)
    monkeypatch.delenv("GW_CHAT_API_KEY", raising=False)
    monkeypatch.delenv("GW_CHAT_BASE_URL", raising=False)
    monkeypatch.delenv("GW_CLI_EXECUTION", raising=False)
    monkeypatch.setattr(routes_settings, "default_provider_service", ProviderService())
    storage_settings_service = StorageSettingsService()
    if directory_root is not None:
        root_path = str(Path(directory_root).resolve())
        monkeypatch.setattr(
            storage_settings_service,
            "_directory_browse_roots",
            lambda: [{"name": root_path, "path": root_path}],
        )
    monkeypatch.setattr(
        routes_settings, "default_storage_settings_service", storage_settings_service
    )
    listener = socket.socket(socket.AF_INET, socket.SOCK_STREAM)
    listener.bind(("127.0.0.1", 0))
    base = f"http://127.0.0.1:{listener.getsockname()[1]}"
    server = uvicorn.Server(
        uvicorn.Config(create_app(), log_level="error", lifespan="off")
    )
    thread = threading.Thread(
        target=server.run, kwargs={"sockets": [listener]}, daemon=True
    )
    thread.start()
    try:
        deadline = time.monotonic() + 10
        while not server.started and thread.is_alive() and time.monotonic() < deadline:
            time.sleep(0.05)
        assert server.started, "隔离测试服务器未启动"
        with open_playwright(browser_api) as pw:
            browser = pw.chromium.launch(channel="chrome", headless=True)
            try:
                context = browser.new_context(viewport={"width": 1800, "height": 1000})
                context.route(
                    "**/*",
                    lambda route: (
                        route.continue_()
                        if route.request.url.startswith(base + "/")
                        else route.abort()
                    ),
                )
                setup = context.request.post(
                    base + "/api/asset-auth/local/setup",
                    data={"username": "settings_fixture", "password": "Test2026"},
                    headers={"Origin": base},
                )
                assert setup.status == 201, setup.text()
                if populated:
                    response = context.request.put(
                        base + "/api/providers?expected_version=1",
                        data=[
                            {
                                "id": "browser-fixture",
                                "name": "浏览器测试平台",
                                "base_url": "https://example.invalid/v1",
                                "protocol": "openai",
                                "image_models": [],
                                "chat_models": [],
                                "video_models": [],
                            }
                        ],
                        headers={"Origin": base},
                    )
                    assert response.status == 200, response.text()
                page = context.new_page()
                errors = []
                writes = []
                page.on("pageerror", lambda error: errors.append(str(error)))
                page.on(
                    "request",
                    lambda request: (
                        writes.append(request.method)
                        if request.url.split("?", 1)[0].endswith("/api/providers")
                        and request.method != "GET"
                        else None
                    ),
                )
                yield page, base, errors, writes
            finally:
                browser.close()
    finally:
        server.should_exit = True
        thread.join(timeout=10)
        listener.close()
        assert not thread.is_alive(), "隔离测试服务器未退出"


def open_settings(page, base, entry):
    page.goto(base + entry, wait_until="networkidle")
    if entry.startswith("/static/pages/"):
        frame = page.frame_locator("#iframeApiSettings")
    else:
        frame = page
    frame.locator("#providerList .empty").wait_for(state="attached")
    return frame


ENTRIES = [
    "/static/api-settings.html?embedded=1",
    "/static/pages/settings.html?section=api-settings",
]


@pytest.fixture
def qin706_cli_fixture(monkeypatch, tmp_path):
    """保留真实路由、安装器和进程控制，仅隔离发行包与厂商进程。"""
    script = tmp_path / "cli_fixture.py"
    release = tmp_path / "release"
    mode = tmp_path / "mode"
    mode.write_text("success", encoding="utf-8")
    script.write_text(
        "import pathlib, sys, time\n"
        f"release = pathlib.Path({str(release)!r})\n"
        f"mode = pathlib.Path({str(mode)!r})\n"
        "if sys.argv[1:] == ['--version']:\n"
        "    print('codex-cli 0.175.0', flush=True)\n"
        "elif sys.argv[1:] == ['login', 'status']:\n"
        "    if release.exists() and mode.read_text() == 'success':\n"
        "        print('Logged in', flush=True); sys.exit(0)\n"
        "    print('Not logged in', flush=True); sys.exit(1)\n"
        "elif sys.argv[1:] == ['login', '--device-auth']:\n"
        "    print('https://auth.openai.com/codex/device', flush=True)\n"
        "    print('Enter this one-time code\\nABCD-EFGH', flush=True)\n"
        "    deadline = time.monotonic() + 20\n"
        "    while not release.exists() and time.monotonic() < deadline:\n"
        "        time.sleep(0.02)\n"
        "    sys.exit(0 if release.exists() and mode.read_text() == 'success' else 1)\n"
        "else:\n"
        "    sys.exit(2)\n",
        encoding="utf-8",
    )
    stream = io.BytesIO()
    with tarfile.open(fileobj=stream, mode="w:gz") as archive:
        payload = b"synthetic CLI executable"
        member = tarfile.TarInfo("bin/codex.exe")
        member.size = len(payload)
        archive.addfile(member, io.BytesIO(payload))
    package = stream.getvalue()
    downloads = []
    commands = []
    original_which = cli_install.shutil.which
    original_popen = cli_install.subprocess.Popen

    class PackageResponse(io.BytesIO):
        def geturl(self):
            return cli_install._CODEX_URL

    class PackageOpener:
        def open(self, request, **kwargs):
            assert request.full_url == cli_install._CODEX_URL
            downloads.append(request.full_url)
            return PackageResponse(package)

    def find_command(command, *args, **kwargs):
        if command in {"codex", "gemini", "gemini-cli", "antigravity", "agy", "libtv", "kling", "dreamina"}:
            return None
        return original_which(command, *args, **kwargs)

    def spawn(command, **kwargs):
        if Path(command[0]).name == "codex.exe":
            commands.append(command[1:])
            command = [sys.executable, str(script), *command[1:]]
        return original_popen(command, **kwargs)

    monkeypatch.setattr(cli_install.shutil, "which", find_command)
    monkeypatch.setattr(cli_install.subprocess, "Popen", spawn)
    monkeypatch.setattr(cli_install.urllib.request, "build_opener", lambda *args: PackageOpener())
    monkeypatch.setattr(cli_install, "_supported", lambda: True)
    monkeypatch.setattr(cli_install, "_CODEX_SIZE", len(package))
    monkeypatch.setattr(cli_install, "_CODEX_SHA256", hashlib.sha256(package).hexdigest())
    monkeypatch.setattr(cli_install, "_codex_state", {"state": "idle", "message": "尚未安装"})
    controller = LoginController(
        protocol="codex", login_args=("login", "--device-auth"),
        material_parser=cli_adapters.parse_codex_material, login_timeout_seconds=20,
    )
    monkeypatch.setattr(cli_runtime, "codex_login_controller", controller)
    from gw.core.runtime_paths import resolve_runtime_paths
    from gw.core.storage import acquire_data_dir_lock, release_data_dir_lock

    root = resolve_runtime_paths().data_root
    acquire_data_dir_lock(root)
    try:
        yield {"downloads": downloads, "commands": commands, "release": release, "mode": mode}
    finally:
        release.touch()
        controller.shutdown()
        release_data_dir_lock(root)


@pytest.mark.parametrize("entry", ENTRIES)
@pytest.mark.parametrize("login_outcome", ("success", "failure"))
def test_qin706_cli_install_confirm_probe_and_login(entry, login_outcome, monkeypatch, tmp_path, qin706_cli_fixture):
    """从真实设置入口经过确认、安装、复检和真实受控子进程轮询。"""
    with settings_browser(monkeypatch, tmp_path) as (page, base, errors, writes):
        frame = open_settings(page, base, entry)
        frame.locator("button[onclick=\"addCliProvider('codex')\"]").click()
        frame.locator("#codexCliPanel").wait_for(state="visible")
        installation = frame.locator("button[onclick='installCodexCli()']")
        page.once("dialog", lambda dialog: dialog.dismiss())
        frame.locator("button[onclick='refreshCodexStatus()']").click()
        frame.locator("#codexCliStatus").filter(has_text="路径未发现").wait_for()
        assert qin706_cli_fixture["downloads"] == []
        confirmations = []

        def accept(dialog):
            confirmations.append(dialog.message)
            dialog.accept()

        page.on("dialog", accept)
        with page.expect_response(lambda response: response.request.method == "POST" and response.url.endswith("/api/cli/install/codex")) as installed:
            installation.click()
        assert installed.value.status == 200
        assert installed.value.request.post_data_json == {"confirmed": True}
        frame.locator("#codexCliStatus").filter(has_text="可运行").wait_for()
        assert len(qin706_cli_fixture["downloads"]) == 1
        assert qin706_cli_fixture["commands"].count(["--version"]) >= 2
        confirmed_count = len(confirmations)
        installation.click()
        frame.locator("#codexCliStatus").filter(has_text="已跳过安装").wait_for(timeout=6000)
        assert len(confirmations) == confirmed_count
        assert len(qin706_cli_fixture["downloads"]) == 1
        # 在安装预检返回前发起登录检测，延迟到达的预检不得覆盖最新反馈。
        frame.locator("body").evaluate("""() => {
            const probe = window.probeCli;
            const gate = new Promise(resolve => { window.releaseProbe = resolve; });
            window.probeCli = async (...args) => {
                window.probeCli = probe;
                const result = await probe(...args);
                await gate;
                return result;
            };
            window.pendingInstall = window.installCodexCli();
        }""")
        frame.locator("#codexCliStatus").filter(has_text="正在检查现有安装").wait_for()
        frame.locator("button[onclick='checkCodexLogin()']").click()
        frame.locator("#codexCliStatus").filter(has_text="请先启用").wait_for()
        frame.locator("body").evaluate("() => { window.releaseProbe(); return window.pendingInstall; }")
        assert "请先启用" in frame.locator("#codexCliStatus").inner_text()
        frame.locator("#codexCliPanel button[onclick='configureCliExecution()']").click()
        frame.locator("#codexCliInfo").filter(has_text="账户执行已启用").wait_for()
        frame.locator("button[onclick='checkCodexLogin()']").click()
        frame.locator("#codexCliStatus").filter(has_text="未登录").wait_for()
        assert "未登录" in frame.locator("#codexCliInfo").inner_text()
        assert "登录未知" not in frame.locator("#codexCliInfo").inner_text()
        frame.locator("button[onclick='startCodexLogin()']").click()
        frame.locator("#codexLoginBox strong").filter(has_text="ABCD-EFGH").wait_for()
        assert frame.locator("#codexLoginBox a").get_attribute("href") == "https://auth.openai.com/codex/device"
        assert frame.locator("#codexLoginBox a").get_attribute("rel") == "noopener noreferrer"
        qin706_cli_fixture["mode"].write_text(login_outcome, encoding="utf-8")
        qin706_cli_fixture["release"].touch()
        expected_status = "最近一次登录成功" if login_outcome == "success" else "设备授权失败，登录状态未知"
        frame.locator("#codexCliStatus").filter(has_text=expected_status).wait_for()
        assert frame.locator("#codexLoginBox").is_hidden()
        assert frame.locator("#codexLoginBox").inner_text() == ""
        if login_outcome == "success":
            frame.locator("button[onclick='checkCodexLogin()']").click()
            frame.locator("#codexCliStatus").filter(has_text="已观察到登录凭据").wait_for()
            assert "已观察到登录凭据" in frame.locator("#codexCliInfo").inner_text()
            assert "登录未知" not in frame.locator("#codexCliInfo").inner_text()
        if login_outcome == "failure":
            frame.locator("#codexCliPanel details summary").click()
            guide = frame.locator("#codexCliPanel details").inner_text()
            assert "./codex.exe login" in guide and "检测登录" in guide
            assert "同一系统账号" in guide
        assert len(confirmations) >= 3
        assert errors == []


@pytest.mark.parametrize("provider, status, action", [
    ("codex", "#codexCliStatus", "installCodexCli"),
    ("gemini-cli", "#geminiCliStatus", "installSelectedGoogleCli"),
])
def test_qin706_install_permission_before_dialog(provider, status, action, monkeypatch, tmp_path, qin706_cli_fixture):
    with settings_browser(monkeypatch, tmp_path) as (page, base, errors, writes):
        frame = open_settings(page, base, ENTRIES[0])
        frame.locator(f"button[onclick=\"addCliProvider('{provider}')\"]").click()
        frame.locator(status).filter(has_text="路径未发现").wait_for(timeout=6000)
        dialogs = []
        page.on("dialog", lambda dialog: (dialogs.append(dialog.message), dialog.dismiss()))
        if provider == "gemini-cli":
            frame.locator("button[onclick='refreshGeminiCliStatus()']").click()
            frame.locator(status).filter(has_text="路径未发现").wait_for(timeout=6000)
            for _ in range(100):
                if dialogs:
                    break
                page.wait_for_timeout(20)
            assert len(dialogs) == 1
            dialogs.clear()
        from gw.core import local_accounts

        with local_accounts.database() as connection:
            connection.execute("UPDATE local_users SET role='editor' WHERE username='settings_fixture'")
        frame.locator(f"button[onclick='{action}()']").click()
        frame.locator(status).filter(has_text="仅治理用户可安装").wait_for(timeout=6000)
        assert dialogs == []
        assert qin706_cli_fixture["downloads"] == []
        assert errors == []


@pytest.mark.parametrize("provider", ["gemini", "agy"])
def test_qin706_google_install_reuses_existing(provider, monkeypatch, tmp_path, qin706_cli_fixture):
    """已可运行时只复检，不弹安装确认，也不向安装端点提交。"""
    probes = []

    def ready(name):
        probes.append(name)
        return {"provider": name, "state": "ready", "version": "1.2.3"}

    monkeypatch.setattr(cli_adapters, "probe_version", ready)
    with settings_browser(monkeypatch, tmp_path) as (page, base, errors, writes):
        frame = open_settings(page, base, ENTRIES[1])
        frame.locator("button[onclick=\"addCliProvider('gemini-cli')\"]").click()
        status = frame.locator("#geminiCliStatus")
        status.filter(has_text="路径未发现").wait_for()
        if provider == "agy":
            frame.locator("#googleCliChoice").select_option("agy")
            frame.locator("#geminiCliInfo").filter(has_text="agy · 路径未发现").wait_for()
        dialogs, installs = [], []
        page.on("dialog", lambda dialog: (dialogs.append(dialog.message), dialog.dismiss()))
        page.on("request", lambda req: installs.append(req.url) if "/cli/install/" in req.url else None)
        frame.locator("button[onclick='installSelectedGoogleCli()']").click()
        status.filter(has_text="已跳过安装").wait_for(timeout=6000)
        assert "1.2.3" in status.inner_text()
        assert probes == [provider]
        assert dialogs == installs == errors == []


def test_qin706_google_late_discovery_keeps_install_denial(monkeypatch, tmp_path, qin706_cli_fixture):
    """普通用户在 Antigravity 发现期间点安装，权限反馈应持续显示。"""
    from gw.core import local_accounts

    release = threading.Event()
    original = cli_adapters.discovery

    def delayed_discovery(provider):
        if provider == "agy":
            release.wait(timeout=12)
        return original(provider)

    monkeypatch.setattr(cli_adapters, "discovery", delayed_discovery)
    with settings_browser(monkeypatch, tmp_path) as (page, base, errors, writes):
        frame = open_settings(page, base, ENTRIES[1])
        frame.locator("button[onclick=\"addCliProvider('gemini-cli')\"]").click()
        status = frame.locator("#geminiCliStatus")
        status.filter(has_text="路径未发现").wait_for()
        with local_accounts.database() as db:
            db.execute("UPDATE local_users SET role='editor' WHERE username='settings_fixture'")
        with page.expect_request("**/api/cli/discovery/agy"):
            frame.locator("#googleCliChoice").select_option("agy")
        frame.locator("button[onclick='installSelectedGoogleCli()']").click()
        status.filter(has_text="仅治理用户可安装").wait_for(timeout=6000)
        release.set()
        frame.locator("#geminiCliInfo").filter(has_text="agy · 路径未发现").wait_for(timeout=6000)
        assert "仅治理用户可安装" in status.inner_text()
        assert qin706_cli_fixture["downloads"] == []
        assert errors == []


def test_qin706_codex_late_discovery_preserves_login(monkeypatch, tmp_path, qin706_cli_fixture):
    """登录探测完成后，较慢的路径观察不得覆盖最新反馈。"""
    from gw.api import routes_ai

    release = threading.Event()
    original = routes_ai.cli_status

    def delayed_status(provider):
        if provider == "codex":
            release.wait(timeout=12)
        return original(provider)

    monkeypatch.setattr(routes_ai, "cli_status", delayed_status)
    with settings_browser(monkeypatch, tmp_path) as (page, base, errors, writes):
        frame = open_settings(page, base, ENTRIES[1])
        frame.locator("body").evaluate("""() => {
            const refresh = window.refreshCodexStatus;
            window.discoveryCalls = [];
            window.refreshCodexStatus = (...args) => {
                const result = refresh(...args);
                window.discoveryCalls.push(result);
                return result;
            };
        }""")
        with page.expect_request("**/api/codex/status"):
            frame.locator("button[onclick=\"addCliProvider('codex')\"]").click()
        frame.locator("button[onclick='checkCodexLogin()']").click()
        status = frame.locator("#codexCliStatus")
        status.filter(has_text="服务器未发现 Codex").wait_for(timeout=6000)
        with page.expect_response("**/api/codex/status") as late:
            release.set()
        assert late.value.status == 200
        frame.locator("body").evaluate("() => Promise.all(window.discoveryCalls)")
        assert status.inner_text() == "服务器未发现 Codex"
        assert errors == []


def test_qin706_google_switch_ignores_previous_install(monkeypatch, tmp_path, qin706_cli_fixture):
    """切换到 Antigravity 后，迟到的 Gemini 安装响应不能污染当前面板。"""
    release = threading.Event()
    started = threading.Event()

    def pending_status():
        started.set()
        release.wait(timeout=12)
        return {"state": "failed", "message": "Gemini 安装失败"}

    monkeypatch.setattr(cli_install, "gemini_start", lambda: {"state": "running"})
    monkeypatch.setattr(cli_install, "gemini_status", pending_status)
    with settings_browser(monkeypatch, tmp_path) as (page, base, errors, writes):
        frame = open_settings(page, base, ENTRIES[1])
        page.on("dialog", lambda dialog: dialog.accept())
        frame.locator("button[onclick=\"addCliProvider('gemini-cli')\"]").click()
        status = frame.locator("#geminiCliStatus")
        status.filter(has_text="路径未发现").wait_for()
        frame.locator("button[onclick='installSelectedGoogleCli()']").click()
        for _ in range(100):
            if started.is_set():
                break
            page.wait_for_timeout(50)
        assert started.is_set()
        choice = frame.locator("#googleCliChoice")
        choice.select_option("agy")
        frame.locator("#geminiCliInfo").filter(has_text="agy · 路径未发现").wait_for(timeout=6000)
        with page.expect_response(lambda r: r.request.method == "GET" and r.url.endswith("/api/cli/install/gemini")) as late:
            release.set()
        assert late.value.json()["state"] == "failed"
        page.wait_for_load_state("networkidle")
        assert choice.input_value() == "agy"
        assert status.inner_text() == "路径未发现"
        assert errors == []


def test_qin706_codex_page_leave_clears_authorization(monkeypatch, tmp_path, qin706_cli_fixture):
    with settings_browser(monkeypatch, tmp_path) as (page, base, errors, writes):
        frame = open_settings(page, base, ENTRIES[0])
        page.on("dialog", lambda dialog: dialog.accept())
        frame.locator("button[onclick=\"addCliProvider('codex')\"]").click()
        frame.locator("#codexCliPanel").wait_for(state="visible")
        frame.locator("button[onclick='startCodexLogin()']").click()
        frame.locator("#codexLoginBox strong").wait_for()
        frame.locator("button[onclick=\"addCliProvider('gemini-cli')\"]").click()
        frame.locator("#geminiCliPanel").wait_for(state="visible")
        assert frame.locator("#codexLoginBox").is_hidden()
        assert frame.locator("#codexLoginBox").inner_text() == ""
        qin706_cli_fixture["release"].touch()
        assert errors == []


@pytest.mark.parametrize("entry", ENTRIES)
def test_qin706_libtv_liblib_save_reload_clear(entry, monkeypatch, tmp_path, qin706_cli_fixture):
    with settings_browser(monkeypatch, tmp_path) as (page, base, errors, writes):
        frame = open_settings(page, base, entry)
        frame.locator("[data-special-panel='libtv']").click()
        frame.locator("button[onclick='discoverLibtv()']").click()
        frame.locator("#libtvDiscoveryStatus").filter(has_text="服务器路径未发现").wait_for()
        assert "登录状态未知" in frame.locator("#libtvDiscoveryStatus").inner_text()
        frame.locator("[data-special-panel='liblib']").click()
        frame.locator("#liblibAccessKey").fill("synthetic-access-browser")
        frame.locator("#liblibSecretKey").fill("synthetic-secret-browser")
        frame.locator("button[onclick='saveLiblibKeys(false)']").click()
        frame.locator("#liblibCredentialStatus").filter(has_text="已保存，未验证").wait_for()
        assert frame.locator("#liblibAccessKey").input_value() == ""
        assert frame.locator("#liblibSecretKey").input_value() == ""
        page.reload(wait_until="networkidle")
        frame.locator("#liblibCredentialStatus").filter(has_text="已保存，未验证").wait_for(state="attached")
        frame.locator("[data-special-panel='liblib']").click()
        assert frame.locator("#liblibSecretKey").input_value() == ""
        page.once("dialog", lambda dialog: dialog.accept())
        frame.locator("button[onclick='saveLiblibKeys(true)']").click()
        frame.locator("#liblibCredentialStatus").filter(has_text="未配置").wait_for()
        assert qin706_cli_fixture["downloads"] == []
        assert qin706_cli_fixture["commands"] == []
        assert errors == [] and writes == ["PUT", "PUT"]


@pytest.mark.parametrize("entry", ENTRIES)
@pytest.mark.parametrize("provider, panel", [
    ("codex", "codexCliPanel"), ("jimeng", "jimengCliPanel"), ("gemini-cli", "geminiCliPanel"),
])
def test_qin706_four_widths_both_themes(provider, panel, entry, monkeypatch, tmp_path, qin706_cli_fixture):
    with settings_browser(monkeypatch, tmp_path) as (page, base, errors, writes):
        frame = open_settings(page, base, entry)
        frame.locator(f"button[onclick=\"addCliProvider('{provider}')\"]").click()
        frame.locator("#" + panel).wait_for(state="visible")
        if provider == "codex":
            frame.locator("#codexCliPanel details summary").click()
        for width in (724, 900, 1440, 1920):
            page.set_viewport_size({"width": width, "height": 1000})
            for theme in ("dark", "light"):
                page.evaluate("theme => window.StudioTheme.set(theme)", theme)
                frame.locator(f"html[data-theme='{theme}']").wait_for(state="attached")
                metrics = frame.locator("body").evaluate("""(body, panel) => {
                    const ids = [panel];
                    return {
                        theme:document.documentElement.dataset.theme,
                        fits:document.documentElement.scrollWidth <= innerWidth + 1,
                        viewportWidth:innerWidth,
                        controls:ids.map(id => {
                            const el = document.getElementById(id), r = el.getBoundingClientRect(), s = getComputedStyle(el);
                            return {id, width:r.width, left:r.left, right:r.right, visible:r.height>0 && s.visibility==='visible', color:s.color, background:s.backgroundColor};
                        }),
                        buttons:[...document.querySelectorAll('#' + panel + ' button')].filter(el => el.getClientRects().length).map(el => {
                            const r = el.getBoundingClientRect(); return {width:r.width, height:r.height};
                        })
                    };
                }""", panel)
                assert metrics["theme"] == theme
                assert metrics["fits"], metrics
                assert all(item["visible"] and item["width"] > 0 and item["left"] >= -1 and item["right"] <= metrics["viewportWidth"] + 1 for item in metrics["controls"]), metrics
                assert metrics["buttons"] and all(item["width"] >= 28 and item["height"] >= 28 for item in metrics["buttons"]), metrics
        # 恢复专属主区面板（LibTV / LiblibAI）在四宽度 × 双主题下的几何与可见性验收（B2）
        for sp_panel, sp_ids in (
            ("libtv", ["libtvSpecialPanel", "libtvDiscoveryStatus"]),
            ("liblib", ["liblibSpecialPanel", "liblibAccessKey", "liblibSecretKey"]),
        ):
            frame.locator(f"[data-special-panel='{sp_panel}']").click()
            frame.locator(f"#{sp_ids[0]}").wait_for(state="visible")
            for width in (724, 900, 1440, 1920):
                page.set_viewport_size({"width": width, "height": 1000})
                for theme in ("dark", "light"):
                    page.evaluate("theme => window.StudioTheme.set(theme)", theme)
                    frame.locator(f"html[data-theme='{theme}']").wait_for(state="attached")
                    sp_metrics = frame.locator("body").evaluate("""(body, ids) => ({
                        theme:document.documentElement.dataset.theme,
                        fits:document.documentElement.scrollWidth <= innerWidth + 1,
                        viewportWidth:innerWidth,
                        controls:ids.map(id => {
                            const el = document.getElementById(id);
                            if(!el) return {id, visible:false, width:0, left:-99, right:99999};
                            const r = el.getBoundingClientRect(), s = getComputedStyle(el);
                            return {id, width:r.width, left:r.left, right:r.right, visible:r.height>0 && s.visibility==='visible'};
                        })
                    })""", sp_ids)
                    assert sp_metrics["theme"] == theme, sp_metrics
                    assert sp_metrics["fits"], sp_metrics
                    assert all(c["visible"] and c["width"] > 0 and c["left"] >= -1 and c["right"] <= sp_metrics["viewportWidth"] + 1 for c in sp_metrics["controls"]), sp_metrics
        assert errors == []


@pytest.mark.parametrize("suffix", ("", "/v1", "/v1/"))
def test_openai_base_address_completes_once_before_save(suffix, monkeypatch, tmp_path):
    with settings_browser(monkeypatch, tmp_path, populated=True) as (
        page,
        base,
        errors,
        writes,
    ):
        page.goto(base + ENTRIES[0], wait_until="networkidle")
        page.locator("#providerList .provider-card").first.wait_for()
        page.locator("#baseInput").fill("http://192.168.0.10:3100" + suffix)
        page.locator("#keyInput").fill("synthetic-lan-browser-key")
        assert (
            page.locator("#baseInput").input_value() == "http://192.168.0.10:3100/v1"
        )
        with page.expect_response(
            lambda response: (
                response.request.method == "PUT" and "/api/providers" in response.url
            )
        ) as saved:
            page.locator(".api-page-save-btn").click()
        assert saved.value.status == 200
        assert (
            saved.value.json()["providers"][0]["base_url"]
            == "http://192.168.0.10:3100/v1"
        )
        page.reload(wait_until="networkidle")
        page.locator("#keyHint").filter(has_text="providers.json").wait_for()
        assert page.locator("#keyInput").input_value() == ""
        assert errors == [] and writes == ["PUT"]


@pytest.mark.parametrize("entry", ENTRIES)
def test_empty_settings_shows_aligned_cards_without_recommendations(
    entry, monkeypatch, tmp_path
):
    with settings_browser(monkeypatch, tmp_path) as (page, base, errors, writes):
        frame = open_settings(page, base, entry)
        assert frame.locator("#settingsContent").is_visible()
        assert frame.locator("#providerEmptyState").is_visible()
        assert not frame.locator("#providerEditor").is_visible()
        assert "尚未添加平台" in frame.locator("#providerList").inner_text()
        assert (
            frame.locator(
                "#openRecommendApiBtn, #recommendContent, #recommendApiOverlay, #providerOnboardingCard"
            ).count()
            == 0
        )
        assert (
            frame.locator("html").evaluate("() => typeof openRecommendApi")
            == "undefined"
        )
        assert (
            frame.locator("html").evaluate("() => typeof saveRecommendedApi")
            == "undefined"
        )
        for width in (1800, 1280, 960):
            page.set_viewport_size({"width": width, "height": 1000})
            content = frame.locator(".layout > .content").bounding_box()
            sidebar = frame.locator(".layout > .sidebar").bounding_box()
            if frame.locator("html").evaluate("() => innerWidth") > 760:
                assert abs(content["y"] - sidebar["y"]) <= 1
                assert abs(content["height"] - sidebar["height"]) <= 1
                assert content["x"] > sidebar["x"] + sidebar["width"]
            content_style = frame.locator(".layout > .content").evaluate(
                "el => ({borderWidth: getComputedStyle(el).borderWidth, borderRadius: getComputedStyle(el).borderRadius, backgroundColor: getComputedStyle(el).backgroundColor})"
            )
            assert content_style["borderWidth"] == "0px"
            assert content_style["borderRadius"] == "0px"
            assert content_style["backgroundColor"] == "rgba(0, 0, 0, 0)"
        assert writes == [] and errors == []


@pytest.mark.parametrize("entry", ENTRIES)
def test_existing_platform_opens_parameter_card_without_recommendations(
    entry, monkeypatch, tmp_path
):
    with settings_browser(monkeypatch, tmp_path, populated=True) as (
        page,
        base,
        errors,
        writes,
    ):
        page.goto(base + entry, wait_until="networkidle")
        frame = (
            page.frame_locator("#iframeApiSettings")
            if entry.startswith("/static/pages/")
            else page
        )
        frame.locator("#providerList .provider-card").first.wait_for()
        assert frame.locator("#settingsContent").is_visible()
        assert frame.locator("#providerEditor").is_visible()
        assert not frame.locator("#providerEmptyState").is_visible()
        assert frame.locator(".layout > .content").evaluate(
            "el => getComputedStyle(el).borderWidth"
        ) == "0px"
        block_style = frame.locator("#providerEditor .block").first.evaluate(
            "el => ({backgroundColor: getComputedStyle(el).backgroundColor, borderRadius: getComputedStyle(el).borderRadius})"
        )
        assert block_style == {
            "backgroundColor": "rgb(8, 10, 14)",
            "borderRadius": "12px",
        }
        assert (
            frame.locator(
                "#openRecommendApiBtn, #recommendContent, #recommendApiOverlay"
            ).count()
            == 0
        )
        frame.locator("#providerList .provider-card").first.click()
        assert frame.locator("#imageModelList .empty").is_visible()
        assert writes == [] and errors == []


def test_embedded_save_failure_is_visible_and_preserves_input(monkeypatch, tmp_path):
    with settings_browser(monkeypatch, tmp_path, populated=True) as (
        page,
        base,
        errors,
        writes,
    ):
        page.goto(base + ENTRIES[1], wait_until="networkidle")
        frame = page.frame_locator("#iframeApiSettings")
        frame.locator("#providerList .provider-card").first.click()
        frame.locator("#nameInput").fill("失败后应保留的名称")

        def fail_write(route):
            if route.request.method == "PUT":
                route.fulfill(
                    status=503,
                    content_type="application/json",
                    body=json.dumps(
                        {
                            "detail": {
                                "code": "FIXTURE_FAILURE",
                                "message": "受控保存失败",
                            }
                        }
                    ),
                )
            else:
                route.continue_()

        page.route("**/api/providers*", fail_write)
        with page.expect_response(
            lambda response: (
                response.request.method == "PUT" and "/api/providers" in response.url
            )
        ):
            page.locator(".api-page-save-btn").click()
        frame.locator("#status").filter(has_text="服务暂时不可用").wait_for(
            state="attached"
        )
        assert frame.locator("#status").is_visible(), "嵌入态必须显示保存失败"
        assert frame.locator("#status").get_attribute("role") == "status"
        assert frame.locator("#nameInput").input_value() == "失败后应保留的名称"
        assert writes == ["PUT"]
        assert errors == []


def test_empty_settings_add_platform_initializes_model_states(monkeypatch, tmp_path):
    with settings_browser(monkeypatch, tmp_path) as (page, base, errors, writes):
        frame = open_settings(page, base, ENTRIES[0])
        frame.get_by_role("button", name="新增平台", exact=True).click()
        assert frame.locator("#settingsContent").is_visible()
        assert not frame.locator("#providerEmptyState").is_visible()
        for kind, tab_sel in (
            ("image", "#tabBtnImage"),
            ("chat", "#tabBtnChat"),
            ("video", "#tabBtnVideo"),
        ):
            frame.locator(tab_sel).click()
            assert frame.locator(f"#{kind}ModelList .empty").is_visible()
        assert writes == [], "新增平台草稿不得自动保存"
        assert errors == []


def test_browser_saves_key_with_version_then_reloads_without_echo(
    monkeypatch, tmp_path
):
    with settings_browser(monkeypatch, tmp_path, populated=True) as (
        page,
        base,
        errors,
        writes,
    ):
        page.goto(base + ENTRIES[0], wait_until="networkidle")
        frame = page
        frame.locator("#providerList .provider-card").first.wait_for()
        frame.locator("#keyInput").fill("synthetic-browser-secret")
        frame.locator("#nameInput").fill("已持久化的平台")
        with page.expect_response(
            lambda response: (
                response.request.method == "PUT" and "/api/providers" in response.url
            )
        ) as saved:
            frame.locator(".api-page-save-btn").click()
        assert saved.value.status == 200
        assert "expected_version=2" in saved.value.url
        assert "synthetic-browser-secret" not in saved.value.text()
        frame.locator("#keyHint").filter(has_text="已加密保存").wait_for()
        assert frame.locator("#keyInput").input_value() == ""
        assert "尚未验证" in frame.locator("#status").inner_text()
        page.reload(wait_until="networkidle")
        assert frame.locator("#nameInput").input_value() == "已持久化的平台"
        assert frame.locator("#keyInput").input_value() == ""
        assert "已加密保存" in frame.locator("#keyHint").inner_text()
        assert writes == ["PUT"] and errors == []


def test_browser_conflict_preserves_name_and_unsaved_secret(monkeypatch, tmp_path):
    with settings_browser(monkeypatch, tmp_path, populated=True) as (
        page,
        base,
        errors,
        writes,
    ):
        page.goto(base + ENTRIES[0], wait_until="networkidle")
        frame = page
        frame.locator("#providerList .provider-card").first.wait_for()
        frame.locator("#nameInput").fill("待解决的本地编辑")
        frame.locator("#keyInput").fill("synthetic-unsaved-secret")
        response = page.context.request.put(
            base + "/api/providers?expected_version=2",
            data=[{"id": "browser-fixture", "name": "另一窗口的编辑"}],
            headers={"Origin": base},
        )
        assert response.status == 200
        with page.expect_response(
            lambda response: (
                response.request.method == "PUT" and "/api/providers" in response.url
            )
        ) as rejected:
            frame.locator(".api-page-save-btn").click()
        assert rejected.value.status == 409
        frame.locator("#status").filter(has_text="当前输入已保留").wait_for()
        assert frame.locator("#nameInput").input_value() == "待解决的本地编辑"
        assert frame.locator("#keyInput").input_value() == "synthetic-unsaved-secret"
        assert not frame.locator(".api-page-save-btn").is_disabled()
        assert ProviderService().get_snapshot().providers[0]["name"] == "另一窗口的编辑"
        assert ProviderService().credential("browser-fixture") == ""
        assert writes == ["PUT"] and errors == []


def test_directory_settings_saves_full_path_and_restores_after_reload(
    monkeypatch, tmp_path
):
    monkeypatch.setenv("GW_ALLOWED_ROOTS", str(tmp_path))
    directories = {}
    for key in ("local", "upload", "generated", "projects"):
        directory = tmp_path / f"目录-{key}"
        directory.mkdir()
        directories[key] = str(directory)
    target = tmp_path / "完整物理路径素材库"
    target.mkdir()

    with settings_browser(monkeypatch, tmp_path) as (page, base, errors, writes):
        seeded = page.context.request.patch(
            base + "/api/storage-settings",
            data=json.dumps({"dirs": directories, "expected_version": 1}),
            headers={"Origin": base, "Content-Type": "application/json"},
        )
        assert seeded.status == 200, seeded.text()

        page.goto(
            base + "/static/asset-manager.html?settings=directories&embedded=1",
            wait_until="networkidle",
        )
        # QIN-474：目录设置页已无保存按钮，路径字段 Enter 即自动保存并给出成功反馈。
        local_path = page.locator("#storageDir_local")
        local_path.wait_for()
        local_path.fill(str(target))
        with page.expect_response(
            lambda response: (
                response.request.method == "PATCH"
                and "/api/storage-settings" in response.url
            )
        ) as saved:
            local_path.press("Enter")
        assert saved.value.status == 200, saved.value.text()
        assert saved.value.json()["dirs"]["local"] == str(target)
        page.locator("#assetStatus").filter(has_text="保存目录已更新").wait_for()

        page.reload(wait_until="networkidle")
        local_path = page.locator("#storageDir_local")
        local_path.wait_for()
        assert local_path.input_value() == str(target)
        assert local_path.get_attribute("title") == str(target)
        assert errors == [] and writes == []


def test_server_directory_picker_saves_selected_server_directory_immediately(
    monkeypatch, tmp_path
):
    """原生选择器不可用时（无图形环境）自动降级页面内浏览器，即选即存行为不变。"""
    target = (tmp_path / "server-directory-choice").resolve()
    target.mkdir()
    monkeypatch.setattr(
        gw_settings_native_picker,
        "pick_directory",
        lambda title, initial_dir, timeout_seconds: {
            "status": "unavailable",
            "path": None,
            "reason": "no-display",
        },
    )
    with settings_browser(
        monkeypatch, tmp_path, directory_root=tmp_path
    ) as (page, base, errors, writes):
        page.goto(
            base + "/static/asset-manager.html?settings=directories&embedded=1",
            wait_until="networkidle",
        )
        picker = page.locator('[data-directory-picker="projects"]')
        picker.wait_for(state="visible")
        picker.click()
        browser = page.locator("[data-server-directory-browser]")
        browser.wait_for(state="visible")
        entries = browser.locator("[data-server-directory-enter]")
        entries.first.wait_for(state="visible")
        assert entries.count() == 1
        assert entries.first.get_attribute("data-server-directory-enter") == str(
            tmp_path.resolve()
        )
        with page.expect_response(
            lambda response: (
                response.request.method == "GET"
                and response.url.split("?", 1)[0].endswith(
                    "/api/storage-settings/browse"
                )
            )
        ) as listing:
            entries.first.click()
        assert listing.value.status == 200, listing.value.text()
        mounts = browser.locator("[data-server-directory-mount]")
        mount = None
        for index in range(mounts.count()):
            candidate = mounts.nth(index)
            if candidate.get_attribute("data-server-directory-mount") == str(target):
                mount = candidate
                break
        assert mount is not None, f"目录浏览器未列出可挂载目录 {target}"
        mount.wait_for(state="visible")
        with page.expect_response(
            lambda response: (
                response.request.method == "PATCH"
                and response.url.split("?", 1)[0].endswith("/api/storage-settings")
            )
        ) as saved:
            mount.click()
        assert saved.value.status == 200, saved.value.text()
        selected_path = saved.value.json()["dirs"]["projects"]
        assert Path(selected_path).is_dir()
        assert page.locator("#directoryMountDialogOverlay").count() == 0
        assert errors == [] and writes == []


def test_server_native_picker_fills_field_and_autosaves(monkeypatch, tmp_path):
    """QIN-474：回环会话原生选择成功后即填入字段并自动保存（取代 QIN-432 的「不自动保存」契约）。"""
    chosen = (tmp_path / "native-picked").resolve()
    chosen.mkdir()

    def fake_pick(title, initial_dir, timeout_seconds):
        assert title == "选择服务器目录"
        return {"status": "selected", "path": str(chosen), "reason": None}

    monkeypatch.setattr(gw_settings_native_picker, "pick_directory", fake_pick)
    with settings_browser(monkeypatch, tmp_path, directory_root=tmp_path) as (
        page,
        base,
        errors,
        writes,
    ):
        page.goto(
            base + "/static/asset-manager.html?settings=directories&embedded=1",
            wait_until="networkidle",
        )
        picker = page.locator('[data-directory-picker="projects"]')
        picker.wait_for(state="visible")
        with page.expect_response(
            lambda response: (
                response.request.method == "PATCH"
                and "/api/storage-settings" in response.url
            )
        ) as saved:
            picker.click()
        assert saved.value.status == 200, saved.value.text()
        assert saved.value.json()["dirs"]["projects"] == str(chosen)
        field = page.locator("#storageDir_projects")
        field.wait_for(state="visible")
        page.wait_for_function(
            "value => document.getElementById('storageDir_projects')?.value === value",
            arg=str(chosen),
            timeout=15000,
        )
        assert field.input_value() == str(chosen)
        # 原生路径不触发页面内浏览器；选完即自动保存并给出成功反馈。
        assert page.locator("[data-server-directory-browser]").count() == 0
        page.locator("#assetStatus").filter(has_text="保存目录已更新").wait_for()
        assert errors == [] and writes == []


# QIN-713 / QIN-739：CLI 平台模型行全部可编辑可删除、全部平台空模型保存前校验、CLI 探测控件 hidden + disabled。
JIMENG_IMAGE_DEFAULTS = ["5.0Pro", "5.0", "4.7", "4.6", "4.5", "4.1", "4.0", "3.1", "3.0"]
JIMENG_VIDEO_DEFAULTS = [
    "seedance2.0fast_vip", "seedance2.0_vip", "seedance2.0", "seedance2.0fast", "seedance2.0mini",
]
MODEL_ID_REQUIRED = "模型 ID 不能为空"
CLI_PROBE_NOTE_ZH = "CLI 平台不支持 HTTP 模型目录探测；登录与生成状态请在上方 CLI 专用面板查询。"


def add_jimeng_page(frame):
    """走真实预设按钮添加即梦平台；该预设会自行保存一次，等它落地后再断言增量。"""
    frame.locator("button[onclick=\"addCliProvider('jimeng')\"]").click()
    frame.locator("#jimengCliPanel").wait_for(state="visible")
    frame.locator("#imageModelList .model-row").first.wait_for()
    frame.locator("#status").filter(has_text="配置已保存").wait_for(state="attached")
    # 等预设保存的 120ms 广播防抖落地，避免被后续「不得广播」断言误捕。
    frame.locator("body").evaluate("() => new Promise(resolve => setTimeout(resolve, 250))")


def settings_save_button(page, frame):
    """嵌入设置页会把保存键搬进宿主工具条，必须按实际所在文档取用。"""
    parent_button = page.locator(".api-page-save-btn")
    if parent_button.count():
        return parent_button
    return frame.locator(".api-page-save-btn")


def save_settings(page, frame):
    with expect_providers_put(page) as saved:
        settings_save_button(page, frame).click()
    return saved.value


def expect_providers_put(page):
    return page.expect_response(
        lambda response: (
            response.request.method == "PUT" and "/api/providers" in response.url
        )
    )


def read_stored_providers(page, base):
    response = page.context.request.get(base + "/api/providers")
    assert response.status == 200, response.text()
    return {item["id"]: item for item in response.json()["providers"]}


def open_populated_settings(page, base):
    page.goto(base + ENTRIES[0], wait_until="networkidle")
    page.locator("#providerList .provider-card").first.wait_for()
    return page


def select_provider_card(page, text):
    page.locator("#providerList .provider-card", has_text=text).click()
    page.locator("#editorTitle").filter(has_text=text).wait_for(state="attached")


def install_broadcast_listener(page):
    page.evaluate(
        """() => {
            window.__qin713Broadcasts = [];
            const channel = new BroadcastChannel('studio-api');
            channel.onmessage = event => {
                if (event.data?.type) window.__qin713Broadcasts.push(event.data.type);
            };
        }"""
    )


@pytest.mark.parametrize("entry", ENTRIES)
def test_qin739_cli_default_models_are_deletable_and_persist_after_reload(
    entry, monkeypatch, tmp_path
):
    """QIN-739：确认后的默认模型不再锁定，可直接编辑删除，保存刷新后不复活。"""
    with settings_browser(monkeypatch, tmp_path) as (page, base, errors, writes):
        frame = open_settings(page, base, entry)
        add_jimeng_page(frame)
        baseline = len(writes)
        assert frame.locator("#imageModelList .model-row").count() == 9
        assert frame.locator("#videoModelList .model-row").count() == 5
        assert frame.locator(".model-row.is-locked").count() == 0
        first = frame.locator("#imageModelList .model-row").first
        assert first.locator("input").input_value() == "5.0Pro"
        assert first.locator("input").is_editable() is True
        assert first.locator("input").get_attribute("aria-readonly") is None
        delete_button = first.locator("button")
        assert delete_button.is_disabled() is False
        assert delete_button.get_attribute("title") == "删除"
        assert first.locator("select.model-protocol-select").count() == 0
        # 直接点击删除首行默认生图模型与首行默认视频模型，并重命名新的首行。
        delete_button.click()
        frame.locator("#tabBtnVideo").click()
        frame.locator("#videoModelList .model-row").first.locator("button").click()
        frame.locator("#tabBtnImage").click()
        new_first = frame.locator("#imageModelList .model-row").first.locator("input")
        new_first.fill("qin739-edited")
        assert frame.locator("#imageModelList .model-row").count() == 8
        assert frame.locator("#videoModelList .model-row").count() == 4
        saved = save_settings(page, frame)
        assert saved.status == 200, saved.text()
        stored = read_stored_providers(page, base)["jimeng"]
        expected_images = ["qin739-edited", *JIMENG_IMAGE_DEFAULTS[2:]]
        expected_videos = JIMENG_VIDEO_DEFAULTS[1:]
        assert stored["image_models"] == expected_images
        assert stored["video_models"] == expected_videos
        # 刷新页面后已删除的默认模型不得被回灌复活。
        page.goto(base + entry, wait_until="networkidle")
        frame = page.frame_locator("#iframeApiSettings") if entry.startswith("/static/pages/") else page
        frame.locator("#cliProviderList .provider-card").first.wait_for()
        frame.locator("#cliProviderList .provider-card", has_text="即梦 CLI").click()
        frame.locator("#editorTitle").filter(has_text="即梦 CLI").wait_for(state="attached")
        assert frame.locator("#imageModelList .model-row").count() == len(expected_images)
        assert frame.locator("#videoModelList .model-row").count() == len(expected_videos)
        assert frame.locator("#imageModelList .model-row input").first.input_value() == "qin739-edited"
        assert errors == [] and len(writes) == baseline + 1


def test_qin713_empty_model_row_blocks_save(monkeypatch, tmp_path):
    """空模型 ID 阻止保存：不发 PUT、出现行内错误并聚焦该行；补齐后可正常保存。"""
    with settings_browser(monkeypatch, tmp_path) as (page, base, errors, writes):
        frame = open_settings(page, base, ENTRIES[0])
        add_jimeng_page(frame)
        install_broadcast_listener(page)
        baseline = len(writes)
        frame.locator("#imageModelBlock button[onclick=\"addModel('image')\"]").click()
        rows = frame.locator("#imageModelList .model-row")
        assert rows.count() == 10
        new_input = rows.last.locator("input")
        assert new_input.evaluate("el => el === document.activeElement"), "新增行必须获得焦点"
        assert "已新增空模型行" in frame.locator("#status").inner_text()
        settings_save_button(page, frame).click()
        frame.locator("#imageModelList .model-row-error").wait_for(state="visible")
        assert len(writes) == baseline, "空模型 ID 不得发起保存"
        assert rows.count() == 10, "校验失败不得丢弃空行"
        assert frame.locator("#imageModelList .model-row.is-invalid").count() == 1
        assert frame.locator("#imageModelList .model-row-error").inner_text() == MODEL_ID_REQUIRED
        assert new_input.get_attribute("aria-invalid") == "true"
        status = frame.locator("#status").inner_text()
        assert "即梦 CLI" in status and "生图模型第 10 行" in status and "模型 ID 为空" in status, status
        page.wait_for_timeout(300)
        assert page.evaluate("() => window.__qin713Broadcasts") == [], "校验失败不得广播"
        new_input.fill("qin713-custom")
        assert frame.locator("#imageModelList .model-row-error").count() == 0
        saved = save_settings(page, frame)
        assert saved.status == 200, saved.text()
        stored = read_stored_providers(page, base)["jimeng"]
        assert stored["image_models"] == JIMENG_IMAGE_DEFAULTS + ["qin713-custom"]
        assert errors == [] and len(writes) == baseline + 1


def test_qin713_custom_model_add_delete_roundtrip(monkeypatch, tmp_path):
    """自定义模型可增可删，默认模型数量与顺序全程不变。"""
    with settings_browser(monkeypatch, tmp_path) as (page, base, errors, writes):
        frame = open_settings(page, base, ENTRIES[0])
        add_jimeng_page(frame)
        install_broadcast_listener(page)
        baseline = len(writes)
        frame.locator("#imageModelBlock button[onclick=\"addModel('image')\"]").click()
        custom_row = frame.locator("#imageModelList .model-row").last
        custom_row.locator("input").fill("qin713-custom")
        saved = save_settings(page, frame)
        assert saved.status == 200, saved.text()
        stored = read_stored_providers(page, base)["jimeng"]
        assert stored["image_models"] == JIMENG_IMAGE_DEFAULTS + ["qin713-custom"]
        page.wait_for_function("() => window.__qin713Broadcasts.includes('providers-changed')")
        frame.locator("#imageModelList .model-row").last.locator("button").click()
        assert frame.locator("#imageModelList .model-row").count() == 9
        saved_again = save_settings(page, frame)
        assert saved_again.status == 200, saved_again.text()
        stored = read_stored_providers(page, base)["jimeng"]
        assert stored["image_models"] == JIMENG_IMAGE_DEFAULTS
        assert stored["video_models"] == JIMENG_VIDEO_DEFAULTS
        assert "qin713-custom" not in stored["model_protocols"]
        assert "qin713-custom" not in stored["model_names"]
        assert errors == [] and len(writes) == baseline + 2


def test_qin741_phase1_layout_and_key_paste_autosave(monkeypatch, tmp_path):
    """QIN-741 Phase 1：协议隔离、图片接口归位、能力 Tab 与 API Key 粘贴自动保存覆盖。"""
    with settings_browser(monkeypatch, tmp_path, populated=True) as (page, base, errors, writes):
        open_populated_settings(page, base)
        frame = page
        # AC2: protocolInput 仅含 HTTP 协议，不含 CLI 选项
        proto_values = frame.locator("#protocolInput option").evaluate_all("els => els.map(e => e.value)")
        assert set(proto_values) == {"openai", "apimart", "gemini", "grok", "volcengine"}, proto_values
        # AC3: 移除独立保存/清除 Key 按钮；粘贴后自动保存，二次粘贴直接覆盖
        assert frame.locator("button[onclick='saveKeyOnly()']").count() == 0
        assert frame.locator("button[onclick='clearKeyOnly()']").count() == 0
        with expect_providers_put(page) as first_put:
            frame.locator("#keyInput").evaluate(
                """el => {
                    el.focus();
                    el.value = 'sk-first-pasted-key';
                    el.dispatchEvent(new Event('paste', {bubbles: true}));
                }"""
            )
        assert first_put.value.status == 200
        assert frame.locator("#keyInput").input_value() == ""
        with expect_providers_put(page) as second_put:
            frame.locator("#keyInput").evaluate(
                """el => {
                    el.focus();
                    el.value = 'sk-second-overwrite-key';
                    el.dispatchEvent(new Event('paste', {bubbles: true}));
                }"""
            )
        assert second_put.value.status == 200
        assert frame.locator("#keyInput").input_value() == ""
        # AC4: 图片接口位于生图模型区块内，与视频接口对称
        assert frame.locator("#imageModelBlock #imageRequestModeInput").count() == 1
        assert frame.locator("#videoModelBlock #videoProtocolInput").count() == 1
        # AC5 / B4: 未保存改动触发 .is-dirty 高亮，切专属面板后同步清除
        frame.locator("#nameInput").fill("浏览器测试平台-未保存")
        frame.locator("#nameInput").dispatch_event("input")
        assert frame.locator(".api-page-save-btn.is-dirty").count() >= 1
        # B3: 存在空模型行校验失败时粘贴 Key 不得残留脏 Key，失败后不误写
        frame.locator("section:has(#imageModelList) button[onclick=\"addModel('image')\"]").click()
        frame.locator("#keyInput").evaluate(
            """el => {
                el.focus();
                el.value = 'sk-should-rollback';
                el.dispatchEvent(new Event('paste', {bubbles: true}));
            }"""
        )
        frame.locator("#imageModelList .model-row-error").wait_for(state="visible")
        page.wait_for_function("() => provider().api_key === undefined")
        assert frame.locator("body").evaluate("() => provider().api_key") is None
        assert len(writes) == 2
        # B2: 三分组侧栏、能力 Tab、.adapter-row 在四宽度 × 双主题下无溢出
        for width in (724, 900, 1440, 1920):
            page.set_viewport_size({"width": width, "height": 1000})
            for theme in ("dark", "light"):
                page.evaluate("theme => window.StudioTheme.set(theme)", theme)
                frame.locator(f"html[data-theme='{theme}']").wait_for(state="attached")
                layout_ok = frame.locator("body").evaluate("""() => {
                    const ids = ['providerList', 'cliProviderList', 'specialProviderList', 'modelKindTabs'];
                    const adapter = document.querySelector('.adapter-row');
                    return {
                        fits: document.documentElement.scrollWidth <= innerWidth + 1,
                        controls: ids.map(id => {
                            const el = document.getElementById(id);
                            if(!el) return false;
                            const r = el.getBoundingClientRect();
                            return r.width > 0 && r.left >= -1 && r.right <= innerWidth + 1;
                        }),
                        adapterOk: Boolean(adapter && adapter.getBoundingClientRect().right <= innerWidth + 1),
                    };
                }""")
                assert layout_ok["fits"], (width, theme, layout_ok)
                assert all(layout_ok["controls"]), (width, theme, layout_ok)
                assert layout_ok["adapterOk"], (width, theme, layout_ok)
        assert errors == []


def test_qin713_cli_hides_http_probe_controls(monkeypatch, tmp_path):
    """CLI 协议隐藏 HTTP 连通性探测按钮，但保留并启用「拉取模型」与模型选择器入口。"""
    with settings_browser(monkeypatch, tmp_path) as (page, base, errors, writes):
        probe_hits = []
        page.on(
            "request",
            lambda request: (
                probe_hits.append(request.url)
                if "/api/providers/test-connection" in request.url
                or "/api/providers/probe-async" in request.url
                else None
            ),
        )
        frame = open_settings(page, base, ENTRIES[0])
        add_jimeng_page(frame)
        baseline = len(writes)
        for control in ("#testUrlBtn", "#probeAsyncBtn"):
            element = frame.locator(control)
            assert element.count() == 1, f"{control} 节点必须保留在 DOM 中"
            assert element.evaluate("el => el.hidden") is True, control
            assert element.is_disabled(), control
            assert element.is_hidden(), control
        fetch_btn = frame.locator("#fetchModelsBtn")
        assert fetch_btn.count() == 1
        assert fetch_btn.evaluate("el => el.hidden") is False
        assert fetch_btn.is_visible()
        assert fetch_btn.is_enabled()
        picker_btn = frame.locator("#openPickerBtn")
        assert picker_btn.count() == 1
        assert picker_btn.evaluate("el => el.hidden") is False
        assert picker_btn.is_visible()
        assert picker_btn.is_disabled(), "未拉取目录前选择器按钮保持禁用"
        assert frame.locator("#modelsToolbarActions").evaluate("el => el.hidden") is False
        assert frame.locator("#modelsToolbarActions").is_visible()
        note = frame.locator("#probeSupportNote").inner_text()
        assert note == CLI_PROBE_NOTE_ZH, note
        assert "不支持 HTTP 模型目录探测" in note and "专用面板查询" in note
        # testConnection / probeAsync 即使被直接调用也不得发 HTTP 探测请求。
        status = frame.locator("body").evaluate(
            """() => {
                testConnection(); probeAsync();
                return document.getElementById('status').textContent;
            }"""
        )
        assert "未接入" in status, status
        page.wait_for_timeout(400)
        assert probe_hits == [], probe_hits
        assert errors == [] and len(writes) == baseline


def test_qin713_http_protocol_probe_controls_unchanged(monkeypatch, tmp_path):
    """HTTP 协议对照：四个控件仍在原位、可点，不被 CLI 改动误伤。"""
    with settings_browser(monkeypatch, tmp_path, populated=True) as (page, base, errors, writes):
        open_populated_settings(page, base)
        page.locator("#providerList .provider-card").first.click()
        page.locator("#imageModelList").wait_for()
        for control in ("#testUrlBtn", "#probeAsyncBtn", "#fetchModelsBtn"):
            button = page.locator(control)
            assert button.is_visible(), control
            assert button.evaluate("el => el.hidden") is False, control
            assert button.is_enabled(), control
        picker = page.locator("#openPickerBtn")
        assert picker.is_visible() and picker.evaluate("el => el.hidden") is False
        assert picker.is_disabled(), "未拉取目录前不得可点"
        assert page.locator("#modelsToolbarActions").evaluate("el => el.hidden") is False
        note = page.locator("#probeSupportNote").inner_text()
        assert "目录探测只验证模型可见性" in note
        assert errors == [] and writes == []


def test_qin713_save_failure_keeps_model_rows(monkeypatch, tmp_path):
    """保存失败保留编辑中的模型行，不显示成功、不广播、不把半成品写盘。"""
    with settings_browser(monkeypatch, tmp_path) as (page, base, errors, writes):
        frame = open_settings(page, base, ENTRIES[0])
        add_jimeng_page(frame)
        install_broadcast_listener(page)
        baseline = len(writes)
        frame.locator("section:has(#imageModelList) button[onclick=\"addModel('image')\"]").click()
        frame.locator("#imageModelList .model-row").last.locator("input").fill("qin713-keep")

        def fail_write(route):
            if route.request.method == "PUT":
                route.fulfill(
                    status=503,
                    content_type="application/json",
                    body=json.dumps(
                        {"detail": {"code": "FIXTURE_FAILURE", "message": "受控保存失败"}}
                    ),
                )
            else:
                route.continue_()

        page.route("**/api/providers*", fail_write)
        with expect_providers_put(page) as failed:
            settings_save_button(page, frame).click()
        assert failed.value.status == 503
        frame.locator("#status").filter(has_text="服务暂时不可用").wait_for(state="attached")
        rows = frame.locator("#imageModelList .model-row")
        assert rows.count() == 10
        assert rows.last.locator("input").input_value() == "qin713-keep"
        stored = read_stored_providers(page, base)["jimeng"]
        assert stored["image_models"] == JIMENG_IMAGE_DEFAULTS, "失败不得写入半成品"
        assert len(writes) == baseline + 1
        assert frame.locator("body").evaluate("() => hasUnsavedChanges()") is True
        page.wait_for_timeout(300)
        assert page.evaluate("() => window.__qin713Broadcasts") == [], "失败不得广播"
        assert errors == []


def test_qin713_validation_covers_all_providers_and_focuses_offending_platform(
    monkeypatch, tmp_path
):
    """空行在非当前平台时：仍阻止保存、自动切到该平台并聚焦空行，不发 PUT。"""
    with settings_browser(monkeypatch, tmp_path, populated=True) as (page, base, errors, writes):
        open_populated_settings(page, base)
        add_jimeng_page(page)
        select_provider_card(page, "浏览器测试平台")
        baseline = len(writes)
        page.locator("body").evaluate(
            """() => {
                providers.find(item => item.id === 'jimeng').image_models.push('');
            }"""
        )
        settings_save_button(page, page).click()
        page.locator("#editorTitle").filter(has_text="即梦 CLI").wait_for(state="attached")
        page.locator("#imageModelList .model-row-error").wait_for(state="visible")
        assert page.locator("#imageModelList .model-row").count() == 10
        empty_input = page.locator("#imageModelList .model-row").last.locator("input")
        assert empty_input.evaluate("el => el === document.activeElement"), "必须聚焦首个空行"
        status = page.locator("#status").inner_text()
        assert "即梦 CLI" in status and "生图模型第 10 行" in status and "模型 ID 为空" in status
        assert len(writes) == baseline, "非当前平台空行也不得发起保存"
        assert errors == []


def test_qin713_other_save_callers_blocked_without_put(monkeypatch, tmp_path):
    """保存 Key、删除平台等 saveProviders 调用方被空行校验拦下：保留状态、可读提示、不发 PUT。"""
    with settings_browser(monkeypatch, tmp_path, populated=True) as (page, base, errors, writes):
        open_populated_settings(page, base)
        add_jimeng_page(page)
        select_provider_card(page, "浏览器测试平台")
        baseline = len(writes)
        # 粘贴保存 Key：当前平台出现空行时不得发 PUT，Key 输入保留，聚焦空行。
        page.locator("section:has(#imageModelList) button[onclick=\"addModel('image')\"]").click()
        page.locator("#keyInput").evaluate(
            """el => {
                el.focus();
                el.value = 'qin713-key';
                el.dispatchEvent(new Event('paste', {bubbles: true}));
            }"""
        )
        page.locator("#imageModelList .model-row-error").wait_for(state="visible")
        assert page.locator("#keyInput").input_value() == "qin713-key", "失败不得清空 Key 输入"
        assert page.locator("#imageModelList .model-row").last.locator("input").evaluate(
            "el => el === document.activeElement"
        )
        assert len(writes) == baseline, "保存 Key 被校验拦下不得发 PUT"
        assert "模型 ID 为空" in page.locator("#status").inner_text()
        # 删除平台：另一平台有空行时删除被拦，既有回滚恢复平台与选中态并显示校验错误。
        page.locator("body").evaluate(
            """() => {
                const current = provider();
                current.image_models = current.image_models.filter(Boolean);
                providers.find(item => item.id === 'jimeng').image_models.push('');
                renderEditor();
            }"""
        )
        page.once("dialog", lambda dialog: dialog.accept())
        page.locator("#deleteBtn").click()
        page.locator("#editorTitle").filter(has_text="浏览器测试平台").wait_for(state="attached")
        assert page.locator("#providerList .provider-card").count() == 1, "删除平台必须回滚"
        status = page.locator("#status").inner_text()
        assert "即梦 CLI" in status and "模型 ID 为空" in status, status
        assert len(writes) == baseline, "删除平台被校验拦下不得发 PUT"
        assert errors == []


def test_qin713_error_state_tracks_list_and_clears_after_fix(monkeypatch, tmp_path):
    """错误按平台+列表键维护：删除前置空行不错位；补齐/删行/再次新增行按规则清理。"""
    with settings_browser(monkeypatch, tmp_path) as (page, base, errors, writes):
        frame = open_settings(page, base, ENTRIES[0])
        add_jimeng_page(frame)
        baseline = len(writes)
        frame.locator("section:has(#imageModelList) button[onclick=\"addModel('image')\"]").click()
        settings_save_button(page, frame).click()
        frame.locator("#imageModelList .model-row-error").wait_for(state="visible")
        # 再次新增行：清除该列表错误标记，新空行不立即标红。
        frame.locator("section:has(#imageModelList) button[onclick=\"addModel('image')\"]").click()
        assert frame.locator("#imageModelList .model-row").count() == 11
        assert frame.locator("#imageModelList .model-row-error").count() == 0
        assert frame.locator("#imageModelList .model-row.is-invalid").count() == 0
        assert "已新增空模型行" in frame.locator("#status").inner_text()
        # 再次保存：两个空行都标红，聚焦首个空行（第 10 行）。
        settings_save_button(page, frame).click()
        frame.locator("#imageModelList .model-row-error").first.wait_for(state="visible")
        assert frame.locator("#imageModelList .model-row.is-invalid").count() == 2
        assert frame.locator("#imageModelList .model-row").nth(9).locator("input").evaluate(
            "el => el === document.activeElement"
        )
        assert len(writes) == baseline
        # 删除前置空行：剩余空行索引位移后仍被正确标记，不错位。
        frame.locator("#imageModelList .model-row").nth(9).locator("button").click()
        assert frame.locator("#imageModelList .model-row").count() == 10
        assert frame.locator("#imageModelList .model-row.is-invalid").count() == 1
        assert frame.locator("#imageModelList .model-row").nth(9).locator("input").input_value() == ""
        # 补齐剩余空行：行内错误清除，可正常保存。
        frame.locator("#imageModelList .model-row").nth(9).locator("input").fill("qin713-fixed")
        assert frame.locator("#imageModelList .model-row-error").count() == 0
        assert frame.locator("#imageModelList .model-row.is-invalid").count() == 0
        saved = save_settings(page, frame)
        assert saved.status == 200, saved.text()
        stored = read_stored_providers(page, base)["jimeng"]
        assert stored["image_models"] == JIMENG_IMAGE_DEFAULTS + ["qin713-fixed"]
        assert errors == [] and len(writes) == baseline + 1


def test_qin713_protocol_switch_clears_errors_and_keeps_empty_row(monkeypatch, tmp_path):
    """切协议清空错误标记、保留内存空行；下次保存仍由校验拦截。"""
    with settings_browser(monkeypatch, tmp_path) as (page, base, errors, writes):
        frame = open_settings(page, base, ENTRIES[0])
        frame.locator("button[onclick='addProvider()']").click()
        frame.locator("#nameInput").fill("协议切换校验平台")
        frame.locator("#baseInput").fill("https://example.com/v1")
        baseline = len(writes)
        frame.locator("section:has(#imageModelList) button[onclick=\"addModel('image')\"]").click()
        settings_save_button(page, frame).click()
        frame.locator("#imageModelList .model-row-error").wait_for(state="visible")
        frame.locator("#protocolInput").select_option("gemini")
        frame.locator("#protocolInput").wait_for(state="visible")
        assert frame.locator("#imageModelList .model-row").count() == 1
        assert frame.locator("#imageModelList .model-row").last.locator("input").input_value() == ""
        assert frame.locator("#imageModelList .model-row-error").count() == 0
        assert frame.locator("#imageModelList .model-row.is-invalid").count() == 0
        settings_save_button(page, frame).click()
        frame.locator("#imageModelList .model-row-error").wait_for(state="visible")
        assert "生图模型第 1 行" in frame.locator("#status").inner_text()
        assert len(writes) == baseline, "切协议后空行仍须拦截保存"
        assert errors == []


def test_qin713_i18n_entries_cover_both_languages(monkeypatch, tmp_path):
    """新增文案全部登记 i18n 键且 zh/en 成对；AC5 说明含两段语义。"""
    with settings_browser(monkeypatch, tmp_path) as (page, base, errors, writes):
        frame = open_settings(page, base, ENTRIES[0])
        add_jimeng_page(frame)
        baseline = len(writes)
        entries = frame.locator("body").evaluate("() => StudioI18n.entries()")
        assert "zh" in entries and "en" in entries
        keys = [
            "api.cliProbeUnsupported",
            "api.modelKindImage",
            "api.modelKindVideo",
            "api.modelKindChat",
            "api.modelIdRequired",
            "api.modelRowEmptyStatus",
            "api.modelRowAddedStatus",
        ]
        for key in keys:
            assert entries["zh"].get(key), key
            assert entries["en"].get(key), key
        zh_note = entries["zh"]["api.cliProbeUnsupported"]
        en_note = entries["en"]["api.cliProbeUnsupported"]
        assert "CLI 平台不支持 HTTP 模型目录探测" in zh_note and "专用面板查询" in zh_note
        assert "HTTP model catalog discovery" in en_note and "dedicated CLI panel" in en_note
        # 切到英文后重渲染，说明使用英文键；模型行保持可编辑可删除，不再锁定。
        frame.locator("body").evaluate("() => { StudioI18n.set('en'); renderEditor(); }")
        assert frame.locator("#probeSupportNote").inner_text() == en_note
        row = frame.locator("#imageModelList .model-row").first
        assert row.locator("input").is_editable() is True
        assert row.locator("button").is_enabled() is True
        assert frame.locator(".model-row.is-locked").count() == 0
        assert errors == [] and len(writes) == baseline


def test_qin739_unlocked_rows_and_errors_readable_at_four_widths_and_themes(
    monkeypatch, tmp_path
):
    """QIN-739：724 / 900 / 1440 / 1920 × light/dark 下可删除行与行内错误可读、不溢出。"""
    with settings_browser(monkeypatch, tmp_path) as (page, base, errors, writes):
        frame = open_settings(page, base, ENTRIES[0])
        add_jimeng_page(frame)
        baseline = len(writes)
        frame.locator("section:has(#imageModelList) button[onclick=\"addModel('image')\"]").click()
        settings_save_button(page, frame).click()
        frame.locator("#imageModelList .model-row-error").wait_for(state="visible")
        assert len(writes) == baseline
        for width in (724, 900, 1440, 1920):
            page.set_viewport_size({"width": width, "height": 1000})
            for theme in ("dark", "light"):
                page.evaluate("theme => window.StudioTheme.set(theme)", theme)
                frame.locator(f"html[data-theme='{theme}']").wait_for(state="attached")
                metrics = frame.locator("body").evaluate(
                    """() => {
                        const rect = el => {
                            const r = el.getBoundingClientRect();
                            return {w:r.width, h:r.height, left:r.left, right:r.right};
                        };
                        const row = document.querySelector('#imageModelList .model-row');
                        const input = row.querySelector('input');
                        const button = row.querySelector('button');
                        const errorEl = document.querySelector('#imageModelList .model-row-error');
                        return {
                            theme:document.documentElement.dataset.theme,
                            viewportWidth:innerWidth,
                            fits:document.documentElement.scrollWidth <= innerWidth + 1,
                            row:{readonly:input.readOnly, disabled:button.disabled,
                                input:rect(input), button:rect(button), value:input.value,
                                lockedCount:document.querySelectorAll('.model-row.is-locked').length},
                            error:{text:errorEl ? errorEl.textContent : '',
                                visible:Boolean(errorEl && errorEl.getClientRects().length),
                                color:errorEl ? getComputedStyle(errorEl).color : '',
                                box:errorEl ? rect(errorEl) : null},
                        };
                    }"""
                )
                assert metrics["theme"] == theme, metrics
                assert metrics["fits"], metrics
                row = metrics["row"]
                assert row["readonly"] is False and row["disabled"] is False, row
                assert row["lockedCount"] == 0, row
                assert row["value"] == "5.0Pro", row
                assert row["input"]["w"] > 0 and row["button"]["w"] >= 24, row
                assert row["button"]["h"] >= 24, row
                assert row["button"]["left"] >= -1, row
                assert row["button"]["right"] <= metrics["viewportWidth"] + 1, row
                error = metrics["error"]
                assert error["visible"] and error["text"] == MODEL_ID_REQUIRED, error
                assert error["color"] not in {"", "rgba(0, 0, 0, 0)"}, error
                assert error["box"]["h"] >= 14 and error["box"]["left"] >= -1, error
                assert error["box"]["right"] <= metrics["viewportWidth"] + 1, error
                print(json.dumps({"width": width, "theme": theme, "metrics": metrics}, ensure_ascii=False))
        assert errors == [] and len(writes) == baseline


@pytest.mark.parametrize(
    ("preset", "image_models", "chat_models"),
    [
        ("codex", ["gpt-image-2"], ["gpt-5.5"]),
        ("gemini-cli", ["auto"], ["auto"]),
    ],
)
def test_qin739_other_cli_protocols_defaults_are_deletable_and_hide_probes(
    preset, image_models, chat_models, monkeypatch, tmp_path
):
    """QIN-739：codex / gemini-cli 与即梦共用 CLI 入口，默认模型可删除且探测控件隐藏。"""
    with settings_browser(monkeypatch, tmp_path) as (page, base, errors, writes):
        frame = open_settings(page, base, ENTRIES[0])
        frame.locator(f"button[onclick=\"addCliProvider('{preset}')\"]").click()
        frame.locator("#status").filter(has_text="配置已保存").wait_for(state="attached")
        assert frame.locator("#imageModelList .model-row").count() == len(image_models)
        assert frame.locator("#chatModelList .model-row").count() == len(chat_models)
        assert frame.locator(".model-row.is-locked").count() == 0
        first_image = frame.locator("#imageModelList .model-row").first
        assert first_image.locator("input").is_editable() is True
        assert first_image.locator("button").is_enabled() is True
        for control in ("#testUrlBtn", "#probeAsyncBtn"):
            assert frame.locator(control).count() == 1, control
            assert frame.locator(control).is_hidden(), control
            assert frame.locator(control).is_disabled(), control
        assert frame.locator("#fetchModelsBtn").is_visible()
        assert frame.locator("#fetchModelsBtn").is_enabled()
        assert frame.locator("#openPickerBtn").count() == 1
        assert frame.locator("#openPickerBtn").is_disabled()
        assert frame.locator("#probeSupportNote").inner_text() == CLI_PROBE_NOTE_ZH
        # 直接删除默认模型并保存，刷新后不得复活。
        frame.locator("#imageModelList .model-row").first.locator("button").click()
        frame.locator("#tabBtnChat").click()
        frame.locator("#chatModelList .model-row").first.locator("button").click()
        removed = frame.locator("body").evaluate(
            "() => ({image:provider().image_models, chat:provider().chat_models})"
        )
        assert removed["image"] == image_models[1:], removed
        assert removed["chat"] == chat_models[1:], removed
        saved = save_settings(page, frame)
        assert saved.status == 200, saved.text()
        stored = read_stored_providers(page, base)[preset]
        assert stored["image_models"] == image_models[1:]
        assert stored["chat_models"] == chat_models[1:]
        page.goto(base + ENTRIES[0], wait_until="networkidle")
        frame = page
        frame.locator(f"#cliProviderList .provider-card[data-cli-kind='{preset}']").wait_for()
        frame.locator(f"#cliProviderList .provider-card[data-cli-kind='{preset}']").click()
        assert frame.locator("#imageModelList .model-row").count() == len(image_models) - 1
        assert frame.locator("#chatModelList .model-row").count() == len(chat_models) - 1
        assert errors == []


def test_qin737_cli_fetch_models_picker_applies_selection_and_persists(
    monkeypatch, tmp_path
):
    """QIN-737 AC1：CLI 配置点击拉取模型后打开分类选择器，手动勾选并确认后填入下方列表并持久化。"""
    from gw.core import cli_runtime

    monkeypatch.setattr(
        cli_runtime,
        "jimeng_discover_models",
        lambda endpoint="/api/providers/fetch-models": {
            "image_models": ["4.0", "5.0", "5.5-new"],
            "chat_models": [],
            "video_models": ["seedance2.0", "seedance2.0_vip", "seedance2.1-new"],
            "all": ["4.0", "5.0", "5.5-new", "seedance2.0", "seedance2.0_vip", "seedance2.1-new"],
            "source": "cli_help",
        },
    )
    with settings_browser(monkeypatch, tmp_path) as (page, base, errors, writes):
        frame = open_settings(page, base, ENTRIES[0])
        add_jimeng_page(frame)
        baseline = len(writes)
        frame.locator("#fetchModelsBtn").click()
        frame.locator("#modelPickerOverlay").wait_for(state="visible")
        # 图像列手动勾选新拉取的 5.5-new
        new_img_row = frame.locator(
            "#pickerList [data-picker-col='image'] .picker-row[data-model-id='5.5-new']"
        )
        assert new_img_row.count() == 1
        assert new_img_row.get_attribute("aria-pressed") == "false"
        new_img_row.click()
        assert new_img_row.get_attribute("aria-pressed") == "true"
        # 视频列手动勾选新拉取的 seedance2.1-new
        new_vid_row = frame.locator(
            "#pickerList [data-picker-col='video'] .picker-row[data-model-id='seedance2.1-new']"
        )
        assert new_vid_row.count() == 1
        assert new_vid_row.get_attribute("aria-pressed") == "false"
        new_vid_row.click()
        assert new_vid_row.get_attribute("aria-pressed") == "true"
        # 确认应用，填入下方模型列表并关闭弹窗
        frame.locator("#modelPickerOverlay button[onclick='applyModelPicker()']").click()
        frame.locator("#modelPickerOverlay").wait_for(state="hidden")
        image_vals = frame.locator("#imageModelList .model-row input").evaluate_all(
            "els => els.map(e => e.value)"
        )
        video_vals = frame.locator("#videoModelList .model-row input").evaluate_all(
            "els => els.map(e => e.value)"
        )
        assert "5.5-new" in image_vals
        assert "seedance2.1-new" in video_vals
        with expect_providers_put(page) as saved:
            settings_save_button(page, frame).click()
        assert saved.value.status == 200
        stored = read_stored_providers(page, base)["jimeng"]
        assert "5.5-new" in stored["image_models"]
        assert "seedance2.1-new" in stored["video_models"]
        assert stored["video_protocol"] == "jimeng_cli"
        assert errors == [] and len(writes) == baseline + 1


def test_qin737_api_settings_vertical_scroll_reaches_bottom_models(
    monkeypatch, tmp_path
):
    """QIN-737 / QIN-739：短视口下页面可纵向滚动，分列后底部模型可在列内下拉查看。"""
    with settings_browser(monkeypatch, tmp_path) as (page, base, errors, writes):
        page.set_viewport_size({"width": 1280, "height": 480})
        frame = open_settings(page, base, ENTRIES[0])
        add_jimeng_page(frame)
        scroll_metrics = frame.locator("body").evaluate(
            """() => {
                const bodyStyle = getComputedStyle(document.body);
                const doc = document.scrollingElement || document.documentElement;
                const before = doc.scrollTop;
                const maxScroll = Math.max(0, doc.scrollHeight - window.innerHeight);
                window.scrollTo(0, maxScroll);
                const after = doc.scrollTop;
                const list = document.querySelector('#imageModelList');
                const listStyle = getComputedStyle(list);
                const listScrollable = list.scrollHeight > list.clientHeight + 1;
                if (listScrollable) list.scrollTop = list.scrollHeight;
                const lastRow = list.querySelector('.model-row:last-child');
                const rowRect = lastRow ? lastRow.getBoundingClientRect() : null;
                const listRect = list.getBoundingClientRect();
                return {
                    overflowY: bodyStyle.overflowY,
                    scrollHeight: doc.scrollHeight,
                    innerHeight: window.innerHeight,
                    before,
                    after,
                    listOverflowY: listStyle.overflowY,
                    listMaxHeight: listStyle.maxHeight,
                    listScrollable,
                    listScrollTop: list.scrollTop,
                    lastRowVisibleInList: Boolean(
                        rowRect && rowRect.bottom <= listRect.bottom + 2 && rowRect.top >= listRect.top - 2
                    ),
                };
            }"""
        )
        assert scroll_metrics["overflowY"] in {"auto", "scroll"}, scroll_metrics
        assert scroll_metrics["scrollHeight"] > scroll_metrics["innerHeight"], scroll_metrics
        assert scroll_metrics["after"] > scroll_metrics["before"], scroll_metrics
        assert scroll_metrics["listOverflowY"] in {"auto", "scroll"}, scroll_metrics
        assert scroll_metrics["listMaxHeight"] not in {"none", ""}, scroll_metrics
        assert scroll_metrics["listScrollable"] is True, scroll_metrics
        assert scroll_metrics["listScrollTop"] > 0, scroll_metrics
        assert scroll_metrics["lastRowVisibleInList"] is True, scroll_metrics
        assert errors == []


def test_qin738_picker_dynamic_columns_no_search_newest_first_official_names(
    monkeypatch, tmp_path
):
    """QIN-738：所有平台模型选择器去掉搜索框、按图像/视频/音频/LLM动态分列、最新模型置顶、官方全称无缩写。"""
    from gw.core import cli_runtime
    from gw.settings import probes

    monkeypatch.setattr(
        cli_runtime,
        "jimeng_discover_models",
        lambda endpoint="/api/providers/fetch-models": {
            "image_models": ["5.0", "4.7", "4.6", "4.5", "4.1", "4.0", "3.1", "3.0"],
            "video_models": [
                "seedance2.0fast_vip",
                "seedance2.0_vip",
                "seedance2.0fast",
                "seedance2.0",
                "3.5pro",
                "3.0pro",
                "3.0fast",
                "3.0",
            ],
            "audio_models": [],
            "chat_models": [],
            "model_names": {
                "5.0": "Seedream 5.0",
                "3.0": "Seedream 3.0",
                "seedance2.0fast_vip": "Seedance 2.0 Fast VIP",
                "3.5pro": "即梦视频 3.5 Pro",
            },
            "model_names_by_kind": {
                "image": {
                    "5.0": "Seedream 5.0",
                    "4.7": "Seedream 4.7",
                    "3.0": "Seedream 3.0",
                },
                "video": {
                    "seedance2.0fast_vip": "Seedance 2.0 Fast VIP",
                    "seedance2.0_vip": "Seedance 2.0 VIP",
                    "3.5pro": "即梦视频 3.5 Pro",
                    "3.0": "即梦视频 3.0",
                },
                "audio": {},
                "chat": {},
            },
        },
    )

    monkeypatch.setattr(
        probes,
        "_request_listing",
        lambda payload, endpoint: (
            "openai",
            200,
            [
                "imagen-3.0",
                "imagen-4.0-pro",
                "veo-2.0",
                "veo-3.0-fast",
                "whisper-1",
                "tts-1-hd",
            ],
            12,
            "模型目录已可见",
            {
                "imagen-4.0-pro": "Imagen 4.0 Pro",
                "imagen-3.0": "Imagen 3.0",
                "veo-3.0-fast": "Veo 3.0 Fast",
                "veo-2.0": "Veo 2.0",
                "tts-1-hd": "Text-to-Speech 1 HD",
                "whisper-1": "Whisper v1",
            },
        ),
    )

    with settings_browser(monkeypatch, tmp_path) as (page, base, errors, writes):
        frame = open_settings(page, base, ENTRIES[0])
        # 1) 验证即梦 CLI：仅 2 列（图像 / 视频），无搜索框、无缩写徽标、最新模型置顶、3.0 跨分类各自官方全称
        add_jimeng_page(frame)
        frame.locator("#fetchModelsBtn").click()
        frame.locator("#modelPickerOverlay").wait_for(state="visible")
        assert frame.locator("#pickerFilter").count() == 0
        assert frame.locator(".picker-cat-tab").count() == 0
        assert frame.locator(".picker-model-badge").count() == 0
        cols = frame.locator("#pickerList .picker-col").evaluate_all(
            "els => els.map(e => e.dataset.pickerCol)"
        )
        assert cols == ["image", "video"], cols
        img_labels = frame.locator(
            "#pickerList [data-picker-col='image'] .picker-model-label"
        ).evaluate_all("els => els.map(e => e.textContent.trim())")
        vid_labels = frame.locator(
            "#pickerList [data-picker-col='video'] .picker-model-label"
        ).evaluate_all("els => els.map(e => e.textContent.trim())")
        assert img_labels[0] == "Seedream 5.0", img_labels
        assert img_labels[1] == "Seedream 4.7", img_labels
        assert img_labels[-1] == "Seedream 3.0", img_labels
        assert len(img_labels) == 8, img_labels
        assert vid_labels[0] == "Seedance 2.0 Fast VIP", vid_labels
        assert "即梦视频 3.5 Pro" in vid_labels, vid_labels
        assert vid_labels[-1] == "即梦视频 3.0", vid_labels
        frame.locator("#modelPickerOverlay [data-picker-close]").first.click()
        frame.locator("#modelPickerOverlay").wait_for(state="hidden")

        # 2) 验证通用 HTTP API：仅拉取到图像/视频/音频（无 LLM）→ 动态 3 列，最新模型置顶，官方全称展示，勾选音频可保存
        frame.locator("button[onclick='addProvider()']").click()
        frame.locator("#nameInput").fill("AudioCapableAPI")
        frame.locator("#baseInput").fill("https://example.com/v1")
        frame.locator("#fetchModelsBtn").click()
        frame.locator("#modelPickerOverlay").wait_for(state="visible")
        http_cols = frame.locator("#pickerList .picker-col").evaluate_all(
            "els => els.map(e => e.dataset.pickerCol)"
        )
        assert http_cols == ["image", "video", "audio"], http_cols
        http_img = frame.locator(
            "#pickerList [data-picker-col='image'] .picker-model-label"
        ).evaluate_all("els => els.map(e => e.textContent.trim())")
        http_vid = frame.locator(
            "#pickerList [data-picker-col='video'] .picker-model-label"
        ).evaluate_all("els => els.map(e => e.textContent.trim())")
        http_aud = frame.locator(
            "#pickerList [data-picker-col='audio'] .picker-model-label"
        ).evaluate_all("els => els.map(e => e.textContent.trim())")
        assert http_img == ["Imagen 4.0 Pro", "Imagen 3.0"], http_img
        assert http_vid == ["Veo 3.0 Fast", "Veo 2.0"], http_vid
        assert http_aud == ["Text-to-Speech 1 HD", "Whisper v1"], http_aud
        frame.locator(
            "#pickerList [data-picker-col='audio'] .picker-row[data-model-id='tts-1-hd']"
        ).click()
        frame.locator("#modelPickerOverlay button[onclick='applyModelPicker()']").click()
        frame.locator("#modelPickerOverlay").wait_for(state="hidden")
        frame.locator("#tabBtnAudio").click()
        assert frame.locator("#audioModelBlock").is_visible()
        audio_vals = frame.locator("#audioModelList .model-row input").evaluate_all(
            "els => els.map(e => e.value)"
        )
        assert audio_vals == ["tts-1-hd"], audio_vals
        with expect_providers_put(page) as saved:
            settings_save_button(page, frame).click()
        assert saved.value.status == 200
        stored_all = read_stored_providers(page, base)
        audio_provider = next(
            p for p in stored_all.values() if p.get("name") == "AudioCapableAPI"
        )
        assert audio_provider["audio_models"] == ["tts-1-hd"]
        assert errors == []


def test_qin739_jimeng_catalog_picker_audio_and_confirmed_dynamic_unlocked_columns(
    monkeypatch, tmp_path
):
    """QIN-739：即梦 CLI 目录含音频与官方全称；确认后模型列表按实际分类动态分列、全部可删且无锁定。"""
    from gw.core import cli_runtime

    monkeypatch.setattr(
        cli_runtime,
        "jimeng_discover_models",
        lambda endpoint="/api/providers/fetch-models": {
            "image_models": [
                "seedream-5.5",
                "seedream-5.0-pro",
                "seedream-5.0-flash",
                "seedream-5.0-lite",
            ],
            "video_models": [
                "seedance-2.6",
                "seedance-2.6-flash",
                "seedance-2.5",
                "seedance-2.0-vip",
            ],
            "audio_models": ["seed-tts-3.0", "minimax-speech-2.8", "audio-labs-v4"],
            "chat_models": [],
            "model_names": {
                "seedream-5.5": "Seedream 5.5",
                "seedream-5.0-pro": "Seedream 5.0 Pro",
                "seedance-2.6": "即梦 Seedance 2.6",
                "seed-tts-3.0": "Seed TTS 3.0",
                "audio-labs-v4": "音频模型 Labs V4",
            },
            "model_names_by_kind": {
                "image": {
                    "seedream-5.5": "Seedream 5.5",
                    "seedream-5.0-pro": "Seedream 5.0 Pro",
                    "seedream-5.0-flash": "Seedream 5.0 Flash",
                    "seedream-5.0-lite": "Seedream 5.0 Lite",
                },
                "video": {
                    "seedance-2.6": "即梦 Seedance 2.6",
                    "seedance-2.6-flash": "即梦 Seedance 2.6 Flash",
                    "seedance-2.5": "即梦 Seedance 2.5",
                    "seedance-2.0-vip": "即梦 Seedance 2.0 VIP",
                },
                "audio": {
                    "seed-tts-3.0": "Seed TTS 3.0",
                    "minimax-speech-2.8": "MiniMax Speech 2.8",
                    "audio-labs-v4": "音频模型 Labs V4",
                },
                "chat": {},
            },
            "model_descriptions": {
                "seedream-5.5": "SOTA，全新模型，提升真实感、复杂图文场景能力、编辑能力",
                "seedream-5.0-pro": "商业设计、影视、高密度图文等场景效果全面提升",
                "seedance-2.6": "全新强大的全能模型",
                "seedance-2.5": "最强模型，支持 50个参考，新增视频编辑、超长生成",
            },
            "model_descriptions_by_kind": {
                "image": {
                    "seedream-5.5": "SOTA，全新模型，提升真实感、复杂图文场景能力、编辑能力",
                    "seedream-5.0-pro": "商业设计、影视、高密度图文等场景效果全面提升",
                },
                "video": {
                    "seedance-2.6": "全新强大的全能模型",
                    "seedance-2.5": "最强模型，支持 50个参考，新增视频编辑、超长生成",
                },
                "audio": {},
                "chat": {},
            },
            "source": "cli_catalog",
        },
    )

    with settings_browser(monkeypatch, tmp_path) as (page, base, errors, writes):
        frame = open_settings(page, base, ENTRIES[0])
        add_jimeng_page(frame)
        # 1) 拉取浮层：图像 / 视频 / 音频 3 列（无 LLM 列），官方全称原样展示，含音频模型。
        frame.locator("#fetchModelsBtn").click()
        frame.locator("#modelPickerOverlay").wait_for(state="visible")
        picker_cols = frame.locator("#pickerList .picker-col").evaluate_all(
            "els => els.map(e => e.dataset.pickerCol)"
        )
        assert picker_cols == ["image", "video", "audio"], picker_cols
        img_labels = frame.locator(
            "#pickerList [data-picker-col='image'] .picker-model-label"
        ).evaluate_all("els => els.map(e => e.textContent.trim())")
        aud_labels = frame.locator(
            "#pickerList [data-picker-col='audio'] .picker-model-label"
        ).evaluate_all("els => els.map(e => e.textContent.trim())")
        assert img_labels[0] == "Seedream 5.5", img_labels
        assert "Seedream 5.0 Pro" in img_labels, img_labels
        assert "音频模型 Labs V4" in aud_labels, aud_labels
        # 模型名称下方展示官方中文介绍（而非内部模型 ID）；无介绍的音频行不显示原始 ID。
        img_first_desc = frame.locator(
            "#pickerList [data-picker-col='image'] .picker-row[data-model-id='seedream-5.5'] .picker-model-desc"
        ).text_content()
        assert (
            img_first_desc.strip()
            == "SOTA，全新模型，提升真实感、复杂图文场景能力、编辑能力"
        )
        video_first_desc = frame.locator(
            "#pickerList [data-picker-col='video'] .picker-row[data-model-id='seedance-2.6'] .picker-model-desc"
        ).text_content()
        assert video_first_desc.strip() == "全新强大的全能模型"
        assert (
            frame.locator(
                "#pickerList [data-picker-col='audio'] .picker-model-id, "
                "#pickerList [data-picker-col='audio'] .picker-model-desc"
            ).count()
            == 0
        )
        # 全选图像与视频分类，勾选音频模型并确认应用。
        frame.locator("#pickerList [data-picker-select-all='image']").click()
        frame.locator("#pickerList [data-picker-select-all='video']").click()
        frame.locator(
            "#pickerList [data-picker-col='audio'] .picker-row[data-model-id='seed-tts-3.0']"
        ).click()
        frame.locator("#modelPickerOverlay button[onclick='applyModelPicker()']").click()
        frame.locator("#modelPickerOverlay").wait_for(state="hidden")
        # 2) 确认后模型区：对齐 QIN-741 能力 Tab（#modelKindTabs），音频模型 Tab 可见且数量正确，全部可删无锁定。
        metrics = frame.locator("#modelKindTabs").evaluate(
            """() => {
                const tabs = document.getElementById('modelKindTabs');
                const editor = document.getElementById('providerEditor');
                const list = document.querySelector('#imageModelBlock .model-list');
                const audioTab = document.getElementById('tabBtnAudio');
                return {
                    tabsVisible: Boolean(tabs && !tabs.hidden),
                    audioTabVisible: Boolean(audioTab && !audioTab.hidden),
                    imageCount: document.getElementById('tabCountImage')?.textContent?.trim(),
                    videoCount: document.getElementById('tabCountVideo')?.textContent?.trim(),
                    audioCount: document.getElementById('tabCountAudio')?.textContent?.trim(),
                    chatCount: document.getElementById('tabCountChat')?.textContent?.trim(),
                    locked: editor.querySelectorAll('.is-locked').length,
                    readonly: editor.querySelectorAll('.model-row input[readonly]').length,
                    disabledButtons: editor.querySelectorAll('.model-row button[disabled]').length,
                    listOverflowY: list ? getComputedStyle(list).overflowY : '',
                };
            }"""
        )
        assert metrics["tabsVisible"] is True, metrics
        assert metrics["audioTabVisible"] is True, metrics
        assert metrics["audioCount"] == "1", metrics
        assert metrics["chatCount"] == "0", metrics
        assert metrics["locked"] == 0 and metrics["readonly"] == 0, metrics
        assert metrics["disabledButtons"] == 0, metrics
        assert metrics["listOverflowY"] in {"auto", "scroll"}, metrics
        frame.locator("#tabBtnAudio").click()
        audio_vals = frame.locator("#audioModelList .model-row input").evaluate_all(
            "els => els.map(e => e.value)"
        )
        assert audio_vals == ["seed-tts-3.0"], audio_vals
        # 3) 删光音频模型后音频计数归 0，删除结果可保存持久化。
        for _ in range(len(audio_vals)):
            frame.locator("#audioModelList .model-row button").first.click()
        assert frame.locator("#tabCountAudio").inner_text().strip() == "0"
        with expect_providers_put(page) as saved:
            settings_save_button(page, frame).click()
        assert saved.value.status == 200
        stored = read_stored_providers(page, base)["jimeng"]
        assert stored["audio_models"] == []
        assert errors == []


def test_qin739_picker_category_select_all_toggles(monkeypatch, tmp_path):
    """QIN-739：模型选择浮层每个分类标题右侧提供全选框，支持全选/取消全选/半选态。"""
    from gw.core import cli_runtime

    monkeypatch.setattr(
        cli_runtime,
        "jimeng_discover_models",
        lambda endpoint="/api/providers/fetch-models": {
            "image_models": ["seedream-5.5", "seedream-5.0-pro"],
            "video_models": ["seedance-2.6", "seedance-2.5"],
            "audio_models": ["seed-tts-3.0"],
            "chat_models": [],
            "model_names": {
                "seedream-5.5": "Seedream 5.5",
                "seedream-5.0-pro": "Seedream 5.0 Pro",
                "seedance-2.6": "即梦 Seedance 2.6",
                "seedance-2.5": "即梦 Seedance 2.5",
                "seed-tts-3.0": "Seed TTS 3.0",
            },
            "model_names_by_kind": {
                "image": {
                    "seedream-5.5": "Seedream 5.5",
                    "seedream-5.0-pro": "Seedream 5.0 Pro",
                },
                "video": {
                    "seedance-2.6": "即梦 Seedance 2.6",
                    "seedance-2.5": "即梦 Seedance 2.5",
                },
                "audio": {"seed-tts-3.0": "Seed TTS 3.0"},
                "chat": {},
            },
            "source": "cli_catalog",
        },
    )

    with settings_browser(monkeypatch, tmp_path) as (page, base, errors, writes):
        frame = open_settings(page, base, ENTRIES[0])
        add_jimeng_page(frame)
        frame.locator("#fetchModelsBtn").click()
        frame.locator("#modelPickerOverlay").wait_for(state="visible")

        def image_pressed():
            return frame.locator(
                "#pickerList [data-picker-col='image'] .picker-row"
            ).evaluate_all("els => els.map(e => e.getAttribute('aria-pressed'))")

        select_all = frame.locator(
            "#pickerList [data-picker-select-all='image']"
        )
        assert select_all.count() == 1
        assert select_all.get_attribute("aria-checked") == "false"
        # 全选图像分类：所有图像行被选中，标题计数与底部汇总同步更新。
        select_all.click()
        assert image_pressed() == ["true", "true"]
        assert frame.locator(
            "#pickerList [data-picker-select-all='image']"
        ).get_attribute("aria-checked") == "true"
        assert frame.locator(
            "#pickerList [data-picker-col='image'] .picker-col-count"
        ).inner_text() == "2/2"
        assert frame.locator("#sumImage").inner_text() == "图像 2"
        # 再次点击取消全选。
        frame.locator("#pickerList [data-picker-select-all='image']").click()
        assert image_pressed() == ["false", "false"]
        assert frame.locator(
            "#pickerList [data-picker-col='image'] .picker-col-count"
        ).inner_text() == "0/2"
        # 单选一行后全选框呈半选态（aria-checked=mixed），再点全选补齐该分类。
        frame.locator(
            "#pickerList [data-picker-col='image'] .picker-row"
        ).first.click()
        assert image_pressed() == ["true", "false"]
        assert frame.locator(
            "#pickerList [data-picker-select-all='image']"
        ).get_attribute("aria-checked") == "mixed"
        frame.locator("#pickerList [data-picker-select-all='image']").click()
        assert image_pressed() == ["true", "true"]
        assert frame.locator(
            "#pickerList [data-picker-select-all='image']"
        ).get_attribute("aria-checked") == "true"
        assert errors == []


def test_qin745_preset_wizard_creates_and_switches_providers(monkeypatch, tmp_path):
    """QIN-745 AC1：预设模板向导列出 8 个服务商，支持预填创建、草稿不自动保存与已存在平台直接跳转。"""
    with settings_browser(monkeypatch, tmp_path) as (page, base, errors, writes):
        frame = open_settings(page, base, ENTRIES[0])
        frame.locator("#openPresetPickerBtn").click()
        frame.locator("#providerPresetOverlay").wait_for(state="visible")
        assert frame.locator("#providerPresetGrid .preset-card").count() == 8

        # 选择 OpenRouter 预设：预填名称/地址/协议，且不自动保存
        frame.locator("#providerPresetGrid [data-preset-key='openrouter']").click()
        frame.locator("#providerPresetOverlay").wait_for(state="hidden")
        assert frame.locator("#nameInput").input_value() == "OpenRouter"
        assert frame.locator("#baseInput").input_value() == "https://openrouter.ai/api/v1"
        assert frame.locator("#protocolInput").input_value() == "openai"
        assert writes == [], "套用预设模板草稿不得自动保存"

        # 保存后切到 New API 预设，校验图片与视频适配默认值
        with page.expect_response(
            lambda r: r.request.method == "PUT" and "/api/providers" in r.url
        ) as saved:
            settings_save_button(page, frame).click()
        assert saved.value.status == 200

        frame.locator("#openPresetPickerBtn").click()
        frame.locator("#providerPresetOverlay").wait_for(state="visible")
        frame.locator("#providerPresetGrid [data-preset-key='newapi']").click()
        frame.locator("#providerPresetOverlay").wait_for(state="hidden")
        assert frame.locator("#imageRequestModeInput").input_value() == "newapi-sync-image"
        assert frame.locator("#videoProtocolInput").input_value() == "newapi_video"

        # 保存后创建 ModelScope，再从预设选择 ModelScope 应跳转而不重复创建
        with page.expect_response(
            lambda r: r.request.method == "PUT" and "/api/providers" in r.url
        ) as saved_newapi:
            settings_save_button(page, frame).click()
        assert saved_newapi.value.status == 200

        frame.locator("#openPresetPickerBtn").click()
        frame.locator("#providerPresetGrid [data-preset-key='modelscope']").click()
        with page.expect_response(
            lambda r: r.request.method == "PUT" and "/api/providers" in r.url
        ) as saved_ms:
            settings_save_button(page, frame).click()
        assert saved_ms.value.status == 200
        count_before = frame.locator("#providerList .provider-card").count()

        frame.locator("#providerList .provider-card").first.click()
        frame.locator("#openPresetPickerBtn").click()
        frame.locator("#providerPresetGrid [data-preset-key='modelscope']").click()
        assert frame.locator("#idInput").input_value() == "modelscope"
        assert frame.locator("#providerList .provider-card").count() == count_before
        assert errors == []


def test_qin745_probe_feedback_and_sidebar_status_dots(monkeypatch, tmp_path):
    """QIN-745 AC2：验证地址/探测结果回显侧栏状态圆点与快捷进入模型选择；LibTV 路径探测同步回显侧栏。"""
    with settings_browser(monkeypatch, tmp_path, populated=True) as (
        page,
        base,
        errors,
        writes,
    ):
        probe_ok = True

        def handle_probe(route):
            if probe_ok:
                route.fulfill(
                    status=200,
                    content_type="application/json",
                    body=json.dumps(
                        {
                            "ok": True,
                            "message": "目录连接成功",
                            "all": ["gpt-4.1", "gpt-image-1"],
                            "image_models": ["gpt-image-1"],
                            "chat_models": ["gpt-4.1"],
                            "video_models": [],
                            "audio_models": [],
                        }
                    ),
                )
            else:
                route.fulfill(
                    status=200,
                    content_type="application/json",
                    body=json.dumps({"ok": False, "message": "鉴权失败"}),
                )

        page.route("**/api/providers/test-connection", handle_probe)
        page.route(
            "**/api/cli/discovery/libtv",
            lambda route: route.fulfill(
                status=200,
                content_type="application/json",
                body=json.dumps({"installed": True, "path": "/usr/local/bin/libtv"}),
            ),
        )

        page.goto(base + ENTRIES[0], wait_until="networkidle")
        frame = page
        frame.locator("#providerList .provider-card").first.wait_for(state="visible")
        frame.locator("#testUrlBtn").click()
        frame.locator("#verifyResult .verify-summary-card").wait_for(state="visible")
        assert frame.locator("#providerList .provider-card.is-probe-ok").count() == 1
        quick_btn = frame.locator("#verifyResult button[onclick='openModelPicker()']")
        assert quick_btn.is_visible()
        quick_btn.click()
        frame.locator("#modelPickerOverlay").wait_for(state="visible")
        frame.locator("#modelPickerOverlay [data-picker-close]").first.click()
        frame.locator("#modelPickerOverlay").wait_for(state="hidden")

        # 探测失败 -> 侧栏状态切换为 is-probe-error
        probe_ok = False
        frame.locator("#testUrlBtn").click()
        frame.locator("#verifyResult .verify-error").wait_for(state="visible")
        assert frame.locator("#providerList .provider-card.is-probe-error").count() == 1

        # LibTV CLI 路径探测 -> 侧栏 LibTV 卡片状态变为 is-probe-ok
        frame.locator("#cliProviderList [data-special-panel='libtv']").click()
        frame.locator("#libtvSpecialPanel").wait_for(state="visible")
        frame.locator("#libtvSpecialPanel button[onclick='discoverLibtv()']").click()
        frame.locator(
            "#cliProviderList [data-special-panel='libtv'].is-probe-ok"
        ).wait_for(state="visible")
        assert "已发现路径" in frame.locator(
            "#cliProviderList [data-special-panel='libtv'] .provider-meta"
        ).inner_text()
        assert errors == []


def test_qin745_model_search_batch_delete_and_default_routing(monkeypatch, tmp_path):
    """QIN-745 AC3：模型 Tab 支持关键字搜索、勾选批量删除与「设为默认」置顶持久化。"""
    with settings_browser(monkeypatch, tmp_path, populated=True) as (
        page,
        base,
        errors,
        writes,
    ):
        page.goto(base + ENTRIES[0], wait_until="networkidle")
        frame = page
        frame.locator("#providerList .provider-card").first.wait_for(state="visible")
        frame.locator("#tabBtnImage").click()
        # 填充 3 个生图模型并保存
        for model_id in ("img-alpha", "img-beta", "img-gamma"):
            frame.locator(
                "#imageModelBlock button[onclick=\"addModel('image')\"]"
            ).click()
            frame.locator("#imageModelList .model-row").last.locator("input").fill(
                model_id
            )
        with page.expect_response(
            lambda r: r.request.method == "PUT" and "/api/providers" in r.url
        ) as saved_init:
            settings_save_button(page, frame).click()
        assert saved_init.value.status == 200

        # 验证第 0 行有默认标记，将 img-gamma 设为默认后置顶
        assert frame.locator(
            "#imageModelList .model-row[data-model-index='0'] [data-model-default='true']"
        ).is_visible()
        gamma_row = frame.locator("#imageModelList .model-row").filter(
            has=frame.locator("input[value='img-gamma']")
        )
        gamma_row.locator(".model-set-default-btn").click()
        assert (
            frame.locator("#imageModelList .model-row")
            .first.locator("input")
            .input_value()
            == "img-gamma"
        )

        # 搜索过滤仅展示匹配行
        search_input = frame.locator("[data-model-search='image']")
        search_input.fill("beta")
        assert frame.locator("#imageModelList .model-row").count() == 1
        assert (
            frame.locator("#imageModelList .model-row input").input_value() == "img-beta"
        )
        search_input.fill("")

        # 回归护栏：勾选靠后的模型后单行删除前置模型，勾选态须跟随原模型前移，批量删除不得误删相邻项
        frame.locator(
            "#imageModelBlock button[onclick=\"addModel('image')\"]"
        ).click()
        frame.locator("#imageModelList .model-row").last.locator("input").fill(
            "img-delta"
        )
        # 当前顺序：["img-gamma", "img-alpha", "img-beta", "img-delta"]
        beta_row = frame.locator("#imageModelList .model-row").filter(
            has=frame.locator("input[value='img-beta']")
        )
        beta_row.locator(".model-row-check-btn").click()
        assert beta_row.locator(".model-row-check-btn").get_attribute("aria-checked") == "true"

        alpha_row = frame.locator("#imageModelList .model-row").filter(
            has=frame.locator("input[value='img-alpha']")
        )
        alpha_row.locator("button").click()

        # 删除 img-alpha 后顺序变为 ["img-gamma", "img-beta", "img-delta"]，勾选态仍应绑定 img-beta
        beta_row_after = frame.locator("#imageModelList .model-row").filter(
            has=frame.locator("input[value='img-beta']")
        )
        delta_row_after = frame.locator("#imageModelList .model-row").filter(
            has=frame.locator("input[value='img-delta']")
        )
        assert beta_row_after.locator(".model-row-check-btn").get_attribute("aria-checked") == "true"
        assert delta_row_after.locator(".model-row-check-btn").get_attribute("aria-checked") == "false"

        batch_btn = frame.locator("[data-model-batch-delete='image']")
        assert not batch_btn.is_disabled()
        batch_btn.click()

        vals_mid = frame.locator("#imageModelList .model-row input").evaluate_all(
            "els => els.map(e => e.value)"
        )
        assert "img-beta" not in vals_mid, vals_mid
        assert "img-delta" in vals_mid, f"批量删除误删了未勾选的 img-delta: {vals_mid}"

        # 再勾选并批量删除 img-delta，仅保留 img-gamma 并保存
        frame.locator("#imageModelList .model-row").filter(
            has=frame.locator("input[value='img-delta']")
        ).locator(".model-row-check-btn").click()
        assert not batch_btn.is_disabled()
        batch_btn.click()

        with page.expect_response(
            lambda r: r.request.method == "PUT" and "/api/providers" in r.url
        ) as saved_after:
            settings_save_button(page, frame).click()
        assert saved_after.value.status == 200

        # 刷新后 img-gamma 仍持久化在首位
        page.goto(base + ENTRIES[0], wait_until="networkidle")
        frame = page
        frame.locator("#providerList .provider-card").first.wait_for(state="visible")
        frame.locator("#tabBtnImage").click()
        vals = frame.locator("#imageModelList .model-row input").evaluate_all(
            "els => els.map(e => e.value)"
        )
        assert vals[0] == "img-gamma", vals
        assert "img-alpha" not in vals and "img-beta" not in vals
        assert errors == []


def test_qin745_advanced_protocol_options_validate_and_persist(monkeypatch, tmp_path):
    """QIN-745 AC4：高级选项默认折叠，支持编辑路由与自定义端点校验、持久化及刷新回显。"""
    with settings_browser(monkeypatch, tmp_path, populated=True) as (
        page,
        base,
        errors,
        writes,
    ):
        page.goto(base + ENTRIES[0], wait_until="networkidle")
        frame = page
        frame.locator("#providerList .provider-card").first.wait_for(state="visible")
        adv = frame.locator("#advancedProtocolSection")
        adv.wait_for(state="visible")
        assert adv.evaluate("el => el.open") is False
        assert not frame.locator("#advancedConfigBadge").is_visible()

        # 展开高级选项，输入非法路径应拦截保存
        adv.locator("summary").click()
        frame.locator("#imageEditRouteGroup [data-edit-route='chat']").click()
        frame.locator("#imageGenEndpointInput").fill("no-leading-slash")
        baseline = len(writes)
        settings_save_button(page, frame).click()
        frame.locator("#imageGenEndpointError").wait_for(state="visible")
        assert (
            frame.locator("#imageGenEndpointInput").get_attribute("aria-invalid")
            == "true"
        )
        assert len(writes) == baseline, "非法自定义端点路径不得提交 PUT"

        # 修正为合法路径后保存并刷新回显
        frame.locator("#imageGenEndpointInput").fill("/v1/custom/images")
        frame.locator("#imageEditEndpointInput").fill("/v1/custom/edits")
        assert frame.locator("#advancedConfigBadge").is_visible()
        with page.expect_response(
            lambda r: r.request.method == "PUT" and "/api/providers" in r.url
        ) as saved:
            settings_save_button(page, frame).click()
        assert saved.value.status == 200

        page.goto(base + ENTRIES[0], wait_until="networkidle")
        frame = page
        frame.locator("#providerList .provider-card").first.wait_for(state="visible")
        assert frame.locator("#advancedConfigBadge").is_visible()
        frame.locator("#advancedProtocolSection summary").click()
        assert (
            frame.locator("#imageEditRouteGroup [data-edit-route='chat']").get_attribute(
                "aria-checked"
            )
            == "true"
        )
        assert (
            frame.locator("#imageGenEndpointInput").input_value()
            == "/v1/custom/images"
        )
        assert (
            frame.locator("#imageEditEndpointInput").input_value() == "/v1/custom/edits"
        )

        # CLI 平台自动隐藏高级选项
        add_jimeng_page(frame)
        assert not frame.locator("#advancedProtocolSection").is_visible()
        assert errors == []


def test_qin745_phase2_four_widths_both_themes(monkeypatch, tmp_path):
    """QIN-745 AC5：Phase 2 新增交互面在 4 宽度（724/900/1440/1920）× 双主题下无横向溢出且控件在视口内。"""
    with settings_browser(monkeypatch, tmp_path, populated=True) as (
        page,
        base,
        errors,
        writes,
    ):
        page.goto(base + ENTRIES[0], wait_until="networkidle")
        frame = page
        frame.locator("#providerList .provider-card").first.wait_for(state="visible")
        frame.locator("#tabBtnImage").click()

        # 填充 2 个模型并保存，确保 .model-manage-bar 处于可见态
        for model_id in ("img-layout-1", "img-layout-2"):
            frame.locator(
                "#imageModelBlock button[onclick=\"addModel('image')\"]"
            ).click()
            frame.locator("#imageModelList .model-row").last.locator("input").fill(
                model_id
            )
        with page.expect_response(
            lambda r: r.request.method == "PUT" and "/api/providers" in r.url
        ) as saved_layout:
            settings_save_button(page, frame).click()
        assert saved_layout.value.status == 200
        frame.locator("[data-model-manage-bar='image']").wait_for(state="visible")

        # 展开高级选项区
        adv = frame.locator("#advancedProtocolSection")
        adv.wait_for(state="visible")
        if not adv.evaluate("el => el.open"):
            adv.locator("summary").click()
        assert adv.evaluate("el => el.open") is True

        for width in (724, 900, 1440, 1920):
            page.set_viewport_size({"width": width, "height": 1000})
            for theme in ("dark", "light"):
                page.evaluate("theme => window.StudioTheme.set(theme)", theme)
                frame.locator(f"html[data-theme='{theme}']").wait_for(state="attached")

                main_metrics = frame.locator("body").evaluate(
                    """() => {
                        const selectors = [
                            '.sidebar-add-actions',
                            '#openPresetPickerBtn',
                            '#advancedProtocolSection',
                            '#imageEditRouteGroup',
                            '#imageGenEndpointInput',
                            '#imageEditEndpointInput',
                            "[data-model-manage-bar='image']",
                        ];
                        return {
                            theme: document.documentElement.dataset.theme,
                            fits: document.documentElement.scrollWidth <= innerWidth + 1,
                            viewportWidth: innerWidth,
                            controls: selectors.map(sel => {
                                const el = document.querySelector(sel);
                                if (!el) return { sel, visible: false, width: 0, left: -99, right: 99999 };
                                const r = el.getBoundingClientRect();
                                const s = getComputedStyle(el);
                                return {
                                    sel,
                                    visible: r.height > 0 && r.width > 0 && s.visibility === 'visible',
                                    width: r.width,
                                    left: r.left,
                                    right: r.right,
                                };
                            }),
                        };
                    }"""
                )
                assert main_metrics["theme"] == theme, main_metrics
                assert main_metrics["fits"], f"width={width} theme={theme} overflow: {main_metrics}"
                assert all(
                    c["visible"]
                    and c["left"] >= -1
                    and c["right"] <= main_metrics["viewportWidth"] + 1
                    for c in main_metrics["controls"]
                ), f"width={width} theme={theme} main controls out of bounds: {main_metrics}"

                # 打开 8 卡片预设模板浮层并校验无溢出且浮层与卡片在视口内
                frame.locator("#openPresetPickerBtn").click()
                frame.locator("#providerPresetOverlay").wait_for(state="visible")
                overlay_metrics = frame.locator("body").evaluate(
                    """() => {
                        const modal = document.querySelector('#providerPresetOverlay .preset-picker-modal');
                        const cards = [...document.querySelectorAll('#providerPresetGrid .preset-card')];
                        const mr = modal ? modal.getBoundingClientRect() : null;
                        return {
                            fits: document.documentElement.scrollWidth <= innerWidth + 1,
                            viewportWidth: innerWidth,
                            modalOk: Boolean(mr && mr.width > 0 && mr.height > 0 && mr.left >= -1 && mr.right <= innerWidth + 1),
                            cardCount: cards.length,
                            cardsOk: cards.length === 8 && cards.every(el => {
                                const r = el.getBoundingClientRect();
                                return r.width > 0 && r.height > 0 && r.left >= -1 && r.right <= innerWidth + 1;
                            }),
                        };
                    }"""
                )
                assert overlay_metrics["fits"], f"width={width} theme={theme} preset overflow: {overlay_metrics}"
                assert overlay_metrics["modalOk"], f"width={width} theme={theme} modal bounds: {overlay_metrics}"
                assert overlay_metrics["cardsOk"], f"width={width} theme={theme} card bounds: {overlay_metrics}"
                frame.locator("#providerPresetOverlay [data-picker-close]").first.click()
                frame.locator("#providerPresetOverlay").wait_for(state="hidden")

        # 切换到另一 HTTP 平台时，高级选项应恢复默认折叠态
        frame.locator("button[onclick='addProvider()']").click()
        assert frame.locator("#advancedProtocolSection").evaluate("el => el.open") is False
        assert errors == []


def test_qin825_libtv_panel_profiles_readonly_and_four_widths_themes(monkeypatch, tmp_path):
    """QIN-825：LibTV 面板多账户档案、default 只读边界、模型目录与四宽双主题几何验收。"""
    state = {
        "version": 0,
        "default_profile_id": "default",
        "profiles": [
            {
                "profile_id": "default",
                "label": "默认账户",
                "kind": "default",
                "status": "active",
                "is_default": True,
                "created_at": "2026-12-28T00:00:00Z",
                "updated_at": "2026-12-28T00:00:00Z",
                "last_status": "logged_out",
                "last_checked_at": None,
                "masked_account": None,
            }
        ],
    }

    def fulfill_json(route, payload, status_code=200):
        route.fulfill(
            status=status_code,
            content_type="application/json",
            body=json.dumps(payload, ensure_ascii=False),
        )

    def handle_profiles(route):
        if route.request.method == "GET":
            return fulfill_json(route, {**state, "warnings": []})
        if route.request.method == "POST":
            body = json.loads(route.request.post_data or "{}")
            new_item = {
                "profile_id": "p_e2e0001",
                "label": body.get("label", "工作号"),
                "kind": "managed",
                "status": "active",
                "is_default": False,
                "created_at": "2026-12-28T00:01:00Z",
                "updated_at": "2026-12-28T00:01:00Z",
                "last_status": "logged_out",
                "last_checked_at": None,
                "masked_account": None,
            }
            state["version"] += 1
            state["profiles"].append(new_item)
            return fulfill_json(
                route,
                {
                    "version": state["version"],
                    "default_profile_id": state["default_profile_id"],
                    "profile": new_item,
                    "profiles": state["profiles"],
                },
                status_code=201,
            )
        return fulfill_json(route, {"detail": {"code": "UNEXPECTED"}}, status_code=400)

    def handle_status(route):
        pid = "p_e2e0001" if "p_e2e0001" in route.request.url else "default"
        return fulfill_json(
            route,
            {
                "provider": "libtv",
                "profile_id": pid,
                "default_profile_id": state["default_profile_id"],
                "platform": "win32/amd64",
                "supported": True,
                "target_version": "1.2.2",
                "read_only": pid == "default",
                "executable_kind": "path",
                "installed": True,
                "version": "1.2.2",
                "upgrade_available": False,
                "logged_in": False,
                "token_source": None,
                "masked_account": None,
                "state": "ready_logged_out",
                "install": {"state": "idle", "message": "尚未安装", "supported": True},
                "login": {"state": "idle", "running": False, "message": ""},
            },
        )

    def handle_install(route):
        return fulfill_json(
            route,
            {
                "state": "idle",
                "message": "尚未安装",
                "supported": True,
                "installed": True,
                "upgrade_available": False,
                "target_version": "1.2.2",
                "platform": "win32/amd64",
                "expected_size": 22729102,
                "expected_sha256": "502d2f7d0c7ed37ae010d2e8e26175c371e70dc0b344a17fd277e2e3c79f8335",
                "install_dir_label": "cli_tools/libtv/1.2.2",
            },
        )

    with settings_browser(monkeypatch, tmp_path) as (page, base, errors, _writes):
        page.route("**/api/cli/libtv/profiles", handle_profiles)
        page.route("**/api/cli/libtv/status*", handle_status)
        page.route("**/api/cli/libtv/install", handle_install)
        page.route(
            "**/api/cli/libtv/models*",
            lambda route: fulfill_json(
                route, [{"key": "vid-e2e-1", "name": "E2E 视频模型", "type": "video"}]
            ),
        )
        page.goto(base + ENTRIES[0], wait_until="networkidle")
        page.locator("#cliProviderList [data-special-panel='libtv']").click()
        page.locator("#libtvSpecialPanel").wait_for(state="visible")
        page.locator("#libtvProfileList [data-libtv-profile-id='default']").wait_for(
            state="visible"
        )
        assert page.locator("#libtvDefaultReadonlyHint").is_visible()
        assert page.locator("#libtvManagedAuthControls").is_hidden()

        # 查看安装计划与创建托管档案
        page.locator("#libtvInstallPlanBtn").click()
        page.locator("#libtvInstallPlanBox").wait_for(state="visible")
        page.locator("#libtvNewProfileLabel").fill("工作号A")
        page.locator("#libtvCreateProfileBtn").click()
        page.locator("#libtvProfileList [data-libtv-profile-id='p_e2e0001']").wait_for(
            state="visible"
        )
        assert page.locator("#libtvDefaultReadonlyHint").is_hidden()
        assert page.locator("#libtvManagedAuthControls").is_visible()

        # 拉取模型目录
        page.locator("#libtvFetchModelsBtn").click()
        page.locator("#libtvModelsList .libtv-model-item").first.wait_for(state="visible")

        # 切回 default 并等待 /status 探测完成后，验证「选中态 + 默认徽标 + 只读禁用」稳定叠加（R2-B1）
        page.locator("#libtvProfileList [data-libtv-profile-id='default']").click()
        page.locator("#libtvDefaultReadonlyHint").wait_for(state="visible")
        page.wait_for_function(
            "() => document.getElementById('libtvEnvStateBadge')?.textContent !== '检测中…'"
        )
        assert page.locator("#libtvRenameProfileBtn").is_disabled()
        assert page.locator("#libtvDeleteProfileBtn").is_disabled()
        assert page.locator("#libtvSetDefaultProfileBtn").is_disabled()

        # 四宽 × 双主题无横向溢出、零裸 select、按钮 >= 28px、对比度 >= 4.5:1、选中态叠加默认徽标、图标 SVG 渲染
        for width in (724, 900, 1440, 1920):
            page.set_viewport_size({"width": width, "height": 1000})
            for theme in ("dark", "light"):
                page.evaluate("theme => window.StudioTheme.set(theme)", theme)
                page.locator(f"html[data-theme='{theme}']").wait_for(state="attached")
                metrics = page.locator("body").evaluate(
                    r"""() => {
                        const parseRgba = (str) => {
                            const m = String(str || '').match(/rgba?\((\d+(?:\.\d+)?),\s*(\d+(?:\.\d+)?),\s*(\d+(?:\.\d+)?)(?:,\s*(\d+(?:\.\d+)?))?\)/);
                            if (!m) return [0, 0, 0, 0];
                            return [Number(m[1]), Number(m[2]), Number(m[3]), m[4] === undefined ? 1 : Number(m[4])];
                        };
                        const blend = (fg, bg) => {
                            const a = fg[3];
                            return [
                                fg[0] * a + bg[0] * (1 - a),
                                fg[1] * a + bg[1] * (1 - a),
                                fg[2] * a + bg[2] * (1 - a),
                                1,
                            ];
                        };
                        const effectiveBg = (el) => {
                            const chain = [];
                            let cur = el;
                            while (cur && cur.nodeType === 1) {
                                const c = parseRgba(getComputedStyle(cur).backgroundColor);
                                if (c[3] > 0) chain.push(c);
                                cur = cur.parentElement;
                            }
                            let acc = document.documentElement.dataset.theme === 'light' ? [245, 244, 240, 1] : [18, 19, 22, 1];
                            for (let i = chain.length - 1; i >= 0; i--) acc = blend(chain[i], acc);
                            return acc;
                        };
                        const lum = ([r, g, b]) => {
                            const f = (v) => {
                                const x = v / 255;
                                return x <= 0.03928 ? x / 12.92 : Math.pow((x + 0.055) / 1.055, 2.4);
                            };
                            return 0.2126 * f(r) + 0.7152 * f(g) + 0.0722 * f(b);
                        };
                        const contrastOf = (el) => {
                            if (!el) return 0;
                            const fg = parseRgba(getComputedStyle(el).color);
                            const bg = effectiveBg(el);
                            const cFg = blend(fg, bg);
                            const l1 = lum(cFg), l2 = lum(bg);
                            return (Math.max(l1, l2) + 0.05) / (Math.min(l1, l2) + 0.05);
                        };
                        const panel = document.getElementById('libtvSpecialPanel');
                        const buttons = [...panel.querySelectorAll('button')].filter(el => el.getClientRects().length);
                        const selCard = panel.querySelector(".libtv-profile-card[aria-pressed='true']");
                        const selName = selCard?.querySelector('.libtv-profile-name');
                        const selDefaultBadge = selCard?.querySelector(".libtv-badge[data-state='ok']");
                        const envVal = panel.querySelector('.libtv-meta-value');
                        const svgs = [...panel.querySelectorAll('svg')].filter(el => el.getClientRects().length);
                        return {
                            theme: document.documentElement.dataset.theme,
                            fits: document.documentElement.scrollWidth <= innerWidth + 1,
                            selectCount: panel.querySelectorAll('select').length,
                            buttonsOk: buttons.length > 0 && buttons.every(el => {
                                const r = el.getBoundingClientRect();
                                return r.width >= 27.5 && r.height >= 27.5;
                            }),
                            selectedPressed: panel.querySelectorAll(".libtv-profile-card[aria-pressed='true']").length,
                            selectedHasDefaultBadge: Boolean(selDefaultBadge && selDefaultBadge.textContent.includes('默认')),
                            selectedNameContrast: Number(contrastOf(selName).toFixed(2)),
                            selectedBadgeContrast: Number(contrastOf(selDefaultBadge).toFixed(2)),
                            envMetaContrast: Number(contrastOf(envVal).toFixed(2)),
                            renderedSvgCount: svgs.length,
                        };
                    }"""
                )
                assert metrics["theme"] == theme, metrics
                assert metrics["fits"], f"width={width} theme={theme} overflow: {metrics}"
                assert metrics["selectCount"] == 0, metrics
                assert metrics["buttonsOk"], f"width={width} theme={theme} btn size: {metrics}"
                assert metrics["selectedPressed"] == 1, metrics
                assert metrics["selectedHasDefaultBadge"], metrics
                assert metrics["selectedNameContrast"] >= 4.5, f"width={width} theme={theme}: {metrics}"
                assert metrics["selectedBadgeContrast"] >= 4.5, f"width={width} theme={theme}: {metrics}"
                assert metrics["envMetaContrast"] >= 4.5, f"width={width} theme={theme}: {metrics}"
                assert metrics["renderedSvgCount"] >= 1, metrics

        # 页面刷新恢复（page.reload() 后仍保留持久化档案列表）
        page.reload(wait_until="networkidle")
        page.locator("#cliProviderList [data-special-panel='libtv']").click()
        page.locator("#libtvSpecialPanel").wait_for(state="visible")
        page.locator("#libtvProfileList [data-libtv-profile-id='p_e2e0001']").wait_for(
            state="visible"
        )
        assert errors == []


def test_qin825_libtv_non_governance_readonly_banner(monkeypatch, tmp_path):
    """QIN-825：非治理权限 403 时前端展示只读提示并禁用变更按钮。"""
    with settings_browser(monkeypatch, tmp_path) as (page, base, errors, _writes):
        page.route(
            "**/api/cli/libtv/*",
            lambda route: route.fulfill(
                status=403,
                content_type="application/json",
                body=json.dumps({"detail": {"code": "FORBIDDEN", "message": "仅治理角色可操作"}}),
            ),
        )
        page.goto(base + ENTRIES[0], wait_until="networkidle")
        page.locator("#cliProviderList [data-special-panel='libtv']").click()
        page.locator("#libtvReadonlyNotice").wait_for(state="visible")
        assert page.locator("#libtvCreateProfileBtn").is_disabled()
        assert page.locator("#libtvInstallPlanBtn").is_disabled()
        assert errors == []


def test_qin825_libtv_async_guards_slow_cancel_out_of_order_and_failure_preserve(
    monkeypatch, tmp_path
):
    """QIN-825：真实浏览器行为验证——代际独立、乱序防串、防重复点击、3s/20s慢提示、取消与失败保留。"""
    profiles_payload = {
        "version": 1,
        "default_profile_id": "default",
        "warnings": [],
        "profiles": [
            {
                "profile_id": "default",
                "label": "默认账户",
                "kind": "default",
                "status": "active",
                "is_default": True,
                "last_status": "logged_out",
                "masked_account": None,
            },
            {
                "profile_id": "p_e2e0001",
                "label": "托管测试号",
                "kind": "managed",
                "status": "active",
                "is_default": False,
                "last_status": "logged_in",
                "masked_account": "138****8000",
            },
        ],
    }
    counters = {"phone_start": 0, "install_post": 0, "cancel_post": 0, "logout_post": 0, "status_get": 0}
    fail_next_models = {"fail": False}
    post_logout_status = {"done_login": False}

    def fulfill_json(route, payload, status_code=200):
        route.fulfill(
            status=status_code,
            content_type="application/json",
            body=json.dumps(payload, ensure_ascii=False),
        )

    with settings_browser(monkeypatch, tmp_path) as (page, base, errors, _writes):
        page.set_default_timeout(5000)
        page.clock.install()
        page.on("dialog", lambda d: d.accept())

        page.route(
            "**/api/cli/libtv/profiles",
            lambda route: fulfill_json(route, profiles_payload),
        )

        def handle_status(route):
            counters["status_get"] += 1
            pid = "p_e2e0001" if "p_e2e0001" in route.request.url else "default"
            login_snap = (
                {"state": "done", "running": False, "message": "当前已登录"}
                if post_logout_status["done_login"]
                else {"state": "idle", "running": False, "message": ""}
            )
            fulfill_json(
                route,
                {
                    "provider": "libtv",
                    "profile_id": pid,
                    "default_profile_id": "default",
                    "platform": "win32/amd64",
                    "supported": True,
                    "target_version": "1.2.2",
                    "read_only": pid == "default",
                    "executable_kind": "none",
                    "installed": False,
                    "version": None,
                    "upgrade_available": False,
                    "logged_in": pid == "p_e2e0001",
                    "token_source": "file" if pid == "p_e2e0001" else None,
                    "masked_account": "138****8000" if pid == "p_e2e0001" else None,
                    "state": "not_installed",
                    "install": {"state": "idle", "message": "尚未安装", "supported": True, "installed": False},
                    "login": login_snap,
                },
            )

        page.route("**/api/cli/libtv/status*", handle_status)

        def handle_install(route):
            if route.request.method == "POST":
                counters["install_post"] += 1
                return fulfill_json(
                    route,
                    {
                        "state": "running",
                        "message": "正在下载官方发行包",
                        "supported": True,
                        "installed": False,
                    },
                )
            return fulfill_json(
                route,
                {
                    "state": "idle",
                    "message": "尚未安装",
                    "supported": True,
                    "installed": False,
                    "target_version": "1.2.2",
                    "platform": "win32/amd64",
                    "expected_size": 22729102,
                    "expected_sha256": "502d2f7d0c7ed37ae010d2e8e26175c371e70dc0b344a17fd277e2e3c79f8335",
                    "install_dir_label": "cli_tools/libtv/1.2.2",
                },
            )

        page.route("**/api/cli/libtv/install", handle_install)

        def handle_phone_start(route):
            counters["phone_start"] += 1
            fulfill_json(
                route,
                {
                    "profile_id": "p_e2e0001",
                    "state": "code_sent",
                    "code_sent": True,
                    "message": "验证码已发送",
                    "running": False,
                },
            )

        page.route("**/api/cli/libtv/login/phone/start", handle_phone_start)
        page.route(
            "**/api/cli/libtv/login/web/start",
            lambda route: fulfill_json(
                route,
                {
                    "profile_id": "p_e2e0001",
                    "job_id": "job_e2e_web",
                    "state": "waiting_browser",
                    "running": True,
                    "oauth_url": "https://www.liblib.art/oauth/authorize?state=e2e",
                    "message": "等待浏览器完成授权",
                },
            ),
        )

        def handle_login_cancel(route):
            counters["cancel_post"] += 1
            fulfill_json(
                route,
                {
                    "profile_id": "p_e2e0001",
                    "state": "cancelled",
                    "running": False,
                    "message": "登录已取消",
                },
            )

        page.route("**/api/cli/libtv/login/cancel", handle_login_cancel)

        def handle_logout(route):
            counters["logout_post"] += 1
            post_logout_status["done_login"] = True
            fulfill_json(
                route,
                {
                    "profile_id": "p_e2e0001",
                    "state": "failed",
                    "error_code": "CLI_LOGOUT_INCOMPLETE",
                    "message": "退出登录未生效，账户仍处于登录状态",
                },
                status_code=503,
            )

        page.route("**/api/cli/libtv/logout", handle_logout)

        # 慢/乱序模型目录控制（不阻塞 Playwright 事件循环，暂存 route 延后释放）
        pending_video_routes = []

        def handle_models(route):
            url = route.request.url
            if fail_next_models["fail"]:
                return fulfill_json(
                    route,
                    {"detail": {"code": "CLI_MODELS_FAILED", "message": "临时网络故障"}},
                    status_code=503,
                )
            if "type=video" in url:
                pending_video_routes.append(route)
                return None
            return fulfill_json(
                route, [{"key": "img-fresh-1", "name": "新图像模型", "type": "image"}]
            )

        page.route("**/api/cli/libtv/models*", handle_models)

        page.goto(base + ENTRIES[0], wait_until="networkidle")
        page.locator("#cliProviderList [data-special-panel='libtv']").click()
        page.locator("#libtvSpecialPanel").wait_for(state="visible")
        page.locator("#libtvProfileList [data-libtv-profile-id='p_e2e0001']").wait_for(
            state="visible"
        )

        # 1. B4：并发调用 loadLibtvStatus 与 loadLibtvProfiles 互不吞响应，徽标不卡在「检测中…」
        page.evaluate("() => { loadLibtvStatus(); loadLibtvProfiles(); }")
        page.wait_for_function(
            "() => document.getElementById('libtvEnvStateBadge')?.textContent !== '检测中…'"
        )
        assert page.locator("#libtvEnvStateBadge").text_content() == "未安装"

        # 2. B3 + 3s/20s 慢提示：发起 video 慢拉取 → 推进时钟 3.1s 与 20.1s 验证两档慢提示 → 切 image 拉取 → 放行旧 video，验证不被旧响应污染
        page.locator("#libtvProfileList [data-libtv-profile-id='p_e2e0001']").click()
        page.locator("#libtvManagedAuthControls").wait_for(state="visible")
        page.locator("#libtvFetchModelsBtn").click()
        page.wait_for_function("() => document.getElementById('libtvFetchModelsBtn')?.disabled === true")
        assert len(pending_video_routes) == 1

        page.clock.run_for(3100)
        assert page.locator("#libtvSlowHint").is_visible()
        assert "请勿重复点击" in (page.locator("#libtvSlowHint").text_content() or "")

        page.clock.run_for(17100)
        assert "如需停止请点击取消" in (page.locator("#libtvSlowHint").text_content() or "")
        page.clock.resume()

        # 切到 image 并拉取，随后放行迟到的旧 video 响应，验证不会被旧响应串写
        page.locator("#libtvModelTypeImageBtn").click()
        page.locator("#libtvFetchModelsBtn").click()
        try:
            fulfill_json(
                pending_video_routes.pop(0),
                [{"key": "vid-stale-999", "name": "旧视频模型", "type": "video"}],
            )
        except Exception:
            pass
        page.wait_for_function(
            "() => (document.getElementById('libtvModelsList')?.textContent || '').includes('img-fresh-1')"
        )
        models_text = page.locator("#libtvModelsList").text_content() or ""
        assert "img-fresh-1" in models_text
        assert "vid-stale-999" not in models_text

        # 3. 失败保留：刷新模型目录返回 503 时，保留此前已渲染的 img-fresh-1
        fail_next_models["fail"] = True
        page.locator("#libtvFetchModelsBtn").click()
        page.wait_for_function(
            "() => (document.getElementById('libtvModelsStatus')?.textContent || '') !== '拉取模型目录中…' && !(document.getElementById('libtvModelsStatus')?.textContent || '').includes('已获取')"
        )
        assert "img-fresh-1" in (page.locator("#libtvModelsList").text_content() or "")

        # 4. B4 防重入：发码与安装按钮双击只发 1 次请求，且取消登录生效
        page.locator("#libtvPhoneInput").fill("13800138000")
        page.evaluate("() => { startLibtvPhoneLogin(); startLibtvPhoneLogin(); }")
        page.locator("#libtvCodeRow").wait_for(state="visible")
        assert counters["phone_start"] == 1

        page.evaluate("() => { window.confirm = () => true; startLibtvInstall('install'); startLibtvInstall('install'); }")
        page.wait_for_function(
            "() => document.getElementById('libtvInstallStateBadge')?.dataset.state === 'running'"
        )
        assert counters["install_post"] == 1

        # 5. OAuth 启动与取消闭环
        page.locator("#libtvWebStartBtn").click()
        page.locator("#libtvOauthLinkBox").wait_for(state="visible")
        page.locator("#libtvLoginCancelBtn").click()
        page.wait_for_function(
            "() => document.getElementById('libtvLoginStateBadge')?.dataset.state === 'cancelled'"
        )
        assert counters["cancel_post"] == 1

        # 6. R2-B4：退登 HTTP 503 state=failed 时保留失败提示，不被随后的 loadLibtvStatus 覆盖为「空闲」或「已登录」
        status_before_logout = counters["status_get"]
        page.evaluate("() => { window.confirm = () => true; }")
        page.locator("#libtvLogoutBtn").click()
        page.wait_for_function(
            "() => document.getElementById('libtvLoginStateBadge')?.dataset.state === 'failed'"
        )
        page.wait_for_function(
            "() => document.getElementById('libtvLogoutBtn')?.disabled === false"
        )
        assert counters["logout_post"] == 1
        assert counters["status_get"] > status_before_logout
        assert page.locator("#libtvLoginStateBadge").get_attribute("data-state") == "failed"
        assert page.locator("#libtvLoginStateBadge").text_content() == "失败"
        login_msg = page.locator("#libtvLoginStatus").text_content() or ""
        assert "退出登录未生效" in login_msg
        assert "尚未发起登录" not in login_msg
        assert "已退出" not in login_msg
        assert errors == []


def test_qin_826_kling_cli_panel_layout_contrast_and_interactions(
    monkeypatch, tmp_path
):
    """QIN-826：可灵 CLI 面板 4 宽 × 2 主题布局、WCAG AA 对比度、手动选区、OAuth 与退登 503 保留态。"""
    with settings_browser(monkeypatch, tmp_path) as (page, base, errors, _writes):
        counters = {"install_post": 0, "login_start": 0, "login_cancel": 0, "logout_post": 0}
        profiles_state = [
            {
                "profile_id": "default",
                "label": "默认账户",
                "kind": "default",
                "region": None,
                "region_mode": "inherit_installed",
                "status": "active",
                "is_default": True,
                "last_status": "logged_out",
                "masked_account": None,
            },
            {
                "profile_id": "p_kling01",
                "label": "中国区测试号",
                "kind": "managed",
                "region": "cn",
                "region_mode": "explicit",
                "status": "active",
                "is_default": False,
                "last_status": "logged_in",
                "masked_account": "u***9",
            },
        ]

        def fulfill_json(route, payload, status_code=200):
            route.fulfill(
                status=status_code,
                content_type="application/json",
                body=json.dumps(payload, ensure_ascii=False),
            )

        page.route(
            "**/api/cli/kling/profiles",
            lambda route: fulfill_json(
                route,
                {
                    "version": 1,
                    "default_profile_id": "default",
                    "profiles": profiles_state,
                    "warnings": [],
                    "managed_profiles_supported": True,
                },
            ),
        )
        page.route(
            "**/api/cli/kling/status*",
            lambda route: fulfill_json(
                route,
                {
                    "provider": "kling",
                    "profile_id": "p_kling01" if "p_kling01" in route.request.url else "default",
                    "env_state": "ready_managed",
                    "cli_source": "managed",
                    "region": "cn",
                    "region_mode": "explicit",
                    "region_ambiguous": False,
                    "version": "0.5.13",
                    "logged_in": "p_kling01" in route.request.url,
                    "login_reason": "ok" if "p_kling01" in route.request.url else "not_logged_in",
                    "masked_account": "u***9" if "p_kling01" in route.request.url else None,
                    "node": {"available": True, "version": "22.24.0", "source": "system", "required": "^18.17.0 || >=20.3.0"},
                    "managed_profiles_supported": True,
                },
            ),
        )

        def handle_install(route):
            if route.request.method == "POST":
                counters["install_post"] += 1
                return fulfill_json(
                    route,
                    {
                        "job_id": "kling_inst_e2e",
                        "region": "cn",
                        "action": "install",
                        "state": "running",
                        "running": True,
                        "message": "正在下载 @klingai/cli-cn@0.5.13",
                    },
                )
            return fulfill_json(
                route,
                {
                    "provider": "kling",
                    "installability": "available",
                    "node": {"available": True, "version": "22.24.0", "source": "system", "required": "^18.17.0 || >=20.3.0", "can_auto_install_node": True},
                    "installed_regions": [],
                    "regions": {
                        "cn": {
                            "region": "cn",
                            "package": "@klingai/cli-cn",
                            "version": "0.5.13",
                            "installed": False,
                            "installed_version": None,
                            "upgrade_available": False,
                            "running": False,
                            "task": {"state": "idle"},
                        },
                        "global": {
                            "region": "global",
                            "package": "@klingai/cli-global",
                            "version": "0.5.13",
                            "installed": False,
                            "installed_version": None,
                            "upgrade_available": False,
                            "running": False,
                            "task": {"state": "idle"},
                        },
                    },
                },
            )

        page.route("**/api/cli/kling/install", handle_install)
        page.route(
            "**/api/cli/kling/login/start",
            lambda route: (
                counters.__setitem__("login_start", counters["login_start"] + 1),
                fulfill_json(
                    route,
                    {
                        "job_id": "kling_login_e2e",
                        "profile_id": "p_kling01",
                        "region": "cn",
                        "state": "starting",
                        "running": True,
                        "oauth_url": None,
                    },
                ),
            )[1],
        )
        page.route(
            "**/api/cli/kling/login/status*",
            lambda route: fulfill_json(
                route,
                {
                    "job_id": "kling_login_e2e",
                    "profile_id": "p_kling01",
                    "region": "cn",
                    "state": "awaiting_auth",
                    "running": True,
                    "oauth_url": "https://klingai.com/auth/authorize?state=e2e",
                    "remote_hint": "远程部署时请通过 SSH 端口转发 127.0.0.1:8787 完成回调。",
                },
            ),
        )
        page.route(
            "**/api/cli/kling/login/cancel",
            lambda route: (
                counters.__setitem__("login_cancel", counters["login_cancel"] + 1),
                fulfill_json(
                    route,
                    {
                        "profile_id": "p_kling01",
                        "job_id": "kling_login_e2e",
                        "canceled": True,
                        "state": "canceled",
                    },
                ),
            )[1],
        )
        page.route(
            "**/api/cli/kling/logout",
            lambda route: (
                counters.__setitem__("logout_post", counters["logout_post"] + 1),
                fulfill_json(
                    route,
                    {"detail": {"code": "CLI_LOGOUT_INCOMPLETE", "message": "退出后复检仍显示已登录"}},
                    status_code=503,
                ),
            )[1],
        )
        page.route(
            "**/api/cli/kling/account*",
            lambda route: fulfill_json(
                route,
                {
                    "provider": "kling",
                    "profile_id": "p_kling01",
                    "region": "cn",
                    "account": {"membership_type": "Pro", "inspiration_balance": 880},
                },
            ),
        )
        page.route(
            "**/api/cli/kling/models*",
            lambda route: fulfill_json(
                route,
                {
                    "provider": "kling",
                    "profile_id": "p_kling01",
                    "region": "cn",
                    "commands": {
                        "text2video": {
                            "models": ["kling-v2-master"],
                            "modes": ["std", "pro"],
                            "aspect_ratios": ["16:9", "9:16"],
                        }
                    },
                },
            ),
        )

        page.goto(base + ENTRIES[0], wait_until="networkidle")
        page.locator("#cliProviderList [data-special-panel='kling']").click()
        page.locator("#klingSpecialPanel").wait_for(state="visible")

        # 1. 手动选区默认不选中
        assert page.locator("#klingInstallRegionCnBtn").get_attribute("aria-pressed") == "false"
        assert page.locator("#klingInstallRegionGlobalBtn").get_attribute("aria-pressed") == "false"
        assert page.locator("#klingDefaultReadonlyHint").is_visible()
        assert not page.locator("#klingManagedAuthControls").is_visible()

        # 2. 选中 cn 区域后解锁确认安装按钮
        page.locator("#klingInstallRegionCnBtn").click()
        assert page.locator("#klingInstallRegionCnBtn").get_attribute("aria-pressed") == "true"
        page.locator("#klingInstallConfirmBtn").wait_for(state="visible")
        assert not page.locator("#klingInstallConfirmBtn").is_disabled()

        # 3. 切换至托管档案 p_kling01：查询余额与模型、发起 OAuth 登录并取消、退登 503 保留状态
        page.locator("#klingProfileList [data-profile-id='p_kling01']").click()
        page.locator("#klingManagedAuthControls").wait_for(state="visible")
        page.locator("#klingFetchAccountBtn").click()
        page.locator("#klingAccountMeta").filter(has_text="880").wait_for()
        page.locator("#klingFetchModelsBtn").click()
        page.locator("#klingModelsList").filter(has_text="kling-v2-master").wait_for()

        page.locator("#klingLoginStartBtn").click()
        page.locator("#klingOauthLinkBox").wait_for(state="visible")
        assert "klingai.com/auth/authorize" in (page.locator("#klingOauthLinkBox").text_content() or "")
        page.locator("#klingLoginCancelBtn").click()
        page.wait_for_function("() => document.getElementById('klingLoginStateBadge')?.textContent === '已取消'")
        assert counters["login_start"] == 1
        assert counters["login_cancel"] == 1

        page.evaluate("() => { window.confirm = () => true; }")
        page.locator("#klingLogoutBtn").click()
        page.wait_for_function("() => (document.getElementById('klingLoginStatus')?.textContent || '').includes('保留当前登录态')")
        assert counters["logout_post"] == 1
        assert page.locator("#klingEnvStateBadge").text_content() == "已登录"

        # 4. 4 宽度 × 2 主题无横向溢出、按钮 >= 28px、WCAG AA 对比度 >= 4.5:1
        for theme in ("dark", "light"):
            page.evaluate(f"() => {{ document.documentElement.dataset.theme = '{theme}'; }}")
            for width in (724, 900, 1440, 1920):
                page.set_viewport_size({"width": width, "height": 900})
                metrics = page.evaluate(
                    r"""() => {
                        const panel = document.getElementById('klingSpecialPanel');
                        const overflow = document.documentElement.scrollWidth - document.documentElement.clientWidth;
                        const btns = [...panel.querySelectorAll('button')].filter(b => b.offsetParent !== null);
                        const minBtnH = btns.length ? Math.min(...btns.map(b => b.getBoundingClientRect().height)) : 0;
                        const parseRgba = (s) => {
                            const m = (s || '').match(/rgba?\((\d+),\s*(\d+),\s*(\d+)(?:,\s*([\d.]+))?\)/);
                            return m ? [+m[1], +m[2], +m[3], m[4] === undefined ? 1 : +m[4]] : null;
                        };
                        const lum = ([r, g, b]) => {
                            const f = v => { v /= 255; return v <= 0.03928 ? v / 12.92 : Math.pow((v + 0.055) / 1.055, 2.4); };
                            return 0.2126 * f(r) + 0.7152 * f(g) + 0.0722 * f(b);
                        };
                        const ratio = (c1, c2) => {
                            const l1 = lum(c1), l2 = lum(c2);
                            return (Math.max(l1, l2) + 0.05) / (Math.min(l1, l2) + 0.05);
                        };
                        const titleEl = panel.querySelector('.kling-block .block-title') || panel.querySelector('.editor-title');
                        const fg = titleEl ? parseRgba(getComputedStyle(titleEl).color) : null;
                        let bg = null;
                        let cur = titleEl;
                        while (cur && !bg) {
                            const parsed = parseRgba(getComputedStyle(cur).backgroundColor);
                            if (parsed && parsed[3] > 0.01) bg = parsed;
                            cur = cur.parentElement;
                        }
                        if (!bg) {
                            const isLight = document.documentElement.dataset.theme === 'light';
                            bg = isLight ? [255, 255, 255, 1] : [15, 17, 23, 1];
                        }
                        const contrast = (fg && bg) ? ratio(fg, bg) : 0;
                        const selectedCard = panel.querySelector(".kling-profile-card[aria-pressed='true']");
                        const unselectedCard = panel.querySelector(".kling-profile-card[aria-pressed='false']");
                        const selBorder = selectedCard ? getComputedStyle(selectedCard).borderColor : '';
                        const unselBorder = unselectedCard ? getComputedStyle(unselectedCard).borderColor : '';
                        const compositeOver = (top, bottom) => {
                            const a = top[3];
                            return [
                                Math.round(top[0] * a + bottom[0] * (1 - a)),
                                Math.round(top[1] * a + bottom[1] * (1 - a)),
                                Math.round(top[2] * a + bottom[2] * (1 - a)),
                                1,
                            ];
                        };
                        const effectiveBg = (el) => {
                            const layers = [];
                            let c = el;
                            while (c) {
                                const parsed = parseRgba(getComputedStyle(c).backgroundColor);
                                if (parsed && parsed[3] > 0.01) {
                                    layers.push(parsed);
                                    if (parsed[3] >= 0.99) break;
                                }
                                c = c.parentElement;
                            }
                            const isLight = document.documentElement.dataset.theme === 'light';
                            let base = isLight ? [255, 255, 255, 1] : [15, 17, 23, 1];
                            for (let i = layers.length - 1; i >= 0; i--) {
                                base = compositeOver(layers[i], base);
                            }
                            return base;
                        };
                        const cardBadge = selectedCard ? selectedCard.querySelector('.kling-badge') : null;
                        const cardBadgeRect = cardBadge ? cardBadge.getBoundingClientRect() : null;
                        const selBadge = document.getElementById('klingEnvStateBadge');
                        const selBadgeRect = selBadge ? selBadge.getBoundingClientRect() : null;
                        const selBadgeFg = selBadge ? parseRgba(getComputedStyle(selBadge).color) : null;
                        const selBadgeBg = selBadge ? effectiveBg(selBadge) : null;
                        const selBadgeContrast = (selBadgeFg && selBadgeBg) ? ratio(selBadgeFg, selBadgeBg) : 0;
                        return {
                            overflow,
                            minBtnH,
                            contrast,
                            selBorder,
                            unselBorder,
                            cardBadgeText: cardBadge ? (cardBadge.textContent || '').trim() : '',
                            cardBadgeVisible: !!(cardBadgeRect && cardBadgeRect.width > 0 && cardBadgeRect.height > 0),
                            selBadgeText: selBadge ? (selBadge.textContent || '').trim() : '',
                            selBadgeW: selBadgeRect ? selBadgeRect.width : 0,
                            selBadgeH: selBadgeRect ? selBadgeRect.height : 0,
                            selBadgeContrast,
                        };
                    }"""
                )
                assert metrics["overflow"] <= 2, f"{theme}@{width} horizontal overflow: {metrics}"
                assert metrics["minBtnH"] >= 28, f"{theme}@{width} button height < 28px: {metrics}"
                assert metrics["contrast"] >= 4.5, f"{theme}@{width} contrast < 4.5: {metrics}"
                assert metrics["selBorder"] and metrics["selBorder"] != metrics["unselBorder"], f"{theme}@{width} selected card border not distinct: {metrics}"
                assert metrics["cardBadgeVisible"] and metrics["cardBadgeText"] == "cn", f"{theme}@{width} selected card overlay badge missing: {metrics}"
                assert metrics["selBadgeText"] == "已登录", f"{theme}@{width} selected env badge missing: {metrics}"
                assert metrics["selBadgeW"] > 0 and metrics["selBadgeH"] > 0, f"{theme}@{width} badge hidden: {metrics}"
                assert metrics["selBadgeContrast"] >= 4.5, f"{theme}@{width} badge contrast < 4.5: {metrics}"
        assert errors == []


def test_qin_826_kling_cli_real_backend_full_flow(monkeypatch, tmp_path):
    """QIN-826 零 mock 真实后端 + 真实 Node 假 CLI 全链路 E2E（覆盖 B3/B4/B7/B8 与冷读）。"""
    import hashlib
    import io
    import shutil
    import tarfile
    from gw.core import cli_kling, cli_profiles, storage

    node_bin = shutil.which("node")
    assert node_bin, "需要系统 Node 运行时执行真实子进程假 CLI"

    # 预先在当前隔离 storage.data_root() 下布置真实可执行的 Node 假 CLI（零 route.fulfill mock）
    data_dir = storage.data_root()
    ver_root = data_dir / "cli_tools" / "kling" / "cn" / cli_kling.KLING_VERSION
    cli_dir = ver_root / "package" / "dist"
    cli_dir.mkdir(parents=True, exist_ok=True)
    (ver_root / "package" / "package.json").write_text(
        json.dumps({"name": "@klingai/cli-cn", "version": cli_kling.KLING_VERSION}),
        encoding="utf-8",
    )
    buf = io.BytesIO()
    with tarfile.open(fileobj=buf, mode="w:gz") as tf:
        pkg_bytes = b'{"name":"@klingai/cli-cn","version":"0.5.13"}'
        ti = tarfile.TarInfo("package/package.json")
        ti.size = len(pkg_bytes)
        tf.addfile(ti, io.BytesIO(pkg_bytes))
    raw_tgz = buf.getvalue()
    (ver_root / "kling.tgz").write_bytes(raw_tgz)
    updated_manifests = dict(cli_kling.KLING_MANIFESTS)
    updated_manifests["cn"] = {
        **updated_manifests["cn"],
        "size": len(raw_tgz),
        "sha512": hashlib.sha512(raw_tgz).hexdigest(),
    }
    monkeypatch.setattr(cli_kling, "KLING_MANIFESTS", updated_manifests)
    (cli_dir / "cli.js").write_text(
        """
const fs = require('fs');
const os = require('os');
const path = require('path');
const home = process.env.USERPROFILE || process.env.HOME || os.homedir();
const credDir = path.join(home, '.kling');
const cred = path.join(credDir, '.credentials');
const cmd = process.argv[2] || '';

if (cmd === '--version') {
  console.log('kling-cli 0.5.13');
  process.exit(0);
}
if (cmd === 'who_am_i') {
  if (!fs.existsSync(cred)) {
    process.stderr.write('当前端点尚无登录态（.credentials 缺 ACCESS_TOKEN）。\\n');
    process.exit(1);
  }
  console.log(JSON.stringify({
    logged_in: true,
    user: { nickname: 'creator_alpha', phone: '13800138000' },
    commands: {
      text2video: {
        models: ['kling-v2-master', 'kling-v1-6'],
        modes: ['std', 'pro'],
        aspect_ratios: ['16:9', '9:16'],
      },
      text_to_video: {
        models: ['kling-v2-master'],
        params: { modes: ['pro'], aspect_ratios: ['16:9'] },
      },
    },
  }));
  process.exit(0);
}
if (cmd === 'account') {
  if (!fs.existsSync(cred)) {
    process.stderr.write('当前端点尚无登录态。\\n');
    process.exit(1);
  }
  console.log(JSON.stringify({
    membership_type: 'Pro',
    plan_name: '年度会员',
    credits_balance: 1200,
    inspiration_balance: 660,
    currency: 'CNY',
    phone: '13800138000',
  }));
  process.exit(0);
}
if (cmd === 'login') {
  process.stderr.write('[kling] Opening browser: https://klingai.com/auth/authorize?state=e2e_real\\n');
  const gate = path.join(home, 'release_login.flag');
  const start = Date.now();
  const timer = setInterval(() => {
    if (fs.existsSync(gate)) {
      clearInterval(timer);
      fs.mkdirSync(credDir, { recursive: true });
      fs.writeFileSync(cred, JSON.stringify({ nickname: 'creator_alpha' }), 'utf8');
      process.exit(0);
    }
    if (Date.now() - start > 15000) {
      clearInterval(timer);
      process.exit(1);
    }
  }, 50);
} else if (cmd === 'logout') {
  if (fs.existsSync(cred)) fs.unlinkSync(cred);
  console.log('logged out');
  process.exit(0);
} else {
  process.exit(0);
}
""".strip(),
        encoding="utf-8",
    )

    with settings_browser(monkeypatch, tmp_path) as (page, base, errors, _writes):
        # 零 mock：所有 /api/cli/kling/* 请求直达真实 uvicorn FastAPI 后端
        page.goto(base + ENTRIES[0], wait_until="networkidle")
        page.locator("#cliProviderList [data-special-panel='kling']").click()
        page.locator("#klingSpecialPanel").wait_for(state="visible")
        page.wait_for_function("() => document.querySelectorAll('#klingProfileList .kling-profile-card').length >= 1")

        # AC1：初始区域选择器未选中；默认档案卡带「默认」徽章且「设为默认」按钮禁用
        assert page.locator("#klingInstallRegionCnBtn").get_attribute("aria-pressed") == "false"
        assert page.locator("#klingInstallRegionGlobalBtn").get_attribute("aria-pressed") == "false"
        default_card = page.locator("#klingProfileList .kling-profile-card[data-profile-id='default']")
        assert "默认" in (default_card.locator(".kling-profile-badges").text_content() or "")
        assert page.locator("#klingSetDefaultProfileBtn").is_disabled()

        # B7：新建托管档案后「立即」点击登录按钮，不得与后台 status 探测自冲突报 409/启动失败
        page.locator("#klingNewProfileLabel").fill("实测国内主号")
        page.locator("#klingProfileRegionCnBtn").click()
        page.locator("#klingCreateProfileBtn").click()
        page.wait_for_function(
            "() => (document.getElementById('klingProfileStatus')?.textContent || '').includes('已创建 cn 区域托管档案')"
        )
        # 切换默认档案到新建托管档案：验证真实后端返回 is_default 驱动「默认」徽章与「设为默认」禁用态
        assert not page.locator("#klingSetDefaultProfileBtn").is_disabled()
        page.locator("#klingSetDefaultProfileBtn").click()
        page.wait_for_function(
            "() => (document.getElementById('klingProfileStatus')?.textContent || '').includes('设为默认档案')"
        )
        meta_after_default = cli_profiles.read_metadata("kling")
        managed_pid_pre = [
            p["profile_id"] for p in meta_after_default["profiles"] if p["profile_id"] != "default"
        ][0]
        managed_card = page.locator(
            f"#klingProfileList .kling-profile-card[data-profile-id='{managed_pid_pre}']"
        )
        assert "默认" in (managed_card.locator(".kling-profile-badges").text_content() or "")
        assert "默认" not in (default_card.locator(".kling-profile-badges").text_content() or "")
        assert page.locator("#klingSetDefaultProfileBtn").is_disabled()
        page.locator("#klingLoginStartBtn").click()
        page.locator("#klingOauthLinkBox").wait_for(state="visible", timeout=15000)
        assert "klingai.com/auth/authorize" in (page.locator("#klingOauthLinkBox").text_content() or "")
        assert page.locator("#klingLoginStateBadge").text_content() != "启动失败"

        # 放行真实 Node 假 CLI 登录 -> UI 到达已登录
        meta = cli_profiles.read_metadata("kling")
        managed_pid = [p["profile_id"] for p in meta["profiles"] if p["profile_id"] != "default"][0]
        home_dir, _ = cli_profiles.ensure_managed_profile_dirs("kling", managed_pid)
        (home_dir / "release_login.flag").write_text("ok", encoding="utf-8")
        page.wait_for_function(
            "() => document.getElementById('klingEnvStateBadge')?.textContent === '已登录'",
            timeout=15000,
        )

        # B4：真实拉取模型目录，断言模型名与两种参数形态（std/pro 与 16:9）均渲染进 DOM
        page.locator("#klingFetchModelsBtn").click()
        page.wait_for_function(
            "() => (document.getElementById('klingModelsList')?.textContent || '').includes('kling-v2-master')",
            timeout=15000,
        )
        models_dom = page.locator("#klingModelsList").text_content() or ""
        assert "kling-v2-master" in models_dom
        assert "std" in models_dom and "pro" in models_dom
        assert "16:9" in models_dom

        # AC4：真实拉取账户余额
        page.locator("#klingFetchAccountBtn").click()
        page.wait_for_function(
            "() => (document.getElementById('klingAccountMeta')?.textContent || '').includes('660')",
            timeout=15000,
        )
        assert "13800138000" not in (page.locator("#klingAccountMeta").text_content() or "")

        # B8：整页刷新后重新进入可灵面板，托管档案选中态与「已登录」状态必须恢复（不回落 default 报未登录）
        page.reload(wait_until="networkidle")
        page.locator("#cliProviderList [data-special-panel='kling']").click()
        page.locator("#klingSpecialPanel").wait_for(state="visible")
        page.wait_for_function(
            "() => document.getElementById('klingEnvStateBadge')?.textContent === '已登录'",
            timeout=15000,
        )
        selected_card = page.locator(f"#klingProfileList .kling-profile-card[data-profile-id='{managed_pid}']")
        assert selected_card.get_attribute("aria-pressed") == "true"

        # 安全检查：localStorage 绝不含 token/oauth/cred 键
        bad_ls_keys = page.evaluate(
            "() => Object.keys(localStorage).filter(k => /token|oauth|cred/i.test(k))"
        )
        assert bad_ls_keys == []

        # B3：真实退登后 UI 与后端 login/status 冷读均一致为未登录/logged_out
        page.evaluate("() => { window.confirm = () => true; }")
        page.locator("#klingLogoutBtn").click()
        page.wait_for_function(
            "() => document.getElementById('klingEnvStateBadge')?.textContent === '未登录'",
            timeout=15000,
        )
        cold_login_status = page.evaluate(
            f"async () => (await fetch('/api/cli/kling/login/status?profile_id={managed_pid}')).json()"
        )
        assert cold_login_status["logged_in"] is False
        assert cold_login_status["state"] == "logged_out"
        assert errors == []


def test_qin_826_kling_cli_risk_install_failed_slow_hint_and_race(monkeypatch, tmp_path):
    """QIN-826 风险场景真实 DOM 回归：B5 安装失败详情不冒充已就绪、B6 unsupported 降级、3s 慢提示与切档乱序丢弃。"""
    import time as _time

    with settings_browser(monkeypatch, tmp_path) as (page, base, errors, _writes):
        def fulfill_json(route, payload, status_code=200):
            route.fulfill(
                status=status_code,
                content_type="application/json",
                body=json.dumps(payload, ensure_ascii=False),
            )

        page.route(
            "**/api/cli/kling/profiles",
            lambda route: fulfill_json(
                route,
                {
                    "version": 1,
                    "default_profile_id": "default",
                    "profiles": [
                        {
                            "profile_id": "default",
                            "label": "默认账户",
                            "kind": "default",
                            "region": None,
                            "region_mode": "inherit_installed",
                            "status": "active",
                            "is_default": True,
                            "last_status": "logged_out",
                            "masked_account": None,
                        },
                        {
                            "profile_id": "p_slow",
                            "label": "慢响应测试号",
                            "kind": "managed",
                            "region": "cn",
                            "region_mode": "explicit",
                            "status": "active",
                            "is_default": False,
                            "last_status": "logged_in",
                            "masked_account": "s***1",
                        },
                    ],
                    "warnings": [],
                    "managed_profiles_supported": True,
                },
            ),
        )
        page.route(
            "**/api/cli/kling/install",
            lambda route: fulfill_json(
                route,
                {
                    "provider": "kling",
                    "platform": "win32",
                    "arch": "amd64",
                    "installability": "unsupported",
                    "block_reason": "unpinned_dependencies",
                    "manual_guide": "检测到未固定第三方运行依赖，请按手动指引安装。",
                    "node": {"available": True, "source": "system", "version": "v22.0.0", "required": "^18.17.0 || >=20.3.0", "can_auto_install_node": False},
                    "installed_regions": [],
                    "regions": {
                        "cn": {
                            "region": "cn",
                            "package": "@klingai/cli-cn",
                            "version": "0.5.13",
                            "installed": False,
                            "installed_version": None,
                            "upgrade_available": False,
                            "installability": "available",
                            "block_reason": None,
                            "manual_guide": None,
                            "running": False,
                            "task": {
                                "state": "failed",
                                "stage_message": "校验失败",
                                "error_code": "CLI_INSTALL_FAILED",
                                "error_message": "SHA-512 校验失败，请重试",
                            },
                        },
                        "global": {
                            "region": "global",
                            "package": "@klingai/cli-global",
                            "version": "0.5.13",
                            "installed": False,
                            "installed_version": None,
                            "upgrade_available": False,
                            "installability": "unsupported",
                            "block_reason": "unpinned_dependencies",
                            "manual_guide": "检测到未固定第三方运行依赖，请按手动指引安装。",
                            "running": False,
                            "task": {"state": "idle"},
                        },
                    },
                },
            ),
        )

        held_slow_routes = []

        def handle_status(route):
            if "profile_id=p_slow" in route.request.url:
                held_slow_routes.append(route)
                return
            fulfill_json(
                route,
                {
                    "provider": "kling",
                    "profile_id": "default",
                    "kind": "default",
                    "read_only": True,
                    "cli_source": "path",
                    "version": "0.5.13",
                    "region": None,
                    "region_mode": "inherit_installed",
                    "region_ambiguous": False,
                    "logged_in": False,
                    "login_reason": "not_logged_in",
                    "masked_account": None,
                    "node": {"available": True, "source": "system", "version": "v22.0.0"},
                    "managed_profiles_supported": True,
                },
            )

        page.route("**/api/cli/kling/status*", handle_status)

        page.goto(base + ENTRIES[0], wait_until="networkidle")
        page.locator("#cliProviderList [data-special-panel='kling']").click()
        page.locator("#klingSpecialPanel").wait_for(state="visible")
        page.wait_for_function("() => document.querySelectorAll('#klingProfileList .kling-profile-card').length === 2")

        # B5 + R2-B1：即使顶层因 global 聚合成 unsupported，选中 cn（自身 available）仍保留安装入口并展示 cn 失败详情，绝不误判仅手动安装或已就绪
        page.locator("#klingInstallRegionCnBtn").click()
        assert page.locator("#klingInstallStateBadge").text_content() == "上次失败"
        assert page.locator("#klingInstallConfirmBtn").is_visible()
        progress_text = page.locator("#klingInstallProgress").text_content() or ""
        assert "SHA-512 校验失败" in progress_text
        assert "已就绪" not in progress_text

        # B6：global unsupported 时隐藏确认安装钮并展示手动指引
        page.locator("#klingInstallRegionGlobalBtn").click()
        assert page.locator("#klingInstallStateBadge").text_content() == "仅支持手动安装"
        assert page.locator("#klingInstallConfirmBtn").is_hidden()
        assert "未固定第三方运行依赖" in (page.locator("#klingInstallProgress").text_content() or "")

        # 3s / 20s 慢提示 + >30s 兜底超时（可控时钟）+ 切档取消/乱序保护
        page.clock.install()
        page.locator("#klingProfileList .kling-profile-card[data-profile-id='p_slow']").click()
        page.clock.fast_forward(1000)
        assert page.locator("#klingSlowHint").is_hidden()
        assert page.locator("#klingEnvStateBadge").text_content() != "已登录"

        page.clock.fast_forward(2500)  # 累计 3.5s
        assert page.locator("#klingSlowHint").is_visible()
        assert "较慢" in (page.locator("#klingSlowHint").text_content() or "")
        assert page.locator("#klingEnvStateBadge").text_content() != "已登录"

        page.clock.fast_forward(17000)  # 累计 20.5s
        assert page.locator("#klingSlowHint").is_visible()
        assert "操作仍在服务端执行" in (page.locator("#klingSlowHint").text_content() or "")
        assert page.locator("#klingEnvStateBadge").text_content() != "已登录"

        page.clock.fast_forward(10500)  # 累计 31.0s > KLING_SHORT_TIMEOUT_MS (30s)
        page.wait_for_function("() => document.getElementById('klingSlowHint')?.hidden === true")
        assert page.locator("#klingEnvStateBadge").text_content() != "已登录"

        # 先切回 default 再切 p_slow，并在慢提示期间切回 default，验证迟到响应不覆盖 default 状态
        page.locator("#klingProfileList .kling-profile-card[data-profile-id='default']").click()
        page.wait_for_function("() => document.getElementById('klingEnvStateBadge')?.textContent === '未登录'")
        page.locator("#klingProfileList .kling-profile-card[data-profile-id='p_slow']").click()
        page.clock.fast_forward(3500)
        assert page.locator("#klingSlowHint").is_visible()
        page.locator("#klingProfileList .kling-profile-card[data-profile-id='default']").click()
        page.wait_for_function("() => document.getElementById('klingEnvStateBadge')?.textContent === '未登录'")
        for held in held_slow_routes:
            try:
                fulfill_json(
                    held,
                    {
                        "provider": "kling",
                        "profile_id": "p_slow",
                        "kind": "managed",
                        "read_only": False,
                        "cli_source": "managed",
                        "version": "0.5.13",
                        "region": "cn",
                        "region_mode": "bound",
                        "region_ambiguous": False,
                        "logged_in": True,
                        "login_reason": "ok",
                        "masked_account": "s***1",
                        "node": {"available": True, "source": "system", "version": "v22.0.0"},
                        "managed_profiles_supported": True,
                    },
                )
            except Exception:
                pass
        page.wait_for_timeout(300)
        assert page.locator("#klingEnvStateBadge").text_content() == "未登录"
        assert errors == []


def test_qin_826_kling_cli_missing_node_real_backend_dom(monkeypatch, tmp_path):
    """R2-B2 零 HTTP mock 真实后端 DOM 验证：缺合规 Node 不可自动安装时绝不显示已就绪，隐藏安装钮并展示版本要求与手动指引。"""
    from gw.core import cli_kling

    monkeypatch.setattr(
        cli_kling,
        "resolve_node_runtime",
        lambda: {
            "available": False,
            "source": None,
            "executable": None,
            "version": None,
            "required": cli_kling.NODE_REQUIREMENT_TEXT,
            "can_auto_install_node": False,
        },
    )

    with settings_browser(monkeypatch, tmp_path) as (page, base, errors, _writes):
        page.goto(base + ENTRIES[0], wait_until="networkidle")
        page.locator("#cliProviderList [data-special-panel='kling']").click()
        page.locator("#klingSpecialPanel").wait_for(state="visible")
        page.locator("#klingInstallRegionCnBtn").click()
        page.wait_for_function("() => document.getElementById('klingInstallStateBadge')?.textContent === '缺少 Node.js'")
        assert page.locator("#klingInstallConfirmBtn").is_hidden()
        assert page.locator("#klingInstallUpgradeBtn").is_hidden()
        progress_text = page.locator("#klingInstallProgress").text_content() or ""
        assert cli_kling.NODE_REQUIREMENT_TEXT in progress_text
        assert "手动" in progress_text
        assert "已就绪" not in progress_text
        assert errors == []


def test_qin_826_kling_cli_non_governance_readonly_banner(monkeypatch, tmp_path):
    """QIN-826：非治理权限 403 时可灵面板展示只读提示并禁用变更按钮。"""
    with settings_browser(monkeypatch, tmp_path) as (page, base, errors, _writes):
        page.route(
            "**/api/cli/kling/**",
            lambda route: route.fulfill(
                status=403,
                content_type="application/json",
                body=json.dumps({"detail": {"code": "FORBIDDEN", "message": "仅治理角色可操作"}}),
            ),
        )
        page.goto(base + ENTRIES[0], wait_until="networkidle")
        page.locator("#cliProviderList [data-special-panel='kling']").click()
        page.locator("#klingSpecialPanel").wait_for(state="visible")
        page.locator("#klingReadonlyNotice").wait_for(state="visible")
        assert page.locator("#klingCreateProfileBtn").is_disabled()
        assert page.locator("#klingInstallPlanBtn").is_disabled()
        assert page.locator("#klingLoginStartBtn").is_disabled()
        assert page.locator("#klingSetDefaultProfileBtn").is_disabled()
        assert errors == []


@pytest.mark.parametrize("initial_preference", ["default", "light"])
@pytest.mark.parametrize("entry", ENTRIES)
def test_api_settings_initial_theme_matches_host(
    entry, initial_preference, monkeypatch, tmp_path
):
    """冷启动首屏主题必须与宿主一致：覆盖默认深色、已存亮色与切换/刷新保持。"""
    with settings_browser(monkeypatch, tmp_path) as (page, base, errors, _writes):
        is_host = entry.startswith("/static/pages/")
        host_frame = page.frame_locator("#iframeApiSettings") if is_host else None

        def host_theme():
            return page.evaluate("document.documentElement.getAttribute('data-theme')")

        def assert_theme(theme_frame, theme):
            assert theme_frame.locator(f"html[data-theme='{theme}']").count() == 1
            if host_frame is not None:
                assert host_theme() == theme
            snapshot = theme_frame.locator("body").evaluate(
                """() => {
                    const html = document.documentElement;
                    const body = document.body;
                    const htmlCs = getComputedStyle(html);
                    const bodyCs = getComputedStyle(body);
                    const sidebarCs = getComputedStyle(document.querySelector('.sidebar'));
                    return {
                        htmlTheme: html.getAttribute('data-theme'),
                        bodyTheme: body.getAttribute('data-theme'),
                        htmlClass: html.className,
                        bodyClass: body.className,
                        rootBgImage: htmlCs.backgroundImage,
                        htmlBg: htmlCs.backgroundColor,
                        bodyBg: bodyCs.backgroundColor,
                        sidebarBg: sidebarCs.backgroundColor,
                        sidebarColor: sidebarCs.color,
                    };
                }"""
            )
            assert snapshot["htmlTheme"] == theme, snapshot
            assert snapshot["bodyTheme"] == theme, snapshot
            if theme == "dark":
                assert "studio-theme-dark" in snapshot["htmlClass"], snapshot
                assert "theme-light" not in snapshot["htmlClass"], snapshot
                assert "studio-theme-dark" in snapshot["bodyClass"], snapshot
                assert "theme-light" not in snapshot["bodyClass"], snapshot
                # 深色容器梯度；若被翻成亮色会落到 rgb(234, 232, 226) / rgb(243, 242, 238)
                assert "rgb(23, 25, 32)" in snapshot["rootBgImage"], snapshot
                expected_sidebar = (
                    "rgb(8, 10, 14)" if host_frame is not None else "rgb(16, 18, 23)"
                )
                assert snapshot["sidebarBg"] == expected_sidebar, snapshot
            else:
                assert "theme-light" in snapshot["htmlClass"], snapshot
                assert "studio-theme-dark" not in snapshot["htmlClass"], snapshot
                assert "theme-light" in snapshot["bodyClass"], snapshot
                assert "studio-theme-dark" not in snapshot["bodyClass"], snapshot
                assert snapshot["rootBgImage"] == "none", snapshot
                assert snapshot["htmlBg"] == "rgb(234, 232, 226)", snapshot
                assert snapshot["bodyBg"] == "rgb(234, 232, 226)", snapshot
                expected_sidebar = (
                    "rgb(252, 251, 248)"
                    if host_frame is not None
                    else "rgb(243, 242, 238)"
                )
                assert snapshot["sidebarBg"] == expected_sidebar, snapshot
                assert snapshot["sidebarColor"] == "rgb(30, 32, 36)", snapshot

        if initial_preference == "light":
            # 先用同源页面写入持久化主题偏好，再冷启动目标入口（模拟用户上次选过亮色）。
            page.goto(base + ENTRIES[0], wait_until="domcontentloaded")
            page.evaluate(
                """() => {
                    for (const key of ['studio_theme', 'canvas_theme', 'theme']) {
                        localStorage.setItem(key, 'light');
                    }
                }"""
            )
        expected = "light" if initial_preference == "light" else "dark"
        frame = open_settings(page, base, entry)
        assert_theme(frame, expected)

        # 宿主切换主题时双向同步仍然有效
        other = "dark" if expected == "light" else "light"
        page.evaluate("theme => window.StudioTheme.set(theme)", other)
        frame.locator(f"html[data-theme='{other}']").wait_for(state="attached")
        if host_frame is not None:
            assert host_theme() == other
        assert frame.locator(f"html[data-theme='{other}']").count() == 1

        # 切回目标主题后刷新：深色与亮色两种持久化偏好都必须保持
        page.evaluate("theme => window.StudioTheme.set(theme)", expected)
        frame.locator(f"html[data-theme='{expected}']").wait_for(state="attached")
        page.reload(wait_until="networkidle")
        frame = host_frame if host_frame is not None else page
        frame.locator("#providerList .empty").wait_for(state="attached")
        assert_theme(frame, expected)
        assert errors == []


def test_picker_keeps_scroll_after_toggling_rows_and_category_select_all(
    monkeypatch, tmp_path
):
    """QIN-829：模型选择浮层滚动到下方后点击模型行/全选，列滚动位置不得跳回顶部。"""
    many_images = [f"seedream-{i:02d}" for i in range(1, 21)]
    many_videos = [f"seedance-{i:02d}" for i in range(1, 31)]
    monkeypatch.setattr(
        cli_runtime,
        "jimeng_discover_models",
        lambda endpoint="/api/providers/fetch-models": {
            "image_models": many_images,
            "video_models": many_videos,
            "audio_models": [],
            "chat_models": [],
            "model_names": {},
            "model_names_by_kind": {"image": {}, "video": {}, "audio": {}, "chat": {}},
            "model_descriptions": {},
            "model_descriptions_by_kind": {
                "image": {},
                "video": {},
                "audio": {},
                "chat": {},
            },
            "source": "cli_catalog",
        },
    )

    with settings_browser(monkeypatch, tmp_path) as (page, base, errors, _writes):
        frame = open_settings(page, base, ENTRIES[0])
        add_jimeng_page(frame)
        frame.locator("#fetchModelsBtn").click()
        frame.locator("#modelPickerOverlay").wait_for(state="visible")

        def scroll_positions():
            return frame.locator("#pickerList .picker-col-list").evaluate_all(
                "els => els.map(el => Math.round(el.scrollTop))"
            )

        overflow = frame.locator("#pickerList .picker-col-list").evaluate_all(
            """els => els.map(el => ({
                cat: el.closest('.picker-col')?.dataset.pickerCol,
                scrollHeight: el.scrollHeight,
                clientHeight: el.clientHeight,
            }))"""
        )
        assert [item["cat"] for item in overflow] == ["image", "video"], overflow
        assert all(
            item["scrollHeight"] > item["clientHeight"] for item in overflow
        ), overflow

        # 两列均滚到下方后，点击视频列当前可见的一行
        frame.locator(
            "#pickerList [data-picker-col='image'] .picker-col-list"
        ).evaluate("el => { el.scrollTop = 180; }")
        frame.locator(
            "#pickerList [data-picker-col='video'] .picker-col-list"
        ).evaluate("el => { el.scrollTop = 300; }")
        before = scroll_positions()
        assert before[0] > 100 and before[1] > 200, before

        row_index = frame.locator(
            "#pickerList [data-picker-col='video'] .picker-col-list"
        ).evaluate(
            """el => {
                const rect = el.getBoundingClientRect();
                const row = document
                    .elementFromPoint(rect.left + rect.width / 2, rect.top + rect.height / 2)
                    ?.closest('.picker-row');
                return row ? Number(row.dataset.pickerIndex) : null;
            }"""
        )
        assert row_index is not None
        row = frame.locator(f"#pickerList [data-picker-index='{row_index}']")
        assert row.get_attribute("aria-pressed") == "false"
        row.click()
        assert row.get_attribute("aria-pressed") == "true"
        assert (
            row.locator(".picker-checkbox").evaluate(
                "el => el.classList.contains('checked')"
            )
            is True
        )
        assert scroll_positions() == before, "点击模型行后列滚动位置被重置"
        assert (
            frame.locator(
                "#pickerList [data-picker-col='video'] .picker-col-count"
            ).inner_text()
            == "1/30"
        )
        assert (
            frame.locator(
                "#pickerList [data-picker-select-all='video']"
            ).get_attribute("aria-checked")
            == "mixed"
        )
        assert frame.locator("#sumVideo").inner_text() == "视频 1"
        assert frame.locator("#sumUnsel").inner_text() == "未选 49"

        # 分类全选 / 取消全选同样保持两列滚动位置，并同步计数与汇总
        select_all = frame.locator("#pickerList [data-picker-select-all='video']")
        select_all.click()
        assert scroll_positions() == before, "分类全选后列滚动位置被重置"
        assert select_all.get_attribute("aria-checked") == "true"
        assert (
            frame.locator(
                "#pickerList [data-picker-col='video'] .picker-col-count"
            ).inner_text()
            == "30/30"
        )
        assert frame.locator("#sumVideo").inner_text() == "视频 30"
        assert frame.locator("#sumUnsel").inner_text() == "未选 20"

        select_all.click()
        assert scroll_positions() == before, "取消全选后列滚动位置被重置"
        assert select_all.get_attribute("aria-checked") == "false"
        assert (
            frame.locator(
                "#pickerList [data-picker-col='video'] .picker-col-count"
            ).inner_text()
            == "0/30"
        )
        assert frame.locator("#sumVideo").inner_text() == "视频 0"
        assert frame.locator("#sumUnsel").inner_text() == "未选 50"
        assert errors == []
