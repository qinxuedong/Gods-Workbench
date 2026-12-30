"""QIN-825（Issue #1197）LibTV CLI 配置与多账户底座契约及高风险反证测试。

全部子进程均为隔离的本地 Python 假 CLI 夹具；零真实网络、零宿主 `~/.libtv` 副作用。
"""

from __future__ import annotations

import hashlib
import io
import json
import os
import stat
import sys
import threading
import time
import urllib.request
import zipfile
from datetime import UTC, datetime, timedelta
from pathlib import Path
from typing import Any

import pytest
from fastapi.testclient import TestClient

from gw.api.app import create_app
from gw.core import cli_install, cli_libtv, cli_profiles

GOVERNOR = {"Authorization": "Bearer qin825-governor", "X-User-Role": "governor"}
GOVERNOR_2 = {"Authorization": "Bearer qin825-governor-other", "X-User-Role": "governor"}
ADMIN = {"Authorization": "Bearer qin825-admin", "X-User-Role": "admin"}
EDITOR = {"Authorization": "Bearer qin825-editor", "X-User-Role": "editor"}
REVIEWER = {"Authorization": "Bearer qin825-reviewer", "X-User-Role": "reviewer"}
READONLY = {"Authorization": "Bearer qin825-readonly", "X-User-Role": "readonly"}

ALL_15_ENDPOINTS: list[tuple[str, str, dict[str, Any]]] = [
    ("GET", "/api/cli/libtv/status", {}),
    ("GET", "/api/cli/libtv/install", {}),
    ("POST", "/api/cli/libtv/install", {"json": {"confirmed": True, "action": "install"}}),
    ("POST", "/api/cli/libtv/install/cancel", {}),
    ("GET", "/api/cli/libtv/models", {"params": {"type": "video"}}),
    ("POST", "/api/cli/libtv/login/phone/start", {"json": {"profile_id": "p_test0001", "phone": "13800138000"}}),
    ("POST", "/api/cli/libtv/login/phone/verify", {"json": {"profile_id": "p_test0001", "phone": "13800138000", "code": "123456"}}),
    ("POST", "/api/cli/libtv/login/web/start", {"json": {"profile_id": "p_test0001"}}),
    ("GET", "/api/cli/libtv/login/web/status", {"params": {"profile_id": "p_test0001"}}),
    ("POST", "/api/cli/libtv/login/cancel", {"json": {"profile_id": "p_test0001"}}),
    ("POST", "/api/cli/libtv/logout", {"json": {"profile_id": "p_test0001", "confirmed": True}}),
    ("GET", "/api/cli/libtv/profiles", {}),
    ("POST", "/api/cli/libtv/profiles", {"json": {"expected_version": 0, "label": "工作号"}}),
    ("PATCH", "/api/cli/libtv/profiles/p_test0001", {"json": {"expected_version": 0, "label": "新名"}}),
    ("DELETE", "/api/cli/libtv/profiles/p_test0001", {"json": {"expected_version": 0, "confirmed": True}}),
]

_FAKE_CLI_SCRIPT = r"""
import json
import os
import sys
import time
from pathlib import Path

args = sys.argv[1:]
home = Path(os.environ.get("HOME") or os.environ.get("USERPROFILE") or ".")
cred_dir = home / ".libtv"
cred_file = cred_dir / "credentials.json"
state_file = home / ".fake_libtv_config.json"

def load_cfg():
    if state_file.is_file():
        return json.loads(state_file.read_text(encoding="utf-8"))
    return {}

cfg = load_cfg()
log_file = os.environ.get("FAKE_LOG_PATH") or cfg.get("log_path")
if log_file:
    entry = {
        "args": args,
        "home": str(home),
        "cwd": os.getcwd(),
        "libtv_token_present": "LIBTV_TOKEN" in os.environ,
        "libtv_version_present": "LIBTV_CLI_VERSION" in os.environ,
    }
    with open(log_file, "a", encoding="utf-8") as fh:
        fh.write(json.dumps(entry) + "\n")

if args == ["--version"]:
    if cfg.get("version_fail"):
        print("secret-version-error", flush=True)
        sys.exit(2)
    print(cfg.get("version", "1.2.2"), flush=True)
    sys.exit(0)

if args == ["status"]:
    if cfg.get("status_delay"):
        time.sleep(float(cfg["status_delay"]))
    if cfg.get("status_fail"):
        print("secret-status-raw-token=tok_secret_value", flush=True)
        sys.exit(3)
    if cfg.get("status_corrupt"):
        print("not-json-at-all!!!", flush=True)
        sys.exit(0)
    logged_in = cred_file.is_file()
    if cfg.get("force_logged_in") is not None:
        logged_in = bool(cfg["force_logged_in"])
    payload = {
        "cliVersion": cfg.get("version", "1.2.2"),
        "auth": {
            "loggedIn": logged_in,
            "tokenSource": "file" if logged_in else "none",
            "token": "tok_super_secret_should_never_leak",
            "phone": "13912345678",
            "credentialsFile": str(cred_file),
        },
        "binding": {},
    }
    print(json.dumps(payload), flush=True)
    sys.exit(0)

if len(args) >= 2 and args[0] == "model" and args[1] == "search":
    if cfg.get("record_call"):
        (home / "last_model_call.json").write_text(
            json.dumps({"argv": args, "has_libtv_token": "LIBTV_TOKEN" in os.environ}),
            encoding="utf-8",
        )
    if cfg.get("models_fail"):
        print("raw-models-error", flush=True)
        sys.exit(5)
    kind = args[3] if len(args) >= 4 else "video"
    items = cfg.get(f"models_{kind}", [{"key": f"{kind}-v1", "name": f"{kind} 模型 1", "type": kind}])
    print(json.dumps({"models": items}), flush=True)
    sys.exit(0)

if len(args) >= 2 and args[0] == "login" and args[1] == "phone":
    if "-p" in args:
        if cfg.get("phone_require_captcha") and "--captcha" not in args:
            print("captcha required", flush=True)
            sys.exit(1)
        if cfg.get("phone_fail"):
            print("sms rate limited", flush=True)
            sys.exit(4)
        print("code sent ok", flush=True)
        sys.exit(0)
    if "-c" in args:
        if cfg.get("verify_fail"):
            print("invalid sms code", flush=True)
            sys.exit(6)
        if not cfg.get("verify_skip_creds"):
            cred_dir.mkdir(parents=True, exist_ok=True)
            cred_file.write_text(json.dumps({"token": "tok_fake"}), encoding="utf-8")
        print("login ok", flush=True)
        sys.exit(0)

if args == ["login", "web"]:
    if cfg.get("web_delay_before_url"):
        time.sleep(float(cfg["web_delay_before_url"]))
    url = cfg.get("oauth_url", "https://www.liblib.art/oauth/authorize?state=abc123&redirect=http://127.0.0.1:4321/cb")
    print(f"Please open: {url}", flush=True)
    if cfg.get("web_wait_seconds"):
        time.sleep(float(cfg["web_wait_seconds"]))
    if cfg.get("web_succeed"):
        cred_dir.mkdir(parents=True, exist_ok=True)
        cred_file.write_text(json.dumps({"token": "tok_web"}), encoding="utf-8")
        sys.exit(0)
    sys.exit(7)

if args == ["logout"]:
    if cfg.get("logout_delay"):
        time.sleep(float(cfg["logout_delay"]))
    if cfg.get("logout_fail"):
        print("logout error", flush=True)
        sys.exit(8)
    if not cfg.get("logout_keep_creds") and cred_file.is_file():
        cred_file.unlink()
    print("logged out", flush=True)
    sys.exit(0)

print(f"unsupported args: {args}", flush=True)
sys.exit(9)
"""


def _write_fake_cli(bin_dir: Path) -> str:
    bin_dir.mkdir(parents=True, exist_ok=True)
    script = bin_dir / "fake_libtv.py"
    script.write_text(_FAKE_CLI_SCRIPT, encoding="utf-8")
    if os.name == "nt":
        wrapper = bin_dir / "libtv.cmd"
        wrapper.write_text(
            f'@echo off\r\n"{sys.executable}" "{script}" %*\r\n',
            encoding="utf-8",
        )
        return str(wrapper)
    wrapper = bin_dir / "libtv"
    wrapper.write_text(
        f'#!/bin/sh\nexec "{sys.executable}" "{script}" "$@"\n',
        encoding="utf-8",
    )
    wrapper.chmod(0o755)
    return str(wrapper)


def _set_profile_fake_cfg(profile_home: Path, cfg: dict[str, Any]) -> None:
    profile_home.mkdir(parents=True, exist_ok=True)
    (profile_home / ".fake_libtv_config.json").write_text(
        json.dumps(cfg), encoding="utf-8"
    )


