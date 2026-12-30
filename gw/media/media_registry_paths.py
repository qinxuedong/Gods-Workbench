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

"""媒体子模块：media_registry_paths。"""

from __future__ import annotations

import ntpath
import re
import threading
from collections.abc import Iterable
from datetime import UTC, datetime
from pathlib import Path
from typing import Any
from urllib.parse import unquote, urlsplit

from gw.core import storage
from gw.core.errors import CleanroomException


def _repo() -> Any:
    from gw.media import repository as _r

    return _r


def _registry_path(asset_id: str) -> Path:
    """从素材注册表取真实本地文件；不存在即失败关闭，绝不编造。"""
    from gw.asset_registry import repository as asset_repo

    path = asset_repo.media_file(asset_id)
    if path is None:
        _repo()._unavailable("/api/media", "MEDIA_NOT_AVAILABLE", "该素材没有可读取的本地文件")
    return path

_CONTROLLED_PREVIEW_ASSET_URL_RE = re.compile(
    r"^/api/asset-registry/assets/([^/]+)/media$"
)

def _extract_controlled_url_asset_id(raw_url: str) -> str:
    """从旧版受控站内相对媒体地址提取 asset_id；严禁外部/内网 URL 或越界路径。"""
    text = str(raw_url or "").strip()
    if not text:
        return ""
    if (
        not text.startswith("/")
        or text.startswith("//")
        or "\\" in text
        or "%5c" in text.lower()
        or any(ord(ch) < 32 for ch in text)
    ):
        raise CleanroomException(
            400, "INVALID_REQUEST", "url 仅接受受控站内相对路径，禁止外部或非法地址"
        )
    parsed = urlsplit(text)
    if parsed.scheme or parsed.netloc:
        raise CleanroomException(
            400, "INVALID_REQUEST", "url 仅接受受控站内相对路径，禁止外部或非法地址"
        )
    match = _CONTROLLED_PREVIEW_ASSET_URL_RE.fullmatch(parsed.path)
    if not match:
        raise CleanroomException(
            400, "INVALID_REQUEST", "url 不在受控媒体路径前缀内"
        )
    asset_id = unquote(match.group(1)).strip()
    if (
        not asset_id
        or asset_id in (".", "..")
        or "/" in asset_id
        or "\\" in asset_id
        or "\x00" in asset_id
    ):
        raise CleanroomException(400, "INVALID_REQUEST", "url 中的素材标识无效")
    return asset_id

def normalize_controlled_preview_url(payload: dict[str, Any]) -> dict[str, Any]:
    """将受控站内相对 url= 参数安全归一化为 asset_id，复用既有缓存键与白名单校验。"""
    if not payload or any(
        payload.get(key)
        for key in ("asset_id", "path", "inbox_file", "collect_inbox_file")
    ):
        return payload
    raw_url = str(payload.get("url") or "").strip()
    if not raw_url:
        return payload
    asset_id = _extract_controlled_url_asset_id(raw_url)
    normalized = dict(payload)
    normalized.pop("url", None)
    normalized["asset_id"] = asset_id
    return normalized

def _resolve_input(payload: dict[str, Any]) -> Path:
    """解析输入：优先收集箱受控身份，其次 asset_id（走注册表），再次受控相对 url=，最后显式 path（必须落在允许根目录内）。

    内部调用方可传 ``_resolved_path``（PATH 对象，HTTP JSON 无法构造）跳过注册表
    回查：全库预热每项都要出图，重复 load 整份 asset_registry.json 会成为主要
    串行开销。该快路径仍要求文件真实存在，语义与注册表解析一致。
    """
    prepared = (payload or {}).get("_resolved_path")
    if isinstance(prepared, Path) and prepared.is_file():
        return prepared
    # 收集箱身份的受控解析：客户端只能携带服务端下发的相对路径参数，
    # 由收集箱模块按边界（根内、非软链接、主体分账）解析；显式携带受控参数时不
    # 回落 asset_id/path，避免组合绕过。
    if any(key in (payload or {}) for key in ("inbox_file", "collect_inbox_file")):
        from gw.asset_library import inbox

        resolved = inbox.resolve_preview_request(payload)
        if resolved is not None:
            return resolved
        raise CleanroomException(404, "FILE_NOT_FOUND", "收集箱文件不存在或不可访问")
    asset_id = str((payload or {}).get("asset_id") or "").strip()
    if asset_id:
        return _repo()._registry_path(asset_id)
    raw_url = str((payload or {}).get("url") or "").strip()
    if raw_url:
        return _repo()._registry_path(_extract_controlled_url_asset_id(raw_url))
    raw_path = str((payload or {}).get("path") or "").strip()
    if not raw_path:
        raise CleanroomException(400, "INVALID_REQUEST", "缺少 asset_id 或 path")
    if str((payload or {}).get("path_root_type") or "").strip() == storage.PATH_ROOT_TYPE_PROJECT_WORKSPACE:
        pid = str((payload or {}).get("project_id") or "").strip()
        if not pid:
            raise CleanroomException(400, "INVALID_REQUEST", "project_workspace 相对路径解析缺少 project_id")
        return storage.resolve_project_workspace_relative_path(
            pid,
            raw_path,
            must_exist=True,
        )
    path = storage.resolve_request_path(
        raw_path, root_id=str((payload or {}).get("root_id") or "").strip() or None
    )
    if not path.is_file():
        raise CleanroomException(404, "FILE_NOT_FOUND", "目标文件不存在或不可访问")
    return path

