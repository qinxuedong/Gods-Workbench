"""QIN-747（#1049）智能体单任务模型调用上限：持久化设置、CAS、fail-closed 与热读取契约。"""

from __future__ import annotations

import asyncio
import json
import threading
from collections.abc import Mapping
from dataclasses import dataclass
from pathlib import Path
from typing import Any

import pytest
from fastapi.testclient import TestClient

SETTINGS_URL = "/api/settings/agent-call-limit"
ENV_NAME = "GW_AGENT_MAX_MODEL_CALLS_PER_RUN"


@dataclass
class FakeGateway:
    """网络无关的假网关；读配置与预算测试不应调用它。"""

    calls: list[Any]

    async def invoke(self, request):  # pragma: no cover - 失败即说明测试越界
        self.calls.append(request)
        raise AssertionError("本契约测试不应触发真实模型调用")


def _settings_file() -> Path:
    from gw.core import storage
    from gw.settings.execution_config import AGENT_SETTINGS_FILE_NAME

    return storage.data_root() / AGENT_SETTINGS_FILE_NAME


@pytest.fixture
def agent_env(tmp_path: Path, monkeypatch: pytest.MonkeyPatch):
    monkeypatch.setenv("GW_RUNTIME_MODE", "test")
    monkeypatch.setenv("GW_DATA_DIR", str(tmp_path / "data"))
    monkeypatch.setenv("GW_LOCAL_AUTH_DB", str(tmp_path / "auth" / "auth.sqlite3"))
    monkeypatch.setenv("GW_VIDEO_DATA_DIR", str(tmp_path / "video"))
    monkeypatch.setenv("GW_AUTH_MODE", "local_account")
    monkeypatch.setenv("GW_DISABLE_AGENT_INTEGRATION", "0")
    monkeypatch.delenv(ENV_NAME, raising=False)
    from gw.core import local_accounts, session

    session.reset_stores()
    principal, session_token = local_accounts.create_first_admin(
        "agentowner", "AgentTest2026"
    )
    yield {"principal": principal, "session_token": session_token, "tmp_path": tmp_path}
    session.reset_stores()


@pytest.fixture
def agent_host(agent_env, monkeypatch: pytest.MonkeyPatch):
    """构建同一进程的真实 AgentIntegration 与带本地管理员会话的 HTTP 客户端。"""
    from gw.api.agent_integration import build_agent_integration
    from gw.api.app import create_app
    from gw.core.auth import AuthContext
    from gw.core.runtime_paths import resolve_runtime_paths
    from gw.core.session import session_cookie_name
    from gw.projects_hub.models import ProjectCreateRequest, ProjectType
    from gw.projects_hub.service import ProjectsService, owner_key_for_context

    auth = AuthContext(
        role=agent_env["principal"]["role"],
        subject=agent_env["principal"]["user_id"],
        mode="local_account",
        identity_domain="local_account",
    )
    projects = ProjectsService(seed_golden_fixture=False, persistent=True)
    project = projects.create_project(
        ProjectCreateRequest(name="QIN-747 集成测试项目", project_type=ProjectType.FILM),
        owner_key=owner_key_for_context(auth),
    )
    gateway = FakeGateway(calls=[])
    config: dict[str, Any] = {
        "configured": True,
        "default_provider_id": "fake-provider",
        "providers": [
            {"provider_id": "fake-provider", "configured": True, "models": ["fake-model"]}
        ],
    }

    def model_resolver(provider_id: str | None, model: str | None) -> Mapping[str, str]:
        return {
            "provider_id": provider_id or "fake-provider",
            "model": model or "fake-model",
        }

    integration = build_agent_integration(
        gateway=gateway,
        runtime_paths=resolve_runtime_paths(),
        projects=projects,
        model_resolver=model_resolver,
        configuration_provider=lambda: config,
        start_worker=False,
    )
    app = create_app(agent_integration_factory=integration)
    with TestClient(
        app,
        base_url="http://localhost",
        client=("127.0.0.1", 50011),
        headers={"Origin": "http://localhost"},
    ) as client:
        client.cookies.set(session_cookie_name(), agent_env["session_token"])
        yield {"client": client, "integration": integration, "project_id": project.project_id}


