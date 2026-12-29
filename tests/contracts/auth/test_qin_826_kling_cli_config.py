# Copyright 2026 qinxuedong (Gods-Workbench Authors)
# SPDX-License-Identifier: FSL-1.1-Apache-2.0
"""QIN-826（Issue #1198）可灵 CLI 受控配置、分区安装、OAuth 登录与多账户隔离契约测试。"""

from __future__ import annotations

import hashlib
import io
import json
import os
import sys
import tarfile
import time
from pathlib import Path

import pytest
from fastapi.testclient import TestClient

from gw.api.app import create_app
from gw.core import cli_install, cli_kling, cli_profiles, storage
from gw.core.errors import CleanroomException

ADMIN_HEADERS = {"Authorization": "Bearer qin826-admin", "X-User-Role": "admin"}
GOVERNOR_HEADERS = {"Authorization": "Bearer qin826-governor", "X-User-Role": "governor"}
EDITOR_HEADERS = {"Authorization": "Bearer qin826-editor", "X-User-Role": "editor"}


def _build_kling_tarball(
    *,
    cli_js: str = "print('kling-cli 0.5.13')\n",
    extra_deps: dict | None = None,
    extra_members: list[tuple[str, bytes, int | None, str | None]] | None = None,
) -> bytes:
    """构造内存 npm .tgz 包用于受控安装与安全解压测试。"""
    pkg_json: dict = {
        "name": "@klingai/cli-cn",
        "version": "0.5.13",
        "bin": {"kling": "dist/cli.js"},
        "engines": {"node": "^18.17.0 || >=20.3.0"},
    }
    if extra_deps is not None:
        pkg_json["dependencies"] = extra_deps
    buf = io.BytesIO()
    with tarfile.open(fileobj=buf, mode="w:gz") as tf:
        for rel, data in (
            ("package/package.json", json.dumps(pkg_json).encode("utf-8")),
            ("package/dist/cli.js", cli_js.encode("utf-8")),
        ):
            info = tarfile.TarInfo(rel)
            info.size = len(data)
            tf.addfile(info, io.BytesIO(data))
        for name, data, kind, linkname in extra_members or []:
            info = tarfile.TarInfo(name)
            if kind is not None:
                info.type = kind
            if linkname is not None:
                info.linkname = linkname
            else:
                info.size = len(data)
            tf.addfile(info, io.BytesIO(data) if linkname is None else None)
    return buf.getvalue()


def _write_fake_kling_cli(
    root: Path, monkeypatch, region: str = "cn", version: str = "0.5.13"
) -> Path:
    """在受控目录写入可直接由 Python 驱动的假 CLI 脚本与校验归档，验证真实子进程契约。"""
    ver_root = root / "cli_tools" / "kling" / region / version
    cli_dir = ver_root / "package" / "dist"
    cli_dir.mkdir(parents=True, exist_ok=True)
    pkg_json = ver_root / "package" / "package.json"
    pkg_json.write_text(
        json.dumps({"name": f"@klingai/cli-{region}", "version": version}),
        encoding="utf-8",
    )
    archive = ver_root / "kling.tgz"
    raw = _build_kling_tarball()
    archive.write_bytes(raw)
    sha512 = hashlib.sha512(raw).hexdigest()
    updated = dict(cli_kling.KLING_MANIFESTS)
    updated[region] = {**updated[region], "size": len(raw), "sha512": sha512}
    monkeypatch.setattr(cli_kling, "KLING_MANIFESTS", updated)
    script = cli_dir / "cli.js"
    script.write_text(
        """
import json, os, pathlib, sys, time

home = pathlib.Path(os.environ.get("USERPROFILE") or os.environ.get("HOME") or ".")
cred = home / ".kling" / ".credentials"
args = sys.argv[1:]
cmd = args[0] if args else ""

if cmd == "--version":
    print("kling-cli 0.5.13")
    sys.exit(0)

if cmd == "who_am_i":
    if not cred.exists():
        sys.stderr.write("当前端点尚无登录态（.credentials 缺 ACCESS_TOKEN）。请运行: kling login\\n")
        sys.exit(1)
    data = json.loads(cred.read_text(encoding="utf-8"))
    if data.get("corrupt"):
        print("not-json")
        sys.exit(0)
    print(json.dumps({
        "logged_in": True,
        "user": {
            "nickname": data.get("nickname", "creator_alpha"),
            "phone": "13800138000",
            "email": "secret@example.com",
            "access_token": "tok_should_not_leak",
        },
        "commands": {
            "text2video": {
                "models": ["kling-v2-master", "kling-v1-6"],
                "modes": ["std", "pro"],
                "aspect_ratios": ["16:9", "9:16"],
            },
            "image2video": {
                "models": ["kling-v2-master"],
                "modes": ["pro"],
            },
        },
    }))
    sys.exit(0)

if cmd == "account":
    if not cred.exists():
        sys.stderr.write("当前端点尚无登录态（.credentials 缺 ACCESS_TOKEN）。\\n")
        sys.exit(1)
    print(json.dumps({
        "membership_type": "Pro",
        "plan_name": "年度会员",
        "credits_balance": 1200,
        "inspiration_balance": 660,
        "currency": "CNY",
        "access_token": "tok_never_expose",
        "phone": "13800138000",
    }))
    sys.exit(0)

if cmd == "login":
    mode = os.environ.get("FAKE_KLING_LOGIN_MODE", "success")
    sys.stderr.write("[kling] Opening browser for login: https://klingai.com/auth/authorize?state=test123&redirect_uri=http%3A%2F%2F127.0.0.1%3A8787%2Fcallback\\n")
    sys.stderr.write("[kling] Waiting for browser authorization...\\n")
    sys.stderr.flush()
    if mode == "hold":
        time.sleep(30)
        sys.exit(1)
    gate = home / "release_login.flag"
    deadline = time.monotonic() + 10
    while not gate.exists() and time.monotonic() < deadline:
        time.sleep(0.05)
    if mode == "success" and gate.exists():
        cred.parent.mkdir(parents=True, exist_ok=True)
        cred.write_text(json.dumps({"nickname": "kling_owner"}), encoding="utf-8")
        sys.exit(0)
    sys.exit(1)

if cmd == "logout":
    keep = (home / "keep_cred.flag").exists()
    if not keep and cred.exists():
        cred.unlink()
    sys.exit(0)

sys.exit(2)
""".strip()
        + "\n",
        encoding="utf-8",
    )
    return script


