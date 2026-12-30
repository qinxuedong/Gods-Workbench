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

"""AI 上传与 CLI 真实执行的配置驱动运行时（Phase 12 A4）。

真实数据源与边界：
- ``POST /api/ai/upload`` 真实接收 multipart 文件并落盘到 ``GW_DATA_DIR/ai_uploads``，
  返回真实文件 ID 与可下载 URL；
- CLI（codex / gemini-cli / jimeng）**仅当** ``GW_CLI_EXECUTION=1`` 且
  ``shutil.which()`` 命中白名单候选命令时才真实执行：固定参数、超时、**不使用 shell=True**；
- 未启用或命令缺失 → 503 + ``data_status=not_integrated``，绝不伪造版本、余额、二维码或登录状态。

证据边界：单进程落盘；上传文件不做内容解析，不进入素材注册表（由调用方按需登记）。
"""

from __future__ import annotations

import atexit
import hashlib
import json
import os
import re
import shutil
import subprocess
import urllib.request
from collections.abc import Sequence
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path
from typing import Any

from gw.core import cli_adapters, cli_install, cli_kling, cli_libtv, storage
from gw.core.auth import AuthContext
from gw.core.cli_login import SHORT_COMMAND_TIMEOUT_SECONDS, LoginController
from gw.core.errors import CleanroomException, ForbiddenException

NS_UPLOADS = "ai_uploads"

ENV_CLI_EXECUTION = "GW_CLI_EXECUTION"

CLI_CANDIDATES: dict[str, Sequence[str]] = {
    "codex": ("codex",),
    "gemini-cli": ("gemini", "gemini-cli", "antigravity"),
    "jimeng": ("dreamina",),
    "libtv": ("libtv",),
    "kling": ("kling",),
}

CLI_TIMEOUT_SECONDS = 30

# Dreamina共享本机账户只由该进程内的单实例控制器管理。
login_controller = LoginController()
atexit.register(login_controller.shutdown)
codex_login_controller = LoginController(
    login_timeout_seconds=900,
    protocol="codex",
    login_args=("login", "--device-auth"),
    material_parser=cli_adapters.parse_codex_material,
)
atexit.register(codex_login_controller.shutdown)
atexit.register(cli_libtv.shutdown)
atexit.register(cli_kling.shutdown)

#: 帮助类端点固定参数；调用方提交的 command 文本**只作展示**，绝不进入 argv。
HELP_ARGV: dict[str, tuple[str, ...]] = {
    "codex": ("--help",),
    "gemini-cli": ("--help",),
    "jimeng": ("--help",),
}

JIMENG_ARGV: dict[str, tuple[str, ...]] = {
    "help": ("--help",),
    "credit": ("user_credit",),
    "login": ("login",),
    "logout": ("logout",),
    "text2image_help": ("text2image", "-h"),
    "image2image_help": ("image2image", "-h"),
    "text2video_help": ("text2video", "-h"),
    "image2video_help": ("image2video", "-h"),
    "frames2video_help": ("frames2video", "-h"),
    "multimodal2video_help": ("multimodal2video", "-h"),
}

#: 新版即梦 CLI 的只读模型目录命令；固定参数，绝不接受调用方输入。
JIMENG_CATALOG_ARGV: tuple[str, ...] = (
    "catalog",
    "list",
    "--type",
    "image,video,audio",
    "--format",
    "json",
    "--refresh",
)
JIMENG_CATALOG_CANDIDATES: tuple[str, ...] = ("dreamina-canvas",)

#: 即梦官方创作页注入的模型配置（含官方中文 model_tip）；仅补充展示介绍，不参与模型准入。
JIMENG_MODEL_CONFIG_URL = "https://jimeng.jianying.com/ai-tool/home"
JIMENG_MODEL_CONFIG_KEYS: tuple[str, ...] = (
    "__image_generate_model_config__",
    "__video_generate_model_config__",
)
JIMENG_MODEL_CONFIG_TIMEOUT_SECONDS = 8
JIMENG_MODEL_CONFIG_MAX_BYTES = 4 * 1024 * 1024

_JIMENG_VIDEO_ALIAS_MAP: dict[str, str] = {
    "3.0_fast": "3.0fast",
    "3.0_pro": "3.0pro",
    "3.5_pro": "3.5pro",
}

#: 即梦模型目录 ID（如 seedance_2.0_fast_vip）与 dreamina CLI --model_version
#: 写法（seedance2.0fast_vip）不一致；提交前按此规则归一化（QIN-743）。
_SEEDANCE_CATALOG_MODEL = re.compile(
    r"^seedance[_-]?(\d+(?:\.\d+)?)(?:[_-](fast|pro|mini|lite|flash|draft))?(?:[_-](vip))?$",
    re.IGNORECASE,
)

_SAFE_NAME = re.compile(r"[^A-Za-z0-9._-]+")
_SAFE_SUBMIT_ID = re.compile(r"^[A-Za-z0-9][A-Za-z0-9._:-]{0,255}$")
_SAFE_MODEL_VERSION = re.compile(r"^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$")
_ALLOWED_JIMENG_IMAGE_RATIOS = frozenset(
    {"21:9", "16:9", "3:2", "4:3", "1:1", "3:4", "2:3", "9:16"}
)
_ALLOWED_JIMENG_VIDEO_RATIOS = frozenset({"1:1", "3:4", "16:9", "4:3", "9:16", "21:9"})
_ALLOWED_JIMENG_IMAGE_RESOLUTIONS = frozenset({"1k", "2k", "4k"})
_ALLOWED_JIMENG_VIDEO_RESOLUTIONS = frozenset({"720p", "1080p"})
_DREAMINA_GENERATION_TIMEOUT_SECONDS = 90


