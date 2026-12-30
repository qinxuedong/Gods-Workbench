"""QIN-758：剧集生成输出预算档位、按档位派生超时与可选 SSE 流式生成。"""

from __future__ import annotations

import concurrent.futures
import json
import threading
from types import SimpleNamespace

import pytest
from fastapi.testclient import TestClient

from gw.api.app import create_app
from gw.core.errors import CleanroomException
from gw.settings import chat, execution_config
from gw.settings.service import (
    ChatGenerationSettingsService,
    default_chat_generation_settings_service,
)

AUTH = {"Authorization": "Bearer cleanroom-test", "X-User-Role": "editor"}
SECRET = "qin758-chat-secret-test-only"  # noqa: S105  # 测试用例固定占位凭据或常量，非真实密钥


@pytest.fixture()
def client(tmp_path, monkeypatch):
    monkeypatch.setenv("GW_RUNTIME_MODE", "test")
    monkeypatch.setenv("GW_AUTH_MODE", "local")
    monkeypatch.setenv("GW_DATA_DIR", str(tmp_path / "data"))
    monkeypatch.setenv("GW_LOCAL_AUTH_DB", str(tmp_path / "auth" / "auth.sqlite3"))
    monkeypatch.setenv("GW_VIDEO_DATA_DIR", str(tmp_path / "video"))
    with TestClient(create_app()) as value:
        yield value


def _configure(monkeypatch):
    monkeypatch.setenv(
        "GW_PROVIDER_RUNTIME_JSON",
        json.dumps(
            {
                "provider-a": {
                    "base_url": "http://127.0.0.1:8123/v1",
                    "api_key_env": "GW_TEST_CHAT_SECRET",
                    "model": "server-model",
                }
            }
        ),
    )
    monkeypatch.setenv("GW_TEST_CHAT_SECRET", SECRET)
    for name in ("GW_CHAT_BASE_URL", "GW_CHAT_API_KEY", "GW_CHAT_MODEL"):
        monkeypatch.delenv(name, raising=False)


def _install_http(monkeypatch, *, finish_reason="stop"):
    calls = []

    class Response:
        status_code = 200

        def json(self):
            return {
                "choices": [
                    {
                        "message": {"content": "模型输出"},
                        "finish_reason": finish_reason,
                    }
                ],
                "usage": {"completion_tokens": 10},
            }

    class Client:
        def __init__(self, **options):
            calls.append({"timeout": options.get("timeout"), "options": options})

        def __enter__(self):
            return self

        def __exit__(self, *_):
            return False

        def post(self, url, *, json, headers):
            calls.append({"url": url, "json": json, "headers": headers})
            return Response()

    monkeypatch.setattr(
        chat, "_httpx", lambda _endpoint, _config: SimpleNamespace(Client=Client)
    )
    return calls


def _sse(chunk: dict) -> str:
    return f"data: {json.dumps(chunk, ensure_ascii=False)}\n\n"


def _install_stream_http(
    monkeypatch,
    *,
    lines,
    status_code: int = 200,
    content_type: str = "text/event-stream",
    json_payload=None,
):
    calls = []
    holder = {}

    class FakeTimeout:
        def __init__(self, total, connect=None):
            self.total = total
            self.connect = connect

    class Response:
        def __init__(self):
            self.status_code = status_code
            self.headers = {"content-type": content_type}
            self.closed = False

        def iter_lines(self):
            for line in lines:
                if isinstance(line, Exception):
                    raise line
                yield line

        def json(self):
            if json_payload is None:
                raise ValueError("not json")
            return json_payload

        def close(self):
            self.closed = True

    class Client:
        def __init__(self, **options):
            self.options = options
            self.closed = False
            calls.append({"client": self, "options": options})

        def build_request(self, method, url, *, json, headers):
            request = {"method": method, "url": url, "json": json, "headers": headers}
            calls.append({"request": request})
            return request

        def send(self, request, *, stream=True):
            holder["request"] = request
            holder["response"] = Response()
            return holder["response"]

        def close(self):
            self.closed = True

    monkeypatch.setattr(
        chat,
        "_httpx",
        lambda _endpoint, _config: SimpleNamespace(Client=Client, Timeout=FakeTimeout),
    )
    return calls, holder


def _parse_sse(body: str) -> list:
    events = []
    for block in body.split("\n\n"):
        line = block.strip()
        if not line.startswith("data: "):
            continue
        data = line[6:]
        if data == "[DONE]":
            events.append("[DONE]")
            continue
        events.append(json.loads(data))
    return events


