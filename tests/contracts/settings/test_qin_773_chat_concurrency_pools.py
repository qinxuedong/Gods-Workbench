"""QIN-773：对话前后台并发分池、占用摘要与取消断连释放测试。"""

from __future__ import annotations

import asyncio
import contextlib
import json
import socket
import struct
import threading
import time
from types import SimpleNamespace

import pytest
import uvicorn
from fastapi.testclient import TestClient

from gw.api.app import create_app
from gw.asset_registry import repository as asset_repo
from gw.asset_registry import video_descriptions
from gw.core.errors import CleanroomException
from gw.settings import chat

AUTH = {"Authorization": "Bearer cleanroom-test", "X-User-Role": "editor"}
SECRET = "qin773-test-only-secret"  # noqa: S105  # 测试用例固定占位凭据或常量，非真实密钥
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
    # 单元层验证直接 close 生成器触发 finally 幂等释放（非路由层 ASGI 断连路径，路由层见下方真实断连用例）。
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



class _SilentAfterFirstUpstream:
    """真实回环 HTTP 上游：流式请求只发首帧 SSE 后无限静默（不 EOF、不发后续块），非流式返回完整 JSON。"""

    def __init__(self) -> None:
        self.stop = threading.Event()
        self.lock = threading.Lock()
        self.open_sockets: set[socket.socket] = set()
        self.peer_closed_times: list[float] = []
        self.stream_started = 0

        outer = self

        from socketserver import BaseRequestHandler, ThreadingTCPServer

        class _TcpHandler(BaseRequestHandler):
            def handle(self) -> None:
                conn = self.request
                with outer.lock:
                    outer.open_sockets.add(conn)
                try:
                    conn.settimeout(5.0)
                    buf = bytearray()
                    while b"\r\n\r\n" not in buf:
                        chunk = conn.recv(4096)
                        if not chunk:
                            return
                        buf.extend(chunk)
                    head, _, rest = bytes(buf).partition(b"\r\n\r\n")
                    content_length = 0
                    for line in head.decode("latin-1").split("\r\n")[1:]:
                        if ":" in line:
                            key, value = line.split(":", 1)
                            if key.strip().lower() == "content-length":
                                content_length = int(value.strip() or "0")
                    body_buf = bytearray(rest)
                    while len(body_buf) < content_length:
                        chunk = conn.recv(4096)
                        if not chunk:
                            break
                        body_buf.extend(chunk)
                    body = (
                        json.loads(bytes(body_buf[:content_length]).decode("utf-8"))
                        if content_length
                        else {}
                    )
                    if body.get("stream"):
                        with outer.lock:
                            outer.stream_started += 1
                        frame = b'data: {"choices":[{"delta":{"content":"first-chunk"}}]}\n\n'
                        packet = (
                            b"HTTP/1.1 200 OK\r\n"
                            b"Content-Type: text/event-stream\r\n"
                            b"Transfer-Encoding: chunked\r\n"
                            b"Connection: keep-alive\r\n\r\n"
                            + f"{len(frame):X}\r\n".encode("ascii")
                            + frame
                            + b"\r\n"
                        )
                        conn.sendall(packet)
                        # 首包后静默：绝不主动 EOF 或补发数据，仅观测后端是否主动关闭上游 socket。
                        conn.settimeout(0.05)
                        peer_closed = False
                        while not outer.stop.is_set():
                            try:
                                data = conn.recv(4096)
                                if not data:
                                    peer_closed = True
                                    break
                            except TimeoutError:
                                continue
                            except OSError:
                                peer_closed = True
                                break
                        if peer_closed:
                            with outer.lock:
                                outer.peer_closed_times.append(time.monotonic())
                    else:
                        body_out = json.dumps(
                            {
                                "choices": [
                                    {"message": {"content": "fifth-ok"}, "finish_reason": "stop"}
                                ],
                                "usage": {"completion_tokens": 3},
                            }
                        ).encode("utf-8")
                        conn.sendall(
                            b"HTTP/1.1 200 OK\r\n"
                            b"Content-Type: application/json\r\n"
                            + f"Content-Length: {len(body_out)}\r\n".encode("ascii")
                            + b"Connection: close\r\n\r\n"
                            + body_out
                        )
                except (OSError, ValueError):
                    pass
                finally:
                    with outer.lock:
                        outer.open_sockets.discard(conn)
                    with contextlib.suppress(OSError):
                        conn.close()

        class _Server(ThreadingTCPServer):
            allow_reuse_address = True
            daemon_threads = True

        self._server = _Server(("127.0.0.1", 0), _TcpHandler)
        self.port = self._server.server_address[1]
        self.base_url = f"http://127.0.0.1:{self.port}/v1"
        self._thread = threading.Thread(target=self._server.serve_forever, daemon=True)
        self._thread.start()

    def close(self) -> None:
        self.stop.set()
        with self.lock:
            sockets = list(self.open_sockets)
            self.open_sockets.clear()
        for conn in sockets:
            with contextlib.suppress(OSError):
                conn.close()
        self._server.shutdown()
        self._server.server_close()
        self._thread.join(timeout=5)