def _build_zip_bytes(entries: list[tuple[str, bytes, int]]) -> bytes:
    """构造测试 zip；每项为 (name, data, unix_mode)。"""
    buf = io.BytesIO()
    with zipfile.ZipFile(buf, "w", compression=zipfile.ZIP_STORED) as zf:
        for name, data, mode in entries:
            info = zipfile.ZipInfo(name)
            # 保留原始成员名（避免 Windows 下 ZipInfo 把反斜杠归一化）并启用 DEFLATE 压缩
            info.filename = name
            info.compress_type = zipfile.ZIP_DEFLATED
            if mode:
                info.external_attr = (mode & 0xFFFF) << 16
            zf.writestr(info, data)
    return buf.getvalue()


@pytest.fixture()
def env_setup(tmp_path: Path, monkeypatch: pytest.MonkeyPatch):
    data_dir = tmp_path / "data"
    fake_home = tmp_path / "host_home"
    fake_home.mkdir(parents=True, exist_ok=True)
    monkeypatch.setenv("GW_RUNTIME_MODE", "test")
    monkeypatch.setenv("GW_AUTH_MODE", "local")
    monkeypatch.setenv("GW_DATA_DIR", str(data_dir))
    monkeypatch.setenv("GW_LOCAL_AUTH_DB", str(tmp_path / "auth" / "auth.sqlite3"))
    monkeypatch.setenv("GW_VIDEO_DATA_DIR", str(tmp_path / "video"))
    monkeypatch.delenv("GW_CLI_EXECUTION", raising=False)
    monkeypatch.setattr(cli_libtv, "_host_user_home", lambda: fake_home)
    monkeypatch.setattr(cli_libtv.shutil, "which", lambda _name: None)
    # 清理模块级内存控制器残留
    with cli_libtv._login_control:
        cli_libtv._active_logins.clear()
        cli_libtv._oauth_links.clear()
    with cli_libtv._owned_leases_lock:
        cli_libtv._owned_leases.clear()
    cli_libtv.prepare_startup()
    yield {
        "tmp": tmp_path,
        "data_dir": data_dir,
        "fake_home": fake_home,
    }
    cli_libtv.shutdown()


@pytest.fixture()
def client(env_setup: dict[str, Path]):
    with TestClient(create_app()) as tc:
        yield tc


@pytest.fixture()
def fake_cli(env_setup: dict[str, Path], monkeypatch: pytest.MonkeyPatch) -> str:
    exe = _write_fake_cli(env_setup["tmp"] / "bin")
    monkeypatch.setattr(cli_libtv.shutil, "which", lambda name: exe if name == "libtv" else None)
    return exe


def _create_profile(client: TestClient, label: str = "测试档案") -> tuple[str, int]:
    listing = client.get("/api/cli/libtv/profiles", headers=GOVERNOR).json()
    res = client.post(
        "/api/cli/libtv/profiles",
        headers=GOVERNOR,
        json={"expected_version": listing["version"], "label": label},
    )
    assert res.status_code == 201, res.text
    body = res.json()
    return body["profile"]["profile_id"], body["version"]


def _profile_home(data_dir: Path, profile_id: str) -> Path:
    return data_dir / "cli_profiles" / "libtv" / profile_id / "home"


# ---------------------------------------------------------------------------
# 1. 权限门禁与私有响应头（AC6 + PM 拍板口径）
# ---------------------------------------------------------------------------


def test_all_15_routes_require_governance_and_set_no_store(client: TestClient):
    for method, path, kwargs in ALL_15_ENDPOINTS:
        unauth = client.request(method, path, **kwargs)
        assert unauth.status_code == 401, (method, path, unauth.text)
        for denied in (READONLY, EDITOR, REVIEWER):
            resp = client.request(method, path, headers=denied, **kwargs)
            assert resp.status_code == 403, (method, path, denied, resp.text)
    # governor 与 admin 在未开 GW_CLI_EXECUTION 与未启用 cli_setup 时均可访问
    for headers in (GOVERNOR, ADMIN):
        r1 = client.get("/api/cli/libtv/status", headers=headers)
        r2 = client.get("/api/cli/libtv/install", headers=headers)
        r3 = client.get("/api/cli/libtv/profiles", headers=headers)
        for resp in (r1, r2, r3):
            assert resp.status_code == 200, resp.text
            assert "no-store" in resp.headers.get("cache-control", "")


def test_existing_discovery_probe_install_boundaries_preserved(
    client: TestClient, env_setup: dict[str, Path]
):
    disc = client.get("/api/cli/discovery/libtv", headers=EDITOR)
    assert disc.status_code == 200
    assert disc.json() == {
        "provider": "libtv",
        "command": "libtv",
        "installed": False,
        "executable": None,
        "logged_in": None,
        "location": "server",
    }
    assert client.post("/api/cli/probe/libtv", headers=EDITOR).status_code == 400
    assert (
        client.post(
            "/api/cli/install/libtv", headers=GOVERNOR, json={"confirmed": True}
        ).status_code
        == 404
    )


# ---------------------------------------------------------------------------
# 2. 受控安装/升级/取消与安全校验（AC1）
# ---------------------------------------------------------------------------


def test_install_plan_and_guards(
    client: TestClient, env_setup: dict[str, Path], monkeypatch: pytest.MonkeyPatch
):
    plan = client.get("/api/cli/libtv/install", headers=GOVERNOR)
    assert plan.status_code == 200
    body = plan.json()
    assert body["target_version"] == "1.2.2"
    assert body["install_dir_label"] == "cli_tools/libtv/1.2.2"
    assert str(env_setup["data_dir"]) not in json.dumps(body)
    assert "no-store" in plan.headers.get("cache-control", "")

    # 未支持平台返回 400 CLI_PLATFORM_UNSUPPORTED
    monkeypatch.setattr(cli_libtv, "_manifest_entry", lambda: None)
    resp = client.post(
        "/api/cli/libtv/install",
        headers=GOVERNOR,
        json={"confirmed": True, "action": "install"},
    )
    assert resp.status_code == 400
    assert resp.json()["detail"]["code"] == "CLI_PLATFORM_UNSUPPORTED"


def test_install_already_found_and_upgrade_guards(
    client: TestClient, env_setup: dict[str, Path], fake_cli: str, monkeypatch: pytest.MonkeyPatch
):
    _set_profile_fake_cfg(env_setup["fake_home"], {"version": "1.2.2"})
    monkeypatch.setattr(
        cli_libtv,
        "_manifest_entry",
        lambda: {
            "url": "https://liblibai-web-static.liblib.cloud/cli/1.2.2/test.zip",
            "size": 100,
            "sha256": "0" * 64,
            "exe": "libtv.exe" if os.name == "nt" else "libtv",
        },
    )
    r_install = client.post(
        "/api/cli/libtv/install",
        headers=GOVERNOR,
        json={"confirmed": True, "action": "install"},
    )
    assert r_install.status_code == 409
    assert r_install.json()["detail"]["code"] == "CLI_ALREADY_FOUND"

    r_upgrade = client.post(
        "/api/cli/libtv/install",
        headers=GOVERNOR,
        json={"confirmed": True, "action": "upgrade"},
    )
    assert r_upgrade.status_code == 409
    assert r_upgrade.json()["detail"]["code"] == "CLI_ALREADY_UP_TO_DATE"