@pytest.fixture
def kling_env(monkeypatch, tmp_path):
    """隔离 GW_DATA_DIR、宿主 PATH、Node 解析与登录/安装内存状态。"""
    data_dir = tmp_path / "gw_data"
    data_dir.mkdir(parents=True, exist_ok=True)
    fake_home = tmp_path / "fake_home"
    fake_home.mkdir(parents=True, exist_ok=True)

    monkeypatch.setenv("GW_DATA_DIR", str(data_dir))
    monkeypatch.setenv("USERPROFILE", str(fake_home))
    monkeypatch.setenv("HOME", str(fake_home))
    monkeypatch.delenv("GW_CLI_EXECUTION", raising=False)
    cli_kling.reset_homedir_support_cache()
    monkeypatch.setattr(cli_kling, "managed_profiles_supported", lambda: True)
    monkeypatch.setattr(cli_kling.shutil, "which", lambda cmd: None)
    monkeypatch.setattr(
        cli_kling,
        "resolve_node_runtime",
        lambda: {
            "available": True,
            "executable": sys.executable,
            "version": "22.24.0",
            "source": "system",
            "required": cli_kling.NODE_REQUIREMENT_TEXT,
            "can_auto_install_node": True,
        },
    )

    app = create_app()
    client = TestClient(app)
    try:
        yield {
            "client": client,
            "data_dir": data_dir,
            "fake_home": fake_home,
        }
    finally:
        cli_kling.shutdown()
        cli_kling.reset_homedir_support_cache()


def test_kling_governance_authz_and_cold_read(kling_env):
    client = kling_env["client"]
    # 非治理角色一律 403
    for method, path, body in (
        ("GET", "/api/cli/kling/status", None),
        ("GET", "/api/cli/kling/install", None),
        ("POST", "/api/cli/kling/install", {"action": "install", "region": "cn", "confirmed": True}),
        ("POST", "/api/cli/kling/install/cancel", {"region": "cn"}),
        ("GET", "/api/cli/kling/models", None),
        ("GET", "/api/cli/kling/account", None),
        ("POST", "/api/cli/kling/login/start", {"profile_id": "default"}),
        ("GET", "/api/cli/kling/login/status?profile_id=default", None),
        ("POST", "/api/cli/kling/login/cancel", {"profile_id": "default"}),
        ("POST", "/api/cli/kling/logout", {"profile_id": "default", "confirmed": True}),
        ("GET", "/api/cli/kling/profiles", None),
        ("POST", "/api/cli/kling/profiles", {"expected_version": 0, "label": "A", "region": "cn"}),
        ("PATCH", "/api/cli/kling/profiles/default", {"expected_version": 0, "set_default": True}),
        ("DELETE", "/api/cli/kling/profiles/default", {"expected_version": 0, "confirmed": True}),
        ("POST", "/api/cli/probe/kling", None),
    ):
        resp = client.request(method, path, json=body, headers=EDITOR_HEADERS)
        assert resp.status_code == 403, f"{method} {path} expected 403, got {resp.status_code}"

    # 冷读不依赖 GW_CLI_EXECUTION，且不触碰 ~/.kling
    st = client.get("/api/cli/kling/status", headers=ADMIN_HEADERS)
    assert st.status_code == 200
    assert "no-store" in (st.headers.get("cache-control") or "")
    body = st.json()
    assert body["env_state"] == "not_installed"
    assert body["cli_source"] == "none"
    assert body["region_ambiguous"] is False
    assert not (kling_env["fake_home"] / ".kling").exists()

    plan = client.get("/api/cli/kling/install", headers=ADMIN_HEADERS)
    assert plan.status_code == 200
    assert set(plan.json()["regions"].keys()) == {"cn", "global"}


