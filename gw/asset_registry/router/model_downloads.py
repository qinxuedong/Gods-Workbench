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

"""ONNX 嵌入模型后台下载管理器。"""

from __future__ import annotations

import contextlib
import hashlib
import json
import logging
import os
import shutil
import threading
import time
from pathlib import Path
from typing import Any

from gw.asset_registry.router.vector_runtime import reset_embedder_and_query_cache
from gw.core import storage
from gw.core.errors import CleanroomException

_MODEL_DOWNLOAD_LOCK = threading.RLock()


_MODEL_DOWNLOAD_THREADS: dict[str, threading.Thread] = {}


_MODEL_DOWNLOAD_CANCEL_EVENTS: dict[str, threading.Event] = {}


_MODEL_DOWNLOAD_RECOVERED: set[str] = set()


_MODEL_DOWNLOAD_SHUTDOWN_ROOTS: set[str] = set()


_MODEL_DOWNLOAD_TERMINAL = {"completed", "failed", "cancelled", "interrupted"}


_MODEL_DOWNLOAD_ERROR_MESSAGES = {
    "INVALID_MIRROR": "模型下载镜像参数无效",
    "MIRROR_UNREACHABLE": "无法连接模型下载源",
    "HTTP_STATUS": "模型下载源返回异常响应",
    "CHECKSUM_MISMATCH": "模型文件大小或内容校验失败",
    "DISK_ERROR": "模型权重写入本地失败",
    "REDIRECT_BLOCKED": "模型下载跳转目标不受信任",
    "DOWNLOAD_FAILED": "模型权重下载失败",
    "CANCELLED": "模型下载任务已取消",
    "INTERRUPTED": "模型下载任务因进程退出中断",
    "PROBE_FAILED": "模型权重已落盘但就绪探针校验失败",
}


def _model_download_job_path(data_root: Path) -> Path:
    return data_root / "models" / "embeddings" / ".onnx-download" / "job.json"


def _read_download_job_raw(data_root: Path) -> dict[str, Any] | None:
    path = _model_download_job_path(data_root)
    if not path.is_file():
        return None
    try:
        payload = json.loads(path.read_text(encoding="utf-8"))
    except (OSError, ValueError):
        return None
    return payload if isinstance(payload, dict) else None


def _write_download_job(data_root: Path, job: dict[str, Any]) -> None:
    path = _model_download_job_path(data_root)
    try:
        path.parent.mkdir(parents=True, exist_ok=True)
        tmp_path = path.with_name(f"{path.name}.tmp")
        with tmp_path.open("w", encoding="utf-8") as handle:
            json.dump(job, handle, ensure_ascii=False, indent=2)
            handle.flush()
            with contextlib.suppress(OSError):
                os.fsync(handle.fileno())
        os.replace(tmp_path, path)
    except OSError:
        logging.getLogger(__name__).warning("模型下载任务状态落盘失败")


def _file_sha256(path: Path) -> str:
    digest = hashlib.sha256()
    with path.open("rb") as handle:
        for chunk in iter(lambda: handle.read(1024 * 1024), b""):
            digest.update(chunk)
    return digest.hexdigest()


def _model_dir_is_valid(model_dir: Path) -> bool:
    from gw.asset_registry import embedder as embedder_mod

    try:
        if embedder_mod._resolve_onnx_model_files(model_dir) is None:
            return False
        manifest_path = model_dir / "manifest.json"
        if not manifest_path.is_file():
            return False
        manifest = json.loads(manifest_path.read_text(encoding="utf-8"))
    except (OSError, ValueError, TypeError):
        return False
    if not isinstance(manifest, dict):
        return False
    files_meta = manifest.get("files")
    if not isinstance(files_meta, dict):
        return False
    for _remote, local_name in embedder_mod.ONNX_DOWNLOAD_FILES:
        meta = files_meta.get(local_name)
        if not isinstance(meta, dict):
            return False
        path = model_dir / local_name
        if not path.is_file():
            return False
        try:
            if path.stat().st_size != int(meta.get("size_bytes") or -1):
                return False
            if _file_sha256(path) != str(meta.get("sha256") or ""):
                return False
        except (OSError, ValueError):
            return False
    return True