def cli_execution_enabled() -> bool:
    """只有显式配置 GW_CLI_EXECUTION=1 才允许真实执行外部 CLI。"""
    return os.environ.get(ENV_CLI_EXECUTION, "").strip() == "1"


def find_cli(protocol: str) -> str | None:
    """在 PATH 中查找白名单候选命令；找不到返回 None。"""
    if protocol == "libtv":
        return cli_libtv.resolve_executable()
    if protocol == "kling":
        return cli_kling.resolve_executable()
    for name in CLI_CANDIDATES.get(protocol, ()):
        resolved = shutil.which(name)
        if resolved:
            return resolved
    if protocol == "codex":
        return cli_install.codex_installed_path()
    return None


def _unavailable(code: str, endpoint: str, message: str) -> None:
    raise CleanroomException(
        status_code=503,
        code=code,
        message=message,
        extra={
            "endpoint": endpoint,
            "unavailable": True,
            "data_status": "not_integrated",
        },
        expose_extra_fields={"endpoint", "unavailable", "data_status"},
    )


def run_cli(
    protocol: str, argv: Sequence[str], endpoint: str, code: str
) -> dict[str, Any]:
    """在配置门禁之后真实执行 CLI；未启用/命令缺失一律 503 失败关闭。"""
    if not cli_execution_enabled():
        _unavailable(
            code,
            endpoint,
            "未启用 GW_CLI_EXECUTION=1，未执行外部 CLI，也未返回任何探测结果。",
        )
    executable = find_cli(protocol)
    if not executable:
        _unavailable(
            code, endpoint, "未发现已准入的本机 CLI 命令，未执行任何外部进程。"
        )
    command: list[str] = [executable, *argv]
    try:
        completed = subprocess.run(  # noqa: S603  # 仅以参数列表调用受控本地工具，不启用 shell 解析
            command,
            capture_output=True,
            timeout=CLI_TIMEOUT_SECONDS,
            check=False,
            shell=False,
            text=True,
            encoding="utf-8",
            errors="replace",
            creationflags=getattr(subprocess, "CREATE_NO_WINDOW", 0)
            if os.name == "nt"
            else 0,
        )
    except subprocess.TimeoutExpired:
        raise CleanroomException(
            503,
            "CLI_COMMAND_TIMEOUT",
            "CLI执行超时，未自动重试；有副作用的命令结果需要重新核实",
            extra={
                "endpoint": endpoint,
                "data_status": "degraded",
                "result_unknown": endpoint.endswith(("/login/start", "/logout")),
            },
            expose_extra_fields={"endpoint", "data_status", "result_unknown"},
        ) from None
    except OSError:
        _unavailable(code, endpoint, "外部CLI进程无法启动，未返回伪造结果。")
    if completed.returncode != 0:
        raise CleanroomException(
            503,
            "CLI_COMMAND_FAILED",
            "CLI以非零状态退出，不能判定操作成功",
            extra={
                "endpoint": endpoint,
                "data_status": "failed",
                "returncode": completed.returncode,
                "result_unknown": endpoint.endswith(("/login/start", "/logout")),
            },
            expose_extra_fields={
                "endpoint",
                "data_status",
                "returncode",
                "result_unknown",
            },
        )
    return {
        "command": " ".join(argv),
        "returncode": completed.returncode,
        "stdout": (completed.stdout or "").strip(),
        "stderr": (completed.stderr or "").strip(),
    }


def cli_help(protocol: str, endpoint: str) -> dict[str, Any]:
    """真实执行 ``<cli> --help``；不执行调用方提交的任何命令文本。"""
    result = run_cli(protocol, HELP_ARGV[protocol], endpoint, "CLI_HELP_NOT_INTEGRATED")
    text = result["stdout"] or result["stderr"]
    if not text:
        _unavailable("CLI_HELP_NOT_INTEGRATED", endpoint, "CLI 未返回可读的帮助文本。")
    return {
        "protocol": protocol,
        "command": result["command"],
        "returncode": result["returncode"],
        "text": text,
        "raw": {"stdout": result["stdout"], "stderr": result["stderr"]},
        "data_status": "ok",
        "data_gaps": [],
    }


def stable_cli_actor_key(context: AuthContext) -> str:
    """基于已认证稳定主体生成进程内隔离键，不保存令牌或用户名原文。"""
    subject = str(getattr(context, "subject", "") or "").strip()
    if not subject:
        raise ForbiddenException(message="本机 CLI 操作要求可验证的稳定用户主体")
    domain = str(
        getattr(context, "identity_domain", "") or getattr(context, "mode", "") or ""
    )
    return hashlib.sha256((domain + "\0" + subject).encode("utf-8")).hexdigest()


def _dreamina_executable(endpoint: str, code: str) -> str:
    if not cli_execution_enabled() and not cli_adapters.read_config()["enabled"]:
        _unavailable(
            code,
            endpoint,
            "未启用 GW_CLI_EXECUTION=1，未执行外部 CLI，也未返回任何探测结果。",
        )
    executable = find_cli("jimeng")
    if not executable:
        _unavailable(code, endpoint, "未发现准入的 Dreamina CLI，未执行任何外部进程。")
    return executable


