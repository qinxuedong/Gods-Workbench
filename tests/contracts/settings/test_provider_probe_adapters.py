"""模型目录探测适配与同步结果契约；本机合成上游，运行根由tmp_path隔离。"""

import json
import threading
import time
from contextlib import contextmanager, suppress
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer

import pytest
from fastapi.testclient import TestClient

from gw.api.app import create_app
from gw.core import cli_runtime, platform
from gw.settings import probes

AUTH = {"Authorization": "Bearer probe-fixture", "X-User-Role": "editor"}
PATHS = ("fetch-models", "test-connection", "probe-async")


@contextmanager
def upstream(*, status=200, body=None, raw=None, pages=None, delay=0):
    hits = []

    class Handler(BaseHTTPRequestHandler):
        def log_message(self, *args):
            pass

        def do_GET(self):
            hits.append(
                {
                    "path": self.path,
                    "authorization": self.headers.get("Authorization"),
                    "google_key": self.headers.get("x-goog-api-key"),
                }
            )
            if delay:
                time.sleep(delay)
            value = (pages or {}).get(
                self.path,
                body if body is not None else {"data": [{"id": "synthetic-chat"}]},
            )
            data = raw if raw is not None else json.dumps(value).encode()
            self.send_response(status)
            if status == 302:
                self.send_header("Location", "/must-not-follow")
            self.send_header("Content-Type", "application/json")
            self.send_header("Content-Length", str(len(data)))
            self.end_headers()
            with suppress(BrokenPipeError, ConnectionResetError):
                self.wfile.write(data)

    server = ThreadingHTTPServer(("127.0.0.1", 0), Handler)
    thread = threading.Thread(target=server.serve_forever, daemon=True)
    thread.start()
    try:
        yield f"http://127.0.0.1:{server.server_port}", hits
    finally:
        server.shutdown()
        thread.join(timeout=5)
        server.server_close()


@pytest.mark.parametrize("path", PATHS)
@pytest.mark.parametrize("suffix", ("", "/v1"))
def test_version_segment_is_joined_once(path, suffix):
    with upstream() as (base, hits), TestClient(create_app()) as client:
        response = client.post(
            f"/api/providers/{path}",
            headers=AUTH,
            json={"base_url": base + suffix, "protocol": "openai"},
        )
        assert response.status_code == 200, response.text
        assert [hit["path"] for hit in hits] == ["/v1/models"]
        assert response.json()["generation_verified"] is False


def test_native_gemini_uses_header_and_collects_model_pages():
    pages = {
        "/v1beta/models": {
            "models": [{"name": "models/gemini-fixture-chat"}],
            "nextPageToken": "next",
        },
        "/v1beta/models?pageToken=next": {
            "models": [{"name": "models/imagen-fixture-image"}]
        },
    }
    with upstream(pages=pages) as (base, hits), TestClient(create_app()) as client:
        result = client.post(
            "/api/providers/fetch-models",
            headers=AUTH,
            json={
                "base_url": base + "/v1beta",
                "protocol": "gemini",
                "api_key": "synthetic-gemini",
            },
        )
        assert result.status_code == 200, result.text
        assert result.json()["all"] == ["gemini-fixture-chat", "imagen-fixture-image"]
        assert len(hits) == 2
        assert all(
            hit["google_key"] == "synthetic-gemini" and hit["authorization"] is None
            for hit in hits
        )
        assert "synthetic-gemini" not in result.text
        assert result.json()["generation_verified"] is False


@pytest.mark.parametrize(
    "page_token",
    ("repeat", "synthetic-pagination-key", "x" * 4097),
    ids=("repeat", "credential-token", "oversized"),
)
def test_native_gemini_rejects_unsafe_or_repeated_pagination(page_token):
    page = {
        "models": [{"name": "models/gemini-fixture-chat"}],
        "nextPageToken": page_token,
    }
    with upstream(body=page) as (base, hits), TestClient(create_app()) as client:
        result = client.post(
            "/api/providers/fetch-models",
            headers=AUTH,
            json={
                "base_url": base,
                "protocol": "gemini",
                "api_key": "synthetic-pagination-key",
            },
        )
        assert result.status_code == 503
        assert result.json()["detail"]["code"] == "PROVIDER_PROBE_FAILED"
        assert "synthetic-pagination-key" not in result.text
        assert "all" not in result.json()
        assert len(hits) == (2 if page_token == "repeat" else 1)  # noqa: S105  # 测试用例固定占位凭据或常量，非真实密钥


