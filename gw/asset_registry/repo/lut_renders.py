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

"""LUT 渲染产物创建、失败补偿与 JXL 无损转码记录。"""

from __future__ import annotations

import contextlib
import json
import math
from pathlib import Path
from typing import Any

from gw.asset_registry.repo.image_vectors import _upsert_asset_search_documents
from gw.asset_registry.repo.media_paths import (
    _media_file_in_state,
    _resolve_display,
)
from gw.asset_registry.repo.projects_folders import _record_owner
from gw.asset_registry.repo.shots_content import delete_asset_search_documents
from gw.asset_registry.repo.store import (
    _LOGGER,
    DATA_STATUS_OK,
    _bump,
    _cas,
    _plain_asset,
    _require,
    _seq,
    _visible,
    state,
)
from gw.core import storage
from gw.core.errors import CleanroomException

LUT_RENDER_VERSION = "v001"
_LUT_RENDER_FORMATS = {"image": ".png", "video": ".mp4"}

def _lut_render_display_name(source_name: str, lut_name: str, extension: str) -> str:
    """展示名 ``<源素材主名>_<LUT 主名>_v001.<ext>``，符合 GNS 主体描述_版本号模板。"""
    def stem(value: str) -> str:
        name = str(value or "").strip()
        base = name.rsplit(".", 1)[0] if "." in name else name
        cleaned = "".join(ch for ch in base if ch.isalnum() or ch in "-_ ").strip()
        return cleaned[:80] or "asset"

    return f"{stem(source_name)}_{stem(lut_name)}_{LUT_RENDER_VERSION}{extension}"


def _project_scope(record: dict[str, Any]) -> set:
    """记录上声明的项目范围（``project_id`` 与 ``project_ids`` 并集）。"""
    ids = {str(pid) for pid in (record.get("project_ids") or []) if pid}
    if record.get("project_id"):
        ids.add(str(record["project_id"]))
    return ids


def _inherited_scope(source: dict[str, Any], lut_asset: dict[str, Any]) -> dict[str, Any]:
    """派生资产的可视范围：取两个输入的交集，绝不扩大其中任一方。

    ``asset_visible`` 的判定顺序是「有归属只看归属，否则看项目成员，都没有就是
    公共资源」。因此只把源素材的归属抄给派生件还不够：公共素材 + 私有 LUT 的
    产物会退化成公共资源，任何已认证主体都能读它的详情、媒体与列表项，
    ``derived_from`` 还会把私有 LUT 的 asset_id 一并带出去。
    """
    owners = {
        owner for owner in (_record_owner(source), _record_owner(lut_asset)) if owner
    }
    if len(owners) > 1:
        # 请求方能同时读到两个输入，正常路径下两者归属必然相同；不同说明入参在
        # 事务内被并发改写，此时没有「不扩大范围」的归属可继承，失败关闭。
        raise CleanroomException(
            403, "LUT_SCOPE_MISMATCH", "原素材与 LUT 的归属不一致，无法生成派生版本"
        )

    scope: dict[str, Any] = {}
    if owners:
        scope["workflow_owner"] = next(iter(owners))

    local = _project_scope(source)
    foreign = _project_scope(lut_asset)
    if local and foreign:
        common = local & foreign
        if not common:
            # 两个项目范围不相交：交集为空意味着「谁都不可见」，但空列表在
            # ``asset_visible`` 里的语义恰好相反（公共资源），所以只能拒绝。
            raise CleanroomException(
                403, "LUT_SCOPE_MISMATCH", "原素材与 LUT 的项目范围不相交，无法生成派生版本"
            )
    else:
        # 一侧没有项目范围（对所有人开放），交集就是另一侧。
        common = local | foreign
    if common:
        scope["project_ids"] = sorted(common)
        if str(source.get("project_id") or "") in common:
            scope["project_id"] = source["project_id"]
    return scope


def _normalized_display(value: Any) -> str:
    return str(value or "").replace("\\", "/").strip()


def _discard_rendered_file(path: Path) -> str | None:
    """删除单个半成品产物；失败返回错误描述而不抛出。

    补偿阶段 ``unlink`` 失败（只读、被占用、权限）不能覆盖调用方原本的错误码，
    所以这里把错误转成返回值，交给调用方汇总成可观测记录。
    """
    try:
        path.unlink(missing_ok=True)
    except OSError as exc:
        _LOGGER.error("LUT 派生产物清理失败: %s (%s: %s)", path, type(exc).__name__, exc)
        return f"{type(exc).__name__}: {exc}"
    with contextlib.suppress(OSError):
        path.parent.rmdir()  # 只有目录空时才成功，不会误删同源的其他产物
    return None


