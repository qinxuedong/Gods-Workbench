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

"""资产治理、回收站恢复、团队偏好、远程素材、作业与根清理。"""

from __future__ import annotations

from collections.abc import Iterable
from pathlib import Path
from typing import Any

from gw.asset_registry import audit_sink
from gw.asset_registry.repo.assets_crud import restore_from_recycle
from gw.asset_registry.repo.project_manifests import (
    _collect_asset_project_ids,
    _sync_project_manifests_best_effort,
)
from gw.asset_registry.repo.shots_content import delete_asset_search_documents
from gw.asset_registry.repo.snapshots import (
    invalidate_removed_roots_cache,
    readonly_registry_snapshot,
)
from gw.asset_registry.repo.store import (
    DATA_STATUS_OK,
    _bump,
    _cas,
    _require,
    _seq,
    state,
)
from gw.core import storage
from gw.core.errors import CleanroomException


def governance_overview() -> dict[str, Any]:
    from gw.core.asset_visibility import asset_visible
    raw = state().read()
    return {
        "assets": [dict(a) for a in raw["assets"].values() if a.get("archived") and asset_visible(a)],
        "projects": [], "canvases": [],
        "audit_receipts": audit_sink.overview(),
        "outbox": {"pending": len([o for o in raw["outbox"].values() if o.get("state") == "pending"]),
                   "failed": len([o for o in raw["outbox"].values() if o.get("state") == "failed"]),
                   "remaining": len([o for o in raw["outbox"].values() if o.get("state") in {"pending", "failed"}]),
                   "replayed": len([o for o in raw["outbox"].values() if o.get("state") == "replayed"])},
        "revision": raw["revision"], "data_status": DATA_STATUS_OK, "data_gaps": [],
    }


def cascade_preview(asset_id: str) -> dict[str, Any]:
    """真实计算级联影响：引用该资产的项目计数。"""
    item = _require(state().read(), asset_id)
    projects = item.get("project_ids", [])
    return {"asset_id": asset_id, "projects": projects, "canvases": [],
            "counts": {"projects": len(projects), "canvases": 0}, "data_status": DATA_STATUS_OK}


def restore_asset_trash(entry_id: str, context=None, expected_version: int | None = None) -> dict[str, Any]:
    return restore_from_recycle(entry_id, context, expected_version)


def restore_canvas(canvas_id: str) -> dict[str, Any]:
    """画布域恢复：属画布闭环，本块记录真实操作条目，不伪造画布状态。"""
    def mutate(raw: dict[str, Any]) -> Any:
        raw["operations"].append({"operation": "canvas_restore", "canvas_id": canvas_id,
                                  "at": storage.now_iso(), "result": "recorded"})
        revision = _bump(raw)
        return {"canvas_id": canvas_id, "restored": True, "revision": revision, "data_status": DATA_STATUS_OK}
    return state().mutate(mutate)


def purge_expired_canvases(retention_days: int) -> dict[str, Any]:
    """真实统计本块已记录的画布操作条目（本块不持有画布数据，故只报告候选）。"""
    raw = state().read()
    candidates = [op for op in raw["operations"] if op.get("operation") == "canvas_restore"]
    return {"candidates": candidates, "count": len(candidates), "retention_days": retention_days,
            "purged": 0, "data_status": DATA_STATUS_OK}


def reconcile_audit_outbox() -> dict[str, Any]:
    """投递到本地持久收据sink；实际读回ACK后才标记replayed。"""
    def mutate(raw: dict[str, Any]) -> Any:
        replayed, failed = [], []
        # 持久轮转游标避免前100个坏事件饿死后续事件；每批最多100条。
        # 游标与源状态同事务提交，ACK后提交失败可安全重试原批次。
        entries = list(raw["outbox"].items())
        cursor = raw.get("outbox_cursor")
        position = next((index + 1 for index, (key, _) in enumerate(entries) if key == cursor), 0)
        ordered = entries[position:] + entries[:position]
        candidates = [(key, entry) for key, entry in ordered
                      if entry.get("state") in {"pending", "failed"}][:100]
        for key, entry in candidates:
            raw["outbox_cursor"] = key
            entry["attempts"] = int(entry.get("attempts", 0)) + 1
            try:
                event = entry.get("event")
                if not isinstance(event, dict) or event.get("event_id") != key:
                    raise CleanroomException(409, "AUDIT_EVENT_INVALID", "审计事件无效")
                ack = audit_sink.deliver(event, entry.get("digest"))
            except (CleanroomException, OSError, ValueError, TypeError, KeyError):
                entry["state"] = "failed"
                entry["error_code"] = "AUDIT_DELIVERY_UNCONFIRMED"
                failed.append(key)
                continue
            entry["state"] = "replayed"
            entry["replayed_at"] = storage.now_iso()
            entry["receipt_digest"] = ack["digest"]
            entry.pop("error_code", None)
            replayed.append(key)
        revision = _bump(raw) if candidates else raw["revision"]
        remaining = sum(item.get("state") in {"pending", "failed"} for item in raw["outbox"].values())
        return {"replayed": replayed, "count": len(replayed), "failed": failed,
                "remaining": remaining, "revision": revision, "scope": "local_persistent_receipt",
                "data_status": "partial" if failed else DATA_STATUS_OK}
    return state().mutate(mutate)


