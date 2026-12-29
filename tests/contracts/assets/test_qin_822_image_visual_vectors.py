"""QIN-822（#1191）：本地 FP16 ONNX 多模态引擎、图片视觉向量索引与字面标签搜索契约。"""

from __future__ import annotations

import builtins
import contextlib
import hashlib
import io
import json
import sys
import threading
import time
from pathlib import Path
from types import SimpleNamespace
from urllib.parse import urlparse

import numpy as np
import pytest
from fastapi.testclient import TestClient
from PIL import Image

from gw.api import routes_asset_registry
from gw.api.app import create_app
from gw.asset_registry import embedder as embedder_mod
from gw.asset_registry import index_jobs
from gw.asset_registry import repository as repo
from gw.asset_registry import store as registry_store
from gw.core import storage
from gw.core.sqlite_vec_engine import SQLiteVecEngine

AUTH = {"Authorization": "Bearer cleanroom-test", "X-User-Role": "editor"}


@pytest.fixture(autouse=True)
def _clean_registry_caches():
    repo._REGISTRY_SNAPSHOT_CACHE = None
    repo._SNAPSHOT_PATHS_CACHE = None
    repo._REMOVED_ROOTS_CACHE = None
    registry_store.close_cached_writers()
    yield
    with contextlib.suppress(Exception):  # fixture 清理阶段忽略后台下载停止异常
        routes_asset_registry.shutdown_model_downloads(timeout=1.0)
    registry_store.close_cached_writers()
    repo._REGISTRY_SNAPSHOT_CACHE = None
    repo._SNAPSHOT_PATHS_CACHE = None
    repo._REMOVED_ROOTS_CACHE = None


def _make_fake_onnx_dir(
    data_root: Path, *, mode: str = "combined", version: str = "onnx-fp16-testver001"
) -> Path:
    model_dir = embedder_mod.onnx_model_dir(data_root)
    model_dir.mkdir(parents=True, exist_ok=True)
    vocab_tokens = [
        "[PAD]",
        "[UNK]",
        "[CLS]",
        "[SEP]",
        "兔",
        "子",
        "白",
        "色",
        "bun",
        "##ny",
        "cat",
    ]
    (model_dir / "vocab.txt").write_text("\n".join(vocab_tokens) + "\n", encoding="utf-8")
    (model_dir / "config.json").write_text(
        json.dumps({"projection_dim": 512, "text_config": {"max_position_embeddings": 52}}),
        encoding="utf-8",
    )
    (model_dir / "preprocessor_config.json").write_text(
        json.dumps(
            {
                "size": {"height": 224, "width": 224},
                "image_mean": [0.48145466, 0.4578275, 0.40821073],
                "image_std": [0.26862954, 0.26130258, 0.27577711],
                "rescale_factor": 1.0 / 255.0,
            }
        ),
        encoding="utf-8",
    )
    if mode == "combined":
        (model_dir / "model_fp16.onnx").write_bytes(b"fake-onnx-fp16-weights")
    else:
        (model_dir / "vision_model_fp16.onnx").write_bytes(b"fake-vision-fp16")
        (model_dir / "text_model_fp16.onnx").write_bytes(b"fake-text-fp16")
    (model_dir / "manifest.json").write_text(
        json.dumps(
            {
                "model_id": embedder_mod.DEFAULT_MODEL_ID,
                "precision": "fp16",
                "version": version,
                "files": {},
            }
        ),
        encoding="utf-8",
    )
    return model_dir


def _install_fake_onnx(
    monkeypatch,
    *,
    fail_init: bool = False,
    fail_run: bool = False,
    ort_version: str = "fake-ort-1",
    torch_absent: bool = True,
) -> dict:
    records: dict = {"providers": [], "graph_levels": [], "init_calls": 0, "run_calls": 0}

    class _FakeIO:
        def __init__(self, name: str, type_str: str):
            self.name = name
            self.type = type_str

    class _FakeSession:
        def __init__(self, path: str, sess_options=None, providers=None):
            records["init_calls"] += 1
            records["graph_levels"].append(
                getattr(sess_options, "graph_optimization_level", None)
            )
            if fail_init:
                raise RuntimeError("simulated session init crash with /secret/path")
            self.providers = list(providers or ["CPUExecutionProvider"])
            records["providers"].append(self.providers)

        def get_providers(self):
            return self.providers

        def get_inputs(self):
            return [
                _FakeIO("input_ids", "tensor(int64)"),
                _FakeIO("attention_mask", "tensor(int64)"),
                _FakeIO("pixel_values", "tensor(float16)"),
            ]

        def get_outputs(self):
            return [
                _FakeIO("text_embeds", "tensor(float16)"),
                _FakeIO("image_embeds", "tensor(float16)"),
            ]

        def run(self, output_names, feed):
            records["run_calls"] += 1
            if fail_run:
                raise RuntimeError("simulated inference crash with /secret/path")
            out = output_names[0]
            if out == "text_embeds":
                assert feed["input_ids"].dtype == np.int64
                vec = np.zeros((1, 512), dtype=np.float16)
                vec[0, 0] = 1.0
                return [vec]
            assert out == "image_embeds"
            assert feed["pixel_values"].dtype == np.float16
            batch = feed["pixel_values"].shape[0]
            vec = np.zeros((batch, 512), dtype=np.float16)
            vec[:, 1] = 1.0
            return [vec]

    fake_ort = SimpleNamespace(
        __version__=ort_version,
        SessionOptions=lambda: SimpleNamespace(graph_optimization_level=None),
        GraphOptimizationLevel=SimpleNamespace(ORT_ENABLE_BASIC=77, ORT_ENABLE_ALL=99),
        InferenceSession=_FakeSession,
        get_available_providers=lambda: [
            "DmlExecutionProvider",
            "CUDAExecutionProvider",
            "CPUExecutionProvider",
        ],
    )
    real_import = builtins.__import__

    def _hook(name, *args, **kwargs):
        if torch_absent and name == "torch":
            raise ModuleNotFoundError("torch intentionally absent")
        if name == "onnxruntime":
            return fake_ort
        return real_import(name, *args, **kwargs)

    monkeypatch.setattr(builtins, "__import__", _hook)
    return records


def test_ac1_list_assets_search_matches_chinese_tag_names_and_content_labels():
    with TestClient(create_app()) as client:
        imp = client.post(
            "/api/asset-registry/assets/import",
            headers=AUTH,
            json={
                "items": [
                    {"name": "BunnySitting.jpg", "kind": "image"},
                    {"name": "BallerinaBunny.png", "kind": "image"},
                    {"name": "RejectedDog.png", "kind": "image"},
                ]
            },
        )
        assert imp.status_code == 200
        assets = imp.json()["assets"]
        bunny_id = assets[0]["asset_id"]
        ballerina_id = assets[1]["asset_id"]
        rejected_id = assets[2]["asset_id"]

        tag_resp = client.post(
            "/api/asset-registry/assets/tags",
            headers=AUTH,
            json={"asset_ids": [bunny_id], "tags": ["兔子"]},
        )
        assert tag_resp.status_code == 200

        def _inject_content_labels(raw):
            raw["assets"][ballerina_id]["content_labels"] = [
                {
                    "label": "白色卡通兔子",
                    "source": "auto",
                    "confidence": 0.92,
                    "status": "auto",
                    "model": "test-vlm",
                    "updated_at": "2026-12-28T00:00:00Z",
                }
            ]
            raw["assets"][rejected_id]["content_labels"] = [
                {
                    "label": "兔子",
                    "source": "manual",
                    "confidence": 1.0,
                    "status": "rejected",
                    "model": None,
                    "updated_at": "2026-12-28T00:00:00Z",
                }
            ]

        repo.state().mutate(_inject_content_labels)

        res = client.get("/api/asset-registry/assets", headers=AUTH, params={"search": "兔子"})
        assert res.status_code == 200
        hit_ids = {item["asset_id"] for item in res.json()["assets"]}
        assert bunny_id in hit_ids
        assert ballerina_id in hit_ids
        assert rejected_id not in hit_ids


