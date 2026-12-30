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

"""本地设备硬件探测、索引并发档位推荐与运行时并发上下文管理。"""

from __future__ import annotations

import contextlib
import copy
import os
import shutil
import subprocess
import sys
import threading
import time
from concurrent.futures import ThreadPoolExecutor
from typing import Any

from gw.asset_registry.index_state_store import _error
from gw.core import storage

ENRICH_VIDEO_CONCURRENCY = 1
ENRICH_VIDEO_CONCURRENCY_MAX = 4
ENRICH_VIDEO_CONCURRENCY_ENV = "GW_INDEX_VIDEO_CONCURRENCY"
ENRICH_HASH_CONCURRENCY_DEFAULT = 2
ENRICH_HASH_CONCURRENCY_MAX = 4


GIB = 1024 * 1024 * 1024
INDEX_CONCURRENCY_NAMESPACE = "index_concurrency"
INDEX_CONCURRENCY_MODES = ("auto", "manual")
INDEX_EMBEDDING_BATCH_SIZE_MIN = 1
INDEX_EMBEDDING_BATCH_SIZE_MAX = 64
INDEX_EMBEDDING_BATCH_SIZE_AUTO_MAX = 32
INDEX_EMBEDDING_BATCH_SIZE_ENV = "GW_EMBEDDING_BATCH_SIZE"
INDEX_HASH_CONCURRENCY_ENV = "GW_INDEX_ENRICH_CONCURRENCY"
_DEVICE_PROBE_TTL_SECONDS = 30.0
_DEVICE_PROBE_CACHE: tuple[float, dict[str, Any]] | None = None
_DEVICE_PROBE_LOCK = threading.Lock()
_INDEX_CONCURRENCY_ACTIVITY = threading.local()


def _default_index_concurrency_state() -> dict[str, Any]:
    return {
        "schema_version": 1,
        "revision": 1,
        "mode": "auto",
        "video_concurrency": int(ENRICH_VIDEO_CONCURRENCY),
        "hash_concurrency": int(ENRICH_HASH_CONCURRENCY_DEFAULT),
        "embedding_batch_size": 8,
        "updated_at": None,
    }


def _index_concurrency_state() -> storage.JsonState:
    return storage.JsonState(INDEX_CONCURRENCY_NAMESPACE, _default_index_concurrency_state)


def _clamp_int(value: Any, minimum: int, maximum: int, default: int) -> int:
    if isinstance(value, bool) or not isinstance(value, int):
        return max(minimum, min(maximum, int(default)))
    return max(minimum, min(maximum, value))


def _normalize_index_concurrency_state(raw: Any) -> dict[str, Any]:
    state = raw if isinstance(raw, dict) else {}
    mode = str(state.get("mode") or "auto")
    if mode not in INDEX_CONCURRENCY_MODES:
        mode = "auto"
    revision = state.get("revision")
    if isinstance(revision, bool) or not isinstance(revision, int) or revision < 1:
        revision = 1
    return {
        "schema_version": 1,
        "revision": revision,
        "mode": mode,
        "video_concurrency": _clamp_int(
            state.get("video_concurrency"),
            1,
            ENRICH_VIDEO_CONCURRENCY_MAX,
            int(ENRICH_VIDEO_CONCURRENCY),
        ),
        "hash_concurrency": _clamp_int(
            state.get("hash_concurrency"),
            1,
            ENRICH_HASH_CONCURRENCY_MAX,
            int(ENRICH_HASH_CONCURRENCY_DEFAULT),
        ),
        "embedding_batch_size": _clamp_int(
            state.get("embedding_batch_size"),
            INDEX_EMBEDDING_BATCH_SIZE_MIN,
            INDEX_EMBEDDING_BATCH_SIZE_MAX,
            8,
        ),
        "updated_at": state.get("updated_at"),
    }


def _probe_cpu_memory() -> dict[str, Any]:
    cpu_cores = max(1, int(os.cpu_count() or 1))
    physical_cores = None
    total_memory = None
    available_memory = None
    with contextlib.suppress(Exception):  # 可选 psutil 不可用或受限时按未知返回
        import psutil

        physical = psutil.cpu_count(logical=False)
        if physical:
            physical_cores = int(physical)
        memory = psutil.virtual_memory()
        total_memory = int(getattr(memory, "total", 0) or 0) or None
        available_memory = int(getattr(memory, "available", 0) or 0) or None
    if available_memory is None and total_memory is not None:
        available_memory = total_memory
    return {
        "cpu_cores": cpu_cores,
        "physical_cpu_cores": physical_cores,
        "total_memory_bytes": total_memory,
        "available_memory_bytes": available_memory,
    }