def _fg_active() -> int:
    return chat._pool_semaphore(chat.FOREGROUND_POOL).summary()["active_count"]


def _wait_active_zero(timeout_seconds: float) -> float:
    start = time.monotonic()
    deadline = start + timeout_seconds
    while time.monotonic() < deadline:
        if _fg_active() == 0:
            return time.monotonic() - start
        time.sleep(0.01)
    raise AssertionError(
        f"前台池槽位未在 {timeout_seconds}s 内释放: "
        f"{chat._pool_semaphore(chat.FOREGROUND_POOL).summary()}"
    )


async def _await_active_zero(timeout_seconds: float) -> float:
    start = time.monotonic()
    deadline = start + timeout_seconds
    while time.monotonic() < deadline:
        if _fg_active() == 0:
            return time.monotonic() - start
        await asyncio.sleep(0.01)
    raise AssertionError(
        f"前台池槽位未在 {timeout_seconds}s 内释放: "
        f"{chat._pool_semaphore(chat.FOREGROUND_POOL).summary()}"
    )


def _recv_until(sock: socket.socket, needle: bytes, timeout: float = 5.0) -> bytes:
    sock.settimeout(timeout)
    buf = bytearray()
    while needle not in buf:
        chunk = sock.recv(65536)
        if not chunk:
            raise AssertionError(f"首帧前连接已 EOF: {bytes(buf)!r}")
        buf.extend(chunk)
    return bytes(buf)


def _open_sse_stream(port: int, endpoint: str) -> socket.socket:
    body = json.dumps(
        {
            "message": "QIN-773 真实断连测试",
            "provider_id": "provider-a",
            "model": "server-model",
            "stream": True,
        }
    ).encode("utf-8")
    request = (
        f"POST {endpoint} HTTP/1.1\r\n"
        f"Host: 127.0.0.1:{port}\r\n"
        f"Authorization: {AUTH['Authorization']}\r\n"
        f"X-User-Role: {AUTH['X-User-Role']}\r\n"
        "Content-Type: application/json\r\n"
        f"Content-Length: {len(body)}\r\n"
        "Connection: keep-alive\r\n\r\n"
    ).encode("latin-1") + body
    sock = socket.create_connection(("127.0.0.1", port), timeout=5.0)
    try:
        sock.sendall(request)
        head = _recv_until(sock, b"first-chunk")
        assert b" 200 " in head.split(b"\r\n", 1)[0], f"流式请求非 200: {head[:200]!r}"
        return sock
    except BaseException:
        sock.close()
        raise


def _close_client_socket(sock: socket.socket, mode: str) -> None:
    try:
        if mode == "rst":
            sock.setsockopt(socket.SOL_SOCKET, socket.SO_LINGER, struct.pack("ii", 1, 0))
        else:
            sock.shutdown(socket.SHUT_RDWR)
    finally:
        sock.close()


def _post_sync(port: int, path: str, payload: dict) -> tuple[int, dict]:
    body = json.dumps(payload).encode("utf-8")
    request = (
        f"POST {path} HTTP/1.1\r\n"
        f"Host: 127.0.0.1:{port}\r\n"
        f"Authorization: {AUTH['Authorization']}\r\n"
        f"X-User-Role: {AUTH['X-User-Role']}\r\n"
        "Content-Type: application/json\r\n"
        f"Content-Length: {len(body)}\r\n"
        "Connection: close\r\n\r\n"
    ).encode("latin-1") + body
    with socket.create_connection(("127.0.0.1", port), timeout=10.0) as sock:
        sock.sendall(request)
        sock.settimeout(10.0)
        chunks = []
        while True:
            data = sock.recv(65536)
            if not data:
                break
            chunks.append(data)
    raw_response = b"".join(chunks)
    head, _, body_bytes = raw_response.partition(b"\r\n\r\n")
    status_code = int(head.split(b"\r\n", 1)[0].split(b" ")[1])
    return status_code, json.loads(body_bytes.decode("utf-8"))


