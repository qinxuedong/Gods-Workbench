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

"""索引任务基础常量、重试配额、身份校验与任务状态持久化存储。"""

from __future__ import annotations

import copy
import hashlib
import json
import logging
import math
import os
import threading
import time
from pathlib import Path
from typing import Any

from gw.core import storage
from gw.core.auth import EDIT_ROLES
from gw.core.config import load_runtime_auth_config
from gw.core.errors import CleanroomException
from gw.core.runtime_paths import RUNTIME_PATH_ENV_NAMES

MAX_ACTIVE = 16
MAX_JOBS = 1000
MAX_FILES = 250000
MAX_ENTRIES = 500000
# 等待同一根快照键的 single-flight 构建结果上限；超时后自行构建。
ROOT_SNAPSHOT_WAIT_SECONDS = 30.0
_LIFECYCLE_LOG = logging.getLogger("gw.asset_registry.index_jobs")
# 单文件完整 sha256 上限：超过该大小的文件改用采样哈希。
# 完整哈希大文件代价过高（试点库 102 个 >512MiB 文件占 48.4% 字节），
# 原 413 fail-fast 会让整单索引失败，改为首尾 4MiB + 长度的采样哈希。
_HASH_LIMIT_BYTES = 512 * 1024 * 1024


_HASH_SAMPLE_BYTES = 4 * 1024 * 1024
# 采样哈希域分离前缀：摘要输入与完整 sha256（纯文件字节流）结构不同，
# 理论碰撞空间互斥；查重组按值分组时两种模式不会交叉误配。
_SAMPLED_HASH_DOMAIN = b"gw-asset-registry-sampled-sha256-v1"
# 跨根搬家/本地拷至 NAS 的轻量内容采样指纹。文件大小 + 头/中/尾
# 各 32KiB 小块（只读打开，不改源文件），用于反查资产库中已算出的全量哈希、
# 切镜元数据与镜头向量，命中唯一一致内容实体时直接继承。
_CONTENT_FINGERPRINT_SAMPLE_BYTES = 32 * 1024
_CONTENT_FINGERPRINT_DOMAIN = b"gw-asset-registry-content-fingerprint-v1"
CONTENT_FINGERPRINT_FIELD = "content_fingerprint"
# hash_mode 诚实标记：完整哈希素材登记 "full"，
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
# 同因连续失败重试上限与扫描期增量批落库参数（均可经环境变量调优）。
DEFAULT_MAX_RETRY_FAILURES = 5
MAX_RETRY_FAILURES_MIN = 1
MAX_RETRY_FAILURES_MAX = 100
MAX_RETRY_FAILURES_ENV = "GW_INDEX_JOB_MAX_RETRY_FAILURES"
SCAN_CHECKPOINT_BATCH_SIZE_DEFAULT = 500
SCAN_CHECKPOINT_BATCH_SIZE_ENV = "GW_INDEX_SCAN_BATCH_SIZE"
SCAN_CHECK_CACHE_TTL_SECONDS = 0.25
CONTENT_LABEL_MIN_INTERVAL_ENV = "GW_CONTENT_LABELS_MIN_INTERVAL_MS"
CONTENT_LABEL_MIN_INTERVAL_DEFAULT_MS = 1000
CONTENT_LABEL_MIN_INTERVAL_MAX_MS = 60000
CONTENT_LABEL_MAX_ASSETS = 1000
CONTENT_LABEL_MAX_ROOTS = 64
CONTENT_LABEL_FAILED_CODE = "CONTENT_LABEL_FAILED"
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
_INTERRUPT_ERROR_CODES = frozenset(
    {"INDEX_PROCESS_INTERRUPTED", "INDEX_ENRICH_INTERRUPTED", "INDEX_CANCELLED"}
)


def _retry_is_interrupt(job: dict) -> bool:
    """ R2（S1）：中断/取消不计失败额度（含 *_INTERRUPTED / *_CANCELLED）。"""
    error_code = str(job.get("error_code") or "")
    status = str(job.get("status") or "")
    return (
        status in {"interrupted", "cancelled"}
        or error_code in _INTERRUPT_ERROR_CODES
        or error_code.endswith(("_INTERRUPTED", "_CANCELLED"))
    )


def _retry_failure_usage(job: dict) -> tuple[int, int]:
    """retry 失败额度的唯一取数口径，返回 ``(used, limit)``。

    ``consecutive_failures`` 缺失（旧任务）时回退到旧的 ``attempt`` 口径
    （``attempt < max_attempts`` 才可重试），与 ``evaluate_retry_quota`` 同源，
    供 ``attempts_remaining`` 等读数复用，避免口径分裂。
     R2（S1）：旧任务处于中断/取消时按 ``used=0``，与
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
    """全仓唯一的 retry 额度判定（ 语义）。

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


SCAN_SCHEDULE_ACTOR_MODE = "scan_scheduler"
SCAN_SCHEDULE_ACTOR_SUBJECT = "system:scan-scheduler"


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
    # 定时扫描任务由系统调度器代发，管理员/编辑可在任务中心查看同一素材库任务。
    return (
        job.get("_owner") == _scheduled_job_owner()
        and str(actor.get("role") or "") in EDIT_ROLES
    )


def _runtime_path_configuration():
    return tuple((name, os.environ.get(name)) for name in RUNTIME_PATH_ENV_NAMES)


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
        """调用方已持事务锁时的落盘体；进度快照可省略高频 os.fsync。"""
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


class _ScanFiles(list):
    """扫描结果：保持 list 语义，附带统计与后台富化任务。"""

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


def _admission(actor):
    """只检查服务器本地可撤销授权；不把会话有效冒称远端IdP实时授权。"""
    if (
        actor.get("mode") == SCAN_SCHEDULE_ACTOR_MODE
        and actor.get("subject") == SCAN_SCHEDULE_ACTOR_SUBJECT
        and actor.get("role") in EDIT_ROLES
    ):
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


_JOB_TYPE_MAP = {
    "reindex": "asset.index",
    "shot_vectors": "asset.shot_vectors",
    "asr_transcription": "asset.asr_transcription",
    "video_descriptions": "asset.video_descriptions",
    "content_labels": "asset.content_labels",
}

_JOB_NAME_MAP = {
    "reindex": "重建素材索引",
    "shot_vectors": "生成镜头视觉向量",
    "asr_transcription": "转写视频台词",
    "video_descriptions": "生成视频镜头描述与标签",
    "content_labels": "批量生成内容级标签",
}


def _build_submit_job_record(
    job_id: str,
    kind: str,
    actor: dict[str, Any],
    fingerprint: str,
    request: dict[str, Any],
    request_digest: str,
    execution_context: dict[str, Any],
) -> dict[str, Any]:
    """构造新入队索引任务的持久化记录结构。"""
    return {
        "job_id": job_id,
        "job_type": _JOB_TYPE_MAP.get(kind, "asset.index.sync"),
        "name": _JOB_NAME_MAP.get(kind, "同步索引差集"),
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


def _valid_auto_content_labels(asset, repo, video_descriptions) -> list[dict]:
    """过滤并归一化资产上可复用的自动内容标签列表。"""
    raw = asset.get("content_labels")
    if not isinstance(raw, list):
        return []
    labels = []
    seen = set()
    for entry in raw:
        if not isinstance(entry, dict) or entry.get("status") != repo.CONTENT_LABEL_STATUS_AUTO:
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
