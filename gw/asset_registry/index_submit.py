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

"""索引任务提交、幂等去重、首次资源目录注册协同与执行派发。"""

from __future__ import annotations

import re
from pathlib import Path
from typing import Any

from gw.asset_registry.index_operations import _apply_existing_source_match
from gw.asset_registry.index_roots import (
    _resolve_submit_scopes,
    _restore_matching_removed_root,
    _root_configuration_fingerprint,
    _roots,
)
from gw.asset_registry.index_state_store import (
    CONTENT_LABEL_MAX_ASSETS,
    CONTENT_LABEL_MAX_ROOTS,
    CONTENT_LABEL_MIN_INTERVAL_MAX_MS,
    MAX_ACTIVE,
    MAX_FILES,
    MAX_JOBS,
    TERMINAL,
    _actor,
    _admission,
    _build_submit_job_record,
    _configured_content_label_interval,
    _digest,
    _error,
    _owner,
)
from gw.core import storage
from gw.core.errors import CleanroomException
from gw.workspaces.service import default_workspace_service


def _validate_registration_input(registration: dict[str, Any]) -> dict[str, Any]:
    """校验并规范化首次资源目录注册参数与后端可访问性。"""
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
    if not storage.probe_mount(normalized_path)["available"]:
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
    return {
        "source_id": source_id,
        "source_name": source_name,
        "normalized_path": normalized_path,
        "path_key": storage.directory_path_key(normalized_path),
        "authorize_root": authorize_root,
        "expected_version": expected_version,
    }


def _validate_vlm_common_fields(
    payload: dict[str, Any], *, require_str_trigger: bool
) -> tuple[str, str, str, str]:
    provider_id = payload.get("provider_id")
    model = payload.get("model")
    prompt = payload.get("prompt")
    trigger = payload.get("trigger", "manual")
    if not isinstance(provider_id, str) or not provider_id.strip() or len(provider_id) > 128:
        _error(400, "INVALID_REQUEST", "VLM 平台无效")
    if not isinstance(model, str) or not model.strip() or len(model) > 256:
        _error(400, "INVALID_REQUEST", "VLM 模型无效")
    if not isinstance(prompt, str) or len(prompt) > 4000:
        _error(400, "INVALID_REQUEST", "VLM 提示词长度无效")
    if (require_str_trigger and not isinstance(trigger, str)) or trigger not in {"manual", "auto"}:
        _error(400, "INVALID_REQUEST", "VLM 任务触发来源无效")
    return provider_id.strip(), model.strip(), prompt, trigger


def _apply_ai_submit_payload(
    kind: str,
    payload: dict[str, Any],
    selected: Any,
    root_ids: list[str],
    request: dict[str, Any],
) -> None:
    """按任务类型校验并写入 AI 离线任务参数（ASR/视频描述/内容标签）。"""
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
        return
    if kind == "video_descriptions":
        asset_ids = payload.get("asset_ids", [])
        if (
            not isinstance(asset_ids, list)
            or len(asset_ids) > MAX_FILES
            or any(not isinstance(value, str) or not value.strip() for value in asset_ids)
        ):
            _error(400, "INVALID_REQUEST", "VLM 资产范围无效")
        provider_id, model, prompt, trigger = _validate_vlm_common_fields(
            payload, require_str_trigger=False
        )
        request.update(
            asset_ids=list(dict.fromkeys(value.strip() for value in asset_ids)),
            provider_id=provider_id,
            model=model,
            prompt=prompt,
            trigger=trigger,
        )
        return
    if kind == "content_labels":
        if selected is None:
            _error(400, "INDEX_ROOT_INVALID", "内容标签任务必须显式指定来源根")
        asset_ids = payload.get("asset_ids")
        if asset_ids is None:
            asset_ids = []
        if (
            not isinstance(asset_ids, list)
            or len(asset_ids) > CONTENT_LABEL_MAX_ASSETS
            or any(not isinstance(value, str) or not value.strip() for value in asset_ids)
        ):
            _error(400, "INVALID_REQUEST", "内容标签资产范围无效")
        provider_id, model, prompt, trigger = _validate_vlm_common_fields(
            payload, require_str_trigger=True
        )
        min_interval_ms = payload.get("min_interval_ms")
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
            provider_id=provider_id,
            model=model,
            prompt=prompt,
            trigger=trigger,
            min_interval_ms=min_interval_ms,
        )


