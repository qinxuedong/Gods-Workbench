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

"""Agent 宿主 SQLite 建表迁移与配置摘要领域服务。"""

from __future__ import annotations

import contextlib
from collections.abc import Callable, Iterable, Mapping
from typing import Any

from gw.agent_runtime.models import Mode

_HOST_TABLES_DDL = """
CREATE TABLE IF NOT EXISTS host_agent_bindings (
    run_id TEXT PRIMARY KEY,
    project_id TEXT NOT NULL,
    actor_id TEXT NOT NULL,
    identity_domain TEXT NOT NULL,
    auth_mode TEXT NOT NULL,
    owner_key TEXT NOT NULL,
    session_fingerprint TEXT NOT NULL CHECK(length(session_fingerprint)=64),
    profile_id TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS ix_host_agent_bindings_project ON host_agent_bindings(project_id, run_id);
CREATE TABLE IF NOT EXISTS host_agent_profiles (
    config_id TEXT PRIMARY KEY,
    config_json TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS host_agent_create_keys (
    project_id TEXT NOT NULL,
    actor_id TEXT NOT NULL,
    identity_domain TEXT NOT NULL,
    idempotency_key TEXT NOT NULL,
    request_fingerprint TEXT NOT NULL,
    request_json TEXT NOT NULL,
    run_id TEXT,
    job_id TEXT,
    PRIMARY KEY(project_id, actor_id, identity_domain, idempotency_key)
);
CREATE TABLE IF NOT EXISTS host_agent_budget_ledger (
    operation_id TEXT PRIMARY KEY,
    run_id TEXT,
    state TEXT NOT NULL,
    reason TEXT NOT NULL,
    updated_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS host_episode_orchestrations (
    run_id TEXT PRIMARY KEY,
    pipeline_id TEXT NOT NULL,
    project_id TEXT NOT NULL,
    mode TEXT NOT NULL,
    action TEXT NOT NULL,
    stage_range_json TEXT NOT NULL,
    stop_gates_json TEXT NOT NULL,
    max_model_calls INTEGER,
    orchestration_epoch INTEGER NOT NULL,
    stage_snapshots_json TEXT NOT NULL DEFAULT '{}',
    updated_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS ix_host_episode_orch_pipeline
    ON host_episode_orchestrations(pipeline_id, updated_at);
"""


def _migrate_create_keys_job_ids(
    db: Any,
    *,
    agent_job_id_prefix: str,
    next_sequence_fn: Callable[[str, Iterable[str]], str],
) -> None:
    create_key_columns = {
        row["name"]
        for row in db.execute("PRAGMA table_info(host_agent_create_keys)").fetchall()
    }
    if "job_id" not in create_key_columns:
        db.execute("ALTER TABLE host_agent_create_keys ADD COLUMN job_id TEXT")
    existing_job_ids = [
        str(row["job_id"])
        for row in db.execute(
            "SELECT job_id FROM host_agent_create_keys WHERE job_id IS NOT NULL"
        ).fetchall()
    ]
    legacy_keys = db.execute(
        "SELECT project_id,actor_id,identity_domain,idempotency_key "
        "FROM host_agent_create_keys WHERE job_id IS NULL "
        "ORDER BY project_id,actor_id,identity_domain,idempotency_key"
    ).fetchall()
    for row in legacy_keys:
        job_id = next_sequence_fn(agent_job_id_prefix, iter(existing_job_ids))
        db.execute(
            "UPDATE host_agent_create_keys SET job_id=? "
            "WHERE project_id=? AND actor_id=? AND identity_domain=? AND idempotency_key=? "
            "AND job_id IS NULL",
            (
                job_id,
                row["project_id"],
                row["actor_id"],
                row["identity_domain"],
                row["idempotency_key"],
            ),
        )
        existing_job_ids.append(job_id)
    db.execute(
        "CREATE UNIQUE INDEX IF NOT EXISTS ix_host_agent_create_keys_job_id "
        "ON host_agent_create_keys(job_id) WHERE job_id IS NOT NULL"
    )
    db.execute(
        "CREATE UNIQUE INDEX IF NOT EXISTS ix_host_agent_create_keys_run_id "
        "ON host_agent_create_keys(run_id) WHERE run_id IS NOT NULL"
    )