def test_node_semver_matrix_and_extract_tgz_security(tmp_path):
    assert cli_kling.is_node_version_supported("v18.17.0") is True
    assert cli_kling.is_node_version_supported("18.16.9") is False
    assert cli_kling.is_node_version_supported("19.9.0") is False
    assert cli_kling.is_node_version_supported("20.2.9") is False
    assert cli_kling.is_node_version_supported("20.3.0") is True
    assert cli_kling.is_node_version_supported("24.20.0") is True

    # 路径穿越拦截
    traversal_tgz = tmp_path / "traversal.tgz"
    traversal_tgz.write_bytes(
        _build_kling_tarball(extra_members=[("package/../../evil.txt", b"x", None, None)])
    )
    with pytest.raises(OSError):
        cli_install.extract_tgz_safe(traversal_tgz, tmp_path / "out1", required_top_dir="package")

    # 符号链接拦截
    symlink_tgz = tmp_path / "symlink.tgz"
    symlink_tgz.write_bytes(
        _build_kling_tarball(
            extra_members=[("package/link", b"", tarfile.SYMTYPE, "/etc/passwd")]
        )
    )
    with pytest.raises(OSError):
        cli_install.extract_tgz_safe(symlink_tgz, tmp_path / "out2", required_top_dir="package")

    # 正常包安全解压
    good_tgz = tmp_path / "good.tgz"
    good_tgz.write_bytes(_build_kling_tarball())
    extracted = cli_install.extract_tgz_safe(good_tgz, tmp_path / "out3", required_top_dir="package")
    assert len(extracted) == 2
    assert (tmp_path / "out3" / "package" / "dist" / "cli.js").is_file()


def test_region_resolution_three_rules_and_dual_region_ambiguity(kling_env, monkeypatch):
    client = kling_env["client"]
    data_dir = kling_env["data_dir"]

    # 规则 2：仅装单区受控包时，default 沿用该区
    _write_fake_kling_cli(data_dir, monkeypatch, region="cn")
    st_single = client.get("/api/cli/kling/status", headers=ADMIN_HEADERS)
    assert st_single.status_code == 200
    assert st_single.json()["region"] == "cn"
    assert st_single.json()["cli_source"] == "managed"
    assert st_single.json()["region_ambiguous"] is False

    # 规则 3：双区受控包并存且无宿主 PATH 时，default 明确报 region_ambiguous
    _write_fake_kling_cli(data_dir, monkeypatch, region="global")
    st_dual = client.get("/api/cli/kling/status", headers=ADMIN_HEADERS)
    assert st_dual.status_code == 200
    assert st_dual.json()["region_ambiguous"] is True
    assert client.get("/api/cli/kling/models", headers=ADMIN_HEADERS).status_code == 409
    assert client.get("/api/cli/kling/account", headers=ADMIN_HEADERS).status_code == 409

    # 创建托管 global 档案不受双区歧义影响
    created = client.post(
        "/api/cli/kling/profiles",
        json={"expected_version": 0, "label": "国际号", "region": "global"},
        headers=ADMIN_HEADERS,
    )
    assert created.status_code == 201
    pid = [p["profile_id"] for p in created.json()["profiles"] if p["profile_id"] != "default"][0]
    st_managed = client.get(f"/api/cli/kling/status?profile_id={pid}", headers=ADMIN_HEADERS)
    assert st_managed.status_code == 200
    assert st_managed.json()["region"] == "global"
    assert st_managed.json()["region_ambiguous"] is False
    assert st_managed.json()["version"] == "0.5.13"

    # 规则 1：宿主 PATH 存在 kling 时，default 优先复用宿主
    fake_host_bin = data_dir / "host_kling.cmd"
    fake_host_bin.write_text("echo kling", encoding="utf-8")
    monkeypatch.setattr(cli_kling.shutil, "which", lambda cmd: str(fake_host_bin) if cmd == "kling" else None)
    ctx_default = cli_kling.resolve_kling_profile_context("default")
    assert ctx_default["source"] == "path"
    assert ctx_default["region_ambiguous"] is False