@pytest.mark.parametrize("path", PATHS)
@pytest.mark.parametrize("case", ("unauthorized", "redirect", "bad-json", "empty"))
def test_http_or_empty_result_never_proves_protocol_success(path, case):
    options = {
        "unauthorized": {"status": 401},
        "redirect": {"status": 302},
        "bad-json": {"raw": b"not-json"},
        "empty": {"body": {"data": []}},
    }[case]
    with upstream(**options) as (base, hits), TestClient(create_app()) as client:
        result = client.post(
            f"/api/providers/{path}",
            headers=AUTH,
            json={"base_url": base, "protocol": "openai"},
        )
        if path == "probe-async":
            assert result.status_code == 200, result.text
            assert result.json()["ok"] is False
            assert result.json()["execution_mode"] == "synchronous"
            history = client.get(result.json()["poll_hint"], headers=AUTH)
            assert history.json()["status"] == "failed"
            with TestClient(create_app()) as restarted:
                assert (
                    restarted.get(result.json()["poll_hint"], headers=AUTH).json()
                    == history.json()
                )
        else:
            assert result.status_code == 503, result.text
        assert len(hits) == 1


@pytest.mark.parametrize(
    "value",
    (
        "http://user:synthetic@127.0.0.1",
        "http://127.0.0.1?key=synthetic",
        "http://127.0.0.1#fragment",
        "http://127.0.0.1:invalid",
    ),
)
def test_url_credentials_query_fragment_and_invalid_port_are_rejected(value):
    with TestClient(create_app()) as client:
        response = client.post(
            "/api/providers/fetch-models", headers=AUTH, json={"base_url": value}
        )
        assert response.status_code == 400, response.text
        assert response.json()["detail"]["code"] == "INVALID_URL"
        assert "synthetic" not in response.text


@pytest.mark.parametrize("protocol", ("codex", "gemini-cli", "jimeng", "volcengine"))
@pytest.mark.parametrize("path", ("test-connection", "probe-async"))
def test_non_http_connection_probe_is_explicit_without_a_request(
    protocol, path, monkeypatch
):
    monkeypatch.setattr(
        probes, "_httpx", lambda: pytest.fail("未接入的连通性探测不应发HTTP请求")
    )
    with TestClient(create_app()) as client:
        response = client.post(
            f"/api/providers/{path}",
            headers=AUTH,
            json={"protocol": protocol, "base_url": ""},
        )
        assert response.status_code == 503
        assert (
            response.json()["detail"]["code"]
            == "PROVIDER_MODEL_DISCOVERY_NOT_INTEGRATED"
        )


def test_volcengine_fetch_models_is_explicit_without_a_request(monkeypatch):
    monkeypatch.setattr(
        probes, "_httpx", lambda: pytest.fail("未接入的目录发现不应发HTTP请求")
    )
    with TestClient(create_app()) as client:
        response = client.post(
            "/api/providers/fetch-models",
            headers=AUTH,
            json={"protocol": "volcengine", "base_url": ""},
        )
        assert response.status_code == 503
        assert (
            response.json()["detail"]["code"]
            == "PROVIDER_MODEL_DISCOVERY_NOT_INTEGRATED"
        )