def test_ac2_wordpiece_tokenizer_and_cpu_only_onnx_fp16_backend(monkeypatch, tmp_path):
    model_dir = _make_fake_onnx_dir(tmp_path, mode="combined")
    tok = embedder_mod._ChineseClipWordPieceTokenizer(model_dir / "vocab.txt")
    ids, mask = tok.encode("白色兔子 Bunny")
    assert ids[0] == tok.cls_id
    assert ids[-1] == tok.sep_id
    assert mask == [1] * len(ids)
    assert tok.vocab["兔"] in ids
    assert tok.vocab["子"] in ids
    assert tok.vocab["bun"] in ids
    assert tok.vocab["##ny"] in ids

    records = _install_fake_onnx(monkeypatch)
    embedder_mod.reset_onnx_probe_cache(tmp_path)
    embedder = embedder_mod.LocalMultimodalEmbedder(data_root=tmp_path)
    # 后端加载前即解析真实 ONNX 版本，禁止把 "main" 占位当目标版本
    assert embedder.resolved_model_version == "onnx-fp16-testver001"
    assert embedder.device is None

    text_vec = embedder.encode_text("兔子")
    assert len(text_vec) == 512
    assert pytest.approx(text_vec[0], abs=1e-4) == 1.0
    assert records["providers"][0] == ["CPUExecutionProvider"]
    assert records["graph_levels"][0] == 77  # ORT_ENABLE_BASIC

    img1 = Image.new("RGB", (64, 48), (255, 255, 255))
    img2 = Image.new("RGB", (32, 32), (240, 200, 200))
    img_vecs = embedder.encode_images([img1, img2], batch_size=2)
    assert len(img_vecs) == 2
    assert pytest.approx(img_vecs[0][1], abs=1e-4) == 1.0
    # PM 裁决 P3-A：文本与图像统一纯 CPU（替换原 DmlExecutionProvider 优先断言）
    assert all(prov == ["CPUExecutionProvider"] for prov in records["providers"])
    assert all(level == 77 for level in records["graph_levels"])
    assert embedder.device == "cpu"
    assert embedder.model_version == "onnx-fp16-testver001"

    embedder.release_vision_session()
    assert embedder._backend._vision_session is None
    assert embedder._backend._text_session is not None
    embedder.close()


def test_ac2_onnx_session_and_inference_errors_are_normalized(tmp_path):
    model_dir = _make_fake_onnx_dir(tmp_path, mode="combined")
    files = embedder_mod._resolve_onnx_model_files(model_dir)
    assert files is not None
    preprocessor = json.loads((model_dir / "preprocessor_config.json").read_text(encoding="utf-8"))
    assert preprocessor["size"]["height"] == 224

    class _RaisingSession:
        def __init__(self, *args, **kwargs):
            raise RuntimeError("init crash with /private/key")

    raising_init_ort = SimpleNamespace(
        SessionOptions=lambda: SimpleNamespace(graph_optimization_level=None),
        GraphOptimizationLevel=SimpleNamespace(ORT_ENABLE_BASIC=77, ORT_ENABLE_ALL=99),
        InferenceSession=_RaisingSession,
    )
    backend = embedder_mod._OnnxChineseClipBackend(
        model_dir=model_dir, files=files, device="cpu", ort=raising_init_ort, np=np
    )
    with pytest.raises(embedder_mod.EmbeddingUnavailableError) as exc_info:
        backend.encode_text("兔子")
    assert "ONNX_SESSION_INIT_FAILED" in str(exc_info.value)
    assert "/private/key" not in str(exc_info.value)

    class _RaisingRunSession:
        def __init__(self, *args, **kwargs):
            pass

        def get_inputs(self):
            return []

        def get_outputs(self):
            return [SimpleNamespace(name="text_embeds")]

        def run(self, output_names, feed):
            raise RuntimeError("inference crash with /private/key")

    raising_run_ort = SimpleNamespace(
        SessionOptions=lambda: SimpleNamespace(graph_optimization_level=None),
        GraphOptimizationLevel=SimpleNamespace(ORT_ENABLE_BASIC=77, ORT_ENABLE_ALL=99),
        InferenceSession=_RaisingRunSession,
    )
    backend2 = embedder_mod._OnnxChineseClipBackend(
        model_dir=model_dir, files=files, device="cpu", ort=raising_run_ort, np=np
    )
    with pytest.raises(embedder_mod.EmbeddingUnavailableError) as exc_info2:
        backend2.encode_text("兔子")
    assert "ONNX_INFERENCE_FAILED" in str(exc_info2.value)
    assert "/private/key" not in str(exc_info2.value)


class _DownloadResp:
    def __init__(self, status_code: int, headers: dict, data: bytes = b""):
        self.status_code = status_code
        self.headers = headers
        self.data = data


class _DownloadStreamCtx:
    def __init__(self, resp: _DownloadResp):
        self.resp = resp

    def __enter__(self):
        return self.resp

    def __exit__(self, *args):
        return False


class _FakeDownloadStreamResp(_DownloadResp):
    def iter_bytes(self, chunk_size):
        step = 4
        for start in range(0, len(self.data), step):
            yield self.data[start : start + step]


class _FakeDownloadClient:
    def __init__(
        self,
        payloads: dict,
        *,
        host_fail: dict | None = None,
        redirect_to: dict | None = None,
        raise_head: BaseException | None = None,
    ):
        self.payloads = payloads
        self.host_fail = host_fail or {}
        self.redirect_to = redirect_to or {}
        self.raise_head = raise_head
        self.requests: list[tuple[str, str]] = []

    def _payload(self, url: str):
        for suffix, data in sorted(
            self.payloads.items(), key=lambda item: -len(item[0])
        ):
            if url.endswith(suffix):
                return data
        return None

    def head(self, url: str, headers=None):
        self.requests.append(("HEAD", url))
        if self.raise_head is not None:
            raise self.raise_head
        host = urlparse(url).hostname or ""
        if host in self.host_fail:
            return _DownloadResp(self.host_fail[host], {})
        target = self.redirect_to.get(host)
        if target:
            return _DownloadResp(302, {"location": target})
        data = self._payload(url)
        if data is None:
            return _DownloadResp(404, {})
        return _DownloadResp(200, {"content-length": str(len(data))})

    def stream(self, method: str, url: str, headers=None):
        self.requests.append((method, url))
        data = self._payload(url)
        if data is None:
            return _DownloadStreamCtx(_FakeDownloadStreamResp(404, {}, b""))
        return _DownloadStreamCtx(
            _FakeDownloadStreamResp(
                200, {"content-length": str(len(data))}, data
            )
        )


