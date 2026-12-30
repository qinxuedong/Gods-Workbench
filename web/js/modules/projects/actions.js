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

/** 项目生命周期操作与确认弹窗 */
(function (global) {
  'use strict';
  const gw = (global.GW = global.GW || {});
  const registry = (gw._projectsModules = gw._projectsModules || {});
  registry.createActions = function createActions(ctx) {
    const { state, shared } = ctx;
    const { classifyFetchFailure, degradationMessage, extractErrorMessage, esc, showToast, formatCleanupBytes, resolveProjectWorkspaceDisplay } = shared;
  function setActionModalError(message) {
    const box = document.getElementById('actionModalError');
    if (!box) return;
    if (message) {
      box.textContent = String(message);
      box.classList.remove('hidden');
      box.hidden = false;
    } else {
      box.textContent = '';
      box.classList.add('hidden');
      box.hidden = true;
    }
  }

  function getActionConfirmLabel(type) {
    if (type === 'trash') {
      return state.deleteMediaCleanupMode === 'delete_project_media'
        ? '确认删除并清理媒体'
        : '确认移入回收站';
    }
    if (type === 'archive') return '确认归档';
    if (type === 'unarchive') return '取消归档并激活';
    if (type === 'restore') return '确认安全恢复';
    return '确定执行';
  }

  function setActionModalBusy(busy) {
    state.actionSubmitting = Boolean(busy);
    const confirmBtn = document.getElementById('actionModalConfirmBtn');
    const cancelBtn = document.getElementById('actionModalCancelBtn');
    const closeBtn = document.getElementById('actionModalCloseBtn');
    const radioKeep = document.getElementById('actionCleanupRadioKeep');
    const radioDelete = document.getElementById('actionCleanupRadioDelete');
    if (confirmBtn) {
      confirmBtn.disabled = state.actionSubmitting;
      confirmBtn.textContent = state.actionSubmitting
        ? '正在执行…'
        : getActionConfirmLabel(state.pendingAction?.type);
    }
    if (cancelBtn) cancelBtn.disabled = state.actionSubmitting;
    if (closeBtn) closeBtn.disabled = state.actionSubmitting;
    if (radioKeep) radioKeep.disabled = state.actionSubmitting;
    if (radioDelete) radioDelete.disabled = state.actionSubmitting;
  }

  function updateActionModalCleanupPath(projectId) {
    const pathEl = document.getElementById('actionModalCleanupPath');
    if (!pathEl) return;
    const targetProject = state.projects.find(p => String(p.id) === String(projectId));
    const display = resolveProjectWorkspaceDisplay(targetProject || {});
    pathEl.textContent = display.fullPath || '默认项目根子目录（01_script～05_exports）';
    pathEl.title = display.title || display.fullPath || '';
  }

  function setDeleteMediaCleanupMode(mode) {
    if (state.actionSubmitting) return;
    const normalized = mode === 'delete_project_media' ? 'delete_project_media' : 'keep_files';
    state.deleteMediaCleanupMode = normalized;

    const optKeep = document.getElementById('actionCleanupOptionKeep');
    const optDelete = document.getElementById('actionCleanupOptionDelete');
    const radioKeep = document.getElementById('actionCleanupRadioKeep');
    const radioDelete = document.getElementById('actionCleanupRadioDelete');
    const safetyNotice = document.getElementById('actionModalSafetyNotice');
    const warningBox = document.getElementById('actionModalCleanupWarning');
    const confirmBtn = document.getElementById('actionModalConfirmBtn');

    const isDeleteMedia = normalized === 'delete_project_media';
    if (radioKeep) radioKeep.checked = !isDeleteMedia;
    if (radioDelete) radioDelete.checked = isDeleteMedia;
    if (optKeep) {
      optKeep.classList.toggle('is-selected', !isDeleteMedia);
      optKeep.setAttribute('aria-checked', String(!isDeleteMedia));
    }
    if (optDelete) {
      optDelete.classList.toggle('is-selected', isDeleteMedia);
      optDelete.setAttribute('aria-checked', String(isDeleteMedia));
    }
    if (state.pendingAction?.type === 'trash') {
      if (safetyNotice) safetyNotice.classList.toggle('hidden', isDeleteMedia);
      if (warningBox) warningBox.classList.toggle('hidden', !isDeleteMedia);
      if (confirmBtn && !state.actionSubmitting) {
        confirmBtn.textContent = getActionConfirmLabel('trash');
      }
      if (isDeleteMedia && state.pendingAction.projectId) {
        updateActionModalCleanupPath(state.pendingAction.projectId);
      }
    }
  }

  function resetActionModalState() {
    state.actionSubmissionGen = (state.actionSubmissionGen || 0) + 1;
    state.pendingAction = null;
    setActionModalBusy(false);
    setActionModalError('');
    setDeleteMediaCleanupMode('keep_files');
  }

  function closeActionModal() {
    if (state.actionSubmitting) return;
    resetActionModalState();
    HardwareDeck.closeModal('projectActionModal');
  }

  function bindActionModalCloseGuard() {
    const deck = window.HardwareDeck;
    if (deck && typeof deck.closeModal === 'function' && !deck.closeModal._gwActionModalGuardWrapped) {
      const originalCloseModal = deck.closeModal.bind(deck);
      const guardedCloseModal = function (modalId) {
        if (modalId === 'projectActionModal') {
          if (state.actionSubmitting) return;
          resetActionModalState();
        }
        return originalCloseModal(modalId);
      };
      guardedCloseModal._gwActionModalGuardWrapped = true;
      deck.closeModal = guardedCloseModal;
    }

    if (typeof document !== 'undefined' && !document._gwActionModalEscBound) {
      document.addEventListener('keydown', evt => {
        if (evt.key !== 'Escape') return;
        const modalEl = document.getElementById('projectActionModal');
        const isOpen = Boolean(
          state.pendingAction &&
          modalEl &&
          (modalEl.classList.contains('open') || modalEl.getAttribute('aria-hidden') === 'false')
        );
        if (!isOpen) return;
        if (state.actionSubmitting) {
          if (typeof evt.preventDefault === 'function') evt.preventDefault();
          return;
        }
        closeActionModal();
      });
      document._gwActionModalEscBound = true;
    }
  }

  function confirmAction(type, projectId, projectName, version) {
    bindActionModalCloseGuard();
    const targetProject = state.projects.find(p => String(p.id) === String(projectId));
    state.pendingAction = {
      type,
      projectId,
      projectName: projectName || projectId,
      version: (targetProject && Number(targetProject.version)) || version || 1
    };
    setActionModalBusy(false);
    setActionModalError('');
    setDeleteMediaCleanupMode('keep_files');

    const titleEl = document.getElementById('actionModalTitle');
    const nameEl = document.getElementById('actionModalProjectName');
    const descEl = document.getElementById('actionModalDesc');
    const safetyNotice = document.getElementById('actionModalSafetyNotice');
    const cleanupOptions = document.getElementById('actionModalCleanupOptions');
    const warningBox = document.getElementById('actionModalCleanupWarning');
    const confirmBtn = document.getElementById('actionModalConfirmBtn');

    if (nameEl) {
      nameEl.textContent = `项目：${projectName || projectId}`;
    }

    if (type === 'trash') {
      if (titleEl) titleEl.textContent = '删除项目';
      if (descEl) {
        descEl.innerHTML = `请选择工程 <strong class="text-[#eddab3]">${esc(projectName || projectId)}</strong> 的删除清理方式：<br><span class="text-slate-400">默认仅移入统一回收站并保留磁盘文件；如需释放空间，可显式勾选清理本项目专有生成媒体。</span>`;
      }
      if (cleanupOptions) cleanupOptions.classList.remove('hidden');
      if (safetyNotice) safetyNotice.classList.remove('hidden');
      if (warningBox) warningBox.classList.add('hidden');
      updateActionModalCleanupPath(projectId);
      if (!state.projectsRootSnapshot && typeof ctx.loadProjectsRootPreview === 'function') {
        ctx.loadProjectsRootPreview().then(() => {
          if (state.pendingAction?.type === 'trash' && state.pendingAction.projectId === projectId) {
            updateActionModalCleanupPath(projectId);
          }
        }).catch(() => {});
      }
      if (confirmBtn) {
        confirmBtn.className = 'hw-btn hw-btn-danger cursor-pointer';
        confirmBtn.textContent = getActionConfirmLabel('trash');
      }
    } else if (type === 'archive') {
      if (titleEl) titleEl.textContent = '归档制片工程';
      if (descEl) {
        descEl.innerHTML = `确认归档工程 <strong class="text-[#eddab3]">${esc(projectName || projectId)}</strong>？<br><span class="text-slate-400">归档后工程转为只读存档保护，防止生产中被误修改。可随时在【已归档】视图中取消归档并重新激活。</span>`;
      }
      if (cleanupOptions) cleanupOptions.classList.add('hidden');
      if (safetyNotice) safetyNotice.classList.add('hidden');
      if (warningBox) warningBox.classList.add('hidden');
      if (confirmBtn) {
        confirmBtn.className = 'hw-btn hw-btn-gold cursor-pointer';
        confirmBtn.textContent = getActionConfirmLabel('archive');
      }
    } else if (type === 'unarchive') {
      if (titleEl) titleEl.textContent = '取消归档工程';
      if (descEl) {
        descEl.innerHTML = `确认取消归档工程 <strong class="text-[#eddab3]">${esc(projectName || projectId)}</strong>？<br><span class="text-slate-400">取消归档后工程将立即恢复为活跃制片状态，重新开启镜头、剧本与分镜流水线。</span>`;
      }
      if (cleanupOptions) cleanupOptions.classList.add('hidden');
      if (safetyNotice) safetyNotice.classList.add('hidden');
      if (warningBox) warningBox.classList.add('hidden');
      if (confirmBtn) {
        confirmBtn.className = 'hw-btn hw-btn-gold cursor-pointer';
        confirmBtn.textContent = getActionConfirmLabel('unarchive');
      }
    } else if (type === 'restore') {
      if (titleEl) titleEl.textContent = '从统一回收站安全恢复';
      if (descEl) {
        descEl.innerHTML = `确认从统一回收站恢复工程 <strong class="text-[#eddab3]">${esc(projectName || projectId)}</strong>？<br><span class="text-slate-400">工程将从回收站隔离池迁出，恢复至归档/活动流，所有场景与剧集资产完好如初。</span>`;
      }
      if (cleanupOptions) cleanupOptions.classList.add('hidden');
      if (safetyNotice) safetyNotice.classList.add('hidden');
      if (warningBox) warningBox.classList.add('hidden');
      if (confirmBtn) {
        confirmBtn.className = 'hw-btn hw-btn-gold cursor-pointer';
        confirmBtn.textContent = getActionConfirmLabel('restore');
      }
    }

    if (window.lucide) window.lucide.createIcons();
    HardwareDeck.openModal('projectActionModal');
  }

  // 9. 执行二次确认的操作（提交期间保持弹窗锁定防重复提交，失败保留弹窗报错）
  async function executeConfirmedAction() {
    if (!state.pendingAction) {
      HardwareDeck.closeModal('projectActionModal');
      return;
    }
    if (state.actionSubmitting) return;

    const { type, projectId, version } = state.pendingAction;
    const mediaCleanup = type === 'trash' ? state.deleteMediaCleanupMode : 'keep_files';
    const submissionGen = ++state.actionSubmissionGen;
    setActionModalError('');
    setActionModalBusy(true);

    let result = { ok: false, message: '' };
    try {
      if (type === 'archive') {
        result = await archiveProject(projectId, version, { deferRefresh: true });
      } else if (type === 'unarchive') {
        result = await unarchiveProject(projectId, version, { deferRefresh: true });
      } else if (type === 'trash') {
        result = await trashProject(projectId, version, { mediaCleanup, deferRefresh: true });
      } else if (type === 'restore') {
        result = await restoreTrashedProject(projectId, version, { deferRefresh: true });
      }
    } catch (e) {
      result = { ok: false, message: degradationMessage('service_unavailable', 0) };
    }

    if (submissionGen !== state.actionSubmissionGen) return;

    if (result && result.ok) {
      resetActionModalState();
      HardwareDeck.closeModal('projectActionModal');
      try {
        await ctx.fetchCounts();
        await ctx.load();
      } catch (refreshErr) {
        console.warn('写后刷新项目列表失败（不否定已成功的操作）:', refreshErr);
        showToast('操作已成功，但项目列表刷新失败，请稍后手动刷新', 'warning');
      }
      return;
    }

    setActionModalBusy(false);
    if (result && result.message) {
      setActionModalError(result.message);
    }
  }

  // 10. 归档项目 (DELETE /api/asset-registry/projects/{project_id})
  async function archiveProject(projectId, version, options = {}) {
    // 显式降级：只有后端确认成功才提示成功；失败一律如实报错，
    // 绝不本地改写状态后谎称「已成功归档」。
    try {
      const res = await (typeof window !== 'undefined' && window.GW?.apiFetch ? window.GW.apiFetch : fetch)(`/api/asset-registry/projects/${encodeURIComponent(projectId)}`, {
        method: 'DELETE',
        headers: { 'Content-Type': 'application/json' },
        credentials: 'same-origin',
        body: JSON.stringify({ expected_version: version || 1 })
      });

      if (res.ok) {
        showToast('项目已成功安全归档', 'success');
        if (!options.deferRefresh) {
          await ctx.fetchCounts();
          await ctx.load();
        }
        return { ok: true };
      }
      const failure = await classifyFetchFailure(res);
      const msg = failure.kind === 'not_integrated' ? '归档接口未接入' : ('归档失败：' + failure.message);
      showToast(msg, 'error');
      return { ok: false, message: msg };
    } catch (e) {
      console.warn('归档请求异常（网络异常）:', e);
      const msg = degradationMessage('service_unavailable', 0);
      showToast(msg, 'error');
      return { ok: false, message: msg };
    }
  }

  // 11. 取消归档 (POST /api/asset-registry/governance/projects/{project_id}/restore)
  async function unarchiveProject(projectId, version, options = {}) {
    // 显式降级：失败不本地改写状态，也不谎称成功。
    try {
      const res = await (typeof window !== 'undefined' && window.GW?.apiFetch ? window.GW.apiFetch : fetch)(`/api/asset-registry/governance/projects/${encodeURIComponent(projectId)}/restore`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        credentials: 'same-origin',
        body: JSON.stringify({ expected_version: version || 1 })
      });

      if (res.ok) {
        showToast('项目已取消归档并恢复为活跃状态', 'success');
        if (!options.deferRefresh) {
          await ctx.fetchCounts();
          await ctx.load();
        }
        return { ok: true };
      }
      const failure = await classifyFetchFailure(res);
      const msg = failure.kind === 'not_integrated' ? '取消归档接口未接入' : ('取消归档失败：' + failure.message);
      showToast(msg, 'error');
      return { ok: false, message: msg };
    } catch (e) {
      console.warn('取消归档请求异常（网络异常）:', e);
      const msg = degradationMessage('service_unavailable', 0);
      showToast(msg, 'error');
      return { ok: false, message: msg };
    }
  }

  // 12. 删除项目（支持两档策略：keep_files / delete_project_media）
  // 后端硬约束：仅已归档项目可移入回收站。如果项目当前未归档，先归档并立即同步版本与归档态，
  // 防止后续 /trash 失败后在弹窗内直接重试时重复归档或命中 409 VERSION_CONFLICT。
  async function trashProject(projectId, version, options = {}) {
    let currentVersion = version || 1;
    const mediaCleanup = options.mediaCleanup === 'delete_project_media'
      ? 'delete_project_media'
      : 'keep_files';
    const targetProject = state.projects.find(p => String(p.id) === String(projectId));

    // 显式降级：只有后端确认成功才提示成功；失败不得本地伪造删除状态。
    try {
      // 若尚未归档，先安全归档并同步版本号与 archived_at
      if (!targetProject || !targetProject.archived_at) {
        const archRes = await (typeof window !== 'undefined' && window.GW?.apiFetch ? window.GW.apiFetch : fetch)(`/api/asset-registry/projects/${encodeURIComponent(projectId)}`, {
          method: 'DELETE',
          headers: { 'Content-Type': 'application/json' },
          credentials: 'same-origin',
          body: JSON.stringify({ expected_version: currentVersion })
        });
        if (archRes.ok) {
          const archData = await archRes.json();
          const nextVersion = archData?.project?.version || (currentVersion + 1);
          const archivedAt = archData?.project?.archived_at || new Date().toISOString();
          currentVersion = nextVersion;
          if (targetProject) {
            targetProject.version = nextVersion;
            targetProject.archived_at = archivedAt;
          }
          if (state.pendingAction && String(state.pendingAction.projectId) === String(projectId)) {
            state.pendingAction.version = nextVersion;
          }
        } else {
          const failure = await classifyFetchFailure(archRes);
          const serverMsg = (failure.detail && typeof failure.detail.detail === 'object' && failure.detail.detail?.message)
            || (failure.detail && typeof failure.detail.detail === 'string' && failure.detail.detail.trim())
            || '';
          const msg = failure.kind === 'not_integrated'
            ? '归档接口未接入，无法移入回收站'
            : ('归档失败：' + (serverMsg || failure.message));
          showToast(msg, 'error');
          return { ok: false, message: msg };
        }
      }

      // 移入统一回收站（显式传递两档 media_cleanup 策略）
      const trashRes = await (typeof window !== 'undefined' && window.GW?.apiFetch ? window.GW.apiFetch : fetch)(`/api/asset-registry/projects/${encodeURIComponent(projectId)}/trash`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        credentials: 'same-origin',
        body: JSON.stringify({
          expected_version: currentVersion,
          media_cleanup: mediaCleanup
        })
      });

      if (trashRes.ok) {
        let summary = null;
        try {
          const trashData = await trashRes.json();
          summary = trashData?.project?.media_cleanup || null;
        } catch (_) {}
        if (mediaCleanup === 'delete_project_media' && summary) {
          const deletedCount = Number(summary.deleted_files || 0);
          const freedText = formatCleanupBytes(summary.freed_bytes || 0);
          const skippedCount = Number(summary.skipped_external_refs || 0);
          showToast(
            `项目已删除并清理 ${deletedCount} 个专有媒体文件（释放 ${freedText}，保护 ${skippedCount} 项公共/外部引用）`,
            'success'
          );
        } else {
          showToast('项目已安全停放至统一回收站（磁盘文件已保留）', 'success');
        }
        if (!options.deferRefresh) {
          try {
            await ctx.fetchCounts();
            await ctx.load();
          } catch (refreshErr) {
            console.warn('写后刷新失败:', refreshErr);
          }
        }
        return { ok: true, summary };
      }
      const failure = await classifyFetchFailure(trashRes);
      const serverMsg = (failure.detail && typeof failure.detail.detail === 'object' && failure.detail.detail?.message)
        || (failure.detail && typeof failure.detail.detail === 'string' && failure.detail.detail.trim())
        || '';
      const msg = failure.kind === 'not_integrated'
        ? '回收站接口未接入'
        : ('删除项目失败：' + (serverMsg || failure.message));
      showToast(msg, 'error');
      return { ok: false, message: msg };
    } catch (e) {
      console.warn('移入回收站请求异常（网络异常）:', e);
      const msg = degradationMessage('service_unavailable', 0);
      showToast(msg, 'error');
      return { ok: false, message: msg };
    }
  }

  // 13. 从统一回收站安全恢复 (POST /api/asset-registry/projects/{project_id}/trash/restore)
  async function restoreTrashedProject(projectId, version, options = {}) {
    // 显式降级：失败不本地改写状态，也不谎称成功。
    try {
      const res = await (typeof window !== 'undefined' && window.GW?.apiFetch ? window.GW.apiFetch : fetch)(`/api/asset-registry/projects/${encodeURIComponent(projectId)}/trash/restore`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        credentials: 'same-origin',
        body: JSON.stringify({ expected_version: version || 1 })
      });

      if (res.ok) {
        showToast('工程已从统一回收站安全恢复', 'success');
        if (!options.deferRefresh) {
          await ctx.fetchCounts();
          await ctx.load();
        }
        return { ok: true };
      }
      const failure = await classifyFetchFailure(res);
      const msg = failure.kind === 'not_integrated' ? '回收站恢复接口未接入' : ('恢复失败：' + failure.message);
      showToast(msg, 'error');
      return { ok: false, message: msg };
    } catch (e) {
      console.warn('回收站恢复请求异常（网络异常）:', e);
      const msg = degradationMessage('service_unavailable', 0);
      showToast(msg, 'error');
      return { ok: false, message: msg };
    }
  }

  // 14. 实时搜索
    return { setActionModalError, getActionConfirmLabel, setActionModalBusy, updateActionModalCleanupPath, setDeleteMediaCleanupMode, resetActionModalState, closeActionModal, bindActionModalCloseGuard, confirmAction, executeConfirmedAction, archiveProject, unarchiveProject, trashProject, restoreTrashedProject };
  };
})(window);
