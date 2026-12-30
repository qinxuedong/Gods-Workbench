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

"""媒体子模块：transcode_jobs。"""

from __future__ import annotations

import contextlib
import hashlib
import ipaddress
from datetime import UTC, datetime
from pathlib import Path
from typing import Any
from urllib.parse import urlparse
from uuid import uuid4

from gw.core import storage
from gw.core.errors import CleanroomException


def _repo() -> Any:
    from gw.media import repository as _r

    return _r


def _resolve_project_name(project_id: str, project_name: str | None = None) -> str:
    """获取项目可读名用于生成目录前缀；未传入时从项目中心查询，缺失则安全回落 project_id。"""
    explicit = str(project_name or "").strip()
    if explicit:
        return explicit
    from gw.projects_hub import service as projects_service_module

    try:
        project = projects_service_module.default_projects_service.get_project(project_id)
        if project and getattr(project, "name", None):
            return str(project.name)
    except CleanroomException:
        pass
    return project_id

def resolve_project_media_target(
    project_id: str,
    stage_or_bucket: str,
    *,
    prefix: str = "media",
    ext: str = ".bin",
    filename_hint: str = "",
    project_name: str | None = None,
    episode_code: str | None = None,
    create: bool = True,
) -> tuple[str, Path, str]:
    """解析项目级媒体的分桶落盘目标 `(逻辑相对路径, 绝对文件路径, 标准桶名)`。

    桶内文件名严格纯 ASCII 且携带 UTC 时间戳 + 短随机 ID，确保并发写入零覆盖。
    """
    pid = str(project_id or "").strip()
    if not pid:
        raise CleanroomException(400, "INVALID_REQUEST", "project_id 不能为空")
    stage_key = str(stage_or_bucket or "").strip().lower()
    bucket = _repo().PROJECT_STAGE_BUCKET_MAP.get(stage_key)
    if bucket is None:
        raise CleanroomException(400, "INVALID_PROJECT_BUCKET", f"非法的项目阶段子目录：{stage_or_bucket}")
    resolved_name = _resolve_project_name(pid, project_name)
    target_dir = storage.resolve_project_workspace_dir(
        pid,
        resolved_name,
        bucket=bucket,
        episode_code=episode_code,
        create=create,
    )
    stamp = datetime.now(UTC).strftime("%Y%m%dT%H%M%SZ")
    short_token = uuid4().hex[:8]
    safe_prefix = storage.sanitize_ascii_media_filename(
        prefix,
        default_stem="media",
        max_len=24,
    ).split(".")[0]
    if filename_hint:
        safe_hint = storage.sanitize_ascii_media_filename(
            filename_hint,
            default_stem=safe_prefix,
            default_ext=ext,
            max_len=56,
        )
        filename = f"{safe_prefix}_{stamp}_{short_token}_{safe_hint}"
    else:
        clean_ext = "".join(ch for ch in str(ext or "").lstrip(".") if ch.isascii() and ch.isalnum()).lower()[:16]
        filename = f"{safe_prefix}_{stamp}_{short_token}.{clean_ext}" if clean_ext else f"{safe_prefix}_{stamp}_{short_token}"
    relative_path = storage.format_project_media_relative_path(
        pid,
        resolved_name,
        bucket,
        filename,
        episode_code=episode_code,
    )
    return relative_path, target_dir / filename, bucket

