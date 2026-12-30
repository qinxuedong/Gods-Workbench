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

"""素材注册表文件夹、偏好设置、预设、项目实体与回收站路由。"""

from __future__ import annotations

from typing import Any

from fastapi import APIRouter, Body, Header, Query, status

from gw.asset_registry import repository as repo
from gw.asset_registry.router.common import (
    FEATURE_NAMES,
    _asset_closure_projection,
    _closure_now,
    _edit_auth,
    _governance_auth,
    _ids,
    _payload,
    _read_auth,
    _recycle_asset_subject,
    _recycle_entry_projection,
    _version,
)
from gw.asset_registry.service import (
    DATA_STATUS_OK,
)
from gw.core.errors import CleanroomException
from gw.projects_hub.service import (
    default_projects_service,
    owner_key_for_context,
    require_project_write_context,
)

router = APIRouter()


@router.get("/facets", summary="读取素材筛选维度", status_code=status.HTTP_200_OK)
def get_registry_facets(
    authorization: str | None = Header(None),
    x_user_role: str = Header("editor", alias="X-User-Role"),
):
    _read_auth(authorization, x_user_role)
    return repo.facets()


@router.post(
    "/builtin-luts/ensure",
    summary="幂等登记内置 LUT 包",
    description="QIN-553：把内置 LUT 登记为资产（重复调用不产生重复条目）。",
    status_code=status.HTTP_200_OK,
)
def ensure_builtin_lut_assets(
    reveal: bool = Query(False, description="true 时恢复显示已隐藏的内置 LUT"),
    authorization: str | None = Header(None),
    x_user_role: str = Header("editor", alias="X-User-Role"),
):
    """把内置 LUT 登记为资产（重复调用不产生重复条目）。"""
    _edit_auth(authorization, x_user_role)
    from gw.asset_registry import builtin_luts

    return builtin_luts.ensure_builtin_luts(reveal=reveal)


@router.get("/folders", summary="读取素材文件夹登记", status_code=status.HTTP_200_OK)
def get_registry_folders(
    root_id: str | None = Query(None),
    authorization: str | None = Header(None),
    x_user_role: str = Header("editor", alias="X-User-Role"),
):
    _read_auth(authorization, x_user_role)
    return repo.folders(root_id)


@router.get("/preferences/team", summary="读取团队素材偏好", status_code=status.HTTP_200_OK)
def get_team_preferences(
    authorization: str | None = Header(None),
    x_user_role: str = Header("editor", alias="X-User-Role"),
):
    _read_auth(authorization, x_user_role)
    return repo.team_preferences()


@router.get("/presets", summary="读取素材预设", status_code=status.HTTP_200_OK)
def get_registry_presets(
    authorization: str | None = Header(None),
    x_user_role: str = Header("editor", alias="X-User-Role"),
):
    _read_auth(authorization, x_user_role)
    return repo.list_presets()


@router.get("/project-directory-templates", summary="读取项目目录模板", status_code=status.HTTP_200_OK)
def get_project_directory_templates(
    project_type: str | None = Query(None),
    authorization: str | None = Header(None),
    x_user_role: str = Header("editor", alias="X-User-Role"),
):
    _read_auth(authorization, x_user_role)
    result = repo.list_directory_templates(project_type)
    return {**result, "templates": [_template_view(item, {}) for item in result["templates"]]}


@router.get("/recycle-bin", summary="读取素材回收站", status_code=status.HTTP_200_OK)
def get_recycle_bin(
    authorization: str | None = Header(None),
    x_user_role: str = Header("editor", alias="X-User-Role"),
):
    _read_auth(authorization, x_user_role)
    raw = repo.state().read()
    from gw.core.asset_visibility import asset_visible
    visible = [
        _recycle_entry_projection(dict(value))
        for value in raw['recycle_bin'].values()
        if value.get('kind') != 'asset' or asset_visible(value.get('payload', {}))
    ]
    return {"items": visible,
            "assets": [value for value in visible if value.get("kind") == "asset"],
            "projects": [], "canvases": [],
            "revision": raw["revision"], "data_status": DATA_STATUS_OK, "data_gaps": []}


@router.get("/remote-assets", summary="读取远程素材登记", status_code=status.HTTP_200_OK)
def get_remote_assets(
    authorization: str | None = Header(None),
    x_user_role: str = Header("editor", alias="X-User-Role"),
):
    _read_auth(authorization, x_user_role)
    return repo.list_remote_assets()


