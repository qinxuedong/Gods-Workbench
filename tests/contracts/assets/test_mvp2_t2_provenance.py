"""MVP2-T2（GitHub Issue #366）：生产链产物回写素材注册表的来源链契约。

覆盖五条验收口径：
- AC1 缺任一必填来源链字段（缺失 / None / produced_by 非法 / 多余字段）→ 400
  PROVENANCE_REQUIRED，且不写入注册表；
- AC2 同 asset_id + 同来源链重复回写幂等，来源链不一致 → 409 PROVENANCE_CONFLICT；
- AC3 provenance_chain 列出 reference_asset_ids 并标注 exists，未知 asset_id → 404
  ASSET_NOT_FOUND；
- AC4 target_root_id 必须是已配置产出根，绝不写入源素材目录，返回值只回显
  root_id + 相对路径；
- AC5 所有成功返回值与异常 message/extra 都不含绝对路径。

follow-up（GitHub Issue #408）追加两条硬口径：
- sidecar 落盘 I/O 失败（产出根是文件、只读目录等）包装为 503
  PROVENANCE_SIDECAR_WRITE_FAILED，只回显 target_root_id 与相对 sidecar_path，
  且注册表不留条目；
- configure_produced_roots 拒绝空/空白/非绝对路径（含源素材根），
  绝不落到进程工作目录。
"""

from __future__ import annotations

import os
import re
import sys
from collections.abc import Mapping, Sequence
from pathlib import Path
from typing import Any

import pytest
from fastapi.testclient import TestClient
from pydantic import ValidationError

from gw.api.app import create_app
from gw.asset_registry.models import ProducedAssetProvenance
from gw.asset_registry.service import (
    AssetRegistryService,
    default_asset_registry_service,
)
from gw.core.errors import CleanroomException

AUTH_EDITOR = {"Authorization": "Bearer cleanroom-test", "X-User-Role": "editor"}
AUTH_VIEWER = {"Authorization": "Bearer cleanroom-test", "X-User-Role": "viewer"}

BASE_PROVENANCE: dict[str, Any] = {
    "project_id": "proj-ep01",
    "task_id": "task-0007",
    "artifact_version_id": "artifact-0001",
    "reference_asset_ids": ["asset-ref-known", "asset-ref-unknown"],
    "shot_ids": ["shot-0001", "shot-0002"],
    "produced_by": "agent_pipeline",
}

REQUIRED_FIELDS = tuple(BASE_PROVENANCE)


def _provenance(**overrides: Any) -> dict[str, Any]:
    payload = dict(BASE_PROVENANCE)
    payload.update(overrides)
    return payload


def _snapshot(root: Path) -> list[tuple[str, bytes]]:
    """列出目录下所有文件的相对路径与字节，用于证明源素材目录未被改动。"""
    return sorted(
        (path.relative_to(root).as_posix(), path.read_bytes())
        for path in root.rglob("*")
        if path.is_file()
    )


def _assert_no_absolute_paths(payload: Any, forbidden: str) -> None:
    """递归断言载荷中不出现本地绝对路径（含 tmp 根、POSIX 根、Windows 盘符）。"""
    if isinstance(payload, str):
        assert forbidden not in payload, f"回显了本地路径: {payload}"
        assert not payload.startswith("/"), f"回显了绝对路径: {payload}"
        assert not re.match(r"^[A-Za-z]:[\\/]", payload), f"回显了盘符路径: {payload}"
        assert "\\" not in payload, f"回显了反斜杠路径: {payload}"
        return
    if isinstance(payload, Mapping):
        for key, value in payload.items():
            _assert_no_absolute_paths(key, forbidden)
            _assert_no_absolute_paths(value, forbidden)
        return
    if isinstance(payload, Sequence) and not isinstance(payload, (str, bytes)):
        for value in payload:
            _assert_no_absolute_paths(value, forbidden)


def _assert_failure(
    error: CleanroomException,
    status_code: int,
    code: str,
    forbidden: str,
) -> None:
    assert error.status_code == status_code
    assert error.code == code
    _assert_no_absolute_paths({"message": error.message, "extra": error.extra}, forbidden)


@pytest.fixture
def local_root(tmp_path: Path) -> str:
    """返回本例临时根目录字符串，用于反向断言返回值不回显本地路径。"""
    return str(tmp_path)


@pytest.fixture
def env(tmp_path: Path):
    """构造源素材根 + 产出根，并注入已配置的产出根。"""
    source_root = tmp_path / "source-assets"
    output_root = tmp_path / "produced-output"
    source_root.mkdir()
    output_root.mkdir()
    (source_root / "ref-shot-0001.png").write_bytes(b"source-bytes")
    service = AssetRegistryService()
    service.configure_produced_roots(
        {"out_main": output_root}, source_roots={"src_main": source_root}
    )
    return service, source_root, output_root


