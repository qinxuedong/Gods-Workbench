# -*- coding: utf-8 -*-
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

"""QIN-788：映射盘素材根下文档正文读取 403 修复与安全边界回归测试。

覆盖：
1. AC1：映射盘素材根经 Path.resolve() 展开为 UNC 时，CSV/MD/TXT 正文读取（含 UTF-8 BOM）
   通过单一受管解析入口返回 200，且写回保存与重建实例冷读正常；
2. AC2：不放宽 storage._same_path_namespace 安全校验；符号链接逃逸、../ 路径穿越、
   已移除（removed）来源根、未挂载存储根仍严格返回 403，且不回显真实本地路径。
"""

from __future__ import annotations

import ntpath
import os
import tempfile
from pathlib import Path, PureWindowsPath
from typing import Any

import pytest
from fastapi.testclient import TestClient

from gw.api.app import create_app
from gw.asset_library import repository as library_repo
from gw.asset_registry import repository as registry_repo
from gw.core import storage
from gw.core.errors import CleanroomException

EDITOR = {"Authorization": "Bearer cleanroom-test", "X-User-Role": "editor"}
UNC_PREFIX = r"\\nas-share\mapped-assets"


class _SimulatedUNCPath:
    """模拟 Windows 映射盘 Path.resolve() 展开为 UNC 的路径对象。

    - ``str()`` 返回 UNC 拼写（``\\\\nas-share\\mapped-assets\\...``），触发真实
      ``ntpath.splitdrive`` 与 ``storage._same_path_namespace`` 校验；
    - 实际文件 I/O 委托给 ``tmp_path`` 下的真实隔离文件，跨平台可稳定运行。
    """

    def __init__(self, real_path: Path, real_root: Path, unc_root: str = UNC_PREFIX) -> None:
        self._real = real_path
        self._real_root = real_root
        self._unc_root = unc_root.rstrip("\\/")
        rel = real_path.relative_to(real_root)
        if str(rel) == ".":
            self._unc_str = self._unc_root
        else:
            self._unc_str = self._unc_root + "\\" + "\\".join(rel.parts)
        self._pure = PureWindowsPath(self._unc_str)

    def __str__(self) -> str:
        return self._unc_str

    def __repr__(self) -> str:
        return f"_SimulatedUNCPath({self._unc_str!r})"

    def __fspath__(self) -> str:
        return os.fspath(self._real)

    def __eq__(self, other: object) -> bool:
        if isinstance(other, _SimulatedUNCPath):
            return ntpath.normcase(self._unc_str) == ntpath.normcase(other._unc_str)
        if isinstance(other, (Path, PureWindowsPath)):
            return ntpath.normcase(self._unc_str) == ntpath.normcase(str(other))
        return NotImplemented

    def __hash__(self) -> int:
        return hash(ntpath.normcase(self._unc_str))

    @property
    def parts(self) -> tuple[str, ...]:
        return self._pure.parts

    @property
    def anchor(self) -> str:
        return self._pure.anchor

    @property
    def name(self) -> str:
        return self._real.name

    @property
    def suffix(self) -> str:
        return self._real.suffix

    @property
    def parent(self) -> _SimulatedUNCPath | Path:
        if self._real == self._real_root:
            return self._real.parent
        return _SimulatedUNCPath(self._real.parent, self._real_root, self._unc_root)

    def relative_to(self, other: Any) -> Path:
        if isinstance(other, _SimulatedUNCPath):
            return self._real.relative_to(other._real)
        other_pure = PureWindowsPath(str(other))
        return Path(*self._pure.relative_to(other_pure).parts)

    def is_relative_to(self, other: Any) -> bool:
        try:
            self.relative_to(other)
            return True
        except ValueError:
            return False

    def resolve(self, strict: bool = False) -> _SimulatedUNCPath:
        if strict and not self._real.exists():
            raise FileNotFoundError(self._unc_str)
        return self

    def is_absolute(self) -> bool:
        return True

    def is_file(self) -> bool:
        return self._real.is_file()

    def is_dir(self) -> bool:
        return self._real.is_dir()

    def exists(self) -> bool:
        return self._real.exists()

    def stat(self, *args: Any, **kwargs: Any) -> os.stat_result:
        return self._real.stat(*args, **kwargs)

    def lstat(self) -> os.stat_result:
        return self._real.lstat()

    def open(self, *args: Any, **kwargs: Any):
        return self._real.open(*args, **kwargs)

    def read_bytes(self) -> bytes:
        return self._real.read_bytes()

    def read_text(self, *args: Any, **kwargs: Any) -> str:
        return self._real.read_text(*args, **kwargs)


