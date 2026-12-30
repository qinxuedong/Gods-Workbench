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

"""媒体子模块：preview_all_jobs。"""

from __future__ import annotations

import threading
import time
import traceback
from concurrent.futures import FIRST_COMPLETED, ThreadPoolExecutor, wait
from pathlib import Path
from typing import Any

from gw.core import storage
from gw.core.errors import CleanroomException



def _repo() -> Any:
    from gw.media import repository as _r

    return _r


PREVIEW_ALL_SCOPE = "library"

PREVIEW_ALL_WIDTH = 256

PREVIEW_ALL_MODES = ("fill", "rebuild")

PREVIEW_ALL_THROTTLE_SECONDS = 0.02

PREVIEW_ALL_DEFAULT_WORKERS = 4

PREVIEW_ALL_MAX_WORKERS = 8

_PREVIEW_ALL_FLUSH_EVERY = 10

def _preview_all_asset_ids() -> list[str]:
    """全库可预热素材 id（预热范围，不生成任何东西）。

    枚举口径统一收敛到注册表的 ``preview_asset_ids()``，与资产面板
    facets 同源；不再按顶层 ``kind`` 白名单过滤，否则 ``kind="indexed"`` 的
    索引素材会被整体漏掉，任务空跑却报「已完成」。
    """
    from gw.asset_registry import repository as asset_repo

    try:
        return asset_repo.preview_asset_ids()
    except Exception:  # noqa: BLE001 - 注册表不可读时按空范围失败关闭，不越权预热
        return []

def _preview_cache_hit(
    asset_id: str,
    path: Path,
    width: int,
    settings: dict[str, Any],
    *,
    directory: Path | None = None,
) -> bool:
    """与 ``preview_bytes`` 同一口径探测缓存是否新鲜（只 stat，不解码不读字节）。

    探测本身失败（目录不可解析、源文件 stat 失败等）一律按「未命中」处理：
    命中判定只是省一次生成，不能因为它把可生成的项记成失败。

    ``directory`` 由批量预热传入：缓存目录按源目录分桶，同一分桶在一次预热里
    解析一次即可，逐项解析会把进程内的目录锁压成串行瓶颈。
    """
    try:
        image_format = _repo()._thumbnail_format(settings)
        identity = _repo()._preview_source_identity(path)
        if directory is None:
            _, directory = _repo().resolve_cache_directory(settings, path)
        key = _repo()._thumbnail_key(asset_id, path)
        video = path.suffix.lower() in _repo()._VIDEO_SUFFIXES
        target = directory / _repo()._preview_cache_name(
            key, width, identity, video=video, image_format=image_format
        )
        return _repo()._cache_is_fresh(target, path)
    except (CleanroomException, OSError):
        return False