def test_download_fixed_verified_rejects_untrusted_and_does_not_touch_gemini_state(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
):
    original_gemini = dict(cli_install._gemini_state)
    payload = b"hello-libtv"
    digest = hashlib.sha256(payload).hexdigest()

    # HTTP / 非白名单主机 / 内嵌凭据
    for bad_url in (
        "http://liblibai-web-static.liblib.cloud/cli/1.2.2/a.zip",
        "https://evil.example/a.zip",
        "https://user:pass@liblibai-web-static.liblib.cloud/cli/1.2.2/a.zip",
    ):
        with pytest.raises(OSError):
            cli_install.download_fixed_verified(
                bad_url,
                tmp_path / "bad.zip",
                algorithm="sha256",
                expected_digest=digest,
                allowed_hosts={"liblibai-web-static.liblib.cloud"},
                max_bytes=1024,
            )

    # 重定向到非白名单域名
    redirector = cli_install._SafeRedirect({"liblibai-web-static.liblib.cloud"})
    with pytest.raises(OSError):
        redirector.redirect_request(
            urllib.request.Request("https://liblibai-web-static.liblib.cloud/x"),
            None,
            302,
            "Found",
            {},
            "https://evil.example/y",
        )

    # 模拟下载成功与摘要/大小失败
    class _FakeResp:
        def __init__(self, data: bytes, url: str):
            self._buf = io.BytesIO(data)
            self._url = url

        def read(self, n: int = -1) -> bytes:
            return self._buf.read(n)

        def geturl(self) -> str:
            return self._url

        def __enter__(self):
            return self

        def __exit__(self, *args):
            return False

    class _FakeOpener:
        def __init__(self, data: bytes):
            self._data = data

        def open(self, req, timeout=20):
            return _FakeResp(self._data, req.full_url)

    monkeypatch.setattr(
        cli_install.urllib.request, "build_opener", lambda *_a, **_k: _FakeOpener(payload)
    )
    with pytest.raises(OSError):
        cli_install.download_fixed_verified(
            "https://liblibai-web-static.liblib.cloud/cli/1.2.2/ok.zip",
            tmp_path / "wrong_sha.zip",
            algorithm="sha256",
            expected_digest="f" * 64,
            allowed_hosts={"liblibai-web-static.liblib.cloud"},
            max_bytes=1024,
        )
    assert not (tmp_path / "wrong_sha.zip").exists()

    with pytest.raises(OSError):
        cli_install.download_fixed_verified(
            "https://liblibai-web-static.liblib.cloud/cli/1.2.2/ok.zip",
            tmp_path / "wrong_size.zip",
            algorithm="sha256",
            expected_digest=digest,
            expected_size=len(payload) + 1,
            allowed_hosts={"liblibai-web-static.liblib.cloud"},
            max_bytes=1024,
        )
    assert not (tmp_path / "wrong_size.zip").exists()

    target = tmp_path / "ok.zip"
    progress_calls: list[int] = []
    cli_install.download_fixed_verified(
        "https://liblibai-web-static.liblib.cloud/cli/1.2.2/ok.zip",
        target,
        algorithm="sha256",
        expected_digest=digest,
        expected_size=len(payload),
        allowed_hosts={"liblibai-web-static.liblib.cloud"},
        max_bytes=1024,
        on_progress=progress_calls.append,
    )
    assert target.read_bytes() == payload
    assert progress_calls == [len(payload)]
    assert dict(cli_install._gemini_state) == original_gemini


@pytest.mark.parametrize(
    "case_name,entries,kwargs",
    [
        ("traversal", [("../escape.txt", b"x", 0o100644)], {}),
        ("absolute", [("/etc/passwd", b"x", 0o100644)], {}),
        ("symlink", [("link", b"target", stat.S_IFLNK | 0o777)], {}),
        ("too_deep", [("a/b/c/d/e/f/g/h/i.txt", b"x", 0o100644)], {"max_depth": 8}),
        ("too_many", [(f"f{i}.txt", b"x", 0o100644) for i in range(5)], {"max_members": 4}),
        ("total_bytes", [("big.bin", b"0" * 2048, 0o100644)], {"max_total_bytes": 1024}),
        ("zip_bomb_ratio", [("bomb.bin", b"A" * 50_000, 0o100644)], {"max_ratio": 10}),
    ],
)
def test_extract_zip_safe_rejects_malicious_archives(
    tmp_path: Path, case_name: str, entries: list[tuple[str, bytes, int]], kwargs: dict[str, Any]
):
    archive = tmp_path / f"{case_name}.zip"
    archive.write_bytes(_build_zip_bytes(entries))
    with pytest.raises(OSError):
        cli_install.extract_zip_safe(archive, tmp_path / f"out-{case_name}", **kwargs)


def test_extract_zip_safe_rejects_backslash_member_name(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
):
    # Windows 下 Python zipfile 读取时会自动把 '\' 归一化为 '/'，此处直接验证成员名防护分支
    archive = tmp_path / "backslash.zip"
    archive.write_bytes(_build_zip_bytes([("ok.txt", b"x", 0o100644)]))
    bad_info = zipfile.ZipInfo("ok.txt")
    bad_info.filename = "a\\b.txt"
    monkeypatch.setattr(zipfile.ZipFile, "infolist", lambda _self: [bad_info])
    with pytest.raises(OSError):
        cli_install.extract_zip_safe(archive, tmp_path / "out-backslash")


def test_managed_install_integrity_and_startup_recovery(
    env_setup: dict[str, Path], monkeypatch: pytest.MonkeyPatch
):
    exe_name = "libtv.exe" if os.name == "nt" else "libtv"
    zip_data = _build_zip_bytes([(exe_name, b"binary-content", 0o100755)])
    entry = {
        "url": "https://liblibai-web-static.liblib.cloud/cli/1.2.2/test.zip",
        "size": len(zip_data),
        "sha256": hashlib.sha256(zip_data).hexdigest(),
        "exe": exe_name,
    }
    monkeypatch.setattr(cli_libtv, "_manifest_entry", lambda: entry)
    root = env_setup["data_dir"] / "cli_tools" / "libtv" / "1.2.2"
    root.mkdir(parents=True)
    (root / "package.zip").write_bytes(zip_data)
    (root / exe_name).write_bytes(b"binary-content")
    assert cli_libtv.managed_installed_path() == str(root / exe_name)

    # 篡改后必须 fail-closed
    (root / exe_name).write_bytes(b"tampered")
    assert cli_libtv.managed_installed_path() is None

    # 恢复后额外塞入未知文件也必须 fail-closed
    (root / exe_name).write_bytes(b"binary-content")
    (root / "unexpected.txt").write_text("x", encoding="utf-8")
    assert cli_libtv.managed_installed_path() is None

    # 模拟安装中断残留与 staging 目录
    stage = env_setup["data_dir"] / "cli_tools" / "libtv" / "libtv-stage-crash"
    stage.mkdir(parents=True)
    cli_libtv._write_install_state({"state": "running", "message": "downloading"})
    cli_libtv.recover_on_startup()
    assert not stage.exists()
    assert cli_libtv.install_status()["state"] == "interrupted"


# ---------------------------------------------------------------------------
# 3. 环境探测、模型目录、env 隔离（AC2 / AC3）
# ---------------------------------------------------------------------------


def test_status_overview_and_env_sanitization(
    client: TestClient, env_setup: dict[str, Path], fake_cli: str, monkeypatch: pytest.MonkeyPatch
):
    log_path = env_setup["tmp"] / "cli.log"
    monkeypatch.setenv("LIBTV_TOKEN", "should_be_stripped")
    monkeypatch.setenv("LIBTV_CLI_VERSION", "9.9.9")
    monkeypatch.setenv("FAKE_LOG_PATH", str(log_path))

    # 未登录（通过配置文件传递 log_path，因为最小 env 白名单会剥离未知环境变量）
    _set_profile_fake_cfg(
        env_setup["fake_home"], {"version": "1.2.2", "log_path": str(log_path)}
    )
    r_out = client.get("/api/cli/libtv/status", headers=GOVERNOR)
    assert r_out.status_code == 200, r_out.text
    body = r_out.json()
    assert body["state"] == "ready_logged_out"
    assert body["executable_kind"] == "path"
    assert body["logged_in"] is False
    assert body["read_only"] is True
    assert "tok_super_secret" not in r_out.text
    assert "13912345678" not in r_out.text
    assert str(env_setup["fake_home"]) not in r_out.text

    # 验证 LIBTV_TOKEN / LIBTV_CLI_VERSION 已被剥离
    logged = [json.loads(line) for line in log_path.read_text(encoding="utf-8").splitlines()]
    assert logged
    assert all(not row["libtv_token_present"] and not row["libtv_version_present"] for row in logged)

    # 已登录 + 旧版本 upgrade_available
    (env_setup["fake_home"] / ".libtv").mkdir(parents=True, exist_ok=True)
    (env_setup["fake_home"] / ".libtv" / "credentials.json").write_text("{}", encoding="utf-8")
    _set_profile_fake_cfg(env_setup["fake_home"], {"version": "1.1.0"})
    monkeypatch.setattr(
        cli_libtv,
        "_manifest_entry",
        lambda: {
            "url": "https://liblibai-web-static.liblib.cloud/cli/1.2.2/test.zip",
            "size": 100,
            "sha256": "0" * 64,
            "exe": "libtv.exe" if os.name == "nt" else "libtv",
        },
    )
    r_upg = client.get("/api/cli/libtv/status", headers=GOVERNOR)
    assert r_upg.status_code == 200
    assert r_upg.json()["state"] == "upgrade_available"
    assert r_upg.json()["upgrade_available"] is True
    assert r_upg.json()["logged_in"] is True
    assert r_upg.json()["token_source"] == "file"  # noqa: S105  # 测试用例固定占位凭据或常量，非真实密钥

    # status 失败 / 损坏 JSON → 503，不回显原始输出
    _set_profile_fake_cfg(env_setup["fake_home"], {"version": "1.2.2", "status_fail": True})
    r_fail = client.get("/api/cli/libtv/status", headers=GOVERNOR)
    assert r_fail.status_code == 503
    assert "tok_secret_value" not in r_fail.text

    _set_profile_fake_cfg(env_setup["fake_home"], {"version": "1.2.2", "status_corrupt": True})
    r_corrupt = client.get("/api/cli/libtv/status", headers=GOVERNOR)
    assert r_corrupt.status_code == 503