def _cleanup_residual_download_dirs(data_root: Path) -> None:
    """清理 `.onnx-dl-*` 残留：有效目标优先；目标缺失/无效时恢复有效备份；
    备份与目标均不可校验时保留备份目录用于可诊断人工恢复，绝不静默删除。"""
    from gw.asset_registry import embedder as embedder_mod

    cache_root = Path(data_root) / "models" / "embeddings"
    target = cache_root / embedder_mod.ONNX_MODEL_DIR_NAME
    try:
        if not cache_root.is_dir():
            return
        children = [
            child
            for child in list(cache_root.iterdir())
            if child.is_dir() and child.name.startswith(".onnx-dl-")
        ]
    except OSError:
        logging.getLogger(__name__).warning("模型下载残留目录扫描失败")
        return
    for child in children:
        previous = child / "previous"
        try:
            if previous.is_dir():
                target_valid = target.is_dir() and _model_dir_is_valid(target)
                if target_valid:
                    shutil.rmtree(child, ignore_errors=True)
                    continue
                if _model_dir_is_valid(previous):
                    if target.exists():
                        shutil.rmtree(target, ignore_errors=True)
                    previous.rename(target)
                    shutil.rmtree(child, ignore_errors=True)
                    continue
                logging.getLogger(__name__).warning(
                    "模型下载残留备份无法校验，保留目录待人工恢复"
                )
                continue
            shutil.rmtree(child, ignore_errors=True)
        except OSError:
            logging.getLogger(__name__).warning("模型下载残留备份恢复失败")


def _recover_model_download_state(data_root: Path) -> None:
    """启动/首次访问残留恢复：清理临时目录、回滚备份、修正无存活线程的中间态。"""
    root_key = str(Path(data_root).resolve())
    if root_key in _MODEL_DOWNLOAD_RECOVERED:
        return
    with _MODEL_DOWNLOAD_LOCK:
        if root_key in _MODEL_DOWNLOAD_RECOVERED:
            return
        _cleanup_residual_download_dirs(Path(data_root))
        job = _read_download_job_raw(data_root)
        if isinstance(job, dict) and job.get("status") in {"queued", "running"}:
            thread = _MODEL_DOWNLOAD_THREADS.get(root_key)
            if thread is None:
                job["status"] = "interrupted"
                job["error_code"] = "INTERRUPTED"
                job["error_message"] = _MODEL_DOWNLOAD_ERROR_MESSAGES["INTERRUPTED"]
                job["error"] = job["error_message"]
                job["finished_at"] = storage.now_iso()
                _write_download_job(data_root, job)
        _MODEL_DOWNLOAD_RECOVERED.add(root_key)


def _public_download_job(job: dict[str, Any] | None) -> dict[str, Any] | None:
    if not isinstance(job, dict):
        return None
    return dict(job)


def _stable_download_job_id() -> str:
    from gw.asset_registry import embedder as embedder_mod

    raw = "|".join(
        (
            embedder_mod.DEFAULT_MODEL_ID,
            embedder_mod.ONNX_DEFAULT_REVISION,
            embedder_mod.ONNX_MODEL_DIR_NAME,
        )
    )
    digest = hashlib.sha256(raw.encode("utf-8")).hexdigest()[:12]
    return f"model-dl-{digest}"


def _is_current_download_job(
    current: dict[str, Any] | None, job_id: str, attempt: int
) -> bool:
    return (
        isinstance(current, dict)
        and current.get("job_id") == job_id
        and int(current.get("attempt") or 0) == attempt
    )


def _finalize_download_job(
    data_root: Path, job_id: str, attempt: int, status_value: str, **fields: Any
) -> None:
    with _MODEL_DOWNLOAD_LOCK:
        current = _read_download_job_raw(data_root)
        if not _is_current_download_job(current, job_id, attempt) or current is None:
            return
        if current.get("status") in _MODEL_DOWNLOAD_TERMINAL:
            if current.get("status") == status_value:
                current.update(fields)
                current["finished_at"] = storage.now_iso()
                _write_download_job(data_root, current)
            return
        current.update(fields)
        current["status"] = status_value
        current["finished_at"] = storage.now_iso()
        _write_download_job(data_root, current)


def _update_download_progress(
    data_root: Path,
    job_id: str,
    attempt: int,
    clean_mirror: str,
    progress_state: dict[str, Any],
    progress: dict[str, Any],
) -> None:
    with _MODEL_DOWNLOAD_LOCK:
        current = _read_download_job_raw(data_root)
        if not _is_current_download_job(current, job_id, attempt) or current is None:
            return
        if current.get("status") in _MODEL_DOWNLOAD_TERMINAL:
            return
        current["file"] = str(progress.get("file") or "")
        current["file_index"] = int(progress.get("file_index") or 0)
        current["file_count"] = int(progress.get("file_count") or 4)
        current["downloaded_bytes"] = int(progress.get("downloaded_bytes") or 0)
        current["total_bytes"] = progress.get("total_bytes")
        current["mirror"] = str(progress.get("mirror") or clean_mirror)
        now = time.monotonic()
        if now - progress_state["last_write"] >= 0.5 or current["file_index"] != progress_state["last_file"]:
            _write_download_job(data_root, current)
            progress_state["last_write"] = now
            progress_state["last_file"] = current["file_index"]