@router.post("/folders", summary="创建素材文件夹", status_code=status.HTTP_200_OK)
def create_registry_folder(
    payload: dict[str, Any] | None = Body(None),
    authorization: str | None = Header(None),
    x_user_role: str = Header("editor", alias="X-User-Role"),
):
    _edit_auth(authorization, x_user_role)
    body = _payload(payload)
    result = repo.create_folder(str(body.get("name") or ""), body.get("parent"), _version(body))
    return {**result, "folders": repo.folders(body.get("root_id"))["folders"]}


@router.patch("/preferences/team", summary="更新团队素材偏好", status_code=status.HTTP_200_OK)
def update_team_preferences(
    payload: dict[str, Any] | None = Body(None),
    authorization: str | None = Header(None),
    x_user_role: str = Header("editor", alias="X-User-Role"),
):
    _edit_auth(authorization, x_user_role)
    return repo.update_team_preferences(_payload(payload))


@router.patch("/settings/features/{feature_id}", summary="更新素材能力开关", status_code=status.HTTP_200_OK)
def update_registry_feature(
    feature_id: str,
    payload: dict[str, Any] | None = Body(None),
    authorization: str | None = Header(None),
    x_user_role: str = Header("editor", alias="X-User-Role"),
):
    _edit_auth(authorization, x_user_role)
    body = _payload(payload)
    result = repo.update_feature(feature_id, bool(body.get("enabled")))
    snapshot = repo.features_snapshot()
    feature = {"id": feature_id, "name": FEATURE_NAMES.get(feature_id, feature_id),
               "enabled": result["enabled"], "data_status": DATA_STATUS_OK}
    return {**result, "feature": feature,
            "features": [{"id": key, "name": FEATURE_NAMES.get(key, key), "enabled": bool(value)}
                         for key, value in snapshot["features"].items()]}


@router.patch("/settings/index-automation", summary="更新索引自动化配置", status_code=status.HTTP_200_OK)
def update_index_automation(
    payload: dict[str, Any] | None = Body(None),
    authorization: str | None = Header(None),
    x_user_role: str = Header("editor", alias="X-User-Role"),
):
    _edit_auth(authorization, x_user_role)
    body = _payload(payload)
    interval = body.get("interval_minutes")
    return repo.update_index_automation(
        None if body.get("enabled") is None else bool(body.get("enabled")),
        None if interval is None else int(interval), _version(body))


@router.post("/presets", summary="创建素材预设", status_code=status.HTTP_200_OK)
def create_registry_preset(
    payload: dict[str, Any] | None = Body(None),
    authorization: str | None = Header(None),
    x_user_role: str = Header("editor", alias="X-User-Role"),
):
    _edit_auth(authorization, x_user_role)
    body = _payload(payload)
    result = repo.create_preset(str(body.get("name") or ""), body.get("definition") or body.get("payload") or {},
                                _version(body))
    preset = dict(result["preset"])
    preset["id"] = preset["preset_id"]
    return {**result, "preset": preset}


@router.delete("/presets/{preset_id}", summary="删除素材预设", status_code=status.HTTP_200_OK)
def delete_registry_preset(
    preset_id: str,
    authorization: str | None = Header(None),
    x_user_role: str = Header("editor", alias="X-User-Role"),
):
    _edit_auth(authorization, x_user_role)
    return repo.delete_preset(preset_id)


@router.post("/project-directory-templates", summary="创建项目目录模板", status_code=status.HTTP_200_OK)
def create_directory_template(
    payload: dict[str, Any] | None = Body(None),
    authorization: str | None = Header(None),
    x_user_role: str = Header("editor", alias="X-User-Role"),
):
    _edit_auth(authorization, x_user_role)
    body = _payload(payload)
    result = repo.create_directory_template(body)
    return {**result, "template": _template_view(result["template"], body)}


@router.patch("/project-directory-templates/{template_id}", summary="更新项目目录模板", status_code=status.HTTP_200_OK)
def update_directory_template(
    template_id: str,
    payload: dict[str, Any] | None = Body(None),
    authorization: str | None = Header(None),
    x_user_role: str = Header("editor", alias="X-User-Role"),
):
    _edit_auth(authorization, x_user_role)
    body = _payload(payload)
    result = repo.update_directory_template(template_id, body)
    return {**result, "template": _template_view(result["template"], body)}


@router.post("/project-directory-templates/{template_id}/archive", summary="归档项目目录模板", status_code=status.HTTP_200_OK)
def archive_directory_template(
    template_id: str,
    payload: dict[str, Any] | None = Body(None),
    authorization: str | None = Header(None),
    x_user_role: str = Header("editor", alias="X-User-Role"),
):
    _edit_auth(authorization, x_user_role)
    body = _payload(payload)
    result = repo.archive_directory_template(template_id, body.get("archived", True), body.get("expected_version"))
    return {**result, "template": _template_view(result["template"], body)}