def test_jimeng_cli_fetch_models_parses_help_and_groups_categories(monkeypatch):
    monkeypatch.setattr(
        probes, "_httpx", lambda: pytest.fail("CLI 目录发现不应发HTTP请求")
    )
    monkeypatch.setattr(
        cli_runtime,
        "jimeng_discover_models",
        lambda endpoint="/api/providers/fetch-models": {
            "image_models": ["seedream_5.5", "seedream_5.0_pro"],
            "chat_models": [],
            "video_models": ["seedance_2.6", "seedance_2.5"],
            "audio_models": ["seed_audio_v1_5", "seedtts3"],
            "model_names": {
                "seedream_5.5": "Seedream 5.5",
                "seedream_5.0_pro": "Seedream 5.0 Pro",
                "seedance_2.6": "即梦 Seedance 2.6",
                "seedance_2.5": "即梦 Seedance 2.5",
                "seed_audio_v1_5": "Seed Audio 1.5",
                "seedtts3": "Seed TTS 3.0",
            },
            "model_names_by_kind": {
                "image": {
                    "seedream_5.5": "Seedream 5.5",
                    "seedream_5.0_pro": "Seedream 5.0 Pro",
                },
                "video": {
                    "seedance_2.6": "即梦 Seedance 2.6",
                    "seedance_2.5": "即梦 Seedance 2.5",
                },
                "audio": {
                    "seed_audio_v1_5": "Seed Audio 1.5",
                    "seedtts3": "Seed TTS 3.0",
                },
                "chat": {},
            },
            "model_descriptions": {
                "seedream_5.5": "SOTA，全新模型，提升真实感、复杂图文场景能力、编辑能力",
                "seedance_2.6": "全新强大的全能模型",
            },
            "model_descriptions_by_kind": {
                "image": {
                    "seedream_5.5": "SOTA，全新模型，提升真实感、复杂图文场景能力、编辑能力",
                },
                "video": {"seedance_2.6": "全新强大的全能模型"},
                "audio": {},
                "chat": {},
            },
            "source": "cli_catalog",
        },
    )
    with TestClient(create_app()) as client:
        response = client.post(
            "/api/providers/fetch-models",
            headers=AUTH,
            json={"protocol": "jimeng", "base_url": ""},
        )
        assert response.status_code == 200, response.text
        data = response.json()
        assert data["protocol"] == "jimeng"
        assert data["image_models"] == ["seedream_5.5", "seedream_5.0_pro"]
        assert data["video_models"] == ["seedance_2.6", "seedance_2.5"]
        assert data["audio_models"] == ["seed_audio_v1_5", "seedtts3"]
        assert data["chat_models"] == []
        assert data["model_names_by_kind"]["audio"]["seed_audio_v1_5"] == "Seed Audio 1.5"
        assert (
            data["model_descriptions_by_kind"]["video"]["seedance_2.6"]
            == "全新强大的全能模型"
        )
        assert (
            data["model_descriptions"]["seedream_5.5"]
            == "SOTA，全新模型，提升真实感、复杂图文场景能力、编辑能力"
        )
        assert data["model_descriptions_by_kind"]["audio"] == {}
        assert data["classification_source"] == "cli_catalog"
        assert data["generation_verified"] is False


def test_jimeng_cli_fetch_models_fails_closed_when_cli_unavailable(monkeypatch):
    monkeypatch.delenv("GW_CLI_EXECUTION", raising=False)
    monkeypatch.setattr(cli_runtime, "find_cli", lambda protocol: None)
    with TestClient(create_app()) as client:
        response = client.post(
            "/api/providers/fetch-models",
            headers=AUTH,
            json={"protocol": "jimeng", "base_url": ""},
        )
        assert response.status_code == 503, response.text
        assert response.json()["detail"]["code"] in {
            "JIMENG_MODEL_DISCOVERY_UNAVAILABLE",
            "CLI_EXECUTION_DISABLED",
            "CLI_NOT_FOUND",
        }


@pytest.mark.parametrize(
    ("protocol", "expected_image", "expected_chat"),
    [
        ("codex", "gpt-image-2", "gpt-5.5"),
        ("gemini-cli", "auto", "auto"),
    ],
)
def test_other_cli_fetch_models_returns_grouped_catalog_without_http(
    protocol, expected_image, expected_chat, monkeypatch
):
    monkeypatch.setattr(
        probes, "_httpx", lambda: pytest.fail("CLI 目录发现不应发HTTP请求")
    )
    with TestClient(create_app()) as client:
        response = client.post(
            "/api/providers/fetch-models",
            headers=AUTH,
            json={"protocol": protocol, "base_url": ""},
        )
        assert response.status_code == 200, response.text
        data = response.json()
        assert data["protocol"] == protocol
        assert expected_image in data["image_models"]
        assert expected_chat in data["chat_models"]
        assert data["audio_models"] == []
        assert data["generation_verified"] is False