def test_status_degrades_and_ops_blocked_during_install(
    client: TestClient, env_setup: dict[str, Path], fake_cli: str
):
    lease = cli_profiles.acquire_provider_lock("libtv", op="install", hard_timeout_sec=120)
    try:
        r_status = client.get("/api/cli/libtv/status", headers=GOVERNOR)
        assert r_status.status_code == 200
        assert r_status.json()["state"] == "installing"
        r_models = client.get("/api/cli/libtv/models", params={"type": "video"}, headers=GOVERNOR)
        assert r_models.status_code == 409
        assert r_models.json()["detail"]["code"] == "CLI_INSTALL_IN_PROGRESS"
    finally:
        lease.release()


def test_models_success_failure_no_cache_and_validation(
    client: TestClient, env_setup: dict[str, Path], fake_cli: str
):
    bad = client.get("/api/cli/libtv/models", params={"type": "audio"}, headers=GOVERNOR)
    assert bad.status_code == 400

    _set_profile_fake_cfg(env_setup["fake_home"], {"models_fail": True})
    r_fail = client.get("/api/cli/libtv/models", params={"type": "video"}, headers=GOVERNOR)
    assert r_fail.status_code == 503
    assert "raw-models-error" not in r_fail.text

    _set_profile_fake_cfg(
        env_setup["fake_home"],
        {"models_video": [{"key": "vid-1", "name": "视频一"}]},
    )
    r_ok = client.get("/api/cli/libtv/models", params={"type": "video"}, headers=GOVERNOR)
    assert r_ok.status_code == 200
    assert r_ok.json() == [{"key": "vid-1", "name": "视频一", "type": "video"}]


# ---------------------------------------------------------------------------
# 4. 档案管理 CRUD、CAS 与默认回退（AC5）
# ---------------------------------------------------------------------------


def test_profiles_crud_cas_and_default_fallback(client: TestClient, env_setup: dict[str, Path]):
    r0 = client.get("/api/cli/libtv/profiles", headers=GOVERNOR)
    assert r0.status_code == 200
    assert r0.json()["version"] == 0
    assert r0.json()["default_profile_id"] == "default"
    assert r0.json()["profiles"][0]["is_default"] is True

    # default 不可改名不可删
    assert (
        client.patch(
            "/api/cli/libtv/profiles/default",
            headers=GOVERNOR,
            json={"expected_version": 0, "label": "改名"},
        ).status_code
        == 400
    )
    r_del_default = client.request(
        "DELETE",
        "/api/cli/libtv/profiles/default",
        headers=GOVERNOR,
        json={"expected_version": 0, "confirmed": True},
    )
    assert r_del_default.status_code == 400
    assert r_del_default.json()["detail"]["code"] == "CLI_PROFILE_DEFAULT_PROTECTED"

    # 创建
    pid, ver = _create_profile(client, "工作室A")
    assert ver == 1
    assert (_profile_home(env_setup["data_dir"], pid)).is_dir()

    # CAS 冲突
    conflict = client.patch(
        f"/api/cli/libtv/profiles/{pid}",
        headers=GOVERNOR,
        json={"expected_version": 0, "label": "过期"},
    )
    assert conflict.status_code == 409
    assert conflict.json()["detail"]["code"] == "VERSION_CONFLICT"
    assert conflict.json()["detail"]["expected_version"] == 0
    assert conflict.json()["detail"]["current_version"] == 1

    # 改名并设为默认（单次版本 +1）
    r_patch = client.patch(
        f"/api/cli/libtv/profiles/{pid}",
        headers=GOVERNOR,
        json={"expected_version": ver, "label": "主号", "set_default": True},
    )
    assert r_patch.status_code == 200, r_patch.text
    assert r_patch.json()["version"] == ver + 1
    assert r_patch.json()["default_profile_id"] == pid
    assert r_patch.json()["profile"]["label"] == "主号"
    assert r_patch.json()["profile"]["is_default"] is True

    # 删除当前默认托管档案 → 原子回退 default
    r_del = client.request(
        "DELETE",
        f"/api/cli/libtv/profiles/{pid}",
        headers=GOVERNOR,
        json={"expected_version": ver + 1, "confirmed": True},
    )
    assert r_del.status_code == 200, r_del.text
    assert r_del.json()["default_profile_id"] == "default"
    assert r_del.json()["deleted_profile_id"] == pid
    assert not (env_setup["data_dir"] / "cli_profiles" / "libtv" / pid).exists()

    # 不存在档案 404
    r_missing = client.request(
        "DELETE",
        "/api/cli/libtv/profiles/p_missing1",
        headers=GOVERNOR,
        json={"expected_version": r_del.json()["version"], "confirmed": True},
    )
    assert r_missing.status_code == 404
    assert r_missing.json()["detail"]["code"] == "CLI_PROFILE_NOT_FOUND"


# ---------------------------------------------------------------------------
# 5. §9.2 高风险反证测试（全部 5 组）
# ---------------------------------------------------------------------------


def test_proof1_os_gate_no_aba_lock_protocol(env_setup: dict[str, Path]):
    lock_path, gate_path = cli_profiles.profile_lock_paths("libtv", "p_lock0001")

    # 1a. PID 复用判死（同 PID 但不同 process_create_time_ns）
    real_created = cli_profiles._self_process_create_time_ns()
    stale_record = {
        "owner_token": "old_token_pid_reuse",
        "pid": os.getpid(),
        "process_create_time_ns": (real_created or 1000) + 999999,
        "boot_id": cli_profiles._boot_id(),
        "op": "old",
        "heartbeat_at": cli_profiles._now_iso(),
        "heartbeat_ttl_sec": 30,
        "hard_timeout_sec": 60,
    }
    cli_profiles._write_lock_record(lock_path, stale_record)
    taken = cli_profiles.acquire_lock(lock_path, gate_path, op="new", profile_id="p_lock0001")
    assert taken is not None
    assert taken.owner_token != "old_token_pid_reuse"  # noqa: S105  # 测试用例固定占位凭据或常量，非真实密钥
    taken.release()

    # 1b. boot_id 不一致判死
    boot_record = {
        **stale_record,
        "owner_token": "old_boot",
        "process_create_time_ns": real_created,
        "boot_id": "boot-completely-different",
    }
    cli_profiles._write_lock_record(lock_path, boot_record)
    taken2 = cli_profiles.acquire_lock(lock_path, gate_path, op="after_boot", profile_id="p_lock0001")
    assert taken2 is not None
    taken2.release()

    # 1c. 锁 JSON 截断/损坏恢复
    lock_path.write_text("{truncated-json", encoding="utf-8")
    taken3 = cli_profiles.acquire_lock(lock_path, gate_path, op="recover_corrupt", profile_id="p_lock0001")
    assert taken3 is not None
    taken3.release()

    # 1d. 存活但心跳超 30s 且超 hard_timeout_sec 绝不接管
    expired_alive = {
        "owner_token": "alive_but_unresponsive",
        "pid": os.getpid(),
        "process_create_time_ns": real_created,
        "boot_id": cli_profiles._boot_id(),
        "op": "stuck",
        "heartbeat_at": (datetime.now(UTC) - timedelta(seconds=120)).isoformat().replace("+00:00", "Z"),
        "heartbeat_ttl_sec": 30,
        "hard_timeout_sec": 10,
    }
    cli_profiles._write_lock_record(lock_path, expired_alive)
    with pytest.raises(cli_profiles.CleanroomException) as exc:
        cli_profiles.acquire_lock(lock_path, gate_path, op="steal", profile_id="p_lock0001")
    assert exc.value.code == "CLI_LOCK_HOLDER_ALIVE"
    assert json.loads(lock_path.read_text(encoding="utf-8"))["owner_token"] == "alive_but_unresponsive"  # noqa: S105  # 测试用例固定占位凭据或常量，非真实密钥

    # 1e. 双竞争者并发抢占陈旧锁唯一赢家
    lock_path.write_text("{corrupt", encoding="utf-8")
    barrier = threading.Barrier(2)
    outcomes: list[Any] = []
    outcomes_lock = threading.Lock()

    def contender(name: str) -> None:
        barrier.wait()
        try:
            lease = cli_profiles.acquire_lock(lock_path, gate_path, op=name, profile_id="p_lock0001")
            with outcomes_lock:
                outcomes.append(("won", lease))
        except cli_profiles.CleanroomException as err:
            with outcomes_lock:
                outcomes.append(("lost", err.code))

    t1 = threading.Thread(target=contender, args=("c1",))
    t2 = threading.Thread(target=contender, args=("c2",))
    t1.start()
    t2.start()
    t1.join(timeout=5)
    t2.join(timeout=5)
    winners = [item[1] for item in outcomes if item[0] == "won"]
    losers = [item[1] for item in outcomes if item[0] == "lost"]
    assert len(winners) == 1 and len(losers) == 1
    assert losers[0] in {"CLI_LOCK_HOLDER_ALIVE", "CLI_LOCK_BUSY"}
    winner_lease = winners[0]

    # 1f. 过时心跳/释放因 owner_token 不符绝不覆盖或误删新锁
    stale_lease = cli_profiles.LockLease(
        lock_path, gate_path, "obsolete_token", {"op": "old", "profile_id": "p_lock0001"}
    )
    assert stale_lease.heartbeat() is False
    assert stale_lease.release() is False
    current = json.loads(lock_path.read_text(encoding="utf-8"))
    assert current["owner_token"] == winner_lease.owner_token
    assert winner_lease.release() is True
    assert not lock_path.exists()


