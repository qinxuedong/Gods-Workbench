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

"""可选的本地图文嵌入；依赖或权重不可用时保留 FTS5 搜索。"""

from __future__ import annotations

import hashlib
import importlib.util
import json
import math
import os
import shutil
import sys
import tempfile
import unicodedata
from collections.abc import Callable, Sequence
from dataclasses import dataclass
from pathlib import Path
from typing import Any, Protocol
from urllib.parse import urlparse

from gw.core.sqlite_vec_engine import SQLiteVecEngine

DEFAULT_MODEL_ID = "OFA-Sys/chinese-clip-vit-base-patch16"
MODEL_SPECS = {
    DEFAULT_MODEL_ID: 512,
    "google/siglip-base-patch16-224": 768,
}
DEFAULT_REVISION = "main"
# QIN-822：桌面端默认本地轻量多模态 ONNX FP16 模型源与镜像配置
ONNX_DEFAULT_REPO_ID = "Xenova/chinese-clip-vit-base-patch16"
ONNX_DEFAULT_REVISION = "main"
ONNX_MODEL_DIR_NAME = "onnx--chinese-clip-vit-base-patch16"
ONNX_MODEL_PRECISION = "fp16"
ONNX_MAX_TEXT_LENGTH = 52
ONNX_MIRROR_ENDPOINTS: dict[str, str] = {
    "hf-mirror": "https://hf-mirror.com",
    "huggingface": "https://huggingface.co",
}
ONNX_DOWNLOAD_FILES: tuple[tuple[str, str], ...] = (
    ("config.json", "config.json"),
    ("preprocessor_config.json", "preprocessor_config.json"),
    ("vocab.txt", "vocab.txt"),
    ("onnx/model_fp16.onnx", "model_fp16.onnx"),
)
ONNX_DOWNLOAD_CHUNK_BYTES = 512 * 1024
# QIN-716：图像/镜头帧批量推理配置。默认 8 张一批（GPU 显存安全且显著减少
# 前向次数），可由构造参数或环境变量在 1..64 显式调优；1 等价于逐帧推理。
EMBEDDING_BATCH_SIZE_ENV = "GW_EMBEDDING_BATCH_SIZE"
EMBEDDING_BATCH_SIZE_DEFAULT = 8
EMBEDDING_BATCH_SIZE_MAX = 64


class EmbeddingUnavailableError(RuntimeError):
    """本地嵌入依赖或模型权重不可用。"""


class _EmbeddingBackend(Protocol):
    model_version: str

    def encode_text(self, text: str) -> Sequence[float]: ...

    def encode_image(self, image: Any) -> Sequence[float]: ...


@dataclass(slots=True)
class _TransformersBackend:
    model_id: str
    model_version: str
    device: str
    processor: Any
    model: Any
    torch: Any

    def encode_text(self, text: str) -> Sequence[float]:
        text_config = getattr(self.model.config, "text_config", None)
        max_length = getattr(text_config, "max_position_embeddings", None)
        chinese_clip = self.model_id == DEFAULT_MODEL_ID
        tokenizer_options = (
            {"padding": True}
            if chinese_clip or not isinstance(max_length, int) or max_length < 1
            else {
                "padding": "max_length",
                "truncation": True,
                "max_length": max_length,
            }
        )
        batch = self.processor(text=[text], return_tensors="pt", **tokenizer_options)
        batch = {key: value.to(self.device) for key, value in batch.items()}
        with self.torch.inference_mode():
            if chinese_clip:
                # Transformers 4.57.5 的 ChineseCLIP get_text_features 会访问未启用的 pooler。
                outputs = self.model.text_model(**batch)
                features = self.model.text_projection(
                    outputs.last_hidden_state[:, 0, :]
                )
            else:
                features = self.model.get_text_features(**batch)
        return _first_vector(features, self.torch)

    def encode_image(self, image: Any) -> Sequence[float]:
        batch = self.processor(images=image, return_tensors="pt")
        batch = {key: value.to(self.device) for key, value in batch.items()}
        with self.torch.inference_mode():
            features = self.model.get_image_features(**batch)
        return _first_vector(features, self.torch)

    def encode_images(
        self, images: Sequence[Any], batch_size: int = EMBEDDING_BATCH_SIZE_DEFAULT
    ) -> list[list[float]]:
        """批量编码图像；同尺寸分组后按 ``batch_size`` 分块，结果与逐帧等价。

        不同尺寸混批会被处理器 padding 改变像素值，无法与单帧推理数值等价，
        因此按 ``(宽, 高)`` 分组；组内保持原始顺序。显存不足时自动二分降批，
        单张仍 OOM 时如实抛出，由调用方逐帧回退。
        """
        items = list(images)
        if not items:
            return []
        vectors: list[list[float] | None] = [None] * len(items)
        groups: dict[tuple[int, int], list[int]] = {}
        for index, image in enumerate(items):
            groups.setdefault(_image_size_key(image), []).append(index)
        step = max(1, int(batch_size))
        for indices in groups.values():
            for start in range(0, len(indices), step):
                chunk_indices = indices[start : start + step]
                chunk_vectors = self._encode_image_batch(
                    [items[index] for index in chunk_indices]
                )
                if len(chunk_vectors) != len(chunk_indices):
                    raise RuntimeError("批量图像编码返回数量与输入不一致")
                for index, vector in zip(chunk_indices, chunk_vectors, strict=True):
                    vectors[index] = vector
        if any(vector is None for vector in vectors):
            raise RuntimeError("批量图像编码结果不完整")
        return [vector for vector in vectors if vector is not None]

    def _encode_image_batch(self, images: list[Any]) -> list[list[float]]:
        try:
            batch = self.processor(images=images, return_tensors="pt")
            batch = {key: value.to(self.device) for key, value in batch.items()}
            with self.torch.inference_mode():
                features = self.model.get_image_features(**batch)
            return features.detach().to(
                device="cpu", dtype=self.torch.float32
            ).tolist()
        except RuntimeError as exc:
            if not _is_out_of_memory_error(exc) or len(images) <= 1:
                raise
            _release_accelerator_cache(self.torch)
            middle = len(images) // 2
            return self._encode_image_batch(
                images[:middle]
            ) + self._encode_image_batch(images[middle:])