def test_ac3_download_mirror_presets_progress_and_safety(monkeypatch, tmp_path):
    with pytest.raises(ValueError):
        embedder_mod._validate_download_endpoint("http://example.com")
    with pytest.raises(ValueError):
        embedder_mod._validate_download_endpoint("https://user:pass@example.com")
    with pytest.raises(ValueError):
        embedder_mod._validate_download_endpoint("https://127.0.0.1")
    with pytest.raises(ValueError):
        embedder_mod._validate_download_endpoint("https://localhost")
    with pytest.raises(ValueError):
        embedder_mod._validate_download_endpoint("https://10.0.0.5")
    with pytest.raises(ValueError):
        embedder_mod._validate_download_endpoint("https://example.com/a/../b")
    with pytest.raises(ValueError):
        embedder_mod._validate_download_endpoint("https://example.com/path?q=1")
    assert embedder_mod._validate_download_endpoint("https://example.com/") == "https://example.com"
    assert embedder_mod._resolve_onnx_download_bases("hf-mirror") == ["https://hf-mirror.com"]
    assert embedder_mod._resolve_onnx_download_bases("huggingface") == ["https://huggingface.co"]
    with pytest.raises(ValueError):
        embedder_mod._resolve_onnx_download_bases("https://custom.example")

    monkeypatch.setenv("HF_ENDPOINT", "https://user:pass@example.com")
    assert embedder_mod._resolve_onnx_download_bases("auto") == [
        "https://hf-mirror.com",
        "https://huggingface.co",
    ]
    monkeypatch.setenv("HF_ENDPOINT", "http://example.com")
    assert embedder_mod._resolve_onnx_download_bases("auto") == [
        "https://hf-mirror.com",
        "https://huggingface.co",
    ]
    monkeypatch.setenv("HF_ENDPOINT", "https://hf-mirror.com/")
    assert embedder_mod._resolve_onnx_download_bases("auto") == [
        "https://hf-mirror.com",
        "https://huggingface.co",
    ]
    monkeypatch.delenv("HF_ENDPOINT", raising=False)

    payloads = {
        "config.json": b'{"projection_dim": 512}',
        "preprocessor_config.json": b'{"size": {"height": 224, "width": 224}}',
        "vocab.txt": b"[PAD]\n[UNK]\n[CLS]\n[SEP]\n",
        "onnx/model_fp16.onnx": b"onnx-fp16-binary-content" * 32,
    }
    full_total = sum(len(data) for data in payloads.values())
    progress_events: list[dict] = []
    client = _FakeDownloadClient(payloads, host_fail={"hf-mirror.com": 502})
    res = embedder_mod.download_onnx_model_weights(
        data_root=tmp_path,
        mirror="auto",
        progress_callback=progress_events.append,
        http_client=client,
    )
    assert res["precision"] == "fp16"
    assert res["mirror"] == "https://huggingface.co"
    assert "path" not in res
    assert any("hf-mirror.com" in url for _m, url in client.requests)
    assert any("huggingface.co" in url for _m, url in client.requests)
    assert progress_events
    # HEAD 真实总字节：从首个进度事件起 total_bytes 即为 4 文件总字节，绝不提前假 100%
    assert all(event["total_bytes"] == full_total for event in progress_events)
    downloaded = [event["downloaded_bytes"] for event in progress_events]
    assert downloaded == sorted(downloaded)
    assert downloaded[-1] == full_total
    assert not any(
        event["total_bytes"] == event["downloaded_bytes"] < full_total
        for event in progress_events
    )
    status = embedder_mod.onnx_model_status(tmp_path)
    assert status["weights_cached"] is True
    assert status["version"] == res["version"]

    # 跳转目标不受信任必须失败关闭
    redirect_client = _FakeDownloadClient(
        payloads, redirect_to={"huggingface.co": "https://evil.example/steal"}
    )
    with pytest.raises(embedder_mod.ModelDownloadError) as exc_info:
        embedder_mod.download_onnx_model_weights(
            data_root=tmp_path / "redirect-root",
            mirror="huggingface",
            http_client=redirect_client,
        )
    assert exc_info.value.error_code == "REDIRECT_BLOCKED"

    # 底层异常脱敏（不得回传本机路径）
    secret_client = _FakeDownloadClient(
        payloads, raise_head=OSError("C:/Users/secret/private-key")
    )
    with pytest.raises(embedder_mod.ModelDownloadError) as exc_info2:
        embedder_mod.download_onnx_model_weights(
            data_root=tmp_path / "err-root",
            mirror="huggingface",
            http_client=secret_client,
        )
    assert "secret" not in str(exc_info2.value)
    assert "C:" not in str(exc_info2.value)

    # 取消：清理临时目录且不产生目标目录
    cancel_root = tmp_path / "cancel-root"
    calls = {"n": 0}

    def _cancel_check():
        calls["n"] += 1
        if calls["n"] >= 3:
            raise embedder_mod.ModelDownloadCancelled()

    with pytest.raises(embedder_mod.ModelDownloadCancelled):
        embedder_mod.download_onnx_model_weights(
            data_root=cancel_root,
            mirror="huggingface",
            http_client=_FakeDownloadClient(payloads),
            cancel_check=_cancel_check,
        )
    cache_root = cancel_root / "models" / "embeddings"
    assert not embedder_mod.onnx_model_dir(cancel_root).exists()
    assert not [p for p in cache_root.iterdir() if p.name.startswith(".onnx-dl-")]


def _write_model_tree_at(model_dir: Path, version: str = "onnx-fp16-mockver001") -> None:
    model_dir.mkdir(parents=True, exist_ok=True)
    files_meta = {}
    for remote, local in embedder_mod.ONNX_DOWNLOAD_FILES:
        path = model_dir / local
        payload = f"fake-{local}".encode()
        path.write_bytes(payload)
        files_meta[local] = {
            "remote_path": remote,
            "size_bytes": len(payload),
            "sha256": hashlib.sha256(payload).hexdigest(),
        }
    (model_dir / "manifest.json").write_text(
        json.dumps(
            {
                "model_id": embedder_mod.DEFAULT_MODEL_ID,
                "precision": "fp16",
                "version": version,
                "files": files_meta,
            }
        ),
        encoding="utf-8",
    )


def _write_fake_model_tree(data_root: Path, version: str = "onnx-fp16-mockver001") -> None:
    _write_model_tree_at(embedder_mod.onnx_model_dir(data_root), version)


def test_ac3_status_fields_follow_real_probe_positive_and_failure(monkeypatch):
    data_root = storage.data_root()
    _make_fake_onnx_dir(data_root)
    embedder_mod.reset_onnx_probe_cache(data_root)
    _install_fake_onnx(monkeypatch, ort_version="fake-ort-ok")
    with TestClient(create_app()) as client:
        resp = client.get("/api/asset-registry/shot-vectors/status", headers=AUTH)
        assert resp.status_code == 200
        body = resp.json()
        assert body["onnx_ready"] is True
        assert body["ready"] is True
        assert body["runtime_backend"] == "onnx"
        assert body["device"] == "cpu"
        assert body["onnx_error_code"] is None
        assert "ONNX FP16" in body["message"]

    # 权重缓存存在但真实会话初始化失败：必须如实报不可用，不得假就绪
    embedder_mod.reset_onnx_probe_cache(data_root)
    _install_fake_onnx(monkeypatch, fail_init=True, ort_version="fake-ort-bad")
    status = repo.shot_vector_model_status()
    assert status["weights_cached"] is True
    assert status["onnx_ready"] is False
    assert status["ready"] is False
    assert status["runtime_backend"] == "none"
    assert status["device"] is None
    assert status["onnx_error_code"] == "ONNX_PROBE_FAILED"
    with TestClient(create_app()) as client:
        resp = client.get("/api/asset-registry/shot-vectors/status", headers=AUTH)
        assert resp.status_code == 200
        body = resp.json()
        assert body["onnx_ready"] is False
        assert body["ready"] is False
        assert "不可用" in body["message"]
        assert "secret" not in body["message"]


def test_ac3_download_api_lifecycle_persistence_idempotency_and_status(monkeypatch):
    gate = threading.Event()
    started: list[str] = []

    def fake_download(
        *,
        data_root=None,
        mirror="auto",
        progress_callback=None,
        cancel_check=None,
        **_kwargs,
    ):
        started.append(mirror)
        if progress_callback is not None:
            progress_callback(
                {
                    "file": "config.json",
                    "file_index": 1,
                    "file_count": 4,
                    "downloaded_bytes": 11,
                    "total_bytes": 120,
                    "mirror": "https://hf-mirror.com",
                }
            )
        if cancel_check is not None:
            cancel_check()
        while not gate.wait(0.02):
            if cancel_check is not None:
                cancel_check()
        _write_fake_model_tree(Path(data_root))
        return {
            "model_id": embedder_mod.DEFAULT_MODEL_ID,
            "precision": "fp16",
            "version": "onnx-fp16-mockver001",
            "mirror": "https://hf-mirror.com",
            "downloaded_bytes": 120,
            "total_bytes": 120,
        }

    monkeypatch.setattr(embedder_mod, "download_onnx_model_weights", fake_download)
    monkeypatch.setattr(
        embedder_mod,
        "probe_onnx_runtime",
        lambda data_root=None, use_cache=True: {
            "ok": True,
            "error_code": None,
            "version": "onnx-fp16-mockver001",
            "ort_version": "fake",
            "backend": "onnx",
            "device": "cpu",
            "session_config": "ORT_ENABLE_BASIC",
        },
    )
    with TestClient(create_app()) as client:
        # 无任务取消入口明确 404
        missing = client.delete("/api/asset-registry/shot-vectors/download", headers=AUTH)
        assert missing.status_code == 404
        assert missing.json()["detail"]["code"] == "DOWNLOAD_JOB_NOT_FOUND"
        # 任意自定义 https 镜像被拒绝
        bad = client.post(
            "/api/asset-registry/shot-vectors/download",
            headers=AUTH,
            json={"mirror": "https://evil.example/weights"},
        )
        assert bad.status_code == 400

        ok = client.post(
            "/api/asset-registry/shot-vectors/download",
            headers=AUTH,
            json={"mirror": "hf-mirror"},
        )
        assert ok.status_code == 202
        job = ok.json()["download_job"]
        assert job["job_id"].startswith("model-dl-")
        assert job["attempt"] == 1
        assert job["status"] == "running"

        # 运行中幂等：同一 job 不启动第二线程
        dup = client.post(
            "/api/asset-registry/shot-vectors/download",
            headers=AUTH,
            json={"mirror": "hf-mirror"},
        )
        assert dup.status_code == 202
        assert dup.json()["download_job"]["job_id"] == job["job_id"]
        assert dup.json()["download_job"]["attempt"] == 1
        assert len(started) == 1

        job_path = storage.data_root() / "models" / "embeddings" / ".onnx-download" / "job.json"
        assert job_path.is_file()
        persisted = json.loads(job_path.read_text(encoding="utf-8"))
        assert persisted["job_id"] == job["job_id"]
        assert persisted["attempt"] == 1

        gate.set()
        deadline = time.time() + 5.0
        body = {}
        while time.time() < deadline:
            st = client.get("/api/asset-registry/shot-vectors/status", headers=AUTH)
            assert st.status_code == 200
            body = st.json()
            if (body.get("download_job") or {}).get("status") == "completed":
                break
            time.sleep(0.02)
        assert "image_vector_count" in body
        done = body["download_job"]
        assert done["status"] == "completed"
        assert done["version"] == "onnx-fp16-mockver001"
        assert done["downloaded_bytes"] == 120
        assert done["error"] is None and done["error_code"] is None

        # 已完成且目录校验通过：POST 返回同一任务快照，不重复下载
        idem = client.post(
            "/api/asset-registry/shot-vectors/download",
            headers=AUTH,
            json={"mirror": "hf-mirror"},
        )
        assert idem.status_code == 202
        assert idem.json()["download_job"]["job_id"] == job["job_id"]
        assert idem.json()["download_job"]["attempt"] == 1
        assert len(started) == 1

        # 模拟新进程冷读：清内存恢复标记后仍从 job.json 读到同一终态
        routes_asset_registry._MODEL_DOWNLOAD_RECOVERED.discard(
            str(storage.data_root().resolve())
        )
        cold = client.get("/api/asset-registry/shot-vectors/status", headers=AUTH)
        assert cold.status_code == 200
        assert cold.json()["download_job"]["job_id"] == job["job_id"]
        assert cold.json()["download_job"]["status"] == "completed"

        # 终态任务不可取消
        conflict = client.delete("/api/asset-registry/shot-vectors/download", headers=AUTH)
        assert conflict.status_code == 409
        assert conflict.json()["detail"]["code"] == "DOWNLOAD_JOB_NOT_CANCELLABLE"


