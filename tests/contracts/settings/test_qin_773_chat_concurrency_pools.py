"""QIN-773：对话前后台并发分池、占用摘要与取消断连释放测试。"""

from __future__ import annotations

import json
import threading
import time
from types import SimpleNamespace

import pytest
from fastapi.testclient import TestClient

from gw.api.app import create_app
from gw.asset_registry import repository as asset_repo
from gw.asset_registry import video_descriptions
from gw.core.errors import CleanroomException
from gw.settings import chat

AUTH = {"Authorization": "Bearer cleanroom-test", "X-User-Role": "editor"}
SECRET = "qin773-test-only-secret"
FOREGROUND_ENV = "GW_CHAT_MAX_CONCURRENT_FOREGROUND"
BACKGROUND_ENV = "GW_CHAT_MAX_CONCURRENT_BACKGROUND"


@pytest.fixture(autouse=True)
def _clean_pool_env(monkeypatch):
    for key in (FOREGROUND_ENV, BACKGROUND_ENV):
        monkeypatch.delenv(key, raising=False)
    # 保证本用例开始前池处于空闲默认上限状态。
    chat._pool_semaphore(chat.FOREGROUND_POOL)
    chat._pool_semaphore(chat.BACKGROUND_POOL)
    yield
    chat._pool_semaphore(chat.FOREGROUND_POOL)
    chat._pool_semaphore(chat.BACKGROUND_POOL)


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


def _install_blocking_http(monkeypatch):
    """安装带闸门的假上游：请求进入后挂起至放行，统计已进入上游的请求数。"""
    gate = threading.Event()
    lock = threading.Lock()
    entered: list[dict] = []

    class FakeTimeout:
        def __init__(self, total, connect=None):
            self.total = total
            self.connect = connect

    class Response:
        status_code = 200
        headers = {"content-type": "application/json"}

        def json(self):
            return {
                "choices": [{"message": {"content": "ok"}, "finish_reason": "stop"}],
                "usage": {"completion_tokens": 3},
            }

        def close(self):
            return None

    class Client:
        def __init__(self, **options):
            self.options = options

        def __enter__(self):
            return self

        def __exit__(self, *_args):
            return False

        def close(self):
            return None

        def post(self, url, *, json, headers):
            with lock:
                entered.append({"url": url, "json": json})
            gate.wait(timeout=10)
            return Response()

        def build_request(self, method, url, *, json, headers):
            return {"method": method, "url": url, "json": json, "headers": headers}

        def send(self, request, *, stream=True):
            with lock:
                entered.append(request)
            gate.wait(timeout=10)
            return Response()

    monkeypatch.setattr(
        chat,
        "_httpx",
        lambda *_args: SimpleNamespace(
            Client=Client,
            Timeout=FakeTimeout,
        ),
    )

    def wait_for(count: int, timeout: float = 5.0) -> bool:
        deadline = time.monotonic() + timeout
        while time.monotonic() < deadline:
            with lock:
                if len(entered) >= count:
                    return True
            time.sleep(0.01)
        with lock:
            return len(entered) >= count

    return {"gate": gate, "entered": entered, "wait_for": wait_for}


def test_default_pool_limits_and_separation():
    assert chat._pool_limit(chat.FOREGROUND_POOL) == 4
    assert chat._pool_limit(chat.BACKGROUND_POOL) == 2
    foreground = chat._pool_semaphore(chat.FOREGROUND_POOL)
    background = chat._pool_semaphore(chat.BACKGROUND_POOL)
    assert foreground is not background
    assert foreground is chat._CHAT_SLOTS
    assert foreground.summary() == {
        "pool": "foreground",
        "limit": 4,
        "active_count": 0,
        "oldest_age_seconds": 0.0,
    }


@pytest.mark.parametrize(
    ("pool", "env_key", "raw", "expected"),
    [
        ("foreground", FOREGROUND_ENV, "3", 3),
        ("background", BACKGROUND_ENV, "5", 5),
        ("foreground", FOREGROUND_ENV, "0", 1),
        ("background", BACKGROUND_ENV, "-4", 1),
        ("foreground", FOREGROUND_ENV, "99999", 32),
        ("background", BACKGROUND_ENV, "99999", 16),
        ("foreground", FOREGROUND_ENV, "not-a-number", 4),
        ("background", BACKGROUND_ENV, "", 2),
    ],
)
def test_env_limit_bounds_and_cold_read(monkeypatch, pool, env_key, raw, expected):
    monkeypatch.setenv(env_key, raw)
    assert chat._pool_limit(pool) == expected
    assert chat._pool_semaphore(pool).summary()["limit"] == expected