@pytest.fixture()
def real_disconnect_servers(tmp_path, monkeypatch):
    monkeypatch.setenv("GW_RUNTIME_MODE", "test")
    monkeypatch.setenv("GW_AUTH_MODE", "local")
    monkeypatch.setenv("GW_DATA_DIR", str(tmp_path / "data"))
    monkeypatch.setenv("GW_LOCAL_AUTH_DB", str(tmp_path / "auth" / "auth.sqlite3"))
    monkeypatch.setenv("GW_VIDEO_DATA_DIR", str(tmp_path / "video"))
    _configure(monkeypatch)
    upstream = _SilentAfterFirstUpstream()
    monkeypatch.setenv(
        "GW_PROVIDER_RUNTIME_JSON",
        json.dumps(
            {
                "provider-a": {
                    "base_url": upstream.base_url,
                    "api_key_env": "GW_TEST_CHAT_SECRET",
                    "model": "server-model",
                }
            }
        ),
    )
    app = create_app()
    sock = socket.socket(socket.AF_INET, socket.SOCK_STREAM)
    sock.setsockopt(socket.SOL_SOCKET, socket.SO_REUSEADDR, 1)
    sock.bind(("127.0.0.1", 0))
    sock.listen(128)
    sock.set_inheritable(True)
    port = sock.getsockname()[1]
    config = uvicorn.Config(
        app,
        host="127.0.0.1",
        port=port,
        log_level="error",
        access_log=False,
        loop="asyncio",
        http="h11",
    )
    server = uvicorn.Server(config)
    thread = threading.Thread(target=server.run, kwargs={"sockets": [sock]}, daemon=True)
    thread.start()
    deadline = time.monotonic() + 10.0
    while not server.started and time.monotonic() < deadline:
        if not thread.is_alive():
            upstream.close()
            raise AssertionError("真实 uvicorn 线程启动失败退出")
        time.sleep(0.02)
    if not server.started:
        server.should_exit = True
        server.force_exit = True
        thread.join(timeout=5)
        upstream.close()
        raise AssertionError("真实 uvicorn 在 10s 内未启动完成")
    try:
        yield {"app": app, "port": port, "upstream": upstream}
    finally:
        upstream.close()
        server.should_exit = True
        thread.join(timeout=8)
        if thread.is_alive():
            server.force_exit = True
            thread.join(timeout=5)
        with contextlib.suppress(OSError):
            sock.close()


@pytest.mark.parametrize("endpoint", ["/api/chat/agent", "/api/chat"])
@pytest.mark.parametrize("close_mode", ["fin", "rst"])
def test_real_uvicorn_tcp_disconnect_fin_rst_release_slot_and_upstream(
    real_disconnect_servers, endpoint, close_mode
):
    """原始 TCP 客户端收到首帧后 FIN/RST 断开：从不手动 close 生成器，≤2s 内槽位与上游 socket 均释放。"""
    port = real_disconnect_servers["port"]
    upstream = real_disconnect_servers["upstream"]
    assert chat._pool_semaphore(chat.FOREGROUND_POOL).summary()["limit"] == 4
    assert _fg_active() == 0

    sock = _open_sse_stream(port, endpoint)
    assert _fg_active() == 1
    t0 = time.monotonic()
    _close_client_socket(sock, close_mode)

    released_in = _wait_active_zero(2.0)
    assert released_in < 2.0
    deadline = t0 + 2.0
    while not upstream.peer_closed_times and time.monotonic() < deadline:
        time.sleep(0.01)
    assert upstream.peer_closed_times, "断连后后端未主动关闭上游 TCP 连接"
    assert min(upstream.peer_closed_times) - t0 < 2.0


@pytest.mark.parametrize("endpoint", ["/api/chat/agent", "/api/chat"])
def test_real_uvicorn_four_disconnects_then_fifth_foreground_not_503(
    real_disconnect_servers, endpoint
):
    """连续 4 次真实断连（FIN/RST 交替）后第 5 个前台非流式请求返回 200 而非 503。"""
    port = real_disconnect_servers["port"]
    assert _fg_active() == 0
    release_ms = []
    for mode in ("fin", "rst", "fin", "rst"):
        sock = _open_sse_stream(port, endpoint)
        assert _fg_active() == 1
        _close_client_socket(sock, mode)
        release_ms.append(round(_wait_active_zero(2.0) * 1000, 1))

    assert max(release_ms) < 2000, f"断连释放耗时超标(ms): {release_ms}"
    status_code, body = _post_sync(
        port,
        "/api/chat",
        {
            "message": "第 5 次前台请求不应 503",
            "provider_id": "provider-a",
            "model": "server-model",
            "stream": False,
        },
    )
    assert status_code == 200, f"第 5 个前台请求被拒绝: {status_code} {body}"
    assert body.get("reply") == "fifth-ok", f"非流式响应异常: {body}"
    assert _fg_active() == 0