def _output_dir(kind: str) -> Path:
    relative = "media_output/" + kind
    out = storage.resolve_output_directory(relative, must_exist=False)
    out.mkdir(parents=True, exist_ok=True)
    return storage.resolve_output_directory(relative)

_PREVIEW_CACHE_DIR_MEMO: dict[tuple[Any, ...], tuple[str, Path]] = {}

_PREVIEW_CACHE_DIR_MEMO_LOCK = threading.Lock()

_PREVIEW_ENV_KEYS = (
    "GW_RUNTIME_MODE",
    "GW_DATA_DIR",
    "GW_LOCAL_AUTH_DB",
    "GW_VIDEO_DATA_DIR",
    "GW_ALLOWED_ROOTS",
    "LOCALAPPDATA",
)

def _preview_runtime_configuration() -> tuple[Any, ...]:
    """缓存目录记忆化键里的运行态三根 / 允许根配置。"""
    return tuple((name, _repo().os.environ.get(name)) for name in _PREVIEW_ENV_KEYS)

def _preview_cache_dir(settings: dict[str, Any], path: Path) -> tuple[str, Path]:
    """复用同源同设置下的缓存目录解析结果，避免每次预览都抢全局目录锁。

    ``resolve_cache_directory`` 持进程内全局锁、重跑三态路径校验并再读一次
    ``media_settings``；24 并发预览时该锁把请求压成串行。这里
    只记忆**目录解析结果**：键含运行态三根 / 允许根配置、设置的 mode /
    directory / cache_folder 与源目录，任一变化都重新走唯一解析入口；命中时
    仍校验目录存在，目录被删或配置变化都会重算，不绕过任何准入校验。
    """
    key = (
        _preview_runtime_configuration(),
        str(settings.get("mode") or "source"),
        str(settings.get("directory") or ""),
        _repo()._cache_folder_name(settings),
        str(path.parent),
    )
    with _PREVIEW_CACHE_DIR_MEMO_LOCK:
        cached = _PREVIEW_CACHE_DIR_MEMO.get(key)
    if cached is not None and cached[1].is_dir():
        return cached
    resolved = _repo().resolve_cache_directory(settings, path)
    with _PREVIEW_CACHE_DIR_MEMO_LOCK:
        _PREVIEW_CACHE_DIR_MEMO[key] = resolved
    return resolved

def _scan_version_tuple(asset: dict[str, Any]) -> tuple[int, int, int, int] | None:
    """只接受注册表完整且自洽的扫描版本；零 inode/device 是有效值。"""
    scan = asset.get("scan_version")
    if not isinstance(scan, dict):
        return None
    values = []
    for field in ("size_bytes", "mtime_ns", "ino", "dev"):
        value = scan.get(field)
        if type(value) is not int or value < 0:
            return None
        values.append(value)
    size = asset.get("size_bytes")
    if type(size) is not int or size < 0 or size != values[0]:
        return None
    return tuple(values)  # type: ignore[return-value]

def _asset_version_timestamp(asset: dict[str, Any]) -> int | None:
    """返回 updated_at 或 modified_at 的 UTC epoch 毫秒。"""
    for field in ("updated_at", "modified_at"):
        raw = str(asset.get(field) or "").strip()
        if not raw:
            continue
        try:
            value = datetime.fromisoformat(raw.replace("Z", "+00:00"))
            if value.tzinfo is None:
                value = value.replace(tzinfo=UTC)
            milliseconds = int(value.timestamp() * 1000)
        except (TypeError, ValueError, OverflowError, OSError):
            continue
        return milliseconds
    return None

