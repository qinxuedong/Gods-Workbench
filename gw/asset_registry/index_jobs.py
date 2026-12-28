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

"""真实素材索引后台任务；单实例、有限队列、持续授权及提交收据。"""

from __future__ import annotations

import copy
import hashlib
import importlib
import json
import logging
import math
import os
import re
import shutil
import stat
import struct
import subprocess
import sys
import threading
import time
from concurrent.futures import Future, ThreadPoolExecutor
from contextlib import suppress
from datetime import datetime, timedelta, timezone
from pathlib import Path
from queue import Empty, Queue
from typing import Any

from gw.asset_registry import generation_metadata
from gw.core import storage
from gw.core.auth import EDIT_ROLES, AuthContext
from gw.core.config import load_runtime_auth_config
from gw.core.errors import CleanroomException
from gw.core.runtime_paths import (
    DATA_DIR_ENV,
    LOCAL_AUTH_DB_ENV,
    RUNTIME_MODE_ENV,
    VIDEO_DATA_DIR_ENV,
)
from gw.workspaces import context as workspace_context
from gw.workspaces.service import default_workspace_service

MAX_ACTIVE = 16
MAX_JOBS = 1000
MAX_FILES = 250000
MAX_ENTRIES = 500000
# QIN-775：等待同一根快照键的 single-flight 构建结果上限；超时后自行构建。
ROOT_SNAPSHOT_WAIT_SECONDS = 30.0
_LIFECYCLE_LOG = logging.getLogger("gw.asset_registry.index_jobs")
# 单文件完整 sha256 上限：超过该大小的文件改用采样哈希（QIN-564）。
# 完整哈希大文件代价过高（试点库 102 个 >512MiB 文件占 48.4% 字节），
# 原 413 fail-fast 会让整单索引失败，改为首尾 4MiB + 长度的采样哈希。
_HASH_LIMIT_BYTES = 512 * 1024 * 1024


def _decode_shot_vector_frame(source: Path, sample_sec: float) -> bytes:
    """在索引任务运行时延迟加载媒体解码器，避免领域包循环依赖。"""
    decoder = importlib.import_module(
        "gw.media.keyframe_extractor"
    ).decode_keyframe_to_memory
    return decoder(source, sample_sec)
_HASH_SAMPLE_BYTES = 4 * 1024 * 1024
# 采样哈希域分离前缀：摘要输入与完整 sha256（纯文件字节流）结构不同，
# 理论碰撞空间互斥；查重组按值分组时两种模式不会交叉误配。
_SAMPLED_HASH_DOMAIN = b"gw-asset-registry-sampled-sha256-v1"
# QIN-721：跨根搬家/本地拷至 NAS 的轻量内容采样指纹。文件大小 + 头/中/尾
# 各 32KiB 小块（只读打开，不改源文件），用于反查资产库中已算出的全量哈希、
# 切镜元数据与镜头向量，命中唯一一致内容实体时直接继承。
_CONTENT_FINGERPRINT_SAMPLE_BYTES = 32 * 1024
_CONTENT_FINGERPRINT_DOMAIN = b"gw-asset-registry-content-fingerprint-v1"
CONTENT_FINGERPRINT_FIELD = "content_fingerprint"
# hash_mode 诚实标记（QIN-564 AC1/AC3）：完整哈希素材登记 "full"，
# 超限采样素材登记 "sampled"，查重侧按标记区分降级口径。
HASH_MODE_FULL = "full"
HASH_MODE_SAMPLED = "sampled"
VIDEO_SUFFIXES = frozenset(
    {".mp4", ".mov", ".mkv", ".avi", ".webm", ".m4v", ".flv", ".wmv"}
)
IMAGE_PROBE_SUFFIXES = frozenset(
    {
        ".jpg",
        ".jpeg",
        ".png",
        ".gif",
        ".webp",
        ".bmp",
        ".tif",
        ".tiff",
        ".heic",
        ".heif",
        ".avif",
        ".jxl",
        ".psd",
        ".hdr",
        ".exr",
        ".ico",
    }
)
AUDIO_PROBE_SUFFIXES = frozenset(
    {".mp3", ".wav", ".flac", ".aac", ".ogg", ".m4a", ".aiff", ".aif", ".wma", ".opus"}
)
# 扫描进度落盘节流：除每 25 项外，距上次落盘超过该秒数也落盘。小样本里单个
# 视频探针/哈希可能耗时数秒，只按批次落盘会让运行中的 scanned 恒为 0。
PROGRESS_MIN_INTERVAL_SECONDS = 1.0
PROGRESS_BATCH_SIZE = 200
# QIN-723：同因连续失败重试上限与扫描期增量批落库参数（均可经环境变量调优）。
DEFAULT_MAX_RETRY_FAILURES = 5
MAX_RETRY_FAILURES_MIN = 1
MAX_RETRY_FAILURES_MAX = 100
MAX_RETRY_FAILURES_ENV = "GW_INDEX_JOB_MAX_RETRY_FAILURES"
SCAN_CHECKPOINT_BATCH_SIZE_DEFAULT = 500
SCAN_CHECKPOINT_BATCH_SIZE_ENV = "GW_INDEX_SCAN_BATCH_SIZE"
SCAN_CHECK_CACHE_TTL_SECONDS = 0.25
_INTERRUPT_ERROR_CODES = frozenset(
    {"INDEX_PROCESS_INTERRUPTED", "INDEX_ENRICH_INTERRUPTED", "INDEX_CANCELLED"}
)


def _retry_is_interrupt(job: dict) -> bool:
    """QIN-781 R2（S1）：中断/取消不计失败额度（含 *_INTERRUPTED / *_CANCELLED）。"""
    error_code = str(job.get("error_code") or "")
    status = str(job.get("status") or "")
    return (
        status in {"interrupted", "cancelled"}
        or error_code in _INTERRUPT_ERROR_CODES
        or error_code.endswith(("_INTERRUPTED", "_CANCELLED"))
    )


def _retry_failure_usage(job: dict) -> tuple[int, int]:
    """QIN-781：retry 失败额度的唯一取数口径，返回 ``(used, limit)``。

    ``consecutive_failures`` 缺失（旧任务）时回退到旧的 ``attempt`` 口径
    （``attempt < max_attempts`` 才可重试），与 ``evaluate_retry_quota`` 同源，
    供 ``attempts_remaining`` 等读数复用，避免口径分裂。
    QIN-781 R2（S1）：旧任务处于中断/取消时按 ``used=0``，与
    ``evaluate_retry_quota`` 的「中断/取消不消耗失败额度」保持一致。
    """
    limit = int(job.get("max_attempts") or DEFAULT_MAX_RETRY_FAILURES)
    if "consecutive_failures" in job and job.get("consecutive_failures") is not None:
        used = max(0, int(job.get("consecutive_failures") or 0))
    elif _retry_is_interrupt(job):
        used = 0
    else:
        used = max(1, int(job.get("attempt") or 1))
    return used, limit


def evaluate_retry_quota(
    job: dict, *, exhausted_code: str = "INDEX_RETRY_EXHAUSTED"
) -> tuple[bool, str | None, str | None]:
    """QIN-781：全仓唯一的 retry 额度判定（QIN-723 语义）。

    中断 / 取消不是「同一原因连续失败」，不消耗失败额度，``attempt`` 高于
    ``max_attempts`` 仍允许续跑；只有 ``consecutive_failures`` 达到
    ``max_attempts`` 才拦截。索引任务与查重确认任务共用本函数，不再各留一套。
    """
    if _retry_is_interrupt(job):
        return True, None, None
    error_code = str(job.get("error_code") or "")
    used, limit = _retry_failure_usage(job)
    if used >= limit:
        reason_code = str(job.get("last_failure_code") or error_code or "UNKNOWN")
        return (
            False,
            f"同一原因连续失败已达上限（{used}/{limit}，错误码：{reason_code}）",
            exhausted_code,
        )
    return True, None, None


def _configured_max_retry_failures() -> int:
    raw = os.environ.get(MAX_RETRY_FAILURES_ENV)
    if raw is None or not str(raw).strip():
        return DEFAULT_MAX_RETRY_FAILURES
    try:
        value = int(str(raw).strip())
    except ValueError:
        return DEFAULT_MAX_RETRY_FAILURES
    if value < MAX_RETRY_FAILURES_MIN or value > MAX_RETRY_FAILURES_MAX:
        return DEFAULT_MAX_RETRY_FAILURES
    return value


def _configured_scan_batch_size() -> int:
    raw = os.environ.get(SCAN_CHECKPOINT_BATCH_SIZE_ENV)
    if raw is None or not str(raw).strip():
        return SCAN_CHECKPOINT_BATCH_SIZE_DEFAULT
    try:
        value = int(str(raw).strip())
    except ValueError:
        return SCAN_CHECKPOINT_BATCH_SIZE_DEFAULT
    return value if value >= 1 else SCAN_CHECKPOINT_BATCH_SIZE_DEFAULT
# 温和节流：大目录扫描时每处理 50 个文件在锁外让出 5ms 时间片，避免单核 CPU
# 持续打满并与预览请求/主服务事件循环竞争资源；小库（<50 项）零开销。
SCAN_THROTTLE_EVERY = 50
SCAN_THROTTLE_SECONDS = 0.005
TERMINAL = {"succeeded", "failed", "cancelled", "interrupted"}
ACTIONS = {
    "pause": {"queued", "running"},
    "resume": {"paused"},
    "cancel": {"queued", "running", "paused"},
    "retry": {"failed", "cancelled", "interrupted"},
}

# QIN-726：内容级标签批处理（图片受控打标 + 视频描述投影 + 指纹复用）。
CONTENT_LABEL_MIN_INTERVAL_ENV = "GW_CONTENT_LABELS_MIN_INTERVAL_MS"
CONTENT_LABEL_MIN_INTERVAL_DEFAULT_MS = 1000
CONTENT_LABEL_MIN_INTERVAL_MAX_MS = 60000
CONTENT_LABEL_MAX_ASSETS = 1000
CONTENT_LABEL_MAX_ROOTS = 64
CONTENT_LABEL_FAILED_CODE = "CONTENT_LABEL_FAILED"
# 限速等待切片（秒）：每片前先走 _checkpoint，保证暂停/取消 ≤0.2s 响应。
CONTENT_LABEL_RATE_SLICE_SECONDS = 0.2


def _configured_content_label_interval() -> int:
    raw = os.environ.get(CONTENT_LABEL_MIN_INTERVAL_ENV)
    if raw is None or not str(raw).strip():
        return CONTENT_LABEL_MIN_INTERVAL_DEFAULT_MS
    try:
        value = int(str(raw).strip())
    except ValueError:
        return CONTENT_LABEL_MIN_INTERVAL_DEFAULT_MS
    if not 0 <= value <= CONTENT_LABEL_MIN_INTERVAL_MAX_MS:
        return CONTENT_LABEL_MIN_INTERVAL_DEFAULT_MS
    return value


def _content_label_sleep(seconds: float) -> None:
    """限速等待睡眠入口；测试可替换为假时钟推进。"""
    time.sleep(seconds)


_content_label_clock = time.monotonic

# QIN-652：快扫入库后，视频探测与文件哈希在后台受控并发补齐。
# PM 裁决（issue #812）：视频镜头检测并发默认固定为 1，避免多个 ffmpeg 全片软解
# 同时吃满多核；文件哈希并发默认 2，仅哈希通道可由环境变量在 1..4 调整。
# QIN-716：视频通道保持默认保守 1，但允许经 GW_INDEX_VIDEO_CONCURRENCY 在 1..4
# 显式调优（全局闸门同步生效）；不扩编 gw/media/* 的进程模型。
ENRICH_VIDEO_CONCURRENCY = 1
ENRICH_VIDEO_CONCURRENCY_MAX = 4
ENRICH_VIDEO_CONCURRENCY_ENV = "GW_INDEX_VIDEO_CONCURRENCY"
ENRICH_HASH_CONCURRENCY_DEFAULT = 2
ENRICH_HASH_CONCURRENCY_MAX = 4
ENRICH_HASH_CHUNK_BYTES = 8 * 1024 * 1024
ENRICH_BATCH_SIZE = 20
ENRICH_BATCH_INTERVAL_SECONDS = 1.5
# 单条目长时间无结果才视为卡死；暂停时长不计入，取消另有 _checkpoint 即时生效。
ENRICH_STALL_SECONDS = 600
# QIN-717：富化通道活跃心跳。哈希按 chunk 上报；视频在 ffmpeg 子进程运行期间
# 按固定间隔上报。看门狗只认「真实进展」，不再以队列无结果单一口径误杀长任务。
ENRICH_HEARTBEAT_SECONDS = 15


class _EnrichHeartbeat:
    """富化活跃心跳：线程安全、单调时钟，只在真实进展或子进程存活期间推进。"""

    def __init__(self):
        self._lock = threading.Lock()
        self._last = time.monotonic()

    def beat(self):
        with self._lock:
            self._last = time.monotonic()

    def last(self):
        with self._lock:
            return self._last

    def age(self) -> float:
        """距最近一次真实进展的秒数；QIN-781 中断现场直接读取该口径。"""
        with self._lock:
            return max(0.0, time.monotonic() - self._last)


# worker 线程绑定当前任务的心跳。``_enrich_hash_value`` 保持既有签名，
# 在既有 monkeypatch 场景里仍从同一线程取到心跳，无需改测试桩。
_ENRICH_ACTIVITY = threading.local()


def _current_enrich_heartbeat():
    return getattr(_ENRICH_ACTIVITY, "heartbeat", None)


# ---------------------------------------------------------------------------
# QIN-781：enrich 跨趟水位线、复用/计算拆分与中断现场
#
# 背景：job.enrich 是「单趟内存摘要」，每次 retry / 进程重启都会从
# done=0 / pending=total 重新起算，外部观测每趟归零、无法判断真实剩余量。
# 这里把上一次落盘的摘要作为水位带入新一趟：已完成单位先抵扣水位，
# 只有水位之外的新增完成才累加 done，保证 done 不倒退、pending 不回升。
# ---------------------------------------------------------------------------
_INTERRUPT_REASON_LABELS = {
    "stalled": "stalled",
    "cancelled": "cancelled",
    "canceled": "cancelled",
    "exception": "exception",
    "process_exit": "process_exit",
    "closed": "process_exit",
    "superseded": "process_exit",
    "failed": "exception",
}


def _enrich_interrupt_reason_label(reason: object) -> str:
    """把内部中断归因归一为现场口径：stalled / cancelled / exception / process_exit。"""
    key = str(reason or "").strip().lower()
    return _INTERRUPT_REASON_LABELS.get(key, key or "unknown")


def _enrich_age_seconds_since(timestamp: object) -> float | None:
    """ISO(UTC) 时间戳距当前时刻的秒数；缺失或畸形返回 None。"""
    text = str(timestamp or "").strip()
    if not text:
        return None
    parsed: datetime | None = None
    try:
        parsed = datetime.strptime(text, "%Y-%m-%dT%H:%M:%SZ")
    except ValueError:
        try:
            parsed = datetime.fromisoformat(text.replace("Z", "+00:00")).replace(
                tzinfo=None
            )
        except ValueError:
            parsed = None
    if parsed is None:
        return None
    now_utc = datetime.now(timezone.utc).replace(tzinfo=None)
    return max(0.0, (now_utc - parsed).total_seconds())


def _enrich_watermark_from(previous: object) -> dict | None:
    """从上一趟 enrich 摘要提取可续跑水位；没有有效水位返回 None。"""
    if not isinstance(previous, dict):
        return None
    # QIN-781 R2（N3）：损坏/非法水位（非整数、负数、bool 等）一律不采信。
    if _enrich_watermark_issue(previous) is not None:
        return None
    source = previous.get("watermark")
    if not isinstance(source, dict):
        source = previous
    try:
        done = int(source.get("done") or 0)
        failed = int(source.get("failed") or 0)
        skipped = int(source.get("skipped") or 0)
    except (TypeError, ValueError):
        return None
    if done <= 0 and failed <= 0 and skipped <= 0:
        return None
    try:
        attempt = int(source.get("attempt") or previous.get("attempt") or 0)
    except (TypeError, ValueError):
        attempt = 0
    try:
        total = int(source.get("total") or previous.get("total") or 0)
    except (TypeError, ValueError):
        total = 0
    return {
        "done": max(0, done),
        "failed": max(0, failed),
        "skipped": max(0, skipped),
        "attempt": attempt,
        "total": total,
    }


def _enrich_watermark_issue(previous: object) -> str | None:
    """QIN-781 R2（N3）：识别损坏/不可解析的旧 ``enrich`` 水位，返回降级原因。

    - 旧 ``enrich`` 不是 dict：``state_corrupted``；
    - 存在 ``watermark`` 但结构/计数非法（非 dict、非整数、负数、bool）：
      ``watermark_invalid``；
    - 没有旧 ``enrich`` 或合法但零进展：返回 None（不属于损坏）。
    """
    if previous is None:
        return None
    if not isinstance(previous, dict):
        return "state_corrupted"
    if not previous:
        return None
    watermark = previous.get("watermark")
    if watermark is not None and not isinstance(watermark, dict):
        return "watermark_invalid"
    source = watermark if watermark is not None else previous
    keys = ("done", "failed", "skipped")
    if not any(key in source for key in keys):
        return "watermark_invalid"
    for key in keys:
        raw = source.get(key, 0)
        if raw is None:
            raw = 0
        if isinstance(raw, bool):
            return "watermark_invalid"
        if isinstance(raw, float) and not raw.is_integer():
            return "watermark_invalid"
        try:
            value = int(raw)
        except (TypeError, ValueError):
            return "watermark_invalid"
        if value < 0:
            return "watermark_invalid"
    return None


def _enrich_progress_rank(summary: object) -> tuple[int, str]:
    """QIN-781 R2（N1）：摘要新旧排序键（进展计数优先，其次最后更新时刻）。"""
    if not isinstance(summary, dict):
        return (-1, "")
    counts = []
    for key in ("done", "failed", "skipped"):
        try:
            counts.append(max(0, int(summary.get(key) or 0)))
        except (TypeError, ValueError):
            counts.append(0)
    stamp = ""
    watermark = summary.get("watermark")
    if isinstance(watermark, dict):
        stamp = str(watermark.get("updated_at") or "")
    if not stamp:
        stamp = str(summary.get("last_progress_at") or "")
    return sum(counts), stamp


def _recover_enrich_summary(job_enrich: object, receipt_enrich: object) -> dict:
    """QIN-781 R2（N1）：进程退出恢复时取较新的 enrich 摘要并合并另一方缺省字段。

    富化过程中进度只写顶层 ``job.enrich``，快照收据里的 ``enrich`` 是本趟
    初始摘要。恢复时若直接以收据覆盖顶层会倒退水位/回升 pending，因此按
    ``(done+failed+skipped, watermark.updated_at)`` 择新；旧摘要缺的元数据
    由另一方补齐。
    """
    top = job_enrich if isinstance(job_enrich, dict) else {}
    snap = receipt_enrich if isinstance(receipt_enrich, dict) else {}
    if not top and not snap:
        return {}
    if _enrich_progress_rank(top) >= _enrich_progress_rank(snap):
        base, other = top, snap
    else:
        base, other = snap, top
    merged = dict(other)
    merged.update(base)
    return merged


def _enrich_sync_pending(summary: dict) -> None:
    """pending 由 done/failed 推导，保证 done + failed + pending == total。"""
    total = int(summary.get("total") or 0)
    if total:
        done = max(0, int(summary.get("done") or 0))
        failed = max(0, int(summary.get("failed") or 0))
        summary["pending"] = max(0, total - done - failed)
    else:
        summary["pending"] = max(0, int(summary.get("pending") or 0))


def _enrich_add_done(summary: dict, units: int = 1) -> None:
    """新增已完成单位；不允许 done 越过 total - failed（水位抵扣后的上限）。"""
    total = int(summary.get("total") or 0)
    done = int(summary.get("done") or 0) + int(units)
    if total:
        failed = int(summary.get("failed") or 0)
        done = min(done, max(0, total - failed))
    summary["done"] = max(0, done)
    _enrich_sync_pending(summary)


def _enrich_note_failure(summary: dict) -> bool:
    """记一次失败单位，并保持 ``done + failed <= total``。

    QIN-781 R1（B3）：同一单元跨趟重复失败不再重复累加——只有尚未占满
    ``total`` 的名额时才 +1，避免 ``failed`` 被撑破 ``total``。
    """
    total = int(summary.get("total") or 0)
    done = max(0, int(summary.get("done") or 0))
    failed = max(0, int(summary.get("failed") or 0))
    if total and done + failed >= total:
        _enrich_sync_pending(summary)
        return False
    summary["failed"] = failed + 1
    _enrich_sync_pending(summary)
    return True


def _enrich_release_failed(summary: dict, carry: dict) -> bool:
    """QIN-781 R1（B3）：回收上一趟失败名额；返回是否回收成功。"""
    if int(carry.get("failed") or 0) <= 0:
        return False
    carry["failed"] = int(carry["failed"]) - 1
    summary["failed"] = max(0, int(summary.get("failed") or 0) - 1)
    _enrich_sync_pending(summary)
    return True


def _enrich_record_reused(summary: dict, carry: dict, *, skipped: bool = True) -> None:
    """记一次复用命中：先抵扣上一趟水位，不重复累加 ``done``。

    ``carry`` 保存上一趟水位里尚未被本趟消费的额度：
    ``{"done": 已完成额度, "failed": 失败名额}``。复用命中仍落在已完成
    额度内时只扣额度；额度耗尽后若上一趟失败单元被复用成功（跨根内容
    复用），先回收其失败名额再计入 ``done``；否则直接累加 ``done``。
    ``skipped`` 区分「版本未变跳过」与「跨根内容复用」（后者不计入 skipped）。
    """
    if skipped:
        summary["skipped"] = int(summary.get("skipped") or 0) + 1
    summary["reused"] = int(summary.get("reused") or 0) + 1
    if int(carry.get("done") or 0) > 0:
        carry["done"] = int(carry["done"]) - 1
        _enrich_sync_pending(summary)
        return
    _enrich_release_failed(summary, carry)
    _enrich_add_done(summary, 1)


def _enrich_record_computed(summary: dict, carry: dict) -> None:
    """QIN-781 R1（B3）：记一次本轮真实计算成功。

    - 若仍有上一趟未消费的已完成额度，说明该单元本轮被重新计算，本次成功
      替换旧额度（``done`` 不重复累加，但仍保持不倒退）；
    - 否则先回收上一趟失败名额（重试成功的原失败单元），再计入 ``done``。
    """
    summary["computed"] = int(summary.get("computed") or 0) + 1
    if int(carry.get("done") or 0) > 0:
        carry["done"] = int(carry["done"]) - 1
        _enrich_sync_pending(summary)
        return
    _enrich_release_failed(summary, carry)
    _enrich_add_done(summary, 1)


def _enrich_touch_watermark(
    summary: dict, attempt: int, *, mark_progress: bool = True
) -> None:
    """落盘前刷新水位与复用比例；中断路径用 mark_progress=False 保留最后进展时间。"""
    total = int(summary.get("total") or 0)
    done = max(0, int(summary.get("done") or 0))
    if total:
        done = min(done, total)
    failed = max(0, int(summary.get("failed") or 0))
    skipped = max(0, int(summary.get("skipped") or 0))
    reused = max(0, int(summary.get("reused") or 0))
    computed = max(0, int(summary.get("computed") or 0))
    summary["done"] = done
    summary["failed"] = failed
    summary["skipped"] = skipped
    summary["reused"] = reused
    summary["computed"] = computed
    denom = reused + computed
    summary["reuse_ratio"] = round(reused / denom, 4) if denom else 0.0
    _enrich_sync_pending(summary)
    if mark_progress or not summary.get("last_progress_at"):
        summary["last_progress_at"] = storage.now_iso()
    summary["watermark"] = {
        "done": done,
        "failed": failed,
        "skipped": skipped,
        "attempt": int(attempt or 0),
        "total": total,
        "updated_at": storage.now_iso(),
    }


def _enrich_interrupt_detail(
    summary: dict,
    *,
    reason: str,
    attempt: int,
    heartbeat_age_seconds: float | None = None,
) -> dict:
    """构造中断现场：原因、最后进展时间、心跳停滞秒数与退出时水位。"""
    raw = str(summary.get("interrupt_reason") or reason or "")
    return {
        "reason": _enrich_interrupt_reason_label(reason),
        "raw_reason": raw,
        "phase": "enriching",
        "last_progress_at": summary.get("last_progress_at"),
        "heartbeat_age_seconds": (
            round(float(heartbeat_age_seconds), 3)
            if heartbeat_age_seconds is not None
            else None
        ),
        "done_at_exit": int(summary.get("done") or 0),
        "attempt": int(attempt or 0),
    }


def _enrich_stamp_interrupt(
    summary: dict,
    *,
    reason: str,
    attempt: int,
    heartbeat_age_seconds: float | None = None,
) -> dict:
    """写入中断现场并落水位；不刷新 last_progress_at（保留真实最后进展时间）。"""
    detail = _enrich_interrupt_detail(
        summary,
        reason=reason,
        attempt=attempt,
        heartbeat_age_seconds=heartbeat_age_seconds,
    )
    summary["interrupt_detail"] = detail
    _enrich_touch_watermark(summary, attempt, mark_progress=False)
    return detail


def _log_enrich_interrupt(job_id: str, detail: object) -> None:
    """生命周期日志：中断现场一行（不含任何本地路径与凭据）。"""
    if not isinstance(detail, dict):
        return
    _LIFECYCLE_LOG.warning(
        "索引富化中断：job=%s attempt=%s reason=%s last_progress_at=%s "
        "heartbeat_age_seconds=%s done_at_exit=%s",
        job_id,
        detail.get("attempt"),
        detail.get("reason"),
        detail.get("last_progress_at"),
        detail.get("heartbeat_age_seconds"),
        detail.get("done_at_exit"),
    )


def _log_enrich_persist_failure(
    stage: str, job_id: object, attempt: object, exc: BaseException
) -> None:
    """QIN-781 R1（B4）：进度/水位/中断现场落盘失败只记一行日志，不阻断 enrich。

    只输出阶段、job、attempt 与异常类型；不输出异常正文（可能含本地路径）。
    """
    _LIFECYCLE_LOG.warning(
        "索引富化%s落盘失败（不阻断富化）：job=%s attempt=%s error_type=%s",
        stage,
        job_id,
        attempt,
        type(exc).__name__,
    )


_ENRICH_VIDEO_LEASE_LARGE_BYTES = 64 * 1024 * 1024
_ENRICH_VIDEO_LEASE_MAX_MULTIPLIER = 12


class _EnrichVideoLease:
    """视频子进程运行期间的活跃心跳租约。

    基础上限为两个 ``ENRICH_STALL_SECONDS``；对 ``>= 64 MiB`` 大视频直接对齐
    最大切镜超时窗口（12x），同时在 ``detect_scenes`` 探测到视频时长后通过
    ``extend_to`` 动态联动同一 ``scene_timeout`` 预算，确保中小体积/低码率
    长视频在 ffmpeg 存活且未到自身超时前不被看门狗误判 ``stalled``。
    """

    def __init__(self, heartbeat, *, size_bytes: int = 0):
        self._heartbeat = heartbeat
        self._done = threading.Event()
        self._budget_lock = threading.Lock()
        base_max = ENRICH_STALL_SECONDS * 2
        if size_bytes >= _ENRICH_VIDEO_LEASE_LARGE_BYTES:
            self._max_seconds = ENRICH_STALL_SECONDS * _ENRICH_VIDEO_LEASE_MAX_MULTIPLIER
        else:
            # 小文件或未提供大小时维持 2x 上限，保持真卡死测试的快速收敛；
            # 若实际进入 detect_scenes 且视频时长较长，extend_to 会动态抬升上限。
            self._max_seconds = base_max
        # 与看门狗阈值联动：生产 600s 下每 15s 上报；窄测把阈值调小时
        # 仍能按比例续命，避免测试为了等心跳而空跑 15 秒。
        self._interval = max(
            0.05, min(ENRICH_HEARTBEAT_SECONDS, ENRICH_STALL_SECONDS / 4.0)
        )
        self._thread = threading.Thread(
            target=self._run, name="gw-enrich-activity", daemon=True
        )

    def extend_to(self, budget_seconds: float) -> None:
        """按当前视频切镜实际超时预算抬升续命上限，不低于既有上限。"""
        try:
            target = float(budget_seconds)
        except (TypeError, ValueError):
            return
        if not math.isfinite(target) or target <= 0:
            return
        with self._budget_lock:
            if target > self._max_seconds:
                self._max_seconds = target

    def _current_max_seconds(self) -> float:
        with self._budget_lock:
            return self._max_seconds

    def _run(self):
        started = time.monotonic()
        while not self._done.wait(self._interval):
            if time.monotonic() - started >= self._current_max_seconds():
                return
            self._heartbeat.beat()

    def __enter__(self):
        self._thread.start()
        return self

    def __exit__(self, *_exc):
        self._done.set()
        self._thread.join(timeout=1.0)
        return False


# ---------------------------------------------------------------------------
# QIN-720 设备与存储链路自检测、自动并发档位、手动覆盖与配置持久化
# ---------------------------------------------------------------------------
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
    try:
        import psutil

        physical = psutil.cpu_count(logical=False)
        if physical:
            physical_cores = int(physical)
        memory = psutil.virtual_memory()
        total_memory = int(getattr(memory, "total", 0) or 0) or None
        available_memory = int(getattr(memory, "available", 0) or 0) or None
    except Exception:
        pass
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
        try:
            cuda = torch_module.cuda
            if cuda.is_available() and int(cuda.device_count()) > 0:
                props = cuda.get_device_properties(0)
                total_bytes = int(getattr(props, "total_memory", 0) or 0) or None
                free_bytes = None
                try:
                    free_value, total_value = cuda.mem_get_info(0)
                    free_bytes = int(free_value) or None
                    if total_bytes is None and total_value:
                        total_bytes = int(total_value)
                except Exception:
                    pass
                return {
                    "cuda_available": True,
                    "gpu_name": str(cuda.get_device_name(0)),
                    "gpu_vram_bytes": total_bytes,
                    "gpu_vram_free_bytes": free_bytes,
                    "gpu_probe_source": "torch",
                }
        except Exception:
            pass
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
            completed = subprocess.run(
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
    if network:
        video_concurrency, hash_concurrency = 1, 1
    elif memory > 0 and memory < 4 * GIB:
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


# 扫描期落盘的文件版本指纹键。旧记录的 `modified_at` 只有秒级精度，同秒等长
# 改写会与原版本逐字节相同；`mtime_ns` 提供纳秒分辨率，`ino`/`dev` 再区分
# 「原子替换成另一份同秒同长文件」，三者合起来才足以判定「内容未变」。
FILE_VERSION_FIELDS = ("size_bytes", "mtime_ns", "ino", "dev")


def _file_version(info) -> dict:
    """由 stat 结果构造版本指纹（扫描与富化同一口径）。"""
    return {
        "size_bytes": int(getattr(info, "st_size", 0) or 0),
        "mtime_ns": int(getattr(info, "st_mtime_ns", 0) or 0),
        "ino": int(getattr(info, "st_ino", 0) or 0),
        "dev": int(getattr(info, "st_dev", 0) or 0),
    }


def _same_file_version(left: object, right: object) -> bool:
    """两个版本指纹是否逐字段相同；任一侧缺失/畸形一律判「不同」。

    缺失即未知（既有登记建于本改动之前），按不同处理让富化重新计算并补写
    指纹，宁可多算一次也不复用可能过期的旧结果。
    """
    if not isinstance(left, dict) or not isinstance(right, dict):
        return False
    for field in FILE_VERSION_FIELDS:
        if field not in left or field not in right:
            return False
        try:
            if int(left[field]) != int(right[field]):
                return False
        except (TypeError, ValueError):
            return False
    return True


_CACHE_BREAKING_FIELDS = {
    "storage_root_id",
    "canonical_relpath",
    "size_bytes",
    "sha256",
    "hash_mode",
    "modified_at",
}


def _merge_reindexed_fields(
    existing: dict,
    item: dict,
    *,
    update_only: bool,
    was_lut: bool,
    version_changed: bool,
    item_version: object,
) -> bool:
    """把单条扫描/富化结果合并进既有资产（QIN-722 从 ``_commit_items`` 抽取）。

    逐字段语义与既有 ``update_only`` 合并完全一致：不处理 ``updated_at``、
    检索文档与向量候选标记，由调用方根据返回值 ``changed`` 决定。
    """
    changed = False
    cache_invalidated = False
    if version_changed and item_version is not None:
        # 扫到新版本：旧哈希/镜头结果描述的是上一份内容，必须先失效再等富化补齐。
        for stale in (
            "sha256",
            "hash_mode",
            "full_sha256_cache",
            "content_fingerprint",
            "duration",
            "width",
            "height",
            "frame_rate",
            "codec",
        ):
            existing.pop(stale, None)
        stale_metadata = existing.get("metadata")
        if isinstance(stale_metadata, dict):
            stale_metadata.pop("video_segments", None)
            stale_metadata.pop("video_metadata", None)
            stale_metadata.pop("image_metadata", None)
            stale_metadata.pop("audio_metadata", None)
        existing["scan_version"] = item_version
        changed = True
    scan_fields = (
        ("sha256", "hash_mode")
        if update_only
        else (
            "storage_root_id",
            "canonical_relpath",
            "name",
            "size_bytes",
            "sha256",
            "hash_mode",
            "modified_at",
            "kind",
            CONTENT_FINGERPRINT_FIELD,
        )
    )
    for field in scan_fields:
        if field in item and existing.get(field) != item[field]:
            existing[field] = item.get(field)
            changed = True
            if field in _CACHE_BREAKING_FIELDS:
                cache_invalidated = True
    if cache_invalidated and "full_sha256_cache" in existing:
        existing.pop("full_sha256_cache", None)
    if "full_sha256_cache" in item and item.get("hash_mode") == HASH_MODE_FULL:
        prev_cache = existing.get("full_sha256_cache")
        next_cache = item["full_sha256_cache"]
        same_version = (
            isinstance(prev_cache, dict)
            and isinstance(next_cache, dict)
            and all(
                prev_cache.get(k) == next_cache.get(k)
                for k in ("sha256", "size_bytes", "mtime_ns", "ino", "dev", "verified")
            )
        )
        if not same_version:
            existing["full_sha256_cache"] = next_cache
            changed = True
    elif (
        item.get("hash_mode") == HASH_MODE_SAMPLED
        and "full_sha256_cache" in existing
        and cache_invalidated
    ):
        existing.pop("full_sha256_cache", None)
    if was_lut and "kind" not in item:
        existing["kind"] = "indexed"
        changed = True
    if "metadata" in item:
        current_metadata = existing.get("metadata")
        if not isinstance(current_metadata, dict):
            current_metadata = existing["metadata"] = {}
        scanned_metadata = item["metadata"]
        scanned_video = scanned_metadata.get("video_metadata", {})
        current_video = current_metadata.get("video_metadata", {})
        if (
            scanned_video.get("scene_detection_status") == "complete"
            or not current_video
        ):
            for field in ("video_segments", "video_metadata"):
                if current_metadata.get(field) != scanned_metadata.get(field):
                    current_metadata[field] = scanned_metadata.get(field)
                    changed = True
            # 与前端详情面板的读取口径对齐：顶层投影必须与 metadata 同源。
            for detail_field, detail_value in video_detail_fields(
                scanned_metadata
            ).items():
                if existing.get(detail_field) != detail_value:
                    existing[detail_field] = detail_value
                    changed = True
        if "image_metadata" in scanned_metadata:
            scanned_image = scanned_metadata.get("image_metadata")
            current_image = current_metadata.get("image_metadata")
            if isinstance(scanned_image, dict) and (
                scanned_image.get("status") == "complete" or not current_image
            ):
                if current_metadata.get("image_metadata") != scanned_image:
                    current_metadata["image_metadata"] = scanned_image
                    changed = True
                for detail_field, detail_value in image_detail_fields(
                    scanned_metadata
                ).items():
                    if existing.get(detail_field) != detail_value:
                        existing[detail_field] = detail_value
                        changed = True
        if "audio_metadata" in scanned_metadata:
            scanned_audio = scanned_metadata.get("audio_metadata")
            current_audio = current_metadata.get("audio_metadata")
            if isinstance(scanned_audio, dict) and (
                scanned_audio.get("status") == "complete" or not current_audio
            ):
                if current_metadata.get("audio_metadata") != scanned_audio:
                    current_metadata["audio_metadata"] = scanned_audio
                    changed = True
                for detail_field, detail_value in audio_detail_fields(
                    scanned_metadata
                ).items():
                    if existing.get(detail_field) != detail_value:
                        existing[detail_field] = detail_value
                        changed = True
        if "lut" in scanned_metadata:
            if current_metadata.get("lut") != scanned_metadata["lut"]:
                current_metadata["lut"] = scanned_metadata["lut"]
                changed = True
        elif was_lut and "lut" in current_metadata:
            current_metadata.pop("lut")
            changed = True
        # QIN-600：只替换 generation 这一个键；扫描不到时不删旧值。
        # QIN-601：现值来源是 gw-workflow 时按 §2.6 合并，不翻回 embedded。
        if "generation" in scanned_metadata:
            merged_generation = _merge_generation_metadata(
                current_metadata.get("generation"),
                scanned_metadata["generation"],
            )
            if current_metadata.get("generation") != merged_generation:
                current_metadata["generation"] = merged_generation
                changed = True
    elif was_lut:
        current_metadata = existing.get("metadata")
        if isinstance(current_metadata, dict) and "lut" in current_metadata:
            current_metadata.pop("lut")
            changed = True
    if "duration" in item and existing.get("duration") != item["duration"]:
        existing["duration"] = item["duration"]
        changed = True
    return changed


class _EnrichGate:
    """跨任务富化通道闸门：进程内同一通道并发数不超过 ``limit``。

    并发上限是**全局**口径（视频默认 1、可配 1..4；哈希默认 2）。
    每个任务各建线程池时，两个并发索引任务会同时跑出双倍探测/哈希，
    因此把上限收到进程级闸门上，池大小只决定「谁在等闸门」。
    """

    def __init__(self, limit: int):
        self._condition = threading.Condition()
        self._active = 0
        self._limit = max(1, int(limit))

    def configure(self, limit: int) -> None:
        """按当前配置对齐上限；调小只拦新进入者，已在跑的不强杀。"""
        with self._condition:
            self._limit = max(1, int(limit))
            self._condition.notify_all()

    def acquire(self, timeout: float) -> bool:
        deadline = time.monotonic() + max(0.0, float(timeout))
        with self._condition:
            while self._active >= self._limit:
                remaining = deadline - time.monotonic()
                if remaining <= 0:
                    return False
                self._condition.wait(remaining)
            self._active += 1
            return True

    def release(self) -> None:
        with self._condition:
            if self._active > 0:
                self._active -= 1
            self._condition.notify()


_ENRICH_GATES: dict[str, _EnrichGate] = {}
_ENRICH_GATES_LOCK = threading.Lock()


def _enrich_gate(kind: str) -> _EnrichGate:
    """取（必要时创建）通道闸门；上限每次按当前配置对齐。"""
    limit = (
        _enrich_video_concurrency()
        if kind == "video"
        else _enrich_hash_concurrency()
    )
    with _ENRICH_GATES_LOCK:
        gate = _ENRICH_GATES.get(kind)
        if gate is None:
            gate = _ENRICH_GATES[kind] = _EnrichGate(limit)
        else:
            gate.configure(limit)
        return gate


def _error(status, code, message, *, data_status=None, unavailable=False):
    """抛出受控错误；来源不可用时同时返回明确的降级标记。"""
    extra = {}
    exposed = set()
    if data_status is not None:
        extra["data_status"] = data_status
        exposed.add("data_status")
    if unavailable:
        extra["unavailable"] = True
        exposed.add("unavailable")
    raise CleanroomException(
        status, code, message, extra=extra, expose_extra_fields=exposed or None
    )


def _digest(value):
    return hashlib.sha256(
        json.dumps(value, sort_keys=True, ensure_ascii=False).encode()
    ).hexdigest()


def _root_configuration_fingerprint(aliases):
    """只对来源身份配置做指纹；挂载可达性属于运行时状态。"""
    volatile = {"availability", "availability_reason", "availability_message", "alias_candidates"}
    stable = {
        source_id: str(
            {key: value for key, value in alias.items() if key not in volatile}
        )
        for source_id, alias in sorted(aliases.items())
    }
    return _digest(stable)


def _legacy_root_configuration_fingerprint(aliases):
    """读取升级前已入队任务使用的指纹格式。"""
    return _digest({key: str(value) for key, value in sorted(aliases.items())})


def _normalize_root_snapshot(value):
    """兼容历史三元组缓存值，统一成 (指纹, 旧指纹, 根别名, 阻断 ID) 四元组。"""
    if len(value) == 4:
        return value
    fingerprint, legacy_fingerprint, canonical = value
    return fingerprint, legacy_fingerprint, canonical, set()


def _actor(auth):
    return {
        "subject": auth.subject,
        "mode": auth.mode,
        "domain": auth.identity_domain,
        "role": auth.role,
    }


def _owner(actor):
    return _digest([actor["mode"], actor["domain"], actor["subject"]])


def _scheduled_job_owner() -> str:
    return _digest([SCAN_SCHEDULE_ACTOR_MODE, "system", SCAN_SCHEDULE_ACTOR_SUBJECT])


def _job_visible_to(job: dict[str, Any], actor: dict[str, Any]) -> bool:
    if job.get("_owner") == _owner(actor):
        return True
    # QIN-719：定时扫描任务由系统调度器代发，管理员/编辑可在任务中心查看同一素材库任务。
    return (
        job.get("_owner") == _scheduled_job_owner()
        and str(actor.get("role") or "") in EDIT_ROLES
    )


def _restore_matching_removed_root(candidate_path: str) -> bool:
    """若目标目录命中已移除允许根（active=False），自动调用 restore_root 恢复。"""
    from gw.settings.models import StorageAllowedRootDeleteRequest
    from gw.settings.service import default_storage_allowed_roots_service

    root_state = default_storage_allowed_roots_service._state.read()
    candidate = Path(candidate_path)
    matched = None
    matched_depth = -1
    for record in root_state.get("roots", []):
        if record.get("active") or not record.get("path"):
            continue
        try:
            candidate.relative_to(Path(record["path"]))
        except ValueError:
            continue
        depth = len(Path(record["path"]).parts)
        if depth > matched_depth:
            matched = record
            matched_depth = depth
    if matched is None:
        return False
    root_snapshot = default_storage_allowed_roots_service.get_snapshot()
    default_storage_allowed_roots_service.restore_root(
        str(matched.get("id") or ""),
        StorageAllowedRootDeleteRequest(expected_version=root_snapshot.revision),
    )
    return True


def _runtime_path_configuration():
    return tuple(
        (name, os.environ.get(name))
        for name in (
            RUNTIME_MODE_ENV,
            DATA_DIR_ENV,
            LOCAL_AUTH_DB_ENV,
            VIDEO_DATA_DIR_ENV,
            "LOCALAPPDATA",
        )
    )


def _video_frame_rate(path: Path) -> float | None:
    """读取真实帧率，供详情面板显示；探测失败返回 None（不阻断入库）。

    复用 ``gw.asset_registry.media_probe.probe`` 既有 ffprobe 口径，不新增
    ``gw/media/*`` 依赖，也不整片解码。
    """
    try:
        media_probe = importlib.import_module("gw.asset_registry.media_probe")
        probed = media_probe.probe(path)
    except Exception:  # noqa: BLE001 - 任何探测失败都不影响该条目入库
        return None
    try:
        value = float((probed or {}).get("fps") or 0)
    except (TypeError, ValueError):
        return None
    return value if math.isfinite(value) and value > 0 else None


def video_detail_fields(metadata: dict | None) -> dict:
    """把 ``metadata.video_metadata`` 的技术字段投影成详情面板读的扁平字段。

    前端详情面板读取的是资产顶层 ``width``/``height``/``frame_rate``（与
    ``import_assets`` 既有口径一致），而索引把技术元数据写在
    ``metadata.video_metadata``。这里给出唯一的投影口径，扫描与富化共用。
    """
    video = (metadata or {}).get("video_metadata")
    if not isinstance(video, dict):
        return {}
    fields: dict[str, float | int] = {}
    try:
        width = int(video.get("width") or 0)
        height = int(video.get("height") or 0)
    except (TypeError, ValueError):
        width = height = 0
    if width > 0 and height > 0:
        fields["width"] = width
        fields["height"] = height
    try:
        frame_rate = float(video.get("frame_rate") or 0)
    except (TypeError, ValueError):
        frame_rate = 0.0
    if math.isfinite(frame_rate) and frame_rate > 0:
        fields["frame_rate"] = round(frame_rate, 6)
    return fields


def image_detail_fields(metadata: dict | None) -> dict:
    """把 ``metadata.image_metadata`` 的技术字段投影成资产顶层扁平字段。"""
    image = (metadata or {}).get("image_metadata")
    if not isinstance(image, dict) or image.get("status") != "complete":
        return {}
    fields: dict[str, int | str] = {}
    try:
        width = int(image.get("width") or 0)
        height = int(image.get("height") or 0)
    except (TypeError, ValueError):
        width = height = 0
    if width > 0 and height > 0:
        fields["width"] = width
        fields["height"] = height
    codec = str(image.get("codec") or "").strip()
    if codec:
        fields["codec"] = codec
    return fields


def audio_detail_fields(metadata: dict | None) -> dict:
    """把 ``metadata.audio_metadata`` 的技术字段投影成资产顶层扁平字段。"""
    audio = (metadata or {}).get("audio_metadata")
    if not isinstance(audio, dict) or audio.get("status") != "complete":
        return {}
    fields: dict[str, float | str] = {}
    try:
        duration = float(audio.get("duration_sec") or 0)
    except (TypeError, ValueError):
        duration = 0.0
    if math.isfinite(duration) and duration > 0:
        fields["duration"] = round(duration, 6)
    codec = str(audio.get("codec") or "").strip()
    if codec:
        fields["codec"] = codec
    return fields


def _image_index_data(path: Path) -> dict:
    """为本地图片提取技术元数据；解析失败优雅降级，不阻断入库。"""
    try:
        media_probe = importlib.import_module("gw.asset_registry.media_probe")
        probed = media_probe.probe_image_metadata(path)
    except Exception:  # noqa: BLE001 - 任何探针异常均降级为 unavailable
        probed = {"status": "unavailable", "reason_code": "IMAGE_PROBE_FAILED"}
    if not isinstance(probed, dict):
        probed = {"status": "unavailable", "reason_code": "IMAGE_PROBE_FAILED"}
    return {"metadata": {"image_metadata": probed}, "duration": None}


def _audio_index_data(path: Path) -> dict:
    """为本地音频提取技术元数据；解析失败优雅降级，不阻断入库。"""
    try:
        media_probe = importlib.import_module("gw.asset_registry.media_probe")
        probed = media_probe.probe_audio_metadata(path)
    except Exception:  # noqa: BLE001 - 任何探针异常均降级为 unavailable
        probed = {"status": "unavailable", "reason_code": "AUDIO_PROBE_FAILED"}
    if not isinstance(probed, dict):
        probed = {"status": "unavailable", "reason_code": "AUDIO_PROBE_FAILED"}
    duration = None
    if probed.get("status") == "complete":
        try:
            raw_duration = float(probed.get("duration_sec") or 0)
        except (TypeError, ValueError):
            raw_duration = 0.0
        if math.isfinite(raw_duration) and raw_duration > 0:
            duration = round(raw_duration, 6)
    return {"metadata": {"audio_metadata": probed}, "duration": duration}


def _record_media_metadata_warning(summary: dict, metadata: dict | None) -> bool:
    """记录图片/音频探针降级原因分布，不计入 enrich.failed、不中断任务。"""
    if not isinstance(metadata, dict):
        return False
    for key in ("image_metadata", "audio_metadata"):
        meta = metadata.get(key)
        if isinstance(meta, dict) and meta.get("status") == "unavailable":
            reasons = dict(summary.get("media_metadata_failure_reasons", {}))
            reason = str(meta.get("reason_code") or "MEDIA_PROBE_FAILED")
            reasons[reason] = reasons.get(reason, 0) + 1
            summary["media_metadata_failure_reasons"] = reasons
            return True
    return False


def _video_index_data(path: Path) -> tuple[dict, float | None]:
    """为本地视频登记镜头与技术元数据，缩略图由后续按需提取。"""
    detect_scenes = importlib.import_module("gw.media.scene_detector").detect_scenes

    scenes = []
    try:
        scenes = detect_scenes(path)
    except CleanroomException as exc:
        return (
            {
                "video_segments": [],
                "video_metadata": {
                    "scene_detection_status": "unavailable",
                    "keyframe_status": "unavailable",
                    "reason_code": exc.code,
                    "source_url": None,
                },
            },
            None,
        )

    if not scenes:
        return (
            {
                "video_segments": [],
                "video_metadata": {
                    "scene_detection_status": "unavailable",
                    "keyframe_status": "unavailable",
                    "reason_code": "SCENE_DETECTION_FAILED",
                    "source_url": None,
                },
            },
            None,
        )

    first = scenes[0]
    duration = scenes[-1]["end_sec"]
    video_metadata = {
        "width": first["width"],
        "height": first["height"],
        "duration_sec": duration,
        "codec": first["codec"],
        "bit_rate": first.get("bit_rate"),
        "container": first.get("container") or path.suffix.lower().lstrip("."),
        "source_url": first.get("source_url"),
        "scene_detection_status": "complete",
        "keyframe_status": "pending",
    }
    # 详情面板要显示分辨率与帧率：帧率只能由 ffprobe 拿到，探测失败按缺省处理。
    frame_rate = _video_frame_rate(path)
    if frame_rate is not None:
        video_metadata["frame_rate"] = frame_rate
    return {"video_segments": scenes, "video_metadata": video_metadata}, duration


def _content_fingerprint_layout(size: int) -> list[tuple[int, int]]:
    """头/中/尾三块采样区间（offset, length），只依赖文件大小。"""
    size = max(0, int(size))
    sample = _CONTENT_FINGERPRINT_SAMPLE_BYTES
    if size == 0:
        return [(0, 0), (0, 0), (0, 0)]
    middle_offset = max(0, size // 2 - sample // 2)
    tail_offset = max(0, size - sample)
    return [
        (0, min(sample, size)),
        (middle_offset, min(sample, size - middle_offset)),
        (tail_offset, min(sample, size - tail_offset)),
    ]


def _empty_reuse_stats(fingerprint_unavailable: int = 0) -> dict:
    """QIN-721 跨根复用统计口径（条目级，仅统计本次富化任务条目）。"""
    return {
        "reused": 0,
        "pending_compute": 0,
        "partial_reused": 0,
        "skipped": 0,
        "ambiguous": 0,
        "hash_reused": 0,
        "video_reused": 0,
        "fingerprint_unavailable": int(fingerprint_unavailable or 0),
    }


def _reuse_scope_ids(job: dict) -> dict:
    """把任务作用域根/来源 ID 带进 result.reuse，供目录设置按资源文件夹展示。"""
    request = job.get("_request") if isinstance(job, dict) else None
    root_ids: set[str] = set()
    storage_root_ids: set[str] = set()
    scopes = request.get("scopes") if isinstance(request, dict) else None
    if isinstance(scopes, list):
        for scope in scopes:
            if not isinstance(scope, dict):
                continue
            if scope.get("root_id"):
                root_ids.add(str(scope["root_id"]))
            if scope.get("storage_root_id"):
                storage_root_ids.add(str(scope["storage_root_id"]))
    if isinstance(request, dict):
        for root_id in request.get("roots") or []:
            if root_id:
                root_ids.add(str(root_id))
    return {
        "root_ids": sorted(root_ids),
        "storage_root_ids": sorted(storage_root_ids),
    }


_REUSABLE_MEDIA_META_FAILURE_CODES = frozenset(
    {"IMAGE_PROBE_FAILED", "AUDIO_PROBE_FAILED"}
)


def _positive_int_value(value) -> bool:
    return not isinstance(value, bool) and isinstance(value, int) and value > 0


def _positive_float_value(value) -> bool:
    return (
        not isinstance(value, bool)
        and isinstance(value, (int, float))
        and math.isfinite(float(value))
        and float(value) > 0
    )


def _media_meta_complete(
    media_kind: str, record: dict | None, meta: dict | None
) -> bool:
    """判定图片/音频技术元数据是否完整（含顶层投影字段），防止残缺记录被增量跳过或复用。"""
    if not isinstance(meta, dict) or meta.get("status") != "complete":
        return False
    top = record if isinstance(record, dict) else {}
    if media_kind == "image":
        return (
            _positive_int_value(meta.get("width"))
            and _positive_int_value(meta.get("height"))
            and _positive_int_value(top.get("width"))
            and _positive_int_value(top.get("height"))
        )
    if media_kind == "audio":
        meta_codec = str(meta.get("codec") or "").strip()
        top_codec = str(top.get("codec") or "").strip()
        return (
            _positive_float_value(meta.get("duration_sec"))
            and bool(meta_codec)
            and _positive_float_value(top.get("duration"))
            and bool(top_codec)
        )
    return False


def _reuse_entry_from_asset(asset: dict) -> dict | None:
    """从注册表资产抽出用于跨根复用的紧凑条目；只收有指纹且可继承的字段。"""
    fingerprint = str(asset.get(CONTENT_FINGERPRINT_FIELD) or "").strip().lower()
    if not fingerprint:
        return None
    size_bytes = asset.get("size_bytes")
    if isinstance(size_bytes, bool) or not isinstance(size_bytes, int):
        return None
    raw_sha = str(asset.get("sha256") or "").strip().lower()
    full_sha256 = (
        raw_sha
        if asset.get("hash_mode") == HASH_MODE_FULL
        and re.fullmatch(r"[0-9a-f]{64}", raw_sha)
        else None
    )
    video_payload_json = None
    video_signature = None
    media_meta_payload_json = None
    media_meta_signature = None
    metadata = asset.get("metadata")
    if isinstance(metadata, dict):
        video_meta = metadata.get("video_metadata")
        segments = metadata.get("video_segments")
        if (
            isinstance(video_meta, dict)
            and video_meta.get("scene_detection_status") == "complete"
            and isinstance(segments, list)
            and segments
        ):
            try:
                plain_segments = json.loads(
                    json.dumps(segments, ensure_ascii=False)
                )
                plain_video_meta = json.loads(
                    json.dumps(video_meta, ensure_ascii=False)
                )
                timing = []
                for segment in plain_segments:
                    if not isinstance(segment, dict):
                        raise ValueError("invalid segment")
                    start = float(segment["start_sec"])
                    end = float(segment["end_sec"])
                    if not math.isfinite(start) or not math.isfinite(end) or end <= start:
                        raise ValueError("invalid segment range")
                    timing.append((round(start, 3), round(end, 3)))
                duration = asset.get("duration")
                if isinstance(duration, bool) or not isinstance(duration, (int, float)):
                    duration = plain_video_meta.get("duration_sec")
                if isinstance(duration, bool) or not isinstance(duration, (int, float)):
                    duration = None
                if duration is not None and not math.isfinite(float(duration)):
                    duration = None
                detail = video_detail_fields({"video_metadata": plain_video_meta})
                signature_payload = {
                    "timing": timing,
                    "duration": duration,
                    "detail": detail,
                }
                video_signature = hashlib.sha256(
                    json.dumps(
                        signature_payload, sort_keys=True, separators=(",", ":")
                    ).encode("utf-8")
                ).hexdigest()
                video_payload_json = json.dumps(
                    {
                        "video_segments": plain_segments,
                        "video_metadata": plain_video_meta,
                        "duration": duration,
                    },
                    ensure_ascii=False,
                    separators=(",", ":"),
                )
            except (KeyError, TypeError, ValueError):
                video_payload_json = None
                video_signature = None
        for media_kind, meta_key in (
            ("image", "image_metadata"),
            ("audio", "audio_metadata"),
        ):
            raw_media_meta = metadata.get(meta_key)
            if not isinstance(raw_media_meta, dict):
                continue
            status = raw_media_meta.get("status")
            reusable_status = _media_meta_complete(
                media_kind, asset, raw_media_meta
            ) or (
                status == "unavailable"
                and raw_media_meta.get("reason_code")
                in _REUSABLE_MEDIA_META_FAILURE_CODES
            )
            if not reusable_status:
                continue
            try:
                plain_media_meta = json.loads(
                    json.dumps(raw_media_meta, ensure_ascii=False)
                )
                media_duration = None
                if media_kind == "audio":
                    duration_val = asset.get("duration")
                    if isinstance(duration_val, bool) or not isinstance(
                        duration_val, (int, float)
                    ):
                        duration_val = plain_media_meta.get("duration_sec")
                    if (
                        not isinstance(duration_val, bool)
                        and isinstance(duration_val, (int, float))
                        and math.isfinite(float(duration_val))
                        and float(duration_val) > 0
                    ):
                        media_duration = round(float(duration_val), 3)
                media_payload = {
                    "kind": media_kind,
                    "metadata": plain_media_meta,
                    "duration": media_duration,
                }
                media_meta_signature = hashlib.sha256(
                    json.dumps(
                        media_payload, sort_keys=True, separators=(",", ":")
                    ).encode("utf-8")
                ).hexdigest()
                media_meta_payload_json = json.dumps(
                    media_payload,
                    ensure_ascii=False,
                    separators=(",", ":"),
                )
                break
            except (KeyError, TypeError, ValueError):
                media_meta_payload_json = None
                media_meta_signature = None
    if not full_sha256 and not video_payload_json and not media_meta_payload_json:
        return None
    return {
        "fingerprint": fingerprint,
        "asset_id": str(asset.get("asset_id") or asset.get("id") or ""),
        "root_id": str(asset.get("root_id") or ""),
        "canonical_relpath": str(asset.get("canonical_relpath") or ""),
        "size_bytes": size_bytes,
        "full_sha256": full_sha256,
        "video_signature": video_signature,
        "video_payload_json": video_payload_json,
        "media_meta_signature": media_meta_signature,
        "media_meta_payload_json": media_meta_payload_json,
    }


def _resolve_reuse_match(
    candidates: list[dict], *, size_bytes: int, identity: tuple[str, str]
) -> dict | None:
    """按同大小 + 同采样指纹从候选中裁决唯一一致内容实体。

    - 多个候选的全量 sha256 冲突 → 判定指纹歧义，整条放弃继承（安全回退）；
    - 候选镜头时间轴签名冲突 → 切镜结果不可信，仅放弃切镜继承；
    - 候选图片/音频元数据签名冲突 → 元数据不可信，仅放弃该类元数据继承；
    - 一致候选可继承已算出的全量 sha256 与媒体元数据；无可用字段时返回 None。
    """
    eligible = [
        candidate
        for candidate in candidates
        if candidate.get("size_bytes") == size_bytes
        and (
            (candidate.get("root_id") or ""),
            (candidate.get("canonical_relpath") or ""),
        )
        != identity
    ]
    if not eligible:
        return None
    full_hashes = {
        candidate["full_sha256"]
        for candidate in eligible
        if candidate.get("full_sha256")
    }
    if len(full_hashes) > 1:
        return {
            "full_sha256": None,
            "video": None,
            "ambiguous": True,
            "video_ambiguous": False,
        }
    chosen_hash = next(iter(full_hashes)) if full_hashes else None
    complete_videos = [
        candidate
        for candidate in eligible
        if candidate.get("video_signature") and candidate.get("video_payload_json")
    ]
    video = None
    video_ambiguous = False
    if complete_videos:
        signatures = {candidate["video_signature"] for candidate in complete_videos}
        if len(signatures) > 1:
            video_ambiguous = True
        else:
            chosen = sorted(
                complete_videos,
                key=lambda candidate: (
                    candidate.get("asset_id") or "",
                    candidate.get("root_id") or "",
                    candidate.get("canonical_relpath") or "",
                ),
            )[0]
            try:
                video = json.loads(chosen["video_payload_json"])
            except (TypeError, ValueError):
                video = None
    reusable_media_meta = [
        candidate
        for candidate in eligible
        if candidate.get("media_meta_signature")
        and candidate.get("media_meta_payload_json")
    ]
    media_meta = None
    media_meta_ambiguous = False
    if reusable_media_meta:
        signatures = {
            candidate["media_meta_signature"] for candidate in reusable_media_meta
        }
        if len(signatures) > 1:
            media_meta_ambiguous = True
        else:
            chosen = sorted(
                reusable_media_meta,
                key=lambda candidate: (
                    candidate.get("asset_id") or "",
                    candidate.get("root_id") or "",
                    candidate.get("canonical_relpath") or "",
                ),
            )[0]
            try:
                media_meta = json.loads(chosen["media_meta_payload_json"])
            except (TypeError, ValueError):
                media_meta = None
    if (
        not chosen_hash
        and video is None
        and not video_ambiguous
        and media_meta is None
        and not media_meta_ambiguous
    ):
        return None
    return {
        "full_sha256": chosen_hash,
        "video": video,
        "media_meta": media_meta,
        "ambiguous": False,
        "video_ambiguous": video_ambiguous,
        "media_meta_ambiguous": media_meta_ambiguous,
    }


def _record_scene_detection_failure(summary, metadata):
    """汇总资产的检测失败，保留来源 reason_code 和已生成的元数据。"""
    video_meta = (metadata or {}).get("video_metadata") or {}
    if video_meta.get("scene_detection_status") != "unavailable":
        return False
    # QIN-781 R1（B3）：失败计数受 total 名额约束，与 enrich 主循环同一口径。
    _enrich_note_failure(summary)
    summary["warning"] = True
    # 进度与收据使用浅拷贝；新分布避免修改已发布的进度快照。
    reasons = dict(summary.get("scene_detection_failure_reasons", {}))
    reason = video_meta["reason_code"]
    reasons[reason] = reasons.get(reason, 0) + 1
    summary["scene_detection_failure_reasons"] = reasons
    return True


def _is_builtin_invalid_local_alias(source_id: str, alias: dict) -> bool:
    """判断是否为未配置绝对目录路径的内置 local 占位别名。"""
    return (
        source_id == "local"
        and alias.get("storage_root_id") == "local"
        and alias.get("root") is None
        and alias.get("availability") == "invalid"
        and alias.get("availability_reason") == "MOUNT_NOT_FOUND"
    )


def _roots():
    """解析允许根与来源别名；每个别名保存其根 ID、相对前缀和筛选 ID。"""
    from gw.asset_registry import repository as repo
    from gw.settings.service import default_storage_settings_service

    purging_ids, purging_keys = repo._purging_root_ids_and_keys()
    roots = [
        root
        for root in storage.allowed_roots()
        if storage.root_identity_id(root) not in purging_ids
        and not repo._path_within_any_key(root, purging_keys)
    ]
    canonical = {}
    root_statuses = {}
    root_resolutions = {}
    for root in roots:
        root_id = storage.root_identity_id(root)
        status = storage.probe_mount(str(root))
        resolved_root = storage.resolve_mount_path(str(root)) if status["available"] else None
        if status["available"] and resolved_root is None:
            status = {
                "available": False,
                "reason": "MOUNT_OFFLINE",
                "message": "允许根路径解析检查超时，目录暂时离线",
            }
        path_key = storage.directory_path_key(str(root))
        root_statuses[path_key] = status
        root_resolutions[path_key] = resolved_root
        if root_id not in canonical or (
            not root_statuses[
                storage.directory_path_key(str(canonical[root_id]))
            ]["available"]
            and status["available"]
        ):
            canonical[root_id] = root
    aliases = {}
    for root_id, root in canonical.items():
        status = root_statuses[storage.directory_path_key(str(root))]
        aliases[root_id] = {
            "root_id": root_id,
            "root": root,
            "prefix": "",
            "storage_root_id": root_id,
            "name": root.name or root_id,
            "availability": "available" if status["available"] else "offline",
            "availability_reason": str(status["reason"] or ""),
            "availability_message": str(status["message"] or ""),
        }
    registered_locations = {}
    local_libraries = default_storage_settings_service.get_snapshot().local_libraries
    removed_roots = [
        record
        for record in storage._allowed_roots_state().get("roots", [])
        if not record.get("active") and record.get("path")
    ]

    def removed_root_for_path(path):
        for record in removed_roots:
            try:
                relative = path.relative_to(Path(record["path"]))
            except (OSError, RuntimeError, ValueError):
                continue
            return record, relative
        return None

    def record_unavailable_location(source_id, item, path, status):
        matches = []
        for allowed_root in roots:
            try:
                relative = path.relative_to(allowed_root)
            except ValueError:
                continue
            matches.append((allowed_root, relative))
        if matches:
            root_path, relative = max(matches, key=lambda match: len(match[0].parts))
            root_id = storage.root_identity_id(root_path)
            root = canonical[root_id]
            prefix = "" if str(relative) == "." else relative.as_posix()
            aliases[source_id] = {
                "root_id": root_id,
                "root": root,
                "prefix": prefix,
                "storage_root_id": source_id,
                "name": str(item.get("name") or source_id),
                "availability": "offline",
                "availability_reason": str(status["reason"] or "MOUNT_OFFLINE"),
                "availability_message": str(status["message"] or "目录暂时不可访问"),
            }
            registered_locations[source_id] = {
                "root_id": root_id,
                "prefix": prefix,
                "available": False,
            }
            return
        aliases[source_id] = {
            "root_id": source_id,
            "root": None,
            "prefix": "",
            "storage_root_id": source_id,
            "name": str(item.get("name") or source_id),
            "availability": "offline",
            "availability_reason": str(status["reason"] or "MOUNT_OFFLINE"),
            "availability_message": str(status["message"] or "目录暂时不可访问"),
        }

    for item in local_libraries:
        source_id = str(item.get("id") or "")
        raw_path = str(item.get("path") or "")
        path = Path(raw_path)
        if not source_id:
            continue
        if not raw_path or not path.is_absolute():
            aliases[source_id] = {
                "root_id": source_id,
                "root": None,
                "prefix": "",
                "storage_root_id": source_id,
                "name": str(item.get("name") or source_id),
                "availability": "invalid",
                "availability_reason": "MOUNT_NOT_FOUND",
                "availability_message": "素材来源没有有效的绝对目录路径",
            }
            continue
        removed = removed_root_for_path(path)
        if removed is not None:
            record, relative = removed
            root_id = str(record.get("id") or source_id)
            prefix = "" if str(relative) == "." else relative.as_posix()
            aliases[source_id] = {
                "root_id": root_id,
                "root": None,
                "prefix": prefix,
                "storage_root_id": source_id,
                "name": str(item.get("name") or source_id),
                "availability": "removed",
                "availability_reason": "MOUNT_ROOT_REMOVED",
                "availability_message": "允许根已移除；已有索引与源文件保留",
            }
            registered_locations[source_id] = {
                "root_id": root_id,
                "prefix": prefix,
                "available": False,
            }
            continue
        status = storage.probe_mount(raw_path)
        if not status["available"]:
            record_unavailable_location(source_id, item, path, status)
            continue
        # 路径解析也有界；探测或解析超时均保留离线 facet，不让网络盘卡住索引请求。
        resolved = storage.resolve_mount_path(raw_path)
        if resolved is None:
            record_unavailable_location(
                source_id,
                item,
                path,
                {
                    "reason": "MOUNT_OFFLINE",
                    "message": "素材目录路径解析检查超时，目录暂时离线",
                },
            )
            continue
        matches = []
        for allowed_root in roots:
            root_resolved = root_resolutions.get(
                storage.directory_path_key(str(allowed_root))
            )
            if root_resolved is None:
                continue
            try:
                relative = resolved.relative_to(root_resolved)
            except ValueError:
                continue
            matches.append((allowed_root, relative))
        if not matches:
            suggestions = storage.mount_alias_candidates(raw_path, roots)
            code = "MOUNT_ALIAS_UNCONFIRMED" if suggestions else "MOUNT_OUTSIDE_ALLOWED_ROOTS"
            message = (
                "该路径可能是允许根的映射盘或 UNC 别名，尚未确认"
                if suggestions
                else "该素材来源不在已授权的允许根内"
            )
            aliases[source_id] = {
                "root_id": source_id,
                "root": None,
                "prefix": "",
                "storage_root_id": source_id,
                "name": str(item.get("name") or source_id),
                "availability": "invalid",
                "availability_reason": code,
                "availability_message": message,
                "alias_candidates": suggestions,
            }
            continue
        root_path, relative = max(matches, key=lambda match: len(match[0].parts))
        root_id = storage.root_identity_id(root_path)
        root = canonical[root_id]
        prefix = "" if str(relative) == "." else relative.as_posix()
        alias_record = {
            "root_id": root_id,
            "root": root,
            "prefix": prefix,
            "storage_root_id": source_id,
            "name": str(item.get("name") or source_id),
            "availability": "available" if status["available"] else "offline",
            "availability_reason": str(status["reason"] or ""),
            "availability_message": str(status["message"] or ""),
        }
        if storage.directory_path_key(str(root_path)) != storage.directory_path_key(str(root)):
            alias_record["scan_path"] = resolved
        aliases[source_id] = alias_record
        registered_locations[source_id] = {
            "root_id": root_id,
            "prefix": prefix,
            "available": bool(status["available"]),
        }
    if not roots and not local_libraries:
        _error(
            503,
            "INDEX_SOURCE_NOT_AVAILABLE",
            "未配置允许根目录",
            data_status="not_integrated",
            unavailable=True,
        )
    # 已确认的路径别名仅作为同一登记来源的离线恢复通道；未确认候选不参与索引。
    from gw.asset_registry import repository as repo

    # QIN-604：只读来源别名走同一份注册表快照，避免 /assets 的 facet 链每次全表解析。
    bound_aliases = repo.readonly_registry_snapshot().get("root_aliases", {})
    for item in local_libraries:
        source_id = str(item.get("id") or "")
        if not source_id:
            continue
        registered = registered_locations.get(source_id)
        # 登记目录仍可访问时只使用登记路径；已离线时才考虑确认过的别名。
        if source_id in aliases and (
            registered is None or registered["available"]
        ):
            continue
        bound = bound_aliases.get(source_id)
        bound_root_id = str(bound.get("root_id") or "") if isinstance(bound, dict) else ""
        if not bound_root_id:
            continue
        paths = bound.get("aliases", [])
        if not isinstance(paths, list):
            continue
        for raw_alias_path in sorted(str(value) for value in paths if value):
            try:
                alias_path = Path(raw_alias_path).resolve(strict=True)
            except (OSError, RuntimeError, ValueError):
                continue
            if not storage.probe_mount(str(alias_path))["available"]:
                continue

            if registered is not None:
                # 离线来源的身份与 canonical 前缀必须仍与持久绑定完全一致。
                if bound_root_id != registered["root_id"]:
                    continue
                bound_prefix = bound.get("canonical_relpath")
                if not isinstance(bound_prefix, str):
                    continue
                try:
                    expected_prefix = (
                        storage.canonical_relpath(registered["prefix"])
                        if registered["prefix"]
                        else ""
                    )
                    confirmed_prefix = (
                        storage.canonical_relpath(bound_prefix) if bound_prefix else ""
                    )
                except CleanroomException:
                    continue
                root = canonical.get(bound_root_id)
                if (
                    confirmed_prefix != expected_prefix
                    or root is None
                ):
                    continue
                aliases[source_id] = {
                    "root_id": bound_root_id,
                    "root": root,
                    "prefix": registered["prefix"],
                    "scan_path": alias_path,
                    "storage_root_id": source_id,
                    "name": str(item.get("name") or source_id),
                }
                break

            # 旧绑定路径位于 allowed root 内时保留原有支持，不把外部路径升格为 allowed root。
            matches = []
            for allowed_root in roots:
                try:
                    relative = alias_path.relative_to(allowed_root.resolve())
                except (OSError, RuntimeError, ValueError):
                    continue
                matches.append((allowed_root, relative))
            if not matches:
                continue
            root, relative = max(matches, key=lambda match: len(match[0].parts))
            existing_root = canonical.get(bound_root_id)
            if existing_root is None or not existing_root.is_dir():
                canonical[bound_root_id] = root
            aliases[source_id] = {
                "root_id": bound_root_id,
                "root": root,
                "prefix": "" if str(relative) == "." else relative.as_posix(),
                "storage_root_id": source_id,
                "name": str(item.get("name") or source_id),
            }
            break
    return canonical, aliases


# QIN-582：来源根解析与逐别名挂载探测的进程内有界缓存。
# _roots() 每次都会对允许根、登记目录与绑定别名做有界 probe_mount，单次首屏
# 列表请求原本要跑 3 遍。这里只缓存「别名解析 + 逐别名可用性」，root_facets()
# 的 count 仍每次基于实时注册表重算，避免资产增删后来源计数不刷新。
ROOT_FACETS_CACHE_TTL_SECONDS = 2.0
_ROOT_FACETS_CACHE_LOCK = threading.Lock()
_ROOT_FACETS_CACHE = {"key": None, "value": None, "expires_at": 0.0}
ROOT_FACETS_PATH_STATE_CACHE_TTL_SECONDS = ROOT_FACETS_CACHE_TTL_SECONDS
ROOT_FACETS_PATH_STATE_SLOW_PROBE_THRESHOLD_SECONDS = 0.005
_ROOT_FACETS_PATH_STATE_CACHE_LOCK = threading.Lock()
_ROOT_FACETS_PATH_STATE_CACHE = {}
ROOT_FACETS_RESULT_CACHE_TTL_SECONDS = 5.0
ROOT_FACETS_RESULT_CACHE_MAX_ENTRIES = 64
_ROOT_FACETS_RESULT_CACHE_LOCK = threading.Lock()
_ROOT_FACETS_RESULT_CACHE = {}
_ROOT_FACETS_RESULT_INFLIGHT = {}
_ROOT_FACETS_CACHE_GENERATION = 0


class _RootFacetsCacheInvalidated(Exception):
    """通知旧代际的 single-flight 等待者重新读取当前快照。"""


def invalidate_root_facets_cache() -> None:
    """在移出、恢复、注销来源或清除后主动失效来源根缓存。"""
    with _ROOT_FACETS_CACHE_LOCK:
        _ROOT_FACETS_CACHE["key"] = None
        _ROOT_FACETS_CACHE["value"] = None
        _ROOT_FACETS_CACHE["expires_at"] = 0.0
    with _ROOT_FACETS_PATH_STATE_CACHE_LOCK:
        _ROOT_FACETS_PATH_STATE_CACHE.clear()
    with _ROOT_FACETS_RESULT_CACHE_LOCK:
        global _ROOT_FACETS_CACHE_GENERATION
        _ROOT_FACETS_CACHE_GENERATION += 1
        _ROOT_FACETS_RESULT_CACHE.clear()
        flights = tuple(_ROOT_FACETS_RESULT_INFLIGHT.values())
        _ROOT_FACETS_RESULT_INFLIGHT.clear()
        for flight in flights:
            if not flight.done():
                flight.set_exception(_RootFacetsCacheInvalidated())


def _path_stat_signature(raw_path: str):
    """目录出现/消失或内容变化时的轻量签名；只 stat，不做有界挂载探测。"""
    try:
        info = Path(raw_path).stat()
    except OSError:
        return None
    return (info.st_mtime_ns, info.st_size)


def _is_remote_root_path(raw_path: str) -> bool:
    """识别 UNC 与 Windows 映射网络盘；其它平台由慢 stat 检测远程挂载。"""
    if raw_path.startswith(("\\\\", "//")):
        return True
    if os.name != "nt":
        return False
    drive, _ = os.path.splitdrive(raw_path)
    if len(drive) != 2 or drive[1] != ":":
        return False
    try:
        import ctypes

        return ctypes.windll.kernel32.GetDriveTypeW(f"{drive}\\") == 4
    except (AttributeError, OSError, ValueError):
        return False


def _cached_root_path_state(paths):
    """仅缓存远程或慢路径状态，本地目录变化继续在每次读取时检查。"""
    with _ROOT_FACETS_PATH_STATE_CACHE_LOCK:
        now = time.monotonic()
        cached = _ROOT_FACETS_PATH_STATE_CACHE
        remote_paths = {item for item in paths if _is_remote_root_path(item)}
        path_signatures = {}
        paths_to_probe = []
        for item in paths:
            cached_item = cached.get(item)
            if cached_item is not None and now < cached_item[1]:
                path_signatures[item] = cached_item[0]
            else:
                cached.pop(item, None)
                paths_to_probe.append(item)

        if paths_to_probe:
            def probe_paths():
                probed = []
                for item in paths_to_probe:
                    started_at = time.perf_counter()
                    signature = _path_stat_signature(item)
                    elapsed = time.perf_counter() - started_at
                    probed.append((item, signature, elapsed))
                return tuple(probed)

            probed_paths = storage._run_bounded_mount_call(
                probe_paths, storage.MOUNT_PROBE_TIMEOUT_SECONDS
            )
            if probed_paths is None:
                for item in paths_to_probe:
                    path_signatures[item] = "unknown"
                    if item in remote_paths:
                        cached[item] = (
                            "unknown",
                            time.monotonic() + ROOT_FACETS_PATH_STATE_CACHE_TTL_SECONDS,
                        )
            else:
                cache_expires_at = (
                    time.monotonic() + ROOT_FACETS_PATH_STATE_CACHE_TTL_SECONDS
                )
                for item, signature, elapsed in probed_paths:
                    path_signatures[item] = signature
                    if (
                        item in remote_paths
                        or elapsed >= ROOT_FACETS_PATH_STATE_SLOW_PROBE_THRESHOLD_SECONDS
                    ):
                        cached[item] = (signature, cache_expires_at)

        while len(cached) > 128:
            cached.pop(next(iter(cached)))
        return tuple((item, path_signatures[item]) for item in paths)


def _root_facets_cache_key():
    """缓存失效键：配置 revision、运行时数据根与目录状态任一变化即失效。

    目录被外部 rename / mkdir 不会改动任何配置 revision，但会改变来源可用性。
    因此把所有相关路径的 stat 签名放进键；用一次有界调用收口，避免不可达网络盘
    把 facet 请求卡死。超时或探测槽占满时退化为 ``unknown``，由短 TTL 兜底。
    """
    from gw.asset_registry import repository as repo
    from gw.settings.service import default_storage_settings_service

    roots_state = storage._allowed_roots_state()
    settings_state = default_storage_settings_service._state.read()
    registry_snapshot = repo.readonly_registry_snapshot()
    bound_aliases = registry_snapshot.get("root_aliases", {})
    purging_roots = registry_snapshot.get("purging_roots", {})

    paths = [str(record.get("path") or "") for record in roots_state.get("roots", [])]
    paths.extend(
        str(entry.get("path") or "")
        for entry in (settings_state.get("extra_local_entries") or [])
    )
    paths.extend(
        str(value or "") for value in (settings_state.get("dirs") or {}).values()
    )
    if isinstance(bound_aliases, dict):
        for bound in bound_aliases.values():
            if isinstance(bound, dict):
                paths.extend(str(item) for item in (bound.get("aliases") or []))
    paths.extend(
        item
        for item in (os.environ.get("GW_ALLOWED_ROOTS") or "").split(os.pathsep)
        if item
    )
    unique_paths = sorted({item for item in paths if item})
    path_state = _cached_root_path_state(tuple(unique_paths))

    return (
        str(storage.data_root()),
        int(roots_state.get("revision", 1)),
        json.dumps(
            [
                (str(item.get("id") or ""), str(item.get("path") or ""), bool(item.get("active")))
                for item in roots_state.get("roots", [])
            ],
            ensure_ascii=False,
        ),
        int(settings_state.get("revision", 1)),
        json.dumps(settings_state, sort_keys=True, ensure_ascii=False, default=str),
        json.dumps(bound_aliases, sort_keys=True, ensure_ascii=False, default=str),
        json.dumps(purging_roots, sort_keys=True, ensure_ascii=False, default=str),
        path_state,
    )


def _cached_root_snapshot():
    """返回 ``(aliases, alias_status)``；命中缓存时不做任何磁盘探测。"""
    with _ROOT_FACETS_CACHE_LOCK:
        # 键计算也收在锁内：并发下只算一次，避免多条请求因探测槽争用得到
        # 不一致的路径状态签名而同时 miss（惊群）。
        key = _root_facets_cache_key()
        now = time.monotonic()
        cached = _ROOT_FACETS_CACHE
        if (
            cached["value"] is not None
            and cached["key"] == key
            and now < cached["expires_at"]
        ):
            return cached["value"]
        # single-flight：miss 时只算一次，并发请求复用同一份结果，避免抢光探测槽。
        _, aliases = _roots()
        alias_status = {}
        for source_id, alias in sorted(aliases.items()):
            if (
                str(alias.get("availability") or "available") == "invalid"
                or alias.get("root") is None
            ):
                continue
            path = (
                Path(alias["scan_path"])
                if alias.get("scan_path") is not None
                else alias["root"].joinpath(*Path(alias.get("prefix") or ".").parts)
            )
            status = storage.probe_mount(str(path))
            alias_status[source_id] = {
                "availability": "available" if status["available"] else "offline",
                "availability_reason": str(status["reason"] or ""),
                "availability_message": str(status["message"] or ""),
            }
        value = (aliases, alias_status)
        _ROOT_FACETS_CACHE.update(
            key=key,
            value=value,
            expires_at=time.monotonic() + ROOT_FACETS_CACHE_TTL_SECONDS,
        )
        return value


def _alias_mount_path(alias, source_id, local_paths, allowed_paths):
    """从来源别名或持久登记中取路径；离线时仍保留其已保存目录。"""
    if isinstance(alias, dict) and alias.get("root") is not None:
        root = Path(alias["root"])
        prefix = str(alias.get("prefix") or "")
        return root.joinpath(*Path(prefix).parts) if prefix else root
    if source_id in local_paths:
        return Path(local_paths[source_id])
    if source_id in allowed_paths:
        return Path(allowed_paths[source_id])
    return None


def _root_group_path_keys(member_ids, aliases):
    """归一化身份组的挂载路径，包含离线登记和已确认路径别名。"""
    from gw.settings.service import default_storage_settings_service

    settings = default_storage_settings_service.get_snapshot()
    local_paths = {
        str(item.get("id") or ""): str(item.get("path") or "")
        for item in settings.local_libraries
        if item.get("id") and item.get("path")
    }
    allowed_paths = {}
    for record in storage._allowed_roots_state().get("roots", []):
        path = str(record.get("path") or "")
        if not path:
            continue
        for identity in {str(record.get("id") or ""), *(str(v) for v in record.get("aliases") or [])}:
            if identity:
                allowed_paths[identity] = path
    keys = set()
    for member_id in member_ids:
        alias = aliases.get(str(member_id)) if isinstance(aliases, dict) else None
        path = _alias_mount_path(alias, str(member_id), local_paths, allowed_paths)
        if path is None:
            continue
        try:
            keys.add(storage.directory_path_key(str(path)))
        except CleanroomException:
            continue
        # Confirmed mount aliases are physical paths in the same QIN-596 identity group.
        if isinstance(alias, dict):
            scan_path = alias.get("scan_path")
            if scan_path:
                try:
                    keys.add(storage.directory_path_key(str(scan_path)))
                except CleanroomException:
                    pass
    return keys


def root_identity_path_keys(root_id: str) -> list[str]:
    """返回指定挂载根及 QIN-596 别名身份组的路径键；未知身份失败关闭。"""
    identity = str(root_id or "").strip()
    if not identity:
        raise CleanroomException(400, "INVALID_REQUEST", "挂载根身份不能为空")
    aliases, _ = _cached_root_snapshot()
    facet = next(
        (
            item for item in root_facets()
            if identity in {str(item.get("id") or ""), *(str(v) for v in item.get("aliases") or [])}
        ),
        None,
    )
    if facet is None:
        raise CleanroomException(404, "ROOT_NOT_FOUND", "素材来源根不存在")
    member_ids = {str(facet.get("id") or ""), *(str(v) for v in facet.get("aliases") or [])}
    keys = sorted(_root_group_path_keys(member_ids, aliases))
    if not keys:
        raise CleanroomException(409, "MOUNT_ROOT_PATH_UNAVAILABLE", "素材来源根没有可用的保存路径")
    return keys


def _normalize_relative_folder_parts(folder_path: str | None) -> tuple[str, ...]:
    """校验并拆解挂载根内的相对文件夹路径，拒绝绝对路径与 .. 越界段。"""
    raw = str(folder_path or "").strip()
    if not raw or raw == "__root__":
        return ()
    normalized = raw.replace("\\", "/").strip("/")
    if not normalized:
        return ()
    if normalized.startswith("/") or (len(normalized) >= 2 and normalized[1] == ":"):
        raise CleanroomException(400, "INVALID_PATH", "文件夹路径必须是根内相对路径")
    parts = [part for part in normalized.split("/") if part and part != "."]
    if any(part == ".." for part in parts):
        raise CleanroomException(400, "INVALID_PATH", "文件夹路径包含非法上级目录段")
    return tuple(parts)


def folder_identity_path_keys(root_id: str, folder_path: str | None = None) -> list[str]:
    """返回指定挂载根或根内子文件夹及 QIN-596 别名身份组的规范路径键。"""
    parts = _normalize_relative_folder_parts(folder_path)
    if not parts:
        return root_identity_path_keys(root_id)
    identity = str(root_id or "").strip()
    if not identity:
        raise CleanroomException(400, "INVALID_REQUEST", "挂载根身份不能为空")
    aliases, _ = _cached_root_snapshot()
    facet = next(
        (
            item for item in root_facets()
            if identity in {str(item.get("id") or ""), *(str(v) for v in item.get("aliases") or [])}
        ),
        None,
    )
    if facet is None:
        raise CleanroomException(404, "ROOT_NOT_FOUND", "素材来源根不存在")
    member_ids = {str(facet.get("id") or ""), *(str(v) for v in facet.get("aliases") or [])}
    keys: set[str] = set()
    for member_id in member_ids:
        alias = aliases.get(member_id) if isinstance(aliases, dict) else None
        physical_root = alias.get("root") if isinstance(alias, dict) else None
        if physical_root is None:
            continue
        prefix = str(alias.get("prefix") or "")
        base = physical_root.joinpath(*Path(prefix).parts) if prefix else physical_root
        target = base.joinpath(*parts)
        try:
            keys.add(storage.directory_path_key(str(target)))
        except CleanroomException:
            continue
    if not keys:
        raise CleanroomException(409, "MOUNT_ROOT_PATH_UNAVAILABLE", "素材来源根没有可用的保存路径")
    return sorted(keys)


def has_strict_hidden_ancestor(candidate_keys, hidden_keys) -> bool:
    """判断候选目录是否存在处于隐藏态的严格祖先目录（不含自身）。"""
    normalized_hidden = [str(k or "").rstrip("\\/") for k in (hidden_keys or []) if str(k or "").strip()]
    for raw_cand in candidate_keys or []:
        cand = str(raw_cand or "").rstrip("\\/")
        if not cand:
            continue
        for parent in normalized_hidden:
            if cand != parent and _path_key_within_any(cand, [parent]):
                return True
    return False


def path_key_is_self_or_inherited_hidden(path_key: str, hidden_keys) -> tuple[bool, bool]:
    """返回单个目录路径键的 (self_hidden, inherited_hidden) 二元组。"""
    cand = str(path_key or "").rstrip("\\/")
    if not cand or not hidden_keys:
        return (False, False)
    normalized_hidden = [str(k or "").rstrip("\\/") for k in hidden_keys if str(k or "").strip()]
    self_hidden = cand in normalized_hidden
    inherited_hidden = any(
        cand != parent and _path_key_within_any(cand, [parent])
        for parent in normalized_hidden
    )
    return (self_hidden, inherited_hidden)


def asset_path_key(asset, aliases=None):
    """由已索引资产的根身份和规范相对路径还原比较键，不依赖在线文件。"""
    if not isinstance(asset, dict):
        return ""
    explicit = str(asset.get("path") or "")
    if explicit:
        try:
            return storage.directory_path_key(explicit)
        except CleanroomException:
            pass
    if aliases is None:
        aliases, _ = _cached_root_snapshot()
    root_id = str(asset.get("root_id") or "")
    alias = aliases.get(root_id) if isinstance(aliases, dict) else None
    root = alias.get("root") if isinstance(alias, dict) else None
    if root is None:
        return ""
    relative = str(asset.get("canonical_relpath") or asset.get("relative_path") or "")
    if not relative:
        return ""
    try:
        physical = Path(root).joinpath(*Path(relative.replace("\\", "/")).parts)
        return storage.directory_path_key(str(physical))
    except (CleanroomException, OSError, ValueError):
        return ""


def _path_key_within_any(candidate_key, parent_keys):
    candidate = str(candidate_key or "")
    for raw_parent in parent_keys:
        parent = str(raw_parent or "").rstrip("\\/")
        if not parent:
            continue
        if candidate == parent:
            return True
        separator = "\\" if "\\" in parent else "/"
        if candidate.startswith(parent + separator):
            return True
    return False


def asset_hidden_by_mounted_root(asset, hidden_root_keys, aliases=None):
    """按规范物理路径判断资产是否落在隐藏挂载根或其后代中。"""
    if not hidden_root_keys:
        return False
    path_key = asset_path_key(asset, aliases)
    return bool(path_key and _path_key_within_any(path_key, hidden_root_keys))


def _root_facets_result_cache_key(raw=None):
    """构造不探测挂载点的完整 facet 缓存键；授权版本未知时关闭结果缓存。"""
    from gw.asset_registry import repository as repo
    from gw.core.asset_visibility import asset_owner_key, current_auth_context
    from gw.projects_hub.service import default_projects_service
    from gw.settings.service import default_storage_settings_service

    context = current_auth_context.get()
    if context is None:
        return None
    try:
        owner_key = asset_owner_key(context)
        role = str(getattr(context, "role", "") or "")
        if not owner_key or not role:
            return None
        registry = raw if raw is not None else repo.readonly_registry_snapshot()
        registry_revision = registry.get("revision")
        storage_snapshot = default_storage_settings_service.get_snapshot()
        storage_revision = getattr(storage_snapshot, "revision", None)
        roots_state = storage._allowed_roots_state()
        roots_revision = roots_state.get("revision")
        with default_projects_service._operation() as (_, project_state, __):
            authorization_revision = project_state.get("revision")
        revisions = (registry_revision, storage_revision, roots_revision, authorization_revision)
        if any(type(value) is not int or value < 0 for value in revisions):
            return None
        return (registry_revision, storage_revision, roots_revision, owner_key, role, authorization_revision)
    except Exception:
        # 未能证明主体、配置或项目授权版本时，逐请求计算以保持权限新鲜度。
        return None


def _root_facets_complete_cache_key(raw=None):
    """附加现有来源快照键，隔离外部路径变化与相同 revision 的测试沙盒。"""
    result_key = _root_facets_result_cache_key(raw)
    if result_key is None:
        return None
    # GW_ALLOWED_ROOTS、运行数据根以及根目录 stat 状态不一定递增业务 revision；
    # 复用已有有界来源键，避免跨沙盒复用旧 roots / availability 快照。
    return (*result_key, _root_facets_cache_key())


def root_facets():
    """返回完整来源 facet 快照；5 秒内按版本与主体隔离并 single-flight。"""
    from gw.asset_registry import repository as repo

    while True:
        with _ROOT_FACETS_RESULT_CACHE_LOCK:
            generation = _ROOT_FACETS_CACHE_GENERATION
        raw = repo.readonly_registry_snapshot()
        cache_key = _root_facets_complete_cache_key(raw)
        if cache_key is None:
            with _ROOT_FACETS_RESULT_CACHE_LOCK:
                if generation != _ROOT_FACETS_CACHE_GENERATION:
                    continue
            return _root_facets_uncached(raw)

        flight_key = (generation, cache_key)
        now = time.monotonic()
        with _ROOT_FACETS_RESULT_CACHE_LOCK:
            if generation != _ROOT_FACETS_CACHE_GENERATION:
                continue
            cached = _ROOT_FACETS_RESULT_CACHE.get(cache_key)
            if cached is not None:
                if now < cached[0]:
                    return copy.deepcopy(cached[1])
                _ROOT_FACETS_RESULT_CACHE.pop(cache_key, None)
            flight = _ROOT_FACETS_RESULT_INFLIGHT.get(flight_key)
            owner = flight is None
            if owner:
                flight = Future()
                _ROOT_FACETS_RESULT_INFLIGHT[flight_key] = flight

        if not owner:
            try:
                value = flight.result()
            except _RootFacetsCacheInvalidated:
                continue
            with _ROOT_FACETS_RESULT_CACHE_LOCK:
                if generation != _ROOT_FACETS_CACHE_GENERATION:
                    continue
            return copy.deepcopy(value)

        try:
            value = _root_facets_uncached(raw)
            verified_raw = repo.readonly_registry_snapshot()
            verified_key = _root_facets_complete_cache_key(verified_raw)
            with _ROOT_FACETS_RESULT_CACHE_LOCK:
                if generation != _ROOT_FACETS_CACHE_GENERATION or verified_key != cache_key:
                    if _ROOT_FACETS_RESULT_INFLIGHT.get(flight_key) is flight:
                        _ROOT_FACETS_RESULT_INFLIGHT.pop(flight_key, None)
                    if not flight.done():
                        flight.set_exception(_RootFacetsCacheInvalidated())
                    continue
                _ROOT_FACETS_RESULT_CACHE[cache_key] = (
                    time.monotonic() + ROOT_FACETS_RESULT_CACHE_TTL_SECONDS,
                    copy.deepcopy(value),
                )
                while len(_ROOT_FACETS_RESULT_CACHE) > ROOT_FACETS_RESULT_CACHE_MAX_ENTRIES:
                    _ROOT_FACETS_RESULT_CACHE.pop(next(iter(_ROOT_FACETS_RESULT_CACHE)))
                if _ROOT_FACETS_RESULT_INFLIGHT.get(flight_key) is flight:
                    _ROOT_FACETS_RESULT_INFLIGHT.pop(flight_key, None)
                if not flight.done():
                    flight.set_result(value)
            return copy.deepcopy(value)
        except BaseException as exc:
            with _ROOT_FACETS_RESULT_CACHE_LOCK:
                if _ROOT_FACETS_RESULT_INFLIGHT.get(flight_key) is flight:
                    _ROOT_FACETS_RESULT_INFLIGHT.pop(flight_key, None)
                if not flight.done():
                    flight.set_exception(exc)
            raise


def _root_facets_uncached(raw=None):
    """返回可筛选来源及资产数，不暴露服务器绝对路径。

    QIN-596：同一路径的允许根身份（root_xxx）与登记来源身份（local_extra_*）
    按 ``storage.physical_path_key(词法根/前缀)`` 合并为一条 facet：主 ID 取
    登记来源身份优先；aliases 携带组内全部身份；计数按组内物理位置键去重，
    不重复相加。root=None 的离线/移除别名不参与合并，保持单身份 facet。
    """
    from gw.asset_registry import repository as repo

    try:
        aliases, alias_status = _cached_root_snapshot()
    except CleanroomException:
        return []
    from gw.settings.service import default_storage_settings_service

    hidden_root_keys = getattr(default_storage_settings_service.get_snapshot(), "hidden_asset_root_keys", [])
    # QIN-604：root_facets 是 /assets 每次请求的下游读点，改走快照后整段只读一次。
    raw = raw if raw is not None else repo.readonly_registry_snapshot()

    # ── 分组：物理路径可解析的别名按词法物理键合并；其余保持单身份。
    groups: dict[tuple, dict] = {}
    identity_group: dict[str, tuple] = {}
    for source_id, alias in sorted(aliases.items()):
        physical_root = alias.get("root")
        group_key = None
        if physical_root is not None:
            prefix = str(alias.get("prefix") or "")
            physical = (
                physical_root.joinpath(*Path(prefix).parts)
                if prefix
                else physical_root
            )
            try:
                group_key = ("p", storage.physical_path_key(str(physical)))
            except CleanroomException:
                group_key = None
        if group_key is None:
            group_key = ("i", source_id)
        group = groups.get(group_key)
        if group is None:
            group = groups[group_key] = {"ids": []}
        group["ids"].append(source_id)
        identity_group[source_id] = group_key

    # ── 计数：身份→组归属；组内以规范化物理位置键去重（词法根/relpath）。
    # 身份无组时保留身份级计数，供 removed 兜底环使用（口径与旧实现一致）。
    root_map = {
        rid: entry["root"]
        for rid, entry in aliases.items()
        if entry.get("root") is not None and str(entry.get("root_id") or "") == rid
    }
    counts_by_identity = {}
    counts_by_group = {}
    seen_by_group = {}
    for asset in raw["assets"].values():
        if not repo._visible(asset):
            continue
        source_id = str(asset.get("storage_root_id") or asset.get("root_id") or "")
        if not source_id:
            continue
        counts_by_identity[source_id] = counts_by_identity.get(source_id, 0) + 1
        group_key = identity_group.get(source_id)
        if group_key is None:
            continue
        relpath = str(asset.get("canonical_relpath") or "")
        asset_root = root_map.get(str(asset.get("root_id") or ""))
        if asset_root is not None and relpath:
            physical = asset_root.joinpath(*Path(relpath).parts)
            try:
                dedup_key = ("p", storage.physical_path_key(str(physical)))
            except CleanroomException:
                dedup_key = ("f", str(asset.get("asset_id") or ""),)
        else:
            # 无物理位置信息（无 relpath 或根已移除）的记录按记录级键回退：
            # 逐条计数，不与物理键混用（避免同根无 relpath 记录被误合并）。
            dedup_key = ("f", str(asset.get("asset_id") or ""),)
        seen = seen_by_group.setdefault(group_key, set())
        if dedup_key in seen:
            continue
        seen.add(dedup_key)
        counts_by_group[group_key] = counts_by_group.get(group_key, 0) + 1

    # ── facet 组装：主 ID=登记来源身份优先；可用性取组内最受限；名称优先
    # 登记来源的用户命名。
    availability_rank = {"removed": 0, "invalid": 1, "offline": 2, "available": 3}
    facets = {}
    for group_key, group in groups.items():
        ids = group["ids"]
        registered = [
            sid
            for sid in ids
            if str(aliases[sid].get("storage_root_id") or "") == sid
            and str(aliases[sid].get("root_id") or "") != sid
        ]
        primary = registered[0] if registered else ids[0]
        best_rank = None
        best = ("available", "", "")
        for sid in ids:
            alias = aliases[sid]
            status = alias_status.get(sid)
            availability = (
                str(status["availability"])
                if status
                else str(alias.get("availability") or "available")
            )
            reason = str(alias.get("availability_reason") or "")
            message = str(alias.get("availability_message") or "")
            rank = availability_rank.get(availability, 1)
            if best_rank is None or rank < best_rank:
                best_rank = rank
                best = (availability, reason, message)
        name = ""
        for sid in ids:
            alias = aliases[sid]
            if (
                str(alias.get("storage_root_id") or "") == sid
                and str(alias.get("root_id") or "") != sid
            ):
                name = str(alias.get("name") or "")
                break
        if not name:
            name = str(aliases[ids[0]].get("name") or "")
        facets[primary] = {
            "id": primary,
            "name": name,
            "count": counts_by_group.get(group_key, 0),
            "availability": best[0],
            "availability_reason": best[1],
            "availability_message": best[2],
            "aliases": list(ids),
            "assets_hidden": any(
                _path_key_within_any(path_key, hidden_root_keys)
                for path_key in _root_group_path_keys(ids, aliases)
            ),
        }
    removed_root_ids = {
        str(record.get("id") or "")
        for record in storage._allowed_roots_state().get("roots", [])
        if not record.get("active")
    }
    for source_id, count in counts_by_identity.items():
        if source_id in removed_root_ids and source_id not in facets:
            facets[source_id] = {
                "id": source_id,
                "name": source_id,
                "count": count,
                "availability": "removed",
                "availability_reason": "MOUNT_ROOT_REMOVED",
                "availability_message": "允许根已移除；已有索引与源文件保留",
                "assets_hidden": any(
                    _path_key_within_any(path_key, hidden_root_keys)
                    for path_key in _root_group_path_keys({source_id}, aliases)
                ),
            }
    return sorted(facets.values(), key=lambda item: item["id"])


SCAN_SCHEDULE_ACTOR_MODE = "scan_scheduler"
SCAN_SCHEDULE_ACTOR_SUBJECT = "system:scan-scheduler"


def _admission(actor):
    """只检查服务器本地可撤销授权；不把会话有效冒称远端IdP实时授权。"""
    if (
        actor.get("mode") == SCAN_SCHEDULE_ACTOR_MODE
        and actor.get("subject") == SCAN_SCHEDULE_ACTOR_SUBJECT
        and actor.get("role") in EDIT_ROLES
    ):
        # QIN-719：进程内定时扫描调度器不是用户会话，仅接受由模块内部构造的固定调度器身份。
        return
    runtime = load_runtime_auth_config()
    if runtime.mode != actor["mode"]:
        _error(403, "INDEX_AUTH_CHANGED", "认证配置已改变，任务停止")
    if actor["mode"] == "local_account":
        from gw.core.local_accounts import database

        with database() as db:
            row = db.execute(
                "SELECT role FROM local_users WHERE user_id=?", (actor["subject"],)
            ).fetchone()
            live = db.execute(
                "SELECT 1 FROM local_sessions WHERE user_id=? "
                "AND (expires_at IS NULL OR expires_at>?) LIMIT 1",
                (actor["subject"], time.time()),
            ).fetchone()
        if not row or row["role"] not in EDIT_ROLES or not live:
            _error(403, "INDEX_AUTH_REVOKED", "发起账户写权限或会话已失效")
    elif actor["mode"] == "oidc":
        from gw.core import session

        if actor["domain"] != "oidc:" + runtime.oidc.issuer:
            _error(403, "INDEX_AUTH_CHANGED", "身份域已改变")
        if not any(
            principal.get("role") in EDIT_ROLES
            for principal in session.get_sessions_for_subject(actor["subject"])
        ):
            _error(
                403, "INDEX_SESSION_REQUIRED", "后台索引需要持续有效的服务端登录会话"
            )
    elif actor["role"] not in EDIT_ROLES:
        _error(403, "INDEX_AUTH_REVOKED", "发起主体无写权限")


def _merge_generation_metadata(current: object, scanned: object) -> object:
    """按 QIN-601 设计表 §2.6 合并 reindex 扫描到的 `generation`。

    - 现值 `comfyui.source != "gw-workflow"`：按 QIN-600 原规则整体替换。
    - 现值 `comfyui.source == "gw-workflow"`：来源不被文件内嵌元数据翻回
      `embedded`，`has_*` 与扫描结果取或；其余字段「扫描有值则替换」，
      扫描没给出 `prompt` 时保留 GW 写入的提示词（Q4）。
    """
    if not isinstance(scanned, dict):
        return current
    if not isinstance(current, dict):
        return scanned
    current_marker = current.get("comfyui")
    if not isinstance(current_marker, dict) or current_marker.get("source") != "gw-workflow":
        return scanned
    merged = dict(current)
    merged.update({key: value for key, value in scanned.items() if key != "comfyui"})
    scanned_marker = scanned.get("comfyui")
    marker = dict(current_marker)
    if isinstance(scanned_marker, dict):
        marker["has_workflow"] = bool(current_marker.get("has_workflow")) or bool(
            scanned_marker.get("has_workflow")
        )
        marker["has_prompt_graph"] = bool(
            current_marker.get("has_prompt_graph")
        ) or bool(scanned_marker.get("has_prompt_graph"))
    marker["source"] = "gw-workflow"
    merged["comfyui"] = marker
    return merged


# 状态文件瞬时共享冲突的有界重试窗口。Windows 上 Python 的读句柄默认不带
# FILE_SHARE_DELETE，轮询读取与 storage.save 的 os.replace 交错时两侧都会抛
# PermissionError（读 errno=13 / 写 winerror=5），同一个冲突窗口既能造成
# INDEX_STORE_INVALID(503)，也能让阶段落盘失败把任务误标 INDEX_EXECUTION_FAILED。
# 与 gw/media/repository.py 的 _PREVIEW_ALL_WRITE_ATTEMPTS 同口径：5 次尝试、
# 退避 20/40/60/80ms（合计 ≤200ms）。退避期间不持有文件锁，见 _retry_io。
STATE_IO_ATTEMPTS = 5
STATE_IO_BACKOFF_SECONDS = 0.02

# 退避的间接调用点：退避发生在「本次 I/O 已抛错、文件锁已释放、下一次尝试未发起」
# 的边界上，测试可在此同步等待，不必靠时间窗口猜测。
_STATE_IO_SLEEP = time.sleep

# 事务锁按状态文件绝对路径键控，覆盖「读-改-写 + 退避」的整个事务。
# 与 storage.namespace_lock 分层的理由：JsonState.mutate() 原本在整个事务期间持
# 命名空间锁，退避 sleep 会连带阻塞同命名空间的读者（实测 60-90ms）。这里把
# 「事务串行」与「单次 I/O 互斥」拆开：事务锁只在写事务之间串行，文件锁只包
# 单次 I/O，退避期间两把锁都不需要文件锁。锁序固定 事务锁 → 文件锁。
_STATE_TX_LOCKS: dict[str, threading.RLock] = {}
_STATE_TX_GUARD = threading.Lock()


def _transaction_lock(path) -> threading.RLock:
    """按状态文件绝对路径取事务锁；调用时解析，便于测试包装后仍生效。"""
    key = os.path.abspath(str(path))
    with _STATE_TX_GUARD:
        lock = _STATE_TX_LOCKS.get(key)
        if lock is None:
            lock = threading.RLock()
            _STATE_TX_LOCKS[key] = lock
        return lock


class _JobState(storage.JsonState):
    """任务真源损坏时失败关闭，不能回退空表复用稳定ID。"""

    def __init__(self, namespace: str, default_factory):
        super().__init__(namespace, default_factory)
        self._cache_lock = threading.Lock()
        self._cache_sig = None
        self._cache_state = None

    @staticmethod
    def _stat_sig(path: Path):
        try:
            info = path.stat()
        except OSError:
            return None
        return (
            os.path.normcase(os.path.abspath(path)),
            info.st_mtime_ns,
            info.st_size,
            getattr(info, "st_ino", 0),
        )

    def invalidate_cache(self) -> None:
        with self._cache_lock:
            self._cache_sig = None
            self._cache_state = None

    def _retry_io(self, operation):
        """执行一次 I/O，仅对瞬时共享冲突做有界重试。

        每次尝试单独持有文件锁，退避在锁外进行：等待期间同命名空间的读者不会
        被阻塞。重试只包住单次读写，不重跑 mutator：_recover 的 restore 每次
        执行都会自增 version，在事务外层重试会造成版本双增。非共享冲突类错误
        （含非法 JSON、结构非法、永久权限问题）一次即抛，保持失败关闭。
        """
        for attempt in range(STATE_IO_ATTEMPTS):
            try:
                with storage.namespace_lock(self.namespace):
                    return operation()
            except PermissionError:
                if attempt + 1 >= STATE_IO_ATTEMPTS:
                    raise
                _STATE_IO_SLEEP(STATE_IO_BACKOFF_SECONDS * (attempt + 1))
        raise AssertionError("unreachable")  # pragma: no cover

    def read(self):
        path = storage.file_for(self.namespace)
        before_sig = self._stat_sig(path)
        if before_sig is not None:
            with self._cache_lock:
                if self._cache_sig == before_sig and self._cache_state is not None:
                    return copy.deepcopy(self._cache_state)

        def load_state():
            if not path.exists():
                return {"sequence": 0, "jobs": {}, "keys": {}}
            try:
                raw = json.loads(path.read_text(encoding="utf-8"))
                if (
                    type(raw["sequence"]) is not int
                    or not isinstance(raw["jobs"], dict)
                    or not isinstance(raw["keys"], dict)
                ):
                    raise ValueError()
                return raw
            except PermissionError:
                # 瞬时共享冲突交给 _retry_io 有界重试，不在此降级成存储损坏。
                raise
            except (OSError, ValueError, KeyError, TypeError):
                _error(503, "INDEX_STORE_INVALID", "索引任务持久状态不可读取")

        try:
            raw = self._retry_io(load_state)
        except PermissionError:
            # 重试预算内仍被占用：明确报存储不可读，不回落空状态复用稳定 ID。
            _error(503, "INDEX_STORE_INVALID", "索引任务持久状态不可读取")
        after_sig = self._stat_sig(path)
        if after_sig is not None and after_sig == before_sig:
            with self._cache_lock:
                self._cache_sig = after_sig
                self._cache_state = copy.deepcopy(raw)
        elif after_sig is None:
            self.invalidate_cache()
        return raw

    def _write_locked(self, payload, *, durable: bool = True) -> None:
        """调用方已持事务锁时的落盘体；进度快照可省略高频 os.fsync（QIN-735）。"""
        writer = storage.save if durable else storage.save_ephemeral
        self._retry_io(lambda: writer(self.namespace, payload))

    def _refresh_cache_after_write(self, path: Path, payload) -> None:
        sig = self._stat_sig(path)
        if sig is not None:
            with self._cache_lock:
                self._cache_sig = sig
                self._cache_state = copy.deepcopy(payload)
        else:
            self.invalidate_cache()

    def write(self, payload) -> None:
        """整份快照替换：事务锁包住单次落盘及其重试预算。

        这是整体替换语义，不合并、不基于盘上状态重算；若它与 mutate 并发，
        后提交者按先到先得整体覆盖，不属于 lost update（那是读-改-写事务之间
        的概念）。现有调用点均在 IndexJobs 的任务锁内构造 payload。
        """
        path = storage.file_for(self.namespace)
        with _transaction_lock(path):
            try:
                self._write_locked(payload)
            except BaseException:
                self.invalidate_cache()
                raise
            self._refresh_cache_after_write(path, payload)

    def mutate(self, mutator, *, durable: bool = True):
        """事务锁内完成读-改-写，退避期间不持文件锁。

        不能直接复用 JsonState.mutate()：它把命名空间锁跨在整个事务上，
        重试退避的 sleep 会连带阻塞同命名空间的读者。这里事务锁只串行写事务，
        文件锁逐次获取。每个事务恰好获取一次事务锁（写入体不再重复获取），
        mutator 恰好执行一次，锁内不重读，不会覆盖并发提交。
        """
        path = storage.file_for(self.namespace)
        with _transaction_lock(path):
            state = self.read()
            result = mutator(state)
            try:
                self._write_locked(state, durable=durable)
            except BaseException:
                self.invalidate_cache()
                raise
            self._refresh_cache_after_write(path, state)
            return result


class IndexJobs:
    """进度独立持久化；取消/暂停和注册表提交在同一线程锁内线性化。"""

    def __init__(self):
        self.root = storage.data_root().resolve()
        self.store = _JobState(
            "registry_index_jobs", lambda: {"sequence": 0, "jobs": {}, "keys": {}}
        )
        self.lock = threading.RLock()
        self.condition = threading.Condition(self.lock)
        self.executor = ThreadPoolExecutor(max_workers=2, thread_name_prefix="gw-index")
        self._root_snapshot_cache = {}
        # QIN-775：根快照 single-flight 登记（键=根快照缓存键，值=完成事件）。
        self._root_snapshot_inflight: dict[str, threading.Event] = {}
        self._runtime_path_configuration = _runtime_path_configuration()
        self._lifecycle_hooks_lock = threading.Lock()
        self._lifecycle_hooks: dict[str, dict[str, Any]] = {}
        self._enrich_search_engine_lock = threading.Lock()
        self._enrich_search_engine: Any = None
        self._enrich_search_engine_key: str | None = None
        self._sqlite_seq_cache_lock = threading.Lock()
        self._sqlite_seq_cache: dict[str, tuple[Any, Any]] = {}
        # QIN-775：扫描期并发写检测用的整库内容序列缓存（与根快照缓存键解耦）。
        self._sqlite_change_seq_cache_lock = threading.Lock()
        self._sqlite_change_seq_cache: dict[str, tuple[Any, Any]] = {}
        self._scan_check_verified_at: dict[tuple[str, int], float] = {}
        self._scan_seq_cache_lock = threading.Lock()
        self._scan_seq_cache: dict[str, Any] = {}
        # QIN-813：记录每个 job 正在执行的增量批提交（SQLite 事务开始 → 检查点落盘完成）数量，
        # 受 self.condition 保护，供 cancel / cancel_roots 线性化等待，避免取消终态进度倒挂。
        self._inflight_batch_commits: dict[str, int] = {}
        self.closed = False
        self._recover()

    def register_lifecycle_hooks(
        self,
        key: str,
        *,
        after_commit=None,
        before_shutdown=None,
    ) -> None:
        """注册可替换的索引生命周期通知，避免领域模块反向导入。"""
        if not str(key or "").strip():
            return
        with self._lifecycle_hooks_lock:
            self._lifecycle_hooks[str(key)] = {
                "after_commit": after_commit,
                "before_shutdown": before_shutdown,
            }

    def _notify_lifecycle_hooks(self, event: str) -> None:
        lock = getattr(self, "_lifecycle_hooks_lock", None)
        hooks = getattr(self, "_lifecycle_hooks", None)
        if lock is None or not isinstance(hooks, dict):
            return
        with lock:
            callbacks = [
                hook.get(event)
                for hook in hooks.values()
                if callable(hook.get(event))
            ]
        for callback in callbacks:
            try:
                callback(self)
            except Exception:  # noqa: BLE001 - 通知失败不能影响索引提交/关闭
                _LIFECYCLE_LOG.exception("索引生命周期通知失败：%s", event)

    def _recover(self):
        from gw.asset_registry import repository as repo

        # QIN-604：索引服务初始化只读收据，走快照避免 /status 首次请求额外全表解析。
        snapshot = repo.readonly_registry_snapshot()
        receipts = snapshot.get("index_job_receipts", {})

        def restore(raw):
            for job in raw["jobs"].values():
                receipt = receipts.get(f"{job['job_id']}:{job['attempt']}")
                if receipt:
                    if job["status"] == "cancelled":
                        # 已取消任务不得因残留收据在重启时被恢复成成功；
                        # 快照条目本身保留，取消语义优先。
                        continue
                    if isinstance(receipt, dict) and receipt.get("enrich_pending"):
                        # QIN-717：进程在富化阶段退出时任务并未完成，必须收敛为
                        # 可续跑的 interrupted；沿用「有收据即成功」会把 pending
                        # 任务标成 succeeded 并锁死 retry。
                        receipt = dict(receipt)
                        receipt.pop("enrich_pending", None)
                        job_enrich = job.get("enrich")
                        enrich_issue = _enrich_watermark_issue(job_enrich)
                        if enrich_issue is not None:
                            # QIN-781 R2（N3）：顶层 enrich 状态损坏时降级为按资产
                            # 重算（进度归零），保留收据中的元数据并记 restart_reason。
                            receipt_enrich = receipt.get("enrich")
                            enrich = {}
                            if isinstance(receipt_enrich, dict):
                                for key in (
                                    "total",
                                    "roots_fingerprint",
                                    "attempt",
                                    "video_concurrency",
                                    "hash_concurrency",
                                ):
                                    if key in receipt_enrich:
                                        enrich[key] = receipt_enrich[key]
                            enrich.update(
                                {
                                    "done": 0,
                                    "failed": 0,
                                    "skipped": 0,
                                    "pending": int(enrich.get("total") or 0),
                                    "restart_reason": enrich_issue,
                                }
                            )
                        else:
                            # QIN-781 R2（N1）：顶层 job.enrich 是富化中的最新进度，
                            # 不能直接拿收据里的初始摘要覆盖；按进展/时间择新合并。
                            enrich = _recover_enrich_summary(
                                job_enrich, receipt.get("enrich")
                            )
                        enrich["interrupted"] = True
                        enrich["interrupt_reason"] = "process_exit"
                        # QIN-781：进程退出同样留现场；心跳已随进程消失，按最后
                        # 进展时间距离散时刻折算停滞秒数。
                        # QIN-781 R1（S2）：恢复时以 process_exit 重算现场，避免此前
                        # 同 attempt 的 exception 现场与 interrupt_reason 口径矛盾。
                        detail = _enrich_interrupt_detail(
                            enrich,
                            reason="process_exit",
                            attempt=int(job.get("attempt") or 0),
                            heartbeat_age_seconds=_enrich_age_seconds_since(
                                enrich.get("last_progress_at")
                                or job.get("updated_at")
                            ),
                        )
                        enrich["interrupt_detail"] = detail
                        receipt["enrich"] = enrich
                        job.update(
                            status="interrupted",
                            phase="interrupted",
                            result=receipt,
                            error_code="INDEX_ENRICH_INTERRUPTED",
                            enrich=dict(enrich),
                        )
                        _log_enrich_interrupt(str(job.get("job_id") or ""), detail)
                    else:
                        job.update(
                            status="succeeded",
                            phase="completed",
                            result=receipt,
                            error_code=None,
                        )
                elif job["status"] not in TERMINAL:
                    job.update(
                        status="interrupted",
                        phase="interrupted",
                        error_code="INDEX_PROCESS_INTERRUPTED",
                    )
                else:
                    continue
                job["version"] += 1
                job["updated_at"] = storage.now_iso()

        self.store.mutate(restore)
        for operation_id in list((self.store.read().get("registration_ops") or {}).keys()):
            try:
                self._settle_resource_folder_registration(operation_id)
            except Exception:
                # 补偿失败时保留日志；下一次服务重启继续按收据和归属恢复。
                continue

    def shutdown(self):
        # QIN-689：先让已注册的静默任务停止并 join，再关闭索引 executor。
        self._notify_lifecycle_hooks("before_shutdown")
        with self.condition:
            self.closed = True
            self.condition.notify_all()
        self.executor.shutdown(wait=True, cancel_futures=True)
        self._close_enrich_search_engine()
        seq_lock = getattr(self, "_sqlite_seq_cache_lock", None)
        if seq_lock is not None:
            with seq_lock:
                getattr(self, "_sqlite_seq_cache", {}).clear()
        scan_seq_lock = getattr(self, "_scan_seq_cache_lock", None)
        if scan_seq_lock is not None:
            with scan_seq_lock:
                getattr(self, "_scan_seq_cache", {}).clear()
        verified_map = getattr(self, "_scan_check_verified_at", None)
        if isinstance(verified_map, dict):
            verified_map.clear()
        store_obj = getattr(self, "store", None)
        if store_obj is not None and hasattr(store_obj, "invalidate_cache"):
            store_obj.invalidate_cache()
        # QIN-722：释放富化热路径缓存的 SQLite 写连接，避免关停/重置后残留文件句柄。
        from gw.asset_registry import store as registry_store

        registry_store.close_cached_writers()

    def active_job_count(self):
        """活动索引任务数；供迁移前确认无后台复制/写入。"""
        raw = self.store.read()
        jobs = raw.get("jobs") or {}
        return sum(
            1
            for job in jobs.values()
            if str(job.get("status") or "") in {"queued", "running", "paused"}
        )

    def _root_snapshot_key(self):
        """廉价探测根配置快照是否改变，避免每个 NAS 文件都重新 resolve 全部根。"""
        try:
            state_files = []
            for namespace in ("storage_settings", "asset_registry", "allowed_roots"):
                path = self.root / f"{namespace}.json"
                try:
                    info = path.stat()
                except FileNotFoundError:
                    state_files.append(None)
                else:
                    state_files.append((info.st_mtime_ns, info.st_size))
            # QIN-775：根快照缓存键改用「根配置版本」（roots_revision），不再纳入
            # 整库 change_seq。enrich 每次 flush 都会推进 change_seq，若继续参与
            # 缓存键，则每 8MiB chunk 的 checkpoint 都会判定缓存失效，进而在全局
            # 锁内重建 24 万级只读快照，把哈希/视频 worker 全部串行化。
            from gw.asset_registry import store as registry_store

            db_path = self.root / registry_store.REGISTRY_DB_FILENAME
            roots_revision = self._sqlite_roots_revision(registry_store, db_path)
            return _digest(
                {
                    "allowed_roots": os.environ.get(storage.ALLOWED_ROOTS_ENV, ""),
                    "state_files": state_files,
                    "registry_roots_revision": roots_revision,
                }
            )
        except (CleanroomException, OSError, ValueError):
            return None

    def _sqlite_roots_revision(self, registry_store, db_path):
        """按主库/WAL 的 stat 签名缓存根配置版本，避免热路径反复开关 SQLite。"""
        try:
            db_info = db_path.stat()
            db_stat = (db_info.st_mtime_ns, db_info.st_size)
        except OSError:
            return None
        wal_path = Path(f"{db_path}-wal")
        try:
            wal_info = wal_path.stat()
            wal_stat = (wal_info.st_mtime_ns, wal_info.st_size)
        except OSError:
            wal_stat = None
        db_key = os.path.normcase(os.path.abspath(db_path))
        stat_sig = (db_stat, wal_stat)
        seq_lock = getattr(self, "_sqlite_seq_cache_lock", None)
        seq_cache = getattr(self, "_sqlite_seq_cache", None)
        if seq_lock is not None and isinstance(seq_cache, dict):
            with seq_lock:
                cached = seq_cache.get(db_key)
            if cached is not None and cached[0] == stat_sig:
                return cached[1]
        revision = registry_store.read_roots_revision(db_path)
        if seq_lock is not None and isinstance(seq_cache, dict):
            with seq_lock:
                seq_cache[db_key] = (stat_sig, revision)
        return revision

    def _current_change_seq(self):
        """按主库/WAL 的 stat 签名缓存整库内容序列（QIN-775）。

        根快照缓存键已改用 ``roots_revision``，但扫描期仍需感知「别人写过注册表」
        （QIN-723 generation 回填契约）。此处只用于扫描期并发写判定，绝不参与根
        快照缓存键，避免 enrich flush 推进序列导致快照反复失效。
        """
        from gw.asset_registry import store as registry_store

        root = getattr(self, "root", None)
        if root is None:
            return None
        db_path = Path(root) / registry_store.REGISTRY_DB_FILENAME
        try:
            db_info = db_path.stat()
            db_stat = (db_info.st_mtime_ns, db_info.st_size)
        except OSError:
            return None
        wal_path = Path(f"{db_path}-wal")
        try:
            wal_info = wal_path.stat()
            wal_stat = (wal_info.st_mtime_ns, wal_info.st_size)
        except OSError:
            wal_stat = None
        stat_sig = (db_stat, wal_stat)
        db_key = os.path.normcase(os.path.abspath(db_path))
        lock = getattr(self, "_sqlite_change_seq_cache_lock", None)
        cache = getattr(self, "_sqlite_change_seq_cache", None)
        if lock is not None and isinstance(cache, dict):
            with lock:
                cached = cache.get(db_key)
            if cached is not None and cached[0] == stat_sig:
                return cached[1]
        seq = registry_store.read_change_seq(db_path)
        if lock is not None and isinstance(cache, dict):
            with lock:
                cache[db_key] = (stat_sig, seq)
        return seq

    def _begin_root_snapshot(self, key):
        """登记根快照构建的 single-flight，返回 ``(完成事件, 是否本线程构建)``。

        QIN-775：只在登记时短暂持有 ``self.condition``，登记后立即释放，真正的
        快照构建在锁外进行，避免持全局锁做整库级只读快照而阻塞 flush 与 worker。
        """
        if not key:
            return None, True
        event = threading.Event()
        with self.condition:
            existing = self._root_snapshot_inflight.get(key)
            if existing is not None:
                return existing, False
            self._root_snapshot_inflight[key] = event
        return event, True

    def _end_root_snapshot(self, key, event, owner, snapshot):
        """在 ``finally`` 内收尾：写缓存、清理 in_flight、notify_all 并唤醒等待者。

        无论构建成功还是抛异常都会执行，避免异常路径下其他 worker 永久挂死。
        """
        if snapshot is not None and key:
            with self.condition:
                self._root_snapshot_cache[key] = _normalize_root_snapshot(snapshot)
                if len(self._root_snapshot_cache) > MAX_ACTIVE:
                    self._root_snapshot_cache.pop(next(iter(self._root_snapshot_cache)))
        if not key or event is None:
            return
        with self.condition:
            if owner:
                self._root_snapshot_inflight.pop(key, None)
            self.condition.notify_all()
        event.set()

    def _check(self, job, *, refresh_roots: bool = False):
        if (
            self.closed
            or _runtime_path_configuration() != self._runtime_path_configuration
        ):
            _error(409, "INDEX_PROCESS_INTERRUPTED", "任务执行环境已停止")
        _admission(job["_actor"])
        from gw.asset_registry import repository as repo

        request_meta = job.get("_request") or {}
        job_ids = {str(rid) for rid in request_meta.get("roots") or [] if rid}
        for scope in request_meta.get("scopes") or []:
            if scope.get("root_id"):
                job_ids.add(str(scope["root_id"]))
            if scope.get("storage_root_id"):
                job_ids.add(str(scope["storage_root_id"]))

        cache_key = self._root_snapshot_key()
        if refresh_roots and cache_key:
            self._root_snapshot_cache.pop(cache_key, None)

        def _build_root_snapshot():
            """在全局锁外构建根快照（QIN-775），不触碰 ``self.condition``。"""
            data_root = getattr(self, "root", None) or repo._index_scan_runtime_data_root()
            purging_ids, _ = repo._purging_root_ids_and_keys(data_root=data_root)
            removed_ids = repo._removed_root_ids(data_root=data_root) if data_root is not None else set()
            blocked = purging_ids | removed_ids
            can, aliases = _roots()
            fp = _root_configuration_fingerprint(aliases)
            legacy_fp = _legacy_root_configuration_fingerprint(aliases)
            return fp, legacy_fp, can, blocked

        def _compute_snapshot():
            """single-flight 构建根快照：持锁登记后立即释放锁再构建。"""
            key = cache_key or self._root_snapshot_key()
            event, owner = self._begin_root_snapshot(key)
            snapshot = None
            try:
                if not owner:
                    event.wait(ROOT_SNAPSHOT_WAIT_SECONDS)
                    cached_value = self._root_snapshot_cache.get(key) if key else None
                    if cached_value is not None:
                        return _normalize_root_snapshot(cached_value)
                    # 构建方失败或超时：回退为自行构建，避免整条流水线卡死。
                key_before = self._root_snapshot_key()
                snapshot = _build_root_snapshot()
                # QIN-775：构建前后比对「根快照键」本身；严禁比对 change_seq，
                # enrich 每 1.5s 一次的 flush 会持续误判过期并触发无限重试。
                if key_before != self._root_snapshot_key():
                    snapshot = _build_root_snapshot()
                return snapshot
            finally:
                self._end_root_snapshot(key, event, owner, snapshot)

        cached = self._root_snapshot_cache.get(cache_key) if cache_key else None
        if cached is None:
            fingerprint, legacy_fingerprint, canonical, blocked_ids = _compute_snapshot()
        else:
            if len(cached) == 4:
                fingerprint, legacy_fingerprint, canonical, blocked_ids = cached
            else:
                fingerprint, legacy_fingerprint, canonical = cached
                blocked_ids = set()

        # 命中缓存时若校验即将报 403，先绕过缓存重新核实一次，防止瞬时抖动写入的
        # 脏快照持续锁死同进程 retry 或后续 reindex。
        if cached is not None and (
            (job_ids & blocked_ids)
            or job["_fingerprint"] not in {fingerprint, legacy_fingerprint}
        ):
            if cache_key:
                self._root_snapshot_cache.pop(cache_key, None)
            fingerprint, legacy_fingerprint, canonical, blocked_ids = _compute_snapshot()

        if job_ids & blocked_ids:
            _error(403, "INDEX_ROOTS_CHANGED", "允许根或来源配置已移除或正在清除")
        if job["_fingerprint"] not in {fingerprint, legacy_fingerprint}:
            _error(403, "INDEX_ROOTS_CHANGED", "允许根或来源配置已改变")
        return canonical

    def cancel_roots(self, root_ids, paths=()):
        """QIN-598：移出、注销来源或清除索引时立即取消相关在途索引任务。"""
        target_ids = {str(item).strip() for item in (root_ids or []) if str(item).strip()}
        target_keys = set()
        for raw_path in paths or ():
            if not raw_path:
                continue
            try:
                target_keys.add(storage.directory_path_key(str(raw_path)))
            except Exception:
                pass
        if not target_ids and not target_keys:
            return []

        def _path_matches_target(raw_path: str) -> bool:
            if not raw_path or not target_keys:
                return False
            try:
                cand_key = storage.directory_path_key(str(raw_path))
            except Exception:
                return False
            for tkey in target_keys:
                if cand_key == tkey:
                    return True
                prefix = tkey.rstrip("\\/")
                sep = "\\" if "\\" in tkey else "/"
                if cand_key.startswith((prefix + sep) if prefix else sep):
                    return True
            return False

        cancelled_ids = []
        with self.condition:
            def _collect_matched(raw_data):
                matched_list = []
                for jid, job_item in raw_data.get("jobs", {}).items():
                    if not isinstance(job_item, dict) or job_item.get("status") in TERMINAL:
                        continue
                    req = job_item.get("_request") or {}
                    req_roots = {str(x) for x in req.get("roots") or [] if x}
                    scopes = req.get("scopes") or []
                    scope_ids = {
                        str(scope.get(key) or "")
                        for scope in scopes
                        if isinstance(scope, dict)
                        for key in ("root_id", "storage_root_id")
                        if scope.get(key)
                    }
                    scope_paths = [
                        str(scope.get("scan_path") or "")
                        for scope in scopes
                        if isinstance(scope, dict) and scope.get("scan_path")
                    ]
                    matched = bool((req_roots | scope_ids) & target_ids) or bool(
                        req.get("legacy_identity_scan_complete")
                    ) or any(_path_matches_target(p) for p in scope_paths)
                    if matched:
                        matched_list.append(jid)
                return matched_list

            raw = self.store.read()
            matched_ids = _collect_matched(raw)
            if matched_ids:
                # QIN-813：若匹配任务正处于增量批提交临界区，先等待检查点落盘再回读写入取消态。
                self._wait_inflight_batch_commits_locked(matched_ids)
                raw = self.store.read()
                matched_ids = _collect_matched(raw)
            for job_id in matched_ids:
                job = raw.get("jobs", {}).get(job_id)
                if not isinstance(job, dict) or job.get("status") in TERMINAL:
                    continue
                job["status"] = "cancelled"
                job["phase"] = "cancelled"
                job["error_code"] = "INDEX_ROOT_REMOVED"
                job["version"] = int(job.get("version", 1)) + 1
                job["updated_at"] = storage.now_iso()
                cancelled_ids.append(job_id)
            if cancelled_ids:
                self.store.write(raw)
            self._root_snapshot_cache.clear()
            self.condition.notify_all()
        invalidate_root_facets_cache()
        return cancelled_ids

    def _job(self, job_id, auth):
        job = self.store.read()["jobs"].get(job_id)
        if not job or not _job_visible_to(job, _actor(auth)):
            _error(404, "WORKSPACE_JOB_NOT_FOUND", "工作区任务不存在")
        return self._committed_truth(job)

    def _receipt_from_registry(self, job):
        """按任务记录的工作区落点读取业务收据；不重新核验，避免失败读被门禁误伤。"""
        from gw.asset_registry import repository as repo

        stored = workspace_context.context_from_job(job)
        token = (
            workspace_context.set_execution_context(stored) if stored is not None else None
        )
        try:
            receipts = repo.read_registry_section("index_job_receipts", {})
            if not isinstance(receipts, dict):
                return None
            return receipts.get(f"{job['job_id']}:{job['attempt']}")
        finally:
            if token is not None:
                workspace_context.reset_execution_context(token)

    def _committed_truth(self, job):
        """业务提交收据高于任务快照；写状态失败也绝不开放取消或重试。"""
        receipt = self._receipt_from_registry(job)
        # QIN-652：快扫收据只代表「基础条目已入库」，富化仍在后台运行。若按
        # 既有口径把它投影成 succeeded，下一次 _checkpoint 会抛 _Stopped 打断
        # 富化，pause/cancel 也会被终态拒绝；只有终态收据才沿用既有投影。
        if (
            receipt is not None
            and job["status"] not in ("succeeded", "cancelled")
            and not (isinstance(receipt, dict) and receipt.get("enrich_pending"))
        ):
            self._mark_job_succeeded(job, result=receipt)
            # QIN-781 R1（B4）：进度落盘失败时 job.enrich 可能停在初始摘要；
            # 终态收据已带最终 enrich 摘要，投影成功时一并回填，避免冷读不一致。
            projected_enrich = receipt.get("enrich") if isinstance(receipt, dict) else None
            if isinstance(projected_enrich, dict):
                job["enrich"] = dict(projected_enrich)
            job["version"] += 1
            # 状态盘仍故障时按已持久化收据投影成功；动作判断使用同一投影。
            with suppress(OSError):
                self._save(job)
        return job

    def _save(self, job):
        job["updated_at"] = storage.now_iso()
        self.store.mutate(lambda raw: raw["jobs"].__setitem__(job["job_id"], job))

    def _save_progress(self, job):
        """过程进度落盘：原子替换但省略高频 os.fsync，减少扫描/富化阻塞（QIN-735）。"""
        if "_save" in getattr(self, "__dict__", {}) or not hasattr(self, "store"):
            self._save(job)
            return
        job["updated_at"] = storage.now_iso()
        self.store.mutate(
            lambda raw: raw["jobs"].__setitem__(job["job_id"], job),
            durable=False,
        )

    @staticmethod
    def public(job):
        public = {k: v for k, v in job.items() if not k.startswith("_")}
        status = str(job.get("status") or "unknown")
        error_code = str(job.get("error_code") or "")
        if status == "succeeded":
            projection = {
                "data_status": "ok",
                "data_gaps": [],
                "next_action": "review_result",
                "result_unknown": False,
            }
        elif status in {"queued", "running"}:
            projection = {
                "data_status": "degraded",
                "data_gaps": ["INDEX_PENDING"],
                "next_action": "poll_job",
                "result_unknown": False,
            }
        elif status == "paused":
            projection = {
                "data_status": "degraded",
                "data_gaps": ["INDEX_PAUSED"],
                "next_action": "resume_index",
                "result_unknown": False,
            }
        elif status == "failed":
            projection = {
                "data_status": "degraded",
                "data_gaps": [error_code or "INDEX_EXECUTION_FAILED"],
                "next_action": "retry_index",
                "result_unknown": False,
            }
        elif status == "cancelled":
            projection = {
                "data_status": "degraded",
                "data_gaps": [error_code or "INDEX_CANCELLED"],
                "next_action": "retry_index",
                "result_unknown": False,
            }
        elif status == "interrupted":
            projection = {
                "data_status": "degraded",
                "data_gaps": [error_code or "INDEX_PROCESS_INTERRUPTED"],
                "next_action": "reconcile_index_job",
                "result_unknown": True,
            }
        else:
            projection = {
                "data_status": "degraded",
                "data_gaps": ["INDEX_STATUS_UNKNOWN"],
                "next_action": "reconcile_index_job",
                "result_unknown": True,
            }
        public.update(projection)
        public["has_error"] = bool(job.get("error_code"))
        public["progress"] = {
            "scanned": job["scanned"],
            "error_count": job["error_count"],
            "phase": job.get("phase")
            or {
                "queued": "queued",
                "running": "scanning",
                "succeeded": "completed",
                "failed": "failed",
                "cancelled": "cancelled",
                "interrupted": "interrupted",
            }.get(status, status),
        }
        return public

    def _retry_eligibility(self, job) -> tuple[bool, str | None, str | None]:
        """QIN-723 / QIN-781：状态由索引任务判定，额度统一走 ``evaluate_retry_quota``。

        以任务内 max_attempts 快照为准（旧任务默认 5）；服务重启/人工取消/富化中断
        不消耗连续失败次数；仅同因连续失败达上限时返回 INDEX_RETRY_EXHAUSTED。
        """
        status = str(job.get("status") or "")
        if status not in ACTIONS["retry"]:
            return False, "当前状态或权限不允许此操作", "INDEX_ACTION_CONFLICT"
        return evaluate_retry_quota(job, exhausted_code="INDEX_RETRY_EXHAUSTED")

    def _mark_job_failed(self, job, *, error_code: str, phase: str = "failed", **extra):
        """QIN-723：统一失败状态迁移助手，维护同因连续失败计数。"""
        code = str(error_code or "INDEX_EXECUTION_FAILED")
        prev_code = job.get("last_failure_code")
        prev_count = int(job.get("consecutive_failures") or 0)
        if prev_code == code:
            consecutive = prev_count + 1
        else:
            consecutive = 1
        job.update(
            status="failed",
            phase=phase,
            error_code=code,
            consecutive_failures=consecutive,
            last_failure_code=code,
            **extra,
        )

    def _mark_job_succeeded(self, job, *, phase: str = "completed", **extra):
        """QIN-723：统一成功状态迁移助手，清零连续失败计数与扫描断点。"""
        job.update(
            status="succeeded",
            phase=phase,
            error_code=None,
            consecutive_failures=0,
            last_failure_code=None,
            **extra,
        )
        job.pop("_scan_checkpoint", None)

    def detail(self, job_id, auth):
        with self.lock:
            job = self._job(job_id, auth)
            writable = auth.role in EDIT_ROLES
            retry_ok, retry_reason, _ = self._retry_eligibility(job)
            actions = {
                a: writable
                and job["status"] in states
                and (a != "retry" or retry_ok)
                for a, states in ACTIONS.items()
            }
            action_reasons = {}
            for a, ok in actions.items():
                if not ok:
                    if a == "retry" and writable and retry_reason:
                        action_reasons[a] = retry_reason
                    else:
                        action_reasons[a] = "当前状态或权限不允许此操作"
            view = self.public(job)
            used, limit = _retry_failure_usage(job)
            return {
                "job": view,
                "actions": actions,
                "action_reasons": action_reasons,
                # QIN-781：attempt 含中断续跑，不等于失败额度；用独立字段给前端/巡检。
                # attempts_remaining 与 evaluate_retry_quota 同源（旧任务回退 attempt 口径）。
                "retry_eligible": bool(retry_ok),
                "attempts_remaining": max(0, limit - used),
                "data_status": view["data_status"],
                "data_gaps": view["data_gaps"],
                "next_action": view["next_action"],
                "result_unknown": view["result_unknown"],
            }

    def listing(self, auth):
        with self.lock:
            actor = _actor(auth)
            jobs = [
                self.public(self._committed_truth(j))
                for j in self.store.read()["jobs"].values()
                if _job_visible_to(j, actor)
            ]
            return sorted(jobs, key=lambda j: j["created_at"], reverse=True)[:100]

    def _settle_resource_folder_registration(self, operation_id: str, *, committed: bool = False):
        """按登记归属收尾；无收据时只撤回仍未被其他任务使用的新增。"""
        from gw.asset_registry import repository as repo
        from gw.settings.service import (
            default_storage_allowed_roots_service,
            default_storage_settings_service,
        )

        with self.condition:
            raw = self.store.read()
            operation = (raw.get("registration_ops") or {}).get(operation_id)
            if not isinstance(operation, dict):
                return
            receipt_id = f"{operation.get('job_id')}:{operation.get('attempt', 1)}"
            receipt = repo.resource_folder_registration_receipt(
                repo.readonly_registry_snapshot(), receipt_id
            )
            committed = committed or bool(
                receipt and receipt.get("operation_id") == operation_id
            )
            source_id = str(operation.get("source_id") or "")
            root_id = str(operation.get("root_id") or "")
            path = str(operation.get("path") or "")
            root_path = str(operation.get("root_path") or path)
            source_used = False
            root_used = False
            if committed:
                if source_id:
                    default_storage_settings_service.finish_resource_folder_registration(
                        source_id, path, operation_id, rollback=False
                    )
                if root_id:
                    default_storage_allowed_roots_service.finish_resource_folder_registration(
                        root_id, root_path, operation_id, rollback=False
                    )
            else:
                registry = repo.state().read()
                assets = registry.get("assets", {})
                jobs = raw.get("jobs", {})
                source_used = any(
                    str(asset.get("storage_root_id") or "") == source_id
                    for asset in assets.values()
                    if isinstance(asset, dict)
                )
                root_used = any(
                    str(asset.get("root_id") or "") == root_id
                    for asset in assets.values()
                    if isinstance(asset, dict)
                )
                for other_id, job in jobs.items():
                    if other_id == operation.get("job_id") or not isinstance(job, dict):
                        continue
                    request = job.get("_request") or {}
                    scopes = request.get("scopes") or []
                    ids = {str(item) for item in request.get("roots") or [] if item}
                    for scope in scopes:
                        if isinstance(scope, dict):
                            ids.update(
                                str(scope.get(key))
                                for key in ("root_id", "storage_root_id")
                                if scope.get(key)
                            )
                    source_used = source_used or source_id in ids
                    root_used = root_used or root_id in ids
                settings = default_storage_settings_service._state.read()
                root_key = storage.directory_path_key(root_path) if root_path else ""
                separator = "\\" if "\\" in root_key else "/"
                prefix = root_key.rstrip("\\/") + separator if root_key else ""
                for entry in settings.get("extra_local_entries") or []:
                    if not isinstance(entry, dict) or str(entry.get("id") or "") == source_id:
                        continue
                    entry_path = str(entry.get("path") or "")
                    try:
                        entry_key = storage.directory_path_key(entry_path)
                    except CleanroomException:
                        continue
                    if root_key and (entry_key == root_key or entry_key.startswith(prefix)):
                        root_used = True
                for other_id, other in (raw.get("registration_ops") or {}).items():
                    if other_id != operation_id and isinstance(other, dict):
                        if other.get("path_key") == operation.get("path_key"):
                            source_used = root_used = True
                root_state = default_storage_allowed_roots_service._state.read()
                if any(
                    str(record.get("id") or "") == root_id
                    and storage.directory_path_key(str(record.get("path") or ""))
                    == storage.directory_path_key(root_path)
                    and bool(record.get("aliases"))
                    for record in root_state.get("roots", [])
                ):
                    root_used = True
                if source_used:
                    # 活跃任务可能只引用来源 ID，尚未产生带 root_id 的资产记录。
                    # 保留本次新建的允许根，避免来源仍在但扫描根被误撤回。
                    root_used = True

                if operation.get("created_source") and source_id:
                    default_storage_settings_service.finish_resource_folder_registration(
                        source_id, path, operation_id, rollback=not source_used
                    )
                if operation.get("created_root") and root_id:
                    default_storage_allowed_roots_service.finish_resource_folder_registration(
                        root_id, root_path, operation_id, rollback=not root_used
                    )

            def finish(raw_state):
                registrations = raw_state.setdefault("registration_ops", {})
                registrations.pop(operation_id, None)
                job = raw_state.get("jobs", {}).get(str(operation.get("job_id") or ""))
                if isinstance(job, dict) and isinstance(job.get("_resource_folder_registration"), dict):
                    rolled_back_any = (
                        (bool(operation.get("created_source")) and not source_used)
                        or (bool(operation.get("created_root")) and not root_used)
                    )
                    job["_resource_folder_registration"]["settled"] = (
                        "committed" if committed else "rolled_back" if rolled_back_any else "preserved"
                    )

            self.store.mutate(finish)

    def submit(self, kind, payload, auth, key, *, registration=None, _registration_context=None):
        # QIN-627 L5：写窗口关闭后不再接受新的后台索引任务。
        from gw.core.write_window import guard_write

        guard_write()
        if not isinstance(key, str) or not 1 <= len(key) <= 160:
            _error(
                400,
                "INDEX_IDEMPOTENCY_KEY_REQUIRED",
                "后台索引需要不超过160字符的幂等键",
            )
        actor = _actor(auth)
        _admission(actor)
        # QIN-628：真实索引任务提交时必须解析当前工作区/租约与执行端映射；
        # 失败即拒绝入队，不留下任务与半注册。
        execution_context = default_workspace_service.build_execution_context()
        if registration is not None:
            from gw.settings.models import StorageAllowedRootRequest
            from gw.settings.service import (
                default_storage_allowed_roots_service,
                default_storage_settings_service,
            )

            source_id = str(registration.get("id") or "").strip()
            source_name = str(registration.get("name") or "").strip()
            raw_path = registration.get("path")
            authorize_root = registration.get("authorize_root") is True
            expected_version = registration.get("expected_version")
            if not re.fullmatch(r"[A-Za-z0-9][A-Za-z0-9._-]{0,127}", source_id):
                _error(400, "INVALID_REQUEST", "素材来源标识无效")
            if not source_name or len(source_name) > 32:
                _error(400, "INVALID_REQUEST", "素材来源名称必须为 1 到 32 个字符")
            if type(expected_version) is not int or expected_version < 1:
                _error(400, "EXPECTED_VERSION_REQUIRED", "登记素材来源必须携带存储设置版本")
            rejection = storage.describe_resource_folder_rejection(raw_path)
            if rejection:
                _error(403, "RESOURCE_FOLDER_NOT_PERMITTED", rejection)
            normalized_path = storage.normalize_directory_path(raw_path)
            availability = storage.probe_mount(normalized_path)
            if not availability["available"]:
                _error(
                    503,
                    "RESOURCE_FOLDER_BACKEND_UNAVAILABLE",
                    "当前文件夹后端不可访问，需授权（共享）给后端",
                )
            try:
                normalized_path = str(Path(normalized_path).resolve(strict=True))
            except (OSError, RuntimeError, ValueError):
                _error(
                    503,
                    "RESOURCE_FOLDER_BACKEND_UNAVAILABLE",
                    "当前文件夹后端不可访问，需授权（共享）给后端",
                )
            path_key = storage.directory_path_key(normalized_path)
            owner = _owner(actor)
            key_digest = _digest([owner, key])
            op_id = _digest(["resource-folder-registration", owner, key])

            with self.condition:
                current = self.store.read()
                previous_id = current["keys"].get(key_digest)
                if previous_id:
                    previous = current["jobs"].get(previous_id)
                    previous_registration = (previous or {}).get("_resource_folder_registration") or {}
                    if not previous or previous_registration.get("path_key") != path_key:
                        _error(409, "INDEX_IDEMPOTENCY_CONFLICT", "幂等键已用于不同索引请求")
                    return self._accepted(self._committed_truth(previous))
                for active in current["jobs"].values():
                    active_registration = active.get("_resource_folder_registration") or {}
                    if (
                        active.get("_owner") == owner
                        and active.get("status") not in TERMINAL
                        and active_registration.get("path_key") == path_key
                    ):
                        current["keys"][key_digest] = active["job_id"]
                        self.store.write(current)
                        accepted = self._accepted(active)
                        accepted["registered_root"] = {
                            "id": active_registration.get("source_id"),
                            "name": active_registration.get("source_name"),
                        }
                        return accepted
                if (
                    len(current["jobs"]) >= MAX_JOBS
                    or sum(job["status"] not in TERMINAL for job in current["jobs"].values()) >= MAX_ACTIVE
                ):
                    _error(429, "INDEX_QUEUE_FULL", "索引任务容量已满")

                settings_snapshot = default_storage_settings_service.get_snapshot()
                existing_source = next(
                    (
                        item for item in settings_snapshot.local_libraries
                        if item.get("path")
                        and storage.directory_path_key(str(item["path"])) == path_key
                    ),
                    None,
                )
                if existing_source:
                    source_id = str(existing_source["id"])
                    source_name = str(existing_source.get("name") or source_name)
                    normalized_path = str(existing_source.get("path") or normalized_path)
                    path_key = storage.directory_path_key(normalized_path)
                else:
                    conflicting_id = next(
                        (item for item in settings_snapshot.local_libraries if str(item.get("id")) == source_id),
                        None,
                    )
                    if conflicting_id:
                        _error(409, "ASSET_ROOT_ID_CONFLICT", "素材来源标识已用于其他目录")

                created_root = False
                try:
                    root, prefix = storage.resolve_asset_registration_root(normalized_path)
                except CleanroomException as exc:
                    if exc.code not in {"PATH_OUTSIDE_ALLOWED_ROOTS", "LOCAL_FILE_ACCESS_NOT_ADMITTED"} or not authorize_root:
                        raise
                    if str(actor.get("role") or "").lower() != "admin":
                        _error(403, "FORBIDDEN", "仅管理员可授权新的资源文件夹根")
                    if existing_source is None and expected_version != settings_snapshot.revision:
                        _error(409, "VERSION_CONFLICT", "存储设置版本已改变，请重试")
                    if _restore_matching_removed_root(normalized_path):
                        root, prefix = storage.resolve_asset_registration_root(normalized_path)
                        settings_snapshot = default_storage_settings_service.get_snapshot()
                        existing_source = next(
                            (
                                item for item in settings_snapshot.local_libraries
                                if item.get("path")
                                and storage.directory_path_key(str(item["path"])) == path_key
                            ),
                            None,
                        )
                        if existing_source:
                            source_id = str(existing_source["id"])
                            source_name = str(existing_source.get("name") or source_name)
                            normalized_path = str(existing_source.get("path") or normalized_path)
                            path_key = storage.directory_path_key(normalized_path)
                        else:
                            expected_version = settings_snapshot.revision
                            if any(str(item.get("id")) == source_id for item in settings_snapshot.local_libraries):
                                _error(409, "ASSET_ROOT_ID_CONFLICT", "素材来源标识已用于其他目录")
                    else:
                        created_root = True
                        planned_root_id = storage.root_identity_id(Path(normalized_path))
                        planned_job_id = f"job_index_{int(current['sequence']) + 1:08d}"
                        operation = {
                            "operation_id": op_id,
                            "job_id": planned_job_id,
                            "attempt": 1,
                            "owner": owner,
                            "source_id": source_id,
                            "source_name": source_name,
                            "path": normalized_path,
                            "root_path": normalized_path,
                            "path_key": path_key,
                            "root_id": planned_root_id,
                            "created_root": True,
                            "created_source": existing_source is None,
                            "phase": "prepared",
                        }
                        self.store.mutate(
                            lambda state: state.setdefault("registration_ops", {}).__setitem__(op_id, operation)
                        )
                        try:
                            root_snapshot = default_storage_allowed_roots_service.get_snapshot()
                            default_storage_allowed_roots_service.add_root(
                                StorageAllowedRootRequest(path=normalized_path, expected_version=root_snapshot.revision),
                                registration_operation_id=op_id,
                            )
                            root, prefix = storage.resolve_asset_registration_root(normalized_path)
                        except Exception:
                            self._settle_resource_folder_registration(op_id)
                            raise

                if not created_root:
                    planned_root_id = storage.root_identity_id(root)
                    planned_job_id = f"job_index_{int(current['sequence']) + 1:08d}"
                    operation = {
                        "operation_id": op_id,
                        "job_id": planned_job_id,
                        "attempt": 1,
                        "owner": owner,
                        "source_id": source_id,
                        "source_name": source_name,
                        "path": normalized_path,
                        "root_path": str(root),
                        "path_key": path_key,
                        "root_id": planned_root_id,
                        "created_root": False,
                        "created_source": existing_source is None,
                        "phase": "prepared",
                    }
                    self.store.mutate(
                        lambda state: state.setdefault("registration_ops", {}).__setitem__(op_id, operation)
                    )

                registered_path = str(root.joinpath(*prefix.split("/"))) if prefix else str(root)
                if existing_source is None:
                    if expected_version != settings_snapshot.revision:
                        self._settle_resource_folder_registration(op_id)
                        _error(409, "VERSION_CONFLICT", "存储设置版本已改变，请重试")
                    try:
                        updated_settings = default_storage_settings_service.register_resource_folder_entry(
                            {"id": source_id, "kind": source_id, "name": source_name, "path": registered_path},
                            source_name,
                            expected_version,
                            op_id,
                        )
                        registered_path = str(next(
                            (item.get("path") for item in updated_settings.local_libraries if str(item.get("id")) == source_id),
                            registered_path,
                        ))
                    except Exception:
                        self._settle_resource_folder_registration(op_id)
                        raise
                operation["path"] = registered_path
                operation["root_path"] = str(root)
                operation["path_key"] = storage.directory_path_key(registered_path)
                operation["root_id"] = storage.root_identity_id(root)
                operation["source_id"] = source_id
                operation["source_name"] = source_name
                operation["created_source"] = existing_source is None
                operation["phase"] = "registered"
                self.store.mutate(
                    lambda state: state.setdefault("registration_ops", {}).__setitem__(op_id, operation)
                )
                job_payload = {key: value for key, value in payload.items() if key != "register_root"}
                job_payload["roots"] = [source_id]
                context = {
                    "operation_id": op_id,
                    "owner": owner,
                    "source_id": source_id,
                    "source_name": source_name,
                    "path": registered_path,
                    "root_path": str(root),
                    "path_key": storage.directory_path_key(registered_path),
                    "root_id": storage.root_identity_id(root),
                    "created_source": existing_source is None,
                    "created_root": bool(operation.get("created_root")),
                    "authorize_root": authorize_root,
                }
                try:
                    accepted = self.submit(
                        kind, job_payload, auth, key, _registration_context=context
                    )
                except Exception:
                    self._settle_resource_folder_registration(op_id)
                    raise
                if accepted.get("job", {}).get("status") == "failed":
                    self._settle_resource_folder_registration(op_id)
                accepted["registered_root"] = {
                    "id": source_id,
                    "name": source_name,
                }
                return accepted

        canonical, aliases = _roots()
        selected = payload.get("roots")
        if selected is not None and (
            not isinstance(selected, list)
            or not selected
            or len(selected) > 64
            or any(not isinstance(x, str) or x not in aliases for x in selected)
        ):
            _error(400, "INDEX_ROOT_INVALID", "来源必须为已准入的根标识")
        invalid_aliases = [
            aliases[source_id]
            for source_id in (selected or aliases.keys())
            if source_id in aliases
            and aliases[source_id].get("availability") == "invalid"
            and not (
                selected is None
                and _is_builtin_invalid_local_alias(source_id, aliases[source_id])
            )
        ]
        if invalid_aliases:
            invalid = invalid_aliases[0]
            _error(
                409,
                str(invalid.get("availability_reason") or "MOUNT_INVALID"),
                str(invalid.get("availability_message") or "索引来源路径无效"),
            )
        selected_aliases = (
            [
                alias
                for alias in aliases.values()
                if alias["storage_root_id"] == alias["root_id"]
                and alias.get("availability") not in {"invalid", "removed"}
            ]
            if selected is None
            else [
                aliases[source_id]
                for source_id in selected
                if aliases[source_id].get("availability") != "removed"
            ]
        )
        if not selected_aliases:
            _error(503, "INDEX_SOURCE_NOT_AVAILABLE", "没有可用的已登记索引来源", unavailable=True)
        scopes = [
            {
                "root_id": alias["root_id"],
                "prefix": alias["prefix"],
                "storage_root_id": alias["storage_root_id"],
                **(
                    {"scan_path": str(alias["scan_path"])}
                    if alias.get("scan_path") is not None
                    else {}
                ),
            }
            for alias in selected_aliases
        ]
        # 同一来源可能通过多个别名被重复选中，合并完全相同的扫描范围。
        scopes = list(
            {
                (scope["root_id"], scope["prefix"], scope["storage_root_id"]): scope
                for scope in scopes
            }.values()
        )
        root_ids = sorted({scope["root_id"] for scope in scopes})
        max_files = payload.get("max_files", MAX_FILES)
        if type(max_files) is not int or not 1 <= max_files <= MAX_FILES:
            _error(400, "INDEX_LIMIT_INVALID", "扫描文件数上限无效")
        hash_files = payload.get("hash_files", False)
        if not isinstance(hash_files, bool):
            _error(400, "INDEX_HASH_INVALID", "hash_files必须为布尔值")
        request = {
            "kind": kind,
            "roots": root_ids,
            "scopes": scopes,
            "legacy_identity_scan_complete": selected is None,
            "max_files": max_files,
            "hash_files": hash_files,
        }
        if kind == "asr_transcription":
            asset_ids = payload.get("asset_ids")
            if asset_ids is not None and (
                not isinstance(asset_ids, list)
                or not asset_ids
                or len(asset_ids) > 100
                or any(not isinstance(value, str) or not value.strip() for value in asset_ids)
            ):
                _error(400, "ASR_ASSET_IDS_INVALID", "asset_ids 必须是 1 到 100 个有效素材 ID")
            request["asset_ids"] = list(dict.fromkeys(asset_ids or []))
            request["engine"] = str(payload.get("engine") or "funasr")
            request["model"] = str(payload.get("model") or "paraformer-zh")
        if kind == "video_descriptions":
            asset_ids = payload.get("asset_ids", [])
            provider_id = payload.get("provider_id")
            model = payload.get("model")
            prompt = payload.get("prompt")
            trigger = payload.get("trigger", "manual")
            if (
                not isinstance(asset_ids, list)
                or len(asset_ids) > MAX_FILES
                or any(not isinstance(value, str) or not value.strip() for value in asset_ids)
            ):
                _error(400, "INVALID_REQUEST", "VLM 资产范围无效")
            if not isinstance(provider_id, str) or not provider_id.strip() or len(provider_id) > 128:
                _error(400, "INVALID_REQUEST", "VLM 平台无效")
            if not isinstance(model, str) or not model.strip() or len(model) > 256:
                _error(400, "INVALID_REQUEST", "VLM 模型无效")
            if not isinstance(prompt, str) or len(prompt) > 4000:
                _error(400, "INVALID_REQUEST", "VLM 提示词长度无效")
            if trigger not in {"manual", "auto"}:
                _error(400, "INVALID_REQUEST", "VLM 任务触发来源无效")
            request.update(
                asset_ids=list(dict.fromkeys(value.strip() for value in asset_ids)),
                provider_id=provider_id.strip(),
                model=model.strip(),
                prompt=prompt,
                trigger=trigger,
            )
        if kind == "content_labels":
            if selected is None:
                _error(400, "INDEX_ROOT_INVALID", "内容标签任务必须显式指定来源根")
            asset_ids = payload.get("asset_ids")
            if asset_ids is None:
                asset_ids = []
            provider_id = payload.get("provider_id")
            model = payload.get("model")
            prompt = payload.get("prompt")
            trigger = payload.get("trigger", "manual")
            min_interval_ms = payload.get("min_interval_ms")
            if (
                not isinstance(asset_ids, list)
                or len(asset_ids) > CONTENT_LABEL_MAX_ASSETS
                or any(not isinstance(value, str) or not value.strip() for value in asset_ids)
            ):
                _error(400, "INVALID_REQUEST", "内容标签资产范围无效")
            if not isinstance(provider_id, str) or not provider_id.strip() or len(provider_id) > 128:
                _error(400, "INVALID_REQUEST", "VLM 平台无效")
            if not isinstance(model, str) or not model.strip() or len(model) > 256:
                _error(400, "INVALID_REQUEST", "VLM 模型无效")
            if not isinstance(prompt, str) or len(prompt) > 4000:
                _error(400, "INVALID_REQUEST", "VLM 提示词长度无效")
            if not isinstance(trigger, str) or trigger not in {"manual", "auto"}:
                _error(400, "INVALID_REQUEST", "VLM 任务触发来源无效")
            if min_interval_ms is None:
                min_interval_ms = _configured_content_label_interval()
            if (
                type(min_interval_ms) is not int
                or not 0 <= min_interval_ms <= CONTENT_LABEL_MIN_INTERVAL_MAX_MS
            ):
                _error(400, "INVALID_REQUEST", "内容标签限速间隔无效")
            if len(root_ids) > CONTENT_LABEL_MAX_ROOTS:
                _error(400, "INDEX_ROOT_INVALID", "内容标签来源根数量超出上限")
            request.update(
                asset_ids=list(dict.fromkeys(value.strip() for value in asset_ids)),
                provider_id=provider_id.strip(),
                model=model.strip(),
                prompt=prompt,
                trigger=trigger,
                min_interval_ms=min_interval_ms,
            )
        fingerprint = _root_configuration_fingerprint(aliases)
        request_digest = _digest([request, fingerprint])
        key_digest = _digest([_owner(actor), key])
        with self.condition:
            raw = self.store.read()
            previous = raw["keys"].get(key_digest)
            if previous:
                job = self._committed_truth(raw["jobs"][previous])
                if job["_request_digest"] != request_digest:
                    _error(
                        409, "INDEX_IDEMPOTENCY_CONFLICT", "幂等键已用于不同索引请求"
                    )
                return self._accepted(job)
            # QIN-735 AC1：同 owner + 同 request_digest 已有在途非注册 reindex 时直接复用，
            # 防止携带新幂等键重复提交同根任务互抢锁；不劫持首次资源目录注册任务。
            if kind == "reindex" and _registration_context is None:
                req_owner = _owner(actor)
                for active in raw["jobs"].values():
                    if (
                        isinstance(active, dict)
                        and active.get("_resource_folder_registration") is None
                        and active.get("_owner") == req_owner
                        and active.get("_request_digest") == request_digest
                        and active.get("status") not in TERMINAL
                    ):
                        return self._accepted(self._committed_truth(active))
            if (
                len(raw["jobs"]) >= MAX_JOBS
                or sum(j["status"] not in TERMINAL for j in raw["jobs"].values())
                >= MAX_ACTIVE
            ):
                _error(429, "INDEX_QUEUE_FULL", "索引任务容量已满")
            raw["sequence"] += 1
            job_id = f"job_index_{raw['sequence']:08d}"
            job = {
                "job_id": job_id,
                "job_type": (
                    "asset.index"
                    if kind == "reindex"
                    else "asset.shot_vectors"
                    if kind == "shot_vectors"
                    else "asset.asr_transcription"
                    if kind == "asr_transcription"
                    else "asset.video_descriptions"
                    if kind == "video_descriptions"
                    else "asset.content_labels"
                    if kind == "content_labels"
                    else "asset.index.sync"
                ),
                "name": (
                    "重建素材索引"
                    if kind == "reindex"
                    else "生成镜头视觉向量"
                    if kind == "shot_vectors"
                    else "转写视频台词"
                    if kind == "asr_transcription"
                    else "生成视频镜头描述与标签"
                    if kind == "video_descriptions"
                    else "批量生成内容级标签"
                    if kind == "content_labels"
                    else "同步索引差集"
                ),
                "status": "queued",
                "phase": "queued",
                "version": 1,
                "attempt": 1,
                "max_attempts": _configured_max_retry_failures(),
                "consecutive_failures": 0,
                "last_failure_code": None,
                "created_at": storage.now_iso(),
                "updated_at": storage.now_iso(),
                "scanned": 0,
                "error_count": 0,
                "result": None,
                "error_code": None,
                "_actor": actor,
                "_owner": _owner(actor),
                "_fingerprint": fingerprint,
                "_request": request,
                "_request_digest": request_digest,
                "workspace_id": execution_context["workspace_id"],
                "workspace_mode": execution_context["workspace_mode"],
                "data_namespace": execution_context["data_namespace"],
                "execution_machine_id": execution_context["execution_machine_id"],
                "result_root_label": execution_context["result_root_label"],
                "result_root": execution_context["result_root"],
                "logical_source_id": execution_context.get("logical_source_id"),
                "mapping_id": execution_context.get("mapping_id"),
                "client_instance_id": execution_context["client_instance_id"],
            }
            if _registration_context is not None:
                job["_resource_folder_registration"] = dict(_registration_context)
                raw.setdefault("registration_ops", {}).setdefault(
                    str(_registration_context["operation_id"]), {}
                ).update(job_id=job_id, attempt=job["attempt"], phase="accepted")
            raw["jobs"][job_id] = job
            raw["keys"][key_digest] = job_id
            self.store.write(raw)
            self._dispatch(job)
            if _registration_context is not None and job.get("status") == "failed":
                self._settle_resource_folder_registration(
                    str(_registration_context["operation_id"])
                )
            return self._accepted(job)

    def _dispatch(self, job):
        try:
            self.executor.submit(self._run, job["job_id"], job["attempt"])
        except RuntimeError:
            self._mark_job_failed(job, error_code="INDEX_EXECUTOR_UNAVAILABLE")
            job["version"] += 1
            self._save(job)

    def _accepted(self, job):
        view = self.public(job)
        return {
            "job_id": job["job_id"],
            "job": view,
            "poll_hint": {
                "url": "/api/asset-registry/workspace-jobs/" + job["job_id"],
                "interval_ms": 500,
            },
            "data_status": view["data_status"],
            "data_gaps": view["data_gaps"],
            "next_action": view["next_action"],
            "result_unknown": view["result_unknown"],
        }

    def _prepare_resource_folder_registration_retry(self, job, auth):
        """为已回滚的首次登记创建独立 attempt 所有权。"""
        from gw.settings.models import StorageAllowedRootRequest
        from gw.settings.service import (
            default_storage_allowed_roots_service,
            default_storage_settings_service,
        )

        registration = job.get("_resource_folder_registration") or {}
        raw_path = str(registration.get("path") or "")
        rejection = storage.describe_resource_folder_rejection(raw_path)
        if rejection:
            _error(403, "RESOURCE_FOLDER_NOT_PERMITTED", rejection)
        try:
            path = str(Path(storage.normalize_directory_path(raw_path)).resolve(strict=True))
        except (OSError, RuntimeError, ValueError):
            _error(503, "RESOURCE_FOLDER_BACKEND_UNAVAILABLE", "当前文件夹后端不可访问，需授权（共享）给后端")
        availability = storage.probe_mount(path)
        if not availability["available"]:
            _error(503, "RESOURCE_FOLDER_BACKEND_UNAVAILABLE", "当前文件夹后端不可访问，需授权（共享）给后端")

        owner = str(job.get("_owner") or "")
        source_id = str(registration.get("source_id") or "")
        source_name = str(registration.get("source_name") or "")
        path_key = storage.directory_path_key(path)
        settings_snapshot = default_storage_settings_service.get_snapshot()
        existing_source = next(
            (
                item for item in settings_snapshot.local_libraries
                if item.get("path")
                and storage.directory_path_key(str(item["path"])) == path_key
            ),
            None,
        )
        if existing_source:
            source_id = str(existing_source["id"])
            source_name = str(existing_source.get("name") or source_name)
            path = str(existing_source.get("path") or path)
            path_key = storage.directory_path_key(path)
        elif any(
            str(item.get("id") or "") == source_id
            for item in settings_snapshot.local_libraries
        ):
            _error(409, "ASSET_ROOT_ID_CONFLICT", "素材来源标识已用于其他目录")

        try:
            root, prefix = storage.resolve_asset_registration_root(path)
            created_root = False
        except CleanroomException as exc:
            if exc.code not in {"PATH_OUTSIDE_ALLOWED_ROOTS", "LOCAL_FILE_ACCESS_NOT_ADMITTED"} or not registration.get("authorize_root"):
                raise
            actor = _actor(auth)
            if str(actor.get("role") or "").lower() != "admin":
                _error(403, "FORBIDDEN", "仅管理员可授权新的资源文件夹根")
            if _restore_matching_removed_root(path):
                root, prefix = storage.resolve_asset_registration_root(path)
                created_root = False
                settings_snapshot = default_storage_settings_service.get_snapshot()
                existing_source = next(
                    (
                        item for item in settings_snapshot.local_libraries
                        if item.get("path")
                        and storage.directory_path_key(str(item["path"])) == path_key
                    ),
                    None,
                )
                if existing_source:
                    source_id = str(existing_source["id"])
                    source_name = str(existing_source.get("name") or source_name)
                    path = str(existing_source.get("path") or path)
                    path_key = storage.directory_path_key(path)
                elif any(
                    str(item.get("id") or "") == source_id
                    for item in settings_snapshot.local_libraries
                ):
                    _error(409, "ASSET_ROOT_ID_CONFLICT", "素材来源标识已用于其他目录")
            else:
                root = Path(path)
                prefix = ""
                created_root = True

        attempt = int(job.get("attempt") or 0) + 1
        previous_operation_id = str(registration.get("operation_id") or "")
        operation_id = _digest([previous_operation_id, "retry", attempt])
        operation = {
            "operation_id": operation_id,
            "job_id": str(job["job_id"]),
            "attempt": attempt,
            "owner": owner,
            "source_id": source_id,
            "source_name": source_name,
            "path": path,
            "root_path": str(root),
            "path_key": path_key,
            "root_id": storage.root_identity_id(root),
            "created_root": created_root,
            "created_source": existing_source is None,
            "phase": "prepared",
        }
        self.store.mutate(
            lambda state: state.setdefault("registration_ops", {}).__setitem__(operation_id, operation)
        )
        try:
            if created_root:
                root_snapshot = default_storage_allowed_roots_service.get_snapshot()
                default_storage_allowed_roots_service.add_root(
                    StorageAllowedRootRequest(path=path, expected_version=root_snapshot.revision),
                    registration_operation_id=operation_id,
                )
                root, prefix = storage.resolve_asset_registration_root(path)
            registered_path = str(root.joinpath(*prefix.split("/"))) if prefix else str(root)
            if existing_source is None:
                updated = default_storage_settings_service.register_resource_folder_entry(
                    {"id": source_id, "kind": source_id, "name": source_name, "path": registered_path},
                    source_name,
                    settings_snapshot.revision,
                    operation_id,
                )
                registered_path = str(next(
                    (
                        item.get("path") for item in updated.local_libraries
                        if str(item.get("id")) == source_id
                    ),
                    registered_path,
                ))
            operation.update(
                path=registered_path,
                root_path=str(root),
                path_key=storage.directory_path_key(registered_path),
                root_id=storage.root_identity_id(root),
                phase="registered",
            )
            self.store.mutate(
                lambda state: state.setdefault("registration_ops", {}).__setitem__(operation_id, operation)
            )
            return {
                "operation_id": operation_id,
                "owner": owner,
                "source_id": source_id,
                "source_name": source_name,
                "path": registered_path,
                "root_path": str(root),
                "path_key": storage.directory_path_key(registered_path),
                "root_id": storage.root_identity_id(root),
                "created_source": existing_source is None,
                "created_root": created_root,
                "authorize_root": bool(registration.get("authorize_root")),
            }
        except Exception:
            self._settle_resource_folder_registration(operation_id)
            raise

    def operate(self, job_id, action, payload, auth):
        if action not in ACTIONS:
            _error(400, "INVALID_ACTION", "不支持的任务操作")
        with self.condition:
            job = self._job(job_id, auth)
            expected = payload.get("expected_version")
            if type(expected) is not int or expected < 1:
                _error(
                    400, "EXPECTED_VERSION_REQUIRED", "任务操作必须携带expected_version"
                )
            if expected != job["version"]:
                _error(409, "VERSION_CONFLICT", "任务版本已改变，请重新读取")
            retry_registration = None
            if action == "retry":
                registration = job.get("_resource_folder_registration") or {}
                operation_id = str(registration.get("operation_id") or "")
                if operation_id and operation_id in (self.store.read().get("registration_ops") or {}):
                    self._settle_resource_folder_registration(operation_id)
                    job = self._job(job_id, auth)
                    registration = job.get("_resource_folder_registration") or {}
            if action == "retry":
                retry_ok, retry_reason, retry_code = self._retry_eligibility(job)
                if not retry_ok:
                    _error(
                        409,
                        retry_code or "INDEX_ACTION_CONFLICT",
                        retry_reason or "当前任务状态不允许此操作",
                    )
            elif job["status"] not in ACTIONS[action]:
                _error(409, "INDEX_ACTION_CONFLICT", "当前任务状态不允许此操作")
            if action == "retry":
                if (
                    sum(
                        j["status"] not in TERMINAL
                        for j in self.store.read()["jobs"].values()
                    )
                    >= MAX_ACTIVE
                ):
                    _error(429, "INDEX_QUEUE_FULL", "索引任务容量已满")
                if registration.get("settled") == "rolled_back":
                    retry_registration = self._prepare_resource_folder_registration_retry(job, auth)
                    job["_resource_folder_registration"] = retry_registration
                    job["_request"]["roots"] = [retry_registration["root_id"]]
                    for scope in job["_request"].get("scopes") or []:
                        if scope.get("storage_root_id") == registration.get("source_id"):
                            scope["storage_root_id"] = retry_registration["source_id"]
                        if scope.get("root_id") == registration.get("root_id"):
                            scope["root_id"] = retry_registration["root_id"]
                self._check(job, refresh_roots=True)
                prev_status = str(job.get("status") or "")
                prev_scanned = int(job.get("scanned") or 0)
                if (job.get("_request") or {}).get("kind") == "content_labels":
                    # QIN-726：内容级标签任务保留已完成断点，仅清空失败项重跑。
                    label_cp = dict(job.get("_content_label_checkpoint") or {})
                    completed_ids = [
                        str(value) for value in (label_cp.get("completed_ids") or [])
                    ]
                    label_cp["completed_ids"] = completed_ids
                    label_cp["failed_ids"] = {}
                    label_cp["cursor"] = 0
                    job["_content_label_checkpoint"] = label_cp
                    next_scanned = len(completed_ids)
                else:
                    prev_result = job.get("result") if isinstance(job.get("result"), dict) else None
                    cp = job.get("_scan_checkpoint")
                    cp = dict(cp) if isinstance(cp, dict) else {}
                    if prev_status == "failed":
                        # 失败重试强制重置 snapshot_committed 与错误计数，完整重扫与校验。
                        cp["snapshot_committed"] = False
                        next_scanned = prev_scanned if int(cp.get("committed_batches") or 0) > 0 else 0
                    else:
                        # 中断/取消续跑：保留已扫基数与前序收据/批次累计计数。
                        if (
                            prev_result is not None
                            and int(cp.get("committed_indexed") or 0) == 0
                            and int(cp.get("committed_updated") or 0) == 0
                            and (
                                int(prev_result.get("indexed") or 0) > 0
                                or int(prev_result.get("updated") or 0) > 0
                            )
                        ):
                            cp["committed_indexed"] = int(prev_result.get("indexed") or 0)
                            cp["committed_updated"] = int(prev_result.get("updated") or 0)
                        next_scanned = prev_scanned
                    if cp:
                        job["_scan_checkpoint"] = cp
                new_attempt = job["attempt"] + 1
                self._scan_check_verified_at.pop((job_id, job["attempt"]), None)
                job.update(
                    status="queued",
                    phase="queued",
                    attempt=new_attempt,
                    scanned=next_scanned,
                    error_count=0,
                    result=None,
                    error_code=None,
                )
            else:
                if action == "cancel":
                    # QIN-813：等待该任务在途增量批提交完成检查点落盘，再回读最新进度与 CAS 版本。
                    self._wait_inflight_batch_commits_locked([job_id])
                    job = self._job(job_id, auth)
                    if expected != job["version"]:
                        _error(409, "VERSION_CONFLICT", "任务版本已改变，请重新读取")
                    if job["status"] not in ACTIONS[action]:
                        _error(409, "INDEX_ACTION_CONFLICT", "当前任务状态不允许此操作")
                self._check(job)
                job["status"] = {
                    "pause": "paused",
                    "resume": "running",
                    "cancel": "cancelled",
                }[action]
                if action == "cancel":
                    job["phase"] = "cancelled"
            job["version"] += 1
            try:
                self._save(job)
            except Exception:
                if retry_registration and retry_registration.get("operation_id"):
                    with suppress(Exception):
                        self._settle_resource_folder_registration(
                            str(retry_registration["operation_id"])
                        )
                raise
            if action == "cancel":
                registration = job.get("_resource_folder_registration") or {}
                if registration.get("operation_id"):
                    self._settle_resource_folder_registration(
                        str(registration["operation_id"])
                    )
            self.condition.notify_all()
            if action == "retry":
                self._dispatch(job)
            return self.detail(job_id, auth)

    def _checkpoint(self, job_id, attempt, *, scan_hot_path: bool = False):
        """任务检查点：`_check`（可能重建整库根快照）一律在全局锁外执行。

        QIN-775：``_check`` 未命中根快照缓存时会做挂载探测与目录解析（整库级
        只读快照代价），绝不能在 ``self.condition`` 内执行。锁内只保留廉价的
        状态读取、attempt/终态校验与暂停等待，校验本身放到锁外。
        """
        while True:
            run_check = False
            verify_key = None
            verify_since = None
            with self.condition:
                job = self.store.read()["jobs"][job_id]
                if job["attempt"] != attempt or job["status"] in TERMINAL:
                    raise _Stopped()
                if scan_hot_path:
                    if (
                        self.closed
                        or _runtime_path_configuration() != self._runtime_path_configuration
                    ):
                        _error(409, "INDEX_PROCESS_INTERRUPTED", "任务执行环境已停止")
                    verify_key = (job_id, attempt)
                    verify_since = time.monotonic()
                    last_verified = self._scan_check_verified_at.get(verify_key)
                    if (
                        last_verified is None
                        or verify_since - last_verified >= SCAN_CHECK_CACHE_TTL_SECONDS
                    ):
                        run_check = True
                    else:
                        verify_key = None
                else:
                    run_check = True
                paused = job["status"] == "paused"
            if run_check:
                # 锁外校验：构建根快照期间不得占用全局条件锁。
                self._check(job)
                if verify_key is not None:
                    with self.condition:
                        self._scan_check_verified_at[verify_key] = verify_since
            if not paused:
                return job
            with self.condition:
                latest = self.store.read()["jobs"].get(job_id) or {}
                if latest.get("attempt") == attempt and latest.get("status") == "paused":
                    self.condition.wait(0.2)
                # 状态已变化则回到循环开头立即重新判定，不再空等一轮 0.2s。

    def _hot_checkpoint(self, job_id, attempt):
        """扫描热路径检查点：若测试覆写了实例级 _checkpoint，则只传 2 个位置参数。"""
        if "_checkpoint" in getattr(self, "__dict__", {}):
            return self._checkpoint(job_id, attempt)
        return self._checkpoint(job_id, attempt, scan_hot_path=True)

    def _reverify_workspace_context(self, job):
        """执行时刻重新核验映射，历史 verified 标记不作为放行依据。"""
        stored = workspace_context.context_from_job(job)
        if not stored:
            return None
        return default_workspace_service.build_execution_context(
            client_instance_id=stored.get("client_instance_id"),
            execution_machine_id=stored.get("execution_machine_id"),
            logical_source_id=stored.get("logical_source_id"),
        )

    def _run_shot_vector_rebuild(self, job_id, attempt, roots):
        """补跑指定允许根内可见视频镜头与静态图片的视觉向量，不扫描或重写资产注册表。"""
        from gw.asset_registry import repository as repo
        from gw.core.sqlite_vec_engine import SQLiteVecEngine

        requested_roots = {
            str(value)
            for value in (self._checkpoint(job_id, attempt).get("_request") or {}).get("roots") or []
        }
        allowed_roots = {str(root_id) for root_id in roots}
        root_ids = (requested_roots & allowed_roots) if requested_roots else allowed_roots
        snapshot = repo.readonly_registry_snapshot()
        tags_map = (
            snapshot.get("tags")
            if isinstance(snapshot, dict) and isinstance(snapshot.get("tags"), dict)
            else None
        )
        hidden_filter = repo.mounted_asset_hidden_filter()
        removed_root_ids = repo.removed_root_ids_for_search()
        video_assets = []
        image_assets = []
        for asset_id, asset in (snapshot.get("assets") or {}).items():
            if not isinstance(asset, dict) or str(asset.get("root_id") or "") not in root_ids:
                continue
            visible = repo.visible_asset_from_snapshot(
                snapshot,
                str(asset_id),
                hidden_filter=hidden_filter,
                removed_root_ids=removed_root_ids,
            )
            if visible is None:
                continue
            metadata = visible.get("metadata")
            segments = metadata.get("video_segments") if isinstance(metadata, dict) else None
            if isinstance(segments, list) and segments:
                video_assets.append(visible)
            elif repo.is_vectorizable_image_asset(visible):
                image_assets.append(visible)

        total_assets = len(video_assets) + len(image_assets)
        db_path = storage.data_root() / repo.ASSET_SEARCH_INDEX_FILENAME
        processed = shots = frames = images = failed = 0
        with SQLiteVecEngine(db_path) as engine:
            encoder = None
            if total_assets:
                from gw.asset_registry.embedder import (
                    DEFAULT_MODEL_ID,
                    LocalMultimodalEmbedder,
                )

                encoder = LocalMultimodalEmbedder(
                    DEFAULT_MODEL_ID,
                    data_root=storage.data_root(),
                    batch_size=(_current_index_concurrency() or {}).get(
                        "embedding_batch_size"
                    ),
                )
            try:
                for asset in video_assets:
                    self._checkpoint(job_id, attempt)
                    asset_id = str(asset.get("asset_id") or asset.get("id") or "")
                    try:
                        rows, _skipped = repo._asset_shot_rows(asset)
                        engine.replace_asset_shots(asset_id, rows)
                        result = repo.refresh_asset_shot_vectors(
                            engine,
                            asset,
                            embedder=encoder,
                            frame_decoder=_decode_shot_vector_frame,
                            checkpoint=lambda: self._checkpoint(job_id, attempt),
                        )
                        shots += result["shots"]
                        frames += result["frames"]
                        failed += result["failed"]
                    except Exception:
                        failed += 1
                    processed += 1
                    # QIN-775：检查点在锁外执行；锁内只回读最新记录后落盘。
                    self._checkpoint(job_id, attempt)
                    with self.condition:
                        job = self.store.read()["jobs"][job_id]
                        job.update(
                            phase="embedding",
                            scanned=processed,
                            progress={"phase": "embedding", "scanned": processed, "total": total_assets},
                            result={
                                "assets": processed,
                                "shots": shots,
                                "frames": frames,
                                "images": images,
                                "failed": failed,
                            },
                        )
                        job["version"] += 1
                        self._save(job)
                        self.condition.notify_all()

                image_chunk_size = 32
                for start in range(0, len(image_assets), image_chunk_size):
                    self._checkpoint(job_id, attempt)
                    chunk = image_assets[start : start + image_chunk_size]
                    try:
                        img_result = repo.refresh_asset_image_vectors(
                            engine,
                            chunk,
                            embedder=encoder,
                            checkpoint=lambda: self._checkpoint(job_id, attempt),
                            tags_map=tags_map,
                        )
                        images += int(img_result.get("images") or 0)
                        failed += int(img_result.get("failed") or 0)
                    except Exception:
                        failed += len(chunk)
                    processed += len(chunk)
                    self._checkpoint(job_id, attempt)
                    with self.condition:
                        job = self.store.read()["jobs"][job_id]
                        job.update(
                            phase="embedding",
                            scanned=processed,
                            progress={"phase": "embedding", "scanned": processed, "total": total_assets},
                            result={
                                "assets": processed,
                                "shots": shots,
                                "frames": frames,
                                "images": images,
                                "failed": failed,
                            },
                        )
                        job["version"] += 1
                        self._save(job)
                        self.condition.notify_all()
            finally:
                if encoder is not None:
                    closer = getattr(encoder, "close", None)
                    if callable(closer):
                        closer()
        return {
            "assets": processed,
            "shots": shots,
            "frames": frames,
            "images": images,
            "failed": failed,
        }

    def _run_asr_transcription(self, job_id, attempt, request):
        """沿用资产任务队列，对授权范围中的可见视频生成台词和 FTS 文档。"""
        from gw.asset_registry import repository as repo, transcript_index
        from gw.asset_registry import asr_transcription

        engine = str(request.get("engine") or "funasr")
        model = str(request.get("model") or "paraformer-zh")
        if not asr_transcription.model_status(engine, model).get("ready"):
            raise RuntimeError("ASR_MODEL_UNAVAILABLE")

        snapshot = repo.readonly_registry_snapshot()
        hidden_filter = repo.mounted_asset_hidden_filter()
        requested_roots = {str(item) for item in request.get("roots") or []}
        scopes = request.get("scopes") or []
        allowed_roots = {
            str(scope.get(key))
            for scope in scopes if isinstance(scope, dict)
            for key in ("root_id", "storage_root_id")
            if scope.get(key)
        }
        requested_assets = {str(item) for item in request.get("asset_ids") or []}
        assets = []
        for asset_id, raw_asset in (snapshot.get("assets") or {}).items():
            if not isinstance(raw_asset, dict):
                continue
            stable_id = str(raw_asset.get("asset_id") or asset_id)
            asset_roots = {
                str(raw_asset.get("root_id") or ""),
                str(raw_asset.get("storage_root_id") or ""),
            }
            if requested_assets and stable_id not in requested_assets:
                continue
            if not requested_assets and not (asset_roots & (requested_roots | allowed_roots)):
                continue
            if requested_assets and not (asset_roots & (requested_roots | allowed_roots)):
                continue
            visible = repo.visible_asset_from_snapshot(
                snapshot, stable_id, hidden_filter=hidden_filter
            )
            if visible is None or repo._asset_category(visible) != "video":
                continue
            assets.append(visible)

        result = {
            "assets": len(assets), "transcribed": 0, "skipped_no_audio": 0,
            "skipped_no_segments": 0, "failed": 0, "indexed_segments": 0,
        }
        for asset in assets:
            self._checkpoint(job_id, attempt)
            asset_id = str(asset.get("asset_id") or "")
            try:
                source = storage.resolve_request_path(
                    str(asset.get("display_path") or ""),
                    root_id=str(asset.get("root_id") or asset.get("storage_root_id") or "") or None,
                )
                recognized = asr_transcription.transcribe_video(
                    source, engine=engine, model=model
                )
                if recognized is None:
                    result["skipped_no_audio"] += 1
                    recognized = []

                updated = None
                old_segments = []
                new_segments = []
                skipped_no_segments = False
                for retry in range(2):
                    registry = repo.state().read()
                    latest = (registry.get("assets") or {}).get(asset_id) or {}
                    metadata = latest.get("metadata") if isinstance(latest.get("metadata"), dict) else {}
                    latest_segments = metadata.get("video_segments")
                    if not isinstance(latest_segments, list) or not latest_segments:
                        result["skipped_no_segments"] += 1
                        skipped_no_segments = True
                        transcript_index.replace_asset_transcripts(asset_id, [])
                        break
                    old_segments = latest_segments
                    new_segments = asr_transcription.map_transcripts_to_video_segments(
                        latest_segments, recognized
                    )
                    try:
                        update_result = repo.update_asset(asset_id, {
                            "expected_version": int(registry.get("revision") or 0),
                            "video_segments": new_segments,
                        })
                        updated = update_result["asset"]
                        break
                    except CleanroomException as exc:
                        if exc.code != "VERSION_CONFLICT" or retry:
                            raise
                if updated is None and not skipped_no_segments:
                    raise RuntimeError("ASR_ASSET_UPDATE_FAILED")
                if updated is not None:
                    try:
                        result["indexed_segments"] += transcript_index.replace_asset_transcripts(
                            asset_id, new_segments
                        )
                    except Exception:
                        # FTS replacement is transactional; revert the metadata CAS if it fails.
                        repo.update_asset(asset_id, {
                            "expected_version": int(update_result["revision"]),
                            "video_segments": old_segments,
                        })
                        raise
                    if recognized:
                        result["transcribed"] += 1
            except _Stopped:
                raise
            except Exception as exc:
                result["failed"] += 1
                self.store.mutate(lambda raw, aid=asset_id, error=type(exc).__name__: raw["jobs"][job_id].update(
                    error_count=raw["jobs"][job_id].get("error_count", 0) + 1,
                    last_asset_error=error,
                    last_asset_id=aid,
                ))
            self.store.mutate(lambda raw: raw["jobs"][job_id].update(
                scanned=raw["jobs"][job_id].get("scanned", 0) + 1,
                phase="transcribing",
            ))
        return result

    def _run_video_descriptions(self, job_id, attempt, roots):
        """为显式范围内可见视频逐个镜头生成摘要；自动任务按最新开关执行。"""
        from gw.asset_registry import repository as repo, video_descriptions

        job = self._checkpoint(job_id, attempt)
        request = job.get("_request") or {}
        root_ids = {str(value) for value in request.get("roots") or []}
        root_ids.intersection_update(str(value) for value in roots)
        selected_ids = {str(value) for value in request.get("asset_ids") or []}
        snapshot = repo.readonly_registry_snapshot()
        assets = []
        for asset_id, asset in (snapshot.get("assets") or {}).items():
            stable_id = str(asset.get("asset_id") or asset_id) if isinstance(asset, dict) else ""
            if selected_ids and stable_id not in selected_ids:
                continue
            if not isinstance(asset, dict) or str(asset.get("root_id") or "") not in root_ids:
                continue
            visible = repo.visible_asset_from_snapshot(snapshot, stable_id)
            if visible is None:
                continue
            name = str(visible.get("canonical_relpath") or visible.get("name") or "")
            if Path(name).suffix.lower() not in VIDEO_SUFFIXES:
                continue
            metadata = visible.get("metadata")
            segments = metadata.get("video_segments") if isinstance(metadata, dict) else None
            if isinstance(segments, list) and segments:
                assets.append(visible)

        result = {"assets": 0, "generated": 0, "failed": 0, "errors": []}
        for asset in assets:
            self._checkpoint(job_id, attempt)
            if request.get("trigger") == "auto" and not video_descriptions.get_settings()["auto_enabled"]:
                continue
            item_result = video_descriptions.process_asset(
                asset,
                provider_id=request["provider_id"],
                model=request["model"],
                prompt=request["prompt"],
                frame_decoder=_decode_shot_vector_frame,
                checkpoint=lambda: self._checkpoint(job_id, attempt),
                is_auto=request.get("trigger") == "auto",
            )
            result["assets"] += 1
            result["generated"] += int(item_result.get("generated") or 0)
            result["failed"] += int(item_result.get("failed") or 0)
            if len(result["errors"]) < 100:
                result["errors"].extend(item_result.get("errors") or [])
                result["errors"] = result["errors"][:100]
            # QIN-775：检查点在锁外执行；锁内只回读最新记录后落盘。
            self._checkpoint(job_id, attempt)
            with self.condition:
                current = self.store.read()["jobs"][job_id]
                current.update(
                    phase="generating_descriptions",
                    scanned=result["assets"],
                    error_count=result["failed"],
                    result={**result, "total": len(assets)},
                )
                current["version"] += 1
                self._save(current)
                self.condition.notify_all()
        result["total"] = len(assets)
        return result

    def _wait_content_label_rate_limit(
        self, job_id, attempt, last_call_at, interval_seconds
    ):
        """按 ≤0.2s 切片等待限速间隔，每片先 checkpoint 以即时响应暂停/取消。"""
        if last_call_at is None or interval_seconds <= 0:
            return
        while True:
            remaining = interval_seconds - (_content_label_clock() - last_call_at)
            if remaining <= 1e-9:
                return
            self._checkpoint(job_id, attempt)
            _content_label_sleep(min(CONTENT_LABEL_RATE_SLICE_SECONDS, remaining))

    @staticmethod
    def _content_label_result(total, cp):
        completed = list(cp.get("completed_ids") or [])
        failed_ids = cp.get("failed_ids") if isinstance(cp.get("failed_ids"), dict) else {}
        reused = cp.get("reused") if isinstance(cp.get("reused"), dict) else {}
        skipped = cp.get("skipped_ids") if isinstance(cp.get("skipped_ids"), dict) else {}
        generated = cp.get("generated_ids") if isinstance(cp.get("generated_ids"), list) else []
        errors = [
            {"asset_id": str(asset_id), "error_code": str(code)}
            for asset_id, code in list(failed_ids.items()) + list(skipped.items())
        ][:100]
        return {
            "assets": len(completed) + len(failed_ids),
            "generated": len(generated),
            "reused": len(reused),
            "skipped": len(skipped),
            "failed": len(failed_ids),
            "total": int(total),
            "errors": errors,
            "completed_ids": completed,
        }

    def _run_content_labels(self, job_id, attempt, roots):
        """QIN-726：串行内容级标签批处理（图片受控 VLM 打标 + 视频投影 + 指纹复用）。"""
        from gw.asset_registry import repository as repo, video_descriptions

        job = self._checkpoint(job_id, attempt)
        request = job.get("_request") or {}
        provider_id = str(request.get("provider_id") or "")
        model = str(request.get("model") or "")
        prompt = str(request.get("prompt") or "")
        is_auto = str(request.get("trigger") or "manual") == "auto"
        min_interval_seconds = int(request.get("min_interval_ms") or 0) / 1000.0
        root_ids = {str(value) for value in request.get("roots") or []}
        root_ids.intersection_update(str(value) for value in roots)
        selected_ids = {str(value) for value in request.get("asset_ids") or []}
        snapshot = repo.readonly_registry_snapshot()
        candidates = []
        for raw_id, asset in (snapshot.get("assets") or {}).items():
            if not isinstance(asset, dict):
                continue
            stable_id = str(asset.get("asset_id") or raw_id)
            if selected_ids and stable_id not in selected_ids:
                continue
            if str(asset.get("root_id") or "") not in root_ids:
                continue
            visible = repo.visible_asset_from_snapshot(snapshot, stable_id)
            if visible is None:
                continue
            qualifier = str(visible.get("canonical_relpath") or visible.get("name") or "")
            suffix = Path(qualifier).suffix.lower()
            if suffix in VIDEO_SUFFIXES:
                kind = "video"
            elif suffix in generation_metadata.IMAGE_SUFFIXES:
                kind = "image"
            else:
                kind = "unsupported"
            candidates.append((stable_id, visible, kind))
        candidates.sort(key=lambda item: item[0])
        total = len(candidates)

        cp = job.get("_content_label_checkpoint")
        cp = dict(cp) if isinstance(cp, dict) else {}
        completed = [str(value) for value in (cp.get("completed_ids") or [])]
        completed_set = set(completed)
        failed_ids = dict(cp.get("failed_ids") or {}) if isinstance(cp.get("failed_ids"), dict) else {}
        reused = dict(cp.get("reused") or {}) if isinstance(cp.get("reused"), dict) else {}
        skipped_ids = dict(cp.get("skipped_ids") or {}) if isinstance(cp.get("skipped_ids"), dict) else {}
        generated_ids = [str(value) for value in (cp.get("generated_ids") or [])]
        try:
            cursor = max(0, int(cp.get("cursor") or 0))
        except (TypeError, ValueError):
            cursor = 0

        def valid_auto_labels(asset):
            raw = asset.get("content_labels")
            if not isinstance(raw, list):
                return []
            labels = []
            seen = set()
            for entry in raw:
                if not isinstance(entry, dict):
                    continue
                if entry.get("status") != repo.CONTENT_LABEL_STATUS_AUTO:
                    continue
                label = entry.get("label")
                if not isinstance(label, str):
                    continue
                clean = label.strip()
                if not clean or len(clean) > video_descriptions.MAX_TAG_LENGTH:
                    continue
                confidence = entry.get("confidence")
                if (
                    isinstance(confidence, bool)
                    or not isinstance(confidence, (int, float))
                    or not math.isfinite(float(confidence))
                    or not 0.0 <= float(confidence) <= 1.0
                ):
                    continue
                key = clean.casefold()
                if key in seen:
                    continue
                seen.add(key)
                labels.append({"label": clean, "confidence": float(confidence)})
                if len(labels) >= video_descriptions.MAX_TAGS:
                    break
            return labels

        def asset_projection_kind(asset):
            qualifier = str(asset.get("canonical_relpath") or asset.get("name") or "")
            suffix = Path(qualifier).suffix.lower()
            if suffix in VIDEO_SUFFIXES:
                return "video"
            if suffix in generation_metadata.IMAGE_SUFFIXES:
                return "image"
            return "unsupported"

        def reusable_labels(asset):
            labels = valid_auto_labels(asset)
            if labels:
                return labels
            if asset_projection_kind(asset) == "video":
                projected = video_descriptions.project_video_asset_labels(asset)
                if not projected.get("error_code") and projected.get("labels"):
                    return projected["labels"]
            return []

        fingerprint_index = {}
        sha256_index = {}

        def index_labels(asset, labels):
            if not labels:
                return
            fingerprint = str(asset.get(CONTENT_FINGERPRINT_FIELD) or "").strip()
            if fingerprint:
                fingerprint_index.setdefault(fingerprint, labels)
            sha256 = str(asset.get("sha256") or "").strip()
            if sha256 and str(asset.get("hash_mode") or "") == HASH_MODE_FULL:
                sha256_index.setdefault(sha256, labels)

        # 库内可见资产：已有自动标签或视频投影标签可作为指纹/sha256 复用来源。
        for raw_id, record in (snapshot.get("assets") or {}).items():
            if not isinstance(record, dict):
                continue
            stable_id = str(record.get("asset_id") or raw_id)
            visible = repo.visible_asset_from_snapshot(snapshot, stable_id)
            if visible is None:
                continue
            index_labels(visible, reusable_labels(visible))

        last_call_at = None
        for position in range(cursor, total):
            asset_id, asset, kind = candidates[position]
            if asset_id in completed_set:
                cp["cursor"] = position + 1
                continue
            status_kind = "skipped"
            error_code = None
            reuse_mode = None
            final_labels = None
            try:
                self._checkpoint(job_id, attempt)
                if is_auto and not video_descriptions.get_settings()["auto_enabled"]:
                    status_kind, error_code = "skipped", "VLM_AUTO_DISABLED"
                elif kind == "unsupported":
                    status_kind, error_code = "skipped", "CONTENT_LABEL_TYPE_UNSUPPORTED"
                elif kind == "video":
                    projected = video_descriptions.project_video_asset_labels(asset)
                    if projected.get("error_code") or not projected.get("labels"):
                        status_kind = "skipped"
                        error_code = projected.get("error_code") or "VIDEO_DESCRIPTIONS_UNAVAILABLE"
                    else:
                        final_labels = projected["labels"]
                        repo.merge_auto_content_labels(
                            asset_id,
                            expected_version=asset.get("version"),
                            provider_id=provider_id,
                            model=model,
                            labels=final_labels,
                        )
                        status_kind, reuse_mode = "reused", "video_descriptions"
                else:
                    existing_auto = any(
                        isinstance(entry, dict)
                        and entry.get("status") == repo.CONTENT_LABEL_STATUS_AUTO
                        and entry.get("model") == model
                        for entry in (asset.get("content_labels") or [])
                    )
                    if existing_auto:
                        status_kind, reuse_mode = "reused", "existing"
                        final_labels = valid_auto_labels(asset)
                    else:
                        fingerprint = str(asset.get(CONTENT_FINGERPRINT_FIELD) or "").strip()
                        sha256 = str(asset.get("sha256") or "").strip()
                        reuse_labels = None
                        if fingerprint and fingerprint in fingerprint_index:
                            reuse_labels = fingerprint_index[fingerprint]
                            reuse_mode = "fingerprint"
                        elif (
                            sha256
                            and str(asset.get("hash_mode") or "") == HASH_MODE_FULL
                            and sha256 in sha256_index
                        ):
                            reuse_labels = sha256_index[sha256]
                            reuse_mode = "sha256"
                        if reuse_labels:
                            final_labels = list(reuse_labels)
                            repo.merge_auto_content_labels(
                                asset_id,
                                expected_version=asset.get("version"),
                                provider_id=provider_id,
                                model=model,
                                labels=final_labels,
                            )
                            status_kind = "reused"
                        else:
                            self._wait_content_label_rate_limit(
                                job_id, attempt, last_call_at, min_interval_seconds
                            )
                            last_call_at = _content_label_clock()
                            item_result = video_descriptions.process_image_asset(
                                asset,
                                provider_id=provider_id,
                                model=model,
                                prompt=prompt,
                                checkpoint=lambda: self._checkpoint(job_id, attempt),
                                is_auto=is_auto,
                            )
                            item_error = item_result.get("error_code")
                            item_labels = item_result.get("labels") or []
                            if item_error == "VLM_AUTO_DISABLED":
                                status_kind, error_code = "skipped", item_error
                            elif item_error:
                                status_kind, error_code = "failed", item_error
                            elif not item_labels:
                                status_kind, error_code = "skipped", "VLM_OUTPUT_EMPTY"
                            else:
                                final_labels = list(item_labels)
                                repo.merge_auto_content_labels(
                                    asset_id,
                                    expected_version=asset.get("version"),
                                    provider_id=provider_id,
                                    model=model,
                                    labels=final_labels,
                                )
                                status_kind, reuse_mode = "generated", None
            except _Stopped:
                raise
            except video_descriptions.VideoDescriptionError as exc:
                status_kind, error_code = "failed", str(exc.code or CONTENT_LABEL_FAILED_CODE)
            except CleanroomException as exc:
                status_kind, error_code = "failed", str(exc.code or CONTENT_LABEL_FAILED_CODE)
            except OSError:
                status_kind, error_code = "failed", "ASSET_SOURCE_UNAVAILABLE"
            except Exception:
                status_kind, error_code = "failed", CONTENT_LABEL_FAILED_CODE

            if status_kind == "failed":
                failed_ids[asset_id] = error_code or CONTENT_LABEL_FAILED_CODE
            else:
                failed_ids.pop(asset_id, None)
                if asset_id not in completed_set:
                    completed_set.add(asset_id)
                    completed.append(asset_id)
                if status_kind == "reused":
                    reused[asset_id] = reuse_mode or "existing"
                    index_labels(asset, final_labels or [])
                elif status_kind == "generated":
                    if asset_id not in generated_ids:
                        generated_ids.append(asset_id)
                    index_labels(asset, final_labels or [])
                else:
                    skipped_ids[asset_id] = error_code or "CONTENT_LABEL_SKIPPED"

            cp.update(
                completed_ids=completed,
                failed_ids=failed_ids,
                reused=reused,
                skipped_ids=skipped_ids,
                generated_ids=generated_ids,
                cursor=position + 1,
            )
            progress = self._content_label_result(total, cp)
            # QIN-775：检查点在锁外执行；锁内只回读最新记录后落盘。
            self._checkpoint(job_id, attempt)
            with self.condition:
                current = self.store.read()["jobs"][job_id]
                current["_content_label_checkpoint"] = cp
                current.update(
                    phase="tagging",
                    scanned=progress["assets"],
                    error_count=progress["failed"],
                    result=progress,
                )
                current["version"] += 1
                self._save(current)
                self.condition.notify_all()
        return self._content_label_result(total, cp)

    def _enqueue_auto_video_descriptions(self, job, files, tasks, pre_commit_existing):
        """只为本次新建/改变视频镜头排队；不枚举历史资产做补跑。"""
        from gw.asset_registry import repository as repo, video_descriptions

        settings = video_descriptions.get_settings()
        if not settings["auto_enabled"] or not settings["provider_id"] or not settings["model"]:
            return {"queued": 0, "skipped": True}
        snapshot = repo.readonly_registry_snapshot()
        assets_by_identity = {}
        for asset_id, record in (snapshot.get("assets") or {}).items():
            if not isinstance(record, dict):
                continue
            identity = (
                str(record.get("root_id") or ""),
                str(record.get("canonical_relpath") or ""),
            )
            assets_by_identity.setdefault(identity, str(record.get("asset_id") or asset_id))
        root_assets = {}
        for task in tasks:
            if not task.get("want_video"):
                continue
            item = files[task["index"]]
            identity = (str(task["root_id"]), str(task["canonical_relpath"]))
            previous = pre_commit_existing.get(identity) or {}
            previous_video = (previous.get("metadata") or {}).get("video_metadata") or {}
            unchanged_complete = _same_file_version(
                previous.get("scan_version"), item.get("scan_version")
            ) and previous_video.get("scene_detection_status") == "complete"
            if unchanged_complete:
                continue
            asset_id = assets_by_identity.get(identity)
            if not asset_id:
                continue
            visible = repo.visible_asset_from_snapshot(snapshot, asset_id)
            if visible is None:
                continue
            metadata = visible.get("metadata")
            segments = metadata.get("video_segments") if isinstance(metadata, dict) else None
            if isinstance(segments, list) and segments:
                root_assets.setdefault(identity[0], set()).add(
                    str(visible.get("asset_id") or asset_id)
                )
        queued = []
        for root_id, asset_ids in root_assets.items():
            try:
                self.submit(
                    "video_descriptions",
                    {
                        "roots": [root_id],
                        "asset_ids": sorted(asset_ids),
                        "provider_id": settings["provider_id"],
                        "model": settings["model"],
                        "prompt": settings["prompt"],
                        "trigger": "auto",
                    },
                    job.get("_actor"),
                    f"video-auto:{job['job_id']}:{_digest(sorted(asset_ids))}",
                )
                queued.append({"root_id": root_id, "assets": len(asset_ids)})
            except CleanroomException as exc:
                queued.append({"root_id": root_id, "assets": len(asset_ids), "error_code": exc.code})
        return {"queued": sum(item["assets"] for item in queued if not item.get("error_code")), "roots": queued}

    # ------------------------------------------------------------------
    # QIN-652 / QIN-716：快扫入库后的后台富化（视频探测并发可配 1..4 / 文件哈希并发 N）
    # ------------------------------------------------------------------

    def _enrich_video_value(self, task):
        """复用既有探测入口，产物形状与单阶段实现逐字段一致。"""
        metadata, duration = _video_index_data(Path(task["path"]))
        return {"metadata": metadata, "duration": duration}

    def _enrich_media_meta_value(self, task):
        """QIN-787：提取图片/音频基础技术元数据，异常在探针内优雅降级。"""
        media_kind = str(task.get("media_meta_kind") or "")
        path = Path(task["path"])
        if media_kind == "image":
            return _image_index_data(path)
        if media_kind == "audio":
            return _audio_index_data(path)
        return {"metadata": {}, "duration": None}

    def _enrich_hash_value(self, task, job_id, attempt):
        """复用既有哈希口径（含防篡改三件套），仅把分块放宽到 8 MiB。"""
        from gw.asset_registry.dedup_confirm import build_full_sha256_cache

        path = Path(task["path"])
        stat_info = task["stat"]
        heartbeat = _current_enrich_heartbeat()
        if stat_info.st_size > _HASH_LIMIT_BYTES:
            return {
                "sha256": self._sampled_hash(
                    job_id, attempt, path, stat_info, heartbeat
                ),
                "hash_mode": HASH_MODE_SAMPLED,
            }
        digest = self._hash(
            job_id,
            attempt,
            path,
            stat_info,
            ENRICH_HASH_CHUNK_BYTES,
            heartbeat,
        )
        return {
            "sha256": digest,
            "hash_mode": HASH_MODE_FULL,
            "full_sha256_cache": build_full_sha256_cache(
                digest, stat_info, source="index_full"
            ),
        }

    def _enrich_acquire(self, gate, stop, job_id, attempt):
        """拿通道闸门；等不到就短暂让出，暂停阻塞、取消抛 ``_Stopped``。

        闸门的条件变量不跨 ``_checkpoint`` 持有：暂停期间 worker 会阻塞在
        任务条件上，若同时握着闸门锁，别的任务连释放都做不到。
        """
        while not stop.is_set():
            if gate.acquire(0.2):
                return True
            self._checkpoint(job_id, attempt)
        return False

    def _enrich_worker(
        self, kind, pending, completed, stop, job_id, attempt, tasks, heartbeat
    ):
        """通道 worker：在条目边界检查暂停/取消，失败只上报不整单失败。

        QIN-717：哈希路径由 ``_hash`` 按 chunk 上报心跳；视频路径在 ffmpeg
        子进程运行期间由 ``_EnrichVideoLease`` 定期续命，避免单文件耗时
        超过 ``ENRICH_STALL_SECONDS`` 被误判卡死。
        """
        gate = _enrich_gate(kind)
        _ENRICH_ACTIVITY.heartbeat = heartbeat
        while not stop.is_set():
            try:
                index = pending.get(timeout=0.2)
            except Empty:
                continue
            try:
                if index is None:
                    return
                try:
                    # paused 时在此阻塞等待，不取新任务；cancelled/新尝试抛 _Stopped。
                    self._checkpoint(job_id, attempt)
                except _Stopped:
                    stop.set()
                    return
                task = tasks[index]
                try:
                    acquired = self._enrich_acquire(gate, stop, job_id, attempt)
                except _Stopped:
                    stop.set()
                    return
                if not acquired:
                    return
                try:
                    if kind == "video":
                        observe_scene_timeout = importlib.import_module(
                            "gw.media.scene_detector"
                        ).observe_scene_timeout

                        stat_info = task.get("stat")
                        size_bytes = int(getattr(stat_info, "st_size", 0) or 0)
                        with _EnrichVideoLease(heartbeat, size_bytes=size_bytes) as lease:
                            with observe_scene_timeout(lease.extend_to):
                                value = self._enrich_video_value(task)
                    elif kind == "media_meta":
                        value = self._enrich_media_meta_value(task)
                    else:
                        value = self._enrich_hash_value(task, job_id, attempt)
                    heartbeat.beat()
                    completed.put((index, kind, value, None))
                except _Stopped:
                    # 取消/新尝试/停机：不是条目失败，不得计入 enrich.failed。
                    stop.set()
                    return
                except Exception as exc:  # 单条目失败：保留条目，计入 enrich.failed
                    completed.put((index, kind, None, str(exc)))
                finally:
                    gate.release()
            finally:
                pending.task_done()

    def _save_enrich_progress(self, job, summary):
        """job 顶层 enrich 进度（progress 三键保持不动）。

        QIN-781：水位随每次进度落盘刷新（复用 ``_save_progress`` 的
        ``durable=False`` 原子替换口径）。QIN-781 R1（B4）：水位/进度落盘失败
        只记一行不含本地路径的日志并继续 enrich，绝不阻断富化。
        """
        # QIN-781：每次落盘前刷新跨趟水位，retry 后新一趟可从这里续上。
        _enrich_touch_watermark(summary, int(job.get("attempt") or 0))
        job_id = job.get("job_id")
        attempt = job.get("attempt")
        try:
            with self.condition:
                current = self.store.read()["jobs"].get(job_id)
                if (
                    current is None
                    or current["attempt"] != attempt
                    or current["status"] in TERMINAL
                ):
                    return False
                current["enrich"] = dict(summary)
                self._save_progress(current)
            return True
        except Exception as exc:  # QIN-781 R1（B4）：落盘失败不阻断富化
            _log_enrich_persist_failure("进度", job_id, attempt, exc)
            return False

    def _persist_enrich_interrupt(self, job, summary):
        """QIN-781 R1（B1）：把中断现场落盘进 ``job.enrich`` 并输出生命周期日志。

        取消（``cancelled``）已是终态，普通进度落盘会被 ``_save_enrich_progress``
        拦下；这里允许「同 attempt 的 cancelled」写入，保证取消路径同样保留
        ``enrich.interrupt_detail`` 与水位。落盘失败只记日志，不抛错。
        """
        job_id = job.get("job_id")
        attempt = job.get("attempt")
        detail = summary.get("interrupt_detail")
        try:
            with self.condition:
                current = self.store.read()["jobs"].get(job_id)
                if current is not None and current["attempt"] == attempt:
                    status = str(current.get("status") or "")
                    if status not in TERMINAL or status == "cancelled":
                        current["enrich"] = dict(summary)
                        self._save_progress(current)
        except Exception as exc:
            _log_enrich_persist_failure("中断现场", job_id, attempt, exc)
        _log_enrich_interrupt(str(job_id or ""), detail)
        return detail

    def _flush_enrich_batch(self, job, files, tasks, ready, results, summary):
        """把已补齐的条目合并进已存在资产；复用 _commit 的字段合并与检索索引。"""
        indexes = sorted(ready)
        ready.clear()
        batch = []
        for index in indexes:
            task = tasks[index]
            item = files[task["index"]]
            video = results[index].get("video")
            media_meta = results[index].get("media_meta")
            hashed = results[index].get("hash")
            if video is not None:
                metadata = dict(item.get("metadata") or {})
                metadata.update(video["metadata"])
                item["metadata"] = metadata
                if video["duration"] is not None:
                    item["duration"] = video["duration"]
                # 详情面板读顶层技术字段；口径与扫描期一致，统一走同一投影。
                item.update(video_detail_fields(metadata))
            if media_meta is not None:
                metadata = dict(item.get("metadata") or {})
                metadata.update(media_meta["metadata"])
                item["metadata"] = metadata
                if media_meta.get("duration") is not None:
                    item["duration"] = media_meta["duration"]
                item.update(image_detail_fields(metadata))
                item.update(audio_detail_fields(metadata))
            if hashed is not None:
                item.update(hashed)
            batch.append(item)
        if batch:
            # skip：只合并资产与镜头行，不动幂等收据；update_only：绝不新增记录。
            # 走 _commit_items 而非 _commit，保持既有「一次任务一次提交」契约。
            self._commit_items(
                job,
                batch,
                None,
                {"receipt_mode": "skip", "update_only": True},
            )
        self._save_enrich_progress(job, summary)

    def _write_receipt_result(self, job, result):
        """富化结束后把收据从「快照态」更新为终态（幂等键不变）。"""
        from gw.asset_registry import repository as repo

        receipt_id = f"{job['job_id']}:{job['attempt']}"

        def update(receipts):
            if not isinstance(receipts, dict):
                receipts = {}
            receipts[receipt_id] = result
            return receipts

        execution_context = self._reverify_workspace_context(job)
        token = (
            workspace_context.set_execution_context(execution_context)
            if execution_context
            else None
        )
        try:
            # QIN-722：SQLite 激活时只写 index_job_receipts section，不加载/重写全库。
            return repo.update_registry_section("index_job_receipts", update)
        finally:
            if token is not None:
                workspace_context.reset_execution_context(token)

    def _finalize_enrich_result(self, job, files, snapshot_result, summary):
        """终态 result：沿用快照计数，哈希统计按补齐后的真实值覆盖。"""
        result = dict(snapshot_result)
        result.pop("enrich_pending", None)
        if job["_request"].get("hash_files"):
            result["hashed"] = sum(
                1 for x in files if x.get("hash_mode") == HASH_MODE_FULL
            )
            result["hash_sampled_oversize"] = sum(
                1 for x in files if x.get("hash_mode") == HASH_MODE_SAMPLED
            )
        else:
            result.pop("hashed", None)
            result.pop("hash_sampled_oversize", None)
        result["enrich"] = dict(summary)
        reuse_stats = getattr(files, "reuse_stats", None)
        if isinstance(reuse_stats, dict):
            result["reuse"] = {**reuse_stats, **_reuse_scope_ids(job)}
        self._write_receipt_result(job, result)
        return result

    def _enrich_abort_reason(self, job_id, attempt):
        """富化中断归因：只读任务当前状态，供取消/接管/停机分支如实收尾。

        返回 None 表示任务仍在 running（仅 watchdog 停池，可按已批准口径
        写终态并标注 interrupted）；返回 cancelled/superseded/failed/closed
        表示任务已离开运行态，必须保留 enrich_pending、不得写终态收据。
        """
        if self.closed:
            return "closed"
        try:
            with self.condition:
                current = self.store.read()["jobs"].get(job_id)
        except Exception:
            return "closed"
        if current is None or current["attempt"] != attempt:
            return "superseded"
        status = str(current.get("status") or "")
        if status == "cancelled":
            return "cancelled"
        if status in ("failed", "interrupted"):
            return "failed"
        return None

    def _pending_enrich_result(self, snapshot_result, summary, *, files=None, job=None):
        """取消/接管/停机：收据保持快照态（含 enrich_pending），不写终态收据。"""
        result = dict(snapshot_result)
        result["enrich"] = dict(summary)
        reuse_stats = getattr(files, "reuse_stats", None) if files is not None else None
        if isinstance(reuse_stats, dict) and isinstance(job, dict):
            result["reuse"] = {**reuse_stats, **_reuse_scope_ids(job)}
        return result

    def _build_reuse_index(self, files, tasks):
        """QIN-721：为本次富化任务按采样指纹构建既有富化资产索引一次。"""
        if not any(
            str(files[task["index"]].get(CONTENT_FINGERPRINT_FIELD) or "").strip()
            for task in tasks
        ):
            return {}
        from gw.asset_registry import repository as repo

        try:
            snapshot = repo.readonly_registry_snapshot()
        except Exception:
            return {}
        index: dict[str, list[dict]] = {}
        for asset in (snapshot.get("assets") or {}).values():
            if not isinstance(asset, dict) or not repo._visible(asset):
                continue
            entry = _reuse_entry_from_asset(asset)
            if entry is None:
                continue
            index.setdefault(entry["fingerprint"], []).append(entry)
        return index

    def _build_enrich_summary(self, job_id: str, total_units: int, attempt: int) -> dict:
        """QIN-781：新建本趟 enrich 摘要；同一任务续跑时带入上一趟水位。

        只有「首次富化」才从 0 起算；retry / 进程重启后沿用上一趟水位，
        保证 done 不倒退、pending 不回升。扫根指纹或单位总数变化视为
        全新索引，此时显式归零并写入 ``resume.reason`` 可观测。
        """
        with self.condition:
            current = self.store.read()["jobs"].get(job_id) or {}
        previous = current.get("enrich")
        fingerprint = str(current.get("_fingerprint") or "")
        summary = {
            "total": total_units,
            "done": 0,
            "failed": 0,
            "skipped": 0,
            "reused": 0,
            "computed": 0,
            "reuse_ratio": 0.0,
            "pending": total_units,
            "video_concurrency": _enrich_video_concurrency(),
            "hash_concurrency": _enrich_hash_concurrency(),
            "attempt": attempt,
            "roots_fingerprint": fingerprint,
            "last_progress_at": None,
            "watermark": None,
            "restart_reason": None,
            "resume": {
                "mode": "fresh",
                "from_attempt": None,
                "carried_done": 0,
                "carried_failed": 0,
                "reason": "first_pass",
            },
        }
        issue = _enrich_watermark_issue(previous)
        prior_restart = (
            str(previous.get("restart_reason") or "").strip()
            if isinstance(previous, dict)
            else ""
        )
        watermark = None if issue is not None else _enrich_watermark_from(previous)
        if prior_restart and watermark is None:
            issue = prior_restart
        if watermark is not None:
            from_attempt = watermark["attempt"] or max(0, attempt - 1)
            previous_fingerprint = (
                str(previous.get("roots_fingerprint") or "")
                if isinstance(previous, dict)
                else ""
            )
            if previous_fingerprint and fingerprint and previous_fingerprint != fingerprint:
                summary["resume"] = {
                    "mode": "reset",
                    "from_attempt": from_attempt,
                    "carried_done": 0,
                    "carried_failed": 0,
                    "reason": "roots_changed",
                }
            elif watermark["total"] and watermark["total"] != total_units:
                summary["resume"] = {
                    "mode": "reset",
                    "from_attempt": from_attempt,
                    "carried_done": 0,
                    "carried_failed": 0,
                    "reason": "total_changed",
                }
            else:
                carried_done = min(watermark["done"], total_units)
                carried_failed = min(
                    watermark["failed"], max(0, total_units - carried_done)
                )
                summary.update(
                    {
                        "done": carried_done,
                        "failed": carried_failed,
                        "pending": max(0, total_units - carried_done - carried_failed),
                    }
                )
                summary["resume"] = {
                    "mode": "resumed",
                    "from_attempt": from_attempt,
                    "carried_done": carried_done,
                    # QIN-781 R1（B3）：上一趟失败名额带入本趟，成功/复用时回收。
                    "carried_failed": carried_failed,
                    "reason": "retry_resume",
                }
        elif issue is not None:
            # QIN-781 R2（N3）：旧 enrich 水位损坏/不可解析时安全归零，按资产
            # 重算，并把降级原因写入 resume.reason 与 restart_reason 可观测。
            summary["resume"] = {
                "mode": "reset",
                "from_attempt": None,
                "carried_done": 0,
                "carried_failed": 0,
                "reason": issue,
            }
            summary["restart_reason"] = issue
        _enrich_touch_watermark(summary, attempt)
        return summary

    def _enrich(self, job, files, tasks, snapshot_result, summary, pre_commit_existing):
        """双通道并发补齐视频元数据与哈希，按批次增量落盘。

        幂等基线必须是**快照提交前**的注册表状态：提交会把 size/modified_at
        更新为本次值，但保留旧 sha256；若用提交后的状态判「未变」，同秒改写
        内容时会误判成可跳过，旧哈希永远不被刷新。跳过判定统一用
        ``scan_version`` 版本指纹（``mtime_ns`` + ``ino``/``dev`` + size），
        秒级 ``modified_at`` 不参与判定。
        """
        job_id, attempt = job["job_id"], job["attempt"]
        video_workers = _enrich_video_concurrency()
        hash_workers = _enrich_hash_concurrency()
        summary["video_concurrency"] = video_workers
        summary["hash_concurrency"] = hash_workers
        existing = pre_commit_existing or {}

        video_pending = Queue()
        hash_pending = Queue()
        media_meta_pending = Queue()
        completed = Queue()
        stop = threading.Event()
        results = {index: {} for index in range(len(tasks))}
        needed = {
            index: (
                int(bool(task.get("want_video")))
                + int(bool(task.get("want_hash")))
                + int(bool(task.get("want_media_meta")))
            )
            for index, task in enumerate(tasks)
        }
        ready = set()
        received = 0
        total = int(summary["total"])
        # QIN-781：上一趟水位里尚未被本趟消费的额度：
        #   done   = 已完成单位数（复用或重算成功时抵扣，不重复累加 done）
        #   failed = 失败名额（重试成功的原失败单元回收该名额并计入 done）
        resume_info = (
            summary.get("resume") if isinstance(summary.get("resume"), dict) else {}
        )
        carry = {
            "done": max(0, int(resume_info.get("carried_done") or 0)),
            "failed": max(0, int(resume_info.get("carried_failed") or 0)),
        }

        reuse_index = self._build_reuse_index(files, tasks)
        reuse_stats = _empty_reuse_stats(
            getattr(files, "fingerprint_unavailable", 0)
        )
        reuse_applied: dict[int, bool] = {}
        ambiguous_indexes: set[int] = set()

        for index, task in enumerate(tasks):
            item = files[task["index"]]
            current = existing.get(
                (str(task["root_id"]), str(task["canonical_relpath"]))
            )
            if not isinstance(current, dict):
                current = {}
            # 「未变化」必须按版本指纹判定：秒级 modified_at + 文件大小无法区分
            # 同秒等长改写，会复用过期的哈希与镜头数据。
            unchanged = _same_file_version(
                current.get("scan_version"), item.get("scan_version")
            )
            current_metadata = current.get("metadata")
            if not isinstance(current_metadata, dict):
                current_metadata = {}
            current_video_meta = current_metadata.get("video_metadata")
            if not isinstance(current_video_meta, dict):
                current_video_meta = {}
            hash_skipped = bool(
                task["want_hash"] and current.get("sha256") and unchanged
            )
            video_skipped = bool(
                task["want_video"]
                and current_video_meta.get("scene_detection_status") == "complete"
                and unchanged
            )
            media_kind = str(task.get("media_meta_kind") or "")
            media_meta_key = (
                "image_metadata" if media_kind == "image" else "audio_metadata"
            )
            current_media_meta = (
                current_metadata.get(media_meta_key)
                if task.get("want_media_meta")
                else None
            )
            media_meta_skipped = bool(
                task.get("want_media_meta")
                and _media_meta_complete(media_kind, current, current_media_meta)
                and unchanged
            )
            # QIN-721：需要重活时先按轻量采样指纹反查已有资产；仅同大小且唯一
            # 一致内容实体才继承，冲突/异常一律回退正常富化。
            reuse_match = None
            if (
                (task["want_hash"] and not hash_skipped)
                or (task["want_video"] and not video_skipped)
                or (task.get("want_media_meta") and not media_meta_skipped)
            ):
                fingerprint = str(
                    item.get(CONTENT_FINGERPRINT_FIELD) or ""
                ).strip().lower()
                candidates = reuse_index.get(fingerprint) if fingerprint else None
                if candidates:
                    try:
                        reuse_match = _resolve_reuse_match(
                            candidates,
                            size_bytes=int(item.get("size_bytes") or 0),
                            identity=(
                                str(task["root_id"]),
                                str(task["canonical_relpath"]),
                            ),
                        )
                    except Exception:
                        reuse_match = None
                    if reuse_match and (
                        reuse_match.get("ambiguous")
                        or reuse_match.get("video_ambiguous")
                        or reuse_match.get("media_meta_ambiguous")
                    ):
                        ambiguous_indexes.add(index)
            if task["want_hash"]:
                if hash_skipped:
                    for field in ("sha256", "hash_mode", "full_sha256_cache"):
                        if field in current:
                            item[field] = current[field]
                    needed[index] -= 1
                    received += 1
                    _enrich_record_reused(summary, carry, skipped=True)
                elif reuse_match and reuse_match.get("full_sha256"):
                    digest = str(reuse_match["full_sha256"])
                    item["sha256"] = digest
                    item["hash_mode"] = HASH_MODE_FULL
                    try:
                        from gw.asset_registry.dedup_confirm import (
                            build_full_sha256_cache,
                        )

                        item["full_sha256_cache"] = build_full_sha256_cache(
                            digest, task["stat"], source="index_reuse"
                        )
                    except Exception:
                        item.pop("full_sha256_cache", None)
                    needed[index] -= 1
                    received += 1
                    _enrich_record_reused(summary, carry, skipped=False)
                    reuse_applied[index] = True
                    reuse_stats["hash_reused"] += 1
                else:
                    hash_pending.put(index)
            if task["want_video"]:
                if video_skipped:
                    metadata = dict(item.get("metadata") or {})
                    for field in ("video_segments", "video_metadata"):
                        if field in current_metadata:
                            metadata[field] = current_metadata[field]
                    item["metadata"] = metadata
                    if "duration" in current:
                        item["duration"] = current["duration"]
                    needed[index] -= 1
                    received += 1
                    _enrich_record_reused(summary, carry, skipped=True)
                elif reuse_match and reuse_match.get("video"):
                    video_payload = reuse_match["video"]
                    metadata = dict(item.get("metadata") or {})
                    metadata["video_segments"] = copy.deepcopy(
                        video_payload.get("video_segments") or []
                    )
                    metadata["video_metadata"] = copy.deepcopy(
                        video_payload.get("video_metadata") or {}
                    )
                    item["metadata"] = metadata
                    duration = video_payload.get("duration")
                    if duration is not None:
                        item["duration"] = duration
                    item.update(video_detail_fields(metadata))
                    needed[index] -= 1
                    received += 1
                    _enrich_record_reused(summary, carry, skipped=False)
                    reuse_applied[index] = True
                    reuse_stats["video_reused"] += 1
                else:
                    video_pending.put(index)
            if task.get("want_media_meta"):
                reused_media_payload = (
                    reuse_match.get("media_meta")
                    if isinstance(reuse_match, dict)
                    else None
                )
                if media_meta_skipped:
                    metadata = dict(item.get("metadata") or {})
                    metadata[media_meta_key] = current_media_meta
                    item["metadata"] = metadata
                    if media_kind == "image":
                        item.update(image_detail_fields(metadata))
                    else:
                        if "duration" in current:
                            item["duration"] = current["duration"]
                        item.update(audio_detail_fields(metadata))
                    needed[index] -= 1
                    received += 1
                    _enrich_record_reused(summary, carry, skipped=True)
                elif (
                    isinstance(reused_media_payload, dict)
                    and reused_media_payload.get("kind") == media_kind
                    and isinstance(reused_media_payload.get("metadata"), dict)
                ):
                    metadata = dict(item.get("metadata") or {})
                    metadata[media_meta_key] = copy.deepcopy(
                        reused_media_payload["metadata"]
                    )
                    item["metadata"] = metadata
                    if media_kind == "image":
                        item.update(image_detail_fields(metadata))
                    else:
                        reused_duration = reused_media_payload.get("duration")
                        if reused_duration is not None:
                            item["duration"] = reused_duration
                        item.update(audio_detail_fields(metadata))
                    _record_media_metadata_warning(summary, metadata)
                    needed[index] -= 1
                    received += 1
                    _enrich_record_reused(summary, carry, skipped=False)
                    reuse_applied[index] = True
                else:
                    media_meta_pending.put(index)
            if reuse_applied.get(index):
                if needed[index] == 0:
                    # 复用填补的条目不依赖 worker，直接进入合并落盘队列。
                    ready.add(index)
                else:
                    reuse_stats["partial_reused"] += 1
            elif needed[index] == 0:
                reuse_stats["skipped"] += 1
            # 两个重活都命中跳过时 existing 已是现值，不加入待落盘集合；
            # 有计算结果的条目在结果到达、needed 归零时才进入 ready。
        reuse_stats["reused"] = sum(
            1 for index in reuse_applied if needed.get(index, 0) == 0
        )
        reuse_stats["pending_compute"] = sum(
            1 for value in needed.values() if value > 0
        )
        reuse_stats["ambiguous"] = len(ambiguous_indexes)
        files.reuse_stats = reuse_stats
        if received >= total:
            self._save_enrich_progress(job, summary)
            if ready:
                self._flush_enrich_batch(
                    job, files, tasks, ready, results, summary
                )
            return self._finalize_enrich_result(
                job, files, snapshot_result, summary
            )

        heartbeat = _EnrichHeartbeat()
        video_pool = ThreadPoolExecutor(
            max_workers=video_workers,
            thread_name_prefix="gw-enrich-video",
        )
        hash_pool = ThreadPoolExecutor(
            max_workers=hash_workers, thread_name_prefix="gw-enrich-hash"
        )
        media_meta_pool = (
            ThreadPoolExecutor(
                max_workers=hash_workers, thread_name_prefix="gw-enrich-media-meta"
            )
            if not media_meta_pending.empty()
            else None
        )
        futures = [
            video_pool.submit(
                self._enrich_worker,
                "video",
                video_pending,
                completed,
                stop,
                job_id,
                attempt,
                tasks,
                heartbeat,
            )
            for _ in range(video_workers)
        ] + [
            hash_pool.submit(
                self._enrich_worker,
                "hash",
                hash_pending,
                completed,
                stop,
                job_id,
                attempt,
                tasks,
                heartbeat,
            )
            for _ in range(hash_workers)
        ]
        if media_meta_pool is not None:
            futures.extend(
                media_meta_pool.submit(
                    self._enrich_worker,
                    "media_meta",
                    media_meta_pending,
                    completed,
                    stop,
                    job_id,
                    attempt,
                    tasks,
                    heartbeat,
                )
                for _ in range(hash_workers)
            )
        last_flush = time.monotonic()
        heartbeat.beat()
        last_progress_save = last_flush
        abort_reason = None
        # QIN-781 R1（B2）：停滞在检测当刻采样心跳差，禁止停池后被收尾 worker
        # 的 heartbeat.beat() 覆盖为 0.0。
        abort_heartbeat_age = None
        try:
            while received < total and not stop.is_set():
                try:
                    index, kind, value, error = completed.get(timeout=0.2)
                except Empty:
                    with self.condition:
                        current_job = self.store.read()["jobs"].get(job_id)
                        if (
                            self.closed
                            or current_job is None
                            or current_job["attempt"] != attempt
                            or current_job["status"] in TERMINAL
                        ):
                            stop.set()
                            abort_reason = self._enrich_abort_reason(job_id, attempt)
                            break
                        # paused 时 worker 在 _checkpoint 阻塞等恢复，暂停时长
                        # 不计入「无进展」，避免 600s 看门狗误停并翻转终态。
                        if current_job["status"] == "paused":
                            heartbeat.beat()
                    now = time.monotonic()
                    # QIN-717：只看真实进展心跳；哈希 chunk 与视频子进程存活
                    # 都会推进心跳，不再因单个大文件耗时超过阈值误判 stalled。
                    if now - heartbeat.last() > ENRICH_STALL_SECONDS:
                        stop.set()
                        abort_reason = "stalled"
                        abort_heartbeat_age = heartbeat.age()
                        break
                    if ready and now - last_flush >= ENRICH_BATCH_INTERVAL_SECONDS:
                        self._flush_enrich_batch(
                            job, files, tasks, ready, results, summary
                        )
                        last_flush = now
                    continue
                received += 1
                heartbeat.beat()
                if error is not None:
                    # QIN-781 R1（B3）：失败名额受 total 约束，不重复累加。
                    _enrich_note_failure(summary)
                else:
                    results[index][kind] = value
                    if kind == "media_meta":
                        _record_media_metadata_warning(summary, value.get("metadata"))
                        _enrich_record_computed(summary, carry)
                    else:
                        scene_failed = kind == "video" and _record_scene_detection_failure(
                            summary, value["metadata"]
                        )
                        if not scene_failed:
                            # QIN-781：computed 只记本趟真正跑完 worker 的单位；
                            # QIN-781 R1（B3）：回收上一趟失败名额/抵扣已完成额度。
                            _enrich_record_computed(summary, carry)
                        else:
                            _enrich_sync_pending(summary)
                needed[index] -= 1
                if needed[index] == 0:
                    ready.add(index)
                now = time.monotonic()
                # 与扫描期同口径节流：长耗时富化也要能观察到递增进度。
                if now - last_progress_save >= PROGRESS_MIN_INTERVAL_SECONDS:
                    self._save_enrich_progress(job, summary)
                    last_progress_save = now
                if len(ready) >= ENRICH_BATCH_SIZE or (
                    ready and now - last_flush >= ENRICH_BATCH_INTERVAL_SECONDS
                ):
                    self._flush_enrich_batch(
                        job, files, tasks, ready, results, summary
                    )
                    last_flush = now
            if ready:
                self._flush_enrich_batch(job, files, tasks, ready, results, summary)
        except Exception:
            # QIN-781：异常中断也要留下现场（含心跳停滞秒数），并落盘进 job.enrich。
            _enrich_stamp_interrupt(
                summary,
                reason="exception",
                attempt=attempt,
                heartbeat_age_seconds=heartbeat.age(),
            )
            # QIN-781 R1（B4）：_save_enrich_progress 内部已隔离落盘异常，不阻断。
            self._save_enrich_progress(job, summary)
            raise
        finally:
            stop.set()
            for _ in range(video_workers):
                video_pending.put(None)
            for _ in range(hash_workers):
                hash_pending.put(None)
            if media_meta_pool is not None:
                for _ in range(hash_workers):
                    media_meta_pending.put(None)
            video_pool.shutdown(wait=True)
            hash_pool.shutdown(wait=True)
            if media_meta_pool is not None:
                media_meta_pool.shutdown(wait=True)
            for future in futures:
                with suppress(Exception):
                    future.exception()
        # 取消/接管/停机/看门狗导致未收齐时，如实留下 pending，不伪造完成。
        # QIN-781：pending 由 done/failed 推导，不再按 received 重算（水位抵扣后
        # received 与累计 done 不是同一口径）。
        _enrich_sync_pending(summary)
        if received < total:
            # QIN-781 R2（N2）：看门狗判 stalled 后会在 finally 等待阻塞 worker
            # 收尾，此窗口内到达的 cancel/superseded/failed 等外部中止原因优先，
            # 不得把已取消的任务写成 stalled。
            external_reason = self._enrich_abort_reason(job_id, attempt)
            reason = external_reason or abort_reason
            summary["interrupted"] = True
            summary["interrupt_reason"] = reason or "stalled"
            _enrich_stamp_interrupt(
                summary,
                reason=_enrich_interrupt_reason_label(reason or "stalled"),
                attempt=attempt,
                heartbeat_age_seconds=(
                    heartbeat.age()
                    if external_reason is not None
                    else (
                        abort_heartbeat_age
                        if abort_heartbeat_age is not None
                        else heartbeat.age()
                    )
                ),
            )
            # QIN-781 R1（B1）：中断现场落盘进 job.enrich（含 cancelled）并输出日志。
            self._persist_enrich_interrupt(job, summary)
            # QIN-717：看门狗停池时任务仍在 running，但富化未完成绝不能写
            # 终态收据——否则 _committed_truth 会把它投影回 succeeded 并锁死
            # retry。保留 snapshot_result 的 enrich_pending，由 _run 标 interrupted。
            return self._pending_enrich_result(
                snapshot_result, summary, files=files, job=job
            )
        # 收齐也要复核：取消可能恰在最后一个结果之后、收据写入之前到达。
        reason = self._enrich_abort_reason(job_id, attempt)
        if reason is not None:
            summary["interrupted"] = True
            summary["interrupt_reason"] = reason
            _enrich_stamp_interrupt(
                summary,
                reason=_enrich_interrupt_reason_label(reason),
                attempt=attempt,
                heartbeat_age_seconds=heartbeat.age(),
            )
            # QIN-781 R1（B1）：收齐后的取消/接管同样落盘现场并输出日志。
            self._persist_enrich_interrupt(job, summary)
            return self._pending_enrich_result(
                snapshot_result, summary, files=files, job=job
            )
        _enrich_touch_watermark(summary, attempt)
        return self._finalize_enrich_result(job, files, snapshot_result, summary)

    def _run(self, job_id, attempt):
        try:
            concurrency = resolve_effective_index_concurrency()
        except Exception:
            _LIFECYCLE_LOG.exception("索引并发自检失败，回退保守默认档位")
            concurrency = {
                "video_concurrency": int(ENRICH_VIDEO_CONCURRENCY),
                "hash_concurrency": int(ENRICH_HASH_CONCURRENCY_DEFAULT),
                "embedding_batch_size": 8,
            }
        previous = _set_index_concurrency_context(concurrency)
        try:
            return self._run_attempt(job_id, attempt)
        finally:
            _restore_index_concurrency_context(previous)

    def _run_attempt(self, job_id, attempt):
        try:
            with self.condition:
                job = self.store.read()["jobs"][job_id]
                if job["attempt"] != attempt or job["status"] in TERMINAL:
                    return
                if job["status"] == "queued":
                    job["status"] = "running"
                    job["phase"] = (
                        "tagging"
                        if (job.get("_request") or {}).get("kind") == "content_labels"
                        else "scanning"
                    )
                    job["version"] += 1
                    self._save(job)
            job = self._checkpoint(job_id, attempt)
            self._reverify_workspace_context(job)
            roots = self._check(job)
            # QIN-652：只在 reindex 的 request 副本上打开快扫。_request 与
            # _request_digest 逐字节不变，幂等键与 sync 分支语义保持原样。
            request = dict(job["_request"])
            if request.get("kind") == "video_descriptions":
                result = self._run_video_descriptions(job_id, attempt, roots)
                # QIN-775：检查点在锁外执行；锁内只回读最新记录后落盘。
                self._checkpoint(job_id, attempt)
                with self.condition:
                    job = self.store.read()["jobs"][job_id]
                    failed = int(result.get("failed") or 0)
                    if failed:
                        self._mark_job_failed(
                            job,
                            error_code="VIDEO_DESCRIPTION_FAILED",
                            scanned=int(result.get("assets") or 0),
                            error_count=failed,
                            result=result,
                        )
                    else:
                        self._mark_job_succeeded(
                            job,
                            scanned=int(result.get("assets") or 0),
                            error_count=0,
                            result=result,
                        )
                    job["version"] += 1
                    self._save(job)
                    self.condition.notify_all()
                return
            if request.get("kind") == "content_labels":
                result = self._run_content_labels(job_id, attempt, roots)
                # QIN-775：检查点在锁外执行；锁内只回读最新记录后落盘。
                self._checkpoint(job_id, attempt)
                with self.condition:
                    job = self.store.read()["jobs"][job_id]
                    failed = int(result.get("failed") or 0)
                    scanned = int(result.get("assets") or 0)
                    if failed:
                        self._mark_job_failed(
                            job,
                            error_code=CONTENT_LABEL_FAILED_CODE,
                            phase="tagging_failed",
                            scanned=scanned,
                            error_count=failed,
                            result=result,
                        )
                    else:
                        self._mark_job_succeeded(
                            job,
                            scanned=scanned,
                            error_count=0,
                            result=result,
                        )
                        job.pop("_content_label_checkpoint", None)
                    job["version"] += 1
                    self._save(job)
                    self.condition.notify_all()
                return
            if request.get("kind") == "shot_vectors":
                result = self._run_shot_vector_rebuild(job_id, attempt, roots)
                # QIN-775：检查点在锁外执行；锁内只回读最新记录后落盘。
                self._checkpoint(job_id, attempt)
                with self.condition:
                    job = self.store.read()["jobs"][job_id]
                    self._mark_job_succeeded(
                        job,
                        scanned=result["assets"],
                        result=result,
                    )
                    job["version"] += 1
                    self._save(job)
                    self.condition.notify_all()
                return
            if request.get("kind") == "asr_transcription":
                result = self._run_asr_transcription(job_id, attempt, request)
                # QIN-775：检查点在锁外执行；锁内只回读最新记录后落盘。
                self._checkpoint(job_id, attempt)
                with self.condition:
                    job = self.store.read()["jobs"][job_id]
                    if result["failed"]:
                        self._mark_job_failed(
                            job,
                            error_code="ASR_TRANSCRIPTION_FAILED",
                            scanned=result["assets"],
                            error_count=result["failed"],
                            result=result,
                        )
                    else:
                        self._mark_job_succeeded(
                            job,
                            scanned=result["assets"],
                            error_count=0,
                            result=result,
                        )
                    job["version"] += 1
                    self._save(job)
                    self.condition.notify_all()
                return
            fast_scan = request.get("kind") == "reindex"
            if fast_scan:
                request["_fast_scan"] = True
            files = self._scan(job_id, attempt, roots, request)
            generation_stats = getattr(files, "generation_stats", None)
            enrich_tasks = (
                list(getattr(files, "enrich_tasks", None) or []) if fast_scan else []
            )
            summary = None
            if enrich_tasks:
                total_units = sum(
                    int(bool(task.get("want_video")))
                    + int(bool(task.get("want_hash")))
                    + int(bool(task.get("want_media_meta")))
                    for task in enrich_tasks
                )
                summary = self._build_enrich_summary(job_id, total_units, attempt)
            # QIN-775：检查点在锁外执行；锁内回读最新记录后推进 phase 并提交。
            self._checkpoint(job_id, attempt)
            with self.condition:
                job = self.store.read()["jobs"][job_id]
                job.update(phase="indexing", scanned=len(files))
                self._save(job)
                if job["error_count"]:
                    cp_err = job.get("_scan_checkpoint") or {}
                    committed_batches = int(cp_err.get("committed_batches") or 0)
                    if committed_batches > 0:
                        _error(
                            503,
                            "INDEX_FILE_ERRORS",
                            f"扫描存在不可读取文件，已停止后续提交（此前已安全落盘 {committed_batches} 个健康批次，修复后重试可复用）",
                        )
                    _error(
                        503,
                        "INDEX_FILE_ERRORS",
                        "扫描存在不可读取文件，未提交不完整索引",
                    )
                # 提交必须与取消/暂停在同一线程锁内线性化：
                # test_commit_wins_cancel_never_reports_cancelled 覆盖该不变量，
                # 不能在提交期间放开任务锁。
                # QIN-723：直接复用 _scan 已读取的轻量基线构造 pre_commit_existing，
                # 避免提交前再次全库加载 readonly_registry_snapshot()。
                pre_commit_existing = {}
                if enrich_tasks:
                    scan_baseline = getattr(files, "baseline", None)
                    if isinstance(scan_baseline, dict):
                        for identity, asset in scan_baseline.items():
                            source_metadata = asset.get("metadata")
                            if not isinstance(source_metadata, dict):
                                source_metadata = {}
                            pre_commit_existing[identity] = {
                                "size_bytes": asset.get("size_bytes"),
                                "modified_at": asset.get("modified_at"),
                                "scan_version": asset.get("scan_version"),
                                "sha256": asset.get("sha256"),
                                "hash_mode": asset.get("hash_mode"),
                                "full_sha256_cache": asset.get("full_sha256_cache"),
                                "duration": asset.get("duration"),
                                "width": asset.get("width"),
                                "height": asset.get("height"),
                                "codec": asset.get("codec"),
                                "metadata": {
                                    field: source_metadata[field]
                                    for field in (
                                        "video_segments",
                                        "video_metadata",
                                        "image_metadata",
                                        "audio_metadata",
                                    )
                                    if field in source_metadata
                                },
                            }
                    else:
                        from gw.asset_registry import repository as repo

                        try:
                            for asset in (
                                repo.readonly_registry_snapshot().get("assets", {}).values()
                            ):
                                if not isinstance(asset, dict):
                                    continue
                                source_metadata = asset.get("metadata")
                                if not isinstance(source_metadata, dict):
                                    source_metadata = {}
                                pre_commit_existing[
                                    (
                                        str(asset.get("root_id") or ""),
                                        str(asset.get("canonical_relpath") or ""),
                                    )
                                ] = {
                                    "size_bytes": asset.get("size_bytes"),
                                    "modified_at": asset.get("modified_at"),
                                    "scan_version": asset.get("scan_version"),
                                    "sha256": asset.get("sha256"),
                                    "hash_mode": asset.get("hash_mode"),
                                    "full_sha256_cache": asset.get("full_sha256_cache"),
                                    "duration": asset.get("duration"),
                                    "width": asset.get("width"),
                                    "height": asset.get("height"),
                                    "codec": asset.get("codec"),
                                    "metadata": {
                                        field: source_metadata[field]
                                        for field in (
                                            "video_segments",
                                            "video_metadata",
                                            "image_metadata",
                                            "audio_metadata",
                                        )
                                        if field in source_metadata
                                    },
                                }
                        except Exception:
                            pre_commit_existing = {}
                job["_enrich_commit_options"] = {
                    "enrich_pending": bool(enrich_tasks)
                }
                try:
                    result = self._commit(job, files, generation_stats)
                finally:
                    job.pop("_enrich_commit_options", None)
                if enrich_tasks:
                    cp_committed = dict(job.get("_scan_checkpoint") or {})
                    prev_indexed = int(cp_committed.get("committed_indexed") or 0)
                    prev_updated = int(cp_committed.get("committed_updated") or 0)
                    merged_indexed = max(prev_indexed, int(result.get("indexed") or 0))
                    merged_updated = max(prev_updated, int(result.get("updated") or 0))
                    cp_committed["roots_fingerprint"] = str(job.get("_fingerprint") or "")
                    cp_committed["snapshot_committed"] = True
                    cp_committed["committed_indexed"] = merged_indexed
                    cp_committed["committed_updated"] = merged_updated
                    result["indexed"] = merged_indexed
                    result["updated"] = merged_updated
                    job["_scan_checkpoint"] = cp_committed
                    job.update(phase="indexed", result=result, enrich=dict(summary))
                else:
                    self._mark_job_succeeded(
                        job,
                        result=result,
                        scanned=len(files),
                    )
                job["version"] += 1
                self._save(job)
                # QIN-652（PM 确认）：登记 settle 提前到快照提交后，用户立即
                # 可进库；后台富化异常不回滚已入库条目。
                registration = job.get("_resource_folder_registration") or {}
                if registration.get("operation_id"):
                    self._settle_resource_folder_registration(
                        str(registration["operation_id"]), committed=True
                    )
                self.condition.notify_all()
            if not enrich_tasks:
                return
            # QIN-775：检查点在锁外执行；锁内只回读最新记录后落盘。
            self._checkpoint(job_id, attempt)
            with self.condition:
                job = self.store.read()["jobs"][job_id]
                job.update(phase="enriching")
                self._save(job)
                self.condition.notify_all()
            result = self._enrich(
                job, files, enrich_tasks, result, summary, pre_commit_existing
            )
            enrich_summary = (
                result.get("enrich") if isinstance(result.get("enrich"), dict) else {}
            )
            try:
                enrich_pending_count = int(enrich_summary.get("pending") or 0)
            except (TypeError, ValueError):
                enrich_pending_count = 0
            # AC2：只要富化标记中断或仍有 pending，就不得报 succeeded。
            interrupted = (
                enrich_summary.get("interrupted") is True
                or enrich_pending_count > 0
            )
            # QIN-781 R1（B1）：正常中断路径已由 _persist_enrich_interrupt 落盘并记
            # 日志；仅当现场缺失在此兜底补齐时才补记一行，避免重复日志。
            interrupt_logged = isinstance(summary.get("interrupt_detail"), dict)
            if interrupted and not interrupt_logged:
                # QIN-781：中断现场必须齐备；缺失时按已知原因补齐再落盘。
                _enrich_stamp_interrupt(
                    summary,
                    reason=_enrich_interrupt_reason_label(
                        summary.get("interrupt_reason") or "stalled"
                    ),
                    attempt=attempt,
                )
            if not interrupted:
                result["auto_video_descriptions"] = self._enqueue_auto_video_descriptions(
                    job, files, enrich_tasks, pre_commit_existing
                )
            # QIN-775：检查点在锁外执行；锁内只回读最新记录后落盘终态。
            self._checkpoint(job_id, attempt)
            with self.condition:
                job = self.store.read()["jobs"][job_id]
                if interrupted:
                    job.update(
                        status="interrupted",
                        phase="interrupted",
                        result=result,
                        scanned=len(files),
                        error_code="INDEX_ENRICH_INTERRUPTED",
                        enrich=dict(summary),
                    )
                else:
                    self._mark_job_succeeded(
                        job,
                        result=result,
                        scanned=len(files),
                        enrich=dict(summary),
                    )
                job["version"] += 1
                self._save(job)
                self.condition.notify_all()
            if interrupted and not interrupt_logged:
                _log_enrich_interrupt(job_id, summary.get("interrupt_detail"))
        except _Stopped:
            return
        except Exception as exc:
            # QIN-778：异常收敛为 interrupted/failed 前先落一条堆栈，避免状态里只有
            # error_code 而无从诊断（例如子线程解码异常导致的中途失败）。
            _LIFECYCLE_LOG.exception("索引任务执行异常：job=%s attempt=%s", job_id, attempt)
            with self.condition:
                if storage.data_root().resolve() != self.root:
                    return
                job = self.store.read()["jobs"].get(job_id)
                if not job or job["attempt"] != attempt or job["status"] in TERMINAL:
                    return
                # 注册表已提交而任务状态落盘失败时，以同事务收据为准。
                receipt = self._receipt_from_registry(job)
                enrich_interrupted = False
                exception_detail = None
                if isinstance(receipt, dict) and receipt.get("enrich_pending"):
                    # 富化阶段异常：收据只是快照态，如实标注未补齐，不伪造完成。
                    # QIN-717：未完成富化必须收敛为可续跑的 interrupted，而不是
                    # 让「有收据」的旧口径把任务投影成 succeeded。
                    receipt = dict(receipt)
                    receipt.pop("enrich_pending", None)
                    job_enrich = job.get("enrich") if isinstance(job.get("enrich"), dict) else {}
                    run_summary = locals().get("summary")
                    # QIN-781 R1（S3）：_enrich 异常分支已把本趟部分进展现场落盘到
                    # job.enrich（同 attempt 的 interrupt_detail）时以它为准，避免
                    # 被快照收据里的初始 enrich 覆盖；其余情况保持原优先级。
                    job_enrich_current = (
                        isinstance(job_enrich.get("interrupt_detail"), dict)
                        and int(job_enrich["interrupt_detail"].get("attempt") or 0)
                        == int(attempt or 0)
                    )
                    # QIN-781 R2（S2）：进度落盘失败（B4）叠加内部异常时，job.enrich
                    # 可能仍是初始摘要；同 attempt 的内存 summary 已带 interrupt_detail
                    # 与部分进展，优先采用它，避免退化。
                    run_summary_current = (
                        isinstance(run_summary, dict)
                        and isinstance(run_summary.get("interrupt_detail"), dict)
                        and int(run_summary["interrupt_detail"].get("attempt") or 0)
                        == int(attempt or 0)
                    )
                    enrich = dict(
                        (job_enrich if job_enrich_current else None)
                        or (run_summary if run_summary_current else None)
                        or receipt.get("enrich")
                        or (run_summary if isinstance(run_summary, dict) else None)
                        or job_enrich
                        or {}
                    )
                    # QIN-781：优先取 _enrich 异常分支落盘的本趟现场（含心跳停滞秒数）。
                    detail = None
                    for candidate in (
                        job_enrich.get("interrupt_detail"),
                        enrich.get("interrupt_detail"),
                    ):
                        if (
                            isinstance(candidate, dict)
                            and int(candidate.get("attempt") or 0) == int(attempt)
                        ):
                            detail = candidate
                            break
                    if detail is None:
                        detail = _enrich_interrupt_detail(
                            enrich,
                            reason="exception",
                            attempt=int(attempt or 0),
                            heartbeat_age_seconds=_enrich_age_seconds_since(
                                (job_enrich or enrich).get("last_progress_at")
                            ),
                        )
                    enrich["interrupted"] = True
                    enrich["interrupt_reason"] = "exception"
                    enrich["interrupt_detail"] = detail
                    exception_detail = detail
                    receipt["enrich"] = enrich
                    enrich_interrupted = True
                if enrich_interrupted:
                    job.update(
                        status="interrupted",
                        phase="interrupted",
                        result=receipt,
                        error_code="INDEX_ENRICH_INTERRUPTED",
                        enrich=enrich,
                    )
                elif receipt:
                    self._mark_job_succeeded(job, result=receipt)
                elif self.closed:
                    job.update(
                        status="interrupted",
                        phase="interrupted",
                        result=receipt,
                        error_code=(
                            exc.code
                            if isinstance(exc, CleanroomException)
                            else "INDEX_PROCESS_INTERRUPTED"
                        ),
                    )
                else:
                    error_code = (
                        exc.code
                        if isinstance(exc, CleanroomException)
                        else "INDEX_EXECUTION_FAILED"
                    )
                    self._mark_job_failed(
                        job,
                        error_code=error_code,
                        result=receipt,
                    )
                job["version"] += 1
                # 恢复时只相信注册表收据，禁止重新提交。
                with suppress(Exception):
                    self._save(job)
                if exception_detail is not None:
                    _log_enrich_interrupt(job_id, exception_detail)
                registration = job.get("_resource_folder_registration") or {}
                if registration.get("operation_id"):
                    with suppress(Exception):
                        self._settle_resource_folder_registration(
                            str(registration["operation_id"]), committed=bool(receipt)
                        )

    def _children(self, job_id, attempt, folder, root, *, hash_files=False, resolved_root=None):
        # 目录项枚举与元数据读取共享一次检查点，paused 后不继续读取新条目。
        # QIN-775：检查点在锁外执行（可能触发整库根快照构建）。
        self._checkpoint(job_id, attempt)
        with self.condition:
            resolved_folder = folder.resolve()
            if resolved_root is None:
                resolved_root = root.resolve()
            mapped_drive_path = storage._is_network_path(str(folder))
            inside_resolved_root = (
                resolved_folder == resolved_root
                or resolved_folder.is_relative_to(resolved_root)
            )
            if (
                (resolved_folder != folder.absolute() and not mapped_drive_path)
                or not inside_resolved_root
            ):
                _error(403, "INDEX_PATH_CHANGED", "扫描目录已改变")
            iterator = os.scandir(folder)
        try:
            while True:
                self._hot_checkpoint(job_id, attempt)
                with self.condition:
                    try:
                        child = next(iterator)
                    except StopIteration:
                        break
                    try:
                        # 哈希流程需要真实 inode/dev 与打开句柄比对；普通扫描使用
                        # DirEntry 的枚举元数据，避免每个 NAS 文件再单独 lstat。
                        info = (
                            Path(child.path).lstat()
                            if hash_files
                            else child.stat(follow_symlinks=False)
                        )
                        is_symlink = child.is_symlink()
                        stat_error = None
                    except OSError as exc:
                        info = None
                        is_symlink = False
                        stat_error = exc
                yield child, info, is_symlink, stat_error
        finally:
            iterator.close()

    def _hash(
        self,
        job_id,
        attempt,
        path,
        expected,
        chunk_bytes=1024 * 1024,
        heartbeat=None,
    ):
        """完整 sha256；分块大小可由富化通道按位置参数放宽，防篡改三件套不变。

        QIN-717：富化通道传入 ``heartbeat`` 时按 chunk 上报真实读盘进展，
        大文件哈希耗时超过看门狗阈值也不会被误判 stalled。
        """
        self._checkpoint(job_id, attempt)
        with self.condition:
            # 与 scandir 分支一致：映射盘上 resolve() 返回 UNC 而 absolute() 保留
            # 盘符，形态差本身不代表路径被篡改，故网络路径不按形态判失败。
            # 真实变更仍由下方打开句柄后的 inode/dev/size 比对失败关闭。
            if (
                path.resolve() != path.absolute()
                and not storage._is_network_path(str(path))
            ):
                _error(403, "INDEX_PATH_CHANGED", "摘要源路径已改变")
            handle = path.open("rb")
            actual = os.fstat(handle.fileno())
            if (actual.st_ino, actual.st_dev, actual.st_size) != (
                expected.st_ino,
                expected.st_dev,
                expected.st_size,
            ):
                handle.close()
                _error(409, "INDEX_FILE_CHANGED", "摘要源文件已改变")
        digest = hashlib.sha256()
        try:
            while True:
                # QIN-775：检查点在锁外执行，避免整库根快照构建阻塞其他 worker。
                self._checkpoint(job_id, attempt)
                with self.condition:
                    chunk = handle.read(chunk_bytes)
                if not chunk:
                    break
                if heartbeat is not None:
                    heartbeat.beat()
                digest.update(chunk)
            final = os.fstat(handle.fileno())
            if (final.st_size, final.st_mtime_ns) != (
                expected.st_size,
                expected.st_mtime_ns,
            ):
                _error(409, "INDEX_FILE_CHANGED", "摘要计算期间文件已改变")
        finally:
            handle.close()
        return digest.hexdigest()

    def _sampled_hash(self, job_id, attempt, path, expected, heartbeat=None):
        """超限文件采样哈希：首尾 4MiB + 长度（QIN-561 基线口径，QIN-564）。

        完整 sha256 对 >512MiB 文件代价过高；采样值经域分离前缀 + 定长
        长度编码参与摘要，与完整 sha256 不共摘要空间，查重组不会把两种
        模式交叉误配。同大小文件间「大小不同必然内容不同」，采样分组
        只在真实同内容副本间命中（首尾相同、中间不同的理论假阳性为
        采样哈希的已知限制，与 QIN-561 基线工具同口径）。

        防篡改三件套与 _hash 一致：形态差 + 网络路径豁免（QIN-466 口径）、
        打开句柄后 ino/dev/size 比对、摘要后 size/mtime_ns 终检。
        """
        self._checkpoint(job_id, attempt)
        with self.condition:
            if (
                path.resolve() != path.absolute()
                and not storage._is_network_path(str(path))
            ):
                _error(403, "INDEX_PATH_CHANGED", "摘要源路径已改变")
            handle = path.open("rb")
            actual = os.fstat(handle.fileno())
            if (actual.st_ino, actual.st_dev, actual.st_size) != (
                expected.st_ino,
                expected.st_dev,
                expected.st_size,
            ):
                handle.close()
                _error(409, "INDEX_FILE_CHANGED", "摘要源文件已改变")
        digest = hashlib.sha256()
        digest.update(_SAMPLED_HASH_DOMAIN)
        digest.update(struct.pack("<Q", expected.st_size))
        size = expected.st_size
        try:
            for offset in (0, max(0, size - _HASH_SAMPLE_BYTES)):
                handle.seek(offset)
                # QIN-775：检查点在锁外执行。
                self._checkpoint(job_id, attempt)
                sample = handle.read(_HASH_SAMPLE_BYTES)
                if heartbeat is not None:
                    heartbeat.beat()
                digest.update(sample)
            final = os.fstat(handle.fileno())
            if (final.st_size, final.st_mtime_ns) != (
                expected.st_size,
                expected.st_mtime_ns,
            ):
                _error(409, "INDEX_FILE_CHANGED", "摘要计算期间文件已改变")
        finally:
            handle.close()
        return digest.hexdigest()

    def _content_fingerprint(self, job_id, attempt, path, expected):
        """QIN-721 轻量内容采样指纹：大小 + 头/中/尾小块（只读、防篡改）。

        与全量 sha256 / 超限采样哈希使用不同域分离前缀，不参与查重摘要口径；
        打开句柄后与读取结束后两次 fstat 校验，绝不写入源文件。
        """
        size = int(expected.st_size)
        # QIN-775：检查点在锁外执行。
        self._hot_checkpoint(job_id, attempt)
        with self.condition:
            if (
                path.resolve() != path.absolute()
                and not storage._is_network_path(str(path))
            ):
                _error(403, "INDEX_PATH_CHANGED", "指纹源路径已改变")
            handle = path.open("rb")
            actual = os.fstat(handle.fileno())
            if (actual.st_ino, actual.st_dev, actual.st_size) != (
                expected.st_ino,
                expected.st_dev,
                expected.st_size,
            ):
                handle.close()
                _error(409, "INDEX_FILE_CHANGED", "指纹源文件已改变")
        digest = hashlib.sha256()
        digest.update(_CONTENT_FINGERPRINT_DOMAIN)
        digest.update(struct.pack("<Q", size))
        try:
            for offset, length in _content_fingerprint_layout(size):
                digest.update(struct.pack("<Q", offset))
                digest.update(struct.pack("<Q", length))
                if length <= 0:
                    continue
                handle.seek(offset)
                sample = handle.read(length)
                if len(sample) != length:
                    _error(409, "INDEX_FILE_CHANGED", "指纹采样读取长度不一致")
                digest.update(sample)
            final = os.fstat(handle.fileno())
            if (final.st_size, final.st_mtime_ns) != (
                expected.st_size,
                expected.st_mtime_ns,
            ):
                _error(409, "INDEX_FILE_CHANGED", "指纹计算期间文件已改变")
        finally:
            handle.close()
        return digest.hexdigest()

    def _scan(self, job_id, attempt, roots, request):
        from gw.asset_registry import repository as repo

        files = []
        entries = 0
        # QIN-652：_run 只在 request 副本上注入 _fast_scan，快扫阶段跳过视频
        # 探测与哈希；直接调用 _scan 的既有测试与 sync 分支默认 False，单阶段
        # 语义原样保留。富化任务清单挂在 _ScanFiles 上，绝不序列化进注册表。
        fast_scan = bool(request.get("_fast_scan"))
        enrich_tasks = []
        scan_paths = {}
        # QIN-600：只在重建索引时读生成元数据；sync 只做差集统计，不碰文件内容。
        want_generation = request.get("kind") == "reindex"
        fingerprint_unavailable = 0
        generation_stats = {
            "scanned_images": 0,
            "with_metadata": 0,
            "warnings": 0,
            "truncated": 0,
            # QIN-601：带 `generation.comfyui` 标记的图片数（可复核）。
            "comfyui_tagged": 0,
        }
        progress_saved_at = time.monotonic()
        configured_exclusion_roots, custom_cache_base = (
            repo._index_scan_exclusion_configuration()
        )
        scopes = request.get("scopes") or [
            {"root_id": root_id, "prefix": "", "storage_root_id": root_id}
            for root_id in request["roots"]
        ]
        scan_data_root_init = getattr(self, "root", None) or repo._index_scan_runtime_data_root()
        scoped_root_ids_all = [str(s["root_id"]) for s in scopes if s.get("root_id")]
        baseline_root_key = (
            self._root_snapshot_key()
            if getattr(self, "root", None) is not None
            else None
        )
        # QIN-775：根快照键不再随整库内容变化，扫描期「别人写过注册表」改用内容
        # 序列单独判定，保住 QIN-723 的 generation 回填契约。
        baseline_change_seq = (
            self._current_change_seq()
            if getattr(self, "root", None) is not None
            else None
        )
        baseline: dict[tuple[str, str], dict[str, Any]] = {}
        if want_generation:
            try:
                baseline = repo.read_scan_baseline(
                    scoped_root_ids_all, data_root=scan_data_root_init
                )
            except Exception:
                baseline = {}
        store_obj = getattr(self, "store", None)
        with self.condition:
            initial_job = (
                store_obj.read()["jobs"].get(job_id)
                if store_obj is not None
                else None
            )
            resume_scanned_floor = int((initial_job or {}).get("scanned") or 0)
            has_registration = bool((initial_job or {}).get("_resource_folder_registration"))
            job_fingerprint = str((initial_job or {}).get("_fingerprint") or "")
        from gw.asset_registry import store as registry_store

        sqlite_active = (
            store_obj is not None
            and scan_data_root_init is not None
            and registry_store.read_change_seq(
                Path(scan_data_root_init) / registry_store.REGISTRY_DB_FILENAME
            )
            is not None
        )
        allow_incremental_batches = (
            fast_scan and want_generation and not has_registration and sqlite_active
        )
        scan_batch_size = _configured_scan_batch_size()
        dirty_batch: list[dict[str, Any]] = []
        committed_in_scan: set[tuple[str, str]] = set()
        for scope in scopes:
            root_id = scope["root_id"]
            root = roots[root_id]
            prefix = scope.get("prefix") or ""
            scan_path = scope.get("scan_path")
            scan_root = (
                Path(scan_path)
                if scan_path is not None
                else root.joinpath(*Path(prefix or ".").parts)
            )
            boundary = scan_root if scan_path is not None else root
            # QIN-775：检查点在锁外执行（可能触发整库根快照构建）。
            self._checkpoint(job_id, attempt)
            with self.condition:
                try:
                    scan_root_resolved = scan_root.resolve(strict=True)
                    root_resolved = root.resolve(strict=True) if scan_path is None else None
                except (OSError, RuntimeError, ValueError):
                    scan_root_resolved = None
                    root_resolved = None
                mapped_drive_path = storage._is_network_path(str(scan_root))
                if (
                    not scan_root.is_dir()
                    or scan_root_resolved is None
                    or (
                        scan_path is not None
                        and scan_root_resolved != scan_root.absolute()
                    )
                    or (
                        scan_path is None
                        and (
                            root_resolved is None
                            or not (
                                scan_root_resolved == root_resolved
                                or scan_root_resolved.is_relative_to(root_resolved)
                            )
                            or (
                                scan_root_resolved != scan_root.absolute()
                                and not mapped_drive_path
                            )
                        )
                    )
                ):
                    _error(
                        503,
                        "INDEX_ROOT_UNAVAILABLE",
                        "索引来源目录不可用",
                        data_status="not_integrated",
                        unavailable=True,
                    )
            scan_data_root = getattr(self, "root", None) or repo._index_scan_runtime_data_root()
            purging_ids, purging_keys = repo._purging_root_ids_and_keys(data_root=scan_data_root)
            removed_ids = repo._removed_root_ids(data_root=scan_data_root) if scan_data_root is not None else set()
            if (
                root_id in purging_ids
                or root_id in removed_ids
                or str(scope.get("storage_root_id") or "") in (purging_ids | removed_ids)
                or repo._path_within_any_key(scan_root_resolved, purging_keys)
            ):
                continue
            exclusion_roots = repo._index_scan_exclusions_for_scope(
                scan_root_resolved,
                configured_exclusion_roots,
                custom_cache_base,
            )
            if repo._index_scan_scope_is_excluded(
                scan_root_resolved, prefix, exclusion_roots
            ):
                continue
            pending = [scan_root]
            while pending:
                folder = pending.pop()
                for child, info, is_symlink, stat_error in self._children(
                    job_id,
                    attempt,
                    folder,
                    boundary,
                    hash_files=request["hash_files"],
                    resolved_root=(
                        scan_root_resolved if scan_path is not None else root_resolved
                    ),
                ):
                    entries += 1
                    if entries > MAX_ENTRIES:
                        _error(413, "INDEX_SCAN_LIMIT", "扫描目录项数量超过上限")
                    try:
                        if stat_error is not None:
                            raise stat_error
                        if info is None:
                            continue
                        if is_symlink or getattr(info, "st_file_attributes", 0) & 0x400:
                            continue
                        path = Path(child.path)
                        if stat.S_ISDIR(info.st_mode):
                            if repo._index_scan_directory_is_excluded(
                                path, exclusion_roots
                            ) or repo._path_within_any_key(path, purging_keys):
                                continue
                            pending.append(path)
                            continue
                        if repo._index_scan_file_name_is_excluded(path.name):
                            continue
                        if not stat.S_ISREG(info.st_mode):
                            continue
                        if len(files) >= request["max_files"]:
                            _error(413, "INDEX_SCAN_LIMIT", "扫描文件数量超过上限")
                        relative_path = path.relative_to(boundary).as_posix()
                        display_path = (
                            "/".join(
                                part
                                for part in (prefix, relative_path)
                                if part and part != "."
                            )
                            if scan_path is not None
                            else relative_path
                        )
                        item = {
                            "root_id": root_id,
                            "storage_root_id": scope.get("storage_root_id")
                            or root_id,
                            "display_path": display_path,
                            "canonical_relpath": storage.canonical_relpath(display_path),
                            "name": path.name,
                            "size_bytes": info.st_size,
                            # QIN-539：索引期就落盘文件修改时间，读取时不必再 stat。
                            "modified_at": time.strftime(
                                "%Y-%m-%dT%H:%M:%SZ", time.gmtime(info.st_mtime)
                            ),
                            # QIN-652 返工：落盘版本指纹，供下次 reindex 判定
                            # 「内容未变」与富化批次校验版本，避免同秒等长改写
                            # 复用过期哈希/镜头数据。
                            "scan_version": _file_version(info),
                        }
                        identity = (root_id, item["canonical_relpath"])
                        base_record = baseline.get(identity) if want_generation else None
                        unchanged_in_baseline = (
                            base_record is not None
                            and _same_file_version(
                                base_record.get("scan_version"), item["scan_version"]
                            )
                        )
                        base_meta = (
                            base_record.get("metadata")
                            if isinstance(base_record, dict)
                            and isinstance(base_record.get("metadata"), dict)
                            else {}
                        )
                        backfill_needed = False
                        if path.suffix.lower() == ".cube":
                            if unchanged_in_baseline and "lut" in base_meta:
                                item["kind"] = "lut"
                                item["metadata"] = {"lut": base_meta["lut"]}
                            else:
                                from gw.asset_registry.lut_cube import (
                                    LutCubeError,
                                    parse_lut_cube_file,
                                )

                                try:
                                    item["kind"] = "lut"
                                    item["metadata"] = {
                                        "lut": parse_lut_cube_file(path)
                                    }
                                    if unchanged_in_baseline:
                                        backfill_needed = True
                                except LutCubeError as exc:
                                    _error(422, exc.code, str(exc))
                        if path.suffix.lower() in VIDEO_SUFFIXES and not fast_scan:
                            video_metadata, duration = _video_index_data(path)
                            item["metadata"] = video_metadata
                            if duration is not None:
                                item["duration"] = duration
                            # 详情面板读顶层字段；与富化批次同一投影口径。
                            item.update(video_detail_fields(video_metadata))
                        elif not fast_scan and path.suffix.lower() in IMAGE_PROBE_SUFFIXES:
                            image_data = _image_index_data(path)
                            item.setdefault("metadata", {}).update(image_data["metadata"])
                            item.update(image_detail_fields(item["metadata"]))
                        elif not fast_scan and path.suffix.lower() in AUDIO_PROBE_SUFFIXES:
                            audio_data = _audio_index_data(path)
                            item.setdefault("metadata", {}).update(audio_data["metadata"])
                            if audio_data.get("duration") is not None:
                                item["duration"] = audio_data["duration"]
                            item.update(audio_detail_fields(item["metadata"]))
                        if want_generation and generation_metadata.is_supported_image(
                            path
                        ):
                            # QIN-600：只读元数据段（不解码像素）。失败只计 warning，
                            # 不影响该文件入库；文件不可读的 OSError 仍走下方既有
                            # error_count 路径。无元数据时不写该键（AC4）。
                            # QIN-723：保留既有 generation 提取与补齐/并发写合并契约，
                            # 不因基线命中跳过 extract_generation。
                            generation, warnings = (
                                generation_metadata.extract_generation(path)
                            )
                            generation_stats["scanned_images"] += 1
                            generation_stats["warnings"] += warnings
                            if generation is not None:
                                item.setdefault("metadata", {})[
                                    "generation"
                                ] = generation
                                generation_stats["with_metadata"] += 1
                                if generation.get("comfyui"):
                                    generation_stats["comfyui_tagged"] += 1
                                if generation.get("truncated"):
                                    generation_stats["truncated"] += 1
                                if unchanged_in_baseline and (
                                    base_meta.get("generation") != generation
                                    or (
                                        baseline_root_key is not None
                                        and self._root_snapshot_key()
                                        != baseline_root_key
                                    )
                                    or (
                                        baseline_change_seq is not None
                                        and self._current_change_seq()
                                        != baseline_change_seq
                                    )
                                ):
                                    backfill_needed = True
                        if want_generation:
                            reused_fp = (
                                base_record.get(CONTENT_FINGERPRINT_FIELD)
                                if unchanged_in_baseline
                                and isinstance(base_record, dict)
                                else None
                            )
                            if isinstance(reused_fp, str) and reused_fp:
                                item[CONTENT_FINGERPRINT_FIELD] = reused_fp
                            else:
                                # QIN-721：重建索引时记录轻量内容采样指纹，供跨根搬家/
                                # 拷贝到 NAS 后反查已富化资产；只读采样，失败安全回退
                                # 正常富化（不把源盘不可读升级为整单失败）。
                                try:
                                    computed_fp = self._content_fingerprint(
                                        job_id, attempt, path, info
                                    )
                                    item[CONTENT_FINGERPRINT_FIELD] = computed_fp
                                    if unchanged_in_baseline and computed_fp:
                                        backfill_needed = True
                                except OSError:
                                    fingerprint_unavailable += 1
                                except CleanroomException as exc:
                                    if exc.code != "INDEX_FILE_CHANGED":
                                        raise
                                    fingerprint_unavailable += 1
                        if request["hash_files"] and not fast_scan:
                            # QIN-564：超限文件不再 413 fail-fast 整单失败，
                            # 改走首尾 4MiB + 长度的采样哈希并诚实标记 hash_mode。
                            if info.st_size > _HASH_LIMIT_BYTES:
                                item["sha256"] = self._sampled_hash(
                                    job_id, attempt, path, info
                                )
                                item["hash_mode"] = HASH_MODE_SAMPLED
                            else:
                                item["sha256"] = self._hash(job_id, attempt, path, info)
                                item["hash_mode"] = HASH_MODE_FULL
                                from gw.asset_registry.dedup_confirm import (
                                    build_full_sha256_cache,
                                )

                                item["full_sha256_cache"] = build_full_sha256_cache(
                                    item["sha256"],
                                    info,
                                    source="index_full",
                                )
                    except OSError:
                        # QIN-775：检查点在锁外执行并返回最新任务快照；锁内累加错误计数。
                        job = self._checkpoint(job_id, attempt)
                        with self.condition:
                            job["error_count"] += 1
                            self._save(job)
                            if job["error_count"] >= 100:
                                _error(
                                    503, "INDEX_FILE_ERRORS", "不可读取文件数量超过上限"
                                )
                    else:
                        files.append(item)
                        if fast_scan:
                            scan_paths[identity] = path
                        if allow_incremental_batches and (not unchanged_in_baseline or backfill_needed):
                            dirty_batch.append(item)
                            if len(dirty_batch) >= scan_batch_size:
                                # QIN-775：检查点在锁外执行，flush 不再与整库快照构建争锁。
                                # QIN-813：增量批提交与检查点落盘置于文件读取 except OSError 之外，
                                # 避免状态盘持续写失败被误吞为素材文件不可读（INDEX_FILE_ERRORS）。
                                live_job = self._checkpoint(job_id, attempt)
                                can_flush = int(live_job.get("error_count") or 0) == 0
                                if can_flush:
                                    target_scanned = max(resume_scanned_floor, len(files))
                                    batch_res = self._commit_scan_batch_incremental(
                                        live_job,
                                        dirty_batch,
                                        scan_paths=scan_paths,
                                        data_root=scan_data_root,
                                        scanned_count=target_scanned,
                                        roots_fingerprint=job_fingerprint,
                                    )
                                    if batch_res is not None:
                                        flushed_count = len(dirty_batch)
                                        for flushed_item in dirty_batch:
                                            flushed_id = (
                                                flushed_item["root_id"],
                                                flushed_item["canonical_relpath"],
                                            )
                                            committed_in_scan.add(flushed_id)
                                            baseline[flushed_id] = dict(flushed_item)
                                        dirty_batch = []
                                        if baseline_root_key is not None:
                                            baseline_root_key = self._root_snapshot_key()
                                        if baseline_change_seq is not None:
                                            baseline_change_seq = self._current_change_seq()
                                        if not batch_res.get("_checkpoint_recorded"):
                                            self._record_incremental_batch_checkpoint(
                                                job_id,
                                                attempt,
                                                batch_res,
                                                batch_item_count=flushed_count,
                                                scanned_count=target_scanned,
                                                roots_fingerprint=job_fingerprint,
                                            )
                                        self._checkpoint(job_id, attempt)
                                    else:
                                        dirty_batch = []
                                        allow_incremental_batches = False
                        suffix_lower = path.suffix.lower()
                        want_video = suffix_lower in VIDEO_SUFFIXES
                        media_meta_kind = (
                            "image"
                            if suffix_lower in IMAGE_PROBE_SUFFIXES
                            else ("audio" if suffix_lower in AUDIO_PROBE_SUFFIXES else None)
                        )
                        want_media_meta = media_meta_kind is not None
                        want_hash = bool(request["hash_files"])
                        # 只有确实需要后台重活的文件才进富化清单：非哈希、
                        # 非视频/图片/音频的纯快扫保持单阶段一次提交语义。
                        if fast_scan and (want_video or want_hash or want_media_meta):
                            enrich_tasks.append(
                                {
                                    "index": len(files) - 1,
                                    "path": str(path),
                                    "stat": info,
                                    "root_id": root_id,
                                    "storage_root_id": item["storage_root_id"],
                                    "canonical_relpath": item["canonical_relpath"],
                                    "display_path": display_path,
                                    "name": item["name"],
                                    "size_bytes": info.st_size,
                                    "modified_at": item["modified_at"],
                                    "want_video": want_video,
                                    "want_hash": want_hash,
                                    "want_media_meta": want_media_meta,
                                    "media_meta_kind": media_meta_kind,
                                }
                            )
                        now = time.monotonic()
                        if (
                            len(files) % PROGRESS_BATCH_SIZE == 0
                            or now - progress_saved_at >= PROGRESS_MIN_INTERVAL_SECONDS
                        ):
                            # 进度落盘是尽力而为：状态盘用 tmp + os.replace 原子写入，
                            # Windows 上若恰有并发读取（轮询进度）正在打开目标文件，
                            # 替换会抛 PermissionError。这里跳过本个节流点、下一批继续，
                            # 绝不把状态盘抖动算成素材文件不可读而整单失败（INDEX_FILE_ERRORS）。
                            with suppress(OSError):
                                # QIN-775：检查点在锁外执行并返回最新任务快照；锁内只
                                # 更新扫描进度后落盘（保持既有 _checkpoint 桩契约）。
                                job = self._hot_checkpoint(job_id, attempt)
                                with self.condition:
                                    job["scanned"] = max(resume_scanned_floor, len(files))
                                    self._save_progress(job)
                            progress_saved_at = now
                        if (
                            SCAN_THROTTLE_SECONDS > 0
                            and len(files) % SCAN_THROTTLE_EVERY == 0
                        ):
                            time.sleep(SCAN_THROTTLE_SECONDS)
        scanned = _ScanFiles(files)
        scanned.generation_stats = generation_stats
        scanned.enrich_tasks = enrich_tasks
        scanned.scan_paths = scan_paths if fast_scan else None
        scanned.fingerprint_unavailable = fingerprint_unavailable
        scanned.baseline = baseline if want_generation else None
        scanned.dirty_tail = dirty_batch if allow_incremental_batches else None
        scanned.committed_in_scan = committed_in_scan if allow_incremental_batches else None
        scanned.allow_final_tx = allow_incremental_batches
        return scanned

    def _commit(self, job, files, generation_stats=None):
        """原子提交扫描结果（既有入口，签名与语义保持三参数不变）。

        QIN-652：后台富化批次走 ``_commit_items`` 而非 ``_commit``，使既有
        「一次索引任务一次提交」契约（含对 ``_commit`` 的 monkeypatch 计数）
        不被批次增量落盘打破。
        QIN-723：SQLite 激活且无登记回滚需求的 reindex 快扫走行级尾批 + 汇总收据
        提交 ``_commit_scan_final_tx``，避免 247k 库终态再次触发全库加载。
        """
        options = job.get("_enrich_commit_options") or {}
        result = None
        if (
            job.get("_request", {}).get("kind") == "reindex"
            and not job.get("_resource_folder_registration")
            and getattr(files, "allow_final_tx", False)
        ):
            result = self._commit_scan_final_tx(job, files, generation_stats, options)
        if result is None:
            result = self._commit_items(job, files, generation_stats, options)
        # 提交已成功；自动预热器会等活动索引任务归零后再重读注册表。
        self._notify_lifecycle_hooks("after_commit")
        return result

    def _validate_tx_roots_and_filter(self, tx, job, items):
        """锁内二次校验允许根、已移出来源与清除墓碑，返回合法条目列表。"""
        from gw.asset_registry import repository as repo

        purging_section = tx.get_section("purging_roots", {})
        purging_raw = purging_section if isinstance(purging_section, dict) else {}
        purging_ids, _ = repo._purging_root_ids_and_keys(
            {"purging_roots": purging_raw}
        )
        commit_data_root = getattr(self, "root", None) or repo._index_scan_runtime_data_root()
        if commit_data_root is not None:
            data_path = Path(commit_data_root)
            removed_ids = repo._extract_removed_root_ids(
                repo._read_json_snapshot_no_lock(data_path / "allowed_roots.json"),
                repo._read_json_snapshot_no_lock(data_path / "storage_settings.json"),
                {"purging_roots": purging_raw},
            )
        else:
            removed_ids = repo._removed_root_ids()
        blocked_ids = purging_ids | removed_ids
        scoped_root_ids = {
            str(s.get("root_id") or "")
            for s in (job.get("_request", {}).get("scopes") or [])
            if s.get("root_id")
        }
        scoped_source_ids = {
            str(s.get("storage_root_id") or "")
            for s in (job.get("_request", {}).get("scopes") or [])
            if s.get("storage_root_id")
        }
        live_root_ids = (
            {storage.root_identity_id(r) for r in storage.allowed_roots()}
            if scoped_root_ids
            else set()
        )
        if (scoped_root_ids | scoped_source_ids) & blocked_ids or (
            scoped_root_ids
            and any(rid not in live_root_ids for rid in scoped_root_ids)
        ):
            _error(403, "INDEX_ROOTS_CHANGED", "允许根或来源配置已移除或正在清除")
        return [
            item
            for item in items
            if str(item.get("root_id") or "") not in blocked_ids
            and str(item.get("storage_root_id") or "") not in blocked_ids
            and (
                not scoped_root_ids
                or str(item.get("root_id") or "") in live_root_ids
            )
        ]

    def _apply_scan_batch_in_tx(
        self,
        tx,
        job,
        batch_items,
        *,
        scan_paths=None,
        data_root=None,
        seq_cache=None,
    ):
        """QIN-723：扫描期增量批与终态尾批共享的 SQLite 行级写入核心。

        统一处理：锁内根校验、legacy 无 root_id 回填/ambiguous/repair_queue、
        非 update_only 版本变化锁内 lstat 复核、数值序列分配、revision 递增、
        轻量检索文档幂等 upsert（异常关闭 search engine）。
        """
        from gw.asset_registry import repository as repo

        valid_items = self._validate_tx_roots_and_filter(tx, job, batch_items)
        if not valid_items:
            return {"indexed": 0, "updated": 0, "mutated": False}
        by_relpath: dict[str, list[dict]] = {}
        for item in valid_items:
            by_relpath.setdefault(item["canonical_relpath"], []).append(item)
        repair_queue = tx.get_section("identity_repair_queue", [])
        if not isinstance(repair_queue, list):
            repair_queue = []
        repair_queue_dirty = False
        legacy_complete = bool(job.get("_request", {}).get("legacy_identity_scan_complete"))

        # 第一遍：定位已有记录与 legacy 回填/ambiguous，统计需新建资产数以一次分配序列区间。
        resolved_entries: list[tuple[dict, tuple[str, dict] | None]] = []
        new_count = 0
        handled_legacy_relpaths: set[str] = set()
        for item in valid_items:
            root_id = item["root_id"]
            canonical_relpath = item["canonical_relpath"]
            found = tx.find_asset_by_identity(root_id, canonical_relpath)
            if found is None and canonical_relpath not in handled_legacy_relpaths:
                handled_legacy_relpaths.add(canonical_relpath)
                unidentified = [
                    (aid, rec)
                    for aid, rec in tx.find_assets_by_relpath(canonical_relpath)
                    if isinstance(rec, dict) and not rec.get("root_id")
                ]
                if unidentified:
                    matches = by_relpath.get(canonical_relpath) or []
                    if legacy_complete and len(matches) == 1:
                        last_bound = None
                        for aid, rec in unidentified:
                            rec["root_id"] = root_id
                            rec["storage_root_id"] = item.get("storage_root_id")
                            rec["canonical_relpath"] = canonical_relpath
                            tx.upsert_asset(aid, rec)
                            last_bound = (aid, rec)
                        found = last_bound
                    else:
                        for aid, rec in unidentified:
                            rec["identity_status"] = "ambiguous"
                            tx.upsert_asset(aid, rec)
                            if aid and aid not in repair_queue:
                                repair_queue.append(aid)
                                repair_queue_dirty = True
            if found is None:
                new_count += 1
            resolved_entries.append((item, found))

        if repair_queue_dirty:
            tx.set_section("identity_repair_queue", repair_queue)

        next_asset_number = (
            repo.allocate_asset_sequence_in_tx(tx, new_count, cache=seq_cache)
            if new_count > 0
            else 0
        )
        added = 0
        updated = 0
        mutated_db = repair_queue_dirty
        search_documents: dict[str, dict] = {}
        for item, found in resolved_entries:
            identity = (item["root_id"], item["canonical_relpath"])
            if found is not None:
                asset_id, existing = found
                item_version = item.get("scan_version")
                version_changed = not _same_file_version(
                    existing.get("scan_version"), item_version
                )
                if version_changed and scan_paths is not None:
                    path = scan_paths.get(identity)
                    try:
                        current_stat = path.lstat() if path is not None else None
                    except OSError:
                        current_stat = None
                    current_version = _file_version(current_stat) if current_stat else {}
                    if isinstance(item_version, dict):
                        for field in ("ino", "dev"):
                            if item_version.get(field) == 0:
                                current_version[field] = 0
                    if (
                        current_stat is None
                        or not stat.S_ISREG(current_stat.st_mode)
                        or getattr(current_stat, "st_file_attributes", 0) & 0x400
                        or not _same_file_version(current_version, item_version)
                    ):
                        continue
                was_lut = existing.get("kind") == "lut"
                changed = _merge_reindexed_fields(
                    existing,
                    item,
                    update_only=False,
                    was_lut=was_lut,
                    version_changed=version_changed,
                    item_version=item_version,
                )
                if changed:
                    existing["updated_at"] = storage.now_iso()
                    updated += 1
                    if asset_id:
                        tx.upsert_asset(asset_id, existing)
                        search_documents[asset_id] = existing
                        mutated_db = True
                continue
            asset_id = f"ast_{next_asset_number:04d}"
            next_asset_number += 1
            asset_kind = item.get("kind", "indexed")
            record = repo._plain_asset(
                asset_id,
                item["name"],
                asset_kind,
                **{k: v for k, v in item.items() if k not in {"name", "kind"}},
            )
            tx.upsert_asset(asset_id, record)
            search_documents[asset_id] = record
            added += 1
            mutated_db = True

        if added > 0 or updated > 0:
            revision_raw = tx.get_section("revision", 1)
            try:
                revision = int(revision_raw)
            except (TypeError, ValueError):
                revision = 1
            tx.set_section("revision", revision + 1)

        if search_documents:
            search_engine = self._get_enrich_search_engine(data_root)
            try:
                repo._upsert_asset_search_documents(
                    search_documents.values(),
                    data_root=data_root,
                    engine=search_engine,
                )
            except BaseException:
                self._close_enrich_search_engine()
                raise

        return {"indexed": added, "updated": updated, "mutated": mutated_db}

    def _wait_inflight_batch_commits_locked(
        self,
        job_ids,
        *,
        timeout: float = 10.0,
    ) -> bool:
        """QIN-813：持 self.condition 有限等待在途增量批提交及其检查点落盘完成。"""
        inflight = getattr(self, "_inflight_batch_commits", None)
        if not inflight:
            return True
        targets = [str(jid) for jid in job_ids if jid]
        if not targets:
            return True
        deadline = time.monotonic() + max(0.0, float(timeout))
        while any(int(inflight.get(jid, 0)) > 0 for jid in targets):
            remaining = deadline - time.monotonic()
            if remaining <= 0:
                return False
            self.condition.wait(min(remaining, 0.2))
        return True

    def _record_incremental_batch_checkpoint(
        self,
        job_id: str,
        attempt: int,
        batch_res: dict[str, Any],
        *,
        batch_item_count: int = 0,
        scanned_count: int | None = None,
        roots_fingerprint: str | None = None,
    ) -> bool:
        """QIN-813：在 self.condition 内原子单调推进增量批检查点与 scanned 并落盘。"""
        if batch_res.get("_checkpoint_recorded"):
            return False
        store_obj = getattr(self, "store", None)
        if store_obj is None:
            return False
        retry_delays = (0.01, 0.02, 0.05)
        with self.condition:
            live_job = store_obj.read()["jobs"].get(job_id)
            if not live_job or live_job.get("attempt") != attempt:
                return False
            cp = dict(live_job.get("_scan_checkpoint") or {})
            if roots_fingerprint is not None:
                cp["roots_fingerprint"] = roots_fingerprint
            elif "roots_fingerprint" not in cp:
                cp["roots_fingerprint"] = str(live_job.get("_fingerprint") or "")
            cp["snapshot_committed"] = bool(cp.get("snapshot_committed"))
            cp["committed_batches"] = int(cp.get("committed_batches") or 0) + 1
            cp["committed_indexed"] = int(cp.get("committed_indexed") or 0) + int(
                batch_res.get("indexed") or 0
            )
            cp["committed_updated"] = int(cp.get("committed_updated") or 0) + int(
                batch_res.get("updated") or 0
            )
            prev_scanned = int(live_job.get("scanned") or 0)
            if scanned_count is not None:
                next_scanned = max(prev_scanned, int(scanned_count))
            else:
                next_scanned = max(prev_scanned, prev_scanned + max(0, int(batch_item_count)))
            live_job["_scan_checkpoint"] = cp
            live_job["scanned"] = next_scanned
            last_err: OSError | None = None
            for retry_idx in range(len(retry_delays) + 1):
                try:
                    self._save(live_job)
                    last_err = None
                    break
                except OSError as exc:
                    last_err = exc
                    if retry_idx < len(retry_delays):
                        time.sleep(retry_delays[retry_idx])
            if last_err is not None:
                _error(
                    503,
                    "INDEX_CHECKPOINT_SAVE_FAILED",
                    f"索引增量批检查点落盘失败：{last_err}",
                )
            batch_res["_checkpoint_recorded"] = True
            return True

    def _commit_scan_batch_incremental(
        self,
        job,
        batch_items,
        *,
        scan_paths=None,
        data_root=None,
        scanned_count=None,
        roots_fingerprint=None,
    ):
        """QIN-723 / QIN-813：扫描期行级增量批落盘（不写终态收据），返回前同步落盘检查点。"""
        from gw.asset_registry import repository as repo

        state_obj = repo.state()
        with self._scan_seq_cache_lock:
            seq_cache = self._scan_seq_cache
        new_seq = None
        execution_context = self._reverify_workspace_context(job)
        context_token = (
            workspace_context.set_execution_context(execution_context)
            if execution_context
            else None
        )
        from gw.asset_registry import store as registry_store

        check_root = data_root or getattr(self, "root", None) or repo._index_scan_runtime_data_root()
        job_id = str(job.get("job_id") or "") if isinstance(job, dict) else ""
        attempt = job.get("attempt") if isinstance(job, dict) else None
        inflight = getattr(self, "_inflight_batch_commits", None)
        inflight_registered = False
        if job_id and inflight is not None:
            with self.condition:
                inflight[job_id] = int(inflight.get(job_id, 0)) + 1
                inflight_registered = True
        res = None
        try:
            try:
                for tx_attempt in range(2):
                    with state_obj.asset_batch_transaction() as tx:
                        if tx is None:
                            sqlite_active = (
                                check_root is not None
                                and registry_store.read_change_seq(
                                    Path(check_root) / registry_store.REGISTRY_DB_FILENAME
                                )
                                is not None
                            )
                            if not sqlite_active:
                                return None
                            if tx_attempt == 0:
                                registry_store.close_cached_writers()
                                continue
                            _error(
                                503,
                                "INDEX_REGISTRY_BUSY",
                                "资产注册表写连接暂时不可用，请重试",
                            )
                        self._check(job)
                        res = self._apply_scan_batch_in_tx(
                            tx,
                            job,
                            batch_items,
                            scan_paths=scan_paths,
                            data_root=data_root,
                            seq_cache=seq_cache,
                        )
                        if res["mutated"]:
                            new_seq = tx.bump_change_seq()
                        break
            except BaseException:
                with self._scan_seq_cache_lock:
                    self._scan_seq_cache.clear()
                raise
            finally:
                if context_token is not None:
                    workspace_context.reset_execution_context(context_token)
            if new_seq is not None:
                with self._scan_seq_cache_lock:
                    pending = self._scan_seq_cache.pop("pending_next_seq", None)
                    if pending is not None:
                        self._scan_seq_cache["next_seq"] = pending
                    self._scan_seq_cache["expected_change_seq"] = new_seq
            if res is not None and job_id and attempt is not None:
                self._record_incremental_batch_checkpoint(
                    job_id,
                    attempt,
                    res,
                    batch_item_count=len(batch_items),
                    scanned_count=scanned_count,
                    roots_fingerprint=roots_fingerprint,
                )
            return res
        finally:
            if inflight_registered:
                with self.condition:
                    remaining = int(inflight.get(job_id, 0)) - 1
                    if remaining > 0:
                        inflight[job_id] = remaining
                    else:
                        inflight.pop(job_id, None)
                    self.condition.notify_all()

    def _commit_scan_final_tx(self, job, files, generation_stats, options):
        """QIN-723：SQLite 激活的 reindex 终态尾批 + 汇总收据行级提交。"""
        from gw.asset_registry import repository as repo

        receipt_id = f"{job['job_id']}:{job['attempt']}"
        enrich_pending = bool(options.get("enrich_pending"))
        scan_paths = getattr(files, "scan_paths", None)
        dirty_tail = getattr(files, "dirty_tail", None)
        tail_items = list(dirty_tail) if isinstance(dirty_tail, list) else list(files)
        data_root = getattr(self, "root", None) or repo._index_scan_runtime_data_root()
        state_obj = repo.state()
        with self._scan_seq_cache_lock:
            seq_cache = self._scan_seq_cache
        new_seq = None
        execution_context = self._reverify_workspace_context(job)
        context_token = (
            workspace_context.set_execution_context(execution_context)
            if execution_context
            else None
        )
        from gw.asset_registry import store as registry_store

        result = None
        try:
            for tx_attempt in range(2):
                with state_obj.asset_batch_transaction() as tx:
                    if tx is None:
                        sqlite_active = (
                            data_root is not None
                            and registry_store.read_change_seq(
                                Path(data_root) / registry_store.REGISTRY_DB_FILENAME
                            )
                            is not None
                        )
                        if not sqlite_active:
                            return None
                        if tx_attempt == 0:
                            registry_store.close_cached_writers()
                            continue
                        _error(
                            503,
                            "INDEX_REGISTRY_BUSY",
                            "资产注册表写连接暂时不可用，请重试",
                        )
                    self._check(job)
                    receipts = tx.get_section("index_job_receipts", {})
                    if not isinstance(receipts, dict):
                        receipts = {}
                    if receipt_id in receipts:
                        return receipts[receipt_id]
                    valid_files = self._validate_tx_roots_and_filter(tx, job, files)
                    tail_res = self._apply_scan_batch_in_tx(
                        tx,
                        job,
                        tail_items,
                        scan_paths=scan_paths,
                        data_root=data_root,
                        seq_cache=seq_cache,
                    )
                    revision_raw = tx.get_section("revision", 1)
                    try:
                        revision = int(revision_raw)
                    except (TypeError, ValueError):
                        revision = 1
                    cp = job.get("_scan_checkpoint") if isinstance(job.get("_scan_checkpoint"), dict) else {}
                    result = {
                        "indexed": int(cp.get("committed_indexed") or 0) + int(tail_res["indexed"]),
                        "updated": int(cp.get("committed_updated") or 0) + int(tail_res["updated"]),
                        "scanned": len(valid_files),
                        "revision": revision,
                    }
                    if generation_stats is not None:
                        result["generation"] = dict(generation_stats)
                    if enrich_pending:
                        result["enrich_pending"] = True
                    if job["_request"].get("hash_files"):
                        result["hashed"] = sum(
                            1 for x in valid_files if x.get("hash_mode") == HASH_MODE_FULL
                        )
                        result["hash_sampled_oversize"] = sum(
                            1 for x in valid_files if x.get("hash_mode") == HASH_MODE_SAMPLED
                        )
                    if (
                        job["_request"].get("kind") == "reindex"
                        and not enrich_pending
                        and "reuse" not in result
                    ):
                        result["reuse"] = {
                            **_empty_reuse_stats(
                                getattr(files, "fingerprint_unavailable", 0)
                            ),
                            **_reuse_scope_ids(job),
                        }
                    if scan_paths is None and not enrich_pending:
                        scene_summary = {}
                        for item in valid_files:
                            _record_scene_detection_failure(scene_summary, item.get("metadata"))
                        if scene_summary:
                            result["enrich"] = scene_summary
                    receipts[receipt_id] = result
                    tx.set_section("index_job_receipts", receipts)
                    new_seq = tx.bump_change_seq()
                    break
        except BaseException:
            with self._scan_seq_cache_lock:
                self._scan_seq_cache.clear()
            raise
        finally:
            if context_token is not None:
                workspace_context.reset_execution_context(context_token)
        if new_seq is not None:
            with self._scan_seq_cache_lock:
                pending = self._scan_seq_cache.pop("pending_next_seq", None)
                if pending is not None:
                    self._scan_seq_cache["next_seq"] = pending
                self._scan_seq_cache["expected_change_seq"] = new_seq
        return result

    def _commit_items(self, job, files, generation_stats, options):
        """提交实现；``options`` 只由后台编排传入（下划线键，不进 public）。

        * ``enrich_pending``：快照收据标记「富化未完成」，``_committed_truth``
          不会把它投影成 succeeded，富化期间 pause/cancel 仍然可用；
        * ``receipt_mode``：``write`` 首次写收据与登记收据（既有行为）、
          ``skip`` 富化批次只合并资产不动收据、``update`` 终态只更新收据；
        * ``update_only``：富化批次只更新已存在条目，绝不新增资产记录。
        """
        from gw.asset_registry import repository as repo

        self._check(job)
        enrich_pending = bool(options.get("enrich_pending"))
        receipt_mode = options.get("receipt_mode", "write")
        update_only = bool(options.get("update_only"))
        scan_paths = getattr(files, "scan_paths", None)
        receipt_id = f"{job['job_id']}:{job['attempt']}"
        vector_candidates = {}
        indexed_docs: set[str] = set()
        indexed_shot_pairs: dict[str, set[tuple[int, str]]] = {}
        indexed_vector_pairs: dict[str, set[tuple[int, str]]] = {}
        vector_active = False
        presence_precomputed = False
        if (
            update_only
            and receipt_mode == "skip"
            and job["_request"]["kind"] == "reindex"
            and generation_stats is None
        ):
            # QIN-722：富化批次在 SQLite 已激活时只按身份查询/合并本批既有行，
            # 不加载全库、不整库重写；先准备执行上下文与单次路径，避免重复解析。
            execution_context = self._reverify_workspace_context(job)
            context_token = (
                workspace_context.set_execution_context(execution_context)
                if execution_context
                else None
            )
            try:
                state_obj = repo.state()
                data_root = storage.data_root()
                vector_active = repo.shot_vector_enabled()
                expected_model_id = None
                if vector_active:
                    from gw.asset_registry.embedder import DEFAULT_MODEL_ID

                    expected_model_id = DEFAULT_MODEL_ID
                indexed_docs, indexed_shot_pairs, indexed_vector_pairs = (
                    repo.search_index_presence(
                        expected_model_id=expected_model_id, data_root=data_root
                    )
                )
                presence_precomputed = True
                incremental = self._commit_enrich_batch_incremental(
                    job,
                    files,
                    indexed_docs,
                    indexed_shot_pairs,
                    indexed_vector_pairs,
                    state_obj=state_obj,
                    vector_active=vector_active,
                    data_root=data_root,
                )
            finally:
                if context_token is not None:
                    workspace_context.reset_execution_context(context_token)
            if incremental is not None:
                batch_result, batch_vector_candidates = incremental
                if vector_active and batch_vector_candidates:
                    candidate_list = list(batch_vector_candidates.values())
                    repo.refresh_missing_shot_vectors(
                        candidate_list,
                        frame_decoder=_decode_shot_vector_frame,
                        checkpoint=lambda: self._check(job),
                    )
                    repo.refresh_missing_image_vectors(
                        candidate_list,
                        checkpoint=lambda: self._check(job),
                    )
                return batch_result

        if job["_request"]["kind"] == "reindex" and not presence_precomputed:
            vector_active = repo.shot_vector_enabled()
            expected_model_id = None
            if vector_active:
                from gw.asset_registry.embedder import DEFAULT_MODEL_ID

                expected_model_id = DEFAULT_MODEL_ID
            # 在获取注册表写锁前只读采样检索索引覆盖状况，避免持锁等待 SQLite busy timeout。
            indexed_docs, indexed_shot_pairs, indexed_vector_pairs = (
                repo.search_index_presence(expected_model_id=expected_model_id)
            )

        def _expected_shot_pairs(asset: dict) -> set[tuple[int, str]]:
            rows, _skipped = repo._asset_shot_rows(asset)
            return {(int(r["shot_index"]), str(r["content_hash"])) for r in rows}

        def commit(raw):
            self._check(job)
            vector_candidates.clear()
            # QIN-598：事务锁内二次校验允许根、已移出来源与清除墓碑，丢弃迟到扫描结果。
            commit_data_root = getattr(self, "root", None) or repo._index_scan_runtime_data_root()
            purging_ids, _ = repo._purging_root_ids_and_keys(raw, data_root=commit_data_root)
            removed_ids = repo._removed_root_ids(data_root=commit_data_root) if commit_data_root is not None else set()
            blocked_ids = purging_ids | removed_ids
            scoped_root_ids = {
                str(s.get("root_id") or "")
                for s in (job.get("_request", {}).get("scopes") or [])
                if s.get("root_id")
            }
            scoped_source_ids = {
                str(s.get("storage_root_id") or "")
                for s in (job.get("_request", {}).get("scopes") or [])
                if s.get("storage_root_id")
            }
            live_root_ids = (
                {storage.root_identity_id(r) for r in storage.allowed_roots()}
                if scoped_root_ids
                else set()
            )
            if (scoped_root_ids | scoped_source_ids) & blocked_ids or (
                scoped_root_ids and any(rid not in live_root_ids for rid in scoped_root_ids)
            ):
                _error(403, "INDEX_ROOTS_CHANGED", "允许根或来源配置已移除或正在清除")
            valid_files = [
                item
                for item in files
                if str(item.get("root_id") or "") not in blocked_ids
                and str(item.get("storage_root_id") or "") not in blocked_ids
                and (not scoped_root_ids or str(item.get("root_id") or "") in live_root_ids)
            ]
            receipts = raw.setdefault("index_job_receipts", {})
            if receipt_id in receipts and receipt_mode == "write":
                if vector_active and job["_request"]["kind"] == "reindex":
                    # 同 attempt 中断后命中收据重入时，仍检查缺向量的镜头并补入锁外自愈队列。
                    valid_identities = {
                        (x["root_id"], x["canonical_relpath"]) for x in valid_files
                    }
                    for asset in raw["assets"].values():
                        if not isinstance(asset, dict):
                            continue
                        asset_id = str(asset.get("asset_id") or asset.get("id") or "")
                        if not asset_id:
                            continue
                        identity = (asset.get("root_id"), asset.get("canonical_relpath"))
                        if identity not in valid_identities:
                            continue
                        expected_pairs = _expected_shot_pairs(asset)
                        if expected_pairs and not (
                            expected_pairs <= indexed_vector_pairs.get(asset_id, set())
                        ):
                            vector_candidates[asset_id] = dict(asset)
                        elif repo.is_vectorizable_image_asset(asset):
                            vector_candidates[asset_id] = dict(asset)
                return receipts[receipt_id]
            by_relpath = {}
            for item in valid_files:
                by_relpath.setdefault(item["canonical_relpath"], []).append(item)
            repair_queue = raw.setdefault("identity_repair_queue", [])
            if not isinstance(repair_queue, list):
                repair_queue = raw["identity_repair_queue"] = []
            known = {}
            for asset in raw["assets"].values():
                display_path = asset.get("display_path")
                asset_root_id = asset.get("root_id")
                canonical_relpath = asset.get("canonical_relpath")
                if display_path and not canonical_relpath:
                    try:
                        canonical_relpath = storage.canonical_relpath(str(display_path))
                    except CleanroomException:
                        canonical_relpath = None
                if not asset_root_id:
                    matches = by_relpath.get(canonical_relpath or "", [])
                    if (
                        job["_request"].get("legacy_identity_scan_complete")
                        and len(matches) == 1
                    ):
                        asset_root_id = matches[0]["root_id"]
                        asset["root_id"] = asset_root_id
                        asset["storage_root_id"] = matches[0]["storage_root_id"]
                    else:
                        asset["identity_status"] = "ambiguous"
                        asset_id = str(asset.get("asset_id") or asset.get("id") or "")
                        if asset_id and asset_id not in repair_queue:
                            repair_queue.append(asset_id)
                        continue
                if canonical_relpath:
                    asset["canonical_relpath"] = canonical_relpath
                    known[(asset_root_id, canonical_relpath)] = asset
            disk = {(x["root_id"], x["canonical_relpath"]) for x in valid_files}
            added = 0
            updated = 0
            if job["_request"]["kind"] == "reindex":
                search_documents = {}
                next_asset_number = repo._asset_sequence_start(raw)
                # 富化批次（update_only）只允许回写富化产物：身份、名称、大小、
                # 修改时间、类型都属扫描字段，旧批次绝不能覆盖新版本。
                for item in valid_files:
                    identity = (item["root_id"], item["canonical_relpath"])
                    existing = known.get(identity)
                    if existing is not None:
                        item_version = item.get("scan_version")
                        # 版本校验：富化批次只对「扫描时那一版」的资产生效。
                        # 两个 reindex 交错时，旧任务晚到的批次会把新版本的
                        # 信息与富化结果改回旧值，因此版本不符整条丢弃。
                        version_changed = not _same_file_version(
                            existing.get("scan_version"), item_version
                        )
                        if update_only and version_changed:
                            continue
                        if not update_only and version_changed and scan_paths is not None:
                            # 指纹没有先后顺序。提交锁内复核磁盘当前版本，防止
                            # 旧任务在新任务完成后迟到并清空新版本的富化结果。
                            path = scan_paths.get(identity)
                            try:
                                current_stat = path.lstat() if path is not None else None
                            except OSError:
                                current_stat = None
                            current_version = _file_version(current_stat) if current_stat else {}
                            # Windows 的 DirEntry.stat 在无哈希扫描时可能不提供
                            # ino/dev；保留扫描侧的未知值，只比较可得字段。
                            if isinstance(item_version, dict):
                                for field in ("ino", "dev"):
                                    if item_version.get(field) == 0:
                                        current_version[field] = 0
                            if (
                                current_stat is None
                                or not stat.S_ISREG(current_stat.st_mode)
                                or getattr(current_stat, "st_file_attributes", 0) & 0x400
                                or not _same_file_version(current_version, item_version)
                            ):
                                continue
                        was_lut = existing.get("kind") == "lut"
                        changed = _merge_reindexed_fields(
                            existing,
                            item,
                            update_only=update_only,
                            was_lut=was_lut,
                            version_changed=version_changed,
                            item_version=item_version,
                        )
                        if changed:
                            existing["updated_at"] = storage.now_iso()
                            updated += 1
                        asset_id = str(existing.get("asset_id") or existing.get("id") or "")
                        if asset_id:
                            expected_pairs = _expected_shot_pairs(existing)
                            missing_sql = asset_id not in indexed_docs or (
                                bool(expected_pairs)
                                and indexed_shot_pairs.get(asset_id, set())
                                != expected_pairs
                            )
                            if changed or missing_sql:
                                search_documents[asset_id] = existing
                            if expected_pairs and (
                                changed
                                or not (
                                    expected_pairs
                                    <= indexed_vector_pairs.get(asset_id, set())
                                )
                            ):
                                vector_candidates[asset_id] = dict(existing)
                            elif repo.is_vectorizable_image_asset(existing):
                                vector_candidates[asset_id] = dict(existing)
                        continue
                    if update_only:
                        # QIN-652：富化批次只补齐已存在条目，不产生重复/新增记录。
                        continue
                    asset_id = f"ast_{next_asset_number:04d}"
                    next_asset_number += 1
                    asset_kind = item.get("kind", "indexed")
                    record = repo._plain_asset(
                        asset_id,
                        item["name"],
                        asset_kind,
                        **{
                            k: v
                            for k, v in item.items()
                            if k not in {"name", "kind"}
                        },
                    )
                    raw["assets"][asset_id] = record
                    known[identity] = record
                    search_documents[asset_id] = record
                    record_meta = record.get("metadata")
                    record_segments = (
                        record_meta.get("video_segments")
                        if isinstance(record_meta, dict)
                        else None
                    )
                    if isinstance(record_segments, list) and record_segments:
                        vector_candidates[asset_id] = dict(record)
                    elif repo.is_vectorizable_image_asset(record):
                        vector_candidates[asset_id] = dict(record)
                    added += 1
                if added or updated:
                    repo._bump(raw)
                    if update_only and added == 0:
                        raw["enrich_only_revisions"] = (
                            int(raw.get("enrich_only_revisions", 0) or 0) + 1
                        )
                # 只在注册表写锁内原子同步轻量文本与镜头元行；重型抽帧与 CLIP 推理移至锁外执行（QIN-710）。
                if search_documents:
                    repo._upsert_asset_search_documents(search_documents.values())
                result = {
                    "indexed": added,
                    "updated": updated,
                    "scanned": len(valid_files),
                    "revision": raw["revision"],
                }
                # QIN-600：生成元数据提取的可复核统计（终态后不变）。
                if generation_stats is not None:
                    result["generation"] = dict(generation_stats)
                # QIN-652：快照收据带标记，避免富化阶段被投影成终态。
                if enrich_pending:
                    result["enrich_pending"] = True
                # QIN-564 AC1/AC4：哈希模式任务结果如实区分「完整哈希 N /
                # 超限转采样 M」；非哈希任务不附加哈希计数（诚实口径）。
                if job["_request"].get("hash_files"):
                    result["hashed"] = sum(
                        1
                        for x in valid_files
                        if x.get("hash_mode") == HASH_MODE_FULL
                    )
                    result["hash_sampled_oversize"] = sum(
                        1
                        for x in valid_files
                        if x.get("hash_mode") == HASH_MODE_SAMPLED
                    )
                # QIN-721：无富化任务的 reindex 也补零值复用统计，且必须与收据
                # 同一次提交写入，保证任务投影与注册表收据逐字段一致。
                if (
                    job["_request"].get("kind") == "reindex"
                    and not enrich_pending
                    and "reuse" not in result
                ):
                    result["reuse"] = {
                        **_empty_reuse_stats(
                            getattr(files, "fingerprint_unavailable", 0)
                        ),
                        **_reuse_scope_ids(job),
                    }
            else:
                scoped = {x for x in known if x[0] in job["_request"]["roots"]}
                result = {
                    "on_disk": len(disk),
                    "registered": len(scoped),
                    "missing_from_registry": len(disk - scoped),
                    "missing_from_disk": len(scoped - disk),
                    "revision": raw["revision"],
                }
            if receipt_mode == "skip":
                return result
            # 单阶段扫描已拿到探测结果；快扫交给富化消费者汇总，避免重复计数。
            if scan_paths is None and not enrich_pending:
                scene_summary = {}
                for item in valid_files:
                    _record_scene_detection_failure(scene_summary, item.get("metadata"))
                if scene_summary:
                    result["enrich"] = scene_summary
            receipts[receipt_id] = result
            if receipt_mode == "write":
                repo.write_resource_folder_registration_receipt(raw, job)
            return result

        # 提交前最后一次实时核验；令牌只包裹注册表写入，避免跨任务泄漏。
        execution_context = self._reverify_workspace_context(job)
        context_token = (
            workspace_context.set_execution_context(execution_context)
            if execution_context
            else None
        )
        try:
            commit_result = repo.state().mutate(commit)
        finally:
            if context_token is not None:
                workspace_context.reset_execution_context(context_token)
        if vector_candidates:
            candidate_list = list(vector_candidates.values())
            repo.refresh_missing_shot_vectors(
                candidate_list,
                frame_decoder=_decode_shot_vector_frame,
                checkpoint=lambda: self._check(job),
            )
            repo.refresh_missing_image_vectors(
                candidate_list,
                checkpoint=lambda: self._check(job),
            )
        return commit_result

    def _get_enrich_search_engine(self, data_root):
        """为连续富化批次复用检索索引写连接，避免每批重复关闭检查点。"""
        from gw.asset_registry import repository as repo
        from gw.core.sqlite_vec_engine import SQLiteVecEngine

        base_root = Path(data_root) if data_root is not None else self.root
        db_path = base_root / repo.ASSET_SEARCH_INDEX_FILENAME
        key = str(db_path.resolve())
        with self._enrich_search_engine_lock:
            if (
                self._enrich_search_engine is not None
                and self._enrich_search_engine_key == key
            ):
                return self._enrich_search_engine
            old_engine = self._enrich_search_engine
            self._enrich_search_engine = None
            self._enrich_search_engine_key = None
        if old_engine is not None:
            try:
                old_engine.close()
            except Exception:
                pass
        db_path.parent.mkdir(parents=True, exist_ok=True)
        engine = SQLiteVecEngine(db_path)
        with self._enrich_search_engine_lock:
            if (
                self._enrich_search_engine is not None
                and self._enrich_search_engine_key == key
            ):
                existing = self._enrich_search_engine
                engine.close()
                return existing
            if self._enrich_search_engine is None and not self.closed:
                self._enrich_search_engine = engine
                self._enrich_search_engine_key = key
                return engine
        engine.close()
        raise CleanroomException(409, "INDEX_JOBS_CLOSED", "索引任务服务已关闭")

    def _close_enrich_search_engine(self) -> None:
        with self._enrich_search_engine_lock:
            engine = self._enrich_search_engine
            self._enrich_search_engine = None
            self._enrich_search_engine_key = None
        if engine is not None:
            try:
                engine.close()
            except Exception:
                pass

    def _commit_enrich_batch_incremental(
        self,
        job,
        files,
        indexed_docs,
        indexed_shot_pairs,
        indexed_vector_pairs,
        *,
        state_obj=None,
        vector_active: bool = True,
        data_root=None,
    ):
        """QIN-722：富化批次在 SQLite 注册表上的行级增量合并。

        与 ``_commit_items`` 的 ``update_only + receipt_mode=skip + reindex``
        语义等价：只合并已存在资产（按 (root_id, canonical_relpath) 定位），
        不新增记录、不加载全库、不重写未变更资产行。

        QIN-730：仅当 SQLite 未激活时返回 ``None`` 供调用方走旧 JSON 回退；
        SQLite 已激活但写连接连续两次不可用时与扫描批一致，抛 503
        ``INDEX_REGISTRY_BUSY``，不再静默退化到 ``_commit_items`` 全量路径。
        """
        from gw.asset_registry import repository as repo
        from gw.asset_registry import store as registry_store

        vector_candidates: dict[str, Any] = {}
        if state_obj is None:
            state_obj = repo.state()
        check_root = (
            data_root
            or getattr(self, "root", None)
            or repo._index_scan_runtime_data_root()
        )
        for tx_attempt in range(2):
            with state_obj.asset_batch_transaction() as tx:
                if tx is None:
                    sqlite_active = (
                        check_root is not None
                        and registry_store.read_change_seq(
                            Path(check_root) / registry_store.REGISTRY_DB_FILENAME
                        )
                        is not None
                    )
                    if not sqlite_active:
                        return None
                    if tx_attempt == 0:
                        registry_store.close_cached_writers()
                        continue
                    _error(
                        503,
                        "INDEX_REGISTRY_BUSY",
                        "资产注册表写连接暂时不可用，请重试",
                    )
                self._check(job)
                # 锁内二次校验允许根、已移出来源与清除墓碑，丢弃迟到扫描结果。
                purging_section = tx.get_section("purging_roots", {})
                purging_raw = (
                    purging_section if isinstance(purging_section, dict) else {}
                )
                purging_ids, _ = repo._purging_root_ids_and_keys(
                    {"purging_roots": purging_raw}
                )
                commit_data_root = getattr(self, "root", None) or repo._index_scan_runtime_data_root()
                if commit_data_root is not None:
                    data_path = Path(commit_data_root)
                    excluded_ids = repo._extract_removed_root_ids(
                        repo._read_json_snapshot_no_lock(data_path / "allowed_roots.json"),
                        repo._read_json_snapshot_no_lock(
                            data_path / "storage_settings.json"
                        ),
                        {"purging_roots": purging_raw},
                    )
                else:
                    excluded_ids = repo._removed_root_ids()
                removed_ids = excluded_ids
                blocked_ids = purging_ids | removed_ids
                scoped_root_ids = {
                    str(s.get("root_id") or "")
                    for s in (job.get("_request", {}).get("scopes") or [])
                    if s.get("root_id")
                }
                scoped_source_ids = {
                    str(s.get("storage_root_id") or "")
                    for s in (job.get("_request", {}).get("scopes") or [])
                    if s.get("storage_root_id")
                }
                live_root_ids = (
                    {storage.root_identity_id(r) for r in storage.allowed_roots()}
                    if scoped_root_ids
                    else set()
                )
                if (scoped_root_ids | scoped_source_ids) & blocked_ids or (
                    scoped_root_ids
                    and any(rid not in live_root_ids for rid in scoped_root_ids)
                ):
                    _error(403, "INDEX_ROOTS_CHANGED", "允许根或来源配置已移除或正在清除")
                valid_files = [
                    item
                    for item in files
                    if str(item.get("root_id") or "") not in blocked_ids
                    and str(item.get("storage_root_id") or "") not in blocked_ids
                    and (
                        not scoped_root_ids
                        or str(item.get("root_id") or "") in live_root_ids
                    )
                ]
                by_relpath: dict[str, list[dict]] = {}
                for item in valid_files:
                    by_relpath.setdefault(item["canonical_relpath"], []).append(item)
                updated = 0
                mutated_db = False
                search_documents: dict[str, dict] = {}
                for item in valid_files:
                    root_id = item["root_id"]
                    canonical_relpath = item["canonical_relpath"]
                    found = tx.find_asset_by_identity(root_id, canonical_relpath)
                    if found is None:
                        matches = by_relpath.get(canonical_relpath) or []
                        if (
                            job["_request"].get("legacy_identity_scan_complete")
                            and len(matches) == 1
                        ):
                            found = tx.find_unidentified_asset_by_relpath(canonical_relpath)
                    if found is None:
                        # update_only：只补齐已存在条目，绝不新增记录。
                        continue
                    asset_id, existing = found
                    if not asset_id:
                        asset_id = str(
                            existing.get("asset_id") or existing.get("id") or ""
                        )
                    backfilled = False
                    if not existing.get("root_id"):
                        existing["root_id"] = root_id
                        existing["storage_root_id"] = item.get("storage_root_id")
                        backfilled = True
                    if not existing.get("canonical_relpath"):
                        existing["canonical_relpath"] = canonical_relpath
                        backfilled = True
                    item_version = item.get("scan_version")
                    version_changed = not _same_file_version(
                        existing.get("scan_version"), item_version
                    )
                    if version_changed:
                        if backfilled and asset_id:
                            tx.upsert_asset(asset_id, existing)
                            mutated_db = True
                        continue
                    was_lut = existing.get("kind") == "lut"
                    changed = _merge_reindexed_fields(
                        existing,
                        item,
                        update_only=True,
                        was_lut=was_lut,
                        version_changed=False,
                        item_version=item_version,
                    )
                    if changed:
                        existing["updated_at"] = storage.now_iso()
                        updated += 1
                    if (changed or backfilled) and asset_id:
                        tx.upsert_asset(asset_id, existing)
                        mutated_db = True
                    if vector_active and asset_id:
                        expected_pairs = {
                            (int(r["shot_index"]), str(r["content_hash"]))
                            for r in repo._asset_shot_rows(existing)[0]
                        }
                        missing_sql = asset_id not in indexed_docs or (
                            bool(expected_pairs)
                            and indexed_shot_pairs.get(asset_id, set()) != expected_pairs
                        )
                        if changed or missing_sql:
                            search_documents[asset_id] = existing
                        if expected_pairs and (
                            changed
                            or not (
                                expected_pairs
                                <= indexed_vector_pairs.get(asset_id, set())
                            )
                        ):
                            vector_candidates[asset_id] = dict(existing)
                        elif repo.is_vectorizable_image_asset(existing):
                            vector_candidates[asset_id] = dict(existing)
                    elif asset_id:
                        expected_pairs = {
                            (int(r["shot_index"]), str(r["content_hash"]))
                            for r in repo._asset_shot_rows(existing)[0]
                        }
                        missing_sql = asset_id not in indexed_docs or (
                            bool(expected_pairs)
                            and indexed_shot_pairs.get(asset_id, set()) != expected_pairs
                        )
                        if changed or missing_sql:
                            search_documents[asset_id] = existing
                revision = tx.get_section("revision", 1)
                try:
                    revision = int(revision)
                except (TypeError, ValueError):
                    revision = 1
                if updated > 0:
                    revision += 1
                    tx.set_section("revision", revision)
                    enrich_only = tx.get_section("enrich_only_revisions", 0)
                    try:
                        enrich_only = int(enrich_only or 0)
                    except (TypeError, ValueError):
                        enrich_only = 0
                    tx.set_section("enrich_only_revisions", enrich_only + 1)
                if mutated_db:
                    tx.bump_change_seq()
                if search_documents:
                    # 锁内提交前同步轻量检索行（与全量提交路径同一口径）。
                    search_engine = self._get_enrich_search_engine(data_root)
                    try:
                        repo._upsert_asset_search_documents(
                            search_documents.values(),
                            data_root=data_root,
                            engine=search_engine,
                        )
                    except BaseException:
                        # 失败后丢弃可能处于异常状态的连接，下次批次重新打开。
                        self._close_enrich_search_engine()
                        raise
                result = {
                    "indexed": 0,
                    "updated": updated,
                    "scanned": len(valid_files),
                    "revision": revision,
                }
                if job["_request"].get("hash_files"):
                    result["hashed"] = sum(
                        1
                        for x in valid_files
                        if x.get("hash_mode") == HASH_MODE_FULL
                    )
                    result["hash_sampled_oversize"] = sum(
                        1
                        for x in valid_files
                        if x.get("hash_mode") == HASH_MODE_SAMPLED
                    )
                return result, vector_candidates


class _ScanFiles(list):
    """扫描结果：保持 list 语义，附带统计与后台富化任务（QIN-600 / QIN-652）。

    既有调用方与契约测试都把 `_scan` 的返回值当列表使用（遍历、`len`），
    因此统计与富化清单挂在列表子类的属性上，而不是把返回值改成元组。
    """

    __slots__ = (
        "generation_stats",
        "enrich_tasks",
        "scan_paths",
        "fingerprint_unavailable",
        "reuse_stats",
        "baseline",
        "dirty_tail",
        "committed_in_scan",
        "allow_final_tx",
    )


class _Stopped(Exception):
    """取消或新尝试已接管，不落失败状态覆盖新任务。"""


_default = None
_default_lock = threading.Lock()

SCAN_SCHEDULE_NAMESPACE = "index_scan_schedule"
SCAN_SCHEDULE_MODES = ("off", "daily", "interval")
SCAN_SCHEDULE_DEFAULT_DAILY_TIME = "02:30"
SCAN_SCHEDULE_DEFAULT_INTERVAL_MINUTES = 60
SCAN_SCHEDULE_INTERVAL_MIN_MINUTES = 5
SCAN_SCHEDULE_INTERVAL_MAX_MINUTES = 10080
_SCAN_SCHEDULE_TIME_RE = re.compile(r"^([01]\d|2[0-3]):([0-5]\d)$")


def _default_scan_schedule_state() -> dict[str, Any]:
    return {
        "schema_version": 1,
        "revision": 1,
        "mode": "off",
        "daily_time": SCAN_SCHEDULE_DEFAULT_DAILY_TIME,
        "interval_minutes": SCAN_SCHEDULE_DEFAULT_INTERVAL_MINUTES,
        "next_run_epoch": None,
        "last_triggered_at": None,
        "last_job_id": None,
        "last_outcome": "",
        "last_message": "",
    }


def _epoch_to_iso(value: Any) -> str | None:
    try:
        epoch = float(value)
    except (TypeError, ValueError):
        return None
    if epoch <= 0:
        return None
    return time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime(epoch))


def _scan_schedule_next_epoch(
    mode: str,
    daily_time: str,
    interval_minutes: int,
    now_ts: float,
) -> float | None:
    """计算下一次触发时刻（本地时区固定时段或自定义间隔）。"""
    if mode == "daily":
        match = _SCAN_SCHEDULE_TIME_RE.match(daily_time)
        if not match:
            return None
        hour, minute = int(match.group(1)), int(match.group(2))
        local_now = datetime.fromtimestamp(now_ts).astimezone()
        candidate = local_now.replace(hour=hour, minute=minute, second=0, microsecond=0)
        if candidate.timestamp() <= now_ts:
            candidate = candidate + timedelta(days=1)
        return float(candidate.timestamp())
    if mode == "interval":
        return float(now_ts) + interval_minutes * 60.0
    return None


class ScanScheduleScheduler:
    """单进程定时增量扫描调度器：配置持久化、CAS 更新、按期满触发并在途跳过。"""

    def __init__(self) -> None:
        self.root = storage.data_root().resolve()
        self._state = storage.JsonState(
            SCAN_SCHEDULE_NAMESPACE, _default_scan_schedule_state
        )
        self._lifecycle_lock = threading.RLock()
        self._tick_lock = threading.Lock()
        self._stop = threading.Event()
        self._wake = threading.Event()
        self._thread: threading.Thread | None = None
        self.closed = False

    def ensure_started(self) -> None:
        with self._lifecycle_lock:
            if self.closed:
                return
            if self._thread is not None and self._thread.is_alive():
                self._wake.set()
                return
            state = self._state.read()
            if str(state.get("mode") or "off") == "off":
                return
            self._stop.clear()
            self._thread = threading.Thread(
                target=self._run, name="gw-scan-schedule", daemon=True
            )
            self._thread.start()

    def shutdown(self) -> None:
        with self._lifecycle_lock:
            self.closed = True
            self._stop.set()
            self._wake.set()
            thread = self._thread
            self._thread = None
        if thread is not None and thread is not threading.current_thread():
            thread.join(timeout=2.0)

    def snapshot(self) -> dict[str, Any]:
        state = self._state.read()
        next_run = _epoch_to_iso(state.get("next_run_epoch"))
        active_job_id = self._active_index_job_id()
        return {
            "revision": int(state.get("revision", 1)),
            "mode": str(state.get("mode") or "off"),
            "daily_time": str(
                state.get("daily_time") or SCAN_SCHEDULE_DEFAULT_DAILY_TIME
            ),
            "interval_minutes": int(
                state.get("interval_minutes")
                or SCAN_SCHEDULE_DEFAULT_INTERVAL_MINUTES
            ),
            "next_run_at": next_run,
            "last_triggered_at": state.get("last_triggered_at"),
            "last_job_id": state.get("last_job_id"),
            "last_outcome": str(state.get("last_outcome") or ""),
            "last_message": str(state.get("last_message") or ""),
            "has_active_index_job": active_job_id is not None,
        }

    def update(self, payload: Any, *, now: float | None = None) -> dict[str, Any]:
        if not isinstance(payload, dict):
            _error(400, "INVALID_REQUEST", "定时扫描配置请求体必须为对象")
        expected_version = payload.get("expected_version")
        if type(expected_version) is not int or expected_version < 1:
            _error(
                400,
                "EXPECTED_VERSION_REQUIRED",
                "更新定时扫描配置必须携带期望版本",
            )
        now_ts = time.time() if now is None else float(now)
        current = self._state.read()
        mode = str(current.get("mode") or "off")
        daily_time = str(
            current.get("daily_time") or SCAN_SCHEDULE_DEFAULT_DAILY_TIME
        )
        interval_minutes = int(
            current.get("interval_minutes") or SCAN_SCHEDULE_DEFAULT_INTERVAL_MINUTES
        )
        if "mode" in payload:
            raw_mode = payload.get("mode")
            if not isinstance(raw_mode, str) or raw_mode not in SCAN_SCHEDULE_MODES:
                _error(
                    400,
                    "INVALID_SCAN_SCHEDULE",
                    "定时扫描模式必须为 off、daily 或 interval",
                )
            mode = raw_mode
        if "daily_time" in payload:
            raw_time = payload.get("daily_time")
            if not isinstance(raw_time, str) or not _SCAN_SCHEDULE_TIME_RE.match(
                raw_time
            ):
                _error(400, "INVALID_SCAN_SCHEDULE", "每日扫描时间必须为 HH:MM 格式")
            daily_time = raw_time
        if "interval_minutes" in payload:
            raw_interval = payload.get("interval_minutes")
            if (
                type(raw_interval) is not int
                or not SCAN_SCHEDULE_INTERVAL_MIN_MINUTES
                <= raw_interval
                <= SCAN_SCHEDULE_INTERVAL_MAX_MINUTES
            ):
                _error(
                    400,
                    "INVALID_SCAN_SCHEDULE",
                    "自定义扫描间隔必须为 5 到 10080 分钟",
                )
            interval_minutes = raw_interval
        next_epoch = _scan_schedule_next_epoch(
            mode, daily_time, interval_minutes, now_ts
        )

        def apply(state: dict[str, Any]) -> None:
            current_revision = int(state.get("revision", 1))
            if expected_version != current_revision:
                _error(
                    409,
                    "VERSION_CONFLICT",
                    f"定时扫描配置版本冲突（期望 {expected_version}，当前 {current_revision}），请重新读取后重试",
                )
            state.update(
                mode=mode,
                daily_time=daily_time,
                interval_minutes=interval_minutes,
                next_run_epoch=next_epoch,
            )
            state["revision"] = current_revision + 1

        self._state.mutate(apply)
        if mode != "off":
            self.ensure_started()
        else:
            self._wake.set()
        return self.snapshot()

    def tick(self, now: float | None = None) -> float | None:
        """调度器单步：未启用返回 None；否则返回距离下次检查的建议等待秒数。"""
        if self.closed:
            return None
        if not self._tick_lock.acquire(blocking=False):
            return 1.0
        try:
            now_ts = time.time() if now is None else float(now)
            state = self._state.read()
            if str(state.get("mode") or "off") == "off":
                return None
            due_raw = state.get("next_run_epoch")
            try:
                due = float(due_raw)
            except (TypeError, ValueError):
                due = 0.0
            if due <= 0:
                mode = str(state.get("mode") or "off")
                daily_time = str(
                    state.get("daily_time") or SCAN_SCHEDULE_DEFAULT_DAILY_TIME
                )
                interval_minutes = int(
                    state.get("interval_minutes")
                    or SCAN_SCHEDULE_DEFAULT_INTERVAL_MINUTES
                )
                next_epoch = _scan_schedule_next_epoch(
                    mode, daily_time, interval_minutes, now_ts
                )
                self._record_runtime(next_epoch=next_epoch)
                return 30.0
            if now_ts < due:
                return max(1.0, min(30.0, due - now_ts))
            return self._trigger_due(now_ts, due)
        finally:
            self._tick_lock.release()

    def _active_index_job_id(self) -> str | None:
        try:
            raw = service().store.read()
        except Exception:  # noqa: BLE001 - 状态不可读时按存在在途任务保守跳过
            return "unknown"
        for job_id, job in (raw.get("jobs") or {}).items():
            if not isinstance(job, dict):
                continue
            if str(job.get("status") or "") in TERMINAL:
                continue
            if str(job.get("job_type") or "") in {"asset.index", "asset.index.sync"}:
                return str(job.get("job_id") or job_id)
        return None

    def _trigger_due(self, now_ts: float, due: float) -> float:
        active_job_id = self._active_index_job_id()
        job_id: str | None = None
        if active_job_id is not None:
            outcome = "skipped_active_job"
            message = f"已有在途索引任务 {active_job_id}，已跳过本次定时增量扫描"
        else:
            slot = int(due)
            try:
                auth = AuthContext(
                    role="admin",
                    subject=SCAN_SCHEDULE_ACTOR_SUBJECT,
                    mode=SCAN_SCHEDULE_ACTOR_MODE,
                    identity_domain="system",
                )
                accepted = service().submit(
                    "reindex",
                    {"background": True, "hash_files": True, "max_files": MAX_FILES},
                    auth,
                    f"scheduled-scan:{slot}",
                )
                job_id = str(accepted.get("job_id") or "")
                outcome = "submitted"
                message = f"已提交定时增量扫描任务 {job_id}"
                _LIFECYCLE_LOG.info("定时增量扫描已提交：%s", job_id)
            except CleanroomException as exc:
                outcome = "failed"
                message = f"定时扫描未触发（{exc.code}）：{exc.message}"
                _LIFECYCLE_LOG.warning("%s", message)
            except Exception as exc:  # noqa: BLE001 - 调度器不得因单次失败退出
                outcome = "failed"
                message = f"定时扫描未触发：{exc}"
                _LIFECYCLE_LOG.exception("定时增量扫描提交失败")
        state = self._state.read()
        mode = str(state.get("mode") or "off")
        daily_time = str(state.get("daily_time") or SCAN_SCHEDULE_DEFAULT_DAILY_TIME)
        interval_minutes = int(
            state.get("interval_minutes") or SCAN_SCHEDULE_DEFAULT_INTERVAL_MINUTES
        )
        next_epoch = _scan_schedule_next_epoch(
            mode, daily_time, interval_minutes, now_ts
        )
        self._record_runtime(
            next_epoch=next_epoch,
            triggered_at=_epoch_to_iso(now_ts),
            job_id=job_id,
            outcome=outcome,
            message=message,
        )
        if next_epoch is None:
            return 30.0
        return max(1.0, min(30.0, next_epoch - now_ts))

    def _record_runtime(
        self,
        *,
        next_epoch: float | None,
        triggered_at: str | None = None,
        job_id: str | None = None,
        outcome: str | None = None,
        message: str | None = None,
    ) -> None:
        def apply(state: dict[str, Any]) -> None:
            state["next_run_epoch"] = next_epoch
            if triggered_at is not None:
                state["last_triggered_at"] = triggered_at
            if job_id is not None:
                state["last_job_id"] = job_id
            if outcome is not None:
                state["last_outcome"] = outcome
            if message is not None:
                state["last_message"] = message

        self._state.mutate(apply)

    def _run(self) -> None:
        while not self._stop.is_set():
            try:
                delay = self.tick()
            except Exception:  # noqa: BLE001 - 调度线程必须自愈不退出
                _LIFECYCLE_LOG.exception("定时增量扫描调度异常")
                delay = 30.0
            timeout = None if delay is None else max(1.0, min(float(delay), 30.0))
            self._wake.wait(timeout=timeout)
            self._wake.clear()


_scan_schedule_default: ScanScheduleScheduler | None = None
_scan_schedule_lock = threading.Lock()


def scan_schedule_service() -> ScanScheduleScheduler:
    global _scan_schedule_default
    with _scan_schedule_lock:
        root = storage.data_root().resolve()
        if (
            _scan_schedule_default is None
            or _scan_schedule_default.root != root
            or _scan_schedule_default.closed
        ):
            if _scan_schedule_default is not None:
                _scan_schedule_default.shutdown()
            _scan_schedule_default = ScanScheduleScheduler()
        scheduler = _scan_schedule_default
    scheduler.ensure_started()
    return scheduler


def scan_schedule_snapshot() -> dict[str, Any]:
    return scan_schedule_service().snapshot()


def update_scan_schedule(
    payload: Any, *, now: float | None = None
) -> dict[str, Any]:
    return scan_schedule_service().update(payload, now=now)


def _shutdown_scan_schedule() -> None:
    global _scan_schedule_default
    with _scan_schedule_lock:
        scheduler = _scan_schedule_default
        _scan_schedule_default = None
    if scheduler is not None:
        scheduler.shutdown()


def service():
    global _default
    created = False
    with _default_lock:
        root = storage.data_root().resolve()
        if _default is None or _default.root != root or _default.closed:
            if _default is not None:
                _default.shutdown()
            _default = IndexJobs()
            created = True
        current = _default
    if created:
        try:
            scan_schedule_service()
        except Exception:  # noqa: BLE001 - 调度器启动失败不得阻断索引服务
            _LIFECYCLE_LOG.exception("定时增量扫描调度器启动失败")
    return current


def shutdown():
    """应用关闭只停止自身索引线程，不清理任务、资产和用户文件。"""
    _shutdown_scan_schedule()
    if _default is not None:
        _default.shutdown()
    # QIN-722：即使未创建默认索引实例，也确保释放富化热路径的缓存写连接。
    from gw.asset_registry import store as registry_store

    registry_store.close_cached_writers()
    try:
        from gw.asset_registry.dedup_confirm import shutdown as shutdown_dedup_confirm

        shutdown_dedup_confirm()
    except Exception:
        pass


def _active_job_count():
    if _default is None:
        return 0
    return _default.active_job_count()


def _quiesce_asset_index_writes():
    """QIN-722：写窗口静默时释放富化缓存的 SQLite 写连接，避免迁移/清理被句柄阻塞。"""
    from gw.asset_registry import store as registry_store

    registry_store.close_cached_writers()


def _register_write_window_host():
    from gw.core.write_window import get_write_window

    get_write_window().register_host(
        "asset_index", _active_job_count, quiesce=_quiesce_asset_index_writes
    )


_register_write_window_host()
