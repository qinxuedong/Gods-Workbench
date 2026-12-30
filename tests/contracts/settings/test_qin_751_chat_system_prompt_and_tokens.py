"""QIN-751：/api/chat 与 /api/chat/agent 支持 system_prompt、受控 max_output_tokens 与 finish_reason。"""

from __future__ import annotations

import json
from types import SimpleNamespace

import pytest
from fastapi.testclient import TestClient

from gw.api.app import create_app
from gw.core.errors import CleanroomException
from gw.settings import chat

AUTH = {"Authorization": "Bearer cleanroom-test", "X-User-Role": "editor"}
SECRET = "qin751-chat-secret-test-only"  # noqa: S105  # 测试用例固定占位凭据或常量，非真实密钥


@pytest.fixture()
def client(tmp_path, monkeypatch):
    """使用每例隔离的测试根和显式本地 Bearer 测试认证。"""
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
        def __init__(self, *, timeout, follow_redirects):
            calls.append({"timeout": timeout, "follow_redirects": follow_redirects})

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


@pytest.mark.parametrize("path", ["/api/chat", "/api/chat/agent"])
def test_chat_routes_forward_system_prompt_and_max_output_tokens(
    monkeypatch, client, path
):
    _configure(monkeypatch)
    calls = _install_http(monkeypatch, finish_reason="length")

    response = client.post(
        path,
        headers=AUTH,
        json={
            "message": "用户消息",
            "provider_id": "provider-a",
            "system_prompt": "  你是审核官，只返回 JSON  ",
            "max_output_tokens": 4096,
        },
    )

    assert response.status_code == 200, response.text
    data = response.json()
    assert data["reply"] == "模型输出"
    assert data["finish_reason"] == "length"
    request = next(call for call in calls if "url" in call)
    assert request["json"]["messages"] == [
        {"role": "system", "content": "你是审核官，只返回 JSON"},
        {"role": "user", "content": "用户消息"},
    ]
    assert request["json"]["max_completion_tokens"] == 4096
    assert request["json"]["stream"] is False


@pytest.mark.parametrize("extra", [{}, {"system_prompt": "   "}, {"system_prompt": ""}])
def test_chat_without_effective_system_prompt_keeps_user_only_and_default_512(
    monkeypatch, client, extra
):
    _configure(monkeypatch)
    calls = _install_http(monkeypatch)

    response = client.post(
        "/api/chat",
        headers=AUTH,
        json={"message": "用户消息", "provider_id": "provider-a", **extra},
    )

    assert response.status_code == 200, response.text
    assert response.json()["finish_reason"] == "stop"
    request = next(call for call in calls if "url" in call)
    assert request["json"]["messages"] == [{"role": "user", "content": "用户消息"}]
    assert request["json"]["max_completion_tokens"] == 512


@pytest.mark.parametrize("value", [64, 32768])
def test_max_output_tokens_accepts_boundary_values(monkeypatch, client, value):
    _configure(monkeypatch)
    calls = _install_http(monkeypatch)

    response = client.post(
        "/api/chat",
        headers=AUTH,
        json={
            "message": "用户消息",
            "provider_id": "provider-a",
            "max_output_tokens": value,
        },
    )

    assert response.status_code == 200, response.text
    request = next(call for call in calls if "url" in call)
    assert request["json"]["max_completion_tokens"] == value


@pytest.mark.parametrize("value", [63, 32769, 0, -1, 4096.5, "abc", True])
def test_max_output_tokens_out_of_range_is_rejected_without_upstream_call(
    monkeypatch, client, value
):
    _configure(monkeypatch)
    calls = _install_http(monkeypatch)

    response = client.post(
        "/api/chat",
        headers=AUTH,
        json={
            "message": "用户消息",
            "provider_id": "provider-a",
            "max_output_tokens": value,
        },
    )

    assert response.status_code in (400, 422), response.text
    if response.status_code == 400:
        assert response.json()["detail"]["code"] == "INVALID_REQUEST"
    assert not [call for call in calls if "url" in call]


def test_system_prompt_over_length_limit_is_rejected(monkeypatch, client):
    _configure(monkeypatch)
    calls = _install_http(monkeypatch)

    response = client.post(
        "/api/chat",
        headers=AUTH,
        json={
            "message": "用户消息",
            "provider_id": "provider-a",
            "system_prompt": "字" * 100_001,
        },
    )

    assert response.status_code in (400, 422), response.text
    if response.status_code == 400:
        assert response.json()["detail"]["code"] == "INVALID_REQUEST"
    assert not [call for call in calls if "url" in call]


def test_complete_rejects_unbounded_output_tokens_directly(monkeypatch):
    _configure(monkeypatch)
    calls = _install_http(monkeypatch)

    with pytest.raises(CleanroomException) as excinfo:
        chat.complete(
            {"message": "用户消息", "provider_id": "provider-a", "max_output_tokens": 32769}
        )

    assert excinfo.value.status_code == 400
    assert excinfo.value.code == "INVALID_REQUEST"
    assert not [call for call in calls if "url" in call]
