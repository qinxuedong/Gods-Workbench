"""CLI受控边界：只运行隔离的Python夹具，不调用真实厂商CLI或登录账户。"""

import json
import sys

import pytest
from fastapi.testclient import TestClient

from gw.api.app import create_app
from gw.core import cli_runtime
from gw.core.cli_login import LoginController

EDITOR = {"Authorization": "Bearer cleanroom-test", "X-User-Role": "editor"}
GOVERNOR = {"Authorization": "Bearer cleanroom-cli-governor", "X-User-Role": "governor"}


def test_libtv_discovery_only_observes_path(monkeypatch):
    from gw.core import cli_adapters

    monkeypatch.setattr(cli_adapters.shutil, "which", lambda command: "/isolated/libtv" if command == "libtv" else None)
    monkeypatch.setattr(cli_adapters.subprocess, "Popen", lambda *args, **kwargs: pytest.fail("路径检测不得启动 CLI"))
    with TestClient(create_app()) as client:
        assert client.get("/api/cli/discovery/libtv").status_code == 401
        response = client.get("/api/cli/discovery/libtv", headers=EDITOR)
        assert response.status_code == 200
        assert response.json() == {"provider": "libtv", "command": "libtv", "installed": True,
                                   "executable": None, "logged_in": None, "location": "server"}
        monkeypatch.setattr(cli_adapters.shutil, "which", lambda command: None)
        response = client.get("/api/cli/discovery/libtv", headers=EDITOR)
        assert response.status_code == 200
        assert response.json()["installed"] is False
        assert response.json()["executable"] is None
        assert response.json()["logged_in"] is None
        assert client.post("/api/cli/probe/libtv", headers=EDITOR).status_code == 400
        assert client.post("/api/cli/install/libtv", headers=GOVERNOR, json={"confirmed": True}).status_code == 404


@pytest.mark.parametrize(
    "path", ["/api/codex/help", "/api/gemini-cli/help", "/api/jimeng/help"]
)
def test_cli_help_real_safe_executable_uses_fixed_arguments(path, monkeypatch):
    monkeypatch.setenv("GW_CLI_EXECUTION", "1")
    monkeypatch.setattr(cli_runtime, "find_cli", lambda protocol: sys.executable)
    with TestClient(create_app()) as client:
        # sys.executable --help 是安全的本地子进程；客户端command不进入argv。
        response = client.post(
            path, headers=EDITOR, json={"command": "unsafe-client-input"}
        )
        assert response.status_code == 200, response.text
        data = response.json()
        assert data["command"] == "--help" and data["returncode"] == 0
        assert "usage:" in data["text"].lower()
        assert "unsafe-client-input" not in data["text"]


@pytest.mark.parametrize(
    "operation,path,method,script_name",
    [
        ("credit", "/api/jimeng/credit", "GET", "user_credit"),
        ("logout", "/api/jimeng/logout", "POST", "logout"),
    ],
)
def test_cli_short_command_nonzero_fails_without_leaking_output(
    operation, path, method, script_name, tmp_path, monkeypatch
):
    monkeypatch.setenv("GW_CLI_EXECUTION", "1")
    monkeypatch.setattr(cli_runtime, "find_cli", lambda protocol: sys.executable)
    monkeypatch.setattr(cli_runtime, "login_controller", LoginController())
    monkeypatch.chdir(tmp_path)
    # Python把固定子命令当作脚本路径；没有真实Dreamina进程、凭据或网络。
    (tmp_path / script_name).write_text(
        "import sys; print('fixture-private-error'); sys.exit(7)", encoding="utf-8"
    )
    with TestClient(create_app()) as client:
        response = client.request(method, path, headers=GOVERNOR)
        assert response.status_code == 503, response.text
        assert response.json()["detail"]["code"] == "CLI_COMMAND_FAILED"
        assert response.json()["detail"]["returncode"] == 7
        assert response.json()["detail"]["result_unknown"] is True
        assert response.json()["detail"]["data_status"] == "failed"
        assert "fixture-private-error" not in response.text


