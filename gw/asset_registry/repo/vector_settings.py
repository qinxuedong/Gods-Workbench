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

"""向量模型开关、就绪状态与视觉语义召回入口。"""

from __future__ import annotations

import contextlib
import importlib.util
import os
import sqlite3
from pathlib import Path
from typing import Any

from gw.asset_registry.repo.list_filters import _asset_category
from gw.asset_registry.repo.store import (
    ASSET_SEARCH_INDEX_FILENAME,
    _visible,
)
from gw.core import storage
from gw.core.errors import CleanroomException

_SHOT_VECTOR_SETTINGS_NAMESPACE = "asset_shot_vector_settings"

def shot_vector_enabled() -> bool:
    """读取镜头向量开关；缺少设置时默认关闭。"""
    value = storage.load(_SHOT_VECTOR_SETTINGS_NAMESPACE, {})
    return isinstance(value, dict) and value.get("enabled") is True


def set_shot_vector_enabled(enabled: bool) -> bool:
    """持久化镜头向量开关，关闭时保留已有向量。"""
    if not isinstance(enabled, bool):
        raise ValueError("enabled 必须是布尔值")
    state = storage.JsonState(_SHOT_VECTOR_SETTINGS_NAMESPACE, lambda: {"enabled": False})
    state.mutate(lambda value: value.update(enabled=enabled))
    return enabled


def _missing_python_modules(names: tuple[str, ...]) -> list[str]:
    missing: list[str] = []
    for name in names:
        try:
            available = importlib.util.find_spec(name) is not None
        except (ImportError, ValueError):
            available = False
        if not available:
            missing.append(name)
    return missing


def _torch_embedding_cached(model_id: str) -> bool:
    model_dir = storage.data_root() / "models" / "embeddings" / (
        "models--" + model_id.replace("/", "--")
    )
    try:
        for snapshot in (model_dir / "snapshots").iterdir():
            if not snapshot.is_dir():
                continue
            has_config = (snapshot / "config.json").is_file()
            has_processor = (snapshot / "preprocessor_config.json").is_file()
            has_weights = any(
                (snapshot / filename).is_file()
                for filename in ("model.safetensors", "pytorch_model.bin")
            )
            has_sharded = (
                (snapshot / "model.safetensors.index.json").is_file()
                and any(snapshot.glob("*.safetensors"))
            ) or (
                (snapshot / "pytorch_model.bin.index.json").is_file()
                and any(snapshot.glob("pytorch_model-*.bin"))
            )
            if has_config and has_processor and (has_weights or has_sharded):
                return True
    except OSError:
        return False
    return False


def shot_vector_model_status() -> dict[str, Any]:
    """检测本地轻量 ONNX（FP16）或可选 PyTorch 嵌入依赖、权重缓存与真实探针状态。"""
    from gw.asset_registry.embedder import (
        DEFAULT_MODEL_ID,
        onnx_model_status,
        probe_onnx_runtime,
    )

    onnx_missing = _missing_python_modules(("onnxruntime", "numpy"))
    onnx_info = onnx_model_status(storage.data_root())
    onnx_deps_ready = not onnx_missing
    onnx_cached = bool(onnx_info.get("weights_cached"))
    probe = probe_onnx_runtime(storage.data_root()) if onnx_deps_ready and onnx_cached else None
    probe_ok = bool(probe and probe.get("ok"))
    onnx_ready = onnx_deps_ready and onnx_cached and probe_ok
    onnx_error_code = probe.get("error_code") if isinstance(probe, dict) else None
    if onnx_deps_ready and onnx_cached and onnx_error_code is None and not probe_ok:
        onnx_error_code = "ONNX_PROBE_FAILED"

    torch_missing = _missing_python_modules(("torch", "transformers", "huggingface_hub"))
    torch_cached = _torch_embedding_cached(DEFAULT_MODEL_ID)
    torch_deps_ready = not torch_missing
    torch_ready = torch_deps_ready and torch_cached

    dependencies_ready = onnx_deps_ready or torch_deps_ready
    weights_cached = onnx_cached or torch_cached
    ready = onnx_ready or torch_ready
    runtime_backend = "onnx" if onnx_ready else "torch" if torch_ready else "none"
    device = "cpu" if ready else None
    return {
        "model_id": DEFAULT_MODEL_ID,
        "dependencies_ready": dependencies_ready,
        "missing_dependencies": [] if dependencies_ready else torch_missing,
        "weights_cached": weights_cached,
        "ready": ready,
        "runtime_backend": runtime_backend,
        "device": device,
        "onnx_dependencies_ready": onnx_deps_ready,
        "onnx_missing_dependencies": onnx_missing,
        "onnx_weights_cached": onnx_cached,
        "onnx_ready": onnx_ready,
        "onnx_error_code": onnx_error_code,
        "model_precision": onnx_info.get("precision") if onnx_cached else None,
        "model_version": onnx_info.get("version") if onnx_cached else None,
    }