@router.post("/project-directory-templates/{template_id}/default", summary="设为默认目录模板", status_code=status.HTTP_200_OK)
def set_default_directory_template(
    template_id: str,
    payload: dict[str, Any] | None = Body(None),
    authorization: str | None = Header(None),
    x_user_role: str = Header("editor", alias="X-User-Role"),
):
    _edit_auth(authorization, x_user_role)
    body = _payload(payload)
    result = repo.set_default_directory_template(template_id, body.get("expected_version"))
    return {**result, "template": _template_view(result["template"], body)}


def _template_view(record: dict[str, Any], request_body: dict[str, Any]) -> dict[str, Any]:
    """目录模板对外视图：补齐前端使用的字段名，不改变落盘结构。"""
    view = dict(record)
    view["id"] = record["template_id"]
    folders = list(record.get("folders") or [])
    view["directory_tree"] = folders
    view["folder_count"] = len(folders)
    view["is_archived"] = bool(record.get("archived"))
    view["version"] = int(record.get("version", 1))
    view["slot_mapping"] = record.get("slot_mapping") or {}
    view["usage_count"] = int(record.get("usage_count") or 0)
    return view


@router.post("/projects/{project_id}/entities", summary="创建项目实体", status_code=status.HTTP_200_OK)
def create_project_entity(
    project_id: str,
    payload: dict[str, Any] | None = Body(None),
    authorization: str | None = Header(None),
    x_user_role: str = Header("editor", alias="X-User-Role"),
):
    context = _read_auth(authorization, x_user_role)
    require_project_write_context(project_id, context)
    body = _payload(payload)
    result = repo.create_project_entity(project_id, str(body.get("name") or ""),
                                        str(body.get("entity_type") or "generic"), body)
    return {**result, "entity": _entity_view(result["entity"])}


@router.patch("/project-entities/{entity_id}", summary="更新项目实体", status_code=status.HTTP_200_OK)
def update_project_entity(
    entity_id: str,
    payload: dict[str, Any] | None = Body(None),
    authorization: str | None = Header(None),
    x_user_role: str = Header("editor", alias="X-User-Role"),
):
    _edit_auth(authorization, x_user_role)
    body = _payload(payload)
    if body.get("state") is not None and body.get("status") is None:
        body["status"] = body["state"]
    result = repo.update_project_entity(entity_id, body)
    return {**result, "entity": _entity_view(result["entity"])}


@router.post("/projects/{project_id}/assets", summary="关联项目素材", status_code=status.HTTP_200_OK)
def link_project_assets(
    project_id: str,
    payload: dict[str, Any] | None = Body(None),
    authorization: str | None = Header(None),
    x_user_role: str = Header("editor", alias="X-User-Role"),
):
    context = _read_auth(authorization, x_user_role)
    require_project_write_context(project_id, context)
    body = _payload(payload)
    asset_ids = _ids(body) or ([str(body["asset_id"])] if body.get("asset_id") else [])
    if not asset_ids:
        raise CleanroomException(400, "INVALID_REQUEST", "缺少 asset_ids")
    result = repo.link_project_assets(project_id, asset_ids, body)
    return {**result, "assets": repo.assets_snapshot(asset_ids)}


@router.get("/projects/{project_id}/gates", summary="按权限发现项目阶段门", status_code=status.HTTP_200_OK)
def list_project_gates(
    project_id: str,
    authorization: str | None = Header(None),
    x_user_role: str = Header("editor", alias="X-User-Role"),
):
    """owner与治理角色可读；其他已认证主体只得到空集合，不泄露门或owner。"""
    context = _read_auth(authorization, x_user_role)
    gates = repo.project_gates(
        project_id,
        owner_key=owner_key_for_context(context),
        role=context.role,
    )["gates"]
    return {"project_id": project_id, "gates": gates, "data_status": DATA_STATUS_OK}


@router.get("/project-gates/{gate_id}", summary="读取项目阶段门", status_code=status.HTTP_200_OK)
def get_project_gate(
    gate_id: str,
    authorization: str | None = Header(None),
    x_user_role: str = Header("editor", alias="X-User-Role"),
):
    """详情对无权主体隐藏为同一404。"""
    context = _read_auth(authorization, x_user_role)
    result = repo.get_project_gate(
        gate_id,
        owner_key=owner_key_for_context(context),
        role=context.role,
    )
    return {"gate": result["gate"], "data_status": DATA_STATUS_OK}


