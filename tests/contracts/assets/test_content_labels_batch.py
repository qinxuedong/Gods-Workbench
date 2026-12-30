"""QIN-726：内容级标签图片扩展、QIN-657 复用与后台批处理打标契约。"""

from __future__ import annotations

import base64
import hashlib
import io
import json
import threading
import time
from pathlib import Path
from types import SimpleNamespace

import pytest
from fastapi.testclient import TestClient
from PIL import Image

from gw.api.app import create_app
from gw.asset_registry import index_jobs as jobs
from gw.asset_registry import repository as repo
from gw.asset_registry import store as registry_store
from gw.asset_registry import video_descriptions
from gw.core import storage
from gw.core.errors import CleanroomException

BASE = "/api/asset-registry"
EDITOR = {"Authorization": "Bearer qin726-editor", "X-User-Role": "editor"}
READONLY = {"Authorization": "Bearer qin726-readonly", "X-User-Role": "readonly"}
SECRET = "sk-qin726-secret-do-not-leak"  # noqa: S105  # 测试用例固定占位凭据或常量，非真实密钥
MODEL = "vision-model"


def _fake_provider_service():
    snapshot = SimpleNamespace(
        providers=[
            {
                "provider_id": "provider-local",
                "enabled": True,
                "chat_models": [MODEL],
                "api_key": SECRET,
            },
            {
                "provider_id": "provider-off",
                "enabled": False,
                "chat_models": [MODEL],
            },
            {
                "provider_id": "provider-nomodel",
                "enabled": True,
                "chat_models": ["other-model"],
            },
        ]
    )
    return SimpleNamespace(get_snapshot=lambda: snapshot)


@pytest.fixture(autouse=True)
def runtime(tmp_path, monkeypatch):
    root = tmp_path / "library"
    root.mkdir()
    data = tmp_path / "data"
    data.mkdir()
    monkeypatch.setenv("GW_AUTH_MODE", "local")
    monkeypatch.setenv("GW_DATA_DIR", str(data))
    monkeypatch.setenv("GW_ALLOWED_ROOTS", str(root))
    monkeypatch.setenv(jobs.CONTENT_LABEL_MIN_INTERVAL_ENV, "0")
    monkeypatch.setattr("gw.settings.default_provider_service", _fake_provider_service())
    monkeypatch.setattr(
        "gw.settings.chat.complete_messages",
        lambda *_args, **_kwargs: pytest.fail("默认不得发起模型外呼"),
    )
    if jobs._default:
        jobs._default.shutdown()
    jobs._default = None
    repo._REGISTRY_SNAPSHOT_CACHE = None
    repo._SNAPSHOT_PATHS_CACHE = None
    repo._REMOVED_ROOTS_CACHE = None
    registry_store.close_cached_writers()
    yield root
    if jobs._default:
        jobs._default.shutdown()
    jobs._default = None
    registry_store.close_cached_writers()
    repo._REGISTRY_SNAPSHOT_CACHE = None
    repo._SNAPSHOT_PATHS_CACHE = None
    repo._REMOVED_ROOTS_CACHE = None


def _reset_registry_cache():
    repo._REGISTRY_SNAPSHOT_CACHE = None
    repo._SNAPSHOT_PATHS_CACHE = None
    repo._REMOVED_ROOTS_CACHE = None


def _seed(assets: dict, *, revision: int = 7):
    raw = repo._blank()
    raw["revision"] = revision
    raw["assets"] = assets
    storage.save(repo.NS_REGISTRY, raw)
    _reset_registry_cache()
    return raw


def _write_image(path: Path, size=(1200, 800), color=(12, 34, 56)) -> bytes:
    path.parent.mkdir(parents=True, exist_ok=True)
    output = io.BytesIO()
    Image.new("RGB", size, color).save(output, format="PNG")
    payload = output.getvalue()
    path.write_bytes(payload)
    return payload