def _run_onnx_download_worker(
    *,
    embedder_mod: Any,
    data_root: Path,
    root_key: str,
    job_id: str,
    attempt: int,
    clean_mirror: str,
    cancel_event: threading.Event,
    thread: threading.Thread,
) -> None:
    progress_state: dict[str, Any] = {"last_write": 0.0, "last_file": 0}

    def cancel_check() -> None:
        if cancel_event.is_set():
            raise embedder_mod.ModelDownloadCancelled()

    try:
        res = embedder_mod.download_onnx_model_weights(
            data_root=data_root,
            mirror=clean_mirror,
            progress_callback=lambda p: _update_download_progress(
                data_root, job_id, attempt, clean_mirror, progress_state, p
            ),
            cancel_check=cancel_check,
        )
    except embedder_mod.ModelDownloadCancelled:
        code = "INTERRUPTED" if root_key in _MODEL_DOWNLOAD_SHUTDOWN_ROOTS else "CANCELLED"
        status_val = "interrupted" if code == "INTERRUPTED" else "cancelled"
        msg = _MODEL_DOWNLOAD_ERROR_MESSAGES[code]
        _finalize_download_job(data_root, job_id, attempt, status_val, error_code=code, error_message=msg, error=msg)
    except embedder_mod.ModelDownloadError as exc:
        msg = exc.public_message
        _finalize_download_job(data_root, job_id, attempt, "failed", error_code=exc.error_code, error_message=msg, error=msg)
    except Exception:
        msg = _MODEL_DOWNLOAD_ERROR_MESSAGES["DOWNLOAD_FAILED"]
        _finalize_download_job(data_root, job_id, attempt, "failed", error_code="DOWNLOAD_FAILED", error_message=msg, error=msg)
    else:
        _complete_onnx_download(embedder_mod, data_root, job_id, attempt, clean_mirror, res)
    finally:
        with _MODEL_DOWNLOAD_LOCK:
            if _MODEL_DOWNLOAD_THREADS.get(root_key) is thread:
                _MODEL_DOWNLOAD_THREADS.pop(root_key, None)
            if _MODEL_DOWNLOAD_CANCEL_EVENTS.get(root_key) is cancel_event:
                _MODEL_DOWNLOAD_CANCEL_EVENTS.pop(root_key, None)


def _complete_onnx_download(
    embedder_mod: Any, data_root: Path, job_id: str, attempt: int, clean_mirror: str, res: dict[str, Any]
) -> None:
    embedder_mod.reset_onnx_probe_cache(data_root)
    probe = embedder_mod.probe_onnx_runtime(data_root, use_cache=False)
    if not probe.get("ok"):
        msg = _MODEL_DOWNLOAD_ERROR_MESSAGES["PROBE_FAILED"]
        _finalize_download_job(
            data_root, job_id, attempt, "failed",
            error_code="PROBE_FAILED", error_message=msg, error=msg,
            downloaded_bytes=int(res.get("downloaded_bytes") or 0),
            total_bytes=res.get("total_bytes"), version=res.get("version"),
        )
        return
    reset_embedder_and_query_cache()
    _finalize_download_job(
        data_root, job_id, attempt, "completed",
        downloaded_bytes=int(res.get("downloaded_bytes") or 0),
        total_bytes=res.get("total_bytes"), version=res.get("version"),
        mirror=str(res.get("mirror") or clean_mirror),
        error_code=None, error_message=None, error=None,
    )