def _asgi_http_scope(port: int, endpoint: str) -> tuple[dict, bytes]:
    body = json.dumps(
        {
            "message": "ASGI 断连与取消测试",
            "provider_id": "provider-a",
            "model": "server-model",
            "stream": True,
        }
    ).encode("utf-8")
    scope = {
        "type": "http",
        "asgi": {"version": "3.0", "spec_version": "2.3"},
        "http_version": "1.1",
        "method": "POST",
        "scheme": "http",
        "path": endpoint,
        "raw_path": endpoint.encode("ascii"),
        "query_string": b"",
        "root_path": "",
        "headers": [
            (b"host", f"127.0.0.1:{port}".encode("ascii")),
            (b"authorization", AUTH["Authorization"].encode("latin-1")),
            (b"x-user-role", AUTH["X-User-Role"].encode("latin-1")),
            (b"content-type", b"application/json"),
            (b"content-length", str(len(body)).encode("ascii")),
        ],
        "client": ("127.0.0.1", port),
        "server": ("127.0.0.1", port),
    }
    return scope, body


def test_asgi_http_disconnect_releases_slot_without_manual_generator_close(real_disconnect_servers):
    """向真实 FastAPI 路由的 ASGI receive 投递 http.disconnect：路由立即主动关闭句柄并释放槽位。"""
    app = real_disconnect_servers["app"]
    port = real_disconnect_servers["port"]
    upstream = real_disconnect_servers["upstream"]
    assert _fg_active() == 0

    async def scenario() -> None:
        async with app.router.lifespan_context(app):
            scope, body = _asgi_http_scope(port, "/api/chat/agent")
            inbox: asyncio.Queue[dict] = asyncio.Queue()
            inbox.put_nowait({"type": "http.request", "body": body, "more_body": False})

            async def receive():
                return await inbox.get()

            first_frame = asyncio.Event()
            done_frame = asyncio.Event()

            async def send(message):
                if message.get("type") == "http.response.body":
                    chunk = message.get("body", b"")
                    if b"first-chunk" in chunk:
                        first_frame.set()
                    if b"[DONE]" in chunk:
                        done_frame.set()

            task = asyncio.create_task(app(scope, receive, send))
            try:
                await asyncio.wait_for(first_frame.wait(), timeout=5.0)
                assert not done_frame.is_set(), "上游未发 EOF 前不应已结束流"
                assert _fg_active() == 1
                await inbox.put({"type": "http.disconnect"})
                released_in = await _await_active_zero(2.0)
                assert released_in < 2.0
                await asyncio.wait_for(task, timeout=3.0)
            finally:
                if not task.done():
                    task.cancel()
                    with contextlib.suppress(BaseException):
                        await task

    asyncio.run(scenario())
    deadline = time.monotonic() + 2.0
    while not upstream.peer_closed_times and time.monotonic() < deadline:
        time.sleep(0.01)
    assert upstream.peer_closed_times, "ASGI http.disconnect 后上游 TCP socket 未关闭"
    assert _fg_active() == 0


def test_stream_task_cancellation_releases_slot_without_manual_generator_close(real_disconnect_servers):
    """流任务被外层取消（CancelledError，如 BaseHTTPMiddleware 取消）也立即释放槽位与上游连接。"""
    app = real_disconnect_servers["app"]
    port = real_disconnect_servers["port"]
    upstream = real_disconnect_servers["upstream"]
    assert _fg_active() == 0

    async def scenario() -> None:
        async with app.router.lifespan_context(app):
            scope, body = _asgi_http_scope(port, "/api/chat")
            inbox: asyncio.Queue[dict] = asyncio.Queue()
            inbox.put_nowait({"type": "http.request", "body": body, "more_body": False})

            async def receive():
                try:
                    return inbox.get_nowait()
                except asyncio.QueueEmpty:
                    await asyncio.sleep(3600)
                    return {"type": "http.disconnect"}

            first_frame = asyncio.Event()

            async def send(message):
                if message.get("type") == "http.response.body" and b"first-chunk" in message.get(
                    "body", b""
                ):
                    first_frame.set()

            task = asyncio.create_task(app(scope, receive, send))
            try:
                await asyncio.wait_for(first_frame.wait(), timeout=5.0)
                assert _fg_active() == 1
                t0 = time.monotonic()
                task.cancel()
                with contextlib.suppress(asyncio.CancelledError):
                    await asyncio.wait_for(task, timeout=2.0)
                elapsed = time.monotonic() - t0
                assert task.done() and elapsed < 2.0
                assert _fg_active() == 0
            finally:
                if not task.done():
                    task.cancel()
                    with contextlib.suppress(BaseException):
                        await task

    asyncio.run(scenario())
    assert _fg_active() == 0
    deadline = time.monotonic() + 2.0
    while not upstream.peer_closed_times and time.monotonic() < deadline:
        time.sleep(0.01)
    assert upstream.peer_closed_times, "流任务取消后上游 TCP socket 未关闭"