def test_controlled_install_sha512_validation_and_cancel(kling_env, monkeypatch):
    client = kling_env["client"]
    # 必须手动选区
    bad = client.post(
        "/api/cli/kling/install",
        json={"action": "install", "confirmed": True},
        headers=ADMIN_HEADERS,
    )
    assert bad.status_code == 400

    # 1. SHA-512 校验失败必须中断且不落目标目录
    tar_bytes = _build_kling_tarball()
    monkeypatch.setattr(
        cli_kling,
        "KLING_MANIFESTS",
        {
            "cn": {
                **cli_kling.KLING_MANIFESTS["cn"],
                "size": len(tar_bytes),
                "sha512": "0" * 128,
            },
            "global": cli_kling.KLING_MANIFESTS["global"],
        },
    )
    monkeypatch.setattr(
        cli_install,
        "download_fixed_verified",
        lambda *a, **kw: (_ for _ in ()).throw(
            CleanroomException(502, "CLI_DOWNLOAD_CHECKSUM_MISMATCH", "SHA-512 不匹配")
        ),
    )
    r_fail = client.post(
        "/api/cli/kling/install",
        json={"action": "install", "region": "cn", "confirmed": True},
        headers=ADMIN_HEADERS,
    )
    assert r_fail.status_code == 200
    for _ in range(40):
        plan = client.get("/api/cli/kling/install", headers=ADMIN_HEADERS).json()
        if not plan["regions"]["cn"]["running"]:
            break
        time.sleep(0.05)
    assert plan["regions"]["cn"]["installed"] is False
    assert plan["regions"]["cn"]["task"]["state"] == "failed"

    # 2. 正确 SHA-512 完成安装并幂等 skipped / already_latest
    good_sha512 = hashlib.sha512(tar_bytes).hexdigest()
    monkeypatch.setattr(
        cli_kling,
        "KLING_MANIFESTS",
        {
            "cn": {
                **cli_kling.KLING_MANIFESTS["cn"],
                "size": len(tar_bytes),
                "sha512": good_sha512,
            },
            "global": cli_kling.KLING_MANIFESTS["global"],
        },
    )

    def _fake_download(_url, dest_path, *_args, **_kwargs):
        Path(dest_path).write_bytes(tar_bytes)
        return len(tar_bytes)

    monkeypatch.setattr(cli_install, "download_fixed_verified", _fake_download)
    r_ok = client.post(
        "/api/cli/kling/install",
        json={"action": "install", "region": "cn", "confirmed": True},
        headers=ADMIN_HEADERS,
    )
    assert r_ok.status_code == 200
    for _ in range(60):
        plan = client.get("/api/cli/kling/install", headers=ADMIN_HEADERS).json()
        if not plan["regions"]["cn"]["running"]:
            break
        time.sleep(0.05)
    assert plan["regions"]["cn"]["installed"] is True
    assert plan["regions"]["cn"]["installed_version"] == "0.5.13"

    r_skip = client.post(
        "/api/cli/kling/install",
        json={"action": "install", "region": "cn", "confirmed": True},
        headers=ADMIN_HEADERS,
    )
    assert r_skip.status_code == 200
    assert r_skip.json()["state"] == "skipped"

    r_latest = client.post(
        "/api/cli/kling/install",
        json={"action": "upgrade", "region": "cn", "confirmed": True},
        headers=ADMIN_HEADERS,
    )
    assert r_latest.status_code == 200
    assert r_latest.json()["state"] == "already_latest"

    # 空闲取消幂等返回 200 canceled=False
    r_cancel = client.post(
        "/api/cli/kling/install/cancel",
        json={"region": "cn"},
        headers=ADMIN_HEADERS,
    )
    assert r_cancel.status_code == 200
    assert r_cancel.json()["canceled"] is False


def test_profiles_lifecycle_region_immutability_and_default_protection(kling_env):
    client = kling_env["client"]
    # 初始 GET /api/cli/kling/profiles 必须为每条档案返回布尔 is_default，且仅 default_profile_id 为 True
    initial = client.get("/api/cli/kling/profiles", headers=ADMIN_HEADERS)
    assert initial.status_code == 200
    initial_data = initial.json()
    assert initial_data["default_profile_id"] == "default"
    assert len(initial_data["profiles"]) == 1
    assert initial_data["profiles"][0]["profile_id"] == "default"
    assert initial_data["profiles"][0]["is_default"] is True

    # default 不可改名、不可删、不可登录/退登
    assert (
        client.patch(
            "/api/cli/kling/profiles/default",
            json={"expected_version": 0, "label": "Hack"},
            headers=ADMIN_HEADERS,
        ).status_code
        == 400
    )
    assert (
        client.request(
            "DELETE",
            "/api/cli/kling/profiles/default",
            json={"expected_version": 0, "confirmed": True},
            headers=ADMIN_HEADERS,
        ).status_code
        == 400
    )
    assert (
        client.post(
            "/api/cli/kling/login/start",
            json={"profile_id": "default"},
            headers=ADMIN_HEADERS,
        ).status_code
        == 400
    )
    assert (
        client.post(
            "/api/cli/kling/logout",
            json={"profile_id": "default", "confirmed": True},
            headers=ADMIN_HEADERS,
        ).status_code
        == 400
    )

    # 创建托管档案
    created = client.post(
        "/api/cli/kling/profiles",
        json={"expected_version": 0, "label": "国内一号", "region": "cn"},
        headers=ADMIN_HEADERS,
    )
    assert created.status_code == 201
    created_data = created.json()
    v1 = created_data["version"]
    pid = [p["profile_id"] for p in created_data["profiles"] if p["profile_id"] != "default"][0]
    assert {p["profile_id"]: p["is_default"] for p in created_data["profiles"]} == {
        "default": True,
        pid: False,
    }

    # HTTP PATCH 拒绝传 region（extra="forbid" -> 400）
    bad_patch = client.patch(
        f"/api/cli/kling/profiles/{pid}",
        json={"expected_version": v1, "region": "global"},
        headers=ADMIN_HEADERS,
    )
    assert bad_patch.status_code == 400

    # 服务层拒绝改区 -> 400 CLI_PROFILE_REGION_IMMUTABLE
    with pytest.raises(CleanroomException) as exc:
        cli_profiles.update_profile("kling", pid, v1, region="global")
    assert exc.value.code == "CLI_PROFILE_REGION_IMMUTABLE"

    # CAS 版本冲突 -> 409
    assert (
        client.patch(
            f"/api/cli/kling/profiles/{pid}",
            json={"expected_version": 999, "label": "冲突"},
            headers=ADMIN_HEADERS,
        ).status_code
        == 409
    )

    # 改名 + 设为默认 -> 删除后自动回退 default
    patched = client.patch(
        f"/api/cli/kling/profiles/{pid}",
        json={"expected_version": v1, "label": "国内主力", "set_default": True},
        headers=ADMIN_HEADERS,
    )
    assert patched.status_code == 200
    patched_data = patched.json()
    assert patched_data["default_profile_id"] == pid
    assert {p["profile_id"]: p["is_default"] for p in patched_data["profiles"]} == {
        "default": False,
        pid: True,
    }
    refetched = client.get("/api/cli/kling/profiles", headers=ADMIN_HEADERS)
    assert refetched.status_code == 200
    assert {p["profile_id"]: p["is_default"] for p in refetched.json()["profiles"]} == {
        "default": False,
        pid: True,
    }
    v2 = patched_data["version"]

    deleted = client.request(
        "DELETE",
        f"/api/cli/kling/profiles/{pid}",
        json={"expected_version": v2, "confirmed": True},
        headers=ADMIN_HEADERS,
    )
    assert deleted.status_code == 200
    deleted_data = deleted.json()
    assert deleted_data["default_profile_id"] == "default"
    assert {p["profile_id"]: p["is_default"] for p in deleted_data["profiles"]} == {
        "default": True,
    }


