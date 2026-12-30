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

"""QIN-812 (#1178): 通用 HTTP API 图片生成服务端代理契约、安全边界与半写入清理测试。"""

from __future__ import annotations

import base64
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path
from typing import Any

import httpx
import pytest
from fastapi.testclient import TestClient

from gw.api import routes_ai
from gw.api.app import create_app
from gw.asset_registry import repository as asset_repo
from gw.core import storage
from gw.media import repository as media_repo
from gw.settings import probes

OWNER_A_HEADERS = {"Authorization": "Bearer qin812-owner-a", "X-User-Role": "editor"}
OWNER_B_HEADERS = {"Authorization": "Bearer qin812-owner-b", "X-User-Role": "editor"}
VIEWER_HEADERS = {"Authorization": "Bearer qin812-viewer", "X-User-Role": "viewer"}
ADMIN_HEADERS = {"Authorization": "Bearer qin812-admin", "X-User-Role": "admin"}

# 合法 1x1 PNG 字节
PNG_1X1 = base64.b64decode(
    "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+X2dIAAAAASUVORK5CYII="
)
SECRET_API_KEY = "sk-qin812-super-secret-vault-key-9988"  # noqa: S105  # 测试用例固定占位凭据或常量，非真实密钥


def _setup_env(monkeypatch: pytest.MonkeyPatch, tmp_path: Path) -> tuple[Path, Path]:
    data_root = tmp_path / "data_root"
    projects_root = tmp_path / "projects_root"
    shared_pool = tmp_path / "shared_pool"
    for folder in (data_root, projects_root, shared_pool):
        folder.mkdir(parents=True, exist_ok=True)
    monkeypatch.setenv(storage.DATA_DIR_ENV, str(data_root))
    monkeypatch.setenv("GW_ALLOWED_ROOTS", str(shared_pool))
    monkeypatch.setenv("GW_RUNTIME_MODE", "test")
    storage.save("storage_settings", {"revision": 1, "projects_root": str(projects_root)})
    return data_root, projects_root


def _create_project(client: TestClient, name: str, headers: dict[str, str]) -> str:
    resp = client.post(
        "/api/asset-registry/projects",
        json={"name": name, "project_type": "film"},
        headers=headers,
    )
    assert resp.status_code in (200, 201), resp.text
    payload = resp.json()
    project = payload.get("project") or payload
    return str(project["project_id"])


def _save_providers(client: TestClient, providers: list[dict[str, Any]]) -> None:
    cur = client.get("/api/providers", headers=ADMIN_HEADERS)
    assert cur.status_code == 200, cur.text
    rev = int(cur.json().get("revision") or 1)
    put = client.put(
        f"/api/providers?expected_version={rev}",
        json={"providers": providers},
        headers=ADMIN_HEADERS,
    )
    assert put.status_code == 200, put.text


class _FakeStreamResponse:
    def __init__(self, status_code: int, content: bytes = b"", headers: dict[str, str] | None = None):
        self.status_code = status_code
        self._content = content
        self.headers = headers or {}

    def __enter__(self):
        return self

    def __exit__(self, exc_type, exc, tb):
        return False

    def iter_bytes(self, chunk_size: int = 65536):
        if self._content:
            yield self._content


class _FakePostResponse:
    def __init__(self, status_code: int, json_body: Any = None, text: str = ""):
        self.status_code = status_code
        self._json_body = json_body
        self.text = text

    def json(self):
        if isinstance(self._json_body, Exception):
            raise self._json_body
        return self._json_body


def _patch_public_dns(monkeypatch: pytest.MonkeyPatch, ip: str = "93.184.216.34") -> None:
    def _fake_getaddrinfo(host: str, port: Any, *args: Any, **kwargs: Any):
        if host in ("169.254.169.254", "10.0.0.1", "192.168.1.9"):
            return [(2, 1, 6, "", (host, int(port or 80)))]
        return [(2, 1, 6, "", (ip, int(port or 443)))]

    monkeypatch.setattr(probes.socket, "getaddrinfo", _fake_getaddrinfo)
    monkeypatch.setattr(media_repo.socket, "getaddrinfo", _fake_getaddrinfo)