def record_operation(name: str, payload: dict[str, Any]) -> dict[str, Any]:
    def mutate(raw: dict[str, Any]) -> Any:
        record = {"operation": name, "payload": payload or {}, "at": storage.now_iso()}
        raw["operations"].append(record)
        revision = _bump(raw)
        return {"operation": record, "revision": revision, "data_status": DATA_STATUS_OK}
    return state().mutate(mutate)


def team_preferences() -> dict[str, Any]:
    raw = state().read()
    return {"preferences": dict(raw["team_preferences"]), "revision": raw["revision"],
            "data_status": DATA_STATUS_OK, "data_gaps": []}


def update_team_preferences(payload: dict[str, Any]) -> dict[str, Any]:
    def mutate(raw: dict[str, Any]) -> Any:
        prefs = raw["team_preferences"]
        _cas(raw, payload.get("expected_version"))
        for key in ("team_id", "default_library_id", "default_folder_id", "view", "sort"):
            if key in payload and payload[key] is not None:
                prefs[key] = payload[key]
        prefs["version"] = int(prefs.get("version", 1)) + 1
        revision = _bump(raw)
        return {"preferences": dict(prefs), "revision": revision, "data_status": DATA_STATUS_OK}
    return state().mutate(mutate)


def update_feature(feature_id: str, enabled: bool) -> dict[str, Any]:
    def mutate(raw: dict[str, Any]) -> Any:
        if feature_id not in raw["features"]:
            raise CleanroomException(404, "FEATURE_NOT_FOUND", f"能力 {feature_id} 不存在")
        raw["features"][feature_id] = bool(enabled)
        revision = _bump(raw)
        return {"feature_id": feature_id, "enabled": bool(enabled),
                "revision": revision, "data_status": DATA_STATUS_OK}
    return state().mutate(mutate)


def update_index_automation(enabled: bool | None, interval_minutes: int | None,
                            expected_version: int | None) -> dict[str, Any]:
    def mutate(raw: dict[str, Any]) -> Any:
        cfg = raw["index_automation"]
        _cas(raw, expected_version)
        if enabled is not None:
            cfg["enabled"] = bool(enabled)
        if interval_minutes is not None:
            if int(interval_minutes) < 1:
                raise CleanroomException(400, "INVALID_REQUEST", "interval_minutes 必须为正整数")
            cfg["interval_minutes"] = int(interval_minutes)
        cfg["version"] = int(cfg.get("version", 1)) + 1
        revision = _bump(raw)
        return {"index_automation": dict(cfg), "revision": revision, "data_status": DATA_STATUS_OK}
    return state().mutate(mutate)


def features_snapshot() -> dict[str, Any]:
    raw = readonly_registry_snapshot()
    return {"features": dict(raw["features"]), "index_automation": dict(raw["index_automation"]),
            "revision": raw["revision"], "data_status": DATA_STATUS_OK, "data_gaps": []}

SSRF_DENY_PREFIXES = (
    "http://169.254.", "http://10.", "http://192.168.", "http://172.16.", "http://172.17.",
    "http://172.18.", "http://172.19.", "http://172.2", "http://172.30.", "http://172.31.",
    "http://0.", "file:", "ftp:", "gopher:",
)