def _asset(root: Path, asset_id: str, relpath: str, *, kind: str = "image", metadata=None, **extra):
    root_id = storage.root_identity_id(root.resolve())
    record = {
        "asset_id": asset_id,
        "root_id": root_id,
        "storage_root_id": root_id,
        "canonical_relpath": relpath,
        "display_path": relpath,
        "name": Path(relpath).name,
        "kind": kind,
        "size_bytes": 100,
        "modified_at": "2026-01-01T00:00:00Z",
        "metadata": metadata if metadata is not None else {},
        "tags": [],
        "version": 1,
        "created_at": "2026-01-01T00:00:00Z",
        "updated_at": "2026-01-01T00:00:00Z",
    }
    record.update(extra)
    return record


def _configure(root: Path, *, auto_enabled: bool = False):
    return video_descriptions.set_settings(
        {
            "auto_enabled": auto_enabled,
            "provider_id": "provider-local",
            "model": MODEL,
            "prompt": "只输出画面标签",
        }
    )


def _mock_model(monkeypatch, responder):
    calls = []

    def complete(provider, messages, **_kwargs):
        calls.append({"provider": provider, "messages": messages})
        reply = responder(len(calls), provider, messages)
        if isinstance(reply, Exception):
            raise reply
        return {"reply": reply if isinstance(reply, str) else json.dumps(reply, ensure_ascii=False)}

    monkeypatch.setattr("gw.settings.chat.complete_messages", complete)
    return calls


def _wait_job(client: TestClient, job_id: str, *, timeout: float = 8.0):
    deadline = time.monotonic() + timeout
    while time.monotonic() < deadline:
        body = client.get(BASE + "/workspace-jobs/" + job_id, headers=EDITOR).json()["job"]
        if body["status"] in jobs.TERMINAL:
            return body
        time.sleep(0.02)
    pytest.fail("内容级标签任务未在期限内终结")


def _submit(client: TestClient, payload: dict, *, key: str = "qin726"):
    return client.post(
        BASE + "/content-labels/jobs",
        headers={**EDITOR, "Idempotency-Key": key},
        json=payload,
    )


def _labels(client: TestClient, asset_id: str) -> dict:
    return client.get(BASE + f"/assets/{asset_id}/content-labels", headers=EDITOR).json()


def _operate(client: TestClient, job_id: str, action: str, version=None):
    if version is None:
        version = client.get(BASE + "/workspace-jobs/" + job_id, headers=EDITOR).json()["job"]["version"]
    return client.post(
        BASE + f"/workspace-jobs/{job_id}/{action}",
        headers=EDITOR,
        json={"expected_version": version},
    )


def test_submit_requires_configured_whitelisted_model_and_edit_role(runtime):
    root = runtime
    with TestClient(create_app()) as client:
        payload = {"root_id": storage.root_identity_id(root.resolve())}
        missing = _submit(client, payload)
        assert missing.status_code == 409, missing.text
        assert missing.json()["detail"]["code"] == "VLM_MODEL_UNAVAILABLE"
        assert jobs.service().store.read()["jobs"] == {}

        readonly = client.post(BASE + "/content-labels/jobs", headers=READONLY, json=payload)
        assert readonly.status_code == 403

        _configure(root)
        for provider_id, model, expected in (
            ("provider-off", MODEL, "VLM_PROVIDER_UNAVAILABLE"),
            ("provider-nomodel", MODEL, "VLM_MODEL_UNAVAILABLE"),
        ):
            video_descriptions.set_settings(
                {
                    "auto_enabled": False,
                    "provider_id": provider_id,
                    "model": model,
                    "prompt": "标签",
                }
            )
            rejected = _submit(client, payload)
            assert rejected.status_code == 400, rejected.text
            assert rejected.json()["detail"]["code"] == expected
        _configure(root)

        empty_ids = _submit(client, {"asset_ids": []})
        assert empty_ids.status_code == 400
        assert empty_ids.json()["detail"]["code"] == "INVALID_REQUEST"
        both = _submit(client, {**payload, "asset_ids": ["asset_a"]})
        assert both.status_code == 400
        extra = _submit(client, {**payload, "model": MODEL})
        assert extra.status_code == 400
        unknown = _submit(client, {"asset_ids": ["asset_missing"]})
        assert unknown.status_code == 404
        assert unknown.json()["detail"]["code"] == "ASSET_NOT_FOUND"
        assert jobs.service().store.read()["jobs"] == {}