def _first_vector(features: Any, torch: Any) -> list[float]:
    return features[0].detach().to(device="cpu", dtype=torch.float32).tolist()


def _image_size_key(image: Any) -> tuple[int, int]:
    size = getattr(image, "size", None)
    if isinstance(size, (tuple, list)) and len(size) == 2:
        try:
            return (int(size[0]), int(size[1]))
        except (TypeError, ValueError):
            pass
    return (-1, -1)


def _is_out_of_memory_error(exc: BaseException) -> bool:
    message = str(exc).lower()
    return (
        "out of memory" in message
        or "cuda oom" in message
        or "cudnn_status_alloc_failed" in message
    )


def _release_accelerator_cache(torch: Any) -> None:
    cuda = getattr(torch, "cuda", None)
    if cuda is None:
        return
    try:
        available = bool(cuda.is_available())
    except Exception:  # noqa: BLE001 - 缓存释放仅尽力而为，不得掩盖原始 OOM
        available = False
    if available and callable(getattr(cuda, "empty_cache", None)):
        cuda.empty_cache()


def _current_job_image_batch_size() -> int | None:
    """读取索引任务线程上下文中的生效批量大小，避免嵌入器跨任务共享全局状态。"""
    jobs_module = sys.modules.get("gw.asset_registry.index_jobs")
    getter = getattr(jobs_module, "_current_index_concurrency", None)
    if not callable(getter):
        return None
    try:
        context = getter()
    except Exception:
        return None
    if not isinstance(context, dict):
        return None
    value = context.get("embedding_batch_size")
    if isinstance(value, bool) or not isinstance(value, int):
        return None
    if not 1 <= value <= EMBEDDING_BATCH_SIZE_MAX:
        return None
    return value


def resolve_image_batch_size(value: int | None = None) -> int:
    """解析图像批量大小：显式参数 > 索引任务上下文 > 环境变量 > 保守默认值，范围 1..64。"""
    if value is not None:
        if (
            isinstance(value, bool)
            or not isinstance(value, int)
            or not 1 <= value <= EMBEDDING_BATCH_SIZE_MAX
        ):
            raise ValueError(
                f"batch_size 必须是 1..{EMBEDDING_BATCH_SIZE_MAX} 的整数"
            )
        return value
    context_value = _current_job_image_batch_size()
    if context_value is not None:
        return context_value
    raw = os.environ.get(EMBEDDING_BATCH_SIZE_ENV, "").strip()
    if raw:
        try:
            env_value = int(raw)
        except ValueError:
            env_value = 0
        if 1 <= env_value <= EMBEDDING_BATCH_SIZE_MAX:
            return env_value
    return EMBEDDING_BATCH_SIZE_DEFAULT


def _encode_backend_images(
    backend: _EmbeddingBackend, images: Sequence[Any], batch_size: int
) -> list[Sequence[float]]:
    """优先走后端批量入口；未实现批量（如测试替身）时逐帧回退。"""
    batch_fn = getattr(backend, "encode_images", None)
    if callable(batch_fn):
        return list(batch_fn(images, batch_size))
    return [backend.encode_image(image) for image in images]


def normalize_embedding(values: Sequence[float], dimensions: int) -> tuple[float, ...]:
    """验证维数、有限性并返回单位向量。"""
    if isinstance(values, (str, bytes, bytearray)):
        raise ValueError("嵌入必须是数值序列")
    try:
        vector = tuple(float(value) for value in values)
    except (TypeError, ValueError, OverflowError) as exc:
        raise ValueError("嵌入必须只包含有限数值") from exc
    if len(vector) != dimensions:
        raise ValueError(f"嵌入维数必须为 {dimensions}")
    if not all(math.isfinite(value) for value in vector):
        raise ValueError("嵌入必须只包含有限数值")
    norm = math.sqrt(sum(value * value for value in vector))
    if norm <= 0:
        raise ValueError("嵌入向量不能为空向量")
    return tuple(value / norm for value in vector)


def _model_cache_dir(data_root: str | Path | None) -> Path:
    if data_root is None:
        from gw.core.storage import data_root as get_data_root

        root = get_data_root()
    else:
        root = Path(data_root)
    if not root.is_absolute():
        raise ValueError("数据根目录必须是绝对路径")
    return root / "models" / "embeddings"