# ---------------------------------------------------------------------------
# AC1：来源链必填，缺失/非法一律失败关闭且不写入注册表
# ---------------------------------------------------------------------------


@pytest.mark.parametrize("missing", REQUIRED_FIELDS)
def test_missing_required_provenance_field_is_rejected(
    env, local_root: str, missing: str
):
    service, source_root, output_root = env
    payload = {
        key: value for key, value in BASE_PROVENANCE.items() if key != missing
    }
    before_source = _snapshot(source_root)

    with pytest.raises(CleanroomException) as raised:
        service.register_produced_asset(
            "asset-produced-1", provenance=payload, target_root_id="out_main"
        )

    _assert_failure(raised.value, 400, "PROVENANCE_REQUIRED", local_root)
    assert raised.value.extra.get("invalid_fields") == [missing]
    with pytest.raises(CleanroomException) as not_registered:
        service.get_asset("asset-produced-1")
    assert not_registered.value.code == "ASSET_NOT_FOUND"
    assert _snapshot(output_root) == []
    assert _snapshot(source_root) == before_source


@pytest.mark.parametrize("field", REQUIRED_FIELDS)
def test_none_provenance_field_is_rejected(env, local_root: str, field: str):
    service, source_root, output_root = env

    with pytest.raises(CleanroomException) as raised:
        service.register_produced_asset(
            "asset-produced-1",
            provenance=_provenance(**{field: None}),
            target_root_id="out_main",
        )

    _assert_failure(raised.value, 400, "PROVENANCE_REQUIRED", local_root)
    with pytest.raises(CleanroomException) as not_registered:
        service.get_asset("asset-produced-1")
    assert not_registered.value.code == "ASSET_NOT_FOUND"
    assert _snapshot(output_root) == []


@pytest.mark.parametrize(
    "payload",
    [
        _provenance(produced_by="human_upload"),
        _provenance(produced_by=""),
        _provenance(extra_field="unexpected"),
        _provenance(reference_asset_ids=["  "]),
        {},
        None,
        "not-an-object",
    ],
)
def test_invalid_or_unexpected_provenance_is_rejected(env, local_root: str, payload):
    service, _source_root, output_root = env

    with pytest.raises(CleanroomException) as raised:
        service.register_produced_asset(
            "asset-produced-1", provenance=payload, target_root_id="out_main"
        )

    _assert_failure(raised.value, 400, "PROVENANCE_REQUIRED", local_root)
    with pytest.raises(CleanroomException) as not_registered:
        service.get_asset("asset-produced-1")
    assert not_registered.value.code == "ASSET_NOT_FOUND"
    assert _snapshot(output_root) == []


def test_provenance_model_accepts_empty_references_and_forbids_extra_fields():
    """空 reference_asset_ids 合法（字段必填但可为空）；多余字段被拒绝。"""
    model = ProducedAssetProvenance.model_validate(_provenance(reference_asset_ids=[]))

    assert model.produced_by == "agent_pipeline"
    assert model.model_dump()["reference_asset_ids"] == []

    with pytest.raises(ValidationError):
        ProducedAssetProvenance.model_validate(_provenance(actor="someone"))


# ---------------------------------------------------------------------------
# AC2：幂等回写与来源链冲突
# ---------------------------------------------------------------------------


def test_identical_writeback_is_idempotent(env, local_root: str):
    service, source_root, output_root = env
    before_source = _snapshot(source_root)

    first = service.register_produced_asset(
        "asset-produced-2", provenance=_provenance(), target_root_id="out_main"
    )
    second = service.register_produced_asset(
        "asset-produced-2", provenance=_provenance(), target_root_id="out_main"
    )

    assert first == second
    assert first["provenance"] == BASE_PROVENANCE
    assert first["target_root_id"] == "out_main"
    assert first["sidecar_path"] == "provenance/asset-produced-2.json"
    _assert_no_absolute_paths(first, local_root)
    assert _snapshot(source_root) == before_source
    assert (output_root / "provenance" / "asset-produced-2.json").is_file()


def test_different_provenance_for_same_asset_conflicts(env, local_root: str):
    service, _source_root, _output_root = env
    service.register_produced_asset(
        "asset-produced-3", provenance=_provenance(), target_root_id="out_main"
    )

    with pytest.raises(CleanroomException) as raised:
        service.register_produced_asset(
            "asset-produced-3",
            provenance=_provenance(task_id="task-0008"),
            target_root_id="out_main",
        )

    _assert_failure(raised.value, 409, "PROVENANCE_CONFLICT", local_root)
    assert service.get_asset("asset-produced-3")["provenance"]["task_id"] == "task-0007"


