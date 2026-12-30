/**
 * Copyright 2026 qinxuedong (Gods-Workbench Authors)
 * SPDX-License-Identifier: FSL-1.1-Apache-2.0
 *
 * Licensed under the Functional Source License, Version 1.1, Apache 2.0
 * Future License (the "License"); you may not use this file except in
 * compliance with the License. You may obtain a copy of the License at
 *     https://fsl.software/
 *
 * Unless required by applicable law or agreed to in writing, software
 * distributed under the License is distributed on an "AS IS" BASIS,
 * WITHOUT WARRANTIES OR CONDITIONS OF ANY KIND, either express or implied.
 * See the License for the specific language governing permissions and
 * limitations under the License.
 */

/** Gods' Workbench - 项目中心薄控制器 (projects-controller.js) */
window.WorkbenchProjects = (function () {
  'use strict';
  const registry = (window.GW && window.GW._projectsModules) || {};
  const shared = registry.shared || {};
  const { classifyFetchFailure, degradationMessage, showToast, assetScaleMeta } = shared;
  const state = {
    projects: [],
    filterType: 'all',
    filterScope: 'active', // 'active' | 'archived' | 'trash'
    searchQuery: '',
    currentView: 'kanban',
    activeProjectId: null,
    pendingAction: null,
    counts: { active: 0, archived: 0, trash: 0 },
    projectsDegradation: null,
    loadGeneration: 0,
    loadAbortController: null,
    isLoading: false,
    countsGeneration: 0,
    projectsRootSnapshot: null,
    projectsRootPreviewGen: 0,
    deleteMediaCleanupMode: 'keep_files',
    actionSubmitting: false,
    actionSubmissionGen: 0,
    newProjectWorkspaceMode: 'default',
    createSubmitting: false,
    createSubmissionGen: 0
  };

  // 全局统一回收站数据状态池（工程、素材资产、工程画布集中隔离）
  const globalTrashState = {
    currentTab: 'projects', // 'projects' | 'assets' | 'canvases'
    projects: [],
    assets: [],
    canvases: [],
    registryRevision: null,
    initialized: false,
    // 显式降级状态：null 表示治理总览已如实应答；否则记 { kind, message }。
    degradation: null
  };

  // 1. 加载项目数据与状态统计（带代际号与取消令牌，避免慢响应/快速切换/乱序覆盖）
  async function load() {
    window.GWProjectArtifactLinks?.invalidate();
    const generation = ++state.loadGeneration;
    if (state.loadAbortController && typeof state.loadAbortController.abort === 'function') {
      try { state.loadAbortController.abort(); } catch (_) {}
    }
    const abortController = typeof AbortController === 'function' ? new AbortController() : null;
    state.loadAbortController = abortController;
    state.isLoading = true;

    // 加载中清除旧卡片上的历史资产计数，避免慢请求期间误显旧项目数字
    document.querySelectorAll('[data-gw-asset-scale]').forEach(el => {
      el.textContent = '…';
      el.className = 'gw-type-body-sm font-mono font-bold text-slate-400 leading-tight whitespace-nowrap truncate';
      el.removeAttribute('data-gw-degradation');
      el.title = '正在刷新本项目已关联资产数…';
    });

    try {
      let targetUrl = '/api/asset-registry/projects?archived=false';
      if (state.filterScope === 'trash') {
        targetUrl = '/api/asset-registry/projects?deleted=true';
      } else if (state.filterScope === 'archived') {
        targetUrl = '/api/asset-registry/projects?archived=true';
      }

      const fetchInit = abortController
        ? { credentials: 'same-origin', signal: abortController.signal }
        : { credentials: 'same-origin' };
      const res = await (typeof window !== 'undefined' && window.GW?.apiFetch ? window.GW.apiFetch : fetch)(targetUrl, fetchInit);
      if (generation !== state.loadGeneration) return;
      if (!res.ok) {
        // 显式降级：接口未接入 / 服务不可用 / 请求失败一律如实标记并清空，
        // 绝不回退 getDemoProjects() 之类的伪造数据。
        const failure = await classifyFetchFailure(res);
        if (generation !== state.loadGeneration) return;
        state.projects = [];
        state.projectsDegradation = { kind: failure.kind, message: failure.message };
      } else {
        const data = await res.json();
        if (generation !== state.loadGeneration) return;
        const list = data?.projects || data;
        if (Array.isArray(list) && list.length > 0) {
          // 契约对齐：项目中心 API 的稳定实体 ID 字段为 project_id（见 docs/contracts/PROJECTS-HUB-INTERFACE-CATALOG.yaml
          // 与 docs/fixtures/projects-hub-list-active.json）；此处统一归一化为前端内部使用的 id，
          // 避免后端返回 project_id 时 p.id 为 undefined 导致渲染报错。
          state.projects = list.map(p => ({ ...p, id: p.id || p.project_id }));
          state.projectsDegradation = null;
        } else {
          // 后端如实应答「确实为空」：保留空态，不伪造数据。
          state.projects = [];
          state.projectsDegradation = null;
        }
      }

      // 异步读取活跃、已归档与回收站计数
      fetchCounts();
    } catch (e) {
      if ((e && e.name === 'AbortError') || generation !== state.loadGeneration) {
        return;
      }
      // 网络异常：服务不可用（可恢复），同样不得装载离线伪造数据。
      console.warn('项目中心读取失败（网络异常）:', e);
      state.projects = [];
      state.projectsDegradation = { kind: 'service_unavailable', message: degradationMessage('service_unavailable', 0) };
      updateCountBadges(null, null, null);
    } finally {
      if (state.loadAbortController === abortController) {
        state.loadAbortController = null;
      }
      if (generation === state.loadGeneration) {
        state.isLoading = false;
      }
    }

    if (generation !== state.loadGeneration) return;

    // URL 中的稳定项目 ID 优先，保证从排期等入口进入时选中对应项目。
    try {
      const requestedProjectId = new URLSearchParams(window.location.search).get('project_id');
      const savedActive = localStorage.getItem('workspace_project_id');
      if (requestedProjectId && state.projects.some(p => String(p.id) === requestedProjectId)) {
        state.activeProjectId = requestedProjectId;
        localStorage.setItem('workspace_project_id', requestedProjectId);
      } else if (savedActive && state.projects.some(p => String(p.id) === savedActive)) {
        state.activeProjectId = savedActive;
      } else if (state.projects.length > 0) {
        state.activeProjectId = state.projects[0].id;
      } else {
        state.activeProjectId = null;
      }
    } catch (e) {}

    // 项目中心是选择器而非项目视图：消费完入口参数后即刻移除，地址栏不谎报上下文。
    stripOwnProjectParam();

    render();
  }

  function stripOwnProjectParam() {
    try {
      const url = new URL(window.location.href);
      if (!url.searchParams.has('project_id')) return;
      url.searchParams.delete('project_id');
      window.history.replaceState({}, '', url);
    } catch (e) {}
  }

  async function fetchCounts() {
    const generation = ++state.countsGeneration;
    try {
      const [resAct, resArc, resTra] = await Promise.all([
        (typeof window !== 'undefined' && window.GW?.apiFetch ? window.GW.apiFetch : fetch)('/api/asset-registry/projects?archived=false', { credentials: 'same-origin' }),
        (typeof window !== 'undefined' && window.GW?.apiFetch ? window.GW.apiFetch : fetch)('/api/asset-registry/projects?archived=true', { credentials: 'same-origin' }),
        (typeof window !== 'undefined' && window.GW?.apiFetch ? window.GW.apiFetch : fetch)('/api/asset-registry/projects?deleted=true', { credentials: 'same-origin' })
      ]);
      if (generation !== state.countsGeneration) return;
      const okAll = [resAct, resArc, resTra].every(r => r && r.ok);
      if (!okAll) {
        // 显式降级：任一端点缺失或失败都分类后显示「—」，不得静默吞掉。
        const failed = [resAct, resArc, resTra].find(r => r && !r.ok);
        const failure = failed ? await classifyFetchFailure(failed) : null;
        if (generation !== state.countsGeneration) return;
        state.countsDegradation = failure
          ? { kind: failure.kind, message: failure.message }
          : { kind: 'service_unavailable', message: degradationMessage('service_unavailable', 0) };
        updateCountBadges(null, null, null);
        return;
      }
      state.countsDegradation = null;
      const actData = await resAct.json();
      const arcData = await resArc.json();
      const traData = await resTra.json();
      if (generation !== state.countsGeneration) return;

      const actLen = (actData?.projects || actData || []).length || 0;
      const arcLen = (arcData?.projects || arcData || []).length || 0;
      const traLen = (traData?.projects || traData || []).length || 0;

      updateCountBadges(actLen, arcLen, traLen);
    } catch (e) {
      // 网络异常同样显式降级：显示「—」，不估算、不伪造。
      state.countsDegradation = { kind: 'service_unavailable', message: degradationMessage('service_unavailable', 0) };
      updateCountBadges(null, null, null);
    }
  }

  function updateCountBadges(actLen, arcLen, traLen) {
    // 显式降级：null 代表计数不可用，显示「—」而不是伪造的 0/估算值。
    const display = v => (v === null || v === undefined ? '—' : v);
    state.counts = { active: actLen, archived: arcLen, trash: traLen };
    const elAct = document.getElementById('countActive');
    const elArc = document.getElementById('countArchived');
    const elTra = document.getElementById('countTrash');
    if (elAct) elAct.textContent = display(actLen);
    if (elArc) elArc.textContent = display(arcLen);
    if (elTra) elTra.textContent = display(traLen);

    // 同步顶栏拟物垃圾桶红点数字与抽屉项目数量（计数不可用时不显示红点）。
    const projTrash = (traLen === null || traLen === undefined) ? 0 : traLen;
    const totalTrashCount = projTrash + (globalTrashState.assets?.length || 0) + (globalTrashState.canvases?.length || 0);
    const elTopBadge = document.getElementById('topbarTrashBadge');
    if (elTopBadge) {
      elTopBadge.textContent = totalTrashCount;
      elTopBadge.style.display = totalTrashCount > 0 ? 'inline-block' : 'none';
    }
    const elDrawerCountProj = document.getElementById('trashCountProjects');
    if (elDrawerCountProj) elDrawerCountProj.textContent = display(traLen);
  }


  function setupKeyboardShortcuts() {
    window.addEventListener('keydown', (e) => {
      // 正在输入框中键入时忽略
      const target = e.target;
      if (target && (target.matches('input, textarea, select') || target.isContentEditable)) {
        return;
      }

      // 支持中英文按键输入下的反引号点号键；Alt+Backquote 保留给全局智能体抽屉，不得误跳影视工坊
      if (e.defaultPrevented || e.ctrlKey || e.metaKey || e.altKey) return;
      if (e.key === '`' || e.key === '·' || e.code === 'Backquote') {
        e.preventDefault();
        const activeId = state.activeProjectId || (state.projects[0] && state.projects[0].id) || 'proj-01';
        openProject(activeId, 'workshop');
      }
    });
  }

  function rebind() {
    if (!document.getElementById('projectsCardsStream')) return;
    render();
    window.lucide?.createIcons();
  }

  // 项目卡「资产规模」格：按单项目 project_id 绑定各自真实 asset_count，
  // 严禁再广播全库 GET /api/asset-registry/assets?limit=1 的 total；
  // 计数缺失或数据源异常时如实降级「未接入」/「暂不可用」，绝不伪造数字。
  function syncAssetScale() {
    const nodes = document.querySelectorAll('[data-gw-asset-scale]');
    if (!nodes.length) return;
    const byId = new Map(state.projects.map(p => [String(p.id), p]));
    nodes.forEach(el => {
      const pid = el.getAttribute('data-project-id') || '';
      const proj = pid ? byId.get(pid) : null;
      const meta = assetScaleMeta(proj);
      el.textContent = meta.text;
      el.className = meta.cls;
      el.title = meta.title;
      if (meta.degradation) {
        el.setAttribute('data-gw-degradation', meta.degradation);
      } else {
        el.removeAttribute('data-gw-degradation');
      }
    });
  }

  function init() {
    if (!document.getElementById('projectsCardsStream')) return;
    bindNewProjectModalCloseGuard();
    syncFilters();
    // 不在初始化阶段读资产规模：此时卡片尚未由 render() 生成，会命中 0 个节点。
    load();
    setupKeyboardShortcuts();
    if (new URLSearchParams(location.search).get('openTrash') === '1') {
      setTimeout(openGlobalTrashDrawer, 0);
    }
    try {
      const savedView = readViewMode();
      if (savedView === 'table' || savedView === 'grid') {
        switchView(savedView);
      }
    } catch (e) {}
  }

  shared.bindState(state);
  const ctx = { state, globalTrashState, shared, load, fetchCounts, updateCountBadges, syncAssetScale,
    render: () => renderMod.render(), selectProject: id => renderMod.selectProject(id),
    refreshGlobalTrash: () => globalTrashMod.refreshGlobalTrash(),
    loadProjectsRootPreview: () => createMod.loadProjectsRootPreview(),
    restoreTrashedProject: (id, ver, opts) => actionsMod.restoreTrashedProject(id, ver, opts) };
  const renderMod = registry.createRender(ctx);
  const createMod = registry.createCreateModal(ctx);
  const actionsMod = registry.createActions(ctx);
  const globalTrashMod = registry.createGlobalTrash(ctx);
  const archiveIoMod = registry.createArchiveIo(ctx);
  const { getFilteredProjects, render, selectProject, updateNavPillsProject, openProject, readViewMode, switchView, syncFilters, filterType, filterScope, search } = renderMod;
  const { bindNewProjectModalCloseGuard, openNewProjectModal, closeNewProjectModal, setNewProjectWorkspaceMode, updateNewProjectWorkspacePreview, pickNewProjectWorkspaceDir, handleCreateProject, openEditProject, handleUpdateProject } = createMod;
  const { bindActionModalCloseGuard, confirmAction, closeActionModal, setDeleteMediaCleanupMode, executeConfirmedAction, archiveProject, unarchiveProject, trashProject, restoreTrashedProject } = actionsMod;
  const { openGlobalTrashDrawer, switchGlobalTrashTab, refreshGlobalTrash, restoreAssetFromTrash, restoreProjectContentFromTrash, restoreCanvasFromTrash } = globalTrashMod;
  const { openArchivePackageModal, closeArchivePackageModal, handleExportProjectArchive, openImportWorkspaceModal, closeImportWorkspaceModal, handleImportWorkspace } = archiveIoMod;

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', init);
  } else {
    init();
  }

  // 向全站统一上下文总线注册项目中心场景读取器（单一真源）。
  (function registerWorkbenchContextProvider() {
    const entry = ['projects', () => ({
      page: '项目中心',
      projectId: state.activeProjectId || null,
      episodeId: null,
      stage: null,
      selectedAssetIds: [],
      selectedNodeIds: [],
      activeTaskIds: [],
      filters: {
        filterType: state.filterType,
        filterScope: state.filterScope,
        searchQuery: state.searchQuery,
        view: state.currentView,
      },
    }), {}];
    if (window.GWContextProvider?.register) window.GWContextProvider.register(...entry);
    else (((window.GW = window.GW || {}).internal = window.GW.internal || {}).__gwContextProviderQueue = window.GW.internal.__gwContextProviderQueue || []).push(entry);
  })();
  return { load, render, rebind, switchView, filterType, filterScope,
    toggleArchived: btn => filterScope(state.filterScope === 'archived' ? 'active' : 'archived', btn),
    search, selectProject, openProject, openEditProject, handleUpdateProject,
    openGlobalTrashDrawer, switchGlobalTrashTab, refreshGlobalTrash, restoreAssetFromTrash, restoreProjectContentFromTrash, restoreCanvasFromTrash,
    openNewProjectModal, closeNewProjectModal, setNewProjectWorkspaceMode, updateNewProjectWorkspacePreview, pickNewProjectWorkspaceDir, handleCreateProject,
    openArchivePackageModal, closeArchivePackageModal, handleExportProjectArchive, openImportWorkspaceModal, closeImportWorkspaceModal, handleImportWorkspace,
    confirmAction, closeActionModal, setDeleteMediaCleanupMode, executeConfirmedAction, archiveProject, unarchiveProject, trashProject, restoreTrashedProject, showToast };
})();