def test_cli_disabled_start_is_fail_closed_and_does_not_spawn(tmp_path, monkeypatch):
    monkeypatch.delenv("GW_CLI_EXECUTION", raising=False)
    monkeypatch.setattr(
        cli_runtime,
        "find_cli",
        lambda protocol: pytest.fail("未启用时不得查找或启动CLI"),
    )
    monkeypatch.setattr(cli_runtime, "login_controller", LoginController())
    with TestClient(create_app()) as client:
        response = client.post("/api/jimeng/login/start", headers=GOVERNOR)
        assert response.status_code == 503
        assert response.json()["detail"]["code"] == "JIMENG_LOGIN_NOT_INTEGRATED"
        assert "data_status" in response.json()["detail"]
        assert "logged_in" not in response.text and "qr_url" not in response.text


def test_cli_setup_requires_governor_and_cas(monkeypatch):
    from gw.core import cli_adapters

    monkeypatch.setenv("GW_CLI_EXECUTION", "0")
    with TestClient(create_app()) as client:
        assert client.get("/api/cli/setup", headers=EDITOR).status_code == 403
        initial = client.get("/api/cli/setup", headers=GOVERNOR).json()
        payload = {"expected_version": initial["version"], "enabled": True, "google_cli": "agy"}
        assert client.put("/api/cli/setup", headers=EDITOR, json=payload).status_code == 403
        saved = client.put("/api/cli/setup", headers=GOVERNOR, json=payload)
        assert saved.status_code == 200
        assert saved.json()["google_cli"] == "agy"
        assert cli_adapters.read_config()["enabled"] is True
        assert client.put("/api/cli/setup", headers=GOVERNOR, json=payload).status_code == 409


def test_google_cli_discovery_does_not_conflate_commands(monkeypatch):
    from gw.core import cli_adapters

    monkeypatch.setattr(cli_adapters.shutil, "which", lambda name: "fixture" if name == "agy" else None)
    with TestClient(create_app()) as client:
        gemini = client.get("/api/cli/discovery/gemini", headers=EDITOR).json()
        agy = client.get("/api/cli/discovery/agy", headers=EDITOR).json()
        assert gemini["installed"] is False and agy["installed"] is True
        assert agy["logged_in"] is None and agy["executable"] is None
        assert client.get("/api/cli/discovery/unknown", headers=EDITOR).status_code == 400


def test_google_login_guide_requires_governance(monkeypatch):
    from gw.core import cli_adapters

    monkeypatch.setattr(cli_adapters.shutil, "which", lambda name: "fixture-gemini" if name == "gemini" else None)
    with TestClient(create_app()) as client:
        assert client.get("/api/cli/login-guide/gemini", headers=EDITOR).status_code == 403
        result = client.get("/api/cli/login-guide/gemini", headers=GOVERNOR)
        assert result.status_code == 200
        assert result.json()["argv"] == ["fixture-gemini"]
        assert result.json()["logged_in"] is None


def test_cli_version_probe_runs_only_fixed_version_and_redacts(monkeypatch):
    from gw.core import cli_adapters

    calls = []
    monkeypatch.setattr(cli_adapters.shutil, "which", lambda name: "fixture-tool")
    monkeypatch.setattr(cli_adapters, "run_limited_process", lambda *args, **kwargs: (0, b"codex-cli 1.2.3\nprivate fixture", None))
    with TestClient(create_app()) as client:
        monkeypatch.setattr(cli_adapters.subprocess, "Popen", lambda argv, **kwargs: calls.append(argv) or object())
        assert client.post("/api/cli/probe/jimeng", headers=EDITOR).status_code == 403
        assert not calls
        result = client.post("/api/cli/probe/codex", headers=EDITOR)
        assert result.status_code == 200 and result.json()["version"] == "1.2.3"
        assert "private fixture" not in result.text
        assert calls == [["fixture-tool", "--version"]]