def test_asset_registered_without_provenance_conflicts(env, local_root: str):
    """register_asset 登记的素材没有来源链，产物回写不得静默覆盖。"""
    service, _source_root, _output_root = env
    service.register_asset("asset-plain-1", metadata={"kind": "image"})

    with pytest.raises(CleanroomException) as raised:
        service.register_produced_asset(
            "asset-plain-1", provenance=_provenance(), target_root_id="out_main"
        )

    _assert_failure(raised.value, 409, "PROVENANCE_CONFLICT", local_root)
    assert "provenance" not in service.get_asset("asset-plain-1")


# ---------------------------------------------------------------------------
# AC3：按 asset_id 反查来源链
# ---------------------------------------------------------------------------


def test_provenance_chain_marks_existing_and_missing_references(env, local_root: str):
    service, _source_root, _output_root = env
    service.register_asset("asset-ref-known")
    service.register_produced_asset(
        "asset-produced-4", provenance=_provenance(), target_root_id="out_main"
    )

    chain = service.provenance_chain("asset-produced-4")

    assert chain["asset_id"] == "asset-produced-4"
    assert chain["provenance"] == BASE_PROVENANCE
    assert chain["references"] == [
        {"asset_id": "asset-ref-known", "exists": True},
        {"asset_id": "asset-ref-unknown", "exists": False},
    ]
    _assert_no_absolute_paths(chain, local_root)


def test_produced_reference_is_reported_as_existing(env):
    service, _source_root, _output_root = env
    service.register_produced_asset(
        "asset-produced-5",
        provenance=_provenance(reference_asset_ids=[], shot_ids=["shot-0001"]),
        target_root_id="out_main",
    )
    service.register_produced_asset(
        "asset-produced-6",
        provenance=_provenance(reference_asset_ids=["asset-produced-5"]),
        target_root_id="out_main",
    )

    chain = service.provenance_chain("asset-produced-6")

    assert chain["references"] == [{"asset_id": "asset-produced-5", "exists": True}]
    assert service.provenance_chain("asset-produced-5")["references"] == []


def test_unknown_asset_has_no_provenance_chain(env, local_root: str):
    service, _source_root, _output_root = env

    with pytest.raises(CleanroomException) as raised:
        service.provenance_chain("asset-does-not-exist")

    _assert_failure(raised.value, 404, "ASSET_NOT_FOUND", local_root)


def test_asset_without_provenance_cannot_be_traced(env, local_root: str):
    """已登记但没有来源链的素材不得返回空链冒充可反查。"""
    service, _source_root, _output_root = env
    service.register_asset("asset-plain-2")

    with pytest.raises(CleanroomException) as raised:
        service.provenance_chain("asset-plain-2")

    _assert_failure(raised.value, 404, "PROVENANCE_NOT_FOUND", local_root)


# ---------------------------------------------------------------------------
# AC4：产出根隔离，绝不写入源素材目录
# ---------------------------------------------------------------------------


def test_unknown_target_root_fails_closed(env, local_root: str):
    service, source_root, output_root = env
    before_source = _snapshot(source_root)

    with pytest.raises(CleanroomException) as raised:
        service.register_produced_asset(
            "asset-produced-7", provenance=_provenance(), target_root_id="out_unknown"
        )

    _assert_failure(raised.value, 400, "UNKNOWN_TARGET_ROOT", local_root)
    assert raised.value.extra.get("target_root_id") == "out_unknown"
    with pytest.raises(CleanroomException) as not_registered:
        service.get_asset("asset-produced-7")
    assert not_registered.value.code == "ASSET_NOT_FOUND"
    assert _snapshot(output_root) == []
    assert _snapshot(source_root) == before_source


def test_unconfigured_produced_roots_fail_closed(tmp_path: Path, local_root: str):
    """未调用 configure_produced_roots 时没有默认产出根，产物回写必须失败。"""
    service = AssetRegistryService()
    source_root = tmp_path / "source-assets"
    source_root.mkdir()
    (source_root / "clip.mp4").write_bytes(b"source-bytes")
    service.configure_produced_roots({}, source_roots={"src_main": source_root})
    before_source = _snapshot(source_root)

    with pytest.raises(CleanroomException) as raised:
        service.register_produced_asset(
            "asset-produced-8", provenance=_provenance(), target_root_id="out_main"
        )

    _assert_failure(raised.value, 400, "UNKNOWN_TARGET_ROOT", local_root)
    assert _snapshot(source_root) == before_source


