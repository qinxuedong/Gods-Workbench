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

"""媒体子模块：preview_prewarmer。"""

from __future__ import annotations

import contextlib
import logging
import threading
import time
from contextlib import contextmanager
from typing import Any

from gw.core import storage
from gw.core.errors import CleanroomException


def _repo() -> Any:
    from gw.media import repository as _r

    return _r


_PREVIEW_AUTO_CONDITION = threading.Condition(threading.RLock())

_PREVIEW_AUTO_THREAD: threading.Thread | None = None

_PREVIEW_AUTO_STOP = False

_PREVIEW_AUTO_PENDING = False

_PREVIEW_AUTO_INDEX_JOBS: Any = None

_PREVIEW_AUTO_LAST_ACTIVITY = time.monotonic()

_PREVIEW_AUTO_ACTIVE_REQUESTS = 0

_PREVIEW_AUTO_MANUAL_WORK = 0

_PREVIEW_AUTO_IDLE_SECONDS = 2.0

_PREVIEW_AUTO_LOG = logging.getLogger("gw.media.preview_auto")

@contextmanager
def preview_request_activity():
    """让自动预热在媒体预览请求结束两秒后再领取下一个素材。"""
    global _PREVIEW_AUTO_ACTIVE_REQUESTS, _PREVIEW_AUTO_LAST_ACTIVITY
    with _PREVIEW_AUTO_CONDITION:
        _PREVIEW_AUTO_ACTIVE_REQUESTS += 1
        _PREVIEW_AUTO_LAST_ACTIVITY = time.monotonic()
        _PREVIEW_AUTO_CONDITION.notify_all()
    try:
        yield
    finally:
        with _PREVIEW_AUTO_CONDITION:
            _PREVIEW_AUTO_ACTIVE_REQUESTS = max(0, _PREVIEW_AUTO_ACTIVE_REQUESTS - 1)
            _PREVIEW_AUTO_LAST_ACTIVITY = time.monotonic()
            _PREVIEW_AUTO_CONDITION.notify_all()

@contextmanager
def manual_preview_activity():
    """手动出图期间自动预热停止领取新素材。"""
    global _PREVIEW_AUTO_MANUAL_WORK, _PREVIEW_AUTO_LAST_ACTIVITY
    with _PREVIEW_AUTO_CONDITION:
        _PREVIEW_AUTO_MANUAL_WORK += 1
        _PREVIEW_AUTO_LAST_ACTIVITY = time.monotonic()
        _PREVIEW_AUTO_CONDITION.notify_all()
    try:
        yield
    finally:
        with _PREVIEW_AUTO_CONDITION:
            _PREVIEW_AUTO_MANUAL_WORK = max(0, _PREVIEW_AUTO_MANUAL_WORK - 1)
            _PREVIEW_AUTO_LAST_ACTIVITY = time.monotonic()
            _PREVIEW_AUTO_CONDITION.notify_all()

def _begin_manual_preview_activity() -> None:
    global _PREVIEW_AUTO_MANUAL_WORK, _PREVIEW_AUTO_LAST_ACTIVITY
    with _PREVIEW_AUTO_CONDITION:
        _PREVIEW_AUTO_MANUAL_WORK += 1
        _PREVIEW_AUTO_LAST_ACTIVITY = time.monotonic()
        _PREVIEW_AUTO_CONDITION.notify_all()

def _end_manual_preview_activity() -> None:
    global _PREVIEW_AUTO_MANUAL_WORK, _PREVIEW_AUTO_LAST_ACTIVITY
    with _PREVIEW_AUTO_CONDITION:
        _PREVIEW_AUTO_MANUAL_WORK = max(0, _PREVIEW_AUTO_MANUAL_WORK - 1)
        _PREVIEW_AUTO_LAST_ACTIVITY = time.monotonic()
        _PREVIEW_AUTO_CONDITION.notify_all()