def _slots_free(count: int = chat.MAX_CONCURRENT_REQUESTS) -> bool:
    acquired = 0
    try:
        for _ in range(count):
            if not chat._CHAT_SLOTS.acquire(blocking=False):
                return False
            acquired += 1
        return True
    finally:
        for _ in range(acquired):
            chat._CHAT_SLOTS.release()


# ---------------------------------------------------------------------------
# AC1：设置快照、档位持久化、CAS、失败点、冷读/热读/恢复
# ---------------------------------------------------------------------------


def test_chat_generation_settings_defaults_and_tiers(client, tmp_path):
    response = client.get("/api/settings/chat-generation", headers=AUTH)
    assert response.status_code == 200, response.text
    data = response.json()
    assert data == {
        "revision": 1,
        "max_output_tokens": 8192,
        "saved_max_output_tokens": None,
        "allowed_max_output_tokens": [8192, 16384, 32768],
        "source": "default",
        "timeout_seconds": 180,
        "updated_at": None,
    }
    assert not (tmp_path / "data" / "chat_generation_settings.json").exists()

    for expected_revision, value, timeout in (
        (2, 16384, 300),
        (3, 32768, 600),
        (4, 8192, 180),
    ):
        put = client.put(
            "/api/settings/chat-generation",
            headers=AUTH,
            json={"max_output_tokens": value, "expected_version": expected_revision - 1},
        )
        assert put.status_code == 200, put.text
        snapshot = put.json()
        assert snapshot["revision"] == expected_revision
        assert snapshot["max_output_tokens"] == value
        assert snapshot["saved_max_output_tokens"] == value
        assert snapshot["source"] == "settings"
        assert snapshot["timeout_seconds"] == timeout
        assert snapshot["updated_at"]

    assert (tmp_path / "data" / "chat_generation_settings.json").exists()
    cold = ChatGenerationSettingsService().get_snapshot()
    assert cold["revision"] == 4
    assert cold["max_output_tokens"] == 8192
    assert cold["source"] == "settings"


def test_chat_generation_settings_requires_auth_and_edit_role(client):
    assert client.get("/api/settings/chat-generation").status_code == 401
    readonly = {"Authorization": "Bearer cleanroom-test", "X-User-Role": "viewer"}
    response = client.put(
        "/api/settings/chat-generation",
        headers=readonly,
        json={"max_output_tokens": 16384, "expected_version": 1},
    )
    assert response.status_code == 403


@pytest.mark.parametrize("value", [8191, 32769, 0, -1, "8192", True, 8192.0, None])
def test_chat_generation_settings_rejects_invalid_tiers(client, value):
    response = client.put(
        "/api/settings/chat-generation",
        headers=AUTH,
        json={"max_output_tokens": value, "expected_version": 1},
    )
    assert response.status_code == 400, response.text
    assert response.json()["detail"]["code"] == "INVALID_CHAT_OUTPUT_BUDGET"
    snapshot = client.get("/api/settings/chat-generation", headers=AUTH).json()
    assert snapshot["revision"] == 1
    assert snapshot["max_output_tokens"] == 8192


def test_chat_generation_settings_rejects_missing_version_and_unknown_fields(client):
    missing = client.put(
        "/api/settings/chat-generation",
        headers=AUTH,
        json={"max_output_tokens": 16384},
    )
    assert missing.status_code == 400
    assert missing.json()["detail"]["code"] == "EXPECTED_VERSION_REQUIRED"

    unknown = client.put(
        "/api/settings/chat-generation",
        headers=AUTH,
        json={"max_output_tokens": 16384, "expected_version": 1, "extra": 1},
    )
    assert unknown.status_code == 400
    assert unknown.json()["detail"]["code"] == "INVALID_CHAT_OUTPUT_BUDGET"

    not_object = client.put(
        "/api/settings/chat-generation",
        headers=AUTH,
        json=["not", "an", "object"],
    )
    assert not_object.status_code in (400, 422)