def persist_project_media_output(
    project_id: str,
    stage_or_bucket: str,
    *,
    data: bytes | None = None,
    source_path: Path | None = None,
    filename_hint: str = "",
    prefix: str = "media",
    ext: str = ".bin",
    kind: str = "video",
    name: str | None = None,
    project_name: str | None = None,
    episode_code: str | None = None,
    metadata: dict[str, Any] | None = None,
) -> dict[str, Any]:
    """统一项目媒体分桶落盘并登记资产：先原子写盘、成功后再写注册表。"""
    from gw.asset_registry import repository as asset_repo

    if data is None:
        if source_path is None or not Path(source_path).is_file():
            raise CleanroomException(400, "INVALID_REQUEST", "缺少可落盘的媒体字节或源文件")
        raw_bytes = Path(source_path).read_bytes()
    else:
        raw_bytes = bytes(data)

    relative_path, target_path, bucket = resolve_project_media_target(
        project_id,
        stage_or_bucket,
        prefix=prefix,
        ext=ext,
        filename_hint=filename_hint,
        project_name=project_name,
        episode_code=episode_code,
        create=True,
    )
    existed = target_path.exists()
    size = storage.write_file_atomic(target_path, raw_bytes)
    digest = hashlib.sha256(raw_bytes).hexdigest()
    try:
        asset = asset_repo.register_project_media_asset(
            project_id=project_id,
            bucket=bucket,
            display_path=relative_path,
            name=name or target_path.name,
            kind=kind,
            size_bytes=size,
            sha256=digest,
            episode_code=episode_code,
            metadata=metadata,
        )
    except Exception:
        if not existed:
            with contextlib.suppress(OSError):
                target_path.unlink(missing_ok=True)
        raise
    return {
        "asset_id": asset["asset_id"],
        "project_id": project_id,
        "bucket": bucket,
        "episode_code": storage.sanitize_episode_subdir(episode_code) if (episode_code and bucket in storage.EPISODE_SCOPED_BUCKETS) else None,
        "output": relative_path,
        "bytes": size,
        "sha256": digest,
        "storage_domain": asset.get("storage_domain", "project_owned"),
        "asset": asset,
    }

def transcode(payload: dict[str, Any]) -> dict[str, Any]:
    """用 ffmpeg 真实转码（默认 H.264 MP4）；绑定 project_id 时按项目分桶落盘并登记资产。"""
    path = _repo()._resolve_input(payload)
    ffmpeg = _repo()._tool("ffmpeg")
    project_id = str((payload or {}).get("project_id") or "").strip()
    if project_id:
        from gw.asset_registry import repository as asset_repo

        stage = str((payload or {}).get("bucket") or (payload or {}).get("stage") or "04_clips").strip()
        episode_code = str((payload or {}).get("episode_code") or "").strip() or None
        relative_output, target, bucket = resolve_project_media_target(
            project_id,
            stage,
            prefix="clip",
            ext=".mp4",
            project_name=(payload or {}).get("project_name"),
            episode_code=episode_code,
            create=True,
        )
        size = _repo()._transcode_video_file(path, target, ffmpeg=ffmpeg)
        asset = asset_repo.register_project_media_asset(
            project_id=project_id,
            bucket=bucket,
            display_path=relative_output,
            name=target.name,
            kind="video",
            size_bytes=size,
            episode_code=episode_code,
            metadata={"source": "transcode"},
        )
        return {
            "source": storage.relative_display(path),
            "output": relative_output,
            "bytes": size,
            "project_id": project_id,
            "bucket": bucket,
            "episode_code": storage.sanitize_episode_subdir(episode_code) if (episode_code and bucket in storage.EPISODE_SCOPED_BUCKETS) else None,
            "asset_id": asset["asset_id"],
            "storage_domain": asset.get("storage_domain", "project_owned"),
            "data_status": "ok",
            "data_gaps": [],
        }
    out_dir = _repo()._output_dir("transcode")
    target = out_dir / _transcode_output_name(path)
    size = _repo()._transcode_video_file(path, target, ffmpeg=ffmpeg)
    return {
        "source": storage.relative_display(path),
        "output": target.resolve()
        .relative_to(storage.data_root().resolve())
        .as_posix(),
        "bytes": size,
        "data_status": "ok",
        "data_gaps": [],
    }

def _transcode_output_name(path: Path) -> str:
    stat = path.stat()
    identity = "|".join(
        (storage.relative_display(path), str(stat.st_size), str(stat.st_mtime_ns))
    )
    digest = hashlib.sha256(identity.encode("utf-8")).hexdigest()[:32]
    return f"{digest}.mp4"

