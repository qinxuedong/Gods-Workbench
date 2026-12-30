"""Same-process, Cookie-authenticated host composition for durable AgentRuns."""

from __future__ import annotations

import asyncio
import base64
import contextlib
import contextvars
import hashlib
import inspect
import json
import os
from collections.abc import Callable, Mapping
from typing import Any

from gw.agent_episode.gates import GateStore
from gw.agent_episode.runtime_bridge import EpisodeRuntimeBridge as EpisodeRuntimeBridge
from gw.agent_episode.scoring import SCORING_RULE_VERSION, STAGE_WEIGHTS
from gw.agent_runtime.adapters.global_scoped_tools import (
    GlobalPlanStore,
    GlobalScopedToolService,
    register_default_global_tool_handlers,
)
from gw.agent_runtime.adapters.invocation import SafeInvocationDispatcher
from gw.agent_runtime.adapters.pipeline_tools import PipelineToolServices
from gw.agent_runtime.application import (
    HostIdentityProjectAdapter as HostIdentityProjectAdapter,
)
from gw.agent_runtime.application import (
    RuntimeAgentUseCase,
)
from gw.agent_runtime.errors import DomainError
from gw.agent_runtime.models import (
    BudgetDecision,
    BudgetReservationRequest,
    BudgetSettlement,
    BudgetState,
    CallLimits,
    ConfigSnapshot,
    ErrorCode,
    Identifier,
    MessageRole,
    Mode,
    ModelCapabilities,
    ModelInvocationRequest,
    ModelInvocationResult,
    Reason,
    RunStatus,
    UtcDateTime,
    Version,
)
from gw.agent_runtime.repository import utc_now
from gw.agent_runtime.storage.sqlite import SQLiteDatabase
from gw.agent_runtime.worker import RuntimeBackgroundWorker
from gw.core import local_accounts
from gw.core import session as session_store
from gw.core.auth import (
    EDIT_ROLES,
    KNOWN_ROLES,
    AuthContext,
    oidc_session_trust_failure_reason,
)
from gw.core.config import (
    AUTH_MODE_LOCAL_ACCOUNT,
    AUTH_MODE_OIDC,
    load_runtime_auth_config,
)
from gw.core.errors import CleanroomException, ForbiddenException, UnauthorizedException
from gw.core.runtime_paths import (
    RuntimePaths,
)
from gw.core.runtime_paths import (
    resolve_runtime_paths as resolve_runtime_paths,
)
from gw.core.storage import next_sequence
from gw.projects_hub import service as projects_service_module  # noqa: F401
from gw.projects_hub.service import ProjectsService, owner_key_for_context
from gw.settings import chat as chat_runtime
from gw.settings.execution_config import (
    ModelCallLimitResolution,
    resolve_effective_model_call_limit,
)


def _token_fingerprint(session_id: str) -> str:
    return hashlib.sha256(session_id.encode("utf-8")).hexdigest()


def _model_ref(provider_id: str, model: str) -> Identifier:
    raw = json.dumps(
        [provider_id, model], ensure_ascii=True, separators=(",", ":")
    ).encode("utf-8")
    return Identifier(
        "gw-chat:" + base64.urlsafe_b64encode(raw).decode("ascii").rstrip("=")
    )


_MODEL_CALL_LIMIT_ENV = "GW_AGENT_MAX_MODEL_CALLS_PER_RUN"
_WRITEBACK_TARGET_ROOT_ENV = "GW_AGENT_WRITEBACK_TARGET_ROOT_ID"
_DEFAULT_WRITEBACK_TARGET_ROOT_ID = "agent_outputs"
AGENT_JOB_ID_PREFIX = "job_agent_"


class _UnavailableStageCandidateService:
    """宿主未注入真实阶段候选服务时的失败关闭边界，不伪造生成结果。"""

    async def generate_stage_candidate(
        self,
        *,
        run_id: str,
        stage: str,
        idempotency_key: str,
        instructions: str | None,
    ) -> Mapping[str, Any]:
        raise DomainError(
            ErrorCode.CAPABILITY_UNSUPPORTED,
            "Host stage candidate capability is not configured.",
            request_id=run_id,
        )


def _build_host_artifact_writeback(
    target_root_id: str | None = None,
) -> Callable[[Mapping[str, Any]], Any]:
    """把阶段产物写回契约接到素材注册表；来源链按 ProducedAssetProvenance 校验。"""
    from gw.asset_registry.models import ProducedAssetProvenance
    from gw.asset_registry.service import default_asset_registry_service

    resolved_root_id = (
        target_root_id
        or os.environ.get(_WRITEBACK_TARGET_ROOT_ENV)
        or _DEFAULT_WRITEBACK_TARGET_ROOT_ID
    )

    def write_back(payload: Mapping[str, Any]) -> Any:
        provenance = ProducedAssetProvenance.model_validate(
            payload.get("provenance")
        )
        return default_asset_registry_service.register_produced_asset(
            str(payload.get("asset_id") or ""),
            provenance=provenance.model_dump(mode="json"),
            target_root_id=resolved_root_id,
            metadata=dict(payload.get("metadata") or {}),
        )

    return write_back


def _configured_model_call_limit() -> int | None:
    """当前生效的单任务调用上限；兼容旧调用名，实际按 env > 持久化设置 > 默认 30 热解析。"""
    return resolve_effective_model_call_limit().value


def _decode_model_ref(value: Identifier) -> tuple[str, str]:
    prefix = "gw-chat:"
    if not value.root.startswith(prefix):
        raise ValueError("The captured model reference is not a host Chat model.")
    encoded = value.root[len(prefix) :]
    decoded = base64.urlsafe_b64decode(encoded + "=" * (-len(encoded) % 4))
    payload = json.loads(decoded)
    if (
        not isinstance(payload, list)
        or len(payload) != 2
        or not all(isinstance(item, str) and item for item in payload)
    ):
        raise ValueError("The captured model reference is invalid.")
    return payload[0], payload[1]


class HostChatModelGateway:
    """Typed host gateway that uses only the server's allowlisted Chat settings."""

    async def describe_capabilities(self, model_ref: Identifier) -> ModelCapabilities:
        return ModelCapabilities(
            model_ref=model_ref,
            supported_roles=list(MessageRole),
            structured_output=True,
            tool_calls=False,
            streaming=False,
            multimodal=False,
            lookup=False,
            cancellation=False,
            usage_reporting=True,
            max_context_tokens=None,
        )

    async def invoke(self, request: ModelInvocationRequest) -> ModelInvocationResult:
        from gw.api import agent_gateway_service

        return await agent_gateway_service.invoke_host_chat_model(
            request,
            decode_model_ref=_decode_model_ref,
            chat_runtime_mod=chat_runtime,
        )