def test_chat_generation_settings_cas_conflict_and_concurrent_writers(client):
    first = client.put(
        "/api/settings/chat-generation",
        headers=AUTH,
        json={"max_output_tokens": 16384, "expected_version": 1},
    )
    assert first.status_code == 200
    stale = client.put(
        "/api/settings/chat-generation",
        headers=AUTH,
        json={"max_output_tokens": 32768, "expected_version": 1},
    )
    assert stale.status_code == 409
    detail = stale.json()["detail"]
    assert detail["code"] == "VERSION_CONFLICT"
    assert detail["expected_version"] == 1
    assert detail["current_version"] == 2

    service = default_chat_generation_settings_service
    barrier = threading.Barrier(2)

    def worker(value):
        barrier.wait(timeout=5)
        try:
            return service.update({"max_output_tokens": value, "expected_version": 2})
        except CleanroomException as exc:
            return exc

    with concurrent.futures.ThreadPoolExecutor(max_workers=2) as pool:
        results = list(pool.map(worker, [8192, 32768]))

    ok = [item for item in results if isinstance(item, dict)]
    conflicts = [item for item in results if isinstance(item, CleanroomException)]
    assert len(ok) == 1 and len(conflicts) == 1
    assert ok[0]["revision"] == 3
    assert conflicts[0].status_code == 409
    assert conflicts[0].code == "VERSION_CONFLICT"


def test_chat_generation_settings_write_failure_keeps_original_file(
    client, tmp_path, monkeypatch
):
    put = client.put(
        "/api/settings/chat-generation",
        headers=AUTH,
        json={"max_output_tokens": 16384, "expected_version": 1},
    )
    assert put.status_code == 200
    path = tmp_path / "data" / "chat_generation_settings.json"
    before = path.read_bytes()

    class FailingState:
        def read(self):
            raise AssertionError("not used")

        def mutate(self, _commit):
            raise OSError("simulated disk failure")

    original_state = default_chat_generation_settings_service._state
    monkeypatch.setattr(
        default_chat_generation_settings_service, "_state", FailingState()
    )
    failed = client.put(
        "/api/settings/chat-generation",
        headers=AUTH,
        json={"max_output_tokens": 32768, "expected_version": 2},
    )
    assert failed.status_code == 503, failed.text
    assert failed.json()["detail"]["code"] == "CHAT_GENERATION_SETTINGS_UNAVAILABLE"
    assert path.read_bytes() == before
    monkeypatch.setattr(
        default_chat_generation_settings_service, "_state", original_state
    )
    snapshot = client.get("/api/settings/chat-generation", headers=AUTH).json()
    assert snapshot["revision"] == 2
    assert snapshot["max_output_tokens"] == 16384


@pytest.mark.parametrize(
    "content",
    [
        "{not-json",
        json.dumps(
            {
                "schema_version": 1,
                "revision": 2,
                "max_output_tokens": 9999,
                "updated_at": "2026-12-23T00:00:00+00:00",
            }
        ),
        json.dumps(
            {
                "schema_version": 1,
                "revision": 2,
                "max_output_tokens": 16384,
                "updated_at": "2026-12-23T00:00:00+00:00",
                "unexpected": True,
            }
        ),
    ],
)
def test_chat_generation_settings_corrupt_file_fails_closed(
    client, tmp_path, content
):
    path = tmp_path / "data" / "chat_generation_settings.json"
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(content, encoding="utf-8")
    before = path.read_bytes()

    get = client.get("/api/settings/chat-generation", headers=AUTH)
    assert get.status_code == 503
    assert get.json()["detail"]["code"] == "CHAT_GENERATION_SETTINGS_UNAVAILABLE"

    put = client.put(
        "/api/settings/chat-generation",
        headers=AUTH,
        json={"max_output_tokens": 16384, "expected_version": 1},
    )
    assert put.status_code == 503
    assert path.read_bytes() == before


# ---------------------------------------------------------------------------
# AC2 / AC3：输出预算边界与按档位派生超时
# ---------------------------------------------------------------------------


@pytest.mark.parametrize("value", [64, 4096, 8192, 16384, 32768])
def test_chat_accepts_controlled_output_tokens_up_to_32768(
    monkeypatch, client, value
):
    _configure(monkeypatch)
    calls = _install_http(monkeypatch)
    response = client.post(
        "/api/chat",
        headers=AUTH,
        json={"message": "用户消息", "provider_id": "provider-a", "max_output_tokens": value},
    )
    assert response.status_code == 200, response.text
    request = next(call for call in calls if "url" in call)
    assert request["json"]["max_completion_tokens"] == value
    assert request["json"]["stream"] is False


@pytest.mark.parametrize("path", ["/api/chat", "/api/chat/agent"])
@pytest.mark.parametrize("value", [63, 32769, 0, -1, 4096.5, "abc", True])
def test_chat_rejects_out_of_range_output_tokens_without_upstream_call(
    monkeypatch, client, path, value
):
    _configure(monkeypatch)
    calls = _install_http(monkeypatch)
    response = client.post(
        path,
        headers=AUTH,
        json={"message": "用户消息", "provider_id": "provider-a", "max_output_tokens": value},
    )
    assert response.status_code in (400, 422), response.text
    if response.status_code == 400:
        assert response.json()["detail"]["code"] == "INVALID_REQUEST"
    assert not [call for call in calls if "url" in call]