def test_oauth_login_oneshot_actor_isolation_models_account_and_logout(kling_env, monkeypatch):
    client = kling_env["client"]
    data_dir = kling_env["data_dir"]
    _write_fake_kling_cli(data_dir, monkeypatch, region="cn")

    created = client.post(
        "/api/cli/kling/profiles",
        json={"expected_version": 0, "label": "OAuth账号", "region": "cn"},
        headers=ADMIN_HEADERS,
    )
    assert created.status_code == 201
    pid = [p["profile_id"] for p in created.json()["profiles"] if p["profile_id"] != "default"][0]

    # 启动登录（admin 发起）
    started = client.post(
        "/api/cli/kling/login/start",
        json={"profile_id": pid},
        headers=ADMIN_HEADERS,
    )
    assert started.status_code == 200
    job_id = started.json()["job_id"]
    assert started.json()["running"] is True

    # 等待 worker 捕获 OAuth 链接
    oauth_url = None
    for _ in range(50):
        # 另一主体（governor）查询必须 403 且不消费 admin 的一次性链接
        other = client.get(
            f"/api/cli/kling/login/status?profile_id={pid}",
            headers=GOVERNOR_HEADERS,
        )
        assert other.status_code == 403
        st = client.get(
            f"/api/cli/kling/login/status?profile_id={pid}",
            headers=ADMIN_HEADERS,
        )
        assert st.status_code == 200
        if st.json().get("oauth_url"):
            oauth_url = st.json()["oauth_url"]
            break
        time.sleep(0.05)
    assert oauth_url and oauth_url.startswith("https://klingai.com/auth/authorize")

    # 第二次读取不再重复返回 oauth_url（一次性内存 pop）
    st_second = client.get(
        f"/api/cli/kling/login/status?profile_id={pid}",
        headers=ADMIN_HEADERS,
    )
    assert st_second.status_code == 200
    assert st_second.json()["oauth_url"] is None

    # 磁盘 login_state.json 绝不落盘 oauth_url
    state_file = cli_profiles.profile_dir("kling", pid) / "login_state.json"
    assert "oauth_url" not in state_file.read_text(encoding="utf-8")

    # 另一主体取消返回 403；错误 job_id 返回 409
    assert (
        client.post(
            "/api/cli/kling/login/cancel",
            json={"profile_id": pid, "job_id": job_id},
            headers=GOVERNOR_HEADERS,
        ).status_code
        == 403
    )
    assert (
        client.post(
            "/api/cli/kling/login/cancel",
            json={"profile_id": pid, "job_id": "wrong_job"},
            headers=ADMIN_HEADERS,
        ).status_code
        == 409
    )

    # 放行假 CLI 完成登录 -> worker 在释放 L2 前执行 who_am_i 复检
    home_dir, _ = cli_profiles.ensure_managed_profile_dirs("kling", pid)
    (home_dir / "release_login.flag").write_text("ok", encoding="utf-8")
    final_state = None
    for _ in range(60):
        st = client.get(
            f"/api/cli/kling/login/status?profile_id={pid}",
            headers=ADMIN_HEADERS,
        ).json()
        if not st["running"] and st["state"] == "logged_in":
            final_state = st
            break
        time.sleep(0.05)
    assert final_state is not None
    assert final_state["logged_in"] is True
    assert final_state["masked_account"] and "***" in final_state["masked_account"]

    # 查询 models（供 QIN-827 复用）与参数规格（B4 严检 params/modes/aspect_ratios 不可为空）
    models = client.get(f"/api/cli/kling/models?profile_id={pid}", headers=ADMIN_HEADERS)
    assert models.status_code == 200
    t2v = models.json()["commands"]["text2video"]
    assert "kling-v2-master" in t2v["models"]
    assert t2v["params"]["modes"] == ["std", "pro"]
    assert t2v["params"]["aspect_ratios"] == ["16:9", "9:16"]
    assert t2v["modes"] == ["std", "pro"]
    assert t2v["aspect_ratios"] == ["16:9", "9:16"]
    # 验证嵌套 params 形态同样被完整提取
    nested_catalog = cli_kling._extract_model_catalog(
        {
            "commands": {
                "text_to_video": {
                    "models": ["kling-v2-master"],
                    "params": {"modes": ["std", "pro"], "aspect_ratios": ["16:9"]},
                }
            }
        }
    )
    assert nested_catalog["text_to_video"]["params"]["modes"] == ["std", "pro"]
    assert nested_catalog["text_to_video"]["aspect_ratios"] == ["16:9"]

    acc = client.get(f"/api/cli/kling/account?profile_id={pid}", headers=ADMIN_HEADERS)
    assert acc.status_code == 200
    acc_body = acc.json()["account"]
    assert acc_body["membership_type"] == "Pro"
    assert acc_body["inspiration_balance"] == 660
    assert "access_token" not in acc_body
    assert "phone" not in acc_body

    # 退登双复检：保留凭据时返回 503 CLI_LOGOUT_INCOMPLETE
    (home_dir / "keep_cred.flag").write_text("1", encoding="utf-8")
    bad_logout = client.post(
        "/api/cli/kling/logout",
        json={"profile_id": pid, "confirmed": True},
        headers=ADMIN_HEADERS,
    )
    assert bad_logout.status_code == 503

    # 移除保留标志后正常退登，并验证冷读 login/status 与磁盘 login_state.json 一致为 logged_out（B3）
    (home_dir / "keep_cred.flag").unlink()
    ok_logout = client.post(
        "/api/cli/kling/logout",
        json={"profile_id": pid, "confirmed": True},
        headers=ADMIN_HEADERS,
    )
    assert ok_logout.status_code == 200
    assert ok_logout.json()["logged_in"] is False
    assert ok_logout.json()["credentials_present"] is False
    assert ok_logout.json()["verified"] is True
    after_logout_status = client.get(
        f"/api/cli/kling/login/status?profile_id={pid}", headers=ADMIN_HEADERS
    )
    assert after_logout_status.status_code == 200
    assert after_logout_status.json()["logged_in"] is False
    assert after_logout_status.json()["state"] == "logged_out"
    disk_after = json.loads(state_file.read_text(encoding="utf-8"))
    assert disk_after["state"] == "logged_out"
    assert disk_after["logged_in"] is False