def test_ac3_download_cancel_endpoint_idempotent_and_retry_attempt(monkeypatch):
    gate = threading.Event()
    started: list[str] = []

    def fake_download(
        *,
        data_root=None,
        mirror="auto",
        progress_callback=None,
        cancel_check=None,
        **_kwargs,
    ):
        started.append(mirror)
        if cancel_check is not None:
            cancel_check()
        while not gate.wait(0.02):
            if cancel_check is not None:
                cancel_check()
        _write_fake_model_tree(Path(data_root))
        return {
            "model_id": embedder_mod.DEFAULT_MODEL_ID,
            "precision": "fp16",
            "version": "onnx-fp16-mockver001",
            "mirror": "hf-mirror",
            "downloaded_bytes": 50,
            "total_bytes": 50,
        }

    monkeypatch.setattr(embedder_mod, "download_onnx_model_weights", fake_download)
    monkeypatch.setattr(
        embedder_mod,
        "probe_onnx_runtime",
        lambda data_root=None, use_cache=True: {
            "ok": True,
            "error_code": None,
            "version": "onnx-fp16-mockver001",
            "ort_version": "fake",
            "backend": "onnx",
            "device": "cpu",
            "session_config": "ORT_ENABLE_BASIC",
        },
    )
    with TestClient(create_app()) as client:
        ok = client.post(
            "/api/asset-registry/shot-vectors/download",
            headers=AUTH,
            json={"mirror": "hf-mirror"},
        )
        assert ok.status_code == 202
        job = ok.json()["download_job"]
        cancel = client.delete("/api/asset-registry/shot-vectors/download", headers=AUTH)
        assert cancel.status_code == 202
        assert cancel.json()["download_job"]["job_id"] == job["job_id"]

        deadline = time.time() + 5.0
        cancelled = None
        while time.time() < deadline:
            st = client.get("/api/asset-registry/shot-vectors/status", headers=AUTH)
            cancelled = (st.json().get("download_job") or {})
            if cancelled.get("status") == "cancelled":
                break
            time.sleep(0.02)
        assert cancelled is not None
        assert cancelled["status"] == "cancelled"
        assert cancelled["error_code"] == "CANCELLED"
        assert "secret" not in (cancelled.get("error") or "")

        # 幂等取消：再次 DELETE 返回同一快照
        cancel2 = client.delete("/api/asset-registry/shot-vectors/download", headers=AUTH)
        assert cancel2.status_code == 202
        assert cancel2.json()["download_job"]["job_id"] == job["job_id"]
        assert cancel2.json()["download_job"]["status"] == "cancelled"

        # 新请求复用稳定 job_id 且 attempt+1
        gate.set()
        retry = client.post(
            "/api/asset-registry/shot-vectors/download",
            headers=AUTH,
            json={"mirror": "hf-mirror"},
        )
        assert retry.status_code == 202
        retried = retry.json()["download_job"]
        assert retried["job_id"] == job["job_id"]
        assert retried["attempt"] == 2
        deadline = time.time() + 5.0
        final = {}
        while time.time() < deadline:
            st = client.get("/api/asset-registry/shot-vectors/status", headers=AUTH)
            final = st.json().get("download_job") or {}
            if final.get("status") == "completed":
                break
            time.sleep(0.02)
        assert final.get("status") == "completed"
        assert final.get("attempt") == 2
        assert len(started) == 2


def test_ac4_image_vectors_index_reuse_corrupt_isolation_and_rebuild(monkeypatch, tmp_path):
    root_dir = tmp_path / "media_root"
    root_dir.mkdir(parents=True, exist_ok=True)
    img_a = root_dir / "BunnySitting.jpg"
    img_b = root_dir / "BunnyCopy.jpg"
    img_bad = root_dir / "CorruptImage.png"
    Image.new("RGB", (64, 64), (255, 240, 240)).save(img_a, format="JPEG")
    img_b.write_bytes(img_a.read_bytes())
    img_bad.write_bytes(b"not-a-valid-png")

    monkeypatch.setenv("GW_ALLOWED_ROOTS", str(root_dir))
    root_id = storage.root_identity_id(root_dir)
    sha_same = hashlib.sha256(img_a.read_bytes()).hexdigest()

    assets = [
        {
            "asset_id": "ast_img_bunny_1",
            "root_id": root_id,
            "storage_root_id": root_id,
            "canonical_relpath": "BunnySitting.jpg",
            "name": "BunnySitting.jpg",
            "kind": "indexed",
            "sha256": sha_same,
            "tags": [],
            "metadata": {},
            "created_at": "2026-12-28T00:00:00Z",
        },
        {
            "asset_id": "ast_img_bunny_2",
            "root_id": root_id,
            "storage_root_id": root_id,
            "canonical_relpath": "BunnyCopy.jpg",
            "name": "BunnyCopy.jpg",
            "kind": "indexed",
            "sha256": sha_same,
            "tags": [],
            "metadata": {},
            "created_at": "2026-12-28T00:00:01Z",
        },
        {
            "asset_id": "ast_img_corrupt",
            "root_id": root_id,
            "storage_root_id": root_id,
            "canonical_relpath": "CorruptImage.png",
            "name": "CorruptImage.png",
            "kind": "indexed",
            "sha256": "bad-sha",
            "tags": [],
            "metadata": {},
            "created_at": "2026-12-28T00:00:02Z",
        },
    ]

    encode_calls = []

    class _FakeEmbedder:
        model_id = embedder_mod.DEFAULT_MODEL_ID
        model_version = "onnx-fp16-unit01"
        dimensions = 512
        batch_size = 8

        def encode_images(self, images, *, batch_size=None):
            encode_calls.append(len(images))
            out = []
            for _ in images:
                vec = [0.0] * 512
                vec[0] = 1.0
                out.append(tuple(vec))
            return out

        def encode_image(self, image):
            return self.encode_images([image])[0]

        def release_vision_session(self):
            return None

    db_path = storage.data_root() / repo.ASSET_SEARCH_INDEX_FILENAME
    db_path.parent.mkdir(parents=True, exist_ok=True)
    with SQLiteVecEngine(db_path, dimensions=512) as engine:
        if not engine.vector_enabled:
            pytest.skip("当前环境未加载 sqlite-vec 扩展")
        res1 = repo.refresh_asset_image_vectors(engine, [assets[0], assets[2]], embedder=_FakeEmbedder())
        assert res1["images"] == 1
        assert res1["failed"] == 1
        assert engine.image_vector_count() == 1
        assert encode_calls == [1]

        res2 = repo.refresh_asset_image_vectors(engine, [assets[0], assets[1]], embedder=_FakeEmbedder())
        assert res2["skipped"] == 1
        assert res2["reused"] == 1
        assert res2["images"] == 1
        assert encode_calls == [1]
        assert engine.image_vector_count() == 2

        q_vec = [0.0] * 512
        q_vec[0] = 1.0
        matches = engine.search_vectors(q_vec, limit=10)
        assert {m.asset_id for m in matches} == {"ast_img_bunny_1", "ast_img_bunny_2"}

    def _seed(raw):
        for item in assets[:2]:
            raw["assets"][item["asset_id"]] = dict(item)

    repo.state().mutate(_seed)
    repo.set_shot_vector_enabled(True)
    monkeypatch.setattr(repo, "shot_vector_model_status", lambda: {"ready": True})
    repo.rebuild_search_index(sync_vectors=False)
    with SQLiteVecEngine(db_path) as engine:
        assert engine.image_vector_count() == 2
        assert engine.index_metadata() is not None
        assert engine.index_metadata().model_id == embedder_mod.DEFAULT_MODEL_ID

    monkeypatch.setattr(embedder_mod, "LocalMultimodalEmbedder", lambda *a, **kw: _FakeEmbedder())
    with SQLiteVecEngine(db_path) as engine:
        engine.delete_document("ast_img_bunny_1")
        engine.delete_document("ast_img_bunny_2")
        assert engine.image_vector_count() == 0

    with TestClient(create_app()) as client:
        resp = client.post(
            "/api/asset-registry/shot-vectors/jobs",
            headers={**AUTH, "Idempotency-Key": "qin-822-img-job"},
            json={"root_id": root_id},
        )
        assert resp.status_code == 202, resp.text
        job_id = resp.json()["job_id"]
        deadline = time.time() + 5.0
        final_job = None
        while time.time() < deadline:
            poll = client.get(f"/api/asset-registry/workspace-jobs/{job_id}", headers=AUTH)
            assert poll.status_code == 200
            final_job = poll.json().get("job") or poll.json()
            if final_job.get("status") in {"succeeded", "completed", "failed", "cancelled"}:
                break
            time.sleep(0.05)
        assert final_job is not None
        assert final_job["status"] == "succeeded", final_job
        assert int((final_job.get("result") or {}).get("images") or 0) == 2
    with SQLiteVecEngine(db_path) as engine:
        assert engine.image_vector_count() == 2