def _asset_local_video_path(asset: dict[str, Any]) -> Path | None:
    """只从当前允许根解析资产相对路径，并拒绝符号链接越界。"""
    root_id = str(asset.get("root_id") or "")
    relpath = str(asset.get("canonical_relpath") or "")
    if not root_id or not relpath:
        return None
    try:
        canonical = storage.canonical_relpath(relpath)
    except CleanroomException:
        return None
    for root in storage.allowed_roots():
        if storage.root_identity_id(root) != root_id:
            continue
        resolved_root = storage.resolve_mount_path(str(root))
        if resolved_root is None:
            return None
        try:
            resolved_root = Path(resolved_root).resolve(strict=True)
            source = resolved_root.joinpath(*canonical.split("/")).resolve(strict=True)
            source.relative_to(resolved_root)
        except (OSError, RuntimeError, ValueError):
            return None
        return source if source.is_file() else None
    return None


class EmbeddingModelChangedMidBatchError(RuntimeError):
    """向量批次执行期间检测到模型版本变化，必须中止且不得清表。"""


def _shot_embedding_model_compatible(
    metadata: Any,
    *,
    model_id: str | None = None,
    model_version: str | None = None,
    dimensions: int | None = None,
) -> bool:
    """判断已有镜头/图片向量索引元数据是否与当前目标模型兼容。

    - 旧 PyTorch 路径 ``model_version="main"`` 保留通配语义；
    - ONNX 等真实版本按严格相等比较（缺失版本视为不兼容）。
    """
    if metadata is None:
        return model_id is None and model_version is None and dimensions is None
    if model_id is not None:
        current_model_id = getattr(metadata, "model_id", None)
        if current_model_id is None or current_model_id != model_id:
            return False
    if dimensions is not None:
        try:
            if int(getattr(metadata, "dimensions", 0) or 0) != int(dimensions):
                return False
        except (TypeError, ValueError):
            return False
    if model_version is not None:
        if model_version == "main":
            return True
        current_version = getattr(metadata, "model_version", None)
        if current_version is None:
            return False
        return str(current_version) == str(model_version)
    return True


def _resolve_encoder_target(
    embedder: Any = None, *, model_id: str | None = None
) -> tuple[str, str | None, int]:
    """解析编码器的真实目标模型 id/版本/维度（不触发后端加载）。"""
    from gw.asset_registry.embedder import DEFAULT_MODEL_ID, MODEL_SPECS

    target_model_id = (
        getattr(embedder, "model_id", None) or model_id or DEFAULT_MODEL_ID
    )
    version = getattr(embedder, "resolved_model_version", None)
    if not version:
        version = getattr(embedder, "model_version", None)
    dims = getattr(embedder, "resolved_dimensions", None)
    if not isinstance(dims, int) or dims <= 0:
        dims = getattr(embedder, "dimensions", None)
    if not isinstance(dims, int) or dims <= 0:
        dims = MODEL_SPECS.get(target_model_id, 512)
    return str(target_model_id), (str(version) if version else None), int(dims)