def _delete_search_documents_with_retry(asset_ids: list[str], attempts: int = 2) -> str | None:
    """撤销检索文档；允许有限重试，仍失败时返回错误描述。

    只在 ``compensate_lut_render_outputs`` 内使用：那里的 ID 归属已经在同一把锁内
    按注册表判定过，重试的对象确定是「没有记录引用的孤儿文档」。**不要**把本函数
    当独立的重放入口——锁外拿一批裸 ID 再删，遇到被复用（同 ID 已被别的写入提交）
    的情况会把复用方的文档删掉。事后恢复请走 ``compensate_lut_render_outputs``。
    """
    last: str | None = None
    for _ in range(max(1, attempts)):
        try:
            delete_asset_search_documents(asset_ids, strict=True)
            return None
        except Exception as exc:  # noqa: BLE001 - 任何故障都要留痕，不能静默
            last = f"{type(exc).__name__}: {exc}"
    return last


def _lut_render_recovery_payload(
    written: list[tuple[str, str, Path]], created_ids: list[str]
) -> dict[str, Any]:
    """把失败派生的完整补偿清单序列化成可重建的恢复参数。

    ``written`` 的每一项都是真实的 ``(asset_id, relative, absolute_path)`` 三元组：
    没有 relative 与绝对路径，就无法判断「盘上这个文件是不是本笔的孤儿」，也就不能
    安全地清媒体。只给 asset_id 的恢复参数**只能补检索文档**，媒体文件仍会留在盘上。
    """
    return {
        "written": [
            [str(asset_id), str(relative), str(path)]
            for asset_id, relative, path in written
        ],
        "created_ids": [str(aid) for aid in created_ids],
    }


def _lut_render_recovery_call(payload: dict[str, Any]) -> str:
    """按真实清单生成可直接复制执行的重放调用（媒体三元组必须是真值）。"""
    outputs = ", ".join(
        f"({aid!r}, {relative!r}, Path({path!r}))"
        for aid, relative, path in payload["written"]
    )
    return (
        "compensate_lut_render_outputs("
        f"written=[{outputs}], created_ids={payload['created_ids']!r})"
    )


def _note_compensation_failure(
    exc: BaseException,
    failures: list[dict[str, Any]],
    *,
    written: list[tuple[str, str, Path]],
    created_ids: list[str],
) -> None:
    """把补偿失败挂到原异常上：原错误码保留，另附**可重建**的恢复清单与调用。

    note 里必须有 ``LUT_RENDER_RECOVERY`` 那一行 JSON：运维（或重放脚本）据此重建
    written 三元组与 created_ids，解除故障后原样重放即可补完，不必猜 asset_id。
    """
    payload = _lut_render_recovery_payload(written, created_ids)
    summary = "; ".join(f"{item['stage']}={item.get('error')}" for item in failures)
    note = "\n".join(
        [
            f"LUT 派生补偿未完成（原错误已保留）: {summary}",
            "LUT_RENDER_RECOVERY " + json.dumps(payload, ensure_ascii=False),
            "重放（必须用完整 written 三元组清媒体；created_ids 只补检索文档）: "
            + _lut_render_recovery_call(payload),
            "只传 compensate_lut_render_outputs([], [asset_id]) 不会清媒体文件："
            "没有真实路径无法判定文件归属；也不要按裸 ID 直删检索文档。",
        ]
    )
    add_note = getattr(exc, "add_note", None)
    if callable(add_note):
        add_note(note)


def _record_owns_output(record: dict[str, Any], relative: str, path: Path) -> bool:
    """已提交记录是否正引用这一个产物文件（用于区分「已提交」与「同 ID 孤儿」）。"""
    display = str(record.get("display_path") or "")
    if not display:
        return False
    if _normalized_display(display) == _normalized_display(relative):
        return True
    # 展示串可能因运行根不同而形态不同（例如只剩文件名）；能解析回同一文件也算。
    try:
        resolved = _resolve_display(
            display, root_id=str(record.get("root_id") or "") or None
        )
        return resolved.resolve() == path.resolve()
    except (CleanroomException, OSError, RuntimeError):
        return False