def test_foreground_saturated_background_still_runs_and_summary_fields(monkeypatch, client):
    _configure(monkeypatch)
    http = _install_blocking_http(monkeypatch)
    results: list = []

    def fg_call(label: str):
        try:
            response = client.post(
                "/api/chat",
                headers=AUTH,
                json={
                    "message": label,
                    "provider_id": "provider-a",
                    "model": "server-model",
                    "stream": False,
                },
            )
            results.append((label, response.status_code, response.json()))
        except Exception as exc:  # pragma: no cover - 线程异常兜底回传
            results.append((label, -1, repr(exc)))

    threads = [threading.Thread(target=fg_call, args=(f"fg-{i}",)) for i in range(4)]
    for thread in threads:
        thread.start()
    try:
        assert http["wait_for"](4), "4 个前台请求应全部进入上游占用槽位"
        summary = chat._pool_semaphore(chat.FOREGROUND_POOL).summary()
        assert summary["pool"] == "foreground"
        assert summary["limit"] == 4
        assert summary["active_count"] == 4
        assert summary["oldest_age_seconds"] >= 0

        extra_response = client.post(
            "/api/chat/agent",
            headers=AUTH,
            json={
                "message": "fg-extra",
                "provider_id": "provider-a",
                "stream": False,
            },
        )
        assert extra_response.status_code == 503
        detail = extra_response.json()["detail"]
        assert detail["code"] == "CHAT_CAPACITY_EXCEEDED"
        assert detail["pool"] == "foreground"
        assert detail["limit"] == 4
        assert detail["active_count"] == 4
        assert isinstance(detail["oldest_age_seconds"], (int, float))
        assert detail["oldest_age_seconds"] >= 0
        assert SECRET not in extra_response.text

        # 后台池完全独立：前台满时后台请求照常成功。
        bg_result = chat.complete_messages(
            {"provider_id": "provider-a", "model": "server-model"},
            [{"role": "user", "content": "后台任务"}],
            pool="background",
            _allow_derived_timeout=True,
        )
        assert bg_result["reply"] == "ok"
        assert chat._pool_semaphore(chat.BACKGROUND_POOL).summary()["active_count"] == 0
        assert len(http["entered"]) == 5
    finally:
        http["gate"].set()
        for thread in threads:
            thread.join(timeout=10)
    assert len(results) == 4
    assert all(status == 200 for _label, status, _body in results), results
    assert chat._pool_semaphore(chat.FOREGROUND_POOL).summary()["active_count"] == 0


def test_background_pool_full_summary_and_foreground_unaffected(monkeypatch):
    _configure(monkeypatch)
    http = _install_blocking_http(monkeypatch)
    outcomes: list = []

    def bg_call(index: int):
        try:
            reply = chat.complete_messages(
                {"provider_id": "provider-a", "model": "server-model"},
                [{"role": "user", "content": f"bg-{index}"}],
                pool="background",
                _allow_derived_timeout=True,
            )
            outcomes.append((index, 200, reply["reply"]))
        except CleanroomException as exc:
            response = chat.error_response(exc)
            outcomes.append((index, exc.status_code, response.body.decode("utf-8")))

    threads = [threading.Thread(target=bg_call, args=(i,)) for i in range(2)]
    for thread in threads:
        thread.start()
    try:
        assert http["wait_for"](2)
        # 第 3 个后台请求同步快速失败。
        bg_call(2)
        failures = [item for item in outcomes if item[1] == 503]
        assert len(failures) == 1
        body = failures[0][2]
        detail = json.loads(body)["detail"]
        assert detail["code"] == "CHAT_CAPACITY_EXCEEDED"
        assert detail["pool"] == "background"
        assert detail["limit"] == 2
        assert detail["active_count"] == 2
        assert detail["oldest_age_seconds"] >= 0
        assert SECRET not in body

        # 后台满不影响前台 complete（前台池默认 4）。
        fg_reply = chat.complete(
            {"message": "前台可用", "provider_id": "provider-a", "model": "server-model"}
        )
        assert fg_reply["reply"] == "ok"
    finally:
        http["gate"].set()
        for thread in threads:
            thread.join(timeout=10)
    assert chat._pool_semaphore(chat.BACKGROUND_POOL).summary()["active_count"] == 0