def test_startup_recovery_cleans_stage_and_marks_interrupted(kling_env):
    data_dir = kling_env["data_dir"]
    stage_dir = data_dir / "cli_tools" / "kling" / "cn" / ".stage-orphan"
    stage_dir.mkdir(parents=True, exist_ok=True)
    node_stage = data_dir / "cli_tools" / "node" / ".stage-node"
    node_stage.mkdir(parents=True, exist_ok=True)
    inst_state = cli_kling._install_state_path("cn")
    inst_state.parent.mkdir(parents=True, exist_ok=True)
    inst_state.write_text(
        json.dumps({"state": "downloading_verifying", "region": "cn"}), encoding="utf-8"
    )

    summary = cli_kling.recover_on_startup()
    assert summary["cleaned_stages"] >= 2
    assert summary["interrupted_installs"] >= 1
    assert not stage_dir.exists()
    assert not node_stage.exists()
    assert json.loads(inst_state.read_text(encoding="utf-8"))["state"] == "interrupted"


def test_b1_state_write_oserror_releases_locks_and_allows_retry(kling_env, monkeypatch):
    """B1 回归：安装/登录状态首次写盘抛 OSError 时必须释放 L1/L2 锁并转受控 503，重试不 409 锁死。"""
    client = kling_env["client"]
    data_dir = kling_env["data_dir"]
    _write_fake_kling_cli(data_dir, monkeypatch, region="cn")

    created = client.post(
        "/api/cli/kling/profiles",
        json={"expected_version": 0, "label": "故障注入账号", "region": "cn"},
        headers=ADMIN_HEADERS,
    )
    assert created.status_code == 201
    pid = [p["profile_id"] for p in created.json()["profiles"] if p["profile_id"] != "default"][0]

    orig_write_login = cli_kling._write_login_state
    calls = {"login": 0, "install": 0}

    def _fail_once_login(profile_id, state):
        calls["login"] += 1
        if calls["login"] == 1:
            raise OSError("simulated disk full")
        return orig_write_login(profile_id, state)

    monkeypatch.setattr(cli_kling, "_write_login_state", _fail_once_login)
    r_fail = client.post(
        "/api/cli/kling/login/start",
        json={"profile_id": pid},
        headers=ADMIN_HEADERS,
    )
    assert r_fail.status_code == 503
    assert r_fail.json()["detail"]["code"] == "CLI_STATE_WRITE_FAILED"
    l2_lock, l2_gate = cli_profiles.profile_lock_paths("kling", pid)
    assert cli_profiles.is_lock_held_alive(l2_lock, l2_gate) is False

    # 立即重试必须成功（不得 409 永久锁死）
    r_retry = client.post(
        "/api/cli/kling/login/start",
        json={"profile_id": pid},
        headers=ADMIN_HEADERS,
    )
    assert r_retry.status_code == 200
    client.post(
        "/api/cli/kling/login/cancel",
        json={"profile_id": pid, "job_id": r_retry.json()["job_id"]},
        headers=ADMIN_HEADERS,
    )
    cli_kling.shutdown()

    # 同理测试未安装 global 区的 L1 写盘失败不泄漏锁
    orig_write_install = cli_kling._write_install_state

    def _fail_once_install(region, state):
        calls["install"] += 1
        if calls["install"] == 1:
            raise OSError("simulated disk full")
        return orig_write_install(region, state)

    monkeypatch.setattr(cli_kling, "_write_install_state", _fail_once_install)
    r_inst_fail = client.post(
        "/api/cli/kling/install",
        json={"region": "global", "action": "install", "confirmed": True},
        headers=ADMIN_HEADERS,
    )
    assert r_inst_fail.status_code == 503
    assert r_inst_fail.json()["detail"]["code"] == "CLI_STATE_WRITE_FAILED"
    assert cli_profiles.is_provider_lock_held("kling", scope="global") is False