def _make_asset(root_id: str, asset_id: str, relpath: str, sha256: str, **extra) -> dict:
    asset = {
        "asset_id": asset_id,
        "root_id": root_id,
        "storage_root_id": root_id,
        "canonical_relpath": relpath,
        "name": relpath,
        "kind": "indexed",
        "sha256": sha256,
        "tags": [],
        "metadata": {},
        "created_at": "2026-12-28T00:00:00Z",
    }
    asset.update(extra)
    return asset


class _LazyVersionEmbedder:
    """初始 model_version 为占位 "main"，真实解析版本为 onnx-fp16-newver。"""

    model_id = embedder_mod.DEFAULT_MODEL_ID
    dimensions = 512
    resolved_model_version = "onnx-fp16-newver"
    resolved_dimensions = 512
    batch_size = 8

    def __init__(self, *, fail: bool = False):
        self.model_version = "main"
        self.fail = fail
        self.encode_calls = 0

    def encode_images(self, images, *, batch_size=None):
        self.encode_calls += 1
        self.model_version = self.resolved_model_version
        if self.fail:
            raise RuntimeError("encode failed")
        vec = [0.0] * 512
        vec[2] = 1.0
        return [tuple(vec) for _ in images]

    def encode_image(self, image):
        self.encode_calls += 1
        self.model_version = self.resolved_model_version
        if self.fail:
            raise RuntimeError("encode failed")
        vec = [0.0] * 512
        vec[2] = 1.0
        return tuple(vec)

    def release_vision_session(self):
        return None

    def close(self):
        return None


def test_mixed_version_batch_migrates_once_and_preserves_old_data_on_failure(
    monkeypatch, tmp_path
):
    root_dir = tmp_path / "mixed_root"
    root_dir.mkdir(parents=True, exist_ok=True)
    old1_file = root_dir / "old1.jpg"
    old2_file = root_dir / "old2.png"
    new1_file = root_dir / "new1.png"
    Image.new("RGB", (32, 32), (255, 0, 0)).save(old1_file, format="JPEG")
    Image.new("RGB", (32, 32), (0, 255, 0)).save(old2_file, format="PNG")
    Image.new("RGB", (32, 32), (0, 0, 255)).save(new1_file, format="PNG")
    video_file = root_dir / "clip.mp4"
    video_file.write_bytes(b"fake-video")
    monkeypatch.setenv("GW_ALLOWED_ROOTS", str(root_dir))
    root_id = storage.root_identity_id(root_dir)

    old1_sha = hashlib.sha256(old1_file.read_bytes()).hexdigest()
    old2_sha = hashlib.sha256(old2_file.read_bytes()).hexdigest()
    new1_sha = hashlib.sha256(new1_file.read_bytes()).hexdigest()
    old1 = _make_asset(root_id, "ast_old_1", "old1.jpg", old1_sha)
    old2 = _make_asset(root_id, "ast_old_2", "old2.png", old2_sha)
    new1 = _make_asset(root_id, "ast_new_1", "new1.png", new1_sha)

    db_path = tmp_path / "mixed.sqlite3"
    old_vec1 = [1.0] + [0.0] * 511
    old_vec2 = [0.0, 1.0] + [0.0] * 510
    old_shot_vec = [0.0, 0.0, 1.0] + [0.0] * 509
    new_vec = [0.0] * 512
    new_vec[2] = 1.0

    with SQLiteVecEngine(db_path, dimensions=512) as engine:
        if not engine.vector_enabled:
            pytest.skip("当前环境未加载 sqlite-vec 扩展")
        engine.set_index_metadata(
            model_id=embedder_mod.DEFAULT_MODEL_ID,
            model_version="old-model-v1",
            dimensions=512,
            quantization="float32",
        )
        engine.upsert_image_embeddings(
            [
                {
                    "asset_id": "ast_old_1",
                    "title": "old1.jpg",
                    "content": "image old1.jpg",
                    "content_hash": f"sha256:{old1_sha}",
                    "embedding": old_vec1,
                },
                {
                    "asset_id": "ast_old_2",
                    "title": "old2.png",
                    "content": "image old2.png",
                    "content_hash": f"sha256:{old2_sha}",
                    "embedding": old_vec2,
                },
            ]
        )
        engine.batch_upsert_shots(
            [
                {
                    "asset_id": "ast_video_1",
                    "root_id": root_id,
                    "shot_index": 0,
                    "start_sec": 0.0,
                    "end_sec": 2.0,
                    "content_hash": "shot-old-hash",
                }
            ]
        )
        assert engine.replace_shot_embeddings(
            asset_id="ast_video_1",
            shot_index=0,
            content_hash="shot-old-hash",
            samples=[{"sample_index": 0, "sample_sec": 1.0, "embedding": old_shot_vec}],
        )
        assert engine.image_vector_count() == 2
        assert engine.shot_vector_count() == 1

        # 编码全失败：不得迁移、不得清表，旧图片与镜头向量完整保留
        failing = _LazyVersionEmbedder(fail=True)
        res_fail = repo.refresh_asset_image_vectors(
            engine, [old1, old2, new1], embedder=failing
        )
        assert res_fail == {"images": 0, "reused": 0, "skipped": 0, "failed": 3}
        assert failing.model_version == "onnx-fp16-newver"

    with SQLiteVecEngine(db_path) as reopened:
        meta = reopened.index_metadata()
        assert meta is not None and meta.model_version == "old-model-v1"
        assert reopened.image_vector_count() == 2
        assert reopened.shot_vector_count() == 1
        exported_before = reopened.export_image_embeddings()
        assert {e["asset_id"] for e in exported_before} == {"ast_old_1", "ast_old_2"}

        # 编码成功：批首单事务迁移 + 3 张全部按新模型写入，不误报 skipped
        success = _LazyVersionEmbedder(fail=False)
        res_ok = repo.refresh_asset_image_vectors(
            reopened, [old1, old2, new1], embedder=success
        )
        assert res_ok == {"images": 3, "reused": 0, "skipped": 0, "failed": 0}
        assert success.model_version == "onnx-fp16-newver"

    with SQLiteVecEngine(db_path) as cold:
        meta = cold.index_metadata()
        assert meta is not None
        assert meta.model_id == embedder_mod.DEFAULT_MODEL_ID
        assert meta.model_version == "onnx-fp16-newver"
        assert meta.dimensions == 512
        assert cold._db.execute(
            "SELECT COUNT(*) FROM mvp1_index_metadata"
        ).fetchone()[0] == 1
        assert cold.image_vector_count() == 3
        assert cold.shot_vector_count() == 0
        exported = cold.export_image_embeddings(
            expected_model_id=embedder_mod.DEFAULT_MODEL_ID,
            expected_model_version="onnx-fp16-newver",
            expected_dimensions=512,
        )
        assert {e["asset_id"] for e in exported} == {
            "ast_old_1",
            "ast_old_2",
            "ast_new_1",
        }
        assert all(tuple(e["embedding"]) == tuple(new_vec) for e in exported)

        # 镜头后写：同版本槽兼容，不清空图片向量
        video_asset = _make_asset(
            root_id,
            "ast_video_1",
            "clip.mp4",
            "v" * 64,
            kind="video",
            metadata={
                "video_segments": [
                    {"start_sec": 0.0, "end_sec": 2.0, "tags": ["测试"], "summary": "镜头"}
                ]
            },
        )
        buffer = io.BytesIO()
        Image.new("RGB", (4, 4), (10, 20, 30)).save(buffer, format="PNG")
        png_bytes = buffer.getvalue()
        shot_rows, _skipped = repo._asset_shot_rows(video_asset)
        cold.replace_asset_shots("ast_video_1", shot_rows)
        shot_embedder = _LazyVersionEmbedder(fail=False)
        shot_result = repo.refresh_asset_shot_vectors(
            cold,
            video_asset,
            embedder=shot_embedder,
            frame_decoder=lambda _src, _sec: png_bytes,
        )
        assert shot_result == {"shots": 1, "frames": 1, "failed": 0}
        assert cold.image_vector_count() == 3
        assert cold.shot_vector_count() == 1
        assert cold.index_metadata().model_version == "onnx-fp16-newver"


