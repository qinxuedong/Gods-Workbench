"""QIN-616c setup entry point and its Hugging Face cache boundary."""

from pathlib import Path
import sys
from types import ModuleType


MODEL_ID = "OFA-Sys/chinese-clip-vit-base-patch16"
MODEL_DIR = "models--OFA-Sys--chinese-clip-vit-base-patch16"
COMMIT = "a" * 40


def _fake_hub(monkeypatch, download):
    hub = ModuleType("huggingface_hub")
    hub.snapshot_download = download
    monkeypatch.setitem(sys.modules, "huggingface_hub", hub)


def _complete_snapshot(model_dir):
    snapshot = model_dir / "snapshots" / COMMIT
    snapshot.mkdir(parents=True)
    blobs = model_dir / "blobs"
    blobs.mkdir()
    (blobs / "weights").write_bytes(b"checkpoint")
    try:
        (snapshot / "pytorch_model.bin").symlink_to("../../blobs/weights")
    except OSError:  # Windows without symlink privileges uses ordinary files in HF cache.
        (snapshot / "pytorch_model.bin").write_bytes(b"checkpoint")
    for filename in ("config.json", "preprocessor_config.json", "vocab.txt"):
        (snapshot / filename).write_text("fixture", encoding="utf-8")
    (model_dir / "refs").mkdir()
    (model_dir / "refs" / "main").write_text(COMMIT, encoding="utf-8")
    return snapshot


def test_prefetch_populates_the_empty_runtime_cache(monkeypatch, tmp_path, capsys):
    from gw.asset_registry.prefetch_weights import main

    data_root = tmp_path / "gw-data"
    cache = data_root / "models" / "embeddings"
    calls = []

    def download(*, repo_id, revision, cache_dir, local_files_only, **_):
        assert repo_id == MODEL_ID
        assert revision == "main"
        if local_files_only:
            raise OSError("empty cache")
        assert not (cache / MODEL_DIR).exists()
        calls.append(revision)
        return str(_complete_snapshot(Path(cache_dir) / MODEL_DIR))

    _fake_hub(monkeypatch, download)
    assert main(["--test"]) == 0
    assert calls == ["main"]
    assert (cache / MODEL_DIR / "snapshots" / COMMIT / "pytorch_model.bin").read_bytes() == b"checkpoint"
    assert (cache / MODEL_DIR / "refs" / "main").read_text(encoding="utf-8") == COMMIT
    assert "预取完成" in capsys.readouterr().out


def test_same_revision_uses_only_the_complete_local_cache(monkeypatch, tmp_path):
    from gw.asset_registry.prefetch_weights import main

    cache = tmp_path / "gw-data" / "models" / "embeddings"
    snapshot = _complete_snapshot(cache / MODEL_DIR)
    before = (snapshot / "pytorch_model.bin").stat()

    def download(*, repo_id, revision, cache_dir, local_files_only, **_):
        assert local_files_only, "已预取的同一 revision 不应联网"
        assert (repo_id, revision, cache_dir) == (MODEL_ID, "main", str(cache))
        return str(snapshot)

    _fake_hub(monkeypatch, download)
    assert main(["--test"]) == 0
    assert (snapshot / "pytorch_model.bin").stat().st_mtime_ns == before.st_mtime_ns


def test_failed_download_reports_nonzero_without_publishing_partial_cache(
    monkeypatch, tmp_path, capsys,
):
    from gw.asset_registry.prefetch_weights import main

    cache = tmp_path / "gw-data" / "models" / "embeddings"

    def download(*, cache_dir, local_files_only, **_):
        if local_files_only:
            raise OSError("empty cache")
        partial = Path(cache_dir) / MODEL_DIR / "blobs" / "weights.incomplete"
        partial.parent.mkdir(parents=True)
        partial.write_bytes(b"partial download")
        raise OSError("network unreachable")

    _fake_hub(monkeypatch, download)
    assert main(["--test"]) == 1
    output = capsys.readouterr()
    assert "模型权重下载失败" in output.err
    assert MODEL_ID in output.err
    assert output.out == ""
    assert list(cache.iterdir()) == []


def test_incomplete_successful_download_is_not_published(monkeypatch, tmp_path, capsys):
    from gw.asset_registry.prefetch_weights import main

    cache = tmp_path / "gw-data" / "models" / "embeddings"

    def download(*, cache_dir, local_files_only, **_):
        if local_files_only:
            raise OSError("empty cache")
        snapshot = _complete_snapshot(Path(cache_dir) / MODEL_DIR)
        (snapshot / "vocab.txt").unlink()
        return str(snapshot)

    _fake_hub(monkeypatch, download)
    assert main(["--test"]) == 1
    assert "模型权重不完整" in capsys.readouterr().err
    assert list(cache.iterdir()) == []


def test_failed_repair_preserves_an_existing_cache(monkeypatch, tmp_path, capsys):
    from gw.asset_registry.prefetch_weights import main

    cache = tmp_path / "gw-data" / "models" / "embeddings"
    snapshot = _complete_snapshot(cache / MODEL_DIR)
    (snapshot / "vocab.txt").unlink()

    def download(*, local_files_only, **_):
        if local_files_only:
            return str(snapshot)
        raise OSError("network unreachable")

    _fake_hub(monkeypatch, download)
    assert main(["--test"]) == 1
    assert "模型权重下载失败" in capsys.readouterr().err
    assert list(cache.iterdir()) == [cache / MODEL_DIR]
    assert (snapshot / "pytorch_model.bin").read_bytes() == b"checkpoint"