def jimeng_cli_ready() -> tuple[bool, str]:
    """只读检查即梦 CLI 是否已启用执行且本机可定位到 dreamina 可执行文件。"""
    if not cli_execution_enabled() and not cli_adapters.read_config()["enabled"]:
        return False, "未启用 CLI 执行开关（GW_CLI_EXECUTION=1 或设置页 CLI 执行）"
    if not find_cli("jimeng"):
        return False, "本机未发现准入的 Dreamina CLI（dreamina）"
    return True, ""


def _run_cli_executable_argv(
    executable: str,
    argv: Sequence[str],
    endpoint: str,
    code: str,
    *,
    timeout_seconds: int = CLI_TIMEOUT_SECONDS,
) -> dict[str, Any]:
    """在固定可执行文件与固定参数下运行外部 CLI；绝不使用 shell=True。"""
    command: list[str] = [executable, *argv]
    try:
        completed = subprocess.run(  # noqa: S603  # 仅以参数列表调用受控本地工具，不启用 shell 解析
            command,
            capture_output=True,
            timeout=timeout_seconds,
            check=False,
            shell=False,
            text=True,
            encoding="utf-8",
            errors="replace",
            creationflags=getattr(subprocess, "CREATE_NO_WINDOW", 0)
            if os.name == "nt"
            else 0,
        )
    except subprocess.TimeoutExpired:
        raise CleanroomException(
            503,
            "CLI_COMMAND_TIMEOUT",
            "Dreamina CLI 执行超时，未自动重试",
            extra={"endpoint": endpoint, "data_status": "degraded"},
            expose_extra_fields={"endpoint", "data_status"},
        ) from None
    except OSError:
        _unavailable(code, endpoint, "Dreamina CLI 进程无法启动，未返回伪造结果。")
    if completed.returncode != 0:
        raise CleanroomException(
            503,
            "CLI_COMMAND_FAILED",
            "Dreamina CLI 返回非零退出码",
            extra={
                "endpoint": endpoint,
                "data_status": "failed",
                "returncode": completed.returncode,
            },
            expose_extra_fields={"endpoint", "data_status", "returncode"},
        )
    return {
        "command": " ".join(argv),
        "returncode": completed.returncode,
        "stdout": (completed.stdout or "").strip(),
        "stderr": (completed.stderr or "").strip(),
    }


def _run_dreamina_argv(
    argv: Sequence[str],
    endpoint: str,
    code: str,
    *,
    timeout_seconds: int = CLI_TIMEOUT_SECONDS,
) -> dict[str, Any]:
    """在即梦 CLI 门禁之后执行固定子命令；绝不使用 shell=True。"""
    executable = _dreamina_executable(endpoint, code)
    return _run_cli_executable_argv(
        executable,
        argv,
        endpoint,
        code,
        timeout_seconds=timeout_seconds,
    )


def _parse_dreamina_help_models(text: str) -> list[str]:
    """从 dreamina 子命令 `-h` 输出中解析支持的 model_version 列表。"""
    found: list[str] = []
    seen: set[str] = set()
    patterns = (
        re.compile(r"(?im)^\s*-\s*(?:advanced\s+)?model_version(?:\s+values)?\s*:\s*(.+)$"),
        re.compile(r"(?im)--model_version\b.*?supported values\s*:\s*([^;\n]+)"),
    )
    for pattern in patterns:
        for match in pattern.finditer(text or ""):
            raw_list = match.group(1).split(";")[0]
            for token in raw_list.split(","):
                item = token.strip().strip("`\"'")
                if item and _SAFE_MODEL_VERSION.fullmatch(item) and item not in seen:
                    seen.add(item)
                    found.append(item)
    return found


def _canonicalize_jimeng_model(model: str, kind: str) -> str:
    raw = str(model or "").strip()
    if kind == "video":
        alias = _JIMENG_VIDEO_ALIAS_MAP.get(raw.lower(), raw)
        match = _SEEDANCE_CATALOG_MODEL.fullmatch(alias)
        if match:
            version, tier, vip = match.group(1), match.group(2), match.group(3)
            return f"seedance{version}{(tier or '').lower()}{'_vip' if vip else ''}"
        return alias
    return raw


def _jimeng_official_name(model: str, kind: str) -> str:
    """将 dreamina CLI 的 model_version 映射为完整官方名称（不缩写）。"""
    raw = str(model or "").strip()
    lower = raw.lower()
    if kind == "image":
        if lower.startswith("seedream"):
            rest = raw[8:].strip(" _-")
            return f"Seedream {rest}" if rest else "Seedream"
        match = re.fullmatch(r"(\d+(?:\.\d+)?)\s*(pro|fast|mini|lite|vip)?", raw, re.I)
        if match:
            ver, suffix = match.group(1), match.group(2)
            if suffix:
                label_suffix = "VIP" if suffix.lower() == "vip" else suffix.capitalize()
                return f"Seedream {ver} {label_suffix}"
            return f"Seedream {ver}"
        return raw

    if kind == "video":
        seedance_match = re.fullmatch(
            r"seedance\s*([0-9]+(?:\.[0-9]+)?)\s*(pro|fast|mini|lite)?(?:[_\s-]*(vip))?",
            lower,
        )
        if seedance_match:
            ver, tier, vip = (
                seedance_match.group(1),
                seedance_match.group(2),
                seedance_match.group(3),
            )
            parts = ["Seedance", ver]
            if tier:
                parts.append(tier.capitalize())
            if vip:
                parts.append("VIP")
            return " ".join(parts)
        legacy_match = re.fullmatch(
            r"(\d+(?:\.\d+)?)[_\s-]*(pro|fast|mini|lite)?(?:[_\s-]*(vip))?",
            lower,
        )
        if legacy_match:
            ver, tier, vip = (
                legacy_match.group(1),
                legacy_match.group(2),
                legacy_match.group(3),
            )
            parts = ["即梦视频", ver]
            if tier:
                parts.append(tier.capitalize())
            if vip:
                parts.append("VIP")
            return " ".join(parts)
    return raw