def _asset_url_fingerprint(asset: dict[str, Any]) -> str | None:
    timestamp = _asset_version_timestamp(asset)
    size = asset.get("size_bytes")
    version = asset.get("version")
    if (
        timestamp is None
        or type(size) is not int
        or size < 0
        or size > 9_007_199_254_740_991
        or type(version) is not int
        or version < 1
        or version > 9_007_199_254_740_991
    ):
        return None
    return f"{timestamp}.{size}.{version}"

def _absolute_path_text(raw: Any) -> str | None:
    value = str(raw or "").strip()
    if not value:
        return None
    try:
        normalized = storage.normalize_directory_path(value)
    except CleanroomException:
        return None
    if not (Path(normalized).is_absolute() or ntpath.isabs(normalized)):
        return None
    return normalized

def _path_relative_text(parent: str, child: str) -> str | None:
    """词法目录边界关系，不解析或探测路径。"""
    parent_text = _absolute_path_text(parent)
    child_text = _absolute_path_text(child)
    if not parent_text or not child_text:
        return None
    if ntpath.splitdrive(parent_text)[0] or ntpath.splitdrive(child_text)[0]:
        parent_win = ntpath.normpath(parent_text)
        child_win = ntpath.normpath(child_text)
        try:
            if ntpath.normcase(ntpath.commonpath([parent_win, child_win])) != ntpath.normcase(parent_win):
                return None
            relative = ntpath.relpath(child_win, parent_win)
        except (OSError, ValueError):
            return None
        return "" if relative == "." else relative.replace("\\", "/")
    try:
        relative_path = Path(child_text).relative_to(Path(parent_text))
    except ValueError:
        return None
    return relative_path.as_posix() if str(relative_path) != "." else ""

def _network_alias_groups(allowed_state: dict[str, Any]) -> list[list[str]]:
    groups = []
    for record in allowed_state.get("roots") or []:
        if not isinstance(record, dict) or not record.get("active") or record.get("network_mount") is not True:
            continue
        paths = []
        for raw in [record.get("path"), *(record.get("aliases") or [])]:
            path = _absolute_path_text(raw)
            if path and path not in paths:
                paths.append(path)
        if len(paths) > 1:
            groups.append(paths)
    return groups

def _normalize_confirmed_network_path(raw_path: str, allowed_state: dict[str, Any]) -> str | None:
    """把已确认映射盘形态纯字符串归一到唯一 UNC 形态。"""
    path = _absolute_path_text(raw_path)
    if not path:
        return None
    mappings = []
    for group in _network_alias_groups(allowed_state):
        unc_paths = [item for item in group if ntpath.splitdrive(item)[0].startswith(("\\\\", "//"))]
        drive_paths = [item for item in group if ntpath.splitdrive(item)[0] and item not in unc_paths]
        if len({storage.directory_path_key(item) for item in unc_paths}) > 1:
            continue
        if not unc_paths:
            continue
        target_root = unc_paths[0]
        for drive_root in drive_paths:
            relative = _path_relative_text(drive_root, path)
            if relative is not None:
                mappings.append(ntpath.normpath(ntpath.join(target_root, relative.replace("/", "\\"))))
    if not mappings:
        return path
    keys = {storage.directory_path_key(item): item for item in mappings}
    if len(keys) != 1:
        return None
    return next(iter(keys.values()))

def _registry_root_anchors(root_id: str, allowed_state: dict[str, Any]) -> list[str]:
    anchors = []
    for record in allowed_state.get("roots") or []:
        if not isinstance(record, dict) or not record.get("active") or str(record.get("id") or "") != root_id:
            continue
        anchors.extend([record.get("path"), *(record.get("aliases") or [])])
    env_roots = []
    for item in _repo().os.environ.get(storage.ALLOWED_ROOTS_ENV, "").split(_repo().os.pathsep):
        normalized = _absolute_path_text(item)
        if normalized:
            env_roots.append(normalized)
    system_aliases = allowed_state.get("system_aliases") or {}
    env_matches = []
    for env_root in env_roots:
        try:
            env_id = storage._root_identity_hash(Path(env_root))
        except (OSError, ValueError):
            continue
        if env_id == root_id:
            env_matches.append(env_root)
    if env_matches:
        anchors.extend(env_matches)
        aliases = system_aliases.get(root_id) or []
        anchors.extend(aliases if isinstance(aliases, list) else [])
    # A system alias may be the only lexical spelling left after a mapped-drive
    # reconnect. It is usable only when the configured environment root identifies it.
    unique = {}
    for raw in anchors:
        normalized = _absolute_path_text(raw)
        if normalized:
            unique.setdefault(storage.directory_path_key(normalized), normalized)
    return list(unique.values())