def compensate_lut_render_outputs(
    written: list[tuple[str, str, Path]] | None = None,
    created_ids: list[str] | None = None,
) -> list[dict[str, Any]]:
    """LUT 派生补偿的**唯一入口**：事务失败回滚与事后重放都走这里。

    事后恢复**不要**改成 ``delete_asset_search_documents(asset_ids)`` 直接按键删：
    ``asset_id`` 会被别的写入复用（并发同 revision、或序列回绕），裸删会把复用方
    的检索文档删掉，而它的注册表记录与媒体文件都还在，形成跨存储不一致。本函数在
    注册表命名空间锁内先读当前状态，只有确认「没有记录引用这个 ID / 这个文件」才
    动手，因此重放对复用方无害，可以反复调用（幂等）。

    用法：

    * 事务失败：``compensate_lut_render_outputs(written, created_ids)``；
    * 事后恢复：把日志 / 异常 note 里 ``LUT_RENDER_RECOVERY`` 的**完整 written 三元组**
      与 ``created_ids`` 原样传回，例如
      ``compensate_lut_render_outputs([(aid, relative, Path(path))], [aid])``。

    只传 ``compensate_lut_render_outputs([], [asset_id])`` **不会清媒体文件**：没有真实
    相对/绝对路径，就无法判定盘上哪个文件属于这一笔，也不能排除它已被另一笔复用；
    这个形状只补检索文档。同理不要按裸 ID 直删检索文档。

    归属判定分两套，不能混用：

    * **文件按路径判**：注册表里有同 ID 记录、但该记录指向另一个文件时，本笔
      写下的这个文件仍是孤儿，必须删；记录正指向这个文件才是「已提交」，不能删。
    * **检索文档按 ID 判**：文档以 asset_id 为键，同 ID 已被提交时文档属于那一笔，
      即使本笔文件是孤儿也不能删文档。

    ``created_ids`` 在「记录登记之前就失败」时为空（例如可见范围推导抛
    ``LUT_SCOPE_MISMATCH``、或登记前被打断），所以不能拿它当「已提交集合」的
    唯一来源，必须直接查注册表当前记录。
    """
    failures: list[dict[str, Any]] = []
    outputs = list(written or [])
    ids = list(created_ids or [])
    with storage.namespace_lock(state().namespace):
        raw = state().read()
        assets = raw.get("assets") or {}
        for asset_id, relative, path in outputs:
            record = assets.get(asset_id)
            if record is not None and _record_owns_output(record, relative, path):
                continue
            error = _discard_rendered_file(path)
            if error:
                failures.append(
                    {
                        "stage": "media",
                        "asset_id": asset_id,
                        "relative": relative,
                        "path": str(path),
                        "error": error,
                    }
                )
        # 检索索引是另一个存储：JSON 写失败时它可能已经落库，必须一并撤销，
        # 否则冷读仍能查到一条没有对应资产的孤儿文档。
        orphan_ids = [aid for aid in ids if not assets.get(aid)]
        if orphan_ids:
            error = _delete_search_documents_with_retry(orphan_ids)
            if error:
                failures.append(
                    {"stage": "search_index", "asset_ids": list(orphan_ids), "error": error}
                )
    if failures:
        # 可观测：稳定标记 + 失败明细 + **可重建的完整恢复清单**。运维解除故障后
        # 按 LUT_RENDER_RECOVERY 那行 JSON 原样重放即可补完；只给 asset_id 清不掉
        # 媒体文件（没有真实三元组就无法判归属），也不能按裸 ID 直删检索文档。
        payload = _lut_render_recovery_payload(outputs, ids)
        _LOGGER.error(
            "LUT_RENDER_COMPENSATION_INCOMPLETE failures=%s\nLUT_RENDER_RECOVERY %s\n"
            "重放=%s（必须带完整 written 三元组，幂等且会跳过已被复用的 ID/文件）",
            failures,
            json.dumps(payload, ensure_ascii=False),
            _lut_render_recovery_call(payload),
        )
    return failures