def test_auth_project_write_permission_and_extra_forbid(
    monkeypatch: pytest.MonkeyPatch, tmp_path: Path
) -> None:
    _setup_env(monkeypatch, tmp_path)
    client = TestClient(create_app())
    project_id = _create_project(client, "权限校验项目", OWNER_A_HEADERS)

    # 未认证 -> 401
    unauth = client.post(
        "/api/ai/images/generate",
        json={
            "provider_id": "openai-img",
            "model": "gpt-image-1",
            "prompt": "赛博霓虹角色",
            "project_id": project_id,
        },
    )
    assert unauth.status_code == 401

    # 只读角色 -> 403
    viewer = client.post(
        "/api/ai/images/generate",
        json={
            "provider_id": "openai-img",
            "model": "gpt-image-1",
            "prompt": "赛博霓虹角色",
            "project_id": project_id,
        },
        headers=VIEWER_HEADERS,
    )
    assert viewer.status_code == 403

    # 非项目所有者访问私有项目 -> 404（仓库既有防枚举口径）
    other_user = client.post(
        "/api/ai/images/generate",
        json={
            "provider_id": "openai-img",
            "model": "gpt-image-1",
            "prompt": "赛博霓虹角色",
            "project_id": project_id,
        },
        headers=OWNER_B_HEADERS,
    )
    assert other_user.status_code in (403, 404)

    # extra="forbid" 拒绝未知字段（含企图客户端直传 api_key）
    extra_resp = client.post(
        "/api/ai/images/generate",
        json={
            "provider_id": "openai-img",
            "model": "gpt-image-1",
            "prompt": "赛博霓虹角色",
            "project_id": project_id,
            "api_key": "sk-client-forged",
        },
        headers=OWNER_A_HEADERS,
    )
    assert extra_resp.status_code in (400, 422)

    # 缺少 project_id -> 400 / 422
    no_proj = client.post(
        "/api/ai/images/generate",
        json={
            "provider_id": "openai-img",
            "model": "gpt-image-1",
            "prompt": "赛博霓虹角色",
        },
        headers=OWNER_A_HEADERS,
    )
    assert no_proj.status_code in (400, 422)


def test_zero_credentials_b64_json_persist_and_cold_read(
    monkeypatch: pytest.MonkeyPatch, tmp_path: Path
) -> None:
    _setup_env(monkeypatch, tmp_path)
    _patch_public_dns(monkeypatch)
    client = TestClient(create_app())
    project_id = _create_project(client, "通用生图项目", OWNER_A_HEADERS)

    _save_providers(
        client,
        [
            {
                "id": "openai-img",
                "name": "OpenAI 图片平台",
                "base_url": "https://api.example.com",
                "protocol": "openai",
                "enabled": True,
                "image_models": ["gpt-image-1"],
                "image_request_mode": "openai",
                "image_generation_endpoint": "/v1/custom/images",
                "api_key": SECRET_API_KEY,
            }
        ],
    )

    captured: dict[str, Any] = {}

    class _MockClient:
        def __init__(self, **kwargs: Any):
            captured["client_kwargs"] = kwargs

        def __enter__(self):
            return self

        def __exit__(self, exc_type, exc, tb):
            return False

        def post(self, url: str, *, json: dict[str, Any], headers: dict[str, str]):
            captured["url"] = url
            captured["json"] = json
            captured["headers"] = headers
            return _FakePostResponse(
                200,
                {"data": [{"b64_json": base64.b64encode(PNG_1X1).decode("ascii")}]},
            )

    monkeypatch.setattr(httpx, "Client", _MockClient)

    resp = client.post(
        "/api/ai/images/generate",
        json={
            "provider_id": "openai-img",
            "model": "gpt-image-1",
            "prompt": "冷峻青年角色全身设定",
            "project_id": project_id,
            "aspect_ratio": "16:9",
            "name": "林浩定妆照",
        },
        headers=OWNER_A_HEADERS,
    )
    assert resp.status_code == 200, resp.text
    assert "no-store" in resp.headers.get("cache-control", "")
    assert SECRET_API_KEY not in resp.text

    body = resp.json()
    assert body["data_status"] == "ok"
    assert body["project_id"] == project_id
    assert body["bucket"] == "02_references"
    assert body["content_type"] == "image/png"
    assert body["bytes"] == len(PNG_1X1)
    assert body["asset_id"]
    assert body["preview_url"] == f"/api/asset-registry/assets/{body['asset_id']}/media"

    # 验证服务端安全保管库代发请求头与 URL 拼接（/v1 去重）与禁用重定向
    assert captured["url"] == "https://api.example.com/v1/custom/images"
    assert captured["headers"]["Authorization"] == f"Bearer {SECRET_API_KEY}"
    assert captured["json"]["size"] == "1344x768"
    assert captured["client_kwargs"]["follow_redirects"] is False
    assert captured["client_kwargs"]["trust_env"] is False

    # 冷读验证：重新实例化应用，从磁盘读取资产媒体字节一致
    cold_client = TestClient(create_app())
    media_resp = cold_client.get(body["preview_url"], headers=OWNER_A_HEADERS)
    assert media_resp.status_code == 200
    assert media_resp.content == PNG_1X1