def _install_mapped_drive_unc_resolve(
    monkeypatch: pytest.MonkeyPatch, mapped_root: Path
) -> None:
    """将 mapped_root 及其子路径的 Path.resolve() 模拟为展开后的 UNC 路径。"""
    original_resolve = Path.resolve
    original_lstat = Path.lstat
    original_is_absolute = Path.is_absolute
    original_mkstemp = tempfile.mkstemp
    original_is_network_path = storage._is_network_path
    real_root = original_resolve(mapped_root)
    mapped_root_abs = mapped_root.absolute()
    mapped_root_norm = ntpath.normcase(str(mapped_root_abs))

    def _is_mapped_network(raw: str) -> bool:
        norm = ntpath.normcase(str(raw or ""))
        if norm == mapped_root_norm or norm.startswith(mapped_root_norm + "\\") or norm.startswith(mapped_root_norm + "/"):
            return True
        return original_is_network_path(raw)

    def _resolve_with_unc(self: Path, strict: bool = False):
        if ntpath.normcase(str(self)).startswith(ntpath.normcase(UNC_PREFIX)):
            suffix = str(self)[len(UNC_PREFIX) :].lstrip("\\/")
            backing = real_root / Path(*suffix.split("\\")) if suffix else real_root
            if strict and not backing.exists():
                raise FileNotFoundError(str(self))
            return _SimulatedUNCPath(backing, real_root)
        resolved = original_resolve(self, strict=strict)
        try:
            resolved.relative_to(real_root)
        except ValueError:
            return resolved
        # 仅当原始路径来自 mapped_root 命名空间时展开为 UNC
        try:
            self.absolute().relative_to(mapped_root_abs)
        except ValueError:
            return resolved
        return _SimulatedUNCPath(resolved, real_root)

    def _lstat_no_smb(self: Path):
        if ntpath.normcase(str(self)).startswith(ntpath.normcase(UNC_PREFIX)):
            suffix = str(self)[len(UNC_PREFIX) :].lstrip("\\/")
            backing = real_root / Path(*suffix.split("\\")) if suffix else real_root
            return original_lstat(backing)
        return original_lstat(self)

    def _mkstemp_mapped(*args: Any, **kwargs: Any):
        directory = kwargs.get("dir")
        if isinstance(directory, str) and ntpath.normcase(directory).startswith(
            ntpath.normcase(UNC_PREFIX)
        ):
            suffix = directory[len(UNC_PREFIX) :].lstrip("\\/")
            kwargs["dir"] = str(real_root / Path(*suffix.split("\\"))) if suffix else str(real_root)
        return original_mkstemp(*args, **kwargs)

    def _is_absolute_with_unc(self: Path) -> bool:
        if ntpath.normcase(str(self)).startswith(ntpath.normcase(UNC_PREFIX)):
            return True
        return original_is_absolute(self)

    monkeypatch.setattr(storage, "_is_network_path", _is_mapped_network)
    monkeypatch.setattr(Path, "is_absolute", _is_absolute_with_unc)
    monkeypatch.setattr(Path, "resolve", _resolve_with_unc)
    monkeypatch.setattr(Path, "lstat", _lstat_no_smb)
    monkeypatch.setattr(tempfile, "mkstemp", _mkstemp_mapped)


def _register_mapped_doc(
    asset_id: str,
    *,
    name: str,
    relpath: str,
    root_id: str,
    extra: dict[str, Any] | None = None,
) -> None:
    state = registry_repo.state()
    raw = state.read()
    record = registry_repo._plain_asset(
        asset_id,
        name,
        "document",
        display_path=relpath,
        relative_path=relpath,
        root_id=root_id,
        storage_root_id=root_id,
        canonical_relpath=relpath.replace("\\", "/").lower(),
    )
    if extra:
        record.update(extra)
    raw["assets"][asset_id] = record
    state.write(raw)
    registry_repo.invalidate_removed_roots_cache()


