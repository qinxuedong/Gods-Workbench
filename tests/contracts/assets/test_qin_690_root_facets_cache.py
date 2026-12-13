"""QIN-690：root_facets 完整结果缓存的版本隔离、single-flight 与副本语义。"""

from __future__ import annotations

import statistics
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


def test_root_facets_cache_key_reuses_path_state_until_short_ttl_expires(monkeypatch):
    now = [100.0]
    path_state = ["online"]
    path_state_probes = []
    bounded_calls = []
    monkeypatch.setattr(index_jobs.time, "monotonic", lambda: now[0])
    monkeypatch.setattr(
        storage,
        "_allowed_roots_state",
        lambda: {"revision": 1, "roots": [{"id": "root-a", "path": "root-a", "active": True}]},
    )
    monkeypatch.setattr(
        default_storage_settings_service._state,
        "read",
        lambda: {"revision": 1, "extra_local_entries": [], "dirs": {}},
    )
    monkeypatch.setattr(
        repository,
        "readonly_registry_snapshot",
        lambda: {"revision": 1, "root_aliases": {}, "purging_roots": {}},
    )
    monkeypatch.setattr(storage, "data_root", lambda: "runtime-root")
    monkeypatch.setenv("GW_ALLOWED_ROOTS", "root-a")

    def stat_signature(path):
        path_state_probes.append(path)
        return path_state[0]

    def run_bounded(callback, _timeout):
        bounded_calls.append(True)
        return callback()

    monkeypatch.setattr(index_jobs, "_path_stat_signature", stat_signature)
    monkeypatch.setattr(index_jobs, "_is_remote_root_path", lambda _path: True)
    monkeypatch.setattr(storage, "_run_bounded_mount_call", run_bounded)

    first = index_jobs._root_facets_cache_key()
    second = index_jobs._root_facets_cache_key()
    assert second == first
    assert path_state_probes == ["root-a"]
    assert len(bounded_calls) == 1

    path_state[0] = "offline"
    index_jobs.invalidate_root_facets_cache()
    third = index_jobs._root_facets_cache_key()
    assert third != second
    assert path_state_probes == ["root-a", "root-a"]
    assert len(bounded_calls) == 2

    path_state[0] = "online"
    now[0] += index_jobs.ROOT_FACETS_PATH_STATE_CACHE_TTL_SECONDS + 0.01
    fourth = index_jobs._root_facets_cache_key()
    assert fourth != third
    assert path_state_probes == ["root-a", "root-a", "root-a"]
    assert len(bounded_calls) == 3


def test_root_facets_cache_key_rechecks_local_path_state_immediately(monkeypatch):
    path_state = ["online"]
    path_state_probes = []

    def stat_signature(path):
        path_state_probes.append(path)
        return path_state[0]

    monkeypatch.setattr(index_jobs, "_is_remote_root_path", lambda _path: False)
    monkeypatch.setattr(index_jobs, "_path_stat_signature", stat_signature)
    monkeypatch.setattr(
        storage,
        "_run_bounded_mount_call",
        lambda callback, _timeout: callback(),
    )

    first = index_jobs._cached_root_path_state(("local-root",))
    path_state[0] = "offline"
    second = index_jobs._cached_root_path_state(("local-root",))

    assert first == (("local-root", "online"),)
    assert second == (("local-root", "offline"),)
    assert path_state_probes == ["local-root", "local-root"]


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


class _WarmSwitchTimingFailure(AssertionError):
    """仅用于标记 QIN-690 计时门禁超限，功能失败不走重试。"""


# QIN-616e（#932）：CI 共享宿主软件渲染下 1 个 vsync 帧约 16.7ms，2 帧量化即达 33.3ms，
# 既有 0.10（33.0ms）紧贴噪声地板导致 35.8/38.2/39.5ms 连续假红。本轮将 CI 宿主容差
# 校准至 0.50（45.0ms）并增加 mutation_elapsed_ms <= 30.0ms 纯 DOM 同步切换护栏，
# 配合单次重试吸收单轮抖动；product_target_ms=30.0 保持不变。
CI_WARM_SWITCH_HOST_MARGIN = 0.50
CI_WARM_SWITCH_MUTATION_LIMIT_MS = 30.0