def test_b2_cancel_login_never_overwrites_concurrent_terminal_state(kling_env, monkeypatch):
    """B2 回归：分支 B 须在持 L2 锁内重读并复核终态与 job_id，严禁陈旧快照覆盖并发已提交的 logged_in。"""
    client = kling_env["client"]
    data_dir = kling_env["data_dir"]
    _write_fake_kling_cli(data_dir, monkeypatch, region="cn")

    created = client.post(
        "/api/cli/kling/profiles",
        json={"expected_version": 0, "label": "并发取消账号", "region": "cn"},
        headers=ADMIN_HEADERS,
    )
    pid = [p["profile_id"] for p in created.json()["profiles"] if p["profile_id"] != "default"][0]
    from gw.api.routes_ai import require_governance_access
    from gw.core import cli_runtime

    actor_hash = cli_runtime.stable_cli_actor_key(
        require_governance_access(
            ADMIN_HEADERS.get("Authorization"),
            ADMIN_HEADERS.get("X-User-Role", "editor"),
        )
    )

    cli_kling._write_login_state(
        pid,
        {
            "job_id": "old_job_111",
            "profile_id": pid,
            "region": "cn",
            "state": "awaiting_auth",
            "actor_hash": actor_hash,
            "logged_in": None,
        },
    )
    orig_acquire = cli_profiles.acquire_profile_lock

    def _acquire_after_concurrent_commit(provider, profile_id, **kwargs):
        # 模拟抢锁前另一并发登录已完成并提交终态 new_job_222
        cli_kling._write_login_state(
            profile_id,
            {
                "job_id": "new_job_222",
                "profile_id": profile_id,
                "region": "cn",
                "state": "logged_in",
                "actor_hash": actor_hash,
                "logged_in": True,
            },
        )
        return orig_acquire(provider, profile_id, **kwargs)

    monkeypatch.setattr(cli_profiles, "acquire_profile_lock", _acquire_after_concurrent_commit)
    resp = client.post(
        "/api/cli/kling/login/cancel",
        json={"profile_id": pid, "job_id": "old_job_111"},
        headers=ADMIN_HEADERS,
    )
    assert resp.status_code == 200
    body = resp.json()
    assert body["canceled"] is False
    assert body["state"] == "logged_in"
    assert body["job_id"] == "new_job_222"
    disk = cli_kling._read_login_state(pid)
    assert disk["state"] == "logged_in"
    assert disk["job_id"] == "new_job_222"