def _stub_asset_context(monkeypatch, tmp_path):
    source = tmp_path / "sample.jpg"
    source.write_bytes(b"\xff\xd8\xff\xd9")
    asset = {
        "asset_id": "asset_qin773_media",
        "name": "sample.jpg",
        "canonical_relpath": "sample.jpg",
        "version": 1,
        "scan_version": {
            "size_bytes": 4,
            "mtime_ns": 100,
            "ino": 1,
            "dev": 1,
        },
        "metadata": {"video_segments": [{"start": 0, "end": 1}]},
    }
    monkeypatch.setattr(asset_repo, "_asset_local_video_path", lambda _asset: source)
    monkeypatch.setattr(asset_repo, "readonly_registry_snapshot", lambda: {"assets": {}})
    monkeypatch.setattr(
        asset_repo, "visible_asset_from_snapshot", lambda *_args, **_kwargs: asset
    )
    monkeypatch.setattr(asset_repo, "update_video_segment_descriptions", lambda *a, **k: True)
    monkeypatch.setattr(
        video_descriptions, "_file_version", lambda _p: dict(asset["scan_version"])
    )
    monkeypatch.setattr(video_descriptions, "_image_thumbnail", lambda _p: b"\xff\xd8\xff\xd9")
    monkeypatch.setattr(video_descriptions, "_contact_sheet", lambda *_args: b"\xff\xd8\xff\xd9")
    return asset


def test_video_descriptions_video_and_label_jobs_explicitly_use_background_pool(
    monkeypatch, tmp_path
):
    _configure(monkeypatch)
    asset = _stub_asset_context(monkeypatch, tmp_path)
    pools: list = []

    def spy_complete(_payload, messages, **kwargs):
        pools.append(kwargs.get("pool"))
        if "confidence" in str(messages[0]["content"]):
            return {"reply": json.dumps({"tags": [{"label": "夜景", "confidence": 0.8}]})}
        return {"reply": json.dumps({"summary": "画面", "tags": ["夜景"]})}

    monkeypatch.setattr(chat, "complete_messages", spy_complete)
    image_result = video_descriptions.process_image_asset(
        asset,
        provider_id="provider-a",
        model="server-model",
        prompt="标签",
        checkpoint=lambda: None,
        is_auto=False,
    )
    assert image_result["error_code"] is None
    assert image_result["labels"] == [{"label": "夜景", "confidence": 0.8}]
    video_result = video_descriptions.process_asset(
        asset,
        provider_id="provider-a",
        model="server-model",
        prompt="摘要",
        frame_decoder=lambda *_args: b"\xff\xd8\xff\xd9",
        checkpoint=lambda: None,
        is_auto=False,
    )
    assert video_result["generated"] == 1
    assert pools == ["background", "background"]


def test_video_descriptions_saturated_background_pool_keeps_foreground_free(monkeypatch, tmp_path):
    monkeypatch.setenv(BACKGROUND_ENV, "1")
    _configure(monkeypatch)
    asset = _stub_asset_context(monkeypatch, tmp_path)
    http = _install_blocking_http(monkeypatch)
    holder: list = []

    def hold_background():
        holder.append(
            chat.complete_messages(
                {"provider_id": "provider-a", "model": "server-model"},
                [{"role": "user", "content": "占用后台"}],
                pool="background",
                _allow_derived_timeout=True,
            )
        )

    thread = threading.Thread(target=hold_background)
    thread.start()
    try:
        assert http["wait_for"](1)
        # 后台池（上限 1）已满：process_image_asset 在后台池被拒且不发上游请求，前台池仍空闲。
        label_result = video_descriptions.process_image_asset(
            asset,
            provider_id="provider-a",
            model="server-model",
            prompt="标签",
            checkpoint=lambda: None,
            is_auto=False,
        )
        assert label_result["error_code"] == "VLM_REQUEST_FAILED"
        assert len(http["entered"]) == 1, "后台池已满时不应再发起上游请求"
        assert chat._pool_semaphore(chat.FOREGROUND_POOL).summary()["active_count"] == 0
        # 前台池完全空闲，前台调用不受后台占满影响。
        fg_reply = chat.complete(
            {"message": "前台", "provider_id": "provider-a", "model": "server-model"}
        )
        assert fg_reply["reply"] == "ok"
    finally:
        http["gate"].set()
        thread.join(timeout=10)
    assert len(holder) == 1