def prepare_embedding_model(
    engine: Any,
    *,
    model_id: str,
    model_version: str,
    dimensions: int,
    quantization: str = "float32",
    verify: Any = None,
) -> str:
    """批首统一模型准备入口：返回 unchanged / migrated / unavailable。

    在任何 covered/skipped/复用/写入前完成校验；需要迁移时先通过 ``verify``
    验证至少一次真实编码成功，随后由 ``switch_embedding_model`` 单事务原子迁移。
    验证失败时不清表，返回 ``unavailable``。
    """
    metadata_reader = getattr(engine, "index_metadata", None)
    metadata = metadata_reader() if callable(metadata_reader) else None
    stored_quantization = (
        str(metadata.quantization or "float32") if metadata is not None else None
    )
    if (
        metadata is not None
        and metadata.model_id == model_id
        and metadata.model_version == model_version
        and int(getattr(metadata, "dimensions", 0) or 0) == int(dimensions)
        and stored_quantization == quantization
    ):
        return "unchanged"
    if verify is not None:
        try:
            verify()
        except Exception:
            return "unavailable"
    engine.switch_embedding_model(
        model_id=model_id,
        model_version=model_version,
        dimensions=dimensions,
        quantization=quantization,
    )
    return "migrated"


def search_index_presence(
    *, expected_model_id: str | None = None, data_root: Path | None = None
) -> tuple[
    set[str],
    dict[str, set[tuple[int, str]]],
    dict[str, set[tuple[int, str]]],
]:
    """只读返回 SQLite 已落盘文档资产集合、及按资产聚合的镜头/已覆盖向量 `(shot_index, content_hash)` 映射。"""
    base_root = Path(data_root) if data_root is not None else storage.data_root()
    db_path = base_root / ASSET_SEARCH_INDEX_FILENAME
    if not db_path.is_file():
        return set(), {}, {}
    try:
        conn = sqlite3.connect(db_path)
        try:
            docs = {
                str(row[0])
                for row in conn.execute("SELECT asset_id FROM c18_documents").fetchall()
            }
            meta = conn.execute(
                "SELECT model_id FROM mvp1_index_metadata WHERE id=1"
            ).fetchone()
            meta_model = None if meta is None else meta[0]
            model_compatible = not (
                expected_model_id is not None
                and meta_model is not None
                and meta_model != expected_model_id
            )
            shot_pairs: dict[str, set[tuple[int, str]]] = {}
            vector_pairs: dict[str, set[tuple[int, str]]] = {}
            for row in conn.execute(
                """SELECT s.asset_id, s.shot_index, s.content_hash,
                          EXISTS(
                              SELECT 1 FROM mvp1_shot_embedding_rows er
                              WHERE er.shot_row_id = s.row_id
                                AND er.content_hash = s.content_hash
                          ) AS has_vec
                   FROM mvp1_shots s"""
            ).fetchall():
                aid = str(row[0])
                pair = (int(row[1]), str(row[2]))
                shot_pairs.setdefault(aid, set()).add(pair)
                if model_compatible and bool(row[3]):
                    vector_pairs.setdefault(aid, set()).add(pair)
        finally:
            conn.close()
    except sqlite3.Error:
        return set(), {}, {}
    return docs, shot_pairs, vector_pairs


def count_shots_missing_vectors() -> int:
    """只读统计当前检索索引中尚缺少对应内容哈希帧向量的镜头数。"""
    db_path = storage.data_root() / ASSET_SEARCH_INDEX_FILENAME
    if not db_path.is_file():
        return 0
    try:
        conn = sqlite3.connect(db_path)
        try:
            row = conn.execute(
                """SELECT COUNT(*)
                   FROM mvp1_shots s
                   WHERE NOT EXISTS (
                       SELECT 1 FROM mvp1_shot_embedding_rows er
                       WHERE er.shot_row_id = s.row_id AND er.content_hash = s.content_hash
                   )"""
            ).fetchone()
        finally:
            conn.close()
    except sqlite3.Error:
        return 0
    return int(row[0]) if row else 0

