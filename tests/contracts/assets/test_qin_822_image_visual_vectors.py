"""QIN-822（#1191）：本地 FP16 ONNX 多模态引擎、图片视觉向量索引与字面标签搜索契约。"""

from __future__ import annotations

import builtins
import hashlib
import json
import time
from pathlib import Path
from types import SimpleNamespace

import numpy as np
import pytest
from fastapi.testclient import TestClient
from PIL import Image

from gw.api.app import create_app
from gw.asset_registry import embedder as embedder_mod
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
    registry_store.close_cached_writers()
    repo._REGISTRY_SNAPSHOT_CACHE = None
    repo._SNAPSHOT_PATHS_CACHE = None
    repo._REMOVED_ROOTS_CACHE = None


def _make_fake_onnx_dir(data_root: Path, *, mode: str = "combined") -> Path:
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
                "version": "onnx-fp16-testver001",
            }
        ),
        encoding="utf-8",
    )
    return model_dir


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

        # 通过 add_tags 给英文文件名打中文标签（资产 tags 字段存 tag_id）
        tag_resp = client.post(
            "/api/asset-registry/assets/tags",
            headers=AUTH,
            json={"asset_ids": [bunny_id], "tags": ["兔子"]},
        )
        assert tag_resp.status_code == 200

        # 写入自动/人工内容标签与已拒绝标签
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

        # 搜索中文「兔子」应同时命中人工标签名与自动内容标签，不命中 rejected 标签
        res = client.get("/api/asset-registry/assets", headers=AUTH, params={"search": "兔子"})
        assert res.status_code == 200
        hit_ids = {item["asset_id"] for item in res.json()["assets"]}
        assert bunny_id in hit_ids
        assert ballerina_id in hit_ids
        assert rejected_id not in hit_ids


def test_ac2_wordpiece_tokenizer_and_onnx_fp16_backend_without_torch(monkeypatch, tmp_path):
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

    session_records: list[dict] = []

    class _FakeIO:
        def __init__(self, name: str, type_str: str):
            self.name = name
            self.type = type_str

    class _FakeSession:
        def __init__(self, path: str, sess_options=None, providers=None):
            self.path = path
            self.providers = list(providers or ["CPUExecutionProvider"])
            session_records.append({"path": path, "providers": self.providers})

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
        SessionOptions=lambda: SimpleNamespace(graph_optimization_level=None),
        GraphOptimizationLevel=SimpleNamespace(ORT_ENABLE_ALL=99),
        InferenceSession=_FakeSession,
        get_available_providers=lambda: ["DmlExecutionProvider", "CPUExecutionProvider"],
    )

    real_import = builtins.__import__

    def _import_without_torch(name, *args, **kwargs):
        if name == "torch":
            raise ModuleNotFoundError("torch intentionally absent")
        if name == "onnxruntime":
            return fake_ort
        return real_import(name, *args, **kwargs)

    monkeypatch.setattr(builtins, "__import__", _import_without_torch)

    embedder = embedder_mod.LocalMultimodalEmbedder(data_root=tmp_path)
    text_vec = embedder.encode_text("兔子")
    assert len(text_vec) == 512
    assert pytest.approx(text_vec[0], abs=1e-4) == 1.0
    # 文本编码固定使用 CPU（0 显存占用）
    assert session_records[0]["providers"] == ["CPUExecutionProvider"]

    img1 = Image.new("RGB", (64, 48), (255, 255, 255))
    img2 = Image.new("RGB", (32, 32), (240, 200, 200))
    img_vecs = embedder.encode_images([img1, img2], batch_size=2)
    assert len(img_vecs) == 2
    assert pytest.approx(img_vecs[0][1], abs=1e-4) == 1.0
    # 视觉批量编码优先尝试 DirectML
    assert session_records[1]["providers"][0] == "DmlExecutionProvider"
    assert embedder.model_version == "onnx-fp16-testver001"

    embedder.release_vision_session()
    assert embedder._backend._vision_session is None
    assert embedder._backend._text_session is not None
    embedder.close()