def _put(client: TestClient, payload: dict[str, Any]):
    return client.put(SETTINGS_URL, json=payload)


def test_resolution_priority_env_over_settings_over_default(
    agent_env, monkeypatch: pytest.MonkeyPatch
):
    from gw.settings.execution_config import resolve_effective_model_call_limit
    from gw.settings.service import default_agent_execution_settings_service

    monkeypatch.delenv(ENV_NAME, raising=False)
    default = resolve_effective_model_call_limit()
    assert (default.value, default.source) == (30, "default")

    saved = default_agent_execution_settings_service.update(
        {"max_model_calls_per_run": 12, "expected_version": 1}
    )
    assert saved["revision"] == 2
    from_settings = resolve_effective_model_call_limit()
    assert (from_settings.value, from_settings.source) == (12, "settings")

    monkeypatch.setenv(ENV_NAME, "7")
    from_env = resolve_effective_model_call_limit()
    assert (from_env.value, from_env.source, from_env.env_locked) == (7, "env", True)

    for invalid in ("0", "abc", "-1", " 2"):
        monkeypatch.setenv(ENV_NAME, invalid)
        resolution = resolve_effective_model_call_limit()
        assert (resolution.value, resolution.source) == (None, "env_invalid"), invalid

    monkeypatch.delenv(ENV_NAME, raising=False)
    back_to_settings = resolve_effective_model_call_limit()
    assert (back_to_settings.value, back_to_settings.source) == (12, "settings")


def test_settings_api_defaults_validation_and_cas(agent_host):
    client = agent_host["client"]

    initial = client.get(SETTINGS_URL)
    assert initial.status_code == 200, initial.text
    body = initial.json()
    assert body["revision"] == 1
    assert body["saved"] is False
    assert body["max_model_calls_per_run"] == 30
    assert body["default_max_model_calls_per_run"] == 30
    assert body["min"] == 1 and body["max"] == 500
    assert body["effective"] == {"value": 30, "source": "default"}
    assert body["env_override"] == {"active": False, "valid": False, "value": None}

    for invalid in (0, 501, -3, "5", True, None):
        response = _put(client, {"max_model_calls_per_run": invalid, "expected_version": 1})
        assert response.status_code == 400, invalid
        assert response.json()["detail"]["code"] == "INVALID_AGENT_CALL_LIMIT"

    missing_version = _put(client, {"max_model_calls_per_run": 20})
    assert missing_version.status_code == 400
    assert missing_version.json()["detail"]["code"] == "EXPECTED_VERSION_REQUIRED"

    unknown_field = _put(
        client,
        {"max_model_calls_per_run": 20, "expected_version": 1, "extra": 1},
    )
    assert unknown_field.status_code == 400

    saved = _put(client, {"max_model_calls_per_run": 20, "expected_version": 1})
    assert saved.status_code == 200, saved.text
    saved_body = saved.json()
    assert saved_body["revision"] == 2
    assert saved_body["saved"] is True
    assert saved_body["max_model_calls_per_run"] == 20
    assert saved_body["effective"] == {"value": 20, "source": "settings"}

    conflict = _put(client, {"max_model_calls_per_run": 25, "expected_version": 1})
    assert conflict.status_code == 409
    assert conflict.json()["detail"]["code"] == "VERSION_CONFLICT"
    assert conflict.json()["detail"]["current_version"] == 2

    reloaded = client.get(SETTINGS_URL).json()
    assert reloaded["revision"] == 2
    assert reloaded["max_model_calls_per_run"] == 20


def test_settings_api_requires_authentication(agent_env):
    from gw.api.app import create_app

    with TestClient(
        create_app(),
        base_url="http://localhost",
        headers={"Origin": "http://localhost"},
    ) as anonymous:
        assert anonymous.get(SETTINGS_URL).status_code == 401
        assert _put(anonymous, {"max_model_calls_per_run": 20, "expected_version": 1}).status_code == 401