def onnx_model_dir(data_root: str | Path | None = None) -> Path:
    """返回本地 FP16 ONNX Chinese-CLIP 模型的固定缓存目录。"""
    return _model_cache_dir(data_root) / ONNX_MODEL_DIR_NAME


def _resolve_onnx_model_files(model_dir: Path) -> dict[str, Path] | None:
    """解析目录中的 ONNX 模型文件（兼容单文件合并图与图文分离图）。"""
    vocab = model_dir / "vocab.txt"
    preproc = model_dir / "preprocessor_config.json"
    config = model_dir / "config.json"
    if not (vocab.is_file() and preproc.is_file() and config.is_file()):
        return None
    for combined_name in ("model_fp16.onnx", "model.onnx", "model_quantized.onnx"):
        combined = model_dir / combined_name
        if combined.is_file() and combined.stat().st_size > 0:
            return {
                "mode": Path("combined"),
                "combined": combined,
                "vocab": vocab,
                "preprocessor_config": preproc,
                "config": config,
            }
    vision = None
    text = None
    for name in ("vision_model_fp16.onnx", "vision_model.onnx"):
        candidate = model_dir / name
        if candidate.is_file() and candidate.stat().st_size > 0:
            vision = candidate
            break
    for name in ("text_model_fp16.onnx", "text_model.onnx"):
        candidate = model_dir / name
        if candidate.is_file() and candidate.stat().st_size > 0:
            text = candidate
            break
    if vision is not None and text is not None:
        return {
            "mode": Path("split"),
            "vision": vision,
            "text": text,
            "vocab": vocab,
            "preprocessor_config": preproc,
            "config": config,
        }
    return None


def onnx_model_status(data_root: str | Path | None = None) -> dict[str, Any]:
    """检测本地轻量 ONNX 依赖（onnxruntime + numpy）与 FP16 权重缓存状态。"""
    missing: list[str] = []
    for name in ("onnxruntime", "numpy"):
        try:
            available = importlib.util.find_spec(name) is not None
        except (ImportError, ValueError):
            available = False
        if not available:
            missing.append(name)
    try:
        model_dir = onnx_model_dir(data_root)
        files = _resolve_onnx_model_files(model_dir)
    except (OSError, ValueError):
        model_dir = None
        files = None
    weights_cached = files is not None
    version = None
    precision = ONNX_MODEL_PRECISION
    if weights_cached and model_dir is not None:
        manifest_path = model_dir / "manifest.json"
        if manifest_path.is_file():
            try:
                manifest = json.loads(manifest_path.read_text(encoding="utf-8"))
                if isinstance(manifest, dict):
                    version = str(manifest.get("version") or "").strip() or None
                    precision = str(manifest.get("precision") or ONNX_MODEL_PRECISION)
            except (OSError, ValueError):
                version = None
    return {
        "dependencies_ready": not missing,
        "missing_dependencies": missing,
        "weights_cached": weights_cached,
        "ready": (not missing) and weights_cached,
        "model_repo": ONNX_DEFAULT_REPO_ID,
        "precision": precision,
        "version": version,
    }


def _is_cjk_char(ch: str) -> bool:
    cp = ord(ch)
    return (
        (0x4E00 <= cp <= 0x9FFF)
        or (0x3400 <= cp <= 0x4DBF)
        or (0x20000 <= cp <= 0x2A6DF)
        or (0x2A700 <= cp <= 0x2B73F)
        or (0x2B740 <= cp <= 0x2B81F)
        or (0x2B820 <= cp <= 0x2CEAF)
        or (0xF900 <= cp <= 0xFAFF)
        or (0x2F800 <= cp <= 0x2FA1F)
    )


def _is_punctuation(ch: str) -> bool:
    cp = ord(ch)
    if (
        (33 <= cp <= 47)
        or (58 <= cp <= 64)
        or (91 <= cp <= 96)
        or (123 <= cp <= 126)
    ):
        return True
    return unicodedata.category(ch).startswith("P")


class _ChineseClipWordPieceTokenizer:
    """零 transformers 依赖的轻量 BERT WordPiece 分词器，严格兼容 Chinese-CLIP vocab.txt。"""

    def __init__(self, vocab_path: Path, *, max_length: int = ONNX_MAX_TEXT_LENGTH) -> None:
        self.vocab: dict[str, int] = {}
        with vocab_path.open("r", encoding="utf-8") as handle:
            for idx, raw_line in enumerate(handle):
                token = raw_line.rstrip("\r\n")
                if token and token not in self.vocab:
                    self.vocab[token] = idx
        self.cls_id = self.vocab.get("[CLS]", 101)
        self.sep_id = self.vocab.get("[SEP]", 102)
        self.unk_id = self.vocab.get("[UNK]", 100)
        self.pad_id = self.vocab.get("[PAD]", 0)
        self.max_length = max(4, int(max_length))

    def _basic_tokenize(self, text: str) -> list[str]:
        cleaned: list[str] = []
        for ch in text:
            cp = ord(ch)
            if cp == 0 or cp == 0xFFFD or unicodedata.category(ch) in {"Cc", "Cf"}:
                if ch in ("\t", "\n", "\r"):
                    cleaned.append(" ")
                continue
            if ch.isspace():
                cleaned.append(" ")
            elif _is_cjk_char(ch):
                cleaned.append(" ")
                cleaned.append(ch)
                cleaned.append(" ")
            else:
                cleaned.append(ch.lower())
        tokens: list[str] = []
        for piece in "".join(cleaned).split():
            buf: list[str] = []
            for ch in piece:
                if _is_punctuation(ch):
                    if buf:
                        tokens.append("".join(buf))
                        buf = []
                    tokens.append(ch)
                else:
                    buf.append(ch)
            if buf:
                tokens.append("".join(buf))
        return tokens

    def _wordpiece(self, token: str) -> list[int]:
        if token in self.vocab:
            return [self.vocab[token]]
        if len(token) > 100:
            return [self.unk_id]
        sub_ids: list[int] = []
        start = 0
        while start < len(token):
            end = len(token)
            matched_id: int | None = None
            while start < end:
                substr = token[start:end]
                if start > 0:
                    substr = "##" + substr
                tid = self.vocab.get(substr)
                if tid is not None:
                    matched_id = tid
                    break
                end -= 1
            if matched_id is None:
                return [self.unk_id]
            sub_ids.append(matched_id)
            start = end
        return sub_ids

    def encode(self, text: str) -> tuple[list[int], list[int]]:
        ids: list[int] = [self.cls_id]
        limit = self.max_length - 1
        for token in self._basic_tokenize(text):
            for tid in self._wordpiece(token):
                if len(ids) >= limit:
                    break
                ids.append(tid)
            if len(ids) >= limit:
                break
        ids.append(self.sep_id)
        mask = [1] * len(ids)
        return ids, mask