def test_agy_install_requires_governor_and_explicit_confirmation(monkeypatch):
    from gw.core import cli_install

    monkeypatch.setattr(cli_install, "start", lambda: pytest.fail("未授权不得开始安装"))
    with TestClient(create_app()) as client:
        assert client.post("/api/cli/install/agy", headers=EDITOR, json={"confirmed": True}).status_code == 403
        assert client.post("/api/cli/install/agy", headers=GOVERNOR, json={"confirmed": False}).status_code == 400
        assert client.post("/api/cli/install/agy", headers=GOVERNOR, json={"confirmed": True, "url": "https://invalid.test"}).status_code == 400


def test_agy_install_verifies_digest_and_never_overwrites(tmp_path, monkeypatch):
    import hashlib
    import io
    import time

    from gw.core import cli_install

    fixture = b"isolated installer fixture"

    class FakeResponse(io.BytesIO):
        def geturl(self):
            return cli_install._AGY_URL

    class FakeOpener:
        def open(self, *args, **kwargs):
            return FakeResponse(fixture)

    monkeypatch.setattr(cli_install.storage, "data_root", lambda: tmp_path)
    monkeypatch.setattr(cli_install, "_supported", lambda: True)
    monkeypatch.setattr(cli_install.shutil, "which", lambda name: None)
    monkeypatch.setattr(cli_install, "_state", {"state": "idle", "message": ""})
    monkeypatch.setattr(cli_install, "_AGY_SHA512", hashlib.sha512(fixture).hexdigest())
    monkeypatch.setattr(cli_install.urllib.request, "build_opener", lambda *args: FakeOpener())
    monkeypatch.setattr(cli_install.subprocess, "Popen", lambda *args, **kwargs: object())
    monkeypatch.setattr(cli_install, "run_limited_process", lambda *args, **kwargs: (0, b"agy 1.5.29", None))
    cli_install.start()
    for _ in range(100):
        if cli_install.status()["state"] != "running":
            break
        time.sleep(0.01)
    assert cli_install.status()["state"] == "done"
    target = tmp_path / "cli_tools" / "agy" / "1.5.29" / "agy.exe"
    assert target.read_bytes() == fixture
    target.write_bytes(b"different existing file")
    cli_install.start()
    for _ in range(100):
        if cli_install.status()["state"] != "running":
            break
        time.sleep(0.01)
    assert cli_install.status()["state"] == "failed"
    assert target.read_bytes() == b"different existing file"


def test_agy_install_rejects_wrong_digest(tmp_path, monkeypatch):
    import io

    from gw.core import cli_install

    class FakeResponse(io.BytesIO):
        def geturl(self):
            return cli_install._AGY_URL

    class FakeOpener:
        def open(self, *args, **kwargs):
            return FakeResponse(b"wrong binary")

    monkeypatch.setattr(cli_install.storage, "data_root", lambda: tmp_path)
    monkeypatch.setattr(cli_install, "_state", {"state": "running", "message": ""})
    monkeypatch.setattr(cli_install.urllib.request, "build_opener", lambda *args: FakeOpener())
    cli_install._install()
    assert cli_install.status()["state"] == "failed"
    assert not (tmp_path / "cli_tools" / "agy" / "1.5.29" / "agy.exe").exists()