def _join_confirmed_relpath(base: str, rel: str) -> str:
    if ntpath.splitdrive(base)[0]:
        return ntpath.join(base, rel.replace("/", "\\"))
    return str(Path(base).joinpath(*rel.split("/")))


def _collect_library_prefixes(
    anchors: list[str],
    libraries: list[str],
    allowed_state: dict[str, Any],
) -> set[str]:
    prefixes: set[str] = set()
    for anchor in anchors:
        normalized_anchor = _normalize_confirmed_network_path(anchor, allowed_state)
        if not normalized_anchor:
            continue
        for library in libraries:
            normalized_library = _normalize_confirmed_network_path(library, allowed_state)
            if not normalized_library:
                continue
            relative = _path_relative_text(normalized_anchor, normalized_library)
            if relative:
                try:
                    prefixes.add(storage.canonical_relpath(relative))
                except CleanroomException:
                    continue
    return prefixes


def _resolve_bound_prefix_and_aliases(
    root_id: str,
    canonical: str,
    bound: Any,
    anchors: list[str],
    local_libraries: list[str],
    allowed_state: dict[str, Any],
) -> tuple[str, str, list[str]] | None:
    bound_prefix = ""
    if isinstance(bound, dict) and str(bound.get("root_id") or "") == root_id:
        raw_prefix = bound.get("canonical_relpath")
        if raw_prefix:
            try:
                bound_prefix = storage.canonical_relpath(str(raw_prefix))
            except CleanroomException:
                return None
    if bound_prefix:
        if canonical == bound_prefix or not canonical.startswith(bound_prefix + "/"):
            return None
        suffix = canonical[len(bound_prefix) + 1 :]
        alias_paths = (bound.get("aliases") or []) if isinstance(bound, dict) else []
        return bound_prefix, suffix, [str(item) for item in alias_paths if item]
    if not local_libraries:
        return "", "", []
    prefixes = _collect_library_prefixes(anchors, local_libraries, allowed_state)
    if len(prefixes) != 1:
        return None
    bound_prefix = next(iter(prefixes))
    if not canonical.startswith(bound_prefix + "/"):
        return None
    suffix = canonical[len(bound_prefix) + 1 :]
    if not suffix:
        return None
    return bound_prefix, suffix, []


def _registered_source_path(asset: dict[str, Any], raw: dict[str, Any], allowed_state: dict[str, Any], settings_snapshot: Any) -> str | None:
    root_id = str(asset.get("root_id") or "").strip()
    source_id = str(asset.get("storage_root_id") or "").strip()
    canonical_raw = str(asset.get("canonical_relpath") or "")
    if not root_id or not source_id or not canonical_raw:
        return None
    try:
        canonical = storage.canonical_relpath(canonical_raw)
    except CleanroomException:
        return None
    anchors = _registry_root_anchors(root_id, allowed_state)
    path_candidates = [
        _join_confirmed_relpath(normalized_anchor, canonical)
        for anchor in anchors
        if (normalized_anchor := _normalize_confirmed_network_path(anchor, allowed_state))
    ]
    local_libraries = [
        str(item.get("path") or "")
        for item in getattr(settings_snapshot, "local_libraries", ())
        if isinstance(item, dict) and str(item.get("id") or "") == source_id and item.get("path")
    ]
    resolved_binding = _resolve_bound_prefix_and_aliases(
        root_id,
        canonical,
        (raw.get("root_aliases") or {}).get(source_id),
        anchors,
        local_libraries,
        allowed_state,
    )
    if resolved_binding is None:
        return None
    bound_prefix, suffix, confirmed_alias_paths = resolved_binding
    if bound_prefix and suffix:
        for library in local_libraries:
            normalized_library = _normalize_confirmed_network_path(library, allowed_state)
            if not normalized_library:
                continue
            if bound_prefix not in _collect_library_prefixes(anchors, [library], allowed_state):
                continue
            path_candidates.append(_join_confirmed_relpath(normalized_library, suffix))
        for alias_path in confirmed_alias_paths:
            normalized_alias = _normalize_confirmed_network_path(alias_path, allowed_state)
            if normalized_alias:
                path_candidates.append(_join_confirmed_relpath(normalized_alias, suffix))
    normalized_candidates = {}
    for candidate in path_candidates:
        normalized = _normalize_confirmed_network_path(candidate, allowed_state)
        if not normalized:
            return None
        normalized_candidates.setdefault(storage.directory_path_key(normalized), normalized)
    if len(normalized_candidates) != 1:
        return None
    return next(iter(normalized_candidates.values()))