def _evaluate_qin690_warm_switch_gate(
    samples: list[dict[str, object]],
    *,
    product_target_ms: float = 30.0,
    ci_host_margin: float = CI_WARM_SWITCH_HOST_MARGIN,
    mutation_limit_ms: float = CI_WARM_SWITCH_MUTATION_LIMIT_MS,
) -> tuple[float, float]:
    """校验暖切端到端与 DOM 同步变更中位数门禁。"""
    elapsed_samples = [float(item["elapsedMs"]) for item in samples]
    assert len(elapsed_samples) >= 5, elapsed_samples
    ci_median_budget_ms = product_target_ms * (1 + ci_host_margin)
    median_elapsed_ms = statistics.median(elapsed_samples)
    if median_elapsed_ms > ci_median_budget_ms:
        raise _WarmSwitchTimingFailure(
            {
                "samples_ms": elapsed_samples,
                "median_ms": median_elapsed_ms,
                "product_target_ms": product_target_ms,
                "ci_host_margin": ci_host_margin,
                "ci_median_budget_ms": ci_median_budget_ms,
            }
        )
    mutation_samples = [
        float(item["mutationElapsedMs"])
        for item in samples
        if item.get("mutationElapsedMs") is not None
    ]
    median_mutation_ms = (
        statistics.median(mutation_samples) if mutation_samples else 0.0
    )
    if mutation_samples and median_mutation_ms > mutation_limit_ms:
        raise _WarmSwitchTimingFailure(
            {
                "mutation_samples_ms": mutation_samples,
                "median_mutation_ms": median_mutation_ms,
                "mutation_limit_ms": mutation_limit_ms,
            }
        )
    return median_elapsed_ms, median_mutation_ms