def _probe_cuda_gpu() -> dict[str, Any]:
    torch_module = sys.modules.get("torch")
    if torch_module is not None:
        with contextlib.suppress(Exception):  # 可选 torch CUDA 探测失败时回退 nvidia-smi
            cuda = torch_module.cuda
            if cuda.is_available() and int(cuda.device_count()) > 0:
                props = cuda.get_device_properties(0)
                total_bytes = int(getattr(props, "total_memory", 0) or 0) or None
                free_bytes = None
                with contextlib.suppress(Exception):  # 显存空闲读取失败不阻断设备信息返回
                    free_value, total_value = cuda.mem_get_info(0)
                    free_bytes = int(free_value) or None
                    if total_bytes is None and total_value:
                        total_bytes = int(total_value)
                return {
                    "cuda_available": True,
                    "gpu_name": str(cuda.get_device_name(0)),
                    "gpu_vram_bytes": total_bytes,
                    "gpu_vram_free_bytes": free_bytes,
                    "gpu_probe_source": "torch",
                }
    executable = shutil.which("nvidia-smi")
    if executable:
        try:
            run_kwargs: dict[str, Any] = {
                "capture_output": True,
                "text": True,
                "timeout": 2.5,
                "check": False,
            }
            if os.name == "nt":
                run_kwargs["creationflags"] = getattr(subprocess, "CREATE_NO_WINDOW", 0)
            completed = subprocess.run(  # noqa: S603  # 仅以参数列表调用受控本地工具，不启用 shell 解析
                [
                    executable,
                    "--query-gpu=name,memory.total,memory.free",
                    "--format=csv,noheader,nounits",
                ],
                **run_kwargs,
            )
            if completed.returncode == 0:
                line = next(
                    (item.strip() for item in completed.stdout.splitlines() if item.strip()),
                    "",
                )
                parts = [part.strip() for part in line.split(",")]
                if len(parts) >= 2 and parts[0]:
                    try:
                        total_mib = float(parts[1])
                    except ValueError:
                        total_mib = 0.0
                    free_mib: float | None = None
                    if len(parts) >= 3:
                        try:
                            free_mib = float(parts[2])
                        except ValueError:
                            free_mib = None
                    if total_mib > 0:
                        return {
                            "cuda_available": True,
                            "gpu_name": parts[0],
                            "gpu_vram_bytes": int(total_mib * 1024 * 1024),
                            "gpu_vram_free_bytes": (
                                int(free_mib * 1024 * 1024) if free_mib is not None else None
                            ),
                            "gpu_probe_source": "nvidia-smi",
                        }
        except (OSError, ValueError, subprocess.SubprocessError):
            pass
    return {
        "cuda_available": False,
        "gpu_name": None,
        "gpu_vram_bytes": None,
        "gpu_vram_free_bytes": None,
        "gpu_probe_source": "unavailable",
    }


def _probe_local_device() -> dict[str, Any]:
    return {**_probe_cpu_memory(), **_probe_cuda_gpu()}


def clear_device_probe_cache() -> None:
    global _DEVICE_PROBE_CACHE
    with _DEVICE_PROBE_LOCK:
        _DEVICE_PROBE_CACHE = None


def probe_local_device(*, refresh: bool = False) -> dict[str, Any]:
    global _DEVICE_PROBE_CACHE
    now = time.monotonic()
    with _DEVICE_PROBE_LOCK:
        cached = _DEVICE_PROBE_CACHE
        if (
            not refresh
            and cached is not None
            and now - cached[0] < _DEVICE_PROBE_TTL_SECONDS
        ):
            return copy.deepcopy(cached[1])
    info = _probe_local_device()
    with _DEVICE_PROBE_LOCK:
        _DEVICE_PROBE_CACHE = (now, copy.deepcopy(info))
    return info