def test_batch_tags_image_with_bounded_thumbnail_and_keeps_source_readonly(runtime, monkeypatch):
    root = runtime
    source = root / "photos" / "hero.png"
    original = _write_image(source, size=(1200, 800))
    info = source.stat()
    _seed({"asset_img": _asset(root, "asset_img", "photos/hero.png", size_bytes=len(original))})
    _configure(root)
    calls = _mock_model(
        monkeypatch,
        lambda *_args: {"tags": [{"label": "主角", "confidence": 0.9}, {"label": "主角", "confidence": 0.5}]},
    )
    with TestClient(create_app()) as client:
        accepted = _submit(client, {"asset_ids": ["asset_img"]}, key="img-one")
        assert accepted.status_code == 202, accepted.text
        job_id = accepted.json()["job_id"]
        job = _wait_job(client, job_id)
        assert job["status"] == "succeeded", (job.get("error_code"), job.get("result"))
        assert job["result"]["generated"] == 1
        assert job["result"]["failed"] == 0
        labels = _labels(client, "asset_img")
        assert labels["version"] == 2
        entries = labels["content_labels"]
        assert len(entries) == 1
        assert entries[0]["label"] == "主角"
        assert entries[0]["source"] == "vlm"
        assert entries[0]["status"] == "auto"
        assert entries[0]["model"] == MODEL
        assert entries[0]["confidence"] == pytest.approx(0.9)
        assert SECRET not in json.dumps(job, ensure_ascii=False)

        assert len(calls) == 1
        image_url = calls[0]["messages"][1]["content"][1]["image_url"]["url"]
        assert image_url.startswith("data:image/jpeg;base64,")
        thumbnail = base64.b64decode(image_url.split(",", 1)[1])
        with Image.open(io.BytesIO(thumbnail)) as decoded:
            assert max(decoded.size) <= 512

        assert source.read_bytes() == original
        after = source.stat()
        assert after.st_mtime_ns == info.st_mtime_ns
        assert after.st_size == info.st_size
        assert hashlib.sha256(source.read_bytes()).hexdigest() == hashlib.sha256(original).hexdigest()


def test_video_assets_project_existing_descriptions_without_model_call(runtime, monkeypatch):
    root = runtime
    segments = [
        {"start_sec": 0.0, "end_sec": 2.0, "summary": "灯塔夜景", "tags": ["灯塔", "夜景"]},
        {"start_sec": 2.0, "end_sec": 4.0, "summary": "海面", "tags": ["灯塔", "海面"]},
    ]
    _seed(
        {
            "asset_video": _asset(
                root,
                "asset_video",
                "clips/video.mp4",
                kind="video",
                metadata={"video_segments": segments},
            ),
            "asset_video_empty": _asset(
                root,
                "asset_video_empty",
                "clips/empty.mp4",
                kind="video",
                metadata={"video_segments": [{"start_sec": 0.0, "end_sec": 2.0, "summary": "无标签"}]},
            ),
        }
    )
    _configure(root)
    calls = _mock_model(monkeypatch, lambda *_args: pytest.fail("视频投影不得调用模型"))
    with TestClient(create_app()) as client:
        accepted = _submit(client, {"root_id": storage.root_identity_id(root.resolve())}, key="video-proj")
        assert accepted.status_code == 202, accepted.text
        job = _wait_job(client, accepted.json()["job_id"])
        assert job["status"] == "succeeded", job
        assert job["result"]["generated"] == 0
        assert job["result"]["reused"] == 1
        assert job["result"]["skipped"] == 1
        labels = _labels(client, "asset_video")
        by_label = {item["label"]: item for item in labels["content_labels"]}
        assert set(by_label) == {"灯塔", "夜景", "海面"}
        assert all(item["status"] == "auto" and item["source"] == "vlm" for item in by_label.values())
        assert all(item["confidence"] == pytest.approx(0.5) for item in by_label.values())
        assert _labels(client, "asset_video_empty")["content_labels"] == []
        assert {"asset_id": "asset_video_empty", "error_code": "VIDEO_DESCRIPTIONS_UNAVAILABLE"} in job["result"]["errors"]
        assert calls == []