def test_jimeng_discover_models_reads_canvas_catalog_with_official_names_and_audio(
    monkeypatch,
):
    monkeypatch.setattr(cli_runtime, "_dreamina_executable", lambda endpoint, code: "dreamina")
    monkeypatch.setattr(
        cli_runtime, "_find_jimeng_catalog_executable", lambda: "dreamina-canvas"
    )
    monkeypatch.setattr(
        cli_runtime,
        "_fetch_jimeng_model_descriptions",
        lambda: (
            {
                cli_runtime._normalize_jimeng_model_name("Seedream 5.5"): (
                    "SOTA，全新模型，提升真实感、复杂图文场景能力、编辑能力"
                ),
                cli_runtime._normalize_jimeng_model_name("即梦 Seedance 2.5 (样片模式)"): (
                    "节省预算，先生成480P样片，选择满意版本后直出高分辨率版本"
                ),
            },
            {"dreamina_kling_45_preview": "可灵系列最新模型"},
        ),
    )
    seen_commands: list[tuple[str, tuple[str, ...]]] = []

    catalog = {
        "schemaVersion": 2,
        "ok": True,
        "data": {
            "catalogs": [
                {
                    "type": "image",
                    "models": {
                        "items": [
                            {"type": "image", "model": "seedream_4.7", "displayName": "Seedream 4.7"},
                            {"type": "image", "model": "jm_image_model_lib_26_f", "displayName": "图片模型 2.6 Flash"},
                            {"type": "image", "model": "seedream_5.5", "displayName": "Seedream 5.5"},
                            {"type": "image", "model": "seedream_5.0_pro", "displayName": "Seedream 5.0 Pro"},
                            {"type": "image", "model": "jimeng_smart_image_v1", "displayName": "即梦 ImageMax 1.0"},
                            {"type": "image", "model": "jm_image_model_gg_bp_3", "displayName": "图片模型 N-3.0"},
                            {"type": "image", "model": "seedream_5.5", "displayName": "Seedream 5.5"},
                        ]
                    },
                },
                {
                    "type": "video",
                    "models": {
                        "items": [
                            {"type": "video", "model": "dreamina_happywan", "displayName": "HappyWan"},
                            {"type": "video", "model": "dreamina_kling_45_preview", "displayName": "Kling 4.5 Preview"},
                            {"type": "video", "model": "seedance_2.5_draft", "displayName": "即梦 Seedance 2.5 (样片模式)"},
                            {"type": "video", "model": "seedance_2.6", "displayName": "即梦 Seedance 2.6"},
                            {"type": "video", "model": "seedance_2.6_flash", "displayName": "即梦 Seedance 2.6 Flash"},
                            {"type": "video", "model": "seedance_2.0_fast_vip", "displayName": "即梦 Seedance 2.0 Fast VIP"},
                        ]
                    },
                },
                {
                    "type": "audio",
                    "models": {
                        "items": [
                            {"type": "audio", "model": "legacy_tts", "displayName": "Seed TTS"},
                            {"type": "audio", "model": "speech_v_v4", "displayName": "音频模型 Labs V4"},
                            {"type": "audio", "model": "seed_audio_v1_5", "displayName": "Seed Audio 1.5"},
                            {"type": "audio", "model": "seedtts3", "displayName": "Seed TTS 3.0"},
                            {"type": "audio", "model": "seed_audio_v1", "displayName": "Seed Audio 1.0"},
                            {"type": "audio", "model": "speech_v_v3", "displayName": "音频模型 Labs V3"},
                        ]
                    },
                },
            ]
        },
    }

    def fake_run(executable, argv, endpoint, code, *, timeout_seconds=30):
        seen_commands.append((executable, tuple(argv)))
        return {
            "command": " ".join(argv),
            "returncode": 0,
            "stdout": json.dumps(catalog, ensure_ascii=False),
            "stderr": "",
        }

    monkeypatch.setattr(cli_runtime, "_run_cli_executable_argv", fake_run)
    discovered = cli_runtime.jimeng_discover_models()
    assert seen_commands == [
        ("dreamina-canvas", cli_runtime.JIMENG_CATALOG_ARGV)
    ]
    assert discovered["source"] == "cli_catalog"
    assert discovered["image_models"] == [
        "seedream_5.5",
        "seedream_5.0_pro",
        "seedream_4.7",
        "jm_image_model_gg_bp_3",
        "jm_image_model_lib_26_f",
        "jimeng_smart_image_v1",
    ]
    assert discovered["video_models"][:2] == ["seedance_2.6_flash", "seedance_2.6"]
    assert set(discovered["video_models"]) == {
        "seedance_2.6_flash",
        "seedance_2.6",
        "seedance_2.5_draft",
        "seedance_2.0_fast_vip",
        "dreamina_kling_45_preview",
        "dreamina_happywan",
    }
    assert discovered["video_models"].index("seedance_2.6") < discovered["video_models"].index(
        "dreamina_happywan"
    )
    assert set(discovered["audio_models"]) == {
        "seed_audio_v1_5",
        "seed_audio_v1",
        "seedtts3",
        "speech_v_v4",
        "speech_v_v3",
        "legacy_tts",
    }
    assert discovered["chat_models"] == []
    # 官方 displayName 原样保留，不缩写、不自行拼接。
    assert discovered["model_names_by_kind"]["image"]["seedream_5.5"] == "Seedream 5.5"
    assert (
        discovered["model_names_by_kind"]["image"]["jm_image_model_lib_26_f"]
        == "图片模型 2.6 Flash"
    )
    assert (
        discovered["model_names_by_kind"]["video"]["seedance_2.5_draft"]
        == "即梦 Seedance 2.5 (样片模式)"
    )
    assert (
        discovered["model_names_by_kind"]["audio"]["speech_v_v4"]
        == "音频模型 Labs V4"
    )
    assert discovered["model_names_by_kind"]["audio"]["seed_audio_v1_5"] == "Seed Audio 1.5"
    assert discovered["model_names"]["seedtts3"] == "Seed TTS 3.0"
    # 官方中文介绍按显示名与 model_req_key 双通道匹配；无介绍的音频模型不编造。
    assert (
        discovered["model_descriptions_by_kind"]["image"]["seedream_5.5"]
        == "SOTA，全新模型，提升真实感、复杂图文场景能力、编辑能力"
    )
    assert (
        discovered["model_descriptions_by_kind"]["video"]["seedance_2.5_draft"]
        == "节省预算，先生成480P样片，选择满意版本后直出高分辨率版本"
    )
    assert (
        discovered["model_descriptions_by_kind"]["video"]["dreamina_kling_45_preview"]
        == "可灵系列最新模型"
    )
    assert discovered["model_descriptions_by_kind"]["audio"] == {}
    assert discovered["model_descriptions"]["seedream_5.5"] == (
        "SOTA，全新模型，提升真实感、复杂图文场景能力、编辑能力"
    )