@pytest.mark.parametrize(
    ("max_output_tokens", "expected_timeout"),
    [(None, 30.0), (512, 30.0), (4096, 30.0), (8192, 180.0), (16384, 300.0), (32768, 600.0)],
)
def test_chat_timeout_is_derived_from_output_budget(
    monkeypatch, client, max_output_tokens, expected_timeout
):
    _configure(monkeypatch)
    calls = _install_http(monkeypatch)
    payload = {"message": "用户消息", "provider_id": "provider-a"}
    if max_output_tokens is not None:
        payload["max_output_tokens"] = max_output_tokens
    response = client.post("/api/chat", headers=AUTH, json=payload)
    assert response.status_code == 200, response.text
    client_call = next(call for call in calls if "timeout" in call)
    assert client_call["timeout"] == expected_timeout


def test_complete_messages_explicit_timeout_boundary_unchanged(monkeypatch):
    _configure(monkeypatch)
    calls = _install_http(monkeypatch)
    with pytest.raises(CleanroomException) as excinfo:
        chat.complete_messages(
            {"provider_id": "provider-a"},
            [{"role": "user", "content": "用户消息"}],
            timeout_seconds=31,
            max_output_tokens=512,
        )
    assert excinfo.value.status_code == 400
    assert excinfo.value.code == "INVALID_REQUEST"
    assert not [call for call in calls if "url" in call]


def test_complete_messages_derived_timeout_must_match_budget(monkeypatch):
    _configure(monkeypatch)
    _install_http(monkeypatch)
    with pytest.raises(CleanroomException) as excinfo:
        chat.complete_messages(
            {"provider_id": "provider-a"},
            [{"role": "user", "content": "用户消息"}],
            timeout_seconds=30,
            max_output_tokens=8192,
            _allow_derived_timeout=True,
        )
    assert excinfo.value.code == "INVALID_REQUEST"


def test_resolve_chat_timeout_seconds_pure_function():
    assert execution_config.resolve_chat_timeout_seconds(1) == 30
    assert execution_config.resolve_chat_timeout_seconds(4096) == 30
    assert execution_config.resolve_chat_timeout_seconds(8192) == 180
    assert execution_config.resolve_chat_timeout_seconds(16384) == 300
    assert execution_config.resolve_chat_timeout_seconds(32768) == 600
    for bad in (0, -1, 32769, True, "8192"):
        with pytest.raises(ValueError):
            execution_config.resolve_chat_timeout_seconds(bad)


def test_chat_generation_settings_hot_read_after_put(monkeypatch, client):
    _configure(monkeypatch)
    calls = _install_http(monkeypatch)
    put = client.put(
        "/api/settings/chat-generation",
        headers=AUTH,
        json={"max_output_tokens": 16384, "expected_version": 1},
    )
    assert put.status_code == 200
    response = client.post(
        "/api/chat/agent",
        headers=AUTH,
        json={"message": "用户消息", "provider_id": "provider-a", "max_output_tokens": 16384},
    )
    assert response.status_code == 200, response.text
    client_call = next(call for call in calls if "timeout" in call)
    assert client_call["timeout"] == 300.0
    request = next(call for call in calls if "url" in call)
    assert request["json"]["max_completion_tokens"] == 16384


# ---------------------------------------------------------------------------
# AC4：SSE 流式、reasoning 隔离、错误/取消/并发槽
# ---------------------------------------------------------------------------


def _stream_lines():
    return [
        _sse({"choices": [{"delta": {"reasoning_content": "SECRET_THOUGHT_不应进入正文"}}]}).strip(),
        _sse({"choices": [{"delta": {"content": "第一段"}}]}).strip(),
        _sse({"choices": [{"delta": {"content": "，第二段"}}]}).strip(),
        _sse(
            {
                "choices": [{"delta": {}, "finish_reason": "stop"}],
                "usage": {"prompt_tokens": 10, "completion_tokens": 7, "total_tokens": 17},
            }
        ).strip(),
        "data: [DONE]",
    ]