@router.patch("/project-gates/{gate_id}", summary="更新项目门", status_code=status.HTTP_200_OK)
def update_project_gate(
    gate_id: str,
    payload: dict[str, Any] | None = Body(None),
    authorization: str | None = Header(None),
    x_user_role: str = Header("editor", alias="X-User-Role"),
):
    """owner或治理角色按门自身版本执行状态迁移；项目生命周期屏障在域锁内校验。"""
    context = _read_auth(authorization, x_user_role)
    project_id = default_projects_service.project_id_for_gate(gate_id)
    require_project_write_context(project_id, context)
    body = _payload(payload)
    if body.get("status") is not None and body.get("state") is None:
        body["state"] = body["status"]
    result = repo.update_project_gate(
        gate_id,
        body,
        owner_key=owner_key_for_context(context),
        role=context.role,
    )
    return {"gate": result["gate"], "data_status": DATA_STATUS_OK}


@router.post("/project-recycle/{project_id}/restore", summary="恢复回收站项目（CAS）", status_code=status.HTTP_200_OK)
def restore_project_recycle(
    project_id: str,
    payload: dict[str, Any] | None = Body(None),
    authorization: str | None = Header(None),
    x_user_role: str = Header("editor", alias="X-User-Role"),
):
    """治理权限下接入项目中心恢复状态机，未知项目404、过期版本409。"""
    _governance_auth(authorization, x_user_role)
    result = repo.restore_project_recycle(project_id, _payload(payload).get("expected_version"))
    return {
        **result,
        "closure_status": "closed",
        "blocker": None,
        "recovery": {
            "operation": "restore",
            "recycle_entry_id": None,
            "state": "completed",
            "preserved_subjects": [{"project_id": project_id}],
            "failed_scopes": [],
            "idempotency_key": f"restore:project:{project_id}",
            "occurred_at": _closure_now(),
        },
        "next_action": None,
    }


@router.post("/recycle-bin/{entry_id}/restore", summary="恢复回收站条目", status_code=status.HTTP_200_OK)
def restore_recycle_entry(
    entry_id: str,
    payload: dict[str, Any] | None = Body(None),
    authorization: str | None = Header(None),
    x_user_role: str = Header("editor", alias="X-User-Role"),
):
    context = _governance_auth(authorization, x_user_role)
    asset_id, version_id = _recycle_asset_subject(entry_id)
    body = _payload(payload)
    if body.get("resolution") not in (None, "reject", "suffix"):
        raise CleanroomException(400, "INVALID_REQUEST", "恢复策略不合法")
    resolution = str(body.get("resolution") or "reject")
    from gw.asset_registry import lifecycle
    result = lifecycle.restore_asset_files(
        entry_id,
        resolution,
        context,
        _version(body, required=True),
    )
    return _asset_closure_projection(
        result,
        asset_id=asset_id or result.get("asset_id"),
        version_id=version_id,
        operation="restore",
        closure_status="closed",
        next_action=None,
    )


def _entity_view(record: dict[str, Any]) -> dict[str, Any]:
    view = dict(record)
    view["id"] = record["entity_id"]
    view["status"] = record.get("status") or record.get("state") or "pending"
    view["code"] = record.get("code") or record["entity_id"]
    return view


@router.post("/remote-assets", summary="登记远程素材", status_code=status.HTTP_200_OK)
def create_remote_asset(
    payload: dict[str, Any] | None = Body(None),
    authorization: str | None = Header(None),
    x_user_role: str = Header("editor", alias="X-User-Role"),
):
    _edit_auth(authorization, x_user_role)
    body = _payload(payload)
    url = str(body.get("url") or "").strip()
    if not url:
        raise CleanroomException(400, "INVALID_REQUEST", "缺少 url")
    result = repo.create_remote_asset(url, str(body.get("name") or ""), _version(body))
    record = dict(result["remote_asset"])
    record["id"] = record["asset_id"]
    record["kind"] = str(body.get("kind") or "remote")
    return {**result, "remote_asset": record, "assets": [record]}


@router.delete("/remote-assets/{asset_id}", summary="删除远程素材", status_code=status.HTTP_200_OK)
def delete_remote_asset(
    asset_id: str,
    authorization: str | None = Header(None),
    x_user_role: str = Header("editor", alias="X-User-Role"),
):
    _edit_auth(authorization, x_user_role)
    return repo.delete_remote_asset(asset_id)