def test_writeback_only_lands_in_the_configured_output_root(env, local_root: str):
    service, source_root, output_root = env
    before_source = _snapshot(source_root)

    result = service.register_produced_asset(
        "asset-produced-9",
        provenance=_provenance(),
        target_root_id="out_main",
        metadata={"kind": "video"},
    )

    assert result["target_root_id"] == "out_main"
    assert result["sidecar_path"] == "provenance/asset-produced-9.json"
    assert (output_root / "provenance" / "asset-produced-9.json").is_file()
    assert result["asset"]["metadata"] == {"kind": "video"}
    _assert_no_absolute_paths(result, local_root)
    # 源素材目录内容逐字节不变，且没有新增 sidecar。
    assert _snapshot(source_root) == before_source


def test_output_root_inside_source_root_is_rejected(tmp_path: Path, local_root: str):
    source_root = tmp_path / "source-assets"
    nested_output = source_root / "produced"
    nested_output.mkdir(parents=True)
    (source_root / "clip.mp4").write_bytes(b"source-bytes")
    service = AssetRegistryService()
    service.configure_produced_roots(
        {"nested": nested_output}, source_roots={"src_main": source_root}
    )
    before_source = _snapshot(source_root)

    with pytest.raises(CleanroomException) as raised:
        service.register_produced_asset(
            "asset-produced-10", provenance=_provenance(), target_root_id="nested"
        )

    _assert_failure(raised.value, 400, "UNKNOWN_TARGET_ROOT", local_root)
    assert _snapshot(source_root) == before_source


# ---------------------------------------------------------------------------
# AC5：成功与失败路径都不回显绝对路径
# ---------------------------------------------------------------------------


def test_success_and_failure_payloads_never_echo_local_paths(env, local_root: str):
    service, _source_root, output_root = env
    produced = service.register_produced_asset(
        "asset-produced-11", provenance=_provenance(), target_root_id="out_main"
    )
    chain = service.provenance_chain("asset-produced-11")

    for payload in (produced, chain):
        _assert_no_absolute_paths(payload, local_root)

    with pytest.raises(CleanroomException) as conflict:
        service.register_produced_asset(
            "asset-produced-11",
            provenance=_provenance(task_id="task-9999"),
            target_root_id="out_main",
        )
    with pytest.raises(CleanroomException) as unknown_root:
        service.register_produced_asset(
            "asset-produced-12", provenance=_provenance(), target_root_id="out_other"
        )
    with pytest.raises(CleanroomException) as missing:
        service.provenance_chain("asset-produced-12")

    for error in (conflict.value, unknown_root.value, missing.value):
        _assert_no_absolute_paths(
            {"message": error.message, "extra": error.extra}, local_root
        )
    assert (output_root / "provenance" / "asset-produced-12.json").exists() is False


# ---------------------------------------------------------------------------
# QIN-440-followup（GitHub Issue #408）：sidecar 落盘 I/O 失败包装
# ---------------------------------------------------------------------------


def test_output_root_that_is_a_file_fails_closed(tmp_path: Path, local_root: str):
    """产出根是已存在文件：mkdir 抛 OSError，必须包成受控异常且注册表不留条目。"""
    output_file = tmp_path / "produced-output"
    output_file.write_bytes(b"not-a-directory")
    service = AssetRegistryService()
    service.configure_produced_roots({"out_file": output_file}, source_roots={})

    with pytest.raises(CleanroomException) as raised:
        service.register_produced_asset(
            "asset-produced-file-root",
            provenance=_provenance(),
            target_root_id="out_file",
        )

    _assert_failure(raised.value, 503, "PROVENANCE_SIDECAR_WRITE_FAILED", local_root)
    assert raised.value.extra.get("target_root_id") == "out_file"
    assert raised.value.extra.get("sidecar_path") == (
        "provenance/asset-produced-file-root.json"
    )
    # 原始 OSError 不得随异常链外泄（message 会带本机绝对路径）。
    assert raised.value.__cause__ is None
    with pytest.raises(CleanroomException) as not_registered:
        service.get_asset("asset-produced-file-root")
    assert not_registered.value.code == "ASSET_NOT_FOUND"
    assert output_file.read_bytes() == b"not-a-directory"