def _find_jimeng_catalog_executable() -> str | None:
    """定位新版即梦目录 CLI；仅在已发现准入 dreamina 时尝试，优先同目录。"""
    dreamina = find_cli("jimeng")
    if not dreamina:
        return None
    base = Path(dreamina)
    for name in ("dreamina-canvas.exe", "dreamina-canvas"):
        candidate = base.with_name(name)
        if candidate.is_file():
            return str(candidate)
    for name in JIMENG_CATALOG_CANDIDATES:
        resolved = shutil.which(name)
        if resolved:
            return resolved
    return None


def _jimeng_discovery_failed(endpoint: str, message: str) -> None:
    raise CleanroomException(
        503,
        "JIMENG_MODEL_DISCOVERY_UNAVAILABLE",
        message,
        extra={"endpoint": endpoint, "data_status": "failed"},
        expose_extra_fields={"endpoint", "data_status"},
    )


def _parse_jimeng_catalog(text: str, endpoint: str) -> dict[str, list[tuple[str, str]]]:
    """解析 dreamina-canvas catalog list JSON，官方 displayName 原样保留不缩写。"""
    cleaned = str(text or "").strip()
    payload: Any = None
    if cleaned:
        try:
            payload = json.loads(cleaned)
        except (TypeError, ValueError):
            start = cleaned.find("{")
            end = cleaned.rfind("}")
            if start != -1 and end > start:
                try:
                    payload = json.loads(cleaned[start : end + 1])
                except (TypeError, ValueError):
                    payload = None
    if not isinstance(payload, dict) or payload.get("ok") is not True:
        _jimeng_discovery_failed(
            endpoint,
            "Dreamina Canvas 模型目录返回异常，未解析到真实模型列表。",
        )
    data = payload.get("data")
    catalogs = data.get("catalogs") if isinstance(data, dict) else None
    if not isinstance(catalogs, list):
        _jimeng_discovery_failed(
            endpoint,
            "Dreamina Canvas 模型目录缺少 catalogs 字段。",
        )
    entries: dict[str, list[tuple[str, str]]] = {
        "image": [],
        "video": [],
        "audio": [],
    }
    seen: dict[str, set[str]] = {"image": set(), "video": set(), "audio": set()}
    for catalog in catalogs:
        if not isinstance(catalog, dict):
            continue
        kind = str(catalog.get("type") or "").strip().lower()
        if kind not in entries:
            continue
        models = catalog.get("models")
        items = models.get("items") if isinstance(models, dict) else None
        if not isinstance(items, list):
            continue
        for item in items:
            if not isinstance(item, dict):
                continue
            model = str(item.get("model") or "").strip()
            if (
                not model
                or not _SAFE_MODEL_VERSION.fullmatch(model)
                or model in seen[kind]
            ):
                continue
            display = str(item.get("displayName") or "").strip() or model
            seen[kind].add(model)
            entries[kind].append((model, display))
    if not any(entries.values()):
        _jimeng_discovery_failed(
            endpoint,
            "Dreamina Canvas 模型目录未返回任何可用模型。",
        )
    return entries


def _normalize_jimeng_model_name(text: str) -> str:
    """归一化官方显示名用于匹配网页配置与 CLI 目录（忽略空白与全半角括号差异）。"""
    normalized = re.sub(r"\s+", "", str(text or ""))
    return normalized.replace("（", "(").replace("）", ")").lower()


def _parse_jimeng_web_model_tips(
    html_text: str,
) -> tuple[dict[str, str], dict[str, str]]:
    """解析即梦官方创作页内嵌模型配置，返回（归一化名称→介绍、model_req_key→介绍）。"""
    tips_by_name: dict[str, str] = {}
    tips_by_key: dict[str, str] = {}
    if not html_text:
        return tips_by_name, tips_by_key
    decoder = json.JSONDecoder()
    for key in JIMENG_MODEL_CONFIG_KEYS:
        marker = f"window.{key}="
        search_from = 0
        while True:
            index = html_text.find(marker, search_from)
            if index < 0:
                break
            start = index + len(marker)
            try:
                payload, consumed = decoder.raw_decode(html_text[start:])
            except (TypeError, ValueError):
                search_from = start
                continue
            search_from = start + consumed
            data = payload.get("data") if isinstance(payload, dict) else None
            model_list = data.get("model_list") if isinstance(data, dict) else None
            if not isinstance(model_list, list):
                continue
            for item in model_list:
                if not isinstance(item, dict):
                    continue
                tip = str(item.get("model_tip") or "").strip()
                if not tip:
                    continue
                req_key = str(item.get("model_req_key") or "").strip()
                name = _normalize_jimeng_model_name(str(item.get("model_name") or ""))
                if req_key:
                    tips_by_key.setdefault(req_key, tip)
                if name:
                    tips_by_name.setdefault(name, tip)
    return tips_by_name, tips_by_key