def _preprocess_onnx_images(
    images: Sequence[Any], preprocessor_config: dict[str, Any], np: Any
) -> Any:
    """按 Chinese-CLIP preprocessor_config.json 将 PIL 图像批处理为 (B, 3, H, W) 张量。"""
    from PIL import Image

    size_cfg = preprocessor_config.get("size") or {}
    if isinstance(size_cfg, dict):
        width = int(size_cfg.get("width") or size_cfg.get("shortest_edge") or 224)
        height = int(size_cfg.get("height") or size_cfg.get("shortest_edge") or 224)
    elif isinstance(size_cfg, int) and size_cfg > 0:
        width = height = size_cfg
    else:
        width = height = 224
    mean = np.asarray(
        preprocessor_config.get("image_mean") or [0.48145466, 0.4578275, 0.40821073],
        dtype=np.float32,
    ).reshape(1, 3, 1, 1)
    std = np.asarray(
        preprocessor_config.get("image_std") or [0.26862954, 0.26130258, 0.27577711],
        dtype=np.float32,
    ).reshape(1, 3, 1, 1)
    rescale = float(preprocessor_config.get("rescale_factor") or (1.0 / 255.0))
    resampling = getattr(Image, "Resampling", Image).BICUBIC

    arrays = []
    for img in images:
        rgb = img.convert("RGB")
        if rgb.size != (width, height):
            rgb = rgb.resize((width, height), resample=resampling)
        arr = np.asarray(rgb, dtype=np.float32)
        if arr.ndim == 2:
            arr = np.stack([arr, arr, arr], axis=-1)
        elif arr.shape[-1] > 3:
            arr = arr[..., :3]
        arrays.append(np.transpose(arr, (2, 0, 1)))
    batch = np.stack(arrays, axis=0) * np.float32(rescale)
    return (batch - mean) / std


def _onnx_numpy_dtype(type_str: str, np: Any) -> Any:
    lower = str(type_str or "").lower()
    if "float16" in lower:
        return np.float16
    if "int64" in lower:
        return np.int64
    if "int32" in lower:
        return np.int32
    return np.float32


def _onnx_model_version(model_dir: Path, files: dict[str, Path]) -> str:
    manifest_path = model_dir / "manifest.json"
    if manifest_path.is_file():
        try:
            manifest = json.loads(manifest_path.read_text(encoding="utf-8"))
            if isinstance(manifest, dict) and str(manifest.get("version") or "").strip():
                return str(manifest["version"]).strip()
        except (OSError, ValueError):
            pass
    digest = hashlib.sha256()
    for key in sorted(files):
        if key == "mode":
            continue
        path = files[key]
        stat = path.stat()
        digest.update(f"{path.name}:{stat.st_size}".encode())
    return f"onnx-fp16-{digest.hexdigest()[:12]}"