def test_fingerprint_and_existing_labels_reuse_only_call_model_once(runtime, monkeypatch):
    root = runtime
    _write_image(root / "a.png", color=(1, 2, 3))
    _write_image(root / "b.png", color=(4, 5, 6))
    _seed(
        {
            "asset_a": _asset(root, "asset_a", "a.png", content_fingerprint="fp-same"),
            "asset_b": _asset(root, "asset_b", "b.png", content_fingerprint="fp-same"),
        }
    )
    _configure(root)
    calls = _mock_model(
        monkeypatch,
        lambda *_args: {"tags": [{"label": "静物", "confidence": 0.8}]},
    )
    with TestClient(create_app()) as client:
        first = _submit(client, {"asset_ids": ["asset_a", "asset_b"]}, key="fp-1")
        assert first.status_code == 202, first.text
        job = _wait_job(client, first.json()["job_id"])
        assert job["status"] == "succeeded", job
        assert len(calls) == 1
        assert job["result"]["generated"] == 1
        assert job["result"]["reused"] == 1
        for asset_id in ("asset_a", "asset_b"):
            entries = _labels(client, asset_id)["content_labels"]
            assert [item["label"] for item in entries] == ["静物"]

        rerun = _submit(client, {"asset_ids": ["asset_a", "asset_b"]}, key="fp-2")
        assert rerun.status_code == 202, rerun.text
        job2 = _wait_job(client, rerun.json()["job_id"])
        assert job2["status"] == "succeeded", job2
        assert len(calls) == 1
        assert job2["result"]["reused"] == 2
        assert job2["result"]["generated"] == 0


def test_manual_labels_preserved_and_partial_failure_retry_only_failed(runtime, monkeypatch):
    root = runtime
    _write_image(root / "a.png", color=(7, 8, 9))
    _write_image(root / "b.png", color=(10, 11, 12))
    _seed(
        {
            "asset_manual": _asset(
                root,
                "asset_manual",
                "a.png",
                version=2,
                content_labels=[
                    {
                        "label": "人工确认",
                        "source": "manual",
                        "confidence": None,
                        "status": "confirmed",
                        "model": None,
                        "updated_at": "2026-01-01T00:00:00Z",
                    },
                    {
                        "label": "人工拒绝",
                        "source": "manual",
                        "confidence": None,
                        "status": "rejected",
                        "model": None,
                        "updated_at": "2026-01-01T00:00:00Z",
                    },
                ],
            ),
            "asset_flaky": _asset(root, "asset_flaky", "b.png"),
        }
    )
    _configure(root)
    state = {"flaky_ok": False, "calls": 0}

    def complete(_provider, _messages, **_kwargs):
        state["calls"] += 1
        # 资产按 asset_id 升序处理：asset_flaky 先、asset_manual 后。
        if state["calls"] == 1 and not state["flaky_ok"]:
            return {"reply": "not-json"}
        return {
            "reply": json.dumps(
                {
                    "tags": [
                        {"label": "人工确认", "confidence": 0.4},
                        {"label": "新自动标签", "confidence": 0.7},
                    ]
                },
                ensure_ascii=False,
            )
        }

    monkeypatch.setattr("gw.settings.chat.complete_messages", complete)
    with TestClient(create_app()) as client:
        accepted = _submit(client, {"asset_ids": ["asset_manual", "asset_flaky"]}, key="partial-1")
        assert accepted.status_code == 202, accepted.text
        job = _wait_job(client, accepted.json()["job_id"])
        assert job["status"] == "failed", job
        assert job["error_code"] == "CONTENT_LABEL_FAILED"
        assert job["phase"] == "tagging_failed"
        assert job["result"]["failed"] == 1
        assert job["result"]["generated"] == 1
        assert "asset_manual" in job["result"]["completed_ids"]
        assert {"asset_id": "asset_flaky", "error_code": "VLM_OUTPUT_INVALID"} in job["result"]["errors"]
        manual = {item["label"]: item for item in _labels(client, "asset_manual")["content_labels"]}
        assert manual["人工确认"]["status"] == "confirmed"
        assert manual["人工拒绝"]["status"] == "rejected"
        assert manual["新自动标签"]["status"] == "auto"
        assert _labels(client, "asset_flaky")["content_labels"] == []
        assert state["calls"] == 2

        state["flaky_ok"] = True
        retried = _operate(client, job["job_id"], "retry")
        assert retried.status_code == 200, retried.text
        done = _wait_job(client, job["job_id"])
        assert done["status"] == "succeeded", done
        assert done["result"]["failed"] == 0
        assert state["calls"] == 3
        flaky_labels = _labels(client, "asset_flaky")["content_labels"]
        assert {item["label"] for item in flaky_labels} == {"人工确认", "新自动标签"}
        manual_after = {item["label"]: item for item in _labels(client, "asset_manual")["content_labels"]}
        assert manual_after["人工确认"]["status"] == "confirmed"
        assert manual_after["人工拒绝"]["status"] == "rejected"