def test_codex_login_probe_is_governed_and_redacts_output(monkeypatch):
    from gw.core import cli_adapters

    captured = []
    class FakeController:
        def execute_short(self, actor, executable, operation, argv, endpoint, timeout_seconds, accept_nonzero):
            captured.append([executable, *argv])
            return {"returncode": 0}, b"Logged in using ChatGPT private-fixture"

        def shutdown(self):
            pass

    monkeypatch.setattr(cli_adapters.shutil, "which", lambda name: "fixture-codex")
    monkeypatch.setattr(cli_adapters, "read_config", lambda: {"enabled": True})
    monkeypatch.setattr(cli_runtime, "codex_login_controller", FakeController())
    with TestClient(create_app()) as client:
        assert client.get("/api/cli/codex/login-status", headers=EDITOR).status_code == 403
        assert not captured
        response = client.get("/api/cli/codex/login-status", headers=GOVERNOR)
        assert response.status_code == 200 and response.json()["logged_in"] is True
        assert "private-fixture" not in response.text
        assert captured == [["fixture-codex", "login", "status"]]
    class UnknownController:
        def execute_short(self, *args, **kwargs):
            return {"returncode": 1}, b"unexpected failure"

    assert cli_adapters.codex_login_observation(UnknownController(), "actor")["logged_in"] is None

    class LoggedOutController:
        def execute_short(self, *args, **kwargs):
            return {"returncode": 1}, b"Not logged in"

    assert cli_adapters.codex_login_observation(LoggedOutController(), "actor")["logged_in"] is False


def test_codex_authorization_material_requires_official_address():
    from gw.core.cli_adapters import parse_codex_material

    prompt = b"Open this link\nhttps://auth.openai.com/codex/device\nEnter this one-time code (expires in 15 minutes)\nABCD-1234\n"
    assert parse_codex_material(prompt) == ("https://auth.openai.com/codex/device", "ABCD-1234")
    assert parse_codex_material(prompt.replace(b"auth.openai.com", b"evil.example")) == (None, None)
    assert parse_codex_material(prompt.replace(b"ABCD-1234", b"not-a-valid-code")) == (None, None)


def test_codex_device_login_requires_governance_and_enabled(monkeypatch):
    from gw.core import cli_adapters

    monkeypatch.setattr(cli_adapters, "read_config", lambda: {"enabled": False})
    monkeypatch.setattr(cli_runtime, "find_cli", lambda _: pytest.fail("开关关闭时不得查找 CLI"))
    with TestClient(create_app()) as client:
        assert client.post("/api/cli/codex/login", headers=EDITOR).status_code == 403
        response = client.post("/api/cli/codex/login", headers=GOVERNOR)
        assert response.status_code == 503
        assert response.json()["detail"]["code"] == "CLI_EXECUTION_DISABLED"


def test_codex_signed_out_status_is_observed_from_isolated_process(tmp_path, monkeypatch):
    from gw.core import cli_adapters

    monkeypatch.chdir(tmp_path)
    (tmp_path / "login").write_text("import sys; print('Not logged in'); sys.exit(1)", encoding="utf-8")
    monkeypatch.setattr(cli_adapters.shutil, "which", lambda name: sys.executable)
    monkeypatch.setattr(cli_adapters, "read_config", lambda: {"enabled": True})
    controller = LoginController(protocol="codex")
    try:
        assert cli_adapters.codex_login_observation(controller, "actor") == {"logged_in": False, "state": "observed"}
    finally:
        controller.shutdown()


def test_codex_install_checks_archive_and_never_extracts_traversal(tmp_path, monkeypatch):
    import hashlib
    import io
    import tarfile

    from gw.core import cli_install

    def package_bytes(member_name):
        output = io.BytesIO()
        with tarfile.open(fileobj=output, mode="w:gz") as archive:
            payload = b"fixture executable"
            member = tarfile.TarInfo(member_name)
            member.size = len(payload)
            archive.addfile(member, io.BytesIO(payload))
        return output.getvalue()

    fixture = package_bytes("../escape.exe")

    class FakeResponse(io.BytesIO):
        def geturl(self):
            return cli_install._CODEX_URL

    class FakeOpener:
        def open(self, *args, **kwargs):
            return FakeResponse(fixture)

    monkeypatch.setattr(cli_install.storage, "data_root", lambda: tmp_path)
    monkeypatch.setattr(cli_install, "_codex_state", {"state": "running", "message": ""})
    monkeypatch.setattr(cli_install, "_CODEX_SHA256", hashlib.sha256(fixture).hexdigest())
    monkeypatch.setattr(cli_install, "_CODEX_SIZE", len(fixture))
    monkeypatch.setattr(cli_install.urllib.request, "build_opener", lambda *args: FakeOpener())
    cli_install._install_codex()
    assert cli_install.codex_status()["state"] == "failed"
    assert not (tmp_path / "escape.exe").exists()
    assert not (tmp_path / "cli_tools" / "codex" / "0.175.0").exists()


