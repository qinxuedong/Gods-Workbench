"""QIN-690：root_facets 完整结果缓存的版本隔离、single-flight 与副本语义。"""

from __future__ import annotations

import threading
from concurrent.futures import Future
from contextlib import contextmanager
from types import SimpleNamespace

import pytest

from gw.asset_registry import index_jobs, repository
from gw.core import storage
from gw.core.asset_visibility import asset_owner_key, current_auth_context
from gw.projects_hub.service import default_projects_service
from gw.settings.service import default_storage_settings_service


@pytest.fixture(autouse=True)
def _clear_facet_caches():
    index_jobs.invalidate_root_facets_cache()
    yield
    index_jobs.invalidate_root_facets_cache()


def _fake_project_operation(revision):
    @contextmanager
    def operation():
        yield None, {"revision": revision}, None

    return operation


def test_root_facets_cache_key_isolates_revisions_principal_and_role(monkeypatch):
    context = SimpleNamespace(identity_domain="local", subject="owner-a", role="editor")
    token = current_auth_context.set(context)
    state = {"registry": 11, "storage": 3, "roots": 4, "projects": 7}
    monkeypatch.setattr(repository, "readonly_registry_snapshot", lambda: {"revision": state["registry"]})
    monkeypatch.setattr(default_storage_settings_service, "get_snapshot", lambda: SimpleNamespace(revision=state["storage"]))
    monkeypatch.setattr(storage, "_allowed_roots_state", lambda: {"revision": state["roots"]})
    monkeypatch.setattr(
        type(default_projects_service),
        "_operation",
        lambda _self: _fake_project_operation(state["projects"])(),
    )
    try:
        baseline = index_jobs._root_facets_result_cache_key()
        assert baseline == (11, 3, 4, asset_owner_key(context), "editor", 7)

        for field in ("registry", "storage", "roots", "projects"):
            state[field] += 1
            monkeypatch.setattr(
                type(default_projects_service),
                "_operation",
                lambda _self: _fake_project_operation(state["projects"])(),
            )
            assert index_jobs._root_facets_result_cache_key() != baseline, f"{field} revision must partition the cache"
            state[field] -= 1
            monkeypatch.setattr(
                type(default_projects_service),
                "_operation",
                lambda _self: _fake_project_operation(state["projects"])(),
            )

        current_auth_context.set(SimpleNamespace(identity_domain="local", subject="owner-b", role="editor"))
        assert index_jobs._root_facets_result_cache_key() != baseline
        current_auth_context.set(SimpleNamespace(identity_domain="local", subject="owner-a", role="admin"))
        assert index_jobs._root_facets_result_cache_key() != baseline
    finally:
        current_auth_context.reset(token)


def test_root_facets_returns_deep_copies_from_five_second_cache(monkeypatch):
    monkeypatch.setattr(repository, "readonly_registry_snapshot", lambda: {"revision": 1})
    monkeypatch.setattr(index_jobs, "_root_facets_result_cache_key", lambda raw=None: (1, 1, 1, "owner", "editor", 1))
    now = [100.0]
    monkeypatch.setattr(index_jobs.time, "monotonic", lambda: now[0])
    calls = 0

    def build(_raw=None):
        nonlocal calls
        calls += 1
        return [{"id": "root-a", "aliases": ["root-a"], "count": calls}]

    monkeypatch.setattr(index_jobs, "_root_facets_uncached", build)
    first = index_jobs.root_facets()
    first[0]["aliases"].append("poison")
    second = index_jobs.root_facets()
    now[0] = 106.0
    third = index_jobs.root_facets()

    assert calls == 2
    assert second == [{"id": "root-a", "aliases": ["root-a"], "count": 1}]
    assert third == [{"id": "root-a", "aliases": ["root-a"], "count": 2}]


def test_root_facets_cache_tracks_external_root_snapshot_changes(monkeypatch):
    monkeypatch.setattr(repository, "readonly_registry_snapshot", lambda: {"revision": 1})
    monkeypatch.setattr(index_jobs, "_root_facets_result_cache_key", lambda raw=None: (1, 1, 1, "owner", "editor", 1))
    source_snapshot = ["online"]
    monkeypatch.setattr(index_jobs, "_root_facets_cache_key", lambda: source_snapshot[0])
    calls = 0

    def build(_raw=None):
        nonlocal calls
        calls += 1
        return [{"id": "root-a", "availability": source_snapshot[0]}]

    monkeypatch.setattr(index_jobs, "_root_facets_uncached", build)
    assert index_jobs.root_facets() == [{"id": "root-a", "availability": "online"}]
    source_snapshot[0] = "offline"
    assert index_jobs.root_facets() == [{"id": "root-a", "availability": "offline"}]
    assert calls == 2