def test_url_result_ssrf_redirect_blocked_and_valid_url_persisted(
    monkeypatch: pytest.MonkeyPatch, tmp_path: Path
) -> None:
    _setup_env(monkeypatch, tmp_path)
    _patch_public_dns(monkeypatch)
    client = TestClient(create_app())
    project_id = _create_project(client, "URL抓图测试项目", OWNER_A_HEADERS)

    _save_providers(
        client,
        [
            {
                "id": "apimart-img",
                "name": "APIMart 图片平台",
                "base_url": "https://apimart.example.com/v1",
                "protocol": "apimart",
                "enabled": True,
                "image_models": ["flux-pro"],
                "image_request_mode": "newapi-sync-image",
                "api_key": SECRET_API_KEY,
            }
        ],
    )

    state = {"remote_url": "http://169.254.169.254/latest/meta-data", "get_status": 200}

    class _MockClient:
        def __init__(self, **kwargs: Any):
            assert kwargs.get("follow_redirects") is False
            assert kwargs.get("trust_env") is False

        def __enter__(self):
            return self

        def __exit__(self, exc_type, exc, tb):
            return False

        def post(self, url: str, *, json: dict[str, Any], headers: dict[str, str]):
            return _FakePostResponse(200, {"data": [{"url": state["remote_url"]}]})

        def stream(self, method: str, url: str, *, headers: dict[str, str]):
            return _FakeStreamResponse(
                state["get_status"],
                PNG_1X1 if state["get_status"] == 200 else b"",
                {"content-type": "image/png"},
            )

    monkeypatch.setattr(httpx, "Client", _MockClient)

    # 1. SSRF 拦截云元数据地址 -> 403 SSRF_BLOCKED
    ssrf_resp = client.post(
        "/api/ai/images/generate",
        json={
            "provider_id": "apimart-img",
            "model": "flux-pro",
            "prompt": "测试 SSRF",
            "project_id": project_id,
        },
        headers=OWNER_A_HEADERS,
    )
    assert ssrf_resp.status_code == 403
    assert ssrf_resp.json()["detail"]["code"] == "SSRF_BLOCKED"

    # 2. 禁止跟随 302 重定向 -> 502 UPSTREAM_INVALID_IMAGE
    state["remote_url"] = "https://cdn.example.com/redirect.png"
    state["get_status"] = 302
    redir_resp = client.post(
        "/api/ai/images/generate",
        json={
            "provider_id": "apimart-img",
            "model": "flux-pro",
            "prompt": "测试重定向拦截",
            "project_id": project_id,
        },
        headers=OWNER_A_HEADERS,
    )
    assert redir_resp.status_code == 502
    assert redir_resp.json()["detail"]["code"] == "UPSTREAM_INVALID_IMAGE"

    # 3. 合法公网图片 URL -> 200 并落盘冷读
    state["remote_url"] = "https://cdn.example.com/ok.png"
    state["get_status"] = 200
    ok_resp = client.post(
        "/api/ai/images/generate",
        json={
            "provider_id": "apimart-img",
            "model": "flux-pro",
            "prompt": "测试合法外链抓回",
            "project_id": project_id,
        },
        headers=OWNER_A_HEADERS,
    )
    assert ok_resp.status_code == 200, ok_resp.text
    asset_id = ok_resp.json()["asset_id"]
    cold = TestClient(create_app()).get(
        f"/api/asset-registry/assets/{asset_id}/media", headers=OWNER_A_HEADERS
    )
    assert cold.status_code == 200
    assert cold.content == PNG_1X1


