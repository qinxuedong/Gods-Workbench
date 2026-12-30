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

"""Enrich 流水线心跳、视频租约、并发闸门、水位线与中断诊断辅助。"""

from __future__ import annotations

import math
import threading
import time
from datetime import UTC, datetime

from gw.asset_registry.index_concurrency import (
    _enrich_hash_concurrency,
    _enrich_video_concurrency,
)
from gw.asset_registry.index_state_store import _LIFECYCLE_LOG
from gw.core import storage

ENRICH_HASH_CHUNK_BYTES = 8 * 1024 * 1024
ENRICH_BATCH_SIZE = 20
ENRICH_BATCH_INTERVAL_SECONDS = 1.5
# 单条目长时间无结果才视为卡死；暂停时长不计入，取消另有 _checkpoint 即时生效。
ENRICH_STALL_SECONDS = 600
# 富化通道活跃心跳。哈希按 chunk 上报；视频在 ffmpeg 子进程运行期间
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
        """距最近一次真实进展的秒数； 中断现场直接读取该口径。"""
        with self._lock:
            return max(0.0, time.monotonic() - self._last)


# worker 线程绑定当前任务的心跳。``_enrich_hash_value`` 保持既有签名，
# 在既有 monkeypatch 场景里仍从同一线程取到心跳，无需改测试桩。
_ENRICH_ACTIVITY = threading.local()


def _current_enrich_heartbeat():
    return getattr(_ENRICH_ACTIVITY, "heartbeat", None)


# ---------------------------------------------------------------------------
# enrich 跨趟水位线、复用/计算拆分与中断现场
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
    now_utc = datetime.now(UTC).replace(tzinfo=None)
    return max(0.0, (now_utc - parsed).total_seconds())


def _enrich_watermark_from(previous: object) -> dict | None:
    """从上一趟 enrich 摘要提取可续跑水位；没有有效水位返回 None。"""
    if not isinstance(previous, dict):
        return None
    # R2（N3）：损坏/非法水位（非整数、负数、bool 等）一律不采信。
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
    """ R2（N3）：识别损坏/不可解析的旧 ``enrich`` 水位，返回降级原因。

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
    """ R2（N1）：摘要新旧排序键（进展计数优先，其次最后更新时刻）。"""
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
    """ R2（N1）：进程退出恢复时取较新的 enrich 摘要并合并另一方缺省字段。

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

     R1（B3）：同一单元跨趟重复失败不再重复累加——只有尚未占满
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
    """ R1（B3）：回收上一趟失败名额；返回是否回收成功。"""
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
    """ R1（B3）：记一次本轮真实计算成功。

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
    """ R1（B4）：进度/水位/中断现场落盘失败只记一行日志，不阻断 enrich。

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


def _recover_enrich_pending_job(job: dict, receipt: dict) -> None:
    """将重启时仍处 enrich_pending 的任务收敛为可续跑的 interrupted 状态。"""
    receipt = dict(receipt)
    receipt.pop("enrich_pending", None)
    job_enrich = job.get("enrich")
    enrich_issue = _enrich_watermark_issue(job_enrich)
    if enrich_issue is not None:
        receipt_enrich = receipt.get("enrich")
        enrich: dict = {}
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
        enrich = _recover_enrich_summary(job_enrich, receipt.get("enrich"))
    enrich["interrupted"] = True
    enrich["interrupt_reason"] = "process_exit"
    detail = _enrich_interrupt_detail(
        enrich,
        reason="process_exit",
        attempt=int(job.get("attempt") or 0),
        heartbeat_age_seconds=_enrich_age_seconds_since(
            enrich.get("last_progress_at") or job.get("updated_at")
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
