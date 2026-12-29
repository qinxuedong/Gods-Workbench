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

"""免 SSH 首次管理员一次性引导码：冷启动签发、单事务原子消费与防暴力限流。

安全不变量：
- 仅在 ``local_account`` 模式且认证库零管理员时生成，且只向服务端控制台日志打印一次；
- 数据库只保存随机盐 + ``scrypt`` 哈希，绝不落盘明文，也绝不出现在未鉴权 API 响应中；
- 消费引导码、写入首个管理员、签发恢复码与建立会话在同一 ``BEGIN IMMEDIATE`` 事务内完成，
  直接复用 ``gw.core.local_accounts`` 事务内原语，任一步失败整体回滚。
"""

from __future__ import annotations

import hmac
import os
import re
import secrets
import sqlite3
import sys
import threading
import time
from typing import TextIO

from gw.core import audit as audit_log
from gw.core import local_accounts
from gw.core.config import AUTH_MODE_LOCAL_ACCOUNT, load_runtime_auth_config
from gw.core.errors import CleanroomException
from gw.core.write_window import writes_blocked

BOOTSTRAP_TTL_ENV = "GW_SETUP_BOOTSTRAP_TTL_SECONDS"
DEFAULT_BOOTSTRAP_TTL_SECONDS = 1800
MIN_BOOTSTRAP_TTL_SECONDS = 60
MAX_BOOTSTRAP_TTL_SECONDS = 86400
BOOTSTRAP_RATE_LIMIT = 10
BOOTSTRAP_RATE_WINDOW_SECONDS = 60
BOOTSTRAP_CODE_RE = re.compile(r"^GWS-[0-9A-Za-z_-]{16,128}\Z")
_BOOTSTRAP_LOCK = threading.Lock()


def _ensure_schema(db: sqlite3.Connection) -> None:
    db.executescript(
        """
        CREATE TABLE IF NOT EXISTS local_setup_bootstrap_tokens (
            token_id TEXT PRIMARY KEY,
            salt BLOB NOT NULL,
            token_hash BLOB NOT NULL,
            created_at REAL NOT NULL,
            expires_at REAL NOT NULL,
            consumed_at REAL
        );
        CREATE TABLE IF NOT EXISTS local_setup_bootstrap_limits (
            client_key TEXT PRIMARY KEY,
            window_start REAL NOT NULL,
            attempts INTEGER NOT NULL
        );
        """
    )


def _ttl_seconds() -> int:
    raw = (os.environ.get(BOOTSTRAP_TTL_ENV) or "").strip()
    if not raw:
        return DEFAULT_BOOTSTRAP_TTL_SECONDS
    try:
        parsed = int(raw)
    except ValueError:
        return DEFAULT_BOOTSTRAP_TTL_SECONDS
    return max(MIN_BOOTSTRAP_TTL_SECONDS, min(MAX_BOOTSTRAP_TTL_SECONDS, parsed))


