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

"""Explicit setup command for the default local shot embedding model."""

from __future__ import annotations

import argparse
import sys
from pathlib import Path
from tempfile import TemporaryDirectory

from gw.asset_registry.embedder import (
    DEFAULT_MODEL_ID,
    DEFAULT_REVISION,
    EmbeddingUnavailableError,
    download_model_weights,
)
from gw.core.runtime_paths import (
    MODE_PROD,
    MODE_TEST,
    RuntimePathError,
    resolve_runtime_paths,
)
from gw.core.storage import (
    DataDirLockedError,
    acquire_data_dir_lock,
    release_data_dir_lock,
)


def _complete(snapshot: Path) -> bool:
    # The CLI installs the runtime's Chinese-CLIP model, including its tokenizer.
    return all(
        (snapshot / filename).is_file()
        for filename in ("config.json", "preprocessor_config.json", "vocab.txt")
    ) and any(
        (snapshot / filename).is_file()
        for filename in ("pytorch_model.bin", "model.safetensors")
    )


def _prefetch(data_root: Path) -> Path:
    try:
        from huggingface_hub import snapshot_download
    except ImportError as exc:
        raise EmbeddingUnavailableError(
            "缺少 huggingface-hub；请安装 requirements-embedding.lock"
        ) from exc

    cache = data_root / "models" / "embeddings"
    try:
        snapshot = Path(snapshot_download(
            repo_id=DEFAULT_MODEL_ID,
            revision=DEFAULT_REVISION,
            cache_dir=str(cache),
            local_files_only=True,
        ))
    except OSError:
        pass  # This instance has no cached revision yet.
    else:
        if _complete(snapshot):
            return snapshot

    cache.mkdir(parents=True, exist_ok=True)
    with TemporaryDirectory(prefix=".prefetch-", dir=cache) as temp:
        staging = Path(temp)
        snapshot = download_model_weights(data_root=staging)
        model_dir = snapshot.parent.parent
        if not _complete(snapshot):
            raise EmbeddingUnavailableError(f"下载的模型权重不完整: {DEFAULT_MODEL_ID}")
        target = cache / model_dir.name
        # HF snapshots refer to sibling blobs by relative path. Publish those
        # together, only after the download has completed in staging.
        backup = staging / "previous-cache"
        if target.exists():
            target.rename(backup)
        try:
            model_dir.rename(target)
        except OSError:
            if backup.exists():
                backup.rename(target)
            raise
        return target / snapshot.relative_to(model_dir)


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description="安装阶段显式预取本地镜头向量模型")
    modes = parser.add_mutually_exclusive_group()
    modes.add_argument("--prod", action="store_const", const=MODE_PROD, dest="mode")
    modes.add_argument("--test", action="store_const", const=MODE_TEST, dest="mode")
    args = parser.parse_args(argv)
    try:
        data_root = resolve_runtime_paths(args.mode).data_root
        acquire_data_dir_lock(data_root)
        try:
            snapshot = _prefetch(data_root)
        finally:
            release_data_dir_lock(data_root)
    except (EmbeddingUnavailableError, RuntimePathError, DataDirLockedError, OSError) as exc:
        print(f"模型权重预取失败: {exc}", file=sys.stderr)
        return 1
    print(f"模型权重预取完成: {DEFAULT_MODEL_ID}@{snapshot.name}")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