def test_codex_install_rechecks_managed_binary(tmp_path, monkeypatch):
    import hashlib
    import io
    import tarfile

    from gw.core import cli_install

    stream = io.BytesIO()
    with tarfile.open(fileobj=stream, mode="w:gz") as archive:
        content = b"fixture executable"
        member = tarfile.TarInfo("bin/codex.exe")
        member.size = len(content)
        archive.addfile(member, io.BytesIO(content))
        helper = b"fixture helper"
        member = tarfile.TarInfo("codex-resources/helper.exe")
        member.size = len(helper)
        archive.addfile(member, io.BytesIO(helper))
    fixture = stream.getvalue()

    class FakeResponse(io.BytesIO):
        def geturl(self):
            return cli_install._CODEX_URL

    class FakeOpener:
        def open(self, *args, **kwargs):
            return FakeResponse(fixture)

    monkeypatch.setattr(cli_install.storage, "data_root", lambda: tmp_path)
    monkeypatch.setattr(cli_install, "_codex_state", {"state": "running", "message": ""})
    monkeypatch.setattr(cli_install, "_CODEX_SHA256", hashlib.sha256(fixture).hexdigest())
    monkeypatch.setattr(cli_install, "_CODEX_SIZE", len(fixture))
    monkeypatch.setattr(cli_install.urllib.request, "build_opener", lambda *args: FakeOpener())
    monkeypatch.setattr(cli_install.subprocess, "Popen", lambda *args, **kwargs: object())
    monkeypatch.setattr(cli_install, "run_limited_process", lambda *args, **kwargs: (0, b"codex 0.175.0", None))
    cli_install._install_codex()
    assert cli_install.codex_status()["state"] == "done"
    path = cli_install.codex_installed_path()
    assert path
    from pathlib import Path
    helper_path = Path(path).parent.parent / "codex-resources" / "helper.exe"
    monkeypatch.setattr(cli_install.tempfile, "mkdtemp", lambda **kw: pytest.fail("已有安装不得创建下载目录"))
    before = {f: (f.stat().st_mtime_ns, f.read_bytes()) for f in tmp_path.rglob("*") if f.is_file()}
    cli_install._install_codex()
    assert cli_install.codex_status()["state"] == "done"
    assert "跳过" in cli_install.codex_status()["message"]
    assert before == {f: (f.stat().st_mtime_ns, f.read_bytes()) for f in tmp_path.rglob("*") if f.is_file()}
    monkeypatch.setattr(cli_install, "run_limited_process", lambda *args, **kwargs: (1, b"", None))
    cli_install._install_codex()
    assert cli_install.codex_status()["state"] == "failed"
    monkeypatch.setattr(cli_install.subprocess, "Popen", lambda *a, **kw: pytest.fail("不得执行被篡改的文件"))
    helper_path.write_bytes(b"tampered helper")
    cli_install._install_codex()
    assert cli_install.codex_status()["state"] == "failed"
    assert "未覆盖" in cli_install.codex_status()["message"]
    assert cli_install.codex_installed_path() is None
    helper_path.write_bytes(b"fixture helper")
    assert cli_install.codex_installed_path() is not None
    Path(path).write_bytes(b"tampered")
    assert cli_install.codex_installed_path() is None