def test_pause_blocks_worker_and_resume_continues(runtime, monkeypatch):
    root = runtime
    _write_image(root / "a.png", color=(1, 1, 1))
    _write_image(root / "b.png", color=(2, 2, 2))
    _seed(
        {
            "asset_a": _asset(root, "asset_a", "a.png"),
            "asset_b": _asset(root, "asset_b", "b.png"),
        }
    )
    _configure(root)
    second_started = threading.Event()
    release_second = threading.Event()
    calls = []

    def responder(_index, _provider, _messages):
        calls.append("call")
        if len(calls) == 2:
            second_started.set()
            release_second.wait(timeout=5)
        return {"tags": [{"label": "标签", "confidence": 0.5}]}

    _mock_model(monkeypatch, responder)
    with TestClient(create_app()) as client:
        accepted = _submit(client, {"asset_ids": ["asset_a", "asset_b"]}, key="pause-1")
        assert accepted.status_code == 202, accepted.text
        job_id = accepted.json()["job_id"]
        deadline = time.monotonic() + 5
        while time.monotonic() < deadline and not _labels(client, "asset_a")["content_labels"]:
            time.sleep(0.02)
        assert _labels(client, "asset_a")["content_labels"]
        assert second_started.wait(timeout=5)
        paused = _operate(client, job_id, "pause")
        assert paused.status_code == 200, paused.text
        release_second.set()
        deadline = time.monotonic() + 5
        while time.monotonic() < deadline:
            current = client.get(BASE + "/workspace-jobs/" + job_id, headers=EDITOR).json()["job"]
            if current["status"] == "paused" and current["version"] >= paused.json()["job"]["version"]:
                break
            time.sleep(0.02)
        current = client.get(BASE + "/workspace-jobs/" + job_id, headers=EDITOR).json()["job"]
        assert current["status"] == "paused", current
        resumed = _operate(client, job_id, "resume")
        assert resumed.status_code == 200, resumed.text
        job = _wait_job(client, job_id)
        assert job["status"] == "succeeded", job
        assert len(calls) == 2
        assert _labels(client, "asset_b")["content_labels"]


def test_cancel_stops_worker_without_writes(runtime, monkeypatch):
    root = runtime
    _write_image(root / "a.png", color=(3, 3, 3))
    _seed({"asset_a": _asset(root, "asset_a", "a.png")})
    _configure(root)
    started = threading.Event()
    release = threading.Event()

    def responder(_index, _provider, _messages):
        started.set()
        release.wait(timeout=5)
        return {"tags": [{"label": "标签", "confidence": 0.5}]}

    _mock_model(monkeypatch, responder)
    with TestClient(create_app()) as client:
        accepted = _submit(client, {"asset_ids": ["asset_a"]}, key="cancel-1")
        assert accepted.status_code == 202, accepted.text
        job_id = accepted.json()["job_id"]
        assert started.wait(timeout=5)
        cancelled = _operate(client, job_id, "cancel")
        assert cancelled.status_code == 200, cancelled.text
        release.set()
        job = _wait_job(client, job_id)
        assert job["status"] == "cancelled", job
        assert _labels(client, "asset_a")["content_labels"] == []