def test_concurrent_same_expected_version_only_one_writer_wins(agent_host):
    client = agent_host["client"]
    results: list[int] = []
    lock = threading.Lock()

    def writer(value: int) -> None:
        response = _put(client, {"max_model_calls_per_run": value, "expected_version": 1})
        with lock:
            results.append(response.status_code)

    threads = [threading.Thread(target=writer, args=(value,)) for value in (11, 22)]
    for thread in threads:
        thread.start()
    for thread in threads:
        thread.join()

    assert sorted(results) == [200, 409]
    final = client.get(SETTINGS_URL).json()
    assert final["revision"] == 2
    assert final["max_model_calls_per_run"] in (11, 22)


def test_write_failure_keeps_original_file_and_reports_error(
    agent_host, monkeypatch: pytest.MonkeyPatch
):
    client = agent_host["client"]
    first = _put(client, {"max_model_calls_per_run": 15, "expected_version": 1})
    assert first.status_code == 200
    path = _settings_file()
    original_bytes = path.read_bytes()

    from gw.core import storage

    original_save = storage.save

    def failing_save(namespace: str, payload: Any) -> None:
        raise OSError("simulated disk failure")

    monkeypatch.setattr(storage, "save", failing_save)
    failed = _put(client, {"max_model_calls_per_run": 40, "expected_version": 2})
    assert failed.status_code == 503
    assert failed.json()["detail"]["code"] == "AGENT_SETTINGS_UNAVAILABLE"
    assert path.read_bytes() == original_bytes
    assert not path.with_name(path.name + ".tmp").exists()

    monkeypatch.setattr(storage, "save", original_save)
    from gw.settings.service import AgentExecutionSettingsService

    cold = AgentExecutionSettingsService().get_snapshot()
    assert cold["revision"] == 2
    assert cold["max_model_calls_per_run"] == 15


def test_cold_read_new_instance_matches_last_commit(agent_host):
    client = agent_host["client"]
    saved = _put(client, {"max_model_calls_per_run": 44, "expected_version": 1})
    assert saved.status_code == 200

    from gw.settings.service import AgentExecutionSettingsService

    fresh = AgentExecutionSettingsService()
    snapshot = fresh.get_snapshot()
    assert snapshot["revision"] == 2
    assert snapshot["max_model_calls_per_run"] == 44
    assert snapshot["effective"] == {"value": 44, "source": "settings"}

    from gw.api.agent_integration import build_agent_integration
    from gw.core.runtime_paths import resolve_runtime_paths

    rebuilt = build_agent_integration(
        gateway=FakeGateway(calls=[]),
        runtime_paths=resolve_runtime_paths(),
        projects=agent_host["integration"].projects,
        model_resolver=lambda provider_id, model: {
            "provider_id": provider_id or "fake-provider",
            "model": model or "fake-model",
        },
        configuration_provider=lambda: {
            "configured": True,
            "default_provider_id": "fake-provider",
            "providers": [
                {"provider_id": "fake-provider", "configured": True, "models": ["fake-model"]}
            ],
        },
        start_worker=False,
    )
    summary = rebuilt.config_summary()
    assert summary["ready"] is True
    assert summary["capabilities"]["max_model_calls_per_run"] == 44
    assert summary["capabilities"]["model_call_limit_source"] == "settings"


def test_corrupt_settings_file_fails_closed(agent_host):
    client = agent_host["client"]
    path = _settings_file()
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text("{not-json", encoding="utf-8")

    response = client.get(SETTINGS_URL)
    assert response.status_code == 503
    assert response.json()["detail"]["code"] == "AGENT_SETTINGS_UNAVAILABLE"
    assert path.read_text(encoding="utf-8") == "{not-json"

    from gw.settings.execution_config import resolve_effective_model_call_limit

    resolution = resolve_effective_model_call_limit()
    assert (resolution.value, resolution.source) == (None, "settings_invalid")

    config = client.get("/api/agent/config")
    assert config.status_code == 200
    payload = config.json()
    assert payload["ready"] is False
    assert payload["reason"] == "model_call_limit_missing_or_invalid"
    assert payload["capabilities"]["max_model_calls_per_run"] is None
    assert payload["capabilities"]["model_call_limit_source"] == "settings_invalid"

    # 非法已保存值（越界）同样 fail-closed，而不是静默退回默认值或无上限。
    path.write_text(
        json.dumps(
            {
                "schema_version": 1,
                "revision": 3,
                "max_model_calls_per_run": 999,
                "updated_at": None,
            }
        ),
        encoding="utf-8",
    )
    assert resolve_effective_model_call_limit().source == "settings_invalid"
    assert client.get("/api/agent/config").json()["ready"] is False