@pytest.mark.parametrize("change", ("mount", "unmount", "visibility"))
def test_root_facets_recomputes_immediately_after_root_changes(tmp_path, monkeypatch, change):
    context = SimpleNamespace(identity_domain="local", subject="owner-root-change", role="editor")
    token = current_auth_context.set(context)
    data_root = tmp_path / "runtime"
    data_root.mkdir()
    root_a = tmp_path / "root-a"
    root_b = tmp_path / "root-b"
    root_a.mkdir()
    root_b.mkdir()
    roots = [{"id": "root-a", "path": str(root_a), "active": True}]
    if change == "unmount":
        roots.append({"id": "root-b", "path": str(root_b), "active": True})
    state = {
        "registry": {"revision": 8, "root_aliases": {}, "purging_roots": {}},
        "settings": {"revision": 2, "dirs": {}, "extra_local_entries": []},
        "allowed_roots": {"revision": 3, "roots": roots},
        "projects": 5,
    }
    monkeypatch.setattr(repository, "readonly_registry_snapshot", lambda: state["registry"])
    monkeypatch.setattr(
        default_storage_settings_service,
        "get_snapshot",
        lambda: SimpleNamespace(revision=state["settings"]["revision"]),
    )
    monkeypatch.setattr(default_storage_settings_service._state, "read", lambda: state["settings"])
    monkeypatch.setattr(storage, "_allowed_roots_state", lambda: state["allowed_roots"])
    monkeypatch.setattr(storage, "data_root", lambda: str(data_root))
    monkeypatch.setattr(storage, "_run_bounded_mount_call", lambda callback, _timeout: callback())
    monkeypatch.setattr(
        type(default_projects_service),
        "_operation",
        lambda _self: _fake_project_operation(state["projects"])(),
    )
    calls = 0

    def build(_raw=None):
        nonlocal calls
        calls += 1
        root_ids = [item["id"] for item in state["allowed_roots"]["roots"]]
        purging = set(state["registry"]["purging_roots"])
        return [{"root_ids": root_ids, "visible_root_ids": [root_id for root_id in root_ids if root_id not in purging]}]

    monkeypatch.setattr(index_jobs, "_root_facets_uncached", build)
    try:
        first = index_jobs.root_facets()
        if change == "mount":
            state["allowed_roots"]["revision"] += 1
            state["allowed_roots"]["roots"].append({"id": "root-b", "path": str(root_b), "active": True})
        elif change == "unmount":
            state["allowed_roots"]["revision"] += 1
            state["allowed_roots"]["roots"].pop()
        else:
            state["registry"]["purging_roots"]["root-a"] = {"status": "purging"}

        second = index_jobs.root_facets()
        assert calls == 2, f"{change} must bypass the previously cached facet result on the next read"
        assert second != first
    finally:
        current_auth_context.reset(token)


def test_root_facets_single_flight_computes_a_key_once(monkeypatch):
    monkeypatch.setattr(repository, "readonly_registry_snapshot", lambda: {"revision": 2})
    started = threading.Event()
    second_key_ready = threading.Event()
    release = threading.Event()
    key_calls = 0
    key_lock = threading.Lock()
    calls = 0
    results = []
    errors = []

    def cache_key(raw=None):
        del raw
        nonlocal key_calls
        with key_lock:
            key_calls += 1
            if key_calls >= 2:
                second_key_ready.set()
        return (2, 1, 1, "owner", "editor", 1)

    monkeypatch.setattr(index_jobs, "_root_facets_result_cache_key", cache_key)

    def build(_raw=None):
        nonlocal calls
        calls += 1
        started.set()
        if not release.wait(3):
            raise TimeoutError("test did not release root_facets computation")
        return [{"id": "root-b", "count": 2}]

    monkeypatch.setattr(index_jobs, "_root_facets_uncached", build)

    def read():
        try:
            results.append(index_jobs.root_facets())
        except BaseException as exc:  # surfaced in the parent test thread
            errors.append(exc)

    first = threading.Thread(target=read)
    second = threading.Thread(target=read)
    first.start()
    assert started.wait(2)
    second.start()
    assert second_key_ready.wait(2)
    release.set()
    first.join(3)
    second.join(3)

    assert not first.is_alive() and not second.is_alive()
    assert errors == []
    assert calls == 1
    assert results == [[{"id": "root-b", "count": 2}], [{"id": "root-b", "count": 2}]]