def _start_onnx_model_download(
    *, data_root: Path, mirror: str = "auto"
) -> dict[str, Any]:
    from gw.asset_registry import embedder as embedder_mod

    clean_mirror = str(mirror or "auto").strip()
    try:
        embedder_mod._resolve_onnx_download_bases(clean_mirror)
    except ValueError as exc:
        raise CleanroomException(400, "INVALID_REQUEST", str(exc)) from None

    _recover_model_download_state(data_root)
    root_key = str(data_root.resolve())
    job_id = _stable_download_job_id()
    worker_holder: dict[str, Any] = {}
    with _MODEL_DOWNLOAD_LOCK:
        existing = _read_download_job_raw(data_root)
        live_thread = _MODEL_DOWNLOAD_THREADS.get(root_key)
        if isinstance(existing, dict):
            status_value = existing.get("status")
            if status_value in {"queued", "running"} and live_thread is not None:
                return _public_download_job(existing) or existing
            if status_value == "completed" and _model_dir_is_valid(embedder_mod.onnx_model_dir(data_root)):
                return _public_download_job(existing) or existing
        attempt = int((existing or {}).get("attempt") or 0) + 1
        state: dict[str, Any] = {
            "job_id": job_id, "attempt": attempt, "status": "running",
            "model_id": embedder_mod.DEFAULT_MODEL_ID,
            "source_repo": embedder_mod.ONNX_DEFAULT_REPO_ID,
            "precision": embedder_mod.ONNX_MODEL_PRECISION,
            "mirror": clean_mirror, "file": "", "file_index": 0,
            "file_count": len(embedder_mod.ONNX_DOWNLOAD_FILES),
            "downloaded_bytes": 0, "total_bytes": None, "version": None,
            "error_code": None, "error_message": None, "error": None,
            "started_at": storage.now_iso(), "finished_at": None,
        }
        _write_download_job(data_root, state)
        cancel_event = threading.Event()
        thread = threading.Thread(
            target=lambda: worker_holder["fn"](),
            name=f"gw-onnx-model-download-{job_id}-{attempt}",
            daemon=True,
        )
        _MODEL_DOWNLOAD_CANCEL_EVENTS[root_key] = cancel_event
        _MODEL_DOWNLOAD_THREADS[root_key] = thread
        snapshot = dict(state)

    worker_holder["fn"] = lambda: _run_onnx_download_worker(
        embedder_mod=embedder_mod, data_root=data_root, root_key=root_key,
        job_id=job_id, attempt=attempt, clean_mirror=clean_mirror,
        cancel_event=cancel_event, thread=thread,
    )
    try:
        thread.start()
    except Exception:
        with _MODEL_DOWNLOAD_LOCK:
            if _MODEL_DOWNLOAD_THREADS.get(root_key) is thread:
                _MODEL_DOWNLOAD_THREADS.pop(root_key, None)
            if _MODEL_DOWNLOAD_CANCEL_EVENTS.get(root_key) is cancel_event:
                _MODEL_DOWNLOAD_CANCEL_EVENTS.pop(root_key, None)
        msg = _MODEL_DOWNLOAD_ERROR_MESSAGES["DOWNLOAD_FAILED"]
        _finalize_download_job(data_root, job_id, attempt, "failed", error_code="DOWNLOAD_FAILED", error_message=msg, error=msg)
        raise CleanroomException(500, "MODEL_DOWNLOAD_START_FAILED", "模型下载任务启动失败") from None
    return snapshot


def shutdown_model_downloads(*, timeout: float = 5.0) -> None:
    """应用退出钩子：登记中断原因、有界等待并落盘 interrupted 终态与清理残留。"""
    with _MODEL_DOWNLOAD_LOCK:
        root_keys = list(_MODEL_DOWNLOAD_THREADS)
        pairs = [
            (
                root_key,
                _MODEL_DOWNLOAD_CANCEL_EVENTS.get(root_key),
                _MODEL_DOWNLOAD_THREADS.get(root_key),
            )
            for root_key in root_keys
        ]
        for root_key, _event, _thread in pairs:
            _MODEL_DOWNLOAD_SHUTDOWN_ROOTS.add(root_key)
    for _root_key, event, _thread in pairs:
        if event is not None:
            event.set()
    deadline = time.monotonic() + max(0.0, float(timeout))
    for _root_key, _event, thread in pairs:
        if thread is not None and thread.is_alive():
            thread.join(timeout=max(0.0, deadline - time.monotonic()))
    with _MODEL_DOWNLOAD_LOCK:
        for root_key, event, thread in pairs:
            data_root = Path(root_key)
            job = _read_download_job_raw(data_root)
            if isinstance(job, dict) and job.get("status") in {"queued", "running"}:
                job["status"] = "interrupted"
                job["error_code"] = "INTERRUPTED"
                job["error_message"] = _MODEL_DOWNLOAD_ERROR_MESSAGES["INTERRUPTED"]
                job["error"] = job["error_message"]
                job["finished_at"] = storage.now_iso()
                _write_download_job(data_root, job)
            if thread is not None and _MODEL_DOWNLOAD_THREADS.get(root_key) is thread:
                _MODEL_DOWNLOAD_THREADS.pop(root_key, None)
            if event is not None and _MODEL_DOWNLOAD_CANCEL_EVENTS.get(root_key) is event:
                _MODEL_DOWNLOAD_CANCEL_EVENTS.pop(root_key, None)
            _cleanup_residual_download_dirs(data_root)
            _MODEL_DOWNLOAD_SHUTDOWN_ROOTS.discard(root_key)