@pytest.mark.skipif(
    sys.platform == "win32" or (hasattr(os, "geteuid") and os.geteuid() == 0),
    reason="Windows 目录只读属性不阻止新建文件；root 不受目录写权限限制",
)
def test_read_only_output_root_fails_closed(tmp_path: Path, local_root: str):
    """产出根只读：sidecar 无法落盘，同样受控失败且不写入注册表。"""
    output_root = tmp_path / "produced-readonly"
    output_root.mkdir()
    output_root.chmod(0o500)
    service = AssetRegistryService()
    try:
        service.configure_produced_roots({"out_ro": output_root}, source_roots={})

        with pytest.raises(CleanroomException) as raised:
            service.register_produced_asset(
                "asset-produced-readonly",
                provenance=_provenance(),
                target_root_id="out_ro",
            )

        _assert_failure(raised.value, 503, "PROVENANCE_SIDECAR_WRITE_FAILED", local_root)
        assert raised.value.extra.get("target_root_id") == "out_ro"
        assert raised.value.extra.get("sidecar_path") == (
            "provenance/asset-produced-readonly.json"
        )
        with pytest.raises(CleanroomException) as not_registered:
            service.get_asset("asset-produced-readonly")
        assert not_registered.value.code == "ASSET_NOT_FOUND"
        assert list(output_root.iterdir()) == []
    finally:
        output_root.chmod(0o700)


def test_sidecar_failure_does_not_overwrite_existing_registration(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
):
    """落盘修复失败时，已登记的产物条目必须原样保留，且不残留临时文件。"""
    output_root = tmp_path / "produced-output"
    output_root.mkdir()
    service = AssetRegistryService()
    service.configure_produced_roots({"out_main": output_root}, source_roots={})
    service.register_produced_asset(
        "asset-produced-locked", provenance=_provenance(), target_root_id="out_main"
    )
    sidecar = output_root / "provenance" / "asset-produced-locked.json"
    assert sidecar.is_file()
    # 删除 sidecar 触发幂等修复路径，并注入 os.replace 失败；注册表条目必须原样保留。
    sidecar.unlink()

    def _boom(src, dst):
        raise PermissionError(f"cannot replace {src} -> {dst}")

    monkeypatch.setattr(os, "replace", _boom)

    with pytest.raises(CleanroomException) as raised:
        service.register_produced_asset(
            "asset-produced-locked", provenance=_provenance(), target_root_id="out_main"
        )

    assert raised.value.status_code == 503
    assert raised.value.code == "PROVENANCE_SIDECAR_WRITE_FAILED"
    assert raised.value.__cause__ is None
    assert service.get_asset("asset-produced-locked")["provenance"] == BASE_PROVENANCE
    assert list((output_root / "provenance").glob("*.tmp")) == []


# ---------------------------------------------------------------------------
# QIN-440-followup：产出根/源素材根配置的严格度（拒绝空串与相对路径）
# ---------------------------------------------------------------------------


@pytest.mark.parametrize("bad_root", ["", "   ", "relative-output", "./output"])
def test_non_absolute_or_empty_root_is_rejected(
    tmp_path: Path, local_root: str, monkeypatch: pytest.MonkeyPatch, bad_root: str
):
    """空/空白/相对路径不得被 resolve() 落到进程工作目录。"""
    monkeypatch.chdir(tmp_path)
    service = AssetRegistryService()

    with pytest.raises(CleanroomException) as raised:
        service.configure_produced_roots({"out_main": bad_root})

    _assert_failure(raised.value, 400, "UNKNOWN_TARGET_ROOT", local_root)
    assert raised.value.extra.get("root_id") == "out_main"
    # 被拒绝的配置不生效，产物回写继续失败关闭，且 CWD 未被写入。
    with pytest.raises(CleanroomException) as not_configured:
        service.register_produced_asset(
            "asset-produced-bad-root",
            provenance=_provenance(),
            target_root_id="out_main",
        )
    assert not_configured.value.code == "UNKNOWN_TARGET_ROOT"
    assert list(tmp_path.iterdir()) == []


def test_source_roots_are_equally_strict(tmp_path: Path, local_root: str):
    """源素材根同样拒绝相对路径，且合法产出根不得被部分应用。"""
    output_root = tmp_path / "produced-output"
    output_root.mkdir()
    service = AssetRegistryService()

    with pytest.raises(CleanroomException) as raised:
        service.configure_produced_roots(
            {"out_main": output_root}, source_roots={"src_main": "relative-source"}
        )

    _assert_failure(raised.value, 400, "UNKNOWN_TARGET_ROOT", local_root)
    assert raised.value.extra.get("root_id") == "src_main"
    with pytest.raises(CleanroomException) as not_configured:
        service.register_produced_asset(
            "asset-produced-src-bad", provenance=_provenance(), target_root_id="out_main"
        )
    assert not_configured.value.code == "UNKNOWN_TARGET_ROOT"
    assert list(output_root.iterdir()) == []


@pytest.mark.parametrize("root_id", ["", "   "])
def test_blank_root_id_is_rejected(tmp_path: Path, root_id: str):
    service = AssetRegistryService()

    with pytest.raises(CleanroomException) as raised:
        service.configure_produced_roots({root_id: tmp_path})

    assert raised.value.status_code == 400
    assert raised.value.code == "INVALID_REQUEST"