def test_root_facets_rechecks_key_before_writing_and_recomputes_on_change(monkeypatch):
    monkeypatch.setattr(repository, "readonly_registry_snapshot", lambda: {"revision": 3})
    keys = iter(["before", "after", "after", "after"])
    monkeypatch.setattr(index_jobs, "_root_facets_result_cache_key", lambda raw=None: next(keys, "after"))
    calls = 0

    def build(_raw=None):
        nonlocal calls
        calls += 1
        return [{"count": calls}]

    monkeypatch.setattr(index_jobs, "_root_facets_uncached", build)
    assert index_jobs.root_facets() == [{"count": 2}]
    assert calls == 2


def test_root_facets_bypasses_cache_when_project_authorization_revision_is_unknown(monkeypatch):
    context = SimpleNamespace(identity_domain="local", subject="owner-c", role="editor")
    token = current_auth_context.set(context)
    monkeypatch.setattr(repository, "readonly_registry_snapshot", lambda: {"revision": 1})
    monkeypatch.setattr(default_storage_settings_service, "get_snapshot", lambda: SimpleNamespace(revision=1))
    monkeypatch.setattr(storage, "_allowed_roots_state", lambda: {"revision": 1})

    @contextmanager
    def unavailable_project_state():
        raise RuntimeError("project authorization snapshot unavailable")
        yield  # pragma: no cover

    monkeypatch.setattr(type(default_projects_service), "_operation", lambda _self: unavailable_project_state())
    uncached_calls = []
    monkeypatch.setattr(
        index_jobs,
        "_root_facets_uncached",
        lambda raw=None: uncached_calls.append(raw) or [{"revision": raw["revision"]}],
    )
    try:
        assert index_jobs._root_facets_result_cache_key() is None
        assert index_jobs.root_facets() == [{"revision": 1}]
        assert uncached_calls == [{"revision": 1}]
    finally:
        current_auth_context.reset(token)


def test_root_facets_invalidation_retries_old_flight_waiters_on_new_key(monkeypatch):
    cache_key = ["old"]
    monkeypatch.setattr(repository, "readonly_registry_snapshot", lambda: {"revision": cache_key[0]})
    monkeypatch.setattr(index_jobs, "_root_facets_complete_cache_key", lambda raw=None: cache_key[0])
    first_build_started = threading.Event()
    old_flight_waiting = threading.Event()
    release_first_build = threading.Event()
    call_lock = threading.Lock()
    calls = 0
    results = []
    errors = []

    class ObservedFuture(Future):
        def result(self, timeout=None):
            old_flight_waiting.set()
            return super().result(timeout=timeout)

    monkeypatch.setattr(index_jobs, "Future", ObservedFuture)

    def build(raw=None):
        nonlocal calls
        with call_lock:
            calls += 1
        if raw["revision"] == "old":
            first_build_started.set()
            if not release_first_build.wait(timeout=3):
                raise TimeoutError("旧快照构造未被释放")
            return [{"revision": "old"}]
        return [{"revision": "new"}]

    monkeypatch.setattr(index_jobs, "_root_facets_uncached", build)

    def load():
        try:
            results.append(index_jobs.root_facets())
        except BaseException as exc:  # pragma: no cover - 仅在线程异常时收集
            errors.append(exc)

    owner = threading.Thread(target=load, name="qin690-root-owner")
    waiter = threading.Thread(target=load, name="qin690-root-waiter")
    owner.start()
    try:
        assert first_build_started.wait(timeout=2)
        waiter.start()
        assert old_flight_waiting.wait(timeout=2)
        cache_key[0] = "new"
        index_jobs.invalidate_root_facets_cache()
    finally:
        release_first_build.set()
        owner.join(timeout=3)
        if waiter.ident is not None:
            waiter.join(timeout=3)

    assert not owner.is_alive() and not waiter.is_alive()
    assert errors == []
    assert results == [[{"revision": "new"}], [{"revision": "new"}]]
    assert calls == 2