def _fetch_jimeng_model_descriptions() -> tuple[dict[str, str], dict[str, str]]:
    """读取即梦官方页面上的模型中文介绍；网络失败降级为空映射，不影响模型目录。"""
    try:
        request = urllib.request.Request(
            JIMENG_MODEL_CONFIG_URL,
            headers={"User-Agent": "Mozilla/5.0 (compatible; Gods-Workbench/1.0)"},
        )
        with urllib.request.urlopen(  # noqa: S310  # 仅请求内置固定 HTTPS 模型配置端点
            request, timeout=JIMENG_MODEL_CONFIG_TIMEOUT_SECONDS
        ) as response:
            raw = response.read(JIMENG_MODEL_CONFIG_MAX_BYTES)
    except Exception:
        return {}, {}
    return _parse_jimeng_web_model_tips(raw.decode("utf-8", errors="replace"))


def _jimeng_display_sort_key(display_name: str, kind: str) -> tuple[Any, ...]:
    """按官方显示名称解析版本号并最新优先排序；不依赖内部模型 ID。"""
    text = str(display_name or "").strip()
    lower = text.lower()
    version = re.search(r"(?<![A-Za-z0-9.])(\d+)(?:\.(\d+))?", text)
    major = int(version.group(1)) if version else 0
    minor = int(version.group(2)) if version and version.group(2) else 0
    is_vip = 1 if re.search(r"(?<![a-z])vip(?![a-z])", lower) else 0
    if re.search(r"(?<![a-z])(pro|prime|max|ultra)(?![a-z])", lower):
        tier = 3
    elif re.search(r"(?<![a-z])(flash|fast|turbo)(?![a-z])", lower):
        tier = 2
    elif re.search(r"(?<![a-z])(mini|lite)(?![a-z])", lower):
        tier = 0
    else:
        tier = 1
    if kind == "video":
        family_boost = 1 if "seedance" in lower else 0
    elif kind == "image":
        family_boost = 1 if "seedream" in lower else 0
    else:
        family_boost = 0
    return (-family_boost, -major, -minor, -is_vip, -tier, lower)


def _build_jimeng_discovery(
    entries: dict[str, list[tuple[str, str]]],
    source: str,
    tips_by_name: dict[str, str] | None = None,
    tips_by_key: dict[str, str] | None = None,
) -> dict[str, Any]:
    tips_by_name = tips_by_name or {}
    tips_by_key = tips_by_key or {}
    models_by_kind: dict[str, list[str]] = {}
    names_by_kind: dict[str, dict[str, str]] = {}
    descriptions_by_kind: dict[str, dict[str, str]] = {}
    for kind in ("image", "video", "audio"):
        ordered = sorted(
            entries.get(kind, []),
            key=lambda pair: _jimeng_display_sort_key(pair[1], kind),
        )
        models_by_kind[kind] = [model for model, _ in ordered]
        names_by_kind[kind] = {model: name for model, name in ordered}
        kind_descriptions: dict[str, str] = {}
        for model, name in ordered:
            tip = tips_by_key.get(model) or tips_by_name.get(
                _normalize_jimeng_model_name(name)
            )
            if tip:
                kind_descriptions[model] = tip
        descriptions_by_kind[kind] = kind_descriptions
    names_by_kind["chat"] = {}
    descriptions_by_kind["chat"] = {}
    model_names: dict[str, str] = {}
    for kind in ("video", "audio", "image"):
        model_names.update(names_by_kind[kind])
    model_descriptions: dict[str, str] = {}
    for kind in ("image", "video", "audio"):
        model_descriptions.update(descriptions_by_kind[kind])
    return {
        "image_models": models_by_kind["image"],
        "video_models": models_by_kind["video"],
        "audio_models": models_by_kind["audio"],
        "chat_models": [],
        "model_names": model_names,
        "model_names_by_kind": names_by_kind,
        "model_descriptions": model_descriptions,
        "model_descriptions_by_kind": descriptions_by_kind,
        "source": source,
    }


def jimeng_discover_models(
    endpoint: str = "/api/providers/fetch-models",
) -> dict[str, Any]:
    """读取即梦真实全量模型目录（含音频）；旧版 CLI 时回退帮助解析。"""
    # 先校验门禁与可执行文件，未启用或缺失时立即失败关闭。
    _dreamina_executable(endpoint, "JIMENG_MODEL_DISCOVERY_UNAVAILABLE")

    catalog_executable = _find_jimeng_catalog_executable()
    if catalog_executable:
        result = _run_cli_executable_argv(
            catalog_executable,
            JIMENG_CATALOG_ARGV,
            endpoint,
            "JIMENG_MODEL_DISCOVERY_UNAVAILABLE",
            timeout_seconds=CLI_TIMEOUT_SECONDS,
        )
        text = result["stdout"] or result["stderr"]
        entries = _parse_jimeng_catalog(text, endpoint)
        tips_by_name, tips_by_key = _fetch_jimeng_model_descriptions()
        return _build_jimeng_discovery(
            entries, "cli_catalog", tips_by_name, tips_by_key
        )

    commands: tuple[tuple[str, str], ...] = (
        ("text2image_help", "image"),
        ("image2image_help", "image"),
        ("text2video_help", "video"),
        ("image2video_help", "video"),
        ("frames2video_help", "video"),
        ("multimodal2video_help", "video"),
    )

    def _run_one(key: str) -> tuple[str, list[str], CleanroomException | None]:
        try:
            result = _run_dreamina_argv(
                JIMENG_ARGV[key],
                endpoint,
                "JIMENG_MODEL_DISCOVERY_UNAVAILABLE",
                timeout_seconds=15,
            )
        except CleanroomException as exc:
            return key, [], exc
        text = result["stdout"] or result["stderr"]
        return key, _parse_dreamina_help_models(text), None

    image_set: set[str] = set()
    video_set: set[str] = set()
    first_error: CleanroomException | None = None
    succeeded = 0

    with ThreadPoolExecutor(max_workers=len(commands)) as pool:
        results = list(pool.map(lambda item: _run_one(item[0]), commands))

    for (_, kind), (_, parsed, err) in zip(commands, results, strict=True):
        if err is not None:
            if first_error is None:
                first_error = err
            continue
        succeeded += 1
        target = image_set if kind == "image" else video_set
        for raw_model in parsed:
            canonical = _canonicalize_jimeng_model(raw_model, kind)
            if canonical:
                target.add(canonical)

    if succeeded == 0 and first_error is not None:
        raise first_error

    entries = {
        "image": [(m, _jimeng_official_name(m, "image")) for m in image_set],
        "video": [(m, _jimeng_official_name(m, "video")) for m in video_set],
        "audio": [],
    }
    return _build_jimeng_discovery(entries, "cli_help")