IMAGE_VECTOR_EXTENSIONS = frozenset(
    {".jpg", ".jpeg", ".png", ".webp", ".bmp", ".tif", ".tiff", ".gif"}
)
_IMAGE_VECTOR_DECODE_MAX_SIDE = 512

def is_vectorizable_image_asset(asset: dict[str, Any]) -> bool:
    """判断资产是否为可建立静态图片视觉向量的本地图片。"""
    if not isinstance(asset, dict) or not _visible(asset):
        return False
    if asset.get("is_remote") is True:
        return False
    if _asset_category(asset) != "image":
        return False
    name = str(asset.get("canonical_relpath") or asset.get("name") or "")
    ext = Path(name).suffix.lower()
    return ext in IMAGE_VECTOR_EXTENSIONS


def _asset_local_image_path(asset: dict[str, Any]) -> Path | None:
    """从允许根解析本地图片路径，复用符号链接越界防护。"""
    return _asset_local_video_path(asset)


def _image_content_hash(asset: dict[str, Any], source: Path | None = None) -> str:
    """生成稳定的图片内容哈希，优先使用扫描期 sha256 或内容指纹。"""
    for field in ("sha256", "content_fingerprint"):
        value = asset.get(field)
        if isinstance(value, str) and value.strip():
            return f"{field}:{value.strip()}"
    asset_id = str(asset.get("asset_id") or asset.get("id") or "").strip()
    size_bytes = asset.get("size_bytes")
    modified = str(asset.get("modified_at") or "")
    if source is not None:
        try:
            st = source.stat()
            size_bytes = st.st_size
            modified = str(int(st.st_mtime_ns))
        except OSError:
            pass
    return f"meta:{asset_id}:{size_bytes}:{modified}"


def _load_image_for_embedding(source: Path) -> Any:
    """以受控分辨率（最长边 ≤512px）加载静态图片为 RGB PIL.Image，避免超大图占满内存。"""
    from PIL import Image

    with Image.open(source) as raw:
        with contextlib.suppress(Exception):  # 单帧格式不支持 seek(0) 时直接按当前帧解码
            raw.seek(0)
        image = raw.convert("RGB")
        if max(image.size) > _IMAGE_VECTOR_DECODE_MAX_SIDE:
            image.thumbnail(
                (_IMAGE_VECTOR_DECODE_MAX_SIDE, _IMAGE_VECTOR_DECODE_MAX_SIDE)
            )
        return image


def _resolve_visual_max_distance() -> float:
    from gw.asset_registry.hybrid_search import (
        DEFAULT_VISUAL_SEMANTIC_MAX_DISTANCE,
        VISUAL_SEMANTIC_MAX_DISTANCE_ENV,
    )

    raw = os.environ.get(VISUAL_SEMANTIC_MAX_DISTANCE_ENV, "").strip()
    if raw:
        try:
            value = float(raw)
            if 0.0 < value <= 2.0:
                return value
        except ValueError:
            pass
    return DEFAULT_VISUAL_SEMANTIC_MAX_DISTANCE


def _encode_visual_search_query(
    query: str, *, expected_model_version: str | None
) -> tuple[float, ...] | None:
    """委托 routes_asset_registry 的共享编码器单例与 _QUERY_EMBED_CACHE（按调用期动态导入防循环引用）。"""
    from gw.api import routes_asset_registry

    result = routes_asset_registry._encode_shot_query(
        query, expected_model_version=expected_model_version
    )
    if result is None:
        return None
    return tuple(result)


