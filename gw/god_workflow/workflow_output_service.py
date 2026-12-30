"""Workflow task output collection and asset registration helpers."""

from __future__ import annotations

import hashlib
import json
from pathlib import Path
from typing import Any
from urllib.parse import urlsplit

from gw.core.auth import AuthContext
from gw.core.errors import CleanroomException
from gw.god_workflow import asset_hub_bridge, comfy_executor, registry
from gw.god_workflow.workflow_definition_service import _comfy_call
from gw.god_workflow.workflow_output_net_service import (
    _download_pinned_output,
    _output_allowed_hosts,
    _output_url_allowed,
    _task_generation,
)

_qin629_task_transfer_integration: Any = None


def _output_key(payload: dict[str, Any]) -> str:
    return hashlib.sha256(
        json.dumps(
            payload,
            ensure_ascii=False,
            sort_keys=True,
            separators=(",", ":"),
        ).encode("utf-8")
    ).hexdigest()


def _transfer_context(
    context: AuthContext, task: dict[str, Any] | None
) -> tuple[str | None, Any, str | None, dict[str, dict[str, Any]]]:
    transfer_receipt_id = (
        task.get("transfer_receipt_id") if isinstance(task, dict) else None
    )
    transfer_service = None
    owner_id = None
    if transfer_receipt_id:
        from gw.core.asset_visibility import asset_owner_key

        integration = globals().get("_qin629_task_transfer_integration")
        transfer_service = (
            integration.get("service") if isinstance(integration, dict) else None
        )
        owner_id = asset_owner_key(context)
    existing_outputs = {
        str(entry.get("output_key")): entry
        for entry in (task.get("outputs", []) if isinstance(task, dict) else [])
        if isinstance(entry, dict) and entry.get("output_key")
    }
    return transfer_receipt_id, transfer_service, owner_id, existing_outputs


def _return_registered_output(
    *,
    transfer_service: Any,
    transfer_receipt_id: str | None,
    owner_id: str | None,
    task_id: str,
    output_key: str,
    asset: dict[str, Any],
    filename: str,
    source_path: Path,
    size_bytes: int,
    executor: str,
) -> dict[str, Any] | None:
    if transfer_service is None:
        return None
    try:
        return transfer_service.return_registered_output(
            transfer_receipt_id,
            owner_id=owner_id,
            job_id=task_id,
            output_key=output_key,
            asset_id=str(asset["asset_id"]),
            filename=str(asset.get("filename") or filename),
            source_path=source_path,
            size_bytes=size_bytes,
            executor=executor,
        )
    except CleanroomException as exc:
        return {"status": "failed", "error": exc.code}


def _registered_output_entry(
    filename: str,
    output_key: str,
    asset: dict[str, Any],
    return_result: dict[str, Any] | None,
) -> dict[str, Any]:
    return {
        "filename": filename,
        "output_key": output_key,
        "registered": True,
        **asset,
        **(
            {
                "return_status": return_result.get("status"),
                "return_error": return_result.get("error"),
                "return_path": return_result.get("relative_path"),
            }
            if return_result is not None
            else {}
        ),
    }


def _collect_prior_output(
    context: AuthContext,
    *,
    filename: str,
    output_key: str,
    task_id: str,
    executor: str,
    prior_output: dict[str, Any] | None,
    transfer_service: Any,
    transfer_receipt_id: str | None,
    owner_id: str | None,
) -> dict[str, Any] | None:
    if transfer_service is not None:
        try:
            prior_output = (
                transfer_service.get_task_output(
                    transfer_receipt_id,
                    owner_id=owner_id,
                    job_id=task_id,
                    output_key=output_key,
                )
                or prior_output
            )
        except CleanroomException as exc:
            return {"filename": filename, "registered": False, "code": exc.code}
    if not (isinstance(prior_output, dict) and prior_output.get("asset_id")):
        return None
    resolved = registry.resolve_asset_file(context, str(prior_output["asset_id"]))
    if resolved is None:
        return {
            "filename": filename,
            "registered": False,
            "code": "OUTPUT_ASSET_NOT_FOUND",
        }
    source_path, asset = resolved
    return_result = _return_registered_output(
        transfer_service=transfer_service,
        transfer_receipt_id=transfer_receipt_id,
        owner_id=owner_id,
        task_id=task_id,
        output_key=output_key,
        asset=asset,
        filename=filename,
        source_path=source_path,
        size_bytes=int(asset.get("size_bytes", source_path.stat().st_size)),
        executor=executor,
    )
    return _registered_output_entry(filename, output_key, asset, return_result)