def test_ac3_download_onnx_model_weights_and_api_endpoint(monkeypatch, tmp_path):
    payloads = {
        "config.json": b'{"projection_dim": 512}',
        "preprocessor_config.json": b'{"size": {"height": 224, "width": 224}}',
        "vocab.txt": b"[PAD]\n[UNK]\n[CLS]\n[SEP]\n",
        "onnx/model_fp16.onnx": b"onnx-fp16-binary-content" * 32,
    }
    requested_urls: list[str] = []

    class _FakeStream:
        def __init__(self, url: str):
            self.url = url
            matched = next((data for suffix, data in payloads.items() if url.endswith(suffix)), None)
            if "hf-mirror.com" in url:
                self.status_code = 502
                self.data = b""
            else:
                self.status_code = 200 if matched is not None else 404
                self.data = matched or b""
            self.headers = {"content-length": str(len(self.data))}

        def __enter__(self):
            return self

        def __exit__(self, *args):
            return False

        def iter_bytes(self, chunk_size):
            if self.data:
                yield self.data

    class _FakeClient:
        def stream(self, method, url, headers=None):
            requested_urls.append(url)
            return _FakeStream(url)

    progress_events: list[dict] = []
    res = embedder_mod.download_onnx_model_weights(
        data_root=tmp_path,
        mirror="auto",
        progress_callback=progress_events.append,
        http_client=_FakeClient(),
    )
    assert res["precision"] == "fp16"
    assert res["mirror"] == "https://huggingface.co"
    assert any("hf-mirror.com" in u for u in requested_urls)
    assert progress_events
    status = embedder_mod.onnx_model_status(tmp_path)
    assert status["weights_cached"] is True
    assert status["version"] == res["version"]

    # 测试 API 端点（202 + 非法 mirror 返回 400）
    monkeypatch.setattr(
        embedder_mod,
        "download_onnx_model_weights",
        lambda **kwargs: {
            "model_id": embedder_mod.DEFAULT_MODEL_ID,
            "precision": "fp16",
            "version": "onnx-fp16-mocked",
            "mirror": "https://hf-mirror.com",
            "downloaded_bytes": 1024,
        },
    )
    with TestClient(create_app()) as client:
        bad = client.post(
            "/api/asset-registry/shot-vectors/download",
            headers=AUTH,
            json={"mirror": "ftp://invalid.example"},
        )
        assert bad.status_code == 400

        ok = client.post(
            "/api/asset-registry/shot-vectors/download",
            headers=AUTH,
            json={"mirror": "hf-mirror"},
        )
        assert ok.status_code == 202
        job = ok.json()["download_job"]
        assert job["status"] in {"running", "completed"}

        # 轮询 /shot-vectors/status 验证 image_vector_count 与 download_job 字段
        deadline = time.time() + 3.0
        body = {}
        while time.time() < deadline:
            st = client.get("/api/asset-registry/shot-vectors/status", headers=AUTH)
            assert st.status_code == 200
            body = st.json()
            if (body.get("download_job") or {}).get("status") == "completed":
                break
            time.sleep(0.05)
        assert "image_vector_count" in body
        assert (body.get("download_job") or {}).get("status") == "completed"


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
        # 1. 首轮仅编码第一张；相同 sha256 的第二张在第二轮复用零编码，损坏图隔离
        res1 = repo.refresh_asset_image_vectors(engine, [assets[0], assets[2]], embedder=_FakeEmbedder())
        assert res1["images"] == 1
        assert res1["failed"] == 1
        assert engine.image_vector_count() == 1
        assert encode_calls == [1]

        # 2. 同内容哈希副本直接复用，不触发推理；已覆盖的第一张跳过
        res2 = repo.refresh_asset_image_vectors(engine, [assets[0], assets[1]], embedder=_FakeEmbedder())
        assert res2["skipped"] == 1
        assert res2["reused"] == 1
        assert res2["images"] == 1
        assert encode_calls == [1]
        assert engine.image_vector_count() == 2

        # 3. 向量近邻检索可命中两张图片
        q_vec = [0.0] * 512
        q_vec[0] = 1.0
        matches = engine.search_vectors(q_vec, limit=10)
        assert {m.asset_id for m in matches} == {"ast_img_bunny_1", "ast_img_bunny_2"}

    # 4. rebuild_search_index(sync_vectors=False) 必须保留既有图片向量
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

    # 5. 验证 index_jobs shot_vectors 异步补跑能覆盖来源根下的静态图片
    monkeypatch.setattr(embedder_mod, "LocalMultimodalEmbedder", lambda *a, **kw: _FakeEmbedder())
    # 先清空已有图片向量，测试异步任务补跑回来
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