def _registry_asset_identity(asset_id: str) -> dict[str, Any] | None:
    """返回本地只读身份和完整 scan-version，不构造或触碰源路径。"""
    try:
        from gw.asset_registry import repository as asset_repo
        raw = asset_repo.readonly_registry_snapshot()
        asset = raw.get("assets", {}).get(str(asset_id))
        if not isinstance(asset, dict) or not asset_repo._visible(asset):
            return None
        if asset.get("archived") or asset.get("is_remote"):
            return None
        if asset_repo._is_removed_asset(asset, asset_repo._removed_root_ids()):
            return None
        version = _scan_version_tuple(asset)
        root_id = str(asset.get("root_id") or "").strip()
        source_id = str(asset.get("storage_root_id") or "").strip()
        canonical_raw = str(asset.get("canonical_relpath") or "")
        if version is None or not root_id or not source_id or not canonical_raw:
            return None
        canonical = storage.canonical_relpath(canonical_raw)
        allowed_state = storage._allowed_roots_state()
        return {
            "asset": asset,
            "raw": raw,
            "allowed_state": allowed_state,
            "scan_version": version,
            "canonical_relpath": canonical,
            "fingerprint": _asset_url_fingerprint(asset),
        }
    except Exception:  # noqa: BLE001 - 元数据不完整时交回原有安全路径
        return None

def _registry_preview_context(asset_id: str) -> dict[str, Any] | None:
    """从只读本地元数据构建单素材预览身份；不解析、探测或 stat 源路径。"""
    try:
        from gw.settings.service import default_storage_settings_service

        context = _repo()._registry_asset_identity(asset_id)
        if context is None:
            return None
        settings_snapshot = default_storage_settings_service.get_snapshot()
        source_path = _registered_source_path(
            context["asset"],
            context["raw"],
            context["allowed_state"],
            settings_snapshot,
        )
        if source_path is None:
            return None
        hidden_keys = tuple(getattr(settings_snapshot, "hidden_asset_root_keys", ()) or ())
        if hidden_keys and _path_is_hidden(source_path, hidden_keys, context["allowed_state"]):
            return None
        context["source_path"] = source_path
        return context
    except Exception:  # noqa: BLE001 - 路形态或设置不确定时交回原有安全路径
        return None

def _path_is_hidden(source_path: str, hidden_keys: Iterable[str], allowed_state: dict[str, Any]) -> bool:
    normalized_source = _normalize_confirmed_network_path(source_path, allowed_state)
    if not normalized_source:
        return True
    try:
        source_key = storage.directory_path_key(normalized_source)
        hidden = []
        for item in hidden_keys:
            normalized_hidden = _normalize_confirmed_network_path(str(item), allowed_state)
            if not normalized_hidden:
                return True
            hidden.append(storage.directory_path_key(normalized_hidden))
    except CleanroomException:
        return True
    for parent in hidden:
        separator = "\\" if "\\" in parent else "/"
        prefix = parent.rstrip("\\/")
        if source_key == prefix or source_key.startswith(prefix + separator):
            return True
    return False

def _preview_bucket_id(parent: str, allowed_state: dict[str, Any]) -> str | None:
    parent_key = storage.directory_path_key(parent)
    for record in allowed_state.get("roots") or []:
        if not isinstance(record, dict) or not record.get("active"):
            continue
        for candidate in [record.get("path"), *(record.get("aliases") or [])]:
            try:
                if candidate and storage.directory_path_key(str(candidate)) == parent_key:
                    return str(record.get("id") or "") or None
            except CleanroomException:
                continue
    env_ids = set()
    for item in _repo().os.environ.get(storage.ALLOWED_ROOTS_ENV, "").split(_repo().os.pathsep):
        normalized = _absolute_path_text(item)
        if normalized:
            try:
                env_ids.add(storage._root_identity_hash(Path(normalized)))
            except (OSError, ValueError):
                continue
    aliases = allowed_state.get("system_aliases") or {}
    for env_id in env_ids:
        for candidate in aliases.get(env_id, []) if isinstance(aliases, dict) else []:
            try:
                if storage.directory_path_key(str(candidate)) == parent_key:
                    return env_id
            except CleanroomException:
                continue
    try:
        return storage._root_identity_hash(Path(_repo().os.path.normcase(parent)))
    except (OSError, ValueError):
        return None