def _parse_dreamina_payload(text: str) -> dict[str, Any]:
    """兼容 JSON 与文本格式解析 dreamina 输出。"""
    import json

    cleaned = str(text or "").strip()
    if not cleaned:
        return {}
    try:
        parsed = json.loads(cleaned)
        if isinstance(parsed, dict):
            return parsed
    except (TypeError, ValueError):
        pass
    start = cleaned.find("{")
    end = cleaned.rfind("}")
    if start != -1 and end > start:
        try:
            parsed = json.loads(cleaned[start : end + 1])
            if isinstance(parsed, dict):
                return parsed
        except (TypeError, ValueError):
            pass
    extracted: dict[str, Any] = {}
    submit_match = re.search(
        r"(?i)submit_id\s*[:=]\s*([A-Za-z0-9][A-Za-z0-9._:-]{2,255})", cleaned
    )
    if submit_match:
        extracted["submit_id"] = submit_match.group(1)
    status_match = re.search(
        r"(?i)(?:gen_status|status)\s*[:=]\s*([A-Za-z0-9_-]+)", cleaned
    )
    if status_match:
        extracted["status"] = status_match.group(1)
    urls = re.findall(r"https?://[^\s\"'<>]+", cleaned)
    if urls:
        extracted["urls"] = urls
    return extracted


def _extract_submit_id(parsed: dict[str, Any]) -> str | None:
    for container in (
        parsed,
        parsed.get("data") if isinstance(parsed.get("data"), dict) else {},
    ):
        for key in ("submit_id", "task_id", "id"):
            val = container.get(key)
            if isinstance(val, str) and _SAFE_SUBMIT_ID.fullmatch(val.strip()):
                return val.strip()
    return None


def _normalize_dreamina_status(raw_status: Any) -> str:
    text = str(raw_status or "").strip().lower()
    if text in {"success", "succeeded", "completed", "done", "finish", "finished"}:
        return "completed"
    if text in {"fail", "failed", "error", "canceled", "cancelled", "rejected"}:
        return "failed"
    if text in {"queued", "pending", "submitted", "waiting", "init"}:
        return "queued"
    # 即梦 CLI 对进行中的异步任务返回 gen_status=querying（见 QIN-740），须归入进行中。
    if text in {"running", "processing", "in_progress", "generating", "querying"}:
        return "running"
    return text or "running"


def _extract_result_urls(parsed: dict[str, Any]) -> list[str]:
    urls: list[str] = []

    def _walk(node: Any) -> None:
        if isinstance(node, str):
            val = node.strip()
            if val.startswith(("http://", "https://")) and val not in urls:
                urls.append(val)
        elif isinstance(node, list):
            for item in node:
                _walk(item)
        elif isinstance(node, dict):
            for key in (
                "video_url",
                "url",
                "image_url",
                "urls",
                "videos",
                "images",
                "results",
                "items",
                "data",
                "output",
            ):
                if key in node:
                    _walk(node[key])

    _walk(parsed)
    return urls


def jimeng_submit_video(
    *,
    prompt: str,
    model_version: str,
    duration: float,
    aspect_ratio: str = "16:9",
    image_path: str | None = None,
    video_resolution: str | None = None,
    endpoint: str = "/api/video-tasks",
) -> dict[str, Any]:
    """通过 Dreamina CLI 提交异步视频生成任务，返回 submit_id。"""
    # 目录 ID（seedance_2.0_fast_vip）需先归一化为 CLI 的 --model_version 写法（QIN-743）。
    clean_model = _canonicalize_jimeng_model(str(model_version or "").strip(), "video")
    if clean_model and not _SAFE_MODEL_VERSION.fullmatch(clean_model):
        raise CleanroomException(422, "VIDEO_MODEL_UNSUPPORTED", "即梦视频模型名称不合法")
    clamped_duration = max(4, min(15, int(round(float(duration)))))
    # 即梦 CLI 1.4.x 起 text2video/image2video 均要求 --video_resolution 必填（QIN-742）；
    # 未传或不在受支持集合内时回退 720p（CLI 帮助中全部受支持模型的公共档位）。
    clean_resolution = str(video_resolution or "").strip().lower()
    if clean_resolution not in _ALLOWED_JIMENG_VIDEO_RESOLUTIONS:
        clean_resolution = "720p"
    argv: list[str] = []
    if image_path:
        argv.extend(["image2video", f"--image={image_path}", f"--prompt={prompt}"])
    else:
        argv.extend(["text2video", f"--prompt={prompt}"])
        if aspect_ratio in _ALLOWED_JIMENG_VIDEO_RATIOS:
            argv.append(f"--ratio={aspect_ratio}")
    argv.append(f"--duration={clamped_duration}")
    if clean_model:
        argv.append(f"--model_version={clean_model}")
    argv.append(f"--video_resolution={clean_resolution}")
    argv.append("--poll=0")
    result = _run_dreamina_argv(
        argv,
        endpoint,
        "JIMENG_VIDEO_UNAVAILABLE",
        timeout_seconds=_DREAMINA_GENERATION_TIMEOUT_SECONDS,
    )
    text = result["stdout"] or result["stderr"]
    parsed = _parse_dreamina_payload(text)
    submit_id = _extract_submit_id(parsed)
    return {
        "submit_id": submit_id,
        "status": _normalize_dreamina_status(
            parsed.get("gen_status") or parsed.get("status") or "queued"
        ),
        "raw": parsed,
    }


