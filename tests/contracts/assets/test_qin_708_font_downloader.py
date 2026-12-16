# -*- coding: utf-8 -*-
# Copyright 2026 qinxuedong (Gods-Workbench Authors)
# SPDX-License-Identifier: FSL-1.1-Apache-2.0
#
# QIN-708：字体下载器多源回退、超时、SHA-256 校验、单飞与缓存配额契约。

from __future__ import annotations

import hashlib
import http.server
import threading
import time
from pathlib import Path
from typing import Any, Dict, List

import pytest

from gw.core.errors import CleanroomException
from gw.fonts import cache as font_cache
from gw.fonts import downloader as font_downloader

PAYLOAD = b"OTTO" + b"8" * 120
SHA256 = hashlib.sha256(PAYLOAD).hexdigest()


class _Handler(http.server.BaseHTTPRequestHandler):
    hits: Dict[str, int] = {}

    def do_GET(self) -> None:  # noqa: N802 - BaseHTTPRequestHandler 约定
        path = self.path.split("?", 1)[0]
        _Handler.hits[path] = _Handler.hits.get(path, 0) + 1
        if path.startswith("/fail"):
            self.send_response(500)
            self.end_headers()
            return
        if path.startswith("/slow"):
            time.sleep(1.2)
            self._send(PAYLOAD)
            return
        if path.startswith("/drip"):
            self.send_response(200)
            self.send_header("Content-Length", str(len(PAYLOAD)))
            self.end_headers()
            for offset in range(0, len(PAYLOAD), 32):
                self.wfile.write(PAYLOAD[offset:offset + 32])
                self.wfile.flush()
                time.sleep(0.8)
            return
        if path.startswith("/badsha"):
            self._send(b"OTTO" + b"9" * 120)
            return
        if path.startswith("/short"):
            self._send(PAYLOAD[:10])
            return
        self._send(PAYLOAD)

    def _send(self, body: bytes) -> None:
        self.send_response(200)
        self.send_header("Content-Length", str(len(body)))
        self.end_headers()
        self.wfile.write(body)

    def log_message(self, *args: Any) -> None:
        return


@pytest.fixture()
def server() -> str:
    _Handler.hits = {}
    httpd = http.server.ThreadingHTTPServer(("127.0.0.1", 0), _Handler)
    thread = threading.Thread(target=httpd.serve_forever, daemon=True)
    thread.start()
    try:
        yield f"http://127.0.0.1:{httpd.server_port}"
    finally:
        httpd.shutdown()
        httpd.server_close()


def _runtime(tmp_path: Path, monkeypatch: pytest.MonkeyPatch, bases: List[str]) -> Dict[str, Path]:
    data = tmp_path / "data"
    data.mkdir()
    monkeypatch.setenv("GW_RUNTIME_MODE", "test")
    monkeypatch.setenv("GW_DATA_DIR", str(data))
    monkeypatch.setenv("GW_DISABLE_AGENT_INTEGRATION", "1")
    monkeypatch.setenv("GW_FONT_SOURCE_BASES", ",".join(bases))
    font_downloader.reset_runtime_state()
    return {"data": data}