def test_proof2_external_l2_lock_and_delete_concurrency(
    client: TestClient, env_setup: dict[str, Path], fake_cli: str, monkeypatch: pytest.MonkeyPatch
):
    pid, ver = _create_profile(client, "并发删除")
    profile_dir = env_setup["data_dir"] / "cli_profiles" / "libtv" / pid

    # 档案目录内部不存在任何锁文件
    inside_locks = [
        p for p in profile_dir.rglob("*") if p.suffix in {".lock", ".gate", ".reclaim"}
    ]
    assert inside_locks == []

    # 外部 L2 占用期间并发 DELETE / status / models / login / logout 全返 409 CLI_PROFILE_BUSY
    external_lease = cli_profiles.acquire_profile_lock("libtv", pid, op="external_holder")
    try:
        r_del = client.request(
            "DELETE",
            f"/api/cli/libtv/profiles/{pid}",
            headers=GOVERNOR,
            json={"expected_version": ver, "confirmed": True},
        )
        assert r_del.status_code == 409
        assert r_del.json()["detail"]["code"] == "CLI_PROFILE_BUSY"
        # 且未误写 deleting tombstone
        meta = cli_profiles.read_metadata("libtv")
        rec = next(item for item in meta["profiles"] if item["profile_id"] == pid)
        assert rec["status"] == "active"

        r_status = client.get("/api/cli/libtv/status", params={"profile_id": pid}, headers=GOVERNOR)
        assert r_status.status_code == 409
        assert r_status.json()["detail"]["code"] == "CLI_PROFILE_BUSY"

        r_models = client.get(
            "/api/cli/libtv/models", params={"profile_id": pid, "type": "video"}, headers=GOVERNOR
        )
        assert r_models.status_code == 409
        assert r_models.json()["detail"]["code"] == "CLI_PROFILE_BUSY"
    finally:
        external_lease.release()

    # rmtree 失败时保留 deleting tombstone、释放外部 L2、返回 503 CLI_PROFILE_DELETE_INCOMPLETE
    real_rmtree = cli_profiles.shutil.rmtree

    def fail_rmtree(_path, *args, **kwargs):
        raise OSError("file busy")

    monkeypatch.setattr(cli_profiles.shutil, "rmtree", fail_rmtree)
    r_inc = client.request(
        "DELETE",
        f"/api/cli/libtv/profiles/{pid}",
        headers=GOVERNOR,
        json={"expected_version": ver, "confirmed": True},
    )
    assert r_inc.status_code == 503
    assert r_inc.json()["detail"]["code"] == "CLI_PROFILE_DELETE_INCOMPLETE"
    lock_path, gate_path = cli_profiles.profile_lock_paths("libtv", pid)
    assert not cli_profiles.is_lock_held_alive(lock_path, gate_path)
    meta_after = cli_profiles.read_metadata("libtv")
    rec_after = next(item for item in meta_after["profiles"] if item["profile_id"] == pid)
    assert rec_after["status"] == "deleting"

    # 恢复 rmtree 后重试删除成功并移除 tombstone、释放外部 L2
    monkeypatch.setattr(cli_profiles.shutil, "rmtree", real_rmtree)
    r_retry = client.request(
        "DELETE",
        f"/api/cli/libtv/profiles/{pid}",
        headers=GOVERNOR,
        json={"expected_version": meta_after["version"], "confirmed": True},
    )
    assert r_retry.status_code == 200, r_retry.text
    assert not profile_dir.exists()
    assert not cli_profiles.is_lock_held_alive(lock_path, gate_path)


def test_proof3_concurrent_create_and_orphan_recovery(
    client: TestClient, env_setup: dict[str, Path], monkeypatch: pytest.MonkeyPatch
):
    # 3a. 模拟 POST /profiles 创建阶段延迟 >2s，同时并发 GET /profiles 与 recover_on_startup()
    orig_ensure = cli_profiles.ensure_managed_profile_dirs
    dir_created = threading.Event()

    def slow_ensure(provider: str, profile_id: str):
        home, workspace = orig_ensure(provider, profile_id)
        dir_created.set()
        time.sleep(2.1)
        return home, workspace

    monkeypatch.setattr(cli_profiles, "ensure_managed_profile_dirs", slow_ensure)
    created_holder: dict[str, Any] = {}

    def creator() -> None:
        created_holder["resp"] = client.post(
            "/api/cli/libtv/profiles",
            headers=GOVERNOR,
            json={"expected_version": 0, "label": "慢创建"},
        )

    thread = threading.Thread(target=creator)
    thread.start()
    assert dir_created.wait(timeout=3.0)
    # 延迟期间发起 GET /profiles，必须等 L3 完成后返回，不得误删创建中的档案
    listing = client.get("/api/cli/libtv/profiles", headers=GOVERNOR)
    thread.join(timeout=6.0)
    assert created_holder["resp"].status_code == 201
    new_pid = created_holder["resp"].json()["profile"]["profile_id"]
    assert listing.status_code == 200
    assert any(p["profile_id"] == new_pid for p in listing.json()["profiles"])
    assert (env_setup["data_dir"] / "cli_profiles" / "libtv" / new_pid / "home").is_dir()
    monkeypatch.setattr(cli_profiles, "ensure_managed_profile_dirs", orig_ensure)

    # 3b. 模拟建目录后 CAS 前崩溃遗留的空孤儿目录 → 自动清理
    empty_orphan = env_setup["data_dir"] / "cli_profiles" / "libtv" / "p_orphan01"
    (empty_orphan / "home").mkdir(parents=True)
    (empty_orphan / "workspace").mkdir(parents=True)

    # 3c. 非空未知目录 → 绝不自动删除，且 warnings 含 CLI_PROFILE_ORPHAN_DIR（无绝对路径）
    nonempty_orphan = env_setup["data_dir"] / "cli_profiles" / "libtv" / "p_orphan02"
    (nonempty_orphan / "home").mkdir(parents=True)
    (nonempty_orphan / "home" / "note.txt").write_text("keep-me", encoding="utf-8")

    r_after = client.get("/api/cli/libtv/profiles", headers=GOVERNOR)
    assert r_after.status_code == 200
    assert not empty_orphan.exists()
    assert (nonempty_orphan / "home" / "note.txt").is_file()
    warnings = r_after.json()["warnings"]
    assert any("CLI_PROFILE_ORPHAN_DIR" in w for w in warnings)
    assert str(env_setup["data_dir"]) not in json.dumps(warnings)


def test_proof4_default_profile_readonly_boundary(
    client: TestClient, env_setup: dict[str, Path], fake_cli: str
):
    host_libtv = env_setup["fake_home"] / ".libtv"
    assert not host_libtv.exists()

    for method, path, payload in (
        ("POST", "/api/cli/libtv/login/phone/start", {"profile_id": "default", "phone": "13800138000"}),
        ("POST", "/api/cli/libtv/login/phone/verify", {"profile_id": "default", "phone": "13800138000", "code": "123456"}),
        ("POST", "/api/cli/libtv/login/web/start", {"profile_id": "default"}),
        ("POST", "/api/cli/libtv/logout", {"profile_id": "default", "confirmed": True}),
    ):
        resp = client.request(method, path, headers=GOVERNOR, json=payload)
        assert resp.status_code == 400, (path, resp.text)
        assert resp.json()["detail"]["code"] == "CLI_PROFILE_DEFAULT_READONLY"
    assert not host_libtv.exists()

    # 已有真实 ~/.libtv/credentials.json 也绝不被 logout 删除
    host_libtv.mkdir(parents=True)
    creds = host_libtv / "credentials.json"
    creds.write_text('{"keep":"yes"}', encoding="utf-8")
    r_logout = client.post(
        "/api/cli/libtv/logout",
        headers=GOVERNOR,
        json={"profile_id": "default", "confirmed": True},
    )
    assert r_logout.status_code == 400
    assert creds.read_text(encoding="utf-8") == '{"keep":"yes"}'