class UnknownCostBudget:
    """Atomically enforce a durable per-run call ceiling; monetary cost stays unknown."""

    _ACTIVE_STATES = ("reserved_unknown", "unknown")

    def __init__(
        self,
        database: SQLiteDatabase,
        max_model_calls_per_run: int | None = None,
        limit_resolver: Callable[[], int | None] | None = None,
    ) -> None:
        self.database = database
        self.max_model_calls_per_run = max_model_calls_per_run
        # 热读取：每次预占都取当前生效上限，设置页保存后无需重启服务。
        self.limit_resolver = limit_resolver
        self._active_run_id: contextvars.ContextVar[str | None] = (
            contextvars.ContextVar(
                f"agent_budget_run_{id(self)}",
                default=None,
            )
        )

    def current_model_call_limit(self) -> int | None:
        """返回本次预占应使用的上限；解析失败保持 fail-closed（None）。"""
        if self.limit_resolver is None:
            return self.max_model_calls_per_run
        try:
            return self.limit_resolver()
        except Exception:
            return None

    def bind_run(self, run_id: Identifier):
        return self._active_run_id.set(run_id.root)

    def reset_run(self, token: contextvars.Token[str | None]) -> None:
        self._active_run_id.reset(token)

    @staticmethod
    def _run_id_for_operation(operation_id: str) -> str | None:
        parts = operation_id.split(":", 3)
        if len(parts) != 4 or parts[0] != "episode" or not parts[1]:
            return None
        try:
            return Identifier(parts[1]).root
        except Exception:
            return None

    @staticmethod
    def _legacy_run_id_from_invocations(db: Any, operation_id: str) -> str | None:
        tables = db.execute(
            "SELECT 1 FROM sqlite_master WHERE type='table' AND name='invocations'"
        ).fetchone()
        if tables is None:
            return None
        columns = {
            row["name"]
            for row in db.execute("PRAGMA table_info(invocations)").fetchall()
        }
        operation_columns = [
            name for name in ("idempotency_key", "operation_id") if name in columns
        ]
        if not operation_columns or "run_id" not in columns:
            return None
        operation_queries = {
            "idempotency_key": "SELECT DISTINCT run_id FROM invocations WHERE idempotency_key=? LIMIT 2",
            "operation_id": "SELECT DISTINCT run_id FROM invocations WHERE operation_id=? LIMIT 2",
        }
        run_ids: set[str] = set()
        for operation_column in operation_columns:
            rows = db.execute(
                operation_queries[operation_column],
                (operation_id,),
            ).fetchall()
            run_ids.update(
                str(row["run_id"]) for row in rows if row["run_id"] is not None
            )
            if len(run_ids) > 1:
                return None
        if len(run_ids) != 1:
            return None
        try:
            return Identifier(next(iter(run_ids))).root
        except Exception:
            return None

    @staticmethod
    def _decision(state: BudgetState, message: str) -> BudgetDecision:
        return BudgetDecision(
            state=state,
            amount=None,
            currency=None,
            reason=Reason(message),
        )

    @staticmethod
    def _ledger_operation_id(
        db: Any, operation_id: str, run_id: str, *, embedded_run_id: str | None
    ) -> str:
        if embedded_run_id is not None:
            return operation_id
        legacy = db.execute(
            "SELECT run_id FROM host_agent_budget_ledger WHERE operation_id=?",
            (operation_id,),
        ).fetchone()
        if legacy is not None and legacy["run_id"] == run_id:
            return operation_id
        return f"{operation_id}:{run_id}"

    async def reserve(self, request: BudgetReservationRequest) -> BudgetDecision:
        from gw.api import agent_gateway_service

        return await agent_gateway_service.reserve_unknown_cost_budget(self, request)

    async def settle(self, settlement: BudgetSettlement) -> BudgetDecision:
        embedded_run_id = self._run_id_for_operation(settlement.operation_id.root)
        run_id = embedded_run_id or self._active_run_id.get()
        if run_id is None:
            ledger_operation_id = settlement.operation_id.root
            run_id = None
        else:
            ledger_operation_id = None
        db = self.database.transaction()
        try:
            if run_id is not None:
                ledger_operation_id = self._ledger_operation_id(
                    db,
                    settlement.operation_id.root,
                    run_id,
                    embedded_run_id=embedded_run_id,
                )
            db.execute(
                "INSERT INTO host_agent_budget_ledger(operation_id, run_id, state, reason, updated_at) VALUES(?, ?, 'unknown', ?, ?) "
                "ON CONFLICT(operation_id) DO UPDATE SET run_id=COALESCE(host_agent_budget_ledger.run_id, excluded.run_id), state='unknown', reason=excluded.reason, updated_at=excluded.updated_at",
                (
                    ledger_operation_id,
                    run_id,
                    settlement.unknown_reason.root
                    if settlement.unknown_reason
                    else "Monetary settlement is unavailable.",
                    utc_now().isoformat(),
                ),
            )
            self.database.close_commit(db)
        except Exception:
            self.database.close_rollback(db)
            raise
        return self._decision(
            BudgetState.allowed,
            "Provider pricing is not configured; the monetary amount is unknown.",
        )

    async def release_unspent(self, operation_id: Identifier) -> BudgetDecision:
        embedded_run_id = self._run_id_for_operation(operation_id.root)
        run_id = embedded_run_id or self._active_run_id.get()
        db = self.database.transaction()
        try:
            ledger_operation_id = (
                operation_id.root
                if run_id is None
                else self._ledger_operation_id(
                    db, operation_id.root, run_id, embedded_run_id=embedded_run_id
                )
            )
            db.execute(
                "UPDATE host_agent_budget_ledger SET state='released_unknown', updated_at=? WHERE operation_id=?",
                (utc_now().isoformat(), ledger_operation_id),
            )
            self.database.close_commit(db)
        except Exception:
            self.database.close_rollback(db)
            raise
        return self._decision(
            BudgetState.allowed,
            "Provider pricing is not configured; the monetary amount is unknown.",
        )


class _HostSafeInvocationDispatcher(SafeInvocationDispatcher):
    """Bind the active run for provider operations that carry placeholder IDs."""

    def __init__(
        self, repository: Any, gateway: Any, budget: UnknownCostBudget
    ) -> None:
        super().__init__(repository, gateway, budget)
        self.host_budget = budget

    async def invoke(
        self, run_id: Identifier, request: ModelInvocationRequest, **kwargs: Any
    ) -> ModelInvocationResult:
        token = self.host_budget.bind_run(run_id)
        try:
            return await super().invoke(run_id, request, **kwargs)
        finally:
            self.host_budget.reset_run(token)


class EpisodeAwareRuntimeWorker(RuntimeBackgroundWorker):
    """单驱动器后台 Worker：剧集托管绑定 run 走三档编排驱动，其余 run 走默认阶段执行器。"""

    async def run_once(self) -> None:
        await self.integration.reconcile_recovery(pause_inflight_episodes=False)
        cursor = None
        while True:
            async with self.integration.run_lock:
                runs, cursor = await self.integration.repository.scan_recoverable(
                    cursor, 100
                )
            for run in runs:
                if run.status not in {RunStatus.queued, RunStatus.running}:
                    continue
                with contextlib.suppress(Exception):  # 单条 run 推进失败留待后续轮次恢复
                    await self._advance(run)
            if cursor is None:
                break

    async def _advance(self, run: Any) -> None:
        episode_binding = self.integration.get_episode_orchestration_binding(
            run.run_id.root
        )
        if episode_binding is None:
            await super()._advance(run)
            return

        async with self.integration.run_lock:
            binding = self.integration.get_binding(run.run_id.root)
            if binding is None:
                await self._pause_for_authorization(
                    run, "Run identity binding is unavailable."
                )
                return
            if not await self.integration.authorize_background(
                run.project_id,
                Identifier(binding["actor_id"]),
                run.run_id,
            ):
                await self._pause_for_authorization(
                    run,
                    "The authenticated session or project permission is no longer valid.",
                )
                return

            current = run
            if current.status is RunStatus.queued:
                current = await self.integration.service.start_run(
                    current.project_id,
                    current.run_id,
                    expected_version=current.version.root,
                    idempotency_key=Identifier(f"host-start:{current.run_id.root}"),
                )
        if current.status is not RunStatus.running:
            return
        await self.integration.drive_episode_orchestration(current.run_id.root)