def _make_registration_op_record(
    op_id: str,
    sequence: int,
    owner: str,
    source_id: str,
    source_name: str,
    normalized_path: str,
    root_path: str,
    path_key: str,
    root_id: str,
    created_root: bool,
    created_source: bool,
) -> dict[str, Any]:
    return {
        "operation_id": op_id,
        "job_id": f"job_index_{int(sequence) + 1:08d}",
        "attempt": 1,
        "owner": owner,
        "source_id": source_id,
        "source_name": source_name,
        "path": normalized_path,
        "root_path": root_path,
        "path_key": path_key,
        "root_id": root_id,
        "created_root": created_root,
        "created_source": created_source,
        "phase": "prepared",
    }


def _check_queue_capacity(raw: dict[str, Any]) -> None:
    if (
        len(raw["jobs"]) >= MAX_JOBS
        or sum(j["status"] not in TERMINAL for j in raw["jobs"].values()) >= MAX_ACTIVE
    ):
        _error(429, "INDEX_QUEUE_FULL", "索引任务容量已满")


class _IndexSubmitMixin:
    """索引任务提交、首次资源目录注册协同与执行派发混入。"""

    def _create_allowed_root_for_registration(
        self,
        op_id: str,
        operation: dict[str, Any],
        normalized_path: str,
        allowed_roots_service: Any,
        allowed_root_req_cls: Any,
    ) -> tuple[Path, str]:
        self.store.mutate(
            lambda state: state.setdefault("registration_ops", {}).__setitem__(
                op_id, operation
            )
        )
        try:
            root_snapshot = allowed_roots_service.get_snapshot()
            allowed_roots_service.add_root(
                allowed_root_req_cls(
                    path=normalized_path, expected_version=root_snapshot.revision
                ),
                registration_operation_id=op_id,
            )
            return storage.resolve_asset_registration_root(normalized_path)
        except Exception:
            self._settle_resource_folder_registration(op_id)
            raise

    def _ensure_registration_allowed_root(
        self,
        reg: dict[str, Any],
        actor: dict[str, Any],
        owner: str,
        op_id: str,
        current: dict[str, Any],
        settings_snapshot: Any,
        existing_source: dict[str, Any] | None,
        settings_service: Any,
        allowed_roots_service: Any,
        allowed_root_req_cls: Any,
    ) -> dict[str, Any]:
        """解析或创建资源目录对应的允许根，并写入 prepared 登记操作记录。"""
        source_id, source_name = reg["source_id"], reg["source_name"]
        normalized_path, path_key = reg["normalized_path"], reg["path_key"]
        expected_version = reg["expected_version"]
        created_root = False
        operation = None
        try:
            root, prefix = storage.resolve_asset_registration_root(normalized_path)
        except CleanroomException as exc:
            if (
                exc.code not in {"PATH_OUTSIDE_ALLOWED_ROOTS", "LOCAL_FILE_ACCESS_NOT_ADMITTED"}
                or not reg["authorize_root"]
            ):
                raise
            if str(actor.get("role") or "").lower() != "admin":
                _error(403, "FORBIDDEN", "仅管理员可授权新的资源文件夹根")
            if existing_source is None and expected_version != settings_snapshot.revision:
                _error(409, "VERSION_CONFLICT", "存储设置版本已改变，请重试")
            if _restore_matching_removed_root(normalized_path):
                root, prefix = storage.resolve_asset_registration_root(normalized_path)
                settings_snapshot = settings_service.get_snapshot()
                existing_source, normalized_path, path_key, source_id, source_name = (
                    _apply_existing_source_match(
                        settings_snapshot, normalized_path, path_key, source_id, source_name
                    )
                )
                if existing_source is None:
                    expected_version = settings_snapshot.revision
            else:
                created_root = True
                operation = _make_registration_op_record(
                    op_id, current["sequence"], owner, source_id, source_name,
                    normalized_path, normalized_path, path_key,
                    storage.root_identity_id(Path(normalized_path)),
                    True, existing_source is None,
                )
                root, prefix = self._create_allowed_root_for_registration(
                    op_id, operation, normalized_path, allowed_roots_service, allowed_root_req_cls
                )
        if operation is None:
            operation = _make_registration_op_record(
                op_id, current["sequence"], owner, source_id, source_name,
                normalized_path, str(root), path_key,
                storage.root_identity_id(root), created_root, existing_source is None,
            )
            self.store.mutate(
                lambda state: state.setdefault("registration_ops", {}).__setitem__(op_id, operation)
            )
        return {
            "root": root,
            "prefix": prefix,
            "source_id": source_id,
            "source_name": source_name,
            "expected_version": expected_version,
            "settings_snapshot": settings_snapshot,
            "existing_source": existing_source,
            "operation": operation,
        }

    def _find_reusable_registration_job(
        self, current: dict[str, Any], owner: str, key_digest: str, path_key: str
    ) -> dict[str, Any] | None:
        previous_id = current["keys"].get(key_digest)
        if previous_id:
            previous = current["jobs"].get(previous_id)
            previous_reg = (previous or {}).get("_resource_folder_registration") or {}
            if not previous or previous_reg.get("path_key") != path_key:
                _error(409, "INDEX_IDEMPOTENCY_CONFLICT", "幂等键已用于不同索引请求")
            return self._accepted(self._committed_truth(previous))
        for active in current["jobs"].values():
            active_reg = active.get("_resource_folder_registration") or {}
            if (
                active.get("_owner") == owner
                and active.get("status") not in TERMINAL
                and active_reg.get("path_key") == path_key
            ):
                current["keys"][key_digest] = active["job_id"]
                self.store.write(current)
                accepted = self._accepted(active)
                accepted["registered_root"] = {
                    "id": active_reg.get("source_id"),
                    "name": active_reg.get("source_name"),
                }
                return accepted
        return None

    def _persist_registered_source(
        self, resolved: dict[str, Any], op_id: str, settings_service: Any
    ) -> str:
        root = resolved["root"]
        prefix = resolved["prefix"]
        source_id = resolved["source_id"]
        source_name = resolved["source_name"]
        registered_path = str(root.joinpath(*prefix.split("/"))) if prefix else str(root)
        if resolved["existing_source"] is None:
            if resolved["expected_version"] != resolved["settings_snapshot"].revision:
                self._settle_resource_folder_registration(op_id)
                _error(409, "VERSION_CONFLICT", "存储设置版本已改变，请重试")
            try:
                updated_settings = settings_service.register_resource_folder_entry(
                    {
                        "id": source_id,
                        "kind": source_id,
                        "name": source_name,
                        "path": registered_path,
                    },
                    source_name,
                    resolved["expected_version"],
                    op_id,
                )
                registered_path = str(
                    next(
                        (
                            item.get("path")
                            for item in updated_settings.local_libraries
                            if str(item.get("id")) == source_id
                        ),
                        registered_path,
                    )
                )
            except Exception:
                self._settle_resource_folder_registration(op_id)
                raise
        return registered_path

    def _submit_with_registration(self, kind, payload, auth, key, actor, registration):
        """首次登记资源目录并提交首个索引任务，失败时按归属安全回滚。"""
        from gw.settings.models import StorageAllowedRootRequest
        from gw.settings.service import (
            default_storage_allowed_roots_service,
            default_storage_settings_service,
        )

        reg = _validate_registration_input(registration)
        owner = _owner(actor)
        key_digest = _digest([owner, key])
        op_id = _digest(["resource-folder-registration", owner, key])
        with self.condition:
            current = self.store.read()
            reused = self._find_reusable_registration_job(
                current, owner, key_digest, reg["path_key"]
            )
            if reused is not None:
                return reused
            _check_queue_capacity(current)
            settings_snapshot = default_storage_settings_service.get_snapshot()
            existing_source, reg["normalized_path"], reg["path_key"], reg["source_id"], reg["source_name"] = (
                _apply_existing_source_match(
                    settings_snapshot, reg["normalized_path"], reg["path_key"],
                    reg["source_id"], reg["source_name"],
                )
            )
            resolved = self._ensure_registration_allowed_root(
                reg, actor, owner, op_id, current, settings_snapshot, existing_source,
                default_storage_settings_service, default_storage_allowed_roots_service,
                StorageAllowedRootRequest,
            )
            registered_path = self._persist_registered_source(
                resolved, op_id, default_storage_settings_service
            )
            root, source_id, source_name = resolved["root"], resolved["source_id"], resolved["source_name"]
            operation = resolved["operation"]
            path_key = storage.directory_path_key(registered_path)
            root_id = storage.root_identity_id(root)
            operation.update(
                path=registered_path, root_path=str(root), path_key=path_key, root_id=root_id,
                source_id=source_id, source_name=source_name,
                created_source=resolved["existing_source"] is None, phase="registered",
            )
            self.store.mutate(
                lambda state: state.setdefault("registration_ops", {}).__setitem__(op_id, operation)
            )
            job_payload = {k: v for k, v in payload.items() if k != "register_root"}
            job_payload["roots"] = [source_id]
            context = {
                "operation_id": op_id, "owner": owner, "source_id": source_id,
                "source_name": source_name, "path": registered_path, "root_path": str(root),
                "path_key": path_key, "root_id": root_id,
                "created_source": resolved["existing_source"] is None,
                "created_root": bool(operation.get("created_root")),
                "authorize_root": reg["authorize_root"],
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
            accepted["registered_root"] = {"id": source_id, "name": source_name}
            return accepted

    def _find_reusable_submit_job(
        self,
        raw: dict[str, Any],
        kind: str,
        actor: dict[str, Any],
        key_digest: str,
        request_digest: str,
        registration_context: dict[str, Any] | None,
    ) -> dict[str, Any] | None:
        previous = raw["keys"].get(key_digest)
        if previous:
            job = self._committed_truth(raw["jobs"][previous])
            if job["_request_digest"] != request_digest:
                _error(409, "INDEX_IDEMPOTENCY_CONFLICT", "幂等键已用于不同索引请求")
            return self._accepted(job)
        if kind == "reindex" and registration_context is None:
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
        return None

    def submit(
        self, kind, payload, auth, key, *, registration=None, _registration_context=None
    ):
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
        execution_context = default_workspace_service.build_execution_context()
        if registration is not None:
            return self._submit_with_registration(
                kind, payload, auth, key, actor, registration
            )

        _canonical, aliases = _roots()
        selected = payload.get("roots")
        scopes, root_ids = _resolve_submit_scopes(aliases, selected)
        max_files = payload.get("max_files", MAX_FILES)
        if type(max_files) is not int or not 1 <= max_files <= MAX_FILES:
            _error(400, "INDEX_LIMIT_INVALID", "扫描文件数上限无效")
        hash_files = payload.get("hash_files", False)
        if not isinstance(hash_files, bool):
            _error(400, "INDEX_HASH_INVALID", "hash_files必须为布尔值")
        request: dict[str, Any] = {
            "kind": kind,
            "roots": root_ids,
            "scopes": scopes,
            "legacy_identity_scan_complete": selected is None,
            "max_files": max_files,
            "hash_files": hash_files,
        }
        _apply_ai_submit_payload(kind, payload, selected, root_ids, request)
        fingerprint = _root_configuration_fingerprint(aliases)
        request_digest = _digest([request, fingerprint])
        key_digest = _digest([_owner(actor), key])
        with self.condition:
            raw = self.store.read()
            reused = self._find_reusable_submit_job(
                raw, kind, actor, key_digest, request_digest, _registration_context
            )
            if reused is not None:
                return reused
            _check_queue_capacity(raw)
            raw["sequence"] += 1
            job_id = f"job_index_{raw['sequence']:08d}"
            job = _build_submit_job_record(
                job_id,
                kind,
                actor,
                fingerprint,
                request,
                request_digest,
                execution_context,
            )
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