def recommend_index_concurrency(
    device: dict[str, Any] | None,
    storage_profile: dict[str, Any] | None = None,
) -> dict[str, int]:
    """按设备与存储链路自检结果给出带安全上限的推荐并发档位。"""
    device_info = device if isinstance(device, dict) else {}
    storage_info = storage_profile if isinstance(storage_profile, dict) else {}
    cpu = max(1, int(device_info.get("cpu_cores") or 1))
    memory = max(0, int(device_info.get("available_memory_bytes") or 0))
    cuda_available = bool(device_info.get("cuda_available"))
    vram = max(0, int(device_info.get("gpu_vram_bytes") or 0))
    network = bool(
        storage_info.get("has_network_mount")
        or str(storage_info.get("transport") or "") == "network"
    )
    if network or memory > 0 and memory < 4 * GIB:
        video_concurrency, hash_concurrency = 1, 1
    elif memory >= 16 * GIB and cpu >= 16:
        video_concurrency, hash_concurrency = 4, 4
    elif memory >= 8 * GIB and cpu >= 8:
        video_concurrency, hash_concurrency = 2, 3
    else:
        video_concurrency, hash_concurrency = 1, 2
    if cuda_available and vram > 0:
        if vram >= 24 * GIB:
            batch_size = 32
        elif vram >= 16 * GIB:
            batch_size = 24
        elif vram >= 12 * GIB:
            batch_size = 16
        elif vram >= 8 * GIB:
            batch_size = 12
        elif vram >= 4 * GIB:
            batch_size = 8
        else:
            batch_size = 4
    else:
        batch_size = 8
    if 0 < memory < 8 * GIB:
        batch_size = min(batch_size, 4)
    if network:
        batch_size = min(batch_size, 8)
    return {
        "video_concurrency": _clamp_int(
            video_concurrency, 1, ENRICH_VIDEO_CONCURRENCY_MAX, 1
        ),
        "hash_concurrency": _clamp_int(
            hash_concurrency, 1, ENRICH_HASH_CONCURRENCY_MAX, 1
        ),
        "embedding_batch_size": _clamp_int(
            batch_size,
            INDEX_EMBEDDING_BATCH_SIZE_MIN,
            INDEX_EMBEDDING_BATCH_SIZE_AUTO_MAX,
            8,
        ),
    }


def _env_concurrency_override(
    name: str, minimum: int, maximum: int, *, clamp: bool
) -> int | None:
    raw = os.environ.get(name, "").strip()
    if not raw:
        return None
    try:
        value = int(raw)
    except (TypeError, ValueError):
        return None
    if minimum <= value <= maximum:
        return value
    return max(minimum, min(maximum, value)) if clamp else None


def resolve_effective_index_concurrency(
    *,
    state: dict[str, Any] | None = None,
    device: dict[str, Any] | None = None,
    storage_profile: dict[str, Any] | None = None,
    mount_paths: list[str] | None = None,
) -> dict[str, int]:
    """解析当前生效并发档位：手动模式优先，自动模式按自检推荐并兼容环境变量覆盖。"""
    normalized = _normalize_index_concurrency_state(
        state if state is not None else _index_concurrency_state().read()
    )
    manual = {
        "video_concurrency": normalized["video_concurrency"],
        "hash_concurrency": normalized["hash_concurrency"],
        "embedding_batch_size": _clamp_int(
            normalized["embedding_batch_size"],
            INDEX_EMBEDDING_BATCH_SIZE_MIN,
            INDEX_EMBEDDING_BATCH_SIZE_MAX,
            8,
        ),
    }
    if normalized["mode"] == "manual":
        return manual
    device_info = device if isinstance(device, dict) else probe_local_device()
    storage_info = (
        storage_profile
        if isinstance(storage_profile, dict)
        else storage.probe_storage_links(mount_paths)
    )
    recommended = recommend_index_concurrency(device_info, storage_info)
    video_concurrency = recommended["video_concurrency"]
    hash_concurrency = recommended["hash_concurrency"]
    batch_size = recommended["embedding_batch_size"]
    env_video = _env_concurrency_override(
        ENRICH_VIDEO_CONCURRENCY_ENV, 1, ENRICH_VIDEO_CONCURRENCY_MAX, clamp=True
    )
    if env_video is not None:
        video_concurrency = env_video
    env_hash = _env_concurrency_override(
        INDEX_HASH_CONCURRENCY_ENV, 1, ENRICH_HASH_CONCURRENCY_MAX, clamp=True
    )
    if env_hash is not None:
        hash_concurrency = env_hash
    env_batch = _env_concurrency_override(
        INDEX_EMBEDDING_BATCH_SIZE_ENV,
        INDEX_EMBEDDING_BATCH_SIZE_MIN,
        INDEX_EMBEDDING_BATCH_SIZE_MAX,
        clamp=False,
    )
    if env_batch is not None:
        batch_size = env_batch
    return {
        "video_concurrency": video_concurrency,
        "hash_concurrency": hash_concurrency,
        "embedding_batch_size": batch_size,
    }