class AgentIntegration:
    """Host-authenticated composition root for one process and trusted data root."""

    def __init__(
        self,
        *,
        database: SQLiteDatabase,
        service: Any,
        use_case: RuntimeAgentUseCase,
        projects: ProjectsService,
        gateway: Any,
        model_resolver: Callable[[str | None, str | None], Mapping[str, str]],
        configuration_provider: Callable[[], Mapping[str, Any]],
        max_model_calls_per_run: int | None = None,
        model_call_limit_resolver: Callable[[], ModelCallLimitResolution] | None = None,
        start_worker: bool = True,
    ) -> None:
        self.database = database
        self.service = service
        self.repository = service.repository
        self.use_case = use_case
        self.projects = projects
        self.gateway = gateway
        self.model_resolver = model_resolver
        self.configuration_provider = configuration_provider
        self.max_model_calls_per_run = max_model_calls_per_run
        # 每次查询配置/创建任务都实时解析（无内存缓存），设置页保存后无需重启即生效。
        self.model_call_limit_resolver = model_call_limit_resolver
        self.bridge: Any | None = None
        self.start_worker_enabled = start_worker
        # Covers the durable run row and its host identity binding as one
        # single-process unit. The worker takes the same lock only while it
        # discovers/starts runs; it releases it before model I/O.
        self.run_lock = asyncio.Lock()
        self.worker = EpisodeAwareRuntimeWorker(self)
        self._initialize_host_tables()
        self._load_profiles()
        self.global_plan_store = GlobalPlanStore(self.database)
        self.global_tool_service = GlobalScopedToolService(self.global_plan_store)
        register_default_global_tool_handlers(self.global_tool_service, integration=self)

    def active_run_count(self) -> int:
        """排队/运行中的 Agent 任务数；只读窗口内仍可查询。"""
        with self.database.connect() as connection:
            row = connection.execute(
                "SELECT COUNT(*) FROM runs "
                "WHERE json_extract(run_json,'$.status') IN ('queued','running')"
            ).fetchone()
        return int(row[0] if row else 0)

    def _initialize_host_tables(self) -> None:
        from gw.api import agent_host_schema

        agent_host_schema.initialize_host_tables(
            self.database,
            budget_cls=UnknownCostBudget,
            agent_job_id_prefix=AGENT_JOB_ID_PREFIX,
            next_sequence_fn=next_sequence,
        )

    def _load_profiles(self) -> None:
        with self.database.connect() as db:
            rows = db.execute("SELECT config_json FROM host_agent_profiles").fetchall()
        for row in rows:
            profile = ConfigSnapshot.model_validate_json(row["config_json"])
            self.use_case.profiles[profile.config_snapshot_id.root] = profile
            self.service.config_profiles[profile.config_snapshot_id.root] = profile

    async def start(self) -> None:
        # 无论后台 worker 是否启用，启动时必对全局智能体计划卡做重启收敛与过期失效，绝不静默重放。
        self.global_plan_store.reconcile_on_startup()
        if self.start_worker_enabled:
            # 先按 SQLite 真源对账 run/门禁/产物引用，再启动后台轮询。
            await self.reconcile_recovery()
            await self.worker.start()

    async def reconcile_recovery(
        self, *, pause_inflight_episodes: bool = True
    ) -> list[Any]:
        """生产路径的恢复入口：供 start() 与 worker.run_once() 共用。"""
        from gw.agent_runtime.recovery import RecoveryCoordinator

        coordinator = RecoveryCoordinator(
            self.repository,
            Identifier("recovery:host-agent-integration"),
            gate_store=self.service.gate_store,
            artifacts=getattr(self.service, "artifacts", None),
        )
        recovered = await coordinator.reconcile()
        self._reconcile_episode_orchestrations(
            pause_inflight_episodes=pause_inflight_episodes
        )
        self.global_plan_store.reconcile_on_startup()
        return recovered

    def handle_global_agent_chat(
        self,
        *,
        message: str,
        context: Mapping[str, Any] | None,
        session_id: str,
        auth: AuthContext,
        explicit_tool: str | None = None,
        tool_arguments: Mapping[str, Any] | None = None,
        direct_execute: bool = False,
        ttl_seconds: int | None = None,
    ) -> dict[str, Any]:
        """全局智能体分场景工具闭环入口：只读直出 Result Card，写入/付费出 Plan Card。"""
        owner_key = owner_key_for_context(auth)
        actor_id = str(auth.subject or auth.display_name or auth.role or "anonymous")
        return self.global_tool_service.handle_chat(
            message=message,
            context=context,
            session_id=session_id or "gw-global-default",
            actor_id=actor_id,
            owner_key=owner_key,
            auth=auth,
            explicit_tool=explicit_tool,
            tool_arguments=tool_arguments,
            direct_execute=direct_execute,
            ttl_seconds=ttl_seconds,
        )

    def get_global_plan(self, plan_id: str, *, auth: AuthContext) -> dict[str, Any]:
        """按主体归属冷读全局智能体确认计划卡与审计事件。"""
        return self.global_plan_store.get_plan(
            plan_id, owner_key=owner_key_for_context(auth)
        )

    async def confirm_global_plan(
        self,
        plan_id: str,
        *,
        auth: AuthContext,
        session_token: str = "",
        expected_version: int | None = None,
        retry: bool = False,
    ) -> dict[str, Any]:
        """校验主体归属并幂等确认执行计划卡。"""
        actor_id = str(auth.subject or auth.display_name or auth.role or "anonymous")
        fingerprint = _token_fingerprint(session_token) if session_token else ""
        return await self.global_tool_service.confirm_plan(
            plan_id,
            owner_key=owner_key_for_context(auth),
            actor_id=actor_id,
            auth=auth,
            fingerprint=fingerprint,
            expected_version=expected_version,
            retry=retry,
        )

    def cancel_global_plan(
        self,
        plan_id: str,
        *,
        auth: AuthContext,
        reason: str = "",
    ) -> dict[str, Any]:
        """校验主体归属并作废未执行计划卡。"""
        actor_id = str(auth.subject or auth.display_name or auth.role or "anonymous")
        return self.global_plan_store.cancel_plan(
            plan_id,
            owner_key=owner_key_for_context(auth),
            actor_id=actor_id,
            reason=reason,
        )

    def read_episode_run_status_row(self, run_id: str) -> dict[str, Any] | None:
        """从 runtime.sqlite3 读取指定 run 的最新持久化状态（供 M2 终态对账）。"""
        with self.database.connect() as db:
            row = db.execute(
                "SELECT run_id, json_extract(run_json, '$.status') AS status, "
                "json_extract(run_json, '$.version') AS version "
                "FROM runs WHERE run_id=?",
                (run_id,),
            ).fetchone()
        if row is None:
            return None
        return {
            "run_id": str(row["run_id"]),
            "job_id": self.job_id_for_run(str(row["run_id"])),
            "run_status": str(row["status"] or ""),
            "run_version": int(row["version"] or 1),
            "last_event_version": int(row["version"] or 1),
            "binding": self.get_episode_orchestration_binding(run_id),
        }

    def _reconcile_episode_orchestrations(
        self, *, pause_inflight_episodes: bool = True
    ) -> list[str]:
        """冷重启后对账剧集托管：已终态 run 收敛解锁，在途 run 安全转 paused 并递增代际。"""
        from gw.episode_pipeline import repository as episode_repo

        terminal_map = {
            "succeeded": "completed",
            "completed": "completed",
            "failed": "failed",
            "aborted": "failed",
            "cancelled": "cancelled",
            "canceled": "cancelled",
        }
        reconciled_pipelines: list[str] = []
        try:
            active = episode_repo.list_active_orchestrations()
        except Exception:
            return reconciled_pipelines
        for item in active:
            pipeline_id = str(item.get("pipeline_id") or "")
            status = str(item.get("status") or "")
            run_id = str(item.get("active_run_id") or "")
            if not pipeline_id:
                continue
            run_row = self.read_episode_run_status_row(run_id) if run_id else None
            rt_status = str((run_row or {}).get("run_status") or "").strip().lower()
            mapped_terminal = terminal_map.get(rt_status)
            if mapped_terminal is not None:
                with contextlib.suppress(Exception):  # 单条编排同步失败不阻断其余管线
                    episode_repo.update_orchestration_state(
                        pipeline_id,
                        status=mapped_terminal,
                        last_event_version=(run_row or {}).get("last_event_version"),
                        error=(
                            {"code": "RUNTIME_RUN_FAILED", "message": f"runtime 终态：{rt_status}"}
                            if mapped_terminal == "failed"
                            else None
                        ),
                        bump_epoch=True,
                        clear_active=True,
                    )
                    reconciled_pipelines.append(pipeline_id)
                continue
            if not pause_inflight_episodes or status not in {"queued", "running"}:
                continue
            with self.database.connect() as db:
                row = db.execute(
                    "SELECT run_id FROM host_episode_orchestrations WHERE pipeline_id=? ORDER BY updated_at DESC LIMIT 1",
                    (pipeline_id,),
                ).fetchone()
            if run_id and row is not None and row["run_id"] != run_id:
                continue
            with contextlib.suppress(Exception):  # 单条编排暂停失败不阻断其余管线
                episode_repo.pause_orchestration(
                    pipeline_id, reason="cold_restart_recovery"
                )
                reconciled_pipelines.append(pipeline_id)
        return reconciled_pipelines

    async def stop(self) -> None:
        await self.worker.stop()

    def config_summary(self) -> dict[str, Any]:
        from gw.api import agent_host_schema

        return agent_host_schema.build_config_summary(self)

    def current_model_call_limit(self) -> tuple[int | None, str]:
        """返回当前生效上限与来源；注入解析器失败时 fail-closed。"""
        if self.model_call_limit_resolver is not None:
            try:
                resolution = self.model_call_limit_resolver()
            except Exception:
                return None, "settings_invalid"
            if isinstance(resolution, ModelCallLimitResolution):
                return resolution.value, resolution.source
            if isinstance(resolution, tuple) and len(resolution) == 2:
                return resolution[0], str(resolution[1])
            return None, "settings_invalid"
        if self.max_model_calls_per_run is not None:
            return self.max_model_calls_per_run, "env"
        return None, "default"

    def resolve_model(
        self, provider_id: str | None, model: str | None
    ) -> tuple[str, str]:
        summary = self.config_summary()
        if not summary["ready"]:
            raise CleanroomException(
                503, "AGENT_NOT_INTEGRATED", "没有可用的服务端模型配置，任务未排队"
            )
        resolved = self.model_resolver(provider_id, model)
        selected_provider = resolved.get("provider_id")
        selected_model = resolved.get("model")
        if not isinstance(selected_provider, str) or not isinstance(
            selected_model, str
        ):
            raise CleanroomException(
                503, "AGENT_NOT_INTEGRATED", "服务端模型配置不可用，任务未排队"
            )
        allowed = next(
            (
                item
                for item in summary["providers"]
                if item["provider_id"] == selected_provider
            ),
            None,
        )
        if allowed is None or selected_model not in allowed["models"]:
            raise CleanroomException(
                400, "AGENT_MODEL_NOT_ALLOWED", "所选模型不属于服务端允许列表"
            )
        return selected_provider, selected_model

    def get_binding(self, run_id: str) -> dict[str, str] | None:
        with self.database.connect() as db:
            row = db.execute(
                "SELECT * FROM host_agent_bindings WHERE run_id=?", (run_id,)
            ).fetchone()
        return dict(row) if row else None

    @staticmethod
    def _next_agent_job_id(db: Any) -> str:
        existing = (
            str(row["job_id"])
            for row in db.execute(
                "SELECT job_id FROM host_agent_create_keys WHERE job_id IS NOT NULL"
            ).fetchall()
        )
        return next_sequence(AGENT_JOB_ID_PREFIX, existing)

    def job_id_for_run(self, run_id: str) -> str:
        """Return the durable Workbench job ID associated with an Agent run."""
        with self.database.connect() as db:
            rows = db.execute(
                "SELECT job_id FROM host_agent_create_keys WHERE run_id=? LIMIT 2",
                (run_id,),
            ).fetchall()
        if len(rows) != 1:
            raise CleanroomException(
                503, "AGENT_JOB_MAPPING_UNAVAILABLE", "任务稳定标识映射不可用"
            )
        job_id = rows[0]["job_id"]
        if isinstance(job_id, str) and job_id.startswith(AGENT_JOB_ID_PREFIX):
            return job_id

        db = self.database.transaction()
        try:
            row = db.execute(
                "SELECT project_id,actor_id,identity_domain,idempotency_key,job_id "
                "FROM host_agent_create_keys WHERE run_id=?",
                (run_id,),
            ).fetchone()
            if row is None:
                raise CleanroomException(
                    503, "AGENT_JOB_MAPPING_UNAVAILABLE", "任务稳定标识映射不可用"
                )
            job_id = row["job_id"]
            if not isinstance(job_id, str) or not job_id.startswith(
                AGENT_JOB_ID_PREFIX
            ):
                job_id = self._next_agent_job_id(db)
                db.execute(
                    "UPDATE host_agent_create_keys SET job_id=? WHERE project_id=? AND actor_id=? "
                    "AND identity_domain=? AND idempotency_key=? AND job_id IS NULL",
                    (
                        job_id,
                        row["project_id"],
                        row["actor_id"],
                        row["identity_domain"],
                        row["idempotency_key"],
                    ),
                )
                current = db.execute(
                    "SELECT job_id FROM host_agent_create_keys WHERE project_id=? AND actor_id=? "
                    "AND identity_domain=? AND idempotency_key=?",
                    (
                        row["project_id"],
                        row["actor_id"],
                        row["identity_domain"],
                        row["idempotency_key"],
                    ),
                ).fetchone()
                job_id = current["job_id"] if current is not None else None
            if not isinstance(job_id, str) or not job_id.startswith(
                AGENT_JOB_ID_PREFIX
            ):
                raise CleanroomException(
                    503, "AGENT_JOB_MAPPING_UNAVAILABLE", "任务稳定标识映射不可用"
                )
            self.database.close_commit(db)
            return job_id
        except Exception:
            self.database.close_rollback(db)
            raise

    def get_agent_job_binding(self, job_id: str) -> dict[str, str | None] | None:
        """Read only the persisted external-ID mapping; callers must authorize before exposing it."""
        with self.database.connect() as db:
            row = db.execute(
                "SELECT project_id,actor_id,identity_domain,run_id FROM host_agent_create_keys WHERE job_id=?",
                (job_id,),
            ).fetchone()
        return dict(row) if row is not None else None

    def _write_binding(
        self,
        *,
        run_id: str,
        project_id: str,
        auth: AuthContext,
        fingerprint: str,
        profile_id: str,
    ) -> None:
        if not auth.subject or not auth.identity_domain:
            raise UnauthorizedException()
        owner_key = owner_key_for_context(auth)
        with self.database.connect() as db:
            old = db.execute(
                "SELECT actor_id,identity_domain,project_id FROM host_agent_bindings WHERE run_id=?",
                (run_id,),
            ).fetchone()
            if old and (
                old["actor_id"] != auth.subject
                or old["identity_domain"] != auth.identity_domain
                or old["project_id"] != project_id
            ):
                raise ForbiddenException("当前身份不能接管该任务")
            db.execute(
                "INSERT INTO host_agent_bindings(run_id,project_id,actor_id,identity_domain,auth_mode,owner_key,session_fingerprint,profile_id) VALUES(?,?,?,?,?,?,?,?) "
                "ON CONFLICT(run_id) DO UPDATE SET session_fingerprint=excluded.session_fingerprint",
                (
                    run_id,
                    project_id,
                    auth.subject,
                    auth.identity_domain,
                    auth.mode,
                    owner_key,
                    fingerprint,
                    profile_id,
                ),
            )

    async def authenticate_request(
        self, auth: AuthContext
    ) -> tuple[dict[str, Any], str]:
        principal = session_store.get_current_principal()
        if auth.mode not in {AUTH_MODE_LOCAL_ACCOUNT, AUTH_MODE_OIDC} or not isinstance(
            principal, Mapping
        ):
            raise UnauthorizedException("智能体任务仅接受当前有效的浏览器会话")
        session_id = principal.get("session_id")
        if not isinstance(session_id, str) or not session_id:
            raise UnauthorizedException("当前认证主体没有有效Cookie会话")
        fingerprint = _token_fingerprint(session_id)
        live = self._live_principal(
            auth.mode, auth.subject or "", auth.identity_domain or "", fingerprint
        )
        if live is None:
            raise UnauthorizedException("Cookie会话已撤销或不再有效")
        return dict(live), fingerprint

    def _live_principal(
        self, auth_mode: str, actor_id: str, identity_domain: str, fingerprint: str
    ) -> dict[str, Any] | None:
        if auth_mode == AUTH_MODE_LOCAL_ACCOUNT:
            if identity_domain != "local_account":
                return None
            current = local_accounts.get_session_by_fingerprint(actor_id, fingerprint)
            return current if current and current.get("user_id") == actor_id else None
        if auth_mode == AUTH_MODE_OIDC:
            current = session_store.get_session_by_fingerprint(fingerprint, actor_id)
            if not current:
                return None
            runtime = load_runtime_auth_config()
            if oidc_session_trust_failure_reason(current, runtime) is not None:
                return None
            if identity_domain != f"oidc:{runtime.oidc.issuer}":
                return None
            return current
        return None

    def _verify_auth_for_project(
        self,
        auth: AuthContext,
        fingerprint: str,
        project_id: str,
        *,
        edit_required: bool = True,
    ) -> dict[str, Any]:
        if not auth.subject or not auth.identity_domain:
            raise UnauthorizedException()
        principal = self._live_principal(
            auth.mode, auth.subject, auth.identity_domain, fingerprint
        )
        allowed_roles = EDIT_ROLES if edit_required else KNOWN_ROLES
        if principal is None or principal.get("role") not in allowed_roles:
            raise ForbiddenException("会话已失去智能体任务访问权限")
        try:
            project = self.projects.get_owned_project(
                project_id, owner_key_for_context(auth)
            )
        except CleanroomException:
            raise CleanroomException(404, "PROJECT_NOT_FOUND", "项目不存在") from None
        if project.deleted_at is not None:
            raise CleanroomException(404, "PROJECT_NOT_FOUND", "项目不存在")
        if edit_required and project.archived_at is not None:
            raise ForbiddenException("项目已归档，智能体任务只读")
        return principal

    async def request_context(
        self,
        auth: AuthContext,
        principal: Mapping[str, Any],
        fingerprint: str,
        project_id: str,
        request_id: str,
        *,
        edit_required: bool = True,
    ) -> Any:
        live = self._verify_auth_for_project(
            auth, fingerprint, project_id, edit_required=edit_required
        )
        current_auth = AuthContext(
            role=str(live["role"]),
            subject=auth.subject,
            mode=auth.mode,
            identity_domain=auth.identity_domain,
            display_name=auth.display_name,
        )
        from gw.agent_runtime.models import ActorContext, RequestContext

        return RequestContext(
            contract_version="1",
            request_id=Identifier(request_id),
            trace_id=Identifier(request_id),
            project_id=Identifier(project_id),
            actor=ActorContext(
                actor_id=Identifier(auth.subject or ""),
                authorization_version=self._encoded_authorization(current_auth),
            ),
        )

    @staticmethod
    def _encoded_authorization(auth: AuthContext) -> Identifier:
        from gw.agent_runtime.application import encode_auth_context

        return encode_auth_context(auth)

    async def context_for_run(
        self,
        auth: AuthContext,
        fingerprint: str,
        run_id: str,
        request_id: str,
        *,
        edit_required: bool = True,
    ) -> Any:
        binding = self.get_binding(run_id)
        if (
            binding is None
            or binding["actor_id"] != auth.subject
            or binding["identity_domain"] != auth.identity_domain
        ):
            from gw.agent_runtime.models import ErrorCode

            raise DomainError(
                ErrorCode.PROJECT_UNAVAILABLE,
                "任务不存在或当前主体不可访问",
                request_id=request_id,
            )
        if binding["auth_mode"] != auth.mode:
            from gw.agent_runtime.models import ErrorCode

            raise DomainError(
                ErrorCode.PROJECT_UNAVAILABLE,
                "任务不存在或当前主体不可访问",
                request_id=request_id,
            )
        self._verify_auth_for_project(
            auth, fingerprint, binding["project_id"], edit_required=edit_required
        )
        if edit_required:
            self._write_binding(
                run_id=run_id,
                project_id=binding["project_id"],
                auth=auth,
                fingerprint=fingerprint,
                profile_id=binding["profile_id"],
            )
        return await self.request_context(
            auth,
            {},
            fingerprint,
            binding["project_id"],
            request_id,
            edit_required=edit_required,
        )

    def project_run_ids(
        self, auth: AuthContext, fingerprint: str, project_id: str
    ) -> list[str]:
        """只读：校验项目读权限后，返回当前主体在该项目下绑定的运行（按创建顺序）。"""
        self._verify_auth_for_project(
            auth, fingerprint, project_id, edit_required=False
        )
        with self.database.connect() as db:
            rows = db.execute(
                "SELECT run_id FROM host_agent_bindings WHERE project_id=? AND actor_id=? AND identity_domain=? "
                "AND auth_mode=? ORDER BY rowid",
                (project_id, auth.subject or "", auth.identity_domain or "", auth.mode),
            ).fetchall()
        return [str(row["run_id"]) for row in rows]

    async def list_project_runs(
        self, auth: AuthContext, fingerprint: str, project_id: str
    ) -> list[Any]:
        """只读：校验项目读权限后，返回当前主体在该项目下的所有运行实例（按创建顺序）。"""
        run_ids = self.project_run_ids(auth, fingerprint, project_id)
        runs: list[Any] = []
        for rid in run_ids:
            run = await self.repository.read_run_by_id(Identifier(rid))
            if run is not None:
                runs.append(run)
        return runs

    async def authorize_background(
        self,
        project_id: Identifier,
        actor_id: Identifier,
        run_id: Identifier | None = None,
    ) -> bool:
        if run_id is None:
            return False
        binding = self.get_binding(run_id.root)
        if (
            binding is None
            or binding["project_id"] != project_id.root
            or binding["actor_id"] != actor_id.root
        ):
            return False
        live = self._live_principal(
            binding["auth_mode"],
            binding["actor_id"],
            binding["identity_domain"],
            binding["session_fingerprint"],
        )
        if live is None or live.get("role") not in EDIT_ROLES:
            return False
        auth = AuthContext(
            role=str(live.get("role")),
            subject=binding["actor_id"],
            mode=binding["auth_mode"],
            identity_domain=binding["identity_domain"],
        )
        try:
            project = self.projects.get_owned_project(
                project_id.root, owner_key_for_context(auth)
            )
        except CleanroomException:
            return False
        return project.deleted_at is None and project.archived_at is None

    def _new_profile(
        self, *, mode: Mode, provider_id: str, model: str, profile_id: str
    ) -> ConfigSnapshot:
        from gw.agent_episode.prompts import ORCHESTRATOR_TEMPLATE, PROMPT_CATALOG

        prompt_refs = {
            item.ref.template_id.root + "@" + item.ref.version.root: item.ref
            for item in PROMPT_CATALOG.values()
        }
        prompt_refs[
            ORCHESTRATOR_TEMPLATE.ref.template_id.root
            + "@"
            + ORCHESTRATOR_TEMPLATE.ref.version.root
        ] = ORCHESTRATOR_TEMPLATE.ref
        return ConfigSnapshot(
            schema_version=1,
            config_snapshot_id=Identifier(profile_id),
            mode=mode,
            scoring_rule_version=Identifier(SCORING_RULE_VERSION),
            revision_limit=8,
            rollback_limit=3,
            pass_score=9.0,
            stage_score_weights={
                stage.value: {name: float(value) for name, value in weights.items()}
                for stage, weights in STAGE_WEIGHTS.items()
            },
            model_ref=_model_ref(provider_id, model),
            prompt_refs=list(prompt_refs.values()),
            call_limits=CallLimits(
                max_model_retries=0,
                max_format_repairs=0,
                timeout_seconds=30,
                max_output_tokens=4096,
            ),
            effective_from_version=Version(0),
            created_at=utc_now(),
        )

    def _new_content_addressed_profile(
        self, *, mode: Mode, provider_id: str, model: str
    ) -> ConfigSnapshot:
        draft = self._new_profile(
            mode=mode, provider_id=provider_id, model=model, profile_id="cfg:pending"
        )
        content = draft.model_dump(
            mode="json", exclude={"config_snapshot_id", "created_at"}
        )
        canonical = json.dumps(
            content, ensure_ascii=False, sort_keys=True, separators=(",", ":")
        )
        profile_id = "cfg:" + hashlib.sha256(canonical.encode("utf-8")).hexdigest()
        return draft.model_copy(update={"config_snapshot_id": Identifier(profile_id)})

    def persist_current_profile(
        self,
        profile_id: str,
        *,
        summary: Mapping[str, Any] | None = None,
    ) -> ConfigSnapshot | None:
        current = summary if summary is not None else self.config_summary()
        option = next(
            (
                item
                for item in current.get("profiles", [])
                if isinstance(item, Mapping)
                and item.get("config_snapshot_id") == profile_id
            ),
            None,
        )
        if option is None:
            return None
        try:
            profile = self._new_content_addressed_profile(
                mode=Mode(option["mode"]),
                provider_id=option["provider_id"],
                model=option["model"],
            )
        except (KeyError, TypeError, ValueError):
            return None
        if profile.config_snapshot_id.root != profile_id:
            return None
        return self.persist_profile(profile)

    def persist_profile(self, profile: ConfigSnapshot) -> ConfigSnapshot:
        encoded = profile.model_dump_json()
        with self.database.connect() as db:
            db.execute(
                "INSERT INTO host_agent_profiles(config_id,config_json) VALUES(?,?) ON CONFLICT(config_id) DO NOTHING",
                (profile.config_snapshot_id.root, encoded),
            )
            row = db.execute(
                "SELECT config_json FROM host_agent_profiles WHERE config_id=?",
                (profile.config_snapshot_id.root,),
            ).fetchone()
        stored = ConfigSnapshot.model_validate_json(row["config_json"])
        self.use_case.profiles[stored.config_snapshot_id.root] = stored
        self.service.config_profiles[stored.config_snapshot_id.root] = stored
        return stored

    async def read_configuration_replay(
        self,
        *,
        run_id: str,
        expected_version: int,
        idempotency_key: str,
        config_snapshot_id: str,
    ) -> Any | None:
        """Read only an exact prior apply-config result for an expired profile."""
        profile = self._load_profile(config_snapshot_id)
        if profile is None:
            return None
        from gw.agent_runtime.repository import _fingerprint

        request_fingerprint = _fingerprint(
            {
                "op": "apply-config",
                "run_id": run_id,
                "expected_version": expected_version,
                "profile": profile.model_dump(mode="json"),
            }
        )
        return await self.repository.read_idempotent_result(
            Identifier(run_id),
            Identifier(idempotency_key),
            request_fingerprint,
        )

    def _load_profile(self, profile_id: str) -> ConfigSnapshot | None:
        profile = self.use_case.profiles.get(
            profile_id
        ) or self.service.config_profiles.get(profile_id)
        if profile is None:
            with self.database.connect() as db:
                row = db.execute(
                    "SELECT config_json FROM host_agent_profiles WHERE config_id=?",
                    (profile_id,),
                ).fetchone()
            if row is None:
                return None
            profile = ConfigSnapshot.model_validate_json(row["config_json"])
        if profile.config_snapshot_id.root != profile_id:
            return None
        self.use_case.profiles[profile_id] = profile
        self.service.config_profiles[profile_id] = profile
        return profile

    @staticmethod
    def _create_request_fingerprint(
        *,
        project_id: str,
        user_goal: str,
        provider_id: str,
        model: str,
        mode: Mode,
        config_snapshot_id: str,
        input_artifact_refs: list[str],
        auth: AuthContext,
    ) -> str:
        canonical = {
            "project_id": project_id,
            "user_goal": user_goal,
            "provider_id": provider_id,
            "model": model,
            "mode": mode.value,
            "config_snapshot_id": config_snapshot_id,
            "input_artifact_refs": input_artifact_refs,
            "actor_id": auth.subject,
            "identity_domain": auth.identity_domain,
        }
        return hashlib.sha256(
            json.dumps(
                canonical,
                ensure_ascii=False,
                sort_keys=True,
                separators=(",", ":"),
            ).encode()
        ).hexdigest()

    @staticmethod
    def _legacy_create_request_fingerprint(
        *,
        project_id: str,
        user_goal: str,
        provider_id: str,
        model: str,
        mode: Mode,
        auth: AuthContext,
    ) -> str:
        """Fingerprint format written before profile and artifact refs were included."""
        canonical = {
            "project_id": project_id,
            "user_goal": user_goal,
            "provider_id": provider_id,
            "model": model,
            "mode": mode.value,
            "actor_id": auth.subject,
            "identity_domain": auth.identity_domain,
        }
        return hashlib.sha256(
            json.dumps(
                canonical,
                ensure_ascii=False,
                sort_keys=True,
                separators=(",", ":"),
            ).encode()
        ).hexdigest()

    async def create_run(
        self,
        auth: AuthContext,
        fingerprint: str,
        *,
        project_id: str,
        user_goal: str,
        provider_id: str | None,
        model: str | None,
        mode: str,
        config_snapshot_id: str,
        input_artifact_refs: list[str],
        idempotency_key: str,
        request_id: str,
    ) -> Any:
        async with self.run_lock:
            return await self._create_run_locked(
                auth,
                fingerprint,
                project_id=project_id,
                user_goal=user_goal,
                provider_id=provider_id,
                model=model,
                mode=mode,
                config_snapshot_id=config_snapshot_id,
                input_artifact_refs=input_artifact_refs,
                idempotency_key=idempotency_key,
                request_id=request_id,
            )

    async def _create_run_locked(
        self,
        auth: AuthContext,
        fingerprint: str,
        *,
        project_id: str,
        user_goal: str,
        provider_id: str | None,
        model: str | None,
        mode: str,
        config_snapshot_id: str,
        input_artifact_refs: list[str],
        idempotency_key: str,
        request_id: str,
    ) -> Any:
        from gw.api import agent_run_service

        return await agent_run_service.create_run_locked(
            self,
            auth,
            fingerprint,
            project_id=project_id,
            user_goal=user_goal,
            provider_id=provider_id,
            model=model,
            mode=mode,
            config_snapshot_id=config_snapshot_id,
            input_artifact_refs=input_artifact_refs,
            idempotency_key=idempotency_key,
            request_id=request_id,
            decode_model_ref=_decode_model_ref,
        )

    def cost_ledger(self, run_id: str) -> dict[str, Any]:
        with self.database.connect() as db:
            calls = db.execute(
                "SELECT COUNT(*) AS count FROM invocations WHERE run_id=?", (run_id,)
            ).fetchone()["count"]
            # The runtime uses distinct operation and invocation idempotency
            # keys. Every recorded invocation is therefore conservatively
            # surfaced as unknown-cost rather than undercounted by a false join.
        return {
            "state": "unknown",
            "recorded_model_calls": calls,
            "unknown_cost_operations": calls,
        }

    def get_episode_orchestration_binding(self, run_id: str) -> dict[str, Any] | None:
        """读取 runtime.sqlite3 中记录的剧集托管绑定（供恢复与任务中心消费）。"""
        with self.database.connect() as db:
            row = db.execute(
                "SELECT run_id,pipeline_id,project_id,mode,action,stage_range_json,"
                "stop_gates_json,max_model_calls,orchestration_epoch,stage_snapshots_json,updated_at "
                "FROM host_episode_orchestrations WHERE run_id=?",
                (run_id,),
            ).fetchone()
        if row is None:
            return None
        return {
            "run_id": row["run_id"],
            "pipeline_id": row["pipeline_id"],
            "project_id": row["project_id"],
            "mode": row["mode"],
            "action": row["action"],
            "stage_range": json.loads(row["stage_range_json"] or "[]"),
            "stop_gates": json.loads(row["stop_gates_json"] or "[]"),
            "max_model_calls": row["max_model_calls"],
            "orchestration_epoch": int(row["orchestration_epoch"] or 0),
            "stage_snapshots": json.loads(row["stage_snapshots_json"] or "{}"),
            "updated_at": row["updated_at"],
        }

    def _upsert_episode_orchestration_binding(
        self,
        *,
        run_id: str,
        pipeline_id: str,
        project_id: str,
        mode: str,
        action: str,
        stage_range: list[str],
        stop_gates: list[str],
        max_model_calls: int | None,
        orchestration_epoch: int,
        stage_snapshots: Mapping[str, Any],
    ) -> None:
        now = utc_now().isoformat()
        with self.database.connect() as db:
            db.execute(
                "INSERT INTO host_episode_orchestrations("
                "run_id,pipeline_id,project_id,mode,action,stage_range_json,"
                "stop_gates_json,max_model_calls,orchestration_epoch,stage_snapshots_json,updated_at"
                ") VALUES(?,?,?,?,?,?,?,?,?,?,?) "
                "ON CONFLICT(run_id) DO UPDATE SET "
                "orchestration_epoch=excluded.orchestration_epoch,"
                "stage_snapshots_json=excluded.stage_snapshots_json,"
                "updated_at=excluded.updated_at",
                (
                    run_id,
                    pipeline_id,
                    project_id,
                    mode,
                    action,
                    json.dumps(list(stage_range), ensure_ascii=False),
                    json.dumps(list(stop_gates), ensure_ascii=False),
                    max_model_calls,
                    int(orchestration_epoch),
                    json.dumps(dict(stage_snapshots), ensure_ascii=False),
                    now,
                ),
            )
            db.commit()

    async def create_episode_run(
        self,
        auth: AuthContext,
        fingerprint: str,
        *,
        project_id: str,
        pipeline_id: str,
        mode: str,
        action: str,
        stage_range: list[str],
        stop_gates: list[str],
        orchestration_epoch: int,
        stage_snapshots: Mapping[str, Any],
        user_goal: str,
        max_model_calls: int | None = None,
        provider_id: str | None = None,
        model: str | None = None,
        idempotency_key: str | None = None,
        request_id: str | None = None,
    ) -> dict[str, Any]:
        """将剧集生成/送审/按意见修改收敛经 agent_runtime 创建并持久化至 runtime.sqlite3。"""
        from gw.api import agent_run_service

        return await agent_run_service.create_episode_run(
            self,
            auth,
            fingerprint,
            project_id=project_id,
            pipeline_id=pipeline_id,
            mode=mode,
            action=action,
            stage_range=stage_range,
            stop_gates=stop_gates,
            orchestration_epoch=orchestration_epoch,
            stage_snapshots=stage_snapshots,
            user_goal=user_goal,
            max_model_calls=max_model_calls,
            provider_id=provider_id,
            model=model,
            idempotency_key=idempotency_key,
            request_id=request_id,
        )

    async def pause_episode_run(
        self,
        auth: AuthContext,
        fingerprint: str,
        *,
        run_id: str,
        request_id: str,
    ) -> dict[str, Any]:
        from gw.agent_runtime.models import VersionedMutation

        ctx = await self.context_for_run(
            auth, fingerprint, run_id, request_id=request_id
        )
        run = await self.use_case.get_run(ctx, Identifier(run_id))
        if run.status.value in {"queued", "running", "waiting_review"}:
            run = await self.use_case.pause_run(
                ctx,
                Identifier(run_id),
                VersionedMutation(
                    expected_version=run.version,
                    idempotency_key=Identifier(request_id),
                    request_id=Identifier(request_id),
                ),
            )
        return {"run_id": run.run_id.root, "run_status": run.status.value, "run_version": run.version.root}

    async def resume_episode_run(
        self,
        auth: AuthContext,
        fingerprint: str,
        *,
        run_id: str,
        pipeline_id: str,
        orchestration_epoch: int,
        stage_snapshots: Mapping[str, Any],
        request_id: str,
    ) -> dict[str, Any]:
        binding = self.get_episode_orchestration_binding(run_id)
        if binding is not None:
            self._upsert_episode_orchestration_binding(
                run_id=run_id,
                pipeline_id=pipeline_id,
                project_id=binding["project_id"],
                mode=binding["mode"],
                action=binding["action"],
                stage_range=binding["stage_range"],
                stop_gates=binding["stop_gates"],
                max_model_calls=binding["max_model_calls"],
                orchestration_epoch=orchestration_epoch,
                stage_snapshots=stage_snapshots,
            )
        from gw.agent_runtime.models import VersionedMutation

        ctx = await self.context_for_run(
            auth, fingerprint, run_id, request_id=request_id
        )
        run = await self.use_case.get_run(ctx, Identifier(run_id))
        if run.status.value == "paused":
            run = await self.use_case.resume_run(
                ctx,
                Identifier(run_id),
                VersionedMutation(
                    expected_version=run.version,
                    idempotency_key=Identifier(request_id),
                    request_id=Identifier(request_id),
                ),
            )
        return {"run_id": run.run_id.root, "run_status": run.status.value, "run_version": run.version.root}

    async def cancel_episode_run(
        self,
        auth: AuthContext,
        fingerprint: str,
        *,
        run_id: str,
        request_id: str,
    ) -> dict[str, Any]:
        from gw.agent_runtime.models import VersionedMutation

        ctx = await self.context_for_run(
            auth, fingerprint, run_id, request_id=request_id
        )
        run = await self.use_case.get_run(ctx, Identifier(run_id))
        if run.status.value not in {"succeeded", "failed", "cancelled"}:
            run = await self.use_case.cancel_run(
                ctx,
                Identifier(run_id),
                VersionedMutation(
                    expected_version=run.version,
                    idempotency_key=Identifier(request_id),
                    request_id=Identifier(request_id),
                ),
            )
        return {"run_id": run.run_id.root, "run_status": run.status.value, "run_version": run.version.root}

    async def _sync_episode_runtime_run_state(
        self,
        run_id: str,
        *,
        target: str,
        reason: str,
    ) -> None:
        """将剧集编排驱动的停驻/完成状态同步回 runtime.sqlite3 的 runs 行，避免 worker 空转并保持终态一致。"""
        from gw.agent_runtime.events import make_event

        rid = Identifier(run_id)
        run = await self.repository.read_run_by_id(rid)
        if run is None:
            return
        if target == "paused":
            if run.status not in {
                RunStatus.queued,
                RunStatus.running,
                RunStatus.waiting_review,
            }:
                return
            try:
                await self.service.pause_run(
                    run.project_id,
                    run.run_id,
                    expected_version=run.version.root,
                    idempotency_key=Identifier(
                        f"ep-sync-pause:{run.run_id.root}:{run.version.root}"
                    ),
                    reason=reason,
                )
            except Exception:
                return
            return

        if target == "succeeded":
            if run.status in {
                RunStatus.succeeded,
                RunStatus.failed,
                RunStatus.cancelled,
            }:
                return
            lease = await self.service._claim(rid)
            try:
                latest = await self.repository.read_run_by_id(rid)
                if latest is None or latest.status in {
                    RunStatus.succeeded,
                    RunStatus.failed,
                    RunStatus.cancelled,
                }:
                    return
                next_run = latest.model_copy(
                    update={
                        "status": RunStatus.succeeded,
                        "paused_reason": None,
                        "version": latest.version.__class__(latest.version.root + 1),
                        "updated_at": UtcDateTime(utc_now()),
                    }
                )
                event = make_event(
                    rid,
                    next_run.version.root,
                    "run.completed",
                    reason,
                    stage=latest.current_stage,
                )
                await self.repository.commit_transition(
                    rid,
                    latest.version.root,
                    next_run,
                    [event],
                    {},
                    lease=lease,
                )
            finally:
                await self.repository.release_lease(lease)

    async def drive_episode_orchestration(self, run_id: str) -> dict[str, Any]:
        """按 host_episode_orchestrations 驱动 S1～S6 阶段推进、门禁暂停、预算上限与桥接自动回写。"""
        from gw.api import agent_orchestration_service

        return await agent_orchestration_service.drive_episode_orchestration(
            self, run_id
        )

    async def get_episode_run_status(
        self,
        auth: AuthContext,
        fingerprint: str,
        *,
        run_id: str,
        request_id: str,
    ) -> dict[str, Any]:
        ctx = await self.context_for_run(
            auth, fingerprint, run_id, request_id=request_id
        )
        run = await self.use_case.get_run(ctx, Identifier(run_id))
        page = await self.use_case.list_events(ctx, Identifier(run_id), None, 100)
        events = page.events
        return {
            "run_id": run.run_id.root,
            "job_id": self.job_id_for_run(run.run_id.root),
            "run_status": run.status.value,
            "run_version": run.version.root,
            "current_agent_stage": run.current_stage.value if run.current_stage else None,
            "event_count": len(events),
            "last_event_version": page.snapshot_version.root,
            "binding": self.get_episode_orchestration_binding(run_id),
        }