def test_image_slot_ownership_and_content_hash_invalidation(tmp_path, monkeypatch):
    root_dir = tmp_path / "ownership_root"
    root_dir.mkdir(parents=True, exist_ok=True)
    image_file = root_dir / "bunny.png"
    Image.new("RGB", (16, 16), (200, 100, 50)).save(image_file, format="PNG")
    monkeypatch.setenv("GW_ALLOWED_ROOTS", str(root_dir))
    root_id = storage.root_identity_id(root_dir)
    sha = hashlib.sha256(image_file.read_bytes()).hexdigest()
    asset = _make_asset(root_id, "ast_owned_image", "bunny.png", sha)

    class _ImageEmbedder:
        model_id = embedder_mod.DEFAULT_MODEL_ID
        resolved_model_version = "onnx-fp16-own01"
        resolved_dimensions = 512
        model_version = "onnx-fp16-own01"
        dimensions = 512
        batch_size = 4

        def encode_images(self, images, *, batch_size=None):
            vec = [0.0] * 512
            vec[0] = 1.0
            return [tuple(vec) for _ in images]

        def encode_image(self, image):
            return self.encode_images([image])[0]

        def release_vision_session(self):
            return None

    db_path = tmp_path / "ownership.sqlite3"
    with SQLiteVecEngine(db_path, dimensions=512) as engine:
        if not engine.vector_enabled:
            pytest.skip("当前环境未加载 sqlite-vec 扩展")
        doc = repo._asset_search_document(asset)
        engine.batch_upsert_documents([doc])
        res = repo.refresh_asset_image_vectors(engine, [asset], embedder=_ImageEmbedder())
        assert res["images"] == 1
        assert engine.is_image_owned_slot("ast_owned_image") is True
        assert engine.image_vector_count() == 1
        vector_hash = engine._db.execute(
            "SELECT vector_hash FROM c18_documents WHERE asset_id=?",
            ("ast_owned_image",),
        ).fetchone()[0]
        assert vector_hash is not None

        # 元数据刷新（无向量参数）保留图片向量与映射
        engine.batch_upsert_documents(
            [{"asset_id": "ast_owned_image", "title": "新标题", "content": "新内容"}]
        )
        assert engine.image_vector_count() == 1
        assert engine.is_image_owned_slot("ast_owned_image") is True
        assert (
            engine._db.execute(
                "SELECT vector_hash FROM c18_documents WHERE asset_id=?",
                ("ast_owned_image",),
            ).fetchone()[0]
            == vector_hash
        )

        # 文本向量写入不得覆盖图片自有槽（upsert_document 与 index_document 双入口）
        text_vec = [0.0, 1.0] + [0.0] * 510
        assert (
            engine.upsert_document(
                asset_id="ast_owned_image",
                title="文本标题",
                content="文本内容",
                embedding=text_vec,
            )
            is False
        )
        exported = engine.export_image_embeddings()
        assert len(exported) == 1
        assert exported[0]["embedding"][0] == pytest.approx(1.0)
        assert exported[0]["embedding"][1] == pytest.approx(0.0)

        class _TextBackend:
            model_version = "onnx-fp16-own01"

            def encode_text(self, text):
                return list(text_vec)

            def encode_image(self, image):
                return list(text_vec)

        text_embedder = embedder_mod.LocalMultimodalEmbedder(backend=_TextBackend())
        assert (
            text_embedder.index_document(
                engine,
                asset_id="ast_owned_image",
                title="文档标题",
                content="文档内容",
            )
            is False
        )
        assert engine.image_vector_count() == 1
        assert engine.is_image_owned_slot("ast_owned_image") is True

        # 内容哈希变化：同事务使旧映射与向量槽失效，随后可重算
        engine.batch_upsert_documents(
            [{"asset_id": "ast_owned_image", "title": "文档标题", "content": "文档内容"}],
            image_hashes={"ast_owned_image": "sha256:changed-hash"},
        )
        assert engine.is_image_owned_slot("ast_owned_image") is False
        assert engine.image_vector_count() == 0
        assert (
            engine._db.execute(
                "SELECT vector_hash FROM c18_documents WHERE asset_id=?",
                ("ast_owned_image",),
            ).fetchone()[0]
            is None
        )
        res_again = repo.refresh_asset_image_vectors(
            engine, [asset], embedder=_ImageEmbedder()
        )
        assert res_again["images"] == 1
        assert engine.image_vector_count() == 1

        # covered_image_hashes 需 JOIN c18_vectors 校验向量行真实存在
        covered = engine.covered_image_hashes(
            ["ast_owned_image"],
            expected_model_id=embedder_mod.DEFAULT_MODEL_ID,
            expected_model_version="onnx-fp16-own01",
            expected_dimensions=512,
        )
        assert "ast_owned_image" in covered
        engine._db.execute(
            "DELETE FROM c18_vectors WHERE rowid=("
            "SELECT row_id FROM c18_documents WHERE asset_id=?)",
            ("ast_owned_image",),
        )
        engine._db.commit()
        covered_without_vector = engine.covered_image_hashes(
            ["ast_owned_image"],
            expected_model_id=embedder_mod.DEFAULT_MODEL_ID,
            expected_model_version="onnx-fp16-own01",
            expected_dimensions=512,
        )
        assert "ast_owned_image" not in covered_without_vector

        # 单文档 index_document 在版本不一致时只刷新 FTS，不清表/不改元数据
        engine.upsert_document(
            asset_id="ast_text_doc", title="文档", content="旧内容"
        )
        meta_before = engine.index_metadata()
        class _OtherVersionBackend:
            model_version = "onnx-fp16-other99"

            def encode_text(self, text):
                return [1.0] + [0.0] * 511

            def encode_image(self, image):
                return [1.0] + [0.0] * 511

        other_embedder = embedder_mod.LocalMultimodalEmbedder(
            backend=_OtherVersionBackend()
        )
        assert (
            other_embedder.index_document(
                engine,
                asset_id="ast_text_doc",
                title="文档",
                content="新内容",
            )
            is False
        )
        assert engine.index_metadata() == meta_before
        text_doc_row = engine._db.execute(
            "SELECT vector_hash FROM c18_documents WHERE asset_id=?",
            ("ast_text_doc",),
        ).fetchone()
        assert text_doc_row["vector_hash"] is None
        assert engine.is_image_owned_slot("ast_owned_image") is True
        assert engine.image_vector_count() == 1