def test_absolute_roots_still_configure(tmp_path: Path, local_root: str):
    """严格化不得误伤绝对路径（含字符串形式）。"""
    output_root = tmp_path / "produced-output"
    output_root.mkdir()
    service = AssetRegistryService()
    service.configure_produced_roots(
        {"out_main": str(output_root)}, source_roots={"src_main": tmp_path / "source"}
    )

    result = service.register_produced_asset(
        "asset-produced-abs", provenance=_provenance(), target_root_id="out_main"
    )

    assert result["target_root_id"] == "out_main"
    assert (output_root / "provenance" / "asset-produced-abs.json").is_file()
    _assert_no_absolute_paths(result, local_root)


# ---------------------------------------------------------------------------
# 2026-12-20 复审修复：SQLite 主库持久化、HTTP 鉴权路由、错误信封与原子幂等落盘
# ---------------------------------------------------------------------------


def test_produced_asset_persists_to_sqlite_and_survives_service_restart(
    tmp_path: Path, local_root: str
):
    """产物与来源链必须落入 asset_registry.sqlite3 主库，新实例冷读不丢失。"""
    output_root = tmp_path / "produced-output"
    output_root.mkdir()

    writer = AssetRegistryService()
    writer.configure_produced_roots({"out_main": output_root}, source_roots={})
    first = writer.register_produced_asset(
        "asset-produced-sqlite",
        provenance=_provenance(),
        target_root_id="out_main",
        metadata={"name": "EP01 成片", "kind": "video"},
    )
    _assert_no_absolute_paths(first, local_root)

    db_file = Path(os.environ["GW_DATA_DIR"]) / "asset_registry.sqlite3"
    assert db_file.is_file()

    # 模拟进程重启：全新 AssetRegistryService 实例无任何内存缓存，必须从 SQLite 冷读。
    restarted = AssetRegistryService()
    restarted.configure_produced_roots({"out_main": output_root}, source_roots={})

    cold_asset = restarted.get_asset("asset-produced-sqlite")
    assert cold_asset["provenance"] == BASE_PROVENANCE
    assert cold_asset["target_root_id"] == "out_main"

    chain = restarted.provenance_chain("asset-produced-sqlite")
    assert chain["asset_id"] == "asset-produced-sqlite"
    assert chain["provenance"] == BASE_PROVENANCE
    assert chain["target_root_id"] == "out_main"
    _assert_no_absolute_paths(chain, local_root)

    # 重启后同来源链重放幂等，不同来源链仍报 409 PROVENANCE_CONFLICT。
    replay = restarted.register_produced_asset(
        "asset-produced-sqlite",
        provenance=_provenance(),
        target_root_id="out_main",
    )
    assert replay["revision"] == first["revision"]
    with pytest.raises(CleanroomException) as conflict:
        restarted.register_produced_asset(
            "asset-produced-sqlite",
            provenance=_provenance(task_id="task-9999"),
            target_root_id="out_main",
        )
    assert conflict.value.status_code == 409
    assert conflict.value.code == "PROVENANCE_CONFLICT"