class _OnnxChineseClipBackend:
    """基于 ONNX Runtime 的轻量化 Chinese-CLIP FP16 推理后端。

    策略：
    - 文本编码固定使用 CPUExecutionProvider（0 显存占用，10~30ms）；
    - 图像批量编码优先使用 DirectML / CUDA（无 GPU 或失败自动回退 CPU），
      支持在后台索引任务结束后显式 ``release_vision_session()`` 释放显存。
    """

    def __init__(
        self,
        *,
        model_dir: Path,
        files: dict[str, Path],
        device: str | None,
        ort: Any,
        np: Any,
    ) -> None:
        self.model_dir = model_dir
        self.files = files
        self.mode = str(files["mode"])
        self.device_hint = device
        self.ort = ort
        self.np = np
        self.model_version = _onnx_model_version(model_dir, files)
        self.preprocessor_config = json.loads(
            files["preprocessor_config"].read_text(encoding="utf-8")
        )
        config = json.loads(files["config"].read_text(encoding="utf-8"))
        text_cfg = config.get("text_config") if isinstance(config, dict) else None
        max_len = (
            int(text_cfg.get("max_position_embeddings"))
            if isinstance(text_cfg, dict)
            and isinstance(text_cfg.get("max_position_embeddings"), int)
            and text_cfg.get("max_position_embeddings") >= 8
            else ONNX_MAX_TEXT_LENGTH
        )
        self.tokenizer = _ChineseClipWordPieceTokenizer(
            files["vocab"], max_length=min(max_len, ONNX_MAX_TEXT_LENGTH)
        )
        self._text_session: Any = None
        self._vision_session: Any = None
        self.device = "cpu"

    def _create_session(self, path: Path, providers: list[str]) -> Any:
        opts = self.ort.SessionOptions()
        opts.graph_optimization_level = (
            self.ort.GraphOptimizationLevel.ORT_ENABLE_ALL
        )
        try:
            return self.ort.InferenceSession(
                str(path), sess_options=opts, providers=providers
            )
        except Exception:
            if providers != ["CPUExecutionProvider"]:
                return self.ort.InferenceSession(
                    str(path),
                    sess_options=opts,
                    providers=["CPUExecutionProvider"],
                )
            raise

    def _vision_providers(self) -> list[str]:
        if self.device_hint == "cpu":
            return ["CPUExecutionProvider"]
        available = list(self.ort.get_available_providers())
        preferred: list[str] = []
        if self.device_hint in (None, "auto", "dml") and "DmlExecutionProvider" in available:
            preferred.append("DmlExecutionProvider")
        if self.device_hint in (None, "auto", "cuda") and "CUDAExecutionProvider" in available:
            preferred.append("CUDAExecutionProvider")
        preferred.append("CPUExecutionProvider")
        return preferred

    def _get_text_session(self) -> Any:
        if self._text_session is None:
            path = (
                self.files["combined"]
                if self.mode == "combined"
                else self.files["text"]
            )
            self._text_session = self._create_session(path, ["CPUExecutionProvider"])
        return self._text_session

    def _get_vision_session(self) -> Any:
        if self._vision_session is None:
            providers = self._vision_providers()
            if (
                self.mode == "combined"
                and providers == ["CPUExecutionProvider"]
                and self._text_session is not None
            ):
                self._vision_session = self._text_session
            else:
                path = (
                    self.files["combined"]
                    if self.mode == "combined"
                    else self.files["vision"]
                )
                self._vision_session = self._create_session(path, providers)
            active = list(self._vision_session.get_providers())
            self.device = (
                "dml"
                if "DmlExecutionProvider" in active
                else "cuda"
                if "CUDAExecutionProvider" in active
                else "cpu"
            )
        return self._vision_session

    def release_vision_session(self) -> None:
        """释放视觉编码会话（后台批量建索引结束后回收显存/内存）。"""
        if self._vision_session is not None and self._vision_session is not self._text_session:
            self._vision_session = None

    def close(self) -> None:
        self._vision_session = None
        self._text_session = None

    def _pick_output_name(self, session: Any, candidates: tuple[str, ...]) -> str:
        outputs = [out.name for out in session.get_outputs()]
        for name in candidates:
            if name in outputs:
                return name
        for name in outputs:
            lower = name.lower()
            if any(token in lower for token in candidates):
                return name
        return outputs[0]

    def _build_dummy_pixel_values(self, meta: Any) -> Any:
        dtype = _onnx_numpy_dtype(meta.type, self.np)
        return self.np.zeros((1, 3, 224, 224), dtype=dtype)

    def _build_dummy_text_inputs(self, session: Any) -> dict[str, Any]:
        dummy: dict[str, Any] = {}
        for meta in session.get_inputs():
            name = meta.name
            dtype = _onnx_numpy_dtype(meta.type, self.np)
            if "input_ids" in name or name == "text":
                dummy[name] = self.np.asarray(
                    [[self.tokenizer.cls_id, self.tokenizer.sep_id]], dtype=dtype
                )
            elif "attention_mask" in name:
                dummy[name] = self.np.asarray([[1, 1]], dtype=dtype)
            elif "token_type_ids" in name:
                dummy[name] = self.np.asarray([[0, 0]], dtype=dtype)
        return dummy

    def encode_text(self, text: str) -> Sequence[float]:
        session = self._get_text_session()
        ids, mask = self.tokenizer.encode(text)
        inputs_meta = {meta.name: meta for meta in session.get_inputs()}
        feed: dict[str, Any] = {}
        for name, meta in inputs_meta.items():
            dtype = _onnx_numpy_dtype(meta.type, self.np)
            if "input_ids" in name or name == "text":
                feed[name] = self.np.asarray([ids], dtype=dtype)
            elif "attention_mask" in name:
                feed[name] = self.np.asarray([mask], dtype=dtype)
            elif "token_type_ids" in name:
                feed[name] = self.np.zeros((1, len(ids)), dtype=dtype)
            elif "pixel_values" in name or name == "image":
                feed[name] = self._build_dummy_pixel_values(meta)
        out_name = self._pick_output_name(
            session, ("text_embeds", "text_features", "pooler_output", "text")
        )
        outputs = session.run([out_name], feed)
        arr = self.np.asarray(outputs[0], dtype=self.np.float32)
        if arr.ndim == 3:
            arr = arr[:, 0, :]
        return arr[0].tolist()

    def encode_image(self, image: Any) -> Sequence[float]:
        return self.encode_images([image], batch_size=1)[0]

    def encode_images(
        self, images: Sequence[Any], batch_size: int = EMBEDDING_BATCH_SIZE_DEFAULT
    ) -> list[list[float]]:
        items = list(images)
        if not items:
            return []
        session = self._get_vision_session()
        out_name = self._pick_output_name(
            session, ("image_embeds", "image_features", "pooler_output", "image")
        )
        step = max(1, int(batch_size))
        vectors: list[list[float]] = []
        for start in range(0, len(items), step):
            chunk = items[start : start + step]
            vectors.extend(self._run_vision_batch(session, out_name, chunk))
        return vectors

    def _run_vision_batch(
        self, session: Any, out_name: str, images: list[Any]
    ) -> list[list[float]]:
        pixel_batch = _preprocess_onnx_images(
            images, self.preprocessor_config, self.np
        )
        feed: dict[str, Any] = self._build_dummy_text_inputs(session)
        for meta in session.get_inputs():
            if "pixel_values" in meta.name or meta.name == "image":
                dtype = _onnx_numpy_dtype(meta.type, self.np)
                feed[meta.name] = pixel_batch.astype(dtype, copy=False)
        try:
            outputs = session.run([out_name], feed)
        except Exception as exc:
            if not _is_out_of_memory_error(exc) or len(images) <= 1:
                raise
            middle = len(images) // 2
            return self._run_vision_batch(
                session, out_name, images[:middle]
            ) + self._run_vision_batch(session, out_name, images[middle:])
        arr = self.np.asarray(outputs[0], dtype=self.np.float32)
        if arr.ndim == 3:
            arr = arr[:, 0, :]
        return arr.tolist()