def test_hot_read_config_and_budget_without_restart(agent_host):
    client = agent_host["client"]
    integration = agent_host["integration"]

    initial = client.get("/api/agent/config").json()
    assert initial["ready"] is True
    assert initial["capabilities"]["max_model_calls_per_run"] == 30
    assert initial["capabilities"]["model_call_limit_source"] == "default"

    saved = _put(client, {"max_model_calls_per_run": 2, "expected_version": 1})
    assert saved.status_code == 200
    hot = client.get("/api/agent/config").json()
    assert hot["capabilities"]["max_model_calls_per_run"] == 2
    assert hot["capabilities"]["model_call_limit_source"] == "settings"

    from gw.agent_runtime.models import (
        BudgetReservationRequest,
        BudgetState,
        Identifier,
    )
    from gw.settings.execution_config import resolve_effective_model_call_limit

    budget = integration.service.invocation_dispatcher.budget
    assert budget is not None

    def reserve(run_id: str, index: int) -> BudgetState:
        request = BudgetReservationRequest(
            operation_id=Identifier(f"episode:{run_id}:stage-{index}:writer:digest-{index}"),
            upper_bound_amount=None,
            currency=None,
            unknown_reason="Hot limit test; provider price is unknown.",
        )
        return asyncio.run(budget.reserve(request)).state

    assert reserve("budget-hot-a", 1) is BudgetState.allowed
    assert reserve("budget-hot-a", 2) is BudgetState.allowed
    assert reserve("budget-hot-a", 3) is BudgetState.denied

    # 上调后无需重启，同一运行实例的预算立即按新上限放行。
    raised = _put(client, {"max_model_calls_per_run": 3, "expected_version": 2})
    assert raised.status_code == 200
    assert reserve("budget-hot-a", 4) is BudgetState.allowed
    assert reserve("budget-hot-a", 5) is BudgetState.denied
    assert resolve_effective_model_call_limit().value == 3

    # 下调后新运行立即收紧到 1 次。
    lowered = _put(client, {"max_model_calls_per_run": 1, "expected_version": 3})
    assert lowered.status_code == 200
    assert reserve("budget-hot-b", 1) is BudgetState.allowed
    assert reserve("budget-hot-b", 2) is BudgetState.denied


def test_env_override_marks_snapshot_readonly_but_put_still_saves(
    agent_host, monkeypatch: pytest.MonkeyPatch
):
    client = agent_host["client"]
    monkeypatch.setenv(ENV_NAME, "7")

    config = client.get("/api/agent/config").json()
    assert config["ready"] is True
    assert config["capabilities"]["max_model_calls_per_run"] == 7
    assert config["capabilities"]["model_call_limit_source"] == "env"

    snapshot = client.get(SETTINGS_URL).json()
    assert snapshot["effective"] == {"value": 7, "source": "env"}
    assert snapshot["env_override"] == {"active": True, "valid": True, "value": 7}

    saved = _put(client, {"max_model_calls_per_run": 19, "expected_version": 1})
    assert saved.status_code == 200
    body = saved.json()
    assert body["max_model_calls_per_run"] == 19
    assert body["effective"] == {"value": 7, "source": "env"}
    assert body["env_override"]["active"] is True

    monkeypatch.setenv(ENV_NAME, "not-a-number")
    invalid = client.get(SETTINGS_URL).json()
    assert invalid["effective"] == {"value": None, "source": "env_invalid"}
    assert invalid["env_override"] == {"active": True, "valid": False, "value": None}
    failed = client.get("/api/agent/config").json()
    assert failed["ready"] is False
    assert failed["reason"] == "model_call_limit_missing_or_invalid"
    assert failed["capabilities"]["model_call_limit_source"] == "env_invalid"