def _print_banner(code: str, ttl_seconds: int, stream: TextIO | None = None) -> None:
    target = stream if stream is not None else sys.stdout
    minutes = max(1, ttl_seconds // 60)
    lines = (
        "=" * 60,
        f"  [首次初始化引导码]（仅显示一次，约 {minutes} 分钟内有效，用后即废）",
        f"  {code}",
        "  请在浏览器打开工作台，输入此引导码创建首位管理员。",
        "  等价命令行：python -m gw.core.local_accounts_cli setup-admin",
        "=" * 60,
    )
    print("\n".join(lines), file=target, flush=True)


def init_on_startup(
    *, stream: TextIO | None = None, now: float | None = None
) -> str | None:
    """服务冷启动钩子：仅在空库且 ``local_account`` 模式下生成并打印一次性引导码。"""
    if writes_blocked():
        return None
    if load_runtime_auth_config().mode != AUTH_MODE_LOCAL_ACCOUNT:
        return None
    moment = time.time() if now is None else float(now)
    ttl = _ttl_seconds()
    code: str | None = None
    with local_accounts.database() as db:
        db.execute("BEGIN IMMEDIATE")
        _ensure_schema(db)
        has_user = db.execute("SELECT 1 FROM local_users LIMIT 1").fetchone()
        db.execute(
            "UPDATE local_setup_bootstrap_tokens SET consumed_at=? WHERE consumed_at IS NULL",
            (moment,),
        )
        if has_user is not None:
            return None
        code = f"GWS-{secrets.token_urlsafe(18)}"
        token_id = "sbt-" + secrets.token_hex(8)
        salt = secrets.token_bytes(16)
        digest = local_accounts.password_hash(code, salt)
        db.execute(
            """INSERT INTO local_setup_bootstrap_tokens
               (token_id, salt, token_hash, created_at, expires_at, consumed_at)
               VALUES (?, ?, ?, ?, ?, NULL)""",
            (token_id, salt, digest, moment, moment + ttl),
        )
    _print_banner(code, ttl, stream=stream)
    return code


def has_active_bootstrap_token(*, now: float | None = None) -> bool:
    """返回是否存在未消费且未过期的初始化引导码（纯布尔，不暴露任何凭据）。"""
    moment = time.time() if now is None else float(now)
    try:
        with local_accounts.database() as db:
            if db.execute("SELECT 1 FROM local_users LIMIT 1").fetchone() is not None:
                return False
            table = db.execute(
                "SELECT 1 FROM sqlite_master WHERE type='table' AND name='local_setup_bootstrap_tokens'"
            ).fetchone()
            if table is None:
                return False
            row = db.execute(
                "SELECT 1 FROM local_setup_bootstrap_tokens "
                "WHERE consumed_at IS NULL AND expires_at > ? LIMIT 1",
                (moment,),
            ).fetchone()
            return row is not None
    except Exception:  # noqa: BLE001 - 状态查询降级返回 False，不阻断页面加载
        return False


def _record_rate_limit(
    db: sqlite3.Connection, client_key: str, moment: float
) -> bool:
    cutoff = moment - BOOTSTRAP_RATE_WINDOW_SECONDS
    db.execute("DELETE FROM local_setup_bootstrap_limits WHERE window_start < ?", (cutoff,))
    limit = db.execute(
        "SELECT window_start, attempts FROM local_setup_bootstrap_limits WHERE client_key=?",
        (client_key,),
    ).fetchone()
    if limit is not None and int(limit["attempts"]) >= BOOTSTRAP_RATE_LIMIT:
        return True
    db.execute(
        """INSERT INTO local_setup_bootstrap_limits VALUES (?, ?, 1)
           ON CONFLICT(client_key) DO UPDATE SET
             window_start=CASE WHEN window_start < ? THEN excluded.window_start ELSE window_start END,
             attempts=CASE WHEN window_start < ? THEN 1 ELSE attempts + 1 END""",
        (client_key, moment, cutoff, cutoff),
    )
    return False


def _match_bootstrap_token(
    db: sqlite3.Connection, code: str, moment: float
) -> tuple[str | None, str | None]:
    """恒定时间比对引导码，返回 ``(matched_token_id, failure_code)``。"""
    candidate = (code or "").strip()
    if not BOOTSTRAP_CODE_RE.fullmatch(candidate):
        local_accounts.password_hash("invalid-bootstrap-code", b"\x00" * 16)
        return None, "SETUP_BOOTSTRAP_INVALID"
    rows = db.execute(
        "SELECT token_id, salt, token_hash, expires_at, consumed_at "
        "FROM local_setup_bootstrap_tokens ORDER BY created_at DESC LIMIT 20"
    ).fetchall()
    matched_active: str | None = None
    matched_expired = False
    for row in rows:
        digest = local_accounts.password_hash(candidate, row["salt"])
        if not hmac.compare_digest(digest, row["token_hash"]):
            continue
        if row["consumed_at"] is not None:
            return None, "SETUP_BOOTSTRAP_INVALID"
        if float(row["expires_at"]) <= moment:
            matched_expired = True
            continue
        matched_active = str(row["token_id"])
        break
    if matched_active is not None:
        return matched_active, None
    if matched_expired:
        return None, "SETUP_BOOTSTRAP_EXPIRED"
    return None, "SETUP_BOOTSTRAP_INVALID"


def create_first_admin_with_bootstrap(
    username: str,
    password: str,
    bootstrap_code: str,
    client_key: str,
    *,
    now: float | None = None,
) -> tuple[dict, str, list[str]]:
    """在单一 ``BEGIN IMMEDIATE`` 事务内原子消费引导码并创建首位管理员。"""
    if not local_accounts.USERNAME.fullmatch(username) or not local_accounts._valid_password(
        password
    ):
        raise CleanroomException(
            400,
            "LOCAL_ACCOUNT_INVALID",
            "账号需为3–64位字母、数字、点、短横线或下划线；密码需8–128个字符且同时包含字母和数字，不强制特殊符号",
        )

    moment = time.time() if now is None else float(now)
    failure: CleanroomException | None = None
    result: tuple[dict, str, list[str]] | None = None
    with _BOOTSTRAP_LOCK, local_accounts.database() as db:
        db.execute("BEGIN IMMEDIATE")
        _ensure_schema(db)
        if db.execute("SELECT 1 FROM local_users LIMIT 1").fetchone() is not None:
            failure = CleanroomException(
                409, "LOCAL_ACCOUNT_EXISTS", "管理员已经创建，请直接登录"
            )
        elif _record_rate_limit(db, client_key, moment):
            failure = CleanroomException(
                429, "SETUP_BOOTSTRAP_RATE_LIMITED", "引导码尝试过于频繁，请一分钟后重试"
            )
        else:
            token_id, err_code = _match_bootstrap_token(db, bootstrap_code, moment)
            if err_code == "SETUP_BOOTSTRAP_EXPIRED":
                failure = CleanroomException(
                    410,
                    "SETUP_BOOTSTRAP_EXPIRED",
                    "初始化引导码已过期，请重启容器查看新引导码或使用 setup-admin 命令",
                )
            elif token_id is None:
                failure = CleanroomException(
                    403,
                    "SETUP_BOOTSTRAP_INVALID",
                    "初始化引导码错误或已使用，请核对服务端控制台日志",
                )
            else:
                updated = db.execute(
                    "UPDATE local_setup_bootstrap_tokens SET consumed_at=? "
                    "WHERE token_id=? AND consumed_at IS NULL AND expires_at > ?",
                    (moment, token_id, moment),
                )
                if updated.rowcount != 1:
                    failure = CleanroomException(
                        403,
                        "SETUP_BOOTSTRAP_INVALID",
                        "初始化引导码已失效，请重试",
                    )
                else:
                    user_id = local_accounts._insert_admin_row(db, username.lower(), password)
                    recovery_codes = local_accounts._issue_recovery_codes(db, user_id)
                    session_token = local_accounts._new_session(db, user_id)
                    row = db.execute(
                        "SELECT * FROM local_users WHERE user_id=?", (user_id,)
                    ).fetchone()
                    db.execute(
                        "DELETE FROM local_setup_bootstrap_limits WHERE client_key=?",
                        (client_key,),
                    )
                    result = (local_accounts._principal(row), session_token, recovery_codes)

    if failure is not None:
        audit_log.record_auth_event(
            audit_log.EVENT_LOGIN_DENIED,
            outcome=audit_log.OUTCOME_DENIED,
            reason=failure.code,
            auth_mode=AUTH_MODE_LOCAL_ACCOUNT,
        )
        raise failure

    assert result is not None
    principal, session_token, recovery_codes = result
    audit_log.record_management_event(
        audit_log.EVENT_BOOTSTRAP_COMPLETED,
        outcome=audit_log.OUTCOME_SUCCEEDED,
        reason="setup_bootstrap_code",
        subject=principal["user_id"],
        role=principal["role"],
        auth_mode=AUTH_MODE_LOCAL_ACCOUNT,
    )
    return principal, session_token, recovery_codes


__all__ = [
    "BOOTSTRAP_CODE_RE",
    "BOOTSTRAP_RATE_LIMIT",
    "BOOTSTRAP_RATE_WINDOW_SECONDS",
    "BOOTSTRAP_TTL_ENV",
    "DEFAULT_BOOTSTRAP_TTL_SECONDS",
    "create_first_admin_with_bootstrap",
    "has_active_bootstrap_token",
    "init_on_startup",
]