def test_qin788_mapped_drive_documents_read_write_and_cold_reload(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    """AC1：映射盘根展开为 UNC 时，CSV/MD/TXT（含 UTF-8 BOM）200 读取、写回并冷读通过。"""
    mapped_root = tmp_path / "mapped-root"
    docs_dir = mapped_root / "docs"
    docs_dir.mkdir(parents=True)

    csv_file = docs_dir / "shots.csv"
    csv_bytes = "shot,title\nSC01_SH001,开场镜头\n".encode()
    csv_file.write_bytes(csv_bytes)

    md_file = docs_dir / "outline.md"
    md_bytes = "# 第一集大纲\n\n主角登场。\n".encode()
    md_file.write_bytes(md_bytes)

    txt_file = docs_dir / "bom_note.txt"
    txt_bytes = b"\xef\xbb\xbf" + "带 BOM 的剧本文档\n第二行".encode()
    txt_file.write_bytes(txt_bytes)

    monkeypatch.setenv("GW_ALLOWED_ROOTS", str(mapped_root))
    monkeypatch.setenv("GW_DATA_DIR", str(tmp_path / "data"))
    root_id = storage.root_identity_id(mapped_root)

    _install_mapped_drive_unc_resolve(monkeypatch, mapped_root)

    # 先验证安全边界本身未放宽：直接将展开后的 UNC 字符串无 root_id 喂给 resolve_within_roots 仍 403
    unc_resolved = csv_file.resolve()
    assert str(unc_resolved).startswith(UNC_PREFIX)
    assert not storage._same_path_namespace(str(unc_resolved), mapped_root)
    with pytest.raises(CleanroomException) as direct_exc:
        storage.resolve_within_roots(str(unc_resolved))
    assert direct_exc.value.status_code == 403
    assert direct_exc.value.code == "PATH_OUTSIDE_ALLOWED_ROOTS"

    with TestClient(create_app()) as client:
        _register_mapped_doc("doc_csv", name="shots.csv", relpath="docs/shots.csv", root_id=root_id)
        _register_mapped_doc("doc_md", name="outline.md", relpath="docs/outline.md", root_id=root_id)
        _register_mapped_doc("doc_txt", name="bom_note.txt", relpath="docs/bom_note.txt", root_id=root_id)

        r_csv = client.get("/api/asset-content", headers=EDITOR, params={"asset_id": "doc_csv"})
        assert r_csv.status_code == 200, r_csv.text
        assert r_csv.json()["content"] == "shot,title\nSC01_SH001,开场镜头\n"

        r_md = client.get("/api/asset-content", headers=EDITOR, params={"asset_id": "doc_md"})
        assert r_md.status_code == 200, r_md.text
        assert r_md.json()["content"] == "# 第一集大纲\n\n主角登场。\n"

        r_txt = client.get("/api/asset-content", headers=EDITOR, params={"asset_id": "doc_txt"})
        assert r_txt.status_code == 200, r_txt.text
        txt_payload = r_txt.json()
        assert txt_payload["content"] == "带 BOM 的剧本文档\n第二行"
        assert txt_payload["encoding"] == "utf-8"

        # 写回保存走同一 _content_path，保持原 UTF-8 BOM 并真实落盘
        updated_text = "带 BOM 的剧本文档\n已修改第二行"
        patched = client.patch(
            "/api/asset-content",
            headers=EDITOR,
            json={
                "asset_id": "doc_txt",
                "content": updated_text,
                "expected_version": txt_payload["expected_version"],
            },
        )
        assert patched.status_code == 200, patched.text
        patched_payload = patched.json()
        assert txt_file.read_bytes() == b"\xef\xbb\xbf" + updated_text.encode()

        # 版本恢复走同一 _content_path，可恢复回最初版本并保持原 UTF-8 BOM
        history_version_id = patched_payload["history_version_id"]
        assert history_version_id
        restored = client.post(
            f"/api/asset-content/versions/{history_version_id}/restore",
            headers=EDITOR,
            json={
                "asset_id": "doc_txt",
                "expected_version": patched_payload["expected_version"],
            },
        )
        assert restored.status_code == 200, restored.text
        assert txt_file.read_bytes() == txt_bytes

        # 再次写回以便验证冷读拿到最新落盘正文
        final_text = "带 BOM 的剧本文档\n恢复后再保存"
        patched_again = client.patch(
            "/api/asset-content",
            headers=EDITOR,
            json={
                "asset_id": "doc_txt",
                "content": final_text,
                "expected_version": restored.json()["expected_version"],
            },
        )
        assert patched_again.status_code == 200, patched_again.text
        assert txt_file.read_bytes() == b"\xef\xbb\xbf" + final_text.encode()

    # 外部直接调用 get_content / set_content 不传 verified_path 时仍严格 403
    with pytest.raises(CleanroomException) as raw_get_exc:
        library_repo.get_content("doc_csv", str(unc_resolved))
    assert raw_get_exc.value.status_code == 403
    assert raw_get_exc.value.code == "PATH_OUTSIDE_ALLOWED_ROOTS"

    with pytest.raises(CleanroomException) as raw_set_exc:
        library_repo.set_content("doc_csv", "blocked", str(unc_resolved), "sha256:0")
    assert raw_set_exc.value.status_code == 403
    assert raw_set_exc.value.code == "PATH_OUTSIDE_ALLOWED_ROOTS"

    # 重建应用实例冷读仍返回 200 及最新正文
    with TestClient(create_app()) as cold_client:
        cold = cold_client.get("/api/asset-content", headers=EDITOR, params={"asset_id": "doc_txt"})
        assert cold.status_code == 200, cold.text
        assert cold.json()["content"] == final_text


def test_qin788_security_boundaries_strict_403_and_404(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    """AC2：符号链接逃逸、../ 穿越、已移除根、未挂载根严格 403；缺失文件 404 且不泄漏真实路径。"""
    allowed_root = tmp_path / "allowed"
    allowed_root.mkdir()
    outside_dir = tmp_path / "outside"
    outside_dir.mkdir()
    outside_secret = outside_dir / "secret.txt"
    outside_secret.write_text("机密内容", encoding="utf-8")

    valid_doc = allowed_root / "ok.md"
    valid_doc.write_text("正常文档", encoding="utf-8")

    monkeypatch.setenv("GW_ALLOWED_ROOTS", str(allowed_root))
    monkeypatch.setenv("GW_DATA_DIR", str(tmp_path / "data"))
    root_id = storage.root_identity_id(allowed_root)

    with TestClient(create_app()) as client:
        # 1. ../ 路径穿越 -> 403
        _register_mapped_doc(
            "doc_traversal",
            name="secret.txt",
            relpath="../outside/secret.txt",
            root_id=root_id,
        )
        r_trav = client.get("/api/asset-content", headers=EDITOR, params={"asset_id": "doc_traversal"})
        assert r_trav.status_code == 403, r_trav.text
        assert r_trav.json()["detail"]["code"] == "PATH_OUTSIDE_ALLOWED_ROOTS"
        assert str(outside_secret) not in r_trav.text

        # 2. 已移除（removed）来源根 -> 403
        _register_mapped_doc(
            "doc_removed_root",
            name="ok.md",
            relpath="ok.md",
            root_id=root_id,
            extra={"root_availability": "removed"},
        )
        r_removed = client.get(
            "/api/asset-content", headers=EDITOR, params={"asset_id": "doc_removed_root"}
        )
        assert r_removed.status_code == 403, r_removed.text
        assert r_removed.json()["detail"]["code"] == "PATH_OUTSIDE_ALLOWED_ROOTS"
        assert str(allowed_root) not in r_removed.text

        # 3. 未挂载存储根（root_id 不在当前允许根集合内） -> 403
        _register_mapped_doc(
            "doc_unmounted_root",
            name="ok.md",
            relpath="ok.md",
            root_id="root_unmounted_missing_0001",
        )
        r_unmounted = client.get(
            "/api/asset-content", headers=EDITOR, params={"asset_id": "doc_unmounted_root"}
        )
        assert r_unmounted.status_code == 403, r_unmounted.text
        assert r_unmounted.json()["detail"]["code"] == "PATH_OUTSIDE_ALLOWED_ROOTS"

        # 4. 允许根内缺失文件 -> 404 FILE_NOT_FOUND
        _register_mapped_doc(
            "doc_missing",
            name="missing.txt",
            relpath="missing.txt",
            root_id=root_id,
        )
        r_missing = client.get("/api/asset-content", headers=EDITOR, params={"asset_id": "doc_missing"})
        assert r_missing.status_code == 404, r_missing.text
        assert r_missing.json()["detail"]["code"] == "FILE_NOT_FOUND"

        # 5. 符号链接逃逸到允许根外 -> 403（若当前环境不允许建 symlink，则用目录外绝对解析模拟）
        escape_link = allowed_root / "escape_link.txt"
        symlink_created = False
        try:
            escape_link.symlink_to(outside_secret)
            symlink_created = True
        except OSError:
            symlink_created = False

        if symlink_created:
            _register_mapped_doc(
                "doc_symlink_escape",
                name="escape_link.txt",
                relpath="escape_link.txt",
                root_id=root_id,
            )
            r_sym = client.get(
                "/api/asset-content", headers=EDITOR, params={"asset_id": "doc_symlink_escape"}
            )
            assert r_sym.status_code == 403, r_sym.text
            assert r_sym.json()["detail"]["code"] == "PATH_OUTSIDE_ALLOWED_ROOTS"
            assert str(outside_secret) not in r_sym.text
        else:
            # Windows 非管理员无 SeCreateSymbolicLinkPrivilege 时，用受控 resolve 模拟符号链接指向根外
            fake_link = allowed_root / "fake_symlink.txt"
            fake_link.write_text("placeholder", encoding="utf-8")
            _register_mapped_doc(
                "doc_symlink_escape",
                name="fake_symlink.txt",
                relpath="fake_symlink.txt",
                root_id=root_id,
            )
            original_resolve = Path.resolve

            def _resolve_escape(self: Path, strict: bool = False):
                if self.name == "fake_symlink.txt":
                    return original_resolve(outside_secret, strict=strict)
                return original_resolve(self, strict=strict)

            monkeypatch.setattr(Path, "resolve", _resolve_escape)
            r_sym = client.get(
                "/api/asset-content", headers=EDITOR, params={"asset_id": "doc_symlink_escape"}
            )
            assert r_sym.status_code == 403, r_sym.text
            assert r_sym.json()["detail"]["code"] == "PATH_OUTSIDE_ALLOWED_ROOTS"
            assert str(outside_secret) not in r_sym.text