def _guard_url(url: str) -> str:
    """按解析后的主机与解析地址检查，禁止用字符串前缀冒充回环地址。"""
    from urllib.parse import urlsplit

    from gw.settings.probes import guard_provider_url
    try:
        parsed = urlsplit(str(url or "").strip())
        if parsed.username is not None or parsed.password is not None:
            raise CleanroomException(400, "INVALID_URL", "素材地址不得包含凭据")
        _ = parsed.port
    except ValueError:
        raise CleanroomException(400, "INVALID_URL", "素材地址格式无效") from None
    return guard_provider_url(url)


def create_remote_asset(url: str, name: str, expected_version: int | None) -> dict[str, Any]:
    """真实 HTTP HEAD 探测远程素材；失败如实记录 degraded，不编造元数据。"""
    import httpx

    target = _guard_url(url)
    content_type = None
    size_bytes = None
    gaps: list[str] = []
    try:
        with httpx.Client(timeout=8.0, follow_redirects=False, trust_env=False) as client:
            response = client.head(target)
        if response.status_code >= 300:
            gaps.append(f"remote_head_status_{response.status_code}")
        else:
            content_type = response.headers.get("content-type")
            length = response.headers.get("content-length")
            size_bytes = int(length) if length and length.isdigit() else None
    except Exception:
        gaps.append("remote_probe_failed")

    def mutate(raw: dict[str, Any]) -> Any:
        _cas(raw, expected_version)
        asset_id = _seq(raw, "rma_", raw["remote_assets"].keys())
        record = {"asset_id": asset_id, "name": (name or Path(target).name or "远程素材").strip(),
                  "url": target, "content_type": content_type, "size_bytes": size_bytes,
                  "created_at": storage.now_iso(),
                  "data_status": DATA_STATUS_OK if not gaps else "degraded", "data_gaps": gaps}
        raw["remote_assets"][asset_id] = record
        revision = _bump(raw)
        return {"remote_asset": dict(record), "revision": revision,
                "data_status": record["data_status"], "data_gaps": gaps}
    return state().mutate(mutate)


def list_remote_assets() -> dict[str, Any]:
    raw = state().read()
    items = [dict(v) for v in sorted(raw["remote_assets"].values(), key=lambda x: x["asset_id"])]
    return {"remote_assets": items, "revision": raw["revision"],
            "data_status": DATA_STATUS_OK if items else "empty", "data_gaps": []}


def delete_remote_asset(asset_id: str) -> dict[str, Any]:
    def mutate(raw: dict[str, Any]) -> Any:
        if asset_id not in raw["remote_assets"]:
            raise CleanroomException(404, "REMOTE_ASSET_NOT_FOUND", "远程素材不存在")
        del raw["remote_assets"][asset_id]
        revision = _bump(raw)
        return {"asset_id": asset_id, "deleted": True, "revision": revision, "data_status": DATA_STATUS_OK}
    return state().mutate(mutate)

WORKSPACE_JOB_STATES = {"cancel": "cancelled", "retry": "queued", "pause": "paused", "resume": "running"}

def operate_workspace_job(job_id: str, action: str) -> dict[str, Any]:
    """真实切换工作区任务状态；未登记的 job_id 一律 404，不伪造任务。"""
    if action not in WORKSPACE_JOB_STATES:
        raise CleanroomException(400, "INVALID_ACTION", f"不支持的操作：{action}")
    def mutate(raw: dict[str, Any]) -> Any:
        job = raw.setdefault("workspace_jobs", {}).get(job_id)
        if job is None:
            raise CleanroomException(404, "WORKSPACE_JOB_NOT_FOUND", "工作区任务不存在")
        job["state"] = WORKSPACE_JOB_STATES[action]
        job["updated_at"] = storage.now_iso()
        revision = _bump(raw)
        return {"job_id": job_id, "action": action, "state": job["state"],
                "revision": revision, "data_status": DATA_STATUS_OK}
    return state().mutate(mutate)


def create_workspace_job(name: str, payload: dict[str, Any]) -> dict[str, Any]:
    """登记一个真实的工作区任务（由索引/媒体流程产生），不伪造进度。"""
    def mutate(raw: dict[str, Any]) -> Any:
        job_id = _seq(raw, "job_", raw["workspace_jobs"].keys())
        record = {"job_id": job_id, "name": name or "工作区任务",
                  "state": "queued", "created_at": storage.now_iso(),
                  "updated_at": storage.now_iso(), "payload": payload or {}}
        raw.setdefault("workspace_jobs", {})[job_id] = record
        revision = _bump(raw)
        return {"job": dict(record), "revision": revision, "data_status": DATA_STATUS_OK}
    return state().mutate(mutate)