def test_scan_entry_indexes_static_image_visual_vectors(monkeypatch, tmp_path):
    root_dir = tmp_path / "scan_root"
    root_dir.mkdir(parents=True, exist_ok=True)
    image_file = root_dir / "BunnyScan.png"
    Image.new("RGB", (24, 24), (120, 200, 60)).save(image_file, format="PNG")
    png_bytes = image_file.read_bytes()
    monkeypatch.setenv("GW_ALLOWED_ROOTS", str(root_dir))
    root_id = storage.root_identity_id(root_dir)
    data_root = storage.data_root()
    _make_fake_onnx_dir(data_root, version="onnx-fp16-scanver001")
    embedder_mod.reset_onnx_probe_cache(data_root)
    _install_fake_onnx(monkeypatch, ort_version="fake-ort-scan")
    repo.set_shot_vector_enabled(True)

    scanner = object.__new__(index_jobs.IndexJobs)
    monkeypatch.setattr(scanner, "_check", lambda *_args: None)
    files = [
        {
            "root_id": root_id,
            "storage_root_id": root_id,
            "display_path": "BunnyScan.png",
            "canonical_relpath": "BunnyScan.png",
            "name": "BunnyScan.png",
            "kind": "image",
            "size_bytes": len(png_bytes),
            "sha256": hashlib.sha256(png_bytes).hexdigest(),
            "hash_mode": "full",
            "scan_version": {
                "size_bytes": len(png_bytes),
                "mtime_ns": 1000,
                "ino": 1,
                "dev": 1,
            },
            "metadata": {},
        }
    ]
    result = scanner._commit(
        {"job_id": "qin-822-scan", "attempt": 1, "_request": {"kind": "reindex"}},
        files,
    )
    assert result["indexed"] == 1
    db_path = data_root / repo.ASSET_SEARCH_INDEX_FILENAME
    with SQLiteVecEngine(db_path) as engine:
        assert engine.vector_enabled
        assert engine.image_vector_count() == 1
        meta = engine.index_metadata()
        assert meta is not None
        assert meta.model_id == embedder_mod.DEFAULT_MODEL_ID
        assert meta.model_version == "onnx-fp16-scanver001"
    embedder_mod.reset_onnx_probe_cache(data_root)


def test_download_concurrent_start_single_thread_and_idempotent_snapshot(
    monkeypatch, tmp_path
):
    started_by_root: dict[str, list[str]] = {}
    started_lock = threading.Lock()
    gates: dict[str, threading.Event] = {}

    def fake_download(
        *,
        data_root=None,
        mirror="auto",
        progress_callback=None,
        cancel_check=None,
        **_kwargs,
    ):
        key = str(Path(data_root).resolve())
        with started_lock:
            started_by_root.setdefault(key, []).append(threading.current_thread().name)
        gate = gates.setdefault(key, threading.Event())
        gate.wait(5.0)
        if cancel_check is not None:
            cancel_check()
        return {
            "model_id": embedder_mod.DEFAULT_MODEL_ID,
            "precision": "fp16",
            "version": "onnx-fp16-concur001",
            "mirror": "hf-mirror",
            "downloaded_bytes": 10,
            "total_bytes": 10,
        }

    monkeypatch.setattr(embedder_mod, "download_onnx_model_weights", fake_download)
    monkeypatch.setattr(
        embedder_mod,
        "probe_onnx_runtime",
        lambda data_root=None, use_cache=True: {
            "ok": True,
            "error_code": None,
            "version": "onnx-fp16-concur001",
            "ort_version": "fake",
            "backend": "onnx",
            "device": "cpu",
            "session_config": "ORT_ENABLE_BASIC",
        },
    )
    old_interval = sys.getswitchinterval()
    sys.setswitchinterval(0.000001)
    try:
        for index in range(15):
            data_root = tmp_path / f"trial-{index}"
            data_root.mkdir()
            key = str(data_root.resolve())
            gates[key] = threading.Event()
            barrier = threading.Barrier(2)
            results: list[dict] = []
            errors: list[BaseException] = []

            def _invoke(
                root: Path = data_root,
                sync=barrier,
                out_results: list[dict] = results,
                out_errors: list[BaseException] = errors,
            ) -> None:
                try:
                    sync.wait(5.0)
                    out_results.append(
                        routes_asset_registry._start_onnx_model_download(
                            data_root=root, mirror="hf-mirror"
                        )
                    )
                except BaseException as exc:  # noqa: BLE001 - 收集断言诊断
                    out_errors.append(exc)

            threads = [
                threading.Thread(target=_invoke, daemon=True) for _ in range(2)
            ]
            for thread in threads:
                thread.start()
            for thread in threads:
                thread.join(timeout=10.0)
            assert not errors, errors
            assert len(results) == 2
            deadline = time.time() + 2.0
            while time.time() < deadline and not started_by_root.get(key):
                time.sleep(0.01)
            time.sleep(0.02)
            assert len(started_by_root.get(key, [])) == 1
            assert {item["job_id"] for item in results} == {results[0]["job_id"]}
            assert {item["attempt"] for item in results} == {1}
            assert {item["status"] for item in results} == {"running"}
            gates[key].set()
            deadline = time.time() + 3.0
            job = None
            while time.time() < deadline:
                job = routes_asset_registry._read_download_job_raw(data_root)
                if isinstance(job, dict) and job.get("status") == "completed":
                    break
                time.sleep(0.01)
            assert isinstance(job, dict) and job["status"] == "completed"
            assert job["attempt"] == 1
    finally:
        sys.setswitchinterval(old_interval)


def test_download_shutdown_marks_interrupted_cleans_residual_and_preserves_model(
    monkeypatch,
):
    data_root = storage.data_root()
    _write_fake_model_tree(data_root, version="onnx-fp16-keep001")
    target = embedder_mod.onnx_model_dir(data_root)
    cache_root = data_root / "models" / "embeddings"
    stale_dir = cache_root / ".onnx-dl-stale"
    (stale_dir / embedder_mod.ONNX_MODEL_DIR_NAME).mkdir(parents=True)
    (stale_dir / embedder_mod.ONNX_MODEL_DIR_NAME / "partial.bin").write_bytes(
        b"partial"
    )
    behavior = {"mode": "cancellable", "block": threading.Event()}
    started = threading.Event()

    def fake_download(
        *,
        data_root=None,
        mirror="auto",
        progress_callback=None,
        cancel_check=None,
        **_kwargs,
    ):
        started.set()
        if behavior["mode"] == "cancellable":
            deadline = time.time() + 5.0
            while time.time() < deadline:
                if cancel_check is not None:
                    cancel_check()
                time.sleep(0.01)
        else:
            behavior["block"].wait(5.0)
        return {
            "model_id": embedder_mod.DEFAULT_MODEL_ID,
            "precision": "fp16",
            "version": "onnx-fp16-keep001",
            "mirror": "hf-mirror",
            "downloaded_bytes": 5,
            "total_bytes": 5,
        }

    monkeypatch.setattr(embedder_mod, "download_onnx_model_weights", fake_download)
    monkeypatch.setattr(
        embedder_mod,
        "probe_onnx_runtime",
        lambda data_root=None, use_cache=True: {
            "ok": True,
            "error_code": None,
            "version": "onnx-fp16-keep001",
            "ort_version": "fake",
            "backend": "onnx",
            "device": "cpu",
            "session_config": "ORT_ENABLE_BASIC",
        },
    )
    root_key = str(data_root.resolve())
    with TestClient(create_app()) as client:
        response = client.post(
            "/api/asset-registry/shot-vectors/download",
            headers=AUTH,
            json={"mirror": "hf-mirror"},
        )
        assert response.status_code == 202
        assert started.wait(2.0)
        assert root_key in routes_asset_registry._MODEL_DOWNLOAD_THREADS
        routes_asset_registry.shutdown_model_downloads(timeout=2.0)
        job = routes_asset_registry._read_download_job_raw(data_root)
        assert isinstance(job, dict)
        assert job["status"] == "interrupted"
        assert job["error_code"] == "INTERRUPTED"
        assert job["error_message"] == routes_asset_registry._MODEL_DOWNLOAD_ERROR_MESSAGES[
            "INTERRUPTED"
        ]
        assert job["error"] == job["error_message"]
        assert job["finished_at"]
        assert root_key not in routes_asset_registry._MODEL_DOWNLOAD_THREADS
        assert not stale_dir.exists()
        assert not [
            child
            for child in cache_root.iterdir()
            if child.is_dir() and child.name.startswith(".onnx-dl-")
        ]
        assert routes_asset_registry._model_dir_is_valid(target)
        manifest = json.loads((target / "manifest.json").read_text(encoding="utf-8"))
        assert manifest["version"] == "onnx-fp16-keep001"
        status_body = client.get(
            "/api/asset-registry/shot-vectors/status", headers=AUTH
        ).json()
        assert status_body["download_job"]["status"] == "interrupted"

        # join 超时分支：不取消阻塞的 worker 也必须落盘 interrupted 终态
        behavior["mode"] = "stubborn"
        started.clear()
        retry = client.post(
            "/api/asset-registry/shot-vectors/download",
            headers=AUTH,
            json={"mirror": "hf-mirror"},
        )
        assert retry.status_code == 202
        retried_job = retry.json()["download_job"]
        assert retried_job["attempt"] == 2
        assert started.wait(2.0)
        with routes_asset_registry._MODEL_DOWNLOAD_LOCK:
            stubborn_thread = routes_asset_registry._MODEL_DOWNLOAD_THREADS.get(
                root_key
            )
        assert stubborn_thread is not None
        routes_asset_registry.shutdown_model_downloads(timeout=0.05)
        job = routes_asset_registry._read_download_job_raw(data_root)
        assert isinstance(job, dict)
        assert job["status"] == "interrupted"
        assert job["attempt"] == 2
        assert job["error_code"] == "INTERRUPTED"
        behavior["block"].set()
        stubborn_thread.join(timeout=2.0)
        job_after = routes_asset_registry._read_download_job_raw(data_root)
        assert isinstance(job_after, dict)
        assert job_after["status"] == "interrupted"
        assert not routes_asset_registry._MODEL_DOWNLOAD_SHUTDOWN_ROOTS


