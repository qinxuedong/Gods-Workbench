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

"""镜头向量嵌入单例与查询缓存运行时。"""

from __future__ import annotations

import contextlib
import sys
import threading
from collections import OrderedDict
from pathlib import Path
from typing import Any

from gw.asset_registry import repository as repo
from gw.asset_registry.router.common import get_cross_domain_hook
from gw.core import storage
from gw.core.errors import CleanroomException

MAX_SHOT_SEARCH_LIMIT = 50


DEFAULT_SHOT_SEARCH_LIMIT = 20


def _round_ms(value: float | None) -> float | None:
    """毫秒观测值统一保留 3 位小数；阶段未执行时如实返回 None。"""
    return round(value, 3) if value is not None else None


def _shot_search_limit(raw: str | None) -> int:
    """按字符串解析镜头检索 limit，缺省 20，越界或非整数返回 400。"""
    if raw is None:
        return DEFAULT_SHOT_SEARCH_LIMIT
    try:
        value = int(raw)
    except (TypeError, ValueError):
        raise CleanroomException(400, "INVALID_LIMIT", "limit 必须是整数") from None
    if type(value) is not int or value < 1 or value > MAX_SHOT_SEARCH_LIMIT:
        raise CleanroomException(
            400,
            "INVALID_LIMIT",
            f"limit 超出当前查询允许范围（1 到 {MAX_SHOT_SEARCH_LIMIT}）",
        )
    return value


def _keyword_recalled_assets(
    query: str, limit: int, *, raw: dict[str, Any] | None = None
) -> list[str]:
    """补齐「镜头文本命中、但资产检索文档未命中」的候选资产。

    检索文档只收录资产级标签与路径，镜头标签与摘要由 ``list_assets`` 既有的
    关键词匹配覆盖；这里只取候选 id，词面加权仍由镜头下钻完成，因此不改变
    既有资产检索的召回口径与排序。改为复用同一份只读注册表快照与
    预收敛词面字段，避免逐请求反序列化整表 + 逐条详情装饰 + 挂载探测。
    """
    snapshot = raw if raw is not None else repo.readonly_registry_snapshot()
    try:
        return repo.keyword_recalled_asset_ids(snapshot, query, limit)
    except CleanroomException:
        return []


def _exact_lexical_assets(
    query: str,
    candidate_ids: list[str],
    *,
    raw: dict[str, Any],
) -> list[str]:
    """筛选与查询严格匹配资产名、主名（stem）或稳定 ID 的精确词面候选。

    仅当查询整体与资产名/主名/ID 严格相等（忽略大小写）时才视为精确词面命中，
    避免泛子串召回（``extra_asset_ids``）将普通词撞车的无关资产/兄弟镜头误提权。
    """
    needle = query.strip().casefold()
    if not needle or not candidate_ids:
        return []
    assets = raw.get("assets", {}) if isinstance(raw, dict) else {}
    if not isinstance(assets, dict):
        return []
    exact: list[str] = []
    for asset_id in candidate_ids:
        record = assets.get(asset_id)
        if not isinstance(record, dict):
            continue
        aid = str(record.get("asset_id") or asset_id).strip().casefold()
        name = str(record.get("name") or "").strip().casefold()
        stem = Path(name).stem.casefold() if name else ""
        if needle in (aid, name, stem):
            exact.append(asset_id)
    return exact


def _decode_shot_vector_frame(source: Path, sample_sec: float) -> bytes:
    """按需加载媒体解码器，避免状态检查触发模型或解码初始化。"""
    return get_cross_domain_hook("decode_keyframe_to_memory")(source, sample_sec)


def _shot_vector_model_status() -> dict[str, Any]:
    """检测依赖、权重缓存与真实 CPU 探针状态（不加载模型权重到内存）。"""
    return repo.shot_vector_model_status()


def _asr_status() -> dict[str, Any]:
    from gw.asset_registry import asr_transcription

    selected = asr_transcription.settings()
    return {**selected, **asr_transcription.model_status(selected["engine"], selected["model"])}


_SHOT_VECTOR_EMBEDDER_LOCK = threading.RLock()


_SHOT_VECTOR_EMBEDDER_KEY = None


_SHOT_VECTOR_EMBEDDER = None


_QUERY_EMBED_CACHE: OrderedDict[tuple[str, str, str, str], tuple[float, ...]] = (
    OrderedDict()
)


_QUERY_EMBED_CACHE_LOCK = threading.RLock()


_QUERY_EMBED_CACHE_MAX_ENTRIES = 512


_QUERY_EMBED_CACHE_STATS: dict[str, Any] = {
    "hits": 0,
    "misses": 0,
    "model_version": None,
}