def test_upstream_errors_timeout_invalid_image_and_protocol_matrix(
    monkeypatch: pytest.MonkeyPatch, tmp_path: Path
) -> None:
    _setup_env(monkeypatch, tmp_path)
    _patch_public_dns(monkeypatch)
    client = TestClient(create_app())
    project_id = _create_project(client, "错误映射项目", OWNER_A_HEADERS)

    _save_providers(
        client,
        [
            {
                "id": "grok-img",
                "name": "Grok 图片平台",
                "base_url": "https://grok.example.com",
                "protocol": "grok",
                "enabled": True,
                "image_models": ["grok-2-image"],
                "image_request_mode": "openai-json",
                "api_key": SECRET_API_KEY,
            },
            {
                "id": "async-mode-img",
                "name": "异步模式平台",
                "base_url": "https://async.example.com",
                "protocol": "openai",
                "enabled": True,
                "image_models": ["async-model"],
                "image_request_mode": "openai-async-image",
                "api_key": SECRET_API_KEY,
            },
            {
                "id": "gemini-img",
                "name": "Gemini 原生平台",
                "base_url": "https://generativelanguage.googleapis.com",
                "protocol": "gemini",
                "enabled": True,
                "image_models": ["imagen-3"],
                "api_key": SECRET_API_KEY,
            },
        ],
    )

    # 未支持协议与未支持模式 -> 422 IMAGE_PROTOCOL_UNSUPPORTED
    for pid, model in (("async-mode-img", "async-model"), ("gemini-img", "imagen-3")):
        r = client.post(
            "/api/ai/images/generate",
            json={
                "provider_id": pid,
                "model": model,
                "prompt": "test",
                "project_id": project_id,
            },
            headers=OWNER_A_HEADERS,
        )
        assert r.status_code == 422, r.text
        assert r.json()["detail"]["code"] == "IMAGE_PROTOCOL_UNSUPPORTED"

    # 未启用模型 -> 422 IMAGE_MODEL_UNSUPPORTED
    bad_model = client.post(
        "/api/ai/images/generate",
        json={
            "provider_id": "grok-img",
            "model": "unknown-model",
            "prompt": "test",
            "project_id": project_id,
        },
        headers=OWNER_A_HEADERS,
    )
    assert bad_model.status_code == 422
    assert bad_model.json()["detail"]["code"] == "IMAGE_MODEL_UNSUPPORTED"

    # 钉死超时阈值并模拟超阈值触发 504 UPSTREAM_TIMEOUT
    monkeypatch.setattr(routes_ai, "IMAGE_GEN_UPSTREAM_TIMEOUT_SECONDS", 0.05)
    behavior: dict[str, Any] = {"mode": "timeout"}

    class _MockClient:
        def __init__(self, **kwargs: Any):
            pass

        def __enter__(self):
            return self

        def __exit__(self, exc_type, exc, tb):
            return False

        def post(self, url: str, *, json: dict[str, Any], headers: dict[str, str]):
            mode = behavior["mode"]
            if mode == "timeout":
                raise httpx.ReadTimeout("upstream timed out > 0.05s")
            if mode == "auth_fail":
                return _FakePostResponse(401, {"error": f"bad key {SECRET_API_KEY}"})
            if mode == "rate_limit":
                return _FakePostResponse(429, {"error": "rate limit"})
            if mode == "server_err":
                return _FakePostResponse(500, {"error": "internal"})
            if mode == "bad_b64":
                return _FakePostResponse(200, {"data": [{"b64_json": "!!!not-base64!!!"}]})
            if mode == "non_image":
                return _FakePostResponse(
                    200,
                    {"data": [{"b64_json": base64.b64encode(b"plain text").decode("ascii")}]},
                )
            return _FakePostResponse(200, {"data": []})

    monkeypatch.setattr(httpx, "Client", _MockClient)

    cases = [
        ("timeout", 504, "UPSTREAM_TIMEOUT"),
        ("auth_fail", 502, "UPSTREAM_AUTH_FAILED"),
        ("rate_limit", 502, "UPSTREAM_RATE_LIMITED"),
        ("server_err", 502, "UPSTREAM_IMAGE_GENERATION_FAILED"),
        ("bad_b64", 502, "UPSTREAM_INVALID_IMAGE"),
        ("non_image", 502, "UPSTREAM_INVALID_IMAGE"),
        ("empty", 502, "UPSTREAM_INVALID_IMAGE"),
    ]
    for mode, expected_status, expected_code in cases:
        behavior["mode"] = mode
        r = client.post(
            "/api/ai/images/generate",
            json={
                "provider_id": "grok-img",
                "model": "grok-2-image",
                "prompt": "test",
                "project_id": project_id,
            },
            headers=OWNER_A_HEADERS,
        )
        assert r.status_code == expected_status, (mode, r.status_code, r.text)
        assert r.json()["detail"]["code"] == expected_code
        assert SECRET_API_KEY not in r.text