def _auto_preview_candidate_ids() -> list[str]:
    """仅从本地注册表与设置快照选出可见图片/视频，不解析媒体文件路径。"""
    from gw.asset_registry import repository as asset_repo

    settings = _repo().get_thumbnail_settings()
    if str(settings.get("mode") or "source") != "source" or _repo()._cache_folder_name(settings) != _repo().DEFAULT_CACHE_FOLDER:
        return []
    try:
        raw = asset_repo.readonly_registry_snapshot()
        removed = asset_repo._removed_root_ids()
        from gw.settings.service import default_storage_settings_service

        settings_snapshot = default_storage_settings_service.get_snapshot()
        hidden_keys = tuple(getattr(settings_snapshot, "hidden_asset_root_keys", ()) or ())
        allowed_state = storage._allowed_roots_state()
    except Exception:  # noqa: BLE001 - 配置不完整时不启动自动访问来源
        return []
    selected = []
    for asset_id, asset in sorted((raw.get("assets") or {}).items()):
        if not isinstance(asset, dict) or asset.get("archived") or asset.get("is_remote") is True:
            continue
        if not asset_repo._visible(asset) or asset_repo._is_removed_asset(asset, removed):
            continue
        try:
            category = asset_repo._asset_category(asset)
        except Exception as exc:  # noqa: BLE001 - malformed legacy projection is not previewable
            _PREVIEW_AUTO_LOG.debug("跳过不可预览的异常资产投影: %s", exc)
            continue
        if category not in {"image", "video"}:
            continue
        if hidden_keys:
            source_path = _repo()._registered_source_path(asset, raw, allowed_state, settings_snapshot)
            if source_path is None or _repo()._path_is_hidden(source_path, hidden_keys, allowed_state):
                continue
        selected.append(str(asset_id))
    return selected

def _preview_index_is_active(index_jobs_service: Any) -> bool:
    try:
        return bool(index_jobs_service and index_jobs_service.active_job_count() > 0)
    except Exception:  # noqa: BLE001 - fail closed while index state is uncertain
        return True

def _preview_auto_wait_until_idle(index_jobs_service: Any) -> bool:
    global _PREVIEW_AUTO_LAST_ACTIVITY
    while True:
        with _PREVIEW_AUTO_CONDITION:
            if _PREVIEW_AUTO_STOP:
                return False
            now = time.monotonic()
            busy = _PREVIEW_AUTO_ACTIVE_REQUESTS > 0 or _PREVIEW_AUTO_MANUAL_WORK > 0
            index_active = _preview_index_is_active(index_jobs_service)
            if index_active:
                _PREVIEW_AUTO_LAST_ACTIVITY = now
            idle_for = now - _PREVIEW_AUTO_LAST_ACTIVITY
            if not busy and not index_active and idle_for >= _PREVIEW_AUTO_IDLE_SECONDS:
                return True
            _PREVIEW_AUTO_CONDITION.wait(timeout=min(0.25, max(0.02, _PREVIEW_AUTO_IDLE_SECONDS - idle_for)))

def _preview_auto_yield_between_items() -> None:
    """逐项释放调度机会；新来的交互/索引信号可立即唤醒并暂停后续项。"""
    with _PREVIEW_AUTO_CONDITION:
        if not _PREVIEW_AUTO_STOP:
            _PREVIEW_AUTO_CONDITION.wait(timeout=0.01)