def _transcode_video_file(path: Path, target: Path, *, ffmpeg: str | None = None) -> int:
    ffmpeg = ffmpeg or _repo()._tool("ffmpeg")
    partial = target.parent / f".{target.stem}.{uuid4().hex[:8]}.part{target.suffix}"
    try:
        completed = _repo()._run(
            [
                ffmpeg,
                "-y",
                "-i",
                str(path),
                "-c:v",
                "libx264",
                "-preset",
                "veryfast",
                "-crf",
                "23",
                "-c:a",
                "aac",
                "-movflags",
                "+faststart",
                str(partial),
            ]
        )
        if completed.returncode != 0 or not partial.is_file():
            _repo()._unavailable("/api/media", "MEDIA_PROCESS_FAILED", "媒体转码失败")
        _repo().os.replace(partial, target)
    except Exception:
        with contextlib.suppress(OSError):
            partial.unlink(missing_ok=True)
        raise
    return int(target.stat().st_size)

def _transcode_thumbnail_video(
    path: Path,
    settings: dict[str, Any],
    *,
    replace_existing: bool,
) -> dict[str, Any]:
    cache_label, directory = _repo().resolve_cache_directory(settings, path)
    name = _transcode_output_name(path)
    target = directory / name
    output = "{}/{}".format(cache_label.rstrip("/\\"), name)
    if not replace_existing and _transcode_cache_is_fresh(target, path):
        return {"status": "cached", "output": output, "bytes": int(target.stat().st_size)}
    size = _repo()._transcode_video_file(path, target)
    return {"status": "generated", "output": output, "bytes": size}

def _transcode_cache_is_fresh(target: Path, source: Path) -> bool:
    try:
        target_stat = target.stat()
        return (
            target.is_file()
            and target_stat.st_size > 0
            and target_stat.st_mtime_ns >= source.stat().st_mtime_ns
        )
    except OSError:
        return False

def download_path(payload: dict[str, Any]) -> dict[str, Any]:
    """所有显式路径和ID推导候选均只准入受管产物目录（旧 media_output 与新 projects_root），不能触达内部状态。"""
    raw_target = str((payload or {}).get("path") or "").strip()
    if not raw_target:
        asset_id = str((payload or {}).get("asset_id") or "").strip()
        if not asset_id:
            raise CleanroomException(400, "INVALID_REQUEST", "缺少 path 或 asset_id")
        from gw.asset_registry import repository as asset_repo

        try:
            record = asset_repo.get_asset(asset_id)
        except CleanroomException:
            record = None
        if isinstance(record, dict):
            display = str(record.get("display_path") or "").replace("\\", "/")
            meta_obj = record.get("metadata") if isinstance(record.get("metadata"), dict) else {}
            path_root_type = str(
                record.get("path_root_type") or meta_obj.get("path_root_type") or ""
            ).strip()
            workspace_relpath = str(
                record.get("workspace_relpath") or meta_obj.get("workspace_relpath") or ""
            ).strip()
            expected_pid = str(record.get("project_id") or "").strip() or None
            if (
                path_root_type == storage.PATH_ROOT_TYPE_PROJECT_WORKSPACE
                and workspace_relpath
                and expected_pid
            ):
                candidate = storage.resolve_project_workspace_relative_path(
                    expected_pid,
                    workspace_relpath,
                    must_exist=True,
                )
                return {
                    "path": candidate,
                    "relative_path": display or workspace_relpath,
                    "filename": str((payload or {}).get("name") or candidate.name),
                }
            if display.startswith(f"{storage.PROJECT_MEDIA_PREFIX}/"):
                candidate = storage.resolve_project_media_path(
                    display,
                    must_exist=True,
                    expected_project_id=expected_pid,
                )
                return {
                    "path": candidate,
                    "relative_path": display,
                    "filename": str((payload or {}).get("name") or candidate.name),
                }
        for relative, candidate in storage.iter_output_paths("media_output"):
            if (
                candidate.name.startswith(asset_id + ".")
                or candidate.name.startswith(asset_id + "-")
                or candidate.stem == asset_id
                or candidate.stem.startswith(asset_id + "_")
            ):
                return {
                    "path": candidate,
                    "relative_path": relative,
                    "filename": candidate.name,
                }
        raise CleanroomException(404, "FILE_NOT_FOUND", "没有可下载的输出文件")
    resolved = storage.resolve_output_path(raw_target)
    normalized_target = raw_target.replace("\\", "/")
    if normalized_target.startswith(f"{storage.PROJECT_MEDIA_PREFIX}/"):
        relative = normalized_target
    else:
        relative = resolved.relative_to(storage.data_root().resolve()).as_posix()
    return {
        "path": resolved,
        "relative_path": relative,
        "filename": str((payload or {}).get("name") or resolved.name),
    }