def test_gemini_portable_install_rechecks_all_extracted_files(tmp_path, monkeypatch):
    import hashlib
    import io
    import tarfile
    import zipfile

    from gw.core import cli_install

    node = io.BytesIO()
    with zipfile.ZipFile(node, "w") as archive:
        archive.writestr("node-v22.24.0-win-x64/node.exe", b"fixture node")
    node_data = node.getvalue()
    gemini = io.BytesIO()
    with tarfile.open(fileobj=gemini, mode="w:gz") as archive:
        data = b"fixture gemini"
        member = tarfile.TarInfo("package/bundle/gemini.js")
        member.size = len(data)
        archive.addfile(member, io.BytesIO(data))
    gemini_data = gemini.getvalue()

    def fake_download(url, path, algorithm, expected):
        path.write_bytes(node_data if algorithm == "sha256" else gemini_data)

    monkeypatch.setattr(cli_install.storage, "data_root", lambda: tmp_path)
    monkeypatch.setattr(cli_install, "_gemini_state", {"state": "running", "message": ""})
    monkeypatch.setattr(cli_install, "_NODE_SHA256", hashlib.sha256(node_data).hexdigest())
    monkeypatch.setattr(cli_install, "_GEMINI_SHA512", hashlib.sha512(gemini_data).hexdigest())
    monkeypatch.setattr(cli_install, "_download_fixed", fake_download)
    monkeypatch.setattr(cli_install.subprocess, "Popen", lambda *args, **kwargs: object())
    monkeypatch.setattr(cli_install, "run_limited_process", lambda *args, **kwargs: (0, b"0.73.0", None))
    cli_install._install_gemini()
    assert cli_install.gemini_status()["state"] == "done"
    assert cli_install.gemini_installed() is True
    monkeypatch.setattr(cli_install.tempfile, "mkdtemp", lambda **kw: pytest.fail("已有安装不得创建下载目录"))
    before = {f: (f.stat().st_mtime_ns, f.read_bytes()) for f in tmp_path.rglob("*") if f.is_file()}
    cli_install._install_gemini()
    assert cli_install.gemini_status()["state"] == "done"
    assert "跳过" in cli_install.gemini_status()["message"]
    assert before == {f: (f.stat().st_mtime_ns, f.read_bytes()) for f in tmp_path.rglob("*") if f.is_file()}
    monkeypatch.setattr(cli_install, "run_limited_process", lambda *args, **kwargs: (1, b"", None))
    cli_install._install_gemini()
    assert cli_install.gemini_status()["state"] == "failed"
    monkeypatch.setattr(cli_install.subprocess, "Popen", lambda *a, **kw: pytest.fail("不得执行被篡改的文件"))
    (tmp_path / "cli_tools" / "gemini" / "0.73.0" / "package" / "bundle" / "gemini.js").write_text("tampered")
    cli_install._install_gemini()
    assert cli_install.gemini_status()["state"] == "failed"
    assert "未覆盖" in cli_install.gemini_status()["message"]
    assert cli_install.gemini_installed() is False


@pytest.mark.parametrize("role", ["admin", "governor", "editor", "reviewer", "readonly"])
def test_cli_remote_session_roles(monkeypatch, role):
    """使用独立账户库、非回环客户端和真实会话验证共享 CLI 边界。"""
    import secrets

    from gw.core import local_accounts

    monkeypatch.setenv("GW_AUTH_MODE", "local_account")
    salt = secrets.token_bytes(16)
    password = secrets.token_hex(16)
    with local_accounts.database() as database:
        database.execute(
            "INSERT INTO local_users (user_id, username, salt, password_hash, role) VALUES (?, ?, ?, ?, ?)",
            ("fixture", "cli_fixture", salt, local_accounts.password_hash(password, salt), role),
        )
    monkeypatch.setenv("GW_ALLOWED_HOSTS", "workbench.example.test")
    origin = "https://workbench.example.test"
    with TestClient(create_app(), base_url=origin, client=("192.0.2.12", 50000), headers={"Origin": origin}) as client:
        login = client.post("/api/asset-auth/local/login", json={"username": "cli_fixture", "password": password})
        assert login.status_code == 200
        assert client.get("/api/asset-auth/status").json()["principal"]["role"] == role
        assert client.get("/api/cli/discovery/libtv").status_code == 200
        privileged = role in {"admin", "governor"}
        for path in ("setup", "install/codex", "install/gemini", "install/agy", "login-guide/gemini", "login-guide/agy"):
            assert client.get("/api/cli/" + path).status_code == (200 if privileged else 403), path
        if not privileged:
            for name in ("codex", "gemini", "agy"):
                assert client.post("/api/cli/install/" + name, json={"confirmed": True}).status_code == 403
            assert client.post("/api/cli/codex/login").status_code == 403
            assert client.post("/api/cli/probe/jimeng").status_code == 403