def _migrate_budget_ledger_run_ids(db: Any, *, budget_cls: Any) -> None:
    budget_columns = {
        row["name"]
        for row in db.execute("PRAGMA table_info(host_agent_budget_ledger)").fetchall()
    }
    if "run_id" not in budget_columns:
        db.execute("ALTER TABLE host_agent_budget_ledger ADD COLUMN run_id TEXT")
    legacy = db.execute(
        "SELECT operation_id FROM host_agent_budget_ledger WHERE run_id IS NULL"
    ).fetchall()
    for row in legacy:
        run_id = budget_cls._run_id_for_operation(row["operation_id"])
        if run_id is None:
            run_id = budget_cls._legacy_run_id_from_invocations(
                db, row["operation_id"]
            )
        if run_id is not None:
            db.execute(
                "UPDATE host_agent_budget_ledger SET run_id=? WHERE operation_id=? AND run_id IS NULL",
                (run_id, row["operation_id"]),
            )
    db.execute(
        "CREATE INDEX IF NOT EXISTS ix_host_agent_budget_run_state "
        "ON host_agent_budget_ledger(run_id, state)"
    )


def initialize_host_tables(
    database: Any,
    *,
    budget_cls: Any,
    agent_job_id_prefix: str,
    next_sequence_fn: Callable[[str, Iterable[str]], str],
) -> None:
    """初始化宿主扩展表并在写事务内串行执行历史列与标识回填。"""
    with database.connect() as db:
        db.executescript(_HOST_TABLES_DDL)
        db.execute("BEGIN IMMEDIATE")
        try:
            _migrate_create_keys_job_ids(
                db,
                agent_job_id_prefix=agent_job_id_prefix,
                next_sequence_fn=next_sequence_fn,
            )
            _migrate_budget_ledger_run_ids(db, budget_cls=budget_cls)
            db.commit()
        except Exception:
            db.rollback()
            raise


def _collect_configured_providers(
    raw: Mapping[str, Any],
    model_resolver: Callable[[str | None, str | None], Mapping[str, str]],
) -> list[dict[str, Any]]:
    providers: list[dict[str, Any]] = []
    raw_providers = raw.get("providers", [])
    if not isinstance(raw_providers, list):
        return providers
    for provider in raw_providers:
        if not isinstance(provider, Mapping) or not provider.get("configured"):
            continue
        provider_id = provider.get("provider_id")
        models = provider.get("models", [])
        if not isinstance(provider_id, str) or not isinstance(models, list):
            continue
        allowed = []
        for model in models:
            if not isinstance(model, str):
                continue
            with contextlib.suppress(Exception):  # 不可解析的模型跳过
                resolved = model_resolver(provider_id, model)
                if (
                    resolved.get("provider_id") == provider_id
                    and resolved.get("model") == model
                ):
                    allowed.append(model)
        if allowed:
            providers.append({"provider_id": provider_id, "models": allowed})
    return providers


def build_config_summary(integration: Any) -> dict[str, Any]:
    """生成可供前端与运行创建消费的服务端模型配置摘要与内容寻址快照列表。"""
    try:
        raw = dict(integration.configuration_provider())
    except Exception:
        raw = {
            "configured": False,
            "configuration_status": "misconfigured",
            "providers": [],
            "default_provider_id": None,
        }
    providers = _collect_configured_providers(raw, integration.model_resolver)
    provider_ready = bool(providers)
    call_limit, call_limit_source = integration.current_model_call_limit()
    call_limit_ready = call_limit is not None
    ready = provider_ready and call_limit_ready
    default_provider_id = raw.get("default_provider_id")
    if default_provider_id not in {p["provider_id"] for p in providers}:
        default_provider_id = (
            providers[0]["provider_id"] if len(providers) == 1 else None
        )

    profiles: list[dict[str, str]] = []
    for provider in providers:
        for model in provider["models"]:
            for mode in (Mode.approval, Mode.automatic):
                profile = integration._new_content_addressed_profile(
                    mode=mode,
                    provider_id=provider["provider_id"],
                    model=model,
                )
                version = profile.config_snapshot_id.root
                profiles.append(
                    {
                        "config_snapshot_id": version,
                        "version": version,
                        "provider_id": provider["provider_id"],
                        "model": model,
                        "mode": mode.value,
                    }
                )
    return {
        "ready": ready,
        "configured": ready,
        "reason": None
        if ready
        else (
            "model_call_limit_missing_or_invalid"
            if not call_limit_ready
            else "provider_configuration_missing_or_invalid"
        ),
        "default_provider_id": default_provider_id,
        "providers": providers,
        "profiles": profiles,
        "capabilities": {
            "modes": [Mode.automatic.value, Mode.approval.value],
            "typed_messages": True,
            "durable_status": True,
            "manual_review": True,
            "revision_limit": 8,
            "rollback_limit": 3,
            "max_model_calls_per_run": call_limit,
            "model_call_limit_source": call_limit_source,
            "cost_state": "unknown",
        },
    }