def test_concurrent_generation_and_register_failure_orphan_cleanup(
    monkeypatch: pytest.MonkeyPatch, tmp_path: Path
) -> None:
    _, projects_root = _setup_env(monkeypatch, tmp_path)
    _patch_public_dns(monkeypatch)
    client = TestClient(create_app())
    project_id = _create_project(client, "并发与半写入项目", OWNER_A_HEADERS)

    _save_providers(
        client,
        [
            {
                "id": "openai-concurrent",
                "name": "OpenAI 并发测试",
                "base_url": "https://api.example.com",
                "protocol": "openai",
                "enabled": True,
                "image_models": ["gpt-image-1"],
                "api_key": SECRET_API_KEY,
            }
        ],
    )

    class _MockClient:
        def __init__(self, **kwargs: Any):
            pass

        def __enter__(self):
            return self

        def __exit__(self, exc_type, exc, tb):
            return False

        def post(self, url: str, *, json: dict[str, Any], headers: dict[str, str]):
            return _FakePostResponse(
                200,
                {"data": [{"b64_json": base64.b64encode(PNG_1X1).decode("ascii")}]},
            )

    monkeypatch.setattr(httpx, "Client", _MockClient)

    # 1. 并发双写互不覆盖
    def _call_once(idx: int) -> dict[str, Any]:
        c = TestClient(create_app())
        r = c.post(
            "/api/ai/images/generate",
            json={
                "provider_id": "openai-concurrent",
                "model": "gpt-image-1",
                "prompt": f"并发镜头 {idx}",
                "project_id": project_id,
            },
            headers=OWNER_A_HEADERS,
        )
        assert r.status_code == 200, r.text
        return r.json()

    with ThreadPoolExecutor(max_workers=2) as pool:
        f1 = pool.submit(_call_once, 1)
        f2 = pool.submit(_call_once, 2)
        res1, res2 = f1.result(), f2.result()

    assert res1["asset_id"] != res2["asset_id"]
    assert res1["output"] != res2["output"]

    # 记录当前 02_references 文件数
    ref_files_before = sorted(projects_root.rglob("*.png"))
    assert len(ref_files_before) == 2

    # 2. 注入资产注册失败，验证半写入孤儿文件被清理且不吞错
    def _boom_register(**kwargs: Any):
        raise RuntimeError("simulated registry disk failure")

    monkeypatch.setattr(asset_repo, "register_project_media_asset", _boom_register)

    fail_client = TestClient(create_app(), raise_server_exceptions=False)
    fail_resp = fail_client.post(
        "/api/ai/images/generate",
        json={
            "provider_id": "openai-concurrent",
            "model": "gpt-image-1",
            "prompt": "注册失败应清理孤儿文件",
            "project_id": project_id,
        },
        headers=OWNER_A_HEADERS,
    )
    assert fail_resp.status_code == 500
    ref_files_after = sorted(projects_root.rglob("*.png"))
    assert ref_files_after == ref_files_before


def test_falsification_4_3_ssrf_provider_base_url_blocked(
    monkeypatch: pytest.MonkeyPatch, tmp_path: Path
) -> None:
    """4.3 证伪：云元数据地址（169.254.169.254）作为 Provider base_url 必须被真实路由拦截。"""
    _setup_env(monkeypatch, tmp_path)
    _patch_public_dns(monkeypatch)
    client = TestClient(create_app())
    project_id = _create_project(client, "SSRF证伪项目", OWNER_A_HEADERS)

    _save_providers(
        client,
        [
            {
                "id": "ssrf-provider",
                "name": "元数据地址测试",
                "base_url": "http://169.254.169.254",
                "protocol": "openai",
                "enabled": True,
                "image_models": ["gpt-image-1"],
                "api_key": SECRET_API_KEY,
            }
        ],
    )

    resp = client.post(
        "/api/ai/images/generate",
        json={
            "provider_id": "ssrf-provider",
            "model": "gpt-image-1",
            "prompt": "尝试探测云元数据",
            "project_id": project_id,
        },
        headers=OWNER_A_HEADERS,
    )
    assert resp.status_code == 403
    assert resp.json()["detail"]["code"] == "SSRF_BLOCKED"