def _resolve_onnx_download_bases(mirror: str = "auto") -> list[str]:
    clean = str(mirror or "auto").strip()
    if clean in ONNX_MIRROR_ENDPOINTS:
        return [ONNX_MIRROR_ENDPOINTS[clean]]
    if clean == "auto":
        bases: list[str] = []
        env_endpoint = os.environ.get("HF_ENDPOINT", "").strip().rstrip("/")
        if env_endpoint:
            parsed = urlparse(env_endpoint)
            if parsed.scheme == "https" and parsed.netloc:
                bases.append(env_endpoint)
        for key in ("hf-mirror", "huggingface"):
            url = ONNX_MIRROR_ENDPOINTS[key]
            if url not in bases:
                bases.append(url)
        return bases
    parsed = urlparse(clean)
    if parsed.scheme != "https" or not parsed.netloc:
        raise ValueError("模型下载镜像地址必须是有效的 https URL 或 auto/hf-mirror/huggingface")
    return [clean.rstrip("/")]


def download_onnx_model_weights(
    *,
    data_root: str | Path | None = None,
    mirror: str = "auto",
    repo_id: str = ONNX_DEFAULT_REPO_ID,
    revision: str = ONNX_DEFAULT_REVISION,
    progress_callback: Callable[[dict[str, Any]], None] | None = None,
    cancel_check: Callable[[], None] | None = None,
    http_client: Any = None,
) -> dict[str, Any]:
    """使用 httpx 流式下载 FP16 ONNX Chinese-CLIP 权重至 data 根，原子切换目录。"""
    import httpx

    bases = _resolve_onnx_download_bases(mirror)
    cache_root = _model_cache_dir(data_root)
    cache_root.mkdir(parents=True, exist_ok=True)
    target = onnx_model_dir(data_root)
    last_error: Exception | None = None

    for base_url in bases:
        with tempfile.TemporaryDirectory(prefix=".onnx-dl-", dir=cache_root) as temp:
            staging = Path(temp) / ONNX_MODEL_DIR_NAME
            staging.mkdir(parents=True, exist_ok=True)
            manifest_files: dict[str, dict[str, Any]] = {}
            downloaded_total = 0
            known_total = 0
            own_client = http_client is None
            client = (
                httpx.Client(follow_redirects=True, timeout=httpx.Timeout(30.0, read=120.0))
                if own_client
                else http_client
            )
            try:
                for index, (remote_rel, local_name) in enumerate(ONNX_DOWNLOAD_FILES):
                    if cancel_check is not None:
                        cancel_check()
                    url = f"{base_url}/{repo_id}/resolve/{revision}/{remote_rel}"
                    dest = staging / local_name
                    digest = hashlib.sha256()
                    file_bytes = 0
                    with client.stream(
                        "GET", url, headers={"User-Agent": "Gods-Workbench/1.0"}
                    ) as resp:
                        if resp.status_code != 200:
                            raise EmbeddingUnavailableError(
                                f"下载 {remote_rel} 失败（HTTP {resp.status_code}）"
                            )
                        content_len = resp.headers.get("content-length")
                        file_total = int(content_len) if content_len and content_len.isdigit() else 0
                        if file_total > 0:
                            known_total += file_total
                        with dest.open("wb") as out:
                            for chunk in resp.iter_bytes(ONNX_DOWNLOAD_CHUNK_BYTES):
                                if cancel_check is not None:
                                    cancel_check()
                                if not chunk:
                                    continue
                                out.write(chunk)
                                digest.update(chunk)
                                file_bytes += len(chunk)
                                downloaded_total += len(chunk)
                                if progress_callback is not None:
                                    progress_callback(
                                        {
                                            "file": local_name,
                                            "file_index": index + 1,
                                            "file_count": len(ONNX_DOWNLOAD_FILES),
                                            "downloaded_bytes": downloaded_total,
                                            "total_bytes": known_total or None,
                                            "mirror": base_url,
                                        }
                                    )
                    if file_bytes <= 0:
                        raise EmbeddingUnavailableError(f"下载文件为空: {remote_rel}")
                    manifest_files[local_name] = {
                        "remote_path": remote_rel,
                        "size_bytes": file_bytes,
                        "sha256": digest.hexdigest(),
                    }
                version_digest = hashlib.sha256(
                    "|".join(
                        f"{name}:{meta['sha256']}"
                        for name, meta in sorted(manifest_files.items())
                    ).encode("utf-8")
                ).hexdigest()[:12]
                version = f"onnx-fp16-{version_digest}"
                manifest = {
                    "model_id": DEFAULT_MODEL_ID,
                    "source_repo": repo_id,
                    "revision": revision,
                    "precision": ONNX_MODEL_PRECISION,
                    "version": version,
                    "mirror": base_url,
                    "files": manifest_files,
                }
                (staging / "manifest.json").write_text(
                    json.dumps(manifest, ensure_ascii=False, indent=2),
                    encoding="utf-8",
                )
                backup = Path(temp) / "previous"
                if target.exists():
                    target.rename(backup)
                try:
                    staging.rename(target)
                except OSError:
                    if backup.exists() and not target.exists():
                        backup.rename(target)
                    raise
                if backup.exists():
                    shutil.rmtree(backup, ignore_errors=True)
                return {
                    "model_id": DEFAULT_MODEL_ID,
                    "source_repo": repo_id,
                    "precision": ONNX_MODEL_PRECISION,
                    "version": version,
                    "mirror": base_url,
                    "downloaded_bytes": downloaded_total,
                    "path": str(target),
                }
            except Exception as exc:
                last_error = exc
                if mirror != "auto":
                    break
            finally:
                if own_client:
                    client.close()
    raise EmbeddingUnavailableError(
        f"FP16 ONNX 模型权重下载失败：{last_error}"
    ) from last_error