def test_jimeng_image_generate_and_task_query_endpoints(monkeypatch):
    """即梦 CLI 生图与任务查询端点遵循白名单与配置校验，不调用真实 CLI。"""
    from gw.settings.service import ProviderService

    provider_service = ProviderService()
    snapshot = provider_service.get_snapshot()
    provider_service.replace(
        [
            {
                "provider_id": "jimeng",
                "name": "即梦 CLI",
                "protocol": "jimeng",
                "base_url": "",
                "enabled": True,
                "image_models": ["4.0", "5.0"],
                "video_models": ["seedance2.0"],
                "video_protocol": "jimeng_cli",
            }
        ],
        snapshot.revision,
    )
    seen = {}

    def fake_submit_image(**kwargs):
        seen["image"] = kwargs
        return {
            "ok": True,
            "submit_id": "img-submit-9001",
            "status": "queued",
            "urls": [],
            "local_files": [],
            "payload": {"submit_id": "img-submit-9001"},
        }

    def fake_query_result(submit_id, *, download_dir=None, endpoint="/api/jimeng/tasks"):
        seen["query"] = submit_id
        return {
            "ok": True,
            "submit_id": submit_id,
            "status": "completed",
            "urls": ["https://example.invalid/out.png"],
            "files": [],
            "payload": {"status": "completed"},
        }

    monkeypatch.setattr(cli_runtime, "jimeng_submit_image", fake_submit_image)
    monkeypatch.setattr(cli_runtime, "jimeng_query_result", fake_query_result)

    with TestClient(create_app()) as client:
        gen = client.post(
            "/api/jimeng/images/generate",
            headers=EDITOR,
            json={
                "prompt": "极简建筑光影",
                "model": "5.0",
                "aspect_ratio": "16:9",
                "resolution_type": "2k",
            },
        )
        assert gen.status_code == 200, gen.text
        assert gen.json()["submit_id"] == "img-submit-9001"
        assert seen["image"]["model_version"] == "5.0"

        bad_model = client.post(
            "/api/jimeng/images/generate",
            headers=EDITOR,
            json={"prompt": "未登记模型", "model": "9.9"},
        )
        assert bad_model.status_code == 422

        query = client.get("/api/jimeng/tasks/img-submit-9001", headers=EDITOR)
        assert query.status_code == 200, query.text
        assert query.json()["status"] == "completed"
        assert seen["query"] == "img-submit-9001"

        bad_id = client.get("/api/jimeng/tasks/bad..id", headers=EDITOR)
        assert bad_id.status_code == 400


def test_jimeng_query_result_normalizes_querying_status_to_running(monkeypatch):
    """即梦 CLI 进行中状态 gen_status=querying 必须归一化为 running（QIN-740）。"""
    seen = {}

    def fake_run(argv, endpoint, code, *, timeout_seconds=30):
        seen["argv"] = tuple(argv)
        return {
            "command": " ".join(argv),
            "returncode": 0,
            "stdout": json.dumps(
                {
                    "submit_id": "ae7c232f-7fab-45c0-a7c3-560575e68fb6",
                    "logid": "20261222190432198018000001126B594",
                    "gen_status": "querying",
                }
            ),
            "stderr": "",
        }

    monkeypatch.setattr(cli_runtime, "_run_dreamina_argv", fake_run)
    result = cli_runtime.jimeng_query_result("ae7c232f-7fab-45c0-a7c3-560575e68fb6")
    assert seen["argv"] == (
        "query_result",
        "--submit_id=ae7c232f-7fab-45c0-a7c3-560575e68fb6",
    )
    assert result["status"] == "running"
    assert cli_runtime._normalize_dreamina_status("querying") == "running"
    assert cli_runtime._normalize_dreamina_status("Querying") == "running"