def test_http_produced_asset_writeback_and_provenance_chain_roundtrip(
    tmp_path: Path, local_root: str
):
    """HTTP 写回与反查端点需鉴权、写通 SQLite 主库，并识别主库已登记参考素材。"""
    output_root = tmp_path / "produced-output"
    output_root.mkdir()
    default_asset_registry_service.configure_produced_roots(
        {"out_main": output_root}, source_roots={}
    )
    try:
        with TestClient(create_app()) as client:
            # 1) 未认证一律 401；viewer 写回 403。
            unauth_post = client.post(
                "/api/asset-registry/assets/produced",
                json={
                    "asset_id": "asset-http-01",
                    "provenance": _provenance(),
                    "target_root_id": "out_main",
                },
            )
            assert unauth_post.status_code == 401
            unauth_get = client.get(
                "/api/asset-registry/assets/asset-http-01/provenance"
            )
            assert unauth_get.status_code == 401
            viewer_post = client.post(
                "/api/asset-registry/assets/produced",
                headers=AUTH_VIEWER,
                json={
                    "asset_id": "asset-http-01",
                    "provenance": _provenance(),
                    "target_root_id": "out_main",
                },
            )
            assert viewer_post.status_code == 403

            # 2) 通过真实素材导入端点向 SQLite 主库登记参考素材。
            imp = client.post(
                "/api/asset-registry/assets/import",
                headers=AUTH_EDITOR,
                json={"items": [{"name": "ref-shot.png", "kind": "image"}]},
            )
            assert imp.status_code == 200, imp.text
            known_ref_id = imp.json()["asset_ids"][0]

            # 3) 通过 HTTP 写回产物（引用主库真实素材 + 一个未登记素材）。
            prov = _provenance(reference_asset_ids=[known_ref_id, "asset-ref-missing"])
            created = client.post(
                "/api/asset-registry/assets/produced",
                headers=AUTH_EDITOR,
                json={
                    "asset_id": "asset-http-01",
                    "provenance": prov,
                    "target_root_id": "out_main",
                    "metadata": {"name": "HTTP 成片", "kind": "video"},
                },
            )
            assert created.status_code == 200, created.text
            body = created.json()
            assert body["asset_id"] == "asset-http-01"
            assert body["target_root_id"] == "out_main"
            assert body["sidecar_path"] == "provenance/asset-http-01.json"
            _assert_no_absolute_paths(body, local_root)

            # 4) 普通资产详情端点可直接从 SQLite 读回该产物。
            detail = client.get(
                "/api/asset-registry/assets/asset-http-01", headers=AUTH_EDITOR
            )
            assert detail.status_code == 200, detail.text
            assert detail.json()["asset"]["provenance"] == prov

            # 5) 清空内存缓存后通过 HTTP 反查来源链，主库参考素材 exists 必须为 True。
            default_asset_registry_service._assets.clear()
            chain_resp = client.get(
                "/api/asset-registry/assets/asset-http-01/provenance",
                headers=AUTH_EDITOR,
            )
            assert chain_resp.status_code == 200, chain_resp.text
            chain_body = chain_resp.json()
            assert chain_body["provenance"] == prov
            assert chain_body["references"] == [
                {"asset_id": known_ref_id, "exists": True},
                {"asset_id": "asset-ref-missing", "exists": False},
            ]
            _assert_no_absolute_paths(chain_body, local_root)

            # 6) 409 冲突与 404 未找到 / 无来源链。
            conflict = client.post(
                "/api/asset-registry/assets/produced",
                headers=AUTH_EDITOR,
                json={
                    "asset_id": "asset-http-01",
                    "provenance": _provenance(task_id="task-conflict"),
                    "target_root_id": "out_main",
                },
            )
            assert conflict.status_code == 409
            assert conflict.json()["detail"]["code"] == "PROVENANCE_CONFLICT"

            missing_asset = client.get(
                "/api/asset-registry/assets/asset-does-not-exist/provenance",
                headers=AUTH_EDITOR,
            )
            assert missing_asset.status_code == 404
            assert missing_asset.json()["detail"]["code"] == "ASSET_NOT_FOUND"

            no_prov = client.get(
                f"/api/asset-registry/assets/{known_ref_id}/provenance",
                headers=AUTH_EDITOR,
            )
            assert no_prov.status_code == 404
            assert no_prov.json()["detail"]["code"] == "PROVENANCE_NOT_FOUND"
    finally:
        default_asset_registry_service.configure_produced_roots({}, source_roots={})
        default_asset_registry_service._assets.clear()


def test_http_error_envelope_preserves_expose_extra_fields_without_path_leak(
    tmp_path: Path, local_root: str
):
    """ErrorEnvelope 与 HTTP 异常处理器必须保留受控错误字段且不泄露绝对路径。"""
    # 1) configure_produced_roots 非法路径：to_envelope() 保留 root_id。
    service = AssetRegistryService()
    with pytest.raises(CleanroomException) as bad_root_exc:
        service.configure_produced_roots({"out_bad": "relative-dir"})
    env_bad_root = bad_root_exc.value.to_envelope().model_dump(exclude_none=True)
    assert env_bad_root["detail"]["code"] == "UNKNOWN_TARGET_ROOT"
    assert env_bad_root["detail"]["root_id"] == "out_bad"
    _assert_no_absolute_paths(env_bad_root, local_root)

    # 2) HTTP 层 400 PROVENANCE_REQUIRED（invalid_fields）、400 UNKNOWN_TARGET_ROOT
    #    （target_root_id）与 503 PROVENANCE_SIDECAR_WRITE_FAILED（target_root_id/sidecar_path）。
    blocking_file = tmp_path / "not-a-dir"
    blocking_file.write_text("file-blocker", encoding="utf-8")
    default_asset_registry_service.configure_produced_roots(
        {"out_file": blocking_file}, source_roots={}
    )
    try:
        with TestClient(create_app()) as client:
            bad_prov = _provenance()
            bad_prov.pop("task_id")
            r_prov = client.post(
                "/api/asset-registry/assets/produced",
                headers=AUTH_EDITOR,
                json={
                    "asset_id": "asset-env-01",
                    "provenance": bad_prov,
                    "target_root_id": "out_file",
                },
            )
            assert r_prov.status_code == 400
            d_prov = r_prov.json()["detail"]
            assert d_prov["code"] == "PROVENANCE_REQUIRED"
            assert d_prov["invalid_fields"] == ["task_id"]
            _assert_no_absolute_paths(d_prov, local_root)

            r_root = client.post(
                "/api/asset-registry/assets/produced",
                headers=AUTH_EDITOR,
                json={
                    "asset_id": "asset-env-02",
                    "provenance": _provenance(),
                    "target_root_id": "out_missing",
                },
            )
            assert r_root.status_code == 400
            d_root = r_root.json()["detail"]
            assert d_root["code"] == "UNKNOWN_TARGET_ROOT"
            assert d_root["target_root_id"] == "out_missing"
            _assert_no_absolute_paths(d_root, local_root)

            r_io = client.post(
                "/api/asset-registry/assets/produced",
                headers=AUTH_EDITOR,
                json={
                    "asset_id": "asset-env-03",
                    "provenance": _provenance(),
                    "target_root_id": "out_file",
                },
            )
            assert r_io.status_code == 503
            d_io = r_io.json()["detail"]
            assert d_io["code"] == "PROVENANCE_SIDECAR_WRITE_FAILED"
            assert d_io["target_root_id"] == "out_file"
            assert d_io["sidecar_path"] == "provenance/asset-env-03.json"
            _assert_no_absolute_paths(d_io, local_root)
    finally:
        default_asset_registry_service.configure_produced_roots({}, source_roots={})
        default_asset_registry_service._assets.clear()