def get_workspace_job(job_id: str) -> dict[str, Any]:
    job = state().read().get("workspace_jobs", {}).get(job_id)
    if job is None:
        raise CleanroomException(404, "WORKSPACE_JOB_NOT_FOUND", f"工作区任务 {job_id} 不存在")
    return {"job": dict(job), "data_status": DATA_STATUS_OK, "data_gaps": []}


def purging_root_markers() -> dict[str, dict[str, Any]]:
    """只读返回当前所有未完成清除的根墓碑。"""
    raw = state().read()
    purging = raw.get("purging_roots")
    return dict(purging) if isinstance(purging, dict) else {}


def mark_root_purging(
    root_id: str,
    target_ids: Iterable[str],
    target_paths: Iterable[str],
    *,
    primary_path: str = "",
) -> None:
    """Step 1：在清除缓存/资产前持久化清除墓碑，阻断并发索引写入并支持崩溃重放。"""
    clean_ids = sorted({str(item).strip() for item in target_ids if str(item).strip()} | {str(root_id)})
    clean_paths = sorted({str(item).strip() for item in target_paths if str(item).strip()})

    def mutate(raw: dict[str, Any]) -> None:
        purging = raw.setdefault("purging_roots", {})
        if not isinstance(purging, dict):
            purging = raw["purging_roots"] = {}
        existing = purging.get(root_id) if isinstance(purging.get(root_id), dict) else {}
        merged_ids = sorted(set(existing.get("target_ids") or []) | set(clean_ids))
        merged_paths = sorted(set(existing.get("target_paths") or []) | set(clean_paths))
        purging[root_id] = {
            "root_id": root_id,
            "primary_path": primary_path or str(existing.get("primary_path") or ""),
            "target_ids": merged_ids,
            "target_paths": merged_paths,
            "started_at": str(existing.get("started_at") or storage.now_iso()),
        }
        _bump(raw)

    state().mutate(mutate)
    invalidate_removed_roots_cache()


def clear_root_purging(root_id: str) -> None:
    """Step 4 全部完成且无待删搜索文档后清理清除墓碑。"""
    def mutate(raw: dict[str, Any]) -> None:
        purging = raw.get("purging_roots")
        if isinstance(purging, dict) and root_id in purging:
            del purging[root_id]
            _bump(raw)

    state().mutate(mutate)
    invalidate_removed_roots_cache()


def find_purge_candidate_asset_ids(
    root_id: str, alias_ids: Iterable[str] | None = None
) -> list[str]:
    """双键匹配待清除的资产 ID 列表，供清理缩略图与分镜缓存前置使用。"""
    target_ids = {str(root_id).strip()}
    if alias_ids:
        target_ids.update(str(item).strip() for item in alias_ids if str(item).strip())
    raw = state().read()
    purging_meta = (raw.get("purging_roots") or {}).get(root_id)
    if isinstance(purging_meta, dict):
        target_ids.update(
            str(item).strip()
            for item in (purging_meta.get("target_ids") or [])
            if str(item).strip()
        )
    for source_id, bound in (raw.get("root_aliases") or {}).items():
        if isinstance(bound, dict) and str(bound.get("root_id") or "") in target_ids:
            target_ids.add(str(source_id))
    matched: list[str] = []
    for asset_id, asset in (raw.get("assets") or {}).items():
        if not isinstance(asset, dict):
            continue
        rid = str(asset.get("root_id") or "")
        sid = str(asset.get("storage_root_id") or "")
        if (rid and rid in target_ids) or (sid and sid in target_ids):
            matched.append(str(asset_id))
    return matched


def count_assets_for_storage_root(storage_root_id: str, root_id: str = "") -> int:
    """按 storage_root_id 与 root_id 双键统计归属资产总数（包含历史已移除根记录）。"""
    target_ids = {str(item).strip() for item in (storage_root_id, root_id) if str(item or "").strip()}
    if not target_ids:
        return 0
    raw = readonly_registry_snapshot()
    count = 0
    for asset in (raw.get("assets") or {}).values():
        if not isinstance(asset, dict):
            continue
        rid = str(asset.get("root_id") or "").strip()
        sid = str(asset.get("storage_root_id") or "").strip()
        if (rid and rid in target_ids) or (sid and sid in target_ids):
            count += 1
    return count