def _guard_url(url: str) -> None:
    """SSRF 防护：只允许 http/https，且拒绝内网/回环/链路本地地址。

    例外：显式允许的本地联调主机（127.0.0.1 / localhost），便于本机 Provider 联调。
    """
    try:
        parsed = urlparse(url)
    except ValueError as e:
        raise CleanroomException(400, "INVALID_URL", "URL 不合法") from e
    if parsed.scheme not in ("http", "https"):
        raise CleanroomException(400, "INVALID_URL", "只接受 http/https URL")
    if parsed.username is not None or parsed.password is not None:
        raise CleanroomException(400, "INVALID_URL", "URL不允许包含凭据")
    host = (parsed.hostname or "").strip().lower()
    if not host:
        raise CleanroomException(400, "INVALID_URL", "URL 缺少主机名")
    if host in _repo().ALLOWED_INTERNAL_HOSTS:
        return
    # 解析全部地址：任一解析结果落在受限网段即拒绝（防止 DNS 重绑定）。
    try:
        infos = _repo().socket.getaddrinfo(
            host, parsed.port or (443 if parsed.scheme == "https" else 80)
        )
    except _repo().socket.gaierror as e:
        raise CleanroomException(400, "INVALID_URL", "主机名无法解析") from e
    for info in infos:
        address = info[4][0]
        try:
            ip = ipaddress.ip_address(address)
        except ValueError as e:
            raise CleanroomException(400, "INVALID_URL", "解析出的地址不合法") from e
        if (
            ip.is_private
            or ip.is_loopback
            or ip.is_link_local
            or ip.is_reserved
            or ip.is_multicast
        ):
            raise CleanroomException(
                403, "SSRF_BLOCKED", "该地址属于受限网段，已拒绝请求"
            )

def detect_image_format(data: bytes) -> tuple[str, str] | None:
    """按文件魔数识别合法图片格式，返回 (扩展名, MIME)；非法返回 None。"""
    if not data:
        return None
    if data.startswith(b"\x89PNG\r\n\x1a\n"):
        return ".png", "image/png"
    if data.startswith(b"\xff\xd8\xff"):
        return ".jpg", "image/jpeg"
    if data.startswith((b"GIF87a", b"GIF89a")):
        return ".gif", "image/gif"
    if len(data) >= 12 and data[:4] == b"RIFF" and data[8:12] == b"WEBP":
        return ".webp", "image/webp"
    return None

def download_remote_image_bytes(
    url: str, *, timeout: float = 20.0
) -> tuple[bytes, str]:
    """在 SSRF 守卫与 16MB 上限下抓回远端图片字节，禁止重定向。"""
    clean_url = str(url or "").strip()
    if not clean_url:
        raise CleanroomException(502, "UPSTREAM_INVALID_IMAGE", "上游未返回有效图片地址")
    _guard_url(clean_url)
    try:
        import httpx
    except Exception:
        raise CleanroomException(
            503, "HTTPX_NOT_AVAILABLE", "未安装 httpx，无法抓取远端图片"
        ) from None
    try:
        with (
            httpx.Client(
                timeout=httpx.Timeout(float(timeout), connect=10.0),
                follow_redirects=False,
                trust_env=False,
            ) as client,
            client.stream(
                "GET", clean_url, headers={"User-Agent": "Gods-Workbench/cleanroom"}
            ) as response,
        ):
                if 300 <= response.status_code < 400:
                    raise CleanroomException(
                        502, "UPSTREAM_INVALID_IMAGE", "远端图片返回未授权重定向，已拒绝抓取"
                    )
                if not 200 <= response.status_code < 300:
                    raise CleanroomException(
                        502, "UPSTREAM_INVALID_IMAGE", "远端图片下载失败"
                    )
                content_type = response.headers.get("content-type") or ""
                content = bytearray()
                for chunk in response.iter_bytes(chunk_size=65536):
                    if len(content) + len(chunk) > _repo().MAX_REMOTE_BYTES:
                        raise CleanroomException(
                            413, "PAYLOAD_TOO_LARGE", "远端图片超过16MB上限"
                        )
                    content.extend(chunk)
    except CleanroomException:
        raise
    except httpx.TimeoutException:
        raise CleanroomException(
            504, "UPSTREAM_TIMEOUT", "抓取上游生成图片超时"
        ) from None
    except Exception:
        raise CleanroomException(
            502, "UPSTREAM_CONNECTION_FAILED", "抓取上游生成图片失败"
        ) from None
    if not content:
        raise CleanroomException(502, "UPSTREAM_INVALID_IMAGE", "远端图片内容为空")
    return bytes(content), content_type