def _run_auto_preview_item(asset_id: str) -> None:
    # 桌面端 Chromium/WebView2 原生不支持 JXL；配置为 jxl 时预热产出通用 .webp 快缓存，
    # 避免耗费大量 ffmpeg 进程后仍导致浏览器首次访问全量未命中。
    payload: dict[str, Any] = {"asset_id": asset_id, "w": _repo().PREVIEW_ALL_WIDTH}
    with contextlib.suppress(Exception):  # 设置不可读时沿用默认预热口径
        if _repo()._thumbnail_format(_repo().get_thumbnail_settings()) == "jxl":
            payload["fallback"] = "webp"
    try:
        hit = _repo().preview_fast_cache(payload)
        if hit is not None:
            return
        descriptor = _repo().preview_etag(payload)
        if descriptor is None:
            _PREVIEW_AUTO_LOG.info("自动预热跳过素材 %s：安全路径未解析", asset_id)
            return
        enriched = dict(payload)
        enriched.update(
            {
                "_resolved_path": descriptor["path"],
                "_settings": descriptor["settings"],
                "_cache_dir": descriptor["cache_dir"],
                "_source": descriptor["source"],
                "_identity": descriptor["identity"],
            }
        )
        result = _repo().preview_bytes(enriched)
        _repo().write_preview_fast_cache(payload, descriptor, result)
    except Exception as exc:  # noqa: BLE001 - one failed source never stops the sweep
        code = str(getattr(exc, "code", "") or type(exc).__name__)
        _PREVIEW_AUTO_LOG.warning("自动预热素材 %s 失败：%s", asset_id, code)

def _preview_auto_worker(index_jobs_service: Any) -> None:
    global _PREVIEW_AUTO_PENDING
    queue: list[str] = []
    while True:
        with _PREVIEW_AUTO_CONDITION:
            if _PREVIEW_AUTO_STOP:
                return
            refresh = _PREVIEW_AUTO_PENDING
            if refresh:
                _PREVIEW_AUTO_PENDING = False
                queue = []
        if refresh:
            queue = _repo()._auto_preview_candidate_ids()
        if not queue:
            with _PREVIEW_AUTO_CONDITION:
                if _PREVIEW_AUTO_STOP:
                    return
                _PREVIEW_AUTO_CONDITION.wait(timeout=0.5)
            continue
        if not _repo()._preview_auto_wait_until_idle(index_jobs_service):
            return
        with _PREVIEW_AUTO_CONDITION:
            if _PREVIEW_AUTO_STOP:
                return
            if (
                _PREVIEW_AUTO_PENDING
                or _PREVIEW_AUTO_ACTIVE_REQUESTS > 0
                or _PREVIEW_AUTO_MANUAL_WORK > 0
                or _preview_index_is_active(index_jobs_service)
            ):
                continue
            asset_id = queue.pop(0)
        _repo()._run_auto_preview_item(asset_id)
        _repo()._preview_auto_yield_between_items()

def start_preview_auto_prewarmer(index_jobs_service: Any) -> bool:
    """恢复索引状态后启动单 worker 冷扫；pytest 中严格不启线程。"""
    global _PREVIEW_AUTO_THREAD, _PREVIEW_AUTO_STOP, _PREVIEW_AUTO_PENDING
    global _PREVIEW_AUTO_INDEX_JOBS, _PREVIEW_AUTO_LAST_ACTIVITY
    if "PYTEST_CURRENT_TEST" in _repo().os.environ:
        return False
    register_hooks = getattr(index_jobs_service, "register_lifecycle_hooks", None)
    if callable(register_hooks):
        register_hooks(
            "media_preview_auto",
            after_commit=lambda _service: notify_preview_index_complete(),
            before_shutdown=stop_preview_auto_prewarmer,
        )
    with _PREVIEW_AUTO_CONDITION:
        _PREVIEW_AUTO_INDEX_JOBS = index_jobs_service
        if _PREVIEW_AUTO_THREAD is not None and _PREVIEW_AUTO_THREAD.is_alive():
            return True
        _PREVIEW_AUTO_STOP = False
        _PREVIEW_AUTO_PENDING = True
        _PREVIEW_AUTO_LAST_ACTIVITY = time.monotonic()
        worker = threading.Thread(
            target=_preview_auto_worker,
            args=(index_jobs_service,),
            name="preview-auto-warm",
            daemon=True,
        )
        _PREVIEW_AUTO_THREAD = worker
        _repo()._PREVIEW_AUTO_THREAD = worker
        try:
            worker.start()
        except (OSError, RuntimeError):
            _PREVIEW_AUTO_THREAD = None
            _repo()._PREVIEW_AUTO_THREAD = None
            _PREVIEW_AUTO_INDEX_JOBS = None
            _PREVIEW_AUTO_PENDING = False
            return False
        return True