def test_jimeng_web_model_tips_parse_official_descriptions():
    image_config = {
        "ret": "0",
        "data": {
            "model_list": [
                {
                    "model_req_key": "high_aes_general_v55",
                    "model_name": "Seedream 5.5",
                    "model_tip": "SOTA，全新模型，提升真实感、复杂图文场景能力、编辑能力",
                },
                {
                    "model_req_key": "jimeng_smart_image_v1",
                    "model_name": "即梦 ImageMax 1.0",
                    "model_tip": "",
                },
            ]
        },
    }
    video_config = {
        "ret": "0",
        "data": {
            "model_list": [
                {
                    "model_req_key": "dreamina_seedance_45_flash",
                    "model_name": "即梦 Seedance 2.5 Flash  ",
                    "model_tip": "同级效果，更低价格",
                },
                {
                    "model_req_key": "dreamina_kling_45_preview_draft",
                    "model_name": "Kling 4.5 Preview（样片模式）",
                    "model_tip": "可灵系列最新模型",
                },
            ]
        },
    }
    html = (
        "<script>window.__image_generate_model_config__="
        + json.dumps(image_config, ensure_ascii=False)
        + "</script><script>window.__video_generate_model_config__="
        + json.dumps(video_config, ensure_ascii=False)
        + "</script>"
    )
    tips_by_name, tips_by_key = cli_runtime._parse_jimeng_web_model_tips(html)
    assert (
        tips_by_name[cli_runtime._normalize_jimeng_model_name("Seedream 5.5")]
        == "SOTA，全新模型，提升真实感、复杂图文场景能力、编辑能力"
    )
    assert (
        tips_by_name[cli_runtime._normalize_jimeng_model_name("即梦 Seedance 2.5 Flash")]
        == "同级效果，更低价格"
    )
    assert (
        tips_by_name[cli_runtime._normalize_jimeng_model_name("Kling 4.5 Preview(样片模式)")]
        == "可灵系列最新模型"
    )
    assert cli_runtime._normalize_jimeng_model_name("即梦 ImageMax 1.0") not in tips_by_name
    assert tips_by_key["high_aes_general_v55"] == (
        "SOTA，全新模型，提升真实感、复杂图文场景能力、编辑能力"
    )
    assert tips_by_key["dreamina_kling_45_preview_draft"] == "可灵系列最新模型"
    assert cli_runtime._parse_jimeng_web_model_tips("") == ({}, {})