def _finalize_registered_output(
    context: AuthContext,
    *,
    filename: str,
    output_key: str,
    asset: dict[str, Any],
    payload_len: int,
    task_id: str,
    executor: str,
    transfer_service: Any,
    transfer_receipt_id: str | None,
    owner_id: str | None,
) -> dict[str, Any]:
    return_result = None
    if transfer_service is not None:
        resolved = registry.resolve_asset_file(context, str(asset["asset_id"]))
        if resolved is None:
            return_result = {"status": "failed", "error": "OUTPUT_ASSET_NOT_FOUND"}
        else:
            source_path, _stored_asset = resolved
            return_result = _return_registered_output(
                transfer_service=transfer_service,
                transfer_receipt_id=transfer_receipt_id,
                owner_id=owner_id,
                task_id=task_id,
                output_key=output_key,
                asset=asset,
                filename=filename,
                source_path=source_path,
                size_bytes=int(asset.get("size_bytes", payload_len)),
                executor=executor,
            )
    return _registered_output_entry(filename, output_key, asset, return_result)


async def _collect_one_local_output(
    context: AuthContext,
    item: dict[str, Any],
    *,
    task_id: str,
    task: dict[str, Any] | None,
    generation: dict[str, Any] | None,
    existing_outputs: dict[str, dict[str, Any]],
    transfer_service: Any,
    transfer_receipt_id: str | None,
    owner_id: str | None,
) -> dict[str, Any] | None:
    filename = str(item.get("filename") or "")
    if not filename:
        return None
    output_key = _output_key(
        {
            "target": "local_comfy",
            "filename": filename,
            "subfolder": str(item.get("subfolder") or ""),
            "type": str(item.get("type") or "output"),
        }
    )
    executor = str((task or {}).get("target") or "local_comfy")
    prior = _collect_prior_output(
        context,
        filename=filename,
        output_key=output_key,
        task_id=task_id,
        executor=executor,
        prior_output=existing_outputs.get(output_key),
        transfer_service=transfer_service,
        transfer_receipt_id=transfer_receipt_id,
        owner_id=owner_id,
    )
    if prior is not None:
        return prior
    try:
        payload, media_type = await _comfy_call(
            context,
            comfy_executor.fetch_output,
            filename,
            subfolder=str(item.get("subfolder") or ""),
            folder_type=str(item.get("type") or "output"),
            task=task,
        )
    except CleanroomException as exc:
        return {"filename": filename, "registered": False, "code": exc.code}
    try:
        asset = registry.store_bytes(
            context, payload, filename, media_type,
            task_id=task_id, generation=generation,
        )
        registered = asset_hub_bridge.register_output_to_asset_hub(
            asset, context=context, generation=generation
        )
        if registered.get("error"):
            return {**asset, "registered": False, "code": registered["error"]}
    except CleanroomException as exc:
        return {"filename": filename, "registered": False, "code": exc.code}
    except OSError:
        return {"filename": filename, "registered": False, "code": "OUTPUT_REGISTRATION_FAILED"}
    return _finalize_registered_output(
        context, filename=filename, output_key=output_key, asset=asset,
        payload_len=len(payload), task_id=task_id, executor=executor,
        transfer_service=transfer_service, transfer_receipt_id=transfer_receipt_id,
        owner_id=owner_id,
    )


async def _collect_task_outputs(
    context: AuthContext, task_id: str, outputs: list[dict[str, Any]], *, task=None
) -> list[dict[str, Any]]:
    """把 ComfyUI 输出文件落到运行时数据根并登记为素材。"""
    if len(outputs) > 32:
        return [{"registered": False, "code": "OUTPUT_COUNT_EXCEEDED"}]
    transfer_receipt_id, transfer_service, owner_id, existing_outputs = (
        _transfer_context(context, task)
    )
    generation = _task_generation(task)
    collected: list[dict[str, Any]] = []
    for item in outputs:
        entry = await _collect_one_local_output(
            context,
            item,
            task_id=task_id,
            task=task,
            generation=generation,
            existing_outputs=existing_outputs,
            transfer_service=transfer_service,
            transfer_receipt_id=transfer_receipt_id,
            owner_id=owner_id,
        )
        if entry is not None:
            collected.append(entry)
    return collected