def _query_embed_cache_snapshot() -> dict[str, Any]:
    """查询嵌入缓存状态快照（/shot-vectors/status 暴露）。

    bench/QA 逐轮取两次快照差值即得该轮命中数（bench 为串行请求，差值口径
    无并发歧义）。
    """
    with _QUERY_EMBED_CACHE_LOCK:
        return {
            "size": len(_QUERY_EMBED_CACHE),
            "max_entries": _QUERY_EMBED_CACHE_MAX_ENTRIES,
            "hits": _QUERY_EMBED_CACHE_STATS["hits"],
            "misses": _QUERY_EMBED_CACHE_STATS["misses"],
            "model_version": _QUERY_EMBED_CACHE_STATS["model_version"],
        }


def _embedding_runtime_snapshot() -> dict[str, Any]:
    """嵌入运行时线程/CUDA 配置快照。

    只读已加载的 torch（sys.modules），不主动触发导入与模型加载；未加载时
    字段如实为 null。真机 bench 顺序为先跑检索再抓 /shot-vectors/status，
    此时 torch 已随编码器单例加载，读数完整。
    """
    torch_module = sys.modules.get("torch")
    snapshot: dict[str, Any] = {
        "torch_loaded": torch_module is not None,
        "torch_version": None,
        "torch_num_threads": None,
        "torch_num_interop_threads": None,
        "cuda_available": None,
        "cuda_device_count": None,
        "cuda_device_name": None,
    }
    if torch_module is None:
        return snapshot
    with contextlib.suppress(Exception):  # 可选 torch 运行时探测失败时返回基础快照
        snapshot["torch_version"] = str(getattr(torch_module, "__version__", ""))
        snapshot["torch_num_threads"] = int(torch_module.get_num_threads())
        snapshot["torch_num_interop_threads"] = int(
            torch_module.get_num_interop_threads()
        )
    with contextlib.suppress(Exception):  # 可选 CUDA 设备探测失败时按不可用处理
        cuda = torch_module.cuda
        snapshot["cuda_available"] = bool(cuda.is_available())
        if snapshot["cuda_available"]:
            snapshot["cuda_device_count"] = int(cuda.device_count())
            snapshot["cuda_device_name"] = str(cuda.get_device_name(0))
    return snapshot


SHOT_VECTOR_REASON_FEATURE_DISABLED = "feature_disabled"  # 开关未启用


SHOT_VECTOR_REASON_MODEL_NOT_READY = "model_not_ready"  # 依赖/权重未就绪


SHOT_VECTOR_REASON_ENGINE_DISABLED = "engine_vector_disabled"  # 引擎向量轨未启用


SHOT_VECTOR_REASON_INDEX_METADATA_MISSING = "index_metadata_missing"  # 索引元数据未写入


SHOT_VECTOR_REASON_INDEX_MODEL_ID_MISSING = "index_model_id_missing"  # 索引缺模型 id


SHOT_VECTOR_REASON_INDEX_DIMENSION_MISMATCH = "index_dimension_mismatch"  # 维数不一致


SHOT_VECTOR_REASON_INDEX_MODEL_MISMATCH = "index_model_mismatch"  # 索引模型非默认模型


SHOT_VECTOR_REASON_QUERY_VECTOR_UNAVAILABLE = "query_vector_unavailable"  # 查询向量未计算


SHOT_VECTOR_REASON_QUERY_VECTOR_ENCODE_ERROR = "query_vector_encode_error"  # 查询向量计算异常


SHOT_VECTOR_REASON_ENGINE_SEARCH_DEGRADED = "engine_vector_search_degraded"  # 引擎侧查询降级


def _shot_vector_readiness(
    *,
    feature_enabled: bool,
    model_status: dict[str, Any],
    engine: Any,
    index_metadata: Any,
) -> tuple[bool, str | None]:
    """按判定链顺序评估向量轨就绪性，返回 (ready, reason)。

    reason 为向量轨降级原因枚举字符串，就绪时为 None。判定顺序与历史布尔链一致
    （开关 → 模型 → 引擎 → 索引元数据 → 模型 id → 维数），不改变降级语义。
    """
    if not feature_enabled:
        return False, SHOT_VECTOR_REASON_FEATURE_DISABLED
    if not model_status.get("ready"):
        return False, SHOT_VECTOR_REASON_MODEL_NOT_READY
    if not engine.vector_enabled:
        return False, SHOT_VECTOR_REASON_ENGINE_DISABLED
    if index_metadata is None:
        return False, SHOT_VECTOR_REASON_INDEX_METADATA_MISSING
    if not index_metadata.model_id:
        return False, SHOT_VECTOR_REASON_INDEX_MODEL_ID_MISSING
    if index_metadata.dimensions != engine.dimensions:
        return False, SHOT_VECTOR_REASON_INDEX_DIMENSION_MISMATCH
    return True, None