def test_jimeng_fetch_model_descriptions_degrades_on_network_failure(monkeypatch):
    def fail_urlopen(*args, **kwargs):
        raise OSError("network down")

    monkeypatch.setattr(cli_runtime.urllib.request, "urlopen", fail_urlopen)
    assert cli_runtime._fetch_jimeng_model_descriptions() == ({}, {})


def test_jimeng_discover_models_catalog_failure_fails_closed(monkeypatch):
    monkeypatch.setattr(cli_runtime, "_dreamina_executable", lambda endpoint, code: "dreamina")
    monkeypatch.setattr(
        cli_runtime, "_find_jimeng_catalog_executable", lambda: "dreamina-canvas"
    )
    monkeypatch.setattr(
        cli_runtime,
        "_run_cli_executable_argv",
        lambda executable, argv, endpoint, code, *, timeout_seconds=30: {
            "command": " ".join(argv),
            "returncode": 0,
            "stdout": json.dumps({"ok": False, "error": {"message": "invalid"}}),
            "stderr": "",
        },
    )
    with pytest.raises(cli_runtime.CleanroomException) as excinfo:
        cli_runtime.jimeng_discover_models()
    assert excinfo.value.status_code == 503
    assert excinfo.value.code == "JIMENG_MODEL_DISCOVERY_UNAVAILABLE"


def test_jimeng_discover_models_falls_back_to_legacy_help_when_canvas_cli_missing(
    monkeypatch,
):
    monkeypatch.setattr(cli_runtime, "_dreamina_executable", lambda endpoint, code: "dreamina")
    monkeypatch.setattr(cli_runtime, "_find_jimeng_catalog_executable", lambda: None)
    seen_commands: list[tuple[str, ...]] = []

    help_by_subcmd = {
        "text2image": "  --model_version string   supported values: 3.0, 3.1, 4.0, 4.5, 5.0",
        "image2image": "  --model_version string   supported values: 4.0, 4.6, 4.7, 5.0",
        "text2video": "  --model_version string   supported values: seedance2.0, seedance2.0fast, seedance2.0_vip, seedance2.0fast_vip",
        "image2video": "  --model_version string   supported values: 3.0, 3.0_fast, 3.0fast, 3.0_pro, 3.0pro, 3.5_pro, 3.5pro, seedance2.0",
        "frames2video": "  --model_version string   supported values: 3.0, 3.5pro, seedance2.0_vip",
        "multimodal2video": "  --model_version string   supported values: seedance2.0, seedance2.0fast_vip",
    }

    def fake_run(argv, endpoint, code, *, timeout_seconds=30):
        seen_commands.append(tuple(argv))
        return {
            "command": " ".join(argv),
            "returncode": 0,
            "stdout": help_by_subcmd[argv[0]],
            "stderr": "",
        }

    monkeypatch.setattr(cli_runtime, "_run_dreamina_argv", fake_run)
    discovered = cli_runtime.jimeng_discover_models()
    assert discovered["source"] == "cli_help"
    assert {cmd[0] for cmd in seen_commands} == set(help_by_subcmd)
    # 去重下划线别名，并按最新模型置顶排序
    assert discovered["image_models"] == ["5.0", "4.7", "4.6", "4.5", "4.0", "3.1", "3.0"]
    assert discovered["video_models"] == [
        "seedance2.0fast_vip",
        "seedance2.0_vip",
        "seedance2.0fast",
        "seedance2.0",
        "3.5pro",
        "3.0pro",
        "3.0fast",
        "3.0",
    ]
    assert discovered["audio_models"] == []
    assert discovered["chat_models"] == []
    # 官方完整名称（无缩写），且跨分类 3.0 各自保留精确官方名
    assert discovered["model_names_by_kind"]["image"]["5.0"] == "Seedream 5.0"
    assert discovered["model_names_by_kind"]["image"]["3.0"] == "Seedream 3.0"
    assert discovered["model_names_by_kind"]["video"]["seedance2.0fast_vip"] == "Seedance 2.0 Fast VIP"
    assert discovered["model_names_by_kind"]["video"]["3.5pro"] == "即梦视频 3.5 Pro"
    assert discovered["model_names_by_kind"]["video"]["3.0"] == "即梦视频 3.0"


