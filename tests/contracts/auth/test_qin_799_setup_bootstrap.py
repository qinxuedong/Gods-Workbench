# Copyright 2026 qinxuedong (Gods-Workbench Authors)
# SPDX-License-Identifier: FSL-1.1-Apache-2.0

"""QIN-799 免 SSH 首次管理员一次性引导码契约测试。"""

from __future__ import annotations

import contextlib
import io
import os
import subprocess
import sys
import threading
import time
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path

import pytest
from fastapi import FastAPI
from fastapi.responses import JSONResponse
from fastapi.testclient import TestClient

from gw.api import routes_auth, routes_local_accounts
from gw.core import local_accounts, setup_bootstrap, storage
from gw.core.errors import CleanroomException


def _build_app() -> FastAPI:
    app = FastAPI()

    @app.exception_handler(CleanroomException)
    async def _handle_cleanroom(_request, exc: CleanroomException) -> JSONResponse:
        return JSONResponse(
            status_code=exc.status_code,
            content={"detail": {"code": exc.code, "message": exc.message}},
        )

    app.include_router(routes_auth.router)
    app.include_router(routes_local_accounts.router)
    return app


def _configure_env(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> Path:
    prod_root = tmp_path / "single-vol"
    monkeypatch.setenv("GW_RUNTIME_MODE", "prod")
    monkeypatch.setenv("GW_PROD_ROOT", str(prod_root))
    monkeypatch.setenv("GW_AUTH_MODE", "local_account")
    monkeypatch.setenv("GW_TRUSTED_LOCAL", "0")
    monkeypatch.delenv("GW_DATA_DIR", raising=False)
    monkeypatch.delenv("GW_LOCAL_AUTH_DB", raising=False)
    monkeypatch.delenv("GW_VIDEO_DATA_DIR", raising=False)
    return prod_root


def test_cold_start_prints_once_stores_only_hash_and_hot_start_is_silent(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    prod_root = _configure_env(tmp_path, monkeypatch)
    stream = io.StringIO()
    code = setup_bootstrap.init_on_startup(stream=stream, now=1000.0)

    assert code is not None
    assert setup_bootstrap.BOOTSTRAP_CODE_RE.fullmatch(code)
    banner = stream.getvalue()
    assert code in banner
    assert "run --rm --no-deps -it" in banner
    assert "setup-admin" in banner
    assert setup_bootstrap.has_active_bootstrap_token(now=1001.0) is True

    # 数据库文件不得包含引导码明文。
    db_bytes = (prod_root / "auth" / "auth.sqlite3").read_bytes()
    assert code.encode("utf-8") not in db_bytes

    # 建号后热启动不再打印引导码，且清理未消费旧令牌。
    local_accounts.create_first_admin("admin1", "Pass12345")
    hot_stream = io.StringIO()
    assert setup_bootstrap.init_on_startup(stream=hot_stream, now=1010.0) is None
    assert hot_stream.getvalue() == ""
    assert setup_bootstrap.has_active_bootstrap_token(now=1011.0) is False


def test_begin_immediate_transaction_stays_active_end_to_end(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    """护栏：BEGIN IMMEDIATE 后直至事务提交前全程保持 db.in_transaction=True。"""
    _configure_env(tmp_path, monkeypatch)
    tx_states: list[tuple[str, bool]] = []

    orig_consume = setup_bootstrap._consume_and_create_admin

    def _spy_consume(db, *args, **kwargs):
        tx_states.append(("before_local_users_check", bool(db.in_transaction)))
        return orig_consume(db, *args, **kwargs)

    orig_match = setup_bootstrap._match_bootstrap_token

    def _spy_match(db, code: str, moment: float):
        tx_states.append(("before_match", bool(db.in_transaction)))
        result = orig_match(db, code, moment)
        tx_states.append(("after_match", bool(db.in_transaction)))
        return result

    orig_insert = local_accounts._insert_admin_row

    def _spy_insert(db, username: str, password: str):
        tx_states.append(("before_insert_admin", bool(db.in_transaction)))
        return orig_insert(db, username, password)

    monkeypatch.setattr(setup_bootstrap, "_consume_and_create_admin", _spy_consume)
    monkeypatch.setattr(setup_bootstrap, "_match_bootstrap_token", _spy_match)
    monkeypatch.setattr(local_accounts, "_insert_admin_row", _spy_insert)

    code = setup_bootstrap.init_on_startup(stream=io.StringIO(), now=2000.0)
    assert code is not None

    setup_bootstrap.create_first_admin_with_bootstrap(
        "txadmin", "Password123", code, "192.168.1.40", now=2005.0
    )
    assert tx_states == [
        ("before_local_users_check", True),
        ("before_match", True),
        ("after_match", True),
        ("before_insert_admin", True),
    ]


def test_concurrent_init_on_startup_across_connections_prints_single_valid_banner(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    """护栏：绕开进程内互斥锁，两路独立连接对齐并发冷启动仅签发并打印 1 个有效引导码。"""
    _configure_env(tmp_path, monkeypatch)
    monkeypatch.setattr(setup_bootstrap, "_BOOTSTRAP_LOCK", contextlib.nullcontext())

    # 模拟服务运行态已持有数据目录锁，使两路独立 SQLite 连接同时冲入 BEGIN IMMEDIATE。
    data_root = storage.data_root()
    data_root.mkdir(parents=True, exist_ok=True)
    storage.acquire_data_dir_lock(data_root)
    try:
        # 预先建表，随后用栅栏让两路独立连接同时冲入 BEGIN IMMEDIATE。
        with local_accounts.database() as db:
            setup_bootstrap._ensure_schema(db)

        barrier = threading.Barrier(2)
        orig_ensure = setup_bootstrap._ensure_schema

        def _aligned_ensure(db) -> None:
            orig_ensure(db)
            barrier.wait(timeout=5.0)

        monkeypatch.setattr(setup_bootstrap, "_ensure_schema", _aligned_ensure)

        def _run_startup(_idx: int) -> tuple[str | None, str]:
            buf = io.StringIO()
            issued = setup_bootstrap.init_on_startup(stream=buf, now=3000.0)
            return issued, buf.getvalue()

        with ThreadPoolExecutor(max_workers=2) as pool:
            outcomes = list(pool.map(_run_startup, (1, 2)))
    finally:
        monkeypatch.setattr(setup_bootstrap, "_ensure_schema", orig_ensure)
        storage.release_data_dir_lock(data_root)

    issued_codes = [code for code, _ in outcomes if code is not None]
    banners = [text for _, text in outcomes if text]
    assert len(issued_codes) == 1
    assert len(banners) == 1
    assert issued_codes[0] in banners[0]

    # 打印出的唯一引导码必须真实可用，未被另一路作废。
    principal, session_token, recovery_codes = setup_bootstrap.create_first_admin_with_bootstrap(
        "firstadmin", "Password123", issued_codes[0], "192.168.1.41", now=3010.0
    )
    assert principal["username"] == "firstadmin"
    assert session_token
    assert len(recovery_codes) == 8


def test_status_exposes_boolean_only_and_lan_without_code_stays_403(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    _configure_env(tmp_path, monkeypatch)
    stream = io.StringIO()
    code = setup_bootstrap.init_on_startup(stream=stream)
    assert code is not None

    client = TestClient(_build_app(), client=("192.168.1.50", 51234))
    status = client.get("/api/asset-auth/status")
    assert status.status_code == 200
    body = status.json()
    assert body["setup_required"] is True
    assert body["setup_bootstrap_available"] is True
    assert code not in status.text
    assert "GWS-" not in status.text

    # 局域网不提供引导码仍严格返回 403 LOCAL_SETUP_ONLY。
    denied = client.post(
        "/api/asset-auth/local/setup",
        json={"username": "admin1", "password": "Password123"},
    )
    assert denied.status_code == 403
    assert denied.json()["detail"]["code"] == "LOCAL_SETUP_ONLY"


def test_bootstrap_invalid_expired_rate_limit_and_valid_setup_flow(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    _configure_env(tmp_path, monkeypatch)
    stream = io.StringIO()
    now = time.time()
    code = setup_bootstrap.init_on_startup(stream=stream, now=now)
    assert code is not None

    # 过期校验 -> 410，且文案明确提示停服后用 run --rm --no-deps -it
    with pytest.raises(CleanroomException) as expired_exc:
        setup_bootstrap.create_first_admin_with_bootstrap(
            "admin1", "Password123", code, "192.168.1.60", now=now + 5000.0
        )
    assert expired_exc.value.status_code == 410
    assert expired_exc.value.code == "SETUP_BOOTSTRAP_EXPIRED"
    assert "run --rm --no-deps -it" in expired_exc.value.message

    # 错误码 + 限流 -> 403 后触发 429
    for _ in range(setup_bootstrap.BOOTSTRAP_RATE_LIMIT):
        with pytest.raises(CleanroomException) as bad_exc:
            setup_bootstrap.create_first_admin_with_bootstrap(
                "admin1", "Password123", "GWS-wrongcode0000000000", "192.168.1.61", now=now + 10.0
            )
        assert bad_exc.value.status_code == 403
    with pytest.raises(CleanroomException) as rate_exc:
        setup_bootstrap.create_first_admin_with_bootstrap(
            "admin1", "Password123", code, "192.168.1.61", now=now + 15.0
        )
    assert rate_exc.value.status_code == 429
    assert rate_exc.value.code == "SETUP_BOOTSTRAP_RATE_LIMITED"

    # 换用未限流客户端通过 HTTP 端点正常创建首管
    client = TestClient(_build_app(), client=("192.168.1.77", 51234))
    created = client.post(
        "/api/asset-auth/local/setup",
        json={
            "username": "nasadmin",
            "password": "Password123",
            "bootstrap_code": code,
        },
    )
    assert created.status_code == 201
    payload = created.json()
    assert payload["authenticated"] is True
    assert payload["principal"]["username"] == "nasadmin"
    assert len(payload["recovery_codes"]) == 8
    set_cookie = created.headers.get("set-cookie", "")
    assert "HttpOnly" in set_cookie
    assert "samesite=strict" in set_cookie.lower()

    # 建号后再次提交同一引导码返回 409 LOCAL_ACCOUNT_EXISTS
    replay = client.post(
        "/api/asset-auth/local/setup",
        json={
            "username": "secondadmin",
            "password": "Password123",
            "bootstrap_code": code,
        },
    )
    assert replay.status_code == 409
    assert replay.json()["detail"]["code"] == "LOCAL_ACCOUNT_EXISTS"

    status_after = client.get("/api/asset-auth/status").json()
    assert status_after["setup_required"] is False
    assert status_after["setup_bootstrap_available"] is False


def test_concurrent_dual_submit_across_connections_yields_exact_one_201_and_one_409(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    """护栏：绕开进程内互斥锁，两路独立连接对齐并发建号依赖 SQLite BEGIN IMMEDIATE 严格一成一拒。"""
    _configure_env(tmp_path, monkeypatch)
    code = setup_bootstrap.init_on_startup(stream=io.StringIO())
    assert code is not None

    monkeypatch.setattr(setup_bootstrap, "_BOOTSTRAP_LOCK", contextlib.nullcontext())
    data_root = storage.data_root()
    data_root.mkdir(parents=True, exist_ok=True)
    storage.acquire_data_dir_lock(data_root)
    try:
        barrier = threading.Barrier(2)
        orig_ensure = setup_bootstrap._ensure_schema

        def _aligned_ensure(db) -> None:
            orig_ensure(db)
            barrier.wait(timeout=5.0)

        monkeypatch.setattr(setup_bootstrap, "_ensure_schema", _aligned_ensure)

        def _attempt(idx: int) -> tuple[str, int]:
            try:
                setup_bootstrap.create_first_admin_with_bootstrap(
                    f"admin{idx}", "Password123", code, f"192.168.1.{80 + idx}"
                )
                return ("ok", 201)
            except CleanroomException as exc:
                return (exc.code, exc.status_code)

        with ThreadPoolExecutor(max_workers=2) as pool:
            outcomes = list(pool.map(_attempt, (1, 2)))
    finally:
        monkeypatch.setattr(setup_bootstrap, "_ensure_schema", orig_ensure)
        storage.release_data_dir_lock(data_root)

    statuses = sorted(status for _, status in outcomes)
    assert statuses == [201, 409]
    with local_accounts.database() as db:
        count = db.execute("SELECT COUNT(*) FROM local_users").fetchone()[0]
    assert count == 1


@pytest.mark.parametrize(
    "failing_hook",
    ["_insert_admin_row", "_issue_recovery_codes", "_new_session"],
)
def test_mid_transaction_failure_rolls_back_atomically_and_keeps_token_usable(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch, failing_hook: str
) -> None:
    _configure_env(tmp_path, monkeypatch)
    code = setup_bootstrap.init_on_startup(stream=io.StringIO())
    assert code is not None

    original = getattr(local_accounts, failing_hook)

    def _boom(*_args, **_kwargs):
        raise RuntimeError(f"injected failure in {failing_hook}")

    monkeypatch.setattr(local_accounts, failing_hook, _boom)
    with pytest.raises(RuntimeError, match="injected failure"):
        setup_bootstrap.create_first_admin_with_bootstrap(
            "admin1", "Password123", code, "192.168.1.90"
        )

    # 故障回滚后零管理员且引导码未被消费。
    with local_accounts.database() as db:
        assert db.execute("SELECT COUNT(*) FROM local_users").fetchone()[0] == 0
        row = db.execute("SELECT consumed_at FROM local_setup_bootstrap_tokens").fetchone()
        assert row is not None and row["consumed_at"] is None

    # 恢复原函数后使用同一引导码仍可完整创建首管。
    monkeypatch.setattr(local_accounts, failing_hook, original)
    principal, session_token, recovery_codes = setup_bootstrap.create_first_admin_with_bootstrap(
        "admin1", "Password123", code, "192.168.1.90"
    )
    assert principal["username"] == "admin1"
    assert session_token
    assert len(recovery_codes) == 8


def test_cli_setup_admin_subprocess_equivalence_and_lock_boundary(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    """真实子进程验证 CLI setup-admin 与引导码流程状态等价，以及持锁态被 LOCK_HELD 拒绝。"""
    prod_root = _configure_env(tmp_path, monkeypatch)
    repo_root = Path(__file__).resolve().parents[3]
    env = os.environ.copy()
    env.update(
        {
            "GW_RUNTIME_MODE": "prod",
            "GW_PROD_ROOT": str(prod_root),
            "GW_AUTH_MODE": "local_account",
            "GW_TRUSTED_LOCAL": "0",
            "PYTHONUTF8": "1",
        }
    )
    for legacy_key in ("GW_DATA_DIR", "GW_LOCAL_AUTH_DB", "GW_VIDEO_DATA_DIR"):
        env.pop(legacy_key, None)

    cli_driver = (
        "import getpass, sys; "
        "from gw.core import local_accounts_cli; "
        "getpass.getpass = lambda _p='': input(); "
        "sys.exit(local_accounts_cli.main(['setup-admin']))"
    )

    # 1. 服务运行中持锁态：CLI 子进程必须被跨进程锁拒绝（LOCK_HELD）。
    data_root = storage.data_root()
    data_root.mkdir(parents=True, exist_ok=True)
    storage.acquire_data_dir_lock(data_root)
    try:
        locked = subprocess.run(  # noqa: S603  # 测试以参数列表调用本地隔离进程，不启用 shell
            [sys.executable, "-c", cli_driver],
            cwd=str(repo_root),
            env=env,
            input="cliadmin\nPass12345\nPass12345\n",
            capture_output=True,
            text=True,
            encoding="utf-8",
            timeout=20,
            check=False,
        )
        assert locked.returncode == 1
        assert "LOCK_HELD" in (locked.stdout + locked.stderr)
    finally:
        storage.release_data_dir_lock(data_root)

    # 2. 停服释放数据锁后：CLI 子进程成功创建首管并输出恢复码。
    created = subprocess.run(  # noqa: S603  # 测试以参数列表调用本地隔离进程，不启用 shell
        [sys.executable, "-c", cli_driver],
        cwd=str(repo_root),
        env=env,
        input="cliadmin\nPass12345\nPass12345\n",
        capture_output=True,
        text=True,
        encoding="utf-8",
        timeout=20,
        check=False,
    )
    assert created.returncode == 0, created.stdout + created.stderr
    assert "管理员创建成功" in created.stdout

    # 3. 随后启动服务：init_on_startup 静默不发引导码，status/setup 封闭，CLI 账户可正常登录。
    stream = io.StringIO()
    assert setup_bootstrap.init_on_startup(stream=stream) is None
    assert stream.getvalue() == ""

    client = TestClient(_build_app(), client=("192.168.1.95", 51234))
    status = client.get("/api/asset-auth/status").json()
    assert status["setup_required"] is False
    assert status["setup_bootstrap_available"] is False

    blocked_setup = client.post(
        "/api/asset-auth/local/setup",
        json={"username": "otheradmin", "password": "Password123", "bootstrap_code": "GWS-1234567890abcdef"},
    )
    assert blocked_setup.status_code == 409
    assert blocked_setup.json()["detail"]["code"] == "LOCAL_ACCOUNT_EXISTS"

    logged_in = client.post(
        "/api/asset-auth/local/login",
        json={"username": "cliadmin", "password": "Pass12345"},
    )
    assert logged_in.status_code == 200
    assert logged_in.json()["authenticated"] is True
    assert logged_in.json()["principal"]["username"] == "cliadmin"