def index_concurrency_snapshot(*, refresh_probe: bool = False) -> dict[str, Any]:
    state = _normalize_index_concurrency_state(_index_concurrency_state().read())
    device = probe_local_device(refresh=refresh_probe)
    storage_profile = storage.probe_storage_links()
    recommended = recommend_index_concurrency(device, storage_profile)
    effective = resolve_effective_index_concurrency(
        state=state, device=device, storage_profile=storage_profile
    )
    total_memory = device.get("total_memory_bytes")
    available_memory = device.get("available_memory_bytes")
    vram = device.get("gpu_vram_bytes")
    return {
        "revision": state["revision"],
        "mode": state["mode"],
        "manual": {
            "video_concurrency": state["video_concurrency"],
            "hash_concurrency": state["hash_concurrency"],
            "embedding_batch_size": state["embedding_batch_size"],
        },
        "recommended": recommended,
        "effective": effective,
        "detection": {
            "cpu_cores": int(device.get("cpu_cores") or 1),
            "physical_cpu_cores": device.get("physical_cpu_cores"),
            "available_memory_bytes": available_memory,
            "available_memory_gb": (
                round(int(available_memory) / GIB, 2) if available_memory else None
            ),
            "total_memory_bytes": total_memory,
            "cuda_available": bool(device.get("cuda_available")),
            "gpu_name": device.get("gpu_name"),
            "gpu_vram_bytes": vram,
            "gpu_vram_gb": round(int(vram) / GIB, 2) if vram else None,
            "gpu_probe_source": device.get("gpu_probe_source"),
            "storage_transport": storage_profile.get("transport") or "unknown",
            "has_network_mount": bool(storage_profile.get("has_network_mount")),
            "mounts": storage_profile.get("mounts") or [],
        },
        "limits": {
            "video_concurrency": {
                "min": 1,
                "max": ENRICH_VIDEO_CONCURRENCY_MAX,
            },
            "hash_concurrency": {
                "min": 1,
                "max": ENRICH_HASH_CONCURRENCY_MAX,
            },
            "embedding_batch_size": {
                "min": INDEX_EMBEDDING_BATCH_SIZE_MIN,
                "max": INDEX_EMBEDDING_BATCH_SIZE_MAX,
                "auto_max": INDEX_EMBEDDING_BATCH_SIZE_AUTO_MAX,
            },
        },
        "updated_at": state.get("updated_at"),
    }


def update_index_concurrency(payload: Any) -> dict[str, Any]:
    """CAS 更新并发配置；手动值严格范围校验，自动模式保留手动值但不直接生效。"""
    if not isinstance(payload, dict):
        _error(400, "INVALID_INDEX_CONCURRENCY", "索引并发配置请求体必须为对象")
    expected_version = payload.get("expected_version")
    if isinstance(expected_version, bool) or not isinstance(expected_version, int):
        _error(400, "EXPECTED_VERSION_REQUIRED", "更新索引并发配置必须携带期望版本")
    if expected_version < 1:
        _error(400, "EXPECTED_VERSION_REQUIRED", "期望版本必须为正整数")
    current = _normalize_index_concurrency_state(_index_concurrency_state().read())
    mode = current["mode"]
    if "mode" in payload:
        raw_mode = payload.get("mode")
        if not isinstance(raw_mode, str) or raw_mode not in INDEX_CONCURRENCY_MODES:
            _error(400, "INVALID_INDEX_CONCURRENCY", "并发模式必须为 auto 或 manual")
        mode = raw_mode
    values = {
        "video_concurrency": current["video_concurrency"],
        "hash_concurrency": current["hash_concurrency"],
        "embedding_batch_size": current["embedding_batch_size"],
    }
    field_rules = (
        ("video_concurrency", 1, ENRICH_VIDEO_CONCURRENCY_MAX, "视频切镜并发"),
        ("hash_concurrency", 1, ENRICH_HASH_CONCURRENCY_MAX, "文件哈希并发"),
        (
            "embedding_batch_size",
            INDEX_EMBEDDING_BATCH_SIZE_MIN,
            INDEX_EMBEDDING_BATCH_SIZE_MAX,
            "推理批量大小",
        ),
    )
    for field, minimum, maximum, label in field_rules:
        if field not in payload:
            continue
        raw_value = payload.get(field)
        if (
            isinstance(raw_value, bool)
            or not isinstance(raw_value, int)
            or not (minimum <= raw_value <= maximum)
        ):
            _error(
                400,
                "INVALID_INDEX_CONCURRENCY",
                f"{label}必须为 {minimum}..{maximum} 的整数",
            )
        values[field] = raw_value

    def apply(state: dict[str, Any]) -> None:
        current_revision = _normalize_index_concurrency_state(state)["revision"]
        if expected_version != current_revision:
            _error(
                409,
                "VERSION_CONFLICT",
                f"索引并发配置版本冲突（期望 {expected_version}，当前 {current_revision}），"
                "请重新读取后重试",
            )
        state.clear()
        state.update(
            {
                "schema_version": 1,
                "revision": current_revision + 1,
                "mode": mode,
                "video_concurrency": values["video_concurrency"],
                "hash_concurrency": values["hash_concurrency"],
                "embedding_batch_size": values["embedding_batch_size"],
                "updated_at": storage.now_iso(),
            }
        )

    _index_concurrency_state().mutate(apply)
    return index_concurrency_snapshot()