@pytest.mark.browser
@pytest.mark.host_sensitive
def test_qin690_real_product_page_warm_switch_uses_median_ci_gate(
    tmp_path, monkeypatch
):
    """在真实资产页验证暖切行为，并按 QIN-691 统计法做 CI 计时门禁。

    QIN-700/#910 + QIN-616e/#932：标记 host_sensitive——软件渲染下 60Hz vsync
    双帧量化即达 33.3ms，原 33.0ms 紧贴共享 CI 噪声地板；现校准为
    ci_host_margin=0.50（45.0ms）+ 纯 DOM mutation 中位数 ≤30.0ms + 单次重试，
    product_target_ms=30.0 与功能零网络请求/DOM 复用硬门禁保持不变。
    """
    import base64
    import hashlib
    import json
    import time
    from urllib.parse import urlsplit

    browser_api = pytest.importorskip("playwright.sync_api")
    from fastapi.testclient import TestClient
    from playwright_support import launch_chromium, open_playwright

    from gw.api.app import create_app
    from gw.asset_registry import index_jobs

    roots = {"root_a": "QIN690 Root A", "root_b": "QIN690 Root B"}
    auth = {
        "Authorization": "Bearer cleanroom-test",
        "X-User-Role": "editor",
        "Origin": "http://testserver",
    }
    allowed = tmp_path / "allowed"
    monkeypatch.setenv("GW_RUNTIME_MODE", "test")
    monkeypatch.setenv("GW_DATA_DIR", str(tmp_path / "gw-data"))
    monkeypatch.setenv("GW_LOCAL_AUTH_DB", str(tmp_path / "gw-auth" / "auth.sqlite3"))
    monkeypatch.setenv("GW_VIDEO_DATA_DIR", str(tmp_path / "gw-video"))
    monkeypatch.setenv("GW_ALLOWED_ROOTS", str(allowed))
    monkeypatch.setenv("GW_AUTH_MODE", "local")
    monkeypatch.setenv("GW_TEST_ALLOW_CSP_UNSAFE_EVAL", "1")
    monkeypatch.setenv("GW_DISABLE_AGENT_INTEGRATION", "1")
    png = base64.b64decode(
        "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII="
    )
    for root_id, prefix in (("root_a", "a"), ("root_b", "b")):
        folder = allowed / root_id / "set-1"
        folder.mkdir(parents=True)
        # 与 QA 实测的 100 卡片首屏一致，保持真实产品页帧预算样本可比。
        for index in range(100):
            (folder / f"{prefix}-shot-{index:04d}.png").write_bytes(png)

    if index_jobs._default is not None:
        index_jobs._default.shutdown()
        index_jobs._default = None
    requests: list[tuple[float, str]] = []
    product_target_ms = 30.0
    ci_host_margin = CI_WARM_SWITCH_HOST_MARGIN
    ci_median_budget_ms = product_target_ms * (1 + ci_host_margin)
    sample_count = 8
    try:
        with TestClient(create_app()) as client:
            for order, root_id in enumerate(roots):
                revision = client.get("/api/storage-settings", headers=auth).json().get(
                    "revision", 1
                )
                submitted = client.post(
                    "/api/asset-registry/reindex",
                    headers={**auth, "Idempotency-Key": f"qin690-browser-{root_id}-{order}"},
                    json={
                        "background": True,
                        "hash_files": False,
                        "max_files": 20000,
                        "roots": [root_id],
                        "register_root": {
                            "id": root_id,
                            "name": roots[root_id],
                            "path": str(allowed / root_id),
                            "expected_version": revision,
                        },
                    },
                )
                assert submitted.status_code == 202, submitted.text[:400]
                job_id = submitted.json()["job_id"]
                deadline = time.monotonic() + 120
                while time.monotonic() < deadline:
                    job = client.get(
                        f"/api/asset-registry/workspace-jobs/{job_id}", headers=auth
                    ).json()["job"]
                    if job["status"] in index_jobs.TERMINAL:
                        assert job["status"] == "succeeded", job
                        break
                    time.sleep(0.1)
                else:
                    raise AssertionError("临时资产索引未在 120 秒内完成")

            with open_playwright(browser_api) as pw:
                browser = launch_chromium(pw)
                try:
                    context = browser.new_context(viewport={"width": 1440, "height": 900})
                    page = context.new_page()

                    def serve(route):
                        request = route.request
                        parsed = urlsplit(request.url)
                        try:
                            if parsed.hostname != "testserver":
                                route.abort()
                                return
                            path = parsed.path + ("?" + parsed.query if parsed.query else "")
                            headers = {**request.all_headers(), **auth}
                            response = client.request(
                                request.method,
                                path,
                                content=request.post_data,
                                headers=headers,
                            )
                            route.fulfill(
                                status=response.status_code,
                                body=response.content,
                                headers={
                                    "content-type": response.headers.get(
                                        "content-type", "text/plain"
                                    )
                                },
                            )
                        except browser_api.Error:
                            # 清理阶段 page.unroute_all / 关闭页面时在途请求可能已被结束，
                            # 避免掩盖业务断言或引发虚假 Route.fulfill: Route is already handled。
                            return

                    page.route("**/*", serve)
                    page.on(
                        "request",
                        lambda request: requests.append(
                            (time.monotonic(), request.url)
                        ),
                    )
                    page.goto(
                        "http://testserver/static/pages/assets.html",
                        wait_until="domcontentloaded",
                        timeout=120000,
                    )
                    page.locator("#assetSidebarOverview").click()
                    page.wait_for_function(
                        "count => document.querySelectorAll('[data-asset-tree-entry^=\"mine:root:\"]').length >= count",
                        arg=len(roots),
                        timeout=30000,
                    )
                    frame = next(
                        (item for item in page.frames if "asset-manager.html" in item.url),
                        None,
                    )
                    assert frame is not None, "真实资产入口未加载内嵌资产页"
                    frame.wait_for_load_state("domcontentloaded", timeout=30000)
                    frame.wait_for_function(
                        "() => document.getElementById('assetManagerRoot') && window.GWAssetTreeBridge",
                        timeout=30000,
                    )

                    # 先通过真实外壳目录入口各访问一次，确保随后测量命中已浏览缓存。
                    expected_names: dict[str, list[str]] = {}
                    for root_id, name_prefix in (("root_a", "a"), ("root_b", "b")):
                        page.locator(
                            f'[data-asset-tree-entry="mine:root:{root_id}"]'
                        ).click()
                        frame.wait_for_function(
                            "key => window.GWAssetTreeBridge.snapshot().selected_key === key",
                            arg=f"mine:root:{root_id}",
                            timeout=10000,
                        )
                        frame.wait_for_function(
                            "prefix => {"
                            " const names = [...document.querySelectorAll('[data-registry-card-name]')]"
                            "  .map(node => node.textContent.trim());"
                            " return names.length > 0 && names.every(name => name.startsWith(prefix + '-shot-'));"
                            "}",
                            arg=name_prefix,
                            timeout=30000,
                        )
                        expected_names[root_id] = frame.evaluate(
                            "() => [...document.querySelectorAll('[data-registry-card-name]')]"
                            ".map(node => node.textContent.trim()).sort()"
                        )
                        frame.evaluate(
                            "rootId => {"
                            " window.__qin690WarmNodes ||= Object.create(null);"
                            " window.__qin690WarmNodes[rootId] = document.querySelector('[data-registry-card]');"
                            "}",
                            root_id,
                        )
                        assert expected_names[root_id], f"目录 {root_id} 未显示资产卡片"
                    assert expected_names["root_a"] != expected_names["root_b"]

                    # 让第一条计时样本一定是 root_a → root_b 的目录切换。
                    page.locator('[data-asset-tree-entry="mine:root:root_a"]').click()
                    frame.wait_for_function(
                        "() => window.GWAssetTreeBridge.snapshot().selected_key === 'mine:root:root_a'",
                        timeout=10000,
                    )
                    frame.wait_for_function(
                        "() => { const names = [...document.querySelectorAll('[data-registry-card-name]')]"
                        "  .map(node => node.textContent.trim());"
                        "  return names.length > 0 && names.every(name => name.startsWith('a-shot-')); }",
                        timeout=30000,
                    )

                    page.evaluate(
                        "expected => {"
                        " const state = window.__qin690 = {expected, pending: null, samples: []};"
                        " document.addEventListener('click', event => {"
                        "  const entry = event.target?.closest?.('[data-asset-tree-entry^=\"mine:root:\"]');"
                        "  if (!entry) return;"
                        "  state.pending = {rootId: entry.dataset.assetTreeEntry.split(':').pop(), started: performance.now()};"
                        " }, true);"
                        "}",
                        {key: sorted(value) for key, value in expected_names.items()},
                    )
                    # 让前一轮真实目录导航的布局和产品 rAF 收尾完成，再开始计时。
                    page.evaluate(
                        "() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)))"
                    )
                    frame.evaluate(
                        "() => {"
                        " const root = document.getElementById('assetManagerRoot');"
                        " if (!root) throw new Error('assetManagerRoot missing');"
                        " const check = () => {"
                        "  const state = window.parent.__qin690;"
                        "  const pending = state?.pending;"
                        "  if (!pending) return;"
                        "  const expected = state.expected[pending.rootId] || [];"
                        "  const cards = [...root.querySelectorAll('[data-registry-card]')];"
                        "  const names = [...root.querySelectorAll('[data-registry-card-name]')]"
                        "    .map(node => node.textContent.trim()).sort();"
                        "  if (window.parent.performance.now() - pending.started > 5000) {"
                        "    state.error = `未显示目标目录 ${pending.rootId}`; state.pending = null; return;"
                        "  }"
                        "  if (!expected.length || names.length !== expected.length || names.some((name, index) => name !== expected[index])) {"
                        "    requestAnimationFrame(check); return;"
                        "  }"
                        "  const scroll = root.querySelector('.registry-assets-scroll');"
                        "  const card = cards[0];"
                        "  const warmCard = window.__qin690WarmNodes?.[pending.rootId];"
                        "  const scrollRect = scroll?.getBoundingClientRect();"
                        "  const cardRect = card?.getBoundingClientRect();"
                        "  const scrollStyle = scroll && getComputedStyle(scroll);"
                        "  const cardStyle = card && getComputedStyle(card);"
                        "  const visible = !!scrollRect && !!cardRect && scrollRect.width > 0 && scrollRect.height > 0"
                        "    && cardRect.width > 0 && cardRect.height > 0"
                        "    && scrollStyle.display !== 'none' && scrollStyle.visibility !== 'hidden'"
                        "    && cardStyle.display !== 'none' && cardStyle.visibility !== 'hidden'"
                        "    && Number(cardStyle.opacity || 1) > 0;"
                        "  if (!visible) { requestAnimationFrame(check); return; }"
                        "  const frameAt = window.parent.performance.now();"
                        "  state.samples.push({rootId: pending.rootId, elapsedMs: +(frameAt - pending.started).toFixed(3),"
                        "    mutationElapsedMs: pending.mutationAt ? +(pending.mutationAt - pending.started).toFixed(3) : null,"
                        "    frameAfterMutationMs: pending.mutationAt ? +(frameAt - pending.mutationAt).toFixed(3) : null,"
                        "    cardCount: cards.length, cachedDomReused: !!warmCard && card === warmCard, visible, scrollRect: {width: scrollRect.width, height: scrollRect.height},"
                        "    cardRect: {x: cardRect.x, y: cardRect.y, width: cardRect.width, height: cardRect.height}});"
                        "  state.pending = null;"
                        " };"
                        " new MutationObserver(() => {"
                        "  const pending = window.parent.__qin690?.pending;"
                        "  if (pending && !pending.mutationAt) pending.mutationAt = window.parent.performance.now();"
                        "  requestAnimationFrame(check);"
                        " }).observe(root, {childList: true, subtree: true});"
                        " window.parent.__qin690.frameReady = true;"
                        "}"
                    )
                    page.wait_for_function("() => window.__qin690?.frameReady === true")

                    def _measure_warm_switch_burst() -> tuple[list[dict[str, object]], dict[str, str], float, float]:
                        # 每次采样突袭从 root_a 起步，确保首样本为 root_a -> root_b。
                        current_key = frame.evaluate("() => window.GWAssetTreeBridge.snapshot().selected_key")
                        if current_key != "mine:root:root_a":
                            page.locator('[data-asset-tree-entry="mine:root:root_a"]').click()
                            frame.wait_for_function(
                                "() => window.GWAssetTreeBridge.snapshot().selected_key === 'mine:root:root_a'",
                                timeout=10000,
                            )
                            frame.wait_for_function(
                                "() => { const names = [...document.querySelectorAll('[data-registry-card-name]')]"
                                "  .map(node => node.textContent.trim());"
                                "  return names.length > 0 && names.every(name => name.startsWith('a-shot-')); }",
                                timeout=30000,
                            )
                        page.evaluate("() => { window.__qin690.samples = []; window.__qin690.pending = null; window.__qin690.error = null; }")
                        page.evaluate(
                            "() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)))"
                        )
                        burst_samples: list[dict[str, object]] = []
                        burst_screenshots: dict[str, str] = {}
                        for index in range(sample_count):
                            root_id = "root_b" if index % 2 == 0 else "root_a"
                            before = len(burst_samples)
                            request_marker = time.monotonic()
                            page.locator(
                                f'[data-asset-tree-entry="mine:root:{root_id}"]'
                            ).click()
                            page.wait_for_function(
                                "count => window.__qin690.samples.length === count || !!window.__qin690.error",
                                arg=before + 1,
                                timeout=10000,
                            )
                            sample = page.evaluate(
                                "() => ({sample: window.__qin690.samples.at(-1) || null, error: window.__qin690.error || null})"
                            )
                            assert sample["error"] is None, sample
                            measured = sample["sample"]
                            assert measured["rootId"] == root_id, measured
                            assert measured["cardCount"] == len(expected_names[root_id]) and measured["visible"], measured
                            assert measured["cachedDomReused"], measured
                            elapsed_ms = float(measured["elapsedMs"])
                            assert 0 < elapsed_ms < float("inf"), measured
                            blocking_assets = [
                                url
                                for requested_at, url in requests
                                if requested_at >= request_marker
                                and "/api/asset-registry/assets" in url
                            ]
                            assert blocking_assets == [], blocking_assets
                            burst_samples.append(measured)

                            screenshot = page.screenshot()
                            burst_screenshots[root_id] = hashlib.sha256(screenshot).hexdigest()

                        median_elapsed_ms, median_mutation_ms = _evaluate_qin690_warm_switch_gate(
                            burst_samples,
                            product_target_ms=product_target_ms,
                            ci_host_margin=ci_host_margin,
                        )
                        return burst_samples, burst_screenshots, median_elapsed_ms, median_mutation_ms

                    samples: list[dict[str, object]] = []
                    screenshots: dict[str, str] = {}
                    median_elapsed_ms = 0.0
                    median_mutation_ms = 0.0
                    last_timing_error: _WarmSwitchTimingFailure | None = None
                    for attempt in range(1, 3):
                        try:
                            samples, screenshots, median_elapsed_ms, median_mutation_ms = _measure_warm_switch_burst()
                            break
                        except _WarmSwitchTimingFailure as exc:
                            last_timing_error = exc
                            if attempt >= 2:
                                raise
                            print(f"QIN-690 计时首轮波动（将自动重试一次）: {exc}")
                    assert screenshots["root_a"] != screenshots["root_b"]
                    print(
                        "QIN-690 真实产品页帧样本："
                        + json.dumps(
                            {
                                "count": len(samples),
                                "elapsed_ms": [item["elapsedMs"] for item in samples],
                                "median_elapsed_ms": median_elapsed_ms,
                                "median_mutation_ms": median_mutation_ms,
                                "product_target_ms": product_target_ms,
                                "ci_host_margin": ci_host_margin,
                                "ci_median_budget_ms": ci_median_budget_ms,
                                "mutation_elapsed_ms": [item["mutationElapsedMs"] for item in samples],
                                "frame_after_mutation_ms": [item["frameAfterMutationMs"] for item in samples],
                                "cached_dom_reused": [item["cachedDomReused"] for item in samples],
                                "all_layout_visible": all(item["visible"] for item in samples),
                                "blocking_assets": 0,
                                "screenshot_sha256": screenshots,
                            },
                            ensure_ascii=False,
                            sort_keys=True,
                        )
                    )
                finally:
                    try:
                        page.unroute("**/*", serve)
                    except (browser_api.Error, Exception):
                        pass
                    browser.close()
    finally:
        if index_jobs._default is not None:
            index_jobs._default.shutdown()
            index_jobs._default = None