def _stream_remote_image_bytes(url: str) -> tuple[bytes, str]:
    try:
        import httpx
    except Exception:
        _repo()._unavailable(
            "/api/online-image", "HTTPX_NOT_AVAILABLE", "未安装 httpx，无法抓取远端图片"
        )
    try:
        with (
            httpx.Client(
                timeout=20.0, follow_redirects=False, trust_env=False
            ) as client,
            client.stream(
                "GET", url, headers={"User-Agent": "Gods-Workbench/cleanroom"}
            ) as response,
        ):
                if not 200 <= response.status_code < 300:
                    _repo()._unavailable(
                        "/api/online-image",
                        "REMOTE_FETCH_FAILED",
                        "远端图片未返回成功状态",
                    )
                content_type = response.headers.get("content-type") or ""
                content = bytearray()
                for chunk in response.iter_bytes(chunk_size=65536):
                    if len(content) + len(chunk) > _repo().MAX_REMOTE_BYTES:
                        raise CleanroomException(
                            413, "PAYLOAD_TOO_LARGE", "远端图片超过16MB上限"
                        )
                    content.extend(chunk)
    except CleanroomException:
        raise
    except Exception:
        _repo()._unavailable("/api/online-image", "REMOTE_FETCH_FAILED", "远端图片抓取失败")
    if not content:
        _repo()._unavailable("/api/online-image", "REMOTE_FETCH_FAILED", "远端图片内容为空")
    return bytes(content), content_type


def fetch_remote_image(payload: dict[str, Any]) -> dict[str, Any]:
    """真实抓取远端图片并落盘到数据目录；失败 503，越界 400/403。"""
    url = str((payload or {}).get("url") or "").strip()
    if not url:
        raise CleanroomException(400, "INVALID_REQUEST", "缺少 url")
    _guard_url(url)
    content, content_type = _stream_remote_image_bytes(url)
    import hashlib

    project_id = str((payload or {}).get("project_id") or "").strip()
    if project_id:
        url_digest = hashlib.sha256(url.encode("utf-8")).hexdigest()[:12]
        persisted = persist_project_media_output(
            project_id,
            "02_references",
            data=content,
            prefix="online",
            ext=".img",
            filename_hint=f"{url_digest}.img",
            kind="image",
            project_name=(payload or {}).get("project_name"),
            metadata={"source": "online_image", "url": url, "content_type": content_type},
        )
        return {
            "url": url,
            "output": persisted["output"],
            "bytes": persisted["bytes"],
            "content_type": content_type,
            "project_id": project_id,
            "bucket": persisted["bucket"],
            "asset_id": persisted["asset_id"],
            "storage_domain": persisted["storage_domain"],
            "data_status": "ok",
            "data_gaps": [],
        }

    out_dir = _repo()._output_dir("online")
    # 确定性文件名：用 URL 的 SHA-256 摘要前缀，避免跨进程非确定（不依赖 hash()）。
    name = "online-{}.img".format(hashlib.sha256(url.encode("utf-8")).hexdigest()[:16])
    target = out_dir / name
    target.write_bytes(content)
    return {
        "url": url,
        "output": target.relative_to(storage.data_root().resolve()).as_posix(),
        "bytes": len(content),
        "content_type": content_type,
        "data_status": "ok",
        "data_gaps": [],
    }