def jimeng_submit_image(
    *,
    prompt: str,
    model_version: str,
    aspect_ratio: str = "1:1",
    resolution_type: str | None = None,
    images: Sequence[str] | None = None,
    poll_seconds: int = 0,
    endpoint: str = "/api/jimeng/images/generate",
) -> dict[str, Any]:
    """通过 Dreamina CLI 提交生图任务（text2image 或 image2image）。"""
    clean_model = str(model_version or "").strip()
    if clean_model and not _SAFE_MODEL_VERSION.fullmatch(clean_model):
        raise CleanroomException(422, "IMAGE_MODEL_UNSUPPORTED", "即梦生图模型名称不合法")
    clean_ratio = str(aspect_ratio or "1:1").strip()
    if clean_ratio not in _ALLOWED_JIMENG_IMAGE_RATIOS:
        raise CleanroomException(422, "IMAGE_ASPECT_RATIO_UNSUPPORTED", "不支持该生图宽高比")
    clean_res = str(resolution_type or "").strip().lower() or None
    if clean_res and clean_res not in _ALLOWED_JIMENG_IMAGE_RESOLUTIONS:
        raise CleanroomException(422, "IMAGE_RESOLUTION_UNSUPPORTED", "不支持该生图分辨率")

    argv: list[str] = []
    if images:
        argv.append("image2image")
        for img_path in list(images)[:10]:
            argv.append(f"--images={img_path}")
    else:
        argv.append("text2image")
    argv.append(f"--prompt={prompt}")
    argv.append(f"--ratio={clean_ratio}")
    if clean_model:
        argv.append(f"--model_version={clean_model}")
    if clean_res:
        argv.append(f"--resolution_type={clean_res}")
    poll = max(0, min(60, int(poll_seconds)))
    argv.append(f"--poll={poll}")

    result = _run_dreamina_argv(
        argv,
        endpoint,
        "JIMENG_IMAGE_UNAVAILABLE",
        timeout_seconds=max(_DREAMINA_GENERATION_TIMEOUT_SECONDS, poll + 30),
    )
    text = result["stdout"] or result["stderr"]
    parsed = _parse_dreamina_payload(text)
    submit_id = _extract_submit_id(parsed)
    urls = _extract_result_urls(parsed)
    raw_status = parsed.get("gen_status") or parsed.get("status")
    status_val = _normalize_dreamina_status(
        raw_status or ("completed" if urls else "queued")
    )
    return {
        "protocol": "jimeng",
        "cli_name": "dreamina",
        "submit_id": submit_id,
        "status": status_val,
        "urls": urls,
        "raw": parsed,
        "data_status": "ok",
        "data_gaps": [],
    }


def jimeng_query_result(
    submit_id: str,
    *,
    download_dir: Path | None = None,
    endpoint: str = "/api/jimeng/tasks",
) -> dict[str, Any]:
    """查询 Dreamina 异步任务状态；可选下载产物到受控目录。"""
    clean_id = str(submit_id or "").strip()
    if not _SAFE_SUBMIT_ID.fullmatch(clean_id):
        raise CleanroomException(400, "INVALID_SUBMIT_ID", "submit_id 格式不合法")
    argv = ["query_result", f"--submit_id={clean_id}"]
    if download_dir is not None:
        download_dir.mkdir(parents=True, exist_ok=True)
        argv.append(f"--download_dir={download_dir}")
    result = _run_dreamina_argv(
        argv,
        endpoint,
        "JIMENG_QUERY_UNAVAILABLE",
        timeout_seconds=60,
    )
    text = result["stdout"] or result["stderr"]
    parsed = _parse_dreamina_payload(text)
    data_obj = parsed.get("data") if isinstance(parsed.get("data"), dict) else {}
    raw_status = (
        parsed.get("gen_status")
        or parsed.get("status")
        or data_obj.get("gen_status")
        or data_obj.get("status")
    )
    urls = _extract_result_urls(parsed)
    downloaded_files: list[str] = []
    if download_dir is not None and download_dir.is_dir():
        downloaded_files = sorted(
            str(p)
            for p in download_dir.iterdir()
            if p.is_file() and p.stat().st_size > 0
        )
    status_val = _normalize_dreamina_status(
        raw_status or ("completed" if (downloaded_files or urls) else "running")
    )
    return {
        "protocol": "jimeng",
        "submit_id": clean_id,
        "status": status_val,
        "urls": urls,
        "url": urls[0] if urls else None,
        "files": downloaded_files,
        "raw": parsed,
        "data_status": "ok",
        "data_gaps": [],
    }