def test_proof5_phone_login_lifecycle_and_oauth_cancel_no_deadlock(
    client: TestClient, env_setup: dict[str, Path], fake_cli: str
):
    pid, ver = _create_profile(client, "手机登录号")
    home = _profile_home(env_setup["data_dir"], pid)

    # 5a. captcha_required → 带 captcha 重发 → code_sent
    _set_profile_fake_cfg(home, {"phone_require_captcha": True})
    r_cap = client.post(
        "/api/cli/libtv/login/phone/start",
        headers=GOVERNOR,
        json={"profile_id": pid, "phone": "13800138000"},
    )
    assert r_cap.status_code == 200, r_cap.text
    assert r_cap.json()["state"] == "captcha_required"
    assert r_cap.json()["captcha_required"] is True
    assert "13800138000" not in r_cap.text

    r_sent = client.post(
        "/api/cli/libtv/login/phone/start",
        headers=GOVERNOR,
        json={"profile_id": pid, "phone": "13800138000", "captcha": "cap-xyz"},
    )
    assert r_sent.status_code == 200, r_sent.text
    assert r_sent.json()["state"] == "code_sent"
    assert r_sent.json()["code_expires_at"]
    job_id = r_sent.json()["job_id"]
    state_disk = (
        env_setup["data_dir"] / "cli_profiles" / "libtv" / pid / "login_state.json"
    ).read_text(encoding="utf-8")
    assert "13800138000" not in state_disk and "cap-xyz" not in state_disk

    # 被动等待期间 L2 已释放，允许其他主体读取失败 403，本人可取消
    r_other_cancel = client.post(
        "/api/cli/libtv/login/cancel",
        headers=GOVERNOR_2,
        json={"profile_id": pid, "job_id": job_id},
    )
    assert r_other_cancel.status_code == 403
    assert r_other_cancel.json()["detail"]["code"] == "CLI_LOGIN_CANCEL_FORBIDDEN"

    r_bad_job = client.post(
        "/api/cli/libtv/login/cancel",
        headers=GOVERNOR,
        json={"profile_id": pid, "job_id": "job_wrong"},
    )
    assert r_bad_job.status_code == 409
    assert r_bad_job.json()["detail"]["code"] == "CLI_LOGIN_JOB_MISMATCH"

    r_cancel = client.post(
        "/api/cli/libtv/login/cancel",
        headers=GOVERNOR,
        json={"profile_id": pid, "job_id": job_id},
    )
    assert r_cancel.status_code == 200
    assert r_cancel.json()["state"] == "cancelled"

    # 5b. code_sent → 重发 → 模拟过期 → 400 CLI_LOGIN_CODE_EXPIRED + timeout
    r_sent2 = client.post(
        "/api/cli/libtv/login/phone/start",
        headers=GOVERNOR,
        json={"profile_id": pid, "phone": "13800138000", "captcha": "cap-2"},
    )
    assert r_sent2.json()["state"] == "code_sent"
    state_path = env_setup["data_dir"] / "cli_profiles" / "libtv" / pid / "login_state.json"
    payload = json.loads(state_path.read_text(encoding="utf-8"))
    payload["code_expires_at"] = (datetime.now(UTC) - timedelta(seconds=5)).isoformat().replace("+00:00", "Z")
    state_path.write_text(json.dumps(payload), encoding="utf-8")

    r_exp = client.post(
        "/api/cli/libtv/login/phone/verify",
        headers=GOVERNOR,
        json={"profile_id": pid, "phone": "13800138000", "code": "123456"},
    )
    assert r_exp.status_code == 400
    assert r_exp.json()["detail"]["code"] == "CLI_LOGIN_CODE_EXPIRED"
    assert json.loads(state_path.read_text(encoding="utf-8"))["state"] == "timeout"

    # 5c. code_sent → 重启恢复为 interrupted
    r_sent3 = client.post(
        "/api/cli/libtv/login/phone/start",
        headers=GOVERNOR,
        json={"profile_id": pid, "phone": "13800138000", "captcha": "cap-3"},
    )
    assert r_sent3.json()["state"] == "code_sent"
    cli_libtv.recover_on_startup()
    assert json.loads(state_path.read_text(encoding="utf-8"))["state"] == "interrupted"

    # 5d. 完整发码 → 校验成功（经 libtv status 复检）→ 双档案隔离 → 退出双复检
    _set_profile_fake_cfg(home, {})
    assert client.post(
        "/api/cli/libtv/login/phone/start",
        headers=GOVERNOR,
        json={"profile_id": pid, "phone": "13800138000"},
    ).json()["state"] == "code_sent"
    r_verify = client.post(
        "/api/cli/libtv/login/phone/verify",
        headers=GOVERNOR,
        json={"profile_id": pid, "phone": "13800138000", "code": "654321"},
    )
    assert r_verify.status_code == 200, r_verify.text
    assert r_verify.json()["state"] == "done"
    assert r_verify.json()["logged_in"] is True
    assert "654321" not in state_path.read_text(encoding="utf-8")

    # 第二个档案不受影响（仍未登录）
    pid2, _ver2 = _create_profile(client, "第二个档案")
    _set_profile_fake_cfg(_profile_home(env_setup["data_dir"], pid2), {})
    st2 = client.get("/api/cli/libtv/status", params={"profile_id": pid2}, headers=GOVERNOR)
    assert st2.status_code == 200 and st2.json()["logged_in"] is False

    # logout 凭据残留 → failed CLI_LOGOUT_INCOMPLETE（不伪造成功）
    _set_profile_fake_cfg(home, {"logout_keep_creds": True})
    r_lo_fail = client.post(
        "/api/cli/libtv/logout",
        headers=GOVERNOR,
        json={"profile_id": pid, "confirmed": True},
    )
    assert r_lo_fail.status_code == 503
    assert r_lo_fail.json()["state"] == "failed"
    assert r_lo_fail.json()["error_code"] == "CLI_LOGOUT_INCOMPLETE"

    # logout 正常清理 → logged_out
    _set_profile_fake_cfg(home, {})
    r_lo_ok = client.post(
        "/api/cli/libtv/logout",
        headers=GOVERNOR,
        json={"profile_id": pid, "confirmed": True},
    )
    assert r_lo_ok.status_code == 200
    assert r_lo_ok.json()["state"] == "logged_out"
    assert r_lo_ok.json()["logged_in"] is False

    # 被动 code_sent 时执行 DELETE 干净作废并完成删除
    assert client.post(
        "/api/cli/libtv/login/phone/start",
        headers=GOVERNOR,
        json={"profile_id": pid, "phone": "13800138000"},
    ).json()["state"] == "code_sent"
    latest_ver = client.get("/api/cli/libtv/profiles", headers=GOVERNOR).json()["version"]
    r_del_passive = client.request(
        "DELETE",
        f"/api/cli/libtv/profiles/{pid}",
        headers=GOVERNOR,
        json={"expected_version": latest_ver, "confirmed": True},
    )
    assert r_del_passive.status_code == 200

    # 5e. OAuth 持 L2 期间：start 返回一次 oauth_url，GET status 不返回，cancel 不互锁
    home2 = _profile_home(env_setup["data_dir"], pid2)
    oauth_url = "https://www.liblib.art/oauth/authorize?state=xyz999&redirect=http://127.0.0.1:4321/cb"
    _set_profile_fake_cfg(home2, {"oauth_url": oauth_url, "web_wait_seconds": 30})
    r_web = client.post(
        "/api/cli/libtv/login/web/start",
        headers=GOVERNOR,
        json={"profile_id": pid2},
    )
    assert r_web.status_code == 200, r_web.text
    web_body = r_web.json()
    web_job_id = web_body["job_id"]
    assert web_body.get("oauth_url") == oauth_url
    assert web_body["state"] == "waiting_browser"
    state_disk2 = (
        env_setup["data_dir"] / "cli_profiles" / "libtv" / pid2 / "login_state.json"
    ).read_text(encoding="utf-8")
    assert oauth_url not in state_disk2

    # GET status 绝不返回 oauth_url
    r_web_status = client.get(
        "/api/cli/libtv/login/web/status", params={"profile_id": pid2}, headers=GOVERNOR
    )
    assert r_web_status.status_code == 200
    assert "oauth_url" not in r_web_status.json()
    assert oauth_url not in r_web_status.text

    # 非发起者 cancel → 403；错误 job_id → 409；发起者 cancel → 200 且无死锁释放 L2
    assert (
        client.post(
            "/api/cli/libtv/login/cancel",
            headers=GOVERNOR_2,
            json={"profile_id": pid2, "job_id": web_job_id},
        ).status_code
        == 403
    )
    assert (
        client.post(
            "/api/cli/libtv/login/cancel",
            headers=GOVERNOR,
            json={"profile_id": pid2, "job_id": "job_stale"},
        ).status_code
        == 409
    )
    # 活跃期间 DELETE 应被外部 L2 拒绝
    cur_ver = client.get("/api/cli/libtv/profiles", headers=GOVERNOR).json()["version"]
    r_del_busy = client.request(
        "DELETE",
        f"/api/cli/libtv/profiles/{pid2}",
        headers=GOVERNOR,
        json={"expected_version": cur_ver, "confirmed": True},
    )
    assert r_del_busy.status_code == 409

    t0 = time.monotonic()
    r_web_cancel = client.post(
        "/api/cli/libtv/login/cancel",
        headers=GOVERNOR,
        json={"profile_id": pid2, "job_id": web_job_id},
    )
    assert time.monotonic() - t0 < 5.0
    assert r_web_cancel.status_code == 200
    assert r_web_cancel.json()["state"] == "cancelled"
    lock_p, gate_p = cli_profiles.profile_lock_paths("libtv", pid2)
    assert not cli_profiles.is_lock_held_alive(lock_p, gate_p)