def _merge_visual_recall_hits(
    img_matches: list[Any],
    shot_matches: list[Any],
    max_dist: float,
    hybrid_search: Any,
) -> dict[str, dict[str, Any]]:
    """合并图片与镜头向量召回结果并按距离截断计算 RRF 分数。"""
    best_by_asset: dict[str, tuple[float, str]] = {}
    for source, matches in (("image", img_matches), ("shot", shot_matches)):
        for m in matches:
            dist = float(m.distance)
            if dist <= max_dist:
                aid = str(m.asset_id)
                prev = best_by_asset.get(aid)
                if prev is None or dist < prev[0]:
                    best_by_asset[aid] = (dist, source)
    if not best_by_asset:
        return {}
    ordered = sorted(best_by_asset.items(), key=lambda pair: (pair[1][0], pair[0]))
    cutoff_dist = min(max_dist, ordered[0][1][0] + 0.16)
    hits: dict[str, dict[str, Any]] = {}
    rank = 0
    for aid, (dist, source) in ordered:
        if dist > cutoff_dist:
            continue
        rank += 1
        similarity = max(-1.0, min(1.0, 1.0 - (dist * dist) / 2.0))
        hits[aid] = {
            "rank": rank,
            "rrf": hybrid_search.ASSET_VISUAL_RRF_WEIGHT / (hybrid_search.ASSET_HYBRID_RRF_K + rank),
            "distance": dist,
            "similarity": similarity,
            "source": source,
        }
    return hits


def _semantic_visual_recall_for_assets(
    query: str,
) -> tuple[str, str | None, str, dict[str, dict[str, Any]]]:
    """素材库顶部搜索框的视觉语义召回轨，任一前置条件未满足时降级为 lexical_only。"""
    from gw.asset_registry import hybrid_search
    from gw.asset_registry.embedder import DEFAULT_MODEL_ID
    from gw.core import sqlite_vec_engine

    clean = (query or "").strip()
    if not clean or len(clean) > sqlite_vec_engine.MAX_QUERY_LENGTH:
        return "lexical_only", "invalid_query", "exact_float32", {}
    if not shot_vector_enabled():
        return "lexical_only", "feature_disabled", "exact_float32", {}
    if not shot_vector_model_status().get("ready"):
        return "lexical_only", "model_not_ready", "exact_float32", {}
    db_path = storage.data_root() / ASSET_SEARCH_INDEX_FILENAME
    if not db_path.is_file():
        return "lexical_only", "index_missing", "exact_float32", {}

    try:
        engine = sqlite_vec_engine.SQLiteVecEngine(db_path)
    except (sqlite3.Error, OSError):
        return "lexical_only", "index_storage_error", "exact_float32", {}

    with engine:
        try:
            if not engine.vector_enabled:
                return "lexical_only", "engine_vector_disabled", "exact_float32", {}
            meta = engine.index_metadata()
            if meta is None or not meta.model_id:
                return "lexical_only", "index_metadata_missing", "exact_float32", {}
            if meta.model_id != DEFAULT_MODEL_ID:
                return "lexical_only", "index_model_mismatch", "exact_float32", {}
            if meta.dimensions != engine.dimensions:
                return "lexical_only", "index_dimension_mismatch", "exact_float32", {}
            total_vectors = engine.image_vector_count() + engine.shot_vector_count()
            strategy = hybrid_search.resolve_visual_retrieval_strategy(total_vectors)
            if total_vectors <= 0:
                return "lexical_only", "no_visual_vectors", strategy, {}
        except (sqlite3.Error, OSError):
            return "lexical_only", "index_storage_error", "exact_float32", {}

        try:
            query_vector = _encode_visual_search_query(clean, expected_model_version=meta.model_version)
        except Exception:
            return "lexical_only", "query_vector_encode_error", strategy, {}
        if query_vector is None:
            return "lexical_only", "query_vector_unavailable", strategy, {}

        max_dist = _resolve_visual_max_distance()
        try:
            img_matches = engine.search_vectors(query_vector, limit=200)
            shot_matches = engine.search_shot_vectors(query_vector, limit=sqlite_vec_engine.MAX_SEARCH_LIMIT)
        except (sqlite3.Error, OSError):
            return "lexical_only", "engine_vector_search_degraded", strategy, {}
        if engine.last_vector_search_degraded and engine.last_shot_vector_search_degraded:
            return "lexical_only", "engine_vector_search_degraded", strategy, {}
        hits = _merge_visual_recall_hits(img_matches, shot_matches, max_dist, hybrid_search)
        return "hybrid", None, strategy, hits
