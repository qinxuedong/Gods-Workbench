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

/** 项目新建与编辑弹窗 */
(function (global) {
  'use strict';
  const gw = (global.GW = global.GW || {});
  const registry = (gw._projectsModules = gw._projectsModules || {});
  registry.createCreateModal = function createCreateModal(ctx) {
    const { state, shared } = ctx;
    const { classifyFetchFailure, extractErrorMessage, escHtml, setDispatchStatus, dateInputTimestamp, dateInputValue, showToast, sanitizePreviewProjectDirName, joinDisplayPath, resolveProjectWorkspaceDisplay, getProjectStage, rawNumber } = shared;
  function setCreateModalError(message) {
    const box = document.getElementById('newProjectCreateError');
    if (!box) return;
    if (message) {
      box.textContent = String(message);
      box.hidden = false;
    } else {
      box.textContent = '';
      box.hidden = true;
    }
  }

  function setCreateModalBusy(busy) {
    state.createSubmitting = Boolean(busy);
    const submitBtn = document.getElementById('newProjectSubmitBtn');
    if (submitBtn) {
      submitBtn.disabled = state.createSubmitting;
      submitBtn.textContent = state.createSubmitting ? '正在创建…' : '立即立项';
    }
    const modeDefaultBtn = document.getElementById('newProjectWorkspaceModeDefault');
    const modeCustomBtn = document.getElementById('newProjectWorkspaceModeCustom');
    const pickBtn = document.getElementById('newProjectPickWorkspaceDirBtn');
    if (modeDefaultBtn) modeDefaultBtn.disabled = state.createSubmitting;
    if (modeCustomBtn) modeCustomBtn.disabled = state.createSubmitting;
    if (pickBtn) pickBtn.disabled = state.createSubmitting;
  }

  function updateNewProjectWorkspacePreview() {
    const previewEl = document.getElementById('newProjectWorkspacePreview');
    if (!previewEl) return;
    const nameInput = document.getElementById('newProjectNameInput');
    const dirSegment = sanitizePreviewProjectDirName(nameInput?.value || '');
    const snap = state.projectsRootSnapshot;
    const baseRoot = snap && (snap.effective_projects_root || snap.default_projects_root);
    const fullPreview = baseRoot ? joinDisplayPath(baseRoot, dirSegment) : `<ProjectsRoot>/${dirSegment}`;
    previewEl.textContent = fullPreview;
    previewEl.title = fullPreview;
  }

  function setNewProjectWorkspaceMode(mode) {
    const normalized = mode === 'custom' ? 'custom' : 'default';
    state.newProjectWorkspaceMode = normalized;
    const defaultBtn = document.getElementById('newProjectWorkspaceModeDefault');
    const customBtn = document.getElementById('newProjectWorkspaceModeCustom');
    const defaultPanel = document.getElementById('newProjectWorkspaceDefaultPanel');
    const customPanel = document.getElementById('newProjectWorkspaceCustomPanel');
    const isCustom = normalized === 'custom';

    if (defaultBtn) {
      defaultBtn.classList.toggle('active', !isCustom);
      defaultBtn.setAttribute('aria-checked', String(!isCustom));
      defaultBtn.setAttribute('aria-pressed', String(!isCustom));
    }
    if (customBtn) {
      customBtn.classList.toggle('active', isCustom);
      customBtn.setAttribute('aria-checked', String(isCustom));
      customBtn.setAttribute('aria-pressed', String(isCustom));
    }
    if (defaultPanel) defaultPanel.hidden = isCustom;
    if (customPanel) customPanel.hidden = !isCustom;
    setCreateModalError('');
    updateNewProjectWorkspacePreview();
  }

  async function loadProjectsRootPreview() {
    const gen = ++state.projectsRootPreviewGen;
    try {
      const res = await (typeof window !== 'undefined' && window.GW?.apiFetch ? window.GW.apiFetch : fetch)('/api/settings/projects-root', { credentials: 'same-origin' });
      if (gen !== state.projectsRootPreviewGen) return null;
      if (!res.ok) return null;
      const snap = await res.json();
      if (gen !== state.projectsRootPreviewGen) return null;
      state.projectsRootSnapshot = snap;
      updateNewProjectWorkspacePreview();
      return snap;
    } catch (_) {
      if (gen === state.projectsRootPreviewGen) {
        updateNewProjectWorkspacePreview();
      }
      return null;
    }
  }

  function invalidateNewProjectCreateSession() {
    // 递增代际并复位提交态，使任何在途创建响应返回时被严格丢弃，不得误关新会话弹窗或清空新输入。
    state.createSubmissionGen = (state.createSubmissionGen || 0) + 1;
    setCreateModalBusy(false);
    setCreateModalError('');
  }

  function bindNewProjectModalCloseGuard() {
    const deck = window.HardwareDeck;
    if (deck && typeof deck.closeModal === 'function' && !deck.closeModal._gwNewProjectGuardWrapped) {
      const originalCloseModal = deck.closeModal.bind(deck);
      const guardedCloseModal = function (modalId) {
        if (modalId === 'newProjectModal') {
          invalidateNewProjectCreateSession();
        }
        return originalCloseModal(modalId);
      };
      guardedCloseModal._gwNewProjectGuardWrapped = true;
      deck.closeModal = guardedCloseModal;
    }

    const modalEl = document.getElementById('newProjectModal');
    if (modalEl && typeof MutationObserver === 'function' && !modalEl._gwCloseGuardObserved) {
      let wasOpen = modalEl.classList.contains('open') && modalEl.getAttribute('aria-hidden') !== 'true';
      const observer = new MutationObserver(() => {
        const isOpen = modalEl.classList.contains('open') && modalEl.getAttribute('aria-hidden') !== 'true';
        if (wasOpen && !isOpen) {
          invalidateNewProjectCreateSession();
        }
        wasOpen = isOpen;
      });
      observer.observe(modalEl, { attributes: true, attributeFilter: ['class', 'aria-hidden'] });
      modalEl._gwCloseGuardObserved = true;
    }
  }

  function openNewProjectModal() {
    bindNewProjectModalCloseGuard();
    invalidateNewProjectCreateSession();
    setNewProjectWorkspaceMode(state.newProjectWorkspaceMode || 'default');
    window.HardwareDeck?.openModal('newProjectModal');
    loadProjectsRootPreview();
  }

  function closeNewProjectModal() {
    invalidateNewProjectCreateSession();
    window.HardwareDeck?.closeModal('newProjectModal');
  }

  async function refreshAfterProjectCreate(createdProject) {
    try {
      const res = await (typeof window !== 'undefined' && window.GW?.apiFetch ? window.GW.apiFetch : fetch)('/api/asset-registry/projects?archived=false', { credentials: 'same-origin' });
      if (!res.ok) {
        showToast('项目已创建成功，但列表刷新失败，可稍后手动刷新', 'warning');
        return;
      }
      const data = await res.json();
      const rawList = Array.isArray(data?.projects) ? data.projects : (Array.isArray(data) ? data : null);
      if (!rawList) return;
      if (state.filterScope === 'active') {
        const normalized = rawList.map(item => ({ ...item, id: item.id || item.project_id }));
        const hasCreated = createdProject?.id && normalized.some(item => item.id === createdProject.id);
        state.projects = hasCreated ? normalized : [createdProject, ...normalized];
        ctx.render();
      }
    } catch (_) {
      showToast('项目已创建成功，但列表刷新失败，可稍后手动刷新', 'warning');
    }
  }

  async function pickNewProjectWorkspaceDir() {
    if (state.createSubmitting) return;
    const input = document.getElementById('newProjectWorkspaceDirInput');
    try {
      const res = await (typeof window !== 'undefined' && window.GW?.apiFetch ? window.GW.apiFetch : fetch)('/api/settings/directories/pick-native', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        credentials: 'same-origin',
        body: JSON.stringify({ title: '选择项目文件夹' })
      });
      if (!res.ok) {
        const errJson = await res.json().catch(() => ({}));
        const msg = extractErrorMessage(errJson, res) || '当前环境不支持原生目录选择器，请手动输入绝对路径';
        setCreateModalError(msg);
        return;
      }
      const data = await res.json().catch(() => ({}));
      const picked = typeof data.path === 'string' ? data.path.trim() : '';
      if (picked && input) {
        input.value = picked;
        setCreateModalError('');
      }
    } catch (_) {
      setCreateModalError('无法打开本机目录选择器，请手动输入绝对路径');
    }
  }


  function projectCreateRequestId(payload) {
    const signature = JSON.stringify(payload);
    let stored = null;
    try {
      stored = JSON.parse(window.sessionStorage.getItem('gw.pending-project-create') || 'null');
    } catch (e) {
      throw new Error('\u6d4f\u89c8\u5668\u65e0\u6cd5\u5b89\u5168\u4fdd\u5b58\u521b\u5efa\u8bf7\u6c42\u952e\uff0c\u8bf7\u542f\u7528\u4f1a\u8bdd\u5b58\u50a8\u540e\u91cd\u8bd5');
    }
    if (stored && stored.signature === signature && /^[A-Za-z0-9_.:-]{8,128}$/.test(stored.client_request_id || '')) {
      return stored.client_request_id;
    }
    if (!window.crypto?.getRandomValues) throw new Error('\u6d4f\u89c8\u5668\u7f3a\u5c11\u5b89\u5168\u968f\u673a\u6e90\uff0c\u65e0\u6cd5\u521b\u5efa\u5e42\u7b49\u8bf7\u6c42\u952e');
    const bytes = new Uint8Array(16);
    window.crypto.getRandomValues(bytes);
    const clientRequestId = Array.from(bytes, byte => byte.toString(16).padStart(2, '0')).join('');
    try {
      window.sessionStorage.setItem('gw.pending-project-create', JSON.stringify({ signature, client_request_id: clientRequestId }));
    } catch (e) {
      throw new Error('\u6d4f\u89c8\u5668\u65e0\u6cd5\u4fdd\u5b58\u521b\u5efa\u8bf7\u6c42\u952e\uff0c\u8bf7\u542f\u7528\u4f1a\u8bdd\u5b58\u50a8\u540e\u91cd\u8bd5');
    }
    return clientRequestId;
  }

  function clearProjectCreateRequestId(clientRequestId) {
    if (!clientRequestId) return true;
    try {
      const key = 'gw.pending-project-create';
      const stored = JSON.parse(window.sessionStorage.getItem(key) || 'null');
      if (stored?.client_request_id === clientRequestId) window.sessionStorage.removeItem(key);
      return true;
    } catch (e) {
      return false;
    }
  }

  function verifiedProjectGateSummary(gates) {
    const states = { pending: '\u5f85\u5ba1\u6838', approved: '\u5df2\u901a\u8fc7', changes_requested: '\u9700\u8865\u5145' };
    const sample = gates.slice(0, 3).map(gate => `${gate.name} [${states[gate.state] || gate.state} v${gate.version}]`);
    const more = gates.length > sample.length ? `\uff1b\u53e6\u6709${gates.length - sample.length}\u9879` : '';
    return `\u5df2\u56de\u8bfb\u9a8c\u8bc1${gates.length}\u4e2a\u9636\u6bb5\u95e8\uff1a${sample.join('\uff1b')}${more}`;
  }
  // 9. 处理新建项目提交
  async function handleCreateProject(event) {
    event.preventDefault();
    if (state.createSubmitting) return;
    const nameInput = document.getElementById('newProjectNameInput');
    const typeSelect = document.getElementById('newProjectTypeSelect');
    const descInput = document.getElementById('newProjectDescInput');
    const startAtInput = document.getElementById('newProjectStartAt');
    const dueAtInput = document.getElementById('newProjectDueAt');
    const gatesInput = document.getElementById('newProjectGatesInput');
    const workspaceDirInput = document.getElementById('newProjectWorkspaceDirInput');

    const reportCreateError = message => {
      if (typeof setCreateModalError === 'function') setCreateModalError(message);
    };
    const setBusy = busy => {
      if (typeof setCreateModalBusy === 'function') setCreateModalBusy(busy);
      else state.createSubmitting = Boolean(busy);
    };

    const name = nameInput?.value?.trim();
    if (!name) return;

    const workspaceMode = state.newProjectWorkspaceMode === 'custom' ? 'custom' : 'default';
    const customDir = workspaceDirInput?.value?.trim() || '';
    if (workspaceMode === 'custom' && !customDir) {
      const msg = '请填写或选择自定义项目文件夹的绝对路径';
      reportCreateError(msg);
      showToast(msg, 'error');
      return;
    }

    const payload = {
      name,
      project_type: typeSelect?.value || 'film',
      description: descInput?.value?.trim() || '',
      start_at: dateInputTimestamp(startAtInput?.value),
      due_at: dateInputTimestamp(dueAtInput?.value),
      workspace_mode: workspaceMode
    };
    if (workspaceMode === 'custom') {
      payload.workspace_dir = customDir;
    }

    const gateLines = String(gatesInput?.value || '').split(/\r?\n/).map(line => line.trim()).filter(Boolean);
    if (gateLines.length > 32) {
      reportCreateError('初始阶段门最多32项');
      showToast('初始阶段门最多32项', 'error');
      return;
    }
    if (gateLines.length) {
      const gates = [];
      for (const [index, line] of gateLines.entries()) {
        const divider = line.indexOf('|');
        if (divider < 1 || !line.slice(divider + 1).trim()) {
          const msg = `第${index + 1}行阶段门格式错误，请使用 code|阶段名称`;
          reportCreateError(msg);
          showToast(msg, 'error');
          return;
        }
        gates.push({ code: line.slice(0, divider).trim(), name: line.slice(divider + 1).trim() });
      }
      payload.gates = gates;
      try {
        payload.client_request_id = projectCreateRequestId(payload);
      } catch (e) {
        const msg = e.message || '无法创建幂等请求键';
        reportCreateError(msg);
        showToast(msg, 'error');
        return;
      }
    }

    reportCreateError('');
    setBusy(true);
    const submissionGen = (state.createSubmissionGen = (state.createSubmissionGen || 0) + 1);

    try { const fetch = (typeof window !== 'undefined' && window.GW?.apiFetch) ? window.GW.apiFetch : globalThis.fetch;
      const res = await fetch('/api/asset-registry/projects', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        credentials: 'same-origin',
        body: JSON.stringify(payload)
      });
      if (submissionGen !== state.createSubmissionGen) return;
      if (!res.ok) {
        const errJson = await res.json().catch(() => ({}));
        if (submissionGen !== state.createSubmissionGen) return;
        if (res.status === 503) setDispatchStatus('service_unavailable', 'HTTP ' + res.status);
        else if (res.status === 404 || res.status === 501) setDispatchStatus('not_integrated', 'HTTP ' + res.status);
        const errMsg = (typeof extractErrorMessage === 'function' ? extractErrorMessage(errJson, res) : null) || '新建项目失败';
        reportCreateError(errMsg);
        showToast(errMsg, 'error');
        setBusy(false);
        return;
      }

      const resData = await res.json();
      if (submissionGen !== state.createSubmissionGen) return;
      const raw = resData.project || resData;
      // 契约回传稳定ID、版本与冻结目录绑定；补齐项目卡片渲染所需名称。
      const created = {
        ...raw,
        id: raw.id || raw.project_id,
        name: raw.name || payload.name,
        project_type: raw.project_type || payload.project_type,
        description: raw.description ?? payload.description,
        workspace_mode: raw.workspace_mode || payload.workspace_mode,
        workspace_dir: raw.workspace_dir ?? payload.workspace_dir ?? null
      };
      const existingIndex = state.projects.findIndex(item => (item.id || item.project_id) === created.id);
      if (existingIndex >= 0) state.projects[existingIndex] = { ...state.projects[existingIndex], ...created };
      else state.projects.unshift(created);
      if (created.id) {
        localStorage.setItem('workspace_project_id', created.id);
        localStorage.setItem('workspace_project_name', created.name || created.title || payload.name);
        ctx.selectProject(created.id);
      }

      let verifiedGates = null;
      if (Array.isArray(payload.gates)) {
        try {
          const gatesRes = await (typeof window !== 'undefined' && window.GW?.apiFetch ? window.GW.apiFetch : fetch)(`/api/asset-registry/projects/${encodeURIComponent(created.id)}/gates`, {
            method: 'GET', credentials: 'same-origin'
          });
          if (submissionGen !== state.createSubmissionGen) return;
          const gatesData = await gatesRes.json().catch(() => null);
          const gates = gatesData?.gates;
          const matchesRequest = Array.isArray(gates) && gates.length === payload.gates.length &&
            gates.every((gate, index) => gate.project_id === created.id &&
              gate.code === String(payload.gates[index].code).trim().toLowerCase() &&
              gate.name === payload.gates[index].name && gate.state === 'pending' && gate.version === 1);
          if (!gatesRes.ok || gatesData?.project_id !== created.id || !matchesRequest) {
            throw new Error('gate readback did not match the submitted project');
          }
          verifiedGates = gates;
        } catch (e) {
          if (submissionGen !== state.createSubmissionGen) return;
          console.warn('\u9879\u76ee\u521b\u5efa\u5df2\u786e\u8ba4\uff0c\u9636\u6bb5\u95e8\u56de\u8bfb\u5c1a\u672a\u9a8c\u8bc1:', e);
          setDispatchStatus('service_unavailable', 'GET /api/asset-registry/projects/{project_id}/gates');
          showToast('\u9879\u76ee\u5df2\u521b\u5efa\uff0c\u4f46\u9636\u6bb5\u95e8\u56de\u8bfb\u672a\u9a8c\u8bc1\uff1b\u8bf7\u4fdd\u6301\u5185\u5bb9\u76f8\u540c\u91cd\u8bd5\uff0c\u5e42\u7b49\u952e\u4f1a\u9632\u6b62\u91cd\u590d\u521b\u5efa', 'warning');
          setBusy(false);
          ctx.render();
          return;
        }
      }

      const requestKeyCleared = clearProjectCreateRequestId(payload.client_request_id);
      setDispatchStatus('ok', 'POST /api/asset-registry/projects 真实创建成功');
      if (!requestKeyCleared) {
        showToast('项目已创建，但浏览器未能清理幂等键；请刷新页面后再创建同名项目', 'warning');
      }
      showToast(verifiedGates ? verifiedProjectGateSummary(verifiedGates) : '项目已成功创建并初始化本地工程目录', 'success');
      setBusy(false);
      HardwareDeck.closeModal('newProjectModal');
      nameInput.value = '';
      if (descInput) descInput.value = '';
      if (gatesInput) gatesInput.value = '';
      if (workspaceDirInput) workspaceDirInput.value = '';
      if (typeof setNewProjectWorkspaceMode === 'function') setNewProjectWorkspaceMode('default');
      window.GWProjectDateRange?.setRange(document.querySelector('#newProjectModal [data-project-date-range]'), '', '');
      ctx.render();

      // 写后刷新：尝试从后端同步最新项目列表；刷新失败不得否定已成功创建。
      if (typeof refreshAfterProjectCreate === 'function') refreshAfterProjectCreate(created);
    } catch (e) {
      if (submissionGen !== state.createSubmissionGen) return;
      console.error('新建项目请求失败:', e);
      const errMsg = '网络连接异常，新建项目失败';
      reportCreateError(errMsg);
      showToast(errMsg, 'error');
      setBusy(false);
    }
  }

  // 15. 打开编辑工程模态框
  function openEditProject(id) {
    if (!id) return;
    const p = state.projects.find(item => item.id === id);
    if (!p) {
      showToast('未找到对应工程数据', 'error');
      return;
    }

    const idInput = document.getElementById('editProjectId');
    const verInput = document.getElementById('editProjectVersion');
    const nameInput = document.getElementById('editProjectNameInput');
    const typeSelect = document.getElementById('editProjectTypeSelect');
    const stageSelect = document.getElementById('editProjectStageSelect');
    const scenesInput = document.getElementById('editProjectScenesInput');
    const shotsInput = document.getElementById('editProjectShotsInput');
    const progressInput = document.getElementById('editProjectProgressInput');
    const descInput = document.getElementById('editProjectDescInput');
    const startAtInput = document.getElementById('editProjectStartAt');
    const dueAtInput = document.getElementById('editProjectDueAt');

    if (idInput) idInput.value = p.id;
    if (verInput) verInput.value = p.version || 1;
    if (nameInput) nameInput.value = p.name || '';
    if (typeSelect) typeSelect.value = p.project_type || 'film';
    if (stageSelect) stageSelect.value = getProjectStage(p);
    if (scenesInput) scenesInput.value = rawNumber(p.scenes) === null ? 0 : rawNumber(p.scenes);
    if (shotsInput) shotsInput.value = rawNumber(p.shots) === null ? 0 : rawNumber(p.shots);
    if (progressInput) progressInput.value = rawNumber(p.progress) === null ? '' : rawNumber(p.progress);
    if (descInput) descInput.value = p.description || '';
    const wsDisplay = document.getElementById('editProjectWorkspaceDirDisplay');
    if (wsDisplay) {
      const wsMeta = resolveProjectWorkspaceDisplay(p);
      wsDisplay.textContent = wsMeta.fullPath;
      wsDisplay.title = wsMeta.title;
    }
    const dateRange = document.querySelector('#editProjectModal [data-project-date-range]');
    window.GWProjectDateRange?.setRange(dateRange, p.start_at, p.due_at);

    HardwareDeck.openModal('editProjectModal');
  }

  // 16. 处理编辑工程提交 (PATCH /api/asset-registry/projects/{id})
  async function handleUpdateProject(event) {
    event.preventDefault();
    const idInput = document.getElementById('editProjectId');
    const verInput = document.getElementById('editProjectVersion');
    const nameInput = document.getElementById('editProjectNameInput');
    const typeSelect = document.getElementById('editProjectTypeSelect');
    const stageSelect = document.getElementById('editProjectStageSelect');
    const scenesInput = document.getElementById('editProjectScenesInput');
    const shotsInput = document.getElementById('editProjectShotsInput');
    const progressInput = document.getElementById('editProjectProgressInput');
    const descInput = document.getElementById('editProjectDescInput');
    const startAtInput = document.getElementById('editProjectStartAt');
    const dueAtInput = document.getElementById('editProjectDueAt');

    const projectId = idInput?.value;
    if (!projectId) return;

    const payload = {
      name: nameInput?.value?.trim() || '未命名工程',
      stage: stageSelect?.value || 'planning',
      scenes: Number.isFinite(parseInt(scenesInput?.value, 10)) ? parseInt(scenesInput?.value, 10) : 0,
      shots: Number.isFinite(parseInt(shotsInput?.value, 10)) ? parseInt(shotsInput?.value, 10) : 0,
      progress: parseInt(progressInput?.value, 10) || 0,
      description: descInput?.value?.trim() || '',
      start_at: dateInputTimestamp(startAtInput?.value),
      due_at: dateInputTimestamp(dueAtInput?.value),
      expected_version: parseInt(verInput?.value, 10) || 1
    };

    try {
      const res = await (typeof window !== 'undefined' && window.GW?.apiFetch ? window.GW.apiFetch : fetch)(`/api/asset-registry/projects/${encodeURIComponent(projectId)}`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        credentials: 'same-origin',
        body: JSON.stringify(payload)
      });
      if (!res.ok) {
        const error = await res.json().catch(() => ({}));
        const message = extractErrorMessage(error, res);
        showToast(message, 'error');
        return;
      }
      showToast('项目工程配置已成功更新并持久化', 'success');
      HardwareDeck.closeModal('editProjectModal');
      await ctx.load();
    } catch (e) {
      console.warn('后端更新工程失败:', e);
      showToast('网络连接异常，项目排期未保存', 'error');
    }
  }

  // 17. 全局统一回收站操作 (工程、素材库资产、工程画布统一治理)
    return { setCreateModalError, setCreateModalBusy, updateNewProjectWorkspacePreview, setNewProjectWorkspaceMode, loadProjectsRootPreview, invalidateNewProjectCreateSession, bindNewProjectModalCloseGuard, openNewProjectModal, closeNewProjectModal, refreshAfterProjectCreate, pickNewProjectWorkspaceDir, projectCreateRequestId, clearProjectCreateRequestId, verifiedProjectGateSummary, handleCreateProject, openEditProject, handleUpdateProject };
  };
})(window);