def notify_preview_index_complete() -> None:
    """合并成功索引信号，在当前单项结束后重新读取候选快照。"""
    global _PREVIEW_AUTO_PENDING
    if "PYTEST_CURRENT_TEST" in _repo().os.environ:
        return
    with _PREVIEW_AUTO_CONDITION:
        if _PREVIEW_AUTO_THREAD is None or not _PREVIEW_AUTO_THREAD.is_alive():
            return
        _PREVIEW_AUTO_PENDING = True
        _PREVIEW_AUTO_CONDITION.notify_all()

def stop_preview_auto_prewarmer(index_jobs_service: Any = None) -> None:
    """先停止并 join 自动源访问，再由 IndexJobs 关闭索引 executor。"""
    global _PREVIEW_AUTO_THREAD, _PREVIEW_AUTO_STOP, _PREVIEW_AUTO_PENDING
    global _PREVIEW_AUTO_INDEX_JOBS
    with _PREVIEW_AUTO_CONDITION:
        worker = _PREVIEW_AUTO_THREAD
        if worker is None or (index_jobs_service is not None and _PREVIEW_AUTO_INDEX_JOBS is not index_jobs_service):
            return
        _PREVIEW_AUTO_STOP = True
        _PREVIEW_AUTO_CONDITION.notify_all()
    if worker is not threading.current_thread():
        worker.join()
    with _PREVIEW_AUTO_CONDITION:
        if _PREVIEW_AUTO_THREAD is worker:
            _PREVIEW_AUTO_THREAD = None
            _repo()._PREVIEW_AUTO_THREAD = None
            _PREVIEW_AUTO_INDEX_JOBS = None
            _PREVIEW_AUTO_STOP = False
            _PREVIEW_AUTO_PENDING = False


_PREVIEW_ALL_WRITE_ATTEMPTS = 5
_PREVIEW_ALL_LIVE: set[str] = set()
_PREVIEW_ALL_LIVE_LOCK = threading.Lock()
PREVIEW_ALL_CONTROL_ACTIONS = ("pause", "resume", "cancel")


def _update_preview_all_job(job_id: str, **changes: Any) -> None:
    """按稳定 job_id 局部更新任务记录；任务已被清理时静默跳过。"""

    def mutate(raw: dict[str, Any]) -> Any:
        job = (raw.get("jobs") or {}).get(job_id)
        if job is None:
            return None
        job.update(changes)
        raw["revision"] = int(raw.get("revision") or 1) + 1
        return job

    for attempt in range(_PREVIEW_ALL_WRITE_ATTEMPTS):
        try:
            _repo()._job_state().mutate(mutate)
            return
        except OSError:
            if attempt + 1 >= _PREVIEW_ALL_WRITE_ATTEMPTS:
                raise
            time.sleep(0.02 * (attempt + 1))


def _mark_preview_all_live(job_id: str, live: bool) -> None:
    """登记本进程内真正存活的预热任务；用于识别重启后遗留的 ``running`` 记录。"""
    with _PREVIEW_ALL_LIVE_LOCK:
        if live:
            _PREVIEW_ALL_LIVE.add(job_id)
        else:
            _PREVIEW_ALL_LIVE.discard(job_id)


def _preview_all_live(job_id: str) -> bool:
    with _PREVIEW_ALL_LIVE_LOCK:
        return job_id in _PREVIEW_ALL_LIVE