def _current_index_concurrency() -> dict[str, int] | None:
    value = getattr(_INDEX_CONCURRENCY_ACTIVITY, "value", None)
    return dict(value) if isinstance(value, dict) else None


def _set_index_concurrency_context(
    effective: dict[str, int] | None,
) -> dict[str, int] | None:
    previous = getattr(_INDEX_CONCURRENCY_ACTIVITY, "value", None)
    _INDEX_CONCURRENCY_ACTIVITY.value = (
        dict(effective) if isinstance(effective, dict) else None
    )
    return previous


def _restore_index_concurrency_context(previous: dict[str, int] | None) -> None:
    _INDEX_CONCURRENCY_ACTIVITY.value = previous


def _enrich_hash_concurrency() -> int:
    """哈希通道并发数；视频通道不受此值影响（见 ``_enrich_video_concurrency``）。"""
    context = _current_index_concurrency()
    if context is not None:
        return _clamp_int(
            context.get("hash_concurrency"),
            1,
            ENRICH_HASH_CONCURRENCY_MAX,
            int(ENRICH_HASH_CONCURRENCY_DEFAULT),
        )
    raw = os.environ.get(INDEX_HASH_CONCURRENCY_ENV, "")
    try:
        value = int(raw)
    except (TypeError, ValueError):
        return ENRICH_HASH_CONCURRENCY_DEFAULT
    return max(1, min(ENRICH_HASH_CONCURRENCY_MAX, value))


def _enrich_video_concurrency() -> int:
    """视频通道并发数：任务上下文生效值优先，其次环境变量，默认保守 1。"""
    context = _current_index_concurrency()
    if context is not None:
        return _clamp_int(
            context.get("video_concurrency"),
            1,
            ENRICH_VIDEO_CONCURRENCY_MAX,
            int(ENRICH_VIDEO_CONCURRENCY),
        )
    raw = os.environ.get(ENRICH_VIDEO_CONCURRENCY_ENV, "").strip()
    try:
        value = int(raw) if raw else int(ENRICH_VIDEO_CONCURRENCY)
    except (TypeError, ValueError):
        value = int(ENRICH_VIDEO_CONCURRENCY)
    return max(1, min(ENRICH_VIDEO_CONCURRENCY_MAX, value))


def _open_enrich_channels(
    video_workers: int,
    hash_workers: int,
    video_pending,
    hash_pending,
    media_meta_pending,
) -> list[tuple[str, ThreadPoolExecutor, Any, int]]:
    """按并发配额构建富化通道线程池列表（视频/哈希与按需媒体元信息）。"""
    channels = [
        (
            "video",
            ThreadPoolExecutor(max_workers=video_workers, thread_name_prefix="gw-enrich-video"),
            video_pending,
            video_workers,
        ),
        (
            "hash",
            ThreadPoolExecutor(max_workers=hash_workers, thread_name_prefix="gw-enrich-hash"),
            hash_pending,
            hash_workers,
        ),
    ]
    if not media_meta_pending.empty():
        channels.append((
            "media_meta",
            ThreadPoolExecutor(
                max_workers=hash_workers, thread_name_prefix="gw-enrich-media-meta"
            ),
            media_meta_pending,
            hash_workers,
        ))
    return channels


def _close_enrich_channels(channels, futures, stop) -> None:
    """发停机信号、投递哨兵并等待所有富化通道线程池退出。"""
    stop.set()
    for _kind, _pool, pending_q, workers in channels:
        for _ in range(workers):
            pending_q.put(None)
    for _kind, pool, _pending_q, _workers in channels:
        pool.shutdown(wait=True)
    for future in futures:
        with contextlib.suppress(Exception):
            future.exception()