def test_default_timeouts_and_env_override(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.delenv("GW_FONT_CONNECT_TIMEOUT", raising=False)
    monkeypatch.delenv("GW_FONT_READ_TIMEOUT", raising=False)
    monkeypatch.delenv("GW_FONT_TOTAL_TIMEOUT", raising=False)
    assert font_downloader.connect_timeout() == 5.0
    assert font_downloader.read_timeout() == 20.0
    assert font_downloader.total_timeout() == 30.0
    monkeypatch.setenv("GW_FONT_CONNECT_TIMEOUT", "0.5")
    monkeypatch.setenv("GW_FONT_READ_TIMEOUT", "0.4")
    monkeypatch.setenv("GW_FONT_TOTAL_TIMEOUT", "0.9")
    assert font_downloader.read_timeout() == 0.4
    assert font_downloader.total_timeout() == 0.9


def test_fallback_and_integrity(tmp_path: Path, monkeypatch: pytest.MonkeyPatch, server: str) -> None:
    runtime = _runtime(tmp_path, monkeypatch, [f"{server}/fail", f"{server}/ok"])
    dest = runtime["data"] / "preview"
    result = font_downloader.download_verified(
        path_in_repo="ofl/Alpha/Alpha.ttf",
        bases={},
        expected_sha256=SHA256,
        expected_size=len(PAYLOAD),
        fmt="ttf",
        dest_dir=dest,
    )
    assert result.read_bytes() == PAYLOAD
    assert result.name == f"{SHA256}.ttf"
    assert _Handler.hits.get("/ok/ofl/Alpha/Alpha.ttf") == 1

    monkeypatch.setenv("GW_FONT_SOURCE_BASES", f"{server}/badsha")
    font_downloader.reset_runtime_state()
    with pytest.raises(CleanroomException) as error:
        font_downloader.download_verified(
            path_in_repo="ofl/Beta/Beta.ttf",
            bases={},
            expected_sha256=SHA256,
            expected_size=len(PAYLOAD),
            fmt="ttf",
            dest_dir=runtime["data"] / "preview-bad",
        )
    assert error.value.code == "FONT_INTEGRITY_MISMATCH"
    assert not (dest / f"{SHA256}.ttf.part").exists()


def test_size_mismatch_and_offline(tmp_path: Path, monkeypatch: pytest.MonkeyPatch, server: str) -> None:
    runtime = _runtime(tmp_path, monkeypatch, [f"{server}/short"])
    with pytest.raises(CleanroomException) as error:
        font_downloader.download_verified(
            path_in_repo="ofl/Gamma/Gamma.ttf",
            bases={},
            expected_sha256=SHA256,
            expected_size=len(PAYLOAD),
            fmt="ttf",
            dest_dir=runtime["data"] / "preview",
        )
    assert error.value.code == "FONT_SIZE_MISMATCH"

    monkeypatch.setenv("GW_FONT_SOURCE_BASES", "http://127.0.0.1:9/offline")
    font_downloader.reset_runtime_state()
    with pytest.raises(CleanroomException) as offline:
        font_downloader.download_verified(
            path_in_repo="ofl/Delta/Delta.ttf",
            bases={},
            expected_sha256=SHA256,
            expected_size=len(PAYLOAD),
            fmt="ttf",
            dest_dir=runtime["data"] / "preview",
        )
    assert offline.value.code == "FONT_OFFLINE"
    assert font_downloader.is_offline() is True


def test_read_timeout_falls_back_and_total_timeout(tmp_path: Path, monkeypatch: pytest.MonkeyPatch, server: str) -> None:
    runtime = _runtime(tmp_path, monkeypatch, [f"{server}/slow", f"{server}/ok"])
    monkeypatch.setenv("GW_FONT_READ_TIMEOUT", "0.3")
    monkeypatch.setenv("GW_FONT_TOTAL_TIMEOUT", "3")
    result = font_downloader.download_verified(
        path_in_repo="ofl/Epsilon/Epsilon.ttf",
        bases={},
        expected_sha256=SHA256,
        expected_size=len(PAYLOAD),
        fmt="ttf",
        dest_dir=runtime["data"] / "preview",
    )
    assert result.read_bytes() == PAYLOAD

    font_downloader.reset_runtime_state()
    monkeypatch.setenv("GW_FONT_SOURCE_BASES", f"{server}/drip")
    monkeypatch.setenv("GW_FONT_READ_TIMEOUT", "1")
    monkeypatch.setenv("GW_FONT_TOTAL_TIMEOUT", "1.2")
    with pytest.raises(CleanroomException) as error:
        font_downloader.download_verified(
            path_in_repo="ofl/Zeta/Zeta.ttf",
            bases={},
            expected_sha256=SHA256,
            expected_size=len(PAYLOAD),
            fmt="ttf",
            dest_dir=runtime["data"] / "preview2",
        )
    assert error.value.code == "FONT_UPSTREAM_TIMEOUT"


def test_single_flight_deduplicates_concurrent_downloads(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch, server: str
) -> None:
    runtime = _runtime(tmp_path, monkeypatch, [f"{server}/ok"])
    dest = runtime["data"] / "preview"
    results: List[Any] = []
    errors: List[Any] = []

    def worker() -> None:
        try:
            results.append(
                font_downloader.download_verified(
                    path_in_repo="ofl/Eta/Eta.ttf",
                    bases={},
                    expected_sha256=SHA256,
                    expected_size=len(PAYLOAD),
                    fmt="ttf",
                    dest_dir=dest,
                )
            )
        except Exception as exc:  # noqa: BLE001 - 测试收集异常
            errors.append(exc)

    threads = [threading.Thread(target=worker) for _ in range(4)]
    for thread in threads:
        thread.start()
    for thread in threads:
        thread.join(timeout=15)
    assert not errors
    assert len(results) == 4
    assert _Handler.hits.get("/ok/ofl/Eta/Eta.ttf") == 1


def test_cache_quota_and_part_cleanup(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    runtime = _runtime(tmp_path, monkeypatch, [])
    monkeypatch.setenv("GW_DATA_DIR", str(runtime["data"]))
    first = font_cache.store(b"a" * 64, "a" * 64, "ttf", 1024 * 1024)
    second = font_cache.store(b"b" * 64, "b" * 64, "ttf", 1024 * 1024)
    assert first.is_file() and second.is_file()
    assert font_cache.stats()["files"] == 2
    font_cache.store(b"c" * 64, "c" * 64, "ttf", 100)
    remaining = {path.name for path in font_cache.preview_dir().iterdir() if path.is_file()}
    assert remaining == {f"{'c' * 64}.ttf"}, "超过配额必须按 mtime LRU 淘汰旧文件"
    leftover = font_cache.preview_dir() / "deadbeef.part"
    leftover.write_bytes(b"partial")
    assert font_cache.cleanup_partials() >= 1
    assert not leftover.exists()


def test_connect_timeout_governs_connection_phase(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch, server: str
) -> None:
    """连接超时必须真的作用在建连/首包阶段：慢首包按连接超时失败并回退下一源。"""
    runtime = _runtime(tmp_path, monkeypatch, [f"{server}/slow", f"{server}/ok"])
    monkeypatch.setenv("GW_FONT_CONNECT_TIMEOUT", "0.3")
    monkeypatch.setenv("GW_FONT_READ_TIMEOUT", "3")
    monkeypatch.setenv("GW_FONT_TOTAL_TIMEOUT", "6")
    result = font_downloader.download_verified(
        path_in_repo="ofl/Iota/Iota.ttf",
        bases={},
        expected_sha256=SHA256,
        expected_size=len(PAYLOAD),
        fmt="ttf",
        dest_dir=runtime["data"] / "preview",
    )
    assert result.read_bytes() == PAYLOAD
    assert _Handler.hits.get("/slow/ofl/Iota/Iota.ttf") == 1
    assert _Handler.hits.get("/ok/ofl/Iota/Iota.ttf") == 1


class _FakeSock:
    def __init__(self) -> None:
        self.timeouts: List[float] = []

    def settimeout(self, value: float) -> None:
        self.timeouts.append(value)


class _FakeResponse:
    def __init__(self, body: bytes) -> None:
        self.headers = {"content-length": str(len(body))}
        self._body = body
        self._offset = 0
        self.sock = _FakeSock()
        self.fp = type("_Fp", (), {})()
        self.fp.raw = type("_Raw", (), {"_sock": self.sock})()

    def read(self, size: int) -> bytes:
        chunk = self._body[self._offset:self._offset + size]
        self._offset += len(chunk)
        return chunk

    def close(self) -> None:
        return


def test_read_timeout_switches_after_connection(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    runtime = _runtime(tmp_path, monkeypatch, ["http://127.0.0.1:9/ok"])
    monkeypatch.setenv("GW_FONT_CONNECT_TIMEOUT", "0.7")
    monkeypatch.setenv("GW_FONT_READ_TIMEOUT", "2.5")
    response = _FakeResponse(PAYLOAD)
    captured: Dict[str, Any] = {}

    class _Opener:
        def open(self, request, timeout=None):  # noqa: ANN001 - 伪造 opener
            captured["timeout"] = timeout
            return response

    monkeypatch.setattr(font_downloader, "_opener", lambda proxy: _Opener())
    result = font_downloader.download_verified(
        path_in_repo="ofl/Kappa/Kappa.ttf",
        bases={},
        expected_sha256=SHA256,
        expected_size=len(PAYLOAD),
        fmt="ttf",
        dest_dir=runtime["data"] / "preview",
    )
    assert result.read_bytes() == PAYLOAD
    assert captured["timeout"] == 0.7, "建连阶段必须使用 connect_timeout"
    assert response.sock.timeouts == [2.5], "建连成功后套接字必须切到 read_timeout"


def test_cache_admit_rejects_oversized_and_evicts_others_first(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    runtime = _runtime(tmp_path, monkeypatch, [])
    kept = font_cache.store(b"k" * 32, "k" * 64, "ttf", 1024)
    staging = tmp_path / "staging"
    staging.mkdir()
    oversized = staging / "huge.ttf"
    oversized.write_bytes(b"h" * 2048)
    with pytest.raises(CleanroomException) as error:
        font_cache.admit(oversized, "h" * 64, "ttf", 1024)
    assert error.value.status_code == 507
    assert error.value.code == "FONT_DISK_SPACE"
    assert kept.is_file(), "新文件超配额时不得淘汰既有缓存"
    assert not oversized.exists(), "超配额暂存文件必须清理"

    font_cache.store(b"a" * 40, "a" * 64, "ttf", 4096)
    font_cache.store(b"b" * 40, "b" * 64, "ttf", 4096)
    incoming = staging / "incoming.ttf"
    incoming.write_bytes(b"n" * 60)
    admitted = font_cache.admit(incoming, "n" * 64, "ttf", 100)
    assert admitted.is_file() and admitted.read_bytes() == b"n" * 60
    assert font_cache.total_bytes() <= 100, "先淘汰他人再原子移入，总量不得超配额"


def test_test_mode_never_hits_real_network(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    runtime = _runtime(tmp_path, monkeypatch, [])
    monkeypatch.delenv("GW_FONT_SOURCE_BASES", raising=False)
    with pytest.raises(CleanroomException) as error:
        font_downloader.download_verified(
            path_in_repo="ofl/Theta/Theta.ttf",
            bases={"jsdelivr": "https://cdn.jsdelivr.net/gh/google/fonts@main"},
            expected_sha256=SHA256,
            expected_size=len(PAYLOAD),
            fmt="ttf",
            dest_dir=runtime["data"] / "preview",
        )
    assert error.value.code == "FONT_OFFLINE"