def test_b3_logout_rejects_lingering_credentials_even_when_who_am_i_logged_out(kling_env, monkeypatch):
    """B3 回归：who_am_i 报未登录但托管 .credentials 仍残留磁盘时，退登必须返 503 CLI_LOGOUT_INCOMPLETE。"""
    client = kling_env["client"]
    data_dir = kling_env["data_dir"]
    _write_fake_kling_cli(data_dir, monkeypatch, region="cn")

    created = client.post(
        "/api/cli/kling/profiles",
        json={"expected_version": 0, "label": "残留凭据账号", "region": "cn"},
        headers=ADMIN_HEADERS,
    )
    pid = [p["profile_id"] for p in created.json()["profiles"] if p["profile_id"] != "default"][0]
    home_dir, _ = cli_profiles.ensure_managed_profile_dirs("kling", pid)
    cred_file = home_dir / ".kling" / ".credentials"
    cred_file.parent.mkdir(parents=True, exist_ok=True)
    cred_file.write_text(json.dumps({"nickname": "residual"}), encoding="utf-8")

    # 模拟 logout 退出码 0、who_am_i 报未登录，但 .credentials 仍残留在磁盘
    monkeypatch.setattr(
        cli_kling,
        "_run_kling_command",
        lambda *a, **kw: (0, "", "", None),
    )
    monkeypatch.setattr(
        cli_kling,
        "_run_who_am_i_unlocked",
        lambda ctx: {"logged_in": False, "login_reason": "not_logged_in", "masked_account": None, "payload": None, "commands": {}},
    )
    resp = client.post(
        "/api/cli/kling/logout",
        json={"profile_id": pid, "confirmed": True},
        headers=ADMIN_HEADERS,
    )
    assert resp.status_code == 503
    assert resp.json()["detail"]["code"] == "CLI_LOGOUT_INCOMPLETE"
    assert cred_file.exists()


def test_b6_unpinned_dependencies_degrades_synchronously_and_accepts_pinned(kling_env, monkeypatch, tmp_path):
    """B6 回归：精确固定 semver 依赖允许安装；未固定依赖在 GET/POST 前置同步降级 unsupported / 409。"""
    client = kling_env["client"]
    # 1. 精确固定依赖被 _check_tarball_dependencies 接受
    pinned_stage = tmp_path / "pinned_stage"
    (pinned_stage / "package").mkdir(parents=True)
    (pinned_stage / "package" / "package.json").write_text(
        json.dumps({"name": "@klingai/cli-cn", "version": "0.5.13", "dependencies": {"zod": "3.23.8"}}),
        encoding="utf-8",
    )
    cli_kling._check_tarball_dependencies(pinned_stage)

    # 2. 未固定依赖被拒绝并写入预检缓存 -> GET /install 报 unsupported + POST /install 同步 409
    unpinned_stage = tmp_path / "unpinned_stage"
    (unpinned_stage / "package").mkdir(parents=True)
    (unpinned_stage / "package" / "package.json").write_text(
        json.dumps({"name": "@klingai/cli-global", "version": "0.5.13", "dependencies": {"axios": "^1.7.0"}}),
        encoding="utf-8",
    )
    with pytest.raises(CleanroomException) as exc:
        cli_kling._check_tarball_dependencies(unpinned_stage, region="global")
    assert exc.value.code == "CLI_INSTALL_UNSUPPORTED"

    plan = client.get("/api/cli/kling/install", headers=ADMIN_HEADERS)
    assert plan.status_code == 200
    body = plan.json()
    assert body["installability"] == "unsupported"
    assert body["block_reason"] == "unpinned_dependencies"
    assert body["regions"]["global"]["installability"] == "unsupported"
    assert body["regions"]["global"]["block_reason"] == "unpinned_dependencies"
    assert body["regions"]["global"]["manual_guide"]
    # R2-B1：global 不可自动安装时，cn 区自身仍保持 available 且不受跨区污染
    assert body["regions"]["cn"]["installability"] == "available"
    assert body["regions"]["cn"]["block_reason"] is None
    assert body["regions"]["cn"]["manual_guide"] is None

    post_resp = client.post(
        "/api/cli/kling/install",
        json={"region": "global", "action": "install", "confirmed": True},
        headers=ADMIN_HEADERS,
    )
    assert post_resp.status_code == 409
    assert post_resp.json()["detail"]["code"] == "CLI_INSTALL_UNSUPPORTED"

    # R2-B2：缺合规 Node 且不可自动托管安装时，GET 返回非空 manual_guide 且 POST 同步 409 CLI_NODE_MISSING
    cli_kling._install_preflight_path("global").unlink(missing_ok=True)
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
    plan_missing = client.get("/api/cli/kling/install", headers=ADMIN_HEADERS)
    assert plan_missing.status_code == 200
    missing_body = plan_missing.json()
    assert missing_body["installability"] == "missing_node"
    assert missing_body["block_reason"] == "missing_node"
    assert missing_body["manual_guide"]
    assert cli_kling.NODE_REQUIREMENT_TEXT in missing_body["manual_guide"]
    assert missing_body["regions"]["cn"]["installability"] == "missing_node"
    assert missing_body["regions"]["cn"]["block_reason"] == "missing_node"
    assert missing_body["regions"]["cn"]["manual_guide"]
    assert cli_kling.NODE_REQUIREMENT_TEXT in missing_body["regions"]["cn"]["manual_guide"]

    post_missing = client.post(
        "/api/cli/kling/install",
        json={"region": "cn", "action": "install", "confirmed": True},
        headers=ADMIN_HEADERS,
    )
    assert post_missing.status_code == 409
    assert post_missing.json()["detail"]["code"] == "CLI_NODE_MISSING"