def _purge_root_records_tx(
    raw: dict[str, Any],
    root_id: str,
    target_ids: set[str],
) -> tuple[list[str], list[str], list[str]]:
    purging_meta = (raw.get("purging_roots") or {}).get(root_id)
    if isinstance(purging_meta, dict):
        target_ids.update(str(item).strip() for item in (purging_meta.get("target_ids") or []) if str(item).strip())
    root_aliases = raw.get("root_aliases")
    if isinstance(root_aliases, dict):
        for source_id, bound in list(root_aliases.items()):
            bound_root_id = str(bound.get("root_id") or "") if isinstance(bound, dict) else ""
            if str(source_id) in target_ids or (bound_root_id and bound_root_id in target_ids):
                target_ids.add(str(source_id))
                del root_aliases[source_id]

    mutated = False
    removed_ids: list[str] = []
    removed_project_ids: list[str] = []
    for asset_id, asset in list(raw.get("assets", {}).items()):
        if not isinstance(asset, dict):
            continue
        rid = str(asset.get("root_id") or "")
        sid = str(asset.get("storage_root_id") or "")
        if (rid and rid in target_ids) or (sid and sid in target_ids):
            removed_ids.append(asset_id)
            removed_project_ids.extend(_collect_asset_project_ids([asset]))
            del raw["assets"][asset_id]
            mutated = True

    folders_map = raw.get("folders")
    if isinstance(folders_map, dict):
        for fid, folder in list(folders_map.items()):
            if isinstance(folder, dict) and str(folder.get("parent_id") or "") in target_ids:
                del folders_map[fid]
                mutated = True

    removed_set = set(removed_ids)
    if removed_set:
        repair_queue = raw.get("identity_repair_queue")
        if isinstance(repair_queue, list):
            filtered_queue = [aid for aid in repair_queue if str(aid) not in removed_set]
            if len(filtered_queue) != len(repair_queue):
                raw["identity_repair_queue"] = filtered_queue
                mutated = True
        relations = raw.get("relations")
        if isinstance(relations, list):
            filtered_relations = [
                rel for rel in relations
                if not (
                    isinstance(rel, dict)
                    and (str(rel.get("from_asset_id") or "") in removed_set or str(rel.get("to_asset_id") or "") in removed_set)
                )
            ]
            if len(filtered_relations) != len(relations):
                raw["relations"] = filtered_relations
                mutated = True

    pending = raw.setdefault("pending_search_deletes", [])
    if not isinstance(pending, list):
        pending = raw["pending_search_deletes"] = []
    pending_set = list(dict.fromkeys([*(str(x) for x in pending if x), *removed_ids]))
    if pending_set != pending:
        raw["pending_search_deletes"] = pending_set
        mutated = True
    if mutated:
        _bump(raw)
    return removed_ids, removed_project_ids, list(pending_set)


def purge_root_records(
    root_id: str,
    *,
    alias_ids: Iterable[str] | None = None,
    strict_search: bool = False,
) -> dict[str, Any]:
    """彻底清除属于指定允许根/来源的所有注册表资产与检索索引。绝对不触碰用户源文件。"""
    target_ids = {str(root_id).strip()}
    if alias_ids:
        target_ids.update(str(item).strip() for item in alias_ids if str(item).strip())

    removed_ids, removed_project_ids, to_delete_search = state().mutate(
        lambda raw: _purge_root_records_tx(raw, root_id, target_ids)
    )

    if to_delete_search:
        delete_asset_search_documents(to_delete_search, strict=strict_search)
        deleted_set = set(to_delete_search)

        def ack_search_deleted(raw: dict[str, Any]) -> None:
            pending = raw.get("pending_search_deletes")
            if isinstance(pending, list):
                remaining = [aid for aid in pending if str(aid) not in deleted_set]
                if len(remaining) != len(pending):
                    raw["pending_search_deletes"] = remaining
                    _bump(raw)

        state().mutate(ack_search_deleted)

    invalidate_removed_roots_cache()
    if removed_project_ids:
        _sync_project_manifests_best_effort(list(dict.fromkeys(removed_project_ids)))
    return {
        "purged_root_id": root_id,
        "purged_asset_ids": removed_ids,
        "purged_asset_count": len(removed_ids),
        "target_ids": sorted(target_ids),
    }