# ===========================================================================
# R1 审查返工回归与反假护栏（B1 / B2 / B5 / B6-M4 / B6-M5 / B8）
# ===========================================================================


def test_b1_status_probe_does_not_bump_profile_cas_version(
    client: TestClient, env_setup: dict[str, Path], fake_cli: str
):
    """B1：托管档案只读 GET /status 不得推高 metadata.version 导致后续 CAS 写 409。"""
    pid, ver1 = _create_profile(client, "版本稳定号")
    assert ver1 >= 1

    r_st1 = client.get("/api/cli/libtv/status", params={"profile_id": pid}, headers=GOVERNOR)
    assert r_st1.status_code == 200, r_st1.text

    # 探测后用原 version 执行 PATCH 改名必须成功，不得返回 409 VERSION_CONFLICT
    r_patch = client.patch(
        f"/api/cli/libtv/profiles/{pid}",
        headers=GOVERNOR,
        json={"expected_version": ver1, "label": "版本稳定号-已改名"},
    )
    assert r_patch.status_code == 200, r_patch.text
    ver2 = r_patch.json()["version"]
    assert ver2 == ver1 + 1

    # 再次 GET /status 后执行 DELETE 仍可用 ver2 成功
    assert (
        client.get("/api/cli/libtv/status", params={"profile_id": pid}, headers=GOVERNOR).status_code
        == 200
    )
    r_del = client.request(
        "DELETE",
        f"/api/cli/libtv/profiles/{pid}",
        headers=GOVERNOR,
        json={"expected_version": ver2, "confirmed": True},
    )
    assert r_del.status_code == 200, r_del.text


def test_b2_oauth_slow_url_delivered_once_to_initiator_only(
    client: TestClient, env_setup: dict[str, Path], fake_cli: str
):
    """B2：OAuth CLI 慢于 2s 输出官方链接时，轮询 /login/web/status 仅向原发起者一次性交付且不落盘。"""
    pid, _ver = _create_profile(client, "慢链OAuth号")
    home = _profile_home(env_setup["data_dir"], pid)
    slow_url = "https://www.liblib.art/oauth/authorize?state=slow_r1_ok&redirect=http://127.0.0.1:4321/cb"
    _set_profile_fake_cfg(
        home,
        {
            "oauth_url": slow_url,
            "web_delay_before_url": 2.4,
            "web_wait_seconds": 20.0,
        },
    )

    r_start = client.post(
        "/api/cli/libtv/login/web/start",
        headers=GOVERNOR,
        json={"profile_id": pid},
    )
    assert r_start.status_code == 200, r_start.text
    start_body = r_start.json()
    job_id = start_body["job_id"]
    assert start_body["state"] == "starting"
    assert "oauth_url" not in start_body

    # 等待假 CLI 慢输出官方链接后，非发起者查询必须 403 且不得消费链接
    time.sleep(0.8)
    r_other = client.get(
        "/api/cli/libtv/login/web/status",
        params={"profile_id": pid},
        headers=GOVERNOR_2,
    )
    assert r_other.status_code == 403
    assert slow_url not in r_other.text

    # 发起者轮询应拿到一次 oauth_url，随后再查不再重复返回，且磁盘无链接原文
    delivered: str | None = None
    for _ in range(15):
        r_poll = client.get(
            "/api/cli/libtv/login/web/status",
            params={"profile_id": pid},
            headers=GOVERNOR,
        )
        assert r_poll.status_code == 200, r_poll.text
        body = r_poll.json()
        if body.get("oauth_url"):
            delivered = body["oauth_url"]
            assert body["state"] == "waiting_browser"
            break
        time.sleep(0.2)
    assert delivered == slow_url

    r_poll2 = client.get(
        "/api/cli/libtv/login/web/status",
        params={"profile_id": pid},
        headers=GOVERNOR,
    )
    assert r_poll2.status_code == 200
    assert "oauth_url" not in r_poll2.json()
    assert slow_url not in r_poll2.text

    r_overview = client.get(
        "/api/cli/libtv/status",
        params={"profile_id": pid},
        headers=GOVERNOR,
    )
    assert r_overview.status_code in (200, 409)
    assert "oauth_url" not in r_overview.text
    assert slow_url not in r_overview.text

    state_disk = (
        env_setup["data_dir"] / "cli_profiles" / "libtv" / pid / "login_state.json"
    ).read_text(encoding="utf-8")
    assert slow_url not in state_disk

    r_cancel = client.post(
        "/api/cli/libtv/login/cancel",
        headers=GOVERNOR,
        json={"profile_id": pid, "job_id": job_id},
    )
    assert r_cancel.status_code == 200
    assert r_cancel.json()["state"] == "cancelled"


def test_b6_m4_verify_requires_status_observed_true_no_fake_success(
    client: TestClient, env_setup: dict[str, Path], fake_cli: str
):
    """B6-M4 反假护栏：login phone -c 退出 0 但 status 复检 loggedIn=false 时绝不判 done。"""
    pid, _ver = _create_profile(client, "M4反假号")
    home = _profile_home(env_setup["data_dir"], pid)
    _set_profile_fake_cfg(home, {"verify_skip_creds": True})

    r_start = client.post(
        "/api/cli/libtv/login/phone/start",
        headers=GOVERNOR,
        json={"profile_id": pid, "phone": "13800138001"},
    )
    assert r_start.status_code == 200
    assert r_start.json()["state"] == "code_sent"

    r_verify = client.post(
        "/api/cli/libtv/login/phone/verify",
        headers=GOVERNOR,
        json={"profile_id": pid, "phone": "13800138001", "code": "654321"},
    )
    assert r_verify.status_code == 200, r_verify.text
    body = r_verify.json()
    assert body["state"] == "failed", f"status 未确认登录时不得伪造成功: {body}"
    assert body["logged_in"] is False


def test_b6_m5_oauth_url_rejects_non_whitelisted_host_end_to_end(
    client: TestClient, env_setup: dict[str, Path], fake_cli: str
):
    """B6-M5 反假护栏：非官方域名 HTTPS OAuth 链接在单元与真实接口层均被严格拒绝。"""
    assert cli_libtv._validate_oauth_url("https://evil.example.com/oauth/authorize?code=1") is None
    assert cli_libtv._validate_oauth_url("https://liblib.art.evil.com/oauth/authorize") is None
    assert cli_libtv._validate_oauth_url("http://www.liblib.art/oauth/authorize") is None
    assert (
        cli_libtv._validate_oauth_url("https://www.liblib.art/oauth/authorize?state=ok")
        == "https://www.liblib.art/oauth/authorize?state=ok"
    )

    pid, _ver = _create_profile(client, "M5防钓鱼号")
    home = _profile_home(env_setup["data_dir"], pid)
    evil_url = "https://evil.example.com/oauth/authorize?state=phish"
    _set_profile_fake_cfg(home, {"oauth_url": evil_url, "web_wait_seconds": 0.4})

    r_start = client.post(
        "/api/cli/libtv/login/web/start",
        headers=GOVERNOR,
        json={"profile_id": pid},
    )
    assert r_start.status_code == 200
    assert "oauth_url" not in r_start.json()
    assert evil_url not in r_start.text
    assert r_start.json()["state"] != "waiting_browser"

    for _ in range(10):
        r_st = client.get(
            "/api/cli/libtv/login/web/status",
            params={"profile_id": pid},
            headers=GOVERNOR,
        )
        assert r_st.status_code == 200
        assert "oauth_url" not in r_st.json()
        assert evil_url not in r_st.text
        if not r_st.json().get("running"):
            break
        time.sleep(0.1)