def test_rate_limit_interval_and_single_in_flight(runtime, monkeypatch):
    root = runtime
    _write_image(root / "a.png", color=(4, 4, 4))
    _write_image(root / "b.png", color=(5, 5, 5))
    _seed(
        {
            "asset_a": _asset(root, "asset_a", "a.png"),
            "asset_b": _asset(root, "asset_b", "b.png"),
        }
    )
    _configure(root)
    monkeypatch.setenv(jobs.CONTENT_LABEL_MIN_INTERVAL_ENV, "1000")
    clock = {"now": 0.0}
    sleeps = []
    monkeypatch.setattr(jobs, "_content_label_clock", lambda: clock["now"])

    def fake_sleep(seconds):
        sleeps.append(round(seconds, 3))
        clock["now"] += seconds

    monkeypatch.setattr(jobs, "_content_label_sleep", fake_sleep)
    in_flight = {"current": 0, "max": 0}

    def responder(_index, _provider, _messages):
        in_flight["current"] += 1
        in_flight["max"] = max(in_flight["max"], in_flight["current"])
        in_flight["current"] -= 1
        return {"tags": [{"label": "标签", "confidence": 0.5}]}

    calls = _mock_model(monkeypatch, responder)
    with TestClient(create_app()) as client:
        accepted = _submit(client, {"asset_ids": ["asset_a", "asset_b"]}, key="rate-1")
        assert accepted.status_code == 202, accepted.text
        job = _wait_job(client, accepted.json()["job_id"])
        assert job["status"] == "succeeded", job
        assert len(calls) == 2
        assert in_flight["max"] == 1
        assert sleeps == [0.2, 0.2, 0.2, 0.2, 0.2]
        assert clock["now"] >= 1.0

    assert jobs._configured_content_label_interval() == 1000
    monkeypatch.setenv(jobs.CONTENT_LABEL_MIN_INTERVAL_ENV, "999999")
    assert jobs._configured_content_label_interval() == jobs.CONTENT_LABEL_MIN_INTERVAL_DEFAULT_MS
    monkeypatch.setenv(jobs.CONTENT_LABEL_MIN_INTERVAL_ENV, "abc")
    assert jobs._configured_content_label_interval() == jobs.CONTENT_LABEL_MIN_INTERVAL_DEFAULT_MS


def test_auto_trigger_skips_when_disabled_without_model_call(runtime, monkeypatch):
    root = runtime
    _write_image(root / "a.png", color=(6, 6, 6))
    _seed({"asset_a": _asset(root, "asset_a", "a.png")})
    _configure(root, auto_enabled=False)
    calls = _mock_model(monkeypatch, lambda *_args: pytest.fail("auto 关闭不得调用模型"))
    token = "qin726-editor"  # noqa: S105  # 测试用例固定占位凭据或常量，非真实密钥
    auth = jobs.AuthContext(
        role="editor",
        subject="local:" + hashlib.sha256(token.encode("utf-8")).hexdigest()[:32],
        mode="local",
        identity_domain="local_dev",
    )
    accepted = jobs.service().submit(
        "content_labels",
        {
            "roots": [storage.root_identity_id(root.resolve())],
            "asset_ids": ["asset_a"],
            "provider_id": "provider-local",
            "model": MODEL,
            "prompt": "标签",
            "trigger": "auto",
            "min_interval_ms": 0,
        },
        auth,
        "auto-disabled-1",
    )
    with TestClient(create_app()) as client:
        job = _wait_job(client, accepted["job_id"])
        assert job["status"] == "succeeded", job
        assert job["result"]["skipped"] == 1
        assert {"asset_id": "asset_a", "error_code": "VLM_AUTO_DISABLED"} in job["result"]["errors"]
        assert calls == []
        assert _labels(client, "asset_a")["content_labels"] == []

    with pytest.raises(CleanroomException) as exc:
        jobs.service().submit(
            "content_labels",
            {
                "roots": [storage.root_identity_id(root.resolve())],
                "asset_ids": ["asset_a"],
                "provider_id": "provider-local",
                "model": MODEL,
                "prompt": "标签",
                "trigger": "manual",
                "min_interval_ms": 60001,
            },
            auth,
            "bad-interval-1",
        )
    assert exc.value.code == "INVALID_REQUEST"