@pytest.mark.parametrize(
    ("kwargs", "expected_subcommand", "expected_resolution"),
    [
        (
            {"prompt": "一只橘猫", "model_version": "seedance2.0", "duration": 5},
            "text2video",
            "720p",
        ),
        (
            {
                "prompt": "一只橘猫",
                "model_version": "seedance2.0",
                "duration": 5,
                "image_path": "/isolated/first.png",
            },
            "image2video",
            "720p",
        ),
        (
            {
                "prompt": "一只橘猫",
                "model_version": "seedance2.0",
                "duration": 5,
                "video_resolution": "1080p",
            },
            "text2video",
            "1080p",
        ),
        (
            {
                "prompt": "一只橘猫",
                "model_version": "seedance2.0",
                "duration": 5,
                "video_resolution": "4k",
            },
            "text2video",
            "720p",
        ),
    ],
)
def test_jimeng_submit_video_always_passes_video_resolution(
    monkeypatch, kwargs, expected_subcommand, expected_resolution
):
    """即梦 CLI 1.4.x 要求 --video_resolution 必填，未传或非法值回退 720p（QIN-742）。"""
    seen = {}

    def fake_run(argv, endpoint, code, *, timeout_seconds=30):
        seen["argv"] = tuple(argv)
        return {
            "command": " ".join(argv),
            "returncode": 0,
            "stdout": json.dumps(
                {
                    "submit_id": "768018b7-ffb0-465f-88cc-9e941b1b1a40",
                    "gen_status": "querying",
                }
            ),
            "stderr": "",
        }

    monkeypatch.setattr(cli_runtime, "_run_dreamina_argv", fake_run)
    result = cli_runtime.jimeng_submit_video(**kwargs)
    argv = seen["argv"]
    assert argv[0] == expected_subcommand
    assert f"--video_resolution={expected_resolution}" in argv
    assert "--poll=0" in argv
    assert result["submit_id"] == "768018b7-ffb0-465f-88cc-9e941b1b1a40"
    assert result["status"] == "running"


@pytest.mark.parametrize(
    ("catalog_model", "cli_model"),
    [
        ("seedance_2.0_fast_vip", "seedance2.0fast_vip"),
        ("seedance_2.0_vip", "seedance2.0_vip"),
        ("seedance_2.0_mini", "seedance2.0mini"),
        ("seedance_2.5", "seedance2.5"),
        ("seedance2.0", "seedance2.0"),
    ],
)
def test_jimeng_submit_video_normalizes_catalog_model_id_to_cli_model_version(
    monkeypatch, catalog_model, cli_model
):
    """即梦目录 ID 需归一化为 dreamina CLI 的 --model_version 写法（QIN-743）。"""
    seen = {}

    def fake_run(argv, endpoint, code, *, timeout_seconds=30):
        seen["argv"] = tuple(argv)
        return {
            "command": " ".join(argv),
            "returncode": 0,
            "stdout": json.dumps(
                {
                    "submit_id": "768018b7-ffb0-465f-88cc-9e941b1b1a40",
                    "gen_status": "querying",
                }
            ),
            "stderr": "",
        }

    monkeypatch.setattr(cli_runtime, "_run_dreamina_argv", fake_run)
    cli_runtime.jimeng_submit_video(
        prompt="一只橘猫",
        model_version=catalog_model,
        duration=5,
    )
    assert f"--model_version={cli_model}" in seen["argv"]