def test_download_residual_recovery_restores_previous_cleans_staging_and_preserves_bad_backup(
    tmp_path,
):
    rr = routes_asset_registry

    # 场景 1：目标缺失 + previous 有效 + staging 残留 + running 陈旧任务
    root1 = tmp_path / "recover-restore"
    cache1 = root1 / "models" / "embeddings"
    cache1.mkdir(parents=True)
    previous1 = cache1 / ".onnx-dl-rec1" / "previous"
    _write_model_tree_at(previous1, version="onnx-fp16-prev001")
    staging1 = cache1 / ".onnx-dl-rec1" / embedder_mod.ONNX_MODEL_DIR_NAME
    staging1.mkdir(parents=True, exist_ok=True)
    (staging1 / "partial.bin").write_bytes(b"partial")
    stage_only = cache1 / ".onnx-dl-stageonly" / embedder_mod.ONNX_MODEL_DIR_NAME
    stage_only.mkdir(parents=True)
    (stage_only / "junk.bin").write_bytes(b"junk")
    job1 = {
        "job_id": "model-dl-test",
        "attempt": 1,
        "status": "running",
        "file": "",
        "file_index": 0,
        "file_count": 4,
        "downloaded_bytes": 0,
        "total_bytes": None,
        "version": None,
        "error_code": None,
        "error_message": None,
        "error": None,
        "started_at": storage.now_iso(),
        "finished_at": None,
    }
    rr._write_download_job(root1, job1)
    rr._MODEL_DOWNLOAD_RECOVERED.discard(str(root1.resolve()))
    rr._recover_model_download_state(root1)
    target1 = embedder_mod.onnx_model_dir(root1)
    assert target1.is_dir()
    assert rr._model_dir_is_valid(target1)
    manifest1 = json.loads((target1 / "manifest.json").read_text(encoding="utf-8"))
    assert manifest1["version"] == "onnx-fp16-prev001"
    assert not (cache1 / ".onnx-dl-rec1").exists()
    assert not (cache1 / ".onnx-dl-stageonly").exists()
    recovered_job = rr._read_download_job_raw(root1)
    assert isinstance(recovered_job, dict)
    assert recovered_job["status"] == "interrupted"
    assert recovered_job["error_code"] == "INTERRUPTED"
    assert recovered_job["finished_at"]

    # 场景 2：目标有效 + previous 备份有效 → 保留有效目标，清理备份
    root2 = tmp_path / "recover-target-valid"
    cache2 = root2 / "models" / "embeddings"
    target2 = embedder_mod.onnx_model_dir(root2)
    _write_model_tree_at(target2, version="onnx-fp16-new002")
    _write_model_tree_at(cache2 / ".onnx-dl-bk" / "previous", version="onnx-fp16-old002")
    rr._MODEL_DOWNLOAD_RECOVERED.discard(str(root2.resolve()))
    rr._recover_model_download_state(root2)
    manifest2 = json.loads((target2 / "manifest.json").read_text(encoding="utf-8"))
    assert manifest2["version"] == "onnx-fp16-new002"
    assert not (cache2 / ".onnx-dl-bk").exists()

    # 场景 3：previous 无 manifest 且目标缺失 → 保留备份目录供诊断恢复
    root3 = tmp_path / "recover-invalid-backup"
    cache3 = root3 / "models" / "embeddings"
    previous3 = cache3 / ".onnx-dl-bad" / "previous"
    previous3.mkdir(parents=True)
    (previous3 / "config.json").write_text("{}", encoding="utf-8")
    rr._write_download_job(root3, dict(job1))
    rr._MODEL_DOWNLOAD_RECOVERED.discard(str(root3.resolve()))
    rr._recover_model_download_state(root3)
    assert not embedder_mod.onnx_model_dir(root3).exists()
    assert previous3.is_dir()
    assert (previous3 / "config.json").is_file()
    assert (cache3 / ".onnx-dl-bad").is_dir()


def test_delete_download_api_auth_csrf_and_error_redaction(monkeypatch):
    with TestClient(create_app()) as client:
        anonymous = client.delete("/api/asset-registry/shot-vectors/download")
        assert anonymous.status_code == 401
        forbidden = client.delete(
            "/api/asset-registry/shot-vectors/download",
            headers={"Authorization": "Bearer cleanroom-test", "X-User-Role": "readonly"},
        )
        assert forbidden.status_code == 403

    monkeypatch.setenv("GW_AUTH_MODE", "local_account")
    with TestClient(create_app()) as client:
        csrf = client.delete(
            "/api/asset-registry/shot-vectors/download", headers=AUTH
        )
        assert csrf.status_code == 403
        assert csrf.json()["detail"]["code"] == "CSRF_ORIGIN_REJECTED"

    monkeypatch.setenv("GW_AUTH_MODE", "local")

    def exploding_download(**_kwargs):
        raise RuntimeError("boom /private/path token=secret-token")

    monkeypatch.setattr(embedder_mod, "download_onnx_model_weights", exploding_download)
    with TestClient(create_app()) as client:
        response = client.post(
            "/api/asset-registry/shot-vectors/download",
            headers=AUTH,
            json={"mirror": "hf-mirror"},
        )
        assert response.status_code == 202
        deadline = time.time() + 3.0
        body = {}
        while time.time() < deadline:
            status_response = client.get(
                "/api/asset-registry/shot-vectors/status", headers=AUTH
            )
            assert status_response.status_code == 200
            body = status_response.json()
            job = body.get("download_job") or {}
            if job.get("status") in {"failed", "cancelled", "interrupted", "completed"}:
                break
            time.sleep(0.02)
        failed_job = body.get("download_job") or {}
        assert failed_job.get("status") == "failed"
        assert failed_job.get("error_code") == "DOWNLOAD_FAILED"
        assert (
            failed_job.get("error_message")
            == routes_asset_registry._MODEL_DOWNLOAD_ERROR_MESSAGES["DOWNLOAD_FAILED"]
        )
        assert failed_job.get("error") == failed_job.get("error_message")
        dumped = json.dumps(body, ensure_ascii=False)
        for secret in ("boom", "/private/path", "secret-token", "token="):
            assert secret not in dumped