def jimeng_credit(
    context: AuthContext, endpoint: str = "/api/jimeng/credit"
) -> dict[str, Any]:
    """使用固定 user_credit 查询一次余额；超时/失败不重试且不泄露原始错误流。"""
    executable = _dreamina_executable(endpoint, "JIMENG_CREDIT_NOT_INTEGRATED")
    state, output = login_controller.execute_short(
        stable_cli_actor_key(context),
        executable,
        "user_credit",
        JIMENG_ARGV["credit"],
        endpoint,
        timeout_seconds=SHORT_COMMAND_TIMEOUT_SECONDS,
    )
    text = output.decode("utf-8", errors="replace").strip()
    if not text:
        _unavailable(
            "JIMENG_CREDIT_NOT_INTEGRATED", endpoint, "Dreamina CLI 未返回余额数据。"
        )
    raw: Any = text
    try:
        import json

        raw = json.loads(text)
    except (TypeError, ValueError):
        pass
    return {
        "protocol": "jimeng",
        "cli_name": "dreamina",
        "command": "user_credit",
        "returncode": state["returncode"],
        "raw": raw,
        "data_status": "ok",
        "data_gaps": [],
    }


def jimeng_login_start(
    context: AuthContext, endpoint: str = "/api/jimeng/login/start"
) -> dict[str, Any]:
    """启动并接管普通 Dreamina Device Flow 登录，不回显原始输出。"""
    executable = _dreamina_executable(endpoint, "JIMENG_LOGIN_NOT_INTEGRATED")
    return login_controller.start_login(
        stable_cli_actor_key(context), executable, endpoint
    )


def jimeng_login_status(
    context: AuthContext, endpoint: str = "/api/jimeng/login/status"
) -> dict[str, Any]:
    """只返回当前进程最后一次操作的观察结果；重启后自然为 unknown。"""
    return login_controller.status(stable_cli_actor_key(context), endpoint)


def jimeng_logout(
    context: AuthContext, endpoint: str = "/api/jimeng/logout"
) -> dict[str, Any]:
    """串行运行固定 logout；只有退出码0才记录 logged_in=false。"""
    executable = _dreamina_executable(endpoint, "JIMENG_LOGIN_NOT_INTEGRATED")
    state, _ = login_controller.execute_short(
        stable_cli_actor_key(context),
        executable,
        "logout",
        JIMENG_ARGV["logout"],
        endpoint,
        timeout_seconds=SHORT_COMMAND_TIMEOUT_SECONDS,
    )
    return {
        "protocol": "jimeng",
        "cli_name": "dreamina",
        "command": "logout",
        "returncode": state["returncode"],
        "logged_in": False,
        "running": False,
        "state": state["state"],
        "last_operation": state["last_operation"],
        "observed_at": state["observed_at"],
        "source": state["source"],
        "result_unknown": False,
        "data_status": "ok",
        "data_gaps": [],
    }


# ---------------------------------------------------------------------------
# AI 附件上传（真实落盘）
# ---------------------------------------------------------------------------


def _upload_state() -> storage.JsonState:
    return storage.JsonState(
        NS_UPLOADS, lambda: {"revision": 1, "sequence": 0, "files": {}}
    )


def _upload_dir() -> Path:
    target = storage.data_root() / "ai_uploads"
    target.mkdir(parents=True, exist_ok=True)
    return target


def _safe_name(name: str) -> str:
    clean = _SAFE_NAME.sub("_", Path(str(name or "file")).name).strip("._") or "file"
    return clean[:120]


def save_uploads(files: list[tuple[str, bytes]]) -> dict[str, Any]:
    """真实保存上传文件并登记稳定 file_id；写入后可经 download-output 回读。"""
    if not files:
        raise CleanroomException(400, "INVALID_REQUEST", "未收到任何上传文件")
    directory = _upload_dir()
    saved: list[dict[str, Any]] = []

    def mutate(raw: dict[str, Any]) -> list[dict[str, Any]]:
        records: list[dict[str, Any]] = []
        for name, payload in files:
            raw["sequence"] = int(raw.get("sequence", 0)) + 1
            file_id = f"upl_{raw['sequence']:04d}"
            safe = _safe_name(name)
            target = directory / f"{file_id}_{safe}"
            target.write_bytes(payload)
            display = target.relative_to(storage.data_root()).as_posix()
            record = {
                "file_id": file_id,
                "name": Path(str(name or safe)).name,
                "size_bytes": len(payload),
                "display_path": display,
                "url": f"/api/download-output?path={display}",
                "created_at": storage.now_iso(),
            }
            raw.setdefault("files", {})[file_id] = record
            records.append(dict(record))
        raw["revision"] = int(raw.get("revision") or 1) + 1
        return records

    saved = _upload_state().mutate(mutate)
    return {"files": saved, "count": len(saved), "data_status": "ok", "data_gaps": []}


def list_uploads() -> dict[str, Any]:
    """列出已真实落盘的上传文件；空时返回空集合，不编造。"""
    raw = _upload_state().read()
    files = [dict(v) for v in raw.get("files", {}).values()]
    return {
        "files": files,
        "count": len(files),
        "revision": raw.get("revision", 1),
        "data_status": "ok",
        "data_gaps": [],
    }