def test_http_fetch_models_classifies_audio_sorts_newest_and_preserves_display_names():
    payload = {
        "data": [
            {"id": "gpt-4o", "display_name": "GPT-4o"},
            {"id": "gpt-5.5", "display_name": "GPT-5.5"},
            {"id": "imagen-3.0", "display_name": "Imagen 3.0"},
            {"id": "imagen-4.0-pro", "display_name": "Imagen 4.0 Pro"},
            {"id": "veo-2.0", "display_name": "Veo 2.0"},
            {"id": "veo-3.0-fast", "display_name": "Veo 3.0 Fast"},
            {"id": "whisper-1", "display_name": "Whisper v1"},
            {"id": "tts-1-hd", "display_name": "Text-to-Speech 1 HD"},
        ]
    }
    with upstream(pages={"/v1/models": payload}) as (base, _hits), TestClient(create_app()) as client:
        response = client.post(
            "/api/providers/fetch-models",
            headers=AUTH,
            json={"protocol": "openai", "base_url": base},
        )
        assert response.status_code == 200, response.text
        data = response.json()
        assert data["image_models"] == ["imagen-4.0-pro", "imagen-3.0"]
        assert data["video_models"] == ["veo-3.0-fast", "veo-2.0"]
        assert data["audio_models"] == ["tts-1-hd", "whisper-1"]
        assert data["chat_models"] == ["gpt-5.5", "gpt-4o"]
        assert data["model_names"]["imagen-4.0-pro"] == "Imagen 4.0 Pro"
        assert data["model_names"]["tts-1-hd"] == "Text-to-Speech 1 HD"


def test_sync_probe_is_a_completed_history_record_not_queued_work():
    with (
        upstream(
            body={"data": [{"id": "apimart-name-alone-does-not-prove-tasks"}]}
        ) as (base, hits),
        TestClient(create_app()) as client,
    ):
        response = client.post(
            "/api/providers/probe-async",
            headers=AUTH,
            json={"base_url": base, "protocol": "openai"},
        )
        value = response.json()
        assert response.status_code == 200
        assert value["protocol"] == "openai"
        assert value["execution_mode"] == "synchronous"
        assert value["completed"] is True
        assert value["generation_verified"] is False
        assert (
            client.get(value["poll_hint"], headers=AUTH).json()["task"][
                "execution_mode"
            ]
            == "synchronous"
        )
        assert len(hits) == 1


def test_loopback_timeout_does_not_return_success_or_retry(monkeypatch):
    monkeypatch.setattr(probes, "PROBE_TIMEOUT_SECONDS", 0.05)
    with upstream(delay=0.3) as (base, hits), TestClient(create_app()) as client:
        result = client.post(
            "/api/providers/test-connection",
            headers=AUTH,
            json={"base_url": base, "api_key": "synthetic-timeout-key"},
        )
        assert result.status_code == 503
        assert result.json()["detail"]["code"] == "PROVIDER_PROBE_FAILED"
        assert "synthetic-timeout-key" not in result.text
        assert "latency_ms" not in result.text
        assert len(hits) == 1


def test_cli_observation_uses_execution_candidates_but_does_not_run(monkeypatch):
    monkeypatch.setenv("GW_CLI_EXECUTION", "1")
    seen = []
    monkeypatch.setattr(
        platform,
        "_find_cli_path",
        lambda candidates: seen.append(tuple(candidates)) or "C:/synthetic-cli.exe",
    )
    monkeypatch.setattr(
        cli_runtime.subprocess, "run", lambda *a, **k: pytest.fail("观察不应执行CLI")
    )
    for protocol in ("codex", "gemini-cli", "jimeng"):
        result = platform.cli_status(protocol)
        assert seen[-1] == tuple(cli_runtime.CLI_CANDIDATES[protocol])
        assert result["execution_enabled"] is True
        assert result["logged_in"] is None
        assert result["generation_ready"] is False
        assert result["generation_status"] == "not_integrated"