@pytest.mark.parametrize("path", ["/api/chat", "/api/chat/agent"])
def test_chat_stream_emits_sse_delta_done_without_reasoning(
    monkeypatch, client, path
):
    _configure(monkeypatch)
    calls, holder = _install_stream_http(monkeypatch, lines=_stream_lines())
    response = client.post(
        path,
        headers=AUTH,
        json={
            "message": "用户消息",
            "provider_id": "provider-a",
            "system_prompt": "只返回正文",
            "max_output_tokens": 8192,
            "stream": True,
        },
    )
    assert response.status_code == 200, response.text
    assert response.headers["content-type"].startswith("text/event-stream")
    assert response.headers["cache-control"] == "no-cache"
    assert response.headers["x-accel-buffering"] == "no"

    events = _parse_sse(response.text)
    assert events[-1] == "[DONE]"
    types = [event["type"] for event in events if isinstance(event, dict)]
    assert types[0] == "thinking"
    deltas = [event["text"] for event in events if isinstance(event, dict) and event["type"] == "delta"]
    assert deltas == ["第一段", "，第二段"]
    done = next(event for event in events if isinstance(event, dict) and event["type"] == "done")
    assert done["reply"] == "第一段，第二段"
    assert "SECRET_THOUGHT" not in done["reply"]
    assert "SECRET_THOUGHT" not in response.text
    assert done["finish_reason"] == "stop"
    assert done["provider_id"] == "provider-a"
    assert done["model"] == "server-model"
    assert done["status_code"] == 200
    assert done["data_status"] == "ok"
    assert done["data_gaps"] == []
    assert done["agent"] == (path == "/api/chat/agent")
    assert done["metrics"]["output_tokens"] == 7
    assert done["metrics"]["unavailable_reason"] is None

    request = holder["request"]
    assert request["url"].endswith("/v1/chat/completions")
    assert request["json"]["stream"] is True
    assert request["json"]["stream_options"] == {"include_usage": True}
    assert request["json"]["max_completion_tokens"] == 8192
    assert request["json"]["messages"] == [
        {"role": "system", "content": "只返回正文"},
        {"role": "user", "content": "用户消息"},
    ]
    assert "Authorization" in request["headers"]
    assert SECRET not in response.text
    client_call = next(call for call in calls if "client" in call)
    timeout = client_call["options"]["timeout"]
    assert timeout.total == 180.0
    assert timeout.connect == 10.0
    assert holder["response"].closed is True
    assert client_call["client"].closed is True
    assert _slots_free()


def test_chat_stream_length_truncation_returns_done_with_length(monkeypatch, client):
    _configure(monkeypatch)
    lines = [
        _sse({"choices": [{"delta": {"content": "半截正文"}}]}).strip(),
        _sse({"choices": [{"delta": {}, "finish_reason": "length"}]}).strip(),
        "data: [DONE]",
    ]
    _install_stream_http(monkeypatch, lines=lines)
    response = client.post(
        "/api/chat",
        headers=AUTH,
        json={"message": "用户消息", "provider_id": "provider-a", "max_output_tokens": 8192, "stream": True},
    )
    assert response.status_code == 200
    events = _parse_sse(response.text)
    done = next(event for event in events if isinstance(event, dict) and event["type"] == "done")
    assert done["reply"] == "半截正文"
    assert done["finish_reason"] == "length"
    assert done["metrics"]["unavailable_reason"] == "usage_missing"
    assert done["data_gaps"] == ["usage_missing"]
    assert _slots_free()


def test_chat_stream_midstream_error_emits_error_and_releases_slot(monkeypatch, client):
    _configure(monkeypatch)
    lines = [
        _sse({"choices": [{"delta": {"content": "开头"}}]}).strip(),
        RuntimeError("upstream exploded with secret detail"),
    ]
    _install_stream_http(monkeypatch, lines=lines)
    response = client.post(
        "/api/chat",
        headers=AUTH,
        json={"message": "用户消息", "provider_id": "provider-a", "max_output_tokens": 8192, "stream": True},
    )
    assert response.status_code == 200
    events = _parse_sse(response.text)
    assert events[-1] == "[DONE]"
    error = next(event for event in events if isinstance(event, dict) and event["type"] == "error")
    assert error["detail"]["code"] == "CHAT_PROVIDER_FAILED"
    assert "exploded" not in error["detail"]["message"]
    assert "secret detail" not in response.text
    assert not [event for event in events if isinstance(event, dict) and event["type"] == "done"]
    assert _slots_free()