def build_agent_integration(
    *,
    gateway: Any | None = None,
    database: SQLiteDatabase | None = None,
    runtime_paths: RuntimePaths | None = None,
    projects: ProjectsService | None = None,
    model_resolver: Callable[[str | None, str | None], Mapping[str, str]] | None = None,
    configuration_provider: Callable[[], Mapping[str, Any]] | None = None,
    pipeline_services: PipelineToolServices | None = None,
    artifact_writeback: Callable[[Mapping[str, Any]], Any] | None = None,
    artifact_writeback_target_root_id: str | None = None,
    gate_store: GateStore | None = None,
    start_worker: bool = True,
) -> AgentIntegration:
    """Build the same-process service; tests inject a fake gateway and temp roots."""
    import sys

    from gw.api import agent_gateway_service

    return agent_gateway_service.build_integration_instance(
        sys.modules[__name__],
        gateway=gateway,
        database=database,
        runtime_paths=runtime_paths,
        projects=projects,
        model_resolver=model_resolver,
        configuration_provider=configuration_provider,
        pipeline_services=pipeline_services,
        artifact_writeback=artifact_writeback,
        artifact_writeback_target_root_id=artifact_writeback_target_root_id,
        gate_store=gate_store,
        start_worker=start_worker,
    )


async def start_agent_integration(app: Any) -> AgentIntegration:
    factory = getattr(app.state, "agent_integration_factory", None)
    integration = (
        build_agent_integration()
        if factory is None
        else (factory() if callable(factory) else factory)
    )
    if inspect.isawaitable(integration):
        integration = await integration
    if not isinstance(integration, AgentIntegration):
        raise TypeError("agent_integration_factory must return AgentIntegration")
    app.state.agent_integration = integration
    await integration.start()
    from gw.core.write_window import get_write_window

    get_write_window().register_host("agent_runtime", integration.active_run_count)
    return integration


async def stop_agent_integration(app: Any) -> None:
    integration = getattr(app.state, "agent_integration", None)
    if integration is not None:
        await integration.stop()
        from gw.core.write_window import get_write_window

        get_write_window().unregister_host("agent_runtime")


__all__ = [
    "AgentIntegration",
    "HostChatModelGateway",
    "UnknownCostBudget",
    "build_agent_integration",
    "start_agent_integration",
    "stop_agent_integration",
]