def test_qin690_warm_switch_gate_still_rejects_true_regression() -> None:
    """QIN-616e AC2：单帧抖动可容忍，但真实渲染/DOM 切换退化仍必判红。"""
    normal = [{"elapsedMs": 29.0, "mutationElapsedMs": 12.0} for _ in range(8)]
    elapsed_med, mut_med = _evaluate_qin690_warm_switch_gate(normal)
    assert elapsed_med == 29.0 and mut_med == 12.0

    # CI 常见 2-frame vsync 波动（39.5ms）在容差内稳定通过
    ci_vsync_jitter = [{"elapsedMs": 39.5, "mutationElapsedMs": 18.0} for _ in range(8)]
    elapsed_jitter, _ = _evaluate_qin690_warm_switch_gate(ci_vsync_jitter)
    assert elapsed_jitter == 39.5

    # 真实端到端渲染退化（60ms > 45ms）必判红
    slow_render = [{"elapsedMs": 60.0, "mutationElapsedMs": 18.0} for _ in range(8)]
    with pytest.raises(_WarmSwitchTimingFailure):
        _evaluate_qin690_warm_switch_gate(slow_render)

    # 真实 DOM 同步切换退化（38ms > 30ms）必判红
    slow_mutation = [{"elapsedMs": 42.0, "mutationElapsedMs": 38.0} for _ in range(8)]
    with pytest.raises(_WarmSwitchTimingFailure):
        _evaluate_qin690_warm_switch_gate(slow_mutation)