def test_idempotent_replay_skips_redundant_sidecar_overwrite(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
):
    """幂等重放时已有 sidecar 内容一致，必须跳过覆盖写入。"""
    output_root = tmp_path / "produced-output"
    output_root.mkdir()
    service = AssetRegistryService()
    service.configure_produced_roots({"out_main": output_root}, source_roots={})

    first = service.register_produced_asset(
        "asset-idempotent-skip",
        provenance=_provenance(),
        target_root_id="out_main",
    )
    sidecar = output_root / "provenance" / "asset-idempotent-skip.json"
    assert sidecar.is_file()
    before_stat = sidecar.stat()

    def _fail_if_rewritten(*_args, **_kwargs):
        raise AssertionError("幂等重放不应重复覆盖已有且内容一致的 sidecar")

    monkeypatch.setattr(os, "replace", _fail_if_rewritten)

    second = service.register_produced_asset(
        "asset-idempotent-skip",
        provenance=_provenance(),
        target_root_id="out_main",
    )
    assert second["revision"] == first["revision"]
    assert sidecar.stat().st_mtime_ns == before_stat.st_mtime_ns
    assert list((output_root / "provenance").glob("*.tmp")) == []


def test_sidecar_write_is_atomic_and_cleans_up_temp_file_on_replace_error(
    tmp_path: Path, local_root: str, monkeypatch: pytest.MonkeyPatch
):
    """首次写入必须经同目录临时文件 + fsync + os.replace，失败时清理临时文件且不入库。"""
    output_root = tmp_path / "produced-output"
    output_root.mkdir()
    service = AssetRegistryService()
    service.configure_produced_roots({"out_main": output_root}, source_roots={})

    calls: list[str] = []
    real_fsync = os.fsync
    real_replace = os.replace

    def _tracked_fsync(fd: int):
        calls.append("fsync")
        return real_fsync(fd)

    def _tracked_replace(src, dst):
        assert Path(src).parent == Path(dst).parent
        calls.append("replace")
        return real_replace(src, dst)

    monkeypatch.setattr(os, "fsync", _tracked_fsync)
    monkeypatch.setattr(os, "replace", _tracked_replace)

    service.register_produced_asset(
        "asset-atomic-ok", provenance=_provenance(), target_root_id="out_main"
    )
    assert "fsync" in calls
    assert "replace" in calls
    assert list((output_root / "provenance").glob("*.tmp")) == []

    # 模拟 os.replace 失败：临时文件必须被清理，且 SQLite 主库不留条目。
    def _failing_replace(src, dst):
        raise OSError(f"replace failed: {src} -> {dst}")

    monkeypatch.setattr(os, "replace", _failing_replace)

    with pytest.raises(CleanroomException) as raised:
        service.register_produced_asset(
            "asset-atomic-fail", provenance=_provenance(), target_root_id="out_main"
        )
    _assert_failure(raised.value, 503, "PROVENANCE_SIDECAR_WRITE_FAILED", local_root)
    assert list((output_root / "provenance").glob("*.tmp")) == []
    assert not (output_root / "provenance" / "asset-atomic-fail.json").exists()
    with pytest.raises(CleanroomException) as missing:
        AssetRegistryService().get_asset("asset-atomic-fail")
    assert missing.value.code == "ASSET_NOT_FOUND"