def test_chat_stream_json_fallback_when_upstream_ignores_stream(monkeypatch, client):
    _configure(monkeypatch)
    payload = {
        "choices": [{"message": {"content": "非流式兜底"}, "finish_reason": "stop"}],
        "usage": {"completion_tokens": 3},
    }
    _install_stream_http(
        monkeypatch, lines=[], content_type="application/json", json_payload=payload
    )
    response = client.post(
        "/api/chat",
        headers=AUTH,
        json={"message": "用户消息", "provider_id": "provider-a", "max_output_tokens": 8192, "stream": True},
    )
    assert response.status_code == 200
    events = _parse_sse(response.text)
    done = next(event for event in events if isinstance(event, dict) and event["type"] == "done")
    assert done["reply"] == "非流式兜底"
    assert done["finish_reason"] == "stop"
    assert not [event for event in events if isinstance(event, dict) and event["type"] == "delta"]
    assert _slots_free()


def test_chat_stream_upstream_http_error_is_pre_stream_json_error(monkeypatch, client):
    _configure(monkeypatch)
    _install_stream_http(monkeypatch, lines=[], status_code=502)
    response = client.post(
        "/api/chat",
        headers=AUTH,
        json={"message": "用户消息", "provider_id": "provider-a", "max_output_tokens": 8192, "stream": True},
    )
    assert response.status_code == 503
    assert response.headers["content-type"].startswith("application/json")
    assert response.json()["detail"]["code"] == "CHAT_PROVIDER_FAILED"
    assert _slots_free()


def test_chat_stream_capacity_full_returns_json_and_does_not_leak_slots(
    monkeypatch, client
):
    _configure(monkeypatch)
    calls, _holder = _install_stream_http(monkeypatch, lines=[])
    acquired = []
    try:
        for _ in range(chat.MAX_CONCURRENT_REQUESTS):
            assert chat._CHAT_SLOTS.acquire(blocking=False)
            acquired.append(True)
        response = client.post(
            "/api/chat",
            headers=AUTH,
            json={"message": "用户消息", "provider_id": "provider-a", "max_output_tokens": 8192, "stream": True},
        )
    finally:
        for _ in acquired:
            chat._CHAT_SLOTS.release()
    assert response.status_code == 503
    assert response.json()["detail"]["code"] == "CHAT_CAPACITY_EXCEEDED"
    assert not [call for call in calls if "client" in call]
    assert _slots_free()


def test_chat_stream_config_missing_returns_json_error(monkeypatch, client):
    for name in (
        "GW_PROVIDER_RUNTIME_JSON",
        "GW_CHAT_BASE_URL",
        "GW_CHAT_API_KEY",
        "GW_CHAT_MODEL",
    ):
        monkeypatch.delenv(name, raising=False)
    response = client.post(
        "/api/chat",
        headers=AUTH,
        json={"message": "用户消息", "stream": True},
    )
    assert response.status_code == 503
    assert response.headers["content-type"].startswith("application/json")
    assert response.json()["detail"]["code"] == "CHAT_NOT_INTEGRATED"
    assert _slots_free()


def test_chat_stream_handle_close_releases_slot_once(monkeypatch):
    _configure(monkeypatch)
    _calls, _holder = _install_stream_http(monkeypatch, lines=_stream_lines())
    handle = chat.open_chat_stream(
        {"message": "用户消息", "provider_id": "provider-a", "max_output_tokens": 8192},
        agent=False,
    )
    assert not _slots_free(chat.MAX_CONCURRENT_REQUESTS)
    events = handle.events()
    first = next(events)
    assert first["type"] == "thinking"
    events.close()
    handle.close()
    handle.close()
    assert _slots_free(chat.MAX_CONCURRENT_REQUESTS)
    with handle:
        pass
    assert _slots_free(chat.MAX_CONCURRENT_REQUESTS)


def test_chat_stream_elapsed_deadline_emits_error(monkeypatch):
    _configure(monkeypatch)
    _calls, _holder = _install_stream_http(monkeypatch, lines=_stream_lines())
    handle = chat.open_chat_stream(
        {"message": "用户消息", "provider_id": "provider-a", "max_output_tokens": 8192},
        agent=True,
    )
    fake_now = {"value": handle._started_at}
    monkeypatch.setattr(
        chat, "time", SimpleNamespace(monotonic=lambda: fake_now["value"])
    )
    handle._started_at = 0.0
    fake_now["value"] = 10.0
    events = []
    for event in handle.events():
        events.append(event)
        if event["type"] == "delta":
            fake_now["value"] = 181.0
    assert events[-1]["type"] == "error"
    assert _slots_free(chat.MAX_CONCURRENT_REQUESTS)