class _PreviewAllControl:
    """运行中任务的暂停 / 继续 / 取消信号（进程内，不落盘）。"""

    def __init__(self) -> None:
        self._cancel = threading.Event()
        self._running = threading.Event()
        self._running.set()

    def pause(self) -> None:
        self._running.clear()

    def resume(self) -> None:
        self._running.set()

    def cancel(self) -> None:
        self._cancel.set()
        self._running.set()

    @property
    def cancelled(self) -> bool:
        return self._cancel.is_set()

    @property
    def paused(self) -> bool:
        return not self._running.is_set()

    def wait_until_runnable(self, *, tick: float = 0.15) -> bool:
        """阻塞到可继续；返回 ``True`` 表示已被取消、应立即终止。"""
        while not self._running.wait(timeout=tick):
            if self._cancel.is_set():
                return True
        return self._cancel.is_set()


_PREVIEW_ALL_CONTROLS: dict[str, _PreviewAllControl] = {}
_PREVIEW_ALL_CONTROL_LOCK = threading.Lock()


def _preview_all_control(job_id: str) -> _PreviewAllControl:
    with _PREVIEW_ALL_CONTROL_LOCK:
        control = _PREVIEW_ALL_CONTROLS.get(job_id)
        if control is None:
            control = _PreviewAllControl()
            _PREVIEW_ALL_CONTROLS[job_id] = control
        return control


def _drop_preview_all_control(
    job_id: str, control: _PreviewAllControl | None = None
) -> None:
    """移除任务的信号对象；只删自己那一份，避免误删同 id 的新任务。"""
    with _PREVIEW_ALL_CONTROL_LOCK:
        if control is None or _PREVIEW_ALL_CONTROLS.get(job_id) is control:
            _PREVIEW_ALL_CONTROLS.pop(job_id, None)


def _fail_preview_all_job(job_id: str, code: str, exc: BaseException) -> None:
    """把任务收敛为 ``failed`` 并留下栈证据；连状态都写不进时只能吞掉。"""
    import traceback

    traceback.print_exception(type(exc), exc, exc.__traceback__)
    try:
        _update_preview_all_job(
            job_id,
            status="failed",
            state="failed",
            error=code,
            finished_at=storage.now_iso(),
        )
    except Exception as inner_exc:  # noqa: BLE001 - 状态文件不可写时已无补救余地
        _PREVIEW_AUTO_LOG.warning("写入预览全量任务失败状态异常 %s: %s", job_id, inner_exc)


def control_preview_all_job(
    job_id: str, payload: dict[str, Any]
) -> dict[str, Any]:
    """暂停 / 继续 / 取消运行中的预览预热任务，返回控制后的任务快照。"""
    action = str((payload or {}).get("action") or "").strip().lower()
    if action not in PREVIEW_ALL_CONTROL_ACTIONS:
        raise CleanroomException(
            400, "INVALID_PREVIEW_ACTION", "action 只接受 pause / resume / cancel"
        )
    record = _repo()._read_job_record(job_id)
    if not record or record.get("kind") != "preview_all":
        raise CleanroomException(404, "PREVIEW_JOB_NOT_FOUND", "预览缓存任务不存在")
    if record.get("status") not in ("queued", "running", "paused"):
        raise CleanroomException(
            409, "PREVIEW_JOB_FINISHED", "任务已结束，不能再暂停或取消"
        )
    with _PREVIEW_ALL_CONTROL_LOCK:
        control = _PREVIEW_ALL_CONTROLS.get(job_id)
    if control is None:
        _update_preview_all_job(
            job_id,
            status="failed",
            state="failed",
            error="PREVIEW_ALL_INTERRUPTED",
            finished_at=storage.now_iso(),
        )
        raise CleanroomException(
            409, "PREVIEW_JOB_NOT_RUNNING", "任务已随服务重启中断"
        )
    if action == "pause":
        control.pause()
        _update_preview_all_job(job_id, status="paused", state="paused")
    elif action == "resume":
        control.resume()
        _update_preview_all_job(job_id, status="running", state="running")
    else:
        control.cancel()
    return _repo().get_job(job_id)