def download_model_weights(
    model_id: str = DEFAULT_MODEL_ID,
    *,
    data_root: str | Path | None = None,
    revision: str = DEFAULT_REVISION,
) -> Path:
    """显式下载模型到运行时 data 根；普通嵌入和检索始终仅访问本地缓存。"""
    if model_id not in MODEL_SPECS:
        raise ValueError(f"不支持的嵌入模型: {model_id}")
    if not isinstance(revision, str) or not revision.strip():
        raise ValueError("revision 必须是非空字符串")
    try:
        from huggingface_hub import snapshot_download
    except ImportError as exc:
        raise EmbeddingUnavailableError(
            "缺少 huggingface-hub；请安装 requirements-embedding.lock"
        ) from exc
    try:
        path = snapshot_download(
            repo_id=model_id,
            revision=revision,
            cache_dir=str(_model_cache_dir(data_root)),
            local_files_only=False,
            allow_patterns=[
                "*.json",
                "*.model",
                "*.safetensors",
                "*.bin",
                "*.txt",
                "*.tiktoken",
                "*.merges",
                "*.vocab",
            ],
        )
    except OSError as exc:
        raise EmbeddingUnavailableError(f"模型权重下载失败: {model_id}") from exc
    return Path(path)


class LocalMultimodalEmbedder:
    """本地 Chinese-CLIP 或 SigLIP 编码器，默认使用中文基准较优的 Chinese-CLIP。"""

    def __init__(
        self,
        model_id: str = DEFAULT_MODEL_ID,
        *,
        data_root: str | Path | None = None,
        revision: str = DEFAULT_REVISION,
        device: str | None = None,
        backend: _EmbeddingBackend | None = None,
        batch_size: int | None = None,
    ) -> None:
        if model_id not in MODEL_SPECS:
            raise ValueError(f"不支持的嵌入模型: {model_id}")
        if not isinstance(revision, str) or not revision.strip():
            raise ValueError("revision 必须是非空字符串")
        if batch_size is not None:
            resolve_image_batch_size(batch_size)
        self.model_id = model_id
        self.model_version = revision
        self.dimensions = MODEL_SPECS[model_id]
        self.revision = revision
        self.device = device
        self._data_root = data_root
        self._backend = backend
        self.batch_size = batch_size
        if backend is not None and backend.model_version:
            self.model_version = backend.model_version

    def _load_onnx_backend(self) -> _EmbeddingBackend | None:
        if self.model_id != DEFAULT_MODEL_ID:
            return None
        try:
            model_dir = onnx_model_dir(self._data_root)
            files = _resolve_onnx_model_files(model_dir)
        except (OSError, ValueError):
            return None
        if files is None:
            return None
        try:
            import numpy as np
            import onnxruntime as ort
        except ImportError as exc:
            raise EmbeddingUnavailableError(
                "检测到本地 ONNX 权重，但缺少 onnxruntime 或 numpy 依赖"
            ) from exc
        backend = _OnnxChineseClipBackend(
            model_dir=model_dir,
            files=files,
            device=self.device,
            ort=ort,
            np=np,
        )
        self.model_version = backend.model_version
        self.device = backend.device
        return backend

    def _load_backend(self) -> _EmbeddingBackend:
        onnx_backend = self._load_onnx_backend()
        if onnx_backend is not None:
            return onnx_backend
        try:
            import torch
            from transformers import AutoModel, AutoProcessor
        except ImportError as exc:
            raise EmbeddingUnavailableError(
                "缺少嵌入依赖；请安装 requirements-embedding.lock"
            ) from exc

        device = self.device
        if device is None:
            device = "cuda" if torch.cuda.is_available() else "cpu"
        model_options = {
            "revision": self.revision,
            "cache_dir": str(_model_cache_dir(self._data_root)),
            "local_files_only": True,
            "trust_remote_code": False,
        }
        try:
            processor = AutoProcessor.from_pretrained(self.model_id, **model_options)
            model = AutoModel.from_pretrained(self.model_id, **model_options)
        except Exception as exc:
            message = f"本地模型权重不可用: {self.model_id}"
            if self.model_id == DEFAULT_MODEL_ID and self.revision == DEFAULT_REVISION:
                message += "；请在 setup 执行 python -m gw.asset_registry.prefetch_weights（使用相同运行态）"
            raise EmbeddingUnavailableError(message) from exc
        model.to(device)
        model.eval()
        model_version = (
            getattr(getattr(model, "config", None), "_commit_hash", None)
            or self.revision
        )
        self.device = device
        self.model_version = str(model_version)
        return _TransformersBackend(
            model_id=self.model_id,
            model_version=self.model_version,
            device=device,
            processor=processor,
            model=model,
            torch=torch,
        )

    def _get_backend(self) -> _EmbeddingBackend:
        if self._backend is None:
            self._backend = self._load_backend()
            self.model_version = self._backend.model_version
        return self._backend

    def release_vision_session(self) -> None:
        """释放后台批量图像编码使用的临时视觉会话（如 GPU 显存）。"""
        releaser = getattr(self._backend, "release_vision_session", None)
        if callable(releaser):
            releaser()

    def close(self) -> None:
        closer = getattr(self._backend, "close", None)
        if callable(closer):
            closer()
        self._backend = None

    def encode_text(self, text: str) -> tuple[float, ...]:
        if not isinstance(text, str) or not text.strip():
            raise ValueError("text 必须是非空字符串")
        return normalize_embedding(
            self._get_backend().encode_text(text), self.dimensions
        )

    def encode_image(self, image: Any) -> tuple[float, ...]:
        if image is None:
            raise ValueError("image 不能为空")
        return normalize_embedding(
            self._get_backend().encode_image(image), self.dimensions
        )

    def encode_images(
        self, images: Sequence[Any], *, batch_size: int | None = None
    ) -> list[tuple[float, ...]]:
        """批量编码图像/镜头帧；输出顺序与输入一致，并与单帧 ``encode_image`` 等价。"""
        if isinstance(images, (str, bytes, bytearray)):
            raise ValueError("images 必须是图像序列")
        items = list(images)
        if any(image is None for image in items):
            raise ValueError("image 不能为空")
        if not items:
            return []
        step = resolve_image_batch_size(
            batch_size if batch_size is not None else self.batch_size
        )
        raw_vectors = _encode_backend_images(self._get_backend(), items, step)
        if len(raw_vectors) != len(items):
            raise RuntimeError("批量图像编码返回数量与输入不一致")
        return [
            normalize_embedding(vector, self.dimensions) for vector in raw_vectors
        ]

    def index_document(
        self,
        engine: SQLiteVecEngine,
        *,
        asset_id: str,
        title: str,
        content: str,
        image: Any | None = None,
    ) -> bool:
        """写入 FTS 文档和本地向量；嵌入缺失时只写 FTS5。"""
        try:
            embedding = (
                self.encode_image(image)
                if image is not None
                else self.encode_text(f"{title}\n{content}".strip())
            )
        except EmbeddingUnavailableError:
            return engine.upsert_document(
                asset_id=asset_id,
                title=title,
                content=content,
            )
        engine.switch_embedding_model(
            model_id=self.model_id,
            model_version=self.model_version,
            dimensions=self.dimensions,
        )
        return engine.upsert_document(
            asset_id=asset_id,
            title=title,
            content=content,
            embedding=embedding,
        )

    def search(
        self,
        engine: SQLiteVecEngine,
        query: str,
        *,
        limit: int = 20,
        candidate_limit: int | None = None,
    ):
        """嵌入可用且索引模型一致时融合双轨，否则只走 FTS5。"""
        from gw.asset_registry.hybrid_search import HybridAssetSearcher

        searcher = HybridAssetSearcher(engine)
        metadata = engine.index_metadata()
        if (
            not engine.vector_enabled
            or metadata is None
            or metadata.model_id != self.model_id
            or metadata.dimensions != self.dimensions
        ):
            return searcher.search(query, limit=limit, candidate_limit=candidate_limit)
        try:
            query_vector = self.encode_text(query)
        except EmbeddingUnavailableError:
            return searcher.search(query, limit=limit, candidate_limit=candidate_limit)
        if metadata.model_version != self.model_version:
            return searcher.search(query, limit=limit, candidate_limit=candidate_limit)
        return searcher.search(
            query,
            query_vector=query_vector,
            limit=limit,
            candidate_limit=candidate_limit,
        )