def _preview_all_workers(payload: dict[str, Any] | None) -> int:
    """并发度：显式 ``workers`` 优先，否则按 CPU 数收敛到默认值。"""
    raw = (payload or {}).get("workers")
    if raw is not None:
        try:
            requested = int(raw)
        except (TypeError, ValueError):
            raise CleanroomException(
                400,
                "INVALID_PREVIEW_WORKERS",
                "workers 必须是 1 到 %d 的整数" % PREVIEW_ALL_MAX_WORKERS,
            ) from None
        return max(1, min(PREVIEW_ALL_MAX_WORKERS, requested))
    cpu = _repo().os.cpu_count() or 4
    return max(1, min(PREVIEW_ALL_DEFAULT_WORKERS, max(1, cpu // 4)))


def _run_preview_all(
    job_id: str,
    asset_ids: list[str],
    width: int,
    throttle: float,
    *,
    mode: str = "fill",
    workers: int = 1,
    resolved_paths: dict[str, Path] | None = None,
    manual_work_started: bool = False,
) -> None:
    """预热线程入口：兜住任何逃逸异常，保证任务不会永久停在 ``running``。"""
    try:
        _drive_preview_all(
            job_id,
            asset_ids,
            width,
            throttle,
            mode=mode,
            workers=workers,
            resolved_paths=resolved_paths,
        )
    except BaseException as exc:  # noqa: BLE001 - 线程死亡必须收敛为可见失败
        _repo()._fail_preview_all_job(job_id, "PREVIEW_ALL_CRASHED", exc)
    finally:
        _repo()._mark_preview_all_live(job_id, False)
        if manual_work_started:
            _repo()._end_manual_preview_activity()


def _prepare_preview_all_rebuild(
    job_id: str, settings: dict[str, Any] | None
) -> int | None:
    if settings is None:
        _repo()._update_preview_all_job(
            job_id,
            status="failed",
            state="failed",
            error="PREVIEW_CACHE_UNAVAILABLE",
            finished_at=storage.now_iso(),
        )
        return None
    try:
        root = _repo().cache_root_path(settings)
        cleared = _repo()._delete_cache_artifacts(root)
        _repo()._prune_empty_dirs(root)
        return cleared
    except (CleanroomException, OSError):
        _repo()._update_preview_all_job(
            job_id,
            status="failed",
            state="failed",
            error="PREVIEW_CACHE_CLEAR_FAILED",
            finished_at=storage.now_iso(),
        )
        return None


def _resolve_preview_all_buckets(
    asset_ids: list[str],
    resolved_paths: dict[str, Path] | None,
    settings: dict[str, Any] | None,
) -> tuple[dict[str, Path], dict[Path, Path]]:
    resolved: dict[str, Path] = {
        str(k): v for k, v in (resolved_paths or {}).items() if isinstance(v, Path)
    }
    if not resolved and asset_ids:
        try:
            from gw.asset_registry import repository as asset_repo

            resolved = asset_repo.media_files(asset_ids)
        except Exception:  # noqa: BLE001 - 批量预解析失败不改变逐项失败语义
            resolved = {}
    cache_dirs: dict[Path, Path] = {}
    bucket_samples: dict[Path, Path] = {}
    for _path in resolved.values():
        bucket_samples.setdefault(_path.parent, _path)
    for _sample in bucket_samples.values():
        try:
            _, _directory = _repo().resolve_cache_directory(settings, _sample)
        except (CleanroomException, OSError):
            continue
        cache_dirs[_sample.parent] = _directory
    return resolved, cache_dirs


def _tally_preview_outcomes(
    done: set[Any],
    counts: dict[str, int],
    total: int,
    *,
    catch_exceptions: bool = False,
) -> int:
    completed = 0
    for future in done:
        if catch_exceptions:
            try:
                outcome = future.result()
            except Exception:  # noqa: BLE001
                outcome = "failed"
        else:
            outcome = future.result()
        if outcome == "generated":
            counts["generated"] += 1
        elif outcome == "skipped":
            counts["skipped"] += 1
        else:
            counts["failed"] += 1
        counts["processed"] = min(total, counts["processed"] + 1)
        completed += 1
    return completed


def _run_preview_all_window(
    job_id: str,
    asset_ids: list[str],
    total: int,
    workers: int,
    throttle: float,
    control: Any,
    warm_one: Any,
) -> tuple[dict[str, int], bool]:
    counts = {"processed": 0, "generated": 0, "skipped": 0, "failed": 0}
    last_flush = 0.0

    def flush(force: bool = False) -> None:
        nonlocal last_flush
        now = time.monotonic()
        if not force and now - last_flush < 0.5:
            return
        last_flush = now
        _repo()._update_preview_all_job(
            job_id,
            progress={**counts, "total": total},
        )

    cancelled = False
    pool = ThreadPoolExecutor(
        max_workers=max(1, workers), thread_name_prefix="preview-warm"
    )
    try:
        window = max(1, workers * 2)
        pending: set[Any] = set()
        iterator = iter(asset_ids)

        def refill() -> None:
            while len(pending) < window:
                asset_id = next(iterator, None)
                if asset_id is None:
                    break
                pending.add(pool.submit(warm_one, asset_id))

        refill()
        since_throttle = 0
        while pending:
            if control.cancelled:
                cancelled = True
                break
            if control.paused:
                _repo()._update_preview_all_job(job_id, status="paused", state="paused")
                if control.wait_until_runnable() or control.cancelled:
                    cancelled = True
                    break
                _repo()._update_preview_all_job(job_id, status="running", state="running")
            done, pending = wait(pending, return_when=FIRST_COMPLETED)
            since_throttle += _tally_preview_outcomes(done, counts, total)
            refill()
            flush()
            if throttle > 0 and (since_throttle >= window or not pending):
                since_throttle = 0
                time.sleep(throttle)
        if cancelled and pending:
            done, pending = wait(pending)
            _tally_preview_outcomes(done, counts, total, catch_exceptions=True)
            flush(force=True)
        flush(force=True)
    finally:
        pool.shutdown(wait=True, cancel_futures=True)
        _repo()._drop_preview_all_control(job_id, control)
    return counts, cancelled


def _finish_preview_all_job(
    job_id: str,
    started: float,
    total: int,
    counts: dict[str, int],
    *,
    cleared: int,
    mode: str,
    width: int,
    workers: int,
    cancelled: bool,
) -> None:
    result = {
        "total": total,
        **counts,
        "cleared": cleared,
        "mode": mode,
        "width": width,
        "workers": workers,
        "elapsed_seconds": round(time.monotonic() - started, 1),
    }
    if cancelled:
        _repo()._update_preview_all_job(
            job_id,
            status="cancelled",
            state="cancelled",
            result={**result, "cancelled": True},
            error=None,
            finished_at=storage.now_iso(),
        )
        return
    status = "failed" if total and counts["failed"] == total else "succeeded"
    _repo()._update_preview_all_job(
        job_id,
        status=status,
        state=status,
        result=result,
        error="PREVIEW_ALL_FAILED" if status == "failed" else None,
        finished_at=storage.now_iso(),
    )


def _drive_preview_all(
    job_id: str,
    asset_ids: list[str],
    width: int,
    throttle: float,
    *,
    mode: str = "fill",
    workers: int = 1,
    resolved_paths: dict[str, Path] | None = None,
) -> None:
    """守护线程主体：按批并发预热，已有新鲜缓存直接跳过（幂等），单项失败不中断整批。"""
    started = time.monotonic()
    total = len(asset_ids)
    cleared = 0
    control = _repo()._preview_all_control(job_id)
    try:
        settings: dict[str, Any] | None = _repo().get_thumbnail_settings()
    except CleanroomException:
        settings = None
    if mode == "rebuild":
        rebuilt = _prepare_preview_all_rebuild(job_id, settings)
        if rebuilt is None:
            return
        cleared = rebuilt
    resolved, cache_dirs = _resolve_preview_all_buckets(asset_ids, resolved_paths, settings)
    cache_dir_lock = threading.Lock()

    def warm_one(asset_id: str) -> str:
        try:
            path = resolved.get(asset_id) or _repo()._registry_path(asset_id)
            bucket = path.parent
            with cache_dir_lock:
                directory = cache_dirs.get(bucket)
            if directory is None:
                _, directory = _repo().resolve_cache_directory(settings, path)
                with cache_dir_lock:
                    cache_dirs[bucket] = directory
            if (
                mode != "rebuild"
                and settings is not None
                and _preview_cache_hit(asset_id, path, width, settings, directory=directory)
            ):
                return "skipped"
            _repo().preview_bytes(
                {
                    "asset_id": asset_id,
                    "w": width,
                    "_resolved_path": path,
                    "_settings": settings,
                    "_cache_dir": directory,
                    "_skip_prune": True,
                }
            )
            return "generated"
        except Exception as exc:  # noqa: BLE001 - 坏文件/解码异常只影响该项
            traceback.print_exception(type(exc), exc, exc.__traceback__)
            return "failed"

    counts, cancelled = _run_preview_all_window(
        job_id, asset_ids, total, workers, throttle, control, warm_one
    )
    _finish_preview_all_job(
        job_id,
        started,
        total,
        counts,
        cleared=cleared,
        mode=mode,
        width=width,
        workers=workers,
        cancelled=cancelled,
    )


def start_preview_all_job(payload: dict[str, Any]) -> tuple[str, str, int]:
    """手动提交期间先让自动 worker 停止领取下一项。"""
    with _repo().manual_preview_activity():
        return _start_preview_all_job(payload)


def _reuse_or_reap_preview_all_job() -> tuple[str, str, int] | None:
    state = _repo()._job_state().read()
    for record in (state.get("jobs") or {}).values():
        if record.get("kind") != "preview_all":
            continue
        if record.get("status") not in ("queued", "running", "paused"):
            continue
        existing_id = str(record.get("job_id") or "")
        if _repo()._preview_all_live(existing_id):
            return (
                existing_id,
                "/api/asset-thumbnails/jobs/%s" % existing_id,
                int((record.get("progress") or {}).get("total") or 0),
            )
        _repo()._update_preview_all_job(
            existing_id,
            status="failed",
            state="failed",
            error="PREVIEW_ALL_INTERRUPTED",
            finished_at=storage.now_iso(),
        )
    return None


def _create_preview_all_job_record(mode: str, workers: int, total: int) -> str:
    def mutate(raw: dict[str, Any]) -> str:
        raw["sequence"] = int(raw.get("sequence", 0)) + 1
        job_id = "pjob_%04d" % raw["sequence"]
        raw.setdefault("jobs", {})[job_id] = {
            "job_id": job_id,
            "status": "running",
            "state": "running",
            "kind": "preview_all",
            "mode": mode,
            "workers": workers,
            "progress": {
                "processed": 0,
                "total": total,
                "generated": 0,
                "skipped": 0,
                "failed": 0,
            },
            "result": None,
            "error": None,
            "created_at": storage.now_iso(),
            "finished_at": None,
        }
        raw["revision"] = int(raw.get("revision") or 1) + 1
        return job_id

    return _repo()._job_state().mutate(mutate)


def _start_preview_all_job(payload: dict[str, Any]) -> tuple[str, str, int]:
    """启动全库预览缓存预热：立即返回稳定 job_id，由守护线程真实推进。"""
    mode = str((payload or {}).get("mode") or "fill").strip().lower()
    if mode not in PREVIEW_ALL_MODES:
        raise CleanroomException(400, "INVALID_PREVIEW_MODE", "mode 只接受 fill / rebuild")
    existing = _reuse_or_reap_preview_all_job()
    if existing is not None:
        return existing
    resolved_paths: dict[str, Path] = {}
    try:
        from gw.asset_registry import repository as asset_repo

        resolved_paths = asset_repo.preview_asset_paths()
    except Exception:  # noqa: BLE001 - 注册表不可读时按空范围失败关闭，不越权预热
        resolved_paths = {}
    asset_ids = sorted(resolved_paths)
    try:
        width = int((payload or {}).get("width") or PREVIEW_ALL_WIDTH)
    except (TypeError, ValueError):
        width = PREVIEW_ALL_WIDTH
    width = max(64, min(2048, width))
    workers = _preview_all_workers(payload)
    throttle = PREVIEW_ALL_THROTTLE_SECONDS
    raw_throttle = (payload or {}).get("throttle_ms")
    if raw_throttle is not None:
        try:
            throttle = max(0.0, min(1.0, float(raw_throttle) / 1000.0))
        except (TypeError, ValueError):
            throttle = PREVIEW_ALL_THROTTLE_SECONDS
    job_id = _create_preview_all_job_record(mode, workers, len(asset_ids))
    if asset_ids or mode == "rebuild":
        _repo()._drop_preview_all_control(job_id)
        _repo()._mark_preview_all_live(job_id, True)
        _repo()._begin_manual_preview_activity()
        try:
            threading.Thread(
                target=_run_preview_all,
                args=(job_id, asset_ids, width, throttle),
                kwargs={
                    "mode": mode,
                    "workers": workers,
                    "resolved_paths": resolved_paths,
                    "manual_work_started": True,
                },
                name="preview-all-%s" % job_id,
                daemon=True,
            ).start()
        except (OSError, RuntimeError):
            _repo()._mark_preview_all_live(job_id, False)
            _repo()._end_manual_preview_activity()
            _repo()._update_preview_all_job(
                job_id,
                status="failed",
                state="failed",
                error="PREVIEW_ALL_START_FAILED",
                finished_at=storage.now_iso(),
            )
    else:
        _repo()._update_preview_all_job(
            job_id,
            status="succeeded",
            state="succeeded",
            result={
                "total": 0,
                "generated": 0,
                "skipped": 0,
                "failed": 0,
                "cleared": 0,
                "mode": mode,
                "width": width,
                "elapsed_seconds": 0.0,
            },
            finished_at=storage.now_iso(),
        )
    return job_id, "/api/asset-thumbnails/jobs/%s" % job_id, len(asset_ids)