def _build_lut_render_record(
    new_asset_id: str,
    asset_id: str,
    lut_key: str,
    source: dict[str, Any],
    lut_asset: dict[str, Any],
    kind: str,
    extension: str,
    relative: str,
    ratio: float,
    rendered: dict[str, Any],
) -> dict[str, Any]:
    name = _lut_render_display_name(str(source.get("name") or ""), str(lut_asset.get("name") or ""), extension)
    renderer = f"lut_render/{LUT_RENDER_VERSION}"
    lut_meta = rendered.get("lut") or {}
    record = _plain_asset(
        new_asset_id, name, kind, display_path=relative, size_bytes=rendered.get("size_bytes"),
        metadata={"lut_render": {"lut_title": lut_meta.get("title") or "", "lut_dimension": lut_meta.get("dimension") or "", "lut_size": lut_meta.get("size") or 0, "strength": ratio, "renderer": renderer}},
        derived_from={"kind": "lut_render", "source_asset_id": asset_id, "lut_asset_id": lut_key, "strength": ratio, "renderer": renderer},
    )
    if rendered.get("width"):
        record["width"] = int(rendered["width"])
    if rendered.get("height"):
        record["height"] = int(rendered["height"])
    record.update(_inherited_scope(source, lut_asset))
    return record


def _compensate_lut_render_on_error(exc: BaseException, written: list[tuple[str, str, Path]], created_ids: list[str]) -> None:
    try:
        failures = compensate_lut_render_outputs(written, created_ids)
    except Exception as comp_exc:  # noqa: BLE001 - 补偿崩溃同样不得覆盖原错误
        payload = _lut_render_recovery_payload(written, created_ids)
        _LOGGER.error(
            "LUT_RENDER_COMPENSATION_CRASHED %s: %s\nLUT_RENDER_RECOVERY %s\n重放=%s",
            type(comp_exc).__name__, comp_exc, json.dumps(payload, ensure_ascii=False), _lut_render_recovery_call(payload),
        )
        failures = [{"stage": "compensation", "error": f"{type(comp_exc).__name__}: {comp_exc}", "recovery": payload}]
    if failures:
        _note_compensation_failure(exc, failures, written=written, created_ids=created_ids)


def create_lut_render(
    asset_id: str,
    lut_asset_id: str,
    strength: float,
    expected_version: int | None = None,
    render: Any | None = None,
) -> dict[str, Any]:
    """把已登记 LUT 套到图片/视频素材上，产物作为新资产入库（原素材不变）。"""
    if render is None:
        raise CleanroomException(503, "LUT_RENDER_UNAVAILABLE", "LUT 渲染能力未接入")
    lut_key = str(lut_asset_id or "").strip()
    if not lut_key:
        raise CleanroomException(400, "INVALID_REQUEST", "缺少 LUT 资产 ID")
    try:
        ratio = float(strength)
    except (TypeError, ValueError):
        raise CleanroomException(400, "INVALID_LUT_STRENGTH", "LUT 强度必须是 0 到 1 的数值") from None
    if not math.isfinite(ratio) or ratio < 0 or ratio > 1:
        raise CleanroomException(400, "INVALID_LUT_STRENGTH", "LUT 强度必须在 0 到 1 之间")

    written: list[tuple[str, str, Path]] = []
    created_ids: list[str] = []

    def mutate(raw: dict[str, Any]) -> Any:
        _cas(raw, expected_version)
        source = _require(raw, asset_id)
        lut_asset = _require(raw, lut_key)
        if str(lut_asset.get("kind") or "") != "lut":
            raise CleanroomException(400, "LUT_ASSET_REQUIRED", "所选资产不是 LUT")
        kind = str(source.get("kind") or "")
        extension = _LUT_RENDER_FORMATS.get(kind)
        if extension is None:
            raise CleanroomException(400, "LUT_SOURCE_UNSUPPORTED", "只有图片或视频素材可以套用 LUT")
        source_path = _media_file_in_state(raw, asset_id)
        if source_path is None or not source_path.is_file():
            raise CleanroomException(404, "LUT_SOURCE_MISSING", "原素材文件不可读取")
        lut_path = _media_file_in_state(raw, lut_key)
        if lut_path is None or not lut_path.is_file():
            raise CleanroomException(404, "LUT_SOURCE_MISSING", "LUT 文件不可读取")
        new_asset_id = _seq(raw, "ast_", raw["assets"].keys())
        relative_dir = f"media_output/lut_render/{asset_id}"
        storage.resolve_output_directory(relative_dir, must_exist=False).mkdir(parents=True, exist_ok=True)
        relative = f"{relative_dir}/{new_asset_id}_{LUT_RENDER_VERSION}{extension}"
        target = storage.resolve_output_path(relative, must_exist=False)
        written.append((new_asset_id, relative, target))
        try:
            rendered = render(kind, source_path, lut_path, ratio, target)
        except CleanroomException:
            raise
        except Exception as exc:
            raise CleanroomException(503, "LUT_RENDER_FAILED", "LUT 渲染失败") from exc
        record = _build_lut_render_record(new_asset_id, asset_id, lut_key, source, lut_asset, kind, extension, relative, ratio, rendered)
        raw["assets"][new_asset_id] = record
        raw["sequences"][new_asset_id] = True
        created_ids.append(new_asset_id)
        _upsert_asset_search_documents([record])
        revision = _bump(raw)
        return {"asset": dict(record), "source_asset_id": asset_id, "lut_asset_id": lut_key, "strength": ratio, "revision": revision, "data_status": DATA_STATUS_OK, "data_gaps": []}

    try:
        return state().mutate(mutate)
    except BaseException as exc:
        _compensate_lut_render_on_error(exc, written, created_ids)
        raise