def _encode_shot_query(query: str, *, expected_model_version: str | None):
    """按运行时数据根复用本地编码器，避免每次检索重复加载整模型。

    模型单例之上加查询嵌入精确键缓存（键含数据根/模型 id/模型
    版本/查询原文），命中路径不再进入推理；``model_version`` 变更即整表
    失效，hit/miss 计数经 /shot-vectors/status 暴露。编码与版本校验语义
    与无缓存时逐位一致（含 ``expected_model_version`` 不符返回 None）。
    """
    global _SHOT_VECTOR_EMBEDDER_KEY, _SHOT_VECTOR_EMBEDDER
    from gw.asset_registry.embedder import DEFAULT_MODEL_ID, LocalMultimodalEmbedder

    key = (str(storage.data_root()), DEFAULT_MODEL_ID)
    with _SHOT_VECTOR_EMBEDDER_LOCK:
        if key != _SHOT_VECTOR_EMBEDDER_KEY or _SHOT_VECTOR_EMBEDDER is None:
            _SHOT_VECTOR_EMBEDDER_KEY = key
            _SHOT_VECTOR_EMBEDDER = LocalMultimodalEmbedder(
                DEFAULT_MODEL_ID, data_root=storage.data_root()
            )
        actual_version = _SHOT_VECTOR_EMBEDDER.model_version
        cache_key = (key[0], key[1], actual_version, query)
        embedding = None
        cleared_cache = False
        previous_version: str | None = None
        with _QUERY_EMBED_CACHE_LOCK:
            previous_version = _QUERY_EMBED_CACHE_STATS["model_version"]
            if previous_version is not None and previous_version != actual_version:
                _QUERY_EMBED_CACHE.clear()
                cleared_cache = True
            cached = _QUERY_EMBED_CACHE.get(cache_key)
            if cached is not None:
                _QUERY_EMBED_CACHE_STATS["model_version"] = actual_version
                _QUERY_EMBED_CACHE.move_to_end(cache_key)
                _QUERY_EMBED_CACHE_STATS["hits"] += 1
                embedding = cached
            else:
                _QUERY_EMBED_CACHE_STATS["misses"] += 1
                # 首推理（或版本切换）完成前不把占位版本（如 "main"）
                # 提前写入统计快照，改为暴露 "resolving"，避免并发 /status 误报。
                if previous_version is None or cleared_cache:
                    _QUERY_EMBED_CACHE_STATS["model_version"] = "resolving"
        if embedding is None:
            # encode_text 现返回 list[float]；入库前固化为 tuple，缓存值
            # 不可被下游原地改写，命中值与现算值逐位一致。
            try:
                embedding = tuple(_SHOT_VECTOR_EMBEDDER.encode_text(query))
            except BaseException:
                with _QUERY_EMBED_CACHE_LOCK:
                    if _QUERY_EMBED_CACHE_STATS["model_version"] == "resolving":
                        _QUERY_EMBED_CACHE_STATS["model_version"] = (
                            None if cleared_cache else previous_version
                        )
                raise
            # 懒加载下 model_version 在推理期间才解析为真实 commit（占位 →
            # 实值）：缓存键、版本统计与期望比较必须取推理后的编码器版本；
            # 取推理前快照会让进程重启后首个请求误判版本不符 →
            # 避免 query_vector_unavailable 降级丢命中。
            resolved_version = _SHOT_VECTOR_EMBEDDER.model_version
            with _QUERY_EMBED_CACHE_LOCK:
                if (
                    previous_version is not None
                    and previous_version != resolved_version
                    and not cleared_cache
                ):
                    _QUERY_EMBED_CACHE.clear()
                _QUERY_EMBED_CACHE_STATS["model_version"] = resolved_version
                if resolved_version != actual_version:
                    cache_key = (key[0], key[1], resolved_version, query)
                _QUERY_EMBED_CACHE[cache_key] = embedding
                _QUERY_EMBED_CACHE.move_to_end(cache_key)
                while len(_QUERY_EMBED_CACHE) > _QUERY_EMBED_CACHE_MAX_ENTRIES:
                    _QUERY_EMBED_CACHE.popitem(last=False)
            actual_version = resolved_version
        if (
            not expected_model_version
            or actual_version != expected_model_version
        ):
            return None
        return embedding



def reset_embedder_and_query_cache() -> None:
    """在模型权重更新后关闭旧嵌入实例并清空查询嵌入缓存。"""
    global _SHOT_VECTOR_EMBEDDER, _SHOT_VECTOR_EMBEDDER_KEY
    with _SHOT_VECTOR_EMBEDDER_LOCK:
        if _SHOT_VECTOR_EMBEDDER is not None:
            closer = getattr(_SHOT_VECTOR_EMBEDDER, "close", None)
            if callable(closer):
                closer()
        _SHOT_VECTOR_EMBEDDER = None
        _SHOT_VECTOR_EMBEDDER_KEY = None
        with _QUERY_EMBED_CACHE_LOCK:
            _QUERY_EMBED_CACHE.clear()
            _QUERY_EMBED_CACHE_STATS["model_version"] = None