def test_b5_install_success_closed_loop_progress_cancel_and_retry(
    client: TestClient,
    env_setup: dict[str, Path],
    monkeypatch: pytest.MonkeyPatch,
):
    """B5-AC2：真实安装闭环（下载进度→取消→重试→SHA/安全解压/自检/发布→done）。"""
    import hashlib
    import io
    import zipfile

    buf = io.BytesIO()
    exe_name = "libtv.exe" if os.name == "nt" else "libtv"
    with zipfile.ZipFile(buf, "w", compression=zipfile.ZIP_STORED) as zf:
        zf.writestr(exe_name, b"fake-libtv-binary-payload-1.2.2" * 64)
    zip_bytes = buf.getvalue()
    zip_sha = hashlib.sha256(zip_bytes).hexdigest()

    assert cli_libtv._manifest_entry() is not None
    patched_manifest = {
        k: {**v, "size": len(zip_bytes), "sha256": zip_sha}
        for k, v in cli_libtv._MANIFEST.items()
    }
    monkeypatch.setattr(cli_libtv, "_MANIFEST", patched_manifest)
    monkeypatch.setattr(cli_libtv, "_probe_version_executable", lambda *_a, **_kw: cli_libtv.VERSION)

    slow_mode = {"slow": True}
    chunk_started = threading.Event()

    class _FakeResp:
        def __init__(self, payload: bytes, url: str) -> None:
            self._payload = payload
            self._url = url
            self._offset = 0
            self.headers = {"Content-Length": str(len(payload))}

        def geturl(self) -> str:
            return self._url

        def read(self, n: int = -1) -> bytes:
            if self._offset >= len(self._payload):
                return b""
            step = 128 if slow_mode["slow"] else max(1024, n if n > 0 else len(self._payload))
            if slow_mode["slow"]:
                chunk_started.set()
                time.sleep(0.08)
            chunk = self._payload[self._offset : self._offset + step]
            self._offset += len(chunk)
            return chunk

        def __enter__(self) -> _FakeResp:
            return self

        def __exit__(self, *_args: object) -> None:
            return None

    class _FakeOpener:
        def open(self, req: object, timeout: float = 30.0) -> _FakeResp:
            return _FakeResp(zip_bytes, req.full_url)

    monkeypatch.setattr(cli_install.urllib.request, "build_opener", lambda *_a, **_kw: _FakeOpener())

    # 第一轮：启动安装 → 观察 running 进度 → 取消 → cancelled
    r_start1 = client.post(
        "/api/cli/libtv/install",
        headers=GOVERNOR,
        json={"confirmed": True, "action": "install"},
    )
    assert r_start1.status_code == 200, r_start1.text
    assert chunk_started.wait(timeout=3.0)
    r_prog = client.get("/api/cli/libtv/install", headers=GOVERNOR)
    assert r_prog.status_code == 200
    assert r_prog.json()["state"] == "running"

    r_cancel = client.post("/api/cli/libtv/install/cancel", headers=GOVERNOR)
    assert r_cancel.status_code == 200
    for _ in range(30):
        st = client.get("/api/cli/libtv/install", headers=GOVERNOR).json()
        if st["state"] == "cancelled":
            break
        time.sleep(0.1)
    assert st["state"] == "cancelled"

    # 第二轮：取消后重试 → 完成下载/SHA校验/安全解压/版本自检/原子发布 → done
    slow_mode["slow"] = False
    r_retry = client.post(
        "/api/cli/libtv/install",
        headers=GOVERNOR,
        json={"confirmed": True, "action": "install"},
    )
    assert r_retry.status_code == 200, r_retry.text
    for _ in range(50):
        st2 = client.get("/api/cli/libtv/install", headers=GOVERNOR).json()
        if st2["state"] in {"done", "failed", "cancelled"}:
            break
        time.sleep(0.05)
    assert st2["state"] == "done", st2
    assert cli_libtv.managed_installed_path() is not None


def test_b5_models_image_type_and_argv_without_libtv_token(
    client: TestClient,
    env_setup: dict[str, Path],
    fake_cli: str,
    monkeypatch: pytest.MonkeyPatch,
):
    """B5-AC4：GET /models?type=image 严格传参 model search -t image 且剥离 LIBTV_TOKEN。"""
    pid, _ver = _create_profile(client, "图像模型号")
    home = _profile_home(env_setup["data_dir"], pid)
    _set_profile_fake_cfg(
        home,
        {
            "record_call": True,
            "models_image": [{"key": "flux-pro", "name": "Flux Pro 图像", "type": "image"}],
        },
    )
    monkeypatch.setenv("LIBTV_TOKEN", "must_be_stripped_secret")

    r = client.get(
        "/api/cli/libtv/models",
        params={"profile_id": pid, "type": "image"},
        headers=GOVERNOR,
    )
    assert r.status_code == 200, r.text
    items = r.json()
    assert len(items) == 1
    assert items[0]["key"] == "flux-pro"
    assert items[0]["type"] == "image"

    recorded = json.loads((home / "last_model_call.json").read_text(encoding="utf-8"))
    assert recorded["argv"] == ["model", "search", "-t", "image"]
    assert recorded["has_libtv_token"] is False


def test_b5_cold_read_persistence_across_app_restart(
    env_setup: dict[str, Path],
    fake_cli: str,
):
    """B5-AC5：重建全新 TestClient(create_app()) 冷启动后读回与上次提交完全一致。"""
    with TestClient(create_app()) as client1:
        pid, ver1 = _create_profile(client1, "冷读验证号")
        r_patch = client1.patch(
            f"/api/cli/libtv/profiles/{pid}",
            headers=GOVERNOR,
            json={"expected_version": ver1, "label": "冷读重命名号", "set_default": True},
        )
        assert r_patch.status_code == 200, r_patch.text
        committed_ver = r_patch.json()["version"]

    # 全新应用实例冷启动（触发 recover_on_startup）
    with TestClient(create_app()) as client2:
        r_list = client2.get("/api/cli/libtv/profiles", headers=GOVERNOR)
        assert r_list.status_code == 200, r_list.text
        data = r_list.json()
        assert data["version"] == committed_ver
        assert data["default_profile_id"] == pid
        matched = [p for p in data["profiles"] if p["profile_id"] == pid]
        assert len(matched) == 1
        assert matched[0]["label"] == "冷读重命名号"
        assert matched[0]["is_default"] is True


def test_b8_darwin_process_identity_and_boot_id_pid_reuse(
    monkeypatch: pytest.MonkeyPatch,
):
    """B8：macOS（Darwin）进程创建时间与 kern.boottime 获取及 PID 复用陈旧锁识别。"""
    import subprocess as sp

    monkeypatch.setattr(cli_profiles.os, "name", "posix")
    monkeypatch.setattr(cli_profiles.sys, "platform", "darwin")
    monkeypatch.setattr(cli_profiles.os, "kill", lambda pid, sig: None)

    def _fake_run(argv: list[str], **_kwargs: object) -> sp.CompletedProcess[str]:
        if argv[0] == "sysctl":
            return sp.CompletedProcess(
                argv, 0, stdout="{ sec = 1712345678, usec = 123456 } Fri Apr  5 12:34:38 2024\n", stderr=""
            )
        if argv[0] == "ps":
            if argv[2] == "4242":
                return sp.CompletedProcess(argv, 0, stdout="S  Mon Dec 28 19:52:58 2026\n", stderr="")
            if argv[2] == "4243":
                return sp.CompletedProcess(argv, 0, stdout="Z  Mon Dec 28 19:52:58 2026\n", stderr="")
        return sp.CompletedProcess(argv, 1, stdout="", stderr="no such process")

    monkeypatch.setattr(cli_profiles.subprocess, "run", _fake_run)

    boot = cli_profiles._boot_id()
    assert boot == "darwin:1712345678:123456"

    alive, created_ns = cli_profiles._process_identity(4242)
    assert alive is True
    assert isinstance(created_ns, int) and created_ns > 0

    zombie_alive, zombie_ns = cli_profiles._process_identity(4243)
    assert zombie_alive is False and zombie_ns is None

    # 同一 PID 但创建时间不同（PID 复用）→ 必须判为陈旧锁（False）而非存活
    reused_record = {
        "pid": 4242,
        "process_create_time_ns": created_ns - 60_000_000_000,
        "boot_id": boot,
    }
    assert cli_profiles._held_record_alive(reused_record) is False

    # 同一 PID 且创建时间与 boot_id 一致 → 判活（True）
    same_record = {
        "pid": 4242,
        "process_create_time_ns": created_ns,
        "boot_id": boot,
    }
    assert cli_profiles._held_record_alive(same_record) is True