async def _download_rh_output_item(
    url: str, filename: str, allowed_hosts: frozenset[str]
) -> tuple[bytes, str] | dict[str, Any]:
    parts = None
    try:
        if not allowed_hosts:
            raise CleanroomException(
                400, "OUTPUT_HOSTS_NOT_CONFIGURED", "未配置产物主机白名单"
            )
        parts = urlsplit(url)
        if not _output_url_allowed(parts, allowed_hosts):
            raise CleanroomException(400, "OUTPUT_URL_NOT_ALLOWED", "输出来源未获准")
        return await _download_pinned_output(url, allowed_hosts)
    except CleanroomException as exc:
        failed: dict[str, Any] = {
            "filename": filename,
            "registered": False,
            "code": exc.code,
        }
        hostname = parts.hostname if parts is not None else None
        if (
            exc.code in {"OUTPUT_URL_NOT_ALLOWED", "OUTPUT_HOSTS_NOT_CONFIGURED"}
            and isinstance(hostname, str)
            and hostname
        ):
            failed["host"] = hostname
        return failed
    except Exception:
        return {"filename": filename, "registered": False, "code": "DOWNLOAD_ERROR"}


async def _collect_one_rh_output(
    context: AuthContext,
    item: Any,
    *,
    index: int,
    task_id: str,
    platform: str,
    task: dict[str, Any] | None,
    allowed_hosts: frozenset[str],
    generation: dict[str, Any] | None,
    existing_outputs: dict[str, dict[str, Any]],
    transfer_service: Any,
    transfer_receipt_id: str | None,
    owner_id: str | None,
) -> dict[str, Any]:
    if not isinstance(item, dict):
        return {"registered": False, "code": "INVALID_OUTPUT_DESCRIPTOR"}
    url = str(item.get("fileUrl") or item.get("url") or "")
    filename = str(item.get("fileName") or item.get("filename") or "")
    if not url:
        return {"registered": False, "code": "INVALID_OUTPUT_DESCRIPTOR"}
    if not filename:
        filename = (
            url.split("?")[0].rsplit("/", 1)[-1] or f"rh_output_{index + 1}.png"
        )
    output_key = _output_key(
        {"target": "rh_cloud", "url": url, "filename": filename}
    )
    executor = str((task or {}).get("target") or platform)
    prior = _collect_prior_output(
        context,
        filename=filename,
        output_key=output_key,
        task_id=task_id,
        executor=executor,
        prior_output=existing_outputs.get(output_key),
        transfer_service=transfer_service,
        transfer_receipt_id=transfer_receipt_id,
        owner_id=owner_id,
    )
    if prior is not None:
        return prior
    downloaded = await _download_rh_output_item(url, filename, allowed_hosts)
    if isinstance(downloaded, dict):
        return downloaded
    content, media_type = downloaded
    try:
        asset = registry.store_bytes(
            context,
            content,
            filename,
            media_type,
            task_id=task_id,
            generation=generation,
        )
        registered = asset_hub_bridge.register_output_to_asset_hub(
            asset, context=context, generation=generation
        )
        if registered.get("error"):
            return {**asset, "registered": False, "code": registered["error"]}
    except Exception:
        return {
            "filename": filename,
            "registered": False,
            "code": "OUTPUT_REGISTRATION_FAILED",
        }
    return _finalize_registered_output(
        context,
        filename=filename,
        output_key=output_key,
        asset=asset,
        payload_len=len(content),
        task_id=task_id,
        executor=executor,
        transfer_service=transfer_service,
        transfer_receipt_id=transfer_receipt_id,
        owner_id=owner_id,
    )


async def _collect_rh_task_outputs(
    context: AuthContext,
    task_id: str,
    outputs: list[dict[str, Any]],
    *,
    platform: str = "rh_cloud",
    task: dict[str, Any] | None = None,
) -> list[dict[str, Any]]:
    """把 RunningHub 云端输出文件下载落到运行时数据根并登记为素材。"""
    if len(outputs) > 32:
        return [{"registered": False, "code": "OUTPUT_COUNT_EXCEEDED"}]
    generation = _task_generation(task)
    allowed_hosts = _output_allowed_hosts(platform)
    transfer_receipt_id, transfer_service, owner_id, existing_outputs = (
        _transfer_context(context, task)
    )
    collected: list[dict[str, Any]] = []
    for item in outputs:
        collected.append(
            await _collect_one_rh_output(
                context,
                item,
                index=len(collected),
                task_id=task_id,
                platform=platform,
                task=task,
                allowed_hosts=allowed_hosts,
                generation=generation,
                existing_outputs=existing_outputs,
                transfer_service=transfer_service,
                transfer_receipt_id=transfer_receipt_id,
                owner_id=owner_id,
            )
        )
    return collected