def test_open_chat_stream_disconnect_and_close_release_slot_once(monkeypatch):
    _configure(monkeypatch)
    closed = threading.Event()

    class Response:
        status_code = 200
        headers = {"content-type": "text/event-stream"}

        def iter_lines(self):
            yield 'data: {"choices":[{"delta":{"content":"partial"}}]}'
            while not closed.wait(0.02):
                yield 'data: {"choices":[{"delta":{"content":"more"}}]}'

        def close(self):
            closed.set()

    class Client:
        def __init__(self, **_kwargs):
            self.closed = False

        def build_request(self, method, url, *, json, headers):
            return {}

        def send(self, request, *, stream=True):
            return Response()

        def close(self):
            self.closed = True

    monkeypatch.setattr(
        chat,
        "_httpx",
        lambda *_args: SimpleNamespace(Client=Client, Timeout=lambda *_a, **_k: None),
    )
    handle = chat.open_chat_stream(
        {"message": "断连测试", "provider_id": "provider-a", "model": "server-model"},
        agent=True,
    )
    assert chat._pool_semaphore(chat.FOREGROUND_POOL).summary()["active_count"] == 1
    events = handle.events()
    assert next(events)["type"] == "delta"
    # Starlette StreamingResponse 在客户端断开时对同步生成器执行 close()。
    events.close()
    assert closed.is_set(), "断连关闭事件流时应同步关闭上游流"
    assert chat._pool_semaphore(chat.FOREGROUND_POOL).summary()["active_count"] == 0
    handle.close()
    assert chat._pool_semaphore(chat.FOREGROUND_POOL).summary()["active_count"] == 0

    # 显式后台 SSE 流也只释放后台池槽位，绝不误放前台池。
    bg_handle = chat.open_chat_stream(
        {"message": "后台流", "provider_id": "provider-a", "model": "server-model"},
        agent=False,
        pool="background",
    )
    assert chat._pool_semaphore(chat.BACKGROUND_POOL).summary()["active_count"] == 1
    assert chat._pool_semaphore(chat.FOREGROUND_POOL).summary()["active_count"] == 0
    bg_handle.close()
    assert chat._pool_semaphore(chat.BACKGROUND_POOL).summary()["active_count"] == 0


def test_env_limit_applies_between_requests_via_real_route(monkeypatch, client):
    _configure(monkeypatch)
    http = _install_blocking_http(monkeypatch)
    monkeypatch.setenv(FOREGROUND_ENV, "1")
    outcomes = []

    def call(message):
        response = client.post(
            "/api/chat",
            headers=AUTH,
            json={"message": message, "provider_id": "provider-a", "stream": False},
        )
        outcomes.append((response.status_code, response.json()))

    first = threading.Thread(target=call, args=("first",))
    first.start()
    try:
        assert http["wait_for"](1)
        call("second")
        # 第一个请求仍挂在上游，第二个请求应立即 503。
        assert len(outcomes) == 1
        status, body = outcomes[0]
        assert status == 503
        assert body["detail"]["code"] == "CHAT_CAPACITY_EXCEEDED"
        assert body["detail"]["pool"] == "foreground"
        assert body["detail"]["limit"] == 1
        assert body["detail"]["active_count"] == 1
    finally:
        http["gate"].set()
        first.join(timeout=10)
    assert sorted(item[0] for item in outcomes) == [200, 503]
    assert chat._pool_semaphore(chat.FOREGROUND_POOL).summary()["active_count"] == 0


def test_invalid_pool_identifier_rejected_without_request(monkeypatch):
    _configure(monkeypatch)
    http = _install_blocking_http(monkeypatch)
    with pytest.raises(CleanroomException) as caught:
        chat.complete_messages(
            {"provider_id": "provider-a", "model": "server-model"},
            [{"role": "user", "content": "x"}],
            pool="unknown-pool",
        )
    assert caught.value.status_code == 400
    assert caught.value.code == "INVALID_REQUEST"
    assert http["entered"] == []