def record_jxl_lossless_transcodes(items: list[dict[str, Any]]) -> dict[str, Any]:
    """CAS 记账已通过 SHA256 往返校验的 JPEG XL 派生物。"""
    if not isinstance(items, list):
        raise CleanroomException(400, "INVALID_REQUEST", "转码记录必须是数组")

    def mutate(raw: dict[str, Any]) -> dict[str, Any]:
        results = []
        changed = False
        for entry in items:
            asset_id = str(entry.get("asset_id") or "").strip()
            record = raw.get("assets", {}).get(asset_id)
            if record is None or not _visible(record):
                results.append({"asset_id": asset_id, "recorded": False, "error_code": "ASSET_NOT_FOUND"})
                continue
            expected = entry.get("expected_version")
            current = int(record.get("version", 1))
            if type(expected) is not int or expected < 1:
                results.append({"asset_id": asset_id, "recorded": False, "error_code": "INVALID_REQUEST"})
                continue
            if expected != current:
                results.append({"asset_id": asset_id, "recorded": False, "error_code": "VERSION_CONFLICT"})
                continue

            output = str(entry.get("output") or "")
            source_sha256 = str(entry.get("source_sha256") or "")
            verified_sha256 = str(entry.get("verified_sha256") or "")
            if (
                not output.startswith("media_output/jxl-lossless/")
                or not output.lower().endswith(".jxl")
                or len(source_sha256) != 64
                or any(char not in "0123456789abcdef" for char in source_sha256.lower())
                or source_sha256 != verified_sha256
                or entry.get("verified") is not True
            ):
                results.append({"asset_id": asset_id, "recorded": False, "error_code": "LOSSLESS_VERIFICATION_FAILED"})
                continue
            try:
                derived = storage.resolve_output_path(output, must_exist=True)
                output_size = derived.stat().st_size
            except (CleanroomException, OSError):
                results.append({"asset_id": asset_id, "recorded": False, "error_code": "JXL_OUTPUT_NOT_FOUND"})
                continue
            if output_size <= 0:
                results.append({"asset_id": asset_id, "recorded": False, "error_code": "JXL_OUTPUT_INVALID"})
                continue

            metadata = record.get("metadata")
            if not isinstance(metadata, dict):
                metadata = {}
                record["metadata"] = metadata
            metadata["jxl_lossless_transcode"] = {
                "output": output,
                "source_sha256": source_sha256,
                "verified_sha256": verified_sha256,
                "source_size_bytes": int(entry.get("source_size_bytes", 0)),
                "source_mtime_ns": int(entry.get("source_mtime_ns", 0)),
                "output_size_bytes": output_size,
                "saved_bytes": int(entry.get("saved_bytes", 0)),
                "verified": True,
                "verified_at": str(entry.get("verified_at") or storage.now_iso()),
            }
            record["version"] = current + 1
            record["updated_at"] = storage.now_iso()
            changed = True
            results.append({"asset_id": asset_id, "recorded": True})
        if changed:
            _bump(raw)
        return {
            "items": results,
            "revision": int(raw.get("revision", 1)),
            "data_status": DATA_STATUS_OK,
            "data_gaps": [],
        }

    return state().mutate(mutate)
